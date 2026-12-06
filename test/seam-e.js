'use strict';
/* 缝 E：浏览器半 — 假 ModuleLoader + 假 react/DOM 冒烟。
   覆盖：注册协议、本对话/全部范围切换（请求参数、卡片会话标注、选中态）、
   无会话失败关闭、切全部后恢复加载。曾经抓到过 useRef 误写与子数组/函数组件遍历问题。 */
const assert = require('assert');
let captured = null;
global.window = { __ModuleLoader__: { load: function (def) { captured = def; } } };
let styleEl = null;
global.document = { visibilityState: 'visible', addEventListener: function () {}, removeEventListener: function () {}, getElementById: function (id) { return id === 'fupan-panel-css' ? styleEl : null; }, createElement: function (tag) { return { tagName: tag, style: {}, textContent: '', appendChild: function () {} }; }, head: { appendChild: function (e) { styleEl = e; } } };
global.requestAnimationFrame = function () { return 0; };
global.cancelAnimationFrame = function () {};
let fetchUrls = [];
const VM = { ok: true, count: 1, scope: 'all', view_model: { days: [{ date: '2026-11-26', items: [{ id: 'x1', title: '测试交付', summary: '一句话：这个交付能干什么', time: '2026-11-26T10:00:00Z', session: 'session-abc-def-1234567890', load_bearing: ['why'], methodology_tags: ['回归测试'], report: { title: '测试交付', summary: '一句话：这个交付能干什么', stages: { what: '是什么内容', why: '为什么内容' } } }] }] }, labels: { what: '是什么', why: '为什么这样设计', order: ['what', 'why'] } };
global.fetch = function (url) { fetchUrls.push(url); return Promise.resolve({ ok: true, json: function () { return Promise.resolve(VM); } }); };
function makeFakeReact() {
  const hooks = []; let idx = 0, comp = null, props = null, scheduled = false;
  function render() { idx = 0; return comp(props); }
  function schedule() { if (scheduled) return; scheduled = true; Promise.resolve().then(function () { scheduled = false; render(); }); }
  return {
    react: {
      createElement: function (type, p) { return { type: type, props: p || {}, children: [].slice.call(arguments, 2) }; },
      Fragment: 'FRAG',
      useState: function (init) { const i = idx++; if (!(i in hooks)) hooks[i] = typeof init === 'function' ? init() : init; return [hooks[i], function (v) { hooks[i] = typeof v === 'function' ? v(hooks[i]) : v; schedule(); }]; },
      useEffect: function (fn, deps) { const i = idx++; const prev = hooks[i]; const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some(function (d, j) { return d !== prev.deps[j]; }); if (changed) { if (prev && prev.cleanup) prev.cleanup(); const cleanup = fn(); hooks[i] = { deps: deps, cleanup: cleanup || null }; } },
      useRef: function (init) { const i = idx++; if (!(i in hooks)) hooks[i] = { current: init }; return hooks[i]; }
    },
    mount: function (c, p) { comp = c; props = p; return render(); }, rerender: render
  };
}
function walk(node, fn) {
  if (Array.isArray(node)) { node.forEach(function (ch) { walk(ch, fn); }); return; }
  if (node === null || node === undefined || node === false || node === true) return;
  if (typeof node === 'string' || typeof node === 'number') { fn(node); return; }
  if (typeof node.type === 'function') { walk(node.type(node.props), fn); return; }
  fn(node); (node.children || []).forEach(function (ch) { walk(ch, fn); });
}
function findAll(node, pred) { const out = []; walk(node, function (n) { if (pred(n)) out.push(n); }); return out; }
function textOf(node) { let s = ''; walk(node, function (n) { if (typeof n === 'string') s += n; }); return s; }
(async function () {
const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'client.js'), 'utf8');
eval(src);
assert.ok(captured, 'ModuleLoader.load 未被调用');
async function flush() { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise(function (r) { setTimeout(r, 30); }); for (let i = 0; i < 10; i++) await Promise.resolve(); }
const fr1 = makeFakeReact();
const mod1 = captured.factory(function (_name) { return fr1.react; });
let reg1 = null;
mod1.apply({ slots: { inject: function (s, fn) { reg1 = fn(); }, register: function (o, C) { return { opts: o, Comp: C }; } } });
const Comp = reg1.Comp;
let tree = fr1.mount(Comp, { sessionId: 'session-abc' });
const scopeBtns = function (t) { return findAll(t, function (n) { return n.props && n.props.className === 'fpn-scope-btn'; }); };
assert.strictEqual(scopeBtns(tree).length, 2, '应有两个范围按钮');
findAll(tree, function (n) { return n.props && n.props.className === 'fpn-trigger'; })[0].props.onClick();
await flush();
assert.ok(fetchUrls.some(function (u) { return u.indexOf('session=session-abc') >= 0; }), '本对话模式应带 session 参数: ' + fetchUrls.join(' '));
tree = fr1.rerender();
assert.ok(findAll(tree, function (n) { return n.props && n.props.className === 'fpn-card'; }).length === 1, '本对话模式应显示卡片');
assert.ok(textOf(tree).indexOf('一句话：这个交付能干什么') >= 0, '折叠卡片显示服务端算好的 summary（不在浏览器里截 what）');
findAll(tree, function (n) { return n.props && n.props.className === 'fpn-card-head'; })[0].props.onClick();
await flush();
tree = fr1.rerender();
assert.ok(textOf(tree).indexOf('一句话：这个交付能干什么') >= 0, '展开后仍先给一句话结论');
assert.ok(findAll(tree, function (n) { return n.props && n.props.className === 'fpn-stage'; }).length === 2, '展开显示四问分段');
scopeBtns(tree)[1].props.onClick();
await flush();
assert.ok(fetchUrls.some(function (u) { return u.indexOf('session=') < 0; }), '全部模式不应带 session 参数');
tree = fr1.rerender();
assert.ok(findAll(tree, function (n) { return n.props && n.props.className === 'fpn-sess'; }).length >= 1, '全部模式卡片应显示来源会话标注');
assert.strictEqual(findAll(tree, function (n) { return n.props && n.props.className === 'fpn-scope-btn'; })[1].props['data-on'], 'true', '全部按钮应为选中态');
fetchUrls = [];
const fr2 = makeFakeReact();
const mod2 = captured.factory(function (_name) { return fr2.react; });
let reg2 = null;
mod2.apply({ slots: { inject: function (s, fn) { reg2 = fn(); }, register: function (o, C) { return { opts: o, Comp: C }; } } });
let tree2 = fr2.mount(reg2.Comp, { sessionId: null });
assert.ok(textOf(tree2).indexOf('无法识别当前会话') >= 0, '无会话应显示失败关闭态');
findAll(tree2, function (n) { return n.props && n.props.className === 'fpn-trigger'; })[0].props.onClick();
await flush();
tree2 = fr2.rerender();
scopeBtns(tree2)[1].props.onClick();
await flush();
assert.ok(fetchUrls.length >= 1 && fetchUrls[0].indexOf('session=') < 0, '无会话 + 全部：应无 session 参数发请求');
tree2 = fr2.rerender();
assert.ok(textOf(tree2).indexOf('无法识别当前会话') < 0, '切到全部后不应再显示无会话态');
assert.ok(textOf(tree2).indexOf('测试交付') >= 0, '应显示卡片内容');
/* v0.6.1：宿主半可能还是旧代码（面板 API 要重启 dsh web 才换），此时 item 上没有 summary。
   浏览器半自己按服务端 summaryOf() 的顺序兜底：summary → 首个有值段首句。 */
const VM_OLD = { ok: true, count: 1, scope: 'all', view_model: { days: [{ date: '2026-11-26', items: [{ id: 'x2', title: '旧宿主交付', time: '2026-11-26T11:00:00Z', session: 'session-abc-def-1234567890', load_bearing: ['what'], methodology_tags: [], report: { title: '旧宿主交付', stages: { what: '这是第一句。这是第二句，本来会被截成半句。', why: '为什么不选别的。' } } }] }] }, labels: { what: '是什么', why: '为什么这样设计', order: ['what', 'why'] } };
global.fetch = function (url) { fetchUrls.push(url); return Promise.resolve({ ok: true, json: function () { return Promise.resolve(VM_OLD); } }); };
fetchUrls = [];
const fr3 = makeFakeReact();
const mod3 = captured.factory(function (_name) { return fr3.react; });
let reg3 = null;
mod3.apply({ slots: { inject: function (s, fn) { reg3 = fn(); }, register: function (o, C) { return { opts: o, Comp: C }; } } });
let tree3 = fr3.mount(reg3.Comp, { sessionId: 'session-abc' });
findAll(tree3, function (n) { return n.props && n.props.className === 'fpn-trigger'; })[0].props.onClick();
await flush();
tree3 = fr3.rerender();
assert.ok(textOf(tree3).indexOf('这是第一句') >= 0, '旧宿主（item 无 summary）时，卡片显示 what 的首句');
assert.ok(textOf(tree3).indexOf('第二句') < 0, '兜底只取首句，不再把整段 what 塞进折叠态');
/* 旧宿主 + v0.6 报告：item 无 summary，但 report.summary 有——应优先显示作者写的那句。 */
const VM_MID = { ok: true, count: 1, scope: 'all', view_model: { days: [{ date: '2026-11-26', items: [{ id: 'x3', title: '半旧交付', time: '2026-11-26T12:00:00Z', session: 'session-abc-def-1234567890', load_bearing: ['what'], methodology_tags: [], report: { title: '半旧交付', summary: '作者写的那句结论', stages: { what: '是什么内容。第二句。', why: '为什么内容。' } } }] }] }, labels: { what: '是什么', why: '为什么这样设计', order: ['what', 'why'] } };
global.fetch = function (url) { fetchUrls.push(url); return Promise.resolve({ ok: true, json: function () { return Promise.resolve(VM_MID); } }); };
const fr4 = makeFakeReact();
const mod4 = captured.factory(function (_name) { return fr4.react; });
let reg4 = null;
mod4.apply({ slots: { inject: function (s, fn) { reg4 = fn(); }, register: function (o, C) { return { opts: o, Comp: C }; } } });
let tree4 = fr4.mount(reg4.Comp, { sessionId: 'session-abc' });
findAll(tree4, function (n) { return n.props && n.props.className === 'fpn-trigger'; })[0].props.onClick();
await flush();
tree4 = fr4.rerender();
assert.ok(textOf(tree4).indexOf('作者写的那句结论') >= 0, '旧宿主 + v0.6 报告：显示报告自带的 summary');
console.log('SEAM E: 15 PASS');
})().then(function () { process.exit(0); }).catch(function (e) { console.error('SMOKE FAIL:', e.message); process.exit(1); });