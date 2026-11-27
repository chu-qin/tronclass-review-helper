import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import { downloadLabel } from "../core.js";

test("批量页勾选两章和两节录播，逐项等待完成，失败保留，停止后续任务", async () => {
  class Element {
    children = [];
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren() { this.children = []; }
    querySelectorAll() { return this.children.filter(node => node.className === "row").map(node => node.children[2]); }
  }
  const ids = ["course","kind","camera-label","camera","refresh","notice","all","start","stop","progress","list"];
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
          rows: ["A","B","C"].map((chapter,i) => ({ key: kind + chapter, activityId: String(i+1), chapter, kind, name: chapter, supported: i < 2 })) };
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
  vm.runInNewContext(source.replace(/^import .*?;\n/, ""), { document, chrome, location: { hash: "#42" }, window: { addEventListener() {} }, downloadLabel, setInterval, clearInterval });
  await setImmediate();
  const selectAll = () => { ui.all.checked = true; ui.all.onchange(); };
  const finish = async (id, state) => {
    items.get(id).state = state;
    listener({ id, state: { current: state } });
    await setImmediate();
  };
  selectAll();
  let run = ui.start.onclick();
  await setImmediate();
  assert.equal(downloads.length, 1);
  await finish(1, "complete");
  assert.equal(downloads.length, 2);
  await finish(2, "interrupted");
  await run;
  assert.match(ui.progress.textContent, /已完成 1 项，失败 1 项/);
  assert.equal(ui.start.textContent, "下载已选 1 项");
  ui.kind.value = "lesson";
  await ui.kind.onchange();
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
});
