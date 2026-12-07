'use strict';
/* 缝 R：MCP 端到端（list_pending / record_skip / 报告覆盖）。
 * 真实 stdio JSON-RPC：候选 → 跳过 → 幂等 → 补录 save_report → covered。 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');
const assert = require('assert');

if (typeof zlib.zstdCompressSync !== 'function') {
  console.log('SEAM R: SKIP（node ' + process.version + ' 无 zlib.zstdCompressSync）');
  process.exit(0);
}

const SERVER = path.join(__dirname, '..', 'server', 'mcp-server.js');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-r-'));
const SESS = path.join(TMP, 'sessions', '--D-demo--', 'session-rrrr0001');
const DATA = path.join(TMP, 'data');
fs.mkdirSync(SESS, { recursive: true });
fs.mkdirSync(path.join(DATA, 'reports'), { recursive: true });

const t = (s) => Date.parse(s);
const line = (o) => JSON.stringify(o) + '\n';
const text = [
  line({ type: 'session', version: 4, id: 'session-rrrr0001', createdAt: t('2026-12-06T10:00:00+08:00'), cwd: 'D:\\dsh', delegationDepth: 0 }),
  line({ type: 'session/title', time: t('2026-12-06T10:00:01+08:00'), data: { title: '端到端交付' } }),
  line({ type: 'user/message', time: t('2026-12-06T10:01:00+08:00'), data: { content: [{ type: 'text', text: '修好它' }], source: { kind: 'user' } } }),
  line({ type: 'tool/call', time: t('2026-12-06T10:02:00+08:00'), data: { name: 'ops_bash', arguments: '{"command":"git commit -m fix"}' } })
].join('');
fs.writeFileSync(path.join(SESS, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(text, 'utf8')));

const child = spawn(process.execPath, [SERVER], {
  env: Object.assign({}, process.env, { FUPAN_DATA_DIR: DATA, FUPAN_SESSIONS_DIR: path.join(TMP, 'sessions') }),
  stdio: ['pipe', 'pipe', 'pipe']
});
const rl = readline.createInterface({ input: child.stdout });
const waiting = [];
rl.on('line', (raw) => { const w = waiting.shift(); if (w) w(JSON.parse(raw)); });
let nextId = 1;
function rpc(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('MCP 超时: ' + method)), 30000);
    waiting.push((msg) => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: id, method: method, params: params || {} }) + '\n');
  });
}
async function call(name, args) {
  const msg = await rpc('tools/call', { name: name, arguments: args || {} });
  const textOut = msg.result && msg.result.content && msg.result.content[0] && msg.result.content[0].text;
  return { isError: !!(msg.result && msg.result.isError), body: textOut ? JSON.parse(textOut) : null, raw: msg };
}

(async () => {
  let passed = 0;
  const ok = (cond, label) => { assert.ok(cond, label); passed++; };
  try {
    const init = await rpc('initialize', { protocolVersion: '2025-06-18' });
    ok(init.result && init.result.serverInfo && init.result.serverInfo.name === 'fupan', 'initialize 正常');
    const tools = await rpc('tools/list', {});
    const names = tools.result.tools.map((x) => x.name);
    ok(names.includes('list_pending') && names.includes('record_skip'), 'tools/list 暴露 list_pending / record_skip');

    const before = await call('list_pending', { days: 14 });
    ok(before.isError === false && before.body.count === 1, 'list_pending 找到 1 个候选');
    ok(before.body.pending[0].session === 'session-rrrr0001' && before.body.pending[0].day === '2026-12-06', '候选带 session/day');
    ok(before.body.pending[0].gitCommits === 1 && before.body.pending[0].tier === 'A', '候选带证据（commit / tier）');

    const skipped = await call('record_skip', { session: 'session-rrrr0001', day: '2026-12-06', reason: '调研讨论，没有可验收变更' });
    ok(skipped.isError === false && skipped.body.ok === true && skipped.body.duplicate === false, 'record_skip 写入成功');
    const afterSkip = await call('list_pending', { days: 14 });
    ok(afterSkip.body.count === 0 && afterSkip.body.counts.skipped === 1, '跳过之后 pending 消失');
    const again = await call('record_skip', { session: 'session-rrrr0001', day: '2026-12-06', reason: '调研讨论，没有可验收变更' });
    ok(again.body.duplicate === true, '重复跳过幂等');

    const saved = await call('save_report', {
      date: '2026-12-06', session: 'session-rrrr0001', source: 'backfill',
      title: '补录端到端交付', summary: '端到端验证补录后候选自动消失',
      stages: { what: '补录一条 12-06 的交付' }, provenance: 'seam-r 端到端',
      occurred_at: '2026-12-06T10:00:00+08:00'
    });
    ok(saved.isError === false && saved.body.ok === true, 'save_report 补录成功（' + JSON.stringify(saved.body && saved.body.error) + '）');
    const afterReport = await call('list_pending', { days: 14 });
    ok(afterReport.body.count === 0 && afterReport.body.counts.covered >= 1, '报告落库后 covered 覆盖 pending');

    console.log('SEAM R: ' + passed + ' PASS');
  } catch (e) {
    console.error('SEAM R FAILED: ' + (e && e.stack || e));
    process.exitCode = 1;
  } finally {
    child.kill();
  }
})();
