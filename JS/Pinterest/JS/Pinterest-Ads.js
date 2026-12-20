/***********************************
> 应用名称：Pinterest 去广告（Surge 版）v2
> 原作：sontt9/CoSN 的 pinterest.js（广告判定，已逐行核查）；
>   「推荐点子栏」字段签名取自 SysAdminDoc/HushPinterest 的
>   HomeSuggestions 实现（按其模型字段说明移植到 JSON 层）。
> 适配：小恩老弟。仅本地过滤响应，不联网、不存储、不外传。
> 处理两类东西：
>   1) 推广 Pin：接口下发时带 is_promoted 等标记字段，剔除；
>   2) 「为你的图板推荐的更多点子」推荐栏：两种形态——
>      a. 图板点子卡：同时带 board_id / board_name / header_text /
>         image_dominant_color_rgb 且没有 story_type 的条目；
>      b. 特定 story_type 的推荐行（homefeed_more_ideas_* 等）。
>      只在主页流和搜索页处理这两类，图板自己的点子页不动。
> 解析失败或无可移除内容时原样放行，不影响正常使用。
***********************************/

(function () {
  var url = (typeof $request !== "undefined" && $request && $request.url) || "";
  var TARGET =
    /^https:\/\/api\.pinterest\.com\/v3\/(?:feeds\/home|search\/tab|boards\/[^/]+\/ideas\/feed|pins\/[^/]+\/related\/modules|users\/me\/shuffles)\/(?:\?|$)/;
  // 推荐栏只在主页流 / 搜索页处理（图板自己的点子页保留其内容）
  var SUGGESTION_SCOPE =
    /^https:\/\/api\.pinterest\.com\/v3\/(?:feeds\/home|search\/tab)\/(?:\?|$)/.test(url);

  var SUGGESTION_STORY_TYPES = {
    homefeed_more_ideas_feed_story: true,
    homefeed_more_ideas_header: true,
    boards_more_ideas_feed_upsell_list_items: true,
    boards_more_ideas_feed_upsell_list_cards: true,
    homefeed_interest_exploration_module: true,
    blended_module_type_topics_board_recs: true,
  };

  function isPromoted(item) {
    if (!item || typeof item !== "object") return false;
    if (
      item.is_promoted === true ||
      item.is_shopping_ad === true ||
      item.promoted_is_removable === true ||
      item.promoted_is_lead_ad === true ||
      item.promoted_is_max_video === true ||
      item.promoted_is_catalog_carousel_ad === true
    ) {
      return true;
    }
    // 推广容器：推荐理由标明是广告，或整个画板是广告专用
    if (item.recommendation_reason && item.recommendation_reason.reason === "PROMOTED_PIN") {
      return true;
    }
    if (item.type === "pin" && item.board && item.board.is_ads_only === true) {
      return true;
    }
    return false;
  }

  function isSuggestion(item) {
    if (!item || typeof item !== "object") return false;
    var st = item.story_type;
    if (typeof st === "string" && SUGGESTION_STORY_TYPES[st.toLowerCase()]) {
      return true;
    }
    // 图板点子卡：四个字段齐全且没有 story_type（普通 Pin/Story 都不会同时具备）
    if (
      (st === undefined || st === null) &&
      item.board_id != null &&
      item.board_name != null &&
      item.header_text != null &&
      item.image_dominant_color_rgb != null
    ) {
      return true;
    }
    return false;
  }

  // 递归清理已知内容集合；story 容器被掏空后一并丢弃
  function sanitize(value, stats) {
    if (Array.isArray(value)) {
      var out = [];
      for (var i = 0; i < value.length; i++) {
        var item = value[i];
        if (isPromoted(item) || (SUGGESTION_SCOPE && isSuggestion(item))) {
          stats.removed += 1;
          continue;
        }
        var before =
          item && Array.isArray(item.objects) ? item.objects.length : 0;
        var cleaned = sanitize(item, stats);
        if (
          cleaned &&
          typeof cleaned === "object" &&
          cleaned.type === "story" &&
          Array.isArray(cleaned.objects) &&
          cleaned.objects.length === 0 &&
          before > 0
        ) {
          stats.removed += 1;
          continue;
        }
        out.push(cleaned);
      }
      return out;
    }
    if (value && typeof value === "object") {
      var keys = ["objects", "items", "pins", "modules"];
      for (var k = 0; k < keys.length; k++) {
        if (Object.prototype.hasOwnProperty.call(value, keys[k])) {
          value[keys[k]] = sanitize(value[keys[k]], stats);
        }
      }
    }
    return value;
  }

  try {
    if (!TARGET.test(url)) {
      $done({});
      return;
    }
    var body = $response.body;
    var obj = JSON.parse(body);
    if (!obj || !Array.isArray(obj.data)) {
      $done({});
      return;
    }
    var stats = { removed: 0 };
    obj.data = sanitize(obj.data, stats);
    if (stats.removed > 0) {
      console.log("Pinterest 去广告：移除推广/推荐内容 " + stats.removed + " 条");
      $done({ body: JSON.stringify(obj) });
    } else {
      $done({});
    }
  } catch (e) {
    $done({});
  }
})();
