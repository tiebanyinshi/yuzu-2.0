// 下单以后认出「这一次」下的出品单（Codex 审查 e758adc）：只多一张就是它；多了几张按主菜的组成认；认不出不报取餐号。
// 8.3.46 起等叫 / 加急 / 打包随下单一起发（sentFlags），下单以后不再补标（不再调 /api/dining/items/flags）。
// 新版点单、吧台共用 src/client/features/frontline/placedOrder.ts。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { test } from './steps';
import type { DiningGuest, DiningReceipt, DiningReceiptOrder, PendingDish, TableSessionDetail } from '../src/shared/dining';

const { post } = vi.hoisted(() => ({ post: vi.fn<(url: string, body: unknown) => Promise<unknown>>() }));
vi.mock('../src/client/lib/api', async (orig) => ({ ...(await orig<typeof import('../src/client/lib/api')>()), api: { post: (url: string, body: unknown) => post(url, body) } }));

const { afterPlaced, marksText, orderFound, orderNosOf, ownOrder, recoveredOrder, sentFlags } = await import('../src/client/features/frontline/placedOrder');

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

  test('并发下单和出品单缺失时的归属', async ({ step }) => {
    await step('别的终端同时下了别的饮品：按主菜的组成认出自己这一单（加料不算）', async () => {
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
    await step('两台同时下了一模一样的：分不出，交回原因（不猜）', async () => {
      const pending = async () => [dish(31, 6, 7), dish(32, 7, 7)];
      expect(await ownOrder(receipt([OLD, order('K2', [6]), order('K3', [7])]), before, pending, [{ dishId: 7, quantity: 1 }])).toEqual({ why: 'ambiguous' });
    });
    await step('一张都没多出来：交回原因', async () => {
      expect(await ownOrder(receipt([OLD]), before, async () => [], [{ dishId: 7, quantity: 1 }])).toEqual({ why: 'none' });
    });
  });
});

test('标记随下单一起发', async ({ step }) => {
  await step('只带标了的；加料不带（服务端让它跟着主菜）', () => {
    expect(sentFlags({ dishId: 7, quantity: 1, hold: true, urgent: false })).toEqual({ hold: true });
    expect(sentFlags({ dishId: 7, quantity: 1 })).toEqual({});
    expect(sentFlags({ dishId: 8, quantity: 1, addonOf: 'k1', takeaway: true })).toEqual({});
  });
  await step('给店员看的一句按份数数，加料不算', () => {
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
  const base = { pending: async () => [dish(50, 1, 8), dish(51, 10, 7)], unit: '杯', check: '请在制作屏上核对' };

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

  test('缺下单前的点菜单或事后查回：两台给同一位客人下单', async ({ step }) => {
    const first = order('K1', [1], 12);
    const second = order('K2', [2], 13);
    const opts = { ...base, before: null, receipt: async () => receipt([first, second]), sent: [{ dishId: 7, quantity: 1, urgent: true }] };
    await step('本笔是较早的 K1，不能报 K2', async () => {
      const r = await afterPlaced({ ...opts, pending: async () => [dish(11, 1, 7), dish(12, 2, 8)] });
      expect(r.order).toEqual(first);
      expect(r.marks).toBe('加急 1 杯，下单时一起标上了');
    });
    await step('手牌回复带全了明细就直接核对，房态优先用返回的出品单号', async () => {
      const pending = vi.fn(async () => []);
      const guest = { pending: [dish(11, 1, 7), dish(12, 2, 8)] } as DiningGuest;
      expect((await afterPlaced({ ...opts, result: guest, pending })).order).toEqual(first);
      const room = { order: { orderNo: 'K1' } } as import('../src/shared/room-orders').RoomOrderResult;
      expect((await afterPlaced({ ...opts, result: room, pending })).order).toEqual(first);
      expect(pending).not.toHaveBeenCalled();
    });
    await step('同桌同款查回，按原编号认出本单，编号对不上不取别单', async () => {
      const session = {
        lines: [
          { postKey: 'a', kitchen: { orderNo: 'K1' } },
          { postKey: 'b', kitchen: { orderNo: 'K2' } },
        ],
      } as TableSessionDetail;
      const result = orderFound({ found: true, type: 'table_post', session });
      expect((await afterPlaced({ ...opts, result, key: 'a' })).order).toEqual(first);
      expect((await afterPlaced({ ...opts, result, key: 'missing' })).order).toBeNull();
    });
    await step('查回用原请求和同一编号的快照，不能拿别笔菜篮或把加料当主菜', async () => {
      const op = {
        key: 'a',
        url: '/api/dining/orders',
        body: {
          clientKey: 'a',
          lines: [
            { itemId: 7, quantity: 1, urgent: true },
            { itemId: 8, quantity: 1, addonOf: 0 },
          ],
        },
      };
      const submitted = { key: 'a', before: new Set(['K0']), sent: opts.sent };
      expect(recoveredOrder(op, submitted)).toEqual(submitted);
      const restored = recoveredOrder(op, { ...submitted, key: 'b' });
      expect(restored.before).toBeNull();
      expect(restored.sent).toEqual([...opts.sent, { dishId: 8, quantity: 1, addonOf: '0' }]);
      const r = await afterPlaced({
        ...opts,
        ...restored,
        result: orderFound({ found: true, type: 'dining_order', visitId: 5 }),
        receipt: async () => receipt([order('K1', [1, 3], 12), second]),
        pending: async () => [dish(11, 1, 7), dish(12, 2, 8), dish(13, 3, 8, 1, 1)],
      });
      expect(r.order?.pickup?.no).toBe(12);
      expect(r.marks).toBe('加急 1 杯，下单时一起标上了');
    });
    await step('同款、明细缺失或只有一张但内容不符，都不选单', async () => {
      for (const pending of [[dish(11, 1, 7), dish(12, 2, 7)], [dish(12, 2, 7)], []]) {
        const r = await afterPlaced({ ...opts, pending: async () => pending });
        expect(r.order).toBeNull();
        expect(r.marks).toContain('请在制作屏上核对');
        expect(r.marks).toContain('加急 1 杯，下单时一起标上了');
      }
      const other = await afterPlaced({ ...opts, receipt: async () => receipt([second]), pending: async () => [dish(12, 2, 8)] });
      expect(other.order).toBeNull();
      expect(other.marks).toContain('请在制作屏上核对');
    });
    expect(post).not.toHaveBeenCalled();
  });

  it('下单前没取到点菜单：只报能对上明细的单，保留标记和断网提示', async () => {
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
