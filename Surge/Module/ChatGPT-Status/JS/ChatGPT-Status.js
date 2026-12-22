/**
 * ChatGPT 状态面板
 * 探测当前出口节点的 ChatGPT 可用性，并渲染详细面板。
 */

var CG_PANEL = (function () {
  'use strict';

  var STORE_KEY = 'cg_panel_v1_last';

  // 常见地区码 → 中文名
  var REGION = {
    SG: '新加坡', HK: '香港', TW: '台湾', JP: '日本', KR: '韩国',
    US: '美国', CA: '加拿大', GB: '英国', DE: '德国', FR: '法国',
    NL: '荷兰', IE: '爱尔兰', AU: '澳大利亚', NZ: '新西兰',
    IN: '印度', ID: '印尼', MY: '马来西亚', TH: '泰国', VN: '越南',
    PH: '菲律宾', BR: '巴西', AR: '阿根廷', CL: '智利', MX: '墨西哥',
    TR: '土耳其', AE: '阿联酋', IL: '以色列', ZA: '南非', RU: '俄罗斯',
    CN: '中国', MO: '澳门', SE: '瑞典', FI: '芬兰', NO: '挪威',
    DK: '丹麦', CH: '瑞士', AT: '奥地利', BE: '比利时', PL: '波兰',
    PT: '葡萄牙', ES: '西班牙', IT: '意大利', CZ: '捷克', UA: '乌克兰'
  };

  function trim(v) {
    return (v === null || v === undefined) ? '' : String(v).replace(/^\s+|\s+$/g, '');
  }

  function parseArgs(raw) {
    var out = {
      title: 'ChatGPT 状态',
      interval: 300,
      showIp: true,
      showNode: true,
      compact: false,
      iconstyle: 'gpt'
    };
    var s = String(raw || '');
    var pairs = s.split('&');
    for (var i = 0; i < pairs.length; i++) {
      var p = pairs[i];
      if (!p) continue;
      var eq = p.indexOf('=');
      if (eq < 0) continue;
      var k = trim(p.slice(0, eq)).toLowerCase();
      var v = trim(p.slice(eq + 1));
      if (k === 'title' && v && v !== '-') out.title = v;
      else if (k === 'interval') {
        var n = parseInt(v, 10);
        if (isFinite(n) && n >= 1) out.interval = n;
      } else if (k === 'showip') out.showIp = (v.toLowerCase() !== 'false' && v !== '0');
      else if (k === 'shownode') out.showNode = (v.toLowerCase() !== 'false' && v !== '0');
      else if (k === 'compact') out.compact = (v.toLowerCase() === 'true' || v === '1');
      else if (k === 'iconstyle' && v) out.iconstyle = v;
    }
    return out;
  }

  // trace 纯文本 → 对象
  function parseTrace(text) {
    var o = {};
    var lines = String(text || '').split('\n');
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i];
      if (!l) continue;
      var eq = l.indexOf('=');
      if (eq < 0) continue;
      o[trim(l.slice(0, eq))] = trim(l.slice(eq + 1));
    }
    return o;
  }

  function regionName(code) {
    var c = String(code || '').toUpperCase();
    if (!c) return '';
    return REGION[c] || '';
  }

  // IP 脱敏：保留前 3 段
  function maskIp(ip) {
    var s = String(ip || '');
    if (!s) return '';
    if (s.indexOf(':') >= 0) {
      var h = s.split(':');
      return h.slice(0, 3).join(':') + ':…';
    }
    var v = s.split('.');
    if (v.length === 4) return v[0] + '.' + v[1] + '.' + v[2] + '.…';
    return s;
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function clockStr() {
    var d = new Date();
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function intervalText(sec) {
    if (sec >= 3600) {
      var h = Math.round(sec / 3600);
      return '每 ' + h + ' 小时自动刷新';
    }
    if (sec >= 60) {
      var m = Math.round(sec / 60);
      return '每 ' + m + ' 分钟自动刷新';
    }
    return '每次打开自动刷新';
  }

  // 状态判定
  function judge(r) {
    var webOk = r.web && r.web.status === 200;
    var webBlocked = r.web && r.web.status === 403;
    var sessOk = r.session && r.session.status === 200;
    var sessBlocked = r.session && r.session.status === 403;
    var apiOk = r.api && r.api.status > 0;
    var apiAuthed = r.api && (r.api.status === 401 || r.api.status === 200);
    var anyNet = (r.trace && r.trace.ok) || (r.web && r.web.status > 0) ||
                 (r.api && r.api.status > 0) || (r.session && r.session.status > 0);

    if (!anyNet) return 'down';
    if (webBlocked || sessBlocked) return 'blocked';
    if (webOk && (sessOk || !r.session)) return 'ok';
    if (webOk || sessOk) return 'partial';
    if (apiAuthed) return 'partial';
    return 'down';
  }

  // 图标风格：气泡（默认，贴合对话场景）/ 星火 / 经典徽章
  var ICON_SETS = {
    // GPT 标志造型：六边形网格，四种状态共用，靠颜色区分
    gpt: {
      ok: 'circle.hexagongrid.fill',
      partial: 'circle.hexagongrid.fill',
      blocked: 'circle.hexagongrid.fill',
      down: 'circle.hexagongrid'
    },
    bubbles: {
      ok: 'checkmark.bubble.fill',
      partial: 'exclamationmark.bubble.fill',
      blocked: 'xmark.bubble.fill',
      down: 'bubble.left.and.bubble.right.fill'
    },
    sparkles: {
      ok: 'sparkles',
      partial: 'exclamationmark.triangle.fill',
      blocked: 'xmark.circle.fill',
      down: 'wifi.slash'
    },
    classic: {
      ok: 'checkmark.seal.fill',
      partial: 'exclamationmark.triangle.fill',
      blocked: 'xmark.seal.fill',
      down: 'wifi.slash'
    }
  };

  var META = {
    ok:      { color: '#30D158', head: '✅ ChatGPT 可用' },
    partial: { color: '#FF9F0A', head: '⚠️ ChatGPT 部分可用' },
    blocked: { color: '#FF453A', head: '🚫 ChatGPT 地区受限' },
    down:    { color: '#8E8E93', head: '📵 ChatGPT 连不上' }
  };

  var STYLE_ALIAS = {
    gpt: 'gpt', hexagon: 'gpt', hexagongrid: 'gpt', 'gpt图标': 'gpt', '六边形': 'gpt',
    bubbles: 'bubbles', bubble: 'bubbles', '气泡': 'bubbles',
    sparkles: 'sparkles', sparkle: 'sparkles', '星火': 'sparkles', '闪光': 'sparkles',
    classic: 'classic', seal: 'classic', '经典': 'classic', '徽章': 'classic'
  };

  // 取指定风格下的图标名
  function iconFor(state, style) {
    var set = ICON_SETS[STYLE_ALIAS[String(style || '').toLowerCase()] || 'gpt'] || ICON_SETS.gpt;
    return set[state] || set.ok;
  }

  // 精简模式：3 行内看完
  function buildCompact(r, arg, st, meta) {
    var tr = (r.trace && r.trace.data) || {};
    var loc = String(tr.loc || '').toUpperCase();
    var cn = regionName(loc);
    var L = [];
    L.push(meta.head);
    var where = [];
    if (loc) where.push(loc + (cn ? ' ' + cn : ''));
    if (tr.colo) where.push(tr.colo);
    if (r.trace && r.trace.ms > 0) where.push(r.trace.ms + 'ms');
    if (where.length) L.push(where.join(' · '));
    var flags = [];
    flags.push('网页 ' + (r.web && r.web.status === 200 ? '✓' : '✗'));
    flags.push('会话 ' + (r.session && r.session.status === 200 ? '✓' : '✗'));
    flags.push('接口 ' + (r.api && r.api.status > 0 ? '✓' : '✗'));
    L.push(flags.join(' · '));
    L.push(clockStr());
    return L.join('\n');
  }

  function statusLine(v, okText, failText) {
    var ms = (v && typeof v.ms === 'number' && v.ms > 0) ? ' · ' + v.ms + 'ms' : '';
    if (!v || v.status === 0) return '✗ 超时';
    if (v.status === 200) return '✓ ' + v.status + ms;
    if (v.status === 401) return '✓ 401 可达' + ms;
    if (v.status === 403) return '✗ 403 ' + (failText || '受限');
    if (v.status === 429) return '! 429 限流';
    if (v.status >= 500) return '✗ ' + v.status + ' 服务端';
    return '! ' + v.status;
  }

  function buildContent(r, arg) {
    var st = judge(r);
    var meta = META[st];

    if (arg.compact) return buildCompact(r, arg, st, meta);
    var tr = (r.trace && r.trace.data) || {};
    var loc = String(tr.loc || '').toUpperCase();
    var cn = regionName(loc);

    var L = [];
    L.push(meta.head);
    L.push('');

    // ---- 出口 ----
    var hasExit = loc || tr.colo || (arg.showIp && tr.ip);
    if (hasExit || (r.trace && r.trace.ok)) {
      L.push('▎出口');
      if (loc) L.push('地区 · ' + loc + (cn ? ' ' + cn : ''));

      // 节点与协议合并一行；隐藏节点时该行改称「协议」
      var nodeParts = [];
      var hasColo = arg.showNode && tr.colo;
      if (hasColo) nodeParts.push(tr.colo);
      if (tr.http) nodeParts.push(String(tr.http).toUpperCase());
      if (tr.tls) nodeParts.push(tr.tls);
      if (tr.warp && tr.warp !== 'off') nodeParts.push('WARP ' + tr.warp);
      if (nodeParts.length) {
        L.push((hasColo ? '节点 · ' : '协议 · ') + nodeParts.join(' · '));
      }

      if (arg.showIp && tr.ip) L.push('IP · ' + maskIp(tr.ip));
      if (r.trace && r.trace.ok && typeof r.trace.ms === 'number' && r.trace.ms > 0) {
        var ms = r.trace.ms;
        var q = ms < 300 ? '快' : (ms < 800 ? '正常' : (ms < 1500 ? '偏慢' : '很慢'));
        L.push('延迟 · ' + ms + ' ms · ' + q);
      }
      L.push('');
    }

    // ---- 探测 ----
    L.push('▎探测');
    L.push('网页 · ' + statusLine(r.web, '', '地区不支持'));
    L.push('会话 · ' + statusLine(r.session, '', '地区不支持'));
    L.push('接口 · ' + statusLine(r.api, '', '受限'));
    L.push('');

    // ---- 建议 ----
    L.push('▎建议');
    if (st === 'ok') {
      L.push('该节点可正常使用，直接打开即可');
    } else if (st === 'partial') {
      L.push('网页可达但部分接口异常，建议换节点再试');
    } else if (st === 'blocked') {
      L.push('当前地区不受支持，请切换到支持的地区');
    } else {
      L.push('请求全部失败，检查 Surge 与节点连通性');
    }

    L.push('');
    L.push(clockStr() + ' · ' + intervalText(arg.interval));

    return L.join('\n');
  }

  return {
    parseArgs: parseArgs,
    parseTrace: parseTrace,
    judge: judge,
    buildContent: buildContent,
    buildCompact: buildCompact,
    iconFor: iconFor,
    ICON_SETS: ICON_SETS,
    maskIp: maskIp,
    regionName: regionName,
    META: META,
    STORE_KEY: STORE_KEY
  };
})();

if (typeof $httpClient !== 'undefined') {
  var __arg = CG_PANEL.parseArgs(typeof $argument !== 'undefined' ? $argument : '');
  var __r = { trace: null, web: null, session: null, api: null };
  var __pending = 4;
  var __done = false;

  var __finish = function () {
    if (__done) return;
    __done = true;
    var st = CG_PANEL.judge(__r);
    var meta = CG_PANEL.META[st];
    var icon = CG_PANEL.iconFor(st, __arg.iconstyle);
    var content;
    try {
      content = CG_PANEL.buildContent(__r, __arg);
    } catch (e) {
      content = '面板渲染出错：' + String(e);
    }
    $done({
      title: __arg.title,
      content: content,
      icon: icon,
      'icon-color': meta.color
    });
  };

  var __step = function (slot, started, res) {
    var item = { ok: false, status: 0, data: null, ms: 0 };
    if (res && !res.error && res.response) {
      item.ok = true;
      item.status = res.response.status || 0;
      item.data = res.data;
    }
    item.ms = Date.now() - started;
    __r[slot] = item;
    __pending--;
    if (__pending <= 0) __finish();
  };

  var OPT = { timeout: 6, 'auto-redirect': false, 'auto-cookie': false };

  // trace：地区与连通性
  (function () {
    var t0 = Date.now();
    $httpClient.get(Object.assign({}, OPT, { url: 'https://chatgpt.com/cdn-cgi/trace' }),
      function (error, response, data) {
        var item = { ok: false, status: 0, data: {}, ms: Date.now() - t0 };
        if (!error && response && response.status === 200) {
          item.ok = true;
          item.status = response.status;
          item.data = CG_PANEL.parseTrace(data);
        }
        __r.trace = item;
        __pending--;
        if (__pending <= 0) __finish();
      });
  })();

  // 网页
  (function () {
    var t0 = Date.now();
    $httpClient.get(Object.assign({}, OPT, { url: 'https://chatgpt.com/' }),
      function (error, response, data) { __step('web', t0, { error: error, response: response, data: data }); });
  })();

  // 会话接口（体积最小）
  (function () {
    var t0 = Date.now();
    $httpClient.get(Object.assign({}, OPT, { url: 'https://chatgpt.com/api/auth/session' }),
      function (error, response, data) { __step('session', t0, { error: error, response: response, data: data }); });
  })();

  // 开放接口
  (function () {
    var t0 = Date.now();
    $httpClient.get(Object.assign({}, OPT, { url: 'https://api.openai.com/v1/models' }),
      function (error, response, data) { __step('api', t0, { error: error, response: response, data: data }); });
  })();

  // 兜底：任何请求挂死也要出面板
  setTimeout(function () { __finish(); }, 9000);

} else if (typeof module !== 'undefined' && module.exports) {
  module.exports = CG_PANEL;
}
