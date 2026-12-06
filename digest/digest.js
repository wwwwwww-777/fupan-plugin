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
const { stageLabel, orderedStageKeys, summaryOf, TAG_IDS } = require('../server/view-model');

const LINE_CHARS = 160;
const DEFAULT_MAX_CHARS = 20000;
const MULTILINE_STAGES = new Set(['how', 'execution', 'iterations']);

/* 参数解析：缺值 / 非法值一律 exit 2。以前 `--date` 后面漏值会静默退化成"今天"，推错一天。 */
function parseArgs(argv) {
  const out = {};
  const need = (i, flag) => {
    const v = argv[i + 1];
    if (v === undefined || String(v).startsWith('--')) {
      console.error(flag + ' 后面缺值'); process.exit(2);
    }
    return v;
  };
  const num = (i, flag) => {
    const n = parseInt(need(i, flag), 10);
    if (!Number.isFinite(n)) { console.error(flag + ' 需要整数'); process.exit(2); }
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--date') { out.date = need(i, a); i++; }
    else if (a === '--data-dir') { out.dataDir = need(i, a); i++; }
    else if (a === '--webhook') { out.webhook = need(i, a); i++; }
    else if (a === '--secret') { out.secret = need(i, a); i++; }
    else if (a === '--chat-id') { out.chatId = need(i, a); i++; }
    else if (a === '--max-chars') { out.maxChars = num(i, a); i++; }
    else if (a === '--expand') { out.expand = num(i, a); i++; }
    else if (a === '--full') out.full = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--force') out.force = true;
    else if (a === '--catch-up') out.catchUp = true;
    else if (a === '--catch-up-days') { out.catchUpDays = num(i, a); i++; }
    else if (a === '--no-dedupe') out.noDedupe = true;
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

/* 「哪一天」「几点」只有一种口径：Asia/Shanghai（dates.js）。
   云端 runner 是 UTC——today()/hhmm() 用本地时区会在云端整体偏 8 小时。 */
const { shanghaiDay, shanghaiToday, shanghaiHhmm, shanghaiMidnight, shanghaiShift } = require('../server/dates.js');

function today() {
  return shanghaiToday();
}

function hhmm(iso) {
  return shanghaiHhmm(iso);
}

/* 云端兜底槽的时间闸门（v0.17）：GitHub 的 schedule 是 best-effort——实测既会迟到
   3.5~4.5 小时，也会把几个槽攒成一批补跑，落到白天任意时刻（12/1 11:36、12/2 19:37 都发生过）。
   而发送是「谁先发谁赢」（pushed 账本 + 群内去重）：兜底槽一旦抢在 21:00 之前跑，
   当天准点的主发就只能被去重跳过，群里收到的是白天某一刻的日报。
   所以 Actions 的 schedule 事件触发的运行，早于 notBefore（默认北京 21:00）整轮静默退出，
   把准点让给 cron-job.org 的主发；迟到的槽照常补发，兜底仍然在。
   本机计划任务没有 GITHUB_EVENT_NAME，不受这条限制（它的口径是「开机就补」）。
   --force 演练时可绕过闸门。 */
function cloudScheduleGate(args) {
  if (args.force === true) return null;
  if (process.env.GITHUB_EVENT_NAME !== 'schedule') return null;
  const notBefore = process.env.FUPAN_CLOUD_NOT_BEFORE || '21:00';
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(notBefore));
  if (!m) return null;
  /* 'HH:mm' 零填充，直接按字符串比大小就是按时刻比 */
  const now = shanghaiHhmm(new Date().toISOString());
  if (!now) return null;
  const gate = String(m[1]).padStart(2, '0') + ':' + m[2];
  return now < gate ? { now: now, notBefore: gate } : null;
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

function shrink(text, max) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}

/* 每件一行：时间 + 标题 + 一句话结论。日报的主体就是这 N 行。 */
function renderLine(index, r) {
  const s = shrink(summaryOf(r), 90);
  const redundant = !s || String(r.title || '').indexOf(s) >= 0 || s.indexOf(String(r.title || '')) >= 0;
  const mark = r.source === 'backfill' ? '〔回填〕' : '';
  return '**' + index + '. ' + hhmm(r.occurred_at || r.created_at) + ' ' + String(r.title || '').trim() + mark + '**' + (redundant ? '' : ' —— ' + s);
}

/* 从 why 段取「最承重的一条设计选择」：优先第一行，第一行只是开场白时
   取第一处带「——」的句子——它是「选 X，没选 Y——因为 Z」的落点。 */
function keyChoice(r) {
  const why = (r.stages || {}).why;
  if (!why) return '';
  const raw = String(why).replace(/\r\n?/g, '\n');
  const lines = raw.split('\n').map(s => s.trim()).filter(Boolean);
  if (!lines.length) return '';
  let chosen = '';
  if (lines[0].indexOf('——') >= 0) {
    chosen = lines[0];
  } else {
    const withDash = raw.split(/\n|。/).map(s => s.trim()).filter(s => s.indexOf('——') >= 0);
    chosen = withDash.length ? withDash[0] : lines[0];
  }
  /* 存量报告常把几条选择用「；」并排写在一行：只留第一条，
     否则日报的「关键选择」又变成一根长面条。 */
  const semi = chosen.indexOf('；');
  return semi > 8 ? chosen.slice(0, semi) : chosen;
}

function renderItem(index, r) {
  const out = [];
  const lb = (r.load_bearing || []).map(stageLabel).join('、');
  const mark = r.source === 'backfill' ? '〔回填〕' : '';
  out.push('**' + index + '. ' + hhmm(r.occurred_at || r.created_at) + ' ' + (r.title || '') + mark + '**' + (lb ? '〔承重：' + lb + '〕' : ''));
  const keys = orderedStageKeys(r.stages);
  if (!keys.length) out.push('（这份报告没有填写四问内容）');
  for (const k of keys) {
    out.push.apply(out, stageLines(stageLabel(k), r.stages[k], MULTILINE_STAGES.has(k) ? 3 : 2));
  }
  /* 核心两段在 --full 里也紧跟四问：归档与人工复核同样需要「判断怎么改的」 */
  const pv = String(r.pivot || '').split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
  if (pv.length) out.push.apply(out, stageLines('判断转折', pv.join('\n'), 2));
  if (String(r.insight || '').trim()) out.push.apply(out, stageLines('可带走的一句', String(r.insight).trim(), 1));
  /* 证据也要进归档形态：面板与「复制 Markdown」都有，--full 不该少 */
  if (String(r.evidence || '').trim()) out.push.apply(out, stageLines('证据', String(r.evidence).trim(), 2));
  /* 质量分：归档要能直接读出「这份值不值得看」，问题项最多列两条 */
  if (r.quality && typeof r.quality.score === 'number') {
    const iss = (r.quality.issues || []).slice(0, 2).join('；');
    out.push('质量：' + r.quality.score + ' / 100' + (iss ? '（' + iss + '）' : ''));
  }
  return out;
}

function qualityAvg(list) {
  const scored = list.filter(function (r) { return r.quality && typeof r.quality.score === 'number'; });
  if (!scored.length) return null;
  return Math.round(scored.reduce(function (a, r) { return a + r.quality.score; }, 0) / scored.length);
}

function renderOverview(reports) {
  const out = ['**▍今日概览**'];
  /* 现场稿与回填稿的质量口径必须分开：回填按纪律只写标题+结论，规则不扣分，
     两者混算会把均分抬高（存量 157 份：混合 81，现场仅 68）。 */
  const live = reports.filter(function (r) { return r.source !== 'backfill'; });
  const back = reports.filter(function (r) { return r.source === 'backfill'; });
  const la = qualityAvg(live);
  const ba = qualityAvg(back);
  const parts = ['现场 ' + live.length + ' 件' + (la === null ? '' : '（均分 ' + la + '）')];
  if (back.length) parts.push('回填 ' + back.length + ' 件' + (ba === null ? '' : '（均分 ' + ba + '）'));
  out.push('· 构成：' + parts.join(' · '));
  if (!live.length && back.length) {
    out.push('> 今天全是回填稿：只有标题和结论，四问内容是空的（回填按纪律不写四问）。');
  }
  /* v0.18：现场稿的缺口要能看见。只有均分不够——读者要知道"缺的是判断转折还是可带走的一句"，
     否则每天看到的都是"68 分还行"，不知道去哪改。只计现场稿（回填按纪律本来就不写）。 */
  if (live.length) {
    const noPivot = live.filter(function (r) { return !String(r.pivot || '').trim(); }).length;
    const noInsight = live.filter(function (r) { return !String(r.insight || '').trim(); }).length;
    const gaps = [];
    if (noPivot) gaps.push('缺判断转折 ' + noPivot + ' 件');
    if (noInsight) gaps.push('缺可带走一句 ' + noInsight + ' 件');
    if (gaps.length) out.push('· 现场稿缺口：' + gaps.join(' · '));
  }
  const lbCount = new Map();
  for (const r of reports) {
    for (const k of (r.load_bearing || [])) lbCount.set(k, (lbCount.get(k) || 0) + 1);
  }
  const lb = Array.from(lbCount.entries()).sort((a, b) => b[1] - a[1])
    .map(([k, n]) => stageLabel(k) + ' ' + n + ' 件');
  /* 只有一个承重键时这行是废话（存量 125/127 都是 why）：两个以上才值得占一行 */
  if (lb.length >= 2) out.push('· 承重分布：' + lb.join(' · '));
  /* 方法标签不再在这里列——那和下面的「今日方法」是同一批词的两种写法 */
  /* 跨度不到 5 分钟就不写——「14:41 – 14:41」这种行只是噪声 */
  const times = reports.map(r => hhmm(r.occurred_at || r.created_at)).filter(Boolean).sort();
  if (times.length > 1 && times[0] !== times[times.length - 1]) {
    out.push('· 时间跨度：' + times[0] + ' – ' + times[times.length - 1]);
  }
  return out;
}

function renderIndex(reports) {
  const byTag = new Map();
  reports.forEach(function (r, i) {
    for (const t of (r.methodology_tags || [])) {
      if (!t) continue;
      /* 只认真受控词表：历史标签是自由文本（今天 13 件里有 23 种写法），
         全列出来就是另一堵墙——「方法」这一段的意义正是那 11 个可复用的词。 */
      if (TAG_IDS.indexOf(t) < 0) continue;
      if (!byTag.has(t)) byTag.set(t, []);
      byTag.get(t).push(i + 1);
    }
  });
  /* 受控词表只有 11 项，"一天内出现 ≥2 件"几乎永远不成立（真实语料 79% 的标签是单例），
     按 ≥2 过滤的结果是这一段长期为空。改成"今天用过哪些方法、各落在哪几件"——
     编号直接指回明细，读者能顺藤摸瓜；跨天复现留给面板的标签筛选。 */
  const used = Array.from(byTag.entries())
    .sort((a, b) => b[1].length - a[1].length || String(a[0]).localeCompare(String(b[0]), 'zh'));
  if (!used.length) return [];
  return ['**▍今日方法**（编号对应上面的交付）']
    .concat(used.slice(0, 8).map(([tag, idx]) => '· ' + tag + '：' + idx.join('、')));
}

/* 核心（v0.12）：读者最想先看到的是「判断怎么改的」和「能带走的一句」，
   所以它们在日报里排在「关键选择」之前——关键选择讲成品，这两段讲认知。 */
function renderCore(sorted) {
  const insights = [];
  const pivots = [];
  sorted.forEach((r, i) => {
    const ins = String(r.insight || '').trim();
    if (ins) insights.push({ n: i + 1, text: ins });
    const pv = String(r.pivot || '').split('\n').map((s) => s.trim()).filter(Boolean);
    if (pv.length) pivots.push({ n: i + 1, lines: pv.slice(0, 2) });
  });
  const out = [];
  if (insights.length) {
    out.push('', '**▍可带走的判断**');
    insights.slice(0, 5).forEach((x) => out.push('· ' + x.n + '. ' + shrink(x.text, 60)));
    if (insights.length > 5) out.push('> 还有 ' + (insights.length - 5) + ' 条，见本机面板。');
  }
  if (pivots.length) {
    out.push('', '**▍判断转折**（每件一条：原以为 → 看到 → 于是）');
    pivots.slice(0, 3).forEach((x) => x.lines.forEach((l, j) => out.push('· ' + (j === 0 ? x.n + '. ' : '   ') + shrink(l, 110))));
    if (pivots.length > 3) out.push('> 还有 ' + (pivots.length - 3) + ' 件有判断转折，见本机面板。');
  }
  return out;
}

/* 默认形态：三层。概览 3 行 → 每件一行 → 关键选择几条。
   13 件交付的一天从 96 行 / 6335 字符压到 45 行 / 1667 字符，两分钟能读完；
   全文仍在面板里，日报只负责「今天干了什么、哪条值得记住」。 */
function renderLayered(date, reports, opts) {
  const maxChars = (opts && opts.maxChars > 0) ? opts.maxChars : DEFAULT_MAX_CHARS;
  const expand = (opts && Number.isFinite(opts.expand) && opts.expand >= 0) ? opts.expand : 3;
  const sorted = reports.slice().sort((a, b) => String(b.occurred_at || b.created_at || '').localeCompare(String(a.occurred_at || a.created_at || '')));

  let head = ['**复盘日报 ' + date + ' · ' + sorted.length + ' 件交付**', '']
    .concat(renderOverview(sorted));
  const idx = renderIndex(sorted);
  if (idx.length) head = head.concat([''], idx);
  const lines = sorted.map((r, i) => renderLine(i + 1, r));

  const choices = sorted.map((r, i) => ({ n: i + 1, text: keyChoice(r) })).filter(x => x.text);
  const picked = choices.slice(0, expand);
  const core = renderCore(sorted);
  const tail = core.concat(picked.length
    ? [''].concat(['**▍关键选择**（' + (choices.length > picked.length
        ? '每件取 why 段最承重的一条；' + choices.length + ' 件有设计选择，这里取前 ' + picked.length + ' 条，其余见面板'
        : '每件最承重的那条设计选择') + '）'])
        .concat(picked.map(x => '· ' + x.n + '. ' + shrink(x.text, 120)))
    : []);

  /* 每件之间空一行：飞书与多数 Markdown 渲染器会把连续行并成一段，
     空行才能保证「一件一块」的视觉分块。 */
  const assemble = (keptLines, keptTail) => {
    const parts = [head.concat(['', '**▍交付明细**']).join('\n'), keptLines.join('\n\n')];
    if (keptLines.length < lines.length) {
      parts.push('> 还有 ' + (lines.length - keptLines.length) + ' 件没展开：本机面板「复盘」或加 --full 看全文。');
    }
    if (keptTail.length) parts.push(keptTail.join('\n'));
    return parts.filter(Boolean).join('\n\n');
  };

  let keptLines = lines.slice();
  let keptTail = tail.slice();
  let text = assemble(keptLines, keptTail);
  while (text.length > maxChars && keptTail.length) { keptTail = []; text = assemble(keptLines, keptTail); }
  while (text.length > maxChars && keptLines.length > 1) { keptLines.pop(); text = assemble(keptLines, keptTail); }
  return text;
}

/* v0.5 的全量形态：每件展开四问（--full 保留，供演示、归档、人工复核）。 */
function renderDigestFull(date, reports, opts) {
  const maxChars = (opts && opts.maxChars > 0) ? opts.maxChars : DEFAULT_MAX_CHARS;
  const sorted = reports.slice().sort((a, b) => String(b.occurred_at || b.created_at || '').localeCompare(String(a.occurred_at || a.created_at || '')));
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
  let text = '';
  try { text = await res.text(); } catch { /* 读不到 body */ }
  let data = {};
  try { data = JSON.parse(text); } catch { /* 非 JSON 响应 */ }
  return { status: res.status, data: data, text: text.slice(0, 300) };
}

/* 错误信息必须能诊断：状态码 + 响应前 300 字 + 网络错的原因（err.cause.code 才是 ECONNREFUSED 那种真话） */
function httpErr(prefix, r) {
  const bits = ['HTTP ' + r.status];
  if (r.data && r.data.code !== undefined) bits.push('feishu ' + r.data.code + ': ' + (r.data.msg || ''));
  else if (r.text) bits.push(r.text);
  return prefix + ' ' + bits.join(' ');
}
function netErr(err) {
  const cause = err && err.cause && (err.cause.code || err.cause.message);
  return (err && err.message ? err.message : String(err)) + (cause ? ' (' + cause + ')' : '');
}

/* 群发现：默认必须显式配置；没配才自动找，且只认名字里带 FUPAN_FEISHU_CHAT_NAME（默认「复盘」）的群，
   分页翻完再判。以前取返回里的第一个 chat_id，机器人进了多个群就会把日报发到无关群。 */
async function discoverChat(token) {
  const want = process.env.FUPAN_FEISHU_CHAT_NAME || '复盘';
  const found = [];
  let pageToken = '';
  for (let page = 0; page < 10; page++) {
    const url = appBase() + '/open-apis/im/v1/chats?page_size=50' + (pageToken ? '&page_token=' + encodeURIComponent(pageToken) : '');
    const c = await appJson('GET', url, undefined, { authorization: 'Bearer ' + token });
    if (c.status >= 400 || (c.data.code !== undefined && c.data.code !== 0)) {
      throw new Error(httpErr('列群失败', c) + '：无法自动发现群，请配置 FUPAN_FEISHU_CHAT_ID');
    }
    const items = (c.data.data && c.data.data.items) || [];
    for (const x of items) if (typeof x.chat_id === 'string') found.push({ chatId: x.chat_id, name: x.name || '' });
    if (!c.data.data || !c.data.data.has_more) break;
    pageToken = c.data.data.page_token || '';
    if (!pageToken) break;
  }
  if (!found.length) throw new Error('机器人未加入任何群聊：请把机器人加入一个群，或配置 FUPAN_FEISHU_CHAT_ID');
  const named = found.filter(x => x.name.indexOf(want) >= 0);
  if (named.length === 1) return named[0].chatId;
  const list = found.map(x => x.name + '（' + x.chatId + '）').join('、');
  if (!named.length) throw new Error('没找到名字含「' + want + '」的群（机器人所在的群：' + list + '）：配置 FUPAN_FEISHU_CHAT_ID 或 FUPAN_FEISHU_CHAT_NAME');
  throw new Error('名字含「' + want + '」的群不止一个（' + named.map(x => x.chatId).join('、') + '）：配置 FUPAN_FEISHU_CHAT_ID 指定一个');
}

/* tenant_access_token：失败可重试（这一步幂等，重试安全） */
async function appToken(appId, appSecret) {
  let lastErr = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const t = await appJson('POST', appBase() + '/open-apis/auth/v3/tenant_access_token/internal', { app_id: appId, app_secret: appSecret });
      if (t.data.code === 0 && typeof t.data.tenant_access_token === 'string') return { token: t.data.tenant_access_token };
      lastErr = httpErr('token error:', t);
    } catch (err) { lastErr = netErr(err); }
  }
  return { error: lastErr || 'token error: 空响应' };
}

/* 群内去重（照抄 tech-intel checkSentToday）：发送前查群里今天有没有这张卡。
   为什么必须查群而不是只看本地标记：本机任务和云端 Actions 各有各的标记文件，
   只有群历史是两边共享的事实。查不到（没权限/网络）就照常发——宁重发不漏发。 */
async function feishuAlreadySent(appId, appSecret, chatIdOpt, date, needle) {
  const got = await appToken(appId, appSecret);
  if (got.error) return { checked: false, sent: false, errCode: got.error };
  const token = got.token;
  let chatId = chatIdOpt;
  try {
    if (!chatId) chatId = await discoverChat(token);
  } catch (err) {
    return { checked: false, sent: false, errCode: netErr(err) };
  }
  /* 秒级时间戳：传毫秒会被服务端按秒解释成远未来起点，start>end → HTTP 400 230001 */
  /* 去重窗口从北京零点起（shanghaiMidnight 显式 +08:00，云端 UTC runner 也对） */
  const dayStart = Math.floor(shanghaiMidnight(date) / 1000);
  const base = appBase() + '/open-apis/im/v1/messages?container_id_type=chat&container_id=' + encodeURIComponent(chatId)
    + '&start_time=' + dayStart + '&end_time=' + Math.floor(Date.now() / 1000) + '&page_size=50&sort_type=ByCreateTimeDesc';
  let pageToken = '';
  /* 分页扫完当日（≤10 页 / 500 条）：活跃群里日报会被第 50 条之后的消息挤出首页，只看首页会漏判 */
  for (let page = 0; page < 10; page++) {
    const url = base + (pageToken ? '&page_token=' + encodeURIComponent(pageToken) : '');
    let r;
    try { r = await appJson('GET', url, undefined, { authorization: 'Bearer ' + token }); }
    catch (err) { return { checked: false, sent: false, errCode: netErr(err), chatId: chatId }; }
    if (r.status >= 400 || (r.data.code !== undefined && r.data.code !== 0)) {
      return { checked: false, sent: false, errCode: httpErr('查群历史失败:', r), chatId: chatId };
    }
    if (JSON.stringify(r.data).indexOf(needle) >= 0) return { checked: true, sent: true, chatId: chatId };
    const meta = r.data.data || {};
    if (meta.has_more === true && typeof meta.page_token === 'string' && meta.page_token) pageToken = meta.page_token;
    else return { checked: true, sent: false, chatId: chatId };
  }
  return { checked: true, sent: false, chatId: chatId };
}

/* 发送：token 失败可重试（幂等）；消息只发一次——重发没有幂等键，飞书 5xx 里可能是"已投递但响应丢了"，
   重试会在群里留两条一样的日报。失败就失败，靠 sent marker 让下一次补发。 */
async function postFeishuApp(appId, appSecret, chatIdOpt, title, chunks, resume) {
  const got = await appToken(appId, appSecret);
  if (got.error) return { ok: false, error: got.error };
  const token = got.token;
  let chatId = chatIdOpt;
  try {
    if (!chatId) chatId = await discoverChat(token);
  } catch (err) {
    return { ok: false, error: netErr(err) };
  }
  const sent = [];
  const skip = new Set(Array.isArray(resume && resume.sent) ? resume.sent : []);
  for (let i = 0; i < chunks.length; i++) {
    if (skip.has(i)) continue; /* 续发：上次已经发出去的分片不再发 */
    const card = {
      config: { wide_screen_mode: true },
      header: { title: { tag: 'plain_text', content: title + (chunks.length > 1 ? '（' + (i + 1) + '/' + chunks.length + '）' : '') }, template: 'blue' },
      elements: [{ tag: 'markdown', content: chunks[i] }]
    };
    let r;
    try {
      r = await appJson('POST', appBase() + '/open-apis/im/v1/messages?receive_id_type=chat_id',
        { receive_id: chatId, msg_type: 'interactive', content: JSON.stringify(card) },
        { authorization: 'Bearer ' + token });
    } catch (err) {
      return { ok: false, error: netErr(err), chatId: chatId, sent: sent, failedChunk: i };
    }
    if (r.status >= 400 || r.data.code !== 0) {
      return { ok: false, error: httpErr('发送第 ' + (i + 1) + '/' + chunks.length + ' 片失败:', r), chatId: chatId, sent: sent, failedChunk: i };
    }
    sent.push(i);
  }
  return { ok: true, chatId: chatId, sent: sent };
}

async function postWebhook(url, chunks, secret, title, resume) {
  const sent = [];
  const skip = new Set(Array.isArray(resume && resume.sent) ? resume.sent : []);
  for (let i = 0; i < chunks.length; i++) {
    if (skip.has(i)) continue;
    const body = { msg_type: 'markdown', content: { markdown: { content: (chunks.length > 1 ? '**' + title + '（' + (i + 1) + '/' + chunks.length + '）**\n\n' : '') + chunks[i] } } };
    if (secret) {
      const timestamp = Math.floor(Date.now() / 1000);
      body.timestamp = timestamp;
      body.sign = feishuSign(secret, timestamp);
    }
    let r;
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
      let data = {};
      try { data = await res.json(); } catch { /* 非 JSON */ }
      r = { status: res.status, data: data };
    } catch (err) {
      return { ok: false, error: netErr(err), sent: sent, failedChunk: i };
    }
    /* 兼容旧版/通用 webhook：飞书应用返回 {code:0}，旧自定义机器人返回 {StatusCode:0}，
       通用 webhook 可能只回 200。只认 code===0 会把成功当失败（v0.14 实测过自定义机器人场景）。 */
    const code = (r.data && typeof r.data.code !== 'undefined') ? r.data.code
      : ((r.data && typeof r.data.StatusCode !== 'undefined') ? r.data.StatusCode : undefined);
    if (r.status >= 400 || (code !== undefined && code !== 0)) {
      return { ok: false, error: httpErr('发送第 ' + (i + 1) + '/' + chunks.length + ' 片失败:', r), sent: sent, failedChunk: i };
    }
    sent.push(i);
  }
  return { ok: true, sent: sent };
}

/* 分片：max-chars 是「一条消息的预算」，不是「整份日报的预算」。
   按行切，保空行边界（阅读器里段落才不会断在半句话上）。 */
function chunkMarkdown(markdown, maxChars) {
  if (!(maxChars > 0) || markdown.length <= maxChars) return [markdown];
  const lines = String(markdown).split('\n');
  const chunks = [];
  let cur = [];
  let size = 0;
  const flush = () => { if (cur.length) { chunks.push(cur.join('\n')); cur = []; size = 0; } };
  for (const line of lines) {
    const add = line.length + (cur.length ? 1 : 0);
    if (size + add > maxChars && cur.length) { flush(); }
    /* 单行就超预算：硬切，保证每片都不超 */
    if (line.length > maxChars) {
      for (let i = 0; i < line.length; i += maxChars) {
        const part = line.slice(i, i + maxChars);
        if (part) { cur.push(part); size = part.length; flush(); }
      }
      continue;
    }
    cur.push(line);
    size += line.length + (cur.length > 1 ? 1 : 0);
  }
  flush();
  return chunks.length ? chunks : [''];
}

/* 已推送标记：同一天重跑任务不该在群里留第二条日报；成功的分片也记下来，只补失败的那几片。 */
function markerFile(dataDir, date) { return path.join(dataDir, 'pushed', date + '.json'); }
function readMarker(dataDir, date) {
  try { return JSON.parse(fs.readFileSync(markerFile(dataDir, date), 'utf8')); } catch { return null; }
}
function writeMarker(dataDir, date, obj) {
  const f = markerFile(dataDir, date);
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = f + '.tmp-' + process.pid + '-' + Date.now();
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmp, f);
  } catch (e) { console.error('写已推送标记失败（下次可能重复推送）：' + (e && e.message)); }
}

/* 一天的交付集合，与面板同一口径：occurred_at 的日期优先，否则 id 的日期。
   readDay 只按 id 日期取件——「21:00 推送后、午夜前保存」的交付 id 在昨天、
   occurred_at 在今天，以前会落进两边的缝里：面板把它归今天，日报（只看 id 日期）
   两天都看不见。反过来，occurred_at 指到别天的件也要从 id 日期里剔除，
   否则同一份会在两天的日报里各出现一次。 */
function collectDay(store, date) {
  const day = store.readDay(date);
  /* dayOf 必须是北京日期（shanghaiDay）：occurred_at 是 UTC ISO，切前缀拿到的是
     UTC 日期——北京 0~8 点保存的交付会被误判成前一天，从当天的日报里被剔除。 */
  const dayOf = shanghaiDay;
  const byId = (Array.isArray(day.reports) ? day.reports : [])
    .filter((r) => dayOf(r.occurred_at) === '' || dayOf(r.occurred_at) === date);
  let cross = [];
  try {
    /* 跨日臂只查目标月 ±1：现实里 occurred_at 与 id 日期只差午夜前后一两天；
       更远距离的极端改写（手工把 occurred_at 挪到别的月份）不进日报，换来的是
       日报/补发不用 stat 全部历史文件（v0.15 之前是 query 全量扫描）。 */
    const all = store.query({ limit: 1000000, months: monthsAround(date) }).reports || [];
    cross = all.filter((r) => dayOf(r.occurred_at) === date && dayOf(r.id) !== date);
  } catch { /* 月份窗口查不动就只按 id 日期收（与旧行为一致），单日读失败仍由 runOne 上报 */ }
  return { day: day, reports: byId.concat(cross) };
}

/* '2026-12' ± n 个月 → ['2026-11','2026-12','2026-01'] 形式（跨年正确） */
function monthsAround(date, n) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(date).slice(0, 7));
  if (!m) return null;
  const span = typeof n === 'number' ? n : 1;
  const out = [];
  let y = Number(m[1]);
  let mo = Number(m[2]);
  for (let i = -span; i <= span; i++) {
    let yy = y;
    let mm = mo + i;
    yy += Math.floor((mm - 1) / 12);
    mm = ((mm - 1) % 12 + 12) % 12 + 1;
    out.push(yy + '-' + String(mm).padStart(2, '0'));
  }
  return out;
}

/* 一天一条日报：读数据 → 渲染 → 去重 → 分片 → 发送 → 记账。只返回结果，打印交给调用方。 */
async function runOne(cfg, date, opts) {
  opts = opts || {};
  const store = require('../server/storage').open(cfg.dataDir);
  const collected = collectDay(store, date);
  const day = collected.day;
  const reports = collected.reports;
  /* 读不出来 ≠ 当天没交付：以前两者都走"静默不推"，计划任务天天显示全绿，日报悄悄丢了 */
  if (day.status === 'error' || (reports.length === 0 && day.corrupt)) {
    const detail = day.error || ('读不出来的文件：' + (day.corruptFiles || []).join('、'));
    console.error('读 ' + date + ' 的存储失败：' + detail);
    return { ok: false, posted: false, date: date, error: 'read-failed', detail: detail, exitCode: 2 };
  }
  if (day.warns && day.warns.length) console.error('storage: ' + day.warns.join('；'));
  if (reports.length === 0) return { ok: true, posted: false, date: date, count: 0, reason: 'no-deliveries' };

  const markdown = cfg.full
    ? renderDigestFull(date, reports, { maxChars: cfg.maxChars })
    : renderLayered(date, reports, { maxChars: cfg.maxChars, expand: cfg.expand });
  const shape = cfg.full ? 'full' : 'layered';
  if (cfg.dryRun) {
    return { ok: true, posted: false, date: date, count: reports.length, chars: markdown.length, shape: shape, dryRun: true, markdown: markdown };
  }
  if (!cfg.hasChannel) {
    // 没通道是配置错误，不能把整篇日报灌进计划任务日志
    console.error('未配置推送通道：请设置 FUPAN_WEBHOOK_URL / FEISHU_WEBHOOK_URL，或 FEISHU_APP_ID + FEISHU_APP_SECRET');
    return { ok: false, posted: false, date: date, count: reports.length, error: 'no-push-channel', exitCode: 1 };
  }

  const title = '复盘日报 ' + date + (opts.catchUp && date !== today() ? '（补发）' : '');
  const chunks = chunkMarkdown(markdown, cfg.maxChars);
  const marker = cfg.force ? null : readMarker(cfg.dataDir, date);
  const alreadySent = Array.isArray(marker && marker.sent) ? marker.sent : [];
  /* v0.14：marker 只说明「部分发出去了」时不能当已推送——以前这种半份日报会被
     永远认成 already-pushed，剩下的分片再也不会补，群里永远只有前半篇。 */
  const partial = marker && marker.complete === false && alreadySent.length > 0;
  if (alreadySent.length && !partial) {
    return { ok: true, posted: false, skipped: 'already-pushed', date: date, count: reports.length, chunks: chunks.length, marker: marker };
  }

  /* 群内去重：本地没标记，但群里可能已经有这张卡（另一台机器/云端发过）。
     查不到就不拦——宁重发不漏发。 */
  let dedupe = null;
  /* 续发时不做群内去重：群里那半篇正是我们自己发的，去重会把它当成「已发过」而永久卡住 */
  if (cfg.dedupe && cfg.appId && cfg.appSecret && !partial) {
    dedupe = await feishuAlreadySent(cfg.appId, cfg.appSecret, cfg.chatIdOpt, date, title);
    if (dedupe.sent) {
      writeMarker(cfg.dataDir, date, { at: new Date().toISOString(), chatId: dedupe.chatId || null, chunks: chunks.length, sent: chunks.map(function (c, i) { return i; }), via: 'dedupe-group' });
      return { ok: true, posted: false, skipped: 'already-in-group', date: date, count: reports.length, chunks: chunks.length, dedupe: dedupe };
    }
  }

  const resume = partial ? { sent: alreadySent } : null;
  let result;
  if (cfg.webhook) result = await postWebhook(cfg.webhook, chunks, cfg.secret, title, resume);
  else result = await postFeishuApp(cfg.appId, cfg.appSecret, cfg.chatIdOpt, title, chunks, resume);

  /* 这一次真正发出去的分片 = 本次成功 + 上次已成功 */
  const sent = Array.from(new Set(alreadySent.concat(result.sent || []))).sort(function (a, b) { return a - b; });
  if (result.ok) writeMarker(cfg.dataDir, date, { at: new Date().toISOString(), chatId: result.chatId || null, chunks: chunks.length, sent: sent, complete: true });
  else if (sent.length) writeMarker(cfg.dataDir, date, { at: new Date().toISOString(), chatId: result.chatId || null, chunks: chunks.length, sent: sent, complete: false, failedChunk: result.failedChunk });

  const out = { posted: result.ok, date: date, count: reports.length, chars: markdown.length, chunks: chunks.length, sentChunks: sent.length, shape: shape };
  if (result.ok && partial) out.resumed = true;
  if (!result.ok && sent.length) out.partial = true; /* 半份日报：说清发了几片，别让读者以为整份都在 */
  if (dedupe) out.dedupe = dedupe;
  if (!result.ok) out.exitCode = 1;
  return Object.assign(out, result);
}

/* 补发窗口：向前看 N 天且含今天，也就是 N+1 个日期（默认 3 → 3 天前到今天）。
   seam-b 按这个语义断言（--catch-up-days 2 覆盖 3 天），所以别把它当 off-by-one 改掉；
   以前注释写成「默认最近 2 天（昨天 + 今天）」是错的，会让人把参数理解小一天。
   日期从数据倒推，不看钟点——有交付且没有本地标记的就是待发。 */
function catchUpDates(days) {
  const out = [];
  /* 日算术按北京日期（shanghaiShift）：以前用本地 new Date(y, m, d-i)，
     云端 UTC runner 上「今天」就是 UTC 的今天，补发窗口整体偏 8 小时 */
  for (let i = days; i >= 0; i--) out.push(shanghaiShift(-i));
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  /* 闸门放在最前面：抢在最前，连数据目录都不读，更不会渲染/联网 */
  const gate = cloudScheduleGate(args);
  if (gate) {
    console.log(JSON.stringify({ ok: true, posted: false, skipped: 'before-primary-window', beijing: gate.now, notBefore: gate.notBefore }));
    return;
  }
  const dataDir = args.dataDir || process.env.FUPAN_DATA_DIR || path.join(os.homedir(), '.dsh-fupan');
  loadEnvFile(path.join(dataDir, 'feishu.env'));
  const cfg = {
    dataDir: dataDir,
    webhook: args.webhook || process.env.FUPAN_WEBHOOK_URL || process.env.FEISHU_WEBHOOK_URL,
    secret: args.secret || process.env.FEISHU_SECRET,
    appId: process.env.FEISHU_APP_ID,
    appSecret: process.env.FEISHU_APP_SECRET,
    chatIdOpt: args.chatId || process.env.FUPAN_FEISHU_CHAT_ID || process.env.FEISHU_CHAT_ID,
    maxChars: args.maxChars || DEFAULT_MAX_CHARS,
    expand: args.expand,
    full: args.full,
    dryRun: args.dryRun,
    force: args.force,
    dedupe: !args.noDedupe,
  };
  cfg.hasChannel = Boolean(cfg.webhook || (cfg.appId && cfg.appSecret));

  if (args.catchUp) {
    const dates = catchUpDates(args.catchUpDays === undefined ? 2 : args.catchUpDays);
    const results = [];
    for (const d of dates) {
      const r = await runOne(cfg, d, { catchUp: true });
      if (r.markdown) { console.log('--- ' + d + ' ---'); console.log(r.markdown); delete r.markdown; }
      console.log(JSON.stringify(r));
      results.push(r);
    }
    const hard = results.filter(function (r) { return r.exitCode; });
    const failed = results.filter(function (r) { return r.exitCode === 1 || r.posted === false && r.error; });
    console.log(JSON.stringify({
      ok: hard.length === 0 && failed.length === 0, catchUp: true, days: dates.length,
      posted: results.filter(function (r) { return r.posted; }).length,
      skipped: results.filter(function (r) { return r.skipped; }).map(function (r) { return r.date + ':' + r.skipped; }),
      empty: results.filter(function (r) { return r.reason === 'no-deliveries'; }).map(function (r) { return r.date; }),
      failed: failed.map(function (r) { return r.date + ':' + (r.error || 'unknown'); }),
    }));
    if (hard.length) process.exitCode = hard[0].exitCode;
    else if (failed.length) process.exitCode = 1;
    return;
  }

  const date = args.date || today();
  /* date 直接拼进存储层：格式不校验就是个路径穿越洞（--date ../../x 会把外部 JSON 当当日数据推送） */
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
    console.error('--date 必须是 YYYY-MM-DD：' + date);
    console.log(JSON.stringify({ ok: false, posted: false, date: date, error: 'bad-date' }));
    process.exitCode = 2;
    return;
  }
  const r = await runOne(cfg, date, {});
  const code = r.exitCode;
  if (r.markdown) { console.log(r.markdown); delete r.markdown; }
  if (code === 1 && r.error === 'no-push-channel') {
    console.log(JSON.stringify({ ok: false, posted: false, date: date, count: r.count, error: 'no-push-channel' }));
    process.exitCode = 1;
    return;
  }
  console.log(JSON.stringify(r));
  /* exitCode 而不是 process.exit()：Windows + undici 在 exit 时会撞
     "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)" 崩成 3221226505，
     计划任务日志里连错误原因都看不到。自然退出，退出码照样对。 */
  if (code) process.exitCode = code;
}

main().catch((e) => { console.error('digest failed: ' + (e && e.message ? e.message : e)); process.exitCode = 1; });
