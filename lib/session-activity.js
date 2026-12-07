'use strict';
/* 会话活动分桶：把一场会话的 JSONL 事件按「事件自己的 time」分到北京自然日。
 *
 * 为什么不能按会话 / lastTime 归日（v0.19 coverage 设计）：
 *   - 主会话可能跨多天（实测 12-05→12-07 同一 session）；
 *   - 挂起的标签页只补一条 runtime-context 也会把 lastTime 推到新的一天，
 *     按 lastTime 归日会把昨天的活算到今天。
 * 本模块只做纯解析与统计，不读文件、不写盘；scan-sessions 与对账工具共用。
 *
 * 事件口径与旧扫描器保持一致：
 *   userTurns 只数 source.kind === 'user'（排除 approval/runtime-context/nudge）；
 *   toolCalls 只数 tool/call；ptc-dispatch-start 只用于数 save_report（DSH 的 MCP 调用
 *   记录在 PTC 派发里，旧实现只数 tool/call，fupanSaves 恒为 0）。
 */
const { shanghaiDay } = require('../server/dates.js');

const SAVE_TOOL = 'mcp__fupan__save_report';
const FILE_TOOLS = new Set(['write', 'edit', 'str_replace_editor']);
const SHELL_TOOLS = new Set(['ops_bash', 'run_code']);
const COMMIT_RE = /git\s+commit/;
const DEFAULT_CFG = { tierAUserTurns: 1, tierBChars: 3000, tierBUserTurns: 2, tierBToolCalls: 10 };

function textOfContent(content) {
  if (!Array.isArray(content)) return '';
  let s = '';
  for (const c of content) if (c && c.type === 'text' && typeof c.text === 'string') s += c.text;
  return s;
}

function clip(s, n) {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

function messageText(message) {
  if (!message) return '';
  if (Array.isArray(message)) return textOfContent(message);
  return textOfContent(message.content || []);
}

/* MCP 结果有两种形状：直接 {"ok":true}，或包一层 {"content":[{"type":"text","text":"{\"ok\":true…"}]}。
 * 必须递归剥开，否则「保存成功」会被判成失败（fupanSaves 修好后 oks 仍为 0 的坑）。 */
function isOkText(txt, depth) {
  const d = depth || 0;
  if (!txt || d > 3) return false;
  let p; try { p = JSON.parse(txt); } catch (e) { return /"ok"\s*:\s*true/.test(txt); }
  if (p && p.ok === true) return true;
  if (p && Array.isArray(p.content)) {
    for (const c of p.content) {
      if (c && typeof c.text === 'string' && isOkText(c.text, d + 1)) return true;
    }
  }
  return false;
}

function bucketOf(days, day, time) {
  let b = days[day];
  if (!b) {
    b = days[day] = {
      day: day, events: 0, userTurns: 0, toolCalls: 0, assistantTextChars: 0,
      gitCommits: 0, workspaceChanges: 0, fileMutations: 0,
      saveDispatches: 0, saveOks: 0, from: time, to: time, title: ''
    };
  }
  b.events++;
  if (time && (!b.from || time < b.from)) b.from = time;
  if (time && (!b.to || time > b.to)) b.to = time;
  return b;
}

/* 返回 { totals, days, meta }：
 *   totals 保持 scan-sessions 旧字段名，便于旧调用方零改动；
 *   days[YYYY-MM-DD] 是覆盖判定要用的桶；
 *   meta 含 id/parentSession/origin/delegationDepth/title 等。 */
function scanText(text) {
  const totals = {
    id: '', version: 0, createdAt: 0, lastTime: 0, delegationDepth: 0, cwd: '', title: '',
    userTurns: 0, assistantMsgs: 0, assistantTextChars: 0, toolCalls: 0,
    fileWrites: 0, scriptWrites: 0, bashRuns: 0, gitCommits: 0, fupanSaves: 0, saveOks: 0,
    changesEvents: 0, lines: 0, firstUser: '', lastAssistant: '', userMsgs: [],
    parentSession: '', origin: ''
  };
  const meta = { id: '', parentSession: '', origin: '', delegationDepth: 0, cwd: '', title: '', createdAt: 0 };
  const days = {};
  let currentTitle = '';
  let pendingSave = false;
  let firstUserTaken = false;
  let lastAssistantText = '';

  for (const line of String(text || '').split('\n')) {
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch (e) { continue; }
    totals.lines++;
    if (o.time && o.time > totals.lastTime) totals.lastTime = o.time;

    if (o.type === 'session') {
      totals.id = meta.id = o.id || '';
      totals.version = o.version || 0;
      totals.createdAt = meta.createdAt = o.createdAt || 0;
      totals.delegationDepth = meta.delegationDepth = o.delegationDepth || 0;
      totals.cwd = meta.cwd = o.cwd || '';
      meta.parentSession = o.parentSession || '';
      meta.origin = o.origin || '';
      totals.parentSession = meta.parentSession;
      totals.origin = meta.origin;
      continue;
    }
    if (o.type === 'session/title') {
      const t = o.data && o.data.title;
      if (t) { currentTitle = t; totals.title = t; meta.title = t; }
      continue;
    }

    /* 没有 time 的事件无法归日：计入会话总量，但不进任何桶。 */
    const day = o.time ? shanghaiDay(new Date(o.time).toISOString()) : '';
    const at = o.time || 0;

    if (o.type === 'user/message') {
      const d = o.data || {};
      const kind = (d.source && d.source.kind) || '';
      if (kind !== 'user') continue; /* runtime-context 等系统注入既不算轮次，也不建桶 */
      const b = day ? bucketOf(days, day, at) : null;
      totals.userTurns++;
      if (b) { b.userTurns++; if (currentTitle && !b.title) b.title = currentTitle; }
      const t = textOfContent(d.content);
      if (t) {
        totals.userMsgs.push(clip(t, 200));
        if (!firstUserTaken) { totals.firstUser = clip(t, 300); firstUserTaken = true; }
      }
      continue;
    }

    if (o.type === 'assistant/message') {
      const t = messageText(o.data && o.data.message);
      totals.assistantMsgs++;
      totals.assistantTextChars += t.length;
      if (t) lastAssistantText = t;
      if (day && t) {
        const b = bucketOf(days, day, at);
        b.assistantTextChars += t.length;
        if (currentTitle && !b.title) b.title = currentTitle;
      }
      continue;
    }

    if (o.type === 'workspace/changes') {
      totals.changesEvents++;
      if (day) {
        const b = bucketOf(days, day, at);
        b.workspaceChanges++;
        if (currentTitle && !b.title) b.title = currentTitle;
      }
      continue;
    }

    if (o.type === 'tool/call') {
      const d = o.data || {};
      const name = d.name || '';
      totals.toolCalls++;
      const b = day ? bucketOf(days, day, at) : null;
      if (b) { b.toolCalls++; if (currentTitle && !b.title) b.title = currentTitle; }
      if (FILE_TOOLS.has(name)) { totals.fileWrites++; if (b) b.fileMutations++; }
      if (SHELL_TOOLS.has(name)) totals.bashRuns++;
      if (name === 'run_code' && /writeFileSync|mkdirSync/.test(typeof d.arguments === 'string' ? d.arguments : '')) totals.scriptWrites++;
      const args = typeof d.arguments === 'string' ? d.arguments : JSON.stringify(d.arguments || '');
      /* PTC 会话里 run_code 是壳，真正的命令在嵌套 ops_bash 的派发里；壳上的代码也含
         「git commit」字样，两边都数会翻倍。所以只对非 run_code 的直接调用计数。 */
      if (name !== 'run_code' && COMMIT_RE.test(args)) { totals.gitCommits++; if (b) b.gitCommits++; }
      if (name === SAVE_TOOL) {
        totals.fupanSaves++; pendingSave = true;
        if (b) b.saveDispatches++;
      }
      continue;
    }

    if (o.type === 'tool/ptc-dispatch-start') {
      /* DSH/PTC 把嵌套工具调用记在这里（write/read/ops_bash/save_report…），
         旧实现只看 tool/call，等于只看到最外层的 run_code 壳。 */
      const d = o.data || {};
      const name = d.name || '';
      totals.toolCalls++;
      const b = day ? bucketOf(days, day, at) : null;
      if (b) { b.toolCalls++; if (currentTitle && !b.title) b.title = currentTitle; }
      if (FILE_TOOLS.has(name)) { totals.fileWrites++; if (b) b.fileMutations++; }
      if (SHELL_TOOLS.has(name)) totals.bashRuns++;
      const args = typeof d.arguments === 'string' ? d.arguments : JSON.stringify(d.arguments || '');
      if (COMMIT_RE.test(args)) { totals.gitCommits++; if (b) b.gitCommits++; }
      if (name === SAVE_TOOL) {
        totals.fupanSaves++; pendingSave = true;
        if (b) b.saveDispatches++;
      }
      continue;
    }

    if (o.type === 'tool/result') {
      if (!pendingSave) continue;
      pendingSave = false;
      const txt = textOfContent((o.data && o.data.message && o.data.message.content) || []) ||
        textOfContent((o.data && o.data.content) || []);
      const ok = isOkText(txt, 0);
      if (ok) {
        totals.saveOks++;
        const b = day ? bucketOf(days, day, at) : null;
        if (b) b.saveOks++;
      }
      continue;
    }
  }

  for (const b of Object.values(days)) if (!b.title) b.title = currentTitle;
  totals.lastAssistant = clip(lastAssistantText, 700);
  totals.userMsgs = totals.userMsgs.slice(0, 5);
  if (!meta.id) meta.id = '';
  return { totals: totals, days: days, meta: meta };
}

/* 候选分级（v0.19 设计，2026-12-07 按真实 183 场会话校准）：
 *   child  子代理会话，不单独出候选，由父会话合并；
 *   A      硬信号：当天至少有 1 次 git commit。文件写入/文件变更在真实数据里几乎
 *          每个干活的会话都有（12-03 一天 13 个会话有写入），拿它当 A 会让提醒天天出现；
 *          commit 是不可逆的交付锚点，拿它当 A 才稀。
 *   B      结论型（软信号）：长回答 + 多轮 + 多工具（默认只在空日提醒）。
 *   quiet  其余。
 * 阈值可注入，测试用。 */
function classifyBucket(bucket, meta, cfg) {
  const c = Object.assign({}, DEFAULT_CFG, cfg || {});
  if (!bucket) return 'quiet';
  if (meta && meta.delegationDepth > 0) return 'child';
  if (bucket.gitCommits > 0 && bucket.userTurns >= c.tierAUserTurns) return 'A';
  if (bucket.assistantTextChars >= c.tierBChars && bucket.userTurns >= c.tierBUserTurns && bucket.toolCalls >= c.tierBToolCalls) return 'B';
  return 'quiet';
}

module.exports = { scanText, classifyBucket, textOfContent, clip, isOkText, DEFAULT_CFG };
