'use strict';
/* 缝 F：兜底扫描器 tools/scan-sessions.js。
 * 造临时 sessions 目录（单帧 zlib 压缩 + 双帧拼接走 zstd CLI 回退），验证判定档位与 JSON 明细。 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const assert = require('assert');

/* Node <22.15 没有 zlib.zstdCompressSync（zstd 内置解码是 22.15 才加的）。
 * 没有它连样例会话都造不出来，明确 SKIP，别让 CI 在能力缺失的 Node 上误报功能坏。 */
if (typeof zlib.zstdCompressSync !== 'function') {
  console.log('SEAM F: SKIP（node ' + process.version + ' 无 zlib.zstdCompressSync：zstd 会话扫描需要 Node ≥22.15 或 PATH 上的 zstd CLI）');
  process.exit(0);
}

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
const scanner = require('../tools/scan-sessions.js');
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
/* v0.9：多帧识别（以前没有 zstd CLI 时，单帧解码只读到开头，校验恰好通过，整场对话被读成 0） */
const oneFrame = zlib.zstdCompressSync(Buffer.from('{"a":1}\n', 'utf8'));
ok(scanner.countZstdFrames(oneFrame) === 1, '单帧文件数出 1 帧');
ok(scanner.countZstdFrames(Buffer.concat([oneFrame, oneFrame])) === 2, '双帧拼接数出 2 帧');
ok(scanner.countZstdFrames(Buffer.from('not zstd')) === 0, '非 zstd 字节数出 0 帧');
if (hasCli) {
  const truncated = Buffer.concat([f1, f2.subarray(0, Math.max(4, f2.length - 6))]);
  const tf = path.join(TMP, 'trunc.zstd');
  fs.writeFileSync(tf, truncated);
  const dec = scanner.decodeSessionFile(tf);
  ok(dec.via === 'cli-partial' && dec.truncatedPossible === true && dec.text.indexOf('修个 bug') >= 0, '尾部被截断时用已解出的完整行（不再整份丢弃）');
}

/* v0.9：回填漏 summary / 不判 isError（以前 summary 永远空，真因被 JSON 语法错顶掉） */
const BACKFILL = path.join(__dirname, '..', 'tools', 'backfill-reports.js');
const bfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-f-bf-'));
fs.mkdirSync(path.join(bfDir, 'reports'), { recursive: true });
const manifest = path.join(bfDir, 'manifest.json');
fs.writeFileSync(manifest, JSON.stringify([{
  session: 'session-9999', date: '2026-09-15', title: '回填的交付', summary: '一句话结论必须在',
  stages: { what: '回填内容' }, provenance: '兜底回填', occurred_at: '2026-09-15T10:00:00+08:00'
}]));
const bf = spawnSync(process.execPath, [BACKFILL, manifest, '--data-dir', bfDir], { encoding: 'utf8' });
ok(bf.status === 0 && /\[ok\]/.test(bf.stdout), '回填导入成功（status=' + bf.status + ' out=' + (bf.stdout || '').slice(-160) + ' err=' + (bf.stderr || '').slice(-160) + '）');
const storage = require('../server/storage.js').open(bfDir);
const bfRec = storage.readDay('2026-09-15').reports[0];
ok(bfRec && bfRec.summary === '一句话结论必须在', '回填把 summary 一起传进去了（以前漏传，124/127 份空）');
ok(bfRec && bfRec.source === 'backfill', '回填标了 source=backfill');

const badManifest = path.join(bfDir, 'bad.json');
fs.writeFileSync(badManifest, JSON.stringify([{ session: 's', date: '2099-01-01', title: '未来日期', summary: 'x', stages: { what: 'x' }, provenance: 'p' }]));
const bfBad = spawnSync(process.execPath, [BACKFILL, badManifest, '--data-dir', bfDir], { encoding: 'utf8' });
ok(bfBad.status === 1 && /服务端拒绝/.test(bfBad.stderr) && !/Unexpected token/.test(bfBad.stderr), '服务端校验失败报真因（不再伪装成 JSON 语法错）');

console.log('SEAM F: ' + passed + ' PASS');
process.exit(0);