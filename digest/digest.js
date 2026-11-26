#!/usr/bin/env node
'use strict';
/* 复盘日报 — 工单05：读当日存储 → 模板渲染（无 LLM）→ POST 飞书。
   零依赖 CLI。当日无交付 → 静默不推送。
   用法：node digest/digest.js [--date YYYY-MM-DD] [--data-dir PATH] [--webhook URL] [--secret S] [--dry-run] [--max-chars N]
   环境回退：FUPAN_DATA_DIR / FUPAN_WEBHOOK_URL / FEISHU_WEBHOOK_URL / FEISHU_SECRET

   渲染纪律（内容质量优先）：
   - 每件交付只出现一次（旧版按标签共现会把同一件重复 4 遍，读起来像噪声）；
   - 四问按固定顺序展开，标签表取自 server/view-model.js，旧八阶段格式也渲染成中文；
   - 消息有长度上限，超了按整件截断并注明还有几件，不硬塞半句话。 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { stageLabel, orderedStageKeys } = require('../server/view-model');

const LINE_CHARS = 160;
const DEFAULT_MAX_CHARS = 20000;
const MULTILINE_STAGES = new Set(['how', 'execution', 'iterations']);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--date') out.date = argv[++i];
    else if (a === '--data-dir') out.dataDir = argv[++i];
    else if (a === '--webhook') out.webhook = argv[++i];
    else if (a === '--secret') out.secret = argv[++i];
    else if (a === '--max-chars') out.maxChars = parseInt(argv[++i], 10);
    else if (a === '--dry-run') out.dryRun = true;
    else { console.error('未知参数：' + a); process.exit(2); }
  }
  return out;
}

/* 凭据外置：data-dir 下的 feishu.env（KEY=VALUE 每行一条，# 为注释）。已存在的环境变量优先，
   所以本地调试可用 env 覆盖、计划任务走文件。凭据不再写进 .cmd 脚本本身。 */
function loadEnvFile(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if (v.length >= 2 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'")))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

function today() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function hhmm(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function excerpt(text, maxLines) {
  if (!text) return [];
  return String(text)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, maxLines)
    .map(s => (s.length > LINE_CHARS ? s.slice(0, LINE_CHARS) + '…' : s));
}

function stageLines(label, text, maxLines) {
  const lines = excerpt(text, maxLines);
  if (!lines.length) return [];
  if (lines.length === 1) return [label + '：' + lines[0]];
  return [label + '：'].concat(lines.map(l => '· ' + l));
}

function renderItem(index, r) {
  const out = [];
  const lb = (r.load_bearing || []).map(stageLabel).join('、');
  out.push('**' + index + '. ' + hhmm(r.created_at) + ' ' + r.title + '**' + (lb ? '〔承重：' + lb + '〕' : ''));
  const keys = orderedStageKeys(r.stages);
  if (!keys.length) out.push('（这份报告没有填写四问内容）');
  for (const k of keys) {
    out.push.apply(out, stageLines(stageLabel(k), r.stages[k], MULTILINE_STAGES.has(k) ? 3 : 2));
  }
  return out;
}

function renderOverview(reports) {
  const out = ['**▍今日概览**'];
  const lbCount = new Map();
  for (const r of reports) {
    for (const k of (r.load_bearing || [])) lbCount.set(k, (lbCount.get(k) || 0) + 1);
  }
  const lb = Array.from(lbCount.entries()).sort((a, b) => b[1] - a[1])
    .map(([k, n]) => stageLabel(k) + ' ' + n + ' 件');
  if (lb.length) out.push('· 承重分布：' + lb.join(' · '));
  const tags = [];
  for (const r of reports) for (const t of (r.methodology_tags || [])) if (t) tags.push(t);
  const uniq = Array.from(new Set(tags));
  if (uniq.length) {
    out.push('· 方法标签：' + uniq.slice(0, 8).join('、') + (uniq.length > 8 ? ' 等 ' + uniq.length + ' 个' : ''));
  }
  const times = reports.map(r => hhmm(r.created_at)).filter(Boolean).sort();
  if (times.length) out.push('· 时间跨度：' + times[0] + ' – ' + times[times.length - 1]);
  return out;
}

function renderIndex(reports) {
  const byTag = new Map();
  reports.forEach(function (r, i) {
    for (const t of (r.methodology_tags || [])) {
      if (!t) continue;
      if (!byTag.has(t)) byTag.set(t, []);
      byTag.get(t).push(i + 1);
    }
  });
  const shared = Array.from(byTag.entries())
    .filter(([, idx]) => idx.length >= 2)
    .sort((a, b) => b[1].length - a[1].length || String(a[0]).localeCompare(String(b[0]), 'zh'));
  if (!shared.length) return [];
  return ['**▍方法索引**（出现 ≥2 件的套路；编号对应上面的交付）']
    .concat(shared.map(([tag, idx]) => '· ' + tag + '：' + idx.join('、')));
}

function renderDigest(date, reports, opts) {
  const maxChars = (opts && opts.maxChars > 0) ? opts.maxChars : DEFAULT_MAX_CHARS;
  const sorted = reports.slice().sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  const head = ['**复盘日报 ' + date + ' · ' + sorted.length + ' 件交付**', '']
    .concat(renderOverview(sorted))
    .concat(['', '**▍交付明细**', '']);

  const items = sorted.map((r, i) => renderItem(i + 1, r));
  const index = renderIndex(sorted);
  if (index.length) index.unshift('');
  const indexText = index.join('\n');

  const kept = [];
  let used = head.join('\n').length + indexText.length;
  for (const item of items) {
    const t = item.join('\n');
    if (used + t.length + 2 > maxChars) break;
    kept.push(item);
    used += t.length + 2;
  }
  const dropped = items.length - kept.length;

  const out = head.slice();
  kept.forEach(function (item, i) {
    if (i > 0) out.push('');
    out.push.apply(out, item);
  });
  if (dropped > 0) {
    out.push('');
    out.push('> 还有 ' + dropped + ' 件交付没有展开（单条消息长度上限），完整内容见 DSH 会话面板「复盘」。');
  } else if (indexText) {
    out.push.apply(out, index);
  }
  return out.join('\n');
}

function feishuSign(secret, timestamp) {
  const stringToSign = timestamp + '\n' + secret;
  return crypto.createHmac('sha256', stringToSign).update('').digest('base64');
}

// ---- 飞书企业自建应用推送（照抄 tech-intel briefing/feishu-app.ts：token → 群发现 → interactive 卡片）----
/* 运行时读取（而非模块加载时）：feishu.env 由 main() 在首次调用前装载 */
function appBase() { return process.env.FUPAN_FEISHU_BASE || 'https://open.feishu.cn'; }

async function appJson(method, url, body, headers) {
  const res = await fetch(url, {
    method: method,
    headers: Object.assign({ 'content-type': 'application/json' }, headers || {}),
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  let data = {};
  try { data = await res.json(); } catch { /* 非 JSON 响应 */ }
  return { status: res.status, data: data };
}

async function postFeishuApp(appId, appSecret, chatIdOpt, title, markdown) {
  let lastErr = '';
  for (let attempt = 0; attempt < 2; attempt++) {  // 5xx/网络错重试一次；4xx 不重试
    try {
      const t = await appJson('POST', appBase() + '/open-apis/auth/v3/tenant_access_token/internal', { app_id: appId, app_secret: appSecret });
      if (t.data.code !== 0 || typeof t.data.tenant_access_token !== 'string') throw new Error('token error: ' + t.data.code + ' ' + (t.data.msg || ''));
      const token = t.data.tenant_access_token;
      let chatId = chatIdOpt;
      if (!chatId) {
        const c = await appJson('GET', appBase() + '/open-apis/im/v1/chats?page_size=20', undefined, { authorization: 'Bearer ' + token });
        const items = (c.data.data && c.data.data.items) || [];
        const first = items.find(x => typeof x.chat_id === 'string');
        if (!first) throw new Error('机器人未加入任何群聊：请把机器人加入一个群，或配置 FUPAN_FEISHU_CHAT_ID');
        chatId = first.chat_id;
      }
      const card = {
        config: { wide_screen_mode: true },
        header: { title: { tag: 'plain_text', content: title }, template: 'blue' },
        elements: [{ tag: 'markdown', content: markdown }]
      };
      const s = await appJson('POST', appBase() + '/open-apis/im/v1/messages?receive_id_type=chat_id',
        { receive_id: chatId, msg_type: 'interactive', content: JSON.stringify(card) },
        { authorization: 'Bearer ' + token });
      if (s.status < 400 && s.data.code === 0) return { ok: true, chatId: chatId };
      lastErr = 'HTTP ' + s.status + (s.data.code !== undefined ? ' feishu ' + s.data.code + ': ' + (s.data.msg || '') : '');
      if (s.status < 500) return { ok: false, error: lastErr };
    } catch (err) { lastErr = err && err.message ? err.message : String(err); }
  }
  return { ok: false, error: lastErr };
}

async function postWebhook(url, markdown, secret) {
  const body = { msg_type: 'markdown', content: { markdown: { content: markdown } } };
  if (secret) {
    const timestamp = Math.floor(Date.now() / 1000);
    body.timestamp = timestamp;
    body.sign = feishuSign(secret, timestamp);
  }
  let lastErr = '';
  for (let attempt = 0; attempt < 2; attempt++) {  // 失败重试一次
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.code === 0) return { ok: true };
      lastErr = 'HTTP ' + res.status + (data.code !== undefined ? ' code ' + data.code : '');
    } catch (err) {
      lastErr = err && err.message ? err.message : String(err);
    }
  }
  return { ok: false, error: lastErr };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const date = args.date || today();
  const dataDir = args.dataDir || process.env.FUPAN_DATA_DIR || path.join(os.homedir(), '.dsh-fupan');
  loadEnvFile(path.join(dataDir, 'feishu.env'));
  const webhook = args.webhook || process.env.FUPAN_WEBHOOK_URL || process.env.FEISHU_WEBHOOK_URL;
  const secret = args.secret || process.env.FEISHU_SECRET;
  const appId = process.env.FEISHU_APP_ID;
  const appSecret = process.env.FEISHU_APP_SECRET;
  const chatIdOpt = process.env.FUPAN_FEISHU_CHAT_ID || process.env.FEISHU_CHAT_ID;

  let day = null;
  try { day = JSON.parse(fs.readFileSync(path.join(dataDir, 'reports', date + '.json'), 'utf8')); } catch { /* 无当日文件 */ }
  const reports = (day && Array.isArray(day.reports)) ? day.reports : [];
  if (reports.length === 0) {
    console.log(JSON.stringify({ ok: true, posted: false, date: date, count: 0, reason: 'no-deliveries' }));
    return;  // 静默：无交付不推送
  }

  const markdown = renderDigest(date, reports, { maxChars: args.maxChars });
  const hasChannel = Boolean(webhook || (appId && appSecret));

  if (args.dryRun) {
    console.log(markdown);
    console.log(JSON.stringify({ ok: true, posted: false, date: date, count: reports.length, dryRun: true }));
    return;
  }
  if (!hasChannel) {
    // 没通道是配置错误，不能把整篇日报灌进计划任务日志
    console.error('未配置推送通道：请设置 FUPAN_WEBHOOK_URL / FEISHU_WEBHOOK_URL，或 FEISHU_APP_ID + FEISHU_APP_SECRET');
    console.log(JSON.stringify({ ok: false, posted: false, date: date, count: reports.length, error: 'no-push-channel' }));
    process.exit(1);
  }

  let result;
  if (webhook) result = await postWebhook(webhook, markdown, secret);
  else result = await postFeishuApp(appId, appSecret, chatIdOpt, '复盘日报 ' + date, markdown);
  console.log(JSON.stringify(Object.assign({ posted: result.ok, date: date, count: reports.length }, result)));
  if (!result.ok) process.exit(1);
}

main().catch((e) => { console.error('digest failed: ' + (e && e.message ? e.message : e)); process.exit(1); });
