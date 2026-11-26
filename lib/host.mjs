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
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const require = createRequire(import.meta.url);
const {
  buildViewModel,
  STAGE_ORDER,
  STAGE_LABELS,
  LEGACY_STAGE_LABELS
} = require('../server/view-model.js');

const name = 'fupan-plugin';
const API_PREFIX = '/fupan-panel';
const DATA_DIR = process.env.FUPAN_DATA_DIR || join(homedir(), '.dsh-fupan');
const REPORTS_DIR = join(DATA_DIR, 'reports');
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_WINDOW_MS = 6 * 3600 * 1000;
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

function loadReportsSince(sinceMs, session) {
  const out = [];
  let skipped = 0;
  if (!existsSync(REPORTS_DIR)) return { reports: out, skipped };
  for (const f of readdirSync(REPORTS_DIR)) {
    if (!f.endsWith('.json')) continue;
    const d = f.slice(0, 10);
    if (!DATE_RE.test(d)) continue;
    let day;
    try { day = JSON.parse(readFileSync(join(REPORTS_DIR, f), 'utf8')); } catch { skipped++; continue; }
    if (!day || !Array.isArray(day.reports)) { skipped++; continue; }
    for (const r of day.reports) {
      const t = Date.parse(r.created_at || '');
      if (!Number.isFinite(t) || t < sinceMs) continue;
      if (session && r.session !== session) continue;
      out.push(Object.assign({ date: d }, r));
    }
  }
  out.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  return { reports: out.slice(0, MAX_REPORTS), skipped };
}

export const inject = ['webServer'];

export function apply(ctx) {
  const handler = async (req, res) => {
    const send = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(obj));
    };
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
      let sinceMs = Date.now() - DEFAULT_WINDOW_MS;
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
        labels: LABELS,
        serverTime: Date.now()
      });
    }
    return send(404, { error: '未知接口 ' + route });
  };
  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: API_PREFIX, handler }),
    'fupan-plugin: panel API',
  );
}

export default { name, inject, apply };
