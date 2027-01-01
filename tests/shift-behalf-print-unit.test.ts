// 代交面板、浏览器模板和小票机写同一位交班人。

import { expect } from 'vitest';
import { test } from './steps';
import type { ShiftRecord } from '../src/shared/checkout';
import { shiftBehalfPrint, shiftHandBy } from '../src/shared/shift-cash';
import { decodePrintedText } from '../src/server/devices/escpos';
import { buildShiftSlip } from '../src/server/devices/slips';
import { shiftDesignFields } from '../src/client/features/print/printDesignFields';

const meta = { storeName: '测试门店', instanceLabel: '演示', production: false, timeZone: 'Asia/Shanghai', issuedAt: new Date('2026-12-31T12:00:00Z'), issuedBy: '合成经理' };
const shift: ShiftRecord = {
  id: 1,
  shiftNo: 'BC20261231001',
  staffId: 2,
  staffName: '合成店员',
  status: 'closed',
  businessDate: '2026-12-31',
  startedAt: '2026-12-31T02:00:00Z',
  openingCash: 50_000,
  endedAt: '2026-12-31T10:00:00Z',
  expectedCash: 50_000,
  countedCash: 50_000,
  expectedHkd: null,
  countedHkd: null,
  note: '人先走了，替他交',
  handedToName: null,
  closedByName: '合成经理',
  closedOnBehalf: true,
  summary: {
    from: '2026-12-31T02:00:00Z',
    to: '2026-12-31T10:00:00Z',
    checkouts: { count: 0, total: 0 },
    checkoutByMethod: [],
    recharges: { count: 0, paid: 0, bonus: 0, byMethod: [] },
    walletConsumes: { count: 0, total: 0 },
    coupons: [],
    voids: [],
    cash: { opening: 50_000, checkout: 0, recharge: 0, expected: 50_000 },
  },
  drawerName: null,
  members: [],
  blindCount: null,
};
const drawer: ShiftRecord = {
  ...shift,
  drawerName: '1 号钱箱',
  members: [{ staffId: 2, staffName: '合成店员', joinedAt: '2026-12-31T02:00:00Z', leftAt: null }],
};
const flat = (s: string) => s.replace(/\s+/g, ' ');
const slip = (s: ShiftRecord) => flat(decodePrintedText(buildShiftSlip(s, meta)));
const page = (s: ShiftRecord) => [shiftDesignFields(s, { storeName: meta.storeName, tz: meta.timeZone }).meta!].flat().join('\n');

test('替别人交班：面板写的和打出来的是同一句', async ({ step }) => {
  await step('按人交班：写「交班人 你（代 他）」，两处打印都有这几个字', () => {
    expect(shiftBehalfPrint(shift, '合成经理')).toBe('打印的交班表上写「交班人 合成经理（代 合成店员）」');
    expect(shiftHandBy(shift)).toBe('合成经理（代 合成店员）');
    expect(slip(shift)).toContain('合成经理（代 合成店员）');
    expect(page(shift)).toContain('合成经理（代 合成店员）');
  });
  await step('按钱箱交班：保留钱箱和当班名单，另列代交人，不写成替某一人交班', () => {
    expect(shiftBehalfPrint(drawer, '合成经理')).toBe('打印的交班表上写「代交：合成经理」');
    expect(slip(drawer)).toContain('1 号钱箱');
    expect(slip(drawer)).toContain('合成店员');
    expect(slip(drawer)).not.toContain('（代 ');
    expect(page(drawer)).not.toContain('（代 ');
    expect(slip(drawer)).toContain('代交 合成经理');
    expect(page(drawer)).toContain('代交\t合成经理');
    const field = (s: ShiftRecord) => shiftDesignFields(s, { storeName: meta.storeName, tz: meta.timeZone }).fields!.staff_or_drawer;
    expect(field(drawer)).toEqual(['1 号钱箱', '代交\t合成经理']);
    expect(field(shift)).toBe('合成经理（代 合成店员）');
  });
  await step('同名也按交班身份区分，钱箱当班成员正常交班不印代交', () => {
    expect(shiftHandBy({ ...shift, closedByName: shift.staffName })).toBe('合成店员（代 合成店员）');
    const member = { ...drawer, closedOnBehalf: false };
    expect(slip(member)).not.toContain('代交');
    expect(page(member)).not.toContain('代交');
  });
  await step('备注照旧一起印出来', () => {
    for (const s of [shift, drawer]) expect(slip(s)).toContain('人先走了，替他交');
  });
});
