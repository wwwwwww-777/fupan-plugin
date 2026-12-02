'use strict';
/* 复盘视图模型 — 纯函数（缝 C）
   reports（含 date 字段）→ 按天分组、组内时间倒序

   标签表也放在这里，作为「四问 / 旧八阶段 → 中文」的唯一来源：
   - 日报脚本直接 require 本文件；
   - 面板在浏览器里跑，不能 require，所以宿主半（lib/host.mjs）把 labels
     随 /fupan-panel/reports 一起下发，浏览器只用下发的这一份。
   两边从此不会各写一份标签而悄悄漂移。 */

const { shanghaiDay } = require('./dates.js');

const STAGE_ORDER = ['what', 'how', 'why', 'verify'];

const STAGE_LABELS = {
  what: '是什么',
  how: '怎么工作',
  why: '为什么这样设计',
  verify: '怎么验证'
};

/* 工单09 之前的八阶段格式：只读兼容，旧报告不该被渲染成英文键 */
const LEGACY_STAGE_LABELS = {
  understanding: '理解',
  investigation: '侦查',
  options: '方案生成',
  decision: '决策',
  execution: '执行',
  iterations: '试错与转折',
  verification: '验证',
  delivery: '交付'
};

function stageLabel(key) {
  return STAGE_LABELS[key] || LEGACY_STAGE_LABELS[key] || String(key);
}

/* 四问按固定顺序在前，其它（旧格式/未来新增）按原顺序跟在后面 */
function orderedStageKeys(stages) {
  const keys = [];
  const seen = new Set();
  const src = stages || {};
  for (const k of STAGE_ORDER) {
    if (src[k]) { keys.push(k); seen.add(k); }
  }
  for (const k of Object.keys(src)) {
    if (!seen.has(k) && src[k]) keys.push(k);
  }
  return keys;
}

/* 一句话结论：日报每件一行、面板折叠态都靠它。
   优先用报告自己写的 summary；存量报告没这个字段时，退到 what 的第一句，
   再退到 title——绝不让老数据在面板上变成空白。 */
function firstSentence(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const m = s.match(/^[\s\S]*?[。！？!?]/);
  const out = (m ? m[0] : s).trim();
  return out.replace(/[。！？!?]$/, '').trim();
}

function summaryOf(r) {
  if (!r) return '';
  const own = String(r.summary || '').replace(/\s+/g, ' ').trim();
  if (own) return own;
  const stages = (r && r.stages) || {};
  for (const k of STAGE_ORDER) {
    if (stages[k]) return firstSentence(stages[k]);
  }
  const anyKey = Object.keys(stages).find((k) => stages[k]);
  if (anyKey) return firstSentence(stages[anyKey]);
  return String(r.title || '').trim();
}

/* 受控方法标签词表：日报的「今日方法」只列这 11 个词——自由文本标签 79% 只出现一次
   （存量 42 个标签里 33 个单例），列出来只是另一堵墙。
   标签描述的是「可复用的做法」，不是领域。白名单外的标签照样收（不丢数据），只是提示改用词表。 */
const TAG_VOCAB = [
  { id: '测试先行', note: '先写会失败的断言再改代码，红→绿' },
  { id: '程序化验证', note: '用脚本逐条比对，不靠肉眼判断' },
  { id: '数据只增不毁', note: '备份/隔离/原子写，绝不静默覆盖原有数据' },
  { id: '小步可验证', note: '拆成能独立验证的小块（工单/提交/阶段）' },
  { id: '先定位再动手', note: '先证明根因，再改代码' },
  { id: '优雅降级', note: '缺依赖时安静退到可用路径，不硬崩' },
  { id: '复用现有通道', note: '接现有设施，不新开专用系统' },
  { id: '端到端实跑', note: '按真实使用完整跑一遍，而不是只看片段' },
  { id: '写给读者看', note: '文档/注释/命名面向读者，术语即用即释' },
  { id: '默认更安全', note: '拿不准时选更保守的一侧（宁可不展示、不执行）' },
  { id: '不确定就说出来', note: '没验证的结论显式标注，不假装已确认' }
];

const TAG_IDS = TAG_VOCAB.map((t) => t.id);

function buildViewModel(reports) {
  const byDay = new Map();
  const tags = new Set();
  for (const r of reports) {
    /* 分组日与日报聚合口径对齐：occurred_at 优先；其次「这份交付属于哪天」（date / id 前缀）；
       created_at 只做最后兜底——它是写入时刻，回填稿的写入时刻是导入那天，拿它分组
       会把 9 月的交付全挤到 11 月的扫描日上（62 份扫描稿实测，面板全是 11-26）。
       以前 created_at 排第二，而它永远存在，date 和 id 前缀从来没被看到过。
       dayOf 统一用 dates.shanghaiDay：occurred_at/created_at 是 UTC ISO，直接切前缀
       拿到的是 UTC 日期，北京 0~8 点的交付会归错一天。 */
    const idDay = String(r.id || '').split('_')[0] || '';
    const day = shanghaiDay(r.occurred_at) || shanghaiDay(r.date) || (/^\d{4}-\d{2}-\d{2}$/.test(idDay) ? idDay : shanghaiDay(r.created_at));
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(r);
    for (const t of (r.methodology_tags || [])) tags.add(t);
  }
  const days = Array.from(byDay.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(function (entry) {
      const date = entry[0];
      /* 时刻一律「交付发生时间优先」：回填稿的 created_at 是导入时刻，拿它排序/显示会把
         9 月的交付排到导入那天（CONTEXT「occurred_at 优先于 created_at」）。 */
      const when = function (r) { return String(r.occurred_at || r.created_at || ''); };
      const items = entry[1].slice()
        .sort((a, b) => when(b).localeCompare(when(a)))
        .map(function (r) {
          return {
            id: r.id,
            title: r.title,
            summary: summaryOf(r),
            time: when(r),
            load_bearing: r.load_bearing || [],
            methodology_tags: r.methodology_tags || [],
            session: r.session || '',
            quality: r.quality ? { score: r.quality.score, issues: r.quality.issues || [] } : null,
            /* 核心：判断转折（可能多条）+ 可带走的一句。旧报告为空，面板据此打「缺核心」标 */
            pivot: String(r.pivot || '').split('\n').map(function (s) { return s.trim(); }).filter(Boolean),
            insight: String(r.insight || '').trim(),
            core: !!String(r.pivot || '').trim() && !!String(r.insight || '').trim(),
            report: r
          };
        });
      return { date: date, items: items };
    });
  return { days: days, tags: Array.from(tags).sort() };
}

module.exports = {
  buildViewModel,
  summaryOf,
  firstSentence,
  TAG_VOCAB,
  TAG_IDS,
  stageLabel,
  orderedStageKeys,
  STAGE_ORDER,
  STAGE_LABELS,
  LEGACY_STAGE_LABELS
};
