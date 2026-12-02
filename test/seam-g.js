'use strict';
/* 缝 G：存储层换底 + 存量迁移工具（server/storage.js / tools/migrate-reports.js）。
   走真实子进程跑 CLI，不 mock 文件系统。 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const MIGRATE = path.join(__dirname, '..', 'tools', 'migrate-reports.js');
const storage = require('../server/storage');

function makeDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-g-'));
  fs.mkdirSync(path.join(dir, 'reports'), { recursive: true });
  return dir;
}

function runMigrate(args) {
  return new Promise((resolve) => {
    const env = Object.assign({}, process.env);
    delete env.FUPAN_DATA_DIR;
    const child = spawn(process.execPath, [MIGRATE].concat(args), { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

function lastJson(out) {
  const lines = out.trim().split('\n').filter(Boolean);
  return JSON.parse(lines[lines.length - 1]);
}

async function main() {
  let passed = 0;
  const ok = (cond, label) => { assert.ok(cond, label); passed++; };

  // ---- 1. 老日文件拆成每交付一文件 ----
  const dir = makeDir();
  fs.writeFileSync(path.join(dir, 'reports', '2026-02-03.json'), JSON.stringify({
    date: '2026-02-03',
    reports: [
      { id: '2026-02-03_aaaaaaaaaaaaaa', title: '有 id 的老交付', stages: { what: '老' }, session: 's1', created_at: '2026-02-03T08:00:00.000Z', hash: 'aaaaaaaaaaaaaa' },
      { title: '没有 id 的老记录', stages: { what: 'hash 兜底' }, session: 's2', created_at: '2026-02-03T09:00:00.000Z' }
    ]
  }, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'reports', '2026-02-04.json'), '{oops', 'utf8');

  const dry = await runMigrate(['--data-dir', dir, '--dry-run']);
  const dryJson = lastJson(dry.out);
  ok(dryJson.dryRun === true && dryJson.legacyFound === 1 && dryJson.legacySplit === 2, 'dry-run 只报数不写盘');
  ok(fs.existsSync(path.join(dir, 'reports', '2026-02-03.json')), 'dry-run 后老日文件还在');
  ok(dry.code === 1 && dryJson.errors.length === 1, '读不出来的老日文件进 errors 并让退出码非 0');

  const first = await runMigrate(['--data-dir', dir]);
  const firstJson = lastJson(first.out);
  ok(firstJson.ok === true && firstJson.legacySplit === 2, '正式迁移拆出 2 个交付文件');
  ok(firstJson.deliveries === 2, '迁移后交付总数对得上');
  ok(!fs.existsSync(path.join(dir, 'reports', '2026-02-03.json')), '老日文件已移出 reports 根目录');
  ok(fs.existsSync(path.join(dir, 'reports', '_legacy', '2026-02-03.json')), '原件保留在 _legacy/（可回滚）');
  const monthDir = path.join(dir, 'reports', '2026-02');
  const files = fs.readdirSync(monthDir).filter((f) => f.endsWith('.json'));
  ok(files.length === 2, 'reports/<yyyy-mm>/ 下两份文件');
  ok(files.every((f) => /^2026-02-03_[0-9a-f]{6,}\.json$/.test(f)), '文件名就是交付 id');
  ok(fs.readFileSync(path.join(dir, 'reports', '2026-02-04.json'), 'utf8') === '{oops', '损坏的老日文件一个字节没动');
  ok(fs.existsSync(path.join(dir, 'reports', '2026-02-04.json.corrupt-')) === false, '迁移工具不 quarantine（留给读取侧）');

  // ---- 2. 幂等 ----
  const again = await runMigrate(['--data-dir', dir]);
  const againJson = lastJson(again.out);
  ok(againJson.legacyFound === 0 && againJson.legacySplit === 0 && againJson.deliveries === 2, '重复迁移不产生第二份');

  // ---- 3. 存储层读：新旧混排 + 损坏只影响那一份 ----
  fs.writeFileSync(path.join(dir, 'reports', '2026-02-05.json'), JSON.stringify({
    date: '2026-02-05', reports: [{ id: '2026-02-05_bbbbbbbbbbbbbb', title: '直接写的老文件', stages: { what: 'x' }, session: 's3' }]
  }, null, 2), 'utf8');
  const store = storage.open(dir);
  const day5 = store.readDay('2026-02-05');
  ok(day5.status === 'ok' && day5.reports.length === 1, '老日文件未迁移也能读（增量迁移）');
  const day4 = store.readDay('2026-02-04');
  ok(day4.corrupt === 1 && day4.reports.length === 0, '损坏文件被计成 corrupt，不当成"那天没交付"');
  const q = store.query({ limit: 100 });
  ok(q.total === 3 && q.skipped === 1, '全量查询：3 条交付 + 1 个读不出来的文件');
  ok(store.listDates().join(',') === '2026-02-05,2026-02-04,2026-02-03', '日期倒序列出（新旧布局合并）');

  // ---- 3b. months 过滤（v0.16）：日报跨日臂按月开窗，不 stat 全部历史 ----
  const qFeb = store.query({ limit: 100, months: ['2026-02'] });
  ok(qFeb.total === 3, 'months 命中当月全部交付');
  const qJan = store.query({ limit: 100, months: ['2026-01'] });
  ok(qJan.total === 0, 'months 之外的月份一条不读');
  const qMix = store.query({ limit: 100, months: ['2026-01', '2026-02'] });
  ok(qMix.total === 3, 'months 多个月并集');

  // ---- 4. 疑似同题重复清单（只列不改）----
  const dupDir = makeDir();
  fs.writeFileSync(path.join(dupDir, 'reports', '2026-02-06.json'), JSON.stringify({
    date: '2026-02-06',
    reports: [
      { id: '2026-02-06_cccccccccccccc', title: '论文按14题问卷口径同步', session: 's9', stages: { what: 'a' } },
      { id: '2026-02-06_dddddddddddddd', title: '论文按14题问卷口径同步', session: 's9', stages: { what: 'b' } }
    ]
  }, null, 2), 'utf8');
  const dup = await runMigrate(['--data-dir', dupDir]);
  const dupJson = lastJson(dup.out);
  ok(dupJson.duplicates.length === 1 && dupJson.duplicates[0].items.length === 2, '列出同会话同标题的疑似重复（不自动合并）');
  ok(dupJson.deliveries === 2, '疑似重复的两条都保留');

  // ---- 5. 空目录 / 不存在的目录不炸 ----
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-g-empty-'));
  const empty = await runMigrate(['--data-dir', emptyDir]);
  ok(empty.code === 0 && lastJson(empty.out).legacyFound === 0, '空目录正常退出');
  const missing = await runMigrate(['--data-dir', path.join(emptyDir, 'nope')]);
  ok(missing.code === 0 && /数据目录不存在/.test(missing.out), '目录不存在时只提示，不报错');

  console.log('SEAM G: ' + passed + ' PASS');
}

main().catch((e) => { console.error('SEAM G FAIL:', e.message); process.exit(1); });
