# 04 doctor 云端 vendor 漂移检查

Status: ready-for-human
Fixed-in: b7ffafa

## 问题
每次改 digest/server 代码都要手动 re-vendor 到数据仓库 .digest/，忘了云端就
跑旧逻辑（v0.15.0 实际发生过，review 才抓到）。doctor 只查 workflow 存在。

## 方案
setup-cloud-digest.js 导出 VENDOR 清单；doctor 新增 sync.vendor：逐文件 sha256
对比本地 vs 数据仓库，漂移 warn 给出重拷命令。

## 验收
seam-j 新用例：一致 ok / 漂移 warn；真实数据 sync.vendor = ok。
