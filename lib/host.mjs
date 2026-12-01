/**
 * fupan-plugin — host half.
 * Serves the loopback HTTP API the browser panel polls:
 *   GET /fupan-panel/reports?since=<ISO>&session=<id>  → {ok, count, scope, skipped, view_model, labels, serverTime}
 *   GET /fupan-panel/ping                             → {ok: true}
 * Reuses the same buildViewModel pure function as the MCP server
 * (server/view-model.js) via createRequire interop, so panel and
 * tool responses can never drift apart. The same file owns the only
 * copy of the stage-label table; it is shipped to the browser with every
 * response instead of being duplicated inside lib/client.js.
 */
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { VERSION, SCHEMA } = require('../server/version.js');
const {
  buildViewModel,
  STAGE_ORDER,
  STAGE_LABELS,
  LEGACY_STAGE_LABELS
} = require('../server/view-model.js');

const name = 'fupan-plugin';
const API_PREFIX = '/fupan-panel';
const DATA_DIR = process.env.FUPAN_DATA_DIR || join(homedir(), '.dsh-fupan');
/* v0.13：默认不再按时间窗过滤——以前缺省是「近 6 小时」，任何直接调 API 的客户端
   （curl、脚本、以后的移动端）都会看到几乎空白的面板。时间窗现在是显式参数。 */
const MAX_REPORTS = 500;

/* 面板不自己维护标签表：这份随响应下发 */
const LABELS = Object.assign({ order: STAGE_ORDER }, STAGE_LABELS, LEGACY_STAGE_LABELS);

function originAllowed(req) {
  const origin = req.headers && req.headers.origin;
  if (!origin) return true;                 // 同源导航/fetch 不带 Origin
  if (origin === 'null') return false;      // file:// / 沙箱 iframe
  try {
    const o = new URL(origin);
    return o.host === (req.headers.host || '');
  } catch {
    return false;
  }
}

/* 读法不再自己实现：server/storage.js 同时管新布局（每交付一文件）与老日文件，
   面板、MCP 工具、日报、扫描器共用同一份「读」，不会再各解析一遍各漏一个字段。 */
const store = createRequire(import.meta.url)('../server/storage.js').open(DATA_DIR);

function loadReportsSince(sinceMs, session) {
  /* 多要一条用来判断「是不是被 500 条上限截断了」：静默截断会让面板撒谎 */
  const res = store.query({ sinceMs, session, limit: MAX_REPORTS + 1 });
  const truncated = res.reports.length > MAX_REPORTS;
  return {
    reports: truncated ? res.reports.slice(0, MAX_REPORTS) : res.reports,
    skipped: res.skipped,
    total: res.total,
    truncated
  };
}

/* 未推送的日子：有交付但没有 pushed/<date>.json 账本。
   面板要能显示"我漏了"——这和 v0.8 的「读不出来 ≠ 当天没交付」是同一条原则，
   静默的成功比明说的失败更危险。 */
const DIGEST = join(dirname(fileURLToPath(import.meta.url)), '..', 'digest', 'digest.js');
const CATCHUP_DAYS = 3;

function fmtDate(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function pendingDays() {
  const out = [];
  const now = new Date();
  for (let i = CATCHUP_DAYS; i >= 0; i--) {
    const date = fmtDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i));
    let day;
    try { day = store.readDay(date); } catch { continue; }
    const n = (day.reports || []).length;
    if (!n) continue;
    let pushed = false;
    try {
      const marker = JSON.parse(readFileSync(join(DATA_DIR, 'pushed', date + '.json'), 'utf8'));
      /* complete === false 是「发了半份就失败」（digest 落盘的中间态）：不能当已推送，
         否则面板再也不会提示补发。 */
      pushed = Array.isArray(marker.sent) && marker.sent.length > 0 && marker.complete !== false;
    } catch { pushed = false; }
    if (!pushed) out.push({ date, count: n });
  }
  return out;
}

/* 数据同步与云端状态：让"云端是不是真的在发"这件事看得见 */
function deliveryStatus() {
  let syncStatus = null;
  try { syncStatus = JSON.parse(readFileSync(join(DATA_DIR, '.sync-status.json'), 'utf8')); } catch { syncStatus = null; }
  const cloudRepo = existsSync(join(DATA_DIR, '.github', 'workflows', 'digest.yml'));
  return { sync: syncStatus, cloud: cloudRepo, catchUpDays: CATCHUP_DAYS };
}

export const inject = ['webServer'];

export function apply(ctx) {
  /* 补发是重活（起 node 进程 + 发飞书）：连点三下不能变成三个进程并发发同一天 */
  let catchUpRunning = false;
  let catchUpTimer = null;
  /* 卡死的子进程不能把按钮永远锁在「补发中」：超时后 kill 并复位 */
  const CATCHUP_TIMEOUT_MS = 10 * 60 * 1000;
  const clearCatchUp = () => {
    catchUpRunning = false;
    if (catchUpTimer) { clearTimeout(catchUpTimer); catchUpTimer = null; }
  };

  const handler = async (req, res) => {
    const send = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(obj));
    };
    try {
    const ra = (req.socket && req.socket.remoteAddress) || '';
    const loopback = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
    if (!loopback) return send(403, { error: '仅允许本机访问' });
    if (!originAllowed(req)) return send(403, { error: '跨源请求被拒绝' });
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const route = url.pathname.slice(API_PREFIX.length);
    if (route === '/ping' && req.method === 'GET') {
      return send(200, { ok: true, v: 3, scopeSupport: true, labels: LABELS });
    }
    if (route === '/reports' && req.method === 'GET') {
      const since = url.searchParams.get('since');
      let sinceMs = 0;
      if (since) {
        const t = Date.parse(since);
        if (Number.isFinite(t)) sinceMs = t;
      }
      const session = url.searchParams.get('session') || '';
      const loaded = loadReportsSince(sinceMs, session);
      return send(200, {
        ok: true,
        count: loaded.reports.length,
        scope: session || 'all',
        skipped: loaded.skipped,
        view_model: buildViewModel(loaded.reports),
        truncated: loaded.truncated === true,
        total: loaded.total || loaded.reports.length,
        labels: LABELS,
        pending: pendingDays(),
        delivery: deliveryStatus(),
        serverTime: Date.now()
      });
    }
    /* 一键补发：跑的是和计划任务完全同一条命令，不另开一套逻辑 */
    if (route === '/catch-up' && req.method === 'POST') {
      if (catchUpRunning) return send(200, { ok: true, started: false, running: true, days: CATCHUP_DAYS });
      try {
        catchUpRunning = true;
        const child = spawn(process.execPath, [DIGEST, '--catch-up', '--catch-up-days', String(CATCHUP_DAYS), '--data-dir', DATA_DIR], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          env: Object.assign({}, process.env, { FUPAN_DATA_DIR: DATA_DIR }),
        });
        child.on('exit', clearCatchUp);
        child.on('error', clearCatchUp);
        catchUpTimer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch { /* 已经结束 */ }
          clearCatchUp();
        }, CATCHUP_TIMEOUT_MS);
        if (catchUpTimer.unref) catchUpTimer.unref();
        child.unref();
        return send(200, { ok: true, started: true, days: CATCHUP_DAYS });
      } catch (err) {
        clearCatchUp();
        return send(500, { ok: false, error: err && err.message ? err.message : String(err) });
      }
    }
    /* 自检：一条命令回答「插件在这个机器上到底通不通」 */
    if (route === '/health' && req.method === 'GET') {
      const loaded = loadReportsSince(0, '');
      return send(200, {
        ok: true,
        version: VERSION,
        schema: SCHEMA,
        node: process.version,
        platform: process.platform,
        dataDir: DATA_DIR,
        reports: loaded.reports.length,
        days: buildViewModel(loaded.reports).days.length,
        skipped: loaded.skipped,
        truncated: loaded.truncated === true,
        pending: pendingDays(),
        delivery: deliveryStatus(),
        serverTime: Date.now()
      });
    }
      return send(404, { error: '未知接口 ' + route });
    } catch (err) {
      /* 任何一次抛错都退化成 500 JSON：面板要看到明确错误，而不是被重置的连接 */
      try { send(500, { ok: false, error: err && err.message ? err.message : String(err) }); } catch { /* 响应已发出 */ }
    }
  };
  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: API_PREFIX, handler }),
    'fupan-plugin: panel API',
  );
}

export default { name, inject, apply };
