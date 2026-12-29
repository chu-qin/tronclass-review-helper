import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import { downloadLabel } from "../core.js";
import { day, timeRange } from "../review-model.js";

test("批量页勾选两章和两节录播，逐项等待完成，失败保留，停止后续任务", async () => {
  class Element {
    children = [];
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren() { this.children = []; }
    focus() {}
  }
  const ids = ["course","kind","camera-label","camera","refresh","notice","all","start","stop","progress","list","categories","allLabel","meter","showAll","filter"];
  const ui = Object.fromEntries(ids.map(id => [id, Object.assign(new Element(), { id })]));
  ui.kind.value = "slides";
  ui.camera.value = "auto";
  let listener;
  const downloads = [];
  const items = new Map();
  const chrome = {
    runtime: { id: "fixture", sendMessage: async msg => {
      if (msg.type === "CATALOG") {
        const kind = msg.kind === "lesson" ? "lesson" : "slides";
        return { ok: true, pageUrl: "https://course.example/course/42/content", title: "示例课程",
          rows: ["A","B","C"].map((chapter,i) => ({ key: kind + chapter, activityId: String(i+1), chapter, kind, name: chapter, supported: i < 2,
            start: Date.UTC(2025,9,6,0,i*50), end: Date.UTC(2025,9,6,0,i*50+45) })) };
      }
      downloads.push(msg);
      const id = downloads.length;
      items.set(id, { id, state: "in_progress", byExtensionId: "fixture" });
      return { ok: true, id };
    } },
    downloads: { search: async ({id}) => [items.get(id)], onChanged: {
      addListener: fn => { listener = fn; }, removeListener: () => { listener = null; }
    } }, storage: { session: { get: async () => ({}) } }
  };
  const document = { querySelectorAll: () => Object.values(ui), createElement: () => new Element() };
  const source = await readFile(new URL("../batch.js", import.meta.url), "utf8");
  vm.runInNewContext(source.replace(/^import .*?;\r?\n/gm, ""), { document, chrome, location: { hash: "#42" }, window: { addEventListener() {} }, downloadLabel, day, timeRange, setInterval, clearInterval });
  await setImmediate();
  const selectAll = () => { ui.all.checked = true; ui.all.onchange(); };
  const finish = async (id, state) => {
    items.get(id).state = state;
    listener({ id, state: { current: state } });
    await setImmediate();
  };
  // Filtering scopes bulk selection. Previously checked items stay visible in the download count.
  const search = value => { ui.filter.value = value; ui.filter.oninput(); };
  const chapterBox = ui.list.children[0].children[0].children[0].children[0];
  chapterBox.checked = true;
  chapterBox.onchange();
  assert.equal(ui.all.indeterminate, true);
  search("B");
  assert.equal(ui.all.checked, false);
  assert.equal(ui.showAll.hidden, false);
  assert.match(ui.showAll.textContent, /含 1 项/);
  selectAll();
  assert.equal(ui.start.textContent, "下载已选 2 项");
  search("C");
  assert.equal(ui.all.disabled, true);
  assert.match(ui.showAll.textContent, /含 2 项/);
  ui.showAll.onclick();
  assert.equal(ui.all.checked, true);
  assert.equal(ui.showAll.hidden, true);
  selectAll();
  let run = ui.start.onclick();
  await setImmediate();
  assert.equal(downloads.length, 1);
  assert.equal(ui.filter.disabled, true);
  assert.equal(ui.meter.max, 2);
  await finish(1, "complete");
  assert.equal(downloads.length, 2);
  assert.equal(ui.meter.value, 1);
  await finish(2, "interrupted");
  await run;
  assert.match(ui.progress.textContent, /已完成 1 项，失败 1 项/);
  assert.equal(ui.start.textContent, "下载已选 1 项");
  ui.kind.value = "lesson";
  await ui.kind.onchange();
  search("08:50");
  assert.equal(ui.list.children.length, 1);
  assert.match(ui.notice.textContent, /找到 1 项/);
  search("");
  selectAll();
  ui.camera.value = "INSTRUCTOR";
  run = ui.start.onclick();
  await setImmediate();
  assert.equal(downloads[2].camera, "INSTRUCTOR");
  ui.stop.onclick();
  await finish(3, "complete");
  await run;
  assert.match(ui.progress.textContent, /未开始 1 项/);
  assert.equal(downloads.length, 3);
  const firstStatus = ui.list.children[0].children[1].children.at(-1);
  assert.equal(firstStatus.textContent, "已下载完成");
  ui.camera.value = "ENCODER";
  ui.camera.onchange();
  assert.equal(firstStatus.textContent, "");
  ui.camera.value = "INSTRUCTOR";
  ui.camera.onchange();
  assert.equal(firstStatus.textContent, "已下载完成");
});
