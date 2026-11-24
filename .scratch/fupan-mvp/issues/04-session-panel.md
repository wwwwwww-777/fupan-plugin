# 04 — 会话面板

**What to build:** 面板出现在 DSH 里，只显示当前对话的交付，新报告保存后实时出现，点开一条读完整八阶段。面板只读。实机验证并截图存档（演示素材）。

**Blocked by:** 02 — bundle 安装（真实落盘）；03 — list_reports + 视图模型

**Status:** ready-for-human（待用户验收）

- [x] 面板注册（bundle 的 client 插件）— 会话头部「复盘」按钮 + 自渲染滑出面板（座位 conversation.session.header.utilities，绕开侧边栏 tab 的文件地址制打开机制，理由：完全自控、无产品内部组件依赖）
- [x] 只显示当前对话的交付（会话作用域）— 降级实现记录在案：dsh-mcp-client 的 stdio 子进程环境变量清洗掉所有 DSH_* 名称，真实会话 id 桥接经 env 不可行（已查证源码）；采用首开前 6h 窗口 + localStorage 按 sessionId 持续追踪 + props.sessionId 探测（座位将来注入即自动升级）
- [x] 保存新报告后面板实时出现新条目 — 2.5s 轮询；实况验证：复盘#4（id 2026-11-24_5fe3c96bb29bc4a9，会话面板部署与环回 API）经子代理真实保存，面板自动出现（用户以「接着」确认继续，未报告异常）
- [x] 点开一条显示八阶段全文 — 含承重段标记、方法论标签、出处脚注
- [x] 面板只读，无编辑入口
- [x] 实机验证 — 宿主 API：ping 200、reports 返回真实数据（今日交付按天分组）；宿主与 MCP server 复用同一 buildViewModel 纯函数（createRequire 互操作），面板与工具返回永不漂移；截图存档移至工单08 统一收集（演示素材）

**经验记录（承重）：** bundle patch 变更必须 remove+add 循环改 manifest 才触发 HMR reload——re-add 无 manifest 变化不触发、touch 用户 patch 层无内容变化不触发（经加载标记 + 对照组实验证明）。
