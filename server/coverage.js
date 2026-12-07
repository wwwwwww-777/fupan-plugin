'use strict';
/* 交付对账（v0.19）：把「会话活动桶」与「已有复盘 + 用户跳过决策」对起来。
 *
 * 纯函数 buildCoverage 只接收数据，不读盘，便于测试；loadDecisions 只读。
 * 判定顺序（覆盖优先于跳过）：报告覆盖 → skipped 决策 → 14 天过期 → pending。
 * 覆盖键是 (session, 北京日)，报告日期按 occurred_at → date → created_at 回退；
 * ±1 天容差用于容忍「23:50 交付、00:10 落盘」的午夜缝。
 * 云端不跑对账（没有会话目录），这里也不发任何消息。
 */
const fs = require('fs');
const path = require('path');
const { shanghaiDay, shanghaiToday } = require('./dates.js');

const DEFAULT_CFG = {
  expiryDays: 14,
  toleranceDays: 1,
  startDay: '2026-12-04',
  tierAUserTurns: 1,
  tierBChars: 3000,
  tierBUserTurns: 2,
  tierBToolCalls: 10
};

function dayMs(day) { return Date.parse(String(day || '') + 'T12:00:00+08:00'); }

function addDays(day, n) {
  const t = dayMs(day);
  if (!Number.isFinite(t)) return '';
  return new Date(t + n * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
}

function diffDays(a, b) {
  const ta = dayMs(a); const tb = dayMs(b);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return NaN;
  return Math.round((ta - tb) / 86400000);
}

/* 报告的交付日：occurred_at 优先（回填必须传），其次 date，最后 created_at。
 * 三者都取北京日；created_at 是 UTC ISO，直接切前 10 位会差一天。 */
function reportDay(r) {
  return shanghaiDay(r && r.occurred_at) || shanghaiDay(r && r.date) || shanghaiDay(r && r.created_at) || '';
}

/* 报告能否覆盖桶日。精确同日总是算覆盖。
 * ±1 天只用于「23:50 交付、00:10 落盘」的午夜缝：必须没有 occurred_at，且
 * created_at 的北京时刻在凌晨 3 点前。否则报告晚一天会把前一天的真实漏网也吞掉
 * （实测 12-06 主会话 20 次 commit，就因为 12-07 的报告在 ±1 容差里被判 covered）。 */
function reportCovers(r, day) {
  const d = diffDays(r.day, day);
  if (d === 0) return true;
  if (Math.abs(d) !== 1 || r.occurred_at) return false;
  if (d !== 1) return false; /* 报告只能晚于桶日（落盘跨午夜），不能反过来 */
  if (!r.created_at) return false;
  const hh = new Date(Date.parse(r.created_at)).toLocaleTimeString('en-GB', { timeZone: 'Asia/Shanghai', hour12: false, hour: '2-digit' });
  return Number(hh) < 3;
}

function maxNum(a, b) { return Math.max(Number(a) || 0, Number(b) || 0); }

function tierOf(b, cfg) {
  const c = Object.assign({}, DEFAULT_CFG, cfg || {});
  if (b.gitCommits > 0 && b.userTurns >= c.tierAUserTurns) return 'A';
  if (b.assistantTextChars >= c.tierBChars && b.userTurns >= c.tierBUserTurns && b.toolCalls >= c.tierBToolCalls) return 'B';
  return 'quiet';
}

/* 子代理会话并回父会话同一天的桶：取信号最大值（子会话启动时会继承父上下文，
 * 直接相加会重复计数）。父桶不存在时，子会话按自己的信号独立判定，并标 orphanChild。 */
function rollupBuckets(buckets, cfg) {
  const adults = [];
  const children = [];
  for (const b of buckets || []) {
    if (!b) continue;
    // 纯函数：所有修改都发生在副本上。以前直接改入参，同一批 buckets 第二次调用
    // 会把 viaChild 重复叠加，面板/对账共用一个数组时结果会漂。
    const copy = Object.assign({}, b, { viaChild: Array.isArray(b.viaChild) ? b.viaChild.slice() : [] });
    if ((copy.delegationDepth || 0) > 0 && copy.parentSession) children.push(copy);
    else adults.push(copy);
  }
  const index = new Map();
  for (const b of adults) index.set(b.session + '|' + b.day, b);

  for (const child of children) {
    const parent = index.get(child.parentSession + '|' + child.day);
    if (!parent) {
      const own = Object.assign({}, child, { tier: tierOf(child, cfg), orphanChild: true });
      adults.push(own);
      continue;
    }
    parent.gitCommits = maxNum(parent.gitCommits, child.gitCommits);
    parent.workspaceChanges = maxNum(parent.workspaceChanges, child.workspaceChanges);
    parent.fileMutations = maxNum(parent.fileMutations, child.fileMutations);
    parent.userTurns = maxNum(parent.userTurns, child.userTurns);
    parent.toolCalls = maxNum(parent.toolCalls, child.toolCalls);
    parent.assistantTextChars = maxNum(parent.assistantTextChars, child.assistantTextChars);
    parent.saveOks = maxNum(parent.saveOks, child.saveOks);
    parent.viaChild = (parent.viaChild || []).concat(child.session);
    parent.tier = tierOf(parent, cfg);
  }

  const dedup = new Map();
  for (const b of adults) {
    const key = b.session + '|' + b.day;
    const prev = dedup.get(key);
    if (!prev) { dedup.set(key, b); continue; }
    prev.gitCommits = maxNum(prev.gitCommits, b.gitCommits);
    prev.fileMutations = maxNum(prev.fileMutations, b.fileMutations);
    prev.workspaceChanges = maxNum(prev.workspaceChanges, b.workspaceChanges);
    prev.userTurns = maxNum(prev.userTurns, b.userTurns);
    prev.toolCalls = maxNum(prev.toolCalls, b.toolCalls);
    prev.assistantTextChars = maxNum(prev.assistantTextChars, b.assistantTextChars);
    prev.tier = tierOf(prev, cfg);
  }
  return Array.from(dedup.values());
}

/* buckets: [{session, day, tier, parentSession, delegationDepth, gitCommits, ...}]
 * reports: storage.query() 的 reports（至少含 id/session/date/occurred_at/created_at）
 * decisions: [{session, day, status, reason, decided_at}]
 * undecodable: 解码失败的会话（原样并入输出，不产生 pending） */
function buildCoverage(input) {
  const cfg = Object.assign({}, DEFAULT_CFG, (input && input.cfg) || {});
  const now = (input && input.now) || new Date().toISOString();
  const nowDay = shanghaiDay(now) || shanghaiToday();
  const sinceDay = (input && input.sinceDay) || '';
  const startDay = sinceDay && sinceDay > cfg.startDay ? sinceDay : cfg.startDay;

  const reportsBySession = new Map();
  for (const r of (input && input.reports) || []) {
    const sid = r && r.session; const day = reportDay(r);
    if (!sid || !day) continue;
    if (!reportsBySession.has(sid)) reportsBySession.set(sid, []);
    reportsBySession.get(sid).push({ id: r.id, day: day, occurred_at: r.occurred_at || '', created_at: r.created_at || '' });
  }
  const decisionMap = new Map();
  for (const d of (input && input.decisions) || []) {
    if (d && d.session && d.day) decisionMap.set(d.session + '|' + d.day, d);
  }

  const pending = []; const covered = []; const skipped = []; const expired = [];
  for (const b of rollupBuckets((input && input.buckets) || [], cfg)) {
    if (!b.day || b.day < startDay) continue;
    if (b.tier !== 'A' && b.tier !== 'B') continue;
    const found = (reportsBySession.get(b.session) || []).filter(function (r) {
      return reportCovers(r, b.day);
    });
    const base = {
      session: b.session, day: b.day, tier: b.tier, title: b.title || '',
      userTurns: b.userTurns || 0, gitCommits: b.gitCommits || 0,
      fileMutations: b.fileMutations || 0, assistantTextChars: b.assistantTextChars || 0,
      toolCalls: b.toolCalls || 0, viaChild: b.viaChild || [], orphanChild: !!b.orphanChild
    };
    if (found.length) {
      covered.push(Object.assign({}, base, { reportIds: found.map(function (r) { return r.id; }) }));
      continue;
    }
    const dec = decisionMap.get(b.session + '|' + b.day);
    if (dec && dec.status === 'skipped') {
      skipped.push(Object.assign({}, base, { reason: dec.reason || '', decidedAt: dec.decided_at || '' }));
      continue;
    }
    /* 过期是派生状态：不写盘、不再提醒。严格大于 expiryDays 才算过期。 */
    if (diffDays(nowDay, b.day) > cfg.expiryDays) {
      expired.push(base);
      continue;
    }
    pending.push(base);
  }

  const tierRank = { A: 0, B: 1 };
  pending.sort(function (a, b) {
    const t = (tierRank[a.tier] || 0) - (tierRank[b.tier] || 0);
    if (t) return t;
    return String(b.day).localeCompare(String(a.day));
  });
  covered.sort(function (a, b) { return String(b.day).localeCompare(String(a.day)); });

  return {
    pending: pending, covered: covered, skipped: skipped, expired: expired,
    undecodable: (input && input.undecodable) || [],
    counts: {
      pending: pending.length, covered: covered.length, skipped: skipped.length,
      expired: expired.length, undecodable: ((input && input.undecodable) || []).length
    },
    meta: { nowDay: nowDay, startDay: startDay, sinceDay: sinceDay || '', expiryDays: cfg.expiryDays, toleranceDays: cfg.toleranceDays }
  };
}

/* 跳过的决策一条一个文件：decisions/<yyyy-mm>/<session>__<day>.json。
 * 只读加载；损坏文件不静默丢，交给调用方放进 undecodable 告警。 */
function decisionPath(dataDir, session, day) {
  const month = String(day || '').slice(0, 7);
  const safe = String(session || 'unknown').replace(/[^A-Za-z0-9._-]/g, '-');
  return path.join(dataDir, 'decisions', month, safe + '__' + day + '.json');
}

function loadDecisions(dataDir) {
  const decisions = []; const corrupt = [];
  const root = path.join(dataDir, 'decisions');
  if (!fs.existsSync(root)) return { decisions: decisions, corrupt: corrupt };
  for (const month of fs.readdirSync(root)) {
    const mdir = path.join(root, month);
    let stat; try { stat = fs.statSync(mdir); } catch (e) { continue; }
    if (!stat.isDirectory()) continue;
    for (const file of fs.readdirSync(mdir)) {
      if (!/\.json$/.test(file)) continue;
      const full = path.join(mdir, file);
      try {
        const rec = JSON.parse(fs.readFileSync(full, 'utf8'));
        if (!rec || !rec.session || !rec.day) throw new Error('缺 session/day');
        decisions.push(rec);
      } catch (e) {
        corrupt.push({ file: path.relative(dataDir, full), error: e.message });
      }
    }
  }
  return { decisions: decisions, corrupt: corrupt };
}

module.exports = {
  buildCoverage, rollupBuckets, loadDecisions, decisionPath, reportDay, reportCovers, addDays, diffDays,
  DEFAULT_CFG
};
