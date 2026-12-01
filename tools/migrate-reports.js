#!/usr/bin/env node
'use strict';
/**
 * fupan-plugin — 存量迁移：把老日文件（reports/YYYY-MM-DD.json）拆成
 * 每交付一文件（reports/YYYY-MM/<id>.json）。
 *
 * 用法：
 *   node tools/migrate-reports.js [--data-dir <dir>] [--dry-run]
 *
 * 做完什么：
 *   1. 逐个老日文件拆分；老文件挪到 reports/_legacy/（原字节不动，随时可回滚）。
 *   2. 没有 id 的老记录用内容哈希补一个稳定 id（幂等：重跑不会多出第二份）。
 *   3. 打印「疑似同题重复」清单（同会话同标题）——只列不改，合并要人决定。
 *
 * 不做什么：不改写任何报告内容（summary 缺失、时间轴偏差留给读取侧兜底）。
 * 幂等：重复运行结果不变；中途失败老文件还在原位，下次接着拆。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const storage = require('../server/storage');

function parseArgs(argv) {
  const args = { dataDir: '', dryRun: false, limit: 0 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--data-dir') args.dataDir = argv[++i] || '';
    else if (a.startsWith('--data-dir=')) args.dataDir = a.slice(11);
    else if (a === '--limit') args.limit = Number(argv[++i]) || 0;
    else if (a === '-h' || a === '--help') { args.help = true; }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('用法: node tools/migrate-reports.js [--data-dir <dir>] [--dry-run] [--limit N]');
    return;
  }
  const dataDir = args.dataDir || process.env.FUPAN_DATA_DIR || path.join(os.homedir(), '.dsh-fupan');
  const store = storage.open(dataDir);
  if (!fs.existsSync(store.reportsDir)) {
    console.log(JSON.stringify({ ok: true, dataDir: dataDir, dryRun: args.dryRun, legacyFound: 0, legacySplit: 0, deliveries: 0, duplicates: [], errors: [], notes: '数据目录不存在，没有可迁移的东西' }));
    return;
  }

  const summary = { ok: true, dataDir: dataDir, dryRun: args.dryRun, legacyFound: 0, legacySplit: 0, deliveries: 0, duplicates: [], errors: [] };
  const dates = store.listDates();
  for (const date of dates) {
    const legacy = store.readLegacy(date);
    if (legacy.status !== 'ok') {
      if (legacy.status === 'corrupt' || legacy.status === 'io') {
        summary.errors.push({ date: date, error: '老日文件读不出来，未动它：' + (legacy.error || '未知') });
      }
      continue;
    }
    summary.legacyFound++;
    if (args.dryRun) {
      summary.legacySplit += legacy.reports.length;
      continue;
    }
    try {
      const res = store.splitLegacyDay(date);
      summary.legacySplit += res.split || 0;
    } catch (e) {
      summary.errors.push({ date: date, error: e && e.message ? e.message : String(e) });
    }
  }

  /* 迁移后按现存储再数一遍，并列出疑似重复（同 session + 同 title） */
  const all = store.query({ limit: 1000000 });
  summary.deliveries = all.total;
  const byKey = new Map();
  for (const r of all.reports) {
    if (!r.session || !r.title) continue;
    const key = r.session + '|' + String(r.title).trim();
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push({ id: r.id, date: r.date, title: r.title, session: r.session });
  }
  for (const [key, list] of byKey.entries()) {
    if (list.length > 1) summary.duplicates.push({ key: key, items: list });
  }
  if (args.limit && summary.duplicates.length > args.limit) {
    summary.duplicates = summary.duplicates.slice(0, args.limit);
  }
  console.log(JSON.stringify(summary));
  if (summary.errors.length) process.exitCode = 1;
}

main();
