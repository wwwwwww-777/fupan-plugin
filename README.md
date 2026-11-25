# 复盘 (fupan)

**AI 每完成一次交付，当场写一份「交付物讲解」**——四问教学、承重标注、出处可溯；本对话面板实时可见，每晚 21:00 汇总成日报推送到飞书。

## 为什么

AI 使用者的普遍痛点：**结果留下了，过程蒸发了**。哪里报过错、怎么诊断的、为什么选这条路——最值钱的经验每轮对话后消失。复盘把过程变成可积累的资产：

- **逼的形式**：不需要考试，只需要整理并汇总报告
- **智能前置**：报告由当事模型当场写（上下文最热的时候）；日报只做模板聚类，零 LLM 调用
- **自指**：本插件的开发过程本身就是第一批复盘数据——存储里 8 份报告与 git 历史互相印证

## 四问模板

**是什么 → 怎么工作 → 为什么这样设计 → 怎么验证。** 讲的对象是交付物本身，写给「会用电脑但不搞开发」的读者：术语即用即释；跟着一次真实使用走数据流；每个设计选择必须带「没选什么、为什么不选」——没有对比的"为什么"是空话。**为什么这样设计**通常是承重段。每份报告带出处（provenance）与方法论标签。

## 架构（三条缝）

| 缝 | 形态 | 说明 |
|---|---|---|
| A 模型工具面 | 零依赖 stdio MCP server | save_report（四问校验+幂等）/ list_reports（双轨返回） |
| B 用户界面 | bundle 双半插件 | 宿主环回 API + 浏览器滑出面板（对话头部「复盘」按钮，2.5s 轮询，只读） |
| C 汇总出口 | 零依赖 CLI | 日报模板渲染（标签共现聚类）+ 飞书推送（webhook / 企业自建应用双通道） |

面板与工具共用同一个 buildViewModel 纯函数——两者返回永不漂移。gbrain 双写为模型侧约定（可用则顺手 capture，缺席静默跳过，零硬耦合）。

## 安装（评委一键）

```
dsh plugin --profile <你的profile> add <本仓库路径>
```

- MCP server 路径经 DSH_PROFILE_DIR 自动定位（!!js 表达式），任意机器任意 clone 位置可用
- 数据存储：`~/.dsh-fupan/reports/YYYY-MM-DD.json`（纯文本 JSON，人可读）
- 卸载：`dsh plugin --profile <profile> remove fupan-plugin`

## 使用

1. 让模型完成一次交付
2. 让它调用 `mcp__fupan__save_report` 保存复盘（工具描述自带交付纪律：何时必须保存、四问怎么填）
3. 对话头部点「复盘」→ 本对话交付实时可见
4. （可选）定时日报：配 `daily.cmd`（模板见下）+ Windows 计划任务 21:00

```cmd
@echo off
set FEISHU_APP_ID=<你的应用ID>
set FEISHU_APP_SECRET=<你的应用密钥>
node <本仓库路径>\digest\digest.js >> %USERPROFILE%\.dsh-fupan\digest-task.log 2>&1
```

## 测试

四条缝 32 个断言全绿（真实子进程 + 真实 stub HTTP 接收器，非内存 mock）：

```
npm test
```

## 演示素材

- `docs/demo/sample-digest.md` — 真实日报渲染样例（2026-11-24，4 件交付）
- `docs/demo/sample-report.md` — 样例复盘全文（工单04：含三轮 404 排查的试错段）
- git log — 开发全程的迭代证据（AI 使用方式 / 开发迭代评分点的直接素材）
