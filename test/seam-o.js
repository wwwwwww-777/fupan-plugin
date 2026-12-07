'use strict';
/* 缝 O：跳过决策库（server/decisions.js）。
 * 一条一个文件、空理由拒绝、同理由幂等、改理由追加 history、原子写无残留。 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { recordSkip } = require('../server/decisions.js');
const { loadDecisions } = require('../server/coverage.js');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-o-'));
let passed = 0;
const ok = (cond, label) => { assert.ok(cond, label); passed++; };

const bad = recordSkip(DIR, { session: 'session-oooo', day: '2026-12-06', reason: '   ' });
ok(bad.ok === false && /reason/.test(bad.errors.join('')), '空理由拒绝');

const first = recordSkip(DIR, { session: 'session-oooo', day: '2026-12-06', reason: '调研讨论', now: '2026-12-07T21:00:00+08:00' });
ok(first.ok === true && first.duplicate === false, '首次写跳过成功');
ok(fs.existsSync(first.path), '决策文件落在 decisions/<月>/ 下');
const rec = JSON.parse(fs.readFileSync(first.path, 'utf8'));
ok(rec.status === 'skipped' && rec.reason === '调研讨论' && rec.decided_by === 'user', '字段完整');
ok(Array.isArray(rec.history) && rec.history.length === 0, '首次 history 为空');
const leftovers = fs.readdirSync(path.dirname(first.path)).filter((f) => f.indexOf('.tmp-') >= 0);
ok(leftovers.length === 0, '原子写没有残留临时文件');

const dup = recordSkip(DIR, { session: 'session-oooo', day: '2026-12-06', reason: '调研讨论' });
ok(dup.ok === true && dup.duplicate === true, '同理由重复写幂等');
ok(JSON.parse(fs.readFileSync(first.path, 'utf8')).history.length === 0, '幂等写不追加 history');

const changed = recordSkip(DIR, { session: 'session-oooo', day: '2026-12-06', reason: '改为：没有可验收变更', now: '2026-12-08T21:00:00+08:00' });
ok(changed.ok === true && changed.duplicate === false, '改理由会更新');
const rec2 = JSON.parse(fs.readFileSync(changed.path, 'utf8'));
ok(rec2.reason === '改为：没有可验收变更' && rec2.history.length === 1 && rec2.history[0].reason === '调研讨论', '旧记录进 history');

const corruptDir = path.join(DIR, 'decisions', '2026-12');
fs.writeFileSync(path.join(corruptDir, 'broken.json'), '{not json');
const loaded = loadDecisions(DIR);
ok(loaded.decisions.length === 1 && loaded.corrupt.length === 1, '坏决策文件不静默丢，按 corrupt 返回');

const future = recordSkip(DIR, { session: 'session-oooo', day: '2099-01-01', reason: '未来' });
ok(future.ok === false && /未来/.test(future.errors.join('')), '拒绝跳过未来日期');

/* 同键坏文件：重写前必须隔离，不能直接覆盖 */
const target = recordSkip(DIR, { session: 'session-corrupt', day: '2026-12-06', reason: '先写一条' });
fs.writeFileSync(target.path, '{broken');
const repaired = recordSkip(DIR, { session: 'session-corrupt', day: '2026-12-06', reason: '修好再写' });
ok(repaired.ok === true && repaired.duplicate === false, '坏文件可重写');
const quarantined = fs.readdirSync(path.dirname(target.path)).filter((f) => f.indexOf('.corrupt-') >= 0);
ok(quarantined.length === 1, '坏文件被隔离保留（数据只增不毁）');
ok(JSON.parse(fs.readFileSync(target.path, 'utf8')).reason === '修好再写', '新决策内容正确');

console.log('SEAM O: ' + passed + ' PASS');
