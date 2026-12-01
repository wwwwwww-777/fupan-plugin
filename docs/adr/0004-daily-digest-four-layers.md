# ADR 0004：日报四条发送链路，发送方不在本机

Status: accepted · 2026-11-29 · 取代「本机计划任务 21:00 发日报」的单层做法

## 背景

v0.1–v0.9 的日报只有一条出口：装一个 Windows 计划任务，21:00 跑 `digest/digest.js`。
真实数据（本机 2026-11-24 起）显示这条出口不可靠：

- 任务日志里只有 11-24、11-26 两次成功；11-27、11-28、11-29 的 21:00 都没跑（用户关机/不在）
- 任务属性是「只在用户交互登录时运行」+「电池上不启动」，进一步压缩了它能跑的时机
- 更根本的问题：**21:00 关机时没有任何 CPU 能执行那段脚本**；即使打开「错过后开机补跑」，
  任务在第二天早上跑起来时 `today()` 已经是新的一天，**昨天那份永远不会发出去**

结论：准点与必达不是同一个问题。准点要靠"在别处按时触发"，必达要靠"按数据补发"。

## 决定

### D1 发送方在云端，本机只是兜底

主发是外部触发器（cron-job.org）每天 21:00 POST GitHub 的 `workflow_dispatch`，
云端 runner 渲染并推送。理由：事件驱动秒级启动，与用户开关机无关；
GitHub 自带 `schedule` 实测能迟到 3.5~4.5 小时（tech-intel-agent 2026-11-11/12 的实证），只配一槽兜底。

### D2 本机任务按数据补发，不按钟点

`--catch-up` 扫最近 N 天，凡「有交付且没有 `pushed/<date>.json`」的逐日补发，历史日标题带「（补发）」。
这样任务在开机后才跑也照样把漏掉的日子补上；连关三天开机后补三条。
本机任务的形式照 tech-intel-agent：`conhost.exe --headless` 当宿主（`-WindowStyle Hidden` 仍会闪黑框，
用户随手关掉就是 `0xC000013A`）、`StartWhenAvailable`、去掉电池限制、`MultipleInstances IgnoreNew`。

### D3 去重查群，账本只是加速

`pushed/` 随仓库同步，两台机器都能看到；但拉取有时序差，所以发送前再查一次群内当日卡片
（`im/v1/messages` + 秒级 `start_time`/`end_time` + 标题作 needle，分页扫完当日）。
缺 `im:message.history:readonly` 时降级为仍发送并在返回体写明原因：**宁重发不漏发**。

### D4 数据同步是日报的前置条件

日报是本地复盘数据的渲染，云端没有这些 JSON 就只能发空。所以 `save_report` 成功后
debounce 3 秒把数据目录 push 到私有仓库；`feishu.env`、日志、锁、`.sync-status.json` 一律 `.gitignore`。
同步失败只写状态文件 + stderr，**保存照样成功**——数据不因网络问题丢失，云端少的一条由补发兜底。

### D5 云端零依赖：代码随数据走

云端 runner 不 checkout 插件仓库：`tools/setup-cloud-digest.js` 把 `digest/digest.js`、
`server/storage.js`、`server/view-model.js` 拷进数据目录 `.digest/`（三者都是零 npm 依赖）。
好处是用户只需要一个私有仓库 + 三个 secret；代价是代码副本会过期，`--check` 会报「云端代码过期」。

### D6 漏发必须看得见

面板顶部显示「M月D日(N) 的日报还没推送 · 现在补发」；`/reports` 响应带 `pending` 与 `delivery`。
与 v0.8 的「读不出来不等于当天没交付」同一条原则：静默的成功比明说的失败危险。

### D7 凭据三处落地，一处都不进仓库（v0.10.1）

本来打算让用户在网页上加三个 Actions secrets。落地时发现两件事：secrets 的写入需要
libsodium 密封盒加密（本机不想为这一步引入依赖或装 gh），而 Actions **变量**在私有仓库里
同样够用、纯 REST 就能写。于是：`--set-vars` 代写变量，workflow 写成两种都认的形式
（先取变量，取不到再用 secrets）。推送凭据从环境变量退到 `<dataDir>/github.env`（`.gitignore` 里），
`sync.js` 每次网络类 git 命令用 `http.extraheader` 注入——token 不写进 `.git/config`，
`git remote -v` 也打印不出来。

### D8 推送必须带凭据，否则会静默挂起（v0.10.1）

第一次实跑时 `syncNow` 报 ETIMEDOUT：`git push` 没有凭据，在等标准输入的用户名——
不是网络慢。现在 `sync.js` 对 `push/pull/fetch/ls-remote` 强制注入 header，并设
`GIT_TERMINAL_PROMPT=0`（该失败就失败，不许挂）；首次推送要传整个数据目录的 pack，
超时从 45s 提到 180s。

## 未做 / 边界

- 秒级准点：cron-job.org 是分钟级。要秒级得换云函数定时器（腾讯云 SCF / 阿里云 FC），配置成本更高，暂不做
- 云端不发「没有交付的日子」：当天零交付仍然沉默，否则群里天天一条空日报
- `feishu.env` / `github.env` 永不同步；云端凭据走仓库变量（或 secrets）
- 准点触发仍要 cron-job.org（需账号）：不建就只能靠四槽 GitHub schedule，准点度降级
- Windows 之外的本地兜底（launchd / cron）没写：macOS/Linux 用户先只接云端

## 后果

- 新增缝 H（`server/sync.js`），八条缝 244 断言（v0.10.1 补 5 条凭据断言）
- `digest` 多两个开关（`--catch-up` / `--dedupe`），单日推送行为保持不变（回归断言在 seam-b）
- 面板多一个写接口 `POST /fupan-panel/catch-up`（同源 + 环回校验，跑的是和计划任务同一条命令）
