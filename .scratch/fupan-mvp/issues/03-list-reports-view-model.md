# 03 — list_reports + 会话面板视图模型

**What to build:** 查询闭环。按日期区间/会话标识查询复盘，返回报告与面板就绪的视图模型（分组、排序、承重段标记）。协议级查询测试 + 视图模型纯函数测试双绿。

**Blocked by:** 01 — MCP server 核心

**Status:** ready-for-human（待用户验收）

- [x] initialize → tools/list 列出查询工具 — save_report 与 list_reports 并列
- [x] 按日期区间过滤正确；按会话过滤正确；空结果优雅返回 — 含跨日历史种子直写文件的区间验证，SEAM A(list) 8/8
- [x] 视图模型字段完整：交付标题、时间、承重段标记、方法论标签 — item 另含 session 与内嵌完整 report（面板展开免二次调用），SEAM C 8 PASS
- [x] 缝 A 查询测试 + 缝 C 视图模型纯函数测试全部通过 — A 8/8 + A(list) 8/8 + C 8；保存闭环（工单01）回归无破坏
