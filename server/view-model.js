'use strict';
/* 复盘视图模型 — 纯函数（缝 C）
   面板与查询工具共用：reports（含 date 字段）→ 按天分组、组内时间倒序 */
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

module.exports = { buildViewModel: buildViewModel };
