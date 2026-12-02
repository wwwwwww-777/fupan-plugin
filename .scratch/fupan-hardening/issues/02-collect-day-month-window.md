# 02 collectDay 跨日臂月份窗口

Status: ready-for-human
Fixed-in: 4c36cd0

## 问题
collectDay 每次跑 query({limit:1000000}) 全量扫描所有日期目录。145 份无感，
几千份后 21:00 catch-up 与补发变慢。

## 方案
storage.query 新增 months 过滤（['2026-11', ...]，legacy 日文件同样按前缀滤）；
collectDay 跨日臂只查目标月 ±1。边界：occurred_at 与 id 日期相差 >1 个月的
极端改写不进日报（现实场景 ±1 天午夜缝，覆盖），注释声明。

## 验收
seam-b 既有跨日用例全绿 + 新增「两个月外的跨日件不收」边界用例。
