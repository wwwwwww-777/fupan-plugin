'use strict';
/* 缝 C：视图模型纯函数 — (reports) → view model；标签表（四问/旧八阶段 → 中文）。 */
const assert = require('assert');
const vm = require('../server/view-model');
const dates = require('../server/dates.js');
const { buildViewModel, stageLabel, orderedStageKeys, STAGE_ORDER, firstSentence, summaryOf, TAG_VOCAB, TAG_IDS } = vm;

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

// v0.6：一句话结论 + 受控方法词表
ok(firstSentence('第一句。第二句。') === '第一句', 'firstSentence 取首句并去尾标点');
ok(firstSentence('没有句号的一句话') === '没有句号的一句话', 'firstSentence 无标点时整段返回');
ok(firstSentence('') === '' && firstSentence(null) === '', 'firstSentence 空值安全');
ok(summaryOf({ title: 'T', summary: '  写好的结论  ', stages: { what: '这是 what 的第一句。后面还有' } }) === '写好的结论', 'summaryOf 优先用 summary 字段');
ok(summaryOf({ title: 'T', stages: { what: '这是 what 的第一句。后面还有' } }) === '这是 what 的第一句', 'summaryOf 存量兜底：what 首句');
ok(summaryOf({ title: 'T', stages: { verify: '只有验证段' } }) === '只有验证段', 'summaryOf 兜底到首个非空段');
ok(summaryOf({ title: 'T' }) === 'T', 'summaryOf 无内容时回落到标题（绝不留白）');
ok(Array.isArray(TAG_VOCAB) && TAG_VOCAB.length === 11, '受控方法词表 11 项');
ok(TAG_IDS.length === TAG_VOCAB.length && TAG_IDS.indexOf('测试先行') >= 0, 'TAG_IDS 与词表一一对应');
// -- v0.15 分组日顺序：occurred_at → date/id → created_at（回填稿按交付日分组，不按导入日）--
const vmDay = buildViewModel([
  { id: '2026-09-03_scan1', title: '九月扫描稿', created_at: '2026-11-26T14:00:00.000Z', date: '2026-09-03', stages: { what: 'w' } },
  { id: '2026-11-30_live1', title: '十一月当场稿', created_at: '2026-11-30T09:00:00.000Z', date: '2026-11-30', stages: { what: 'w' } }
]);
ok(vmDay.days.length === 2, '扫描稿与当场稿按各自日期分两天');
ok(vmDay.days.some((d) => d.date === '2026-09-03' && d.items[0].title === '九月扫描稿'), '没有 occurred_at 的回填稿归到 date（9 月），不再挤到导入日（11-26）');
const vmLegacy = buildViewModel([{ id: '2026-01-11_nodate', title: '老日文件拆出来的', created_at: '2026-11-26T14:00:00.000Z', stages: { what: 'w' } }]);
ok(vmLegacy.days[0].date === '2026-01-11', '没有 date 字段的老记录用 id 前缀的日期分组');

const vm6 = buildViewModel([{ id: 'x', title: '无 summary 的存量', created_at: '2026-11-24T09:00:00.000Z', stages: { what: '存量首句。其余' } }]);
ok(vm6.days[0].items[0].summary === '存量首句', '视图模型 item 带 summary（服务端算好，面板直接用）');
ok(Array.isArray(view.tags) && view.tags.length === 3, '视图模型标签聚合去重（x/y/z 三个）');

// v0.14 修复：时间列与组内排序一律 occurred_at 优先（回填稿的 created_at 是导入时刻）
const vmOcc = buildViewModel([
  { id: '2026-11-24_dddd', title: '晚导入', created_at: '2026-11-30T10:00:00.000Z', occurred_at: '2026-09-01T10:00:00.000Z', date: '2026-11-24' },
  { id: '2026-11-24_eeee', title: '早导入', created_at: '2026-11-25T10:00:00.000Z', occurred_at: '2026-10-01T10:00:00.000Z', date: '2026-11-24' }
]);
ok(vmOcc.days[0].items[0].title === '早导入', '组内排序用 occurred_at（回填稿按交付时间排，不按导入时间）');
ok(vmOcc.days[0].items[0].time === '2026-10-01T10:00:00.000Z', 'time 字段用 occurred_at');

// -- v0.15.1 时区口径：UTC ISO 按北京日期归天，不按 UTC 日期（dates.js 是唯一来源）--
ok(dates.shanghaiDay('2026-01-20T16:30:00.000Z') === '2026-01-21', '北京 1-21 00:30（UTC 20 日 16:30）归 1-21，不归 UTC 日期 1-20');
ok(dates.shanghaiDay('2026-12-01T04:43:33.480Z') === '2026-12-01', '北京 12:43 归同一天');
ok(dates.shanghaiDay('2026-01-20T04:43:00+08:00') === '2026-01-20', '带 +08:00 的按北京换算');
ok(dates.shanghaiDay('2026-09-03T00:00:00') === '2026-09-03', '无时区标记的取字面日期（回填稿的零点兜底）');
ok(dates.shanghaiDay('') === '' && dates.shanghaiDay('昨天') === '', '不合法输入返回空串');
ok(/^\d{4}-\d{2}-\d{2}$/.test(dates.shanghaiShift(-1)), 'shanghaiShift(-1) 是合法日期（补发窗口的昨天）');
const vmTz = buildViewModel([
  { id: '2026-01-21_earlybird', title: '凌晨零点半的交付', created_at: '2026-01-20T16:30:00.000Z', occurred_at: '2026-01-20T16:30:00.000Z', date: '2026-01-21', stages: { what: 'w' } }
]);
ok(vmTz.days[0].date === '2026-01-21', '北京 0~8 点的交付按北京日期分组（面板不归到 UTC 昨天）');

console.log('SEAM C: ' + passed + ' PASS');
