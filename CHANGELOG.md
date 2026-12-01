# Changelog

本文件按交付记录变更；更早的逐缝变更日志见 README「变更日志」章节。

## v0.14.0（2026-12）

- 新增：日报账本（`complete` 半份标记）、八维质量分（`server/rules.js`）、`evidence` 凭据段、`reject_report` 打回闭环、`tools/doctor.js` 体检、`tools/install-schedule.js` 跨平台定时任务、云端 setup 工具。
- 修复：日报聚合与面板时间列统一 `occurred_at` 优先；面板读取 `truncated/total` 并提示截断；复制 Markdown 补齐 pivot/insight；`--full` 归档补 `evidence` 与质量分；`--catch-up-days` 语义修正；`save_report` 覆写保留未显式提供的字段、按 id 定日期（跨日覆盖不再变新增）；`list_reports` 回 `total/truncated`；畸形 JSON 回 `-32700`；`reject_report` 走日锁；`check.js` 区分「无法启动 node」与语法错误；退出同步有总预算。
- 修复（CI/环境）：`seam-f` 在无内置 zstd 的 Node 上明确 SKIP（zstd 是 Node ≥22.15 才有），CI 矩阵补 node 22；`doctor` 增报 `runtime.zstd` 能力。
- 修复（同步）：云端日报 workflow 先推 `main` 时，本机 push 被 non-fast-forward 拒绝后自动 `pull --rebase` 再重试。
- 工具错误返回带稳定 `code`（VALIDATION / ID_FORMAT / ID_NOT_FOUND / READ_FAILED / WRITE_FAILED / UNKNOWN_TOOL / INTERNAL），测试优先断言 code。
- 说明：v0.6–v0.13 的演化历史在 README 变更日志；本版在远端 `fupan-data` 的 `plugin` 分支上以单一提交收口（无法 bisect 中间步骤）。
