// 日期的通用小工具（原来散在库存、费用、采购台账几个模块里；v0.7.22 代码整理时合到这里）。
// 门店的日期、钟点按门店时区（APP_TIMEZONE，config.timezone）算，不按服务器进程的时区（docs/CONVENTIONS.md 第 7 节，店主 2026-12-15）：
// 进程时区随部署的机器、容器变（CI 与不少云主机是 UTC），getHours() 取到的钟点、toISOString().slice(0, 10) 取到的日子在北京时间 0–8 点会差出一天。
// 手里有 deps 的传 deps.config.timezone；深处的校验、提示拿不到 deps 的用 storeTimeZone()（buildApp 按 config 设好）。

// 不从 ../config 引：config 带着 package.json，浏览器用例（经 seed）引到这里时 Playwright 载不进（PR #633 草稿快检）
import { businessDateOf, clockTextOf, DEFAULT_STORE_TIMEZONE, ISO_DATE, isValidTimeZone } from '@shared/business-date';
import { badRequest } from './errors';

/**
 * 门店时区（APP_TIMEZONE，不写为 Asia/Shanghai）：门店的日期、钟点、营业日都按它算（docs/CONVENTIONS.md 第 7 节）。
 * 写错的名字启动时就拦下，不等到营业中第一次算日子才报错（Intl 认不得的时区会抛 RangeError）；写 UTC 偏移的用 Etc/GMT-8 这种写法（符号相反）。
 */
export function loadTimeZone(raw: string | undefined): string {
  const tz = raw?.trim() || DEFAULT_STORE_TIMEZONE;
  if (!isValidTimeZone(tz)) throw new Error(`APP_TIMEZONE「${tz}」不是认得的时区名，写成 Asia/Shanghai 这样（UTC+8 也可以写 Etc/GMT-8，符号相反）`);
  return tz;
}

let storeZone: string | null = null;

/** 应用启动时（buildApp）按 config.timezone 设一次门店时区 */
export function setStoreTimeZone(timeZone: string): void {
  storeZone = timeZone;
}

/** 门店时区：buildApp 设过的；命令行、脚本里没设过的按 APP_TIMEZONE（不写为上海） */
export function storeTimeZone(): string {
  storeZone ??= loadTimeZone(process.env.APP_TIMEZONE);
  return storeZone;
}

/** 门店时区的自然日（库存与采购按自然日统计，不沿用会员营业日切换规则） */
export const todayIn = (timeZone: string) => businessDateOf(new Date(), timeZone, 0);

/** 某个时刻在门店时区是哪一天 */
export const dateIn = (at: string | Date, timeZone: string) => businessDateOf(new Date(at), timeZone, 0);

/** 门店时区现在几点（HH:MM，24 小时制；8.0.1 需求单的每日截单用） */
export const clockIn = (timeZone: string, at: Date = new Date()): string => clockTextOf(at, timeZone);

/** 两个日期（YYYY-MM-DD）相差几天（不含起点：同一天为 0） */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** 查询的日期区间：格式对、开始不晚于结束、一次最多查 366 天 */
export function checkDateRange(from: string, to: string) {
  if (!ISO_DATE.test(from) || !ISO_DATE.test(to) || from > to) throw badRequest('开始日期不能晚于结束日期');
  if (daysBetween(from, to) > 366) throw badRequest('一次最多查 366 天');
}
