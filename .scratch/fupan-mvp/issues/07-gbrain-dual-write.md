# 07 — gbrain 双写约定验证

**What to build:** 模型侧约定生效——保存复盘后模型顺手把同一份复盘 capture 到 gbrain（带出处）；gbrain 缺席时静默降级不报错。

**Blocked by:** 02 — bundle 安装

**Status:** ready-for-agent

- [ ] 有 gbrain 的会话中，复盘保存后出现对应 gbrain 页面（带出处）
- [ ] capture 内容与本地存储的报告一致（抽样比对）
- [ ] gbrain 不可用时流程不报错、不阻断（降级验证）
