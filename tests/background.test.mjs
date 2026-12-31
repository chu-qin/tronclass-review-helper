import test from "node:test";
import assert from "node:assert/strict";

const session = {};
const listeners = {};
const requests = [];
const items = new Map();
const pageUrl = "https://course.example.edu/course/42/learning-activity#/1001";
const opaquePreview = "https://files.example/objects/abc123?signature=fixture";
let nextId = 7;
globalThis.chrome = {
  runtime: { id: "test-extension", getURL: (path) => `chrome-extension://test-extension/${path}`, onMessage: { addListener: (fn) => { listeners.message = fn; } } },
  scripting: { executeScript: async (args) => {
    requests.push(args);
    if (args.args[0].referenceId === "2002") {
      return [{ result: { ok: true, pageUrl, title: "示例课程 - 畅课", previewOnly: true,
        resource: { id: "2002", name: "示例课件.pdf" }, url: opaquePreview } }];
    }
    return [{ result: { ok: true, pageUrl, previewOnly: args.args[0].previewOnly,
      resource: { id: "2001", name: "第2章.ppt" }, url: "https://files.example/chapter2.pdf?signature=fresh" } }];
  } },
  storage: { session: {
    set: async (values) => Object.assign(session, values),
    get: async (key) => key === null ? { ...session } : { [key]: session[key] }
  } },
  downloads: {
    download: async (options) => { const id = nextId++; items.set(id, { id, byExtensionId: "test-extension", state: "in_progress", filename: options.filename, options }); return id; },
    search: async ({ id }) => items.has(id) ? [items.get(id)] : [],
    show: async (id) => { listeners.shown = id; },
    cancel: async (id) => { listeners.cancelled = id; },
    onDeterminingFilename: { addListener: (fn) => { listeners.filename = fn; } },
    onChanged: { addListener: (fn) => { listeners.changed = fn; } }
  }
};
const { handleRequest } = await import("../background.js");

test("下载由后台处理，文件名为实际 PDF，保存窗口开启且不覆盖旧文件", async () => {
  const result = await handleRequest({ type: "DOWNLOAD", tabId: 42, pageUrl, referenceId: "2001" });
  assert.equal(result.filename, "第2章.pdf");
  assert.equal(items.get(result.id).options.saveAs, true);
  assert.equal(items.get(result.id).options.conflictAction, "uniquify");
  assert.equal(requests.at(-1).world, "ISOLATED");
  assert.equal(requests.at(-1).args[0].pageUrl, pageUrl);
  assert.equal(JSON.stringify(session).includes("signature="), false);
  assert.equal(JSON.stringify(session).includes("files.example"), false);
});
test("重新打开弹窗可按页面查询本插件下载，不混入其他扩展", async () => {
  items.get(7).state = "complete";
  const result = await handleRequest({ type: "STATUS", pageUrl });
  assert.equal(result.items[0].state, "complete");
  items.get(7).byExtensionId = "other-extension";
  assert.equal((await handleRequest({ type: "STATUS", pageUrl })).items.length, 0);
  items.get(7).byExtensionId = "test-extension";
});
test("MIME 修正后缀；网页响应取消下载且保留具体错误", async () => {
  const suggestion = await new Promise(resolve => listeners.filename({ id: 7, byExtensionId: "test-extension", filename: "第2章.ppt", url: "https://files.example/file", mime: "application/pdf" }, resolve));
  assert.equal(suggestion.filename, "第2章.pdf");
  await new Promise(resolve => listeners.filename({ id: 8, byExtensionId: "test-extension", filename: "chapter.ppt", url: "https://files.example/login", mime: "text/html" }, resolve));
  assert.equal(listeners.cancelled, 8);
  assert.match(session["error:8"], /网页/);
});
test("只接受扩展自身弹窗的操作请求", async () => {
  assert.equal(listeners.message({ type: "SCAN", tabId: 42 }, { id: "other", url: "https://example.org" }, () => {}), false);
  assert.equal(listeners.message({ type: "SCAN", tabId: 42 }, { id: "test-extension", url: "https://example.org" }, () => {}), false);
});
test("只能定位自身下载记录", async () => {
  await handleRequest({ type: "SHOW", id: 7 });
  assert.equal(listeners.shown, 7);
  await assert.rejects(() => handleRequest({ type: "SHOW", id: 999 }));
});
test("预览下载校验最终响应，拒绝伪装成 PDF 的其他格式", async () => {
  for (const mime of ["application/pdf", "application/vnd.ms-powerpoint", "application/xml"]) {
    const result = await handleRequest({ type: "DOWNLOAD", tabId: 42, pageUrl, referenceId: "2001", previewOnly: true });
    assert.equal(requests.at(-1).args[0].previewOnly, true);
    const item = items.get(result.id);
    const suggestion = await new Promise(resolve => listeners.filename({ ...item, mime, url: item.options.url }, resolve));
    if (mime === "application/pdf") assert.equal(suggestion.filename, "第2章.pdf");
    else assert.equal(listeners.cancelled, item.id);
  }
});
test("无后缀预览由响应确认格式，单件与批量均保留附件名称，不保存签名地址", async () => {
  for (const type of ["DOWNLOAD", "BATCH_FILE"]) {
    for (const [mime, filename, finalUrl] of [
      ["application/pdf; charset=binary", "abc123", "https://cdn.example/file"],
      ["application/octet-stream", "server.pdf", opaquePreview],
      ["application/octet-stream", "abc123", "https://cdn.example/ready.pdf"]
    ]) {
      const result = await handleRequest({type, tabId: 42, pageUrl, referenceId: "2002", previewOnly: true});
      const item = items.get(result.id);
      assert.equal("filename" in item.options, false);
      const suggested = await new Promise(resolve => listeners.filename({ ...item, url: item.options.url, filename, mime, finalUrl }, resolve));
      assert.equal(suggested.filename, (type === "BATCH_FILE" ? "示例课程/" : "") + "示例课件.pdf");
      assert.ok(!JSON.stringify(session).includes("signature="));
    }
  }
});
test("仅有课件名或查询参数中的 pdf 不足以确认预览，拒绝网页、错误数据和未知文件", async () => {
  for (const [mime, filename] of [["text/html", "login.pdf"], ["application/json", "error.pdf"],
    ["application/xml", "error.pdf"], ["application/octet-stream", "abc123"], ["", "file"],
    ["application/vnd.ms-powerpoint", "slide.pdf"]]) {
    const result = await handleRequest({type: "BATCH_FILE", tabId: 42, pageUrl, referenceId: "2002", previewOnly: true});
    const item = items.get(result.id);
    const suggested = await new Promise(resolve => listeners.filename({ ...item, url: item.options.url, filename, mime,
      finalUrl: "https://cdn.example/download?name=demo.pdf" }, resolve));
    assert.equal(suggested, undefined);
    assert.equal(listeners.cancelled, item.id);
    assert.match(session[`error:${item.id}`], /网页|PDF/);
  }
});
