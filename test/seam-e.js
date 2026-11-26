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
const VM = { ok: true, count: 1, scope: 'all', view_model: { days: [{ date: '2026-11-26', items: [{ id: 'x1', title: '测试交付', time: '2026-11-26T10:00:00Z', session: 'session-abc-def-1234567890', load_bearing: ['why'], methodology_tags: ['回归测试'], report: { title: '测试交付', stages: { what: '是什么内容', why: '为什么内容' } } }] }] }, labels: { what: '是什么', why: '为什么这样设计', order: ['what', 'why'] } };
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
const mod1 = captured.factory(function (name) { return fr1.react; });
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
scopeBtns(tree)[1].props.onClick();
await flush();
assert.ok(fetchUrls.some(function (u) { return u.indexOf('session=') < 0; }), '全部模式不应带 session 参数');
tree = fr1.rerender();
assert.ok(findAll(tree, function (n) { return n.props && n.props.className === 'fpn-sess'; }).length >= 1, '全部模式卡片应显示来源会话标注');
assert.strictEqual(findAll(tree, function (n) { return n.props && n.props.className === 'fpn-scope-btn'; })[1].props['data-on'], 'true', '全部按钮应为选中态');
fetchUrls = [];
const fr2 = makeFakeReact();
const mod2 = captured.factory(function (name) { return fr2.react; });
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
console.log('SEAM E: 8 PASS');
})().then(function () { process.exit(0); }).catch(function (e) { console.error('SMOKE FAIL:', e.message); process.exit(1); });