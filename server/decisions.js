'use strict';
/* 跳过决策的写入（v0.19 阶段 2）：一条跳过 = 一个文件，避免共享索引的并发冲突。
 *
 * 只存 skipped；covered 由报告库派生，不在这里写。重开同一个 (session, day) 时，
 * 内容相同直接返回 duplicate（幂等），理由不同则把旧记录追加进 history 再更新。
 * 空理由拒绝——「跳过」本身也是判断，要能回看。
 * 原子写：同目录临时文件 + rename，进程中途被杀不会留下半截 JSON。
 */
const fs = require('fs');
const path = require('path');
const { decisionPath } = require('./coverage.js');
const { shanghaiDay } = require('./dates.js');

const MAX_REASON = 200;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function validateSkip(input) {
  const errs = [];
  const session = String((input && input.session) || '').trim();
  const day = String((input && input.day) || '').trim();
  const reason = String((input && input.reason) || '').replace(/\s+/g, ' ').trim();
  if (!session) errs.push('缺 session');
  if (session.length > 200) errs.push('session 太长（>200）');
  if (!DATE_RE.test(day)) errs.push('day 须为 YYYY-MM-DD');
  else {
    const today = shanghaiDay((input && input.now) || new Date().toISOString());
    if (today && day > today) errs.push('不能跳过未来日期（' + day + ' 晚于今天 ' + today + '）');
  }
  if (!reason) errs.push('缺 reason：说清「为什么跳过」，空理由不接受');
  if (reason.length > MAX_REASON) errs.push('reason ' + reason.length + ' 字，超过 ' + MAX_REASON);
  return { ok: errs.length === 0, errors: errs, session: session, day: day, reason: reason };
}

function readDecision(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { return null; }
}

function writeAtomic(file, rec) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
  fs.writeFileSync(tmp, JSON.stringify(rec, null, 2) + '\n');
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    /* Windows 上目标文件被占用时 rename 会 EPERM/EEXIST：清掉临时文件再抛，绝不半写 */
    try { fs.unlinkSync(tmp); } catch (e2) { /* ignore */ }
    throw e;
  }
}

/* 返回 {ok, duplicate, decision, path} 或 {ok:false, errors}。 */
function recordSkip(dataDir, input) {
  const v = validateSkip(input);
  if (!v.ok) return { ok: false, errors: v.errors };
  const file = decisionPath(dataDir, v.session, v.day);
  const existing = readDecision(file);
  /* 坏文件先隔离再写：直接覆盖会把可能还能人工抢救的字节抹掉（数据只增不毁）。 */
  if (!existing && fs.existsSync(file)) {
    const quarantine = file + '.corrupt-' + Date.now();
    fs.renameSync(file, quarantine);
  }
  const now = (input && input.now) || new Date().toISOString();
  const decidedBy = String((input && input.decided_by) || 'user');
  if (existing && existing.status === 'skipped' && existing.reason === v.reason) {
    return { ok: true, duplicate: true, decision: existing, path: file };
  }
  const history = (existing && Array.isArray(existing.history)) ? existing.history.slice() : [];
  if (existing && existing.status) {
    history.push({ status: existing.status, reason: existing.reason || '', decided_at: existing.decided_at || '' });
  }
  const rec = {
    schema: 1,
    session: v.session,
    day: v.day,
    status: 'skipped',
    reason: v.reason,
    decided_by: decidedBy,
    decided_at: now,
    history: history
  };
  writeAtomic(file, rec);
  return { ok: true, duplicate: false, decision: rec, path: file };
}

module.exports = { recordSkip, validateSkip, MAX_REASON, DATE_RE };
