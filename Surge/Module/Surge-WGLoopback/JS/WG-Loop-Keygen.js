// ============================================================
// 𝓦𝓰𝓛𝓸𝓸𝓹𝓫𝓪𝓬𝓴 · 检查 + 生成密钥（合并版）
// 面板「𝓦𝓰𝓛𝓸𝓸𝓹𝓫𝓪𝓬𝓴」点右上角刷新 → 执行本脚本：
//   1. 读取当前配置，逐项检查（Proxy / Rule / WireGuard 段 / 路由）
//   2. 全部通过 → 😋 𝐿𝑜𝑜𝓅𝒷𝒶𝒸𝓀 𝒪𝒦
//   3. 缺 [WireGuard local-loop-a/b] 段（且由用户点按触发）→ 随机生成一对
//      新 X25519 密钥 + 随机端口 / A 端地址 / MTU（10.7.0.1 固定），
//      并通过 $httpAPI 直接写入 profile 对应的两个段，
//      随后自动重载配置，提示去「策略」看 LocalLoop-A/B
//   4. 缺 tun-included-routes 的 10.7.0.1/32 → 顺手补上
//   5. 其它问题逐条列出 😅
// $httpAPI 走 Surge 脚本引擎内部通道：不需要开启 HTTP API、也不联网。
// ============================================================

var P = (1n << 255n) - 19n;
var A24 = 121665n;

function modPow(b, e, m) {
  var r = 1n; b %= m;
  while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; }
  return r;
}
function cswap(swap, a, b) { return swap ? [b, a] : [a, b]; }
function x25519(k, u) {
  var x1 = u, x2 = 1n, z2 = 0n, x3 = u, z3 = 1n, swap = 0;
  for (var t = 254; t >= 0; t--) {
    var kt = Number((k >> BigInt(t)) & 1n);
    swap ^= kt;
    var s = cswap(swap, x2, x3); x2 = s[0]; x3 = s[1];
    s = cswap(swap, z2, z3); z2 = s[0]; z3 = s[1];
    swap = kt;
    var A = (x2 + z2) % P, AA = (A * A) % P;
    var B = (x2 - z2 + P) % P, BB = (B * B) % P;
    var E = (AA - BB + P) % P;
    var C = (x3 + z3) % P, D = (x3 - z3 + P) % P;
    var DA = (D * A) % P, CB = (C * B) % P;
    var t1 = (DA + CB) % P; x3 = (t1 * t1) % P;
    var t2 = (DA - CB + P) % P; z3 = (x1 * ((t2 * t2) % P)) % P;
    x2 = (AA * BB) % P;
    z2 = (E * ((AA + A24 * E) % P)) % P;
  }
  var s2 = cswap(swap, x2, x3); x2 = s2[0]; x3 = s2[1];
  s2 = cswap(swap, z2, z3); z2 = s2[0]; z3 = s2[1];
  return (x2 * modPow(z2, P - 2n, P)) % P;
}
function bytesToBig(b) { var n = 0n; for (var i = b.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(b[i]); return n; }
function bigToBytes(n) { var b = new Uint8Array(32); for (var i = 0; i < 32; i++) { b[i] = Number(n & 255n); n >>= 8n; } return b; }
function clamp(b) { b = b.slice(0); b[0] &= 248; b[31] &= 127; b[31] |= 64; return b; }
function b64(u) { var s = ""; for (var i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s); }
function unb64(s) { var bin = atob(s), u = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
function pubOf(priv) { var k = bytesToBig(clamp(unb64(priv))); var u = new Uint8Array(32); u[0] = 9; return b64(bigToBytes(x25519(k, bytesToBig(u)))); }
function dh(priv, pub) { return b64(bigToBytes(x25519(bytesToBig(clamp(unb64(priv))), bytesToBig(unb64(pub))))); }
function gen() { var b = new Uint8Array(32); crypto.getRandomValues(b); return b64(clamp(b)); }

function has(text, re) { return new RegExp(re).test(text); }

function section(text, name) {
  var m = text.match(new RegExp("\\[" + name + "\\][\\s\\S]*?(?=\\n\\[|$)"));
  return m ? m[0] : "";
}
function valueOf(block, key) {
  var m = block.match(new RegExp("^\\s*" + key + "\\s*=\\s*(.+?)\\s*$", "m"));
  return m ? m[1] : "";
}

function ok(content) {
  if (!content && typeof __wgIps !== "undefined" && __wgIps) content = "😋 𝐿𝑜𝑜𝓅𝒷𝒶𝒸𝓀 𝒪𝒦\nA " + __wgIps.ipa + " · B " + __wgIps.ipb;
  return { title: "𝓦𝓰𝓛𝓸𝓸𝓹𝓫𝓪𝓬𝓴", content: content || "😋 𝐿𝑜𝑜𝓅𝒷𝒶𝒸𝓀 𝒪𝒦", style: "good", icon: "checkmark.circle.fill", "icon-color": "#34C759" };
}

function bad(fails) {
  return {
    title: "𝓦𝓰𝓛𝓸𝓸𝓹𝓫𝓪𝓬𝓴 · " + fails.length + " 项异常",
    content: fails.map(function (f) { return "😅 " + f; }).join("\n"),
    style: "error", icon: "exclamationmark.triangle.fill", "icon-color": "#FF3B30"
  };
}
function done4(out) {
  $done({ title: out.title, content: out.content, style: out.style, icon: out.icon, "icon-color": out["icon-color"] });
}

var SELF_IP_B = "10.7.0.1";   // 固定：回环目标（[Rule] / tun-included-routes 里写死的）

// 每次生成都随机：A 端隧道内地址、两边监听端口、MTU
function randInt(lo, hi) {
  var span = hi - lo + 1;
  var lim = Math.floor(4294967296 / span) * span;
  var b = new Uint32Array(1);
  do { crypto.getRandomValues(b); } while (b[0] >= lim);
  return lo + (b[0] % span);
}
function randSelfIpA() { return "10." + randInt(200, 250) + "." + randInt(1, 254) + "." + randInt(2, 254); }
function randPort() { return String(randInt(40000, 60000)); }
function randMtu() { return String(1280 + randInt(0, 6) * 10); }   // 1280..1340

function buildSectionA(ka, pubB, ipA, portA, portB, mtu) {
  return [
    "private-key = " + ka,
    "self-ip = " + ipA,
    "mtu = " + mtu,
    "listen-port = " + portA,
    "allow-peer-access = true",
    "peer = (public-key = " + pubB + ", allowed-ips = " + SELF_IP_B + "/32, endpoint = 127.0.0.1:" + portB + ", keepalive = 25)"
  ].join("\n");
}
function buildSectionB(kb, pubA, ipA, portA, portB, mtu) {
  return [
    "private-key = " + kb,
    "self-ip = " + SELF_IP_B,
    "mtu = " + mtu,
    "listen-port = " + portB,
    "allow-peer-access = true",
    "peer-passthrough-ports = 1-65535",
    "peer = (public-key = " + pubA + ", allowed-ips = " + ipA + "/32, endpoint = 127.0.0.1:" + portA + ")"
  ].join("\n");
}

function checkProfile(profile) {
  var fails = [];
  var a = section(profile, "WireGuard local-loop-a");
  var b = section(profile, "WireGuard local-loop-b");
  var missingWg = (!a || !b);

  var ruleSec = section(profile, "Rule");
  if (!(has(profile, "LocalLoop-A\\s*=\\s*wireguard") && has(profile, "LocalLoop-B\\s*=\\s*wireguard")))
    fails.push("[Proxy] 缺 LocalLoop-A/B");
  if (!has(ruleSec, "IP-CIDR,10\\.7\\.0\\.1/32,LocalLoop-A,no-resolve"))
    fails.push("[Rule] 缺 10.7.0.1 → LocalLoop-A");

  if (missingWg) fails.push("缺 WireGuard 段");
  else {
    if (valueOf(a, "private-key") === "" || valueOf(b, "private-key") === "") fails.push("私钥为空");
    var pa = valueOf(a, "listen-port"), pb = valueOf(b, "listen-port");
    var ipa = valueOf(a, "self-ip"), ipb = valueOf(b, "self-ip");
    var epA = (a.match(/endpoint\s*=\s*127\.0\.0\.1:(\d+)/) || [])[1] || "";
    var epB = (b.match(/endpoint\s*=\s*127\.0\.0\.1:(\d+)/) || [])[1] || "";
    if (!pa || !pb) fails.push("缺 listen-port");
    else if (epA !== pb || epB !== pa) fails.push("endpoint 没互指 127.0.0.1");
    if (!ipa || !ipb) fails.push("缺 self-ip");
    else {
      var ipRe = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
      if (!ipRe.test(ipa) || !ipRe.test(ipb)) fails.push("self-ip 格式不对");
      else {
        if (ipb === ipa) fails.push("a/b self-ip 相同");
        if (!has(b, "allowed-ips\\s*=\\s*" + ipa.replace(/\./g, "\\.") + "/32")) fails.push("b 的 allowed-ips 不是 a 的 self-ip");
      }
    }
    if (!has(b, "peer-passthrough-ports\\s*=\\s*1-65535")) fails.push("缺 peer-passthrough-ports = 1-65535");
    if (!has(profile, "allow-peer-access\\s*=\\s*true")) fails.push("缺 allow-peer-access = true");
  }

  var general = section(profile, "General");
  var rewrite = section(profile, "IP Rewrite");
  var missingTun = !has(general, "tun-included-routes[^\\n]*10\\.7\\.0\\.1/32");
  if (missingTun) fails.push("tun-included-routes 缺 10.7.0.1/32");
  if (!has(profile, "application/pairing\\+tlv8")) fails.push("缺 pairing 关键字");
  if (has(rewrite, "10\\.7\\.0\\.1")) fails.push("IP Rewrite 占用了 10.7.0.1");
  return { fails: fails, missingWg: missingWg, missingTun: missingTun, ipa: (typeof ipa!=="undefined"?ipa:""), ipb: (typeof ipb!=="undefined"?ipb:"") };
}

function postSection(name, content, cb) {
  $httpAPI("POST", "/v1/profiles/section", { name: name, content: content }, function (r) {
    if (r && r.error) cb(r.error); else cb("");
  });
}

// 把当前 General 段里补上 tun-included-routes（保留原有内容，不丢别的行）
function patchTun(profile, cb) {
  var gen = section(profile, "General");
  var body = gen.replace(/^\[General\]\s*\n?/, "").replace(/\s+$/, "");
  var lines = body.split("\n");
  var found = -1;
  for (var i = 0; i < lines.length; i++) {
    if (/^\s*tun-included-routes\s*=/.test(lines[i])) { found = i; break; }
  }
  if (found >= 0) {
    var cur = lines[found].split("=")[1] || "";
    if (/(^|,)\s*10\.7\.0\.1\/32\s*(,|$)/.test(cur)) { cb(""); return; }
    lines[found] = lines[found].replace(/\s*$/, "") + ", 10.7.0.1/32";
  } else {
    lines.push("tun-included-routes = 10.7.0.1/32");
  }
  postSection("General", lines.join("\n"), cb);
}

function run() {
  var trigger = "";
  try { trigger = String($trigger || ""); } catch (e) {}
  var manual = (trigger === "button" || trigger === "intent");

  $httpAPI("GET", "/v1/profiles/current?sensitive=1", null, function (resp) {
    var profile = (resp && resp.profile) || "";
    if (!profile) { done4(bad(["读取配置失败"])); return; }
    var st = checkProfile(profile); __wgIps = st;

    // ---- 自动修复：缺 WireGuard 段 → 生成并写入 ----
    if (st.missingWg && manual) {
      var ka = gen(), kb = gen();
      var pubA = pubOf(ka), pubB = pubOf(kb);
      if (dh(ka, pubB) !== dh(kb, pubA)) { done4(bad(["密钥自检失败"])); return; }
      var ipA = "10.7.0.2", portA = "51821", portB = "51822";
      var mtu = "1280";
      postSection("WireGuard local-loop-a", buildSectionA(ka, pubB, ipA, portA, portB, mtu), function (e1) {
        if (e1) { done4(bad(["写入 a 段失败：" + e1])); return; }
        postSection("WireGuard local-loop-b", buildSectionB(kb, pubA, ipA, portA, portB, mtu), function (e2) {
          if (e2) { done4(bad(["写入 b 段失败：" + e2])); return; }
          done4({
            title: "𝓦𝓰𝓛𝓸𝓸𝓹𝓫𝓪𝓬𝓴 · 已生成",
            content: "😋 已写入新配置\nA 10.7.0.2 · B 10.7.0.1",
            style: "good", icon: "key.fill", "icon-color": "#0A84FF"
          });
        });
      });
      return;
    }

    // ---- 自动修复：缺 tun 路由 → 补上 ----
    if (st.missingTun && manual && !st.missingWg) {
      patchTun(profile, function (e) {
        if (e) { done4(bad(["补 tun 路由失败：" + e])); return; }
        var rest = st.fails.filter(function (f) { return f.indexOf("tun-included-routes") < 0; });
        if (rest.length === 0) done4(ok());
        else done4(bad(rest));
      });
      return;
    }

    if (st.fails.length === 0) { done4(ok()); return; }
    if (st.missingWg && !manual) {
      done4(bad(st.fails.concat(["点「刷新」自动生成并写入"])));
      return;
    }
    done4(bad(st.fails));
  });
}

try { run(); } catch (e) { $done({ title: "𝓦𝓰𝓛𝓸𝓸𝓹𝓫𝓪𝓬𝓴 · 异常", content: "😅 读取配置失败", style: "error" }); }
