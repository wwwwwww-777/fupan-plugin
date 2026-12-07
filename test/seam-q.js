'use strict';
/* 缝 Q：提醒策略 + 每日对账（v0.19 阶段 3）。
 * 空日 A+B 发、有复盘只发 A、已发不重发、dry-run 不写 marker、发送成功才写 marker。 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const assert = require('assert');
const { decideCoverage } = require('../server/notify-policy.js');
const { runCoverage } = require('../tools/daily-coverage.js');
const sched = require('../tools/install-schedule.js');
const { sendMarkdown } = require('../server/feishu.js');

let passed = 0;
const ok = (cond, label) => { assert.ok(cond, label); passed++; };

const A = { session: 's-a', day: '2026-12-06', tier: 'A', title: '主会话', userTurns: 19, gitCommits: 20, assistantTextChars: 23000 };
const B = { session: 's-b', day: '2026-12-06', tier: 'B', title: '软创项目', userTurns: 9, gitCommits: 0, assistantTextChars: 32000 };

const empty = decideCoverage({ targetDay: '2026-12-06', pending: [B, A], reportCount: 0 });
ok(empty.send === true && empty.items.length === 2, '空日 A+B 都提醒');
ok(empty.items[0].tier === 'A', 'A 排在前面');
ok(empty.text.includes('没有复盘') && empty.text.includes('回复「补录 2026-12-06」'), '空日文案含补录引导');
const coveredSoft = decideCoverage({ targetDay: '2026-12-06', pending: [B], reportCount: 1 });
ok(coveredSoft.send === false && coveredSoft.reason === 'only-soft-on-covered-day', '有复盘时 Tier B 不打扰');
const coveredHard = decideCoverage({ targetDay: '2026-12-06', pending: [A], reportCount: 1 });
ok(coveredHard.send === true && coveredHard.text.includes('有复盘'), '有复盘时 Tier A 仍提醒');
ok(decideCoverage({ targetDay: '2026-12-06', pending: [A], reportCount: 0, alreadyPushed: true }).send === false, 'marker 存在时不重发');
const many = [A, B, Object.assign({}, A, { session: 's-c' }), Object.assign({}, B, { session: 's-d' })];
ok(decideCoverage({ targetDay: '2026-12-06', pending: many, reportCount: 0 }).items.length === 3, '最多列 3 条');

/* 真实 fixture：一场 12-06 的 Tier A 会话 */
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-q-'));
const SESS = path.join(TMP, 'sessions', '--D-demo--', 'session-qqqq0001');
const DATA = path.join(TMP, 'data');
fs.mkdirSync(SESS, { recursive: true });
fs.mkdirSync(path.join(DATA, 'reports'), { recursive: true });
const t = (s) => Date.parse(s);
const line = (o) => JSON.stringify(o) + '\n';
const text = [
  line({ type: 'session', version: 4, id: 'session-qqqq0001', createdAt: t('2026-12-06T10:00:00+08:00'), cwd: 'D:\\dsh', delegationDepth: 0 }),
  line({ type: 'session/title', time: t('2026-12-06T10:00:01+08:00'), data: { title: '对账演示' } }),
  line({ type: 'user/message', time: t('2026-12-06T10:01:00+08:00'), data: { content: [{ type: 'text', text: '修好它' }], source: { kind: 'user' } } }),
  line({ type: 'tool/call', time: t('2026-12-06T10:02:00+08:00'), data: { name: 'ops_bash', arguments: '{"command":"git commit -m fix"}' } })
].join('');
fs.writeFileSync(path.join(SESS, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(text, 'utf8')));

(async () => {
  const base = { dataDir: DATA, sessionsDir: path.join(TMP, 'sessions'), date: '2026-12-06', now: '2026-12-07T12:00:00+08:00' };
  const dry = await runCoverage(Object.assign({}, base, { dryRun: true, send: async () => { throw new Error('dry-run 不应调用发送器'); } }));
  ok(dry.ok === true && dry.decision.send === true && dry.sent === false, 'dry-run 判定应发但不发');
  ok(!fs.existsSync(path.join(DATA, 'coverage-pushed', '2026-12-06.json')), 'dry-run 不写 marker');
  const state = JSON.parse(fs.readFileSync(path.join(DATA, 'coverage-last.json'), 'utf8'));
  ok(state.counts.pending === 1 && state.pending[0].day === '2026-12-06', 'dry-run 写 coverage-last.json 供 doctor 读');

  const failed = await runCoverage(Object.assign({}, base, { dryRun: false, send: async () => ({ ok: false, channel: 'fake', error: '网络断了' }) }));
  ok(failed.ok === false && !fs.existsSync(path.join(DATA, 'coverage-pushed', '2026-12-06.json')), '发送失败不写 marker');

  let sentCfg = null;
  const sent = await runCoverage(Object.assign({}, base, { dryRun: false, send: async (cfg) => { sentCfg = cfg; return { ok: true, channel: 'fake' }; } }));
  ok(sent.ok === true && sent.sent === true && sent.markerWritten === true, '发送成功后写 marker');
  ok(sentCfg && sentCfg.text.includes('对账演示') && sentCfg.text.includes('次提交'), '发送内容含标题与证据');
  ok(fs.existsSync(path.join(DATA, 'coverage-pushed', '2026-12-06.json')), 'marker 文件存在');

  const again = await runCoverage(Object.assign({}, base, { dryRun: false, send: async () => { throw new Error('已发过不应再发'); } }));
  ok(again.decision.send === false && again.decision.reason === 'already-pushed', '重跑读到 marker 不再发');

  const http = require('http');
  let got = '';
  const srv = http.createServer((req, res) => { req.on('data', (d) => { got += d; }); req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"code":0}'); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const webhook = await sendMarkdown({ webhook: 'http://127.0.0.1:' + port + '/hook', title: '对账测试', text: '正文' });
  srv.close();
  ok(webhook.ok === true && webhook.channel === 'webhook', 'webhook 通道发送成功');
  ok(got.includes('对账测试') && got.includes('正文'), 'webhook 请求体含标题与正文');

  const blind = await runCoverage({ dataDir: DATA, sessionsDir: path.join(TMP, 'no-such-sessions'), date: '2026-12-06', now: '2026-12-07T12:00:00+08:00', dryRun: true });
  ok(blind.warning && blind.counts.pending === 0, '会话目录不存在时 pending=0 带 warning');
  const blindState = JSON.parse(fs.readFileSync(path.join(DATA, 'coverage-last.json'), 'utf8'));
  ok(blindState.warning === blind.warning, 'warning 写进状态文件，doctor 不会误报全绿');

  const script = sched.buildCmdScript({ dataDir: DATA, days: 3, coverageSend: false });
  ok(script.includes('daily-coverage.js') && script.includes('--dry-run'), '计划任务默认安装 dry-run 对账');
  ok(sched.buildCmdScript({ dataDir: DATA, days: 3, coverageSend: true }).includes('--send'), '--coverage-send 才安装真发');
  const withSessions = sched.buildCmdScript({ dataDir: DATA, days: 3, coverageSend: false, sessionsDir: 'D:/sessions' });
  ok(withSessions.includes('--sessions-dir "D:/sessions"'), '对账行显式传 --sessions-dir（容器/自定义目录也能对上）');
  ok(withSessions.includes('chcp 65001'), '计划任务先切 UTF-8，中文路径不再被 GBK 读坏');
  ok(withSessions.includes('COVERAGE_EXIT') && withSessions.includes('"2"'), '对账退出码 2（有 pending）被单独识别，不误判为失败');

  console.log('SEAM Q: ' + passed + ' PASS');
})().catch((e) => { console.error('SEAM Q FAILED: ' + (e && e.stack || e)); process.exitCode = 1; });
