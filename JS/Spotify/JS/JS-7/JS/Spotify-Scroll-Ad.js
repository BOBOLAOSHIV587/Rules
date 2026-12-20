// Spotify 播放页滚动广告过滤（配合“Spotify Premium”会员模块使用）
// 拦 scrollsita 滚动页响应，去掉含 field 30 的广告 section，其余原样保留。
// 解析出错一律原样放行，不影响播放。
(() => {
  const url = String($request.url || "");
  function bytes(value) {
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    throw new Error("unsupported body");
  }
  function join(parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  function integer(value) {
    const out = [];
    do { const b = value % 128; value = Math.floor(value / 128); out.push(b | (value ? 128 : 0)); } while (value);
    return new Uint8Array(out);
  }
  const blob = (n, v) => join([integer(n * 8 + 2), integer(v.length), v]);
  function fields(input) {
    let offset = 0;
    function read(limit) {
      let value = 0;
      for (let i = 0; i < limit; i++) {
        if (offset >= input.length) throw new Error("truncated");
        const b = input[offset++];
        value += (b & 127) * 2 ** (7 * i);
        if (b < 128) return value;
      }
      throw new Error("invalid varint");
    }
    const result = [];
    while (offset < input.length) {
      const start = offset, tag = read(5), number = Math.floor(tag / 8), wire = tag % 8;
      if (!number) throw new Error("invalid tag");
      let payload;
      if (wire === 0) read(10);
      else if (wire === 1 || wire === 5) offset += wire === 1 ? 8 : 4;
      else if (wire === 2) {
        const length = read(5);
        if (length > input.length - offset) throw new Error("invalid length");
        payload = input.subarray(offset, offset + length); offset += length;
      } else throw new Error("unsupported wire");
      if (offset > input.length) throw new Error("truncated field");
      result.push({ number, wire, payload, raw: input.subarray(start, offset) });
    }
    return result;
  }
  try {
    if (!/^https:\/\/(?:[A-Za-z0-9-]+-)?spclient(?:\.wg)?\.spotify\.com(?::443)?\/scrollsita\/v1\/scroll\/spotify:track:[A-Za-z0-9]{22}/.test(url)) return $done({});
    const status = Number($response.status || $response.statusCode);
    if (status !== 200) return $done({});
    const isQX = typeof $task !== "undefined";
    const input = isQX ? new Uint8Array($response.bodyBytes || []) : bytes($response.body);
    const top = fields(input), wrapper = top.filter(f => f.number === 1 && f.wire === 2);
    if (wrapper.length !== 1) return $done({});
    const kept = [];
    let removed = 0;
    for (const f of fields(wrapper[0].payload)) {
      if (f.number === 1 && f.wire === 2 && fields(f.payload).some(s => s.number === 30 && s.wire === 2)) { removed++; continue; }
      kept.push(f.raw);
    }
    if (!removed) return $done({});
    const output = join(top.map(f => f === wrapper[0] ? blob(1, join(kept)) : f.raw));
    const headers = { ...($response.headers || {}) };
    for (const k of Object.keys(headers)) {
      if (["content-length", "content-encoding", "transfer-encoding", "content-type", "etag"].includes(k.toLowerCase())) delete headers[k];
    }
    headers["Content-Type"] = "application/x-protobuf";
    headers["Cache-Control"] = "private, no-store";
    if (isQX) $done({ status: 200, headers, bodyBytes: output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength) });
    else $done({ status: 200, headers, body: output });
  } catch (e) {
    console.log(`Spotify 播放页广告过滤失败，原样放行:${e}`);
    $done({});
  }
})();
