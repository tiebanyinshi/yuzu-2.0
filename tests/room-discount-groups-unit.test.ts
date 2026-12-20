// 房间价格表 5e-1（JG20、FJ12）：会员「包房房费折扣」打哪几个房间类型。纯函数，不连库。
//   · 按价格表收的房费明细（带房间类型）：勾了这个房间类型才打，部门叫什么不管；
//   · 旧的客房房费（部门「客房」）、派对房周一至周四的房费照旧（开关关着收的钱一分不变）；
//   · 门票、整张账单折扣不受影响。
import { describe, expect, it } from 'vitest';
import { DEFAULT_ROOM_DISCOUNT_GROUPS, discountLines } from '../src/shared/benefits';
import { couponCategoryMatches, ROOM_COUPON_COVERS_PRICED_ROOMS, type CouponLine } from '../src/shared/coupons';

const line = (id: number, category: string, amount: number, extra: Partial<CouponLine> = {}): CouponLine => ({
  id,
  category,
  itemId: null,
  ticketTypeId: null,
  name: `明细 ${id}`,
  unitPrice: amount,
  quantity: 1,
  amount,
  ...extra,
});

const lines: CouponLine[] = [
  line(1, '客房', 12810),
  line(2, '足浴包房', 36400, { roomGroup: '足浴包房' }),
  line(3, '棋牌房', 15800, { roomGroup: '棋牌房' }),
  line(4, '按摩房', 17600, { roomGroup: '按摩房' }),
  line(5, '客房', 49900, { roomGroup: '客房' }),
  line(6, '派对房', 99900, { usageCharge: 'fee', partyRoomDay: true }),
  line(7, '门票', 9900),
  line(8, '足疗', 19800),
];
const ids = (xs: CouponLine[]) => xs.map((l) => l.id);

describe('包房房费折扣按房间类型（JG20）', () => {
  it('默认勾足浴包房、棋牌房：这两类按价格表收的房费打；按摩房、价格表的客房不打；旧客房房费、派对房照旧', () => {
    expect(DEFAULT_ROOM_DISCOUNT_GROUPS).toEqual(['足浴包房', '棋牌房']);
    expect(ids(discountLines('room', lines, DEFAULT_ROOM_DISCOUNT_GROUPS))).toEqual([1, 2, 3, 6]);
  });
  it('没勾房间类型：按价格表收的房费都不打，旧的照旧（升级前、开关关着收的钱不变）', () => {
    expect(ids(discountLines('room', lines))).toEqual([1, 6]);
    expect(
      ids(
        discountLines(
          'room',
          lines.filter((l) => !l.roomGroup),
        ),
      ),
    ).toEqual(
      ids(
        discountLines(
          'room',
          lines.filter((l) => !l.roomGroup),
          DEFAULT_ROOM_DISCOUNT_GROUPS,
        ),
      ),
    );
  });
  it('按价格表收的房费看房间类型不看部门：部门写成「客房」也要勾了才打', () => {
    expect(ids(discountLines('room', [line(9, '客房', 100, { roomGroup: '按摩房' })], ['足浴包房']))).toEqual([]);
    expect(ids(discountLines('room', [line(9, '客房', 100, { roomGroup: '按摩房' })], ['按摩房']))).toEqual([9]);
  });
  it('门票、整张账单不受影响', () => {
    expect(ids(discountLines('ticket', lines, DEFAULT_ROOM_DISCOUNT_GROUPS))).toEqual([7]);
    expect(ids(discountLines('bill', lines))).toEqual(ids(lines));
  });
});

describe('限部门的券碰到按价格表收的房费（JG33：只抵客房房费；判断只在 couponCategoryMatches）', () => {
  it('照部门走：限「客房」的券抵旧客房房费，不抵足浴包房的新房费；限「足浴包房」的抵它', () => {
    expect(ROOM_COUPON_COVERS_PRICED_ROOMS).toBe(false);
    expect(couponCategoryMatches(['客房'], lines[0]!)).toBe(true);
    expect(couponCategoryMatches(['客房'], lines[1]!)).toBe(false);
    expect(couponCategoryMatches(['足浴包房'], lines[1]!)).toBe(true);
    expect(couponCategoryMatches(['门票'], lines[6]!)).toBe(true);
  });
});
