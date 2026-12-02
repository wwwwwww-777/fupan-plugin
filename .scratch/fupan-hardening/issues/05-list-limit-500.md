# 05 list_reports 默认上限 500

Status: ready-for-human
Fixed-in: 78dc1c0

## 问题
默认 200，存量 145 且日均 5-8 份，1-2 个月撞截断。

## 方案
默认 200 → 500，schema 描述同步。truncated 警告已有（提示收窄 from/to）。

## 验收
seam-a-list 显式 limit 用例不受影响；默认值用例若缺则补。
