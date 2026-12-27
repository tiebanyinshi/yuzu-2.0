// 日期、钟点的显示样式（src/shared/business-date.ts 的 zonedText、calendarDateOf、clockTextOf、stampTextOf）：
// 每种样式在固定时刻、两个时区里的输出逐字钉住——导出的表、小票、对账文件、页面都靠它，换实现、升级运行环境都不能改出一个字。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { calendarDateOf, clockTextOf, minuteOfDay, stampTextOf, zonedParts, zonedText, type Instant, type ZonedStyle } from '../src/shared/business-date';
import { monthDayTime } from '../src/server/modules/bookings';

const SH = 'Asia/Shanghai';
/** 不是门店时区的一个（比 UTC 慢 5 小时，没有夏令时） */
const WEST = 'Etc/GMT+5';

const MOMENTS = [
  '2026-12-14T16:00:00Z', // 上海正好零点
  '2026-12-14T05:00:00Z', // 西五区正好零点
  '2026-12-31T15:59:59Z', // 上海跨年前一秒
  '2026-12-31T16:05:09Z', // 上海已是新年，西五区还在旧年
  '2027-01-02T01:03:04Z', // 月、日、时、分、秒都是个位数
];

type Expected = [shanghai: string[], west: string[]];

const STYLES: Record<ZonedStyle, Expected> = {
  'YYYY-MM-DD HH:mm:ss': [
    ['2026-12-15 00:00:00', '2026-12-14 13:00:00', '2026-12-31 23:59:59', '2027-01-01 00:05:09', '2027-01-02 09:03:04'],
    ['2026-12-14 11:00:00', '2026-12-14 00:00:00', '2026-12-31 10:59:59', '2026-12-31 11:05:09', '2027-01-01 20:03:04'],
  ],
  'YYYY/MM/DD HH:mm:ss': [
    ['2026/12/15 00:00:00', '2026/12/14 13:00:00', '2026/12/31 23:59:59', '2027/01/01 00:05:09', '2027/01/02 09:03:04'],
    ['2026/12/14 11:00:00', '2026/12/14 00:00:00', '2026/12/31 10:59:59', '2026/12/31 11:05:09', '2027/01/01 20:03:04'],
  ],
  'YYYY/MM/DD HH:mm': [
    ['2026/12/15 00:00', '2026/12/14 13:00', '2026/12/31 23:59', '2027/01/01 00:05', '2027/01/02 09:03'],
    ['2026/12/14 11:00', '2026/12/14 00:00', '2026/12/31 10:59', '2026/12/31 11:05', '2027/01/01 20:03'],
  ],
  'YYYY/MM/DD': [
    ['2026/12/15', '2026/12/14', '2026/12/31', '2027/01/01', '2027/01/02'],
    ['2026/12/14', '2026/12/14', '2026/12/31', '2026/12/31', '2027/01/01'],
  ],
  'YYYY/M/D HH:mm:ss': [
    ['2026/12/15 00:00:00', '2026/12/14 13:00:00', '2026/12/31 23:59:59', '2027/1/1 00:05:09', '2027/1/2 09:03:04'],
    ['2026/12/14 11:00:00', '2026/12/14 00:00:00', '2026/12/31 10:59:59', '2026/12/31 11:05:09', '2027/1/1 20:03:04'],
  ],
  'YYYY/M/D HH:mm': [
    ['2026/12/15 00:00', '2026/12/14 13:00', '2026/12/31 23:59', '2027/1/1 00:05', '2027/1/2 09:03'],
    ['2026/12/14 11:00', '2026/12/14 00:00', '2026/12/31 10:59', '2026/12/31 11:05', '2027/1/1 20:03'],
  ],
  'MM/DD HH:mm': [
    ['12/15 00:00', '12/14 13:00', '12/31 23:59', '01/01 00:05', '01/02 09:03'],
    ['12/14 11:00', '12/14 00:00', '12/31 10:59', '12/31 11:05', '01/01 20:03'],
  ],
  'M/D HH:mm': [
    ['12/15 00:00', '12/14 13:00', '12/31 23:59', '1/1 00:05', '1/2 09:03'],
    ['12/14 11:00', '12/14 00:00', '12/31 10:59', '12/31 11:05', '1/1 20:03'],
  ],
  'M/D': [
    ['12/15', '12/14', '12/31', '1/1', '1/2'],
    ['12/14', '12/14', '12/31', '12/31', '1/1'],
  ],
  M月D日星期X: [
    ['12月15日星期二', '12月14日星期一', '12月31日星期四', '1月1日星期五', '1月2日星期六'],
    ['12月14日星期一', '12月14日星期一', '12月31日星期四', '12月31日星期四', '1月1日星期五'],
  ],
  'HH:mm:ss': [
    ['00:00:00', '13:00:00', '23:59:59', '00:05:09', '09:03:04'],
    ['11:00:00', '00:00:00', '10:59:59', '11:05:09', '20:03:04'],
  ],
};

/** 有专门函数的几种 */
const NAMED: [name: string, text: (at: Instant, timeZone: string) => string, expected: Expected][] = [
  [
    '日子 calendarDateOf',
    calendarDateOf,
    [
      ['2026-12-15', '2026-12-14', '2026-12-31', '2027-01-01', '2027-01-02'],
      ['2026-12-14', '2026-12-14', '2026-12-31', '2026-12-31', '2027-01-01'],
    ],
  ],
  [
    '几点几分 clockTextOf',
    clockTextOf,
    [
      ['00:00', '13:00', '23:59', '00:05', '09:03'],
      ['11:00', '00:00', '10:59', '11:05', '20:03'],
    ],
  ],
  [
    '日子加几点几分 stampTextOf',
    stampTextOf,
    [
      ['2026-12-15 00:00', '2026-12-14 13:00', '2026-12-31 23:59', '2027-01-01 00:05', '2027-01-02 09:03'],
      ['2026-12-14 11:00', '2026-12-14 00:00', '2026-12-31 10:59', '2026-12-31 11:05', '2027-01-01 20:03'],
    ],
  ],
  [
    '提示里的月日钟点 monthDayTime',
    (at, timeZone) => monthDayTime(new Date(at), timeZone),
    [
      ['12月15日 00:00', '12月14日 13:00', '12月31日 23:59', '1月1日 00:05', '1月2日 09:03'],
      ['12月14日 11:00', '12月14日 00:00', '12月31日 10:59', '12月31日 11:05', '1月1日 20:03'],
    ],
  ],
];

const CASES = [
  ...Object.entries(STYLES).map(([style, expected]): (typeof NAMED)[number] => [`zonedText ${style}`, (at, timeZone) => zonedText(at, timeZone, style as ZonedStyle), expected]),
  ...NAMED,
];

describe('时刻按门店时区写成文字', () => {
  it.each(CASES)('%s', (_name, text, [shanghai, west]) => {
    expect(MOMENTS.map((at) => text(at, SH))).toEqual(shanghai);
    expect(MOMENTS.map((at) => text(at, WEST))).toEqual(west);
    // 接口给的字符串、毫秒数、Date 写出来一样
    expect(MOMENTS.map((at) => text(Date.parse(at), SH))).toEqual(shanghai);
    expect(MOMENTS.map((at) => text(new Date(at), SH))).toEqual(shanghai);
  });

  it('零点是 0 点，不是 24 点：当天第几分钟、年月日时分秒', () => {
    expect(minuteOfDay(new Date(MOMENTS[0]!), SH)).toBe(0);
    expect(minuteOfDay(new Date(MOMENTS[2]!), SH)).toBe(1439);
    expect(zonedParts(MOMENTS[3]!, SH)).toEqual({ year: 2027, month: 1, day: 1, hour: 0, minute: 5, second: 9, weekday: 5 });
  });

  it('时刻不对的直接报错，不写出「Invalid Date」这样的字', () => {
    expect(() => stampTextOf('不是时刻', SH)).toThrow(RangeError);
  });
});

describe('Intl 对象每个时区每种样式只建一次', () => {
  afterEach(() => vi.restoreAllMocks());

  it('几千行的导出逐行写时间，不逐行新建', () => {
    // 换一个别的用例没用过的时区，缓存里还没有它
    const zone = 'Etc/GMT-9';
    const built = vi.spyOn(Intl, 'DateTimeFormat');
    for (let i = 0; i < 1000; i += 1) {
      zonedText(i * 60_000, zone, 'YYYY/M/D HH:mm:ss');
      clockTextOf(i * 60_000, zone);
      zonedParts(i * 60_000, zone);
    }
    expect(built).toHaveBeenCalledTimes(3);
  });
});
