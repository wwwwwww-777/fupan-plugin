'use strict';
/* 缝 B：日报 CLI — 模板渲染质量 + 推送通道（webhook stub / 飞书 App stub）。 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const datesMod = require('../server/dates.js');

const DIGEST = path.join(__dirname, '..', 'digest', 'digest.js');
const DATE = '2026-01-20';

function makeDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-b-'));
  fs.mkdirSync(path.join(dir, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'reports', DATE + '.json'), JSON.stringify({
    date: DATE,
    reports: [
      { id: DATE + '_r2', title: '标题甲', created_at: '2026-01-20T10:00:00.000Z', load_bearing: ['why'], methodology_tags: ['测试先行'], summary: '甲的一句话', pivot: '原以为甲方案够了，实测 3 个报错，于是换成乙方案', insight: '先量证据再量手感', stages: { what: '甲是什么', why: '选 A（没选 B）——因为快\n选 C——因为稳' } },
      { id: DATE + '_r1', title: '标题乙', created_at: '2026-01-20T09:00:00.000Z', load_bearing: [], methodology_tags: ['测试先行', '优雅降级'], summary: '乙的一句话', stages: { what: '乙是什么' } },
      { id: DATE + '_r3', title: '标题丙', created_at: '2026-01-20T08:00:00.000Z', load_bearing: ['understanding'], methodology_tags: [], stages: { understanding: '丙的背景', decision: '丙的决策' } }
    ]
  }, null, 2));
  return dir;
}

function runDigest(args, extraEnv) {
  return new Promise((resolve) => {
    const env = Object.assign({}, process.env, { FUPAN_DATA_DIR: undefined }, extraEnv || {});
    delete env.FUPAN_DATA_DIR;
    delete env.FUPAN_WEBHOOK_URL;
    delete env.FEISHU_WEBHOOK_URL;
    delete env.FEISHU_APP_ID;
    delete env.FEISHU_APP_SECRET;
    Object.assign(env, extraEnv || {});
    const child = spawn(process.execPath, [DIGEST].concat(args), { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

/* 可配的飞书 stub：群列表 / 分页 / token 401 / 消息 500 —— 每一条都对应一个真实的失败面 */
function startStub(opts) {
  opts = opts || {};
  const hits = [];
  const chats = opts.chats || [{ chat_id: 'chat-1', name: '复盘日报群' }];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      hits.push({ method: req.method, url: req.url, body });
      const json = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.url.startsWith('/open-apis/auth/')) {
        if (opts.token401) return json(401, { code: 99991663, msg: 'invalid access token' });
        return json(200, { code: 0, tenant_access_token: 'tok-seam-b' });
      }
      if (req.url.startsWith('/open-apis/im/v1/chats')) {
        const second = req.url.indexOf('page_token=') >= 0;
        if (opts.pagedChats) {
          return second
            ? json(200, { code: 0, data: { items: chats.slice(1), has_more: false } })
            : json(200, { code: 0, data: { items: chats.slice(0, 1), has_more: true, page_token: 'p2' } });
        }
        return json(200, { code: 0, data: { items: chats, has_more: false } });
      }
      /* 群历史查询（去重）与发消息共用 /im/v1/messages 前缀，只用 method 区分 */
      if (req.url.startsWith('/open-apis/im/v1/messages') && req.method === 'GET') {
        if (opts.history403) return json(403, { code: 99991672, msg: 'no permission to read history' });
        const needle = opts.historyNeedle;
        if (needle) return json(200, { code: 0, data: { items: [{ body: { content: needle } }], has_more: false } });
        return json(200, { code: 0, data: { items: [], has_more: false } });
      }
      if (opts.msg500) return json(500, { code: 500, msg: 'internal' });
      return json(200, { code: 0, data: { message_id: 'm1' } });
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, hits, port: server.address().port })));
}

function lastJson(out) {
  const lines = out.trim().split('\n');
  return JSON.parse(lines[lines.length - 1]);
}

async function main() {
  let passed = 0;
  const ok = (cond, label) => { assert.ok(cond, label); passed++; };
  const dir = makeDataDir();

  // 1. 无交付日：静默不推
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-b-empty-'));
  fs.mkdirSync(path.join(emptyDir, 'reports'), { recursive: true });
  const r0 = await runDigest(['--date', DATE, '--data-dir', emptyDir, '--webhook', 'http://127.0.0.1:1/hook']);
  ok(r0.code === 0 && lastJson(r0.out).reason === 'no-deliveries', '无交付 → 静默不推送');

  // 1b. 落盘读不出来 ≠ 当天没交付（v0.8：以前两者都静默 exit 0，日报悄悄丢）
  const badDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-b-bad-'));
  fs.mkdirSync(path.join(badDir, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(badDir, 'reports', DATE + '.json'), '{oops', 'utf8');
  const rBad = await runDigest(['--date', DATE, '--data-dir', badDir, '--dry-run']);
  ok(rBad.code === 2 && lastJson(rBad.out).error === 'read-failed', '日文件损坏 → exit 2 + error（不再伪装成"无交付"）');
  const rTraversal = await runDigest(['--date', '../../x', '--data-dir', dir, '--dry-run']);
  ok(rTraversal.code === 2 && lastJson(rTraversal.out).error === 'bad-date', '--date 非 YYYY-MM-DD 直接拒绝（路径穿越）');

  // 2. dry-run：渲染质量
  const r1 = await runDigest(['--date', DATE, '--data-dir', dir, '--dry-run']);
  ok(r1.code === 0, 'dry-run 正常退出');
  const md = r1.out.slice(0, r1.out.lastIndexOf('{'));
  ok(md.includes('▍今日概览') && md.includes('▍交付明细'), '概览 + 明细两个区块');
  for (const t of ['标题甲', '标题乙', '标题丙']) {
    ok(md.split(t).length - 1 === 1, '「' + t + '」全文只出现一次（不再按标签重复）');
  }
  ok(md.includes('理解 1 件') && !md.includes('understanding'), '旧八阶段渲染成中文标签');
  /* 时刻断言与 digest 同口径（北京时刻）：UTC runner 上用本地 getHours 会永远对不上 */
  const local = (iso) => datesMod.shanghaiHhmm(iso);
  ok(md.includes('**1. ' + local('2026-01-20T10:00:00.000Z') + ' 标题甲**') && md.includes('**3. ' + local('2026-01-20T08:00:00.000Z') + ' 标题丙**'), '按时间倒序编号 + 时刻');
  const indexPart = md.slice(md.indexOf('▍今日方法'));
  ok(/测试先行：1、2/.test(indexPart) && indexPart.includes('优雅降级：2'), '今日方法列出每个受控标签及其交付编号（单例也列，v0.7 起不再按 ≥2 过滤）');
  ok(!md.includes('方法标签：'), '概览不再重复标签清单');
  ok(md.includes('· 构成：现场 3 件'), '概览分开统计现场/回填（这批 fixture 都是现场稿）');
  /* v0.18：现场稿缺口要可见——r1/r3 没写 pivot、没写 insight，必须点出来 */
  ok(md.includes('· 现场稿缺口：缺判断转折 2 件 · 缺可带走一句 2 件'), '概览点出现场稿缺了哪一维（只有均分不够）');

  /* 2b. 现场稿与回填稿的质量口径必须分开：混算会把均分抬高（存量实测 81 vs 现场 68） */
  const mixDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-b-mix-'));
  fs.mkdirSync(path.join(mixDir, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(mixDir, 'reports', DATE + '.json'), JSON.stringify({
    date: DATE,
    reports: [
      { id: DATE + '_live', title: '现场稿', created_at: '2026-01-20T10:00:00.000Z', source: 'live', summary: '现场写的一份', quality: { score: 60, issues: [] } },
      { id: DATE + '_back', title: '回填稿', created_at: '2026-01-20T09:00:00.000Z', source: 'backfill', summary: '事后补写的一份', quality: { score: 90, issues: [] } }
    ]
  }, null, 2));
  const rMix = await runDigest(['--date', DATE, '--data-dir', mixDir, '--dry-run']);
  const mdMix = rMix.out.slice(0, rMix.out.lastIndexOf('{'));
  ok(mdMix.includes('· 构成：现场 1 件（均分 60） · 回填 1 件（均分 90）'), '混合日：现场/回填各自的件数与均分分别列出');
  ok(mdMix.includes('〔回填〕'), '回填稿在明细里带〔回填〕标记（原有行为）');

  const bfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-b-bf-'));
  fs.mkdirSync(path.join(bfDir, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(bfDir, 'reports', DATE + '.json'), JSON.stringify({
    date: DATE,
    reports: [{ id: DATE + '_b1', title: '只有回填', created_at: '2026-01-20T10:00:00.000Z', source: 'backfill', summary: '只有标题和结论' }]
  }, null, 2));
  const rBf = await runDigest(['--date', DATE, '--data-dir', bfDir, '--dry-run']);
  const mdBf = rBf.out.slice(0, rBf.out.lastIndexOf('{'));
  ok(mdBf.includes('现场 0 件 · 回填 1 件'), '全回填日：构成行标出 0 件现场');
  ok(mdBf.includes('今天全是回填稿'), '全回填日：明确提示四问为空，读的人不会被误导为"有内容"');
  ok(lastJson(r1.out).shape === 'layered' && lastJson(r1.out).chars > 0, '缺省形态是三层，并回报字符数');
  ok(md.includes('甲的一句话') && md.includes('乙的一句话'), '一句话结论进日报正文');
  ok(md.includes('选 A（没选 B）——因为快') && !md.includes('选 C——因为稳'), '关键选择只取每件最承重的一条');
  ok(md.includes('▍可带走的判断') && md.includes('先量证据再量手感'), 'insight 进日报「可带走的判断」');
  ok(md.includes('▍判断转折') && md.includes('原以为甲方案够了'), 'pivot 进日报「判断转折」');
  ok(md.indexOf('▍判断转折') > 0 && md.indexOf('▍判断转折') < md.indexOf('▍关键选择'), '核心两段排在「关键选择」之前（读者先拿认知，再看成品）');
  ok((md.match(/^\*\*\d+\. /gm) || []).length === 3, '每件交付恰好一行');
  const r1f = await runDigest(['--date', DATE, '--data-dir', dir, '--dry-run', '--full']);
  ok(r1f.out.includes('选 C——因为稳') && r1f.out.includes('判断转折') && r1f.out.includes('可带走的一句'), '--full 保留四问全文 + 核心两段');
  ok(lastJson(r1f.out).shape === 'full', '--full 回报 full 形态');

  // 3. 长度上限：按整件截断并注明
  const r2 = await runDigest(['--date', DATE, '--data-dir', dir, '--dry-run', '--max-chars', '200']);
  ok(r2.code === 0 && /还有 \d+ 件没展开/.test(r2.out), '超限按整件截断并注明');

  // 4. webhook 通道
  const stub1 = await startStub();
  const r3 = await runDigest(['--date', DATE, '--data-dir', dir, '--webhook', 'http://127.0.0.1:' + stub1.port + '/hook']);
  ok(r3.code === 0 && lastJson(r3.out).ok === true && lastJson(r3.out).posted === true, 'webhook 推送成功');
  ok(stub1.hits.length === 1 && stub1.hits[0].method === 'POST', '恰好推送一次');
  const sent = JSON.parse(stub1.hits[0].body);
  ok(sent.msg_type === 'markdown' && sent.content.markdown.content.includes('交付明细'), '飞书 markdown 消息体格式正确');

  // 4b. 同一天重跑不再往群里灌第二条（有已推送标记就跳过）
  const r3b = await runDigest(['--date', DATE, '--data-dir', dir, '--webhook', 'http://127.0.0.1:' + stub1.port + '/hook']);
  ok(r3b.code === 0 && lastJson(r3b.out).skipped === 'already-pushed', '重跑同一天 → 跳过（不再重复推送）');
  ok(stub1.hits.length === 1, '跳过时没有发第二次 HTTP');
  const r3c = await runDigest(['--date', DATE, '--data-dir', dir, '--webhook', 'http://127.0.0.1:' + stub1.port + '/hook', '--force']);
  ok(r3c.code === 0 && lastJson(r3c.out).posted === true && stub1.hits.length === 2, '--force 覆盖已推送标记');
  stub1.server.close();

  // 5. 飞书 App 通道（token → 群发现 → interactive 卡片）
  const stub2 = await startStub();
  const dirApp = makeDataDir();
  const r4 = await runDigest(['--date', DATE, '--data-dir', dirApp], {
    FUPAN_FEISHU_BASE: 'http://127.0.0.1:' + stub2.port,
    FEISHU_APP_ID: 'app-id', FEISHU_APP_SECRET: 'app-secret'
  });
  ok(r4.code === 0 && lastJson(r4.out).ok === true, 'App 通道推送成功');
  const msgPost = stub2.hits.find((x) => x.method === 'POST' && x.url.startsWith('/open-apis/im/v1/messages'));
  ok(msgPost.url.includes('receive_id_type=chat_id'), 'App 通道按群发消息');
  const card = JSON.parse(JSON.parse(msgPost.body).content);
  ok(card.header.title.content === '复盘日报 ' + DATE && card.elements[0].content.includes('交付明细'), 'interactive 卡片带标题与正文');

  // 5a. 群发现：机器人进多个群时按名字挑，不取第一个（以前会发到无关群）
  const stubMany = await startStub({ chats: [{ chat_id: 'oc_other', name: '产品讨论' }, { chat_id: 'oc_fupan', name: '复盘日报群' }] });
  const dirMany = makeDataDir();
  const r4many = await runDigest(['--date', DATE, '--data-dir', dirMany], {
    FUPAN_FEISHU_BASE: 'http://127.0.0.1:' + stubMany.port, FEISHU_APP_ID: 'a', FEISHU_APP_SECRET: 'b'
  });
  const sentMany = stubMany.hits.filter((x) => x.method === 'POST' && x.url.indexOf('/messages') >= 0).map((x) => JSON.parse(x.body).receive_id);
  ok(r4many.code === 0 && sentMany.length === 1 && sentMany[0] === 'oc_fupan', '多群时按名字选对群（不取第一个）');
  stubMany.server.close();

  // 5b. 群发现：分页翻完再判 + 名字不唯一时报错而不是瞎发
  const stubPage = await startStub({ pagedChats: true, chats: [{ chat_id: 'oc_a', name: '别的群' }, { chat_id: 'oc_fupan', name: '复盘日报群' }] });
  const dirPage = makeDataDir();
  const r4page = await runDigest(['--date', DATE, '--data-dir', dirPage], {
    FUPAN_FEISHU_BASE: 'http://127.0.0.1:' + stubPage.port, FEISHU_APP_ID: 'a', FEISHU_APP_SECRET: 'b'
  });
  ok(r4page.code === 0 && stubPage.hits.filter((x) => x.method === 'POST' && x.url.indexOf('/messages') >= 0).length === 1, '目标群在第二页也能找到');
  stubPage.server.close();

  const stubTwo = await startStub({ chats: [{ chat_id: 'oc_1', name: '复盘日报群A' }, { chat_id: 'oc_2', name: '复盘日报群B' }] });
  const dirTwo = makeDataDir();
  const r4two = await runDigest(['--date', DATE, '--data-dir', dirTwo], {
    FUPAN_FEISHU_BASE: 'http://127.0.0.1:' + stubTwo.port, FEISHU_APP_ID: 'a', FEISHU_APP_SECRET: 'b'
  });
  ok(r4two.code === 1 && /FUPAN_FEISHU_CHAT_ID/.test(lastJson(r4two.out).error || '') && stubTwo.hits.filter((x) => x.method === 'POST' && x.url.indexOf('/messages') >= 0).length === 0, '同名群不止一个 → 报错退出，不瞎发');
  stubTwo.server.close();

  // 5c. 错误信息可诊断 + 消息不重复发
  const stub401 = await startStub({ token401: true });
  const dir401 = makeDataDir();
  const r401 = await runDigest(['--date', DATE, '--data-dir', dir401], {
    FUPAN_FEISHU_BASE: 'http://127.0.0.1:' + stub401.port, FEISHU_APP_ID: 'a', FEISHU_APP_SECRET: 'b'
  });
  ok(r401.code === 1 && /HTTP 401/.test(lastJson(r401.out).error || ''), 'token 失败带上状态码（不再是 token error: undefined）');
  stub401.server.close();

  const stub500 = await startStub({ msg500: true });
  const dir500 = makeDataDir();
  const r500 = await runDigest(['--date', DATE, '--data-dir', dir500], {
    FUPAN_FEISHU_BASE: 'http://127.0.0.1:' + stub500.port, FEISHU_APP_ID: 'a', FEISHU_APP_SECRET: 'b'
  });
  const posts500 = stub500.hits.filter((x) => x.method === 'POST' && x.url.indexOf('/messages') >= 0).length;
  ok(r500.code === 1 && posts500 === 1, '消息 5xx 不重发（重发会在群里留两条）');
  ok(!fs.existsSync(path.join(dir500, 'pushed', DATE + '.json')), '全片失败不写已推送标记（下次可补发）');
  stub500.server.close();

  // 5d. 分片：一条消息的预算，不是整份日报的预算
  const stubChunk = await startStub();
  const dirChunk = makeDataDir();
  const rChunk = await runDigest(['--date', DATE, '--data-dir', dirChunk, '--max-chars', '120'], {
    FUPAN_FEISHU_BASE: 'http://127.0.0.1:' + stubChunk.port, FEISHU_APP_ID: 'a', FEISHU_APP_SECRET: 'b'
  });
  const chunkPosts = stubChunk.hits.filter((x) => x.method === 'POST' && x.url.indexOf('/messages') >= 0);
  const titles = chunkPosts.map((x) => JSON.parse(JSON.parse(x.body).content).header.title.content);
  const bodies = chunkPosts.map((x) => JSON.parse(JSON.parse(x.body).content).elements[0].content);
  ok(lastJson(rChunk.out).chunks > 1 && chunkPosts.length === lastJson(rChunk.out).chunks, '超长日报拆成多片逐片发送');
  ok(titles.every((t, i) => t.indexOf('（' + (i + 1) + '/' + chunkPosts.length + '）') >= 0), '每片标题带 i/N');
  ok(bodies.every((b) => b.length <= 120), '每片都不超过单条预算');
  ok(lastJson(rChunk.out).ok === true, '分片全部成功才报 ok');
  stubChunk.server.close();

  // 5b. 凭据外置：data-dir 下的 feishu.env 生效（凭据不写进 .cmd 脚本）
  const stub3 = await startStub();
  const dirEnv = makeDataDir();
  fs.writeFileSync(path.join(dirEnv, 'feishu.env'), [
    '# 凭据文件：不要提交、不要截图',
    'FEISHU_APP_ID=file-id',
    'FEISHU_APP_SECRET=file-secret',
    'FUPAN_FEISHU_BASE=http://127.0.0.1:' + stub3.port
  ].join('\n') + '\n');
  const r4b = await runDigest(['--date', DATE, '--data-dir', dirEnv]);
  ok(r4b.code === 0 && lastJson(r4b.out).ok === true, 'feishu.env 凭据文件生效');
  ok(stub3.hits.some((x) => x.url.startsWith('/open-apis/im/v1/messages')), 'feishu.env 通道完成推送');
  stub3.server.close();

  // 6. 无通道：退出码 1 + 结构化错误，不把整篇 markdown 灌进 stdout（v0.4 行为，回归测试）
  const r5 = await runDigest(['--date', DATE, '--data-dir', dir]);
  ok(r5.code === 1 && lastJson(r5.out).error === 'no-push-channel', '无通道 → exit 1 + no-push-channel');
  ok(!r5.out.includes('▍交付明细'), '无通道时 stdout 不含日报正文');


  // 7. 补发（v0.10）：日期从数据倒推，不看钟点
  /* 今天/昨天/前天与 digest 同口径（北京日期，shanghaiShift）：UTC runner 上不漂 */
  const day0 = datesMod.shanghaiToday();
  const day1 = datesMod.shanghaiShift(-1);
  const day2 = datesMod.shanghaiShift(-2);
  const dirCu = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-b-cu-'));
  fs.mkdirSync(path.join(dirCu, 'reports'), { recursive: true });
  for (const d of [day0, day1, day2]) {
    fs.writeFileSync(path.join(dirCu, 'reports', d + '.json'), JSON.stringify({
      date: d, reports: [{ id: d + '_x', title: '补发用 ' + d, created_at: d + 'T03:00:00.000Z', summary: '一句话', stages: { what: '什么' }, methodology_tags: [], load_bearing: [] }]
    }, null, 2));
  }
  fs.mkdirSync(path.join(dirCu, 'pushed'), { recursive: true });
  fs.writeFileSync(path.join(dirCu, 'pushed', day1 + '.json'), JSON.stringify({ at: '2026-01-01T00:00:00Z', chunks: 1, sent: [0] }));
  const stubCu = await startStub();
  const cuEnv = { FUPAN_FEISHU_BASE: 'http://127.0.0.1:' + stubCu.port, FEISHU_APP_ID: 'a', FEISHU_APP_SECRET: 'b' };
  const cuPosts = () => stubCu.hits.filter((x) => x.method === 'POST' && x.url.indexOf('/messages') >= 0);
  const rCu = await runDigest(['--catch-up', '--catch-up-days', '2', '--data-dir', dirCu], cuEnv);
  const cuTitles = cuPosts().map((x) => JSON.parse(JSON.parse(x.body).content).header.title.content);
  ok(rCu.code === 0 && cuTitles.length === 2, '补发：窗口 3 天里只发没有标记的 2 天');
  ok(cuTitles.indexOf('复盘日报 ' + day0) >= 0 && cuTitles.some((t) => t.indexOf('复盘日报 ' + day2 + '（补发）') === 0), '当天用正常标题，历史日标（补发）');
  ok(!cuTitles.some((t) => t.indexOf(day1) >= 0), '已有标记的日子不补发');
  const cuSum = lastJson(rCu.out);
  ok(cuSum.catchUp === true && cuSum.posted === 2 && cuSum.skipped.some((s) => s.indexOf(day1) >= 0), '补发回报：逐日结果 + 跳过原因');
  const beforeCu = stubCu.hits.length;
  const rCu2 = await runDigest(['--catch-up', '--catch-up-days', '2', '--data-dir', dirCu], cuEnv);
  ok(lastJson(rCu2.out).posted === 0 && stubCu.hits.length === beforeCu, '补发幂等：重跑一条都不发');
  stubCu.server.close();

  // 8. 群内去重（v0.10）：本地没标记，但群里已有这张卡（云端/另一台机器发过）→ 不发
  const stubDd = await startStub({ historyNeedle: '复盘日报 ' + DATE });
  const dirDd = makeDataDir();
  const ddEnv = { FUPAN_FEISHU_BASE: 'http://127.0.0.1:' + stubDd.port, FEISHU_APP_ID: 'a', FEISHU_APP_SECRET: 'b' };
  const rDd = await runDigest(['--date', DATE, '--data-dir', dirDd], ddEnv);
  ok(lastJson(rDd.out).skipped === 'already-in-group' && stubDd.hits.filter((x) => x.method === 'POST' && x.url.indexOf('/messages') >= 0).length === 0, '群里已有今日卡片 → 不重复推送');
  ok(fs.existsSync(path.join(dirDd, 'pushed', DATE + '.json')), '去重命中后补写本地标记（下次连查都不查）');
  ok(JSON.parse(fs.readFileSync(path.join(dirDd, 'pushed', DATE + '.json'), 'utf8')).via === 'dedupe-group', '标记注明来源是群内去重');
  stubDd.server.close();

  // 8b. 去重查不到（没权限/网络）→ 照常发：宁重发不漏发
  const stub403 = await startStub({ history403: true });
  const dir403 = makeDataDir();
  const r403 = await runDigest(['--date', DATE, '--data-dir', dir403], { FUPAN_FEISHU_BASE: 'http://127.0.0.1:' + stub403.port, FEISHU_APP_ID: 'a', FEISHU_APP_SECRET: 'b' });
  const j403 = lastJson(r403.out);
  ok(r403.code === 0 && j403.posted === true, '去重检查失败不拦发送（宁重发不漏发）');
  ok(j403.dedupe && j403.dedupe.checked === false && /99991672/.test(j403.dedupe.errCode || ''), '回报去重不可用的原因（带飞书错误码）');
  stub403.server.close();

  // 8c. --no-dedupe 完全不查群历史（省一次 API 调用）
  const stubNoDd = await startStub();
  const dirNoDd = makeDataDir();
  const rNoDd = await runDigest(['--date', DATE, '--data-dir', dirNoDd, '--no-dedupe'], { FUPAN_FEISHU_BASE: 'http://127.0.0.1:' + stubNoDd.port, FEISHU_APP_ID: 'a', FEISHU_APP_SECRET: 'b' });
  ok(rNoDd.code === 0 && lastJson(rNoDd.out).posted === true && !stubNoDd.hits.some((x) => x.method === 'GET' && x.url.indexOf('/messages') >= 0), '--no-dedupe 不查群历史，直接发');
  stubNoDd.server.close();
  // 9. 跨日交付（v0.15）：id 昨天 + occurred_at 今天 → 进今天的日报，不重复进昨天
  const crossDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-b-cross-'));
  fs.mkdirSync(path.join(crossDir, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(crossDir, 'reports', '2026-01-19.json'), JSON.stringify({
    date: '2026-01-19',
    reports: [
      { id: '2026-01-19_ca9cdc11', title: '午夜缝里的交付', created_at: '2026-01-19T20:30:00+08:00', occurred_at: '2026-01-20T04:43:00+08:00', summary: '缝里的一句话', stages: { what: '21 点推送后午夜前保存，id 落在昨天' } }
    ]
  }, null, 2));
  const rCross = await runDigest(['--date', '2026-01-20', '--data-dir', crossDir, '--dry-run']);
  ok(rCross.code === 0 && lastJson(rCross.out).count === 1, 'occurred_at 今天的跨日件进今天的日报（以前两天都看不见）');
  ok(rCross.out.indexOf('午夜缝里的交付') >= 0, '跨日件渲染在今天的内容里');
  const rCrossOld = await runDigest(['--date', '2026-01-19', '--data-dir', crossDir, '--dry-run']);
  ok(lastJson(rCrossOld.out).reason === 'no-deliveries' || lastJson(rCrossOld.out).count === 0, 'occurred_at 指到别天的件不再出现在 id 日（不重复推送）');

  // 9b. 时区口径（v0.15.1）：北京 0~8 点保存的交付，occurred_at 是 UTC ISO（日期还是昨天）→ 仍进北京当天的日报
  //     ——回归背景：dayOf 曾经切 UTC 前缀，这类件会从当天的日报里被剔除、又落不进昨天（标记已完成）
  const tzDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-b-tz-'));
  fs.mkdirSync(path.join(tzDir, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(tzDir, 'reports', '2026-01-21.json'), JSON.stringify({
    date: '2026-01-21',
    reports: [
      { id: '2026-01-21_earlybird11', title: '凌晨零点半的交付', created_at: '2026-01-20T16:30:00.000Z', occurred_at: '2026-01-20T16:30:00.000Z', summary: '凌晨写的结论', stages: { what: '21 点推送后凌晨保存，occurred_at 的 UTC 日期还是昨天' } }
    ]
  }, null, 2));
  const rTz = await runDigest(['--date', '2026-01-21', '--data-dir', tzDir, '--dry-run']);
  ok(rTz.code === 0 && lastJson(rTz.out).count === 1, '北京 0~8 点的交付进北京当天的日报（不因 UTC 日期被剔除）');
  const rTzPrev = await runDigest(['--date', '2026-01-20', '--data-dir', tzDir, '--dry-run']);
  ok(lastJson(rTzPrev.out).reason === 'no-deliveries' || lastJson(rTzPrev.out).count === 0, '不进 UTC 日期那天（1-20）的日报');

  // 9c. 跨月窗口（v0.16）：跨日臂只查目标月 ±1——相邻月的跨日件照收，
  //     相差超过一个月的极端改写不进日报（换来补发不 stat 全部历史文件）。
  //     布局按真实存储：一份交付一个文件，落在 id 日期的月份目录里
  const moDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-b-month-'));
  fs.mkdirSync(path.join(moDir, 'reports', '2026-02'), { recursive: true });
  fs.writeFileSync(path.join(moDir, 'reports', '2026-02-28.json'), JSON.stringify({
    date: '2026-02-28',
    reports: [
      { id: '2026-02-28_monthend22', title: '月末跨月缝里的交付', created_at: '2026-02-28T22:30:00+08:00', occurred_at: '2026-03-01T00:10:00+08:00', summary: '跨月的一句话', stages: { what: '二月底午夜前保存，occurred_at 已是三月初' } }
    ]
  }, null, 2));
  fs.mkdirSync(path.join(moDir, 'reports', '2026-01'), { recursive: true });
  fs.writeFileSync(path.join(moDir, 'reports', '2026-01', '2026-01-05_farfaraway.json'), JSON.stringify({
    id: '2026-01-05_farfaraway', title: '被手工改写到远处的交付', created_at: '2026-01-05T10:00:00+08:00', occurred_at: '2026-03-05T10:00:00+08:00', summary: '极端改写', stages: { what: 'id 在一月，occurred_at 被改到三月' }, schema: 2
  }, null, 2));
  const rMo = await runDigest(['--date', '2026-03-01', '--data-dir', moDir, '--dry-run']);
  ok(rMo.code === 0 && lastJson(rMo.out).count === 1 && rMo.out.indexOf('月末跨月缝里的交付') >= 0, '相邻月的跨日件（2 月底 id、3 月初 occurred_at）照常进 3-1 日报');
  const rFar = await runDigest(['--date', '2026-03-05', '--data-dir', moDir, '--dry-run']);
  ok(lastJson(rFar.out).reason === 'no-deliveries' || lastJson(rFar.out).count === 0, '相差超过一个月的极端改写不进日报（月份窗口边界，注释有声明）');

  // 9d. 云端兜底槽的时间闸门（v0.17）：Actions 的 schedule 触发早于主发时段就整轮静默退出，
  //     把准点让给 cron-job.org 的主发；迟到的槽照常补发，本机任务（无 GITHUB_EVENT_NAME）不受限。
  //     ——回归背景：schedule 槽 drift 到 12/1 11:36、12/2 19:37，抢在主发之前发，当天 21:00 已被去重。
  const gateEarly = await runDigest(['--date', DATE, '--data-dir', dir, '--dry-run'],
    { GITHUB_EVENT_NAME: 'schedule', FUPAN_CLOUD_NOT_BEFORE: '23:59' });
  ok(gateEarly.code === 0 && lastJson(gateEarly.out).skipped === 'before-primary-window', '云端 schedule 早于主发时段：静默退出，不抢发');
  ok(gateEarly.out.indexOf('标题甲') < 0 && gateEarly.out.indexOf('标题乙') < 0, '闸门在渲染之前就退出（不输出任何日报内容）');
  const gateLate = await runDigest(['--date', DATE, '--data-dir', dir, '--dry-run'],
    { GITHUB_EVENT_NAME: 'schedule', FUPAN_CLOUD_NOT_BEFORE: '00:00' });
  ok(gateLate.out.indexOf('before-primary-window') < 0 && lastJson(gateLate.out).count === 3, '过了主发时段的 schedule 槽照常补发（兜底还在）');
  const gateLocal = await runDigest(['--date', DATE, '--data-dir', dir, '--dry-run'],
    { FUPAN_CLOUD_NOT_BEFORE: '23:59' });
  ok(lastJson(gateLocal.out).count === 3, '本机任务（无 GITHUB_EVENT_NAME）不受闸门限制');
  const gateForced = await runDigest(['--date', DATE, '--data-dir', dir, '--dry-run', '--force'],
    { GITHUB_EVENT_NAME: 'schedule', FUPAN_CLOUD_NOT_BEFORE: '23:59' });
  ok(lastJson(gateForced.out).count === 3, '--force 可绕过闸门（人工演练）');

  console.log('SEAM B: ' + passed + ' PASS');
  process.exit(0);
}

main().catch((e) => { console.error('SEAM B FAIL:', e.message); process.exit(1); });
