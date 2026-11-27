import { downloadLabel } from "./core.js";

const ui = Object.fromEntries(Array.from(document.querySelectorAll("[id]"), node => [node.id, node]));
const tabId = Number(location.hash.slice(1));
const catalogs = new Map();
const selected = new Set();
const states = new Map();
let pageUrl, rows = [], running = false, stopping = false, reading = false;

async function send(message) {
  const result = await chrome.runtime.sendMessage({ tabId, pageUrl, ...message });
  if (!result?.ok) throw new Error(result?.error || "无法读取课程，请从课程页重新打开插件。");
  return result;
}
function controls() {
  ui.all.disabled = running || reading || !rows.some(r => r.supported);
  const selectable = rows.filter(r => r.supported);
  const checked = selectable.filter(r => selected.has(r.key)).length;
  ui.all.checked = !!checked && checked === selectable.length;
  ui.all.indeterminate = checked > 0 && checked < selectable.length;
  ui.kind.disabled = ui.refresh.disabled = ui.camera.disabled = reading || running;
  ui.start.disabled = running || reading || !checked;
  ui.start.textContent = checked ? `下载已选 ${checked} 项` : "下载已选文件";
  ui.stop.hidden = !running;
  ui.stop.disabled = stopping;
}
function render() {
  ui.list.replaceChildren();
  let chapter;
  for (const row of rows) {
    if (chapter !== row.chapter) {
      chapter = row.chapter;
      const heading = document.createElement("h2");
      heading.textContent = chapter;
      ui.list.append(heading);
    }
    const label = document.createElement("label");
    label.className = "row";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = selected.has(row.key);
    box.disabled = running || !row.supported;
    box.onchange = () => {
      if (box.checked) selected.add(row.key); else selected.delete(row.key);
      controls();
    };
    const name = document.createElement("span");
    name.textContent = row.name;
    const status = document.createElement("small");
    status.className = "meta";
    status.textContent = states.get(row.key) || (row.supported ? "" : "未开放下载");
    label.append(box, name, status);
    ui.list.append(label);
  }
  controls();
}
async function load(force = false) {
  if (running || reading) return;
  reading = true;
  ui["camera-label"].hidden = ui.kind.value !== "lesson";
  const category = ui.kind.value === "lesson" ? "lesson" : "courseware";
  rows = [];
  ui.notice.textContent = "正在读取各页课程目录…";
  render();
  try {
    if (force || !catalogs.has(category)) {
      const result = await send({ type: "CATALOG", kind: category });
      pageUrl = result.pageUrl;
      ui.course.textContent = result.title;
      catalogs.set(category, result.rows);
    }
    rows = catalogs.get(category).filter(r => r.kind === ui.kind.value);
    for (const r of rows) if (!r.supported) selected.delete(r.key);
    ui.notice.textContent = rows.length ? `共 ${rows.length} 项，其中 ${rows.filter(r => r.supported).length} 项开放下载。` : "此课程目录没有该类型的资源。";
  } catch (error) { ui.notice.textContent = error.message; }
  finally { reading = false; render(); }
}
function waitForFile(id, update) {
  return new Promise((resolve, reject) => {
    let done = false;
    async function check() {
      if (done) return;
      try {
        const [item] = await chrome.downloads.search({ id });
        if (!item || item.byExtensionId !== chrome.runtime.id) throw new Error("找不到本次下载记录。");
        update(downloadLabel(item));
        if (item.state === "complete") finish(resolve);
        if (item.state === "interrupted") {
          const key = `error:${id}`;
          const saved = await chrome.storage.session.get(key);
          throw new Error(saved[key] || downloadLabel(item));
        }
      } catch (error) { finish(() => reject(error)); }
    }
    function finish(callback) {
      if (done) return;
      done = true;
      clearInterval(timer);
      chrome.downloads.onChanged.removeListener(changed);
      callback();
    }
    function changed(delta) { if (delta.id === id && delta.state) check(); }
    const timer = setInterval(check, 1500);
    chrome.downloads.onChanged.addListener(changed);
    check();
  });
}
async function start() {
  if (running || reading) return;
  const queue = rows.filter(r => r.supported && selected.has(r.key));
  const camera = ui.camera.value;
  let completed = 0, failed = 0;
  running = true;
  stopping = false;
  render();
  try {
    for (const row of queue) {
      if (stopping) break;
      ui.progress.textContent = `第 ${completed + failed + 1} / ${queue.length} 项 · ${row.name}`;
      const label = ui.list.querySelectorAll(".row .meta")[rows.indexOf(row)];
      const status = value => { states.set(row.key, value); label.textContent = value; };
      try {
        status("正在获取下载地址…");
        const result = await send({ type: "BATCH_FILE", activityId: row.activityId, referenceId: row.referenceId, catalogPage: row.catalogPage, kind: row.kind, camera });
        await waitForFile(result.id, status);
        completed++;
        selected.delete(row.key);
      } catch (error) { failed++; status(error.message); }
    }
  } finally {
    running = false;
    ui.progress.textContent = `已完成 ${completed} 项，失败 ${failed} 项，未开始 ${queue.length - completed - failed} 项。`;
    render();
  }
}
ui.kind.onchange = () => load();
ui.refresh.onclick = () => load(true);
ui.all.onchange = () => {
  for (const row of rows.filter(r => r.supported)) {
    if (ui.all.checked) selected.add(row.key); else selected.delete(row.key);
  }
  render();
};
ui.stop.onclick = () => { stopping = true; ui.notice.textContent = "当前文件结束后将停止队列。"; controls(); };
ui.start.onclick = start;
window.addEventListener("beforeunload", event => { if (running) { event.preventDefault(); event.returnValue = ""; } });
load();
