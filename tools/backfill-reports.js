'use strict';
/* 兜底回填导入器：把「v2 兜底扫描 + 子代理撰写」产出的复盘 manifest 导入复盘存储。
 * 走统一路径：spawn 本仓库 server/mcp-server.js，用 save_report 的 date 参数把报告落到交付当天。
 * 不复制 hash/校验逻辑——同 hash 自动判 duplicate。skip 条目只统计不写入。
 * 用法：node tools/backfill-reports.js <manifest.json> [--data-dir DIR] [--dry-run]
 *   manifest 元素：{session, date, title, summary, stages, occurred_at?, load_bearing?, methodology_tags?, provenance}
 *                或 {session, skip: true, reason}
 *   注意：summary 会一起传（v0.9 前漏传，回填报告 124/127 份 summary 为空）；导入一律 source=backfill。 */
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
  /* 子进程先死掉时 stdin 会抛/挂起：兜一层，30s 后报错，别永久卡住 */
  child.on('exit', (code) => {
    for (const settle of pending.values()) settle({ error: { message: 'MCP server 已退出（code ' + code + '），后续调用不会再有响应' } });
    pending.clear();
  });
  child.stdin.on('error', () => { /* EPIPE 由上面的 exit 兜底 */ });
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(method + ' 超时 30s（MCP server 无响应）')); }, 30000);
    pending.set(id, (msg) => { clearTimeout(timer); return msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result); });
    try { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\n'); }
    catch (e) { clearTimeout(timer); pending.delete(id); reject(e); }
  });

  (async () => {
    await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'backfill', version: '0' } });
    const stats = { ok: 0, dup: 0, fail: 0 };
    for (const e of saves) {
      const p = {
        title: e.title, summary: e.summary, stages: e.stages, provenance: e.provenance,
        session: e.session, date: e.date, source: 'backfill',
        occurred_at: e.occurred_at,
        load_bearing: Array.isArray(e.load_bearing) ? e.load_bearing : undefined,
        methodology_tags: Array.isArray(e.methodology_tags) ? e.methodology_tags : undefined
      };
      try {
        const r = await call('tools/call', { name: 'save_report', arguments: p });
        /* 服务端校验失败也走 isError：不判它就会把"校验失败：date 不合法"当成
           JSON 语法错报出来，真正原因被吞掉。 */
        if (r && r.isError) throw new Error('服务端拒绝：' + ((r.content && r.content[0] && r.content[0].text) || '').slice(0, 200));
        const body = JSON.parse(r.content[0].text);
        if (body.duplicate) { stats.dup++; console.log('  [dup] ' + body.id + '（' + (e.title || '').slice(0, 30) + '）'); }
        else { stats.ok++; console.log('  [ok]  ' + body.id + ' · ' + (e.title || '').slice(0, 40) + (body.warnings ? ' ⚠ ' + body.warnings.join('；') : '')); }
      } catch (err) { stats.fail++; console.error('  [fail] ' + (e.session || '?').slice(0, 24) + '：' + err.message.slice(0, 200)); }
    }
    console.log('完成：写入 ' + stats.ok + ' · 重复 ' + stats.dup + ' · 失败 ' + stats.fail + '（数据目录 ' + args.dataDir + '）');
    child.kill();
    /* 用 exitCode 自然退出：process.exit() 会丢掉还在管道里的 console.log（实测 stdout 全空） */
    process.exitCode = stats.fail ? 1 : 0;
  })().catch((e) => { console.error('导入中断: ' + e.message); child.kill(); process.exitCode = 1; });
}
main();