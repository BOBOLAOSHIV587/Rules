# YouTube 首页标签调控 


- 感谢 **Claude**（Anthropic）参与这个模块的分析、编写与逐项核验。 感谢 **[Maasea](https://github.com/Maasea/sgmodule)** 的 YouTube.Enhance，本模块的去广告判定规则来自它的开源脚本。
## 模块订阅链接
在 Surge →「模块」→「安装新模块」中粘贴：
HeyYouTubeChipBar！（本模块）：
```text
https://raw.githubusercontent.com/BOBOLAOSHIV587/Rules/main/JS/YouTube/JS/JS-7/YouTube-ChipBar.sgmodule
```
## 更新日志

### 2026-12-22

- **v13**：修复 v12 让首页变慢（大的首页要多等两秒多），去广告效果不变。

### 2026-12-17

- **v12**：并入「YouTube 首页去广告」模块（YouTube-ADBlock-on-Feed v9）。首页信息流再按广告特征扫一遍，删掉漏网的 Sponsored 广告卡片（以前漏掉的 Trip.com、Temu、IKEA 这类都能删掉），那个模块可以关掉了。

### 2026-12-02

- **v11**：修复下拉刷新首页后，顶部标签栏不按设置排列。
- **v10**：接管 Youtube (Music) Enhance 剩下的工作（播放页相关推荐和播放结束画面的广告、搜索广告、Shorts 广告、底栏「升级」和「+」按钮），现在只需本模块和双语字幕两个模块。
- **v9**：YouTube Music 外语歌词（日语、韩语、英语等）自动在每行下面加中文翻译；中文歌词不论简繁原样显示。
- **v8**：修复 YouTube Music 无法播放：Music 起播也不再经过 Maasea 中转；Music 不精简起播，保持一次要全。

### 2026-12-01

- **v7**：起播请求脚本改用 webview 引擎，让精简起播的请求改动真正生效。结论是：Surge 只在 webview 引擎下才接受请求脚本的改动。
- **v6**：调试模式下新增「请求改动是否生效」测试，平时与 v5 相同。
- **v5**：新增调试模式下的精简起播诊断记录（排查用），平时与 v4 相同。
- **v4**：精简起播默认开启；修改请求后同步 Content-Length，提高兼容性。

### 2026-11-30

- **v3**：新增「精简起播」：起播只先要播放信息，推荐列表和评论随后加载。
- **v2**：新增「起播加速」，起播不再经过 Maasea 中转；首页与播放页去广告、后台播放、画中画、默认开启字幕改为本地处理（JSC 引擎）。
- **v1.0.2**：修复标签重排偶发不生效；标签栏定位增加兜底；输出状态日志。
- **v1.0.1**：修复切换回 All 黑屏；New to you 默认排第 2 位。
- **v1.0.0**：首页标签重排、置顶 / 隐藏标签、仅保留核心标签。

## 其他模块与模块位置
如果还需要使用 **YouTube 双语字幕**，请把双语字幕模块放在本模块的**上面**。双语字幕模块的安装、使用方法及更新请查看
YouTube 自动简中双语字幕安装：
```text
https://raw.githubusercontent.com/BOBOLAOSHIV587/Rules/main/JS/YouTube/YouTube.Bilingual.sgmodule
```
**模块位置：从 v10 起只需要两个模块，就能做到去广告和双语字幕，并且起播快；不再需要 Youtube (Music) Enhance。从 v12 起也不再需要「YouTube 首页去广告」模块。**
Surge 对同一个请求只执行一个同类脚本，所以两个模块要分工，靠模块列表里的顺序决定谁接管哪些请求。
Surge 按列表从上到下生效，**越靠下优先级越高**。
请在 Surge 中保持以下顺序：
```text
HeyYouTube双语字幕！（上方）
↓
HeyYouTubeChipBar！（本模块，最下方）
```
本模块放最下方，首页、播放页、搜索、Shorts 和底栏的请求由它处理；字幕翻译由双语字幕模块处理，两者互不冲突。
