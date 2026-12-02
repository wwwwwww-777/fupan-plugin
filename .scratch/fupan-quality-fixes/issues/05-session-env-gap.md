# 05 — DSH_SESSION_ID 未进 MCP 进程环境，session 兜底从未生效

Status: done

## 现象（已核实）

- 保存报告不传 session 时，服务端警告「没有会话标识 session」（v0.15.1 重启后实测，2026-12-02）。
- save_report 的环境变量兜底（process.env.DSH_SESSION_ID）在旧进程与新进程中都读不到值。

## 根因（两层）

1. 宿主侧：dsh web spawn MCP 子进程时用 scrubbedParentEnv()——该函数**剥掉所有 DSH_* 变量**
   （@deepseek-ai/dsh-subprocess/lib/index.js L50，设计意图是 DSH_* 事实必须走显式通道），
   所以环境变量兜底从设计上就不可能生效。
2. 拓扑侧：fupan 的 MCP 进程是**全局单例**（一个进程服务所有对话），环境变量即使注入
   也无法区分对话——会话标识必须随每次 tools/call 走。

## 修法（v0.15.2，两侧）

- 宿主侧（已打补丁，.scratch/patch-mcp-client.js 记录）：dsh-mcp-client 的 tools/call 分发
  在 params 里带 MCP 规范的 _meta.sessionId（execution.agent.id，与终端 DSH_SESSION_ID 同源）。
  ⚠️ 这是装好的 harness 包（D:/node_global/node_modules/@deepseek-ai/dsh/…）的本地补丁，
  升级 dsh 会覆盖丢失——升级后需重跑 patch 脚本。
- fupan 侧：session 兜底链改为 调用方显式传 > tools/call _meta.sessionId > 环境变量。
  SAVE_DESCRIPTION/schema 说明同步更新（模型一般无需再传 session）。

## 验证

- seam-a 新增 _meta 用例（callToolMeta）：不传 session + _meta.sessionId → 落盘记录归该会话，
  且优先于环境变量（101 PASS，全套 363 断言）。
- 待重启 dsh web 后活体验证：不传 session 保存 → 记录带真实会话 id。
