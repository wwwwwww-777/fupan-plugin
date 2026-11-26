'use strict';
/* 缝 D：宿主半 HTTP API — /fupan-panel（loopback / 跨源 / ping / reports / 404）。
   不起真实端口：用假 ctx 捕获注册的 prefix handler，直接调用。 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { pathToFileURL } = require('url');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-d-'));
fs.mkdirSync(path.join(DATA_DIR, 'reports'), { recursive: true });
fs.writeFileSync(path.join(DATA_DIR, 'reports', '2026-01-20.json'), JSON.stringify({
  date: '2026-01-20',
  reports: [
    { id: '2026-01-20_a', title: '甲', created_at: '2026-01-20T09:00:00.000Z', session: 'alpha', stages: { what: 'w' } },
    { id: '2026-01-20_b', title: '乙', created_at: '2026-01-20T10:00:00.000Z', session: 'alpha', stages: { why: 'y' } },
    { id: '2026-01-20_c', title: '丙', created_at: '2026-01-20T11:00:00.000Z', session: 'beta', stages: { how: 'h' } }
  ]
}, null, 2));
fs.writeFileSync(path.join(DATA_DIR, 'reports', '2026-01-21.json'), '{oops');
fs.writeFileSync(path.join(DATA_DIR, 'reports', '2026-01-22.json'), JSON.stringify({
  date: '2026-01-22',
  reports: [{ id: '2026-01-22_d', title: '丁', created_at: '2026-01-22T09:00:00.000Z', session: 'gamma', stages: { what: 'w' } }]
}, null, 2));

process.env.FUPAN_DATA_DIR = DATA_DIR;

function dispatch(handler, url, opts) {
  opts = opts || {};
  return new Promise((resolve) => {
    const req = {
      url: url,
      method: opts.method || 'GET',
      headers: Object.assign({ host: '127.0.0.1:3080' }, opts.headers || {}),
      socket: { remoteAddress: opts.remoteAddress || '127.0.0.1' }
    };
    const res = {
      writeHead(code, headers) { this.code = code; this.headers = headers; },
      end(body) { resolve({ code: this.code, json: JSON.parse(String(body || '{}')) }); }
    };
    handler(req, res);
  });
}

async function main() {
  let passed = 0;
  const ok = (cond, label) => { assert.ok(cond, label); passed++; };

  const host = await import(pathToFileURL(path.join(__dirname, '..', 'lib', 'host.mjs')).href);
  const registrations = [];
  const ctx = {
    webServer: { register(route) { registrations.push(route); return () => {}; } },
    effect(fn) { return fn(); }
  };
  host.apply(ctx);

  ok(registrations.length === 1 && registrations[0].kind === 'prefix' && registrations[0].path === '/fupan-panel', '注册 prefix 路由 /fupan-panel');
  const handler = registrations[0].handler;

  const ping = await dispatch(handler, '/fupan-panel/ping');
  ok(ping.code === 200 && ping.json.ok === true && ping.json.v === 3, 'ping 200');
  ok(JSON.stringify(ping.json.labels.order) === JSON.stringify(['what', 'how', 'why', 'verify']) && ping.json.labels.what === '是什么', '标签表随 ping 下发');

  const nonLocal = await dispatch(handler, '/fupan-panel/ping', { remoteAddress: '192.168.1.5' });
  ok(nonLocal.code === 403, '非本机地址 403');

  const crossOrigin = await dispatch(handler, '/fupan-panel/ping', { headers: { origin: 'http://evil.example' } });
  ok(crossOrigin.code === 403, '跨源 Origin 403');

  const scoped = await dispatch(handler, '/fupan-panel/reports?since=2000-01-01T00:00:00.000Z&session=alpha');
  ok(scoped.code === 200 && scoped.json.count === 2 && scoped.json.scope === 'alpha', '会话过滤 + scope 回显');
  ok(scoped.json.view_model.days[0].items[0].title === '乙', '视图模型组内时间倒序');
  ok(scoped.json.skipped === 1, '损坏文件计入 skipped');

  const all = await dispatch(handler, '/fupan-panel/reports?since=2000-01-01T00:00:00.000Z');
  ok(all.json.count === 4 && all.json.scope === 'all', '不带 session 返回全部');

  const future = await dispatch(handler, '/fupan-panel/reports?since=2999-01-01T00:00:00.000Z');
  ok(future.json.count === 0, 'since 过滤生效');

  const stale = await dispatch(handler, '/fupan-panel/reports');
  ok(stale.json.count === 0, '缺省 since = 近 6 小时窗口');

  const notFound = await dispatch(handler, '/fupan-panel/nope');
  ok(notFound.code === 404, '未知子路由 404');

  const wrongMethod = await dispatch(handler, '/fupan-panel/reports', { method: 'POST' });
  ok(wrongMethod.code === 404, '非 GET 请求 404');

  console.log('SEAM D: ' + passed + ' PASS');
  process.exit(0);
}

main().catch((e) => { console.error('SEAM D FAIL:', e.message); process.exit(1); });
