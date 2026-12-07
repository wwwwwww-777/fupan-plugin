'use strict';
/* 缝 L：扫描器的保存计数（旧实现只数 tool/call，DSH 的 MCP 调用在 ptc-dispatch-start，
 * 导致 fupanSaves 对所有会话恒为 0）。fixture 里两次 save_report 派发：一次成功、一次失败。
 * 断言：fupanSaves=2、saveOks=1，并且按日桶里也记到 12-06。 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const assert = require('assert');

if (typeof zlib.zstdCompressSync !== 'function') {
  console.log('SEAM L: SKIP（node ' + process.version + ' 无 zlib.zstdCompressSync）');
  process.exit(0);
}

const SCANNER = path.join(__dirname, '..', 'tools', 'scan-sessions.js');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-l-'));
const SESS = path.join(TMP, 'sessions', '--D-test--', 'session-llll0001');
const DATA = path.join(TMP, 'data');
fs.mkdirSync(SESS, { recursive: true });
fs.mkdirSync(path.join(DATA, 'reports'), { recursive: true });

const t = (s) => Date.parse(s);
const line = (o) => JSON.stringify(o) + '\n';
const text = [
  line({ type: 'session', version: 4, id: 'session-llll0001', createdAt: t('2026-12-06T10:00:00+08:00'), cwd: 'D:\\dsh', delegationDepth: 0 }),
  line({ type: 'user/message', time: t('2026-12-06T10:01:00+08:00'), data: { content: [{ type: 'text', text: '存一条复盘' }], source: { kind: 'user' } } }),
  line({ type: 'tool/call', time: t('2026-12-06T10:02:00+08:00'), data: { name: 'run_code', arguments: '{"code":"return 1"}' } }),
  /* 第一次：成功 */
  line({ type: 'tool/ptc-dispatch-start', time: t('2026-12-06T10:03:00+08:00'), data: { name: 'mcp__fupan__save_report', arguments: { title: 'A' } } }),
  line({ type: 'tool/ptc-dispatch', time: t('2026-12-06T10:03:01+08:00'), data: { name: 'mcp__fupan__save_report', arguments: { title: 'A' } } }),
  /* DSH 的真实形状：MCP 结果又被包了一层 content 数组，ok 藏在里面 */
  line({ type: 'tool/result', time: t('2026-12-06T10:03:02+08:00'), data: { message: { role: 'tool', content: [{ type: 'text', text: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ ok: true, id: '2026-12-06_x' }) }] }) }] } } }),
  /* 第二次：服务端拒绝 */
  line({ type: 'tool/ptc-dispatch-start', time: t('2026-12-06T10:04:00+08:00'), data: { name: 'mcp__fupan__save_report', arguments: { title: 'B' } } }),
  line({ type: 'tool/result', time: t('2026-12-06T10:04:01+08:00'), data: { message: { role: 'tool', content: [{ type: 'text', text: '{"ok":false,"error":"date is future"}' }] } } })
].join('');
fs.writeFileSync(path.join(SESS, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(text, 'utf8')));

const jsonOut = path.join(TMP, 'scan.json');
const r = spawnSync(process.execPath, [SCANNER, '--sessions-dir', path.join(TMP, 'sessions'), '--data-dir', DATA, '--json', jsonOut, '--out', path.join(TMP, 'scan.md')], { encoding: 'utf8' });
let passed = 0;
const ok = (cond, label) => { assert.ok(cond, label); passed++; };
ok(r.status === 0, '扫描器退出码 0（stderr: ' + (r.stderr || '').slice(0, 200) + '）');
const detail = JSON.parse(fs.readFileSync(jsonOut, 'utf8'));
const s = detail.rows[0].stats;
ok(s.fupanSaves === 2, '两次 save_report 派发都数到（旧实现数 tool/call 得 0）');
ok(s.saveOks === 1, '只把 {"ok":true} 那次算成功（结果是嵌套 content，需递归剥开）');
ok(s.days && s.days['2026-12-06'] && s.days['2026-12-06'].saveDispatches === 2, '按日桶也记到 2 次派发');
ok(s.days['2026-12-06'].saveOks === 1, '按日桶的成功数正确');

console.log('SEAM L: ' + passed + ' PASS');
