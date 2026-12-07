'use strict';
/* 21:00 每日对账入口（v0.19 阶段 3）：对 D-1 判定，按策略最多发一条飞书。
 *
 * 默认 dry-run：只写 coverage-last.json（doctor 读）与打印消息，不发飞书、不写 marker。
 * 加 --send 才真发；发出成功才写 coverage-pushed/<date>.json（重跑不重发）。
 * 云端 Actions 不跑本工具（没有 sessions 目录）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { shanghaiShift } = require('../server/dates.js');
const { reportDay } = require('../server/coverage.js');
const { decideCoverage } = require('../server/notify-policy.js');
const { sendMarkdown, loadEnvFile } = require('../server/feishu.js');
const pendingSvc = require('../server/pending.js');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function writeAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

function parseArgs(argv) {
  const a = { dataDir: null, sessionsDir: null, date: null, now: null, days: 14, send: false, dryRun: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--data-dir') a.dataDir = argv[++i];
    else if (t === '--sessions-dir') a.sessionsDir = argv[++i];
    else if (t === '--date') a.date = argv[++i];
    else if (t === '--now') a.now = argv[++i];
    else if (t === '--days') a.days = Number(argv[++i]);
    else if (t === '--send') a.send = true;
    else if (t === '--dry-run') a.dryRun = true;
    else if (t === '--json') a.json = true;
    else { console.error('未知参数: ' + t); process.exit(2); }
  }
  a.dryRun = !a.send || a.dryRun;
  return a;
}

/* 返回结构化结果；不 process.exit，便于测试。send 可注入（测试用假发送器）。 */
async function runCoverage(opts) {
  const o = opts || {};
  const now = o.now || new Date().toISOString();
  const date = o.date || shanghaiShift(-1);
  const dryRun = o.dryRun !== false;
  const dataDir = o.dataDir || (process.env.FUPAN_DATA_DIR || path.join(os.homedir(), '.dsh-fupan'));
  if (!DATE_RE.test(String(date))) return { ok: false, error: 'date 须为 YYYY-MM-DD: ' + date };

  const res = pendingSvc.listPending({ dataDir: dataDir, sessionsDir: o.sessionsDir, days: o.days || 14, now: now });
  const reports = require('../server/storage.js').open(dataDir).query({ limit: 1000000 }).reports;
  const reportCount = reports.filter(function (r) { return reportDay(r) === date; }).length;
  const marker = path.join(dataDir, 'coverage-pushed', date + '.json');
  const alreadyPushed = fs.existsSync(marker);
  const decision = decideCoverage({ targetDay: date, pending: res.pending, reportCount: reportCount, alreadyPushed: alreadyPushed });

  const out = {
    ok: true, date: date, dryRun: dryRun, reportCount: reportCount,
    warning: res.warning || '', counts: res.counts, decision: { send: decision.send, reason: decision.reason, count: decision.items.length, text: decision.text },
    sent: false, markerWritten: false
  };
  if (decision.send && !dryRun) {
    loadEnvFile(path.join(dataDir, 'feishu.env'));
    const cfg = {
      webhook: process.env.FUPAN_WEBHOOK_URL || process.env.FEISHU_WEBHOOK_URL,
      secret: process.env.FUPAN_FEISHU_SECRET || process.env.FEISHU_SECRET,
      appId: process.env.FEISHU_APP_ID,
      appSecret: process.env.FEISHU_APP_SECRET,
      chatId: process.env.FUPAN_FEISHU_CHAT_ID || process.env.FEISHU_CHAT_ID,
      title: '复盘对账 · ' + date,
      text: decision.text
    };
    const send = o.send || sendMarkdown;
    let sent;
    try { sent = await send(cfg); }
    catch (e) { sent = { ok: false, error: e && e.message ? e.message : String(e) }; }
    out.send = { ok: !!sent.ok, channel: sent.channel || '', error: sent.error || '' };
    if (!sent.ok) { out.ok = false; out.error = '发送失败：' + (sent.error || 'unknown'); }
    else {
      out.sent = true;
      writeAtomic(marker, { date: date, at: new Date().toISOString(), channel: sent.channel || '', count: decision.items.length, sessions: decision.items.map(function (p) { return p.session; }) });
      out.markerWritten = true;
    }
  }

  /* 状态文件每次都写（dry-run 也写）：doctor 靠它显示 pending，而不是重扫会话。 */
  const state = {
    generatedAt: Date.now(), date: date, counts: res.counts,
    warning: res.warning || '', pending: res.pending, decision: out.decision, sent: out.sent, dryRun: dryRun
  };
  writeAtomic(path.join(dataDir, 'coverage-last.json'), state);
  return out;
}

function human(out) {
  if (!out.ok) return '对账失败：' + out.error;
  if (!out.decision.send) return '对账 ' + out.date + '：候选 ' + out.counts.pending + ' · 不发（' + out.decision.reason + '）';
  if (out.dryRun) return '对账 ' + out.date + '：候选 ' + out.counts.pending + ' · dry-run（未发送）\n' + out.decision.text;
  return '对账 ' + out.date + '：候选 ' + out.counts.pending + ' · 已发送（' + out.counts.pending + ' 条候选）';
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const out = await runCoverage(args);
  if (args.json) console.log(JSON.stringify(out, null, 2));
  else console.log(human(out));
  process.exitCode = out.ok ? 0 : 1;
}

if (require.main === module) main().catch(function (e) { console.error('对账失败: ' + (e && e.message ? e.message : e)); process.exitCode = 1; });
module.exports = { runCoverage, parseArgs, human };
