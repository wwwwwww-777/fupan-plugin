'use strict';
/* 提醒策略（纯函数，v0.19 阶段 3）：
 *  - 只有 D-1 有候选才考虑发；每天最多一条。
 *  - 当天 0 份复盘：Tier A + Tier B 都列（空日，最需要提示）。
 *  - 当天有复盘：只列 Tier A（硬信号未归档），Tier B 不打扰。
 *  - 最多 3 条，A 在前；已发过（marker）直接不发。
 */
function evidence(p) {
  if (p.gitCommits > 0) return p.userTurns + ' 轮 / ' + p.gitCommits + ' 次提交';
  return p.userTurns + ' 轮，结论 ' + (p.assistantTextChars / 10000).toFixed(1) + ' 万字';
}

function decideCoverage(input) {
  const targetDay = input.targetDay;
  const reportCount = input.reportCount || 0;
  const all = (input.pending || []).filter(function (p) { return p.day === targetDay; });
  if (input.alreadyPushed) return { send: false, reason: 'already-pushed', items: [], text: '' };
  if (!all.length) return { send: false, reason: 'no-candidates', items: [], text: '' };
  const pool = reportCount > 0 ? all.filter(function (p) { return p.tier === 'A'; }) : all;
  pool.sort(function (a, b) { return (a.tier === 'A' ? 0 : 1) - (b.tier === 'A' ? 0 : 1); });
  const items = pool.slice(0, 3);
  if (!items.length) return { send: false, reason: 'only-soft-on-covered-day', items: [], text: '' };

  const lines = [];
  if (reportCount > 0) {
    lines.push('🗂 ' + targetDay + ' 有复盘，但还有 ' + items.length + ' 处硬信号交付未归档：');
  } else {
    lines.push('🗂 ' + targetDay + ' 没有复盘，但检测到 ' + items.length + ' 处交付迹象：');
  }
  for (const p of items) {
    const title = String(p.title || p.session || '').replace(/\s+/g, ' ').slice(0, 40);
    lines.push('· ' + title + '（' + evidence(p) + '）');
  }
  lines.push('回复「补录 ' + targetDay + '」我来起草；不回也行，14 天后自动过期，不会写进复盘。');
  return { send: true, reason: 'candidates', items: items, text: lines.join('\n') };
}

module.exports = { decideCoverage, evidence };
