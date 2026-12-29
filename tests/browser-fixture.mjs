import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root=fileURLToPath(new URL("../",import.meta.url)), fixture=mkdtempSync(path.join(tmpdir(),"review-browser-"));
const ff=process.env.REVIEW_FFMPEG_DIR ? path.join(process.env.REVIEW_FFMPEG_DIR,"ffmpeg.exe") : "ffmpeg";
const long=process.argv.includes("--long");
let server;
function stop() {if(server)server.close();rmSync(fixture,{recursive:true,force:true});}
process.on("exit",stop);process.on("SIGINT",()=>process.exit());process.on("SIGTERM",()=>process.exit());
const clips={};
for(const [camera,pattern] of [["ENCODER","testsrc2"],["INSTRUCTOR","smptebars"]]){
  const f=path.join(fixture,camera+".mp4");
  const slide = [
    "drawbox=x=60:y=52:w=42:h=5:color=0x505FA8:t=fill",
    "drawtext=text='COMPUTER ARCHITECTURE     /     LECTURE 02':x=60:y=82:fontsize=16:fontcolor=0x54545f",
    "drawtext=text='Binary addition':x=56:y=135:fontsize=68:fontcolor=0x26262d",
    "drawtext=text='Adding two unsigned words':x=60:y=227:fontsize=25:fontcolor=0x60606a",
    "drawbox=x=60:y=282:w=840:h=105:color=0xE7E9F0:t=fill",
    "drawtext=text='0101   +   0011    =    1000':x=109:y=312:fontsize=44:fontcolor=0x37457f",
    "drawtext=text='OPERANDS':x=60:y=455:fontsize=15:fontcolor=0x575760",
    "drawbox=x=175:y=462:w=180:h=4:color=0xC7C9D4:t=fill",
    "drawbox=x=175:y=462:w=12:h=4:color=0x4655A5:t=fill:enable='lt(mod(t,2),1)'"
  ].join(",");
  // A second, moving chalkboard view keeps both synthetic inputs useful when swapped.
  const board = [
    "drawgrid=width=24:height=24:thickness=1:color=white@0.04",
    "drawtext=text='BINARY    /    04':x=20:y=18:fontsize=11:fontcolor=0xbabdf0",
    "drawtext=text='0 1 0 1':x=105:y=33:fontsize=29:fontcolor=0xf4f5ff",
    "drawtext=text='+  0 0 1 1':x=54:y=72:fontsize=29:fontcolor=0xf4f5ff",
    "drawbox=x=48:y=111:w=223:h=2:color=0x9499b6:t=fill",
    "drawtext=text='1 0 0 0':x=105:y=126:fontsize=29:fontcolor=0xfad581",
    "drawtext=text='_':x='205-34*mod(floor(t),4)':y=136:fontsize=30:fontcolor=0xfad581"
  ].join(",");
  const cameraFilter = camera==="ENCODER" ? slide : board;
  const video = long ? pattern+"=size=320x180:rate=25" : camera==="ENCODER" ? "color=c=0xF8F7F4:size=960x540:rate=25" : "color=c=0x24273b:size=320x180:rate=25";
  const r=spawnSync(ff,["-v","error","-f","lavfi","-i",video,"-f","lavfi","-i","sine=frequency=440:sample_rate=48000",
    ...(long ? ["-vf","drawtext=text=%{pts}:fontsize=22:fontcolor=white:box=1:boxcolor=black:x=8:y=8"] : ["-vf",cameraFilter]),
    ...(!long ? ["-af","volume=0.09"] : []),
    "-t",long ? "625":"12","-preset","ultrafast","-c:v","libx264","-pix_fmt","yuv420p","-c:a","aac","-movflags","+faststart",f]);
  if(r.status!==0)throw Error(r.stderr?.toString() || "ffmpeg unavailable");clips["/"+camera+".mp4"]=readFileSync(f);
}
const assets={};
for(const name of ["review.css","review.js","review-model.js","appearance.js","appearance.css","popup.css","popup.js","batch.js","batch.css","review-link.js","core.js","help.css"])
  assets["/"+name]=readFileSync(path.join(root,name));
for(const name of ["review","popup","batch","help"]) {
  assets["/"+name+".html"]=readFileSync(path.join(root,name+".html"),"utf8").replace('<script src="appearance.js">','<script src="fixture.js"></script><script src="appearance.js">');
}
assets["/"]=assets["/review.html"];
assets["/fixture.js"]=Buffer.from('('+function fixtureMain(){
  const pageUrl="https://course.example/course/42/content", title="计算机组成原理";
  const names=["二进制加法","二进制加法","存储系统","存储系统","指令与寻址","指令与寻址","流水线与数据相关","流水线与数据相关"];
  const values=()=>JSON.parse(localStorage.getItem("demo-settings") || "{}");
  const rows=names.map((name,i)=>{
    const start=Date.UTC(2025,9,6+Math.floor(i/2)*7,0,i%2*50);
    return {courseId:"42",activityId:String(i+1),title:name,supported:true,start,end:start+45*60000};
  });
  const attachments=[{id:"10",name:"运算方法与运算器.pptx",size:2752512,supported:false,previewOnly:true},{id:"11",name:"补码加法练习.pdf",size:378184,supported:true}];
  const courseware=attachments.map((a,i)=>({...a,key:a.id,chapter:"第二章  运算方法与运算器",kind:"slides",activityId:String(i+1)}));
  courseware.push({key:"v1",name:"补码加法演示.mp4",chapter:"第二章  运算方法与运算器",kind:"video",activityId:"3",supported:true});
  const noEvent = {addListener(){},removeListener(){}};
  globalThis.chrome={runtime:{getURL:url=>new URL(url,location.href).href,sendMessage:async m=>{
    if(m.type==="CATALOG")return {ok:true,pageUrl,courseId:"42",title,rows:m.kind==="lesson" ? rows.map(p=>({...p,kind:"lesson",name:p.title,chapter:"课堂录播",key:p.activityId})) : courseware};
    if(m.type==="PLAYBACK")return {ok:true,tracks:(m.activityId==="3"?["ENCODER"]:["ENCODER","INSTRUCTOR"]).map(camera=>({camera,url:"/"+camera+".mp4",silent:camera==="INSTRUCTOR"}))};
    if(m.type==="SCAN")return {ok:true,pageUrl,title:"运算方法与运算器",host:"course.example",resources:attachments};
    if(m.type==="STATUS")return {ok:true,items:[]};
    return {ok:false,error:"本地样稿仅演示资源选择和播放。"};
  }},tabs:{query:async()=>[{id:1,url:pageUrl}],create:({url})=>window.open(url)},downloads:{onChanged:noEvent},
  storage:{local:{get:async()=>values(),set:async v=>localStorage.setItem("demo-settings",JSON.stringify({...values(),...v})),remove:async k=>{const data=values();delete data[k];localStorage.setItem("demo-settings",JSON.stringify(data));}},
  onChanged:{addListener(fn){window.addEventListener("storage",e=>{if(e.key==="demo-settings"){const data=values();fn({appearance:{newValue:data.appearance}},"local");}});}}}};
}.toString()+')()');
if(long) {
  assets["/"] = assets["/"].replace("</main>",'<output id="measurement" aria-live="off">等待实际双路播放</output></main>');
  assets["/fixture.js"]=Buffer.concat([assets["/fixture.js"],Buffer.from(";("+function measure(){
    const samples=[];let start=null, done=false;
    const timer=setInterval(()=>{
      const out=document.querySelector("#measurement"),[a,b]=document.querySelectorAll("video");
      if(done || !a || !b || a.paused || b.paused || a.seeking || b.seeking || a.readyState<3 || b.readyState<3) return;
      if(start===null)start=a.currentTime;
      const elapsed=a.currentTime-start;
      samples.push(Math.abs(a.currentTime-b.currentTime)*1000);
      if(elapsed>=600){done=true;clearInterval(timer);}
      const sorted=[...samples].sort((x,y)=>x-y);
      out.textContent=(done?"测量完成":"双路实播测量中")+" · "+elapsed.toFixed(1)+" 秒 · "+samples.length+" 次 · P95 "+sorted[Math.floor(.95*sorted.length)].toFixed(1)+" ms";
    },500);
  }.toString()+")()")]);
}
const previewArg=process.argv.indexOf("--export-preview");
if (previewArg !== -1) {
  const filename=process.argv[previewArg+1];
  const data={assets:Object.fromEntries(Object.entries(assets).filter(([key])=>key!=="/").map(([key,value])=>[key,String(value)])),
    media:Object.fromEntries(Object.entries(clips).map(([key,value])=>[key,value.toString("base64")]))};
  const preview = function(data) {
    const frame=document.querySelector("iframe"),nav=document.querySelector("nav");
    const media=Object.fromEntries(Object.entries(data.media).map(([name,b64])=>{
      const bytes=Uint8Array.from(atob(b64),c=>c.charCodeAt(0));
      return [name,URL.createObjectURL(new Blob([bytes],{type:"video/mp4"}))];
    }));
    const urls={};
    for (const [name,source] of Object.entries(data.assets).filter(([name])=>name.endsWith(".js")).sort(([a],[b])=>Number(!a.match(/core|model/))-Number(!b.match(/core|model/)))) {
      let js=source.replace(/from "\.\/(review-model|core)\.js"/g,(_,file)=>'from "'+urls["/"+file+".js"]+'"');
      if(name==="/fixture.js") js=js.replace('url:"/"+camera+".mp4"','url:('+JSON.stringify(media)+')["/"+camera+".mp4"]').replace("new URL(url,location.href).href","new URL(url,'https://course.example/').href").replace("window.open(url)","parent.postMessage({previewPage:new URL(url).pathname.split('/').pop()},'*')");
      if(name==="/review.js" || name==="/batch.js")js=js.replace("Number(location.hash.slice(1))","1");
      urls[name]=URL.createObjectURL(new Blob([js],{type:"text/javascript"}));
    }
    const pages=[["review.html","复习室"],["popup.html","插件弹窗"],["batch.html","批量下载"],["help.html","使用说明"]];
    function show(file){
      if(!pages.some(([name])=>name===file))return;
      frame.srcdoc=data.assets["/"+file].replace(/href="([\w-]+\.css)"/g,(_,css)=>'href="data:text/css;charset=utf-8,'+encodeURIComponent(data.assets["/"+css])+'"')
        .replace(/src="([\w-]+\.js)"/g,(_,js)=>'src="'+urls["/"+js]+'"')
        .replace('href="review.html"','href="#review"').replace('href="help.html"','href="#help"');
      frame.onload=()=>frame.contentDocument.addEventListener("click",event=>{
        const link=event.target.closest("a");
        const href=link?.getAttribute("href");
        if (href==="#review" || href==="#help") {event.preventDefault();show(href.slice(1)+".html");}
        else if (href?.startsWith("#")) {
          event.preventDefault();
          frame.contentDocument.getElementById(href.slice(1))?.scrollIntoView();
        }
      });
      frame.classList.toggle("popup",file==="popup.html");
      nav.querySelectorAll("button").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.page===file)));
    }
    for(const [file,label] of pages){
      const b=document.createElement("button");b.textContent=label;b.dataset.page=file;b.onclick=()=>show(file);nav.append(b);
    }
    window.addEventListener("message",e=>{if(e.source===frame.contentWindow)show(e.data?.previewPage);});
    show("review.html");
  };
  writeFileSync(filename,'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>畅课复习助手 · 交互样稿</title><style>*{box-sizing:border-box}body{margin:0;background:#eeeef1;font:14px system-ui}nav{height:44px;display:flex;gap:4px;align-items:center;justify-content:center;white-space:nowrap}button{font:inherit;border:0;border-radius:7px;background:none;padding:5px 9px;cursor:pointer;color:#404150}button[aria-pressed=true]{background:white;color:#4649bf;box-shadow:0 1px 4px #1416331a}iframe{height:calc(100dvh - 44px);width:100%;border:0;display:block;margin:auto;background:white}iframe.popup{width:min(404px,100%);margin:18px auto 0;height:min(480px,calc(100dvh - 64px));border-radius:14px;box-shadow:0 10px 28px #24264a22}@media(max-width:440px){button{font-size:12px;padding-inline:5px}}</style><nav aria-label="查看样稿"></nav><iframe title="交互样稿"></iframe><script>('+preview.toString()+')('+JSON.stringify(data).replaceAll("<","\\u003c")+')<\/script></html>');
  console.log("Created interactive preview");process.exit();
}
server=createServer((req,res)=>{
  const body=clips[req.url] || assets[req.url];
  if(!body){res.writeHead(404).end();return;}
  if(clips[req.url]){
    const range=req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    const first=range ? +range[1]:0,last=range?.[2] ? Math.min(+range[2],body.length-1):body.length-1;
    if(first>last){res.writeHead(416).end();return;}
    const headers={"Content-Type":"video/mp4","Content-Length":last-first+1,"Accept-Ranges":"bytes"};
    if(range)headers["Content-Range"]="bytes "+first+"-"+last+"/"+body.length;
    res.writeHead(range?206:200,headers).end(body.subarray(first,last+1));return;
  }
  res.writeHead(200,{"Content-Type":((req.url==="/" || req.url.endsWith(".html"))?"text/html":req.url.endsWith(".css")?"text/css":"text/javascript")+"; charset=utf-8"}).end(body);
});
server.listen(0,"127.0.0.1",()=>console.log("Browser fixture: http://127.0.0.1:"+server.address().port+"/#1"));
process.stdin.setEncoding("utf8");process.stdin.on("data",s=>{if(s.trim()==="stop")process.exit();});
setTimeout(()=>process.exit(),(long ? 16 : 10)*60000).unref();
