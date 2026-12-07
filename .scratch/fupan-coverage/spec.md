# fupan v0.19：交付对账（coverage reconciliation）

Status: draft · 待评审（先设计，不动代码）
Related: ADR 0002（对话内生成）、ADR 0003（交付是记账单位）、issue tracker 约定

## 一句话

给复盘补一个**不可绕过的决策点**：每天对账「有过交付迹象的（会话, 北京日）」，既没有复盘也没有显式跳过的，第二天在飞书问一次；跳过必须留理由，补录走既有的 `save_report`（source=backfill）。

## 背景：不是偶发，是结构缺口

- **12-06 有真实交付，却 0 条复盘。** 当天三个仓库都有提交：tech-intel `23c0336` 21:10 / `419fc13` 20:40 / `17a63c9` 19:34；chatdocs `5c03831`、`832a760` 21:10；fupan `d268098`、`9c9fd32` 21:10 / `8bc59b3` 17:27 / `bf5510f` 17:07 / `fba0820` 17:04。
- 当天主会话（`session-e72764bc…`，标题「dsh目录下的tech-intel和fupan和chat」）**12-06 有 19 轮用户、649 次工具、17 次含 `git commit` 的调用、0 次 `save_report`**。这场会话实际跨 12-05→12-07（事件数 1014 / 5485 / 2002），12-07 才补了 2 份复盘。
- 12-06 还有两场会话：软创分析（`session-a443a2fe…`，699 事件、9 轮、31,899 字结论、0 提交、0 复盘）和一场 side 提问（`session-d03bd5d2…`，parent 指向主会话，17 次含 commit 调用）。逐条解码确认：两场都没有 `save_report` 调度。
- 12-05、12-06 的日报都是 `no-deliveries`；最后一期发出的是 12-04。发送端没有故障，是**上游没喂进来，而且没人核对**。

### 已确认的检测器缺陷

`tools/scan-sessions.js:139` 只统计 `type === 'tool/call'` 的 `mcp__fupan__save_report`。DSH 实际把 MCP 调用记成 `tool/ptc-dispatch` / `tool/ptc-dispatch-start`，所以 `fupanSaves` 对**所有**会话恒为 0（包括今天真正写过复盘的会话）。verdict 用的是报告索引 `reportIds`，所以漏归档判定没被它带偏；但「已保存」这个仪表是坏的。

### 派生出两个更靠下的问题

1. **会话跨天**。主会话 12-06 一天 5485 个事件，按整场会话判「有没有复盘」没有意义。
2. **归日方式错**。扫描器用 `lastTime` 归日：软创会话 12-06 有 699 个事件，12-07 只多了一条挂起标签页的 runtime-context，就被算到 12-07。报告又只按 `session` 判覆盖，一份 12-07 的复盘会把整场会话的历史都标成已覆盖。

## 根因

- ADR 0002 选了「对话内生成」，代价写得很清楚：**依赖模型纪律**。但纪律没有配套的核对机制，只有一个手工跑的 `scan-sessions`。
- 系统里**不存在「无报告」与「不需要报告」的区分**：没有决策记录，沉默既可能是判断，也可能是遗忘。
- 检测器没有接进任何例行流程（不自动跑、不提醒、不阻断），而且计数是坏的。

## 目标

1. 每个「有交付迹象的 (会话, 交付日)」留下一个终态：**covered**（有复盘）、**skipped**（用户显式跳过并给理由），或**到期自动过期**（不写、不入档）。后两者都不产生复盘。
2. 空的交付日不再无声过去：日报没有内容但存在候选时，给一条可行动提醒。
3. 不改日报语义、不自动写复盘、不把半成品灌进档案。
4. 全离线、幂等、只增不毁；数据仓库多出的只有决策文件。
5. **用户不逐条确认**：提醒只给建议，不回复即按过期处理；默认方向永远是不入库。

## 非目标

- 不自动生成四问、不自动入库、不自动发补录。
- 不做后台 LLM 全量蒸馏（ADR 0002 不推翻）。
- v1 不做面板写入、不解析飞书回复（用户回对话里说「补录/跳过」即可）。
- 不追溯 2026-12-04 之前的历史（coverage start 之前的会话一律 `quiet`）。
- 不合并同题报告（`audit-duplicates` 的职责）。

## 设计总览

```
DSH 会话日志 ──► 活动提取（按事件 time 分桶到北京日）
                     │
                     ├─► 候选判定（Tier A / Tier B）
                     │
报告库（storage）──► 覆盖判定（session + occurred_at 日，±1 天容差）
决策库（decisions）─► 跳过判定
                     │
                     ▼
              pending 列表（(session, day)）
                     │
        ┌────────────┴─────────────┐
        ▼                          ▼
 每日提醒（飞书，最多 1 条）    MCP：list_pending / record_skip
        │                          │
        └────► 用户「补录」──► save_report(source=backfill) ──► covered
```

## 核心概念

### 交付日（delivery day）

北京时区自然日。按**事件自己的 `time`** 分桶，不看 `lastTime`。会话跨天就产生多个桶；挂起标签页的 runtime-context 事件不构成活动（只算噪音，见候选规则）。

### 覆盖键

`(session, day)`。子会话（`origin=subagent`、`delegationDepth>0`）的桶并回 `parentSession` 的同日桶，不单独产生候选；父会话当天无活动时，子会话活动单独挂到父会话名下（标记 `viaChild`）。

### 状态机

```
quiet ──(有信号)──► candidate ──(有报告)──► covered
                        │
                        ├──(用户跳过)──► skipped
                        ├──(超过 14 天)──► expired（不再提醒，不写盘）
                        └──(无法解码)──► undecodable（只告警，不算 pending）
```

- `pending` = candidate 且非 covered / skipped / expired。
- `covered` 由报告库派生，**不落决策文件**（避免双写不一致）。
- `expired` 是派生状态：超过 `EXPIRY_DAYS` 的 pending 不再打扰，也不补写数据。

### 报告如何算覆盖

`report.session === session`，且报告日期（`occurred_at` → `date` → `created_at` 依次回退，北京日）**同日**算覆盖。±1 天只用于「23:50 交付、00:10 落盘」的午夜缝：必须没有 `occurred_at`，且 `created_at` 的北京时刻在凌晨 3 点前；报告晚一天但 `occurred_at` 在白天不算。否则 12-07 的报告会把 12-06 的真实漏网吞掉（实测主会话 12-06 有 20 次 commit）。**回填必须传 `occurred_at`，否则按写入日算。**

## 活动提取

新增 `lib/session-activity.js`（纯函数，CLI 和测试共用）：

输入：解码后的 JSONL 行；输出按日桶：

```
{
  session, parentSession, origin, delegationDepth, cwd, title,
  day, from, to,
  userTurns, toolCalls, assistantTextChars,
  gitCommitCalls, workspaceChanges, fileMutations,
  saveDispatches, saveOks,
  viaChild
}
```

- `gitCommitCalls`：`tool/call` 或 `tool/ptc-dispatch` 的 arguments 里匹配 `/git\s+commit/`（沿用现有口径；只数调用，不数真实提交）。
- `fileMutations`：`write` / `edit` / `str_replace_editor` 的 tool 调用；`ops_bash` 里带 `>`、`tee`、`mv`、`cp` 的**不计**（误报太高）。
- `workspaceChanges`：`workspace/changes` 事件数（DSH 自己记录的文件变更）；如实测语义不符再降级为辅助信号。
- `saveDispatches / saveOks`：`tool/ptc-dispatch-start` 名字为 `mcp__fupan__save_report`；`saveOks` 由随后 `tool/result` 内容含 `"ok":true` 判定。**覆盖判定不用它**，只用于诊断和 `scan-sessions` 展示。
- `title`：该桶最后一条 `session/title`；没有则取会话标题。

解码失败（zstd 缺失、末行截断、多帧）→ 该会话 `undecodable`，doctor 报警，**不产生 pending**，避免把读不到当成漏归档。

## 候选规则（确定性，可测试）

- **Tier A（硬信号）**：`gitCommitCalls ≥ 1`，且 `userTurns ≥ 1`。**只认 commit**：真实数据里文件写入几乎每个干活的会话都有（12-03 一天 13 个会话有写入），拿它当 A 会让提醒天天出现；commit 是不可逆的交付锚点。文件写入/workspace changes 只作为 Tier B 的辅助证据，不单独升级。
- **Tier B（结论型）**：`assistantTextChars ≥ 3000` 且 `userTurns ≥ 2` 且 `toolCalls ≥ 10`。
- 其余 `quiet`。`delegationDepth > 0` 的会话先并回父会话，再判定。

校准（用 12-05～12-07 实测）：

| 桶 | 信号 | 判定 |
|---|---|---|
| 主会话 12-06 | 19 轮、649 工具、20 commit、0 报告 | Tier A，应提醒 |
| 软创 12-06 | 9 轮、58 工具、31,899 字、0 提交 | Tier B，应提醒 |
| 主会话 12-07 | 10 轮、239 工具、10 commit、2 报告 | 有报告；若仍有未覆盖交付，Tier A 提醒 |
| 主会话 12-05 | 7 轮、111 工具、0 提交、15,358 字 | Tier B，空日提醒 |

已知代价：Tier B 会把「读一读、给个长回答」判成候选。用**提醒策略**降噪（见下），不提高阈值——用户「看一眼或不理它」的成本，低于漏掉一次真交付。

## 提醒策略（防噪音，今天的问题正是空日无声）

每日对账（本地，**21:00** 与日报同一调度批次，日报发完接着跑）对**昨天** D-1 判定，只有两种情形发消息，每天最多一条：

1. **空日**：D-1 报告数 = 0 且存在候选 → 提醒（12-06 正属于此类）。
2. **硬信号未归档**：D-1 存在 Tier A 且未 covered → 提醒（即使当天有别的复盘）。

Tier B 在 D-1 有报告时不提醒（避免每天 3 条「看项目」的噪音）；它们留在 `list_pending` 里，需要时可查。

消息内容（≤3 条，只含标题截断，不含正文）：

> 🗂 12-06 没有复盘，但检测到 2 处交付迹象：
> · 主会话（19 轮 / 17 次提交）
> · 你看一下D:\dsh\软创这个项目（9 轮，结论 3.2 万字）
> 回复「补录 12-06」我来起草；不回也行，14 天后自动过期，不会写进复盘。

### 默认不打扰（不回复 = 不处理）

提醒是**提示 + 建议**，不是问卷：

- 不回复不产生任何记录，候选 14 天后自动过期，不入档、不进日报；
- 提醒里会带 agent 的判断（「建议跳过：调研讨论，没有可验收变更」），用户回「可以」才写 skip；不回就连 skip 也不写；
- 一条回复可批量处理多天，例如「12-06 补录，12-05 和 12-07 跳过」；
- 用户明确说「以后别提醒」→ 关闭推送开关，候选只在 doctor / `list_pending` 里可见。

每天写 `coverage-pushed/<date>.json` 标记，重跑不重发（沿用 digest 的 marker 手法）。云端 Actions 不跑对账（没有会话目录），不会误发。

## 决策存储

`decisions/<yyyy-mm>/<session>__<day>.json`，一条跳过一个文件（并发安全、同步无共享索引冲突）：

```json
{
  "schema": 1,
  "session": "session-…",
  "day": "2026-12-06",
  "status": "skipped",
  "reason": "是调研讨论，没有可验收的变更",
  "decided_by": "user",
  "decided_at": "2026-12-07T21:00:00+08:00",
  "history": []
}
```

- 只存 `skipped`；重开同一键时追加 `history` 并更新 `status`（数据只增不毁）。
- **无人回应不写决策文件**：候选靠过期收尾，不需要用户逐条点「跳过」。
- 原子写：临时文件 + rename；目录按月，与报告布局一致。
- 理由必填（≤200 字），空理由拒绝——「跳过」本身也是判断，要能回看。
- `reason` 会随数据仓库同步到 GitHub 私有仓，写入时提示用户不要放敏感信息。

## 接口

- `lib/session-activity.js`：`scanText(text)` → `{totals, days, meta}`、`classifyBucket(bucket, meta, cfg)`（阶段 0 实现）。
- `server/coverage.js`：`rollupBuckets(buckets, cfg)`、`buildCoverage({buckets, reports, decisions, undecodable, now, sinceDay, cfg})` → `{pending, covered, skipped, expired, undecodable}`、`loadDecisions(dataDir)`、`decisionPath(dataDir, session, day)`。
- `server/notify-policy.js`：`decideCoverage({targetDay, pending, reportCount, alreadyPushed})` → `{send, reason, items, text}`。
- `tools/daily-coverage.js`：`runCoverage({dataDir, sessionsDir, date, now, dryRun, send})`；默认 dry-run，发送成功才写 marker。
- `tools/reconcile-coverage.js`：`--sessions-dir`、`--data-dir`、`--since 14d`、`--json`、`--notify`、`--dry-run`；有 pending 时退出码 2（供调度器判断）。
- `tools/scan-sessions.js`：改用 lib；修 `fupanSaves`；输出增 `days[]`（每桶信号），保留旧字段兼容。
- MCP 新工具：`list_pending({days=14})`、`record_skip({session, day, reason})`。工具描述里写明「仅在用户明确说跳过时调用」。
- `tools/daily-coverage.js`：调度入口（对账 + 提醒），与 digest 分开，云端不跑；`install-schedule` 增加这一条，doctor 检查它存在且最近运行。
- doctor：新增 `capture.pending`（数量 + 最老日期）与 `capture.undecodable`，只报 warn；**只读 `coverage-last.json`，不重扫会话**（183 场太慢）。状态文件由阶段 3 的每日对账写入；没跑过时两项都是 info。

## 补录流程（复用既有路径）

1. 提醒或用户主动说「补录 12-06」。
2. Agent 调 `list_pending`，按 `(session, day)` 取桶。
3. 从桶里取素材：`title`、首条用户消息、最后一段助手结论尾部、git commit 列表；只生成 **title + summary**（backfill 规范），不写四问散文，不编造数字。
4. 用户确认后 `save_report({ date: D, occurred_at, session, source: "backfill", title, summary, provenance })`。
5. 报告落库即 covered；pending 自动消失，无需改决策文件。

## 隐私

- 提醒只含标题（截断 40 字）、轮次、提交次数；不含消息正文、命令、路径细节。
- 会话文件只读、不复制进数据仓库；草稿在内存/本地生成，确认前不落盘。
- 跳过理由会同步到私有 GitHub 仓；文案里明确提示。

## 失败模式

| 情形 | 行为 |
|---|---|
| zstd 缺失/截断/多帧 | `undecodable`，doctor 报警，不产生 pending |
| 会话被清理、旧 pending 无法解释 | 14 天后 `expired`，不再提醒；决策文件仍保留 |
| 挂起标签页更新 `lastTime` | 不影响（按事件 time 分桶） |
| 会话恢复、并发追加 | 逐行解析，坏行跳过；同一桶多次读取取并集 |
| 报告 `occurred_at` 偏移 | ±1 天容差；回填强制传真实日期 |
| 子会话 parent 链断裂 | 当独立会话处理，并在 doctor 提示 |
| 数据仓库同步冲突 | 一决策一文件，无共享索引；冲突概率低 |
| 同一天重复运行 | marker + 幂等；已 decided 的不再进 pending |
| 云端无会话目录 | 不跑对账，不发提醒 |
| 用户不回应 | 14 天后过期，不无限 nag |

## 兼容与迁移

- 报告存储、日报、面板读取都不改。新目录 `decisions/`、`coverage-pushed/` 由数据仓库同步，旧版本插件忽略未知目录。
- 存量报告不需要迁移；coverage 只回看最近 `--since`，默认 14 天。
- coverage start 之前（2026-12-04 之前）的会话一律 quiet，避免一次生成几百条历史 pending。
- 上线后先跑 `reconcile-coverage --since 7d --dry-run --json` 人工核对 12-05～12-07 的桶，再开提醒。

## 测试计划（每条都要在旧代码上先红）

seams 编号续在现有 11 条之后：

- **seam-k 活动分桶**：同一会话跨两天的事件 → 两个桶；12-07 只有 1 条 runtime-context 不改变 12-06 桶；未知 `time` 行跳过。
- **seam-l 保存计数**：fixture 含 `tool/ptc-dispatch(-start)` + `tool/result {"ok":true}` → `saveOks=1`；旧实现按 `tool/call` 数得 0（回归）。
- **seam-m 候选边界**：Tier A 三个信号各一例；Tier B 卡在 2999/3000 字、1/2 轮、9/10 工具；纯 runtime-context 会话 quiet。
- **seam-n 覆盖判定**：同日报告 covered；±1 天容差；子会话报告覆盖父会话同日；跨日不误覆盖；无 `occurred_at` 用 `date`。
- **seam-o 决策库**：原子写；重开追加 history；空理由拒绝；损坏文件按 undecodable 处理不崩。
- **seam-p CLI/退出码**：pending 时 exit 2，全清 exit 0，`--dry-run` 不写文件；JSON 形状稳定。
- **seam-q 提醒**：空日发、有报告的 Tier B 不发、有报告的 Tier A 发、每天最多一条、marker 幂等、云端开关关闭。
- **seam-r E2E**：`record_skip` 后 pending 消失；`save_report(source=backfill, occurred_at)` 后 pending 消失；重复调用幂等。
- 真实数据核对：183 场会话上跑 dry-run，人工检查 12-05/12-06/12-07 三天的桶与判定。

## 分阶段落地

| 阶段 | 内容 | 预估 | 风险 |
|---|---|---|---|
| 0 | 修 `scan-sessions` 计数 + 抽 `session-activity` 分桶 + seam-k/l | 0.5d | 低，纯读 |
| 1 | `server/coverage` + `reconcile-coverage` CLI + doctor + seam-m/n/p | 1d | 低，不改写路径 |
| 2 | `decisions` 存储 + `record_skip` / `list_pending` + seam-o/r | 0.5d | 中，新增 MCP 工具与数据目录 |
| 3 | `daily-coverage` + 调度 + 飞书提醒 + seam-q | 0.5d | 中，会真的发消息（先 --dry-run 一周） |

| 4 | 面板「待归档」视图 / 会话内提醒（若 DSH 有会话结束钩子） | 待评估 | 高，跨宿主 |

进度：阶段 0 已提交（709b800），阶段 1 已实现（coverage.js + reconcile-coverage.js + doctor 21 项 + seam-m/n/p），阶段 2 已实现（decisions.js + list_pending/record_skip + seam-o/r），阶段 3 已实现 dry-run（daily-coverage.js + notify-policy.js + feishu.js + seam-q）；真发需 `--coverage-send` 重装任务，观察一周后再开。

阶段 0～2 全部只读或只增，不影响现有日报；阶段 3 默认 `--dry-run` 观察一周再开真发（21:00 批次里只写日志和 marker，不发飞书）。

## 已定默认（不改就说「按默认」）

- 提醒时间：**21:00**，与日报同一个调度批次（digest 跑完接着对账），飞书同一个群；每天最多一条。
- Tier B 仅「当天 0 份复盘」时提醒；有复盘的日子只留 `list_pending`，不打扰。
- 跳过粒度 `(session, day)`；同一天多次交付由一个跳过覆盖（v1 接受）。
- 未决候选 14 天自动过期，不再提醒。
- 补录：只在用户说「补录」后起草 title+summary，确认才写；不自动发。
- 数据仓库新增 `decisions/`、`coverage-pushed/` 两个目录（私有仓）。

## 决策记录

- 选「对账 + 决策账本」而不是「自动存全部会话」：自动存会灌水日报、违反「一次交付一份」，且四问需要判断；缺的是决策点，不是生成器。
- 选 `(session, day)` 而不是 `session`：实测主会话跨 12-05～12-07，按场判必然错。
- 选「只存 skip、covered 派生」而不是双向记账：单一真源是报告库，避免两处状态漂移。
- 选「每日一次提醒」而不是面板队列/实时阻断：v1 成本最低，人已经在飞书看日报；阻断会干扰正常编码。
- 选「Tier A 必提醒、Tier B 只空日提醒」而不是统一阈值：用发送策略控制噪音，不牺牲漏归档召回。
- 选「云端不跑对账」：云端没有会话日志，跑只会误报。
- 选「不回复即过期」而不是「必须逐条确认」：把核对成本转成每日问卷，两周后必然被无视；默认方向是不入库，只有用户想捞回来才动手。
