/* B站签到 + 扫码登录 —— 构建产物，请勿直接编辑；源文件：qrcode.js + main.js */
/* QR Code Model 2 encoder, adapted from Nayuki QR-Code-generator (MIT).
 * This self-contained ES5/ES6 implementation emits byte-mode UTF-8 QR matrices.
 * Copyright (c) Project Nayuki; https://www.nayuki.io/page/qr-code-generator-library
 * MIT License: https://opensource.org/licenses/MIT
 */
(function(root){
"use strict";
var ECC=[
[-1,7,10,15,20,26,18,20,24,30,18,20,24,26,30,22,24,28,30,28,28,28,28,30,30,26,28,30,30,30,30,30,30,30,30,30,30,30,30,30,30],
[-1,10,16,26,18,24,16,18,22,22,26,30,22,22,24,24,28,28,26,26,26,26,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28],
[-1,13,22,18,26,18,24,18,22,20,24,28,26,24,20,30,24,28,28,26,30,28,30,30,30,30,28,30,30,30,30,30,30,30,30,30,30,30,30,30,30],
[-1,17,28,22,16,22,28,26,26,24,28,24,28,22,24,24,30,28,28,26,28,30,24,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30]
];
var BLOCKS=[
[-1,1,1,1,1,1,2,2,2,2,4,4,4,4,4,6,6,6,6,7,8,8,9,9,10,12,12,12,13,14,15,16,17,18,19,19,20,21,22,24,25],
[-1,1,1,1,2,2,4,4,4,5,5,5,8,9,9,10,10,11,13,14,16,17,17,18,20,21,23,25,26,28,29,31,33,35,37,38,40,43,45,47,49],
[-1,1,1,2,2,4,4,6,6,8,8,8,10,12,16,12,17,16,18,21,20,23,23,25,27,29,34,34,35,38,40,43,45,48,51,53,56,59,62,65,68],
[-1,1,1,2,4,4,4,5,6,8,8,11,11,16,16,18,16,19,21,25,25,25,34,30,32,35,37,40,42,45,48,51,54,57,60,63,66,70,74,77,81]
];
var ECL={L:0,M:1,Q:2,H:3};
function utf8(s){var a=[],i=0,c,d; s=String(s); while(i<s.length){c=s.charCodeAt(i++); if(c>=55296&&c<=56319&&i<s.length){d=s.charCodeAt(i); if(d>=56320&&d<=57343){i++;c=65536+((c-55296)<<10)+(d-56320);}else c=65533;}else if(c>=56320&&c<=57343)c=65533;
if(c<128)a.push(c);else if(c<2048)a.push(192|(c>>6),128|(c&63));else if(c<65536)a.push(224|(c>>12),128|((c>>6)&63),128|(c&63));else a.push(240|(c>>18),128|((c>>12)&63),128|((c>>6)&63),128|(c&63));} return a;}
function rawModules(v){var r=(16*v+128)*v+64;if(v>=2){var n=Math.floor(v/7)+2;r-=(25*n-10)*n-55;if(v>=7)r-=36;}return r;}
function dataWords(v,e){return Math.floor(rawModules(v)/8)-ECC[e][v]*BLOCKS[e][v];}
function bits(v,n,a){for(var i=n-1;i>=0;i--)a.push((v>>>i)&1);}
function gf(x,y){var z=0;for(var i=7;i>=0;i--){z=(z<<1)^(((z>>>7)&1)*285);z^=((y>>>i)&1)*x;}return z;}
function rsDiv(deg){var r=[],i,j;for(i=0;i<deg;i++)r.push(0);r[deg-1]=1;var root=1;for(i=0;i<deg;i++){for(j=0;j<deg;j++){r[j]=gf(r[j],root);if(j+1<deg)r[j]^=r[j+1];}root=gf(root,2);}return r;}
function rsRem(dat,div){var res=[],i,j;for(i=0;i<div.length;i++)res.push(0);for(i=0;i<dat.length;i++){var f=dat[i]^res[0];for(j=0;j<res.length-1;j++)res[j]=res[j+1];res[res.length-1]=0;for(j=0;j<res.length;j++)res[j]^=gf(div[j],f);}return res;}
function qr(text,ecl){var by=utf8(text),el=ecl==null?1:ECL[String(ecl).toUpperCase()];if(el===undefined)throw Error('ecl must be L, M, Q, or H');var ver,used;
for(ver=1;ver<=40;ver++){used=4+(ver<10?8:16)+by.length*8;if(used<=dataWords(ver,el)*8)break;}if(ver>40)throw Error('Data too long');
var b=[];bits(4,4,b);bits(by.length,ver<10?8:16,b);for(var i=0;i<by.length;i++)bits(by[i],8,b);var cap=dataWords(ver,el)*8;for(i=0;i<Math.min(4,cap-b.length);i++)b.push(0);while(b.length%8)b.push(0);for(var pad=236;b.length<cap;pad^=236^17)bits(pad,8,b);
var data=[];for(i=0;i<b.length;i+=8){var val=0;for(var j=0;j<8;j++)val=(val<<1)|b[i+j];data.push(val);}
var nb=BLOCKS[el][ver],eccn=ECC[el][ver],raw=Math.floor(rawModules(ver)/8),shortN=nb-raw%nb,shortLen=Math.floor(raw/nb),blocks=[],k=0,div=rsDiv(eccn);
for(i=0;i<nb;i++){var cnt=shortLen-eccn+(i<shortN?0:1),dat=data.slice(k,k+cnt);k+=cnt;var ec=rsRem(dat,div);if(i<shortN)dat.push(0);blocks.push(dat.concat(ec));}
var all=[];for(i=0;i<blocks[0].length;i++)for(j=0;j<nb;j++)if(i!=shortLen-eccn||j>=shortN)all.push(blocks[j][i]);
var n=ver*4+17,m=[],f=[];for(i=0;i<n;i++){m.push([]);f.push([]);for(j=0;j<n;j++){m[i].push(false);f[i].push(false);}}
function set(x,y,d){m[y][x]=!!d;f[y][x]=true;}
for(i=0;i<n;i++){set(6,i,i%2===0);set(i,6,i%2===0);}
function finder(cx,cy){for(var dy=-4;dy<=4;dy++)for(var dx=-4;dx<=4;dx++){var x=cx+dx,y=cy+dy;if(x>=0&&x<n&&y>=0&&y<n){var z=Math.max(Math.abs(dx),Math.abs(dy));set(x,y,z!==2&&z!==4);}}}
finder(3,3);finder(n-4,3);finder(3,n-4);
var align=[];if(ver>1){var na=Math.floor(ver/7)+2,step=Math.floor((ver*8+na*3+5)/(na*4-4))*2;align=[6];for(var pos=n-7;align.length<na;pos-=step)align.splice(1,0,pos);}
for(i=0;i<align.length;i++)for(j=0;j<align.length;j++)if(!(i===0&&j===0||i===0&&j===align.length-1||i===align.length-1&&j===0)){for(var dy2=-2;dy2<=2;dy2++)for(var dx2=-2;dx2<=2;dx2++)set(align[i]+dx2,align[j]+dy2,Math.max(Math.abs(dx2),Math.abs(dy2))!==1);}
function format(mask){var fmt=[1,0,3,2][el]*8+mask,rem=fmt;for(var z=0;z<10;z++)rem=(rem<<1)^((rem>>>9)*1335);var val=((fmt<<10)|rem)^21522;function bit(x,i){return ((x>>>i)&1)!==0;}for(var q=0;q<=5;q++)set(8,q,bit(val,q));set(8,7,bit(val,6));set(8,8,bit(val,7));set(7,8,bit(val,8));for(q=9;q<15;q++)set(14-q,8,bit(val,q));for(q=0;q<8;q++)set(n-1-q,8,bit(val,q));for(q=8;q<15;q++)set(8,n-15+q,bit(val,q));set(8,n-8,true);}
format(0);
if(ver>=7){var rv=ver;for(i=0;i<12;i++)rv=(rv<<1)^((rv>>>11)*7973);var vv=(ver<<12)|rv;for(i=0;i<18;i++){var cl=((vv>>>i)&1)!==0,x=n-11+i%3,y=Math.floor(i/3);set(x,y,cl);set(y,x,cl);}}
var bitidx=0;for(var right=n-1;right>=1;right-=2){if(right===6)right=5;for(var vert=0;vert<n;vert++)for(j=0;j<2;j++){var xx=right-j,up=((right+1)&2)===0,yy=up?n-1-vert:vert;if(!f[yy][xx]&&bitidx<all.length*8){m[yy][xx]=((all[bitidx>>>3]>>>(7-(bitidx&7)))&1)!==0;bitidx++;}}}
function masked(mask,x,y){switch(mask){case 0:return (x+y)%2===0;case 1:return y%2===0;case 2:return x%3===0;case 3:return (x+y)%3===0;case 4:return (Math.floor(x/3)+Math.floor(y/2))%2===0;case 5:return x*y%2+x*y%3===0;case 6:return (x*y%2+x*y%3)%2===0;default:return ((x+y)%2+x*y%3)%2===0;}}
function penalty(){var score=0,x,y,c,run,rc,hist;function addhist(h,r){h.unshift(r);h.pop();}function count(h){var n1=h[1],core=n1>0&&h[2]===n1&&h[3]===n1&&h[4]===n1&&h[5]===n1;return (core&&h[0]>=n1*4&&h[6]>=n1?1:0)+(core&&h[6]>=n1*4&&h[0]>=n1?1:0);}function terminate(color,r,h){if(color){addhist(h,r);r=0;}addhist(h,r);return count(h);}
for(var axis=0;axis<2;axis++)for(var line=0;line<n;line++){rc=false;run=0;hist=[0,0,0,0,0,0,0];for(var t=0;t<n;t++){x=axis?line:t;y=axis?t:line;c=m[y][x];if(c===rc){run++;if(run===5)score+=3;else if(run>5)score++;}else{addhist(hist,run);if(!rc)score+=count(hist)*40;rc=c;run=1;}}score+=terminate(rc,run,hist)*40;}
for(y=0;y<n-1;y++)for(x=0;x<n-1;x++)if(m[y][x]===m[y][x+1]&&m[y][x]===m[y+1][x]&&m[y][x]===m[y+1][x+1])score+=3;
var dark=0;for(y=0;y<n;y++)for(x=0;x<n;x++)if(m[y][x])dark++;score+=(Math.ceil(Math.abs(dark*20-n*n*10)/(n*n))-1)*10;return score;}
var best=0,bestScore=1e9;for(var mask=0;mask<8;mask++){for(y=0;y<n;y++)for(x=0;x<n;x++)if(!f[y][x]&&masked(mask,x,y))m[y][x]=!m[y][x];format(mask);var sc=penalty();if(sc<bestScore){bestScore=sc;best=mask;}for(y=0;y<n;y++)for(x=0;x<n;x++)if(!f[y][x]&&masked(mask,x,y))m[y][x]=!m[y][x];}for(y=0;y<n;y++)for(x=0;x<n;x++)if(!f[y][x]&&masked(best,x,y))m[y][x]=!m[y][x];format(best);
var rows=[];for(y=0;y<n;y++){var s='';for(x=0;x<n;x++)s+=m[y][x]?'1':'0';rows.push(s);}return {size:n,rows:rows};}
function optsQuiet(o,d){if(o&&o.quiet!==undefined){var q=Number(o.quiet);if(q<0||q!==Math.floor(q))throw Error('quiet must be a nonnegative integer');return q;}return d;}
function cell(a,x,y){return y>=0&&y<a.size&&x>=0&&x<a.size&&a.rows[y].charAt(x)==='1';}
function text(a,o){o=o||{};var q=optsQuiet(o,2),d=o.dark===undefined?'██':String(o.dark),l=o.light===undefined?'  ':String(o.light),out=[];for(var y=-q;y<a.size+q;y++){var s='';for(var x=-q;x<a.size+q;x++)s+=cell(a,x,y)?d:l;out.push(s);}return out.join('\n');}
function half(a,o){o=o||{};var q=optsQuiet(o,2),out=[],h=a.size+2*q,w=h;for(var y=-q;y<a.size+q;y+=2){var s='';for(var x=-q;x<a.size+q;x++){var t=cell(a,x,y),b=cell(a,x,y+1);s+=t?(b?'█':'▀'):(b?'▄':' ');}out.push(s);}return out.join('\n');}
function bytesPng(a,scale,o){o=o||{};var q=optsQuiet(o,4);scale=scale==null?6:Number(scale);if(scale<1||scale!==Math.floor(scale))throw Error('scale must be a positive integer');var w=(a.size+2*q)*scale,h=w,rowbytes=Math.ceil(w/8),raw=[];for(var y=0;y<h;y++){raw.push(0);var line=[];for(var k=0;k<rowbytes;k++)line.push(255);for(var x=0;x<w;x++){var dark=cell(a,Math.floor(x/scale)-q,Math.floor(y/scale)-q);if(dark)line[x>>>3]&=~(128>>(x&7));}for(k=0;k<rowbytes;k++)raw.push(line[k]);}
var z=[120,1],p=0;while(p<raw.length){var n=Math.min(65535,raw.length-p),last=p+n===raw.length;z.push(last?1:0,n&255,(n>>>8)&255,(~n)&255,((~n)>>>8)&255);for(var r=0;r<n;r++)z.push(raw[p+r]);p+=n;}var s1=1,s2=0;for(p=0;p<raw.length;p++){s1=(s1+raw[p])%65521;s2=(s2+s1)%65521;}z.push((s2>>>8)&255,s2&255,(s1>>>8)&255,s1&255);
function crc(a1){var c=4294967295;for(var ii=0;ii<a1.length;ii++){c^=a1[ii];for(var jj=0;jj<8;jj++)c=(c>>>1)^((c&1)?3988292384:0);}return (c^4294967295)>>>0;}function chunk(type,data){var t=[];for(var ii=0;ii<type.length;ii++)t.push(type.charCodeAt(ii));var v=t.concat(data),len=data.length;return [(len>>>24)&255,(len>>>16)&255,(len>>>8)&255,len&255].concat(v,[(crc(v)>>>24)&255,(crc(v)>>>16)&255,(crc(v)>>>8)&255,crc(v)&255]);}function be32(n){return [(n>>>24)&255,(n>>>16)&255,(n>>>8)&255,n&255];}
var png=[137,80,78,71,13,10,26,10].concat(chunk('IHDR',be32(w).concat(be32(h),[1,0,0,0,0])),chunk('IDAT',z),chunk('IEND',[]));var alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',b64='';for(p=0;p<png.length;p+=3){var v=(png[p]<<16)|((png[p+1]||0)<<8)|(png[p+2]||0);b64+=alphabet[(v>>>18)&63]+alphabet[(v>>>12)&63]+(p+1<png.length?alphabet[(v>>>6)&63]:'=')+(p+2<png.length?alphabet[v&63]:'=');}return b64;}
var lib={qr_matrix:qr,qr_to_text:text,qr_to_halfblock:half,qr_to_png_base64:bytesPng};root.QRLIB=lib;if(typeof module!=='undefined'&&module.exports)module.exports=lib;
})(typeof globalThis!=='undefined'?globalThis:(typeof global!=='undefined'?global:this));

/* ============================================================================
 * B站每日签到 + 扫码登录（Surge 模块脚本 - 支持通知跳转网页看码）
 * ----------------------------------------------------------------------------
 * 运行环境：Surge iOS（$httpClient / $persistentStore / $notification / $done）
 * ==========================================================================*/
'use strict';

var BILI_APP = (function () {

  var API = {
    main: 'https://api.bilibili.com',
    live: 'https://api.live.bilibili.com',
    pass: 'https://passport.bilibili.com'
  };
  var UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 ' +
           '(KHTML, like Gecko) Version/17.4 Safari/605.1.15';
  var K = {
    ck: 'bili_ck_v1',
    qr: 'bili_qr_v1',
    tip: 'bili_tip_v1',
    busy: 'bili_busy_v1',
    seen: 'bili_seen_v1',
    hist: 'bili_hist_v1'
  };
  var QR_PAGE_BASE = 'https://bili-qr.bobolaoshi.workers.dev/qr.html';
  var QR_IMG_BASE = 'https://bili-qr.bobolaoshi.workers.dev/qr.png';
  var QR_TTL = 120;      // 本地缓存二维码的有效秒数（官方约 180 秒）
  var RETIP_INTERVAL = 20;
  var HOT_TIMEOUT = 6;
  var CK_DAYS = 28;

  /* ---------------------------------------------------------------- 基础工具 */
  function nowSec() { return Math.floor(Date.now() / 1000); }
  function sget(k) { try { return $persistentStore.read(k); } catch (e) { return null; } }
  function sset(k, v) { try { return $persistentStore.write(v, k) === true; } catch (e) { return false; } }
  function jget(k) {
    var s = sget(k);
    if (!s) return null;
    try { return JSON.parse(s); } catch (e) { return null; }
  }
  function jset(k, o) { return sset(k, JSON.stringify(o)); }
  function busy() {
    var o = jget(K.busy);
    return !!(o && (nowSec() - num(o.at, 0)) < 20);
  }
  function setBusy() { jset(K.busy, { at: nowSec() }); }
  function clearBusy() { jset(K.busy, { at: 0 }); }
  function log() {
    var a = Array.prototype.slice.call(arguments);
    try { console.log(a.join(' ')); } catch (e) {}
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function hms(d) {
    d = d || new Date();
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function num(v, d) {
    var n = parseInt(v, 10);
    return isNaN(n) ? d : n;
  }
  function esc(s) { return String(s === undefined || s === null ? '' : s); }
  function notify(title, sub, body, opt) {
    try { $notification.post(title, sub || '', body || '', opt || {}); } catch (e) {}
  }
  function finish(result) { try { $done(result || {}); } catch (e) {} }

  /* ------------------------------------------------------------ 参数与配置 */
  function conf() {
    var p = (typeof $argument === 'string' ? $argument : '').split('|');
    var autoQrRaw = esc(p[6]);
    var cookieRaw = esc(p[7]);
    var autoQr = true;
    if (autoQrRaw === 'false' || autoQrRaw === '0') autoQr = false;
    if (cookieRaw === '' && autoQrRaw !== '' && /SESSDATA=|bili_jct=/.test(autoQrRaw)) {
      cookieRaw = autoQrRaw;
      autoQr = true;
    }
    if (cookieRaw === '-' || cookieRaw === '') cookieRaw = '';
    return {
      mode: esc(p[0]) || 'auto',
      auto: esc(p[1]) !== 'false',
      share: esc(p[2]) === 'true',
      coin: num(p[3], 0),
      time: esc(p[4]),
      notifyFail: esc(p[5]) !== 'false',
      autoQr: autoQr,
      cookie: cookieRaw,
      forceQr: esc(p[8]) === 'true' || esc(p[8]) === '1'
    };
  }
  function trigger() {
    try { return (typeof $trigger === 'string') ? $trigger : ''; } catch (e) { return ''; }
  }

  /* ---------------------------------------------------------------- 网络层 */
  function http(o, cb) {
    var opts = { url: o.url, headers: o.headers || {}, timeout: o.timeout || 12 };
    if (o.body !== undefined && o.body !== null) opts.body = o.body;
    if (o.full) opts['full-header-mode'] = true;
    if (o.rawCookie) opts['auto-cookie'] = false;
    var method = o.method || 'get';
    var fn = ($httpClient && $httpClient[method]) ? $httpClient[method] : $httpClient.get;
    var closed = false;
    setBusy();
    var timer = setTimeout(function () {
      if (closed) return;
      closed = true;
      clearBusy();
      cb('请求超时');
    }, (opts.timeout + 4) * 1000);
    fn.call($httpClient, opts, function (err, resp, data) {
      if (closed) return;
      closed = true;
      clearBusy();
      if (typeof clearTimeout === 'function') {
        try { clearTimeout(timer); } catch (e) {}
      }
      cb(err, resp, data);
    });
  }

  function breq(o, cb) {
    var headers = {
      'User-Agent': o.ua || UA,
      'Referer': o.referer || 'https://www.bilibili.com/',
      'Origin': 'https://www.bilibili.com',
      'X-Surge-Skip-Scripting': 'true'
    };
    if (o.cookie) headers['Cookie'] = o.cookie;
    if (o.headers) {
      for (var k in o.headers) {
        if (Object.prototype.hasOwnProperty.call(o.headers, k)) headers[k] = o.headers[k];
      }
    }
    http({
      method: o.method || 'get',
      url: o.url,
      headers: headers,
      body: o.body,
      full: o.full,
      rawCookie: o.rawCookie,
      timeout: o.timeout || 12
    }, function (err, resp, data) {
      if (err) return cb(esc(err));
      var json = null;
      try { json = JSON.parse(data); } catch (e) { json = null; }
      cb(null, {
        status: resp ? resp.status : 0,
        headers: resp ? resp.headers : null,
        text: data,
        json: json
      });
    });
  }

  /* ------------------------------------------------------------ Cookie 处理 */
  function headerList(h) {
    var out = [];
    if (!h) return out;
    if (Object.prototype.toString.call(h) === '[object Array]') {
      for (var i = 0; i < h.length; i++) {
        if (h[i] && h[i].field !== undefined) {
          out.push({ field: String(h[i].field).toLowerCase(), value: String(h[i].value) });
        }
      }
      return out;
    }
    for (var k in h) {
      if (!Object.prototype.hasOwnProperty.call(h, k)) continue;
      var v = h[k];
      if (Object.prototype.toString.call(v) === '[object Array]') {
        for (var j = 0; j < v.length; j++) out.push({ field: k.toLowerCase(), value: String(v[j]) });
      } else {
        out.push({ field: k.toLowerCase(), value: String(v) });
      }
    }
    return out;
  }

  function pickCookies(resp, jumpUrl) {
    var jar = {};
    var list = headerList(resp && resp.headers);
    for (var i = 0; i < list.length; i++) {
      if (list[i].field !== 'set-cookie') continue;
      var parts = list[i].value.split(/,\s*(?=[^=;,\s]+=)/);
      for (var j = 0; j < parts.length; j++) {
        var pair = parts[j].split(';')[0] || '';
        var eq = pair.indexOf('=');
        if (eq <= 0) continue;
        var name = pair.slice(0, eq).replace(/^\s+|\s+$/g, '');
        var val = pair.slice(eq + 1).replace(/^\s+|\s+$/g, '');
        if (name && val) jar[name] = val;
      }
    }
    if (jumpUrl) {
      var q = String(jumpUrl).split('?')[1] || '';
      var segs = q.split('&');
      for (var s = 0; s < segs.length; s++) {
        var kv = segs[s].split('=');
        if (kv.length < 2) continue;
        var key = decodeURIComponent(kv[0]);
        if (!/^(SESSDATA|bili_jct|DedeUserID|DedeUserID__ckMd5|sid)$/i.test(key)) continue;
        if (jar[key]) continue;
        var value = kv.slice(1).join('=');
        try { value = decodeURIComponent(value); } catch (e) {}
        jar[key] = value;
      }
    }
    return jar;
  }
  function cookieString(jar) {
    var keys = ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid'];
    var out = [];
    for (var i = 0; i < keys.length; i++) {
      if (jar[keys[i]]) out.push(keys[i] + '=' + jar[keys[i]]);
    }
    return out.join('; ');
  }
  function hasTicket(jar) { return !!(jar && jar.SESSDATA && jar.bili_jct); }
  function csrfOf(cookie) {
    var m = /(?:^|;\s*)bili_jct=([^;]+)/.exec(String(cookie || ''));
    return m ? m[1] : '';
  }
  function maskCookie(cookie) {
    var s = esc(cookie);
    if (s.length <= 16) return s ? '(已设置)' : '(无)';
    return s.slice(0, 6) + '...' + s.slice(-4) + '（共 ' + s.length + ' 字符）';
  }
  function loadCk() {
    var o = jget(K.ck);
    if (o && o.cookie) return o;
    return null;
  }
  function saveCk(cookie, extra) {
    var o = loadCk() || {};
    o.cookie = cookie;
    o.at = nowSec();
    o.invalid = false;
    o.checkedAt = o.at;
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) o[k] = extra[k];
    jset(K.ck, o);
    return o;
  }

  /* ------------------------------------------------------------ B站 接口 */
  function apiNav(cookie, cb) {
    breq({ url: API.main + '/x/web-interface/nav', cookie: cookie }, function (err, r) {
      if (err) return cb('网络错误：' + err);
      var j = r.json;
      if (!j) return cb('登录态校验失败：返回内容无法解析');
      if (j.code !== 0 || !j.data || !j.data.isLogin) {
        return cb('登录态已失效' + (j.message ? '（' + j.message + '）' : ''));
      }
      var d = j.data;
      cb(null, {
        uname: d.uname || '',
        mid: d.mid || 0,
        coins: typeof d.money === 'number' ? d.money : null,
        level: (d.level_info && d.level_info.current_level) || 0,
        vip: d.vipStatus === 1
      });
    });
  }

  function apiSignInfo(cookie, cb) {
    breq({
      url: API.live + '/xlive/web-ucenter/v1/sign/WebGetSignInfo',
      cookie: cookie,
      referer: 'https://link.bilibili.com/p/center/index'
    }, function (err, r) {
      if (err) return cb('网络错误：' + err);
      var j = r.json;
      if (!j || j.code !== 0) return cb('直播签到状态查询失败' + (j && j.message ? '（' + j.message + '）' : ''));
      var d = j.data || {};
      cb(null, {
        status: num(d.status, 0),
        text: esc(d.text),
        hadDays: num(d.hadSignDays, 0),
        allDays: num(d.allDays, 0)
      });
    });
  }

  function apiDoSign(cookie, cb) {
    breq({
      url: API.live + '/xlive/web-ucenter/v1/sign/DoSign',
      cookie: cookie,
      referer: 'https://link.bilibili.com/p/center/index'
    }, function (err, r) {
      if (err) return cb('网络错误：' + err);
      var j = r.json;
      if (!j) return cb('直播签到失败：返回内容无法解析');
      if (j.code === 0) {
        var d = j.data || {};
        return cb(null, {
          ok: true,
          text: esc(d.text) || '签到成功',
          hadDays: num(d.hadSignDays, 0),
          allDays: num(d.allDays, 0)
        });
      }
      if (j.code === 1011040) return cb(null, { ok: true, text: '今日已签到', already: true });
      if (j.message && /下线|已结束|不可用|不支持/.test(j.message)) {
        return cb(null, { ok: true, retired: true, text: esc(j.message) });
      }
      cb(null, { ok: false, code: j.code, text: esc(j.message) || '签到失败' });
    });
  }

  function apiReward(cookie, cb) {
    breq({
      url: API.main + '/x/member/web/exp/reward',
      cookie: cookie,
      referer: 'https://account.bilibili.com/account/home'
    }, function (err, r) {
      if (err) return cb('网络错误：' + err);
      var j = r.json;
      if (!j || j.code !== 0) return cb('每日任务查询失败' + (j && j.message ? '（' + j.message + '）' : ''));
      var d = j.data || {};
      cb(null, { login: !!d.login, watch: !!d.watch, coins: !!d.coins, share: !!d.share });
    });
  }

  function apiPopular(cookie, cb) {
    breq({ url: API.main + '/x/web-interface/popular?ps=5&pn=1', cookie: cookie }, function (err, r) {
      if (err) return cb('网络错误：' + err);
      var list = (r.json && r.json.data && r.json.data.list) || [];
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].aid) {
          return cb(null, { aid: list[i].aid, title: esc(list[i].title) });
        }
      }
      cb('未取到可操作的视频');
    });
  }

  function apiShare(cookie, aid, cb) {
    var csrf = csrfOf(cookie);
    if (!csrf) return cb('Cookie 缺少 bili_jct，无法执行分享任务');
    var body = 'aid=' + aid + '&eab_x=2&ramval=0&source=pc_client_normal&ga=1&csrf=' +
               encodeURIComponent(csrf);
    breq({
      method: 'post',
      url: API.main + '/x/web-interface/share/add',
      cookie: cookie,
      body: body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      referer: 'https://www.bilibili.com/video/av' + aid
    }, function (err, r) {
      if (err) return cb('网络错误：' + err);
      var j = r.json;
      if (j && j.code === 0) return cb(null, { ok: true, text: '分享成功' });
      cb(null, { ok: false, text: (j && esc(j.message)) || '分享失败', code: j ? j.code : -1 });
    });
  }

  function apiCoin(cookie, aid, n, cb, selectLike) {
    var csrf = csrfOf(cookie);
    if (!csrf) return cb('Cookie 缺少 bili_jct，无法执行投币任务');
    var body = 'aid=' + aid + '&multiply=' + n + '&select_like=' + (selectLike ? 1 : 0) +
               '&cross_domain=true&source=web_normal&eab_x=1&ramval=6&ga=1&csrf=' +
               encodeURIComponent(csrf);
    breq({
      method: 'post',
      url: API.main + '/x/web-interface/coin/add',
      cookie: cookie,
      body: body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      referer: 'https://www.bilibili.com/video/av' + aid
    }, function (err, r) {
      if (err) return cb('网络错误：' + err);
      var j = r.json;
      if (j && j.code === 0) return cb(null, { ok: true, text: '投币 ' + n + ' 枚成功' });
      cb(null, { ok: false, text: (j && esc(j.message)) || '投币失败', code: j ? j.code : -1 });
    });
  }

  /* -------------------------------------------------------- 扫码登录 */
  function qrGenerate(cb, to) {
    breq({
      url: API.pass + '/x/passport-login/web/qrcode/generate?source=main-fe-header',
      timeout: to || 12
    }, function (err, r) {
      if (err) return cb('生成二维码失败：' + err);
      var j = r.json;
      if (!j || j.code !== 0 || !j.data || !j.data.qrcode_key) {
        return cb('生成二维码失败' + (j && j.message ? '（' + j.message + '）' : ''));
      }
      cb(null, { key: j.data.qrcode_key, url: j.data.url, ts: nowSec() });
    });
  }

  function qrPoll(key, cb, to) {
    breq({
      url: API.pass + '/x/passport-login/web/qrcode/poll?qrcode_key=' +
           encodeURIComponent(key) + '&source=main-fe-header',
      full: true,
      rawCookie: true,
      timeout: to || 12
    }, function (err, r) {
      if (err) return cb('轮询失败：' + err);
      var j = r.json;
      if (!j) return cb('轮询失败：返回内容无法解析');
      var d = j.data || {};
      var jump = esc(d.url);
      var rt = esc(d.refresh_token);
      if (!rt && jump) {
        var m = /[?&]refresh_token=([^&]*)/.exec(jump);
        if (m) { try { rt = decodeURIComponent(m[1]); } catch (e) { rt = m[1]; } }
      }
      cb(null, {
        code: num(d.code, -1),
        message: esc(d.message),
        jumpUrl: jump,
        refreshToken: rt,
        resp: r
      });
    });
  }

  function renderQr(text) {
    var out = { text: '', png: '' };
    if (typeof QRLIB === 'undefined' || !QRLIB) return out;
    try {
      var m = QRLIB.qr_matrix(text, 'L');
      out.text = QRLIB.qr_to_halfblock ? QRLIB.qr_to_halfblock(m) : QRLIB.qr_to_text(m);
      out.png = QRLIB.qr_to_png_base64 ? QRLIB.qr_to_png_base64(m, 6) : '';
      out.size = m.size;
    } catch (e) {
      log('二维码渲染失败：' + e);
    }
    return out;
  }

  /* -------------------------------------------------------- 签到主流程 */
  function runSteps(list, ctx, done) {
    var i = 0;
    function next() {
      if (i >= list.length) return done(null, ctx);
      var fn = list[i++];
      try {
        fn(ctx, function (err) {
          if (err) return done(err, ctx);
          next();
        });
      } catch (e) {
        done('执行异常：' + esc(e && e.message ? e.message : e), ctx);
      }
    }
    next();
  }

  function histLoad() { return jget(K.hist) || {}; }

  function doCheckin(c, manual, cb) {
    var ctx = { conf: c, lines: [], cookie: '', user: null, live: '', reward: null, tasks: [], failed: false, ran: false };

    runSteps([
      function (x, next) {
        if (c.cookie) { x.cookie = c.cookie; x.src = '模块参数'; return next(); }
        var s = loadCk();
        if (s && s.cookie) { x.cookie = s.cookie; x.src = '扫码登录'; return next(); }
        return next('NO_COOKIE');
      },
      function (x, next) {
        apiNav(x.cookie, function (err, info) {
          if (err) { x.authErr = err; return next('AUTH'); }
          x.user = info;
          next();
        });
      },
      function (x, next) {
        if (!c.auto) { x.live = '直播签到：已关闭（开启自动签到后执行）'; return next(); }
        apiSignInfo(x.cookie, function (err, info) {
          if (err) { x.live = '直播签到：状态查询失败（' + err + '）'; x.failed = true; return next(); }
          if (info.status === 1) {
            x.live = '直播签到：今日已签（本月 ' + info.hadDays + '/' + info.allDays + '）';
            x.liveSigned = true;
            return next();
          }
          apiDoSign(x.cookie, function (err2, res) {
            if (err2) { x.live = '直播签到：失败（' + err2 + '）'; x.failed = true; return next(); }
            if (res && res.ok) {
              x.liveSigned = true;
              if (res.retired) {
                x.live = '直播签到：B站已下线该活动，已自动跳过';
              } else {
                x.live = '直播签到：成功' + (res.already ? '（今日已签）' :
                         '（本月 ' + res.hadDays + '/' + res.allDays + (res.text ? '，' + res.text : '') + '）');
              }
            } else {
              x.live = '直播签到：失败' + (res && res.text ? '（' + res.text + '）' : '');
              x.failed = true;
            }
            next();
          });
        });
      },
      function (x, next) {
        apiReward(x.cookie, function (err, t) {
          if (err) { x.tasks.push('每日任务：查询失败（' + err + '）'); return next(); }
          x.reward = t;
          x.tasks.push('每日任务：登录' + (t.login ? '✓' : '✗') + ' 观看' + (t.watch ? '✓' : '✗') +
                       ' 投币' + (t.coins ? '✓' : '✗') + ' 分享' + (t.share ? '✓' : '✗'));
          next();
        });
      },
      function (x, next) {
        if (!c.share) return next();
        if (!x.reward) { x.tasks.push('分享任务：跳过（任务状态未知）'); return next(); }
        if (x.reward.share) { x.tasks.push('分享任务：已完成'); return next(); }
        apiPopular(x.cookie, function (err, v) {
          if (err) { x.tasks.push('分享任务：跳过（' + err + '）'); return next(); }
          apiShare(x.cookie, v.aid, function (err2, res) {
            x.tasks.push('分享任务：' + (err2 ? '失败（' + err2 + '）' : (res.ok ? '成功' : '失败（' + res.text + '）')));
            if (!res || !res.ok) x.failed = true;
            next();
          });
        });
      },
      function (x, next) {
        if (!c.coin || c.coin <= 0) return next();
        if (!x.reward) { x.tasks.push('投币任务：跳过（任务状态未知）'); return next(); }
        if (x.reward.coins) { x.tasks.push('投币任务：已完成'); return next(); }
        apiPopular(x.cookie, function (err, v) {
          if (err) { x.tasks.push('投币任务：跳过（' + err + '）'); return next(); }
          apiCoin(x.cookie, v.aid, c.coin, function (err2, res) {
            x.tasks.push('投币任务：' + (err2 ? '失败（' + err2 + '）' : (res.ok ? '成功（投出 ' + c.coin + ' 枚）' : '失败（' + res.text + '）')));
            if (!res || !res.ok) x.failed = true;
            next();
          });
        });
      }
    ], ctx, function (err) {
      if (err === 'NO_COOKIE') {
        ctx.result = 'no_cookie';
        ctx.lines.push('未找到登录态，请打开 Surge 策略选择页，点按「B站扫码登录」面板扫码。');
      } else if (err === 'AUTH') {
        ctx.result = 'auth_failed';
        ctx.lines.push('登录态不可用：' + ctx.authErr);
        ctx.lines.push('请打开哔哩哔哩 App 或点按「B站扫码登录」面板重新扫码。');
        if (ctx.src === '扫码登录') {
          var ckObj = loadCk();
          if (ckObj) { ckObj.invalid = true; ckObj.err = ctx.authErr; jset(K.ck, ckObj); }
        }
      } else if (err) {
        ctx.result = 'error';
        ctx.lines.push('执行中断：' + err);
      } else {
        ctx.result = 'done';
        ctx.lines.push('账号：' + (ctx.user.uname || '未知') + '（UID ' + ctx.user.mid + '，Lv' + ctx.user.level + '）');
        ctx.lines.push(ctx.live);
        for (var i = 0; i < ctx.tasks.length; i++) ctx.lines.push(ctx.tasks[i]);
        if (ctx.user.coins !== null) ctx.lines.push('硬币余额：' + ctx.user.coins);
      }
      ctx.ran = true;
      ctx.at = nowSec();

      if (ctx.result === 'done' || ctx.result === 'auth_failed' || ctx.result === 'no_cookie') {
        var h = histLoad();
        h.date = ymd();
        h.at = ctx.at;
        h.result = ctx.result;
        h.user = ctx.user ? (ctx.user.uname || '') : '';
        h.live = ctx.live || '';
        h.tasks = ctx.tasks || [];
        h.lines = ctx.lines;
        h.auto = !manual;
        jset(K.hist, h);
      }
      log('[bili] ' + ctx.lines.join(' / '));
      cb(ctx);
    });
  }

  function checkinNotify(ctx, c) {
    var title = 'B站签到';
    var sub = '';
    var body = ctx.lines.join('\n');
    if (ctx.result === 'done') {
      sub = ctx.failed ? '部分完成' : '已完成';
    } else if (ctx.result === 'auth_failed' || ctx.result === 'no_cookie') {
      sub = '需要重新登录';
    } else {
      sub = '失败';
    }
    var isFail = (ctx.result !== 'done') || ctx.failed;
    if (isFail && !c.notifyFail) {
      log('[bili] 失败通知已关闭，跳过通知');
      return;
    }
    notify(title, sub, body);
  }

  function autoFlow(c, manual) {
    var h = histLoad();
    var hasArg = (typeof $argument === 'string' && $argument.length > 0);
    /* 在 Surge 脚本编辑器里点运行/模拟 cron 时往往没有 $argument，此时视为手动调试，强制执行并弹通知 */
    if (!hasArg) {
      manual = true;
      log('[bili] 检测到未传入 $argument（脚本编辑器模拟运行），强制执行签到并发送通知');
    }
    if (!manual && c.auto === false) {
      log('[bili] 自动签到已关闭，跳过');
      return finish();
    }
    if (!manual && h.date === ymd() && h.auto) {
      log('[bili] 今日已自动执行过，跳过');
      return finish();
    }
    doCheckin(c, manual, function (ctx) {
      checkinNotify(ctx, c);
      finish();
    });
  }

  /* -------------------------------------------------------- 二维码状态 */
  function qrState() { return jget(K.qr); }
  function qrSave(o) { jset(K.qr, o); }
  function qrClear() { jset(K.qr, {}); }
  function lastTip() { var o = jget(K.tip) || {}; return num(o.at, 0); }
  function markTip() { jset(K.tip, { at: nowSec() }); }

  function reqHost() {
    try { return ($request && $request.hostname) ? String($request.hostname) : ''; } catch (e) { return ''; }
  }
  function markSeen(act) {
    var t = nowSec();
    var o = jget(K.seen);
    if (o && o.act === act && (t - num(o.at, 0)) < 10) return;
    var rec = { at: t, host: reqHost(), act: act };
    var old = o || {};
    if (act === 'seen') { rec.prevAt = num(old.at, 0); rec.prevHost = esc(old.host); rec.prevAct = esc(old.act); }
    jset(K.seen, rec);
  }

  function buildQrPageUrl(st) {
    var q = [];
    if (st && st.url) q.push('data=' + encodeURIComponent(st.url));
    if (st && st.key) q.push('key=' + encodeURIComponent(st.key));
    if (st && st.ts) q.push('ts=' + encodeURIComponent(st.ts));
    return QR_PAGE_BASE + (q.length ? ('?' + q.join('&')) : '');
  }

  function buildQrImgUrl(st) {
    if (!st || !st.url) return '';
    return QR_IMG_BASE + '?data=' + encodeURIComponent(st.url) + '&size=360&quiet=4';
  }

  function postQrNotify(st) {
    var pageUrl = buildQrPageUrl(st);
    var imgUrl = buildQrImgUrl(st);
    var opt = { url: pageUrl };
    if (imgUrl) opt['media-url'] = imgUrl;
    notify(
      'B站扫码登录',
      '长按展开通知看码；未出图可点此进网页',
      '约 3 分钟内有效；长按通知放大或点开网页存图后，回 B站 扫相册。',
      opt
    );
    markTip();
  }

  function issueQr(cb, to) {
    qrGenerate(function (err, q) {
      if (err) return cb(err);
      var art = renderQr(q.url);
      if (!art.png) return cb('二维码渲染失败');
      var st = { key: q.key, ts: q.ts, url: q.url, text: art.text, png: art.png, size: art.size };
      qrSave(st);
      cb(null, st);
    }, to);
  }

  function pollQr(st, cb, to) {
    qrPoll(st.key, function (err, res) {
      if (err) { log('[bili] 轮询异常：' + err); return cb(err); }
      if (res.code === 0) {
        var jar = pickCookies(res.resp, res.jumpUrl);
        if (!hasTicket(jar)) {
          qrClear();
          notify('B站扫码登录', '登录未完成', '扫码已确认，但未取到完整登录态。请重新打开哔哩哔哩 App 再扫一次。');
          return cb(null, res);
        }
        var ck = cookieString(jar);
        apiNav(ck, function (err2, user) {
          var extra = { refreshToken: res.refreshToken, ts: res.refreshToken ? nowSec() : 0 };
          if (!err2 && user) { extra.uname = user.uname; extra.mid = user.mid; }
          saveCk(ck, extra);
          qrClear();
          notify('B站扫码登录', '登录成功',
            '账号：' + ((user && user.uname) || '已保存') +
            (user ? '（UID ' + user.mid + '，Lv' + user.level + '）' : '') +
            '\n登录态已保存到本机，有效期约 ' + CK_DAYS + ' 天。');
          cb(null, res);
        });
        return;
      }
      if (res.code === 86038) { qrClear(); return cb(null, res); }
      if (res.code === 86090 && !st.scanned) {
        st.scanned = true;
        qrSave(st);
        notify('B站扫码登录', '已扫码', '请在哔哩哔哩 App 内完成确认。');
      }
      cb(null, res);
    }, to);
  }

  function ruleDone() { finish({ matched: false }); }

  function manualScan(c) {
    issueQr(function (err, st) {
      if (err) {
        notify('B站扫码登录', '生成失败', String(err));
        return finish();
      }
      postQrNotify(st);
      finish();
    });
  }

  function manualStatus(c) {
    var s = loadCk();
    var h = histLoad();
    if (!s || !s.cookie) {
      notify('B站签到状态', '尚未登录',
        '打开哔哩哔哩 App 时会自动弹出登录二维码；也可长按脚本「B站扫码登录」强制出码。');
      return finish();
    }
    apiNav(s.cookie, function (err, user) {
      var lines = [];
      if (err) {
        lines.push('登录态不可用：' + err);
        lines.push('打开哔哩哔哩 App 会重新弹码，或用「B站扫码登录」强制出码。');
        notify('B站签到状态', '需要重新登录', lines.join('\n'));
        return finish();
      }
      lines.push('账号：' + (user.uname || '未知') + '（UID ' + user.mid + '，Lv' + user.level + '）');
      lines.push('硬币：' + (user.coins === null ? '未知' : user.coins) + (user.vip ? '　大会员' : ''));
      lines.push('登录态保存于：' + (s.at ? new Date(s.at * 1000).toLocaleString() : '未知'));
      if (h.date === ymd() && h.lines && h.lines.length) {
        lines.push('—— 今日执行 ——');
        for (var i = 0; i < h.lines.length; i++) {
          if (i === 0 && /^账号：/.test(h.lines[i])) continue;
          lines.push(h.lines[i]);
        }
        lines.push('时间：' + ymd(new Date(h.at * 1000)) + ' ' + hms(new Date(h.at * 1000)));
      } else {
        lines.push('今日尚未执行签到。');
      }
      notify('B站签到状态', '正常', lines.join('\n'));
      finish();
    });
  }

  function triggerFlow(c) {
    var t = nowSec();
    if (busy()) return ruleDone();
    markSeen('seen');
    if (!c.autoQr) return ruleDone();
    /* 优化1：已有有效登录态（且未被标记为失效）时，不再弹码打扰；如填了手动 Cookie 也直接跳过 */
    var saved = loadCk();
    if (!c.forceQr && (c.cookie || (saved && saved.cookie && !saved.invalid))) {
      return ruleDone();
    }
    var st = qrState();
    var fresh = st && st.key && st.png && (t - num(st.ts, 0)) < QR_TTL;
    if (fresh) {
      if (t - lastTip() >= RETIP_INTERVAL) postQrNotify(st);
      if (t - num(st.poll, 0) < 3) return ruleDone();
      st.poll = t;
      qrSave(st);
      return pollQr(st, function () { ruleDone(); }, HOT_TIMEOUT);
    }
    if (st && st.key) qrClear();
    issueQr(function (err, st2) {
      if (err) { log('[bili] 出码失败：' + err); return ruleDone(); }
      markSeen('tip');
      postQrNotify(st2);
      ruleDone();
    }, HOT_TIMEOUT);
  }

  function main() {
    var c = conf();
    log('[bili] mode=' + c.mode + ' trigger=' + trigger() + ' auto=' + c.auto +
        ' share=' + c.share + ' coin=' + c.coin);
    try {
      if (c.mode === 'clear_ck' || c.mode === 'logout' || c.mode === 'reset_ck') {
        sset(K.ck, '');
        qrClear();
        notify('B站扫码登录', '已清除登录态', '已清空本地保存的 Cookie 与二维码缓存，下次打开 B站 将重新弹码。');
        return finish();
      }
      if (c.mode === 'test_qr') {
        return manualScan(c);
      }
      if (c.mode === 'trigger') return triggerFlow(c);
      if (c.mode === 'scan') return manualScan(c);
      if (c.mode === 'status') return manualStatus(c);
      if (c.mode === 'manual') return autoFlow(c, true);
      return autoFlow(c, false);
    } catch (e) {
      log('[bili] 异常：' + (e && e.message ? e.message : e));
      if (c.mode === 'trigger') return ruleDone();
      return finish();
    }
  }

  return {
    main: main,
    _test: {
      conf: conf,
      pickCookies: pickCookies,
      cookieString: cookieString,
      hasTicket: hasTicket,
      csrfOf: csrfOf,
      headerList: headerList,
      ymd: ymd,
      num: num,
      maskCookie: maskCookie,
      renderQr: renderQr,
      doCheckin: doCheckin,
      triggerFlow: triggerFlow,
      manualScan: manualScan,
      manualStatus: manualStatus,
      apiNav: apiNav
    }
  };
})();

BILI_APP.main();
