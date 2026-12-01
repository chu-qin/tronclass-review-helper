import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8"));
const runtime = ["manifest.json", "review.html", "appearance.js", "appearance.css", "review.css", "review.js", "review-model.js", "review-link.js", "batch.html", "batch.js", "batch.css", "background.js", "core.js", "page-task.js", "popup.html", "popup.css", "popup.js", "help.html", "help.css", "LICENSE", "NOTICE.md", ...new Set(Object.values(manifest.icons))];
const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
const localChunks = [], centralChunks = [];
let offset = 0;
for (const filename of runtime) {
  const data = await readFile(path.join(root, filename));
  const name = Buffer.from(`tronclass-review-helper/${filename}`);
  const checksum = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6);
  local.writeUInt16LE(33, 12); local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x800, 8); central.writeUInt16LE(33, 14); central.writeUInt32LE(checksum, 16);
  central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
  localChunks.push(local, name, data); centralChunks.push(central, name);
  offset += local.length + name.length + data.length;
}
const directory = Buffer.concat(centralChunks), end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50); end.writeUInt16LE(runtime.length, 8); end.writeUInt16LE(runtime.length, 10);
end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
const destination = path.join(root, "dist", `tronclass-review-helper-v${manifest.version}.zip`);
await mkdir(path.dirname(destination), { recursive: true });
await writeFile(destination, Buffer.concat([...localChunks, directory, end]));
console.log(`Created ${path.relative(root, destination)} (${runtime.length} runtime files)`);
