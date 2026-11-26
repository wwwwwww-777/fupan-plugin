'use strict';
/* 复盘 MCP server — 零依赖 stdio JSON-RPC（MCP: 换行分隔的 JSON-RPC 2.0）
   工单01：save_report + 按日存储 + 校验 + 幂等
   工单03：list_reports（日期区间/会话过滤）+ 面板视图模型
   存储纪律：读坏了就当损坏文件隔离（改名保留原字节），绝不静默覆盖；
   写日文件走同目录 tmp + rename，进程中途被杀不会留下半截 JSON。 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const readline = require('readline');
const vm = require('./view-model');

let VERSION = '0.0.0';
try { VERSION = String(require('../package.json').version || VERSION); } catch { /* 打包环境缺 package.json 时退回占位版本 */ }

const DATA_DIR = process.env.FUPAN_DATA_DIR || path.join(os.homedir(), '.dsh-fupan');
const REPORTS_DIR = path.join(DATA_DIR, 'reports');
const STAGE_KEYS = ['what', 'how', 'why', 'verify'];
const KNOWN_STAGE_KEYS = new Set(STAGE_KEYS.concat(Object.keys(vm.LEGACY_STAGE_LABELS)));
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const SAVE_DESCRIPTION = [
  '【复盘·交付纪律】每次完成一次完整交付（修好 bug、交付模块、给出结论）时，必须调用本工具当场保存复盘报告。',
  '复盘的对象是交付物本身：讲清这个交付物是什么、怎么工作、为什么这样设计、怎么验证——四问按实际承重填写、不必俱全；why（为什么这样设计）通常是承重段。',
  '写作纪律（写给「会用电脑但不搞开发」的读者）：术语第一次出现就用一句话白话解释；跟着一次真实使用从头到尾讲一遍经历；每个设计选择必须带「没选什么、为什么不选」——没有对比的"为什么"是空话。',
  '每份报告必须注明出处 provenance（链回对话轮次，如"用户某消息起的 8 轮对话"）。',
  'session 请填当前对话的真实会话 id（shell 环境变量 DSH_SESSION_ID）；不填时服务端会尝试用 DSH_SESSION_ID 兜底，仍为空则面板看不到这份复盘。',
  '兜底扫描回填历史会话时：额外传 date（YYYY-MM-DD，交付发生日，不能是未来）+ 该会话的真实 session id，把复盘落到交付当天而不是今天。',
  '保存成功后：若当前会话有 gbrain 的 capture 工具可用，请顺手把同一份复盘（含出处）capture 进 gbrain；不可用则跳过。'
].join('');

const SAVE_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: '交付标题（一句话说清交付了什么）' },
    stages: {
      type: 'object',
      description: '四问内容，按实际承重填写、不必俱全',
      properties: {
        what: { type: 'string', description: '是什么：一句话说清交付物 + 用户从哪里看到/用到它' },
        how: { type: 'string', description: '怎么工作：跟着一次真实使用从头到尾走一遍，术语即用即释' },
        why: { type: 'string', description: '为什么这样设计：关键设计选择，每条带「没选什么、为什么不选」（承重段）' },
        verify: { type: 'string', description: '怎么验证：凭什么说它是好的' }
      }
    },
    load_bearing: { type: 'array', items: { type: 'string' }, description: '承重段标记（四问键名子集；旧格式的 decision/iterations 等也接受）' },
    provenance: { type: 'string', description: '出处：链回对话轮次的描述' },
    methodology_tags: { type: 'array', items: { type: 'string' }, description: '可选方法论标签（供日报聚类）' },
    session: { type: 'string', description: '会话标识：当前对话的真实会话 id（shell 环境变量 DSH_SESSION_ID 的值）——面板按它只显示本对话的交付；子代理代存时传原对话的 id；留空时服务端用 DSH_SESSION_ID 兜底' },
    date: { type: 'string', description: '可选：交付发生日期 YYYY-MM-DD，兜底扫描回填历史会话时用；默认今天；不能是未来日期' }
  },
  required: ['title', 'stages', 'provenance']
};

const LIST_DESCRIPTION = [
  '【复盘·查询】按日期区间（from/to，YYYY-MM-DD，含端点）或会话标识（session，精确匹配）查询已保存的复盘报告。',
  '无参数返回全部（新的在前，默认上限 200 条）。',
  '返回双轨：reports 原始数组（供阅读）+ view_model 面板视图模型（按天分组、组内时间倒序、含承重段标记与方法论标签、内嵌完整报告）。',
  '若某个日文件损坏，会原样隔离为 *.corrupt-<时间戳>，并在 warnings 里说明，不会被静默丢弃。'
].join('');

const LIST_SCHEMA = {
  type: 'object',
  properties: {
    from: { type: 'string', description: '起始日期 YYYY-MM-DD（含）' },
    to: { type: 'string', description: '结束日期 YYYY-MM-DD（含）' },
    session: { type: 'string', description: '会话标识（精确匹配）' },
    limit: { type: 'number', description: '返回上限，默认 200' }
  }
};

function today() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

/* 回填支持：显式传历史日期（兜底扫描），默认今天；格式错或未来日期都拒绝写入 */
function resolveSaveDate(raw, errs) {
  if (raw === undefined || raw === null || raw === '') return today();
  if (typeof raw !== 'string' || !DATE_RE.test(raw)) { errs.push('date 必须是 YYYY-MM-DD 格式'); return today(); }
  if (raw > today()) { errs.push('date 不能是未来日期：' + raw); return today(); }
  return raw;
}

function stableStringify(o) {
  if (o === null || typeof o !== 'object') return JSON.stringify(o);
  if (Array.isArray(o)) return '[' + o.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(o).sort().map(k => JSON.stringify(k) + ':' + stableStringify(o[k])).join(',') + '}';
}

function hashContent(title, stages, provenance, session) {
  return crypto.createHash('sha256')
    .update(stableStringify({ title, stages, provenance, session: session || '' }))
    .digest('hex').slice(0, 16);
}

/* 读一个日文件。三种结果必须分开：
   - missing：从没存过 → 可以安全新建
   - ok     ：正常
   - corrupt：读得到但解析不了 → 绝不能当成空 day 再覆盖写回去 */
function readDay(date) {
  const file = path.join(REPORTS_DIR, date + '.json');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { status: 'missing', file };
    return { status: 'corrupt', file, error: e && e.message ? e.message : String(e) };
  }
  try {
    const day = JSON.parse(text);
    if (!day || !Array.isArray(day.reports)) return { status: 'corrupt', file, error: '文件里没有 reports 数组' };
    return { status: 'ok', file, day };
  } catch (e) {
    return { status: 'corrupt', file, error: e && e.message ? e.message : String(e) };
  }
}

/* 损坏文件改名保留（原字节一个不动），返回新路径 */
function quarantine(file) {
  const dest = file + '.corrupt-' + Date.now();
  try { fs.renameSync(file, dest); return dest; } catch { return ''; }
}

/* 同目录 tmp + rename：要么整份新内容，要么还是旧的完整内容 */
function saveDay(day) {
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  const file = path.join(REPORTS_DIR, day.date + '.json');
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(day, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function validateReport(args, errs, warns) {
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  if (!title) errs.push('缺标题 title');
  const stagesIn = (args.stages && typeof args.stages === 'object' && !Array.isArray(args.stages)) ? args.stages : {};
  const stages = {};
  let nonEmpty = 0;
  for (const k of STAGE_KEYS) {
    if (stagesIn[k] !== undefined) {
      if (typeof stagesIn[k] !== 'string') { errs.push('阶段 ' + k + ' 必须是字符串'); continue; }
      const v = stagesIn[k].trim();
      if (v) { stages[k] = v; nonEmpty++; }
    }
  }
  /* 旧格式（understanding/decision/…）或未来新增的问：内容照收，绝不静默丢弃 */
  const extra = [];
  for (const k of Object.keys(stagesIn)) {
    if (STAGE_KEYS.includes(k)) continue;
    const raw = stagesIn[k];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'string') { errs.push('阶段 ' + k + ' 必须是字符串'); continue; }
    const v = raw.trim();
    if (!v) continue;
    stages[k] = v;
    nonEmpty++;
    extra.push(k);
  }
  if (extra.length) {
    warns.push('收到非四问的阶段键 ' + extra.join('、') + '：内容已原样保存，面板/日报会用已知标签渲染；建议改用 what/how/why/verify');
  }
  if (nonEmpty === 0) errs.push('四问内容至少填一段（stages: what/how/why/verify）');
  const provenance = typeof args.provenance === 'string' ? args.provenance.trim() : '';
  if (!provenance) errs.push('缺出处 provenance（链回对话轮次）');
  const loadBearing = Array.isArray(args.load_bearing)
    ? args.load_bearing.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim())
    : [];
  const unknownLb = loadBearing.filter(x => !KNOWN_STAGE_KEYS.has(x));
  if (unknownLb.length) warns.push('未知承重标记 ' + unknownLb.join('、') + '：已保留，但面板只会按已知标签解释');
  const tags = Array.isArray(args.methodology_tags) ? args.methodology_tags.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()) : [];
  const sessionIn = typeof args.session === 'string' ? args.session.trim() : '';
  const session = sessionIn || String(process.env.DSH_SESSION_ID || '').trim();
  if (!session) warns.push('没有会话标识 session：这份复盘不会出现在任何对话的面板里（可在 shell 环境变量 DSH_SESSION_ID 存在时自动兜底）');
  return { title, stages, provenance, loadBearing, tags, session };
}

function handleSave(args) {
  const errs = [];
  const warns = [];
  const r = validateReport(args, errs, warns);
  const date = resolveSaveDate(args.date, errs);
  if (errs.length) return { isError: true, content: [{ type: 'text', text: '校验失败：' + errs.join('；') }] };
  const read = readDay(date);
  let day;
  if (read.status === 'ok') {
    day = read.day;
  } else if (read.status === 'missing') {
    day = { date, reports: [] };
  } else {
    const dest = quarantine(read.file);
    warns.push('当天存储文件损坏（' + read.error + '），已原样改名保留为 ' + path.basename(dest || read.file) + '，本次写入新建了干净的日文件；旧内容没有被覆盖');
    day = { date, reports: [] };
  }
  const h = hashContent(r.title, r.stages, r.provenance, r.session);
  const existing = day.reports.find(x => x && x.hash === h);
  if (existing) {
    const body = { ok: true, duplicate: true, id: existing.id, date };
    if (warns.length) body.warnings = warns;
    return { content: [{ type: 'text', text: JSON.stringify(body) }] };
  }
  const id = date + '_' + h;
  day.reports.push({
    id, hash: h, title: r.title, stages: r.stages, load_bearing: r.loadBearing,
    provenance: r.provenance, methodology_tags: r.tags, session: r.session,
    created_at: new Date().toISOString()
  });
  saveDay(day);
  const body = { ok: true, duplicate: false, id, date, count: day.reports.length };
  if (warns.length) body.warnings = warns;
  return { content: [{ type: 'text', text: JSON.stringify(body) }] };
}

function loadReports(filters, warns) {
  let out = [];
  if (!fs.existsSync(REPORTS_DIR)) return out;
  let dates = fs.readdirSync(REPORTS_DIR)
    .filter(f => f.endsWith('.json'))
    .map(f => f.slice(0, 10))
    .filter(d => DATE_RE.test(d));
  if (filters.from) dates = dates.filter(d => d >= filters.from);
  if (filters.to) dates = dates.filter(d => d <= filters.to);
  for (const d of dates) {
    const read = readDay(d);
    if (read.status === 'missing') continue;
    if (read.status !== 'ok') {
      warns.push(d + '.json 无法解析（' + read.error + '），已跳过；下次保存时会隔离为 *.corrupt-*');
      continue;
    }
    for (const r of read.day.reports) out.push(Object.assign({ date: d }, r));
  }
  if (filters.session) out = out.filter(r => r.session === filters.session);
  out.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  const limit = (typeof filters.limit === 'number' && filters.limit > 0) ? filters.limit : 200;
  return out.slice(0, limit);
}

function handleList(args) {
  const errs = [];
  const warns = [];
  if (args.from !== undefined && !DATE_RE.test(String(args.from))) errs.push('from 须为 YYYY-MM-DD');
  if (args.to !== undefined && !DATE_RE.test(String(args.to))) errs.push('to 须为 YYYY-MM-DD');
  if (errs.length) return { isError: true, content: [{ type: 'text', text: '校验失败：' + errs.join('；') }] };
  const reports = loadReports(args, warns);
  const viewModel = vm.buildViewModel(reports);
  const body = { ok: true, count: reports.length, reports: reports, view_model: viewModel };
  if (warns.length) body.warnings = warns;
  return { content: [{ type: 'text', text: JSON.stringify(body) }] };
}

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const rl = readline.createInterface({ input: process.stdin, terminal: false });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');

rl.on('line', (raw) => {
  const line = raw.trim();
  if (!line) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (!msg || !msg.method) return;
  if (msg.method.startsWith('notifications/')) return;
  /* 没有 id = 通知：按 JSON-RPC 规范不回包，避免发出缺 id 的响应 */
  if (msg.id === undefined) return;
  const { id, method, params } = msg;
  const reply = (obj) => send(Object.assign({ jsonrpc: '2.0', id }, obj));
  if (method === 'initialize') {
    const asked = params && params.protocolVersion;
    const version = PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[PROTOCOL_VERSIONS.length - 1];
    return reply({ result: {
      protocolVersion: version,
      capabilities: { tools: {} },
      serverInfo: { name: 'fupan', version: VERSION }
    } });
  }
  if (method === 'ping') return reply({ result: {} });
  if (method === 'tools/list') {
    return reply({ result: { tools: [
      { name: 'save_report', description: SAVE_DESCRIPTION, inputSchema: SAVE_SCHEMA },
      { name: 'list_reports', description: LIST_DESCRIPTION, inputSchema: LIST_SCHEMA }
    ] } });
  }
  if (method === 'tools/call') {
    const toolName = params && params.name;
    try {
      const args = (params && params.arguments) || {};
      if (toolName === 'save_report') return reply({ result: handleSave(args) });
      if (toolName === 'list_reports') return reply({ result: handleList(args) });
      return reply({ result: { isError: true, content: [{ type: 'text', text: '未知工具：' + toolName }] } });
    } catch (e) {
      return reply({ result: { isError: true, content: [{ type: 'text', text: '处理失败：' + (e && e.message ? e.message : String(e)) }] } });
    }
  }
  return reply({ error: { code: -32601, message: 'Method not found: ' + method } });
});
