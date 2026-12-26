# S16 API 契约 · 测试用例

> 功能点范围：F-S16-01 ~ F-S16-08（见 ../功能清单.md）。用例 70 条，其中 P0 14 条 / P1 47 条 / P2 9 条。
> 前置数据：4xx 文案与状态码逐字取自 `apps/web/src/app/api/**/route.ts`、`apps/web/src/lib/server/params.ts`、`apps/web/src/lib/providers.ts`。基址 `$BASE`（默认 `http://localhost:3000`）；夹具 id 以变量引用：`$FX_C1`~`$FX_C4`（空卷）、`$FX_M2`（工坊副本）、`$FX_BIG_M`（FX-BIG 中任一待处理材料）、`$FX_CUE`（FX-M2 中任一句段）、`$FX_WORD`（FX-W 中任一词）、`$FX_FAV`（FX-F 中任一收藏）；执行前从 P3 夹具登记处取值。
> 执行纪律：破坏性请求（DELETE / 改数据的 PATCH / 会建数据的 POST）只打夹具（FX-C1~C4、FX-M2、FX-P 及其派生行），绝不对真实卷 / 材料 / 档案发 DELETE 或 PATCH；只读 GET 可打真实数据（REAL-M12 / REAL-M13 / REAL-C25）。用例不得出现任何真实 API Key / 真实云端端点。

## 一、错误文案清单（按资源分组；行号为本分支源码行）

### G0 参数闸（跨路由共用单源 `lib/server/params.ts`）

| 状态码 | 触发条件 | 文案 | 出处 |
|---|---|---|---|
| 400 | 动态段 id 经 `parseIdParam` 非正整数（NaN/0/负数/小数非法值） | `参数非法` | params.ts:18-21 + 约 30 个 route.ts 各自出口 |
| 400 | JSON 请求体经 `readJsonBody` 为非法 JSON / null / 数组 / 原始值 | `请求体非法` | params.ts:29-38 + 约 25 个 route.ts 各自出口 |

`parseIdParam` 语义（TC-S16-001 依据）：`Number(raw)` 后 `Number.isInteger(n) && n > 0 && n <= Number.MAX_SAFE_INTEGER` 才放行——`abc`→NaN 400；`0`/`-1`→400；`1e3`→1000 合法；`1.0`→1 合法；越界大整数→400。任务型 POST（`restt`/`retranslate`/`level`/`analyze`/`deep`/`ai-note` 等）同样走 `readJsonBody`：坏 body / 合法 JSON `null` / 数组 / 原始值一律 400 `请求体非法`（修复前曾用 `request.json().catch(()=>({}))` 静默容忍，`null` 会穿透成 TypeError 500）。

### G1 材料集（api/collections）

| 状态码 | 触发条件 | 文案 | 出处 |
|---|---|---|---|
| 400 | POST body 非法 JSON/数组 | `请求体非法` | collections/route.ts:57 |
| 400 | POST name/description/cefrLevel 字段类型不符（数字、数组） | `文本字段类型非法` | collections/route.ts:62（清洗见 collection-input.ts:53） |
| 400 | POST name 超 40 字 | `材料集名超长（上限 40 字）` | collections/route.ts:65 |
| 400 | POST name 缺失/空白/null | `材料集名不能为空` | collections/route.ts:67 |
| 400 | POST cover 非对象（字符串/数组）或清洗后全字段非法（如 texture 拼错） | `cover 封面配置非法` | collections/route.ts:73、78 |
| 400 | GET [id] id 非正整数 | `参数非法` | collections/[id]/route.ts:23 |
| 404 | GET [id] 卷不存在 | `材料集不存在` | collections/[id]/route.ts:30 |
| 400 | PATCH [id] id 非法 | `参数非法` | collections/[id]/route.ts:52 |
| 400 | PATCH body 非法 | `请求体非法` | collections/[id]/route.ts:54 |
| 400 | PATCH 文本字段类型不符 | `文本字段类型非法` | collections/[id]/route.ts:60 |
| 400 | PATCH name 空白/null | `材料集名不能为空` | collections/[id]/route.ts:61 |
| 400 | PATCH name 超 40 字 | `材料集名超长（上限 40 字）` | collections/[id]/route.ts:63 |
| 400 | PATCH cover 非对象/清洗失败（传 null 走清空分支不报错） | `cover 封面配置非法` | collections/[id]/route.ts:74、77 |
| 400 | PATCH sortOrder 非整数（字符串/布尔/数组/null） | `sortOrder 必须是整数` | collections/[id]/route.ts:89 |
| 400 | DELETE [id] id 非法 | `参数非法` | collections/[id]/route.ts:111 |
| 404 | DELETE [id] 卷不存在（0 行删除，不动磁盘） | `材料集不存在` | collections/[id]/route.ts:123 |

⚠ PATCH 指向不存在的卷时 0 行更新仍回 `200 {ok:true}`（collections/[id]/route.ts:97-101 无存在性检查）——TC-S16-011。

### G2 集内列表与封面（api/collections/[id]/materials、cover、cover-image）

| 状态码 | 触发条件 | 文案 | 出处 |
|---|---|---|---|
| 400 | materials [id] 非法 | `参数非法` | [id]/materials/route.ts:30 |
| 400 | cover [id] 非法（**纯文本响应，非 JSON**） | `非法材料集 id` | [id]/cover/route.ts:30 |
| 404 | cover 卷未配置插画（纯文本） | `该材料集无封面插画` | [id]/cover/route.ts:41 |
| 403 | cover 解析后路径越出媒体根（纯文本） | `非法路径` | [id]/cover/route.ts:48 |
| 404 | cover 配置了插画但文件缺失/非文件（纯文本） | `封面插画缺失` | [id]/cover/route.ts:56、58、68 |
| 413 | cover-image Content-Length 前置闸或解析后 >5MB | `封面插画超过 5MB` | cover-image/route.ts:68、88 |
| 400 | cover-image 畸形/截断 multipart | `请求体非法（multipart 解析失败）` | cover-image/route.ts:77 |
| 400 | cover-image 缺 file 字段 | `缺少 file 字段` | cover-image/route.ts:81 |
| 400 | cover-image MIME 非 PNG/JPG/WebP | `封面插画仅支持 PNG / JPG / WebP` | cover-image/route.ts:85 |
| 400 | cover-image 读取上传内容失败（客户端中断类） | `请求体非法（读取上传内容失败）` | cover-image/route.ts:94 |
| 400 | cover-image 魔数与声明 MIME 不符（伪装） | `文件内容与声明的格式不符` | cover-image/route.ts:99 |

### G3 材料主路由（api/materials/[id]）

| 状态码 | 触发条件 | 文案 | 出处 |
|---|---|---|---|
| 400 | GET id 非法 | `参数非法` | materials/[id]/route.ts:21 |
| 404 | GET 材料不存在或已软删 | `材料不存在` | materials/[id]/route.ts:24 |
| 400 | PATCH id 非法 / body 非法 | `参数非法` / `请求体非法` | materials/[id]/route.ts:86、88 |
| 400 | PATCH collectionId 非正整数（字符串/0/负/布尔/数组） | `collectionId 非法` | materials/[id]/route.ts:95 |
| 404 | PATCH 移卷时材料不存在/已软删 | `材料不存在` | materials/[id]/route.ts:122 |
| 404 | PATCH 目标卷不存在 | `目标材料集不存在` | materials/[id]/route.ts:123 |
| 409 | PATCH 材料有在跑任务（含句级 restt_cue） | `该材料有进行中的任务（字幕/翻译等），完成后再移动` | materials/[id]/route.ts:126 |
| 409 | PATCH 库内路径前缀与所属卷不符（历史脏数据） | `材料库内路径与所属卷不符（历史数据异常），请先修复路径再移动` | materials/[id]/route.ts:155 |
| 400 | DELETE id 非法 | `参数非法` | materials/[id]/route.ts:228 |

⚠ DELETE 软删不存在的 id 仍回 `200 {ok:true}`（materials/[id]/route.ts:225-235 无存在性检查）。

### G4 材料子资源（cues / progress / subtitles / restt / retranslate / challenge / quiz）

| 状态码 | 触发条件 | 文案 | 出处 |
|---|---|---|---|
| 400 | 各子路由 [id] 非法（cues GET/POST、progress、subtitles GET/POST、restt、retranslate、challenge GET/POST、quiz GET/POST、attempt GET/POST、self-check） | `参数非法` | cues/route.ts:23、61；progress:28；subtitles:24、74；restt:18；retranslate:18；challenge:24、51；quiz:22、55；attempt:23、84；self-check:21 |
| 400 | JSON body 路由的 body 非法（cues POST、progress、subtitles POST、challenge POST、attempt POST、self-check） | `请求体非法` | cues/route.ts:58；progress:26；subtitles:68；challenge:53；attempt:25；self-check:23 |
| 400 | subtitles format/mode 白名单外 | `非法的 format/mode` | subtitles/route.ts:31 |
| 404 | subtitles GET 无句段（**材料不存在也走此文案**） | `该材料暂无字幕` | subtitles/route.ts:43 |
| 400 | subtitles POST content 空白 | `字幕内容为空` | subtitles/route.ts:70 |
| 404 | subtitles POST 材料不存在 | `材料不存在` | subtitles/route.ts:76 |
| 422 | subtitles POST 解析出 0 条句段（附首个解析错误） | `解析出 0 条句段（…）` | subtitles/route.ts:83 |
| 400 | challenge POST mode 白名单外 | `玩法必须为 grid/dictation/shadow_score/shadowing/recite/scenario` | challenge/route.ts:56 |
| 400 | challenge POST score 非有限数字 | `score 必须为数字` | challenge/route.ts:61 |
| 404 | challenge POST 材料不存在 | `材料不存在` | challenge/route.ts:70 |
| 400 | quiz POST 字幕未就绪 | `字幕未就绪，无法出题` | quiz/route.ts:64 |
| 404 | quiz POST 材料不存在 | `材料不存在` | quiz/route.ts:62 |
| 404 | attempt POST artifactId 不属于本材料/不存在 | `测验不存在` | attempt/route.ts:42 |
| 400 | self-check 缺 attemptId | `缺少 attemptId` | self-check/route.ts:24 |
| 400 | self-check correct 非 strictly 布尔（如 `"false"`） | `correct 必须为布尔值` | self-check/route.ts:27 |
| 404 | self-check 作答记录不存在/非本材料 | `作答记录不存在` | self-check/route.ts:36 |
| 403 | self-check 回写非 qa 题 | `仅问答题支持自评回写` | self-check/route.ts:38 |

⚠ GET /api/materials/[id]/cues 对不存在的材料回 `200 {cues:[]}`（无 404 分支，cues/route.ts:20-43）——TC-S16-024。

### G5 句段级（api/cues/[id] 及子路由）

| 状态码 | 触发条件 | 文案 | 出处 |
|---|---|---|---|
| 400 | 各路由 [id] 非法（PATCH/DELETE、analyze、imitate、level POST/GET、recordings GET/POST、restt、retranslate、shadow-score） | `参数非法` | [id]/route.ts:21、76；analyze:23；imitate:28；level:22、51；recordings:27、49；restt:22；retranslate:22；shadow-score:94 |
| 400 | PATCH body 非法 / imitate body 非法 | `请求体非法` | [id]/route.ts:30；imitate:30 |
| 400 | PATCH startMs 非有限数 | `startMs 非法` | [id]/route.ts:37 |
| 400 | PATCH endMs 非有限数 | `endMs 非法` | [id]/route.ts:44 |
| 404 | DELETE 句段不存在 | `句段不存在` | [id]/route.ts:78 |
| 404 | analyze / imitate / level / retranslate / shadow-score 句段不存在 | `句段不存在` | analyze:27；imitate:36；level:27；retranslate:30；shadow-score:97 |
| 404 | recordings POST 材料行缺失（孤儿句段） | `材料不存在` | recordings/route.ts:69 |
| 400 | imitate userText 空白 | `仿写内容为空` | imitate/route.ts:32 |
| 400 | imitate 无可用云 LLM 档案 | `未配置 LLM 档案（设置页添加 GLM/DeepSeek/GPT 等端点）` | imitate:40（文案单源 lib/server/providers.ts:42） |
| 400 | retranslate zh2en 且该句无译文 | `该句暂无中文译文` | retranslate/route.ts:34 |
| 400 | retranslate en2zh 且原文为空 | `原文为空` | retranslate/route.ts:34 |
| 400 | retranslate 无云翻译档案 | `未配置翻译档案（请在设置页添加）` | retranslate/route.ts:39 |
| 400 | recordings / shadow-score 空 body | `录音为空` | recordings:72；shadow-score:100 |
| 413 | recordings >30MB / shadow-score >5MB | `录音过大` | recordings:73；shadow-score:101 |

⚠ PATCH /api/cues/999999 对不存在句段回 `200 {ok:true,edited:[…]}`（[id]/route.ts:65 无存在性检查）——TC-S16-032。

### G6 导入与任务（api/import/**、api/jobs/**）

| 状态码 | 触发条件 | 文案 | 出处 |
|---|---|---|---|
| 400 | link body 非法 / text body 非法 | `请求体非法` | link:27；text:27 |
| 400 | link url 缺失或非 http(s):// 开头 | `请提供合法的 http(s) 链接` | link/route.ts:30 |
| 404 | link collectionId 不存在（**`"abc"` 经 Number() → NaN → 也走 404，无 400 分支**） | `材料集不存在` | link/route.ts:38 |
| 400 | text 空白 | `文本不能为空` | text/route.ts:29 |
| 404 | text collectionId 不存在 | `材料集不存在` | text/route.ts:36 |
| 400 | text 切不出句子（纯标点等） | `未切出有效句子` | text/route.ts:40 |
| 413 | upload Content-Length 前置闸或 file.size >2GB | `文件超过 2GB，请改用链接导入` | upload/route.ts:36、54 |
| 400 | upload 缺 file 或 collectionId 非正整数 | `缺少 file 或 collectionId` | upload/route.ts:51 |
| 404 | upload collectionId 不存在 | `材料集不存在` | upload/route.ts:62 |
| 400 | jobs ?materialId= 给了但非法 | `参数非法` | jobs/route.ts:24 |
| 404 | jobs/[id] 任务 id 不存在（**id 为 UUID 字符串，任意串含 `abc` 都 404，无数值闸**） | `任务不存在` | jobs/[id]/route.ts:21 |

### G7 档案与设置（api/providers/**、api/engine/**）

| 状态码 | 触发条件 | 文案 | 出处 |
|---|---|---|---|
| 400 | POST body 非法 | `请求体非法` | providers/route.ts:48 |
| 400 | POST capability 白名单外 | `能力必须为 stt/tts/align/translate/llm/speech_eval` | providers/route.ts:53 |
| 400 | POST name 空白 | `档案名不能为空` | providers/route.ts:55 |
| 400 | POST/PATCH validateProfile：kind 非 local/cloud | `类型必须为 local/cloud` | providers/route.ts:59 → lib/providers.ts:58 |
| 400 | validateProfile：cloud 无端点 | `云端档案必须填写端点 URL` | lib/providers.ts:59 |
| 400 | validateProfile：llm/translate/speech_eval 存成 local | `该能力仅支持云端档案（本地模型走 OpenAI 兼容端点地址）` | lib/providers.ts:63 |
| 400 | validateProfile：speech_eval 缺 appId/secretId | `口语评测档案必须填写服务地址、appId 与 secretId` | lib/providers.ts:71 |
| 400 | PATCH [id] id 非法 / body 非法 | `参数非法` / `请求体非法` | [id]/route.ts:23、32 |
| 404 | PATCH [id] 档案不存在 | `档案不存在` | [id]/route.ts:39 |
| 400 | POST [id] 非 action=default | `未知操作（支持 action=default）` | [id]/route.ts:78 |
| 404 | POST [id] 档案不存在 | `档案不存在` | [id]/route.ts:86 |
| 400 | DELETE [id] id 非法 | `参数非法` | [id]/route.ts:105 |
| 404 | DELETE [id] 档案不存在 | `档案不存在` | [id]/route.ts:112 |
| 400 | models body 非法 / 端点空 | `请求体非法` / `端点 URL 不能为空` | models/route.ts:33、36 |
| 400 | test body 非法 | `请求体非法` | test/route.ts:28 |
| 400 | test capability 非 llm/translate | `该能力暂不支持在线测试` | test/route.ts:33 |

engine 三路由无 4xx：GET /api/engine 引擎离线回 `200 {healthy:false, capabilities:null}`；tts-voices / kokoro 失败走 502。

### G8 词与复习（api/words/**、api/word-books/**、api/review/**）

| 状态码 | 触发条件 | 文案 | 出处 |
|---|---|---|---|
| 400 | words POST body 非法 | `请求体非法` | words/route.ts:25 |
| 400 | words word 空白 | `单词不能为空` | words/route.ts:27 |
| 400 | words 归一化后非英文词（数字/符号） | `非有效英文单词` | words/route.ts:29 |
| 400 | words [id] PATCH id 非法 / body 非法 | `参数非法` / `请求体非法` | [id]/route.ts:19、21 |
| 400 | words PATCH status 白名单外 | `非法的单词状态` | [id]/route.ts:29 |
| 400 | words DELETE id 非法 | `参数非法` | [id]/route.ts:44 |
| 400 | ai-note POST id 非法 | `参数非法` | ai-note/route.ts:17（**无词存在性检查，不存在 id 也 202**） |
| 400 | deep POST/GET id 非法 | `参数非法` | deep/route.ts:22、52 |
| 404 | deep POST 单词不存在 | `单词不存在` | deep/route.ts:26 |
| 400 | discriminate POST id 非法 / body 非法；GET id 非法 | `参数非法` / `请求体非法` | discriminate/route.ts:38、42、88 |
| 404 | discriminate POST 单词不存在 | `单词不存在` | discriminate/route.ts:53 |
| 400 | manual GET id 非法 | `参数非法` | manual/route.ts:21 |
| 404 | manual GET 单词不存在 | `单词不存在` | manual/route.ts:42 |
| 400 | write-check id 非法 / body 非法 | `参数非法` / `请求体非法` | write-check/route.ts:30、32 |
| 400 | write-check text 非字符串 | `text 必须是字符串` | write-check/route.ts:35 |
| 400 | write-check text 空白 | `仿写内容为空` | write-check/route.ts:37 |
| 400 | write-check text >600 字 | `仿写内容超长（上限 600 字）` | write-check/route.ts:39 |
| 404 | write-check 单词不存在 | `单词不存在` | write-check/route.ts:50 |
| 400 | write-check 无 LLM 档案 | `未配置 LLM 档案（设置页添加 GLM/DeepSeek/GPT 等端点）` | write-check/route.ts:105 |
| 400 | word-books POST body 非法 / 空名 | `请求体非法` / `生词本名不能为空` | word-books/route.ts:41、43 |
| 409 | word-books POST 重名（UNIQUE 收敛） | `已存在同名生词本` | word-books/route.ts:55 |
| 400 | word-books [id] GET/PATCH/DELETE id 非法；PATCH body 非法 | `参数非法` / `请求体非法` | [id]/route.ts:19、38、40、58 |
| 400 | review/answer body 非法 | `请求体非法` | answer/route.ts:21 |
| 400 | review/answer 缺 wordId 或 rating 白名单外 | `需要 wordId 与合法 rating` | answer/route.ts:25 |
| 404 | review/answer 单词不存在 | `单词不存在` | answer/route.ts:31 |

### G9 收藏 / 录音 / 侍读 / 检索 / 媒体 / 产物

| 状态码 | 触发条件 | 文案 | 出处 |
|---|---|---|---|
| 400 | favorites POST body 非法 | `请求体非法` | favorites/route.ts:65 |
| 400 | favorites cueId 非正整数 | `缺少或非法 cueId` | favorites/route.ts:68 |
| 400 | favorites cueId 指向不存在的句段（**400 而非 404**） | `句段不存在` | favorites/route.ts:78 |
| 400 | favorites [id] PATCH id 非法 / body 非法 | `参数非法` / `请求体非法` | [id]/route.ts:20、22 |
| 400 | favorites POST ?action= 非 reanalyze | `未知操作（支持 action=reanalyze）` | [id]/route.ts:40 |
| 404 | favorites POST 收藏不存在 | `收藏不存在` | [id]/route.ts:44 |
| 400 | 孤儿收藏（cueId 已空）重新解析 | `原句已随重转写/重导入失效，无法重新生成解析（收藏文本以快照保留）` | [id]/route.ts:48 |
| 400 | favorites DELETE id 非法 | `参数非法` | [id]/route.ts:65 |
| 400 | categories POST body 非法 / 空名 | `请求体非法` / `分类名不能为空` | favorite-categories/route.ts:32、34 |
| 409 | categories POST 重名 | `已存在同名分类` | favorite-categories/route.ts:46 |
| 400 | categories DELETE ?id= 缺失/非法 | `缺少或非法 id` | favorite-categories/route.ts:58 |
| 404 | categories DELETE 分类不存在 | `分类不存在` | favorite-categories/route.ts:69 |
| 400 | recordings [id] GET/DELETE id 非法 | `参数非法` | recordings/[id]/route.ts:22、50 |
| 404 | recordings GET 记录不存在 / 文件缺失 | `录音不存在` / `录音文件缺失` | recordings/[id]/route.ts:29、31 |
| 400 | threads [id] GET/DELETE id 非法 | `参数非法` | threads/[id]/route.ts:19、41 |
| 404 | threads [id] GET 会话不存在 | `会话不存在` | threads/[id]/route.ts:26 |
| 400 | tutor body 非法 | `请求体非法` | tutor/route.ts:36 |
| 400 | tutor content 空白 | `内容为空` | tutor/route.ts:38 |
| 400 | tutor 无 LLM 档案 | `未配置 LLM 档案（设置页添加 GLM/DeepSeek/GPT 等端点）` | tutor/route.ts:42 |
| 400 | search q >100 字 | `检索词过长（上限 100 字）` | search/route.ts:43 |
| 400 | media [materialId] 非法（**纯文本**） | `非法材料 id` | media/[materialId]/route.ts:63 |
| 404 | media 材料不存在/无媒体文件（纯文本） | `材料不存在或无媒体文件` | media/[materialId]/route.ts:75 |
| 403 | media 路径越界（纯文本） | `非法路径` | media/[materialId]/route.ts:83 |
| 404 | media 文件缺失（纯文本） | `媒体文件缺失` | media/[materialId]/route.ts:93、99 |
| 400 | tts 缺 text | `缺少 text` | media/tts/route.ts:29 |
| 404 | artifacts [id] 产物不存在（**纯文本；id 走 Number()，`abc` 也 404**） | `产物不存在` | artifacts/[id]/route.ts:31 |
| 403 | artifacts 路径越出 ~/.pinglc/artifacts | `产物路径非法` | artifacts/[id]/route.ts:38、49 |
| 404 | artifacts 文件缺失 | `产物文件缺失` | artifacts/[id]/route.ts:40、45 |

清单合计 149 行（共享闸门按路由组合并），去重后独立 4xx 文案 86 条。`非法路径`（G2/G9）、`封面插画缺失`、`媒体文件缺失`、`产物路径非法/缺失`、409 路径不符等需直改库或移文件才能构造的分支在表中列出，对应用例标了前置或注明不断言。

## 二、用例

### TC-S16-001 数值 id 闸矩阵（abc / 0 / -1 / 1e3 / 1.0）
- 功能点：F-S16-01 参数闸        需求：—
- 类型：异常   优先级：P0   端：D
- 前置：`BASE` 可达（dev 或 next start 均可）；库中无 id=1000 的卷。
- 步骤：
  1. `curl -s $BASE/api/collections/abc`、`.../0`、`.../-1`
  2. `curl -s $BASE/api/collections/1e3`
  3. `curl -s $BASE/api/collections/1.0` 与 `curl -s $BASE/api/collections/1` 对比
- 预期：
  - 步骤 1 三者均 `400`，body `{"error":"参数非法"}`
  - 步骤 2 `1e3` 经 `Number()` 得 1000、是正整数 → **放行**，落库查询后 id 1000 不存在 → `404 {"error":"材料集不存在"}`
  - 步骤 3 `1.0` 与 `1` 响应完全一致（`Number("1.0")===1`，同一 id）
  - ⚠ 预埋疑点：科学计数法与 `1.0` 这类非常规 id 串不被 400 拦截，直接进入 SQL 查询；超安全整数（如 `99999999999999999999`）同样放行（`Number` → 1e20 为整数）——依赖下游「查无此行」兜底成 404，而非参数闸拒绝。

### TC-S16-002 readJsonBody 四态（非法 JSON / null / 数组 / 原始值）
- 功能点：F-S16-01 参数闸        需求：—
- 类型：异常   优先级：P0   端：D
- 前置：同上；目标路由选 POST /api/collections（body 闸在 id 闸之前生效的路由）。
- 步骤：
  1. `curl -s -X POST $BASE/api/collections -H 'content-type: application/json' -d '[1,2]'`
  2. 同上 `-d 'null'`；`-d '"x"'`；`-d '{"name":'`（截断 JSON）
- 预期：
  - 四个请求均 `400`，body `{"error":"请求体非法"}`，无一变成 500 或被静默接受（params.ts:29-38 对 null/数组/原始值/解析失败统一收口）。

### TC-S16-003 纯文本 400（媒体/封面路由不走 JSON 错误体）
- 功能点：F-S16-01 参数闸        需求：—
- 类型：异常   优先级：P1   端：D
- 前置：同上。
- 步骤：
  1. `curl -s -i $BASE/api/media/abc`
  2. `curl -s -i $BASE/api/collections/abc/cover`
- 预期：
  - 步骤 1 `400`，响应体为纯文本 `非法材料 id`（非 JSON）
  - 步骤 2 `400`，响应体为纯文本 `非法材料集 id`（同款闸、不同文案；断言时不应对这两条路由 `jq .error`）。

### TC-S16-004 POST /api/collections 空名三态
- 功能点：F-S16-02 材料集        需求：#19
- 类型：异常   优先级：P0   端：D
- 前置：`$BASE` 可达。
- 步骤：
  1. `curl -s -X POST $BASE/api/collections -H 'content-type: application/json' -d '{}'`
  2. `-d '{"name":"   "}'`；`-d '{"name":null}'`
- 预期：
  - 三者均 `400`，body `{"error":"材料集名不能为空"}`（缺失、纯空白、显式 null 同文案；null 分支见 collection-input.ts:45）。

### TC-S16-005 POST 卷名长度边界（40/41 字）
- 功能点：F-S16-02 材料集        需求：#19
- 类型：异常   优先级：P1   端：D
- 前置：可建夹具卷（属 FX-C 系列，用后删）。
- 步骤：
  1. `-d '{"name":"<41 个汉字>"}'`
  2. `-d '{"name":"<恰好 40 字>"}'`
  3. 记下步骤 2 返回的 id，`curl -X DELETE $BASE/api/collections/<id>`（夹具清理）
- 预期：
  - 步骤 1 `400 {"error":"材料集名超长（上限 40 字）"}`
  - 步骤 2 `201`，body 形如 `{"id":<number>}`。

### TC-S16-006 POST 文本字段类型非法
- 功能点：F-S16-02 材料集        需求：#19
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `-d '{"name":123}'`
  2. `-d '{"name":"x","description":["a"]}'`
- 预期：
  - 均 `400 {"error":"文本字段类型非法"}`（name 传数字、description 传数组同文案，collection-input.ts:42/51）。

### TC-S16-007 cover 配置非法（POST 与 PATCH 同口径）
- 功能点：F-S16-02 材料集        需求：#19
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -X POST $BASE/api/collections -d '{"name":"x","cover":"linen"}'`
  2. `-d '{"name":"x","cover":[]}'`；`-d '{"name":"x","cover":{"texture":"linen2"}}'`
  3. `curl -X PATCH $BASE/api/collections/$FX_C1 -d '{"cover":{"texture":"linen2"}}'`
- 预期：
  - 步骤 1/2 均 `400 {"error":"cover 封面配置非法"}`（非对象与「字段拼错清洗后全空」同文案）
  - 步骤 3 同 `400`，且 FX-C1 既有封面未被抹掉（后续 GET 详情 cover 字段不变——防「报错却已清空」）。

### TC-S16-008 GET 不存在的卷
- 功能点：F-S16-02 材料集        需求：#19
- 类型：异常   优先级：P0   端：D
- 步骤：`curl -s $BASE/api/collections/999999`
- 预期：`404 {"error":"材料集不存在"}`。

### TC-S16-009 PATCH 文本清洗与 POST 同口径
- 功能点：F-S16-02 材料集        需求：#19
- 类型：异常   优先级：P1   端：D
- 前置：FX-C1 存在；此用例只发非法请求，不改数据。
- 步骤：
  1. `curl -X PATCH $BASE/api/collections/$FX_C1 -d '{"name":"   "}'`
  2. `-d '{"name":"<41 字>"}'`；`-d '{"name":123}'`
- 预期：
  - 依次 `400`：`材料集名不能为空` / `材料集名超长（上限 40 字）` / `文本字段类型非法`——PATCH 侧与 POST 侧逐字一致（清洗单源 collection-input.ts）。

### TC-S16-010 PATCH sortOrder 类型闸
- 功能点：F-S16-02 材料集        需求：#19
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -X PATCH $BASE/api/collections/$FX_C1 -d '{"sortOrder":"5"}'`
  2. `-d '{"sortOrder":true}'`；`-d '{"sortOrder":[3]}'`
- 预期：均 `400 {"error":"sortOrder 必须是整数"}`（先验 JSON 类型再验整数，布尔/数组/数字字符串都拦）。

### TC-S16-011 PATCH 不存在的卷静默成功
- 功能点：F-S16-02 材料集        需求：#19
- 类型：异常   优先级：P1   端：D
- 步骤：`curl -s -X PATCH $BASE/api/collections/999999 -d '{"description":"x"}'`
- 预期：
  - `200 {"ok":true}`（0 行更新不报 404）
  - ⚠ 预埋疑点：与同路由 GET/DELETE 的 404 口径不一致，客户端拼错 id 的编辑会被误报成功。

### TC-S16-012 DELETE 夹具卷（含 404 分支）
- 功能点：F-S16-02 材料集        需求：#19
- 类型：功能   优先级：P0   端：D
- 前置：FX-C2（空卷）待删；**不得对真实卷执行**。
- 步骤：
  1. `curl -s -X DELETE $BASE/api/collections/$FX_C2`
  2. `curl -s $BASE/api/collections/$FX_C2`
  3. `curl -s -X DELETE $BASE/api/collections/999999`
- 预期：
  - 步骤 1 `200 {"ok":true}`
  - 步骤 2 `404 {"error":"材料集不存在"}`
  - 步骤 3 `404 {"error":"材料集不存在"}`（0 行删除不动磁盘）。

### TC-S16-013 集内列表分页回落与 totalPages（2xx 形状）
- 功能点：F-S16-02 材料集        需求：#19
- 类型：功能   优先级：P0   端：D
- 前置：FX-C4 内有若干材料（或 FX-BIG 已注入，total ≥ 1）。
- 步骤：
  1. `curl -s "$BASE/api/collections/$FX_C4/materials?page=abc&pageSize=999999"`
  2. `curl -s "$BASE/api/collections/$FX_C4/materials?page=2&pageSize=1"`
- 预期：
  - 步骤 1 `200`：`page=1`（非法回落）、`pageSize=100`（MATERIAL_PAGE_MAX 钳制）、`total` 为数字、`totalPages = max(1, ceil(total/pageSize))` ≥ 1；`materials[]` 元素含 `id/title/sourceType/mediaMime/mediaDurationMs/subtitleStatus/sentenceCount/uniqueWordCount/createdAt/progress`
  - 步骤 2 `pageSize=1` 生效，`materials` 至多 1 条，`totalPages` 与手算一致。

### TC-S16-014 封面读取 404 分支（无插画卷）
- 功能点：F-S16-02 材料集        需求：#19
- 类型：异常   优先级：P1   端：D
- 前置：FX-C1 未配置插画封面（纯纹理）。
- 步骤：`curl -s -i $BASE/api/collections/$FX_C1/cover`
- 预期：`404`，纯文本 body `该材料集无封面插画`（前端据此回退纹理底渲染）。（配置了插画但文件被移走的 `封面插画缺失` 分支需移文件构造，P3 数据准备可选做。）

### TC-S16-015 封面插画上传：缺 file / 类型不支持 / 畸形 multipart
- 功能点：F-S16-02 材料集        需求：#19
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -s -X POST $BASE/api/collections/cover-image -F 'x=1'`
  2. `printf 'GIF89a' > /tmp/t.gif; curl -s -X POST $BASE/api/collections/cover-image -F 'file=@/tmp/t.gif;type=image/gif'`
  3. `curl -s -X POST $BASE/api/collections/cover-image -H 'content-type: multipart/form-data' --data-raw 'garbage'`
- 预期：
  - 步骤 1 `400 {"error":"缺少 file 字段"}`
  - 步骤 2 `400 {"error":"封面插画仅支持 PNG / JPG / WebP"}`
  - 步骤 3 `400 {"error":"请求体非法（multipart 解析失败）"}`（待实测确认：Next 运行时对畸形 multipart 的实际抛错路径）。

### TC-S16-016 封面插画魔数伪装
- 功能点：F-S16-02 材料集        需求：#19
- 类型：安全   优先级：P1   端：D
- 步骤：`printf 'not a png' > /tmp/fake.png; curl -s -X POST $BASE/api/collections/cover-image -F 'file=@/tmp/fake.png;type=image/png'`
- 预期：`400 {"error":"文件内容与声明的格式不符"}`（嗅探魔数 ≠ 声明 MIME，不落盘）。

### TC-S16-017 封面插画超限 413
- 功能点：F-S16-02 材料集        需求：#19
- 类型：异常   优先级：P2   端：D
- 前置：生成 >5MB 的合法 PNG（如 `convert -size 6000x6000 xc:white /tmp/big.png` 或拼接填充）。
- 步骤：`curl -s -X POST $BASE/api/collections/cover-image -F 'file=@/tmp/big.png;type=image/png'`
- 预期：`413 {"error":"封面插画超过 5MB"}`（Content-Length 前置闸在解析前拒绝）。

### TC-S16-018 材料详情 404（不存在 / 软删）
- 功能点：F-S16-03 材料与句段        需求：#1 #9
- 类型：异常   优先级：P0   端：D
- 步骤：`curl -s $BASE/api/materials/999999`
- 预期：`404 {"error":"材料不存在"}`（`deletedAt` 非空的软删材料同样走此文案，materials/[id]/route.ts:24；软删实测放 FX-M2 相关 S06 用例，此处只测不存在 id）。

### TC-S16-019 PATCH 材料：collectionId 非法与目标卷不存在
- 功能点：F-S16-03 材料与句段        需求：#1 #9
- 类型：异常   优先级：P1   端：D
- 前置：FX-M2 存在；本用例的 PATCH 目标都是非法值，实际不会移卷。
- 步骤：
  1. `curl -X PATCH $BASE/api/materials/$FX_M2 -d '{"collectionId":"3"}'`；`-d '{"collectionId":0}'`；`-d '{"collectionId":-1}'`
  2. `-d '{"collectionId":999999}'`
- 预期：
  - 步骤 1 均 `400 {"error":"collectionId 非法"}`
  - 步骤 2 `404 {"error":"目标材料集不存在"}`。

### TC-S16-020 PATCH 材料 409：任务占用 / 路径脏数据
- 功能点：F-S16-03 材料与句段        需求：#1 #9
- 类型：异常   优先级：P2   端：D
- 前置：对 FX-M2 发起一个长任务且在跑（如 `POST /api/materials/$FX_M2/retranslate`，随后立刻执行步骤 1）；「路径不符」分支需直改库（P3 数据准备可选）。
- 步骤：`curl -s -X PATCH $BASE/api/materials/$FX_M2 -d '{"collectionId":"<FX-C1 的 id>"}'`
- 预期：
  - `409 {"error":"该材料有进行中的任务（字幕/翻译等），完成后再移动"}`（待实测确认：需任务恰处于 queued/running 窗口内）
  - 直改库分支预期 `409 {"error":"材料库内路径与所属卷不符（历史数据异常），请先修复路径再移动"}`（可选）。

### TC-S16-021 字幕导出 format/mode 白名单
- 功能点：F-S16-03 材料与句段        需求：#9
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -s "$BASE/api/materials/$FX_M2/subtitles?format=ass"`
  2. `curl -s "$BASE/api/materials/$FX_M2/subtitles?mode=zh-CN"`
- 预期：均 `400 {"error":"非法的 format/mode"}`（format 只收 srt/vtt，mode 只收 en/zh/bilingual）。

### TC-S16-022 字幕导出：无句段材料（含不存在 id）同走 404「暂无字幕」
- 功能点：F-S16-03 材料与句段        需求：#9
- 类型：异常   优先级：P1   端：D
- 步骤：`curl -s "$BASE/api/materials/999999/subtitles?format=srt"`
- 预期：
  - `404 {"error":"该材料暂无字幕"}`
  - ⚠ 预埋疑点：材料不存在与「有材料无句段」共用同一文案，路由无 `材料不存在` 分支（subtitles/route.ts:43），排查缺材料问题时易误导。

### TC-S16-023 字幕导入负向三连
- 功能点：F-S16-03 材料与句段        需求：#9
- 类型：异常   优先级：P1   端：D
- 前置：**破坏性用例只打 FX-M2**（合法导入会整体替换句段；本用例三步都是非法请求，不会落库）。
- 步骤：
  1. `curl -X POST $BASE/api/materials/$FX_M2/subtitles -d '{"content":"   "}'`
  2. `-d '{"content":"plain text without cues"}'`
  3. `curl -X POST $BASE/api/materials/999999/subtitles -d '{"content":"1\n00:00:01,000 --> 00:00:02,000\nhello"}'`
- 预期：
  - 步骤 1 `400 {"error":"字幕内容为空"}`
  - 步骤 2 `422`，body 形如 `{"error":"解析出 0 条句段（…）"}`（括号内附首个解析错误）
  - 步骤 3 `404 {"error":"材料不存在"}`。

### TC-S16-024 cues 集合接口无 404 + POST 双闸
- 功能点：F-S16-03 材料与句段        需求：#1 #9
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -s $BASE/api/materials/999999/cues`
  2. `curl -s -X POST $BASE/api/materials/$FX_M2/cues -d '[1,2]'`（body 非法）
  3. `curl -s -X POST $BASE/api/materials/abc/cues -d '{}'`（id 非法）
- 预期：
  - 步骤 1 `200`，body `{"cues":[]}`
  - ⚠ 预埋疑点：不存在的材料回 200 空数组而非 404，与详情接口口径不同（cues/route.ts:20-43）
  - 步骤 2 `400 {"error":"请求体非法"}`（body 闸先于 id 闸）；步骤 3 `400 {"error":"参数非法"}`。

### TC-S16-025 进度上报：闸 + 服务端复核 listenedThrough
- 功能点：F-S16-03 材料与句段        需求：#1 #9
- 类型：安全   优先级：P1   端：D
- 前置：FX-M1 存在（未完卷，`listenedThrough=false`）。
- 步骤：
  1. `curl -X PUT $BASE/api/materials/abc/progress -d '{}'`
  2. `curl -X PUT $BASE/api/materials/$FX_M1/progress -d '{"listenedThrough":true}'`（不带位图单方面声明）
- 预期：
  - 步骤 1 `400 {"error":"参数非法"}`
  - 步骤 2 `200`，body `{"ok":true,"listenedThrough":false}`——服务端复核不采信客户端声明（progress/route.ts:74-83；若 FX-M1 此前已有全位置位位图则应为 true，以夹具登记为准）。

### TC-S16-026 闯关成绩上报负向三连
- 功能点：F-S16-05 学习资产        需求：#17
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -X POST $BASE/api/materials/$FX_M1/challenge -d '{"mode":"foo","score":80}'`
  2. `-d '{"mode":"grid","score":"abc"}'`
  3. `curl -X POST $BASE/api/materials/999999/challenge -d '{"mode":"grid","score":80}'`
- 预期：
  - 步骤 1 `400`，body `{"error":"玩法必须为 grid/dictation/shadow_score/shadowing/recite/scenario"}`
  - 步骤 2 `400 {"error":"score 必须为数字"}`
  - 步骤 3 `404 {"error":"材料不存在"}`。

### TC-S16-027 生成测验：字幕未就绪
- 功能点：F-S16-05 学习资产        需求：#12
- 类型：异常   优先级：P1   端：D
- 前置：`$FX_BIG_M` 为 FX-BIG 中 subtitle_status=processing 的待处理材料。
- 步骤：`curl -s -X POST $BASE/api/materials/$FX_BIG_M/quiz`
- 预期：`400 {"error":"字幕未就绪，无法出题"}`（不建 ai_quiz 任务）。

### TC-S16-028 交卷：测验产物归属校验
- 功能点：F-S16-05 学习资产        需求：#12
- 类型：异常   优先级：P1   端：D
- 步骤：`curl -s -X POST $BASE/api/materials/$FX_M1/quiz/attempt -d '{"artifactId":999999,"answers":[]}'`
- 预期：`404 {"error":"测验不存在"}`（测验产物必须属于本材料，防跨材料错题污染）。

### TC-S16-029 自评回写负向
- 功能点：F-S16-05 学习资产        需求：#12
- 类型：异常   优先级：P2   端：D
- 前置：如需验证 403 分支，先在 S06 测验用例完成一次真实交卷并记下 choice 题的 `attemptId`。
- 步骤：
  1. `curl -X POST $BASE/api/materials/$FX_M1/quiz/self-check -d '{"correct":true}'`
  2. `-d '{"attemptId":<真实 attemptId>,"correct":"false"}'`
  3. `-d '{"attemptId":999999,"correct":true}'`
  4. `-d '{"attemptId":<choice 题 attemptId>,"correct":true}'`
- 预期：
  - 步骤 1 `400 {"error":"缺少 attemptId"}`；步骤 2 `400 {"error":"correct 必须为布尔值"}`；步骤 3 `404 {"error":"作答记录不存在"}`；步骤 4 `403 {"error":"仅问答题支持自评回写"}`。

### TC-S16-030 整卷 restt / retranslate 的 id 闸与坏 body 容忍
- 功能点：F-S16-03 材料与句段        需求：#9
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -s -X POST $BASE/api/materials/abc/restt -d '{}'`
  2. `curl -s -X POST $BASE/api/materials/999999/retranslate -d '{}'`
  3. `curl -s -X POST $BASE/api/materials/$FX_M2/restt -d '[1,2]'`
- 预期：
  - 步骤 1 `400 {"error":"参数非法"}`（id 闸先行）
  - 步骤 2 `404 {"error":"材料不存在"}`（修订：首轮实测为 500——D-018，不查材料是否存在就建任务、撞外键；修复后建任务前先查「存在且未软删」，已软删的材料同样 404。`quiz`、`subtitles` 两个路由同口径）
  - 步骤 3 `400 {"error":"请求体非法"}`（修订：首轮实测 202——当时任务型路由 `request.json().catch(()=>({}))` 对坏 body 静默容忍、`[1,2]` 数组穿透；修复后任务型路由统一走 readJsonBody，数组/原始值/null 一律 400）

### TC-S16-031 句段 PATCH 数值字段闸
- 功能点：F-S16-03 材料与句段        需求：#9
- 类型：异常   优先级：P1   端：D
- 前置：`$FX_CUE` 为 FX-M2 中任一句段。
- 步骤：
  1. `curl -X PATCH $BASE/api/cues/$FX_CUE -d '{"startMs":"abc"}'`
  2. `-d '{"endMs":"x"}'`
- 预期：步骤 1 `400 {"error":"startMs 非法"}`；步骤 2 `400 {"error":"endMs 非法"}`。

### TC-S16-032 句段 PATCH 不存在 id 静默成功
- 功能点：F-S16-03 材料与句段        需求：#9
- 类型：异常   优先级：P1   端：D
- 步骤：`curl -s -X PATCH $BASE/api/cues/999999 -d '{"textEn":"x"}'`
- 预期：
  - `200`，body `{"ok":true,"edited":["原文"]}`
  - ⚠ 预埋疑点：0 行更新仍按成功口径回包并报告 edited 字段，与 DELETE 的 404 口径不一致。

### TC-S16-033 删除不存在句段
- 功能点：F-S16-03 材料与句段        需求：#9
- 类型：异常   优先级：P1   端：D
- 步骤：`curl -s -X DELETE $BASE/api/cues/999999`
- 预期：`404 {"error":"句段不存在"}`。

### TC-S16-034 删除夹具句段与 index 重排
- 功能点：F-S16-03 材料与句段        需求：#9
- 类型：功能   优先级：P0   端：D
- 前置：**破坏性用例只打 FX-M2**；先 `GET $BASE/api/materials/$FX_M2/cues` 记录前两条 id 与 index。
- 步骤：
  1. `curl -s -X DELETE $BASE/api/cues/<FX-M2 首句 id>`
  2. 再取一次 cues 列表
- 预期：
  - 步骤 1 `200 {"ok":true}`
  - 步骤 2 剩余句段 `index` 从 0 起连续无空洞，总数减一（事务性前移）。

### TC-S16-035 仿写点评：空内容 / 句段 404 / 无档案分支
- 功能点：F-S16-06 AI        需求：#17
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -X POST $BASE/api/cues/$FX_CUE/imitate -d '{"userText":"   "}'`
  2. `curl -X POST $BASE/api/cues/999999/imitate -d '{"userText":"I am a tester."}'`
- 预期：
  - 步骤 1 `400 {"error":"仿写内容为空"}`；步骤 2 `404 {"error":"句段不存在"}`
  - 环境缺失分支（P2 补测）：临时取消默认 LLM 档案后同请求 → `400 {"error":"未配置 LLM 档案（设置页添加 GLM/DeepSeek/GPT 等端点）"}`，测完恢复默认。

### TC-S16-036 单句重译：方向空文分支
- 功能点：F-S16-03 材料与句段        需求：#9
- 类型：异常   优先级：P2   端：D
- 前置：取 FX-M2 中一条**无译文**的句段 id `$CUE_NOZH`（可先 `PATCH {"textZh":null,"clearTranslation":true}` 制造）；再取一条原文为空的句段 `$CUE_EMPTY`（`PATCH {"textEn":""}` 制造）。
- 步骤：
  1. `curl -X POST $BASE/api/cues/$CUE_NOZH/retranslate -d '{"direction":"zh2en"}'`
  2. `curl -X POST $BASE/api/cues/$CUE_EMPTY/retranslate -d '{"direction":"en2zh"}'`
- 预期：
  - 步骤 1 `400 {"error":"该句暂无中文译文"}`；步骤 2 `400 {"error":"原文为空"}`
  - 「未配置翻译档案（请在设置页添加）」分支仅在环境无云翻译档案时可测（待实测确认当前环境配置）。

### TC-S16-037 录音上传 / 评分：空体与超限
- 功能点：F-S16-05 学习资产        需求：#11
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -X POST "$BASE/api/cues/$FX_CUE/recordings?durationMs=100" --data-binary ''`
  2. `curl -X POST $BASE/api/cues/999999/recordings --data-binary 'x'`
  3. 生成 6MB 随机文件：`curl -X POST $BASE/api/cues/$FX_CUE/shadow-score --data-binary @/tmp/6mb.bin`
  4. `curl -s $BASE/api/recordings/999999`
- 预期：
  - 步骤 1 `400 {"error":"录音为空"}`；步骤 2 `404 {"error":"句段不存在"}`
  - 步骤 3 `413 {"error":"录音过大"}`（shadow-score 上限 5MB；recordings 路由同文案、上限 30MB）
  - 步骤 4 `404 {"error":"录音不存在"}`。

### TC-S16-038 链接导入：url 非法
- 功能点：F-S16-04 导入与任务        需求：#1 #2 #3
- 类型：异常   优先级：P0   端：D
- 步骤：
  1. `curl -X POST $BASE/api/import/link -d '{"collectionId":<FX-C3 id>}'`（缺 url）
  2. `-d '{"url":"ftp://example.com/x","collectionId":<FX-C3 id>}'`
- 预期：均 `400 {"error":"请提供合法的 http(s) 链接"}`。

### TC-S16-039 链接/文本导入：collectionId 闸走 404
- 功能点：F-S16-04 导入与任务        需求：#1 #2 #3
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -X POST $BASE/api/import/link -d '{"url":"https://example.com/v","collectionId":999999}'`
  2. `-d '{"url":"https://example.com/v","collectionId":"abc"}'`
- 预期：
  - 均 `404 {"error":"材料集不存在"}`
  - ⚠ 预埋疑点：body 里 `collectionId:"abc"` 经裸 `Number()` → NaN → 查无此卷 → 404，而非参数闸 400（与 PATCH materials 的 `collectionId 非法` 口径不同）。

### TC-S16-040 文本导入：空文本 / 切不出句
- 功能点：F-S16-04 导入与任务        需求：#1 #2 #3
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -X POST $BASE/api/import/text -d '{"text":"   ","collectionId":<FX-C3 id>}'`
  2. `-d '{"text":"!!! ???","collectionId":<FX-C3 id>}'`
- 预期：步骤 1 `400 {"error":"文本不能为空"}`；步骤 2 `400 {"error":"未切出有效句子"}`。

### TC-S16-041 上传导入：缺字段 / 超 2GB
- 功能点：F-S16-04 导入与任务        需求：#1 #2 #3
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -X POST $BASE/api/import/upload -F 'file=@/tmp/a.mp3;type=audio/mpeg'`（缺 collectionId）
  2. `truncate -s 3G /tmp/big.bin; curl -X POST $BASE/api/import/upload -F 'file=@/tmp/big.bin' -F 'collectionId=<FX-C3 id>'`
- 预期：
  - 步骤 1 `400 {"error":"缺少 file 或 collectionId"}`
  - 步骤 2 `413 {"error":"文件超过 2GB，请改用链接导入"}`（Content-Length 前置闸）。

### TC-S16-042 任务列表 ?materialId 非法
- 功能点：F-S16-04 导入与任务        需求：#1 #2 #3
- 类型：异常   优先级：P1   端：D
- 步骤：`curl -s "$BASE/api/jobs?materialId=abc"`
- 预期：`400 {"error":"参数非法"}`（查询参数与路径参数同闸；不给 materialId 则正常 200）。

### TC-S16-043 任务详情：不存在 id
- 功能点：F-S16-04 导入与任务        需求：#1 #2 #3
- 类型：异常   优先级：P0   端：D
- 步骤：
  1. `curl -s $BASE/api/jobs/not-a-uuid`
  2. `curl -s $BASE/api/jobs/00000000-0000-0000-0000-000000000000`
- 预期：均 `404 {"error":"任务不存在"}`（任务 id 为 UUID 字符串，任意非法串都 404，无数值 400 闸）。

### TC-S16-044 任务详情终态字段形状（2xx）
- 功能点：F-S16-04 导入与任务        需求：#1 #2 #3
- 类型：功能   优先级：P0   端：D
- 前置：取一个已完结的夹具任务 id `$FX_JOB`（如 FX-M3 文本导入产生的 import 任务，等待终态）。
- 步骤：`curl -s $BASE/api/jobs/$FX_JOB | jq .job`
- 预期：`job` 对象含 `id/type/status/progress/message/error/materialId/cueId/createdAt/startedAt/finishedAt`；终态时 `status` ∈ `succeeded|failed|cancelled` 且 `finishedAt` 非 null（progress 0-100 数字）。

### TC-S16-045 档案列表只回 hasKey（API Key 只进不出）
- 功能点：F-S16-08 安全        需求：—
- 类型：安全   优先级：P0   端：D
- 步骤：`curl -s $BASE/api/providers | jq .`
- 预期：
  - `providers[]` 每个元素都含布尔字段 `hasKey`，**不含** `apiKey` 字段；响应全文（含 paramsJson）不出现任何 Key 明文
  - ⚠ 预埋疑点：掩码只发生在 GET 列表（maskProfile）；若响应仍见 apiKey 键即为缺陷。

### TC-S16-046 建档案：能力白名单
- 功能点：F-S16-07 设置        需求：—
- 类型：异常   优先级：P1   端：D
- 步骤：`curl -X POST $BASE/api/providers -d '{"capability":"tts2","name":"x","kind":"cloud","endpointUrl":"https://example.invalid/v1"}'`
- 预期：`400`，body `{"error":"能力必须为 stt/tts/align/translate/llm/speech_eval"}`。

### TC-S16-047 建档案：空名
- 功能点：F-S16-07 设置        需求：—
- 类型：异常   优先级：P1   端：D
- 步骤：`curl -X POST $BASE/api/providers -d '{"capability":"llm","name":"   ","kind":"cloud","endpointUrl":"https://example.invalid/v1"}'`
- 预期：`400 {"error":"档案名不能为空"}`。

### TC-S16-048 建档案：validateProfile 四分支
- 功能点：F-S16-07 设置        需求：—
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `-d '{"capability":"tts","name":"x","kind":"hybrid"}'`
  2. `-d '{"capability":"tts","name":"x","kind":"cloud"}'`（云端缺端点）
  3. `-d '{"capability":"llm","name":"x","kind":"local"}'`
  4. `-d '{"capability":"speech_eval","name":"x","kind":"cloud","endpointUrl":"https://example.invalid"}'`（缺 appId/secretId）
- 预期：依次 `400`：`类型必须为 local/cloud` / `云端档案必须填写端点 URL` / `该能力仅支持云端档案（本地模型走 OpenAI 兼容端点地址）` / `口语评测档案必须填写服务地址、appId 与 secretId`。

### TC-S16-049 改档案：合并校验与 404
- 功能点：F-S16-07 设置        需求：—
- 类型：异常   优先级：P1   端：D
- 前置：**只打 FX-P**（假端点档案）；步骤 1 的 PATCH 会被 400 拒绝，不改数据。
- 步骤：
  1. `curl -X PATCH $BASE/api/providers/$FX_P -d '{"endpointUrl":"   "}'`
  2. `curl -X PATCH $BASE/api/providers/999999 -d '{"name":"x"}'`
- 预期：
  - 步骤 1 `400 {"error":"云端档案必须填写端点 URL"}`（局部更新按合并后完整形态校验）
  - 步骤 2 `404 {"error":"档案不存在"}`。

### TC-S16-050 设默认：未知 action
- 功能点：F-S16-07 设置        需求：—
- 类型：异常   优先级：P1   端：D
- 步骤：`curl -s -X POST "$BASE/api/providers/$FX_P?action=foo"`
- 预期：`400 {"error":"未知操作（支持 action=default）"}`。

### TC-S16-051 删除夹具档案
- 功能点：F-S16-07 设置        需求：—
- 类型：功能   优先级：P1   端：D
- 前置：**只删 FX-P**；P3 阶段可重建。
- 步骤：
  1. `curl -s -X DELETE $BASE/api/providers/$FX_P`
  2. `curl -s $BASE/api/providers | jq '.providers[].id'`
  3. `curl -s -X DELETE $BASE/api/providers/999999`
- 预期：步骤 1 `200 {"ok":true}`；步骤 2 列表不含 FX-P id；步骤 3 `404 {"error":"档案不存在"}`。

### TC-S16-052 取模型 / 在线测试入口校验
- 功能点：F-S16-07 设置        需求：—
- 类型：异常   优先级：P2   端：D
- 步骤：
  1. `curl -X POST $BASE/api/providers/models -d '{}'`
  2. `curl -X POST $BASE/api/providers/test -d '{"capability":"stt"}'`
- 预期：步骤 1 `400 {"error":"端点 URL 不能为空"}`；步骤 2 `400 {"error":"该能力暂不支持在线测试"}`。

### TC-S16-053 收录生词：空词 / 非英文
- 功能点：F-S16-05 学习资产        需求：#14
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -X POST $BASE/api/words -d '{"word":"   "}'`
  2. `-d '{"word":"123"}'`
- 预期：步骤 1 `400 {"error":"单词不能为空"}`；步骤 2 `400 {"error":"非有效英文单词"}`。

### TC-S16-054 重复收录幂等（2xx）
- 功能点：F-S16-05 学习资产        需求：#14
- 类型：功能   优先级：P2   端：D
- 前置：FX-W 中已有词 `apple`（无则先收录一次）。
- 步骤：`curl -s -X POST $BASE/api/words -d '{"word":"apple","bookId":<FX-W 词本 id>}'`
- 预期：`200`，body `{"id":<已有词 id>,"duplicate":true}`（幂等复用，不重复插行、不回 201）。

### TC-S16-055 改词：状态白名单与 id 闸
- 功能点：F-S16-05 学习资产        需求：#14
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -X PATCH $BASE/api/words/$FX_WORD -d '{"status":"expert"}'`
  2. `curl -X PATCH $BASE/api/words/abc -d '{"noteMd":"x"}'`
- 预期：步骤 1 `400 {"error":"非法的单词状态"}`（白名单 new/learning/review/mastered）；步骤 2 `400 {"error":"参数非法"}`。

### TC-S16-056 词聚合与 AI 产物路由 404
- 功能点：F-S16-05 学习资产 / F-S16-06 AI        需求：#14 #8
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -s $BASE/api/words/999999/manual`
  2. `curl -s -X POST $BASE/api/words/999999/deep -d '{}'`
  3. `curl -s -X POST $BASE/api/words/999999/discriminate -d '{}'`
- 预期：三者均 `404 {"error":"单词不存在"}`（manual GET / deep POST / discriminate POST 同文案；ai-note 无存在性检查、不在此列——见清单 G8 备注）。

### TC-S16-057 仿写点拨：类型 / 空 / 超长 / 404
- 功能点：F-S16-06 AI        需求：#15
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -X POST $BASE/api/words/$FX_WORD/write-check -d '{"text":123}'`
  2. `-d '{"text":"   "}'`
  3. `-d '{"text":"<601 字>"}'`
  4. `curl -X POST $BASE/api/words/999999/write-check -d '{"text":"a pen"}'`
- 预期：依次 `400`：`text 必须是字符串` / `仿写内容为空` / `仿写内容超长（上限 600 字）`；步骤 4 `404 {"error":"单词不存在"}`。

### TC-S16-058 建词本：空名与重名
- 功能点：F-S16-05 学习资产        需求：#14
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -X POST $BASE/api/word-books -d '{"name":"   "}'`
  2. `-d '{"name":"【测试】QA 词本"}'`（与 FX-W 同名）
- 预期：步骤 1 `400 {"error":"生词本名不能为空"}`；步骤 2 `409 {"error":"已存在同名生词本"}`。

### TC-S16-059 复习作答：缺字段与不存在词
- 功能点：F-S16-05 学习资产        需求：#18
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -X POST $BASE/api/review/answer -d '{"wordId":<FX_WORD id>,"rating":"perfect"}'`
  2. `-d '{"wordId":999999,"rating":"good"}'`
- 预期：步骤 1 `400 {"error":"需要 wordId 与合法 rating"}`；步骤 2 `404 {"error":"单词不存在"}`。

### TC-S16-060 手动收藏：cueId 非法 / 不存在（400 而非 404）
- 功能点：F-S16-05 学习资产        需求：#13
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -X POST $BASE/api/favorites -d '{"cueId":"x"}'`
  2. `-d '{"cueId":999999}'`
- 预期：
  - 步骤 1 `400 {"error":"缺少或非法 cueId"}`；步骤 2 `400 {"error":"句段不存在"}`
  - ⚠ 预埋疑点：句段不存在回 400 而非 404，与 cues DELETE 等路由口径不同（favorites/route.ts:78）。

### TC-S16-061 收藏分类：空名与重名
- 功能点：F-S16-05 学习资产        需求：#13
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -X POST $BASE/api/favorite-categories -d '{"name":"   "}'`
  2. `-d '{"name":"【测试】QA 分类"}'`（与 FX-F 同名）
- 预期：步骤 1 `400 {"error":"分类名不能为空"}`；步骤 2 `409 {"error":"已存在同名分类"}`。

### TC-S16-062 删分类：id 闸与 404
- 功能点：F-S16-05 学习资产        需求：#13
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -s -X DELETE "$BASE/api/favorite-categories?id=abc"`
  2. `curl -s -X DELETE "$BASE/api/favorite-categories?id=999999"`
- 预期：步骤 1 `400 {"error":"缺少或非法 id"}`；步骤 2 `404 {"error":"分类不存在"}`。

### TC-S16-063 重新解析：未知 action 与 404
- 功能点：F-S16-05 学习资产        需求：#13
- 类型：异常   优先级：P2   端：D
- 步骤：
  1. `curl -s -X POST "$BASE/api/favorites/$FX_FAV?action=foo"`
  2. `curl -s -X POST "$BASE/api/favorites/999999?action=reanalyze"`
- 预期：步骤 1 `400 {"error":"未知操作（支持 action=reanalyze）"}`；步骤 2 `404 {"error":"收藏不存在"}`。

### TC-S16-064 孤儿收藏重新解析
- 功能点：F-S16-05 学习资产        需求：#13
- 类型：异常   优先级：P2   端：D
- 前置：制造 cueId 已置空的孤儿收藏（对 FX-M2 整卷重 STT / 重新导入字幕后，其旧句段的收藏即成孤儿——借 S06 工坊破坏性用例的 aftermath，或 P3 直改库）。
- 步骤：`curl -s -X POST "$BASE/api/favorites/$ORPHAN_FAV?action=reanalyze"`
- 预期：`400`，body `{"error":"原句已随重转写/重导入失效，无法重新生成解析（收藏文本以快照保留）"}`（待实测确认孤儿构造路径）。

### TC-S16-065 检索词超长
- 功能点：F-S16-07 设置        需求：—
- 类型：异常   优先级：P1   端：D
- 步骤：`curl -s "$BASE/api/search?q=<101 字>"`（URL 编码后发送）
- 预期：`400 {"error":"检索词过长（上限 100 字）"}`。

### TC-S16-066 检索两分区形状与空词（2xx）
- 功能点：F-S16-07 设置        需求：—
- 类型：功能   优先级：P0   端：D
- 步骤：
  1. `curl -s "$BASE/api/search?q=self" | jq 'keys'`
  2. `curl -s "$BASE/api/search?q="`（空词）
- 预期：
  - 步骤 1 顶层恰为 `["collections","materials"]` 两分区：`collections[]` 元素含 `id/name/materialCount`（≤6 条），`materials[]` 元素含 `id/title/sourceType/subtitleStatus/collectionId/collectionName`（≤8 条）
  - 步骤 2 `200 {"collections":[],"materials":[]}`（空词空命中，不报错）。

### TC-S16-067 侍读：空内容与会话 404
- 功能点：F-S16-06 AI        需求：#15
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -X POST $BASE/api/ai/tutor -d '{"content":"   "}'`
  2. `curl -s $BASE/api/ai/threads/999999`
- 预期：步骤 1 `400`，body `{"error":"内容为空"}`；步骤 2 `404 {"error":"会话不存在"}`。

### TC-S16-068 首页聚合 / 语流队列 / 引擎状态形状（2xx）
- 功能点：F-S16-07 设置        需求：—
- 类型：功能   优先级：P0   端：D
- 步骤：
  1. `curl -s $BASE/api/home | jq '.stats'`
  2. `curl -s $BASE/api/stream/queue | jq '.queue[0]'`
  3. `curl -s $BASE/api/engine`
- 预期：
  - 步骤 1 `stats` 五字段齐全且类型正确：`collectionCount/materialCount/studiedSentenceCount/wordCount` 为非负整数、`totalDurationMs` 为非负数；`resume` 为 null 或含 `maxCueIndex/cueCount/progressPct/lastCueText`；`recent` ≤ 5 条；`collections[]` 元素含 `progressPct`
  - 步骤 2 `queue[]` 元素含 `id/title/collectionId/collectionName/mediaDurationMs/sentenceCount/progress`（progress 为 null 或 `{lastPositionMs, listenedThrough}`）
  - 步骤 3 `{"healthy":<boolean>,"capabilities":<object|null>}`（引擎在线时 healthy=true）。

### TC-S16-069 TTS 代理缺 text 与媒体 404
- 功能点：F-S16-07 设置 / F-S17-04        需求：#8
- 类型：异常   优先级：P1   端：D
- 步骤：
  1. `curl -s "$BASE/api/media/tts"`
  2. `curl -s -i $BASE/api/media/999999`
- 预期：
  - 步骤 1 `400 {"error":"缺少 text"}`
  - 步骤 2 `404`，纯文本 body `材料不存在或无媒体文件`（Range 行为见 S17）。

### TC-S16-070 产物服务：404 与沙箱响应头
- 功能点：F-S16-08 安全        需求：—
- 类型：安全   优先级：P2   端：D
- 前置：`$FX_ART` 为一个已生成的关卡 HTML 产物 id（借 S07 用例产物；无则只执行步骤 1）。
- 步骤：
  1. `curl -s -i $BASE/artifacts/999999`
  2. `curl -s -I $BASE/artifacts/$FX_ART`
- 预期：
  - 步骤 1 `404`，纯文本 body `产物不存在`（`/artifacts/abc` 同样 404——id 走 `Number()` 无数值闸）
  - 步骤 2 `200`，响应头含 `Content-Security-Policy`（值含 `sandbox allow-scripts`、`default-src 'none'`）与 `X-Content-Type-Options: nosniff`（`产物路径非法`/`产物文件缺失` 分支需直改库/移文件，见清单 G9，不单列用例）。

## 三、覆盖对照

- F-S16-01：TC-001/002/003；F-S16-02：TC-004~017；F-S16-03：TC-018~034（026~029 兼挂 F-S16-05）；F-S16-04：TC-030、038~044；F-S16-05：TC-026~029、037、053~064；F-S16-06：TC-035、056、057、067；F-S16-07：TC-013、045~052、065、066、068、069；F-S16-08：TC-045、070。全部 8 个功能点均有挂靠。
- §7 预埋疑点对应：parseIdParam 矩阵 → TC-001（⚠）；providers 不回 apiKey 明文 → TC-045（⚠）。另发现并标注：TC-011（PATCH 卷静默 200）、TC-022（subtitles 无材料分支）、TC-024（cues 200 空数组）、TC-030（任务路由坏 body 容忍）、TC-032（cue PATCH 静默 200）、TC-039（导入 collectionId 走 404）、TC-060（favorites 400 口径）。



