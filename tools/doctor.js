'use strict';
/* doctor：一条命令回答「这套东西在这台机器上还活着吗」（v0.14）。
 *
 * 为什么需要它：插件的失败模式几乎都是「静默」的——凭据过期、云端没配、同步挂了、
 * 记录还是旧契约、锁文件残留。以前只能靠读五个地方的文件才拼出结论。
 *
 * 用法：
 *   node tools/doctor.js                 # 体检（退出码 1 = 有硬问题）
 *   node tools/doctor.js --json          # 机器可读
 *   node tools/doctor.js --data-dir DIR  # 指定数据目录
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const { VERSION, SCHEMA } = require(path.join(ROOT, 'server', 'version.js'));
const { open } = require(path.join(ROOT, 'server', 'storage.js'));
const { RULES_VERSION } = require(path.join(ROOT, 'server', 'rules.js'));

function parseArgs(argv) {
  const out = { dataDir: process.env.FUPAN_DATA_DIR || path.join(os.homedir(), '.dsh-fupan'), json: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json') out.json = true;
    else if (argv[i] === '--data-dir') out.dataDir = argv[++i];
  }
  return out;
}

function readEnvFile(file) {
  const out = {};
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=(.*)$/.exec(line);
      if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
    }
  } catch { /* 没这个文件 */ }
  return out;
}

function doctor(opts) {
  const store = open(opts.dataDir);
  const checks = [];
  const add = (level, id, detail) => checks.push({ level, id, detail });

  /* 1. 运行时 */
  const major = Number(process.versions.node.split('.')[0]);
  add(major >= 18 ? 'ok' : 'fail', 'runtime.node', 'node ' + process.version + (major >= 18 ? '' : '：需要 >= 18（用了 fetch / AbortSignal.timeout）'));
  add('ok', 'runtime.platform', process.platform + ' / ' + process.arch);
  /* zstd 会话扫描能力：Node ≥22.15 内置 zlib.zstd*；更老的 Node 需要 PATH 上的 zstd CLI，
     否则兜底扫描只能对 zstd 会话报 decode-fail —— 这是能力缺失，不该静默。 */
  let zstdOk = false;
  try { zstdOk = typeof require('zlib').zstdCompressSync === 'function'; } catch {}
  if (zstdOk) {
    add('ok', 'runtime.zstd', '内置 zstd 解码可用（node ' + process.version + '）');
  } else {
    let cli = false;
    try { const v = require('child_process').spawnSync('zstd', ['--version'], { timeout: 10000 }); cli = v.status === 0; } catch {}
    add(cli ? 'ok' : 'warn', 'runtime.zstd', cli
      ? '通过 zstd CLI 解码会话'
      : 'zstd 会话扫描不可用：node ' + process.version + ' < 22.15 且 PATH 无 zstd CLI（兜底扫描会标 decode-fail）');
  }
  add('ok', 'runtime.version', '插件 ' + VERSION + '，数据契约 ' + SCHEMA);

  /* 2. 数据目录与内容 */
  if (!fs.existsSync(opts.dataDir)) {
    add('fail', 'data.dir', '数据目录不存在：' + opts.dataDir + '（第一次保存后才会创建）');
    return finish(checks);
  }
  add('ok', 'data.dir', opts.dataDir);
  let res;
  try { res = store.query({ limit: 1000000 }); }
  catch (e) { add('fail', 'data.query', '查询失败：' + (e && e.message)); return finish(checks); }
  const reports = res.reports || [];
  const days = new Set(reports.map((r) => r.date));
  add(reports.length ? 'ok' : 'warn', 'data.reports', reports.length + ' 份交付 / ' + days.size + ' 天');
  add(res.skipped ? 'fail' : 'ok', 'data.corrupt', res.skipped ? res.skipped + ' 份读不出来（文件损坏，已跳过）：' + (res.corruptFiles || []).slice(0, 3).join('、') : '没有损坏文件');

  /* 3. 契约：缺字段是「旧记录」，不是坏数据，但要说出来 */
  const noQuality = reports.filter((r) => !r.quality || typeof r.quality.score !== 'number').length;
  /* 分数存在但口径是旧规则算的（quality.rules 缺失或代数落后）：v0.14 实测 137 份
     全部停在 v0.11 的旧维度名上，doctor 却报「全部记录带质量分」——旧分数和新分数
     根本不可比，面板按它排序就是在排噪声。 */
  const staleRules = reports.filter((r) => r.quality && typeof r.quality.score === 'number' && r.quality.rules !== RULES_VERSION).length;
  const noSummary = reports.filter((r) => !String(r.summary || '').trim()).length;
  const noCore = reports.filter((r) => r.source !== 'backfill' && !(String(r.pivot || '').trim() && String(r.insight || '').trim())).length;
  add(noQuality || staleRules ? 'warn' : 'ok', 'data.contract', noQuality
    ? noQuality + ' 份没有质量分：读取只升级 schema，不会自动重算；跑 node tools/score-reports.js 补算'
    : staleRules
      ? staleRules + ' 份分数是旧规则算的（quality.rules ≠ ' + RULES_VERSION + '）：跑 node tools/score-reports.js 重算，旧分数与新分数不可比'
      : '全部记录带质量分（规则代数 ' + RULES_VERSION + '）');
  add(noSummary ? 'warn' : 'ok', 'data.summary', noSummary ? noSummary + ' 份没有一句话结论（日报里只剩标题）' : '全部带一句话结论');
  add('info', 'data.core', noCore ? noCore + ' 份缺 pivot/insight（存量不补：宁缺勿造）' : '全部有核心');

  /* 4. 卫生：锁与临时文件 */
  const reportsDir = store.reportsDir;
  let junk = [];
  try {
    junk = fs.readdirSync(reportsDir).filter((f) => f.endsWith('.lock') || f.indexOf('.tmp-') >= 0);
    const legacy = path.join(reportsDir, '_legacy');
    junk = junk.concat(fs.existsSync(legacy) ? fs.readdirSync(legacy).filter((f) => f.indexOf('.tmp-') >= 0) : []);
  } catch { /* 目录读不了已在上层报 */ }
  add(junk.length ? 'warn' : 'ok', 'data.junk', junk.length ? '残留锁/临时文件 ' + junk.length + ' 个：' + junk.slice(0, 3).join('、') : '没有残留锁/临时文件');

  /* 4b. 交付对账状态：doctor 不重扫 183 场会话（太慢），只读每日对账写下的状态文件。
     没有状态文件说明还没跑过，不误报 pending。 */
  let coverageState = null;
  try { coverageState = JSON.parse(fs.readFileSync(path.join(opts.dataDir, 'coverage-last.json'), 'utf8')); } catch { /* 没跑过 */ }
  if (!coverageState || !coverageState.counts) {
    add('info', 'capture.pending', '还没跑过交付对账（node tools/reconcile-coverage.js --dry-run）');
    add('info', 'capture.undecodable', '还没有对账状态');
  } else if (coverageState.warning) {
    add('warn', 'capture.pending', '对账读不到会话目录，pending=0 不可信：' + String(coverageState.warning).slice(0, 120));
  } else {
    const cp = coverageState.counts.pending || 0;
    const oldest = (coverageState.pending || []).map((p) => p.day).sort()[0] || '';
    add(cp > 0 ? 'warn' : 'ok', 'capture.pending', cp > 0
      ? cp + ' 处交付迹象未归档' + (oldest ? '（最早 ' + oldest + '）' : '') + '；回复「补录 <日期>」或忽略（14 天过期）'
      : '没有未归档的交付迹象');
    const cu = coverageState.counts.undecodable || 0;
    add(cu > 0 ? 'warn' : 'ok', 'capture.undecodable', cu > 0
      ? cu + ' 场会话/决策读不出来，对账时已跳过（不会误判为漏归档）'
      : '会话与决策文件都能读');
  }

  /* 5. 错误日志 */
  const errLog = path.join(opts.dataDir, 'errors.log');
  if (fs.existsSync(errLog)) {
    const lines = fs.readFileSync(errLog, 'utf8').trim().split('\n').filter(Boolean);
    const last = lines[lines.length - 1] || '';
    add('warn', 'runtime.errors-log', 'errors.log 有 ' + lines.length + ' 条，最后一条：' + last.slice(0, 160));
  } else {
    add('ok', 'runtime.errors-log', '没有未捕获异常记录');
  }

  /* 6. 凭据：环境变量与 feishu.env 等价（digest 的 loadEnvFile 就是 env 优先），
     webhook 是独立的可用通道；CHAT_ID 可选（缺了按群名「复盘」自动找）——
     以前只读 feishu.env 并把 CHAT_ID 当必填，正常配置会被判成「日报发不出去」。 */
  const feishu = readEnvFile(path.join(opts.dataDir, 'feishu.env'));
  const pick = (k) => String(process.env[k] || feishu[k] || '').trim();
  const webhook = pick('FUPAN_WEBHOOK_URL') || pick('FEISHU_WEBHOOK_URL');
  const appId = pick('FEISHU_APP_ID');
  const appSecret = pick('FEISHU_APP_SECRET');
  const chatId = pick('FUPAN_FEISHU_CHAT_ID');
  const maskId = (s) => s.length <= 6 ? '***' : s.slice(0, 3) + '***' + s.slice(-4);
  if (webhook) {
    // 只露域名：webhook 的路径就是凭据，doctor 输出会被贴进 issue/聊天
    const host = webhook.replace(/^https?:\/\//, '').split('/')[0];
    add('ok', 'creds.feishu', 'webhook 通道已配置（' + host + '/***）');
  } else if (appId && appSecret) {
    add('ok', 'creds.feishu', 'app 通道已配置（APP_ID ' + appId.length + ' 字符，APP_SECRET ' + appSecret.length + ' 字符'
      + (chatId ? '，指定群 ' + maskId(chatId) : '，未指定群：按群名「复盘」自动找') + '）');
  } else {
    add('fail', 'creds.feishu', '没有 webhook，也没有 FEISHU_APP_ID + FEISHU_APP_SECRET：日报发不出去（环境变量或 feishu.env 二选一）');
  }
  const gh = readEnvFile(path.join(opts.dataDir, 'github.env'));
  const ghToken = String(process.env.GH_TOKEN || process.env.FUPAN_GH_TOKEN || gh.GH_TOKEN || '').trim();
  add(ghToken ? 'ok' : 'warn', 'creds.github', ghToken ? '有 GH_TOKEN（' + ghToken.length + ' 字符）' : '缺 GH_TOKEN：本机自动推送会失败（不影响保存；数据仍在本地，可手工推送）');

  /* 7. 同步与云端 */
  let status = null;
  try { status = JSON.parse(fs.readFileSync(path.join(opts.dataDir, '.sync-status.json'), 'utf8')); } catch { status = null; }
  if (!status) add('warn', 'sync.status', '还没有同步记录（没配远端仓库时正常）');
  else {
    /* 失败但排着自动重试（v0.16）＝ 正在自愈，降为 warn；彻底失败才是 fail */
    const retrying = status.retry && status.retry.nextAt;
    const level = status.ok ? 'ok' : (retrying ? 'warn' : 'fail');
    const base = status.ok ? '上次同步成功' : '上次同步失败：' + String(status.error || '').slice(0, 120);
    const tail = retrying ? '；自动重试第 ' + status.retry.attempt + ' 次排在 ' + status.retry.nextAt : '';
    add(level, 'sync.status', base + '（' + status.at + '）' + tail);
  }
  const cloud = fs.existsSync(path.join(opts.dataDir, '.github', 'workflows', 'digest.yml'));
  add(cloud ? 'ok' : 'warn', 'sync.cloud', cloud ? '云端 workflow 已就位（Actions 兜底可用）' : '没有云端 workflow：关机就发不出日报（跑 node tools/setup-cloud-digest.js）');
  const workflow = fs.existsSync(path.join(opts.dataDir, '.github', 'workflows', 'digest.yml'))
    ? fs.readFileSync(path.join(opts.dataDir, '.github', 'workflows', 'digest.yml'), 'utf8') : '';
  const slots = (workflow.match(/cron:/g) || []).length;
  add(cloud ? 'info' : 'ok', 'sync.schedule', cloud ? '云端 schedule 槽位 ' + slots + ' 个' : '未配置');
  /* 云端 vendored 代码与本地一致性（v0.16）：workflow 存在 ≠ 云端代码是新的——
     v0.15.0 实际发生过改了 collectDay 忘了 re-vendor，云端在跑旧逻辑，review 才抓到。
     清单从 setup-cloud-digest.js 导入，单一来源。 */
  const { VENDOR, normalizeEol } = require('./setup-cloud-digest.js');
  const vendorMissing = [];
  const vendorDrifted = [];
  for (const pair of VENDOR) {
    const dst = path.join(opts.dataDir, pair[1]);
    if (!fs.existsSync(dst)) { vendorMissing.push(pair[1]); continue; }
    // 行尾归一化后再比：云端在 Windows checkout 会是 CRLF，本地 LF，
    // 按原始字节比会误报"落后本地"（该假阳性曾让 sync.vendor 长期不可信）。
    if (normalizeEol(fs.readFileSync(dst, 'utf8')) !== normalizeEol(fs.readFileSync(path.join(__dirname, '..', pair[0]), 'utf8'))) {
      vendorDrifted.push(pair[1]);
    }
  }
  add(vendorMissing.length || vendorDrifted.length ? 'warn' : 'ok', 'sync.vendor',
    vendorMissing.length ? ('云端缺 ' + vendorMissing.length + ' 个 vendored 文件（' + vendorMissing.join('、') + '）：跑 node tools/setup-cloud-digest.js 重拷')
    : vendorDrifted.length ? (vendorDrifted.length + ' 个 vendored 文件落后本地（' + vendorDrifted.join('、') + '）：云端在跑旧代码，跑 node tools/setup-cloud-digest.js 重拷并推送')
    : ('云端 vendored 代码与本地一致（' + VENDOR.length + ' 个文件）'));

  /* 8. 最近发送账本 */
  const pushedDir = path.join(opts.dataDir, 'pushed');
  let ledgers = [];
  try { ledgers = fs.readdirSync(pushedDir).filter((f) => f.endsWith('.json')).sort(); } catch { /* 没发过 */ }
  add(ledgers.length ? 'ok' : 'warn', 'digest.ledger', ledgers.length ? '最近发送：' + ledgers.slice(-3).join('、') : '还没有发送账本（pushed/ 为空）');

  return finish(checks);
}

function finish(checks) {
  const hard = checks.filter((c) => c.level === 'fail').length;
  return { ok: hard === 0, hard, checks };
}

if (require.main === module) {
  const opts = parseArgs(process.argv.slice(2));
  const out = doctor(opts);
  if (opts.json) {
    console.log(JSON.stringify(Object.assign({ version: VERSION, schema: SCHEMA }, out), null, 2));
  } else {
    const mark = { ok: '✔', warn: '!', fail: '✖', info: '·' };
    for (const c of out.checks) console.log(mark[c.level] + ' ' + c.id.padEnd(18) + c.detail);
    console.log('');
    console.log(out.ok ? '体检通过：' + out.checks.length + ' 项，没有硬问题' : '体检有 ' + out.hard + ' 个硬问题（✖），其余是提示');
  }
  process.exitCode = out.ok ? 0 : 1;
}

module.exports = { doctor: doctor };
