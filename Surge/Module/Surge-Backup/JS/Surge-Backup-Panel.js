// surge-backup-panel.js — 显示上次同步结果
(function () {
  var raw = null;
  try { raw = $persistentStore.read("surge-backup-last"); } catch (e) {}
  if (!raw) {
    $done({ title: "Surge 配置同步", content: "尚未同步\n填好模块参数 TOKEN 后，点面板或等凌晨 3 点自动跑", icon: "arrow.triangle.2.circlepath", "icon-color": "#30D158" });
    return;
  }
  var j = {};
  try { j = JSON.parse(raw); } catch (e) {}
  var t = j.time ? new Date(j.time) : null;
  var when = t ? (t.getMonth() + 1) + "月" + t.getDate() + "日 " +
    (t.getHours() < 10 ? "0" : "") + t.getHours() + ":" + (t.getMinutes() < 10 ? "0" : "") + t.getMinutes() : "?";
  $done({
    title: "Surge 配置同步",
    content: (j.ok ? "✅ 上次成功 " : "❌ 上次失败 ") + when + "\n" + (j.repo || "") + "/" + (j.dir || "") + "\n" + (j.msg || ""),
    icon: "arrow.triangle.2.circlepath", "icon-color": j.ok ? "#30D158" : "#FF453A"
  });
})();
