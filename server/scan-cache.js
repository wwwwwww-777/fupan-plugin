'use strict';
/* 会话扫描缓存（ADR 0009）：会话日志是真相，本文件只是可丢弃的派生结果。
 * 不存报告/决策/marker；损坏、版本不符、权限失败都退回"重扫"，绝不阻断查询。
 * 只有 dirty 才写盘：面板/查询重复调用不会反复改缓存文件。 */
const fs = require('fs');
const path = require('path');

const CACHE_VERSION = 2;

function isEntry(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v) && typeof v.key === 'string';
}

class ScanCache {
  constructor(file) {
    this.file = file || '';
    this.entries = new Map();
    this.dirty = false;
    if (this.file) this._load();
  }

  _load() {
    let obj;
    try { obj = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return; }
    if (!obj || typeof obj !== 'object') return;
    const version = Number(obj.version);
    /* v1 的 entry 形状与 v2 兼容：读入后标 dirty，下次查询顺手写成 v2。 */
    if (version !== 1 && version !== CACHE_VERSION) return;
    for (const [key, entry] of Object.entries(obj.entries || {})) {
      if (isEntry(entry)) this.entries.set(key, entry);
    }
    if (version === 1) this.dirty = true;
  }

  get(full) {
    return this.entries.get(full);
  }

  set(full, entry) {
    if (!isEntry(entry)) throw new Error('cache entry 必须含 string key');
    this.entries.set(full, Object.assign({ at: Date.now() }, entry));
    this.dirty = true;
  }

  get size() {
    return this.entries.size;
  }

  /** 只有 dirty 才写；tmp + rename 原子替换；失败只影响下次冷启动。 */
  flush() {
    if (!this.file || !this.dirty) return false;
    const tmp = this.file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({
        version: CACHE_VERSION,
        updatedAt: new Date().toISOString(),
        entries: Object.fromEntries(this.entries)
      }), 'utf8');
      fs.renameSync(tmp, this.file);
      this.dirty = false;
      return true;
    } catch {
      try { fs.unlinkSync(tmp); } catch { /* 清不掉也不影响结果 */ }
      return false;
    }
  }
}

module.exports = { ScanCache, CACHE_VERSION };
