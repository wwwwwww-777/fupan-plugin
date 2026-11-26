'use strict';
/* 复盘视图模型 — 纯函数（缝 C）
   reports（含 date 字段）→ 按天分组、组内时间倒序

   标签表也放在这里，作为「四问 / 旧八阶段 → 中文」的唯一来源：
   - 日报脚本直接 require 本文件；
   - 面板在浏览器里跑，不能 require，所以宿主半（lib/host.mjs）把 labels
     随 /fupan-panel/reports 一起下发，浏览器只用下发的这一份。
   两边从此不会各写一份标签而悄悄漂移。 */

const STAGE_ORDER = ['what', 'how', 'why', 'verify'];

const STAGE_LABELS = {
  what: '是什么',
  how: '怎么工作',
  why: '为什么这样设计',
  verify: '怎么验证'
};

/* 工单09 之前的八阶段格式：只读兼容，旧报告不该被渲染成英文键 */
const LEGACY_STAGE_LABELS = {
  understanding: '理解',
  investigation: '侦查',
  options: '方案生成',
  decision: '决策',
  execution: '执行',
  iterations: '试错与转折',
  verification: '验证',
  delivery: '交付'
};

function stageLabel(key) {
  return STAGE_LABELS[key] || LEGACY_STAGE_LABELS[key] || String(key);
}

/* 四问按固定顺序在前，其它（旧格式/未来新增）按原顺序跟在后面 */
function orderedStageKeys(stages) {
  const keys = [];
  const seen = new Set();
  const src = stages || {};
  for (const k of STAGE_ORDER) {
    if (src[k]) { keys.push(k); seen.add(k); }
  }
  for (const k of Object.keys(src)) {
    if (!seen.has(k) && src[k]) keys.push(k);
  }
  return keys;
}

function buildViewModel(reports) {
  const byDay = new Map();
  const tags = new Set();
  for (const r of reports) {
    const day = r.date || String(r.id || '').split('_')[0] || '';
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(r);
    for (const t of (r.methodology_tags || [])) tags.add(t);
  }
  const days = Array.from(byDay.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(function (entry) {
      const date = entry[0];
      const items = entry[1].slice()
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
        .map(function (r) {
          return {
            id: r.id,
            title: r.title,
            time: r.created_at,
            load_bearing: r.load_bearing || [],
            methodology_tags: r.methodology_tags || [],
            session: r.session || '',
            report: r
          };
        });
      return { date: date, items: items };
    });
  return { days: days, tags: Array.from(tags).sort() };
}

module.exports = {
  buildViewModel,
  stageLabel,
  orderedStageKeys,
  STAGE_ORDER,
  STAGE_LABELS,
  LEGACY_STAGE_LABELS
};
