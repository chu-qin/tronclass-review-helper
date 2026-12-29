import { lessons, day, timeRange, displayLessonTitle, sameClass, cameras, cameraName, formatTime, locate, parseLocal, syncTarget } from "./review-model.js";

const ui = Object.fromEntries([...document.querySelectorAll("[id]")].map(el => [el.id,el]));
const tabId = Number(location.hash.slice(1));
let context, rows = [], groups = [], group = -1, part = 0, generation = 0, catalogGeneration = 0;
let master, follower, swapped = false, local = false, lastSave = 0, refreshUsed = false;
let primaryCamera = "ENCODER";
let storeKey, marks = {}, edits = {}, files = new Map(), mediaUrls = [];
let exportJob, dragging = false, metadataJob, currentRow;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const active = () => groups[group]?.[part];
const say = text => { ui.status.textContent = text; };
function button(label, action, selected = false) {
  const b = document.createElement("button"); b.textContent = label;
  b.setAttribute("aria-current", String(selected)); b.onclick = action; return b;
}
async function send(payload) {
  const result = await chrome.runtime.sendMessage({tabId, pageUrl: context?.pageUrl, ...payload});
  if (!result?.ok) throw Error(result?.error || "请保留课程标签页，重新从插件打开复习室。");
  return result;
}
function persist(suffix, value) {
  if (storeKey) chrome.storage.local.set({[storeKey + suffix]: value}).catch(() => say("浏览器未能保存本地设置。"));
}
function save(force = false) {
  if (!master || !active() || master.readyState < 1 || (!force && Date.now()-lastSave < 3000)) return;
  lastSave = Date.now();
  const id = active().activityId;
  marks[id] = {...marks[id], updated:Date.now(), time:master.currentTime, duration:master.duration, offset:Number(ui.offset.value)};
  marks.last = id;
  persist(":progress",marks);
}
function release() {
  generation++;
  finishDrag(false);
  metadataJob?.abort(); metadataJob=null; ui.measure.textContent="显示整节进度";
  const elements = [...ui.screen.querySelectorAll("video")];
  master = follower = null; ui.soundOptions.hidden = true;
  ui.screen.replaceChildren(); ui.insetTools.hidden = ui.restoreInset.hidden = ui.retry.hidden = true;
  showControls();
  ui.player.dataset.loading = "false"; ui.previewTime.hidden = true; dragging = false;
  for (const v of elements) { v.pause(); v.removeAttribute("src"); v.load(); }
  mediaUrls.forEach(url => URL.revokeObjectURL(url)); mediaUrls = [];
  ui.play.dataset.playing = "false"; ui.play.textContent = "播放"; ui.sync.textContent = "";
}
function duration(p) { return marks[p.activityId]?.duration || p.duration || null; }
function times() {
  const parts = groups[group] || [], lengths = parts.map(duration);
  const full = lengths.length > 0 && lengths.every(t => Number.isFinite(t) && t > 0);
  ui.measure.disabled = Boolean(metadataJob);
  ui.measure.hidden = full || parts.length < 2 || !active() || (!local && parts.some(p => !p.supported));
  const before = full ? lengths.slice(0,part).reduce((a,b)=>a+b,0) : 0;
  const total = full ? lengths.reduce((a,b)=>a+b,0) : lengths[part];
  ui.seam.hidden = !full || parts.length < 2;
  if (!ui.seam.hidden) ui.seam.style.left = (lengths[0] / total * 100) + "%";

  ui.seek.disabled = !master || !total; ui.seek.max = total || 0; if (!dragging) ui.seek.value = before + (master?.currentTime || 0);
  ui.clock.textContent = formatTime(Number(ui.seek.value));
  ui.playedFill.style.width = (total ? Number(ui.seek.value) / total * 100 : 0) + "%";
  ui.total.textContent = formatTime(total);
  ui.total.title = !full && parts.length > 1 ? "当前课时时长" : "整节时长";
  ui.seek.setAttribute("aria-valuetext", ui.clock.textContent + " / " + ui.total.textContent);
  const buffered = master?.buffered;
  const regions = [];
  if (buffered && total) {
    for (let i=0; i<buffered.length; i++) {
      regions.push(`transparent ${(before+buffered.start(i))/total*100}%, var(--muted) 0 ${(before+buffered.end(i))/total*100}%, transparent 0`);

    }
  }
  ui.bufferFill.style.background = regions.length ? "linear-gradient(to right,transparent 0%," + regions.join(",") + ",transparent 100%)" : "none";
  return {full, lengths};
}
function lessonTitle(parts) {
  const title = displayLessonTitle(parts,rows,context?.title);
  if (local || title !== timeRange(parts)) return title;
  const date = day(parts[0].start);
  const sameDay = groups.filter(items => day(items[0].start) === date);
  const ordinal = sameDay.length > 1 ? " · 第 " + (sameDay.indexOf(parts) + 1) + " 节" : "";
  return "课堂录播" + ordinal;
}
function locateCurrent() {
  if (!currentRow) return;
  const list = ui.list.getBoundingClientRect(), row = currentRow.getBoundingClientRect();
  if (row.top < list.top || row.bottom > list.bottom) {
    ui.list.scrollTo({top:ui.list.scrollTop + row.top - list.top - (list.height-row.height)/2,
      behavior:reducedMotion.matches ? "instant" : "smooth"});
  }
}

function renderList(filterChanged = false) {
  const scroll = ui.list.scrollTop, query = ui.search.value.trim().toLocaleLowerCase();
  const restoreFocus = document.activeElement && ui.list.contains(document.activeElement);
  currentRow = null;
  ui.list.replaceChildren();
  let count = 0;
  groups.forEach((parts,index) => {
    const date = local ? "" : day(parts[0].start);
    const period = timeRange(parts), title = lessonTitle(parts);
    if (![date,period,title,...parts.map(p => p.title)].join(" ").toLocaleLowerCase().includes(query)) return;
    const row = button("", () => {
      if (ui.listDrawer.open) ui.listDrawer.close();
      if (index === group && master && !master.error) {
        if (master.paused) play();
        return;
      }
      select(index);
    }, index === group);
    row.className = "lesson-row"; row.title = parts.map(p => p.title).join(" / ");
    const number = document.createElement("span");
    number.className = "index";
    number.setAttribute("aria-hidden","true");
    if (index === group) {
      currentRow = row;
      number.append(document.createElement("i"), document.createElement("i"), document.createElement("i"));
    } else number.textContent = String(index+1).padStart(2,"0");
    const name = document.createElement("strong"), meta = document.createElement("small");
    name.textContent = title;
    const mark = parts.reduce((best,p) => (marks[p.activityId]?.updated || 0) > (marks[best.activityId]?.updated || 0) ? p : best);
    const time = marks[mark.activityId]?.time;
    const resume = time > 0 && index !== group ? (parts.length === 2 ? ["上半节 ","下半节 "][parts.indexOf(mark)] : "") + formatTime(time) : "";
    const detail = !local && period ? period : parts.length === 2 ? "两个课时" : "单课时";
    meta.textContent = [date,detail,resume && "续播 " + resume].filter(Boolean).join(" · ");
    row.append(number,name,meta); ui.list.append(row); count++;
  });
  ui.lessonCount.textContent = (query ? count+" / " : "") + groups.length + " 节";
  ui.locate.disabled = !groups.length;
  if (!count) {
    const note = document.createElement("p"); note.className="empty";
    note.textContent = query ? "没有匹配的课节" : "暂无课节";
    if (query) note.append(button("清空搜索",()=>{ui.search.value="";renderList();ui.search.focus();}));
    ui.list.append(note);
  }
  ui.list.scrollTop = filterChanged ? 0 : scroll;
  if (restoreFocus) currentRow?.focus({preventScroll:true});
  if (!filterChanged) locateCurrent();
}
function render() {
  renderList(); ui.parts.replaceChildren(); ui.partner.replaceChildren();
  groups.forEach((items,i) => {
    if (i === group || local || items.length !== 1) return;
    const option = document.createElement("option");
    option.value = items[0].activityId;
    option.textContent = [day(items[0].start),timeRange(items),items[0].title].filter(Boolean).join(" · ");
    ui.partner.append(option);
  });
  const parts = groups[group] || [];
  parts.forEach((p,i) => {
    const item = button(parts.length === 2 ? ["上半节","下半节"][i] : "本课时", () => openPart(i,0,true), i === part);
    item.title = p.title; ui.parts.append(item);
  });
  ui.title.textContent = parts.length ? lessonTitle(parts) : "选择一节课";
  ui.title.title = ui.title.textContent;
  ui.courseName.textContent = local ? "本地复习" : (context?.title || "").replace(/\s*[-–—]\s*畅课\s*$/, "");
  ui.lessonDate.textContent = !local && parts.length ? [day(parts[0].start),timeRange(parts)].filter(Boolean).join("  ") : "";
  ui.idle.hidden = Boolean(master);
  ui.idleTitle.textContent = parts.length ? "当前课节暂时无法播放" : "打开本地视频开始复习";
  ui.groupTools.disabled = !active();
  ui.groupPanel.dataset.local = String(local);
  ui.original.hidden = local || !active(); ui.saveLesson.hidden = local;
  ui.refresh.hidden = !tabId || local;
  ui.workspace.dataset.offlineStart = String(!groups.length && (!tabId || local));
  ui.search.disabled = !groups.length;
  ui.returnOnline.hidden = !local || !tabId;
  ui.back.disabled = ui.forward.disabled = !master;
  ui.layout.disabled = !follower;
  ui.corner.disabled = !follower || ui.layout.value !== "inset";
  ui.saveLesson.disabled = local || !parts.length || parts.some(p => !p.supported);
  updateSummary();
  ui.original.disabled = local || !active(); ui.split.disabled = local || parts.length !== 2;
  ui.combine.disabled = local || parts.length !== 1 || !ui.partner.length;
  ui.reset.disabled = local || !Object.keys(edits).length;
  ui.prepare.disabled = local || !parts.length || parts.some(p => !p.supported) || Boolean(exportJob);
  ui.prev.disabled = group <= 0; ui.next.disabled = group < 0 || group >= groups.length-1;
  ui.play.disabled = !master; ui.swap.disabled = ui.offset.disabled = !follower;
  times();
}
function updateSummary() {
  const count = groups[group]?.length || 0, views = ui.camera.value === "both" ? 2 : 1;
  ui.saveSummary.textContent = count + " 个课时 · " + views + " 个机位 · 预计 " + count * views + " 个视频";
}
function select(index, resume = true, autoplay = true) {
  if (!groups[index]) return;
  save(true); release(); group = index;
  const parts = groups[index];
  const i = resume ? parts.reduce((best,p,n) => (marks[p.activityId]?.updated || 0) > (marks[parts[best].activityId]?.updated || 0) ? n : best, 0) : 0;
  openPart(i, resume ? marks[parts[i].activityId]?.time || 0 : 0, autoplay);
}
function style() {
  if (!master) return;
  master.className = swapped && follower ? "secondary" : "primary";
  if (follower) follower.className = swapped ? "primary" : "secondary";
  ui.screen.dataset.layout = follower ? ui.layout.value : "one";
  ui.corner.disabled = !follower || ui.layout.value !== "inset";
  ui.screen.dataset.corner = ui.corner.value;
  ui.insetTools.hidden = !follower || ui.layout.value !== "inset";
  ui.restoreInset.hidden = !follower || ui.layout.value !== "one";
  if (follower) {
    const camera = (swapped ? master : follower).title;
    ui.swapLabel.textContent = camera + " · 切换";
    ui.insetSwap.setAttribute("aria-label","将" + camera + "切为主画面");
    ui.restoreInset.title = "打开" + camera + "小窗";
  }
}
function catchUp(force = false) {
  if (!follower || !master || follower.readyState < 1) return;
  const target = syncTarget(master.currentTime, Number(ui.offset.value) || 0, follower.duration);
  if (Math.abs(follower.currentTime-target) > (force ? 0.04 : 0.18) && !follower.seeking) follower.currentTime = target;
  if (master.paused || master.seeking || master.readyState < 3 || target >= follower.duration || master.currentTime + Number(ui.offset.value) < 0) follower.pause();
  else if (follower.paused && follower.readyState >= 2) follower.play().catch(()=>{});
}
function play() {
  const video = master;
  if (video) video.play().catch(error => { if (master === video && error.name !== "AbortError") say("请点击播放；若仍失败，可打开课程原页。"); });
}
async function openPart(index, at = 0, autoplay = false, retry = false) {
  save(true); release(); part = index; const token = generation;
  const p = active(); refreshUsed = retry; swapped = false;
  ui.offset.value = marks[p.activityId]?.offset ?? p.offset ?? 0;
  ui.player.dataset.loading = String(local || !!p.supported);
  render();
  if (!local && !p.supported) { say("此课时请在课程原页观看。"); return; }
  say("正在打开" + p.title + "…");
  try {
    let tracks;
    if (local) {
      tracks = Object.entries(p.files).map(([camera,name]) => {
        const file = files.get(name); if (!file) throw Error("文件夹中缺少 " + name);
        const url = URL.createObjectURL(file); mediaUrls.push(url);
        return {camera,url,silent:p.silent.includes(camera)};
      });
    } else tracks = (await send({type:"PLAYBACK",activityId:p.activityId,catalogPage:p.catalogPage})).tracks;
    if (token !== generation) return;
    const preferred = marks[p.activityId]?.sound;
    const priority = t => t.silent ? 2 : t.camera === preferred ? 0 : 1;
    tracks = [...tracks].sort((a,b) => priority(a) - priority(b));
    const audible = tracks.filter(t=>!t.silent);
    ui.soundOptions.hidden = audible.length < 2;
    ui.sound.replaceChildren();
    for (const track of audible) {
      const option=document.createElement("option");
      option.value=track.camera;option.textContent=cameraName[track.camera];ui.sound.append(option);
    }
    const videos = tracks.map(track => {
      const v = document.createElement("video"); v.playsInline = true; v.preload = "metadata";
      v.title = cameraName[track.camera]; v.dataset.camera = track.camera; v.defaultPlaybackRate = v.playbackRate = Number(ui.rate.value);
      v.style.viewTransitionName = ui.screen.childElementCount ? "camera-b" : "camera-a";
      v.onclick = () => {
        if (v.classList.contains("secondary") && ui.layout.value === "inset") ui.swap.click();
        else ui.play.click();
      };
      ui.screen.append(v); return v;
    });
    [master,follower] = videos;
    swapped = Boolean(follower && tracks[0].camera !== primaryCamera);
    ui.sound.onchange=()=>{
      if (!follower || !active() || ui.sound.value===tracks[0].camera) return;
      const at=follower.readyState>=1 ? follower.currentTime : Math.max(0,master.currentTime + Number(ui.offset.value || 0));
      const playing=!master.paused, offset= -Number(ui.offset.value || 0), sound=ui.sound.value;
      save(true); release();
      marks[p.activityId]={...marks[p.activityId],time:at,offset,sound,duration:null};
      persist(":progress",marks); openPart(index,at,playing);
    };
    if (!master) throw Error("没有可播放画面。");
    master.muted = tracks[0].silent; master.volume = Number(ui.volume.value);
    if (follower) follower.muted = true;
    const on = (el,name,fn) => el?.addEventListener(name,() => { if (generation === token) fn(); });
    on(master,"loadeddata",()=>{ui.player.dataset.loading="false";});
    on(master,"canplay",()=>{ui.player.dataset.loading="false";});
    on(master,"loadedmetadata",() => {
      marks[p.activityId] = {...marks[p.activityId],duration:master.duration};
      if (Number.isFinite(master.duration)) master.currentTime = Math.max(0,Math.min(at, master.duration - 0.1));
      times(); say(tracks.map(t=>cameraName[t.camera]).join(" + ") + " · " + (local ? "本地播放" : "在线播放"));
      if (autoplay) play();
      else if (at > 0) ui.play.textContent = "继续播放 · " + formatTime(at);
    });
    on(master,"error",() => {
      ui.player.dataset.loading="false";
      if (!local && !refreshUsed && [2,4].includes(master.error?.code)) {
        openPart(index, master.currentTime || at, autoplay || !master.paused,true); return;
      }
      ui.retry.hidden = false;
      say(local ? "Chrome 无法解码该文件，请检查视频格式。" : "视频无法播放。请检查登录与网络，或打开课程原页。");
    });
    on(master,"playing",()=>{ui.player.dataset.loading="false";ui.play.dataset.playing="true";ui.play.textContent="暂停";showControls();catchUp(true);});
    on(master,"pause",()=>{ui.play.dataset.playing="false";ui.play.textContent="播放";showControls();follower?.pause();save(true);});
    on(master,"waiting",()=>{ui.player.dataset.loading="true";follower?.pause();});
    on(master,"seeked",()=>catchUp(true));
    on(master,"timeupdate",()=>{times();catchUp();save();});
    on(master,"ended",()=>{if (part+1 < groups[group].length) openPart(part+1,0,true); else if (ui.auto.checked && group+1 < groups.length) select(group+1,false);});
    on(follower,"waiting",()=>{ui.sync.textContent="副画面缓冲中，主画面继续播放。";});
    on(follower,"canplay",()=>{ui.sync.textContent="";catchUp(true);});
    on(follower,"error",()=>{ui.sync.textContent="副画面暂时不可用，主画面可继续观看。";
      if (!local && !refreshUsed) ui.sync.append(button("重新获取机位",()=>openPart(index,master.currentTime,!master.paused,true)));
    });
    videos.forEach((v,i)=>{v.src = tracks[i].url;});
    render();style();
  } catch(error) { if (token === generation) { ui.player.dataset.loading="false"; ui.retry.hidden = false; say(error.message); } }
}
function clearCatalog() {
  save(true); release(); groups=[]; rows=[]; group=-1; files.clear(); storeKey=null; marks={}; edits={}; context=null; render();
}
async function settings(key) {
  const saved = await chrome.storage.local.get([key+":progress",key+":groups"]);
  return [saved[key+":progress"] || {},saved[key+":groups"] || {}];
}
async function catalog() {
  const ver = ++catalogGeneration; local=false; ui.search.value=""; clearCatalog(); ui.refresh.disabled=true; ui.player.dataset.loading="true"; say("正在读取课程目录…");
  try {
    const res = await send({type:"CATALOG",kind:"lesson"});
    const key = "review:" + new URL(res.pageUrl).origin + "/" + res.courseId;
    const saved = await settings(key); if (ver !== catalogGeneration) return;
    ui.player.dataset.loading="false"; context=res; storeKey=key; [marks,edits]=saved; rows=res.rows; groups=lessons(rows,edits);
    if (groups.length) select(Math.max(0,groups.findIndex(g=>g.some(p=>p.activityId===marks.last))),true,false);
    else {render();say("目录中没有已开放的录播。");}
  } catch(e) {
    if (ver === catalogGeneration) { ui.player.dataset.loading="false"; say(e.message+" 也可以打开离线文件夹。"); }
  } finally { if (ver === catalogGeneration) ui.refresh.disabled=false; }
}
ui.local.onchange = async () => {
  const chosen = [...ui.local.files]; ui.local.value=""; if (!chosen.length) return;
  ui.importError.textContent=""; ui.importPanel.close(); const ver=++catalogGeneration;local=true;ui.search.value="";clearCatalog();
  try {
    const found = [], index = new Map(chosen.map(f=>[f.webkitRelativePath,f]));
    for (const f of chosen.filter(f=>f.name.endsWith(".review.json"))) {
      if (f.size > 128000) throw Error("复习清单过大。");
      const data=JSON.parse(await f.text()), parts=parseLocal(data);
      const folder=f.webkitRelativePath.slice(0,-f.name.length);
      for (const p of parts) {
        p.activityId=f.webkitRelativePath+"/"+p.activityId;
        for (const [cam,name] of Object.entries(p.files)) p.files[cam]=folder+name;
      }
      found.push(parts);
    }
    if (!found.length) throw Error("请选择含 .review.json 清单和 MP4 的文件夹。");
    const key = "offline:" + (chosen[0].webkitRelativePath.split("/")[0]);
    const saved = await settings(key); if (ver !== catalogGeneration) return;
    storeKey=key; [marks]=saved; files=index; groups=found; select(Math.max(0,groups.findIndex(g=>g.some(p=>p.activityId===marks.last))),true,false);
  } catch(e) {if (ver === catalogGeneration) say(e.message);}
};
function regroup(change) {
  const id = active()?.activityId; save(true);release();change();persist(":groups",edits);
  groups=lessons(rows,edits);group=-1;select(Math.max(0,groups.findIndex(g=>g.some(p=>p.activityId===id))),true,false);
}
ui.split.onclick=()=>{const parts=groups[group];regroup(()=>parts.forEach(p=>{edits[p.activityId]=null;}));};
ui.combine.onclick=()=>{
  const a=active(), b=rows.find(p=>p.activityId===ui.partner.value);
  if (!b || !sameClass(a,b)) {say("这两个课时的班级不匹配。");return;}
  regroup(()=>{edits[a.activityId]=b.activityId;edits[b.activityId]=a.activityId;});
};
ui.reset.onclick=()=>regroup(()=>{edits={};});
ui.full.onclick=()=>document.fullscreenElement ? document.exitFullscreen() : ui.player.requestFullscreen().catch(()=>say("浏览器暂时无法进入全屏。"));
ui.refresh.onclick=catalog; ui.returnOnline.onclick=catalog; ui.prev.onclick=()=>select(group-1); ui.next.onclick=()=>select(group+1);
let feedbackTimer;
function feedback(message) {
  clearTimeout(feedbackTimer);
  ui.feedback.textContent = message;
  ui.feedback.hidden = false;
  if (!reducedMotion.matches) {
    ui.feedback.getAnimations().forEach(animation=>animation.cancel());
    ui.feedback.animate([{opacity:0},{opacity:1,offset:.18},{opacity:1,offset:.72},{opacity:0}],{duration:650});
  }
  feedbackTimer = setTimeout(()=>{ui.feedback.hidden=true;},650);
}
ui.play.onclick=()=>{
  if (!master) return;
  if (master.paused) play(); else master.pause();
};
function jump(delta) {
  if (!master || ui.seek.disabled) return;
  times();
  ui.seek.value = Number(ui.seek.value) + delta;
  ui.seek.onchange();
  feedback(delta > 0 ? "+5 秒" : "−5 秒");
}
ui.back.onclick = () => jump(-5);
ui.forward.onclick = () => jump(5);
function seekPreview(event) {
  if (ui.seek.disabled) return;
  const rect = ui.seek.getBoundingClientRect();
  const x = Math.max(0,Math.min(rect.width,event.clientX - rect.left));
  const second = Number(ui.seek.max) * Math.min(1,Math.max(0,(x-6)/(rect.width-12)));
  const prefix = ui.seam.hidden ? "" : second < duration(groups[group][0]) ? "上半节 · " : "下半节 · ";
  ui.previewTime.textContent = prefix + formatTime(second);
  ui.previewTime.hidden = false;
  ui.previewTime.style.left = Math.max(68,Math.min(rect.width-68,x)) + "px";
}
ui.seek.onpointerdown=event=>{dragging=true;seekPreview(event);};
ui.seek.onpointermove=seekPreview;
ui.seek.onpointerleave=()=>{ui.previewTime.hidden=true;};
ui.seek.onpointercancel=ui.seek.onpointerup=()=>{dragging=false;ui.previewTime.hidden=true;};
ui.seek.onchange=()=>{if (!master) return; const value=Number(ui.seek.value), {full,lengths}=times();
  const pos=full ? locate(value,lengths) : {index:part,time:value};
  if (pos.index!==part) openPart(pos.index,pos.time,!master.paused);
  else { master.currentTime=pos.time; times(); }
};
ui.rate.onchange=()=>{for (const v of [master,follower]) if(v) v.defaultPlaybackRate=v.playbackRate=Number(ui.rate.value);};
ui.swap.onclick = () => {
  if (!follower) return;
  const videos = [master,follower];
  const old = videos.map(v => v.getBoundingClientRect());
  for (const v of videos) v.getAnimations().forEach(animation => animation.cancel());
  swapped = !swapped; primaryCamera = (swapped ? follower : master).dataset.camera; style();
  if (ui.layout.value === "one" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  videos.forEach((v,i) => {
    const rect = v.getBoundingClientRect(), prev = old[i];
    if (!rect.width || !rect.height) return;
    v.animate([{transformOrigin:"0 0",transform:`translate(${prev.x-rect.x}px,${prev.y-rect.y}px) scale(${prev.width/rect.width},${prev.height/rect.height})`},
      {transformOrigin:"0 0",transform:"none"}],{duration:235,easing:"cubic-bezier(.2,.75,.24,1)"});
  });
};
// A click swaps cameras. Dragging only repositions the inset, without touching playback.
let insetDrag, dragged = false;
ui.insetSwap.onpointerdown = event => {
  if (!event.isPrimary || event.button !== 0 || !follower) return;
  const video = swapped ? master : follower;
  dragged = false;
  ui.insetSwap.setPointerCapture(event.pointerId);
  insetDrag = {id:event.pointerId, video, x:event.clientX, y:event.clientY,
    start:ui.insetTools.getBoundingClientRect(), bounds:ui.screen.getBoundingClientRect()};
};
ui.insetSwap.onpointermove = event => {
  const drag = insetDrag;
  if (!drag || event.pointerId !== drag.id) return;
  const {start,bounds,video} = drag;
  const dx = event.clientX-drag.x, dy = event.clientY-drag.y;
  if (!dragged && Math.hypot(dx,dy)<6) return;
  dragged = true;
  const left = Math.min(bounds.right-start.right,Math.max(bounds.left-start.left,dx));
  const top = Math.min(bounds.bottom-start.bottom,Math.max(bounds.top-start.top,dy));
  video.style.translate = ui.insetTools.style.translate = left+"px "+top+"px";
};
function finishDrag(drop) {
  if (!insetDrag) return;
  const {bounds,video} = insetDrag;
  insetDrag = null;
  const rect = ui.insetTools.getBoundingClientRect();
  video.style.translate = ui.insetTools.style.translate = "";
  if (!dragged || !drop) return;
  const top = rect.top + rect.height/2 < bounds.top + bounds.height/2;
  const left = rect.left + rect.width/2 < bounds.left + bounds.width/2;
  ui.corner.value = (top ? "top-" : "") + (left ? "left" : "right");
  style();
  const end = ui.insetTools.getBoundingClientRect();
  if (!reducedMotion.matches) for (const el of [video,ui.insetTools]) {
    el.animate([{translate:(rect.left-end.left)+"px "+(rect.top-end.top)+"px"},{translate:"none"}],
      {duration:210,easing:"cubic-bezier(.2,.75,.24,1)"});
  }
}
ui.insetSwap.onpointerup = () => finishDrag(true);
ui.insetSwap.onlostpointercapture = () => finishDrag(false);
ui.insetSwap.onclick = event => {
  if (!event.detail || !dragged) ui.swap.click();
};
ui.hideInset.onclick = () => {
  ui.layout.value = "one";
  style(); showControls(); ui.restoreInset.focus({preventScroll:true});
};
ui.restoreInset.onclick = () => {
  ui.layout.value = "inset";
  style(); showControls(); ui.insetSwap.focus({preventScroll:true});
  if (!reducedMotion.matches) ui.screen.querySelector(".secondary")?.animate(
    [{opacity:0,transform:"scale(.91)"},{opacity:1,transform:"none"}],{duration:190,easing:"ease-out"});
};
ui.layout.onchange = ui.corner.onchange = style;
ui.offset.onchange=()=>{ui.offset.value=Math.max(-60,Math.min(60, Number(ui.offset.value)||0));catchUp(true);save(true);};
ui.original.onclick=()=>{if(context && active()) chrome.tabs.create({url:new URL("/course/"+context.courseId+"/learning-activity#/"+active().activityId,context.pageUrl).href});};
ui.forget.onclick=async()=>{if (!storeKey || !confirm("清除此课程所有课节的观看进度及机位校准？")) return; const key=storeKey; release(); marks={}; await chrome.storage.local.remove(key+":progress");
  if (key===storeKey && active()) openPart(0,0,false);};
window.addEventListener("pagehide",()=>{save(true);release();});
setInterval(catchUp,200);
ui.retry.onclick = () => { if (active()) openPart(part, master?.currentTime || marks[active().activityId]?.time || 0, true); };
let controlsTimer;
function showControls() {
  clearTimeout(controlsTimer); ui.player.dataset.idle = "false";
  if (document.fullscreenElement === ui.player && master && !master.paused)
    controlsTimer = setTimeout(() => {
      if (!dragging && !insetDrag && !ui.player.matches(":has(.theme-menu:not([hidden]))") &&
          !(keyboardControls && ui.player.contains(document.activeElement)) && !document.querySelector("dialog[open]"))
        ui.player.dataset.idle = "true";
    },2400);
}
let keyboardControls = false;
for (const event of ["pointermove","pointerdown","pointerup","pointercancel"]) ui.player.addEventListener(event,() => {
  keyboardControls = false; showControls();
});
for (const event of ["focusin","focusout","change"]) ui.player.addEventListener(event,showControls);
document.addEventListener("keydown",event => {
  if (document.fullscreenElement !== ui.player) return;
  if (event.key === "Tab") keyboardControls = true;
  showControls();
},true);
document.addEventListener("fullscreenchange",() => {
  ui.full.setAttribute("aria-label",ui.full.title = document.fullscreenElement === ui.player ? "退出全屏" : "全屏");
  showControls();
});
new ResizeObserver(([entry]) => {
  ui.player.style.setProperty("--transport-height",entry.borderBoxSize[0].blockSize + "px");
}).observe(ui.transport);
ui.search.oninput = () => renderList(true);
ui.locate.onclick = () => {ui.search.value="";renderList();currentRow?.focus({preventScroll:true});};
ui.seek.oninput = () => { ui.clock.textContent = formatTime(Number(ui.seek.value)); ui.playedFill.style.width = (Number(ui.seek.value)/Number(ui.seek.max)*100)+"%"; };
let lastVolume = 1;
ui.volume.oninput = () => {
  const level = Number(ui.volume.value);
  if (level > 0) lastVolume = level;
  if (master) master.volume = level;
  ui.mute.setAttribute("aria-pressed",String(!level));
  ui.mute.title = level ? "静音（M）" : "恢复声音（M）";
  ui.volume.style.setProperty("--level",level*100+"%");
  ui.volume.setAttribute("aria-valuetext",Math.round(level*100)+"%");
};
ui.mute.onclick = () => {
  ui.volume.value = Number(ui.volume.value) ? "0" : String(lastVolume);
  ui.volume.oninput();
  feedback(Number(ui.volume.value) ? "音量 " + Math.round(lastVolume*100)+"%" : "已静音");
};
ui.camera.onchange = updateSummary;
for (const trigger of document.querySelectorAll("[data-open]")) {
  trigger.onclick = () => document.getElementById(trigger.dataset.open).showModal();
}
for (const dialog of document.querySelectorAll("dialog:not(#listDrawer)")) {
  dialog.addEventListener("close",showControls);
  dialog.setAttribute("aria-label",dialog.querySelector("h2").textContent);
  const close = button("×",() => dialog.close()); close.className = "close-dialog"; close.setAttribute("aria-label","关闭"); dialog.append(close);
}
for (const panel of document.querySelectorAll("dialog")) {
  panel.addEventListener("click",event=>{
    if (event.target !== panel) return;
    const rect = panel.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) panel.close();
  });
}
const wide = matchMedia("(min-width:960px)");
function setCollapsed(collapsed) {
  const start = ui.player.getBoundingClientRect();
  ui.workspace.dataset.collapsed = String(collapsed);
  if (!reducedMotion.matches) {
    const end = ui.player.getBoundingClientRect();
    ui.player.getAnimations().forEach(animation=>animation.cancel());
    ui.player.animate([
      {transformOrigin:"0 0",transform:`translateX(${start.left-end.left}px) scale(${start.width/end.width},${start.height/end.height})`},
      {transformOrigin:"0 0",transform:"none"}],{duration:245,easing:"cubic-bezier(.2,.75,.24,1)"});
  }
  if (!reducedMotion.matches && !collapsed) ui.catalogPane.animate(
    [{opacity:0,transform:"translateX(12px)"},{opacity:1,transform:"none"}],{duration:205,easing:"ease-out"});
  (collapsed ? ui.showList : ui.collapse).focus({preventScroll:true});
  if (!collapsed) locateCurrent();
}
ui.collapse.onclick = () => setCollapsed(true);
ui.showList.onclick = () => {
  if (wide.matches) {setCollapsed(false);return;}
  ui.listDrawer.append(ui.catalogPane); ui.closeList.hidden = false;
  ui.listDrawer.showModal(); ui.search.focus(); locateCurrent();
};
ui.closeList.onclick = () => ui.listDrawer.close();
ui.listDrawer.onclose = () => { document.querySelector("main").append(ui.catalogPane); ui.closeList.hidden = true; ui.showList.focus(); };
wide.addEventListener("change", e => { if (e.matches && ui.listDrawer.open) ui.listDrawer.close(); });
document.addEventListener("keydown",e => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing || e.target.closest("input,select,a,summary,dialog,.appearance") || document.querySelector("dialog[open]")) return;
  if (e.key === "/" && !document.fullscreenElement) {
    e.preventDefault();
    if (!groups.length) return;
    if (!wide.matches || ui.workspace.dataset.collapsed === "true") ui.showList.click();
    ui.search.focus(); ui.search.select(); return;
  }
  if (e.code === "Space" && !e.target.closest("button")) { e.preventDefault(); if (!e.repeat) ui.play.click(); }
  if (e.key.toLowerCase() === "f" && !e.repeat) ui.full.click();
  if (e.key.toLowerCase() === "m" && !e.repeat) ui.mute.click();
  if (master && ["ArrowLeft","ArrowRight"].includes(e.key)) {
    e.preventDefault(); jump(e.key === "ArrowRight" ? 5 : -5);
  }
});
if (tabId) catalog(); else {render();say("支持复习文件夹或已有 MP4。要看在线录播，请从畅课课程页打开插件。");}

function finished(id, signal) {
  return new Promise((resolve,reject) => {
    function finish(error, value) {
      chrome.downloads.onChanged.removeListener(changed); signal.removeEventListener("abort",abort);
      if (error) reject(error); else resolve(value);
    }
    const abort = () => {
      chrome.downloads.cancel(id).catch(()=>{});
      finish(Error("已停止。已完成的视频保留在下载目录。"));
    };
    const check = async () => {
      try {
        const [item] = await chrome.downloads.search({id});
        if (!item || item.state === "interrupted") finish(Error("下载中断，请检查 Chrome 下载记录。"));
        else if (item.state === "complete") finish(null,item.filename);
      } catch(e) {finish(e);}
    };
    const changed = d => {if (d.id === id && (d.state || d.error)) check();};
    chrome.downloads.onChanged.addListener(changed);signal.addEventListener("abort",abort,{once:true});
    if (signal.aborted) abort();else check();
  });
}
ui.cancel.onclick=()=>exportJob?.abort();
ui.prepare.onclick=async()=>{
  if (exportJob || local || !context || !groups[group]) return;
  const job = new AbortController();exportJob=job;
  const selected=groups[group].map(p=>({...p})), pageUrl=context.pageUrl, mode=ui.camera.value;
  const progress=structuredClone(marks);ui.cancel.hidden=false;ui.exportStatus.replaceChildren();render();
  try {
    const available=[];
    for (const p of selected) {
      job.signal.throwIfAborted();
      const {tracks}=await send({type:"PLAYBACK",pageUrl,activityId:p.activityId,catalogPage:p.catalogPage});
      available.push(tracks.map(({camera,silent})=>({camera,silent})));
    }
    const complete=cameras.filter(c=>available.every(tracks=>tracks.some(t=>t.camera===c)));
    const wanted=mode==="both" ? complete : complete.filter(c=>c===mode);
    if (!wanted.length) throw Error("所选机位没有覆盖整节课。请选择其他机位，或先拆分课节。");
    if (mode==="both" && wanted.length===1 && !confirm("只有"+cameraName[wanted[0]]+"画面覆盖整节课。仅保存这个机位？")) return;
    const manifest={format:"tronclass-review/1",parts:[]};let folder;
    for (const [index,p] of selected.entries()) {
      const entry={title:p.title, files:{}, offset:progress[p.activityId]?.offset || 0,
        duration:progress[p.activityId]?.duration || null, silent:available[index].filter(t=>wanted.includes(t.camera) && (t.silent || (wanted.includes(progress[p.activityId]?.sound) && t.camera!==progress[p.activityId].sound))).map(t=>t.camera)};
      for (const camera of wanted) {
        job.signal.throwIfAborted();ui.exportStatus.textContent="正在保存 "+(index*wanted.length+wanted.indexOf(camera)+1)+" / "+(selected.length*wanted.length)+" · "+p.title+" · "+cameraName[camera];
        const {id}=await send({type:"BATCH_FILE",kind:"lesson",pageUrl,camera,activityId:p.activityId,catalogPage:p.catalogPage});
        const path=await finished(id,job.signal);const slash=Math.max(path.lastIndexOf("/"),path.lastIndexOf("\\"));
        if (folder && folder!==path.slice(0,slash)) throw Error("视频分别保存到了不同目录。请放入同一文件夹后用 Windows 工具手动选择。");
        folder=path.slice(0,slash);entry.files[camera]=path.slice(slash+1);
      }
      manifest.parts.push(entry);
    }
    const json=JSON.stringify(manifest,null,2);
    const filename=(selected[0].title || "课程").replace(/[<>:"/\\|?*\x00-\x1f]/g,"_").slice(0,72)+".review.json";
    ui.exportStatus.textContent="视频已保存。请将清单保存到同一文件夹："+folder+" ";
    ui.exportStatus.append(button("保存复习清单",async()=>{
      try {
        const handle=await window.showSaveFilePicker({suggestedName:filename,types:[{description:"复习清单",accept:{"application/json":[".json"]}}]});
        const stream=await handle.createWritable();await stream.write(json);await stream.close();
      } catch(e){if(e.name!=="AbortError") say("保存清单失败："+e.message);}
    }));
  } catch(e){ui.exportStatus.textContent=job.signal.aborted ? "已停止准备，已完成的视频保留。" : e.message;}
  finally{exportJob=null;ui.cancel.hidden=true;render();}
};


async function measurePart(p, job) {
  let url, temporary=false;
  if (local) {
    const cam=cameras.find(c=>p.files[c] && !p.silent.includes(c)) || Object.keys(p.files)[0];
    const file=files.get(p.files[cam]);
    if (!file) throw Error("找不到本地视频。");
    url=URL.createObjectURL(file);temporary=true;
  } else {
    const {tracks}=await send({type:"PLAYBACK",activityId:p.activityId,catalogPage:p.catalogPage});
    url=(tracks.find(t=>!t.silent) || tracks[0]).url;
  }
  const v=document.createElement("video");
  try {
    job.signal.throwIfAborted();
    return await new Promise((resolve,reject)=>{
      const abort=()=>end(Error("已切换课节。"));
      const timer=setTimeout(()=>end(Error("读取时长超时，仍可按上、下半节选看。")),15000);
      function end(err) {
        clearTimeout(timer);job.signal.removeEventListener("abort",abort);
        v.onloadedmetadata=v.onerror=null;
        if (err) reject(err); else resolve(v.duration);
      }
      job.signal.addEventListener("abort",abort,{once:true});
      v.onloadedmetadata=()=>end(Number.isFinite(v.duration) && v.duration>0 ? null : Error("平台暂未提供视频时长。"));
      v.onerror=()=>end(Error("无法读取课时时长，可直接选看该课时。"));
      v.preload="metadata";v.src=url;
    });
  } finally {v.removeAttribute("src");v.load();if(temporary) URL.revokeObjectURL(url);}
}
ui.measure.onclick=async()=>{
  if (metadataJob || group<0) return;
  const job=new AbortController();metadataJob=job;ui.measure.disabled=true;ui.measure.textContent="正在读取时长…";
  try {
    for (const p of groups[group]) {
      if (duration(p)) continue;
      const seconds=await measurePart(p,job);job.signal.throwIfAborted();
      marks[p.activityId]={...marks[p.activityId],duration:seconds};
    }
    persist(":progress",marks);render();
  } catch(e){if(!job.signal.aborted) say(e.message);}
  finally {if(metadataJob===job) {metadataJob=null;ui.measure.disabled=false;ui.measure.textContent="显示整节进度";}}
};


ui.openFiles.onclick=async()=>{
  const chosen=[["ENCODER",ui.slidesFile.files[0]],["INSTRUCTOR",ui.teacherFile.files[0]]].filter(([,f])=>f);
  if (!chosen.length || chosen.some(([,f])=>!f.name.toLowerCase().endsWith(".mp4"))) {ui.importError.textContent="请选择一份或两份 MP4。";return;}
  if(chosen.length===2 && chosen[0][1].name===chosen[1][1].name && chosen[0][1].lastModified===chosen[1][1].lastModified && chosen[0][1].size===chosen[1][1].size){
    ui.importError.textContent="两个机位选中了同一文件，请重新选择。";return;
  }
  ui.importError.textContent=""; ui.importPanel.close(); const ver=++catalogGeneration;local=true;ui.search.value="";clearCatalog();
  const id=chosen.map(([cam,f])=>[cam,f.name,f.size,f.lastModified].join("-")).join("|");
  const key="offline-files:"+id;
  try {
    const saved=await settings(key);if(ver!==catalogGeneration)return;
    storeKey=key;[marks]=saved;
    const audio=chosen.some(([c])=>c===ui.audio.value) ? ui.audio.value : chosen[0][0];
    const p={activityId:id,title:chosen[0][1].name.replace(/\.mp4$/i,""),files:{},silent:[]};
    for(const [cam,file] of chosen){const ref=cam+"/"+file.name;files.set(ref,file);p.files[cam]=ref;if(cam!==audio)p.silent.push(cam);}
    groups=[[p]];select(0,true,true);
  }catch(e){if(ver===catalogGeneration)say(e.message);}
};
