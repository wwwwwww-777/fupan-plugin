'use strict';
/* 缝 J（v0.14）：规则单一来源 + 体检 + 跨平台安装器。
   这一缝守的是「可维护性」：规则只能有一份、每条规则有机器名、
   体检能自己发现问题、调度器生成物在不同平台上都成立。 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const rules = require('../server/rules.js');
const storage = require('../server/storage.js');
const { doctor } = require('../tools/doctor.js');
const sched = require('../tools/install-schedule.js');

let pass = 0;
function ok(cond, name) { if (cond) { pass++; return; } console.error('SEAM J FAIL: ' + name); process.exitCode = 1; }

/* ---- 一、规则表 ---- */
const ids = rules.RULES.map((r) => r.id);
ok(ids.length >= 20, '规则表有 ' + ids.length + ' 条规则（判分 + 告警都在这一处）');
ok(new Set(ids).size === ids.length, '规则 id 唯一（没有两条同名规则互相覆盖）');
ok(rules.RULES.every((r) => typeof r.id === 'string' && r.id.indexOf('.') > 0), '每条规则都有机器名（测试断言 id，改文案不会断）');
ok(rules.RULES.every((r) => r.dim === null || (rules.DIM_MAX[r.dim] > 0 && r.penalty >= 0)), '每条规则的维度/扣分都合法');
ok(Object.keys(rules.DIM_MAX).reduce((a, k) => a + rules.DIM_MAX[k], 0) === 100, '八维满分合计 100');

const full = rules.evaluate({
  title: '把规则收成一张表', summary: '判分与告警不再各写一份',
  stages: { what: '新增 server/rules.js', how: 'mcp-server 只转发', why: '选规则表（没选两份实现）——因为已经漂移过一次', verify: 'node tools/check.js 通过' },
  evidence: 'npm test 287 断言全绿', pivot: '原以为判分和告警能各管一段，看到 why 正则有 2 处不一致，于是合并成规则表',
  insight: '同一件事有两条实现，早晚会漂移'
});
ok(full.score === 100 && full.core.complete, '满分样例仍然满分（规则合并没有把口径改坏）');
ok(full.violations.length === 0, '满分样例零违规项');
ok(full.violations.every((v) => v.id && v.dim !== undefined), '违规项带 id 与维度（可被机器聚合）');

const hollow = rules.evaluate({ title: 't', summary: '做了一件事', stages: { what: '改了 a.js', how: '跑了命令', verify: '待验证' } });
ok(hollow.score <= 55 && hollow.violations.some((v) => v.id === 'pivot.missing'), '没有核心时低分且违规 id 点名 pivot.missing');

const warns = rules.lint({ title: 't', summary: 'x', stages: { what: 'y' } });
ok(warns.every((w) => typeof w === 'string'), 'lint 返回人读的字符串（保存告警格式不变）');
ok(!warns.some((w) => /verify 段空着|套话/.test(w)), '只计分的判定不进保存告警（scoreOnly）');

/* ---- 二、体检 ---- */
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-j-'));
const store = storage.open(DIR);
store.writeDelivery({ id: '2026-03-01_cccccccccccccccc', date: '2026-03-01', hash: 'cccccccccccccccc', title: '三月的交付', summary: '有结论', stages: { what: '做了什么' }, created_at: '2026-03-01T09:00:00.000Z' });

const d1 = doctor({ dataDir: DIR });
const byId = {};
for (const c of d1.checks) byId[c.id] = c;
ok(byId['data.reports'] && /1 份交付/.test(byId['data.reports'].detail), '体检报出交付份数');
ok(byId['creds.feishu'] && byId['creds.feishu'].level === 'fail', '缺飞书凭据是硬问题（日报发不出去）');

// v0.14 修复：webhook / 环境变量都是正常配置，不能判成「发不出去」
process.env.FUPAN_WEBHOOK_URL = 'https://open.feishu.cn/open-apis/bot/v2/hook/test';
const dWebhook = doctor({ dataDir: DIR });
delete process.env.FUPAN_WEBHOOK_URL;
ok(dWebhook.checks.some((c) => c.id === 'creds.feishu' && c.level === 'ok'), '配了 webhook 时体检不再误报（webhook 是独立通道）');
ok(d1.ok === false, '有硬问题时体检退出码为 1');
ok(byId['runtime.version'] && new RegExp('契约 ' + store.SCHEMA).test(byId['runtime.version'].detail), '体检报出插件版本与数据契约版本');

fs.writeFileSync(path.join(DIR, 'reports', '2026-03', '2026-03-02_dddddddddddddddd.json'), '{ 坏文件', 'utf8');
const d2 = doctor({ dataDir: DIR });
ok(d2.checks.some((c) => c.id === 'data.corrupt' && c.level === 'fail'), '损坏文件被体检点名为硬问题');
ok(d2.checks.some((c) => c.id === 'data.junk' && c.level === 'ok'), '没有残留锁时明确说 ok');

const missing = doctor({ dataDir: path.join(DIR, 'not-there') });
ok(missing.ok === false && missing.checks.some((c) => c.id === 'data.dir' && c.level === 'fail'), '数据目录不存在时明确报错');

// v0.15：分数存在但口径是旧规则算的（quality.rules 缺失/落后）→ 点名重算，不再谎报「全部带质量分」
const DIR2 = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-j-stale-'));
const store2 = storage.open(DIR2);
store2.writeDelivery({ id: '2026-03-03_eeeeeeeeeeeeeeee', date: '2026-03-03', hash: 'eeeeeeeeeeeeeeee', title: '旧分数的交付', summary: '有结论', stages: { what: '做了什么' }, created_at: '2026-03-03T09:00:00.000Z', quality: { score: 50, dims: { budgets: 0, antiBoilerplate: 5 }, issues: [] } });
store2.writeDelivery({ id: '2026-03-04_ffffffffffffffff', date: '2026-03-04', hash: 'ffffffffffffffff', title: '新分数的交付', summary: '有结论', stages: { what: '做了什么' }, created_at: '2026-03-04T09:00:00.000Z', quality: rules.qualityScore({ title: '新分数的交付', summary: '有结论', stages: { what: '做了什么' }, source: 'live', date: '2026-03-04', provenance: 'p' }) });
const dStale = doctor({ dataDir: DIR2 });
const staleCheck = dStale.checks.find((c) => c.id === 'data.contract');
ok(staleCheck && staleCheck.level === 'warn' && /1 份分数是旧规则算的/.test(staleCheck.detail), '旧规则的分数被点名重算（新戳的记录不算 stale）');

// v0.16：云端 vendored 代码与本地一致性（sync.vendor）。require setup-cloud-digest 取
// VENDOR 清单不得有副作用（doctor 也会 require 它）——main() 带 require.main 守卫
const VENDOR = require('../tools/setup-cloud-digest.js').VENDOR;
ok(VENDOR.length >= 5, 'VENDOR 清单至少 5 个文件（digest/storage/view-model/version/dates）');
const DIRV = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-j-vendor-'));
for (const pair of VENDOR) {
  fs.mkdirSync(path.dirname(path.join(DIRV, pair[1])), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', pair[0]), path.join(DIRV, pair[1]));
}
const dV1 = doctor({ dataDir: DIRV });
const vOk = dV1.checks.find((c) => c.id === 'sync.vendor');
ok(vOk && vOk.level === 'ok' && new RegExp(VENDOR.length + ' 个文件').test(vOk.detail), 'vendored 一致时 sync.vendor 报 ok（require setup-cloud-digest 无副作用）');
// 行尾假阳性：云端在 Windows checkout 的 vendored 文件是 CRLF，本地是 LF，
// 只差行尾不算漂移（以前按原始字符串比，sync.vendor 长期误报"落后本地"）。
for (const pair of VENDOR) {
  const p = path.join(DIRV, pair[1]);
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/\r?\n/g, '\r\n'), 'utf8');
}
const dVcrlf = doctor({ dataDir: DIRV });
const vCrlf = dVcrlf.checks.find((c) => c.id === 'sync.vendor');
ok(vCrlf && vCrlf.level === 'ok', '仅行尾不同（CRLF vs LF）不算漂移（sync.vendor 假阳性已修）');
fs.appendFileSync(path.join(DIRV, VENDOR[0][1]), String.fromCharCode(10) + '// drift', 'utf8');
const dV2 = doctor({ dataDir: DIRV });
const vDrift = dV2.checks.find((c) => c.id === 'sync.vendor');
ok(vDrift && vDrift.level === 'warn' && /落后本地/.test(vDrift.detail), 'vendored 漂移时 sync.vendor 点名重拷');
fs.unlinkSync(path.join(DIRV, VENDOR[1][1]));
const dV3 = doctor({ dataDir: DIRV });
const vMiss = dV3.checks.find((c) => c.id === 'sync.vendor');
ok(vMiss && vMiss.level === 'warn' && /缺 1 个/.test(vMiss.detail), 'vendored 缺文件时 sync.vendor 报缺失');

// v0.15 存量清洗：自述回填没标 source 的记录归位 + 补 occurred_at，幂等且可追溯
const { cleanBackfillMeta } = require('../tools/clean-backfill-meta.js');
const DIR3 = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-j-clean-'));
const store3 = storage.open(DIR3);
store3.writeDelivery({ id: '2026-03-05_1111111111111111', date: '2026-03-05', hash: '1111111111111111', title: '扫描稿没标 source', summary: '有结论', stages: { what: '做了什么' }, provenance: '兜底扫描回填：会话日志分析，非当场生成', source: 'live', created_at: '2026-11-26T14:00:00.000Z' });
const cleaned = cleanBackfillMeta({ dataDir: DIR3 });
ok(cleaned.flippedSource === 1 && cleaned.filledOccurredAt === 1, '清洗报告：归位 1 份 source + 补 1 份 occurred_at');
const cleanedRec = store3.readDelivery('2026-03-05_1111111111111111').rec;
ok(cleanedRec.source === 'backfill' && cleanedRec.occurred_at === '2026-03-05T00:00:00', '清洗后 source=backfill、occurred_at=交付日零点');
ok(cleanedRec.quality.rules === rules.RULES_VERSION, '清洗重算的分数带新规则戳');
ok(Array.isArray(cleanedRec.timeline) && /存量清洗/.test(cleanedRec.timeline[cleanedRec.timeline.length - 1].note), '清洗动作记进 timeline（可追溯）');
const again = cleanBackfillMeta({ dataDir: DIR3 });
ok(again.flippedSource === 0 && again.filledOccurredAt === 0 && again.rescored === 0, '清洗幂等：第二遍什么也不动');
const DIR4 = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-j-dry-'));
const store4 = storage.open(DIR4);
store4.writeDelivery({ id: '2026-03-06_2222222222222222', date: '2026-03-06', hash: '2222222222222222', title: '干跑样例', summary: '有结论', stages: { what: '做了什么' }, provenance: '兜底扫描回填：非当场生成', source: 'live', created_at: '2026-11-26T14:00:00.000Z' });
const dry = cleanBackfillMeta({ dataDir: DIR4, dryRun: true });
ok(dry.flippedSource === 1 && dry.dryRun === true, '干跑照常报告要动什么');
ok(store4.readDelivery('2026-03-06_2222222222222222').rec.source === 'live', '干跑不动数据');

// v0.16 存量补全：回填稿缺 summary 从 what 首句派生，只动回填稿，幂等可追溯
const { deriveSummaries, deriveFromWhat } = require('../tools/derive-summaries.js');
ok(deriveFromWhat('第一句结论。第二句细节') === '第一句结论', '派生取 what 首句');
ok(deriveFromWhat('short') === 'short', '预算内原样返回');
ok(deriveFromWhat('一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九').length <= 60, '无边界时硬截加省略号也不超 60 字预算（……占 2 字符）');
ok(deriveFromWhat(deriveFromWhat('一二三四五六七八九十一二三四五六七八九十一二三四五六七八九，这里是第二段边界后面还有很多字很多字很多字很多字')).length <= 60, '边界截断不超预算');
ok(deriveFromWhat('') === '', 'what 为空返回空（宁缺勿造）');
const DIR5 = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-j-derive-'));
const store5 = storage.open(DIR5);
store5.writeDelivery({ id: '2026-03-07_3333333333333333', date: '2026-03-07', hash: '3333333333333333', title: '扫描稿没 summary', stages: { what: '交付了一个东西。细节很多' }, source: 'backfill', created_at: '2026-11-26T14:00:00.000Z' });
store5.writeDelivery({ id: '2026-03-08_4444444444444444', date: '2026-03-08', hash: '4444444444444444', title: '当场稿没 summary', stages: { what: '当场写的。不该被工具代笔' }, source: 'live', created_at: '2026-11-26T14:00:00.000Z' });
store5.writeDelivery({ id: '2026-03-09_5555555555555555', date: '2026-03-09', hash: '5555555555555555', title: '回填稿连 what 都没有', stages: {}, source: 'backfill', created_at: '2026-11-26T14:00:00.000Z' });
const drvDry = deriveSummaries({ dataDir: DIR5, dryRun: true });
ok(drvDry.derived === 1 && drvDry.skippedNoWhat === 1, '干跑：只动回填缺 summary 的（当场稿不动、无 what 跳过）');
ok(store5.readDelivery('2026-03-07_3333333333333333').rec.summary === undefined, '干跑不动数据');
const drv = deriveSummaries({ dataDir: DIR5 });
ok(drv.derived === 1, '正式跑派生 1 份');
const drvRec = store5.readDelivery('2026-03-07_3333333333333333').rec;
ok(drvRec.summary === '交付了一个东西' && drvRec.quality.rules === rules.RULES_VERSION, 'summary 取 what 首句且分数带新规则戳');
ok(Array.isArray(drvRec.timeline) && /存量补全/.test(drvRec.timeline[drvRec.timeline.length - 1].note), '派生动作记进 timeline');
ok(store5.readDelivery('2026-03-08_4444444444444444').rec.summary === undefined, '当场稿缺 summary 不代笔（写作纪律归保存路径管）');
const drvAgain = deriveSummaries({ dataDir: DIR5 });
ok(drvAgain.derived === 0, '派生幂等：第二遍什么也不动');

// v0.16 同题重复盘点：归一化分组 ≥2 才报，只报告不合并
const { auditDuplicates, normalizeTitle } = require('../tools/audit-duplicates.js');
ok(normalizeTitle('  复盘 v0.5：修缺陷 ') === '复盘 v0.5：修缺陷', '归一化压空白');
ok(normalizeTitle('复盘 v1.2.3') === '复盘', '归一化剥尾部版本号');
ok(normalizeTitle('复盘（补）') === '复盘', '归一化剥括注后缀');
ok(normalizeTitle('tech-intel — 爬取三层改造') === 'tech-intel', '归一化剥破折号尾巴（主标题分组）');
const DIR6 = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-j-dup-'));
const store6 = storage.open(DIR6);
store6.writeDelivery({ id: '2026-03-10_6666666666666666', date: '2026-03-10', hash: '6666666666666666', title: 'tech-intel — 爬取三层改造', summary: 'a', stages: { what: 'x' }, created_at: '2026-03-10T09:00:00.000Z' });
store6.writeDelivery({ id: '2026-03-11_7777777777777777', date: '2026-03-11', hash: '7777777777777777', title: 'tech-intel — 简报瘦身', summary: 'b', stages: { what: 'y' }, created_at: '2026-03-11T09:00:00.000Z' });
store6.writeDelivery({ id: '2026-03-12_8888888888888888', date: '2026-03-12', hash: '8888888888888888', title: '完全不同的一件事', summary: 'c', stages: { what: 'z' }, created_at: '2026-03-12T09:00:00.000Z' });
const dup1 = auditDuplicates({ dataDir: DIR6 });
ok(dup1.total === 3 && dup1.duplicateGroups === 1, '同题 2 条聚成 1 组，独题不进组');
ok(dup1.duplicates[0].key === 'tech-intel' && dup1.duplicates[0].count === 2 && dup1.duplicates[0].span === 2, '组内报出条数与跨度');
const dupSolo = auditDuplicates({ dataDir: DIR6, min: 3 });
ok(dupSolo.duplicateGroups === 0, 'min=3 时 2 条的组不再报告');
ok(dup1.duplicates[0].items.every((it) => it.id && typeof it.score !== 'undefined'), '组内条目带 id 与分数');

/* ---- 三、跨平台安装器（只断言生成物，不碰系统） ---- */
const opts = sched.parseArgs(['--at', '21:00', '--data-dir', DIR, '--days', '2']);
ok(opts.hour === 21 && opts.minute === 0, '--at 21:00 解析成 21:00');
let threw = false;
try { sched.parseArgs(['--at', '25:00']); } catch { threw = true; }
ok(threw, '非法时间被拒绝（不会装出一个永不触发的任务）');

const cmd = sched.buildCmdScript(opts);
ok(/--catch-up --catch-up-days 2/.test(cmd) && cmd.indexOf(DIR) >= 0, 'Windows 生成物：.cmd 里带补发参数与数据目录');
const xml = sched.buildTaskXml(opts, new Date(2026, 11, 3, 10, 0, 0));
ok(/<StartBoundary>2026-12-03T21:00:00<\/StartBoundary>/.test(xml), 'Windows 任务 XML：每天 21:00 定点触发');
ok(/<StartWhenAvailable>true<\/StartWhenAvailable>/.test(xml), 'Windows 任务 XML：错过 21:00 后开机补跑（不再永久丢掉这一晚）');
ok(/<DisallowStartIfOnBatteries>false<\/DisallowStartIfOnBatteries>/.test(xml) && /<StopIfGoingOnBatteries>false<\/StopIfGoingOnBatteries>/.test(xml), 'Windows 任务 XML：用电池也照跑（21:00 常常正是在用电池）');
ok(/<ExecutionTimeLimit>PT30M<\/ExecutionTimeLimit>/.test(xml), 'Windows 任务 XML：30 分钟执行上限（不留下僵死的 node 进程）');
ok(/<WakeToRun>true<\/WakeToRun>/.test(xml), 'Windows 任务 XML：睡眠中也能被唤醒执行（人不在也不丢这一晚）');
ok(/<StartBoundary>2026-12-03T22:00:00<\/StartBoundary>/.test(xml), 'Windows 任务 XML：22:00 有重试槽（21:00 那轮半途失败还有一次）');
const retryNextDay = sched.buildTaskXml(sched.parseArgs(['--at', '23:30', '--data-dir', DIR]), new Date(2026, 11, 3, 10, 0, 0));
ok(/<StartBoundary>2026-12-04T00:30:00<\/StartBoundary>/.test(retryNextDay), '重试槽跨零点时日期正确进位（23:30 → 次日 00:30）');
ok(xml.indexOf('<' + sched.TASK_NAME) < 0 && xml.indexOf('\\' + sched.TASK_NAME) > 0, 'Windows 任务 XML：任务名固定（重装覆盖同一条）');
ok(/<Command>"[^"]*wscript\.exe"<\/Command>/.test(xml), 'Windows 任务 XML：用 GUI 宿主 wscript，避免弹出控制台');
ok(/<Arguments>[^<]*fupan-digest\.vbs[^<]*<\/Arguments>/.test(xml), 'Windows 任务 XML：wscript 参数指向隐藏启动的 .vbs');
const vbs = sched.buildVbsScript(opts);
ok(vbs.indexOf('sh.Run(Chr(34) & "' + path.join(DIR, 'fupan-digest.cmd') + '" & Chr(34), 0, True)') >= 0, 'VBS：隐藏窗口（0）启动 .cmd 并等待');
ok(vbs.indexOf('WScript.Quit code') >= 0, 'VBS：把 .cmd 退出码原样返回给计划任务');
const spaced = sched.parseArgs(['--at', '21:00', '--data-dir', path.join(DIR, 'a b', '.dsh-fupan')]);
const xmlSpaced = sched.buildTaskXml(spaced, new Date(2026, 11, 3, 10, 0, 0));
ok(xmlSpaced.indexOf(path.join(DIR, 'a b', '.dsh-fupan', 'fupan-digest.vbs')) > 0, '数据目录含空格时路径原样进 XML（引号包住 <Arguments>）');
const xmlAmp = sched.buildTaskXml(sched.parseArgs(['--at', '21:00', '--data-dir', path.join(DIR, 'a&b', '.dsh-fupan')]));
ok(xmlAmp.indexOf('a&amp;b') > 0 && xmlAmp.indexOf('a&b') < 0, 'XML 特殊字符被转义（& 不会写坏任务定义）');
const winCmd = sched.windowsCreateCommand(opts);
ok(winCmd.indexOf('/XML ') > 0 && winCmd.indexOf('"') < 0, '创建命令走 /XML 且不带引号（/SC DAILY 的默认设置就是病根；cmd 会剥坏引号路径）');
ok(winCmd.indexOf(path.basename(sched.windowsXmlPath())) > 0, '创建命令读的是临时目录里的同一份 XML');

const plist = sched.buildPlist(opts);
ok(/<key>Hour<\/key><integer>21<\/integer>/.test(plist) && plist.indexOf('com.fupan.digest') >= 0, 'macOS 生成物：launchd plist 定点 21 点');
ok(plist.indexOf('--catch-up-days') >= 0 && plist.indexOf(DIR) >= 0, 'launchd plist 带补发参数与数据目录');

const foreign = '0 3 * * * /usr/bin/backup.sh';
const cron1 = sched.buildCrontab(foreign, opts);
ok(/^0 21 \* \* \*/m.test(cron1) && cron1.indexOf(foreign) >= 0, 'Linux 生成物：新增自己的行且保留别人的 cron');
const cron2 = sched.buildCrontab(cron1, opts);
ok((cron2.match(/fupan-digest/g) || []).length === 1, '重复安装幂等：crontab 里只有一条 fupan-digest');
ok(cron2.split('\n').filter((l) => /\d+ 21 \* \* \*/.test(l)).length === 1, '重复安装不会出现两条 21:00 任务');

/* ---- 四、云端同步：push 被非快进拒绝要 pull --rebase 再推（v0.17） ---- */
const setup = require('../tools/setup-cloud-digest.js');
ok(typeof setup.push === 'function' && typeof setup.isNonFastForward === 'function', 'setup-cloud-digest 导出 push / isNonFastForward 供测试');
ok(setup.isNonFastForward('! [rejected] main -> main (non-fast-forward)'), '识别 non-fast-forward 拒绝');
ok(setup.isNonFastForward('error: failed to push some refs to https://github.com/x/y.git'), '识别 failed to push some refs');
ok(!setup.isNonFastForward('fatal: Authentication failed for https://github.com/x/y.git'), '鉴权失败不误判成非快进');

function sh(cwd, args) {
  const r = require('child_process').spawnSync('git', ['-C', cwd].concat(args), { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('git ' + args.join(' ') + ' 失败: ' + (r.stderr || r.stdout));
  return r;
}
const gitTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-push-'));
const bare = path.join(gitTmp, 'remote.git');
sh(gitTmp, ['init', '-q', '--bare', bare]);
const repoA = path.join(gitTmp, 'a');
sh(gitTmp, ['clone', '-q', bare, repoA]);
sh(repoA, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'A 的提交']);
sh(repoA, ['push', '-q', bare, 'HEAD:main']);
const repoB = path.join(gitTmp, 'b');
sh(gitTmp, ['clone', '-q', bare, repoB]);
sh(repoB, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'B 本地提交']);
/* A 再推一次 → 远端领先 B，B 的 push 必然被非快进拒绝 */
sh(repoA, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'A 的第二个提交']);
sh(repoA, ['push', '-q', bare, 'HEAD:main']);
const diverged = setup.push(repoB, 'dummy-token', 'owner/repo', { url: bare });
ok(diverged.ok, '分叉时 push 自动 pull --rebase 后重推成功');
const log = sh(bare, ['log', '--format=%s', 'main']).stdout;
ok(log.indexOf('B 本地提交') >= 0 && log.indexOf('A 的第二个提交') >= 0, 'rebase 后两边提交都在远端（没有覆盖对方）');

console.log('SEAM J: ' + pass + ' PASS');
