import { pageTask } from "./page-task.js";
import { fileInfo } from "./core.js";

async function runPage(tabId, request) {
  if (!Number.isInteger(tabId)) throw new Error("没有找到当前标签页，请重新打开插件。");
  const results = await chrome.scripting.executeScript({ target: { tabId }, world: "ISOLATED", func: pageTask, args: [request] });
  const result = results[0]?.result;
  if (!result?.ok) throw new Error(result?.error || "无法读取页面，请刷新课件页并重新打开插件。");
  return result;
}

export async function handleRequest(message) {
  if (message.type === "SCAN") return runPage(message.tabId, { action: "scan" });
  if (message.type === "DOWNLOAD") {
    const result = await runPage(message.tabId, { action: "resolve", pageUrl: message.pageUrl, referenceId: message.referenceId });
    const info = fileInfo(result.resource.name, result.url);
    const id = await chrome.downloads.download({ url: result.url, filename: info.filename, saveAs: message.saveAs !== false, conflictAction: "uniquify" });
    // Do not persist signed URLs, cookies or course content.
    await chrome.storage.session.set({ [`download:${id}`]: {
      id, referenceId: result.resource.id, pageUrl: result.pageUrl, name: result.resource.name,
      filename: info.filename, extension: info.extension, converted: info.converted, startedAt: Date.now()
    } });
    return { ok: true, id, ...info };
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
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL("popup.html")) return false;
  handleRequest(message).then(sendResponse).catch((error) => sendResponse({ ok: false, error: error.message || "操作失败，请重试。" }));
  return true;
});

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  if (item.byExtensionId !== chrome.runtime.id) return;
  try {
    const info = fileInfo(item.filename.split(/[\\/]/).pop(), item.finalUrl || item.url, item.mime);
    suggest({ filename: info.filename, conflictAction: "uniquify" });
  } catch (error) {
    suggest();
    chrome.storage.session.set({ [`error:${item.id}`]: error.message }).catch(() => {});
    chrome.downloads.cancel(item.id).catch(() => {});
  }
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
