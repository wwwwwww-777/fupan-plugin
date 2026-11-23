'use strict';
/* 缝 A：MCP 协议边界 — spawn 真实 server 子进程，走真实 JSON-RPC */
const { spawn } = require('child_process');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const SERVER = path.join(__dirname, '..', 'server', 'mcp-server.js');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-a-'));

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

(async () => {
  const s = start();
  let passed = 0;

  // 1. initialize 握手
  const init = await s.call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'seam-a-test', version: '0' } });
  assert.strictEqual(init.result.serverInfo.name, 'fupan');
  s.notify('notifications/initialized');
  passed++;

  // 2. tools/list 列出 save_report，描述含纪律与 gbrain 约定
  const list = await s.call('tools/list', {});
  const save = list.result.tools.find(t => t.name === 'save_report');
  assert.ok(save, 'save_report 已列出');
  assert.ok(save.description.includes('交付纪律'), '描述含交付纪律');
  assert.ok(save.description.includes('gbrain'), '描述含 gbrain capture 约定');
  passed++;

  const goodArgs = {
    title: '修复时区导致的空日报 bug',
    stages: { decision: '本地日期替代 UTC 计算日报边界', iterations: '先复现：构造跨 UTC 午夜数据；再隔离：仅改日期函数不改聚合逻辑' },
    provenance: '测试会话第 3-8 轮',
    methodology_tags: ['先复现再隔离'],
    load_bearing: ['decision', 'iterations']
  };

  // 3. 合法保存 → 落盘且内容完整
  const good = await s.call('tools/call', { name: 'save_report', arguments: goodArgs });
  const goodBody = JSON.parse(good.result.content[0].text);
  assert.strictEqual(goodBody.ok, true);
  assert.ok(goodBody.id, '返回标识');
  const files = fs.readdirSync(path.join(DATA, 'reports'));
  assert.strictEqual(files.length, 1, '一个按日文件');
  const stored = JSON.parse(fs.readFileSync(path.join(DATA, 'reports', files[0]), 'utf8'));
  assert.strictEqual(stored.reports.length, 1);
  assert.strictEqual(stored.reports[0].title, goodArgs.title);
  assert.deepStrictEqual(stored.reports[0].load_bearing, ['decision', 'iterations']);
  passed++;

  // 4. 缺标题被拒
  const bad1 = await s.call('tools/call', { name: 'save_report', arguments: { stages: { decision: 'x' }, provenance: 'y' } });
  assert.strictEqual(bad1.result.isError, true);
  assert.ok(bad1.result.content[0].text.includes('缺标题'));
  passed++;

  // 5. 零阶段内容被拒
  const bad2 = await s.call('tools/call', { name: 'save_report', arguments: { title: 't', stages: {}, provenance: 'p' } });
  assert.strictEqual(bad2.result.isError, true);
  passed++;

  // 6. 无出处被拒
  const bad3 = await s.call('tools/call', { name: 'save_report', arguments: { title: 't', stages: { decision: 'x' } } });
  assert.strictEqual(bad3.result.isError, true);
  assert.ok(bad3.result.content[0].text.includes('出处'));
  passed++;

  // 7. 同内容重复提交幂等（标签不同不影响）
  const dup = await s.call('tools/call', { name: 'save_report', arguments: Object.assign({}, goodArgs, { methodology_tags: ['另一标签'] }) });
  const dupBody = JSON.parse(dup.result.content[0].text);
  assert.strictEqual(dupBody.duplicate, true);
  assert.strictEqual(dupBody.id, goodBody.id);
  const stored2 = JSON.parse(fs.readFileSync(path.join(DATA, 'reports', files[0]), 'utf8'));
  assert.strictEqual(stored2.reports.length, 1, '仍只有一条');
  passed++;

  // 8. 第二份合法保存 → 两条
  const g2 = await s.call('tools/call', { name: 'save_report', arguments: { title: '另一个交付', stages: { understanding: '需求是 X' }, provenance: '第 9 轮' } });
  assert.strictEqual(JSON.parse(g2.result.content[0].text).ok, true);
  const stored3 = JSON.parse(fs.readFileSync(path.join(DATA, 'reports', files[0]), 'utf8'));
  assert.strictEqual(stored3.reports.length, 2);
  passed++;

  s.child.kill();
  console.log('SEAM A: ' + passed + '/8 PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
