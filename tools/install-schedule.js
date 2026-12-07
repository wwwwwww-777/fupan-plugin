'use strict';
/**
 * install-schedule.js — 跨平台安装「本机每日补发」定时任务（v0.14）。
 *
 * 为什么重写：v0.10 的安装器是 PowerShell + conhost.exe --headless 拉起的，
 * 只对 Windows 有效，而且 conhost --headless 是个没人维护的 hack；直接让 Task
 * Scheduler 跑 .cmd 又会因 InteractiveToken + 控制台子系统弹出命令窗口。这里改成
 * 「生成一个平台原生的调度器条目」：
 *   Windows → schtasks XML → wscript 隐藏宿主 → .cmd（不弹控制台）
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
const COVERAGE = path.join(ROOT, 'tools', 'daily-coverage.js');
const TASK_NAME = 'FupanDigest';
const CRON_MARK = '# fupan-digest (managed by install-schedule.js)';
const LAUNCHD_LABEL = 'com.fupan.digest';

function parseArgs(argv) {
  const out = {
    at: '21:00',
    dataDir: process.env.FUPAN_DATA_DIR || path.join(os.homedir(), '.dsh-fupan'),
    sessionsDir: process.env.FUPAN_SESSIONS_DIR || '',
    days: 3,
    platform: process.platform,
    dryRun: false,
    coverageSend: false,
    check: false,
    remove: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--at') out.at = argv[++i];
    else if (a === '--data-dir') out.dataDir = argv[++i];
    else if (a === '--sessions-dir') out.sessionsDir = argv[++i];
    else if (a === '--days') out.days = Number(argv[++i]);
    else if (a === '--platform') out.platform = argv[++i];
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--coverage-send') out.coverageSend = true;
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
    // 中文 Windows 默认 936：脚本里的中文路径/日志会被按 GBK 读成乱码
    'chcp 65001 >nul',
    'set "FUPAN_DATA_DIR=' + opts.dataDir + '"',
    'set "GIT_TERMINAL_PROMPT=0"',
    '"' + process.execPath + '" "' + DIGEST + '" --catch-up --catch-up-days ' + opts.days + ' --data-dir "' + opts.dataDir + '" >> "' + log + '" 2>&1',
    'set "DIGEST_EXIT=%ERRORLEVEL%"',
    'rem 交付对账：接在日报后面同一时刻跑；默认 dry-run，观察一周再加 --coverage-send',
    '"' + process.execPath + '" "' + COVERAGE + '" ' + (opts.coverageSend ? '--send' : '--dry-run') + (opts.sessionsDir ? ' --sessions-dir "' + opts.sessionsDir + '"' : '') + ' --data-dir "' + opts.dataDir + '" >> "' + path.join(opts.dataDir, 'coverage-task.log') + '" 2>&1',
    'set "COVERAGE_EXIT=%ERRORLEVEL%"',
    'if not "%DIGEST_EXIT%"=="0" exit /b %DIGEST_EXIT%',
    // 对账退出码 2 = 有 pending（不是故障）；只把 1（运行错误）上抛。
    'if "%COVERAGE_EXIT%"=="1" exit /b 1',
    'if "%COVERAGE_EXIT%"=="2" echo coverage: pending (see coverage-task.log)',
    'exit /b 0',
    ''
  ].join('\r\n');
}

function cmdScriptPath(opts) { return path.join(opts.dataDir, 'fupan-digest.cmd'); }

/* Windows 任务不能直接跑 .cmd：Task Scheduler 的 InteractiveToken + 控制台子系统
   会给它分配一个可见的命令窗口。wscript 是 GUI 宿主，Run(..., 0, True) 以隐藏
   窗口启动 .cmd 并等待退出码；任务 XML 只指向 .vbs。 */
function vbsScriptPath(opts) { return path.join(opts.dataDir, 'fupan-digest.vbs'); }

function buildVbsScript(opts) {
  const cmd = cmdScriptPath(opts);
  return [
    "' fupan-digest — 由 tools/install-schedule.js 生成，重装会覆盖",
    "' 用隐藏窗口启动 .cmd，避免 21:00 任务弹出控制台；并原样返回退出码。",
    'Set sh = CreateObject("WScript.Shell")',
    'code = sh.Run(Chr(34) & "' + cmd + '" & Chr(34), 0, True)',
    'WScript.Quit code',
    ''
  ].join('\r\n');
}

function wscriptPath() {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');
}

function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* Windows：任务 XML（纯函数，测试直接断言）。
   为什么不再用 `schtasks /SC DAILY`：那条路只会落成 Windows 的默认设置——
   StartWhenAvailable=false（21:00 机器没开，这一晚就永久丢掉，不会开机补跑）、
   DisallowStartIfOnBatteries=true（拔掉电源就不跑）、且没有执行时限。
   三条一起把「每天 21:00 发一次」变成「机器开着且插着电的某个时刻」——
   2026-12-01~12-03 实测：11/27、11/28、12/1 三个晚上根本没跑。
   这里把需要的 Settings 显式写进 XML（与 tech-intel-agent 的计划任务同一套语义）。 */
function buildTaskXml(opts, now) {
  const pad = (n) => String(n).padStart(2, '0');
  const hhmm = pad(opts.hour) + ':' + pad(opts.minute) + ':00';
  const d = now instanceof Date ? now : new Date();
  const boundary = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + hhmm;
  // 重试槽 = 主槽 + 1 小时（跨日时日期跟着进位）
  const retryMinutes = opts.hour * 60 + opts.minute + 60;
  const retryDate = new Date(d.getTime());
  retryDate.setDate(retryDate.getDate() + Math.floor(retryMinutes / 1440));
  const retryBoundary =
    retryDate.getFullYear() + '-' + pad(retryDate.getMonth() + 1) + '-' + pad(retryDate.getDate()) +
    'T' + pad(Math.floor((retryMinutes % 1440) / 60)) + ':' + pad(retryMinutes % 60) + ':00';
  const host = process.env.COMPUTERNAME || os.hostname();
  const user = process.env.USERNAME || os.userInfo().username;
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '  <RegistrationInfo>',
    '    <URI>\\' + TASK_NAME + '</URI>',
    '    <Description>' + xmlEscape('fupan 日报 —— 每天 ' + hhmm.slice(0, 5) + ' 补发未推送的日子（错过开机补跑；用电池也跑）') + '</Description>',
    '  </RegistrationInfo>',
    '  <Principals>',
    '    <Principal id="Author">',
    '      <UserId>' + xmlEscape(host + '\\' + user) + '</UserId>',
    '      <LogonType>InteractiveToken</LogonType>',
    '      <RunLevel>LeastPrivilege</RunLevel>',
    '    </Principal>',
    '  </Principals>',
    '  <Settings>',
    '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <AllowHardTerminate>true</AllowHardTerminate>',
    '    <StartWhenAvailable>true</StartWhenAvailable>',
    '    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>',
    '    <IdleSettings>',
    '      <StopOnIdleEnd>false</StopOnIdleEnd>',
    '      <RestartOnIdle>false</RestartOnIdle>',
    '    </IdleSettings>',
    '    <AllowStartOnDemand>true</AllowStartOnDemand>',
    '    <Enabled>true</Enabled>',
    '    <Hidden>false</Hidden>',
    '    <RunOnlyIfIdle>false</RunOnlyIfIdle>',
    '    <WakeToRun>true</WakeToRun>',
    '    <ExecutionTimeLimit>PT30M</ExecutionTimeLimit>',
    '    <Priority>7</Priority>',
    '  </Settings>',
    '  <Triggers>',
    '    <CalendarTrigger>',
    '      <StartBoundary>' + boundary + '</StartBoundary>',
    '      <Enabled>true</Enabled>',
    '      <ScheduleByDay>',
    '        <DaysInterval>1</DaysInterval>',
    '      </ScheduleByDay>',
    '    </CalendarTrigger>',
    // 重试槽：21:00 那一轮若因断网/飞书 5xx 半途失败，22:00 再跑一次
    //（账本与群内去重保证不会重复发；这一轮通常是 already-pushed 秒退）
    '    <CalendarTrigger>',
    '      <StartBoundary>' + retryBoundary + '</StartBoundary>',
    '      <Enabled>true</Enabled>',
    '      <ScheduleByDay>',
    '        <DaysInterval>1</DaysInterval>',
    '      </ScheduleByDay>',
    '    </CalendarTrigger>',
    '  </Triggers>',
    '  <Actions Context="Author">',
    '    <Exec>',
    '      <Command>"' + xmlEscape(wscriptPath()) + '"</Command>',
    '      <Arguments>//B //NoLogo "' + xmlEscape(vbsScriptPath(opts)) + '"</Arguments>',
    '    </Exec>',
    '  </Actions>',
    '</Task>',
    ''
  ].join('\r\n');
}

/* schtasks 只吃 UTF-16（带 BOM）的 /XML 文件；临时文件放在系统临时目录 */
function windowsXmlPath() { return path.join(os.tmpdir(), TASK_NAME + '.task.xml'); }

/* Windows 创建命令（单独成函数：真实命令与测试断言的是同一份）。
   刻意不加引号：经 cmd /c 传一个带引号的 /XML 路径时，cmd 的引号剥离会把路径弄坏，
   schtasks 报「文件名、目录名或卷标语法不正确」（实测）。改为 cwd=临时目录 + 裸文件名。 */
function windowsCreateCommand(_opts) {
  return 'schtasks /Create /F /TN ' + TASK_NAME + ' /XML ' + path.basename(windowsXmlPath());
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
    /* 中文 Windows 的 schtasks 输出是 GBK：先 chcp 65001 再查，避免 detail 变乱码。
       同时读出任务 XML 校验关键设置——装了但设置偏弱（错过就丢、电池不跑）要能报出来，
       否则「装过了」会一直掩盖「根本没按时跑」。 */
    const r = spawnSync('cmd', ['/c', 'chcp 65001>nul && schtasks /Query /TN ' + TASK_NAME + ' /XML'], { encoding: 'utf8' });
    const xml = String(r.stdout || '').replace(/\u0000/g, '');
    const installed = r.status === 0 && xml.indexOf('<Task') >= 0;
    const catchUp = /<StartWhenAvailable>true<\/StartWhenAvailable>/.test(xml);
    const battery = /<DisallowStartIfOnBatteries>false<\/DisallowStartIfOnBatteries>/.test(xml);
    // 动作必须是 wscript + .vbs；直接跑 .cmd 会在 21:00 弹出控制台窗口。
    const windowless = /wscript\.exe/i.test(xml) && /\.vbs/i.test(xml);
    return {
      platform: 'win32', installed: installed,
      settingsOk: installed ? catchUp && battery && windowless : false,
      catchUp: catchUp, runOnBattery: battery, windowless: windowless,
      detail: (r.stdout || r.stderr || '').trim().split('\n').slice(0, 6).join('\n')
    };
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
    // VBS 用 UTF-16LE BOM：数据目录可能含中文，WSH 默认按 ANSI 读会乱码。
    fs.writeFileSync(vbsScriptPath(opts), '\ufeff' + buildVbsScript(opts), 'utf16le');
    const xmlPath = windowsXmlPath();
    fs.writeFileSync(xmlPath, '\ufeff' + buildTaskXml(opts), 'utf16le');
    const command = windowsCreateCommand(opts);
    const r = spawnSync('cmd', ['/c', 'chcp 65001>nul && ' + command], { encoding: 'utf8', cwd: os.tmpdir() });
    try { fs.unlinkSync(xmlPath); } catch { /* 临时文件删不掉不影响任务本身 */ }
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
    try { fs.unlinkSync(vbsScriptPath(opts)); } catch { /* 没有就算了 */ }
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
    if (st.installed && st.settingsOk === false) {
      console.log('设置偏弱：缺 StartWhenAvailable（错过 21:00 的夜晚会被直接丢弃）、禁了电池启动，或动作仍是 .cmd（会弹出命令窗口）。重跑安装命令即可修复。');
    }
    process.exitCode = st.installed && st.settingsOk !== false ? 0 : 1;
    return;
  }
  if (opts.dryRun) {
    if (opts.platform === 'win32') {
      console.log('# ' + cmdScriptPath(opts));
      console.log(buildCmdScript(opts));
      console.log('# ' + vbsScriptPath(opts));
      console.log(buildVbsScript(opts));
      console.log('# ' + windowsCreateCommand(opts));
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

module.exports = { buildCmdScript, buildVbsScript, buildTaskXml, windowsXmlPath, buildPlist, buildCrontab, windowsCreateCommand, parseArgs, CRON_MARK, TASK_NAME };
