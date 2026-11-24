# 05 — 日报脚本：模板渲染 + POST + 缝 B 测试

**What to build:** 给定日期读存储 → 模板渲染摘要（交付清单 + 方法论聚类）→ POST 飞书 webhook。脚本可独立运行，不调用任何 LLM。

**Blocked by:** 01 — MCP server 核心

**Status:** ready-for-human（待用户验收）

- [x] 样本数据渲染出正确摘要：每件交付（目标一句话 + 怎么做三行 + 关键决策一条）— 目标=title；做法=execution 首三行（回退 investigation，单行截断 60 字）；决策=decision 首行；无该段则优雅省略
- [x] 方法论聚类按标签共现分组列出 — 一件交付出现于其每个标签组（共现可见），组按成员数降序，无标签归「未归类」
- [x] POST payload 为飞书 webhook 消息格式 — msg_type markdown + content.markdown.content（照抄 tech-intel pusher 格式，成功判据 code===0，可选 secret 签名，失败重试一次）
- [x] 当日无交付 → 静默不推送 — 退出 0，输出 {posted:false, reason:'no-deliveries'}
- [x] 缝 B 测试（本地 stub webhook 接收器）全部通过 — 6/6：推送一次/格式/摘要结构/聚类共现/静默/dry-run/不可达失败退出
