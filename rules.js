// rules.js — X 灌水回复筛查：纯本地检测规则（零网络、零 API）
// UMD 风格：浏览器内容脚本中挂到 globalThis.XReplyRules；Node 中可用 require 导入测试。
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.XReplyRules = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : (typeof self !== "undefined" ? self : this), function () {
  "use strict";

  const DEFAULT_TEMPLATES = [
    "+1", "顶", "顶一下", "顶帖", "支持", "支持一下", "学习了", "受教了", "收藏了", "收藏",
    "马克", "mark", "马一下", "马", "已关注", "关注了", "互关", "回关", "求互关", "互粉", "求互粉",
    "dd", "滴滴", "gm", "gn", "牛", "牛逼", "太牛了", "厉害", "太强了", "确实", "同感", "同意",
    "赞同", "说的对", "说得对", "说得好", "有道理", "哈哈", "哈哈哈", "笑死", "不错", "谢谢",
    "感谢分享", "感谢", "nice", "great", "agree", "agreed", "true", "this", "based", "thanks",
    "thank you", "following", "followed", "lfg", "fire",
  ];

  const DEFAULT_SETTINGS = {
    shortLimit: 6,
    customWords: [],
    removedWords: [],
    protectMedia: true,
    protectHighEngagement: true,
    likeThreshold: 5,
    replyThreshold: 2,
    repliesOnly: true,
    targetHandle: "",
    dateFrom: "",
    dateTo: "",
    panelCollapsed: false,
    // v1.2.0
    textRulesEnabled: true,
    protectViews: null,
    engagementThreshold: null,
    protectReplyRate: null,
    protectEngagementRate: null,
    lowViewsEnabled: false,
    lowViewsMax: 100,
    lowReplyRateEnabled: false,
    lowReplyRateMax: 0,
    lowEngagementRateEnabled: false,
    lowEngagementRateMax: 0.5,
    lowEngagementEnabled: false,
    lowEngagementMax: 0,
    lowDataLogic: "or",
    typePhoto: "protect",
    typeGif: "any",
    typeVideo: "protect",
    typeQuote: "protect",
    batchLimit: 15,
    minDelaySec: 4,
    maxDelaySec: 9,
    // v1.2.2
    searchWindowDays: 0,
    searchChunkStart: "",
    // v1.2.3
    enabled: true,
  };

  const TYPE_KEYS = ["typePhoto", "typeGif", "typeVideo", "typeQuote"];
  const TYPE_MODES = ["protect", "any", "only"];
  const TYPE_NAMES = { typePhoto: "图片", typeGif: "GIF", typeVideo: "视频", typeQuote: "引用转发" };

  function optionalNum(v) {
    if (v === "" || v === null || v === undefined) return null;
    const n = Number(String(v).replace(/,/g, "").trim());
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  /**
   * 解析 X 的简写数字："1,234" / "1.2K" / "3.4M" / "1.2B" / "2.5万" / "1.1亿" / "3千" / "0" / ""。
   * 也可以是带文字的 aria-label，如 "1.2K views" / "42 次查看"。
   * 空串或找不到数字时返回 null。
   */
  function parseCompactNumber(str) {
    if (str === null || str === undefined) return null;
    if (typeof str === "number") return Number.isFinite(str) ? str : null;
    const s = String(str).normalize("NFKC").replace(/[\u00a0\s]/g, "");
    if (!s) return null;
    const m = s.match(/(\d[\d,]*(?:\.\d+)?|\.\d+)(亿|万|萬|千|[KkMmBb])?/);
    if (!m) return null;
    let n = parseFloat(m[1].replace(/,/g, ""));
    if (!Number.isFinite(n)) return null;
    const u = m[2];
    if (u === "亿") n *= 1e8;
    else if (u === "万" || u === "萬") n *= 1e4;
    else if (u === "千" || u === "K" || u === "k") n *= 1e3;
    else if (u === "M" || u === "m") n *= 1e6;
    else if (u === "B" || u === "b") n *= 1e9;
    return Math.round(n * 100) / 100 % 1 === 0 ? Math.round(n) : Math.round(n);
  }

  function pad2(n) { return String(n).padStart(2, "0"); }

  // 纯日期 +1 天（Date.UTC，不受本地时区影响）
  function addDays(dateStr, days) {
    const d = normalizeDateStr(dateStr);
    if (!d) return "";
    const [y, m, dd] = d.split("-").map(Number);
    const t = new Date(Date.UTC(y, m - 1, dd + days));
    return t.getUTCFullYear() + "-" + pad2(t.getUTCMonth() + 1) + "-" + pad2(t.getUTCDate());
  }

  /**
   * 生成 X 搜索页地址：from:<handle> filter:replies [since:from] [until:to+1天]
   * X 的 until: 不含当天，所以结束日 +1 天。
   */
  function buildDateSearchUrl(handle, dateFrom, dateTo, opts) {
    const h = String(handle || "").replace(/^@/, "").trim();
    if (!h) return "";
    let q = "from:" + h + " filter:replies";
    const from = normalizeDateStr(dateFrom);
    const to = normalizeDateStr(dateTo);
    if (from) q += " since:" + from;
    if (to) q += " until:" + ((opts && opts.exactUntil) ? to : addDays(to, 1));
    return "https://x.com/search?q=" + encodeURIComponent(q) + "&src=typed_query&f=live";
  }

  // 从 X 推文 ID（64 位 Snowflake）反推精确发布时间，防止页面 <time> 缺失时误判不在日期范围
  function snowflakeToIso(tweetId) {
    try {
      const s = String(tweetId || "").trim();
      if (!/^\d{15,22}$/.test(s)) return "";
      const ms = Number((BigInt(s) >> 22n) + 1288834974657n);
      if (!Number.isFinite(ms) || ms < 1288834974657) return "";
      return new Date(ms).toISOString();
    } catch (e) { return ""; }
  }

  function fmtNum(n) {
    if (n === null || n === undefined) return "?";
    return String(n);
  }
  function fmtRate(r) {
    if (r === null || r === undefined) return "?";
    const v = Math.round(r * 100) / 100;
    return v + "%";
  }

  // 结尾可忽略的标点（不含表情，也不含会改变语义的字符）
  const TRAILING_PUNCT = /[\s!！?？。．.，,、~～…·;；:：]+$/u;
  const URL_RE = /(?:https?:\/\/|www\.)\S+|\b[\w-]+\.(?:com|cn|co|io|ai|net|org|me|app|xyz|ly)(?:\/\S*)?/giu;
  const MENTION_RE = /(^|[^\w@/])@[A-Za-z0-9_]{1,15}/g;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  function toArray(str) {
    try {
      if (typeof Intl !== "undefined" && Intl.Segmenter) {
        const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
        return Array.from(seg.segment(str), (s) => s.segment);
      }
    } catch (e) { /* fall through */ }
    return Array.from(str);
  }

  function normalizeWord(s) {
    return String(s || "")
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\uFE0E\uFE0F\u200D]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(TRAILING_PUNCT, "");
  }

  function normalizeDateStr(v) {
    const s = String(v || "").trim();
    return DATE_RE.test(s) ? s : "";
  }

  // 把 ISO 时间戳或 Date 转为本地时区 YYYY-MM-DD；无效则返回 ""
  function formatLocalDate(input) {
    if (!input) return "";
    if (typeof input === "string" && DATE_RE.test(input.trim())) {
      return input.trim();
    }
    const d = input instanceof Date ? input : new Date(input);
    if (Number.isNaN(d.getTime())) return "";
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + day;
  }

  // 判断某条回复的本地日期是否在 [dateFrom, dateTo] 区间内（含起止日）
  function checkDateRange(dateStr, dateFrom, dateTo) {
    const from = normalizeDateStr(dateFrom);
    const to = normalizeDateStr(dateTo);
    if (!from && !to) return { active: false, inRange: true };
    const d = normalizeDateStr(dateStr);
    if (!d) return { active: true, inRange: false, missingDate: true };
    if (from && d < from) return { active: true, inRange: false, missingDate: false };
    if (to && d > to) return { active: true, inRange: false, missingDate: false };
    return { active: true, inRange: true, missingDate: false };
  }

  // 剥离 @handle 提及和 URL，得到有效文字
  function stripMentionsAndUrls(text) {
    let s = String(text || "");
    s = s.replace(URL_RE, " ");
    s = s.replace(MENTION_RE, "$1 ");
    return s.replace(/\s+/g, " ").trim();
  }

  function mergeSettings(stored) {
    const s = Object.assign({}, DEFAULT_SETTINGS, stored || {});
    s.customWords = Array.isArray(s.customWords) ? s.customWords.slice() : [];
    s.removedWords = Array.isArray(s.removedWords) ? s.removedWords.slice() : [];
    s.shortLimit = clampInt(s.shortLimit, 0, 200, DEFAULT_SETTINGS.shortLimit);
    s.likeThreshold = clampInt(s.likeThreshold, 0, 1e9, DEFAULT_SETTINGS.likeThreshold);
    s.replyThreshold = clampInt(s.replyThreshold, 0, 1e9, DEFAULT_SETTINGS.replyThreshold);
    s.protectMedia = s.protectMedia !== false;
    s.protectHighEngagement = s.protectHighEngagement !== false;
    s.repliesOnly = s.repliesOnly !== false;
    s.targetHandle = String(s.targetHandle || "").replace(/^@/, "").trim();
    s.dateFrom = normalizeDateStr(s.dateFrom);
    s.dateTo = normalizeDateStr(s.dateTo);
    s.panelCollapsed = !!s.panelCollapsed;
    s.textRulesEnabled = s.textRulesEnabled !== false;
    s.protectViews = optionalNum(s.protectViews);
    s.engagementThreshold = optionalNum(s.engagementThreshold);
    s.protectReplyRate = optionalNum(s.protectReplyRate);
    s.protectEngagementRate = optionalNum(s.protectEngagementRate);
    for (const k of ["lowViewsEnabled", "lowReplyRateEnabled", "lowEngagementRateEnabled", "lowEngagementEnabled"]) {
      s[k] = s[k] === true;
    }
    s.lowViewsMax = optionalNum(s.lowViewsMax);
    s.lowReplyRateMax = optionalNum(s.lowReplyRateMax);
    s.lowEngagementRateMax = optionalNum(s.lowEngagementRateMax);
    s.lowEngagementMax = optionalNum(s.lowEngagementMax);
    s.lowDataLogic = s.lowDataLogic === "and" ? "and" : "or";
    // 旧版 protectMedia=false 的用户：迁移为图片/视频/引用都不保护
    const legacyMediaOff = stored && stored.protectMedia === false;
    for (const k of TYPE_KEYS) {
      const explicit = stored && TYPE_MODES.includes(stored[k]);
      if (!explicit) {
        s[k] = legacyMediaOff && k !== "typeGif" ? "any" : DEFAULT_SETTINGS[k];
      }
    }
    s.batchLimit = clampInt(s.batchLimit, 1, 50, DEFAULT_SETTINGS.batchLimit);
    s.minDelaySec = clampInt(s.minDelaySec, 3, 600, DEFAULT_SETTINGS.minDelaySec);
    s.maxDelaySec = clampInt(s.maxDelaySec, 3, 900, DEFAULT_SETTINGS.maxDelaySec);
    if (s.maxDelaySec < s.minDelaySec) s.maxDelaySec = s.minDelaySec;
    const wd = Number(s.searchWindowDays);
    s.searchWindowDays = [0, 1, 3, 7].includes(wd) ? wd : 0;
    s.searchChunkStart = normalizeDateStr(s.searchChunkStart);
    s.enabled = s.enabled !== false;
    return s;
  }

  function clampInt(v, min, max, dflt) {
    const n = parseInt(v, 10);
    if (!Number.isFinite(n)) return dflt;
    return Math.min(max, Math.max(min, n));
  }

  function activeTemplates(settings) {
    const s = mergeSettings(settings);
    const removed = new Set(s.removedWords.map(normalizeWord));
    const out = [];
    const seen = new Set();
    for (const w of DEFAULT_TEMPLATES.concat(s.customWords)) {
      const n = normalizeWord(w);
      if (!n || removed.has(n) || seen.has(n)) continue;
      seen.add(n);
      out.push(n);
    }
    return out;
  }

  function isSymbolOrEmojiOnly(effective) {
    const compact = effective.replace(/\s+/g, "");
    if (!compact) return true;
    // 没有任何字母/数字/汉字等“内容字符” → 纯表情/纯符号
    return !/[\p{L}\p{N}]/u.test(compact);
  }

  function isRepetitive(effective) {
    const compact = normalizeWord(effective).replace(/\s+/g, "");
    const chars = toArray(compact);
    if (chars.length < 3) return false;
    // 只有一个不同字符：哈哈哈哈哈 / 66666 / ...... / 啊啊啊
    if (new Set(chars).size === 1) return true;
    // 短单元重复 ≥3 次：hahaha / hehehe / 233233233 / 哈嘿哈嘿哈嘿
    for (let unit = 2; unit <= 3; unit++) {
      if (chars.length % unit !== 0) continue;
      const times = chars.length / unit;
      if (times < 3) continue;
      const base = chars.slice(0, unit).join("");
      let ok = true;
      for (let i = 1; i < times; i++) {
        if (chars.slice(i * unit, (i + 1) * unit).join("") !== base) { ok = false; break; }
      }
      if (ok) return true;
    }
    return false;
  }

  function numOr0(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  // 从输入里取出指标与类型；兼容旧调用（只有 hasMedia / likes / replies）
  function deriveMetrics(inp) {
    const likes = numOr0(inp.likes);
    const replies = numOr0(inp.replies);
    const retweets = numOr0(inp.retweets);
    const bookmarks = numOr0(inp.bookmarks);
    const views = (inp.views === null || inp.views === undefined || inp.views === "") ? null : numOr0(inp.views);
    const engagement = likes + replies + retweets + bookmarks;
    const replyRate = views !== null && views > 0 ? (replies / views) * 100 : null;
    const engagementRate = views !== null && views > 0 ? (engagement / views) * 100 : null;
    const split = ["hasPhoto", "hasGif", "hasVideo"].some((k) => typeof inp[k] === "boolean");
    const hasGif = !!inp.hasGif;
    const hasPhoto = typeof inp.hasPhoto === "boolean" ? inp.hasPhoto : (!split && !!inp.hasMedia);
    const hasVideo = !!inp.hasVideo;
    const hasQuote = !!inp.hasQuote;
    return { likes, replies, retweets, bookmarks, views, engagement, replyRate, engagementRate, hasPhoto, hasGif, hasVideo, hasQuote };
  }

  /**
   * 判定一条回复是否疑似灌水。
   * input: { text, hasMedia?, hasPhoto?, hasGif?, hasVideo?, hasQuote, likes, replies, retweets?, bookmarks?, views?,
   *          isReply, onWithReplies, date, datetime }
   * 返回: { flagged, reasons[], protectedBy[], effective, length, date, outOfDateRange, metrics }
   *
   * 逻辑（依次）：
   *  1. 仅限回复 / 日期范围外 → 不预选
   *  2. 保护条件（任一满足 → 绝不预选）：内容类型=保护不删、曝光/点赞/回复/总互动/回复率/互动率达到保护线
   *  3. 候选条件：文字规则 与 低数据条件，按 lowDataLogic 取 OR 或 AND
   *  4. 内容类型=仅筛此类：若有任一类型设为仅筛此类，则必须包含其中之一才会预选
   */
  function classify(input, settings) {
    const s = mergeSettings(settings);
    const inp = input || {};
    const m = deriveMetrics(inp);
    const effective = stripMentionsAndUrls(inp.text);
    const length = toArray(effective.replace(/\s+/g, "")).length;
    const date = normalizeDateStr(inp.date) || formatLocalDate(inp.datetime);
    const dateCheck = checkDateRange(date, s.dateFrom, s.dateTo);
    const result = {
      flagged: false,
      reasons: [],
      protectedBy: [],
      effective,
      length,
      date,
      outOfDateRange: dateCheck.active && !dateCheck.inRange,
      metrics: m,
    };

    if (s.repliesOnly && !inp.onWithReplies && !inp.isReply) {
      result.protectedBy.push("非回复");
      return result;
    }
    if (result.outOfDateRange) {
      return result;
    }

    // ---------- 2. 保护条件 ----------
    const typePresent = {
      typePhoto: m.hasPhoto,
      typeGif: m.hasGif,
      typeVideo: m.hasVideo,
      typeQuote: m.hasQuote,
    };
    for (const k of TYPE_KEYS) {
      if (s[k] === "protect" && typePresent[k]) result.protectedBy.push("带" + TYPE_NAMES[k]);
    }
    if (s.protectViews !== null && m.views !== null && m.views >= s.protectViews) {
      result.protectedBy.push("曝光 " + m.views + " ≥ " + s.protectViews);
    }
    if (s.protectHighEngagement) {
      if (s.likeThreshold > 0 && m.likes >= s.likeThreshold) result.protectedBy.push("高赞 " + m.likes);
      if (s.replyThreshold > 0 && m.replies >= s.replyThreshold) result.protectedBy.push("高回复 " + m.replies);
    }
    if (s.engagementThreshold !== null && s.engagementThreshold > 0 && m.engagement >= s.engagementThreshold) {
      result.protectedBy.push("总互动 " + m.engagement + " ≥ " + s.engagementThreshold);
    }
    if (s.protectReplyRate !== null && m.replyRate !== null && m.replyRate >= s.protectReplyRate) {
      result.protectedBy.push("回复率 " + fmtRate(m.replyRate));
    }
    if (s.protectEngagementRate !== null && m.engagementRate !== null && m.engagementRate >= s.protectEngagementRate) {
      result.protectedBy.push("互动率 " + fmtRate(m.engagementRate));
    }

    // ---------- 3a. 文字规则 ----------
    const textHits = [];
    if (!effective) {
      textHits.push(String(inp.text || "").trim() ? "仅@提及/链接" : "空白");
    } else if (isSymbolOrEmojiOnly(effective)) {
      textHits.push("纯表情/符号");
    }
    if (effective && s.shortLimit > 0 && length <= s.shortLimit && !textHits.length) {
      textHits.push("过短（" + length + " 字）");
    }
    if (effective) {
      const norm = normalizeWord(effective);
      const compact = norm.replace(/\s+/g, "");
      const templates = activeTemplates(s);
      // 额外去掉表情和装饰符号再比一次（如「GM ☀️」「🔥🔥fire」），但保留 +1 里的 +
      const noEmoji = norm.replace(/[^\p{L}\p{N}\s+]/gu, " ").replace(/\s+/g, " ").trim();
      const noEmojiCompact = noEmoji.replace(/\s+/g, "");
      const matched = templates.find((t) => {
        const tc = t.replace(/\s+/g, "");
        return t === norm || tc === compact || (noEmoji && (t === noEmoji || tc === noEmojiCompact));
      });
      if (matched) textHits.push("模板词「" + matched + "」");
    }
    if (effective && isRepetitive(effective)) {
      textHits.push("重复水字");
    }

    // ---------- 3b. 低数据条件（任一已开启的条件满足即算命中低数据） ----------
    const lowHits = [];
    let lowActive = false;
    if (s.lowViewsEnabled && s.lowViewsMax !== null) {
      lowActive = true;
      if (m.views !== null && m.views <= s.lowViewsMax) lowHits.push("低曝光 " + m.views + " ≤ " + s.lowViewsMax);
    }
    if (s.lowReplyRateEnabled && s.lowReplyRateMax !== null) {
      lowActive = true;
      if (m.replyRate !== null && m.replyRate <= s.lowReplyRateMax) lowHits.push("低回复率 " + fmtRate(m.replyRate));
    }
    if (s.lowEngagementRateEnabled && s.lowEngagementRateMax !== null) {
      lowActive = true;
      if (m.engagementRate !== null && m.engagementRate <= s.lowEngagementRateMax) lowHits.push("低互动率 " + fmtRate(m.engagementRate));
    }
    if (s.lowEngagementEnabled && s.lowEngagementMax !== null) {
      lowActive = true;
      if (m.engagement <= s.lowEngagementMax) lowHits.push("低互动 " + m.engagement + " ≤ " + s.lowEngagementMax);
    }

    const textOn = s.textRulesEnabled;
    const textMatch = textOn && textHits.length > 0;
    const lowMatch = lowActive && lowHits.length > 0;
    let candidate = false;
    if (textOn && lowActive) {
      candidate = s.lowDataLogic === "and" ? (textMatch && lowMatch) : (textMatch || lowMatch);
    } else if (textOn) {
      candidate = textMatch;
    } else if (lowActive) {
      candidate = lowMatch;
    }
    const reasons = [];
    if (textMatch) reasons.push(...textHits);
    if (lowMatch) reasons.push(...lowHits);

    // ---------- 4. 仅筛此类 ----------
    const onlyKeys = TYPE_KEYS.filter((k) => s[k] === "only");
    if (onlyKeys.length) {
      const hitOnly = onlyKeys.filter((k) => typePresent[k]);
      if (!hitOnly.length) {
        if (candidate) result.reasons = reasons.concat("不含「仅筛此类」类型");
        return result;
      }
      if (candidate) reasons.push("仅筛：" + hitOnly.map((k) => TYPE_NAMES[k]).join("/"));
    }

    result.reasons = reasons;
    result.flagged = candidate && result.protectedBy.length === 0;
    if (!result.flagged && result.protectedBy.length) {
      result.hitReasons = reasons;
    }
    return result;
  }

  // 供界面展示的一行指标摘要："曝光 42 · 赞 0 · 回 0 · 互动率 0%"
  function metricsSummary(m) {
    if (!m) return "";
    const parts = [];
    parts.push("曝光 " + (m.views === null || m.views === undefined ? "—" : fmtNum(m.views)));
    parts.push("赞 " + fmtNum(m.likes));
    parts.push("回 " + fmtNum(m.replies));
    if (m.engagementRate !== null && m.engagementRate !== undefined) parts.push("互动率 " + fmtRate(m.engagementRate));
    return parts.join(" · ");
  }

  function typeBadges(m) {
    if (!m) return [];
    const out = [];
    if (m.hasPhoto) out.push("图");
    if (m.hasGif) out.push("GIF");
    if (m.hasVideo) out.push("视频");
    if (m.hasQuote) out.push("引用");
    return out;
  }

  function computeSearchWindow(dateFrom, dateTo, windowDays, chunkStart) {
    let from = normalizeDateStr(dateFrom);
    let to = normalizeDateStr(dateTo);
    if (from && to && from > to) { const t = from; from = to; to = t; }
    const wd = [0, 1, 3, 7].includes(Number(windowDays)) ? Number(windowDays) : 0;
    if (!wd) {
      return { from, to, chunked: false, hasPrev: false, hasNext: false };
    }
    if (!from) {
      return { error: "按窗口直达需要先选择起始日期", chunked: true, hasPrev: false, hasNext: false };
    }
    const cs = normalizeDateStr(chunkStart);
    let cur = from;
    if (cs && cs >= from && (!to || cs <= to)) cur = cs;
    let end = addDays(cur, wd - 1);
    if (to && end > to) end = to;
    const nextStart = addDays(end, 1);
    const hasNext = !to || nextStart <= to;
    const rawPrev = addDays(cur, -wd);
    const hasPrev = cur > from;
    const prevStart = rawPrev < from ? from : rawPrev;
    return { from: cur, to: end, chunked: true, hasPrev, prevStart, hasNext, nextStart };
  }

  return {
    DEFAULT_TEMPLATES,
    DEFAULT_SETTINGS,
    mergeSettings,
    normalizeWord,
    normalizeDateStr,
    formatLocalDate,
    checkDateRange,
    stripMentionsAndUrls,
    activeTemplates,
    isRepetitive,
    isSymbolOrEmojiOnly,
    classify,
    parseCompactNumber,
    buildDateSearchUrl,
    snowflakeToIso,
    computeSearchWindow,
    addDays,
    optionalNum,
    deriveMetrics,
    metricsSummary,
    typeBadges,
    TYPE_KEYS,
    TYPE_NAMES,
  };
});
