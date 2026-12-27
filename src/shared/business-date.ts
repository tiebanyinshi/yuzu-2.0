// 营业日口径（待确认）：营业日在每天 startHour 点切换。
// 例如 startHour = 6 时，10月26日凌晨 02:00 的业务仍记入 10月25日 营业日。
//
// 时间与时区（docs/CONVENTIONS.md 第 7 节，店主 2026-12-15）：门店的日期、钟点一律按门店时区算，时区显式传进来
// （服务端 config.timezone，页面 lib/storeTime 的 displayTimeZone()），不按服务器进程、设备自己的时区
// （getHours / setHours / toISOString().slice(0, 10) 当今天 / 写死 +08:00 这些写法 npm run check:code 会拦）。

import { shiftDate } from './labels';

/** 门店时区的缺省值（APP_TIMEZONE 没写时）。全仓库只在这里写这个名字（npm run check:code 查）：服务端用 config.timezone，页面用 displayTimeZone() */
export const DEFAULT_STORE_TIMEZONE = 'Asia/Shanghai';

/**
 * 是不是认得的时区名（IANA 名，例如 Asia/Shanghai、Etc/GMT-8；写错的 Intl 会抛 RangeError）。
 * 「+08:00」这种光写偏移的不收：浏览器、Node 认，数据库的 AT TIME ZONE 却按 POSIX 当成西八区，两边差 16 小时
 */
export function isValidTimeZone(timeZone: string): boolean {
  if (!/^[A-Za-z][A-Za-z_]*(?:\/[A-Za-z0-9_+-]+)*$/.test(timeZone)) return false;
  try {
    formatterFor(timeZone, 'YYYY-MM-DD');
    return true;
  } catch {
    return false;
  }
}

/** 一个时刻：Date、毫秒数、接口给的 ISO 字符串都行 */
export type Instant = Date | number | string;
const toDate = (at: Instant): Date => (at instanceof Date ? at : new Date(at));

const YMD = { year: 'numeric', month: '2-digit', day: '2-digit' } as const;
const YMD_SHORT = { year: 'numeric', month: 'numeric', day: 'numeric' } as const;
// h23：零点写 00。hour12: false 在旧的 Chrome 上把零点写成 24
const HM = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;
const HMS = { ...HM, second: '2-digit' } as const;

/**
 * 全店用到的时刻样式，名字就是写出来的样子。要新样式在这里加一条，不在用的地方自己传 Intl 选项。
 * 横线的用 sv-SE：日期就是 YYYY-MM-DD，和钟点之间只隔一个空格（en-CA 会多一个逗号）。
 */
const STYLES = {
  'YYYY-MM-DD': ['sv-SE', YMD],
  'HH:mm': ['zh-CN', HM],
  'YYYY-MM-DD HH:mm': ['sv-SE', { ...YMD, ...HM }],
  /** 对账文件、打印任务、备份文件名 */
  'YYYY-MM-DD HH:mm:ss': ['sv-SE', { ...YMD, ...HMS }],
  'YYYY/MM/DD HH:mm:ss': ['zh-CN', { ...YMD, ...HMS }],
  'YYYY/MM/DD HH:mm': ['zh-CN', { ...YMD, ...HM }],
  'YYYY/MM/DD': ['zh-CN', YMD],
  /** 导出的表 */
  'YYYY/M/D HH:mm:ss': ['zh-CN', { ...YMD_SHORT, ...HMS }],
  'YYYY/M/D HH:mm': ['zh-CN', { ...YMD_SHORT, ...HM }],
  'MM/DD HH:mm': ['zh-CN', { month: '2-digit', day: '2-digit', ...HM }],
  /** 页面上近期的时刻 */
  'M/D HH:mm': ['zh-CN', { month: 'numeric', day: 'numeric', ...HM }],
  'M/D': ['zh-CN', { month: 'numeric', day: 'numeric' }],
  M月D日星期X: ['zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }],
  'HH:mm:ss': ['zh-CN', HMS],
  /** zonedParts 拆成数字用的 */
  parts: ['en-US', { ...YMD, ...HMS, weekday: 'short' }],
} satisfies Record<string, [locale: string, options: Intl.DateTimeFormatOptions]>;

/** zonedText 能写的样式；日子、几点几分、日子加几点几分各有自己的函数（calendarDateOf、clockTextOf、stampTextOf） */
export type ZonedStyle = Exclude<keyof typeof STYLES, 'YYYY-MM-DD' | 'HH:mm' | 'YYYY-MM-DD HH:mm' | 'parts'>;

const formatters = new Map<string, Intl.DateTimeFormat>();

/**
 * 某个时区、某种样式的 Intl 对象，建好了一直用。全仓库只有这里新建（npm run check:code 查）：
 * 新建一个要 50 微秒，用现成的不到 1 微秒；几千行的导出逐行新建会占住整个门店系统几百毫秒。
 */
function formatterFor(timeZone: string, style: keyof typeof STYLES): Intl.DateTimeFormat {
  const key = `${timeZone} ${style}`;
  let f = formatters.get(key);
  if (!f) {
    const [locale, options] = STYLES[style];
    f = new Intl.DateTimeFormat(locale, { ...options, timeZone });
    formatters.set(key, f);
  }
  return f;
}

/** 门店时区里这一刻按样式写成文字：zonedText(时刻, 时区, 'YYYY/M/D HH:mm:ss') → 2026/12/7 14:05:33 */
export const zonedText = (at: Instant, timeZone: string, style: ZonedStyle): string => formatterFor(timeZone, style).format(toDate(at));

/** 门店时区里这一刻是哪天（YYYY-MM-DD，零点切换的自然日；按营业日算的用 businessDateOf）。「今天」= calendarDateOf(现在, 时区)，不用 toISOString().slice(0, 10)（那是 UTC 的日子，北京时间 0–8 点会是昨天） */
export const calendarDateOf = (at: Instant, timeZone: string): string => formatterFor(timeZone, 'YYYY-MM-DD').format(toDate(at));

/** 门店时区里这一刻的钟点「HH:MM」 */
export const clockTextOf = (at: Instant, timeZone: string): string => formatterFor(timeZone, 'HH:mm').format(toDate(at));

/** 门店时区里这一刻的日子加钟点「YYYY-MM-DD HH:MM」（小票、打印页要带年份） */
export const stampTextOf = (at: Instant, timeZone: string): string => formatterFor(timeZone, 'YYYY-MM-DD HH:mm').format(toDate(at));

export function businessDateOf(at: Date, timeZone: string, startHour: number): string {
  return calendarDateOf(at.getTime() - startHour * 3_600_000, timeZone);
}

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 营业时间（店主 #4，待确认）：每天 open 开门、close 打烊（HH:MM，门店时区）；close 不晚于 open 表示营业到次日。
 * null 为全天 24 小时营业。营业时间只用于显示与提醒，不拦业务；营业日仍按切换时间计算。
 */
export interface BusinessHours {
  open: string;
  close: string;
}

export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 门店时区里，这一刻是当天的第几分钟（0–1439） */
export function minuteOfDay(at: Date, timeZone: string): number {
  const p = zonedParts(at, timeZone);
  return p.hour * 60 + p.minute;
}

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** 这一分钟是否在营业时间内（含开门那一分钟，不含打烊那一分钟） */
export function isOpenAt(minute: number, hours: BusinessHours | null): boolean {
  if (!hours) return true;
  const open = toMinutes(hours.open);
  const close = toMinutes(hours.close);
  return open < close ? minute >= open && minute < close : minute >= open || minute < close;
}

/** 「10:00–次日 02:00」「全天 24 小时营业」 */
export function describeBusinessHours(hours: BusinessHours | null): string {
  if (!hours) return '全天 24 小时营业';
  const overnight = toMinutes(hours.close) <= toMinutes(hours.open);
  return `${hours.open}–${overnight ? '次日 ' : ''}${hours.close}`;
}

/** 门店时区在某一刻相对 UTC 的偏移（毫秒） */
function zoneOffsetMs(at: Date, timeZone: string): number {
  const p = zonedParts(at, timeZone);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wall - Math.floor(at.getTime() / 1000) * 1000;
}

/** 某个营业日开始的时刻（门店时区当天 startHour 点），例如 2026-11-27 → 2026-11-27 06:00（北京时间） */
export function businessDayStart(date: string, timeZone: string, startHour: number): Date {
  return zonedTime(date, startHour, 0, timeZone);
}

/** 门店时区里某一刻的年、月（1–12）、日、时（0–23）、分、秒、星期（0 = 星期日） */
export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** 门店时区里这一刻的年月日时分秒与星期（代替 getFullYear / getMonth / getDate / getHours / getMinutes / getDay，那几个按进程或设备的时区） */
export function zonedParts(at: Instant, timeZone: string): ZonedParts {
  const p = Object.fromEntries(
    formatterFor(timeZone, 'parts')
      .formatToParts(toDate(at))
      .map((x) => [x.type, x.value]),
  );
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour),
    minute: Number(p.minute),
    second: Number(p.second),
    weekday: WEEKDAYS.indexOf(p.weekday ?? ''),
  };
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** 门店时区在这一刻相对 UTC 的偏移，写成「+08:00」（显示、拼 ISO 时刻用；不写死 +08:00） */
export function offsetTextOf(at: Instant, timeZone: string): string {
  const min = Math.round(zoneOffsetMs(toDate(at), timeZone) / 60_000);
  const abs = Math.abs(min);
  return `${min < 0 ? '-' : '+'}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

/** 门店时区里某天（YYYY-MM-DD）某时某分是哪一刻：zonedTime('2026-12-15', 7, 30, 时区)。代替 setHours / setDate */
export function zonedTime(date: string, hour: number, minute: number, timeZone: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const wall = Date.UTC(y, m - 1, d, hour, minute);
  const first = wall - zoneOffsetMs(new Date(wall), timeZone);
  // 夏令时切换附近按换算后的时刻再校正一次（中国无夏令时，这里只为通用）
  return new Date(wall - zoneOffsetMs(new Date(first), timeZone));
}

/**
 * 赠金到期时刻（店主 #2，口径待确认）：有效期 N 天 = 从充值的营业日算起共 N 个营业日可用，
 * 第 N + 1 个营业日开始时作废。例如营业日 10-28 充值、有效 30 天：可用到 11-26，11-27 营业日开始（06:00）作废。
 */
export function bonusExpiryAt(at: Date, validDays: number, timeZone: string, startHour: number): Date {
  return businessDayStart(shiftDate(businessDateOf(at, timeZone, startHour), validDays), timeZone, startHour);
}

/** 最后一个可用的营业日 → 到期时刻（下一个营业日开始时）；期初导入旧系统的赠金到期日时用，与 lastUsableDate 互逆 */
export function expiryAfterLastUsableDate(date: string, timeZone: string, startHour: number): Date {
  return businessDayStart(shiftDate(date, 1), timeZone, startHour);
}

/** 到期时刻 → 最后一个可用的营业日 */
export function lastUsableDate(expiresAt: Date | string, timeZone: string, startHour: number): string {
  return businessDateOf(new Date(new Date(expiresAt).getTime() - 1), timeZone, startHour);
}
