// popup.js — 设置面板（与页面浮窗共用 chrome.storage.local 的 xrcSettings）v1.2.0
(function () {
  "use strict";
  const R = globalThis.XReplyRules;
  const $ = (id) => document.getElementById(id);
  let settings = R.mergeSettings(null);

  const OPT_FIELDS = {
    protectViews: "protectViews", engageTh: "engagementThreshold", protectRR: "protectReplyRate", protectER: "protectEngagementRate",
    lowViews: "lowViewsMax", lowRR: "lowReplyRateMax", lowER: "lowEngagementRateMax", lowEng: "lowEngagementMax",
  };
  const NUM_FIELDS = { short: "shortLimit", likes: "likeThreshold", replies: "replyThreshold", batch: "batchLimit", minDelay: "minDelaySec", maxDelay: "maxDelaySec" };
  const CHK_FIELDS = {
    textOn: "textRulesEnabled", engage: "protectHighEngagement", repliesOnly: "repliesOnly",
    lowViewsOn: "lowViewsEnabled", lowRROn: "lowReplyRateEnabled", lowEROn: "lowEngagementRateEnabled", lowEngOn: "lowEngagementEnabled",
  };
  const SEL_FIELDS = { lowLogic: "lowDataLogic", typePhoto: "typePhoto", typeGif: "typeGif", typeVideo: "typeVideo", typeQuote: "typeQuote" };

  function fill(s) {
    $("handle").value = s.targetHandle ? "@" + s.targetHandle : "";
    $("dateFrom").value = s.dateFrom || "";
    $("dateTo").value = s.dateTo || "";
    for (const [id, key] of Object.entries(OPT_FIELDS)) $(id).value = s[key] === null || s[key] === undefined ? "" : s[key];
    for (const [id, key] of Object.entries(NUM_FIELDS)) $(id).value = s[key];
    for (const [id, key] of Object.entries(CHK_FIELDS)) $(id).checked = !!s[key];
    for (const [id, key] of Object.entries(SEL_FIELDS)) $(id).value = s[key];
  }

  function collect() {
    const next = Object.assign({}, settings, {
      targetHandle: $("handle").value.replace(/^@/, "").trim(),
      dateFrom: $("dateFrom").value,
      dateTo: $("dateTo").value,
      panelCollapsed: false,
      enabled: true,
    });
    for (const [id, key] of Object.entries(OPT_FIELDS)) next[key] = $(id).value === "" ? null : $(id).value;
    for (const [id, key] of Object.entries(NUM_FIELDS)) next[key] = $(id).value;
    for (const [id, key] of Object.entries(CHK_FIELDS)) next[key] = $(id).checked;
    for (const [id, key] of Object.entries(SEL_FIELDS)) next[key] = $(id).value;
    // 新版类型设置优先于旧版 protectMedia
    delete next.protectMedia;
    return R.mergeSettings(next);
  }

  let statusTimer = null;
  function status(msg, isWarn) {
    const el = $("status");
    el.textContent = msg;
    el.classList.toggle("warn", !!isWarn);
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => { el.textContent = ""; el.classList.remove("warn"); }, 3500);
  }

  function isXUrl(url) {
    return /^https:\/\/(x\.com|twitter\.com)\//i.test(String(url || ""));
  }

  async function activeTab() {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      return tabs && tabs[0];
    } catch (e) { return null; }
  }

  async function openPanelOnActiveTab(silentIfNotX) {
    if (!chrome || !chrome.tabs) return false;
    const tab = await activeTab();
    if (!tab || !tab.id || !isXUrl(tab.url)) {
      if (!silentIfNotX) status("请先切换到 x.com 页面再点击此按钮", true);
      return false;
    }
    try {
      const resp = await chrome.tabs.sendMessage(tab.id, { type: "xrc:open" });
      if (resp && resp.ok) {
        if (!silentIfNotX) status("浮窗已打开并重新扫描当前 X 页");
        return true;
      }
    } catch (e) {
      // 内容脚本尚未注入（通常是装插件前就打开了该 X 标签页）
    }
    try {
      if (chrome.scripting) {
        await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ["styles.css"] });
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["rules.js", "content.js"] });
        try {
          await chrome.tabs.sendMessage(tab.id, { type: "xrc:open" });
        } catch (_) { /* 刚注入时 init 会自动展开并扫描 */ }
        if (!silentIfNotX) status("已向当前 X 页注入并弹出浮窗");
        return true;
      }
    } catch (e) {
      if (!silentIfNotX) status("注入失败，请刷新一下 x.com 页面后再试", true);
      return false;
    }
    if (!silentIfNotX) status("请刷新一下 x.com 页面以加载浮窗", true);
    return false;
  }

  function saveSettings(cb) {
    settings = collect();
    chrome.storage.local.set({ xrcSettings: settings }, () => {
      fill(settings);
      if (cb) cb();
    });
  }

  chrome.storage.local.get("xrcSettings", (res) => {
    settings = R.mergeSettings((res && res.xrcSettings) || {});
    fill(settings);
  });

  $("openPanel").addEventListener("click", () => {
    settings = R.mergeSettings(Object.assign({}, settings, { enabled: true, panelCollapsed: false }));
    chrome.storage.local.set({ xrcSettings: settings }, () => {
      openPanelOnActiveTab(false);
    });
  });

  $("exitPlugin").addEventListener("click", async () => {
    settings = R.mergeSettings(Object.assign({}, settings, { enabled: false }));
    chrome.storage.local.set({ xrcSettings: settings }, async () => {
      const tab = await activeTab();
      if (tab && tab.id && isXUrl(tab.url)) {
        try { await chrome.tabs.sendMessage(tab.id, { type: "xrc:exit" }); } catch (e) { /* ignore */ }
      }
      status("已退出插件，X 页面浮窗和勾选条已清除；随时点上方按钮重新开启");
    });
  });

  $("clearDates").addEventListener("click", () => {
    $("dateFrom").value = "";
    $("dateTo").value = "";
    status("已清空日期，点「保存」生效");
  });

  $("quickDays").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-days]");
    if (!btn) return;
    const days = parseInt(btn.getAttribute("data-days"), 10);
    if (!Number.isFinite(days) || days <= 0) return;
    const target = R.addDays(R.formatLocalDate(new Date()), -days);
    $("dateFrom").value = "";
    $("dateTo").value = target;
    settings.searchWindowDays = 0;
    settings.searchChunkStart = "";
    saveSettings(async () => {
      let h = settings.targetHandle;
      const tab = await activeTab();
      if (!h && tab && isXUrl(tab.url)) {
        try {
          const resp = await chrome.tabs.sendMessage(tab.id, { type: "xrc:handle" });
          if (resp && resp.handle) h = resp.handle;
        } catch (_) { /* ignore */ }
      }
      if (!h) { status("请先填写目标账号 @用户名", true); return; }
      const url = R.buildDateSearchUrl(h, "", target, { exactUntil: true });
      if (tab && tab.id && chrome.tabs.update) chrome.tabs.update(tab.id, { url });
      else chrome.tabs.create({ url });
      status("已直达 " + days + " 天前（" + target + "）");
    });
  });

  $("dateJump").addEventListener("click", async () => {
    saveSettings(async () => {
      let h = settings.targetHandle;
      const tab = await activeTab();
      if (!h && tab && isXUrl(tab.url)) {
        try {
          const resp = await chrome.tabs.sendMessage(tab.id, { type: "xrc:handle" });
          if (resp && resp.handle) h = resp.handle;
        } catch (e) { /* ignore */ }
        if (!h) {
          const m = String(tab.url).match(/^https:\/\/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/with_replies/i);
          if (m) h = m[1];
        }
      }
      if (!h) { status("请先填写目标账号 @用户名", true); return; }
      const url = R.buildDateSearchUrl(h, settings.dateFrom, settings.dateTo);
      if (tab && tab.id && chrome.tabs.update) chrome.tabs.update(tab.id, { url });
      else chrome.tabs.create({ url });
      status("已打开按日期搜索页");
    });
  });

  $("save").addEventListener("click", () => {
    saveSettings(() => {
      status("已保存");
      openPanelOnActiveTab(true);
    });
  });

  $("reset").addEventListener("click", () => {
    settings = R.mergeSettings({ panelCollapsed: false });
    chrome.storage.local.set({ xrcSettings: settings }, () => {
      fill(settings);
      status("已恢复默认");
    });
  });
})();
