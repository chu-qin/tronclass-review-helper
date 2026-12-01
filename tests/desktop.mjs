import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { parseLocal } from "../review-model.js";
const bin=process.env.REVIEW_FFMPEG_DIR;
if (!bin) throw Error("Set REVIEW_FFMPEG_DIR to the directory containing ffmpeg.exe and ffprobe.exe.");
const root=fileURLToPath(new URL("../",import.meta.url)), work=mkdtempSync(path.join(tmpdir(),"review-media-"));
const ff=path.join(bin,"ffmpeg.exe"), helper=path.join(root,"dist","ReviewMerge.exe"), output=path.join(work,"out");
function run(exe,args,ok=true) {
  const r=spawnSync(exe,args,{encoding:null,windowsHide:true});
  if (ok) assert.equal(r.status,0,r.error?.message || r.stderr.toString());
  else assert.notEqual(r.status,0);
  return r;
}
function clip(name,color,time,size="160x90") {
  run(ff,["-v","error","-f","lavfi","-i","color="+color+":size="+size+":rate=25","-f","lavfi","-i","sine=frequency="+(color==="red"?440:880)+":sample_rate=48000","-t",String(time),"-c:v","libx264","-pix_fmt","yuv420p","-c:a","aac",path.join(work,name)]);
}
function sample(file,seconds) {
  const bytes=run(ff,["-v","error","-ss",String(seconds),"-i",file,"-frames:v","1","-vf","scale=1:1","-pix_fmt","rgb24","-f","rawvideo","-"]).stdout;
  assert.equal(bytes.length,3);return bytes;
}
try {
  mkdirSync(output);
  const names=["上课 'a.mp4","下课 b.mp4","camera1.mp4","camera2.mp4"];
  clip(names[0],"red",1);clip(names[1],"blue",1);clip(names[2],"red",1);clip(names[3],"blue",1);
  const manifest={format:"tronclass-review/1",parts:[0,1].map(i=>({title:"示例课时 "+i,files:{ENCODER:names[i],INSTRUCTOR:names[2+i]},silent:["INSTRUCTOR"],offset:0}))};
  const input=path.join(work,"sample.review.json"), args=[bin,input,output,"ENCODER,INSTRUCTOR"];
  writeFileSync(input,JSON.stringify(manifest));run(helper,args);
  const sourceBytes=names.map(n=>readFileSync(path.join(work,n)));
  const baseline=readdirSync(output);
  const runner=path.join(work,"MergeFailure.exe");
  run(path.join(process.env.WINDIR,"Microsoft.NET","Framework","v4.0.30319","csc.exe"),
    ["/nologo","/codepage:65001","/out:"+runner,"/reference:System.Web.Extensions.dll",path.join(root,"desktop","Merge.cs"),path.join(root,"tests","MergeFailure.cs")]);
  run(runner,[bin,input,output]);
  assert.deepEqual(readdirSync(output),baseline);
  console.log("PASS low-space guard and cancellation after the first camera was staged");
  let dirs=readdirSync(output);assert.equal(dirs.length,1);
  function check(dir) {
    const out=path.join(output,dir);
    const [part]=parseLocal(JSON.parse(readFileSync(path.join(out,"lesson.review.json"))));
    for(const name of Object.values(part.files)){
      const file=path.join(out,name),before=sample(file,.84),after=sample(file,1.16);
      assert.ok(before[0]>190 && before[2]<60);
      assert.ok(after[2]>190 && after[0]<60);
    }
    assert.equal(readdirSync(out).length,3);
  }
  function tone(file,time) {
    const pcm=run(ff,["-v","error","-ss",String(time),"-i",file,"-map","0:a:0","-t","0.1","-ac","1","-ar","48000","-f","s16le","-"]).stdout;
    let rising=0;
    for(let i=2;i<pcm.length;i+=2) if(pcm.readInt16LE(i-2)<0 && pcm.readInt16LE(i)>=0) rising++;
    return rising*48000/(pcm.length/2);
  }
  function checkAudio(dir) {
    const file=path.join(output,dir,"课件.mp4");
    for(const [time,hz] of [[.1,440],[.82,440],[1.15,880],[1.7,880],[1.85,880]]) assert.ok(Math.abs(tone(file,time)-hz)<30);
  }
  checkAudio(dirs[0]);
  check(dirs[0]);console.log("PASS lossless two-camera merge and decoded frames before/after seam");
  clip("short.mp4","red",.6,"192x108");manifest.parts[0].files.INSTRUCTOR="short.mp4";manifest.parts[0].offset=.12;
  writeFileSync(input,JSON.stringify(manifest));run(helper,args,false);assert.deepEqual(readdirSync(output),dirs);
  run(helper,[...args,"--encode"]);check(readdirSync(output).find(n=>!dirs.includes(n)));
  checkAudio(readdirSync(output).find(n=>!dirs.includes(n)));
  const beforeSingle=new Set(readdirSync(output));
  run(helper,[...args.slice(0,3),"ENCODER"]);
  const single=readdirSync(output).find(n=>!beforeSingle.has(n));
  assert.deepEqual(readdirSync(path.join(output,single)).sort(),["lesson.review.json","课件.mp4"].sort());checkAudio(single);
  console.log("PASS single-camera output and tones across the seam, midpoint and end");
  console.log("PASS opt-in normalization and aligned two-camera seam with unequal input lengths");
  let count=readdirSync(output).length;manifest.parts[0].files.ENCODER="../x.mp4";
  writeFileSync(input,JSON.stringify(manifest));run(helper,args,false);assert.equal(readdirSync(output).length,count);
  assert.deepEqual(readdirSync(output).filter(n=>n.startsWith(".review-")),[]);
  manifest.parts[0].files.ENCODER="broken.mp4";writeFileSync(path.join(work,"broken.mp4"),"Invalid movie");
  writeFileSync(input,JSON.stringify(manifest));run(helper,args,false);
  assert.equal(readdirSync(output).length,count);
  for(const [i,name] of names.entries())assert.deepEqual(readFileSync(path.join(work,name)),sourceBytes[i]);
  console.log("PASS corrupt MP4 is rejected and all original inputs are byte-identical");
  console.log("PASS malformed input, no partial export, source files retained");
} finally {rmSync(work,{recursive:true,force:true});}
