# 复盘 (fupan)

**AI 每完成一次交付，当场写一份「交付物讲解」**——四问教学、承重标注、出处可溯；本对话面板实时可见，每晚 21:00 汇总成日报推送到飞书。

## 为什么

AI 使用者的普遍痛点：**结果留下了，过程蒸发了**。哪里报错过、怎么诊断的、为什么选这条路——最值钱的经验每轮对话后消失。复盘把过程变成可积累的资产：

- **逼的形式**：不需要考试，只需要整理并汇总报告
- **智能前置**：报告由当事模型当场写（上下文最热的时候）；日报只做模板聚类，零 LLM 调用
- **自指**：本插件的开发过程本身就是第一批复盘数据——存储里的报告与 git 历史互相印证

## 四问模板

**是什么 → 怎么工作 → 为什么这样设计 → 怎么验证。** 讲的对象是交付物本身，写给「会用电脑但不搞开发」的读者：术语即用即释；跟着一次真实使用走数据流；每个设计选择必须带「没选什么、为什么不选」——没有对比的"为什么"是空话。**为什么这样设计**通常是承重段。每份报告带出处（provenance）与方法论标签。

## 架构（七条缝）

| 缝 | 形态 | 测试 |
|---|---|---|
| A 模型工具面·写 | MCP `save_report`（校验 + 幂等 + 损坏文件隔离 + 回填 date） | seam-a · 27 断言 |
| A2 模型工具面·读 | MCP `list_reports`（区间/会话过滤 + 告警） | seam-a-list · 10 断言 |
| B 日报出口 | 零依赖 CLI（概览/明细/方法索引三段式）+ 飞书双通道 | seam-b · 20 断言 |
| C 视图模型 | 纯函数 `buildViewModel`（面板与工具共用） | seam-c · 8 断言 |
| D 面板宿主 API | 环回 HTTP（loopback + 同源 Origin 校验） | seam-d · 13 断言 |
| E 浏览器半 | `--dsw-*` 主题 token 滑出面板（本对话/全部范围切换，回看窗口 365 天） | seam-e · 8 断言 |
| F 兜底扫描 | `tools/scan-sessions.js` 判定漏网交付 + `tools/backfill-reports.js` 统一导入 | seam-f · 12 断言 |

面板与工具共用同一个 `buildViewModel` 纯函数——两者返回永不漂移。四问/旧八阶段的中文标签表只存在于 `server/view-model.js` 一处，随每个 `/reports` 响应下发给浏览器，不重复维护。gbrain 双写为模型侧约定（可用则顺手 capture，缺席静默跳过，零硬耦合）。

浏览器半没有自动化测试（需要真实浏览器）：改动 `lib/client.js` 后刷新 http://127.0.0.1:3080 人工确认；若未生效需重启 `dsh web`。

## 安装（评委一键）

```
dsh plugin --profile <你的profile> add <本仓库路径>
```

- MCP server 路径经 DSH_PROFILE_DIR 自动定位（!!js 表达式），任意机器任意 clone 位置可用
- 数据存储：`~/.dsh-fupan/reports/YYYY-MM-DD.json`（纯文本 JSON，人可读）；写入走同目录 tmp+rename 原子替换；损坏的日文件自动隔离为 `*.corrupt-<时间戳>`（原字节保留），绝不静默覆盖
- 卸载：`dsh plugin --profile <profile> remove fupan-plugin`

## 使用

1. 让模型完成一次交付
2. 让它调用 `mcp__fupan__save_report` 保存复盘（工具描述自带交付纪律：何时必须保存、四问怎么填）
3. 对话头部点「复盘」→ 本对话交付实时可见（5s 轮询，仅页面可见时请求）
4. （可选）定时日报：配 `daily.cmd`（模板见下）+ Windows 计划任务 21:00

```cmd
@echo off
node <本仓库路径>\digest\digest.js >> %USERPROFILE%\.dsh-fupan\digest-task.log 2>&1
```

飞书凭据**不写进脚本**，放 `%USERPROFILE%\.dsh-fupan\feishu.env`（KEY=VALUE 每行一条；不要提交、不要截图）：

```
FEISHU_APP_ID=cli_xxxx
FEISHU_APP_SECRET=xxxx
# 可选：指定群（缺省用机器人所在的第一个群）
# FUPAN_FEISHU_CHAT_ID=oc_xxxx
```

已设置的环境变量优先于 feishu.env（本地调试可用 env 覆盖）。webhook 用户继续用 `FUPAN_WEBHOOK_URL`。

## 兜底扫描（ADR 0002 预留的 v2）

当场生成依赖模型纪律，插件诞生之前的会话（或当场忘了存的）就是「漏网交付」——对话真实干过活，复盘却永远是空的。兜底扫描补这个缺口，三步走：

```
# 1. 扫描：遍历 DSH 会话日志（zstd 解码、真实用户轮判别、落盘/提交证据），产出判定表
node tools/scan-sessions.js --json scan.json --out scan.md
#    判定档：已有复盘 / 缺复盘·建议回填 / 结论级·待判断 / 无需复盘 / 子代理（跳过）

# 2. 撰写：按判定表读日志撰写真复盘（子代理并行），产出 manifest（JSON 数组，
#    每条含 session/date/title/stages/…，provenance 必须注明「兜底扫描回填、非当场生成」；
#    无交付的会话记 skip+理由——「要不要进复盘」本身就是扫描的产出）

# 3. 导入：走统一 save_report 路径（spawn 本仓库 mcp-server，date 参数落到交付当天）
node tools/backfill-reports.js manifest.json            # 加 --dry-run 先看
```

- 扫描器读取方法：DSH 会话是 zstd 多帧流式 JSONL，Node zlib 只解得出第一帧，扫描器一律走 `zstd` CLI（缺失才降级 zlib 并明确标注）；run_code 脚本内的 `writeFileSync`/`mkdirSync` 也计入落盘证据
- 导入器不复制 hash/校验逻辑——同内容幂等（duplicate），旧八阶段键原样保留并警告
- 实际效果（2026-11-26 首跑）：142 个用户对话 → 63 建议回填 + 43 待判断 + 29 无需 + 3 已有，回填细节见当日复盘

## 测试

七条缝 98 个断言全绿（真实子进程 + 真实 stub HTTP 接收器，非内存 mock；seam-e 为假 ModuleLoader/假 react 冒烟；seam-f 为临时会话目录 fixture，含双帧 zstd 走 CLI 回退路径）：

```
npm test
```

## v0.5.2 变更（兜底回填）

- **save_report 新增可选 `date` 参数**：回填历史交付时把报告落到交付当天（YYYY-MM-DD，未来日期拒绝），而不是全堆在今天
- **新增 `tools/scan-sessions.js`**：会话日志判定扫描（七条缝之 F）；run_code 内落盘计入证据；多帧 zstd 走 CLI 优先
- **新增 `tools/backfill-reports.js`**：manifest 统一导入器（--dry-run 支持）
- **面板回看窗口 30 天 → 365 天**：9 月起的回填历史交付在面板可见（需刷新页面）
- seam-a 扩 6 条（date 落盘/幂等/未来拒绝/格式拒绝）；新增 seam-f 12 条

## v0.5.1 变更（范围切换）

- 面板新增「本对话 / 全部」范围切换：空对话不再是死胡同，切到「全部」即可看所有会话的复盘；全部模式下卡片标注来源会话
- 无会话 + 全部 组合可用（会话识别失败不再堵死面板）；空态文案按范围分流
- 新增 seam-e（浏览器半冒烟测试，8 断言）

## v0.5 变更（本次大修）

**数据安全**
- 日文件损坏：隔离保留 + warnings，不再静默覆盖导致当天其余报告丢失
- 写入原子化（tmp + rename）；list 对损坏文件给出告警而非静默跳过
- 旧八阶段（understanding/decision/…）报告：内容原样保留 + 警告，不再静默丢弃；面板与日报用中文标签渲染
- 飞书凭据外置 `feishu.env`，不再写进 `.cmd` 脚本

**日报内容质量**
- 三段式结构：今日概览（承重分布/方法标签/时间跨度）→ 交付明细（每件只出现一次）→ 方法索引（只列出现 ≥2 件的标签）；此前同一交付会按标签重复出现多次，聚类退化为标签索引
- `--max-chars` 单条消息长度上限，超限按整件截断并注明
- 无推送通道时不再把整篇 markdown 灌进计划任务日志

**面板（美观度）**
- 全部颜色走 `--dsw-*` 主题 token（带浅色回退），深色主题自动跟随
- 遮罩与面板改为兄弟节点，修复旧版负 z-index 把蒙层画在面板自身上的发灰问题
- 交付卡片默认折叠显示摘要，点击展开四问全文，可复制 Markdown；骨架屏、空态、错误态（可重试）、无会话态
- 轮询 5s 且仅页面可见时；失败指数退避至 30s；会话识别失败改为失败关闭（不再退回 default 展示全部会话）
- 删掉调试打印与页脚调试串

**协议修正**
- `serverInfo.version` 与 package.json 同步（此前漂移在 0.2.0）
- JSON-RPC 通知（无 id）不再回包；protocolVersion 白名单
- 宿主环回 API 增加同源 Origin 校验（此前仅 loopback）

## 演示素材

- `docs/demo/sample-digest.md` — 真实日报渲染样例（2026-11-24，4 件交付）
- `docs/demo/sample-report.md` — 样例复盘全文（工单04：含三轮 404 排查的试错段）
- git log — 开发全程的迭代证据（AI 使用方式 / 开发迭代评分点的直接素材）
