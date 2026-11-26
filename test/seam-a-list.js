'use strict';
/* 缝 A2：list_reports — 播种日文件 + 真实子进程查询（含损坏文件告警）。 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const SERVER = path.join(__dirname, '..', 'server', 'mcp-server.js');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-a-list-'));

function seed(file, reports) {
  fs.writeFileSync(path.join(DATA_DIR, 'reports', file), JSON.stringify({ date: file.slice(0, 10), reports }, null, 2));
}

fs.mkdirSync(path.join(DATA_DIR, 'reports'), { recursive: true });
seed('2026-01-20.json', [
  { id: '2026-01-20_a1', hash: 'a1', title: 'A1', created_at: '2026-01-20T10:00:00.000Z', session: 'session-alpha', stages: { what: 'w' }, methodology_tags: ['tdd'] },
  { id: '2026-01-20_a2', hash: 'a2', title: 'A2', created_at: '2026-01-20T11:00:00.000Z', session: 'session-beta', stages: { why: 'y' }, methodology_tags: ['tdd'] }
]);
seed('2026-01-21.json', [
  { id: '2026-01-21_b1', hash: 'b1', title: 'B1', created_at: '2026-01-21T09:00:00.000Z', session: 'session-alpha', stages: { how: 'h' }, methodology_tags: [] }
]);
fs.writeFileSync(path.join(DATA_DIR, 'reports', '2026-01-22.json'), '{oops');

const child = spawn(process.execPath, [SERVER], {
  env: Object.assign({}, process.env, { FUPAN_DATA_DIR: DATA_DIR }),
  stdio: ['pipe', 'pipe', 'inherit']
});

let seq = 0;
const pending = new Map();
let buf = '';
child.stdout.on('data', (chunk) => {
  buf += chunk.toString('utf8');
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    const settle = pending.get(msg.id);
    if (settle) { pending.delete(msg.id); settle(msg); }
  }
});
const call = (method, params) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, (msg) => (msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)));
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\n');
});
const list = (args) => call('tools/call', { name: 'list_reports', arguments: args }).then((r) => JSON.parse(r.content[0].text));

async function main() {
  let passed = 0;
  const ok = (cond, label) => { assert.ok(cond, label); passed++; };

  const all = await list({});
  ok(all.ok === true && all.count === 3, '全量 3 条（损坏文件不计入）');
  ok(all.reports[0].id.startsWith('2026-01-21'), '新的在前');
  ok(/2026-01-22\.json 无法解析/.test((all.warnings || []).join(';')), '损坏文件给出告警而非静默跳过');

  const ranged = await list({ from: '2026-01-20', to: '2026-01-20' });
  ok(ranged.count === 2 && ranged.reports.every((r) => r.date === '2026-01-20'), '日期区间过滤（含端点）');

  const bySession = await list({ session: 'session-alpha' });
  ok(bySession.count === 2 && bySession.reports.every((r) => r.session === 'session-alpha'), '会话精确过滤');

  const bad = await call('tools/call', { name: 'list_reports', arguments: { from: '2026/01/20' } });
  ok(bad.isError === true && /YYYY-MM-DD/.test(bad.content[0].text), '非法日期格式被拒');

  const vm = all.view_model;
  ok(vm.days.length === 2 && vm.days[0].date === '2026-01-21' && vm.days[0].items.length === 1, '视图模型按天分组倒序');
  ok(vm.days[1].items[0].title === 'A2' && vm.days[1].items[0].report.stages.why === 'y', '组内时间倒序且内嵌完整报告');

  const limited = await list({ limit: 1 });
  ok(limited.count === 1, 'limit 生效');

  const none = await list({ from: '2020-01-01', to: '2020-01-02' });
  ok(none.count === 0 && JSON.stringify(none.view_model) === '{"days":[],"tags":[]}', '空区间优雅返回');

  console.log('SEAM A-LIST: ' + passed + ' PASS');
  child.kill();
  process.exit(0);
}

main().catch((e) => { console.error('SEAM A-LIST FAIL:', e.message); child.kill(); process.exit(1); });
