// 店主 2026-12-15 需求 2：过夜标准的判断与说法（@shared/room-overnight）、规则里的今日过夜标准（@shared/room-center-rules）。纯函数，不连库。

import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { DEFAULT_ROOM_CENTER_RULES, MAX_OVERNIGHT_STANDARD, normalizeRoomCenterRules } from '../src/shared/room-center-rules';
import { OVERNIGHT_WAIVE_LABEL, overnightCheckOf, overnightRefusal, overnightStaleText, overnightText, overnightWaiveReason, waivedRoomMassage, type MassageLine } from '../src/shared/room-overnight';
import type { CheckoutPreview } from '../src/shared/checkout';
import { checkoutBlock } from '../src/client/features/frontline/cashierDeskActions';

test('到没到今日过夜标准', async ({ step }) => {
  await step('按摩合计不少于标准才算到；后台没设（0）一律没到', () => {
    expect(overnightCheckOf(180000, 180000)).toEqual({ massage: 180000, standard: 180000, reached: true });
    expect(overnightCheckOf(179999, 180000).reached).toBe(false);
    expect(overnightCheckOf(500000, 0).reached).toBe(false);
    expect(overnightCheckOf(0, 0).reached).toBe(false);
  });
  await step('给前台看的一句：到了、差多少、没设去哪设', () => {
    expect(overnightText(overnightCheckOf(196000, 180000))).toBe('按摩 ¥1,960.00，到了今日过夜标准 ¥1,800.00：可以免房费');
    expect(overnightText(overnightCheckOf(98000, 180000))).toBe('按摩 ¥980.00，没到今日过夜标准 ¥1,800.00（差 ¥820.00）：房费不能免');
    expect(overnightText(overnightCheckOf(98000, 0))).toContain('后台没设今日过夜标准');
    expect(overnightRefusal('F611', overnightCheckOf(98000, 180000))).toBe('F611 按摩 ¥980.00，没到今日过夜标准 ¥1,800.00（差 ¥820.00）：房费不能免；照「房间价格」收');
  });
  await step('记在折扣上的原因写明按摩与标准，不超过 64 字', () => {
    expect(overnightWaiveReason(overnightCheckOf(98000, 90000))).toBe(`${OVERNIGHT_WAIVE_LABEL}：按摩 ¥980.00 / 标准 ¥900.00`);
    expect(overnightWaiveReason(overnightCheckOf(9_999_999_999, MAX_OVERNIGHT_STANDARD)).length).toBeLessThanOrEqual(64);
  });
});

describe('规则里的今日过夜标准', () => {
  it('默认 0（不设）；存的是整数分、在范围里的照存，别的回到 0', () => {
    expect(DEFAULT_ROOM_CENTER_RULES.overnightStandard).toBe(0);
    expect(normalizeRoomCenterRules({}).overnightStandard).toBe(0);
    expect(normalizeRoomCenterRules({ overnightStandard: 180000 }).overnightStandard).toBe(180000);
    expect(normalizeRoomCenterRules({ overnightStandard: MAX_OVERNIGHT_STANDARD }).overnightStandard).toBe(MAX_OVERNIGHT_STANDARD);
    for (const bad of [-1, 1.5, MAX_OVERNIGHT_STANDARD + 1, '1800', null]) expect(normalizeRoomCenterRules({ overnightStandard: bad }).overnightStandard).toBe(0);
  });
});

test('免过房费的房结账时再算一遍按摩：同一份只认一次，转给一起结的手牌的算回来', async ({ step }) => {
  const room = (...bills: number[]) => ({ bills: new Set(bills), standard: 900 });
  const line = (id: number, billId: number, amount: number, ...from: number[]): MassageLine => ({ id, billId, amount, from });
  await step('各自账单上的先算；同一位客人先后两间房，同一份两间都算（RF92）', () => {
    expect(waivedRoomMassage([room(1, 2)], [line(11, 1, 500), line(12, 2, 400), line(13, 3, 999)])).toEqual([900]);
    expect(waivedRoomMassage([room(1), room(1, 2)], [line(11, 1, 980)])).toEqual([980, 980]);
  });
  await step('转给代付的人一起结：算回来；代付的人自己也免过、两份各够各的也不拦；转了几手的也认', () => {
    expect(waivedRoomMassage([room(1)], [line(21, 2, 980, 1)])).toEqual([980]);
    expect(waivedRoomMassage([room(1), room(2)], [line(21, 2, 980), line(22, 2, 980, 1)])).toEqual([980, 980]);
    expect(waivedRoomMassage([room(1)], [line(31, 3, 980, 2, 1)])).toEqual([980]);
  });
  await step('一份按摩免两间：只有一间算得上；算回来还不够的不占着', () => {
    expect(waivedRoomMassage([room(1), room(2)], [line(21, 2, 980, 1)])).toEqual([0, 980]);
    expect(waivedRoomMassage([room(1), room(3)], [line(21, 2, 980, 3, 1)])).toEqual([980, 0]);
    expect(waivedRoomMassage([room(1), room(3)], [line(21, 3, 500, 1), line(31, 3, 450)])).toEqual([0, 950]);
  });
});

test('免过的房费失效了：收银台收钱之前就拦，写明哪张手牌、哪间房、差多少、先做什么', () => {
  const stale = [{ lineId: 7, tagCode: 'B01', name: '足浴 F611 房费（用 90 分钟）', massage: 50000, standard: 90000 }];
  const text = '手牌 B01「足浴 F611 房费（用 90 分钟）」免过，现在按摩 ¥500.00，离过夜标准差 ¥400.00：选中这一行按 → 恢复原价再结账；按摩转给了别的手牌的，把那张一起勾上';
  expect(overnightStaleText(stale)).toBe(text);
  const base = { picked: 1, needsTicket: false, backfillBlocked: false, canCheckout: true };
  const preview = (extra: Partial<CheckoutPreview>) => ({ visits: [], rooms: [], ...extra }) as unknown as CheckoutPreview;
  expect(checkoutBlock({ ...base, p: preview({ overnightStale: stale }) })).toBe(text);
  expect(checkoutBlock({ ...base, p: preview({}) })).toBeNull();
});
