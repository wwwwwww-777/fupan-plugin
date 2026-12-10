/* 数据同步：把 dataDir 推到一个私有 git 仓库，让云端 runner 看得见本地产生的复盘。
 *
 * 为什么需要它：日报是本地复盘数据的渲染，云端 Actions 没有这些 JSON 就只能发空。
 * 为什么是"保存后自动推"：21:00 时机器可能已经关了，最后一次保存必须在关机前就离开本机。
 *
 * 纪律：
 * - 永远不阻塞保存：同步失败只写 .sync-status.json + stderr，保存照样算成功
 * - 凭据永不同步：feishu.env、pushed/、日志、锁一律 .gitignore
 * - 幂等：Debounce 合并连续保存；没有改动就不提交
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
/* 提交时间戳的时区口径（v0.15.1）：北京时刻，与 digest/面板一致 */
const { shanghaiToday, shanghaiHhmm } = require('./dates.js');

const GITIGNORE = [
  '# 由 fupan 数据同步维护：凭据与机器本地状态不进仓库',
  'feishu.env',
  'github.env',
  /* pushed/ 反过来要同步：它是"哪天发过"的账本，两家发送者共享它才不会互相重复发 */
  '*.log',
  '*.lock',
  '.sync-status.json',
  /* 对账状态/marker 是机器本地状态（pending 列表 + 今天发没发），不是复盘数据 */
  'coverage-last.json',
  'coverage-pushed/',
  '*.tmp-*',
  'tmp/',
  '',
].join('\n');

function statusFile(dataDir) { return path.join(dataDir, '.sync-status.json'); }

function isRepo(dataDir) {
  try { return fs.statSync(path.join(dataDir, '.git')).isDirectory(); } catch { return false; }
}

function readStatus(dataDir) {
  try { return JSON.parse(fs.readFileSync(statusFile(dataDir), 'utf8')); } catch { return null; }
}

function writeStatus(dataDir, obj) {
  try { fs.writeFileSync(statusFile(dataDir), JSON.stringify(obj, null, 2), 'utf8'); } catch { /* 状态文件写不了不影响主流程 */ }
}

/* 推送凭据：github.env（.gitignore 里）+ 环境变量两条路，都不进仓库、也不进 git config。
 * 为什么不用远古的 https://user:token@host 远端：那样 token 会写进 .git/config，
 * 顺手 git remote -v 就会把凭据打出来。
 * 为什么用 http.extraheader：等价于 curl -H，只在这一次调用里生效。 */
function readToken(dataDir) {
  if (process.env.FUPAN_GH_TOKEN) return String(process.env.FUPAN_GH_TOKEN).trim();
  if (process.env.GH_TOKEN) return String(process.env.GH_TOKEN).trim();
  try {
    const txt = fs.readFileSync(path.join(dataDir, 'github.env'), 'utf8');
    const m = txt.match(/^\s*GH_TOKEN\s*=\s*(.+)$/m);
    return m ? m[1].trim().replace(/^["']|["']$/g, '') : null;
  } catch { return null; }
}

function git(dataDir, args, timeoutMs) {
  const net = ['push', 'pull', 'fetch', 'ls-remote'].includes(args[0]);
  const token = net ? readToken(dataDir) : null;
  /* 凭据走 GIT_CONFIG_COUNT 环境变量、不拼进 argv：-c http.extraheader=... 会出现在
     ps / 任务管理器 / cmd 历史里，等于把 token 打印给同机任何进程看。
     GIT_CONFIG_* 是 git 2.31+ 的官方环境配置通道，只在这一次 spawn 里生效。 */
  const extraEnv = { GIT_TERMINAL_PROMPT: '0' };
  if (token) {
    extraEnv.GIT_CONFIG_COUNT = '1';
    extraEnv.GIT_CONFIG_KEY_0 = 'http.extraheader';
    extraEnv.GIT_CONFIG_VALUE_0 = 'Authorization: Basic ' + Buffer.from('x-access-token:' + token).toString('base64');
  }
  const r = spawnSync('git', ['-C', dataDir].concat(args), {
    encoding: 'utf8', timeout: timeoutMs || 60000, windowsHide: true,
    env: Object.assign({}, process.env, extraEnv),
  });
  if (r.error) return { ok: false, error: 'git ' + args[0] + ': ' + r.error.message };
  if (r.status !== 0) return { ok: false, error: ('git ' + args[0] + ' 退出 ' + r.status + ': ' + String(r.stderr || r.stdout || '').trim()).slice(0, 400) };
  return { ok: true, out: String(r.stdout || '').trim() };
}

/* 一次完整同步：add → 有改动才 commit → push。返回结构化结果，从不抛。 */
function syncNow(dataDir, opts) {
  opts = opts || {};
  if (!isRepo(dataDir)) return { ok: true, skipped: 'no-repo' };
  /* 退出路径上的兜底同步必须有总预算：否则 status/add/commit/remote 各 60s + push 180s，
     关一次 dsh web 最坏挂 7 分钟（实测设计值）。给预算后每步只拿剩余时间，宁早失败也不吊死。 */
  const deadline = opts.budgetMs ? Date.now() + opts.budgetMs : 0;
  const remaining = (cap) => (deadline ? Math.max(2000, Math.min(cap, deadline - Date.now())) : cap);
  const st = git(dataDir, ['status', '--porcelain'], remaining(60000));
  if (!st.ok) { writeStatus(dataDir, { at: new Date().toISOString(), ok: false, error: st.error }); return { ok: false, error: st.error }; }
  const dirty = st.out.length > 0;
  if (dirty) {
    const add = git(dataDir, ['add', '-A'], remaining(60000));
    if (!add.ok) { writeStatus(dataDir, { at: new Date().toISOString(), ok: false, error: add.error }); return { ok: false, error: add.error }; }
    /* 提交时间戳用北京时刻（dates.js 口径）：以前是 UTC，git log 里总是比手表慢 8 小时 */
    const msg = opts.message || ('sync ' + shanghaiToday() + ' ' + shanghaiHhmm(new Date().toISOString()));
    /* 显式给身份：用户机器上没配 git user 时 commit 会失败，而这不是他该操心的事 */
    const commit = git(dataDir, ['-c', 'user.name=fupan', '-c', 'user.email=fupan@localhost', 'commit', '-q', '-m', msg], remaining(60000));
    if (!commit.ok && !/nothing to commit/.test(commit.error)) { writeStatus(dataDir, { at: new Date().toISOString(), ok: false, error: commit.error }); return { ok: false, error: commit.error }; }
  }
  const remotes = git(dataDir, ['remote'], remaining(60000));
  if (!remotes.ok || !remotes.out.split(/\r?\n/).includes('origin')) {
    const res = { ok: true, pushed: false, skipped: 'no-remote', committed: dirty };
    writeStatus(dataDir, Object.assign({ at: new Date().toISOString() }, res));
    return res;
  }
  /* 首次推送要把整个数据目录的 pack 传上去，慢网/代理下 45s 远远不够（实测 >120s），给 3 分钟 */
  /* 目标 ref 必须写全：线上数据目录是 detached HEAD（git status 只显示 "HEAD (no branch)"），
     `git push origin HEAD` 会被判成「目标不是完整 refname」而永久失败（v0.17 线上真实故障）。
     显式写 refs/heads/main，与下面 pull --rebase origin main 的分支口径保持一致。 */
  const PUSH_TO = 'HEAD:refs/heads/main';
  let push = git(dataDir, ['push', '-q', 'origin', PUSH_TO], remaining(opts.timeoutMs || 180000));
  /* 云端日报 workflow 每天 21:00 也会推 main（回写 pushed 账本）。它先推时本机 commit 就落后，
     push 会被 non-fast-forward 拒绝；不先 rebase 的话数据永远卡在本机，之后每次保存都继续失败。 */
  if (!push.ok && /non-fast-forward|rejected|fetch first/i.test(push.error)) {
    /* rebase 会重放本机提交，需要 committer 身份：CI/新机器上没有全局 user.name 时必须显式给 */
    const pull = git(dataDir, ['-c', 'user.name=fupan', '-c', 'user.email=fupan@localhost', 'pull', '--rebase', '-q', 'origin', 'main'], remaining(60000));
    if (pull.ok) push = git(dataDir, ['push', '-q', 'origin', PUSH_TO], remaining(opts.timeoutMs || 180000));
    else push = { ok: false, error: 'push 被拒后 pull --rebase 失败：' + pull.error };
  }
  const res = push.ok
    ? { ok: true, pushed: true, committed: dirty }
    : { ok: false, pushed: false, committed: dirty, error: push.error };
  writeStatus(dataDir, Object.assign({ at: new Date().toISOString() }, res));
  return res;
}

/* Debounce：连续保存只推一次；进程退出前也尽量把最后一次推出去 */
let timer = null;
let pendingDir = null;

/* 失败自动重试（v0.16）：github.com 实测间歇连不上（ETIMEDOUT 后重试即好），
   但以前失败只写状态文件，靠下次保存或手动救。退避序列 30s → 2m → 10m → 每小时封顶，
   成功即复位。序列可通过参数注入（测试用 [1,1,1] 微延迟）。 */
const RETRY_DELAYS = [30 * 1000, 2 * 60 * 1000, 10 * 60 * 1000, 60 * 60 * 1000];
let retryTimer = null;
let retryAttempt = 0;
let retryDelays = RETRY_DELAYS;

function computeRetryDelay(attempt, delays) {
  const seq = delays || RETRY_DELAYS;
  return seq[Math.min(attempt, seq.length - 1)];
}

/* 一次同步 + 失败记账 + 排重试。scheduleSync 的 debounce 到点走这里。 */
function runSync(dataDir, delays) {
  const r = syncNow(dataDir);
  if (r.ok) {
    if (retryAttempt > 0 || retryTimer) {
      retryAttempt = 0;
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      const st = readStatus(dataDir);
      if (st && st.retry) { delete st.retry; writeStatus(dataDir, st); }
    }
  } else {
    console.error('数据同步失败（本次保存仍然成功，云端可能缺这一条）：' + r.error);
    scheduleRetry(dataDir, delays);
  }
  return r;
}

function scheduleRetry(dataDir, delays) {
  if (delays) retryDelays = delays;
  const delay = computeRetryDelay(retryAttempt, retryDelays);
  retryAttempt++;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(function () {
    retryTimer = null;
    runSync(dataDir, retryDelays);
  }, delay);
  if (retryTimer.unref) retryTimer.unref();
  /* 状态文件里带排到几点、第几次：doctor 能看出「正在退避重试」而不是「死了」 */
  try {
    const st = readStatus(dataDir) || {};
    st.retry = { attempt: retryAttempt, nextAt: new Date(Date.now() + delay).toISOString() };
    writeStatus(dataDir, st);
  } catch { /* 状态写不进不影响重试本身 */ }
}

function scheduleSync(dataDir, delayMs) {
  if (!isRepo(dataDir)) return { scheduled: false, reason: 'no-repo' };
  pendingDir = dataDir;
  if (timer) clearTimeout(timer);
  timer = setTimeout(function () {
    timer = null;
    runSync(pendingDir);
  }, typeof delayMs === 'number' ? delayMs : 3000);
  if (timer.unref) timer.unref();
  return { scheduled: true };
}

/* 兜底：宿主/进程退出前把待推的改动推完（没等到 debounce 就关机的场景） */
function flushSync() {
  if (!pendingDir) return { ok: true, skipped: 'nothing-pending' };
  if (timer) { clearTimeout(timer); timer = null; }
  return syncNow(pendingDir, { budgetMs: 20000 });
}

module.exports = { GITIGNORE, isRepo, readStatus, syncNow, scheduleSync, flushSync, readToken,
  runSync, computeRetryDelay, RETRY_DELAYS };
