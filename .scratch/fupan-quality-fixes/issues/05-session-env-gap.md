# 05 — DSH_SESSION_ID 未进 MCP 进程环境，session 兜底从未生效

Status: ready-for-human

## 现象

- 保存报告不传 session 时，服务端警告「没有会话标识 session」（v0.15.1 重启后实测，2026-12-02）。
- 即 save_report 的环境变量兜底（process.env.DSH_SESSION_ID）在旧进程与新进程中都读不到值。
- 后果：不显式传 session 的报告 session 字段为空，面板「本对话」范围看不见，只能出现在「全部」。

## 根因

fupan 的 MCP 进程由宿主（dsh web）spawn。宿主没有把 DSH_SESSION_ID 注入子进程环境。
fupan 侧只能读环境变量，无法自行获得对话 id——这个缺口必须在宿主侧修。

## 验证方式

- 活体：MCP 调 save_report 不传 session，响应带「没有会话标识」警告（兜底扑空）。
- 旁证：宿主环境里 DSH_SESSIONS_DIR 有值（scan-sessions 依赖它找到了会话目录），
  但 DSH_SESSION_ID 不在 MCP 进程环境里——说明宿主有会话概念，只是没传这个变量。

## 期望修法（宿主侧）

dsh web spawn MCP server 子进程时注入 DSH_SESSION_ID（当前对话的会话 id，面板/mcp 共用口径）。
fupan 侧无需改动（兜底代码已就位，save_report 描述里也写了该变量）。

## 临时缓解

模型显式传 session。对话 id 可从会话日志定位：
D:/dsh_home/sessions/<slug>/session-<uuid>/session.v4.jsonl.zstd，
用对话独有句子 grep 匹配到 session 目录名即 id（2026-12-02 实操验证）。

## 关联

- .scratch/fupan-mvp/issues/11（身份与粒度）——session 字段的意义与同会话聚合警告。
