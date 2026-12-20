// 最后修改：2026-12-08
/*
Spotify 歌词翻译 + 无歌词时从外部补词

功能：
1. 有官方歌词：统一全部翻译成中文，双语显示——原文在上、中文译文在下，双语直接写进主歌词 lines，alternatives 同时保留译文，不设语言选项。
2. 无官方歌词（Spotify 返回 404，或 200 但没有语言信息）：自动从外部补歌词：
   先用 Spotify App 自己的登录 token 查曲目信息（歌名 + 第一歌手），再按补词来源（网易云/QQ 音乐）搜索并取歌词，先用选的那个，找不到再试另一个；
   网易云给了翻译就直接用翻译，没有翻译就走翻译源翻译；最后把状态码改回 200 返回。
   补词任何一步失败（搜不到、两家都没有歌词、网络超时等）都原样放行，不影响正常歌词显示。
3. 歌词类型 Types：Translate 只翻译不补词，External 只补词不翻译，默认两者都做。
4. 语言：不设语言选项，什么语言的歌词都统一全部翻译成中文。
5. 日志等级 LogLevel：OFF 什么都不弹、ERROR 只弹报错、WARN 报错+警告（默认）、INFO 再多弹提示、DEBUG 全都弹、ALL 和 DEBUG 一样。

需要的模块参数：
- vendor：翻译源 Google（默认，免费免密钥）/ Microsoft（需 msKey + msRegion，两个都要填）/ Baidu（需 appid + securityKey，两个都要填）；选了微软/百度但没填对应密钥，会弹通知提醒，歌词不翻译（保存时不拦截）
- appid / securityKey：百度翻译 APP ID 与密钥（选 Baidu 时必填）
- msKey / msRegion：微软翻译密钥与地区（选 Microsoft 时必填）
- types：歌词类型 Translate,External（默认两者都做）
- lrcVendor：补词来源 NeteaseMusic 网易云（默认）/ QQMusic QQ 音乐
- logLevel：日志等级 WARN（默认）

-----------申请百度翻译(有标准版和高级版 建议申请高级版)api--------------
标准版(很可能不够用):单次最长请求1000字符,免费调用量5万字符/月,QPS=1
高级版:单次最长请求6000字符,免费调用量100万字符/月,QPS=10

    注册百度翻译个人开发者: http://api.fanyi.baidu.com/register
    注册后如果需要认证可自行选择是否实人认证(高级版需要验证)
    开通(通用翻译)API服务: https://fanyi-api.baidu.com/choose
    成功后即可看到自己的appid和密钥(不要泄露给任何人): http://api.fanyi.baidu.com/manage/developer

------------用法（Egern，模块文本模式）--------------
[MITM]
hostname = %APPEND% spclient.wg.spotify.com, *spclient.spotify.com, *-spclient.wg.spotify.com
[Script]
Spotify歌词翻译 = type=http-response,pattern=^https:\/\/(?:[A-Za-z0-9-]+-)?spclient(?:\.wg)?\.spotify\.com(?::443)?\/color-lyrics\/v2\/track\/,requires-body=1,binary-body-mode=1,max-size=0,script-path=（本脚本地址）,argument=appid=你的appid&securityKey=你的密钥

注意（需要在真机上实测）：
- 脚本会读 $request.headers 里的 Authorization（Spotify App 自己的登录 token），只用来当场查一次曲目信息，
  不保存、不发给百度翻译或网易云。Authorization 在 Egern 里是否可读，需实测。
- Spotify 没有歌词时是否真的返回 404，需实测。
- 补词成功后用 $done({status:200, body}) 把状态码改回 200，Egern 是否支持这种写法，需实测。
  如果不支持，客户端收到 404 会丢弃 body，补词就不生效。
- 每一步外部请求（查曲目、网易云搜索、网易云取歌词）都设了 5 秒超时，超时立刻原样放行。
- 网易云搜索目前只取第一条结果，翻唱版可能补错，后面再加打分筛选。
- Surge 和 Loon 需要 >= iOS 15。
*/
// 注意: QX 版只用 Google，不用填密钥；选 Microsoft / Baidu 时才要填对应密钥，没填会弹通知提醒，歌词不翻译。
// 翻译源 vendor：Google（默认，免费免密钥）、Microsoft（需 msKey + msRegion）、Baidu（需 appid + securityKey）
// 歌词类型 types：Translate 翻译、External 补词，默认两者都做；只写 Translate 就不补词，只写 External 就不翻译
// 语言：不设选项，统一全部翻译成中文，双语原文在上、译文在下
// 补词来源 lrcVendor：NeteaseMusic 网易云（默认）、QQMusic QQ 音乐；先用选的那个，找不到再试另一个
// 日志等级 logLevel：OFF 什么都不弹、ERROR 只弹报错、WARN 报错+警告（默认）、INFO 再多弹提示、DEBUG 全都弹、ALL 和 DEBUG 一样
const options = {
    appid: '',
    securityKey: '',
    vendor: 'Google',
    msKey: '',
    msRegion: '',
    debug: 'false',
    types: 'Translate,External',
    sourceLang: 'AUTO',
    lyricTranslate: true,
    lrcVendor: 'NeteaseMusic',
    logLevel: 'WARN'
};
// 语言代码对照表
const LANG_GOOGLE = { 'AUTO': 'auto', 'ZH': 'zh', 'ZH-HANS': 'zh-CN', 'ZH-HANT': 'zh-TW', 'EN': 'en', 'JA': 'ja', 'KO': 'ko', 'DE': 'de', 'FR': 'fr', 'ES': 'es', 'TR': 'tr', 'KM': 'km' };
const LANG_MICROSOFT = { 'AUTO': '', 'ZH': 'zh-Hans', 'ZH-HANS': 'zh-Hans', 'ZH-HANT': 'zh-Hant', 'EN': 'en', 'JA': 'ja', 'KO': 'ko', 'DE': 'de', 'FR': 'fr', 'ES': 'es', 'TR': 'tr', 'KM': 'km' };
const LANG_BAIDU = { 'AUTO': 'auto', 'ZH': 'zh', 'ZH-HANS': 'zh', 'ZH-HANT': 'cht', 'EN': 'en', 'JA': 'jp', 'KO': 'kor', 'DE': 'de', 'FR': 'fra', 'ES': 'spa', 'TR': 'tr', 'KM': 'hkm' };
// text-decoder
!function(i){"use strict";function _(n,e,i){return e<=n&&n<=i}"undefined"!=typeof module&&module.exports&&!i["encoding-indexes"]&&(i["encoding-indexes"]=require("./encoding-indexes.js")["encoding-indexes"]);var l=Math.floor;function s(n){if(void 0===n)return{};if(n===Object(n))return n;throw TypeError("Could not convert argument to dictionary")}function u(n){return 0<=n&&n<=127}var a=u,b=-1;function c(n){this.tokens=[].slice.call(n),this.tokens.reverse()}c.prototype={endOfStream:function(){return!this.tokens.length},read:function(){return this.tokens.length?this.tokens.pop():b},prepend:function(n){if(Array.isArray(n))for(var e=n;e.length;)this.tokens.push(e.pop());else this.tokens.push(n)},push:function(n){if(Array.isArray(n))for(var e=n;e.length;)this.tokens.unshift(e.shift());else this.tokens.unshift(n)}};var w=-1;function m(n,e){if(n)throw TypeError("Decoder error");return e||65533}function f(n){throw TypeError("The code point "+n+" could not be encoded.")}function r(n){return n=String(n).trim().toLowerCase(),Object.prototype.hasOwnProperty.call(d,n)?d[n]:null}var t,o,n=[{encodings:[{labels:["unicode-1-1-utf-8","utf-8","utf8"],name:"UTF-8"}],heading:"The Encoding"},{encodings:[{labels:["866","cp866","csibm866","ibm866"],name:"IBM866"},{labels:["csisolatin2","iso-8859-2","iso-ir-101","iso8859-2","iso88592","iso_8859-2","iso_8859-2:1987","l2","latin2"],name:"ISO-8859-2"},{labels:["csisolatin3","iso-8859-3","iso-ir-109","iso8859-3","iso88593","iso_8859-3","iso_8859-3:1988","l3","latin3"],name:"ISO-8859-3"},{labels:["csisolatin4","iso-8859-4","iso-ir-110","iso8859-4","iso88594","iso_8859-4","iso_8859-4:1988","l4","latin4"],name:"ISO-8859-4"},{labels:["csisolatincyrillic","cyrillic","iso-8859-5","iso-ir-144","iso8859-5","iso88595","iso_8859-5","iso_8859-5:1988"],name:"ISO-8859-5"},{labels:["arabic","asmo-708","csiso88596e","csiso88596i","csisolatinarabic","ecma-114","iso-8859-6","iso-8859-6-e","iso-8859-6-i","iso-ir-127","iso8859-6","iso88596","iso_8859-6","iso_8859-6:1987"],name:"ISO-8859-6"},{labels:["csisolatingreek","ecma-118","elot_928","greek","greek8","iso-8859-7","iso-ir-126","iso8859-7","iso88597","iso_8859-7","iso_8859-7:1987","sun_eu_greek"],name:"ISO-8859-7"},{labels:["csiso88598e","csisolatinhebrew","hebrew","iso-8859-8","iso-8859-8-e","iso-ir-138","iso8859-8","iso88598","iso_8859-8","iso_8859-8:1988","visual"],name:"ISO-8859-8"},{labels:["csiso88598i","iso-8859-8-i","logical"],name:"ISO-8859-8-I"},{labels:["csisolatin6","iso-8859-10","iso-ir-157","iso8859-10","iso885910","l6","latin6"],name:"ISO-8859-10"},{labels:["iso-8859-13","iso8859-13","iso885913"],name:"ISO-8859-13"},{labels:["iso-8859-14","iso8859-14","iso885914"],name:"ISO-8859-14"},{labels:["csisolatin9","iso-8859-15","iso8859-15","iso885915","iso_8859-15","l9"],name:"ISO-8859-15"},{labels:["iso-8859-16"],name:"ISO-8859-16"},{labels:["cskoi8r","koi","koi8","koi8-r","koi8_r"],name:"KOI8-R"},{labels:["koi8-ru","koi8-u"],name:"KOI8-U"},{labels:["csmacintosh","mac","macintosh","x-mac-roman"],name:"macintosh"},{labels:["dos-874","iso-8859-11","iso8859-11","iso885911","tis-620","windows-874"],name:"windows-874"},{labels:["cp1250","windows-1250","x-cp1250"],name:"windows-1250"},{labels:["cp1251","windows-1251","x-cp1251"],name:"windows-1251"},{labels:["ansi_x3.4-1968","ascii","cp1252","cp819","csisolatin1","ibm819","iso-8859-1","iso-ir-100","iso8859-1","iso88591","iso_8859-1","iso_8859-1:1987","l1","latin1","us-ascii","windows-1252","x-cp1252"],name:"windows-1252"},{labels:["cp1253","windows-1253","x-cp1253"],name:"windows-1253"},{labels:["cp1254","csisolatin5","iso-8859-9","iso-ir-148","iso8859-9","iso88599","iso_8859-9","iso_8859-9:1989","l5","latin5","windows-1254","x-cp1254"],name:"windows-1254"},{labels:["cp1255","windows-1255","x-cp1255"],name:"windows-1255"},{labels:["cp1256","windows-1256","x-cp1256"],name:"windows-1256"},{labels:["cp1257","windows-1257","x-cp1257"],name:"windows-1257"},{labels:["cp1258","windows-1258","x-cp1258"],name:"windows-1258"},{labels:["x-mac-cyrillic","x-mac-ukrainian"],name:"x-mac-cyrillic"}],heading:"Legacy single-byte encodings"},{encodings:[{labels:["chinese","csgb2312","csiso58gb231280","gb2312","gb_2312","gb_2312-80","gbk","iso-ir-58","x-gbk"],name:"GBK"},{labels:["gb18030"],name:"gb18030"}],heading:"Legacy multi-byte Chinese (simplified) encodings"},{encodings:[{labels:["big5","big5-hkscs","cn-big5","csbig5","x-x-big5"],name:"Big5"}],heading:"Legacy multi-byte Chinese (traditional) encodings"},{encodings:[{labels:["cseucpkdfmtjapanese","euc-jp","x-euc-jp"],name:"EUC-JP"},{labels:["csiso2022jp","iso-2022-jp"],name:"ISO-2022-JP"},{labels:["csshiftjis","ms932","ms_kanji","shift-jis","shift_jis","sjis","windows-31j","x-sjis"],name:"Shift_JIS"}],heading:"Legacy multi-byte Japanese encodings"},{encodings:[{labels:["cseuckr","csksc56011987","euc-kr","iso-ir-149","korean","ks_c_5601-1987","ks_c_5601-1989","ksc5601","ksc_5601","windows-949"],name:"EUC-KR"}],heading:"Legacy multi-byte Korean encodings"},{encodings:[{labels:["csiso2022kr","hz-gb-2312","iso-2022-cn","iso-2022-cn-ext","iso-2022-kr"],name:"replacement"},{labels:["utf-16be"],name:"UTF-16BE"},{labels:["utf-16","utf-16le"],name:"UTF-16LE"},{labels:["x-user-defined"],name:"x-user-defined"}],heading:"Legacy miscellaneous encodings"}],d={},h=(n.forEach(function(n){n.encodings.forEach(function(e){e.labels.forEach(function(n){d[n]=e})})}),{}),g={};function y(n,e){return e&&e[n]||null}function p(n,e){e=e.indexOf(n);return-1===e?null:e}function v(n){if("encoding-indexes"in i)return i["encoding-indexes"][n];throw Error("Indexes missing. Did you forget to include encoding-indexes.js first?")}var x="utf-8";function O(n,e){if(!(this instanceof O))throw TypeError("Called as a function. Did you forget 'new'?");n=void 0!==n?String(n):x,e=s(e),this._encoding=null,this._decoder=null,this._ignoreBOM=!1,this._BOMseen=!1,this._error_mode="replacement",this._do_not_flush=!1;var i=r(n);if(null===i||"replacement"===i.name)throw RangeError("Unknown encoding: "+n);if(g[i.name])return(n=this)._encoding=i,Boolean(e.fatal)&&(n._error_mode="fatal"),Boolean(e.ignoreBOM)&&(n._ignoreBOM=!0),Object.defineProperty||(this.encoding=n._encoding.name.toLowerCase(),this.fatal="fatal"===n._error_mode,this.ignoreBOM=n._ignoreBOM),n;throw Error("Decoder not present. Did you forget to include encoding-indexes.js first?")}function k(n,e){if(!(this instanceof k))throw TypeError("Called as a function. Did you forget 'new'?");e=s(e),this._encoding=null,this._encoder=null,this._do_not_flush=!1,this._fatal=Boolean(e.fatal)?"fatal":"replacement";if(Boolean(e.NONSTANDARD_allowLegacyEncoding)){e=r(n=void 0!==n?String(n):x);if(null===e||"replacement"===e.name)throw RangeError("Unknown encoding: "+n);if(!h[e.name])throw Error("Encoder not present. Did you forget to include encoding-indexes.js first?");this._encoding=e}else this._encoding=r("utf-8"),void 0!==n&&"console"in i&&console.warn("TextEncoder constructor called with encoding label, which is ignored.");return Object.defineProperty||(this.encoding=this._encoding.name.toLowerCase()),this}function e(n){var r=n.fatal,t=0,o=0,s=0,l=128,a=191;this.handler=function(n,e){if(e===b&&0!==s)return s=0,m(r);if(e===b)return w;if(0===s){if(_(e,0,127))return e;if(_(e,194,223))s=1,t=31&e;else if(_(e,224,239))224===e&&(l=160),237===e&&(a=159),s=2,t=15&e;else{if(!_(e,240,244))return m(r);240===e&&(l=144),244===e&&(a=143),s=3,t=7&e}return null}var i;return _(e,l,a)?(l=128,a=191,t=t<<6|63&e,(o+=1)!==s?null:(i=t,t=s=o=0,i)):(t=s=o=0,l=128,a=191,n.prepend(e),m(r))}}function E(n){n.fatal;this.handler=function(n,e){if(e===b)return w;if(a(e))return e;_(e,128,2047)?(i=1,r=192):_(e,2048,65535)?(i=2,r=224):_(e,65536,1114111)&&(i=3,r=240);for(var i,r,t=[(e>>6*i)+r];0<i;)t.push(128|63&e>>6*(i-1)),--i;return t}}function j(i,n){var r=n.fatal;this.handler=function(n,e){return e===b?w:u(e)?e:null===(e=i[e-128])?m(r):e}}function B(r,n){n.fatal;this.handler=function(n,e){var i;return e===b?w:a(e)?e:(null===(i=p(e,r))&&f(e),i+128)}}function S(n){var o=n.fatal,s=0,l=0,a=0;this.handler=function(n,e){var i,r,t;return e===b&&0===s&&0===l&&0===a?w:(e!==b||0===s&&0===l&&0===a||(a=l=s=0,m(o)),0!==a?(i=null,_(e,48,57)&&(i=function(n){if(39419<n&&n<189e3||1237575<n)return null;if(7457===n)return 59335;for(var e=0,i=0,r=v("gb18030-ranges"),t=0;t<r.length;++t){var o=r[t];if(!(o[0]<=n))break;e=o[0],i=o[1]}return i+n-e}(10*(126*(10*(s-129)+l-48)+a-129)+e-48)),r=[l,a,e],a=l=s=0,null===i?(n.prepend(r),m(o)):i):0!==l?_(e,129,254)?(a=e,null):(n.prepend([l,e]),l=s=0,m(o)):0!==s?_(e,48,57)?(l=e,null):(r=s,s=0,(t=null)===(i=null===(t=_(e,64,126)||_(e,128,254)?190*(r-129)+(e-(e<127?64:65)):t)?null:y(t,v("gb18030")))&&u(e)&&n.prepend(e),null===i?m(o):i):u(e)?e:128===e?8364:_(e,129,254)?(s=e,null):m(o))}}function T(n,t){n.fatal;this.handler=function(n,e){var i,r;return e===b?w:a(e)?e:58853===e?f(e):t&&8364===e?128:null!==(i=p(e,v("gb18030")))?(r=i%190,[l(i/190)+129,r+(r<63?64:65)]):t?f(e):(i=function(n){if(59335===n)return 7457;for(var e=0,i=0,r=v("gb18030-ranges"),t=0;t<r.length;++t){var o=r[t];if(!(o[1]<=n))break;e=o[1],i=o[0]}return i+n-e}(e),[(r=l(i/10/126/10))+129,(e=l((i-=10*r*126*10)/10/126))+48,(r=l((i-=10*e*126)/10))+129,48+(i-10*r)])}}function I(n){var t=n.fatal,o=0;this.handler=function(n,e){if(e===b&&0!==o)return o=0,m(t);if(e===b&&0===o)return w;if(0===o)return u(e)?e:_(e,129,254)?(o=e,null):m(t);var i=o,r=null;switch(o=0,r=_(e,64,126)||_(e,161,254)?157*(i-129)+(e-(e<127?64:98)):r){case 1133:return[202,772];case 1135:return[202,780];case 1164:return[234,772];case 1166:return[234,780]}i=null===r?null:y(r,v("big5"));return null===i&&u(e)&&n.prepend(e),null===i?m(t):i}}function U(n){n.fatal;this.handler=function(n,e){var i,r;return e===b?w:a(e)?e:(i=e,r=o=o||v("big5").map(function(n,e){return e<5024?null:n}),null===(i=9552===i||9566===i||9569===i||9578===i||21313===i||21317===i?r.lastIndexOf(i):p(i,r))||(r=l(i/157)+129)<161?f(e):[r,(e=i%157)+(e<63?64:98)])}}function C(n){var t=n.fatal,o=!1,s=0;this.handler=function(n,e){var i,r;return e===b&&0!==s?(s=0,m(t)):e===b&&0===s?w:142===s&&_(e,161,223)?(s=0,65216+e):143===s&&_(e,161,254)?(o=!0,s=e,null):0!==s?(i=s,s=0,r=null,_(i,161,254)&&_(e,161,254)&&(r=y(94*(i-161)+(e-161),v(o?"jis0212":"jis0208"))),o=!1,_(e,161,254)||n.prepend(e),null===r?m(t):r):u(e)?e:142===e||143===e||_(e,161,254)?(s=e,null):m(t)}}function P(n){n.fatal;this.handler=function(n,e){var i;return e===b?w:a(e)?e:165===e?92:8254===e?126:_(e,65377,65439)?[142,e-65377+161]:null===(i=p(e=8722===e?65293:e,v("jis0208")))?f(e):[l(i/94)+161,i%94+161]}}function D(n){var t=n.fatal,o=0,s=1,l=2,a=3,u=4,c=5,f=6,d=o,h=o,g=0,p=!1;this.handler=function(n,e){switch(d){default:case o:return 27===e?(d=c,null):_(e,0,127)&&14!==e&&15!==e&&27!==e?(p=!1,e):e===b?w:(p=!1,m(t));case s:return 27===e?(d=c,null):92===e?(p=!1,165):126===e?(p=!1,8254):_(e,0,127)&&14!==e&&15!==e&&27!==e&&92!==e&&126!==e?(p=!1,e):e===b?w:(p=!1,m(t));case l:return 27===e?(d=c,null):_(e,33,95)?(p=!1,65344+e):e===b?w:(p=!1,m(t));case a:return 27===e?(d=c,null):_(e,33,126)?(p=!1,g=e,d=u,null):e===b?w:(p=!1,m(t));case u:if(27===e)d=c;else{if(_(e,33,126))return d=a,null===(i=y(94*(g-33)+e-33,v("jis0208")))?m(t):i;e===b?(d=a,n.prepend(e)):d=a}return m(t);case c:return 36===e||40===e?(g=e,d=f,null):(n.prepend(e),p=!1,d=h,m(t));case f:var i=g,r=(g=0,null);return(40===i&&66===e&&(r=o),40===i&&74===e&&(r=s),40===i&&73===e&&(r=l),null!==(r=36!==i||64!==e&&66!==e?r:a))?(d=r,r=p,p=!0,r?m(t):null):(n.prepend([i,e]),p=!1,d=h,m(t))}}}function F(n){n.fatal;var r=0,t=1,o=2,s=r;this.handler=function(n,e){if(e===b&&s!==r)return n.prepend(e),s=r,[27,40,66];if(e===b&&s===r)return w;if(!(s!==r&&s!==t||14!==e&&15!==e&&27!==e))return f(65533);if(s===r&&a(e))return e;if(s===t&&(a(e)&&92!==e&&126!==e||165==e||8254==e)){if(a(e))return e;if(165===e)return 92;if(8254===e)return 126}var i;return a(e)&&s!==r?(n.prepend(e),s=r,[27,40,66]):165!==e&&8254!==e||s===t?null===(i=p(e=8722===e?65293:e,v("jis0208")))?f(e):s!==o?(n.prepend(e),s=o,[27,36,66]):[l(i/94)+33,i%94+33]:(n.prepend(e),s=t,[27,40,74])}}function J(n){var t=n.fatal,o=0;this.handler=function(n,e){var i,r;return e===b&&0!==o?(o=0,m(t)):e===b&&0===o?w:0!==o?(r=o,i=null,o=0,(_(e,64,126)||_(e,128,252))&&(i=188*(r-(r<160?129:193))+e-(e<127?64:65)),_(i,8836,10715)?48508+i:(null===(r=null===i?null:y(i,v("jis0208")))&&u(e)&&n.prepend(e),null===r?m(t):r)):u(e)||128===e?e:_(e,161,223)?65216+e:_(e,129,159)||_(e,224,252)?(o=e,null):m(t)}}function K(n){n.fatal;this.handler=function(n,e){var i;return e===b?w:a(e)||128===e?e:165===e?92:8254===e?126:_(e,65377,65439)?e-65377+161:(i=e=8722===e?65293:e,null===(i=(t=t||v("jis0208").map(function(n,e){return _(e,8272,8835)?null:n})).indexOf(i))?f(e):[(e=l(i/188))+(e<31?129:193),(e=i%188)+(e<63?64:65)])}}function R(n){var t=n.fatal,o=0;this.handler=function(n,e){var i,r;return e===b&&0!==o?(o=0,m(t)):e===b&&0===o?w:0!==o?(r=o,o=0,r=(i=null)===(i=_(e,65,254)?190*(r-129)+(e-65):i)?null:y(i,v("euc-kr")),null===i&&u(e)&&n.prepend(e),null===r?m(t):r):u(e)?e:_(e,129,254)?(o=e,null):m(t)}}function G(n){n.fatal;this.handler=function(n,e){var i;return e===b?w:a(e)?e:null===(i=p(e,v("euc-kr")))?f(e):[l(i/190)+129,i%190+65]}}function A(n,e){var i=n>>8,n=255&n;return e?[i,n]:[n,i]}function L(r,n){var t=n.fatal,o=null,s=null;this.handler=function(n,e){var i;return e!==b||null===o&&null===s?e===b&&null===o&&null===s?w:null===o?(o=e,null):(e=r?(o<<8)+e:(e<<8)+o,(o=null)!==s?(i=s,s=null,_(e,56320,57343)?65536+1024*(i-55296)+(e-56320):(n.prepend(A(e,r)),m(t))):_(e,55296,56319)?(s=e,null):_(e,56320,57343)?m(t):e):m(t)}}function M(r,n){n.fatal;this.handler=function(n,e){var i;return e===b?w:_(e,0,65535)?A(e,r):(i=A(55296+(e-65536>>10),r),e=A(56320+(e-65536&1023),r),i.concat(e))}}function N(n){n.fatal;this.handler=function(n,e){return e===b?w:u(e)?e:63360+e-128}}function q(n){n.fatal;this.handler=function(n,e){return e===b?w:a(e)?e:_(e,63360,63487)?e-63360+128:f(e)}}Object.defineProperty&&(Object.defineProperty(O.prototype,"encoding",{get:function(){return this._encoding.name.toLowerCase()}}),Object.defineProperty(O.prototype,"fatal",{get:function(){return"fatal"===this._error_mode}}),Object.defineProperty(O.prototype,"ignoreBOM",{get:function(){return this._ignoreBOM}})),O.prototype.decode=function(n,e){n="object"==typeof n&&n instanceof ArrayBuffer?new Uint8Array(n):"object"==typeof n&&"buffer"in n&&n.buffer instanceof ArrayBuffer?new Uint8Array(n.buffer,n.byteOffset,n.byteLength):new Uint8Array(0);e=s(e),this._do_not_flush||(this._decoder=g[this._encoding.name]({fatal:"fatal"===this._error_mode}),this._BOMseen=!1),this._do_not_flush=Boolean(e.stream);for(var i,r=new c(n),t=[];;){var o=r.read();if(o===b)break;if((i=this._decoder.handler(r,o))===w)break;null!==i&&(Array.isArray(i)?t.push.apply(t,i):t.push(i))}if(!this._do_not_flush){for(;(i=this._decoder.handler(r,r.read()))!==w&&(null!==i&&(Array.isArray(i)?t.push.apply(t,i):t.push(i)),!r.endOfStream()););this._decoder=null}return function(n){e=["UTF-8","UTF-16LE","UTF-16BE"],i=this._encoding.name,-1===e.indexOf(i)||this._ignoreBOM||this._BOMseen||(0<n.length&&65279===n[0]?(this._BOMseen=!0,n.shift()):0<n.length&&(this._BOMseen=!0));for(var e,i,r=n,t="",o=0;o<r.length;++o){var s=r[o];s<=65535?t+=String.fromCharCode(s):(s-=65536,t+=String.fromCharCode(55296+(s>>10),56320+(1023&s)))}return t}.call(this,t)},Object.defineProperty&&Object.defineProperty(k.prototype,"encoding",{get:function(){return this._encoding.name.toLowerCase()}}),k.prototype.encode=function(n,e){n=void 0===n?"":String(n),e=s(e),this._do_not_flush||(this._encoder=h[this._encoding.name]({fatal:"fatal"===this._fatal})),this._do_not_flush=Boolean(e.stream);for(var i,r=new c(function(n){for(var e=String(n),i=e.length,r=0,t=[];r<i;){var o,s=e.charCodeAt(r);s<55296||57343<s?t.push(s):56320<=s&&s<=57343?t.push(65533):55296<=s&&s<=56319&&(r!==i-1&&56320<=(o=e.charCodeAt(r+1))&&o<=57343?(t.push(65536+((1023&s)<<10)+(1023&o)),r+=1):t.push(65533)),r+=1}return t}(n)),t=[];;){var o=r.read();if(o===b)break;if((i=this._encoder.handler(r,o))===w)break;Array.isArray(i)?t.push.apply(t,i):t.push(i)}if(!this._do_not_flush){for(;;){if((i=this._encoder.handler(r,r.read()))===w)break;Array.isArray(i)?t.push.apply(t,i):t.push(i)}this._encoder=null}return new Uint8Array(t)},h["UTF-8"]=function(n){return new E(n)},g["UTF-8"]=function(n){return new e(n)},"encoding-indexes"in i&&n.forEach(function(n){"Legacy single-byte encodings"===n.heading&&n.encodings.forEach(function(n){var n=n.name,e=v(n.toLowerCase());g[n]=function(n){return new j(e,n)},h[n]=function(n){return new B(e,n)}})}),g.GBK=function(n){return new S(n)},h.GBK=function(n){return new T(n,!0)},h.gb18030=function(n){return new T(n)},g.gb18030=function(n){return new S(n)},h.Big5=function(n){return new U(n)},g.Big5=function(n){return new I(n)},h["EUC-JP"]=function(n){return new P(n)},g["EUC-JP"]=function(n){return new C(n)},h["ISO-2022-JP"]=function(n){return new F(n)},g["ISO-2022-JP"]=function(n){return new D(n)},h.Shift_JIS=function(n){return new K(n)},g.Shift_JIS=function(n){return new J(n)},h["EUC-KR"]=function(n){return new G(n)},g["EUC-KR"]=function(n){return new R(n)},h["UTF-16BE"]=function(n){return new M(!0,n)},g["UTF-16BE"]=function(n){return new L(!0,n)},h["UTF-16LE"]=function(n){return new M(!1,n)},g["UTF-16LE"]=function(n){return new L(!1,n)},h["x-user-defined"]=function(n){return new q(n)},g["x-user-defined"]=function(n){return new N(n)},i.TextEncoder||(i.TextEncoder=k),i.TextDecoder||(i.TextDecoder=O),"undefined"!=typeof module&&module.exports&&(module.exports={TextEncoder:i.TextEncoder,TextDecoder:i.TextDecoder,EncodingIndexes:i["encoding-indexes"]})}(this||{});
// protobuf-ts 2.9.0
(i=>{i.symbol=Symbol.for("protobuf-ts/unknown"),i.onRead=(e,r,t,a,n)=>{(s(r)?r[i.symbol]:r[i.symbol]=[]).push({no:t,wireType:a,data:n})},i.onWrite=(e,r,t)=>{for(var{no:a,wireType:n,data:s}of i.list(r))t.tag(a,n).raw(s)},i.list=(e,r)=>{return s(e)?(e=e[i.symbol],r?e.filter(e=>e.no==r):e):[]},i.last=(e,r)=>(0,i.list)(e,r).slice(-1)[0];const s=e=>e&&Array.isArray(e[i.symbol])})(UnknownFieldHandler=UnknownFieldHandler||{});var UnknownFieldHandler,WireType=(e=>(e[e.Varint=0]="Varint",e[e.Bit64=1]="Bit64",e[e.LengthDelimited=2]="LengthDelimited",e[e.StartGroup=3]="StartGroup",e[e.EndGroup=4]="EndGroup",e[e.Bit32=5]="Bit32",e))(WireType||{});const MESSAGE_TYPE=Symbol.for("protobuf-ts/message-type");function lowerCamelCase(r){let t=!1;var a=[];for(let e=0;e<r.length;e++){var n=r.charAt(e);"_"==n?t=!0:/\d/.test(n)?(a.push(n),t=!0):t?(a.push(n.toUpperCase()),t=!1):0==e?a.push(n.toLowerCase()):a.push(n)}return a.join("")}var ScalarType=(e=>(e[e.DOUBLE=1]="DOUBLE",e[e.FLOAT=2]="FLOAT",e[e.INT64=3]="INT64",e[e.UINT64=4]="UINT64",e[e.INT32=5]="INT32",e[e.FIXED64=6]="FIXED64",e[e.FIXED32=7]="FIXED32",e[e.BOOL=8]="BOOL",e[e.STRING=9]="STRING",e[e.BYTES=12]="BYTES",e[e.UINT32=13]="UINT32",e[e.SFIXED32=15]="SFIXED32",e[e.SFIXED64=16]="SFIXED64",e[e.SINT32=17]="SINT32",e[e.SINT64=18]="SINT64",e))(ScalarType||{}),LongType=(e=>(e[e.BIGINT=0]="BIGINT",e[e.STRING=1]="STRING",e[e.NUMBER=2]="NUMBER",e))(LongType||{}),RepeatType=(e=>(e[e.NO=0]="NO",e[e.PACKED=1]="PACKED",e[e.UNPACKED=2]="UNPACKED",e))(RepeatType||{});function normalizeFieldInfo(e){return e.localName=e.localName??lowerCamelCase(e.name),e.jsonName=e.jsonName??lowerCamelCase(e.name),e.repeat=e.repeat??0,e.opt=e.opt??(!e.repeat&&(!e.oneof&&"message"==e.kind)),e}function isOneofGroup(e){if("object"!=typeof e||null===e||!e.hasOwnProperty("oneofKind"))return!1;switch(typeof e.oneofKind){case"string":return void 0===e[e.oneofKind]?!1:2==Object.keys(e).length;case"undefined":return 1==Object.keys(e).length;default:return!1}}class ReflectionTypeCheck{constructor(e){this.fields=e.fields??[]}prepare(){if(!this.data){var e,r=[],t=[],a=[];for(e of this.fields)if(e.oneof)a.includes(e.oneof)||(a.push(e.oneof),r.push(e.oneof),t.push(e.oneof));else switch(t.push(e.localName),e.kind){case"scalar":case"enum":e.opt&&!e.repeat||r.push(e.localName);break;case"message":e.repeat&&r.push(e.localName);break;case"map":r.push(e.localName)}this.data={req:r,known:t,oneofs:Object.values(a)}}}is(e,a,n=!1){if(!(a<0)){if(null==e||"object"!=typeof e)return!1;this.prepare();let r=Object.keys(e),t=this.data;if(r.length<t.req.length||t.req.some(e=>!r.includes(e)))return!1;if(!n&&r.some(e=>!t.known.includes(e)))return!1;if(!(a<1)){for(const i of t.oneofs){const o=e[i];if(!isOneofGroup(o))return!1;if(void 0!==o.oneofKind){var s=this.fields.find(e=>e.localName===o.oneofKind);if(!s)return!1;if(!this.field(o[o.oneofKind],s,n,a))return!1}}for(const l of this.fields)if(void 0===l.oneof&&!this.field(e[l.localName],l,n,a))return!1}}return!0}field(e,r,t,a){var n=r.repeat;switch(r.kind){case"scalar":return void 0===e?r.opt:n?this.scalars(e,r.T,a,r.L):this.scalar(e,r.T,r.L);case"enum":return void 0===e?r.opt:n?this.scalars(e,ScalarType.INT32,a):this.scalar(e,ScalarType.INT32);case"message":return void 0===e?!0:n?this.messages(e,r.T(),t,a):this.message(e,r.T(),t,a);case"map":if("object"!=typeof e||null===e)return!1;if(a<2)return!0;if(!this.mapKeys(e,r.K,a))return!1;switch(r.V.kind){case"scalar":return this.scalars(Object.values(e),r.V.T,a,r.V.L);case"enum":return this.scalars(Object.values(e),ScalarType.INT32,a);case"message":return this.messages(Object.values(e),r.V.T(),t,a)}}return!0}message(e,r,t,a){return t?r.isAssignable(e,a):r.is(e,a)}messages(r,t,e,a){if(!Array.isArray(r))return!1;if(!(a<2))if(e){for(let e=0;e<r.length&&e<a;e++)if(!t.isAssignable(r[e],a-1))return!1}else for(let e=0;e<r.length&&e<a;e++)if(!t.is(r[e],a-1))return!1;return!0}scalar(e,r,t){var a=typeof e;switch(r){case ScalarType.UINT64:case ScalarType.FIXED64:case ScalarType.INT64:case ScalarType.SFIXED64:case ScalarType.SINT64:switch(t){case LongType.BIGINT:return"bigint"==a;case LongType.NUMBER:return"number"==a&&!isNaN(e);default:return"string"==a}case ScalarType.BOOL:return"boolean"==a;case ScalarType.STRING:return"string"==a;case ScalarType.BYTES:return e instanceof Uint8Array;case ScalarType.DOUBLE:case ScalarType.FLOAT:return"number"==a&&!isNaN(e);default:return"number"==a&&Number.isInteger(e)}}scalars(r,t,a,n){if(!Array.isArray(r))return!1;if(!(a<2)&&Array.isArray(r))for(let e=0;e<r.length&&e<a;e++)if(!this.scalar(r[e],t,n))return!1;return!0}mapKeys(e,r,t){var a=Object.keys(e);switch(r){case ScalarType.INT32:case ScalarType.FIXED32:case ScalarType.SFIXED32:case ScalarType.SINT32:case ScalarType.UINT32:return this.scalars(a.slice(0,t).map(e=>parseInt(e)),r,t);case ScalarType.BOOL:return this.scalars(a.slice(0,t).map(e=>"true"==e||"false"!=e&&e),r,t);default:return this.scalars(a,r,t,LongType.STRING)}}}function typeofJsonValue(e){var r=typeof e;if("object"==r){if(Array.isArray(e))return"array";if(null===e)return"null"}return r}function isJsonObject(e){return null!==e&&"object"==typeof e&&!Array.isArray(e)}let encTable="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".split(""),decTable=[];for(let e=0;e<encTable.length;e++)decTable[encTable[e].charCodeAt(0)]=e;function base64decode(r){let e=3*r.length/4,t=("="==r[r.length-2]?e-=2:"="==r[r.length-1]&&--e,new Uint8Array(e)),a=0,n=0,s,i=0;for(let e=0;e<r.length;e++){if(void 0===(s=decTable[r.charCodeAt(e)]))switch(r[e]){case"=":n=0;case"\n":case"\r":case"\t":case" ":continue;default:throw Error("invalid base64 string.")}switch(n){case 0:i=s,n=1;break;case 1:t[a++]=i<<2|(48&s)>>4,i=s,n=2;break;case 2:t[a++]=(15&i)<<4|(60&s)>>2,i=s,n=3;break;case 3:t[a++]=(3&i)<<6|s,n=0}}if(1==n)throw Error("invalid base64 string.");return t.subarray(0,a)}function base64encode(r){let t="",a=0,n,s=0;for(let e=0;e<r.length;e++)switch(n=r[e],a){case 0:t+=encTable[n>>2],s=(3&n)<<4,a=1;break;case 1:t+=encTable[s|n>>4],s=(15&n)<<2,a=2;break;case 2:t=(t+=encTable[s|n>>6])+encTable[63&n],a=0}return a&&(t=t+encTable[s]+"=",1==a&&(t+="=")),t}function varint64read(){let r=0,t=0;for(let e=0;e<28;e+=7){var a=this.buf[this.pos++];if(r|=(127&a)<<e,0==(128&a))return this.assertBounds(),[r,t]}var e=this.buf[this.pos++];if(r|=(15&e)<<28,t=(112&e)>>4,0==(128&e))return this.assertBounds(),[r,t];for(let e=3;e<=31;e+=7){var n=this.buf[this.pos++];if(t|=(127&n)<<e,0==(128&n))return this.assertBounds(),[r,t]}throw new Error("invalid varint")}function varint64write(r,t,a){for(let e=0;e<28;e+=7){var n=r>>>e,s=!(n>>>7==0&&0==t);if(a.push(255&(s?128|n:n)),!s)return}var e=r>>>28&15|(7&t)<<4,i=!(t>>3==0);if(a.push(255&(i?128|e:e)),i){for(let e=3;e<31;e+=7){var o=t>>>e,l=!(o>>>7==0);if(a.push(255&(l?128|o:o)),!l)return}a.push(t>>>31&1)}}decTable["-".charCodeAt(0)]=encTable.indexOf("+"),decTable["_".charCodeAt(0)]=encTable.indexOf("/");const TWO_PWR_32_DBL$1=4294967296;function int64fromString(t){var e="-"==t[0];e&&(t=t.slice(1));let a=0,n=0;function r(e,r){e=Number(t.slice(e,r));n*=1e6,(a=1e6*a+e)>=TWO_PWR_32_DBL$1&&(n+=a/TWO_PWR_32_DBL$1|0,a%=TWO_PWR_32_DBL$1)}return r(-24,-18),r(-18,-12),r(-12,-6),r(-6),[e,a,n]}function int64toString(e,r){if(r<=2097151)return""+(TWO_PWR_32_DBL$1*r+(e>>>0));var t=(e>>>24|r<<8)>>>0&16777215,r=r>>16&65535;let a=(16777215&e)+6777216*t+6710656*r,n=t+8147497*r,s=2*r;function i(e,r){e=e?String(e):"";return r?"0000000".slice(e.length)+e:e}return 1e7<=a&&(n+=Math.floor(a/1e7),a%=1e7),1e7<=n&&(s+=Math.floor(n/1e7),n%=1e7),i(s,0)+i(n,s)+i(a,1)}function varint32write(r,t){if(0<=r){for(;127<r;)t.push(127&r|128),r>>>=7;t.push(r)}else{for(let e=0;e<9;e++)t.push(127&r|128),r>>=7;t.push(1)}}function varint32read(){let r=this.buf[this.pos++];var e=127&r;if(0==(128&r))return this.assertBounds(),e;if(e|=(127&(r=this.buf[this.pos++]))<<7,0==(128&r))return this.assertBounds(),e;if(e|=(127&(r=this.buf[this.pos++]))<<14,0==(128&r))return this.assertBounds(),e;if(e|=(127&(r=this.buf[this.pos++]))<<21,0==(128&r))return this.assertBounds(),e;e|=(15&(r=this.buf[this.pos++]))<<28;for(let e=5;0!=(128&r)&&e<10;e++)r=this.buf[this.pos++];if(0!=(128&r))throw new Error("invalid varint");return this.assertBounds(),e>>>0}function detectBi(){var e=new DataView(new ArrayBuffer(8));return void 0!==globalThis.BigInt&&"function"==typeof e.getBigInt64&&"function"==typeof e.getBigUint64&&"function"==typeof e.setBigInt64&&"function"==typeof e.setBigUint64?{MIN:BigInt("-9223372036854775808"),MAX:BigInt("9223372036854775807"),UMIN:BigInt("0"),UMAX:BigInt("18446744073709551615"),C:BigInt,V:e}:void 0}const BI=detectBi();function assertBi(e){if(!e)throw new Error("BigInt unavailable, see https://github.com/timostamm/protobuf-ts/blob/v1.0.8/MANUAL.md#bigint-support")}const RE_DECIMAL_STR=/^-?[0-9]+$/,TWO_PWR_32_DBL=4294967296;class SharedPbLong{constructor(e,r){this.lo=0|e,this.hi=0|r}isZero(){return 0==this.lo&&0==this.hi}toNumber(){var e=this.hi*TWO_PWR_32_DBL+(this.lo>>>0);if(Number.isSafeInteger(e))return e;throw new Error("cannot convert to safe number")}}const _PbULong=class extends SharedPbLong{static from(e){if(BI)switch(typeof e){case"string":if("0"==e)return this.ZERO;if(""==e)throw new Error("string is no integer");e=BI.C(e);case"number":if(0===e)return this.ZERO;e=BI.C(e);case"bigint":if(!e)return this.ZERO;if(e<BI.UMIN)throw new Error("signed value for ulong");if(e>BI.UMAX)throw new Error("ulong too large");return BI.V.setBigUint64(0,e,!0),new _PbULong(BI.V.getInt32(0,!0),BI.V.getInt32(4,!0))}else switch(typeof e){case"string":if("0"==e)return this.ZERO;if(e=e.trim(),!RE_DECIMAL_STR.test(e))throw new Error("string is no integer");var[r,t,a]=int64fromString(e);if(r)throw new Error("signed value");return new _PbULong(t,a);case"number":if(0==e)return this.ZERO;if(!Number.isSafeInteger(e))throw new Error("number is no integer");if(e<0)throw new Error("signed value for ulong");return new _PbULong(e,e/TWO_PWR_32_DBL)}throw new Error("unknown value "+typeof e)}toString(){return BI?this.toBigInt().toString():int64toString(this.lo,this.hi)}toBigInt(){return assertBi(BI),BI.V.setInt32(0,this.lo,!0),BI.V.setInt32(4,this.hi,!0),BI.V.getBigUint64(0,!0)}};let PbULong=_PbULong;PbULong.ZERO=new _PbULong(0,0);const _PbLong=class extends SharedPbLong{static from(e){if(BI)switch(typeof e){case"string":if("0"==e)return this.ZERO;if(""==e)throw new Error("string is no integer");e=BI.C(e);case"number":if(0===e)return this.ZERO;e=BI.C(e);case"bigint":if(!e)return this.ZERO;if(e<BI.MIN)throw new Error("ulong too small");if(e>BI.MAX)throw new Error("ulong too large");return BI.V.setBigInt64(0,e,!0),new _PbLong(BI.V.getInt32(0,!0),BI.V.getInt32(4,!0))}else switch(typeof e){case"string":if("0"==e)return this.ZERO;var r,t,a;if(e=e.trim(),RE_DECIMAL_STR.test(e))return[r,a,t]=int64fromString(e),a=new _PbLong(a,t),r?a.negate():a;throw new Error("string is no integer");case"number":if(0==e)return this.ZERO;if(Number.isSafeInteger(e))return 0<e?new _PbLong(e,e/TWO_PWR_32_DBL):new _PbLong(-e,-e/TWO_PWR_32_DBL).negate();throw new Error("number is no integer")}throw new Error("unknown value "+typeof e)}isNegative(){return 0!=(2147483648&this.hi)}negate(){let e=~this.hi,r=this.lo;return r?r=1+~r:e+=1,new _PbLong(r,e)}toString(){var e;return BI?this.toBigInt().toString():this.isNegative()?"-"+int64toString((e=this.negate()).lo,e.hi):int64toString(this.lo,this.hi)}toBigInt(){return assertBi(BI),BI.V.setInt32(0,this.lo,!0),BI.V.setInt32(4,this.hi,!0),BI.V.getBigInt64(0,!0)}};let PbLong=_PbLong;function assert(e,r){if(!e)throw new Error(r)}PbLong.ZERO=new _PbLong(0,0);const FLOAT32_MAX=34028234663852886e22,FLOAT32_MIN=-34028234663852886e22,UINT32_MAX=4294967295,INT32_MAX=2147483647,INT32_MIN=-2147483648;function assertInt32(e){if("number"!=typeof e)throw new Error("invalid int 32: "+typeof e);if(!Number.isInteger(e)||e>INT32_MAX||e<INT32_MIN)throw new Error("invalid int 32: "+e)}function assertUInt32(e){if("number"!=typeof e)throw new Error("invalid uint 32: "+typeof e);if(!Number.isInteger(e)||e>UINT32_MAX||e<0)throw new Error("invalid uint 32: "+e)}function assertFloat32(e){if("number"!=typeof e)throw new Error("invalid float 32: "+typeof e);if(Number.isFinite(e)&&(e>FLOAT32_MAX||e<FLOAT32_MIN))throw new Error("invalid float 32: "+e)}function reflectionLongConvert(e,r){switch(r){case LongType.BIGINT:return e.toBigInt();case LongType.NUMBER:return e.toNumber();default:return e.toString()}}class ReflectionJsonReader{constructor(e){this.info=e}prepare(){if(void 0===this.fMap){this.fMap={};for(const e of this.info.fields??[])this.fMap[e.name]=e,this.fMap[e.jsonName]=e,this.fMap[e.localName]=e}}assert(e,r,t){if(!e){let e=typeofJsonValue(t);throw"number"!=e&&"boolean"!=e||(e=t.toString()),new Error(`Cannot parse JSON ${e} for ${this.info.typeName}#`+r)}}read(e,r,t){this.prepare();var a,n,s=[];for([a,n]of Object.entries(e)){var i=this.fMap[a];if(!i){if(t.ignoreUnknownFields)continue;throw new Error(`Found unknown field while reading ${this.info.typeName} from JSON format. JSON key: `+a)}var o=i.localName;let e;if(i.oneof){if(s.includes(i.oneof))throw new Error(`Multiple members of the oneof group "${i.oneof}" of ${this.info.typeName} are present in JSON.`);s.push(i.oneof),e=r[i.oneof]={oneofKind:o}}else e=r;if("map"==i.kind){if(null!==n){this.assert(isJsonObject(n),i.name,n);var l,c,f=e[o];for([l,c]of Object.entries(n)){this.assert(null!==c,i.name+" map value",null);let e;switch(i.V.kind){case"message":e=i.V.T().internalJsonRead(c,t);break;case"enum":if(!1===(e=this.enum(i.V.T(),c,i.name,t.ignoreUnknownFields)))continue;break;case"scalar":e=this.scalar(c,i.V.T,i.V.L,i.name)}this.assert(void 0!==e,i.name+" map value",c);let r=l;i.K==ScalarType.BOOL&&(r="true"==r||"false"!=r&&r),f[r=this.scalar(r,i.K,LongType.STRING,i.name).toString()]=e}}}else if(i.repeat){if(null!==n){this.assert(Array.isArray(n),i.name,n);var u=e[o];for(const p of n){this.assert(null!==p,i.name,null);let e;switch(i.kind){case"message":e=i.T().internalJsonRead(p,t);break;case"enum":if(!1===(e=this.enum(i.T(),p,i.name,t.ignoreUnknownFields)))continue;break;case"scalar":e=this.scalar(p,i.T,i.L,i.name)}this.assert(void 0!==e,i.name,n),u.push(e)}}}else switch(i.kind){case"message":null===n&&"google.protobuf.Value"!=i.T().typeName?this.assert(void 0===i.oneof,i.name+" (oneof member)",null):e[o]=i.T().internalJsonRead(n,t,e[o]);break;case"enum":var h=this.enum(i.T(),n,i.name,t.ignoreUnknownFields);!1!==h&&(e[o]=h);break;case"scalar":e[o]=this.scalar(n,i.T,i.L,i.name)}}}enum(r,t,a,n){if("google.protobuf.NullValue"==r[0]&&assert(null===t,`Unable to parse field ${this.info.typeName}#${a}, enum ${r[0]} only accepts null.`),null===t)return 0;switch(typeof t){case"number":return assert(Number.isInteger(t),`Unable to parse field ${this.info.typeName}#${a}, enum can only be integral number, got ${t}.`),t;case"string":let e=t;r[2]&&t.substring(0,r[2].length)===r[2]&&(e=t.substring(r[2].length));var s=r[1][e];return void 0===s&&n?!1:(assert("number"==typeof s,`Unable to parse field ${this.info.typeName}#${a}, enum ${r[0]} has no value for "${t}".`),s)}assert(!1,`Unable to parse field ${this.info.typeName}#${a}, cannot parse enum value from ${typeof t}".`)}scalar(r,t,a,e){let n;try{switch(t){case ScalarType.DOUBLE:case ScalarType.FLOAT:if(null===r)return 0;if("NaN"===r)return Number.NaN;if("Infinity"===r)return Number.POSITIVE_INFINITY;if("-Infinity"===r)return Number.NEGATIVE_INFINITY;if(""===r)n="empty string";else if("string"==typeof r&&r.trim().length!==r.length)n="extra whitespace";else if("string"==typeof r||"number"==typeof r){var s=Number(r);if(Number.isNaN(s))n="not a number";else{if(Number.isFinite(s))return t==ScalarType.FLOAT&&assertFloat32(s),s;n="too large or small"}}break;case ScalarType.INT32:case ScalarType.FIXED32:case ScalarType.SFIXED32:case ScalarType.SINT32:case ScalarType.UINT32:if(null===r)return 0;let e;if("number"==typeof r?e=r:""===r?n="empty string":"string"==typeof r&&(r.trim().length!==r.length?n="extra whitespace":e=Number(r)),void 0===e)break;return(t==ScalarType.UINT32?assertUInt32:assertInt32)(e),e;case ScalarType.INT64:case ScalarType.SFIXED64:case ScalarType.SINT64:if(null===r)return reflectionLongConvert(PbLong.ZERO,a);if("number"!=typeof r&&"string"!=typeof r)break;return reflectionLongConvert(PbLong.from(r),a);case ScalarType.FIXED64:case ScalarType.UINT64:if(null===r)return reflectionLongConvert(PbULong.ZERO,a);if("number"!=typeof r&&"string"!=typeof r)break;return reflectionLongConvert(PbULong.from(r),a);case ScalarType.BOOL:if(null===r)return!1;if("boolean"!=typeof r)break;return r;case ScalarType.STRING:if(null===r)return"";if("string"!=typeof r){n="extra whitespace";break}try{encodeURIComponent(r)}catch(e){0;break}return r;case ScalarType.BYTES:if(null===r||""===r)return new Uint8Array(0);if("string"!=typeof r)break;return base64decode(r)}}catch(e){n=e.message}this.assert(!1,e+(n?" - "+n:""),r)}}class ReflectionJsonWriter{constructor(e){this.fields=e.fields??[]}write(e,r){var t,a,n={},s=e;for(const i of this.fields)i.oneof?(t=s[i.oneof]).oneofKind===i.localName&&(a="scalar"==i.kind||"enum"==i.kind?{...r,emitDefaultValues:!0}:r,assert(void 0!==(t=this.field(i,t[i.localName],a))),n[r.useProtoFieldName?i.name:i.jsonName]=t):void 0!==(a=this.field(i,s[i.localName],r))&&(n[r.useProtoFieldName?i.name:i.jsonName]=a);return n}field(r,t,a){let e=void 0;if("map"==r.kind){assert("object"==typeof t&&null!==t);var n={};switch(r.V.kind){case"scalar":for(var[s,i]of Object.entries(t)){i=this.scalar(r.V.T,i,r.name,!1,!0);assert(void 0!==i),n[s.toString()]=i}break;case"message":var o,l,c=r.V.T();for([o,l]of Object.entries(t)){var f=this.message(c,l,r.name,a);assert(void 0!==f),n[o.toString()]=f}break;case"enum":var u,h,p=r.V.T();for([u,h]of Object.entries(t)){assert(void 0===h||"number"==typeof h);var T=this.enum(p,h,r.name,!1,!0,a.enumAsInteger);assert(void 0!==T),n[u.toString()]=T}}(a.emitDefaultValues||0<Object.keys(n).length)&&(e=n)}else if(r.repeat){assert(Array.isArray(t));var d=[];switch(r.kind){case"scalar":for(let e=0;e<t.length;e++){var y=this.scalar(r.T,t[e],r.name,r.opt,!0);assert(void 0!==y),d.push(y)}break;case"enum":var g=r.T();for(let e=0;e<t.length;e++){assert(void 0===t[e]||"number"==typeof t[e]);var b=this.enum(g,t[e],r.name,r.opt,!0,a.enumAsInteger);assert(void 0!==b),d.push(b)}break;case"message":var m=r.T();for(let e=0;e<t.length;e++){var I=this.message(m,t[e],r.name,a);assert(void 0!==I),d.push(I)}}(a.emitDefaultValues||0<d.length||a.emitDefaultValues)&&(e=d)}else switch(r.kind){case"scalar":e=this.scalar(r.T,t,r.name,r.opt,a.emitDefaultValues);break;case"enum":e=this.enum(r.T(),t,r.name,r.opt,a.emitDefaultValues,a.enumAsInteger);break;case"message":e=this.message(r.T(),t,r.name,a)}return e}enum(e,r,t,a,n,s){if("google.protobuf.NullValue"==e[0])return null;if(void 0===r)assert(a);else if(0!==r||n||a)return assert("number"==typeof r),assert(Number.isInteger(r)),s||!e[1].hasOwnProperty(r)?r:e[2]?e[2]+e[1][r]:e[1][r]}message(e,r,t,a){return void 0===r?a.emitDefaultValues?null:void 0:e.internalJsonWrite(r,a)}scalar(e,r,t,a,n){if(void 0===r)assert(a);else{var s=n||a;switch(e){case ScalarType.INT32:case ScalarType.SFIXED32:case ScalarType.SINT32:return 0===r?s?0:void 0:(assertInt32(r),r);case ScalarType.FIXED32:case ScalarType.UINT32:return 0===r?s?0:void 0:(assertUInt32(r),r);case ScalarType.FLOAT:assertFloat32(r);case ScalarType.DOUBLE:return 0===r?s?0:void 0:(assert("number"==typeof r),Number.isNaN(r)?"NaN":r===Number.POSITIVE_INFINITY?"Infinity":r===Number.NEGATIVE_INFINITY?"-Infinity":r);case ScalarType.STRING:return""===r?s?"":void 0:(assert("string"==typeof r),r);case ScalarType.BOOL:return!1===r?!s&&void 0:(assert("boolean"==typeof r),r);case ScalarType.UINT64:case ScalarType.FIXED64:assert("number"==typeof r||"string"==typeof r||"bigint"==typeof r);var i=PbULong.from(r);return i.isZero()&&!s?void 0:i.toString();case ScalarType.INT64:case ScalarType.SFIXED64:case ScalarType.SINT64:assert("number"==typeof r||"string"==typeof r||"bigint"==typeof r);i=PbLong.from(r);return i.isZero()&&!s?void 0:i.toString();case ScalarType.BYTES:return(assert(r instanceof Uint8Array),r.byteLength)?base64encode(r):s?"":void 0}}}}function reflectionScalarDefault(e,r=LongType.STRING){switch(e){case ScalarType.BOOL:return!1;case ScalarType.UINT64:case ScalarType.FIXED64:return reflectionLongConvert(PbULong.ZERO,r);case ScalarType.INT64:case ScalarType.SFIXED64:case ScalarType.SINT64:return reflectionLongConvert(PbLong.ZERO,r);case ScalarType.DOUBLE:case ScalarType.FLOAT:return 0;case ScalarType.BYTES:return new Uint8Array(0);case ScalarType.STRING:return"";default:return 0}}class ReflectionBinaryReader{constructor(e){this.info=e}prepare(){var e;this.fieldNoToField||(e=this.info.fields??[],this.fieldNoToField=new Map(e.map(e=>[e.no,e])))}read(a,n,s,e){this.prepare();for(var r=void 0===e?a.len:a.pos+e;a.pos<r;){var[t,i]=a.tag(),o=this.fieldNoToField.get(t);if(o){let e=n,r=o.repeat,t=o.localName;switch(o.oneof&&(e=e[o.oneof]).oneofKind!==t&&(e=n[o.oneof]={oneofKind:t}),o.kind){case"scalar":case"enum":var l="enum"==o.kind?ScalarType.INT32:o.T,c="scalar"==o.kind?o.L:void 0;if(r){var f=e[t];if(i==WireType.LengthDelimited&&l!=ScalarType.STRING&&l!=ScalarType.BYTES)for(var u=a.uint32()+a.pos;a.pos<u;)f.push(this.scalar(a,l,c));else f.push(this.scalar(a,l,c))}else e[t]=this.scalar(a,l,c);break;case"message":r?(h=e[t],p=o.T().internalBinaryRead(a,a.uint32(),s),h.push(p)):e[t]=o.T().internalBinaryRead(a,a.uint32(),s,e[t]);break;case"map":var[h,p]=this.mapEntry(o,a,s);e[t][h]=p}}else{var T=s.readUnknownField;if("throw"==T)throw new Error(`Unknown field ${t} (wire type ${i}) for `+this.info.typeName);var d=a.skip(i);!1!==T&&(!0===T?UnknownFieldHandler.onRead:T)(this.info.typeName,n,t,i,d)}}}mapEntry(e,r,t){var a=r.uint32(),n=r.pos+a;let s=void 0,i=void 0;for(;r.pos<n;){var[o,l]=r.tag();switch(o){case 1:s=e.K==ScalarType.BOOL?r.bool().toString():this.scalar(r,e.K,LongType.STRING);break;case 2:switch(e.V.kind){case"scalar":i=this.scalar(r,e.V.T,e.V.L);break;case"enum":i=r.int32();break;case"message":i=e.V.T().internalBinaryRead(r,r.uint32(),t)}break;default:throw new Error(`Unknown field ${o} (wire type ${l}) in map entry for ${this.info.typeName}#`+e.name)}}if(void 0===s&&(a=reflectionScalarDefault(e.K),s=e.K==ScalarType.BOOL?a.toString():a),void 0===i)switch(e.V.kind){case"scalar":i=reflectionScalarDefault(e.V.T,e.V.L);break;case"enum":i=0;break;case"message":i=e.V.T().create()}return[s,i]}scalar(e,r,t){switch(r){case ScalarType.INT32:return e.int32();case ScalarType.STRING:return e.string();case ScalarType.BOOL:return e.bool();case ScalarType.DOUBLE:return e.double();case ScalarType.FLOAT:return e.float();case ScalarType.INT64:return reflectionLongConvert(e.int64(),t);case ScalarType.UINT64:return reflectionLongConvert(e.uint64(),t);case ScalarType.FIXED64:return reflectionLongConvert(e.fixed64(),t);case ScalarType.FIXED32:return e.fixed32();case ScalarType.BYTES:return e.bytes();case ScalarType.UINT32:return e.uint32();case ScalarType.SFIXED32:return e.sfixed32();case ScalarType.SFIXED64:return reflectionLongConvert(e.sfixed64(),t);case ScalarType.SINT32:return e.sint32();case ScalarType.SINT64:return reflectionLongConvert(e.sint64(),t)}}}class ReflectionBinaryWriter{constructor(e){this.info=e}prepare(){var e;this.fields||(e=this.info.fields?this.info.fields.concat():[],this.fields=e.sort((e,r)=>e.no-r.no))}write(n,s,i){this.prepare();for(const u of this.fields){let e,r,t=u.repeat,a=u.localName;if(u.oneof){var o=n[u.oneof];if(o.oneofKind!==a)continue;e=o[a],r=!0}else e=n[a],r=!1;switch(u.kind){case"scalar":case"enum":var l="enum"==u.kind?ScalarType.INT32:u.T;if(t)if(assert(Array.isArray(e)),t==RepeatType.PACKED)this.packed(s,l,u.no,e);else for(const h of e)this.scalar(s,l,u.no,h,!0);else void 0===e?assert(u.opt):this.scalar(s,l,u.no,e,r||u.opt);break;case"message":if(t){assert(Array.isArray(e));for(const p of e)this.message(s,i,u.T(),u.no,p)}else this.message(s,i,u.T(),u.no,e);break;case"map":assert("object"==typeof e&&null!==e);for(var[c,f]of Object.entries(e))this.mapEntry(s,i,u,c,f)}}var e=i.writeUnknownFields;!1!==e&&(!0===e?UnknownFieldHandler.onWrite:e)(this.info.typeName,n,s)}mapEntry(e,r,t,a,n){e.tag(t.no,WireType.LengthDelimited),e.fork();let s=a;switch(t.K){case ScalarType.INT32:case ScalarType.FIXED32:case ScalarType.UINT32:case ScalarType.SFIXED32:case ScalarType.SINT32:s=Number.parseInt(a);break;case ScalarType.BOOL:assert("true"==a||"false"==a),s="true"==a}switch(this.scalar(e,t.K,1,s,!0),t.V.kind){case"scalar":this.scalar(e,t.V.T,2,n,!0);break;case"enum":this.scalar(e,ScalarType.INT32,2,n,!0);break;case"message":this.message(e,r,t.V.T(),2,n)}e.join()}message(e,r,t,a,n){void 0!==n&&(t.internalBinaryWrite(n,e.tag(a,WireType.LengthDelimited).fork(),r),e.join())}scalar(e,r,t,a,n){var[r,s,i]=this.scalarInfo(r,a);i&&!n||(e.tag(t,r),e[s](a))}packed(r,e,t,a){if(a.length){assert(e!==ScalarType.BYTES&&e!==ScalarType.STRING),r.tag(t,WireType.LengthDelimited),r.fork();var[,n]=this.scalarInfo(e);for(let e=0;e<a.length;e++)r[n](a[e]);r.join()}}scalarInfo(e,r){let t=WireType.Varint,a;var n=void 0===r;let s=0===r;switch(e){case ScalarType.INT32:a="int32";break;case ScalarType.STRING:s=n||!r.length,t=WireType.LengthDelimited,a="string";break;case ScalarType.BOOL:s=!1===r,a="bool";break;case ScalarType.UINT32:a="uint32";break;case ScalarType.DOUBLE:t=WireType.Bit64,a="double";break;case ScalarType.FLOAT:t=WireType.Bit32,a="float";break;case ScalarType.INT64:s=n||PbLong.from(r).isZero(),a="int64";break;case ScalarType.UINT64:s=n||PbULong.from(r).isZero(),a="uint64";break;case ScalarType.FIXED64:s=n||PbULong.from(r).isZero(),t=WireType.Bit64,a="fixed64";break;case ScalarType.BYTES:s=n||!r.byteLength,t=WireType.LengthDelimited,a="bytes";break;case ScalarType.FIXED32:t=WireType.Bit32,a="fixed32";break;case ScalarType.SFIXED32:t=WireType.Bit32,a="sfixed32";break;case ScalarType.SFIXED64:s=n||PbLong.from(r).isZero(),t=WireType.Bit64,a="sfixed64";break;case ScalarType.SINT32:a="sint32";break;case ScalarType.SINT64:s=n||PbLong.from(r).isZero(),a="sint64"}return[t,a,n||s]}}function reflectionCreate(e){var r,t={};Object.defineProperty(t,MESSAGE_TYPE,{enumerable:!1,value:e});for(r of e.fields){var a=r.localName;if(!r.opt)if(r.oneof)t[r.oneof]={oneofKind:void 0};else if(r.repeat)t[a]=[];else switch(r.kind){case"scalar":t[a]=reflectionScalarDefault(r.T,r.L);break;case"enum":t[a]=0;break;case"map":t[a]={}}}return t}function reflectionMergePartial(e,r,t){let a,n=t,s;for(var i of e.fields){var o=i.localName;if(i.oneof){var l=n[i.oneof];if(null==(null==l?void 0:l.oneofKind))continue;if(a=l[o],(s=r[i.oneof]).oneofKind=l.oneofKind,null==a){delete s[o];continue}}else if(a=n[o],s=r,null==a)continue;switch(i.repeat&&(s[o].length=a.length),i.kind){case"scalar":case"enum":if(i.repeat)for(let e=0;e<a.length;e++)s[o][e]=a[e];else s[o]=a;break;case"message":var c=i.T();if(i.repeat)for(let e=0;e<a.length;e++)s[o][e]=c.create(a[e]);else void 0===s[o]?s[o]=c.create(a):c.mergePartial(s[o],a);break;case"map":switch(i.V.kind){case"scalar":case"enum":Object.assign(s[o],a);break;case"message":var f,u=i.V.T();for(f of Object.keys(a))s[o][f]=u.create(a[f])}}}}const defaultsWrite$1={emitDefaultValues:!1,enumAsInteger:!1,useProtoFieldName:!1,prettySpaces:0},defaultsRead$1={ignoreUnknownFields:!1};function jsonReadOptions(e){return e?{...defaultsRead$1,...e}:defaultsRead$1}function jsonWriteOptions(e){return e?{...defaultsWrite$1,...e}:defaultsWrite$1}function reflectionEquals(e,r,t){if(r!==t){if(!r||!t)return!1;for(var a of e.fields){var n=a.localName,s=(a.oneof?r[a.oneof]:r)[n],i=(a.oneof?t[a.oneof]:t)[n];switch(a.kind){case"enum":case"scalar":var o="enum"==a.kind?ScalarType.INT32:a.T;if((a.repeat?repeatedPrimitiveEq:primitiveEq)(o,s,i))break;return!1;case"map":if("message"==a.V.kind?repeatedMsgEq(a.V.T(),objectValues(s),objectValues(i)):repeatedPrimitiveEq("enum"==a.V.kind?ScalarType.INT32:a.V.T,objectValues(s),objectValues(i)))break;return!1;case"message":o=a.T();if(a.repeat?repeatedMsgEq(o,s,i):o.equals(s,i))break;return!1}}}return!0}const objectValues=Object.values;function primitiveEq(e,r,t){if(r!==t){if(e!==ScalarType.BYTES)return!1;var a=r,n=t;if(a.length!==n.length)return!1;for(let e=0;e<a.length;e++)if(a[e]!=n[e])return!1}return!0}function repeatedPrimitiveEq(r,t,a){if(t.length!==a.length)return!1;for(let e=0;e<t.length;e++)if(!primitiveEq(r,t[e],a[e]))return!1;return!0}function repeatedMsgEq(r,t,a){if(t.length!==a.length)return!1;for(let e=0;e<t.length;e++)if(!r.equals(t[e],a[e]))return!1;return!0}const defaultsWrite={writeUnknownFields:!0,writerFactory:()=>new BinaryWriter};function binaryWriteOptions(e){return e?{...defaultsWrite,...e}:defaultsWrite}class BinaryWriter{constructor(e){this.stack=[],this.textEncoder=e??new TextEncoder,this.chunks=[],this.buf=[]}finish(){this.chunks.push(new Uint8Array(this.buf));let r=0;for(let e=0;e<this.chunks.length;e++)r+=this.chunks[e].length;var t=new Uint8Array(r);let a=0;for(let e=0;e<this.chunks.length;e++)t.set(this.chunks[e],a),a+=this.chunks[e].length;return this.chunks=[],t}fork(){return this.stack.push({chunks:this.chunks,buf:this.buf}),this.chunks=[],this.buf=[],this}join(){var e=this.finish(),r=this.stack.pop();if(r)return this.chunks=r.chunks,this.buf=r.buf,this.uint32(e.byteLength),this.raw(e);throw new Error("invalid state, fork stack empty")}tag(e,r){return this.uint32((e<<3|r)>>>0)}raw(e){return this.buf.length&&(this.chunks.push(new Uint8Array(this.buf)),this.buf=[]),this.chunks.push(e),this}uint32(e){for(assertUInt32(e);127<e;)this.buf.push(127&e|128),e>>>=7;return this.buf.push(e),this}int32(e){return assertInt32(e),varint32write(e,this.buf),this}bool(e){return this.buf.push(e?1:0),this}bytes(e){return this.uint32(e.byteLength),this.raw(e)}string(e){e=this.textEncoder.encode(e);return this.uint32(e.byteLength),this.raw(e)}float(e){assertFloat32(e);var r=new Uint8Array(4);return new DataView(r.buffer).setFloat32(0,e,!0),this.raw(r)}double(e){var r=new Uint8Array(8);return new DataView(r.buffer).setFloat64(0,e,!0),this.raw(r)}fixed32(e){assertUInt32(e);var r=new Uint8Array(4);return new DataView(r.buffer).setUint32(0,e,!0),this.raw(r)}sfixed32(e){assertInt32(e);var r=new Uint8Array(4);return new DataView(r.buffer).setInt32(0,e,!0),this.raw(r)}sint32(e){return assertInt32(e),varint32write(e=(e<<1^e>>31)>>>0,this.buf),this}sfixed64(e){var r=new Uint8Array(8),t=new DataView(r.buffer),e=PbLong.from(e);return t.setInt32(0,e.lo,!0),t.setInt32(4,e.hi,!0),this.raw(r)}fixed64(e){var r=new Uint8Array(8),t=new DataView(r.buffer),e=PbULong.from(e);return t.setInt32(0,e.lo,!0),t.setInt32(4,e.hi,!0),this.raw(r)}int64(e){e=PbLong.from(e);return varint64write(e.lo,e.hi,this.buf),this}sint64(e){var e=PbLong.from(e),r=e.hi>>31;return varint64write(e.lo<<1^r,(e.hi<<1|e.lo>>>31)^r,this.buf),this}uint64(e){e=PbULong.from(e);return varint64write(e.lo,e.hi,this.buf),this}}const defaultsRead={readUnknownField:!0,readerFactory:e=>new BinaryReader(e)};function binaryReadOptions(e){return e?{...defaultsRead,...e}:defaultsRead}class BinaryReader{constructor(e,r){this.varint64=varint64read,this.uint32=varint32read,this.buf=e,this.len=e.length,this.pos=0,this.view=new DataView(e.buffer,e.byteOffset,e.byteLength),this.textDecoder=r??new TextDecoder("utf-8",{fatal:!0,ignoreBOM:!0})}tag(){var e=this.uint32(),r=e>>>3,e=7&e;if(r<=0||e<0||5<e)throw new Error("illegal tag: field no "+r+" wire type "+e);return[r,e]}skip(e){var r,t=this.pos;switch(e){case WireType.Varint:for(;128&this.buf[this.pos++];);break;case WireType.Bit64:this.pos+=4;case WireType.Bit32:this.pos+=4;break;case WireType.LengthDelimited:var a=this.uint32();this.pos+=a;break;case WireType.StartGroup:for(;(r=this.tag()[1])!==WireType.EndGroup;)this.skip(r);break;default:throw new Error("cant skip wire type "+e)}return this.assertBounds(),this.buf.subarray(t,this.pos)}assertBounds(){if(this.pos>this.len)throw new RangeError("premature EOF")}int32(){return 0|this.uint32()}sint32(){var e=this.uint32();return e>>>1^-(1&e)}int64(){return new PbLong(...this.varint64())}uint64(){return new PbULong(...this.varint64())}sint64(){var[e,r]=this.varint64(),t=-(1&e),e=(e>>>1|(1&r)<<31)^t,r=r>>>1^t;return new PbLong(e,r)}bool(){var[e,r]=this.varint64();return 0!==e||0!==r}fixed32(){return this.view.getUint32((this.pos+=4)-4,!0)}sfixed32(){return this.view.getInt32((this.pos+=4)-4,!0)}fixed64(){return new PbULong(this.sfixed32(),this.sfixed32())}sfixed64(){return new PbLong(this.sfixed32(),this.sfixed32())}float(){return this.view.getFloat32((this.pos+=4)-4,!0)}double(){return this.view.getFloat64((this.pos+=8)-8,!0)}bytes(){var e=this.uint32(),r=this.pos;return this.pos+=e,this.assertBounds(),this.buf.subarray(r,r+e)}string(){return this.textDecoder.decode(this.bytes())}}class MessageType{constructor(e,r,t){this.defaultCheckDepth=16,this.typeName=e,this.fields=r.map(normalizeFieldInfo),this.options=t??{},this.refTypeCheck=new ReflectionTypeCheck(this),this.refJsonReader=new ReflectionJsonReader(this),this.refJsonWriter=new ReflectionJsonWriter(this),this.refBinReader=new ReflectionBinaryReader(this),this.refBinWriter=new ReflectionBinaryWriter(this)}create(e){var r=reflectionCreate(this);return void 0!==e&&reflectionMergePartial(this,r,e),r}clone(e){var r=this.create();return reflectionMergePartial(this,r,e),r}equals(e,r){return reflectionEquals(this,e,r)}is(e,r=this.defaultCheckDepth){return this.refTypeCheck.is(e,r,!1)}isAssignable(e,r=this.defaultCheckDepth){return this.refTypeCheck.is(e,r,!0)}mergePartial(e,r){reflectionMergePartial(this,e,r)}fromBinary(e,r){r=binaryReadOptions(r);return this.internalBinaryRead(r.readerFactory(e),e.byteLength,r)}fromJson(e,r){return this.internalJsonRead(e,jsonReadOptions(r))}fromJsonString(e,r){e=JSON.parse(e);return this.fromJson(e,r)}toJson(e,r){return this.internalJsonWrite(e,jsonWriteOptions(r))}toJsonString(e,r){e=this.toJson(e,r);return JSON.stringify(e,null,(null==r?void 0:r.prettySpaces)??0)}toBinary(e,r){r=binaryWriteOptions(r);return this.internalBinaryWrite(e,r.writerFactory(),r).finish()}internalJsonRead(e,r,t){if(null===e||"object"!=typeof e||Array.isArray(e))throw new Error(`Unable to parse message ${this.typeName} from JSON ${typeofJsonValue(e)}.`);return t=t??this.create(),this.refJsonReader.read(e,t,r),t}internalJsonWrite(e,r){return this.refJsonWriter.write(e,r)}internalBinaryWrite(e,r,t){return this.refBinWriter.write(e,r,t),r}internalBinaryRead(e,r,t,a){a=a??this.create();return this.refBinReader.read(e,a,t,r),a}}
let md5;!function(){"use strict";function t(t){if(t)d[0]=d[16]=d[1]=d[2]=d[3]=d[4]=d[5]=d[6]=d[7]=d[8]=d[9]=d[10]=d[11]=d[12]=d[13]=d[14]=d[15]=0,this.blocks=d,this.buffer8=l;else if(a){var r=new ArrayBuffer(68);this.buffer8=new Uint8Array(r),this.blocks=new Uint32Array(r)}else this.blocks=[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];this.h0=this.h1=this.h2=this.h3=this.start=this.bytes=this.hBytes=0,this.finalized=this.hashed=!1,this.first=!0}var r="input is invalid type",e="object"==typeof window,i=e?window:{};i.JS_MD5_NO_WINDOW&&(e=!1);var s=!e&&"object"==typeof self,h=!i.JS_MD5_NO_NODE_JS&&"object"==typeof process&&process.versions&&process.versions.node;h?i=global:s&&(i=self);var f=!i.JS_MD5_NO_COMMON_JS&&"object"==typeof module&&module.exports,o="function"==typeof define&&define.amd,a=!i.JS_MD5_NO_ARRAY_BUFFER&&"undefined"!=typeof ArrayBuffer,n="0123456789abcdef".split(""),u=[128,32768,8388608,-2147483648],y=[0,8,16,24],c=["hex","array","digest","buffer","arrayBuffer","base64"],p="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".split(""),d=[],l;if(a){var A=new ArrayBuffer(68);l=new Uint8Array(A),d=new Uint32Array(A)}!i.JS_MD5_NO_NODE_JS&&Array.isArray||(Array.isArray=function(t){return"[object Array]"===Object.prototype.toString.call(t)}),!a||!i.JS_MD5_NO_ARRAY_BUFFER_IS_VIEW&&ArrayBuffer.isView||(ArrayBuffer.isView=function(t){return"object"==typeof t&&t.buffer&&t.buffer.constructor===ArrayBuffer});var b=function(r){return function(e){return new t(!0).update(e)[r]()}},v=function(){var r=b("hex");h&&(r=w(r)),r.create=function(){return new t},r.update=function(t){return r.create().update(t)};for(var e=0;e<c.length;++e){var i=c[e];r[i]=b(i)}return r},w=function(t){var e=eval("require('crypto')"),i=eval("require('buffer').Buffer"),s=function(s){if("string"==typeof s)return e.createHash("md5").update(s,"utf8").digest("hex");if(null===s||void 0===s)throw r;return s.constructor===ArrayBuffer&&(s=new Uint8Array(s)),Array.isArray(s)||ArrayBuffer.isView(s)||s.constructor===i?e.createHash("md5").update(new i(s)).digest("hex"):t(s)};return s};t.prototype.update=function(t){if(!this.finalized){var e,i=typeof t;if("string"!==i){if("object"!==i)throw r;if(null===t)throw r;if(a&&t.constructor===ArrayBuffer)t=new Uint8Array(t);else if(!(Array.isArray(t)||a&&ArrayBuffer.isView(t)))throw r;e=!0}for(var s,h,f=0,o=t.length,n=this.blocks,u=this.buffer8;f<o;){if(this.hashed&&(this.hashed=!1,n[0]=n[16],n[16]=n[1]=n[2]=n[3]=n[4]=n[5]=n[6]=n[7]=n[8]=n[9]=n[10]=n[11]=n[12]=n[13]=n[14]=n[15]=0),e)if(a)for(h=this.start;f<o&&h<64;++f)u[h++]=t[f];else for(h=this.start;f<o&&h<64;++f)n[h>>2]|=t[f]<<y[3&h++];else if(a)for(h=this.start;f<o&&h<64;++f)(s=t.charCodeAt(f))<128?u[h++]=s:s<2048?(u[h++]=192|s>>6,u[h++]=128|63&s):s<55296||s>=57344?(u[h++]=224|s>>12,u[h++]=128|s>>6&63,u[h++]=128|63&s):(s=65536+((1023&s)<<10|1023&t.charCodeAt(++f)),u[h++]=240|s>>18,u[h++]=128|s>>12&63,u[h++]=128|s>>6&63,u[h++]=128|63&s);else for(h=this.start;f<o&&h<64;++f)(s=t.charCodeAt(f))<128?n[h>>2]|=s<<y[3&h++]:s<2048?(n[h>>2]|=(192|s>>6)<<y[3&h++],n[h>>2]|=(128|63&s)<<y[3&h++]):s<55296||s>=57344?(n[h>>2]|=(224|s>>12)<<y[3&h++],n[h>>2]|=(128|s>>6&63)<<y[3&h++],n[h>>2]|=(128|63&s)<<y[3&h++]):(s=65536+((1023&s)<<10|1023&t.charCodeAt(++f)),n[h>>2]|=(240|s>>18)<<y[3&h++],n[h>>2]|=(128|s>>12&63)<<y[3&h++],n[h>>2]|=(128|s>>6&63)<<y[3&h++],n[h>>2]|=(128|63&s)<<y[3&h++]);this.lastByteIndex=h,this.bytes+=h-this.start,h>=64?(this.start=h-64,this.hash(),this.hashed=!0):this.start=h}return this.bytes>4294967295&&(this.hBytes+=this.bytes/4294967296<<0,this.bytes=this.bytes%4294967296),this}},t.prototype.finalize=function(){if(!this.finalized){this.finalized=!0;var t=this.blocks,r=this.lastByteIndex;t[r>>2]|=u[3&r],r>=56&&(this.hashed||this.hash(),t[0]=t[16],t[16]=t[1]=t[2]=t[3]=t[4]=t[5]=t[6]=t[7]=t[8]=t[9]=t[10]=t[11]=t[12]=t[13]=t[14]=t[15]=0),t[14]=this.bytes<<3,t[15]=this.hBytes<<3|this.bytes>>>29,this.hash()}},t.prototype.hash=function(){var t,r,e,i,s,h,f=this.blocks;this.first?r=((r=((t=((t=f[0]-680876937)<<7|t>>>25)-271733879<<0)^(e=((e=(-271733879^(i=((i=(-1732584194^2004318071&t)+f[1]-117830708)<<12|i>>>20)+t<<0)&(-271733879^t))+f[2]-1126478375)<<17|e>>>15)+i<<0)&(i^t))+f[3]-1316259209)<<22|r>>>10)+e<<0:(t=this.h0,r=this.h1,e=this.h2,r=((r+=((t=((t+=((i=this.h3)^r&(e^i))+f[0]-680876936)<<7|t>>>25)+r<<0)^(e=((e+=(r^(i=((i+=(e^t&(r^e))+f[1]-389564586)<<12|i>>>20)+t<<0)&(t^r))+f[2]+606105819)<<17|e>>>15)+i<<0)&(i^t))+f[3]-1044525330)<<22|r>>>10)+e<<0),r=((r+=((t=((t+=(i^r&(e^i))+f[4]-176418897)<<7|t>>>25)+r<<0)^(e=((e+=(r^(i=((i+=(e^t&(r^e))+f[5]+1200080426)<<12|i>>>20)+t<<0)&(t^r))+f[6]-1473231341)<<17|e>>>15)+i<<0)&(i^t))+f[7]-45705983)<<22|r>>>10)+e<<0,r=((r+=((t=((t+=(i^r&(e^i))+f[8]+1770035416)<<7|t>>>25)+r<<0)^(e=((e+=(r^(i=((i+=(e^t&(r^e))+f[9]-1958414417)<<12|i>>>20)+t<<0)&(t^r))+f[10]-42063)<<17|e>>>15)+i<<0)&(i^t))+f[11]-1990404162)<<22|r>>>10)+e<<0,r=((r+=((t=((t+=(i^r&(e^i))+f[12]+1804603682)<<7|t>>>25)+r<<0)^(e=((e+=(r^(i=((i+=(e^t&(r^e))+f[13]-40341101)<<12|i>>>20)+t<<0)&(t^r))+f[14]-1502002290)<<17|e>>>15)+i<<0)&(i^t))+f[15]+1236535329)<<22|r>>>10)+e<<0,r=((r+=((i=((i+=(r^e&((t=((t+=(e^i&(r^e))+f[1]-165796510)<<5|t>>>27)+r<<0)^r))+f[6]-1069501632)<<9|i>>>23)+t<<0)^t&((e=((e+=(t^r&(i^t))+f[11]+643717713)<<14|e>>>18)+i<<0)^i))+f[0]-373897302)<<20|r>>>12)+e<<0,r=((r+=((i=((i+=(r^e&((t=((t+=(e^i&(r^e))+f[5]-701558691)<<5|t>>>27)+r<<0)^r))+f[10]+38016083)<<9|i>>>23)+t<<0)^t&((e=((e+=(t^r&(i^t))+f[15]-660478335)<<14|e>>>18)+i<<0)^i))+f[4]-405537848)<<20|r>>>12)+e<<0,r=((r+=((i=((i+=(r^e&((t=((t+=(e^i&(r^e))+f[9]+568446438)<<5|t>>>27)+r<<0)^r))+f[14]-1019803690)<<9|i>>>23)+t<<0)^t&((e=((e+=(t^r&(i^t))+f[3]-187363961)<<14|e>>>18)+i<<0)^i))+f[8]+1163531501)<<20|r>>>12)+e<<0,r=((r+=((i=((i+=(r^e&((t=((t+=(e^i&(r^e))+f[13]-1444681467)<<5|t>>>27)+r<<0)^r))+f[2]-51403784)<<9|i>>>23)+t<<0)^t&((e=((e+=(t^r&(i^t))+f[7]+1735328473)<<14|e>>>18)+i<<0)^i))+f[12]-1926607734)<<20|r>>>12)+e<<0,r=((r+=((h=(i=((i+=((s=r^e)^(t=((t+=(s^i)+f[5]-378558)<<4|t>>>28)+r<<0))+f[8]-2022574463)<<11|i>>>21)+t<<0)^t)^(e=((e+=(h^r)+f[11]+1839030562)<<16|e>>>16)+i<<0))+f[14]-35309556)<<23|r>>>9)+e<<0,r=((r+=((h=(i=((i+=((s=r^e)^(t=((t+=(s^i)+f[1]-1530992060)<<4|t>>>28)+r<<0))+f[4]+1272893353)<<11|i>>>21)+t<<0)^t)^(e=((e+=(h^r)+f[7]-155497632)<<16|e>>>16)+i<<0))+f[10]-1094730640)<<23|r>>>9)+e<<0,r=((r+=((h=(i=((i+=((s=r^e)^(t=((t+=(s^i)+f[13]+681279174)<<4|t>>>28)+r<<0))+f[0]-358537222)<<11|i>>>21)+t<<0)^t)^(e=((e+=(h^r)+f[3]-722521979)<<16|e>>>16)+i<<0))+f[6]+76029189)<<23|r>>>9)+e<<0,r=((r+=((h=(i=((i+=((s=r^e)^(t=((t+=(s^i)+f[9]-640364487)<<4|t>>>28)+r<<0))+f[12]-421815835)<<11|i>>>21)+t<<0)^t)^(e=((e+=(h^r)+f[15]+530742520)<<16|e>>>16)+i<<0))+f[2]-995338651)<<23|r>>>9)+e<<0,r=((r+=((i=((i+=(r^((t=((t+=(e^(r|~i))+f[0]-198630844)<<6|t>>>26)+r<<0)|~e))+f[7]+1126891415)<<10|i>>>22)+t<<0)^((e=((e+=(t^(i|~r))+f[14]-1416354905)<<15|e>>>17)+i<<0)|~t))+f[5]-57434055)<<21|r>>>11)+e<<0,r=((r+=((i=((i+=(r^((t=((t+=(e^(r|~i))+f[12]+1700485571)<<6|t>>>26)+r<<0)|~e))+f[3]-1894986606)<<10|i>>>22)+t<<0)^((e=((e+=(t^(i|~r))+f[10]-1051523)<<15|e>>>17)+i<<0)|~t))+f[1]-2054922799)<<21|r>>>11)+e<<0,r=((r+=((i=((i+=(r^((t=((t+=(e^(r|~i))+f[8]+1873313359)<<6|t>>>26)+r<<0)|~e))+f[15]-30611744)<<10|i>>>22)+t<<0)^((e=((e+=(t^(i|~r))+f[6]-1560198380)<<15|e>>>17)+i<<0)|~t))+f[13]+1309151649)<<21|r>>>11)+e<<0,r=((r+=((i=((i+=(r^((t=((t+=(e^(r|~i))+f[4]-145523070)<<6|t>>>26)+r<<0)|~e))+f[11]-1120210379)<<10|i>>>22)+t<<0)^((e=((e+=(t^(i|~r))+f[2]+718787259)<<15|e>>>17)+i<<0)|~t))+f[9]-343485551)<<21|r>>>11)+e<<0,this.first?(this.h0=t+1732584193<<0,this.h1=r-271733879<<0,this.h2=e-1732584194<<0,this.h3=i+271733878<<0,this.first=!1):(this.h0=this.h0+t<<0,this.h1=this.h1+r<<0,this.h2=this.h2+e<<0,this.h3=this.h3+i<<0)},t.prototype.hex=function(){this.finalize();var t=this.h0,r=this.h1,e=this.h2,i=this.h3;return n[t>>4&15]+n[15&t]+n[t>>12&15]+n[t>>8&15]+n[t>>20&15]+n[t>>16&15]+n[t>>28&15]+n[t>>24&15]+n[r>>4&15]+n[15&r]+n[r>>12&15]+n[r>>8&15]+n[r>>20&15]+n[r>>16&15]+n[r>>28&15]+n[r>>24&15]+n[e>>4&15]+n[15&e]+n[e>>12&15]+n[e>>8&15]+n[e>>20&15]+n[e>>16&15]+n[e>>28&15]+n[e>>24&15]+n[i>>4&15]+n[15&i]+n[i>>12&15]+n[i>>8&15]+n[i>>20&15]+n[i>>16&15]+n[i>>28&15]+n[i>>24&15]},t.prototype.toString=t.prototype.hex,t.prototype.digest=function(){this.finalize();var t=this.h0,r=this.h1,e=this.h2,i=this.h3;return[255&t,t>>8&255,t>>16&255,t>>24&255,255&r,r>>8&255,r>>16&255,r>>24&255,255&e,e>>8&255,e>>16&255,e>>24&255,255&i,i>>8&255,i>>16&255,i>>24&255]},t.prototype.array=t.prototype.digest,t.prototype.arrayBuffer=function(){this.finalize();var t=new ArrayBuffer(16),r=new Uint32Array(t);return r[0]=this.h0,r[1]=this.h1,r[2]=this.h2,r[3]=this.h3,t},t.prototype.buffer=t.prototype.arrayBuffer,t.prototype.base64=function(){for(var t,r,e,i="",s=this.array(),h=0;h<15;)t=s[h++],r=s[h++],e=s[h++],i+=p[t>>>2]+p[63&(t<<4|r>>>4)]+p[63&(r<<2|e>>>6)]+p[63&e];return t=s[h],i+=p[t>>>2]+p[t<<4&63]+"=="};var _=v();f?module.exports=_:(md5=i.md5=_,o&&define(function(){return _}))}();
class ColorLyricsResponse$Type extends MessageType{constructor(){super("ColorLyricsResponse",[{no:1,name:"lyrics",kind:"message",T:()=>LyricsResponse}])}create(e){var n={};return globalThis.Object.defineProperty(n,MESSAGE_TYPE,{enumerable:!1,value:this}),void 0!==e&&reflectionMergePartial(this,n,e),n}internalBinaryRead(e,n,r,i){for(var a=null!=i?i:this.create(),t=e.pos+n;e.pos<t;){var[s,l]=e.tag();if(1===s)a.lyrics=LyricsResponse.internalBinaryRead(e,e.uint32(),r,a.lyrics);else{var o=r.readUnknownField;if("throw"===o)throw new globalThis.Error(`Unknown field ${s} (wire type ${l}) for `+this.typeName);var d=e.skip(l);!1!==o&&(!0===o?UnknownFieldHandler.onRead:o)(this.typeName,a,s,l,d)}}return a}internalBinaryWrite(e,n,r){e.lyrics&&LyricsResponse.internalBinaryWrite(e.lyrics,n.tag(1,WireType.LengthDelimited).fork(),r).join();r=r.writeUnknownFields;return!1!==r&&(1==r?UnknownFieldHandler.onWrite:r)(this.typeName,e,n),n}}const ColorLyricsResponse=new ColorLyricsResponse$Type;class LyricsResponse$Type extends MessageType{constructor(){super("LyricsResponse",[{no:2,name:"lines",kind:"message",repeat:1,T:()=>LyricsLine},{no:9,name:"alternatives",kind:"message",repeat:1,T:()=>Alternative},{no:10,name:"language",kind:"scalar",T:9}])}create(e){var n={lines:[],alternatives:[],language:""};return globalThis.Object.defineProperty(n,MESSAGE_TYPE,{enumerable:!1,value:this}),void 0!==e&&reflectionMergePartial(this,n,e),n}internalBinaryRead(e,n,r,i){for(var a=null!=i?i:this.create(),t=e.pos+n;e.pos<t;){var[s,l]=e.tag();switch(s){case 2:a.lines.push(LyricsLine.internalBinaryRead(e,e.uint32(),r));break;case 9:a.alternatives.push(Alternative.internalBinaryRead(e,e.uint32(),r));break;case 10:a.language=e.string();break;default:var o=r.readUnknownField;if("throw"===o)throw new globalThis.Error(`Unknown field ${s} (wire type ${l}) for `+this.typeName);var d=e.skip(l);!1!==o&&(!0===o?UnknownFieldHandler.onRead:o)(this.typeName,a,s,l,d)}}return a}internalBinaryWrite(n,r,i){for(let e=0;e<n.lines.length;e++)LyricsLine.internalBinaryWrite(n.lines[e],r.tag(2,WireType.LengthDelimited).fork(),i).join();for(let e=0;e<n.alternatives.length;e++)Alternative.internalBinaryWrite(n.alternatives[e],r.tag(9,WireType.LengthDelimited).fork(),i).join();""!==n.language&&r.tag(10,WireType.LengthDelimited).string(n.language);var e=i.writeUnknownFields;return!1!==e&&(1==e?UnknownFieldHandler.onWrite:e)(this.typeName,n,r),r}}const LyricsResponse=new LyricsResponse$Type;class LyricsLine$Type extends MessageType{constructor(){super("LyricsLine",[{no:1,name:"startTimeMs",kind:"scalar",T:3},{no:2,name:"words",kind:"scalar",T:9},{no:4,name:"endTimeMs",kind:"scalar",T:3}])}create(e){var n={startTimeMs:"0",words:"",endTimeMs:"0"};return globalThis.Object.defineProperty(n,MESSAGE_TYPE,{enumerable:!1,value:this}),void 0!==e&&reflectionMergePartial(this,n,e),n}internalBinaryRead(e,n,r,i){for(var a=null!=i?i:this.create(),t=e.pos+n;e.pos<t;){var[s,l]=e.tag();switch(s){case 1:a.startTimeMs=e.int64().toString();break;case 2:a.words=e.string();break;case 4:a.endTimeMs=e.int64().toString();break;default:var o=r.readUnknownField;if("throw"===o)throw new globalThis.Error(`Unknown field ${s} (wire type ${l}) for `+this.typeName);var d=e.skip(l);!1!==o&&(!0===o?UnknownFieldHandler.onRead:o)(this.typeName,a,s,l,d)}}return a}internalBinaryWrite(e,n,r){"0"!==e.startTimeMs&&n.tag(1,WireType.Varint).int64(e.startTimeMs),""!==e.words&&n.tag(2,WireType.LengthDelimited).string(e.words),"0"!==e.endTimeMs&&n.tag(4,WireType.Varint).int64(e.endTimeMs);r=r.writeUnknownFields;return!1!==r&&(1==r?UnknownFieldHandler.onWrite:r)(this.typeName,e,n),n}}const LyricsLine=new LyricsLine$Type;class Alternative$Type extends MessageType{constructor(){super("Alternative",[{no:1,name:"language",kind:"scalar",T:9},{no:2,name:"lines",kind:"scalar",repeat:2,T:9}])}create(e){var n={language:"",lines:[]};return globalThis.Object.defineProperty(n,MESSAGE_TYPE,{enumerable:!1,value:this}),void 0!==e&&reflectionMergePartial(this,n,e),n}internalBinaryRead(e,n,r,i){for(var a=null!=i?i:this.create(),t=e.pos+n;e.pos<t;){var[s,l]=e.tag();switch(s){case 1:a.language=e.string();break;case 2:a.lines.push(e.string());break;default:var o=r.readUnknownField;if("throw"===o)throw new globalThis.Error(`Unknown field ${s} (wire type ${l}) for `+this.typeName);var d=e.skip(l);!1!==o&&(!0===o?UnknownFieldHandler.onRead:o)(this.typeName,a,s,l,d)}}return a}internalBinaryWrite(n,r,e){""!==n.language&&r.tag(1,WireType.LengthDelimited).string(n.language);for(let e=0;e<n.lines.length;e++)r.tag(2,WireType.LengthDelimited).string(n.lines[e]);e=e.writeUnknownFields;return!1!==e&&(1==e?UnknownFieldHandler.onWrite:e)(this.typeName,n,r),r}}const Alternative=new Alternative$Type;
const notifyName = "spotify歌词翻译2023.10.04-1";
const resStatus = $response.status ? $response.status : $response.statusCode;
const commonApi = new Env(notifyName);
const isQX = commonApi.isQuanX();

// 每一步外部请求的最长等待时间（秒），超时或失败立刻原样放行
const NET_TIMEOUT = 5;

// timeout 单位按平台区分：Loon 官方 Script API 为毫秒（默认 5000），
// Surge / Stash / QX 为秒。只在 Loon 上把秒换算成毫秒，避免 5 被当成 5 毫秒立刻超时。
if (commonApi.isLoon()) {
    for (const method of ['get', 'post']) {
        const original = commonApi[method].bind(commonApi);
        commonApi[method] = (opts, callback) => {
            if (opts && typeof opts === 'object' && typeof opts.timeout === 'number') {
                opts = { ...opts, timeout: opts.timeout * 1000 };
            }
            return original(opts, callback);
        };
    }
}

// ============ 通用小工具 ============

// 读请求头（不区分大小写）
function getHeader(headers, name) {
    if (!headers) return "";
    if (headers[name]) return headers[name];
    const lower = name.toLowerCase();
    for (const k in headers) {
        if (k.toLowerCase() === lower) return headers[k];
    }
    return "";
}

// 解析模块参数 appid / securityKey（与原版一致）
// QX：参数在脚本 URL 的 # 后面，QX 放到 $environment.variables
function parseArguments() {
    if (typeof $argument !== 'undefined' && $argument) {
        try {
            if (typeof $argument === 'object' && $argument !== null) {
                // Loon 新语法对象参数：{${vendor}, ...} 直接传对象，字段值保留原类型
                Object.assign(options, $argument);
            } else {
                // 字符串参数（QX / Stash / 旧版 Loon）：vendor=Google&msKey=... 按 & 和 = 切开
                const params = Object.fromEntries(String($argument).split('&').map(item => item.split('=')));
                Object.assign(options, params);
            }
        } catch (error) {
            errMsg('$argument解析失败', $argument);
        }
    } else if (typeof $environment !== 'undefined' && $environment.variables) {
        try {
            Object.assign(options, $environment.variables);
        } catch (error) {
            errMsg('$environment.variables解析失败', JSON.stringify($environment.variables));
        }
    }
}

// 翻译源（归一化：去空格、转小写；不是 microsoft/baidu 就当 Google）
function vendorName() {
    const v = String(options.vendor || 'Google').trim().toLowerCase();
    if (v.indexOf('微软') >= 0 || v === 'microsoft') return 'microsoft';
    if (v.indexOf('百度') >= 0 || v === 'baidu') return 'baidu';
    return 'google';
}

// 日志等级：OFF(0) 什么都不弹、ERROR(1) 只弹报错、WARN(2) 报错+警告（默认）、INFO(3) 再多弹提示、DEBUG(4) 全都弹、ALL(5) 和 DEBUG 一样
// 没填 logLevel 时按旧 debug 开关兼容：debug=true 相当于 DEBUG，debug=false 相当于 WARN
const LOG_LEVELS = { 'OFF': 0, 'ERROR': 1, 'WARN': 2, 'INFO': 3, 'DEBUG': 4, 'ALL': 5 };
function logLevelNum() {
    const rawLv = String(options.logLevel || '').trim();
    const lvMap = { '只弹报错': 'WARN', '报错加来源': 'INFO', '全部': 'DEBUG' };
    const lv = lvMap[rawLv] || rawLv.toUpperCase();
    if (lv in LOG_LEVELS) return LOG_LEVELS[lv];
    if (String(options.debug || '').trim().toLowerCase() === 'true') return 4;
    return 2;
}
function logMsg(level, title, body) {
    if (logLevelNum() >= LOG_LEVELS[level]) commonApi.msg(notifyName, title, body);
}
function errMsg(title, body) { logMsg('ERROR', title, body); }
// 缺失必填密钥提醒：不走 logLevel，缺了就一定弹；1 小时内只弹一次，免得每首歌都弹
function missingKeyMsg(title, body) {
    try {
        const now = Date.now();
        const last = Number(commonApi.getdata('spotify-lyric-missing-key-at') || 0);
        if (last && now - last < 3600000) return;
        commonApi.setdata(String(now), 'spotify-lyric-missing-key-at');
    } catch (e) {}
    try { commonApi.msg(notifyName, title, body); } catch (e) {}
}
function infoMsg(title, body) { logMsg('INFO', title, body); }
function dbgMsg(title, body) { logMsg('DEBUG', title, body); }

// 歌词类型：Types 参数含 Translate 就翻译，含 External 就补词；默认两者都做
function doTranslate() { return switchOn('lyricTranslate'); }
function doExternal() { return false; }

// 源语言 / 目标语言（归一化成大写；写错了默认 AUTO / ZH）
function sourceLang() {
    const l = String(options.sourceLang || 'AUTO').trim().toUpperCase();
    return (l in LANG_GOOGLE) ? l : 'AUTO';
}
function targetLang() { return 'ZH'; } // 不设语言选项，统一全部翻译成中文
// 源语言多选：每种语言一个开关（srcZH/srcEN/...），默认全开=全部翻；
// 关掉的语言不翻译、原样返回。没传开关参数时（QX）默认全开。
const SRC_SWITCHES = { 'ZH-HANS': 'srcZH', 'ZH-HANT': 'srcZH', EN: 'srcEN', JA: 'srcJA', KO: 'srcKO' }; // 中文只留一个开关，简繁都由 srcZH 管
function switchOn(key) {
    const v = options[key];
    if (v === undefined || v === null || v === '') return true;
    return v === true || String(v).trim().toLowerCase() === 'true';
}
function srcEnabled(code) {
    if (switchOn('srcAll')) return true;
    if ((code === 'ZH-HANS' || code === 'ZH-HANT') && switchOn('srcZH')) return true;
    const key = SRC_SWITCHES[code];
    if (!key) return false;
    return switchOn(key);
}
// 繁简区分：数字符特征，繁体字多判繁体，简体字多判简体，分不出默认简体
function classifyChinese(text) {
    const hant = (text.match(/[妳們這裡麼為愛國來時會說對開關門問題點過還進遠運邊達選適連緒執義姊薹風雲龍馬鳥魚書長門見貝頁頭發後裡麼麼]/g) || []).length;
    const hans = (text.match(/[们这里么为爱国来时会说对开关门问题点过还进远运边达选适连绪执义风云龙马鸟鱼书长见贝页头发后]/g) || []).length;
    return hant > hans ? 'ZH-HANT' : 'ZH-HANS';
}
// 识别歌词语言：先看 Spotify 给的 language，再按文字特征兜底（假名日语/谚文韩语/汉字中文/高棉文）
function detectSrcLang(obj) {
    const lang = String((obj && obj.lyrics && obj.lyrics.language) || '').trim().toLowerCase();
    const map = { 'zh-hans': 'ZH-HANS', 'zh-cn': 'ZH-HANS', 'zh-hant': 'ZH-HANT', 'zh-tw': 'ZH-HANT', 'zh-hk': 'ZH-HANT', en: 'EN', ja: 'JA', ko: 'KO', de: 'DE', fr: 'FR', es: 'ES', tr: 'TR', km: 'KM' };
    if (map[lang]) return map[lang];
    const text = ((obj && obj.lyrics && obj.lyrics.lines) || []).map(l => l.words || '').join('');
    const total = text.replace(/\s/g, '').length;
    if (!total) return 'EN';
    if ((text.match(/[\u3040-\u30ff]/g) || []).length / total > 0.05) return 'JA';
    if ((text.match(/[\uac00-\ud7a3]/g) || []).length / total > 0.05) return 'KO';
    if ((text.match(/[\u1780-\u17ff]/g) || []).length / total > 0.05) return 'KM';
    if ((text.match(/[\u4e00-\u9fa5]/g) || []).length / total > 0.3) return classifyChinese(text);
    return 'EN';
}
// 目标语言是不是中文（ZH / ZH-HANS / ZH-HANT）
function targetIsChinese() {
    const t = targetLang();
    return t === 'ZH' || t === 'ZH-HANS' || t === 'ZH-HANT';
}
// 翻译后写回 lyrics.language：中文一律 z1，其他语言用小写 ISO 代码
function spotifyLangCode() {
    if (targetIsChinese()) return 'z1';
    return targetLang().toLowerCase();
}

// 按目标状态码返回改写后的 protobuf；不传状态码时保持原状（用于正常 200 流程）
function finishWithBody(body, targetStatus) {
    if (isQX) {
        const bytes = body.buffer.slice(body.byteOffset, body.byteLength + body.byteOffset);
        if (targetStatus) $done({status: targetStatus, bodyBytes: bytes});
        else $done({bodyBytes: bytes});
    } else {
        if (targetStatus) $done({status: targetStatus, body});
        else $done({body});
    }
}

// 繁转简补丁：谷歌/百度/微软翻译都不把「妳」转成「你」（妳是女性专用的「你」，简体里没有这个字，一律用「你」）
// 实测：clients5 无论 sl=auto 还是 sl=zh-TW，緒/執/義等都正常转简体，唯独妳、姊、薹原样返回
// 谷歌把妳（女性专用的“你”）、姊（年长的“姐”）、薹（苔）当成独立的词，不当繁简字形差异
// 翻译结果里残留的妳/妳們一律转成你/你们，姊转成姐，薹转成苔；只动译文（大字），原文（小字 alternatives）不动
function simplifyPronoun(s) {
    return String(s).replace(/妳們/g, '你们').replace(/妳/g, '你').replace(/姊/g, '姐').replace(/薹/g, '苔');
}

// ============ 翻译（三源切换：Google 免费免密钥 / Microsoft / Baidu）============
// 入参：已构造好的 ColorLyricsResponse 对象；targetStatus：补词流程传 200，正常流程不传
// 翻译源由模块参数 vendor 决定，默认 Google；各翻译源回调回一个 Map（原文行 -> 译文行），失败回 null
function translateLyrics(colorLyricsResponseObj, targetStatus) {
    parseArguments();
    const detected = detectSrcLang(colorLyricsResponseObj);
    const vendor = vendorName();
    const src = detected;
    const tgt = targetLang();
    const queryLines = colorLyricsResponseObj.lyrics.lines
        .map(x => x.words)
        .filter(words => words && words !== '♪')
        .filter((v, i, a) => a.indexOf(v) === i);
    const query = queryLines.join('\n');
    const onResult = (transMap, actualVendor) => {
        if (!transMap || !transMap.size) { errMsg('歌词翻译', '翻译失败，歌词保持原文'); $done({}); return; }
        console.log('翻译成功');
        // 翻译来源通知：每次翻译成功都弹一条，告诉用户这首歌是谁翻的（谷歌/微软/百度），方便确认参数改没改对
        // 走 INFO 级：日志等级 INFO（默认+来源）与 DEBUG（全部）时显示，WARN（默认）时不显示
        const vendorCN = { 'google': '谷歌', 'microsoft': '微软', 'baidu': '百度' }[actualVendor || vendor] || (actualVendor || vendor);
        infoMsg('歌词翻译', '来自' + vendorCN + '翻译');
        // 双语直接写进主歌词：每行原文在上、中文译文在下；alternatives 同时保留译文
        const transWords = colorLyricsResponseObj.lyrics.lines.map(line =>
            simplifyPronoun(transMap.get(line.words) || line.words || ''));
        colorLyricsResponseObj.lyrics.lines = colorLyricsResponseObj.lyrics.lines.map((line, i) => {
            const orig = line.words || '';
            const trans = transWords[i] || '';
            const words = (orig && trans && trans !== orig) ? orig + '\n' + trans : (trans || orig);
            return Object.assign({}, line, { words });
        });
        colorLyricsResponseObj.lyrics.alternatives = [{ language: spotifyLangCode(), lines: transWords }];
        colorLyricsResponseObj.lyrics.language = spotifyLangCode();
        // 构造新数据
        const body = ColorLyricsResponse.toBinary(colorLyricsResponseObj);
        finishWithBody(body, targetStatus);
    };
    if (vendor === 'microsoft') translateMicrosoft(query, queryLines, (m) => {
        if (m && m.size) onResult(m, 'microsoft');
        else { infoMsg('歌词翻译', '微软翻译失败，改用谷歌翻译'); translateGoogle(query, (g) => onResult(g, 'google'), src, tgt); }
    }, src, tgt);
    else if (vendor === 'baidu') translateBaidu(query, (m) => {
        if (m && m.size) onResult(m, 'baidu');
        else { infoMsg('歌词翻译', '百度翻译失败，改用谷歌翻译'); translateGoogle(query, (g) => onResult(g, 'google'), src, tgt); }
    }, src, tgt);
    else translateGoogle(query, (g) => onResult(g, 'google'), src, tgt); // 默认 Google，免费免密钥
}

// Google 免费接口（translate.googleapis.com），不用密钥
// 返回格式：[[["译文","原文",...],["译文","原文",...]],null,"en",...]，每段是一对 [译文, 原文]
// 主接口被限流（429）时自动走备用接口 clients5（谷歌词典插件用的）
// 目标语言是中文时直接走 clients5 备用接口，不走主接口——实测主接口对中文可能返回 200 但原样返回繁体（不触发备用）
// 源语言 AUTO、目标语言按用户选的来，不再明确指定繁转简
function translateGoogle(query, cb, src, tgt) {
    const srcCode = LANG_GOOGLE[src] || 'auto';
    const tgtCode = LANG_GOOGLE[tgt] || 'zh';
    // 中文目标先走 clients5（繁转简更稳），失败回退主接口；其他语言反过来。两边都失败才报错
    if (targetIsChinese()) {
        tryGoogleFallback(query, (m) => {
            if (m && m.size) cb(m);
            else tryGoogleMain(query, cb, srcCode, tgtCode);
        }, srcCode, tgtCode);
    } else {
        tryGoogleMain(query, (m) => {
            if (m && m.size) cb(m);
            else tryGoogleFallback(query, cb, srcCode, tgtCode);
        }, srcCode, tgtCode);
    }
}

// 谷歌主接口（translate.googleapis.com）
function tryGoogleMain(query, cb, srcCode, tgtCode) {
    const url = "https://translate.googleapis.com/translate_a/single?client=gtx&sl=" + srcCode + "&tl=" + tgtCode + "&dt=t&q=" + encodeURIComponent(query);
    commonApi.get({ url, timeout: NET_TIMEOUT }, (error, response, data) => {
        if (error || !response || response.status !== 200) { cb(null); return; }
        let result;
        try { result = JSON.parse(data); } catch (e) { cb(null); return; }
        const sentences = result && result[0];
        if (!Array.isArray(sentences)) { cb(null); return; }
        const transMap = new Map();
        for (const seg of sentences) {
            if (Array.isArray(seg) && seg[1] != null && seg[0] != null) {
                const srcLine = String(seg[1]).trim();
                const dstLine = String(seg[0]).trim();
                if (srcLine && dstLine) transMap.set(srcLine, dstLine);
            }
        }
        // 主接口按段返回，段与行对不齐时按行顺序兜底对齐
        if (!transMap.size) {
            const dstText = sentences.map(seg => Array.isArray(seg) ? String(seg[0] || '') : '').join('');
            const qLines = query.split('\n');
            const dLines = dstText.split('\n');
            qLines.forEach((line, i) => { const d = (dLines[i] || '').trim(); if (line.trim() && d) transMap.set(line.trim(), d); });
        }
        cb(transMap.size ? transMap : null);
    });
}

// 谷歌备用接口（clients5.google.com，谷歌词典插件用的），返回格式：[["译文行1\n译文行2","en"]]
function tryGoogleFallback(query, cb, srcCode, tgtCode) {
    const langPair = "sl=" + srcCode + "&tl=" + tgtCode;
    const url = "https://clients5.google.com/translate_a/t?client=dict-chrome-ex&" + langPair + "&q=" + encodeURIComponent(query);
    commonApi.get({ url, timeout: NET_TIMEOUT }, (error, response, data) => {
        if (error || !response || response.status !== 200) { cb(null); return; }
        let result;
        try { result = JSON.parse(data); } catch (e) { cb(null); return; }
        let translated = null;
        if (Array.isArray(result) && result.length) {
            if (typeof result[0] === 'string') translated = result[0];
            else if (Array.isArray(result[0])) translated = result[0][0];
        }
        if (typeof translated !== 'string' || !translated.trim()) { cb(null); return; }
        const queryLines = query.split('\n');
        const transLines = translated.split('\n');
        const transMap = new Map();
        queryLines.forEach((line, i) => {
            const dst = (transLines[i] || '').trim();
            if (line.trim() && dst) transMap.set(line.trim(), dst);
        });
        cb(transMap.size ? transMap : null);
    });
}

// Microsoft 翻译（Azure Translator），需 msKey + msRegion（地区，如 eastasia；两个都要填，缺一个就弹通知提醒、不翻译）
// 接口返回整段译文，换行保留：按行与去重后的原文行一一对应
// 源语言 AUTO 时不传 from 参数，由微软自动检测
function translateMicrosoft(query, queryLines, cb, src, tgt) {
    const msKey = String(options.msKey || '').trim();
    const msRegion = String(options.msRegion || '').trim().toLowerCase();
    const missing = [];
    if (!String(msKey || '').trim()) missing.push('msKey（微软翻译密钥）');
    if (!String(msRegion || '').trim()) missing.push('msRegion（微软翻译地区，如 eastasia）');
    if (missing.length) { missingKeyMsg('微软翻译', '选了微软翻译，但没填' + missing.join('、') + '，请在模块参数里填好；没填歌词不翻译'); cb(null); return; }
    const region = msRegion;
    const headers = { 'Ocp-Apim-Subscription-Key': msKey, 'Content-Type': 'application/json' };
    if (region) headers['Ocp-Apim-Subscription-Region'] = region;
    const srcCode = LANG_MICROSOFT[src] || '';
    const tgtCode = LANG_MICROSOFT[tgt] || 'zh-Hans';
    const langParam = (srcCode ? "from=" + srcCode + "&" : "") + "to=" + tgtCode;
    commonApi.post({
        url: "https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&" + langParam,
        body: JSON.stringify([{ Text: query }]),
        headers,
        timeout: NET_TIMEOUT,
    }, (error, response, data) => {
        if (error) { errMsg('微软翻译', `error错误${error}`); cb(null); return; }
        if (!response || response.status !== 200) { errMsg('微软翻译', `响应不为200:${response && response.status}`); cb(null); return; }
        let result;
        try { result = JSON.parse(data); } catch (e) { errMsg('微软翻译', '返回解析失败'); cb(null); return; }
        const text = result && result[0] && result[0].translations && result[0].translations[0] && result[0].translations[0].text;
        if (!text) { errMsg('微软翻译', '没有译文'); cb(null); return; }
        const dstLines = String(text).split('\n');
        const transMap = new Map();
        for (let i = 0; i < queryLines.length && i < dstLines.length; i++) {
            const dst = dstLines[i].trim();
            if (dst) transMap.set(queryLines[i], dst);
        }
        if (!transMap.size) { errMsg('微软翻译', '没有译文'); cb(null); return; }
        cb(transMap);
    });
}

// 百度翻译（原版逻辑抽出）
function translateBaidu(query, cb, src, tgt) {
    const appid = String(options.appid || '').trim();
    const securityKey = String(options.securityKey || '').trim();
    const missing = [];
    if (!String(appid || '').trim()) missing.push('appid（百度翻译 APP ID）');
    if (!String(securityKey || '').trim()) missing.push('securityKey（百度翻译密钥）');
    if (missing.length) { missingKeyMsg('百度翻译', '选了百度翻译，但没填' + missing.join('、') + '，请在模块参数里填好；没填歌词不翻译'); cb(null); return; }
    const salt = Date.now();
    const queryObj = {
        q: query,
        from: LANG_BAIDU[src] || 'auto',
        to: LANG_BAIDU[tgt] || 'zh',
        appid,
        salt,
        sign: md5(appid + query + salt + securityKey)
    };
    const requestBody = Object.entries(queryObj)
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join('&');
    commonApi.post({
        url: "https://fanyi-api.baidu.com/api/trans/vip/translate",
        body: requestBody,
        headers: {
            'content-type': 'application/x-www-form-urlencoded; charset=UTF-8'
        },
        timeout: NET_TIMEOUT,
    }, (error, response, data) => {
        if (error) { errMsg('百度翻译', `error错误${error}`); cb(null); return; }
        if (!response || response.status !== 200) { errMsg('百度翻译', `响应不为200:${response && response.status}`); cb(null); return; }
        let baiduResult;
        try { baiduResult = JSON.parse(data); } catch (e) { errMsg('百度翻译', '返回解析失败'); cb(null); return; }
        if (baiduResult.error_code && baiduResult.error_code !== '52000') {
            if (baiduResult.error_code === '54003') {
                console.log(`访问频率受限:${data}`);
            } else if (baiduResult.error_code === '52003') {
                errMsg('百度翻译', `未授权用户,请检查appid和密钥配置:${data}`);
            } else {
                errMsg('百度翻译', `其他错误:${data}`);
            }
            cb(null); return;
        }
        // 因为采用了批量翻译,如果歌词为多种语言,只会翻译其中的一种语言
        const transArr = (baiduResult.trans_result || []).map(trans => [trans.src, trans.dst]).filter(([a, b]) => a && b);
        const baiduMap = new Map(transArr);
        cb(baiduMap.size ? baiduMap : null);
    });
}

// ============ 网易云补词 ============

// 判断网易云返回的歌词是否等于没有（只有一行"暂无歌词"/"纯音乐"也算没有）
function isEmptyLyric(lrcText) {
    if (!lrcText) return true;
    const text = lrcText.replace(/\[\d+:\d+(?:\.\d+)?\]/g, "").trim();
    return text === "" || text === "暂无歌词" || text === "纯音乐";
}

// 制作信息行（只在歌词开头过滤）：作词、作曲这类带冒号的标注行
const META_LINE_RE = /^\s*(作词|作曲|编曲|填词|谱曲|制作人|制作|演唱|原唱|翻唱|监制|混音|母带|录音|吉他|贝斯|鼓|键盘|和声|合声|OP|SP|出品|发行|词|曲)\s*[:：]/;

// 解析 LRC 文本 -> [{startTimeMs, words, endTimeMs}]
// 每行格式 [分:秒.毫秒]歌词；毫秒部分 1 位是十分秒(*100)，2 位是百分秒(*10)，3 位就是毫秒
function parseLrc(lrcText) {
    const timeRe = /\[(\d+):(\d+)\.(\d+)\]/;
    const lines = [];
    let seenRealLyric = false;
    const rawLines = lrcText.split(/\r?\n/);
    for (const raw of rawLines) {
        const m = raw.match(timeRe);
        if (!m) continue;
        // 去掉行内所有时间标签，剩下的就是歌词文本
        const text = raw.replace(/\[\d+:\d+(?:\.\d+)?\]/g, "").trim();
        // 开头的制作信息行跳过
        if (!seenRealLyric && META_LINE_RE.test(text)) continue;
        if (text === "") continue;
        seenRealLyric = true;
        const min = parseInt(m[1], 10);
        const sec = parseInt(m[2], 10);
        const frac = m[3];
        let ms;
        if (frac.length === 1) ms = parseInt(frac, 10) * 100;
        else if (frac.length === 2) ms = parseInt(frac, 10) * 10;
        else ms = parseInt(frac.slice(0, 3), 10);
        const startTimeMs = min * 60000 + sec * 1000 + ms;
        lines.push({startTimeMs: String(startTimeMs), words: text, endTimeMs: "0"});
    }
    // endTimeMs = 下一行的 startTimeMs，最后一行 +3000
    for (let i = 0; i < lines.length; i++) {
        if (i + 1 < lines.length) lines[i].endTimeMs = lines[i + 1].startTimeMs;
        else lines[i].endTimeMs = String(parseInt(lines[i].startTimeMs, 10) + 3000);
    }
    return lines;
}

// 按歌词内容猜语言：含假名 -> 日语，含谚文 -> 韩语，中文字符多 -> 中文(z1)，否则英语
function detectLanguage(lines) {
    const text = lines.map(l => l.words).join("");
    const total = text.replace(/\s/g, "").length;
    if (!total) return "en";
    const kana = (text.match(/[\u3040-\u30ff]/g) || []).length;
    if (kana / total > 0.05) return "ja";
    const hangul = (text.match(/[\uac00-\ud7a3]/g) || []).length;
    if (hangul / total > 0.05) return "ko";
    const cjk = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
    if (cjk / total > 0.3) return "z1";
    return "en";
}

// 无官方歌词时从网易云补词；任何一步失败都调用 onFail() 原样放行
// 免登录取歌名：请求 Spotify 播放页，从返回的 HTML 里提取歌名和第一歌手
// 不用 Authorization，是读不到 token 时的备用方案
function fetchTrackInfoViaEmbed(trackId, callback) {
    commonApi.get({
        url: "https://open.spotify.com/embed/track/" + trackId,
        headers: {
            "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
        },
        timeout: NET_TIMEOUT,
    }, (error, response, data) => {
        if (error || !response || response.status !== 200 || !data) {
            console.log(`补词：播放页请求失败`);
            callback(null);
            return;
        }
        const titleMatch = data.match(/"title":"([^"]+)"/);
        const artistMatch = data.match(/"artists":\[\{"name":"([^"]+)"/);
        if (!titleMatch || !artistMatch) {
            console.log(`补词：播放页里没找到歌名或歌手`);
            callback(null);
            return;
        }
        // 反转义：歌名歌手里可能含 \" 或 \\
        const unescape = s => s.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
        callback({ title: unescape(titleMatch[1]), artist: unescape(artistMatch[1]) });
    });
}

// 无官方歌词时从网易云补词；任何一步失败都调用 onFail() 原样放行
function fillLyricsFromNetEase(onFail) {
    // 失败时先发一条调试通知，再原样放行
    function failFill(reason) {
        console.log(`补词失败：${reason}`);
        errMsg("补词失败", reason);
        onFail();
    }
    // 拿到歌名歌手后走网易云搜索 + 取词（两级取歌名方案共用）
    function fillWithNetEase(title, artist, onFail) {
        console.log(`补词：${title} - ${artist}`);
        dbgMsg("补词：找到歌", `${title} - ${artist}`);
        // c. 网易云搜索，只取第一条（可能补错翻唱版，后面再加打分筛选）
        const q = encodeURIComponent(title + " " + artist);
        commonApi.get({
            url: "https://music.163.com/api/cloudsearch/pc?type=1&limit=1&offset=0&s=" + q,
            headers: {
                "Referer": "https://music.163.com",
                "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
            },
            timeout: NET_TIMEOUT,
        }, (error2, response2, data2) => {
            if (error2 || !response2 || response2.status !== 200) {
                onFail("网易云搜索失败");
                return;
            }
            let searchResult;
            try { searchResult = JSON.parse(data2); } catch (e) { onFail("网易云搜索结果解析失败"); return; }
            const song = searchResult && searchResult.result && searchResult.result.songs && searchResult.result.songs[0];
            if (!song || !song.id) {
                onFail("网易云搜不到这首歌");
                return;
            }
            // d. 取歌词：lrc 原文 + tlyric 翻译
            commonApi.get({
                url: "https://music.163.com/api/song/lyric?id=" + song.id + "&lv=-1&yv=-1&tv=-1",
                headers: {
                    "Referer": "https://music.163.com",
                    "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
                },
                timeout: NET_TIMEOUT,
            }, (error3, response3, data3) => {
                if (error3 || !response3 || response3.status !== 200) {
                    onFail("网易云取歌词失败");
                    return;
                }
                let lyricResult;
                try { lyricResult = JSON.parse(data3); } catch (e) { onFail("网易云歌词解析失败"); return; }
                const lrcText = lyricResult && lyricResult.lrc && lyricResult.lrc.lyric;
                const tlyricText = lyricResult && lyricResult.tlyric && lyricResult.tlyric.lyric;
                if (isEmptyLyric(lrcText)) {
                    onFail("网易云没有这首歌的歌词");
                    return;
                }
                // e. 解析 LRC
                const lines = parseLrc(lrcText);
                if (!lines.length) {
                    onFail("歌词解析出来是空的");
                    return;
                }
                // f. 构造 lyrics 对象
                const lang = detectLanguage(lines);
                const colorLyricsResponseObj = ColorLyricsResponse.create({
                    lyrics: {
                        lines: lines,
                        language: lang,
                        alternatives: []
                    }
                });
                console.log(`补词成功：${lines.length} 行，语言 ${lang}`);
                infoMsg("补词成功", `共 ${lines.length} 行，语言 ${lang}`);
                // g. 有网易云翻译直接用；没有翻译且原文不是中文，走百度翻译
                if (!isEmptyLyric(tlyricText)) {
                    const tLines = parseLrc(tlyricText);
                    const tMap = new Map(tLines.map(l => [l.startTimeMs, l.words]));
                    // 双语直接写进主歌词：原文在上、译文在下；alternatives 同时保留译文
                    const transWords = colorLyricsResponseObj.lyrics.lines.map(l => tMap.get(l.startTimeMs) || l.words || '');
                    colorLyricsResponseObj.lyrics.lines = colorLyricsResponseObj.lyrics.lines.map((line, i) => {
                        const orig = line.words || '';
                        const trans = transWords[i] || '';
                        const words = (orig && trans && trans !== orig) ? orig + '\n' + trans : (trans || orig);
                        return Object.assign({}, line, { words });
                    });
                    colorLyricsResponseObj.lyrics.alternatives = [{ language: 'z1', lines: transWords }];
                    colorLyricsResponseObj.lyrics.language = 'z1';
                    // h. 编码返回，状态码改回 200
                    const body = ColorLyricsResponse.toBinary(colorLyricsResponseObj);
                    finishWithBody(body, 200);
                } else {
                    // 没有网易云翻译：不管中文还是外文都送翻译
                    // （简体原样返回，繁体转简体；不再靠字库判断）
                    translateLyrics(colorLyricsResponseObj, 200);
                }
            });
        });
    }

    // ============ QQ 音乐补词（搜歌 + 取词，实测不用登录不用 Cookie）============
    // base64 解码成 UTF-8 字符串（纯 JS，不依赖 atob；atob 返回 Latin-1 串，中文会乱码）
    function b64ToUtf8(b64) {
        const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
        const bytes = [];
        let buffer = 0, bits = 0;
        for (let i = 0; i < b64.length; i++) {
            const c = b64[i];
            if (c === '=') break;
            const v = chars.indexOf(c);
            if (v < 0) continue;
            buffer = (buffer << 6) | v;
            bits += 6;
            if (bits >= 8) {
                bits -= 8;
                bytes.push((buffer >> bits) & 0xff);
            }
        }
        let out = '';
        for (let i = 0; i < bytes.length;) {
            const b = bytes[i];
            if (b < 0x80) { out += String.fromCharCode(b); i++; }
            else if ((b & 0xe0) === 0xc0) { out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f)); i += 2; }
            else if ((b & 0xf0) === 0xe0) { out += String.fromCharCode(((b & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f)); i += 3; }
            else { const cp = ((b & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f); const sq = cp - 0x10000; out += String.fromCharCode(0xd800 + (sq >> 10), 0xdc00 + (sq & 0x3ff)); i += 4; }
        }
        return out;
    }
    // QQ 音乐搜歌：返回第一条歌名+歌手都匹配的 songmid，没有返回 null（Referer 必需，否则返回空列表）
    function searchQQMusic(title, artist, cb) {
        const keyword = encodeURIComponent(title + ' ' + artist);
        const url = 'https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp?p=1&n=5&w=' + keyword + '&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0';
        commonApi.get({ url: url, headers: { 'Referer': 'https://y.qq.com/' }, timeout: NET_TIMEOUT }, (error, response, data) => {
            if (error || !response || response.status !== 200) { cb(null); return; }
            try {
                const list = JSON.parse(data).data.song.list || [];
                const norm = x => (x || '').replace(/\s+/g, '').toLowerCase();
                for (const song of list) {
                    if (norm(song.songname) !== norm(title)) continue;
                    const singers = (song.singer || []).map(x => x.name);
                    if (singers.some(n => norm(n) === norm(artist) || norm(artist).indexOf(norm(n)) >= 0 || norm(n).indexOf(norm(artist)) >= 0)) {
                        cb(song.songmid); return;
                    }
                }
                cb(null);
            } catch (e) { cb(null); }
        });
    }
    // QQ 音乐取词：返回解码后的 LRC 文本，没有返回 null（Referer 必需，否则 retcode -1310）
    function fetchQQMusicLyric(songmid, cb) {
        const url = 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=' + songmid + '&g_tk=5381&loginUin=0&hostUin=0&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0';
        commonApi.get({ url: url, headers: { 'Referer': 'https://y.qq.com/' }, timeout: NET_TIMEOUT }, (error, response, data) => {
            if (error || !response || response.status !== 200) { cb(null); return; }
            try {
                const body = JSON.parse(data);
                if (body.retcode !== 0 || !body.lyric) { cb(null); return; }
                cb(b64ToUtf8(body.lyric));
            } catch (e) { cb(null); }
        });
    }
    // QQ 音乐补词：搜歌 -> 取词 -> 解析 -> 构造歌词对象；失败走 onFail（由调度器决定是否试网易云）
    function fillWithQQMusic(title, artist, onFail) {
        console.log(`补词（QQ 音乐）：${title} - ${artist}`);
        searchQQMusic(title, artist, (songmid) => {
            if (!songmid) { onFail("QQ 音乐搜不到这首歌"); return; }
            fetchQQMusicLyric(songmid, (lrcText) => {
                if (isEmptyLyric(lrcText)) { onFail("QQ 音乐没有这首歌的歌词"); return; }
                const lines = parseLrc(lrcText);
                if (!lines.length) { onFail("QQ 音乐歌词解析出来是空的"); return; }
                const lang = detectLanguage(lines);
                const colorLyricsResponseObj = ColorLyricsResponse.create({
                    lyrics: { lines: lines, language: lang, alternatives: [] }
                });
                console.log(`补词成功（QQ 音乐）：${lines.length} 行，语言 ${lang}`);
                infoMsg("补词成功", `QQ 音乐，共 ${lines.length} 行，语言 ${lang}`);
                // QQ 音乐一般没有翻译：不管中文还是外文都送翻译
                translateLyrics(colorLyricsResponseObj, 200);
            });
        });
    }
    // 调度器：按 lrcVendor 选优先来源，失败自动试另一个；两个都失败才真正放弃
    function fillWithTitleArtist(title, artist) {
        const vendor = String(options.lrcVendor || 'NeteaseMusic').trim().toLowerCase();
        if (vendor.indexOf('qq') >= 0) {
            fillWithQQMusic(title, artist, () => fillWithNetEase(title, artist, () => failFill("网易云和 QQ 音乐都没有这首歌的歌词")));
        } else {
            fillWithNetEase(title, artist, () => fillWithQQMusic(title, artist, () => failFill("网易云和 QQ 音乐都没有这首歌的歌词")));
        }
    }

    // a. 从请求 URL 取 track ID
    const urlMatch = ($request.url || "").match(/\/track\/([^/?#]+)/);
    const trackId = urlMatch ? urlMatch[1] : "";
    if (!trackId) {
        failFill("拿不到歌曲 ID");
        return;
    }
    // b. 取歌名：两级备用
    // 第一级：读得到 Authorization 就调 Spotify 接口查曲目信息
    // （这个 token 是 Spotify App 自己的登录凭证，只用来当场查一次曲目信息，
    // 不保存、不发给百度翻译或网易云）
    // 第二级：读不到或调失败，就改调播放页（免登录）拿歌名歌手
    const auth = getHeader($request.headers, "Authorization");
    if (auth) {
        dbgMsg("补词开始", "用 token 查歌名");
        console.log(`补词开始：用 token 查歌名`);
        commonApi.get({
            url: "https://api.spotify.com/v1/tracks/" + trackId,
            headers: { "Authorization": auth },
            timeout: NET_TIMEOUT,
        }, (error, response, data) => {
            let title = "";
            let artist = "";
            if (!error && response && response.status === 200) {
                try {
                    const trackInfo = JSON.parse(data);
                    title = trackInfo && trackInfo.name;
                    artist = trackInfo && trackInfo.artists && trackInfo.artists[0] && trackInfo.artists[0].name;
                } catch (e) { /* 解析失败就走第二级 */ }
            }
            if (title && artist) {
                fillWithTitleArtist(title, artist);
            } else {
                console.log(`补词：token 查曲目失败，改用播放页`);
                fetchTrackInfoViaEmbed(trackId, (info) => {
                    if (info) fillWithTitleArtist(info.title, info.artist);
                    else failFill("拿不到歌名（token 和播放页都失败）");
                });
            }
        });
    } else {
        dbgMsg("补词开始", "读不到 token，改用播放页查歌名");
        console.log(`补词开始：读不到 Authorization，改用播放页查歌名`);
        fetchTrackInfoViaEmbed(trackId, (info) => {
            if (info) fillWithTitleArtist(info.title, info.artist);
            else failFill("拿不到歌名（读不到 token，播放页也失败）");
        });
    }
}

// ============ 主流程 ============

parseArguments();
dbgMsg("歌词请求", `状态码:${resStatus}`);

if (resStatus === 200) {
    const binaryBody = isQX ? new Uint8Array($response.bodyBytes) : $response.body;

    let colorLyricsResponseObj = null;
    let decodeFailed = false;
    try {
        colorLyricsResponseObj = ColorLyricsResponse.fromBinary(binaryBody, {readUnknownField: true});
    } catch (e) {
        decodeFailed = true;
        console.log(`200 但歌词数据解析失败:${e}`);
    }
    // lyrics 字段本身可能不存在，先判空再读 language 和 lines
    const lyricsObj = colorLyricsResponseObj && colorLyricsResponseObj.lyrics;
    const originLanguage = lyricsObj && lyricsObj.language;
    const lineCount = lyricsObj && lyricsObj.lines ? lyricsObj.lines.length : 0;
    if (decodeFailed || !originLanguage || lineCount === 0) {
        // 200 但解析失败、没有语言信息，或者有语言但一行歌词都没有：当作无官方歌词
        console.log(`200 但无可用歌词（解析失败:${decodeFailed}，语言:${originLanguage || '无'}，行数:${lineCount}），尝试从外部补词`);
        if (doExternal()) fillLyricsFromNetEase(() => $done({}));
        else $done({}); // Types 只开了 Translate，不补词
    } else {
        // 有官方歌词：按 Types 决定翻不翻译
        console.log(`歌词语言为:${originLanguage}`);
        if (doTranslate()) translateLyrics(colorLyricsResponseObj);
        else $done({}); // Types 只开了 External，原样返回不翻译
    }
} else if (resStatus === 404) {
    // Spotify 没有这首歌的歌词：按 Types 决定补不补词
    console.log(`官方无歌词(404)，尝试从外部补词`);
    if (doExternal()) fillLyricsFromNetEase(() => $done({}));
    else $done({}); // Types 只开了 Translate，不补词
} else {
    console.log(`$response.status不为200:${resStatus}`);
    $done({});
}
function Env(t,e){class s{constructor(t){this.env=t}send(t,e="GET"){t="string"==typeof t?{url:t}:t;let s=this.get;return"POST"===e&&(s=this.post),new Promise((e,i)=>{s.call(this,t,(t,s,r)=>{t?i(t):e(s)})})}get(t){return this.send.call(this.env,t)}post(t){return this.send.call(this.env,t,"POST")}}return new class{constructor(t,e){this.name=t,this.http=new s(this),this.data=null,this.dataFile="box.dat",this.logs=[],this.isMute=!1,this.isNeedRewrite=!1,this.logSeparator="\n",this.encoding="utf-8",this.startTime=(new Date).getTime(),Object.assign(this,e),this.log("",`🔔${this.name}, 开始!`)}isNode(){return"undefined"!=typeof module&&!!module.exports}isQuanX(){return"undefined"!=typeof $task}isSurge(){return"undefined"!=typeof $httpClient&&"undefined"==typeof $loon}isLoon(){return"undefined"!=typeof $loon}isShadowrocket(){return"undefined"!=typeof $rocket}isStash(){return"undefined"!=typeof $environment&&$environment["stash-version"]}toObj(t,e=null){try{return JSON.parse(t)}catch{return e}}toStr(t,e=null){try{return JSON.stringify(t)}catch{return e}}getjson(t,e){let s=e;const i=this.getdata(t);if(i)try{s=JSON.parse(this.getdata(t))}catch{}return s}setjson(t,e){try{return this.setdata(JSON.stringify(t),e)}catch{return!1}}getScript(t){return new Promise(e=>{this.get({url:t},(t,s,i)=>e(i))})}runScript(t,e){return new Promise(s=>{let i=this.getdata("@chavy_boxjs_userCfgs.httpapi");i=i?i.replace(/\n/g,"").trim():i;let r=this.getdata("@chavy_boxjs_userCfgs.httpapi_timeout");r=r?1*r:20,r=e&&e.timeout?e.timeout:r;const[o,n]=i.split("@"),a={url:`http://${n}/v1/scripting/evaluate`,body:{script_text:t,mock_type:"cron",timeout:r},headers:{"X-Key":o,Accept:"*/*"}};this.post(a,(t,e,i)=>s(i))}).catch(t=>this.logErr(t))}loaddata(){if(!this.isNode())return{};{this.fs=this.fs?this.fs:require("fs"),this.path=this.path?this.path:require("path");const t=this.path.resolve(this.dataFile),e=this.path.resolve(process.cwd(),this.dataFile),s=this.fs.existsSync(t),i=!s&&this.fs.existsSync(e);if(!s&&!i)return{};{const i=s?t:e;try{return JSON.parse(this.fs.readFileSync(i))}catch(t){return{}}}}}writedata(){if(this.isNode()){this.fs=this.fs?this.fs:require("fs"),this.path=this.path?this.path:require("path");const t=this.path.resolve(this.dataFile),e=this.path.resolve(process.cwd(),this.dataFile),s=this.fs.existsSync(t),i=!s&&this.fs.existsSync(e),r=JSON.stringify(this.data);s?this.fs.writeFileSync(t,r):i?this.fs.writeFileSync(e,r):this.fs.writeFileSync(t,r)}}lodash_get(t,e,s){const i=e.replace(/\[(\d+)\]/g,".$1").split(".");let r=t;for(const t of i)if(r=Object(r)[t],void 0===r)return s;return r}lodash_set(t,e,s){return Object(t)!==t?t:(Array.isArray(e)||(e=e.toString().match(/[^.[\]]+/g)||[]),e.slice(0,-1).reduce((t,s,i)=>Object(t[s])===t[s]?t[s]:t[s]=Math.abs(e[i+1])>>0==+e[i+1]?[]:{},t)[e[e.length-1]]=s,t)}getdata(t){let e=this.getval(t);if(/^@/.test(t)){const[,s,i]=/^@(.*?)\.(.*?)$/.exec(t),r=s?this.getval(s):"";if(r)try{const t=JSON.parse(r);e=t?this.lodash_get(t,i,""):e}catch(t){e=""}}return e}setdata(t,e){let s=!1;if(/^@/.test(e)){const[,i,r]=/^@(.*?)\.(.*?)$/.exec(e),o=this.getval(i),n=i?"null"===o?null:o||"{}":"{}";try{const e=JSON.parse(n);this.lodash_set(e,r,t),s=this.setval(JSON.stringify(e),i)}catch(e){const o={};this.lodash_set(o,r,t),s=this.setval(JSON.stringify(o),i)}}else s=this.setval(t,e);return s}getval(t){return this.isSurge()||this.isLoon()?$persistentStore.read(t):this.isQuanX()?$prefs.valueForKey(t):this.isNode()?(this.data=this.loaddata(),this.data[t]):this.data&&this.data[t]||null}setval(t,e){return this.isSurge()||this.isLoon()?$persistentStore.write(t,e):this.isQuanX()?$prefs.setValueForKey(t,e):this.isNode()?(this.data=this.loaddata(),this.data[e]=t,this.writedata(),!0):this.data&&this.data[e]||null}initGotEnv(t){this.got=this.got?this.got:require("got"),this.cktough=this.cktough?this.cktough:require("tough-cookie"),this.ckjar=this.ckjar?this.ckjar:new this.cktough.CookieJar,t&&(t.headers=t.headers?t.headers:{},void 0===t.headers.Cookie&&void 0===t.cookieJar&&(t.cookieJar=this.ckjar))}get(t,e=(()=>{})){if(t.headers&&(delete t.headers["Content-Type"],delete t.headers["Content-Length"]),this.isSurge()||this.isLoon())this.isSurge()&&this.isNeedRewrite&&(t.headers=t.headers||{},Object.assign(t.headers,{"X-Surge-Skip-Scripting":!1})),$httpClient.get(t,(t,s,i)=>{!t&&s&&(s.body=i,s.statusCode=s.status?s.status:s.statusCode,s.status=s.statusCode),e(t,s,i)});else if(this.isQuanX())this.isNeedRewrite&&(t.opts=t.opts||{},Object.assign(t.opts,{hints:!1})),$task.fetch(t).then(t=>{const{statusCode:s,statusCode:i,headers:r,body:o}=t;e(null,{status:s,statusCode:i,headers:r,body:o},o)},t=>e(t&&t.error||"UndefinedError"));else if(this.isNode()){let s=require("iconv-lite");this.initGotEnv(t),this.got(t).on("redirect",(t,e)=>{try{if(t.headers["set-cookie"]){const s=t.headers["set-cookie"].map(this.cktough.Cookie.parse).toString();s&&this.ckjar.setCookieSync(s,null),e.cookieJar=this.ckjar}}catch(t){this.logErr(t)}}).then(t=>{const{statusCode:i,statusCode:r,headers:o,rawBody:n}=t,a=s.decode(n,this.encoding);e(null,{status:i,statusCode:r,headers:o,rawBody:n,body:a},a)},t=>{const{message:i,response:r}=t;e(i,r,r&&s.decode(r.rawBody,this.encoding))})}}post(t,e=(()=>{})){const s=t.method?t.method.toLocaleLowerCase():"post";if(t.body&&t.headers&&!t.headers["Content-Type"]&&(t.headers["Content-Type"]="application/x-www-form-urlencoded"),t.headers&&delete t.headers["Content-Length"],this.isSurge()||this.isLoon())this.isSurge()&&this.isNeedRewrite&&(t.headers=t.headers||{},Object.assign(t.headers,{"X-Surge-Skip-Scripting":!1})),$httpClient[s](t,(t,s,i)=>{!t&&s&&(s.body=i,s.statusCode=s.status?s.status:s.statusCode,s.status=s.statusCode),e(t,s,i)});else if(this.isQuanX())t.method=s,this.isNeedRewrite&&(t.opts=t.opts||{},Object.assign(t.opts,{hints:!1})),$task.fetch(t).then(t=>{const{statusCode:s,statusCode:i,headers:r,body:o}=t;e(null,{status:s,statusCode:i,headers:r,body:o},o)},t=>e(t&&t.error||"UndefinedError"));else if(this.isNode()){let i=require("iconv-lite");this.initGotEnv(t);const{url:r,...o}=t;this.got[s](r,o).then(t=>{const{statusCode:s,statusCode:r,headers:o,rawBody:n}=t,a=i.decode(n,this.encoding);e(null,{status:s,statusCode:r,headers:o,rawBody:n,body:a},a)},t=>{const{message:s,response:r}=t;e(s,r,r&&i.decode(r.rawBody,this.encoding))})}}time(t,e=null){const s=e?new Date(e):new Date;let i={"M+":s.getMonth()+1,"d+":s.getDate(),"H+":s.getHours(),"m+":s.getMinutes(),"s+":s.getSeconds(),"q+":Math.floor((s.getMonth()+3)/3),S:s.getMilliseconds()};/(y+)/.test(t)&&(t=t.replace(RegExp.$1,(s.getFullYear()+"").substr(4-RegExp.$1.length)));for(let e in i)new RegExp("("+e+")").test(t)&&(t=t.replace(RegExp.$1,1==RegExp.$1.length?i[e]:("00"+i[e]).substr((""+i[e]).length)));return t}queryStr(t){let e="";for(const s in t){let i=t[s];null!=i&&""!==i&&("object"==typeof i&&(i=JSON.stringify(i)),e+=`${s}=${i}&`)}return e=e.substring(0,e.length-1),e}msg(e=t,s="",i="",r){const o=t=>{if(!t)return t;if("string"==typeof t)return this.isLoon()?t:this.isQuanX()?{"open-url":t}:this.isSurge()?{url:t}:void 0;if("object"==typeof t){if(this.isLoon()){let e=t.openUrl||t.url||t["open-url"],s=t.mediaUrl||t["media-url"];return{openUrl:e,mediaUrl:s}}if(this.isQuanX()){let e=t["open-url"]||t.url||t.openUrl,s=t["media-url"]||t.mediaUrl,i=t["update-pasteboard"]||t.updatePasteboard;return{"open-url":e,"media-url":s,"update-pasteboard":i}}if(this.isSurge()){let e=t.url||t.openUrl||t["open-url"];return{url:e}}}};if(this.isMute||(this.isSurge()||this.isLoon()?$notification.post(e,s,i,o(r)):this.isQuanX()&&$notify(e,s,i,o(r))),!this.isMuteLog){let t=["","==============📣系统通知📣=============="];t.push(e),s&&t.push(s),i&&t.push(i),console.log(t.join("\n")),this.logs=this.logs.concat(t)}}log(...t){t.length>0&&(this.logs=[...this.logs,...t]),console.log(t.join(this.logSeparator))}logErr(t,e){const s=!this.isSurge()&&!this.isQuanX()&&!this.isLoon();s?this.log("",`❗️${this.name}, 错误!`,t.stack):this.log("",`❗️${this.name}, 错误!`,t)}wait(t){return new Promise(e=>setTimeout(e,t))}done(t={}){const e=(new Date).getTime(),s=(e-this.startTime)/1e3;this.log("",`🔔${this.name}, 结束! 🕛 ${s} 秒`),this.log(),this.isSurge()||this.isQuanX()||this.isLoon()?$done(t):this.isNode()&&process.exit(1)}}(t,e)}
