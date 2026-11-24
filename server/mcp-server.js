'use strict';
/* 复盘 MCP server — 零依赖 stdio JSON-RPC（MCP: 换行分隔的 JSON-RPC 2.0）
   工单01：save_report + 按日存储 + 校验 + 幂等
   工单03：list_reports（日期区间/会话过滤）+ 面板视图模型 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const readline = require('readline');
const vm = require('./view-model');

const DATA_DIR = process.env.FUPAN_DATA_DIR || path.join(os.homedir(), '.dsh-fupan');
const REPORTS_DIR = path.join(DATA_DIR, 'reports');
const STAGE_KEYS = ['understanding', 'investigation', 'options', 'decision', 'execution', 'iterations', 'verification', 'delivery'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const SAVE_DESCRIPTION = [
  '【复盘·交付纪律】每次完成一次完整交付（修好 bug、交付模块、给出结论）时，必须调用本工具当场保存复盘报告。',
  '八阶段按实际承重填写、不必俱全；试错与转折(iterations) 是灵魂段，应给最大篇幅。',
  '每份报告必须注明出处 provenance（链回对话轮次，如"用户某消息起的 8 轮对话"）。',
  '保存成功后：若当前会话有 gbrain 的 capture 工具可用，请顺手把同一份复盘（含出处）capture 进 gbrain；不可用则跳过。'
].join('');

const SAVE_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: '交付标题（一句话说清交付了什么）' },
    stages: {
      type: 'object',
      description: '八阶段内容，按实际承重填写、不必俱全',
      properties: {
        understanding: { type: 'string', description: '理解：需求真正是什么，边界与约束' },
        investigation: { type: 'string', description: '侦查：读了什么/跑了什么/查了什么' },
        options: { type: 'string', description: '方案生成：候选路径与对比' },
        decision: { type: 'string', description: '决策：选了 X 否决了 Y，为什么（承重节点）' },
        execution: { type: 'string', description: '执行：实际改了什么、写了什么' },
        iterations: { type: 'string', description: '试错与转折：哪里报错/怎么诊断/放弃过什么（灵魂段）' },
        verification: { type: 'string', description: '验证：凭什么说它对了' },
        delivery: { type: 'string', description: '交付：最终成果与遗留不确定' }
      }
    },
    load_bearing: { type: 'array', items: { type: 'string' }, description: '承重阶段标记（八阶段键名子集）' },
    provenance: { type: 'string', description: '出处：链回对话轮次的描述' },
    methodology_tags: { type: 'array', items: { type: 'string' }, description: '可选方法论标签（供日报聚类）' },
    session: { type: 'string', description: '会话标识（若可知）' }
  },
  required: ['title', 'stages', 'provenance']
};

const LIST_DESCRIPTION = [
  '【复盘·查询】按日期区间（from/to，YYYY-MM-DD，含端点）或会话标识（session，精确匹配）查询已保存的复盘报告。',
  '无参数返回全部（新的在前，默认上限 200 条）。',
  '返回双轨：reports 原始数组（供阅读）+ view_model 面板视图模型（按天分组、组内时间倒序、含承重段标记与方法论标签、内嵌完整报告）。'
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

function loadDay(date) {
  try { return JSON.parse(fs.readFileSync(path.join(REPORTS_DIR, date + '.json'), 'utf8')); }
  catch { return { date, reports: [] }; }
}

function saveDay(day) {
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  fs.writeFileSync(path.join(REPORTS_DIR, day.date + '.json'), JSON.stringify(day, null, 2), 'utf8');
}

function validateReport(args, errs) {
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
  if (nonEmpty === 0) errs.push('八阶段内容至少填一段（stages）');
  const provenance = typeof args.provenance === 'string' ? args.provenance.trim() : '';
  if (!provenance) errs.push('缺出处 provenance（链回对话轮次）');
  const loadBearing = Array.isArray(args.load_bearing) ? args.load_bearing.filter(x => STAGE_KEYS.includes(x)) : [];
  const tags = Array.isArray(args.methodology_tags) ? args.methodology_tags.filter(x => typeof x === 'string') : [];
  const session = typeof args.session === 'string' ? args.session : '';
  return { title, stages, provenance, loadBearing, tags, session };
}

function handleSave(args) {
  const errs = [];
  const r = validateReport(args, errs);
  if (errs.length) return { isError: true, content: [{ type: 'text', text: '校验失败：' + errs.join('；') }] };
  const date = today();
  const day = loadDay(date);
  const h = hashContent(r.title, r.stages, r.provenance, r.session);
  const existing = day.reports.find(x => x.hash === h);
  if (existing) {
    return { content: [{ type: 'text', text: JSON.stringify({ ok: true, duplicate: true, id: existing.id, date }) }] };
  }
  const id = date + '_' + h;
  day.reports.push({
    id, hash: h, title: r.title, stages: r.stages, load_bearing: r.loadBearing,
    provenance: r.provenance, methodology_tags: r.tags, session: r.session,
    created_at: new Date().toISOString()
  });
  saveDay(day);
  return { content: [{ type: 'text', text: JSON.stringify({ ok: true, duplicate: false, id, date }) }] };
}

function loadReports(filters) {
  if (!fs.existsSync(REPORTS_DIR)) return [];
  let dates = fs.readdirSync(REPORTS_DIR)
    .filter(f => f.endsWith('.json'))
    .map(f => f.slice(0, 10))
    .filter(d => DATE_RE.test(d));
  if (filters.from) dates = dates.filter(d => d >= filters.from);
  if (filters.to) dates = dates.filter(d => d <= filters.to);
  let out = [];
  for (const d of dates) {
    const day = loadDay(d);
    for (const r of day.reports) out.push(Object.assign({ date: d }, r));
  }
  if (filters.session) out = out.filter(r => r.session === filters.session);
  out.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  const limit = (typeof filters.limit === 'number' && filters.limit > 0) ? filters.limit : 200;
  return out.slice(0, limit);
}

function handleList(args) {
  const errs = [];
  if (args.from !== undefined && !DATE_RE.test(String(args.from))) errs.push('from 须为 YYYY-MM-DD');
  if (args.to !== undefined && !DATE_RE.test(String(args.to))) errs.push('to 须为 YYYY-MM-DD');
  if (errs.length) return { isError: true, content: [{ type: 'text', text: '校验失败：' + errs.join('；') }] };
  const reports = loadReports(args);
  const viewModel = vm.buildViewModel(reports);
  return { content: [{ type: 'text', text: JSON.stringify({ ok: true, count: reports.length, reports: reports, view_model: viewModel }) }] };
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');

rl.on('line', (raw) => {
  const line = raw.trim();
  if (!line) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (!msg || !msg.method) return;
  if (msg.method.startsWith('notifications/')) return;
  const { id, method, params } = msg;
  if (method === 'initialize') {
    return send({ jsonrpc: '2.0', id, result: {
      protocolVersion: (params && params.protocolVersion) || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'fupan', version: '0.2.0' }
    } });
  }
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
  if (method === 'tools/list') {
    return send({ jsonrpc: '2.0', id, result: { tools: [
      { name: 'save_report', description: SAVE_DESCRIPTION, inputSchema: SAVE_SCHEMA },
      { name: 'list_reports', description: LIST_DESCRIPTION, inputSchema: LIST_SCHEMA }
    ] } });
  }
  if (method === 'tools/call') {
    const name = params && params.name;
    try {
      const args = (params && params.arguments) || {};
      if (name === 'save_report') return send({ jsonrpc: '2.0', id, result: handleSave(args) });
      if (name === 'list_reports') return send({ jsonrpc: '2.0', id, result: handleList(args) });
      return send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: '未知工具：' + name }] } });
    } catch (e) {
      return send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: '处理失败：' + e.message }] } });
    }
  }
  return send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } });
});
