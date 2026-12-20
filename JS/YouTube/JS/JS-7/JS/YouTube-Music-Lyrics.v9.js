/*
 * YouTube Music 歌词翻译 v9（YouTube 首页标签调控 ChipBar 附带脚本）
 * 作用：YouTube Music 歌词面板（/youtubei/v1/get_panel）里的外语歌词，在每行原文下面加一行简体中文翻译。
 * 规则：整首歌是中文（简体或繁体）就原样直出，不翻译；日语、韩语、英语等其它语言才翻译。
 * 翻译用 Google 翻译（translate.googleapis.com，client=gtx），失败或被限流时原样放行，不影响歌词显示。
 */
(() => {
  "use strict";

  const LYRICS_FIELD = 465160965; // timedLyricsRender
  const CACHE_KEY = "yt_music_lyrics_zh_v9";
  const CACHE_MAX = 30;
  const BATCH_MAX_URL = 6000; // 每次请求 q 参数编码后的最大长度
  const HTTP_TIMEOUT = 6; // 秒

  let finished = false;
  function finish(obj) {
    if (finished) return;
    finished = true;
    $done(obj || {});
  }

  let ARG = {};
  try {
    const raw = typeof $argument === "string" ? $argument : "";
    if (raw) ARG = JSON.parse(raw);
  } catch (_) {}
  if (ARG.lyricsTranslate === false || ARG.lyricsTranslate === "false") return finish({});

  // ---------- 基础：读取 / 编码 ----------
  function readBody(obj) {
    if (!obj) return null;
    for (const k of ["body", "bodyBytes"]) {
      const v = obj[k];
      if (!v || typeof v === "string") continue;
      if (v instanceof Uint8Array) return v;
      if (v instanceof ArrayBuffer) return new Uint8Array(v);
      if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset || 0, v.byteLength);
      if (typeof v === "object" && typeof v.byteLength === "number" && v.buffer) {
        return new Uint8Array(v.buffer, v.byteOffset || 0, v.byteLength);
      }
    }
    return null;
  }

  // varint 读取（字段号可超过 2^31，用乘法避免位运算溢出）
  function readVarint(buf, pos) {
    let result = 0;
    let mul = 1;
    for (let i = 0; i < 10; i++) {
      if (pos >= buf.length) return null;
      const b = buf[pos++];
      result += (b & 0x7f) * mul;
      if (b < 0x80) return [result, pos];
      mul *= 128;
    }
    return null;
  }

  function encodeVarint(n) {
    const out = [];
    while (n >= 128) {
      out.push((n % 128) | 0x80);
      n = Math.floor(n / 128);
    }
    out.push(n);
    return Uint8Array.from(out);
  }

  // 解析一层 protobuf；不是合法 protobuf 返回 null
  function parseFields(buf) {
    const fields = [];
    let pos = 0;
    while (pos < buf.length) {
      const start = pos;
      const t = readVarint(buf, pos);
      if (!t) return null;
      const tag = t[0];
      pos = t[1];
      const fn = Math.floor(tag / 8);
      const wt = tag % 8;
      if (fn === 0) return null;
      let valStart = pos;
      let valEnd;
      if (wt === 0) {
        const v = readVarint(buf, pos);
        if (!v) return null;
        valEnd = v[1];
      } else if (wt === 1) {
        valEnd = pos + 8;
      } else if (wt === 5) {
        valEnd = pos + 4;
      } else if (wt === 2) {
        const l = readVarint(buf, pos);
        if (!l) return null;
        valStart = l[1];
        valEnd = valStart + l[0];
      } else {
        return null;
      }
      if (valEnd > buf.length) return null;
      fields.push({ fn, wt, start, valStart, valEnd });
      pos = valEnd;
    }
    return fields;
  }

  function concat(parts) {
    let len = 0;
    for (const p of parts) len += p.length;
    const out = new Uint8Array(len);
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }

  function lenField(fn, val) {
    return concat([encodeVarint(fn * 8 + 2), encodeVarint(val.length), val]);
  }

  function indexOf(hay, needle) {
    outer: for (let i = 0; i + needle.length <= hay.length; i++) {
      for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
      return i;
    }
    return -1;
  }

  function utf8Decode(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; ) {
      const c = bytes[i++];
      let cp;
      if (c < 0x80) cp = c;
      else if (c < 0xe0) cp = ((c & 0x1f) << 6) | (bytes[i++] & 0x3f);
      else if (c < 0xf0) cp = ((c & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
      else cp = ((c & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
      s += String.fromCodePoint(cp);
    }
    return s;
  }

  function utf8Encode(str) {
    const out = [];
    for (const ch of str) {
      const cp = ch.codePointAt(0);
      if (cp < 0x80) out.push(cp);
      else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
      else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    }
    return Uint8Array.from(out);
  }

  // ---------- 找到歌词并改写 ----------
  const NEEDLE = encodeVarint(LYRICS_FIELD * 8 + 2);

  // 歌词行：timedLyricsRender(465160965) → 4 → 重复的 1（每行）→ 1（文字）
  function collectLines(tlr) {
    const texts = [];
    const f = parseFields(tlr);
    if (!f) return texts;
    for (const c of f) {
      if (c.fn !== 4 || c.wt !== 2) continue;
      const content = tlr.subarray(c.valStart, c.valEnd);
      const cf = parseFields(content);
      if (!cf) continue;
      for (const line of cf) {
        if (line.fn !== 1 || line.wt !== 2) continue;
        const lb = content.subarray(line.valStart, line.valEnd);
        const lf = parseFields(lb);
        if (!lf) continue;
        const t = lf.find((x) => x.fn === 1 && x.wt === 2);
        if (t) texts.push(utf8Decode(lb.subarray(t.valStart, t.valEnd)));
      }
    }
    return texts;
  }

  // mode="collect"：返回 texts；mode="rewrite"：按 map(text) 改写，返回新字节或 null
  function walk(buf, depth, visit) {
    const fields = parseFields(buf);
    if (!fields) return null;
    let changed = false;
    const parts = [];
    for (const f of fields) {
      if (f.wt === 2) {
        const val = buf.subarray(f.valStart, f.valEnd);
        let nv = null;
        if (f.fn === LYRICS_FIELD) nv = visit(val);
        else if (depth < 24 && indexOf(val, NEEDLE) >= 0) nv = walk(val, depth + 1, visit);
        if (nv) {
          parts.push(lenField(f.fn, nv));
          changed = true;
          continue;
        }
      }
      parts.push(buf.subarray(f.start, f.valEnd));
    }
    return changed ? concat(parts) : null;
  }

  function rewriteTlr(tlr, replace) {
    const f = parseFields(tlr);
    if (!f) return null;
    let changed = false;
    const parts = [];
    for (const c of f) {
      if (c.fn === 4 && c.wt === 2) {
        const content = tlr.subarray(c.valStart, c.valEnd);
        const cf = parseFields(content);
        if (cf) {
          let cChanged = false;
          const cParts = [];
          for (const line of cf) {
            if (line.fn === 1 && line.wt === 2) {
              const lb = content.subarray(line.valStart, line.valEnd);
              const lf = parseFields(lb);
              if (lf) {
                let lChanged = false;
                const lParts = [];
                for (const x of lf) {
                  if (x.fn === 1 && x.wt === 2) {
                    const orig = utf8Decode(lb.subarray(x.valStart, x.valEnd));
                    const next = replace(orig);
                    if (next !== orig) {
                      lParts.push(lenField(1, utf8Encode(next)));
                      lChanged = true;
                      continue;
                    }
                  }
                  lParts.push(lb.subarray(x.start, x.valEnd));
                }
                if (lChanged) {
                  cParts.push(lenField(1, concat(lParts)));
                  cChanged = true;
                  continue;
                }
              }
            }
            cParts.push(content.subarray(line.start, line.valEnd));
          }
          if (cChanged) {
            parts.push(lenField(4, concat(cParts)));
            changed = true;
            continue;
          }
        }
      }
      parts.push(tlr.subarray(c.start, c.valEnd));
    }
    return changed ? concat(parts) : null;
  }

  // ---------- 语言判断 ----------
  const RE_LETTER = /\p{L}/gu;
  const RE_HAN = /[㐀-䶿一-鿿豈-﫿]/g;
  const RE_KANA_HANGUL = /[぀-ヿㇰ-ㇿ가-힯ᄀ-ᇿ㄰-㆏]/g;
  const count = (s, re) => (s.match(re) || []).length;

  // 整首是中文（简体或繁体）：汉字占字母的一半以上，几乎没有假名 / 韩文
  function isChineseSong(texts) {
    const all = texts.join("\n");
    const letters = count(all, RE_LETTER);
    if (letters === 0) return true; // 没有文字，不用翻
    const han = count(all, RE_HAN);
    const kh = count(all, RE_KANA_HANGUL);
    return han / letters >= 0.5 && kh / letters < 0.02;
  }

  const needsTranslate = (t) => count(t, RE_LETTER) > 0;
  const norm = (s) => s.replace(/\s+/g, "").toLowerCase();

  // ---------- 缓存 ----------
  function hashKey(texts) {
    const s = texts.join("\u0001");
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(36) + "_" + s.length;
  }
  function cacheRead(key) {
    try {
      const c = JSON.parse($persistentStore.read(CACHE_KEY) || "{}");
      const hit = c.items && c.items[key];
      return Array.isArray(hit) ? hit : null;
    } catch (_) {
      return null;
    }
  }
  function cacheWrite(key, value) {
    try {
      let c = {};
      try {
        c = JSON.parse($persistentStore.read(CACHE_KEY) || "{}") || {};
      } catch (_) {}
      c.items = c.items || {};
      c.order = (c.order || []).filter((k) => k !== key);
      c.items[key] = value;
      c.order.push(key);
      while (c.order.length > CACHE_MAX) delete c.items[c.order.shift()];
      $persistentStore.write(JSON.stringify(c), CACHE_KEY);
    } catch (_) {}
  }

  // ---------- 翻译 ----------
  function makeBatches(rows) {
    const batches = [];
    let cur = [];
    let curLen = 0;
    for (let i = 0; i < rows.length; i++) {
      const l = encodeURIComponent(rows[i]).length + 3;
      if (cur.length && curLen + l > BATCH_MAX_URL) {
        batches.push(cur);
        cur = [];
        curLen = 0;
      }
      cur.push(i);
      curLen += l;
    }
    if (cur.length) batches.push(cur);
    return batches;
  }

  function translateBatch(rows, cb) {
    const url =
      "https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&sl=auto&tl=zh-CN&q=" +
      encodeURIComponent(rows.join("\r"));
    $httpClient.get(
      {
        url,
        headers: {
          Accept: "*/*",
          "User-Agent":
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
          Referer: "https://translate.google.com/",
        },
        timeout: HTTP_TIMEOUT,
      },
      (err, resp, data) => {
        try {
          const status = Number((resp && (resp.status || resp.statusCode)) || 0);
          if (err || status !== 200 || !data) return cb(null);
          const body = JSON.parse(String(data));
          if (!Array.isArray(body) || !Array.isArray(body[0])) return cb(null);
          const joined = body[0].map((seg) => (seg && seg[0]) || "").join("");
          const out = joined.split("\r").map((s) => s.replace(/^\n+|\n+$/g, "").trim());
          cb(out.length === rows.length ? out : null);
        } catch (_) {
          cb(null);
        }
      }
    );
  }

  // ---------- 主流程 ----------
  try {
    const body = readBody($response);
    if (!body || body.length === 0 || indexOf(body, NEEDLE) < 0) return finish({});

    let texts = [];
    walk(body, 0, (tlr) => {
      texts = texts.concat(collectLines(tlr));
      return null;
    });
    if (texts.length === 0 || isChineseSong(texts)) return finish({});

    const uniq = [];
    const seen = {};
    for (const t of texts) {
      if (needsTranslate(t) && !seen[t]) {
        seen[t] = true;
        uniq.push(t);
      }
    }
    if (uniq.length === 0) return finish({});

    const apply = (translations) => {
      const map = {};
      uniq.forEach((t, i) => {
        const tr = translations[i];
        if (tr && norm(tr) !== norm(t)) map[t] = tr;
      });
      if (Object.keys(map).length === 0) return finish({});
      const out = walk(body, 0, (tlr) => rewriteTlr(tlr, (orig) => (map[orig] ? orig + "\n" + map[orig] : orig)));
      return finish(out ? { body: out } : {});
    };

    const key = hashKey(uniq);
    const cached = cacheRead(key);
    if (cached && cached.length === uniq.length) return apply(cached);

    const batches = makeBatches(uniq);
    const result = new Array(uniq.length).fill("");
    let pending = batches.length;
    let okAll = true;
    batches.forEach((idx) => {
      translateBatch(
        idx.map((i) => uniq[i]),
        (out) => {
          if (out) idx.forEach((i, j) => (result[i] = out[j]));
          else okAll = false;
          if (--pending === 0) {
            if (okAll) cacheWrite(key, result);
            apply(result);
          }
        }
      );
    });
    // 兜底：翻译太慢就放行原歌词
    setTimeout(() => finish({}), (HTTP_TIMEOUT + 2) * 1000);
  } catch (e) {
    finish({});
  }
})();
