// 替别人交班（试营业前排查，2026-12-31）：交班表上已经印「交班人 你（代 他）」，面板上那句还写「打印的交班表上不写」。
// 面板写的和打出来的（小票机、浏览器打印）是同一个口径：按人交班的写谁代谁，按钱箱交班的只写钱箱和当班的人。秒级，不连数据库。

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
  await step('按钱箱交班：打出来的只有钱箱和当班的人，面板也这样写，不说会印上代交的人', () => {
    expect(shiftBehalfPrint(drawer, '合成经理')).toBe('系统里记着是你交的，打印的交班表上只写钱箱和当班的人');
    expect(slip(drawer)).toContain('1 号钱箱');
    expect(slip(drawer)).toContain('合成店员');
    expect(slip(drawer)).not.toContain('（代 ');
    expect(page(drawer)).not.toContain('（代 ');
  });
  await step('备注照旧一起印出来', () => {
    for (const s of [shift, drawer]) expect(slip(s)).toContain('人先走了，替他交');
  });
});
