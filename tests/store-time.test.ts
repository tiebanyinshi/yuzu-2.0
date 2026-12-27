// 门店的日期、钟点按门店时区与门店系统的钟（店主 2026-12-15「饭卡码一个都刷不上」之后，docs/CONVENTIONS.md 第 7 节；skill yuzu-time）：
// 用例进程固定在 UTC（tests/app-only-env.ts），门店时区（上海）与进程时区不同，按进程时区算的写法在这里会算错。
import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { calendarDateOf, clockTextOf, DEFAULT_STORE_TIMEZONE, isValidTimeZone, offsetTextOf, zonedParts, zonedTime } from '../src/shared/business-date';
import { loadTimeZone } from '../src/server/lib/dates';
import { clockSkewText, localClockSkewMs, noteServerTime } from '../src/client/lib/serverClock';
import { parseStoreWall, storeMinuteOfDay, storeToday, storeWallValue } from '../src/client/lib/storeTime';
import { displayTimeZone, formatClock, formatDate, formatDateTime, formatFullDateTime, formatRecent, formatTime, setDisplayTimeZone } from '../src/client/lib/utils';
import { TEST_PROCESS_TZ } from './app-only-env';

const SH = 'Asia/Shanghai';
// 2026-12-15 01:30 北京时间 = 2026-12-14 17:30 UTC：UTC 的日子还是 14 号
const EARLY = Date.parse('2026-12-14T17:30:00Z');

describe('用例进程的时区', () => {
  it('固定在 UTC（两份 vitest 配置加载时设好，分出去的进程都继承），和 CI 一样', () => {
    expect(TEST_PROCESS_TZ).toBe('UTC');
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('UTC');
    expect(new Date(EARLY).getTimezoneOffset()).toBe(0);
  });
});

describe('门店时区的日子与钟点（@shared/business-date）', () => {
  test('跨日、跨年和默认时区', async ({ step }) => {
    await step('北京时间凌晨 1 点半：门店是 15 号，UTC 的日子是 14 号', () => {
      expect(calendarDateOf(EARLY, SH)).toBe('2026-12-15');
      expect(new Date(EARLY).toISOString().slice(0, 10)).toBe('2026-12-14');
      expect(clockTextOf(EARLY, SH)).toBe('01:30');
      expect(zonedParts(EARLY, SH)).toEqual({ year: 2026, month: 12, day: 15, hour: 1, minute: 30, second: 0, weekday: 2 });
    });
    await step('门店时区里某天几点是哪一刻；跨年、别的时区照算', () => {
      expect(zonedTime('2026-12-15', 7, 30, SH).toISOString()).toBe('2026-12-14T23:30:00.000Z');
      expect(zonedTime('2027-01-01', 0, 0, SH).toISOString()).toBe('2026-12-31T16:00:00.000Z');
      expect(zonedTime('2026-12-15', 7, 30, 'Etc/GMT+5').toISOString()).toBe('2026-12-15T12:30:00.000Z');
      expect(offsetTextOf(EARLY, SH)).toBe('+08:00');
      expect(offsetTextOf(EARLY, 'Etc/GMT+5')).toBe('-05:00');
    });
    await step('时区名认不认得；缺省是上海', () => {
      expect(DEFAULT_STORE_TIMEZONE).toBe(SH);
      expect(isValidTimeZone(SH)).toBe(true);
      expect(isValidTimeZone('Etc/GMT-8')).toBe(true);
      expect(isValidTimeZone('Asia/Shanghia')).toBe(false);
      expect(isValidTimeZone('')).toBe(false);
    });
  });
});

describe('APP_TIMEZONE（src/server/lib/dates.ts，config 启动时调用）', () => {
  it('不写为上海；写对的照用；写错的启动时就拦下，不等营业中第一次算日子才报错', () => {
    expect(loadTimeZone(undefined)).toBe(SH);
    expect(loadTimeZone('  ')).toBe(SH);
    expect(loadTimeZone('Etc/GMT-8')).toBe('Etc/GMT-8');
    expect(() => loadTimeZone('Beijing')).toThrow(/APP_TIMEZONE/);
    expect(() => loadTimeZone('+08:00')).toThrow(/Etc\/GMT-8/);
  });
});

describe('页面的门店时间（lib/storeTime、lib/serverClock）', () => {
  test('输入与当前日期采用门店系统的时间', async ({ step }) => {
    await step('按门店时区：输入框的「YYYY-MM-DDTHH:MM」来回换算，和这台设备的时区无关', () => {
      expect(displayTimeZone()).toBe(SH);
      expect(parseStoreWall('2026-12-15T01:30')?.toISOString()).toBe('2026-12-14T17:30:00.000Z');
      expect(parseStoreWall('2026-12-15T01:30:15')?.toISOString()).toBe('2026-12-14T17:30:15.000Z');
      expect(parseStoreWall('2026-12-15')).toBeNull();
      expect(storeWallValue(EARLY)).toBe('2026-12-15T01:30');
      expect(storeMinuteOfDay(EARLY)).toBe(90);
      // 登录后换成会话里的门店时区，跟着换
      setDisplayTimeZone('Etc/GMT+5');
      try {
        expect(storeWallValue(EARLY)).toBe('2026-12-14T12:30');
      } finally {
        setDisplayTimeZone(SH);
      }
    });
    await step('页面显示的钟点按门店时区：毫秒数、Date、接口给的字符串都一样，零点写 00（#649）', () => {
      const midnight = Date.parse('2026-12-14T16:00:05Z'); // 北京时间 15 号 00:00:05，UTC 还是 14 号
      expect(formatTime(EARLY)).toBe('01:30');
      expect(formatTime(new Date(EARLY))).toBe('01:30');
      expect(formatTime(new Date(EARLY).toISOString())).toBe('01:30');
      expect(formatDateTime(EARLY)).toBe('12/15 01:30');
      expect(formatDate(EARLY)).toBe('2026/12/15');
      const beforeMidnight = Date.parse('2026-12-14T15:59:00Z');
      expect(formatRecent(beforeMidnight, EARLY)).toBe('12/14 23:59');
      expect(formatRecent(midnight, EARLY)).toBe('00:00');
      expect(formatClock(midnight)).toBe('00:00:05');
      expect(formatFullDateTime(midnight)).toBe('2026/12/15 00:00:05');
      // 登录后换成会话里的门店时区，跟着换
      setDisplayTimeZone('Etc/GMT+5');
      try {
        expect(formatDateTime(EARLY)).toBe('12/14 12:30');
        expect(formatRecent(beforeMidnight, EARLY)).toBe('10:59');
        expect(formatClock(midnight)).toBe('11:00:05');
        expect(formatFullDateTime(midnight)).toBe('2026/12/14 11:00:05');
      } finally {
        setDisplayTimeZone(SH);
      }
    });
    await step('「今天」按门店系统的钟：本机慢了 3 分钟、门店已经过了零点，也算新的一天', () => {
      const realNow = Date.now;
      const local = Date.parse('2026-12-14T15:58:00Z'); // 本机：北京时间 23:58
      try {
        Date.now = () => local;
        noteServerTime('2026-12-14T16:01:00.000Z', local); // 门店系统：北京时间次日 00:01
        expect(storeToday()).toBe('2026-12-15');
        expect(localClockSkewMs()).toBe(-3 * 60_000);
        expect(clockSkewText(localClockSkewMs())).toBe('本机钟慢 3 分钟，已按门店系统时间');
        expect(clockSkewText(20_000)).toBeNull();
        expect(clockSkewText(null)).toBeNull();
        expect(clockSkewText(5 * 60_000)).toBe('本机钟快 5 分钟，已按门店系统时间');
      } finally {
        noteServerTime(new Date(realNow()).toISOString(), realNow());
        Date.now = realNow;
      }
    });
  });
});
