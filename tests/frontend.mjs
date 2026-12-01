// Run against the local browser fixture. Playwright is a development-only dependency.
import assert from "node:assert/strict";
import {mkdir} from "node:fs/promises";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {createRequire} from "node:module";
const require = createRequire(import.meta.url);
const {chromium} = require(process.env.REVIEW_PLAYWRIGHT || "playwright");
const base = new URL(process.argv[2]);
if (!["localhost","127.0.0.1"].includes(base.hostname)) throw Error("Use the synthetic local fixture.");
const output = process.argv[3];
if (output) await mkdir(output,{recursive:true});
const browser = await chromium.launch({channel:"chrome",headless:true});
try {
  const context = await browser.newContext({viewport:{width:1366,height:768},colorScheme:"light"});
  const page = await context.newPage(), errors=[];
  context.on("page",p=>p.on("pageerror",err=>errors.push(err.message)));
  page.on("pageerror",err=>errors.push(err.message));
  const capture = async (p,name,selector) => {
    if (output) await (selector ? p.locator(selector) : p).screenshot({animations:"disabled",path:path.join(output,name+".png")});
  };
  async function setTheme(p,mode) {
    await p.locator(".theme-trigger:visible").click();
    await p.locator(`[data-mode="${mode}"]:visible`).click();
    await p.waitForTimeout(520);
  }
  await context.addInitScript(() => {
    window.reveals=[];
    const animate=Element.prototype.animate;
    Element.prototype.animate=function(frames,options) {
      const animation=animate.call(this,frames,options);
      if(options?.pseudoElement==="::view-transition-new(root)") window.reveals.push({frames,options});
      return animation;
    };
  });
  await page.goto(new URL("/#1",base).href);
  await page.waitForFunction(()=>document.querySelector("video")?.readyState>=2);
  assert.equal(await page.locator(".lesson-row").count(),4);
  await page.locator("#play").click();
  await page.waitForFunction(()=>[...document.querySelectorAll("video")].every(v=>!v.paused && v.currentTime>0));
  await page.locator("#measure").click();
  await page.waitForFunction(()=>!document.querySelector("#seam").hidden);
  await capture(page,"播放器-白天");
  assert.ok((await page.locator("#play").boundingBox()).y<730);
  await page.evaluate(()=>{window.tracksBefore=[...document.querySelectorAll("video")];window.timeBefore=tracksBefore[0].currentTime;});
  await setTheme(page,"dark");
  assert.equal(await page.locator("html").getAttribute("data-theme"),"dark");
  assert.ok(await page.evaluate(()=>tracksBefore.every((v,i)=>v===document.querySelectorAll("video")[i] && !v.paused) && tracksBefore[0].currentTime>timeBefore && tracksBefore.filter(v=>!v.muted).length===1));
  const reveal=await page.evaluate(()=>window.reveals.at(-1));
  assert.ok(reveal.frames.clipPath[0].startsWith("circle(0px at ")); assert.equal(reveal.options.duration,420);
  const [radius,x,y]=reveal.frames.clipPath[1].match(/[\d.]+/g).map(Number);
  assert.ok(radius >= Math.hypot(Math.max(x,1366-x),Math.max(y,768-y)));
  await capture(page,"播放器-夜间");
  // Capture the real UI action while the first transition is still active.
  await page.evaluate(()=>{
    const widget=document.querySelector("header .appearance");
    for(const mode of ["light","dark","light","dark"]) {
      widget.querySelector(".theme-trigger").click();
      widget.querySelector('[data-mode="'+mode+'"]').click();
    }
  });
  await page.waitForTimeout(520);
  assert.equal(await page.locator("html").getAttribute("data-theme"),"dark");
  // Detect the original occlusion even when both video elements report a nonzero size.
  const insetVisible = async expected => {
    await page.waitForFunction(name => {
      const inset=document.querySelector("video.secondary"), box=inset?.getBoundingClientRect();
      if (inset?.title!==name || !box?.width) return false;
      return document.elementsFromPoint(box.x+box.width/2,box.y+box.height/2)
        .find(el=>el.tagName==="VIDEO")===inset;
    },expected);
  };
  await insetVisible("教师");
  await page.locator("#insetSwap").hover(); await page.locator("#hideInset").click();
  assert.equal(await page.locator("video.secondary").isVisible(),false);
  await page.locator("#restoreInset").click(); await insetVisible("教师");
  await page.locator("#insetSwap").click(); await insetVisible("课件");
  await page.locator("#insetSwap").click(); await insetVisible("教师");
  await page.locator("#full").click();
  assert.ok(await page.evaluate(()=>document.fullscreenElement?.id==="player"));
  // A stationary pointer and the last clicked fullscreen button must not pin the overlay.
  await page.locator("#full").hover();
  await page.waitForFunction(()=>getComputedStyle(document.querySelector(".transport")).opacity==="0");
  await page.mouse.move(420,230);
  await insetVisible("教师");
  await page.locator("#insetSwap").click(); await insetVisible("课件");
  await page.locator("#insetSwap").hover();
  await page.waitForFunction(()=>getComputedStyle(document.querySelector("#hideInset")).opacity==="1");
  await page.locator("#hideInset").click();
  assert.equal(await page.locator("video.secondary").isVisible(),false);
  assert.ok(await page.evaluate(()=>tracksBefore.every((v,i)=>v===document.querySelectorAll("video")[i] && !v.paused) && tracksBefore.filter(v=>!v.muted).length===1));
  await page.locator("#restoreInset").click(); await insetVisible("课件");
  await page.locator("#insetSwap").click(); await insetVisible("教师");
  await page.mouse.move(500,200);
  await page.waitForFunction(()=>document.querySelector("#player").dataset.idle==="true" && getComputedStyle(document.querySelector(".transport")).opacity==="0");
  assert.equal(await page.locator("#hideInset").evaluate(el=>getComputedStyle(el).opacity),"0");
  assert.ok(await page.evaluate(()=>document.querySelector(".stage").getBoundingClientRect().height===innerHeight &&
    !document.elementFromPoint(60,innerHeight-8)?.closest(".transport")));
  await capture(page,"全屏-观看");
  await page.mouse.move(501,201);
  await page.waitForFunction(()=>getComputedStyle(document.querySelector(".transport")).opacity==="1");
  await capture(page,"全屏-控制栏");
  await setTheme(page,"light");
  await page.locator("#full").click();
  await page.locator("#play").click();
  await page.locator("#parts button").nth(1).click();
  await page.waitForFunction(()=>document.querySelector("#parts button:nth-child(2)")?.getAttribute("aria-current")==="true");
  await page.locator("#search").fill("存储");
  assert.equal(await page.locator(".lesson-row").count(),1);
  await page.locator(".lesson-row").click();
  await page.waitForFunction(()=>document.querySelectorAll("video").length===1);
  assert.equal(await page.locator("#insetTools").isVisible(),false);
  assert.equal(await page.locator("#restoreInset").isVisible(),false);
  await page.locator("#search").fill("");
  await page.locator(".lesson-row").first().click();
  await page.locator("video.secondary").waitFor();
  await page.locator("video.secondary").dispatchEvent("waiting");
  assert.match(await page.locator("#sync").innerText(),/缓冲/);
  await page.locator("video.secondary").dispatchEvent("canplay");
  assert.equal(await page.locator("#sync").innerText(),"");
  await page.locator("#saveLesson").click();
  assert.match(await page.locator("#saveSummary").innerText(),/2 个课时.*4 个视频/);
  await page.locator("#camera").selectOption("ENCODER");
  assert.match(await page.locator("#saveSummary").innerText(),/2 个视频/);
  await page.keyboard.press("Escape");
  await page.setViewportSize({width:1920,height:1080});
  assert.ok((await page.locator("#play").boundingBox()).y<1080);
  await page.setViewportSize({width:420,height:790});
  await page.locator("#showList").click(); await capture(page,"窄窗选集");
  await page.locator(".lesson-row").first().click();
  assert.equal(await page.locator("#listDrawer").evaluate(el=>el.open),false);
  const popup = await context.newPage();
  await popup.setViewportSize({width:404,height:650});
  await popup.goto(new URL("/popup.html",base).href);
  await popup.locator(".resource").first().waitFor();
  const batch = await context.newPage();
  await batch.goto(new URL("/batch.html#1",base).href);
  await batch.locator(".row").first().waitFor(); await batch.locator("#all").check();
  assert.match(await batch.locator("#start").textContent(),/2/);
  for (const [mode,name] of [["light","白天"],["dark","夜间"]]) {
    await setTheme(popup,mode);
    await batch.waitForFunction(mode=>document.documentElement.dataset.theme===mode,mode);
    await capture(popup,"插件弹窗-"+name,"body"); await capture(batch,"批量下载-"+name);
  }
  await page.reload(); await page.waitForFunction(()=>document.documentElement.dataset.theme==="dark");
  await popup.emulateMedia({reducedMotion:"reduce"});
  const countBefore=await popup.evaluate(()=>window.reveals.length);
  await setTheme(popup,"system");
  assert.equal(await popup.evaluate(()=>window.reveals.length),countBefore);
  await popup.emulateMedia({colorScheme:"dark"});
  await popup.waitForFunction(()=>document.documentElement.dataset.theme==="dark");
  await popup.emulateMedia({colorScheme:"light"});
  await popup.waitForFunction(()=>document.documentElement.dataset.theme==="light");
  if (process.argv[4]) {
    const sample = await context.newPage();
    await sample.goto(pathToFileURL(path.resolve(process.argv[4])).href);
    const inner = sample.frameLocator("iframe");
    await inner.locator(".lesson-row").first().waitFor();
    await inner.locator("#play").click();
    await inner.locator("video.primary").evaluate(v=>new Promise(resolve=>v.requestVideoFrameCallback(resolve)));
    await sample.getByRole("button",{name:"插件弹窗",exact:true}).click();
    await inner.locator(".resource").first().waitFor();
    await inner.locator("#review").click();
    await inner.locator(".lesson-row").first().waitFor();
    await sample.close();
  }
  assert.deepEqual(errors,[]);
  console.log("Chrome UI checks passed: dual playback, themes, fullscreen, search, drawer, segments, batch selection, persistence and reduced motion.");
} finally { await browser.close(); }
