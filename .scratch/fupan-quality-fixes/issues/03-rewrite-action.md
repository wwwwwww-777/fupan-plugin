# 03 保存返回体的 rewrite 行动指令

## 问题
「落盘永远成功」哲学下，缺 pivot/insight 只有 FYI 式 warning——135/137 存量证明
模型交付完就走，读者永远拿不到核心。而 11-30 的 64 份收短改写证明：模型看到
明确的「带 id 覆写」要求时是会照做的。

## 方案
- attachRewriteAction(body, rec)：当场稿（非 backfill）缺 core.complete 或
  score<60 时，返回体加 action:"rewrite" + action_message（带 id、说清缺什么、
  强调「写不出真实的转折就如实保持，不要编」）。
- 返回体 quality 增加 core 完整度与 rules 戳，模型能精确知道缺哪半边。
- 工具描述同步：模型在调用前就知道这个契约。

## 验收
- seam-a：缺核心的当场稿返回 action+id；核心齐全 ≥60 分不返回；回填稿不返回。

Status: ready-for-human（待用户验收）
