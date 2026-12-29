// 退储值审批（店主 2026-12-24、12-25；docs/WALLET_LOTS.md 第 6 节；CZT7、CZT8、CZT17）：
//   · 三步三个人：提交、核对、批准逐种组合，服务端拦；绕过服务端直接写库，表上的约束也拦；
//   · 近 30 天累计刚好等于界限当场授权、多一分走申请、第 31 天不算；合并进来的会员退过的也算；
//   · 不能原路退的批准以后是待打款，没凭证、没流水号不能算退完；收款人和付款人不是同一个人要写原因；
//   · 同一编号重提拿回原结果，状态变了也一样；同一位会员同时只有一张没办完的；
//   · 每日核对：当场退的逐张核对，自己办的、自己授权的不能自己核对；
//   · 没启用时不能提交申请，原来的退储值一点不变。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { daysSince, maskAccount, overApprovalLimit, refundWindowStart, samePerson, type RefundRequestView } from '../src/shared/refund-requests';
import { lotRefundFormula, type LotRefundPlan } from '../src/shared/lot-refunds';
import { approvalNeeds, refundApprovalChecks, refundedSince } from '../src/server/modules/lot-refund-approval';
import { createStaff } from '../src/server/modules/staff';
import { api, balanceOf, consumeBody, createMember, login, PASSWORD, rechargeBody, setRule, setup, type TestContext } from './helpers';

let ctx: TestContext;
const who: Record<string, string> = {};
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const setting = (key: string, value: unknown) => ctx.sql`INSERT INTO settings (key, value) VALUES (${key}, ${ctx.sql.json(value as never)}) ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
const enable = () => setting('wallet_lots_from', '2020-01-01');

beforeAll(async () => {
  ctx = await setup();
  const add = (username: string, role: 'owner' | 'store_manager' | 'clerk' | 'backoffice', duties: 'payable'[] = []) =>
    createStaff(ctx.sql, { username, displayName: username, role, duties, password: PASSWORD, mustChangePassword: false });
  await add('fin1', 'backoffice', ['payable']);
  await add('fin2', 'backoffice', ['payable']);
  await add('boss', 'store_manager');
  await add('owner2', 'owner');
  await add('owner3', 'owner');
  for (const u of ['fin1', 'fin2', 'boss', 'owner2', 'owner3']) who[u] = await login(ctx.app, u);
  who.owner = ctx.owner;
  who.clerk = ctx.clerk;
});
afterAll(async () => ctx.close());
beforeEach(async () => {
  await enable();
});

const recharge = async (memberId: number, paid: number, method = 'cash') => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/recharges', rechargeBody(memberId, paid, 0, { paymentMethod: method }));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.recharge as { id: number; docNo: string };
};
/** 充了 paid（分）的会员：默认 6000 元，超过 5000 要审批 */
const rich = async (paid = 600_000, method = 'cash') => {
  const m = await createMember(ctx, '审批会员');
  const rc = await recharge(m.id, paid, method);
  return { id: m.id, rc };
};
const form = (out: number, extra: Record<string, unknown> = {}) => ({ clientKey: randomUUID(), mode: 'latest', reasonName: '个人原因', expectedOut: out, ...extra });
const submit = (as: string, memberId: number, body: unknown) => api(ctx.app, who[as]!, 'POST', `/api/members/${memberId}/refund-requests`, body);
const decide = (as: string, id: number, action: string, note = '', clientKey = randomUUID()) => api(ctx.app, who[as]!, 'POST', `/api/refund-requests/${id}/decide`, { clientKey, action, note });
const complete = (as: string, r: RefundRequestView, clientKey = randomUUID()) =>
  api(ctx.app, who[as]!, 'POST', `/api/refund-requests/${r.id}/complete`, {
    clientKey,
    lines: r.plan.lines.map((l) => ({ source: l.source, id: l.id, method: l.method!, amount: l.amount, ref: l.method === 'cash' ? '' : `REF-${l.id}` })),
  });
const submitted = async (as = 'clerk', extra: Record<string, unknown> = {}) => {
  const m = await rich();
  const r = await submit(as, m.id, form(600_000, extra));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { memberId: m.id, r: r.body.request as RefundRequestView };
};
const upload = async (as: string, mime = 'image/png', fileName = '凭证.png', data = PNG) => api(ctx.app, who[as]!, 'POST', '/api/oa/attachments', { clientKey: randomUUID(), fileName, mime, data });
const unread = async (username: string, id: number) =>
  (
    await ctx.sql<{ title: string; link: string }[]>`
      SELECT n.title, n.link FROM oa_notifications n JOIN staff s ON s.id = n.staff_id
      WHERE s.username = ${username} AND n.ref_type = 'refund_request' AND n.ref_id = ${id} AND n.read_at IS NULL`
  ).map((n) => ({ ...n }));

describe('窗口、界限、收款人（纯函数）', () => {
  it('30 天是今天和前 29 天；跨月、跨年照日历算', () => {
    expect(refundWindowStart('2026-12-30', 30)).toBe('2026-12-01');
    expect(refundWindowStart('2027-01-10', 30)).toBe('2026-12-12');
    expect(refundWindowStart('2026-12-30', 1)).toBe('2026-12-30');
    expect(daysSince('2025-12-30', '2026-12-30')).toBe(365);
  });
  it('刚好等于界限不用审批，多一分要；0 = 每笔都要', () => {
    expect(overApprovalLimit(500_000, 500_000)).toBe(false);
    expect(overApprovalLimit(500_001, 500_000)).toBe(true);
    expect(overApprovalLimit(1, 0)).toBe(true);
  });
  it('收款人名字去掉空格再比；账号只露后四位', () => {
    expect(samePerson('张 三', '张三')).toBe(true);
    expect(samePerson('张三', '李四')).toBe(false);
    expect(maskAccount('6222020200001234')).toBe('**** 1234');
  });
});

describe('什么时候要审批', () => {
  const plan = (out: number, over: Partial<LotRefundPlan> = {}): LotRefundPlan => ({
    mode: 'latest',
    reasonKind: 'customer',
    reasonName: '个人原因',
    lots: [],
    lines: [],
    out,
    converted: 0,
    clawback: 0,
    bonusVoid: 0,
    bonusDeducted: true,
    blocked: null,
    ...over,
  });
  // 上海 12:00
  const noon = (date: string) => new Date(`${date}T04:00:00Z`);
  /** 直接补一张退过的（只为累计，不走账） */
  const past = async (memberId: number, amount: number, date: string) => {
    await ctx.sql`
      INSERT INTO member_refunds (refund_no, member_id, principal, reason, operator_id, approved_by, business_date, client_key, request_hash)
      VALUES (${`T${randomUUID()}`}, ${memberId}, ${amount}, '以前退过', ${ctx.clerkId}, ${ctx.ownerId}, ${date}, ${randomUUID()}, 'x')`;
  };
  const kinds = async (memberId: number, p: LotRefundPlan, at: Date) => (await approvalNeeds(ctx.sql, { sql: ctx.sql, config: ctx.config }, memberId, p, at)).map((n) => n.kind);

  it('累计含这一次：刚好 5000 不用，多一分要；第 30 天还算，第 31 天不算', async () => {
    const m = await createMember(ctx, '累计会员');
    const at = noon('2026-12-30');
    await past(m.id, 200_000, '2026-12-01');
    expect(await kinds(m.id, plan(300_000), at)).toEqual([]);
    expect(await kinds(m.id, plan(300_001), at)).toEqual(['amount']);
    // 过了一天，12-01 那张成了第 31 天
    expect(await kinds(m.id, plan(300_001), noon('2026-12-31'))).toEqual([]);
    expect(await kinds(m.id, plan(500_000), noon('2026-12-31'))).toEqual([]);
  });
  it('按营业日算：过了零点、没到换日的还是前一天', async () => {
    const m = await createMember(ctx, '换日会员');
    await past(m.id, 200_000, '2026-12-01');
    // 上海 12-31 03:00，营业日还是 12-30，12-01 那张仍是第 30 天
    expect(await kinds(m.id, plan(300_001), new Date('2026-12-30T19:00:00Z'))).toEqual(['amount']);
  });
  it('合并进来的会员退过的也算，不能靠合并清零', async () => {
    const a = await createMember(ctx, '来源');
    const b = await createMember(ctx, '目标');
    await past(a.id, 400_000, '2026-12-20');
    expect(await refundedSince(ctx.sql, b.id, '2026-12-01')).toBe(0);
    await ctx.sql`UPDATE members SET merged_into_id = ${b.id}, status = 'frozen' WHERE id = ${a.id}`;
    expect(await refundedSince(ctx.sql, b.id, '2026-12-01')).toBe(400_000);
  });
  it('界限 0 每笔都要；不能原路退的逐行说明', async () => {
    const m = await createMember(ctx, '方式会员');
    const at = noon('2026-12-30');
    const line = (method: 'wechat' | 'cash' | null, rechargedOn: string | null) => ({
      source: 'recharge' as const,
      id: 1,
      docNo: 'CZ1',
      date: '2025-12-30',
      method,
      channel: null,
      amount: 100,
      rechargedOn,
    });
    await setting('wallet_refund_policy', { approvalLimit: 0 });
    try {
      expect(await kinds(m.id, plan(1), at)).toEqual(['amount']);
      // 金额触发审批后仍逐行说明原路退的限制，正常的现金行不增加原因。
      const lines = [line('wechat', '2025-12-29'), line('cash', '2020-01-01'), line(null, null)];
      expect(await kinds(m.id, plan(300, { lines }), at)).toEqual(['amount', 'route', 'route']);
    } finally {
      await setting('wallet_refund_policy', {});
    }
    expect(await kinds(m.id, plan(100, { lines: [line('wechat', '2025-12-30')] }), at)).toEqual([]);
    expect(await kinds(m.id, plan(100, { lines: [line('wechat', '2025-12-29')] }), at)).toEqual(['route']);
    expect(await kinds(m.id, plan(100, { lines: [line('cash', '2020-01-01')] }), at)).toEqual([]);
    expect(await kinds(m.id, plan(100, { lines: [line(null, null)] }), at)).toEqual(['route']);
  });
});

describe('三步三个人', () => {
  // owner 三项权限都有，用三个店主账号就能把「是不是同一个人」和「有没有权限」分开
  const people = ['owner', 'owner2', 'owner3'];
  for (const a of people)
    for (const b of people)
      for (const c of people) {
        const ok = new Set([a, b, c]).size === 3;
        it(`提交 ${a}、核对 ${b}、批准 ${c}：${ok ? '能批' : '拦住'}`, async () => {
          const { r } = await submitted(a);
          const reviewed = await decide(b, r.id, 'review');
          expect(reviewed.status, JSON.stringify(reviewed.body)).toBe(a === b ? 403 : 200);
          if (a === b) return;
          const approved = await decide(c, r.id, 'approve');
          expect(approved.status, JSON.stringify(approved.body)).toBe(ok ? 200 : 403);
          const view = await api(ctx.app, ctx.owner, 'GET', `/api/refund-requests/${r.id}`);
          expect(view.body.status).toBe(ok ? 'approved' : 'reviewed');
        });
      }
  it('绕过服务端直接写库，约束也拦', async () => {
    const { r } = await submitted('clerk');
    await expect(ctx.sql`UPDATE wallet_refund_requests SET status = 'reviewed', reviewed_by = requested_by WHERE id = ${r.id}`).rejects.toThrow(/people_check/);
    await ctx.sql`UPDATE wallet_refund_requests SET status = 'reviewed', reviewed_by = ${ctx.ownerId} WHERE id = ${r.id}`;
    await expect(ctx.sql`UPDATE wallet_refund_requests SET status = 'approved', approved_by = reviewed_by WHERE id = ${r.id}`).rejects.toThrow(/people_check/);
  });
  it('没有权限的岗位：店员不能核对，财务不能批准，店总两样都不能', async () => {
    const { r } = await submitted('clerk');
    expect((await decide('boss', r.id, 'review')).status).toBe(403);
    expect((await decide('fin1', r.id, 'review')).status).toBe(200);
    for (const u of ['fin2', 'boss', 'clerk']) expect((await decide(u, r.id, 'approve')).status, u).toBe(403);
  });
});

describe('办理与重提', () => {
  it('提交 → 核对 → 批准 → 办理：每一步留一条记录、通知下一位；每一步原样重提都拿回原结果', async () => {
    const m = await rich();
    const body = form(600_000);
    const first = await submit('clerk', m.id, body);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const r = first.body.request as RefundRequestView;
    expect(r).toMatchObject({ status: 'submitted', route: 'original', amount: 600_000, actions: ['withdraw'] });
    expect(await unread('fin1', r.id)).toEqual([{ title: `退储值申请待核对：审批会员 ¥6,000.00`, link: `/crm/refund-requests?r=${r.id}` }]);
    expect(await unread('clerk', r.id)).toEqual([]);
    // 还没批准不能办理
    expect((await complete('clerk', r)).body.error.code).toBe('REQUEST_STATE');

    const reviewKey = randomUUID();
    expect((await decide('fin1', r.id, 'review', '', reviewKey)).body.request.status).toBe('reviewed');
    expect((await unread('owner', r.id)).length).toBe(1);
    const approveKey = randomUUID();
    expect((await decide('owner', r.id, 'approve', '同意', approveKey)).body.request.status).toBe('approved');
    expect((await unread('clerk', r.id))[0]!.title).toContain('已批准');

    const key = randomUUID();
    const done = await complete('clerk', r, key);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.request).toMatchObject({ status: 'done', actions: [] });
    expect(await balanceOf(ctx, m.id)).toEqual({ principal: 0, bonus: 0 });

    // 都办完了再重提前面每一步：拿回同一张，不多做一次
    const again = [await submit('clerk', m.id, body), await decide('fin1', r.id, 'review', '', reviewKey), await decide('owner', r.id, 'approve', '同意', approveKey), await complete('clerk', r, key)];
    for (const a of again) {
      expect(a.status, JSON.stringify(a.body)).toBe(200);
      expect(a.body).toMatchObject({ replayed: true, request: { id: r.id, status: 'done' } });
    }
    expect((await ctx.sql`SELECT 1 FROM member_refunds WHERE member_id = ${m.id}`).length).toBe(1);
    const view = (await api(ctx.app, ctx.owner, 'GET', `/api/refund-requests/${r.id}`)).body as RefundRequestView;
    expect(view.events.map((e) => [e.kind, e.actorName])).toEqual([
      ['submit', expect.any(String)],
      ['review', 'fin1'],
      ['approve', expect.any(String)],
      ['complete', expect.any(String)],
    ]);
    // 同一编号换内容：拒绝
    expect((await decide('owner', r.id, 'approve', '换个意见', approveKey)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });
  it('两个人同时提同一位会员：只成一张；办完、驳回、撤回以后能再提', async () => {
    const m = await rich();
    const both = await Promise.all([submit('clerk', m.id, form(600_000)), submit('owner', m.id, form(600_000))]);
    expect(both.map((x) => x.status).sort(), JSON.stringify(both.map((x) => x.body))).toEqual([200, expect.any(Number)]);
    expect(both.filter((x) => x.status === 200)).toHaveLength(1);
    expect((await ctx.sql`SELECT 1 FROM wallet_refund_requests WHERE member_id = ${m.id}`).length).toBe(1);
    const r = both.find((x) => x.status === 200)!.body.request as RefundRequestView;
    // 驳回要写原因
    expect((await decide('fin1', r.id, 'reject')).status).toBe(400);
    expect((await decide('fin1', r.id, 'reject', '资料不全')).body.request.status).toBe('rejected');
    const second = await submit('clerk', m.id, form(600_000));
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    // 别人不能撤回
    expect((await decide('fin1', second.body.request.id, 'withdraw')).status).toBe(403);
    expect((await decide('clerk', second.body.request.id, 'withdraw')).body.request.status).toBe('withdrawn');
    expect((await submit('clerk', m.id, form(600_000))).status).toBe(200);
  });
  it('同一张同时核对两次：一次成，另一次说状态变了', async () => {
    const { r } = await submitted();
    const both = await Promise.all([decide('fin1', r.id, 'review'), decide('fin2', r.id, 'review')]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
  });
  it('页面上的金额和此刻算的不一样：不提交；不用审批的也不收', async () => {
    const m = await rich();
    expect((await submit('clerk', m.id, form(599_999))).body.error.code).toBe('REFUND_PLAN_CHANGED');
    const small = await rich(100_000);
    expect((await submit('clerk', small.id, form(100_000))).body.error.code).toBe('APPROVAL_NOT_NEEDED');
  });
  it('确认作废过的编号再来：不登记', async () => {
    const m = await rich();
    const body = form(600_000);
    expect((await api(ctx.app, who.clerk!, 'POST', `/api/erp/ops/${body.clientKey}/abandon`, { type: 'refund_request', summary: '不提了' })).status).toBe(200);
    expect((await submit('clerk', m.id, body)).body.error.code).toBe('OP_ABANDONED');
    expect((await ctx.sql`SELECT 1 FROM wallet_refund_requests WHERE member_id = ${m.id}`).length).toBe(0);
  });
});

describe('锁住以后', () => {
  const consume = (memberId: number, amount: number) => api(ctx.app, ctx.clerk, 'POST', '/api/consumptions', consumeBody(memberId, amount));
  /** 先花 400，再提申请：要退的那一批锁着 */
  const held = async () => {
    const m = await rich(640_000);
    const spent = await consume(m.id, 40_000);
    expect(spent.status, JSON.stringify(spent.body)).toBe(200);
    const s = await submit('clerk', m.id, form(600_000));
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    return { id: m.id, consumptionId: spent.body.consumption.id as number, r: s.body.request as RefundRequestView };
  };
  const reverse = (consumptionId: number) => api(ctx.app, ctx.owner, 'POST', `/api/consumptions/${consumptionId}/reverse`, { idempotencyKey: randomUUID(), reason: '录错了，撤销' });
  const merge = (sourceId: number, targetId: number, principal: number) =>
    api(ctx.app, ctx.owner, 'POST', `/api/members/${sourceId}/merge`, { clientKey: randomUUID(), targetId, expectedPrincipal: principal, expectedBonus: 0, reason: '同一个人两张卡' });

  for (const [how, as] of [
    ['reject', 'fin1'],
    ['withdraw', 'clerk'],
  ] as const)
    it(`消费、撤销、再提一张都拦住，余额不动；${how === 'reject' ? '驳回' : '撤回'}以后都恢复`, async () => {
      const h = await held();
      const blocked = [await consume(h.id, 100), await reverse(h.consumptionId), await submit('owner', h.id, form(600_000))];
      expect(blocked.map((b) => b.body.error?.code)).toEqual(['INSUFFICIENT_BALANCE', 'LOT_HELD', 'REFUND_NOT_AVAILABLE']);
      expect(await balanceOf(ctx, h.id)).toEqual({ principal: 600_000, bonus: 0 });
      expect((await decide(as, h.r.id, how, '资料不全')).status).toBe(200);
      expect((await reverse(h.consumptionId)).status).toBe(200);
      expect((await consume(h.id, 100)).status).toBe(200);
      const again = await submit('clerk', h.id, form(639_900));
      expect(again.status, JSON.stringify(again.body)).toBe(200);
      await decide('clerk', again.body.request.id, 'withdraw');
    });
  it('锁住以后不能合并；撤回以后能合并', async () => {
    // 当天有储值消费的会员本来就不能合并：这位只充不花，拦住的只能是锁
    const m = await rich();
    const other = await createMember(ctx, '合并目标');
    const s = await submit('clerk', m.id, form(600_000));
    expect((await merge(m.id, other.id, 600_000)).body.error?.code).toBe('LOT_HELD');
    expect((await decide('clerk', s.body.request.id, 'withdraw')).status).toBe(200);
    const merged = await merge(m.id, other.id, 600_000);
    expect(merged.status, JSON.stringify(merged.body)).toBeLessThan(300);
    expect(await balanceOf(ctx, other.id)).toEqual({ principal: 600_000, bonus: 0 });
  });
  it('提交以后又充了值：新充的能花，办理时只退申请锁住的那一笔', async () => {
    const h = await held();
    await recharge(h.id, 50_000);
    const spent = await consume(h.id, 20_000);
    expect(spent.status, JSON.stringify(spent.body)).toBe(200);
    await decide('fin1', h.r.id, 'review');
    await decide('owner', h.r.id, 'approve');
    const done = await complete('clerk', h.r);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await balanceOf(ctx, h.id)).toEqual({ principal: 30_000, bonus: 0 });
    expect((await ctx.sql`SELECT 1 FROM wallet_lots WHERE hold_request_id IS NOT NULL AND member_id = ${h.id}`).length).toBe(0);
  });
  it('批准的金额和此刻算出来的不一样（余额被绕过锁改了）：整笔不办，状态不变，撤回以后可以重提', async () => {
    const h = await held();
    await decide('fin1', h.r.id, 'review');
    await decide('owner', h.r.id, 'approve');
    await ctx.sql`UPDATE wallet_refund_requests SET amount = 500000 WHERE id = ${h.r.id}`;
    const done = await complete('clerk', h.r);
    expect(done.body.error.code).toBe('REQUEST_PLAN_CHANGED');
    expect(await balanceOf(ctx, h.id)).toEqual({ principal: 600_000, bonus: 0 });
    expect((await decide('clerk', h.r.id, 'withdraw')).status).toBe(200);
    expect((await submit('clerk', h.id, form(600_000))).status).toBe(200);
  });
});

describe('接上退款计算以后', () => {
  const at = '2026-12-25';
  /** 给这笔充值开一张发票（登记已开） */
  const invoice = async (rechargeId: number, amountCents: number, no: string) => {
    const ask = await api(ctx.app, ctx.clerk, 'POST', '/api/invoice-requests', {
      clientKey: randomUUID(),
      sourceType: 'recharge',
      sourceId: rechargeId,
      amountCents,
      titleType: 'personal',
      title: '王先生',
    });
    expect(ask.status, JSON.stringify(ask.body)).toBe(201);
    const done = await api(ctx.app, ctx.owner, 'POST', `/api/erp/sales-invoices/${ask.body.request.id}/issue`, { version: 1, invoiceNo: no, invoiceDate: at });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
  };
  const preview = async (memberId: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/members/${memberId}/lot-refund-plan?mode=latest`)).body;
  const authorize = (as: string, by: string, memberId: number, amount: number) =>
    api(ctx.app, who[as]!, 'POST', '/api/auth/authorize', { username: by, password: PASSWORD, purpose: 'member_refund', scope: { memberId, amount } });
  /** 当场授权退 */
  const spot = async (as: string, memberId: number, grantId: string) => {
    const { plan } = await preview(memberId);
    return api(ctx.app, who[as]!, 'POST', `/api/members/${memberId}/lot-refunds`, {
      clientKey: randomUUID(),
      mode: 'latest',
      reasonName: plan.reasonName,
      expectedOut: plan.out,
      expectedConverted: plan.converted,
      expectedBonusVoid: plan.bonusVoid,
      lines: plan.lines.map((l: { source: string; id: number; method: string; amount: number }) => ({ source: l.source, id: l.id, method: l.method, amount: l.amount })),
      grantId,
    });
  };

  it('开过发票没红冲：小额也要申请；店主批准必须写原因；设置选「只提醒」就不用', async () => {
    const m = await rich(100_000);
    await invoice(m.rc.id, 100_000, '24440000000000000001');
    expect((await preview(m.id)).needs.map((n: { kind: string }) => n.kind)).toEqual(['invoice']);
    await setting('wallet_refund_policy', { invoice: 'warn' });
    expect((await preview(m.id)).needs).toEqual([]);
    await setting('wallet_refund_policy', {});
    const r = (await submit('clerk', m.id, form(100_000))).body.request as RefundRequestView;
    await decide('fin1', r.id, 'review');
    expect((await decide('owner', r.id, 'approve')).status).toBe(400);
    expect((await decide('owner', r.id, 'approve', '客人急用，本周红冲')).status).toBe(200);
    expect((await complete('clerk', r)).status).toBe(200);
  });
  it('提交以后才开的发票，店主没放行过：不能办理，撤回重提以后要店主放行', async () => {
    const { memberId, r } = await submitted();
    await decide('fin1', r.id, 'review');
    await decide('owner', r.id, 'approve');
    await invoice(r.plan.lines[0]!.id, 600_000, '24440000000000000002');
    expect((await complete('clerk', r)).body.error.code).toBe('REQUEST_INVOICED');
    expect(await balanceOf(ctx, memberId)).toEqual({ principal: 600_000, bonus: 0 });
    await decide('clerk', r.id, 'withdraw');
    const again = await submit('clerk', memberId, form(600_000));
    expect(again.body.request.needs.map((n: { kind: string }) => n.kind)).toEqual(['amount', 'invoice']);
  });
  it('店总不能授权自己发起的，另一位能；店主可以授权自己；启用前签发的也不能拿来用', async () => {
    const m = await rich(100_000);
    const self = await authorize('boss', 'boss', m.id, 100_000);
    expect([self.status, self.body.error.code]).toEqual([403, 'AUTH_SELF_NOT_ALLOWED']);
    await setting('wallet_lots_from', '2099-01-01');
    const early = await authorize('boss', 'boss', m.id, 100_000);
    expect(early.status, JSON.stringify(early.body)).toBe(200);
    await enable();
    expect((await spot('boss', m.id, early.body.grantId)).body.error.code).toBe('AUTH_SELF_NOT_ALLOWED');
    const other = await authorize('boss', 'owner', m.id, 100_000);
    const done = await spot('boss', m.id, other.body.grantId);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const m2 = await rich(100_000);
    const own = await authorize('owner', 'owner', m2.id, 100_000);
    expect((await spot('owner', m2.id, own.body.grantId)).status).toBe(200);
  });
  it('同一位会员两笔当场退同时来，各 3000：只成一笔，另一笔要走申请', async () => {
    const m = await rich(300_000);
    await recharge(m.id, 300_000);
    const { plan } = await preview(m.id);
    expect(plan.out).toBe(300_000);
    const g1 = await authorize('clerk', 'owner', m.id, 300_000);
    const g2 = await authorize('clerk', 'boss', m.id, 300_000);
    const [a, b] = await Promise.all([spot('clerk', m.id, g1.body.grantId), spot('clerk', m.id, g2.body.grantId)]);
    expect([a.status, b.status].filter((s) => s === 200)).toHaveLength(1);
    const next = await spot('clerk', m.id, (a.status === 200 ? g2 : g1).body.grantId);
    expect(next.body.error.code).toBe('REFUND_NEEDS_APPROVAL');
    expect(await balanceOf(ctx, m.id)).toEqual({ principal: 300_000, bonus: 0 });
  });
  it('门店原因：花掉的赠金不扣，申请单上存着，审批的人看得懂金额怎么来的', async () => {
    await setting('wallet_refund_policy', { approvalLimit: 0 });
    try {
      const m = await createMember(ctx, '门店原因');
      const r = await api(ctx.app, ctx.owner, 'POST', '/api/recharges', rechargeBody(m.id, 500_000, 100_000, { paymentMethod: 'cash', bonusMode: 'custom' }));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      await setRule(ctx, 'bonus_first');
      const spent = await api(ctx.app, ctx.clerk, 'POST', '/api/consumptions', consumeBody(m.id, 40_000, { expectedSplit: { principal: 0, bonus: 40_000 } }));
      expect(spent.status, JSON.stringify(spent.body)).toBe(200);
      const s = await submit('clerk', m.id, form(500_000, { reasonName: '门店停业' }));
      expect(s.status, JSON.stringify(s.body)).toBe(200);
      const { plan } = s.body.request as RefundRequestView;
      expect(plan).toMatchObject({ reasonKind: 'store', bonusDeducted: false, out: 500_000 });
      expect(lotRefundFormula(plan)).toBe('退的钱 = 这笔还剩的本金。门店原因，花掉的赠金不扣');
    } finally {
      await setRule(ctx, 'principal_first');
      await setting('wallet_refund_policy', {});
    }
  });
  it('提交以后店主改了退款设置：照提交时的算，批准的金额不变', async () => {
    const m = await createMember(ctx, '改设置');
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/recharges', rechargeBody(m.id, 600_000, 100_000, { paymentMethod: 'cash', bonusMode: 'custom' }));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 先花赠金：花掉的 400 默认从退款里扣
    await setRule(ctx, 'bonus_first');
    const spent = await api(ctx.app, ctx.clerk, 'POST', '/api/consumptions', consumeBody(m.id, 40_000, { expectedSplit: { principal: 0, bonus: 40_000 } }));
    await setRule(ctx, 'principal_first');
    expect(spent.status, JSON.stringify(spent.body)).toBe(200);
    const s = await submit('clerk', m.id, form(560_000));
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    await setting('wallet_refund_policy', { bonusUsed: { customer: 'ignore', store: 'ignore' }, reasons: [{ name: '别的', kind: 'customer' }] });
    try {
      await decide('fin1', s.body.request.id, 'review');
      await decide('owner', s.body.request.id, 'approve');
      const done = await complete('clerk', s.body.request);
      expect(done.status, JSON.stringify(done.body)).toBe(200);
      expect(await balanceOf(ctx, m.id)).toEqual({ principal: 0, bonus: 0 });
      const [row] = await ctx.sql<{ principal: number; converted: number }[]>`SELECT principal, converted FROM member_refunds WHERE id = ${done.body.request.refundId}`;
      expect({ ...row }).toEqual({ principal: 560_000, converted: 40_000 });
    } finally {
      await setting('wallet_refund_policy', {});
    }
  });
});

describe('公司转账', () => {
  const payee = { payerName: '张三', payeeName: '张三', payeeBank: '招商银行深圳分行', payeeAccount: '6222 0202 0000 1234' };
  const old = async () => {
    const m = await rich(100_000, 'wechat');
    // 微信默认 365 天：界限改成 0 天，今天以前……用设置让当天充的也过期（天数不能是负的，直接改设置值）
    await setting('wallet_refund_policy', { routeDays: { wechat: -1 } });
    return m;
  };
  it('收款资料不全、收款人不一致又没写原因：不收', async () => {
    const m = await old();
    try {
      expect((await submit('clerk', m.id, form(100_000))).status).toBe(400);
      expect((await submit('clerk', m.id, form(100_000, { ...payee, payeeName: '李四' }))).body.error.code).toBe('PAYEE_MISMATCH');
      const ok = await submit('clerk', m.id, form(100_000, { ...payee, payeeName: '李四', payeeReason: '付款人已注销账户，转给配偶' }));
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(ok.body.request).toMatchObject({ route: 'transfer', payeeReason: '付款人已注销账户，转给配偶' });
    } finally {
      await setting('wallet_refund_policy', {});
    }
  });
  it('批准以后待打款：没凭证、没流水号、凭证不是图片都不算退完；登记以后才出退储值单；流水号不能再用', async () => {
    const m = await old();
    const m2 = await rich(100_000, 'wechat');
    const s1 = await submit('clerk', m.id, form(100_000, payee));
    const s2 = await submit('clerk', m2.id, form(100_000, payee));
    await setting('wallet_refund_policy', {});
    const r = s1.body.request as RefundRequestView;
    expect(r.payeeAccount).toBe('6222020200001234');
    for (const x of [r.id, s2.body.request.id]) {
      expect((await decide('fin1', x, 'review')).status).toBe(200);
      expect((await decide('owner', x, 'approve')).body.request.status).toBe('awaiting_payment');
    }
    // 别人只看得到后四位；提交人不能再自己撤
    expect((await api(ctx.app, who.boss!, 'GET', `/api/refund-requests/${r.id}`)).body.payeeAccount).toBe('**** 1234');
    expect((await decide('clerk', r.id, 'withdraw')).status).toBe(403);

    const pay = (id: number, body: Record<string, unknown>) => api(ctx.app, who.fin1!, 'POST', `/api/refund-requests/${id}/pay`, { clientKey: randomUUID(), ...body });
    expect((await pay(r.id, { bankRef: 'BK20261230001', attachmentIds: [] })).status).toBe(400);
    const img = await upload('fin1');
    expect(img.status, JSON.stringify(img.body)).toBe(201);
    expect((await pay(r.id, { bankRef: '', attachmentIds: [img.body.id] })).status).toBe(400);
    const txt = await upload('fin1', 'text/plain', '凭证.txt', Buffer.from('已转账').toString('base64'));
    expect((await pay(r.id, { bankRef: 'BK20261230001', attachmentIds: [txt.body.id] })).status).toBe(400);
    // 假图片：内容和类型对不上，上传就拦
    expect((await upload('fin1', 'image/png', '假的.png', Buffer.from('not an image').toString('base64'))).status).toBe(422);
    // 都没算退完，也没动余额
    expect((await ctx.sql`SELECT 1 FROM member_refunds WHERE member_id = ${m.id}`).length).toBe(0);
    expect(await balanceOf(ctx, m.id)).toEqual({ principal: 100_000, bonus: 0 });

    const done = await pay(r.id, { bankRef: 'BK20261230001', attachmentIds: [img.body.id] });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.request).toMatchObject({ status: 'done', bankRef: 'BK20261230001', vouchers: [{ isImage: true }] });
    const lines = await ctx.sql<{ method: string; ref: string; shiftId: number | null }[]>`
      SELECT l.method, l.ref, r.shift_id FROM member_refund_lines l JOIN member_refunds r ON r.id = l.refund_id WHERE r.member_id = ${m.id}`;
    expect(lines.map((l) => ({ ...l }))).toEqual([{ method: 'other', ref: 'BK20261230001', shiftId: null }]);
    // 凭证财务、店主看得到，店员看不到
    expect((await api(ctx.app, who.owner2!, 'GET', done.body.request.vouchers[0].url)).status).toBe(200);
    expect((await api(ctx.app, who.clerk!, 'GET', done.body.request.vouchers[0].url)).status).toBe(404);
    const img2 = await upload('fin1');
    const reused = await pay(s2.body.request.id, { bankRef: 'BK20261230001', attachmentIds: [img2.body.id] });
    expect(reused.body.error.code).toBe('BANK_REF_USED');
    expect(await balanceOf(ctx, m2.id)).toEqual({ principal: 100_000, bonus: 0 });
  });
});

describe('每日核对', () => {
  it('当场退的逐张核对：自己办的、自己授权的不能核对；有出入要写备注，查清以后再记对得上；走申请的不在清单里', async () => {
    const m = await rich(100_000);
    const refundId = Number(
      (
        await ctx.sql<{ id: number }[]>`
          INSERT INTO member_refunds (refund_no, member_id, principal, reason, operator_id, approved_by, business_date, client_key, request_hash)
          SELECT ${`T${randomUUID()}`}, ${m.id}, ${100_000}, '当场退的', (SELECT id FROM staff WHERE username = 'fin2'), ${ctx.ownerId}, '2026-11-11', ${randomUUID()}, 'x' RETURNING id`
      )[0]!.id,
    );
    const list = (as: string) => api(ctx.app, who[as]!, 'GET', '/api/refund-checks?date=2026-11-11');
    expect((await list('clerk')).status).toBe(403);
    expect((await list('fin1')).body.rows).toMatchObject([{ refundId, mine: false, check: null }]);
    expect((await list('fin2')).body.rows).toMatchObject([{ refundId, mine: true }]);
    const check = (as: string, body: Record<string, unknown>) => api(ctx.app, who[as]!, 'POST', `/api/refund-checks/${refundId}`, { clientKey: randomUUID(), ...body });
    expect((await check('fin2', { result: 'ok' })).status).toBe(403);
    expect((await check('owner', { result: 'ok' })).status).toBe(403);
    expect((await check('fin1', { result: 'issue' })).status).toBe(400);
    expect((await check('fin1', { result: 'issue', note: '少了签字' })).status).toBe(200);
    expect((await list('fin1')).body.rows[0].check).toMatchObject({ result: 'issue', note: '少了签字', byName: 'fin1' });
    const key = randomUUID();
    const ok = await check('fin1', { clientKey: key, result: 'ok' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await check('fin1', { clientKey: key, result: 'ok' })).body).toEqual({ checkId: ok.body.checkId, replayed: true });
    expect((await check('fin1', { result: 'ok' })).body.error.code).toBe('ALREADY_CHECKED');
    const { r } = await submitted();
    await decide('fin1', r.id, 'review');
    await decide('owner', r.id, 'approve');
    const done = await complete('clerk', r);
    expect(done.body.request.status).toBe('done');
    expect((await check('fin1', { result: 'ok' })).status).toBe(409);
    const byRequest = await api(ctx.app, who.fin1!, 'POST', `/api/refund-checks/${done.body.request.refundId}`, { clientKey: randomUUID(), result: 'ok' });
    expect(byRequest.body.error.code).toBe('CHECK_NOT_NEEDED');
  });
});

it('自检：办完的申请单和退储值单一致，锁着的余额都有没办完的申请单；改坏了能查出来', async () => {
  const { r } = await submitted();
  // 每日核对的用例直接补过退储值单，这里只看审批的两项
  expect((await refundApprovalChecks(ctx.sql)).map((c) => c.ok)).toEqual([true, true]);
  await ctx.sql`UPDATE wallet_lots SET hold_request_id = NULL WHERE hold_request_id = ${r.id}`;
  expect((await refundApprovalChecks(ctx.sql)).map((c) => c.ok)).toEqual([true, false]);
  await decide('clerk', r.id, 'withdraw');
});

describe('没启用', () => {
  it('不能提交申请；原来的退储值照旧，超过 5000 也能当场授权', async () => {
    await ctx.sql`DELETE FROM settings WHERE key = 'wallet_lots_from'`;
    const m = await rich();
    expect((await submit('clerk', m.id, form(600_000))).body.error.code).toBe('LOTS_NOT_ENABLED');
    expect((await api(ctx.app, who.fin1!, 'GET', '/api/refund-requests')).body.enabled).toBe(false);
    const p = (await api(ctx.app, who.clerk!, 'GET', `/api/members/${m.id}/refund-plan`)).body;
    const g = await api(ctx.app, who.boss!, 'POST', '/api/auth/authorize', { username: 'boss', password: PASSWORD, purpose: 'member_refund', scope: { memberId: m.id, amount: 600_000 } });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    // 店总自己发起、自己授权：没启用时照旧可以
    const done = await api(ctx.app, who.boss!, 'POST', `/api/members/${m.id}/refunds`, {
      clientKey: randomUUID(),
      amount: 600_000,
      expectedBonus: p.bonus,
      lines: p.lines.map((l: { source: string; id: number; method: string; amount: number }) => ({ source: l.source, id: l.id, method: l.method, amount: l.amount, ref: '' })),
      reason: '会员退卡',
      grantId: g.body.grantId,
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
  });
});
