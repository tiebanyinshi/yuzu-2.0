// 部门营业额快照把优惠摊到各项，拦两件事：
//   · 一张团购券抵几项、除不尽时各项各自四舍五入，合计多出 1 分，剩下的整单免掉时某一项的优惠超过应收，整笔结不了账；
//   · 改分摊算法（每加一种优惠都要重建数据库函数）时合计对不上。几百张随机账单核对：应收、优惠合计逐分相等，每项优惠在 0 到应收之间，
//     与康美业绩那份 TypeScript 实现（allocateCheckoutLevelDiscounts）合计一致；没有团购券、能整除的与上一版逐分相同。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { allocateCheckoutLevelDiscounts } from '../src/shared/kangmei-sales';
import { addItem, chargeVisit, checkinTag, checkoutPreview, frontdeskChecksOk, postCheckout, seqTag } from './desk-kit';
import { api, ok, PASSWORD, setup, type TestContext } from './helpers';
import { fc, RUNS, SEED } from './property';
import { FIFTY_ON_THREE, PREVIOUS, snapshotRows, stageBills, type SnapshotBill, type SnapshotRow } from './snapshot-kit';
import { test } from './steps';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx?.close());

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
/** 总额里取一部分：千分之几，至少 1 分、至多全部 */
const part = (total: number, permille: number) => (total > 0 ? 1 + Math.floor(((total - 1) * permille) / 1000) : 0);

// 每行归一种：不沾券、第一张团购券抵、第二张团购券抵（一项只能用一张券抵）、店内券命中（打过折、团购券抵过的不进店内券，照应用的规矩）
const lineArb = fc.record({
  name: fc.constantFrom('甲', '乙', '丙'),
  room: fc.boolean(),
  amount: fc.oneof(fc.integer({ min: 1, max: 3 }), fc.integer({ min: 1, max: 120 }), fc.integer({ min: 1, max: 20_000 }), fc.integer({ min: 1, max: 3_000_000 })),
  offPermille: fc.oneof({ weight: 3, arbitrary: fc.constant(null) }, { weight: 1, arbitrary: fc.integer({ min: 0, max: 1000 }) }),
  role: fc.constantFrom('plain', 'first', 'first', 'first', 'first', 'second', 'second', 'perk'),
});
const billArb = fc.record({
  lines: fc.array(lineArb, { minLength: 1, maxLength: 8 }),
  coupon: fc.boolean(),
  faces: fc.tuple(fc.integer({ min: 0, max: 1000 }), fc.integer({ min: 0, max: 1000 })),
  perkPermille: fc.option(fc.integer({ min: 0, max: 1000 })),
  waive: fc.constantFrom('none', 'all', 'all', 'some'),
  waivePermille: fc.integer({ min: 0, max: 1000 }),
});

function toBill(id: number, r: typeof billArb extends fc.Arbitrary<infer T> ? T : never): SnapshotBill {
  const lines = r.lines.map((l, i) => ({
    id: id * 100 + i,
    name: l.name,
    room: l.room,
    amount: l.amount,
    off: l.offPermille === null || l.role === 'perk' ? 0 : part(l.amount, l.offPermille),
    role: l.role === 'first' || l.role === 'second' ? (r.coupon ? l.role : 'plain') : l.role,
  }));
  const pick = (role: string) => lines.filter((l) => l.role === role);
  const net = (xs: typeof lines) => sum(xs.map((l) => l.amount - l.off));
  const coupons = (['first', 'second'] as const).map((role, i) => ({ amount: part(net(pick(role)), r.faces[i]!), lineIds: pick(role).map((l) => l.id) })).filter((c) => c.amount > 0);
  const hit = pick('perk');
  const perk = r.perkPermille !== null && hit.length ? { amount: part(net(hit), r.perkPermille), lineIds: hit.map((l) => l.id) } : null;
  // 整单优惠至多到它的基数：扣掉单项打折、团购券抵掉的、店内券命中的那几行（不打折上折）
  const base = net(perk ? lines.filter((l) => l.role !== 'perk') : lines) - sum(coupons.map((c) => c.amount));
  const waive = r.waive === 'none' ? 0 : r.waive === 'all' ? base : part(base, r.waivePermille);
  return { id, lines: lines.map(({ role: _, ...l }) => l), coupons, perk, waive };
}

const couponShares = (b: SnapshotBill) =>
  b.coupons.map((c) => {
    const nets = b.lines.filter((l) => c.lineIds.includes(l.id)).map((l) => l.amount - l.off);
    return { amount: c.amount, nets, total: sum(nets) };
  });
/** 每张团购券都正好除尽（没有团购券的也算） */
const divides = (b: SnapshotBill) => couponShares(b).every((c) => c.nets.every((n) => (n * c.amount) % c.total === 0));
/** 上一版的四舍五入凑巧合计正好的：新旧也该逐分相同 */
const roundsExactly = (b: SnapshotBill) => couponShares(b).every((c) => sum(c.nets.map((n) => Math.floor((2 * n * c.amount + c.total) / (2 * c.total)))) === c.amount);

/** 康美业绩那一份：每行扣完结账单级优惠剩多少 */
const kangmeiNet = (b: SnapshotBill) =>
  allocateCheckoutLevelDiscounts(
    b.lines.map((l) => ({ lineId: l.id, listAmount: l.amount, afterLineDiscount: l.amount - l.off })),
    [...(b.perk ? [{ method: 'store_coupon' as const, ...b.perk }] : []), ...(b.waive ? [{ method: 'discount' as const, amount: b.waive, lineIds: null }] : [])],
    b.coupons,
  );

function problemsOf(b: SnapshotBill, rows: readonly SnapshotRow[], before: readonly SnapshotRow[]): string[] {
  const out: string[] = [];
  const off = sum(b.lines.map((l) => l.off)) + (b.perk?.amount ?? 0) + b.waive;
  const total = sum(b.lines.map((l) => l.amount));
  if (sum(rows.map((r) => r.amount)) !== total) out.push('应收合计对不上');
  if (sum(rows.map((r) => r.discount)) !== off) out.push('优惠合计对不上');
  if (!rows.every((r) => r.discount >= 0 && r.discount <= r.amount)) out.push('有一项的优惠超过应收（或为负）');
  const net = kangmeiNet(b);
  if (sum([...net.values()]) !== total - off) out.push('与康美业绩那份合计不一致');
  // 整单免掉、没用店内券的：剩下的正好是团购券抵的，逐项与康美那份一致——零头补到哪一行，两份是同一条规则
  if (!b.perk && b.waive > 0 && b.waive === total - sum(b.lines.map((l) => l.off)) - sum(b.coupons.map((c) => c.amount))) {
    const left = (r: SnapshotRow) => sum(b.lines.filter((l) => l.name === r.name && (l.room ? '客房' : '其他（手动金额、赔偿等）') === r.category).map((l) => net.get(l.id)!));
    if (!rows.every((r) => r.amount - r.discount === left(r))) out.push('团购券的零头与康美业绩那份补在不同的项上');
  }
  if (roundsExactly(b) && JSON.stringify(rows) !== JSON.stringify(before)) out.push('没有团购券或能整除的，和上一版不一样');
  return out;
}

/** 三样不同名、同价的用一张 ¥50 抵：每样舍去的零头一样多，差的 2 分补给先点的两样 */
const THREE_NAMES: SnapshotBill = {
  ...FIFTY_ON_THREE,
  id: 2,
  lines: FIFTY_ON_THREE.lines.map((l, i) => ({ ...l, id: 20 + i, name: ['果盘', '奶茶', '汤面', '门票'][i]! })),
  coupons: [{ amount: 5000, lineIds: [20, 21, 22] }],
};

test('几百张随机账单：各项应收、优惠逐分归位', async ({ step }) => {
  const bills = [FIFTY_ON_THREE, THREE_NAMES, ...fc.sample(billArb, { seed: SEED, numRuns: RUNS }).map((r, i) => toBill(i + 3, r))];
  const [rows, before] = await ctx.sql.begin(async (tx) => {
    await stageBills(tx, bills);
    return [await snapshotRows(tx), await snapshotRows(tx, PREVIOUS)] as const;
  });
  await step('这批账单每种情形都有：没用团购券、除得尽、除不尽、各自四舍五入合计不正好、两张券、叠店内券', () => {
    const seen = (f: (b: SnapshotBill) => boolean) => bills.filter(f).length;
    expect(seen((b) => b.coupons.length === 0 && b.waive > 0)).toBeGreaterThan(20);
    expect(seen((b) => b.coupons.length > 0 && divides(b))).toBeGreaterThan(20);
    expect(seen((b) => !divides(b))).toBeGreaterThan(20);
    expect(seen((b) => !roundsExactly(b))).toBeGreaterThan(10);
    expect(seen((b) => b.coupons.length === 2)).toBeGreaterThan(20);
    expect(seen((b) => b.coupons.length > 0 && !!b.perk && b.waive > 0)).toBeGreaterThan(20);
  });
  await step('上一版的四舍五入在这批账单里会超过应收（用例拦得住它）', () => {
    expect([...before.values()].filter((xs) => xs.some((r) => r.discount > r.amount)).length).toBeGreaterThan(0);
  });
  await step('¥50 抵三份 ¥88、剩下免单：果盘还剩券抵的 ¥50，门票全免', () => {
    expect(rows.get(1)!.map((r) => [r.name, r.amount, r.discount])).toEqual([
      ['果盘', 26_400, 21_400],
      ['门票', 49_900, 49_900],
    ]);
  });
  await step('三样同价的用一张 ¥50 抵、剩下免单：零头补给先点的，三样各剩 16.67、16.67、16.66', () => {
    const left = new Map(rows.get(2)!.map((r) => [r.name, r.amount - r.discount]));
    expect(['果盘', '奶茶', '汤面', '门票'].map((name) => left.get(name))).toEqual([1667, 1667, 1666, 0]);
  });
  await step('每一张：应收合计、优惠合计、每项上限、与康美业绩一致、与上一版对照', () => {
    const bad = bills.flatMap((b) => {
      const problems = problemsOf(b, rows.get(b.id) ?? [], before.get(b.id) ?? []);
      return problems.length ? [{ problems, bill: b, rows: rows.get(b.id) }] : [];
    });
    expect(bad.length, JSON.stringify(bad.slice(0, 3))).toBe(0);
  });
});

test('收银台：三份果盘登一张团购券一起抵，剩下的整单优惠', async ({ step }) => {
  await ok(api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 9, width: 3, zone: 'male' }));
  await ok(api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 }));
  const fruit = await addItem(ctx, { name: '果盘', category: '饮品', price: 8800 });
  let no = 0;
  /** 开一块手牌点三份果盘（一份一行），登一张券抵这三份 */
  const enter = async (faceCents: number) => {
    const v = await checkinTag(ctx, seqTag('K', ++no));
    for (let i = 0; i < 2; i++) await chargeVisit(ctx, v.id, [{ itemId: fruit, quantity: 1 }], 8800);
    const d = await chargeVisit(ctx, v.id, [{ itemId: fruit, quantity: 1 }], 8800);
    const lineIds = d.lines.filter((l) => l.name === '果盘' && l.status === 'active').map((l) => l.id);
    expect(lineIds).toHaveLength(3);
    await ok(
      api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.id}/group-buys`, { clientKey: randomUUID(), platform: 'meituan', dealName: '代金券', code: `MT9000000${no}`, faceCents, lineIds }),
    );
    return v.id;
  };
  /** 券抵完剩下的由店主授权免掉，留 keep 收现金 */
  const settle = async (visitId: number, keep = 0) => {
    const p = await checkoutPreview(ctx, [visitId]);
    const g = p.groupBuys![0]!;
    const off = p.totalAmount - g.amount - keep;
    const scope = { visitIds: [visitId], amount: off, reason: '招待' };
    const { grantId } = await ok(api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', { purpose: 'checkout_discount', scope, mode: 'password', username: 'owner', password: PASSWORD }));
    const r = await postCheckout(ctx, [visitId], p.totalAmount, [
      { method: 'coupon', platform: g.platform, code: g.code, dealName: g.dealName, amount: g.amount, holdId: g.id },
      { method: 'discount', amount: off, grantId },
      ...(keep ? [{ method: 'cash', amount: keep }] : []),
    ]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const items = await ctx.sql<{ name: string; amount: number; discount: number }[]>`SELECT name, amount, discount FROM checkout_items WHERE checkout_id = ${r.body.id} ORDER BY amount`;
    expect(sum(items.map((i) => i.amount))).toBe(p.totalAmount);
    expect(sum(items.map((i) => i.discount))).toBe(off);
    return { id: r.body.id as number, items: items.map((i) => ({ ...i })), fruit: items.find((i) => i.name === '果盘')! };
  };

  await step('对照：券面 ¥264 正好抵完、¥51 除得尽，剩下免单，照旧能结', async () => {
    expect((await settle(await enter(26_400))).fruit).toMatchObject({ amount: 26_400, discount: 0 });
    expect((await settle(await enter(5100))).fruit).toMatchObject({ amount: 26_400, discount: 21_300 });
  });
  await step('对照：券面 ¥50、免到只收 ¥1，照旧能结', async () => {
    await settle(await enter(5000), 100);
  });
  await step('券面 ¥50（每份 16.666… 元）、剩下免单：能结，果盘只剩券抵的 ¥50；自检通过；反结账、重结都正常', async () => {
    const visitId = await enter(5000);
    const first = await settle(visitId);
    expect(first.fruit).toMatchObject({ amount: 26_400, discount: 21_400 });
    await frontdeskChecksOk(ctx);
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${first.id}/void`, { reason: '客人要改收款方式' }));
    await frontdeskChecksOk(ctx);
    const again = await settle(visitId);
    expect(again.id).not.toBe(first.id);
    expect(again.items).toEqual(first.items);
    await frontdeskChecksOk(ctx);
  });
});
