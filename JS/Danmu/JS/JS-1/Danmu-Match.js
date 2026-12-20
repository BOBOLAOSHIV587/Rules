/*
* 弹幕本地优先 · 构建 1213-17（2026-12-13）
* 虚拟地址模式：播放器填虚拟地址（默认 danmu.127.0.0.1.sslip.io，后面无服务器），请求全由脚本本地答——search/match/comment 优先从手机本地网络直取五源弹幕（爱奇艺/优酷/腾讯/芒果TV/哔哩哔哩，移植自 danmu_api v1.22.1）；本地未命中时按「回源地址」（可选）代取，没填回源则返回空。
* 兼容老用法：播放器填真实弹幕服务地址时，未命中仍放行回该服务。
* 参数：每源 直连/代理/关闭 三段选择 + 全局代理策略名 + 弹幕条数上限 + 可选云缓存（Upstash Redis）；发布版无个人配置。
*/

/**
 * Loon 弹幕插件 - Bilibili (B站) PGC 弹幕源模块
 * 移植自 danmu_api (sources/bilibili.js + utils/codec-util.js)
 * 纯原生 JS (ES2019)，零依赖，无 import/require
 */

function createBilibiliSource(net, options) {
  if (!net || typeof net.fetchJson !== 'function' || typeof net.fetchBase64 !== 'function') {
    throw new Error('createBilibiliSource(net, options): net.fetchJson and net.fetchBase64 are required');
  }

  var opts = options || {};
  var limit = (typeof opts.limit === 'number' && opts.limit > 0) ? Math.floor(opts.limit) : 8000;
  var cookie = typeof opts.cookie === 'string' ? opts.cookie : '';
  var accessKey = typeof opts.accessKey === 'string' ? opts.accessKey : '';

  var WBI_MIXIN_KEY_TABLE = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
    33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40,
    61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
    36, 20, 34, 44, 52
  ];
  var WBI_FALLBACK_KEY = 'dba4a5925b345b4598b7452c75070bca';
  var WBI_CACHE_TTL = 3600;
  var wbiCache = { key: null, timestamp: 0 };

  var DEFAULT_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Referer': 'https://www.bilibili.com/'
  };

  function buildHeaders(extra) {
    var h = {};
    var k;
    for (k in DEFAULT_HEADERS) {
      if (Object.prototype.hasOwnProperty.call(DEFAULT_HEADERS, k)) {
        h[k] = DEFAULT_HEADERS[k];
      }
    }
    if (cookie) {
      h['Cookie'] = cookie;
    }
    if (extra) {
      for (k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k)) {
          h[k] = extra[k];
        }
      }
    }
    return h;
  }

  // ===================== 编解码工具 (ES2019 兼容) =====================

  function md5(message) {
    function toUtf8(str) {
      var utf8 = '';
      for (var i = 0; i < str.length; i++) {
        var charCode = str.charCodeAt(i);
        if (charCode < 0x80) {
          utf8 += String.fromCharCode(charCode);
        } else if (charCode < 0x800) {
          utf8 += String.fromCharCode(0xc0 | (charCode >> 6));
          utf8 += String.fromCharCode(0x80 | (charCode & 0x3f));
        } else if (charCode < 0xd800 || charCode >= 0xe000) {
          utf8 += String.fromCharCode(0xe0 | (charCode >> 12));
          utf8 += String.fromCharCode(0x80 | ((charCode >> 6) & 0x3f));
          utf8 += String.fromCharCode(0x80 | (charCode & 0x3f));
        } else {
          var codePoint = 0x10000 + (((charCode & 0x3ff) << 10) | (str.charCodeAt(++i) & 0x3ff));
          utf8 += String.fromCharCode(0xf0 | (codePoint >> 18));
          utf8 += String.fromCharCode(0x80 | ((codePoint >> 12) & 0x3f));
          utf8 += String.fromCharCode(0x80 | ((codePoint >> 6) & 0x3f));
          utf8 += String.fromCharCode(0x80 | (codePoint & 0x3f));
        }
      }
      return utf8;
    }

    var msgStr = toUtf8(String(message));

    function rotateLeft(lValue, iShiftBits) {
      return (lValue << iShiftBits) | (lValue >>> (32 - iShiftBits));
    }

    function addUnsigned(lX, lY) {
      var lX4 = lX & 0x40000000;
      var lY4 = lY & 0x40000000;
      var lX8 = lX & 0x80000000;
      var lY8 = lY & 0x80000000;
      var lResult = (lX & 0x3FFFFFFF) + (lY & 0x3FFFFFFF);
      if (lX4 & lY4) return lResult ^ 0x80000000 ^ lX8 ^ lY8;
      if (lX4 | lY4) {
        if (lResult & 0x40000000) return lResult ^ 0xC0000000 ^ lX8 ^ lY8;
        return lResult ^ 0x40000000 ^ lX8 ^ lY8;
      }
      return lResult ^ lX8 ^ lY8;
    }

    function F(x, y, z) { return (x & y) | (~x & z); }
    function G(x, y, z) { return (x & z) | (y & ~z); }
    function H(x, y, z) { return x ^ y ^ z; }
    function I(x, y, z) { return y ^ (x | ~z); }

    function FF(a, b, c, d, x, s, ac) {
      a = addUnsigned(a, addUnsigned(addUnsigned(F(b, c, d), x), ac));
      return addUnsigned(rotateLeft(a, s), b);
    }
    function GG(a, b, c, d, x, s, ac) {
      a = addUnsigned(a, addUnsigned(addUnsigned(G(b, c, d), x), ac));
      return addUnsigned(rotateLeft(a, s), b);
    }
    function HH(a, b, c, d, x, s, ac) {
      a = addUnsigned(a, addUnsigned(addUnsigned(H(b, c, d), x), ac));
      return addUnsigned(rotateLeft(a, s), b);
    }
    function II(a, b, c, d, x, s, ac) {
      a = addUnsigned(a, addUnsigned(addUnsigned(I(b, c, d), x), ac));
      return addUnsigned(rotateLeft(a, s), b);
    }

    function convertToWordArray(str) {
      var lMessageLength = str.length;
      var lNumberOfWords = (((lMessageLength + 8) >>> 6) + 1) * 16;
      var lWordArray = new Array(lNumberOfWords);
      var i;
      for (i = 0; i < lNumberOfWords; i++) lWordArray[i] = 0;
      for (i = 0; i < lMessageLength; i++) {
        lWordArray[i >> 2] |= str.charCodeAt(i) << ((i % 4) * 8);
      }
      lWordArray[lMessageLength >> 2] |= 0x80 << ((lMessageLength % 4) * 8);
      lWordArray[lNumberOfWords - 2] = lMessageLength * 8;
      return lWordArray;
    }

    function wordToHex(lValue) {
      var wordToHexValue = '';
      for (var lCount = 0; lCount <= 3; lCount++) {
        var lByte = (lValue >>> (lCount * 8)) & 255;
        var wordToHexValueTemp = '0' + lByte.toString(16);
        wordToHexValue += wordToHexValueTemp.substr(wordToHexValueTemp.length - 2, 2);
      }
      return wordToHexValue;
    }

    var x = convertToWordArray(msgStr);
    var a = 0x67452301;
    var b = 0xEFCDAB89;
    var c = 0x98BADCFE;
    var d = 0x10325476;

    for (var k = 0; k < x.length; k += 16) {
      var AA = a, BB = b, CC = c, DD = d;

      a = FF(a, b, c, d, x[k + 0], 7, 0xD76AA478);
      d = FF(d, a, b, c, x[k + 1], 12, 0xE8C7B756);
      c = FF(c, d, a, b, x[k + 2], 17, 0x242070DB);
      b = FF(b, c, d, a, x[k + 3], 22, 0xC1BDCEEE);
      a = FF(a, b, c, d, x[k + 4], 7, 0xF57C0FAF);
      d = FF(d, a, b, c, x[k + 5], 12, 0x4787C62A);
      c = FF(c, d, a, b, x[k + 6], 17, 0xA8304613);
      b = FF(b, c, d, a, x[k + 7], 22, 0xFD469501);
      a = FF(a, b, c, d, x[k + 8], 7, 0x698098D8);
      d = FF(d, a, b, c, x[k + 9], 12, 0x8B44F7AF);
      c = FF(c, d, a, b, x[k + 10], 17, 0xFFFF5BB1);
      b = FF(b, c, d, a, x[k + 11], 22, 0x895CD7BE);
      a = FF(a, b, c, d, x[k + 12], 7, 0x6B901122);
      d = FF(d, a, b, c, x[k + 13], 12, 0xFD987193);
      c = FF(c, d, a, b, x[k + 14], 17, 0xA679438E);
      b = FF(b, c, d, a, x[k + 15], 22, 0x49B40821);

      a = GG(a, b, c, d, x[k + 1], 5, 0xF61E2562);
      d = GG(d, a, b, c, x[k + 6], 9, 0xC040B340);
      c = GG(c, d, a, b, x[k + 11], 14, 0x265E5A51);
      b = GG(b, c, d, a, x[k + 0], 20, 0xE9B6C7AA);
      a = GG(a, b, c, d, x[k + 5], 5, 0xD62F105D);
      d = GG(d, a, b, c, x[k + 10], 9, 0x02441453);
      c = GG(c, d, a, b, x[k + 15], 14, 0xD8A1E681);
      b = GG(b, c, d, a, x[k + 4], 20, 0xE7D3FBC8);
      a = GG(a, b, c, d, x[k + 9], 5, 0x21E1CDE6);
      d = GG(d, a, b, c, x[k + 14], 9, 0xC33707D6);
      c = GG(c, d, a, b, x[k + 3], 14, 0xF4D50D87);
      b = GG(b, c, d, a, x[k + 8], 20, 0x455A14ED);
      a = GG(a, b, c, d, x[k + 13], 5, 0xA9E3E905);
      d = GG(d, a, b, c, x[k + 2], 9, 0xFCEFA3F8);
      c = GG(c, d, a, b, x[k + 7], 14, 0x676F02D9);
      b = GG(b, c, d, a, x[k + 12], 20, 0x8D2A4C8A);

      a = HH(a, b, c, d, x[k + 5], 4, 0xFFFA3942);
      d = HH(d, a, b, c, x[k + 8], 11, 0x8771F681);
      c = HH(c, d, a, b, x[k + 11], 16, 0x6D9D6122);
      b = HH(b, c, d, a, x[k + 14], 23, 0xFDE5380C);
      a = HH(a, b, c, d, x[k + 1], 4, 0xA4BEEA44);
      d = HH(d, a, b, c, x[k + 4], 11, 0x4BDECFA9);
      c = HH(c, d, a, b, x[k + 7], 16, 0xF6BB4B60);
      b = HH(b, c, d, a, x[k + 10], 23, 0xBEBFBC70);
      a = HH(a, b, c, d, x[k + 13], 4, 0x289B7EC6);
      d = HH(d, a, b, c, x[k + 0], 11, 0xEAA127FA);
      c = HH(c, d, a, b, x[k + 3], 16, 0xD4EF3085);
      b = HH(b, c, d, a, x[k + 6], 23, 0x04881D05);
      a = HH(a, b, c, d, x[k + 9], 4, 0xD9D4D039);
      d = HH(d, a, b, c, x[k + 12], 11, 0xE6DB99E5);
      c = HH(c, d, a, b, x[k + 15], 16, 0x1FA27CF8);
      b = HH(b, c, d, a, x[k + 2], 23, 0xC4AC5665);

      a = II(a, b, c, d, x[k + 0], 6, 0xF4292244);
      d = II(d, a, b, c, x[k + 7], 10, 0x432AFF97);
      c = II(c, d, a, b, x[k + 14], 15, 0xAB9423A7);
      b = II(b, c, d, a, x[k + 5], 21, 0xFC93A039);
      a = II(a, b, c, d, x[k + 12], 6, 0x655B59C3);
      d = II(d, a, b, c, x[k + 3], 10, 0x8F0CCC92);
      c = II(c, d, a, b, x[k + 10], 15, 0xFFEFF47D);
      b = II(b, c, d, a, x[k + 1], 21, 0x85845DD1);
      a = II(a, b, c, d, x[k + 8], 6, 0x6FA87E4F);
      d = II(d, a, b, c, x[k + 15], 10, 0xFE2CE6E0);
      c = II(c, d, a, b, x[k + 6], 15, 0xA3014314);
      b = II(b, c, d, a, x[k + 13], 21, 0x4E0811A1);
      a = II(a, b, c, d, x[k + 4], 6, 0xF7537E82);
      d = II(d, a, b, c, x[k + 11], 10, 0xBD3AF235);
      c = II(c, d, a, b, x[k + 2], 15, 0x2AD7D2BB);
      b = II(b, c, d, a, x[k + 9], 21, 0xEB86D391);

      a = addUnsigned(a, AA);
      b = addUnsigned(b, BB);
      c = addUnsigned(c, CC);
      d = addUnsigned(d, DD);
    }

    return (wordToHex(a) + wordToHex(b) + wordToHex(c) + wordToHex(d)).toLowerCase();
  }

  function base64ToBytes(b64) {
    if (!b64) return new Uint8Array(0);
    var clean = String(b64).replace(/[\r\n\s]/g, '');
    var binaryString;
    if (typeof atob === 'function') {
      binaryString = atob(clean);
    } else {
      var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
      var str = '';
      var buffer = 0;
      var bits = 0;
      for (var i = 0; i < clean.length; i++) {
        var ch = clean.charAt(i);
        if (ch === '=') break;
        var val = chars.indexOf(ch);
        if (val < 0) continue;
        buffer = (buffer << 6) | val;
        bits += 6;
        if (bits >= 8) {
          bits -= 8;
          str += String.fromCharCode((buffer >> bits) & 0xFF);
        }
      }
      binaryString = str;
    }
    var len = binaryString.length;
    var bytes = new Uint8Array(len);
    for (var j = 0; j < len; j++) {
      bytes[j] = binaryString.charCodeAt(j);
    }
    return bytes;
  }

  function utf8BytesToString(bytes) {
    var str = '';
    var i = 0;
    while (i < bytes.length) {
      var b1 = bytes[i++];
      if (b1 < 0x80) {
        str += String.fromCharCode(b1);
      } else if (b1 >= 0xc0 && b1 < 0xe0) {
        var b2 = bytes[i++];
        str += String.fromCharCode(((b1 & 0x1f) << 6) | (b2 & 0x3f));
      } else if (b1 >= 0xe0 && b1 < 0xf0) {
        var c2 = bytes[i++];
        var c3 = bytes[i++];
        str += String.fromCharCode(((b1 & 0x0f) << 12) | ((c2 & 0x3f) << 6) | (c3 & 0x3f));
      } else if (b1 >= 0xf0) {
        var d2 = bytes[i++];
        var d3 = bytes[i++];
        var d4 = bytes[i++];
        var codepoint = ((b1 & 0x07) << 18) |
                          ((d2 & 0x3f) << 12) |
                          ((d3 & 0x3f) << 6) |
                          (d4 & 0x3f);
        var cp = codepoint - 0x10000;
        str += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
      }
    }
    return str;
  }

  // 纯 ES2019 varint 读取（不依赖 BigInt，使用高低位算术支持 >32 位整数）
  function readVarint(bytes, offset) {
    var lo = 0;
    var hi = 0;
    var pos = offset;
    var shift = 0;
    while (pos < bytes.length) {
      var b = bytes[pos++];
      var lowBits = b & 0x7f;
      if (shift < 28) {
        lo |= lowBits << shift;
      } else if (shift === 28) {
        lo |= (lowBits & 0x0f) << 28;
        hi |= lowBits >>> 4;
      } else {
        hi |= lowBits << (shift - 32);
      }
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    var val = (hi >>> 0) * 4294967296 + (lo >>> 0);
    return [val, pos];
  }

  function readLengthDelimited(bytes, offset) {
    var res = readVarint(bytes, offset);
    var length = res[0];
    var start = res[1];
    var end = start + length;
    return [bytes.slice(start, end), end];
  }

  function skipField(bytes, offset, wireType) {
    if (wireType === 0) return readVarint(bytes, offset)[1];
    if (wireType === 1) return offset + 8;
    if (wireType === 2) return readLengthDelimited(bytes, offset)[1];
    if (wireType === 5) return offset + 4;
    return -1;
  }

  function parseDanmakuBase64(base64) {
    var bytes = base64ToBytes(base64);
    var elems = [];
    var offset = 0;

    while (offset < bytes.length) {
      var keyRes = readVarint(bytes, offset);
      var key = keyRes[0];
      offset = keyRes[1];
      var fieldNumber = key >>> 3;
      var wireType = key & 0x07;

      if (fieldNumber !== 1 || wireType !== 2) {
        var skipped = skipField(bytes, offset, wireType);
        if (skipped <= offset) break;
        offset = skipped;
        continue;
      }

      var msgRes = readLengthDelimited(bytes, offset);
      var msgBytes = msgRes[0];
      offset = msgRes[1];

      var innerOffset = 0;
      var elem = {};

      while (innerOffset < msgBytes.length) {
        var tagRes = readVarint(msgBytes, innerOffset);
        var tag = tagRes[0];
        innerOffset = tagRes[1];
        var fNum = tag >>> 3;
        var wType = tag & 0x07;

        if (wType === 0) {
          var vRes = readVarint(msgBytes, innerOffset);
          var val = vRes[0];
          innerOffset = vRes[1];
          if (fNum === 1) elem.id = val;
          else if (fNum === 2) elem.progress = val;
          else if (fNum === 3) elem.mode = val;
          else if (fNum === 4) elem.fontsize = val;
          else if (fNum === 5) elem.color = val;
          else if (fNum === 8) elem.ctime = val;
          else if (fNum === 9) elem.weight = val;
          else if (fNum === 11) elem.pool = val;
          else if (fNum === 13) elem.attr = val;
          else if (fNum === 15) elem.like_num = val;
          else if (fNum === 17) elem.dm_type_v2 = val;
        } else if (wType === 2) {
          var bRes = readLengthDelimited(msgBytes, innerOffset);
          var valBytes = bRes[0];
          innerOffset = bRes[1];
          if (fNum === 6) elem.midHash = utf8BytesToString(valBytes);
          else if (fNum === 7) elem.content = utf8BytesToString(valBytes);
          else if (fNum === 10) elem.action = utf8BytesToString(valBytes);
          else if (fNum === 12) elem.idStr = utf8BytesToString(valBytes);
          else if (fNum === 14) elem.animation = utf8BytesToString(valBytes);
          else if (fNum === 16) elem.color_v2 = utf8BytesToString(valBytes);
        } else {
          var innerSkipped = skipField(msgBytes, innerOffset, wType);
          if (innerSkipped <= innerOffset) break;
          innerOffset = innerSkipped;
        }
      }

      elems.push(elem);
    }

    return elems;
  }

  // 解析 dm/web/view 的 protobuf 响应，提取分段总数 dm_sge.total（field 4 -> sub-field 2）
  function parseDmViewSegmentTotal(base64) {
    var bytes = base64ToBytes(base64);
    var offset = 0;
    while (offset < bytes.length) {
      var keyRes = readVarint(bytes, offset);
      var key = keyRes[0];
      offset = keyRes[1];
      var fieldNumber = key >>> 3;
      var wireType = key & 0x07;

      if (fieldNumber === 4 && wireType === 2) {
        var subRes = readLengthDelimited(bytes, offset);
        var subBytes = subRes[0];
        offset = subRes[1];
        var subOffset = 0;
        while (subOffset < subBytes.length) {
          var sTagRes = readVarint(subBytes, subOffset);
          var sTag = sTagRes[0];
          subOffset = sTagRes[1];
          var sNum = sTag >>> 3;
          var sType = sTag & 0x07;
          if (sType === 0) {
            var svRes = readVarint(subBytes, subOffset);
            subOffset = svRes[1];
            if (sNum === 2) return svRes[0];
          } else {
            var sSkip = skipField(subBytes, subOffset, sType);
            if (sSkip <= subOffset) break;
            subOffset = sSkip;
          }
        }
      } else {
        var skipped = skipField(bytes, offset, wireType);
        if (skipped <= offset) break;
        offset = skipped;
      }
    }
    return 0;
  }

  function decodeHtmlEntities(str) {
    if (!str) return str;
    var namedEntities = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&apos;': "'" };
    function fromCp(codePoint) {
      if (codePoint <= 0xFFFF) return String.fromCharCode(codePoint);
      codePoint -= 0x10000;
      return String.fromCharCode((codePoint >> 10) + 0xD800, (codePoint & 0x3FF) + 0xDC00);
    }
    return str
      .replace(/&[a-zA-Z]+;/g, function (match) {
        return namedEntities[match] || match;
      })
      .replace(/&#(\d+);/g, function (_, num) {
        return fromCp(parseInt(num, 10));
      })
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, hex) {
        return fromCp(parseInt(hex, 16));
      });
  }

  // ===================== WBI 签名 =====================

  function getWbiMixinKey() {
    var now = Math.floor(Date.now() / 1000);
    if (wbiCache.key && (now - wbiCache.timestamp < WBI_CACHE_TTL)) {
      return Promise.resolve(wbiCache.key);
    }

    return net.fetchJson('https://api.bilibili.com/x/web-interface/nav', buildHeaders())
      .then(function (data) {
        var wbiImg = data && data.data && data.data.wbi_img;
        if (!wbiImg || !wbiImg.img_url || !wbiImg.sub_url) {
          return WBI_FALLBACK_KEY;
        }
        var imgPart = wbiImg.img_url.split('/').pop() || '';
        var subPart = wbiImg.sub_url.split('/').pop() || '';
        var imgKey = imgPart.split('.')[0] || '';
        var subKey = subPart.split('.')[0] || '';
        var combined = imgKey + subKey;
        if (!combined) return WBI_FALLBACK_KEY;

        var chars = [];
        for (var i = 0; i < WBI_MIXIN_KEY_TABLE.length; i++) {
          chars.push(combined.charAt(WBI_MIXIN_KEY_TABLE[i]));
        }
        var mixinKey = chars.join('').substring(0, 32);
        wbiCache.key = mixinKey;
        wbiCache.timestamp = now;
        return mixinKey;
      })
      .catch(function () {
        return WBI_FALLBACK_KEY;
      });
  }

  function signWbiParams(params, mixinKey) {
    var signed = {};
    var k;
    for (k in params) {
      if (Object.prototype.hasOwnProperty.call(params, k)) {
        signed[k] = params[k];
      }
    }
    signed.wts = Math.floor(Date.now() / 1000);

    var keys = Object.keys(signed).sort();
    var parts = [];
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      var val = signed[key] === undefined || signed[key] === null ? '' : signed[key];
      parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(val));
    }
    var query = parts.join('&');
    var wRid = md5(query + mixinKey);
    return query + '&w_rid=' + wRid;
  }

  // ===================== 搜索与分集 =====================

  function extractMediaType(seasonTypeName) {
    var typeName = (seasonTypeName || '').toLowerCase();
    if (typeName.indexOf('电影') !== -1 || typeName.indexOf('movie') !== -1) return '电影';
    if (typeName.indexOf('番剧') !== -1 || typeName.indexOf('国创') !== -1 ||
        typeName.indexOf('动漫') !== -1 || typeName.indexOf('anime') !== -1) return '动漫';
    if (typeName.indexOf('纪录片') !== -1 || typeName.indexOf('documentary') !== -1) return '纪录片';
    if (typeName.indexOf('综艺') !== -1 || typeName.indexOf('variety') !== -1) return '综艺';
    return '电视剧';
  }

  function formatEpisodeTitle(ep, index) {
    if (ep.show_title) return String(ep.show_title).trim();
    var epIndex = ep.title ? String(ep.title) : String(index + 1);
    var longTitle = ep.long_title ? String(ep.long_title) : '';
    var display = /^\d+(\.\d+)?$/.test(epIndex) ? ('第' + epIndex + '话') : epIndex;
    if (longTitle && longTitle !== epIndex) {
      display += ' ' + longTitle;
    }
    return display.trim();
  }

  function encodeEpisodeId(seasonId, ep) {
    // 格式: ss{seasonId}|ep{epId}|cid{cid}|aid{aid}|dur{durationSec}
    var epId = ep.id || 0;
    var cid = ep.cid || 0;
    var aid = ep.aid || 0;
    var durSec = ep.duration ? Math.ceil(ep.duration / 1000) : 0;
    return 'ss' + seasonId + '|ep' + epId + '|cid' + cid + '|aid' + aid + '|dur' + durSec;
  }

  function decodeEpisodeId(episodeId) {
    var str = String(episodeId || '');
    var res = { seasonId: '', epId: '', cid: '', aid: '', duration: 0 };
    var parts = str.split('|');
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (p.indexOf('ss') === 0) res.seasonId = p.slice(2);
      else if (p.indexOf('ep') === 0) res.epId = p.slice(2);
      else if (p.indexOf('cid') === 0) res.cid = p.slice(3);
      else if (p.indexOf('aid') === 0) res.aid = p.slice(3);
      else if (p.indexOf('dur') === 0) res.duration = parseFloat(p.slice(3)) || 0;
    }
    return res;
  }

  function getPgcEpisodes(seasonId) {
    var url = 'https://api.bilibili.com/pgc/view/web/season?season_id=' + encodeURIComponent(seasonId);
    return net.fetchJson(url, buildHeaders())
      .then(function (data) {
        if (!data || data.code !== 0 || !data.result) return [];
        var rawEps = (data.result.main_section && data.result.main_section.episodes) || data.result.episodes || [];
        var episodes = [];
        for (var i = 0; i < rawEps.length; i++) {
          var ep = rawEps[i];
          if (!ep || !ep.cid) continue;
          episodes.push({
            episodeId: encodeEpisodeId(seasonId, ep),
            episodeTitle: formatEpisodeTitle(ep, i)
          });
        }
        return episodes;
      })
      .catch(function () {
        return [];
      });
  }

  function searchByType(keyword, searchType, mixinKey) {
    var qs = signWbiParams({ keyword: keyword, search_type: searchType }, mixinKey);
    var url = 'https://api.bilibili.com/x/web-interface/wbi/search/type?' + qs;
    return net.fetchJson(url, buildHeaders())
      .then(function (data) {
        if (!data || data.code !== 0 || !data.data || !Array.isArray(data.data.result)) {
          return [];
        }
        return data.data.result;
      })
      .catch(function () {
        return [];
      });
  }

  function search(keyword) {
    if (!keyword || !String(keyword).trim()) {
      return Promise.resolve([]);
    }
    var kw = String(keyword).trim();

    return getWbiMixinKey().then(function (mixinKey) {
      return Promise.all([
        searchByType(kw, 'media_bangumi', mixinKey),
        searchByType(kw, 'media_ft', mixinKey)
      ]);
    }).then(function (pair) {
      var rawList = pair[0].concat(pair[1]);
      var seenSeason = {};
      var items = [];

      for (var i = 0; i < rawList.length; i++) {
        var item = rawList[i];
        if (!item || !item.season_id) continue;
        var sid = String(item.season_id);
        if (seenSeason[sid]) continue;
        seenSeason[sid] = true;

        var title = decodeHtmlEntities(String(item.title || '').replace(/<[^>]+>/g, ''))
          .replace(/:/g, '：')
          .trim();

        var yr = null;
        if (item.pubdate) {
          if (typeof item.pubdate === 'number') yr = new Date(item.pubdate * 1000).getFullYear();
          else if (typeof item.pubdate === 'string' && item.pubdate.length >= 4) yr = parseInt(item.pubdate.substring(0, 4), 10) || null;
        }
        if (!yr && item.pubtime) yr = new Date(item.pubtime * 1000).getFullYear();

        items.push({
          animeId: 'ss' + sid,
          seasonId: sid,
          animeTitle: title,
          imageUrl: item.cover || '',
          year: yr,
          type: extractMediaType(item.season_type_name)
        });
      }

      return Promise.all(items.map(function (entry) {
        return getPgcEpisodes(entry.seasonId).then(function (episodes) {
          return {
            animeId: entry.animeId,
            animeTitle: entry.animeTitle,
            imageUrl: entry.imageUrl || '',
            year: entry.year || null,
            type: entry.type,
            episodes: episodes
          };
        });
      }));
    }).then(function (animes) {
      return animes.filter(function (a) {
        return a.episodes && a.episodes.length > 0;
      });
    });
  }

  // ===================== 弹幕获取与抽样 =====================

  function resolveEpisodeMeta(episodeId) {
    var parsed = decodeEpisodeId(episodeId);
    if (parsed.cid) {
      return Promise.resolve(parsed);
    }
    var query = parsed.epId
      ? ('ep_id=' + encodeURIComponent(parsed.epId))
      : (parsed.seasonId ? ('season_id=' + encodeURIComponent(parsed.seasonId)) : '');
    if (!query) return Promise.resolve(null);

    return net.fetchJson('https://api.bilibili.com/pgc/view/web/season?' + query, buildHeaders())
      .then(function (data) {
        if (!data || data.code !== 0 || !data.result) return null;
        var eps = (data.result.main_section && data.result.main_section.episodes) || data.result.episodes || [];
        var target = null;
        if (parsed.epId) {
          for (var i = 0; i < eps.length; i++) {
            if (String(eps[i].id) === String(parsed.epId)) {
              target = eps[i];
              break;
            }
          }
        } else if (eps.length > 0) {
          target = eps[0];
        }
        if (!target || !target.cid) return null;
        return {
          seasonId: parsed.seasonId || String(data.result.season_id || ''),
          epId: String(target.id || ''),
          cid: String(target.cid),
          aid: String(target.aid || ''),
          duration: target.duration ? Math.ceil(target.duration / 1000) : 0
        };
      })
      .catch(function () {
        return null;
      });
  }

  function getSegmentTotal(meta) {
    var viewUrl = 'https://api.bilibili.com/x/v2/dm/web/view?type=1&oid=' + encodeURIComponent(meta.cid);
    if (meta.aid) viewUrl += '&pid=' + encodeURIComponent(meta.aid);

    return net.fetchBase64(viewUrl, buildHeaders())
      .then(function (b64) {
        var total = parseDmViewSegmentTotal(b64);
        if (total > 0) return total;
        return meta.duration > 0 ? Math.ceil(meta.duration / 360) : 36;
      })
      .catch(function () {
        return meta.duration > 0 ? Math.ceil(meta.duration / 360) : 36;
      });
  }

  function formatDanmakuElem(elem) {
    var timeSec = (typeof elem.progress === 'number' ? elem.progress / 1000 : 0).toFixed(2);
    var mode = elem.mode || 1;
    var color = elem.color !== undefined ? elem.color : 16777215;
    var midHash = elem.midHash || '';
    var fontsize = elem.fontsize || 25;
    var ctime = elem.ctime || 0;
    var pool = elem.pool || 0;
    var idStr = elem.idStr || (elem.id !== undefined ? String(elem.id) : '0');
    var p = [timeSec, mode, color, midHash, fontsize, ctime, pool, idStr].join(',');
    return {
      p: p,
      m: elem.content || '',
      like: elem.like_num || 0
    };
  }

  function uniformSample(list, maxCount) {
    console.log('[本地弹幕] B站原始弹幕 ' + list.length + ' 条' + (list.length > maxCount ? '，采样保留 ' + maxCount + ' 条' : ''));
    if (list.length <= maxCount) return list;
    var sampled = new Array(maxCount);
    var step = list.length / maxCount;
    for (var i = 0; i < maxCount; i++) {
      sampled[i] = list[Math.floor(i * step)];
    }
    return sampled;
  }

  function getComments(episodeId) {
    return resolveEpisodeMeta(episodeId).then(function (meta) {
      if (!meta || !meta.cid) return [];

      return getSegmentTotal(meta).then(function (totalSegments) {
        var segUrls = [];
        for (var i = 1; i <= totalSegments; i++) {
          var u = 'https://api.bilibili.com/x/v2/dm/web/seg.so?type=1&oid=' + encodeURIComponent(meta.cid);
          if (meta.aid) u += '&pid=' + encodeURIComponent(meta.aid);
          u += '&segment_index=' + i;
          if (accessKey) u += '&access_key=' + encodeURIComponent(accessKey);
          segUrls.push(u);
        }

        var BATCH_SIZE = 8;
        var allComments = [];
        var idx = 0;

        function nextBatch() {
          if (idx >= segUrls.length) {
            return Promise.resolve(uniformSample(allComments, limit));
          }
          var batch = segUrls.slice(idx, idx + BATCH_SIZE);
          idx += BATCH_SIZE;

          return Promise.all(batch.map(function (segUrl) {
            return net.fetchBase64(segUrl, buildHeaders())
              .then(function (b64) {
                return { ok: true, elems: parseDanmakuBase64(b64) };
              })
              .catch(function () {
                return { ok: false, elems: [] };
              });
          })).then(function (results) {
            var stop = false;
            for (var j = 0; j < results.length; j++) {
              if (results[j].ok) {
                var elems = results[j].elems;
                for (var k = 0; k < elems.length; k++) {
                  if (elems[k] && elems[k].content) {
                    allComments.push(formatDanmakuElem(elems[k]));
                  }
                }
              } else {
                stop = true;
              }
            }
            if (stop) {
              return uniformSample(allComments, limit);
            }
            return nextBatch();
          });
        }

        return nextBatch();
      });
    });
  }

  return {
    search: search,
    getComments: getComments,
    getEpisodesByCollection: function (seasonId) { return getPgcEpisodes(Number(seasonId)); }
  };
}
function createTencentSource(net, options) {
  var limit = options && Number(options.limit) > 0 ? Math.floor(Number(options.limit)) : 8000;
  var searchUrl = "https://pbaccess.video.qq.com/trpc.videosearch.mobile_search.MultiTerminalSearch/MbSearch?vplatform=2";
  var episodesUrl = "https://pbaccess.video.qq.com/trpc.universal_backend_service.page_server_rpc.PageServer/GetPageData?video_appid=3000010&vversion_name=8.2.96&vversion_platform=2";
  var searchHeaders = { 'Content-Type':'application/json', 'Origin':'https://v.qq.com', 'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36', 'Accept':'application/json, text/plain, */*', 'Accept-Language':'zh-CN,zh;q=0.9,en;q=0.8', 'H38':'220496a1fb1498325e9be6d938', 'H42':'335a00a80ab9bbbef56793d8e7a97e87b9341dee34ebd83d61afc0cdb303214caaece3', 'Uk':'8e91af25d3af99d0f0640327e7307666', 'Cookie':'tvfe_boss_uuid=ee8f05103d59226f; pgv_pvid=3155633511; video_platform=2; ptag=v_qq_com; main_login=qq' };
  var episodeHeaders = { 'Content-Type':'application/json', 'Origin':'https://v.qq.com', 'User-Agent':'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1', 'Accept':'application/json', 'Accept-Language':'zh-CN,zh;q=0.9' };
  var danmuHeaders = { 'Content-Type':'application/json', 'User-Agent':'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36' };
  function clean(value) { return String(value || '').replace(/<\/?em>/g, '').replace(/<[^>]+>/g, '').trim(); }
  function json(value) { return typeof value === 'string' ? JSON.parse(value) : value; }
  function payload(cid, context) { return { has_cache:1, page_params:{ req_from:'web_vsite', page_id:'vsite_episode_list', page_type:'detail_operation', id_type:'1', page_size:'', cid:cid, vid:'', lid:'', page_num:'', page_context:context, detail_page_type:'1' } }; }
  function episodeName(p) {
    var title = String(p.play_title || '').trim(), subtitle = String(p.video_subtitle || '').trim();
    if (!title) { var union = String(p.union_title || p.title || '').trim(), match = union.match(/^(.*?)_0*(\d+)$/); title = match && match[1] ? match[1] + ' 第' + Number(match[2]) + '集' : union; if (/^\d+$/.test(title)) title = '第' + Number(title) + '集'; }
    title = title.replace(/第0+(\d+)([集话回期])/g, '第$1$2');
    return subtitle && title.indexOf(subtitle) < 0 ? title + ' ' + subtitle : title;
  }
  function extract(data) {
    var out = [], modules = data && data.data && data.data.module_list_datas || [];
    for (var i=0;i<modules.length;i++) { var md=modules[i].module_datas || []; for (var j=0;j<md.length;j++) { var items=md[j].item_data_lists && md[j].item_data_lists.item_datas || []; for (var k=0;k<items.length;k++) { var p=items[k].item_params; if (p && p.vid && p.is_trailer !== '1') out.push({ episodeId:p.vid, episodeTitle:episodeName(p) || p.vid }); } } }
    return out;
  }
  async function getEpisodes(cid) {
    var headers=Object.assign({}, episodeHeaders, { Referer:'https://v.qq.com/x/cover/'+cid+'.html' });
    var data=json(await net.postJson(episodesUrl,payload(cid,'cid='+cid+'&detail_page_type=1&req_from=web_vsite&req_from_second_type=&req_type=0'),headers));
    if (!data || data.ret !== 0 || !data.data) throw new Error('Tencent GetPageData API response: '+JSON.stringify(data));
    var tabs=[], modules=data.data.module_list_datas || [];
    for (var i=0;i<modules.length && !tabs.length;i++) { var md=modules[i].module_datas || []; for (var j=0;j<md.length && !tabs.length;j++) { var raw=md[j].module_params && md[j].module_params.tabs; if(raw) { try { tabs=JSON.parse(raw); } catch(e) { tabs=[]; } } } }
    var eps=[];
    if (!tabs.length) eps=extract(data);
    else for (var t=0;t<tabs.length;t++) if(tabs[t].page_context) { var page=json(await net.postJson(episodesUrl,payload(cid,tabs[t].page_context),headers)); if(page && page.ret===0) eps=eps.concat(extract(page)); }
    var seen={}; return eps.filter(function(ep){if(seen[ep.episodeId]) return false; seen[ep.episodeId]=true; return true;});
  }
  function getRows(data, keyword) {
    var rows=[], area=data.data && data.data.areaBoxList || [];
    for(var i=0;i<area.length;i++) if(area[i].boxId==='MainNeed' && Array.isArray(area[i].itemList)){rows=area[i].itemList;break;}
    if(!rows.length && data.data && data.data.normalList && data.data.normalList.itemList) rows=data.data.normalList.itemList;
    var seen={}; for(var j=0;j<rows.length;j++) if(rows[j] && rows[j].doc && rows[j].doc.id) seen[rows[j].doc.id]=true;
    var q=String(keyword).replace(/\s/g,'').toLowerCase();
    for(var b=0;b<area.length;b++) { var box=area[b], titles=box.boxTitle && box.boxTitle.boxTitles || []; var related=titles.some(function(x){var v=clean(x).replace(/\s/g,'');return v.indexOf('相关影视')>=0 || /^与.*相关$/.test(v) || (q && v.toLowerCase()===q);}); if(!related) continue;
      var items=box.itemList || []; for(var k=0;k<items.length;k++){var item=items[k], title=clean(item.videoInfo && item.videoInfo.title).replace(/\s/g,'').toLowerCase(), id=item.doc && item.doc.id; if(id && !seen[id] && title.indexOf(q)>=0){rows.push(item);seen[id]=true;}}
    }
    return rows;
  }
  async function search(keyword) {
    var headers=Object.assign({},searchHeaders,{Referer:'https://v.qq.com/x/search/?q='+encodeURIComponent(keyword)+'&stag=&smartbox_ab='});
    var req={version:'25071701',clientType:1,filterValue:'',uuid:'0379274D-05A0-4EB6-A89C-878C9A460426',query:keyword,retry:0,pagenum:0,isPrefetch:true,pagesize:30,queryFrom:0,searchDatakey:'',transInfo:'',isneedQc:true,preQid:'',adClientInfo:'',extraInfo:{multi_terminal_pc:'1',themeType:'1',sugRelatedIds:'{}',appVersion:''}};
    var data=json(await net.postJson(searchUrl,req,headers)); if(!data || data.ret!==0) throw new Error('Tencent MbSearch API response: '+JSON.stringify(data));
    var rows=getRows(data,keyword), results=[], seen={}; var allowed=['电视剧','动漫','电影','纪录片','综艺','综艺节目'];
    var rejected=['花絮','彩蛋','幕后','独家','解说','特辑','探班','拍摄','制作','导演','记录','回顾','盘点','混剪','解析','抢先'];
    var cands=[];
    for(var i=0;i<rows.length;i++) { var item=rows[i] || {}, info=item.videoInfo || {}, cid=item.doc && item.doc.id, title=clean(info.title), type=info.typeName || '';
      if(!cid || !title || !info.year || allowed.indexOf(type)<0 || type.indexOf('短剧')>=0 || info.subTitle==='全网搜' || info.playFlag===2 || (type==='电影' && rejected.some(function(w){return title.indexOf(w)>=0;}))) continue;
      var sites=(info.playSites || []).concat(info.episodeSites || []); if(sites.length && !sites.some(function(s){return s.enName==='qq';})) continue; if(seen[cid]) continue; seen[cid]=true;
      cands.push({cid:cid,title:title,info:info,type:type});
    }
    var epLists=await Promise.all(cands.map(function(c){return getEpisodes(c.cid).catch(function(){return [];});}));
    cands.forEach(function(c,ix){ var episodes=epLists[ix]; if(!episodes.length) return;
      var cover=c.info.coverDoc || {}, tags=(cover.richTags || []).map(function(x){return x && x.text || '';}).concat(cover.tags || []), mediaType=tags.some(function(x){return String(x).indexOf('3D')>=0;})?'3D'+c.type:(tags.some(function(x){return String(x).indexOf('2D')>=0;})?'2D'+c.type:c.type);
      results.push({animeId:'tx'+c.cid,animeTitle:c.title,year:Number(c.info.year)||null,imageUrl:c.info.imgUrl||'',type:mediaType,episodes:episodes.map(function(ep){return {episodeId:c.cid+'|'+ep.episodeId,episodeTitle:ep.episodeTitle};})});
    });
    return results;
  }
  async function getComments(episodeId) {
    var p=String(episodeId||'').split('|'); if(p.length!==2 || !p[0] || !p[1]) throw new Error('Invalid Tencent episodeId; expected cid|vid');
    var cid=p[0], vid=p[1];
    var base=json(await net.fetchJson('https://dm.video.qq.com/barrage/base/'+encodeURIComponent(vid),danmuHeaders));
    var index=base && base.segment_index || {}, segments=Object.keys(index).map(function(key){var x=index[key];return {url:'https://dm.video.qq.com/barrage/segment/'+encodeURIComponent(vid)+'/'+x.segment_name};});
    var comments=[];
    var segResults=new Array(segments.length);
    for(var b=0;b<segments.length;b+=8){var jobs=[];for(var k=b;k<Math.min(b+8,segments.length);k++)(function(idx){jobs.push(net.fetchJson(segments[idx].url,danmuHeaders).then(function(d){segResults[idx]=d;}).catch(function(){segResults[idx]=null;}));})(k);await Promise.all(jobs);}
    for(var i=0;i<segments.length;i++){var data=json(segResults[i]), list=data && data.barrage_list || []; for(var j=0;j<list.length;j++){var item=list[j], style={}; if(item.content_style){try{style=JSON.parse(item.content_style);}catch(e){style={};}} var color=16777215; if(style.gradient_colors && style.gradient_colors.length) color=parseInt(String(style.gradient_colors[0]).replace('#',''),16); else if(style.color && style.color!=='ffffff') color=parseInt(String(style.color).replace('#',''),16); if(!Number.isFinite(color)) color=16777215; var mode=style.position===2?5:(style.position===3?4:1), time=(Number(item.time_offset)||0)/1000; comments.push({time:time,p:time+','+mode+','+color+',[qq]',m:String(item.content||'')});}}
    comments.sort(function(a,b){return a.time-b.time;});
    if(comments.length>limit){var sampled=[]; for(var n=0;n<limit;n++) sampled.push(comments[Math.floor(n*comments.length/limit)]); comments=sampled;}
    return comments.map(function(x){return {p:x.p,m:x.m};});
  }
  return {search:search,getComments:getComments,getEpisodesByCollection:function(cid){return getEpisodes(cid).then(function(eps){return (eps||[]).map(function(ep){return {episodeId:cid+'|'+ep.episodeId,episodeTitle:ep.episodeTitle};});});}};
}
if(typeof module!=='undefined' && module.exports) module.exports=createTencentSource;
const SEARCH_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36';
const DANMU_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.88 Safari/537.36';
const CLIENT_ID = '53e6cc67237fc59a';
const APP_KEY = '24679788';

function md5(string) {
  function rotateLeft(x, c) { return (x << c) | (x >>> (32 - c)); }
  function add(x, y) { return (x + y) | 0; }
  function utf8(s) {
    let out = '';
    for (let i = 0; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c < 128) out += String.fromCharCode(c);
      else if (c < 2048) out += String.fromCharCode(192 | (c >> 6), 128 | (c & 63));
      else if (c >= 0xd800 && c <= 0xdbff) {
        const cp = 0x10000 + ((c & 1023) << 10) + (s.charCodeAt(++i) & 1023);
        out += String.fromCharCode(240 | (cp >> 18), 128 | ((cp >> 12) & 63), 128 | ((cp >> 6) & 63), 128 | (cp & 63));
      } else out += String.fromCharCode(224 | (c >> 12), 128 | ((c >> 6) & 63), 128 | (c & 63));
    }
    return out;
  }
  const input = utf8(string), words = [];
  for (let i = 0; i < input.length; i++) words[i >> 2] = (words[i >> 2] || 0) | (input.charCodeAt(i) << ((i % 4) * 8));
  const bitLength = input.length * 8;
  words[bitLength >> 5] = (words[bitLength >> 5] || 0) | (0x80 << (bitLength % 32));
  words[(((bitLength + 64) >>> 9) << 4) + 14] = bitLength;
  let a0 = 0x67452301, b0 = -0x10325477, c0 = -0x67452302, d0 = 0x10325476;
  const shifts = [7,12,17,22,5,9,14,20,4,11,16,23,6,10,15,21];
  const constants = [];
  for (let i = 0; i < 64; i++) constants[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
  for (let offset = 0; offset < words.length; offset += 16) {
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f, g, shift;
      if (i < 16) { f = (b & c) | (~b & d); g = i; shift = shifts[i % 4]; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; shift = shifts[4 + i % 4]; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; shift = shifts[8 + i % 4]; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; shift = shifts[12 + i % 4]; }
      const next = d; d = c; c = b;
      b = add(b, rotateLeft(add(add(a, f), add(constants[i], words[offset + g] || 0)), shift)); a = next;
    }
    a0 = add(a0, a); b0 = add(b0, b); c0 = add(c0, c); d0 = add(d0, d);
  }
  return [a0,b0,c0,d0].map(n => { let s = ''; for (let i=0;i<4;i++) s += ('0' + ((n >>> (i*8)) & 255).toString(16)).slice(-2); return s; }).join('');
}
function parseJson(value) {
  return typeof value === 'string' ? JSON.parse(value) : value;
}
function headersOf(value) { return value && (value.headers || (value.data && value.data.headers)) || {}; }
function query(values) { return Object.keys(values).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(String(values[k]))).join('&'); }
function base64(input) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'; let out = '', bits = 0, value = 0;
  for (let i=0;i<input.length;i++) { value = (value << 8) | input.charCodeAt(i); bits += 8; while(bits >= 6) { out += chars[(value >>> (bits-6)) & 63]; bits -= 6; } }
  if (bits) out += chars[(value << (6-bits)) & 63]; while(out.length % 4) out += '='; return out;
}
function sample(items, limit) {
  if (items.length <= limit) return items;
  if (limit <= 0) return [];
  if (limit === 1) return [items[0]];
  const out = []; for (let i=0;i<limit;i++) out.push(items[Math.floor(i*(items.length-1)/(limit-1))]); return out;
}

function createYoukuSource(net, options) {
  options = options || {};
  const limit = options.limit == null ? 8000 : Math.max(0, Number(options.limit) || 0);
  const store = (options && options.store) || null;
  async function fetchEpisodes(showId) {
    const url = page => 'https://openapi.youku.com/v2/shows/videos.json?client_id=' + CLIENT_ID + '&package=com.huawei.hwvplayer.youku&ext=show&show_id=' + encodeURIComponent(showId) + '&page=' + page + '&count=100';
    const first = parseJson(await net.fetchJson(url(1), { 'User-Agent': SEARCH_UA }));
    if (!first || !Array.isArray(first.videos)) return [];
    const videos = first.videos.slice();
    const pages = Math.ceil((Number(first.total) || videos.length) / 100);
    for (let page=2;page<=pages;page++) {
      const next = parseJson(await net.fetchJson(url(page), { 'User-Agent': SEARCH_UA }));
      if (next && Array.isArray(next.videos)) videos.push.apply(videos, next.videos);
    }
    return videos.filter(ep => ep && ep.id != null).map((ep, index) => { let name = ep.displayName || ep.title || ''; name = name.replace(/^(?:\d{2,4}-\d{2}-\d{2}|\d{2}-\d{2})\s*(?=(?:第\d+期))|^(?:\d{2,4}-\d{2}-\d{2}|\d{2}-\d{2})\s*:\s*/, '').trim(); if (/^\d+$/.test(String(ep.seq || ''))) name = name || String(ep.seq); return { id: ep.id, name: name, seq: ep.seq, _index: index }; });
  }
  async function search(keyword) {
    const url = 'https://search.youku.com/api/search?keyword=' + encodeURIComponent(keyword) + '&userAgent=' + encodeURIComponent(SEARCH_UA) + '&site=1&categories=0&ftype=0&ob=0&pg=1';
    const data = parseJson(await net.fetchJson(url, { 'User-Agent': SEARCH_UA, Accept: 'application/json', Referer: 'https://www.youku.com/' }));
    if (!data || !Array.isArray(data.pageComponentList)) return [];
    const results = [];
    for (const component of data.pageComponentList) {
      const common = component && component.commonData;
      if (!common || !common.titleDTO || (common.isYouku !== 1 && common.hasYouku !== 1)) continue;
      const title = common.titleDTO.displayName || '';
      if (['中配版','抢先看','非正片','解读','揭秘','赏析','《'].some(k => title.includes(k)) || common.showId == null) continue;
      const videos = await fetchEpisodes(String(common.showId));
      const episodes = videos.filter(ep => ep && ep.id != null).map((ep, index) => {
        let name = ep.displayName || ep.title || '';
        name = name.replace(/^(?:\d{2,4}-\d{2}-\d{2}|\d{2}-\d{2})\s*(?=(?:第\d+期))|^(?:\d{2,4}-\d{2}-\d{2}|\d{2}-\d{2})\s*:\s*/, '').trim();
        if (common.cats && /电影|movie/i.test(common.cats)) return { episodeId: String(common.showId)+'|'+ep.id, episodeTitle: name };
        if (!/^第\d+集/.test(name)) name = '第' + (/^\d+$/.test(String(ep.seq || '')) ? Number(ep.seq) : index+1) + '集 ' + name;
        return { episodeId: String(common.showId)+'|'+ep.id, episodeTitle: name };
      });
      if (!episodes.length) continue;
      let type = '电视剧'; const cats = String(common.cats || '').toLowerCase(), feature = String(common.feature || '').toLowerCase();
      if (cats.includes('动漫') || cats.includes('anime') || feature.includes('动漫')) type = '动漫';
      else if (cats.includes('电影') || cats.includes('movie') || feature.includes('电影')) type = '电影';
      else if (cats.includes('综艺') || cats.includes('variety') || feature.includes('综艺')) type = '综艺';
      const year = String(common.feature || '').match(/[12][890][0-9][0-9]/);
      results.push({ animeId: 'yk'+common.showId, animeTitle: title.replace(/<[^>]+>/g,'').replace(/【.+?】/g,'').trim().replace(/:/g,'：'), year: year ? Number(year[0]) : null, imageUrl: common.posterDTO && common.posterDTO.vThumbUrl || '', type: type, episodes: episodes });
    }
    return results;
  }
  async function getComments(episodeId) {
    const ids = String(episodeId).split('|'); if (ids.length !== 2) throw new Error('Invalid Youku episodeId');
    const vid = ids[1];
    const info = parseJson(await net.fetchJson('https://openapi.youku.com/v2/videos/show.json?client_id='+CLIENT_ID+'&video_id='+encodeURIComponent(vid)+'&package=com.huawei.hwvplayer.youku&ext=show', { 'Content-Type':'application/json', 'User-Agent':DANMU_UA }));
    if (!info || !(Number(info.duration)>0)) return [];
    async function fetchTokenInfo() {
      let cna = '';
      try { const text = await net.fetchText('https://log.mmstat.com/eg.js', { 'Content-Type':'application/json', 'User-Agent':DANMU_UA }); const match = String(text).match(/etag\s*[:=]\s*["']?([^"'\s]+)/i); if(match)cna=match[1]; } catch (_) {}
      if (!cna) {
        const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
        for (let i = 0; i < 24; i++) cna += chars.charAt(Math.floor(Math.random() * chars.length));
      }
      let cookies = '';
      if (typeof net.fetchRaw === 'function') {
        const raw = await net.fetchRaw('https://acs.youku.com/h5/mtop.com.youku.aplatform.weakget/1.0/?jsv=2.5.1&appKey=24679788', { 'Content-Type':'application/json', 'User-Agent':DANMU_UA });
        const rh = (raw && raw.headers) || {};
        for (const k in rh) { if (String(k).toLowerCase() === 'set-cookie') { cookies = rh[k]; break; } }
      } else {
        const tokenResponse = await net.fetchText('https://acs.youku.com/h5/mtop.com.youku.aplatform.weakget/1.0/?jsv=2.5.1&appKey=24679788', { 'Content-Type':'application/json', 'User-Agent':DANMU_UA });
        const h = headersOf(tokenResponse); cookies = h['set-cookie'] || h['Set-Cookie'] || '';
      }
      const cookie = (Array.isArray(cookies)?cookies.join(';'):String(cookies));
      const tk = cookie.match(/_m_h5_tk=([^;]+)/), enc = cookie.match(/_m_h5_tk_enc=([^;]+)/);
      if (!tk || !enc) throw new Error('Youku mtop token missing from response headers');
      const info2 = { cna:cna, tk:tk[1], enc:enc[1], exp:Number(String(tk[1]).split('_').pop()) || 0 };
      if (store) { try { store.set('youku_token_v1', JSON.stringify(info2)); } catch (_) {} }
      return info2;
    }
    let tkInfo = null, tokenFromCache = false;
    if (store) { try { const saved = JSON.parse(store.get('youku_token_v1') || 'null'); if (saved && saved.tk && saved.enc && saved.cna && Number(saved.exp) - Date.now() > 120000) { tkInfo = saved; tokenFromCache = true; } } catch (_) {} }
    if (!tkInfo) tkInfo = await fetchTokenInfo();
    const maxMat = Math.floor(Number(info.duration)/60);
    async function fetchSegments(tkI) {
      const responses = new Array(maxMat + 1);
      for (let b = 0; b <= maxMat; b += 8) {
        const jobs = [];
        for (let k = b; k <= Math.min(b + 7, maxMat); k++) {
          jobs.push((async (mat) => {
            const message = { ctime:Date.now(), ctype:10004, cver:'v1.0', guid:tkI.cna, mat:mat, mcount:1, pid:0, sver:'3.1.0', type:1, vid:vid };
            const encoded = base64(unescape(encodeURIComponent(JSON.stringify(message))));
            message.msg = encoded; message.sign = md5(encoded+'MkmC9SoIw6xCkSKHhJ7b5D2r51kBiREr');
            const body = JSON.stringify(message), timestamp = Date.now();
            const params = { jsv:'2.5.6', appKey:APP_KEY, t:timestamp, sign:md5([tkI.tk.slice(0,32),timestamp,APP_KEY,body].join('&')), api:'mopen.youku.danmu.list', v:'1.0', type:'originaljson', dataType:'jsonp', timeout:'20000', jsonpIncPrefix:'utility' };
            const segUrl = 'https://acs.youku.com/h5/mopen.youku.danmu.list/1.0/?'+query(params);
            const formBody = 'data=' + encodeURIComponent(body);
            const danmuHeaders = { Cookie:'_m_h5_tk='+tkI.tk+';_m_h5_tk_enc='+tkI.enc+';', Referer:'https://v.youku.com', 'Content-Type':'application/x-www-form-urlencoded', 'User-Agent':DANMU_UA };
            try { responses[mat] = parseJson(typeof net.postForm === 'function' ? await net.postForm(segUrl, formBody, danmuHeaders) : await net.postJson(segUrl, { data:body }, danmuHeaders)); }
            catch (e) { responses[mat] = null; }
          })(k));
        }
        await Promise.all(jobs);
      }
      const out = [];
      for (let mat = 0; mat <= maxMat; mat++) {
        const response = responses[mat];
        if (!response) continue;
        if (Array.isArray(response.ret) && response.ret.length && !/^SUCCESS/.test(String(response.ret[0]))) throw new Error('Youku danmaku API: ' + response.ret.join('; '));
        const result = response.data && response.data.result; if (!result) continue;
        const parsed = typeof result==='string' ? JSON.parse(result) : result;
        if (String(parsed.code)==='-1' || !parsed.data || !Array.isArray(parsed.data.result)) continue;
        for (const item of parsed.data.result) {
          let prop={}; try { prop=item.propertis ? JSON.parse(item.propertis) : {}; } catch (_) {}
          const position=Number(prop.pos), mode=position===1?5:position===2?4:1;
          const time=Number(item.playat)/1000||0, color=prop.color==null?16777215:(typeof prop.color==='string'?parseInt(prop.color,10):prop.color);
          if(typeof item.content==='string') out.push({ time:time, p:time+','+mode+','+color+',[youku]', m:item.content });
        }
      }
      return out;
    }
    let comments;
    try { comments = await fetchSegments(tkInfo); }
    catch (e) {
      if (tokenFromCache && /TOKEN|ILLEGAL_ACCESS|SESSION/i.test(String((e && e.message) || e))) {
        if (store) { try { store.set('youku_token_v1', ''); } catch (_) {} }
        comments = await fetchSegments(await fetchTokenInfo());
      } else throw e;
    }
    comments.sort((a,b)=>a.time-b.time);
    return sample(comments.map(item=>({p:item.p,m:item.m})), limit);
  }
  return { search:search, getComments:getComments, getEpisodesByCollection: function (showId) { return fetchEpisodes(String(showId)).then(function (eps) { return eps.filter(ep => ep && ep.id != null).map(function (ep, index) { let name = ep.displayName || ep.title || ''; name = name.replace(/^(?:\d{2,4}-\d{2}-\d{2}|\d{2}-\d{2})\s*(?=(?:第\d+期))|^(?:\d{2,4}-\d{2}-\d{2}|\d{2}-\d{2})\s*:\s*/, '').trim(); if (!/^第\d+集/.test(name)) name='第'+(/^[0-9]+$/.test(String(ep.seq||''))?Number(ep.seq):index+1)+'集 '+name; return { episodeId:String(showId)+'|'+ep.id, episodeTitle:name }; }); }); } };
}

if (typeof module !== 'undefined' && module.exports) module.exports = createYoukuSource;
// 爱奇艺源 · 本地移植（danmu_api v1.22.1 sources/iqiyi.js 忠实移植，Muse 自写）
// 搜索 mesh.if.iqiyi.com，分集 www.iqiyi.com/prelw，弹幕 cmts.iqiyi.com（.br 分段，纯 JS Brotli 解压）。
// 契约：createIqiyiSource(net, {limit})，net = {fetchText, fetchJson, postJson, fetchRaw, postForm, fetchBase64}。
// search -> [{animeId:"iq"+mediaId, animeTitle, year, imageUrl, type, episodes:[{episodeId: pageUrl, episodeTitle}]}]
// getComments(pageUrl) -> [{p: "time,1,color,[iqiyi]", m}]（已按 limit 均匀采样；时间由宿主归一化两位小数）
const IQIYI_SEARCH_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const IQIYI_DANMU_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36";
const IQIYI_XOR_KEY = 0x75706971676c;
const IQIYI_SECRET_KEY = "howcuteitis";

function iqMd5(string) {
  function rotateLeft(x, c) { return (x << c) | (x >>> (32 - c)); }
  function add(x, y) { return (x + y) | 0; }
  function utf8(s) {
    var out = "";
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 128) out += String.fromCharCode(c);
      else if (c < 2048) out += String.fromCharCode(192 | (c >> 6), 128 | (c & 63));
      else if (c >= 0xd800 && c <= 0xdbff) {
        var cp = 0x10000 + ((c & 1023) << 10) + (s.charCodeAt(++i) & 1023);
        out += String.fromCharCode(240 | (cp >> 18), 128 | ((cp >> 12) & 63), 128 | ((cp >> 6) & 63), 128 | (cp & 63));
      } else out += String.fromCharCode(224 | (c >> 12), 128 | ((c >> 6) & 63), 128 | (c & 63));
    }
    return out;
  }
  var input = utf8(string), words = [];
  for (var i = 0; i < input.length; i++) words[i >> 2] = (words[i >> 2] || 0) | (input.charCodeAt(i) << ((i % 4) * 8));
  var bitLength = input.length * 8;
  words[bitLength >> 5] = (words[bitLength >> 5] || 0) | (0x80 << (bitLength % 32));
  words[(((bitLength + 64) >>> 9) << 4) + 14] = bitLength;
  var a0 = 0x67452301, b0 = -0x10325477, c0 = -0x67452302, d0 = 0x10325476;
  var shifts = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  var constants = [];
  for (var i = 0; i < 64; i++) constants[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
  for (var offset = 0; offset < words.length; offset += 16) {
    var a = a0, b = b0, c = c0, d = d0;
    for (var i = 0; i < 64; i++) {
      var f, g, shift;
      if (i < 16) { f = (b & c) | (~b & d); g = i; shift = shifts[i % 4]; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; shift = shifts[4 + i % 4]; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; shift = shifts[8 + i % 4]; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; shift = shifts[12 + i % 4]; }
      var next = d; d = c; c = b;
      b = add(b, rotateLeft(add(add(a, f), add(constants[i], words[offset + g] || 0)), shift)); a = next;
    }
    a0 = add(a0, a); b0 = add(b0, b); c0 = add(c0, c); d0 = add(d0, d);
  }
  return [a0, b0, c0, d0].map(function (n) { var s = ""; for (var i = 0; i < 4; i++) s += ("0" + ((n >>> (i * 8)) & 255).toString(16)).slice(-2); return s; }).join("");
}
function iqParseJson(value) { return typeof value === "string" ? JSON.parse(value) : value; }
function iqQuery(values) { return Object.keys(values).map(function (k) { return encodeURIComponent(k) + "=" + encodeURIComponent(String(values[k])); }).join("&"); }
function iqBase64ToBytes(b64) {
  var chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";
  var str = ""; var buffer = 0, bits = 0;
  for (var i = 0; i < b64.length; i++) { var c = b64.charAt(i); if (c === "=") break; var val = chars.indexOf(c); if (val < 0) continue; buffer = (buffer << 6) | val; bits += 6; if (bits >= 8) { bits -= 8; str += String.fromCharCode((buffer >> bits) & 0xFF); } }
  var len = str.length; var bytes = new Uint8Array(len);
  for (var j = 0; j < len; j++) bytes[j] = str.charCodeAt(j);
  return bytes;
}
function iqUtf8BytesToString(bytes) {
  var str = ""; var i = 0;
  while (i < bytes.length) {
    var b1 = bytes[i++];
    if (b1 < 0x80) str += String.fromCharCode(b1);
    else if (b1 >= 0xc0 && b1 < 0xe0) { var b2 = bytes[i++]; str += String.fromCharCode(((b1 & 0x1f) << 6) | (b2 & 0x3f)); }
    else if (b1 >= 0xe0 && b1 < 0xf0) { var b2 = bytes[i++]; var b3 = bytes[i++]; str += String.fromCharCode(((b1 & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)); }
    else if (b1 >= 0xf0) {
      var b2 = bytes[i++]; var b3 = bytes[i++]; var b4 = bytes[i++];
      var codepoint = ((b1 & 0x07) << 18) | ((b2 & 0x3f) << 12) | ((b3 & 0x3f) << 6) | (b4 & 0x3f);
      var cp = codepoint - 0x10000;
      str += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
    }
  }
  return str;
}
function iqDecodeHtmlEntities(str) {
  if (!str) return str;
  var named = { "&lt;": "<", "&gt;": ">", "&amp;": "&", "&quot;": "\"", "&apos;": "'" };
  return str.replace(/&[a-zA-Z]+;/g, function (m) { return named[m] || m; })
    .replace(/&#(\d+);/g, function (m, num) { return String.fromCodePoint(parseInt(num, 10)); })
    .replace(/&#x([0-9a-fA-F]+);/g, function (m, hex) { return String.fromCodePoint(parseInt(hex, 16)); });
}
function iqSample(items, limit) {
  if (items.length <= limit) return items;
  if (limit <= 0) return [];
  if (limit === 1) return [items[0]];
  var out = [];
  for (var i = 0; i < limit; i++) out.push(items[Math.floor(i * (items.length - 1) / (limit - 1))]);
  return out;
}
function iqSleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
// 中文数字转阿拉伯（仅季号场景：十以内与十几、几十）
function iqConvertChineseNumber(s) {
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  var map = { "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10, "壹": 1, "贰": 2, "叁": 3, "肆": 4, "伍": 5, "陆": 6, "柒": 7, "捌": 8, "玖": 9, "拾": 10 };
  if (s === "十") return 10;
  var m = s.match(/^([一二三四五六七八九壹贰叁肆伍陆柒捌玖]?)十([一二三四五六七八九壹贰叁肆伍陆柒捌玖]?)$/);
  if (m) return (m[1] ? map[m[1]] : 1) * 10 + (m[2] ? map[m[2]] : 0);
  var n = 0;
  for (var i = 0; i < s.length; i++) n = n * 10 + (map[s[i]] || 0);
  return n || 0;
}
function iqGetExplicitSeasonNumber(text) {
  if (!text) return null;
  var match = text.match(/(?:第\s*([0-9一二三四五六七八九十百千万]+)\s*[季期部])|(?:S(?:eason)?\s*(\d+))|(?:Part\s*(\d+))/i);
  if (!match) return null;
  var numStr = match[1] || match[2] || match[3];
  return numStr ? iqConvertChineseNumber(numStr) : null;
}
function iqExtractEpisodeNumberFromTitle(episodeTitle) {
  if (!episodeTitle) return null;
  var m = episodeTitle.match(/第(\d+)[集话回]/);
  if (m) return parseInt(m[1], 10);
  var e = episodeTitle.match(/[Ee][Pp]?(\d+)/);
  if (e) return parseInt(e[1], 10);
  var n = episodeTitle.match(/(?:^|\s)(\d+)(?:\s|$)/);
  if (n) return parseInt(n[1], 10);
  return null;
}
function iqExtractAnimeTitle(str) { return String(str || "").split("(")[0].trim(); }

function createIqiyiSource(net, options) {
  var limit = (options && options.limit) || 8000;

  function createSign(params) {
    var keys = Object.keys(params).filter(function (k) { return k !== "sign"; }).sort();
    var parts = keys.map(function (k) { return k + "=" + (params[k] === null || params[k] === undefined ? "" : params[k]); });
    return iqMd5(parts.join("&") + "&secret_key=" + IQIYI_SECRET_KEY).toUpperCase();
  }
  function xorOperation(num) {
    var numBits = num.toString(2).split("").reverse();
    var keyBits = IQIYI_XOR_KEY.toString(2).split("").reverse();
    var resultBits = [];
    var maxLen = Math.max(numBits.length, keyBits.length);
    for (var i = 0; i < maxLen; i++) {
      var a = i < numBits.length ? numBits[i] : "0";
      var b = i < keyBits.length ? keyBits[i] : "0";
      resultBits.push(a === b ? "0" : "1");
    }
    var bin = resultBits.reverse().join("");
    return bin ? parseInt(bin, 2) : 0;
  }
  function videoIdToEntityId(videoId) {
    try {
      var x = xorOperation(parseInt(videoId, 36));
      return String(x < 900000 ? 100 * (x + 900000) : x);
    } catch (e) { return null; }
  }
  function resolveEpisodeOrder(albumOrder) {
    var order = Number(albumOrder);
    return Number.isInteger(order) && order > 0 ? order : null;
  }
  function buildEpisodeTitle(epData) {
    var title = epData.short_display_name || epData.title || "未知分集";
    var subtitle = epData.subtitle;
    if (subtitle && title.indexOf(subtitle) === -1) title = title + " " + subtitle;
    return title;
  }
  function buildEpisodeEntry(epData) {
    var m = (epData.play_url || "").match(/tvid=(\d+)/);
    var link = epData.page_url;
    if (!m || !link) return null;
    return { id: m[1], title: buildEpisodeTitle(epData), order: resolveEpisodeOrder(epData.album_order), link: link };
  }
  function selectSeasonGroup(groups, querySeason) {
    var inlineGroups = groups.filter(function (g) { return g.videos && typeof g.videos === "object"; });
    if (querySeason === null) return inlineGroups[0] || null;
    var seasonOf = function (g) { return g.tab_name ? iqGetExplicitSeasonNumber(g.tab_name) : null; };
    return inlineGroups.filter(function (g) { return seasonOf(g) === querySeason; })[0]
      || groups.filter(function (g) { return seasonOf(g) === querySeason; })[0]
      || inlineGroups[0] || null;
  }
  function collectSeasonEpisodes(videosData) {
    if (!videosData || typeof videosData !== "object") return [];
    if (videosData.feature_paged) return Object.keys(videosData.feature_paged).map(function (k) { return videosData.feature_paged[k]; }).reduce(function (a, b) { return a.concat(b); }, []);
    var segments = Array.isArray(videosData.data && videosData.data.videos)
      ? videosData.data.videos
      : Object.keys(videosData).map(function (k) { return videosData[k]; }).filter(function (v) { return v && typeof v === "object" && Array.isArray(v.data); });
    return segments.reduce(function (acc, seg) { return acc.concat(Array.isArray(seg) ? seg : seg.data); }, []);
  }
  function ensureEpisodeNumber(title, animeTitle, order) {
    var episodeNumber = resolveEpisodeOrder(order);
    if (episodeNumber === null) return title;
    var titleNumber = iqExtractEpisodeNumberFromTitle(title);
    if (titleNumber === null) {
      var animeName = iqExtractAnimeTitle(animeTitle || "");
      var prefix = animeName && title.indexOf(animeName) === 0 ? animeName : "";
      var rest = prefix ? title.slice(prefix.length).trim() : title;
      return prefix ? (prefix + " 第" + episodeNumber + "集 " + rest).trim() : ("第" + episodeNumber + "集 " + rest).trim();
    }
    if (titleNumber === episodeNumber) return title;
    return title.replace(new RegExp("第" + titleNumber + "([集话回])"), function (_m, unit) { return "第" + episodeNumber + unit; });
  }

  async function search(keyword) {
    try {
      var params = {
        key: keyword, current_page: "1", mode: "1", source: "input", suggest: "",
        pcv: "13.074.22699", version: "13.074.22699", pageNum: "1", pageSize: "25", pu: "",
        u: "f6440fc5d919dca1aea12b6aff56e1c7", scale: "200", token: "", userVip: "0",
        conduit: "", vipType: "-1", os: "", osShortName: "win10", dataType: "", appMode: "",
        ad: JSON.stringify({ lm: 3, azd: 1000000000951, azt: 733, position: "feed" }),
        adExt: JSON.stringify({ r: "2.1.5-ares6-pure" })
      };
      var url = "https://mesh.if.iqiyi.com/portal/lw/search/homePageV3?" + iqQuery(params);
      var headers = { accept: "*/*", origin: "https://www.iqiyi.com", referer: "https://www.iqiyi.com/", "user-agent": IQIYI_SEARCH_UA };
      var data = null;
      for (var attempt = 0; attempt < 2 && (!data || data.code === "-1"); attempt++) { // 偏离原项目（3 次重试）：本机搜索并行等全部源，风控 -1 重试无益，1 次重试防偶发抖动即可
        if (attempt > 0) await iqSleep(3000);
        try { data = iqParseJson(await net.fetchText(url, headers)); } catch (e) { data = null; }
      }
      if (!data) return [];
      if (data.code === "-1") { console.log("[iqiyi] 搜索接口风控 (code=-1)，重试后仍失败"); return []; }
      if (!data.data || !data.data.templates) return [];
      var results = [];
      var templates = data.data.templates;
      for (var ti = 0; ti < templates.length; ti++) {
        var template = templates[ti];
        var albumsToProcess = [];
        if (template.template === 112 && template.intentAlbumInfos) albumsToProcess = template.intentAlbumInfos;
        else if ([101, 102, 103].indexOf(template.template) !== -1 && template.albumInfo) albumsToProcess = [template.albumInfo];
        for (var ai = 0; ai < albumsToProcess.length; ai++) {
          var filtered = filterSearchItem(albumsToProcess[ai]);
          if (filtered) results.push(filtered);
        }
      }
      // 取分集（与原项目 handleAnimes 一致：每条结果都取分集；无分集的条目丢弃）
      var out = [];
      for (var ri = 0; ri < Math.min(results.length, 10); ri++) {
        var anime = results[ri];
        var eps = await getEpisodes(anime.mediaId);
        if (!eps || !eps.length) continue;
        out.push({
          animeId: "iq" + anime.mediaId,
          animeTitle: anime.title,
          year: anime.year,
          imageUrl: anime.imageUrl,
          type: anime.type,
          episodes: eps.map(function (ep, idx) {
            return { episodeId: ep.link, episodeTitle: ensureEpisodeNumber(ep.title, anime.title, ep.order) };
          })
        });
      }
      return out;
    } catch (e) {
      console.log("[iqiyi] 搜索出错: " + (e && e.message ? e.message : e));
      return [];
    }
  }

  function filterSearchItem(album) {
    if (!album.title) return null;
    if (album.btnText === "外站付费播放") return null;
    var channel = album.channel || "";
    var mediaType = "电视剧";
    if (channel.indexOf("电影") !== -1) mediaType = "电影";
    else if (channel.indexOf("动漫") !== -1) mediaType = "动漫";
    else if (channel.indexOf("综艺") !== -1) mediaType = "综艺";
    else if (channel.indexOf("纪录片") !== -1) mediaType = "纪录片";
    else if (channel.indexOf("电视剧") !== -1) mediaType = "电视剧";
    else return null;
    var is3D = false, is2D = false;
    if (Array.isArray(album.metaTags)) album.metaTags.forEach(function (tag) { if (tag.name === "3D") is3D = true; if (tag.name === "2D") is2D = true; });
    if (Array.isArray(album.baseTags)) album.baseTags.forEach(function (tag) { if (tag.value === "3D") is3D = true; if (tag.value === "2D") is2D = true; });
    if (is3D) mediaType = "3D" + mediaType;
    else if (is2D) mediaType = "2D" + mediaType;
    var year = null;
    var yearStr = (album.year && (album.year.value || album.year.name)) || album.superscript;
    if (yearStr && typeof yearStr === "string" && /^\d{4}$/.test(yearStr)) year = parseInt(yearStr, 10);
    var cleanedTitle = album.title.replace(/<[^>]+>/g, "").replace(/:/g, "：");
    if (mediaType.indexOf("电影") !== -1) {
      var qipuId = album.qipuId || album.playQipuId;
      if (!qipuId) return null;
      return { provider: "iqiyi", mediaId: "movie_" + qipuId, title: cleanedTitle, type: mediaType, year: year, imageUrl: album.img || album.imgH, episodeCount: 1, _qipuId: qipuId };
    }
    var pageUrl = album.pageUrl;
    if (!pageUrl) return null;
    var linkIdMatch = pageUrl.match(/v_(\w+?)\.html/);
    if (!linkIdMatch) return null;
    var episodeCount = null;
    if (album.videos && album.videos.length > 0) episodeCount = album.videos.length;
    else if (album.subscriptContent) {
      var countMatch = album.subscriptContent.match(/(?:更新至|全|共)\s*(\d+)\s*(?:集|话|期)/);
      if (countMatch) episodeCount = parseInt(countMatch[1], 10);
      else {
        var simpleMatch = album.subscriptContent.trim().match(/^(\d+)$/);
        if (simpleMatch) episodeCount = parseInt(simpleMatch[1], 10);
      }
    }
    return { provider: "iqiyi", mediaId: linkIdMatch[1], title: cleanedTitle, type: mediaType, year: year, imageUrl: album.img || album.imgH, episodeCount: episodeCount };
  }

  async function fetchBaseInfoData(entityId, host) {
    var params = {
      entity_id: entityId, device_id: "qd5fwuaj4hunxxdgzwkcqmefeb3ww5hx", auth_cookie: "",
      user_id: "0", vip_type: "-1", vip_status: "0", conduit_id: "",
      pcv: "13.082.22866", app_version: "13.082.22866", ext: "", app_mode: "standard",
      scale: "100", timestamp: String(Date.now()), src: "pca_tvg", os: "",
      ad_ext: '{"r":"2.2.0-ares6-pure"}'
    };
    params.sign = createSign(params);
    var url = "https://" + host + "/prelw/tvg/v2/lw/base_info?" + iqQuery(params);
    var headers = { "User-Agent": IQIYI_SEARCH_UA, Referer: "https://www.iqiyi.com/" };
    var data = null;
    for (var attempt = 0; attempt < 3 && (!data || data.status_code !== 0 || !data.data || !data.data.template); attempt++) {
      if (attempt > 0) await iqSleep(3000);
      try { data = iqParseJson(await net.fetchText(url, headers)); } catch (e) { data = null; }
    }
    if (!data || data.status_code !== 0 || !data.data || !data.data.template) return null;
    return data;
  }

  async function getMovieVideoId(qipuId) {
    try {
      var params = {
        entity_id: qipuId, device_id: "qd5fwuaj4hunxxdgzwkcqmefeb3ww5hx", auth_cookie: "",
        user_id: "0", vip_type: "-1", vip_status: "0", conduit_id: "",
        pcv: "13.103.23529", app_version: "13.103.23529", ext: "", app_mode: "standard",
        scale: "125", timestamp: String(Date.now()), src: "pca_tvg", os: "",
        ad_ext: '{"r":"2.5.0-ares6-pure"}'
      };
      params.sign = createSign(params);
      var url = "https://mesh.if.iqiyi.com/tvg/v2/lw/base_info?" + iqQuery(params);
      var data = iqParseJson(await net.fetchText(url, { accept: "*/*", origin: "https://www.iqiyi.com", referer: "https://www.iqiyi.com/", "user-agent": IQIYI_SEARCH_UA }));
      if (data.data && data.data.base_data) {
        var baseData = data.data.base_data;
        var m1 = baseData.share_url && baseData.share_url.match(/v_(\w+)\.html/);
        if (m1) return m1[1];
        var m2 = baseData.page_url && baseData.page_url.match(/v_(\w+)\.html/);
        if (m2) return m2[1];
      }
      return qipuId;
    } catch (e) { return null; }
  }

  async function getEpisodes(id, querySeason) {
    try {
      querySeason = querySeason === undefined ? null : querySeason;
      if (id.indexOf("movie_") === 0) {
        var qipuId = id.substring(6);
        var videoId = await getMovieVideoId(qipuId);
        if (!videoId) return [];
        return [{ id: videoId, title: "正片", order: 1, link: "https://www.iqiyi.com/v_" + videoId + ".html" }];
      }
      var entityId = /^\d+$/.test(id) ? id : videoIdToEntityId(id);
      if (!entityId) return [];
      var data = await fetchBaseInfoData(entityId, "www.iqiyi.com");
      if (!data) return [];
      var allEpisodes = [];
      var tabs = (data.data.template.tabs) || [];
      if (!tabs.length) return [];
      var blocks = tabs[0].blocks || [];
      var foundEpisodes = false;
      var fetchedSeasons = new Map();
      for (var bi = 0; bi < blocks.length; bi++) {
        var block = blocks[bi];
        if (block.bk_type === "video_list" && block.data && block.data.data) {
          if (!block.tag || block.tag.indexOf("episodes") === -1) continue;
          foundEpisodes = true;
          var dataGroups = block.data.data;
          if (!Array.isArray(dataGroups)) continue;
          for (var gi = 0; gi < dataGroups.length; gi++) {
            var group = dataGroups[gi];
            if (!group.videos || !Array.isArray(group.videos)) continue;
            for (var vi = 0; vi < group.videos.length; vi++) {
              var videoGroup = group.videos[vi];
              if (!videoGroup.data || !Array.isArray(videoGroup.data)) continue;
              for (var ei = 0; ei < videoGroup.data.length; ei++) {
                var epData = videoGroup.data[ei];
                if (epData.content_type !== 1) continue;
                var episode = buildEpisodeEntry(epData);
                if (episode) allEpisodes.push(episode);
              }
            }
          }
        } else if (block.bk_type === "album_episodes" && block.data && block.data.data) {
          foundEpisodes = true;
          var episodeGroups = block.data.data;
          var selectedGroup = selectSeasonGroup(episodeGroups, querySeason);
          if (!selectedGroup) continue;
          var videosData = selectedGroup.videos;
          if (typeof videosData === "string") {
            var albumIdKey = selectedGroup.entity_id ? String(selectedGroup.entity_id) : ((videosData.match(/album_id=(\d+)/) || [])[1] || videosData);
            var seasonPromise = fetchedSeasons.get(albumIdKey);
            if (!seasonPromise) {
              seasonPromise = (async function (u) {
                var resp = await net.fetchText(u, {});
                return iqParseJson(resp);
              })(videosData);
              fetchedSeasons.set(albumIdKey, seasonPromise);
            }
            try { videosData = await seasonPromise; } catch (e) { fetchedSeasons.delete(albumIdKey); continue; }
          }
          var seasonEps = collectSeasonEpisodes(videosData);
          for (var si = 0; si < seasonEps.length; si++) {
            if (seasonEps[si].content_type !== 1) continue;
            var ep2 = buildEpisodeEntry(seasonEps[si]);
            if (ep2) allEpisodes.push(ep2);
          }
        }
      }
      if (!foundEpisodes) return [];
      var seen = {};
      var uniqueEpisodes = [];
      for (var ui = 0; ui < allEpisodes.length; ui++) {
        if (!seen[allEpisodes[ui].id]) { seen[allEpisodes[ui].id] = 1; uniqueEpisodes.push(allEpisodes[ui]); }
      }
      var declaresOrder = uniqueEpisodes.length > 0 && uniqueEpisodes.every(function (ep) { return ep.order !== null; })
        && (function () { var s = {}; uniqueEpisodes.forEach(function (ep) { s[ep.order] = 1; }); return Object.keys(s).length === uniqueEpisodes.length; })();
      if (declaresOrder) uniqueEpisodes.sort(function (a, b) { return a.order - b.order; });
      else uniqueEpisodes.forEach(function (ep) { ep.order = null; });
      return uniqueEpisodes;
    } catch (e) {
      console.log("[iqiyi] 获取分集出错: " + (e && e.message ? e.message : e));
      return [];
    }
  }

  async function getEpisodeDanmuSegments(pageUrl) {
    var tvid = null, originalTvid = null;
    try {
      var idMatch = pageUrl.match(/v_(\w+)/);
      if (!idMatch) return { type: "qiyi", segmentList: [] };
      tvid = idMatch[1];
      originalTvid = tvid;
      var decodeUrl = "https://pcw-api.iq.com/api/decode/" + tvid + "?platformId=3&modeCode=intl&langCode=sg";
      var decRes = iqParseJson(await net.fetchText(decodeUrl, { "Content-Type": "application/json", "User-Agent": IQIYI_DANMU_UA }));
      tvid = String(decRes.data);
    } catch (e) {
      console.log("[iqiyi] 请求解码信息失败: " + (e && e.message ? e.message : e));
      return { type: "qiyi", segmentList: [] };
    }
    var duration = 0;
    try {
      var viRes = iqParseJson(await net.fetchText("https://pcw-api.iqiyi.com/video/video/baseinfo/" + tvid, { "Content-Type": "application/json", "User-Agent": IQIYI_DANMU_UA }));
      var videoInfo = viRes.data || {};
      duration = Number(videoInfo.durationSec) || 0;
      if (videoInfo.displayBarrage === false) return { type: "qiyi", duration: duration, segmentList: [] };
    } catch (e) { console.log("[iqiyi] 请求视频基础信息失败: " + (e && e.message ? e.message : e)); }
    if (!duration && originalTvid && originalTvid !== tvid) {
      try {
        var retryRes = iqParseJson(await net.fetchText("https://pcw-api.iqiyi.com/video/video/baseinfo/" + originalTvid, { "Content-Type": "application/json", "User-Agent": IQIYI_DANMU_UA }));
        var retryDuration = Number((retryRes.data || {}).durationSec) || 0;
        if (retryDuration > 0) { tvid = originalTvid; duration = retryDuration; }
      } catch (e) { /* 忽略，用原 tvid 继续 */ }
    }
    if (!duration) return { type: "qiyi", segmentList: [] };
    var segmentDuration = 60;
    var page = Math.ceil(duration / segmentDuration);
    var segmentList = [];
    var paddedTvid = "0000" + tvid;
    var bulletPath = paddedTvid.slice(-4, -2) + "/" + paddedTvid.slice(-2);
    for (var i = 0; i < page; i++) {
      var pageNo = i + 1;
      var sign = iqMd5(tvid + "_" + segmentDuration + "_" + pageNo + "cbzuw1259a").slice(-8);
      segmentList.push({
        type: "qiyi",
        segment_start: i * segmentDuration,
        segment_end: Math.min((i + 1) * segmentDuration, duration),
        url: "https://cmts.iqiyi.com/bullet/" + bulletPath + "/" + tvid + "_" + segmentDuration + "_" + pageNo + "_" + sign + ".br"
      });
    }
    return { type: "qiyi", duration: duration, segmentList: segmentList };
  }

  async function getEpisodeSegmentDanmu(segment) {
    var b64 = await net.fetchBase64(segment.url, { "Accept-Encoding": "br", "Content-Type": "application/octet-stream", "User-Agent": IQIYI_DANMU_UA });
    if (!b64) return [];
    var compressed = iqBase64ToBytes(b64);
    var payload = brotliDecompress(compressed);
    if (!payload || !payload.length) return [];
    if (payload[0] === 60) return parseIqiyiXmlDanmu(iqUtf8BytesToString(payload));
    return parseIqiyiProtoDanmu(payload);
  }

  function parseIqiyiXmlDanmu(xml) {
    function extract(tag) {
      var reg = new RegExp("<" + tag + ">(.*?)</" + tag + ">", "g");
      var m = xml.match(reg);
      return m ? m.map(function (x) { return x.substring(tag.length + 2, x.length - tag.length - 3); }) : [];
    }
    var danmaku = extract("content");
    var showTime = extract("showTime");
    var color = extract("color");
    var like = extract("likeCount");
    return danmaku.map(function (content, i) {
      return { content: content, showTime: showTime[i], color: color[i], like: parseInt(like[i], 10) || 0 };
    });
  }

  function readIqiyiVarint(bytes, offset) {
    var value = 0, shift = 0, pos = offset;
    while (pos < bytes.length) {
      var b = bytes[pos++];
      value += (b & 0x7f) * Math.pow(2, shift);
      if ((b & 0x80) === 0) return { value: value, offset: pos };
      shift += 7;
      if (shift > 56) throw new Error("varint 过长");
    }
    throw new Error("爱奇艺弹幕 protobuf varint 不完整");
  }
  function parseIqiyiProtoFields(bytes) {
    var fields = [];
    var offset = 0;
    while (offset < bytes.length) {
      var keyResult = readIqiyiVarint(bytes, offset);
      var key = keyResult.value;
      offset = keyResult.offset;
      var number = Math.floor(key / 8);
      var wireType = key % 8;
      if (number === 0) break;
      if (wireType === 0) {
        var valueResult = readIqiyiVarint(bytes, offset);
        fields.push({ number: number, wireType: wireType, value: String(valueResult.value) });
        offset = valueResult.offset;
      } else if (wireType === 1) {
        fields.push({ number: number, wireType: wireType });
        offset += 8;
      } else if (wireType === 2) {
        var lengthResult = readIqiyiVarint(bytes, offset);
        var length = lengthResult.value;
        offset = lengthResult.offset;
        var end = offset + length;
        if (end > bytes.length) break;
        var raw = bytes.subarray(offset, end);
        fields.push({ number: number, wireType: wireType, bytes: raw, value: iqUtf8BytesToString(raw) });
        offset = end;
      } else if (wireType === 5) {
        fields.push({ number: number, wireType: wireType });
        offset += 4;
      } else break;
    }
    return fields;
  }
  function getIqiyiProtoString(fields, number) {
    for (var i = 0; i < fields.length; i++) if (fields[i].number === number) return fields[i].value || "";
    return "";
  }
  function parseIqiyiProtoDanmu(bytes) {
    var contents = [];
    var fields = parseIqiyiProtoFields(bytes);
    for (var fi = 0; fi < fields.length; fi++) {
      var field = fields[fi];
      if (field.number !== 6 || !field.bytes) continue;
      var danmuBlock = parseIqiyiProtoFields(field.bytes);
      var blockShowTime = getIqiyiProtoString(danmuBlock, 1);
      for (var ii = 0; ii < danmuBlock.length; ii++) {
        var itemField = danmuBlock[ii];
        if (itemField.number !== 2 || !itemField.bytes) continue;
        var item = parseIqiyiProtoFields(itemField.bytes);
        var content = getIqiyiProtoString(item, 2);
        if (!content) continue;
        contents.push({
          content: content,
          showTime: getIqiyiProtoString(item, 6) || blockShowTime || "0",
          color: getIqiyiProtoString(item, 8) || "ffffff",
          like: parseInt(getIqiyiProtoString(item, 14), 10) || 0
        });
      }
    }
    return contents;
  }

  async function getComments(episodeId) {
    try {
      var segmentResult = await getEpisodeDanmuSegments(episodeId);
      if (!segmentResult || !segmentResult.segmentList || !segmentResult.segmentList.length) return [];
      var segmentList = segmentResult.segmentList;
      var contents = [];
      var fulfilled = 0;
      var batchSize = 8;
      for (var start = 0; start < segmentList.length; start += batchSize) {
        var batch = segmentList.slice(start, start + batchSize);
        var results = await Promise.all(batch.map(function (seg) {
          return getEpisodeSegmentDanmu(seg).catch(function (e) {
            console.log("[iqiyi] 分片请求失败: " + (e && e.message ? e.message : e) + "（" + seg.segment_start + "-" + seg.segment_end + "s）");
            return [];
          });
        }));
        for (var bi = 0; bi < results.length; bi++) {
          if (results[bi] && results[bi].length) { fulfilled++; contents = contents.concat(results[bi]); }
        }
      }
      console.log("[iqiyi] 分段下载完成: " + fulfilled + "/" + segmentList.length);
      var formatted = contents.map(function (item) {
        return {
          p: String(parseFloat(item.showTime) || 0) + ",1," + (parseInt(item.color, 16) || 16777215) + ",[iqiyi]",
          m: iqDecodeHtmlEntities(item.content),
          like: item.like || 0
        };
      });
      return iqSample(formatted, limit);
    } catch (e) {
      console.log("[iqiyi] 弹幕获取失败: " + (e && e.message ? e.message : e));
      return [];
    }
  }

  return { search: search, getComments: getComments, getEpisodes: getEpisodes, getEpisodesByCollection: function (id) {
    // MediaRef 的爱奇艺 nativeId 是 qipu_id（专辑 ID），base_info 模板里没有分集数据，
    // 须走 avlistinfo 按 aid 拉分集列表（每页上限 200 条，按 total 翻页）。
    if (!/^\d+$/.test(String(id))) {
      return getEpisodes(id).then(function (eps) {
        return (eps || []).filter(function (ep) { return ep && ep.link; }).map(function (ep) {
          return { episodeId: ep.link, episodeTitle: ensureEpisodeNumber(ep.title, "", ep.order) };
        });
      });
    }
    var headers = { "User-Agent": IQIYI_SEARCH_UA, Referer: "https://www.iqiyi.com/" };
    var all = [];
    function page(p) {
      var url = "https://pcw-api.iqiyi.com/albums/album/avlistinfo?aid=" + id + "&page=" + p + "&size=200";
      return net.fetchText(url, headers).then(function (text) {
        var data = iqParseJson(text);
        var list = (data && data.data && data.data.epsodelist) || [];
        all = all.concat(list);
        var total = (data && data.data && data.data.total) || all.length;
        if (list.length && all.length < total && p < 20) return page(p + 1);
        return all.filter(function (ep) { return ep && ep.playUrl && ep.contentType === 1 && ep.effective !== false; })
          .sort(function (a, b) { return (a.order || 0) - (b.order || 0); })
          .map(function (ep) {
            return { episodeId: String(ep.playUrl).replace(/^http:/, "https:"), episodeTitle: ((ep.name || "") + (ep.subtitle ? " " + ep.subtitle : "")).trim() };
          });
      }).catch(function () { return []; });
    }
    return page(1);
  } };
}
if (typeof module !== "undefined" && module.exports) { module.exports = { createIqiyiSource: createIqiyiSource }; }
// 芒果TV（imgo）源 —— danmu_api v1.22.1 sources/mango.js 的 Loon 移植（Muse 自写）
// 契约：createMangoSource(net, {limit}) -> { search, getComments, getEpisodes }
// net 需 fetchText/fetchJson/postJson/fetchBase64（本模块只用 fetchJson/fetchText）
// episodeId = 播放页 URL（https://www.mgtv.com/b/{clipId}/{videoId}.html），与原项目 getEpisodeDanmu 入参一致
// p 串标签 [imgo]（原项目芒果源名 imgo）；颜色取 v2_color 左右色均值，位置 v2_position 1->顶(5) 2->底(4)

function mgMd5(string) {
  function rotateLeft(x, c) { return (x << c) | (x >>> (32 - c)); }
  function add(x, y) { return (x + y) | 0; }
  function utf8(s) {
    var out = "";
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 128) out += String.fromCharCode(c);
      else if (c < 2048) out += String.fromCharCode(192 | (c >> 6), 128 | (c & 63));
      else if (c >= 0xd800 && c <= 0xdbff) {
        var cp = 0x10000 + ((c & 1023) << 10) + (s.charCodeAt(++i) & 1023);
        out += String.fromCharCode(240 | (cp >> 18), 128 | ((cp >> 12) & 63), 128 | ((cp >> 6) & 63), 128 | (cp & 63));
      } else out += String.fromCharCode(224 | (c >> 12), 128 | ((c >> 6) & 63), 128 | (c & 63));
    }
    return out;
  }
  var input = utf8(string), words = [];
  for (var i = 0; i < input.length; i++) words[i >> 2] = (words[i >> 2] || 0) | (input.charCodeAt(i) << ((i % 4) * 8));
  var bitLength = input.length * 8;
  words[bitLength >> 5] = (words[bitLength >> 5] || 0) | (0x80 << (bitLength % 32));
  words[(((bitLength + 64) >>> 9) << 4) + 14] = bitLength;
  var a0 = 0x67452301, b0 = -0x10325477, c0 = -0x67452302, d0 = 0x10325476;
  var shifts = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  var constants = [];
  for (var i = 0; i < 64; i++) constants[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
  for (var offset = 0; offset < words.length; offset += 16) {
    var a = a0, b = b0, c = c0, d = d0;
    for (var i = 0; i < 64; i++) {
      var f, g, shift;
      if (i < 16) { f = (b & c) | (~b & d); g = i; shift = shifts[i % 4]; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; shift = shifts[4 + i % 4]; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; shift = shifts[8 + i % 4]; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; shift = shifts[12 + i % 4]; }
      var next = d; d = c; c = b;
      b = add(b, rotateLeft(add(add(a, f), add(constants[i], words[offset + g] || 0)), shift)); a = next;
    }
    a0 = add(a0, a); b0 = add(b0, b); c0 = add(c0, c); d0 = add(d0, d);
  }
  return [a0, b0, c0, d0].map(function (n) { var s = ""; for (var i = 0; i < 4; i++) s += ("0" + ((n >>> (i * 8)) & 255).toString(16)).slice(-2); return s; }).join("");
}

function mgParseJson(text) {
  if (text == null) return null;
  if (typeof text !== "string") return text;
  try { return JSON.parse(text); } catch (e) { return null; }
}
function mgSample(arr, limit) {
  if (!limit || arr.length <= limit) return arr;
  var out = [], step = arr.length / limit;
  for (var i = 0; i < limit; i++) out.push(arr[Math.floor(i * step)]);
  return out;
}
function mgRgbToInt(color) {
  if (!color || typeof color.r !== "number" || color.r < 0 || color.r > 255 ||
      typeof color.g !== "number" || color.g < 0 || color.g > 255 ||
      typeof color.b !== "number" || color.b < 0 || color.b > 255) return -1;
  return color.r * 65536 + color.g * 256 + color.b;
}
function mgTimeToSecond(time) {
  var parts = String(time || "0").split(":").map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

var MANGO_SEARCH_UA = "Dalvik/2.1.0 (Linux; U; Android 16; 23127PN0CC Build/AP1A.240505.003)";
var MANGO_PC_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
var MANGO_DANMU_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36";
var MANGO_BLACKLIST = /^(.*?)(抢先(看|版)|加更(版)?|花絮|预告|特辑|(特别|惊喜|纳凉)?企划|彩蛋|专访|幕后(花絮)?|直播|纯享|未播|衍生|番外|合伙人手记|会员(专享|加长)|片花|精华|看点|速看|解读|reaction|超前营业|超前(vlog)?|陪看(记)?|.{3,}篇|影评)(.*?)$/i;

function createMangoSource(net, options) {
  var limit = (options && options.limit) || 8000;
  var deviceId = null;

  function transformV2Color(v2Color) {
    if (!v2Color) return -1;
    var left = mgRgbToInt(v2Color.color_left);
    var right = mgRgbToInt(v2Color.color_right);
    if (left === -1 && right === -1) return -1;
    if (left === -1) return right;
    if (right === -1) return left;
    return Math.floor((left + right) / 2);
  }

  function extractMediaType(typeStr) {
    var type = (typeStr || "").toLowerCase();
    if (type.indexOf("电影") >= 0 || type.indexOf("movie") >= 0) return "电影";
    if (type.indexOf("动漫") >= 0 || type.indexOf("动画") >= 0 || type.indexOf("anime") >= 0) return "动漫";
    if (type.indexOf("综艺") >= 0 || type.indexOf("真人秀") >= 0 || type.indexOf("variety") >= 0) return "综艺";
    if (type.indexOf("纪录片") >= 0 || type.indexOf("documentary") >= 0) return "纪录片";
    if (type.indexOf("电视剧") >= 0 || type.indexOf("剧集") >= 0 || type.indexOf("drama") >= 0 || type.indexOf("tv") >= 0) return "电视剧";
    return "电视剧";
  }

  async function getMovieEpisode(mediaId) {
    try {
      var url = "https://pcweb.api.mgtv.com/variety/showlist?allowedRC=1&collection_id=" + mediaId + "&month=&page=1&_support=10000000";
      var data = mgParseJson(await net.fetchText(url, { "User-Agent": MANGO_PC_UA, "Referer": "https://www.mgtv.com/" }));
      if (!data || !data.data || !data.data.list || !data.data.list.length) return null;
      var list = data.data.list;
      var main = null;
      for (var i = 0; i < list.length; i++) if (list[i].isIntact === "1") { main = list[i]; break; }
      if (!main) for (var j = 0; j < list.length; j++) if (list[j].isnew !== "2") { main = list[j]; break; }
      if (!main) main = list[0];
      return main;
    } catch (e) { return null; }
  }

  function processVarietyEpisodes(rawEpisodes) {
    if (!rawEpisodes || !rawEpisodes.length) return [];
    var hasQiFormat = rawEpisodes.some(function (ep) {
      return /第\d+期/.test(((ep.t2 || "") + " " + (ep.t1 || "")).trim());
    });
    var episodeInfos = [];
    var qiInfoMap = new Map();
    for (var i = 0; i < rawEpisodes.length; i++) {
      var ep = rawEpisodes[i];
      var fullTitle = ((ep.t2 || "") + " " + (ep.t1 || "")).trim();
      if (hasQiFormat) {
        var qiUpMidDownMatch = fullTitle.match(/第(\d+)期([上中下])/);
        var qiPureMatch = fullTitle.match(/第(\d+)期/);
        if (qiUpMidDownMatch) {
          var qiNum = qiUpMidDownMatch[1], upMidDown = qiUpMidDownMatch[2];
          var qiText = "第" + qiNum + "期" + upMidDown;
          var after = fullTitle.substring(fullTitle.indexOf(qiText) + qiText.length);
          var hasInvalidSuffix = /^(加更|会员版|纯享版|特别版|独家版|Plus|\+|花絮|预告|彩蛋|抢先|精选|未播|回顾|特辑|幕后)/.test(after);
          if (!hasInvalidSuffix) { qiInfoMap.set(ep, [parseInt(qiNum, 10), upMidDown]); episodeInfos.push(ep); }
        } else if (qiPureMatch) {
          var trailingPartMatch = fullTitle.match(/[（(]([上中下])[）)]\s*$/);
          qiInfoMap.set(ep, [parseInt(qiPureMatch[1], 10), trailingPartMatch ? trailingPartMatch[1] : ""]);
          episodeInfos.push(ep);
        }
      } else {
        if (fullTitle.indexOf("广告") >= 0 || fullTitle.indexOf("推广") >= 0) continue;
        episodeInfos.push(ep);
      }
    }
    if (hasQiFormat) {
      var orderMap = { "": 0, "上": 1, "中": 2, "下": 3 };
      episodeInfos.sort(function (a, b) {
        var infoA = qiInfoMap.get(a) || [0, ""];
        var infoB = qiInfoMap.get(b) || [0, ""];
        if (infoA[0] !== infoB[0]) return infoA[0] - infoB[0];
        return (orderMap[infoA[1]] || 0) - (orderMap[infoB[1]] || 0);
      });
    } else {
      episodeInfos.sort(function (a, b) {
        function getEpisodeNumber(e) {
          var t = ((e.t2 || "") + " " + (e.t1 || "")).trim();
          var m = t.match(/第(\d+)集/);
          return m ? parseInt(m[1], 10) : 999999;
        }
        var numA = getEpisodeNumber(a), numB = getEpisodeNumber(b);
        if (numA === 999999 && numB === 999999) {
          var timeA = a.ts || "0", timeB = b.ts || "0";
          return timeA < timeB ? -1 : (timeA > timeB ? 1 : 0);
        }
        return numA - numB;
      });
    }
    return episodeInfos;
  }

  async function getEpisodes(id) {
    try {
      var allEpisodes = [];
      var fetchMonth = async function (month) {
        var url = "https://pcweb.api.mgtv.com/variety/showlist?allowedRC=1&collection_id=" + id + "&month=" + month + "&page=1&_support=10000000";
        return mgParseJson(await net.fetchText(url, { "User-Agent": MANGO_PC_UA, "Referer": "https://www.mgtv.com/" }));
      };
      var collect = function (data) {
        if (!data || !data.data || !data.data.list) return;
        for (var i = 0; i < data.data.list.length; i++) if (data.data.list[i].src_clip_id === id) allEpisodes.push(data.data.list[i]);
      };
      var first = await fetchMonth("");
      collect(first);
      var tabs = (first && first.data && first.data.tab_m) || [];
      if (tabs.length > 1) {
        var rest = await Promise.all(tabs.slice(1).map(function (t) { return fetchMonth(t.m).catch(function () { return null; }); }));
        rest.forEach(collect);
      }
      var episodes = allEpisodes.filter(function (ep) {
        var fullTitle = ((ep.t2 || "") + " " + (ep.t1 || "")).trim();
        if (ep.isnew === "2") return false;
        if (MANGO_BLACKLIST.test(fullTitle)) return false;
        return true;
      });
      return processVarietyEpisodes(episodes);
    } catch (e) {
      console.log("[mango] 获取分集出错: " + (e && e.message ? e.message : e));
      return [];
    }
  }

  async function search(keyword) {
    try {
      if (!deviceId) deviceId = mgMd5("danmu-api-mango-" + Date.now());
      var timestamp = Date.now();
      var seqId = mgMd5(deviceId + "." + timestamp);
      var searchUrl = "https://mobileso.bz.mgtv.com/aphone/search/rebirth/v2?q=" + encodeURIComponent(keyword) + "&_support=10100001&device=23127PN0CC&osVersion=16&appVersion=9.3.3&did=" + deviceId + "&mac=" + deviceId + "&seqId=" + seqId + "&ticket=&userId=0&osType=android&type=10&abroad=0";
      var data = mgParseJson(await net.fetchText(searchUrl, { "User-Agent": MANGO_SEARCH_UA, "Accept": "application/json" }));
      if (!data || !data.data || !data.data.contents) return [];
      var raw = [];
      for (var ci = 0; ci < data.data.contents.length; ci++) {
        var content = data.data.contents[ci];
        if (content.type !== "mediaRebirthV2") continue;
        var items = content.data || [];
        for (var ii = 0; ii < items.length; ii++) {
          var item = items[ii];
          if (item.source && item.source !== "imgo") continue;
          if (!item.clipId) continue;
          var descText = Array.isArray(item.desc) ? (item.desc[0] || "") : (item.desc || "");
          var yearMatch = descText.match(/[12][890][0-9][0-9]/);
          var typeMatch = descText.split("/")[0].replace("类型:", "").trim();
          raw.push({
            mediaId: String(item.clipId),
            title: item.title ? item.title.replace(/<[^>]+>/g, "").replace(/:/g, "：") : "",
            type: extractMediaType(typeMatch),
            year: yearMatch ? parseInt(yearMatch[0], 10) : null,
            imageUrl: item.img || ""
          });
        }
      }
      var picked = raw.slice(0, 10);
      var settled = await Promise.all(picked.map(async function (anime) {
        try {
          var eps = [];
          if (anime.type === "电影") {
            var movieEp = await getMovieEpisode(anime.mediaId);
            if (movieEp) eps = [{ episodeId: "https://www.mgtv.com/b/" + anime.mediaId + "/" + movieEp.video_id + ".html", episodeTitle: movieEp.t3 || movieEp.t1 || "正片" }];
          } else {
            var rawEps = await getEpisodes(anime.mediaId);
            eps = rawEps.map(function (ep) {
              return { episodeId: "https://www.mgtv.com/b/" + anime.mediaId + "/" + ep.video_id + ".html", episodeTitle: ((ep.t2 || "") + " " + (ep.t1 || "")).trim() };
            });
          }
          if (!eps.length) return null;
          return { animeId: "mg" + anime.mediaId, animeTitle: anime.title, year: anime.year, imageUrl: anime.imageUrl, type: anime.type, episodes: eps };
        } catch (e) { return null; }
      }));
      return settled.filter(Boolean);
    } catch (e) {
      console.log("[mango] 搜索出错: " + (e && e.message ? e.message : e));
      return [];
    }
  }

  async function getEpisodeDanmuSegments(pageUrl) {
    var m = pageUrl.match(/^(https?:\/\/[^\/]+)(\/[^?#]*)/);
    if (!m) return { durationSec: 0, segmentList: [] };
    var path = m[2].split("/").filter(function (x) { return x.length > 0; });
    var cid = path[path.length - 2];
    var vid = path[path.length - 1].split(".")[0];
    var headers = { "Content-Type": "application/json", "User-Agent": MANGO_DANMU_UA };
    var infoData;
    try {
      infoData = mgParseJson(await net.fetchText("https://pcweb.api.mgtv.com/video/info?cid=" + cid + "&vid=" + vid, headers));
    } catch (e) { return { durationSec: 0, segmentList: [] }; }
    if (!infoData || !infoData.data || !infoData.data.info) return { durationSec: 0, segmentList: [] };
    var totalSec = mgTimeToSecond(infoData.data.info.time);
    var segmentList = [];
    var useNewApi = true;
    var ctl = null;
    try {
      ctl = mgParseJson(await net.fetchText("https://galaxy.bz.mgtv.com/getctlbarrage?version=8.1.39&abroad=0&uuid=&os=10.15.7&platform=0&mac=&vid=" + vid + "&pid=&cid=" + cid + "&ticket=", headers));
    } catch (e) { ctl = null; }
    if (!ctl || !ctl.data || !ctl.data.cdn_list || !ctl.data.cdn_version) useNewApi = false;
    if (!useNewApi) {
      for (var i = 0; i < totalSec; i += 60) {
        segmentList.push({ segment_start: i, segment_end: Math.min(i + 60, totalSec), url: "https://galaxy.bz.mgtv.com/rdbarrage?vid=" + vid + "&cid=" + cid + "&time=" + (i * 1000) });
      }
    } else {
      var totalSegments = Math.ceil(totalSec / 60);
      var cdnList = ctl.data.cdn_list.split(",")[0];
      var cdnVersion = ctl.data.cdn_version;
      for (var j = 0; j < totalSegments; j++) {
        segmentList.push({ segment_start: j * 60, segment_end: Math.min((j + 1) * 60, totalSec), url: "https://" + cdnList + "/" + cdnVersion + "/" + j + ".json" });
      }
    }
    return { durationSec: totalSec, segmentList: segmentList };
  }

  async function getComments(episodeId) {
    try {
      var segResult = await getEpisodeDanmuSegments(episodeId);
      if (!segResult.segmentList.length) return [];
      var segmentList = segResult.segmentList;
      var contents = [];
      var batchSize = 8;
      var headers = { "Content-Type": "application/json", "User-Agent": MANGO_DANMU_UA };
      for (var start = 0; start < segmentList.length; start += batchSize) {
        var batch = segmentList.slice(start, start + batchSize);
        var results = await Promise.all(batch.map(function (seg) {
          return net.fetchText(seg.url, headers).then(function (text) {
            var parsed = mgParseJson(text);
            return (parsed && parsed.data && parsed.data.items) ? parsed.data.items : [];
          }).catch(function () { return []; });
        }));
        for (var bi = 0; bi < results.length; bi++) contents = contents.concat(results[bi]);
      }
      var formatted = contents.map(function (item) {
        var color = 16777215;
        if (item && item.v2_color) {
          var c = transformV2Color(item.v2_color);
          if (c !== -1) color = c;
        }
        var ct = 1;
        if (item && item.v2_position === 1) ct = 5;
        else if (item && item.v2_position === 2) ct = 4;
        return { p: String((item.time || 0) / 1000) + "," + ct + "," + color + ",[imgo]", m: item.content || "", like: item.v2_up_count || 0 };
      });
      formatted.sort(function (a, b) { return parseFloat(a.p) - parseFloat(b.p); });
      return mgSample(formatted, limit);
    } catch (e) {
      console.log("[mango] 弹幕获取失败: " + (e && e.message ? e.message : e));
      return [];
    }
  }

  return { search: search, getComments: getComments, getEpisodes: getEpisodes, getEpisodesByCollection: function (id) {
    return getEpisodes(id).then(function (rawEps) {
      return (rawEps || []).filter(function (ep) { return ep && ep.video_id; }).map(function (ep) {
        return { episodeId: "https://www.mgtv.com/b/" + id + "/" + ep.video_id + ".html", episodeTitle: ((ep.t2 || "") + " " + (ep.t1 || "")).trim() };
      });
    });
  } };
}
if (typeof module !== "undefined" && module.exports) { module.exports = { createMangoSource: createMangoSource }; }
/*
* match-core.js — danmu_api v1.22.1 自动匹配核心逻辑的忠实移植
* 来源：danmu_api/apis/dandan-api.js + utils/common-util.js + configs/envs.js 默认值
* 移植范围（决定匹配对错的确定性核心）：
*   parseFileName / extractTitleSeasonEpisode(+cleanSeriesFileTitle)
*   normalizeTitleForMatch / matchYear / matchSeason / convertChineseNumber
*   filterEpisodesByTitle（EPISODE_TITLE_FILTER 上游默认正则，逐字提取）
*   filterSameEpisodeTitle / findEpisodeByNumber / matchAniAndEp 主循环
* 本地补回（1207-2，用户批准的限定范围；1208-1 修正）：extractOrdinalNumberFromTitle 期号识别，
*   等义于上游 ordinalOnly 模式（common-util 原函数有此支，初版移植时漏掉）；
*   仅在 findEpisodeByNumber 严格匹配未命中时补跑一轮，电视剧流程不变；
*   期号在列表中重复出现（一期拆上/下）时禁用期号对齐，退回顺位（媒体库按视频顺序编号）。
* 本地补回（1208-2，用户批准）：S00 特别篇支持，移植自上游 v1.22.2（commit c1c8f4d）：
*   特别篇标记识别（特别篇/番外/OVA/OAD/SP/Special 后缀与【】标签）、extractSeasonNumberFromAnimeTitle、
*   getExplicitSeasonNumber、resolveCandidateSeason、extractSeasonZeroBaseTitle；
*   S00 严格校验（只配特别篇候选且基础剧名一致）、非 S00 请求不命中特别篇候选、
*   hasSeasonValue/hasSeasonEpisode 区分显式 0 与无季号（原 `season && episode` 会把 0 当成无季号）。
*   未移植 1.22.2 对 matchSeason 的整体重写（嵌入标题/标题分段），正片季号路径仍为 1.22.1 逻辑；
*   hasSpecialSeasonLabel 的 matchAll 改等价 exec 循环（JavaScriptCore 兼容）。
* 未移植（服务端层，本地命中不了时放行回源由真 danmu_api 处理）：
*   缓存、AI 匹配、映射表、跨季顺延、平台偏好评分（SenPlayer 不传平台偏好，
*   本地也只有 B 站一个源，platform 恒为 null，与上游同条件下的路径一致）
* 繁转简：上游用 opencc 全字典，本地用常用字子集（标题比对场景足够）。
*/

var T2S_MAP = {"來":"来","個":"个","們":"们","備":"备","傳":"传","劇":"剧","劍":"剑","動":"动","參":"参","叢":"丛","嚴":"严","囑":"嘱","國":"国","圍":"围","圓":"圆","圖":"图","團":"团","執":"执","堅":"坚","堯":"尧","報":"报","場":"场","塊":"块","塗":"涂","塚":"冢","塵":"尘","塹":"堑","墊":"垫","墜":"坠","墮":"堕","墳":"坟","墾":"垦","壇":"坛","壓":"压","壘":"垒","壞":"坏","壟":"垄","壩":"坝","壯":"壮","壺":"壶","壽":"寿","夠":"够","夢":"梦","夾":"夹","奐":"奂","奧":"奥","奪":"夺","奮":"奋","妝":"妆","姦":"奸","姪":"侄","娛":"娱","婦":"妇","媽":"妈","嫻":"娴","嬰":"婴","嬸":"婶","孫":"孙","學":"学","孿":"孪","實":"实","寧":"宁","寵":"宠","寶":"宝","將":"将","專":"专","尋":"寻","對":"对","導":"导","尷":"尴","屆":"届","屍":"尸","屢":"屡","層":"层","屨":"屦","屬":"属","岡":"冈","峽":"峡","崍":"崃","崑":"昆","崙":"仑","崢":"峥","嶄":"崭","嶇":"岖","嶺":"岭","嶼":"屿","嶽":"岳","巋":"岿","巒":"峦","巔":"巅","巖":"岩","帀":"匝","帥":"帅","師":"师","帳":"帐","帶":"带","幀":"帧","幃":"帏","幗":"帼","幘":"帻","幙":"幕","幟":"帜","幣":"币","幫":"帮","幬":"帱","幹":"干","幾":"几","庒":"庄","庫":"库","廁":"厕","廂":"厢","廄":"厩","廈":"厦","廐":"厩","廕":"荫","廚":"厨","廝":"厮","廟":"庙","廠":"厂","廡":"庑","廩":"廪","廬":"庐","廳":"厅","廸":"迪","廻":"回","弒":"弑","弔":"吊","強":"强","彆":"别","彌":"弥","彎":"弯","彙":"汇","彚":"汇","彥":"彦","後":"后","徑":"径","從":"从","徠":"徕","復":"复","徵":"征","徹":"彻","恆":"恒","恥":"耻","悅":"悦","悵":"怅","悶":"闷","悽":"凄","惱":"恼","惲":"恽","惻":"恻","愜":"惬","愴":"怆","愷":"恺","愾":"忾","慄":"栗","慍":"愠","慘":"惨","慚":"惭","慟":"恸","慪":"怄","慫":"怂","慳":"悭","慼":"戚","慽":"戚","慾":"欲","憂":"忧","憊":"惫","憐":"怜","憑":"凭","憚":"惮","憤":"愤","憫":"悯","憮":"抚","懇":"恳","懌":"怿","懍":"懔","懟":"怼","懲":"惩","懶":"懒","懷":"怀","懸":"悬","懺":"忏","懼":"惧","懾":"慑","戀":"恋","戰":"战","戶":"户","拋":"抛","拏":"拿","挾":"挟","捫":"扪","掃":"扫","掙":"挣","時":"时","會":"会","東":"东","樂":"乐","歡":"欢","歲":"岁","歷":"历","殺":"杀","沒":"没","為":"为","爾":"尔","牆":"墙","獨":"独","獵":"猎","獸":"兽","現":"现","瑪":"玛","環":"环","產":"产","畫":"画","當":"当","瘋":"疯","療":"疗","發":"发","監":"监","盤":"盘","眾":"众","禍":"祸","種":"种","稱":"称","競":"竞","筆":"笔","簡":"简","紀":"纪","約":"约","紅":"红","納":"纳","純":"纯","級":"级","紛":"纷","紹":"绍","終":"终","組":"组","結":"结","絕":"绝","絡":"络","給":"给","統":"统","絲":"丝","經":"经","綠":"绿","維":"维","綱":"纲","網":"网","綿":"绵","緣":"缘","編":"编","緩":"缓","緯":"纬","練":"练","縫":"缝","縮":"缩","縱":"纵","總":"总","績":"绩","織":"织","繩":"绳","繪":"绘","繼":"继","繽":"缤","續":"续","纏":"缠","纖":"纤","聖":"圣","聲":"声","與":"与","萬":"万","處":"处","術":"术","視":"视","話":"话","語":"语","變":"变","讓":"让","讚":"赞","負":"负","財":"财","貢":"贡","貧":"贫","貨":"货","販":"贩","貪":"贪","貫":"贯","責":"责","貴":"贵","買":"买","貸":"贷","費":"费","貼":"贴","貿":"贸","賀":"贺","資":"资","賊":"贼","賤":"贱","賦":"赋","賬":"账","賭":"赌","賺":"赚","購":"购","賽":"赛","贈":"赠","贏":"赢","贓":"赃","贖":"赎","贛":"赣","趕":"赶","趙":"赵","趨":"趋","跡":"迹","踐":"践","蹤":"踪","躍":"跃","軟":"软","較":"较","輕":"轻","輛":"辆","輝":"辉","輸":"输","輻":"辐","輾":"辗","輿":"舆","轄":"辖","轅":"辕","轉":"转","轍":"辙","轟":"轰","這":"这","連":"连","進":"进","運":"运","過":"过","遠":"远","還":"还","邊":"边","錄":"录","長":"长","門":"门","開":"开","間":"间","關":"关","際":"际","離":"离","雲":"云","電":"电","靈":"灵","須":"须","頗":"颇","領":"领","頭":"头","頸":"颈","頻":"频","顫":"颤","顴":"颧","風":"风","颯":"飒","颶":"飓","飄":"飘","飆":"飙","飛":"飞","飢":"饥","飯":"饭","飲":"饮","飼":"饲","飽":"饱","飾":"饰","餉":"饷","餌":"饵","餒":"馁","餘":"余","餛":"馄","餡":"馅","館":"馆","餿":"馊","饅":"馒","饉":"馑","饋":"馈","饌":"馔","饒":"饶","饞":"馋","饢":"馕","馬":"马","魚":"鱼","鳥":"鸟","鳳":"凤","麼":"么","點":"点","齊":"齐","龍":"龙"};

function simplizedStr(value) {
  if (!value) return value;
  var out = "";
  var s = String(value);
  for (var i = 0; i < s.length; i++) {
    var ch = s.charAt(i);
    out += T2S_MAP[ch] || ch;
  }
  return out;
}

function stripNonTitleChars(str) {
  if (!str) return "";
  return String(str).replace(/[^一-龥㐀-䶿\u{20000}-\u{2EE5F}\u{30000}-\u{323AF}ぁ-ヿ･-ﾟ가-퟿a-zA-Z0-9０-９Ａ-Ｚａ-ｚⅠ-ⅿЀ-ӿÀ-ɏͰ-Ͽ]/gu, "");
}

function normalizeTitleForMatch(str) {
  if (!str) return "";
  return stripNonTitleChars(simplizedStr(String(str)));
}

function convertChineseNumber(chineseNumber) {
  if (/^\d+$/.test(chineseNumber)) return Number(chineseNumber);
  var digits = { "零":0,"一":1,"二":2,"三":3,"四":4,"五":5,"六":6,"七":7,"八":8,"九":9,"壹":1,"貳":2,"參":3,"肆":4,"伍":5,"陸":6,"柒":7,"捌":8,"玖":9 };
  var units = { "十":10,"百":100,"千":1000,"拾":10,"佰":100,"仟":1000 };
  var result = 0, current = 0, lastUnit = 1;
  for (var i = 0; i < chineseNumber.length; i++) {
    var ch = chineseNumber.charAt(i);
    if (digits[ch] !== undefined) {
      current = digits[ch];
    } else if (units[ch] !== undefined) {
      var unit = units[ch];
      if (current === 0) current = 1;
      if (unit >= lastUnit) result = current * unit;
      else result += current * unit;
      lastUnit = unit;
      current = 0;
    }
  }
  if (current > 0) result += current;
  return result;
}

function extractYearFromTitle(animeTitle) {
  var m = String(animeTitle || "").match(/\((\d{4})\)/);
  return m ? parseInt(m[1], 10) : null;
}

function matchYear(anime, queryYear) {
  if (!queryYear) return true;
  var animeYear = extractYearFromTitle(anime.animeTitle);
  if (!animeYear) return true;
  return animeYear === queryYear;
}

// ===== S00 特别篇支持（上游 v1.22.2 / commit c1c8f4d，common-util.js 移植，风格适配）=====
var SOURCE_SUFFIX_PATTERN = /(?<![A-Za-z])from\s+(?:360|vod|tmdb|douban|tencent|youku|iqiyi|imgo|bilibili1?|migu|renren|hanjutv|sohu|leshi|xigua|maiduidui|aiyifan|hongguo|dandan|bahamut|animeko|lanerc|5dm|custom|local)\s*$/i;
var SPECIAL_SEASON_SUFFIX_PATTERN = /(?:特别篇|特別篇|番外篇?|(?<![A-Za-z])(?:OVA|OAD|SP|Specials?))\s*(?:\d{1,2}|[一二三四五六七八九十]{1,3}|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫ])?$/i;
var SPECIAL_SEASON_LABEL_PATTERN = /^(?:(?:OVA|OAD|SP|Specials?)(?:动画|篇)?|特别篇|特別篇|番外篇?)\s*(?:\d{1,2}|[一二三四五六七八九十]{1,3}|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫ])?$/i;

function hasSpecialSeasonLabel(text) {
  // 上游用 String.matchAll；此处改等价 exec 循环（JavaScriptCore 兼容），语义不变
  var re = /【([^】]+)】/g, m;
  var s = String(text || "");
  while ((m = re.exec(s)) !== null) {
    if (SPECIAL_SEASON_LABEL_PATTERN.test(m[1].trim())) return true;
  }
  return false;
}

function stripSeasonMarkerDecorations(text) {
  var value = String(text || "").trim();
  var changed = true;
  while (changed) {
    changed = false;
    var next = value
      .replace(/【[^】]*】\s*from\s+\S+\s*$/i, "")
      .replace(SOURCE_SUFFIX_PATTERN, "")
      .replace(/\s*【[^】]*】\s*$/g, "")
      .replace(/\s*[（(]\s*(?:(?:19|20)\d{2}|N\/A)\s*[)）]\s*$/i, "");
    if (next !== value) {
      value = next.trim();
      changed = true;
    }
  }
  return value;
}

function extractSeasonNumberFromAnimeTitle(animeTitle) {
  if (!animeTitle) return { season: null, baseTitle: null, fullTitle: null };
  // 先在原始标题上做拆分切除年份后缀，再去除非法字符
  var match = animeTitle.match(/^(.*?)\(\d{4}\)/);
  var rawTitleWithoutYear = match ? match[1].trim() : animeTitle.split("(")[0].trim();
  var titleWithoutYear = stripNonTitleChars(rawTitleWithoutYear);

  // 1) 明确季数标识：第X季/期/部
  var explicitSeasonMatch = titleWithoutYear.match(/第\s*([0-9一二三四五六七八九十壹贰叁肆伍陆柒捌玖拾]+)\s*[季期部]/);
  if (explicitSeasonMatch) {
    return {
      season: convertChineseNumber(explicitSeasonMatch[1]),
      baseTitle: titleWithoutYear.replace(explicitSeasonMatch[0], "").trim(),
      fullTitle: titleWithoutYear
    };
  }

  // 2) S2/Season 2
  var seasonMatch = titleWithoutYear.match(/(?:S(?:eason)?|Season)\s*(\d+)/i);
  if (seasonMatch) {
    return {
      season: parseInt(seasonMatch[1], 10),
      baseTitle: titleWithoutYear.replace(seasonMatch[0], "").trim(),
      fullTitle: titleWithoutYear
    };
  }

  // 3) Part 2
  var partMatch = titleWithoutYear.match(/Part\s*(\d+)/i);
  if (partMatch) {
    return {
      season: parseInt(partMatch[1], 10),
      baseTitle: titleWithoutYear.replace(partMatch[0], "").trim(),
      fullTitle: titleWithoutYear
    };
  }

  // 4) 特别篇/番外/OVA/OAD/SP/Special：统一映射为 Emby 的第 0 季。
  var seasonMarkerText = stripSeasonMarkerDecorations(rawTitleWithoutYear);
  var specialMatch = seasonMarkerText.match(SPECIAL_SEASON_SUFFIX_PATTERN);
  if (specialMatch || hasSpecialSeasonLabel(animeTitle)) {
    return {
      season: 0,
      baseTitle: stripNonTitleChars(seasonMarkerText.replace(SPECIAL_SEASON_SUFFIX_PATTERN, "").trim()),
      fullTitle: titleWithoutYear
    };
  }

  // 5) 尾部阿拉伯数字（如"某某 2" 或 "某某2"，但不超过2位）
  var trailingNumber = titleWithoutYear.match(/(?:^|\s|[^\d])(\d{1,2})$/);
  if (trailingNumber) {
    var trailingSeason = parseInt(trailingNumber[1], 10);
    // 尾部"00"等不合法的季号不视为季数标识（如"机动战士高达00"）
    if (trailingSeason === 0) {
      return { season: null, baseTitle: titleWithoutYear, fullTitle: titleWithoutYear };
    }
    return {
      season: trailingSeason,
      baseTitle: titleWithoutYear.slice(0, titleWithoutYear.lastIndexOf(trailingNumber[1])).trim(),
      fullTitle: titleWithoutYear
    };
  }

  // 6) 尾部中文数字（如"某某二"）
  var trailingChinese = titleWithoutYear.match(/([一二三四五六七八九十壹贰叁肆伍陆柒捌玖拾]+)$/);
  if (trailingChinese) {
    return {
      season: convertChineseNumber(trailingChinese[1]),
      baseTitle: titleWithoutYear.replace(trailingChinese[0], "").trim(),
      fullTitle: titleWithoutYear
    };
  }

  // 7) 罗马数字季号（如"某某Ⅲ"、"某某 Ⅳ"），仅识别 Unicode 罗马数字字符（Ⅰ-Ⅻ）
  var romanMatch = titleWithoutYear.match(/[Ⅰ-Ⅻ]/);
  if (romanMatch) {
    return {
      season: romanMatch[0].codePointAt(0) - 0x2160 + 1,
      baseTitle: titleWithoutYear.replace(romanMatch[0], "").trim(),
      fullTitle: titleWithoutYear
    };
  }

  return { season: null, baseTitle: titleWithoutYear, fullTitle: titleWithoutYear };
}

function getExplicitSeasonNumber(text) {
  if (!text) return null;
  var match = text.match(/(?:第\s*([0-9一二三四五六七八九十百千万]+)\s*[季期部])|(?:S(?:eason)?\s*(\d+))|(?:Part\s*(\d+))/i);
  if (match) {
    var numStr = match[1] || match[2] || match[3];
    if (numStr) {
      return convertChineseNumber(numStr);
    }
  }

  // Emby/Jellyfin 将特别篇保存为 Season 00；源站标题未必写 S00，
  // 因此把常见特别篇后缀统一归入第 0 季。
  if (hasSpecialSeasonLabel(text) || SPECIAL_SEASON_SUFFIX_PATTERN.test(stripSeasonMarkerDecorations(text))) {
    return 0;
  }
  return null;
}

function extractSeasonZeroBaseTitle(text) {
  var baseTitle = extractSeasonNumberFromAnimeTitle(text).baseTitle || text;
  return normalizeTitleForMatch(
    stripSeasonMarkerDecorations(baseTitle).replace(SPECIAL_SEASON_SUFFIX_PATTERN, "").trim()
  );
}

function hasSeasonValue(season) {
  return season !== null && season !== undefined;
}

function hasSeasonEpisode(season, episode) {
  return hasSeasonValue(season) && Number.isFinite(Number(episode)) && Number(episode) > 0;
}

function resolveCandidateSeason(anime) {
  var titles = [anime.animeTitle];
  if (anime.aliases && Array.isArray(anime.aliases)) titles = titles.concat(anime.aliases);
  for (var i = 0; i < titles.length; i++) {
    var candTitle = titles[i];
    if (!candTitle) continue;
    var s = extractSeasonNumberFromAnimeTitle(candTitle).season;
    if (s !== null) return s;
  }
  return 1;
}

function matchSeason(anime, queryTitle, season, relaxedSubtitle) {
  // S00 特别篇（上游 v1.22.2 语义）：只接受明确标记为特别篇的候选，且基础剧名须一致
  if (hasSeasonValue(season) && Number(season) === 0) {
    var s00Info = extractSeasonNumberFromAnimeTitle(anime.animeTitle);
    if (s00Info.season !== 0) return false;
    return extractSeasonZeroBaseTitle(s00Info.baseTitle) === extractSeasonZeroBaseTitle(queryTitle);
  }
  // 非 S00 请求永不命中特别篇候选（防「某剧 SP2」被下面的数字逻辑误认成第 2 季）
  if (hasSeasonValue(season) && getExplicitSeasonNumber(anime.animeTitle) === 0) return false;
  var m = anime.animeTitle.match(/^(.*?)\(\d{4}\)/);
  var originalTitle = m ? m[1].trim() : anime.animeTitle.split("(")[0].trim();
  var normalizedAnimeTitle = normalizeTitleForMatch(originalTitle);
  var normalizedQueryTitle = normalizeTitleForMatch(queryTitle);
  if (normalizedAnimeTitle.includes(normalizedQueryTitle)) {
    if (normalizedAnimeTitle.startsWith(normalizedQueryTitle)) {
      var afterTitle = normalizedAnimeTitle.substring(normalizedQueryTitle.length).trim();
      if (afterTitle === "" && season === 1) return true;
      var seasonIndex = afterTitle.match(/\d+/);
      if (seasonIndex && seasonIndex[0] === season.toString()) return true;
      var chineseNumber = afterTitle.match(/[一二三四五六七八九十壹贰叁肆伍陆柒捌玖拾]+/);
      if (chineseNumber && convertChineseNumber(chineseNumber[0]) === season) return true;
      // 副标题式季名（声生不息·天涯共此时 / 港乐季）：标题里读不出季号，
      // 严格轮不接受；放宽轮（无任何严格命中时）接受，年份已在 matchYear 校验
      if (relaxedSubtitle && afterTitle !== "" && !seasonIndex && !chineseNumber) return true;
    }
    return false;
  }
  return false;
}

var EPISODE_TITLE_FILTER = null;
try {
  EPISODE_TITLE_FILTER = new RegExp("^(.*?)(?:" + "(\u7279\u522b|\u60ca\u559c|\u7eb3\u51c9)?\u4f01\u5212(?!(\u4e66|\u6848|\u90e8))|\u5408\u4f19\u4eba\u624b\u8bb0|\u8d85\u524d(\u8425\u4e1a|vlog)?|\u901f\u89c8|vlog|(?<!(Chain|Chemical|Nuclear|\u8fde\u9501|\u5316\u5b66|\u6838|\u751f\u5316|\u751f\u7406|\u5e94\u6fc0))reaction|(?<!(\u5355))\u7eaf\u4eab|\u52a0\u66f4(\u7248|\u7bc7)?|\u62a2\u5148(\u770b|\u7248|\u96c6|\u7bc7)?|(?<!(\u88ab|\u4e89|\u8c01))\u62a2[\u5148\u9c9c](?!(\u4e00\u6b65|\u624b|\u653b|\u4e86|\u544a|\u8a00|\u673a|\u8bdd))|\u62a2\u9c9c|\u9884\u544a(?!(\u51fd|\u4fe1|\u4e66|\u72af))|(?<!(\u6b7b\u4ea1|\u6050\u6016|\u7075\u5f02|\u602a\u8c08))\u82b1\u7d6e(\u72ec\u5bb6)?|(?<!(\u4e00|\u76f4))\u76f4\u62cd|(\u5236\u4f5c|\u62cd\u6444|\u5e55\u540e|\u82b1\u7d6e|\u672a\u64ad|\u72ec\u5bb6|\u6f14\u5458|\u5bfc\u6f14|\u4e3b\u521b|\u6740\u9752|\u63a2\u73ed|\u6536\u5b98|\u5f00\u64ad|\u5148\u5bfc|\u5f69\u86cb|NG|\u56de\u987e|\u9ad8\u5149|\u4e2a\u4eba|\u4e3b\u521b)\u7279\u8f91|(?<!(\u884c\u52a8|\u8ba1\u5212|\u6e38\u620f|\u4efb\u52a1|\u5371\u673a|\u795e\u79d8|\u9ec4\u91d1))\u5f69\u86cb|(?<!(\u5acc\u7591\u4eba|\u8bc1\u4eba|\u5bb6\u5c5e|\u5f8b\u5e08|\u8b66\u65b9|\u51f6\u624b|\u6b7b\u8005))\u4e13\u8bbf|(?<!(\u8bc1\u4eba))\u91c7\u8bbf(?!(\u5438\u8840\u9b3c|\u9b3c))|(\u6b63\u5f0f|\u89d2\u8272|\u5148\u5bfc|\u6982\u5ff5|\u9996\u66dd|\u5b9a\u6863|\u5267\u60c5|\u52a8\u753b|\u5ba3\u4f20|\u4e3b\u9898\u66f2|\u5370\u8c61)[\\s\\.]*[Pp\uff30\uff50][Vv\uff36\uff56]|(?<!(\u9e26|\u96ea|\u7eb8|\u76f8|\u7167|\u56fe|\u540d|\u5927))\u7247\u82b1|(?<!(\u9000\u5c45|\u56de\u5f52|\u8d70\u5411|\u8f6c\u6218|\u9690\u8eab|\u85cf\u8eab|\u7684))\u5e55\u540e(?!(\u4e3b\u8c0b|\u4e3b\u4f7f|\u9ed1\u624b|\u771f\u51f6|\u73a9\u5bb6|\u8001\u677f|\u91d1\u4e3b|\u82f1\u96c4|\u529f\u81e3|\u63a8\u624b|\u5927\u4f6c|\u64cd\u7eb5|\u4ea4\u6613|\u7b56\u5212|\u535a\u5f08|BOSS|\u771f\u76f8))(\u6545\u4e8b|\u82b1\u7d6e|\u72ec\u5bb6)?|\u884d\u751f(?!(\u54c1|\u7269|\u517d))|\u756a\u5916(?!(\u5730|\u4eba))|\u76f4\u64ad(\u966a\u770b|\u56de\u987e)|\u672a\u64ad(\u7247\u6bb5)?|\u4f1a\u5458(\u4e13\u4eab|\u52a0\u957f|\u5c0a\u4eab|\u4e13\u5c5e|\u7248)?|(?<!(\u63d0\u53d6|\u5438\u6536|\u751f\u547d|\u9b54\u6cd5|\u4fee\u62a4|\u7f8e\u767d))\u7cbe\u534e|\u770b\u70b9|\u901f\u770b|\u89e3\u8bfb(?!.*(\u5bc6\u6587|\u5bc6\u7801|\u5bc6\u7535|\u7535\u62a5|\u6863\u6848|\u4e66\u4fe1|\u9057\u4e66|\u7891\u6587|\u4ee3\u7801|\u4fe1\u53f7|\u6697\u53f7|\u8baf\u606f|\u8c1c\u9898|\u4eba\u5fc3|\u5507\u8bed|\u771f\u76f8|\u8c1c\u56e2|\u68a6\u5883))|(?<!(\u6848\u60c5|\u4eba\u751f|\u6b7b\u524d|\u5386\u53f2|\u4e16\u7eaa))\u56de\u987e|\u5f71\u8bc4|\u89e3\u8bf4|(?<!(\u66f4|\u4f1a|\u80fd|\u6765|\u7684|\u6bd4|\u9002\u5408|\u64c5\u957f|\u6bd4\u8d77))\u5410\u69fd(?!.*(\u827a\u4eba|\u5f79|\u5927\u4f1a|\u62c5\u5f53))|(?<!(\u5e74\u7ec8|\u5b63\u5ea6|\u5e93\u5b58|\u8d44\u4ea7|\u7269\u8d44|\u8d22\u52a1|\u6536\u83b7|\u6218\u5229))\u76d8\u70b9|\u62cd\u6444\u82b1\u7d6e|\u5236\u4f5c\u82b1\u7d6e|\u5e55\u540e\u82b1\u7d6e|\u672a\u64ad\u82b1\u7d6e|\u72ec\u5bb6\u82b1\u7d6e|\u82b1\u7d6e\u7279\u8f91|\u5148\u5bfc\u9884\u544a|\u7ec8\u6781\u9884\u544a|\u6b63\u5f0f\u9884\u544a|\u5b98\u65b9\u9884\u544a|\u5f69\u86cb\u7247\u6bb5|\u5220\u51cf\u7247\u6bb5|\u672a\u64ad\u7247\u6bb5|\u756a\u5916\u5f69\u86cb|\u7cbe\u5f69\u7247\u6bb5|\u7cbe\u5f69\u770b\u70b9|\u7cbe\u5f69\u96c6\u9526|\u770b\u70b9\u89e3\u6790|\u770b\u70b9\u9884\u544a|NG\u955c\u5934|NG\u82b1\u7d6e|\u756a\u5916\u7bc7|\u756a\u5916\u7279\u8f91|\u5236\u4f5c\u7279\u8f91|\u62cd\u6444\u7279\u8f91|\u5e55\u540e\u7279\u8f91|\u5bfc\u6f14\u7279\u8f91|\u6f14\u5458\u7279\u8f91|\u7247\u5c3e\u66f2|(?<!(\u751f\u547d|\u751f\u6d3b|\u60c5\u611f|\u7231\u60c5|\u4e00\u6bb5|\u5c0f|\u610f\u5916))\u63d2\u66f2|\u9ad8\u5149\u56de\u987e|\u80cc\u666f\u97f3\u4e50|OST|\u97f3\u4e50MV|\u6b4c\u66f2MV|\u524d\u5b63\u56de\u987e|\u5267\u60c5\u56de\u987e|\u5f80\u671f\u56de\u987e|\u5185\u5bb9\u603b\u7ed3|\u5267\u60c5\u76d8\u70b9|\u7cbe\u9009\u5408\u96c6|\u526a\u8f91\u5408\u96c6|\u6df7\u526a\u89c6\u9891|\u72ec\u5bb6\u4e13\u8bbf|\u6f14\u5458\u8bbf\u8c08|\u5bfc\u6f14\u8bbf\u8c08|\u4e3b\u521b\u8bbf\u8c08|\u5a92\u4f53\u91c7\u8bbf|\u53d1\u5e03\u4f1a\u91c7\u8bbf|\u966a\u770b(\u8bb0)?|\u8bd5\u770b\u7248|\u77ed\u5267|\u7cbe\u7f16|(?<!(Love|Disney|One|C|Note|S\\d+|\\+|&|\\s))Plus|\u72ec\u5bb6\u7248|(?<!(\u5bfc\u6f14|\u52a0\u957f|\u5468\u5e74))\u7279\u522b\u7248(?!(\u56fe|\u753b))|\u77ed\u7247|(?<!(\u65b0\u95fb|\u7d27\u6025|\u4e34\u65f6|\u53ec\u5f00|\u7834\u574f|\u5927\u95f9|\u6f84\u6e05|\u9053\u6b49|\u65b0\u54c1|\u4ea7\u54c1|\u4e8b\u6545))\u53d1\u5e03\u4f1a|\u89e3\u5fe7\u5c40|\u8d70\u5fc3\u5c40|\u706b\u9505\u5c40|\u5dc5\u5cf0\u65f6\u523b|\u575e\u91cc\u90fd\u77e5\u9053|\u798f\u6301\u76ee\u6807\u575e\u6c11|\u798f\u5229(?!(\u9662|\u4f1a|\u4e3b\u4e49|\u8bfe))\u7bc7|(\u798f\u5229|\u52a0\u66f4|\u756a\u5916|\u5f69\u86cb|\u884d\u751f|\u7279\u522b|\u6536\u5b98|\u6e38\u620f|\u6574\u86ca|\u65e5\u5e38)\u7bc7|\u72ec\u5bb6(?!(\u8bb0\u5fc6|\u8bd5\u7231|\u62a5\u9053|\u79d8\u65b9|\u5360\u6709|\u5ba0\u7231|\u6069\u5ba0))|.{2,}(?<!(\u5e02|\u5206|\u8b66|\u603b|\u7701|\u536b|\u836f|\u653f|\u76d1|\u7ed3|\u5927|\u5f00|\u7834|\u5e03|\u50f5|\u56f0|\u9a97|\u8d4c|\u80dc|\u8d25|\u5b9a|\u4e71|\u5371|\u8ff7|\u8c1c|\u5165|\u6405|\u8bbe|\u4e2d|\u6b8b|\u5e73|\u548c|\u7ec8|\u53d8|\u5bf9|\u5b89|\u505a|\u4e66|\u753b|\u5bdf|\u52a1|\u6848|\u901a|\u4fe1|\u80b2|\u5546|\u8c61|\u6e90|\u4e1a|\u51b0|\u90ae))\u5c40(?!(\u957f|\u5ea7|\u52bf|\u9762|\u90e8|\u5185|\u5916|\u4e2d|\u9650|\u4fc3|\u6c14))|(?<!(\u91cd\u75c7|\u9694\u79bb|\u5b9e\u9a8c|\u5fc3\u7406|\u5ba1\u8baf|\u5355\u5411|\u672f\u540e))\u89c2\u5bdf\u5ba4|\u4e0a\u73ed\u90a3\u70b9\u4e8b\u513f|\u5468top|\u8d5b\u6bb5|VLOG|(?<!(\u5927\u6848|\u8981\u6848|\u5211\u4fa6|\u4fa6\u67e5|\u7834\u6848|\u6863\u6848|\u98ce\u4e91|\u5386\u53f2|\u6218\u4e89|\u63a2\u6848|\u81ea\u7136|\u4eba\u6587|\u79d1\u5b66|\u533b\u5b66|\u5730\u7406|\u5b87\u5b99|\u8d5b\u4e8b|\u4e16\u754c\u676f|\u5965\u8fd0))\u5168\u7eaa\u5f55|\u5f00\u64ad|\u5148\u5bfc|\u603b\u5ba3|\u5c55\u6f14|\u96c6\u9526|\u65c5\u884c\u65e5\u8bb0|\u7cbe\u5f69\u5206\u4eab|\u5267\u60c5\u63ed\u79d8(?!(\u8005|\u4eba))|(?:^|\u3011\\s*|\\]\\s*)(?:[SC]|SP|OP|ED|PV)\\d+(?:[\\s:\uff1a\\.\\-]|$)" + ")(.*?)$", "i");
} catch (e) {
  EPISODE_TITLE_FILTER = /预告|花絮|特辑|番外|访谈|幕后|先导|彩蛋|片花|集锦|回顾|解说|纯享|加更|抢先|速看|直拍|未播|删减|精彩片段|PV|CM/i;
}
function filterEpisodesByTitle(episodes) {
  return episodes.filter(function (episode) { return !EPISODE_TITLE_FILTER.test(episode.episodeTitle ?? episode.title ?? ""); });
}

function extractEpisodeNumberFromTitle(episodeTitle, ordinalOnly) {
  if (!episodeTitle) return null;
  var chineseMatch = episodeTitle.match(/第(\d+)[集话回]/);
  if (chineseMatch) return parseInt(chineseMatch[1], 10);
  var epMatch = episodeTitle.match(/[Ee][Pp]?(\d+)/);
  if (epMatch) return parseInt(epMatch[1], 10);
  var numberMatch = episodeTitle.match(/(?:^|\s)(\d+)(?:\s|$)/);
  if (numberMatch) return parseInt(numberMatch[1], 10);
  return null;
}

// 综艺期号提取（第X期）：等义于上游 extractEpisodeNumberFromTitle 的 ordinalOnly 支。
// 只认「期」，不碰集/话/回语义；仅供 findEpisodeByNumber 在严格匹配未命中时补跑。
function extractOrdinalNumberFromTitle(episodeTitle) {
  if (!episodeTitle) return null;
  var m = episodeTitle.match(/第\s*(\d+)\s*期/);
  return m ? parseInt(m[1], 10) : null;
}

function filterSameEpisodeTitle(filteredTmpEpisodes) {
  var deduped = filteredTmpEpisodes.filter(function (episode, index, episodes) {
    return !episodes.slice(0, index).some(function (prev) { return prev.episodeTitle === episode.episodeTitle; });
  });
  var selectedByNumber = new Map();
  for (var i = 0; i < deduped.length; i++) {
    var num = extractEpisodeNumberFromTitle(deduped[i].episodeTitle);
    if (num === null) continue;
    if (!selectedByNumber.has(num)) selectedByNumber.set(num, deduped[i]);
  }
  return deduped.filter(function (ep) {
    var num = extractEpisodeNumberFromTitle(ep.episodeTitle);
    if (num === null) return true;
    return selectedByNumber.get(num) === ep;
  });
}

function findEpisodeByNumber(filteredEpisodes, episode, targetEpisode) {
  if (!filteredEpisodes || filteredEpisodes.length === 0) return null;
  var i, ep, extractedNumber;
  for (i = 0; i < filteredEpisodes.length; i++) {
    ep = filteredEpisodes[i];
    extractedNumber = extractEpisodeNumberFromTitle(ep.episodeTitle);
    if (episode === targetEpisode && extractedNumber === targetEpisode) return ep;
  }
  // 综艺期号补跑：标题用「第X期」时严格提取器读不出，按期号再对一轮。
  // 仅当列表里的期号互不重复时才启用：一期拆上/下时同一期号出现多次，
  // 而媒体库是按视频顺序编号（第1期下 = E02），期号与集号语义错位，
  // 此时维持原顺位逻辑（1207-2 初版无此限制，把《现在就出发》E02 错配到第2期上，1208-1 修正）。
  var ordNums = filteredEpisodes.map(function (e) { return extractOrdinalNumberFromTitle(e.episodeTitle); });
  var ordSeen = {}, ordDup = false;
  ordNums.forEach(function (n) { if (n !== null) { if (ordSeen[n]) ordDup = true; ordSeen[n] = true; } });
  if (!ordDup) {
    for (i = 0; i < filteredEpisodes.length; i++) {
      if (episode === targetEpisode && ordNums[i] === targetEpisode) return filteredEpisodes[i];
    }
  }
  var hasExplicitEpisodeNumbers = filteredEpisodes.some(function (e) { return extractEpisodeNumberFromTitle(e.episodeTitle) !== null; }) || (!ordDup && ordNums.some(function (n) { return n !== null; }));
  var canUsePositionalFallback = episode !== targetEpisode || !hasExplicitEpisodeNumbers;
  if (canUsePositionalFallback) {
    if (targetEpisode > 0 && filteredEpisodes.length >= targetEpisode) {
      var fallbackEp = filteredEpisodes[targetEpisode - 1];
      if (fallbackEp) return fallbackEp;
    }
    for (i = 0; i < filteredEpisodes.length; i++) {
      ep = filteredEpisodes[i];
      if (ep.episodeNumber && parseInt(ep.episodeNumber, 10) === targetEpisode) return ep;
    }
  }
  return null;
}

function isMovieMatchCandidate(anime) {
  var type = (anime && anime.type ? anime.type : "") + " " + (anime && anime.typeDescription ? anime.typeDescription : "");
  return /(电影|剧场版|movie|film)/i.test(type);
}

function getMatchEpisodeCount(anime, episodes) {
  if (isMovieMatchCandidate(anime)) return 1;
  var filtered = Array.isArray(episodes) ? filterSameEpisodeTitle(filterEpisodesByTitle(episodes)) : [];
  var declaredCount = Number(anime && anime.episodeCount) || 0;
  return Math.max(filtered.length, declaredCount);
}

function isSingleEpisodeMatchCandidate(anime, episodes) {
  return getMatchEpisodeCount(anime, episodes) <= 1;
}

function withEpisodeNumbers(episodes) {
  return (episodes || []).map(function (ep, i) {
    var copy = {};
    for (var k in ep) copy[k] = ep[k];
    if (copy.episodeNumber == null) copy.episodeNumber = String(i + 1);
    return copy;
  });
}

function matchAniAndEpCore(season, episode, year, animes, title) {
  var bestRes = { anime: null, episode: null, score: -9999 };
  var normalizedTitle = normalizeTitleForMatch(title);
  // S00 时「多集候选」只在特别篇候选里找（等价于上游 candidatesForRequestedSeason 的作用域），
  // 否则正片条目的集数会把单集特别篇误判为单集候选而跳过
  var multiPool = animes;
  if (hasSeasonValue(season) && Number(season) === 0) {
    multiPool = animes.filter(function (candidate) { return resolveCandidateSeason(candidate) === 0; });
  }
  var hasMultiEpisodeCandidate = !!(hasSeasonEpisode(season, episode) && multiPool.some(function (candidate) {
    return getMatchEpisodeCount(candidate, candidate.episodes || []) > 1;
  }));

  for (var pass = 0; pass < 2; pass++) {
  for (var ai = 0; ai < animes.length; ai++) {
    var anime = animes[ai];
    var episodes = withEpisodeNumbers(anime.episodes || []);
    var isMatch = false;

    var candidateTitles = [anime.animeTitle];
    if (anime.aliases && Array.isArray(anime.aliases)) candidateTitles = candidateTitles.concat(anime.aliases);

    for (var ci = 0; ci < candidateTitles.length; ci++) {
      var candTitle = candidateTitles[ci];
      if (!candTitle) continue;
      if (hasSeasonEpisode(season, episode)) {
        if (normalizeTitleForMatch(candTitle).includes(normalizedTitle)) {
          if (!matchYear(anime, year)) continue;
          var tempAnime = {};
          for (var kk in anime) tempAnime[kk] = anime[kk];
          tempAnime.animeTitle = candTitle;
          if (matchSeason(tempAnime, title, season, pass === 1)) { isMatch = true; break; }
        }
      } else {
        var cleanCand = candTitle.split("(")[0].trim();
        if (normalizeTitleForMatch(cleanCand) === normalizedTitle) {
          if (!matchYear(anime, year)) continue;
          isMatch = true;
          break;
        }
      }
    }
    if (!isMatch) continue;
    if (!episodes.length) continue;

    if (hasMultiEpisodeCandidate && isSingleEpisodeMatchCandidate(anime, episodes)) continue;

    var matchedEpisode = null;
    if (hasSeasonEpisode(season, episode)) {
      var filtered = filterSameEpisodeTitle(filterEpisodesByTitle(episodes));
      matchedEpisode = findEpisodeByNumber(filtered, episode, episode);
    } else {
      matchedEpisode = episodes[0];
    }
    if (!matchedEpisode) continue;

    var currentScore = 1;
    var single = !!(hasSeasonEpisode(season, episode) && isSingleEpisodeMatchCandidate(anime, episodes));
    if (single) currentScore -= 100;
    else if (hasSeasonEpisode(season, episode)) currentScore += 100;

    if (currentScore > bestRes.score) {
      bestRes = { anime: anime, episode: matchedEpisode, score: currentScore };
    }
    if (!single) break;
  }
  if (bestRes.episode) break;
  }

  if (!bestRes.episode) return null;
  return bestRes;
}

function cleanSeriesFileTitle(title, year) {
  var withoutSeparator = title.replace(/\s+-\s*$/, "").trim();
  var yearSuffix = withoutSeparator.match(/(?:\((19\d{2}|20\d{2})\)|（(19\d{2}|20\d{2})）)$/);
  if (!yearSuffix || Number(yearSuffix[1] || yearSuffix[2]) !== year) return withoutSeparator || title;
  var base = withoutSeparator.slice(0, yearSuffix.index).trim();
  if (/[（(](?:19|20)\d{2}[)）]/.test(base)) return withoutSeparator || title;
  return base || title;
}

function extractTitleSeasonEpisode(cleanFileName) {
  var regex = /^(.+?)[.\s]+S(\d+)E(\d+)/i;
  var match = cleanFileName.match(regex);
  var title, season, episode, year;
  if (match) {
    title = match[1].trim();
    season = parseInt(match[2], 10);
    episode = parseInt(match[3], 10);
    var yearMatch = cleanFileName.match(/(?:\.|\(|（)((?:19|20)\d{2})(?:\)|）|\.|$)/);
    if (yearMatch) year = parseInt(yearMatch[1], 10);
    var chineseStart = title.match(/^[一-龥·]+[^.\r\n]*/);
    if (chineseStart) {
      title = chineseStart[0];
    } else if (/^[A-Za-z0-9]/.test(title)) {
      var engMatch = title.match(/^([A-Za-z0-9.&\s]+?)(?=\.\d{4}|$)/);
      if (engMatch) title = engMatch[1].trim().replace(/[._]/g, " ");
    } else {
      var beforeYear = title.split(/\.(?:19|20)\d{2}|2160p|1080p|720p|H265|iPhone/)[0];
      var chineseInMixed = beforeYear.match(/^[一-龥·]+/);
      title = chineseInMixed ? chineseInMixed[0] : beforeYear.trim();
    }
    title = title.replace(/\.\d{4}$/i, "").trim();
  } else {
    var titleRegex = /^([^.\s]+(?:[.\s][^.\s]+)*?)(?:[.\s](?:\d{4}|(?:19|20)\d{2}|\d{3,4}p|S\d+|E\d+|WEB|BluRay|Blu-ray|HDTV|DVDRip|BDRip|x264|x265|H\.?264|H\.?265|AAC|AC3|DDP|TrueHD|DTS|10bit|HDR|60FPS))/i;
    var titleMatch = cleanFileName.match(titleRegex);
    title = titleMatch ? titleMatch[1].replace(/[._]/g, " ").trim() : cleanFileName;
    season = null;
    episode = null;
    var yearMatch2 = cleanFileName.match(/(?:\.|\(|（)((?:19|20)\d{2})(?:\)|）|\.|$)/);
    if (yearMatch2) year = parseInt(yearMatch2[1], 10);
  }
  if (match) {
    title = cleanSeriesFileTitle(title, year);
  }
  // 剧名杂音清理（上游 TITLE_NOISE_FILTER 默认值）
  title = title.replace(/[（(\[［](?:臻彩|真彩|高清|标清|超清|国配|中配|日配|粤语|原声|台配|无修|未删减|完整版|日语版|国语版|英语版|中字|字幕|助听|原版)[\])）］]/g, "").trim();
  return { title: title, season: season, episode: episode, year: year };
}

function parseFileName(fileName) {
  if (!fileName || typeof fileName !== "string") return { cleanFileName: "", preferredPlatform: "" };
  var atIndex = fileName.indexOf("@");
  if (atIndex === -1) return { cleanFileName: fileName.trim(), preferredPlatform: "" };
  var beforeAt = fileName.substring(0, atIndex).trim();
  var afterAt = fileName.substring(atIndex + 1).trim();
  var seMatch = afterAt.match(/^([\w&＆]+)\s+(S\d+E\d+)$/);
  if (seMatch) return { cleanFileName: beforeAt + " " + seMatch[2], preferredPlatform: seMatch[1] };
  var beforeMatch = beforeAt.match(/^(.+?)\s+(S\d+E\d+)$/);
  if (beforeMatch) return { cleanFileName: beforeMatch[1] + " " + beforeMatch[2], preferredPlatform: afterAt };
  return { cleanFileName: beforeAt, preferredPlatform: afterAt };
}


/* ============================================================
* 宿主层：Loon $httpClient 网络注入 + 请求拦截 + 源路由
* 本地源：Bilibili + 腾讯视频 + 优酷 + 爱奇艺 + 芒果TV（手机本地直取，每源 直连/代理/关闭 三段选择） -> 弹弹play 中转（海外，慢则跳过） -> 回源代取 / 放行回源
* 1206-16 起双地址：虚拟地址（默认 danmu.127.0.0.1.sslip.io，后面无服务器、请求全由脚本本地答，播放器按自建源发 match）+ 回源地址（可选真 danmu_api，本地没中时代取/合并）；老用法（锚真实地址）兼容，放行逻辑不变
* episodeId 对外保持数字：本地映射表把数字 ID 换回 B 站的 ss|ep|cid 编码
* ============================================================ */
function b64encodeBytes(bytes) {
var table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
var out = "";
var i = 0;
for (; i + 2 < bytes.length; i += 3) {
var n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
out += table[(n >> 18) & 63] + table[(n >> 12) & 63] + table[(n >> 6) & 63] + table[n & 63];
}
if (i < bytes.length) {
var n2 = bytes[i] << 16;
var has2 = i + 1 < bytes.length;
if (has2) n2 |= bytes[i + 1] << 8;
out += table[(n2 >> 18) & 63] + table[(n2 >> 12) & 63] + (has2? table[(n2 >> 6) & 63]: "=") + "=";
}
return out;
}

function httpGetRaw(url, headers, dataType, timeoutSec, policy) {
return new Promise(function (resolve, reject) {
var opts = { url: url, headers: headers || {}, timeout: timeoutSec || 15000 };
if (policy !== null) { opts.node = policy || "DIRECT"; opts.policy = policy || "DIRECT"; }
if (dataType) opts["data-type"] = dataType;
$httpClient.get(opts, function (err, resp, data) {
if (err) reject(new Error(String(err)));
else resolve({ status: resp && resp.status, headers: resp && resp.headers, data: data});
});
});
}

function makeNet(policy) {
var net = {
fetchText: function (url, headers) {
return httpGetRaw(url, headers, null, 15000, policy).then(function (r) {
if (r.status!== 200) throw new Error("HTTP " + r.status + " " + url);
return typeof r.data === "string"? r.data: String(r.data || "");
});
},
fetchJson: function (url, headers) {
return net.fetchText(url, headers).then(function (t) { return JSON.parse(t);});
},
fetchRaw: function (url, headers) {
return httpGetRaw(url, headers, null, 15000, policy).then(function (r) {
return { status: r.status, headers: r.headers || {}, text: typeof r.data === "string"? r.data: String(r.data || "") };
});
},
postJson: function (url, bodyObj, headers) {
return new Promise(function (resolve, reject) {
var postOpts = { url: url, headers: headers || {}, body: JSON.stringify(bodyObj), timeout: 15000 };
if (policy !== null) { postOpts.node = policy || "DIRECT"; postOpts.policy = policy || "DIRECT"; }
$httpClient.post(postOpts, function (err, resp, data) {
if (err) reject(new Error(String(err)));
else if (resp && resp.status !== 200) reject(new Error("HTTP " + resp.status + " " + url));
else { try { resolve(JSON.parse(data)); } catch (e) { reject(new Error("JSON 解析失败 " + url)); } }
});
});
},
postForm: function (url, formString, headers) {
return new Promise(function (resolve, reject) {
var formOpts = { url: url, headers: headers || {}, body: formString, timeout: 15000 };
if (policy !== null) { formOpts.node = policy || "DIRECT"; formOpts.policy = policy || "DIRECT"; }
$httpClient.post(formOpts, function (err, resp, data) {
if (err) reject(new Error(String(err)));
else if (resp && resp.status !== 200) reject(new Error("HTTP " + resp.status + " " + url));
else { try { resolve(JSON.parse(data)); } catch (e) { resolve(String(data || "")); } }
});
});
},
fetchBase64: function (url, headers) {
return httpGetRaw(url, headers, "arraybuffer", 20000, policy).then(function (r) {
if (r.status!== 200) throw new Error("HTTP " + r.status + " " + url);
var d = r.data;
if (typeof d === "string") {
var bytes = new Uint8Array(d.length);
for (var i = 0; i < d.length; i++) bytes[i] = d.charCodeAt(i) & 255;
return b64encodeBytes(bytes);
}
return b64encodeBytes(new Uint8Array(d));
});
}
};
return net;
}

function srcMode(v, dft) {
var m = String(v === undefined || v === null || v === "" ? dft : v);
if (m === "代理" || m === "关闭") return m;
return "直连";
}

var biliNet = makeNet(null);

var IDMAP_KEY = "danmu_bili_idmap_v1";
function loadIdMap() {
try { return JSON.parse($persistentStore.read(IDMAP_KEY) || "{}");} catch (e) { return {};}
}
function mintEpisodeId(map, biliEpisodeId) {
var existing = Object.keys(map);
for (var ei = 0; ei < existing.length; ei++) { if (map[existing[ei]] === biliEpisodeId) return parseInt(existing[ei], 10); }
var keys = Object.keys(map);
var next = 900000001;
if (keys.length) {
var max = 900000000;
keys.forEach(function (k) { var n = parseInt(k, 10); if (n > max) max = n;});
next = max + 1;
}
map[String(next)] = biliEpisodeId;
// 只保留最近 2000 条
var ks = Object.keys(map).sort(function (a, b) { return Number(a) - Number(b);});
while (ks.length > 2000) { delete map[ks.shift()];}
$persistentStore.write(JSON.stringify(map), IDMAP_KEY);
return next;
}

var ANIME_IDMAP_KEY = "danmu_anime_idmap_v1";
function loadAnimeIdMap() {
try { return JSON.parse($persistentStore.read(ANIME_IDMAP_KEY) || "{}");} catch (e) { return {};}
}
function mintAnimeId(map, srcId) {
if (map[srcId]) return map[srcId];
var max = 800000000;
Object.keys(map).forEach(function (k) { var n = map[k]; if (n > max) max = n;});
var id = max + 1;
map[srcId] = id;
var ks = Object.keys(map);
while (ks.length > 500) { delete map[ks.shift()]; }
$persistentStore.write(JSON.stringify(map), ANIME_IDMAP_KEY);
return id;
}

var MATCH_CTX_KEY = "danmu_match_ctx_v1";
function saveMatchCtx(epId, title, year, season, episode) {
try {
var c = JSON.parse($persistentStore.read(MATCH_CTX_KEY) || "{}");
c[String(epId)] = { t: title, y: year || null, s: season, e: episode };
var ks = Object.keys(c).sort(function (a, b) { return Number(a) - Number(b); });
while (ks.length > 200) { delete c[ks.shift()]; }
$persistentStore.write(JSON.stringify(c), MATCH_CTX_KEY);
} catch (e) {}
}
function loadMatchCtx(epId) {
try { return JSON.parse($persistentStore.read(MATCH_CTX_KEY) || "{}")[String(epId)] || null; } catch (e) { return null; }
}

var ANIMES_KEY = "danmu_bili_animes_v1";
function loadAnimeRegistry() {
try { return JSON.parse($persistentStore.read(ANIMES_KEY) || "{}");} catch (e) { return {};}
}
function saveAnimeRegistry(animes) {
var reg = loadAnimeRegistry();
animes.forEach(function (a) {
reg[String(a.animeId)] = { animeTitle: a.animeTitle, type: a.type, typeDescription: a.typeDescription, imageUrl: a.imageUrl || "", episodes: a.episodes, t: Date.now()};
});
var keys = Object.keys(reg).sort(function (x, y) { return (reg[x].t || 0) - (reg[y].t || 0);});
while (keys.length > 20) { delete reg[keys.shift()];}
$persistentStore.write(JSON.stringify(reg), ANIMES_KEY);
}

var RELAY = "https://api.danmaku.weeblify.app/ddp/v1?path=";
function fetchRelay(relayPath, timeoutSec) {
return new Promise(function (resolve, reject) {
$httpClient.get({ url: RELAY + relayPath, timeout: timeoutSec || 10000 }, function (err, resp, data) {
if (err) reject(new Error(String(err)));
else {
try { resolve(JSON.parse(data));}
catch (e) { reject(new Error("通道返回无法解析"));}
}
});
});
}

function corsOrigin() {
try {
var allow = String(($argument && $argument.TestPageOrigin) || "").split(",").map(function (x) { return x.trim(); }).filter(Boolean);
if (!allow.length) return "";
var h = ($request && $request.headers) || {}, origin = "";
for (var k in h) { if (String(k).toLowerCase() === "origin") origin = String(h[k] || ""); }
return allow.indexOf(origin) >= 0 ? origin : "";
} catch (e) { return ""; }
}
function doneJSON(obj) {
var headers = { "Content-Type": "application/json; charset=utf-8" };
var co = corsOrigin();
if (co) { headers["Access-Control-Allow-Origin"] = co; headers["Vary"] = "Origin"; }
$done({
response: {
status: 200,
headers: headers,
body: JSON.stringify(obj)
}
});
}
function passThrough() { $done({});}

function cleanTitle(name) {
var t = String(name || "");
t = t.replace(/\.[A-Za-z0-9]{2,4}$/, "");
t = t.replace(/[\[\(（]*[\]\)）】]/g, " ");
t = t.replace(/[Ss]\d{1,2}[Ee]\d{1,3}/g, " ");
t = t.replace(/\b(19|20)\d{2}\b/g, " ");
t = t.replace(/(720|1080|2160)p?/gi, " ");
t = t.replace(/(HEVC|AVC|x264|x265|H\.?264|H\.?265|AAC|FLAC|WEB[-]?DL|BluRay|BDRip|Remux)/gi, " ");
t = t.replace(/[-_.]+/g, " ").replace(/\s+/g, " ").trim();
return t;
}

(function main() {
var args = (typeof $argument!== "undefined" && $argument) || {};
function argOn(v, dft) {
if (v === undefined || v === null || v === "") return dft;
if (typeof v === "boolean") return v;
return String(v).toLowerCase() === "true" || String(v) === "1";
}
var mergeOn = argOn(args.MergeServer, false);
var mergeSameOn = argOn(args.MergeSame, true);
var likeOn = argOn(args.LikeBadge, true);
var colorOn = argOn(args.ColorMode, true);
var biliMode = srcMode(args.BiliMode, "\u5173\u95ed");
var tencentMode = srcMode(args.TencentMode, "\u5173\u95ed");
var youkuMode = srcMode(args.YoukuMode, "\u76f4\u8fde");
var iqiyiMode = srcMode(args.IqiyiMode, "\u76f4\u8fde");
var mangoMode = srcMode(args.MangoMode, "\u5173\u95ed");
var proxyPolicy = String(args.ProxyPolicy || "").trim() || "DIRECT";
// 校验手填的策略组名：不存在时在日志里明确报错并列出可用策略组，避免静默走错出口
try {
  if (proxyPolicy !== "DIRECT" && typeof $config !== "undefined" && $config.getConfig) {
    var _groups = (JSON.parse($config.getConfig() || "{}").all_policy_groups) || [];
    if (_groups.length && _groups.indexOf(proxyPolicy) < 0) console.log("[danmu] 警告：代理策略名「" + proxyPolicy + "」不在当前配置的策略组里，可用：" + _groups.join("、"));
  }
} catch (e) {}
function policyFor(mode) { return mode === "\u4ee3\u7406" ? proxyPolicy : "DIRECT"; }
var base = String(args.ApiBase || "").replace(/\/+$/, "");
var virtBase = String(args.VirtBase || "https://danmu.127.0.0.1.sslip.io").replace(/\/+$/, "");
var url = ($request && $request.url) || "";
var danmuLimitRaw = parseInt(args.DanmuLimit, 10); if (isNaN(danmuLimitRaw) || danmuLimitRaw < 0) danmuLimitRaw = 8000;
var danmuLimit = danmuLimitRaw === 0 ? Infinity : danmuLimitRaw;
var redisBase = String(args.RedisRest || "").trim().replace(/\/+$/, "");
var redisToken = String(args.RedisToken || "").trim();
var redisOn = !!(redisBase && redisToken);
var danmuStore = {
get: function (k) { try { return $persistentStore.read("danmu_store_" + k); } catch (e) { return null; } },
set: function (k, v) { try { $persistentStore.write(v == null ? "" : String(v), "danmu_store_" + k); } catch (e) {} }
};
console.log("[本地弹幕] 构建 1213-17 | 脚本已触发: " + url + " | 虚拟地址=" + virtBase + " 回源=" + (base || "无") + " 弹幕上限=" + (danmuLimitRaw === 0 ? "不限" : danmuLimitRaw) + " 云缓存=" + (redisOn ? "开" : "关") + " 合并=" + (mergeSameOn ? "开" : "关") + " 点赞=" + (likeOn ? "开" : "关") + " 颜色=" + (colorOn ? "开" : "关") + " B站凭据=" + ((function(){try{var _c=$persistentStore.read("danmu_bili_cookie_v1"),_a=$persistentStore.read("danmu_bili_access_key_v1");return _c&&_a?"cookie+access_key":_c?"cookie":_a?"access_key":"无";}catch(e){return "无";}})()));
var reqBase = "";
var reqIsVirtual = false;
if (url.indexOf(virtBase) === 0) { reqBase = virtBase; reqIsVirtual = true; }
else if (base && url.indexOf(base) === 0) { reqBase = base; }
else if (url.indexOf("https://api.dandanplay.net") === 0) { reqBase = "https://api.dandanplay.net"; }
else if (url.indexOf("http://api.dandanplay.net") === 0) { reqBase = "http://api.dandanplay.net"; }
if (!reqBase) {
console.log("[本地弹幕] 地址未对上，放行");
passThrough();
return;
}
if (String(($request && $request.method) || "").toUpperCase() === "OPTIONS") {
var co2 = corsOrigin();
if (reqIsVirtual && co2) {
$done({ response: { status: 204, headers: { "Access-Control-Allow-Origin": co2, "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600", "Vary": "Origin" }, body: "" } });
} else {
$done({ response: { status: 403, headers: { "Content-Type": "text/plain" }, body: "forbidden" } });
}
return;
}
var rest = url.slice(reqBase.length);
var serverBase = base || (reqIsVirtual ? "" : reqBase);
function serverGetJson(path) {
if (!serverBase) return Promise.resolve(null);
return biliNet.fetchRaw(serverBase + path).then(function (r) {
if (r.status !== 200) return null;
try { return JSON.parse(r.text); } catch (e) { return null; }
}).catch(function () { return null; });
}
function serverPostJson(path, obj) {
if (!serverBase) return Promise.resolve(null);
return biliNet.postJson(serverBase + path, obj, { "Content-Type": "application/json" }).catch(function () { return null; });
}
function emptySearch() { doneJSON({ errorCode: 0, success: true, errorMessage: "", animes: [] }); }
function emptyComments() { doneJSON({ errorCode: 0, success: true, errorMessage: "", count: 0, comments: [] }); }
function fetchServerComment(id) {
serverGetJson("/api/v2/comment/" + id + "?from=0&withRelated=true&chConvert=0").then(function (j) {
if (j && j.comments) { console.log("[本地弹幕] 回源代取弹幕 " + (j.count || j.comments.length) + " 条"); doneJSON({ errorCode: 0, success: true, errorMessage: "", count: j.count || j.comments.length, comments: j.comments }); }
else emptyComments();
});
}
var biliCookie = ""; try { biliCookie = $persistentStore.read("danmu_bili_cookie_v1") || ""; } catch (e) {}
var biliAccessKey = ""; try { biliAccessKey = $persistentStore.read("danmu_bili_access_key_v1") || ""; } catch (e) {}
var bili = biliMode === "\u5173\u95ed" ? null : createBilibiliSource(makeNet(policyFor(biliMode)), { limit: danmuLimit, cookie: biliCookie, accessKey: biliAccessKey });
var tencent = tencentMode === "\u5173\u95ed" ? null : createTencentSource(makeNet(policyFor(tencentMode)), { limit: danmuLimit});
var youku = youkuMode === "\u5173\u95ed" ? null : createYoukuSource(makeNet(policyFor(youkuMode)), { limit: danmuLimit, store: danmuStore });
var iqiyi = iqiyiMode === "\u5173\u95ed" ? null : createIqiyiSource(makeNet(policyFor(iqiyiMode)), { limit: danmuLimit});
var mango = mangoMode === "\u5173\u95ed" ? null : createMangoSource(makeNet(policyFor(mangoMode)), { limit: danmuLimit});
var mediaRefKey = String(args.MediaRefKey || "").trim();
var MR_CACHE_KEY = "danmu_mediaref_cache_v1";
function mediaRefPost(path, body, timeoutMs) {
if (!mediaRefKey) return Promise.resolve(null);
return new Promise(function (resolve) { var o = { url: "https://api.mediaref.org" + path, headers: { "Content-Type":"application/json", "X-API-Key": mediaRefKey, "User-Agent":"Mozilla/5.0" }, body: JSON.stringify(body), timeout: timeoutMs || 3000 }; $httpClient.post(o, function (e, r, d) { if (e || !r || r.status !== 200) return resolve(null); try { resolve(JSON.parse(typeof d === "string" ? d : String(d || ""))); } catch (_) { resolve(null); } }); });
}
function mediaRefGetMedia(ref, season) {
if (!mediaRefKey) return Promise.resolve(null);
var ck = JSON.stringify(ref) + "|" + (season === null || season === undefined ? "" : season), c = {}; try { c = JSON.parse($persistentStore.read(MR_CACHE_KEY) || "{}"); } catch (_) {}
var old = c[ck]; if (old && Date.now() - old.t < 86400000) return Promise.resolve(old.doc);
var b = { ref: ref, namespaceGroup: "NAMESPACE_GROUP_PLATFORM" }; if (season !== null && season !== undefined) b.season = season;
return mediaRefPost("/mediaref.v1.MediaService/GetMedia", b, 3000).then(function (res) { var doc = res && (res.document || res); if (!doc || !doc.media) return null; c[ck] = { t: Date.now(), doc: doc }; var ks = Object.keys(c).sort(function(a,b){return c[a].t-c[b].t;}); while(ks.length>100) delete c[ks.shift()]; try{$persistentStore.write(JSON.stringify(c),MR_CACHE_KEY);}catch(_){} return doc; });
}
function mediaRefSearchRefs(title, year, wantMovie) {
var q=String(title||"").replace(/\s*[（(](?:19|20)\d{2}[）)]\s*$/,"").replace(/[. ](?:19|20)\d{2}\s*$/,"").trim();
return mediaRefPost("/mediaref.v1.BrowseService/Search", {query:q,limit:10}, 2000).then(function (d) { var a=(d&&d.items)||[], typ=wantMovie?"MEDIA_TYPE_MOVIE":"MEDIA_TYPE_TV", x=a.filter(function(i){return String(i.type||i.mediaType||i.media&&i.media.type||"").toUpperCase()===typ||new RegExp(":"+(wantMovie?"movie":"tv")+":","i").test(String(i.key||""));}); if(!x.length)x=a; if(year){var y=x.filter(function(i){return String(i.year||i.releaseYear||i.media&&i.media.snapshot&&i.media.snapshot.year||"")===String(year);});if(y.length)x=y;} var t0=q.replace(/\s/g,"").toLowerCase(); function score(i){var s=0;if(/^tmdb:/.test(String(i.key||"")))s+=2;var t=String(i.title||"").replace(/\s/g,"").toLowerCase();if(t&&t===t0)s+=3;return s;} x.sort(function(a,b){return score(b)-score(a);}); var refs=[], seen={}; for(var i=0;i<x.length&&refs.length<3;i++){var k=String(x[i].key||"").split(":");var ref=null;if(k[0]==="tmdb"&&(k[1]==="tv"||k[1]==="movie"))ref={tmdb:{type:k[1]==="tv"?"MEDIA_TYPE_TV":"MEDIA_TYPE_MOVIE",id:Number(k[2])}};else if(k[0]==="douban")ref={douban:k[1]};else if(k[0]==="bangumi")ref={bangumi:k[1]};if(ref){var sig=JSON.stringify(ref);if(!seen[sig]){seen[sig]=1;refs.push(ref);}}} return refs; });
}
function mediaRefSearchRef(title, year, wantMovie) {
return mediaRefSearchRefs(title, year, wantMovie).then(function (r) { return r && r.length ? r[0] : null; });
}
function redisCall(method, path, body, timeoutMs) {
return new Promise(function (resolve) {
var opts = { url: redisBase + path, timeout: timeoutMs, headers: { "Authorization": "Bearer " + redisToken } };
if (body != null) opts.body = body;
var cb = function (err, resp, data) {
if (err || !data) { resolve(null); return; }
try { resolve(JSON.parse(data)); } catch (e) { resolve(null); }
};
if (method === "GET") $httpClient.get(opts, cb); else $httpClient.post(opts, cb);
});
}
function redisGet(key, timeoutMs) {
if (!redisOn) return Promise.resolve(null);
return redisCall("GET", "/get/" + encodeURIComponent(key), null, timeoutMs).then(function (j) {
return j && typeof j.result === "string" ? j.result : null;
});
}
function redisSet(key, value, exSec, timeoutMs) {
if (!redisOn) return Promise.resolve(false);
return redisCall("POST", "/set/" + encodeURIComponent(key) + "?EX=" + exSec, value, timeoutMs).then(function (j) {
return !!(j && j.result === "OK");
});
}


var tmdbToken = String(args.TmdbToken || "").trim();
var PLAT_KEY = "danmu_platform_cache_v1";
var PLAT_POS_TTL = 90 * 86400 * 1000;
var PLAT_NEG_TTL = 7 * 86400 * 1000;
function mapPlatName(name) {
var s = String(name || "");
if (/mango|芒果|hunan|湖南/i.test(s)) return "imgo";
if (/tencent|腾讯|wetv/i.test(s)) return "tencent";
if (/iqiyi|爱奇艺/i.test(s)) return "iqiyi";
if (/youku|优酷/i.test(s)) return "youku";
if (/bilibili|哔哩/i.test(s)) return "bilibili";
return null;
}
function mapPlatDomain(u) {
var s = String(u || "");
if (/mgtv\.com/i.test(s)) return "imgo";
if (/v\.qq\.com|wetv\.vip/i.test(s)) return "tencent";
if (/iqiyi\.com/i.test(s)) return "iqiyi";
if (/youku\.com/i.test(s)) return "youku";
if (/bilibili\.com/i.test(s)) return "bilibili";
return null;
}
function loadPlatCache() { try { return JSON.parse($persistentStore.read(PLAT_KEY) || "{}"); } catch (e) { return {}; } }
function getPlatLocal(title) {
var c = loadPlatCache();
var e = c[title];
if (!e) return { hit: false, key: null };
var ttl = e.p ? PLAT_POS_TTL : PLAT_NEG_TTL;
if (Date.now() - (e.t || 0) > ttl) return { hit: false, key: null };
return { hit: true, key: e.p || null };
}
function setPlatLocal(title, key) {
var c = loadPlatCache();
c[title] = { p: key || "", t: Date.now() };
var ks = Object.keys(c).sort(function (a, b) { return (c[a].t || 0) - (c[b].t || 0); });
while (ks.length > 100) delete c[ks.shift()];
try { $persistentStore.write(JSON.stringify(c), PLAT_KEY); } catch (e) {}
}
function platFetchJson(url, headers, timeoutMs) {
return httpGetRaw(url, headers || {}, null, timeoutMs || 6000, null).then(function (r) {
if (r.status !== 200) return null;
try { return JSON.parse(typeof r.data === "string" ? r.data : String(r.data || "")); } catch (e) { return null; }
}).catch(function () { return null; });
}
function lookupTVmaze(title) {
return platFetchJson("https://api.tvmaze.com/search/shows?q=" + encodeURIComponent(title), {}, 6000).then(function (arr) {
if (!arr || !arr.length) return { strong: null, weak: null };
var show = null;
for (var i = 0; i < arr.length; i++) { if (arr[i].show && arr[i].show.name) { show = arr[i].show; break; } }
if (!show) return { strong: null, weak: null };
var strong = show.webChannel ? mapPlatName(show.webChannel.name) : null;
var weak = show.network ? mapPlatName(show.network.name) : null;
return { strong: strong, weak: weak };
}).catch(function () { return { strong: null, weak: null }; });
}
var tmdbMemo = {};
function lookupTMDB(title, year) {
var memoKey = title + "|" + (year || "");
if (tmdbMemo[memoKey]) return tmdbMemo[memoKey];
var p = lookupTMDBRaw(title, year);
tmdbMemo[memoKey] = p;
return p;
}
function lookupTMDBRaw(title, year) {
if (!tmdbToken) return Promise.resolve({ keys: [], home: null, tmdbId: null, done: true });
var isJwt = tmdbToken.indexOf(".") > 0;
var auth = isJwt ? { "Authorization": "Bearer " + tmdbToken } : {};
var keyq = isJwt ? "" : "&api_key=" + encodeURIComponent(tmdbToken);
return platFetchJson("https://api.themoviedb.org/3/search/tv?query=" + encodeURIComponent(title) + "&language=zh-CN" + keyq, auth, 6000).then(function (s) {
var res = (s && s.results) || [];
if (!res.length) return { keys: [], home: null, tmdbId: null, done: true };
var pick = res[0];
if (year) { for (var i = 0; i < res.length; i++) { if (String(res[i].first_air_date || "").indexOf(String(year)) === 0) { pick = res[i]; break; } } }
var out = { keys: [], home: null, tmdbId: pick.id, done: false };
out.full = platFetchJson("https://api.themoviedb.org/3/tv/" + pick.id + "?language=zh-CN" + keyq, auth, 6000).then(function (d) {
if (d) { var set = {}; (d.networks || []).forEach(function (n) { var k = mapPlatName(n.name); if (k) set[k] = 1; }); out.keys = Object.keys(set); out.home = mapPlatDomain(d.homepage); }
out.done = true;
return out;
}).catch(function () { out.done = true; return out; });
return out;
}).catch(function () { return { keys: [], home: null, tmdbId: null, done: true }; });
}
function lookupBgm(title) {
var ua = { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15" };
return platFetchJson("https://api.bgm.tv/search/subject/" + encodeURIComponent(title) + "?type=2&responseGroup=small", ua, 6000).then(function (d) {
var items = (d && d.list) || [];
if (!items.length) return null;
return platFetchJson("https://api.bgm.tv/v0/subjects/" + items[0].id, ua, 6000).then(function (s) {
if (!s || !s.infobox) return null;
for (var i = 0; i < s.infobox.length; i++) {
var kv = s.infobox[i];
if (kv.key === "播放网站") {
var v = kv.value;
var txt = typeof v === "string" ? v : (Array.isArray(v) ? v.map(function (x) { return x.v || ""; }).join(" ") : "");
return mapPlatName(txt);
}
}
return null;
});
}).catch(function () { return null; });
}
function liveLookupPlatform(title, year, cb) {
var st = { tvmaze: null, tmdb: null, bgm: undefined, settled: false };
function decide() {
if (st.settled) return;
var allDone = st.tvmaze !== null && st.tmdb !== null && st.bgm !== undefined;
if (st.tvmaze && st.tvmaze.strong) { st.settled = true; console.log("[本地弹幕] 平台识别(TVmaze): " + title + " -> " + st.tvmaze.strong); cb(st.tvmaze.strong, true); return; }
if (!allDone) return;
st.settled = true;
var set = {};
if (st.tvmaze && st.tvmaze.weak) set[st.tvmaze.weak] = 1;
if (st.tmdb) (st.tmdb.keys || []).forEach(function (k) { set[k] = 1; });
if (st.bgm) set[st.bgm] = 1;
var keys = Object.keys(set);
var key = null;
if (keys.length === 1) key = keys[0];
else if (keys.length > 1 && st.tmdb && st.tmdb.home && set[st.tmdb.home]) key = st.tmdb.home;
else if (keys.length === 0 && st.tmdb && st.tmdb.home) key = st.tmdb.home;
console.log("[本地弹幕] 平台识别(综合): " + title + " -> " + (key || "未识别"));
cb(key, true);
}
lookupTVmaze(title).then(function (r) { st.tvmaze = r; decide(); });
lookupTMDB(title, year).then(function (r) { if (r && r.full) return r.full; return r; }).then(function (r) { st.tmdb = r; decide(); });
lookupBgm(title).then(function (r) { st.bgm = r; decide(); });
setTimeout(function () { if (!st.settled) { st.settled = true; console.log("[本地弹幕] 平台识别超时，按未识别处理: " + title); cb(null, false); } }, 4500);
}
function resolveAutoPlatform(title, year, cb) {
var local = getPlatLocal(title);
if (local.hit) { console.log("[本地弹幕] 平台本地缓存: " + title + " -> " + (local.key || "无")); cb(local.key); return; }
var afterRedis = function (rkey, rhit) {
if (rhit) { setPlatLocal(title, rkey); console.log("[本地弹幕] 平台云缓存: " + title + " -> " + (rkey || "无")); cb(rkey); return; }
liveLookupPlatform(title, year, function (key, completed) {
if (completed || key) {
setPlatLocal(title, key);
if (redisOn) redisSet("loon:p:" + title, key || "none", key ? 7776000 : 604800, 2000);
}
cb(key);
});
};
if (redisOn) {
redisGet("loon:p:" + title, 1500).then(function (raw) {
if (raw === null || raw === undefined || raw === "") afterRedis(null, false);
else afterRedis(raw === "none" ? null : raw, true);
}).catch(function () { afterRedis(null, false); });
} else afterRedis(null, false);
}


function mapDanmuComments(list) {
return (list || []).map(function (c, i) {
var f = String(c.p || "").split(",");
var t = parseFloat(f[0]) || 0;
return { cid: i + 1, p: t.toFixed(2) + "," + (f[1] || "1") + "," + (f[2] || "16777215") + "," + (f[3] || "[bilibili]"), m: c.m, t: t, like: c.like || 0 };
});
}
function lerpColorP(a, b, frac) {
var ch = function (s) { return Math.round(((a >> s) & 255) + ((((b >> s) & 255) - ((a >> s) & 255)) * frac)); };
return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}
function processDanmuStyle(list) {
var out = list || [];
if (mergeSameOn) {
var buckets = {};
var merged = [];
out.forEach(function (c) {
var msg = String(c.m || "").trim();
var key = Math.floor((c.t || 0) / 60) + "|" + msg;
var g = buckets[key];
if (g) { g.count++; g.like += c.like || 0; if (c.t < g.t) { g.t = c.t; g.p = c.p; } }
else { var e = { cid: c.cid, p: c.p, m: msg, t: c.t, like: c.like || 0, count: 1 }; buckets[key] = e; merged.push(e); }
});
merged.forEach(function (e) {
if (e.count > 1) e.m = e.m + "\u200Ax\u200A" + e.count;
var f = String(e.p || "").split(",");
f[0] = (e.t || 0).toFixed(2);
e.p = f.join(",");
delete e.count;
});
out = merged;
out.sort(function (a, b) { return a.t - b.t; });
}
if (likeOn) {
out.forEach(function (c) {
var like = c.like || 0;
if (like < 5) return;
var icon = like >= 1000 ? "\uD83D\uDD25" : "\u2661";
var fmt = like >= 10000 ? (like / 10000).toFixed(1) + "w" : (like >= 1000 ? (like / 1000).toFixed(1) + "k" : String(like));
c.m = c.m + "\u200A" + icon + fmt;
});
}
if (colorOn) {
var COLOR_POOL = [16777215, 16777215, 16777215, 16777215, 16777215, 16777215, 16777215, 16777215, 16744319, 16752762, 16774799, 9498256, 8388564, 8900346, 14204888, 16758465];
out.forEach(function (c) {
var f = String(c.p || "").split(",");
if (f.length < 3 || parseInt(f[2], 10) !== 16777215) return;
var target = COLOR_POOL[Math.floor(Math.random() * COLOR_POOL.length)];
if (Math.random() < 0.2) target = lerpColorP(16478873, 3389695, ((c.t || 0) % 60) / 60);
if (target !== 16777215) { f[2] = String(target); c.p = f.join(","); }
});
}
out.forEach(function (c, i) { c.cid = i + 1; delete c.like; });
return out;
}
function emitSearch(animes, sourceName, light) {
console.log("[本地弹幕] 搜索(" + sourceName + ")命中 " + animes.length + " 条");
var out = animes.map(function (a) {
if (!a.__local) return a;
var c = {};
for (var k in a) { if (k !== "__local" && k !== "cleanTitle") c[k] = a[k]; }
if (!light) return c;
return {
animeId: c.animeId, bangumiId: String(c.animeId), animeTitle: c.animeTitle,
aliases: c.aliases || [], type: c.type, typeDescription: c.typeDescription,
imageUrl: c.imageUrl || "", startDate: (function () { var ym = String(c.animeTitle || "").match(/\((\d{4})\)/); return ym ? ym[1] + "-01-01T00:00:00Z" : ""; })(), episodeCount: (c.episodes || []).length,
rating: 0, isFavorited: false, source: c.source || "bilibili"
};
});
var env = { errorCode: 0, success: true, errorMessage: "", animes: out };
if (light) env.tmdbSeasonBoundaries = null;
doneJSON(env);
}

function biliSearch(keyword) {
if (!bili) return Promise.resolve(null);
return bili.search(keyword).then(function (results) {
if (!results ||!results.length) return null;
var map = loadIdMap();
console.log("[本地弹幕] B站结果: " + results.map(function (x) { return x.animeTitle; }).join(" / "));
var animes = results.slice(0, 10).map(function (a, idx) {
return {
__local: 1,
source: "bilibili",
animeId: (function () { var n = parseInt(String(a.animeId || "").replace(/\D/g, ""), 10); return n || (900000 + idx); })(),
cleanTitle: a.animeTitle,
animeTitle: a.animeTitle + "(" + (a.year || "N/A") + ")\u3010" + (a.type || "\u52a8\u6f2b") + "\u3011from " + "\u672c\u5730\u00b7B\u7ad9",
type: a.type || "tvseries",
typeDescription: a.type || "tvseries",
imageUrl: a.imageUrl || "",
episodes: (a.episodes || []).map(function (ep, epi) {
var epm = String(ep.episodeId || "").match(/\|ep(\d+)\|/);
return { episodeId: mintEpisodeId(map, ep.episodeId), episodeNumber: String(extractEpisodeNumberFromTitle(ep.episodeTitle) || (epi + 1)), episodeTitle: ep.episodeTitle, url: epm ? "https://www.bilibili.com/bangumi/play/ep" + epm[1] : ""};
})
};
});
saveAnimeRegistry(animes);
return animes;
}).catch(function (e) {
console.log("[本地弹幕] B站搜索失败: " + (e && e.message? e.message: e));
return null;
});
}

function tencentSearch(keyword) {
if (!tencent) return Promise.resolve(null);
return tencent.search(keyword).then(function (results) {
if (!results ||!results.length) return null;
var map = loadIdMap();
var amap = loadAnimeIdMap();
console.log("[本地弹幕] 腾讯结果: " + results.map(function (x) { return x.animeTitle; }).join(" / "));
var animes = results.slice(0, 10).map(function (a) {
var normType = String(a.type || "tvseries").replace(/^[23]D/, "");
return {
__local: 1,
source: "tencent",
animeId: mintAnimeId(amap, a.animeId),
cleanTitle: a.animeTitle,
animeTitle: a.animeTitle + "(" + (a.year || "N/A") + ")\u3010" + (normType || "\u52a8\u6f2b") + "\u3011from " + "\u672c\u5730\u00b7\u817e\u8baf",
type: normType || "tvseries",
typeDescription: normType || "tvseries",
imageUrl: a.imageUrl || "",
episodes: (a.episodes || []).map(function (ep, epi) {
var parts = String(ep.episodeId || "").split("|");
var url = parts.length === 2 ? "https://v.qq.com/x/cover/" + parts[0] + "/" + parts[1] + ".html" : "";
return { episodeId: mintEpisodeId(map, "tx:" + ep.episodeId), episodeNumber: String(extractEpisodeNumberFromTitle(ep.episodeTitle) || (epi + 1)), episodeTitle: "\u3010qq\u3011" + ep.episodeTitle, url: url };
})
};
});
saveAnimeRegistry(animes);
return animes;
}).catch(function (e) {
console.log("[本地弹幕] 腾讯搜索失败: " + (e && e.message? e.message: e));
return null;
});
}

function youkuSearch(keyword) {
if (!youku) return Promise.resolve(null);
return youku.search(keyword).then(function (results) {
if (!results ||!results.length) return null;
var map = loadIdMap();
var amap = loadAnimeIdMap();
console.log("[本地弹幕] 优酷结果: " + results.map(function (x) { return x.animeTitle; }).join(" / "));
var animes = results.slice(0, 10).map(function (a) {
var m = String(a.animeTitle || "").match(/^(.+?)[\(\uff08]\u522b\u540d\uff1a(.+?)[\)\uff09]\s*$/);
var clean = m ? m[1] : a.animeTitle;
var aliases = m ? [m[2]] : [];
return {
__local: 1,
source: "youku",
animeId: mintAnimeId(amap, a.animeId),
cleanTitle: clean,
aliases: aliases,
animeTitle: clean + "(" + (a.year || "N/A") + ")\u3010" + (a.type || "\u52a8\u6f2b") + "\u3011from " + "\u672c\u5730\u00b7\u4f18\u9177",
type: a.type || "tvseries",
typeDescription: a.type || "tvseries",
imageUrl: a.imageUrl || "",
episodes: (a.episodes || []).map(function (ep, epi) {
var parts = String(ep.episodeId || "").split("|");
var url = parts.length === 2 ? "https://v.youku.com/v_show/id_" + parts[1] + ".html" : "";
return { episodeId: mintEpisodeId(map, "yk:" + ep.episodeId), episodeNumber: String(extractEpisodeNumberFromTitle(ep.episodeTitle) || (epi + 1)), episodeTitle: "\u3010youku\u3011" + ep.episodeTitle, url: url };
})
};
});
saveAnimeRegistry(animes);
return animes;
}).catch(function (e) {
console.log("[本地弹幕] 优酷搜索失败: " + (e && e.message? e.message: e));
return null;
});
}

function iqiyiSearch(keyword) {
if (!iqiyi) return Promise.resolve(null);
return iqiyi.search(keyword).then(function (results) {
if (!results ||!results.length) return null;
var map = loadIdMap();
var amap = loadAnimeIdMap();
console.log("[本地弹幕] 爱奇艺结果: " + results.map(function (x) { return x.animeTitle; }).join(" / "));
var animes = results.slice(0, 10).map(function (a) {
return {
__local: 1,
source: "iqiyi",
animeId: mintAnimeId(amap, a.animeId),
cleanTitle: a.animeTitle,
aliases: a.aliases || [],
animeTitle: a.animeTitle + "(" + (a.year || "N/A") + ")\u3010" + (a.type || "\u7535\u89c6\u5267") + "\u3011from " + "\u672c\u5730\u00b7\u7231\u5947\u827a",
type: a.type || "tvseries",
typeDescription: a.type || "tvseries",
imageUrl: a.imageUrl || "",
episodes: (a.episodes || []).map(function (ep, epi) {
return { episodeId: mintEpisodeId(map, "iq:" + ep.episodeId), episodeNumber: String(extractEpisodeNumberFromTitle(ep.episodeTitle) || (epi + 1)), episodeTitle: "\u3010iqiyi\u3011" + ep.episodeTitle, url: ep.episodeId };
})
};
});
saveAnimeRegistry(animes);
return animes;
}).catch(function (e) {
console.log("[本地弹幕] 爱奇艺搜索失败: " + (e && e.message? e.message: e));
return null;
});
}

function mangoSearch(keyword) {
if (!mango) return Promise.resolve(null);
return mango.search(keyword).then(function (results) {
if (!results ||!results.length) return null;
var map = loadIdMap();
var amap = loadAnimeIdMap();
console.log("[本地弹幕] 芒果结果: " + results.map(function (x) { return x.animeTitle; }).join(" / "));
var animes = results.slice(0, 10).map(function (a) {
return {
__local: 1,
source: "imgo",
animeId: mintAnimeId(amap, a.animeId),
cleanTitle: a.animeTitle,
aliases: a.aliases || [],
animeTitle: a.animeTitle + "(" + (a.year || "N/A") + ")\u3010" + (a.type || "\u7535\u89c6\u5267") + "\u3011from " + "\u672c\u5730\u00b7\u8292\u679c",
type: a.type || "tvseries",
typeDescription: a.type || "tvseries",
imageUrl: a.imageUrl || "",
episodes: (a.episodes || []).map(function (ep, epi) {
return { episodeId: mintEpisodeId(map, "mg:" + ep.episodeId), episodeNumber: String(extractEpisodeNumberFromTitle(ep.episodeTitle) || (epi + 1)), episodeTitle: "\u3010imgo\u3011" + ep.episodeTitle, url: ep.episodeId };
})
};
});
saveAnimeRegistry(animes);
return animes;
}).catch(function (e) {
console.log("[本地弹幕] 芒果搜索失败: " + (e && e.message? e.message: e));
return null;
});
}

function relaySearch(keyword, epParam) {
var p = "/v2/search/episodes?anime=" + encodeURIComponent(keyword) + (epParam ? "&episode=" + encodeURIComponent(epParam) : "");
return fetchRelay(encodeURIComponent(p), 8000).then(function (j) {
if (j && j.success && j.animes && j.animes.length) {
j.animes.forEach(function (a) { a.animeTitle = "\u3010\u672c\u5730\u3011" + a.animeTitle;});
return j.animes;
}
return null;
}).catch(function () { return null;});
}

var REMOTE_KEY = "danmu_remote_ids_v1";
function loadRemoteIds() {
try { return JSON.parse($persistentStore.read(REMOTE_KEY) || "{}");} catch (e) { return {};}
}
function saveRemoteIds(animes, withEpisodes) {
var reg = loadRemoteIds();
reg.animes = reg.animes || {};
reg.episodes = reg.episodes || {};
animes.forEach(function (a) {
if (a.animeId) reg.animes[String(a.animeId)] = 1;
if (withEpisodes) (a.episodes || []).forEach(function (ep) { if (ep.episodeId) reg.episodes[String(ep.episodeId)] = 1; });
});
["animes", "episodes"].forEach(function (k) {
var ks = Object.keys(reg[k]);
while (ks.length > 3000) { delete reg[k][ks.shift()]; }
});
$persistentStore.write(JSON.stringify(reg), REMOTE_KEY);
}
function fetchServerSearch() {
return new Promise(function (resolve) {
if (!serverBase) { resolve(null); return; }
$httpClient.get({ url: serverBase + rest, timeout: 10000 }, function (err, resp, data) {
if (err || !data) { resolve(null); return; }
try {
var body = JSON.parse(data);
resolve(body && body.animes && body.animes.length ? body.animes : null);
} catch (e) { resolve(null); }
});
});
}

function filterEpisodesForParam(eps, epParam, anime) {
if (epParam === "movie") {
var td = String((anime && anime.typeDescription) || "");
if (/\u7535\u5f71|\u5267\u573a\u7248/.test(td)) return eps;
return eps.filter(function (ep) { return /movie|\u5267\u573a\u7248/i.test(ep.episodeTitle || ""); });
}
var target = parseInt(epParam, 10);
if (!target) return eps;
var byTitle = eps.filter(function (ep) { return extractEpisodeNumberFromTitle(ep.episodeTitle) === target; });
if (byTitle.length === 1) return byTitle;
return eps.filter(function (ep) { return parseInt(ep.episodeNumber, 10) === target; });
}

function doSearch(keyword, light, epParam) {
if (epParam) { doSearchLive(keyword, light, epParam); return; }
if (redisOn) {
redisGet("loon:s:" + (light ? "a:" : "e:") + keyword, 1200).then(function (raw) {
var hit = null;
if (raw) { try { var arr = JSON.parse(raw); if (arr && arr.length) hit = arr; } catch (e) {} }
if (hit) {
var remoteItems = hit.filter(function (a) { return !a.__local; });
if (remoteItems.length) saveRemoteIds(remoteItems, !light);
console.log("[本地弹幕] 搜索命中云缓存: " + keyword);
emitSearch(hit, "云缓存", light);
return;
}
doSearchLive(keyword, light, epParam);
});
return;
}
doSearchLive(keyword, light, epParam);
}
function doSearchLive(keyword, light, epParam) {
var slots = [null, null, null, null, null, null];
var searchDone = false;
var platNow = null;
var platPromise = new Promise(function (res) { try { resolveAutoPlatform(keyword, null, function (k) { res(k || null); }); } catch (e) { res(null); } });
platPromise.then(function (k) { platNow = k; });
function finishSearch() {
if (searchDone) return;
searchDone = true;
doFinishSearch(platNow);
}
function doFinishSearch(plat) {
var six = slots;
var localB = six[0], localT = six[1], localY = six[2], localQ = six[3], localM = six[4], remote = six[5];
var local = null;
if (localB || localT || localY || localQ || localM) {
var groups = [["bilibili", localB], ["tencent", localT], ["youku", localY], ["iqiyi", localQ], ["imgo", localM]];
if (plat) {
for (var gi = 0; gi < groups.length; gi++) {
if (groups[gi][0] === plat && groups[gi][1] && groups[gi][1].length) {
if (gi > 0) { var g0 = groups.splice(gi, 1)[0]; groups.unshift(g0); console.log("[本地弹幕] 搜索列表平台置顶: " + plat); }
break;
}
}
}
local = [];
groups.forEach(function (g) { if (g[1]) local = local.concat(g[1]); });
}
var hasInput = !!(local || remote);
var out = [];
if (hasInput) {
if (local) out = out.concat(local);
if (remote) { saveRemoteIds(remote, !light); out = out.concat(remote); }
if (epParam) {
out = out.map(function (a) {
if (!a.__local) return a;
var feps = filterEpisodesForParam(a.episodes || [], epParam, a);
if (!feps.length) return null;
var cp = {};
for (var kk in a) cp[kk] = a[kk];
cp.episodes = feps;
return cp;
}).filter(function (a) { return !!a; });
}
var label = (localB ? "bilibili" : "") + (localT ? (localB ? "+tencent" : "tencent") : "") + (localY ? ((localB || localT) ? "+youku" : "youku") : "") + (localQ ? ((localB || localT || localY) ? "+iqiyi" : "iqiyi") : "") + (localM ? ((localB || localT || localY || localQ) ? "+imgo" : "imgo") : "") + (remote ? (local ? "+server" : "server") : "");
if (redisOn && out.length && !epParam) {
redisSet("loon:s:" + (light ? "a:" : "e:") + keyword, JSON.stringify(out), 600, 2000).then(function () {
emitSearch(out, label || "server", light);
});
} else if (out.length) {
emitSearch(out, label || "server", light);
}
if (out.length) return;
}
relaySearch(keyword, epParam).then(function (animes2) {
if (animes2) { emitSearch(animes2, "弹弹play"); return;}
if (reqIsVirtual) { console.log("[本地弹幕] 本地与回源均无结果，返回空列表"); emptySearch(); return; }
console.log("[本地弹幕] 本地无结果，放行回源");
passThrough();
});
}
var KEY_IDX = { bilibili: 0, tencent: 1, youku: 2, iqiyi: 3, imgo: 4 };
var SRC_FN = [biliSearch, tencentSearch, youkuSearch, iqiyiSearch, mangoSearch];
var SRC_ON = [!!bili, !!tencent, !!youku, !!iqiyi, !!mango];
function runJobs(idxs, onDone) {
var pending = idxs.length;
if (!pending) { onDone(); return; }
idxs.forEach(function (ix) {
var job = ix === 5 ? (mergeOn ? fetchServerSearch() : Promise.resolve(null)) : SRC_FN[ix](keyword);
Promise.resolve(job).then(function (v) { slots[ix] = v; }, function () { slots[ix] = null; }).then(function () {
pending--;
if (pending === 0) onDone();
});
});
}
function platSurvivors(animes) {
if (!animes || !animes.length) return 0;
if (!epParam) return animes.length;
var n = 0;
animes.forEach(function (a) { if (filterEpisodesForParam(a.episodes || [], epParam, a).length) n++; });
return n;
}
Promise.race([platPromise, new Promise(function (r) { setTimeout(function () { r(null); }, 1500); })]).then(function (plat) {
platNow = platNow || plat;
var pix = plat ? KEY_IDX[plat] : -1;
if (pix === undefined || pix === null) pix = -1;
if (pix >= 0 && SRC_ON[pix]) {
runJobs([pix, 5], function () {
if (searchDone) return;
if (platSurvivors(slots[pix]) > 0) { console.log("[本地弹幕] 平台优先：仅查 " + plat + " 已出结果，跳过其余源"); finishSearch(); return; }
console.log("[本地弹幕] 平台优先未果，展开其余源");
runJobs([0, 1, 2, 3, 4].filter(function (ix) { return ix !== pix; }), finishSearch);
});
} else {
runJobs([0, 1, 2, 3, 4, 5], finishSearch);
}
});
setTimeout(function () {
if (!searchDone && slots.some(function (s) { return s && s.length; })) {
console.log("[本地弹幕] 搜索达 8 秒上限，先返回已有结果");
finishSearch();
}
}, 8000);
setTimeout(function () {
if (!searchDone) {
console.log("[本地弹幕] 搜索达 16 秒硬上限，结束等待");
finishSearch();
}
}, 16000);
}

var EPCACHE_KEY = "danmu_local_epcache_v1";
var EPCACHE_MAX = 1;
var EPCACHE_TTL = 24 * 3600 * 1000;
function loadEpCache() {
try { return JSON.parse($persistentStore.read(EPCACHE_KEY) || "{}"); } catch (e) { return {}; }
}
function getLocalEpCache(key) {
var c = loadEpCache();
var e = (c.items || {})[key];
if (!e || !e.data) return null;
if (!e.t || Date.now() - e.t > EPCACHE_TTL) {
if (c.items) delete c.items[key];
c.order = (c.order || []).filter(function (k) { return k !== key; });
try { $persistentStore.write(JSON.stringify(c), EPCACHE_KEY); } catch (err) {}
return null;
}
c.order = (c.order || []).filter(function (k) { return k !== key; });
c.order.push(key);
try { $persistentStore.write(JSON.stringify(c), EPCACHE_KEY); } catch (err) {}
return e.data;
}
function setLocalEpCache(key, comments) {
if (!comments || !comments.length || comments.length > 20000) return;
var c = loadEpCache();
c.items = c.items || {};
c.order = c.order || [];
c.items[key] = { t: Date.now(), data: comments };
c.order = c.order.filter(function (k) { return k !== key; });
c.order.push(key);
while (c.order.length > EPCACHE_MAX) { var old = c.order.shift(); delete c.items[old]; }
try { $persistentStore.write(JSON.stringify(c), EPCACHE_KEY); } catch (err) {}
}

var mSearch = rest.match(/^\/api\/v2\/search\/episodes\?(.+)$/);
  var mSearchAnime = rest.match(/^\/api\/v2\/search\/anime\?(.+)$/);
var mComment = rest.match(/^\/api\/v2\/comment\/(\d+)/);
var mMatch = rest.match(/^\/api\/v2\/match/);
var mBangumi = rest.match(/^\/api\/v2\/bangumi\/([0-9A-Za-z]+)/);

if (mSearch || mSearchAnime) {
var qs = (mSearch || mSearchAnime)[1];
var kw = "";
var epParam = "";
qs.split("&").forEach(function (kv) {
var p = kv.split("=");
if (p[0] === "anime" || p[0] === "keyword") kw = decodeURIComponent(p.slice(1).join("=") || "");
if (p[0] === "episode") epParam = decodeURIComponent(p.slice(1).join("=") || "");
});
kw = kw.replace(/\u3010\u672c\u5730\u3011/g, "")
  .replace(/\((?:19|20)\d{2}\)|\(N\/A\)/g, "")
  .replace(/\u3010[^\u3011]*\u3011\s*from\s+\S+\s*$/i, "")
  .replace(/\s*from\s+\S+\s*$/i, "")
  .trim();
if (!kw) { if (reqIsVirtual) emptySearch(); else passThrough(); return;}
doSearch(kw, !!mSearchAnime, mSearch ? epParam : "");
return;
}

if (mComment) {
var numId = mComment[1];
var remoteIds = loadRemoteIds();
if (remoteIds.episodes && remoteIds.episodes[numId]) { if (reqIsVirtual) { fetchServerComment(numId); } else passThrough(); return;}
var map = loadIdMap();
var localEp = map[numId];
var rawEp = localEp;
if (localEp) {
var src = null, srcName = "";
if (localEp.indexOf("ss") === 0) { src = bili; srcName = "B站"; }
else if (localEp.indexOf("yk:") === 0) { src = youku; localEp = localEp.slice(3); srcName = "优酷"; }
else if (localEp.indexOf("tx:") === 0) { src = tencent; localEp = localEp.slice(3); srcName = "腾讯"; }
else if (localEp.indexOf("iq:") === 0) { src = iqiyi; localEp = localEp.slice(3); srcName = "爱奇艺"; }
else if (localEp.indexOf("mg:") === 0) { src = mango; localEp = localEp.slice(3); srcName = "芒果"; }
else if (localEp.indexOf("|") > 0) { src = tencent; srcName = "腾讯"; }
if (!src) { if (reqIsVirtual) emptyComments(); else passThrough(); return; }
var commentCacheKey = "loon:c:" + danmuLimitRaw + ":" + rawEp;
var fetchLocalComments = function () {
src.getComments(localEp).then(function (list) {
var comments = mapDanmuComments(list);
if (!comments.length && serverBase) {
var ctx = loadMatchCtx(numId);
if (ctx && ctx.t) {
var pad2 = function (n) { return (n < 10 ? "0" : "") + n; };
var fn = ctx.t + (ctx.y ? " (" + ctx.y + ")" : "") + (ctx.e !== null && ctx.e !== undefined ? " S" + pad2(ctx.s || 1) + "E" + pad2(ctx.e) : "");
console.log("[本地弹幕] 本地弹幕为空，回源补取: " + fn);
serverPostJson("/api/v2/match", { fileName: fn, matchMode: "hashAndFileName" }).then(function (j) {
var rid = j && j.isMatched && j.matches && j.matches.length ? j.matches[0].episodeId : null;
if (!rid) { emptyComments(); return; }
serverGetJson("/api/v2/comment/" + rid + "?from=0&withRelated=true&chConvert=0").then(function (cj) {
if (cj && cj.comments && cj.comments.length) { console.log("[本地弹幕] 回源补取弹幕 " + (cj.count || cj.comments.length) + " 条"); doneJSON({ errorCode: 0, success: true, errorMessage: "", count: cj.count || cj.comments.length, comments: cj.comments }); }
else emptyComments();
});
});
return;
}
}
setLocalEpCache(commentCacheKey, comments);
var cloudJson = (redisOn && comments.length && comments.length <= 20000) ? JSON.stringify(comments) : null;
var served = processDanmuStyle(comments);
comments = null; list = null;
console.log("[本地弹幕] " + srcName + "弹幕返回 " + served.length + " 条" + (srcName === "B站" ? "（凭据: " + (biliCookie && biliAccessKey ? "cookie+access_key" : biliCookie ? "cookie" : biliAccessKey ? "access_key" : "无") + "）" : ""));
var respond = function () { doneJSON({ errorCode: 0, success: true, errorMessage: "", count: served.length, comments: served}); };
if (cloudJson) {
Promise.race([redisSet(commentCacheKey, cloudJson, 86400, 2500), new Promise(function (r) { setTimeout(r, 800); })]).then(respond);
} else {
respond();
}
}).catch(function (e) {
console.log("[本地弹幕] 本地弹幕失败: " + (e && e.message? e.message: e));
if (reqIsVirtual) emptyComments(); else passThrough();
});
};
var localCached = null;
try { var lc = getLocalEpCache(commentCacheKey); if (lc && lc.length) localCached = lc; } catch (e) {}
if (localCached) {
console.log("[本地弹幕] " + srcName + "弹幕命中本地缓存 " + localCached.length + " 条");
var servedL = processDanmuStyle(localCached);
doneJSON({ errorCode: 0, success: true, errorMessage: "", count: servedL.length, comments: servedL });
return;
}
if (redisOn) {
redisGet(commentCacheKey, 1200).then(function (raw) {
var hit = null;
if (raw) { try { var arr = JSON.parse(raw); if (arr && arr.length) hit = arr; } catch (e) {} }
if (hit) {
console.log("[本地弹幕] " + srcName + "弹幕命中云缓存 " + hit.length + " 条");
setLocalEpCache(commentCacheKey, hit);
var servedR = processDanmuStyle(hit);
doneJSON({ errorCode: 0, success: true, errorMessage: "", count: servedR.length, comments: servedR });
return;
}
fetchLocalComments();
});
} else fetchLocalComments();
return;
}
// 不是本地 ID：试弹弹play 中转（阶段一通道），失败放行
var cpath = "/v2/comment/" + numId + "?from=0&withRelated=true&chConvert=0";
fetchRelay(encodeURIComponent(cpath), 8000).then(function (j) {
if (j && j.success && j.comments) {
doneJSON({ errorCode: 0, success: true, errorMessage: "", count: j.count || j.comments.length, comments: j.comments});
} else if (reqIsVirtual) fetchServerComment(numId);
else passThrough();
}).catch(function () { if (reqIsVirtual) fetchServerComment(numId); else passThrough(); });
return;
}

if (mBangumi) {
var reg = loadAnimeRegistry();
var entry = reg[mBangumi[1]];
if (entry && entry.episodes && entry.episodes.length) {
var aidNum = parseInt(mBangumi[1], 10);
var aid = aidNum ? aidNum : mBangumi[1];
console.log("[本地弹幕] 本地 bangumi: " + entry.animeTitle + " 共" + entry.episodes.length + "集");
doneJSON({
errorCode: 0, success: true, errorMessage: "",
bangumi: {
animeId: aid, bangumiId: mBangumi[1], animeTitle: entry.animeTitle,
imageUrl: entry.imageUrl || "", isOnAir: true, airDay: 1, isFavorited: false, rating: 0,
type: entry.type, typeDescription: entry.typeDescription,
seasons: [{ id: "season-" + aid, airDate: "", name: "Season 1", episodeCount: entry.episodes.length }],
episodes: entry.episodes.map(function (ep, i) {
return { seasonId: "season-" + aid, episodeId: ep.episodeId, episodeTitle: ep.episodeTitle, episodeNumber: String(i + 1), airDate: "", url: ep.url || "" };
})
}
});
} else if (reqIsVirtual) {
serverGetJson(rest).then(function (j) {
if (j && (j.bangumi || j.success)) doneJSON(j);
else doneJSON({ errorCode: 0, success: false, errorMessage: "not found", bangumi: null });
});
} else passThrough();
return;
}

if (mMatch) {
var body = {};
try { body = JSON.parse($request.body || "{}");} catch (e) { body = {};}
var rawName = body.fileName || body.animeTitle || "";
var pf = parseFileName(rawName);
var parsed = extractTitleSeasonEpisode(pf.cleanFileName);
var title = parsed.title;
if (!title) { if (reqIsVirtual) doneJSON({ errorCode: 0, success: true, errorMessage: "", isMatched: false, matches: [] }); else passThrough(); return; }
var SEARCHERS = { bilibili: biliSearch, tencent: tencentSearch, youku: youkuSearch, iqiyi: iqiyiSearch, imgo: mangoSearch };
var ALL_KEYS = ["bilibili", "tencent", "youku", "iqiyi", "imgo"];
function platformKey(p) {
if (!p) return null;
if (/bilibili|bili|哔哩/i.test(p)) return "bilibili";
if (/qq|tencent|腾讯/i.test(p)) return "tencent";
if (/youku|优酷/i.test(p)) return "youku";
if (/iqiyi|爱奇艺/i.test(p)) return "iqiyi";
if (/imgo|mgtv|芒果/i.test(p)) return "imgo";
return null;
}
var hintKey = platformKey(pf.preferredPlatform);
function relayMatch() {
if (!serverBase) { console.log("[本地弹幕] 本地未命中且无回源，返回未匹配"); doneJSON({ errorCode: 0, success: true, errorMessage: "", isMatched: false, matches: [] }); return; }
console.log("[本地弹幕] 本地未命中，代取回源匹配: " + serverBase);
serverPostJson("/api/v2/match", body).then(function (j) {
if (j && j.success) {
if (j.isMatched && j.matches && j.matches.length) {
saveRemoteIds(j.matches.map(function (mm) { return { animeId: mm.animeId, episodes: [{ episodeId: mm.episodeId }] }; }), true);
console.log("[本地弹幕] 回源匹配命中: " + (j.matches[0].animeTitle || ""));
}
doneJSON(j);
} else {
doneJSON({ errorCode: 0, success: true, errorMessage: "", isMatched: false, matches: [] });
}
});
}
function matchMiss() {
if (reqIsVirtual) relayMatch();
else { console.log("[本地弹幕] 本地核心匹配未命中，放行回源"); passThrough(); }
}
if (pf.preferredPlatform && !hintKey) { if (reqIsVirtual) relayMatch(); else passThrough(); return; }
function collectSearches(keys, cb) {
var res = keys.map(function () { return null; });
var doneFlags = keys.map(function () { return false; });
var settled = false;
function finish() {
if (settled) return;
settled = true;
var out = [];
res.forEach(function (r) { if (r) out = out.concat(r); });
cb(out);
}
keys.forEach(function (k, ix) {
Promise.resolve(SEARCHERS[k](title)).then(function (r) { res[ix] = r; doneFlags[ix] = true; if (doneFlags.every(Boolean)) finish(); }).catch(function () { doneFlags[ix] = true; if (doneFlags.every(Boolean)) finish(); });
});
setTimeout(function () { if (!settled) { console.log("[本地弹幕] 匹配 10 秒到时，结束本轮搜索"); finish(); } }, 10000);
}
function tryMatchWith(animes, cb) {
var cleanAnimes = animes || [];
var savedTitles = cleanAnimes.map(function (a) { var t = a.animeTitle; a.animeTitle = a.cleanTitle || String(a.animeTitle || ""); return t; });
var res = matchAniAndEpCore(parsed.season, parsed.episode, parsed.year, cleanAnimes, title);
cleanAnimes.forEach(function (a, i) { a.animeTitle = savedTitles[i]; });
savedTitles = null;
if (!res) { cb(false); return; }
var hit = res.anime, ep = res.episode;
console.log("[本地弹幕] 本地匹配(danmu_api逻辑): " + hit.animeTitle + " -> " + ep.episodeTitle);
saveMatchCtx(ep.episodeId, title, parsed.year, parsed.season, parsed.episode);
doneJSON({
errorCode: 0, success: true, errorMessage: "", isMatched: true,
matches: [{
episodeId: ep.episodeId, animeId: hit.animeId,
animeTitle: (function () { var full = (animes || []).filter(function (x) { return x.animeId === hit.animeId; })[0]; return full ? full.animeTitle : hit.animeTitle; })(), episodeTitle: ep.episodeTitle,
type: hit.type, typeDescription: hit.typeDescription, shift: 0, imageUrl: hit.imageUrl || "", url: ep.url || ""
}]
});
cb(true);
}
function attemptKeys(keys, next) {
collectSearches(keys, function (animes) {
tryMatchWith(animes, function (ok) { if (!ok) next(); });
});
}
function startMatch(hk) {
if (hk) {
attemptKeys([hk], function () {
attemptKeys(ALL_KEYS.filter(function (k) { return k !== hk; }), matchMiss);
});
} else {
attemptKeys(ALL_KEYS, matchMiss);
}
}
function mediaRefPlatform(cb) {
if (!mediaRefKey) return cb(null);
var done=false; function fin(v){ if(!done){done=true;cb(v);} }
setTimeout(function(){fin(null);},6000);
var isMovie = parsed.episode === null || parsed.episode === undefined;
var refP = tmdbToken ? lookupTMDB(title, parsed.year).then(function(r){return r.tmdbId?[{tmdb:{type:isMovie?"MEDIA_TYPE_MOVIE":"MEDIA_TYPE_TV",id:r.tmdbId}}]:mediaRefSearchRefs(title,parsed.year,isMovie);}) : mediaRefSearchRefs(title,parsed.year,isMovie);
refP.then(function(refs){
if(!refs||!refs.length)return fin(null);
(function tryRef(ix){
if(ix>=refs.length)return fin(null);
mediaRefGetMedia(refs[ix],isMovie?null:parsed.season).then(function(doc){
var keys=[];
((doc&&doc.associations)||[]).forEach(function(a){ if(a.status==="ASSOCIATION_STATUS_CONFIRMED"&&ALL_KEYS.indexOf(a.namespace)>=0&&keys.indexOf(a.namespace)<0)keys.push(a.namespace); });
if(keys.length){console.log("[本地弹幕] MediaRef 平台识别: "+title+" -> "+keys.join(","));return fin(keys[0]);}
tryRef(ix+1);
}).catch(function(){tryRef(ix+1);});
})(0);
}).catch(function(){fin(null);});
}
if (hintKey) {
console.log("[本地弹幕] 匹配平台提示: " + pf.preferredPlatform + " -> 先查 " + hintKey);
startMatch(hintKey);
} else {
mediaRefPlatform(function (mk) {
if (mk) startMatch(mk);
else resolveAutoPlatform(title, parsed.year, function (ak) { startMatch(ak); });
});
}
return;
}

passThrough();
})();
