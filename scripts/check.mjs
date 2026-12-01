import { readFile, readdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8"));
if (manifest.manifest_version !== 3) throw new Error("Expected Manifest V3");
const allowed = ["activeTab", "scripting", "downloads", "storage"];
if (JSON.stringify(manifest.permissions) !== JSON.stringify(allowed) || manifest.host_permissions || manifest.content_scripts) throw new Error("Unexpected permissions");
for (const filename of ["review.html", "review.js", "review-model.js", "review-link.js", "appearance.js", "appearance.css", "review.css", "batch.html", "batch.js", "batch.css", "background.js", "popup.html", "popup.css", "popup.js", "page-task.js", "core.js", ...Object.values(manifest.icons)]) {
  if (!(await readFile(path.join(root, filename))).length) throw new Error(`Missing runtime asset: ${filename}`);
}
async function inspect(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if ([".git", "node_modules", "dist"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await inspect(full);
    else if (/\.(?:js|mjs)$/.test(full)) {
      const result = spawnSync(process.execPath, ["--check", full], { encoding: "utf8" });
      if (result.status !== 0) throw new Error(result.stderr);
    }
    if (entry.isFile() && /\.(?:pdf|pptx?|docx?|pem|key|crx)$/i.test(entry.name)) throw new Error("Unexpected document or credential artifact");
  }
}
await inspect(root);
console.log("Manifest, runtime assets, permissions and JavaScript syntax: OK");
