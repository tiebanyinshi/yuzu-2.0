// 团员结账挂账到协议单位（店主 2026-12-18 CX100「挂到协议单位，选单位与额度照普通结账，账上记团员的手牌号与团队主手牌」，docs/CASHIER_REVAMP.md 第 15.8 节）：
//   · 离场时先占额度、记成这张牌带「照原方式转记」的预付，不生成应收；没进钱箱，交班、日结的押金收退都不列；
//   · 权限、单位在不在用、额度照普通结账核对；占着的额度普通结账、回头客、别的团都用不了，两边并发抢最后一点额度只成一笔；
//   · 团队最后一起结账：抵扣行要整笔抵，漏带时按应收够不够抵判断（够就拒绝）；生成应收，写团员手牌号与团队主手牌，签单人是离场时写的；
//     这时不再看挂账权限、单位停没停用、额度（离场时已经签过字、占过额度）；
//   · 整单免单这样让应收不够抵的，挂账整笔放掉、不生成应收；反结账作废应收，回款核销过的不能反结账；
//   · 原样重提拿回原结果；同编号换单位只成一笔；交班先拿到班次的整笔拒绝；自检与日结全过。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import type { ArAccount, ArAccountDetail, ArAccountOption } from '@shared/ar';
import type { CheckoutDetail } from '@shared/checkout';
import { receivableChecks } from '../src/server/modules/receivables';
import { api, mapItems } from './helpers';
import { test } from './steps';
import { errorCode, teamLeaveKit, type Pay, type TeamLeaveKit } from './team-leave-kit';

let k: TeamLeaveKit;
let accounts = 0;
/** 新建一个协议单位（每一步各用各的，额度互不影响） */
const account = async (creditLimitCents: number | null = null) => {
  accounts += 1;
  const code = `TL${String(accounts).padStart(2, '0')}`;
  const r = await api<ArAccount[]>(k.app, k.ctx.owner, 'POST', '/api/erp/receivables/accounts', { code, name: `挂账单位${accounts}`, creditLimitCents });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.find((a) => a.code === code)!;
};
const setAccount = async (id: number, patch: { active?: boolean; limit?: number | null }) => {
  if (patch.active !== undefined) await k.ctx.sql`UPDATE ar_accounts SET active = ${patch.active} WHERE id = ${id}`;
  if (patch.limit !== undefined) await k.ctx.sql`UPDATE ar_accounts SET credit_limit_cents = ${patch.limit} WHERE id = ${id}`;
};
const onAccount = (accountId: number, amount = 8800, signer = '张会计'): Pay => ({ method: 'on_account', accountId, signer, amount });
const option = async (id: number) => (await api<ArAccountOption[]>(k.app, k.duty, 'GET', '/api/ar-accounts/options')).body.find((a) => a.id === id)!;
const detail = async (id: number) => (await api<ArAccountDetail>(k.app, k.ctx.owner, 'GET', `/api/erp/receivables/accounts/${id}`)).body;
const deposits = (visitId: number) =>
  k.ctx.sql<
    { id: number; depositNo: string; method: string; amount: number; status: string; carried: boolean; arAccountId: number | null; ref: string; shiftId: number | null; refundKind: string | null }[]
  >`
    SELECT id::int AS id, deposit_no, method, amount::int AS amount, status, carried, ar_account_id::int AS ar_account_id, ref, shift_id::int AS shift_id, refund_kind
    FROM tag_deposits WHERE visit_id = ${visitId} ORDER BY id`;
const charges = (accountId: number) =>
  k.ctx.sql<{ amount: number; signer: string; note: string; status: string; checkoutId: number }[]>`
    SELECT amount_cents::int AS amount, signer, note, status, checkout_id::int AS checkout_id FROM ar_charges WHERE account_id = ${accountId} ORDER BY id`;
const leaveOnAccount = async (visitId: number, accountId: number, signer?: string) => {
  const r = await k.leave(await k.plan([visitId]), [onAccount(accountId, 8800, signer)], k.duty);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const arOk = async () => {
  for (const c of await receivableChecks(k.ctx.sql)) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};

beforeAll(async () => {
  k = await teamLeaveKit({ prefix: 'A', packageCode: 'ACC' });
}, 60_000);
afterAll(async () => k?.ctx.close());

test('离场时挂账：占额度、不生成应收', async ({ step }) => {
  await step('没有挂账权限、一次挂两笔、没写签单人、负责人先走的定金：都拒绝，没离场、什么都没记', async () => {
    const acc = await account();
    const { ids } = await k.team(3);
    const p = await k.plan([ids[1]!]);
    expect(p.collect).toBe(8800);
    const denied = await k.leave(p, [onAccount(acc.id)]);
    expect([denied.status, errorCode(denied)]).toEqual([403, 'FORBIDDEN']);
    expect((await k.leave(p, [onAccount(acc.id, 4400), onAccount(acc.id, 4400)], k.duty)).status).toBe(400);
    expect((await k.leave(p, [onAccount(acc.id, 8800, ' ')], k.duty)).status).toBe(400);
    const less = await k.leave(p, [onAccount(acc.id, 8000)], k.duty);
    expect([less.status, errorCode(less)]).toEqual([409, 'PREPAY_REQUIRED']);
    const m = await k.split(ids[0]!);
    const boss = await api(k.app, k.duty, 'POST', `/api/frontdesk/visits/${ids[0]}/team-leave`, {
      clientKey: randomUUID(),
      expectedMaster: m.masterAmount,
      expectedSelf: m.selfAmount,
      payments: [onAccount(acc.id, m.needPrepay)],
    });
    expect([boss.status, errorCode(boss)]).toEqual([422, 'TEAM_LEAVE_ACCOUNT_MASTER']);
    for (const id of ids) {
      expect(await k.leftAt(id)).toBeNull();
      expect(await deposits(id)).toEqual([]);
    }
  });

  await step('值班经理挂 ¥88：记成带转记标记的预付、占着额度，应收一条都没有，钱箱与押金收退不变；原样重提不多记，离场以后不能单独退', async () => {
    const acc = await account(20000);
    const { ids } = await k.team(3);
    const before = await k.shift(k.duty);
    const dayBefore = (await k.settlement()).deposits;
    const p = await k.plan([ids[1]!]);
    const key = randomUUID();
    const r = await k.leave(p, [onAccount(acc.id)], k.duty, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await k.leftAt(ids[1]!)).not.toBeNull();
    const [d] = await deposits(ids[1]!);
    expect(d).toMatchObject({ method: 'on_account', amount: 8800, status: 'held', carried: true, arAccountId: acc.id, ref: '张会计', shiftId: before.id });
    expect(await charges(acc.id)).toEqual([]);
    expect(await option(acc.id)).toMatchObject({ outstandingCents: 0, heldCents: 8800 });
    expect((await detail(acc.id)).account).toMatchObject({ outstandingCents: 0, heldCents: 8800 });
    expect(await k.split(ids[1]!)).toMatchObject({ prepaid: 8800, needPrepay: 0 });
    const after = await k.shift(k.duty);
    expect(after.summary.cash).toEqual(before.summary.cash);
    expect(after.summary.deposits).toEqual(before.summary.deposits);
    expect((await k.settlement()).deposits).toEqual(dayBefore);
    // 原样重提：拿回原结果；同编号换了单位、改成现金：拒绝
    expect((await k.leave(p, [onAccount(acc.id)], k.duty, key)).status).toBe(200);
    const other = await account();
    expect(errorCode(await k.leave(p, [onAccount(other.id)], k.duty, key))).toBe('IDEMPOTENCY_CONFLICT');
    expect(errorCode(await k.leave(p, [{ method: 'cash', amount: 8800, ref: '' }], k.duty, key))).toBe('IDEMPOTENCY_CONFLICT');
    expect(await deposits(ids[1]!)).toHaveLength(1);
    expect((await option(other.id)).heldCents).toBe(0);
    const refund = await api(k.app, k.duty, 'POST', `/api/frontdesk/deposits/${d!.id}/refund`, { clientKey: randomUUID() });
    expect([refund.status, errorCode(refund)]).toEqual([409, 'TEAM_LEFT']);
    await k.booksOk();
  });

  await step('额度 ¥100 占了 ¥88：别的团、普通结账再挂 ¥88 都超；只挂剩下的 ¥12、其余现金能走', async () => {
    const acc = await account(10000);
    const one = await k.team(3);
    await leaveOnAccount(one.ids[1]!, acc.id);
    const two = await k.team(3);
    const p = await k.plan([two.ids[1]!]);
    const over = await k.leave(p, [onAccount(acc.id)], k.duty);
    expect([over.status, errorCode(over)]).toEqual([422, 'AR_LIMIT']);
    expect(over.body).toMatchObject({ error: { message: expect.stringContaining('其中团员结账挂着、等团队一起结的 ¥88.00'), details: { limitCents: 10000, openCents: 0, heldCents: 8800 } } });
    // 普通结账也算上占着的（一位散客挂 ¥12.01）
    const tag = 'A190';
    const walk = await api<{ visits: { id: number }[] }>(k.app, k.ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male' }] });
    const guest = walk.body.visits[0]!.id;
    const plain = await k.settle([guest], { cookie: k.duty, change: () => [onAccount(acc.id, 1201)] });
    expect([plain.res.status, errorCode(plain.res)]).toEqual([422, 'AR_LIMIT']);
    const mix = await k.leave(p, [onAccount(acc.id, 1200), { method: 'cash', amount: 7600, ref: '' }], k.duty);
    expect(mix.status, JSON.stringify(mix.body)).toBe(200);
    expect(await deposits(two.ids[1]!)).toMatchObject([
      { method: 'on_account', amount: 1200, carried: true },
      { method: 'cash', amount: 7600, carried: false },
    ]);
    expect((await option(acc.id)).heldCents).toBe(10000);
    expect((await k.leave(await k.plan([two.ids[2]!]), [onAccount(acc.id, 1), { method: 'cash', amount: 8799, ref: '' }], k.duty)).status).toBe(422);
  });

  await step('两个团并发抢最后的额度：一成一拒，合计不超', async () => {
    const acc = await account(10000);
    const one = await k.team(3);
    const two = await k.team(3);
    const [pa, pb] = [await k.plan([one.ids[1]!]), await k.plan([two.ids[1]!])];
    const release = await k.hold((tx) => tx`SELECT id FROM ar_accounts WHERE id = ${acc.id} FOR UPDATE`);
    const sent = [k.leave(pa, [onAccount(acc.id)], k.duty), k.leave(pb, [onAccount(acc.id)], k.duty)];
    await k.waitForLockWaiters(2);
    await release();
    const done = await Promise.all(sent);
    expect(done.map((r) => r.status).sort()).toEqual([200, 422]);
    expect(errorCode(done.find((r) => r.status === 422)!)).toBe('AR_LIMIT');
    expect((await option(acc.id)).heldCents).toBe(8800);
    // 没成的那一位没离场、什么都没记
    const lost = done[0]!.status === 200 ? two.ids[1]! : one.ids[1]!;
    expect(await k.leftAt(lost)).toBeNull();
    expect(await deposits(lost)).toEqual([]);
  });

  await step('停用的单位、不存在的单位、应收与挂账模块关着：都拒绝，没离场', async () => {
    const acc = await account();
    const { ids } = await k.team(3);
    const p = await k.plan([ids[1]!]);
    await setAccount(acc.id, { active: false });
    expect(errorCode(await k.leave(p, [onAccount(acc.id)], k.duty))).toBe('AR_ACCOUNT_INVALID');
    expect(errorCode(await k.leave(p, [onAccount(999999)], k.duty))).toBe('AR_ACCOUNT_INVALID');
    await setAccount(acc.id, { active: true });
    const switchModule = async (on: boolean) => expect((await api(k.app, k.ctx.owner, 'PUT', '/api/erp/modules', { modules: { receivables: on } })).status).toBe(200);
    await switchModule(false);
    try {
      expect(errorCode(await k.leave(p, [onAccount(acc.id)], k.duty))).toBe('ERP_MODULE_DISABLED');
    } finally {
      await switchModule(true);
    }
    expect(await k.leftAt(ids[1]!)).toBeNull();
    expect(await deposits(ids[1]!)).toEqual([]);
  });

  await step('同编号换单位并发：一成一拒，只占一个单位的额度', async () => {
    const [x, y] = [await account(), await account()];
    const { ids, codes } = await k.team(3);
    const p = await k.plan([ids[1]!]);
    const key = randomUUID();
    const release = await k.hold((tx) => tx`SELECT id FROM hand_tags WHERE code = ${codes[1]!} FOR UPDATE`);
    const sent = [k.leave(p, [onAccount(x.id)], k.duty, key), k.leave(p, [onAccount(y.id)], k.duty, key)];
    await k.waitForLockWaiters(2);
    await release();
    const done = await Promise.all(sent);
    expect(done.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(errorCode(done.find((r) => r.status === 409)!)).toBe('IDEMPOTENCY_CONFLICT');
    expect(await deposits(ids[1]!)).toHaveLength(1);
    expect((await option(x.id)).heldCents! + (await option(y.id)).heldCents!).toBe(8800);
  });

  await step('一笔挂账付两张：按张拆成各自的预付，都记这个单位、同一个签单人', async () => {
    const acc = await account();
    const { ids } = await k.team(4);
    const r = await k.leave(await k.plan([ids[1]!, ids[2]!]), [onAccount(acc.id, 17600, '李主任')], k.duty);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    for (const id of [ids[1]!, ids[2]!]) expect(await deposits(id)).toMatchObject([{ method: 'on_account', amount: 8800, arAccountId: acc.id, ref: '李主任', carried: true }]);
    const done = await k.settle(ids);
    expect(done.res.status, JSON.stringify(done.res.body)).toBe(200);
    expect(await charges(acc.id)).toMatchObject([
      { amount: 8800, signer: '李主任', status: 'open' },
      { amount: 8800, signer: '李主任', status: 'open' },
    ]);
    await k.booksOk();
    await arOk();
  });
});

test('团队最后一起结账：转成应收', async ({ step }) => {
  await step('离场以后单位停用、额度调低，由没有挂账权限的收银员结：照样转记，应收写签单人、团员手牌号与主手牌；钱箱只多这次收的', async () => {
    const acc = await account(8800);
    const { ids, codes } = await k.team(3);
    await leaveOnAccount(ids[1]!, acc.id, '王总');
    await setAccount(acc.id, { active: false, limit: 100 });
    const before = await k.shift();
    const done = await k.settle(ids);
    expect(done.res.status, JSON.stringify(done.res.body)).toBe(200);
    // 原样重提：拿回原结果，不多记一条应收
    expect((await api(k.app, k.ctx.clerk, 'POST', '/api/frontdesk/checkouts', done.body)).body.id).toBe(done.res.body.id);
    const [d] = await deposits(ids[1]!);
    expect(d).toMatchObject({ status: 'refunded', refundKind: 'checkout' });
    const checkout = done.res.body as CheckoutDetail;
    expect(await charges(acc.id)).toEqual([{ amount: 8800, signer: '王总', note: `团员 ${codes[1]} · 主手牌 ${codes[0]}`, status: 'open', checkoutId: checkout.id }]);
    const row = checkout.payments.find((p) => p.method === 'on_account')!;
    expect(row).toMatchObject({ amount: 8800, ref: `王总 · 预付 ${d!.depositNo} 抵扣`, accountName: acc.name });
    // 结账单上写得出这一笔是哪张手牌先付的
    expect(checkout.prepaid).toMatchObject([{ paymentId: row.id, depositNo: d!.depositNo }]);
    expect(done.cash).toBe(done.payable - 8800);
    expect((await k.shift()).summary.cash.expected - before.summary.cash.expected).toBe(done.cash);
    // 占着的额度变成没结清的，不重复算；财务那边看得到写的手牌
    expect((await detail(acc.id)).account).toMatchObject({ outstandingCents: 8800, heldCents: 0 });
    expect((await detail(acc.id)).charges[0]).toMatchObject({ signer: '王总', note: `团员 ${codes[1]} · 主手牌 ${codes[0]}`, amountCents: 8800 });
    await k.booksOk();
    await arOk();
  });

  await step('漏带、只抵一部分、换单位、换签单人：都拒绝，挂账还占着额度、没生成应收', async () => {
    const [acc, other] = [await account(), await account()];
    const { ids } = await k.team(3);
    await leaveOnAccount(ids[1]!, acc.id);
    const [d] = await deposits(ids[1]!);
    const miss = await k.settle(ids, { change: () => [] });
    expect([miss.res.status, errorCode(miss.res)]).toEqual([409, 'DEPOSIT_CARRY_REQUIRED']);
    expect(miss.res.body).toMatchObject({ error: { message: expect.stringContaining(d!.depositNo), details: { depositNo: d!.depositNo, amount: 8800 } } });
    const change = (patch: object) => k.settle(ids, { change: (rows) => rows.map((r) => ({ ...r, ...patch })) });
    for (const patch of [{ amount: 8000 }, { accountId: other.id }, { signer: '李四' }, { depositNo: 'YJ-NOT-HERE' }]) {
      const r = (await change(patch)).res;
      expect(errorCode(r), JSON.stringify(patch)).toBe('DEPOSIT_CHANGED');
    }
    // 收款方式换成现金：押金记的不是现金
    const cash = await k.settle(ids, { change: (rows) => rows.map((r) => ({ method: 'cash', amount: r.amount, ref: '', depositNo: r.depositNo! })) });
    expect(errorCode(cash.res)).toBe('DEPOSIT_CHANGED');
    expect((await deposits(ids[1]!))[0]).toMatchObject({ status: 'held' });
    expect([await charges(acc.id), await charges(other.id)]).toEqual([[], []]);
    expect((await option(acc.id)).heldCents).toBe(8800);
    expect((await k.settle(ids)).res.status).toBe(200);
  });

  await step('两位团员挂到两个单位：两条应收，按单位编号升序写', async () => {
    const [low, high] = [await account(), await account()];
    const { ids } = await k.team(3);
    await leaveOnAccount(ids[1]!, high.id);
    await leaveOnAccount(ids[2]!, low.id);
    const done = await k.settle(ids);
    expect(done.res.status, JSON.stringify(done.res.body)).toBe(200);
    const rows = await k.ctx.sql<{ accountId: number }[]>`SELECT account_id::int AS account_id FROM ar_charges WHERE checkout_id = ${done.res.body.id} ORDER BY id`;
    expect(rows.map((r) => r.accountId)).toEqual([low.id, high.id]);
    await k.booksOk();
    await arOk();
  });

  await step('主手牌剩下的也挂同一个单位：额度算上刚转过来的，超了拒绝；够了两笔应收各记各的，主手牌那条没有说明', async () => {
    const acc = await account(20000);
    const { ids, codes } = await k.team(3);
    await leaveOnAccount(ids[1]!, acc.id);
    const rest = (rows: Pay[]) => [...rows];
    const probe = await k.preview(ids);
    const left = probe.totalAmount - (probe.lineDiscountAmount ?? 0) - 8800;
    await setAccount(acc.id, { limit: 8800 + left - 1 });
    // 新挂的排在抵扣行前面发也一样
    const mine = (rows: Pay[]) => [onAccount(acc.id, left, '负责人'), ...rest(rows)];
    const over = await k.settle(ids, { change: mine, cookie: k.duty });
    expect([over.res.status, errorCode(over.res)]).toEqual([422, 'AR_LIMIT']);
    // 没有挂账权限的收银员只能转记，不能新挂
    expect((await k.settle(ids, { change: mine })).res.status).toBe(403);
    await setAccount(acc.id, { limit: 8800 + left });
    const ok = await k.settle(ids, { change: mine, cookie: k.duty });
    expect(ok.res.status, JSON.stringify(ok.res.body)).toBe(200);
    expect(await charges(acc.id)).toMatchObject([
      { amount: 8800, signer: '张会计', note: `团员 ${codes[1]} · 主手牌 ${codes[0]}` },
      { amount: left, signer: '负责人', note: '' },
    ]);
    await k.booksOk();
  });

  await step('整单免单：应收不够抵，挂账整笔放掉、不生成应收，额度放开', async () => {
    const acc = await account(8800);
    const { ids } = await k.team(3);
    await leaveOnAccount(ids[1]!, acc.id);
    const due = (await k.preview(ids)).totalAmount;
    const free = async (amount: number) => ({ method: 'discount', amount, grantId: await k.grant(ids, amount, '投诉补偿') });
    // 免掉以后剩下的还够抵：不许不带
    const enough = await free(due - 8800);
    expect(errorCode((await k.settle(ids, { change: () => [enough] })).res)).toBe('DEPOSIT_CARRY_REQUIRED');
    // 剩 ¥87.99：抵不下，整笔放掉，剩下的收现金
    const waive = await free(due - 8799);
    const done = await k.settle(ids, { change: () => [waive] });
    expect(done.res.status, JSON.stringify(done.res.body)).toBe(200);
    expect(done.cash).toBe(8799);
    expect((await deposits(ids[1]!))[0]).toMatchObject({ status: 'refunded', refundKind: 'checkout' });
    expect(await charges(acc.id)).toEqual([]);
    expect(await option(acc.id)).toMatchObject({ outstandingCents: 0, heldCents: 0 });
    // 审计写明放掉了哪一笔
    const [log] = await k.ctx.sql<{ detail: { depositsReleased?: { amount: number }[] } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'frontdesk_checkout' AND target_id = ${String(done.res.body.id)}`;
    expect(log!.detail.depositsReleased).toMatchObject([{ method: 'on_account', amount: 8800 }]);
    await k.booksOk();
    await arOk();
  });

  await step('两笔挂账只够抵一笔：带一笔可以，两笔都不带拒绝', async () => {
    const acc = await account();
    const { ids } = await k.team(3);
    await leaveOnAccount(ids[1]!, acc.id);
    await leaveOnAccount(ids[2]!, acc.id);
    const due = (await k.preview(ids)).totalAmount;
    const waive = { method: 'discount', amount: due - 10000, grantId: await k.grant(ids, due - 10000, '投诉补偿') };
    expect(errorCode((await k.settle(ids, { change: () => [waive] })).res)).toBe('DEPOSIT_CARRY_REQUIRED');
    const done = await k.settle(ids, { change: (rows) => [waive, rows[0]!] });
    expect(done.res.status, JSON.stringify(done.res.body)).toBe(200);
    expect(done.cash).toBe(1200);
    expect(await charges(acc.id)).toMatchObject([{ amount: 8800, status: 'open' }]);
    await k.booksOk();
    await arOk();
  });

  await step('反结账：应收作废、额度放开，预付不回到押着；重结要重新收；登记过回款的不能反结账', async () => {
    const acc = await account(10000);
    const { ids } = await k.team(3);
    await leaveOnAccount(ids[1]!, acc.id);
    const first = await k.settle(ids);
    expect(first.res.status, JSON.stringify(first.res.body)).toBe(200);
    const drawer = await k.shift();
    const back = (id: number) => api(k.app, k.duty, 'POST', `/api/frontdesk/checkouts/${id}/void`, { reason: '收错了重结', refundShiftId: drawer.id });
    const undone = await back(first.res.body.id);
    expect(undone.status, JSON.stringify(undone.body)).toBe(200);
    expect(await charges(acc.id)).toMatchObject([{ amount: 8800, status: 'voided' }]);
    expect(await option(acc.id)).toMatchObject({ outstandingCents: 0, heldCents: 0 });
    // 退的只有这次收的现金：挂账没进过钱箱
    expect(drawer.summary.cash.expected - (await k.shift()).summary.cash.expected).toBe(first.cash);
    expect(await k.split(ids[1]!)).toMatchObject({ prepaid: 0 });
    await arOk();
    // 重结：他那份由重结的人重新收，要挂就再挂一次（照普通结账核对权限与额度）
    const again = await k.settle(ids, { change: () => [onAccount(acc.id, 8800, '补签')], cookie: k.duty });
    expect(again.res.status, JSON.stringify(again.res.body)).toBe(200);
    expect(await charges(acc.id)).toMatchObject([
      { amount: 8800, status: 'voided' },
      { amount: 8800, status: 'open', signer: '补签' },
    ]);
    await k.booksOk();
    const paid = await api(k.app, k.ctx.owner, 'POST', '/api/erp/receivables/collections', {
      clientKey: randomUUID(),
      accountId: acc.id,
      collectedOn: k.today,
      method: 'bank_transfer',
      amountCents: 100,
    });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    const refused = await back(again.res.body.id);
    expect([refused.status, errorCode(refused)]).toEqual([409, 'AR_COLLECTED']);
    await arOk();
  });

  await step('不是押着的预付、桌台结账带上抵扣编号：不能绕过挂账权限与额度', async () => {
    const acc = await account(1);
    const walk = await api<{ visits: { id: number }[] }>(k.app, k.ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'A191', zone: 'male' }] });
    const fake = { depositNo: 'YJ-FAKE' };
    const r = await k.settle([walk.body.visits[0]!.id], { change: () => [{ ...onAccount(acc.id, 5000), ...fake }] });
    expect(errorCode(r.res)).toBe('DEPOSIT_CHANGED');
    expect((await api(k.app, k.ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true })).status).toBe(200);
    const station = await api<{ stations: { id: number }[] }>(k.app, k.ctx.owner, 'POST', '/api/admin/dining/stations', { name: '水吧' });
    const dish = await k.newItem('水果茶', 8800);
    await mapItems(k.ctx, [{ id: dish.id, stationId: station.body.stations[0]!.id }]);
    const made = await api(k.app, k.ctx.owner, 'POST', '/api/admin/dining/tables', { name: 'T1', area: '大厅', seats: 4 });
    expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
    const tableId = (await k.ctx.sql<{ id: number }[]>`SELECT id::int AS id FROM dining_tables ORDER BY id LIMIT 1`)[0]!.id;
    const opened = await api<{ id: number }>(k.app, k.ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId, guests: 2 });
    expect(opened.status, JSON.stringify(opened.body)).toBeLessThan(300);
    const order = await api(k.app, k.ctx.clerk, 'POST', `/api/dining/tables/sessions/${opened.body.id}/orders`, {
      clientKey: randomUUID(),
      lines: [{ itemId: dish.id, quantity: 1 }],
      expectedTotal: 8800,
    });
    expect(order.status, JSON.stringify(order.body)).toBeLessThan(300);
    const table = await api(k.app, k.ctx.clerk, 'POST', '/api/dining/tables/checkout', {
      clientKey: randomUUID(),
      sessionIds: [opened.body.id],
      expectedTotal: 8800,
      payments: [{ ...onAccount(acc.id), ...fake }],
    });
    expect(errorCode(table)).toBe('DEPOSIT_CHANGED');
    expect(await charges(acc.id)).toEqual([]);
  });

  // 放最后：交了值班经理的班
  await step('交班：先交了班的整笔拒绝、没占额度；挂过的那笔交班以后原样重提照旧拿回原结果', async () => {
    const acc = await account(20000);
    const { ids } = await k.team(4);
    const [pa, pb] = [await k.plan([ids[1]!]), await k.plan([ids[2]!])];
    const key = randomUUID();
    const paid = await k.leave(pa, [onAccount(acc.id)], k.duty, key);
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    const mine = await k.shift(k.duty);
    // 交班先拿到班次，写交班审计时停在提交之前；这时开始的离场排在它后面
    const release = await k.hold((tx) => tx`LOCK TABLE audit_logs IN SHARE MODE`);
    const closing = k.closeShift(mine, k.duty);
    await k.waitForLockWaiters(1);
    const late = k.leave(pb, [onAccount(acc.id)], k.duty);
    await k.waitForLockWaiters(2);
    await release();
    const closed = await closing;
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    const r = await late;
    expect([r.status, errorCode(r)]).toEqual([409, 'SHIFT_CLOSED']);
    expect(await k.leftAt(ids[2]!)).toBeNull();
    expect((await option(acc.id)).heldCents).toBe(8800);
    expect((await k.leave(pa, [onAccount(acc.id)], k.duty, key)).status).toBe(200);
    expect(await deposits(ids[1]!)).toHaveLength(1);
    await k.booksOk();
  });
});
