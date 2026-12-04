// 下单以后认出「这一次」下的出品单（Codex 审查 e758adc）：只多一张就是它；多了几张按主菜的组成认；认不出不报取餐号。
// 8.3.45 起等叫 / 加急 / 打包随下单一起发（sentFlags），下单以后不再补标（不再调 /api/dining/items/flags）。
// 新版点单、吧台共用 src/client/features/frontline/placedOrder.ts。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiningReceipt, DiningReceiptOrder, PendingDish } from '../src/shared/dining';

const { post } = vi.hoisted(() => ({ post: vi.fn<(url: string, body: unknown) => Promise<unknown>>() }));
vi.mock('../src/client/lib/api', async (orig) => ({ ...(await orig<typeof import('../src/client/lib/api')>()), api: { post: (url: string, body: unknown) => post(url, body) } }));

const { afterPlaced, marksText, orderNosOf, ownOrder, sentFlags } = await import('../src/client/features/frontline/placedOrder');

const order = (orderNo: string, billLineIds: number[], pickup: number | null = null): DiningReceiptOrder => ({
  seq: 1,
  orderNo,
  postedAt: '2026-12-02T12:00:00.000Z',
  postedByName: '店员',
  orderNote: '',
  deliverRoom: '',
  pickup: pickup === null ? null : { no: pickup, token: `t${pickup}` },
  lines: billLineIds.map((billLineId) => ({
    billLineId,
    name: `菜${billLineId}`,
    outlet: 'water',
    group: '',
    quantity: 1,
    unitPrice: 1000,
    amount: 1000,
    note: '',
    parts: [],
    kitchenStatus: 'queued',
    state: 'waiting',
  })),
});
const receipt = (orders: DiningReceiptOrder[]) => ({ orders }) as unknown as DiningReceipt;
const dish = (id: number, billLineId: number, itemId: number, quantity = 1, addonOf: number | null = null): PendingDish => ({
  id,
  billLineId,
  itemId,
  name: `菜${itemId}`,
  quantity,
  note: '',
  status: 'queued',
  rushCount: 0,
  createdAt: '2026-12-02T12:00:00.000Z',
  amount: 1000,
  postedBy: 1,
  postedAt: '2026-12-02T12:00:00.000Z',
  addonOf,
});

const OLD = order('K1', [1]);
const found = (r: Awaited<ReturnType<typeof ownOrder>>) => {
  if ('why' in r) throw new Error(`没认出来：${r.why}`);
  return r;
};
const before = orderNosOf(receipt([OLD]));

describe('认出这一次下的出品单', () => {
  it('只多出一张：就是它，不用再取「还没上的」', async () => {
    const pending = vi.fn(async () => [dish(11, 2, 7)]);
    const own = found(await ownOrder(receipt([OLD, order('K2', [2], 12)]), before, pending, [{ dishId: 7, quantity: 1 }]));
    expect(own.order.orderNo).toBe('K2');
    expect(pending).not.toHaveBeenCalled();
    expect((await own.mains()).map((p) => p.id)).toEqual([11]);
  });

  it('别的终端同时下了别的饮品：按主菜的组成认出自己这一单（加料不算）', async () => {
    const pending = async () => [dish(21, 3, 8), dish(22, 4, 7), dish(23, 5, 99, 1, 4)];
    const own = found(
      await ownOrder(receipt([OLD, order('K2', [3]), order('K3', [4, 5], 13)]), before, pending, [
        { dishId: 7, quantity: 1, hold: true },
        { dishId: 99, quantity: 1, addonOf: 'cup' },
      ]),
    );
    expect(own.order.orderNo).toBe('K3');
    expect((await own.mains()).map((p) => p.id)).toEqual([22]);
  });

  it('两台同时下了一模一样的：分不出，交回原因（不猜）', async () => {
    const pending = async () => [dish(31, 6, 7), dish(32, 7, 7)];
    expect(await ownOrder(receipt([OLD, order('K2', [6]), order('K3', [7])]), before, pending, [{ dishId: 7, quantity: 1 }])).toEqual({ why: 'ambiguous' });
  });

  it('一张都没多出来：交回原因', async () => {
    expect(await ownOrder(receipt([OLD]), before, async () => [], [{ dishId: 7, quantity: 1 }])).toEqual({ why: 'none' });
  });
});

describe('标记随下单一起发', () => {
  it('只带标了的；加料不带（服务端让它跟着主菜）', () => {
    expect(sentFlags({ dishId: 7, quantity: 1, hold: true, urgent: false })).toEqual({ hold: true });
    expect(sentFlags({ dishId: 7, quantity: 1 })).toEqual({});
    expect(sentFlags({ dishId: 8, quantity: 1, addonOf: 'k1', takeaway: true })).toEqual({});
  });
  it('给店员看的一句按份数数，加料不算', () => {
    expect(
      marksText(
        [
          { dishId: 7, quantity: 2, urgent: true },
          { dishId: 7, quantity: 1, hold: true, takeaway: true },
          { dishId: 8, quantity: 1, addonOf: 'k1', hold: true },
        ],
        '杯',
      ),
    ).toBe('等叫 1 杯、加急 2 杯、打包 1 杯，下单时一起标上了');
    expect(marksText([{ dishId: 7, quantity: 1 }], '道')).toBe('');
  });
});

describe('下单以后：报这一单', () => {
  beforeEach(() => post.mockReset());
  const base = { pending: async () => [dish(51, 10, 7)], unit: '杯', check: '请在制作屏上核对' };

  it('认出来：交回这一单（取餐号），说一句标了什么；不再补标', async () => {
    const r = await afterPlaced({ ...base, before, receipt: async () => receipt([OLD, order('K2', [10], 21)]), sent: [{ dishId: 7, quantity: 1, hold: true }] });
    expect(post).not.toHaveBeenCalled();
    expect(r.order?.pickup?.no).toBe(21);
    expect(r.marks).toBe('等叫 1 杯，下单时一起标上了');
  });

  it('认不出：不标、不报取餐号，请店员核对', async () => {
    const r = await afterPlaced({
      ...base,
      before,
      pending: async () => [dish(61, 11, 7), dish(62, 12, 7)],
      receipt: async () => receipt([OLD, order('K2', [11], 22), order('K3', [12], 23)]),
      sent: [{ dishId: 7, quantity: 1, hold: true }],
    });
    expect(post).not.toHaveBeenCalled();
    expect(r.order).toBeNull();
    expect(r.marks).toContain('分不出哪一单是这一次的');
    expect(r.marks).toContain('等叫 1 杯，下单时一起标上了');
  });

  it('认不出也没有标记：照样说一句，取餐号请店员核对（不悄悄不报）', async () => {
    const r = await afterPlaced({
      ...base,
      before,
      pending: async () => [dish(61, 11, 7), dish(62, 12, 7)],
      receipt: async () => receipt([OLD, order('K2', [11], 22), order('K3', [12], 23)]),
      sent: [{ dishId: 7, quantity: 1 }],
    });
    expect(r).toEqual({ order: null, marks: '这一单没认出来（同时还有别的单下给这位客人，分不出哪一单是这一次的），取餐号请在制作屏上核对' });
  });

  it('下单后没找到多出来的那张：说「没找到」，不说别的终端', async () => {
    const r = await afterPlaced({ ...base, before, receipt: async () => receipt([OLD]), sent: [{ dishId: 7, quantity: 1, hold: true }] });
    expect(r.order).toBeNull();
    expect(r.marks).toContain('下单后没在点菜单里找到这一单');
    expect(r.marks).not.toContain('别的单');
  });

  it('下单前没取到点菜单：取餐号照报最后一单（一台终端就是这一单），标记随下单已经标上', async () => {
    const r = await afterPlaced({ ...base, before: null, receipt: async () => receipt([OLD, order('K2', [10], 31)]), sent: [{ dishId: 7, quantity: 1, urgent: true }] });
    expect(r.order?.pickup?.no).toBe(31);
    expect(r.marks).toBe('加急 1 杯，下单时一起标上了');
    const quiet = await afterPlaced({ ...base, before: null, receipt: async () => receipt([OLD, order('K2', [10], 31)]), sent: [{ dishId: 7, quantity: 1 }] });
    expect(quiet.marks).toBe('');
    expect(quiet.order?.orderNo).toBe('K2');
    const blind = await afterPlaced({ ...base, before: null, receipt: async () => Promise.reject(new Error('断网')), sent: [{ dishId: 7, quantity: 1 }] });
    expect(blind.order).toBeNull();
    expect(blind.marks).toContain('取餐号请在制作屏上核对');
    expect(post).not.toHaveBeenCalled();
  });
});
