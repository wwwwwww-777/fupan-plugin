'use strict';
/* 存量体检：给已有的复盘算质量分并写回去（v0.11）。
 *
 * 为什么要这个工具：质量分只在「保存时」算的话，135 份存量永远没有分数，面板也就没得看。
 * 不重写内容：只补一个 quality 字段，其余原样写回（数据只增不毁）。
 * 用法：node tools/score-reports.js [--data-dir DIR] [--dry-run] [--worst N] */
const path = require('path');
const os = require('os');
const storage = require('../server/storage.js');
const { qualityScore } = require('../server/quality.js');

function parseArgs(argv) {
  const a = { dataDir: process.env.FUPAN_DATA_DIR || path.join(os.homedir(), '.dsh-fupan'), dryRun: false, worst: 10 };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--data-dir') a.dataDir = argv[++i];
    else if (t === '--dry-run') a.dryRun = true;
    else if (t === '--worst') a.worst = Number(argv[++i]) || 10;
    else { console.error('未知参数：' + t); process.exit(2); }
  }
  return a;
}

function bucket(score) {
  if (score >= 80) return '80-100';
  if (score >= 60) return '60-79';
  if (score >= 40) return '40-59';
  return '0-39';
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const store = storage.open(args.dataDir);
  const res = store.query({ limit: 1000000 });
  const reports = res.reports || [];
  const rows = [];
  let scored = 0;
  for (const r of reports) {
    const q = qualityScore(r);
    rows.push({ id: r.id, date: r.date, title: r.title || '', summary: r.summary || '', score: q.score, issues: q.issues });
    if (!args.dryRun) { store.writeDelivery(Object.assign({}, r, { quality: q })); scored++; }
  }
  const dist = { '0-39': 0, '40-59': 0, '60-79': 0, '80-100': 0 };
  for (const row of rows) dist[bucket(row.score)]++;
  const avg = rows.length ? Math.round(rows.reduce((a, r) => a + r.score, 0) / rows.length) : 0;
  console.log(JSON.stringify({
    ok: true, dryRun: args.dryRun, total: rows.length, scored,
    skipped: res.skipped || 0,
    average: avg, distribution: dist,
    noSummary: rows.filter((r) => !r.summary).length,
  }));
  const worst = rows.slice().sort((a, b) => a.score - b.score).slice(0, args.worst);
  for (const w of worst) {
    console.log(w.score + '  ' + w.date + '  ' + (w.title || '(无标题)').slice(0, 24) + '  ' + (w.issues[0] || ''));
  }
}

main();
