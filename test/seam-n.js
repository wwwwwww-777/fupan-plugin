'use strict';
/* 缝 N：覆盖判定（buildCoverage 纯函数）。
 * 同日 / ±1 天 / 跨两天 / 跳过 / 过期 / 回填无 occurred_at 用 date / 子会话并入父桶。 */
const assert = require('assert');
const { buildCoverage } = require('../server/coverage.js');

let passed = 0;
const ok = (cond, label) => { assert.ok(cond, label); passed++; };
const bucket = (over) => Object.assign({ tier: 'A', userTurns: 3, gitCommits: 1, fileMutations: 0, workspaceChanges: 0, assistantTextChars: 0, toolCalls: 20, parentSession: '', delegationDepth: 0 }, over);

const input = {
  now: '2026-12-07T12:00:00+08:00',
  cfg: { startDay: '2026-11-01' },
  buckets: [
    bucket({ session: 's-same', day: '2026-12-06', title: '同日' }),
    bucket({ session: 's-next', day: '2026-12-06', tier: 'B', assistantTextChars: 5000, userTurns: 3, toolCalls: 20, gitCommits: 0, title: '报告晚一天' }),
    bucket({ session: 's-far', day: '2026-12-06', title: '报告差两天' }),
    bucket({ session: 's-skip', day: '2026-12-06', title: '已跳过' }),
    bucket({ session: 's-exp', day: '2026-11-20', title: '过期' }),
    bucket({ session: 's-dated', day: '2026-12-04', title: '无 occurred_at' }),
    bucket({ session: 's-noon', day: '2026-12-06', title: '报告晚一天但不在凌晨' }),
    bucket({ session: 's-quiet', day: '2026-12-05', tier: 'quiet', gitCommits: 0, userTurns: 0 })
  ],
  reports: [
    { id: 'r1', session: 's-same', date: '2026-12-06' },
    { id: 'r2', session: 's-next', date: '2026-12-07', created_at: '2026-12-07T00:30:00+08:00' },
    { id: 'r3', session: 's-far', date: '2026-12-08' },
    { id: 'r4', session: 's-dated', date: '2026-12-04', occurred_at: '' },
    { id: 'r5', session: 's-noon', date: '2026-12-07', occurred_at: '2026-12-07T15:00:00+08:00' }
  ],
  decisions: [{ session: 's-skip', day: '2026-12-06', status: 'skipped', reason: '调研' }]
};
const r = buildCoverage(input);
const bySession = (arr) => { const m = {}; for (const x of arr) m[x.session] = x; return m; };
const pending = bySession(r.pending); const covered = bySession(r.covered);
ok(covered['s-same'] && covered['s-same'].reportIds[0] === 'r1', '同日报告 → covered');
ok(covered['s-next'], '报告晚一天且 created_at 在凌晨 → covered（午夜缝）');
ok(pending['s-noon'], '报告晚一天但 occurred_at 在下午 → 不覆盖前一天');
ok(pending['s-far'], '报告差两天 → 不覆盖，仍 pending');
ok(r.skipped[0] && r.skipped[0].session === 's-skip' && r.skipped[0].reason === '调研', 'skipped 决策 → skipped');
ok(r.expired[0] && r.expired[0].session === 's-exp', '超过 14 天 → expired');
ok(covered['s-dated'], '没有 occurred_at 时用 date 判日');
ok(!r.pending.some((x) => x.session === 's-quiet') && !r.covered.some((x) => x.session === 's-quiet'), 'quiet 桶不进任何列表');

const childInput = {
  now: '2026-12-07T12:00:00+08:00',
  cfg: { startDay: '2026-11-01' },
  buckets: [
    bucket({ session: 'parent', day: '2026-12-06', tier: 'B', gitCommits: 0, assistantTextChars: 4000, userTurns: 2, toolCalls: 12 }),
    bucket({ session: 'child', day: '2026-12-06', tier: 'child', gitCommits: 2, parentSession: 'parent', delegationDepth: 1 })
  ],
  reports: [], decisions: []
};
const cr = buildCoverage(childInput);
ok(cr.pending.length === 1 && cr.pending[0].session === 'parent' && cr.pending[0].tier === 'A', '子会话 commit 并回父桶后判 A');
ok(cr.pending[0].viaChild[0] === 'child', 'pending 里保留 viaChild 证据');

const startInput = buildCoverage({
  now: '2026-12-07T12:00:00+08:00', cfg: { startDay: '2026-12-04' },
  buckets: [bucket({ session: 'old', day: '2026-12-03' })], reports: [], decisions: []
});
ok(startInput.pending.length === 0, 'coverage start 之前的桶不产生 pending');

console.log('SEAM N: ' + passed + ' PASS');
