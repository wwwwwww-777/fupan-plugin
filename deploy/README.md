# deploy/ 历史脚本说明

这里的 `*.ps1` 是 v0.5–v0.6 时代的安装脚本（计划任务、云主机部署），**已不再维护**：

- 本机定时任务请用 `node tools/install-schedule.js --create`（跨平台、多语言 schtasks 解析）；
- 云端日报请用 `node tools/setup-cloud-digest.js`（生成 workflow 与 vendored 副本）。

保留这些文件只为旧安装路径的可追溯性；新部署不要引用它们。
