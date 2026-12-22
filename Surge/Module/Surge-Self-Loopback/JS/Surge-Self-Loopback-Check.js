// ============================================================
// Surge 同机双 WireGuard 回环 —— 信息面板「检查」脚本
// 只读当前配置；一行状态 + 失败时才出现的清单
// ============================================================

function has(text, re) { return new RegExp(re).test(text); }

function section(text, name) {
  var m = text.match(new RegExp("\\[" + name + "\\][\\s\\S]*?(?=\\n\\[|$)"));
  return m ? m[0] : "";
}

function valueOf(block, key) {
  var m = block.match(new RegExp("^\\s*" + key + "\\s*=\\s*(.+?)\\s*$", "m"));
  return m ? m[1] : "";
}

function buildReport(profile) {
  var fails = [];

  // 1. 配置：profile 里需手工加的两行 + 规则
  var ruleSec = section(profile, "Rule");
  if (!(has(profile, "LocalLoop-A\\s*=\\s*wireguard") && has(profile, "LocalLoop-B\\s*=\\s*wireguard")))
    fails.push("[Proxy] 缺 LocalLoop-A/B");
  if (!has(ruleSec, "IP-CIDR,10\\.7\\.0\\.1/32,LocalLoop-A,no-resolve"))
    fails.push("[Rule] 缺 10.7.0.1 → LocalLoop-A");

  // 2. 隧道
  var a = section(profile, "WireGuard local-loop-a");
  var b = section(profile, "WireGuard local-loop-b");
  if (!a || !b) fails.push("缺 WireGuard 段");
  else {
    if (valueOf(a, "private-key") === "" || valueOf(b, "private-key") === "") fails.push("私钥为空");
    if (valueOf(a, "listen-port") !== "35481" || valueOf(b, "listen-port") !== "35482") fails.push("监听端口不是 35481 / 35482");
    if (!has(a, "endpoint\\s*=\\s*127\\.0\\.0\\.1:35482") || !has(b, "endpoint\\s*=\\s*127\\.0\\.0\\.1:35481")) fails.push("endpoint 没互指 127.0.0.1");
    if (!has(b, "peer-passthrough-ports\\s*=\\s*1-65535")) fails.push("缺 peer-passthrough-ports = 1-65535");
    if (!has(profile, "allow-peer-access\\s*=\\s*true")) fails.push("缺 allow-peer-access = true");
  }

  // 3. 路由
  var general = section(profile, "General");
  var rewrite = section(profile, "IP Rewrite");
  if (!has(general, "tun-included-routes[^\\n]*10\\.7\\.0\\.1/32")) fails.push("tun-included-routes 缺 10.7.0.1/32");
  if (!has(profile, "application/pairing\\+tlv8")) fails.push("缺 pairing 关键字");
  if (has(rewrite, "10\\.7\\.0\\.1")) fails.push("IP Rewrite 占用了 10.7.0.1");

  if (fails.length === 0) {
    // 正常：沿用上一版的极简样式
    return {
      title: "𝓦𝓖𝓛𝓸𝓸𝓹𝓫𝓪𝓬𝓴",
      content: "😋 𝓟𝓪𝓼𝓼𝓮𝓭 ✅",
      style: "good",
      icon: "checkmark.circle.fill",
      "icon-color": "#34C759",
      fail: 0
    };
  }
  // 异常：标题带数量，逐条列出失败项
  return {
    title: "𝓦𝓖𝓛𝓸𝓸𝓹𝓫𝓪𝓬𝓴 · " + fails.length + " 项异常",
    content: fails.map(function (f) { return "😅 " + f; }).join("\n"),
    style: "error",
    icon: "exclamationmark.triangle.fill",
    "icon-color": "#FF3B30",
    fail: fails.length
  };
}

try {
  $httpAPI("GET", "/v1/profiles/current", null, function (resp) {
    var profile = "";
    try {
      profile = (resp && (resp.profile || (resp.result && resp.result.profile))) || "";
    } catch (e) {}
    var r = buildReport(profile);
    var out = { title: r.title, content: r.content, style: r.style, icon: r.icon, "icon-color": r["icon-color"] };
    $done(out);
  });
} catch (e) {
  $done({ title: "𝓦𝓖𝓛𝓸𝓸𝓹𝓫𝓪𝓬𝓴 · 异常", content: "😅 读取配置失败", style: "error" });
}
