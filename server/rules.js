'use strict';
/* 规则表：所有「好复盘长什么样」的机器判定都放这里，一处定义、多处消费。
 *
 * 为什么要收拢（v0.14）：v0.12 之前，判分在 server/quality.js、保存告警在
 * server/mcp-server.js 各写一份，同一件事有两条实现——why 的合规正则就漂移过
 * （一处 /^选\s/、一处 /^选/），改文案还会把测试断言（断言中文字符串）带挂。
 *
 * 一条规则 = 一次判定：
 *   id        机器名（测试断言这个，不改文案就不断）
 *   dim       计入哪个评分维度（null = 只警告不计分）
 *   penalty   命中时扣多少分（维度分 = 满额 - Σpenalty，夹在 [0, 满额]）
 *   severity  warn（默认）| info
 *   check(r)  返回 null（通过）或一句人读得懂的话（含怎么改）
 *
 * 判分口径（八维，满分 100）：
 *   pivot 25 / insight 20 / 凭据 15 / 结构 10 / 结论 10 / why 10 / 预算 5 / 反套话 5
 * 只判「有没有、格式对不对、可不可复核」，不判观点对不对。
 */

/* 规则代数：判分口径每次实质变化就 +1，写进每份记录的 quality.rules。
 * doctor / score-reports 据此发现「存量分数是旧规则算的」——137 份存量全部
 * 停在 v0.11 的旧维度名上（budgets/antiBoilerplate），没有戳子这种漂移根本看不见。
 * 1 = v0.11 六维；2 = v0.12 pivot/insight；3 = v0.14 八维规则表收拢；
 * 4 = 本次：回填豁免收口 + 版本戳（分数口径本身与 3 相同）。 */
const RULES_VERSION = 4;

const BUDGETS = { summary: 60, what: 120, how: 180, why: 260, verify: 120, pivotLine: 110 };
const DIM_MAX = { pivot: 25, insight: 20, evidence: 15, structure: 10, summary: 10, why: 10, budget: 5, boilerplate: 5 };
const TITLE_MAX = 28;
const MAX_TAGS = 3;
const MAX_WHY_CHOICES = 3;
const MAX_PIVOTS = 2;
const INSIGHT_MAX = 40;
const EVIDENCE_MAX = 240;
const STAGE_KEYS = ['what', 'how', 'why', 'verify'];

/* 宣称成功的词：出现它就必须有 evidence 撑 */
const CLAIM_RE = /已验证|验证通过|测试通过|全绿|已修好|已修复|已生效|已上线|实测通过|跑通了|校验通过/;
const BOILERPLATE = ['优化了体验', '提升性能', '提升了性能', '修复了一些问题', '修复了问题', '完善了逻辑', '改进了流程', '增强了稳定性', '提高了效率', '优化了流程'];
/* 有具体对象（数字/路径/命令/文件名）才算说清楚了 */
const METRIC_RE = /\d|\/|`|\.js|\.mjs|\.json|node |npm |git |curl |Test|PASS|assert/;
const PIVOT_BEFORE_RE = /原以为|原来以为|以为/;
const PIVOT_AFTER_RE = /于是|所以改|改成|改为|换成/;
const COMPARE_RE = /没选|没有选|而不是|不选|放弃|否决|换掉|没做|没采用|没走|没用/;
/* provenance 自述是「事后补写」的特征词：save 时的 source 推断和存量清洗共用一条判定，
 * 两处口径漂移会让同一批稿子一边豁免一边扣分。只认「非当场」——实测 111 份扫描稿
 * 全部带这个词；而「回填」「扫描」「兜底」在当场稿的出处里也会出现（比如一场
 * 「修好回填通道」的交付，provenance 写『用户「回填漏了」起的对话』），认它们会
 * 把 live 稿误判成 backfill、悄悄豁免掉核心字段纪律。 */
const BACKFILL_PROVENANCE_RE = /非当场/;

function lines(s) {
  return (typeof s === 'string' ? s : '').split(/\n/).map((x) => x.trim()).filter(Boolean);
}
function len(s) {
  return typeof s === 'string' ? s.trim().length : 0;
}

const RULES = [
  /* ---- pivot：读者能拿走的第一个东西：判断是怎么被证据改过来的 ---- */
  {
    id: 'pivot.missing', dim: 'pivot', penalty: 25,
    check: (r) => {
      if (r.source === 'backfill') return null;
      return lines(r.pivot).length ? null : '缺判断转折 pivot：「原以为 X，看到 Y，于是 Z」——四问讲的是成品，pivot 讲的是你的判断怎么被证据改过来的；没有它，复盘读起来像设计本来就该这样';
    }
  },
  {
    id: 'pivot.too-many', dim: 'pivot', penalty: 10,
    check: (r) => {
      const n = lines(r.pivot).length;
      return n > MAX_PIVOTS ? 'pivot 有 ' + n + ' 条，最多 ' + MAX_PIVOTS + ' 条：只留最打脸的' : null;
    }
  },
  {
    id: 'pivot.incomplete', dim: 'pivot', penalty: 15,
    check: (r) => {
      const pv = lines(r.pivot);
      if (!pv.length || pv.length > MAX_PIVOTS) return null;
      const broken = pv.filter((l) => !(PIVOT_BEFORE_RE.test(l) && PIVOT_AFTER_RE.test(l) && METRIC_RE.test(l)));
      return broken.length ? 'pivot 有 ' + broken.length + ' 条缺零件：每条都要「原以为 X（你当时真的信的）+ 看到 Y（数字/报错/实测）+ 于是 Z（改法）」——缺证据的那条是感想不是转折' : null;
    }
  },
  {
    id: 'pivot.too-long', dim: 'pivot', penalty: 5,
    check: (r) => {
      const pv = lines(r.pivot);
      const over = pv.filter((l) => l.length > BUDGETS.pivotLine);
      return over.length ? 'pivot 有 ' + over.length + ' 条超 ' + BUDGETS.pivotLine + ' 字：一条只讲一个转折' : null;
    }
  },

  /* ---- insight：读者能拿走的第二个东西：一句能搬走的话 ---- */
  {
    id: 'insight.missing', dim: 'insight', penalty: 20,
    check: (r) => {
      if (r.source === 'backfill') return null;
      return String(r.insight || '').trim() ? null : '缺 insight：一句 ≤40 字、换一个项目还成立的话——summary 是「能拿它做什么」，insight 是「下次怎么想」';
    }
  },
  {
    id: 'insight.too-long', dim: 'insight', penalty: 10,
    check: (r) => {
      const ins = String(r.insight || '').trim();
      return ins && ins.length > INSIGHT_MAX ? 'insight ' + ins.length + ' 字，超过 ' + INSIGHT_MAX + ' 字：压成一句话' : null;
    }
  },
  {
    id: 'insight.same-as-summary', dim: 'insight', penalty: 12,
    check: (r) => {
      const ins = String(r.insight || '').trim();
      const sum = String(r.summary || '').trim();
      return ins && sum && ins === sum ? 'insight 和 summary 一字不差：一个讲用途，一个讲判断，不能复用同一句' : null;
    }
  },

  /* ---- 结构：按「承重轻填写」设计，不惩罚少写段；全空说明没讲清楚 ---- */
  {
    id: 'structure.empty', dim: 'structure', penalty: 10, scoreOnly: true,
    check: (r) => {
      const filled = STAGE_KEYS.filter((k) => len((r.stages || {})[k]) > 0);
      return filled.length ? null : '四问一段都没填：这份复盘只有标题';
    }
  },
  {
    id: 'structure.thin', dim: 'structure', penalty: 5, scoreOnly: true,
    check: (r) => {
      const filled = STAGE_KEYS.filter((k) => len((r.stages || {})[k]) > 0);
      return filled.length === 1 ? '只有 1 段有内容：至少讲清「是什么」+「怎么验」' : null;
    }
  },

  /* ---- 结论：summary 是日报唯一显示的一行 ---- */
  {
    id: 'summary.missing', dim: 'summary', penalty: 10,
    check: (r) => {
      const n = len(r.summary);
      if (!n) return '缺一句话结论 summary：日报里这件交付只能显示标题，读者看不到「这东西有什么用」（存量报告用 what 首句兜底，新报告请补）';
      return n > BUDGETS.summary ? 'summary ' + n + ' 字，超过 ' + BUDGETS.summary + ' 字：只留「用户能拿它做什么」，背景挪到 what' : null;
    }
  },

  /* ---- why：每个设计选择单独一行、带对比 ---- */
  {
    id: 'why.single-line', dim: 'why', penalty: 7,
    check: (r) => {
      const why = (r.stages || {}).why || '';
      if (!len(why)) return null;
      if (lines(why).length !== 1) return null;
      return why.length > 100 ? 'why 段 ' + why.length + ' 字却是整段一行：每个设计选择单独一行，读者才能逐条读' : null;
    }
  },
  {
    id: 'why.not-compliant', dim: 'why', penalty: 4,
    check: (r) => {
      const why = (r.stages || {}).why || '';
      if (!len(why)) return null;
      const wl = lines(why);
      if (wl.length === 1 && why.length > 100) return null; /* 上面那条已经报过 */
      const ok = wl.every((l) => /^选/.test(l) && l.indexOf('因为') > 0);
      return ok ? null : 'why 有不合格式的行：每行都要「选 X（没选 Y）——因为 Z」';
    }
  },
  {
    id: 'why.too-many-choices', dim: null, penalty: 0,
    check: (r) => {
      const why = (r.stages || {}).why || '';
      const choices = (why.match(/——/g) || []).length;
      return choices > MAX_WHY_CHOICES ? 'why 段写了 ' + choices + ' 个设计选择，最多 ' + MAX_WHY_CHOICES + ' 个：挑最承重的 3 个，其余删掉' : null;
    }
  },
  {
    id: 'why.no-comparison', dim: null, penalty: 0,
    check: (r) => {
      const why = (r.stages || {}).why || '';
      if (!len(why) || COMPARE_RE.test(why)) return null;
      return 'why 段没有写「没选什么」：每个选择都要带对比（选 X，没选 Y——因为 Z），没有对比的"为什么"是空话';
    }
  },

  /* ---- 凭据：宣称成功就要能复核 ---- */
  {
    id: 'evidence.missing', dim: 'evidence', penalty: 15, scoreOnly: true,
    check: (r) => {
      const verify = (r.stages || {}).verify || '';
      if (len(verify) || len(r.evidence)) return null;
      return 'verify 段空着：至少写一句「怎么确认它有效」';
    }
  },
  {
    id: 'evidence.claim-unbacked', dim: 'evidence', penalty: 15,
    check: (r) => {
      const verify = (r.stages || {}).verify || '';
      if (!CLAIM_RE.test(verify) || len(r.evidence)) return null;
      return 'verify 段说了「' + (verify.match(CLAIM_RE) || ['了'])[0] + '」这类结论，却没给 evidence：附一条能复核的凭据（命令 + 输出、文件:行号、接口原样返回），或者把语气改成"待验证"';
    }
  },
  {
    id: 'evidence.unverifiable', dim: 'evidence', penalty: 3, scoreOnly: true,
    check: (r) => {
      const verify = (r.stages || {}).verify || '';
      if (!len(verify) || len(r.evidence)) return null;
      if (CLAIM_RE.test(verify)) return null; /* 上面那条更重 */
      return METRIC_RE.test(verify) ? null : 'verify 里没有可复核的东西（数字/路径/命令）：写成待验证或补一条';
    }
  },
  {
    id: 'evidence.too-long', dim: null, penalty: 0,
    check: (r) => (r.evidence && r.evidence.length > EVIDENCE_MAX ? 'evidence ' + r.evidence.length + ' 字，超过 ' + EVIDENCE_MAX + ' 字：只留能被复核的那一条，不要粘贴整段日志' : null)
  },

  /* ---- 预算：只对被填的段算比例 ---- */
  {
    id: 'budget.over', dim: 'budget', penalty: 0 /* 按比例动态计算，见 score() */,
    check: (r) => {
      const over = STAGE_KEYS.filter((k) => len((r.stages || {})[k]) > BUDGETS[k]);
      return over.length ? over.map((k) => k + ' 段 ' + len(r.stages[k]) + ' 字，超过 ' + BUDGETS[k] + ' 字预算：只讲最承重的一半，超出部分日报会截断').join('；') : null;
    }
  },
  {
    id: 'budget.line-noodle', dim: null, penalty: 0,
    check: (r) => {
      const bad = [];
      for (const k of STAGE_KEYS) {
        const v = (r.stages || {})[k];
        if (!v) continue;
        const worst = Math.max.apply(null, String(v).split('\n').map((s) => (s.match(/；/g) || []).length));
        if (worst >= 3) bad.push(k + ' 段有一行并列了 ' + (worst + 1) + ' 条：拆成多行，一条一行');
      }
      return bad.length ? bad.join('；') : null;
    }
  },

  /* ---- 反套话：真正的交付说得出一个具体对象 ---- */
  {
    id: 'boilerplate.hit', dim: 'boilerplate', penalty: 5, scoreOnly: true,
    check: (r) => {
      const prose = [r.summary || '', (r.stages || {}).what || '', (r.stages || {}).how || ''].join(' ');
      const hits = BOILERPLATE.filter((p) => prose.indexOf(p) >= 0);
      if (!hits.length) return null;
      return METRIC_RE.test(prose) ? null : '出现套话「' + hits[0] + '」且没有具体对象：换成数字、文件、命令';
    }
  },

  /* ---- 只警告、不计分（元信息类） ---- */
  {
    id: 'title.too-long', dim: null, penalty: 0,
    check: (r) => (len(r.title) > TITLE_MAX ? '标题 ' + len(r.title) + ' 字，超过 ' + TITLE_MAX + ' 字：标题写成一句结论，细节放正文' : null)
  },
  {
    id: 'tags.too-many', dim: null, penalty: 0,
    check: (r) => ((r.methodology_tags || []).length > MAX_TAGS ? 'methodology_tags 给了 ' + r.methodology_tags.length + ' 个，最多 ' + MAX_TAGS + ' 个：标签是给聚类用的，多了等于没标' : null)
  },
  {
    id: 'tags.unknown', dim: null, penalty: 0,
    check: (r) => {
      const vm = require('./view-model.js');
      const unknown = (r.methodology_tags || []).filter((t) => vm.TAG_IDS.indexOf(t) < 0);
      return unknown.length ? '词表外的方法标签「' + unknown.join('、') + '」已原样保存，但日报聚类只认受控词表（' + vm.TAG_IDS.join(' / ') + '）' : null;
    }
  },
  {
    id: 'backfill.prose', dim: null, penalty: 0,
    check: (r) => {
      if (r.source !== 'backfill') return null;
      const prose = STAGE_KEYS.filter((k) => (r.stages || {})[k] && (k === 'what' ? r.stages[k].length > 60 : true));
      return prose.length ? '回填报告（source=backfill）只写 title + summary 就够：四问是当场写的文体，事后补写只会写成人造散文（收到 ' + prose.join('、') + '）' : null;
    }
  },
  {
    id: 'backfill.no-occurred-at', dim: null, penalty: 0,
    check: (r) => (r.source === 'backfill' && !r.occurred_at && !r.occurredAt ? '回填报告没给 occurred_at：日报会按写入日期把它归到今天，而不是它真正发生的日期' : null)
  }
];

/* 归一化：存档记录与待存记录字段名不同（occurred_at / occurredAt，
   stages.verify / verify），规则只认一种形状，转换放在这里而不是散在调用点。 */
function normalize(r) {
  const src = r || {};
  const stages = Object.assign({}, src.stages || {});
  return {
    title: src.title || '',
    summary: src.summary || '',
    stages,
    evidence: src.evidence || '',
    pivot: src.pivot || '',
    insight: src.insight || '',
    methodology_tags: src.methodology_tags || src.tags || [],
    source: src.source || 'live',
    occurred_at: src.occurred_at || src.occurredAt || ''
  };
}

function evaluate(record) {
  const r = normalize(record);
  const violations = [];
  const dims = {};
  for (const rule of RULES) {
    let message = null;
    try { message = rule.check(r); }
    catch (e) {
      /* 规则写错不能静默：看起来像「没扣分」，实际是这条规则根本没生效 */
      console.error('[fupan] 规则 ' + rule.id + ' 判定异常，已跳过：' + (e && e.message ? e.message : String(e)));
      message = null;
    }
    if (!message) continue;
    violations.push({ id: rule.id, dim: rule.dim, severity: rule.severity || 'warn', message, penalty: rule.penalty, scoreOnly: rule.scoreOnly === true });
    if (rule.dim) dims[rule.dim] = (dims[rule.dim] || 0) + rule.penalty;
  }

  /* 预算维按「合规段数 / 已填段数」给分（不惩罚少填） */
  const filled = STAGE_KEYS.filter((k) => len(r.stages[k]) > 0);
  const overCount = STAGE_KEYS.filter((k) => len(r.stages[k]) > BUDGETS[k]).length;
  if (filled.length && overCount) dims.budget = DIM_MAX.budget; /* 扣满：超预算就等于这维没分 */

  const out = {};
  let score = 0;
  for (const k of Object.keys(DIM_MAX)) {
    const lost = dims[k] || 0;
    out[k] = Math.max(0, DIM_MAX[k] - lost);
    score += out[k];
  }

  const pv = lines(r.pivot);
  const ins = String(r.insight || '').trim();
  const core = { pivot: !!pv.length, insight: !!ins, complete: !!pv.length && !!ins };

  return {
    score,
    dims: out,
    issues: violations.map((v) => v.message),
    violations,
    core
  };
}

/* 保存路径上的告警：规则表里所有命中项，顺序与判分一致 */
function lint(record, warns) {
  const out = warns || [];
  for (const v of evaluate(record).violations) if (!v.scoreOnly) out.push(v.message);
  return out;
}

function qualityScore(record) {
  const res = evaluate(record);
  /* rules 戳子随分数一起落盘：读侧（doctor/面板/日报）才能分辨「低分」和「旧规则的分数」 */
  return { score: res.score, dims: res.dims, issues: res.issues, core: res.core, rules: RULES_VERSION };
}

module.exports = {
  BUDGETS, DIM_MAX, RULES, RULES_VERSION, TITLE_MAX, MAX_TAGS, MAX_WHY_CHOICES, MAX_PIVOTS, INSIGHT_MAX, EVIDENCE_MAX,
  CLAIM_RE, BOILERPLATE, METRIC_RE, PIVOT_BEFORE_RE, PIVOT_AFTER_RE, COMPARE_RE, BACKFILL_PROVENANCE_RE, STAGE_KEYS,
  normalize, evaluate, lint, qualityScore
};
