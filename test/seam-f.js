'use strict';
/* 缝 F：兜底扫描器 tools/scan-sessions.js。
 * 造临时 sessions 目录（单帧 zlib 压缩 + 双帧拼接走 zstd CLI 回退），验证判定档位与 JSON 明细。 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const assert = require('assert');

const SCANNER = path.join(__dirname, '..', 'tools', 'scan-sessions.js');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-f-'));
const SESS = path.join(TMP, 'sessions', '--D-test--');
const DATA = path.join(TMP, 'data');
fs.mkdirSync(SESS, { recursive: true });
fs.mkdirSync(path.join(DATA, 'reports'), { recursive: true });

function line(o) { return JSON.stringify(o) + '\n'; }
function mkSession(dir, header, events, file) {
  fs.mkdirSync(dir, { recursive: true });
  const text = line(Object.assign({ type: 'session', version: 4, id: dir.split(path.sep).pop(), createdAt: 1790000000000, cwd: 'D:\\dsh', delegationDepth: 0 }, header)) + events.join('');
  fs.writeFileSync(path.join(dir, file || 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(text, 'utf8')));
  return text;
}
const userMsg = (t) => line({ type: 'user/message', seq: 1, time: 1790000100000, data: { content: [{ type: 'text', text: t }], source: { kind: 'user' }, role: 'user' } });
const sysMsg = (t) => line({ type: 'user/message', seq: 2, time: 1790000100001, data: { content: [{ type: 'text', text: t }], source: { kind: 'runtime-context' }, role: 'user' } });
const asstMsg = (t) => line({ type: 'assistant/message', seq: 3, time: 1790000200000, data: { message: { role: 'assistant', content: [{ type: 'text', text: t }] } } });
const toolCall = (name, args) => line({ type: 'tool/call', seq: 4, time: 1790000300000, data: { name, arguments: JSON.stringify(args) } });

/* 会话一：交付级（3 次文件写 + 2 轮真实用户）→ 建议回填 */
mkSession(path.join(SESS, 'session-aaaa1111-0000-0000-0000-000000000001'), { id: 'session-aaaa1111-0000-0000-0000-000000000001' }, [
  userMsg('帮我实现词法分析器'), sysMsg('系统注入不应计入'),
  asstMsg('已实现并测试通过，共 400 字。' + '细节'.repeat(100)),
  toolCall('write', { file_path: 'a.js' }), toolCall('write', { file_path: 'b.js' }), toolCall('write', { file_path: 'c.js' }),
  userMsg('再跑一下测试'), asstMsg('测试全绿。')
]);
/* 会话二：纯问答（助手文本不足 3000 字）→ 无需复盘 */
mkSession(path.join(SESS, 'session-bbbb2222-0000-0000-0000-000000000002'), { id: 'session-bbbb2222-0000-0000-0000-000000000002' }, [
  userMsg('什么是两阶段法'), asstMsg('两阶段法是……两百字解释。')
]);
/* 会话三：子代理（delegationDepth 1）→ 跳过 */
mkSession(path.join(SESS, 'session-cccc3333-0000-0000-0000-000000000003'), { id: 'session-cccc3333-0000-0000-0000-000000000003', delegationDepth: 1 }, [
  userMsg('子代理任务'), asstMsg('done')
]);
/* 会话四：双帧拼接（zlib 单帧解不全 → 必须 zstd CLI 回退）；git 提交 → 建议回填 */
const d4 = path.join(SESS, 'session-dddd4444-0000-0000-0000-000000000004');
fs.mkdirSync(d4, { recursive: true });
const f1 = zlib.zstdCompressSync(Buffer.from(line({ type: 'session', version: 4, id: 'session-dddd4444-0000-0000-0000-000000000004', createdAt: 1790000000000, cwd: 'D:\\dsh', delegationDepth: 0 }) + userMsg('修个 bug') + asstMsg('已修复并提交。'), 'utf8'));
const f2 = zlib.zstdCompressSync(Buffer.from(toolCall('ops_bash', { command: 'git commit -m fix' }) + asstMsg('完成。'), 'utf8'));
fs.writeFileSync(path.join(d4, 'session.v4.jsonl.zstd'), Buffer.concat([f1, f2]));
/* 裸 UUID 目录：非用户对话，不进入扫描 */
mkSession(path.join(SESS, 'eeee5555-0000-0000-0000-000000000005'), { id: 'eeee5555-0000-0000-0000-000000000005', delegationDepth: 1 }, [userMsg('x')], 'session.jsonl.zstd');
/* 已有复盘的会话：data 侧给一份报告 */
fs.writeFileSync(path.join(DATA, 'reports', '2026-11-26.json'), JSON.stringify({ date: '2026-11-26', reports: [{ id: 'r1', session: 'session-ffff6666-0000-0000-0000-000000000006' }] }));
mkSession(path.join(SESS, 'session-ffff6666-0000-0000-0000-000000000006'), { id: 'session-ffff6666-0000-0000-0000-000000000006' }, [
  userMsg('做点东西'), asstMsg('完成。'), toolCall('write', { file_path: 'x.js' })
]);

const jsonOut = path.join(TMP, 'scan.json');
const r = spawnSync(process.execPath, [SCANNER, '--sessions-dir', path.join(TMP, 'sessions'), '--data-dir', DATA, '--json', jsonOut, '--out', path.join(TMP, 'scan.md')], { encoding: 'utf8' });

const hasCli = spawnSync('zstd', ['--version']).status === 0;
let passed = 0;
const ok = (cond, label) => { assert.ok(cond, label); passed++; };
ok(r.status === 0, '扫描器退出码 0（stderr: ' + (r.stderr || '').slice(0, 200) + '）');
const detail = JSON.parse(fs.readFileSync(jsonOut, 'utf8'));
const byId = {};
for (const row of detail.rows) byId[row.stats.id] = row;
ok(Object.keys(byId).length === 5, '只扫 session-* 目录：5 个会话入表（裸 UUID 除外）');
ok(byId['session-aaaa1111-0000-0000-0000-000000000001'].verdict === 'backfill', '3 次文件写 + 2 轮用户 → 建议回填');
ok(byId['session-aaaa1111-0000-0000-0000-000000000001'].stats.userTurns === 2, '系统注入不计入用户轮');
ok(byId['session-bbbb2222-0000-0000-0000-000000000002'].verdict === 'skip', '小问答 → 无需复盘');
ok(byId['session-cccc3333-0000-0000-0000-000000000003'].verdict === 'subagent', 'delegationDepth=1 → 子代理');
if (hasCli) ok(byId['session-dddd4444-0000-0000-0000-000000000004'].verdict === 'backfill', '双帧会话经 zstd CLI 回退后正确判定'); else console.log('  （无 zstd CLI，跳过多帧判定断言）');
if (hasCli) ok(byId['session-dddd4444-0000-0000-0000-000000000004'].stats.gitCommits === 1, '第二帧里的 git commit 被读到（回退成功）'); else console.log('  （无 zstd CLI，跳过多帧回退断言）');
ok(byId['session-ffff6666-0000-0000-0000-000000000006'].verdict === 'has', 'data 侧有报告 → 已有复盘');
ok(detail.fupanTotal === 1 && detail.orphans.length === 0, '复盘索引计数正确');
const md = fs.readFileSync(path.join(TMP, 'scan.md'), 'utf8');
ok(md.includes('建议回填 2') && md.includes('已有 1') && md.includes('无需 1') && md.includes('子代理 1'), 'Markdown 汇总行计数正确');
ok(md.includes('词法分析器'), '标题摘录进入表格');
console.log('SEAM F: ' + passed + ' PASS');
process.exit(0);