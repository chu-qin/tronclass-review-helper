// This function is injected as a standalone function. Keep every dependency inside it.
export async function pageTask(request) {
  try {
    const initialUrl = location.href;
    const current = new URL(initialUrl);
    const route = current.pathname.match(/^\/course\/(\d+)\/(index|content|courseware|lesson|learning-activity(?:\/full-screen)?)\/?$/);
    if (current.protocol !== "https:" || !route) throw new Error("请先打开课程的章节、课件、录播教材或活动详情页。");
    const courseId = route[1];
    const activityId = route[2].startsWith("learning-activity") ? current.hash.match(/^#\/(\d+)(?:[?\/]|$)/)?.[1] : null;
    const context = { pageUrl: initialUrl, courseId, activityId, host: current.host, title: document.title || "当前课程" };
    if (request.pageUrl && request.pageUrl !== initialUrl) throw new Error("页面已切换，请重新识别当前课件。");
    const assertCurrent = () => {
      if (location.href !== initialUrl) throw new Error("页面已切换，请重新识别当前课件。");
    };
    const getJson = async (path) => {
      assertCurrent();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch(new URL(path, current.origin).href, {
          method: "GET", credentials: "same-origin", cache: "no-store",
          headers: { Accept: "application/json" }, signal: controller.signal
        });
        assertCurrent();
        const final = new URL(response.url || new URL(path, current.origin).href);
        if (final.origin !== current.origin || /(?:authserver|\/login|\/auth\/)/i.test(final.pathname) || response.status === 401) {
          throw new Error("登录已失效，请在课程网站重新登录后重试。");
        }
        if (response.status === 403) throw new Error("平台拒绝访问此资源，请联系老师确认权限。");
        if (response.status === 404) throw new Error("资源或接口不存在，平台版本可能不兼容。");
        if (!response.ok) throw new Error(`平台请求失败（HTTP ${response.status}），请稍后重试。`);
        if (!(response.headers.get("content-type") || "").toLowerCase().includes("json")) {
          throw new Error("平台返回了网页而非附件数据，请确认已登录并刷新课件页。");
        }
        const data = await response.json();
        assertCurrent();
        return data;
      } catch (error) {
        if (error.name === "AbortError") throw new Error("请求超时，请检查校园网或 VPN 后重试。");
        if (error instanceof TypeError) throw new Error("无法连接课程平台，请检查网络后重试。");
        throw error;
      } finally { clearTimeout(timer); }
    };
    const canRecord = a => a.type === "lesson" && a.data?.allow_download === true && a.data.download_setting === "ALLOWALL";
    const active = a => String(a.course_id) === courseId && a.published === true && a.is_closed !== true && a.is_started === true;
    const canUpload = (a, u) => u.allow_download === true && a.data?.allow_download !== false;
    const isDocument = type => type === "document" || type === "slide";
    // A document preview is a separate representation. Only use the URL returned
    // by the platform for the current attachment, never the original-file route.
    const resolveDocument = async (resource, previewOnly) => {
      const result = await getJson(`/api/uploads/reference/document/${resource.id}/url`);
      if (result.status && result.status !== "ready") throw new Error("课件尚未转换完成，请稍后重试。");
      if (typeof result.url !== "string" || !result.url.trim()) throw new Error("平台暂未提供可用的课件预览。");
      const fileUrl = new URL(result.url, current.origin);
      if (fileUrl.protocol !== "https:" || fileUrl.username || fileUrl.password) throw new Error("平台返回了不支持的文件地址。");
      if (/(?:\/login|authserver|\/auth\/)/i.test(fileUrl.pathname)) throw new Error("平台返回了登录页面，请重新登录课程网站。");
      // Native PDFs can be served from opaque object URLs. The browser checks
      // the response type before saving, including after redirects.
      if (previewOnly) {
        let path = fileUrl.pathname;
        try { path = decodeURIComponent(path); } catch { /* Keep the server's URL intact. */ }
        if (/\.(?:pptx?|ppsx?|docx?|xlsx?|zip|rar|7z|mp4|webm|m3u8|mpd|html?|json|xml|exe|msi|js|bat|cmd|ps1)\/?$/i.test(path)) {
          throw new Error("平台返回的文件不是 PDF 预览。");
        }
      }
      assertCurrent();
      return { ok: true, ...context, resource, url: fileUrl.href, previewOnly };
    };
    const catalogPage = async (recordings, page) => {
      const conditions = { category: recordings ? "lesson" : null, itemsSortBy: { predicate: "chapter", reverse: false } };
      if (!recordings) conditions.ignore_activity_types = ["lesson"];
      const query = new URLSearchParams({ conditions: JSON.stringify(conditions), page: String(page), page_size: "20" });
      return getJson(`/api/course/${courseId}/coursewares?${query}`);
    };
    if (request.action === "catalog") {
      const recordings = request.kind === "lesson";
      const chapters = await getJson(`/api/courses/${courseId}/modules`);
      const labels = new Map((chapters.modules || []).filter(m => !m.is_hidden).map(m => [String(m.id), m.name]));
      const hidden = new Set((chapters.modules || []).filter(m => m.is_hidden).map(m => String(m.id)));
      const rows = new Map();
      let pages = 1;
      for (let page = 1; page <= pages; page++) {
        const result = await catalogPage(recordings, page);
        if (!Array.isArray(result.activities) || Number(result.page) !== page || !Number.isSafeInteger(result.pages) || result.pages < 0 ||
            (page > 1 && pages !== result.pages) || (result.pages > page && !result.activities.length)) {
          throw new Error("课程目录分页发生变化或格式不兼容，请重新读取。");
        }
        pages = result.pages;
        for (const a of result.activities) {
          if (!active(a) || hidden.has(String(a.module_id)) || !/^\d+$/.test(String(a.id))) continue;
          const base = { activityId: String(a.id), chapter: labels.get(String(a.module_id)) || "课程资源", title: a.title };
          if (recordings && a.type === "lesson") {
            const classId = a.class_id ?? a.data?.class_id ?? a.teaching_class_id ?? a.data?.teaching_class_id;
            const classes = a.class_ids ?? a.data?.class_ids ?? (classId != null ? [classId] : []);
            rows.set(`lesson:${a.id}`, { ...base, key: `lesson:${a.id}`, catalogPage: page, name: a.title, kind: "lesson", supported: canRecord(a),
              courseId, start: a.data?.lesson_start ?? null, end: a.data?.lesson_end ?? null,
              classes: Array.isArray(classes) ? classes.map(String) : [] });
          } else if (!recordings && ["material", "online_video"].includes(a.type)) {
            for (const u of a.uploads || []) {
              if (!u || u.deleted || u.upload?.deleted || !/^\d+$/.test(String(u.reference_id))) continue;
              const video = u.type === "video";
              if (!video && !/\.(pptx?|pdf)$/i.test(u.name)) continue;
              const key = `${a.id}:${u.reference_id}`;
              const supported = canUpload(a, u);
              const previewOnly = !supported && a.type === "material" && isDocument(u.type || "document");
              rows.set(key, { ...base, key, referenceId: String(u.reference_id), name: u.name, kind: video ? "video" : "slides", supported, previewOnly });
            }
          }
        }
      }
      return { ok: true, ...context, rows: [...rows.values()] };
    }
    if (request.action === "batchResolve" || request.action === "playback") {
      if (!/^\d+$/.test(request.activityId)) throw new Error("无效的活动编号。");
      const a = await getJson(`/api/activities/${request.activityId}`);
      if (String(a.id) !== request.activityId || String(a.course_id) !== courseId) throw new Error("课节或课程已变更，请刷新目录。");
      if (request.kind === "lesson") {
        if (!canRecord(a)) throw new Error("此节录播未开放下载。");
        if (a.published !== true || a.is_closed === true || a.is_started === false) throw new Error("此节录播尚未开放或已关闭。");
        // Some lesson details omit scheduling flags. Check the same student catalog page again at download time.
        if (typeof a.is_started !== "boolean" || typeof a.is_closed !== "boolean") {
          const page = request.catalogPage;
          if (!Number.isSafeInteger(page) || page < 1) throw new Error("请刷新录播目录后重新选择课节。");
          const result = await catalogPage(true, page);
          const listed = Array.isArray(result.activities) && result.activities.find(row => String(row.id) === request.activityId);
          if (Number(result.page) !== page || !listed) throw new Error("课节已移出原目录页，请刷新后重试。");
          if (!active(listed) || listed.is_closed !== false || !canRecord(listed)) throw new Error("课程目录显示此节未开放下载或已关闭。");
        }
        const videos = a.video_suite?.videos || [];
        if (request.action === "playback") {
          const tracks = [];
          for (const camera of ["ENCODER", "INSTRUCTOR"]) {
            const video = videos.find(v => v.camera_type === camera && v.file_url);
            if (!video) continue;
            let url;
            try { url = new URL(video.file_url); } catch { continue; }
            if (url.protocol === "https:" && !url.username && !url.password && !/\.(m3u8|mpd)$/i.test(url.pathname)) {
              tracks.push({ camera, url: url.href, silent: video.mute === true });
            }
          }
          if (!tracks.length) throw new Error("没有适用于复习播放器的机位，请打开课程原页。");
          return { ok: true, tracks };
        }
        const camera = request.camera || "auto";
        const v = camera === "auto" ? videos.find(v => v.camera_type === "ENCODER") || videos.find(v => v.camera_type === "INSTRUCTOR") || videos[0]
          : videos.find(v => v.camera_type === camera);
        if (!v?.file_url) throw new Error("此节没有所选机位的文件。");
        const url = new URL(v.file_url);
        if (url.protocol !== "https:" || url.username || url.password || /\.(m3u8|mpd)$/i.test(url.pathname)) throw new Error("平台未提供可保存的视频文件。");
        const label = { ENCODER: "课件画面", INSTRUCTOR: "教师画面", STUDENTS: "学生画面" }[v.camera_type] || "录播";
        return { ok: true, ...context, resource: { id: `lesson:${a.id}`, name: `${a.title} - ${label}.mp4` }, url: url.href, video: true };
      }
      if (!active(a)) throw new Error("活动已变更或当前不可下载。");
      const u = a.uploads?.find(u => !u.deleted && !u.upload?.deleted && String(u.reference_id) === request.referenceId);
      if (!["material", "online_video"].includes(a.type) || !u || !/^\d+$/.test(request.referenceId)) throw new Error("附件已移除或未开放下载。");
      if (request.previewOnly && request.kind === "slides" && a.type === "material" && isDocument(u.type || "document") && /\.(pptx?|pdf)$/i.test(u.name)) {
        return await resolveDocument({ id: request.referenceId, name: u.name }, true);
      }
      if (request.previewOnly || !canUpload(a, u)) throw new Error("附件已变更，请刷新目录后重试。");
      if (u.type !== "video" && !/\.(pptx?|pdf)$/i.test(u.name)) throw new Error("附件类型已更改。");
      return { ok: true, ...context, resource: { id: request.referenceId, name: u.name }, url: new URL(`/api/uploads/reference/${u.reference_id}/blob`, current.origin).href, video: u.type === "video" };
    }
    if (!activityId) {
      if (request.action === "scan") return { ok: true, ...context, resources: [] };
      throw new Error("请进入课件详情页。");
    }
    const activity = await getJson(`/api/activities/${activityId}`);
    if ((activity.course_id != null && String(activity.course_id) !== courseId) ||
        (activity.id != null && String(activity.id) !== activityId) || activity.published === false ||
        activity.is_started === false || activity.is_closed === true) throw new Error("此课件尚未开放、已关闭或已变更。");
    // Use the same activity response as the course page. Older deployments may expose references separately.
    const data = Array.isArray(activity.uploads) ? { references: activity.uploads, uploads: true }
      : await getJson(`/api/activities/${activityId}/upload_references`);
    if (!Array.isArray(data.references)) throw new Error("未识别到畅课附件数据，当前页面或平台版本可能不兼容。");
    const normalLinks = new Set(Array.from(document.querySelectorAll("a[href]"))
      .filter((anchor) => anchor.getClientRects().length > 0)
      .map((anchor) => anchor.href));
    const seen = new Set();
    const resources = [];
    for (const reference of data.references) {
      if (!reference || typeof reference !== "object" || reference.deleted || reference.upload?.deleted) continue;
      // In this API, reference.id is the reference ID, not the original upload ID.
      const id = String(reference.reference_id ?? (data.uploads ? "" : reference.id) ?? "");
      if (!/^\d+$/.test(id) || seen.has(id)) continue;
      seen.add(id);
      const name = String(reference.name || reference.upload?.name || `附件 ${resources.length + 1}`).slice(0, 240);
      const type = String(reference.type || reference.upload?.type || "document");
      const normalUrl = new URL(`/api/uploads/reference/${id}/blob`, current.origin).href;
      const allowed = canUpload(activity, reference);
      const directUrl = allowed && normalLinks.has(normalUrl) ? normalUrl : null;
      const size = Number(reference.size ?? reference.upload?.size);
      resources.push({ id, name, type, ...(size > 0 && Number.isFinite(size) ? {size} : {}),
        supported: isDocument(type) && allowed, previewOnly: isDocument(type) && !allowed, directUrl });
    }
    // Course identity was captured before the first request.
    if (request.action === "scan") return { ok: true, ...context, resources };
    if (request.action !== "resolve") throw new Error("不支持的操作。");
    const resource = resources.find((entry) => entry.id === String(request.referenceId));
    if (!resource) throw new Error("附件已发生变化，请重新识别课件。");
    if (request.previewOnly && isDocument(resource.type)) return await resolveDocument(resource, true);
    if (!resource.supported) throw new Error("原件未开放下载或类型暂不支持，请重新识别课件。");
    if (resource.directUrl) return { ok: true, ...context, resource, url: resource.directUrl };
    return await resolveDocument(resource, false);
  } catch (error) {
    return { ok: false, error: error.message || "读取课件失败，请刷新后重试。" };
  }
}
