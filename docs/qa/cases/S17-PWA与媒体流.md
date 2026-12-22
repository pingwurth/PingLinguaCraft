# S17 PWA / 离线 / 媒体流 · 测试用例

> 功能点范围：F-S17-01 ~ F-S17-05（见 ../功能清单.md）。用例 15 条，其中 P0 5 条 / P1 9 条 / P2 1 条。
> 前置数据：`$BASE`（默认 `http://localhost:3000`）；**Service Worker 注册/注销与 Range 语义用例必须在生产构建（`next build` + `next start`，或 `./scripts/dev-https.sh` 拉起的 next start）下测**，dev 代理结果不作数（项目约定：媒体流验证一律走 next start）。媒体 Range 用例打 REAL-M13（视频，只读 GET，无破坏）；文件大小记为 `<size>`（先 `curl -sI` 取 Content-Length）。断网模拟用 DevTools Offline 或手机开飞行模式；PWA 安装与真机断网用例（端 M）需真机 + HTTPS（`./scripts/dev-https.sh`）。
> 源码依据：`app/manifest.ts`、`app/sw.ts`、`components/SwRegister.tsx`、`app/offline/page.tsx`、`app/api/media/[materialId]/route.ts`、`packages/core/src/media/range.ts`（分片上限 8MB）。

### TC-S17-001 manifest.webmanifest 形状
- 功能点：F-S17-01 manifest        需求：—
- 类型：功能   优先级：P1   端：D
- 前置：dev 或 next start 均可。
- 步骤：`curl -s $BASE/manifest.webmanifest | jq .`
- 预期：`200` 且字段逐字匹配：`name`=`PingLinguaCraft · 纸墨研习斋`、`short_name`=`纸墨研习`、`display`=`standalone`、`start_url`=`/`、`background_color`=`#f9f9fc`、`theme_color`=`#f9f9fc`；`icons` 恰 4 项：`/icon.svg`（sizes any, image/svg+xml, purpose any）、`/icon-192.png`（192x192）、`/icon-512.png`（512x512）、`/icon-maskable-512.png`（512x512, purpose maskable）；无 `orientation` 键（横屏精听不锁向）。

### TC-S17-002 四个图标文件可达
- 功能点：F-S17-01 manifest        需求：—
- 类型：功能   优先级：P1   端：D
- 步骤：`curl -s -o /dev/null -w '%{http_code} %{content_type} %{size_download}\n' $BASE/icon.svg`，对 `/icon-192.png`、`/icon-512.png`、`/icon-maskable-512.png` 各再来一遍。
- 预期：四个均 `200`；SVG 回 `image/svg+xml`，三个 PNG 回 `image/png` 且 `size_download` > 0（public/ 下四文件齐全：icon.svg / icon-192.png / icon-512.png / icon-maskable-512.png，另有构建产物 sw.js）。

### TC-S17-003 生产构建下 SW 注册
- 功能点：F-S17-02 Service Worker        需求：—
- 类型：功能   优先级：P0   端：D
- 前置：**必须 next start**（或 dev-https 的 next start 上游）；浏览器（Chrome/Edge）打开 `$BASE/`。
- 步骤：
  1. DevTools → Application → Service Workers（或在控制台执行 `navigator.serviceWorker.getRegistrations()`）
  2. `curl -s -o /dev/null -w '%{http_code}' $BASE/sw.js`
- 预期：
  - 步骤 1 存在 `/sw.js` 的注册且状态 activated/running；`navigator.serviceWorker.controller` 非空（刷新一次后）
  - 步骤 2 `200`。

### TC-S17-004 dev 模式注销旧 SW 并清理缓存
- 功能点：F-S17-02 Service Worker        需求：—
- 类型：功能   优先级：P1   端：D
- 前置：先按 TC-003 在生产构建下装上 SW；随后停掉 next start，改用 `next dev` 起同一地址。
- 步骤：
  1. dev 下打开 `$BASE/`
  2. 控制台依次执行 `await navigator.serviceWorker.getRegistrations()`、`await caches.keys()`
  3. 若步骤 1 前页面曾被旧 SW 控制，观察是否自动刷新一次；查 `sessionStorage.getItem('plc-sw-dev-cleaned')`
- 预期：
  - 步骤 2 注册列表为空；缓存键中不再有 `serwist`/`plc-` 前缀条目
  - 步骤 3 曾被控制时发生恰好一次整页 reload（`load` 事件 2 次：首进 + 重载），不循环。一次性标记在 reload **之前**写入、重载后的页面已不受控即被清除——稳态读回为 `null` 才是正确表现（`SwRegister.tsx:37-42`；若读回 `'1'` 反而说明刷新后仍被接管）
  - ⚠ 预埋疑点：清理为「尽力而为」（catch 静默），隐私模式/配额异常下可能残留旧缓存——发现 dev 加载旧 JS 先查此处。

### TC-S17-005 断网导航回退离线壳
- 功能点：F-S17-03 离线壳        需求：—
- 类型：功能   优先级：P0   端：M
- 前置：**必须生产构建**（SW 已激活，理想为真机 PWA + HTTPS；headless 可用 DevTools Offline 模拟）。服务在线时先访问任一页面使 SW 接管，再断网。
- 步骤：
  1. 断网后在 PWA 内点击任一导航（如侧栏「藏经阁库」或地址栏直达 `$BASE/library`）
- 预期：
  - 页面不是浏览器原生错误页，而是离线壳：图标 `cloud_off`、衬线标题「离线中」、说明文案「媒体与数据都在局域网服务上，需要联网。请检查手机网络、确认电脑上的服务在运行，然后重试。」、深朱「重试」按钮
  - `/api/*` 请求不经过 SW 缓存（denylist），离线时接口直接失败，不回旧数据。

### TC-S17-006 离线壳「重试」恢复在线
- 功能点：F-S17-03 离线壳        需求：—
- 类型：交互   优先级：P1   端：M
- 前置：生产构建 + SW 已接管。按「重试」钮的真实使用场景执行——**网络正常但服务没起来**：停掉 `next start` 后导航到 `$BASE/settings`，命中离线壳。（Chrome 在网络恢复的瞬间会自行整页重载离线期间打开的页面，CDP 导航原因为 `reload`——所以「断网 → 恢复网络 → 点重试」在 Chrome 上不可达，不作为判据。）
- 步骤：
  1. 服务仍停着，触屏点按「重试」
  2. 重新拉起 `next start`，再点按「重试」
- 预期：
  - 步骤 1 整页 `window.location.reload()`（文档计数 +1），服务未恢复故仍显示离线壳，不循环刷新
  - 步骤 2 再次整页重载后回到目标地址（`/settings` 正常渲染），不再显示离线壳。

### TC-S17-007 壳缓存缺失时的内联兜底页
- 功能点：F-S17-03 离线壳        需求：—
- 类型：异常   优先级：P2   端：D
- 前置：生产构建；DevTools → Application → Cache Storage 删除 `plc-offline-shell` 后，通过 Unregister + 刷新让 SW 重新 install（install 期服务不可达时保留旧壳——本用例模拟「首装取壳失败」）。
- 步骤：断网后导航到 `$BASE/settings`
- 预期：回退到最小内联页：标题「离线中」、正文「离线中，请检查网络后重试。」，HTTP 状态 503（sw.ts:110-115；构造时序较苛刻，待实测确认）。

### TC-S17-008 无 Range 全量 200 与响应头
- 功能点：F-S17-04 媒体流        需求：#4
- 类型：功能   优先级：P0   端：D
- 前置：**必须 next start**；`<id>` = REAL-M13（只读）。
- 步骤：`curl -s -D - -o /tmp/plc-media.bin $BASE/api/media/<id>`；`wc -c < /tmp/plc-media.bin`
- 预期：
  - `200`；`Accept-Ranges: bytes`；`Content-Type` 为该材料的 mediaMime；`Cache-Control: private, max-age=3600`（不带 `Content-Length`：Next 15.5 转发 Route Handler 响应时剥除该头并改为流式，属框架约束——D-095，修复方案拍板项 3 采纳 A；长度一律以 body 实际字节数断言）
  - body 完整可下载：字节数 = 文件字节数 `<size>`。

### TC-S17-009 Range `bytes=0-` 与 8MB 分片钳制
- 功能点：F-S17-04 媒体流        需求：#4
- 类型：功能   优先级：P0   端：D
- 前置：同 TC-008，且 `<size>` > 8MB（REAL-M13 视频满足；否则换任一 >8MB 夹具媒体）。
- 步骤：`curl -s -D - -o /tmp/plc-media.bin -H 'Range: bytes=0-' $BASE/api/media/<id>`；`wc -c < /tmp/plc-media.bin`
- 预期：`206`；`Content-Range: bytes 0-8388607/<size>`（结束位钳到 start+8MB-1）；body 字节数 = 8388608；`Accept-Ranges: bytes`（不带 `Content-Length`：Next 15.5 转发 Route Handler 响应时剥除该头并改为流式，属框架约束——D-095，修复方案拍板项 3 采纳 A；长度一律以 body 实际字节数断言）。

### TC-S17-010 Range `bytes=100-199` 精确区间
- 功能点：F-S17-04 媒体流        需求：#4
- 类型：功能   优先级：P1   端：D
- 步骤：`curl -s -D - -o /dev/null -H 'Range: bytes=100-199' $BASE/api/media/<id>`
- 预期：`206`；`Content-Range: bytes 100-199/<size>`；`Content-Length: 100`；body 恰 100 字节（`wc -c` 验证）。

### TC-S17-011 起点越界 416 与 `bytes=-0`
- 功能点：F-S17-04 媒体流        需求：#4
- 类型：异常   优先级：P0   端：D
- 步骤：
  1. `curl -s -D - -o /dev/null -H "Range: bytes=<size>-" $BASE/api/media/<id>`（起点 = 文件大小）
  2. `curl -s -D - -o /dev/null -H 'Range: bytes=-0' $BASE/api/media/<id>`
- 预期：
  - 均 `416`，响应头 `Content-Range: bytes */<size>` 且 `Accept-Ranges: bytes`，body 为空
  - 结束位越界不 416（`bytes=0-<size+1000>` → 206 钳到文件尾，RFC 钳制语义）。

### TC-S17-012 后缀区间 `bytes=-500`
- 功能点：F-S17-04 媒体流        需求：#4
- 类型：功能   优先级：P1   端：D
- 步骤：`curl -s -D - -o /tmp/plc-media.bin -H 'Range: bytes=-500' $BASE/api/media/<id>`；`wc -c < /tmp/plc-media.bin`
- 预期：`206`；`Content-Range: bytes <size-500>-<size-1>/<size>`；body 字节数 = 500（不带 `Content-Length`：Next 15.5 转发 Route Handler 响应时剥除该头并改为流式，属框架约束——D-095，修复方案拍板项 3 采纳 A；长度一律以 body 实际字节数断言）（后缀锚定文件尾；后缀长度超 8MB 时只保留最后 8MB，`bytes=-99999999` → Content-Range 起点为 `<size-8388608>`，待实测确认边界）。

### TC-S17-013 多区间 / 倒置 / 缺长度 → 200 全量
- 功能点：F-S17-04 媒体流        需求：#4
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -s -D - -o /dev/null -H 'Range: bytes=0-1,5-9' $BASE/api/media/<id>`
  2. `-H 'Range: bytes=5-1'`（倒置）；`-H 'Range: bytes=-'`（缺长度）；`-H 'Range: chunks=0-1'`（单位不符）
- 预期：
  - 均 `200` 全量（语法非法忽略 Range，而非 416/多部分 206），body 字节数 = `<size>`，`Accept-Ranges: bytes`（不带 `Content-Length`：Next 15.5 转发 Route Handler 响应时剥除该头并改为流式，属框架约束——D-095，修复方案拍板项 3 采纳 A；长度一律以 body 实际字节数断言）
  - ⚠ 预埋疑点：单区间实现按 RFC 9110 对多区间降级为全量；若客户端（某些播放器）依赖 multipart/byteranges 会拿不到分段——当前无此消费方，行为符合设计。

### TC-S17-014 HEAD 请求
- 功能点：F-S17-04 媒体流        需求：#4
- 类型：功能   优先级：P1   端：D
- 步骤：
  1. `curl -s -I $BASE/api/media/<id>`
  2. `curl -s -I -H 'Range: bytes=0-99' $BASE/api/media/<id>`
- 预期：
  - 步骤 1 `200`，响应头与 TC-008 一致（Accept-Ranges/Content-Type；同样不带 Content-Length），无 body
  - 步骤 2 预期 `206` + `Content-Range: bytes 0-99/<size>` 且无 body（Next route handler 由 GET 派生 HEAD，Range 头是否被派生路径保留——待实测确认；若回 200 全量头则记录为已知限制）。

### TC-S17-015 TTS 版本化缓存链
- 功能点：F-S17-05 TTS 音频        需求：#8
- 类型：功能   优先级：P1   端：D
- 前置：AI 引擎在线（本地 TTS 可用）；dev 或 next start 均可。
- 步骤：
  1. `curl -s -D - $BASE/api/media/tts/version`
  2. `curl -s -D - -o /dev/null "$BASE/api/media/tts?text=hello"`
  3. `curl -s -D - -o /dev/null "$BASE/api/media/tts?text=hello&v=<步骤1 的 v>"`
- 预期：
  - 步骤 1 `200 {"v":"<10 位十六进制>"}`，`Cache-Control: no-store`
  - 步骤 2 `302`，`Location` 为同 URL 且 `v` 已替换为当前指纹，`Cache-Control: no-store`
  - 步骤 3 `200`，`Content-Type: audio/mpeg`（edge-tts；kokoro 档案下为 audio/wav），`Cache-Control: public, max-age=31536000, immutable`（缺 text 的 400 分支见 S16 TC-069）。
