'use strict';
/* 缝 S：会话扫描缓存（ADR 0009）。
 * 目标不是测 zstd，而是钉住边界：目录解析单一出口、签名增量、缓存损坏可重建、
 * 无变化不写盘、扫描异常不重复重试。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { defaultSessionsDir, listSessionDirs, sessionSignature } = require('../server/session-source.js');
const { ScanCache } = require('../server/scan-cache.js');
const { collectBuckets } = require('../tools/reconcile-coverage.js');

let passed = 0;
const ok = (cond, label) => { assert.ok(cond, label); passed++; };
const tmpRoot = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-s-' + tag + '-'));

function mkSession(root, group, name, bytes) {
  const full = path.join(root, group, name);
  fs.mkdirSync(full, { recursive: true });
  fs.writeFileSync(path.join(full, 'session.jsonl.zstd'), bytes || 'x');
  return full;
}

function fakeScan(calls) {
  return function (full) {
    calls.push(full);
    return {
      id: path.basename(full),
      title: 't-' + path.basename(full),
      days: {
        '2026-12-07': { gitCommits: 1, userTurns: 1, assistantTextChars: 10, toolCalls: 2 }
      }
    };
  };
}

/* 1. 目录解析单一出口：FUPAN 覆盖 DSH */
const oldFupan = process.env.FUPAN_SESSIONS_DIR;
const oldDsh = process.env.DSH_SESSIONS_DIR;
try {
  process.env.FUPAN_SESSIONS_DIR = 'C:/fupan-sessions';
  process.env.DSH_SESSIONS_DIR = 'C:/dsh-sessions';
  ok(defaultSessionsDir() === 'C:/fupan-sessions', 'FUPAN_SESSIONS_DIR 优先');
} finally {
  if (oldFupan === undefined) delete process.env.FUPAN_SESSIONS_DIR; else process.env.FUPAN_SESSIONS_DIR = oldFupan;
  if (oldDsh === undefined) delete process.env.DSH_SESSIONS_DIR; else process.env.DSH_SESSIONS_DIR = oldDsh;
}

/* 2. 签名对大小变化敏感、key 稳定 */
const sigRoot = tmpRoot('sig');
try {
  const a = mkSession(sigRoot, 'slug-a', 'session-one', 'aa');
  const s1 = sessionSignature(a);
  fs.appendFileSync(path.join(a, 'session.jsonl.zstd'), 'bbbb');
  const s2 = sessionSignature(a);
  ok(s1.key !== s2.key, '文件大小变化会改变签名');
  ok(s2.key.split('|').length === 1, '签名包含该目录下的文件');
  ok(listSessionDirs(sigRoot).length === 1, 'listSessionDirs 返回一个会话目录');
  ok(listSessionDirs(sigRoot)[0].name === 'session-one', 'listSessionDirs 带 name');
} finally { fs.rmSync(sigRoot, { recursive: true, force: true }); }

/* 3. 冷启动扫描、第二次零扫描、改一个文件只扫一个 */
const incRoot = tmpRoot('inc');
try {
  const one = mkSession(incRoot, 'g', 'session-a');
  mkSession(incRoot, 'g', 'session-b');
  const cacheFile = path.join(incRoot, 'scan-cache.json');
  const calls = [];
  const first = collectBuckets(incRoot, { sinceDay: '2026-12-01', cacheFile, scanFn: fakeScan(calls) });
  ok(calls.length === 2, '冷启动扫描 2 个会话');
  ok(first.buckets.length === 2, '冷启动产出 2 个桶');

  const calls2 = [];
  const second = collectBuckets(incRoot, { sinceDay: '2026-12-01', cacheFile, scanFn: fakeScan(calls2) });
  ok(calls2.length === 0, '第二次不重复扫描');
  ok(second.buckets.length === 2, '第二次仍返回缓存桶');

  fs.appendFileSync(path.join(one, 'session.jsonl.zstd'), 'changed');
  const calls3 = [];
  collectBuckets(incRoot, { sinceDay: '2026-12-01', cacheFile, scanFn: fakeScan(calls3) });
  ok(calls3.length === 1 && calls3[0] === one, '只重扫变化的那一个会话');
} finally { fs.rmSync(incRoot, { recursive: true, force: true }); }

/* 4. 新进程从磁盘缓存恢复 */
const diskRoot = tmpRoot('disk');
try {
  mkSession(diskRoot, 'g', 'session-a');
  const cacheFile = path.join(diskRoot, 'scan-cache.json');
  collectBuckets(diskRoot, { sinceDay: '2026-12-01', cacheFile, scanFn: fakeScan([]) });
  const calls = [];
  const res = collectBuckets(diskRoot, { sinceDay: '2026-12-01', cacheFile, scanFn: fakeScan(calls) });
  ok(calls.length === 0 && res.buckets.length === 1, '新 ScanCache 从磁盘恢复，不重扫');
} finally { fs.rmSync(diskRoot, { recursive: true, force: true }); }

/* 5. 缓存损坏 / 版本不兼容：不抛异常，重新扫描 */
const badRoot = tmpRoot('bad');
try {
  mkSession(badRoot, 'g', 'session-a');
  const badFile = path.join(badRoot, 'bad.json');
  fs.writeFileSync(badFile, '{ not json');
  const cache = new ScanCache(badFile);
  ok(cache.size === 0, '损坏 JSON 当空缓存');
  ok(cache.flush() === false, '空缓存无变化不写盘');

  const oldFile = path.join(badRoot, 'old.json');
  fs.writeFileSync(oldFile, JSON.stringify({ version: 999, entries: { x: { key: 'k' } } }));
  ok(new ScanCache(oldFile).size === 0, '未来版本整份丢弃');

  const v1File = path.join(badRoot, 'v1.json');
  fs.writeFileSync(v1File, JSON.stringify({ version: 1, entries: { x: { key: 'k', buckets: [] } } }));
  const v1 = new ScanCache(v1File);
  ok(v1.size === 1 && v1.dirty === true, 'v1 缓存可读，标 dirty 待升级');
  ok(v1.flush() === true, 'v1 首次查询顺手写成 v2');
  ok(JSON.parse(fs.readFileSync(v1File, 'utf8')).version === 2, '落盘版本升到 2');
} finally { fs.rmSync(badRoot, { recursive: true, force: true }); }

/* 6. 扫描异常按签名缓存，第二次不重试但仍进 undecodable */
const errRoot = tmpRoot('err');
try {
  mkSession(errRoot, 'g', 'session-bad');
  const cacheFile = path.join(errRoot, 'scan-cache.json');
  let calls = 0;
  const failing = () => { calls++; throw new Error('bad zstd'); };
  const first = collectBuckets(errRoot, { sinceDay: '2026-12-01', cacheFile, scanFn: failing });
  const second = collectBuckets(errRoot, { sinceDay: '2026-12-01', cacheFile, scanFn: failing });
  ok(calls === 1, '异常会话只扫描一次');
  ok(first.undecodable.length === 1 && second.undecodable.length === 1, '两次都报告 undecodable');
} finally { fs.rmSync(errRoot, { recursive: true, force: true }); }

/* 7. sinceDay 之外的旧会话不扫描 */
const oldRoot = tmpRoot('old');
try {
  const oldOne = mkSession(oldRoot, 'g', 'session-old');
  const oldDate = new Date('2020-01-01T00:00:00Z');
  fs.utimesSync(path.join(oldOne, 'session.jsonl.zstd'), oldDate, oldDate);
  const cacheFile = path.join(oldRoot, 'scan-cache.json');
  const calls = [];
  collectBuckets(oldRoot, { sinceDay: '2026-12-01', cacheFile, scanFn: fakeScan(calls) });
  ok(calls.length === 0, '窗口外旧会话不扫描');
} finally { fs.rmSync(oldRoot, { recursive: true, force: true }); }

/* 8. 无变化 flush 不写盘 */
const flushRoot = tmpRoot('flush');
try {
  const file = path.join(flushRoot, 'cache.json');
  const cache = new ScanCache(file);
  ok(cache.flush() === false, '空缓存 flush=false');
  cache.set('k', { key: 'sig', buckets: [] });
  ok(typeof cache.get('k').at === 'number', 'set 写入 at 时间戳');
  ok(cache.dirty === true, 'set 标 dirty');
  ok(cache.flush() === true, '有变化 flush=true');
  const at = fs.statSync(file).mtimeMs;
  const again = new ScanCache(file);
  ok(again.flush() === false, '重新加载后无变化不写');
  ok(fs.statSync(file).mtimeMs === at, 'mtime 不变');
} finally { fs.rmSync(flushRoot, { recursive: true, force: true }); }

console.log('SEAM S: ' + passed + ' PASS');
