import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtemp, mkdir, readdir, rm, writeFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";

const {chromium} = createRequire(import.meta.url)(process.env.REVIEW_PLAYWRIGHT || "playwright");
const base = new URL(process.argv[2]);
if (base.hostname !== "127.0.0.1") throw Error("Use the generated loopback fixture.");
const browser = await chromium.launch({channel:"chrome",headless:true});
const work = await mkdtemp(path.join(tmpdir(),"review-offline-ui-"));
try {
  const page = await browser.newPage();
  const source = path.join(work,"source"), output = path.join(work,"merged");
  await mkdir(source); await mkdir(output);
  const files = [];
  // The fixture supplies the Chrome download service and native save dialog.
  // The application creates the queue and serializes its real review manifest.
  await page.exposeFunction("fixtureDownload",async (activity,camera) => {
    assert.ok(["1","2"].includes(activity));
    assert.ok(["ENCODER","INSTRUCTOR"].includes(camera));
    const response = await fetch(new URL("/"+camera+".mp4",base));
    assert.ok(response.ok);
    const filename = path.join(source,activity+"-"+camera+".mp4");
    await writeFile(filename,Buffer.from(await response.arrayBuffer()));
    files.push(filename);
    return {id:files.length,filename};
  });
  const manifest = path.join(source,"sample.review.json");
  await page.exposeFunction("fixtureSaveManifest",json=>writeFile(manifest,json,"utf8"));
  await page.goto(base.href);
  await page.waitForFunction(()=>document.querySelector("video.primary")?.readyState>=2);
  await page.evaluate(()=>{
    const send=chrome.runtime.sendMessage, saved=new Map();
    chrome.runtime.sendMessage=async message=>{
      if(message.type!=="BATCH_FILE") return send(message);
      const file=await window.fixtureDownload(message.activityId,message.camera);
      saved.set(file.id,{state:"complete",filename:file.filename});
      return {ok:true,id:file.id};
    };
    chrome.downloads.search=async({id})=>[saved.get(id)];
    window.showSaveFilePicker=async()=>({createWritable:async()=>({
      write:window.fixtureSaveManifest,close:async()=>{window.fixtureSaved=true;}
    })});
  });
  await page.locator("#saveLesson").click();
  await page.locator("#prepare").click();
  await page.getByRole("button",{name:"保存复习清单"}).click();
  await page.waitForFunction(()=>window.fixtureSaved===true);
  assert.equal(new Set(files).size,4);
  const helper=fileURLToPath(new URL("../dist/ReviewMerge.exe",import.meta.url));
  const result=spawnSync(helper,[process.env.REVIEW_FFMPEG_DIR,manifest,output,"ENCODER,INSTRUCTOR"],{windowsHide:true,encoding:"utf8"});
  assert.equal(result.status,0,result.error?.message || result.stderr);
  const folders=await readdir(output);
  assert.equal(folders.length,1);
  await page.keyboard.press("Escape");
  await page.getByRole("button",{name:"打开本地视频"}).click();
  await page.locator("#local").setInputFiles(path.join(output,folders[0]));
  await page.waitForFunction(()=>document.querySelector("#courseName").textContent==="本地复习" && document.querySelectorAll("video").length===2 && document.querySelector("video.primary").readyState>=2);
  assert.ok(await page.locator("video.primary").evaluate(v=>Math.abs(v.duration-24)<.2));
  await page.locator("#play").click();
  await page.waitForFunction(()=>[...document.querySelectorAll("video")].every(v=>!v.paused && v.currentTime>0));
  const box=await page.locator("#seek").boundingBox();
  await page.mouse.click(box.x+box.width*.66,box.y+box.height/2);
  await page.waitForFunction(()=>[...document.querySelectorAll("video")].every(v=>v.currentTime>13 && v.readyState>=2));
  assert.equal(await page.locator("video").evaluateAll(v=>v.filter(x=>!x.muted).length),1);
  console.log("PASS offline UI round trip: 4 saved fixture tracks, player-created manifest, Windows merge, folder reimport, 2 cameras playing past seam.");
} finally {
  await browser.close(); await rm(work,{recursive:true,force:true});
}
