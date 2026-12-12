// 8.3.46（点单接口清单第 3 项、吧台第 8 项）：下单时一起标等叫、加急、打包。
//   · 没标、标 false 的当没带（幂等摘要与升级前一样）；
//   · 加料（配 主菜）跟着主菜一起等叫、一起加急、一起打包，自己标了的也算。
//   · 包房套餐里先等叫的几道（holdParts，2026-12-12 RS4）：空的、不带当没带；去重排好；只跟着自己那一行，加料不继承。
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { KitchenFlagFields, kitchenFlagsOf } from '../src/server/modules/dish-lines';

describe('下单时的等叫、加急、打包', () => {
  const Line = z.object({ itemId: z.number(), ...KitchenFlagFields });
  it('false、null、不带都当没带（解析出来一样，幂等摘要不变）', () => {
    for (const v of [false, null, undefined]) expect(Line.parse({ itemId: 1, hold: v, urgent: v, takeaway: v })).toEqual({ itemId: 1 });
    expect(Line.parse({ itemId: 1, hold: true })).toEqual({ itemId: 1, hold: true });
    expect(() => Line.parse({ itemId: 1, hold: 'yes' })).toThrow();
  });
  it('加料跟着主菜；没有主菜的照自己的', () => {
    const lines = [{ hold: true }, {}, { takeaway: true }, { urgent: true }];
    expect(kitchenFlagsOf(lines, [null, 0, 0, null])).toEqual([
      { hold: true, urgent: false, takeaway: false },
      { hold: true, urgent: false, takeaway: false },
      { hold: true, urgent: false, takeaway: true },
      { hold: false, urgent: true, takeaway: false },
    ]);
  });
  it('包房套餐里先等叫的几道：空的当没带，去重排好；加料不继承', () => {
    for (const v of [[], null, undefined]) expect(Line.parse({ itemId: 1, holdParts: v })).toEqual({ itemId: 1 });
    expect(Line.parse({ itemId: 1, holdParts: [9, 3, 9] })).toEqual({ itemId: 1, holdParts: [3, 9] });
    expect(() => Line.parse({ itemId: 1, holdParts: [0] })).toThrow();
    expect(() => Line.parse({ itemId: 1, holdParts: Array.from({ length: 21 }, (_, i) => i + 1) })).toThrow();
    expect(kitchenFlagsOf([{ holdParts: [3] }, {}], [null, 0])).toEqual([
      { hold: false, urgent: false, takeaway: false, holdParts: [3] },
      { hold: false, urgent: false, takeaway: false },
    ]);
  });
});
