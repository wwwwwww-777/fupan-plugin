'use strict';
/* 缝 A：save_report → 按日存储。真实子进程 + stdio JSON-RPC。 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const SERVER = path.join(__dirname, '..', 'server', 'mcp-server.js');
const PKG = require('../package.json');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-a-'));
const SESSION = 'session-seam-a';

const child = spawn(process.execPath, [SERVER], {
  env: Object.assign({}, process.env, { FUPAN_DATA_DIR: DATA_DIR, DSH_SESSION_ID: SESSION }),
  stdio: ['pipe', 'pipe', 'inherit']
});

let seq = 0;
const pending = new Map();
let orphans = 0; // 收到与任何 pending 都对不上的响应 → 说明服务器回了不该回的包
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
    if (settle) { pending.delete(msg.id); settle(msg); } else { orphans++; }
  }
});

function call(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, (msg) => (msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)));
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\n');
  });
}
const callTool = (name, args) => call('tools/call', { name, arguments: args });
const readTool = (r) => JSON.parse(r.content[0].text);

function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
const dayFile = () => path.join(DATA_DIR, 'reports', todayStr() + '.json');

async function main() {
  let passed = 0;
  const ok = (cond, label) => { assert.ok(cond, label); passed++; };

  // -- initialize：版本一致性（v0.4 曾漂移到 0.2.0，回归测试）--
  const init = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'seam-a', version: '0' } });
  ok(init.protocolVersion === '2025-06-18', '已知协议版本原样回显');
  ok(init.serverInfo.version === PKG.version, 'serverInfo.version 与 package.json 一致（当前 ' + PKG.version + '）');
  const init2 = await call('initialize', { protocolVersion: '1999-01-01' });
  ok(init2.protocolVersion === '2024-11-05', '未知协议版本回退到已知白名单');

  // -- tools/list --
  const tools = await call('tools/list', {});
  const names = tools.tools.map((t) => t.name);
  ok(names.includes('save_report') && names.includes('list_reports'), '两个工具已注册');

  // -- 合法保存 --
  const saved = readTool(await callTool('save_report', {
    title: '  缝A交付  ',
    stages: { what: ' 一句话 ', why: '没选 B，因为贵' },
    load_bearing: ['why'],
    provenance: 'seam-a 测试',
    methodology_tags: ['测试']
  }));
  ok(saved.ok === true && saved.duplicate === false, '合法保存成功');
  ok(saved.id.startsWith(todayStr() + '_'), 'id 以日期开头');
  const day = JSON.parse(fs.readFileSync(dayFile(), 'utf8'));
  const stored = day.reports.find((r) => r.id === saved.id);
  ok(stored.title === '缝A交付' && stored.stages.what === '一句话', '标题与内容 trim 后落盘');
  ok(stored.session === SESSION, '缺省 session 用 DSH_SESSION_ID 兜底');

  // -- 非法输入被拒 --
  const bad1 = await callTool('save_report', { stages: { what: 'x' }, provenance: 'p' });
  ok(bad1.isError === true && /缺标题/.test(bad1.content[0].text), '缺标题被拒');
  const bad2 = await callTool('save_report', { title: 't', stages: { what: 'x' } });
  ok(bad2.isError === true && /provenance/.test(bad2.content[0].text), '缺出处被拒');
  const bad3 = await callTool('save_report', { title: 't', provenance: 'p', stages: {} });
  ok(bad3.isError === true && /四问内容/.test(bad3.content[0].text), '四问全空被拒');

  // -- 幂等 --
  const dup = readTool(await callTool('save_report', {
    title: '缝A交付', stages: { what: '一句话', why: '没选 B，因为贵' }, provenance: 'seam-a 测试'
  }));
  ok(dup.duplicate === true && dup.id === saved.id, '重复提交返回 duplicate + 原 id');
  ok(JSON.parse(fs.readFileSync(dayFile(), 'utf8')).reports.length === 1, '重复提交没有重复入库');

  // -- 旧八阶段键：内容照收 + 警告（v0.4 会静默丢弃，回归测试）--
  const legacy = readTool(await callTool('save_report', {
    title: '旧格式交付', stages: { understanding: '背景', decision: '选 A' }, provenance: 'seam-a legacy'
  }));
  ok(legacy.ok === true, '旧格式键被接受');
  ok(/非四问/.test((legacy.warnings || []).join(';')), '对旧格式键给出警告');
  const legacyStored = JSON.parse(fs.readFileSync(dayFile(), 'utf8')).reports.find((r) => r.id === legacy.id);
  ok(legacyStored.stages.understanding === '背景' && legacyStored.stages.decision === '选 A', '旧格式内容原样落盘');

  // -- 兜底回填：date 参数落历史日期 + 未来日期拒绝（v0.5.2 新增）--
  const bf = readTool(await callTool('save_report', {
    title: '回填历史交付', stages: { what: '历史交付', verify: '日志可查' }, provenance: 'seam-a backfill',
    session: 'session-hist', date: '2026-01-15'
  }));
  ok(bf.ok === true && bf.date === '2026-01-15', 'date 参数把报告落到指定历史日期');
  ok(bf.id.startsWith('2026-01-15_'), '回填 id 以历史日期开头');
  const bfDay = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'reports', '2026-01-15.json'), 'utf8'));
  ok(bfDay.date === '2026-01-15' && bfDay.reports.some((x) => x.id === bf.id && x.session === 'session-hist'), '历史日期文件内容与 session 正确');
  const dupBf = readTool(await callTool('save_report', {
    title: '回填历史交付', stages: { what: '历史交付', verify: '日志可查' }, provenance: 'seam-a backfill',
    session: 'session-hist', date: '2026-01-15'
  }));
  ok(dupBf.duplicate === true, '同内容回填判 duplicate（幂等）');
  const future = await callTool('save_report', {
    title: '未来交付', stages: { what: 'x' }, provenance: 'seam-a future', date: '2999-01-01'
  });
  ok(future.isError === true, '未来日期被拒绝');
  const badFormat = await callTool('save_report', {
    title: '坏日期', stages: { what: 'x' }, provenance: 'seam-a baddate', date: '2026/01/15'
  });
  ok(badFormat.isError === true, '非 YYYY-MM-DD 格式被拒绝');
  // -- 无 id 的通知不回包（v0.4 会发出缺 id 的响应，回归测试）--
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'ping' }) + '\n');
  await new Promise((r) => setTimeout(r, 250));
  ok(orphans === 0 && pending.size === 0, '通知（无 id）不产生任何响应');

  // -- 损坏日文件：隔离保留而不是静默覆盖（v0.4 会覆盖丢数据，回归测试）--
  fs.writeFileSync(dayFile(), '{oops', 'utf8');
  const afterCorrupt = readTool(await callTool('save_report', { title: '损坏后保存', stages: { what: 'x' }, provenance: 'seam-a corrupt' }));
  ok(afterCorrupt.ok === true, '日文件损坏后仍可保存');
  ok(/corrupt/.test((afterCorrupt.warnings || []).join(';')), '警告说明已隔离');
  const files = fs.readdirSync(path.join(DATA_DIR, 'reports'));
  ok(files.some((f) => f.startsWith(todayStr() + '.json.corrupt-')), '坏文件被改名保留（原字节未动）');
  const rebuilt = JSON.parse(fs.readFileSync(dayFile(), 'utf8'));
  ok(rebuilt.reports.length === 1 && rebuilt.reports[0].id === afterCorrupt.id, '新日文件干净重建');

  console.log('SEAM A: ' + passed + ' PASS');
  child.kill();
  process.exit(0);
}

main().catch((e) => { console.error('SEAM A FAIL:', e.message); child.kill(); process.exit(1); });
