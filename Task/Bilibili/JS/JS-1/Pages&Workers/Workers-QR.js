/**
 * Cloudflare Worker: B站扫码登录二维码 PNG / HTML 渲染服务
 * 路由：
 *   - GET /qr.png?data=...&size=360&quiet=4  -> 返回 image/png
 *   - GET /qr.html?data=...&key=...&ts=...  -> 返回纯前端离线二维码页面
 */

const ECC = [
  [-1,7,10,15,20,26,18,20,24,30,18,20,24,26,30,22,24,28,30,28,28,28,28,30,30,26,28,30,30,30,30,30,30,30,30,30,30,30,30,30,30],
  [-1,10,16,26,18,24,16,18,22,22,26,30,22,22,24,24,28,28,26,26,26,26,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,30],
  [-1,13,22,18,26,18,24,18,22,20,24,28,26,24,20,30,24,28,28,26,30,28,30,30,30,30,28,30,30,30,30,30,30,30,30,30,30,30,30,30,30],
  [-1,17,28,22,16,22,28,26,26,24,28,24,28,22,24,24,30,28,28,26,28,30,24,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30]
];
const BLOCKS = [
  [-1,1,1,1,1,1,2,2,2,2,4,4,4,4,4,6,6,6,6,7,8,8,9,9,10,12,12,12,13,14,15,16,17,18,19,19,20,21,22,24,25],
  [-1,1,1,1,2,2,4,4,4,5,5,5,8,9,9,10,10,11,13,14,16,17,17,18,20,21,23,25,26,28,29,31,33,35,37,38,40,43,45,47,49],
  [-1,1,1,2,2,4,4,6,6,8,8,8,10,12,16,12,17,16,18,21,20,23,23,25,27,29,34,34,35,38,40,43,45,48,51,53,56,59,62,65,68],
  [-1,1,1,2,4,4,4,5,6,8,8,11,11,16,16,18,16,19,21,25,25,25,34,30,32,35,37,40,42,45,48,51,54,57,60,63,66,70,74,77,81]
];

function utf8Bytes(str) {
  const enc = new TextEncoder();
  return Array.from(enc.encode(String(str)));
}

function rawModules(v) {
  let r = (16 * v + 128) * v + 64;
  if (v >= 2) {
    const n = Math.floor(v / 7) + 2;
    r -= (25 * n - 10) * n - 55;
    if (v >= 7) r -= 36;
  }
  return r;
}

function dataWords(v, e) {
  return Math.floor(rawModules(v) / 8) - ECC[e][v] * BLOCKS[e][v];
}

function pushBits(v, n, out) {
  for (let i = n - 1; i >= 0; i--) out.push((v >>> i) & 1);
}

function gfMul(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ (((z >>> 7) & 1) * 285);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function rsDivisor(deg) {
  const r = new Array(deg).fill(0);
  r[deg - 1] = 1;
  let root = 1;
  for (let i = 0; i < deg; i++) {
    for (let j = 0; j < deg; j++) {
      r[j] = gfMul(r[j], root);
      if (j + 1 < deg) r[j] ^= r[j + 1];
    }
    root = gfMul(root, 2);
  }
  return r;
}

function rsRemainder(data, div) {
  const res = new Array(div.length).fill(0);
  for (let i = 0; i < data.length; i++) {
    const f = data[i] ^ res[0];
    for (let j = 0; j < div.length - 1; j++) res[j] = res[j + 1];
    res[div.length - 1] = 0;
    for (let j = 0; j < div.length; j++) res[j] ^= gfMul(div[j], f);
  }
  return res;
}

function qrMatrix(text, eclIndex = 1) {
  const by = utf8Bytes(text);
  let ver = 1;
  for (; ver <= 40; ver++) {
    const used = 4 + (ver < 10 ? 8 : 16) + by.length * 8;
    if (used <= dataWords(ver, eclIndex) * 8) break;
  }
  if (ver > 40) throw new Error('Data too long for QR Code');

  const bits = [];
  pushBits(4, 4, bits);
  pushBits(by.length, ver < 10 ? 8 : 16, bits);
  for (const b of by) pushBits(b, 8, bits);

  const cap = dataWords(ver, eclIndex) * 8;
  for (let i = 0; i < Math.min(4, cap - bits.length); i++) bits.push(0);
  while (bits.length % 8) bits.push(0);
  for (let pad = 236; bits.length < cap; pad ^= 236 ^ 17) pushBits(pad, 8, bits);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    data.push(val);
  }

  const nb = BLOCKS[eclIndex][ver];
  const eccn = ECC[eclIndex][ver];
  const raw = Math.floor(rawModules(ver) / 8);
  const shortN = nb - (raw % nb);
  const shortLen = Math.floor(raw / nb);
  const blocks = [];
  const div = rsDivisor(eccn);
  let k = 0;
  for (let i = 0; i < nb; i++) {
    const cnt = shortLen - eccn + (i < shortN ? 0 : 1);
    const dat = data.slice(k, k + cnt);
    k += cnt;
    const ec = rsRemainder(dat, div);
    if (i < shortN) dat.push(0);
    blocks.push(dat.concat(ec));
  }

  const all = [];
  for (let i = 0; i < blocks[0].length; i++) {
    for (let j = 0; j < nb; j++) {
      if (i !== shortLen - eccn || j >= shortN) all.push(blocks[j][i]);
    }
  }

  const n = ver * 4 + 17;
  const m = Array.from({ length: n }, () => new Array(n).fill(false));
  const f = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (x, y, d) => { m[y][x] = !!d; f[y][x] = true; };

  for (let i = 0; i < n; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }

  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx, y = cy + dy;
        if (x >= 0 && x < n && y >= 0 && y < n) {
          const z = Math.max(Math.abs(dx), Math.abs(dy));
          set(x, y, z !== 2 && z !== 4);
        }
      }
    }
  };
  finder(3, 3);
  finder(n - 4, 3);
  finder(3, n - 4);

  const align = [];
  if (ver > 1) {
    const na = Math.floor(ver / 7) + 2;
    const step = Math.floor((ver * 8 + na * 3 + 5) / (na * 4 - 4)) * 2;
    align.push(6);
    for (let pos = n - 7; align.length < na; pos -= step) align.splice(1, 0, pos);
  }
  for (let i = 0; i < align.length; i++) {
    for (let j = 0; j < align.length; j++) {
      if (!((i === 0 && j === 0) || (i === 0 && j === align.length - 1) || (i === align.length - 1 && j === 0))) {
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            set(align[i] + dx, align[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
          }
        }
      }
    }
  }

  const format = (mask) => {
    const fmt = [1, 0, 3, 2][eclIndex] * 8 + mask;
    let rem = fmt;
    for (let z = 0; z < 10; z++) rem = (rem << 1) ^ ((rem >>> 9) * 1335);
    const val = ((fmt << 10) | rem) ^ 21522;
    const bit = (x, i) => ((x >>> i) & 1) !== 0;
    for (let q = 0; q <= 5; q++) set(8, q, bit(val, q));
    set(8, 7, bit(val, 6));
    set(8, 8, bit(val, 7));
    set(7, 8, bit(val, 8));
    for (let q = 9; q < 15; q++) set(14 - q, 8, bit(val, q));
    for (let q = 0; q < 8; q++) set(n - 1 - q, 8, bit(val, q));
    for (let q = 8; q < 15; q++) set(8, n - 15 + q, bit(val, q));
    set(8, n - 8, true);
  };
  format(0);

  if (ver >= 7) {
    let rv = ver;
    for (let i = 0; i < 12; i++) rv = (rv << 1) ^ ((rv >>> 11) * 7973);
    const vv = (ver << 12) | rv;
    for (let i = 0; i < 18; i++) {
      const cl = ((vv >>> i) & 1) !== 0;
      const x = n - 11 + (i % 3);
      const y = Math.floor(i / 3);
      set(x, y, cl);
      set(y, x, cl);
    }
  }

  let bitidx = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < n; vert++) {
      for (let j = 0; j < 2; j++) {
        const xx = right - j;
        const up = ((right + 1) & 2) === 0;
        const yy = up ? n - 1 - vert : vert;
        if (!f[yy][xx] && bitidx < all.length * 8) {
          m[yy][xx] = ((all[bitidx >>> 3] >>> (7 - (bitidx & 7))) & 1) !== 0;
          bitidx++;
        }
      }
    }
  }

  const masked = (mask, x, y) => {
    switch (mask) {
      case 0: return (x + y) % 2 === 0;
      case 1: return y % 2 === 0;
      case 2: return x % 3 === 0;
      case 3: return (x + y) % 3 === 0;
      case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
      case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
      case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
      default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    }
  };

  const penalty = () => {
    let score = 0;
    const addHist = (h, r) => { h.unshift(r); h.pop(); };
    const count = (h) => {
      const n1 = h[1];
      const core = n1 > 0 && h[2] === n1 && h[3] === n1 && h[4] === n1 && h[5] === n1;
      return (core && h[0] >= n1 * 4 && h[6] >= n1 ? 1 : 0) + (core && h[6] >= n1 * 4 && h[0] >= n1 ? 1 : 0);
    };
    const term = (color, r, h) => { if (color) { addHist(h, r); r = 0; } addHist(h, r); return count(h); };

    for (let axis = 0; axis < 2; axis++) {
      for (let line = 0; line < n; line++) {
        let rc = false, run = 0;
        const hist = [0, 0, 0, 0, 0, 0, 0];
        for (let t = 0; t < n; t++) {
          const x = axis ? line : t;
          const y = axis ? t : line;
          const c = m[y][x];
          if (c === rc) {
            run++;
            if (run === 5) score += 3;
            else if (run > 5) score++;
          } else {
            addHist(hist, run);
            if (!rc) score += count(hist) * 40;
            rc = c;
            run = 1;
          }
        }
        score += term(rc, run, hist) * 40;
      }
    }
    for (let y = 0; y < n - 1; y++) {
      for (let x = 0; x < n - 1; x++) {
        if (m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) score += 3;
      }
    }
    let dark = 0;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (m[y][x]) dark++;
    score += (Math.ceil(Math.abs(dark * 20 - n * n * 10) / (n * n)) - 1) * 10;
    return score;
  };

  let best = 0, bestScore = 1e9;
  for (let mask = 0; mask < 8; mask++) {
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!f[y][x] && masked(mask, x, y)) m[y][x] = !m[y][x];
    format(mask);
    const sc = penalty();
    if (sc < bestScore) { bestScore = sc; best = mask; }
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!f[y][x] && masked(mask, x, y)) m[y][x] = !m[y][x];
  }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!f[y][x] && masked(best, x, y)) m[y][x] = !m[y][x];
  format(best);
  return { size: n, matrix: m };
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes) {
  let s1 = 1, s2 = 0;
  for (let i = 0; i < bytes.length; i++) {
    s1 = (s1 + bytes[i]) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  return ((s2 << 16) | s1) >>> 0;
}

function pngChunk(type, data) {
  const t = [type.charCodeAt(0), type.charCodeAt(1), type.charCodeAt(2), type.charCodeAt(3)];
  const len = data.length;
  const out = new Uint8Array(12 + len);
  out[0] = (len >>> 24) & 0xff; out[1] = (len >>> 16) & 0xff; out[2] = (len >>> 8) & 0xff; out[3] = len & 0xff;
  out.set(t, 4);
  out.set(data, 8);
  const crcInput = new Uint8Array(4 + len);
  crcInput.set(t, 0);
  crcInput.set(data, 4);
  const c = crc32(crcInput);
  out[8 + len] = (c >>> 24) & 0xff; out[9 + len] = (c >>> 16) & 0xff; out[10 + len] = (c >>> 8) & 0xff; out[11 + len] = c & 0xff;
  return out;
}

function encodeQrPng(text, targetSize = 360, quiet = 4) {
  const { size, matrix } = qrMatrix(text, 1);
  const totalModules = size + quiet * 2;
  const scale = Math.max(4, Math.floor(targetSize / totalModules));
  const w = totalModules * scale;
  const h = w;
  const rowBytes = Math.ceil(w / 8);
  const raw = new Uint8Array(h * (1 + rowBytes));

  for (let y = 0; y < h; y++) {
    const rowStart = y * (1 + rowBytes);
    raw[rowStart] = 0;
    const my = Math.floor(y / scale) - quiet;
    for (let x = 0; x < w; x++) {
      const mx = Math.floor(x / scale) - quiet;
      const dark = mx >= 0 && mx < size && my >= 0 && my < size && matrix[my][mx];
      if (dark) raw[rowStart + 1 + (x >>> 3)] &= ~(128 >>> (x & 7));
    }
  }
  raw.fill(0xff);
  for (let y = 0; y < h; y++) {
    const rowStart = y * (1 + rowBytes);
    raw[rowStart] = 0;
    const my = Math.floor(y / scale) - quiet;
    for (let x = 0; x < w; x++) {
      const mx = Math.floor(x / scale) - quiet;
      const dark = mx >= 0 && mx < size && my >= 0 && my < size && matrix[my][mx];
      if (dark) raw[rowStart + 1 + (x >>> 3)] &= ~(128 >>> (x & 7));
    }
  }

  // Uncompressed zlib (stored blocks)
  const blocks = [];
  let p = 0;
  while (p < raw.length) {
    const n = Math.min(65535, raw.length - p);
    const last = (p + n === raw.length) ? 1 : 0;
    const hdr = new Uint8Array(5 + n);
    hdr[0] = last;
    hdr[1] = n & 0xff; hdr[2] = (n >>> 8) & 0xff;
    hdr[3] = (~n) & 0xff; hdr[4] = ((~n) >>> 8) & 0xff;
    hdr.set(raw.subarray(p, p + n), 5);
    blocks.push(hdr);
    p += n;
  }
  const ad = adler32(raw);
  const blocksLen = blocks.reduce((acc, b) => acc + b.length, 0);
  const zdata = new Uint8Array(2 + blocksLen + 4);
  zdata[0] = 0x78; zdata[1] = 0x01;
  let off = 2;
  for (const b of blocks) { zdata.set(b, off); off += b.length; }
  zdata[off] = (ad >>> 24) & 0xff; zdata[off + 1] = (ad >>> 16) & 0xff;
  zdata[off + 2] = (ad >>> 8) & 0xff; zdata[off + 3] = ad & 0xff;

  const ihdrData = new Uint8Array(13);
  ihdrData[0] = (w >>> 24) & 0xff; ihdrData[1] = (w >>> 16) & 0xff; ihdrData[2] = (w >>> 8) & 0xff; ihdrData[3] = w & 0xff;
  ihdrData[4] = (h >>> 24) & 0xff; ihdrData[5] = (h >>> 16) & 0xff; ihdrData[6] = (h >>> 8) & 0xff; ihdrData[7] = h & 0xff;
  ihdrData[8] = 1; // 1-bit grayscale

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = pngChunk('IHDR', ihdrData);
  const idat = pngChunk('IDAT', zdata);
  const iend = pngChunk('IEND', new Uint8Array(0));

  const png = new Uint8Array(sig.length + ihdr.length + idat.length + iend.length);
  png.set(sig, 0);
  png.set(ihdr, sig.length);
  png.set(idat, sig.length + ihdr.length);
  png.set(iend, sig.length + ihdr.length + idat.length);
  return png;
}

function renderHtml(urlObj) {
  const data = urlObj.searchParams.get('data') || '';
  const key = urlObj.searchParams.get('key') || '';
  const ts = Number(urlObj.searchParams.get('ts') || 0);
  const imgSrc = data ? `/qr.png?data=${encodeURIComponent(data)}&size=480&quiet=4` : '';
  const age = ts ? Math.max(0, Math.floor(Date.now() / 1000) - ts) : 0;

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>B站扫码登录</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 24px; text-align: center; background: #f6f7f9; color: #222; margin: 0; }
    .card { max-width: 360px; margin: 0 auto; background: #fff; border-radius: 16px; padding: 20px; box-shadow: 0 6px 24px rgba(0,0,0,.06); }
    img { width: 260px; height: 260px; image-rendering: pixelated; border-radius: 10px; background: #fff; }
    .tip { font-size: 14px; color: #555; line-height: 1.6; margin-top: 12px; }
    .meta { margin-top: 14px; font-size: 12px; color: #666; word-break: break-all; background: #f2f3f5; padding: 10px; border-radius: 8px; text-align: left; }
  </style>
</head>
<body>
  <div class="card">
    <h2>B站扫码登录</h2>
    ${data ? `<img src="${imgSrc}" alt="B站登录二维码" />` : '<p>缺少 data 参数</p>'}
    <p class="tip">长按二维码存入相册（或直接截图），切回 <b>哔哩哔哩 App</b> 扫一扫选择相册图片确认。</p>
    <div class="meta">key: ${escapeHtml(key || '-')}<br/>age: ${ts ? age + 's' : '-'}<br/>data: ${escapeHtml(data || '-')}</div>
  </div>
</body>
</html>`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/qr.png') {
      const data = url.searchParams.get('data') || '';
      if (!data) return new Response('Missing data', { status: 400 });
      const size = Math.min(1024, Math.max(120, Number(url.searchParams.get('size') || 360)));
      const quiet = Math.min(16, Math.max(0, Number(url.searchParams.get('quiet') || 4)));
      try {
        const png = encodeQrPng(data, size, quiet);
        return new Response(png, {
          status: 200,
          headers: {
            'Content-Type': 'image/png',
            'Cache-Control': 'no-store, max-age=0',
            'Access-Control-Allow-Origin': '*'
          }
        });
      } catch (e) {
        return new Response(String(e && e.message ? e.message : e), { status: 400 });
      }
    }

    if (url.pathname === '/qr.html' || url.pathname === '/') {
      return new Response(renderHtml(url), {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store, max-age=0'
        }
      });
    }

    return new Response('Not Found', { status: 404 });
  }
};
