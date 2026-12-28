import { describe, expect, it } from 'vitest';
import type { MpPrices } from '../../src/shared/mp';
import { isHiddenPriceItem, pickTicketPrice, rowsOf, tabsOf } from '../src/utils/prices';

const sample: MpPrices = {
  tickets: [
    { name: '12H纯浴票', price12h: 49900, price24h: 99800, note: '' },
    { name: '12H含餐浴票（晚餐另付）', price12h: 69900, price24h: 139800, note: '含宵夜、早餐、午餐' },
    { name: '24小时纯浴票', price12h: 59900, price24h: 59900, note: '' },
    { name: '24H含餐浴票（晚餐另付）', price12h: 89900, price24h: 89900, note: '含宵夜、早餐、午餐' },
    { name: '24小时含4餐', price12h: 100000, price24h: 119800, note: '含4餐' },
    { name: '6小时+畅玩', price12h: 49900, price24h: 49900, note: '含畅玩券' },
    { name: '夜间票', price12h: 59900, price24h: 59900, note: '含宵夜+早餐' },
    { name: '儿童免票（1 米以下）', price12h: 0, price24h: 0, note: '1 米以上按成人票' },
  ],
  items: [
    { id: 1, name: '生滚牛肉粥', category: '餐饮', durationMinutes: null, gender: null, prices: [{ tier: 'standard', price: 3800 }], intro: '', imageId: null },
    { id: 2, name: '餐厅包房1小时房费', category: '餐饮', durationMinutes: null, gender: null, prices: [{ tier: 'standard', price: 58800 }], intro: '', imageId: null },
    { id: 3, name: '专职服务员1人', category: '餐饮', durationMinutes: null, gender: null, prices: [{ tier: 'standard', price: 10000 }], intro: '', imageId: null },
    { id: 4, name: '白酒开瓶费', category: '餐饮', durationMinutes: null, gender: null, prices: [{ tier: 'standard', price: 80000 }], intro: '', imageId: null },
    { id: 5, name: '洋酒开瓶费', category: '餐饮', durationMinutes: null, gender: null, prices: [{ tier: 'standard', price: 50000 }], intro: '', imageId: null },
    { id: 6, name: '红酒开瓶费', category: '餐饮', durationMinutes: null, gender: null, prices: [{ tier: 'standard', price: 30000 }], intro: '', imageId: null },
    { id: 7, name: '伊索足浴（房间）', category: '大堂按摩', durationMinutes: 60, gender: null, prices: [{ tier: 'professional', price: 50000 }], intro: '', imageId: null },
  ],
};

describe('价目表展示逻辑', () => {
  it('门票只展示匹配自身时长的单一价格', () => {
    const res = rowsOf(sample, 'tickets', (id) => `/img/${id}`);
    expect(res.tiers).toBe('');
    expect(res.rows.map((r) => [r.name, r.cells])).toEqual([
      ['12H纯浴票', [{ label: '', value: '¥499' }]],
      ['12H含餐浴票（晚餐另付）', [{ label: '', value: '¥699' }]],
      ['24小时纯浴票', [{ label: '', value: '¥599' }]],
      ['24H含餐浴票（晚餐另付）', [{ label: '', value: '¥899' }]],
      ['24小时含4餐', [{ label: '', value: '¥1,198' }]],
      ['6小时+畅玩', [{ label: '', value: '¥499' }]],
      ['夜间票', [{ label: '', value: '¥599' }]],
      ['儿童免票（1 米以下）', [{ label: '', value: '免费' }]],
    ]);
    expect(pickTicketPrice(sample.tickets[0]!)).toBe(49900);
    expect(pickTicketPrice(sample.tickets[4]!)).toBe(119800);
  });

  it('餐饮置顶新增晚餐自助 ¥399/位，并隐藏包房房费、专职服务员与开瓶费', () => {
    const res = rowsOf(sample, 'cat:餐饮', (id) => `/img/${id}`);
    expect(res.rows.map((r) => [r.name, r.cells[0]?.value])).toEqual([
      ['晚餐自助', '¥399/位'],
      ['生滚牛肉粥', '¥38'],
    ]);
  });

  it('若门店后台已返回晚餐自助则不重复追加', () => {
    const withBuffet: MpPrices = {
      tickets: [],
      items: [
        { id: 99, name: '晚餐自助', category: '餐饮', durationMinutes: null, gender: null, prices: [{ tier: 'standard', price: 39900 }], intro: '', imageId: null },
      ],
    };
    const res = rowsOf(withBuffet, 'cat:餐饮', (id) => `/img/${id}`);
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]?.name).toBe('晚餐自助');
  });

  it('非餐饮板块的房间项目不会被误隐藏', () => {
    expect(isHiddenPriceItem(sample.items[6]!)).toBe(false);
    expect(tabsOf(sample).map((t) => t.label)).toEqual(['门票', '餐饮', '大堂按摩']);
  });
});
