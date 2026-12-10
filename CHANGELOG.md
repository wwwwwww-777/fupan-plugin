# Changelog

所有版本变更记录，最新在前。早期版本的逐缝演化叙述保留自原 README。

## 未发布（可移植性 + 云端同步加固 + 交付对账）

- 修复数据同步在 `detached HEAD` 下永久失败：线上数据目录 `git status` 只显示
  `HEAD (no branch)`，旧的 `git push origin HEAD` 会被 git 判成「目标不是完整 refname」
  并永久报错，复盘只 commit 不 push（v0.17 线上实测：`committed: true, pushed: false`）。
  改为显式 `HEAD:refs/heads/main`，与 `pull --rebase origin main` 的分支口径一致；
  seam-h 增加 detached HEAD 回归断言（37 → 39）

- Windows 本机定时任务不再直接执行 `.cmd`：Task Scheduler 的 InteractiveToken 会给
  控制台程序分配可见窗口，`<Hidden>` 只隐藏任务条目、不隐藏窗口。`install-schedule` 现在生成
  `fupan-digest.vbs`，由 GUI 子系统 `wscript.exe` 用 `Run(..., 0, True)` 隐藏启动 `.cmd`，
  原样返回退出码；`--check` 会检测动作是否仍是 `.cmd`。重新运行安装命令生效

- 新增 `server/session-source.js` + `server/scan-cache.js`（ADR 0009）：会话目录解析收敛到
  单一出口；扫描缓存带版本、损坏可重建、无变化不写盘。真实数据热缓存 65ms / 冷扫描 14.7s，
  `list_pending` 首次 1.65s、第二次 109ms；新增 seam-s 26 断言
- 会话扫描改为**按事件自己的 `time` 分到北京日**（`lib/session-activity.js`），不再按
  `lastTime` 把整场会话算一天：实测主会话跨 12-05～12-07，挂起标签页补一条 runtime-context
  还会把日期推到新的一天。每个日桶带 Tier A/B 候选分级，供 v0.19 对账使用
- 修复扫描器 `fupanSaves` 恒为 0：DSH 把 MCP 调用记在 `tool/ptc-dispatch-start`，旧实现只数
  `tool/call`。同时用结果里的 `{"ok":true}` 判成功（真实结果是嵌套 `content` 数组，需递归剥开），
  新增 `saveOks` 字段；嵌套的 write/edit/ops_bash 也计入工具与文件写入，不再只看到 run_code 壳
- Tier A 只认 git commit：真实数据里文件写入几乎每个干活的会话都有（12-03 一天 13 个会话），
  拿它当硬信号会让提醒天天出现；commit 才是不可逆的交付锚点。12-06 主会话按日桶判为 A
- 新增 `server/coverage.js`：把活动桶与报告/跳过决策对账（covered → skipped → 过期 → pending）；
  子会话并回父桶取信号最大值；±1 天容差只留给「没有 occurred_at 且 created_at 在凌晨 3 点前」
  的午夜缝——否则 12-07 的报告会把 12-06 的 20 次 commit 吞掉
- 新增 `tools/reconcile-coverage.js`：只读对账 CLI，pending 时退出码 2、全清 0；
  `--json` 输出稳定形状，`--dry-run` 不写 decisions/marker。真实数据（183 场会话）核对出
  12-06 主会话 A + 软创 B，12-07 主会话由当天报告 covered
- doctor 增到 21 项：`capture.pending` / `capture.undecodable` 只读 `coverage-last.json`，
  不重扫会话；没跑过对账时是 info，不误报
- MCP 新增 `list_pending`（只读候选：session/day/tier/轮次/提交数）与 `record_skip`
  （仅在用户明确说跳过时调用，理由必填 ≤200 字）；决策一条一个文件、原子写、同理由幂等、
  改理由追加 history，报告落库后 covered 优先于 skipped
- 新增 seam-o（决策库 11 断言）与 seam-r（真实 stdio 端到端 10 断言）：
  候选 → 跳过 → 幂等 → 补录 `save_report` → pending 消失
- 新增 `tools/daily-coverage.js` + `server/notify-policy.js` + `server/feishu.js`：
  21:00 接在日报后对 D-1 对账；空日 A+B 都提、有复盘只提 A、最多 3 条；
  dry-run 只写 `coverage-last.json`（doctor 读），`--send` 成功才写 `coverage-pushed/<date>.json`，
  重跑不重发；飞书通道与日报一致（webhook 优先，应用通道要求显式 chat_id，不猜群）
- `install-schedule` 生成的 .cmd 在 digest 后追加对账步骤，默认 `--dry-run`；
  `--coverage-send` 才安装真发。seam-q 19 断言（含本地 webhook 回环）；测试总数 524

- `tools/setup-cloud-digest.js` 的 `--push` 被非快进拒绝时自动 `pull --rebase` 后重推
  （与 `server/sync.js` 同策略）：云端 workflow 每天也回写 pushed 账本，手动 setup
  以前是裸 push，会把自己推成分叉的 HEAD（2026-12 实测数据仓出现过 84dd118 与
  b093180 分叉）。新增 `isNonFastForward` 识别与本地裸仓集成测试（seam-j）。

- `cordis.patch.yml` 删除 `D:/dsh/...` 开发机兜底：profile 目录两级解析都失败时只告警，
  不再让硬编码路径在换机器后静默赢过 `profileContext`
- `package.json` 加 `files` 白名单：`npm pack` 从 87 个文件收到 42 个，不再把 `.scratch/`
  （含宿主补丁脚本）、`test/`、`CONTEXT/AGENTS` 打进 tarball
- 新增 `tools/patch-host-mcp-metadata.js`：dsh 升级后重打 `_meta.sessionId` 补丁不再依赖
  写死的 `D:/node_global/...`——自动解析 dsh 安装目录，支持 `--check`
- README：安装章节去掉第三级兜底；数据目录补 `FUPAN_DATA_DIR` 迁移方式；
  已知限制改指向新工具
- `tools/doctor.js` / `tools/setup-cloud-digest.js`：vendored 一致性比对先归一化行尾
  （CRLF/LF）再比内容，不再把 Windows checkout 的换行差异误报成"云端在跑旧代码"

## v0.17.0 变更（定时可靠性：准点与兜底不再互相踩）

**云端兜底槽的时间闸门**
- `digest.js` 新增 `cloudScheduleGate`：Actions 的 `schedule` 事件触发时，北京时区早于
  `FUPAN_CLOUD_NOT_BEFORE`（默认 21:00）就整轮静默退出，把准点让给 cron-job.org 的主发；
  迟到（≥ 闸门）的槽照常补发，兜底仍在；`--force` 可绕过。本机任务与 `workflow_dispatch`
  都不带 `schedule` 事件，不受影响
- 背景（实测）：GitHub cron 是 best-effort，12/1 11:36、12/2 19:37 都在 21:00 之前把当天的
  日报发掉了，21:00 的主发只能被去重跳过——群里收到的是白天某一刻的日报。11/26~12/3 里
  只有 1 天是 21:00 准点

**Windows 计划任务的设置（病根）**
- `tools/install-schedule.js` 不再用 `schtasks /SC DAILY`：那条路只会落成 Windows 默认值
  （`StartWhenAvailable=false`、`DisallowStartIfOnBatteries=true`、无执行时限），
  错过 21:00 的那一晚就永久丢弃。改为写任务 XML 后 `schtasks /Create /XML`：
  错过开机补跑、用电池也跑、30 分钟执行上限
- `--check` 改为读任务 XML 校验上述设置，设置偏弱时 exit 1 并提示重装（此前只查任务是否存在，
  装过就一直显示正常）
- 修掉 `/XML` 路径加引号会被 `cmd /c` 剥坏的问题（改为 cwd=临时目录 + 裸文件名）

**生效方式**：本机跑 `node tools/install-schedule.js --at 21:00` 重装任务；
云端 `.digest/digest.js` 已随本版 re-vendor。

## v0.16.0 变更（可移植、自愈、存量收口）

上一轮 review 盘出的四类遗留问题一次修完。设计笔记在 `.scratch/fupan-hardening/`（spec + 7 张工单）。

**可移植**
- MCP server 路径三级解析：`!!js ctx.get('profileContext').dir`（dsh-base patch 同款手法）→ `DSH_PROFILE_DIR` → 开发机兜底。此前 `DSH_PROFILE_DIR` 从不进 web 进程环境，硬编码路径永远赢
- README 安装章节补两种安装形态（link 开发模式 vs tarball 正式模式）与 GH_TOKEN 细粒度化步骤

**健壮**
- 同步失败自动退避重试：30s → 2m → 10m → 每小时封顶，成功即复位；重试状态写进 `.sync-status.json`，doctor 把「正在自愈」降为 warn
- doctor 新增 `sync.vendor`：云端 vendored 代码与本地逐文件对比，漂移点名重拷（第一次跑就抓到真实漂移）。VENDOR 清单从 setup-cloud-digest 导出，单一来源
- `list_reports` 默认上限 200 → 500（存量 145，日均 5-8 份，两个月内会撞截断）

**性能**
- 日报跨日臂改月份窗口查询（目标月 ±1），`storage.query` 支持 `months` 过滤——不再为一份补发 stat 全部历史文件。边界：occurred_at 与 id 日期相差超一个月的极端改写不进日报（注释声明）

**存量与功能债**
- 62 份回填记录补派生 summary（what 首句、60 字预算内优先自然边界截断），80+ 分段 61 → 101；当场稿缺 summary 不代笔（写作纪律归保存路径）
- 同题重复盘点工具 `audit-duplicates`：归一化标题分组、只报告不合并——真实数据盘出 3 组，其中一组两条 summary 一字不差

**生效方式**：`mcp-server.js` / `sync.js` / `storage.js` 改动需重启 `dsh web`；`digest.js` 与 tools/ 立即生效。云端 `.digest/` 已随本版 re-vendor。

## v0.15.2（2026-12）

主题：会话归属修通——保存复盘不再需要模型手填 session。

- 根因（issue 05）：宿主 spawn MCP 子进程时 scrubbedParentEnv 剥掉所有 DSH_* 变量，环境变量兜底从设计上就不可能生效；且 fupan 进程全局单例，会话标识必须随每次调用走。
- 修法：宿主 MCP 客户端（dsh-mcp-client）在每次 tools/call 的 params._meta 注入调用方会话 id（与终端 DSH_SESSION_ID 同源）；fupan 侧兜底链改为 显式传 > _meta.sessionId > 环境变量。
- 保存说明同步简化：dsh 调用时自动带会话，模型一般省略 session；回填/子代理代存才显式传。
- ⚠️ 宿主侧是装好的 harness 包的本地补丁（.scratch/patch-mcp-client.js 留档）：升级 dsh 后需重跑补丁脚本。

## v0.15.1（2026-12）

主题：时区口径收拢——「哪一天、几点」全系统只有一种答案：Asia/Shanghai（新增 server/dates.js 作为唯一来源）。

- 起因是复查发现的真回归：collectDay 的 dayOf 切 occurred_at（UTC ISO）的前 10 位拿到的是 UTC 日期——北京 0~8 点保存的交付会被从当天的日报里剔除、又落不进昨天（标记已完成），永远发不出去。现在 shanghaiDay 对带时区标记的串换算北京日期、无标记的（回填稿零点兜底）取字面日期。
- 云端 runner（GitHub Actions）是 UTC：digest 的 today()/hhmm()/去重窗口起点/补发窗口日算术，storage 的排序与月份跳过，全部改走 dates.js，跑在哪个时区的机器上结果一致。
- 测试助手同口径（seam-a/d 的 todayStr、seam-b 的 fmtDay/local）：CI 的 ubuntu runner 是 UTC，本地日期会在部分时段与 server 盖的上海日期差一天。
- 新增回归测试：北京 0:30（UTC 前一日 16:30）的交付必须进北京当天的日报、面板归北京当天。
- 实测存量 140 份无一条换天（修复守护的是未来与 CI，不扰动存量）；12-01 日报补发仍是 1 件。

## v0.15.0（2026-12）

主题：存量质量陷阱收口——「质量差」的三个真凶（旧规则分数、回填稿被当当场稿扣分、午夜缝丢日报）都有机器防线了。

- 质量分带规则代数戳（quality.rules，当前 4）：doctor 能发现「分数是旧规则算的」（此前 137 份存量全部停在 v0.11 维度名上，doctor 却报全部带分）。
- 保存防线：provenance 自述「非当场生成」而漏传 source 的，按 backfill 收（共用 rules.BACKFILL_PROVENANCE_RE，只认「非当场」——当场稿的出处可能提到回填话题，不能据此豁免核心纪律）；回填稿没给 occurred_at 按 date 零点收。
- 保存返回体新增 action:"rewrite" + action_message：当场稿缺 pivot/insight 或 <60 分时，给出「带 id 覆写」的明确指令（135/137 存量证明 warning 模型不看，11-30 的 64 份收短改写证明明确指令有效）。
- 口径统一：面板（view-model）与日报（digest collectDay）的「一天」都按 occurred_at 日期 → id 日期判定。修复两个实测 bug：21:00 推送后午夜前保存的交付永远不进任何日报；62 份扫描稿全部挤在导入日 11-26，面板看不到真实交付分布。
- 新增 tools/clean-backfill-meta.js：存量清洗（source 归位 + occurred_at 兜底 + 重算分），幂等、可追溯（timeline 记录）、--dry-run。
- 存量迁移实测：137 份，均分 39 → 75（0-39 段 83→9，80+ 段 2→55）；11-26 扫描日消失，记录回到真实交付日；12-01 日报补进午夜缝里的 1 份。

## v0.14.0（2026-12）

- 新增：日报账本（`complete` 半份标记）、八维质量分（`server/rules.js`）、`evidence` 凭据段、`reject_report` 打回闭环、`tools/doctor.js` 体检、`tools/install-schedule.js` 跨平台定时任务、云端 setup 工具。
- 修复：日报聚合与面板时间列统一 `occurred_at` 优先；面板读取 `truncated/total` 并提示截断；复制 Markdown 补齐 pivot/insight；`--full` 归档补 `evidence` 与质量分；`--catch-up-days` 语义修正；`save_report` 覆写保留未显式提供的字段、按 id 定日期（跨日覆盖不再变新增）；`list_reports` 回 `total/truncated`；畸形 JSON 回 `-32700`；`reject_report` 走日锁；`check.js` 区分「无法启动 node」与语法错误；退出同步有总预算。
- 修复（CI/环境）：`seam-f` 在无内置 zstd 的 Node 上明确 SKIP（zstd 是 Node ≥22.15 才有），CI 矩阵补 node 22；`doctor` 增报 `runtime.zstd` 能力。
- 修复（同步）：云端日报 workflow 先推 `main` 时，本机 push 被 non-fast-forward 拒绝后自动 `pull --rebase` 再重试。
- 工具错误返回带稳定 `code`（VALIDATION / ID_FORMAT / ID_NOT_FOUND / READ_FAILED / WRITE_FAILED / UNKNOWN_TOOL / INTERNAL），测试优先断言 code。
- 说明：v0.6–v0.13 的演化历史在 README 变更日志；本版在远端 `fupan-data` 的 `plugin` 分支上以单一提交收口（无法 bisect 中间步骤）。

补记（简版合并）：
- 工具错误返回带稳定 `code`（VALIDATION / ID_FORMAT / ID_NOT_FOUND / READ_FAILED / WRITE_FAILED / UNKNOWN_TOOL / INTERNAL），测试优先断言 code
- 本版曾在远端 `fupan-data` 的 `plugin` 分支以单一提交收口（独立仓库化之前的历史拓扑）

## v0.13.0 变更（进程边界与自检：出错时会发生什么）

上一版把「核心」补进了内容，这一版补的是**它坏的时候会怎样**。审计结论都是硬事实：

| 问题 | 事实 | 现在 |
|---|---|---|
| 进程会死 | 全仓 0 处 `uncaughtException` / `unhandledRejection`：一个坏记录就能让 stdio 子进程断掉，这场对话里的复盘工具全哑 | 两层捕获，写 `<dataDir>/errors.log`，进程继续服务 |
| 新参数被吞 | v0.12 真吃到：`pivot`/`insight` 传了、回 `ok`、实际没写（旧进程不认） | 不认识的关键字参数回警告并带版本号；每次保存回带 `server_version`/`schema_version` |
| 缺省看不到历史 | `DEFAULT_WINDOW_MS = 6h`：不带 `since` 的调用方看到几乎空白 | 缺省 = 全部；时间窗只能是显式参数；超 500 条回 `truncated: true` |
| 没法自检 | 判断插件通不通要看五处日志 | `GET /fupan-panel/health`：版本 / 契约版本 / node / 平台 / 数据目录 / 份数 / 天数 / 待推送 / 同步状态 |
| 补发可并发 | 连点三下面板 → 三个 node 进程同发一天 | 单飞：运行中再点回 `{running: true}` |
| 路由抛错即断连 | handler 里异常直接冒泡 | 统一退化成 500 JSON |
| 没有静态门禁 | 语法错误只能活到运行时（发生过：注释吞掉 `*/`） | `npm run check`：全部 `.js/.mjs`（当前 29 个）逐个 `node --check` + 真加载 `host.mjs`；环境拦子进程时报 `CHECK ERROR`，不误报语法错误 |

新增 **缝 I**（19 断言）：畸形 JSON 行后 `ping` 仍有回包、未知参数告警含版本、`/health` 字段、缺省返回全部、非本机 403、跨源 403、未知路由 404、`truncated` 语义。

断言总数 **321**（A 89 / A-LIST 10 / C 21 / D 18 / E 15 / F 20 / G 20 / H 24 / I 19 / J 29 / B 56）。
CI（`.github/workflows/ci.yml`）在 ubuntu / windows × node 18 / 20 / 22 上跑 `npm test` 与 `npm run check`；
node <22.15 没有内置 zstd，seam-f 会明确 SKIP（不是失败），zstd 会话扫描能力由 node 22 那组覆盖。

> 仓库布局：数据在 `main`（`reports/` + `pushed/` 账本 + `.digest/` 云端副本），插件源码在 `plugin` 分支（CI 在此跑）；两条历史独立，不能直接 merge，改动走 `git push origin main:plugin`。私有仓库的分支保护需要 GitHub Pro，本仓库未开，靠流程约束：工具链从不 force push、不删分支。

**生效方式**：MCP 那半与面板宿主都要重启 `dsh web`；`/health` 随宿主重启出现。ADR 见 `docs/adr/0007-process-boundary-and-self-check.md`。

## v0.12.0 变更（核心：判断转折 + 可带走的一句）

v0.11 把分数做到 66，用户看完还是那句「拿不到最核心的东西」。诊断下来不是分数算错了，是**分数只量形式**：
一份四问齐、有凭据、篇幅合规的复盘，可以完全没有认知内容——它讲的是成品，不讲判断怎么被证据改过来的。

- **`pivot`（判断转折，必填 1–2 条）**：格式硬约束「原以为 X，看到 Y，于是 Z」。X 是你当时真的相信的，Y 必须是一条证据（数字/报错/实测输出），Z 是改法。写不出 Y 只能算感想——服务端点名告警，分数只给 10/25。
- **`insight`（可带走的判断，≤40 字）**：判据只有一个——换一个项目还成立吗？「定时器只是尽力而为：准点性交给外部主发，内置 schedule 只做兜底」成立；「21:00 不再依赖开机」不成立（那是功能）。与 summary 一字不差会被点名。
- **八维重配**：pivot 25 / insight 20 / 凭据 15 / 结构 10 / 结论 10 / why 10 / 预算 5 / 反套话 5。两个核心字段占 45 分——形式合规拿不到高分了。
- **样板**：11-30 那份「云端日报接线」按新骨架补了两条 pivot（GitHub schedule 实测迟 3.5/4.5 小时 → 外包给外部触发；git push 超时真因是等 stdin 用户名），**100 分**。
- **面板**：展开卡先给「判断转折」和「可带走的一句」，再是四问；没有核心的旧报告显示「缺核心」，不显示那个只算形式的分。
- 存量 136 份重算：平均 **37**（0-39 共 87 / 40-59 共 48 / 有核心的 1 份）。**这个掉分是诚实的**——它们本来就没有核心，v0.11 的 66 分是形式分。
- 断言 **268**（seam-a 79→86：pivot/insight 满分、缺证据只给部分分、形式满分但无核心 ≤55、视图模型 core 标记；seam-b 53→56：日报新增「可带走的判断」「判断转折」两段且排在关键选择之前）。

已知未做：136 份里只有 1 份有新字段——历史交付的 pivot 要重读当时的侦查与试错才能写，隔着几周补写等于编，宁缺勿造。新报告从今天起强制。

## v0.11.0 变更（质量分 + 打回闭环 + 存量补一句话结论）

起点是一次实测：135 份复盘里 **124 份没有 summary**（92%）、**why 合规的只有 2 份（1%）**、**70 份声称「验证通过」却没有凭据**。
问题不是模型写得差，而是规范一路在演进（v0.6 预算、v0.9 凭据），老数据还停在旧文体——**没有度量，就没人知道哪份好哪份差**。

> 下面几段是 **v0.11 当时**的状态（六维分在 `server/quality.js`）；v0.12 起质量分迁到 `server/rules.js`，现为八维 100 分（含 pivot/insight），以「质量分」一节为准。

- **质量分**（`server/quality.js`）：六维可机器判定——结构 15 / 结论 20 / 预算 20 / why 格式 20 / 凭据 15 / 反套话 10。保存时算分并写进报告，返回体里带 `quality.dims` 与 `issues`（写的人当场知道哪维扣分）；面板卡片头显示「质量 62」，低于 60 加粗。边界写死在代码注释里：只判「能不能读、可不可复核、有没有具体对象」，**不判观点对不对**——那只有人能给。
- **存量体检** `tools/score-reports.js`：给已有报告补 `quality`（只加字段、原样写回），输出分布与最差十份。实测基线：平均 **57** 分，0-39 档 6 份 / 40-59 档 85 份 / 60-79 档 39 份 / 80-100 档 5 份。
- **存量重写（近 30 天）**：把缺 `summary` 的报告补上一句话结论（**原文四问一字未改**，`timeline` 记「v0.11 补一句话结论」）；改前整份备份到 `reports/_pre-v0.11/`（数据只增不毁）。改后：平均 **66** 分，80-100 档 28 份 / 40-59 档 52 份，November 缺 summary 归零。
- **打回闭环**（工单 D）：新工具 `reject_report{id, reason}` 让读者记录「这条不该发 / 等于没说」；之后每次 `save_report` 的返回体都带最近 3 条打回理由（`hints`），用读者反馈修订生成标准——不改内容，只在记录上挂 `rejected{at,reason}`。
- 断言 **258**（seam-a 65→79：质量分六维、满分/低分样例、凭据维 0 分、视图模型透出分数、打回链路 5 条）。

已知未做：`reports/_pre-v0.11/` 里是改前原件；Sept/Oct 的 62 份仍缺 summary（本轮范围只到 11 月）；两份「四问一段都没填」的老报告（16 分）只有标题，补内容等于重写，宁缺勿造。

## v0.10.1 变更（云端接线完成：不需要 gh，也不需要 secrets）

v0.10 把四条链路写完了，但「云端」那半停在三件手工活上（加 secrets、建 cron、装 gh）。这一版把它们压到一件事：

- **`--set-vars`**：把 `feishu.env` 三项直接写成仓库 **Actions 变量**（纯 REST，不用 libsodium、不用 gh）；workflow 写成 `${{ vars.X || secrets.X }}`，两种都认
- **`github.env` + `http.extraheader`**：`save_report` 后的自动推送现在能鉴权了。之前 `git push` 没有凭据，会**静默挂起等用户名**（表现为 `ETIMEDOUT`，很容易误判成网络慢）；现在所有网络类 git 命令强制注入 header 并设 `GIT_TERMINAL_PROMPT=0`，首次推送超时 45s → 180s
- **四槽 schedule**：GitHub cron 迟到是常态，铺 21:00 / 21:20 / 21:45 / 22:30 四槽提高落地概率（幂等由账本 + 群内去重保证，多跑不会重发）
- 新增 `--set-vars` 的清单提示：用了就明说「这项跳过」，不再让用户去点已经做完的事

实跑证据：`workflow_dispatch` → run success；日志里 `{"ok":true,"posted":false,"skipped":"already-pushed","date":"2026-11-28"}` 与 `{"date":"2026-11-30","count":0,"reason":"no-deliveries"}` —— 云端读到了本地同步过去的 `pushed/` 账本，也认了当天没有日报。

## v0.10 变更（关机也能准时收到日报）

- **四条链路**（见上）：主发 cron-job.org → 云端 GitHub Actions → 本地计划任务（`conhost --headless` + `StartWhenAvailable` + 电池限制去掉）→ 群内去重
- `digest --catch-up [--catch-up-days N]`：按数据补发，不看钟点；历史日标题带「（补发）」；重跑幂等
- `digest --dedupe`（默认开）：发送前查群内当日卡片；缺权限时降级仍发并在返回体写明原因
- `server/sync.js`：`save_report` 后 debounce 推私有仓库（凭据/日志/锁不入库；失败只告警；进程退出前 flush）
- 面板：未推送日子提示 + 「现在补发」（`POST /fupan-panel/catch-up`，跑的是和计划任务同一条命令）
- `deploy/`：workflow 模板、`digest-task.ps1`（本地补发入口）、`install-digest-task.ps1`（注册任务）
- `tools/setup-cloud-digest.js`：把 digest/storage/view-model 拷进数据目录 `.digest/`（云端零依赖）、建 remote、推送、打印 secrets 与 cron-job.org 清单、`--check` 体检
- 八条缝 **244** 断言（B 53 / D 18 / H 24 为本版新增）

## v0.9 变更（验证要有凭据 + 日报不重复不丢 + 扫描不漏）

- **证据段 `evidence`**：`verify` 段写了「已验证 / 测试通过 / 已修好 / 已生效」这类结论，就必须带一条能复核的凭据（命令 + 输出、文件:行号、接口原样返回）。没带 → 保存时告警：说结论却说不出凭据的"验证"，是这次审计里最常见的空话。面板展开卡片多一行「证据」（等宽字体），复制 Markdown 也带上。
- **日报不重复**：推送成功后在 `<data-dir>/pushed/<date>.json` 记标记，同一天重跑直接 `skipped: already-pushed`（`--force` 覆盖）。消息 POST 不再自动重试——重发没有幂等键，飞书 5xx 里可能是「已投递但响应丢了」，重试会在群里留两条一样的日报。
- **日报不丢**：`--max-chars` 现在是一条消息的预算，不是整份日报的预算：超了按行切片、逐片发送，标题带 `（i/N）`；已成功发出的分片记进标记，重跑只补失败的那几片。
- **群不再发错**：`FUPAN_FEISHU_CHAT_ID` 优先；没配才自动发现，且分页翻完所有群、只认名字含 `FUPAN_FEISHU_CHAT_NAME`（默认「复盘」）的那个，0 个或多个都报错并列出候选——以前取返回里的第一个 `chat_id`，机器人进了多个群就发到无关群。
- **失败能诊断**：错误信息带状态码 + 响应前 300 字（如 `HTTP 401 feishu 99991663: invalid access token`），网络错带 `err.cause.code`；退出改用 `exitCode` 自然退出——Windows + undici 在 `process.exit()` 时可能撞 `Assertion failed` 崩成 3221226505，计划任务日志里连原因都看不到。
- **面板按交付日过滤**：`since` 以交付真实发生时间为准（`occurred_at` → 同日 `created_at` → 日期零点），回填报告不再因为写入时间是今天而永远出现在「最近 6 小时」。
- **扫描不漏**：`.jsonl.zstd` 会话是多帧流式追加，数帧魔数 `0x28B52FFD`；没有 zstd CLI 且多帧时明确报「读不出」，而不是把开头几行当全文（此前会被判成「0 轮工具调用 → 无需复盘」）。会话正在写入导致 CLI 非零退出时，保留已解出的完整行并标 `truncatedPossible`。
- **回填补全**：导入器把 `summary`、`source=backfill`、`occurred_at` 一起传（此前 summary 漏传，回填报告 124/127 份没有一句话结论），并区分服务端校验失败（`服务端拒绝：…`）与真正的 JSON 语法错；MCP 子进程提前退出或无响应时 30s 超时，不再永久挂住。
- 断言总计 **204**：seam-a 65 / a-list 10 / c 19 / d 13 / e 15 / f 20 / g 20 / b 42。

## v0.8 变更（存储换底：一份交付一个文件）

v0.7 给了记录身份，但文件还是「一天一个」的共享文档：**read-modify-write 的共享文档天生会互相覆盖**（v0.7 用锁挡住了丢件，锁挡不住「一个字节坏掉拖垮整天」和「跨日去重做不到」）。这次换底。

- **布局**：`reports/<yyyy-mm>/<id>.json`，一份交付一个文件，写是 tmp+rename，天然原子。
- **单一读写层**：`server/storage.js` 取代 mcp-server / 宿主 / 日报 / 扫描器四处各自解析（同一个格式以前被解析四遍，校验规则还会漂）。
- **老数据不用停**：老日文件继续可读，**写入时惰性拆分**——第一次写某天之前先把它拆成每交付一文件，原件移到 `_legacy/`（字节不动）。不需要一次性大迁移，也没有「今天以后写不进老目录」的悬崖。
- **迁移工具**：`node tools/migrate-reports.js [--dry-run] [--data-dir <dir>]`——切分、给无 id 的老记录补内容哈希 id、列出「同会话同标题」的疑似重复（只列不改），幂等可重跑。
- **顺手修掉两个静默失败**：日报分得清「当天没交付」（静默 exit 0）与「这天的文件读不出来／全坏了」（exit 2 + `error: read-failed`）；`--date` 强校验 YYYY-MM-DD（此前 `--date ../../x` 会把外部 JSON 当当日数据渲染并推送）。
- 实测：真实数据 46 个老日文件 / 131 条交付，迁移后仍 131 条、2026-11-25 日报仍是 13 件 / 1583 字符（零差异）；重跑迁移 `legacyFound=0`（幂等）。
- 断言总计 **179**：seam-a 61 / a-list 10 / c 19 / d 13 / e 15 / f 12 / g 20 / b 29。

## v0.7 变更（身份与粒度：一次交付一份，改稿是覆写）

v0.6 把「写得长」压住了，但真实语料暴露的是更靠下的问题：**一条记录没有身份**——主键是 `日期 + 内容哈希`，改一个字就是新记录，所以同一件事被存了两份（`2026-11-27` 的「论文按14题问卷口径同步」，相隔 25 秒）。设计见 `docs/adr/0003-delivery-as-receipt.md`。

- **一次交付一份**：交付 = 用户能验收的一次变更。同一件事的多轮修补传 `id` **覆写**同一份（保留 `created_at`，写 `updated_at`，`note` 追加进 `timeline`），不同的事各一份。服务端在同一会话当天第 5 份起、以及「同会话同标题」时给警告。
- **来源与时间轴**：`source`（`live` / `backfill`）、`occurred_at`（交付真实发生时间）。回填报告只写标题 + 一句话结论，日报与面板打「回填」标——两种文体不再混进同一个池子。
- **并发不再静默丢件**：日文件加了目录锁（陈旧锁回收 + 5s 超时后明确报错）。此前两个会话同时收尾会互相覆盖，实测 5 轮并发丢 5 件且两边都回 `ok:true`。
- **日报去噪**：删掉「承重分布」（存量 125/127 恒等于 why，零信息）与概览里重复的标签串；「方法索引」改为「**今日方法**」，只认 11 个受控标签并列出对应交付编号（历史自由文本标签不再刷屏）。
- 实测：2026-11-25（13 件）1667→**1583 字符 / 42 行**；2026-11-27（6 件）**938 字符**；同一份日报的方法段从 23 行降到 1 行。
- 断言：seam-a 39→**53**（覆写不新增 / 保留 created_at / 写 updated_at / note 进 timeline / 同题提示 / source 与 occurred_at 落盘 / 非法 source 与时间被拒 / 缺省 live / 幽灵 id 提示），seam-b 26→**27**（今日方法只列受控标签、概览不再重复标签）。合计 **149**。

## v0.6.1 变更（面板不再等宿主重启）

v0.6 上线后第一次在运行中的实例里验收，量出来一件真事：**MCP server 是每次会话新起的子进程，改文件就换新；面板宿主的 `lib/host.mjs` 却是宿主启动时加载一次**。所以宿主没重启时，面板 API 还是 v0.5 的视图模型（`items` 里没有 `summary`），折叠卡片会退回到「what 前 120 字」，正好是被抱怨的那种半句话。

- 浏览器半自己兜底：`item.summary` 缺席时按服务端 `summaryOf()` 同一顺序取「首个有值段的首句」，不再粗暴截前 120 字（seam-e 加三条断言：旧宿主形态只取首句、旧宿主 + v0.6 报告优先用作者写的 summary）
- 这样面板的正确性不再依赖宿主重启；服务端给了 summary 仍以服务端为准（一笔逻辑一处算，浏览器只在缺的时候补位）
- README 新增「改动怎么生效」表，把三块代码各自的生效条件写清楚（日报 CLI 立即 / server + host 需重启 / 浏览器刷新）

## v0.6 变更（本次：少而准）

问题是「复盘质量不高、东西太多太散」。量化诊断（44 天 124 份真实报告）：

- 42 个方法标签里 33 个只出现一次（79%）——日报的「方法索引」几乎永远为空，方法论聚类名存实亡
- 122/124 份把四问全部填满——「按实际承重、不必俱全」写成文字后从未发生，这是模板税
- 20% 的段超过 160 字，在日报里被展示层截断——信息在渲染时就已经丢了
- 最差样本：why 段 502 字、9 个「——」挤在同一段；重度日 13 件交付的日报 6335 字符 / 96 行

**入口：给硬约束，不给形容词**

- `save_report` 新增必填 `summary`（≤60 字的一句话结论：用户能拿它做什么）
- 四问从「尽量写」变成篇幅预算：what ≤120 / how ≤180 / verify ≤120 / why ≤260；说不清楚就只填承重段
- 标题 ≤28 字，一件交付一篇报告（此前一个会话能裂出 9 篇）
- why 最多 3 个设计选择，每个单独一行，格式固定为「选 X（没选 Y）——因为 Z」
- 方法标签改为受控词表 11 项（测试先行 / 程序化验证 / 数据只增不毁 / 小步可验证 / 先定位再动手 / 优雅降级 / 复用现有通道 / 端到端实跑 / 写给读者看 / 默认更安全 / 不确定就说出来），自由文本仍可保存但会告警
- 违反任何一条只**告警不拒绝**：落盘永远成功，warnings 回给模型当场自纠；校验器不做「不合格就吞掉」这种事

**出口：日报只留三样东西**

- 三层形态：今日概览（承重分布 / 方法标签 / 时间跨度）→ 交付明细（每件一行：时刻 + 标题 + 一句话结论）→ 关键选择（默认 3 条，`--expand N` 可调）
- 真实效果：2026-11-25 的 13 件交付，6335 字符 / 96 行 → **1667 字符 / 45 行（-74%）**，两分钟读完；2026-11-26 同口径 -66%
- 超 `--max-chars` 时先砍关键选择、再砍明细尾部并注明「还有 N 件没展开」，绝不静默丢
- 全文没有消失：面板展开仍是四问全文，`--full` 一行命令还原旧的展开形态（归档、演示、人工复核用）
- 存量报告零迁移成本：没有 `summary` 字段的旧报告由 `summaryOf()` 用「四问首个有值段的首句」兜底，绝不留白

**面板**

- 折叠卡片显示服务端算好的 `summary`（一笔逻辑两处用，浏览器不再自己截），展开时也先显示这句话
- 复制 Markdown 带一句话结论；存量长句不再在卡片里被截成半句

**测试**

- seam-a 39（新增 summary 落盘 / 七条预算告警 / summary 参与去重哈希 / 多行 why 的分号不误报）
- seam-c 19（新增 firstSentence / summaryOf 四级兜底 / 受控词表）
- seam-b 26（三层形态 / 关键选择只取一条 / `--full` 还原全文）、seam-e 15（折叠卡片显示服务端算好的 summary，展开后仍先给这句话；宿主半还是旧版本时浏览器自己按服务端顺序兜底取首句）

## v0.5.2 变更（兜底回填）

- **save_report 新增可选 `date` 参数**：回填历史交付时把报告落到交付当天（YYYY-MM-DD，未来日期拒绝），而不是全堆在今天
- **新增 `tools/scan-sessions.js`**：会话日志判定扫描（七条缝之 F）；run_code 内落盘计入证据；多帧 zstd 走 CLI 优先
- **新增 `tools/backfill-reports.js`**：manifest 统一导入器（--dry-run 支持）
- **面板回看窗口 30 天 → 365 天**：9 月起的回填历史交付在面板可见（需刷新页面）
- seam-a 扩 6 条（date 落盘/幂等/未来拒绝/格式拒绝）；新增 seam-f 12 条

## v0.5.1 变更（范围切换）

- 面板新增「本对话 / 全部」范围切换：空对话不再是死胡同，切到「全部」即可看所有会话的复盘；全部模式下卡片标注来源会话
- 无会话 + 全部 组合可用（会话识别失败不再堵死面板）；空态文案按范围分流
- 新增 seam-e（浏览器半冒烟测试，8 断言）

## v0.5 变更（本次大修）

**数据安全**
- 日文件损坏：隔离保留 + warnings，不再静默覆盖导致当天其余报告丢失
- 写入原子化（tmp + rename）；list 对损坏文件给出告警而非静默跳过
- 旧八阶段（understanding/decision/…）报告：内容原样保留 + 警告，不再静默丢弃；面板与日报用中文标签渲染
- 飞书凭据外置 `feishu.env`，不再写进 `.cmd` 脚本

**日报内容质量**
- 三段式结构：今日概览（承重分布/方法标签/时间跨度）→ 交付明细（每件只出现一次）→ 方法索引（只列出现 ≥2 件的标签）；此前同一交付会按标签重复出现多次，聚类退化为标签索引
- `--max-chars` 单条消息长度上限，超限按整件截断并注明
- 无推送通道时不再把整篇 markdown 灌进计划任务日志

**面板（美观度）**
- 全部颜色走 `--dsw-*` 主题 token（带浅色回退），深色主题自动跟随
- 遮罩与面板改为兄弟节点，修复旧版负 z-index 把蒙层画在面板自身上的发灰问题
- 交付卡片默认折叠显示摘要，点击展开四问全文，可复制 Markdown；骨架屏、空态、错误态（可重试）、无会话态
- 轮询 5s 且仅页面可见时；失败指数退避至 30s；会话识别失败改为失败关闭（不再退回 default 展示全部会话）
- 删掉调试打印与页脚调试串

**协议修正**
- `serverInfo.version` 与 package.json 同步（此前漂移在 0.2.0）
- JSON-RPC 通知（无 id）不再回包；protocolVersion 白名单
- 宿主环回 API 增加同源 Origin 校验（此前仅 loopback）

## 演示素材

- `docs/demo/sample-digest.md` — 真实日报渲染样例（2026-11-25，13 件交付，三层形态 1667 字符 / 45 行）
- `docs/demo/sample-report.md` — 样例复盘全文（工单04：含三轮 404 排查的试错段；四问教学的写法样例）
- `docs/demo/sample-report-v06.md` — v0.6 格式的真实复盘（一句话结论 + 3 个设计选择各占一行，全段落在篇幅预算内，零告警）
- git log — 开发全程的迭代证据（AI 使用方式 / 开发迭代评分点的直接素材）
