# 07 — gbrain 双写约定验证

**What to build:** 模型侧约定生效——保存复盘后模型顺手把同一份复盘 capture 到 gbrain（带出处）；gbrain 缺席时静默降级不报错。

**Blocked by:** 02 — bundle 安装

**Status:** ready-for-human（待用户验收）

- [x] 有 gbrain 的会话中，复盘保存后出现对应 gbrain 页面（带出处）— 复盘#5 双写：mcp__fupan__save_report id 2026-11-24_e2a7ea55b46e93f5 + mcp__gbrain__capture slug inbox/fupan-2026-11-24-gongdan05，state=committed、chunks=3、revision d4da9c75、persistence=database
- [x] capture 内容与本地存储的报告一致（抽样比对）— 独立读回验证：get_page → JSON.parse(gp.content[0].text) → page；compiled_truth 含标题（日报脚本与缝B）、出处（工单05 交付会话）、试错段文本（断言里的数字），与本地存储逐项匹配
- [x] gbrain 不可用时流程不报错、不阻断（降级验证）— 结构性降级：fupan MCP server 零依赖 gbrain（双写是模型侧约定，工具描述指示「capture 可用则顺手、不可用则跳过」）；实证 = 复盘#2/#3/#4 保存时均未执行 capture，save_report 零错误零阻断

**验证方法记录：** MCP 工具结果为 {content:[{type:'text',text:'...'}]} 包装——先取 content[0].text 再 JSON.parse 得 page 对象。
