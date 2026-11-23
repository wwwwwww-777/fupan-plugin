# 01 — MCP server 核心：save_report + 按日存储 + 缝 A 测试

**What to build:** 零依赖 stdio MCP server 的保存闭环。外部 JSON-RPC 客户端可与它握手、保存一份合法复盘报告（八阶段按实际承重填写、带出处），报告以明文 JSON 按日期落盘；非法提交被拒、重复提交幂等。工具描述承载"交付完成必须写复盘"纪律与 gbrain capture 约定。

**Blocked by:** None — can start immediately

**Status:** ready-for-human（待用户验收）

- [x] 真实子进程完成 initialize 握手与 tools/list，列出保存工具
- [x] 合法报告（标题 + 至少一段八阶段内容 + 出处）保存成功，按日期落盘且内容完整
- [x] 缺标题、零阶段内容、或无出处的提交被拒绝并返回可读错误
- [x] 同内容重复提交幂等（返回同一标识，不产生重复条目）
- [x] 工具描述包含交付纪律与 gbrain capture 约定文案
- [x] 缝 A 协议级测试（spawn 真实 server 子进程）全部通过 — SEAM A: 8/8 PASS
