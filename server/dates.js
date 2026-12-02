'use strict';
/* 时区口径（v0.15.1）：所有「哪一天」的判定只有一种——Asia/Shanghai。
 *
 * 为什么必须收拢：时间串有两种形态，混着切前 10 位会差一天——
 *   - 当场稿的 occurred_at/created_at 是 new Date().toISOString()，UTC 带 Z：
 *     北京 0~8 点保存的交付，UTC 日期还是「昨天」；
 *   - 回填稿的 occurred_at 是 date + 'T00:00:00'（无时区标记），写的人指的就是那一天。
 * 而云端日报跑在 GitHub Actions 的 UTC runner 上，today()/hhmm() 用本地时区
 * 会整体偏 8 小时。这里一组函数统一口径，本地任务、面板、云端 runner 三处共用。
 *
 * 各函数的约定：
 *   shanghaiDay(s)    时间串 → 北京日期 YYYY-MM-DD。带时区标记（Z/+08:00）的换算；
 *                     无标记的取字面前缀（写的人指的就是那天）；不合法返回 ''。
 *   shanghaiToday()   当前北京日期（与 runner 时区无关）。
 *   shanghaiHhmm(s)   时间串 → 北京 HH:mm（日报里每件的时刻列）。
 *   shanghaiMidnight(date) 北京日期 → 当天零点对应的 UTC 毫秒（去重窗口、排序用）。 */

const TZ = 'Asia/Shanghai';
const DAY_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})/;
/* 末尾带 Z 或 ±hh:mm(/hhmm) 的是绝对时间，需要换算；裸日期/裸零点是「字面那一天」 */
const HAS_ZONE_RE = /(?:Z|[+-]\d{2}:?\d{2})$/;

function shanghaiDay(s) {
  const str = String(s == null ? '' : s).trim();
  const m = str.match(DAY_PREFIX_RE);
  if (!m) return '';
  if (!HAS_ZONE_RE.test(str)) return m[1]; /* 无时区标记：字面日期 */
  const t = Date.parse(str);
  if (!Number.isFinite(t)) return m[1]; /* 解析不动就退字面（宁可同旧口径，不出 NaN 天） */
  return new Date(t).toLocaleDateString('en-CA', { timeZone: TZ });
}

function shanghaiToday() {
  return new Date().toLocaleDateString('en-CA', { timeZone: TZ });
}

function shanghaiHhmm(s) {
  const t = Date.parse(String(s == null ? '' : s));
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleTimeString('en-GB', { timeZone: TZ, hour12: false, hour: '2-digit', minute: '2-digit' });
}

function shanghaiMidnight(date) {
  /* '+08:00' 显式写出：无论跑在哪台机器/runner 上，都是北京零点的绝对时刻 */
  const t = Date.parse(String(date || '') + 'T00:00:00+08:00');
  return Number.isFinite(t) ? t : NaN;
}

/* 北京今天偏移 N 天的日期（N 可为负）：上海无夏令时，按 +08:00 正午锚点做日算术，
   跑在哪个时区的 runner 上结果都一致。补发窗口的「今天/昨天/前天」都走这里。 */
function shanghaiShift(n) {
  const anchor = Date.parse(shanghaiToday() + 'T12:00:00+08:00');
  return new Date(anchor + n * 86400000).toLocaleDateString('en-CA', { timeZone: TZ });
}

module.exports = { shanghaiDay, shanghaiToday, shanghaiHhmm, shanghaiMidnight, shanghaiShift, TZ };
