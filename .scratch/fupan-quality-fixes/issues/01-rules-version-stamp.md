# 01 规则代数戳：让「旧规则的分数」可见

## 问题
质量分只增不毁，但规则口径一直在变（v0.11 六维 → v0.12 pivot/insight → v0.14 八维表）。
存量 137 份全部是 v0.11 维度名算的分数，doctor 报「全部记录带质量分」——新旧分数
根本不可比，面板按它排序就是在排噪声。

## 方案
- server/rules.js：RULES_VERSION = 4（注释记录 1-3 的历史口径），随 qualityScore
  写进每份 quality.rules；doctor data.contract 检测 quality.rules !== RULES_VERSION
  并点名 node tools/score-reports.js 重算。

## 验收
- seam-a 断言返回体与落盘记录都带 rules:4。
- seam-j 断言旧戳记录 → doctor warn「1 份分数是旧规则算的」。
- 真实数据：137 份全部检测为 stale，重算后 data.contract ✔。

Status: ready-for-human（待用户验收）
