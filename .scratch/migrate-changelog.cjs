/* 一次性迁移：从 git HEAD 的旧 README 抽取版本史，并入 CHANGELOG.md（版本倒序） */
const { execSync } = require('child_process');
const fs = require('fs');
const oldReadme = execSync('git show HEAD:README.md', { cwd: 'D:/dsh/fupan-plugin', encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
const curChangelog = fs.readFileSync('D:/dsh/fupan-plugin/CHANGELOG.md', 'utf8');

function extract(md) {
  const lines = md.split('\n');
  const heads = [];
  lines.forEach((l, i) => { const m = l.match(/^## (v[\d.]+)[^\n]*$/); if (m) heads.push({ i, ver: m[1] }); });
  const out = new Map();
  heads.forEach((h, idx) => {
    const end = idx + 1 < heads.length ? heads[idx + 1].i : lines.length;
    out.set(h.ver, lines.slice(h.i, end).join('\n').replace(/\s+$/, ''));
  });
  return out;
}
function vkey(v) { const p = v.slice(1).split('.').map(Number); return p[0] * 10000 + p[1] * 100 + (p[2] || 0); }

const readmeSecs = extract(oldReadme);
const changelogSecs = extract(curChangelog);
console.log('README sections:', [...readmeSecs.keys()].join(', '));
console.log('CHANGELOG sections:', [...changelogSecs.keys()].join(', '));

const all = new Map();
for (const [v, s] of readmeSecs) all.set(v, s);
for (const [v, s] of changelogSecs) {
  if (!all.has(v)) all.set(v, s);
  else if (v === 'v0.14.0') {
    /* README 详细版为准，CHANGELOG 简版里的独有 bullet 补记 */
    all.set(v, s + '\n\n补记（简版合并）：\n- 工具错误返回带稳定 `code`（VALIDATION / ID_FORMAT / ID_NOT_FOUND / READ_FAILED / WRITE_FAILED / UNKNOWN_TOOL / INTERNAL），测试优先断言 code\n- 本版曾在远端 `fupan-data` 的 `plugin` 分支以单一提交收口（独立仓库化之前的历史拓扑）');
  }
}
const order = [...all.keys()].sort((a, b) => vkey(b) - vkey(a));
console.log('final order:', order.join(' > '));

const header = '# Changelog\n\n所有版本变更记录，最新在前。早期版本的逐缝演化叙述保留自原 README。\n\n';
fs.writeFileSync('D:/dsh/fupan-plugin/CHANGELOG.md', header + order.map((v) => all.get(v)).join('\n\n') + '\n');
console.log('CHANGELOG.md written, ' + order.length + ' versions');
