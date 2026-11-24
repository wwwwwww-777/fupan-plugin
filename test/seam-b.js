'use strict';
/* 缝 B：日报脚本 CLI — 样本日期 + 本地 stub webhook 接收器 */
const { spawn } = require('child_process');
const http = require('http');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DIGEST = path.join(__dirname, '..', 'digest', 'digest.js');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-b-'));

function runDigest(args, extraEnv) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [DIGEST, '--data-dir', DATA].concat(args), { env: Object.assign({}, process.env, extraEnv || {}) });
    let out = '', err = '';
    p.stdout.on('data', d => out += d);
    p.stderr.on('data', d => err += d);
    p.on('close', code => resolve({ code, out, err }));
  });
}

(async () => {
  // stub webhook 接收器
  const received = [];
  const stub = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      received.push({ url: req.url, body: body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 0 }));
    });
  });
  await new Promise(r => stub.listen(0, '127.0.0.1', r));
  const port = stub.address().port;
  const hook = 'http://127.0.0.1:' + port + '/hook';
  let passed = 0;

  // 样本数据：3 件（r1 双标签共现、r3 无标签无执行/决策段）
  fs.mkdirSync(path.join(DATA, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(DATA, 'reports', '2026-01-20.json'), JSON.stringify({
    date: '2026-01-20',
    reports: [
      { id: '2026-01-20_a1', title: '甲交付：查询闭环', created_at: '2026-01-20T10:32:00.000Z', methodology_tags: ['聚类A', '聚类B'], load_bearing: ['decision', 'iterations'],
        stages: { execution: '第一行做法\n第二行做法\n第三行做法\n第四行不该出现', decision: '选了纯函数方案，因为可测可复用' } },
      { id: '2026-01-20_b2', title: '乙交付：面板落地', created_at: '2026-01-20T09:15:00.000Z', methodology_tags: ['聚类A'], load_bearing: ['decision'],
        stages: { execution: '照抄生产实例', decision: '选头部座位' } },
      { id: '2026-01-20_c3', title: '丙交付：无标签交付', created_at: '2026-01-20T08:00:00.000Z', methodology_tags: [], load_bearing: ['verification'],
        stages: { verification: '测试全绿' } }
    ]
  }));

  // 1. 正常推送：一次 POST，payload 是飞书 markdown 格式
  const r1 = await runDigest(['--date', '2026-01-20', '--webhook', hook]);
  assert.strictEqual(r1.code, 0, 'exit 0: ' + r1.out + r1.err);
  assert.strictEqual(received.length, 1, '恰好一次 POST');
  assert.strictEqual(received[0].url, '/hook');
  const payload = JSON.parse(received[0].body);
  assert.strictEqual(payload.msg_type, 'markdown');
  const md = payload.content.markdown.content;
  passed++;

  // 2. 摘要结构：日期+数量、三件标题、目标行、做法三行（第四行不出现）、关键决策行
  assert.ok(md.includes('复盘日报 2026-01-20'), '含日期');
  assert.ok(md.includes('3 件交付'), '含数量');
  for (const t of ['甲交付：查询闭环', '乙交付：面板落地', '丙交付：无标签交付']) assert.ok(md.includes(t), '含标题 ' + t);
  assert.ok(md.includes('目标：甲交付：查询闭环'), '目标一句话');
  assert.ok(md.includes('· 第一行做法') && md.includes('· 第三行做法'), '做法三行');
  assert.ok(!md.includes('第四行不该出现'), '做法只取三行');
  assert.ok(md.includes('决策：选了纯函数方案'), '关键决策一条');
  passed++;

  // 3. 方法论聚类：聚类A 含两件（共现），r1 同时出现在聚类A 与聚类B，未归类含 r3
  assert.ok(md.includes('▍聚类A（2）'), '聚类A 两条');
  assert.ok(md.includes('▍聚类B（1）'), '聚类B 一条');
  assert.ok(md.includes('▍未归类（1）'), '未归类一条');
  const occurrences = md.split('甲交付：查询闭环').length - 1;
  assert.strictEqual(occurrences, 4, 'r1 双标签共现：出现于两个组，每组标题行+目标行各一次，共 4 处');
  passed++;

  // 4. 无交付日 → 静默不推送
  const r2 = await runDigest(['--date', '2026-01-21', '--webhook', hook]);
  assert.strictEqual(r2.code, 0);
  assert.strictEqual(received.length, 1, '无新增 POST');
  const j2 = JSON.parse(r2.out.trim().split('\n').pop());
  assert.strictEqual(j2.posted, false);
  passed++;

  // 5. dry-run：不 POST，stdout 输出渲染文本
  const r3 = await runDigest(['--date', '2026-01-20', '--webhook', hook, '--dry-run']);
  assert.strictEqual(r3.code, 0);
  assert.strictEqual(received.length, 1, 'dry-run 无 POST');
  assert.ok(r3.out.includes('复盘日报 2026-01-20'), 'stdout 含渲染文本');
  passed++;

  // 6. webhook 不可达 → 重试一次后失败退出
  const r4 = await runDigest(['--date', '2026-01-20', '--webhook', 'http://127.0.0.1:1/hook']);
  assert.strictEqual(r4.code, 1, '失败退出码 1');
  passed++;

  // 7. App API 通道：stub 模拟 open.feishu.cn（token → 群发现 → 发卡片）
  const appHits = { token: 0, chats: 0, messages: [] };
  const appStub = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      const send = (obj) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.url.startsWith('/open-apis/auth/v3/tenant_access_token/internal')) { appHits.token++; send({ code: 0, tenant_access_token: 'tok123' }); }
      else if (req.url.startsWith('/open-apis/im/v1/chats')) { appHits.chats++; send({ code: 0, data: { items: [{ chat_id: 'oc_discovered' }] } }); }
      else if (req.url.startsWith('/open-apis/im/v1/messages')) { appHits.messages.push(body); send({ code: 0 }); }
      else send({ code: 404 });
    });
  });
  await new Promise(r => appStub.listen(0, '127.0.0.1', r));
  const appPort = appStub.address().port;
  const r5 = await runDigest(['--date', '2026-01-20'], {
    FUPAN_FEISHU_BASE: 'http://127.0.0.1:' + appPort,
    FEISHU_APP_ID: 'test_app', FEISHU_APP_SECRET: 'test_sec',
    FUPAN_WEBHOOK_URL: '', FEISHU_WEBHOOK_URL: ''
  });
  assert.strictEqual(r5.code, 0, 'app 通道退出 0: ' + r5.out + r5.err);
  assert.strictEqual(appHits.token, 1, 'token 请求一次');
  assert.strictEqual(appHits.chats, 1, '群发现一次');
  assert.strictEqual(appHits.messages.length, 1, '发消息一次');
  const msg = JSON.parse(appHits.messages[0]);
  assert.strictEqual(msg.receive_id, 'oc_discovered', '自动发现的群');
  assert.strictEqual(msg.msg_type, 'interactive', 'interactive 卡片');
  const card = JSON.parse(msg.content);
  assert.strictEqual(card.header.title.content, '复盘日报 2026-01-20', '卡片标题');
  assert.ok(card.elements[0].content.includes('甲交付：查询闭环'), '卡片含日报正文');
  const j5 = JSON.parse(r5.out.trim().split('\n').pop());
  assert.strictEqual(j5.ok, true);
  passed++;

  // 8. 显式 chat_id：跳过群发现
  const r6 = await runDigest(['--date', '2026-01-20'], {
    FUPAN_FEISHU_BASE: 'http://127.0.0.1:' + appPort,
    FEISHU_APP_ID: 'test_app', FEISHU_APP_SECRET: 'test_sec',
    FUPAN_FEISHU_CHAT_ID: 'oc_fixed',
    FUPAN_WEBHOOK_URL: '', FEISHU_WEBHOOK_URL: ''
  });
  assert.strictEqual(r6.code, 0);
  assert.strictEqual(appHits.chats, 1, '未再次群发现');
  const msg6 = JSON.parse(appHits.messages[appHits.messages.length - 1]);
  assert.strictEqual(msg6.receive_id, 'oc_fixed', '用显式 chat_id');
  passed++;

  appStub.close();

  stub.close();
  console.log('SEAM B: ' + passed + '/8 PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
