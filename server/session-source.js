'use strict';
/* 会话目录的单一解析出口（ADR 0009）。
 * pending / reconcile / scan-sessions 都从这里取默认目录，避免三处环境变量解析漂移。
 * 只做路径与签名，不读 zstd、不碰复盘数据。 */
const fs = require('fs');
const os = require('os');
const path = require('path');

function defaultSessionsDir() {
  if (process.env.FUPAN_SESSIONS_DIR) return process.env.FUPAN_SESSIONS_DIR;
  if (process.env.DSH_SESSIONS_DIR) return process.env.DSH_SESSIONS_DIR;
  if (process.env.DSH_PROFILE_DIR) {
    return path.join(path.dirname(path.dirname(path.resolve(process.env.DSH_PROFILE_DIR))), 'sessions');
  }
  return path.join(os.homedir(), '.dsh', 'sessions');
}

/** 列出 sessionsDir/<group>/session-* 目录；空 group 跳过。 */
function listSessionDirs(sessionsDir) {
  const out = [];
  for (const group of fs.readdirSync(sessionsDir)) {
    const groupDir = path.join(sessionsDir, group);
    let st;
    try { st = fs.statSync(groupDir); } catch { continue; }
    if (!st.isDirectory()) continue;
    let entries;
    try { entries = fs.readdirSync(groupDir); } catch { continue; }
    if (entries.length === 0) continue;
    for (const name of entries.sort()) {
      if (!name.startsWith('session-')) continue;
      const full = path.join(groupDir, name);
      try { if (!fs.statSync(full).isDirectory()) continue; } catch { continue; }
      out.push({ group, name, full });
    }
  }
  return out;
}

/** 目录内每个文件的 name:mtimeMs:size 排序后做签名；maxMtime 供窗口过滤。 */
function sessionSignature(full) {
  let maxMtime = 0;
  const parts = [];
  for (const ent of fs.readdirSync(full, { withFileTypes: true })) {
    const st = fs.statSync(path.join(full, ent.name));
    if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
    parts.push(ent.name + ':' + st.mtimeMs + ':' + st.size);
  }
  parts.sort();
  return { maxMtime, key: parts.join('|') };
}

module.exports = { defaultSessionsDir, listSessionDirs, sessionSignature };
