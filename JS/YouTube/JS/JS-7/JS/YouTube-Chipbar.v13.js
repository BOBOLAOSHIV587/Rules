/**
 * YouTube 首页标签调控 v11 (Surge · 纯字节级)
 * Author: Hey-sayiwanna
 *
 * v11：首页标签栏里「New to you」被单独放进 12 号字段时（下拉刷新后常见）也照设置重排。
 * v13：首页去广告提速：找广告特征改用原生字符串搜索（规则和 v12 一样），3MB 的首页不再多等 2 秒多。
 * v12：并入 YouTube-ADBlock-on-Feed v9：首页再按广告特征（aboutthisad / pagead / doubleclick）删一遍漏网的 Sponsored 卡片。
 * v10：接管 Youtube (Music) Enhance 剩下的页面：next（相关推荐 + 播放结束画面广告）、search、guide（底栏「升级」「+」「选段」）、Shorts 连播广告。
 * v8：YouTube Music 起播不走中转、不精简起播。
 * v7：请求脚本改用 webview 引擎（实测 JSC 引擎下 Surge 不采用请求改动）；响应脚本仍为 JSC。
 * v6：调试模式下额外做「请求改动是否生效」测试：把 get_watch 请求的界面语言临时改为 zh-CN，并统计返回数据里的中英文标记。
 * v5：调试模式下记录精简起播诊断信息（写入 get_watch 返回数据末尾的 99999 号字段，App 会忽略）；平时行为与 v4 相同。
 * v4：「精简起播」默认开启；修改请求后同步 Content-Length；读取 body / bodyBytes / ArrayBuffer 均可。
 * v3 新增：「精简起播」开关（默认关闭）：get_watch 请求只要播放信息，不要推荐列表/评论，让经过脚本的数据从 1～4 MB 降到约 70 KB。
 *
 * v2 新增（目的：提速）：
 * 1. 首页 browse：标签重排（逻辑同 v1.0.2）+ 本地去广告（与 Maasea 判定规则一致，不再在脚本里运行 Maasea）。
 * 2. 播放页 player / get_watch：本地去播放器广告、开启后台播放与画中画、删除相关推荐里的广告、默认开启原声字幕。
 *    配合模块里的「起播加速」（起播请求本地回空，App 改走 get_watch），起播不再经过 Maasea 的 Cloudflare 中转。
 * 3. 全部在原始字节上直接修改，内存占用小，可用初始化更快的 JSC 引擎。
 * 4. 每次处理输出一行状态日志：[YT-ChipBar v2] ...
 *
 * 字幕默认开启逻辑沿用 YouTube 双语字幕 v45 的 player-autocc（原声字幕轨选择算法）。
 * 去广告判定照搬 Maasea/sgmodule YouTube.Enhance 的 youtube.response.js（缓存键 YouTubeAdvertiseInfo 共用）。
 */

(() => {
  "use strict";

  const VERSION = "13";
  const START_TS = Date.now();
  const REAL_DONE = $done;
  const RAW_ARG = typeof $argument !== "undefined" ? $argument : "";
  const IS_REQUEST = typeof $response === "undefined";
  const REQ_URL = (typeof $request !== "undefined" && $request && $request.url) || "";
  const KIND = (() => {
    const m = /\/youtubei\/v1\/(browse|get_watch|player|next|search|guide|reel\/reel_watch_sequence)(?:\?|$)/.exec(REQ_URL);
    if (!m) return "";
    return m[1] === "reel/reel_watch_sequence" ? "reel" : m[1];
  })();
  // YouTube Music（User-Agent 含 youtubemusic）：不精简起播。Music 不会另外补拉推荐 / 队列数据，起播请求要保持完整。
  const IS_MUSIC = (() => {
    try {
      const h = (typeof $request !== "undefined" && $request && $request.headers) || {};
      for (const k in h) if (k.toLowerCase() === "user-agent") return /youtubemusic/i.test(String(h[k]));
    } catch (_) {}
    return false;
  })();
  const STATUS = { bar: "无标签栏" };

  // ---------------- 参数解析 ----------------
  function parseArgs(argStr) {
    const cfg = {
      ntyPos: "second",         // second (推荐稳妥：All第1、New to you第2) | first (New to you第1、All第2) | keep
      coreOnly: false,          // 仅保留核心标签（All / New to you / 置顶标签）
      pinKeywords: ["recently uploaded", "最新上传"],
      hideKeywords: ["watched", "已观看"],
      hideFeedback: true,       // 隐藏末尾 Send feedback 按钮
      hideCompass: false,       // 隐藏左侧探索指南针图标
      adBlock: true,            // 本地去广告（首页信息流、播放器广告、相关推荐广告）+ 后台播放 / 画中画
      autoCC: true,             // 播放页默认开启原声字幕
      slimStart: true,          // 精简起播：get_watch 请求去掉推荐列表/评论部分
      blockUpload: true,        // 底栏：隐藏上传（+）按钮（同 Maasea 默认）
      blockImmersive: true,     // YouTube Music 底栏：隐藏「选段」
      blockShorts: false,       // 底栏：隐藏 Shorts
      debug: false,
    };
    if (!argStr) return cfg;

    let obj = null;
    if (typeof argStr === "object") {
      obj = argStr;
    } else if (typeof argStr === "string") {
      const trimmed = argStr.trim();
      if (trimmed.startsWith("{")) {
        try {
          obj = JSON.parse(trimmed);
        } catch (_) {}
      }
      if (!obj) {
        obj = {};
        for (const part of trimmed.split("&")) {
          const eq = part.indexOf("=");
          if (eq > 0) {
            const k = decodeURIComponent(part.slice(0, eq).trim());
            const v = decodeURIComponent(part.slice(eq + 1).trim());
            obj[k] = v;
          }
        }
      }
    }
    if (!obj) return cfg;

    const toBool = (v, def) => {
      if (typeof v === "boolean") return v;
      if (typeof v === "string") {
        const s = v.trim().toLowerCase();
        if (s === "true" || s === "1" || s === "on" || s === "yes") return true;
        if (s === "false" || s === "0" || s === "off" || s === "no") return false;
      }
      return def;
    };
    const toList = (v, def) => {
      if (v === undefined || v === null) return def;
      const s = String(v).trim();
      if (!s || s.toLowerCase() === "off" || s.toLowerCase() === "none") return [];
      return s
        .split(/[,，|]/)
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean);
    };

    if (obj.ntyPos) {
      const p = String(obj.ntyPos).trim().toLowerCase();
      if (p === "first" || p === "1" || p === "before_all") cfg.ntyPos = "first";
      else if (p === "second" || p === "2" || p === "after_all") cfg.ntyPos = "second";
      else if (p === "keep" || p === "off") cfg.ntyPos = "keep";
    }
    cfg.coreOnly = toBool(obj.coreOnly, cfg.coreOnly);
    cfg.pinKeywords = toList(obj.pinKeywords, cfg.pinKeywords);
    cfg.hideKeywords = toList(obj.hideKeywords, cfg.hideKeywords);
    cfg.hideFeedback = toBool(obj.hideFeedback, cfg.hideFeedback);
    cfg.hideCompass = toBool(obj.hideCompass, cfg.hideCompass);
    cfg.adBlock = toBool(obj.adBlock !== undefined ? obj.adBlock : obj.chainMaasea, cfg.adBlock);
    cfg.autoCC = toBool(obj.autoCC, cfg.autoCC);
    cfg.slimStart = toBool(obj.slimStart, cfg.slimStart);
    cfg.blockUpload = toBool(obj.blockUpload, cfg.blockUpload);
    cfg.blockImmersive = toBool(obj.blockImmersive, cfg.blockImmersive);
    cfg.blockShorts = toBool(obj.blockShorts, cfg.blockShorts);
    cfg.debug = toBool(obj.debug, cfg.debug);
    return cfg;
  }

  const CFG = parseArgs(RAW_ARG);
  function log(...args) {
    if (CFG.debug) console.log("[YT-ChipBar]", ...args);
  }

  // ================= 通用 Protobuf 工具（来自双语字幕 v45） =================
const CHINESE_PRIMARY_CODES = new Set(["zh", "cmn", "yue", "wuu", "nan", "hak", "gan", "hsn", "cdo"]);

const DEFAULT_TRANSLATION_LANGUAGES = [
	["zh-Hans", "中文（简体）"],
	["zh-Hant", "中文（繁體）"],
	["en", "English"],
	["ja", "日本語"],
	["ko", "한국어"],
	["es", "Español"],
	["fr", "Français"],
	["de", "Deutsch"],
	["ru", "Русский"],
];

// ---------------- UTF-8 编解码 ----------------
const utf8Decoder = typeof TextDecoder !== "undefined" ? new TextDecoder("utf-8", { fatal: false }) : null;
const utf8Encoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

function decodeUtf8(u8) {
	if (!u8 || u8.length === 0) return "";
	if (utf8Decoder) return utf8Decoder.decode(u8);
	let out = "";
	let i = 0;
	while (i < u8.length) {
		const c = u8[i++];
		if (c < 128) out += String.fromCharCode(c);
		else if (c > 191 && c < 224) out += String.fromCharCode(((c & 31) << 6) | (u8[i++] & 63));
		else if (c > 239 && c < 365) {
			const u = (((c & 7) << 18) | ((u8[i++] & 63) << 12) | ((u8[i++] & 63) << 6) | (u8[i++] & 63)) - 0x10000;
			out += String.fromCharCode(0xd800 + (u >> 10), 0xdc00 + (u & 1023));
		} else {
			out += String.fromCharCode(((c & 15) << 12) | ((u8[i++] & 63) << 6) | (u8[i++] & 63));
		}
	}
	return out;
}

function encodeUtf8(str) {
	if (utf8Encoder) return utf8Encoder.encode(str);
	const arr = [];
	for (let i = 0; i < str.length; i++) {
		let c = str.charCodeAt(i);
		if (c < 0x80) arr.push(c);
		else if (c < 0x800) arr.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
		else if (c >= 0xd800 && c <= 0xdbff) {
			const low = str.charCodeAt(++i);
			c = 0x10000 + (((c & 0x3ff) << 10) | (low & 0x3ff));
			arr.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
		} else {
			arr.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
		}
	}
	return new Uint8Array(arr);
}

// ---------------- 零依赖 Protobuf Wire 编解码 ----------------
function readVarint(buf, pos) {
	let val = 0;
	let mult = 1;
	const n = buf.length;
	while (pos < n) {
		const b = buf[pos++];
		val += (b & 0x7f) * mult;
		if ((b & 0x80) === 0) return { val, pos };
		mult *= 128;
	}
	throw new Error("Truncated varint");
}

function encodeVarint(num) {
	const bytes = [];
	let v = Math.floor(num);
	if (v < 0) {
		// Protobuf 负数 int32 标准 10 字节补码 varint
		let big = BigInt(v) & ((1n << 64n) - 1n);
		while (big >= 128n) {
			bytes.push(Number(big & 0x7fn) | 0x80);
			big >>= 7n;
		}
		bytes.push(Number(big));
		return new Uint8Array(bytes);
	}
	while (v >= 128) {
		bytes.push((v % 128) | 0x80);
		v = Math.floor(v / 128);
	}
	bytes.push(v);
	return new Uint8Array(bytes);
}

function concatBytes(chunks) {
	let total = 0;
	for (let i = 0; i < chunks.length; i++) total += chunks[i].length;
	const out = new Uint8Array(total);
	let offset = 0;
	for (let i = 0; i < chunks.length; i++) {
		out.set(chunks[i], offset);
		offset += chunks[i].length;
	}
	return out;
}

function encodeVarintField(fieldNum, val) {
	return concatBytes([encodeVarint(fieldNum * 8 + 0), encodeVarint(val)]);
}

function encodeLenField(fieldNum, payloadBytes) {
	return concatBytes([encodeVarint(fieldNum * 8 + 2), encodeVarint(payloadBytes.length), payloadBytes]);
}

function encodeStringField(fieldNum, str) {
	return encodeLenField(fieldNum, encodeUtf8(str));
}

function parseFields(buf) {
	const fields = [];
	let pos = 0;
	const n = buf.length;
	while (pos < n) {
		const start = pos;
		const t = readVarint(buf, pos);
		pos = t.pos;
		const wt = t.val % 8;
		const fn = Math.floor(t.val / 8);
		if (fn <= 0) throw new Error("Invalid field number 0");
		let val;
		if (wt === 0) {
			const v = readVarint(buf, pos);
			val = v.val;
			pos = v.pos;
		} else if (wt === 1) {
			if (pos + 8 > n) throw new Error("Truncated fixed64");
			val = buf.subarray(pos, pos + 8);
			pos += 8;
		} else if (wt === 2) {
			const l = readVarint(buf, pos);
			pos = l.pos;
			if (pos + l.val > n) throw new Error("Truncated length-delimited field");
			val = buf.subarray(pos, pos + l.val);
			pos += l.val;
		} else if (wt === 5) {
			if (pos + 4 > n) throw new Error("Truncated fixed32");
			val = buf.subarray(pos, pos + 4);
			pos += 4;
		} else {
			throw new Error("Unsupported wireType " + wt);
		}
		fields.push({ fn, wt, val, raw: buf.subarray(start, pos) });
	}
	return fields;
}

  // ================= 首页标签栏（逻辑同 v1.0.2） =================
  function getFirst(fields, fn) {
    for (let i = 0; i < fields.length; i++) {
      if (fields[i].fn === fn) return fields[i].val;
    }
    return null;
  }

  function asciiIncludes(buf, needle) {
    const nLen = needle.length;
    if (buf.length < nLen) return false;
    const first = needle.charCodeAt(0);
    const limit = buf.length - nLen;
    for (let i = 0; i <= limit; i++) {
      if (buf[i] === first) {
        let match = true;
        for (let j = 1; j < nLen; j++) {
          if (buf[i + j] !== needle.charCodeAt(j)) {
            match = false;
            break;
          }
        }
        if (match) return true;
      }
    }
    return false;
  }

  // -------- 内置信息流空壳与重复分割线清洗（仅在确保非空前提下生效） --------
  const AD_SIGNATURES = [
    "ad_slot",
    "pagead",
    "statement_banner.eml",
    "brand_video_shelf.eml",
    "product_carousel.eml",
    "promoted_video",
    "compact_promoted_item",
    "search_ad_with_description.eml",
  ];

  function isCellDividerItem(itemRawVal) {
    return itemRawVal.length < 1800 && asciiIncludes(itemRawVal, "cell_divider.eml");
  }

  function isEmptyOrAdItemSection(itemVal) {
    for (let i = 0; i < AD_SIGNATURES.length; i++) {
      if (asciiIncludes(itemVal, AD_SIGNATURES[i])) return true;
    }
    try {
      const outer = parseFields(itemVal);
      if (outer.length > 0 && outer[0].fn === 50195462 && outer[0].wt === 2) {
        const inner = parseFields(outer[0].val);
        const hasContent = inner.some((f) => f.fn === 1);
        if (!hasContent) return true;
      }
    } catch (_) {}
    return false;
  }

  function cleanSectionListItems(slrFields) {
    const out = [];
    let prevWasDivider = true;
    let keptVideoItems = 0;
    for (let i = 0; i < slrFields.length; i++) {
      const f = slrFields[i];
      if (f.fn !== 1 || f.wt !== 2) {
        out.push(f);
        continue;
      }
      if (isEmptyOrAdItemSection(f.val)) {
        continue;
      }
      const isDiv = isCellDividerItem(f.val);
      if (isDiv && prevWasDivider) {
        continue;
      }
      if (!isDiv) keptVideoItems++;
      prevWasDivider = isDiv;
      out.push(f);
    }
    // 防御式保护：如果过滤后没有任何视频项，原样返回不修改，绝不造成空列表黑屏
    return keptVideoItems > 0 ? out : slrFields;
  }

  // -------- 解析胶囊元数据（保留原始 rawField 字节切片不做任何内部篡改！） --------
  function parseChipItem(fieldObj) {
    const outer = parseFields(fieldObj.val);
    if (outer.length === 0 || outer[0].fn !== 91394224 || outer[0].wt !== 2) {
      return null;
    }
    const cFields = parseFields(outer[0].val);
    let title = "";
    let hasNav = false;
    let filterType = "";

    for (let i = 0; i < cFields.length; i++) {
      const cf = cFields[i];
      if (cf.fn === 2 && cf.wt === 2) {
        try {
          const fsFields = parseFields(cf.val);
          const run = getFirst(fsFields, 1);
          const simple = getFirst(fsFields, 4);
          if (run) {
            const txt = getFirst(parseFields(run), 1);
            if (txt) title = decodeUtf8(txt);
          } else if (simple) {
            title = decodeUtf8(simple);
          }
        } catch (_) {}
      } else if (cf.fn === 3 && cf.wt === 2) {
        hasNav = true;
      } else if (cf.fn === 15 && cf.wt === 2) {
        filterType = decodeUtf8(cf.val);
      }
    }

    const lowerTitle = title.trim().toLowerCase();
    const isNewToYou =
      filterType === "ATTRIBUTE_FILTER_TYPE_EXPLORE" ||
      lowerTitle === "new to you" ||
      lowerTitle === "全新推荐" ||
      lowerTitle === "发现新内容" ||
      lowerTitle === "最新推薦";

    const isAll =
      (!hasNav && !isNewToYou) ||
      lowerTitle === "all" ||
      lowerTitle === "全部";

    return {
      rawField: fieldObj.raw, // 100% 原始二进制切片，零内部修改！
      title,
      lowerTitle,
      isNewToYou,
      isAll,
    };
  }

  // v11：刷新后「New to you」可能单独放在标签栏 12 -> 362185493 -> 1 里
  function anchoredNewToYou(cbFields) {
    for (let i = 0; i < cbFields.length; i++) {
      const f = cbFields[i];
      if (f.fn !== 12 || f.wt !== 2) continue;
      try {
        const wrap = parseFields(f.val).find((x) => x.fn === 362185493 && x.wt === 2);
        if (!wrap) continue;
        const items = parseFields(wrap.val).filter((x) => x.fn === 1 && x.wt === 2);
        for (let j = 0; j < items.length; j++) {
          const chip = parseChipItem(items[j]);
          if (chip && chip.isNewToYou) return { index: i, chip };
        }
      } catch (_) {}
    }
    return null;
  }

  function transformChipBar(chipbarBytes) {
    const cbFields = parseFields(chipbarBytes);
    // 主列表里没有 New to you、而 12 号字段里有：挪进主列表（12 号字段整条去掉），之后统一排序
    let anchored = null;
    if (CFG.ntyPos !== "keep") {
      const hasMainNty = cbFields.some((f) => {
        if (f.fn !== 1 || f.wt !== 2) return false;
        try {
          const c = parseChipItem(f);
          return !!(c && c.isNewToYou);
        } catch (_) {
          return false;
        }
      });
      if (!hasMainNty) anchored = anchoredNewToYou(cbFields);
    }
    const leadingItems = [];
    const chips = [];
    const trailingItems = [];
    const tailMetaFields = [];
    let seenAnyChip = false;

    for (let i = 0; i < cbFields.length; i++) {
      const f = cbFields[i];
      if (anchored && i === anchored.index) continue;
      if (f.fn !== 1 || f.wt !== 2) {
        tailMetaFields.push(f.raw);
        continue;
      }
      const sub = parseFields(f.val);
      const innerFn = sub.length > 0 ? sub[0].fn : 0;

      if (innerFn === 91394224) {
        seenAnyChip = true;
        const parsed = parseChipItem(f);
        if (parsed) chips.push(parsed);
      } else if (!seenAnyChip) {
        if (!CFG.hideCompass) {
          leadingItems.push(f.raw);
        }
      } else {
        if (!(CFG.hideFeedback && innerFn === 65153809)) {
          trailingItems.push(f.raw);
        }
      }
    }

    if (anchored) chips.push(anchored.chip);
    if (chips.length === 0) {
      return { modified: false, bytes: chipbarBytes };
    }

    const ntyChip = chips.find((c) => c.isNewToYou) || null;
    const allChip = chips.find((c) => c.isAll) || null;

    const pinnedBuckets = CFG.pinKeywords.map(() => []);
    const normalChips = [];

    for (let i = 0; i < chips.length; i++) {
      const c = chips[i];
      if (c === allChip) continue;
      if (c === ntyChip && CFG.ntyPos !== "keep") continue;

      if (c !== ntyChip && CFG.hideKeywords.some((kw) => c.lowerTitle.includes(kw))) {
        continue;
      }

      let pinnedIdx = -1;
      if (c !== ntyChip) {
        for (let k = 0; k < CFG.pinKeywords.length; k++) {
          if (c.lowerTitle.includes(CFG.pinKeywords[k])) {
            pinnedIdx = k;
            break;
          }
        }
      }

      if (pinnedIdx >= 0) {
        pinnedBuckets[pinnedIdx].push(c);
      } else if (!CFG.coreOnly || c === ntyChip) {
        normalChips.push(c);
      }
    }

    const orderedChips = [];
    if (CFG.ntyPos === "first") {
      if (ntyChip) orderedChips.push(ntyChip);
      if (allChip) orderedChips.push(allChip);
    } else if (CFG.ntyPos === "second") {
      if (allChip) orderedChips.push(allChip);
      if (ntyChip) orderedChips.push(ntyChip);
    } else {
      if (allChip) orderedChips.push(allChip);
    }

    for (let k = 0; k < pinnedBuckets.length; k++) {
      for (const pc of pinnedBuckets[k]) orderedChips.push(pc);
    }
    for (const nc of normalChips) {
      orderedChips.push(nc);
    }

    // 全部使用原封不动的 rawField 字节切片拼接
    const outChunks = [...leadingItems];
    for (let i = 0; i < orderedChips.length; i++) {
      outChunks.push(orderedChips[i].rawField);
    }
    for (const t of trailingItems) outChunks.push(t);
    for (const m of tailMetaFields) outChunks.push(m);

    return {
      modified: true,
      bytes: concatBytes(outChunks),
    };
  }

  // -------- 兜底定位：在任意层级搜索首页标签栏 (213380311) --------
  const CHIPBAR_TAG = encodeVarint(213380311 * 8 + 2);
  const FALLBACK_MAX_DEPTH = 24;

  function bytesIncludes(buf, needle) {
    const nLen = needle.length;
    const limit = buf.length - nLen;
    for (let i = 0; i <= limit; i++) {
      if (buf[i] !== needle[0]) continue;
      let ok = true;
      for (let j = 1; j < nLen; j++) {
        if (buf[i + j] !== needle[j]) {
          ok = false;
          break;
        }
      }
      if (ok) return true;
    }
    return false;
  }

  function isHomeChipBar(barBytes) {
    let fields;
    try {
      fields = parseFields(barBytes);
    } catch (_) {
      return false;
    }
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (f.fn !== 1 || f.wt !== 2) continue;
      try {
        const chip = parseChipItem(f);
        if (chip && chip.isNewToYou) return true;
      } catch (_) {}
    }
    // v11：刷新后的首页标签栏，New to you 在 12 号字段里
    try {
      if (anchoredNewToYou(fields)) return true;
    } catch (_) {}
    return false;
  }

  // 返回从 buf 到标签栏的字段下标路径；找不到返回 null
  function findChipBarPath(buf, depth) {
    if (depth > FALLBACK_MAX_DEPTH || buf.length < 4) return null;
    let fields;
    try {
      fields = parseFields(buf);
    } catch (_) {
      return null;
    }
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (f.wt !== 2 || f.val.length < 4) continue;
      if (f.fn === 213380311 && isHomeChipBar(f.val)) return [i];
      if (!bytesIncludes(f.val, CHIPBAR_TAG)) continue;
      const sub = findChipBarPath(f.val, depth + 1);
      if (sub) return [i].concat(sub);
    }
    return null;
  }

  function rebuildAtPath(buf, path, leafFn) {
    const fields = parseFields(buf);
    const f = fields[path[0]];
    const newVal = path.length === 1 ? leafFn(f.val) : rebuildAtPath(f.val, path.slice(1), leafFn);
    if (!newVal) return null;
    fields[path[0]] = { raw: encodeLenField(f.fn, newVal) };
    return concatBytes(fields.map((x) => x.raw));
  }

  function patchChipBarAnywhere(bodyBytes) {
    if (!bytesIncludes(bodyBytes, CHIPBAR_TAG)) return null;
    const path = findChipBarPath(bodyBytes, 0);
    if (!path) return null;
    return rebuildAtPath(bodyBytes, path, (barBytes) => {
      const res = transformChipBar(barBytes);
      return res.modified ? res.bytes : null;
    });
  }

  function processBrowseResponse(bodyBytes) {
    let topFields;
    try {
      topFields = parseFields(bodyBytes);
    } catch (e) {
      log("Top-level parse failed:", String(e));
      return { bytes: bodyBytes, changed: false };
    }

    let barFound = false;
    // 定位首页首屏 SectionListRenderer (BrowseResponse.9 -> 58173949 -> 1 -> 58174010 -> 4 -> 49399797 -> 6 -> 213380311)
    const f9Idx = topFields.findIndex((f) => f.fn === 9 && f.wt === 2);
    if (f9Idx >= 0) {
      try {
        const f9Fields = parseFields(topFields[f9Idx].val);
        const scbrIdx = f9Fields.findIndex((f) => f.fn === 58173949 && f.wt === 2);
        if (scbrIdx >= 0) {
          const scbrFields = parseFields(f9Fields[scbrIdx].val);
          for (let i = 0; i < scbrFields.length; i++) {
            if (scbrFields[i].fn !== 1 || scbrFields[i].wt !== 2) continue;
            const tsFields = parseFields(scbrFields[i].val);
            const tIdx = tsFields.findIndex((f) => f.fn === 58174010 && f.wt === 2);
            if (tIdx < 0) continue;
            const tFields = parseFields(tsFields[tIdx].val);
            const tabId = getFirst(tFields, 11);
            const cIdx = tFields.findIndex((f) => f.fn === 4 && f.wt === 2);
            if (cIdx < 0) continue;
            const cFields = parseFields(tFields[cIdx].val);
            const sIdx = cFields.findIndex((f) => f.fn === 49399797 && f.wt === 2);
            if (sIdx < 0) continue;
            if (!tabId || decodeUtf8(tabId) === "FEwhat_to_watch") {
              const slrFields = parseFields(cFields[sIdx].val);
              const subMenuIdx = slrFields.findIndex((f) => f.fn === 6 && f.wt === 2);
              if (subMenuIdx >= 0) {
                const subMenuFields = parseFields(slrFields[subMenuIdx].val);
                const chipBarIdx = subMenuFields.findIndex((f) => f.fn === 213380311 && f.wt === 2);
                if (chipBarIdx >= 0) {
                  barFound = true;
                  STATUS.bar = "找到但无胶囊";
                  const resChip = transformChipBar(subMenuFields[chipBarIdx].val);
                  if (resChip.modified) {
                    STATUS.bar = "已重排";
                    subMenuFields[chipBarIdx] = { raw: encodeLenField(213380311, resChip.bytes) };
                    const newSubMenuBytes = concatBytes(subMenuFields.map((x) => x.raw));
                    const updatedSlr = cleanSectionListItems(
                      slrFields.map((sf, idx) =>
                        idx === subMenuIdx
                          ? { fn: 6, wt: 2, val: newSubMenuBytes, raw: encodeLenField(6, newSubMenuBytes) }
                          : sf
                      )
                    );
                    cFields[sIdx] = { raw: encodeLenField(49399797, concatBytes(updatedSlr.map((x) => x.raw))) };
                    tFields[cIdx] = { raw: encodeLenField(4, concatBytes(cFields.map((x) => x.raw))) };
                    tsFields[tIdx] = { raw: encodeLenField(58174010, concatBytes(tFields.map((x) => x.raw))) };
                    scbrFields[i] = { raw: encodeLenField(1, concatBytes(tsFields.map((x) => x.raw))) };
                    f9Fields[scbrIdx] = { raw: encodeLenField(58173949, concatBytes(scbrFields.map((x) => x.raw))) };
                    const newF9Raw = encodeLenField(9, concatBytes(f9Fields.map((x) => x.raw)));
                    const outTop = topFields.map((tf, idx) => (idx === f9Idx ? newF9Raw : tf.raw));
                    return { bytes: concatBytes(outTop), changed: true };
                  }
                }
              }
              break;
            }
          }
        }
      } catch (e) {
        log("Home f9 patch error:", String(e));
      }
    }

    // 兜底：固定路径没找到标签栏时（如 iPad 双列布局、YouTube 调整了外层结构），在整份响应里搜索首页标签栏。
    // 只认含 New to you 胶囊的标签栏（该胶囊只在首页出现），避免误改频道页等其他页面的标签。
    if (!barFound) {
      try {
        const res = patchChipBarAnywhere(bodyBytes);
        if (res) {
          STATUS.bar = "已重排(兜底定位)";
          return { bytes: res, changed: true };
        }
      } catch (e) {
        log("Fallback chip bar search error:", String(e));
      }
    }

    // 若是上拉加载或点击胶囊触发的续接响应 (f10.49399797)，仅清理去广告残留的空壳与重复分割线
    const f10Idx = topFields.findIndex((f) => f.fn === 10 && f.wt === 2);
    if (f10Idx >= 0) {
      try {
        const f10Fields = parseFields(topFields[f10Idx].val);
        const slcIdx = f10Fields.findIndex((f) => f.fn === 49399797 && f.wt === 2);
        if (slcIdx >= 0) {
          const origSlc = parseFields(f10Fields[slcIdx].val);
          const cleanedSlc = cleanSectionListItems(origSlc);
          if (cleanedSlc.length !== origSlc.length) {
            STATUS.bar = "续页(已清理空壳)";
            f10Fields[slcIdx] = { raw: encodeLenField(49399797, concatBytes(cleanedSlc.map((x) => x.raw))) };
            const newF10Raw = encodeLenField(10, concatBytes(f10Fields.map((x) => x.raw)));
            const outTop = topFields.map((tf, idx) => (idx === f10Idx ? newF10Raw : tf.raw));
            return { bytes: concatBytes(outTop), changed: true };
          }
        }
      } catch (e) {
        log("Continuation f10 clean error:", String(e));
      }
    }

    return { bytes: bodyBytes, changed: false };
  }

  // ================= 默认开启原声字幕（来自双语字幕 v45 player-autocc） =================
// ---------------- 原声语言字幕轨智能选择算法 ----------------
function normalizeLang(code) {
	return String(code || "").trim().replaceAll("_", "-").toLowerCase();
}

function primarySubtag(code) {
	return normalizeLang(code).split("-")[0] || "";
}

function isChinesePrimary(code) {
	return CHINESE_PRIMARY_CODES.has(primarySubtag(code));
}

function isSimplifiedChineseCode(code) {
	const norm = normalizeLang(code);
	return norm === "zh-hans" || norm === "zh-cn" || norm === "zh-sg" || norm === "zh";
}

function isTraditionalChineseCode(code) {
	const norm = normalizeLang(code);
	return norm === "zh-hant" || norm === "zh-tw" || norm === "zh-hk" || norm === "zh-mo";
}

/**
 * 为给定的字幕轨道数组与当前音轨选择最佳默认字幕轨道索引
 * tracks: Array<{ languageCode: string, kind: string, vssId: string, nameText?: string }>
 * audioTrackId?: string (例如 "en.4", "ja.0", "zh-Hans.2")
 */
function selectBestOriginalTrackIndex(tracks, audioTrackId = "") {
	if (!Array.isArray(tracks) || tracks.length === 0) return -1;

	const enriched = tracks.map((t, idx) => {
		const lang = normalizeLang(t.languageCode);
		const primary = primarySubtag(lang);
		const vss = String(t.vssId || "").trim();
		const kind = String(t.kind || "").trim().toLowerCase();
		const isAsr = kind === "asr" || vss.toLowerCase().startsWith("a.");
		return { idx, lang, primary, isAsr };
	});

	// 1. 从 audioTrackId (如 "en.4") 或 ASR 自动语音识别轨反推视频真实原声语种
	let spokenLang = "";
	if (audioTrackId && typeof audioTrackId === "string") {
		const dot = audioTrackId.indexOf(".");
		const prefix = normalizeLang(dot > 0 ? audioTrackId.slice(0, dot) : audioTrackId);
		if (prefix && enriched.some((t) => t.primary === primarySubtag(prefix))) {
			spokenLang = prefix;
		}
	}
	if (!spokenLang) {
		const asrTrack = enriched.find((t) => t.isAsr && t.primary);
		if (asrTrack) spokenLang = asrTrack.lang;
	}

	if (spokenLang) {
		const spokenPrimary = primarySubtag(spokenLang);
		// 原声为中文：优先简中人工轨 -> 繁中人工轨 -> 中文 ASR 轨
		if (isChinesePrimary(spokenPrimary)) {
			const zhSimpManual = enriched.find((t) => !t.isAsr && isSimplifiedChineseCode(t.lang));
			if (zhSimpManual) return zhSimpManual.idx;
			const zhTradManual = enriched.find((t) => !t.isAsr && isTraditionalChineseCode(t.lang));
			if (zhTradManual) return zhTradManual.idx;
			const zhAnyManual = enriched.find((t) => !t.isAsr && isChinesePrimary(t.primary));
			if (zhAnyManual) return zhAnyManual.idx;
			const zhAsr = enriched.find((t) => isChinesePrimary(t.primary));
			if (zhAsr) return zhAsr.idx;
		} else {
			// 原声为外语（如 en / ja / ko / es）：优先同语种精确匹配人工轨 -> 同主语种人工轨 -> 同主语种 ASR 轨
			// 绝不误选创作者附带上传的单语 zh-Hans 轨，从而确保由 timedtext 稳定输出「原声+简中」双语字幕
			const exactManual = enriched.find((t) => !t.isAsr && t.lang === spokenLang);
			if (exactManual) return exactManual.idx;
			const primaryManual = enriched.find((t) => !t.isAsr && t.primary === spokenPrimary);
			if (primaryManual) return primaryManual.idx;
			const primaryAsr = enriched.find((t) => t.isAsr && t.primary === spokenPrimary);
			if (primaryAsr) return primaryAsr.idx;
		}
	}

	// 2. 无 audioTrackId 且无 ASR 轨（纯人工上传多语字幕视频）：
	// 若存在非中文外语轨，优先常见外语原声 (en -> ja -> ko -> 首条非中文轨)；仅当全部轨道均为中文时才选简中/繁中
	const nonChinese = enriched.filter((t) => t.primary && !isChinesePrimary(t.primary));
	if (nonChinese.length > 0) {
		for (const pref of ["en", "ja", "ko"]) {
			const hit = nonChinese.find((t) => t.primary === pref);
			if (hit) return hit.idx;
		}
		return nonChinese[0].idx;
	}

	const zhSimp = enriched.find((t) => isSimplifiedChineseCode(t.lang));
	if (zhSimp) return zhSimp.idx;
	return 0;
}

// ---------------- 请求侧补丁 (PlayerRequest & GetWatchRequest) ----------------
function patchContentPlaybackContextBinary(cpcBytes) {
	const fields = parseFields(cpcBytes);
	const keep = fields.filter((f) => f.fn !== 4 && f.fn !== 6 && f.fn !== 8 && f.fn !== 9).map((f) => f.raw);
	keep.push(
		encodeVarintField(4, 1),
		encodeVarintField(6, 1),
		encodeVarintField(8, 1),
		encodeVarintField(9, 1),
	);
	return concatBytes(keep);
}

function patchPlayerRequestBinary(reqBytes) {
	try {
		const top = parseFields(reqBytes);
		const f4Idx = top.findIndex((f) => f.fn === 4 && f.wt === 2);
		if (f4Idx < 0) return { bytes: reqBytes, changed: false };

		const pcFields = parseFields(top[f4Idx].val);
		const f1Idx = pcFields.findIndex((f) => f.fn === 1 && f.wt === 2);
		if (f1Idx < 0) return { bytes: reqBytes, changed: false };

		const newCpc = patchContentPlaybackContextBinary(pcFields[f1Idx].val);
		pcFields[f1Idx] = { raw: encodeLenField(1, newCpc) };
		const newPc = encodeLenField(4, concatBytes(pcFields.map((x) => x.raw)));
		const out = top.map((f, idx) => (idx === f4Idx ? newPc : f.raw));
		return { bytes: concatBytes(out), changed: true };
	} catch (_) {
		return { bytes: reqBytes, changed: false };
	}
}

function isValidYoutubeVideoIdBytes(u8) {
	if (!u8 || u8.length !== 11) return false;
	for (let i = 0; i < 11; i++) {
		const c = u8[i];
		const ok =
			(c >= 0x30 && c <= 0x39) || // 0-9
			(c >= 0x41 && c <= 0x5a) || // A-Z
			(c >= 0x61 && c <= 0x7a) || // a-z
			c === 0x2d ||               // -
			c === 0x5f;                 // _
		if (!ok) return false;
	}
	return true;
}

function patchGetWatchRequestBinary(reqBytes) {
	try {
		const top = parseFields(reqBytes);
		const f2Idx = top.findIndex((f) => f.fn === 2 && f.wt === 2);
		if (f2Idx < 0) return { bytes: reqBytes, changed: false };

		// 结构校验守卫：确认 field 2 确实是携带 11 位合法 videoId 的嵌套 PlayerRequest
		const innerFields = parseFields(top[f2Idx].val);
		const vidField = innerFields.find((f) => f.fn === 2 && f.wt === 2);
		if (!vidField || !isValidYoutubeVideoIdBytes(vidField.val)) {
			return { bytes: reqBytes, changed: false };
		}

		const patchedInner = patchPlayerRequestBinary(top[f2Idx].val);
		if (!patchedInner.changed) return { bytes: reqBytes, changed: false };

		const out = top.map((f, idx) => (idx === f2Idx ? encodeLenField(2, patchedInner.bytes) : f.raw));
		return { bytes: concatBytes(out), changed: true };
	} catch (_) {
		return { bytes: reqBytes, changed: false };
	}
}

function patchPlayerRequestJson(jsonStr) {
	try {
		const obj = JSON.parse(jsonStr);
		if (obj?.playbackContext?.contentPlaybackContext && typeof obj.playbackContext.contentPlaybackContext === "object") {
			obj.playbackContext.contentPlaybackContext.autoCaptionsDefaultOn = true;
			return { body: JSON.stringify(obj), changed: true };
		}
	} catch (_) {}
	return { body: jsonStr, changed: false };
}

// ---------------- 响应侧补丁 (PlayerResponse & GetWatchResponse) ----------------
function encodeTranslationLanguage(langCode, displayText) {
	const run = encodeStringField(1, displayText);
	const formattedStr = encodeLenField(1, run);
	return concatBytes([encodeStringField(1, langCode), encodeLenField(2, formattedStr)]);
}

function patchCaptionTrackBinary(ctBytes) {
	const fields = parseFields(ctBytes);
	let languageCode = "";
	let kind = "";
	let vssId = "";

	const outChunks = [];
	for (const f of fields) {
		if (f.fn === 3 && f.wt === 2) vssId = decodeUtf8(f.val);
		else if (f.fn === 4 && f.wt === 2) languageCode = decodeUtf8(f.val);
		else if (f.fn === 5 && f.wt === 2) kind = decodeUtf8(f.val);
		if (f.fn === 7) continue; // 重写 isTranslatable = true
		outChunks.push(f.raw);
	}
	outChunks.push(encodeVarintField(7, 1));
	return {
		meta: { languageCode, kind, vssId },
		bytes: concatBytes(outChunks),
	};
}

function parseAudioTrackIndices(fields) {
	const indices = [];
	for (const f of fields) {
		if (f.fn !== 2) continue;
		if (f.wt === 0) {
			indices.push(f.val);
		} else if (f.wt === 2) {
			let pos = 0;
			while (pos < f.val.length) {
				const v = readVarint(f.val, pos);
				indices.push(v.val);
				pos = v.pos;
			}
		}
	}
	return indices;
}

function patchAudioTrackBinary(atBytes, captionMetas) {
	const fields = parseFields(atBytes);
	let audioTrackId = "";
	for (const f of fields) {
		if (f.fn === 8 && f.wt === 2) {
			audioTrackId = decodeUtf8(f.val);
			break;
		}
	}

	const targetIdx = selectBestOriginalTrackIndex(captionMetas, audioTrackId);
	if (targetIdx < 0) return { bytes: atBytes, targetIdx: 0 };

	const indices = parseAudioTrackIndices(fields);
	if (!indices.includes(targetIdx)) {
		indices.push(targetIdx);
	}

	const outChunks = [];
	// 使用 unpacked varint 写入 field 2 (兼容 YouTube Protobuf2 AudioTrack 定义)
	for (const idxVal of indices) {
		outChunks.push(encodeVarintField(2, idxVal));
	}
	outChunks.push(encodeVarintField(3, targetIdx)); // defaultCaptionTrackIndex = targetIdx
	for (const f of fields) {
		if (f.fn === 2 || f.fn === 3 || f.fn === 5 || f.fn === 6 || f.fn === 11) continue;
		outChunks.push(f.raw);
	}
	outChunks.push(
		encodeVarintField(5, 2),  // visibility = ON (2)
		encodeVarintField(6, 1),  // hasDefaultTrack = true
		encodeVarintField(11, 3), // captionsInitialState = CAPTIONS_INITIAL_STATE_ON_REQUIRED (3)
	);
	return { bytes: concatBytes(outChunks), targetIdx };
}

function buildSynthesizedAudioTrack(targetIdx) {
	return concatBytes([
		encodeVarintField(2, targetIdx),
		encodeVarintField(3, targetIdx),
		encodeVarintField(5, 2),
		encodeVarintField(6, 1),
		encodeVarintField(11, 3),
	]);
}

function patchTracklistRendererBinary(tlrBytes) {
	const fields = parseFields(tlrBytes);
	const captionMetas = [];
	const patchedCaptionRaws = [];
	const origAudioFields = [];
	const existingTransLangs = [];
	const existingTransCodes = new Set();
	let defaultAudioIdx = null;
	const unknownOtherRaws = [];

	for (const f of fields) {
		if (f.fn === 1 && f.wt === 2) {
			const patched = patchCaptionTrackBinary(f.val);
			captionMetas.push(patched.meta);
			patchedCaptionRaws.push(encodeLenField(1, patched.bytes));
		} else if (f.fn === 2 && f.wt === 2) {
			origAudioFields.push(f.val);
		} else if (f.fn === 3 && f.wt === 2) {
			existingTransLangs.push(f.raw);
			try {
				const tf = parseFields(f.val);
				const lc = tf.find((x) => x.fn === 1 && x.wt === 2);
				if (lc) existingTransCodes.add(normalizeLang(decodeUtf8(lc.val)));
			} catch (_) {}
		} else if (f.fn === 4 && f.wt === 0) {
			defaultAudioIdx = f.val;
		} else if (f.fn === 6) {
			// defaultCaptionTrackIndex 在下方统一写入
			continue;
		} else {
			unknownOtherRaws.push(f.raw);
		}
	}

	if (captionMetas.length === 0) {
		return { bytes: tlrBytes, changed: false };
	}

	const globalTargetIdx = selectBestOriginalTrackIndex(captionMetas, "");
	const patchedAudioRaws = [];
	let primaryTargetIdx = globalTargetIdx;

	if (origAudioFields.length > 0) {
		const activeAudioPos =
			defaultAudioIdx !== null && defaultAudioIdx >= 0 && defaultAudioIdx < origAudioFields.length
				? defaultAudioIdx
				: 0;
		for (let i = 0; i < origAudioFields.length; i++) {
			const pAudio = patchAudioTrackBinary(origAudioFields[i], captionMetas);
			if (i === activeAudioPos) primaryTargetIdx = pAudio.targetIdx;
			patchedAudioRaws.push(encodeLenField(2, pAudio.bytes));
		}
	} else {
		// 若服务端未下发 audioTracks，合成一条默认开启的 AudioTrack 并设 defaultAudioTrackIndex = 0
		patchedAudioRaws.push(encodeLenField(2, buildSynthesizedAudioTrack(globalTargetIdx)));
		defaultAudioIdx = 0;
	}

	// 确保翻译菜单中至少包含简体中文与常用语言
	for (const [code, label] of DEFAULT_TRANSLATION_LANGUAGES) {
		if (!existingTransCodes.has(normalizeLang(code))) {
			existingTransLangs.push(encodeLenField(3, encodeTranslationLanguage(code, label)));
		}
	}

	const outChunks = [
		...patchedCaptionRaws,
		...patchedAudioRaws,
		...existingTransLangs,
	];
	if (defaultAudioIdx !== null) {
		outChunks.push(encodeVarintField(4, defaultAudioIdx));
	}
	outChunks.push(encodeVarintField(6, primaryTargetIdx));
	for (const unk of unknownOtherRaws) outChunks.push(unk);

	return { bytes: concatBytes(outChunks), changed: true };
}

function patchPlayerResponseBinary(playerBytes) {
	try {
		const top = parseFields(playerBytes);
		const f10Idx = top.findIndex((f) => f.fn === 10 && f.wt === 2);
		if (f10Idx < 0) return { bytes: playerBytes, changed: false };

		const capFields = parseFields(top[f10Idx].val);
		const tlrIdx = capFields.findIndex((f) => f.fn === 51621377 && f.wt === 2);
		if (tlrIdx < 0) return { bytes: playerBytes, changed: false };

		const patchedTlr = patchTracklistRendererBinary(capFields[tlrIdx].val);
		if (!patchedTlr.changed) return { bytes: playerBytes, changed: false };

		capFields[tlrIdx] = { raw: encodeLenField(51621377, patchedTlr.bytes) };
		const newF10 = encodeLenField(10, concatBytes(capFields.map((x) => x.raw)));
		const out = top.map((f, idx) => (idx === f10Idx ? newF10 : f.raw));
		return { bytes: concatBytes(out), changed: true };
	} catch (_) {
		return { bytes: playerBytes, changed: false };
	}
}

function patchGetWatchResponseBinary(watchBytes) {
	try {
		const top = parseFields(watchBytes);
		let anyChanged = false;
		const out = [];

		// 完整遍历 StreamingWatchResponse 的所有 contents (field 1) 分块
		for (const f of top) {
			if (f.fn === 1 && f.wt === 2) {
				try {
					const cFields = parseFields(f.val);
					let chunkChanged = false;
					const newCFields = cFields.map((cf) => {
						if (cf.fn === 2 && cf.wt === 2) {
							const pRes = patchPlayerResponseBinary(cf.val);
							if (pRes.changed) {
								chunkChanged = true;
								anyChanged = true;
								return encodeLenField(2, pRes.bytes);
							}
						}
						return cf.raw;
					});
					if (chunkChanged) {
						out.push(encodeLenField(1, concatBytes(newCFields)));
						continue;
					}
				} catch (_) {}
			}
			out.push(f.raw);
		}
		return anyChanged ? { bytes: concatBytes(out), changed: true } : { bytes: watchBytes, changed: false };
	} catch (_) {
		return { bytes: watchBytes, changed: false };
	}
}

  // ================= v2 本地去广告（与 Maasea youtube.response.js 判定规则一致，纯字节级实现） =================
  // Maasea 在 browse / next / get_watch 中对信息流做的事：遍历所有 richItemContents 列表，删除广告条目。
  // 判定规则（照搬 Maasea 的 Li / Ei / Fi / Ui / ni）：
  //   条目里若有「未知渲染器」字段：按字段号查缓存（白名单保留 / 黑名单删除）；未缓存时看其数据是否 ≥1000 字节且含 "pagead"，并写入缓存。
  //   否则看布局名 eml：白名单保留；黑名单或含 shorts（shorts_pivot_item 除外）删除；未缓存时看 videoContent 的未知字段是否含 "pagead"，并写入缓存。
  // 缓存与 Maasea 共用同一个键 YouTubeAdvertiseInfo（同格式、同版本号），判定结果与 Maasea 保持一致。
  const AD_CACHE_KEY = "YouTubeAdvertiseInfo";
  const AD_CACHE_VERSION = "1.0";

  function loadAdCache() {
    const fresh = () => ({ whiteNo: [], blackNo: [], whiteEml: [], blackEml: ["inline_injection_entrypoint_layout.eml"], dirty: false });
    try {
      const raw = typeof $persistentStore !== "undefined" ? $persistentStore.read(AD_CACHE_KEY) : null;
      if (!raw) return fresh();
      const j = JSON.parse(raw);
      if (!j || j.version !== AD_CACHE_VERSION) return fresh();
      return {
        whiteNo: Array.isArray(j.whiteNo) ? j.whiteNo : [],
        blackNo: Array.isArray(j.blackNo) ? j.blackNo : [],
        whiteEml: Array.isArray(j.whiteEml) ? j.whiteEml : [],
        blackEml: Array.isArray(j.blackEml) ? j.blackEml : [],
        dirty: false,
      };
    } catch (_) {
      return fresh();
    }
  }

  function saveAdCache(cache) {
    if (!cache || !cache.dirty) return;
    try {
      if (typeof $persistentStore === "undefined") return;
      $persistentStore.write(
        JSON.stringify({
          version: AD_CACHE_VERSION,
          whiteNo: cache.whiteNo,
          blackNo: cache.blackNo,
          whiteEml: cache.whiteEml,
          blackEml: cache.blackEml,
        }),
        AD_CACHE_KEY
      );
    } catch (_) {}
  }

  // Maasea ni()：数据 ≥1000 字节且包含 "pagead"（Boyer-Moore-Horspool）
  const PAGEAD = [112, 97, 103, 101, 97, 100];
  const PAGEAD_SKIP = (() => {
    const t = new Int32Array(256).fill(PAGEAD.length + 1);
    for (let c = 0; c < PAGEAD.length; c++) t[PAGEAD[c]] = PAGEAD.length - c;
    return t;
  })();
  function hasPagead(data) {
    if (!data || data.length < 1000) return false;
    const n = data.length;
    const m = PAGEAD.length;
    let r = 0;
    while (r <= n - m) {
      if (
        data[r] === 112 && data[r + 1] === 97 && data[r + 2] === 103 &&
        data[r + 3] === 101 && data[r + 4] === 97 && data[r + 5] === 100
      ) return true;
      r += PAGEAD_SKIP[data[r + m]] || m + 1;
    }
    return false;
  }

  // protobuf-ts 记录未知字段时，data = 标签之后的全部字节（长度型字段含长度前缀）
  function unknownFieldData(f) {
    const tagEnd = readVarint(f.raw, 0).pos;
    return f.raw.subarray(tagEnd);
  }

  function subFields(fieldsList, fn) {
    const out = [];
    for (let i = 0; i < fieldsList.length; i++) {
      const f = fieldsList[i];
      if (f.fn === fn && f.wt === 2) out.push(f.val);
    }
    return out;
  }

  // 把同一字段号的多段嵌套消息合并成一个字段列表（模拟 protobuf-ts 的消息合并）
  function mergedChildren(parentFieldLists, fn) {
    const out = [];
    for (const fl of parentFieldLists) {
      for (const v of subFields(fl, fn)) {
        try {
          out.push(parseFields(v));
        } catch (_) {}
      }
    }
    return out;
  }

  // Maasea Ei()
  function classifyByFieldNo(no, data, cache) {
    if (cache.whiteNo.includes(no)) return false;
    if (cache.blackNo.includes(no)) return true;
    const isAd = hasPagead(data);
    if (isAd) cache.blackNo.push(no);
    else cache.whiteNo.push(no);
    cache.dirty = true;
    return isAd;
  }

  // Maasea Fi()：RichItemContent.153515154(ElementRenderer).172660663(VideoRendererContent)，取带 renderInfo 的那一层
  function classifyByLayout(itemFields, cache) {
    const elementRenderers = mergedChildren([itemFields], 153515154);
    const vrcs = mergedChildren(elementRenderers, 172660663);
    if (vrcs.length === 0) return false;
    if (subFields([].concat(...vrcs), 2).length === 0) return false; // 没有 renderInfo：Maasea 找不到目标，保留
    const renderInfos = mergedChildren(vrcs, 2);
    const layouts = mergedChildren(renderInfos, 183314536);
    let emlFull = "";
    for (const lf of layouts) {
      for (const f of lf) if (f.fn === 1 && f.wt === 2) emlFull = decodeUtf8(f.val); // 标量字段后者覆盖前者
    }
    const eml = emlFull.split("|")[0] || "";
    if (cache.whiteEml.includes(eml)) return false;
    if (cache.blackEml.includes(eml) || /shorts(?!_pivot_item)/.test(eml)) return true;
    const videoInfos = mergedChildren(vrcs, 1);
    const videoContexts = mergedChildren(videoInfos, 168777401);
    const videoContents = mergedChildren(videoContexts, 5);
    if (videoContents.length === 0) return false;
    let isAd = false;
    for (const vc of videoContents) {
      for (const f of vc) {
        if (f.fn === 465160965) continue;
        if (hasPagead(unknownFieldData(f))) {
          isAd = true;
          break;
        }
      }
      if (isAd) break;
    }
    if (isAd) cache.blackEml.push(eml);
    else cache.whiteEml.push(eml);
    cache.dirty = true;
    return isAd;
  }

  // Maasea Li()
  function isAdRichItem(itemBytes, cache) {
    let fields;
    try {
      fields = parseFields(itemBytes);
    } catch (_) {
      return false;
    }
    for (let i = 0; i < fields.length; i++) {
      if (fields[i].fn !== 153515154) {
        return classifyByFieldNo(fields[i].fn, unknownFieldData(fields[i]), cache);
      }
    }
    return classifyByLayout(fields, cache);
  }

  // 只沿 Maasea 声明过的消息字段向下走（与 protobuf-ts 解码后能遍历到的范围一致）
  const FEED_SCHEMA = {
    Browse: { 9: "Content", 10: "Content" },
    Next: { 7: "NextContent", 8: "Content" },
    NextContent: { 51779735: "NextResult" },
    NextResult: { 1: "Content" },
    Content: { 58173949: "SingleColumn", 49399797: "SectionList" },
    SingleColumn: { 1: "TabSupported" },
    TabSupported: { 58174010: "Tab" },
    Tab: { 4: "Content" },
    SectionList: { 1: "SectionSupported" },
    SectionSupported: { 50195462: "ItemSection", 51845067: "Shelf" },
    ItemSection: { 1: "#ITEMS" },
    Shelf: { 5: "RichSection" },
    RichSection: { 51431404: "ReelShelf" },
    ReelShelf: { 1: "#ITEMS" },
  };

  // 只记录要拼接的片段（不在每一层整块复制），最外层一次性生成结果，避免在 Surge 进程里产生大块临时内存
  function ropeLenField(fn, rope) {
    const tag = encodeVarint(fn * 8 + 2);
    const len = encodeVarint(rope.len);
    const chunks = [tag, len];
    for (let i = 0; i < rope.chunks.length; i++) chunks.push(rope.chunks[i]);
    return { chunks, len: tag.length + len.length + rope.len };
  }
  function ropeJoin(parts) {
    const chunks = [];
    let len = 0;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (p instanceof Uint8Array) {
        chunks.push(p);
        len += p.length;
      } else {
        for (let j = 0; j < p.chunks.length; j++) chunks.push(p.chunks[j]);
        len += p.len;
      }
    }
    return { chunks, len };
  }
  function ropeFlatten(rope) {
    const out = new Uint8Array(rope.len);
    let off = 0;
    for (let i = 0; i < rope.chunks.length; i++) {
      out.set(rope.chunks[i], off);
      off += rope.chunks[i].length;
    }
    return out;
  }

  // 返回 rope（有改动）或 null（无改动）
  function filterFeedMsg(buf, type, ctx, depth) {
    if (depth > 48) return null;
    const map = FEED_SCHEMA[type];
    if (!map) return null;
    let fields;
    try {
      fields = parseFields(buf);
    } catch (_) {
      return null;
    }
    let changed = false;
    const out = new Array(fields.length);
    // 从后往前处理：与 Maasea 逐项倒序删除、深度优先后进先出的缓存写入顺序一致
    for (let i = fields.length - 1; i >= 0; i--) {
      const f = fields[i];
      const child = f.wt === 2 ? map[f.fn] : undefined;
      if (child === "#ITEMS") {
        if (isAdRichItem(f.val, ctx.cache)) {
          out[i] = null;
          ctx.removed++;
          changed = true;
        } else {
          out[i] = f.raw;
        }
        continue;
      }
      if (child) {
        const sub = filterFeedMsg(f.val, child, ctx, depth + 1);
        if (sub) {
          out[i] = ropeLenField(f.fn, sub);
          changed = true;
          continue;
        }
      }
      out[i] = f.raw;
    }
    if (!changed) return null;
    const kept = [];
    for (let i = 0; i < out.length; i++) if (out[i]) kept.push(out[i]);
    return ropeJoin(kept);
  }

  // ================= v2 播放页：去播放器广告 + 后台播放 + 画中画（与 Maasea Ni / Si 一致） =================
  // PlayabilityStatus.21 = { 151635310: { active:true, f8:1 } }；PlayabilityStatus.11 = { 64657230: { active:true } }
  const PIP_FIELD = encodeLenField(21, encodeLenField(151635310, new Uint8Array([0x08, 0x01, 0x40, 0x01])));
  const BG_FIELD = encodeLenField(11, encodeLenField(64657230, new Uint8Array([0x08, 0x01])));

  function patchPlayerAds(playerBytes, ctx) {
    const fields = parseFields(playerBytes);
    const out = [];
    let changed = false;
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (f.fn === 7 || f.fn === 68) {
        // adPlacements / adSlots 全部清空
        changed = true;
        ctx.playerAds++;
        continue;
      }
      if (f.fn === 9 && f.wt === 2) {
        // 删除 playbackTracking.pageadViewthroughconversion
        const sub = parseFields(f.val);
        const kept = sub.filter((x) => x.fn !== 18);
        if (kept.length !== sub.length) {
          out.push(encodeLenField(9, concatBytes(kept.map((x) => x.raw))));
          changed = true;
          continue;
        }
      }
      if (f.fn === 2 && f.wt === 2) {
        // playabilityStatus：替换画中画与后台播放能力
        const sub = parseFields(f.val).filter((x) => x.fn !== 21 && x.fn !== 11);
        const chunks = sub.map((x) => x.raw);
        chunks.push(PIP_FIELD, BG_FIELD);
        out.push(encodeLenField(2, concatBytes(chunks)));
        changed = true;
        ctx.unlocked = true;
        continue;
      }
      out.push(f.raw);
    }
    return changed ? concatBytes(out) : null;
  }

  function processPlayer(playerBytes, ctx) {
    let bytes = playerBytes;
    let changed = false;
    if (CFG.adBlock) {
      const r = patchPlayerAds(bytes, ctx);
      if (r) {
        bytes = r;
        changed = true;
      }
    }
    if (CFG.autoCC) {
      const c = patchPlayerResponseBinary(bytes);
      if (c.changed) {
        bytes = c.bytes;
        changed = true;
        ctx.cc = true;
      }
    }
    return changed ? bytes : null;
  }

  function processWatch(watchBytes, ctx) {
    const top = parseFields(watchBytes);
    let changed = false;
    const out = [];
    for (let i = 0; i < top.length; i++) {
      const f = top[i];
      if (f.fn !== 1 || f.wt !== 2) {
        out.push(f.raw);
        continue;
      }
      let cFields;
      try {
        cFields = parseFields(f.val);
      } catch (_) {
        out.push(f.raw);
        continue;
      }
      let chunkChanged = false;
      const newC = cFields.map((cf) => {
        if (cf.wt !== 2) return cf.raw;
        if (cf.fn === 2) {
          const p = processPlayer(cf.val, ctx);
          if (p) {
            chunkChanged = true;
            return encodeLenField(2, p);
          }
        } else if (cf.fn === 3 && CFG.adBlock) {
          const n = filterFeedMsg(cf.val, "Next", ctx, 0);
          if (n) {
            chunkChanged = true;
            return ropeLenField(3, n);
          }
        }
        return cf.raw;
      });
      if (chunkChanged) {
        changed = true;
        out.push(ropeLenField(1, ropeJoin(newC)));
      } else {
        out.push(f.raw);
      }
    }
    return changed ? ropeFlatten(ropeJoin(out)) : null;
  }

  // ================= v3 精简起播：get_watch 请求去掉第 3 部分（推荐列表/评论请求） =================
  // App 自己也会发只含 1(设备信息)+2(播放请求) 的 get_watch，服务器只回播放信息；这里把正式起播请求也变成这样。
  // 安全条件：field 2 是带 11 位 videoId 的播放请求，field 3 也指向同一个 videoId，才去掉 field 3。
  function stripWatchNextRequest(reqBytes) {
    let top;
    try {
      top = parseFields(reqBytes);
    } catch (_) {
      return null;
    }
    const pr = top.find((f) => f.fn === 2 && f.wt === 2);
    const nx = top.filter((f) => f.fn === 3 && f.wt === 2);
    if (!pr || nx.length === 0) return null;
    let vid = null;
    let nextVid = null;
    try {
      const v = parseFields(pr.val).find((f) => f.fn === 2 && f.wt === 2);
      if (v && isValidYoutubeVideoIdBytes(v.val)) vid = decodeUtf8(v.val);
      for (const n of nx) {
        const nv = parseFields(n.val).find((f) => f.fn === 2 && f.wt === 2);
        if (nv) nextVid = decodeUtf8(nv.val);
      }
    } catch (_) {
      return null;
    }
    if (!vid || vid !== nextVid) return null;
    return concatBytes(top.filter((f) => !(f.fn === 3 && f.wt === 2)).map((f) => f.raw));
  }

  // ================= v10：接管 Maasea Enhance 的其余页面（next / search / guide / Shorts） =================
  // 搜索结果：Search.4 = Content（与首页相同），Search.7 = 续页命令 { 50195462 ItemSection, 49399797 SectionList }
  FEED_SCHEMA.Search = { 4: "Content", 7: "SearchCommand" };
  FEED_SCHEMA.SearchCommand = { 50195462: "ItemSection", 49399797: "SectionList" };
  // 播放结束画面（Next.14）：78882851 → 3 → 29209665 → 2 条目；手机上这里也夹着「Sponsored」卡片（Maasea 不处理这一块）
  FEED_SCHEMA.Next[14] = "EndScreen";
  FEED_SCHEMA.EndScreen = { 78882851: "EndScreenRenderer" };
  FEED_SCHEMA.EndScreenRenderer = { 3: "EndScreenList" };
  FEED_SCHEMA.EndScreenList = { 29209665: "EndScreenSection" };
  FEED_SCHEMA.EndScreenSection = { 2: "#ITEMS" };

  // 逐层改写：只改 fnSet 里的长度字段，edit 返回新字节 / null（不变）/ false（整条删除）
  function rewriteFields(buf, fnSet, edit) {
    let fields;
    try {
      fields = parseFields(buf);
    } catch (_) {
      return null;
    }
    let changed = false;
    const out = [];
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (f.wt === 2 && fnSet[f.fn]) {
        const r = edit(f.val);
        if (r === false) {
          changed = true;
          continue;
        }
        if (r) {
          out.push(encodeLenField(f.fn, r));
          changed = true;
          continue;
        }
      }
      out.push(f.raw);
    }
    return changed ? concatBytes(out) : null;
  }
  function firstLen(buf, fn) {
    try {
      const f = parseFields(buf).find((x) => x.fn === fn && x.wt === 2);
      return f ? f.val : null;
    } catch (_) {
      return null;
    }
  }

  // 底栏（guide）：Guide{4 labelItems, 6 iconItems} → Item.117866661 guideSectionRenderer → 1 rendererItems
  // rendererItem 的 browseId：先看 iconRender(318370163)，再看 labelRender(117501096)，与 Maasea $i 一致
  function guideItemBrowseId(item) {
    const r = firstLen(item, 318370163) || firstLen(item, 117501096);
    const id = r ? firstLen(r, 1) : null;
    return id ? decodeUtf8(id) : null;
  }
  function processGuide(buf, ctx) {
    const block = { SPunlimited: true };
    if (CFG.blockUpload) block.FEuploads = true;
    if (CFG.blockImmersive) block.FEmusic_immersive = true;
    if (CFG.blockShorts) block.FEshorts = true;
    return rewriteFields(buf, { 4: 1, 6: 1 }, (item) =>
      rewriteFields(item, { 117866661: 1 }, (section) =>
        rewriteFields(section, { 1: 1 }, (ri) => {
          const id = guideItemBrowseId(ri);
          if (id && block[id]) {
            ctx.guideRemoved = (ctx.guideRemoved || 0) + 1;
            return false;
          }
          return null;
        })
      )
    );
  }

  // Shorts 连播（reel_watch_sequence）：Shorts.2 entries → 1 command → 139608561 reelWatchEndpoint → 16 adClientParams → 1 isAd
  function isReelAd(entry) {
    const cmd = firstLen(entry, 1);
    const ep = cmd ? firstLen(cmd, 139608561) : null;
    const ad = ep ? firstLen(ep, 16) : null;
    if (!ad) return false;
    try {
      const f = parseFields(ad).find((x) => x.fn === 1 && x.wt === 0);
      return !!(f && f.val);
    } catch (_) {
      return false;
    }
  }
  function processReel(buf, ctx) {
    return rewriteFields(buf, { 2: 1 }, (entry) => {
      if (isReelAd(entry)) {
        ctx.removed++;
        return false;
      }
      return null;
    });
  }

  // ================= 首页 Sponsored 广告补丁（并入自 YouTube-ADBlock-on-Feed v9） =================
  // 在 browse 返回里动态找到 49399797 信息流容器（前 8 层），按广告特征
  // （aboutthisad / pagead / doubleclick）删除整张广告卡片、广告空壳和紧跟的分隔线。
  // v12 额外保护：一个条目里有 3 个以上不同视频的缩略图，说明是整组正常视频，不删。
  // v13 提速：先用原生字符串搜索一次找出所有特征的位置，之后只查位置，不再逐字节反复扫；判断规则不变。
  const FEEDAD = (() => {
    const TARGET = 49399797;
    const MAX_SEARCH_DEPTH = 8;
    function ascii(s) { const o = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) o[i] = s.charCodeAt(i) & 255; return o; }
    const aboutBytes = ascii("www.youtube.com/aboutthisad");
    const oldBytes = ["googleadservices.com/pagead/aclk", "www.youtube.com/pagead/adview", "www.youtube.com/pagead/interaction"].map(ascii);
    const broadBytes = ["www.youtube.com/pagead/", "googleads.g.doubleclick.net/pagead/", "yt3.ggpht.com/proxy"].map(ascii);
    const tinyLayoutBytes = ascii("video_display_button_group_layout.eml-fe");
    const prominenceBytes = ascii("home_vertical_feed_prominence_group_key");
    const dividerBytes = ascii("cell_divider.eml-fe");
    const normalThumbBytes = ascii("i.ytimg.com/vi/");
    function readVarint(a, i, end) { let v = 0, shift = 0; while (i < end && shift < 56) { const c = a[i++]; v += (c & 127) * Math.pow(2, shift); if (c < 128) return [v, i]; shift += 7; } throw new Error("bad varint"); }
    function varintBytes(v) { const r = []; while (v >= 128) { r.push((v % 128) | 128); v = Math.floor(v / 128); } r.push(v); return new Uint8Array(r); }
    // 特征 -> 在整段数据里出现的位置（升序）
    const NEEDLES = [aboutBytes].concat(oldBytes, broadBytes, [tinyLayoutBytes, prominenceBytes, dividerBytes, normalThumbBytes]);
    const NEEDLE_TEXT = NEEDLES.map((n) => String.fromCharCode.apply(null, n));
    const MARKERS = [aboutBytes].concat(oldBytes, broadBytes, [tinyLayoutBytes]);
    const WINDOW = 65536, CHUNK = 8192, OVERLAP = 64;
    let POS = [];
    function buildIndex(a) {
      POS = NEEDLES.map(() => []);
      for (let w = 0; w < a.length; w += WINDOW) {
        const end = Math.min(a.length, w + WINDOW + OVERLAP);
        let t = "";
        for (let c = w; c < end; c += CHUNK) t += String.fromCharCode.apply(null, a.subarray(c, Math.min(end, c + CHUNK)));
        for (let k = 0; k < NEEDLE_TEXT.length; k++) {
          let i = t.indexOf(NEEDLE_TEXT[k]);
          while (i >= 0 && i < WINDOW) { POS[k].push(w + i); i = t.indexOf(NEEDLE_TEXT[k], i + 1); }
        }
      }
    }
    function indexOfRange(a, s, e, n, from) {
      const start = from === undefined ? s : from, p = POS[NEEDLES.indexOf(n)];
      let lo = 0, hi = p.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (p[m] < start) lo = m + 1; else hi = m; }
      return lo < p.length && p[lo] + n.length <= e ? p[lo] : -1;
    }
    function containsRange(a, s, e, n) { return indexOfRange(a, s, e, n) >= 0; }
    // 没有任何广告特征的分支不可能被改动，不用往里拆
    function hasMarker(a, s, e) { for (const n of MARKERS) if (containsRange(a, s, e, n)) return true; return false; }
    function distinctVideos(a, s, e, limit) {
      const seen = {};
      let n = 0, p = s;
      while (n < limit) {
        const i = indexOfRange(a, s, e, normalThumbBytes, p);
        if (i < 0) break;
        let id = "";
        for (let k = i + normalThumbBytes.length; k < e && k < i + normalThumbBytes.length + 11; k++) id += String.fromCharCode(a[k]);
        if (!seen[id]) { seen[id] = 1; n++; }
        p = i + normalThumbBytes.length;
      }
      return n;
    }
    function adEvidence(a, s, e) {
      if (containsRange(a, s, e, aboutBytes)) return { ad: true };
      let hits = 0;
      for (const n of oldBytes) if (containsRange(a, s, e, n)) hits++;
      for (const n of broadBytes) if (containsRange(a, s, e, n)) hits++;
      return { ad: hits >= 2 };
    }
    function parseFieldsAt(a, s, e) {
      const f = []; let i = s;
      try {
        while (i < e) {
          const fs = i, kv = readVarint(a, i, e), key = kv[0], ke = kv[1], no = Math.floor(key / 8), wt = key & 7;
          if (!no || [0, 1, 2, 5].indexOf(wt) < 0) return null;
          let ps = ke, pe, fe;
          if (wt === 0) { const q = readVarint(a, ke, e); pe = fe = q[1]; }
          else if (wt === 1) pe = fe = ke + 8;
          else if (wt === 5) pe = fe = ke + 4;
          else { const q = readVarint(a, ke, e); ps = q[1]; pe = ps + q[0]; fe = pe; }
          if (fe > e) return null;
          f.push({ no, wt, start: fs, keyEnd: ke, ps, pe, end: fe });
          i = fe;
        }
        return i === e ? f : null;
      } catch (_) { return null; }
    }
    const rangeSeg = (s, e) => ({ s, e }), bytesSeg = (b) => ({ b }), segLen = (x) => (x.b ? x.b.length : x.e - x.s);
    function totalLen(s) { let n = 0; for (const x of s) n += segLen(x); return n; }
    function emit(a, segs, len) { const o = new Uint8Array(len); let p = 0; for (const x of segs) { if (x.b) { o.set(x.b, p); p += x.b.length; } else { o.set(a.subarray(x.s, x.e), p); p += x.e - x.s; } } return o; }
    function isShell(a, x) { const z = x.pe - x.ps; if (x.no !== 1 || z > 8192 || containsRange(a, x.ps, x.pe, normalThumbBytes)) return false; return containsRange(a, x.ps, x.pe, tinyLayoutBytes) && containsRange(a, x.ps, x.pe, prominenceBytes); }
    function rewriteFeedContainer(a, s, e) {
      const f = parseFieldsAt(a, s, e); if (!f) return null;
      const drop = {}; let ads = 0, shells = 0, dividers = 0;
      for (let i = 0; i < f.length; i++) {
        const x = f[i]; if (x.wt !== 2) continue;
        if ((x.no === 1 || x.no === 32) && adEvidence(a, x.ps, x.pe).ad && distinctVideos(a, x.ps, x.pe, 3) < 3) { drop[i] = true; ads++; continue; }
        if (isShell(a, x)) { drop[i] = true; shells++; }
      }
      for (let i = 0; i < f.length; i++) { if (drop[i]) continue; const x = f[i]; if (x.wt === 2 && x.no === 1 && x.pe - x.ps <= 3000 && containsRange(a, x.ps, x.pe, dividerBytes) && drop[i - 1]) { drop[i] = true; dividers++; } }
      if (!ads && !shells) return { changed: false, segs: [rangeSeg(s, e)], len: e - s, ads: 0, shells: 0, dividers: 0 };
      const segs = []; for (let i = 0; i < f.length; i++) if (!drop[i]) segs.push(rangeSeg(f[i].start, f[i].end));
      return { changed: true, segs, len: totalLen(segs), ads, shells, dividers };
    }
    function rewriteSearch(a, s, e, d) {
      const f = parseFieldsAt(a, s, e); if (!f) return null;
      let changed = false, ads = 0, shells = 0, dividers = 0; const segs = [];
      for (const x of f) {
        let child = null;
        if (x.wt === 2 && x.no === TARGET && hasMarker(a, x.ps, x.pe)) child = rewriteFeedContainer(a, x.ps, x.pe);
        else if (x.wt === 2 && d < MAX_SEARCH_DEPTH && x.pe - x.ps > 2 && hasMarker(a, x.ps, x.pe)) child = rewriteSearch(a, x.ps, x.pe, d + 1);
        if (child && child.changed) { segs.push(rangeSeg(x.start, x.keyEnd), bytesSeg(varintBytes(child.len)), ...child.segs); changed = true; ads += child.ads; shells += child.shells; dividers += child.dividers; }
        else segs.push(rangeSeg(x.start, x.end));
      }
      return { changed, segs, len: totalLen(segs), ads, shells, dividers };
    }
    return function stripSponsoredFeed(bytes) {
      buildIndex(bytes);
      // 快速路径：整段数据里一个广告特征都没有，直接跳过
      if (!containsRange(bytes, 0, bytes.length, aboutBytes) && !containsRange(bytes, 0, bytes.length, broadBytes[0]) && !containsRange(bytes, 0, bytes.length, broadBytes[1]) && !containsRange(bytes, 0, bytes.length, tinyLayoutBytes)) return null;
      const plan = rewriteSearch(bytes, 0, bytes.length, 0);
      if (!plan || !plan.changed) return null;
      return { bytes: emit(bytes, plan.segs, plan.len), ads: plan.ads, shells: plan.shells };
    };
  })();


  // ================= 分流 =================
  // ---------- v5 调试诊断（仅「启用调试模式」=true 时生效） ----------
  const DIAG_KEY = "yt_chipbar_diag_v5";
  function describeValue(v) {
    if (v === undefined) return "undefined";
    if (v === null) return "null";
    if (typeof v === "string") return "string(" + v.length + ")";
    let s = Object.prototype.toString.call(v);
    const n = typeof v.byteLength === "number" ? v.byteLength : typeof v.length === "number" ? v.length : "?";
    s += "(" + n + ")";
    if (v instanceof Uint8Array) s += ":U8";
    if (v instanceof ArrayBuffer) s += ":AB";
    return s;
  }
  function saveDiag(entry) {
    try {
      let arr = [];
      const raw = $persistentStore.read(DIAG_KEY);
      if (raw) arr = JSON.parse(raw) || [];
      arr.push(entry);
      if (arr.length > 20) arr = arr.slice(arr.length - 20);
      $persistentStore.write(JSON.stringify(arr), DIAG_KEY);
    } catch (_) {}
  }
  function findDiag(url) {
    try {
      const arr = JSON.parse($persistentStore.read(DIAG_KEY) || "[]");
      for (let i = arr.length - 1; i >= 0; i--) if (arr[i].url === url) return arr[i];
    } catch (_) {}
    return null;
  }

  // 调试测试：把请求 context.client.hl（1.1.1）改成指定语言
  function setClientLanguage(reqBytes, hl) {
    const top = parseFields(reqBytes);
    let done = false;
    const out = top.map((f) => {
      if (done || f.fn !== 1 || f.wt !== 2) return f.raw;
      const ctxFields = parseFields(f.val);
      const newCtx = ctxFields.map((c) => {
        if (done || c.fn !== 1 || c.wt !== 2) return c.raw;
        const cli = parseFields(c.val);
        const newCli = cli.map((x) => {
          if (!done && x.fn === 1 && x.wt === 2) {
            done = true;
            return encodeStringField(1, hl);
          }
          return x.raw;
        });
        return encodeLenField(1, concatBytes(newCli));
      });
      return encodeLenField(1, concatBytes(newCtx));
    });
    return done ? concatBytes(out) : null;
  }
  function countAscii(buf, word) {
    const needle = encodeUtf8(word);
    let n = 0;
    outer: for (let i = 0; i + needle.length <= buf.length; i++) {
      for (let j = 0; j < needle.length; j++) if (buf[i + j] !== needle[j]) continue outer;
      n++;
    }
    return n;
  }
  function appendDiagField(bytes, obj) {
    let s = "";
    try {
      s = JSON.stringify(obj);
    } catch (e) {
      s = "diag-stringify-error";
    }
    return concatBytes([bytes, encodeLenField(99999, encodeUtf8(s))]);
  }

  // 读取二进制 body：兼容 Uint8Array / bodyBytes / ArrayBuffer
  function readBodyBytes(obj) {
    if (!obj) return null;
    const keys = ["body", "bodyBytes"];
    for (let i = 0; i < keys.length; i++) {
      const v = obj[keys[i]];
      if (!v || typeof v === "string") continue;
      if (v instanceof Uint8Array) return v;
      if (v instanceof ArrayBuffer) return new Uint8Array(v);
      if (typeof v === "object" && v.buffer instanceof ArrayBuffer && typeof v.byteLength === "number") {
        return new Uint8Array(v.buffer, v.byteOffset || 0, v.byteLength);
      }
    }
    return null;
  }

  // 改了请求 body 后，同步 Content-Length（Surge 手册要求请求头与实际长度一致）
  function headersWithLength(headers, len) {
    if (!headers || typeof headers !== "object" || Array.isArray(headers)) return null;
    const out = {};
    let found = false;
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() === "content-length") {
        out[k] = String(len);
        found = true;
      } else {
        out[k] = headers[k];
      }
    }
    return found ? out : null;
  }

  function finish(obj, summary) {
    try {
      if (!IS_REQUEST && KIND) console.log("[YT-ChipBar v" + VERSION + "] " + KIND + " " + (summary || "未改动") + " · " + (Date.now() - START_TS) + "ms");
    } catch (_) {}
    REAL_DONE(obj || {});
  }

  try {
    if (IS_REQUEST) {
      if (KIND !== "player" && KIND !== "get_watch") return finish({});
      const diag = CFG.debug
        ? { v: VERSION, t: Date.now(), url: REQ_URL, body: describeValue($request.body), bodyBytes: describeValue($request.bodyBytes), slim: CFG.slimStart, autoCC: CFG.autoCC }
        : null;
      let reqBody = readBodyBytes($request);
      if (!reqBody || reqBody.length === 0) {
        if (diag) {
          diag.result = "no-body";
          saveDiag(diag);
        }
        return finish({});
      }
      let reqChanged = false;
      if (CFG.autoCC) {
        const r = KIND === "get_watch" ? patchGetWatchRequestBinary(reqBody) : patchPlayerRequestBinary(reqBody);
        if (r.changed) {
          reqBody = r.bytes;
          reqChanged = true;
        }
      }
      let stripped = false;
      if (CFG.slimStart && KIND === "get_watch" && !IS_MUSIC) {
        const inFields = (() => {
          try {
            return parseFields(reqBody).map((f) => f.fn);
          } catch (_) {
            return "parse-error";
          }
        })();
        if (diag) diag.inFields = inFields;
        const s = stripWatchNextRequest(reqBody);
        if (s) {
          reqBody = s;
          reqChanged = true;
          stripped = true;
        }
      }
      if (CFG.debug && KIND === "get_watch") {
        let lang = null;
        try {
          lang = setClientLanguage(reqBody, "zh-CN");
        } catch (_) {}
        if (lang) {
          reqBody = lang;
          reqChanged = true;
        }
        if (diag) diag.hlTest = !!lang;
      }
      const hdr = reqChanged ? headersWithLength($request.headers, reqBody.length) : null;
      if (diag) {
        diag.stripped = stripped;
        diag.changed = reqChanged;
        diag.outLen = reqBody.length;
        diag.clHeader = hdr ? "updated" : "none";
        diag.result = reqChanged ? (hdr ? "done(body,headers)" : "done(body)") : "done({})";
        saveDiag(diag);
      }
      if (!reqChanged) return finish({});
      return finish(hdr ? { body: reqBody, headers: hdr } : { body: reqBody });
    }

    const body = readBodyBytes($response);
    if (!KIND || !body || body.length === 0) return finish({});
    const ctx = { cache: CFG.adBlock ? loadAdCache() : null, removed: 0, playerAds: 0, unlocked: false, cc: false };
    let out = null;
    let summary = "";

    if (KIND === "browse") {
      let b = body;
      let changed = false;
      if (CFG.adBlock) {
        const f = filterFeedMsg(b, "Browse", ctx, 0);
        if (f) {
          b = ropeFlatten(f);
          changed = true;
        }
      }
      if (CFG.adBlock) {
        // v12：再按广告特征扫一遍（并入 YouTube-ADBlock-on-Feed v9），删掉漏网的 Sponsored 卡片
        try {
          const s = FEEDAD(b);
          if (s) {
            b = s.bytes;
            changed = true;
            ctx.removed += s.ads;
            ctx.feedShells = s.shells;
          }
        } catch (e) {
          log("feed ad patch error:", String(e));
        }
      }
      const r = processBrowseResponse(b);
      if (r.changed) {
        b = r.bytes;
        changed = true;
      }
      out = changed ? b : null;
      summary = "标签栏=" + STATUS.bar + " · 信息流广告=" + (CFG.adBlock ? "删除" + ctx.removed + "条" : "关闭");
    } else if (KIND === "next" || KIND === "search") {
      if (CFG.adBlock) {
        const f = filterFeedMsg(body, KIND === "next" ? "Next" : "Search", ctx, 0);
        if (f) out = ropeFlatten(f);
      }
      summary = (KIND === "next" ? "相关推荐" : "搜索结果") + "广告=" + (CFG.adBlock ? "删除" + ctx.removed + "条" : "关闭");
    } else if (KIND === "guide") {
      out = processGuide(body, ctx);
      summary = "底栏隐藏=" + (ctx.guideRemoved || 0) + "项";
    } else if (KIND === "reel") {
      if (CFG.adBlock) out = processReel(body, ctx);
      summary = "Shorts 广告=" + (CFG.adBlock ? "删除" + ctx.removed + "条" : "关闭");
    } else {
      out = KIND === "get_watch" ? processWatch(body, ctx) : processPlayer(body, ctx);
      summary =
        "播放器广告=" + (CFG.adBlock ? (ctx.playerAds ? "清除" + ctx.playerAds + "处" : "无") : "关闭") +
        " · 后台/画中画=" + (CFG.adBlock ? (ctx.unlocked ? "已开启" : "未找到") : "关闭") +
        " · 推荐列表广告=" + (CFG.adBlock ? "删除" + ctx.removed + "条" : "关闭") +
        " · 字幕=" + (CFG.autoCC ? (ctx.cc ? "已默认开启" : "无字幕轨") : "关闭");
    }

    if (ctx.cache) saveAdCache(ctx.cache);
    if (CFG.debug && (KIND === "get_watch" || KIND === "player")) {
      const base = out || body;
      out = appendDiagField(base, {
        v: VERSION,
        resp: { body: describeValue($response.body), bodyBytes: describeValue($response.bodyBytes), len: body.length, kind: KIND },
        req: findDiag(REQ_URL) || "未找到请求侧记录",
        lang: {
          zh: countAscii(body, "观看") + countAscii(body, "订阅") + countAscii(body, "自动生成"),
          en: countAscii(body, "views") + countAscii(body, "Subscribe") + countAscii(body, "auto-generated"),
        },
        hasNext: (() => {
          try {
            return parseFields(body).some((f) => f.fn === 1 && f.wt === 2 && parseFields(f.val).some((c) => c.fn === 3));
          } catch (_) {
            return "?";
          }
        })(),
        summary: summary,
      });
    }
    return finish(out ? { body: out } : {}, summary);
  } catch (e) {
    log("error:", String(e && e.stack ? e.stack : e));
    return finish({}, "出错已放行原始数据");
  }
})();
