'use strict';
/* 缝 K：会话活动分桶（lib/session-activity.js）。
 * 旧实现按 lastTime 把整场会话算一天：跨天会话会把 12-06 的活归到 12-07；
 * 挂起标签页补一条 runtime-context 还能把日期再推一天。这里用纯文本事件验证：
 *   - 按事件 time 分到北京日，跨午夜切成两个桶；
 *   - 只有 runtime-context 的一天不建桶；
 *   - 没有 time 的事件计入总量但不进桶；
 *   - 候选分级 A / quiet。 */
const assert = require('assert');
const { scanText, classifyBucket } = require('../lib/session-activity.js');

const t = (s) => Date.parse(s);
const line = (o) => JSON.stringify(o) + '\n';
const DAY1 = '2026-12-06';
const DAY2 = '2026-12-07';

const text = [
  line({ type: 'session', version: 4, id: 'session-kkkk0001', createdAt: t('2026-12-06T09:00:00+08:00'), cwd: 'D:\\dsh', delegationDepth: 0 }),
  line({ type: 'session/title', time: t('2026-12-06T09:01:00+08:00'), data: { title: '跨天会话' } }),
  line({ type: 'user/message', time: t('2026-12-06T10:00:00+08:00'), data: { content: [{ type: 'text', text: '先修这个' }], source: { kind: 'user' } } }),
  line({ type: 'tool/call', time: t('2026-12-06T10:05:00+08:00'), data: { name: 'write', arguments: '{"file_path":"a.js"}' } }),
  line({ type: 'tool/call', time: t('2026-12-06T10:05:30+08:00'), data: { name: 'ops_bash', arguments: '{"command":"git commit -m fix"}' } }),
  line({ type: 'tool/ptc-dispatch-start', time: t('2026-12-06T10:06:00+08:00'), data: { name: 'mcp__fupan__save_report', arguments: { title: 'x' } } }),
  line({ type: 'tool/result', time: t('2026-12-06T10:06:01+08:00'), data: { message: { role: 'tool', content: [{ type: 'text', text: '{"ok":true,"id":"r1"}' }] } } }),
  /* 23:59 仍属于 12-06 */
  line({ type: 'assistant/message', time: t('2026-12-06T23:59:00+08:00'), data: { message: { role: 'assistant', content: [{ type: 'text', text: '收尾' }] } } }),
  /* 过了午夜 → 12-07 */
  line({ type: 'user/message', time: t('2026-12-07T00:01:00+08:00'), data: { content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } } }),
  line({ type: 'assistant/message', time: t('2026-12-07T00:02:00+08:00'), data: { message: { role: 'assistant', content: [{ type: 'text', text: '好的' }] } } }),
  /* 只有系统注入的一天：不能建桶 */
  line({ type: 'user/message', time: t('2026-12-08T09:00:00+08:00'), data: { content: [{ type: 'text', text: '标签页恢复' }], source: { kind: 'runtime-context' } } }),
  /* 没有 time：计入会话总量，但不能进桶 */
  line({ type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '无时间戳' }] } } })
].join('');

const r = scanText(text);
let passed = 0;
const ok = (cond, label) => { assert.ok(cond, label); passed++; };

ok(Object.keys(r.days).length === 2, '两个有活动的日子各一个桶（实际 ' + Object.keys(r.days).join(',') + '）');
ok(r.days[DAY1] && r.days[DAY1].userTurns === 1, '12-06 桶有 1 轮真实用户');
ok(r.days[DAY1] && r.days[DAY1].fileMutations === 1, '12-06 桶记住 1 次文件写入');
ok(r.days[DAY1] && r.days[DAY1].saveDispatches === 1 && r.days[DAY1].saveOks === 1, '12-06 桶：1 次保存派发、1 次成功');
ok(r.days[DAY2] && r.days[DAY2].userTurns === 1, '12-07 桶有 1 轮真实用户（没有被 12-06 吞掉）');
ok(!r.days['2026-12-08'], '只有 runtime-context 的 12-08 不建桶');
ok(r.totals.userTurns === 2, '系统注入不计入用户轮');
ok(r.totals.assistantMsgs === 3, '无 time 的助手消息仍计入会话总量');
ok(r.days[DAY1].title === '跨天会话', '桶带上会话标题');
ok(classifyBucket(r.days[DAY1], r.meta) === 'A', '有 git commit + 1 轮用户 → Tier A');
ok(classifyBucket({ gitCommits: 0, workspaceChanges: 2, fileMutations: 5, userTurns: 3, assistantTextChars: 100, toolCalls: 20 }, r.meta) === 'quiet', '只有文件写入没有提交 → quiet（A 只认 commit）');
ok(classifyBucket(r.days[DAY2], r.meta) === 'quiet', '只有两句话的 12-07 → quiet');
ok(classifyBucket(r.days[DAY1], { delegationDepth: 1 }) === 'child', '子代理不单独出候选');
ok(classifyBucket({ gitCommits: 0, workspaceChanges: 0, fileMutations: 0, userTurns: 9, assistantTextChars: 3199, toolCalls: 58 }, r.meta) === 'B', '长结论达到阈值 → Tier B');
ok(classifyBucket({ gitCommits: 0, workspaceChanges: 0, fileMutations: 0, userTurns: 9, assistantTextChars: 2999, toolCalls: 58 }, r.meta) === 'quiet', '差一个字不判 Tier B');

console.log('SEAM K: ' + passed + ' PASS');
