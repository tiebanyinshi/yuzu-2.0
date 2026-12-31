// 开票防错（docs/WALLET_LOTS.md 第 8 节，CZT13）：退过储值的充值不能全额开、已开的标「要红冲」；还有效的发票给退储值核对用；
// 发票号码查重（含两个人同时登记）；流水、充值记录、结账记录上的开票状态；对账表的合计对得上逐笔
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MemberRefundPlan } from '../src/shared/member-refunds';
import type { MembershipRules } from '../src/shared/membership';
import { canOpenInvoice, type InvoiceMark, type InvoiceRecon, type InvoiceReconItem } from '../src/shared/sales-invoices';
import type { Actor } from '../src/server/lib/context';
import { checkout, type CheckoutInputData } from '../src/server/modules/frontdesk/checkout';
import { checkin } from '../src/server/modules/frontdesk/visits';
import { lockSalesInvoiceNo } from '../src/server/modules/sales-invoice-recon';
import { invoiceSources, markOf } from '../src/server/modules/sales-invoice-sources';
import { activeRechargeInvoices } from '../src/server/modules/sales-invoices';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, createMember, PASSWORD, rechargeBody, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;
const yuan = (n: number) => n * 100;

beforeAll(async () => {
  ctx = await setup();
  await pinBusinessDayAwayFromNow(ctx);
  const r = (await api(ctx.app, ctx.clerk, 'GET', '/api/membership/rules')).body as MembershipRules;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/membership/rules', { ...r, firstRechargeMinCents: yuan(100), topUpMinCents: yuan(100) })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
  today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
}, 60_000);
afterAll(async () => ctx?.close());

const recharge = async (memberId: number, paid: number) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(memberId, paid));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.recharge as { id: number; docNo: string };
};
const refund = async (memberId: number, amount: number) => {
  const g = await api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', { username: 'owner', password: PASSWORD, purpose: 'member_refund', scope: { memberId, amount } });
  const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/members/${memberId}/refund-plan?amount=${amount}`)).body as MemberRefundPlan;
  const r = await api(ctx.app, ctx.clerk, 'POST', `/api/members/${memberId}/refunds`, {
    clientKey: randomUUID(),
    amount: p.amount,
    expectedBonus: p.bonus,
    lines: p.lines.map((l) => ({ source: l.source, id: l.id, method: l.method ?? 'cash', amount: l.amount, ref: l.method && l.method !== 'cash' ? `REF-${l.id}` : '' })),
    reason: '会员搬家，退卡',
    grantId: g.body.grantId,
  });
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
};
const ask = (sourceId: number, amountCents: number) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/invoice-requests', { clientKey: randomUUID(), sourceType: 'recharge', sourceId, amountCents, titleType: 'personal', title: '王先生' });
const issue = (id: number, invoiceNo: string, version = 1) => api(ctx.app, ctx.owner, 'POST', `/api/erp/sales-invoices/${id}/issue`, { version, invoiceNo, invoiceDate: today });
const requested = async (sourceId: number, amountCents: number) => {
  const r = await ask(sourceId, amountCents);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.request.id as number;
};

describe('退过储值的充值', () => {
  it('可开金额减去已退的；申请以后才退的登记不了，已开以后才退的标「要红冲」', async () => {
    const m = await createMember(ctx, '退卡开票');
    const rc = await recharge(m.id, yuan(500));
    const first = await requested(rc.id, yuan(500));
    await refund(m.id, yuan(200));
    const info = (await api(ctx.app, ctx.clerk, 'GET', `/api/invoice-requests/source?type=recharge&id=${rc.id}`)).body;
    expect(info.invoiceableCents).toBe(yuan(300));
    expect(info.basis.join('')).toContain('已退储值 ¥200.00');
    expect((await issue(first, '26440000000000000201')).body.error.code).toBe('SOURCE_CHANGED');
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/sales-invoices/${first}/reject`, { version: 1, reason: '退了储值，按现在的金额重开' })).status).toBe(200);
    expect((await ask(rc.id, yuan(500))).body.error.code).toBe('AMOUNT_OVER');
    const again = await requested(rc.id, yuan(300));
    expect((await issue(again, '26440000000000000202')).body).toMatchObject({ status: 'issued', sourceReduced: false });
    await refund(m.id, yuan(100));
    const red = (await api(ctx.app, ctx.owner, 'GET', '/api/erp/sales-invoices?status=red')).body;
    expect((red.rows as { id: number }[]).find((r) => r.id === again)).toMatchObject({ sourceReduced: true, sourceVoided: false });
    expect(red.counts.redFlag).toBe(1);
  });

  it('退储值还没提交时来登记：等它提交，按减去已退的金额核对，不会照原来的全额开出去', async () => {
    const m = await createMember(ctx, '同时退开');
    const rc = await recharge(m.id, yuan(500));
    const id = await requested(rc.id, yuan(500));
    let commit!: () => void;
    const held = new Promise<void>((r) => (commit = r));
    let written!: () => void;
    const ready = new Promise<void>((r) => (written = r));
    const refunding = ctx.sql.begin(async (tx) => {
      const [r] = await tx<{ id: number }[]>`
        INSERT INTO member_refunds (refund_no, member_id, principal, reason, operator_id, approved_by, business_date, client_key, request_hash)
        VALUES ('TC-RACE-1', ${m.id}, ${yuan(100)}, '并发用例', ${ctx.clerkId}, ${ctx.ownerId}, ${today}, ${randomUUID()}, 'x') RETURNING id`;
      await tx`INSERT INTO member_refund_lines (refund_id, source, recharge_id, method, amount) VALUES (${r!.id}, 'recharge', ${rc.id}, 'cash', ${yuan(100)})`;
      written();
      await held;
    });
    await ready;
    const issuing = issue(id, '26440000000000000203');
    await expect.poll(async () => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted`)[0]!.n, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
    commit();
    await refunding;
    expect((await issuing).body.error.code).toBe('SOURCE_CHANGED');
  });

  it('登记进行到一半时来退储值：退储值等它提交，之后这张立刻标「要红冲」，可开金额也减下来', async () => {
    const m = await createMember(ctx, '同时开退');
    const rc = await recharge(m.id, yuan(500));
    const id = await requested(rc.id, yuan(500));
    const no = '26440000000000000204';
    const waiting = async () => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted`)[0]!.n;
    // 占住号码锁：登记已经锁住充值、核对过可开金额，停在查重这一步
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const ready = new Promise<void>((r) => (locked = r));
    const holder = ctx.sql.begin(async (tx) => {
      await lockSalesInvoiceNo(tx, no);
      locked();
      await held;
    });
    await ready;
    const issuing = issue(id, no);
    await expect.poll(waiting, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
    let refunded = false;
    const refunding = refund(m.id, yuan(100)).then(() => (refunded = true));
    await expect.poll(waiting, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
    expect(refunded).toBe(false);
    release();
    await holder;
    // 登记提交以后才另查一次详情当回复，排在后面的退储值可能刚好先提交：回复里标没标「要红冲」两种都对，
    // 不在这里断言（#1235 的 CI 红过一次）。退储值等过登记，看上面的 refunded；最后一定标上，看下面
    expect((await issuing).body).toMatchObject({ status: 'issued' });
    await refunding;
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/erp/sales-invoices/${id}`)).body).toMatchObject({ status: 'issued', sourceReduced: true });
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/invoice-requests/source?type=recharge&id=${rc.id}`)).body.invoiceableCents).toBe(yuan(400));
  });
});

describe('activeRechargeInvoices', () => {
  it('已开、冲红中、已交服务商等结果的算有效；只申请的、驳回的、作废的不算', async () => {
    const m = await createMember(ctx, '有效发票');
    const ids: number[] = [];
    for (let i = 0; i < 4; i++) ids.push((await recharge(m.id, yuan(100 + i))).id);
    const [issued, onlyAsked, voided, sending] = ids as [number, number, number, number];
    const a = await requested(issued, yuan(100));
    expect((await issue(a, '26440000000000000301')).status).toBe(200);
    await requested(onlyAsked, yuan(100));
    const v = await requested(voided, yuan(100));
    expect((await issue(v, '26440000000000000302')).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/sales-invoices/${v}/void`, { version: 2, reason: '开错了抬头' })).status).toBe(200);
    const s = await requested(sending, yuan(100));
    await ctx.sql`UPDATE invoice_requests SET issued_via = 'sending' WHERE id = ${s}`;
    expect(await activeRechargeInvoices(ctx.sql, ids)).toEqual([
      expect.objectContaining({ rechargeId: issued, requestId: a, state: 'issued', invoiceNo: '26440000000000000301', invoiceDate: today, amountCents: yuan(100) }),
      expect.objectContaining({ rechargeId: sending, requestId: s, state: 'sending', invoiceNo: null }),
    ]);
    await ctx.sql`UPDATE invoice_requests SET reverse_requested_at = now(), reverse_reason = '测试冲红', reverse_requested_by = ${ctx.ownerId} WHERE id = ${a}`;
    expect((await activeRechargeInvoices(ctx.sql, [issued]))[0]!.state).toBe('reversing');
    expect(await activeRechargeInvoices(ctx.sql, [])).toEqual([]);
  });
});

let tagNo = 0;
const pay = async (payments: NonNullable<CheckoutInputData['payments']>, memberId?: number) => {
  const deps = { sql: ctx.sql, config: ctx.config };
  const actor: Actor = { id: ctx.clerkId, username: 'clerk', displayName: '测试店员', role: 'clerk', duties: [], mustChangePassword: false };
  tagNo += 1;
  const at = new Date(Date.now() - 3_600_000);
  const v = await checkin(deps, { clientKey: randomUUID(), guests: [{ tagCode: `K${String(tagNo).padStart(3, '0')}`, zone: 'male', ...(memberId ? { memberId } : {}) }] }, { actor, at });
  return checkout(deps, { clientKey: randomUUID(), visitIds: [v.visits[0]!.id], expectedTotal: payments.reduce((t, p) => t + p.amount, 0), payments }, { actor, at: new Date() });
};
const askCheckout = async (sourceId: number, amountCents: number) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/invoice-requests', { clientKey: randomUUID(), sourceType: 'checkout', sourceId, amountCents, titleType: 'personal', title: '李女士' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.request.id as number;
};

describe('发票号码查重', () => {
  it('已经登记在别的有效发票上：拦下并写明在哪一笔上（空白、全角、大小写算同一个）；作废以后可以再用；短号码只在同一个开票主体里比', async () => {
    const m = await createMember(ctx, '号码查重');
    const [a, b, c] = [await recharge(m.id, yuan(100)), await recharge(m.id, yuan(100)), await recharge(m.id, yuan(100))];
    const ra = await requested(a.id, yuan(100));
    const rb = await requested(b.id, yuan(100));
    expect((await issue(ra, '26440000000000000401')).status).toBe(200);
    const dup = await issue(rb, ' 2644 0000000000000４01 ');
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('INVOICE_NO_DUPLICATE');
    expect(dup.body.error.message).toContain(a.docNo);
    // 拦下的那张没动，换对号码照样能登记
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/erp/sales-invoices/${rb}`)).body).toMatchObject({ status: 'requested', version: 1, invoiceNo: null });
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/sales-invoices/${ra}/void`, { version: 2, reason: '号码登记错了' })).status).toBe(200);
    expect((await issue(rb, '26440000000000000401')).body).toMatchObject({ status: 'issued', invoiceNo: '26440000000000000401' });
    // 老票的短号码：别的开票主体有同样的号码不算重复，20 位的算
    const [other] = await ctx.sql<{ id: number }[]>`INSERT INTO legal_entities (name) VALUES ('另一个开票主体') RETURNING id`;
    const foreign = (no: string, n: number) => ctx.sql`
      INSERT INTO invoice_requests (request_no, source_type, source_id, source_no, amount_cents, title_type, title, invoice_kind, status, invoice_no, invoice_date, issued_via,
                                    client_key, request_hash, requested_by, entity_id)
      VALUES (${`KP-OTHER-${n}`}, 'ar_collection', ${800_000_000 + n}, ${`HK-OTHER-${n}`}, 100, 'personal', '别家', 'normal', 'issued', ${no}, ${today}, 'manual', gen_random_uuid(), 'x', ${ctx.ownerId}, ${other!.id})`;
    await foreign('00123456', 1);
    await foreign('26440000000000000402', 2);
    const rc = await requested(c.id, yuan(100));
    expect((await issue(rc, '26440000000000000402')).body.error.message).toContain('HK-OTHER-2');
    expect((await issue(rc, '00123456')).status).toBe(200);
  });

  it('两个人同时登记同一个号码：只成一个', async () => {
    const m = await createMember(ctx, '同时登记');
    const ids: number[] = [];
    for (let i = 0; i < 4; i++) ids.push(await requested((await recharge(m.id, yuan(100))).id, yuan(100)));
    // 拿住第一张和第二张的申请行，让几笔都进到事务里再一起放
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const ready = new Promise<void>((r) => (locked = r));
    const holder = ctx.sql.begin(async (tx) => {
      await tx`SELECT 1 FROM invoice_requests WHERE id IN ${tx(ids)} ORDER BY id FOR UPDATE`;
      locked();
      await held;
    });
    await ready;
    const all = Promise.all(ids.map((id) => issue(id, '26440000000000000501')));
    await expect.poll(async () => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted`)[0]!.n, { timeout: 10_000 }).toBeGreaterThanOrEqual(ids.length);
    release();
    await holder;
    const results = await all;
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.body.error?.code === 'INVOICE_NO_DUPLICATE')).toHaveLength(3);
  });
});

describe('列表上的开票状态', () => {
  it('流水、会员充值记录、结账记录、订单查询与结账单详情：未开票、申请中、已开票、要红冲；全用储值付的不显示', async () => {
    const m = await createMember(ctx, '开票状态');
    const [none, asked, done] = [await recharge(m.id, yuan(500)), await recharge(m.id, yuan(100)), await recharge(m.id, yuan(100))];
    await requested(asked.id, yuan(100));
    expect((await issue(await requested(done.id, yuan(100)), '26440000000000000601')).status).toBe(200);
    const expected = new Map([
      [none.id, 'none'],
      [asked.id, 'requested'],
      [done.id, 'issued'],
    ]);
    type Row = { rechargeId: number | null; entryType: string; invoice?: { state: string; invoiceNo: string | null } | null };
    for (const url of [`/api/ledger?q=${encodeURIComponent('开票状态')}`, `/api/members/${m.id}/activity`]) {
      const rows = (await api(ctx.app, ctx.clerk, 'GET', url)).body as Row[];
      expect(new Map(rows.map((r) => [r.rechargeId, r.invoice?.state])), url).toEqual(expected);
    }
    const rec = (await api(ctx.app, ctx.clerk, 'GET', `/api/members/${m.id}/records?section=recharge&types=recharge`)).body.rows as Row[];
    expect(new Map(rec.map((r) => [r.rechargeId, r.invoice?.state]))).toEqual(expected);
    expect(rec.find((r) => r.rechargeId === done.id)!.invoice!.invoiceNo).toBe('26440000000000000601');

    const walletOnly = await pay([{ method: 'wallet', memberId: m.id, amount: 49_900, expectedSplit: { principal: 49_900, bonus: 0 } }], m.id);
    const plain = await pay([{ method: 'wechat', amount: 49_900, ref: 'WX6001' }]);
    const red = await pay([{ method: 'wechat', amount: 49_900, ref: 'WX6002' }]);
    expect((await issue(await askCheckout(red.id, 49_900), '26440000000000000602')).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${red.id}/void`, { reason: '收款方式记错' })).status).toBe(200);
    const states = new Map([
      [walletOnly.id, undefined],
      [plain.id, 'none'],
      [red.id, 'red'],
    ]);
    const pick = (rows: { id: number; kind?: string; invoice?: { state: string } | null }[]) =>
      new Map([...states.keys()].map((id) => [id, rows.find((r) => r.id === id && r.kind !== 'refund')!.invoice?.state]));
    expect(pick((await api(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/checkouts')).body)).toEqual(states);
    expect(pick((await api(ctx.app, ctx.owner, 'GET', '/api/ledger/orders')).body.rows)).toEqual(states);
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkouts/${red.id}`)).body.invoice).toMatchObject({ state: 'red', invoiceNo: '26440000000000000602' });
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/ledger/orders/checkouts/${plain.id}`)).body.invoice).toMatchObject({ state: 'none' });

    // 「开票」按钮放不放看详情带的这一格（试营业前排查，2026-12-31）：没有能开的（全用储值付的、没开过就反结账的）不放，开过票的反结账了也照旧能看
    const gone = await pay([{ method: 'wechat', amount: 49_900, ref: 'WX6003' }]);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${gone.id}/void`, { reason: '收款方式记错' })).status).toBe(200);
    const opens = async (id: number) => canOpenInvoice(((await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkouts/${id}`)).body as { invoice?: InvoiceMark | null }).invoice);
    expect([await opens(plain.id), await opens(red.id), await opens(walletOnly.id), await opens(gone.id)]).toEqual([true, true, false, false]);

    // 用不存在的大编号越过逐个绑定的参数上限，复用上面的单据核对去重、顺序和状态。
    const missing = Array.from({ length: 65_535 }, (_, i) => 5_000_000_000 + i);
    for (const [type, marks] of [
      ['checkout', states],
      ['recharge', expected],
    ] as const) {
      const ids = [...marks.keys()].reverse();
      const rows = await invoiceSources(ctx.sql, type, { ids: [...missing, ...ids, ...ids] });
      expect(rows.map((s) => [s.id, markOf(s)?.state])).toEqual([...marks]);
      expect(await invoiceSources(ctx.sql, type, { ids: [] })).toEqual([]);
    }
  });
});

describe('开票对账表', () => {
  it('逐日、合计都等于逐笔加起来；可开 = 已开 − 要红冲 + 没开；要红冲的与「要红冲」列表同一批；导出同样；没权限的看不了', async () => {
    const url = `/api/erp/sales-invoices/recon?from=${today}&to=${today}`;
    const r = (await api(ctx.app, ctx.owner, 'GET', url)).body as InvoiceRecon;
    const items = (await api(ctx.app, ctx.owner, 'GET', `/api/erp/sales-invoices/recon/items?date=${today}`)).body as InvoiceReconItem[];
    const [sum] = await ctx.sql<{ paid: number; refunded: number }[]>`
      SELECT (SELECT sum(paid_amount) FROM recharges)::bigint AS paid, (SELECT sum(amount) FROM member_refund_lines WHERE recharge_id IS NOT NULL)::bigint AS refunded`;
    const t = r.totals;
    expect(t).toMatchObject({ rechargeCents: sum!.paid, rechargeRefundedCents: sum!.refunded, checkoutCents: 49_900 });
    expect(t.invoiceableCents).toBe(t.rechargeCents - t.rechargeRefundedCents + t.checkoutCents);
    expect(t.invoiceableCents).toBe(t.issuedCents - t.overCents + t.uninvoicedCents);
    expect(r.days).toEqual([{ date: today, ...t }]);
    for (const k of ['invoiceableCents', 'issuedCents', 'overCents', 'uninvoicedCents', 'requestedCents'] as const)
      expect(
        items.reduce((n, i) => n + i[k], 0),
        k,
      ).toBe(t[k]);
    const listed = (await api(ctx.app, ctx.owner, 'GET', '/api/erp/sales-invoices?status=red')).body.rows as { sourceNo: string }[];
    expect(r.red.map((i) => i.no).sort()).toEqual(listed.map((i) => i.sourceNo).sort());
    expect(t.redCount).toBe(3);
    expect(r.duplicates).toEqual([]);
    // 可开金额与申请页同一个数
    for (const i of items) expect((await api(ctx.app, ctx.owner, 'GET', `/api/invoice-requests/source?type=${i.type}&id=${i.id}`)).body.invoiceableCents, i.no).toBe(i.invoiceableCents);

    // 升级前已有的重复号码：照常读得出来，列在提示里
    const seen = items.find((i) => i.mark?.state === 'issued')!;
    await ctx.sql`
      INSERT INTO invoice_requests (request_no, source_type, source_id, source_no, amount_cents, title_type, title, invoice_kind, status, invoice_no, invoice_date, issued_via, client_key, request_hash, requested_by)
      VALUES ('KP-OLD-1', 'ar_collection', 700000001, 'HK-OLD-1', 100, 'personal', '老数据', 'normal', 'issued', ${seen.mark!.invoiceNo}, ${today}, 'manual', gen_random_uuid(), 'x', ${ctx.ownerId})`;
    const dup = ((await api(ctx.app, ctx.owner, 'GET', url)).body as InvoiceRecon).duplicates;
    expect(dup).toHaveLength(1);
    expect(dup[0]!.requests.map((x) => x.sourceNo).sort()).toEqual([seen.no, 'HK-OLD-1'].sort());

    const csv = await ctx.app.inject({ method: 'GET', url: `/api/erp/sales-invoices/recon/export?from=${today}&to=${today}`, headers: { cookie: ctx.owner } });
    expect(csv.statusCode).toBe(200);
    const totals = csv.body.split('\r\n').filter((l) => l.startsWith('合计,'));
    const yuanText = (c: number) => `${Math.trunc(c / 100)}.${String(c % 100).padStart(2, '0')}`;
    expect(totals).toHaveLength(2);
    for (const line of totals)
      for (const k of ['invoiceableCents', 'issuedCents', 'overCents', 'uninvoicedCents'] as const) expect(line.replaceAll('"', '').replace(/(\d),(?=\d{3}\.)/g, '$1'), k).toContain(yuanText(t[k]));

    expect((await api(ctx.app, ctx.clerk, 'GET', url)).status).toBe(403);
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/erp/sales-invoices/recon?from=2026-01-01&to=${today}`)).status).toBe(400);
  });
});
