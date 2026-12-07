# ADR 0008 · 规则单一来源、数据契约与跨平台执行（v0.14）

日期：2026-12-01
状态：已采纳

## 背景

v0.13 修了「出错时会怎样」（进程边界、自检、截断、单飞）。审计里剩下三条更慢性的问题，它们不炸，但让插件越来越难改、越来越难搬：

1. **同一件事两份实现**：判分在 `server/quality.js`、保存告警在 `server/mcp-server.js`。v0.12 的 why 合规正则就在两处不一致（`/^选\s/` vs `/^选/`），v0.13 的「未知参数」也是靠一次性补丁。测试断言的是中文文案，改一句话就把测试带挂。
2. **记录没有契约版本**：137 份记录字段各不相同（有的没 `schema`、有的没 `quality`、有的 `pivot` 是空串），升级时只能猜「这条是老格式吗」。
3. **只能装在 Windows**：安装器是 PowerShell + `conhost.exe --headless`，后者是没人维护的 hack；路径、编码（BOM）、引号三处都能坏。
4. **半份日报卡死**：`pushed/<date>.json` 只要 `sent` 非空就当已推送。分片发到第 2 片失败后，剩下的分片**永远不会补发**——群里永远只有前半篇。

## 决策

**D1 · 规则表是唯一实现**
`server/rules.js` 用一张 `RULES` 表描述每条判定：`id`（机器名）、`dim`（计入哪一维，null=只警告）、`penalty`（扣分）、`check(rec)`（返回 null 或一句人话）。`evaluate()` 同时产出分数、维度、违规项；`lint()` 只转发非 `scoreOnly` 的违规。`server/quality.js` 退化成转发文件，旧 require 点不动。`mcp-server` 里 3.7K 字符的 `lintReport` 正文被一行转发替换。

**D2 · 判定要能被机器引用**
违规项带 `id`（如 `pivot.missing`）。测试断言 id，不再断言中文文案——文案可以改，行为契约不改。

**D3 · 记录盖契约版本，读到旧的就地升级**
`writeDelivery` 自动写 `schema`；`readDelivery` 读到 `schema !== SCHEMA` 就用 `migrateRec` 升级（只加字段，幂等），写回失败也不影响读（云端 checkout 是只读的）。

**D4 · 体检而不是猜**
`tools/doctor.js` 输出 17 项：运行时、数据目录/份数/天数、损坏文件、契约缺口、残留锁、errors.log、凭据三处、同步状态、云端 workflow 与槽位、发送账本。硬问题（✖）退出码 1。`--json` 给机器读。

**D5 · 调度器按平台生成，不再借 shell**
`tools/install-schedule.js`：Windows → `schtasks` XML + `wscript.exe` 隐藏宿主 + 一个 `.cmd`；macOS → launchd plist；Linux → crontab 一行（带标记，幂等替换）。生成函数是纯函数，测试直接断言三种产物。已在本机实装：`FupanDigest` 现在每天 21:00 由 `wscript.exe` 隐藏启动 `.cmd`（替代 conhost + pwsh；也不让 Task Scheduler 直接跑 .cmd，避免控制台窗口）。

**D6 · 分片续发**
marker 增加 `complete` 字段：失败时写 `complete:false` + 已发分片；下次运行 `partial` 为真 → 跳过已发的分片继续发，且**跳过群内去重**（群里那半篇是我们自己发的，去重会永久卡住）。返回体带 `sentChunks`/`partial`/`resumed`。

**D7 · 解析缓存代替索引文件**
面板每几秒轮询，137 份 JSON 全量重解析纯属浪费。按 `mtime+size` 缓存解析结果，跨进程写靠这两个值发现；写/删时主动失效。**没有引入 `index.json`**：索引会让「文件是真相」变成两处真相，而缓存的失效条件是可观测的。

## 边界

- 不加任何依赖：不用 lint/typecheck 工具链，`npm run check` 只做 `node --check` + 真加载。
- 不用 systemd timer：crontab 在所有 Linux 上都有、且不需要 `systemctl --user` 的 systemd 会话；代价是拿不到「错过后补跑」语义，由 `--catch-up-days 3` 兜。
- 规则表不管「观点对不对」，只判有没有/格式/可复核——这条边界从 v0.11 起没变。
- 存量 135 份不补 pivot/insight（宁缺勿造），体检只报「缺核心」，不催。

## 验证

- `npm test` **314 断言**全绿（新增缝 J 27 条：规则 id 唯一/满分样例/scoreOnly 不进告警、体检 17 项与硬问题退出码、三种平台生成物与幂等）。
- `npm run check`：29 个源文件。
- `node tools/doctor.js`：17 项，0 硬问题（此前 sync 硬问题由一次网络抖动造成，重推已恢复）。
- 云端：`--push` 把 `version.js` 一起 vendored 进 `.digest/server/`，`workflow_dispatch` 实测 run 46588724012 `completed success`——storage 新增的 require 没打断云端链。
