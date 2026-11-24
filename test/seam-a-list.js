'use strict';
/* 缝 A（查询）：spawn 真实 server 子进程，验证 list_reports 的过滤与视图模型 */
const { spawn } = require('child_process');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const SERVER = path.join(__dirname, '..', 'server', 'mcp-server.js');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-a-list-'));

function today() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function start() {
  const child = spawn(process.execPath, [SERVER], { env: Object.assign({}, process.env, { FUPAN_DATA_DIR: DATA }) });
  const pending = new Map();
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    }
  });
  let nextId = 1;
  const call = (method, params) => new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const notify = (method) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n');
  return { child, call, notify };
}

const list = (s, args) => s.call('tools/call', { name: 'list_reports', arguments: args });
const save = (s, args) => s.call('tools/call', { name: 'save_report', arguments: args });
const body = (r) => JSON.parse(r.result.content[0].text);

(async () => {
  const s = start();
  let passed = 0;

  await s.call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } });
  s.notify('notifications/initialized');

  // 1. tools/list 同时列出两个工具
  const tl = await s.call('tools/list', {});
  const names = tl.result.tools.map(t => t.name);
  assert.ok(names.includes('save_report') && names.includes('list_reports'), '两个工具都列出: ' + names);
  passed++;

  // 2. 造数据：2 份 alpha 会话 + 1 份 beta 会话
  await save(s, { title: 'alpha 交付一', stages: { decision: 'A' }, provenance: 'p1', session: 'sess-alpha', methodology_tags: ['聚类x'], load_bearing: ['decision'] });
  await save(s, { title: 'alpha 交付二', stages: { iterations: 'B' }, provenance: 'p2', session: 'sess-alpha', methodology_tags: ['聚类y'] });
  await save(s, { title: 'beta 交付', stages: { verification: 'C' }, provenance: 'p3', session: 'sess-beta' });

  // 3. 无过滤 → 3 条
  const all = body(await list(s, {}));
  assert.strictEqual(all.ok, true);
  assert.strictEqual(all.count, 3);
  passed++;

  // 4. 会话过滤 → 2 条且都是 alpha
  const alpha = body(await list(s, { session: 'sess-alpha' }));
  assert.strictEqual(alpha.count, 2);
  assert.ok(alpha.reports.every(r => r.session === 'sess-alpha'));
  passed++;

  // 5. 空结果优雅返回
  const none = body(await list(s, { from: '2000-01-01', to: '2000-12-31' }));
  assert.strictEqual(none.ok, true);
  assert.strictEqual(none.count, 0);
  assert.deepStrictEqual(none.view_model.days, []);
  passed++;

  // 6. 种子历史数据（直接写 day 文件），跨日区间过滤
  fs.writeFileSync(path.join(DATA, 'reports', '2026-01-15.json'), JSON.stringify({
    date: '2026-01-15',
    reports: [{ id: '2026-01-15_seed01', hash: 'seed01', title: '种子交付（历史）', stages: { decision: 'x' }, load_bearing: ['decision'], provenance: 'fixture', methodology_tags: ['种子'], session: 'seed', created_at: '2026-01-15T10:00:00.000Z' }]
  }));
  const jan = body(await list(s, { from: '2026-01-01', to: '2026-01-31' }));
  assert.strictEqual(jan.count, 1);
  assert.strictEqual(jan.reports[0].title, '种子交付（历史）');
  assert.strictEqual(jan.view_model.days[0].date, '2026-01-15');
  passed++;

  // 7. 跨区间（历史→今天）→ 4 条
  const span = body(await list(s, { from: '2026-01-01', to: today() }));
  assert.strictEqual(span.count, 4);
  passed++;

  // 8. 视图模型字段完整（按天分组、组内倒序、字段齐）
  const vmAll = body(await list(s, {}));
  const today0 = vmAll.view_model.days[0];
  assert.strictEqual(today0.date, today());
  const item = today0.items[0];
  for (const k of ['id', 'title', 'time', 'load_bearing', 'methodology_tags', 'session', 'report']) {
    assert.ok(item[k] !== undefined, '视图模型项缺字段 ' + k);
  }
  assert.ok(vmAll.view_model.tags.includes('聚类x') && vmAll.view_model.tags.includes('聚类y'), '标签聚合');
  passed++;

  // 9. 非法日期格式被拒
  const bad = await list(s, { from: '2026/01/01' });
  assert.strictEqual(bad.result.isError, true);
  passed++;

  s.child.kill();
  console.log('SEAM A(list): ' + passed + '/8 PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
