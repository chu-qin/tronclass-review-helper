import { extensionOf, downloadLabel } from "./core.js";

const elements = Object.fromEntries(["page-title", "page-host", "count", "refresh", "notice", "resources", "save-as"].map((id) => [id, document.getElementById(id)]));
let context = null;
let scanVersion = 0, statusVersion = 0;
const review = document.getElementById("review");
const batch = document.getElementById("batch");
const rows = new Map();
const pending = new Set();

function notice(text, style = "") {
  elements.notice.textContent = text;
  elements.notice.className = `notice ${style}`;
}
async function send(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (!result?.ok) throw new Error(result?.error || "操作没有完成，请重试。");
  return result;
}
function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
function render(resources) {
  rows.clear();
  elements.resources.replaceChildren();
  for (const resource of resources) {
    const row = make("article", "resource");
    const top = make("div", "resource-top");
    const ext = extensionOf(resource.name).toUpperCase();
    const icon = make("div", "file-icon", ext || "FILE");
    const copy = make("div", "file-copy");
    const size = resource.size > 0 ? (resource.size / 1048576).toLocaleString("zh-CN",{maximumFractionDigits:2}) + " MB" : "";
    copy.append(make("p", "file-name", resource.name), make("p", "file-meta", [ext || "文档附件", size].filter(Boolean).join(" · ")));
    top.append(icon, copy);
    const bottom = make("div", "resource-bottom");
    const status = make("span", "file-status", resource.previewOnly ? "原件未开放下载，可尝试保存平台提供的预览。" :
      resource.supported ? "" : "此附件类型暂不支持");
    const download = make("button", "primary", resource.previewOnly ? "保存预览 PDF" : "下载");
    const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
    const path = document.createElementNS(svg.namespaceURI,"path");
    svg.setAttribute("viewBox","0 0 24 24"); svg.setAttribute("aria-hidden","true");
    path.setAttribute("d","M12 3v12m-5-5 5 5 5-5M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4"); svg.append(path); download.prepend(svg);
    download.title = (resource.previewOnly ? "保存 PDF 预览 · " : "下载 ") + resource.name;
    status.setAttribute("role","status");
    download.type = "button";
    download.disabled = !resource.supported && !resource.previewOnly;
    download.addEventListener("click", () => startDownload(resource));
    top.append(download); bottom.append(status);
    row.append(top, bottom);
    elements.resources.append(row);
    rows.set(resource.id, { resource, status, download, icon, bottom });
  }
}
async function startDownload(resource) {
  const row = rows.get(resource.id);
  if (!context || !row || pending.has(resource.id)) return;
  const captured = context;
  pending.add(resource.id);
  row.download.disabled = true;
  row.download.textContent = "获取地址…";
  row.status.className = "file-status";
  row.status.textContent = "正在确认实际文件格式…";
  try {
    const result = await send({ type: "DOWNLOAD", tabId: captured.tabId, pageUrl: captured.pageUrl,
      referenceId: resource.id, previewOnly: resource.previewOnly, saveAs: elements["save-as"].checked });
    if (context !== captured) return;
    pending.delete(resource.id);
    row.download.textContent = "下载中…";
    row.lastStatus = null;
    row.status.textContent = "等待保存或正在下载…";
    if (result.confirmed) row.icon.textContent = result.extension.toUpperCase();
    notice(result.converted ? `平台提供的是 ${result.extension.toUpperCase()} 版本，将按实际格式保存。` : "", "success");
    await updateStatus();
  } catch (error) {
    if (context !== captured) return;
    row.download.disabled = false;
    row.download.textContent = "重试";
    row.status.className = "file-status error";
    row.status.textContent = error.message;
    notice("");
  } finally {
    pending.delete(resource.id);
  }
}
async function updateStatus() {
  const captured = context;
  if (!captured) return;
  try {
    const version = ++statusVersion;
    const result = await send({ type: "STATUS", pageUrl: captured.pageUrl });
    if (context !== captured || version !== statusVersion) return;
    const latest = new Map();
    for (const item of result.items) {
      if (!latest.has(item.referenceId) || latest.get(item.referenceId).startedAt < item.startedAt) latest.set(item.referenceId, item);
    }
    for (const [id, item] of latest) {
      const row = rows.get(id);
      if (!row || pending.has(id)) continue;
      const label = downloadLabel(item);
      const signature = [item.id,item.state,label,item.filename].join("|");
      if (row.lastStatus === signature) continue;
      row.lastStatus = signature;
      row.status.textContent = label;
      row.status.className = `file-status${item.state === "interrupted" ? " error" : ""}`;
      const ext = extensionOf(item.filename || "");
      if (ext) row.icon.textContent = ext.toUpperCase();
      row.bottom.querySelector(".show-file")?.remove();
      if (item.state === "complete") {
        const show = make("button", "show-file", "打开文件夹");
        show.type = "button";
        show.addEventListener("click", () => send({ type: "SHOW", id: item.id }).catch((error) => notice(error.message, "error")));
        row.status.append(show);
      }
      row.download.disabled = (!row.resource.supported && !row.resource.previewOnly) || item.state === "in_progress";
      row.download.textContent = item.state === "in_progress" ? "下载中…" : row.resource.previewOnly ? "保存预览 PDF" : "再次下载";
    }
  } catch { /* Status refresh does not replace a more useful resource error. */ }
}
async function scan() {
  const version = ++scanVersion;
  context = null;
  elements.refresh.disabled = true;
  elements["page-title"].textContent = "正在识别课件…";
  elements.count.textContent = "";
  elements["page-host"].textContent = "";
  elements["page-title"].title = "";
  batch.disabled = review.disabled = true;
  elements.resources.replaceChildren();
  rows.clear();
  notice("正在使用当前页面的登录状态读取附件…");
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    review.disabled = false;
    batch.disabled = !tab?.url || !/^https:\/\/[^/]+\/course\/\d+\/(?:index|content|courseware|lesson|learning-activity(?:\/full-screen)?)\/?(?:[?#]|$)/.test(tab.url);
    batch.title = batch.disabled ? "请从畅课的课程页面打开" : "按章节选择文件";
    review.onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL("review.html#" + (batch.disabled ? "" : tab.id)) });
    batch.onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL(`batch.html#${tab.id}`) });
    if (batch.disabled) {
      elements["page-title"].textContent = "从畅课课程页开始";
      notice("登录畅课，打开课程后再点插件，即可查看附件和批量下载。已有视频可直接进入录播复习室。");
      return;
    }
    const result = await send({ type: "SCAN", tabId: tab?.id });
    if (version !== scanVersion) return;
    context = { tabId: tab.id, pageUrl: result.pageUrl };
    elements["page-title"].textContent = elements["page-title"].title = result.title;
    elements["page-host"].textContent = result.host;
    elements.count.textContent = result.resources.length ? String(result.resources.length) : "";
    render(result.resources);
    notice(result.resources.length ? "" : "本页没有附件。可进入复习室看录播，或按章节批量下载。", "success");
    await updateStatus();
  } catch (error) {
    if (version !== scanVersion) return;
    elements["page-title"].textContent = "未识别到课程";
    elements["page-host"].textContent = "请打开畅课课件详情页";
    elements.count.textContent = "";
    notice(/Cannot access|host permission|context invalidated/i.test(error.message) ? "请刷新课程标签页，再点击浏览器工具栏里的插件。" : error.message, "error");
  } finally { if (version === scanVersion) elements.refresh.disabled = false; }
}
elements.refresh.addEventListener("click", scan);
elements["save-as"].addEventListener("change", () => chrome.storage.local.set({ saveAs: elements["save-as"].checked }).catch(() => {}));
chrome.downloads.onChanged.addListener(() => updateStatus());
setInterval(updateStatus, 1500);
async function init() {
  try { const settings = await chrome.storage.local.get("saveAs"); elements["save-as"].checked = settings.saveAs !== false; } catch { /* Use the default save dialog. */ }
  await scan();
}
init();
