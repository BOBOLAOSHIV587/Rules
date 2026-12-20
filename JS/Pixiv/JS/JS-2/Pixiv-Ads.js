/***********************************
> 应用名称：Pixiv 去广告 + 本地浏览记录（Surge 版）v3
> 原作：ddgksf2013（墨鱼）pixivAds.js，2022-12-03（仅第 1 层）
> 适配/扩展：小恩老弟（去混淆重写 + 广告位处理 + 本地浏览记录）
> 处理层：
>   1) oauth.secure.pixiv.net/auth/token 响应：user.is_premium 置 true，
>      App 视为高级会员（原作逻辑；也让浏览记录页入口放行）；
>   2) d.socdm.com/adsv/（底栏广告位）：直接返回空 JSON；
>   3) 模块规则层拦截 open-pixon.ads-pixiv.net（Pixiv 自有广告域名）；
>   4) 本地浏览记录：浏览记录是会员功能，数据在 Pixiv 服务器上，
>      非会员服务器不给数据。本层在本地记录你看过的作品
>      （拦截 /v1/illust/detail、/v1/novel/detail 的返回并存档），
>      打开浏览记录页时用本地存档应答 App 的请求，记录页照常显示。
>      只记录装上本版之后看过的作品，之前的记录服务器没存，补不回来。
> 安全：改写/应答/存档全在本地（$persistentStore），不外传任何数据。
***********************************/

(function () {
  var url = (typeof $request !== "undefined" && $request && $request.url) || "";

  function readStore(key) {
    try {
      var raw = $persistentStore.read(key);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  function record(key, item, cap) {
    if (!item || item.id == null) return;
    var list = readStore(key);
    var out = [item];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id !== item.id) out.push(list[i]);
    }
    try {
      $persistentStore.write(JSON.stringify(out.slice(0, cap)), key);
    } catch (e) {}
  }

  function mockList(key, field) {
    var body = {};
    body[field] = readStore(key);
    body.next_url = null;
    $done({
      response: {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(body),
      },
    });
  }

  // 底栏广告位：空响应
  if (url.indexOf("d.socdm.com") !== -1) {
    $done({
      response: {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: "{}",
      },
    });
    return;
  }

  // 浏览记录页：用本地存档应答
  if (url.indexOf("/v1/user/browsing-history/illusts") !== -1) {
    mockList("pixiv_hist_illusts", "illusts");
    return;
  }
  if (url.indexOf("/v1/user/browsing-history/novels") !== -1) {
    mockList("pixiv_hist_novels", "novels");
    return;
  }

  // 以下为响应脚本：需要 $response
  try {
    var obj = JSON.parse($response.body);

    // 登录令牌：标记高级会员（逐项守卫，结构变化只跳过不报错）
    if (url.indexOf("/auth/token") !== -1) {
      if (obj && obj.response && obj.response.user) {
        obj.response.user.is_premium = true;
      }
      if (obj && obj.user) {
        obj.user.is_premium = true;
      }
      $done({ body: JSON.stringify(obj) });
      return;
    }

    // 看作品/小说时：把作品对象存进本地浏览记录（原样放行，不改响应）
    if (url.indexOf("/v1/illust/detail") !== -1 && obj && obj.illust) {
      record("pixiv_hist_illusts", obj.illust, 200);
    } else if (url.indexOf("/v1/novel/detail") !== -1 && obj && obj.novel) {
      record("pixiv_hist_novels", obj.novel, 100);
    }
    $done({});
  } catch (e) {
    $done({});
  }
})();
