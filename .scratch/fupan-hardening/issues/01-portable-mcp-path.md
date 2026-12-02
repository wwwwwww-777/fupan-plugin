# 01 MCP 挂载路径可移植化

Status: ready-for-human
Fixed-in: dc71801

## 问题
cordis.patch.yml 的 fupan-mcp args[0] 读 process.env.DSH_PROFILE_DIR——它从不在
进程 env 里（shellEnv 服务按次提供），硬编码开发机路径 D:/dsh/fupan-plugin 永远赢。

## 方案
!!js 表达式：ctx.get('profileContext').dir（dsh-base 官方 patch 同款，生产验证）
→ env DSH_PROFILE_DIR → 开发机路径兜底。反斜杠统一转正斜杠。

## 验收
重启 dsh web 后 fupan MCP 进程命令行走 profile 下 node_modules 路径；README
增补安装章节。
