// Combined
var __arg=typeof $argument!=="undefined"?String($argument):"";
if(__arg.indexOf("panel=memory")!==-1){
// 功能参考：mickeu 的 Memory Traffic 面板。v2.2.0；Surge 内置 MCP 只读。
// 进入面板时检查刷新（间隔60秒）；7 秒截止；不保存流量历史或配置原文。
(function () {
    'use strict';

    var panelVersion = 'v2.2.0';
    var policyCacheKey = 'zhiaon.memory-traffic.policy.v1';
    var policyGenerationKey = policyCacheKey + '.generation';
    var policyCacheTtl = 5 * 60 * 1000;
    if ((typeof $event !== 'undefined' && $event
            && ($event.name === 'profile-reloaded' || $event.name === 'engine-started'))
            || (typeof $argument !== 'undefined' && String($argument).indexOf('invalidate-policy-cache') !== -1)) {
        // Use a new marker so an in-flight discovery cannot restore the old entry.
        writeCache(policyGenerationKey, Date.now() + ':' + Math.random());
        $done();
        return;
    }

    var title = '𝒮𝓊𝓇𝑔𝑒 ℳ𝑜𝓃𝒾𝓉𝑜𝓇';
    var iosReference = 50 * 1024 * 1024;
    var panels = {}, errors = {};
    var pending = 2, closed = false, requestId = 0;
    var deadline = setTimeout(render, 7000);

    function isObject(value) {
        return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    function decodeReply(reply, parse) {
        if (reply == null || reply === '') return { error: '无响应' };
        try {
            var rpc = typeof reply === 'string' ? JSON.parse(reply) : reply;
            if (isObject(rpc)) {
                if (rpc.error) return { error: Number(rpc.error.code) === -32601 ? '接口不支持' : '读取失败' };
                var result = rpc.result;
                if (isObject(result)) {
                    if (result.isError) return { error: '读取失败' };
                    var value = result.structuredContent;
                    if (value == null && Array.isArray(result.content)) {
                        var text = result.content.filter(function (item) {
                            return item && item.type === 'text' && typeof item.text === 'string';
                        }).map(function (item) { return item.text; }).join('\n');
                        if (text.trim()) value = parse ? JSON.parse(text) : text;
                    }
                    if (isObject(value) || (!parse && typeof value === 'string' && value.trim())) {
                        return { value: value };
                    }
                }
            }
        } catch (_) {}
        return { error: '响应格式异常' };
    }

    function call(tool, args, parse, cb) {
        var answered = false;
        function complete(value, error) {
            if (answered || closed) return;
            answered = true;
            cb(value, error);
        }
        try {
            $httpAPI('POST', '/v1/mcp', {
                jsonrpc: '2.0', id: ++requestId, method: 'tools/call',
                params: { name: tool, arguments: args }
            }, function (reply) {
                if (closed || answered) return;
                var decoded = decodeReply(reply, parse);
                complete(decoded.value, decoded.error);
            });
        } catch (_) { complete(null, '读取失败'); }
    }

    function setPanel(section, value, error) {
        if (closed || Object.prototype.hasOwnProperty.call(panels, section)) return;
        panels[section] = value;
        if (error) errors[section] = error;
        if (--pending === 0) render();
    }

    function readCache(key) {
        try { return $persistentStore.read(key) || ''; } catch (_) { return ''; }
    }

    function writeCache(key, value) {
        try { $persistentStore.write(value, key); } catch (_) {}
    }

    function number(value) {
        if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
        var n = Number(value);
        return isFinite(n) && n >= 0 ? n : null;
    }

    function size(value) {
        if (value === null) return '—';
        var units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'], i = 0;
        while (value >= 1024 && i < units.length - 1) { value /= 1024; i++; }
        return (i ? value.toFixed(2) : Math.round(value)) + ' ' + units[i];
    }

    function duration(value) {
        if (value === null) return '—';
        var seconds = Math.floor(value), days = Math.floor(seconds / 86400);
        var hours = Math.floor(seconds / 3600) % 24, minutes = Math.floor(seconds / 60) % 60;
        return (days ? days + ' 天 ' : '') + (hours || days ? hours + ' 小时 ' : '')
            + (hours || days || minutes ? minutes + ' 分 ' : '') + seconds % 60 + ' 秒';
    }

    function interfaceNames(traffic) {
        var counters = traffic && traffic.interface;
        return isObject(counters) ? Object.keys(counters).filter(function (name) {
            return !/^lo\d*$/i.test(name);
        }) : [];
    }

    function interfaceTotal(traffic, field) {
        var names = interfaceNames(traffic);
        if (!names.length) return null;
        var total = 0;
        for (var i = 0; i < names.length; i++) {
            var row = traffic.interface[names[i]];
            var value = isObject(row) ? number(row[field]) : null;
            if (value === null) return null;
            total += value;
        }
        return number(total);
    }

    function speed(value) {
        return value === null ? '—' : size(value) + '/s';
    }

    function label(value, limit) {
        if (typeof value !== 'string' && typeof value !== 'number') return '';
        return String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, limit || 40);
    }

    function issue(section, incomplete) {
        if (!Object.prototype.hasOwnProperty.call(panels, section)) return '读取超时';
        return errors[section] || (incomplete ? '数据缺失' : '');
    }

    function timestamp(value) {
        var date = new Date(value);
        if (!isFinite(date.getTime())) return '—';
        function pad(n) { return n < 10 ? '0' + n : String(n); }
        return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
            + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
    }

    function interfaceLines(traffic) {
        var names = interfaceNames(traffic);
        if (!names.length) return ['接口明细：—'];
        var lines = [];
        names.slice(0, 3).forEach(function (name) {
            var row = isObject(traffic.interface[name]) ? traffic.interface[name] : {};
            lines.push(label(name, 24) + ' · ↓ ' + speed(number(row.inCurrentSpeed))
                + '  ↑ ' + speed(number(row.outCurrentSpeed)));
            lines.push('  计数：↓ ' + size(number(row.in)) + '  ↑ ' + size(number(row.out)));
        });
        if (names.length > 3) lines.push('另有 ' + (names.length - 3) + ' 个接口未展开（已计入合计）');
        return lines;
    }

    function render() {
        if (closed) return;
        closed = true;
        clearTimeout(deadline);
        var perf = panels.performance || {};
        var memory = number(perf['memory-bytes']), uptime = number(perf.uptime);
        var down = interfaceTotal(panels.traffic, 'in'), up = interfaceTotal(panels.traffic, 'out');
        var downSpeed = interfaceTotal(panels.traffic, 'inCurrentSpeed');
        var upSpeed = interfaceTotal(panels.traffic, 'outCurrentSpeed');
        var hasStats = [memory, uptime, down, up, downSpeed, upSpeed].some(function (n) { return n !== null; });
        var used = memory === null ? null : Math.min(10, Math.round(10 * memory / iosReference));
        var bar = used === null ? '—' : '▮'.repeat(used) + '▯'.repeat(10 - used);
        var now = Date.now();
        // 合并 Surge 运行监控：峰值/采样/重载/活动连接/双击重启（去重后保留更直观的）
        var rtState = {};
        try { rtState = JSON.parse(readCache('surge_memory_monitor_v1') || '{}'); } catch (_) {}
        var nowSec = now / 1000;
        var startSec = uptime === null ? null : nowSec - uptime;
        if (memory !== null && startSec !== null) {
            var changed = typeof rtState.start !== 'number' || Math.abs(startSec - rtState.start) > 5;
            if (changed) { var pend = rtState.pending; rtState = { start: startSec, peak: memory, low: memory, samples: [], pending: pend }; }
            if (rtState.pending && changed && startSec >= rtState.pending - 2) { rtState.lastRestart = nowSec; delete rtState.pending; }
            rtState.peak = Math.max(Number(rtState.peak) || memory, memory);
            rtState.low = Math.min(Number(rtState.low) || memory, memory);
            rtState.deltaPrev = typeof rtState.previous === 'number' ? rtState.previous : null;
            rtState.previous = memory;
            rtState.samples = Array.isArray(rtState.samples) ? rtState.samples : [];
            rtState.samples.push(memory); rtState.samples = rtState.samples.slice(-20);
        }
        var reloads = parseInt(readCache('surge_uptime_reload_count') || '0', 10);
        var lastReload = Number(readCache('surge_uptime_reload_last'));
        var recordedStart = Number(readCache('surge_uptime_start'));
        var lines = [
            '【运行状态】',
            '已运行时长：' + duration(uptime),
            '启动于：' + (uptime === null ? '—' : timestamp(now - uptime * 1000))
        ];
        if (recordedStart > 0 && startSec !== null && Math.abs(recordedStart - startSec) < 10 && reloads > 0) {
            lines.push('配置重载：' + reloads + ' 次' + (lastReload > 0 ? ' · ' + timestamp(lastReload * 1000) : ''));
        }
        lines.push('', '【内存】',
            '当前内存占比：' + size(memory),
            '参考条：' + bar + '（50 MiB 仅参考刻度，非上限）');
        if (rtState.peak) lines.push('观测峰值：' + size(rtState.peak) + ' · 最低 ' + size(rtState.low));
        if (typeof rtState.deltaPrev === 'number' && memory !== null) {
            var dMiB = Number(((memory - rtState.deltaPrev) / 1048576).toFixed(1));
            lines.push('较上次：' + (dMiB >= 0 ? '+' : '') + dMiB.toFixed(1) + ' MiB');
        }
        if (perf['active-requests'] != null) lines.push('活动连接：' + perf['active-requests'] + ' · DNS 缓存 ' + (perf['dns-cache-entries'] != null ? perf['dns-cache-entries'] : '—'));
        if (rtState.samples && rtState.samples.length >= 2) {
            var mn = Math.min.apply(null, rtState.samples), mx = Math.max.apply(null, rtState.samples);
            var bars = '▁▂▃▄▅▆▇█';
            lines.push('近期采样：' + rtState.samples.map(function (v) { return bars.charAt(mx === mn ? 0 : Math.round((v - mn) / (mx - mn) * 7)); }).join(''));
        }
        var performanceIssue = issue('performance', memory === null || uptime === null);
        var trafficIssue = issue('traffic', [down, up, downSpeed, upSpeed].some(function (n) { return n === null; }));
        if (performanceIssue) lines.push('性能：' + performanceIssue);
        lines.push('', '【接口流量】',
            '速率合计：↓ ' + speed(downSpeed) + '  ↑ ' + speed(upSpeed),
            '接口计数合计：↓ ' + size(down) + '  ↑ ' + size(up));
        if (trafficIssue) lines.push('流量：' + trafficIssue);
        lines.push('统计：非回环接口合计，含虚拟接口');
        lines = lines.concat(interfaceLines(panels.traffic));
        if (!hasStats && errors.performance === '无响应' && errors.traffic === '无响应') {
            lines.push('请检查 Surge MCP 是否已开启');
        }
        var partial = performanceIssue || trafficIssue;
        var button = typeof $trigger !== 'undefined' && $trigger === 'button';
        var doRestart = false;
        if (button && rtState.armed && nowSec - rtState.armed >= 0 && nowSec - rtState.armed <= 20) {
            delete rtState.armed; rtState.pending = nowSec; doRestart = true;
            lines.push('', '已发送重启请求；连接会断开后重连。');
        } else if (button) {
            rtState.armed = nowSec;
            lines.push('', '确认重启：20 秒内再点一次右上角刷新。所有连接将断开，运行时间与临时规则会重置。不再点击即取消。');
        } else {
            if (rtState.armed && nowSec - rtState.armed > 20) delete rtState.armed;
            lines.push('', '手动重启：连续点两次右上角刷新（20 秒内），会断开全部连接并清空临时规则。');
        }
        if (rtState.lastRestart) lines.push('已确认引擎重启：' + timestamp(rtState.lastRestart * 1000));
        writeCache('surge_memory_monitor_v1', JSON.stringify(rtState));
        if (doRestart) {
            try { $httpAPI('POST', '/v1/mcp', { jsonrpc: '2.0', id: 99, method: 'tools/call', params: { name: 'restart_engine', arguments: {} } }, function () {}); } catch (_) {}
        }
        var memMiB = memory === null ? null : memory / 1048576;
        $done({ title: title, content: lines.join('\n'),
            icon: partial || !hasStats ? 'exclamationmark.triangle.fill' : 'speedometer',
            'icon-color': !hasStats || (memMiB !== null && memMiB >= 45) ? '#FF3B30' : (memMiB !== null && memMiB >= 35) || partial ? '#FFCC00' : '#34C759' });
    }

    call('dump_runtime_data', { type: 'performance' }, true, function (data, error) {
        setPanel('performance', data, error);
    });
    call('dump_runtime_data', { type: 'traffic' }, true, function (data, error) {
        setPanel('traffic', data, error);
    });
})();

}else if(__arg.indexOf("record")!==-1){
// Surge 运行监控 V1.2 — 单卡运行时长、内存与手动重启
if ((typeof $argument !== 'undefined' && String($argument).indexOf('record') !== -1) || (typeof $event !== 'undefined' && $event && ($event.name === 'engine-started' || $event.name === 'profile-reloaded'))) {
// Surge 运行时长 v1.0
// 记录：type=event(engine-started / profile-reloaded) → 写启动/重载时间戳
// 展示：type=generic（面板） → 用启动时间戳计算已运行时长

var K_START   = "surge_uptime_start";
var K_APPROX  = "surge_uptime_approx";
var K_VERSION = "surge_uptime_version";
var K_RCOUNT  = "surge_uptime_reload_count";
var K_RLAST   = "surge_uptime_reload_last";

function str(v) { return (v === null || typeof v === "undefined") ? "" : String(v); }
function read(k) { try { return $persistentStore.read(k); } catch (e) { return null; } }
function write(v, k) { try { $persistentStore.write(v, k); } catch (e) {} }

function fmt(sec) {
  sec = Math.max(0, Math.floor(sec));
  var d = Math.floor(sec / 86400);
  var h = Math.floor((sec % 86400) / 3600);
  var m = Math.floor((sec % 3600) / 60);
  var s = sec % 60;
  if (d > 0) return d + " 天 " + h + " 小时 " + m + " 分";
  if (h > 0) return h + " 小时 " + m + " 分";
  if (m > 0) return m + " 分 " + s + " 秒";
  return s + " 秒";
}

function pad(n) { return (n < 10 ? "0" : "") + n; }

function ts(t) {
  var d = new Date(t * 1000);
  return pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " +
         pad(d.getHours()) + ":" + pad(d.getMinutes());
}

function short(sec) {
  sec = Math.max(0, Math.floor(sec));
  if (sec < 60) return "刚刚";
  if (sec < 3600) return Math.floor(sec / 60) + " 分钟前";
  if (sec < 86400) return Math.floor(sec / 3600) + " 小时前";
  return Math.floor(sec / 86400) + " 天前";
}

function engineVersion() {
  try {
    return str($environment["surge-version"]) + " (" + str($environment["surge-build"]) + ")";
  } catch (e) { return ""; }
}

// 当前运行模式
function pickMode() {
  var a = str(typeof $argument !== "undefined" ? $argument : "").trim();
  if (a.indexOf("record") !== -1) return "record"; return "panel";
  if (typeof $event !== "undefined" && $event && $event.name) return "record";
  if (typeof $input !== "undefined" && $input) return "panel";
  return "panel";
}

// ---- 记录分支：引擎启动 / 配置重载 ----
function doRecord() {
  var now = Math.floor(Date.now() / 1000);
  var name = (typeof $event !== "undefined" && $event && $event.name) ? String($event.name) : "";

  if (name === "profile-reloaded") {
    var c = parseInt(str(read(K_RCOUNT)) || "0", 10);
    if (isNaN(c)) c = 0;
    write(String(c + 1), K_RCOUNT);
    write(String(now), K_RLAST);
  } else {
    // engine-started（或手动触发，同样按"新起点"处理）
    write(String(now), K_START);
    write("0", K_APPROX);
    write(engineVersion(), K_VERSION);
    write("0", K_RCOUNT);
    write(null, K_RLAST);
  }
  return now;
}

// ---- 面板分支 ----
function doPanel() {
  var now = Math.floor(Date.now() / 1000);
  var start = parseInt(str(read(K_START)) || "0", 10);
  if (isNaN(start)) start = 0;
  var approx = str(read(K_APPROX)) === "1";
  var ver = str(read(K_VERSION));
  var rc = parseInt(str(read(K_RCOUNT)) || "0", 10);
  if (isNaN(rc)) rc = 0;
  var rlast = parseInt(str(read(K_RLAST)) || "0", 10);
  if (isNaN(rlast)) rlast = 0;

  var lines = [];

  if (!start || start <= 0) {
    // 首次安装：先把当前时刻记为起点，并标注为近似
    start = now;
    approx = true;
    write(String(now), K_START);
    write("1", K_APPROX);
  }

  if (start > now) start = now; // 系统时间回拨
  var up = now - start;

  lines.push("已运行 " + fmt(up));
  lines.push("启动于 " + ts(start) + (approx ? "（首次运行，起点为近似值）" : ""));

  if (rc > 0 || rlast > 0) {
    lines.push("");
    lines.push("配置重载 " + rc + " 次");
    if (rlast > 0) lines.push("最近重载 " + ts(rlast) + "（" + short(now - rlast) + "）");
  }

  var v = ver || engineVersion();
  if (v) {
    lines.push("");
    lines.push("Surge " + v);
  }

  lines.push("");
  lines.push("上次刷新 " + ts(now) + " · 每分钟自动更新");

  return {
    title: "Surge 运行时长",
    content: lines.join("\n"),
    style: "info"
  };
}

var mode = pickMode();
if (mode === "record") {
  doRecord();
  $done();
} else {
  $done(doPanel());
}
}
}else{

function __fmtBytes(n){ if(n==null||!isFinite(n)) return "—"; var u=["B","KiB","MiB","GiB","TiB"],i=0; while(n>=1024&&i<4){n/=1024;i++;} return n.toFixed(i?2:0)+" "+u[i]; }
function __findTraffic(o,depth){
  if(!o||depth>6) return null;
  if(typeof o==="string"){ var m=o.match(/(\d+(?:\.\d+)?)\s*(KiB|MiB|GiB|KB|MB|GB|B)\b/); return m?parseFloat(m[1])*({B:1,KiB:1024,MiB:1048576,GiB:1073741824,KB:1000,MB:1e6,GB:1e9}[m[2]]):null; }
  if(typeof o!=="object") return null;
  var keys=Object.keys(o);
  for(var i=0;i<keys.length;i++){ var k=keys[i].toLowerCase();
    if(/(traffic|bytes|transfer|usage|total)/.test(k) && typeof o[keys[i]]==="number") return o[keys[i]];
  }
  for(var j=0;j<keys.length;j++){ var v=__findTraffic(o[keys[j]],depth+1); if(v!=null) return v; }
  return null;
}
function __fetchTraffic(cb){
  try{
   $httpAPI("POST","/v1/mcp",{jsonrpc:"2.0",id:"wg",method:"tools/call",params:{name:"get_proxy_runtime_status",arguments:{policy:"LocalLoop-A"}}},function(reply){
     var val=null;
     try{ var rpc=typeof reply==="string"?JSON.parse(reply):reply; var res=rpc&&rpc.result; val=res&&res.structuredContent;
       if(val==null&&res&&res.content){ var tx=res.content.filter(function(c){return c&&c.type==="text";}).map(function(c){return c.text;}).join("\n"); if(tx){try{val=JSON.parse(tx);}catch(_){val=tx;}} }
     }catch(_){}
     var tr=val&&val.traffic; var n=tr?((tr.in||0)+(tr.out||0)):__findTraffic(val,0); var extra=tr?" ↓"+__fmtBytes(tr.in||0)+" ↑"+__fmtBytes(tr.out||0):"";
     cb(n==null?"回环流量：暂无数据":"回环流量："+__fmtBytes(n)+extra);
   });
  }catch(_){ cb("回环流量：暂无数据"); }
}

var __wgLine=""; var __wgIps=null; var __origDone=$done; var __wgOut=null; var __wgTraffic=""; var __wgReady=false; var __pendingDone=null;
function __wgCb(out){
 if(__wgOut) return; __wgOut=out;
 var fired=false;
 function go(tline){ if(fired) return; fired=true; __wgTraffic=tline||""; __wgReady=true; if(__pendingDone){ var p=__pendingDone; __pendingDone=null; p(); } }
 setTimeout(function(){ go("回环流量：暂无数据"); },8000);
 __fetchTraffic(go);
}
function __runTS(){
// Tailscale 面板（自研）：设备在线走 API，参数走 Surge MCP
(function () {
  var raw = typeof $argument !== "undefined" ? String($argument) : "";
  var args = {};
  raw.split("&").forEach(function (p) { var i = p.indexOf("="); if (i > 0) args[p.slice(0, i).trim()] = p.slice(i + 1).trim(); });
  var tailnet = args.tailnet || "-";
  var apiKey = (args.apikey || "").replace(/[\s"']/g, "");
  var maxVisible = Math.max(1, Math.min(20, parseInt(args.max_visible, 10) || 5));
  var hideDup = args.hide_dup !== "false";
  var showIp = args.show_ip !== "false";
  var cleanDup = args.clean_dup === "true";
  var dryRun = args.dry_run === "true";
  var minOfflineHours = Math.max(1, Math.min(720, parseInt(args.min_offline_hours, 10) || 24));
  var __finished = false;
  function done(title, lines, color) { if (__finished) return; if (!__wgReady) { __pendingDone = function () { done(title, lines, color); }; return; } __finished = true; var now = new Date(); var pad = function (n) { return (n < 10 ? "0" : "") + n; }; var wg = __wgOut || {}; var wgLines = ["", "【WireGuard 回环】"].concat(String(wg.content || "😅 WG 状态暂不可用").split("\n")); if (__wgTraffic) wgLines.push(__wgTraffic); wgLines.push("更新时间：" + pad(now.getHours()) + ":" + pad(now.getMinutes()) + ":" + pad(now.getSeconds())); $done({ title: title, content: lines.concat(wgLines).join("\n"), style: wg.style || "info", icon: wg.style === "error" ? "exclamationmark.triangle.fill" : "point.3.connected.trianglepath.dotted", "icon-color": wg.style === "error" ? "#FF3B30" : (color || "#007AFF") }); }
  setTimeout(function () { done("𝒯𝒶𝒾𝓁𝓈𝒸𝒶𝓁𝑒 𝒲𝒾𝓇𝑒𝒢𝓊𝒶𝓇𝒹 · 异常", ["😅 请求超时", "api.tailscale.com 没响应，检查节点或规则"], "#FF3B30"); }, 20000);

  if (!apiKey || apiKey === "tskey-api-xxx" || apiKey.indexOf("{{{") !== -1) {
    done("𝒯𝒶𝒾𝓁𝓈𝒸𝒶𝓁𝑒 𝒲𝒾𝓇𝑒𝒢𝓊𝒶𝓇𝒹 · 异常", ["😅 未填 API_KEY", "模块编辑参数里填 tskey-api- 开头的令牌"], "#FF3B30"); return;
  }
  function rel(iso) {
    var t = Date.parse(iso || ""); if (!isFinite(t)) return "";
    var s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 90) return "刚刚"; if (s < 5400) return Math.round(s / 60) + "m 前";
    if (s < 172800) return Math.round(s / 3600) + "h 前"; return Math.round(s / 86400) + "d 前";
  }
  function mcp(tool, a, cb) {
    try {
      $httpAPI("POST", "/v1/mcp", { jsonrpc: "2.0", id: tool, method: "tools/call", params: { name: tool, arguments: a } }, function (reply) {
        var val = null;
        try {
          var rpc = typeof reply === "string" ? JSON.parse(reply) : reply, res = rpc && rpc.result;
          val = res && res.structuredContent;
          if (val == null && res && res.content) {
            var tx = res.content.filter(function (c) { return c && c.type === "text"; }).map(function (c) { return c.text; }).join("\n");
            if (tx) { try { val = JSON.parse(tx); } catch (_) { val = tx; } }
          }
        } catch (_) {}
        cb(val);
      });
    } catch (_) { cb(null); }
  }
  function paramsLines(cb) {
    var fired = false;
    function once(lines) { if (!fired) { fired = true; cb(lines); } }
    setTimeout(function () { once(["", "𝒯𝒶𝒾𝓁𝓈𝒸𝒶𝓁𝑒 参数读取超时"]); }, 12000);
    mcp("get_profile", { variant: "effective" }, function (profile) {
      var text = typeof profile === "string" ? profile : (profile && profile.profile) || "";
      var policies = [], re = /^([^=\n]+?)\s*=\s*tailscale\s*(?:[,;#]|$)/gim, mm;
      while ((mm = re.exec(text))) policies.push(mm[1].trim());
      if (!policies.length) return once(["", "𝒯𝒶𝒾𝓁𝓈𝒸𝒶𝓁𝑒 参数未找到 Tailscale 策略"]);
      (function tryPolicy(idx, fallback) {
      var policy = policies[idx];
      mcp("get_proxy_runtime_status", { policy: policy }, function (runtime) {
        var ts = runtime && runtime.tailscale;
        var running = ts && ts.state && ts.state !== "not-started";
        if (!running && idx + 1 < policies.length) return tryPolicy(idx + 1, fallback || (ts ? { policy: policy, ts: ts } : null));
        if (!ts && fallback) { policy = fallback.policy; ts = fallback.ts; }
        if (!ts) return once(["", "𝒯𝒶𝒾𝓁𝓈𝒸𝒶𝓁𝑒 参数状态暂不可用"]);
        function lab(v) { return v == null || v === "" ? "—" : String(v); }
        var lines = ["", "【Tailscale 参数】"];
        lines.push("状态：" + lab(ts.state) + (ts.controlStage ? " · " + ts.controlStage : ""));
        lines.push("策略：" + policy);
        lines.push("IPv4：" + lab(ts.selfIPv4));
        if (ts.selfIPv6) lines.push("IPv6：" + ts.selfIPv6);
        var derp = Array.isArray(ts.derpConnections) ? ts.derpConnections : null, conn = 0, dis = 0;
        if (derp) derp.forEach(function (d) { if (d && d.connected === true) conn++; if (d && d.connected === false) dis++; });
        var cities = { hkg: "香港", tok: "东京", sin: "新加坡", tpe: "台北", syd: "悉尼", lax: "洛杉矶", sjc: "圣何塞", fra: "法兰克福", lhr: "伦敦", cdg: "巴黎", ams: "阿姆斯特丹" };
        var code = String(ts.homeDERPRegionCode || "").toLowerCase();
        lines.push("DERP：" + (cities[code] || String(ts.homeDERPRegionCode || "—").toUpperCase()) + (ts.homeDERPRegionID ? " #" + ts.homeDERPRegionID : "") + (derp ? " · 已连 " + conn + "/" + derp.length + " · 未连 " + dis + " · 未知 " + (derp.length - conn - dis) : " · 连接 —"));
        var exit = ts.exitNode || {};
        lines.push("出口：" + (exit.enabled ? lab(exit.selector || "自动") : "未使用") + (exit.status && exit.status !== "disabled" ? " · " + exit.status : ""));
        lines.push("连接：TCP " + lab(ts.activeTCPConnections) + " / UDP " + lab(ts.activeUDPConnections));
        if (Array.isArray(ts.peers)) {
          var peers = ts.peers.filter(function (p) { return p && typeof p === "object"; });
          var on = peers.filter(function (p) { return p.online === true || p.online === 1; });
          var off = peers.filter(function (p) { return p.online === false || p.online === 0; });
          var direct = 0, relay = 0, pr = 0;
          on.forEach(function (p) { var st = String(p.status || "").toLowerCase(); if (st === "direct") direct++; else if (st === "relay" || st === "relayed" || st === "derp") relay++; else if (st.indexOf("peer") !== -1) pr++; });
          lines.push("设备：在线 " + on.length + " / 离线 " + off.length + " / 未知 " + (peers.length - on.length - off.length) + " · 共 " + peers.length);
          lines.push("在线路由：直连 " + direct + " / 中继 " + relay + (pr ? " / Peer Relay " + pr : "") + " / 未知 " + (on.length - direct - relay - pr));
          on.slice(0, 6).forEach(function (p) {
            var st = String(p.status || "").toLowerCase();
            var kind = st === "direct" ? "● 直连" : (st === "relay" || st === "relayed" || st === "derp") ? "○ 中继" : "○ 未知";
            var lat = Number(p.latencyMs), latText = isFinite(lat) && p.latencyMs != null ? lat + " ms" : "延迟 —";
            if (latText === "延迟 —" && kind === "○ 中继") {
              var map = ts.netcheck && ts.netcheck.regionLatencyMs;
              var probe = map && p.derpRegionID ? Number(map[String(p.derpRegionID)]) : NaN;
              if (isFinite(probe)) latText = "DERP探测 " + probe + " ms";
            }
            lines.push(kind + " · " + String(p.name || "未命名设备").split(".")[0] + (kind === "○ 中继" && p.derpRegionCode ? " · " + String(p.derpRegionCode).toUpperCase() : "") + " · " + latText + (typeof p.lastActivityAgo === "string" && /\d/.test(p.lastActivityAgo) ? " · 最近活动 " + p.lastActivityAgo : ""));
          });
          if (off.length) lines.push("离线：" + off.slice(0, 3).map(function (p) { return String(p.name || "未命名设备").split(".")[0]; }).join("、") + (off.length > 3 ? "；另有 " + (off.length - 3) + " 台" : ""));
        }
        once(lines);
      });
      })(0, null);
    });
  }
  var url = "https://api.tailscale.com/api/v2/tailnet/" + encodeURIComponent(tailnet) + "/devices?fields=all";
  function request(auth, cb) {
    var doneReq = false, fails = 0, lastErr = null;
    function settle(e, r, d) {
      if (doneReq) return;
      var st = r ? Number(r.status || r.statusCode || 0) : 0;
      if (!e && st !== 0) { doneReq = true; cb(e, r, d); return; }
      lastErr = e || lastErr;
      if (++fails >= 2) { doneReq = true; cb(lastErr || "请求失败", r, d); }
    }
    $httpClient.get({ url: url, headers: { Authorization: auth, Accept: "application/json" }, timeout: 6, policy: "DIRECT" }, settle);
    $httpClient.get({ url: url, headers: { Authorization: auth, Accept: "application/json" }, timeout: 10 }, settle);
  }
  function handle(error, response, data, retried) {
    var status = response ? Number(response.status || response.statusCode || 0) : 0;
    if (!error && (status === 401 || status === 403) && !retried) {
      var basic = ""; try { basic = btoa(apiKey + ":"); } catch (e) {}
      if (basic) return request("Basic " + basic, function (e2, r2, d2) { handle(e2, r2, d2, true); });
    }
    if (error || status !== 200) {
      var msg = ""; try { var j = JSON.parse(data || "{}"); msg = j.message || j.error || ""; } catch (e) {}
      done("𝒯𝒶𝒾𝓁𝓈𝒸𝒶𝓁𝑒 𝒲𝒾𝓇𝑒𝒢𝓊𝒶𝓇𝒹 · 异常", ["😅 获取设备失败" + (status ? "（HTTP " + status + "）" : ""), error ? String(error) : (msg || "服务器未返回设备列表"), "key 长度：" + apiKey.length + " · 前缀：" + (apiKey.indexOf("tskey-api-") === 0 ? "tskey-api- ✓" : "不对 ✗"), "tailnet：" + tailnet], "#FF3B30");
      return;
    }
    var devices = []; try { devices = JSON.parse(data || "{}").devices || []; } catch (e) {}
    var seen = {}, dup = 0, on = [], off = [];
    devices.forEach(function (d) {
      var name = String(d.hostname || d.name || "未命名设备").split(".")[0];
      var key = name.replace(/-\d+$/, "").toLowerCase();
      if (hideDup && seen[key]) { dup++; return; }
      seen[key] = true;
      var t = Date.parse(d.lastSeen || "");
      var online = d.online === true || (isFinite(t) && Date.now() - t < 5 * 60 * 1000);
      var ip = showIp && d.addresses && d.addresses[0] ? " · " + d.addresses[0] : "";
      (online ? on : off).push((online ? "🟢 " : "⚪ ") + name + ip + (online ? "" : (rel(d.lastSeen) ? " · " + rel(d.lastSeen) : "")));
    });
    var all = on.concat(off), lines = all.slice(0, maxVisible);
    if (all.length > lines.length) lines.push("… " + (all.length - lines.length) + " more nodes folded");
    var title = "𝒯𝒶𝒾𝓁𝓈𝒸𝒶𝓁𝑒 𝒲𝒾𝓇𝑒𝒢𝓊𝒶𝓇𝒹";
    lines.unshift("【Tailscale " + on.length + "/" + all.length + " 在线" + (dup ? " · " + dup + " dup hidden" : "") + "】");
    var baseNames = {};
    devices.forEach(function (d) { baseNames[String(d.hostname || d.name || "").split(".")[0].toLowerCase()] = true; });
    var ghosts = devices.filter(function (d) {
      var name = String(d.hostname || d.name || "").split(".")[0];
      var m = name.match(/^(.*)-\d+$/); if (!m || !baseNames[m[1].toLowerCase()]) return false;
      var t = Date.parse(d.lastSeen || "");
      var online = d.online === true || (isFinite(t) && Date.now() - t < 5 * 60 * 1000);
      return !online && isFinite(t) && Date.now() - t >= minOfflineHours * 3600 * 1000;
    });
    function finish(foot) { paramsLines(function (extra) { var paramsBad = /读取超时|未找到|暂不可用/.test(extra.join("\n")); done(title, lines.concat(foot).concat(extra), on.length === 0 ? "#FF3B30" : paramsBad ? "#FFCC00" : "#34C759"); }); }
    if ((cleanDup || dryRun) && ghosts.length) {
      var names = ghosts.map(function (d) { return String(d.hostname || d.name || "").split(".")[0]; }).join("、");
      if (dryRun || !cleanDup) { finish(["🧹 可清理重复设备 " + ghosts.length + " 台（预览，未删）：" + names]); }
      else {
        var left = ghosts.length, okCount = 0;
        ghosts.forEach(function (d) {
          $httpClient.delete({ url: "https://api.tailscale.com/api/v2/device/" + encodeURIComponent(d.id || d.nodeId || ""), headers: { Authorization: "Bearer " + apiKey }, timeout: 10, policy: "DIRECT" }, function (e, r) {
            var st = r ? Number(r.status || r.statusCode || 0) : 0;
            if (!e && st >= 200 && st < 300) okCount++;
            if (--left === 0) finish(["🧹 已清理重复设备 " + okCount + "/" + ghosts.length + " 台：" + names]);
          });
        });
      }
    } else finish([]);
  }
  request("Bearer " + apiKey, function (e, r, d) { handle(e, r, d, false); });
})();
}
// ============================================================
// 𝒲𝒢 ℒ𝑜𝑜𝓅𝒷𝒶𝒸𝓀 · 检查 + 生成密钥（合并版）
// 面板「𝒲𝒢 ℒ𝑜𝑜𝓅𝒷𝒶𝒸𝓀」点右上角刷新 → 执行本脚本：
//   1. 读取当前配置，逐项检查（Proxy / Rule / WireGuard 段 / 路由）
//   2. 全部通过 → 😋 ℒ𝑜𝑜𝓅𝒷𝒶𝒸𝓀 𝒪𝒦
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
  if (!content && typeof __wgIps !== "undefined" && __wgIps) content = "【😋 ℒ𝑜𝑜𝓅𝒷𝒶𝒸𝓀 𝒪𝒦】\nA " + __wgIps.ipa + " · B " + __wgIps.ipb;
  return { title: "𝒲𝒢 ℒ𝑜𝑜𝓅𝒷𝒶𝒸𝓀", content: content || "【😋 ℒ𝑜𝑜𝓅𝒷𝒶𝒸𝓀 𝒪𝒦】", style: "good", icon: "checkmark.circle.fill", "icon-color": "#34C759" };
}

function bad(fails) {
  return {
    title: "𝒲𝒢 ℒ𝑜𝑜𝓅𝒷𝒶𝒸𝓀 · " + fails.length + " 项异常",
    content: fails.map(function (f) { return "😅 " + f; }).join("\n"),
    style: "error", icon: "exclamationmark.triangle.fill", "icon-color": "#FF3B30"
  };
}
function done4(out) {
  __wgCb({ title: out.title, content: out.content, style: out.style, icon: out.icon, "icon-color": out["icon-color"] });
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
  if (!(has(profile, "LocalLoop-A\\s*=\\s*wireguard") && has(profile, "LocalLoop-A\\s*=\\s*wireguard")))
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
            title: "𝒲𝒢 ℒ𝑜𝑜𝓅𝒷𝒶𝒸𝓀 · 已生成",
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

setTimeout(function(){ __wgCb({ title: "𝒲𝒢 ℒ𝑜𝑜𝓅𝒷𝒶𝒸𝓀 · 异常", content: "😅 读取配置超时", style: "error", icon: "exclamationmark.triangle.fill", "icon-color": "#FF3B30" }); },10000);
try { run(); } catch (e) { __wgCb({ title: "𝒲𝒢 ℒ𝑜𝑜𝓅𝒷𝒶𝒸𝓀 · 异常", content: "😅 读取配置失败", style: "error", icon: "exclamationmark.triangle.fill", "icon-color": "#FF3B30" }); }
__runTS();

}
