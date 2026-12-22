// Surge 运行状态面板：内存 / 活跃请求 / 运行时长
// 数据来自 Surge 官方 HTTP API 的 Prometheus 指标接口 GET /v1/metrics
// （surge_memory_bytes = 引擎进程物理内存占用，iOS 5.22.0+）
// 脚本在手机本地运行，只连 127.0.0.1，不出网，key 只存在你手机的模块参数里。

function parseArgs() {
  const args = {};
  if (typeof $argument === "string" && $argument) {
    $argument.split("&").forEach(function (pair) {
      const i = pair.indexOf("=");
      if (i > 0) args[pair.slice(0, i)] = decodeURIComponent(pair.slice(i + 1));
    });
  }
  return args;
}

function metric(text, name) {
  const m = text.match(new RegExp("^" + name + "(?:\\{[^}]*\\})?\\s+([0-9.eE+-]+)", "m"));
  return m ? parseFloat(m[1]) : null;
}

function fmtUptime(sec) {
  if (sec == null) return "-";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const min = Math.floor((sec % 3600) / 60);
  if (d > 0) return d + "天" + h + "小时";
  if (h > 0) return h + "小时" + min + "分";
  return min + "分钟";
}

const args = parseArgs();
const key = args.key || "";
const port = args.port || "6171";

if (!key) {
  $done({
    title: "Surge 运行状态",
    content: "还没填 key：模块参数里填 http-api 的 key",
    style: "alert",
  });
} else {
  $httpClient.get(
    {
      url: "http://127.0.0.1:" + port + "/v1/metrics",
      headers: { "X-Key": key },
      timeout: 5,
    },
    function (error, response, data) {
      if (error || !data) {
        $done({
          title: "Surge 运行状态",
          content: "连不上本机 API，检查 [General] 里 http-api 是否开启、端口/key 对不对",
          style: "error",
        });
        return;
      }
      const memBytes = metric(data, "surge_memory_bytes");
      const uptime = metric(data, "surge_uptime_seconds");
      const active = metric(data, "surge_active_requests");
      if (memBytes == null) {
        $done({
          title: "Surge 运行状态",
          content: "API 通了但没读到内存指标，Surge 版本可能太旧（需 iOS 5.22+）",
          style: "alert",
        });
        return;
      }
      const memMB = memBytes / 1024 / 1024;
      // iOS 网络扩展内存上限大致在 50MB 量级，接近就容易被系统杀重启，这里只作参考分档
      const style = memMB >= 45 ? "error" : memMB >= 35 ? "alert" : "good";
      const lines = [
        "内存 " + memMB.toFixed(1) + " MB",
        "活跃请求 " + (active == null ? "-" : Math.round(active)),
        "已运行 " + fmtUptime(uptime),
      ];
      $done({ title: "Surge 运行状态", content: lines.join("\n"), style: style });
    }
  );
}
