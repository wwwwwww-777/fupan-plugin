# 存量质量陷阱收口（v0.15）

## 背景

用户反馈「插件获得的东西质量太差」。审计 137 份存量后发现三个机器可防的真凶，
而不是写作纪律本身失效（11-30 的 64 份收短改写证明模型看到明确要求时是会照做的）：

1. **分数口径漂移不可见**：存量全部停在 v0.11 的旧维度名（budgets/antiBoilerplate），
   doctor 却报「全部记录带质量分」。按旧分数排序就是排噪声。
2. **回填稿被当当场稿扣分**：11-26 的 62 份扫描稿漏传 source（默认 live），按核心
   字段纪律扣分（均分 39 的主要来源），occurred_at 空着还让面板全挤在导入日。
3. **「一天」的口径两边不一致**：面板按 occurred_at||created_at 分天，日报按 id 日期
   取件。21:00 推送后午夜前保存的交付（id 昨天、occurred_at 今天）两边都看不见。

## 方案（全部落地）

- rules.RULES_VERSION 代数戳写进每份 quality；doctor 检测 stale 并点名重算命令。
- save 时 source 推断（provenance 自述 回填/非当场 → backfill，正则与清洗工具共用）；
  回填稿 occurred_at 兜底为 date 零点。
- 保存返回体 action:"rewrite" + action_message：当场稿缺核心/低分时给出带 id 覆写的
  明确指令（不是 FYI warning）。
- view-model 分天顺序 occurred_at → date/id → created_at；digest collectDay 同口径，
  并剔除 occurred_at 指到别天的件（防两天重复）。
- tools/clean-backfill-meta.js 清洗存量（幂等、timeline 可追溯、--dry-run）。

## 验收

- npm test 全绿（348 断言，新增 16 条回归）。
- 存量迁移：137 份，均分 39 → 75；0-39 段 83→9，80+ 段 2→55。
- doctor：data.contract ✔ 全部带质量分（规则代数 4）。
- 面板：11-26 扫描日消失，记录回到真实交付日（2026-09-03 起）。
- 日报：--date 2026-12-01 --dry-run 补进午夜缝里的 1 份（id 2026-11-30）。
