# 会话面板部署与环回 API（工单04·实况验证）

**承重段：** 决策、试错与转折
**出处：** 工单04 面板部署会话（本对话，含三轮 404 排查）
**方法论标签：** 照抄生产实例、对照组实验、加载标记取证

## 理解

工单04 = 会话面板：对话头部按钮 + 滑出面板 + 实时轮询，只读，只显示本对话交付。

## 侦查

照抄生产实例：mcp-manager-plus 双半架构（宿主 webServer.register prefix 路由 + 浏览器 __ModuleLoader__.load lazy-CJS + require('react') + 同源 fetch）；better-sidebar 的 conversation.session.header.utilities 座位；dsh-mcp-client 源码确认 stdio 子进程环境变量清洗掉所有 DSH_* 名称——会话 id 桥接经环境变量不可行，采用降级方案。

## 方案生成

面板座位三候选：A sidebar.right.pane.tab（原生右栏 tab，打开机制是文件地址制，复杂）；B conversation.session.header.utilities（会话头部按钮 + 自渲染滑出面板，完全自控）；C settings.section（设置页，UX 不对）。

## 决策

选 B：绕开侧边栏 tab 机制，面板完全自渲染；宿主复用 buildViewModel（createRequire 互操作），面板与工具返回永不漂移；轮询 2.5s；会话作用域降级 = 首开前 6h 窗口 + localStorage 持续追踪 + props.sessionId 探测留升级缝。

## 执行

lib/host.mjs（环回 API /fupan-panel/ping + /reports?since=，仅本机）+ lib/client.js（ES5 createElement 无 JSX、无构建步骤）+ package.json（main/exports/dsh.client 声明）+ cordis.patch.yml 第二行 insert；remove+add 循环触发 reload。

## 试错与转折

部署后 404 三轮排查：①对照组实验——mcp-manager-plus 路由 200 而我的 404，排除 webServer 机制问题；②touch 用户 patch 层无效——reload 未触发的假设成立；③给宿主半加加载标记 + remove/add 循环——标记落盘 + ping 200，破案。结论：bundle patch 变更必须 remove+add 改 manifest 才触发 HMR（re-add 无 manifest 变化、touch 无内容变化均不触发）。另：ops_bash 的 description 参数带换行会导致 run_code 解析失败，本会话累计犯 5-6 次，痛感深刻。

## 验证

ping 200 + reports 路由返回真实数据（今日 2 件按天分组、标题正确）+ 本报告本身即实时验证素材——面板开着时应约 2.5 秒内自动出现。

## 交付

工单04 代码完成（commit 9a94c13），待实机验收与截图存档；本报告为自指素材#4。遗留：会话作用域为降级实现（已记录）；host-load.log 加载标记保留用于后续诊断。
