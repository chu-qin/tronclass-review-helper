import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { fileInfo, safeName, downloadLabel } from "../core.js";
import { pageTask } from "../page-task.js";

const pageUrl = "https://course.example.edu/course/42/learning-activity#/1001";
const fileUrl = "https://files.example.edu/tcmedia/lms-media/outbound/example.pdf?X-Amz-Signature=test";
const references = { references: [{ id: 2001, name: "示例章节.ppt", type: "document", allow_download: true, upload: { id: 3001 } }] };

function fixture({ url = pageUrl, list = references, resolved = { status: "ready", url: fileUrl }, handler, anchors = [], legacy = false } = {}) {
  const calls = [];
  const sandbox = {
    location: { href: url }, document: { title: "示例课程 - 畅课", querySelectorAll: () => anchors },
    URL, AbortController, setTimeout, clearTimeout,
    fetch: async (target, options) => {
      calls.push({ target, options });
      if (handler) return handler(target, options, sandbox);
      const activity = legacy ? {} : { uploads: list.references.map(ref => ({ ...ref, reference_id: ref.id, id: ref.upload?.id || ref.id })) };
      const body = target.includes("upload_references") ? list : /\/api\/activities\/\d+$/.test(target) ? activity : resolved;
      return new Response(JSON.stringify(body), {
        status: 200, headers: { "Content-Type": "application/json" }
      });
    }
  };
  return { calls, sandbox, run: (request) => vm.runInNewContext(`(${pageTask.toString()})(request)`, { ...sandbox, request }) };
}

test("真实案例：PPT 文件名 + PDF URL 保存成 PDF", () => {
  assert.deepEqual(fileInfo("示例章节.ppt", fileUrl), {
    filename: "示例章节.pdf", extension: "pdf", converted: true, confirmed: true
  });
});
test("响应 MIME 比旧文件名和 URL 的后缀更可信", () => {
  assert.equal(fileInfo("chapter.ppt", "https://files.example/chapter.ppt", "application/pdf; charset=binary").filename, "chapter.pdf");
});
test("中文路径、非法字符、Windows 保留名与超长名称", () => {
  assert.equal(safeName("..\\第2章/运算:方法?.ppt"), "_第2章_运算_方法_.ppt");
  assert.equal(safeName("CON.pdf"), "_CON.pdf");
  assert.equal(safeName("..."), "课件");
  assert.ok(Array.from(safeName("课".repeat(300))).length <= 110);
  assert.equal(fileInfo("file.pptx", "https://files.example/%E8%AF%BE%E4%BB%B6.pdf").filename, "file.pdf");
});
test("拒绝网页响应、可执行地址和非 HTTPS 地址", () => {
  assert.throws(() => fileInfo("课件.ppt", fileUrl, "text/html"));
  assert.throws(() => fileInfo("课件.ppt", "https://files.example/install.exe"));
  assert.throws(() => fileInfo("课件.ppt", "javascript:alert(1)"));
});
test("只把完成状态标记为完成，中断和取消单独显示", () => {
  assert.equal(downloadLabel({ state: "complete" }), "已下载完成");
  assert.equal(downloadLabel({ state: "interrupted", error: "USER_CANCELED" }), "已取消下载");
  assert.match(downloadLabel({ state: "interrupted", error: "NETWORK_FAILED" }), /中断/);
  assert.equal(downloadLabel({ state: "in_progress", bytesReceived: 50, totalBytes: 100 }), "下载中 50%");
});
test("独立注入函数扫描 reference ID，不误用 upload ID", async () => {
  const page = fixture();
  const result = await page.run({ action: "scan" });
  assert.equal(result.ok, true);
  assert.equal(result.resources[0].id, "2001");
  assert.equal(result.resources[0].name, references.references[0].name);
  assert.equal(page.calls[0].target, "https://course.example.edu/api/activities/1001");
  assert.equal(page.calls[0].options.credentials, "same-origin");
});
test("全屏课件页也能识别；无关页面不发送请求", async () => {
  const full = fixture({ url: pageUrl.replace("learning-activity#", "learning-activity/full-screen#") });
  assert.equal((await full.run({ action: "scan" })).ok, true);
  const unrelated = fixture({ url: "https://example.org/" });
  assert.equal((await unrelated.run({ action: "scan" })).ok, false);
  assert.equal(unrelated.calls.length, 0);
});
test("旧版平台可回退到 references 接口", async () => {
  const page = fixture({ legacy: true });
  assert.equal((await page.run({ action: "scan" })).resources[0].id, "2001");
  assert.equal(page.calls[1].target, "https://course.example.edu/api/activities/1001/upload_references");
});
test("活动响应不能把 upload ID 当作 reference ID", async () => {
  const page = fixture({ handler: async () => new Response(JSON.stringify({ uploads: [{ id: 3001, name: "示例.ppt" }] }), { headers: { "Content-Type": "application/json" } }) });
  assert.equal((await page.run({ action: "scan" })).resources.length, 0);
});
test("页面显示正常下载入口且允许下载时，优先使用该入口", async () => {
  const direct = "https://course.example.edu/api/uploads/reference/2001/blob";
  const page = fixture({ list: { references: [{ ...references.references[0], allow_download: true }] }, anchors: [{ href: direct, getClientRects: () => [1] }] });
  const result = await page.run({ action: "resolve", pageUrl, referenceId: "2001" });
  assert.equal(result.url, direct);
  assert.equal(page.calls.length, 1);
});
test("原件下载保留授权检查，允许但没有可见链接时使用平台文件地址", async () => {
  const direct = "https://course.example.edu/api/uploads/reference/2001/blob";
  for (const [allow, rects] of [[false, [1]], [true, []]]) {
    const page = fixture({ list: { references: [{ ...references.references[0], allow_download: allow }] }, anchors: [{ href: direct, getClientRects: () => rects }] });
    const result = await page.run({ action: "resolve", pageUrl, referenceId: "2001" });
    assert.equal(result.ok, allow);
    assert.equal(result.url, allow ? fileUrl : undefined);
    assert.equal(page.calls.length, allow ? 2 : 1);
  }
});
test("详情页可单独保存平台就绪的 PDF 预览，原件关闭或缺少标志也能识别", async () => {
  for (const legacy of [false, true]) {
    for (const allow_download of [false, undefined]) {
      const reference = { ...references.references[0], allow_download, origin_allow_download: true };
      const page = fixture({ legacy, list: { references: [reference] } });
      const scan = await page.run({ action: "scan" });
      const [attachment] = scan.resources;
      assert.equal(attachment.previewOnly, true);
      assert.equal(attachment.directUrl, null);
      assert.equal(JSON.stringify(scan).includes("Signature"), false);
      const result = await page.run({ action: "resolve", pageUrl, referenceId: attachment.id, previewOnly: true });
      assert.equal(result.url, fileUrl);
      assert.equal(result.previewOnly, true);
      assert.equal(fileInfo(result.resource.name, result.url).filename, "示例章节.pdf");
      assert.ok(page.calls.every(call => !call.target.endsWith("/blob")));
    }
  }
});
test("详情页不以预览路径是否包含 .pdf 为准，保留查询参数并等待浏览器核对格式", async () => {
  for (const name of ["示例.pdf", "示例.ppt"]) {
    const list = { references: [{ ...references.references[0], name, allow_download: false }] };
    for (const path of ["/preview/abc123?file=1&token=fixture", "/download?id=1", "/preview/doc%2Epdf"]) {
      const url = "https://files.example" + path;
      const page = fixture({ list, resolved: { status: "ready", url } });
      const result = await page.run({ action: "resolve", pageUrl, referenceId: "2001", previewOnly: true });
      assert.equal(result.ok, true, result.error);
      assert.equal(result.previewOnly, true);
      assert.equal(result.url, url);
      assert.ok(page.calls.every(call => !call.target.endsWith("/blob")));
    }
  }
});
test("预览转换中、返回原件、活动关闭或服务器拒绝时停止", async () => {
  const request = { action: "resolve", pageUrl, referenceId: "2001", previewOnly: true };
  const list = { references: [{ ...references.references[0], allow_download: false }] };
  for (const resolved of [{ status: "processing", url: fileUrl }, { status: "ready" },
    { status: "ready", url: "https://files.example/doc.pptx" },
    { status: "ready", url: "https://files.example/doc%2Eppt?name=preview.pdf" }]) {
    const page = fixture({ list, resolved });
    assert.equal((await page.run(request)).ok, false);
  }
  for (const is_closed of [false, true]) {
    const page = fixture({ handler: async target => target.includes("/activities/") ?
      Response.json({ is_closed, uploads: [{ reference_id: 2001, type: "slide", allow_download: false }] }) :
      new Response("", { status: 403 }) });
    const result = await page.run(request);
    assert.equal(result.ok, false);
    assert.match(result.error, is_closed ? /关闭/ : /拒绝/);
    assert.equal(page.calls.length, is_closed ? 1 : 2);
  }
});
test("去重、忽略已删除附件、视频显示为不支持", async () => {
  const page = fixture({ list: { references: [references.references[0], references.references[0], { id: 3, deleted: true }, { id: 4, type: "video", name: "课堂.mp4" }] } });
  const result = await page.run({ action: "scan" });
  assert.equal(result.resources.length, 2);
  assert.equal(result.resources[1].supported, false);
});
test("每次下载重新获取地址，不缓存签名链接", async () => {
  const page = fixture();
  for (let index = 0; index < 2; index++) {
    const result = await page.run({ action: "resolve", pageUrl, referenceId: "2001" });
    assert.equal(result.url, fileUrl);
  }
  assert.equal(page.calls.length, 4);
  assert.equal(page.calls[1].target, "https://course.example.edu/api/uploads/reference/document/2001/url");
});
test("旧页面与不存在的附件不触发文件地址请求", async () => {
  const stale = fixture();
  assert.match((await stale.run({ action: "resolve", pageUrl: `${pageUrl}0`, referenceId: "2001" })).error, /页面已切换/);
  assert.equal(stale.calls.length, 0);
  const missing = fixture();
  assert.match((await missing.run({ action: "resolve", pageUrl, referenceId: "999" })).error, /附件已发生变化/);
  assert.equal(missing.calls.length, 1);
});
test("请求过程中切换章节时丢弃旧结果", async () => {
  const page = fixture({ handler: async (_target, _options, sandbox) => {
    sandbox.location.href = `${pageUrl}8`;
    return new Response(JSON.stringify(references), { headers: { "Content-Type": "application/json" } });
  } });
  assert.match((await page.run({ action: "scan" })).error, /页面已切换/);
});
test("登录页、403、404 和非 JSON 响应都有明确提示", async () => {
  for (const [status, contentType, expectation] of [[401, "application/json", /登录/], [403, "application/json", /拒绝/], [404, "application/json", /不存在/], [200, "text/html", /网页/]]) {
    const page = fixture({ handler: async () => new Response("{}", { status, headers: { "Content-Type": contentType } }) });
    assert.match((await page.run({ action: "scan" })).error, expectation);
  }
});
test("转换未完成、空地址和恶意 scheme 不触发下载", async () => {
  for (const resolved of [{ status: "processing" }, { status: "ready" }, { url: "javascript:alert(1)" }, { url: "https://user:password@files.example/file.pdf" }]) {
    const page = fixture({ resolved });
    assert.equal((await page.run({ action: "resolve", referenceId: "2001", pageUrl })).ok, false);
  }
});
test("清单只有按需权限；所有本地资源和模块存在", () => {
  const root = new URL("../", import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", root), "utf8"));
  assert.deepEqual(manifest.permissions, ["activeTab", "scripting", "downloads", "storage"]);
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.content_scripts, undefined);
  for (const file of ["background.js", "popup.html", "popup.css", "popup.js", "core.js", "page-task.js", "help.html", "help.css", ...Object.values(manifest.icons)]) {
    assert.ok(readFileSync(new URL(file, root)).length > 0, file);
  }
});
