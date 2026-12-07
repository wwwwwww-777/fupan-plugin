'use strict';
/* 缝 M：候选边界 + 子会话并入父会话（纯函数，不读盘）。
 * Tier A 只认 git commit；Tier B 三个阈值各卡一次；子会话信号并回父桶取最大值。 */
const assert = require('assert');
const { classifyBucket } = require('../lib/session-activity.js');
const { rollupBuckets } = require('../server/coverage.js');

let passed = 0;
const ok = (cond, label) => { assert.ok(cond, label); passed++; };
const b = (over) => Object.assign({ gitCommits: 0, workspaceChanges: 0, fileMutations: 0, userTurns: 0, assistantTextChars: 0, toolCalls: 0 }, over);
const meta = { delegationDepth: 0 };

ok(classifyBucket(b({ gitCommits: 1, userTurns: 1 }), meta) === 'A', 'commit + 1 轮 → A');
ok(classifyBucket(b({ gitCommits: 1, userTurns: 0 }), meta) === 'quiet', 'commit 但 0 轮用户 → quiet');
ok(classifyBucket(b({ fileMutations: 9, workspaceChanges: 3, userTurns: 5 }), meta) === 'quiet', '只有文件写入没有 commit → quiet');
ok(classifyBucket(b({ assistantTextChars: 3000, userTurns: 2, toolCalls: 10 }), meta) === 'B', '3000 字 / 2 轮 / 10 工具 → B');
ok(classifyBucket(b({ assistantTextChars: 2999, userTurns: 2, toolCalls: 10 }), meta) === 'quiet', '2999 字 → quiet');
ok(classifyBucket(b({ assistantTextChars: 3000, userTurns: 1, toolCalls: 10 }), meta) === 'quiet', '1 轮 → quiet');
ok(classifyBucket(b({ assistantTextChars: 3000, userTurns: 2, toolCalls: 9 }), meta) === 'quiet', '9 工具 → quiet');
ok(classifyBucket(b({}), { delegationDepth: 1 }) === 'child', '子代理 → child');

const parent = Object.assign(b({ session: 'p', day: '2026-12-06', tier: 'quiet', userTurns: 2, assistantTextChars: 100 }), { parentSession: '', delegationDepth: 0, toolCalls: 3 });
const child = Object.assign(b({ session: 'c', day: '2026-12-06', tier: 'child', gitCommits: 3, userTurns: 9, toolCalls: 50, assistantTextChars: 40000 }), { parentSession: 'p', delegationDepth: 1 });
const rolled = rollupBuckets([parent, child]);
ok(rolled.length === 1, '子会话并回父桶后只剩一个桶');
ok(rolled[0].gitCommits === 3 && rolled[0].toolCalls === 50, '父桶取子会话的信号最大值');
ok(rolled[0].tier === 'A', '子会话的 commit 把父桶升到 A');
ok(rolled[0].viaChild.length === 1 && rolled[0].viaChild[0] === 'c', '记录 viaChild');
rollupBuckets([parent, child]);
ok(rolled[0].viaChild.length === 1 && !parent.viaChild, 'rollupBuckets 不改入参（二次调用不叠加 viaChild）');

const orphan = Object.assign(b({ session: 'o', day: '2026-12-07', tier: 'child', gitCommits: 1, userTurns: 2 }), { parentSession: 'missing', delegationDepth: 1 });
const rolled2 = rollupBuckets([orphan]);
ok(rolled2.length === 1 && rolled2[0].tier === 'A' && rolled2[0].orphanChild === true, '父桶不存在时子会话独立判定并标 orphanChild');

console.log('SEAM M: ' + passed + ' PASS');
