# Changelog

本文件按交付记录变更；更早的逐缝变更日志见 README「变更日志」章节。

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
