'use strict';
/* 缝 A：save_report → 按日存储。真实子进程 + stdio JSON-RPC。 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const SERVER = path.join(__dirname, '..', 'server', 'mcp-server.js');
const PKG = require('../package.json');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-a-'));
const SESSION = 'session-seam-a';

const child = spawn(process.execPath, [SERVER], {
  env: Object.assign({}, process.env, { FUPAN_DATA_DIR: DATA_DIR, DSH_SESSION_ID: SESSION }),
  stdio: ['pipe', 'pipe', 'inherit']
});

let seq = 0;
const pending = new Map();
let orphans = 0; // 收到与任何 pending 都对不上的响应 → 说明服务器回了不该回的包
let buf = '';
child.stdout.on('data', (chunk) => {
  buf += chunk.toString('utf8');
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    const settle = pending.get(msg.id);
    if (settle) { pending.delete(msg.id); settle(msg); } else { orphans++; }
  }
});

function call(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, (msg) => (msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)));
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\n');
  });
}
const callTool = (name, args) => call('tools/call', { name, arguments: args });
/* 带 _meta 的调用：模拟 dsh 的 MCP 客户端（宿主在每次 tools/call 注入调用方会话 id） */
const callToolMeta = (name, args, sessionId) => call('tools/call', { name, arguments: args, _meta: { sessionId } });
const readTool = (r) => JSON.parse(r.content[0].text);

/* 「今天」与 server 同口径（北京日期）：CI 的 ubuntu runner 是 UTC，
   用本地日期会在 16:00-24:00 UTC 窗口与 server 盖的上海日期差一天 */
function todayStr() {
  return require('../server/dates.js').shanghaiToday();
}
const dayFile = () => path.join(DATA_DIR, 'reports', todayStr() + '.json');
/* v0.8 起交付是"一份一个文件"，测试不再直读日文件——走与被测代码同一条存储层 */
const storage = require('../server/storage');
const store = storage.open(DATA_DIR);
const readDayReports = (d) => store.readDay(d).reports;
const findRec = (d, id) => readDayReports(d).find((r) => r.id === id);

async function main() {
  let passed = 0;
  const ok = (cond, label) => { assert.ok(cond, label); passed++; };

  // -- initialize：版本一致性（v0.4 曾漂移到 0.2.0，回归测试）--
  const init = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'seam-a', version: '0' } });
  ok(init.protocolVersion === '2025-06-18', '已知协议版本原样回显');
  ok(init.serverInfo.version === PKG.version, 'serverInfo.version 与 package.json 一致（当前 ' + PKG.version + '）');
  const init2 = await call('initialize', { protocolVersion: '1999-01-01' });
  ok(init2.protocolVersion === '2024-11-05', '未知协议版本回退到已知白名单');

  // -- tools/list --
  const tools = await call('tools/list', {});
  const names = tools.tools.map((t) => t.name);
  ok(names.includes('save_report') && names.includes('list_reports') && names.includes('reject_report'), '三个工具已注册（保存 / 查询 / 打回）');

  // -- 合法保存 --
  const saved = readTool(await callTool('save_report', {
    title: '  缝A交付  ',
    stages: { what: ' 一句话 ', why: '没选 B，因为贵' },
    load_bearing: ['why'],
    provenance: 'seam-a 测试',
    methodology_tags: ['测试']
  }));
  ok(saved.ok === true && saved.duplicate === false, '合法保存成功');
  ok(saved.id.startsWith(todayStr() + '_'), 'id 以日期开头');
  const stored = findRec(todayStr(), saved.id);
  ok(stored.title === '缝A交付' && stored.stages.what === '一句话', '标题与内容 trim 后落盘');
  ok(stored.session === SESSION, '缺省 session 用 DSH_SESSION_ID 兜底');

  // -- v0.15.2 _meta 兜底：dsh 的 MCP 客户端在每次 tools/call 请求里注入 _meta.sessionId --
  const metaSaved = readTool(await callToolMeta('save_report', {
    title: '带 _meta 的保存',
    summary: '宿主注入会话 id 的链路通了',
    stages: { what: '模拟 dsh 在每次 tools/call 注入调用方会话 id。' },
    provenance: 'seam-a 测试'
  }, 'session-from-meta'));
  ok(metaSaved.ok === true, '_meta 调用保存成功');
  const metaStored = findRec(todayStr(), metaSaved.id);
  ok(metaStored.session === 'session-from-meta', '_meta.sessionId 兜底：不传 session 归到调用方会话（优先于环境变量）');

  // -- v0.11 质量分：可机器判定的六维（结构/结论/预算/why格式/凭据/反套话） --
  ok(saved.quality && typeof saved.quality.score === 'number', '保存返回体带质量分');
  ok(stored.quality && stored.quality.score === saved.quality.score, '质量分随报告落盘（读回来一致）');
  ok(saved.quality.score < 100 && saved.quality.issues.length > 0, '缺 summary 的报告不可能满分且给出待改项');
  const good = readTool(await callTool('save_report', {
    title: '质量分满分样例',
    summary: '让面板能按分数排出最差的十份',
    stages: {
      what: '给每份复盘打分，面板显示「质量 62」。',
      how: '保存时算六维分数，写进报告，面板只在卡片头显示一个数字。',
      why: '选可机器判定的六维（没选让模型自评）——因为模型自评永远给高分，分数要能被规则复核',
      verify: 'seam-a 断言逐维校验，npm test 全绿'
    },
    pivot: '原以为分数够用读者就不抱怨了，看到 v0.11 涨到 66 分仍被说「拿不到核心」，于是把判断转折和洞察做成必填字段',
    insight: '只量形式的评分，会训练出形式合规但没内容的报告',
    evidence: 'node test/seam-a.js → 质量分断言通过',
    provenance: 'seam-a 测试',
    session: 'session-seam-a-quality',
    methodology_tags: ['程序化验证']
  }));
  ok(good.quality.score >= 80, '结构完整 + 有凭据 + 有核心的报告 ≥ 80 分（实际 ' + good.quality.score + '）');
  ok(good.quality.dims.pivot === 25 && good.quality.dims.insight === 20, 'pivot 与 insight 各得满分（25 + 20）');
  ok(good.quality.dims.evidence === 15 && good.quality.dims.why === 10, '凭据 15 / why 10 为重配后的权重');
  const hollow = readTool(await callTool('save_report', {
    title: '形式满分没有核心',
    summary: '四问齐、有凭据，但读者拿不走任何判断',
    stages: {
      what: '给面板加一个数字。', how: '保存时算分写进报告。',
      why: '选可机器判定（没选自评）——因为自评永远给高分',
      verify: '断言通过'
    },
    evidence: 'node test/seam-a.js → PASS',
    provenance: 'seam-a 测试', session: 'session-seam-a-hollow'
  }));
  ok(hollow.quality.score <= 55, '四问齐全但无 pivot/insight 拿不到高分（实际 ' + hollow.quality.score + '）');
  ok(hollow.quality.issues.some((x) => /pivot/.test(x)) && hollow.quality.issues.some((x) => /insight/.test(x)), '待改项点名缺 pivot 与 insight');
  const dishonest = readTool(await callTool('save_report', {
    title: 'pivot 缺证据',
    summary: '写了原以为和于是，但没有看到什么',
    pivot: '原以为定时器够准，于是加了四个槽',
    insight: '定时器不可信就外包',
    stages: { what: '加了定时任务。' },
    provenance: 'seam-a 测试', session: 'session-seam-a-pivot'
  }));
  ok(dishonest.quality.dims.pivot < 25 && dishonest.quality.issues.some((x) => /pivot/.test(x)), 'pivot 缺证据只给部分分（是感想不是转折）');
  ok(dishonest.warnings.some((x) => /pivot/.test(x)), 'pivot 缺零件有具体警告');
  const badQ = readTool(await callTool('save_report', {
    title: '套话样例',
    stages: { what: '优化了体验，提升了性能。' },
    provenance: 'seam-a 测试',
    session: 'session-seam-a-quality'
  }));
  ok(badQ.quality.score <= 40, '只有一段 + 套话 + 无 summary 的报告 ≤ 40 分（实际 ' + badQ.quality.score + '）');
  ok(badQ.quality.issues.some((x) => /summary/.test(x)), '待改项点名缺 summary');
  ok(badQ.quality.issues.some((x) => /套话/.test(x)), '待改项点名套话');
  const claimNoEv = readTool(await callTool('save_report', {
    title: '宣称通过没凭据',
    summary: '这条让读者看不出凭什么信',
    stages: { what: '修好了登录问题。', verify: '已验证通过。' },
    provenance: 'seam-a 测试',
    session: 'session-seam-a-quality'
  }));
  ok(claimNoEv.quality.dims && claimNoEv.quality.dims.evidence === 0, '宣称通过但无 evidence → 凭据维 0 分');
  const vm = require(path.join(__dirname, '..', 'server', 'view-model.js'));
  const goodRec = findRec(todayStr(), good.id);
  const built = vm.buildViewModel([stored, goodRec]);
  const si = built.days[0].items.filter((x) => x.id === stored.id)[0];
  ok(si && si.quality && si.quality.score === stored.quality.score, '面板视图模型透出质量分');
  const gi = built.days[0].items.filter((x) => x.id === good.id)[0];
  ok(gi && gi.core === true && gi.pivot.length === 1 && /外包|洞察|形式/.test(gi.insight), '面板视图模型透出 pivot / insight / core 标记');

  // -- v0.11 打回闭环：读者说「这条不该进」→ 记录理由 → 下次保存回给写的人 --
  const rej = readTool(await callTool('reject_report', { id: saved.id, reason: '这条只有标题，等于没说' }));
  ok(rej.ok === true && rej.rejected.reason === '这条只有标题，等于没说', '打回成功并记录理由');
  const rejected = findRec(todayStr(), saved.id);
  ok(rejected.rejected && rejected.rejected.at, '打回标记落盘（不改原内容）');
  const afterRej = readTool(await callTool('save_report', {
    title: '打回后的下一份', summary: '让写的人当场看到上次为什么被打回',
    stages: { what: '保存时回带最近 3 条打回理由。', verify: 'seam-a 断言 hints 里有理由' },
    provenance: 'seam-a 测试', session: 'session-seam-a-reject'
  }));
  ok(Array.isArray(afterRej.hints) && afterRej.hints.some((x) => /等于没说/.test(x)), '下次保存的返回体带着打回理由');
  const badRej1 = await callTool('reject_report', { id: saved.id });
  ok(badRej1.isError === true && /reason/.test(badRej1.content[0].text), '打回缺理由被拒');
  const badRej2 = await callTool('reject_report', { id: 'nope_123', reason: 'x' });
  ok(badRej2.isError === true && /没找到/.test(badRej2.content[0].text), '打回未知 id 被拒');

  // -- 非法输入被拒 --
  const bad1 = await callTool('save_report', { stages: { what: 'x' }, provenance: 'p' });
  ok(bad1.isError === true && /缺标题/.test(bad1.content[0].text), '缺标题被拒');
  const bad2 = await callTool('save_report', { title: 't', stages: { what: 'x' } });
  ok(bad2.isError === true && /provenance/.test(bad2.content[0].text), '缺出处被拒');
  const bad3 = await callTool('save_report', { title: 't', provenance: 'p', stages: {} });
  ok(bad3.isError === true && /四问内容/.test(bad3.content[0].text), '四问全空被拒');

  // -- 幂等 --
  const beforeDup = readDayReports(todayStr()).length;
  const dup = readTool(await callTool('save_report', {
    title: '缝A交付', stages: { what: '一句话', why: '没选 B，因为贵' }, provenance: 'seam-a 测试'
  }));
  ok(dup.duplicate === true && dup.id === saved.id, '重复提交返回 duplicate + 原 id');
  ok(readDayReports(todayStr()).length === beforeDup, '重复提交没有重复入库');
  const evDup = readTool(await callTool('save_report', {
    title: '缝A交付', stages: { what: '一句话', why: '没选 B，因为贵' }, provenance: 'seam-a 测试',
    evidence: 'pnpm test → 42 passed', methodology_tags: ['测试']
  }));
  ok(evDup.duplicate === true && evDup.action === 'rewrite' && (evDup.changed_fields || []).includes('evidence'), '同核心但 evidence 不同：返回 rewrite 而不是静默吞掉');
  ok(evDup.id === saved.id, '差异判重仍指向原 id（带 id 覆写）');

  // -- 旧八阶段键：内容照收 + 警告（v0.4 会静默丢弃，回归测试）--
  const legacy = readTool(await callTool('save_report', {
    title: '旧格式交付', stages: { understanding: '背景', decision: '选 A' }, provenance: 'seam-a legacy'
  }));
  ok(legacy.ok === true, '旧格式键被接受');
  ok(/非四问/.test((legacy.warnings || []).join(';')), '对旧格式键给出警告');
  const legacyStored = findRec(todayStr(), legacy.id);
  ok(legacyStored.stages.understanding === '背景' && legacyStored.stages.decision === '选 A', '旧格式内容原样落盘');

  // -- v0.6 篇幅约束：只警告不拒绝 + summary 落盘 + 参与去重哈希 --
  const longSummary = '一句话结论'.repeat(14); // 70 字，超 60 预算
  const longWhy = '选 A（没选 B）——因为快，选 C（没选 D）——因为稳，选 E——因为省，选 F——因为全，选 G——因为短；'
    + '后面再补一段纯叙述用来把 why 顶过 100 字，验证整段一行会被点名——这段文字没有换行，也没有新的设计选择。';
  const longOne = readTool(await callTool('save_report', {
    title: '一段故意写得特别长的标题用来触发标题字数预算检查的交付件效果',
    summary: longSummary,
    stages: { what: '这'.repeat(150), why: longWhy },
    provenance: 'seam-a v0.6',
    methodology_tags: ['测试', '自己编的标签', '第二个编的', '第三个编的']
  }));
  ok(longOne.ok === true, 'v0.6 超预算/词表外只给警告，不拒绝保存');
  const lw = (longOne.warnings || []).join(';');
  ok(/summary 70 字/.test(lw), 'summary 超 60 字有警告');
  ok(/标题 30 字/.test(lw), '标题超 28 字有警告');
  ok(/what 段 150 字/.test(lw), 'what 段超 120 字有警告');
  ok(/why 段写了 \d+ 个设计选择，最多 3 个/.test(lw), 'why 段选择超过 3 个有警告');
  ok(/why 段 .*整段一行/.test(lw), 'why 段长且无换行有警告');
  ok(/methodology_tags 给了 4 个/.test(lw), '标签超过 3 个有警告');
  ok(/词表外的方法标签/.test(lw), '自由文本标签有警告');
  const longStored = findRec(todayStr(), longOne.id);
  ok(longStored.summary === longSummary, 'summary 原样落盘');

  const multiWhy = readTool(await callTool('save_report', {
    title: '多行 why 不触发并列告警',
    summary: '每个设计选择单独一行时，行内分号属于正常标点',
    stages: { why: '选 A（没选 B）——因为快；预算够\n选 C（没选 D）——因为稳；风险低\n选 E（没选 F）——因为省；两处都省' },
    pivot: '原以为行内分号会误触并列告警，实测 3 行各带一个分号仍是 0 条告警，于是保留分号自由',
    insight: '格式检查按行判定，不要跨行做正则',
    provenance: 'seam-a v0.6 multi'
  }));
  ok(!/并列/.test((multiWhy.warnings || []).join(';')), '多行 why 里每行的分号不触发「并列」告警');
  ok(multiWhy.ok === true && (multiWhy.warnings || []).length === 0, '合乎预算与格式的报告零告警' + ((multiWhy.warnings || []).length ? '（实测告警：' + multiWhy.warnings.join(' / ') + '）' : ''));

  const hashA = readTool(await callTool('save_report', {
    title: '哈希样本', summary: '说法一', stages: { what: '同一段正文' }, provenance: 'seam-a hash'
  }));
  const hashB = readTool(await callTool('save_report', {
    title: '哈希样本', summary: '说法二', stages: { what: '同一段正文' }, provenance: 'seam-a hash'
  }));
  ok(hashB.duplicate === false && hashB.id !== hashA.id, 'summary 参与去重哈希：同题同段不同结论是两件交付');

  // -- 兜底回填：date 参数落历史日期 + 未来日期拒绝（v0.5.2 新增）--
  const bf = readTool(await callTool('save_report', {
    title: '回填历史交付', stages: { what: '历史交付', verify: '日志可查' }, provenance: 'seam-a backfill',
    session: 'session-hist', date: '2026-01-15'
  }));
  ok(bf.ok === true && bf.date === '2026-01-15', 'date 参数把报告落到指定历史日期');
  ok(bf.id.startsWith('2026-01-15_'), '回填 id 以历史日期开头');
  ok(readDayReports('2026-01-15').some((x) => x.id === bf.id && x.session === 'session-hist'), '历史日期的交付内容与 session 正确');
  const dupBf = readTool(await callTool('save_report', {
    title: '回填历史交付', stages: { what: '历史交付', verify: '日志可查' }, provenance: 'seam-a backfill',
    session: 'session-hist', date: '2026-01-15'
  }));
  ok(dupBf.duplicate === true, '同内容回填判 duplicate（幂等）');
  const future = await callTool('save_report', {
    title: '未来交付', stages: { what: 'x' }, provenance: 'seam-a future', date: '2999-01-01'
  });
  ok(future.isError === true, '未来日期被拒绝');
  const badFormat = await callTool('save_report', {
    title: '坏日期', stages: { what: 'x' }, provenance: 'seam-a baddate', date: '2026/01/15'
  });
  ok(badFormat.isError === true, '非 YYYY-MM-DD 格式被拒绝');

  // -- v0.7 身份与粒度：id 覆写 / source / occurred_at / 同题提示（ADR 0003）--
  const first = readTool(await callTool('save_report', {
    title: '可改稿的交付', summary: '第一版', stages: { what: '第一版正文' }, provenance: 'seam-a v0.7'
  }));
  ok(first.ok === true && !first.updated, '新交付按新增保存');
  const preUpd = findRec(todayStr(), first.id);
  const upd = readTool(await callTool('save_report', {
    id: first.id, title: '可改稿的交付', summary: '第二版', stages: { what: '第二版正文' },
    provenance: 'seam-a v0.7', note: '补了测试'
  }));
  ok(upd.ok === true && upd.updated === true && upd.id === first.id, '传 id 覆写：返回 updated 且 id 不变');
  const upRec = findRec(todayStr(), first.id);
  ok(upRec.summary === '第二版' && upRec.stages.what === '第二版正文', '覆写替换内容');
  ok(upRec.created_at === preUpd.created_at, '覆写保留 created_at');
  ok(!!upRec.updated_at && upRec.updated_at !== upRec.created_at, '覆写写 updated_at');
  ok(Array.isArray(upRec.timeline) && upRec.timeline.length === 1 && upRec.timeline[0].note === '补了测试', 'note 追加进 timeline');
  ok(readDayReports(todayStr()).filter((r) => r.id === first.id).length === 1, '覆写没有新增第二条');

  const sameTitle = readTool(await callTool('save_report', {
    title: '可改稿的交付', summary: '另一种说法', stages: { what: '第三版正文' }, provenance: 'seam-a v0.7 dup-title'
  }));
  ok(/同标题的复盘/.test((sameTitle.warnings || []).join(';')), '同会话同标题不同内容 → 提示可能是同一件事');

  const bf2 = readTool(await callTool('save_report', {
    title: '补写的历史交付', summary: '只写一句话结论', stages: { what: 'x' },
    provenance: 'seam-a v0.7 backfill', source: 'backfill', occurred_at: '2026-01-10T09:00:00+08:00', date: '2026-01-10'
  }));
  const bf2Rec = findRec('2026-01-10', bf2.id);
  ok(bf2Rec.source === 'backfill' && bf2Rec.occurred_at === '2026-01-10T09:00:00+08:00', 'source 与 occurred_at 落盘');
  const badSrc = await callTool('save_report', { title: '坏来源', stages: { what: 'x' }, provenance: 'p', source: 'maybe' });
  ok(badSrc.isError === true, 'source 非法值被拒绝');
  const badOcc = await callTool('save_report', { title: '坏时间', stages: { what: 'x' }, provenance: 'p', occurred_at: '昨天' });
  ok(badOcc.isError === true, 'occurred_at 不可解析被拒绝');
  const liveRec = findRec(todayStr(), first.id);
  ok(liveRec.source === 'live', '缺省 source=live');
  ok(!!liveRec.occurred_at, '缺省 occurred_at 取写入时刻（回填不给就留空，好让日报回落 created_at）');
  const ghost = readTool(await callTool('save_report', {
    id: todayStr() + '_deadbeefdeadbeef', title: '幽灵覆写', stages: { what: 'x' }, provenance: 'p'
  }));
  ok(ghost.ok === true && /没找到 id/.test((ghost.warnings || []).join(';')), 'id 不存在时按新增保存并提示');

  // -- v0.14 修复：id 自带日期，跨日改稿不会变成新增；省略字段不被清空 --
  const cross = readTool(await callTool('save_report', {
    title: '跨日改稿', summary: '原始结论', stages: { what: '原始正文' }, provenance: 'seam-a cross',
    session: 'session-cross', source: 'backfill', occurred_at: '2026-02-10T03:00:00.000Z', date: '2026-02-10'
  }));
  const crossUpd = readTool(await callTool('save_report', {
    id: cross.id, title: '跨日改稿', stages: { what: '改过的正文' }, provenance: 'seam-a cross'
  }));
  const crossRec = findRec('2026-02-10', cross.id);
  ok(crossUpd.updated === true && crossUpd.id === cross.id && crossUpd.date === '2026-02-10', '只传 id 覆写：仍落在原日期（不落到今天）');
  ok(!!crossRec && crossRec.summary === '原始结论' && crossRec.session === 'session-cross' && crossRec.source === 'backfill' && crossRec.occurred_at === '2026-02-10T03:00:00.000Z', '覆写省略字段：summary/session/source/occurred_at 沿用原值');
  ok(readDayReports('2026-02-10').filter((r) => r.id === cross.id).length === 1, '跨日覆写没有新增第二条');
  // -- 无 id 的通知不回包（v0.4 会发出缺 id 的响应，回归测试）--
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'ping' }) + '\n');
  await new Promise((r) => setTimeout(r, 250));
  ok(orphans === 0 && pending.size === 0, '通知（无 id）不产生任何响应');

  // -- v0.9 证据：verify 说了结论就必须能被复核 --
  const claim = readTool(await callTool('save_report', { title: '断言没有证据', summary: 'x', stages: { verify: '测试通过，功能正常' }, provenance: 'seam-a evidence' }));
  ok(/没给 evidence/.test((claim.warnings || []).join(';')), 'verify 说了「测试通过」却没证据 → 告警');
  const withEv = readTool(await callTool('save_report', { title: '断言带证据', summary: 'x', stages: { verify: '测试通过' }, evidence: 'npm test → 179 PASS', provenance: 'seam-a evidence' }));
  ok(!/没给 evidence/.test((withEv.warnings || []).join(';')), '带 evidence 不再告警');
  const evStored = findRec(todayStr(), withEv.id);
  ok(evStored && evStored.evidence === 'npm test → 179 PASS', 'evidence 落盘');
  const longEv = readTool(await callTool('save_report', { title: '证据太长了', summary: 'x', stages: { verify: '跑通了' }, evidence: 'x'.repeat(300), provenance: 'seam-a evidence' }));
  ok(/evidence 300 字/.test((longEv.warnings || []).join(';')), 'evidence 超长只告警（内容保留）');

  // -- 损坏的老日文件：隔离保留，且不影响新布局里已有的交付（v0.4 会覆盖丢数据）--
  const beforeCorrupt = readDayReports(todayStr()).length;
  fs.writeFileSync(dayFile(), '{oops', 'utf8');
  const afterCorrupt = readTool(await callTool('save_report', { title: '损坏后保存', stages: { what: 'x' }, provenance: 'seam-a corrupt' }));
  ok(afterCorrupt.ok === true, '老日文件损坏后仍可保存');
  ok(/损坏|corrupt/.test((afterCorrupt.warnings || []).join(';')), '警告说明已隔离');
  const files = fs.readdirSync(path.join(DATA_DIR, 'reports'));
  ok(files.some((f) => f.startsWith(todayStr() + '.json.corrupt-')), '坏文件被改名保留（原字节未动）');
  const afterList = readDayReports(todayStr());
  ok(afterList.length === beforeCorrupt + 1, '坏的老日文件没有拖走新布局里的其他交付');
  ok(afterList.some((r) => r.id === afterCorrupt.id), '损坏后那次保存确实落盘');

  // -- v0.8 换底：每交付一文件 / 老日文件惰性拆分（ADR 0003「已知未做」第一条）--
  const legacyDay = '2026-01-11';
  fs.writeFileSync(path.join(DATA_DIR, 'reports', legacyDay + '.json'), JSON.stringify({
    date: legacyDay,
    reports: [
      { id: legacyDay + '_aaaaaaaaaaaaaa', title: '老日文件里的交付', stages: { what: '老' }, created_at: '2026-01-11T08:00:00.000Z' },
      { title: '没有 id 的老记录', stages: { what: 'hash 兜底' }, created_at: '2026-01-11T09:00:00.000Z' }
    ]
  }, null, 2), 'utf8');
  const split = readTool(await callTool('save_report', {
    title: '拆分之后的新交付', stages: { what: '新' }, provenance: 'seam-a v0.8', date: legacyDay
  }));
  ok(/拆成 2 个交付文件/.test((split.warnings || []).join(';')), '写前把老日文件惰性拆成每交付一文件');
  ok(!fs.existsSync(path.join(DATA_DIR, 'reports', legacyDay + '.json')), '老日文件已移出 reports 根目录');
  ok(fs.existsSync(path.join(DATA_DIR, 'reports', '_legacy', legacyDay + '.json')), '老日文件原件保留在 _legacy/（字节未改）');
  const splitDay = readDayReports(legacyDay);
  ok(splitDay.length === 3, '拆分后三条都在（两条老的 + 一条新的）');
  ok(splitDay.filter((r) => r.id && r.id.startsWith(legacyDay + '_')).length === 3, '没有 id 的老记录用内容哈希补了稳定 id');
  const monthFiles = fs.readdirSync(path.join(DATA_DIR, 'reports', legacyDay.slice(0, 7)))
    .filter((f) => f.endsWith('.json') && f.startsWith(legacyDay + '_'));
  ok(monthFiles.length === 3, '文件落在 reports/<yyyy-mm>/ 下，一份一个文件');
  const rerun = readTool(await callTool('save_report', {
    title: '拆分之后的新交付', stages: { what: '新' }, provenance: 'seam-a v0.8', date: legacyDay
  }));
  ok(rerun.duplicate === true, '拆分后再存同内容按 hash 幂等（不会因为拆分多出一份）');

  // -- v0.15 回填防线与行动指令：source 推断 / occurred_at 兜底 / rewrite action / 规则代数戳 --
  const inferred = readTool(await callTool('save_report', {
    title: '兜底扫描出来的历史稿', stages: { what: '历史交付', verify: '日志可查' },
    summary: '补上存量里漏掉的交付',
    provenance: '兜底扫描回填：会话日志分析，非当场生成', date: '2026-01-16'
  }));
  ok(inferred.ok === true, '漏传 source 的回填稿可保存');
  ok(/backfill/.test((inferred.warnings || []).join(';')), 'provenance 自述回填时明说按 backfill 收');
  const inferredRec = findRec('2026-01-16', inferred.id);
  ok(inferredRec.source === 'backfill', 'source 推断为 backfill（核心字段纪律不适用）');
  ok(inferredRec.occurred_at === '2026-01-16T00:00:00', '回填稿没给 occurred_at 时按 date 零点收，不落空串');
  ok(inferred.action === undefined, '回填稿不要求补写核心字段（宁缺勿造）');

  const mentionsBackfill = readTool(await callTool('save_report', {
    title: '修好回填通道的当场稿', stages: { what: '修了回填漏字段的洞' },
    provenance: '用户「回填怎么漏了」这条消息起的对话'
  }));
  ok(findRec(todayStr(), mentionsBackfill.id).source === 'live', 'provenance 只是提到「回填」话题不误判 backfill（只认「非当场」）');

  const lowLive = readTool(await callTool('save_report', {
    title: '缺核心的当场稿', summary: '只有形式没有判断',
    stages: { what: '做了个东西。', how: '写完了。', verify: '跑过了' },
    evidence: 'node test/seam-a.js → PASS',
    provenance: 'seam-a v0.15'
  }));
  ok(lowLive.action === 'rewrite' && lowLive.action_message.indexOf(lowLive.id) >= 0, '缺核心的当场稿返回 rewrite 行动指令（带 id）');
  ok(lowLive.quality.core && lowLive.quality.core.complete === false, '返回体带 core 完整度（缺哪个一目了然）');
  ok(lowLive.quality.rules === 4 && findRec(todayStr(), lowLive.id).quality.rules === 4, '质量分带规则代数戳 rules:4');

  const goodLive = readTool(await callTool('save_report', {
    title: '核心齐全的当场稿', summary: '读者能拿走判断的交付',
    stages: {
      what: '给保存返回体加行动指令。',
      how: '保存后按 core 完整度与分数决定是否要求覆写。',
      verify: 'seam-a 断言通过',
      why: '选行动指令（没选再加一条警告）——因为 135 份存量证明警告模型不看'
    },
    pivot: '原以为警告就能让模型补核心，看到 135/137 存量缺 pivot，于是把要求升级为返回体 action 字段',
    insight: 'FYI 式告警改变不了行为，要求加幂等覆写通道才行',
    evidence: 'node test/seam-a.js → 断言通过',
    provenance: 'seam-a v0.15-good'
  }));
  ok(goodLive.action === undefined, '核心齐全且达标的稿子不要求覆写（实际分 ' + goodLive.quality.score + '）');

  console.log('SEAM A: ' + passed + ' PASS');
  child.kill();
  process.exit(0);
}

main().catch((e) => { console.error('SEAM A FAIL:', e.message); child.kill(); process.exit(1); });
