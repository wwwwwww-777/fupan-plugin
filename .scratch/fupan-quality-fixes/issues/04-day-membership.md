# 04 「一天」的口径统一：面板与日报都按 occurred_at → id 日期

## 问题
两个实测 bug：
1. 午夜缝：21:00 推送后、午夜前保存的交付 id 在昨天、occurred_at 在今天——面板归
   今天，日报只看 id 日期，两天都看不见（id=2026-11-30_ca9cdc 实例永远没进日报）。
2. 导入日错位：view-model 分天用 occurred_at||created_at，created_at 永远存在，
   date/id 从未被看到——62 份 9-10 月的扫描稿全挤在导入日 11-26。

## 方案
- view-model：occurred_at 日期 → date → id 前缀日期 → created_at（最后才兜底）。
- digest collectDay：readDay(id 日期) 的件剔除 occurred_at 指到别天的，再并入
  全量里 occurred_at 落在当天的跨日件——单 membership，不会两天重复。

## 验收
- seam-b：跨日件进今天、不重复进昨天；seam-c：扫描稿归 date、老记录归 id 前缀。
- 真实数据：11-26 扫描日消失；12-01 dry-run count=1。

Status: ready-for-human（待用户验收）
