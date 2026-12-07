'use strict';
/* 对账 CLI（v0.19 阶段 1）：读会话 + 复盘 + 跳过决策，输出 pending/covered/skipped/expired。
 *
 * 只读：不写任何文件（--dry-run 是显式默认值，阶段 3 才会写 marker）。
 * 有 pending 时退出码 2（供调度器判断），全清 0，运行错误 1。
 * 云端 Actions 不跑这个（没有 sessions 目录）。
 *
 * 用法：
 *   node tools/reconcile-coverage.js [--sessions-dir DIR] [--data-dir DIR]
 *     [--since 14d|YYYY-MM-DD] [--json OUT|-] [--out OUT.md] [--now ISO]
 *     [--notify] [--dry-run]
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { shanghaiToday } = require('../server/dates.js');
const { addDays } = require('../server/coverage.js');
const { buildCoverage, loadDecisions } = require('../server/coverage.js');
const { defaultSessionsDir, listSessionDirs, sessionSignature } = require('../server/session-source.js');
const { ScanCache } = require('../server/scan-cache.js');

function parseArgs(argv) {
  const a = { sessionsDir: null, dataDir: null, since: '14d', json: null, out: null, now: null, notify: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--sessions-dir') a.sessionsDir = argv[++i];
    else if (t === '--data-dir') a.dataDir = argv[++i];
    else if (t === '--since') a.since = argv[++i];
    else if (t === '--json') a.json = argv[++i];
    else if (t === '--out') a.out = argv[++i];
    else if (t === '--now') a.now = argv[++i];
    else if (t === '--notify') a.notify = true;
    else if (t === '--dry-run') a.dryRun = true;
    else { console.error('未知参数: ' + t); process.exit(2); }
  }
  return a;
}

function sinceDayOf(value, today) {
  const v = String(value || '').trim();
  if (!v) return '';
  const m = v.match(/^(\d+)d$/);
  if (m) return addDays(today, -Number(m[1]));
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  throw new Error('--since 只接受 14d 或 YYYY-MM-DD: ' + v);
}

function collectBuckets(sessionsDir, opts) {
  const o = opts || {};
  const buckets = []; const undecodable = [];
  if (!fs.existsSync(sessionsDir)) throw new Error('sessions 目录不存在: ' + sessionsDir);
  const cache = new ScanCache(o.cacheFile);
  const scanFn = o.scanFn || require('./scan-sessions.js').scanSessionDir;
  // 只解码窗口内活跃过的会话：没被写过的会话不可能在窗口内产生新 bucket。
  const sinceMs = o.sinceDay ? Date.parse(o.sinceDay + 'T00:00:00+08:00') : 0;
  for (const item of listSessionDirs(sessionsDir)) {
    const slug = item.group;
    const entry = item.name;
    const full = item.full;
    let sig;
    try { sig = sessionSignature(full); } catch (e) { undecodable.push({ slug: slug, entry: entry, error: e.message }); continue; }
    if (sinceMs && sig.maxMtime < sinceMs) continue;
    const cached = cache.get(full);
    if (cached && cached.key === sig.key) {
      if (cached.error) undecodable.push({ slug: slug, entry: entry, error: cached.error });
      else for (const b of cached.buckets || []) buckets.push(Object.assign({}, b, { session: cached.session }));
      continue;
    }
    let s;
    try { s = scanFn(full); }
    catch (e) {
      cache.set(full, { key: sig.key, error: e.message });
      undecodable.push({ slug: slug, entry: entry, error: e.message });
      continue;
    }
    if (!s) { cache.set(full, { key: sig.key, buckets: [], session: entry }); continue; }
    if (s.error) {
      cache.set(full, { key: sig.key, error: s.error });
      undecodable.push({ slug: slug, entry: entry, error: s.error });
      continue;
    }
    const own = [];
    for (const b of Object.values(s.days || {})) {
      own.push(Object.assign({}, b, {
        session: s.id, parentSession: s.parentSession || '', delegationDepth: s.delegationDepth || 0,
        title: b.title || s.title || ''
      }));
    }
    cache.set(full, { key: sig.key, buckets: own, session: s.id });
    for (const b of own) buckets.push(b);
  }
  cache.flush();
  return { buckets: buckets, undecodable: undecodable };
}

function humanSummary(res, sinceDay) {
  const lines = [];
  lines.push('交付对账 ' + res.meta.nowDay + '（since ' + (sinceDay || res.meta.startDay) + '）');
  lines.push('候选 ' + res.counts.pending + ' · 已覆盖 ' + res.counts.covered + ' · 跳过 ' + res.counts.skipped + ' · 过期 ' + res.counts.expired + ' · 解码失败 ' + res.counts.undecodable);
  if (res.pending.length) {
    lines.push('');
    lines.push('待处理：');
    for (const p of res.pending) {
      const evidence = [];
      if (p.gitCommits) evidence.push(p.gitCommits + ' 次提交');
      if (p.userTurns) evidence.push(p.userTurns + ' 轮');
      if (!p.gitCommits && p.assistantTextChars) evidence.push('结论 ' + (p.assistantTextChars / 10000).toFixed(1) + ' 万字');
      lines.push('  ' + p.day + ' ' + p.tier + ' ' + (p.title || p.session).slice(0, 40) + '（' + evidence.join(' / ') + '）');
    }
  }
  if (res.undecodable.length) {
    lines.push('');
    lines.push('解码失败（不产生候选）：');
    for (const u of res.undecodable) lines.push('  ' + (u.slug || '') + '/' + (u.entry || u.file || '') + '：' + u.error);
  }
  return lines.join('\n');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const sessionsDir = args.sessionsDir || defaultSessionsDir();
  const dataDir = args.dataDir || (process.env.FUPAN_DATA_DIR || path.join(os.homedir(), '.dsh-fupan'));
  const now = args.now || new Date().toISOString();
  const today = shanghaiToday();
  const sinceDay = sinceDayOf(args.since, today);

  const scanned = collectBuckets(sessionsDir, {
    sinceDay: sinceDay,
    cacheFile: path.join(dataDir, '.coverage-scan-cache.json')
  });
  const reports = require('../server/storage.js').open(dataDir).query({ limit: 1000000 }).reports;
  const decisions = loadDecisions(dataDir);
  const undecodable = scanned.undecodable.concat(decisions.corrupt.map(function (c) {
    return { slug: 'decisions', entry: c.file, error: c.error };
  }));

  const res = buildCoverage({
    buckets: scanned.buckets, reports: reports, decisions: decisions.decisions,
    undecodable: undecodable, now: now, sinceDay: sinceDay
  });

  const payload = {
    generatedAt: Date.now(), sessionsDir: sessionsDir, dataDir: dataDir,
    sinceDay: sinceDay, dryRun: !!args.dryRun, notify: !!args.notify,
    counts: res.counts, meta: res.meta,
    pending: res.pending, covered: res.covered, skipped: res.skipped,
    expired: res.expired, undecodable: res.undecodable
  };
  const text = args.json === '-' ? JSON.stringify(payload, null, 2) : humanSummary(res, sinceDay);
  if (args.json && args.json !== '-') fs.writeFileSync(args.json, JSON.stringify(payload, null, 2));
  if (args.out) fs.writeFileSync(args.out, humanSummary(res, sinceDay));
  if (!args.out) console.log(text);
  if (args.notify && res.pending.length) console.error('提醒尚未启用（阶段 3）；本次只输出对账结果。');

  process.exitCode = res.pending.length ? 2 : 0;
}

if (require.main === module) {
  try { main(); } catch (e) { console.error('对账失败: ' + e.message); process.exitCode = 1; }
}
module.exports = { collectBuckets, humanSummary, sinceDayOf };
