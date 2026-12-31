// 页面上的「今天」「现在几点」按门店系统的钟、门店的时区算（docs/CONVENTIONS.md 第 7 节，店主 2026-12-15）。
// 门店里的终端、平板、收银机，时钟常常不准（饭堂门口终端慢了几分钟，饭卡码一个都刷不上），时区也可能没设成上海：
//   · 钟：serverNowMs()（lib/serverClock：接口回复带 serverTime 时记下时差），不用 Date.now()；
//   · 时区：displayTimeZone()（lib/utils：登录后是会话里的门店时区），不用 getHours / getDate 这些按设备时区的写法；
//   · 今天：storeToday()，不用 new Date().toISOString().slice(0, 10)（那是 UTC 的日子，北京时间 0–8 点是昨天）。
// 只在本机算间隔（两次之间隔多久、去重、防抖）的照旧用 Date.now() / performance.now()。

import { calendarDateOf, stampTextOf, zonedParts, zonedTime, type Instant, type ZonedParts } from '@shared/business-date';
import { shiftDate } from '@shared/labels';
import { serverNowMs } from './serverClock';
import { displayTimeZone } from './utils';

/** 门店的今天（YYYY-MM-DD，零点切换的自然日；按营业日的另用会话里的营业日） */
export const storeToday = (): string => calendarDateOf(serverNowMs(), displayTimeZone());

/** 某一刻（不写为门店系统的现在）在门店时区里的年月日时分秒、星期 */
export const storeParts = (at: Instant = serverNowMs()): ZonedParts => zonedParts(at, displayTimeZone());

/** 某一刻在门店时区里是当天第几分钟（0–1439） */
export const storeMinuteOfDay = (at: Instant = serverNowMs()): number => {
  const p = storeParts(at);
  return p.hour * 60 + p.minute;
};

/** 门店时区里某天（YYYY-MM-DD）某时某分是哪一刻 */
export const storeTimeAt = (date: string, hour: number, minute: number): Date => zonedTime(date, hour, minute, displayTimeZone());

/**
 * 预约填的「营业日 + 几点」是哪一刻（ISO）：营业跨零点的（打烊时间不晚于开门时间），早于开门时间的算第二天凌晨。
 * 原来各页用 new Date(`${日子}T${几点}:00`)，按这台电脑的时区算，电脑时区不对预约就差几个钟头（2026-12-31 试营业前排查）
 */
export function bookingStartsAt(day: string, time: string, openTime: string, closeTime: string): string {
  const [hour, minute] = time.split(':').map(Number);
  return storeTimeAt(closeTime <= openTime && time < openTime ? shiftDate(day, 1) : day, hour!, minute!).toISOString();
}

/** datetime-local 输入框的取值（门店时区的「YYYY-MM-DDTHH:MM」）：代替按设备时区拼的 getFullYear()…getMinutes() */
export const storeWallValue = (at: Instant = serverNowMs()): string => stampTextOf(at, displayTimeZone()).replace(' ', 'T');

/** datetime-local 输入框的值（门店时区的「YYYY-MM-DDTHH:MM」，可带「:SS」）→ 哪一刻；格式不对为 null。代替 new Date(值)（按设备时区）与写死的 `${值}+08:00` */
export function parseStoreWall(value: string): Date | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!m) return null;
  const at = storeTimeAt(m[1]!, Number(m[2]), Number(m[3]));
  return new Date(at.getTime() + Number(m[4] ?? 0) * 1000);
}
