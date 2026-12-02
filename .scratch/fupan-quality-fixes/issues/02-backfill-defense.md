# 02 回填防线：source 推断 + occurred_at 兜底 + 存量清洗

## 问题
11-26 的 62 份扫描稿漏传 source（默认 live），被按当场稿的核心字段纪律扣分；
occurred_at 空着让面板把它们全挤到导入日 11-26。save 路径和存量需要同一条口径，
否则漂移。

## 方案
- rules.BACKFILL_PROVENANCE_RE = /回填|非当场/（只认这两个词：「扫描」「兜底」
  在当场稿的出处里也会出现，认它们会误伤 live 稿）——save 推断与清洗工具共用。
- save：漏传 source 且 provenance 匹配 → backfill + 告警；回填稿 occurred_at
  兜底为 date 零点（面板/日报归天不再看写入时刻）。
- tools/clean-backfill-meta.js：存量清洗，幂等（第二遍零动作），timeline 记录
  归位动作，--dry-run 只报告不动数据。

## 验收
- seam-a：推断 + 兜底 + 回填稿不要求核心字段。
- seam-j：清洗幂等、干跑不动数据、timeline 可追溯。
- 真实数据 dry-run 与实跑一致：111 份归位、62 份补零点。

Status: ready-for-human（待用户验收）
