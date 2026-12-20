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
// ---- Brotli 纯 JS 解压（brotli@1.3.1 dec/，Apache-2.0；dictionary.bin 为压缩版字典，加载时自解压）----
function __brotliBase64ToBytes(b64) {
  var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
  var str = ''; var buffer = 0, bits = 0;
  for (var i = 0; i < b64.length; i++) { var c = b64.charAt(i); if (c === '=') break; var val = chars.indexOf(c); buffer = (buffer << 6) | val; bits += 6; if (bits >= 8) { bits -= 8; str += String.fromCharCode((buffer >> bits) & 0xFF); } }
  var len = str.length; var bytes = new Uint8Array(len); for (var j = 0; j < len; j++) bytes[j] = str.charCodeAt(j); return bytes;
}
var __brotliModules = {};
function __brotliDefine(id, fn) { __brotliModules[id] = { fn: fn, exports: {}, loaded: false }; }
function __brotliRequire(id) {
  if (id === 'base64-js') return { toByteArray: __brotliBase64ToBytes };
  if (id === 'fs') return {};
  var m = __brotliModules[id]; if (!m) throw new Error('brotli module not found: ' + id);
  if (!m.loaded) { m.loaded = true; m.fn(m, m.exports, __brotliRequire); }
  return m.exports;
}
__brotliDefine('./decode', function(module, exports, require) {
/* Copyright 2013 Google Inc. All Rights Reserved.

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

   http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
*/

var BrotliInput = require('./streams').BrotliInput;
var BrotliOutput = require('./streams').BrotliOutput;
var BrotliBitReader = require('./bit_reader');
var BrotliDictionary = require('./dictionary');
var HuffmanCode = require('./huffman').HuffmanCode;
var BrotliBuildHuffmanTable = require('./huffman').BrotliBuildHuffmanTable;
var Context = require('./context');
var Prefix = require('./prefix');
var Transform = require('./transform');

const kDefaultCodeLength = 8;
const kCodeLengthRepeatCode = 16;
const kNumLiteralCodes = 256;
const kNumInsertAndCopyCodes = 704;
const kNumBlockLengthCodes = 26;
const kLiteralContextBits = 6;
const kDistanceContextBits = 2;

const HUFFMAN_TABLE_BITS = 8;
const HUFFMAN_TABLE_MASK = 0xff;
/* Maximum possible Huffman table size for an alphabet size of 704, max code
 * length 15 and root table bits 8. */
const HUFFMAN_MAX_TABLE_SIZE = 1080;

const CODE_LENGTH_CODES = 18;
const kCodeLengthCodeOrder = new Uint8Array([
  1, 2, 3, 4, 0, 5, 17, 6, 16, 7, 8, 9, 10, 11, 12, 13, 14, 15,
]);

const NUM_DISTANCE_SHORT_CODES = 16;
const kDistanceShortCodeIndexOffset = new Uint8Array([
  3, 2, 1, 0, 3, 3, 3, 3, 3, 3, 2, 2, 2, 2, 2, 2
]);

const kDistanceShortCodeValueOffset = new Int8Array([
  0, 0, 0, 0, -1, 1, -2, 2, -3, 3, -1, 1, -2, 2, -3, 3
]);

const kMaxHuffmanTableSize = new Uint16Array([
  256, 402, 436, 468, 500, 534, 566, 598, 630, 662, 694, 726, 758, 790, 822,
  854, 886, 920, 952, 984, 1016, 1048, 1080
]);

function DecodeWindowBits(br) {
  var n;
  if (br.readBits(1) === 0) {
    return 16;
  }
  
  n = br.readBits(3);
  if (n > 0) {
    return 17 + n;
  }
  
  n = br.readBits(3);
  if (n > 0) {
    return 8 + n;
  }
  
  return 17;
}

/* Decodes a number in the range [0..255], by reading 1 - 11 bits. */
function DecodeVarLenUint8(br) {
  if (br.readBits(1)) {
    var nbits = br.readBits(3);
    if (nbits === 0) {
      return 1;
    } else {
      return br.readBits(nbits) + (1 << nbits);
    }
  }
  return 0;
}

function MetaBlockLength() {
  this.meta_block_length = 0;
  this.input_end = 0;
  this.is_uncompressed = 0;
  this.is_metadata = false;
}

function DecodeMetaBlockLength(br) {
  var out = new MetaBlockLength;  
  var size_nibbles;
  var size_bytes;
  var i;
  
  out.input_end = br.readBits(1);
  if (out.input_end && br.readBits(1)) {
    return out;
  }
  
  size_nibbles = br.readBits(2) + 4;
  if (size_nibbles === 7) {
    out.is_metadata = true;
    
    if (br.readBits(1) !== 0)
      throw new Error('Invalid reserved bit');
    
    size_bytes = br.readBits(2);
    if (size_bytes === 0)
      return out;
    
    for (i = 0; i < size_bytes; i++) {
      var next_byte = br.readBits(8);
      if (i + 1 === size_bytes && size_bytes > 1 && next_byte === 0)
        throw new Error('Invalid size byte');
      
      out.meta_block_length |= next_byte << (i * 8);
    }
  } else {
    for (i = 0; i < size_nibbles; ++i) {
      var next_nibble = br.readBits(4);
      if (i + 1 === size_nibbles && size_nibbles > 4 && next_nibble === 0)
        throw new Error('Invalid size nibble');
      
      out.meta_block_length |= next_nibble << (i * 4);
    }
  }
  
  ++out.meta_block_length;
  
  if (!out.input_end && !out.is_metadata) {
    out.is_uncompressed = br.readBits(1);
  }
  
  return out;
}

/* Decodes the next Huffman code from bit-stream. */
function ReadSymbol(table, index, br) {
  var start_index = index;
  
  var nbits;
  br.fillBitWindow();
  index += (br.val_ >>> br.bit_pos_) & HUFFMAN_TABLE_MASK;
  nbits = table[index].bits - HUFFMAN_TABLE_BITS;
  if (nbits > 0) {
    br.bit_pos_ += HUFFMAN_TABLE_BITS;
    index += table[index].value;
    index += (br.val_ >>> br.bit_pos_) & ((1 << nbits) - 1);
  }
  br.bit_pos_ += table[index].bits;
  return table[index].value;
}

function ReadHuffmanCodeLengths(code_length_code_lengths, num_symbols, code_lengths, br) {
  var symbol = 0;
  var prev_code_len = kDefaultCodeLength;
  var repeat = 0;
  var repeat_code_len = 0;
  var space = 32768;
  
  var table = [];
  for (var i = 0; i < 32; i++)
    table.push(new HuffmanCode(0, 0));
  
  BrotliBuildHuffmanTable(table, 0, 5, code_length_code_lengths, CODE_LENGTH_CODES);

  while (symbol < num_symbols && space > 0) {
    var p = 0;
    var code_len;
    
    br.readMoreInput();
    br.fillBitWindow();
    p += (br.val_ >>> br.bit_pos_) & 31;
    br.bit_pos_ += table[p].bits;
    code_len = table[p].value & 0xff;
    if (code_len < kCodeLengthRepeatCode) {
      repeat = 0;
      code_lengths[symbol++] = code_len;
      if (code_len !== 0) {
        prev_code_len = code_len;
        space -= 32768 >> code_len;
      }
    } else {
      var extra_bits = code_len - 14;
      var old_repeat;
      var repeat_delta;
      var new_len = 0;
      if (code_len === kCodeLengthRepeatCode) {
        new_len = prev_code_len;
      }
      if (repeat_code_len !== new_len) {
        repeat = 0;
        repeat_code_len = new_len;
      }
      old_repeat = repeat;
      if (repeat > 0) {
        repeat -= 2;
        repeat <<= extra_bits;
      }
      repeat += br.readBits(extra_bits) + 3;
      repeat_delta = repeat - old_repeat;
      if (symbol + repeat_delta > num_symbols) {
        throw new Error('[ReadHuffmanCodeLengths] symbol + repeat_delta > num_symbols');
      }
      
      for (var x = 0; x < repeat_delta; x++)
        code_lengths[symbol + x] = repeat_code_len;
      
      symbol += repeat_delta;
      
      if (repeat_code_len !== 0) {
        space -= repeat_delta << (15 - repeat_code_len);
      }
    }
  }
  if (space !== 0) {
    throw new Error("[ReadHuffmanCodeLengths] space = " + space);
  }
  
  for (; symbol < num_symbols; symbol++)
    code_lengths[symbol] = 0;
}

function ReadHuffmanCode(alphabet_size, tables, table, br) {
  var table_size = 0;
  var simple_code_or_skip;
  var code_lengths = new Uint8Array(alphabet_size);
  
  br.readMoreInput();
  
  /* simple_code_or_skip is used as follows:
     1 for simple code;
     0 for no skipping, 2 skips 2 code lengths, 3 skips 3 code lengths */
  simple_code_or_skip = br.readBits(2);
  if (simple_code_or_skip === 1) {
    /* Read symbols, codes & code lengths directly. */
    var i;
    var max_bits_counter = alphabet_size - 1;
    var max_bits = 0;
    var symbols = new Int32Array(4);
    var num_symbols = br.readBits(2) + 1;
    while (max_bits_counter) {
      max_bits_counter >>= 1;
      ++max_bits;
    }

    for (i = 0; i < num_symbols; ++i) {
      symbols[i] = br.readBits(max_bits) % alphabet_size;
      code_lengths[symbols[i]] = 2;
    }
    code_lengths[symbols[0]] = 1;
    switch (num_symbols) {
      case 1:
        break;
      case 3:
        if ((symbols[0] === symbols[1]) ||
            (symbols[0] === symbols[2]) ||
            (symbols[1] === symbols[2])) {
          throw new Error('[ReadHuffmanCode] invalid symbols');
        }
        break;
      case 2:
        if (symbols[0] === symbols[1]) {
          throw new Error('[ReadHuffmanCode] invalid symbols');
        }
        
        code_lengths[symbols[1]] = 1;
        break;
      case 4:
        if ((symbols[0] === symbols[1]) ||
            (symbols[0] === symbols[2]) ||
            (symbols[0] === symbols[3]) ||
            (symbols[1] === symbols[2]) ||
            (symbols[1] === symbols[3]) ||
            (symbols[2] === symbols[3])) {
          throw new Error('[ReadHuffmanCode] invalid symbols');
        }
        
        if (br.readBits(1)) {
          code_lengths[symbols[2]] = 3;
          code_lengths[symbols[3]] = 3;
        } else {
          code_lengths[symbols[0]] = 2;
        }
        break;
    }
  } else {  /* Decode Huffman-coded code lengths. */
    var i;
    var code_length_code_lengths = new Uint8Array(CODE_LENGTH_CODES);
    var space = 32;
    var num_codes = 0;
    /* Static Huffman code for the code length code lengths */
    var huff = [
      new HuffmanCode(2, 0), new HuffmanCode(2, 4), new HuffmanCode(2, 3), new HuffmanCode(3, 2), 
      new HuffmanCode(2, 0), new HuffmanCode(2, 4), new HuffmanCode(2, 3), new HuffmanCode(4, 1),
      new HuffmanCode(2, 0), new HuffmanCode(2, 4), new HuffmanCode(2, 3), new HuffmanCode(3, 2), 
      new HuffmanCode(2, 0), new HuffmanCode(2, 4), new HuffmanCode(2, 3), new HuffmanCode(4, 5)
    ];
    for (i = simple_code_or_skip; i < CODE_LENGTH_CODES && space > 0; ++i) {
      var code_len_idx = kCodeLengthCodeOrder[i];
      var p = 0;
      var v;
      br.fillBitWindow();
      p += (br.val_ >>> br.bit_pos_) & 15;
      br.bit_pos_ += huff[p].bits;
      v = huff[p].value;
      code_length_code_lengths[code_len_idx] = v;
      if (v !== 0) {
        space -= (32 >> v);
        ++num_codes;
      }
    }
    
    if (!(num_codes === 1 || space === 0))
      throw new Error('[ReadHuffmanCode] invalid num_codes or space');
    
    ReadHuffmanCodeLengths(code_length_code_lengths, alphabet_size, code_lengths, br);
  }
  
  table_size = BrotliBuildHuffmanTable(tables, table, HUFFMAN_TABLE_BITS, code_lengths, alphabet_size);
  
  if (table_size === 0) {
    throw new Error("[ReadHuffmanCode] BuildHuffmanTable failed: ");
  }
  
  return table_size;
}

function ReadBlockLength(table, index, br) {
  var code;
  var nbits;
  code = ReadSymbol(table, index, br);
  nbits = Prefix.kBlockLengthPrefixCode[code].nbits;
  return Prefix.kBlockLengthPrefixCode[code].offset + br.readBits(nbits);
}

function TranslateShortCodes(code, ringbuffer, index) {
  var val;
  if (code < NUM_DISTANCE_SHORT_CODES) {
    index += kDistanceShortCodeIndexOffset[code];
    index &= 3;
    val = ringbuffer[index] + kDistanceShortCodeValueOffset[code];
  } else {
    val = code - NUM_DISTANCE_SHORT_CODES + 1;
  }
  return val;
}

function MoveToFront(v, index) {
  var value = v[index];
  var i = index;
  for (; i; --i) v[i] = v[i - 1];
  v[0] = value;
}

function InverseMoveToFrontTransform(v, v_len) {
  var mtf = new Uint8Array(256);
  var i;
  for (i = 0; i < 256; ++i) {
    mtf[i] = i;
  }
  for (i = 0; i < v_len; ++i) {
    var index = v[i];
    v[i] = mtf[index];
    if (index) MoveToFront(mtf, index);
  }
}

/* Contains a collection of huffman trees with the same alphabet size. */
function HuffmanTreeGroup(alphabet_size, num_htrees) {
  this.alphabet_size = alphabet_size;
  this.num_htrees = num_htrees;
  this.codes = new Array(num_htrees + num_htrees * kMaxHuffmanTableSize[(alphabet_size + 31) >>> 5]);  
  this.htrees = new Uint32Array(num_htrees);
}

HuffmanTreeGroup.prototype.decode = function(br) {
  var i;
  var table_size;
  var next = 0;
  for (i = 0; i < this.num_htrees; ++i) {
    this.htrees[i] = next;
    table_size = ReadHuffmanCode(this.alphabet_size, this.codes, next, br);
    next += table_size;
  }
};

function DecodeContextMap(context_map_size, br) {
  var out = { num_htrees: null, context_map: null };
  var use_rle_for_zeros;
  var max_run_length_prefix = 0;
  var table;
  var i;
  
  br.readMoreInput();
  var num_htrees = out.num_htrees = DecodeVarLenUint8(br) + 1;

  var context_map = out.context_map = new Uint8Array(context_map_size);
  if (num_htrees <= 1) {
    return out;
  }

  use_rle_for_zeros = br.readBits(1);
  if (use_rle_for_zeros) {
    max_run_length_prefix = br.readBits(4) + 1;
  }
  
  table = [];
  for (i = 0; i < HUFFMAN_MAX_TABLE_SIZE; i++) {
    table[i] = new HuffmanCode(0, 0);
  }
  
  ReadHuffmanCode(num_htrees + max_run_length_prefix, table, 0, br);
  
  for (i = 0; i < context_map_size;) {
    var code;

    br.readMoreInput();
    code = ReadSymbol(table, 0, br);
    if (code === 0) {
      context_map[i] = 0;
      ++i;
    } else if (code <= max_run_length_prefix) {
      var reps = 1 + (1 << code) + br.readBits(code);
      while (--reps) {
        if (i >= context_map_size) {
          throw new Error("[DecodeContextMap] i >= context_map_size");
        }
        context_map[i] = 0;
        ++i;
      }
    } else {
      context_map[i] = code - max_run_length_prefix;
      ++i;
    }
  }
  if (br.readBits(1)) {
    InverseMoveToFrontTransform(context_map, context_map_size);
  }
  
  return out;
}

function DecodeBlockType(max_block_type, trees, tree_type, block_types, ringbuffers, indexes, br) {
  var ringbuffer = tree_type * 2;
  var index = tree_type;
  var type_code = ReadSymbol(trees, tree_type * HUFFMAN_MAX_TABLE_SIZE, br);
  var block_type;
  if (type_code === 0) {
    block_type = ringbuffers[ringbuffer + (indexes[index] & 1)];
  } else if (type_code === 1) {
    block_type = ringbuffers[ringbuffer + ((indexes[index] - 1) & 1)] + 1;
  } else {
    block_type = type_code - 2;
  }
  if (block_type >= max_block_type) {
    block_type -= max_block_type;
  }
  block_types[tree_type] = block_type;
  ringbuffers[ringbuffer + (indexes[index] & 1)] = block_type;
  ++indexes[index];
}

function CopyUncompressedBlockToOutput(output, len, pos, ringbuffer, ringbuffer_mask, br) {
  var rb_size = ringbuffer_mask + 1;
  var rb_pos = pos & ringbuffer_mask;
  var br_pos = br.pos_ & BrotliBitReader.IBUF_MASK;
  var nbytes;

  /* For short lengths copy byte-by-byte */
  if (len < 8 || br.bit_pos_ + (len << 3) < br.bit_end_pos_) {
    while (len-- > 0) {
      br.readMoreInput();
      ringbuffer[rb_pos++] = br.readBits(8);
      if (rb_pos === rb_size) {
        output.write(ringbuffer, rb_size);
        rb_pos = 0;
      }
    }
    return;
  }

  if (br.bit_end_pos_ < 32) {
    throw new Error('[CopyUncompressedBlockToOutput] br.bit_end_pos_ < 32');
  }

  /* Copy remaining 0-4 bytes from br.val_ to ringbuffer. */
  while (br.bit_pos_ < 32) {
    ringbuffer[rb_pos] = (br.val_ >>> br.bit_pos_);
    br.bit_pos_ += 8;
    ++rb_pos;
    --len;
  }

  /* Copy remaining bytes from br.buf_ to ringbuffer. */
  nbytes = (br.bit_end_pos_ - br.bit_pos_) >> 3;
  if (br_pos + nbytes > BrotliBitReader.IBUF_MASK) {
    var tail = BrotliBitReader.IBUF_MASK + 1 - br_pos;
    for (var x = 0; x < tail; x++)
      ringbuffer[rb_pos + x] = br.buf_[br_pos + x];
    
    nbytes -= tail;
    rb_pos += tail;
    len -= tail;
    br_pos = 0;
  }

  for (var x = 0; x < nbytes; x++)
    ringbuffer[rb_pos + x] = br.buf_[br_pos + x];
  
  rb_pos += nbytes;
  len -= nbytes;

  /* If we wrote past the logical end of the ringbuffer, copy the tail of the
     ringbuffer to its beginning and flush the ringbuffer to the output. */
  if (rb_pos >= rb_size) {
    output.write(ringbuffer, rb_size);
    rb_pos -= rb_size;    
    for (var x = 0; x < rb_pos; x++)
      ringbuffer[x] = ringbuffer[rb_size + x];
  }

  /* If we have more to copy than the remaining size of the ringbuffer, then we
     first fill the ringbuffer from the input and then flush the ringbuffer to
     the output */
  while (rb_pos + len >= rb_size) {
    nbytes = rb_size - rb_pos;
    if (br.input_.read(ringbuffer, rb_pos, nbytes) < nbytes) {
      throw new Error('[CopyUncompressedBlockToOutput] not enough bytes');
    }
    output.write(ringbuffer, rb_size);
    len -= nbytes;
    rb_pos = 0;
  }

  /* Copy straight from the input onto the ringbuffer. The ringbuffer will be
     flushed to the output at a later time. */
  if (br.input_.read(ringbuffer, rb_pos, len) < len) {
    throw new Error('[CopyUncompressedBlockToOutput] not enough bytes');
  }

  /* Restore the state of the bit reader. */
  br.reset();
}

/* Advances the bit reader position to the next byte boundary and verifies
   that any skipped bits are set to zero. */
function JumpToByteBoundary(br) {
  var new_bit_pos = (br.bit_pos_ + 7) & ~7;
  var pad_bits = br.readBits(new_bit_pos - br.bit_pos_);
  return pad_bits == 0;
}

function BrotliDecompressedSize(buffer) {
  var input = new BrotliInput(buffer);
  var br = new BrotliBitReader(input);
  DecodeWindowBits(br);
  var out = DecodeMetaBlockLength(br);
  return out.meta_block_length;
}

exports.BrotliDecompressedSize = BrotliDecompressedSize;

function BrotliDecompressBuffer(buffer, output_size) {
  var input = new BrotliInput(buffer);
  
  if (output_size == null) {
    output_size = BrotliDecompressedSize(buffer);
  }
  
  var output_buffer = new Uint8Array(output_size);
  var output = new BrotliOutput(output_buffer);
  
  BrotliDecompress(input, output);
  
  if (output.pos < output.buffer.length) {
    output.buffer = output.buffer.subarray(0, output.pos);
  }
  
  return output.buffer;
}

exports.BrotliDecompressBuffer = BrotliDecompressBuffer;

function BrotliDecompress(input, output) {
  var i;
  var pos = 0;
  var input_end = 0;
  var window_bits = 0;
  var max_backward_distance;
  var max_distance = 0;
  var ringbuffer_size;
  var ringbuffer_mask;
  var ringbuffer;
  var ringbuffer_end;
  /* This ring buffer holds a few past copy distances that will be used by */
  /* some special distance codes. */
  var dist_rb = [ 16, 15, 11, 4 ];
  var dist_rb_idx = 0;
  /* The previous 2 bytes used for context. */
  var prev_byte1 = 0;
  var prev_byte2 = 0;
  var hgroup = [new HuffmanTreeGroup(0, 0), new HuffmanTreeGroup(0, 0), new HuffmanTreeGroup(0, 0)];
  var block_type_trees;
  var block_len_trees;
  var br;

  /* We need the slack region for the following reasons:
       - always doing two 8-byte copies for fast backward copying
       - transforms
       - flushing the input ringbuffer when decoding uncompressed blocks */
  const kRingBufferWriteAheadSlack = 128 + BrotliBitReader.READ_SIZE;

  br = new BrotliBitReader(input);

  /* Decode window size. */
  window_bits = DecodeWindowBits(br);
  max_backward_distance = (1 << window_bits) - 16;

  ringbuffer_size = 1 << window_bits;
  ringbuffer_mask = ringbuffer_size - 1;
  ringbuffer = new Uint8Array(ringbuffer_size + kRingBufferWriteAheadSlack + BrotliDictionary.maxDictionaryWordLength);
  ringbuffer_end = ringbuffer_size;

  block_type_trees = [];
  block_len_trees = [];
  for (var x = 0; x < 3 * HUFFMAN_MAX_TABLE_SIZE; x++) {
    block_type_trees[x] = new HuffmanCode(0, 0);
    block_len_trees[x] = new HuffmanCode(0, 0);
  }

  while (!input_end) {
    var meta_block_remaining_len = 0;
    var is_uncompressed;
    var block_length = [ 1 << 28, 1 << 28, 1 << 28 ];
    var block_type = [ 0 ];
    var num_block_types = [ 1, 1, 1 ];
    var block_type_rb = [ 0, 1, 0, 1, 0, 1 ];
    var block_type_rb_index = [ 0 ];
    var distance_postfix_bits;
    var num_direct_distance_codes;
    var distance_postfix_mask;
    var num_distance_codes;
    var context_map = null;
    var context_modes = null;
    var num_literal_htrees;
    var dist_context_map = null;
    var num_dist_htrees;
    var context_offset = 0;
    var context_map_slice = null;
    var literal_htree_index = 0;
    var dist_context_offset = 0;
    var dist_context_map_slice = null;
    var dist_htree_index = 0;
    var context_lookup_offset1 = 0;
    var context_lookup_offset2 = 0;
    var context_mode;
    var htree_command;

    for (i = 0; i < 3; ++i) {
      hgroup[i].codes = null;
      hgroup[i].htrees = null;
    }

    br.readMoreInput();
    
    var _out = DecodeMetaBlockLength(br);
    meta_block_remaining_len = _out.meta_block_length;
    if (pos + meta_block_remaining_len > output.buffer.length) {
      /* We need to grow the output buffer to fit the additional data. */
      var tmp = new Uint8Array( pos + meta_block_remaining_len );
      tmp.set( output.buffer );
      output.buffer = tmp;
    }    
    input_end = _out.input_end;
    is_uncompressed = _out.is_uncompressed;
    
    if (_out.is_metadata) {
      JumpToByteBoundary(br);
      
      for (; meta_block_remaining_len > 0; --meta_block_remaining_len) {
        br.readMoreInput();
        /* Read one byte and ignore it. */
        br.readBits(8);
      }
      
      continue;
    }
    
    if (meta_block_remaining_len === 0) {
      continue;
    }
    
    if (is_uncompressed) {
      br.bit_pos_ = (br.bit_pos_ + 7) & ~7;
      CopyUncompressedBlockToOutput(output, meta_block_remaining_len, pos,
                                    ringbuffer, ringbuffer_mask, br);
      pos += meta_block_remaining_len;
      continue;
    }
    
    for (i = 0; i < 3; ++i) {
      num_block_types[i] = DecodeVarLenUint8(br) + 1;
      if (num_block_types[i] >= 2) {
        ReadHuffmanCode(num_block_types[i] + 2, block_type_trees, i * HUFFMAN_MAX_TABLE_SIZE, br);
        ReadHuffmanCode(kNumBlockLengthCodes, block_len_trees, i * HUFFMAN_MAX_TABLE_SIZE, br);
        block_length[i] = ReadBlockLength(block_len_trees, i * HUFFMAN_MAX_TABLE_SIZE, br);
        block_type_rb_index[i] = 1;
      }
    }
    
    br.readMoreInput();
    
    distance_postfix_bits = br.readBits(2);
    num_direct_distance_codes = NUM_DISTANCE_SHORT_CODES + (br.readBits(4) << distance_postfix_bits);
    distance_postfix_mask = (1 << distance_postfix_bits) - 1;
    num_distance_codes = (num_direct_distance_codes + (48 << distance_postfix_bits));
    context_modes = new Uint8Array(num_block_types[0]);

    for (i = 0; i < num_block_types[0]; ++i) {
       br.readMoreInput();
       context_modes[i] = (br.readBits(2) << 1);
    }
    
    var _o1 = DecodeContextMap(num_block_types[0] << kLiteralContextBits, br);
    num_literal_htrees = _o1.num_htrees;
    context_map = _o1.context_map;
    
    var _o2 = DecodeContextMap(num_block_types[2] << kDistanceContextBits, br);
    num_dist_htrees = _o2.num_htrees;
    dist_context_map = _o2.context_map;
    
    hgroup[0] = new HuffmanTreeGroup(kNumLiteralCodes, num_literal_htrees);
    hgroup[1] = new HuffmanTreeGroup(kNumInsertAndCopyCodes, num_block_types[1]);
    hgroup[2] = new HuffmanTreeGroup(num_distance_codes, num_dist_htrees);

    for (i = 0; i < 3; ++i) {
      hgroup[i].decode(br);
    }

    context_map_slice = 0;
    dist_context_map_slice = 0;
    context_mode = context_modes[block_type[0]];
    context_lookup_offset1 = Context.lookupOffsets[context_mode];
    context_lookup_offset2 = Context.lookupOffsets[context_mode + 1];
    htree_command = hgroup[1].htrees[0];

    while (meta_block_remaining_len > 0) {
      var cmd_code;
      var range_idx;
      var insert_code;
      var copy_code;
      var insert_length;
      var copy_length;
      var distance_code;
      var distance;
      var context;
      var j;
      var copy_dst;

      br.readMoreInput();
      
      if (block_length[1] === 0) {
        DecodeBlockType(num_block_types[1],
                        block_type_trees, 1, block_type, block_type_rb,
                        block_type_rb_index, br);
        block_length[1] = ReadBlockLength(block_len_trees, HUFFMAN_MAX_TABLE_SIZE, br);
        htree_command = hgroup[1].htrees[block_type[1]];
      }
      --block_length[1];
      cmd_code = ReadSymbol(hgroup[1].codes, htree_command, br);
      range_idx = cmd_code >> 6;
      if (range_idx >= 2) {
        range_idx -= 2;
        distance_code = -1;
      } else {
        distance_code = 0;
      }
      insert_code = Prefix.kInsertRangeLut[range_idx] + ((cmd_code >> 3) & 7);
      copy_code = Prefix.kCopyRangeLut[range_idx] + (cmd_code & 7);
      insert_length = Prefix.kInsertLengthPrefixCode[insert_code].offset +
          br.readBits(Prefix.kInsertLengthPrefixCode[insert_code].nbits);
      copy_length = Prefix.kCopyLengthPrefixCode[copy_code].offset +
          br.readBits(Prefix.kCopyLengthPrefixCode[copy_code].nbits);
      prev_byte1 = ringbuffer[pos-1 & ringbuffer_mask];
      prev_byte2 = ringbuffer[pos-2 & ringbuffer_mask];
      for (j = 0; j < insert_length; ++j) {
        br.readMoreInput();

        if (block_length[0] === 0) {
          DecodeBlockType(num_block_types[0],
                          block_type_trees, 0, block_type, block_type_rb,
                          block_type_rb_index, br);
          block_length[0] = ReadBlockLength(block_len_trees, 0, br);
          context_offset = block_type[0] << kLiteralContextBits;
          context_map_slice = context_offset;
          context_mode = context_modes[block_type[0]];
          context_lookup_offset1 = Context.lookupOffsets[context_mode];
          context_lookup_offset2 = Context.lookupOffsets[context_mode + 1];
        }
        context = (Context.lookup[context_lookup_offset1 + prev_byte1] |
                   Context.lookup[context_lookup_offset2 + prev_byte2]);
        literal_htree_index = context_map[context_map_slice + context];
        --block_length[0];
        prev_byte2 = prev_byte1;
        prev_byte1 = ReadSymbol(hgroup[0].codes, hgroup[0].htrees[literal_htree_index], br);
        ringbuffer[pos & ringbuffer_mask] = prev_byte1;
        if ((pos & ringbuffer_mask) === ringbuffer_mask) {
          output.write(ringbuffer, ringbuffer_size);
        }
        ++pos;
      }
      meta_block_remaining_len -= insert_length;
      if (meta_block_remaining_len <= 0) break;

      if (distance_code < 0) {
        var context;
        
        br.readMoreInput();
        if (block_length[2] === 0) {
          DecodeBlockType(num_block_types[2],
                          block_type_trees, 2, block_type, block_type_rb,
                          block_type_rb_index, br);
          block_length[2] = ReadBlockLength(block_len_trees, 2 * HUFFMAN_MAX_TABLE_SIZE, br);
          dist_context_offset = block_type[2] << kDistanceContextBits;
          dist_context_map_slice = dist_context_offset;
        }
        --block_length[2];
        context = (copy_length > 4 ? 3 : copy_length - 2) & 0xff;
        dist_htree_index = dist_context_map[dist_context_map_slice + context];
        distance_code = ReadSymbol(hgroup[2].codes, hgroup[2].htrees[dist_htree_index], br);
        if (distance_code >= num_direct_distance_codes) {
          var nbits;
          var postfix;
          var offset;
          distance_code -= num_direct_distance_codes;
          postfix = distance_code & distance_postfix_mask;
          distance_code >>= distance_postfix_bits;
          nbits = (distance_code >> 1) + 1;
          offset = ((2 + (distance_code & 1)) << nbits) - 4;
          distance_code = num_direct_distance_codes +
              ((offset + br.readBits(nbits)) <<
               distance_postfix_bits) + postfix;
        }
      }

      /* Convert the distance code to the actual distance by possibly looking */
      /* up past distnaces from the ringbuffer. */
      distance = TranslateShortCodes(distance_code, dist_rb, dist_rb_idx);
      if (distance < 0) {
        throw new Error('[BrotliDecompress] invalid distance');
      }

      if (pos < max_backward_distance &&
          max_distance !== max_backward_distance) {
        max_distance = pos;
      } else {
        max_distance = max_backward_distance;
      }

      copy_dst = pos & ringbuffer_mask;

      if (distance > max_distance) {
        if (copy_length >= BrotliDictionary.minDictionaryWordLength &&
            copy_length <= BrotliDictionary.maxDictionaryWordLength) {
          var offset = BrotliDictionary.offsetsByLength[copy_length];
          var word_id = distance - max_distance - 1;
          var shift = BrotliDictionary.sizeBitsByLength[copy_length];
          var mask = (1 << shift) - 1;
          var word_idx = word_id & mask;
          var transform_idx = word_id >> shift;
          offset += word_idx * copy_length;
          if (transform_idx < Transform.kNumTransforms) {
            var len = Transform.transformDictionaryWord(ringbuffer, copy_dst, offset, copy_length, transform_idx);
            copy_dst += len;
            pos += len;
            meta_block_remaining_len -= len;
            if (copy_dst >= ringbuffer_end) {
              output.write(ringbuffer, ringbuffer_size);
              
              for (var _x = 0; _x < (copy_dst - ringbuffer_end); _x++)
                ringbuffer[_x] = ringbuffer[ringbuffer_end + _x];
            }
          } else {
            throw new Error("Invalid backward reference. pos: " + pos + " distance: " + distance +
              " len: " + copy_length + " bytes left: " + meta_block_remaining_len);
          }
        } else {
          throw new Error("Invalid backward reference. pos: " + pos + " distance: " + distance +
            " len: " + copy_length + " bytes left: " + meta_block_remaining_len);
        }
      } else {
        if (distance_code > 0) {
          dist_rb[dist_rb_idx & 3] = distance;
          ++dist_rb_idx;
        }

        if (copy_length > meta_block_remaining_len) {
          throw new Error("Invalid backward reference. pos: " + pos + " distance: " + distance +
            " len: " + copy_length + " bytes left: " + meta_block_remaining_len);
        }

        for (j = 0; j < copy_length; ++j) {
          ringbuffer[pos & ringbuffer_mask] = ringbuffer[(pos - distance) & ringbuffer_mask];
          if ((pos & ringbuffer_mask) === ringbuffer_mask) {
            output.write(ringbuffer, ringbuffer_size);
          }
          ++pos;
          --meta_block_remaining_len;
        }
      }

      /* When we get here, we must have inserted at least one literal and */
      /* made a copy of at least length two, therefore accessing the last 2 */
      /* bytes is valid. */
      prev_byte1 = ringbuffer[(pos - 1) & ringbuffer_mask];
      prev_byte2 = ringbuffer[(pos - 2) & ringbuffer_mask];
    }

    /* Protect pos from overflow, wrap it around at every GB of input data */
    pos &= 0x3fffffff;
  }

  output.write(ringbuffer, pos & ringbuffer_mask);
}

exports.BrotliDecompress = BrotliDecompress;

BrotliDictionary.init();
});
__brotliDefine('./streams', function(module, exports, require) {
function BrotliInput(buffer) {
  this.buffer = buffer;
  this.pos = 0;
}

BrotliInput.prototype.read = function(buf, i, count) {
  if (this.pos + count > this.buffer.length) {
    count = this.buffer.length - this.pos;
  }
  
  for (var p = 0; p < count; p++)
    buf[i + p] = this.buffer[this.pos + p];
  
  this.pos += count;
  return count;
}

exports.BrotliInput = BrotliInput;

function BrotliOutput(buf) {
  this.buffer = buf;
  this.pos = 0;
}

BrotliOutput.prototype.write = function(buf, count) {
  if (this.pos + count > this.buffer.length)
    throw new Error('Output buffer is not large enough');
  
  this.buffer.set(buf.subarray(0, count), this.pos);
  this.pos += count;
  return count;
};

exports.BrotliOutput = BrotliOutput;
});
__brotliDefine('./bit_reader', function(module, exports, require) {
/* Copyright 2013 Google Inc. All Rights Reserved.

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

   http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.

   Bit reading helpers
*/

const BROTLI_READ_SIZE = 4096;
const BROTLI_IBUF_SIZE =  (2 * BROTLI_READ_SIZE + 32);
const BROTLI_IBUF_MASK =  (2 * BROTLI_READ_SIZE - 1);

const kBitMask = new Uint32Array([
  0, 1, 3, 7, 15, 31, 63, 127, 255, 511, 1023, 2047, 4095, 8191, 16383, 32767,
  65535, 131071, 262143, 524287, 1048575, 2097151, 4194303, 8388607, 16777215
]);

/* Input byte buffer, consist of a ringbuffer and a "slack" region where */
/* bytes from the start of the ringbuffer are copied. */
function BrotliBitReader(input) {
  this.buf_ = new Uint8Array(BROTLI_IBUF_SIZE);
  this.input_ = input;    /* input callback */
  
  this.reset();
}

BrotliBitReader.READ_SIZE = BROTLI_READ_SIZE;
BrotliBitReader.IBUF_MASK = BROTLI_IBUF_MASK;

BrotliBitReader.prototype.reset = function() {
  this.buf_ptr_ = 0;      /* next input will write here */
  this.val_ = 0;          /* pre-fetched bits */
  this.pos_ = 0;          /* byte position in stream */
  this.bit_pos_ = 0;      /* current bit-reading position in val_ */
  this.bit_end_pos_ = 0;  /* bit-reading end position from LSB of val_ */
  this.eos_ = 0;          /* input stream is finished */
  
  this.readMoreInput();
  for (var i = 0; i < 4; i++) {
    this.val_ |= this.buf_[this.pos_] << (8 * i);
    ++this.pos_;
  }
  
  return this.bit_end_pos_ > 0;
};

/* Fills up the input ringbuffer by calling the input callback.

   Does nothing if there are at least 32 bytes present after current position.

   Returns 0 if either:
    - the input callback returned an error, or
    - there is no more input and the position is past the end of the stream.

   After encountering the end of the input stream, 32 additional zero bytes are
   copied to the ringbuffer, therefore it is safe to call this function after
   every 32 bytes of input is read.
*/
BrotliBitReader.prototype.readMoreInput = function() {
  if (this.bit_end_pos_ > 256) {
    return;
  } else if (this.eos_) {
    if (this.bit_pos_ > this.bit_end_pos_)
      throw new Error('Unexpected end of input ' + this.bit_pos_ + ' ' + this.bit_end_pos_);
  } else {
    var dst = this.buf_ptr_;
    var bytes_read = this.input_.read(this.buf_, dst, BROTLI_READ_SIZE);
    if (bytes_read < 0) {
      throw new Error('Unexpected end of input');
    }
    
    if (bytes_read < BROTLI_READ_SIZE) {
      this.eos_ = 1;
      /* Store 32 bytes of zero after the stream end. */
      for (var p = 0; p < 32; p++)
        this.buf_[dst + bytes_read + p] = 0;
    }
    
    if (dst === 0) {
      /* Copy the head of the ringbuffer to the slack region. */
      for (var p = 0; p < 32; p++)
        this.buf_[(BROTLI_READ_SIZE << 1) + p] = this.buf_[p];

      this.buf_ptr_ = BROTLI_READ_SIZE;
    } else {
      this.buf_ptr_ = 0;
    }
    
    this.bit_end_pos_ += bytes_read << 3;
  }
};

/* Guarantees that there are at least 24 bits in the buffer. */
BrotliBitReader.prototype.fillBitWindow = function() {    
  while (this.bit_pos_ >= 8) {
    this.val_ >>>= 8;
    this.val_ |= this.buf_[this.pos_ & BROTLI_IBUF_MASK] << 24;
    ++this.pos_;
    this.bit_pos_ = this.bit_pos_ - 8 >>> 0;
    this.bit_end_pos_ = this.bit_end_pos_ - 8 >>> 0;
  }
};

/* Reads the specified number of bits from Read Buffer. */
BrotliBitReader.prototype.readBits = function(n_bits) {
  if (32 - this.bit_pos_ < n_bits) {
    this.fillBitWindow();
  }
  
  var val = ((this.val_ >>> this.bit_pos_) & kBitMask[n_bits]);
  this.bit_pos_ += n_bits;
  return val;
};

module.exports = BrotliBitReader;
});
__brotliDefine('./dictionary', function(module, exports, require) {
/* Copyright 2013 Google Inc. All Rights Reserved.

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

   http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.

   Collection of static dictionary words.
*/

var data = require('./dictionary-data');
exports.init = function() {
  exports.dictionary = data.init();
};

exports.offsetsByLength = new Uint32Array([
     0,     0,     0,     0,     0,  4096,  9216, 21504, 35840, 44032,
 53248, 63488, 74752, 87040, 93696, 100864, 104704, 106752, 108928, 113536,
 115968, 118528, 119872, 121280, 122016,
]);

exports.sizeBitsByLength = new Uint8Array([
  0,  0,  0,  0, 10, 10, 11, 11, 10, 10,
 10, 10, 10,  9,  9,  8,  7,  7,  8,  7,
  7,  6,  6,  5,  5,
]);

exports.minDictionaryWordLength = 4;
exports.maxDictionaryWordLength = 24;
});
__brotliDefine('./dictionary-data', function(module, exports, require) {
var base64 = require('base64-js');
var fs = require('fs');

/**
 * The normal dictionary-data.js is quite large, which makes it 
 * unsuitable for browser usage. In order to make it smaller, 
 * we read dictionary.bin, which is a compressed version of
 * the dictionary, and on initial load, Brotli decompresses 
 * it's own dictionary. 😜
 */
exports.init = function() {
  var BrotliDecompressBuffer = require('./decode').BrotliDecompressBuffer;
  var compressed = base64.toByteArray(require('./dictionary.bin.js'));
  return BrotliDecompressBuffer(compressed);
};
});
__brotliDefine('./dictionary.bin.js', function(module, exports, require) {
module.exports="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";
});
__brotliDefine('./huffman', function(module, exports, require) {
function HuffmanCode(bits, value) {
  this.bits = bits;   /* number of bits used for this symbol */
  this.value = value; /* symbol value or table offset */
}

exports.HuffmanCode = HuffmanCode;

const MAX_LENGTH = 15;

/* Returns reverse(reverse(key, len) + 1, len), where reverse(key, len) is the
   bit-wise reversal of the len least significant bits of key. */
function GetNextKey(key, len) {
  var step = 1 << (len - 1);
  while (key & step) {
    step >>= 1;
  }
  return (key & (step - 1)) + step;
}

/* Stores code in table[0], table[step], table[2*step], ..., table[end] */
/* Assumes that end is an integer multiple of step */
function ReplicateValue(table, i, step, end, code) {
  do {
    end -= step;
    table[i + end] = new HuffmanCode(code.bits, code.value);
  } while (end > 0);
}

/* Returns the table width of the next 2nd level table. count is the histogram
   of bit lengths for the remaining symbols, len is the code length of the next
   processed symbol */
function NextTableBitSize(count, len, root_bits) {
  var left = 1 << (len - root_bits);
  while (len < MAX_LENGTH) {
    left -= count[len];
    if (left <= 0) break;
    ++len;
    left <<= 1;
  }
  return len - root_bits;
}

exports.BrotliBuildHuffmanTable = function(root_table, table, root_bits, code_lengths, code_lengths_size) {
  var start_table = table;
  var code;            /* current table entry */
  var len;             /* current code length */
  var symbol;          /* symbol index in original or sorted table */
  var key;             /* reversed prefix code */
  var step;            /* step size to replicate values in current table */
  var low;             /* low bits for current root entry */
  var mask;            /* mask for low bits */
  var table_bits;      /* key length of current table */
  var table_size;      /* size of current table */
  var total_size;      /* sum of root table size and 2nd level table sizes */
  var sorted;          /* symbols sorted by code length */
  var count = new Int32Array(MAX_LENGTH + 1);  /* number of codes of each length */
  var offset = new Int32Array(MAX_LENGTH + 1);  /* offsets in sorted table for each length */

  sorted = new Int32Array(code_lengths_size);

  /* build histogram of code lengths */
  for (symbol = 0; symbol < code_lengths_size; symbol++) {
    count[code_lengths[symbol]]++;
  }

  /* generate offsets into sorted symbol table by code length */
  offset[1] = 0;
  for (len = 1; len < MAX_LENGTH; len++) {
    offset[len + 1] = offset[len] + count[len];
  }

  /* sort symbols by length, by symbol order within each length */
  for (symbol = 0; symbol < code_lengths_size; symbol++) {
    if (code_lengths[symbol] !== 0) {
      sorted[offset[code_lengths[symbol]]++] = symbol;
    }
  }
  
  table_bits = root_bits;
  table_size = 1 << table_bits;
  total_size = table_size;

  /* special case code with only one value */
  if (offset[MAX_LENGTH] === 1) {
    for (key = 0; key < total_size; ++key) {
      root_table[table + key] = new HuffmanCode(0, sorted[0] & 0xffff);
    }
    
    return total_size;
  }

  /* fill in root table */
  key = 0;
  symbol = 0;
  for (len = 1, step = 2; len <= root_bits; ++len, step <<= 1) {
    for (; count[len] > 0; --count[len]) {
      code = new HuffmanCode(len & 0xff, sorted[symbol++] & 0xffff);
      ReplicateValue(root_table, table + key, step, table_size, code);
      key = GetNextKey(key, len);
    }
  }

  /* fill in 2nd level tables and add pointers to root table */
  mask = total_size - 1;
  low = -1;
  for (len = root_bits + 1, step = 2; len <= MAX_LENGTH; ++len, step <<= 1) {
    for (; count[len] > 0; --count[len]) {
      if ((key & mask) !== low) {
        table += table_size;
        table_bits = NextTableBitSize(count, len, root_bits);
        table_size = 1 << table_bits;
        total_size += table_size;
        low = key & mask;
        root_table[start_table + low] = new HuffmanCode((table_bits + root_bits) & 0xff, ((table - start_table) - low) & 0xffff);
      }
      code = new HuffmanCode((len - root_bits) & 0xff, sorted[symbol++] & 0xffff);
      ReplicateValue(root_table, table + (key >> root_bits), step, table_size, code);
      key = GetNextKey(key, len);
    }
  }
  
  return total_size;
}
});
__brotliDefine('./context', function(module, exports, require) {
/* Copyright 2013 Google Inc. All Rights Reserved.

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

   http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.

   Lookup table to map the previous two bytes to a context id.

   There are four different context modeling modes defined here:
     CONTEXT_LSB6: context id is the least significant 6 bits of the last byte,
     CONTEXT_MSB6: context id is the most significant 6 bits of the last byte,
     CONTEXT_UTF8: second-order context model tuned for UTF8-encoded text,
     CONTEXT_SIGNED: second-order context model tuned for signed integers.

   The context id for the UTF8 context model is calculated as follows. If p1
   and p2 are the previous two bytes, we calcualte the context as

     context = kContextLookup[p1] | kContextLookup[p2 + 256].

   If the previous two bytes are ASCII characters (i.e. < 128), this will be
   equivalent to

     context = 4 * context1(p1) + context2(p2),

   where context1 is based on the previous byte in the following way:

     0  : non-ASCII control
     1  : \t, \n, \r
     2  : space
     3  : other punctuation
     4  : " '
     5  : %
     6  : ( < [ {
     7  : ) > ] }
     8  : , ; :
     9  : .
     10 : =
     11 : number
     12 : upper-case vowel
     13 : upper-case consonant
     14 : lower-case vowel
     15 : lower-case consonant

   and context2 is based on the second last byte:

     0 : control, space
     1 : punctuation
     2 : upper-case letter, number
     3 : lower-case letter

   If the last byte is ASCII, and the second last byte is not (in a valid UTF8
   stream it will be a continuation byte, value between 128 and 191), the
   context is the same as if the second last byte was an ASCII control or space.

   If the last byte is a UTF8 lead byte (value >= 192), then the next byte will
   be a continuation byte and the context id is 2 or 3 depending on the LSB of
   the last byte and to a lesser extent on the second last byte if it is ASCII.

   If the last byte is a UTF8 continuation byte, the second last byte can be:
     - continuation byte: the next byte is probably ASCII or lead byte (assuming
       4-byte UTF8 characters are rare) and the context id is 0 or 1.
     - lead byte (192 - 207): next byte is ASCII or lead byte, context is 0 or 1
     - lead byte (208 - 255): next byte is continuation byte, context is 2 or 3

   The possible value combinations of the previous two bytes, the range of
   context ids and the type of the next byte is summarized in the table below:

   |--------\-----------------------------------------------------------------|
   |         \                         Last byte                              |
   | Second   \---------------------------------------------------------------|
   | last byte \    ASCII            |   cont. byte        |   lead byte      |
   |            \   (0-127)          |   (128-191)         |   (192-)         |
   |=============|===================|=====================|==================|
   |  ASCII      | next: ASCII/lead  |  not valid          |  next: cont.     |
   |  (0-127)    | context: 4 - 63   |                     |  context: 2 - 3  |
   |-------------|-------------------|---------------------|------------------|
   |  cont. byte | next: ASCII/lead  |  next: ASCII/lead   |  next: cont.     |
   |  (128-191)  | context: 4 - 63   |  context: 0 - 1     |  context: 2 - 3  |
   |-------------|-------------------|---------------------|------------------|
   |  lead byte  | not valid         |  next: ASCII/lead   |  not valid       |
   |  (192-207)  |                   |  context: 0 - 1     |                  |
   |-------------|-------------------|---------------------|------------------|
   |  lead byte  | not valid         |  next: cont.        |  not valid       |
   |  (208-)     |                   |  context: 2 - 3     |                  |
   |-------------|-------------------|---------------------|------------------|

   The context id for the signed context mode is calculated as:

     context = (kContextLookup[512 + p1] << 3) | kContextLookup[512 + p2].

   For any context modeling modes, the context ids can be calculated by |-ing
   together two lookups from one table using context model dependent offsets:

     context = kContextLookup[offset1 + p1] | kContextLookup[offset2 + p2].

   where offset1 and offset2 are dependent on the context mode.
*/

const CONTEXT_LSB6         = 0;
const CONTEXT_MSB6         = 1;
const CONTEXT_UTF8         = 2;
const CONTEXT_SIGNED       = 3;

/* Common context lookup table for all context modes. */
exports.lookup = new Uint8Array([
  /* CONTEXT_UTF8, last byte. */
  /* ASCII range. */
   0,  0,  0,  0,  0,  0,  0,  0,  0,  4,  4,  0,  0,  4,  0,  0,
   0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,
   8, 12, 16, 12, 12, 20, 12, 16, 24, 28, 12, 12, 32, 12, 36, 12,
  44, 44, 44, 44, 44, 44, 44, 44, 44, 44, 32, 32, 24, 40, 28, 12,
  12, 48, 52, 52, 52, 48, 52, 52, 52, 48, 52, 52, 52, 52, 52, 48,
  52, 52, 52, 52, 52, 48, 52, 52, 52, 52, 52, 24, 12, 28, 12, 12,
  12, 56, 60, 60, 60, 56, 60, 60, 60, 56, 60, 60, 60, 60, 60, 56,
  60, 60, 60, 60, 60, 56, 60, 60, 60, 60, 60, 24, 12, 28, 12,  0,
  /* UTF8 continuation byte range. */
  0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1,
  0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1,
  0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1,
  0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1,
  /* UTF8 lead byte range. */
  2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3,
  2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3,
  2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3,
  2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3,
  /* CONTEXT_UTF8 second last byte. */
  /* ASCII range. */
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
  2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1,
  1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
  2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1,
  1, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
  3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 1, 1, 1, 1, 0,
  /* UTF8 continuation byte range. */
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  /* UTF8 lead byte range. */
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
  2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
  /* CONTEXT_SIGNED, second last byte. */
  0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
  2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
  2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
  2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
  3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
  3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
  3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
  3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
  4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4,
  4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4,
  4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4,
  4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4,
  5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5,
  5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5,
  5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5,
  6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 7,
  /* CONTEXT_SIGNED, last byte, same as the above values shifted by 3 bits. */
   0, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8,
  16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16,
  16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16,
  16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16,
  24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24,
  24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24,
  24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24,
  24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24,
  32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32,
  32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32,
  32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32,
  32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32,
  40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40,
  40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40,
  40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40,
  48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 56,
  /* CONTEXT_LSB6, last byte. */
   0,  1,  2,  3,  4,  5,  6,  7,  8,  9, 10, 11, 12, 13, 14, 15,
  16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31,
  32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47,
  48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63,
   0,  1,  2,  3,  4,  5,  6,  7,  8,  9, 10, 11, 12, 13, 14, 15,
  16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31,
  32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47,
  48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63,
   0,  1,  2,  3,  4,  5,  6,  7,  8,  9, 10, 11, 12, 13, 14, 15,
  16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31,
  32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47,
  48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63,
   0,  1,  2,  3,  4,  5,  6,  7,  8,  9, 10, 11, 12, 13, 14, 15,
  16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31,
  32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47,
  48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63,
  /* CONTEXT_MSB6, last byte. */
   0,  0,  0,  0,  1,  1,  1,  1,  2,  2,  2,  2,  3,  3,  3,  3,
   4,  4,  4,  4,  5,  5,  5,  5,  6,  6,  6,  6,  7,  7,  7,  7,
   8,  8,  8,  8,  9,  9,  9,  9, 10, 10, 10, 10, 11, 11, 11, 11,
  12, 12, 12, 12, 13, 13, 13, 13, 14, 14, 14, 14, 15, 15, 15, 15,
  16, 16, 16, 16, 17, 17, 17, 17, 18, 18, 18, 18, 19, 19, 19, 19,
  20, 20, 20, 20, 21, 21, 21, 21, 22, 22, 22, 22, 23, 23, 23, 23,
  24, 24, 24, 24, 25, 25, 25, 25, 26, 26, 26, 26, 27, 27, 27, 27,
  28, 28, 28, 28, 29, 29, 29, 29, 30, 30, 30, 30, 31, 31, 31, 31,
  32, 32, 32, 32, 33, 33, 33, 33, 34, 34, 34, 34, 35, 35, 35, 35,
  36, 36, 36, 36, 37, 37, 37, 37, 38, 38, 38, 38, 39, 39, 39, 39,
  40, 40, 40, 40, 41, 41, 41, 41, 42, 42, 42, 42, 43, 43, 43, 43,
  44, 44, 44, 44, 45, 45, 45, 45, 46, 46, 46, 46, 47, 47, 47, 47,
  48, 48, 48, 48, 49, 49, 49, 49, 50, 50, 50, 50, 51, 51, 51, 51,
  52, 52, 52, 52, 53, 53, 53, 53, 54, 54, 54, 54, 55, 55, 55, 55,
  56, 56, 56, 56, 57, 57, 57, 57, 58, 58, 58, 58, 59, 59, 59, 59,
  60, 60, 60, 60, 61, 61, 61, 61, 62, 62, 62, 62, 63, 63, 63, 63,
  /* CONTEXT_{M,L}SB6, second last byte, */
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
]);

exports.lookupOffsets = new Uint16Array([
  /* CONTEXT_LSB6 */
  1024, 1536,
  /* CONTEXT_MSB6 */
  1280, 1536,
  /* CONTEXT_UTF8 */
  0, 256,
  /* CONTEXT_SIGNED */
  768, 512,
]);
});
__brotliDefine('./prefix', function(module, exports, require) {
/* Copyright 2013 Google Inc. All Rights Reserved.

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

   http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.

   Lookup tables to map prefix codes to value ranges. This is used during
   decoding of the block lengths, literal insertion lengths and copy lengths.
*/

/* Represents the range of values belonging to a prefix code: */
/* [offset, offset + 2^nbits) */
function PrefixCodeRange(offset, nbits) {
  this.offset = offset;
  this.nbits = nbits;
}

exports.kBlockLengthPrefixCode = [
  new PrefixCodeRange(1, 2), new PrefixCodeRange(5, 2), new PrefixCodeRange(9, 2), new PrefixCodeRange(13, 2),
  new PrefixCodeRange(17, 3), new PrefixCodeRange(25, 3), new PrefixCodeRange(33, 3), new PrefixCodeRange(41, 3),
  new PrefixCodeRange(49, 4), new PrefixCodeRange(65, 4), new PrefixCodeRange(81, 4), new PrefixCodeRange(97, 4),
  new PrefixCodeRange(113, 5), new PrefixCodeRange(145, 5), new PrefixCodeRange(177, 5), new PrefixCodeRange(209, 5),
  new PrefixCodeRange(241, 6), new PrefixCodeRange(305, 6), new PrefixCodeRange(369, 7), new PrefixCodeRange(497, 8),
  new PrefixCodeRange(753, 9), new PrefixCodeRange(1265, 10), new PrefixCodeRange(2289, 11), new PrefixCodeRange(4337, 12),
  new PrefixCodeRange(8433, 13), new PrefixCodeRange(16625, 24)
];

exports.kInsertLengthPrefixCode = [
  new PrefixCodeRange(0, 0), new PrefixCodeRange(1, 0), new PrefixCodeRange(2, 0), new PrefixCodeRange(3, 0),
  new PrefixCodeRange(4, 0), new PrefixCodeRange(5, 0), new PrefixCodeRange(6, 1), new PrefixCodeRange(8, 1),
  new PrefixCodeRange(10, 2), new PrefixCodeRange(14, 2), new PrefixCodeRange(18, 3), new PrefixCodeRange(26, 3),
  new PrefixCodeRange(34, 4), new PrefixCodeRange(50, 4), new PrefixCodeRange(66, 5), new PrefixCodeRange(98, 5),
  new PrefixCodeRange(130, 6), new PrefixCodeRange(194, 7), new PrefixCodeRange(322, 8), new PrefixCodeRange(578, 9),
  new PrefixCodeRange(1090, 10), new PrefixCodeRange(2114, 12), new PrefixCodeRange(6210, 14), new PrefixCodeRange(22594, 24),
];

exports.kCopyLengthPrefixCode = [
  new PrefixCodeRange(2, 0), new PrefixCodeRange(3, 0), new PrefixCodeRange(4, 0), new PrefixCodeRange(5, 0),
  new PrefixCodeRange(6, 0), new PrefixCodeRange(7, 0), new PrefixCodeRange(8, 0), new PrefixCodeRange(9, 0),
  new PrefixCodeRange(10, 1), new PrefixCodeRange(12, 1), new PrefixCodeRange(14, 2), new PrefixCodeRange(18, 2),
  new PrefixCodeRange(22, 3), new PrefixCodeRange(30, 3), new PrefixCodeRange(38, 4), new PrefixCodeRange(54, 4),
  new PrefixCodeRange(70, 5), new PrefixCodeRange(102, 5), new PrefixCodeRange(134, 6), new PrefixCodeRange(198, 7),
  new PrefixCodeRange(326, 8), new PrefixCodeRange(582, 9), new PrefixCodeRange(1094, 10), new PrefixCodeRange(2118, 24),
];

exports.kInsertRangeLut = [
  0, 0, 8, 8, 0, 16, 8, 16, 16,
];

exports.kCopyRangeLut = [
  0, 8, 0, 8, 16, 0, 16, 8, 16,
];
});
__brotliDefine('./transform', function(module, exports, require) {
/* Copyright 2013 Google Inc. All Rights Reserved.

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

   http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.

   Transformations on dictionary words.
*/

var BrotliDictionary = require('./dictionary');

const kIdentity       = 0;
const kOmitLast1      = 1;
const kOmitLast2      = 2;
const kOmitLast3      = 3;
const kOmitLast4      = 4;
const kOmitLast5      = 5;
const kOmitLast6      = 6;
const kOmitLast7      = 7;
const kOmitLast8      = 8;
const kOmitLast9      = 9;
const kUppercaseFirst = 10;
const kUppercaseAll   = 11;
const kOmitFirst1     = 12;
const kOmitFirst2     = 13;
const kOmitFirst3     = 14;
const kOmitFirst4     = 15;
const kOmitFirst5     = 16;
const kOmitFirst6     = 17;
const kOmitFirst7     = 18;
const kOmitFirst8     = 19;
const kOmitFirst9     = 20;

function Transform(prefix, transform, suffix) {
  this.prefix = new Uint8Array(prefix.length);
  this.transform = transform;
  this.suffix = new Uint8Array(suffix.length);
  
  for (var i = 0; i < prefix.length; i++)
    this.prefix[i] = prefix.charCodeAt(i);
  
  for (var i = 0; i < suffix.length; i++)
    this.suffix[i] = suffix.charCodeAt(i);
}

var kTransforms = [
     new Transform(         "", kIdentity,       ""           ),
     new Transform(         "", kIdentity,       " "          ),
     new Transform(        " ", kIdentity,       " "          ),
     new Transform(         "", kOmitFirst1,     ""           ),
     new Transform(         "", kUppercaseFirst, " "          ),
     new Transform(         "", kIdentity,       " the "      ),
     new Transform(        " ", kIdentity,       ""           ),
     new Transform(       "s ", kIdentity,       " "          ),
     new Transform(         "", kIdentity,       " of "       ),
     new Transform(         "", kUppercaseFirst, ""           ),
     new Transform(         "", kIdentity,       " and "      ),
     new Transform(         "", kOmitFirst2,     ""           ),
     new Transform(         "", kOmitLast1,      ""           ),
     new Transform(       ", ", kIdentity,       " "          ),
     new Transform(         "", kIdentity,       ", "         ),
     new Transform(        " ", kUppercaseFirst, " "          ),
     new Transform(         "", kIdentity,       " in "       ),
     new Transform(         "", kIdentity,       " to "       ),
     new Transform(       "e ", kIdentity,       " "          ),
     new Transform(         "", kIdentity,       "\""         ),
     new Transform(         "", kIdentity,       "."          ),
     new Transform(         "", kIdentity,       "\">"        ),
     new Transform(         "", kIdentity,       "\n"         ),
     new Transform(         "", kOmitLast3,      ""           ),
     new Transform(         "", kIdentity,       "]"          ),
     new Transform(         "", kIdentity,       " for "      ),
     new Transform(         "", kOmitFirst3,     ""           ),
     new Transform(         "", kOmitLast2,      ""           ),
     new Transform(         "", kIdentity,       " a "        ),
     new Transform(         "", kIdentity,       " that "     ),
     new Transform(        " ", kUppercaseFirst, ""           ),
     new Transform(         "", kIdentity,       ". "         ),
     new Transform(        ".", kIdentity,       ""           ),
     new Transform(        " ", kIdentity,       ", "         ),
     new Transform(         "", kOmitFirst4,     ""           ),
     new Transform(         "", kIdentity,       " with "     ),
     new Transform(         "", kIdentity,       "'"          ),
     new Transform(         "", kIdentity,       " from "     ),
     new Transform(         "", kIdentity,       " by "       ),
     new Transform(         "", kOmitFirst5,     ""           ),
     new Transform(         "", kOmitFirst6,     ""           ),
     new Transform(    " the ", kIdentity,       ""           ),
     new Transform(         "", kOmitLast4,      ""           ),
     new Transform(         "", kIdentity,       ". The "     ),
     new Transform(         "", kUppercaseAll,   ""           ),
     new Transform(         "", kIdentity,       " on "       ),
     new Transform(         "", kIdentity,       " as "       ),
     new Transform(         "", kIdentity,       " is "       ),
     new Transform(         "", kOmitLast7,      ""           ),
     new Transform(         "", kOmitLast1,      "ing "       ),
     new Transform(         "", kIdentity,       "\n\t"       ),
     new Transform(         "", kIdentity,       ":"          ),
     new Transform(        " ", kIdentity,       ". "         ),
     new Transform(         "", kIdentity,       "ed "        ),
     new Transform(         "", kOmitFirst9,     ""           ),
     new Transform(         "", kOmitFirst7,     ""           ),
     new Transform(         "", kOmitLast6,      ""           ),
     new Transform(         "", kIdentity,       "("          ),
     new Transform(         "", kUppercaseFirst, ", "         ),
     new Transform(         "", kOmitLast8,      ""           ),
     new Transform(         "", kIdentity,       " at "       ),
     new Transform(         "", kIdentity,       "ly "        ),
     new Transform(    " the ", kIdentity,       " of "       ),
     new Transform(         "", kOmitLast5,      ""           ),
     new Transform(         "", kOmitLast9,      ""           ),
     new Transform(        " ", kUppercaseFirst, ", "         ),
     new Transform(         "", kUppercaseFirst, "\""         ),
     new Transform(        ".", kIdentity,       "("          ),
     new Transform(         "", kUppercaseAll,   " "          ),
     new Transform(         "", kUppercaseFirst, "\">"        ),
     new Transform(         "", kIdentity,       "=\""        ),
     new Transform(        " ", kIdentity,       "."          ),
     new Transform(    ".com/", kIdentity,       ""           ),
     new Transform(    " the ", kIdentity,       " of the "   ),
     new Transform(         "", kUppercaseFirst, "'"          ),
     new Transform(         "", kIdentity,       ". This "    ),
     new Transform(         "", kIdentity,       ","          ),
     new Transform(        ".", kIdentity,       " "          ),
     new Transform(         "", kUppercaseFirst, "("          ),
     new Transform(         "", kUppercaseFirst, "."          ),
     new Transform(         "", kIdentity,       " not "      ),
     new Transform(        " ", kIdentity,       "=\""        ),
     new Transform(         "", kIdentity,       "er "        ),
     new Transform(        " ", kUppercaseAll,   " "          ),
     new Transform(         "", kIdentity,       "al "        ),
     new Transform(        " ", kUppercaseAll,   ""           ),
     new Transform(         "", kIdentity,       "='"         ),
     new Transform(         "", kUppercaseAll,   "\""         ),
     new Transform(         "", kUppercaseFirst, ". "         ),
     new Transform(        " ", kIdentity,       "("          ),
     new Transform(         "", kIdentity,       "ful "       ),
     new Transform(        " ", kUppercaseFirst, ". "         ),
     new Transform(         "", kIdentity,       "ive "       ),
     new Transform(         "", kIdentity,       "less "      ),
     new Transform(         "", kUppercaseAll,   "'"          ),
     new Transform(         "", kIdentity,       "est "       ),
     new Transform(        " ", kUppercaseFirst, "."          ),
     new Transform(         "", kUppercaseAll,   "\">"        ),
     new Transform(        " ", kIdentity,       "='"         ),
     new Transform(         "", kUppercaseFirst, ","          ),
     new Transform(         "", kIdentity,       "ize "       ),
     new Transform(         "", kUppercaseAll,   "."          ),
     new Transform( "\xc2\xa0", kIdentity,       ""           ),
     new Transform(        " ", kIdentity,       ","          ),
     new Transform(         "", kUppercaseFirst, "=\""        ),
     new Transform(         "", kUppercaseAll,   "=\""        ),
     new Transform(         "", kIdentity,       "ous "       ),
     new Transform(         "", kUppercaseAll,   ", "         ),
     new Transform(         "", kUppercaseFirst, "='"         ),
     new Transform(        " ", kUppercaseFirst, ","          ),
     new Transform(        " ", kUppercaseAll,   "=\""        ),
     new Transform(        " ", kUppercaseAll,   ", "         ),
     new Transform(         "", kUppercaseAll,   ","          ),
     new Transform(         "", kUppercaseAll,   "("          ),
     new Transform(         "", kUppercaseAll,   ". "         ),
     new Transform(        " ", kUppercaseAll,   "."          ),
     new Transform(         "", kUppercaseAll,   "='"         ),
     new Transform(        " ", kUppercaseAll,   ". "         ),
     new Transform(        " ", kUppercaseFirst, "=\""        ),
     new Transform(        " ", kUppercaseAll,   "='"         ),
     new Transform(        " ", kUppercaseFirst, "='"         )
];

exports.kTransforms = kTransforms;
exports.kNumTransforms = kTransforms.length;

function ToUpperCase(p, i) {
  if (p[i] < 0xc0) {
    if (p[i] >= 97 && p[i] <= 122) {
      p[i] ^= 32;
    }
    return 1;
  }
  
  /* An overly simplified uppercasing model for utf-8. */
  if (p[i] < 0xe0) {
    p[i + 1] ^= 32;
    return 2;
  }
  
  /* An arbitrary transform for three byte characters. */
  p[i + 2] ^= 5;
  return 3;
}

exports.transformDictionaryWord = function(dst, idx, word, len, transform) {
  var prefix = kTransforms[transform].prefix;
  var suffix = kTransforms[transform].suffix;
  var t = kTransforms[transform].transform;
  var skip = t < kOmitFirst1 ? 0 : t - (kOmitFirst1 - 1);
  var i = 0;
  var start_idx = idx;
  var uppercase;
  
  if (skip > len) {
    skip = len;
  }
  
  var prefix_pos = 0;
  while (prefix_pos < prefix.length) {
    dst[idx++] = prefix[prefix_pos++];
  }
  
  word += skip;
  len -= skip;
  
  if (t <= kOmitLast9) {
    len -= t;
  }
  
  for (i = 0; i < len; i++) {
    dst[idx++] = BrotliDictionary.dictionary[word + i];
  }
  
  uppercase = idx - len;
  
  if (t === kUppercaseFirst) {
    ToUpperCase(dst, uppercase);
  } else if (t === kUppercaseAll) {
    while (len > 0) {
      var step = ToUpperCase(dst, uppercase);
      uppercase += step;
      len -= step;
    }
  }
  
  var suffix_pos = 0;
  while (suffix_pos < suffix.length) {
    dst[idx++] = suffix[suffix_pos++];
  }
  
  return idx - start_idx;
}
});
var brotliDecompress = __brotliRequire('./decode').BrotliDecompressBuffer;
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
