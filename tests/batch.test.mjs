import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { pageTask } from "../page-task.js";
import { videoFileResponse } from "../core.js";

const here = "https://course.example/course/42/content#/";
const activity = { id: 11, course_id: 42, module_id: 1, type: "material", title: "示例章节", published: true, is_started: true, is_closed: false,
  uploads: [{ reference_id: 7, name: "讲义.ppt", type: "document", allow_download: true }] };
const lesson = { ...activity, id: 12, type: "lesson", data: { allow_download: true, download_setting: "ALLOWALL" },
  video_suite: { videos: [{ camera_type: "INSTRUCTOR", file_url: "https://media.example/teacher.mp4" }, { camera_type: "ENCODER", file_url: "https://media.example/slides.mp4" }] } };
function site(handler) {
  const calls = [];
  async function fetch(target) {
    const url = new URL(target);
    calls.push(url);
    return Response.json(await handler(url));
  }
  const run = request => vm.runInNewContext(`(${pageTask.toString()})(request)`, {
    fetch, URL, URLSearchParams, request, location: { href: here }, document: { title: "示例课程" }, AbortController, setTimeout, clearTimeout
  });
  return { run, calls };
}
test("按章读取跨页清单，排除隐藏、未开始、其他课程，合并重复引用", async () => {
  const sitePage = site(url => {
    if (url.pathname.endsWith("modules")) return { modules: [{ id: 1, name: "第一章" }, { id: 2, is_hidden: true }] };
    const page = Number(url.searchParams.get("page"));
    return { page, pages: 2, activities: page === 1 ? [activity, { ...activity, id: 14, module_id: 2 }, { ...activity, id: 15, is_started: false }, { ...activity, id: 16, course_id: 99 }]
      : [activity, { ...activity, id: 13, uploads: [{ ...activity.uploads[0], allow_download: false },
          { ...activity.uploads[0], reference_id: 8, allow_download: false, upload: { deleted: true } }] }] };
  });
  const result = await sitePage.run({ action: "catalog" });
  assert.deepEqual(Array.from(result.rows, r => [r.activityId,r.supported,r.chapter]), [["11",true,"第一章"],["13",false,"第一章"]]);
  assert.equal(result.rows[1].previewOnly, true);
  assert.equal(sitePage.calls.length, 3);
});
test("录播分页条件和学生下载设置", async () => {
  const p = site(url => url.pathname.endsWith("modules") ? { modules: [] } :
    { page: 1, pages: 1, activities: [lesson, { ...lesson, id: 13, data: { allow_download: true, download_setting: "DENY" } }] });
  const result = await p.run({ action: "catalog", kind: "lesson" });
  assert.deepEqual(Array.from(result.rows, r => r.supported), [true,false]);
  assert.equal(JSON.parse(p.calls[1].searchParams.get("conditions")).category, "lesson");
  assert.ok(!JSON.stringify(result).includes("media.example"));
});
test("重复页报错并丢弃不完整目录", async () => {
  const p = site(url => url.pathname.endsWith("modules") ? { modules: [] } : { page: 1, pages: 2, activities: [activity] });
  assert.match((await p.run({ action: "catalog" })).error, /分页/);
});
const resolve = (a, extra = {}) => site(() => a).run({ action: "batchResolve", activityId: String(a.id), kind: a.type === "lesson" ? "lesson" : "slides", referenceId: "7", pageUrl: here, ...extra });
test("课件正常下载，权限撤销、过期章节和跨课程选择均停止", async () => {
  assert.equal((await resolve(activity)).url, "https://course.example/api/uploads/reference/7/blob");
  for (const a of [{ ...activity, course_id: 43 }, { ...activity, is_closed: true }, { ...activity, uploads: [] },
    { ...activity, uploads: [{ ...activity.uploads[0], allow_download: false }] }]) assert.equal((await resolve(a)).ok, false);
});
test("批量课件复核引用后只保存提供的 PDF 预览，不能把已删除附件或视频当作预览", async () => {
  const request = { action: "batchResolve", activityId: "11", referenceId: "7", kind: "slides", previewOnly: true };
  for (const change of [{}, { deleted: true }, { type: "video" }]) {
    const detail = { ...activity, uploads: [{ ...activity.uploads[0], allow_download: false, ...change }] };
    const fixture = site(url => url.pathname.endsWith("/url") ?
      { status: "ready", url: "https://files.example/slide.pdf" } : detail);
    const result = await fixture.run(request);
    const available = !change.deleted && !change.type;
    assert.equal(result.ok, available);
    assert.equal(fixture.calls.length, available ? 2 : 1);
    if (available) assert.equal(result.url, "https://files.example/slide.pdf");
  }
});
test("批量选择原生 PDF 时，预览服务返回无扩展名地址也应交给浏览器核实", async () => {
  const doc = { ...activity, uploads: [{ ...activity.uploads[0], name: "课件.pdf", allow_download: false }] };
  const url = "https://files.example/objects/abc123?signature=fixture";
  const fixture = site(target => target.pathname.endsWith("/url") ? {status: "ready", url} : doc);
  const result = await fixture.run({action:"batchResolve", activityId:"11", referenceId:"7", kind:"slides", previewOnly:true});
  assert.equal(result.ok, true, result.error);
  assert.equal(result.previewOnly, true);
  assert.equal(result.url, url);
  assert.deepEqual(fixture.calls.map(call => call.pathname), ["/api/activities/11", "/api/uploads/reference/document/7/url"]);
});
test("录播按画面选择并在下载前重新核对授权", async () => {
  assert.equal((await resolve(lesson)).url, "https://media.example/slides.mp4");
  assert.equal((await resolve(lesson, { camera: "INSTRUCTOR" })).url, "https://media.example/teacher.mp4");
  assert.equal((await resolve(lesson, { camera: "STUDENTS" })).ok, false);
  assert.equal((await resolve({ ...lesson, data: { allow_download: false, download_setting: "ALLOWALL" } })).ok, false);
});
test("响应类型检查拒绝播放清单、网页、未知预览内容", () => {
  const file = { url: "https://media.example/preview", filename: "preview" };
  for (const mime of ["application/vnd.apple.mpegurl", "text/html", "audio/mpeg", "application/octet-stream"]) assert.equal(videoFileResponse({ ...file, mime }), false);
  assert.equal(videoFileResponse({ ...file, filename: "suggested.mp4", mime: "application/octet-stream" }), false);
  assert.equal(videoFileResponse({ ...file, mime: "video/mp4" }), true);
});

test("真实响应结构：录播详情省略起止状态，下载时从所选目录页复核", async () => {
  const { is_started, is_closed, ...detail } = lesson;
  const request = { action: "batchResolve", activityId: String(lesson.id), kind: "lesson", catalogPage: 2 };
  for (const [listed, allowed] of [[lesson, true], [{ ...lesson, is_started: false }, false],
    [{ ...lesson, is_closed: true }, false], [{ ...lesson, published: false }, false],
    [{ ...lesson, course_id: 99 }, false], [{ ...lesson, data: { allow_download: false } }, false], [null, false]]) {
    const fixture = site(url => url.pathname.endsWith("coursewares") ? { page: 2, activities: listed ? [listed] : [] } : detail);
    const response = await fixture.run(request);
    assert.equal(response.ok, allowed);
    assert.equal(fixture.calls[1].searchParams.get("page"), "2");
    assert.equal(JSON.parse(fixture.calls[1].searchParams.get("conditions")).category, "lesson");
    if (allowed) assert.equal(response.url, lesson.video_suite.videos[1].file_url);
    else assert.equal(response.url, undefined);
  }
  for (const override of [{ is_started: false }, { is_closed: true }, { published: false }, { data: { allow_download: false } }]) {
    const fixture = site(() => ({ ...detail, ...override }));
    assert.equal((await fixture.run(request)).ok, false);
    assert.equal(fixture.calls.length, 1);
  }
});
