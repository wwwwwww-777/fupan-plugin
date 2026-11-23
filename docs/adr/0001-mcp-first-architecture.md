# 0001 - 工具层走 MCP server，不走原生 Host 插件

复盘的工具层（生成/存储/查询复盘报告）做成零依赖 Node stdio MCP server，通过配置型 bundle 挂载 `@deepseek-ai/dsh-mcp-client`，而不是原生 Host 插件服务。原因：原生工具注册 API 需要 `cordis_inspect_*` 现场勘察（本环境不可用）；MCP 路线已被同 profile 的 gbrain 生产验证；CLI 安装路径已探明（`dsh plugin --profile web add`，宿主侧 HMR 即时生效）。

代价：MCP 无法注入系统提示，"交付完成必须写复盘"的触发纪律只能由工具描述承载；漏网交付靠 v2 后台扫描兜底。
