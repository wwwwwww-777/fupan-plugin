#!/usr/bin/env node
'use strict';
/* 复盘日报 — 工单05：读当日存储 → 模板渲染（无 LLM）→ POST 飞书 webhook。
   零依赖 CLI。当日无交付 → 静默不推送。
   用法：node digest/digest.js [--date YYYY-MM-DD] [--data-dir PATH] [--webhook URL] [--secret S] [--dry-run]
   环境回退：FUPAN_DATA_DIR / FUPAN_WEBHOOK_URL / FEISHU_WEBHOOK_URL / FEISHU_SECRET */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const STAGE_LABELS = {
  understanding: '理解', investigation: '侦查', options: '方案生成', decision: '决策',
  execution: '执行', iterations: '试错与转折', verification: '验证', delivery: '交付'
};
const LINE_MAX = 60;

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--date') out.date = argv[++i];
    else if (a === '--data-dir') out.dataDir = argv[++i];
    else if (a === '--webhook') out.webhook = argv[++i];
    else if (a === '--secret') out.secret = argv[++i];
    else if (a === '--dry-run') out.dryRun = true;
    else { console.error('未知参数：' + a); process.exit(2); }
  }
  return out;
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

function firstLines(text, n) {
  if (!text) return [];
  return String(text).split('\n').map(s => s.trim()).filter(Boolean).slice(0, n)
    .map(s => (s.length > LINE_MAX ? s.slice(0, LINE_MAX) + '…' : s));
}

function renderDigest(date, reports) {
  const lines = [];
  lines.push('**复盘日报 ' + date + ' · ' + reports.length + ' 件交付**');
  lines.push('');

  // 方法论聚类：按标签分组（共现 — 一件交付可在多个组出现），组按成员数降序
  const groups = new Map();
  for (const r of reports) {
    const tags = (r.methodology_tags || []).filter(Boolean);
    if (tags.length === 0) {
      if (!groups.has('未归类')) groups.set('未归类', []);
      groups.get('未归类').push(r);
    } else {
      for (const t of tags) {
        if (!groups.has(t)) groups.set(t, []);
        groups.get(t).push(r);
      }
    }
  }
  const ordered = Array.from(groups.entries())
    .sort((a, b) => b[1].length - a[1].length || String(a[0]).localeCompare(String(b[0]), 'zh'));

  for (const [tag, items] of ordered) {
    lines.push('**▍' + tag + '（' + items.length + '）**');
    for (const r of items) {
      const lb = (r.load_bearing || []).map(k => STAGE_LABELS[k] || k).join('、');
      lines.push('**' + hhmm(r.created_at) + ' ' + r.title + '**' + (lb ? '〔承重：' + lb + '〕' : ''));
      lines.push('目标：' + r.title);
      const how = firstLines(r.stages && (r.stages.execution || r.stages.investigation), 3);
      for (const h of how) lines.push('· ' + h);
      const dec = firstLines(r.stages && r.stages.decision, 1)[0];
      if (dec) lines.push('决策：' + dec);
      lines.push('');
    }
  }
  return lines.join('\n');
}

function feishuSign(secret, timestamp) {
  const stringToSign = timestamp + '\n' + secret;
  return crypto.createHmac('sha256', stringToSign).update('').digest('base64');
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
  const webhook = args.webhook || process.env.FUPAN_WEBHOOK_URL || process.env.FEISHU_WEBHOOK_URL;
  const secret = args.secret || process.env.FEISHU_SECRET;

  let day = null;
  try { day = JSON.parse(fs.readFileSync(path.join(dataDir, 'reports', date + '.json'), 'utf8')); } catch { /* 无当日文件 */ }
  const reports = (day && day.reports) || [];
  if (reports.length === 0) {
    console.log(JSON.stringify({ ok: true, posted: false, date: date, count: 0, reason: 'no-deliveries' }));
    return;  // 静默：无交付不推送
  }

  const markdown = renderDigest(date, reports);
  if (args.dryRun || !webhook) {
    console.log(markdown);
    console.log(JSON.stringify({ ok: true, posted: false, date: date, count: reports.length, dryRun: true }));
    return;
  }
  const result = await postWebhook(webhook, markdown, secret);
  console.log(JSON.stringify(Object.assign({ date: date, count: reports.length }, result)));
  if (!result.ok) process.exit(1);
}

main().catch((e) => { console.error('digest failed: ' + (e && e.message ? e.message : e)); process.exit(1); });
