'use strict';
/* list_pending 的数据入口（v0.19 阶段 2）：读会话 + 报告 + 跳过决策，返回对账结果。
 * 只读，不写决策、不写 marker；扫描 183 场会话约 1-2 秒。
 * 没有 sessions 目录（云端/换机）时返回空并带 warning，而不是报错。
 */
const fs = require('fs');
const path = require('path');
const { shanghaiDay } = require('./dates.js');
const { buildCoverage, loadDecisions, addDays } = require('./coverage.js');
const scanner = require('../tools/scan-sessions.js');
const { collectBuckets } = require('../tools/reconcile-coverage.js');

function defaultSessionsDir() {
  if (process.env.FUPAN_SESSIONS_DIR) return process.env.FUPAN_SESSIONS_DIR;
  return scanner.defaultSessionsDir();
}

function listPending(opts) {
  const o = opts || {};
  const now = o.now || new Date().toISOString();
  const days = Math.max(1, Math.min(365, Number(o.days) || 14));
  const sessionsDir = o.sessionsDir || defaultSessionsDir();
  const dataDir = o.dataDir;
  if (!fs.existsSync(sessionsDir)) {
    return { pending: [], covered: [], skipped: [], expired: [], undecodable: [], counts: { pending: 0, covered: 0, skipped: 0, expired: 0, undecodable: 0 }, warning: 'sessions 目录不存在：' + sessionsDir, sessionsDir: sessionsDir };
  }
  const sinceDay = addDays(shanghaiDay(now) || now.slice(0, 10), -days);
  const scanned = collectBuckets(sessionsDir, {
    sinceDay: sinceDay,
    cacheFile: dataDir ? path.join(dataDir, '.coverage-scan-cache.json') : ''
  });
  const reports = require('./storage.js').open(dataDir).query({ limit: 1000000 }).reports;
  const decisions = loadDecisions(dataDir);
  const undecodable = scanned.undecodable.concat(decisions.corrupt.map(function (c) {
    return { slug: 'decisions', entry: c.file, error: c.error };
  }));
  const res = buildCoverage({
    buckets: scanned.buckets, reports: reports, decisions: decisions.decisions,
    undecodable: undecodable, now: now, sinceDay: sinceDay
  });
  res.sessionsDir = sessionsDir;
  res.days = days;
  return res;
}

module.exports = { listPending, defaultSessionsDir };
