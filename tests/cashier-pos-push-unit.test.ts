// 收银台推单到 POS 刷卡（docs/ALLINPAY.md 第 7 节）：PR #871 审查的两条 P1。秒级，不连数据库。
//   · 买单不离场：推单刷的卡不能替留下的手牌先付（服务端 peelStays），推单金额先留出他们还没收到的那份，不能刷了卡才在结账时被拒；
//   · 刷新页面以后：已经在 POS 上刷成、还没入账的那一笔能接回这次结账（只接这几张手牌推的、没用过、不超过还差的）。
import { expect } from 'vitest';
import { test } from './steps';
import type { PayTxView } from '../src/shared/integrations';
import { posPushCap, reusablePosTxs, stayShortCents } from '../src/client/features/frontline/cashierDeskPosModel';

const tx = (id: number, extra: Partial<PayTxView> = {}): PayTxView => ({
  id,
  outTradeNo: `POS${id}`,
  provider: 'bank_card',
  purpose: 'checkout',
  amountCents: 10_000,
  status: 'paid',
  providerTradeNo: `REF${id}`,
  paidAt: '2026-12-19T03:00:00.000Z',
  failReason: null,
  refundCents: 0,
  consumed: null,
  scope: { visitIds: [1, 2], tagCodes: ['A01', 'A02'], tableSessionIds: [], tableNames: [] },
  staffId: 1,
  staffName: '演示·收银',
  createdAt: '2026-12-19T03:00:00.000Z',
  refunds: [],
  pos: { cashId: 'C1', terminalName: '前台 POS', waiting: false, cardTail: '1234', traceNo: '000001', issuer: null } as PayTxView['pos'],
  ...extra,
});

test('买单不离场：推单金额先留出他们还没收到的那份', async ({ step }) => {
  await step('没有买单不离场的：照还差的全推', () => {
    expect(stayShortCents(0, [], [])).toBe(0);
    expect(posPushCap(20_000, 0)).toBe(20_000);
  });
  await step('离场 ¥100 + 买单不离场 ¥100、还没收：最多推 ¥100', () => {
    const short = stayShortCents(10_000, [], []);
    expect(short).toBe(10_000);
    expect(posPushCap(20_000, short)).toBe(10_000);
  });
  await step('现金、微信、手输参考号的银行卡先收了他们那份：照还差的全推', () => {
    const rows = [{ method: 'cash' }, { method: 'wechat', payTx: { id: 7 } }, { method: 'bank_card' }];
    expect(stayShortCents(10_000, rows, [3_000, 4_000, 3_000])).toBe(0);
    expect(posPushCap(10_000, 0)).toBe(10_000);
  });
  await step('押金抵扣、港元、储值、POS 推单刷的卡不算替他们付了', () => {
    const rows = [{ method: 'cash', deposit: 'YJ001' }, { method: 'cash', hkd: true }, { method: 'wallet' }, { method: 'bank_card', payTx: { id: 9 } }];
    expect(stayShortCents(10_000, rows, [2_000, 2_000, 2_000, 2_000])).toBe(10_000);
  });
  await step('只剩他们那份没收：不能推（0）；金额读不出来的行不算', () => {
    expect(posPushCap(10_000, 10_000)).toBe(0);
    expect(posPushCap(5_000, 10_000)).toBe(0);
    expect(stayShortCents(10_000, [{ method: 'cash' }], [null])).toBe(10_000);
  });
});

test('刷新页面以后：已经刷成、还没入账的 POS 刷卡能接回这次结账', async ({ step }) => {
  const scope = { visitIds: [2], payRemain: 20_000, attached: [] as number[] };
  await step('这几张手牌推的、刷成了、没入账：能接', () => {
    expect(reusablePosTxs([tx(1)], scope).map((t) => t.id)).toEqual([1]);
  });
  await step('别的手牌推的、扫码收的、还在等的、已经入账的、退过的、超过还差的、已经记在收款里的：不接', () => {
    const list = [
      tx(2, { scope: { visitIds: [8], tagCodes: ['B08'], tableSessionIds: [], tableNames: [] } }),
      tx(3, { provider: 'wechat' }),
      tx(4, { status: 'paying' }),
      tx(5, { consumed: { kind: 'checkout', id: 1, docNo: 'JZ001' } as PayTxView['consumed'] }),
      tx(6, { refundCents: 100 }),
      tx(7, { amountCents: 30_000 }),
      tx(8, { scope: null }),
      tx(9, { purpose: 'recharge' }),
      tx(10),
    ];
    expect(reusablePosTxs(list, { ...scope, attached: [10] })).toEqual([]);
  });
});
