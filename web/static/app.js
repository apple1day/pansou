(() => {
  "use strict";

  const TYPE_NAMES = {
    quark: "夸克", baidu: "百度网盘", aliyun: "阿里云盘", xunlei: "迅雷",
    uc: "UC 网盘", "115": "115 网盘", "123": "123 云盘", pikpak: "PikPak",
    tianyi: "天翼云盘", mobile: "移动云盘", guangya: "光鸭云盘",
    magnet: "磁力链接", ed2k: "电驴", others: "其他", unknown: "未分类"
  };
  const KIND_NAMES = { share: "网盘链接", magnet: "磁力链接", import: "磁力导入", entry: "应用入口", other: "其他链接" };
  const PAGE_SIZE = 40;
  const SESSION_KEY = "pansou.web.session";
  const $ = (id) => document.getElementById(id);
  const state = {
    items: [], type: "all", limit: PAGE_SIZE, busy: false, requestID: 0,
    controller: null, lastSearch: null, failedSearch: null, pendingSearch: null,
    authEnabled: false, session: null, toastTimer: null
  };

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function icon(name) {
    const paths = {
      copy: "M8 8h11v11H8z M15 8V4H4v11h4",
      arrow: "M7 17 17 7 M7 7h10v10",
      key: "M14 8a4 4 0 1 0-4 4l2 2h3v3h3v-3l-5-5",
      search: "M21 21l-5-5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0"
    };
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.7");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", paths[name] || paths.arrow);
    svg.append(path);
    return svg;
  }

  function toast(message) {
    clearTimeout(state.toastTimer);
    $("toast").textContent = message;
    $("toast").hidden = false;
    state.toastTimer = setTimeout(() => { $("toast").hidden = true; }, 3200);
  }

  // Some sources return HTML-escaped separators inside JSON strings. Decode only
  // separators here; never render source text as HTML or execute arbitrary URLs.
  function cleanURL(value) {
    let clean = String(value || "").trim();
    for (let i = 0; i < 8; i++) {
      const decoded = clean.replace(/&(?:amp|#0*38|#x0*26);/gi, "&");
      if (decoded === clean) break;
      clean = decoded;
    }
    return clean;
  }

  function magnetInfo(value) {
    const clean = cleanURL(value);
    if (!/^magnet:/i.test(clean)) return null;
    if (!/^magnet:\?/i.test(clean) || /%(?![a-f0-9]{2})/i.test(clean)) return { valid: false, v1: false, v2: false, trackers: 0 };
    try {
      const parsed = new URL(clean);
      const topics = parsed.searchParams.getAll("xt");
      const v1 = topics.some((xt) => /^urn:btih:(?:[a-f0-9]{40}|[a-z2-7]{32})$/i.test(xt));
      const v2 = topics.some((xt) => /^urn:btmh:1220[a-f0-9]{64}$/i.test(xt));
      return { valid: v1 || v2, v1, v2, trackers: parsed.searchParams.getAll("tr").filter(Boolean).length };
    } catch (_) { return { valid: false, v1: false, v2: false, trackers: 0 }; }
  }

  function pikpakMagnet(parsed) {
    const parts = parsed.search.slice(1).split("&");
    const keyOf = (part) => {
      try { return decodeURIComponent(part.split("=", 1)[0].replace(/\+/g, " ")); }
      catch (_) { return ""; }
    };
    const index = parts.findIndex((part) => keyOf(part) === "__add_url");
    if (index < 0) return "";
    const value = parts[index].slice(parts[index].indexOf("=") + 1);
    if (!/^magnet:\?/i.test(value)) {
      // A correctly encoded nested URI needs exactly one outer decode. Its
      // parameters are self-contained; do not append unrelated outer fields.
      const candidate = parsed.searchParams.get("__add_url") || "";
      return /^magnet:/i.test(candidate) ? cleanURL(candidate) : "";
    }
    // Legacy toapp links contain a literal, unescaped magnet. Recover only
    // recognized magnet fields after __add_url, retaining their original
    // encoding, order and repetitions. Tracking fields belong to the wrapper.
    const magnetKeys = new Set(["xt", "dn", "tr", "x.pe", "ws", "as", "xs", "kt", "xl", "so", "mt"]);
    const recovered = [value];
    for (const part of parts.slice(index + 1)) {
      const key = keyOf(part);
      if (key === "__add_url") break;
      if (magnetKeys.has(key)) recovered.push(part);
    }
    return recovered.join("&");
  }

  function safeURL(value) {
    const clean = cleanURL(value);
    try {
      const parsed = new URL(clean);
      if (["http:", "https:"].includes(parsed.protocol) && parsed.hostname) return parsed.href;
      if (parsed.protocol === "magnet:" && magnetInfo(clean)?.valid) return clean;
      if (parsed.protocol === "ed2k:" && /^ed2k:\/\/\|file\|/i.test(clean)) return clean;
    } catch (_) { /* Unsupported source URLs remain readable, but not clickable. */ }
    return "";
  }

  function linkInfo(url, type) {
    const directMagnet = magnetInfo(url);
    if (directMagnet) return { kind: "magnet", href: directMagnet.valid ? cleanURL(url) : "", magnet: "", magnetInfo: directMagnet };
    const valid = safeURL(url);
    if (!valid) return { kind: "other", href: "", magnet: "" };
    const parsed = new URL(valid);
    if (parsed.protocol === "magnet:") return { kind: "magnet", href: valid, magnet: "" };
    if (parsed.protocol === "ed2k:") return { kind: "other", href: valid, magnet: "" };
    const pikpak = /(^|\.)mypikpak\.(com|net)$/i.test(parsed.hostname);
    if (pikpak && /^\/toapp\/?$/i.test(parsed.pathname)) {
      const candidate = pikpakMagnet(parsed);
      const info = magnetInfo(candidate);
      const magnet = info?.valid ? safeURL(candidate) : "";
      return { kind: candidate ? "import" : "entry", href: info && !info.valid ? "" : valid, magnet, magnetInfo: info };
    }
    if (pikpak) return { kind: /^\/s\/[^/]+/i.test(parsed.pathname) ? "share" : "entry", href: valid, magnet: "" };
    const cloudTypes = ["quark", "baidu", "aliyun", "xunlei", "uc", "115", "123", "tianyi", "mobile", "guangya"];
    return { kind: cloudTypes.includes(type) ? "share" : "other", href: valid, magnet: "" };
  }

  function readItems(groups) {
    if (!groups || typeof groups !== "object" || Array.isArray(groups)) return [];
    const items = [];
    const seen = new Set();
    for (const [type, links] of Object.entries(groups)) {
      if (!Array.isArray(links)) continue;
      for (const item of links) {
        if (!item || typeof item.url !== "string" || !item.url.trim()) continue;
        const url = cleanURL(item.url);
        const key = type + "\n" + url;
        if (seen.has(key)) continue;
        seen.add(key);
        const rawTitle = typeof item.note === "string" ? item.note.trim() : "";
        const title = rawTitle.replace(/^资源名称\s*[:：]\s*/, "") || "未命名资源";
        const source = typeof item.source === "string" ? item.source : "";
        const datetime = typeof item.datetime === "string" ? item.datetime : "";
        const stamp = Date.parse(datetime);
        items.push({
          type, url, title, source, datetime,
          timestamp: Number.isFinite(stamp) && stamp > 0 ? stamp : 0,
          password: typeof item.password === "string" ? item.password : "",
          ...linkInfo(url, type)
        });
      }
    }
    return items;
  }

  function sourceName(source) {
    if (source.startsWith("tg:")) return "TG · " + source.slice(3);
    if (source.startsWith("plugin:")) return "插件 · " + source.slice(7);
    return source || "来源未标注";
  }

  function dateLabel(item) {
    if (!item.timestamp) return "";
    return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" }).format(item.timestamp);
  }

  function canExport() {
    return !state.busy && !$("results-section").hidden && Boolean(state.lastSearch) && state.items.length > 0;
  }

  function renderExport() {
    $("export-button").disabled = !canExport();
    $("export-label").textContent = "导出全部链接" + (state.items.length ? "（" + state.items.length.toLocaleString("zh-CN") + "）" : "");
  }

  function exportResults() {
    if (!canExport()) return;
    const now = new Date();
    const sourceNames = { all: "全部来源", tg: "Telegram 频道", plugin: "搜索插件" };
    const lines = [
      "PanSou 搜索结果",
      "关键词：" + state.lastSearch.keyword,
      "搜索范围：" + (sourceNames[state.lastSearch.source] || state.lastSearch.source),
      "导出时间：" + now.toLocaleString("zh-CN", { hour12: false }),
      "结果数量：" + state.items.length + " 条",
      "导出范围：本次搜索已获取的全部结果",
      ""
    ];
    // Export the full result snapshot, independently of filters and pagination.
    state.items.forEach((item, index) => {
      lines.push("[" + (index + 1) + "] " + item.title,
        "网盘类型：" + (TYPE_NAMES[item.type] || item.type),
        "链接性质：" + (KIND_NAMES[item.kind] || "其他链接"),
        "链接：", item.url);
      if (item.password) lines.push("提取码：" + item.password);
      if (item.magnet && item.magnet !== item.url) lines.push("磁力链接：", item.magnet);
      if (item.source) lines.push("来源：" + sourceName(item.source));
      if (item.datetime) lines.push("来源时间：" + item.datetime);
      lines.push("");
    });
    const keyword = Array.from(state.lastSearch.keyword.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, "_").trim()).slice(0, 60).join("") || "搜索结果";
    const pad = (value) => String(value).padStart(2, "0");
    const stamp = now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + "_" + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds());
    let objectURL;
    let download;
    try {
      const blob = new Blob(["\uFEFF", lines.join("\r\n")], { type: "text/plain;charset=utf-8" });
      objectURL = URL.createObjectURL(blob);
      download = element("a", "");
      download.href = objectURL;
      download.download = "PanSou_" + keyword + "_" + stamp + ".txt";
      download.hidden = true;
      document.body.append(download);
      download.click();
      toast("已发起导出，共 " + state.items.length + " 条结果");
    } catch (_) {
      toast("导出未能启动，请重试或检查浏览器下载设置");
    } finally {
      if (download) download.remove();
      // Leave time for the browser to consume the Blob before releasing it.
      if (objectURL) setTimeout(() => URL.revokeObjectURL(objectURL), 30000);
    }
  }

  async function copy(text, button) {
    let copied = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch (_) { /* Fall back for browsers that deny Clipboard API access. */ }
    if (!copied) {
      const active = document.activeElement;
      const textarea = element("textarea", "clipboard-fallback");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.append(textarea);
      textarea.select();
      try { copied = document.execCommand("copy"); } catch (_) { copied = false; }
      textarea.remove();
      if (active instanceof HTMLElement) active.focus({ preventScroll: true });
    }
    toast(copied ? "已复制到剪贴板" : "复制未成功，请展开链接后手动复制");
    if (copied && button) {
      button.dataset.copied = "true";
      setTimeout(() => { delete button.dataset.copied; }, 1600);
    }
  }

  function actionButton(label, text, className = "copy-button") {
    const button = element("button", className);
    button.type = "button";
    button.append(icon("copy"), element("span", "", label));
    button.addEventListener("click", () => copy(text, button));
    return button;
  }

  function resultCard(item, index) {
    const card = element("article", "result-card");
    card.dataset.kind = item.kind;
    const heading = element("div", "result-heading");
    const badges = element("div", "result-badges");
    const type = element("span", "badge type-badge", TYPE_NAMES[item.type] || item.type);
    type.dataset.type = item.type;
    const kind = element("span", "badge kind-badge", KIND_NAMES[item.kind]);
    kind.dataset.kind = item.kind;
    badges.append(type, kind);
    heading.append(badges, element("span", "result-number", String(index + 1).padStart(2, "0")));
    const title = element("h3", "result-title", item.title);
    const meta = element("div", "result-meta");
    meta.append(element("span", "source-label", sourceName(item.source)));
    if (item.timestamp) {
      const date = element("time", "", dateLabel(item));
      date.dateTime = new Date(item.timestamp).toISOString();
      date.title = "来源标注的时间";
      meta.append(date);
    }
    if (item.password) {
      const password = actionButton("提取码 " + item.password, item.password, "password-chip");
      password.title = "复制提取码";
      meta.append(password);
    }
    const details = element("details", "result-details");
    details.append(element("summary", "", "查看完整链接"), element("code", "result-url", item.url));
    const actions = element("div", "result-actions");
    const copyText = item.url + (item.password ? "\n提取码：" + item.password : "");
    const copyButton = actionButton("复制链接", copyText);
    if (item.password) copyButton.title = "复制链接和提取码";
    actions.append(copyButton);
    if (item.magnet) actions.append(actionButton("复制磁力", item.magnet));
    if (item.href) {
      const open = element("a", "open-button");
      open.href = item.href;
      open.target = "_blank";
      open.rel = "noopener noreferrer";
      const label = item.kind === "import" || item.kind === "entry" ? "打开入口" : item.kind === "magnet" ? "打开磁力" : "打开链接";
      open.append(element("span", "", label), icon("arrow"));
      open.setAttribute("aria-label", label + "：" + item.title);
      actions.append(open);
    } else {
      actions.append(element("span", "unsupported-link", "此地址仅支持复制查看"));
    }
    card.append(heading, title, meta);
    if (item.kind === "import" || item.kind === "entry") {
      card.append(element("p", "result-hint", item.kind === "import" ? "通过 PikPak 导入磁力，非文件分享页。" : "PikPak 应用入口，未识别到文件分享标识。"));
    }
    if (item.magnetInfo) {
      const info = item.magnetInfo;
      const status = info.valid
        ? "磁力格式已识别 · 资源可用性未检测" + (info.trackers ? " · 来源附带 " + info.trackers + " 个 Tracker 参数" : " · 可通过 DHT 寻找来源") + (!info.v1 && info.v2 ? " · 需下载器支持 BT v2" : "")
        : "磁力标识缺失或格式异常，建议更换结果。";
      card.append(element("p", "result-hint", status));
    }
    card.append(details, actions);
    return card;
  }

  function renderTypes() {
    const counts = new Map();
    for (const item of state.items) counts.set(item.type, (counts.get(item.type) || 0) + 1);
    const types = [["all", state.items.length], ...Array.from(counts).sort((a, b) => b[1] - a[1])];
    const fragment = document.createDocumentFragment();
    for (const [type, count] of types) {
      const button = element("button", "filter-chip");
      button.type = "button";
      button.dataset.type = type;
      button.setAttribute("aria-pressed", String(state.type === type));
      button.append(element("span", "filter-name", type === "all" ? "全部结果" : TYPE_NAMES[type] || type), element("span", "filter-count", count.toLocaleString("zh-CN")));
      button.addEventListener("click", () => {
        state.type = type;
        state.limit = PAGE_SIZE;
        for (const sibling of $("type-filters").querySelectorAll("button")) sibling.setAttribute("aria-pressed", String(sibling.dataset.type === type));
        renderResults();
      });
      fragment.append(button);
    }
    $("type-filters").replaceChildren(fragment);
  }

  function filteredItems() {
    const text = $("result-filter").value.trim().toLocaleLowerCase();
    const kind = $("result-kind").value;
    const filtered = state.items.filter((item) =>
      (state.type === "all" || item.type === state.type) &&
      (kind === "all" || item.kind === kind) &&
      (!text || (item.title + " " + item.source + " " + item.url).toLocaleLowerCase().includes(text))
    );
    if ($("result-sort").value === "newest") filtered.sort((a, b) => b.timestamp - a.timestamp);
    if ($("result-sort").value === "title") filtered.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
    return filtered;
  }

  function renderResults() {
    const items = filteredItems();
    const shown = items.slice(0, state.limit);
    const fragment = document.createDocumentFragment();
    shown.forEach((item, index) => fragment.append(resultCard(item, index)));
    $("results-list").replaceChildren(fragment);
    $("result-count").textContent = items.length.toLocaleString("zh-CN");
    $("result-query").textContent = state.lastSearch ? "“" + state.lastSearch.keyword + "”" : "";
    $("no-results").hidden = items.length > 0;
    const noResultsTitle = $("no-results").querySelector("h3");
    const noResultsText = $("no-results").querySelector("p");
    if (noResultsTitle) noResultsTitle.textContent = state.items.length ? "没有符合筛选条件的结果" : "暂时没有找到相关结果";
    if (noResultsText) noResultsText.textContent = state.items.length ? "试试其他网盘类型，或清空结果内的关键词筛选。" : "可以缩短关键词、切换搜索来源，或稍后点击“刷新结果”查看后台补齐的内容。";
    $("load-more").hidden = shown.length >= items.length;
    $("load-more").textContent = "再显示 " + Math.min(PAGE_SIZE, items.length - shown.length) + " 条 · 剩余 " + Math.max(0, items.length - shown.length);
    $("result-status").textContent = "已获取 " + state.items.length + " 条，当前显示 " + shown.length + " / " + items.length + " 条。来源可能继续补齐，可稍后刷新结果。";
    renderExport();
  }

  function clearSession() {
    state.session = null;
    try { sessionStorage.removeItem(SESSION_KEY); } catch (_) { /* Storage may be unavailable. */ }
    renderAuth();
  }

  function getToken() {
    if (!state.session) return "";
    if (!Number.isFinite(state.session.expires_at) || state.session.expires_at <= Date.now() / 1000) {
      clearSession();
      return "";
    }
    return typeof state.session.token === "string" ? state.session.token : "";
  }

  function renderAuth() {
    $("connection-button").hidden = !state.authEnabled || Boolean(state.session);
    $("logout-button").hidden = !state.session;
    $("logout-button").title = state.session ? "退出 " + state.session.username : "退出登录";
  }

  function openAuth(message = "") {
    $("auth-error").textContent = message;
    $("auth-error").hidden = !message;
    $("auth-password").value = "";
    if (!$("auth-dialog").open) $("auth-dialog").showModal();
    $("auth-username").focus();
  }

  async function requestJSON(path, options = {}, timeout = 15000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(path, { ...options, signal: controller.signal, credentials: "same-origin" });
      let data;
      try { data = await response.json(); } catch (_) { throw new Error("服务返回了无法识别的响应，请检查服务状态。"); }
      if (!response.ok) throw new Error(data.error || data.message || "请求失败（" + response.status + "）");
      return data;
    } catch (error) {
      if (error.name === "AbortError") throw new Error("连接超时，请稍后重试。");
      throw error;
    } finally { clearTimeout(timer); }
  }

  async function checkHealth() {
    try {
      const health = await requestJSON("/api/health");
      state.authEnabled = Boolean(health.auth_enabled);
      $("service-status").textContent = health.status === "ok" ? "服务已连接" : "服务状态待确认";
      $("service-status").dataset.status = health.status === "ok" ? "ok" : "error";
      const parts = [];
      if (Number.isFinite(health.channels_count)) parts.push(health.channels_count + " 个频道");
      if (Number.isFinite(health.plugin_count)) parts.push(health.plugin_count + " 个插件");
      if (health.tg?.reachable === false) parts.push("Telegram 暂不可达");
      $("service-summary").textContent = parts.join(" · ");
      if (!state.authEnabled) clearSession();
      renderAuth();
    } catch (_) {
      $("service-status").textContent = "服务连接失败";
      $("service-status").dataset.status = "error";
      $("service-summary").textContent = "请确认 PanSou 正在运行";
    }
  }

  function setBusy(busy) {
    state.busy = busy;
    $("search-button").disabled = busy;
    $("refresh-button").disabled = busy || !state.lastSearch;
    $("search-form").setAttribute("aria-busy", String(busy));
    $("loading-state").hidden = !busy;
    renderExport();
  }

  async function search(spec) {
    const keyword = spec.keyword.trim();
    if (!keyword) { $("search-input").focus(); return; }
    const request = { keyword, source: spec.source || "all", refresh: Boolean(spec.refresh) };
    const token = getToken();
    if (state.authEnabled && !token) {
      state.pendingSearch = request;
      openAuth("此服务需要登录后才能搜索。");
      return;
    }
    if (state.controller) state.controller.abort();
    const requestID = ++state.requestID;
    const controller = new AbortController();
    state.controller = controller;
    state.failedSearch = request;
    const started = performance.now();
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 60000);
    $("search-input").value = keyword;
    $("error-state").hidden = true;
    $("empty-state").hidden = true;
    $("results-section").hidden = true;
    setBusy(true);
    try {
      const response = await fetch("/api/search", {
        method: "POST", credentials: "same-origin", signal: controller.signal,
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
        body: JSON.stringify({ kw: keyword, res: "merge", src: request.source, refresh: request.refresh })
      });
      if (requestID !== state.requestID) return;
      if (response.status === 401) {
        state.authEnabled = true;
        clearSession();
        state.pendingSearch = request;
        openAuth("请登录，或重新登录后继续搜索。");
        throw new Error("此服务需要有效的登录凭据，请登录后重试。");
      }
      let body;
      try { body = await response.json(); } catch (_) { throw new Error("服务没有返回有效的搜索数据，请稍后重试。"); }
      if (requestID !== state.requestID) return;
      if (!response.ok || (body.code !== undefined && body.code !== 0)) throw new Error(body.message || body.error || "搜索失败（" + response.status + "）");
      if (!body.data || typeof body.data !== "object") throw new Error("搜索响应缺少结果数据。");
      const sameSearch = state.lastSearch?.keyword === keyword && state.lastSearch?.source === request.source;
      state.items = readItems(body.data.merged_by_type);
      state.lastSearch = request;
      state.failedSearch = null;
      state.limit = PAGE_SIZE;
      if (!sameSearch) {
        state.type = "all";
        $("result-filter").value = "";
        $("result-kind").value = "all";
      } else if (state.type !== "all" && !state.items.some((item) => item.type === state.type)) {
        state.type = "all";
      }
      renderTypes();
      renderResults();
      $("results-section").hidden = false;
      document.body.classList.add("has-results");
      $("result-status").textContent += " 本次耗时 " + ((performance.now() - started) / 1000).toFixed(1) + " 秒。";
      document.title = keyword + " · PanSou";
      const pageURL = new URL(window.location.href);
      pageURL.searchParams.set("q", keyword);
      history.replaceState(null, "", pageURL);
      checkHealth();
    } catch (error) {
      if (requestID !== state.requestID) return;
      if (error.name === "AbortError" && !timedOut) return;
      $("error-message").textContent = timedOut ? "搜索等待超过 60 秒。可以稍后重试，或选择较少的搜索来源。" : error instanceof TypeError ? "无法连接搜索服务，请确认服务仍在运行后重试。" : error.message;
      $("error-state").hidden = false;
    } finally {
      clearTimeout(timeout);
      if (requestID === state.requestID) {
        state.controller = null;
        setBusy(false);
      }
    }
  }

  // Pure URL helpers are also exercised by Node's built-in test runner. The
  // browser still loads this file directly, without a bundler or dependencies.
  if (typeof module === "object" && module.exports) {
    module.exports = { safeURL, linkInfo };
    return;
  }

  $("search-form").addEventListener("submit", (event) => {
    event.preventDefault();
    search({ keyword: $("search-input").value, source: $("search-source").value, refresh: false });
  });
  $("refresh-button").addEventListener("click", () => {
    // Re-read the shared cache so completed background sources can be included.
    // Starting another forced refresh on every click would discard that benefit.
    if (state.lastSearch) search({ ...state.lastSearch, refresh: false });
  });
  $("retry-button").addEventListener("click", () => {
    if (state.failedSearch) search(state.failedSearch);
  });
  document.querySelectorAll("[data-query]").forEach((button) => button.addEventListener("click", () => {
    search({ keyword: button.dataset.query, source: $("search-source").value, refresh: false });
  }));
  $("result-filter").addEventListener("input", () => { state.limit = PAGE_SIZE; renderResults(); });
  for (const id of ["result-sort", "result-kind"]) $(id).addEventListener("change", () => { state.limit = PAGE_SIZE; renderResults(); });
  $("load-more").addEventListener("click", () => { state.limit += PAGE_SIZE; renderResults(); });
  $("export-button").addEventListener("click", exportResults);
  $("connection-button").addEventListener("click", () => openAuth());
  $("auth-close").addEventListener("click", () => {
    state.pendingSearch = null;
    $("auth-dialog").close();
  });
  $("auth-dialog").addEventListener("cancel", () => { state.pendingSearch = null; });
  $("auth-dialog").addEventListener("close", () => { $("auth-password").value = ""; });
  $("logout-button").addEventListener("click", () => {
    clearSession();
    state.pendingSearch = null;
    toast("已退出登录");
  });
  $("auth-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    $("auth-submit").disabled = true;
    $("auth-error").textContent = "";
    $("auth-error").hidden = true;
    try {
      const session = await requestJSON("/api/auth/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: $("auth-username").value.trim(), password: $("auth-password").value })
      });
      if (typeof session.token !== "string" || !Number.isFinite(session.expires_at) || session.expires_at <= Date.now() / 1000) throw new Error("服务返回的登录凭据无效。");
      state.session = { token: session.token, expires_at: session.expires_at, username: String(session.username || "") };
      try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(state.session)); } catch (_) { /* Keep the current-page session usable. */ }
      $("auth-dialog").close();
      renderAuth();
      toast("登录成功");
      if (state.pendingSearch) {
        const pending = state.pendingSearch;
        state.pendingSearch = null;
        search(pending);
      }
    } catch (error) {
      $("auth-error").textContent = error.message || "登录失败，请重试。";
      $("auth-error").hidden = false;
    }
    finally { $("auth-submit").disabled = false; $("auth-password").value = ""; }
  });
  $("back-to-top").addEventListener("click", () => window.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
  window.addEventListener("scroll", () => { $("back-to-top").hidden = window.scrollY < 450; }, { passive: true });
  $("refresh-button").title = "重新读取搜索结果，查看后台已补齐的内容";
  try {
    const stored = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
    if (stored && typeof stored === "object" && typeof stored.token === "string") state.session = stored;
    getToken();
  } catch (_) { clearSession(); }
  const initialQuery = new URLSearchParams(location.search).get("q");
  if (initialQuery) $("search-input").value = initialQuery.slice(0, 200);
  renderAuth();
  checkHealth();
})();
