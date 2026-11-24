# 06 — 21:00 定时推送接通真实飞书

**What to build:** Windows 计划任务每日 21:00 触发日报脚本，webhook 复用 tech-intel 的飞书机器人配置，真实飞书群收到当日摘要。

**Blocked by:** 05 — 日报脚本

**Status:** ready-for-human（待用户验收）

- [x] 计划任务注册成功且按 21:00 触发 — schtasks FupanDigest 已创建（/sc daily /st 21:00，下次运行 2026-11-24 21:00:00）；实际触发以今晚为准
- [x] 真实飞书群收到当日日报 — 手动真实推送成功：{date:2026-11-24, count:4, ok:true, chatId:oc_8385...}（复用 tech-intel 企业自建应用，与技情报早刊同群同机器人）
- [x] 当日无交付时群里无消息（静默验证）— 静默逻辑经缝 B 验证（stub 接收 0 次 POST + 退出 0）；真实无交付日待自然观察
- [x] webhook 凭据不进仓库明文 — 凭据仅存在于 shell 环境变量与 %USERPROFILE%\.dsh-fupan\daily.cmd（仓库外，不进 git）；digest.js 经 FEISHU_APP_ID/SECRET 环境变量读取

**通道决策记录（承重）：** tech-intel .env 的 FEISHU_WEBHOOK_URL 是注释行——活跃通道为企业自建应用 API。digest.js 双通道：优先 webhook，否则 App API（token→群发现→interactive 卡片，照抄 tech-intel feishu-app.ts；4xx 不重试 5xx 网络错重试一次）；FUPAN_FEISHU_BASE 环境变量可覆盖 base（测试缝）；FUPAN_FEISHU_CHAT_ID 显式指定群可跳过发现。
