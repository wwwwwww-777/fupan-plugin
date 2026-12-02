# 复盘 (fupan)

**AI 每完成一次交付，当场写一份「交付物讲解」**——四问教学、承重标注、出处可溯；本对话面板实时可见，每晚 21:00 汇总成日报推送到飞书。

## 为什么

AI 使用者的普遍痛点：**结果留下了，过程蒸发了**。哪里报错过、怎么诊断的、为什么选这条路——最值钱的经验每轮对话后消失。复盘把过程变成可积累的资产：

- **逼的形式**：不需要考试，只需要整理并汇总报告
- **智能前置**：报告由当事模型当场写（上下文最热的时候）；日报只做模板聚类，零 LLM 调用
- **自指**：本插件的开发过程本身就是第一批复盘数据——存储里的报告与 git 历史互相印证

## 四问模板

**是什么 → 怎么工作 → 为什么这样设计 → 怎么验证。** 讲的对象是交付物本身，写给「会用电脑但不搞开发」的读者：术语即用即释；跟着一次真实使用走数据流；每个设计选择必须带「没选什么、为什么不选」——没有对比的"为什么"是空话。**为什么这样设计**通常是承重段。每份报告带出处（provenance）与方法论标签。

## 架构（八条缝）

| 缝 | 形态 | 测试 |
|---|---|---|
| A 模型工具面·写 | MCP `save_report`（校验 + 篇幅预算告警 + 幂等 + 损坏文件隔离 + 回填 date + `id` 覆写 + 来源/时间轴 + 会话锁 + `evidence` 凭据） | seam-a · 89 断言 |
| A2 模型工具面·读 | MCP `list_reports`（区间/会话过滤 + 告警） | seam-a-list · 10 断言 |
| B 日报出口 | 零依赖 CLI（三层式：概览 / 每件一行 / 关键选择 / 今日方法）+ 飞书双通道（已推送标记 + 分片 + 按名选群 + 按数据补发 --catch-up + 群内去重 --dedupe） | seam-b · 56 断言 |
| C 视图模型 | 纯函数 `buildViewModel` + 一句话结论/受控方法词表（面板与工具共用） | seam-c · 21 断言 |
| D 面板宿主 API | 环回 HTTP（loopback + 同源 Origin 校验 + 未推送日子 pending + 一键补发 POST /catch-up） | seam-d · 18 断言 |
| E 浏览器半 | `--dsw-*` 主题 token 滑出面板（本对话/全部范围切换，回看窗口 365 天；展开含「证据」行） | seam-e · 15 断言 |
| F 兜底扫描 | `tools/scan-sessions.js` 判定漏网交付（多帧 zstd 识别）+ `tools/backfill-reports.js` 统一导入 | seam-f · 20 断言 |
| G 存储层 | `server/storage.js`（每交付一文件 + 老日文件兼容）+ `tools/migrate-reports.js` | seam-g · 20 断言 |
| H 数据同步 | `server/sync.js`（保存后 debounce 推私有仓库；non-fast-forward 自动 rebase 重试；凭据/日志/锁永不入库；失败只告警）+ `tools/setup-cloud-digest.js` | seam-h · 29 断言 |
| I 健壮性 | 畸形 JSON 行回 `-32700`、未知参数告警带版本、`/health` 自检、截断显式（`truncated`/`total`） | seam-i · 19 断言 |
| J 运维工具 | `tools/doctor.js` 体检 + `tools/check.js` 静态门禁 + `install-schedule.js` 跨平台定时任务 + 云端 setup | seam-j · 29 断言 |

面板与工具共用同一个 `buildViewModel` 纯函数——两者返回永不漂移。四问/旧八阶段的中文标签表只存在于 `server/view-model.js` 一处，随每个 `/reports` 响应下发给浏览器，不重复维护。gbrain 双写为模型侧约定（可用则顺手 capture，缺席静默跳过，零硬耦合）。

## 改动怎么生效（改完必读）

| 改了哪块 | 怎么生效 |
| --- | --- |
| `digest/digest.js`（日报） | **立即**——计划任务每次都新起 node 进程 |
| `server/storage.js`（存储层） | **立即对新进程**——MCP server / 宿主 / 日报都 require 它；已经在跑的进程仍用旧代码 |
| `server/sync.js`（数据同步） | **重启 `dsh web`**——MCP server 保存后调它，跑在 MCP server 进程里 |
| `tools/install-schedule.js`（本地兜底任务） | 改完重装一次（`node tools/install-schedule.js`）；每次触发都是新进程 |
| `server/mcp-server.js`（save_report / list_reports 的描述与校验） | 重启 `dsh web`——MCP server 是宿主启动时 spawn 的 stdio 子进程，改文件不会热替换 |
| `lib/host.mjs`（面板环回 API + 视图模型） | 同上——宿主进程内代码 |
| `lib/client.js`（浏览器半） | 刷新 http://127.0.0.1:3080——bundle URL 的 `rev` 由文件 mtime/ctime/size 派生，刷新即拿新版本 |

- 本机重启入口：设置 → 插件 → 插件控制台 → 重启（独立 web 实例会 detached 重拉；桌面托管实例会拒绝并给出官方路径）
- 重启不是无痛：正在跑的对话进程会退出（会话数据在磁盘上，重开页面即恢复），所以**先刷页面看面板、再决定要不要重启**
- 三秒确认新版已生效：`list_reports` 返回的 `view_model.items[0]` 里出现 `summary` 字段（v0.5 没有这个字段）；浏览器半看不出来时说明宿主半还没重启
- 浏览器半没有自动化测试（需要真实浏览器），改动后按上表刷页人工确认

## 安装（评委一键）

```
git clone https://github.com/wwwwwww-777/fupan-plugin
dsh plugin --profile <你的profile> add <克隆到本地的路径>
```

也可以直接下载仓库 zip 解压后 add 解压目录——路径解析不依赖克隆位置（见下）。

- MCP server 路径解析顺序（v0.16 起）：`!!js ctx.get('profileContext').dir`（dsh-base 官方
  patch 同款手法，生产已验证）→ 环境变量 `DSH_PROFILE_DIR` → 开发机路径兜底。前两条都失效的
  极端情况才落到第三条——**换机器/挪 clone 位置不需要改配置**
- 两种安装形态：
  - **开发模式**（本仓日常）：profile 的 `package.json` 写 `"fupan-plugin": "link:D:/dsh/fupan-plugin"`
    生成软链接，仓库改动即时生效（改 `mcp-server.js` 这类 server 文件要重启 dsh web；改
    tools/ 下的脚本不用）
  - **正式安装**（别的机器）：`npm pack` 出 tarball 后写进 profile 依赖再装——文件是拷贝，
    不跟着仓库走，升级要重装。挪了仓库位置记得重跑 `node tools/install-schedule.js`
    （定时任务里的 digest 路径是安装时解析的绝对路径）
- 数据存储（v0.8 起）：**一份交付一个文件** `~/.dsh-fupan/reports/<yyyy-mm>/<id>.json`（纯文本 JSON，人可读；tmp+rename 原子写）。老日文件 `reports/YYYY-MM-DD.json` 仍可读，写入时惰性拆成新布局，原件移到 `reports/_legacy/`；损坏文件隔离为 `*.corrupt-<时间戳>`（原字节保留），绝不静默覆盖
- 存量迁移：`node tools/migrate-reports.js --dry-run` 先看数，再去掉 `--dry-run` 执行（幂等、可回滚：原件在 `_legacy/`）
- 卸载：`dsh plugin --profile <profile> remove fupan-plugin`

### 凭据安全（建议动作）

`github.env` 里的 `GH_TOKEN` 如果是**经典令牌**（`ghp_` 开头），它带的 `repo` scope 覆盖
**你名下全部私有仓库**的读写——不只是 fupan-data 一个。建议换成 GitHub **细粒度令牌**
（fine-grained，`github_pat_` 开头）：Settings → Developer settings → Fine-grained tokens →
Generate new token，Repository access 只勾 fupan 数据仓库，Permissions 只给 Contents 读写。
数据目录里的 token 只用于 `git push`，不需要更多权限——权限最小化的损失是零，收益是
token 泄漏时爆炸半径只有一个私有仓库。
自查：`curl -sI -H "Authorization: token <你的token>" https://api.github.com/ | grep -i scopes`
（细粒度令牌没有 X-OAuth-Scopes 头，且前缀是 `github_pat_`）。

## 使用

1. 让模型完成一次交付
2. 让它调用 `mcp__fupan__save_report` 保存复盘（工具描述自带交付纪律：何时必须保存、四问怎么填）
3. 对话头部点「复盘」→ 本对话交付实时可见（5s 轮询，仅页面可见时请求）
4. 定时日报：见下面「按时发的四条链路」——先装本地任务（一条命令），想要"关机也发"再接云端

日报三种形态（`digest/digest.js`，缺省就是分层形态）：

```bash
node digest/digest.js --date 2026-11-25 --dry-run               # 概览 + 每件一行 + 3 条关键选择
node digest/digest.js --date 2026-11-25 --dry-run --expand 5    # 关键选择多给几条（--expand 0 则不要这一段）
node digest/digest.js --date 2026-11-25 --dry-run --full        # v0.5 全量形态（每件四问全文，归档 / 人工复核用）
node digest/digest.js --max-chars 1500                          # 单条上限（默认 20000），超限先砍关键选择、再砍明细尾部并注明
```

`--dry-run` 只打印不推送；末尾一行 JSON 回报 `{count, chars, shape}`——排版改动后用 `chars` 盯篇幅，不用数行。

飞书凭据**不写进脚本**，放 `%USERPROFILE%\.dsh-fupan\feishu.env`（KEY=VALUE 每行一条；不要提交、不要截图）：

```
FEISHU_APP_ID=cli_xxxx
FEISHU_APP_SECRET=xxxx
# 可选：指定群（缺省用机器人所在的第一个群）
# FUPAN_FEISHU_CHAT_ID=oc_xxxx
```

已设置的环境变量优先于 feishu.env（本地调试可用 env 覆盖）。webhook 用户继续用 `FUPAN_WEBHOOK_URL`。

## 按时发的四条链路（ADR 0004）

「装上插件就每天 21:00 收到」不是本地计划任务能做到的——**电脑关机时没有任何 CPU 能跑那段脚本**。所以发日报由四层接力，任何一层活着都能发出去，且互不重复（照 tech-intel-agent 的实证方案）：

| 层 | 谁 | 什么时候起作用 | 准点度 |
|---|---|---|---|
| ① 主发 | cron-job.org 每天 21:00 POST GitHub workflow_dispatch | 电脑关机也发 | 分钟级 |
| ② 云端兜底 | GitHub schedule 四槽（21:00 / 21:20 / 21:45 / 22:30 北京时间） | ① 挂了时 | 可能迟到数小时 |
| ③ 本地兜底 | Windows 计划任务 FupanDigest（schtasks 每天定点，`--catch-up` 补跑错过的日子） | 云端不通时 | 开机后补 |
| ④ 去重 | 发前查群内当日卡片 + pushed/ 账本 | 永远 | — |

```bash
# 1) 本地兜底（一条命令，不需要管理员）
node tools/install-schedule.js --at 21:00

# 2) 云端：建私有仓库 + 数据目录 git 化 + 写 workflow + 代写 Actions 变量 + 推送
#    （先 --dry-run 看会写什么；--set-vars 把 feishu.env 三项写进仓库变量，不打印明文——
#     变量不脱敏，多人仓库请把 FEISHU_APP_SECRET 手工设为 secret）
node tools/setup-cloud-digest.js --dry-run
node tools/setup-cloud-digest.js --repo <你>/fupan-data --token <PAT> --create --push --set-vars

# 3) 体检：仓库 / 工作流 / 最近同步 / 本机任务一次看完
node tools/setup-cloud-digest.js --check
```

剩下只有一件事必须本人做：**cron-job.org 每天 21:00 触发**（免费账号；URL / Method / Body 在 setup 输出的清单里）。不建也能跑——靠 ② 的四槽 GitHub schedule，只是准点度降级为"通常 21 点档、偶尔迟到"。

凭据怎么落地（三处，都不进仓库、不进 git config）：
- `feishu.env`：飞书 App ID/Secret/Chat ID，发消息用
- `github.env`：`GH_TOKEN=…`，本机自动推送用（`sync.js` 读它，用 `http.extraheader` 逐次注入，token 不写进 `.git/config`）
- 仓库 Actions **变量**（不是 secrets）：`--set-vars` 代写；workflow 里写成 `${{ vars.X || secrets.X }}`，两种都能用

> 踩过的坑（这套链路在中国的常见故障）：GitHub 走 MITM 代理时，Node 默认用自带根证书 → `fetch failed`，加 `NODE_OPTIONS=--use-system-ca`（Node 22+）；git 走 schannel 会报 `revocation status is unknown`，改用 `git config --global http.sslBackend openssl` + `http.sslCAInfo=<导出的 Windows 根证书 PEM>`；`git push` 不带凭据会**静默挂起等输入用户名**，所以 `sync.js` 里所有网络类 git 命令都强制注入 header 并设 `GIT_TERMINAL_PROMPT=0`。

### 为什么本地任务也要「补发」

`--catch-up` 不看钟点、只看数据：扫最近 N 天（默认 2），有交付但没有 `pushed/<date>.json` 的就逐日补发，历史日标题带「（补发）」。21:00 关机、23:40 开机，任务照样把那天的发出去；连关三天，开机后补三条。

### 去重为什么必须查群

`pushed/` 账本随仓库同步（云端发完也回存），但两台机器拉取时机不同，光靠账本不够；发送前再查一次群内当日卡片（`im:message.history:readonly`，缺权限时降级为「仍然发送并在返回体写明原因」——宁重发不漏发）。

### 面板上的可见性

面板顶部会出现「11月27日(6)、11月28日(2) 的日报还没推送 · 现在补发」。静默的成功比明说的失败危险（同 v0.8 的「读不出来不等于当天没交付」）。

### 数据同步的边界

`save_report` 成功后 debounce 3 秒把数据目录 push 到私有仓库；`feishu.env`、日志、锁、`.sync-status.json` 一律 `.gitignore`。同步失败只写 `.sync-status.json` + stderr，**保存照样成功**——复盘数据不因网络问题丢失，云端少的那条由补发兜底。

## 兜底扫描（ADR 0002 预留的 v2）

当场生成依赖模型纪律，插件诞生之前的会话（或当场忘了存的）就是「漏网交付」——对话真实干过活，复盘却永远是空的。兜底扫描补这个缺口，三步走：

```
# 1. 扫描：遍历 DSH 会话日志（zstd 解码、真实用户轮判别、落盘/提交证据），产出判定表
node tools/scan-sessions.js --json scan.json --out scan.md
#    判定档：已有复盘 / 缺复盘·建议回填 / 结论级·待判断 / 无需复盘 / 子代理（跳过）

# 2. 撰写：按判定表读日志撰写真复盘（子代理并行），产出 manifest（JSON 数组，
#    每条含 session/date/title/stages/…，provenance 必须注明「兜底扫描回填、非当场生成」；
#    无交付的会话记 skip+理由——「要不要进复盘」本身就是扫描的产出）

# 3. 导入：走统一 save_report 路径（spawn 本仓库 mcp-server，date 参数落到交付当天）
node tools/backfill-reports.js manifest.json            # 加 --dry-run 先看
```

- 扫描器读取方法：DSH 会话是 zstd 多帧流式 JSONL，Node zlib 只解得出第一帧，扫描器一律走 `zstd` CLI（缺失才降级 zlib 并明确标注）；**解码 zstd 需要 Node ≥22.15（内置）或 PATH 上有 zstd CLI**，更老的 Node 只能读单帧或直接标 decode-fail；run_code 脚本内的 `writeFileSync`/`mkdirSync` 也计入落盘证据
- 导入器不复制 hash/校验逻辑——同内容幂等（duplicate），旧八阶段键原样保留并警告
- 实际效果（2026-11-26 首跑）：142 个用户对话 → 63 建议回填 + 43 待判断 + 29 无需 + 3 已有，回填细节见当日复盘

## 测试

十条缝 328 个断言全绿（node ≥22.15 全量；node 18/20 上 seam-f 明确 SKIP 后为 308）（真实子进程 + 真实 stub HTTP 接收器，非内存 mock；seam-e 为假 ModuleLoader/假 react 冒烟；seam-f 为临时会话目录 fixture，含双帧 zstd 走 CLI 回退路径；seam-h 用真实 bare 仓库验证推送与凭据不外泄）：

```
npm test
```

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

## v0.14.0 变更（规则收成一张表、记录有契约、调度器跨平台）

v0.13 修的是「出错时会怎样」，这一版修的是「越改越难改」：

| 问题 | 事实 | 现在 |
|---|---|---|
| 同一件事两份实现 | 判分在 `quality.js`、告警在 `mcp-server.js`；why 的正则两处不一致 | `server/rules.js` 一张表：`id` + 维度 + 扣分 + 判定；`quality.js` 退化成转发；`lintReport` 正文 3.7K 字符换成一行 |
| 测试断言中文文案 | 改一个词就挂一批断言 | 违规项带机器名（`pivot.missing`），测试断言 id |
| 记录没有契约版本 | 137 份字段各不相同，升级只能猜 | `writeDelivery` 自动盖 `schema`；读到旧的就地升级（幂等，只加字段，只读环境也不影响读） |
| 体检靠猜 | 凭据/同步/云端/残留锁要翻五个地方 | `node tools/doctor.js`：18 项，硬问题退出码 1，`--json` 可入 CI |
| 只能装 Windows | `.ps1` + `conhost.exe --headless` | `node tools/install-schedule.js`：Windows schtasks / macOS launchd / Linux crontab，纯函数可测、重复安装幂等 |
| 半份日报卡死 | marker `sent` 非空就当已推送，剩下的分片永不补 | marker 增加 `complete`；续发跳过已发分片、跳过群内去重；返回 `sentChunks` / `partial` / `resumed` |
| 面板每几秒重解析 137 份 JSON | 纯浪费 | 按 `mtime+size` 缓存解析结果，写/删即失效 |

新增 **缝 J**（27 断言）：规则 id 唯一、满分样例仍 100、`scoreOnly` 不进保存告警、体检项与硬问题退出码、三种平台生成物（含 crontab 幂等）。

断言总数 **321**（A 89 / A-LIST 10 / C 21 / D 18 / E 15 / F 20 / G 20 / H 24 / I 19 / J 29 / B 56）。

**本机已实装**：`FupanDigest` 换成每天 21:00 跑 `~/.dsh-fupan/fupan-digest.cmd`（`schtasks /Query` 显示 Next Run 21:00，实跑退出码 0）。
**云端已同步**：`version.js` 一起 vendored 进 `.digest/server/`，`workflow_dispatch` 实测 `completed success`。

**生效方式**：MCP 子进程与面板宿主都改了（storage 盖章/升级、规则表），重启 `dsh web` 后生效。ADR 见 `docs/adr/0008-single-rule-source-and-portability.md`。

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



