export const cameras = ["ENCODER", "INSTRUCTOR"];
export const cameraName = { ENCODER: "课件", INSTRUCTOR: "教师" };
export const formatTime = seconds => Number.isFinite(seconds) && seconds >= 0
  ? Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0") : "—";

function stamp(value) {
  if (typeof value === "string" && /^\d{10}(?:\d{3})?$/.test(value)) value = Number(value);
  if (typeof value === "number" && Number.isFinite(value)) return value < 1e11 ? value * 1000 : value;
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(value)) return NaN;
  const iso = value.replace(" ", "T");
  return Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/i.test(iso) ? iso : iso + "+08:00");
}
export function day(value) {
  const t = stamp(value);
  return Number.isFinite(t) ? new Date(t + 8 * 3600000).toISOString().slice(0, 10) : "时间待确认";
}
export function timeRange(parts) {
  const hhmm = value => {
    const t = stamp(value);
    return Number.isFinite(t) ? new Date(t + 8 * 3600000).toISOString().slice(11,16) : "";
  };
  const start=hhmm(parts[0]?.start), end=hhmm(parts.at(-1)?.end);
  return start && end ? start + "–" + end : "";
}
// Generated timetable titles often differ only in their trailing date and clock times.
export function displayLessonTitle(parts, rows, courseTitle = "") {
  const title = parts[0]?.title?.trim() || "";
  const period = timeRange(parts);
  if (!period) return title || "本地课节";
  const timetable = /(?:\s+|^)\d{4}[-./年]\d{1,2}[-./月]\d{1,2}日?\s+\d{1,2}:\d{2}(?::\d{2})?\s*[-–—~至]\s*\d{1,2}:\d{2}(?::\d{2})?\s*$/;
  const prefix = title.replace(timetable, "").trim();
  const course = courseTitle.replace(/\s*[-–—]\s*畅课\s*$/, "").trim();
  const repeatedSchedule = prefix !== title && rows.some(p => p.title !== title && p.title?.replace(timetable, "").trim() === prefix);
  if (!title || title === course || repeatedSchedule) return period;
  return prefix || period;
}
export function sameClass(a,b) {
  const first=new Set(a.classes || []), second=new Set(b.classes || []);
  return a.courseId === b.courseId && first.size === second.size && [...first].every(id => second.has(id));
}
export function lessons(rows, overrides = {}) {
  const sorted = [...new Map(rows.map(row => [row.activityId, row])).values()].sort((a,b) =>
    (stamp(a.start) || Infinity) - (stamp(b.start) || Infinity) || String(a.activityId).localeCompare(String(b.activityId)));
  const ids = new Map(sorted.map(row => [row.activityId, row]));
  const edges = new Map(sorted.map(row => [row, []]));
  const overlaps = new Set();
  const used = new Set();
  const groups = [];
  const push = parts => { parts.forEach(p => used.add(p)); groups.push(parts); };
  for (const [a,b] of Object.entries(overrides)) {
    const first = ids.get(a), second = ids.get(b);
    if (first && second && first !== second && overrides[b] === a && !used.has(first) && sameClass(first,second))
      push([first,second].sort((x,y) => sorted.indexOf(x) - sorted.indexOf(y)));
  }
  const valid = sorted.filter(p => !used.has(p) && stamp(p.end) > stamp(p.start) && day(p.start) === day(p.end));
  for (let i = 0; i < valid.length; i++) {
    const a = valid[i];
    for (const b of valid.slice(i+1)) {
      const gap = stamp(b.start) - stamp(a.end);
      if (gap > 360000) break;
      if (!sameClass(a,b) || day(a.start) !== day(b.start)) continue;
      if (gap < 0) { overlaps.add(a); overlaps.add(b); }
      if (gap >= 240000 && !Object.hasOwn(overrides,a.activityId) && !Object.hasOwn(overrides,b.activityId)) {
        edges.get(a).push(b); edges.get(b).push(a);
      }
    }
  }
  for (const a of sorted) {
    if (used.has(a)) continue;
    const neighbors = edges.get(a), b = neighbors[0];
    if (neighbors.length === 1 && edges.get(b).length === 1 && !used.has(b) && !overlaps.has(a) && !overlaps.has(b)) push([a,b]);
    else push([a]);
  }
  return groups.sort((a,b) => sorted.indexOf(a[0]) - sorted.indexOf(b[0]));
}
export function locate(seconds, durations) {
  let index = 0, time = Math.max(0, seconds);
  while (index < durations.length - 1 && Number.isFinite(durations[index]) && time >= durations[index]) time -= durations[index++];
  return { index, time: Math.min(time, durations[index] ?? Infinity) };
}
export function syncTarget(master, offset, duration) {
  return Math.max(0, Math.min(master + offset, Number.isFinite(duration) ? duration : Infinity));
}
export function safeFile(name) {
  return typeof name === "string" && name.length <= 255 && !/[<>:"/\\|?*\x00-\x1f]/.test(name) && /\.mp4$/i.test(name);
}
export function parseLocal(data) {
  if (data?.format !== "tronclass-review/1" || !Array.isArray(data.parts) || ![1,2].includes(data.parts.length)) throw Error("复习清单格式不兼容。");
  return data.parts.map((p,i) => {
    const files = Object.fromEntries(cameras.filter(c => safeFile(p.files?.[c])).map(c => [c,p.files[c]]));
    if (!Object.keys(files).length || Object.keys(files).length !== Object.keys(p.files || {}).length) throw Error("清单含无效机位或文件名。");
    return { activityId: String(i + 1), title: String(p.title || "第 " + (i+1) + " 课时"), files, silent: cameras.filter(c => p.silent?.includes(c)),
      duration: Number.isFinite(p.duration) && p.duration > 0 ? p.duration : null,
      offset: Number.isFinite(p.offset) ? p.offset : 0 };
  });
}
