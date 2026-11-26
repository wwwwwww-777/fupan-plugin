'use strict';
/* 缝 B：日报 CLI — 模板渲染质量 + 推送通道（webhook stub / 飞书 App stub）。 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const DIGEST = path.join(__dirname, '..', 'digest', 'digest.js');
const DATE = '2026-01-20';

function makeDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fupan-seam-b-'));
  fs.mkdirSync(path.join(dir, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'reports', DATE + '.json'), JSON.stringify({
    date: DATE,
    reports: [
      { id: DATE + '_r2', title: '标题甲', created_at: '2026-01-20T10:00:00.000Z', load_bearing: ['why'], methodology_tags: ['tdd'], stages: { what: '甲是什么', why: '甲为什么' } },
      { id: DATE + '_r1', title: '标题乙', created_at: '2026-01-20T09:00:00.000Z', load_bearing: [], methodology_tags: ['tdd', '孤标签'], stages: { what: '乙是什么' } },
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

function startStub() {
  const hits = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      hits.push({ method: req.method, url: req.url, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url.startsWith('/open-apis/auth/')) res.end(JSON.stringify({ code: 0, tenant_access_token: 'tok-seam-b' }));
      else if (req.url.startsWith('/open-apis/im/v1/chats')) res.end(JSON.stringify({ code: 0, data: { items: [{ chat_id: 'chat-1' }] } }));
      else res.end(JSON.stringify({ code: 0, data: { message_id: 'm1' } }));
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

  // 2. dry-run：渲染质量
  const r1 = await runDigest(['--date', DATE, '--data-dir', dir, '--dry-run']);
  ok(r1.code === 0, 'dry-run 正常退出');
  const md = r1.out.slice(0, r1.out.lastIndexOf('{'));
  ok(md.includes('▍今日概览') && md.includes('▍交付明细'), '概览 + 明细两个区块');
  for (const t of ['标题甲', '标题乙', '标题丙']) {
    ok(md.split(t).length - 1 === 1, '「' + t + '」全文只出现一次（不再按标签重复）');
  }
  ok(md.includes('理解：') && !md.includes('understanding'), '旧八阶段渲染成中文标签');
  const local = (iso) => { const d = new Date(iso); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  ok(md.includes('**1. ' + local('2026-01-20T10:00:00.000Z') + ' 标题甲**') && md.includes('**3. ' + local('2026-01-20T08:00:00.000Z') + ' 标题丙**'), '按时间倒序编号 + 时刻');
  const indexPart = md.slice(md.indexOf('▍方法索引'));
  ok(indexPart.includes('tdd：1、2') && (indexPart.match(/^· /gm) || []).length === 1, '方法索引只列出现 ≥2 件的标签');

  // 3. 长度上限：按整件截断并注明
  const r2 = await runDigest(['--date', DATE, '--data-dir', dir, '--dry-run', '--max-chars', '200']);
  ok(r2.code === 0 && r2.out.includes('件交付没有展开'), '超限按整件截断并注明');

  // 4. webhook 通道
  const stub1 = await startStub();
  const r3 = await runDigest(['--date', DATE, '--data-dir', dir, '--webhook', 'http://127.0.0.1:' + stub1.port + '/hook']);
  ok(r3.code === 0 && lastJson(r3.out).ok === true && lastJson(r3.out).posted === true, 'webhook 推送成功');
  ok(stub1.hits.length === 1 && stub1.hits[0].method === 'POST', '恰好推送一次');
  const sent = JSON.parse(stub1.hits[0].body);
  ok(sent.msg_type === 'markdown' && sent.content.markdown.content.includes('交付明细'), '飞书 markdown 消息体格式正确');
  stub1.server.close();

  // 5. 飞书 App 通道（token → 群发现 → interactive 卡片）
  const stub2 = await startStub();
  const r4 = await runDigest(['--date', DATE, '--data-dir', dir], {
    FUPAN_FEISHU_BASE: 'http://127.0.0.1:' + stub2.port,
    FEISHU_APP_ID: 'app-id', FEISHU_APP_SECRET: 'app-secret'
  });
  ok(r4.code === 0 && lastJson(r4.out).ok === true, 'App 通道推送成功');
  const msgPost = stub2.hits.find((x) => x.url.startsWith('/open-apis/im/v1/messages'));
  ok(msgPost.url.includes('receive_id_type=chat_id'), 'App 通道按群发消息');
  const card = JSON.parse(JSON.parse(msgPost.body).content);
  ok(card.header.title.content === '复盘日报 ' + DATE && card.elements[0].content.includes('交付明细'), 'interactive 卡片带标题与正文');
  stub2.server.close();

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

  console.log('SEAM B: ' + passed + ' PASS');
  process.exit(0);
}

main().catch((e) => { console.error('SEAM B FAIL:', e.message); process.exit(1); });
