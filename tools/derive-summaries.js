'use strict';
/* 存量补全：为「回填且没有 summary」的记录从 what 首句派生一句话结论（v0.16）。
 *
 * 为什么要这个工具：11-26 扫描稿 62 份没有 summary——日报里这件交付只剩标题，
 * summary 维度也丢 10 分。它们是回填稿（规则允许只写 title+summary），但当时
 * 连 summary 都没给。保存路径不背这个锅（新报告必须当场写），这个工具只处理
 * 已落盘的存量。
 * 口径保守：只取 what 的第一句、截到 60 字预算内（超预算本身扣分），what 为空
 * 的跳过（宁缺勿造）。派生动作记进 timeline，可追溯、可反悔。
 * 数据只增不毁：只动 summary / timeline / quality，其余字段原样写回。
 * 用法：node tools/derive-summaries.js [--data-dir DIR] [--dry-run] */
const path = require('path');
const os = require('os');
const storage = require('../server/storage.js');
const { qualityScore, BUDGETS } = require('../server/rules.js');

const SUMMARY_BUDGET = BUDGETS.summary || 60;
const SENTENCE_SPLIT = /[。！？!?；;\n]/;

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

/* 从 what 派生：第一句，去空白，截预算（超预算先找自然边界——逗号/顿号/冒号——
   别在词中间砍；预算内没有合适边界才硬截加省略号） */
function deriveFromWhat(what) {
  const text = String(what || '').trim();
  if (!text) return '';
  const first = text.split(SENTENCE_SPLIT)[0].trim();
  if (!first) return '';
  if (first.length <= SUMMARY_BUDGET) return first;
  let cut = -1;
  const CUT_AT = /[,，、：:（(]/g;
  let m;
  while ((m = CUT_AT.exec(first)) && m.index < SUMMARY_BUDGET - 1) cut = m.index;
  if (cut >= 20) return first.slice(0, cut);
  /* 省略号「……」占 2 个字符（rules.len 按 trim().length 数，超预算扣分）：
     硬截只能切 58 字，58+2=60 才压在预算内 */
  return first.slice(0, SUMMARY_BUDGET - 2) + '……';
}

const DERIVE_NOTE = '存量补全：summary 由工具从 what 首句派生';

function deriveSummaries(opts) {
  const store = storage.open(opts.dataDir);
  const res = store.query({ limit: 1000000 });
  const reports = res.reports || [];
  let derived = 0;
  let skippedNoWhat = 0;
  const samples = [];
  for (const r of reports) {
    /* 只动回填稿：当场稿缺 summary 是写作纪律问题，工具代写等于掩盖
       （保存路径的 rewrite 提示会继续要求当场补） */
    if (r.source !== 'backfill') continue;
    const hasSummary = String(r.summary || '').trim();
    const what = (r.stages && r.stages.what) || '';
    const candidate = deriveFromWhat(what);
    if (!candidate) { if (!hasSummary) skippedNoWhat++; continue; }
    if (hasSummary) {
      /* 已有 summary 时不覆盖——除非那是本工具的旧派生且口径已变（自愈重算）。
         判据：timeline 末条是我们的派生注记，且按新口径重派生的结果和现存值不同。
         人写过的 summary（没有我们的注记）绝不动。 */
      const notes = Array.isArray(r.timeline) ? r.timeline : [];
      const lastNote = notes.length ? String(notes[notes.length - 1].note || '') : '';
      const oursStale = lastNote.indexOf(DERIVE_NOTE) >= 0 && r.summary !== candidate;
      if (!oursStale) continue;
    }
    const next = Object.assign({}, r, { summary: candidate });
    const timeline = Array.isArray(next.timeline) ? next.timeline.slice() : [];
    timeline.push({ at: new Date().toISOString(), note: DERIVE_NOTE + '（回填稿当时没给，宁短勿造）' });
    next.timeline = timeline;
    next.quality = qualityScore(next);
    if (!opts.dryRun) store.writeDelivery(next);
    derived++;
    if (samples.length < 5) samples.push({ id: r.id, summary: candidate });
  }
  return { ok: true, dryRun: !!opts.dryRun, total: reports.length, skipped: res.skipped || 0, derived, skippedNoWhat, samples };
}

if (require.main === module) {
  console.log(JSON.stringify(deriveSummaries(parseArgs(process.argv.slice(2)))));
}

module.exports = { deriveSummaries, deriveFromWhat, parseArgs };
