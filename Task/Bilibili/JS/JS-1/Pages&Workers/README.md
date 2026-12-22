## 哔哩哔哩登录用 GitHub Pages和 Cloudflare Worker 部署调用二维码（二选一）

### 部署步骤 GitHub Pages 仓库

* 1、上传子目录，在你的 GitHub Pages 仓库对应分支（如 main 或 gh-pages，按你仓库实际配置的 Pages 来源分支）下新建 bili-qr/ 目录。
* 2、上传 Pages-QR.html（以及若你想走远程模块，也可一并放 Bilibili-Checkin.js / Bilibili-Checkin.sgmodule）。
* 3、确认 Pages 访问地址。等 GitHub Pages 构建完成后，访问 https://<你的Pages域名>/bili-qr/Pages-QR.html 确认能正常打开。
* 4、改脚本里的跳转地址打开 Bilibili-Checkin-Pages.js：

    把 QR_PAGE_BASE 改成你真实的 https://<你的Pages域名>/bili-qr/Pages-QR.html。


### 部署步骤 Cloudflare Workers

* 1、登录 Cloudflare Dashboard → Compute & AI / Workers & Pages → Create → Create Worker。
* 2、随便起个名字（例如 bili-qr），点 Deploy 生成初始 Worker 域名（形如 https://bili-qr.<你的子域名>.workers.dev）。
* 3、点 Edit code，把上面整段代码粘贴进去，点击 Deploy。
* 4、浏览器先测一下：

    https://<你的Worker域名>/qr.png?data=[https://example.com] → 应直接看到一张黑白 PNG 二维码。

    https://<你的Worker域名>/qr.html?data=[https://example.com] → 应看到网页预览。
  
* 5、改脚本里的跳转地址打开 Bilibili-Checkin-Workers.js：

    QR_PAGE_BASE 改為 [https://<你的子域名>.workers.dev/qr.html](https://bili-qr.bobolaoshi.workers.dev/qr.html)

    QR_IMG_BASE 指向 [https://<你的子域名>.workers.dev/qr.png](https://bili-qr.bobolaoshi.workers.dev/qr.png)。
