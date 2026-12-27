import { describe, expect, it } from 'vitest';
import { netcafeSeatAt, updateNetcafeDisplay } from '../src/shared/netcafe';

const seat = { spaceId: 7, spaceCode: 'NB07', maintenance: false };
const openedAt = '2026-12-26T22:30:11.000+08:00';
const at = (minutes: number, ms = 0) => new Date(Date.parse(openedAt) + minutes * 60_000 + ms);
const usage = {
  id: 42,
  spaceId: 7,
  spaceCode: 'NB07',
  status: 'open',
  visitStatus: 'open',
  closedAt: null,
  tagCode: 'G017',
  openedAt,
  priced: true,
  pricing: { itemName: '网吧', hourPrice: 3900, openFee: 0, extraPrice: 1990, minMinutes: 120, stepMinutes: 60 },
  note: '不公开的备注',
  openedByName: '合成员工',
  visitId: 23,
} as const;

describe('机位只看本台使用单', () => {
  it('没绑定、维修、串台、使用单关闭或来访结束，清掉所有客人资料', () => {
    const now = at(5);
    const serverTime = now.toISOString();
    expect(netcafeSeatAt(null, usage, now)).toEqual({ status: 'unbound', serverTime });
    expect(netcafeSeatAt({ ...seat, maintenance: true }, usage, now)).toEqual({ status: 'maintenance', spaceCode: 'NB07', serverTime });
    for (const change of [
      { id: 0 },
      { spaceId: 8 },
      { spaceCode: 'NB08' },
      { status: 'closed' },
      { status: 'cancelled' },
      { closedAt: serverTime },
      { visitStatus: 'settled' },
      { visitStatus: 'cancelled' },
      { openedAt: '无效' },
      { openedAt: at(10).toISOString() },
    ] as const) {
      expect(netcafeSeatAt(seat, { ...usage, ...change }, now)).toEqual({ status: 'locked', spaceCode: 'NB07', serverTime });
    }
  });

  it('跨自然日，门店系统的钟到了整 121 分钟才加钟，屏幕只拿到允许显示的字段', () => {
    const now = at(120, 59_999);
    expect(netcafeSeatAt(seat, usage, now)).toEqual({
      status: 'active',
      usageId: 42,
      spaceCode: 'NB07',
      tagCode: 'G017',
      serverTime: now.toISOString(),
      openedAt,
      minutes: 120,
      estimate: 3900,
      nextExtraAt: '2026-12-26T16:31:11.000Z',
    });
    expect(netcafeSeatAt(seat, usage, at(121))).toMatchObject({ minutes: 121, estimate: 5890, nextExtraAt: at(181).toISOString() });
    expect(netcafeSeatAt(seat, usage, at(181))).toMatchObject({ minutes: 181, estimate: 7880, nextExtraAt: at(241).toISOString() });
  });

  it('价格表快照优先，算不出不退回规则页，缺价和明确不收分开', () => {
    const price = { mode: 'hourly', tierHours: null, tiers: [], amount: 3000, text: null, round: null } as const;
    const now = at(121);
    for (const amount of [3000, null]) {
      expect(netcafeSeatAt(seat, { ...usage, price: { ...price, tiers: [], amount } }, now)).toMatchObject({ estimate: amount, nextExtraAt: null });
    }
    expect(netcafeSeatAt(seat, { ...usage, price: { ...price, tiers: [], mode: 'free', amount: null } }, now)).toMatchObject({ estimate: 0 });
    expect(netcafeSeatAt(seat, { ...usage, pricing: null }, now)).toMatchObject({ estimate: null });
    expect(netcafeSeatAt(seat, { ...usage, pricing: null, priced: false }, now)).toMatchObject({ estimate: 0 });
  });

  it('套餐、旧价目和按小时的单不乱报下一次加钟时间', () => {
    const now = at(121);
    const pricing = { ...usage.pricing, openFee: 500, packages: [{ hours: 3, price: 4500 }] };
    expect(netcafeSeatAt(seat, { ...usage, pricing }, now)).toMatchObject({ estimate: 5000, nextExtraAt: null });
    const catalog = { name: '合成价目', tiers: [{ label: '2 小时', minutes: 120, priceCents: 6900 }], graceMinutes: 10 };
    expect(netcafeSeatAt(seat, { ...usage, catalog }, now)).toMatchObject({ estimate: 6900, nextExtraAt: null });
    expect(netcafeSeatAt(seat, { ...usage, pricing: { ...usage.pricing, extraPrice: null } }, now)).toMatchObject({ estimate: 11700, nextExtraAt: null });
  });
});

describe('机位轮询', () => {
  const active = netcafeSeatAt(seat, usage, at(5));
  const first = updateNetcafeDisplay(null, 1, active);

  it('冷启动断网不能恢复上次使用，连续断网只保留在用单号，同一次开台可以恢复', () => {
    expect(updateNetcafeDisplay(null, 1, 'offline').seat).toEqual({ status: 'offline', activeUsageId: null });
    const offline = updateNetcafeDisplay(first, 2, 'offline');
    expect(offline.seat).toEqual({ status: 'offline', activeUsageId: 42 });
    const again = updateNetcafeDisplay(offline, 3, 'offline');
    expect(again.seat).toEqual(offline.seat);
    const next = netcafeSeatAt(seat, usage, at(7));
    expect(updateNetcafeDisplay(again, 4, next).seat).toEqual(next);
  });

  it('开台前断网、授权失效、晚到的回复都不能解锁', () => {
    const denied = updateNetcafeDisplay(null, 3, 'denied');
    expect(denied.seat).toEqual({ status: 'denied' });
    expect(updateNetcafeDisplay(denied, 2, active)).toBe(denied);
    expect(updateNetcafeDisplay(denied, 4, 'offline').seat).toEqual({ status: 'offline', activeUsageId: null });
  });

  it('下机、解绑、换客、授权失效以后锁住等重启，漏掉结束通知也不能把新手牌发给上一位', () => {
    const next = netcafeSeatAt(seat, { ...usage, id: 43, tagCode: 'G018' }, at(7));
    for (const prev of [first, updateNetcafeDisplay(first, 2, 'offline')]) {
      for (const result of [netcafeSeatAt(seat, null, at(6)), netcafeSeatAt(null, null, at(6)), next, 'denied'] as const) {
        const ended = updateNetcafeDisplay(prev, 3, result);
        expect(ended.seat).toEqual({ status: 'ended' });
        expect(updateNetcafeDisplay(ended, 2, active)).toBe(ended);
        expect(updateNetcafeDisplay(ended, 3, active)).toBe(ended);
        expect(updateNetcafeDisplay(ended, 4, 'offline')).toBe(ended);
        expect(updateNetcafeDisplay(ended, 5, next)).toBe(ended);
      }
    }
    expect(updateNetcafeDisplay(null, 1, next).seat).toEqual(next);
  });
});
