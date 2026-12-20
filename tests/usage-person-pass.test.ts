// 房间价格表 5e-3b-2（店主 2026-12-17 JG44，docs/ROOM_PRICE_TABLE.md 第 4.5 节）：电竞房、拼豆房按人按小时，每位客人那份记在自己的手牌上，
// 按他自己的门票随票结（畅玩券 WQ5）；手牌没门票的那份照价挂付费人。接上数据库走一遍，全部是合成数据。
// 拦的是：同伴的那份挂到付费人、按付费人的票免掉（JG42 以前的做法）；没门票的那份被付费人的票免掉；带门票的同伴结账漏收、或先走时没挂上；
// 换付费人以后挂错人；几张手牌一起结账时核对与入账不是一个数。
// 价：每人起开 19 / 1 小时，之后每小时 19.9；畅玩卷 99；6 小时浴票+畅玩券（套餐）、12 小时浴票（不含畅玩券）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { businessDateOf, businessDayStart } from '../src/shared/business-date';
import { checkoutServiceFee } from '../src/shared/frontdesk-billing';
import type { PriceCatalogOverview } from '../src/shared/price-catalog';
import type { UsageRules } from '../src/shared/usages';
import type { Actor, Deps } from '../src/server/lib/context';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { checkout } from '../src/server/modules/frontdesk/checkout';
import { previewCheckout } from '../src/server/modules/frontdesk/checkout-preview';
import { setVisitTicket } from '../src/server/modules/frontdesk/tickets';
import { checkin } from '../src/server/modules/frontdesk/visits';
import { loadPlayActivity, loadPlayPass } from '../src/server/modules/play-pass-data';
import { usageGuestOp } from '../src/server/modules/usage-guests';
import { endUsage, openUsage } from '../src/server/modules/usages';
import { api, setup, type TestContext } from './helpers';
import { priceSheet } from './price-workbook';

let ctx: TestContext;
let deps: Deps;
let owner: Actor;
let tz: string;
let day: string;
let tagNo = 0;
const type: Record<string, number> = {};
const sid: Record<string, number> = {};

const ZONES_CSV = ['楼层,区域名(中文),区域名(英文),备注', 'L2,合成电竞区,Sample Esports,合成样例'].join('\r\n');
const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L2,E,E401,电竞房,5,合成电竞房一,,合成 E401,',
  'L2,E,E402,电竞房,5,合成电竞房二,,合成 E402,',
  'L2,E,E403,电竞房,5,合成电竞房三,,合成 E403,',
  'L2,E,E501,拼豆房,4,合成拼豆房一,,合成 E501,',
  'L2,E,E502,拼豆房,4,合成拼豆房二,,合成 E502,',
  'L2,E,E601,网吧,1,合成网吧一号,,合成 E601,',
].join('\r\n');

/** 门店时区里某一天 0 点起第几小时几分 */
const clock = (h: number, m = 0) => new Date(businessDayStart(day, tz, 0).getTime() + (h * 60 + m) * 60_000);
const enterAt = async (at: Date, ticket: string | null) => {
  const tagCode = `P${String(++tagNo).padStart(3, '0')}`;
  const r = await checkin(deps, { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male', ...(ticket ? { ticketTypeId: type[ticket] } : {}) }] }, { actor: owner, at });
  return { id: r.visits[0]!.id, tagCode };
};
const open = (space: string, g: { tagCode: string }, at: Date) => openUsage(deps, { clientKey: randomUUID(), spaceId: sid[space], tagCode: g.tagCode, guests: 1 }, { actor: owner, at });
const join = (u: { id: number }, g: { tagCode: string }, at: Date) => usageGuestOp(deps, u.id, 'join', { clientKey: randomUUID(), tagCode: g.tagCode }, { actor: owner, at });
const leave = (u: { id: number }, g: { id: number }, at: Date) => usageGuestOp(deps, u.id, 'leave', { clientKey: randomUUID(), visitId: g.id }, { actor: owner, at });
const payer = (u: { id: number }, g: { id: number }, at: Date) => usageGuestOp(deps, u.id, 'payer', { clientKey: randomUUID(), visitId: g.id }, { actor: owner, at });
const payerLeave = (u: { id: number }, g: { id: number }, at: Date) => usageGuestOp(deps, u.id, 'payer_leave', { clientKey: randomUUID(), visitId: g.id }, { actor: owner, at });
const end = (u: { id: number }, at: Date) => endUsage(deps, u.id, { clientKey: randomUUID() }, { actor: owner, at });
const settle = async (ids: number[], at: Date) => {
  const p = await previewCheckout(deps, ids, at);
  const fee = checkoutServiceFee(p.serviceFee, []).amount;
  const due = p.totalAmount + fee - (p.lineDiscountAmount ?? 0);
  const c = await checkout(deps, { clientKey: randomUUID(), visitIds: ids, expectedTotal: p.totalAmount + fee, payments: due > 0 ? [{ method: 'cash', amount: due }] : [] }, { actor: owner, at });
  return { preview: p, checkout: c, due };
};
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
};
/** 这位账单上的电竞房那几行：名称、原价、折后（随门票结折成 0 的 final 为 0） */
const roomLines = (visitId: number) =>
  ctx.sql<{ name: string; amount: number; final: number | null }[]>`
    SELECT l.name, l.amount::int, d.final_amount::int AS final
    FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id
    LEFT JOIN bill_line_discounts d ON d.line_id = l.id AND d.status = 'active'
    WHERE v.id = ${visitId} AND l.status = 'active' AND l.name LIKE '电竞房%' ORDER BY l.id`;
const extraOf = async (visitId: number) =>
  (
    await ctx.sql<{ amount: number }[]>`
    SELECT l.amount::int FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${visitId} AND l.status = 'active' AND l.charge_kind = 'leisure_extra'`
  ).map((l) => l.amount);
const checks = async () => {
  for (const c of (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { ok: boolean; label: string; detail: string }[]) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  tz = ctx.config.timezone;
  owner = { id: ctx.ownerId, username: 'owner', displayName: '测试店主', role: 'owner', duties: [], mustChangePassword: false };
  day = businessDateOf(new Date(Date.now() - 4 * 86_400_000), tz, 0);
  for (const [kind, csv] of [
    ['zones', ZONES_CSV],
    ['spaces', SPACES_CSV],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind, fileName: `${kind}.csv`, csv, encoding: 'UTF-8', clientKey: randomUUID() });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
  for (const s of (await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body.spaces as { id: number; code: string }[]) sid[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'P', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body as UsageRules;
  // 拼豆房只放进 businessTypes，不放进台位 leisureTypes（避免与房型冲突、留在休闲娱乐房间页）；网吧作为台位留在 leisureTypes
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', { ...cur, businessTypes: ['电竞房', '拼豆房', '网吧'], pricing: {}, leisureTypes: ['电竞房', '网吧'] })).status).toBe(200);
  // 价目表只导「娱乐价格」里的畅玩卷 99（券价只在这一行管，WQ11）
  const sheet = priceSheet('娱乐价格', [['合成门店'], ['类型', '数量', '价格', '备注'], ['畅玩卷', '', '99', '']]);
  const xlsxBase64 = buildWorkbook([sheet]).toString('base64');
  const p = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', { fileName: 'ent.xlsx', xlsxBase64, sheet: 'entertainment' })).body;
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { fileName: 'ent.xlsx', xlsxBase64, sheet: 'entertainment', previewDigest: p.digest, opKey: randomUUID() });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  const ov = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/price-catalog')).body as PriceCatalogOverview;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/activate', { draftId: ov.draft!.id, opKey: randomUUID(), countReason: '用例：只有畅玩卷' })).status).toBe(200);
  await ctx.sql`UPDATE ticket_types SET auto_pick = false, is_default = false`;
  for (const [name, hours] of [
    ['6小时浴票+畅玩券', 6],
    ['12小时浴票', 12],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/ticket-types', {
      name,
      hours,
      price: 16800,
      meals: 0,
      note: '',
      active: true,
      isDefault: false,
      sortOrder: hours,
      mealPeriods: [],
      mealPrices: {},
      windowStart: null,
      windowEnd: null,
      autoPick: true,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    type[name] = Number((r.body as { id: number; name: string }[]).find((t) => t.name === name)!.id);
  }
  const pass = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/play-pass', { enabled: true, freeTypes: null, passItemId: null, parkItemId: null, autoSwap: true });
  expect(pass.status, JSON.stringify(pass.body)).toBe(200);
  // 价格表：「电竞房」一组、一行按人按小时，三间都归这一行；新房费计价从这一天之前就开着
  const [g] = await ctx.sql<{ id: number }[]>`INSERT INTO room_groups (name, department, created_by, updated_by) VALUES ('电竞房', 'leisure', ${owner.id}, ${owner.id}) RETURNING id`;
  const [c] = await ctx.sql<{ id: number }[]>`
    INSERT INTO room_categories (name, source, sort_order, group_id, created_by, updated_by) VALUES ('合成电竞房', 'party', 90, ${g!.id}, ${owner.id}, ${owner.id}) RETURNING id`;
  await ctx.sql`
    INSERT INTO room_category_fee_plans (category_id, updated_by, price_mode, start_price, start_hours, plan_hour_price)
    VALUES (${c!.id}, ${owner.id}, 'person', 1900, 1, 1990)`;
  await ctx.sql`UPDATE spaces SET room_category_id = ${c!.id} WHERE code LIKE 'E40%'`;
  // 拼豆房按正规房型配置（归入 room_categories 且设 price_mode='person'，不在 usage_rules.leisureTypes 里）
  const [pg] = await ctx.sql<
    { id: number }[]
  >`INSERT INTO room_groups (name, department, business_type, created_by, updated_by) VALUES ('拼豆房', 'leisure', '拼豆房', ${owner.id}, ${owner.id}) RETURNING id`;
  const [pc] = await ctx.sql<{ id: number }[]>`
    INSERT INTO room_categories (name, source, business_types, sort_order, group_id, created_by, updated_by) VALUES ('合成拼豆房', 'party', ARRAY['拼豆房'], 91, ${pg!.id}, ${owner.id}, ${owner.id}) RETURNING id`;
  await ctx.sql`
    INSERT INTO room_category_fee_plans (category_id, updated_by, price_mode, start_price, start_hours, plan_hour_price)
    VALUES (${pc!.id}, ${owner.id}, 'person', 1900, 1, 1990)`;
  await ctx.sql`UPDATE spaces SET room_category_id = ${pc!.id} WHERE code LIKE 'E50%'`;
  const rules = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as Record<string, unknown>;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...rules, newRoomFee: { enabled: true } })).status).toBe(200);
  await ctx.sql`UPDATE settings SET value = jsonb_set(value, '{newRoomFee,since}', to_jsonb(${new Date(clock(0).getTime() - 86_400_000).toISOString()}::text)) WHERE key = 'room_center_rules'`;
});
afterAll(async () => ctx?.close());

test('按人免：每位那份记在自己手牌上（5e-3b-2，JG44）', async ({ step }) => {
  await step('2 人一个有券一个没券：各自那份挂自己、随票折 0；带门票的同伴结账前要先移出；没券的超 6 小时另收随票娱乐费', async () => {
    const a = await enterAt(clock(9), '6小时浴票+畅玩券');
    const b = await enterAt(clock(9), '12小时浴票');
    const u = await open('E401', a, clock(10));
    await join(u, b, clock(10));
    expect(await code(settle([b.id], clock(11)))).toBe('USAGE_GUEST_UNCHARGED');
    const pre = await previewCheckout(deps, [b.id], clock(12));
    expect(pre.usages).toEqual([expect.objectContaining({ tagCode: b.tagCode, spaceCode: 'E401', priced: true, guest: true, estimate: 1900 + 1990 })]);
    const done = await end(u, clock(12));
    expect(done.fee?.amount).toBe(2 * 3890);
    expect(await roomLines(a.id)).toEqual([{ name: `电竞房 E401 房费（${a.tagCode} 按人）`, amount: 3890, final: 0 }]);
    expect(await roomLines(b.id)).toEqual([{ name: `电竞房 E401 房费（${b.tagCode} 按人）`, amount: 3890, final: 0 }]);
    // a 套餐 6 小时内：不另收；b 12 小时票待了 7 小时：随票娱乐费 38.9（不到券价）
    const sa = await settle([a.id], clock(14));
    expect(sa.due).toBe(16800);
    expect(await extraOf(a.id)).toEqual([]);
    const sb = await settle([b.id], clock(16));
    expect(sb.due).toBe(16800 + 3890);
    expect(await extraOf(b.id)).toEqual([3890]);
    await checks();
  });

  await step('付费人没券、同伴有券；中途加人、先走；没券的玩到超过券价封顶 99', async () => {
    const p = await enterAt(clock(9), '12小时浴票');
    const q = await enterAt(clock(9), '6小时浴票+畅玩券');
    const r = await enterAt(clock(9), '12小时浴票');
    const u = await open('E402', p, clock(9));
    await join(u, q, clock(9));
    // q 玩 2 小时先走：移出时那一段挂 q 自己、随 q 的票折 0；p 的账上没有
    const left = await leave(u, q, clock(11));
    expect(left.people?.find((x) => x.visitId === q.id)?.leftAt).not.toBeNull();
    expect(await roomLines(q.id)).toEqual([{ name: `电竞房 E402 房费（${q.tagCode} 按人）`, amount: 3890, final: 0 }]);
    expect(await roomLines(p.id)).toEqual([]);
    expect((await settle([q.id], clock(12))).due).toBe(16800);
    // r 12:00 中途加进来，玩到 15:00（3 小时 58.8）；p 玩满 6 小时 118.5
    await join(u, r, clock(12));
    await end(u, clock(15));
    expect(await roomLines(p.id)).toEqual([{ name: `电竞房 E402 房费（${p.tagCode} 按人）`, amount: 1900 + 5 * 1990, final: 0 }]);
    expect(await roomLines(r.id)).toEqual([{ name: `电竞房 E402 房费（${r.tagCode} 按人）`, amount: 1900 + 2 * 1990, final: 0 }]);
    // 随票结按这一位登记的时刻算（12:00），不按开台（9:00）算——跨 24 小时的票不会算到前一张票上（Codex #796）
    const activity = await loadPlayActivity(ctx.sql, await loadPlayPass(ctx.sql), [r.id]);
    expect(activity.get(r.id)?.leisure.map((l) => new Date(l.at).getTime())).toEqual([clock(12).getTime()]);
    // p：12 小时票、娱乐 118.5 超过券价 → 自动收一张畅玩券 99（并进门票），不另收娱乐费；r：58.8 不到券价 → 随票娱乐费 58.8
    const sp = await settle([p.id], clock(16));
    expect(sp.preview.visits[0]!.ticket).toMatchObject({ amount: 16800 + 9900 });
    expect(await extraOf(p.id)).toEqual([]);
    expect((await settle([r.id], clock(16))).due).toBe(16800 + 5880);
    expect(await extraOf(r.id)).toEqual([5880]);
    await checks();
  });

  await step('手牌没门票的那份照价挂付费人；结账前换付费人；几张手牌一起结账', async () => {
    const x = await enterAt(clock(9), null);
    const y = await enterAt(clock(9), '12小时浴票');
    const z = await enterAt(clock(9), null);
    const u = await open('E403', x, clock(10));
    await join(u, y, clock(10));
    await join(u, z, clock(10));
    // 换 y 付：没门票的 x、z 那两份结束时挂 y，照价收、不随 y 的票折
    await payer(u, y, clock(10, 30));
    // z 没门票、先移出：这一段不挂他（结束时挂付费人）
    await leave(u, z, clock(11));
    expect(await roomLines(z.id)).toEqual([]);
    expect(await code(settle([y.id], clock(11, 30)))).toBe('USAGE_UNCHARGED');
    const pre = await previewCheckout(deps, [y.id], clock(12));
    expect(pre.usages).toEqual([expect.objectContaining({ priced: true, estimate: 3890 + 3890 + 1900 })]);
    await end(u, clock(12));
    expect(await roomLines(y.id)).toEqual([
      { name: `电竞房 E403 房费（${x.tagCode} 按人）`, amount: 3890, final: null },
      { name: `电竞房 E403 房费（${y.tagCode} 按人）`, amount: 3890, final: 0 },
      { name: `电竞房 E403 房费（${z.tagCode} 按人）`, amount: 1900, final: null },
    ]);
    expect(await roomLines(x.id)).toEqual([]);
    // 结束以后 x、z 才选票种：挂过的不再挪
    for (const g of [x, z]) await setVisitTicket(deps, g.id, { ticketTypeId: type['12小时浴票'] }, { actor: owner, at: clock(12, 30) });
    expect((await settle([z.id], clock(12, 30))).due).toBe(16800);
    // x、y 一起结：两张 12 小时票 6 小时内走按套餐 168（y 那份随票免）；x、z 那两份照价 58.9 在 y 的账上
    const both = await settle([x.id, y.id], clock(13));
    expect(both.checkout.status).toBe('completed');
    expect(both.due).toBe(2 * 16800 + 3890 + 1900);
    expect(await extraOf(y.id)).toEqual([]);
    await checks();
  });

  await step('请客的人先走：付费人结到现在、改由房里另一位付，房间接着计时', async () => {
    const a = await enterAt(clock(9), '12小时浴票');
    const b = await enterAt(clock(9), null);
    const c = await enterAt(clock(9), null);
    const d = await enterAt(clock(9), null);
    const u = await open('E401', a, clock(14));
    await join(u, b, clock(14));
    await join(u, c, clock(14));
    await join(u, d, clock(14));
    // d 没门票、14:30 先移出：那一段结束时挂当时的付费人（a 先走时不结它，JG49）
    await leave(u, d, clock(14, 30));
    expect(await code(settle([a.id], clock(15, 10)))).toBe('USAGE_UNCHARGED');
    // 不能改由自己、不能改由不在房里的
    expect(await code(payerLeave(u, a, clock(15, 10)))).toBe('GUEST_IS_PAYER');
    expect(await code(payerLeave(u, d, clock(15, 10)))).toBe('GUEST_NOT_IN');
    const r = await payerLeave(u, b, clock(15, 10));
    expect(r.status).toBe('open');
    expect(r.people?.find((p) => p.visitId === b.id)?.payer).toBe(true);
    // a 只结自己那段 1 小时 10 分（宽限 10 分钟内，按 1 小时 19，随 a 的票折 0）
    expect(await roomLines(a.id)).toEqual([{ name: `电竞房 E401 房费（${a.tagCode} 按人）`, amount: 1900, final: 0 }]);
    // a 现在能结账（他那几段已经挂上）
    expect((await settle([a.id], clock(15, 20))).checkout.status).toBe('completed');
    // b、c 接着玩到 16:00：b、c 两段与 d 先走那段都挂新付费人 b（c 那段整段跟 b，不切开）
    await end(u, clock(16));
    expect((await roomLines(b.id)).map((l) => [l.name, l.amount])).toEqual([
      [`电竞房 E401 房费（${b.tagCode} 按人）`, 1900 + 1990],
      [`电竞房 E401 房费（${c.tagCode} 按人）`, 1900 + 1990],
      [`电竞房 E401 房费（${d.tagCode} 按人）`, 1900],
    ]);
    await checks();
  });

  await step('正规配置的拼豆房（在房型里、不在台位 leisureTypes）：留在房态房间页、进入畅玩券且按人随票折 0，并与台位互通防同时开两台', async () => {
    // 试图把已在房型里的「拼豆房」塞进台位 leisureTypes 照旧报 TABLE_TYPE_IN_CATEGORY（RF30 不破）
    const curRules = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body as UsageRules;
    const conflictRes = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', {
      ...curRules,
      leisureTypes: [...(curRules.leisureTypes ?? []), '拼豆房'],
    });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.error.code).toBe('TABLE_TYPE_IN_CATEGORY');

    // 房态看板仍把 E501/E502 列在房间里（没被当台位移除）
    const boardRes = await api(ctx.app, ctx.owner, 'GET', '/api/room-center');
    expect(boardRes.status).toBe(200);
    const board = boardRes.body as { rooms: { code: string }[]; tables: { code: string }[] };
    expect(board.rooms.some((r) => r.code === 'E501')).toBe(true);
    expect(board.tables.some((r) => r.code === 'E501')).toBe(false);

    // 畅玩券规则页把「拼豆房」列进可勾的休闲娱乐业态
    const pv = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/play-pass')).body as { leisureTypes: string[]; active: boolean };
    expect(pv.active).toBe(true);
    expect(pv.leisureTypes).toContain('拼豆房');

    // 配新生乐园门票项目，验证按人按小时房间里的开单人与同伴均拦录新生乐园门票（WQ10）
    const parkItem = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '合成新生乐园门票', category: '娱乐', price: 5000 });
    expect(parkItem.status).toBe(200);
    const parkId = Number((parkItem.body.items as { id: number; name: string }[]).find((i) => i.name === '合成新生乐园门票')!.id);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/play-pass', { enabled: true, freeTypes: null, passItemId: null, parkItemId: parkId, autoSwap: true })).status).toBe(200);

    const g1 = await enterAt(clock(9), '6小时浴票+畅玩券');
    const g2 = await enterAt(clock(9), '12小时浴票');
    const g3 = await enterAt(clock(9), '6小时浴票+畅玩券');
    const u1 = await open('E501', g1, clock(10));
    await join(u1, g2, clock(10));
    const u2 = await open('E502', g3, clock(10));

    // 开单人与同伴均不能再开第二台（含拼豆房与网吧台位）、不能加进另一间拼豆房、不能录新生乐园门票
    expect(await code(open('E601', g1, clock(10, 5)))).toBe('TAG_USAGE_OPEN');
    expect(await code(open('E601', g2, clock(10, 5)))).toBe('TAG_USAGE_OPEN');
    expect(await code(join(u2, g1, clock(10, 5)))).toBe('TAG_USAGE_OPEN');
    expect(await code(join(u2, g2, clock(10, 5)))).toBe('TAG_USAGE_OPEN');
    const parkBlocked = await api(ctx.app, ctx.owner, 'POST', '/api/leisure/park-tickets', { clientKey: randomUUID(), tagCode: g2.tagCode });
    expect(parkBlocked.status).toBe(409);
    expect(parkBlocked.body.error.code).toBe('TAG_USAGE_OPEN');

    // 同伴 g2 移出：房费挂在 g2 自己手牌上并按畅玩券随票折 0，移出后可开台或加人
    await leave(u1, g2, clock(12));
    const pbLines = (visitId: number) =>
      ctx.sql<{ name: string; amount: number; final: number | null }[]>`
        SELECT l.name, l.amount::int, d.final_amount::int AS final
        FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id
        LEFT JOIN bill_line_discounts d ON d.line_id = l.id AND d.status = 'active'
        WHERE v.id = ${visitId} AND l.status = 'active' AND l.name LIKE '拼豆房%' ORDER BY l.id`;
    expect(await pbLines(g2.id)).toEqual([{ name: `拼豆房 E501 房费（${g2.tagCode} 按人）`, amount: 3890, final: 0 }]);

    // 付费人 g1 先走（改由新加进来的 g4 付）：g1 自己那段随票折 0，且 g1 不再占 E501（可开网吧 E601）
    const g4 = await enterAt(clock(9), '6小时浴票+畅玩券');
    await join(u1, g4, clock(11));
    await payerLeave(u1, g4, clock(12));
    expect(await pbLines(g1.id)).toEqual([{ name: `拼豆房 E501 房费（${g1.tagCode} 按人）`, amount: 3890, final: 0 }]);
    const nb = await open('E601', g1, clock(12, 10));
    await end(nb, clock(12, 30));

    // 结束 E501 与 E502：g4 与 g3 各自折 0，结账走畅玩券口径
    await end(u1, clock(13));
    await end(u2, clock(12));
    expect(await pbLines(g4.id)).toEqual([{ name: `拼豆房 E501 房费（${g4.tagCode} 按人）`, amount: 3890, final: 0 }]);
    expect((await settle([g1.id], clock(14))).due).toBe(16800);
    expect((await settle([g2.id], clock(16))).due).toBe(16800 + 3890);
    expect((await settle([g3.id], clock(14))).due).toBe(16800);
    expect((await settle([g4.id], clock(14))).due).toBe(16800);
    await checks();
  });
});
