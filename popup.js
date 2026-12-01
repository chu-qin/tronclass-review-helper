import { extensionOf, downloadLabel } from "./core.js";

const elements = Object.fromEntries(["page-title", "page-host", "count", "refresh", "notice", "resources", "save-as"].map((id) => [id, document.getElementById(id)]));
let context = null;
let scanVersion = 0;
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
    const status = make("span", "file-status", resource.supported ? "" : "未开放下载或类型暂不支持");
    const download = make("button", "primary", "下载课件");
    download.type = "button";
    download.disabled = !resource.supported;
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
    const result = await send({ type: "DOWNLOAD", tabId: captured.tabId, pageUrl: captured.pageUrl, referenceId: resource.id, saveAs: elements["save-as"].checked });
    if (context !== captured) return;
    row.status.textContent = "等待保存或正在下载…";
    if (result.confirmed) row.icon.textContent = result.extension.toUpperCase();
    notice(result.converted ? `平台提供的是 ${result.extension.toUpperCase()} 版本，将按实际格式保存。` : "下载已提交给 Chrome，完成状态将在附件下方显示。", "success");
    await updateStatus();
  } catch (error) {
    if (context !== captured) return;
    row.status.className = "file-status error";
    row.status.textContent = error.message;
    notice(error.message, "error");
  } finally {
    pending.delete(resource.id);
    row.download.disabled = !resource.supported;
    row.download.textContent = "再次下载";
  }
}
async function updateStatus() {
  const captured = context;
  if (!captured) return;
  try {
    const result = await send({ type: "STATUS", pageUrl: captured.pageUrl });
    if (context !== captured) return;
    const latest = new Map();
    for (const item of result.items) {
      if (!latest.has(item.referenceId) || latest.get(item.referenceId).startedAt < item.startedAt) latest.set(item.referenceId, item);
    }
    for (const [id, item] of latest) {
      const row = rows.get(id);
      if (!row || pending.has(id)) continue;
      row.status.textContent = downloadLabel(item);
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
      row.download.disabled = item.state === "in_progress";
      row.download.textContent = item.state === "in_progress" ? "下载中…" : "再次下载";
    }
  } catch { /* Status refresh does not replace a more useful resource error. */ }
}
async function scan() {
  const version = ++scanVersion;
  context = null;
  elements.refresh.disabled = true;
  elements["page-title"].textContent = "正在识别课件…";
  elements.count.textContent = "正在读取附件";
  elements.resources.replaceChildren();
  rows.clear();
  notice("正在使用当前页面的登录状态读取附件…");
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const batch = document.getElementById("batch");
    document.getElementById("review").onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL("review.html#" + (tab?.id ?? "")) });
    batch.disabled = !tab?.url || !/^https:\/\/[^/]+\/course\/\d+\/(?:index|content|courseware|lesson|learning-activity)(?:[/?#]|$)/.test(tab.url);
    batch.onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL(`batch.html#${tab.id}`) });
    const result = await send({ type: "SCAN", tabId: tab?.id });
    if (version !== scanVersion) return;
    context = { tabId: tab.id, pageUrl: result.pageUrl };
    elements["page-title"].textContent = result.title;
    elements["page-host"].textContent = result.host;
    elements.count.textContent = `已识别 ${result.resources.length} 个附件`;
    document.getElementById("review").classList.toggle("cta", result.resources.length === 0);
    render(result.resources);
    notice(result.resources.length ? "" : "可进入复习室观看，或按章节批量下载。", "success");
    await updateStatus();
  } catch (error) {
    if (version !== scanVersion) return;
    elements["page-title"].textContent = "暂时无法识别";
    elements["page-host"].textContent = "请打开畅课课件详情页";
    elements.count.textContent = "尚未识别到附件";
    notice(error.message, "error");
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
