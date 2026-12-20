// Browsita search response: the sponsored block rides in top-level field 6.
// Rename that field's tag to an unknown field (15) so the client skips it.
// Based on Reukix/ukix Spotify-search.js (MIT); rewritten to parse top-level
// protobuf fields properly instead of scanning raw bytes for 0x32, which
// could match inside another field's payload and corrupt the response.
(() => {
  const args = String(typeof $argument === "string" ? $argument : "");
  if (/(?:^|&)Ads=false(?:&|$)/.test(args)) return $done({});
  try {
    if (Number($response.status || $response.statusCode) !== 200) return $done({});
    const body = $response.body;
    let bytes;
    if (ArrayBuffer.isView(body)) bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    else if (body instanceof ArrayBuffer) bytes = new Uint8Array(body);
    else if (Array.isArray(body)) bytes = new Uint8Array(body);
    else return $done({});

    const readVarint = (offset) => {
      let value = 0;
      for (let i = 0; i < 5 && offset < bytes.length; i++) {
        const byte = bytes[offset++];
        value += (byte & 0x7f) * 2 ** (i * 7);
        if (value > 0xffffffff) throw new Error("varint overflow");
        if (byte < 0x80) return { value, offset };
      }
      throw new Error("invalid varint");
    };

    let offset = 0, changed = false;
    const out = new Uint8Array(bytes);
    while (offset < bytes.length) {
      const tagStart = offset;
      const tag = readVarint(offset);
      const number = Math.floor(tag.value / 8), wire = tag.value % 8;
      if (!number) throw new Error("invalid field");
      offset = tag.offset;
      if (wire === 0) {
        let count = 0;
        while (true) {
          if (offset >= bytes.length || count === 10) throw new Error("invalid scalar");
          const byte = bytes[offset++];
          if (++count === 10 && byte > 1) throw new Error("scalar overflow");
          if (byte < 0x80) break;
        }
      } else if (wire === 1 || wire === 5) {
        offset += wire === 1 ? 8 : 4;
      } else if (wire === 2) {
        const length = readVarint(offset);
        offset = length.offset + length.value;
        // Sponsored payloads are large; small field 6 values are real data.
        if (number === 6 && length.value > 12000 && tagStart + 1 === tag.offset) {
          out[tagStart] = 0x7a; // field 15, wire 2: unknown to the client
          changed = true;
          console.log("Spotify Search: hid sponsored block");
        }
      } else {
        throw new Error("unsupported wire type");
      }
      if (offset > bytes.length) throw new Error("truncated field");
    }
    $done(changed ? { body: out } : {});
  } catch (_) {
    $done({});
  }
})();
