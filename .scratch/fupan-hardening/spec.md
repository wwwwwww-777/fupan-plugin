# fupan v0.16：可移植性与健壮性收口

Status: ready-for-human
Fixed-in: v0.16.0（11e9f97…1125451 + 文档/再vendor 收尾）

## 背景

v0.15 修完质量闭环（规则代数、时区口径、会话归属）后，审计仍留下六类问题。
本 spec 把它们一次收口：三根路径锚定、云端 vendor 漂移无检查、list 默认上限
临近、collectDay 全量扫描、同步无自动重试、62 份扫描器存量缺 summary。

## 目标

1. **可移植**：MCP 挂载路径不再依赖开发机硬编码——patch.yml 的 !!js 表达式
   改为 ctx.get('profileContext').dir 优先（dsh-base 官方 patch 已用同一手法，
   生产验证过），env DSH_PROFILE_DIR 次之，开发机路径仅作最后兜底。
2. **防再犯**：doctor 新增 sync.vendor 检查——本地四个文件与数据仓库 .digest/
   的 sha256 逐个对比，漂移即 warn 并给出重拷命令。
3. **不撞墙**：list_reports 默认 limit 200 → 500（truncated 警告已有，模型可
   收窄 from/to）。
4. **可扩展**：storage.query 支持 months 过滤；digest collectDay 的跨日臂从
   全量 query 改为目标月 ±1 个月窗口（边界：occurred_at 与 id 日期相差超过
   一个月的极端改写不进日报——现实场景是 ±1 天的午夜缝，覆盖）。
5. **网络韧性**：sync 失败自动退避重试（30s/2m/10m/每小时封顶），成功即复位；
   重试状态写进 .sync-status.json，doctor 可见。
6. **存量补全**：tools/derive-summaries.js 为 62 份无 summary 的回填记录从
   what 派生一句话结论（时间线注明派生来源，重打分）。
7. **功能债**：tools/audit-duplicates.js 同题重复检测（只报告不合并——合并
   决策留给人/模型，issue 11 的前半步）。

## 非目标

- 不做 occurred_at 任意远距离的跨日收集（见 4 的边界声明）。
- 不做同题记录的自动合并。
- 不更换 GH_TOKEN（用户动作：换细粒度令牌，README 写步骤）。
- _meta 宿主补丁的长期方案在上游讨论 #14716，本仓只维护补丁脚本。

## 验收

- npm test 全绿（新增 seam 覆盖：months 过滤、退避纯函数、vendor 对比、
  跨日窗口边界）。
- doctor 19 项检查，真实数据上 sync.vendor = ok。
- derive-summaries --dry-run 输出可读、--apply 后 62 份全部带 summary 且
  分数重算。
- audit-duplicates 在真实数据上列出已知同题组（如「复盘有了核心」系列）。
- patch.yml 改动后重启 dsh web，新 fupan 进程命令行走 profile 目录路径。
