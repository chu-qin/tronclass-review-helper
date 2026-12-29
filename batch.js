import { downloadLabel } from "./core.js";
import { day, timeRange } from "./review-model.js";

const ui = Object.fromEntries(Array.from(document.querySelectorAll("[id]"), node => [node.id, node]));
const tabId = Number(location.hash.slice(1));
const catalogs = new Map();
const selected = new Set();
const states = new Map();
const entries = new Map();
let pageUrl, rows = [], visible = [], chapters = [], running = false, stopping = false, reading = false;

async function send(message) {
  const result = await chrome.runtime.sendMessage({ tabId, pageUrl, ...message });
  if (!result?.ok) throw new Error(result?.error || "无法读取课程，请从课程页重新打开插件。");
  return result;
}

function mark(box, items) {
  const allowed = items.filter(row => row.supported);
  const count = allowed.filter(row => selected.has(row.key)).length;
  box.checked = count > 0 && count === allowed.length;
  box.indeterminate = count > 0 && count < allowed.length;
  box.disabled = running || reading || !allowed.length;
  return count;
}

function controls() {
  const shown = mark(ui.all, visible);
  const checked = rows.filter(row => row.supported && selected.has(row.key)).length;
  for (const group of chapters) mark(group.box, group.rows);
  for (const row of visible) {
    const {box} = entries.get(row.key);
    box.checked = selected.has(row.key);
    box.disabled = running || !row.supported;
  }
  ui.allLabel.textContent = ui.filter.value.trim() ? "全选搜索结果" : "全选当前类型";
  ui.showAll.hidden = shown === checked || running;
  ui.showAll.textContent = `含 ${checked - shown} 项未显示，查看全部`;
  ui.kind.disabled = ui.refresh.disabled = ui.camera.disabled = reading || running;
  ui.filter.disabled = reading || running || !rows.length;
  for (const button of ui.categories.children) {
    button.disabled = reading || running;
    button.setAttribute("aria-pressed", String(button.dataset.kind === ui.kind.value));
  }
  ui.start.hidden = running;
  ui.start.disabled = running || reading || !checked;
  ui.start.textContent = checked ? `下载已选 ${checked} 项` : "下载已选文件";
  ui.stop.hidden = !running;
  ui.stop.disabled = stopping;
  ui.stop.textContent = stopping ? "当前文件结束后停止" : "停止后续下载";
  ui.meter.hidden = !running;
}

function select(items, checked) {
  for (const row of items) {
    if (!row.supported) continue;
    if (checked) selected.add(row.key);
    else selected.delete(row.key);
  }
  controls();
}

function create(tag, className, text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function addChapter(title) {
  const section = create("section", "chapter");
  const heading = document.createElement("h2");
  const label = document.createElement("label");
  const box = document.createElement("input");
  box.type = "checkbox";
  const count = create("small", "count");
  const group = {title, box, count, section, rows: []};
  box.onchange = () => select(group.rows, box.checked);
  label.append(box, create("span", "chapter-title", title), count);
  heading.append(label);
  section.append(heading);
  ui.list.append(section);
  chapters.push(group);
  return group;
}

function updateStatus(row, text, kind = "") {
  const key = row.kind === "lesson" ? `${row.key}:${ui.camera.value}` : row.key;
  if (text) states.set(key, {text, kind});
  const status = entries.get(row.key)?.status;
  if (!status) return;
  const saved = row.supported && states.get(key);
  status.className = "meta " + (saved?.kind || "");
  status.textContent = row.supported ? saved?.text || (row.previewOnly ? "尝试保存预览 PDF" : "") : "未开放下载";
}

function addRow(group, row) {
  const label = create("label", row.supported ? "row" : "row unavailable");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.onchange = () => select([row], box.checked);
  const type = row.kind === "lesson" ? "录播" : row.kind === "video" ? "视频" :
    row.name.match(/\.(pptx?|pdf)$/i)?.[1].toUpperCase() || "课件";
  const name = create("span", "name", row.name);
  if (row.period) name.append(create("small", "period", row.period));
  const status = create("small", "meta");
  entries.set(row.key, {box, status});
  updateStatus(row);
  label.append(box, create("span", "type", type), name, status);
  group.rows.push(row);
  group.section.append(label);
}

function render() {
  const query = ui.filter.value.trim().toLowerCase();
  visible = query ? rows.filter(row => row.searchText.includes(query)) : rows;
  entries.clear();
  chapters = [];
  ui.list.replaceChildren();
  let group;
  for (const row of visible) {
    if (!group || group.title !== row.chapter) group = addChapter(row.chapter);
    addRow(group, row);
  }
  for (const chapter of chapters) chapter.count.textContent = `${chapter.rows.length} 项`;
  if (rows.length) {
    const available = visible.filter(row => row.supported).length;
    const previews = visible.filter(row => row.previewOnly).length;
    ui.notice.textContent = `${query ? "找到" : "共"} ${visible.length} 项 · ${available - previews} 项可下载` +
      (previews ? ` · ${previews} 项可尝试保存预览` : "");
    if (!visible.length) ui.list.append(create("p", "empty", "没有匹配的资源，请换个关键词或清空搜索。"));
  }
  controls();
}

async function load(force = false) {
  if (running || reading) return;
  reading = true;
  ui["camera-label"].hidden = ui.kind.value !== "lesson";
  const category = ui.kind.value === "lesson" ? "lesson" : "courseware";
  rows = [];
  ui.progress.textContent = "";
  if (!force) ui.filter.value = "";
  ui.notice.className = "loading";
  ui.notice.textContent = "正在读取课程目录…";
  render();
  try {
    if (force || !catalogs.has(category)) {
      const result = await send({ type: "CATALOG", kind: category });
      pageUrl = result.pageUrl;
      ui.course.textContent = result.title;
      catalogs.set(category, result.rows);
    }
    rows = catalogs.get(category).filter(row => row.kind === ui.kind.value).map(row => {
      const supported = row.supported || row.previewOnly === true;
      if (!supported) selected.delete(row.key);
      const period = row.kind === "lesson" && row.start ? `${day(row.start)} ${timeRange([row])}`.trim() : "";
      const searchText = [row.chapter, row.name, period].join(" ").toLowerCase();
      return {...row, supported, period, searchText};
    });
    ui.notice.className = "";
    if (!rows.length) ui.notice.textContent = "这门课暂无此类资源，请切换资源类型。";
  } catch (error) {
    if (!pageUrl) ui.course.textContent = "未能读取课程";
    ui.notice.className = "error";
    ui.notice.textContent = error.message;
  } finally { reading = false; render(); }
}

function waitForFile(id, update) {
  return new Promise((resolve, reject) => {
    let done = false;
    async function check() {
      if (done) return;
      try {
        const [item] = await chrome.downloads.search({ id });
        if (done) return;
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
  if (!queue.length) return;
  const camera = ui.camera.value;
  let completed = 0, failed = 0;
  running = true;
  stopping = false;
  ui.meter.max = queue.length;
  ui.meter.value = 0;
  controls();
  try {
    for (const row of queue) {
      if (stopping) break;
      const current = `第 ${completed + failed + 1} / ${queue.length} 项`;
      const status = value => {
        updateStatus(row, value, "active");
        ui.progress.textContent = `${current} · ${value} · ${row.name}`;
      };
      try {
        status("正在获取下载地址…");
        const result = await send({ type: "BATCH_FILE", activityId: row.activityId, referenceId: row.referenceId,
          catalogPage: row.catalogPage, kind: row.kind, camera, previewOnly: row.previewOnly });
        await waitForFile(result.id, status);
        completed++;
        selected.delete(row.key);
        updateStatus(row, row.previewOnly ? "已保存预览 PDF" : "已下载完成", "done");
      } catch (error) {
        failed++;
        updateStatus(row, error.message, "error");
      }
      ui.meter.value = completed + failed;
      controls();
    }
  } finally {
    running = false;
    ui.progress.textContent = `已完成 ${completed} 项，失败 ${failed} 项，未开始 ${queue.length - completed - failed} 项。`;
    controls();
  }
}

for (const button of ui.categories.children) {
  button.onclick = () => {
    if (ui.kind.value === button.dataset.kind) return;
    ui.kind.value = button.dataset.kind;
    load();
  };
}
ui.kind.onchange = () => load();
ui.refresh.onclick = () => load(true);
ui.camera.onchange = () => {
  ui.progress.textContent = "";
  for (const row of visible) updateStatus(row);
};
ui.filter.oninput = render;
ui.showAll.onclick = () => { ui.filter.value = ""; render(); ui.filter.focus(); };
ui.all.onchange = () => select(visible, ui.all.checked);
ui.stop.onclick = () => { stopping = true; controls(); };
ui.start.onclick = start;
window.addEventListener("beforeunload", event => { if (running) { event.preventDefault(); event.returnValue = ""; } });
load();
