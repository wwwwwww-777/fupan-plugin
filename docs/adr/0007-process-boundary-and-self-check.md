# ADR 0007 · 进程边界与自检（v0.13）

日期：2026-12-01
状态：已采纳

## 背景

v0.12 把「核心」（pivot / insight）补进了内容，评审反馈仍是「质量有些低」——但这次指的不是文案，而是插件本身：**可移植性、鲁棒性**。

审计拿到的都是硬事实：

1. 全仓 0 处 `uncaughtException` / `unhandledRejection`。这台插件由两半组成：宿主里长驻的 `lib/host.mjs`，以及**每个会话一个**的 `server/mcp-server.js` 子进程。子进程死掉不会有人发现——它不会崩掉宿主，只会让本场会话的复盘工具全部失联。
2. `pivot`/`insight` 在 v0.12 上线时被旧进程静默丢弃过：参数不认识 → 直接忽略 → 回 `ok: true`。**这是多进程架构的系统性风险，不是一次性失误。**
3. `DEFAULT_WINDOW_MS = 6h` 让不带 `since` 的调用方看到近乎空白的面板（浏览器那半自己传了 365 天，所以只在 API/脚本侧暴露）。
4. 面板路由没有兜底 try/catch；`/catch-up` 连点会并发起多个发送进程；一次最多 500 份且静默截断。
5. 没有静态门禁。本仓库真发生过「注释吞掉 `*/` 导致整份 prologue 失效」的事故，直到运行时才炸。

## 决策

**D1 · 进程边界优先于功能**
`uncaughtException` / `unhandledRejection` 一律捕获并追加写 `<dataDir>/errors.log`（`*.log` 已在 gitignore 内），不退出。一个坏记录不值得让整场对话失去复盘工具。

**D2 · 版本必须可观测**
新增 `server/version.js` 作为唯一版本来源（`VERSION` + 数据契约 `SCHEMA = 2`）。所有 tool 响应经 `attachHints` 回带 `server_version`/`schema_version`。

**D3 · 未知参数不静默**
`save_report` 对不在 schema 里的参数回一条带版本号的警告。宁可多一句噪声，也不要「传了、回 ok、其实没写」。

**D4 · 时间窗只能是显式参数**
缺省返回全部（受 500 条上限保护）。**截断必须回报** `truncated: true`——静默截断等于让面板撒谎，和 v0.8「读不出来 ≠ 当天没交付」是同一条原则。

**D5 · 自检端点**
`GET /fupan-panel/health` 把「通不通」压缩成一次请求：版本、契约版本、node、平台、数据目录、份数、天数、待推送、同步/云端状态。

**D6 · 补发单飞**
`catchUpRunning` 在宿主闭包里；运行中再点回 `{started:false, running:true}`，子进程 exit/error 时复位。

**D7 · 静态门禁进 package.json**
`npm run check`：全部源文件 `node --check` + `import()` 真加载 `host.mjs`。与 `npm test` 并列，成为提交前的最小检查。

## 边界

- 不做进程守护（不引入 pm2/supervisor）：宿主本来就会为每个会话拉起子进程，崩溃由宿主重拉。
- `SCHEMA` 目前只写不校验：老记录的补齐与校验属于下一步（`storage` 惰性迁移 + `tools/doctor`），不在本 ADR 范围。
- 可移植性只解决了「代码路径」（零依赖、无 Windows API）；**计划任务安装器仍是 Windows 专用**（`.ps1` + `conhost --headless`），跨平台安装器列入 v0.14。

## 验证

- `npm test` 287 断言全绿（新增缝 I 19 条：畸形行后仍 `ping`、未知参数告警含版本、`/health` 字段、缺省全量、403/404、`truncated` 语义）。
- `npm run check` 通过：25 个源文件。
- `GET /fupan-panel/health` 在重启后的宿主上返回 `{ok, version, schema, reports, days, ...}`（待重启验证）。
