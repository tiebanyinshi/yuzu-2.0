// 店主 2026-12-11 团队套餐第二期：结账按成交价收（docs/GROUP_DEAL_PRICE.md 第 5 节；PENDING_DECISIONS TD5、TD7–TD10、TD12）。要数据库的一半：
//   · 套餐团每张牌收 1 份成交价（「团队套餐 1 份」一行），套餐内的明细、门票记「团队套餐」自动折扣，超出份数的照门市价；
//   · 主手牌最后一起结的那一单收保底差额（实到不足保底），结账核对写明实到、保底、差额；
//   · 团员不能撇开主手牌结（TD8，GROUP_DEAL_BLOCKED）；
//   · 成交价含服务费：套餐那一行与套餐抵掉的不算服务费；
//   · 套餐抵到的明细不再用券、次卡、会员折扣（结账核对给页面的明细里没有它们）；
//   · 部门营业额快照里「团队套餐」单列；反结账作废那几行、撤下抵扣，重新结账按那时重算；
//   · 团员分账：1 份成交价挂主手牌，套餐外的照买单方式（部分自付的自付）；负责人先走的定金按 成交价 × max(人数, 保底)；
//   · 主手牌最后一起结完：不能再发牌、成交价与保底人数锁住，反结账后恢复（TD9）；
//   · 套餐内的不能单项打折、门票打折、登记团购券（TD10）。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { test } from './steps';
import { checkoutServiceFee } from '@shared/frontdesk-billing';
import type { GroupBookingDetail, GroupPackage, GroupPackageOptions } from '@shared/group-reception';
import { api, setup, type TestContext, errCode as code } from './helpers';
import { checkoutPreview, arriveTeam, teamSplit, addItem, chargeVisit } from './desk-kit';

let ctx: TestContext;
let today: string;
let foot = 0;
let fruit = 0;
let ticket = { id: 0, price: 0 };
let pkgId = 0;
const DEAL = 10000;

const message = (r: { body: unknown }) => (r.body as { error?: { message: string } }).error?.message ?? '';
/** 建预订并按预订发牌，返回 手牌号 → 来访编号 */
const team = async (body: object, codes: string[]) => {
  const { booking, visits } = await arriveTeam(
    ctx,
    {
      businessDate: today,
      packageId: pkgId,
      ticketTypeId: ticket.id,
      payMode: 'all_master',
      ...body,
    },
    codes,
  );
  return { booking: booking, v: visits };
};
const post = async (visitId: number, itemId: number, quantity = 1) => {
  const price = itemId === foot ? 9800 : 8800;
  await chargeVisit(ctx, visitId, [{ itemId, quantity }], price * quantity);
};
const preview = (ids: number[]) => checkoutPreview(ctx, ids);
/** 照核对收（服务费按收款算，CX03）：应收全用现金收 */
const settle = async (ids: number[]) => {
  const p = await preview(ids);
  const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
  const fee = p.serviceFee ? checkoutServiceFee(p.serviceFee, [{ method: 'cash', amount: due }]).amount : 0;
  return {
    p,
    fee,
    r: await api<{ id: number; error?: { code: string } }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: ids,
      expectedTotal: p.totalAmount + fee,
      expectedLineDiscount: p.lineDiscountAmount,
      payments: [{ method: 'cash', amount: due + fee }],
    }),
  };
};
const dealLines = (ids: number[]) =>
  ctx.sql<{ visitId: number; kind: string; name: string; amount: number; status: string }[]>`
    SELECT v.id AS visit_id, l.charge_kind AS kind, l.name, l.amount::int, l.status
    FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id
    WHERE v.id IN ${ctx.sql(ids)} AND l.charge_kind IN ('group_package', 'group_min') ORDER BY v.id, l.id`;
const dealDiscounts = (ids: number[]) =>
  ctx.sql<{ name: string; covered: number; status: string }[]>`
    SELECT l.name, (d.list_amount - d.final_amount)::int AS covered, d.status
    FROM bill_line_discounts d JOIN bill_lines l ON l.id = d.line_id JOIN visits v ON v.bill_id = l.bill_id
    WHERE v.id IN ${ctx.sql(ids)} AND d.rule = 'group_package' ORDER BY d.id`;

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足底', category: '足疗', price: 9800 });
  foot = a.body.items.find((i: { name: string }) => i.name === '足底').id;
  const b = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '果盘', category: '饮品', price: 8800 });
  fruit = b.body.items.find((i: { name: string }) => i.name === '果盘').id;
  const opts = (await api<GroupPackageOptions>(ctx.app, ctx.owner, 'GET', '/api/group-packages/options')).body;
  ticket = { id: opts.ticketTypes[0]!.id, price: opts.ticketTypes[0]!.price12h! };
  const p = await api<GroupPackage[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', {
    code: 'K-1',
    name: '温泉足疗',
    defaultPayMode: 'all_master',
    lines: [
      { kind: 'ticket', refId: ticket.id, qty: 1 },
      { kind: 'item', refId: foot, qty: 1 },
    ],
    dealPriceCents: ticket.price + 9800 - 3000,
  });
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  pkgId = p.body.find((x) => x.code === 'K-1')!.id;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
}, 60_000);
afterAll(async () => ctx?.close());

test('结账按成交价收（TD7）', async ({ step }) => {
  await step('每张牌 1 份成交价、套餐内的抵掉、超出的照收；主手牌收保底差额；团员不能撇开主手牌结', async () => {
    const { v } = await team({ teamName: '套餐团', expectedCount: 4, minCount: 4, dealPriceCents: DEAL }, ['K001', 'K002', 'K003']);
    const [a, b, c] = [v.K001!, v.K002!, v.K003!];
    expect((await ctx.sql<{ m: number }[]>`SELECT g.master_visit_id AS m FROM visits x JOIN visit_groups g ON g.id = x.group_id WHERE x.id = ${b}`)[0]!.m).toBe(a);
    await post(a, fruit); // 主手牌：套餐外
    await post(b, foot); // 套餐内
    await post(c, foot, 2); // 1 份在套餐内，1 份超出

    // 团员单独结：核对里写明原因，结账拒绝（TD8）
    const solo = await preview([b]);
    expect(solo.groupDeals?.[0]?.blockers.join()).toContain('主手牌 K001');
    expect(solo.groupDeals?.[0]?.shortfall).toBeNull();
    const soloPay = await settle([b]);
    expect(code(soloPay.r)).toBe('GROUP_DEAL_BLOCKED');
    expect(message(soloPay.r)).toContain('左边只勾要走的团员');

    const ids = [a, b, c];
    const p = await preview(ids);
    const g = p.groupDeals![0]!;
    expect(g).toMatchObject({ teamName: '套餐团', price: DEAL, arrived: 3, minCount: 4, masterTag: 'K001', shortfall: { count: 1, amount: DEAL }, blockers: [] });
    expect(g.note).toContain('实到 3 人、保底 4 人，这次收 1 人保底差额');
    const byId = new Map(p.visits.map((x) => [x.visitId, x]));
    // 主手牌：果盘 + 门票（抵掉）+ 1 份 + 保底差额 1 份
    expect(byId.get(a)).toMatchObject({ amount: 8800 + ticket.price + DEAL * 2, lineDiscount: ticket.price, deal: { price: DEAL, coveredTotal: ticket.price, shortfall: DEAL } });
    expect(byId.get(b)).toMatchObject({ amount: 9800 + ticket.price + DEAL, lineDiscount: 9800 + ticket.price });
    // 2 份足底只抵 1 份
    expect(byId.get(c)).toMatchObject({ amount: 2 * 9800 + ticket.price + DEAL, lineDiscount: 9800 + ticket.price });
    expect(byId.get(c)!.lines[0]).toMatchObject({ amount: 2 * 9800, dealCovered: 9800 });
    expect(p.totalAmount - p.lineDiscountAmount!).toBe(4 * DEAL + 8800 + 9800);
    // 抵到的明细、门票不再用券、次卡、会员折扣：只抵了一部分的那一行（C 的两份足底）整行不再用，只剩主手牌的果盘
    const coupon = p.countCardLines!.map((l) => l.name);
    expect(coupon).toEqual(['果盘']);
    // 整单打折的基数不含成交价与保底差额
    expect(p.discountBase).toBe(8800 + 9800);

    const { r } = await settle(ids);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await dealLines(ids)).toEqual([
      { visitId: a, kind: 'group_package', name: '团队套餐 · 温泉足疗（1 份）', amount: DEAL, status: 'active' },
      { visitId: a, kind: 'group_min', name: '团队套餐保底差额（1 人）', amount: DEAL, status: 'active' },
      { visitId: b, kind: 'group_package', name: '团队套餐 · 温泉足疗（1 份）', amount: DEAL, status: 'active' },
      { visitId: c, kind: 'group_package', name: '团队套餐 · 温泉足疗（1 份）', amount: DEAL, status: 'active' },
    ]);
    const disc = await dealDiscounts(ids);
    expect(disc.filter((d) => d.name === '足底')).toEqual([
      { name: '足底', covered: 9800, status: 'active' },
      { name: '足底', covered: 9800, status: 'active' },
    ]);
    expect(disc.filter((d) => d.name.startsWith('门票')).map((d) => d.covered)).toEqual([ticket.price, ticket.price, ticket.price]);
    const [ld] = await ctx.sql<{ amount: number; ref: string }[]>`SELECT amount::int, ref FROM checkout_payments WHERE checkout_id = ${r.body.id} AND method = 'line_discount'`;
    expect(ld!.amount).toBe(3 * ticket.price + 2 * 9800);
    expect(ld!.ref).toContain('团队套餐抵');
    // 部门营业额：「团队套餐」单列，4 份；足疗折掉套餐抵的
    const items = await ctx.sql<{ category: string; amount: number; discount: number }[]>`
      SELECT category, sum(amount)::int AS amount, sum(discount)::int AS discount FROM checkout_items WHERE checkout_id = ${r.body.id} GROUP BY category ORDER BY category`;
    expect(items.find((i) => i.category === '团队套餐')).toEqual({ category: '团队套餐', amount: 4 * DEAL, discount: 0 });
    expect(items.find((i) => i.category === '足疗')).toEqual({ category: '足疗', amount: 3 * 9800, discount: 2 * 9800 });
    expect((await ctx.sql<{ status: string }[]>`SELECT status FROM visits WHERE id IN ${ctx.sql(ids)}`).every((x) => x.status === 'settled')).toBe(true);

    // 反结账：那几行作废、抵扣撤下，回到在店；重新核对与第一次一样
    const voided = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${r.body.id}/void`, { reason: '收款方式记错' });
    expect(voided.status, JSON.stringify(voided.body)).toBe(200);
    expect((await dealLines(ids)).every((l) => l.status === 'voided')).toBe(true);
    expect((await dealDiscounts(ids)).filter((d) => d.status === 'active')).toEqual([]);
    const again = await preview(ids);
    expect(again.totalAmount - again.lineDiscountAmount!).toBe(4 * DEAL + 8800 + 9800);
    const second = await settle(ids);
    expect(second.r.status, JSON.stringify(second.r.body)).toBe(200);
  });
  await step('实到够保底不收差额；成交价含服务费：套餐那一行与抵掉的不算服务费', async () => {
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { serviceFeeBp: 1000 })).status).toBe(200);
    try {
      const { v } = await team({ teamName: '服务费团', expectedCount: 2, minCount: 2, dealPriceCents: DEAL }, ['K011', 'K012']);
      const [a, b] = [v.K011!, v.K012!];
      await post(a, fruit);
      await post(b, foot);
      const p = await preview([a, b]);
      expect(p.groupDeals![0]).toMatchObject({ arrived: 2, minCount: 2, shortfall: null });
      expect(p.groupDeals![0]!.note).not.toContain('保底差额');
      // 计费基数只有套餐外的果盘
      expect(p.serviceFee!.visits).toEqual([
        { visitId: a, base: 8800 },
        { visitId: b, base: 0 },
      ]);
      const { r, fee } = await settle([a, b]);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(fee).toBe(880);
    } finally {
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { serviceFeeBp: 0 })).status).toBe(200);
    }
  });
  await step('没设成交价的预订（不选套餐）照门市价逐项收', async () => {
    const { v } = await team({ teamName: '散团', expectedCount: 2, packageId: null }, ['K021', 'K022']);
    await post(v.K022!, foot);
    const p = await preview([v.K021!, v.K022!]);
    expect(p.groupDeals).toEqual([]);
    expect(p.visits.every((x) => x.deal === null)).toBe(true);
    expect(p.totalAmount - p.lineDiscountAmount!).toBe(2 * ticket.price + 9800);
  });
});

const split = async (visitId: number) => (await teamSplit(ctx, visitId))!;

test('分账、发牌与改价、打折入口', async ({ step }) => {
  await step('团员分账：1 份成交价挂主手牌、套餐外的部分自付；负责人先走的定金按成交价 × 保底', async () => {
    const { v } = await team({ teamName: '自付团', expectedCount: 3, minCount: 3, dealPriceCents: DEAL, payMode: 'partial_self' }, ['K031', 'K032']);
    const [a, b] = [v.K031!, v.K032!];
    await post(b, foot);
    await post(b, fruit);
    const s = await split(b);
    expect(s.masterAmount).toBe(DEAL);
    expect(s.selfAmount).toBe(8800);
    expect(s.lines.filter((l) => l.amount > 0)).toEqual([
      { lineId: null, name: '团队套餐（1 份）', amount: DEAL, payer: 'master' },
      expect.objectContaining({ name: '果盘', amount: 8800, payer: 'self' }),
    ]);
    expect(s.lines.find((l) => l.name === '足底（套餐内）')).toMatchObject({ amount: 0, payer: 'master' });
    // 负责人先走：实到 2 人、保底 3 人，按 3 人估
    const m = await split(a);
    expect(m.estimate).toMatchObject({ perPerson: DEAL, headcount: 3 });
    expect(m.estimate!.amount).toBeGreaterThanOrEqual(3 * DEAL);
    expect(m.lines.find((l) => l.name === '团队套餐保底差额')).toMatchObject({ amount: DEAL, payer: 'master' });
  });
  await step('主手牌结完不能再发牌、成交价锁住；反结账后恢复（TD9）', async () => {
    const { booking, v } = await team({ teamName: '结完团', expectedCount: 4, minCount: 2, dealPriceCents: DEAL }, ['K041', 'K042']);
    const ids = [v.K041!, v.K042!];
    const { r } = await settle(ids);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const more = () => api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'K043', zone: 'male' }], groupBookingId: booking.id });
    expect(code(await more())).toBe('GROUP_DEAL_SETTLED');
    const cur = (await api<GroupBookingDetail>(ctx.app, ctx.owner, 'GET', `/api/group-bookings/${booking.id}`)).body;
    const put = (patch: object) =>
      api(ctx.app, ctx.owner, 'PUT', `/api/group-bookings/${booking.id}`, {
        businessDate: cur.businessDate,
        teamName: cur.teamName,
        leaderName: cur.leaderName,
        leaderPhone: cur.leaderPhone,
        expectedCount: cur.expectedCount,
        packageId: cur.packageId,
        ticketTypeId: cur.ticketTypeId,
        payMode: cur.payMode,
        rules: cur.rules,
        specialRequirements: cur.specialRequirements,
        butlerId: null,
        ...patch,
      });
    expect(code(await put({ dealPriceCents: DEAL - 1000 }))).toBe('GROUP_DEAL_SETTLED');
    expect(code(await put({ minCount: 1 }))).toBe('GROUP_DEAL_SETTLED');
    // 不改价的照样能改（特殊要求）
    expect((await put({ specialRequirements: '结完补一句' })).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${r.body.id}/void`, { reason: '结早了' })).status).toBe(200);
    expect((await put({ dealPriceCents: DEAL - 1000 })).status).toBe(200);
    const again = await more();
    expect(again.status, JSON.stringify(again.body)).toBe(201);
  });
  await step('套餐内的不能单项打折、门票打折、登记团购券；套餐外的照旧能打折（TD10）', async () => {
    const { v } = await team({ teamName: '不打折团', expectedCount: 2, dealPriceCents: DEAL }, ['K051', 'K052']);
    const b = v.K052!;
    await post(b, foot);
    await post(b, fruit);
    const lines = (await preview([b])).visits[0]!.lines;
    const footLine = lines.find((l) => l.name === '足底')!.id;
    const fruitLine = lines.find((l) => l.name === '果盘')!.id;
    const disc = (lineId: number) => api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/lines/${lineId}/discount`, { clientKey: randomUUID(), rate: 90, reason: '老客' });
    const no = await disc(footLine);
    expect(code(no)).toBe('GROUP_DEAL_NO_DISCOUNT');
    expect(message(no)).toContain('不打折团');
    expect((await disc(fruitLine)).status).toBe(200);
    const tk = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/visits/${b}/ticket-discount`, {
      clientKey: randomUUID(),
      reason: '老客',
      expectedAmount: ticket.price,
      rate: 90,
    });
    expect(code(tk)).toBe('GROUP_DEAL_NO_DISCOUNT');
    const gb = (body: object) =>
      api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${b}/group-buys`, { clientKey: randomUUID(), platform: 'meituan', dealName: '双人套餐', code: 'MT0000000951', faceCents: 5000, ...body });
    expect(code(await gb({ coverTicket: true }))).toBe('GROUP_DEAL_NO_GROUP_BUY');
    expect(code(await gb({ lineIds: [footLine] }))).toBe('GROUP_DEAL_NO_GROUP_BUY');
    // 结账核对：套餐外打过折的照常，套餐内的没有拦的原因
    const p = await preview([v.K051!, b]);
    expect(p.groupDeals![0]!.blockers).toEqual([]);
  });
});

describe('清单里的菜不按档位对（菜品 SKU 表第 3 批 3d，SM11）', () => {
  // 升级前存下的清单：菜「红烧肉」写的是专业档 ¥15；迁移 918 以后这道菜只有一个售价 ¥20（标准），以后点的都是标准。
  // 清单是建预订时抄进同行组的，这里直接改同行组里那一份，造出升级前存下的样子
  let dish = 0;
  let selfPkg = 0;
  const oldLine = () => ({ kind: 'item', refId: dish, tier: 'professional', name: '红烧肉（专业）', qty: 1, unitCents: 1500 });
  const withOldLine = async (visitId: number) => {
    await ctx.sql`
      UPDATE visit_groups SET master_cover_rules = jsonb_set(master_cover_rules, '{lines}', (master_cover_rules -> 'lines') || ${ctx.sql.json([oldLine()])}::jsonb)
      WHERE id = (SELECT group_id FROM visits WHERE id = ${visitId})`;
  };
  const postDish = async (visitId: number) => {
    await chargeVisit(ctx, visitId, [{ itemId: dish, quantity: 1 }], 2000, ctx.owner);
  };
  beforeAll(async () => {
    const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '热菜' });
    expect(st.status, JSON.stringify(st.body)).toBe(200);
    const stationId = st.body.stations.find((s: { name: string }) => s.name === '热菜').id;
    dish = await addItem(ctx, { name: '红烧肉', category: '餐饮', price: 2000 });
    await ctx.sql`UPDATE service_items SET station_id = ${stationId}, dining_outlet = 'water', dining_group = '餐饮' WHERE id = ${dish}`;
    // 按清单份数分账（team-leave 的 quotaCover）用的套餐
    const p = await api<GroupPackage[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', {
      code: 'K-2',
      name: '足疗自付',
      defaultPayMode: 'partial_self',
      lines: [{ kind: 'item', refId: foot, qty: 1 }],
    });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    selfPkg = p.body.find((x) => x.code === 'K-2')!.id;
  });

  test('套餐清单和团员分账中的菜品抵扣', async ({ step }) => {
    await step('团队套餐结账：清单上的专业档照样全额抵现在的售价（不按清单单价封顶）', async () => {
      const { v } = await team({ teamName: '菜团', expectedCount: 2, minCount: 2, dealPriceCents: DEAL }, ['K053', 'K054']);
      const [a, b] = [v.K053!, v.K054!];
      await withOldLine(b);
      await postDish(b);
      const p = await preview([a, b]);
      const mine = p.visits.find((x) => x.visitId === b)!;
      expect(mine.deal!.coveredTotal).toBe(ticket.price + 2000);
      expect(mine.lineDiscount).toBe(ticket.price + 2000);
    });
    await step('团员分账（部分自付、没设成交价）：清单上的专业档照样整份挂主手牌，没有「超出套餐」', async () => {
      const { booking, v } = await team({ teamName: '菜分账团', expectedCount: 2, payMode: 'partial_self', packageId: selfPkg }, ['K055', 'K056']);
      // 清单套餐建的预订都带成交价（走团队套餐结账）；按清单份数分账的是没有成交价的旧预订，这里清掉成交价造出来
      await ctx.sql`UPDATE group_bookings SET deal_price_cents = NULL WHERE id = ${booking.id}`;
      const b = v.K056!;
      await withOldLine(b);
      await postDish(b);
      const s = await split(b);
      expect(s.lines.filter((l) => l.name.startsWith('红烧肉'))).toEqual([expect.objectContaining({ name: '红烧肉', amount: 2000, payer: 'master' })]);
    });
  });
});
