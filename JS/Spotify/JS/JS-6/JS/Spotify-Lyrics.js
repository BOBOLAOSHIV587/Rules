// Spotify lyrics: native wire format, external fill-in, Simplified Chinese first.
// Based on Reukix/ukix Spotify-lyrics.js (MIT), optimized 2026-12-18:
// - score-based matching (romaji Spotify titles vs native-script provider titles)
// - Netease tlyric aligned by timestamp (median offset) before machine translation
// - translation provider chain with dedupe, captcha cooldown and fallbacks
// - alternatives reordered target-first and advertised in field 19
// - QQ Music / Kugou plain-LRC fallbacks (no QRC/KRC decryption), providers
//   run sequentially and cache stays small for Surge iOS memory limits
(() => {
  const KEY = "UKIX.Spotify.Lyrics.v2";
  const DAY = 86400000;
  const MAX_LINES = 500;
  const now = () => Date.now();
  const args = {};
  for (const part of String(typeof $argument === "string" ? $argument : "").split("&")) {
    const at = part.indexOf("=");
    if (at < 1) continue;
    try { args[part.slice(0, at)] = decodeURIComponent(part.slice(at + 1)).replace(/^"|"$/g, ""); } catch (_) { /* Keep defaults. */ }
  }
  const enabled = args.Lyrics !== "false";
  const translate = args.Translate !== "false";
  const target = /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/.test(args.TargetLanguage || "") ? args.TargetLanguage : "zh-CN";
  const url = String($request.url || "");
  const deadline = now() + (/\/scrollsita\//.test(url) ? 6000 : 18000);

  function bytes(value) {
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (typeof value === "string") return utf8(value);
    throw new Error("unsupported body");
  }
  function utf8(value) {
    const out = [];
    for (const character of String(value)) {
      let c = character.codePointAt(0);
      if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
      if (c < 128) out.push(c);
      else if (c < 2048) out.push(192 | c >> 6, 128 | c & 63);
      else if (c < 65536) out.push(224 | c >> 12, 128 | c >> 6 & 63, 128 | c & 63);
      else out.push(240 | c >> 18, 128 | c >> 12 & 63, 128 | c >> 6 & 63, 128 | c & 63);
    }
    return new Uint8Array(out);
  }
  function text(value) {
    if (value.length > 131072) throw new Error("oversized text");
    return decodeURIComponent(Array.from(value, c => "%" + c.toString(16).padStart(2, "0")).join(""));
  }
  function join(parts) {
    const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
    let offset = 0;
    for (const part of parts) { out.set(part, offset); offset += part.length; }
    return out;
  }
  function integer(value) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error("invalid integer");
    const out = [];
    do { const b = value % 128; value = Math.floor(value / 128); out.push(b | (value ? 128 : 0)); } while (value);
    return new Uint8Array(out);
  }
  const blob = (n, value) => join([integer(n * 8 + 2), integer(value.length), value]);
  const string = (n, value) => blob(n, utf8(value));
  const scalar = (n, value) => join([integer(n * 8), integer(value)]);
  function int32(n, value) {
    const encoded = integer(value >>> 0);
    if (value >= 0) return join([integer(n * 8), encoded]);
    // Negative int32 values are sign-extended to a ten-byte protobuf varint.
    encoded[4] |= 0xf0;
    return join([integer(n * 8), encoded, new Uint8Array([255, 255, 255, 255, 1])]);
  }
  function fields(input) {
    let offset = 0;
    function read(limit) {
      let value = 0;
      for (let i = 0; i < limit; i++) {
        if (offset >= input.length) throw new Error("truncated protobuf");
        const b = input[offset++];
        if (i === 9 && b > 1) throw new Error("scalar overflow");
        value += (b & 127) * 2 ** (7 * i);
        if (b < 128) return value;
      }
      throw new Error("invalid varint");
    }
    const result = [];
    while (offset < input.length) {
      const start = offset, tag = read(5), number = Math.floor(tag / 8), wire = tag % 8;
      if (!number || tag > 0xffffffff) throw new Error("invalid tag");
      let payload, value;
      if (wire === 0) value = read(10);
      else if (wire === 1 || wire === 5) offset += wire === 1 ? 8 : 4;
      else if (wire === 2) {
        const length = read(5);
        if (length > input.length - offset) throw new Error("invalid length");
        payload = input.subarray(offset, offset + length); offset += length;
      } else throw new Error("unsupported protobuf wire");
      if (offset > input.length) throw new Error("truncated field");
      result.push({ number, wire, value, payload, raw: input.subarray(start, offset) });
    }
    return result;
  }
  const one = (list, n, wire = 2) => list.find(f => f.number === n && f.wire === wire);
  const str = (list, n) => { const f = one(list, n); return f ? text(f.payload) : ""; };
  function mapMessage(input, visit) {
    return join(fields(input).map(f => {
      const value = visit(f);
      return value === undefined ? f.raw : blob(f.number, value);
    }));
  }
  function base62(gid) {
    const alphabet = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ", digits = Array.from(gid);
    let output = "";
    while (digits.some(Boolean)) {
      let carry = 0;
      for (let i = 0; i < digits.length; i++) {
        const n = carry * 256 + digits[i]; digits[i] = Math.floor(n / 62); carry = n % 62;
      }
      output = alphabet[carry] + output;
    }
    return output.padStart(22, "0");
  }
  let cacheMemo = null;
  function cache() {
    if (cacheMemo) return cacheMemo;
    try {
      const value = JSON.parse($persistentStore.read(KEY) || "{}");
      cacheMemo = value.version === 1 && value.tracks && typeof value.tracks === "object" ? value : { version: 1, tracks: {}, cooldowns: {} };
    } catch (_) { cacheMemo = { version: 1, tracks: {}, cooldowns: {} }; }
    return cacheMemo;
  }
  function save(change) {
    try {
      const value = cache(); change(value);
      const ids = Object.keys(value.tracks).sort((a, b) => (value.tracks[b].updated || 0) - (value.tracks[a].updated || 0));
      let size = 0;
      for (const [i, id] of ids.entries()) {
        size += JSON.stringify(value.tracks[id]).length;
        if (i >= 20 || size > 262144) delete value.tracks[id];
      }
      $persistentStore.write(JSON.stringify(value), KEY);
    } catch (_) { console.log("Spotify lyrics: cache write skipped"); }
  }
  function storeTrack(id, update) {
    save(value => { value.tracks[id] = { ...(value.tracks[id] || {}), ...update, updated: now() }; });
  }
  function available(id) {
    const entry = cache().tracks[id];
    return entry?.expires > now() && entry.result?.lines?.some(line => line.words.trim());
  }
  function header(headers, name) {
    const key = Object.keys(headers || {}).find(k => k.toLowerCase() === name);
    return key ? headers[key] : "";
  }
  function http(address, vendor, options = {}) {
    return new Promise((resolve, reject) => {
      if (now() >= deadline || (cache().cooldowns?.[vendor] || 0) > now()) return reject(new Error("lookup deferred"));
      const headers = { "User-Agent": "UKIX-Spotify-Lyrics/1.0", Accept: "application/json,text/html", ...(options.headers || {}) };
      if (vendor === "netease") headers.Referer = "https://music.163.com/";
      if (vendor === "qq") headers.Referer = "https://c.y.qq.com/";
      const attempt = () => {
        // Construct fresh headers: never forward Spotify tokens or cookies.
        const request = { url: address, headers, timeout: Math.max(1, Math.min(2, Math.floor((deadline - now()) / 1000))), "auto-cookie": false };
        if (options.body !== undefined) request.body = options.body;
        const send = options.body !== undefined ? $httpClient.post : $httpClient.get;
        send.call($httpClient, request, (error, response, body) => {
          const status = Number(response?.status || response?.statusCode);
          const bodyText = typeof body === "string" ? body : "";
          // Google answers a flagged egress IP with a 302 to /sorry/ (captcha),
          // which Surge follows; treat that final page as a long cooldown so
          // fallback providers get used instead of retrying Google every song.
          const captcha = /\/sorry\/|unusual traffic/i.test(bodyText.slice(0, 4096));
          const failed = error || !response || status !== 200 || captcha
            || (typeof body === "string" ? body.length : body?.byteLength || 0) > 307200;
          if (failed) {
            if (status === 429 || status === 503 || status === 403 || captcha) {
              const retry = String(header(response?.headers, "retry-after"));
              const seconds = /^\d+$/.test(retry) ? Number(retry) : Math.max(0, (Date.parse(retry) - now()) / 1000);
              const fallback = vendor.startsWith("google") ? 1800 : 120;
              save(value => { value.cooldowns = value.cooldowns || {}; value.cooldowns[vendor] = now() + (Number.isFinite(seconds) && seconds > 0 ? Math.max(1, seconds) : fallback) * 1000 + 500; });
            }
            return reject(new Error("lookup unavailable"));
          }
          try { resolve(typeof body === "string" ? body : text(bytes(body))); } catch (e) { reject(e); }
        });
      };
      attempt();
    });
  }
  const json = async (address, vendor, options) => JSON.parse(await http(address, vendor, options));
  function base64Text(value) {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const clean = String(value || "").replace(/[^A-Za-z0-9+/=]/g, "");
    const out = [];
    for (let i = 0; i < clean.length; i += 4) {
      const n = [0, 1, 2, 3].map(j => alphabet.indexOf(clean[i + j] || "="));
      out.push((n[0] << 2) | (n[1] >> 4));
      if (clean[i + 2] !== "=") out.push(((n[1] & 15) << 4) | (n[2] >> 2));
      if (clean[i + 3] !== "=") out.push(((n[2] & 3) << 6) | n[3]);
    }
    return text(new Uint8Array(out));
  }
  const normalize = value => String(value || "").normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
  // Compact alias subset (Lyricify's full table has 2077 entries; this keeps
  // the common Chinese/Japanese/Korean names without bloating the script).
  const ARTIST_ALIAS = { "jay chou": "周杰伦", "jj lin": "林俊杰", "eason chan": "陈奕迅", "jolin tsai": "蔡依林", "leehom wang": "王力宏", "david tao": "陶喆", "mayday": "五月天", "g.e.m.": "邓紫棋", "li ronghao": "李荣浩", "joker xue": "薛之谦", "eric chou": "周兴哲", "yoga lin": "林宥嘉", "stefanie sun": "孙燕姿", "angela chang": "张韶涵", "fish leong": "梁静茹", "rainie yang": "杨丞琳", "will pan": "潘玮柏", "cyndi wang": "王心凌", "hebe tien": "田馥甄", "sodagreen": "苏打绿", "wu bai": "伍佰", "jacky cheung": "张学友", "andy lau": "刘德华", "faye wong": "王菲", "sandy lam": "林忆莲", "karen mok": "莫文蔚", "joey yung": "容祖儿", "hins cheung": "张敬轩", "khalil fong": "方大同", "tanya chua": "蔡健雅", "a-mei": "张惠妹", "jam hsiao": "萧敬腾", "lala hsu": "徐佳莹", "crowd lu": "卢广仲", "kenshi yonezu": "米津玄師", "fujii kaze": "藤井风", "hikaru utada": "宇多田光", "aimyon": "あいみょん", "yuuri": "優里", "iu": "IU", "taeyeon": "金泰妍" };
  const aliasArtist = name => ARTIST_ALIAS[String(name || "").trim().toLowerCase()] || name;
  const stripSuffix = value => String(value || "")
    .replace(/\((?:feat\.?|with|remaster(?:ed)?|live|acoustic|instrumental|version|edit|explicit)[^)]*\)/gi, "")
    .replace(/\[(?:feat\.?|remaster(?:ed)?)[^\]]*\]/gi, "")
    .replace(/\s-\s(?:remaster(?:ed)?|live|acoustic|single version|radio edit).*$/i, "");
  // Spotify often romanizes Japanese/Korean titles and artists while Netease
  // keeps the native script, so exact string equality misses most of those
  // songs. Score title, any-artist and duration instead; an exact-duration
  // top search hit for "title artist" is accepted on its own.
  function matchScore(info, title, artists, durationMs, rank = 99) {
    const wantTitle = normalize(stripSuffix(info.title)), gotTitle = normalize(stripSuffix(title));
    let score = 0;
    if (wantTitle && wantTitle === gotTitle) score += 50;
    else if (wantTitle.length >= 4 && gotTitle.length >= 4 && (wantTitle.includes(gotTitle) || gotTitle.includes(wantTitle))) score += 30;
    const wantArtists = info.artists.flatMap(a => [a, aliasArtist(a)]).map(a => normalize(stripSuffix(a))).filter(Boolean);
    const gotArtists = (artists || []).flatMap(a => String(a).split(/\s*(?:,|&|\/|;|feat\.?)\s*/i)).map(a => normalize(stripSuffix(a))).filter(Boolean);
    if (gotArtists.some(a => wantArtists.includes(a))) score += 30;
    else if (gotArtists.some(a => a.length >= 3 && wantArtists.some(w => w.includes(a) || a.includes(w)))) score += 18;
    const diff = info.durationMs && Number.isFinite(durationMs) && durationMs > 0 ? Math.abs(info.durationMs - durationMs) : null;
    if (diff !== null) score += diff <= 1000 ? 25 : diff <= 3000 ? 18 : diff <= 6000 ? 8 : diff > 12000 ? -40 : 0;
    if (rank === 0) score += 5;
    if (diff !== null && diff <= 500 && rank === 0) score = Math.max(score, 56);
    return score;
  }
  const matched = (info, title, artists, durationMs, rank) => matchScore(info, title, artists, durationMs, rank) >= 55;
  function cleanLines(lines) {
    if (lines.length > MAX_LINES) throw new Error("too many lines");
    return lines.filter(line => line.words.trim()).sort((a, b) => a.start - b.start).map((line, i, all) => ({
      ...line, end: line.end || (all[i + 1]?.start > line.start ? all[i + 1].start : 0),
    }));
  }
  function lrc(input, plain = false) {
    if (typeof input !== "string" || input.length > 100000) return [];
    const lines = [], offset = Number(/\[offset:([+-]?\d+)\]/i.exec(input)?.[1] || 0);
    for (const row of input.split(/\r?\n/)) {
      const times = [...row.matchAll(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
      const words = row.replace(/\[[^\]]*\]/g, "").trim();
      if (!words || /^(?:作词|作曲|编曲|制作人|词|曲|演唱|原唱)\s*[:：]/.test(words)) continue;
      if (times.length) for (const t of times) lines.push({ start: Math.max(0, Number(t[1]) * 60000 + Number(t[2]) * 1000 + Number((t[3] || "").padEnd(3, "0")) + offset), words, syllables: [] });
      else if (plain && !/^\s*\[[a-z]+:/i.test(row)) lines.push({ start: 0, words, syllables: [] });
    }
    return cleanLines(lines);
  }
  function yrc(input) {
    if (typeof input !== "string" || input.length > 100000) return [];
    const lines = [];
    for (const row of input.split(/\r?\n/)) {
      const time = /^\[(\d+),(\d+)\]/.exec(row);
      if (!time) continue;
      const body = row.slice(time[0].length), markers = [...body.matchAll(/\((\d+),(\d+),\d+\)/g)];
      const parts = markers.map((marker, i) => [marker[0], marker[1], marker[2], body.slice(marker.index + marker[0].length, markers[i + 1]?.index ?? body.length)]);
      if (!parts.length) continue;
      lines.push({ start: Number(time[1]), end: Number(time[1]) + Number(time[2]), words: parts.map(p => p[3]).join(""), syllables: parts.filter(p => p[3].length).map(p => ({ startTimeMs: String(p[1]), numChars: p[3].length })) });
    }
    return cleanLines(lines);
  }
  function meaningful(lines) {
    return lines.length && !(lines.length === 1 && /^\s*(?:纯音乐[，,\s]*(?:请欣赏)?|\[?instrumental\]?)\s*$/i.test(lines[0].words));
  }
  // Align a translated LRC onto native lines. Providers and Spotify rarely
  // share exact timestamps (a few hundred ms apart is normal), so estimate
  // the median offset first, then match within a window.
  function alignTranslation(lines, translated) {
    if (!translated?.length) return null;
    const nearest = start => translated.reduce((best, t) => Math.abs(t.start - start) < Math.abs(best.start - start) ? t : best, translated[0]);
    const diffs = lines.filter(l => l.words.trim()).map(l => nearest(l.start).start - l.start).filter(d => Math.abs(d) <= 3000).sort((a, b) => a - b);
    if (diffs.length < 3) return null;
    const offset = diffs[Math.floor(diffs.length / 2)];
    let covered = 0, total = 0;
    const output = lines.map(line => {
      if (!line.words.trim()) return "";
      total++;
      const hit = nearest(line.start + offset);
      if (Math.abs(hit.start - (line.start + offset)) <= 700 && hit.words.trim()) { covered++; return hit.words.trim(); }
      return "";
    });
    return total && covered / total >= 0.5 ? output : null;
  }
  async function infoFor(id) {
    const saved = cache().tracks[id]?.info;
    if (saved?.title && saved?.artists?.length) return saved;
    const html = await http("https://open.spotify.com/embed/track/" + id, "spotify-public");
    const match = /<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
    if (!match) return null;
    const entity = JSON.parse(match[1])?.props?.pageProps?.state?.data?.entity;
    if (entity?.id !== id || entity.uri !== "spotify:track:" + id || !entity.name || !entity.artists?.[0]?.name) return null;
    const info = { id, title: entity.name, artists: entity.artists.map(a => a.name).filter(Boolean), album: entity.album?.name || entity.albumName || "", durationMs: Number(entity.duration) || 0 };
    storeTrack(id, { info }); return info;
  }
  const neteaseMemo = new Map();
  function neteaseFetch(info) {
    if (!neteaseMemo.has(info.id)) neteaseMemo.set(info.id, (async () => {
      const queries = [info.title + " " + aliasArtist(info.artists[0]), info.title];
      const seen = new Set();
      for (const query of queries) {
        const search = await json("https://music.163.com/api/cloudsearch/pc?type=1&limit=10&offset=0&s=" + encodeURIComponent(query), "netease");
        if (search.code !== 200) throw new Error("search unavailable");
        const songs = (search.result?.songs || [])
          .map((song, rank) => ({ song, score: matchScore(info, song.name, (song.ar || song.artists || []).map(a => a.name), Number(song.dt || song.duration), rank) }))
          .filter(x => x.score >= 55 && !seen.has(x.song.id))
          .sort((a, b) => b.score - a.score);
        for (const { song } of songs.slice(0, 3)) {
          seen.add(song.id);
          const result = await json("https://music.163.com/api/song/lyric?id=" + song.id + "&lv=-1&yv=-1&tv=-1", "netease");
          if (result.code !== 200 || result.nolyric || result.uncollected) continue;
          const words = yrc(result.yrc?.lyric), lines = words.length ? words : lrc(result.lrc?.lyric);
          if (!meaningful(lines)) continue;
          const translated = lrc(result.tlyric?.lyric);
          const alternatives = [];
          if (/^zh(?:-|$)/i.test(target) && translated.length) {
            const aligned = alignTranslation(lines, translated);
            if (aligned) alternatives.push({ language: "zh", lines: aligned });
          }
          return { result: { sync: words.length ? 2 : 1, lines, provider: "NeteaseMusic", providerId: String(song.id), alternatives }, translated };
        }
        if (songs.length) break;
      }
      return null;
    })());
    return neteaseMemo.get(info.id);
  }
  async function netease(info) {
    return (await neteaseFetch(info))?.result || null;
  }
  const qqMemo = new Map();
  function qqFetch(info) {
    if (!qqMemo.has(info.id)) qqMemo.set(info.id, (async () => {
      // Desktop search returns empty lists; the Mobile interface works.
      const payload = JSON.stringify({ comm: { ct: 19, cv: 1873, format: "json" }, req_1: { method: "DoSearchForQQMusicMobile", module: "music.search.SearchCgiService", param: { num_per_page: 10, page_num: 1, query: info.title + " " + aliasArtist(info.artists[0]), search_type: 0 } } });
      const search = await json("https://u.y.qq.com/cgi-bin/musicu.fcg", "qq", { body: payload, headers: { "Content-Type": "application/json" } });
      const body = search?.req_1?.data?.body || {};
      const list = body.item_song || body.song?.list || [];
      const songs = list.map((song, rank) => ({ song, score: matchScore(info, song.name || song.title, (song.singer || []).map(a => a.name), Number(song.interval) * 1000, rank) }))
        .filter(x => x.score >= 55 && x.song.mid).sort((a, b) => b.score - a.score);
      for (const { song } of songs.slice(0, 2)) {
        const form = "songmid=" + encodeURIComponent(song.mid) + "&g_tk=5381&format=json&inCharset=utf8&outCharset=utf8&platform=yqq&needNewCode=0";
        const data = await json("https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg", "qq", { body: form, headers: { "Content-Type": "application/x-www-form-urlencoded" } });
        const lines = lrc(base64Text(data?.lyric));
        if (!meaningful(lines)) continue;
        const translated = lrc(base64Text(data?.trans));
        const alternatives = [];
        if (/^zh(?:-|$)/i.test(target) && translated.length) {
          const aligned = alignTranslation(lines, translated);
          if (aligned) alternatives.push({ language: "zh", lines: aligned });
        }
        return { result: { sync: 1, lines, provider: "QQMusic", providerId: String(song.mid), alternatives }, translated };
      }
      return null;
    })());
    return qqMemo.get(info.id);
  }
  async function qq(info) { return (await qqFetch(info))?.result || null; }
  async function kugou(info) {
    const query = encodeURIComponent(info.title + " " + aliasArtist(info.artists[0]));
    const search = await json("http://mobilecdn.kugou.com/api/v3/search/song?format=json&page=1&pagesize=10&showtype=1&keyword=" + query, "kugou");
    const list = search?.data?.info || [];
    const songs = list.map((song, rank) => ({ song, score: matchScore(info, song.songname, String(song.singername || "").split("、"), Number(song.duration) * 1000, rank) }))
      .filter(x => x.score >= 55 && x.song.hash).sort((a, b) => b.score - a.score);
    for (const { song } of songs.slice(0, 2)) {
      const found = await json("https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=" + query + "&duration=" + Number(song.duration) * 1000 + "&hash=" + song.hash, "kugou");
      const candidate = (found?.candidates || []).find(c => !info.durationMs || Math.abs(Number(c.duration) - info.durationMs) <= 3000) || found?.candidates?.[0];
      if (!candidate) continue;
      const data = await json("https://lyrics.kugou.com/download?ver=1&client=pc&id=" + candidate.id + "&accesskey=" + candidate.accesskey + "&fmt=lrc&charset=utf8", "kugou");
      const lines = lrc(base64Text(data?.content));
      if (meaningful(lines)) return { sync: 1, lines, provider: "Kugou", providerId: String(candidate.id), alternatives: [] };
    }
    return null;
  }
  async function lrclib(info) {
    const query = "track_name=" + encodeURIComponent(info.title) + "&artist_name=" + encodeURIComponent(info.artists[0]);
    const accept = (record, rank) => record && !record.instrumental
      && matched(info, record.trackName, [record.artistName], Number(record.duration) * 1000, rank);
    let record = null;
    try {
      const got = await json("https://lrclib.net/api/get?" + query + (info.album ? "&album_name=" + encodeURIComponent(info.album) : "") + (info.durationMs ? "&duration=" + Math.round(info.durationMs / 1000) : ""), "lrclib");
      if (accept(got, 0)) record = got;
    } catch (_) { /* Search below. */ }
    if (!record) {
      const found = await json("https://lrclib.net/api/search?" + query, "lrclib");
      record = (Array.isArray(found) ? found : [])
        .map((r, rank) => ({ r, score: matchScore(info, r.trackName, [r.artistName], Number(r.duration) * 1000, rank) }))
        .filter(x => !x.r.instrumental && x.score >= 55)
        .sort((a, b) => (Number(Boolean(b.r.syncedLyrics)) - Number(Boolean(a.r.syncedLyrics))) || b.score - a.score)[0]?.r;
    }
    if (!record) return null;
    const synced = lrc(record.syncedLyrics), lines = synced.length ? synced : lrc(record.plainLyrics, true);
    return meaningful(lines) ? { sync: synced.length ? 1 : 0, lines, provider: "LRCLIB", providerId: String(record.id), alternatives: [] } : null;
  }
  async function external(id) {
    const entry = cache().tracks[id];
    if (entry?.expires > now()) return entry.result || null;
    const info = await infoFor(id);
    if (!info) return null;
    // Two parallel stages: at most two provider payloads in flight (memory),
    // but a dead provider no longer serializes the whole chain.
    let complete = true;
    for (const stage of [[netease, qq], [kugou, lrclib]]) {
      const pending = stage.map(provider => provider(info).then(value => ({ value }), () => ({ value: null, failed: true })));
      let result = null;
      for (const item of pending) {
        const settled = await item;
        if (settled.failed) complete = false;
        if (settled.value) { result = settled.value; break; }
      }
      if (result) {
        console.log("Spotify lyrics: filled by " + result.provider);
        storeTrack(id, { result, expires: now() + 7 * DAY });
        return result;
      }
      if (now() >= deadline) { complete = false; break; }
    }
    // Cache misses briefly even on partial failure: the app asks for lyrics
    // several times per song and must not rerun the whole chain each time.
    storeTrack(id, { result: null, expires: now() + (complete ? 15 : 5) * 60000 });
    return null;
  }
  const languageKey = lang => /^zh(?:-|$)/i.test(lang) ? "zh" : String(lang).toLowerCase();
  function detectSource(lines) {
    const sample = lines.map(l => l.words).join("");
    if (/[\u3040-\u30ff]/.test(sample)) return "ja";
    if (/[\uac00-\ud7af]/.test(sample)) return "ko";
    if (/[\u0400-\u04ff]/.test(sample)) return "ru";
    if (/[\u4e00-\u9fff]/.test(sample)) return "zh-CN";
    return "auto";
  }
  async function translateChunked(unique, limit, call) {
    const groups = []; let group = [], length = 0;
    for (const line of unique) {
      if (length + line.length > limit && group.length) { groups.push(group); group = []; length = 0; }
      group.push(line); length += line.length + 1;
    }
    if (group.length) groups.push(group);
    if (groups.length > 6) throw new Error("too many chunks");
    const output = [];
    for (const chunk of groups) {
      const translated = await call(chunk.join("\n"));
      if (!translated || translated.length !== chunk.length) throw new Error("line count mismatch");
      output.push(...translated);
    }
    return output;
  }
  const splitTranslated = value => String(value || "").replace(/\r/g, "").trimEnd().split("\n").map(x => x.trim());
  async function machineTranslate(unique, source) {
    const providers = [
      () => translateChunked(unique, 800, async q => {
        const data = await json("https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=" + encodeURIComponent(target) + "&dt=t&q=" + encodeURIComponent(q), "google");
        return splitTranslated(data?.[0]?.map(row => row?.[0] || "").join(""));
      }),
      // Different Google endpoint/quota path; often still answers while the
      // gtx endpoint is captcha-flagged for the egress IP.
      () => translateChunked(unique, 800, async q => {
        const data = await json("https://translate.googleapis.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=" + encodeURIComponent(target) + "&q=" + encodeURIComponent(q), "google-dict");
        return splitTranslated(Array.isArray(data?.[0]) ? data[0][0] : data?.[0]);
      }),
      () => translateChunked(unique, 400, async q => {
        const pair = (source === "auto" ? "en" : source) + "|" + target;
        const data = await json("https://api.mymemory.translated.net/get?langpair=" + encodeURIComponent(pair) + "&q=" + encodeURIComponent(q), "mymemory");
        if (Number(data?.responseStatus) !== 200) throw new Error("mymemory unavailable");
        return splitTranslated(data?.responseData?.translatedText);
      }),
    ];
    for (const provider of providers) {
      try {
        const output = await provider();
        if (output.some((line, i) => line && line !== unique[i])) return output;
      } catch (_) { /* Next provider. */ }
    }
    return null;
  }
  async function translations(id, lines, alternatives) {
    if (!translate || alternatives.some(a => languageKey(a.language) === languageKey(target))) return null;
    const sourceText = lines.map(line => line.words).join("\n");
    let hash = 5381;
    for (let i = 0; i < sourceText.length; i++) hash = ((hash << 5) + hash + sourceText.charCodeAt(i)) >>> 0;
    const source = sourceText.length + ":" + hash, saved = cache().tracks[id]?.translations?.[target];
    if (saved?.source === source && saved.expires > now()) return saved.lines;
    if (saved?.failedSource === source && saved.failedUntil > now()) return null;
    const detected = detectSource(lines);
    if (languageKey(detected) === languageKey(target)) return null;
    let output = null;
    // A human translation from Netease beats machine translation, and it is
    // the only path that works while Google is captcha-flagging the egress.
    if (/^zh(?:-|$)/i.test(target)) {
      try {
        const info = await infoFor(id);
        if (info) {
          const pending = [neteaseFetch(info), qqFetch(info)]
            .map(promise => promise.then(value => ({ value }), () => ({ value: null, failed: true })));
          const outcomes = [];
          for (const item of pending) {
            const settled = await item;
            outcomes.push(settled.failed ? "err" : (settled.value?.translated?.length || 0));
            if (settled.value?.translated?.length) output = alignTranslation(lines, settled.value.translated);
            if (output) break;
          }
          console.log("Spotify lyrics: zh lookup netease=" + outcomes[0] + " qq=" + (outcomes[1] ?? "skip") + " aligned=" + Boolean(output));
        } else console.log("Spotify lyrics: zh lookup skipped, no track info");
      } catch (_) { /* Machine translation below. */ }
    }
    if (!output) {
      // Dedupe repeated chorus lines: far fewer characters per request and
      // identical lines always translate identically.
      const unique = [...new Set(lines.map(l => l.words.trim()).filter(w => w && /[\p{L}]/u.test(w)))];
      if (!unique.length || unique.some(w => w.length > 900)) return null;
      const translated = await machineTranslate(unique, detected);
      if (!translated) {
        storeTrack(id, { translations: { ...(cache().tracks[id]?.translations || {}), [target]: { failedSource: source, failedUntil: now() + 10 * 60000 } } });
        return null;
      }
      const map = new Map(unique.map((w, i) => [w, translated[i] || ""]));
      output = lines.map(l => map.get(l.words.trim()) || "");
    }
    if (!output.some(Boolean)) return null;
    storeTrack(id, { translations: { ...(cache().tracks[id]?.translations || {}), [target]: { source, lines: output, expires: now() + 7 * DAY } } });
    return output;
  }
  function nativeTrack(track, expectedId) {
    const list = fields(track), gid = one(list, 1)?.payload;
    if (gid?.length !== 16) return track;
    const id = base62(gid);
    if (expectedId && id !== expectedId) return track;
    const title = str(list, 2), artists = list.filter(f => f.number === 4 && f.wire === 2).map(f => str(fields(f.payload), 2)).filter(Boolean);
    if (!title || !artists.length) return track;
    const album = one(list, 3), duration = one(list, 7, 0)?.value;
    storeTrack(id, { info: { id, title, artists, album: album ? str(fields(album.payload), 2) : "", durationMs: Number.isSafeInteger(duration) ? Math.floor(duration / 2) : 0 } });
    if (!available(id) || one(list, 18, 0)?.value === 1) return track;
    return join([...list.filter(f => !(f.number === 18 && f.wire === 0)).map(f => f.raw), scalar(18, 1)]);
  }
  function metadata(input) {
    const classic = /\/metadata\/4\/track\/([a-f0-9]{32})(?:[?#]|$)/i.exec(url);
    if (classic) {
      const gid = one(fields(input), 1)?.payload;
      if (gid?.length !== 16 || Array.from(gid, b => b.toString(16).padStart(2, "0")).join("") !== classic[1].toLowerCase()) return input;
      return nativeTrack(input);
    }
    return mapMessage(input, array => {
      if (array.number !== 2 || array.wire !== 2 || one(fields(array.payload), 2, 0)?.value !== 10) return;
      return mapMessage(array.payload, entry => {
        if (entry.number !== 3 || entry.wire !== 2) return;
        const match = /^spotify:track:([A-Za-z0-9]{22})$/.exec(str(fields(entry.payload), 2));
        if (!match) return;
        return mapMessage(entry.payload, any => {
          if (any.number !== 3 || any.wire !== 2) return;
          return mapMessage(any.payload, f => f.number === 2 && f.wire === 2 ? nativeTrack(f.payload, match[1]) : undefined);
        });
      });
    });
  }
  function playerState(input) {
    return mapMessage(input, state => {
      if (state.number !== 3 || state.wire !== 2) return;
      return mapMessage(state.payload, track => {
        if (track.number !== 7 || track.wire !== 2) return;
        const list = fields(track.payload), match = /^spotify:track:([A-Za-z0-9]{22})$/.exec(str(list, 1));
        if (!match || !available(match[1])) return;
        const isFlag = f => f.number === 3 && f.wire === 2 && str(fields(f.payload), 1) === "has_lyrics";
        if (list.some(f => isFlag(f) && str(fields(f.payload), 2) === "true")) return;
        return join([...list.filter(f => !isFlag(f)).map(f => f.raw), blob(3, join([string(1, "has_lyrics"), string(2, "true")]))]);
      });
    });
  }
  async function scroll(input) {
    const top = fields(input), wrapper = top.filter(f => f.number === 1 && f.wire === 2);
    if (wrapper.length !== 1) return input;
    const kept = [], list = fields(wrapper[0].payload); let hasLyrics = false;
    for (const f of list) {
      if (f.number === 1 && f.wire === 2) {
        const section = fields(f.payload);
        if (section.some(s => s.number === 30 && s.wire === 2)) continue;
        if (section.some(s => s.number === 5 && s.wire === 2)) hasLyrics = true;
      }
      kept.push(f.raw);
    }
    const id = /\/scrollsita\/v1\/scroll\/spotify:track:([A-Za-z0-9]{22})(?:[?#]|$)/.exec(url)?.[1];
    if (enabled && id && !hasLyrics) {
      try {
        if (await external(id)) kept.unshift(blob(1, join([blob(5, string(1, "spotify:track:" + id)), blob(23, string(1, "spotify:section:0JQ5DB6s3cssW5Bo6cGq21"))])));
      } catch (_) { console.log("Spotify lyrics: card lookup unavailable"); }
    }
    return join(top.map(f => f === wrapper[0] ? blob(1, join(kept)) : f.raw));
  }
  function readLyrics(input) {
    const top = fields(input), lyric = one(top, 1);
    if (!lyric) return null;
    const list = fields(lyric.payload), lineFields = list.filter(f => f.number === 2 && f.wire === 2);
    if (lineFields.length > MAX_LINES) return null;
    const lines = lineFields.map(f => { const row = fields(f.payload); return { start: one(row, 1, 0)?.value || 0, words: str(row, 2) }; });
    const alternatives = list.filter(f => f.number === 9 && f.wire === 2).map(f => { const row = fields(f.payload); return { language: str(row, 1), lines: row.filter(x => x.number === 2 && x.wire === 2).map(x => text(x.payload)) }; });
    return { top, lyric, list, lines, alternatives };
  }
  const alternative = value => blob(9, join([string(1, value.language), ...value.lines.map(line => string(2, line))]));
  function encodeLyrics(result) {
    return join([
      scalar(1, result.sync),
      ...result.lines.map(line => blob(2, join([scalar(1, line.start), string(2, line.words), ...(line.syllables || []).map(s => blob(3, join([scalar(1, Number(s.startTimeMs)), scalar(2, s.numChars)])))]))),
      string(3, result.provider), string(4, result.providerId), string(5, result.provider),
      scalar(8, Number(result.alternatives.length > 0)), ...result.alternatives.map(alternative),
      ...result.alternatives.map(a => string(19, a.language)),
    ]);
  }
  function response(body, status, format) {
    const headers = { ...($response.headers || {}) };
    for (const key of Object.keys(headers)) if (["content-length", "content-encoding", "transfer-encoding", "content-type", "etag"].includes(key.toLowerCase())) delete headers[key];
    headers["Content-Type"] = format === "json" ? "application/json; charset=utf-8" : "application/x-protobuf";
    headers["Cache-Control"] = "private, no-store";
    return { status, headers, body };
  }
  async function lyrics(input, status, id) {
    const accept = header($request.headers, "accept"), contentType = header($response.headers, "content-type");
    const format = /[?&]format=json(?:&|$)/.test(url) || /application\/json/i.test(accept) || (status === 200 && /application\/json/i.test(contentType)) ? "json" : "proto";
    let document, native;
    if (status === 200) {
      if (format === "json") {
        document = JSON.parse(text(input));
        const lines = document.lyrics?.lines;
        if (Array.isArray(lines) && lines.length <= MAX_LINES && lines.some(line => String(line.words || "").trim())) native = { lines: lines.map(line => ({ start: Number(line.startTimeMs) || 0, words: String(line.words || "") })), alternatives: document.lyrics.alternatives || [] };
      } else native = readLyrics(input);
      if (native && !native.lines.some(line => line.words.trim())) native = null;
    }
    if (native) {
      let translated;
      try { translated = await translations(id, native.lines, native.alternatives); } catch (_) { console.log("Spotify lyrics: translation unavailable"); }
      if (!translated) return {};
      const extra = { language: languageKey(target), lines: translated };
      if (format === "json") {
        document.lyrics.alternatives = [extra, ...native.alternatives]; document.lyrics.showTranslation = true;
        return response(utf8(JSON.stringify(document)), 200, format);
      }
      // Target alternative first, and advertise it in field 19 (the list of
      // available translation languages); without that entry the app keeps
      // showing the bundled English alternative.
      const kept = native.list.filter(f => !(f.number === 8 && f.wire === 0) && !(f.number === 9 && f.wire === 2));
      const existingAlts = native.list.filter(f => f.number === 9 && f.wire === 2).map(f => f.raw);
      const advertised = native.list.some(f => f.number === 19 && f.wire === 2 && languageKey(text(f.payload)) === languageKey(target));
      const payload = join([...kept.map(f => f.raw), scalar(8, 1), alternative(extra), ...existingAlts,
        ...(advertised ? [] : [string(19, extra.language)])]);
      return response(join(native.top.map(f => f === native.lyric ? blob(1, payload) : f.raw)), 200, format);
    }
    const result = await external(id);
    if (!result) return {};
    // Clone cached data so a request with translation disabled cannot erase it.
    const output = { ...result, alternatives: translate ? [...result.alternatives] : [] };
    if (translate) {
      try { const translated = await translations(id, result.lines, output.alternatives); if (translated) output.alternatives.unshift({ language: languageKey(target), lines: translated }); }
      catch (_) { console.log("Spotify lyrics: translation unavailable"); }
    }
    if (format === "json") return response(utf8(JSON.stringify({ lyrics: {
      syncType: ["UNSYNCED", "LINE_SYNCED", "SYLLABLE_SYNCED"][output.sync],
      lines: output.lines.map(line => ({ startTimeMs: String(line.start), words: line.words, syllables: line.syllables || [], endTimeMs: String(line.end || 0) })),
      provider: output.provider, providerLyricsId: output.providerId, providerDisplayName: output.provider, alternatives: output.alternatives, showTranslation: output.alternatives.length > 0,
    }, colors: { background: -16777216, text: -1, highlightText: -1 }, hasVocalRemoval: false })), 200, format);
    const colors = join([int32(1, -16777216), int32(2, -1), int32(3, -1)]);
    return response(join([blob(1, encodeLyrics(output)), blob(2, colors), scalar(3, 0)]), 200, format);
  }
  (async () => {
    try {
      if (!/^https:\/\/(?:[A-Za-z0-9-]+-)?spclient(?:\.wg)?\.spotify\.com(?::443)?\//.test(url)) return $done({});
      const status = Number($response.status || $response.statusCode);
      const input = $response.body === undefined ? new Uint8Array() : bytes($response.body);
      const id = /\/color-lyrics\/v2\/track\/([A-Za-z0-9]{22})(?:\/image\/[^/?#]+)?\/?(?:[?#]|$)/.exec(url)?.[1];
      if (enabled && id && [200, 204, 403, 404].includes(status) && $request.method === "GET") return $done(await lyrics(input, status, id));
      if (status !== 200) return $done({});
      let output;
      if (/\/scrollsita\//.test(url)) output = await scroll(input);
      else if (enabled && /\/(?:extended-metadata\/|metadata\/4\/track\/)/.test(url)) output = metadata(input);
      else if (enabled && /\/connect-state\/v1\/devices\//.test(url)) output = playerState(input);
      const changed = output && (output.length !== input.length || output.some((b, i) => b !== input[i]));
      $done(changed ? response(output, 200, "proto") : {});
    } catch (_) {
      console.log("Spotify lyrics: response kept after lookup or format error");
      $done({});
    }
  })();
})();
