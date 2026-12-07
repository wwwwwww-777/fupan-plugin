'use strict';
/**
 * fupan-plugin — 唯一的存储层（ADR 0003 的 v0.8 换底）。
 *
 * 布局：
 *   <dataDir>/reports/<yyyy-mm>/<id>.json   一份交付一个文件（新）
 *   <dataDir>/reports/<yyyy-mm-dd>.json     日文件（v0.7 及以前，只读兼容）
 *   <dataDir>/reports/_legacy/              迁移/隔离后搬走的老日文件
 *
 * 为什么每交付一文件：日文件是 read-modify-write 的共享文档，两个会话同时收尾会互相覆盖
 * （实测丢件），一个字节坏掉会拖垮整天，跨日去重也做不到。一条记录一个文件没有这些问题。
 *
 * 兼容策略：老日文件仍然能读（增量迁移，不需要一次全部搬完）；写永远写到新布局；
 * 需要改的日期在写入前先 lazy 拆分成新布局（splitLegacyDay），拆分后老文件进 _legacy/。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
/* 数据契约版本：记录里盖 schema 字段，读到旧的就地升级（v0.14）。
   version.js 缺失（云端 vendored 拷贝）时退回同一常量——不会静默降级，因为升级只加字段。 */
let SCHEMA = 2;
try { SCHEMA = require('./version.js').SCHEMA; } catch { /* vendored 环境 */ }
/* 「哪一天」统一按北京日期（v0.15.1）：shanghaiDay/shanghaiMidnight 见 server/dates.js */
const { shanghaiDay, shanghaiMidnight } = require('./dates.js');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;
const ID_RE = /^(\d{4}-\d{2}-\d{2})_[0-9a-f]{6,}$/;
const LOCK_WAIT_MS = 5000;
const LOCK_STALE_MS = 30000;
const LEGACY_DIRNAME = '_legacy';

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
  catch { const end = Date.now() + ms; while (Date.now() < end) { /* spin */ } }
}

/* 没有 id 的老记录：用内容哈希造一个稳定 id，这样拆分是幂等的（重跑不会产生第二份） */
function fallbackId(date, r) {
  let hash = '';
  if (r && typeof r.hash === 'string' && /^[0-9a-f]{6,}$/.test(r.hash)) hash = r.hash;
  else hash = crypto.createHash('sha256').update(JSON.stringify(r || {})).digest('hex').slice(0, 16);
  return date + '_' + hash.slice(0, 16);
}

/* 解析缓存：面板每几秒轮询一次，137 份 JSON 每次全量重解析纯属浪费。
   键是文件路径，命中条件是 mtime+size 都没变——跨进程写（MCP 子进程写、宿主读）
   靠这两个值发现；同一毫秒内同长度的覆写在理论上能骗过它，代价只是慢一拍看到。 */
const parseCache = new Map();
function statKey(file) {
  try { const st = fs.statSync(file); return st.mtimeMs + ':' + st.size; } catch { return ''; }
}
function readJson(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch (e) { return { ok: false, kind: (e && e.code === 'ENOENT') ? 'missing' : 'io', error: e && e.message }; }
  try { return { ok: true, data: JSON.parse(text) }; }
  catch (e) { return { ok: false, kind: 'corrupt', error: 'JSON 解析失败：' + (e && e.message) }; }
}

function open(dataDir) {
  const root = path.resolve(dataDir || '.');
  const reportsDir = path.join(root, 'reports');
  const legacyDir = path.join(reportsDir, LEGACY_DIRNAME);

  function idDate(id) {
    const m = ID_RE.exec(String(id || ''));
    return m ? m[1] : '';
  }
  function deliveryPath(id) {
    const d = idDate(id);
    if (!d) throw new Error('交付 id 不合法：' + id);
    return path.join(reportsDir, d.slice(0, 7), String(id) + '.json');
  }
  function legacyPath(date) { return path.join(reportsDir, date + '.json'); }

  function monthDirs() {
    let ents = [];
    try { ents = fs.readdirSync(reportsDir, { withFileTypes: true }); } catch { return []; }
    return ents.filter(function (e) { return e.isDirectory() && MONTH_RE.test(e.name) && e.name !== LEGACY_DIRNAME; })
      .map(function (e) { return e.name; });
  }

  /* 新布局里的全部交付 id（不解析内容，只列文件名） */
  function listDeliveryIds() {
    const out = [];
    for (const m of monthDirs()) {
      let files = [];
      try { files = fs.readdirSync(path.join(reportsDir, m)); } catch { continue; }
      for (const f of files) {
        if (!f.endsWith('.json')) continue;
        const id = f.slice(0, -5);
        if (ID_RE.test(id)) out.push(id);
      }
    }
    out.sort();
    return out;
  }

  /* 只列某个月份目录：readDay 只关心自己那个月，以前每次都扫全部月份，
     面板 5s 轮询会放大成 O(日期 × 全部文件)。 */
  function listDeliveryIdsInMonth(month) {
    const out = [];
    let files = [];
    try { files = fs.readdirSync(path.join(reportsDir, month)); } catch { return out; }
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      const id = f.slice(0, -5);
      if (ID_RE.test(id)) out.push(id);
    }
    return out;
  }

  /* 读到旧契约记录时就地升级并写回（幂等）。写回失败不影响读——
     只读文件系统（云端 Actions 的 checkout）上也必须能读。 */
  function migrateRec(rec) {
    if (!rec || typeof rec !== 'object') return { rec: rec, changed: false };
    if (rec.schema === SCHEMA) return { rec: rec, changed: false };
    const next = Object.assign({}, rec, { schema: SCHEMA });
    if (!next.stages || typeof next.stages !== 'object') next.stages = {};
    if (!Array.isArray(next.methodology_tags)) next.methodology_tags = [];
    return { rec: next, changed: true };
  }

  function readDelivery(id) {
    const file = deliveryPath(id);
    const key = statKey(file);
    const hit = key ? parseCache.get(file) : null;
    let rec;
    if (hit && hit.key === key) rec = hit.rec;
    else {
      const got = readJson(file);
      if (!got.ok) { parseCache.delete(file); return { ok: false, status: got.kind, file, error: got.error }; }
      rec = got.data;
      if (key) parseCache.set(file, { key: key, rec: rec });
    }
    // 读路径只做内存升级，不落盘：query 一次可能迁移上百条，这里写文件既没有锁，
    // 又会让「只读查询」变成写操作（审查 P2-8）。旧记录等下次真正保存时再升级。
    const mig = migrateRec(rec);
    return { ok: true, rec: mig.rec, file };
  }

  function writeDelivery(rec) {
    const id = rec && rec.id;
    const file = deliveryPath(id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    /* 写入口盖契约版本：新记录不需要记得这件事，读到旧的自然升级 */
    const out = Object.assign({}, rec, { schema: SCHEMA });
    const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    parseCache.delete(file);
    return file;
  }

  function removeDelivery(id) {
    try { parseCache.delete(deliveryPath(id)); } catch { /* 路径不合法 */ }
    try { fs.unlinkSync(deliveryPath(id)); return true; } catch (e) { return e && e.code === 'ENOENT'; }
  }

  function readLegacy(date) {
    const file = legacyPath(date);
    /* 老日文件同样吃解析缓存：面板轮询时它和交付文件一样会被反复读 */
    const key = statKey(file);
    if (!key) { parseCache.delete(file); return { status: 'missing', file, reports: [] }; }
    const hit = parseCache.get(file);
    let data;
    if (hit && hit.key === key) data = hit.rec;
    else {
      const got = readJson(file);
      if (!got.ok) { parseCache.delete(file); return { status: got.kind, file, reports: [], error: got.error }; }
      data = got.data;
      if (data && Array.isArray(data.reports)) parseCache.set(file, { key: key, rec: data });
    }
    if (!data || !Array.isArray(data.reports)) {
      parseCache.delete(file);
      return { status: 'corrupt', file, reports: [], error: '日文件缺少 reports 数组' };
    }
    return { status: 'ok', file, reports: data.reports };
  }

  /* 老日文件整份搬成新布局。幂等：已存在的交付文件不覆盖。
     全部写完才把老文件挪进 _legacy/——中途失败老文件还在，不会两头都不是。 */
  function splitLegacyDay(date) {
    if (!DATE_RE.test(String(date || ''))) throw new Error('日期不合法：' + date);
    const legacy = readLegacy(date);
    if (legacy.status === 'missing') return { status: 'missing', split: 0 };
    if (legacy.status !== 'ok') return { status: legacy.status, split: 0, file: legacy.file, error: legacy.error };
    let split = 0;
    const ids = [];
    for (const r of legacy.reports) {
      if (!r || typeof r !== 'object') continue;
      const id = ID_RE.test(String(r.id || '')) ? String(r.id) : fallbackId(date, r);
      const rec = Object.assign({}, r, { id: id });
      if (!rec.created_at) rec.created_at = new Date().toISOString();
      const exists = fs.existsSync(deliveryPath(id));
      if (!exists) { writeDelivery(rec); split++; }
      ids.push(id);
    }
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.renameSync(legacy.file, path.join(legacyDir, date + '.json'));
    parseCache.delete(legacy.file);
    return { status: 'ok', split: split, ids: ids, file: legacy.file };
  }

  /* 拆一天 = 老日文件 + 该日期下的交付文件（同 id 时交付文件优先） */
  function readDay(date) {
    const warns = [];
    let corrupt = 0;
    const corruptFiles = [];
    const byId = new Map();
    const legacy = readLegacy(date);
    if (legacy.status === 'corrupt') { corrupt++; corruptFiles.push(path.basename(legacy.file)); warns.push('老日文件 ' + path.basename(legacy.file) + ' 已损坏（' + legacy.error + '）：该日只剩新布局里的交付'); }
    else if (legacy.status === 'io') return { status: 'error', reports: [], warns: warns, corrupt: 0, error: legacy.error, legacy: legacy };
    if (legacy.status === 'ok') {
      for (const r of legacy.reports) {
        if (!r || typeof r !== 'object') continue;
        const id = ID_RE.test(String(r.id || '')) ? String(r.id) : fallbackId(date, r);
        byId.set(id, Object.assign({}, r, { id: id }));
      }
    }
    for (const id of listDeliveryIdsInMonth(date.slice(0, 7))) {
      if (idDate(id) !== date) continue;
      const got = readDelivery(id);
      if (!got.ok) { corrupt++; corruptFiles.push(path.basename(got.file)); warns.push('交付文件 ' + path.basename(got.file) + ' 读不出来（' + (got.error || got.status) + '），跳过'); continue; }
      byId.set(id, Object.assign({ date: date }, got.rec, { id: id }));
    }
    const reports = Array.from(byId.values());
    return { status: reports.length ? 'ok' : (corrupt ? 'ok' : 'missing'), reports: reports, warns: warns, corrupt: corrupt, corruptFiles: corruptFiles, legacy: legacy };
  }

  function listDates() {
    const set = new Set();
    let files = [];
    try { files = fs.readdirSync(reportsDir); } catch { /* 还没有数据目录 */ }
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      const d = f.slice(0, 10);
      if (DATE_RE.test(d) && f === d + '.json') set.add(d);
    }
    for (const id of listDeliveryIds()) set.add(idDate(id));
    return Array.from(set).sort().reverse();
  }

  /* 交付发生时间（毫秒）：occurred_at → 同日的 created_at（保住当天的时刻）→ 当天零点。
     回填报告的 created_at 是导入时刻（日期和交付日不同），那种情况不能拿它当交付时间。
     「同日」「零点」都按北京日期算（dates.js）：created_at 是 UTC ISO，云端 UTC runner
     上用本地时区判同日会把北京 0~8 点的交付判成前一天，排序跟着错位。 */
  function effectiveMs(r, date) {
    const occ = Date.parse(r && r.occurred_at ? r.occurred_at : '');
    if (Number.isFinite(occ)) return occ;
    const created = Date.parse(r && r.created_at ? r.created_at : '');
    if (Number.isFinite(created)) {
      if (shanghaiDay(r.created_at) === date) return created;
    }
    return shanghaiMidnight(date);
  }

  /* 全量查询：面板与扫描器都走这里，读法只有一种。
     months：['2026-11', ...] 把日期（legacy 日文件与月份目录同口径）限定在指定月份——
     日报跨日臂只需要目标月 ±1，不用为一天的补发 stat 全部历史文件 */
  function query(opts) {
    opts = opts || {};
    const from = opts.from || '';
    const to = opts.to || '';
    const session = opts.session || '';
    const sinceMs = typeof opts.sinceMs === 'number' ? opts.sinceMs : null;
    const months = Array.isArray(opts.months) && opts.months.length ? opts.months : null;
    const limit = typeof opts.limit === 'number' && opts.limit > 0 ? opts.limit : Infinity;
    const out = [];
    let skipped = 0;
    const corruptFiles = [];
    const dates = listDates();
    /* sinceMs 过滤时顺带把日期范围之外的月份跳过：否则「近 60 天」也要 stat 全部历史文件。
       「since 是哪天」按北京日期算（云端 UTC runner 上本地日期会早 8 小时，月初的月份可能被误跳） */
    const sinceDate = sinceMs !== null ? shanghaiDay(new Date(sinceMs).toISOString()) : '';
    for (const date of dates) {
      if (from && date < from) continue;
      if (to && date > to) continue;
      if (sinceDate && date < sinceDate) continue;
      if (months && !months.includes(date.slice(0, 7))) continue;
      const day = readDay(date);
      if (day.status === 'error') { skipped++; continue; }
      if (day.corrupt) { skipped += day.corrupt; for (const f of (day.corruptFiles || [])) corruptFiles.push(f); }
      for (const r of day.reports) {
        if (session && r.session !== session) continue;
        /* 过滤用的「时间」= 交付发生时间。回填报告的 created_at 是导入时刻（107/129 份和交付日
           不在同一天），拿它过滤会把 9 月的交付当成「近 30 天」。没有 occurred_at 就退回 date 的
           当天零点——粗，但落在对的日期上。 */
        const t = effectiveMs(r, date);
        if (sinceMs !== null && (!Number.isFinite(t) || t < sinceMs)) continue;
        out.push(Object.assign({ date: date }, r));
      }
    }
    out.sort(function (a, b) {
      const ta = effectiveMs(a, a.date);
      const tb = effectiveMs(b, b.date);
      if (ta === tb) return String(b.id || '').localeCompare(String(a.id || ''));
      if (!Number.isFinite(ta)) return 1;
      if (!Number.isFinite(tb)) return -1;
      return tb - ta;
    });
    const total = out.length;
    return { reports: out.slice(0, limit), total: total, skipped: skipped, corruptFiles: corruptFiles };
  }

  function quarantine(file) {
    if (!file) return null;
    for (let i = 1; i < 1000; i++) {
      const dest = file + '.corrupt-' + Date.now() + (i > 1 ? '-' + i : '');
      try { fs.renameSync(file, dest); return dest; } catch { /* 换一个名字再来 */ }
    }
    return null;
  }

  /* 一天一把锁：同一日的写串行化（丢件 bug 的就地修复，见 v0.7） */
  function withLock(date, fn) {
    fs.mkdirSync(reportsDir, { recursive: true });
    const lock = path.join(reportsDir, date + '.lock');
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      let fd = null;
      try { fd = fs.openSync(lock, 'wx'); }
      catch (e) {
        if (e && e.code === 'EEXIST') {
          try {
            const st = fs.statSync(lock);
            if (Date.now() - st.mtimeMs > LOCK_STALE_MS) { fs.unlinkSync(lock); continue; }
          } catch { continue; }
          if (Date.now() > deadline) {
            const err = new Error('日文件 ' + date + ' 正被另一个会话写入（锁超过 ' + LOCK_WAIT_MS + 'ms 未释放），稍后重试');
            err.code = 'ELOCKED';
            throw err;
          }
          sleepSync(15);
          continue;
        }
        throw e;
      }
      try { return fn(); }
      finally {
        try { fs.closeSync(fd); } catch { /* 已关闭 */ }
        try { fs.unlinkSync(lock); } catch { /* 已被回收 */ }
      }
    }
  }

  return {
    dataDir: root, reportsDir: reportsDir, legacyDir: legacyDir,
    idDate: idDate, deliveryPath: deliveryPath, legacyPath: legacyPath,
    listDeliveryIds: listDeliveryIds, readDelivery: readDelivery, writeDelivery: writeDelivery, removeDelivery: removeDelivery,
    readLegacy: readLegacy, splitLegacyDay: splitLegacyDay, readDay: readDay, listDates: listDates, query: query,
    quarantine: quarantine, withLock: withLock, migrateRec: migrateRec, SCHEMA: SCHEMA
  };
}

module.exports = { open: open, DATE_RE: DATE_RE, ID_RE: ID_RE, MONTH_RE: MONTH_RE, fallbackId: fallbackId };
