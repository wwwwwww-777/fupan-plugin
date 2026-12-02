# 03 同步失败自动退避重试

Status: ready-for-human
Fixed-in: 18544d0

## 问题
github.com 间歇连不上（实测 ETIMEDOUT 后重试即好），但 syncNow 失败只写
.sync-status.json，靠下次保存或手动救。

## 方案
runSync 包装：失败 → scheduleRetry（30s/2m/10m/每小时封顶，单定时器，unref），
成功即复位 attempt；重试状态写 .sync-status.json 的 retry 字段，doctor
sync.status 展示。退避序列可注入便于测试。

## 验收
纯函数用例 + 微延迟集成用例（seam-g）；doctor 在有 retry 字段时显示。
