'use strict';
/* 缝 C：视图模型纯函数 — (reports) → view model；标签表（四问/旧八阶段 → 中文）。 */
const assert = require('assert');
const vm = require('../server/view-model');
const { buildViewModel, stageLabel, orderedStageKeys, STAGE_ORDER } = vm;

const sample = [
  { id: '2026-11-23_aaaa', title: 'B交付', created_at: '2026-11-23T10:00:00.000Z', date: '2026-11-23', load_bearing: ['why'], methodology_tags: ['x'], session: 's1', stages: { why: 'd' } },
  { id: '2026-11-24_bbbb', title: 'A交付', created_at: '2026-11-24T09:00:00.000Z', date: '2026-11-24', load_bearing: [], methodology_tags: ['y'], session: 's2' },
  { id: '2026-11-24_cccc', title: 'C交付', created_at: '2026-11-24T08:00:00.000Z', date: '2026-11-24', load_bearing: ['how'], methodology_tags: ['x', 'z'], session: 's1' }
];

let passed = 0;
const ok = (cond, label) => { assert.ok(cond, label); passed++; };

const view = buildViewModel(sample);
ok(view.days.length === 2, '按天分组');
ok(view.days[0].date === '2026-11-24', '天倒序');
ok(view.days[0].items.length === 2, '今日两条');
ok(view.days[0].items[0].title === 'A交付', '组内时间倒序');
const it = view.days[0].items[0];
for (const k of ['id', 'title', 'time', 'load_bearing', 'methodology_tags', 'session', 'report']) {
  assert.ok(it[k] !== undefined, '缺字段 ' + k);
}
ok(JSON.stringify(buildViewModel([])) === '{"days":[],"tags":[]}', '空输入优雅');

ok(stageLabel('what') === '是什么' && stageLabel('iterations') === '试错与转折' && stageLabel('zzz') === 'zzz', 'stageLabel：四问/旧格式/未知键');
ok(JSON.stringify(orderedStageKeys({ verify: 'v', what: 'w', decision: 'd', how: 'h' })) === JSON.stringify(['what', 'how', 'verify', 'decision']), 'orderedStageKeys：四问在前，旧格式键跟随');
ok(JSON.stringify(STAGE_ORDER) === JSON.stringify(['what', 'how', 'why', 'verify']), 'STAGE_ORDER 常量');

console.log('SEAM C: ' + passed + ' PASS');
