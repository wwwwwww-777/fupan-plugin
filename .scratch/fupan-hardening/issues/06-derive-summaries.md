# 06 存量 summary 派生工具

Status: ready-for-human
Fixed-in: 0a8ab37

## 问题
62 份扫描器回填记录无 summary（日报一行只剩标题，summary 维度丢 10 分）。

## 方案
tools/derive-summaries.js：source=backfill 且无 summary 的记录，从 stages.what
取首句（≤60 字，截断加……），时间线注明「summary 由工具从 what 派生」，就地
重打分。--dry-run 先看样本。what 为空的跳过并计数。

## 验收
--dry-run 样本可读；--apply 后 62 份（或实际可派生数）带 summary；分数重算。
