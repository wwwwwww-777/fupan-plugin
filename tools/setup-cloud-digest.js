#!/usr/bin/env node
/**
 * 一键把 fupan 日报接到云端（照 tech-intel-agent 的四层链路）。
 *
 * 它做四件事：
 *   1. 把 digest/ + server/{storage,view-model}.js 拷进数据目录的 .digest/（云端零依赖，不用再拉插件仓库）
 *   2. 写 .github/workflows/digest.yml（主发靠 cron-job.org 调 workflow_dispatch，schedule 只兜底）
 *   3. 数据目录 git 化（凭据/日志被 .gitignore 挡住），建立到私有仓库的 remote 并推第一版
 *   4. 打印剩下两步需要人做的事（Actions secrets、cron-job.org、本地兜底任务）
 *
 * 用法：
 *   node tools/setup-cloud-digest.js --dry-run                     # 只看会写什么
 *   node tools/setup-cloud-digest.js                               # 本地准备好（不推送）
 *   node tools/setup-cloud-digest.js --repo you/fupan-data --token ghp_xxx --create --push
 *   node tools/setup-cloud-digest.js --check                       # 体检：仓库/工作流/同步状态/本机任务
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const sync = require(path.join(ROOT, 'server', 'sync.js'));

const VENDOR = [
  ['digest/digest.js', '.digest/digest/digest.js'],
  ['server/storage.js', '.digest/server/storage.js'],
  ['server/view-model.js', '.digest/server/view-model.js'],
  /* v0.14：storage 依赖 version.js（契约版本），漏拷会让云端日报直接 require 失败 */
  ['server/version.js', '.digest/server/version.js'],
  /* v0.15.1：时区口径统一（storage/view-model/digest 都 require dates.js），漏拷云端直接挂 */
  ['server/dates.js', '.digest/server/dates.js'],
];

/* 只归一化行尾再比对：云端仓库若在 Windows 上 checkout，文件是 CRLF，本地是 LF，
   按原始字符串比会把"内容相同、行尾不同"误报成漂移（doctor sync.vendor 假阳性根因）。 */
function normalizeEol(text) {
  return String(text).replace(/\r\n?/g, '\n');
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data-dir') { out.dataDir = argv[++i]; }
    else if (a === '--repo') { out.repo = argv[++i]; }
    else if (a === '--token') { out.token = argv[++i]; }
    else if (a === '--create') out.create = true;
    else if (a === '--push') out.push = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--check') out.check = true;
    else if (a === '--set-vars') out.setVars = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else { console.error('未知参数：' + a); process.exit(2); }
  }
  out.dataDir = out.dataDir || process.env.FUPAN_DATA_DIR || path.join(os.homedir(), '.dsh-fupan');
  out.token = out.token || process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  return out;
}

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd].concat(args), { encoding: 'utf8', env: Object.assign({}, process.env, { GIT_TERMINAL_PROMPT: '0' }) });
  return { code: r.status, out: String(r.stdout || '').trim(), err: String(r.stderr || '').trim() };
}

function api(method, pathname, token, body) {
  return new Promise((resolve) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = https.request({
      hostname: 'api.github.com', path: pathname, method: method,
      headers: Object.assign({
        'user-agent': 'fupan-setup', accept: 'application/vnd.github+json',
        authorization: 'Bearer ' + token,
      }, payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
      timeout: 20000,
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch { /* 空体/非 JSON 不致命 */ }
        resolve({ status: res.statusCode, json: json });
      });
    });
    req.on('error', (e) => resolve({ status: 0, error: e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, error: 'timeout' }); });
    if (payload) req.write(payload);
    req.end();
  });
}

function vendor(dataDir, dryRun) {
  const written = [];
  for (const pair of VENDOR) {
    const src = path.join(ROOT, pair[0]);
    const dst = path.join(dataDir, pair[1]);
    const body = fs.readFileSync(src, 'utf8');
    const same = fs.existsSync(dst) && normalizeEol(fs.readFileSync(dst, 'utf8')) === normalizeEol(body);
    if (!same && !dryRun) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, body, 'utf8');
    }
    written.push({ file: pair[1], changed: !same });
  }
  const wfSrc = path.join(ROOT, 'deploy', 'digest-workflow.yml');
  const wfDst = path.join(dataDir, '.github', 'workflows', 'digest.yml');
  const wfBody = fs.readFileSync(wfSrc, 'utf8');
  const wfSame = fs.existsSync(wfDst) && normalizeEol(fs.readFileSync(wfDst, 'utf8')) === normalizeEol(wfBody);
  if (!wfSame && !dryRun) {
    fs.mkdirSync(path.dirname(wfDst), { recursive: true });
    fs.writeFileSync(wfDst, wfBody, 'utf8');
  }
  written.push({ file: '.github/workflows/digest.yml', changed: !wfSame });

  const giPath = path.join(dataDir, '.gitignore');
  const giSame = fs.existsSync(giPath) && normalizeEol(fs.readFileSync(giPath, 'utf8')) === normalizeEol(sync.GITIGNORE);
  if (!giSame && !dryRun) fs.writeFileSync(giPath, sync.GITIGNORE, 'utf8');
  written.push({ file: '.gitignore', changed: !giSame });
  return written;
}

function initRepo(dataDir, repo, dryRun) {
  const isRepo = sync.isRepo(dataDir);
  if (!isRepo) {
    if (dryRun) return { isRepo: false, wouldInit: true };
    fs.mkdirSync(dataDir, { recursive: true });
    git(dataDir, ['init', '-q', '-b', 'main']);
  }
  const remotes = git(dataDir, ['remote']).out.split(/\r?\n/).filter(Boolean);
  if (repo && !remotes.includes('origin') && !dryRun) git(dataDir, ['remote', 'add', 'origin', 'https://github.com/' + repo + '.git']);
  if (repo && remotes.includes('origin')) {
    const cur = git(dataDir, ['remote', 'get-url', 'origin']).out;
    if (cur.indexOf(repo) < 0 && !dryRun) git(dataDir, ['remote', 'set-url', 'origin', 'https://github.com/' + repo + '.git']);
  }
  return { isRepo: true, remote: git(dataDir, ['remote', 'get-url', 'origin']).out || null };
}

function commitAll(dataDir, message) {
  const st = git(dataDir, ['status', '--porcelain']);
  if (!st.out) return { committed: false };
  git(dataDir, ['add', '-A']);
  const c = git(dataDir, ['-c', 'user.name=fupan', '-c', 'user.email=fupan@localhost', 'commit', '-q', '-m', message]);
  return { committed: c.code === 0, error: c.code === 0 ? undefined : c.err };
}

/* push 被非快进拒绝的识别：云端 workflow 每天也往同一分支回写 pushed 账本，
 * 本地晚于它就必然分叉。server/sync.js 早已有 pull --rebase 重推；这个安装脚本
 * 以前是裸 push，2026-12 实测就因此把数据仓推成分叉的两个 HEAD。 */
function isNonFastForward(error) {
  return /non-fast-forward|\[rejected\]|fetch first|failed to push some refs/i.test(String(error || ''));
}

function push(dataDir, token, repo, opts) {
  opts = opts || {};
  const basic = Buffer.from('x-access-token:' + token).toString('base64');
  const url = opts.url || ('https://github.com/' + repo + '.git');
  const run = (args) => spawnSync('git', [
    '-C', dataDir, '-c', 'http.extraheader=Authorization: Basic ' + basic,
  ].concat(args), { encoding: 'utf8', timeout: 60000, env: Object.assign({}, process.env, { GIT_TERMINAL_PROMPT: '0' }) });
  let r = run(['push', '-q', url, 'HEAD:main']);
  let error = r.status === 0 ? undefined : String(r.stderr || r.stdout || '').trim().slice(0, 400);
  if (error !== undefined && isNonFastForward(error)) {
    const pull = run([
      '-c', 'user.name=fupan', '-c', 'user.email=fupan@localhost',
      'pull', '--rebase', '-q', url, 'main',
    ]);
    if (pull.status === 0) {
      r = run(['push', '-q', url, 'HEAD:main']);
      error = r.status === 0 ? undefined : String(r.stderr || r.stdout || '').trim().slice(0, 400);
    } else {
      error = 'push 被拒后 pull --rebase 失败：' + String(pull.stderr || pull.stdout || '').trim().slice(0, 300);
    }
  }
  return { ok: r.status === 0, error: error };
}

/* 写 Actions 变量（不是 secrets）：secrets 需要 libsodium 密封盒加密，变量不需要，
 * 私有仓库里够用，且 workflow 里 ${{ vars.X || secrets.X }} 两种都认。
 * 为什么脚本代写：让用户少点三遍网页表单，也少一次把凭据复制进剪贴板的机会。 */
async function setVars(dataDir, token, repo) {
  const creds = readCreds(dataDir);
  const out = { written: [], missing: [], failed: [] };
  for (const k of ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FUPAN_FEISHU_CHAT_ID']) {
    const v = creds[k];
    if (!v) { out.missing.push(k); continue; }
    const body = { name: k, value: v };
    let r = await api('POST', '/repos/' + repo + '/actions/variables', token, body);
    if (r.status !== 201) r = await api('PATCH', '/repos/' + repo + '/actions/variables/' + k, token, body);
    if (r.status === 201 || r.status === 204) out.written.push(k);
    else out.failed.push(k + '(' + r.status + ')');
  }
  return out;
}

function writeGithubEnv(dataDir, token) {
  try {
    const file = path.join(dataDir, 'github.env');
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { /* 新建 */ }
    const line = 'GH_TOKEN=' + token;
    const has = /^\s*GH_TOKEN\s*=/m.test(text);
    const next = has ? text.replace(/^\s*GH_TOKEN\s*=.*$/m, line) : (text ? text.replace(/\n?$/, '\n') + line + '\n' : line + '\n');
    fs.writeFileSync(file, next, 'utf8');
    return true;
  } catch { return false; }
}

function readCreds(dataDir) {
  const out = {};
  const file = path.join(dataDir, 'feishu.env');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

function printChecklist(dataDir, repo, varsDone) {
  const creds = readCreds(dataDir);
  const repoArgs = repo ? ' -R ' + repo : '';
  const lines = [
    '',
    varsDone ? '==== 还差两步（都需要你本人操作，脚本不代劳）====' : '==== 还差三步（都需要你本人操作，脚本不代劳）====',
    '',
    varsDone
      ? '1) Actions 变量 ✅ 已由 --set-vars 写入 ' + varsDone + ' 项，这项跳过'
      : '1) 仓库 Actions 变量（或 secrets）：' + (repo || '<owner>/<repo>') + ' → Settings → Secrets and variables → Actions',
    '   要加的三个（值在 ' + path.join(dataDir, 'feishu.env') + ' 里，不要贴到聊天里）：',
    '     FEISHU_APP_ID            ' + (creds.FEISHU_APP_ID ? '（已在本机 feishu.env，直接复制）' : '（缺：feishu.env 里没有）'),
    '     FEISHU_APP_SECRET        ' + (creds.FEISHU_APP_SECRET ? '（已在本机 feishu.env）' : '（缺：feishu.env 里没有）'),
    '     FUPAN_FEISHU_CHAT_ID     ' + (creds.FUPAN_FEISHU_CHAT_ID ? '（已在本机 feishu.env）' : '（可选；不填就按群名「复盘」自动找）'),
    '     （注意：APP_SECRET 若用变量写入，日志不脱敏；多人仓库请改用 secret）',
    '   装了 gh CLI 的话可以一条条来（不打印明文）：',
    '     gh secret set FEISHU_APP_ID' + repoArgs + ' < <(grep -E "^FEISHU_APP_ID=" ' + '$HOME/.dsh-fupan/feishu.env' + ' | cut -d= -f2-)',
    '',
    '2) 外部精确触发器（主发，唯一的准点来源）：cron-job.org 免费账号',
    '   URL     https://api.github.com/repos/' + (repo || '<owner>/<repo>') + '/actions/workflows/digest.yml/dispatches',
    '   Method  POST',
    '   Headers Authorization: Bearer <只授本仓库 Actions 写权限的 fine-grained PAT>',
    '           Accept: application/vnd.github+json',
    '           Content-Type: application/json',
    '   Body    {"ref":"main"}',
    '   计划    每天 21:00（时区 Asia/Shanghai）',
    '',
    '3) 本地兜底任务（关机/离线时由它补）：',
    '   node tools/install-schedule.js --at 21:00   # 装完用 --check 看状态',
    '',
    '配完自检：node tools/setup-cloud-digest.js --check',
    '',
  ];
  console.log(lines.join('\n'));
}

async function check(dataDir, repo, token) {
  const rows = [];
  const push2 = (k, v) => rows.push([k, v]);
  push2('数据目录', dataDir);
  push2('git 仓库', sync.isRepo(dataDir) ? '已初始化' : '未初始化（跑一次不带 --dry-run 即可）');
  const remote = sync.isRepo(dataDir) ? git(dataDir, ['remote', 'get-url', 'origin']).out : '';
  push2('远端', remote || '未配置');
  push2('云端工作流', fs.existsSync(path.join(dataDir, '.github', 'workflows', 'digest.yml')) ? '已写入' : '缺失');
  const stale = VENDOR.filter((p) => {
    const dst = path.join(dataDir, p[1]);
    return !fs.existsSync(dst) || fs.readFileSync(dst, 'utf8') !== fs.readFileSync(path.join(ROOT, p[0]), 'utf8');
  });
  push2('云端代码', stale.length ? ('有 ' + stale.length + ' 个文件过期：重跑 setup 更新') : '与插件一致');
  const st = sync.readStatus(dataDir);
  push2('最近同步', st ? ((st.ok ? (st.pushed ? '已推送' : '未推送（' + (st.skipped || 'no-remote') + '）') : '失败：' + st.error) + ' @ ' + st.at) : '还没同步过');
  if (process.platform === 'win32') {
    const t = spawnSync('schtasks', ['/query', '/tn', 'FupanDigest', '/v', '/fo', 'LIST'], { encoding: 'utf8' });
    const out = String(t.stdout || '');
    /* schtasks 输出跟随系统语言：中文 Windows 是「下次运行时间:」，英文是 Next Run Time */
    const pick = (labels) => { for (const re of labels) { const m = out.match(re); if (m) return String(m[1]).trim(); } return ''; };
    const next = pick([/Next Run Time:\s*(.+)/, /下次运行时间[:：]\s*(.+)/]);
    const last = pick([/Last Run Time:\s*(.+)/, /上次运行时间[:：]\s*(.+)/]);
    const res = pick([/Last Result:\s*(.+)/, /上次结果[:：]\s*(.+)/]);
    push2('本机任务', t.status === 0 ? ('已注册；下次 ' + next.trim() + '；上次 ' + last.trim() + '（结果 ' + res.trim() + '）') : '未注册');
  }
  if (repo && token) {
    const r = await api('GET', '/repos/' + repo, token);
    push2('仓库可达', r.status === 200 ? '是' : ('否（HTTP ' + r.status + (r.error ? ' ' + r.error : '') + '）'));
  }
  const width = Math.max.apply(null, rows.map((r) => r[0].length));
  for (const row of rows) console.log(row[0].padEnd(width + 2) + row[1]);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log('用法见文件头注释'); return; }
  if (args.check) return check(args.dataDir, args.repo, args.token);

  const dataDir = args.dataDir;
  console.log((args.dryRun ? '[dry-run] ' : '') + '数据目录：' + dataDir);
  if (!args.dryRun) fs.mkdirSync(dataDir, { recursive: true });

  const written = vendor(dataDir, args.dryRun);
  for (const w of written) console.log('  ' + (w.changed ? '写入 ' : '已最新') + ' ' + w.file);

  const repo = args.repo || null;
  const init = initRepo(dataDir, repo, args.dryRun);
  console.log('  仓库 ' + (init.isRepo ? '已就绪' : '将初始化') + (init.remote ? '（origin ' + init.remote + '）' : ''));

  if (!args.dryRun) {
    const c = commitAll(dataDir, 'setup: 云端日报（vendored digest + workflow）');
    console.log('  提交 ' + (c.committed ? '完成' : '无改动'));
  }

  let created = null;
  if (repo && args.token && args.create) {
    const parts = String(repo).split('/');
    const owner = parts.length === 2 ? parts[0] : '';
    const name = parts.length === 2 ? parts[1] : parts[0];
    const exists = await api('GET', '/repos/' + repo, args.token);
    if (exists.status === 200) created = '已存在';
    else {
      /* owner/name 要走组织接口：否则 --repo org/name 会把仓库建到 token 主人名下，
         随后 push 到 org/name 直接 404（v0.14 实测发现）。 */
      const r = owner
        ? await api('POST', '/orgs/' + owner + '/repos', args.token, { name: name, private: true, description: 'fupan 复盘数据（云端日报用）' })
        : await api('POST', '/user/repos', args.token, { name: name, private: true, description: 'fupan 复盘数据（云端日报用）' });
      created = r.status === 201 ? '已创建私有仓库' : ('创建失败 HTTP ' + r.status + ' ' + JSON.stringify((r.json && r.json.message) || ''));
    }
    console.log('  仓库 ' + created + (owner ? '' : ''));
  }

  if (args.setVars) {
    if (!repo || !args.token) { console.error('--set-vars 需要 --repo owner/name 和 --token'); process.exit(2); }
    const v = await setVars(dataDir, args.token, repo);
    console.log('  Actions 变量 写入 ' + (v.written.join(',') || '无') + (v.missing.length ? ' 缺 ' + v.missing.join(',') : '') + (v.failed.length ? ' 失败 ' + v.failed.join(',') : ''));
    if (v.written.indexOf('FEISHU_APP_SECRET') >= 0) {
      console.log('  ! FEISHU_APP_SECRET 写成了 Actions 变量：变量不脱敏（有写权限的协作者可见）。有协作者时请到仓库 Settings → Secrets 手工设为 secret，并删除这个变量');
    }
  }

  /* 把 token 落到 github.env（.gitignore 里），后续 save_report 的自动推送才能鉴权 */
  if (args.token && !args.dryRun) {
    console.log('  推送凭据 ' + (writeGithubEnv(dataDir, args.token) ? '已写入 github.env（不入库）' : '写入失败'));
  }

  if (args.push) {
    if (!repo || !args.token) { console.error('--push 需要 --repo owner/name 和 --token'); process.exit(2); }
    const r = push(dataDir, args.token, repo);
    console.log('  推送 ' + (r.ok ? '成功' : '失败：' + r.error));
    if (!r.ok) process.exitCode = 1;
  }

  printChecklist(dataDir, repo, args.setVars ? '3' : null);
}

/* CLI 入口带 require.main 守卫：doctor 的 sync.vendor 检查会 require 本文件取 VENDOR
   清单（清单只此一份，两处引用不会漂移），require 时不许有副作用 */
if (require.main === module) {
  main().catch((e) => { console.error('setup-cloud-digest 失败：' + (e && e.message ? e.message : e)); process.exitCode = 1; });
}

module.exports = { VENDOR: VENDOR, normalizeEol: normalizeEol, isNonFastForward: isNonFastForward, push: push };
