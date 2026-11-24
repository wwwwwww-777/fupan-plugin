'use strict';
/* 缝 C：视图模型纯函数 — (reports) → view model */
const assert = require('assert');
const { buildViewModel } = require('../server/view-model');

const sample = [
  { id: '2026-11-23_aaaa', title: 'B交付', created_at: '2026-11-23T10:00:00.000Z', date: '2026-11-23', load_bearing: ['decision'], methodology_tags: ['x'], session: 's1', stages: { decision: 'd' } },
  { id: '2026-11-24_bbbb', title: 'A交付', created_at: '2026-11-24T09:00:00.000Z', date: '2026-11-24', load_bearing: [], methodology_tags: ['y'], session: 's2' },
  { id: '2026-11-24_cccc', title: 'C交付', created_at: '2026-11-24T08:00:00.000Z', date: '2026-11-24', load_bearing: ['iterations'], methodology_tags: ['x', 'z'], session: 's1' }
];

const vm = buildViewModel(sample);
assert.strictEqual(vm.days.length, 2, '按天分组');
assert.strictEqual(vm.days[0].date, '2026-11-24', '天倒序');
assert.strictEqual(vm.days[0].items.length, 2, '今日两条');
assert.strictEqual(vm.days[0].items[0].title, 'A交付', '组内时间倒序');
assert.strictEqual(vm.days[0].items[1].title, 'C交付');
const it = vm.days[0].items[0];
for (const k of ['id', 'title', 'time', 'load_bearing', 'methodology_tags', 'session', 'report']) {
  assert.ok(it[k] !== undefined, '缺字段 ' + k);
}
assert.deepStrictEqual(vm.tags, ['x', 'y', 'z'], '标签聚合排序');
assert.deepStrictEqual(vm.days[0].items[1].load_bearing, ['iterations'], '承重标记保留');

const empty = buildViewModel([]);
assert.deepStrictEqual(empty, { days: [], tags: [] }, '空输入优雅');

console.log('SEAM C: 8 PASS');
