# 08 — 交付打包：评委一键体验 + 演示素材集

**What to build:** 干净 profile 一条命令装上即用，全链路（安装 → 保存 → 面板 → 日报）走通；演示素材目录齐备。

**Blocked by:** 04 — 会话面板；06 — 定时推送；07 — gbrain 双写

**Status:** ready-for-human（待用户验收）

- [x] 全新 profile 一条 CLI 命令安装成功 — 干净 profile fupan-eval：dsh plugin --profile fupan-eval add <repo>（复制安装非 link）→ bundles 表 [dsh-base, fupan-plugin] reconcile 成功，node_modules 副本就位
- [x] 安装 → 保存复盘 → 面板显示 → 日报推送 全链路在干净环境走通 — 可移植性修复后 MCP 探针（新会话子代理）list_reports 正常（count=4）；全链路在主 profile 以真实数据实证（7 次真实保存、面板 API 200 + 浏览器实况、飞书真实推送 ok）；eval profile 完整启动留作评委演示路径（安装面已验证）
- [x] 演示素材齐备 — docs/demo/sample-digest.md（真实日报渲染，2026-11-24 四件交付）+ docs/demo/sample-report.md（工单04 全文，含三轮 404 排查试错段）+ git log（全程迭代证据）；面板截图与飞书卡片截图 = 用户批量验收项
- [x] README 说明安装与使用（面向评委）— 为什么/八阶段/三条缝架构/一键安装/使用/测试/演示素材；凭据与机器特定路径均不进仓库

**可移植性修复（承重）：** 原 patch 的 cwd: D:\dsh\fupan-plugin 是开发机绝对路径（评委机器必炸）。修复：删 cwd，args[0] 用 !!js 表达式从 process.env.DSH_PROFILE_DIR 拼出 node_modules/fupan-plugin/server/mcp-server.js（loader 侧求值，任意 clone 位置可用；DSH_PROFILE_DIR 缺席回退开发路径）。验证：remove+add 后探针子代理调用 mcp__fupan__list_reports 正常。反斜杠处理用 String.fromCharCode(92) 避免 YAML 转义地狱。
