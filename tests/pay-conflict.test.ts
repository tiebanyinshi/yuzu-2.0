// 防并发第一期 BK2–BK5（店主 2026-12-22，docs/PENDING_DECISIONS.md「防并发」）：同一手牌、桌台的钱只能一处收。
//   模拟的付款码（tests/helpers.ts 的配置）：尾号 2222 要输密码（先停在「支付中」），其余直接到账。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStaff } from '../src/server/modules/staff';
import { api, login, mapItems, PASSWORD, setup, type TestContext } from './helpers';
import { checkinTag, seqTag, postCheckout, addItem } from './desk-kit';

let ctx: TestContext;
let other: string;
let duty: string;
let tagNo = 0;
let seq = 0;

const enter = async () => (await checkinTag(ctx, seqTag('Q', ++tagNo))).id;
const scan = (who: string, visitIds: number[], amountCents: number, extra: Record<string, unknown> = {}, tail = '5200') => {
  seq += 1;
  return api(ctx.app, who, 'POST', '/api/pay/terminal', {
    clientKey: randomUUID(),
    provider: 'wechat',
    purpose: 'checkout',
    authCode: `1345${String(Date.now() + seq).slice(-10)}${tail}`,
    amountCents,
    visitIds,
    ...extra,
  });
};

beforeAll(async () => {
  ctx = await setup();
  for (const [username, displayName, role] of [
    ['qother', '收银小李', 'clerk'],
    ['qduty', '值班老周', 'duty_manager'],
  ] as const)
    await createStaff(ctx.sql, { username, displayName, role, password: PASSWORD, mustChangePassword: false });
  other = await login(ctx.app, 'qother');
  duty = await login(ctx.app, 'qduty');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  for (const t of [ctx.clerk, other, duty]) expect((await api(ctx.app, t, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
}, 60_000);
afterAll(async () => ctx?.close());

describe('同一手牌只能一处收款', () => {
  it('两台机器同时发起：只成一笔', async () => {
    const v = await enter();
    const rs = await Promise.all([scan(ctx.clerk, [v], 100), scan(other, [v], 100)]);
    expect(rs.map((r) => r.status).sort(), JSON.stringify(rs.map((r) => r.body))).toEqual([201, 409]);
    expect(rs.find((r) => r.status === 409)!.body.error.code).toBe('PAY_TX_CONFLICT');
  });

  it('还在支付中：同一个人换一台机器再收也拦，撤销以后才能收；原编号重提照旧拿回原来那笔', async () => {
    const v = await enter();
    const key = randomUUID();
    const body = { clientKey: key, authCode: '134500000000002222' };
    const a = await scan(ctx.clerk, [v], 100, body);
    expect(a.body.status, JSON.stringify(a.body)).toBe('paying');
    const b = await scan(ctx.clerk, [v], 200);
    expect(b.body.error).toMatchObject({ code: 'PAY_TX_CONFLICT', details: { txs: [{ id: a.body.id, status: 'paying' }] } });
    const again = await scan(ctx.clerk, [v], 100, body);
    expect([again.status, again.body.id]).toEqual([200, a.body.id]);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/pay/terminal/${a.body.id}/cancel`, {})).status).toBe(200);
    expect((await scan(ctx.clerk, [v], 200)).status).toBe(201);
  });

  it('到账没入账：自己分几笔收不拦，别人要先接上；页面带了已记的几笔时，漏掉的自己的也拦；别的手牌不受影响', async () => {
    const [v, w] = [await enter(), await enter()];
    const a = await scan(ctx.clerk, [v], 100);
    const b = await scan(ctx.clerk, [v], 100);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect((await scan(other, [v], 100)).body.error.code).toBe('PAY_TX_CONFLICT');
    // 合并结账里带着这一张也算
    expect((await scan(other, [v, w], 100)).body.error.code).toBe('PAY_TX_CONFLICT');
    expect((await scan(other, [w], 100)).status).toBe(201);
    expect((await scan(ctx.clerk, [v], 100, { attachedTxIds: [a.body.id] })).body.error).toMatchObject({ code: 'PAY_TX_CONFLICT', details: { txs: [{ id: b.body.id }] } });
    expect((await scan(other, [v], 100, { attachedTxIds: [a.body.id, b.body.id] })).status).toBe(201);
  });

  it('另一边正锁着这张手牌（结账中）：排在后面，结完了就不收', async () => {
    const v = await enter();
    let waiting!: ReturnType<typeof scan>;
    await ctx.sql.begin(async (tx) => {
      await tx`SELECT id FROM visits WHERE id = ${v} FOR UPDATE`;
      waiting = scan(other, [v], 100);
      let done = false;
      void waiting.then(() => (done = true));
      await new Promise((r) => setTimeout(r, 300));
      expect(done).toBe(false);
    });
    expect((await waiting).status).toBe(201);
  });
});

describe('有没处理的钱不能结账', () => {
  const total = async (v: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${v}`)).body.totalAmount as number;
  const pay = (v: number, expectedTotal: number, payments: unknown[], extra: Record<string, unknown> = {}) => postCheckout(ctx, [v], expectedTotal, payments, extra, other);
  const grant = (v: number, txIds: number[]) =>
    api(ctx.app, other, 'POST', '/api/auth/authorize', {
      purpose: 'pay_conflict',
      scope: { visitIds: [v], txIds, reason: '客人坚持付现金，扫码的另退' },
      mode: 'password',
      username: 'qduty',
      password: PASSWORD,
    });

  it('扫码到账了又全收现金：拦；接上那一笔就能结', async () => {
    const v = await enter();
    const due = await total(v);
    const t = await scan(ctx.clerk, [v], 100);
    const cash = await pay(v, due, [{ method: 'cash', amount: due, ref: '' }]);
    expect(cash.body.error).toMatchObject({ code: 'PAY_TX_PENDING', details: { txs: [{ id: t.body.id }] } });
    const ok = await pay(v, due, [
      { method: 'wechat', amount: 100, ref: '', payTxId: t.body.id },
      { method: 'cash', amount: due - 100, ref: '' },
    ]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it('退回客人以后能收现金结', async () => {
    const v = await enter();
    const due = await total(v);
    const t = await scan(ctx.clerk, [v], 100);
    expect((await api(ctx.app, duty, 'POST', `/api/pay/terminal/${t.body.id}/refund`, { clientKey: randomUUID(), reason: '改付现金' })).status).toBe(200);
    expect((await pay(v, due, [{ method: 'cash', amount: due, ref: '' }])).status).toBe(200);
  });

  it('值班经理授权放行：只放过授权时看到的几笔，原因进审计，那笔钱留在待处理里', async () => {
    const v = await enter();
    const due = await total(v);
    const cash = [{ method: 'cash', amount: due, ref: '' }];
    const a = await scan(ctx.clerk, [v], 100);
    const g1 = await grant(v, [a.body.id]);
    expect(g1.status, JSON.stringify(g1.body)).toBeLessThan(300);
    const b = await scan(ctx.clerk, [v], 200);
    const late = await pay(v, due, cash, { payConflictGrantId: g1.body.grantId });
    expect(late.body.error.code, JSON.stringify(late.body)).toBe('GRANT_SCOPE');
    const g2 = await grant(v, [a.body.id, b.body.id]);
    const ok = await pay(v, due, cash, { payConflictGrantId: g2.body.grantId });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const [log] = await ctx.sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM audit_logs WHERE action = 'pay_terminal' AND detail->>'op' = 'conflict_pass' ORDER BY id DESC LIMIT 1`;
    expect(log!.detail).toMatchObject({ txIds: [a.body.id, b.body.id], approverName: '值班老周', reason: '客人坚持付现金，扫码的另退' });
    const open = (await api(ctx.app, other, 'GET', '/api/pay/terminal/open')).body as { id: number }[];
    expect(open.map((t) => t.id)).toEqual(expect.arrayContaining([a.body.id, b.body.id]));
  });

  it('桌台同一套：别人在收的拦，收了没入账的不能另收现金结', async () => {
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true })).status).toBe(200);
    const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '冲突热菜' });
    const stationId = st.body.stations.find((x: { name: string }) => x.name === '冲突热菜').id;
    const itemId = await addItem(ctx, { name: '冲突炒饭', category: '冲突餐饮', price: 2800 });
    await mapItems(ctx, [{ id: itemId, stationId }]);
    const table = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: '冲1' });
    const tableId = table.body.tables.find((x: { name: string }) => x.name === '冲1').id;
    const table2 = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: '冲2' });
    const tableId2 = table2.body.tables.find((x: { name: string }) => x.name === '冲2').id;
    const opened = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId, guests: 2 });
    const sid = opened.body.id as number;
    const order = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${sid}/orders`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal: 2800 });
    expect(order.status, JSON.stringify(order.body)).toBe(200);
    const table1 = { visitIds: undefined, tableSessionIds: [sid] };
    const rs = await Promise.all([scan(ctx.clerk, [], 2800, table1), scan(other, [], 2800, table1)]);
    expect(rs.map((r) => r.status).sort(), JSON.stringify(rs.map((r) => r.body))).toEqual([201, 409]);
    const t = rs.find((r) => r.status === 201)!.body;
    const settle = (payments: unknown[]) => api(ctx.app, other, 'POST', '/api/dining/tables/checkout', { clientKey: randomUUID(), sessionIds: [sid], expectedTotal: 2800, payments });
    expect((await settle([{ method: 'cash', amount: 2800, ref: '' }])).body.error.code).toBe('PAY_TX_PENDING');
    const ok = await settle([{ method: 'wechat', amount: 2800, ref: '', payTxId: t.id }]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    // 撤台：别处收了没入账的也拦
    const again = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: tableId2, guests: 2 });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    await scan(ctx.clerk, [], 100, { visitIds: undefined, tableSessionIds: [again.body.id] });
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/dining/tables/sessions/${again.body.id}/cancel`, { reason: '开错台了' })).body.error?.code).toBe('PAY_TX_PENDING');
  });
});

// 复查补的（店主 2026-12-22「重新看一下这个方案有没有问题」）：原来只拦了发起扫码与结账，钱从别的入口进来、或把单子撤了的照样漏
describe('别的收钱入口也拦（防并发 BK4）', () => {
  const cash = (v: number, amount: number) => ({ clientKey: randomUUID(), amount, method: 'cash', reason: '先付当前消费', kind: 'current_bill_prepay', visitId: v });
  const prepay = (v: number, extra: Record<string, unknown> = {}) => {
    const { visitId, ...body } = cash(v, 100);
    return api(ctx.app, other, 'POST', `/api/frontdesk/visits/${visitId}/deposits`, { ...body, ...extra });
  };
  const held = async (v: number) => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM tag_deposits WHERE visit_id = ${v}`)[0]!.n;
  const due = async (v: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${v}`)).body.totalAmount as number;
  const stayDue = async (v: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${v}/prepay-quote`)).body.currentDueCents as number;
  const paying = async (v: number) => {
    const t = await scan(ctx.clerk, [v], 100, {}, '2222');
    expect(t.body.status, JSON.stringify(t.body)).toBe('paying');
    return t.body.id as number;
  };

  it('F8 预付：别处在收的拦，撤销以后能收；固定押金不是这张单的钱，不拦', async () => {
    const v = await enter();
    const t = await paying(v);
    const no = await prepay(v);
    expect(no.body.error, JSON.stringify(no.body)).toMatchObject({ code: 'PAY_TX_PENDING', details: { txs: [{ id: t, status: 'paying' }] } });
    expect(no.body.error.message).toContain('没有收预付');
    expect(await held(v)).toBe(0);
    expect((await prepay(v, { kind: 'deposit', reason: '外出押金' })).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/pay/terminal/${t}/cancel`, {})).status).toBe(200);
    expect((await prepay(v)).status).toBe(200);
    expect(await held(v)).toBe(2);
  });

  it('几张一起预付：有一张别处在收，整笔不收', async () => {
    const [v, w] = [await enter(), await enter()];
    await paying(w);
    const r = await api(ctx.app, other, 'POST', '/api/frontdesk/deposits/split', {
      clientKey: randomUUID(),
      method: 'cash',
      reason: '先付当前消费',
      items: [
        { visitId: v, amount: 100 },
        { visitId: w, amount: 100 },
      ],
    });
    expect(r.body.error?.code, JSON.stringify(r.body)).toBe('PAY_TX_PENDING');
    expect([await held(v), await held(w)]).toEqual([0, 0]);
  });

  it('锁牌外出收预付：一张、几张都拦；只锁牌不收钱的不拦；接上那一笔就能收', async () => {
    const v = await enter();
    const t = await scan(ctx.clerk, [v], await stayDue(v));
    const single = await api(ctx.app, other, 'POST', `/api/frontdesk/visits/${v}/away-lock`, {
      clientKey: randomUUID(),
      minutes: null,
      keepAt: 'desk',
      deposit: { amount: 100, method: 'cash', kind: 'current_bill_prepay' },
    });
    expect(single.body.error?.code, JSON.stringify(single.body)).toBe('PAY_TX_PENDING');
    const amount = await stayDue(v);
    const batch = (payments: unknown[] | undefined) =>
      api(ctx.app, other, 'POST', '/api/frontdesk/away-locks/batch', {
        clientKey: randomUUID(),
        minutes: null,
        keepAt: 'desk',
        items: [{ visitId: v, amount: payments ? amount : 0 }],
        ...(payments ? { payments } : {}),
      });
    expect((await batch([{ method: 'cash', amount, ref: '' }])).body.error?.code).toBe('PAY_TX_PENDING');
    expect(await held(v)).toBe(0);
    const ok = await batch([{ method: 'wechat', amount, ref: '', payTxId: t.body.id }]);
    expect(ok.status, JSON.stringify(ok.body)).toBeLessThan(300);
    const w = await enter();
    await paying(w);
    const lockOnly = await api(ctx.app, other, 'POST', `/api/frontdesk/visits/${w}/away-lock`, { clientKey: randomUUID(), minutes: null, keepAt: 'desk', deposit: null });
    expect(lockOnly.status, JSON.stringify(lockOnly.body)).toBe(200);
  });

  it('买单不离场的那张别处在收：整笔不结；为它扫的那一笔接上就能结', async () => {
    const [a, b] = [await enter(), await enter()];
    const [dueA, stay] = [await due(a), await stayDue(b)];
    const t = await scan(ctx.clerk, [b], 100);
    const settle = (payments: unknown[]) =>
      api(ctx.app, other, 'POST', '/api/frontdesk/checkouts', { clientKey: randomUUID(), visitIds: [a], expectedTotal: dueA, payments, stays: [{ visitId: b, amount: stay }] });
    const no = await settle([{ method: 'cash', amount: dueA + stay, ref: '' }]);
    expect(no.body.error, JSON.stringify(no.body)).toMatchObject({ code: 'PAY_TX_PENDING', details: { txs: [{ id: t.body.id }] } });
    const ok = await settle([
      { method: 'wechat', amount: 100, ref: '', payTxId: t.body.id },
      { method: 'cash', amount: dueA + stay - 100, ref: '' },
    ]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it('客人正在付、或收了没入账：不能撤销手牌；退回以后能撤', async () => {
    const v = await enter();
    const cancel = () => api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/visits/${v}/cancel`, { reason: '开错牌了' });
    const t = await scan(ctx.clerk, [v], 100);
    const no = await cancel();
    expect(no.body.error, JSON.stringify(no.body)).toMatchObject({ code: 'PAY_TX_PENDING', details: { txs: [{ id: t.body.id }] } });
    expect((await api(ctx.app, duty, 'POST', `/api/pay/terminal/${t.body.id}/refund`, { clientKey: randomUUID(), reason: '开错牌退回' })).status).toBe(200);
    expect((await cancel()).status).toBe(200);
  });
});
