// This function is injected as a standalone function. Keep every dependency inside it.
export async function pageTask(request) {
  try {
    const initialUrl = location.href;
    const current = new URL(initialUrl);
    if (current.protocol !== "https:" || !/^\/course\/\d+\/learning-activity(?:\/full-screen)?\/?$/.test(current.pathname)) {
      throw new Error("请先打开畅课的具体课件详情页，再点击插件。");
    }
    const activityId = current.hash.match(/^#\/(\d+)(?:[?\/]|$)/)?.[1];
    if (!activityId) throw new Error("没有识别到课件编号，请进入具体课件后重试。");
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
    const activity = await getJson(`/api/activities/${activityId}`);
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
      const directUrl = reference.allow_download === true && normalLinks.has(normalUrl) ? normalUrl : null;
      resources.push({ id, name, type, supported: ["document", "slide"].includes(type), directUrl });
    }
    const context = { pageUrl: initialUrl, activityId, host: current.host, title: document.title || "当前课件" };
    if (request.action === "scan") return { ok: true, ...context, resources };
    if (request.action !== "resolve") throw new Error("不支持的操作。");
    const resource = resources.find((entry) => entry.id === String(request.referenceId));
    if (!resource) throw new Error("附件已发生变化，请重新识别课件。");
    if (!resource.supported) throw new Error("当前版本支持文档课件；此附件类型暂不支持。");
    if (resource.directUrl) return { ok: true, ...context, resource, url: resource.directUrl };
    const result = await getJson(`/api/uploads/reference/document/${resource.id}/url`);
    if (!result.url) {
      if (result.status && result.status !== "ready") throw new Error("课件尚未转换完成，请稍后重试。");
      throw new Error("平台没有返回可用文件地址，请联系老师检查课件设置。");
    }
    const fileUrl = new URL(result.url, current.origin);
    if (fileUrl.protocol !== "https:" || fileUrl.username || fileUrl.password) throw new Error("平台返回了不支持的文件地址。");
    if (/(?:\/login|authserver|\/auth\/)/i.test(fileUrl.pathname)) throw new Error("平台返回了登录页面，请重新登录课程网站。");
    assertCurrent();
    return { ok: true, ...context, resource, url: fileUrl.href };
  } catch (error) {
    return { ok: false, error: error.message || "读取课件失败，请刷新后重试。" };
  }
}
