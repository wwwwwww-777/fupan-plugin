// fupan-plugin — browser half: 复盘 panel.
// Hand-written lazy-CJS bundle protocol (window.__ModuleLoader__.load),
// no build step. A button in the conversation session header opens a
// self-rendered slide-over panel that polls the host half's loopback API.
window.__ModuleLoader__.load({
  id: 'fupan-plugin',
  factory: function (require) {
    var module = { exports: {} };
    var exports = module.exports;

    var react = require('react');
    var h = react.createElement;
    var useState = react.useState;
    var useEffect = react.useEffect;
    var useRef = react.useRef;

    var API_PREFIX = '/fupan-panel';
    var POLL_MS = 2500;
    var DEFAULT_WINDOW_MS = 6 * 3600 * 1000;

    var STAGE_ORDER = ['what', 'how', 'why', 'verify'];
    var STAGE_LABELS = {
      what: '是什么', how: '怎么工作', why: '为什么这样设计', verify: '怎么验证'
    };
    var LEGACY_STAGE_LABELS = {
      understanding: '理解', investigation: '侦查', options: '方案生成', decision: '决策',
      execution: '执行', iterations: '试错与转折', verification: '验证', delivery: '交付'
    };
    function stageLabel(k) { return STAGE_LABELS[k] || LEGACY_STAGE_LABELS[k] || k; }

    function pad2(n) { return (n < 10 ? '0' : '') + n; }
    function hhmm(iso) {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    }

    function sinceKey(sessionId) { return 'fupan_since_' + sessionId; }
    function loadSince(sessionId) {
      try {
        var v = window.localStorage.getItem(sinceKey(sessionId));
        if (v) { var t = parseInt(v, 10); if (Number.isFinite(t)) return t; }
      } catch (e) { /* localStorage unavailable */ }
      var firstOpen = Date.now() - DEFAULT_WINDOW_MS; // 首开回看 6 小时：之前保存的交付也能看到，而不是只等未来的
      saveSince(sessionId, firstOpen);
      return firstOpen;
    }
    function saveSince(sessionId, t) {
      try { window.localStorage.setItem(sinceKey(sessionId), String(t)); } catch (e) { /* ignore */ }
    }

    // 会话身份解析：props 优先；没有则从 URL 或 DOM 上找 session- 开头的标识
    function resolveSession(propsSessionId) {
      var sid = '';
      if (propsSessionId) {
        var s = String(propsSessionId);
        if (s && s !== 'default') sid = s;
      }
      if (sid) return { id: sid, from: 'props' };
      try {
        var hay = String(window.location.pathname || '') + String(window.location.hash || '') + String(window.location.search || '');
        var m = hay.match(/session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
        if (m) return { id: m[0], from: 'url' };
      } catch (e) { /* ignore */ }
      try {
        var el = document.querySelector('[data-session-id]');
        var v = el ? String(el.getAttribute('data-session-id') || '') : '';
        if (/^session-[0-9a-f-]{20,}/i.test(v)) return { id: v, from: 'dom' };
      } catch (e) { /* ignore */ }
      return { id: 'default', from: 'none' };
    }

    function fetchReports(sinceMs, sessionId) {
      var q = '?since=' + encodeURIComponent(new Date(sinceMs).toISOString());
      if (sessionId && sessionId !== 'default') q += '&session=' + encodeURIComponent(sessionId);
      return fetch(API_PREFIX + '/reports' + q).then(function (response) {
        return response.json().catch(function () { return {}; }).then(function (payload) {
          if (!response.ok) throw new Error(payload.error || ('HTTP ' + response.status));
          return payload;
        });
      });
    }

    function Chip(props) {
      return h('span', { style: { display: 'inline-block', padding: '1px 7px', marginRight: 4, borderRadius: 9, fontSize: 11, lineHeight: '16px', background: '#eef1f6', color: '#4b5563' } }, props.children);
    }

    function ReportItem(props) {
      var item = props.item;
      var r = item.report || {};
      var openState = useState(false);
      var open = openState[0], setOpen = openState[1];
      var stages = [];
      for (var i = 0; i < STAGE_ORDER.length; i++) {
        var k = STAGE_ORDER[i];
        if (r.stages && r.stages[k]) stages.push(k);
      }
      if (r.stages) {
        Object.keys(r.stages).forEach(function (k) {
          if (STAGE_ORDER.indexOf(k) === -1 && r.stages[k]) stages.push(k);
        });
      }
      return h('div', { style: { borderBottom: '1px solid #f0f0f0', padding: '10px 2px' } },
        h('div', {
          onClick: function () { setOpen(!open); },
          style: { cursor: 'pointer', userSelect: 'none' }
        },
          h('div', { style: { fontWeight: 600, fontSize: 13, color: '#1f2937' } }, item.title),
          h('div', { style: { marginTop: 3, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2 } },
            h('span', { style: { fontSize: 11, color: '#9ca3af', marginRight: 6 } }, hhmm(item.time)),
            (item.load_bearing || []).map(function (s) {
              return h(Chip, { key: 'lb' + s }, '承重·' + stageLabel(s));
            }),
            (item.methodology_tags || []).map(function (t) {
              return h(Chip, { key: 'tg' + t }, t);
            })
          )
        ),
        open ? h('div', { style: { marginTop: 8 } },
          stages.map(function (k) {
            return h('div', { key: k, style: { marginBottom: 8 } },
              h('div', { style: { fontSize: 11, color: '#6b7280', marginBottom: 2 } }, stageLabel(k)),
              h('div', { style: { fontSize: 12.5, color: '#374151', whiteSpace: 'pre-wrap', lineHeight: 1.6 } }, r.stages[k])
            );
          }),
          r.provenance ? h('div', { style: { fontSize: 11, color: '#9ca3af', borderTop: '1px dashed #eee', paddingTop: 6 } }, '出处：' + r.provenance) : null
        ) : null
      );
    }

    function FupanPanelBody(props) {
      var sessionId = props.sessionId;
      var sessionSource = props.sessionSource || '?';
      var onClose = props.onClose;
      var sinceRef = useRef(null);
      if (sinceRef.current === null) sinceRef.current = loadSince(sessionId);
      var state = useState({ loading: true, vm: null, error: null, lastAt: 0 });
      var data = state[0], setData = state[1];

      useEffect(function () {
        var alive = true;
        function poll() {
          // 有会话作用域时用宽窗口（30 天）：本对话的交付都该看到，不受本地首开起点限制
          var scoped = sessionId && sessionId !== 'default';
          var sinceMs = scoped ? (Date.now() - 30 * 24 * 3600 * 1000) : sinceRef.current;
          fetchReports(sinceMs, sessionId).then(function (payload) {
            if (!alive) return;
            setData({ loading: false, vm: payload.view_model, error: null, lastAt: Date.now() });
          }).catch(function (err) {
            if (!alive) return;
            setData({ loading: false, vm: null, error: String(err && err.message || err), lastAt: Date.now() });
          });
        }
        poll();
        var timer = window.setInterval(poll, POLL_MS);
        return function () { alive = false; window.clearInterval(timer); };
      }, []);

      var vm = data.vm;
      // 会话作用域：只显示本对话的交付（过滤在浏览器端做——面板知道自己的会话 id）
      if (vm && sessionId && sessionId !== 'default') {
        vm = {
          days: (vm.days || []).map(function (d) {
            return { date: d.date, items: (d.items || []).filter(function (it) { return it.session === sessionId; }) };
          }).filter(function (d) { return d.items.length > 0; }),
          tags: vm.tags
        };
      }
      return h('div', { style: { position: 'fixed', top: 0, right: 0, bottom: 0, width: 400, maxWidth: '92vw', background: '#fff', boxShadow: '-6px 0 24px rgba(0,0,0,0.12)', zIndex: 9999, display: 'flex', flexDirection: 'column', fontFamily: 'system-ui, -apple-system, sans-serif' } },
        h('div', { onClick: onClose, style: { position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.18)', zIndex: -1 } }),
        h('div', { style: { padding: '14px 16px', borderBottom: '1px solid #eee', display: 'flex', alignItems: 'center' } },
          h('div', { style: { fontWeight: 700, fontSize: 15, color: '#111827' } }, '复盘 · 本对话交付'),
          h('div', { style: { marginLeft: 'auto', fontSize: 12, color: '#9ca3af' } },
            data.loading ? '加载中…' : (data.error ? '加载失败' : (vm && vm.days ? String(vm.days.reduce(function (n, d) { return n + d.items.length; }, 0)) + ' 件' : '0 件'))),
          h('button', { onClick: onClose, style: { marginLeft: 12, border: 'none', background: 'none', fontSize: 18, color: '#6b7280', cursor: 'pointer', lineHeight: 1 } }, '×')
        ),
        h('div', { style: { flex: 1, overflowY: 'auto', padding: '8px 16px' } },
          data.error ? h('div', { style: { color: '#dc2626', fontSize: 12.5, padding: '12px 0' } }, String(data.error)) : null,
          !data.error && !data.loading && (!vm || !vm.days || vm.days.length === 0)
            ? h('div', { style: { color: '#9ca3af', fontSize: 12.5, padding: '16px 0' } }, '还没有交付复盘。完成一次交付后，模型会当场保存复盘报告，出现在这里。') : null,
          (vm && vm.days || []).map(function (day) {
            return h('div', { key: day.date },
              h('div', { style: { fontSize: 11, color: '#9ca3af', margin: '10px 0 2px', letterSpacing: 0.5 } }, day.date),
              day.items.map(function (item) { return h(ReportItem, { key: item.id, item: item }); })
            );
          })
        ),
        h('div', { style: { padding: '8px 16px', borderTop: '1px solid #f2f2f2', fontSize: 10.5, color: '#c0c4cc' } },
          'C4 · 会话 ' + String(sessionId).slice(0, 13) + (sessionSource === 'none' ? '（未识别）' : ' · 来源 ' + sessionSource) + ' · 每 2.5 秒刷新')
      );
    }

    function FupanToggle(props) {
      try { console.debug('[fupan] header utilities props:', props); } catch (e) { /* ignore */ }
      var resolved = resolveSession(props && props.sessionId);
      var sessionId = resolved.id;
      var sessionSource = resolved.from;
      var openState = useState(false);
      var open = openState[0], setOpen = openState[1];
      return h(react.Fragment, null,
        h('button', {
          onClick: function () { setOpen(!open); },
          title: '复盘：本对话的交付过程报告',
          style: { border: '1px solid #e5e7eb', background: '#fff', borderRadius: 6, padding: '2px 10px', fontSize: 12.5, color: '#374151', cursor: 'pointer' }
        }, '复盘'),
        open ? h(FupanPanelBody, { sessionId: sessionId, sessionSource: sessionSource, onClose: function () { setOpen(false); } }) : null
      );
    }

    exports.inject = ['slots'];

    exports.apply = function (ctx) {
      var slots = ctx.slots;
      if (slots === undefined) {
        throw new Error('[fupan-plugin] the slots service is unavailable, so the panel cannot be registered');
      }
      ctx.effect(function () {
        return slots.inject('conversation.session.header.utilities', function () {
          return slots.register({
            name: 'conversation.session.header.utilities',
            id: 'fupan-plugin:panel-toggle',
            order: 20,
            registrant: 'fupan-plugin'
          }, FupanToggle);
        });
      }, 'fupan-plugin: session header utilities');
    };

    return module.exports;
  }
});
