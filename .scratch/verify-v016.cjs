/* v0.16.0 端到端验证：每个修复在真实数据上跑一遍 */
(async () => {
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const HOME = os.homedir();
const DATA = path.join(HOME, '.dsh-fupan');
const ROOT = 'D:/dsh/fupan-plugin';
const storage = require(ROOT + '/server/storage.js');
const sync = require(ROOT + '/server/sync.js');
const results = [];
function check(name, cond, detail) {
  results.push((cond ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : ''));
  if (!cond) process.exitCode = 1;
}
function sh(cmd, args, opts) { return execFileSync(cmd, args, Object.assign({ encoding: 'utf8' }, opts)); }
function shOk(cmd, args) { try { return sh(cmd, args); } catch (e) { return String(e.stdout || ''); } } /* doctor 有硬问题时退出码 1，输出照收 */

/* ---- T1. months 窗口（真实数据）：query 只捞目标月 ---- */
const store = storage.open(DATA);
const dec = store.query({ limit: 1000000, months: ['2026-12'] });
const decDates = Array.from(new Set(dec.reports.map((r) => String(r.date || String(r.id).slice(0, 10)))));
check('T1 months 过滤：12 月查询只含 12 月记录', decDates.every((d) => d.startsWith('2026-12')) && decDates.length > 0, decDates.join(','));
const all = store.query({ limit: 1000000 });
check('T1 months 过滤：全量查询条数不变（' + all.reports.length + '）', all.reports.length >= 146);

/* ---- T2. 跨日臂真实效果：12-01 日报含 11-30 id 的午夜缝记录 ---- */
const dig = JSON.parse(sh('node', [ROOT + '/digest/digest.js', '--date', '2026-12-01', '--data-dir', DATA, '--dry-run']).trim().split('\n').pop());
check('T2 日报跨日臂：12-01 收到午夜缝记录（count=' + dig.count + '）', dig.count === 1);

/* ---- T3. 同步退避重试（克隆环境，真实 git 对象）---- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-verify-'));
const clone = path.join(tmp, 'clone');
const bare = path.join(tmp, 'origin.git');
sh('git', ['clone', '-q', '--no-hardlinks', DATA, clone]);
sh('git', ['clone', '-q', '--bare', clone, bare]);
sh('git', ['-C', clone, 'remote', 'set-url', 'origin', bare]);
/* 制造待推内容 */
fs.writeFileSync(path.join(clone, 'verify-marker.txt'), 'retry test');
sh('git', ['-C', clone, 'add', 'verify-marker.txt']);
sh('git', ['-C', clone, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'verify: retry marker']);
/* 弄坏远端 → runSync 应失败并排重试 */
sh('git', ['-C', clone, 'remote', 'set-url', 'origin', path.join(tmp, 'nope', 'missing.git')]);
const child = require('child_process').fork(ROOT + '/.scratch/sync-verify-child.cjs', [clone, '800'], { silent: true });
let childOut = '';
child.stdout.on('data', (d) => { childOut += d; });
/* 轮询等重试状态出现（子进程 boot + 首轮 git 命令约 1s，固定快照会竞态） */
let st1 = null;
for (let i = 0; i < 40; i++) { st1 = sync.readStatus(clone); if (st1 && st1.retry) break; await new Promise((r) => setTimeout(r, 100)); }
check('T3 重试：失败后状态文件记录退避（attempt>=1）', st1 && st1.retry && st1.retry.attempt >= 1, JSON.stringify(st1 && st1.retry));
/* 远端仍坏时重试会继续失败递增——先确认 attempt 在涨（真·自愈机器在转） */
let stMid = null;
for (let i = 0; i < 40; i++) { stMid = sync.readStatus(clone); if (stMid && stMid.retry && stMid.retry.attempt >= 2) break; await new Promise((r) => setTimeout(r, 100)); }
check('T3 重试：坏远端期间 attempt 持续递增（自愈机器在转）', stMid && stMid.retry && stMid.retry.attempt >= 2, 'attempt=' + (stMid && stMid.retry ? stMid.retry.attempt : 'null'));
/* 修好远端 → 下一次退避到点应成功并清掉重试态 */
sh('git', ['-C', clone, 'remote', 'set-url', 'origin', bare]);
let st2 = null;
for (let i = 0; i < 60; i++) { st2 = sync.readStatus(clone); if (st2 && st2.ok === true && !st2.retry) break; await new Promise((r) => setTimeout(r, 100)); }
check('T3 重试：远端修好后自愈成功（ok=' + st2.ok + '）', st2 && st2.ok === true);
check('T3 重试：成功后 retry 状态清除', !st2.retry);
const bareTree = sh('git', ['-C', bare, 'ls-tree', '-r', '--name-only', 'HEAD']).trim();
check('T3 重试：标记文件真的推上了远端', bareTree.indexOf('verify-marker.txt') >= 0);
child.kill();

/* ---- T4. doctor vendor 漂移（真实数据副本）---- */
const vdir = path.join(tmp, 'data-copy');
fs.cpSync(DATA, vdir, { recursive: true, filter: (src) => !/\.git($|\\)/.test(src) });
fs.appendFileSync(path.join(vdir, '.digest', 'digest', 'digest.js'), '\n// drift-test');
const doc1 = shOk('node', [ROOT + '/tools/doctor.js', '--data-dir', vdir]).trim();
check('T4 vendor 漂移：doctor 点名落后文件', /sync\.vendor/.test(doc1) && /落后本地/.test(doc1) && /digest\.js/.test(doc1));
fs.copyFileSync(path.join(DATA, '.digest', 'digest', 'digest.js'), path.join(vdir, '.digest', 'digest', 'digest.js'));
const doc2 = shOk('node', [ROOT + '/tools/doctor.js', '--data-dir', vdir]).trim();
check('T4 vendor 漂移：恢复后回到一致', /sync\.vendor.*一致/.test(doc2.replace(/\s+/g, ' ')));

/* ---- T5. 存量派生 summary：真实数据无缺失、无超长 ---- */
const over = all.reports.filter((r) => r.summary && r.summary.trim().length > 60);
const missing = all.reports.filter((r) => !String(r.summary || '').trim());
check('T5 派生：146 份全部有一句话结论', missing.length === 0);
check('T5 派生：无超长 summary（>60 字 ' + over.length + ' 份，均为当场稿非派生）', over.every((r) => r.source !== 'backfill'));

/* ---- T6. 同题盘点（真实数据）---- */
const { auditDuplicates } = require(ROOT + '/tools/audit-duplicates.js');
const dup = auditDuplicates({ dataDir: DATA });
check('T6 盘点：真实数据盘出 3 组重复', dup.duplicateGroups === 3, dup.duplicates.map((g) => g.key + 'x' + g.count).join(' / '));

console.log(results.join('\n'));
fs.rmSync(tmp, { recursive: true, force: true });
})().catch((e) => { console.error('VERIFY FAIL:', e.message); process.exit(1); });
