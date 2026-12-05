// 后厨总览的现算（店主 2026-12-05，docs/KITCHEN_OVERVIEW.md）：等了多久分三档、按档口合计、同一道菜合起来、水吧果吧。不要数据库。

import { describe, expect, it } from 'vitest';
import { agingOf, allDayOf, summarizeKitchen, trayState } from '../src/shared/kitchen-overview';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
type Item = Parameters<typeof summarizeKitchen>[0][number];
const item = (o: Partial<Item> & Pick<Item, 'name'>): Item => ({
  quantity: 1,
  status: 'queued',
  stationId: 1,
  stationName: '热菜',
  createdAt: ago(1),
  hold: false,
  outlet: 'restaurant',
  ...o,
});

describe('agingOf：按「多少分钟还没出餐标红」分三档', () => {
  it('不到一半还早，一半到提醒前快到了，到了提醒算超时', () => {
    expect(agingOf(ago(7), NOW, 15)).toBe('fresh');
    expect(agingOf(ago(7.5), NOW, 15)).toBe('aging');
    expect(agingOf(ago(14.9), NOW, 15)).toBe('aging');
    expect(agingOf(ago(15), NOW, 15)).toBe('late');
  });
});

describe('summarizeKitchen', () => {
  const items: Item[] = [
    item({ name: '小炒肉', quantity: 2, createdAt: ago(2) }),
    item({ name: '小炒肉', quantity: 1, status: 'cooking', createdAt: ago(10) }),
    item({ name: '炒饭', quantity: 1, createdAt: ago(20) }),
    item({ name: '炒饭', quantity: 1, hold: true, createdAt: ago(30) }),
    item({ name: '炒饭', quantity: 3, status: 'done', createdAt: ago(25) }),
    item({ name: '拍黄瓜', stationId: 2, stationName: '凉菜', createdAt: ago(3) }),
    item({ name: '已上的', status: 'served', createdAt: ago(40) }),
    item({ name: '退了的', status: 'cancelled', createdAt: ago(40) }),
    item({ name: '杨枝甘露', outlet: 'water', stationId: 9, stationName: '水吧', quantity: 2, createdAt: ago(6) }),
    item({ name: '杨枝甘露', outlet: 'water', stationId: 9, stationName: '水吧', status: 'done', createdAt: ago(8) }),
    item({ name: '西瓜汁', outlet: 'fruit', stationId: 8, stationName: '果吧', status: 'cooking', createdAt: ago(4) }),
  ];
  const s = summarizeKitchen(items, NOW, 15);

  it('后厨按档口：份数按数量加、三档分开、暂缓与出餐另算；水吧果吧、已上、已退的不算；超时多的档口排前', () => {
    expect(s.stations).toEqual([
      { stationId: 1, name: '热菜', fresh: 2, aging: 1, late: 1, held: 1, ready: 3, oldestMinutes: 20 },
      { stationId: 2, name: '凉菜', fresh: 1, aging: 0, late: 0, held: 0, ready: 0, oldestMinutes: 3 },
    ]);
  });

  it('同一道菜合起来：只算在做的（待做、制作中，不含暂缓与出了餐的），份数多的在前，一样多的按拼音', () => {
    expect(s.allDay).toEqual([
      { name: '小炒肉', quantity: 3 },
      { name: '炒饭', quantity: 1 },
      { name: '拍黄瓜', quantity: 1 },
    ]);
  });

  it('水吧、果吧：在做与待取的杯数、最久的一杯、在做最多的几样', () => {
    expect(s.bars).toEqual([
      { outlet: 'water', making: 2, ready: 1, oldestMinutes: 6, top: [{ name: '杨枝甘露', quantity: 2 }] },
      { outlet: 'fruit', making: 1, ready: 0, oldestMinutes: 4, top: [{ name: '西瓜汁', quantity: 1 }] },
    ]);
  });

  it('没有在做的：没有档口、没有合计，吧台都是 0', () => {
    const empty = summarizeKitchen([], NOW, 15);
    expect(empty.stations).toEqual([]);
    expect(empty.allDay).toEqual([]);
    expect(empty.bars.map((b) => [b.making, b.ready, b.oldestMinutes])).toEqual([
      [0, 0, null],
      [0, 0, null],
    ]);
  });
});

describe('allDayOf：厨房出品屏顶上那一排与总览同一个算法', () => {
  it('按名字加份数，多的在前，一样多的按拼音，取前几样', () => {
    const list = [
      { name: '炒饭', quantity: 1 },
      { name: '小炒肉', quantity: 2 },
      { name: '炒饭', quantity: 2 },
      { name: '拍黄瓜', quantity: 3 },
    ];
    expect(allDayOf(list, 2)).toEqual([
      { name: '炒饭', quantity: 3 },
      { name: '拍黄瓜', quantity: 3 },
    ]);
  });
});

describe('trayState：自助餐托盘现在怎样', () => {
  it('最后一条是低了 → 低了；补满不到 45 分钟 → 满的；补满很久或没记过 → 该去看看', () => {
    expect(trayState({ last: { id: 1, kind: 'low', at: ago(1), staffName: '' } }, NOW)).toBe('low');
    expect(trayState({ last: { id: 1, kind: 'refilled', at: ago(44), staffName: '' } }, NOW)).toBe('full');
    expect(trayState({ last: { id: 1, kind: 'refilled', at: ago(45), staffName: '' } }, NOW)).toBe('stale');
    expect(trayState({ last: null }, NOW)).toBe('stale');
  });
});
