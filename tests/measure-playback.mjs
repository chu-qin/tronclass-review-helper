// Use the generated time-coded --long fixture to measure decoded media clocks in Chrome.
import {createRequire} from "node:module";
import assert from "node:assert/strict";
const {chromium}=createRequire(import.meta.url)(process.env.REVIEW_PLAYWRIGHT || "playwright");
const url=new URL(process.argv[2]);
if (url.hostname!=="127.0.0.1") throw Error("Expected the local time-coded fixture.");
const browser=await chromium.launch({channel:"chrome",headless:true});
try {
  const page=await browser.newPage();
  page.on("pageerror",e=>console.error("Fixture error:",e.message));
  await page.goto(url.href);
  await page.waitForFunction(()=>document.querySelector("video.primary")?.readyState>=2);
  await page.locator("#play").click();
  await page.waitForFunction(()=>[...document.querySelectorAll("video")].length===2 && [...document.querySelectorAll("video")].every(v=>!v.paused && v.currentTime>0));
  const heartbeat=setInterval(async()=>{try {console.log(await page.locator("#measurement").innerText({timeout:2000}));}catch{}},30000);
  heartbeat.unref();
  await page.waitForFunction(()=>document.querySelector("#measurement")?.textContent.includes("测量完成"),null,{timeout:660000,polling:1000});
  const result=await page.locator("#measurement").innerText();
  console.log(result); assert.ok(Number(result.match(/P95 ([\d.]+) ms/)[1])<=250);
} finally {await browser.close();}
