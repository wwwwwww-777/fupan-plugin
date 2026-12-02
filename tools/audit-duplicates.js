'use strict';
/* 同题重复盘点：按归一化标题分组，组内 ≥2 条才报（v0.16，issue 11 前半步）。
 *
 * 为什么要这个工具：同一交付的多轮修补会产生多条记录（保存时只有同会话
 * ≥4 条的警告，跨天跨会话的完全看不见）。合并决策要人/模型拿着清单做——
 * 这个工具只负责把「哪些题重复了几次、跨了几天」摆出来，绝不自动合并。
 * 归一化：去首尾空白、压缩空白、去掉常见前后缀（版本号、「（补）」）
 * ——只影响分组，不改数据。
 * 用法：node tools/audit-duplicates.js [--data-dir DIR] [--min N] [--json] */
const path = require('path');
const os = require('os');
const storage = require('../server/storage.js');

function parseArgs(argv) {
  const a = { dataDir: process.env.FUPAN_DATA_DIR || path.join(os.homedir(), '.dsh-fupan'), min: 2, json: false };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--data-dir') a.dataDir = argv[++i];
    else if (t === '--min') { a.min = Number(argv[++i]); if (!(a.min >= 2)) { console.error('--min 至少是 2'); process.exit(2); } }
    else if (t === '--json') a.json = true;
    else { console.error('未知参数：' + t); process.exit(2); }
  }
  return a;
}

/* 标题归一化：压空白 + 剥版本号/括注/破折号尾巴。只用于分组比较，不改数据。 */
function normalizeTitle(title) {
  let t = String(title || '').trim();
  t = t.replace(/[（(]?v\d+(\.\d+)*[）)]?$/, '').trim();
  t = t.replace(/[（(](?:补|修订|二|三|四|五)[）)]$/, '').trim();
  t = t.replace(/\s*[—–-]\s*[^—–-]+$/, '').trim();
  t = t.replace(/\s+/g, ' ');
  return t;
}

function auditDuplicates(opts) {
  const store = storage.open(opts.dataDir);
  const res = store.query({ limit: 1000000 });
  const reports = res.reports || [];
  const groups = new Map();
  for (const r of reports) {
    const key = normalizeTitle(r.title);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const min = typeof opts.min === 'number' ? opts.min : 2;
  const dups = [];
  for (const [key, rs] of groups) {
    if (rs.length < min) continue;
    const days = Array.from(new Set(rs.map((r) => String(r.date || String(r.id || '').slice(0, 10))))).sort();
    dups.push({
      key: key,
      count: rs.length,
      days: days,
      span: days.length,
      items: rs
        .sort((a, b) => String(a.date || a.id).localeCompare(String(b.date || b.id)))
        .map((r) => ({
          id: r.id,
          date: r.date || String(r.id || '').slice(0, 10),
          session: r.session || '',
          score: r.quality && typeof r.quality.score === 'number' ? r.quality.score : null,
          summary: String(r.summary || '').slice(0, 60),
        })),
    });
  }
  dups.sort((a, b) => b.count - a.count || b.span - a.span);
  return { ok: true, total: reports.length, groups: groups.size, duplicateGroups: dups.length, duplicates: dups };
}

if (require.main === module) {
  const opts = parseArgs(process.argv.slice(2));
  const out = auditDuplicates(opts);
  if (opts.json) {
    console.log(JSON.stringify(out));
  } else {
    console.log('共 ' + out.total + ' 份交付，' + out.groups + ' 个不同标题，' + out.duplicateGroups + ' 组重复（每组至少 ' + opts.min + ' 条）：');
    for (const g of out.duplicates) {
      console.log('');
      console.log('【' + g.key + '】' + g.count + ' 条 / ' + g.span + ' 天（' + g.days[0] + ' … ' + g.days[g.days.length - 1] + '）');
      for (const it of g.items) {
        console.log('  ' + it.date + '  ' + (it.score === null ? ' --' : String(it.score).padStart(3)) + '  ' + it.id + (it.session ? '  s=' + it.session.slice(0, 12) : '') + '  ' + it.summary);
      }
    }
    console.log('');
    console.log('只报告不合并：合并（保留一份、其余标记并入）是人的决策，工具不代做。');
  }
}

module.exports = { auditDuplicates, normalizeTitle, parseArgs };
