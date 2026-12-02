'use strict';
/* 兜底扫描（ADR 0002 预留的 v2 缺口补齐）：扫描 DSH 会话日志，评估哪些对话有「漏网交付」——
 * 干了真活却没有复盘报告的会话。产出：Markdown 判定表 + 可选 JSON 明细（含回填候选的摘录）。
 * 判定档位：
 *   subagent   子代理会话（delegationDepth>0，不是用户对话，跳过）
 *   has        已有复盘（data-dir 里能按 session id 查到报告）
 *   backfill   缺复盘·建议回填（有 git 提交，或文件写入 ≥3 且用户轮 ≥2）
 *   review     结论级·待人工判断（助手输出文本 ≥3000 字且用户轮 ≥2，但没有落盘动作）
 *   skip       无需复盘（交互规模/产出不足）
 * 用法：node tools/scan-sessions.js [--sessions-dir DIR] [--data-dir DIR] [--slug NAME] [--json OUT.json] [--out OUT.md]
 * 依赖：Node 内置 zlib 解单帧 zstd；DSH 在线会话是多帧流式写入，回退 zstd CLI（缺失则标 decode-fail）。 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const cp = require('child_process');
/* 日期口径（v0.15.1）：北京日期，与日报/面板一致 */
const { shanghaiDay } = require('../server/dates.js');

function parseArgs(argv) {
  const a = { json: null, out: null, slug: null, sessionsDir: null, dataDir: null };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--json') a.json = argv[++i];
    else if (t === '--out') a.out = argv[++i];
    else if (t === '--slug') a.slug = argv[++i];
    else if (t === '--sessions-dir') a.sessionsDir = argv[++i];
    else if (t === '--data-dir') a.dataDir = argv[++i];
    else { console.error('未知参数: ' + t); process.exit(2); }
  }
  return a;
}

function defaultSessionsDir() {
  if (process.env.DSH_SESSIONS_DIR) return process.env.DSH_SESSIONS_DIR;
  if (process.env.DSH_PROFILE_DIR) return path.join(path.dirname(path.dirname(path.resolve(process.env.DSH_PROFILE_DIR))), 'sessions');
  return path.join(os.homedir(), '.dsh', 'sessions');
}

/* 解码 .jsonl.zstd。DSH 的会话文件是多帧流式追加：Node zlib 只解得出第一帧，
 * 且第一帧本身就是合法 JSONL（校验无法识别截断），因此 zstd CLI 可用时一律走 CLI；
 * CLI 缺失才降级 zlib（此时多帧会话只能读到首帧，明确标注）。 */
let zstdCliState = null; // null=未探测
function zstdCliAvailable() {
  if (zstdCliState === null) {
    try { const v = cp.spawnSync('zstd', ['--version'], { timeout: 10000 }); zstdCliState = v.status === 0 ? 'ok' : 'missing'; }
    catch (e) { zstdCliState = 'missing'; }
  }
  return zstdCliState === 'ok';
}
/* zstd 帧魔数 0x28B52FFD。数一下有几个：多帧文件用单帧 zlib 解码只会拿到开头，
   而开头恰好也是合法 JSONL —— 校验无法识别，于是整场对话被静默读成"0 轮工具调用"。 */
function countZstdFrames(buf) {
  let n = 0;
  for (let i = 0; i + 3 < buf.length; i++) {
    if (buf[i] === 0x28 && buf[i + 1] === 0xB5 && buf[i + 2] === 0x2F && buf[i + 3] === 0xFD) n++;
  }
  return n;
}

function decodeSessionFile(file) {
  const buf = fs.readFileSync(file);
  const frames = countZstdFrames(buf);
  if (zstdCliAvailable()) {
    const r = cp.spawnSync('zstd', ['-dc', file], { maxBuffer: 1024 * 1024 * 1024 });
    const out = r.stdout ? r.stdout.toString('utf8') : '';
    if (r.status === 0 && out) return { text: out, via: 'cli', frames: frames };
    /* 会话正在写入时 CLI 会以 "premature end" 退出，但已经解出来的完整行是真的：
       整份丢掉等于把"刚干完活"的会话判成无需复盘（最该回填的那种）。 */
    if (out && out.indexOf('\n') > 0) {
      const cut = out.slice(0, out.lastIndexOf('\n') + 1);
      if (cut.trim()) return { text: cut, via: 'cli-partial', frames: frames, truncatedPossible: true };
    }
    throw new Error('zstd CLI 解码失败: ' + (r.stderr ? r.stderr.toString().slice(0, 120) : 'exit ' + r.status));
  }
  if (frames > 1) {
    throw new Error('多帧会话（' + frames + ' 帧）且没有 zstd CLI：单帧解码只能读开头，宁可标"读不出"也不假装读完（把 zstd 放上 PATH 或设 FUPAN_ZSTD）');
  }
  const one = zlib.zstdDecompressSync(buf).toString('utf8');
  const lines = one.split('\n');
  let ok = lines.length > 1 && one.endsWith('\n');
  if (ok) { try { JSON.parse(lines[lines.length - 2]); } catch (e) { ok = false; } }
  if (!ok) throw new Error('无 zstd CLI 且 zlib 单帧解码不完整（疑似多帧会话被截断）');
  return { text: one, via: 'zlib-single-frame', frames: frames, truncatedPossible: true };
}

function textOfContent(content) {
  if (!Array.isArray(content)) return '';
  let s = '';
  for (const c of content) if (c && c.type === 'text' && typeof c.text === 'string') s += c.text;
  return s;
}

function clip(s, n) { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; }

function scanSessionDir(dir) {
  const files = fs.readdirSync(dir).filter(f => /^session(\.v\d+)?\.jsonl\.zstd$/.test(f)).sort();
  if (!files.length) return null;
  const file = files[files.length - 1]; // v4 优先（排序后 v4 > v1）
  const full = path.join(dir, file);
  let text; try { text = decodeSessionFile(full).text; } catch (e) { return { error: e.message, bytes: fs.statSync(full).size, dir: path.basename(dir) }; }
  const s = {
    dir: path.basename(dir), id: '', version: 0, createdAt: 0, lastTime: 0, delegationDepth: 0, cwd: '',
    title: '', userTurns: 0, assistantMsgs: 0, assistantTextChars: 0, toolCalls: 0,
    fileWrites: 0, scriptWrites: 0, bashRuns: 0, gitCommits: 0, fupanSaves: 0, changesEvents: 0,
    bytes: fs.statSync(full).size, lines: 0, firstUser: '', lastAssistant: '', userMsgs: []
  };
  let firstUserTaken = false; let lastAssistantText = '';
  for (const line of text.split('\n')) {
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch (e) { continue; }
    s.lines++;
    if (o.time && o.time > s.lastTime) s.lastTime = o.time;
    if (o.type === 'session') { s.id = o.id || s.dir; s.version = o.version; s.createdAt = o.createdAt || 0; s.delegationDepth = o.delegationDepth || 0; s.cwd = o.cwd || ''; continue; }
    if (o.type === 'session/title') { const t = o.data && o.data.title; if (t) s.title = t; continue; }
    if (o.type === 'workspace/changes') { s.changesEvents++; continue; }
    if (o.type === 'user/message') {
      const d = o.data || {};
      const kind = (d.source && d.source.kind) || '';
      if (kind !== 'user') continue; // 排除 approval/runtime-context/nudge 等系统注入
      s.userTurns++;
      const t = textOfContent(d.content);
      if (t) { s.userMsgs.push(clip(t, 200)); if (!firstUserTaken) { s.firstUser = clip(t, 300); firstUserTaken = true; } }
      continue;
    }
    if (o.type === 'assistant/message') {
      s.assistantMsgs++;
      const t = textOfContent((o.data && o.data.message && o.data.message.content) || []);
      s.assistantTextChars += t.length;
      if (t) lastAssistantText = t; // 保留最后一条有文本的助手消息
      continue;
    }
    if (o.type === 'tool/call') {
      s.toolCalls++;
      const d = o.data || {};
      const name = d.name || '';
      if (name === 'write' || name === 'edit' || name === 'str_replace_editor') s.fileWrites++;
      if (name === 'ops_bash' || name === 'run_code') s.bashRuns++;
      if (name === 'mcp__fupan__save_report') s.fupanSaves++;
      if (name === 'run_code' && /writeFileSync|mkdirSync/.test(typeof d.arguments === 'string' ? d.arguments : '')) s.scriptWrites++;
      const args = typeof d.arguments === 'string' ? d.arguments : '';
      if (/git\s+commit/.test(args)) s.gitCommits++;
      continue;
    }
  }
  s.lastAssistant = clip(lastAssistantText, 700);
  s.userMsgs = s.userMsgs.slice(0, 5);
  return s;
}

/* 已有复盘的索引也走 server/storage.js：老日文件与新布局（每交付一文件）都能读，
   扫描器不会因为别人换了存储布局就把「已有复盘」判成「缺复盘」。 */
function loadFupanIndex(dataDir) {
  const bySession = new Map(); const orphans = []; let total = 0;
  const res = require('../server/storage').open(dataDir).query({ limit: 1000000 });
  for (const r of res.reports) {
    total++;
    const sid = r.session || '';
    if (!sid) { orphans.push({ id: r.id, file: r.date }); continue; }
    if (!bySession.has(sid)) bySession.set(sid, []);
    bySession.get(sid).push(r.id);
  }
  return { bySession, orphans, total };
}

function verdictOf(s, nReports) {
  if (s.delegationDepth > 0) return 'subagent';
  if (nReports > 0) return 'has';
  if (s.gitCommits > 0 || (s.fileWrites + (s.scriptWrites || 0) >= 3 && s.userTurns >= 2)) return 'backfill';
  if (s.assistantTextChars >= 3000 && s.userTurns >= 2) return 'review';
  return 'skip';
}

const VERDICT_LABEL = { subagent: '子代理', has: '已有复盘', backfill: '缺复盘·建议回填', review: '结论级·待判断', skip: '无需复盘' };

function main() {
  const args = parseArgs(process.argv.slice(2));
  const sessionsDir = args.sessionsDir || defaultSessionsDir();
  const dataDir = args.dataDir || (process.env.FUPAN_DATA_DIR || path.join(os.homedir(), '.dsh-fupan'));
  const fupan = loadFupanIndex(dataDir);
  const slugs = fs.readdirSync(sessionsDir).filter(n => {
    const p = path.join(sessionsDir, n); return fs.statSync(p).isDirectory() && fs.readdirSync(p).length > 0;
  });
  const rows = []; const failed = [];
  for (const slug of (args.slug ? [args.slug] : slugs)) {
    const dir = path.join(sessionsDir, slug);
    if (!fs.existsSync(dir)) { console.error('slug 不存在: ' + slug); process.exit(2); }
    for (const entry of fs.readdirSync(dir)) {
      if (!entry.startsWith('session-')) continue; // 裸 UUID 目录是子代理会话，但其 header 也会说明，双保险在 verdict
      const full = path.join(dir, entry);
      if (!fs.statSync(full).isDirectory()) continue;
      let s; try { s = scanSessionDir(full); } catch (e) { failed.push({ slug, entry, error: e.message }); continue; }
      if (!s) continue;
      if (s.error) { failed.push({ slug, entry, error: s.error }); continue; }
      const ids = fupan.bySession.get(s.id) || [];
      const verdict = verdictOf(s, ids.length);
      rows.push({ slug, verdict, reportIds: ids, stats: s });
    }
  }
  rows.sort((a, b) => b.stats.lastTime - a.stats.lastTime);
  const order = ['backfill', 'review', 'has', 'skip', 'subagent'];
  rows.sort((a, b) => order.indexOf(a.verdict) - order.indexOf(b.verdict) || b.stats.lastTime - a.stats.lastTime);
  const counts = {}; for (const r of rows) counts[r.verdict] = (counts[r.verdict] || 0) + 1;
  // Markdown 表
  const md = [];
  /* 表头日期用北京日期（以前 UTC，0~8 点跑扫描会标成昨天） */
  md.push('# 会话日志兜底扫描（' + require('../server/dates.js').shanghaiDay(new Date().toISOString()) + '）');
  md.push('');
  md.push('扫描根目录：`' + sessionsDir + '` · 复盘数据：`' + dataDir + '`');
  md.push('');
  md.push('统计：用户对话 ' + rows.length + ' 个（建议回填 ' + (counts.backfill || 0) + ' · 待判断 ' + (counts.review || 0) + ' · 已有 ' + (counts.has || 0) + ' · 无需 ' + (counts.skip || 0) + ' · 子代理 ' + (counts.subagent || 0) + '）· 解码失败 ' + failed.length + ' · 复盘报告共 ' + fupan.total + ' 份' + (fupan.orphans.length ? ' · ⚠ 无 session 报告 ' + fupan.orphans.length + ' 份' : ''));
  md.push('');
  md.push('| 判定 | 日期 | 标题 | 用户轮 | 助手文本 | 工具 | 文件写 | git | 复盘 | 会话 |');
  md.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) {
    const s = r.stats;
    const date = s.lastTime ? shanghaiDay(new Date(s.lastTime).toISOString()) : '?';
    md.push('| ' + VERDICT_LABEL[r.verdict] + ' | ' + date + ' | ' + clip(s.title || s.firstUser, 34) + ' | ' + s.userTurns + ' | ' + Math.round(s.assistantTextChars / 1000) + 'k | ' + s.toolCalls + ' | ' + s.fileWrites + ' | ' + s.gitCommits + ' | ' + r.reportIds.length + ' | ' + s.id.slice(8, 16) + ' |');
  }
  if (fupan.orphans.length) {
    md.push('');
    md.push('## ⚠ 无 session 的复盘报告（查不到归属会话）');
    for (const o of fupan.orphans) md.push('- ' + o.id + '（' + o.file + '）');
  }
  if (failed.length) {
    md.push('');
    md.push('## 解码失败的会话');
    for (const f of failed) md.push('- ' + f.slug + '/' + f.entry + '：' + f.error);
  }
  const out = md.join('\n');
  if (args.out) fs.writeFileSync(args.out, out); else console.log(out);
  if (args.json) {
    fs.writeFileSync(args.json, JSON.stringify({ generatedAt: Date.now(), sessionsDir, dataDir, counts, failed, rows, orphans: fupan.orphans, fupanTotal: fupan.total }, null, 2));
    console.error('JSON 明细已写入 ' + args.json);
  }
}
if (require.main === module) main();
else module.exports = { countZstdFrames: countZstdFrames, decodeSessionFile: decodeSessionFile, verdictOf: verdictOf };