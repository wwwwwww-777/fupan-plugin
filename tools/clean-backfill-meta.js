'use strict';
/* 存量清洗：把「自述是回填/扫描稿却没标 source」的记录归位，并补缺失的 occurred_at（v0.15）。
 *
 * 为什么要这个工具：11-26 的 62 份扫描稿漏传 source，被当当场稿按核心字段扣分
 * （存量均分 39 的主要来源）；occurred_at 空着又让面板把它们全挤到导入那天。
 * 保存路径已加同样的推断（mcp-server validateReport），这个工具只处理已落盘的
 * 存量——口径共用 rules.BACKFILL_PROVENANCE_RE，两处不会漂移。
 * 数据只增不毁：只动 source / occurred_at / timeline / quality，其余字段原样写回。
 * 用法：node tools/clean-backfill-meta.js [--data-dir DIR] [--dry-run] */
const path = require('path');
const os = require('os');
const storage = require('../server/storage.js');
const { qualityScore, BACKFILL_PROVENANCE_RE } = require('../server/rules.js');

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseArgs(argv) {
  const a = { dataDir: process.env.FUPAN_DATA_DIR || path.join(os.homedir(), '.dsh-fupan'), dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--data-dir') a.dataDir = argv[++i];
    else if (t === '--dry-run') a.dryRun = true;
    else { console.error('未知参数：' + t); process.exit(2); }
  }
  return a;
}

function cleanBackfillMeta(opts) {
  const store = storage.open(opts.dataDir);
  const res = store.query({ limit: 1000000 });
  const reports = res.reports || [];
  let flipped = 0;
  let filled = 0;
  let rescored = 0;
  for (const r of reports) {
    let next = null;
    /* 1. source 归位：provenance 自述回填/非当场，但 source 还是 live 或缺失 */
    if (r.source !== 'backfill' && BACKFILL_PROVENANCE_RE.test(String(r.provenance || ''))) {
      next = Object.assign({}, r, { source: 'backfill' });
      const timeline = Array.isArray(next.timeline) ? next.timeline.slice() : [];
      timeline.push({ at: new Date().toISOString(), note: '存量清洗：provenance 自述回填/非当场，source 从 ' + (r.source || '(空)') + ' 归位为 backfill' });
      next.timeline = timeline;
      flipped++;
    }
    /* 2. occurred_at 兜底：回填稿、没给 occurred_at、date 合法 → 按 date 零点收。
       空串会让面板/日报把它归到「导入那天」而不是交付日。 */
    const cur = next || r;
    if (cur.source === 'backfill' && !String(cur.occurred_at || '').trim() && DAY_RE.test(String(cur.date || ''))) {
      if (!next) next = Object.assign({}, cur);
      next.occurred_at = cur.date + 'T00:00:00';
      filled++;
    }
    if (next) {
      next.quality = qualityScore(next); /* source 变了分数就得重算（回填稿豁免核心字段） */
      if (!opts.dryRun) store.writeDelivery(next);
      rescored++;
    }
  }
  return { ok: true, dryRun: !!opts.dryRun, total: reports.length, skipped: res.skipped || 0, flippedSource: flipped, filledOccurredAt: filled, rescored };
}

if (require.main === module) {
  console.log(JSON.stringify(cleanBackfillMeta(parseArgs(process.argv.slice(2)))));
}

module.exports = { cleanBackfillMeta, parseArgs };
