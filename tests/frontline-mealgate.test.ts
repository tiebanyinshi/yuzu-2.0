// 新版餐厅入口（src/client/features/frontline/mealGateDeskModel.ts，docs/FRONTLINE_MEALGATE.md）的纯逻辑：此刻哪一餐、下一餐几点、
// 这一位怎么收、为什么加不进这一组、这一餐的统计、作废时按明细编号在账单里找那一行餐费、读卡器什么时候不读。秒级，不连数据库。
// 认读卡器、去重、恢复框里的字是共用部件 deskCard.ts 的事（tests/frontline-deskcard.test.ts）。

import { describe, expect, it } from 'vitest';
import type { BillLine } from '../src/shared/frontdesk';
import type { TagCardFound } from '../src/shared/frontdesk-risk';
import { DEFAULT_DINING_RULES } from '../src/shared/dining';
import { DEFAULT_MEAL_PERIODS, type MealEntryPreview, type MealEntryRow } from '../src/shared/dining-meals';
import {
  chargeText,
  closedText,
  groupPaid,
  looksLikeScan,
  mealCardProblem,
  mealDoneText,
  mealLineOf,
  mealsLeft,
  mealSwipePaused,
  nextPeriod,
  periodAt,
  periodPriceText,
  periodStats,
  previewProblem,
  rejectText,
  sortEntries,
  todayTotal,
  toTagCode,
  voidedText,
} from '../src/client/features/frontline/mealGateDeskModel';

const hm = (iso: string) => iso.slice(11, 16);
const preview = (over: Partial<MealEntryPreview> = {}): MealEntryPreview => ({
  visitId: 7,
  tagCode: 'A8061',
  guest: '散客',
  checkedInAt: '2026-12-03T02:00:00.000Z',
  ticketName: '门票',
  period: { key: 'dinner', label: '晚餐', range: '17:00–21:00', price: 29900 },
  allowance: 2,
  used: 0,
  covers: true,
  cap: 1,
  capUsed: 0,
  entered: false,
  kind: 'included',
  awayLock: null,
  ...over,
});
const row = (over: Partial<MealEntryRow> = {}): MealEntryRow => ({
  id: 1,
  visitId: 7,
  lineId: 50,
  tagCode: 'A8061',
  guest: '散客',
  period: 'dinner',
  kind: 'paid',
  price: 29900,
  staffName: '演示迎宾',
  at: '2026-12-01T18:30:00.000Z',
  voided: false,
  ...over,
});
const line = (over: Partial<BillLine> = {}): BillLine =>
  ({
    id: 50,
    source: 'dining',
    itemId: null,
    tier: null,
    name: '晚餐自助',
    unitPrice: 29900,
    quantity: 1,
    amount: 29900,
    status: 'active',
    postKey: 'k-1',
    businessDate: '2026-12-01',
    postedById: 3,
    postedByName: '演示迎宾',
    postedAt: '2026-12-01T18:30:00.020Z',
    voidReason: null,
    voidedByName: null,
    voidedAt: null,
    backfill: null,
    technician: null,
    kitchen: null,
    sessionId: null,
    ...over,
  }) as BillLine;

describe('餐厅入口 · 餐段', () => {
  it('此刻的餐段照服务端（价钱 0 的段不供餐）；夜宵跨过午夜', () => {
    expect(periodAt(DEFAULT_MEAL_PERIODS, 18 * 60)?.key).toBe('dinner');
    expect(periodAt(DEFAULT_MEAL_PERIODS, 60)?.key).toBe('supper');
    expect(periodAt(DEFAULT_MEAL_PERIODS, 4 * 60)).toBeNull();
    expect(
      periodAt(
        DEFAULT_MEAL_PERIODS.map((p) => (p.key === 'dinner' ? { ...p, price: 0 } : p)),
        18 * 60,
      ),
    ).toBeNull();
  });
  it('不在供餐时间写下一餐几点开始；过了夜宵是明天的早餐', () => {
    expect(nextPeriod(DEFAULT_MEAL_PERIODS, 15 * 60)?.key).toBe('dinner');
    expect(nextPeriod(DEFAULT_MEAL_PERIODS, 4 * 60)?.key).toBe('breakfast');
    expect(closedText(DEFAULT_MEAL_PERIODS, 4 * 60)).toBe('现在不是供餐时间，下一餐 早餐 06:00 开始');
    expect(closedText([], 4 * 60)).toContain('没有设供餐的餐段');
  });
});

describe('餐厅入口 · 这一位怎么收、能不能加进这一组', () => {
  it('含餐写为什么含、折 0；照价写价钱和为什么（2026-12-10 含餐自助：早午夜宵不限顿数，晚餐每张票一顿）', () => {
    const lunch = { key: 'lunch' as const, label: '午餐', range: '11:00–14:30', price: 19900 };
    expect(chargeText(preview({ period: lunch, cap: null, used: 5 }))).toBe('含餐（票含午餐，吃几顿都含），折 0');
    expect(chargeText(preview())).toBe('含餐（这次能含 1 顿晚餐，这是第 1 顿），折 0');
    expect(chargeText(preview({ cap: 2, capUsed: 1 }))).toBe('含餐（这次能含 2 顿晚餐，这是第 2 顿），折 0');
    expect(chargeText(preview({ kind: 'paid', capUsed: 1 }))).toBe('照价 ¥299.00（含的 1 顿晚餐已用完）');
    expect(chargeText(preview({ kind: 'paid', covers: false, cap: 0 }))).toBe('照价 ¥299.00（票不含晚餐）');
    // 2026-12-04 收银需求 11：票种没设含餐的写明票种、去哪设（「全日自助餐」升级时没填含几餐）
    expect(chargeText(preview({ kind: 'paid', allowance: 0, ticketName: '全日自助餐' }))).toBe('照价 ¥299.00（票种「全日自助餐」没设含餐：后台「门票票种」里设 12 / 24 小时档含几餐）');
    expect(chargeText(preview({ kind: 'paid', allowance: 0, ticketName: null }))).toBe('照价 ¥299.00（票里不含餐）');
  });
  it('照价合计只算照价的', () => {
    expect(
      groupPaid([
        { code: 'A8061', preview: preview() },
        { code: 'A8062', preview: preview({ kind: 'paid', tagCode: 'A8062' }) },
      ]),
    ).toBe(29900);
  });
  it('已登记写几点谁登的；锁牌外出写锁到几点；不在供餐时间；能登的为 null', () => {
    expect(previewProblem(preview(), [], hm)).toBeNull();
    expect(previewProblem(preview({ entered: true }), [row()], hm)).toBe('手牌 A8061 今天的晚餐已经登记过了（18:30 · 演示迎宾），不再登记');
    // 8.3.47（入2）：锁牌外出由预览带着
    expect(previewProblem(preview({ awayLock: { lockUntil: '2026-12-01T20:00:00.000Z' } }), [], hm)).toContain('锁牌外出（锁到 20:00）');
    expect(previewProblem(preview({ awayLock: { lockUntil: null } }), [], hm)).toContain('锁牌外出（不限时）');
    expect(previewProblem(preview({ period: null, kind: null }), [], hm)).toContain('现在不是供餐时间');
  });
  it('1206-07：入口不再拦人；随门票结写清结账时按票算、折 0 不算照价合计（登记过的照旧写几点谁登的）；餐段那一行写含餐、随门票结折 0', () => {
    const p = preview({ kind: 'ticket' });
    expect(chargeText(p)).toBe('随门票结：先折 0，结账时按吃了哪几餐定票种');
    expect(previewProblem(p, [], hm)).toBeNull();
    expect(previewProblem({ ...p, entered: true }, [row()], hm)).toContain('已经登记过了');
    expect(mealDoneText('A8061', p, null)).toBe('A8061 随门票结');
    expect(groupPaid([{ code: 'A8061', preview: p }])).toBe(0);
    expect(periodPriceText({ price: 39900 })).toBe('含餐的、随门票结的折 0；别的 ¥399.00 / 位（票种单定了价的照票种的价）');
  });
  it('芯片号查到的牌：在店能用；空牌、停用、锁定写原因', () => {
    const f = (state: TagCardFound['state']): TagCardFound =>
      ({
        found: true,
        cardUid: 'E2EC70001',
        tag: { id: 1, code: 'A8061', zone: 'male', kind: 'normal', vipLevel: null, locked: state === 'locked', lockReason: '丢失', active: state !== 'inactive' },
        state,
        visit: null,
      }) as TagCardFound;
    expect(mealCardProblem(f('in_use'))).toBeNull();
    expect(mealCardProblem(f('free'))).toBe('手牌 A8061 现在没有在店的客人，不能登记进餐');
    expect(mealCardProblem(f('inactive'))).toContain('已停用');
    expect(mealCardProblem(f('locked'))).toContain('已锁定（丢失）');
  });
  it('登上以后那一句：含餐的晚餐写还剩几顿（按登记接口回的，不到 0），早午夜宵不限顿数不写；照价的写价钱；没拿到登记以后的不写还剩', () => {
    expect(mealDoneText('A8061', preview(), preview({ cap: 2, capUsed: 1 }))).toBe('A8061 含餐折 0（晚餐还剩 1 顿）');
    expect(mealDoneText('A8061', preview(), preview({ capUsed: 1 }))).toBe('A8061 含餐折 0（晚餐还剩 0 顿）');
    expect(mealsLeft({ cap: 1, capUsed: 3 })).toBe(0);
    expect(mealsLeft({ cap: null, capUsed: 0 })).toBeNull();
    const lunch = { key: 'lunch' as const, label: '午餐', range: '11:00–14:30', price: 19900 };
    expect(mealDoneText('A8061', preview({ period: lunch, cap: null }), preview({ period: lunch, cap: null, used: 3 }))).toBe('A8061 含餐折 0');
    expect(mealDoneText('A8061', preview({ kind: 'paid' }), preview({ kind: 'paid', used: 2 }))).toBe('A8061 照价 ¥299.00');
    expect(mealDoneText('A8061', preview(), null)).toBe('A8061 含餐折 0');
  });
  it('牌号认法、服务端原因加牌号', () => {
    expect(toTagCode(' a8061 ')).toBe('A8061');
    expect(toTagCode('zz?')).toBeNull();
    expect(rejectText('手牌 A8061 今天的晚餐已经登记过了', 'A8061')).toBe('手牌 A8061 今天的晚餐已经登记过了');
    expect(rejectText('来访 V1 已结账离店，不能再操作', 'A8061')).toBe('手牌 A8061：来访 V1 已结账离店，不能再操作');
  });
});

describe('餐厅入口 · 列表与统计', () => {
  it('这一餐的统计不算作废的、不算别的餐', () => {
    const list = [row({ id: 1 }), row({ id: 2, kind: 'included' }), row({ id: 3, voided: true }), row({ id: 4, period: 'lunch' })];
    expect(periodStats(list, 'dinner')).toEqual({ count: 2, included: 1, paid: 1, paidSum: 29900 });
    // 不在供餐时间：算今天全部没作废的（统计标签换成「今天登记」）
    expect(periodStats(list, null)).toEqual({ count: 3, included: 1, paid: 2, paidSum: 59800 });
  });
  it('今天共几条：作废的也算（同旧版「今天登记的（N）」），另数作废了几条', () => {
    expect(todayTotal([row(), row({ id: 2, voided: true }), row({ id: 3, period: 'lunch' })])).toEqual({ all: 3, voided: 1 });
    expect(todayTotal([])).toEqual({ all: 0, voided: 0 });
  });
  it('选中作废的一行写「原因 · 作废人 时间」（照 demo）', () => {
    const hm = (iso: string) => iso.slice(11, 16);
    expect(voidedText({ voidReason: '刷错了牌', voidedByName: '林岚', voidedAt: '2026-12-01T18:40:00.000Z' }, hm)).toBe('刷错了牌 · 林岚 18:40');
    expect(voidedText({ voidReason: null, voidedByName: null, voidedAt: null }, hm)).toBe('原因没写');
  });
  it('作废的排在后面，其余新的在前', () => {
    expect(sortEntries([row({ id: 1 }), row({ id: 2, voided: true }), row({ id: 3 })]).map((e) => e.id)).toEqual([3, 1, 2]);
  });
});

describe('餐厅入口 · 作废时找那一行餐费', () => {
  it('按入口列表带的明细编号找（8.3.47 入1），不按名字、金额对', () => {
    expect(mealLineOf([line({ id: 9 }), line({ id: 50, name: '别的名字', amount: 1 })], row())?.id).toBe(50);
    // 名字、金额、时间都对得上、编号不是这一行的：不认
    expect(mealLineOf([line({ id: 51 })], row())).toBeNull();
    expect(mealLineOf([], row())).toBeNull();
  });
  it('小额判断照柚子（默认上限 ¥50，餐费一般超过）', () => {
    expect(DEFAULT_DINING_RULES.voidFreeCents).toBeLessThan(9900);
  });
});

describe('餐厅入口 · 读卡器什么时候不读', () => {
  it('正在登记、正在作废、问作废原因时不读；平时读', () => {
    expect(mealSwipePaused({ askTitle: null, registering: false, voiding: false })).toBeNull();
    expect(mealSwipePaused({ askTitle: null, registering: true, voiding: false })).toContain('正在登记这一组');
    expect(mealSwipePaused({ askTitle: null, registering: false, voiding: true })).toContain('正在作废登记');
    expect(mealSwipePaused({ askTitle: '作废登记 · 手牌 A8061 晚餐', registering: false, voiding: false })).toContain('正在「作废登记 · 手牌 A8061 晚餐」这一步：刷卡没有读');
  });
  it('作废原因像刷到的卡号就不当原因', () => {
    expect(looksLikeScan('A8061')).toBe(true);
    expect(looksLikeScan('E2EC70001')).toBe(true);
    expect(looksLikeScan('刷错了牌')).toBe(false);
  });
});
