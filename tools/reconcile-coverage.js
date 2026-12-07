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

function defaultSessionsDir() {
  if (process.env.FUPAN_SESSIONS_DIR) return process.env.FUPAN_SESSIONS_DIR;
  if (process.env.DSH_SESSIONS_DIR) return process.env.DSH_SESSIONS_DIR;
  if (process.env.DSH_PROFILE_DIR) return path.join(path.dirname(path.dirname(path.resolve(process.env.DSH_PROFILE_DIR))), 'sessions');
  return path.join(os.homedir(), '.dsh', 'sessions');
}

function sinceDayOf(value, today) {
  const v = String(value || '').trim();
  if (!v) return '';
  const m = v.match(/^(\d+)d$/);
  if (m) return addDays(today, -Number(m[1]));
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  throw new Error('--since 只接受 14d 或 YYYY-MM-DD: ' + v);
}

// 会话扫描缓存：mcp-server 的 list_pending 是同步 JSON-RPC handler，首次 67s 的
// 全量解码会卡住同进程的 save_report。按「目录内每个文件的 mtime+size」做签名：
// 内容没变的会话直接复用上次结果，变了才重新 zstd 解码。
const sessionCache = new Map();
const diskCacheLoaded = new Set();

function loadDiskCache(file) {
  if (!file || diskCacheLoaded.has(file)) return;
  diskCacheLoaded.add(file);
  try {
    const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const [k, v] of Object.entries(obj.entries || {})) {
      if (!sessionCache.has(k)) sessionCache.set(k, v);
    }
  } catch { /* 首次/缓存损坏：全量扫描 */ }
}

function saveDiskCache(file) {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries: Object.fromEntries(sessionCache) }), 'utf8');
    fs.renameSync(tmp, file);
  } catch { /* 只读环境：下次再扫 */ }
}

function sessionSignature(full) {
  let maxMtime = 0;
  const parts = [];
  for (const ent of fs.readdirSync(full, { withFileTypes: true })) {
    const st = fs.statSync(path.join(full, ent.name));
    if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
    parts.push(ent.name + ':' + st.mtimeMs + ':' + st.size);
  }
  return { maxMtime: maxMtime, key: parts.sort().join('|') };
}

function collectBuckets(sessionsDir, opts) {
  const o = opts || {};
  const buckets = []; const undecodable = [];
  if (!fs.existsSync(sessionsDir)) throw new Error('sessions 目录不存在: ' + sessionsDir);
  loadDiskCache(o.cacheFile);
  // 只解码窗口内活跃过的会话：没被写过的会话不可能在窗口内产生新 bucket。
  const sinceMs = o.sinceDay ? Date.parse(o.sinceDay + 'T00:00:00+08:00') : 0;
  const slugs = fs.readdirSync(sessionsDir).filter(function (n) {
    const p = path.join(sessionsDir, n);
    return fs.statSync(p).isDirectory() && fs.readdirSync(p).length > 0;
  });
  for (const slug of slugs) {
    const dir = path.join(sessionsDir, slug);
    for (const entry of fs.readdirSync(dir)) {
      if (!entry.startsWith('session-')) continue;
      const full = path.join(dir, entry);
      if (!fs.statSync(full).isDirectory()) continue;
      let sig;
      try { sig = sessionSignature(full); } catch (e) { undecodable.push({ slug: slug, entry: entry, error: e.message }); continue; }
      if (sinceMs && sig.maxMtime < sinceMs) continue;
      const cached = sessionCache.get(full);
      if (cached && cached.key === sig.key) {
        if (cached.error) undecodable.push({ slug: slug, entry: entry, error: cached.error });
        else for (const b of cached.buckets) buckets.push(Object.assign({}, b, { session: cached.session }));
        continue;
      }
      let s;
      try { s = require('./scan-sessions.js').scanSessionDir(full); }
      catch (e) {
        sessionCache.set(full, { key: sig.key, error: e.message });
        undecodable.push({ slug: slug, entry: entry, error: e.message });
        continue;
      }
      if (!s) { sessionCache.set(full, { key: sig.key, buckets: [], session: entry }); continue; }
      if (s.error) {
        sessionCache.set(full, { key: sig.key, error: s.error });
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
      sessionCache.set(full, { key: sig.key, buckets: own, session: s.id });
      for (const b of own) buckets.push(b);
    }
  }
  saveDiskCache(o.cacheFile);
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
