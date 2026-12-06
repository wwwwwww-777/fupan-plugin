'use strict';
const fs = require('fs');
const path = require('path');
const storage = require('../server/storage.js');
const rules = require('../server/rules.js');

const DATA = 'D:/dsh-fupan-data';
const store = storage.open(DATA);
const { reports, total } = store.query({ limit: 1000000 });

const dimLoss = {};
const issueCount = {};
let sum = 0, missingPivot = 0, missingInsight = 0, coreIncomplete = 0;
const buckets = { '0-39': 0, '40-59': 0, '60-79': 0, '80-100': 0 };
let sampleIssue = null;

for (const r of reports) {
  const q = rules.qualityScore(r);
  sum += q.score;
  const b = q.score >= 80 ? '80-100' : q.score >= 60 ? '60-79' : q.score >= 40 ? '40-59' : '0-39';
  buckets[b]++;
  for (const [d, v] of Object.entries(q.dims || {})) dimLoss[d] = (dimLoss[d] || 0) + ((rules.DIM_MAX[d] || 0) - v);
  if (q.core) { if (!q.core.pivot) missingPivot++; if (!q.core.insight) missingInsight++; if (!q.core.complete) coreIncomplete++; }
  for (const i of q.issues || []) {
    const id = typeof i === 'string' ? i : (i.id || i.rule || JSON.stringify(i));
    issueCount[id] = (issueCount[id] || 0) + 1;
    if (!sampleIssue) sampleIssue = i;
  }
}

console.log('=== 复盘 ' + reports.length + ' 份（total=' + total + '） ===');
console.log('平均分 ' + Math.round(sum / reports.length) + ' · 分布 ' + JSON.stringify(buckets));
console.log('缺判断转折 ' + missingPivot + ' 份 · 缺可带走判断 ' + missingInsight + ' 份 · 核心不完整 ' + coreIncomplete + ' 份');
const bySource = {};
for (const r of reports) {
  const q = rules.qualityScore(r);
  const k = r.source || '(none)';
  bySource[k] = bySource[k] || { n: 0, missPivot: 0, missInsight: 0, sum: 0 };
  const s = bySource[k]; s.n++; s.sum += q.score;
  if (q.core && !q.core.pivot) s.missPivot++;
  if (q.core && !q.core.insight) s.missInsight++;
}
console.log('\n按来源分：');
for (const [k, s] of Object.entries(bySource)) {
  console.log('  ' + k.padEnd(10) + s.n + ' 份 · 均分 ' + Math.round(s.sum / s.n) + ' · 缺 pivot ' + s.missPivot + ' · 缺 insight ' + s.missInsight);
}
console.log('\n各维度平均失分（越低越好，满分 100 分摊）:');
const maxDims = Object.keys(rules.DIM_MAX || {});
for (const [d, v] of Object.entries(dimLoss).sort((a, b) => b[1] - a[1])) {
  console.log('  ' + d.padEnd(12) + (v / reports.length).toFixed(1) + ' 分/份   (共 ' + v.toFixed(0) + ')');
}
console.log('\n命中次数最多的规则 top8:');
for (const [id, n] of Object.entries(issueCount).sort((a, b) => b[1] - a[1]).slice(0, 8)) {
  console.log('  ' + String(n).padStart(4) + ' 次  ' + id);
}
console.log('\nissues 样例: ' + JSON.stringify(sampleIssue).slice(0, 240));

// 日报推送账本
const pd = path.join(DATA, 'pushed');
if (fs.existsSync(pd)) {
  console.log('\n=== 日报推送账本（最近 6 天） ===');
  const files = fs.readdirSync(pd).filter((f) => f.endsWith('.json')).sort().slice(-6);
  for (const f of files) {
    const j = JSON.parse(fs.readFileSync(path.join(pd, f), 'utf8'));
    const items = j.items || j.entries || j.reports || [];
    console.log('  ' + f + ' 件数 ' + (Array.isArray(items) ? items.length : '?') + '  字段 ' + Object.keys(j).join(','));
  }
}
