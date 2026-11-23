# 05 — 日报脚本：模板渲染 + POST + 缝 B 测试

**What to build:** 给定日期读存储 → 模板渲染摘要（交付清单 + 方法论聚类）→ POST 飞书 webhook。脚本可独立运行，不调用任何 LLM。

**Blocked by:** 01 — MCP server 核心

**Status:** ready-for-agent

- [ ] 样本数据渲染出正确摘要：每件交付（目标一句话 + 怎么做三行 + 关键决策一条）
- [ ] 方法论聚类按标签共现分组列出
- [ ] POST payload 为飞书 webhook 消息格式
- [ ] 当日无交付 → 静默不推送
- [ ] 缝 B 测试（本地 stub webhook 接收器）全部通过
