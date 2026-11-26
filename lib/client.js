// fupan-plugin — browser half: 复盘 panel (v0.5 rewrite)
// Hand-written lazy-CJS bundle protocol (window.__ModuleLoader__.load), no build step.
// A button in the conversation session header opens a slide-over panel fed by the
// host half's loopback API (/fupan-panel). Theme via --dsw-* design tokens.
//
// 本版修正（相对 v0.4）：
// - 面板与遮罩改为兄弟节点，遮罩不再用负 z-index（旧写法把蒙层画在面板白底上，整块发灰）；
// - 全部颜色改走 --dsw-* 主题 token（带浅色回退），深色主题自动跟随；
// - 轮询 5s 且仅前台可见时请求，出错指数退避至 30s；
// - 会话识别失败改为「失败关闭」：不再退回 default 把全部会话的交付当本对话展示；
// - 删掉 console.debug、页脚调试串、死代码（localStorage since、DOM data-session-id 解析）；
// - 交付卡片默认折叠显示摘要，点击展开四问全文，支持复制 Markdown；
// - 新增「本对话 / 全部」范围切换：空对话不再是死胡同，全部模式下卡片标注来源会话。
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

    var API_BASE = '/fupan-panel';
    var POLL_MS = 5000;
    var MAX_BACKOFF_MS = 30000;
    var WINDOW_MS = 365 * 24 * 3600 * 1000;
    var STYLE_ID = 'fupan-panel-css';

    // 标签回退表：正常情况下宿主半会在 /reports 响应里下发同一份（server/view-model.js 是唯一来源）
    var FALLBACK_LABELS = {
      what: '是什么', how: '怎么工作', why: '为什么这样设计', verify: '怎么验证',
      understanding: '理解', investigation: '侦查', options: '方案生成', decision: '决策',
      execution: '执行', iterations: '试错与转折', verification: '验证', delivery: '交付'
    };
    var FALLBACK_ORDER = ['what', 'how', 'why', 'verify'];

    var CSS = [
      '.fpn-scrim{position:fixed;inset:0;background:var(--dsw-alias-bg-mask-1,rgba(15,23,42,.4));z-index:9998;opacity:0;transition:opacity .18s ease;visibility:hidden}',
      '.fpn-scrim[data-open="true"]{opacity:1;visibility:visible}',
      '.fpn-panel{position:fixed;top:0;right:0;height:100vh;width:420px;max-width:92vw;box-sizing:border-box;display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1f2937);border-left:.5px solid var(--dsw-alias-border-l2,#e5e7eb);box-shadow:var(--dsw-elevation-panel,0 12px 40px rgba(15,23,42,.2));z-index:9999;font-family:var(--dsw-font-family,-apple-system,Segoe UI,PingFang SC,Microsoft YaHei,sans-serif);font-size:13px;line-height:1.5;transform:translateX(100%);transition:transform .22s ease,visibility .22s;visibility:hidden}',
      '.fpn-panel[data-open="true"]{transform:none;visibility:visible}',
      '.fpn-trigger{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 9px;border-radius:var(--dsw-radius-md,8px);border:.5px solid var(--dsw-alias-border-l2,#e5e7eb);background:transparent;color:var(--dsw-alias-label-secondary,#4b5563);font-size:12px;font-family:inherit;line-height:1;cursor:pointer;transition:background .15s,color .15s,border-color .15s;white-space:nowrap}',
      '.fpn-trigger:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.05));color:var(--dsw-alias-label-primary,#1f2937)}',
      '.fpn-trigger:focus-visible,.fpn-iconbtn:focus-visible,.fpn-card-head:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#2563eb);outline-offset:1px}',
      '.fpn-iconbtn{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border:none;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary,#6b7280);cursor:pointer;transition:background .15s,color .15s;flex:0 0 auto}',
      '.fpn-iconbtn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.06));color:var(--dsw-alias-label-primary,#1f2937)}',
      '.fpn-head{display:flex;align-items:center;gap:8px;padding:12px 12px 12px 16px;border-bottom:.5px solid var(--dsw-alias-separator-primary,#eef0f3);flex:0 0 auto}',
      '.fpn-title{font-size:14px;font-weight:600;letter-spacing:.01em}',
      '.fpn-pill{font-size:11px;font-weight:400;color:var(--dsw-alias-label-tertiary,#9ca3af);padding:2px 8px;border-radius:999px;background:var(--dsw-alias-fill-l2,rgba(15,23,42,.05))}',
      '.fpn-scope{display:inline-flex;align-items:center;gap:2px;padding:2px;border-radius:999px;background:var(--dsw-alias-fill-l2,rgba(15,23,42,.05));border:.5px solid var(--dsw-alias-border-l1,#eef0f3)}',
      '.fpn-scope-btn{border:none;background:transparent;color:var(--dsw-alias-label-tertiary,#9ca3af);font-size:11px;font-family:inherit;line-height:1;padding:3px 10px;border-radius:999px;cursor:pointer;transition:background .15s,color .15s;white-space:nowrap}',
      '.fpn-scope-btn:hover{color:var(--dsw-alias-label-primary,#1f2937)}',
      '.fpn-scope-btn[data-on="true"]{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1f2937);box-shadow:var(--dsw-elevation-soft,0 1px 3px rgba(15,23,42,.12));font-weight:550}',
      '.fpn-scope-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#2563eb);outline-offset:1px}',
      '.fpn-sess{font-size:10px;color:var(--dsw-alias-label-quaternary,#c0c4cc);font-variant-numeric:tabular-nums;flex:0 0 auto;padding-top:3px}',
      '.fpn-spacer{flex:1 1 auto}',
      '.fpn-body{flex:1 1 auto;overflow-y:auto;overscroll-behavior:contain;padding:0 0 12px}',
      '.fpn-day{position:sticky;top:0;z-index:1;display:flex;align-items:baseline;gap:8px;padding:10px 16px 5px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-tertiary,#9ca3af);font-size:11px;letter-spacing:.05em}',
      '.fpn-day-count{font-size:10px;color:var(--dsw-alias-label-quaternary,#c0c4cc)}',
      '.fpn-card{margin:2px 12px 10px;border-radius:var(--dsw-radius-lg,10px);border:.5px solid var(--dsw-alias-border-l1,#eef0f3);background:var(--dsw-alias-bg-layer-2,#fafbfc);overflow:hidden;transition:border-color .15s}',
      '.fpn-card:hover{border-color:var(--dsw-alias-border-l3,#d8dce2)}',
      '.fpn-card-head{display:flex;gap:8px;align-items:flex-start;width:100%;box-sizing:border-box;padding:10px 10px 8px 12px;background:transparent;border:none;font-family:inherit;font-size:13px;color:inherit;text-align:left;cursor:pointer}',
      '.fpn-time{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary,#9ca3af);font-size:11px;padding-top:2px;flex:0 0 auto}',
      '.fpn-card-title{flex:1 1 auto;font-weight:550;line-height:1.45;word-break:break-word}',
      '.fpn-chev{flex:0 0 auto;color:var(--dsw-alias-label-quaternary,#c0c4cc);margin-top:3px;transition:transform .18s ease}',
      '.fpn-card[data-open="true"] .fpn-chev{transform:rotate(90deg)}',
      '.fpn-tags{display:flex;flex-wrap:wrap;gap:4px;padding:0 12px 9px}',
      '.fpn-tag{font-size:10px;line-height:1;padding:3px 7px;border-radius:999px;background:var(--dsw-alias-fill-l2,rgba(15,23,42,.05));color:var(--dsw-alias-label-secondary,#4b5563)}',
      '.fpn-tag-lb{background:transparent;border:.5px solid var(--dsw-alias-border-l3,#d1d5db);color:var(--dsw-alias-label-tertiary,#6b7280);font-weight:500}',
      '.fpn-sum{padding:0 12px 10px;color:var(--dsw-alias-label-secondary,#4b5563);font-size:12px;line-height:1.6;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}',
      '.fpn-stages{padding:2px 12px 4px;border-top:.5px solid var(--dsw-alias-separator-primary,#eef0f3)}',
      '.fpn-stage{padding:8px 0}',
      '.fpn-stage + .fpn-stage{border-top:.5px solid var(--dsw-alias-separator-primary,#eef0f3)}',
      '.fpn-stage-label{font-size:11px;font-weight:600;color:var(--dsw-alias-label-tertiary,#9ca3af);margin-bottom:2px;letter-spacing:.02em}',
      '.fpn-stage-text{line-height:1.65;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-secondary,#374151);font-size:12.5px}',
      '.fpn-card-foot{display:flex;justify-content:flex-end;padding:2px 8px 8px}',
      '.fpn-copy{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border:.5px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-tertiary,#6b7280);font-size:11px;font-family:inherit;cursor:pointer;transition:color .15s,border-color .15s}',
      '.fpn-copy:hover{color:var(--dsw-alias-label-primary,#1f2937);border-color:var(--dsw-alias-border-l3,#d1d5db)}',
      '.fpn-copy[data-done="true"]{color:var(--dsw-alias-state-success-primary,#16a34a);border-color:var(--dsw-alias-state-success-primary,#16a34a)}',
      '.fpn-skel{margin:2px 12px 10px;height:76px;border-radius:var(--dsw-radius-lg,10px);background:linear-gradient(90deg,var(--dsw-alias-bg-skeleton,#f1f2f4) 25%,var(--dsw-alias-fill-l1,#f7f8fa) 37%,var(--dsw-alias-bg-skeleton,#f1f2f4) 63%);background-size:400% 100%;animation:fpn-shimmer 1.4s ease infinite}',
      '@keyframes fpn-shimmer{0%{background-position:100% 50%}100%{background-position:0 50%}}',
      '.fpn-note{display:flex;flex-direction:column;align-items:center;gap:10px;padding:64px 24px;text-align:center;color:var(--dsw-alias-label-tertiary,#9ca3af)}',
      '.fpn-note-icon{width:36px;height:36px;border-radius:999px;border:1px dashed var(--dsw-alias-border-l3,#d1d5db);display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-quaternary,#c0c4cc)}',
      '.fpn-note-title{font-size:13px;font-weight:550;color:var(--dsw-alias-label-secondary,#6b7280)}',
      '.fpn-note-sub{font-size:12px;line-height:1.7;max-width:280px}',
      '.fpn-retry{margin-top:4px;height:28px;padding:0 14px;border:none;border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-brand-primary,#2563eb);color:#fff;font-size:12px;font-family:inherit;cursor:pointer}',
      '.fpn-retry:hover{filter:brightness(1.06)}',
      '.fpn-foot{flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:7px 12px 7px 16px;border-top:.5px solid var(--dsw-alias-separator-primary,#eef0f3);font-size:11px;color:var(--dsw-alias-label-tertiary,#9ca3af)}',
      '.fpn-foot-warn{color:var(--dsw-alias-state-error-primary,#dc2626)}',
      '.fpn-spin{animation:fpn-rot 1s linear infinite}',
      '@keyframes fpn-rot{to{transform:rotate(360deg)}}',
      '@media (max-width:520px){.fpn-panel{width:100vw;max-width:100vw}}',
      '@media (prefers-reduced-motion:reduce){.fpn-panel,.fpn-scrim,.fpn-chev{transition:none}.fpn-skel{animation:none}.fpn-spin{animation:none}}'
    ].join('\n');

    function ensureStyle() {
      if (document.getElementById(STYLE_ID)) return;
      var el = document.createElement('style');
      el.id = STYLE_ID;
      el.textContent = CSS;
      document.head.appendChild(el);
    }

    function pad2(n) { return (n < 10 ? '0' : '') + n; }
    function fmtTime(iso) {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    }
    function fmtClock(ts) {
      var d = new Date(ts);
      return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    }
    function fmtDay(dateStr) {
      if (!dateStr) return '未知日期';
      var d = new Date(dateStr + 'T00:00:00');
      if (isNaN(d.getTime())) return String(dateStr);
      var today = new Date();
      today.setHours(0, 0, 0, 0);
      var diff = Math.round((today.getTime() - d.getTime()) / 86400000);
      if (diff === 0) return '今天';
      if (diff === 1) return '昨天';
      return (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日';
    }
    function shortSess(s) { var v = String(s || ''); return v.length > 15 ? v.slice(0, 15) + '…' : v; }
    function excerpt(text, maxChars) {
      var s = String(text || '').replace(/\s+/g, ' ').trim();
      return s.length > maxChars ? s.slice(0, maxChars) + '…' : s;
    }
    function labelOf(key, labels) {
      return (labels && labels[key]) || FALLBACK_LABELS[key] || String(key);
    }
    function orderedKeys(stages, labels) {
      var src = stages || {};
      var order = (labels && Array.isArray(labels.order)) ? labels.order : FALLBACK_ORDER;
      var keys = [];
      var seen = {};
      for (var i = 0; i < order.length; i++) {
        if (src[order[i]]) { keys.push(order[i]); seen[order[i]] = true; }
      }
      for (var k in src) {
        if (!seen[k] && src[k]) keys.push(k);
      }
      return keys;
    }
    function reportMarkdown(r, labels) {
      var lines = ['# ' + r.title];
      if (r.created_at) lines.push('- 时间：' + r.created_at);
      var lb = (r.load_bearing || []).map(function (k) { return labelOf(k, labels); });
      if (lb.length) lines.push('- 承重：' + lb.join('、'));
      if (r.methodology_tags && r.methodology_tags.length) lines.push('- 标签：' + r.methodology_tags.join('、'));
      var keys = orderedKeys(r.stages, labels);
      for (var i = 0; i < keys.length; i++) {
        lines.push('', '**' + labelOf(keys[i], labels) + '**', String(r.stages[keys[i]] || '').trim());
      }
      return lines.join('\n');
    }
    function copyText(text) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text);
      }
      return new Promise(function (resolve, reject) {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand('copy') ? resolve(undefined) : reject(new Error('copy failed'));
        } catch (e) { reject(e); } finally { document.body.removeChild(ta); }
      });
    }
    function msgOf(err) {
      var s = (err && err.message) ? err.message : String(err);
      return s === 'Failed to fetch' ? '网络请求失败' : s;
    }

    // ---- 内联图标（stroke 用 currentColor，跟随主题文本色）----
    function IconLogo(p) {
      return h('svg', Object.assign({ viewBox: '0 0 16 16', width: 13, height: 13, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }, p),
        h('path', { d: 'M8 2.6a5.4 5.4 0 1 1-5.1 7.2' }),
        h('path', { d: 'M2.4 7.6 1.7 9.9l2.3-.6' }),
        h('path', { d: 'M8 5.2V8l2 1.2' }));
    }
    function IconClose(p) {
      return h('svg', Object.assign({ viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }, p),
        h('path', { d: 'm4 4 8 8M12 4l-8 8' }));
    }
    function IconRefresh(p) {
      return h('svg', Object.assign({ viewBox: '0 0 16 16', width: 13, height: 13, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }, p),
        h('path', { d: 'M13.2 8a5.2 5.2 0 1 1-1.6-3.8' }),
        h('path', { d: 'M13.4 1.9v2.7h-2.7' }));
    }
    function IconCopy(p) {
      return h('svg', Object.assign({ viewBox: '0 0 16 16', width: 12, height: 12, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round' }, p),
        h('rect', { x: 5.5, y: 5.5, width: 8, height: 8, rx: 1.5 }),
        h('path', { d: 'M10.5 3.5a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3.5v5A1.5 1.5 0 0 0 4 10' }));
    }
    function IconChevron(p) {
      return h('svg', Object.assign({ viewBox: '0 0 16 16', width: 12, height: 12, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }, p),
        h('path', { d: 'm6 4 4 4-4 4' }));
    }
    function IconNote(p) {
      return h('svg', Object.assign({ viewBox: '0 0 16 16', width: 16, height: 16, fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round' }, p),
        h('path', { d: 'M4 2.5h8a1 1 0 0 1 1 1v10l-2.3-1.6L8.4 13.5 6 11.9l-3 1.6v-10a1 1 0 0 1 1-1z' }));
    }

    // ---- 单张交付卡片 ----
    function ReportCard(props) {
      var item = props.item;
      var labels = props.labels;
      var expanded = props.expanded;
      var copied = props.copied;
      var r = item.report || {};
      var keys = orderedKeys(r.stages, labels);
      var summary = r.stages ? (r.stages.what || r.stages[keys[0]] || '') : '';

      var tags = [];
      (item.load_bearing || []).forEach(function (k) {
        tags.push(h('span', { className: 'fpn-tag fpn-tag-lb', key: 'lb-' + k }, labelOf(k, labels)));
      });
      (item.methodology_tags || []).forEach(function (t, i) {
        tags.push(h('span', { className: 'fpn-tag', key: 't' + i }, t));
      });

      return h('div', { className: 'fpn-card', 'data-open': expanded ? 'true' : 'false' },
        h('button', {
          className: 'fpn-card-head', type: 'button',
          'aria-expanded': expanded ? 'true' : 'false',
          onClick: props.onToggle
        },
          h('span', { className: 'fpn-time' }, fmtTime(item.time)),
          props.showSession && item.session ? h('span', { className: 'fpn-sess', title: item.session }, shortSess(item.session)) : null,
          h('span', { className: 'fpn-card-title' }, item.title),
          h('span', { className: 'fpn-chev' }, h(IconChevron, null))),
        tags.length ? h('div', { className: 'fpn-tags' }, tags) : null,
        expanded
          ? h('div', { className: 'fpn-stages' },
              keys.length
                ? keys.map(function (k) {
                    return h('div', { className: 'fpn-stage', key: k },
                      h('div', { className: 'fpn-stage-label' }, labelOf(k, labels)),
                      h('div', { className: 'fpn-stage-text' }, String(r.stages[k] || '').trim()));
                  })
                : h('div', { className: 'fpn-stage-text' }, '（这份报告没有填写四问内容）'),
              h('div', { className: 'fpn-card-foot' },
                h('button', {
                  className: 'fpn-copy', type: 'button', 'data-done': copied ? 'true' : 'false',
                  onClick: props.onCopy
                }, h(IconCopy, null), copied ? '已复制' : '复制 Markdown')))
          : (summary ? h('div', { className: 'fpn-sum' }, excerpt(summary, 120)) : null));
    }

    // ---- 面板主体（触发按钮 + 遮罩 + 滑出面板）----
    function FupanPanel(props) {
      var sessionId = props.sessionId;

      var openState = useState(false);
      var open = openState[0];
      var setOpen = openState[1];

      var statusState = useState('loading'); // loading | ready | error
      var status = statusState[0];
      var setStatus = statusState[1];

      var vmState = useState(null);
      var vm = vmState[0];
      var setVm = vmState[1];

      var labelsState = useState(null);
      var labels = labelsState[0];
      var setLabels = labelsState[1];

      var skippedState = useState(0);
      var skipped = skippedState[0];
      var setSkipped = skippedState[1];

      var countState = useState(0);
      var count = countState[0];
      var setCount = countState[1];

      var errState = useState('');
      var error = errState[0];
      var setError = errState[1];

      var expandedState = useState({});
      var expanded = expandedState[0];
      var setExpanded = expandedState[1];

      var copiedState = useState(null);
      var copiedId = copiedState[0];
      var setCopiedId = copiedState[1];

      var updatedState = useState(0);
      var lastUpdate = updatedState[0];
      var setLastUpdate = updatedState[1];

      var refreshState = useState(0);
      var refreshKey = refreshState[0];
      var bumpRefresh = refreshState[1];

      var scopeState = useState('session'); // 'session'（本对话）| 'all'（全部会话）
      var scope = scopeState[0];
      var setScope = scopeState[1];

      var closeRef = useRef(null);

      var effectiveStatus = (!sessionId && scope === 'session') ? 'nosession' : status;

      // Esc 关闭 + 打开时把焦点移进面板
      useEffect(function () {
        if (!open) return undefined;
        function onKey(e) { if (e.key === 'Escape') setOpen(false); }
        document.addEventListener('keydown', onKey);
        var raf = requestAnimationFrame(function () {
          if (closeRef.current && closeRef.current.focus) closeRef.current.focus();
        });
        return function () {
          document.removeEventListener('keydown', onKey);
          cancelAnimationFrame(raf);
        };
      }, [open]);

      // 数据轮询：仅在面板打开且页面可见时请求；失败指数退避
      useEffect(function () {
        if (!open) return undefined;
        if (!sessionId && scope === 'session') return undefined;
        var cancelled = false;
        var failures = 0;
        var timer = null;
        var ctrl = null;
        var ticking = false;

        function schedule(delay) {
          if (timer) clearTimeout(timer);
          timer = setTimeout(tick, delay);
        }
        function tick() {
          if (cancelled || ticking) return;
          if (document.visibilityState !== 'visible') { schedule(POLL_MS); return; }
          ticking = true;
          if (ctrl) ctrl.abort();
          ctrl = typeof AbortController === 'function' ? new AbortController() : null;
          var url = API_BASE + '/reports?since=' + encodeURIComponent(new Date(Date.now() - WINDOW_MS).toISOString());
          if (scope === 'session' && sessionId) url += '&session=' + encodeURIComponent(sessionId);
          fetch(url, {
            signal: ctrl ? ctrl.signal : undefined,
            credentials: 'same-origin',
            headers: { accept: 'application/json' }
          })
            .then(function (res) {
              if (!res.ok) throw new Error('HTTP ' + res.status);
              return res.json();
            })
            .then(function (data) {
              if (cancelled) return;
              if (!data || data.ok !== true) throw new Error((data && data.error) || '响应格式不正确');
              failures = 0;
              setVm(data.view_model || { days: [], tags: [] });
              setLabels(data.labels || null);
              setSkipped(data.skipped || 0);
              setCount(typeof data.count === 'number' ? data.count : 0);
              setStatus('ready');
              setLastUpdate(Date.now());
            })
            .catch(function (err) {
              if (cancelled || (err && err.name === 'AbortError')) return;
              failures++;
              setStatus('error');
              setError(msgOf(err));
            })
            .then(function () {
              ticking = false;
              if (cancelled) return;
              schedule(failures > 0
                ? Math.min(MAX_BACKOFF_MS, POLL_MS * Math.pow(2, failures))
                : POLL_MS);
            });
        }
        function onVisible() {
          if (document.visibilityState === 'visible') { schedule(0); }
        }
        setStatus(vm ? 'ready' : 'loading');
        schedule(0);
        document.addEventListener('visibilitychange', onVisible);
        return function () {
          cancelled = true;
          if (timer) clearTimeout(timer);
          if (ctrl) ctrl.abort();
          document.removeEventListener('visibilitychange', onVisible);
        };
      }, [open, sessionId, refreshKey, scope]);

      function toggleItem(id) {
        setExpanded(function (prev) {
          var next = Object.assign({}, prev);
          if (next[id]) delete next[id]; else next[id] = true;
          return next;
        });
      }
      function copyItem(item) {
        copyText(reportMarkdown(item.report || {}, labels))
          .then(function () {
            setCopiedId(item.id);
            setTimeout(function () { setCopiedId(function (cur) { return cur === item.id ? null : cur; }); }, 1500);
          })
          .catch(function () { /* 复制失败不影响浏览 */ });
      }

      ensureStyle();

      var body;
      if (effectiveStatus === 'nosession') {
        body = h('div', { className: 'fpn-note' },
          h('div', { className: 'fpn-note-icon' }, h(IconNote, null)),
          h('div', { className: 'fpn-note-title' }, '无法识别当前会话'),
          h('div', { className: 'fpn-note-sub' }, '面板默认只展示当前对话的复盘；可切到「全部」查看所有记录。刷新页面后重试；如果仍出现，请重启 DSH。'));
      } else if (effectiveStatus === 'error' && !vm) {
        body = h('div', { className: 'fpn-note' },
          h('div', { className: 'fpn-note-icon' }, h(IconNote, null)),
          h('div', { className: 'fpn-note-title' }, '加载失败'),
          h('div', { className: 'fpn-note-sub' }, error || '未知错误'),
          h('button', { className: 'fpn-retry', type: 'button', onClick: function () { bumpRefresh(function (n) { return n + 1; }); } }, '重试'));
      } else if (!vm) {
        body = h('div', null,
          h('div', { className: 'fpn-skel' }), h('div', { className: 'fpn-skel' }), h('div', { className: 'fpn-skel' }));
      } else if (!vm.days || vm.days.length === 0) {
        body = h('div', { className: 'fpn-note' },
          h('div', { className: 'fpn-note-icon' }, h(IconNote, null)),
          h('div', { className: 'fpn-note-title' }, scope === 'all' ? '还没有任何复盘记录' : '这个对话还没有保存过复盘'),
          h('div', { className: 'fpn-note-sub' }, scope === 'all'
            ? '当模型完成一次交付并调用「保存复盘」工具后，报告会自动出现在这里。'
            : '当模型完成一次交付并调用「保存复盘」工具后，报告会自动出现在这里。可切到「全部」查看所有对话的复盘。'));
      } else {
        body = vm.days.map(function (day) {
          return h('div', { key: day.date },
            h('div', { className: 'fpn-day' },
              h('span', null, fmtDay(day.date)),
              h('span', { className: 'fpn-day-count' }, day.items.length + ' 件')),
            day.items.map(function (item) {
              return h(ReportCard, {
                key: item.id, item: item, labels: labels,
                showSession: scope === 'all',
                expanded: Boolean(expanded[item.id]),
                copied: copiedId === item.id,
                onToggle: function () { toggleItem(item.id); },
                onCopy: function () { copyItem(item); }
              });
            }));
        });
      }

      return h(react.Fragment, null,
        h('button', {
          className: 'fpn-trigger', type: 'button',
          'aria-haspopup': 'dialog', 'aria-expanded': open ? 'true' : 'false',
          onClick: function () { setOpen(!open); }
        }, h(IconLogo, null), '复盘'),
        h('div', {
          className: 'fpn-scrim', 'data-open': open ? 'true' : 'false',
          onClick: function () { setOpen(false); }, 'aria-hidden': 'true'
        }),
        h('div', {
          className: 'fpn-panel', role: 'dialog', 'aria-modal': 'true',
          'aria-label': '复盘面板', 'data-open': open ? 'true' : 'false'
        },
          h('div', { className: 'fpn-head' },
            h('span', { className: 'fpn-title' }, '复盘'),
            h('div', { className: 'fpn-scope', role: 'group', 'aria-label': '显示范围' },
              h('button', { className: 'fpn-scope-btn', type: 'button', 'aria-pressed': scope === 'session' ? 'true' : 'false', 'data-on': scope === 'session' ? 'true' : 'false', onClick: function () { setScope('session'); } }, '本对话'),
              h('button', { className: 'fpn-scope-btn', type: 'button', 'aria-pressed': scope === 'all' ? 'true' : 'false', 'data-on': scope === 'all' ? 'true' : 'false', onClick: function () { setScope('all'); } }, '全部')),
            effectiveStatus === 'ready' ? h('span', { className: 'fpn-pill' }, count + ' 件交付') : null,
            h('span', { className: 'fpn-spacer' }),
            h('button', {
              className: 'fpn-iconbtn', type: 'button', title: '刷新',
              'aria-label': '刷新',
              onClick: function () { bumpRefresh(function (n) { return n + 1; }); }
            }, h(IconRefresh, { className: effectiveStatus === 'loading' ? 'fpn-spin' : null })),
            h('button', {
              className: 'fpn-iconbtn', type: 'button', title: '关闭', 'aria-label': '关闭面板',
              ref: closeRef,
              onClick: function () { setOpen(false); }
            }, h(IconClose, null))),
          h('div', { className: 'fpn-body' }, body),
          h('div', { className: 'fpn-foot' },
            skipped > 0
              ? h('span', { className: 'fpn-foot-warn' }, skipped + ' 个存储文件无法读取（已在服务器端隔离）')
              : h('span', null, lastUpdate ? '更新于 ' + fmtClock(lastUpdate) + ' · 自动刷新' : '准备中…'),
            h('span', { className: 'fpn-spacer' }),
            h('span', null, '近 30 天'))));
    }

    exports.inject = ['slots'];

    exports.apply = function (ctx) {
      var slots = ctx.slots;
      if (slots === undefined) {
        throw new Error('[fupan-plugin] the slots service is unavailable, so the panel cannot be registered');
      }
      slots.inject('conversation.session.header.utilities', function () {
        return slots.register({
          name: 'conversation.session.header.utilities',
          id: 'fupan-plugin:panel-toggle',
          order: 20,
          registrant: 'fupan-plugin'
        }, FupanPanel);
      });
    };

    return module.exports;
  }
});
