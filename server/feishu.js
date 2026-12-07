'use strict';
/* 最小飞书发送器（v0.19 阶段 3）：只发一条 markdown/卡片，不做分片与群发现。
 * 通道与 digest 一致：webhook（可签名）优先，否则企业自建应用（需要 chat_id）。
 * 群发现故意不做——对账消息每天最多一条，配置错应该报错而不是猜群。
 */
const crypto = require('crypto');

function feishuSign(secret, timestamp) {
  return crypto.createHmac('sha256', timestamp + '\n' + secret).update('').digest('base64');
}

function loadEnvFile(file) {
  const fs = require('fs');
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=(.*)$/.exec(line);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
    }
  } catch (e) { /* 没有这个文件 */ }
}

function netErr(err) {
  const cause = err && err.cause && (err.cause.code || err.cause.message);
  return (err && err.message ? err.message : String(err)) + (cause ? ' (' + cause + ')' : '');
}

async function postWebhook(url, secret, title, text) {
  const body = { msg_type: 'markdown', content: { markdown: { content: '**' + title + '**\n\n' + text } } };
  if (secret) {
    const timestamp = Math.floor(Date.now() / 1000);
    body.timestamp = timestamp;
    body.sign = feishuSign(secret, timestamp);
  }
  let res; let data = {};
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    try { data = await res.json(); } catch (e) { /* 非 JSON */ }
  } catch (e) { return { ok: false, channel: 'webhook', error: netErr(e) }; }
  const code = (data && typeof data.code !== 'undefined') ? data.code : ((data && typeof data.StatusCode !== 'undefined') ? data.StatusCode : undefined);
  if (res.status >= 400 || (code !== undefined && code !== 0)) {
    return { ok: false, channel: 'webhook', error: 'HTTP ' + res.status + ' ' + (data.msg || data.StatusMessage || '') };
  }
  return { ok: true, channel: 'webhook' };
}

async function appJson(method, url, body, headers) {
  const res = await fetch(url, { method: method, headers: Object.assign({ 'content-type': 'application/json' }, headers || {}), body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  let text = ''; try { text = await res.text(); } catch (e) { /* ignore */ }
  let data = {}; try { data = JSON.parse(text); } catch (e) { data = { raw: text.slice(0, 200) }; }
  return { status: res.status, data: data };
}

async function postApp(cfg, title, text) {
  const base = process.env.FUPAN_FEISHU_BASE || 'https://open.feishu.cn';
  const tok = await appJson('POST', base + '/open-apis/auth/v3/tenant_access_token/internal', { app_id: cfg.appId, app_secret: cfg.appSecret });
  if (tok.status >= 400 || tok.data.code !== 0) return { ok: false, channel: 'app', error: '取 token 失败：HTTP ' + tok.status + ' ' + (tok.data.msg || '') };
  if (!cfg.chatId) return { ok: false, channel: 'app', error: '没有 FUPAN_FEISHU_CHAT_ID：应用通道需要显式群 id（不做猜群）' };
  const card = { config: { wide_screen_mode: true }, header: { title: { tag: 'plain_text', content: title }, template: 'blue' }, elements: [{ tag: 'markdown', content: text }] };
  const r = await appJson('POST', base + '/open-apis/im/v1/messages?receive_id_type=chat_id', { receive_id: cfg.chatId, msg_type: 'interactive', content: JSON.stringify(card) }, { authorization: 'Bearer ' + tok.data.tenant_access_token });
  if (r.status >= 400 || r.data.code !== 0) return { ok: false, channel: 'app', error: '发送失败：HTTP ' + r.status + ' ' + (r.data.msg || '') };
  return { ok: true, channel: 'app' };
}

/* cfg: {webhook, secret, appId, appSecret, chatId, title, text, dryRun} */
async function sendMarkdown(cfg) {
  if (cfg.dryRun) return { ok: true, channel: 'dry-run' };
  if (cfg.webhook) return postWebhook(cfg.webhook, cfg.secret, cfg.title || '复盘对账', cfg.text);
  if (cfg.appId && cfg.appSecret) return postApp(cfg, cfg.title || '复盘对账', cfg.text);
  return { ok: false, channel: 'none', error: '没有推送通道：配置 FUPAN_WEBHOOK_URL / FEISHU_WEBHOOK_URL 或 FEISHU_APP_ID + FEISHU_APP_SECRET + FUPAN_FEISHU_CHAT_ID' };
}

module.exports = { sendMarkdown, loadEnvFile, feishuSign };
