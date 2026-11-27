const extensions = new Set(["pdf", "ppt", "pptx", "doc", "docx", "xls", "xlsx", "txt", "csv", "zip", "rar", "7z", "jpg", "jpeg", "png"]);
const mimeExtensions = {
  "application/pdf": "pdf",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/zip": "zip", "text/plain": "txt", "text/csv": "csv",
  "image/jpeg": "jpg", "image/png": "png", "video/mp4": "mp4", "video/webm": "webm",
  "video/quicktime": "mov", "video/x-matroska": "mkv", "video/x-m4v": "m4v"
};

export function extensionOf(name) {
  const ext = String(name).match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase();
  return extensions.has(ext) || ["mp4", "webm", "mov", "mkv", "m4v"].includes(ext) ? ext : "";
}

export function safeName(name) {
  let result = String(name || "课件").normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, "_").replace(/^[.\s]+|[.\s]+$/g, "");
  result = Array.from(result).slice(0, 110).join("");
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(result)) result = `_${result}`;
  return result || "课件";
}

export function fileInfo(name, url, mime = "") {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error("只支持 HTTPS 文件地址。");
  const contentType = mime.split(";")[0].trim().toLowerCase();
  if (["text/html", "application/xhtml+xml", "application/json"].includes(contentType)) {
    throw new Error("下载地址返回了网页或错误信息，请重新登录并识别课件。");
  }
  let path = parsed.pathname;
  try { path = decodeURIComponent(path); } catch { /* Keep undecodable paths intact. */ }
  if (/\.(?:exe|msi|bat|cmd|ps1|js|vbs|com|scr|html?|xhtml)$/i.test(path)) {
    throw new Error("该地址不是支持的课件文件。");
  }
  const actualExt = mimeExtensions[contentType] || extensionOf(path);
  const namedExt = extensionOf(name);
  const ext = actualExt || namedExt;
  const clean = safeName(name);
  const base = clean.replace(/\.[a-z0-9]{1,8}$/i, "");
  const filename = ext ? `${base || "课件"}.${ext}` : clean;
  return { filename, extension: ext, confirmed: Boolean(actualExt), converted: Boolean(actualExt && namedExt && actualExt !== namedExt) };
}

export function videoFileResponse(item) {
  const mime = (item.mime || "").split(";")[0].trim().toLowerCase();
  if (["mp4", "m4v", "mov", "webm", "mkv"].includes(mimeExtensions[mime])) return true;
  if (mime && mime !== "application/octet-stream") return false;
  return /\.(mp4|m4v|mov|webm|mkv)$/i.test(new URL(item.finalUrl || item.url).pathname);
}

export function downloadLabel(item) {
  if (item.errorMessage) return item.errorMessage;
  if (item.state === "complete") return "已下载完成";
  if (item.state === "interrupted") return item.error === "USER_CANCELED" ? "已取消下载" : `下载中断（${item.error || "请重试"}）`;
  if (item.paused) return "下载已暂停，请在 Chrome 下载列表中继续";
  if (item.totalBytes > 0) return `下载中 ${Math.min(100, Math.floor(item.bytesReceived / item.totalBytes * 100))}%`;
  return "等待保存或正在下载…";
}
