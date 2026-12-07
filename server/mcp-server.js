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

const { VERSION, SCHEMA } = require('./version.js');

const DATA_DIR = process.env.FUPAN_DATA_DIR || path.join(os.homedir(), '.dsh-fupan');
/* v0.8 换底：读写全走 server/storage.js（一份交付一个文件，老日文件只读兼容） */
const store = require('./storage').open(DATA_DIR);
/* v0.14：判分、告警、常量都从规则表来（server/rules.js 是唯一实现） */
const rules = require('./rules.js');
const { qualityScore } = rules;
/* v0.10 数据同步：dataDir 是 git 仓库时，保存后把复盘推到私有仓库（云端日报要用）。
   没配仓库时 scheduleSync 直接返回 no-repo，零开销。 */
const sync = require('./sync');
/* v0.19 交付对账：待归档列表 + 用户明确跳过时写决策（只增不毁，一条一个文件） */
const pendingSvc = require('./pending');
const decisions = require('./decisions');

/* 进程边界（v0.13）：一个坏记录、一次漏 catch 的 Promise、一行畸形输入都不该让整个
   stdio 服务死掉——服务一死，这场对话里的复盘工具就全哑了，而且没有任何提示。
   捕获后记到 <dataDir>/errors.log（*.log 已在 .gitignore 里），进程继续服务。 */
function logError(kind, err) {
  try {
    const line = JSON.stringify({
      at: new Date().toISOString(),
      kind,
      message: err && err.message ? err.message : String(err),
      stack: String((err && err.stack) || '').split('\n').slice(0, 6).join('\n')
    }) + '\n';
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.appendFileSync(path.join(DATA_DIR, 'errors.log'), line);
  } catch { /* 日志写不进去也不能再抛 */ }
}
process.on('uncaughtException', (err) => { logError('uncaughtException', err); });
process.on('unhandledRejection', (err) => { logError('unhandledRejection', err); });
const STAGE_KEYS = ['what', 'how', 'why', 'verify'];
const KNOWN_STAGE_KEYS = new Set(STAGE_KEYS.concat(Object.keys(vm.LEGACY_STAGE_LABELS)));
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/* 篇幅预算（字）。不是硬门禁——保存永远不被拦，超了只回一条警告，
   让模型在同一次会话里就能看到"写多了"，下一份自然会收。 */
const SOURCE_VALUES = ['live', 'backfill'];

const SAVE_DESCRIPTION = [
  '【复盘·交付纪律】完成一次完整交付（修好 bug、交付模块、给出结论）后，当场调用本工具保存复盘。讲的对象是交付物本身，不是做事过程。',
  '七条硬约束（服务端会按此回警告；警告不是拒绝，但请照着写）：',
  '① summary 是一句话结论（≤60 字）：这个交付让用户能做什么、改变了什么。日报每件只显示这一行，写不清就等于没写。',
  '② 一次交付一份：交付 = 用户能验收的一次变更（能说出「改了什么」「怎么验的」）。互不相关的事各一份；同一件事的多轮修补传 id 覆写同一份并给 note。标题 ≤28 字，写成结论不写成模块名。',
  '③ 篇幅预算：what ≤120 字、how ≤180 字、verify ≤120 字、why ≤260 字。「按实际承重填写、不必俱全」是真的——四问答不全就只填承重的段，不要为填满四段注水。',
  '④ why 段最多 3 个设计选择，每个单独一行，格式「选 X（没选 Y）——因为 Z」。把三个选择用分号串成一段 300 字长句，读者一个也记不住。',
  '⑤ verify 段说"通过了/修好了/生效了"，就必须带 evidence（≤240 字）：一条能被人复核的凭据——命令 + 它印出来的数字、文件路径 + 行号、接口原样返回。没有凭据的"已验证"只能写成"待验证"，否则服务端会告警。',
  '⑥ pivot（判断转折，1-2 条，每条一行，≤110 字）：读者真正想拿走的是「你的判断是怎么改过来的」。格式硬约束：「原以为 X（你当时真的相信的），看到 Y（一条证据：数字/报错/实测），于是 Z（改法）」。写不出 Y 就不是转折，是感想。这一条比四问更值钱——四问讲的是成品，pivot 讲的是认知更新。',
  '⑦ insight（可带走的判断，≤40 字）：一句下次遇到同类问题还能直接用的话。判据只有一个——换一个项目还成立吗？「云端定时器不准时，就把准点性外包给外部触发」成立；「21:00 不再依赖开机」不成立（那是功能，不是判断）。summary 是「能拿它做什么」，insight 是「下次怎么想」，两者不能一样。',
  '写作对象是「会用电脑但不搞开发」的读者：术语第一次出现就用一句话解释，跟着一次真实使用从头到尾走一遍。',
  'provenance 必填，链回对话轮次（如"用户「太散了」这条消息起的 6 轮对话"）。',
  'session 一般不用填：dsh 调用本工具时会在请求 _meta 里自动带上当前对话的会话 id；只有回填历史会话等场景才需要显式传。',
  '兜底扫描回填历史会话时：额外传 date（YYYY-MM-DD，交付发生日，不能是未来）+ 该会话的真实 session id，把复盘落到交付当天而不是今天。',
  '改稿：把要改的那份的 id 一起传回来——整份替换内容、保留 id 与 created_at、追加 note 进 timeline，不新增一条。',
  '来源：当场写默认 source=live；事后补写历史交付必须 source=backfill，且只填 title + summary（不写四问散文，两种文体不混池）。漏传 source 但 provenance 自述「非当场生成」的，服务端按 backfill 收并告警说明。',
  '时间：occurred_at 是交付真实发生时间（ISO 8601）。回填稿没传时按 date 的零点收——面板与日报都按「occurred_at 的日期，否则 id 的日期」归天，不再落到写入那天。',
  '保存返回体若带 action:"rewrite" + action_message：说明已落盘但缺 pivot/insight 或分数偏低——请在同一场对话补写后带 id 覆写（其余字段原样重传，不会新增一条）；写不出真实的判断转折就如实保持现状，不要为了分数编。',
  'methodology_tags 从受控词表里选 ≤3 个：测试先行 / 程序化验证 / 数据只增不毁 / 小步可验证 / 先定位再动手 / 优雅降级 / 复用现有通道 / 端到端实跑 / 写给读者看 / 默认更安全 / 不确定就说出来。词表外的标签仍会保存，但聚类用不上。',
  '保存成功后：若当前会话有 gbrain 的 capture 工具可用，顺手 capture 同一份复盘（含出处）；不可用则跳过。'
].join('');

const SAVE_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: '交付标题（≤28 字，一件事）' },
    summary: { type: 'string', description: '一句话结论（≤60 字）：这个交付让用户能做什么、改变了什么。日报每件只显示这一行' },
    stages: {
      type: 'object',
      description: '四问内容，按实际承重填写、不必俱全——只填真正承担理解重量的段',
      properties: {
        what: { type: 'string', description: '是什么（≤120 字）：一句话说清交付物 + 用户从哪里看到/用到它' },
        how: { type: 'string', description: '怎么工作（≤180 字）：跟着一次真实使用从头到尾走一遍，术语即用即释' },
        why: { type: 'string', description: '为什么这样设计（≤260 字）：最多 3 个设计选择，每个单独一行，格式「选 X（没选 Y）——因为 Z」（承重段）' },
        verify: { type: 'string', description: '怎么验证（≤120 字）：一个最硬的证据，不要罗列全部检查项' }
      }
    },
    load_bearing: { type: 'array', items: { type: 'string' }, description: '承重段标记（四问键名子集；旧格式的 decision/iterations 等也接受）' },
    provenance: { type: 'string', description: '出处：链回对话轮次的描述' },
    methodology_tags: { type: 'array', items: { type: 'string' }, description: '可选方法标签（≤3 个，取自受控词表；供日报聚类）' },
    session: { type: 'string', description: '会话标识——面板按它只显示本对话的交付。dsh 调用时自动带 _meta 会话 id，一般省略；子代理代存或回填历史会话时才显式传原对话 id' },
    date: { type: 'string', description: '可选：交付发生日期 YYYY-MM-DD，兜底扫描回填历史会话时用；默认今天；不能是未来日期' },
    id: { type: 'string', description: '可选：要覆写的报告 id（改稿用）。传了就整份替换内容、保留原 id 与 created_at，不会新增一条' },
    source: { type: 'string', enum: ['live', 'backfill'], description: '写入来源：live=交付完成时当场写（默认）；backfill=事后补写，只写 title + summary' },
    occurred_at: { type: 'string', description: '可选：交付真实发生时间，ISO 8601（如 2026-11-27T14:03:00+08:00）。回填必填' },
    pivot: { type: 'string', description: '判断转折（1-2 条，每条一行，≤110 字）：「原以为 X，看到 Y，于是 Z」。X 是你当时真的相信的，Y 是一条证据（数字/报错/实测输出），Z 是改法。写不出证据就不是转折' },
    insight: { type: 'string', description: '可带走的判断（≤40 字）：换一个项目还成立的一句。不是功能说明（那是 summary），是「下次怎么想」' },
    evidence: { type: 'string', description: '可选但强烈建议：verify 段的凭据（≤240 字）——命令与其输出、文件路径:行号、接口返回值原样摘录。没有凭据的"已验证"会被告警' },
    note: { type: 'string', description: '可选：这次改了什么（只在覆写时有意义，追加进该交付的 timeline）' }
  },
  required: ['title', 'summary', 'stages', 'provenance']
};

const LIST_DESCRIPTION = [
  '【复盘·查询】按日期区间（from/to，YYYY-MM-DD，含端点）或会话标识（session，精确匹配）查询已保存的复盘报告。',
  '无参数返回全部（新的在前，默认上限 200 条）。',
  '返回双轨：reports 原始数组（供阅读）+ view_model 面板视图模型（按天分组、组内时间倒序、含每件的一句话结论 summary、承重段标记与方法论标签、内嵌完整报告）。',
  '若某个日文件损坏，会原样隔离为 *.corrupt-<时间戳>，并在 warnings 里说明，不会被静默丢弃。'
].join('');

const LIST_SCHEMA = {
  type: 'object',
  properties: {
    from: { type: 'string', description: '起始日期 YYYY-MM-DD（含）' },
    to: { type: 'string', description: '结束日期 YYYY-MM-DD（含）' },
    session: { type: 'string', description: '会话标识（精确匹配）' },
    limit: { type: 'number', description: '返回上限，默认 500（时间新→旧截断；超出提示收窄 from/to）' }
  }
};

/* 「今天」= 北京日期（dates.js 统一口径；本地机器恰好也是上海时区，但显式声明
   防的是「换台机器/换 runner 就漂」） */
const { shanghaiToday } = require('./dates.js');
function today() {
  return shanghaiToday();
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

/* 判重只比核心内容，但 evidence/来源/标签/日期同样会被写盘。
   同核心 + 这些字段有差异时，不能回一个 duplicate 就把新内容静默吞掉——
   必须告诉写的人「带 id 覆写」，否则磁盘永远停在第一版。 */
function differingFields(existing, r) {
  const diffs = [];
  const same = (a, b) => stableStringify(a === undefined ? '' : a) === stableStringify(b === undefined ? '' : b);
  if (!same(existing.evidence, r.evidence)) diffs.push('evidence');
  if (!same(existing.source, r.source)) diffs.push('source');
  if (!same(existing.methodology_tags, r.tags)) diffs.push('methodology_tags');
  if (!same(existing.load_bearing, r.loadBearing)) diffs.push('load_bearing');
  // occurred_at 只在调用方显式给了时才比：没给时服务端按 date/now 推导，
  // 重试同一份内容不应该因此被判成"有差异"。
  if (r.occurredAt && !same(existing.occurred_at, r.occurredAt)) diffs.push('occurred_at');
  if (r.note && !same(existing.note, r.note)) diffs.push('note');
  return diffs;
}

function hashContent(title, summary, stages, provenance, session, core) {
  return crypto.createHash('sha256')
    .update(stableStringify({ title, summary: summary || '', stages, provenance, session: session || '', pivot: (core && core.pivot) || '', insight: (core && core.insight) || '' }))
    .digest('hex').slice(0, 16);
}

/* 写作体检：只产出警告，从不拒绝。每条都指向一个可改的动作。 */
function lintReport(r, warns) {
  /* v0.14：判定只有一份，在 server/rules.js —— 这里只转发。
     以前判分与告警各写一处，why 的合规正则就漂移过。 */
  return rules.lint(r, warns);
}

/* 工具错误统一带稳定 code 字段：测试与宿主优先断言 code，不再依赖中文文案措辞。 */
function toolError(code, text) { return { isError: true, code: code, content: [{ type: 'text', text: text }] }; }

/* 读一个日文件。三种结果必须分开：
   - missing：从没存过 → 可以安全新建
   - ok     ：正常
   - corrupt：读得到但解析不了 → 绝不能当成空 day 再覆盖写回去 */
/* 读一天：新布局的交付文件 + 老日文件（同 id 时交付文件优先）。
   status: missing=一条都没有 / ok / error=IO 读不出来（调用方必须停手，不能当空的写） */
function readDay(date) {
  return store.readDay(date);
}

/* 老日文件损坏：改名保留原字节，绝不覆盖 */
function quarantine(file) {
  return store.quarantine(file) || '';
}

function validateReport(args, errs, warns, metaSession) {
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  if (!title) errs.push('缺标题 title');
  /* summary 进 schema 的必填，但服务端缺了不拒收：存量调用方（旧脚本、回填 manifest）
     不该因为一个新字段就失败。缺了用 what 首句兜底，并回一条警告。 */
  const summary = typeof args.summary === 'string' ? args.summary.replace(/\s+/g, ' ').trim() : '';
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
  /* session 兜底链：调用方显式传的 > 宿主在 tools/call 请求 _meta.sessionId 里带的（dsh 的 MCP 客户端
     注入，见 issue 05）> 进程环境变量（兜底从未生效过：scrubbedParentEnv 会剥掉 DSH_*） */
  const session = sessionIn || metaSession || String(process.env.DSH_SESSION_ID || '').trim();
  if (!session) warns.push('没有会话标识 session：这份复盘不会出现在任何对话的面板里（dsh 调用时自动带 _meta，一般无需手填）');
  const idIn = typeof args.id === 'string' ? args.id.trim() : '';
  if (idIn && !/^\d{4}-\d{2}-\d{2}_[0-9a-f]{6,}$/.test(idIn)) {
    errs.push('id 格式应为 <日期>_<hash>（从上次保存的返回体或 list_reports 里取）');
  }
  /* source 缺省不再一律当 live：provenance 自述「非当场生成」的按 backfill 收。
     11-26 的 62 份扫描稿就是漏传 source，被当当场稿按核心字段扣分，occurred_at 还空着。
     只认「非当场」：当场稿的出处可能提到回填这个话题，不能据此误判（rules.BACKFILL_PROVENANCE_RE）。 */
  let source = (args.source === undefined || args.source === '') ? '' : String(args.source);
  if (source === '' && rules.BACKFILL_PROVENANCE_RE.test(provenance)) {
    source = 'backfill';
    warns.push('source 没给，但 provenance 自述非当场生成：按 backfill 收（核心字段纪律只对当场稿生效）。若这真是当场写的，请显式传 source:"live"');
  }
  if (source === '') source = 'live';
  if (SOURCE_VALUES.indexOf(source) < 0) errs.push('source 只能是 live 或 backfill');
  const occurredAt = typeof args.occurred_at === 'string' ? args.occurred_at.trim() : '';
  if (occurredAt) {
    const t = Date.parse(occurredAt);
    if (isNaN(t)) errs.push('occurred_at 必须是可解析的 ISO 8601 时间');
    else if (t > Date.now() + 86400000) errs.push('occurred_at 不能是未来时间');
  }
  const note = typeof args.note === 'string' ? args.note.trim().slice(0, 200) : '';
  /* 证据：verify 段说了结论时，这里给一条能被复核的凭据（超长只截不拒，但会告警） */
  const evidence = typeof args.evidence === 'string' ? args.evidence.trim().slice(0, 600) : '';
  /* 判断转折与可带走的判断：v0.12 起是「核心」的两个半边，缺哪个读者都拿不走东西（超长只截不拒，但会告警） */
  const pivot = typeof args.pivot === 'string' ? args.pivot.trim().slice(0, 600) : '';
  const insight = typeof args.insight === 'string' ? args.insight.trim().slice(0, 200) : '';
  const r = { title, summary, stages, provenance, loadBearing, tags, session, id: idIn, source, occurredAt, note, evidence, pivot, insight };
  /* 注意：写作体检不在这里做——覆写时要对「合并后的最终记录」判，
     否则省略字段会被误报成「缺 summary/pivot/insight」。 */
  return r;
}

/* 日文件级别的互斥：两个会话同时收尾时，read-modify-write 会互相覆盖
   （实测 5 轮并发丢 5 件，且两边都回 ok:true）。目录锁 + 陈旧锁回收，
   等待上限 5s 后失败——失败要说出来，不能装作写成功。 */
function withDayLock(date, fn) {
  return store.withLock(date, fn);
}

/* 保存返回体统一挂上「最近被打回的理由」：写的人当场就知道上次那样写为什么被打回 */
function attachHints(body) {
  const hints = recentRejectHints();
  if (hints.length) body.hints = hints;
  /* 每次保存/覆写都回带版本：模型或面板据此发现「服务端还是旧进程」 */
  body.server_version = VERSION;
  body.schema_version = SCHEMA;
  return body;
}

/* 落盘永远成功，但「缺核心/低分」要变成明确的行动指令，不能只靠 FYI 式的 warning——
   135/137 存量证明 warning 不够：模型交付完就走，读者永远拿不到核心。
   11-30 的 64 份收短改写证明：模型看到明确的「带 id 覆写」要求时是会照做的。 */
function attachRewriteAction(body, rec) {
  if (rec.source === 'backfill') return body; /* 回填稿不要求核心字段（宁缺勿造） */
  const q = rec.quality || {};
  if (q.core && q.core.complete && q.score >= 60) return body;
  body.action = 'rewrite';
  body.action_message = (q.core && !q.core.complete)
    ? '已落盘（id ' + rec.id + '），但缺 pivot（判断转折）或 insight（可带走的判断）——这是读者唯一能拿走的东西。请在同一场对话补写后带 id 覆写（其余字段原样重传即可）；写不出真实的转折就如实保持现状，不要为了分数编一条。'
    : '已落盘（id ' + rec.id + '），但质量分 ' + q.score + ' 偏低。请对照 quality.issues 补写后带 id 覆写（其余字段原样重传即可）。';
  return body;
}

function handleSave(args, metaSession) {
  const errs = [];
  const warns = [];
  /* 旧进程陷阱：代码升级了但 dsh web 没重启，新参数会被静默丢掉（v0.12 真吃过：
     pivot/insight 传了、回 ok、实际没写进去）。不认识的参数一律明说。 */
  const known = new Set(Object.keys(SAVE_SCHEMA.properties || {}));
  for (const key of Object.keys(args || {})) {
    if (!known.has(key) && key !== 'arguments') {
      warns.push('未知参数 ' + JSON.stringify(key) + '：当前服务端 v' + VERSION + ' 不认识，已忽略。若刚升级过，请重启 dsh web 换上新进程');
    }
  }
  const r = validateReport(args, errs, warns, metaSession);
  let date = resolveSaveDate(args.date, errs);
  /* id 自带日期：改稿不该因为没传 date 就落到今天（v0.14 实测：跨日覆写会多出一条重复件） */
  if (r.id) {
    const idDay = store.idDate(r.id);
    if (!errs.length && args.date !== undefined && String(args.date) !== idDay) {
      errs.push('id ' + r.id + ' 属于 ' + idDay + '，与 date 的 ' + String(args.date) + ' 不一致：传 id 时省略 date，或给同一个日期');
    }
    if (args.date === undefined && idDay) date = idDay;
  }
  if (errs.length) return toolError('VALIDATION', '校验失败：' + errs.join('；'));
  const given = new Set(Object.keys(args || {}));
  return withDayLock(date, () => saveLocked(r, date, warns, given));
}

/* 锁内完成：读 → 判重 / 覆写 / 新增 → 写。任何一步失败都不写半份。 */
function saveLocked(r, date, warns, given) {
  given = given || new Set();
  let read = readDay(date);
  if (read.status === 'error') {
    return toolError('READ_FAILED', '读 ' + date + ' 的存储失败：' + read.error + '（这次没有写入，避免覆盖掉读不出来的东西）');
  }
  /* 老日文件还在：写之前先惰性拆成每交付一文件（原文件进 reports/_legacy/，字节保留）。
     拆完写入路径就统一了——覆写、去重都只面对"一份交付一个文件"。 */
  if (read.legacy && read.legacy.status === 'ok') {
    const sp = store.splitLegacyDay(date);
    warns.push('把老日文件 ' + date + '.json 拆成 ' + sp.split + ' 个交付文件（原文件已移到 reports/_legacy/，字节未改）');
    read = readDay(date);
  } else if (read.legacy && read.legacy.status === 'corrupt') {
    const dest = quarantine(read.legacy.file);
    warns.push('老日文件 ' + path.basename(read.legacy.file) + ' 损坏（' + read.legacy.error + '），已原样改名保留为 ' + path.basename(dest || read.legacy.file) + '；该日新布局里的交付不受影响');
    read = readDay(date);
  }
  for (const w of (read.warns || [])) warns.push(w);
  const day = { date, reports: Array.isArray(read.reports) ? read.reports : [] };
  const h = hashContent(r.title, r.summary, r.stages, r.provenance, r.session, { pivot: r.pivot, insight: r.insight });
  const now = new Date().toISOString();

  /* 覆写：按 id 直接读文件找原记录。不要只在「今天」的日列表里找——
     id 属于别的日期时 readDay(date) 里根本没有它，改稿会悄悄变成新增（实测）。 */
  let prev = null;
  if (r.id) {
    try {
      const got = store.readDelivery(r.id);
      if (got && got.ok) prev = got.rec;
    } catch { prev = null; }
    if (!prev) warns.push('没找到 id ' + r.id + '：按新增保存（新 id 见返回体）');
  }
  if (prev) {
    /* 只替换调用方显式给出的字段：省略 summary/session/source 是「这次没提」，
       不是「要清空」——清空会让报告从面板消失、把回填稿洗成 live（实测）。 */
    const keep = (key, fresh, old) => (given.has(key) ? fresh : old);
    const timeline = Array.isArray(prev.timeline) ? prev.timeline.slice() : [];
    if (r.note) timeline.push({ at: now, note: r.note });
    const next = Object.assign({}, prev, {
      title: r.title,
      summary: keep('summary', r.summary, prev.summary || ''),
      stages: r.stages,
      load_bearing: keep('load_bearing', r.loadBearing, prev.load_bearing || []),
      provenance: r.provenance,
      methodology_tags: keep('methodology_tags', r.tags, prev.methodology_tags || []),
      session: keep('session', r.session, prev.session || ''),
      source: keep('source', r.source, prev.source || 'live'),
      evidence: keep('evidence', r.evidence, prev.evidence || ''),
      pivot: keep('pivot', r.pivot, prev.pivot || ''),
      insight: keep('insight', r.insight, prev.insight || ''),
      occurred_at: keep('occurred_at', r.occurredAt, prev.occurred_at || ''),
      updated_at: now,
      timeline
    });
    next.hash = hashContent(next.title, next.summary, next.stages, next.provenance, next.session, { pivot: next.pivot, insight: next.insight });
    next.quality = qualityScore(next);
    lintReport(next, warns);
    const at = day.reports.findIndex(x => x && x.id === prev.id);
    if (at >= 0) day.reports[at] = next; else day.reports.push(next);
    store.writeDelivery(next);
    const body = attachRewriteAction(attachHints({ ok: true, updated: true, id: prev.id, date, count: day.reports.length, quality: { score: next.quality.score, dims: next.quality.dims, core: next.quality.core, rules: next.quality.rules, issues: next.quality.issues.slice(0, 10) } }), next);
    if (sync.scheduleSync(DATA_DIR).scheduled) body.data_sync = 'scheduled';
    if (warns.length) body.warnings = warns;
    return { content: [{ type: 'text', text: JSON.stringify(body) }] };
  }

  /* 新增前先判重：同内容重复提交按 hash 幂等（回填重跑不会产生第二份） */
  const existing = day.reports.find(x => x && x.hash === h);
  if (existing) {
    const changed = differingFields(existing, r);
    const body = attachHints({ ok: true, duplicate: true, id: existing.id, date, quality: existing.quality ? { score: existing.quality.score, issues: (existing.quality.issues || []).slice(0, 5) } : undefined });
    if (changed.length) {
      body.changed_fields = changed;
      body.action = 'rewrite';
      body.action_message = '同核心内容已存在（id ' + existing.id + '），但 ' + changed.join('/') + ' 与已存版本不同；这些字段不会被 duplicate 结果写入。请带 id ' + existing.id + ' 覆写（其余字段原样重传）。';
    }
    if (warns.length) body.warnings = warns;
    return { content: [{ type: 'text', text: JSON.stringify(body) }] };
  }

  /* 粒度提示：同会话同标题 / 同会话当天份数偏多 */
  const sameTitle = day.reports.filter(x => x && x.session && x.session === r.session && String(x.title || '').trim() === r.title);
  if (sameTitle.length) {
    warns.push('同一会话今天已有一份同标题的复盘（' + sameTitle[0].id + '）：如果是同一件事的修补，传 id 覆写；如果是另一件事，标题写具体些');
  }
  const sameSession = day.reports.filter(x => x && x.session === r.session).length;
  if (sameSession >= 4) {
    warns.push('这场对话今天已经有 ' + sameSession + ' 份复盘：确认它们是互不相同的交付；同一件事被拆成多份，用 id 合并成一份');
  }

  const id = date + '_' + h;
  const rec = {
    id, hash: h, title: r.title, summary: r.summary || '', stages: r.stages, load_bearing: r.loadBearing,
    provenance: r.provenance, methodology_tags: r.tags, session: r.session,
    source: r.source, evidence: r.evidence, pivot: r.pivot || '', insight: r.insight || '',
    /* 回填稿没给 occurred_at 时按 date 的零点收，而不是空串：
       空串会让面板/日报把它归到「导入那天」，回填 9 月的稿子跑进 11 月的日报。 */
    occurred_at: r.occurredAt || (r.source === 'live' ? now : (/^\d{4}-\d{2}-\d{2}$/.test(date) ? date + 'T00:00:00' : '')),
    created_at: now
  };
  if (r.note) rec.timeline = [{ at: now, note: r.note }];
  rec.quality = qualityScore(rec);
  lintReport(rec, warns);
  day.reports.push(rec);
  store.writeDelivery(rec);
  const body = attachRewriteAction(attachHints({ ok: true, duplicate: false, id, date, count: day.reports.length, quality: { score: rec.quality.score, dims: rec.quality.dims, core: rec.quality.core, rules: rec.quality.rules, issues: rec.quality.issues.slice(0, 10) } }), rec);
  if (sync.scheduleSync(DATA_DIR).scheduled) body.data_sync = 'scheduled';
  if (warns.length) body.warnings = warns;
  return { content: [{ type: 'text', text: JSON.stringify(body) }] };
}

/* 读法只有一种：交给 server/storage.js（面板宿主、扫描器、日报都用同一份实现） */
function loadReports(filters, warns) {
  const limit = (typeof filters.limit === 'number' && filters.limit > 0) ? filters.limit : 500;
  /* 多取一条判断截断：读接口也必须能说「我只给了其中一部分」 */
  const res = store.query({ from: filters.from, to: filters.to, session: filters.session, limit: limit + 1 });
  for (const f of (res.corruptFiles || [])) {
    warns.push(f + ' 无法解析（文件损坏），已跳过；修好再看——跳过不等于那些交付没有发生过');
  }
  return { reports: res.reports.slice(0, limit), total: res.total, truncated: res.reports.length > limit };
}

function handleList(args) {
  const errs = [];
  const warns = [];
  if (args.from !== undefined && !DATE_RE.test(String(args.from))) errs.push('from 须为 YYYY-MM-DD');
  if (args.to !== undefined && !DATE_RE.test(String(args.to))) errs.push('to 须为 YYYY-MM-DD');
  if (args.from && args.to && String(args.from) > String(args.to)) errs.push('from 晚于 to：这样查一定是 0 条，别当成"那天没有复盘"');
  if (args.limit !== undefined && (typeof args.limit !== 'number' || !(args.limit > 0))) errs.push('limit 必须是正数');
  if (errs.length) return toolError('VALIDATION', '校验失败：' + errs.join('；'));
  const loaded = loadReports(args, warns);
  const reports = loaded.reports;
  const viewModel = vm.buildViewModel(reports);
  const body = { ok: true, count: reports.length, total: loaded.total, truncated: loaded.truncated, reports: reports, view_model: viewModel };
  if (loaded.truncated) warns.push('只返回了前 ' + reports.length + ' 份（共 ' + loaded.total + ' 份）：传更大的 limit 或收窄 from/to 再看其余');
  if (warns.length) body.warnings = warns;
  return { content: [{ type: 'text', text: JSON.stringify(body) }] };
}

/* ── 打回（v0.11，工单 D）────────────────────────────────────────
 * 读者看到日报觉得某条「不该发 / 等于没说」时，需要一个记录通道——否则下一份还是同样的标准。
 * 打回不改内容（数据只增不毁），只在记录上挂 rejected{at,reason}；后续 save_report 的返回体里
 * 会带最近 3 条打回理由，让写的人当场知道「上次那样写被打回了」。
 */
const REJECT_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: '要打回的复盘 id' },
    reason: { type: 'string', description: '为什么这条不该进复盘或等于没说（≤200 字，读者口吻）' }
  },
  required: ['id', 'reason']
};
const REJECT_DESCRIPTION = '【复盘·打回】读者认为某份复盘不该进档案或写得等于没说时调用：记录理由，下次保存复盘时会把最近 3 条打回理由回给写的人。不改复盘内容，只挂标记。';

const HINT_LIMIT = 3;
/* 最近被打回的理由：只回理由文本，不回 id——写的人需要的是「别这么写」，不是一条条去对账 */
function recentRejectHints() {
  /* 最近 3 条读者反馈只需要看近期：按 60 天窗口扫，避免每次保存都 stat 全部历史文件 */
  const res = store.query({ sinceMs: Date.now() - 60 * 86400000 });
  return (res.reports || [])
    .filter((r) => r && r.rejected && r.rejected.reason)
    .sort((a, b) => String(b.rejected.at || '').localeCompare(String(a.rejected.at || '')))
    .slice(0, HINT_LIMIT)
    .map((r) => String(r.rejected.reason).slice(0, 200));
}

function handleReject(args) {
  const errs = [];
  const id = String(args.id || '').trim();
  const reason = String(args.reason || '').trim();
  if (!id) errs.push('缺 id');
  if (!reason) errs.push('缺 reason：说清「为什么这条不该进复盘」');
  if (reason.length > 200) errs.push('reason ' + reason.length + ' 字，超过 200：一句话点出问题即可');
  if (errs.length) return toolError('VALIDATION', '校验失败：' + errs.join('；'));
  const idDay = store.idDate(id);
  if (!idDay) return toolError('ID_FORMAT', '没找到复盘 id ' + id + '（应为 <日期>_<16位hash>，可用 list_reports 确认真实 id）');
  /* 打回也是读-改-写：和 save_report 共用同一把日锁，否则并发覆写会吞掉 rejected */
  let next;
  try {
    next = store.withLock(idDay, function () {
      const got = store.readDelivery(id);
      if (!got || !got.ok || !got.rec || !got.rec.id) return null;
      const updated = Object.assign({}, got.rec, { rejected: { at: new Date().toISOString(), reason } });
      store.writeDelivery(updated);
      return updated;
    });
  } catch (e) {
    return toolError('WRITE_FAILED', '写回打回标记失败：' + (e && e.message ? e.message : String(e)));
  }
  if (!next) return toolError('ID_NOT_FOUND', '没找到复盘 id ' + id + '：先用 list_reports 确认真实 id');
  sync.scheduleSync(DATA_DIR);
  return { content: [{ type: 'text', text: JSON.stringify({ ok: true, id, rejected: next.rejected }) }] };
}

/* ── 交付对账（v0.19 阶段 2）──────────────────────────────────── */
const LIST_PENDING_SCHEMA = {
  type: 'object',
  properties: {
    days: { type: 'number', description: '回看天数，默认 14，范围 1-365' }
  }
};
const LIST_PENDING_DESCRIPTION = '【复盘·待归档】列出最近 N 天检测到「有交付迹象但没有复盘」的会话日（按 (会话, 北京日) 聚合，带轮次/提交数/结论字数）。只在用户问「有什么漏了 / 待归档 / 补录」或你准备起草补录时调用；不要主动催促用户。返回的 pending 只是候选，不是复盘，只有 save_report 才会入档。';
const RECORD_SKIP_SCHEMA = {
  type: 'object',
  properties: {
    session: { type: 'string', description: '会话 id（list_pending 返回的 session）' },
    day: { type: 'string', description: '北京日期 YYYY-MM-DD（list_pending 返回的 day）' },
    reason: { type: 'string', description: '为什么跳过（≤200 字，用户口吻；空理由拒绝）' }
  },
  required: ['session', 'day', 'reason']
};
const RECORD_SKIP_DESCRIPTION = '【复盘·跳过】仅在用户明确说「这天/这个交付跳过」时调用：记录一条跳过决策，之后对账不再提醒。理由必填（≤200 字），会随私有数据仓同步，别写敏感信息。不要替用户预判跳过；用户没回应就什么都不写，候选 14 天后自动过期。';

function handleListPending(args) {
  const days = args.days === undefined ? 14 : Number(args.days);
  if (!Number.isFinite(days) || days < 1 || days > 365) return toolError('VALIDATION', 'days 须在 1-365 之间');
  let res;
  try { res = pendingSvc.listPending({ dataDir: DATA_DIR, days: days, now: new Date().toISOString() }); }
  catch (e) { return toolError('PENDING_FAILED', '读待归档列表失败：' + (e && e.message ? e.message : String(e))); }
  const body = {
    ok: true, days: days, count: res.counts.pending, counts: res.counts,
    pending: res.pending.map(function (p) {
      return {
        session: p.session, day: p.day, tier: p.tier, title: p.title,
        userTurns: p.userTurns, gitCommits: p.gitCommits,
        assistantTextChars: p.assistantTextChars, toolCalls: p.toolCalls,
        viaChild: p.viaChild, orphanChild: p.orphanChild
      };
    })
  };
  if (res.warning) body.warning = res.warning;
  if (res.undecodable && res.undecodable.length) body.undecodable = res.undecodable;
  return { content: [{ type: 'text', text: JSON.stringify(body) }] };
}

function handleRecordSkip(args) {
  const r = decisions.recordSkip(DATA_DIR, {
    session: args.session, day: args.day, reason: args.reason,
    decided_by: 'user', now: new Date().toISOString()
  });
  if (!r.ok) return toolError('VALIDATION', '校验失败：' + r.errors.join('；'));
  sync.scheduleSync(DATA_DIR);
  return { content: [{ type: 'text', text: JSON.stringify({
    ok: true, duplicate: !!r.duplicate, session: r.decision.session, day: r.decision.day, reason: r.decision.reason
  }) }] };
}

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const rl = readline.createInterface({ input: process.stdin, terminal: false });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');

rl.on('line', (raw) => {
  const line = raw.trim();
  if (!line) return;
  let msg;
  try { msg = JSON.parse(line); }
  catch {
    /* JSON-RPC 2.0：解析失败回 -32700（id 只能是 null）。静默丢弃会让调用方挂到超时 */
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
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
      { name: 'list_reports', description: LIST_DESCRIPTION, inputSchema: LIST_SCHEMA },
      { name: 'reject_report', description: REJECT_DESCRIPTION, inputSchema: REJECT_SCHEMA },
      { name: 'list_pending', description: LIST_PENDING_DESCRIPTION, inputSchema: LIST_PENDING_SCHEMA },
      { name: 'record_skip', description: RECORD_SKIP_DESCRIPTION, inputSchema: RECORD_SKIP_SCHEMA }
    ] } });
  }
  if (method === 'tools/call') {
    const toolName = params && params.name;
    try {
      const args = (params && params.arguments) || {};
      /* dsh 的 MCP 客户端在请求 _meta 里带调用方会话 id（MCP 规范的每请求扩展位） */
      const metaSession = params && params._meta && typeof params._meta.sessionId === 'string' ? params._meta.sessionId.trim() : '';
      if (toolName === 'save_report') return reply({ result: handleSave(args, metaSession) });
      if (toolName === 'list_reports') return reply({ result: handleList(args) });
      if (toolName === 'reject_report') return reply({ result: handleReject(args) });
      if (toolName === 'list_pending') return reply({ result: handleListPending(args) });
      if (toolName === 'record_skip') return reply({ result: handleRecordSkip(args) });
      return reply({ result: toolError('UNKNOWN_TOOL', '未知工具：' + toolName) });
    } catch (e) {
      return reply({ result: toolError('INTERNAL', '处理失败：' + (e && e.message ? e.message : String(e))) });
    }
  }
  return reply({ error: { code: -32601, message: 'Method not found: ' + method } });
});

/* 会话结束/进程退出前把还没推出去的同步推完（3s debounce 内就关机的场景） */
process.on('exit', () => { try { sync.flushSync(); } catch { /* 退出路径上不再抛 */ } });
