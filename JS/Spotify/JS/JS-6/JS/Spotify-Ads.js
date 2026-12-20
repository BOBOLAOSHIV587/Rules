// Spotify /ads/v*/ads: empty every ad pod in the JSON response.
// Returning an empty pod (the same shape Spotify itself sends when no ad is
// filled) keeps playback flowing, unlike rejecting the request, which makes
// the client retry and can stall the queue.
(() => {
  const args = String(typeof $argument === "string" ? $argument : "");
  if (/(?:^|&)Ads=false(?:&|$)/.test(args)) return $done({});
  try {
    if (Number($response.status || $response.statusCode) !== 200) return $done({});
    let body = $response.body;
    if (ArrayBuffer.isView(body)) body = new TextDecoder().decode(body);
    else if (body instanceof ArrayBuffer) body = new TextDecoder().decode(new Uint8Array(body));
    const data = JSON.parse(body);
    if (!data || typeof data !== "object" || !data.pod || typeof data.pod !== "object") return $done({});
    let removed = 0;
    for (const key of Object.keys(data.pod)) {
      if (Array.isArray(data.pod[key])) { removed += data.pod[key].length; data.pod[key] = []; }
    }
    if (data.ad_decision_tree && typeof data.ad_decision_tree === "object") {
      for (const key of Object.keys(data.ad_decision_tree)) data.ad_decision_tree[key] = ["-", "#", "#"];
    }
    if (!removed) return $done({});
    console.log(`Spotify Ads: emptied ${removed} ad(s)`);
    const headers = { ...($response.headers || {}) };
    for (const key of Object.keys(headers)) {
      if (["content-length", "content-encoding", "transfer-encoding", "etag"].includes(key.toLowerCase())) delete headers[key];
    }
    headers["Content-Type"] = "application/json; charset=utf-8";
    headers["Cache-Control"] = "private, no-store";
    $done({ status: 200, headers, body: JSON.stringify(data) });
  } catch (_) {
    $done({});
  }
})();
