// Batch 3 · S3.1–S3.3：门票 12 小时跳档、单牌与同行合并结账、结清才能离店、会员储值同事务扣款、团购券防重、反结账。
// G3 复测：结账生成的储值消费不能在会员这里单独撤销；储值只能用本次结账客人里的会员支付。
// 用 ctx.at 指定业务发生时间来模拟「在店 N 小时」。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { splitDeduction } from '../src/shared/deduction';
import { ticketPrice, ticketSegments, ticketTierLabel } from '../src/shared/checkout';
import type { Actor } from '../src/server/lib/context';
import { insertGrant } from '../src/server/auth/grants';
import { checkout, type CheckoutInputData } from '../src/server/modules/frontdesk/checkout';
import { previewCheckout } from '../src/server/modules/frontdesk/checkout-preview';
import { loadRoomCenterRules } from '../src/server/modules/room-center-fees';
import { checkin } from '../src/server/modules/frontdesk/visits';
import { api, consumeBody, createMember, rechargeBody, setup, type TestContext } from './helpers';
import { addItem } from './desk-kit';

// 店主 2026-12-04「免票和降档也放开」：8.3.50 起免票、改便宜的票种、门票降档不用授权（TICKET_AUTH_ENABLED 关着，见 tests/ticket-auth-off-v8350.test.ts）；
// 这里核对的是开关打开时的老规矩（以后要用改回 true），所以在这个文件里打开
vi.mock('../src/shared/grants', async (orig) => ({ ...(await orig<typeof import('../src/shared/grants')>()), TICKET_AUTH_ENABLED: true }));

const H = 3_600_000;
let ctx: TestContext;
let clerk: Actor;
let deps: { sql: TestContext['sql']; config: TestContext['config'] };
let tickets: Record<string, number>;
let scrub: number;

const checks = async () => {
  const fd = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { key: string; ok: boolean; label: string; detail: string }[];
  for (const c of fd) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
  const today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
  const st = (await api(ctx.app, ctx.owner, 'GET', `/api/settlements/${today}`)).body;
  for (const c of st.checks as { ok: boolean; label: string; detail: string }[]) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};
/** 在 at 时刻接待一位客人，返回来访 id */
const enter = async (tagCode: string, at: Date, extra: Record<string, unknown> = {}) => {
  const r = await checkin(deps, { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male', ...extra }] }, { actor: clerk, at });
  return r.visits[0]!.id;
};
const pay = (visitIds: number[], expectedTotal: number, payments: CheckoutInputData['payments'], at = new Date(), extra: Partial<CheckoutInputData> = {}) =>
  checkout(deps, { clientKey: randomUUID(), visitIds, expectedTotal, payments, ...extra }, { actor: clerk, at });
const tagState = async (code: string) =>
  (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM visits v JOIN hand_tags t ON t.id = v.tag_id WHERE t.code = ${code} AND v.status = 'open'`)[0]!.n;

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  clerk = { id: ctx.clerkId, username: 'clerk', displayName: '测试店员', role: 'clerk', duties: [], mustChangePassword: false };
  const res = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'A', from: 1, to: 40, width: 3, zone: 'male' });
  expect(res.status).toBe(200);
  const types = (await api(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/ticket-types')).body as { id: number; name: string }[];
  tickets = Object.fromEntries(types.map((t) => [t.name, t.id]));
  scrub = await addItem(ctx, { name: '搓澡', category: '洗浴', price: 6800 });
});
afterAll(async () => ctx.close());

describe('门票 12 小时跳档（附录 B）', () => {
  it('段数与票价：不含餐 499 → 599 → 1098 → 1198 → 1697', () => {
    const t = { price12h: 49900, price24h: 59900 };
    const at = (h: number) => ticketPrice(t, ticketSegments(h * H, 0));
    expect([at(0), at(11.99), at(12), at(12.01), at(24), at(24.5), at(36), at(36.1), at(48), at(48.1)]).toEqual([49900, 49900, 49900, 59900, 59900, 109800, 109800, 119800, 119800, 169700]);
    expect(ticketTierLabel(3)).toBe('24 小时档 + 12 小时档');
    expect(ticketTierLabel(4)).toBe('24 小时档 × 2');
    // 宽限 15 分钟：12 小时 10 分仍是 12 小时档，12 小时 16 分跳档
    expect(ticketSegments(12 * H + 10 * 60_000, 15)).toBe(1);
    expect(ticketSegments(12 * H + 16 * 60_000, 15)).toBe(2);
  });

  it('内置店主确认的票种；接待默认「不含餐」，可改票种（留痕）', async () => {
    expect(Object.keys(tickets)).toEqual(['不含餐', '含餐门票', '全日自助餐', '儿童免票（1 米以下）']);
    const id = await enter('A001', new Date());
    const v = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}`)).body;
    expect(v.ticket).toMatchObject({ name: '不含餐', price12h: 49900, price24h: 59900, segments: 1, amount: 49900 });
    const changed = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${id}/ticket`, { ticketTypeId: tickets['全日自助餐'] });
    expect(changed.body.ticket).toMatchObject({ name: '全日自助餐', amount: 99900 });
    expect(changed.body.history.some((h: { kind: string }) => h.kind === 'ticket')).toBe(true);
  });

  it('改票价只影响之后选定的客人（接待时留存票价）', async () => {
    const before = await enter('A002', new Date());
    const put = await api(ctx.app, ctx.owner, 'PUT', `/api/frontdesk/ticket-types/${tickets['不含餐']}`, { name: '不含餐', price12h: 52900, price24h: 62900, isDefault: true, sortOrder: 10 });
    expect(put.status).toBe(200);
    const after = await enter('A003', new Date());
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${before}`)).body.ticket.amount).toBe(49900);
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${after}`)).body.ticket.amount).toBe(52900);
    await api(ctx.app, ctx.owner, 'PUT', `/api/frontdesk/ticket-types/${tickets['不含餐']}`, { name: '不含餐', price12h: 49900, price24h: 59900, isDefault: true, sortOrder: 10 });
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/ticket-types', { name: '店员不能加', price12h: 1, price24h: 1 })).status).toBe(403);
  });
});

describe('结账', () => {
  it('单牌现金结账：门票按在店 13 小时跳到 24 小时档，账单结清、手牌释放', async () => {
    const t0 = new Date(Date.now() - 13 * H);
    const id = await enter('A010', t0);
    const post = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${id}/charges`, { clientKey: randomUUID(), lines: [{ itemId: scrub, quantity: 1 }], expectedTotal: 6800 });
    expect(post.status).toBe(200);
    const preview = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${id}`)).body;
    expect(preview.visits[0].ticket).toMatchObject({ segments: 2, amount: 59900, tierLabel: '24 小时档' });
    expect(preview.totalAmount).toBe(66700);

    // 少收、多收、应收与确认时不同：都拒绝
    await expect(pay([id], 66700, [{ method: 'cash', amount: 60000 }])).rejects.toMatchObject({ code: 'NOT_SETTLED' });
    await expect(pay([id], 60000, [{ method: 'cash', amount: 60000 }])).rejects.toMatchObject({ code: 'PRICE_CHANGED' });

    const done = await pay([id], 66700, [{ method: 'wechat', amount: 66700, ref: 'WX1234' }]);
    expect(done).toMatchObject({ status: 'completed', totalAmount: 66700 });
    // 门票和价目项目共存时，用同一张单对照原分摊函数。让函数只写临时表，不改已落账的快照。
    await ctx.sql.begin(async (tx) => {
      await tx`CREATE TEMP TABLE checkout_items (LIKE public.checkout_items INCLUDING ALL) ON COMMIT DROP`;
      await tx`SELECT yuzu_snapshot_checkout_items(${done.id}, true)`;
      const reference = await tx`SELECT * FROM pg_temp.checkout_items ORDER BY category, name`;
      expect(reference).toHaveLength(2);
      expect(await tx`SELECT * FROM public.checkout_items WHERE checkout_id = ${done.id} ORDER BY category, name`).toEqual(reference);
    });
    expect(done.bills[0]).toMatchObject({ ticketName: '不含餐', ticketSegments: 2, ticketAmount: 59900, amount: 66700 });
    expect(await tagState('A010')).toBe(0);
    const v = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}`)).body;
    expect(v.status).toBe('settled');
    expect(v.lines.find((l: { name: string }) => l.name.startsWith('门票'))).toMatchObject({ amount: 59900 });
    // 已结束的来访不能再挂账、不能再结账
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${id}/charges`, { clientKey: randomUUID(), lines: [{ itemId: scrub, quantity: 1 }], expectedTotal: 6800 })).status).toBe(409);
    await expect(pay([id], 0, [])).rejects.toMatchObject({ code: 'VISIT_CLOSED' });
    await checks();
  });

  it('普通来访核价、结清不枚举虫洞房型，房态中心仍补齐房型业态', async () => {
    const at = new Date();
    const id = await enter('A040', new Date(at.getTime() - H));
    const previous = ctx.sql.options.debug;
    let kinds = 0;
    let bills = 0;
    let allocations = 0;
    ctx.sql.options.debug = (_id, query) => {
      if (/unnest\(c\.business_types\)/i.test(query)) kinds++;
      if (/INSERT INTO checkout_bills\b/i.test(query)) bills++;
      if (/yuzu_snapshot_checkout_items/i.test(query)) allocations++;
    };
    try {
      const preview = await previewCheckout(deps, [id], at, undefined, { roomCheckout: true });
      expect(preview.totalAmount).toBe(49900);
      const paid = await pay([id], 49900, [{ method: 'cash', amount: 49900 }], at);
      expect(paid.totalAmount).toBe(preview.totalAmount);
      expect(bills).toBe(1);
      expect(allocations).toBe(0);
      expect(await ctx.sql`SELECT category, quantity, amount::int, discount::int FROM checkout_items WHERE checkout_id = ${paid.id}`).toEqual([
        { category: '门票', quantity: 1, amount: 49900, discount: 0 },
      ]);
      expect(kinds).toBe(0);
      const rules = await loadRoomCenterRules(ctx.sql);
      expect(Array.isArray(rules.wormhole.kindTypes)).toBe(true);
      expect(kinds).toBe(1);
    } finally {
      ctx.sql.options.debug = previous;
    }
  });

  it('普通现金单挂好门票才取当天流水号，并发办单与重提都只留下正式号码', async () => {
    const at = new Date();
    const visits = await Promise.all(['A035', 'A036', 'A037'].map((tag) => enter(tag, new Date(at.getTime() - H))));
    const keys = visits.map(() => randomUUID());
    const run = (i: number) => pay([visits[i]!], 49900, [{ method: 'cash', amount: 49900 }], at, { clientKey: keys[i]! });
    const previous = ctx.sql.options.debug;
    const order: string[] = [];
    ctx.sql.options.debug = (_id, sql) => {
      if (/INSERT INTO bill_lines\b/i.test(sql)) order.push('门票');
      if (/INSERT INTO checkout_items\b/i.test(sql)) order.push('快照');
      if (/INSERT INTO doc_counters\b/i.test(sql)) order.push('取号');
    };
    const first = await run(0).finally(() => {
      ctx.sql.options.debug = previous;
    });
    const others = await Promise.all([run(1), run(2), run(1), run(0), ...Array.from({ length: 8 }, () => run(1))]);
    for (const replay of others.slice(4)) expect(replay.checkoutNo).toBe(others[0]?.checkoutNo);
    expect(others[2]?.checkoutNo).toBe(others[0]?.checkoutNo);
    expect(others[3]?.checkoutNo).toBe(first.checkoutNo);
    const numbers = [first, ...others.slice(0, 2)].map((r) => r.checkoutNo).sort();
    expect(new Set(numbers).size).toBe(3);
    for (const no of numbers) expect(no).toMatch(/^JZ\d{8}-\d{4,}$/);
    const seq = numbers.map((no) => Number(no.split('-')[1]));
    expect(seq).toEqual([seq[0], seq[0]! + 1, seq[0]! + 2]);
    const audit =
      await ctx.sql`SELECT c.checkout_no, a.detail->>'docNo' AS recorded FROM checkouts c JOIN audit_logs a ON a.target_id=c.id::text AND a.action='frontdesk_checkout' WHERE c.client_key=ANY(${keys}::uuid[])`;
    expect(audit).toHaveLength(3);
    for (const r of audit) expect(r.recorded).toBe(r.checkoutNo);
    expect(order).toEqual(['门票', '取号', '快照']);
    await checks();
  });

  it('普通现金单取号后保存快照失败时不留半单、收款、快照或已用号码，原编号可再办', async () => {
    const at = new Date();
    const visit = await enter('A038', new Date(at.getTime() - H));
    const clientKey = randomUUID();
    const run = () => pay([visit], 49900, [{ method: 'cash', amount: 49900 }], at, { clientKey });
    const before = await ctx.sql`SELECT * FROM doc_counters WHERE doc_type = 'checkout' ORDER BY business_date`;
    await ctx.sql`CREATE FUNCTION fail_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '模拟快照失败'; END $$`;
    await ctx.sql`CREATE TRIGGER fail_snapshot BEFORE INSERT ON checkout_items FOR EACH ROW EXECUTE FUNCTION fail_snapshot()`;
    try {
      await expect(run()).rejects.toThrow(/模拟快照失败/);
      expect(await ctx.sql`SELECT 1 FROM checkouts WHERE client_key=${clientKey}`).toHaveLength(0);
      expect(await ctx.sql`SELECT * FROM doc_counters WHERE doc_type = 'checkout' ORDER BY business_date`).toEqual(before);
      expect(await tagState('A038')).toBe(1);
    } finally {
      await ctx.sql`DROP TRIGGER fail_snapshot ON checkout_items`;
      await ctx.sql`DROP FUNCTION fail_snapshot()`;
    }
    expect((await run()).checkoutNo).toMatch(/^JZ/);
    await checks();
  });

  it('同一操作编号重提返回同一张结账单', async () => {
    const id = await enter('A011', new Date(Date.now() - H));
    const key = randomUUID();
    const body = { clientKey: key, visitIds: [id], expectedTotal: 49900, payments: [{ method: 'cash' as const, amount: 49900 }] };
    const a = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', body);
    const b = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', body);
    expect(a.status).toBe(200);
    expect(b.body.checkoutNo).toBe(a.body.checkoutNo);
    const look = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/ops/${key}?type=checkout`)).body;
    expect(look).toMatchObject({ found: true, type: 'checkout', checkout: { checkoutNo: a.body.checkoutNo } });
  });

  it('儿童免票：门票 0 元不挂明细，应收 0 也能结账', async () => {
    // 接待时选免票需要值班经理及以上当场授权（R1.2，见 r1-funds.test.ts）
    const childTicket = tickets['儿童免票（1 米以下）']!;
    const grant = await insertGrant(ctx.sql, {
      purpose: 'ticket_discount',
      requestedBy: clerk.id,
      approvedBy: ctx.ownerId,
      scope: { items: [{ tagCode: 'A012', ticketTypeId: childTicket }], reason: '1 米以下儿童' },
    });
    const r = await checkin(
      deps,
      { clientKey: randomUUID(), guests: [{ tagCode: 'A012', zone: 'male', ticketTypeId: childTicket }], ticketGrantId: grant.id },
      { actor: clerk, at: new Date(Date.now() - 2 * H) },
    );
    const id = r.visits[0]!.id;
    const done = await pay([id], 0, []);
    expect(done.bills[0]).toMatchObject({ ticketAmount: 0, amount: 0 });
    expect(done.payments).toEqual([]);
  });

  it('同行合并结账：会员储值 + 团购券 + 现金；储值在同一事务生成消费单；券码不能重复登记', async () => {
    const m = await createMember(ctx, '合并结账', '19900003001');
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/recharges', rechargeBody(m.id, 100000, 10000))).status).toBe(200);
    const r = await checkin(
      deps,
      {
        clientKey: randomUUID(),
        guests: [
          { tagCode: 'A020', zone: 'male', memberId: m.id },
          { tagCode: 'A021', zone: 'male' },
        ],
      },
      { actor: clerk, at: new Date(Date.now() - 2 * H) },
    );
    const [a, b] = r.visits.map((v) => v.id) as [number, number];
    const preview = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${a},${b}`)).body;
    expect(preview.totalAmount).toBe(99800);
    expect(preview.members).toHaveLength(1);
    const split = splitDeduction(50000, { principal: 100000, bonus: 10000 }, 'principal_first');
    if (!split.ok) throw new Error('余额不足');
    const coupon = { method: 'coupon' as const, platform: 'meituan' as const, code: '1234 5678 9012', dealName: '不含餐 12 小时', amount: 39900 };
    const done = await pay([a, b], 99800, [
      { method: 'wallet', memberId: m.id, amount: 50000, expectedSplit: { principal: split.principal, bonus: split.bonus } },
      coupon,
      { method: 'cash', amount: 9900 },
    ]);
    expect(done.bills).toHaveLength(2);
    const wallet = done.payments.find((p) => p.method === 'wallet')!;
    expect(wallet.consumption).toMatchObject({ principal: 50000, bonus: 0, status: 'completed' });
    expect(done.payments.find((p) => p.method === 'coupon')!.coupon).toMatchObject({ code: '123456789012', status: 'active' });
    const [k] = await ctx.sql<{ checkoutId: number; totalAmount: number }[]>`SELECT checkout_id, total_amount FROM consumptions WHERE id = ${wallet.consumption!.id}`;
    expect(k).toMatchObject({ checkoutId: done.id, totalAmount: 50000 });
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/members/${m.id}`)).body.principalBalance).toBe(50000);
    // 同一张券再登记：拒绝
    const again = await enter('A022', new Date(Date.now() - H));
    await expect(pay([again], 49900, [{ ...coupon, amount: 49900 }])).rejects.toMatchObject({ code: 'COUPON_USED' });
    expect(await tagState('A022')).toBe(1);
    await checks();
  });

  it('储值扣款构成与确认时不同、余额不足、店员以外的岗位权限', async () => {
    const m = await createMember(ctx, '构成变化', '19900003002');
    await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m.id, 30000, 0));
    const id = await enter('A023', new Date(Date.now() - H), { memberId: m.id });
    await expect(pay([id], 49900, [{ method: 'wallet', memberId: m.id, amount: 49900, expectedSplit: { principal: 49900, bonus: 0 } }])).rejects.toMatchObject({
      code: 'INSUFFICIENT_BALANCE',
    });
    await expect(
      pay([id], 49900, [
        { method: 'wallet', memberId: m.id, amount: 20000, expectedSplit: { principal: 10000, bonus: 10000 } },
        { method: 'cash', amount: 29900 },
      ]),
    ).rejects.toMatchObject({ code: 'SPLIT_CHANGED' });
    expect(await tagState('A023')).toBe(1);
  });
});

describe('反结账', () => {
  it('撤销结账单：储值按原单恢复、团购券可重新登记、门票明细作废，客人恢复在店后可重新结账', async () => {
    const m = await createMember(ctx, '反结账', '19900003101');
    await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m.id, 100000, 0));
    const id = await enter('A030', new Date(Date.now() - 3 * H), { memberId: m.id });
    const coupon = { method: 'coupon' as const, platform: 'douyin' as const, code: 'DY20261029AB', amount: 20000 };
    const done = await pay([id], 49900, [{ method: 'wallet', memberId: m.id, amount: 29900, expectedSplit: { principal: 29900, bonus: 0 } }, coupon]);
    expect(await tagState('A030')).toBe(0);

    // 店员不能反结账
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/checkouts/${done.id}/void`, { reason: '收款方式记错' })).status).toBe(403);
    const v = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${done.id}/void`, { reason: '收款方式记错' });
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ status: 'voided', voidReason: '收款方式记错' });
    expect(v.body.payments.find((p: { method: string }) => p.method === 'wallet').consumption.status).toBe('reversed');
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/members/${m.id}`)).body.principalBalance).toBe(100000);
    expect(await tagState('A030')).toBe(1);
    const visit = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}`)).body;
    expect(visit.status).toBe('open');
    expect(visit.bill.amountCents).toBe(0);
    expect(visit.history.some((h: { kind: string }) => h.kind === 'reopen')).toBe(true);
    // 重复反结账被拒绝
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${done.id}/void`, { reason: '再来一次' })).status).toBe(409);
    await checks();

    // 更正后重新结账：同一张券可以再登记
    const redo = await pay([id], 49900, [{ ...coupon }, { method: 'alipay', amount: 29900, ref: 'POS0001' }]);
    expect(redo.status).toBe('completed');
    await checks();
  });

  it('手牌已发给其他客人时不能反结账', async () => {
    const id = await enter('A031', new Date(Date.now() - H));
    const done = await pay([id], 49900, [{ method: 'cash', amount: 49900 }]);
    await enter('A031', new Date());
    const v = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${done.id}/void`, { reason: '测试' });
    expect(v.status).toBe(409);
    expect(v.body.error.code).toBe('TAG_REISSUED');
    await checks();
  });

  it('结账单、团购券登记只能作废不能删改（数据库保护）', async () => {
    const [c] = await ctx.sql<{ id: number }[]>`SELECT id FROM checkouts LIMIT 1`;
    await expect(ctx.sql`UPDATE checkouts SET total_amount = total_amount + 1 WHERE id = ${c!.id}`).rejects.toThrow(/只能反结账/);
    await expect(ctx.sql`DELETE FROM checkouts WHERE id = ${c!.id}`).rejects.toThrow(/禁止删除/);
    await expect(ctx.sql`UPDATE bills SET status = 'open', closed_at = NULL WHERE status = 'settled'`).rejects.toThrow(/已结束的账单/);
  });
});

describe('G3 复测：结账储值不能单独撤销、只能用本单客人里的会员', () => {
  const walletState = async (memberId: number) =>
    (
      await ctx.sql<{ principal: number; bonus: number; ledger: number; reversals: number }[]>`
      SELECT m.principal_balance AS principal, m.bonus_balance AS bonus,
             (SELECT count(*)::int FROM ledger_entries WHERE member_id = m.id) AS ledger,
             (SELECT count(*)::int FROM reversals WHERE member_id = m.id) AS reversals
      FROM members m WHERE m.id = ${memberId}`
    )[0]!;
  const statusOf = async (consumptionId: number, checkoutId: number) =>
    (
      await ctx.sql<{ consumption: string; checkout: string }[]>`
      SELECT (SELECT status FROM consumptions WHERE id = ${consumptionId}) AS consumption,
             (SELECT status FROM checkouts WHERE id = ${checkoutId}) AS checkout`
    )[0]!;
  const wallet = (memberId: number, amount: number) => ({ method: 'wallet' as const, memberId, amount, expectedSplit: { principal: amount, bonus: 0 } });

  it('会员撤销接口拒绝单独撤销结账生成的储值消费，什么都不改；正式反结账照常并完整恢复', async () => {
    const m = await createMember(ctx, '结账储值', '19900003201');
    await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m.id, 200000, 0));
    const id = await enter('A032', new Date(Date.now() - 2 * H), { memberId: m.id });
    const done = await pay([id], 49900, [wallet(m.id, 49900)]);
    const consumptionId = done.payments[0]!.consumption!.id;
    const before = await walletState(m.id);
    expect(before).toMatchObject({ principal: 150100, bonus: 0, reversals: 0 });

    // 店主有撤销权限，走会员撤销接口：拒绝并指向结账单
    const body = { idempotencyKey: randomUUID(), reason: '想单独撤销储值' };
    const r = await api(ctx.app, ctx.owner, 'POST', `/api/consumptions/${consumptionId}/reverse`, body);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('CHECKOUT_LINKED');
    expect(r.body.error.details).toEqual({ checkoutId: done.id, checkoutNo: done.checkoutNo });
    expect(r.body.error.message).toContain(`对结账单 ${done.checkoutNo} 反结账`);
    expect(await walletState(m.id)).toEqual(before);
    expect(await statusOf(consumptionId, done.id)).toEqual({ consumption: 'completed', checkout: 'completed' });
    // 同一编号重提仍拒绝；查回为未找到，可以确认作废（之后重提为已作废）
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/consumptions/${consumptionId}/reverse`, body)).body.error.code).toBe('CHECKOUT_LINKED');
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/operations/${body.idempotencyKey}?type=reversal`)).body).toEqual({ found: false, abandoned: false });
    const ab = await api(ctx.app, ctx.owner, 'POST', `/api/operations/${body.idempotencyKey}/abandon`, { type: 'reversal', memberId: m.id, amount: 49900 });
    expect(ab.body).toEqual({ found: false, abandoned: true });
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/consumptions/${consumptionId}/reverse`, body)).body.error.code).toBe('OP_ABANDONED');
    expect(await walletState(m.id)).toEqual(before);
    // 消费单与会员流水标明所属结账单（页面据此不提供单独撤销）
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/consumptions/${consumptionId}`)).body.checkout).toEqual({ id: done.id, checkoutNo: done.checkoutNo, status: 'completed' });
    const activity = (await api(ctx.app, ctx.owner, 'GET', `/api/members/${m.id}/activity`)).body as { consumptionId: number | null; entryType: string; checkoutNo: string | null }[];
    expect(activity.find((l) => l.entryType === 'consume' && l.consumptionId === consumptionId)!.checkoutNo).toBe(done.checkoutNo);
    await checks();

    // 正式反结账：储值按原单恢复，结账单作废，客人恢复在店
    const v = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${done.id}/void`, { reason: '储值记错，改用微信' });
    expect(v.status).toBe(200);
    expect(await statusOf(consumptionId, done.id)).toEqual({ consumption: 'reversed', checkout: 'voided' });
    expect(await walletState(m.id)).toMatchObject({ principal: 200000, bonus: 0, reversals: 1 });
    expect(await tagState('A032')).toBe(1);
    // 反结账之后会员接口提示已撤销，不会重复恢复
    const again = await api(ctx.app, ctx.owner, 'POST', `/api/consumptions/${consumptionId}/reverse`, { idempotencyKey: randomUUID(), reason: '再撤一次' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_REVERSED');
    expect(await walletState(m.id)).toMatchObject({ principal: 200000, reversals: 1 });
    await checks();
  });

  it('会员工作台直接登记的消费照常可以撤销', async () => {
    const m = await createMember(ctx, '普通消费', '19900003204');
    await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m.id, 10000, 0));
    const c = await api(ctx.app, ctx.clerk, 'POST', '/api/consumptions', consumeBody(m.id, 3000));
    expect(c.body.consumption.checkout).toBeNull();
    const r = await api(ctx.app, ctx.owner, 'POST', `/api/consumptions/${c.body.consumption.id}/reverse`, { idempotencyKey: randomUUID(), reason: '项目选错' });
    expect(r.status).toBe(200);
    expect(r.body.balanceAfter).toEqual({ principal: 10000, bonus: 0 });
  });

  it('储值只能用本次结账客人里的会员：只结朋友那张、或用不相干的会员都拒绝；合并进同一张结账单后会员可以替朋友付', async () => {
    const payer = await createMember(ctx, '替朋友付', '19900003202');
    const stranger = await createMember(ctx, '不相干会员', '19900003203');
    await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(payer.id, 200000, 0));
    await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(stranger.id, 200000, 0));
    const r = await checkin(
      deps,
      {
        clientKey: randomUUID(),
        guests: [
          { tagCode: 'A033', zone: 'male', memberId: payer.id },
          { tagCode: 'A034', zone: 'male' },
        ],
      },
      { actor: clerk, at: new Date(Date.now() - H) },
    );
    const [mine, friend] = r.visits.map((v) => v.id) as [number, number];

    // 只结朋友那张却扣会员储值（会员不在这张结账单上）：拒绝
    const res = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', { clientKey: randomUUID(), visitIds: [friend], expectedTotal: 49900, payments: [wallet(payer.id, 49900)] });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({
      code: 'WALLET_MEMBER_NOT_IN_CHECKOUT',
      message: '只能用本次结账客人里的会员储值支付；同行朋友请合并到同一张结账单',
      details: { memberId: payer.id },
    });
    // 不在店的会员同样拒绝（组合支付也一样）
    await expect(pay([friend], 49900, [wallet(stranger.id, 49900)])).rejects.toMatchObject({ status: 422, code: 'WALLET_MEMBER_NOT_IN_CHECKOUT' });
    await expect(pay([mine], 49900, [wallet(stranger.id, 20000), { method: 'cash', amount: 29900 }])).rejects.toMatchObject({ code: 'WALLET_MEMBER_NOT_IN_CHECKOUT' });
    // 没有扣任何人的钱，两位客人仍在店
    for (const id of [payer.id, stranger.id]) expect(await walletState(id)).toMatchObject({ principal: 200000, ledger: 1 });
    expect([await tagState('A033'), await tagState('A034')]).toEqual([1, 1]);

    // 合并到同一张结账单：会员替朋友付
    const done = await pay([mine, friend], 99800, [wallet(payer.id, 99800)]);
    expect(done.status).toBe('completed');
    expect(await walletState(payer.id)).toMatchObject({ principal: 100200, ledger: 2 });
    await checks();
  });
});
