'use strict';
/* 兜底回填导入器：把「v2 兜底扫描 + 子代理撰写」产出的复盘 manifest 导入复盘存储。
 * 走统一路径：spawn 本仓库 server/mcp-server.js，用 save_report 的 date 参数把报告落到交付当天。
 * 不复制 hash/校验逻辑——同 hash 自动判 duplicate。skip 条目只统计不写入。
 * 用法：node tools/backfill-reports.js <manifest.json> [--data-dir DIR] [--dry-run]
 *   manifest 元素：{session, date, title, stages, load_bearing?, methodology_tags?, provenance}
 *                或 {session, skip: true, reason} */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function parseArgs(argv) {
  const a = { manifest: null, dataDir: process.env.FUPAN_DATA_DIR || path.join(os.homedir(), '.dsh-fupan'), dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--data-dir') a.dataDir = argv[++i];
    else if (t === '--dry-run') a.dryRun = true;
    else if (!a.manifest) a.manifest = t;
    else { console.error('未知参数: ' + t); process.exit(2); }
  }
  if (!a.manifest) { console.error('用法: node tools/backfill-reports.js <manifest.json> [--data-dir DIR] [--dry-run]'); process.exit(2); }
  return a;
}

const SERVER = path.join(__dirname, '..', 'server', 'mcp-server.js');

function main() {
  const args = parseArgs(process.argv.slice(2));
  let entries;
  try { entries = JSON.parse(fs.readFileSync(args.manifest, 'utf8')); } catch (e) { console.error('manifest 读取失败: ' + e.message); process.exit(2); }
  if (!Array.isArray(entries)) { console.error('manifest 必须是 JSON 数组'); process.exit(2); }
  const saves = entries.filter(e => e && !e.skip);
  const skips = entries.filter(e => e && e.skip);
  console.log('manifest: ' + args.manifest + ' · 共 ' + entries.length + ' 条（待写入 ' + saves.length + ' · skip ' + skips.length + '）');
  for (const s of skips) console.log('  [skip] ' + (s.session || '?').slice(0, 24) + '：' + (s.reason || ''));
  if (args.dryRun || !saves.length) { console.log(args.dryRun ? 'dry-run：不写入。' : '没有需要写入的条目。'); process.exit(0); }

  const child = spawn(process.execPath, [SERVER], {
    env: Object.assign({}, process.env, { FUPAN_DATA_DIR: args.dataDir }),
    stdio: ['pipe', 'pipe', 'inherit']
  });
  let seq = 0;
  const pending = new Map();
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx); buf = buf.slice(idx + 1);
      if (!line.trim()) continue;
      let msg; try { msg = JSON.parse(line); } catch (e) { continue; }
      const settle = pending.get(msg.id);
      if (settle) { pending.delete(msg.id); settle(msg); }
    }
  });
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, (msg) => (msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)));
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\n');
  });

  (async () => {
    await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'backfill', version: '0' } });
    const stats = { ok: 0, dup: 0, fail: 0 };
    for (const e of saves) {
      const p = {
        title: e.title, stages: e.stages, provenance: e.provenance,
        session: e.session, date: e.date,
        load_bearing: Array.isArray(e.load_bearing) ? e.load_bearing : undefined,
        methodology_tags: Array.isArray(e.methodology_tags) ? e.methodology_tags : undefined
      };
      try {
        const r = await call('tools/call', { name: 'save_report', arguments: p });
        const body = JSON.parse(r.content[0].text);
        if (body.duplicate) { stats.dup++; console.log('  [dup] ' + body.id + '（' + (e.title || '').slice(0, 30) + '）'); }
        else { stats.ok++; console.log('  [ok]  ' + body.id + ' · ' + (e.title || '').slice(0, 40) + (body.warnings ? ' ⚠ ' + body.warnings.join('；') : '')); }
      } catch (err) { stats.fail++; console.error('  [fail] ' + (e.session || '?').slice(0, 24) + '：' + err.message.slice(0, 200)); }
    }
    console.log('完成：写入 ' + stats.ok + ' · 重复 ' + stats.dup + ' · 失败 ' + stats.fail + '（数据目录 ' + args.dataDir + '）');
    child.kill();
    process.exit(stats.fail ? 1 : 0);
  })().catch((e) => { console.error('导入中断: ' + e.message); child.kill(); process.exit(1); });
}
main();