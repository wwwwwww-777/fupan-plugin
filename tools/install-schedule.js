'use strict';
/**
 * install-schedule.js — 跨平台安装「本机每日补发」定时任务（v0.14）。
 *
 * 为什么重写：v0.10 的安装器是 PowerShell + conhost.exe --headless 拉起的，
 * 只对 Windows 有效，而且 conhost --headless 是个没人维护的 hack。这里改成
 * 「生成一个平台原生的调度器条目」：
 *   Windows → schtasks（/SC DAILY），命令落在一个 .cmd 里
 *   macOS   → ~/Library/LaunchAgents/com.fupan.digest.plist（launchd）
 *   Linux   → crontab 一行（带标记注释，幂等替换）
 *
 * 设计约束：
 *   - 生成物只有一处真相：build* 是纯函数，测试可以直接对它们断言；
 *   - 幂等：重复安装不会出现两条任务；
 *   - --dry-run 打印将要做的事，不碰系统；
 *   - --check 只报告状态；
 *   - --remove 只删自己那条（crontab 按标记，schtasks 按任务名）。
 *
 * 用法：
 *   node tools/install-schedule.js --dry-run
 *   node tools/install-schedule.js --at 21:00
 *   node tools/install-schedule.js --check
 *   node tools/install-schedule.js --remove
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIGEST = path.join(ROOT, 'digest', 'digest.js');
const TASK_NAME = 'FupanDigest';
const CRON_MARK = '# fupan-digest (managed by install-schedule.js)';
const LAUNCHD_LABEL = 'com.fupan.digest';

function parseArgs(argv) {
  const out = {
    at: '21:00',
    dataDir: process.env.FUPAN_DATA_DIR || path.join(os.homedir(), '.dsh-fupan'),
    days: 3,
    platform: process.platform,
    dryRun: false,
    check: false,
    remove: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--at') out.at = argv[++i];
    else if (a === '--data-dir') out.dataDir = argv[++i];
    else if (a === '--days') out.days = Number(argv[++i]);
    else if (a === '--platform') out.platform = argv[++i];
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--check') out.check = true;
    else if (a === '--remove') out.remove = true;
  }
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(out.at));
  if (!m) throw new Error('--at 需要 HH:MM，收到：' + out.at);
  out.hour = Number(m[1]);
  out.minute = Number(m[2]);
  if (out.hour > 23 || out.minute > 59) throw new Error('--at 时间不合法：' + out.at);
  return out;
}

/* ---------- 生成物（纯函数，测试直接断言） ---------- */

/* Windows：一个 .cmd 包住「node + 日志重定向」，schtasks 的 /TR 才不会引号打架 */
function buildCmdScript(opts) {
  const log = path.join(opts.dataDir, 'digest-task.log');
  return [
    '@echo off',
    'rem fupan-digest — 由 tools/install-schedule.js 生成，重装会覆盖',
    'setlocal',
    'set "FUPAN_DATA_DIR=' + opts.dataDir + '"',
    'set "GIT_TERMINAL_PROMPT=0"',
    '"' + process.execPath + '" "' + DIGEST + '" --catch-up --catch-up-days ' + opts.days + ' --data-dir "' + opts.dataDir + '" >> "' + log + '" 2>&1',
    'exit /b %ERRORLEVEL%',
    ''
  ].join('\r\n');
}

function cmdScriptPath(opts) { return path.join(opts.dataDir, 'fupan-digest.cmd'); }

/* schtasks 参数（单独成函数：Windows 上的真实命令与测试断言的是同一份） */
function schtasksArgs(opts) {
  return [
    '/Create', '/F',
    '/SC', 'DAILY',
    '/ST', String(opts.hour).padStart(2, '0') + ':' + String(opts.minute).padStart(2, '0'),
    '/TN', TASK_NAME,
    '/TR', '"' + cmdScriptPath(opts) + '"'
  ];
}

/* Windows 创建命令（单层引号）：/TR 的值已带引号，含空格的其他参数才补引号 */
function windowsCreateCommand(opts) {
  const quote = (a) => (/^".*"$/.test(a) ? a : (/\s/.test(a) ? '"' + a + '"' : a));
  return 'schtasks ' + schtasksArgs(opts).map(quote).join(' ');
}

/* macOS launchd：StartCalendarInterval 定点触发，日志走文件 */
function buildPlist(opts) {
  const log = path.join(opts.dataDir, 'digest-task.log');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${process.execPath}</string>
    <string>${DIGEST}</string>
    <string>--catch-up</string>
    <string>--catch-up-days</string>
    <string>${opts.days}</string>
    <string>--data-dir</string>
    <string>${opts.dataDir}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>FUPAN_DATA_DIR</key><string>${opts.dataDir}</string></dict>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>${opts.hour}</integer><key>Minute</key><integer>${opts.minute}</integer></dict>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
  <key>RunAtLoad</key><false/>
</dict>
</plist>
`;
}

function plistPath() {
  return path.join(os.homedir(), 'Library', 'LaunchAgents', LAUNCHD_LABEL + '.plist');
}

/* Linux crontab：保留别人的行，只替换带标记的那一段（幂等） */
function buildCrontab(existing, opts) {
  /* 只删「我们自己那一条」：标记行 + 含 digest.js --catch-up 的命令行；别人的 crontab 原样保留 */
  const kept = String(existing || '').split(/\r?\n/).filter(function (line) {
    const t = line.trim();
    if (!t) return false;
    if (t === CRON_MARK) return false;
    if (t.indexOf('fupan-digest') >= 0) return false;
    if (t.indexOf(DIGEST) >= 0 && t.indexOf('--catch-up') >= 0) return false;
    return true;
  });
  const cmd = '"' + process.execPath + '" "' + DIGEST + '" --catch-up --catch-up-days ' + opts.days + ' --data-dir "' + opts.dataDir + '" >> "' + path.join(opts.dataDir, 'digest-task.log') + '" 2>&1';
  kept.push(CRON_MARK);
  kept.push(opts.minute + ' ' + opts.hour + ' * * * ' + cmd);
  return kept.join('\n') + '\n';
}

/* ---------- 平台动作 ---------- */
function check(opts) {
  if (opts.platform === 'win32') {
    /* 中文 Windows 的 schtasks 输出是 GBK：先 chcp 65001 再查，避免 detail 变乱码 */
    const r = spawnSync('cmd', ['/c', 'chcp 65001>nul && schtasks /Query /TN ' + TASK_NAME + ' /FO LIST'], { encoding: 'utf8' });
    return { platform: 'win32', installed: r.status === 0, detail: (r.stdout || r.stderr || '').trim().split('\n').slice(0, 6).join('\n') };
  }
  if (opts.platform === 'darwin') {
    return { platform: 'darwin', installed: fs.existsSync(plistPath()), detail: plistPath() };
  }
  const r = spawnSync('crontab', ['-l'], { encoding: 'utf8' });
  return { platform: 'linux', installed: String(r.stdout || '').indexOf(CRON_MARK) >= 0, detail: String(r.stdout || '').trim() };
}

function install(opts) {
  if (opts.platform === 'win32') {
    fs.mkdirSync(path.dirname(cmdScriptPath(opts)), { recursive: true });
    fs.writeFileSync(cmdScriptPath(opts), buildCmdScript(opts), 'utf8');
    const command = windowsCreateCommand(opts);
    const r = spawnSync('cmd', ['/c', 'chcp 65001>nul && ' + command], { encoding: 'utf8' });
    return { ok: r.status === 0, wrote: cmdScriptPath(opts), command: command, detail: (r.stdout || r.stderr || '').trim() };
  }
  if (opts.platform === 'darwin') {
    const p = plistPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, buildPlist(opts), 'utf8');
    spawnSync('launchctl', ['unload', p], { encoding: 'utf8' });
    const r = spawnSync('launchctl', ['load', p], { encoding: 'utf8' });
    return { ok: r.status === 0, wrote: p, command: 'launchctl load ' + p, detail: (r.stdout || r.stderr || '').trim() };
  }
  const cur = spawnSync('crontab', ['-l'], { encoding: 'utf8' });
  const next = buildCrontab(cur.stdout || '', opts);
  const r = spawnSync('crontab', ['-'], { input: next, encoding: 'utf8' });
  return { ok: r.status === 0, wrote: 'crontab', command: 'crontab -', detail: (r.stderr || '').trim() };
}

function remove(opts) {
  if (opts.platform === 'win32') {
    const r = spawnSync('schtasks', ['/Delete', '/F', '/TN', TASK_NAME], { encoding: 'utf8' });
    try { fs.unlinkSync(cmdScriptPath(opts)); } catch { /* 没有就算了 */ }
    return { ok: r.status === 0, detail: (r.stdout || r.stderr || '').trim() };
  }
  if (opts.platform === 'darwin') {
    const p = plistPath();
    spawnSync('launchctl', ['unload', p], { encoding: 'utf8' });
    try { fs.unlinkSync(p); } catch { /* 没有就算了 */ }
    return { ok: true, detail: p };
  }
  const cur = spawnSync('crontab', ['-l'], { encoding: 'utf8' });
  const kept = String(cur.stdout || '').split(/\r?\n/).filter(function (line) { return line !== CRON_MARK && line.indexOf('fupan-digest') < 0; });
  const r = spawnSync('crontab', ['-'], { input: kept.join('\n') + '\n', encoding: 'utf8' });
  return { ok: r.status === 0, detail: 'crontab removed' };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.check) {
    const st = check(opts);
    console.log(JSON.stringify(st, null, 2));
    process.exitCode = st.installed ? 0 : 1;
    return;
  }
  if (opts.dryRun) {
    if (opts.platform === 'win32') {
      console.log('# ' + cmdScriptPath(opts));
      console.log(buildCmdScript(opts));
      console.log('# schtasks ' + schtasksArgs(opts).join(' '));
    } else if (opts.platform === 'darwin') {
      console.log('# ' + plistPath());
      console.log(buildPlist(opts));
    } else {
      console.log('# crontab 内容：');
      console.log(buildCrontab('', opts));
    }
    return;
  }
  const res = opts.remove ? remove(opts) : install(opts);
  console.log(JSON.stringify(res, null, 2));
  process.exitCode = res.ok ? 0 : 1;
}

if (require.main === module) main();

module.exports = { buildCmdScript, buildPlist, buildCrontab, schtasksArgs, windowsCreateCommand, parseArgs, CRON_MARK, TASK_NAME };
