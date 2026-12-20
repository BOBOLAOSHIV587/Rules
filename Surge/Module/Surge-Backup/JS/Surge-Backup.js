// surge-backup.js v2 — 每天自动把 Surge 配置 + 日志摘要同步到 GitHub 私有仓库
// 依据 Surge 官方 HTTP API 文档（manual.nssurge.com/tools/http-api.html）：
//   GET /v1/profiles/current?sensitive=0|1  当前配置全文（0=敏感字段打码）
//   GET /v1/modules /v1/rules /v1/policy_groups /v1/scripting  清单与统计
//   GET /v1/events 事件中心 /v1/requests/recent 最近请求 /v1/traffic 流量
// 说明：Surge 没有导出日志文件全文的 API，日志文件上传的是事件+最近请求+流量摘要。
// Token 只从模块参数读，绝不打印、不写进上传内容。
(function () {
  "use strict";

  // ---------- 参数 ----------
  function parseArgs(s) {
    var out = {};
    String(s || "").split("&").forEach(function (kv) {
      var i = kv.indexOf("=");
      if (i > 0) out[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
    });
    return out;
  }
  var args = parseArgs(typeof $argument !== "undefined" ? $argument : "");
  var TOKEN = args.TOKEN || "";
  var REPO = args.REPO || "thebestthing/muse-backup";
  var DIR = (args.DIR || "surge").replace(/^\/+|\/+$/g, "");
  var SENSITIVE = /^(1|true|yes)$/i.test(args.SENSITIVE || "");
  var NOTIFY_OK = !/^(0|false|no)$/i.test(args.NOTIFY || "true");
  var BRANCH = (args.BRANCH || "main").trim() || "main";
  var LOG_MODE = /^(daily|latest|off)$/i.test(args.LOG || "") ? args.LOG.toLowerCase() : "daily";
  var ARCHIVE = /^(1|true|yes)$/i.test(args.ARCHIVE || "");
  var SUMMARY_ON = !/^(0|false|no)$/i.test(args.SUMMARY || "true");

  var finished = false;
  function finish(ok, msg) {
    if (finished) return; finished = true;
    try {
      $persistentStore.write(JSON.stringify({
        time: new Date().toISOString(), ok: ok, msg: msg, repo: REPO, dir: DIR
      }), "surge-backup-last");
    } catch (e) {}
    if (!ok || NOTIFY_OK) {
      try { $notification.post("Surge 配置同步" + (ok ? "成功" : "失败"), REPO + "/" + DIR, msg); } catch (e) {}
    }
    $done({});
  }
  setTimeout(function () { finish(false, "超时未完成"); }, 110000);

  if (!TOKEN || TOKEN.indexOf("{{{") === 0) {
    finish(false, "未填 GitHub Token：模块参数 TOKEN 里填 fine-grained token");
    return;
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(REPO)) { finish(false, "仓库格式不对，应为 owner/repo"); return; }

  // ---------- 工具 ----------
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  var now = new Date();
  var dateStr = now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate());
  var timeStr = dateStr + " " + pad(now.getHours()) + ":" + pad(now.getMinutes());

  // UTF-8 安全 base64（GitHub Contents API 要求）
  function b64(str) {
    var bytes = unescape(encodeURIComponent(str));
    var chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    var out = "", i;
    for (i = 0; i + 2 < bytes.length; i += 3) {
      var n = (bytes.charCodeAt(i) << 16) | (bytes.charCodeAt(i + 1) << 8) | bytes.charCodeAt(i + 2);
      out += chars[(n >> 18) & 63] + chars[(n >> 12) & 63] + chars[(n >> 6) & 63] + chars[n & 63];
    }
    var rem = bytes.length - i;
    if (rem === 1) {
      var a = bytes.charCodeAt(i) << 16;
      out += chars[(a >> 18) & 63] + chars[(a >> 12) & 63] + "==";
    } else if (rem === 2) {
      var b = (bytes.charCodeAt(i) << 16) | (bytes.charCodeAt(i + 1) << 8);
      out += chars[(b >> 18) & 63] + chars[(b >> 12) & 63] + chars[(b >> 6) & 63] + "=";
    }
    return out;
  }

  function stripQuery(u) {
    // 日志里去掉 URL 查询串，避免把链接里的 token 之类带进仓库
    return String(u || "").split("?")[0].split("#")[0];
  }
  function fmtBytes(n) {
    if (typeof n !== "number" || !isFinite(n)) return "?";
    var u = ["B", "KB", "MB", "GB", "TB"], i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return n.toFixed(i ? 1 : 0) + u[i];
  }

  // ---------- Surge 本地 API ----------
  function api(path, body) {
    return new Promise(function (resolve) {
      try {
        $httpAPI("GET", path, body || {}, function (r) { resolve(r || null); });
      } catch (e) { resolve(null); }
    });
  }

  // ---------- GitHub Contents API ----------
  function ghHeaders() {
    return {
      "Authorization": "Bearer " + TOKEN,
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "surge-backup"
    };
  }
  function ghGet(path) {
    return new Promise(function (resolve) {
      $httpClient.get({
        url: "https://api.github.com/repos/" + REPO + "/contents/" + path + "?ref=" + encodeURIComponent(BRANCH),
        headers: ghHeaders(), timeout: 30
      }, function (err, resp, data) {
        if (err) return resolve({ error: String(err) });
        var j = null; try { j = JSON.parse(data); } catch (e) {}
        resolve({ status: resp && resp.status, json: j });
      });
    });
  }
  function ghPut(path, content, message, sha) {
    return new Promise(function (resolve) {
      var body = { message: message, content: b64(content), branch: BRANCH };
      if (sha) body.sha = sha;
      $httpClient.put({
        url: "https://api.github.com/repos/" + REPO + "/contents/" + path,
        headers: ghHeaders(), body: JSON.stringify(body), timeout: 60
      }, function (err, resp, data) {
        if (err) return resolve({ error: String(err) });
        var j = null; try { j = JSON.parse(data); } catch (e) {}
        resolve({ status: resp && resp.status, json: j });
      });
    });
  }
  // 上传一个文件：先 GET 拿 sha（不存在则新建），内容没变则跳过
  function upload(path, content, message) {
    return ghGet(path).then(function (g) {
      if (g.error) throw new Error(path + " 查询失败：" + g.error);
      var sha = null;
      if (g.status === 200 && g.json) {
        sha = g.json.sha || null;
        // 内容相同不重复提交（GitHub blob sha 比对需本地算 git hash，这里比大小+首尾，够用则跳过由调用方决定）
        if (g.json.size === unescape(encodeURIComponent(content)).length && g.json.content) {
          var old = String(g.json.content).replace(/\n/g, "");
          if (old === b64(content)) return path + " 无变化跳过";
        }
      } else if (g.status !== 404) {
        throw new Error(path + " 查询 HTTP " + g.status + (g.json && g.json.message ? "：" + g.json.message : ""));
      }
      return ghPut(path, content, message, sha).then(function (p) {
        if (p.error) throw new Error(path + " 上传失败：" + p.error);
        if (p.status !== 200 && p.status !== 201) {
          throw new Error(path + " 上传 HTTP " + p.status + (p.json && p.json.message ? "：" + p.json.message : ""));
        }
        return path + (sha ? " 已更新" : " 已新建");
      });
    });
  }

  // ---------- 组装内容 ----------
  function buildSummary(r) {
    var lines = ["# Surge 配置摘要 " + timeStr, ""];
    var mods = r.modules;
    if (mods && Array.isArray(mods.enabled)) {
      lines.push("## 模块（已启用 " + mods.enabled.length + " / 可用 " +
        (Array.isArray(mods.available) ? mods.available.length : "?") + "）", "");
      mods.enabled.forEach(function (m) { lines.push("- " + m); });
      lines.push("");
    }
    var rules = r.rules;
    var ruleList = Array.isArray(rules) ? rules : (rules && Array.isArray(rules.rules) ? rules.rules : null);
    if (ruleList) lines.push("## 规则总数：" + ruleList.length, "");
    var groups = r.groups;
    if (groups && typeof groups === "object") {
      var names = Object.keys(groups);
      lines.push("## 策略组（" + names.length + "）", "");
      names.forEach(function (n) {
        var g = groups[n];
        var opts = g && Array.isArray(g.options) ? g.options.length : (Array.isArray(g) ? g.length : "?");
        lines.push("- " + n + "（" + opts + " 个选项）");
      });
      lines.push("");
    }
    var scr = r.scripting;
    var scrList = Array.isArray(scr) ? scr : (scr && Array.isArray(scr.scripts) ? scr.scripts : null);
    if (scrList) lines.push("## 脚本总数：" + scrList.length, "");
    if (r.outbound && r.outbound.mode) lines.push("出站模式：" + r.outbound.mode, "");
    lines.push("配置全文见 profile.conf（" + (SENSITIVE ? "完整版含敏感字段" : "敏感字段已打码") + "）。");
    return lines.join("\n") + "\n";
  }

  function buildLog(r) {
    var lines = ["# Surge 日志摘要 " + dateStr, "", "生成时间：" + timeStr, ""];
    lines.push("说明：Surge 无日志文件全文导出 API，本文件为事件中心 + 最近请求 + 流量摘要。", "");
    var t = r.traffic;
    if (t && typeof t === "object") {
      lines.push("## 流量", "");
      // 形状随版本变化，挑能认的数字字段展示，其余原样 JSON（截断）
      var shown = false;
      ["in", "out", "download", "upload"].forEach(function (k) {
        if (typeof t[k] === "number") { lines.push("- " + k + "：" + fmtBytes(t[k])); shown = true; }
      });
      if (!shown) lines.push("```json", JSON.stringify(t).slice(0, 4000), "```");
      lines.push("");
    }
    var ev = r.events;
    var evList = Array.isArray(ev) ? ev : (ev && Array.isArray(ev.events) ? ev.events : null);
    lines.push("## 事件中心" + (evList ? "（" + evList.length + " 条）" : "（不可读）"), "");
    if (evList) {
      evList.slice(0, 200).forEach(function (e) {
        if (typeof e === "string") { lines.push("- " + e); return; }
        var txt = e.message || e.title || e.content || e.description || JSON.stringify(e).slice(0, 300);
        var when = e.date || e.time || e.timestamp || "";
        lines.push("- " + (when ? when + " " : "") + txt);
      });
      lines.push("");
    }
    var req = r.recent;
    var reqList = Array.isArray(req) ? req : (req && Array.isArray(req.requests) ? req.requests : null);
    lines.push("## 最近请求" + (reqList ? "（" + reqList.length + " 条，URL 已去查询串）" : "（不可读）"), "");
    if (reqList) {
      reqList.slice(0, 200).forEach(function (q) {
        if (!q || typeof q !== "object") return;
        var url = stripQuery(q.URL || q.url || q.host || "");
        var policy = q.policyName || q.policy || "";
        var rule = q.rule || q.ruleName || "";
        var status = q.status || q.statusCode || "";
        lines.push("- " + [url, policy && "策略:" + policy, rule && "规则:" + rule, status && "状态:" + status]
          .filter(Boolean).join(" | "));
      });
      lines.push("");
    }
    return lines.join("\n") + "\n";
  }

  // ---------- 主流程 ----------
  var jobs = [
    ["profile", "/v1/profiles/current", { sensitive: SENSITIVE ? "1" : "0" }],
    ["modules", "/v1/modules", null],
    ["rules", "/v1/rules", null],
    ["groups", "/v1/policy_groups", null],
    ["scripting", "/v1/scripting", null],
    ["outbound", "/v1/outbound", null],
    ["events", "/v1/events", null],
    ["recent", "/v1/requests/recent", null],
    ["traffic", "/v1/traffic", null]
  ];
  var results = {};
  Promise.all(jobs.map(function (j) {
    return api(j[1], j[2]).then(function (r) { results[j[0]] = r; });
  })).then(function () {
    var prof = results.profile;
    var text = prof && (prof.profile || prof.originalProfile);
    if (!text) throw new Error("配置导出失败（/v1/profiles/current 无内容）");
    var header = "# Surge 配置备份 " + timeStr + "\n# 来源：GET /v1/profiles/current?sensitive=" +
      (SENSITIVE ? "1（完整版，含节点密码等敏感字段，勿外传）" : "0（敏感字段已打码）") + "\n\n";
    var msg = "surge backup " + dateStr;
    var chain = upload(DIR + "/profile.conf", header + text, msg)
      .then(function (a) { return [a]; });
    if (ARCHIVE) chain = chain.then(function (list) {
      return upload(DIR + "/archive/profile-" + dateStr + ".conf", header + text, msg)
        .then(function (x) { return list.concat([x]); });
    });
    if (SUMMARY_ON) chain = chain.then(function (list) {
      return upload(DIR + "/summary.md", buildSummary(results), msg)
        .then(function (x) { return list.concat([x]); });
    });
    if (LOG_MODE !== "off") chain = chain.then(function (list) {
      var lp = LOG_MODE === "latest" ? DIR + "/logs/latest.md" : DIR + "/logs/" + dateStr + ".md";
      return upload(lp, buildLog(results), msg)
        .then(function (x) { return list.concat([x]); });
    });
    return chain;
  }).then(function (doneList) {
    finish(true, doneList.join("；"));
  }).catch(function (e) {
    finish(false, String(e && e.message || e));
  });
})();
