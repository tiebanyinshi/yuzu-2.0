// 新版客诉台账（src/client/features/frontline/complaintDeskModel.ts，需求方 2026-12-01）：营业日范围、自选起止、状态字眼、超时、筛、认牌号、谁能做什么。
// 秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import type { ComplaintRow } from '../src/shared/frontdesk-v8223';
import {
  complaintAccess,
  complaintSwipePaused,
  emptyText,
  filterRows,
  lateBy,
  ledgerStats,
  looksLikeScan,
  parseDay,
  parseRange,
  presetRange,
  rangeText,
  resolveTagInput,
  statusOf,
  whenText,
} from '../src/client/features/frontline/complaintDeskModel';

const TODAY = '2026-12-01';
const NOW = Date.parse('2026-12-01T08:00:00Z');
const row = (over: Partial<ComplaintRow> = {}): ComplaintRow => ({
  remarkId: 1,
  storeName: '一店',
  businessDate: TODAY,
  tag: '客诉',
  note: '包厢空调太冷',
  scope: 'single',
  tagCode: 'A7788',
  visitNo: 'V1',
  visitId: 9,
  guest: '散客',
  createdByName: '收银 演示',
  createdAt: '2026-12-01T07:50:00Z',
  removed: false,
  resolved: null,
  ...over,
});

describe('营业日范围', () => {
  it('预设：今天、近 7 天、近 30 天都到今天为止', () => {
    expect(presetRange('today', TODAY)).toEqual({ from: TODAY, to: TODAY });
    expect(presetRange('7', TODAY)).toEqual({ from: '2026-11-25', to: TODAY });
    expect(presetRange('30', TODAY)).toEqual({ from: '2026-11-02', to: TODAY });
  });
  it('自选：月-日、带年份、斜杠都认；没写年份比今天晚的算去年', () => {
    expect(parseDay('11-01', TODAY)).toBe('2026-11-01');
    expect(parseDay('2026-11-1', TODAY)).toBe('2026-11-01');
    expect(parseDay('11/30', TODAY)).toBe('2026-11-30');
    expect(parseDay('12-25', TODAY)).toBe('2025-12-25');
    expect(parseDay('11-31', TODAY)).toBeNull();
    expect(parseDay('abc', TODAY)).toBeNull();
  });
  it('自选起止：一个就是那一天；报看不懂、开始晚于结束、晚于今天、超过 366 天', () => {
    expect(parseRange('11-01 11-30', TODAY)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(parseRange('１１－０１ 到 １１－３０', TODAY)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(parseRange('11-29', TODAY)).toEqual({ from: '2026-11-29', to: '2026-11-29' });
    expect(parseRange('11-31 11-30', TODAY)).toEqual({ error: '日期看不懂，写成 11-01 这样' });
    expect(parseRange('11-30 11-29', TODAY)).toEqual({ error: '开始日期不能晚于结束日期' });
    expect(parseRange('2026-11-30 2026-12-02', TODAY)).toEqual({ error: '结束日期不能晚于今天（12-01）' });
    expect(parseRange('2025-01-01 2026-11-30', TODAY)).toEqual({ error: '一次最多查 366 天' });
    expect(parseRange('', TODAY)).toHaveProperty('error');
  });
  it('范围写成一句', () => {
    expect(rangeText({ from: TODAY, to: TODAY }, TODAY)).toBe('今天');
    expect(rangeText({ from: '2026-11-25', to: TODAY }, TODAY)).toBe('11-25 到 今天');
    expect(rangeText({ from: '2026-11-29', to: '2026-11-30' }, TODAY)).toBe('11-29 到 11-30');
    // 不在今年的带年份（审稿：自选 2025-01-01 原来写成「01-01」）
    expect(rangeText({ from: '2025-01-01', to: '2025-01-01' }, TODAY)).toBe('2025-01-01');
    expect(rangeText({ from: '2025-12-25', to: '2026-01-02' }, TODAY)).toBe('2025-12-25 到 01-02');
  });
  it('空表那一句：日期和「没有」隔开', () => {
    expect(emptyText({ from: TODAY, to: TODAY }, TODAY, 'open')).toBe('今天没有没处理的；按 F2 登记');
    expect(emptyText({ from: '2025-01-01', to: '2025-01-01' }, TODAY, 'open')).toBe('营业日 2025-01-01 没有没处理的；按 F2 登记');
    expect(emptyText({ from: '2026-11-25', to: TODAY }, TODAY, 'resolved')).toBe('营业日 11-25 到 今天 没有已处理的；按 F2 登记');
    expect(emptyText({ from: '2026-11-25', to: TODAY }, TODAY, 'all')).toBe('营业日 11-25 到 今天 没有登记过的；按 F2 登记');
  });
});

describe('状态与超时（需求方第 2、8 条）', () => {
  it('客诉「待处理」、特殊关照「已知悉」；处理了「已处理」，撤下「已撤下」', () => {
    expect(statusOf(row(), NOW)).toMatchObject({ text: '待处理', late: false });
    expect(statusOf(row({ tag: '特殊关照', createdAt: '2026-11-30T01:00:00Z' }), NOW)).toMatchObject({ text: '已知悉', late: false });
    expect(statusOf(row({ resolved: { note: '已道歉', byName: '值班', at: '2026-12-01T07:55:00Z' } }), NOW).text).toBe('已处理');
    expect(statusOf(row({ removed: true }), NOW).text).toBe('已撤下');
  });
  it('客诉 30 分钟没处理标红，写超时多少；两小时以上写小时', () => {
    expect(lateBy(row({ createdAt: '2026-12-01T07:30:00Z' }), NOW)).toBeNull();
    expect(statusOf(row({ createdAt: '2026-12-01T07:10:00Z' }), NOW)).toMatchObject({ text: '超时 20 分钟没处理', late: true, tone: 'clay' });
    expect(statusOf(row({ createdAt: '2026-11-30T08:00:00Z' }), NOW).text).toBe('超时 23 小时没处理');
    // 特殊关照不计时
    expect(lateBy(row({ tag: '特殊关照', createdAt: '2026-11-30T08:00:00Z' }), NOW)).toBeNull();
  });
  it('统计：客诉待处理、超时、关照没标（撤下、处理了的不算）', () => {
    const rows = [
      row(),
      row({ remarkId: 2, createdAt: '2026-12-01T06:00:00Z' }),
      row({ remarkId: 3, tag: '特殊关照' }),
      row({ remarkId: 4, removed: true }),
      row({ remarkId: 5, resolved: { note: 'x', byName: 'y', at: TODAY } }),
    ];
    expect(ledgerStats(rows, NOW)).toEqual({ waiting: 2, late: 1, care: 1 });
  });
  it('时间：按登记那一刻的日子（门店时区）：今天只写几点，昨天写「昨天」，更早写月-日，不在今年带年份', () => {
    const TZ = 'Asia/Shanghai';
    expect(whenText(row({ createdAt: '2026-12-01T07:50:00Z' }), '15:50', TZ, NOW)).toBe('15:50');
    expect(whenText(row({ createdAt: '2026-11-30T13:30:00Z' }), '21:30', TZ, NOW)).toBe('昨天 21:30');
    expect(whenText(row({ createdAt: '2026-11-28T11:12:00Z' }), '19:12', TZ, NOW)).toBe('11-28 19:12');
    expect(whenText(row({ createdAt: '2025-12-28T11:12:00Z' }), '19:12', TZ, NOW)).toBe('2025-12-28 19:12');
    // 过夜的客人：来访的营业日是昨天，今天记的照样只写几点（审稿第 4 条）
    expect(whenText(row({ businessDate: '2026-11-30', createdAt: '2026-12-01T07:50:00Z' }), '15:50', TZ, NOW)).toBe('15:50');
    // 门店时区的午夜：UTC 还是昨天，上海已经是今天
    expect(whenText(row({ createdAt: '2026-11-30T16:30:00Z' }), '00:30', TZ, NOW)).toBe('00:30');
  });
});

describe('输入框筛、认牌号、刷卡', () => {
  it('筛手牌、类型、内容、登记的人，不分大小写和全角', () => {
    const rows = [row(), row({ remarkId: 2, tagCode: 'A6610', tag: '特殊关照', note: '腰不好' })];
    expect(filterRows(rows, 'a7788').map((r) => r.remarkId)).toEqual([1]);
    expect(filterRows(rows, '关照').map((r) => r.remarkId)).toEqual([2]);
    expect(filterRows(rows, 'Ａ６６１０').map((r) => r.remarkId)).toEqual([2]);
    expect(filterRows(rows, '')).toHaveLength(2);
  });
  it('牌号：完整的直接用；只敲数字按已知的牌认，对上好几张要敲完整的', () => {
    expect(resolveTagInput('a8061', [])).toEqual({ code: 'A8061' });
    expect(resolveTagInput('8061', ['A8061', 'A8062'])).toEqual({ code: 'A8061' });
    expect(resolveTagInput('8061', ['A8061', 'B8061'])).toEqual({ ambiguous: ['A8061', 'B8061'] });
    expect(resolveTagInput('9999', ['A8061'])).toBeNull();
    expect(resolveTagInput('嫌水温低', ['A8061'])).toBeNull();
  });
  it('内容像刷到的卡号（牌号、芯片号）的拦下；正常的话不拦', () => {
    expect(looksLikeScan('A8061')).toBe(true);
    expect(looksLikeScan('E2EC60001')).toBe(true);
    expect(looksLikeScan('嫌水温低，已道歉')).toBe(false);
    expect(looksLikeScan('客人已离店')).toBe(false);
  });
  it('问的不是手牌时刷卡的提示', () => {
    expect(complaintSwipePaused('登记 · 3/3 内容')).toContain('正在「登记 · 3/3 内容」这一步，刷卡没有读');
  });
});

describe('谁能做什么（需求方第 1 条）', () => {
  const of = (perms: string[]) => complaintAccess((p) => perms.includes(p));
  it('值班经理（有客诉台账）：看、处理、打印、登记都行', () => {
    expect(of(['frontdesk.complaints', 'frontdesk.read', 'frontdesk.operate'])).toEqual({ see: true, handle: true, print: true, register: true, enter: true });
  });
  it('收银员（没有客诉台账）：能进来登记，看台账、处理要主线补权限以前不行', () => {
    expect(of(['frontdesk.read', 'frontdesk.checkout'])).toEqual({ see: false, handle: false, print: false, register: true, enter: true });
  });
  it('都没有：进不来', () => {
    expect(of(['frontdesk.read']).enter).toBe(false);
  });
});
