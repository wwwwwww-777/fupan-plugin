'use strict';
/* 缝 I（v0.13）：进程边界 + 面板自检 + 版本可见性。
   这一缝守的不是某个功能，而是「出错时会发生什么」：
   - 服务端遇到畸形输入/未捕获异常不能整条死掉；
   - 面板 API 缺省必须看得到历史（时间窗只能是显式参数）；
   - 每次保存都回带服务端版本，让「代码升级了但进程没换」可被发现。 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const PKG = require('../package.json');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-i-'));
/* MCP 子进程写自己的临时目录：否则保存探测记录会污染面板断言 */
const MCP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-i-mcp-'));
process.env.FUPAN_DATA_DIR = DATA_DIR;

const storage = require('../server/storage.js').open(DATA_DIR);
storage.writeDelivery({ id: '2026-01-20_aaaaaaaaaaaaaaaa', date: '2026-01-20', hash: 'aaaaaaaaaaaaaaaa', title: '一月', summary: '一月的一句话', stages: { what: 'w' }, created_at: '2026-01-20T10:00:00.000Z' });
storage.writeDelivery({ id: '2026-02-03_bbbbbbbbbbbbbbbb', date: '2026-02-03', hash: 'bbbbbbbbbbbbbbbb', title: '二月', summary: '二月的一句话', stages: { what: 'w' }, created_at: '2026-02-03T10:00:00.000Z' });

let pass = 0;
function ok(cond, name) { if (cond) { pass++; return; } console.error('SEAM I FAIL: ' + name); process.exitCode = 1; }

/* ---- 一、MCP 子进程：畸形输入不致命，未知参数不静默 ---- */
async function mcpPart() {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'mcp-server.js')], {
    env: Object.assign({}, process.env, { FUPAN_DATA_DIR: MCP_DIR, DSH_SESSION_ID: 'session-seam-i' }),
    stdio: ['pipe', 'pipe', 'inherit']
  });
  let seq = 0;
  const pending = new Map();
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      const settle = pending.get(msg.id);
      if (settle) { pending.delete(msg.id); settle(msg); }
    }
  });
  function call(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, (msg) => (msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)));
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\n');
    });
  }

  const init = await call('initialize', { protocolVersion: '2025-06-18' });
  ok(init.serverInfo.version === PKG.version, 'initialize 报的版本 = package.json 版本（不再是写死的 0.0.0）');

  /* 畸形行：不是 JSON、是 JSON 但没有 method、通知不该回包 */
  child.stdin.write('{this is not json\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const ping = await call('ping');
  ok(ping && typeof ping === 'object', '喂过畸形行之后 ping 仍然有回包（进程没死）');

  const tools = await call('tools/list');
  ok((tools.tools || []).some((t) => t.name === 'reject_report') && (tools.tools || []).some((t) => t.name === 'list_pending') && (tools.tools || []).some((t) => t.name === 'record_skip') && (tools.tools || []).length === 5, 'tools/list 五个工具都在');

  const saved = await call('tools/call', { name: 'save_report', arguments: { title: '未知参数探测', summary: '探测', stages: { what: 'w' }, provenance: 'seam-i', pivotty: 'typo' } });
  const savedBody = JSON.parse(saved.content[0].text);
  ok(savedBody.ok === true, '带未知参数也照常保存（不因为参数名写错就拒绝存档）');
  ok(Array.isArray(savedBody.warnings) && savedBody.warnings.join(' ').indexOf('未知参数') >= 0, '未知参数会明说：不可能再「传了、回 ok、其实被丢掉」');
  ok(savedBody.warnings.join(' ').indexOf(PKG.version) >= 0, '未知参数告警里带上服务端版本（好判断是不是没重启）');
  ok(savedBody.server_version === PKG.version, '保存响应回带 server_version');
  ok(savedBody.schema_version === 2, '保存响应回带 schema_version');
  const badSave = await call('tools/call', { name: 'save_report', arguments: { title: '', summary: 'x' } });
  ok(badSave.isError === true && badSave.code === 'VALIDATION', '工具错误带稳定 code（校验失败 = VALIDATION），测试不必绑中文文案');
  const badReject = await call('tools/call', { name: 'reject_report', arguments: { id: 'nope_123', reason: '格式不对' } });
  ok(badReject.code === 'ID_FORMAT', 'id 格式错误有独立 code（ID_FORMAT，与 ID_NOT_FOUND 区分）');

  child.stdin.end();
  await new Promise((r) => child.on('exit', r));
}

/* ---- 二、面板宿主：缺省可见全部历史 + 自检 + 拒绝非本机 ---- */
async function hostPart() {
  const host = await import(pathToFileURL(path.join(__dirname, '..', 'lib', 'host.mjs')).href);
  let handler = null;
  const ctx = {
    effect(fn) { fn(); },
    webServer: { register(opts) { handler = opts.handler; } }
  };
  host.apply(ctx);
  ok(typeof handler === 'function', '宿主注册了面板 handler');

  function get(url, opts) {
    const o = opts || {};
    return new Promise((resolve) => {
      const res = {
        code: 0,
        writeHead(code) { this.code = code; },
        end(body) { let parsed = null; try { parsed = JSON.parse(body); } catch { parsed = body; } resolve({ code: this.code, body: parsed }); }
      };
      const req = { method: o.method || 'GET', url, headers: o.headers || {}, socket: { remoteAddress: o.remote || '127.0.0.1' } };
      Promise.resolve(handler(req, res)).catch((e) => resolve({ code: 500, body: { ok: false, error: String(e && e.message) } }));
    });
  }

  const noSince = await get('/fupan-panel/reports');
  ok(noSince.code === 200 && noSince.body.count === 2, '缺省不带 since 时看得到全部交付（旧行为是近 6 小时，等于空白）');
  ok(noSince.body.truncated === false && noSince.body.total === 2, '没被 500 条上限截断时 truncated 明确为 false');
  ok((noSince.body.view_model.days || []).length === 2, '两个月的交付都进视图模型');

  const future = await get('/fupan-panel/reports?since=' + encodeURIComponent(new Date(Date.now() + 86400000).toISOString()));
  ok(future.body.count === 0, '传入未来时间点时确实按时间窗过滤（时间窗成为显式参数而不是隐式默认）');

  const health = await get('/fupan-panel/health');
  ok(health.body.ok === true && health.body.version === PKG.version && health.body.schema === 2, '/health 回版本与数据契约版本');
  ok(health.body.reports === 2 && health.body.days === 2, '/health 回交付份数与天数（一条命令判断插件通不通）');
  ok(health.body.dataDir === DATA_DIR && typeof health.body.node === 'string', '/health 回数据目录与 node 版本（可移植性排查用）');

  const remote = await get('/fupan-panel/health', { remote: '10.0.0.5' });
  ok(remote.code === 403, '非本机地址一律 403');
  const cross = await get('/fupan-panel/health', { headers: { origin: 'http://evil.example', host: '127.0.0.1' } });
  ok(cross.code === 403, '跨源请求 403');
  const unknown = await get('/fupan-panel/nope');
  ok(unknown.code === 404, '未知接口 404');
}

(async () => {
  await mcpPart();
  await hostPart();
  console.log('SEAM I: ' + pass + ' PASS');
})().catch((e) => { console.error('SEAM I FAIL:', e && e.message); process.exitCode = 1; });
