'use strict';
/* 缝 P：对账 CLI 的退出码与 JSON 形状（阶段 1）。
 * pending 时 exit 2、被报告覆盖后 exit 0、--dry-run 不写决策/marker。 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const assert = require('assert');

if (typeof zlib.zstdCompressSync !== 'function') {
  console.log('SEAM P: SKIP（node ' + process.version + ' 无 zlib.zstdCompressSync）');
  process.exit(0);
}

const CLI = path.join(__dirname, '..', 'tools', 'reconcile-coverage.js');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-p-'));
const SESS = path.join(TMP, 'sessions', '--D-demo--', 'session-pppp0001');
const DATA = path.join(TMP, 'data');
fs.mkdirSync(SESS, { recursive: true });
fs.mkdirSync(path.join(DATA, 'reports'), { recursive: true });

const t = (s) => Date.parse(s);
const line = (o) => JSON.stringify(o) + '\n';
const text = [
  line({ type: 'session', version: 4, id: 'session-pppp0001', createdAt: t('2026-12-06T10:00:00+08:00'), cwd: 'D:\\dsh', delegationDepth: 0 }),
  line({ type: 'session/title', time: t('2026-12-06T10:00:01+08:00'), data: { title: '演示交付' } }),
  line({ type: 'user/message', time: t('2026-12-06T10:01:00+08:00'), data: { content: [{ type: 'text', text: '修好它' }], source: { kind: 'user' } } }),
  line({ type: 'tool/call', time: t('2026-12-06T10:02:00+08:00'), data: { name: 'ops_bash', arguments: '{"command":"git commit -m fix"}' } })
].join('');
fs.writeFileSync(path.join(SESS, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(text, 'utf8')));

const run = (jsonName) => {
  const out = path.join(TMP, jsonName);
  const r = spawnSync(process.execPath, [CLI, '--sessions-dir', path.join(TMP, 'sessions'), '--data-dir', DATA, '--since', '2026-12-06', '--now', '2026-12-07T12:00:00+08:00', '--json', out, '--dry-run'], { encoding: 'utf8' });
  return { r: r, out: out, payload: fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null };
};

let passed = 0;
const ok = (cond, label) => { assert.ok(cond, label); passed++; };

const first = run('a.json');
ok(first.r.status === 2, '有 pending 时退出码 2（实际 ' + first.r.status + '，stderr ' + (first.r.stderr || '').slice(0, 160) + '）');
ok(first.payload && first.payload.counts.pending === 1, 'JSON 里 pending=1');
ok(first.payload.pending[0].session === 'session-pppp0001' && first.payload.pending[0].tier === 'A', 'pending 带 session/day/tier');
ok(first.payload.pending[0].day === '2026-12-06', '按事件 time 归到 12-06');
ok(!fs.existsSync(path.join(DATA, 'decisions')) && !fs.existsSync(path.join(DATA, 'coverage-pushed')), '--dry-run 不写 decisions / coverage-pushed');
ok(first.payload.sinceDay === '2026-12-06' && first.payload.meta.startDay === '2026-12-06', 'since 生效（startDay 抬到 12-06，等于桶日仍保留）');
ok((first.r.stdout || '').includes('候选 1'), '人类可读输出包含候选数');

/* 报告落库后：covered，退出码 0 */
fs.writeFileSync(path.join(DATA, 'reports', '2026-12-06.json'), JSON.stringify({ date: '2026-12-06', reports: [{ id: '2026-12-06_pppp', session: 'session-pppp0001', date: '2026-12-06' }] }));
const second = run('b.json');
ok(second.r.status === 0, '被报告覆盖后退出码 0（实际 ' + second.r.status + '）');
ok(second.payload.counts.pending === 0 && second.payload.counts.covered === 1, 'counts: pending 0 / covered 1');

/* doctor 只读对账状态文件，不重扫会话 */
const { doctor } = require('../tools/doctor.js');
fs.writeFileSync(path.join(DATA, 'coverage-last.json'), JSON.stringify({ generatedAt: Date.now(), counts: { pending: 2, undecodable: 1 }, pending: [{ day: '2026-12-05' }] }));
const doc = doctor({ dataDir: DATA });
const cp = doc.checks.find((c) => c.id === 'capture.pending');
const cu = doc.checks.find((c) => c.id === 'capture.undecodable');
ok(cp && cp.level === 'warn' && /2 处/.test(cp.detail) && /2026-12-05/.test(cp.detail), 'doctor 报 pending 数量与最早日期');
ok(cu && cu.level === 'warn' && /1 场/.test(cu.detail), 'doctor 报读不出的会话数');

console.log('SEAM P: ' + passed + ' PASS');
