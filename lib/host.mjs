/**
 * fupan-plugin — host half.
 * Serves the loopback HTTP API the browser panel polls:
 *   GET /fupan-panel/reports?since=<ISO>  → {ok, count, view_model}
 *   GET /fupan-panel/ping                 → {ok: true}
 * Reuses the same buildViewModel pure function as the MCP server
 * (server/view-model.js) via createRequire interop, so panel and
 * tool responses can never drift apart.
 */
import { createRequire } from 'node:module';
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const require = createRequire(import.meta.url);
const { buildViewModel } = require('../server/view-model.js');

// Load marker: proves this module was evaluated by the composition.
try { appendFileSync(join(homedir(), '.dsh-fupan', 'host-load.log'), new Date().toISOString() + ' host.mjs evaluated\n'); } catch { /* best effort */ }

const name = 'fupan-plugin';
const API_PREFIX = '/fupan-panel';
const DATA_DIR = process.env.FUPAN_DATA_DIR || join(homedir(), '.dsh-fupan');
const REPORTS_DIR = join(DATA_DIR, 'reports');
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_WINDOW_MS = 6 * 3600 * 1000;

function loadReportsSince(sinceMs, session) {
  if (!existsSync(REPORTS_DIR)) return [];
  const out = [];
  for (const f of readdirSync(REPORTS_DIR)) {
    if (!f.endsWith('.json')) continue;
    const d = f.slice(0, 10);
    if (!DATE_RE.test(d)) continue;
    let day;
    try { day = JSON.parse(readFileSync(join(REPORTS_DIR, f), 'utf8')); } catch { continue; }
    for (const r of day.reports || []) {
      const t = Date.parse(r.created_at || '');
      if (!Number.isFinite(t) || t < sinceMs) continue;
      if (session && r.session !== session) continue;
      out.push(Object.assign({ date: d }, r));
    }
  }
  out.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  return out;
}

export const inject = ['webServer'];

export function apply(ctx) {
  const handler = async (req, res) => {
    const send = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    };
    const ra = (req.socket && req.socket.remoteAddress) || '';
    const loopback = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
    if (!loopback) return send(403, { error: '仅允许本机访问' });
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const route = url.pathname.slice(API_PREFIX.length);
    if (route === '/ping' && req.method === 'GET') return send(200, { ok: true, v: 2, scopeSupport: true });
    if (route === '/reports' && req.method === 'GET') {
      const since = url.searchParams.get('since');
      let sinceMs = Date.now() - DEFAULT_WINDOW_MS;
      if (since) {
        const t = Date.parse(since);
        if (Number.isFinite(t)) sinceMs = t;
      }
      const session = url.searchParams.get('session') || '';
      const reports = loadReportsSince(sinceMs, session);
      return send(200, { ok: true, count: reports.length, scope: session || 'all', view_model: buildViewModel(reports) });
    }
    return send(404, { error: '未知接口 ' + route });
  };
  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: API_PREFIX, handler }),
    'fupan-plugin: panel API',
  );
}

export default { name, inject, apply };
