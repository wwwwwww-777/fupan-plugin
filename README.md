# fupan（复盘）

[![CI](https://github.com/wwwwwww-777/fupan-plugin/actions/workflows/ci.yml/badge.svg)](https://github.com/wwwwwww-777/fupan-plugin/actions/workflows/ci.yml)

**AI 每完成一次交付，当场写一份「交付物讲解」**——四问教学、承重标注、出处可溯；本对话面板实时可见，每晚 21:00 汇总成日报推送到飞书。

针对 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的零依赖插件：一个 MCP server、一个浏览器面板、一组运维 CLI。数据全部落在本机 `~/.dsh-fupan/`，可选同步到私有 Git 仓库。

## 为什么

AI 使用者的普遍痛点：**结果留下了，过程蒸发了**。哪里报错过、怎么诊断的、为什么选这条路——最值钱的经验每轮对话后消失。fupan 把过程变成可积累的资产：

- **当场生成**：报告由当事模型在上下文最热的时候写，不靠事后回忆
- **有纪律**：四问模板 + 篇幅预算 + 凭据要求，形式合规由服务端校验（只告警、不吞稿）
- **可复核**：每份报告带出处（provenance）与可验证凭据（evidence），判断转折（pivot）与可带走结论（insight）是硬性核心
- **不丢不重**：四层投递链路保证日报准时送达，保存永不被网络问题阻塞

## 四问模板

**是什么 → 怎么工作 → 为什么这样设计 → 怎么验证。** 讲交付物本身，写给「会用电脑但不搞开发」的读者。每个设计选择必须带「没选什么、为什么不选」；`pivot`（判断转折）与 `insight`（可带走的一句）是两处核心字段。

## 功能一览

| 能力 | 说明 |
|---|---|
| MCP 工具 | `save_report`（校验 + 预算告警 + 幂等 + `id` 覆写 + 损坏隔离）/ `list_reports`（区间/会话过滤）/ `reject_report`（打回闭环）/ `list_pending`（待归档候选）/ `record_skip`（用户明确跳过时记账） |
| 每日对账 | `tools/daily-coverage.js`：21:00 接在日报后跑 D-1 对账；空日提醒 A+B、有复盘只提醒 A、每天最多一条、发送成功才写 marker；默认 dry-run，`--send` 才真发 |
| 会话面板 | 浏览器侧滑出面板，本对话交付实时可见（5s 轮询），回看 365 天 |
| 飞书日报 | 三层形态（概览 / 每件一行 / 关键选择），零 LLM 调用，纯模板聚类 |
| 质量分 | 八维 100 分（pivot 25 / insight 20 / 凭据 15 / 结构 10 / 结论 10 / why 10 / 预算 5 / 反套话 5），带规则代数戳 |
| 数据同步 | 保存后自动推私有 Git 仓库；失败自动退避重试（30s→2m→10m→每小时封顶） |
| 运维体检 | `tools/doctor.js` 21 项检查（含云端 vendored 代码一致性、对账 pending），硬问题退出码 1 |
| 兜底扫描 | 会话日志判定漏网交付，统一导入路径回填 |

## 环境要求

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（插件宿主）
- Node ≥ 22.15 推荐（内置 zstd；Node 18/20 上会话扫描相关测试明确 SKIP，其余功能不受影响）
- 可选：飞书自建应用（日报推送）、GitHub PAT（数据云同步）、`zstd` CLI（旧 Node 的会话扫描）

## 安装

```bash
git clone https://github.com/wwwwwww-777/fupan-plugin
dsh plugin --profile <你的profile> add <克隆到本地的路径>
```

也可以下载仓库 zip 解压后 add 解压目录——MCP server 路径解析不依赖克隆位置：

1. `!!js ctx.get('profileContext').dir`（宿主官方通道，v0.16 起默认）
2. 环境变量 `DSH_PROFILE_DIR`

两级都拿不到时，宿主日志会有一行 `[fupan] 无法解析 profile 目录` 警告，MCP 工具缺席但其余插件照常加载——**不内置任何开发机绝对路径**（旧版第三级兜底已删除，它会在换机器后静默赢过前两级）。

两种安装形态：

- **开发模式**：profile 的 `package.json` 写 `"fupan-plugin": "link:<仓库路径>"` 生成软链接，仓库改动即时生效（改 server 文件需重启 dsh web；改 tools/ 脚本不用）
- **正式安装**：`npm pack` 出 tarball 写进 profile 依赖——文件是拷贝，升级需重装。挪动仓库位置后重跑 `node tools/install-schedule.js`（定时任务里的 digest 路径是安装时解析的绝对路径）

卸载：`dsh plugin --profile <profile> remove fupan-plugin`

## 快速开始

1. 让模型完成一次交付
2. 让它调用 `mcp__fupan__save_report` 保存复盘（工具描述自带交付纪律）
3. 对话头部点「复盘」→ 本对话交付实时可见
4. 定时日报：`node tools/install-schedule.js --at 21:00`（本地兜底），想要「关机也发」再按下面接云端

日报三种形态（`digest/digest.js`，缺省分层形态）：

```bash
node digest/digest.js --date 2026-11-25 --dry-run               # 概览 + 每件一行 + 关键选择
node digest/digest.js --date 2026-11-25 --dry-run --expand 5    # 关键选择多给几条
node digest/digest.js --date 2026-11-25 --dry-run --full        # 全量形态（归档/复核用）
node digest/digest.js --max-chars 1500                          # 单条上限（默认 20000）
```

`--dry-run` 只打印不推送，末尾一行 JSON 回报 `{count, chars, shape}`。

## 配置

### 飞书凭据

不写进脚本，放 `%USERPROFILE%\.dsh-fupan\feishu.env`（KEY=VALUE 每行一条；不要提交、不要截图）：

```
FEISHU_APP_ID=cli_xxxx
FEISHU_APP_SECRET=xxxx
# 可选：指定群（缺省用机器人所在的第一个群）
# FUPAN_FEISHU_CHAT_ID=oc_xxxx
```

已设置的环境变量优先于 feishu.env。webhook 方式继续用 `FUPAN_WEBHOOK_URL`。

### Git 同步凭据

`%USERPROFILE%\.dsh-fupan\github.env` 写 `GH_TOKEN=…`。`sync.js` 用 `http.extraheader` 逐次注入（`GIT_TERMINAL_PROMPT=0`），token 永不写进 `.git/config` 或命令行。

凭据安全建议：经典令牌（`ghp_` 开头）的 `repo` scope 覆盖名下全部私有仓库；建议换细粒度令牌（`github_pat_` 开头），Repository access 只勾数据仓库、Permissions 只给 Contents 读写。自查：`curl -sI -H "Authorization: token <你的token>" https://api.github.com/ | grep -i scopes`。

### 定时投递（四层链路，ADR 0004）

「电脑关机也准时收到」不是本地计划任务能做到的，由四层接力，任何一层活着都能发、互不重复：

| 层 | 谁 | 起作用条件 | 准点度 |
|---|---|---|---|
| ① 主发 | cron-job.org 每天 21:00 POST workflow_dispatch | 电脑关机也发 | 分钟级 |
| ② 云端兜底 | GitHub schedule 四槽（21:00/21:20/21:45/22:30 北京时间） | ① 挂了时 | 可能迟到数小时 |
| ③ 本地兜底 | 计划任务 FupanDigest（`--catch-up` 补跑错过的日子） | 云端不通时 | 开机后补 |
| ④ 去重 | 发前查群内当日卡片 + pushed/ 账本 | 永远 | — |

```bash
# 本地兜底（一条命令，不需要管理员）
node tools/install-schedule.js --at 21:00

# 云端：建私有仓库 + 数据目录 git 化 + 写 workflow + 代写 Actions 变量 + 推送
node tools/setup-cloud-digest.js --dry-run
node tools/setup-cloud-digest.js --repo <你>/fupan-data --token <PAT> --create --push --set-vars

# 体检：仓库 / 工作流 / 最近同步 / 本机任务一次看完
node tools/setup-cloud-digest.js --check
```

唯一必须本人做的：cron-job.org 的 21:00 触发器（免费账号；URL/Method/Body 在 setup 输出清单里）。不建也能跑，靠 ② 的四槽，准点度降级。

`--catch-up` 不看钟点、只看数据：扫最近 N 天（默认 2），有交付但没 `pushed/<date>.json` 的逐日补发。`--dedupe`（默认开）发送前查群内当日卡片，两台机器账本不同步也不重发（缺权限时降级为仍然发送并写明原因——宁重发不漏发）。

### 数据同步边界

`save_report` 成功后 debounce 3 秒推送；`feishu.env`、日志、锁、`.sync-status.json` 一律不入库。推送失败自动退避重试（30s→2m→10m→每小时封顶，成功即复位），重试状态写入 `.sync-status.json`，doctor 把「正在自愈」降为 warn。**保存永远成功**——复盘数据不因网络问题丢失。

## 数据存储

- **一份交付一个文件**：`~/.dsh-fupan/reports/<yyyy-mm>/<id>.json`（纯文本 JSON，人可读；tmp+rename 原子写）
- **损坏隔离**：坏文件移为 `*.corrupt-<时间戳>`（原字节保留），绝不静默覆盖
- **旧布局兼容**：老日文件 `reports/YYYY-MM-DD.json` 仍可读，写入时惰性拆分，原件移 `reports/_legacy/`
- **可搬走**：数据目录默认 `~/.dsh-fupan`，用 `FUPAN_DATA_DIR` 指到任意位置即可（MCP server、面板、日报、工具共用同一变量）；迁移 = 复制目录 + 设变量，路径不写进代码
- **迁移工具**：`node tools/migrate-reports.js --dry-run`（先看数再去掉 `--dry-run`；幂等可回滚）

## 架构

| 缝 | 形态 | 测试 |
|---|---|---|
| A 模型工具面·写 | MCP `save_report`（校验 + 预算告警 + 幂等 + `id` 覆写 + 损坏隔离 + 回填 + 会话锁 + evidence 凭据） | seam-a · 101 断言 |
| A2 模型工具面·读 | MCP `list_reports`（区间/会话过滤 + 告警，默认上限 500） | seam-a-list · 10 断言 |
| B 日报出口 | 零依赖 CLI 三层形态 + 飞书双通道（已推送标记 + 分片 + 补发 + 群内去重 + 现场/回填分开统计） | seam-b · 74 断言 |
| C 视图模型 | 纯函数 `buildViewModel`（面板与工具共用，永不漂移） | seam-c · 31 断言 |
| D 面板宿主 API | 环回 HTTP（同源 Origin 校验 + pending 提示 + 一键补发） | seam-d · 18 断言 |
| E 浏览器半 | `--dsw-*` 主题 token 滑出面板（本对话/全部切换，回看 365 天） | seam-e · 15 断言 |
| F 兜底扫描 | `tools/scan-sessions.js`（多帧 zstd 识别）+ `tools/backfill-reports.js` | seam-f · 20 断言 |
| G 存储层 | `server/storage.js`（每交付一文件 + months 窗口查询 + 老文件兼容） | seam-g · 23 断言 |
| H 数据同步 | `server/sync.js`（debounce 推送 + 自动退避重试 + non-fast-forward 自动 rebase） | seam-h · 37 断言 |
| I 健壮性 | 畸形 JSON 回 `-32700`、未知参数告警带版本、`/health` 自检、截断显式 | seam-i · 21 断言 |
| J 运维工具 | doctor 21 项体检 + check 静态门禁 + 跨平台定时任务 + 云端 setup（push 被拒自动 rebase 重推） | seam-j · 79 断言 |
| K 活动分桶 | `lib/session-activity.js`（按事件时间分北京日、Tier A/B 候选、跨午夜切桶） | seam-k · 15 断言 |
| L 保存计数 | 扫描器数 `ptc-dispatch` 里的 save_report，并用结果 `{"ok":true}` 判成功 | seam-l · 5 断言 |
| M 候选边界 | Tier A 只认 commit；Tier B 三个阈值；子会话并回父桶取最大值 | seam-m · 13 断言 |
| N 覆盖判定 | 同日/午夜缝/跨两天/跳过/过期/回填按 date/子会话覆盖 | seam-n · 11 断言 |
| P 对账 CLI | `tools/reconcile-coverage.js`：pending exit 2、covered exit 0、dry-run 不写盘、doctor 读状态 | seam-p · 11 断言 |
| O 决策库 | `server/decisions.js`：一条一个文件、空理由拒绝、同理由幂等、改理由追加 history、原子写 | seam-o · 11 断言 |
| R 对账 E2E | 真实 stdio MCP：候选 → 跳过 → 幂等 → 补录 save_report → covered | seam-r · 10 断言 |
| Q 每日提醒 | 空日 A+B / 有复盘只 A / 最多 3 条 / marker 不重发 / dry-run 不写 marker / webhook 发送 / 计划任务接对账 | seam-q · 19 断言 |

四问中文标签表只存在于 `server/view-model.js` 一处，随每个 `/reports` 响应下发给浏览器。gbrain 双写为模型侧约定（可用则顺手 capture，缺席静默跳过，零硬耦合）。

架构决策记录（ADR）：

- [0001 MCP-first 架构](docs/adr/0001-mcp-first-architecture.md)
- [0002 当场生成](docs/adr/0002-in-chat-report-generation.md)
- [0003 交付即收据](docs/adr/0003-delivery-as-receipt.md)
- [0004 日报四层分发](docs/adr/0004-daily-digest-four-layers.md)
- [0005 质量分与打回闭环](docs/adr/0005-quality-score-and-reject-loop.md)
- [0006 pivot 与 insight](docs/adr/0006-pivot-and-insight.md)
- [0007 进程边界与自检](docs/adr/0007-process-boundary-and-self-check.md)
- [0008 单一规则来源与可移植](docs/adr/0008-single-rule-source-and-portability.md)

## 可靠性设计

- **告警不拒绝**：任何预算/格式违规只回 warning，落盘永远成功——校验器不做「不合格就吞掉」的事
- **进程不死**：全链路 `uncaughtException`/`unhandledRejection` 双层捕获，写 `errors.log` 后继续服务
- **数据不毁**：tmp+rename 原子写、损坏隔离、迁移幂等可回滚（原件进 `_legacy/`）
- **云端一致性**：doctor 的 `sync.vendor` 逐文件对比本地与数据仓库 vendored 代码，漂移点名重拷
- **时区统一**：所有「哪一天」的判断走 `server/dates.js`（Asia/Shanghai），跑在任何时区的机器上结果一致

## 兜底扫描

当场生成依赖模型纪律；插件诞生之前的会话（或当场忘了存的）是「漏网交付」。三步回填：

```bash
# 1. 扫描：遍历 DSH 会话日志（zstd 解码、真实用户轮判别、落盘/提交证据），产出判定表
node tools/scan-sessions.js --json scan.json --out scan.md

# 2. 撰写：按判定表读日志写真复盘（provenance 必须注明「兜底扫描回填、非当场生成」）

# 3. 导入：走统一 save_report 路径，date 落到交付当天
node tools/backfill-reports.js manifest.json   # --dry-run 先看
```

会话是 zstd 多帧流式 JSONL；Node ≥22.15 内置解码，旧 Node 走 `zstd` CLI（缺失时降级并明确标注，不把开头几行当全文）。

## 测试与 CI

```bash
npm test        # 19 条缝 524 断言（真实子进程 + 真实 stub HTTP，非内存 mock）
npm run check   # 静态门禁：全部 .js/.mjs 逐个 node --check + 真加载 host.mjs
```

CI 在 ubuntu / windows × node 18 / 20 / 22 上跑测试与门禁；node <22.15 时 seam-f 明确 SKIP（不是失败）。

## 开发：改动怎么生效

| 改了哪块 | 怎么生效 |
|---|---|
| `digest/digest.js`、`tools/` | **立即**——每次都新起 node 进程 |
| `server/storage.js` | 立即对新进程；已跑的进程仍用旧代码 |
| `server/mcp-server.js`、`server/sync.js`、`lib/host.mjs` | **重启 `dsh web`**（stdio 子进程 / 宿主进程内代码，改文件不热替换） |
| `lib/client.js` | 刷新浏览器页面（bundle URL 的 rev 由文件指纹派生） |

重启入口：设置 → 插件 → 插件控制台 → 重启。重启会退出正在跑的对话进程（会话数据在磁盘上，重开页面即恢复）。

浏览器半没有自动化测试（需要真实浏览器），改动后刷页人工确认。

## 已知限制

- 会话归属依赖宿主在 tools/call 的 `_meta.sessionId`（v0.15.2 起的本地补丁；[上游讨论](https://github.com/deepseek-ai/deepseek-harness/discussions/14716)推进中，未打补丁的宿主上报告归 default 会话）
- 日报跨日收集窗口为 id 日期 ±1 个月：`occurred_at` 与 id 相差更远的极端改写不进日报
- dsh 升级会冲掉宿主侧 _meta 补丁，需重跑 `node tools/patch-host-mcp-metadata.js`（自动定位 dsh 安装目录，支持 `--check`）

## 演示素材

- [docs/demo/sample-digest.md](docs/demo/sample-digest.md) — 真实日报渲染样例（13 件交付，三层形态 1667 字符 / 45 行）
- [docs/demo/sample-report.md](docs/demo/sample-report.md) — 样例复盘全文（含三轮 404 排查的试错段）
- [docs/demo/sample-report-v06.md](docs/demo/sample-report-v06.md) — 一句话结论 + 3 个设计选择各占一行的标准写法

## 变更记录

见 [CHANGELOG.md](CHANGELOG.md)。
