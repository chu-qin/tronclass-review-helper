import { pageTask } from "./page-task.js";
import { fileInfo, safeName, videoFileResponse } from "./core.js";

const starting = new Map();

async function runPage(tabId, request) {
  if (!Number.isInteger(tabId)) throw new Error("没有找到当前标签页，请重新打开插件。");
  const results = await chrome.scripting.executeScript({ target: { tabId }, world: "ISOLATED", func: pageTask, args: [request] });
  const result = results[0]?.result;
  if (!result?.ok) throw new Error(result?.error || "无法读取页面，请刷新课件页并重新打开插件。");
  return result;
}

export async function handleRequest(message) {
  if (message.type === "PLAYBACK") return runPage(message.tabId, { action: "playback", kind: "lesson", pageUrl: message.pageUrl,
    activityId: message.activityId, catalogPage: message.catalogPage });
  if (message.type === "SCAN") return runPage(message.tabId, { action: "scan" });
  if (message.type === "CATALOG") return runPage(message.tabId, { action: "catalog", pageUrl: message.pageUrl, kind: message.kind });
  if (message.type === "DOWNLOAD" || message.type === "BATCH_FILE") {
    const batch = message.type === "BATCH_FILE";
    const result = await runPage(message.tabId, { action: batch ? "batchResolve" : "resolve", pageUrl: message.pageUrl,
      referenceId: message.referenceId, activityId: message.activityId, catalogPage: message.catalogPage, kind: message.kind,
      camera: message.camera, previewOnly: message.previewOnly === true });
    const info = fileInfo(result.resource.name, result.url);
    const folder = batch ? safeName(result.title.replace(/\s*[-–|]\s*畅课\s*$/, "")).slice(0, 60).trimEnd() : "";
    const relativeName = folder ? `${folder}/${info.filename}` : info.filename;
    const record = { referenceId: result.resource.id, pageUrl: result.pageUrl, name: result.resource.name,
      filename: info.filename, folder, video: Boolean(result.video), previewOnly: Boolean(result.previewOnly),
      extension: info.extension, converted: info.converted, startedAt: Date.now() };
    if (starting.has(result.url)) throw new Error("该文件正在提交，请稍候。");
    starting.set(result.url, record);
    try {
      // For an opaque preview, let Chrome obtain the suggested name from the
      // server. Our own attachment name must never count as proof of format.
      const deferName = record.previewOnly && !info.confirmed;
      const id = await chrome.downloads.download({ url: result.url, ...(deferName ? {} : { filename: relativeName }),
        saveAs: batch ? false : message.saveAs !== false, conflictAction: "uniquify" });
      await chrome.storage.session.set({ [`download:${id}`]: { ...record, id } });
      return { ok: true, id, ...info };
    } finally { starting.delete(result.url); }
  }
  if (message.type === "STATUS") {
    const saved = await chrome.storage.session.get(null);
    const records = Object.entries(saved).filter(([key, value]) => key.startsWith("download:") && value.pageUrl === message.pageUrl)
      .map(([, value]) => value);
    const items = await Promise.all(records.map(async (record) => {
      const [item] = await chrome.downloads.search({ id: record.id });
      if (!item || item.byExtensionId !== chrome.runtime.id) return null;
      return { ...record, errorMessage: saved[`error:${record.id}`], state: item.state, paused: item.paused, bytesReceived: item.bytesReceived,
        totalBytes: item.totalBytes, error: item.error, filename: item.filename };
    }));
    return { ok: true, items: items.filter(Boolean) };
  }
  if (message.type === "SHOW") {
    const record = await chrome.storage.session.get(`download:${message.id}`);
    const [item] = await chrome.downloads.search({ id: message.id });
    if (!record[`download:${message.id}`] || item?.byExtensionId !== chrome.runtime.id) throw new Error("未找到本插件的下载记录。");
    await chrome.downloads.show(message.id);
    return { ok: true };
  }
  throw new Error("不支持的操作。");
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const source = sender.url?.split("#")[0];
  if (sender.id !== chrome.runtime.id || !["popup.html", "batch.html", "review.html"].some(path => source === chrome.runtime.getURL(path))) return false;
  handleRequest(message).then(sendResponse).catch((error) => sendResponse({ ok: false, error: error.message || "操作失败，请重试。" }));
  return true;
});

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  if (item.byExtensionId !== chrome.runtime.id) return;
  const pending = starting.get(item.url);
  const determine = async () => {
    const key = `download:${item.id}`;
    const record = pending || (await chrome.storage.session.get(key))[key];
    if (record?.video && !videoFileResponse(item)) throw new Error("平台返回的内容不是可保存的视频文件。");
    const finalUrl = item.finalUrl || item.url;
    const name = record?.name || item.filename.split(/[\\/]/).pop();
    let info = fileInfo(name, finalUrl, item.mime);
    if (record?.previewOnly) {
      const mime = (item.mime || "").split(";")[0].trim().toLowerCase();
      const generic = !mime || mime === "application/octet-stream";
      if (generic && !info.confirmed && !fileInfo(name, item.url).confirmed && /\.pdf$/i.test(item.filename || "")) {
        info = fileInfo(name, finalUrl, "application/pdf");
      }
      if (!info.confirmed || info.extension !== "pdf" || !(generic || mime === "application/pdf")) {
        throw new Error(generic && !info.confirmed ? "平台未标明文件格式，无法确认 PDF 预览。" : "平台返回的内容不是 PDF 预览，已取消保存。");
      }
    }
    suggest({ filename: record?.folder ? `${record.folder}/${info.filename}` : info.filename, conflictAction: "uniquify" });
  };
  determine().catch(async error => {
    try {
      await chrome.storage.session.set({ [`error:${item.id}`]: error.message });
      await chrome.downloads.cancel(item.id);
    } finally { suggest(); }
  }).catch(() => {});
  return true;
});

chrome.downloads.onChanged.addListener((delta) => {
  if (delta.error?.current) {
    // Chrome retains the actual interrupted/cancelled state; never label it as completed.
    chrome.storage.session.get(`download:${delta.id}`).then((saved) => {
      const record = saved[`download:${delta.id}`];
      if (record) return chrome.storage.session.set({ [`download:${delta.id}`]: { ...record, error: delta.error.current } });
    }).catch(() => {});
  }
});
