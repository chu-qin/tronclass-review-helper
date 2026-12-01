// A real byte-range request against the --long fixture verifies seeking outside buffered media.
import {createRequire} from "node:module";
import assert from "node:assert/strict";
const {chromium}=createRequire(import.meta.url)(process.env.REVIEW_PLAYWRIGHT || "playwright");
const url=new URL(process.argv[2]);
if(url.hostname!=="127.0.0.1") throw Error("Expected the local time-coded fixture.");
const browser=await chromium.launch({channel:"chrome",headless:true});
try {
  const page=await browser.newPage();
  const ranges=[];
  page.on("request",request=>{if(new URL(request.url()).pathname.endsWith(".mp4"))ranges.push(request.headers().range);});
  // Limit throughput so Chrome cannot buffer the complete local file before the gesture.
  const session=await page.context().newCDPSession(page);
  await session.send("Network.enable");
  await session.send("Network.emulateNetworkConditions",{offline:false,latency:30,downloadThroughput:700000,uploadThroughput:1000000});
  await page.goto(url.href);
  await page.waitForFunction(()=>document.querySelector("video.primary")?.readyState>=2);
  const before=await page.locator("video.primary").evaluate(v=>({end:v.buffered.end(v.buffered.length-1),duration:v.duration}));
  const target=Math.floor(before.duration*.87);
  assert.ok(target>before.end+5);
  const seek=page.locator("#seek");
  const box=await seek.boundingBox();
  await page.mouse.click(box.x+box.width*.87,box.y+box.height/2);
  await page.locator("#play").click();
  await page.waitForFunction(t=>[...document.querySelectorAll("video")].every(v=>!v.paused && v.readyState>=2 && Math.abs(v.currentTime-t)<8),target);
  assert.ok(ranges.some(range=>/^bytes=[1-9]/.test(range)));
  console.log("Initial buffer",before.end.toFixed(1),"s; far seek",target,"s; both cameras playing; non-zero Range request observed.");
} finally {await browser.close();}
