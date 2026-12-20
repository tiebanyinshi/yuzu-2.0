// 店主 2026-12-14 验收（docs/CASHIER_GIFTS.md 第 2 节）：浏览器结账单漏标【赠】、通用版缺赠饮行的实收；水吧出品单缺【赠】、原价和实收。
// 结账单一行怎么写抽成 checkoutLineView，小票（ESC/POS）与浏览器结账单的品牌版、通用版都用它；出品单的赠饮行另写。不要数据库。
import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { checkoutLineView, prebillLineView, prebillTicketView } from '../src/shared/print';
import type { TicketDiscountMode, TicketDiscountView } from '../src/shared/ticket-discount';
import { buildKitchenTicket, type KitchenTicketDoc } from '../src/server/devices/kitchen-slip';
import { buildKitchenSlipV2Model } from '../src/server/devices/kitchen-slip-raster';
import { decodePrintedText } from '../src/server/devices/escpos';

test('结账单一行的写法（小票与浏览器结账单共用）', async ({ step }) => {
  await step('水吧赠饮（一行两杯只免一杯）：标【赠】，右边写实收，下面写原价与实收', () => {
    expect(checkoutLineView({ amount: 7600, lineDiscount: { finalAmount: 3800, rule: 'water_gift' } })).toEqual({
      mark: '【赠】',
      amount: 3800,
      detail: '原价 ¥76.00 · 实收 ¥38.00',
    });
  });
  await step('首杯赠、折到 0 的标【赠】；没折到 0 的别的规则标【折】；团队套餐不标（调用方写「套餐内」）；没打折的照原价、不写原价实收', () => {
    expect(checkoutLineView({ amount: 1800, lineDiscount: { finalAmount: 0, rule: 'first_cup' } }).mark).toBe('【赠】');
    expect(checkoutLineView({ amount: 6800, lineDiscount: { finalAmount: 0, rule: null } }).mark).toBe('【赠】');
    expect(checkoutLineView({ amount: 69_900, lineDiscount: { finalAmount: 20_000, rule: 'massage_gift' } }).mark).toBe('【折】');
    expect(checkoutLineView({ amount: 8000, lineDiscount: { finalAmount: 0, rule: 'group_package' } })).toMatchObject({ mark: null, amount: 0 });
    expect(checkoutLineView({ amount: 2200, lineDiscount: null })).toEqual({ mark: null, amount: 2200, detail: null });
  });
});

test('预结单一行的写法（店主 2026-12-14「按你推荐」：与结账单同一个标法）', async ({ step }) => {
  await step('已挂明细：按核对接口给的折掉多少与规则，照结账单那一行写；没打折的照原价', () => {
    expect(prebillLineView({ amount: 7600, discount: 3800, discountRule: 'water_gift' })).toEqual({ mark: '【赠】', amount: 3800, detail: '原价 ¥76.00 · 实收 ¥38.00' });
    expect(prebillLineView({ amount: 10_000, discount: 2000, discountRule: null })).toEqual({ mark: '【折】', amount: 8000, detail: '原价 ¥100.00 · 实收 ¥80.00' });
    // 升级前的服务端没有 discountRule：赠到 0 的照样标【赠】
    expect(prebillLineView({ amount: 1800, discount: 1800 }).mark).toBe('【赠】');
    expect(prebillLineView({ amount: 2200, discount: 0, discountRule: null })).toEqual({ mark: null, amount: 2200, detail: null });
  });
  await step('门票：按摩礼遇标【折】、写实收与那一句；门票赠送标【赠】；失效的改价按不打折；什么都没有照原价', () => {
    expect(prebillTicketView({ amount: 69_900, gift: { amount: 49_900, note: '按摩礼遇 −¥499（按摩 ¥1,640，满 ¥1,600）' } })).toEqual({
      mark: '【折】',
      amount: 20_000,
      detail: '原价 ¥699.00 · 实收 ¥200.00',
      note: '按摩礼遇 −¥499（按摩 ¥1,640，满 ¥1,600）',
    });
    const discount = (over: { mode: TicketDiscountMode; discount: number; stale: boolean }): TicketDiscountView => ({
      id: 1,
      rate: null,
      listAmount: 49_900,
      fixedAmount: over.mode === 'fixed' ? 39_900 : null,
      finalAmount: 49_900 - over.discount,
      reason: '老客',
      operatorId: 1,
      byName: '店长',
      approvedByName: null,
      at: '2026-12-14T15:00:00+08:00',
      ...over,
    });
    expect(prebillTicketView({ amount: 49_900, discount: discount({ mode: 'free', discount: 49_900, stale: false }) })).toMatchObject({ mark: '【赠】', amount: 0, note: null });
    expect(prebillTicketView({ amount: 49_900, discount: discount({ mode: 'fixed', discount: 10_000, stale: true }) })).toEqual({ mark: null, amount: 49_900, detail: null, note: null });
    expect(prebillTicketView({ amount: 49_900, gift: null, discount: null })).toEqual({ mark: null, amount: 49_900, detail: null, note: null });
  });
});

describe('水吧出品单的赠饮行', () => {
  const doc = (stationName: string): KitchenTicketDoc => ({
    stationName,
    title: '厨房单',
    where: '手牌 A8060',
    guest: null,
    orderNo: 'CD20261214-0003',
    orderedAt: new Date('2026-12-14T15:20:00+08:00'),
    postedBy: '小王',
    orderNote: '',
    reason: 'first',
    lines: [
      { name: '柠檬茶', quantity: 2, note: '少冰', urgent: false, hold: false, takeaway: false, parts: [], gift: { amount: 7600, finalAmount: 3800 } },
      { name: '奶茶', quantity: 1, note: '', urgent: false, hold: false, takeaway: false, parts: [] },
    ],
  });
  const meta = { instanceLabel: '演示库', production: false, timeZone: 'Asia/Shanghai' };

  it('通用版与品牌制作单：赠饮那一行菜名前标【赠】，下面写原价与实收；没赠的不写', () => {
    for (const t of [decodePrintedText(buildKitchenTicket(doc('水吧'), meta)), decodePrintedText(buildKitchenTicket(doc('水吧'), { ...meta, touchill: true, paperWidth: 80, plainText: true }))]) {
      expect(t).toContain('【赠】柠檬茶');
      // 小票机的字库里 ¥ 打成全角的 ￥
      expect(t).toMatch(/原价 [¥￥]76\.00 · 实收 [¥￥]38\.00/);
      expect(t).not.toContain('【赠】奶茶');
      expect(t.match(/原价/g)).toHaveLength(1);
    }
    const v2Bytes = buildKitchenTicket(doc('水吧'), { ...meta, touchill: true, paperWidth: 80 });
    expect(v2Bytes.includes(Buffer.from([0x1d, 0x76, 0x30]))).toBe(true);
    const v2Model = buildKitchenSlipV2Model(doc('水吧'), { ...meta, touchill: true, paperWidth: 80 });
    expect(v2Model.lines[0]).toMatchObject({ name: '柠檬茶', chips: ['赠'], giftLine: '原价 ¥76.00 · 实收 ¥38.00' });
    expect(v2Model.lines[1]).toMatchObject({ name: '奶茶', chips: [], giftLine: null });
  });
});
