# 02 — bundle 化 + CLI 安装 + 真实会话首次复盘

**What to build:** 插件以配置型 bundle 一条 CLI 命令装进运行中的 web profile（宿主侧 HMR 生效免重启）；真实 DSH 会话中模型能发现并调用保存工具，第一份真实复盘落盘——自指演示素材从这一天开始积累。实现期确定会话标识的注入方式（模型传标记 / 宿主注入），不可行则记录降级方案。

**Blocked by:** 01 — MCP server 核心

**Status:** ready-for-human（待用户验收）

- [x] 一条 CLI 命令安装成功，无需重启宿主（配置级 HMR 生效）— `dsh plugin --profile web add link:D:/dsh/fupan-plugin`，bundles 表追加 fupan-plugin（第12项）
- [x] 安装后新会话中模型可发现并调用保存工具 — 子代理 214f9f12 新会话发现 mcp__fupan__save_report（与 mcp__gbrain__* 并存）并成功调用
- [x] 真实会话产出第一份复盘，数据目录出现当日文件 — id 2026-11-24_7264bbbf8726924e，~/.dsh-fupan/reports/2026-11-24.json，八阶段/承重/出处/标签/会话字段完整
- [x] 会话标识随报告落盘，或降级方案已记录 — 降级：话题级标识（"工单02-bundle化首次落盘"）；真实会话 id 注入待工单03/04 探索宿主侧方案
