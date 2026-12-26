// 6 小时浴票 + 畅玩券（店主 2026-12-10，WQ1–WQ18，docs/PLAY_PASS.md）接上数据库走一遍。全部是合成数据。
//   · 选了票种的客人玩网吧：结束时那几行记原价、折成 0（随门票结）；规则关着的照价收；
//   · 结账：套餐 6 小时内不另收；超过 6 小时换 12 小时票，娱乐不到券价另记「随票娱乐费」、超过券价自动收一张畅玩券（并进门票那一行）；
//     12 小时票 6 小时内走、玩了娱乐的与套餐比价；录了新生乐园门票的一定收一张畅玩券；反结账作废随票娱乐费；
//   · 娱乐接待台录新生乐园门票：开着设备的拦下，原样重提只录一次；后台「畅玩券」页的规则与统计。
// 拦的是：娱乐被重复收（照价挂了又收畅玩券）；结账核对与入账不是一个数；随票娱乐费没记账、反结账没作废；开着设备还能录新生乐园门票。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { businessDateOf, businessDayStart } from '../src/shared/business-date';
import { checkoutServiceFee } from '../src/shared/frontdesk-billing';
import type { LeisurePlan } from '../src/shared/leisure';
import type { PlayPassStats, PlayPassView } from '../src/shared/play-pass';
import type { PriceCatalogOverview } from '../src/shared/price-catalog';
import type { UsageDetail } from '../src/shared/usages';
import type { Actor, Deps } from '../src/server/lib/context';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { moveLines, postCharges, type PostInputData } from '../src/server/modules/frontdesk/bills';
import { checkout } from '../src/server/modules/frontdesk/checkout';
import { previewCheckout } from '../src/server/modules/frontdesk/checkout-preview';
import { voidCheckout } from '../src/server/modules/frontdesk/checkout-void';
import { teamSplitOf } from '../src/server/modules/frontdesk/team-leave';
import { checkin } from '../src/server/modules/frontdesk/visits';
import { endUsage, openUsage } from '../src/server/modules/usages';
import { api, setup, type TestContext } from './helpers';
import { priceSheet } from './price-workbook';
import { frontdeskChecksOk, addItem } from './desk-kit';

let ctx: TestContext;
let deps: Deps;
let owner: Actor;
let tz: string;
let day: string;
let tagNo = 0;
let parkItemId = 0;
const type: Record<string, number> = {};
const space: Record<string, number> = {};

/** 门店时区里某一天 0 点起第几小时几分；小时可以超过 24（次日） */
const clock = (h: number, m = 0) => new Date(businessDayStart(day, tz, 0).getTime() + (h * 60 + m) * 60_000);
const enterAt = async (at: Date, ticketTypeId: number) => {
  const tagCode = `Q${String(++tagNo).padStart(3, '0')}`;
  const r = await checkin(deps, { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male', ticketTypeId }] }, { actor: owner, at });
  return { id: r.visits[0]!.id, tagCode };
};
/** 在网吧 NBxx 上从 from 玩到 to（小时） */
const play = async (g: { tagCode: string }, code: string, from: Date, to: Date): Promise<UsageDetail> => {
  const u = await openUsage(deps, { clientKey: randomUUID(), spaceId: space[code], tagCode: g.tagCode, guests: 1 }, { actor: owner, at: from });
  return endUsage(deps, u.id, { clientKey: randomUUID() }, { actor: owner, at: to });
};
const settle = async (id: number, at: Date) => {
  const p = await previewCheckout(deps, [id], at);
  const fee = checkoutServiceFee(p.serviceFee, []).amount;
  const due = p.totalAmount + fee - (p.lineDiscountAmount ?? 0);
  return {
    preview: p,
    checkout: await checkout(deps, { clientKey: randomUUID(), visitIds: [id], expectedTotal: p.totalAmount + fee, payments: [{ method: 'cash', amount: due }] }, { actor: owner, at }),
  };
};
const linesOf = (id: number) =>
  ctx.sql<{ name: string; amount: number; chargeKind: string | null; status: string; ticketTypeId: number | null; final: number | null; rule: string | null }[]>`
    SELECT l.name, l.amount::int, l.charge_kind, l.status, l.ticket_type_id, d.final_amount::int AS final, d.rule
    FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id
    LEFT JOIN bill_line_discounts d ON d.line_id = l.id AND d.status = 'active'
    WHERE v.id = ${id} ORDER BY l.id`;
const checks = () => frontdeskChecksOk(ctx);
const putRules = async (patch: Record<string, unknown>) => {
  const r = await api<PlayPassView>(ctx.app, ctx.owner, 'PUT', '/api/admin/play-pass', { enabled: true, freeTypes: null, passItemId: null, parkItemId, autoSwap: true, ...patch });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  tz = ctx.config.timezone;
  owner = { id: ctx.ownerId, username: 'owner', displayName: '测试店主', role: 'owner', duties: [], mustChangePassword: false };
  day = businessDateOf(new Date(Date.now() - 4 * 86_400_000), tz, 0);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  // 价目表只导「娱乐价格」：网吧 39/2h、加钟 19.9；畅玩卷 99（价钱只在这一行管，WQ11）
  const sheet = priceSheet('娱乐价格', [['合成门店'], ['类型', '数量', '价格', '备注'], ['网吧', 6, '39/2h', '加钟/19.9'], ['畅玩卷', '', '99', '']]);
  const xlsxBase64 = buildWorkbook([sheet]).toString('base64');
  const p = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', { fileName: 'ent.xlsx', xlsxBase64, sheet: 'entertainment' })).body;
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { fileName: 'ent.xlsx', xlsxBase64, sheet: 'entertainment', previewDigest: p.digest, opKey: randomUUID() });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  const ov = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/price-catalog')).body as PriceCatalogOverview;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/activate', { draftId: ov.draft!.id, opKey: randomUUID(), countReason: '用例：只有娱乐价格' })).status).toBe(200);
  const plan = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/leisure/plan')).body as LeisurePlan;
  const setupR = await api(ctx.app, ctx.owner, 'POST', '/api/admin/leisure/setup', { floorId: plan.floors[0]!.id, types: [{ name: '网吧', prefix: 'NB' }] });
  expect(setupR.status, JSON.stringify(setupR.body)).toBe(200);
  for (const s of await ctx.sql<{ id: number; code: string }[]>`SELECT id, code FROM spaces WHERE code LIKE 'NB%'`) space[s.code] = Number(s.id);
  // 新生乐园门票：收银项目 50 元
  parkItemId = await addItem(ctx, { name: '新生乐园门票', category: '娱乐', price: 5000 });
  // 只留三种票参与按实际定票种：6 小时套餐、12 小时、24 小时（都不含餐；12 小时与套餐同价，店主 2026-12-10）
  await ctx.sql`UPDATE ticket_types SET auto_pick = false, is_default = false`;
  for (const [name, hours, price] of [
    ['6小时浴票+畅玩券', 6, 16800],
    ['12小时浴票', 12, 16800],
    ['24小时浴票', 24, 29800],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/ticket-types', {
      name,
      hours,
      price,
      meals: 0,
      note: '',
      active: true,
      isDefault: false,
      sortOrder: hours,
      mealPeriods: [],
      mealPrices: {},
      windowStart: null,
      windowEnd: null,
      autoPick: hours !== 6 ? true : false,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    type[name] = Number((r.body as { id: number; name: string }[]).find((t) => t.name === name)!.id);
  }
});
afterAll(async () => ctx?.close());

test('票种与后台「畅玩券」页', async ({ step }) => {
  await step('6 小时票一定参与按实际定票种（不勾也存成参与）、价要大于 0', async () => {
    const [t] = await ctx.sql<{ autoPick: boolean; hours: number }[]>`SELECT auto_pick, hours FROM ticket_types WHERE id = ${type['6小时浴票+畅玩券']!}`;
    expect(t).toEqual({ autoPick: true, hours: 6 });
    const zero = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/ticket-types', {
      name: '免费 6 小时',
      hours: 6,
      price: 0,
      meals: 0,
      note: '',
      active: true,
      isDefault: false,
      sortOrder: 99,
      mealPeriods: [],
      mealPrices: {},
      windowStart: null,
      windowEnd: null,
      autoPick: true,
    });
    expect(zero.status).toBe(400);
  });
  await step('规则关着（之前的用例都关着）：网吧照价挂账；打开后认出价目表「畅玩卷」99；只有价目权限能改', async () => {
    const off = (await api<PlayPassView>(ctx.app, ctx.owner, 'GET', '/api/admin/play-pass')).body;
    expect(off).toMatchObject({ active: false, passItem: { name: '畅玩卷', price: 9900 }, leisureTypes: ['网吧'] });
    const g = await enterAt(clock(9), type['12小时浴票']!);
    await play(g, 'NB01', clock(9), clock(10));
    expect((await linesOf(g.id)).find((l) => l.name.includes('网吧'))).toMatchObject({ amount: 3900, final: null });

    expect((await api(ctx.app, ctx.clerk, 'PUT', '/api/admin/play-pass', { enabled: true, freeTypes: null, passItemId: null, parkItemId, autoSwap: true })).status).toBe(403);
    const same = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/play-pass', { enabled: true, freeTypes: null, passItemId: parkItemId, parkItemId, autoSwap: true });
    expect(same.status).toBe(400);
    const on = await putRules({});
    expect(on).toMatchObject({ active: true, passItem: { name: '畅玩卷', price: 9900 }, parkItem: { id: parkItemId, price: 5000 } });
    const [audit] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action LIKE '%setting%' AND detail->>'key' = 'play_pass_rules'`;
    expect(audit!.n).toBeGreaterThan(0);
  });
});

test('结账按每张票定畅玩券（规则开着）', async ({ step }) => {
  await step('套餐 6 小时内：网吧 3 小时记原价、折成 0；结账只收套餐 168，不另收', async () => {
    await putRules({});
    const g = await enterAt(clock(10), type['6小时浴票+畅玩券']!);
    await play(g, 'NB02', clock(10, 30), clock(13, 30));
    expect((await linesOf(g.id)).filter((l) => l.name.includes('网吧'))).toEqual([
      expect.objectContaining({ amount: 3900, final: 0, rule: 'play_pass' }),
      expect.objectContaining({ amount: 1990, final: 0, rule: 'play_pass' }),
    ]);
    const { preview, checkout: c } = await settle(g.id, clock(15));
    const t = preview.visits[0]!.ticket!;
    expect(t).toMatchObject({ typeId: type['6小时浴票+畅玩券'], amount: 16800 });
    expect(t.pick).toMatchObject({ leisureAmount: 0, cards: [{ pass: { source: 'package', amount: 0 } }] });
    // 应收 = 账单（原价）+ 门票 − 单项优惠（网吧那几行折成 0）
    expect(preview.visits[0]!.amount - (preview.visits[0]!.lineDiscount ?? 0)).toBe(16800);
    expect(c.status).toBe('completed');
    const lines = await linesOf(g.id);
    expect(lines.find((l) => l.ticketTypeId !== null)).toMatchObject({ name: expect.stringContaining('6小时浴票+畅玩券'), amount: 16800 });
    expect(lines.find((l) => l.ticketTypeId !== null)!.name).not.toContain(' + 畅玩券');
    expect(lines.some((l) => l.chargeKind === 'leisure_extra')).toBe(false);
    await checks();
  });
  await step('套餐超过 6 小时、没玩：换成 12 小时票，不收畅玩券', async () => {
    const g = await enterAt(clock(8), type['6小时浴票+畅玩券']!);
    const t = (await previewCheckout(deps, [g.id], clock(16))).visits[0]!.ticket!;
    expect(t).toMatchObject({ typeId: type['12小时浴票'], amount: 16800 });
    expect(t.pick!.leisureAmount ?? 0).toBe(0);
    expect(t.pick!.cards[0]!.pass ?? null).toBeNull();
  });
  await step('套餐超过 6 小时、网吧 2 小时 39（不到券价）：12 小时票 + 随票娱乐费 39 一行；反结账作废它', async () => {
    const g = await enterAt(clock(8), type['6小时浴票+畅玩券']!);
    await play(g, 'NB03', clock(9), clock(11));
    const { preview, checkout: c } = await settle(g.id, clock(16));
    const t = preview.visits[0]!.ticket!;
    expect(t).toMatchObject({ typeId: type['12小时浴票'], amount: 16800 });
    expect(t.pick).toMatchObject({ leisureAmount: 3900 });
    expect(preview.visits[0]!.amount - (preview.visits[0]!.lineDiscount ?? 0)).toBe(16800 + 3900);
    const lines = await linesOf(g.id);
    expect(lines.find((l) => l.chargeKind === 'leisure_extra')).toMatchObject({ name: '随票娱乐费 · 网吧', amount: 3900, status: 'active', final: null });
    expect(lines.find((l) => l.ticketTypeId !== null)).toMatchObject({ name: expect.not.stringContaining('畅玩券'), amount: 16800 });
    await checks();

    await voidCheckout(deps, c.id, { reason: '收款方式记错' }, { actor: owner, at: clock(16, 5) });
    expect((await linesOf(g.id)).find((l) => l.chargeKind === 'leisure_extra')).toMatchObject({ status: 'voided' });
    await checks();
  });
  await step('12 小时票待 8 小时、网吧 6 小时 118.6（超过券价）：自动收一张畅玩券并进门票那一行，娱乐费不收', async () => {
    const g = await enterAt(clock(8), type['12小时浴票']!);
    await play(g, 'NB04', clock(9), clock(15));
    const { preview } = await settle(g.id, clock(16));
    const t = preview.visits[0]!.ticket!;
    expect(t).toMatchObject({ typeId: type['12小时浴票'], amount: 16800 + 9900 });
    expect(t.pick).toMatchObject({ leisureAmount: 0, cards: [{ pass: { source: 'auto', amount: 9900 } }] });
    const lines = await linesOf(g.id);
    expect(lines.find((l) => l.ticketTypeId !== null)).toMatchObject({ name: expect.stringMatching(/12小时浴票.* \+ 畅玩券$/), amount: 16800 + 9900 });
    expect(lines.some((l) => l.chargeKind === 'leisure_extra')).toBe(false);
    await checks();
  });
  await step('12 小时票 6 小时内走、网吧 3 小时：与套餐比，按套餐 168 收（WQ7）', async () => {
    const g = await enterAt(clock(9), type['12小时浴票']!);
    await play(g, 'NB05', clock(9, 10), clock(12, 10));
    const t = (await previewCheckout(deps, [g.id], clock(13))).visits[0]!.ticket!;
    expect(t).toMatchObject({ typeId: type['6小时浴票+畅玩券'], amount: 16800 });
    expect(t.pick!.leisureAmount ?? 0).toBe(0);
  });
});

test('娱乐接待台录新生乐园门票', async ({ step }) => {
  await step('开着设备的拦下；录了的记原价折 0，原样重提只录一次；结账一定收一张畅玩券', async () => {
    const g = await enterAt(clock(8), type['12小时浴票']!);
    const u = await openUsage(deps, { clientKey: randomUUID(), spaceId: space['NB06'], tagCode: g.tagCode, guests: 1 }, { actor: owner, at: clock(8, 30) });
    const busy = await api(ctx.app, ctx.clerk, 'POST', '/api/leisure/park-tickets', { clientKey: randomUUID(), tagCode: g.tagCode });
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe('TAG_USAGE_OPEN');
    await endUsage(deps, u.id, { clientKey: randomUUID() }, { actor: owner, at: clock(9) });

    const key = randomUUID();
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/leisure/park-tickets', { clientKey: key, tagCode: g.tagCode.toLowerCase() });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ visitId: g.id, tagCode: g.tagCode, name: '新生乐园门票', amount: 5000 });
    const again = await api(ctx.app, ctx.clerk, 'POST', '/api/leisure/park-tickets', { clientKey: key, tagCode: g.tagCode });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ visitId: g.id });
    const parkLines = (await linesOf(g.id)).filter((l) => l.name === '新生乐园门票');
    expect(parkLines).toEqual([expect.objectContaining({ amount: 5000, final: 0, rule: 'play_pass' })]);
    const lookup = await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/ops/${key}?type=bill_post`);
    expect(lookup.body).toMatchObject({ found: true, type: 'bill_post' });

    // 网吧半小时 39 不到券价，但录了新生乐园门票：一定收一张畅玩券（娱乐费不另收）
    const { preview } = await settle(g.id, clock(16));
    const t = preview.visits[0]!.ticket!;
    expect(t).toMatchObject({ typeId: type['12小时浴票'], amount: 16800 + 9900 });
    expect(t.pick).toMatchObject({ leisureAmount: 0, cards: [{ pass: { source: 'park', amount: 9900 } }] });
    await checks();
  });
  await step('没选票种、没在店的手牌录不了', async () => {
    const none = await api(ctx.app, ctx.clerk, 'POST', '/api/leisure/park-tickets', { clientKey: randomUUID(), tagCode: 'Q039' });
    expect(none.status).toBe(409);
    expect(none.body.error.code).toBe('TAG_NOT_IN_STORE');
  });
});

describe('统计', () => {
  it('按来源数畅玩券、随门票结的娱乐、随票娱乐费（反结账的不算）、新生乐园门票', async () => {
    // 新生乐园门票是按此刻录的（营业日是今天），别的都在 4 天前
    const today = businessDateOf(new Date(), tz, 0);
    const r = await api<PlayPassStats>(ctx.app, ctx.owner, 'GET', `/api/admin/play-pass/stats?from=${day}&to=${today}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const by = Object.fromEntries(r.body.sources.map((s) => [s.source, s]));
    expect(by.package).toMatchObject({ count: 1, amount: 9900 });
    expect(by.auto).toMatchObject({ count: 1, amount: 9900 });
    expect(by.park).toMatchObject({ count: 1, amount: 9900 });
    expect(r.body.parkTickets).toBe(1);
    expect(r.body.leisureExtra).toEqual({ count: 0, amount: 0 });
    expect(r.body.leisure.find((x) => x.businessType === '网吧')!.amount).toBeGreaterThan(0);
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/admin/play-pass/stats?from=${day}&to=${day}`)).status).toBe(403);
  });
});

// 2026-12-11 运维报的 P1（play-pass-zeroed-leisure-lost-when-rule-inactive-at-checkout）：规则开着时随门票结（折成 0）的那几行，
// 结账时规则不生效了（关开关、「畅玩卷」停用 / 改名 / 价改成 0、重新导入认不出）或新生乐园门票那一项换了，原来读不到就当没有、全免。
test('已随门票结、结账前规则变了', async ({ step }) => {
  await step('关掉规则：已折成 0 的网吧 39、新生乐园门票 50 照价收进随票娱乐费（门票 168 + 89），不收畅玩券；核对与入账一个数', async () => {
    await putRules({});
    const g = await enterAt(clock(9), type['12小时浴票']!);
    await play(g, 'NB01', clock(9), clock(11));
    const park = await api(ctx.app, ctx.clerk, 'POST', '/api/leisure/park-tickets', { clientKey: randomUUID(), tagCode: g.tagCode });
    expect(park.status, JSON.stringify(park.body)).toBe(200);
    expect((await linesOf(g.id)).filter((l) => l.rule === 'play_pass').map((l) => l.final)).toEqual([0, 0]);

    expect(await putRules({ enabled: false })).toMatchObject({ active: false });
    const { preview, checkout: c } = await settle(g.id, clock(16));
    const t = preview.visits[0]!.ticket!;
    expect(t).toMatchObject({ typeId: type['12小时浴票'], amount: 16800 });
    expect(t.pick).toMatchObject({ leisureAmount: 3900 + 5000 });
    expect(t.pick!.cards[0]).not.toHaveProperty('pass');
    expect(preview.visits[0]!.amount - (preview.visits[0]!.lineDiscount ?? 0)).toBe(16800 + 3900 + 5000);
    expect(c.status).toBe('completed');
    const lines = await linesOf(g.id);
    expect(lines.find((l) => l.chargeKind === 'leisure_extra')).toMatchObject({ name: '随票娱乐费 · 网吧、新生乐园门票', amount: 8900, status: 'active', final: null });
    expect(lines.find((l) => l.ticketTypeId !== null)!.name).not.toContain('畅玩券');
    await checks();
    await putRules({});
  });
  await step('规则开着、新生乐园门票那一项后来不设了：录过的那张票照样收一张畅玩券', async () => {
    const g = await enterAt(clock(9), type['12小时浴票']!);
    const park = await api(ctx.app, ctx.clerk, 'POST', '/api/leisure/park-tickets', { clientKey: randomUUID(), tagCode: g.tagCode });
    expect(park.status, JSON.stringify(park.body)).toBe(200);
    expect(await putRules({ parkItemId: null })).toMatchObject({ active: true, parkItem: null });
    const t = (await previewCheckout(deps, [g.id], clock(16))).visits[0]!.ticket!;
    expect(t).toMatchObject({ typeId: type['12小时浴票'], amount: 16800 + 9900 });
    expect(t.pick).toMatchObject({ leisureAmount: 0, cards: [{ pass: { source: 'park', amount: 9900 } }] });
    await putRules({});
  });
});

// 店主 2026-12-11：单独买的畅玩券买单时核算（WQ15「按套餐收」）、随门票结的那几行能转单（WQ21）、
// 团队套餐清单配了畅玩卷的主手牌付（WQ19「照付」；店主 2026-12-11 TD 起算在 1 份成交价里，门票与畅玩卷写「套餐内」）、没配的自动收的畅玩券团员自付（WQ20）。
// 拦的是：单独买了券又 6 小时内走的多收 99；挂错手牌的网吧费转不走（作废重挂会漏收）；团员自己玩超了券价的畅玩券记到主手牌上。
describe('单独买的畅玩券、转单、团队（2026-12-11）', () => {
  let passItemId = 0;
  const buyPass = async (id: number, at: Date, quantity = 1) =>
    postCharges(deps, id, { clientKey: randomUUID(), lines: [{ itemId: passItemId, quantity }], expectedTotal: 9900 * quantity } as PostInputData, { actor: owner, at });

  beforeAll(async () => {
    await putRules({});
    passItemId = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM service_items WHERE name = '畅玩卷' AND active`)[0]!.id);
  });

  it('12 小时票、前台单独买了畅玩券、4 小时走：那一行折成 0，按套餐收 168、不另收', async () => {
    const g = await enterAt(clock(9), type['12小时浴票']!);
    await buyPass(g.id, clock(9, 10));
    expect((await linesOf(g.id)).find((l) => l.name === '畅玩卷')).toMatchObject({ amount: 9900, final: 0, rule: 'play_pass' });
    await play(g, 'NB01', clock(9, 30), clock(11, 30));
    const { preview, checkout: c } = await settle(g.id, clock(13));
    const t = preview.visits[0]!.ticket!;
    expect(t).toMatchObject({ typeId: type['6小时浴票+畅玩券'], amount: 16800 });
    expect(t.pick).toMatchObject({ leisureAmount: 0, cards: [{ pass: { source: 'package', amount: 0, manual: true } }] });
    expect(preview.visits[0]!.amount - (preview.visits[0]!.lineDiscount ?? 0)).toBe(16800);
    expect(c.status).toBe('completed');
    await checks();
  });

  it('12 小时票、单独买了畅玩券、待 10 小时：门票 168 + 畅玩券 99 并进门票那一行，网吧不另收；一次买两份的照价收', async () => {
    const g = await enterAt(clock(8), type['12小时浴票']!);
    await buyPass(g.id, clock(8, 10));
    await play(g, 'NB02', clock(9), clock(11));
    const { preview } = await settle(g.id, clock(18));
    const t = preview.visits[0]!.ticket!;
    expect(t).toMatchObject({ typeId: type['12小时浴票'], amount: 16800 + 9900 });
    expect(t.pick).toMatchObject({ leisureAmount: 0, cards: [{ pass: { source: 'manual', amount: 9900 } }] });
    const lines = await linesOf(g.id);
    expect(lines.find((l) => l.ticketTypeId !== null)).toMatchObject({ name: expect.stringMatching(/12小时浴票.* \+ 畅玩券$/), amount: 16800 + 9900 });
    expect(lines.some((l) => l.chargeKind === 'leisure_extra')).toBe(false);
    await checks();

    const two = await enterAt(clock(8), type['12小时浴票']!);
    await buyPass(two.id, clock(8, 10), 2);
    expect((await linesOf(two.id)).find((l) => l.name === '畅玩卷')).toMatchObject({ amount: 19800, final: null });
  });

  // 验收 2026-12-11 P1 manual-pass-separate-postings-undercharge（v8.4.86 #408 起）：分几次各挂一份，原来每一份都折成 0、结账只收一张，
  // 每多挂一次少收 99；转单把别人单独买的那张转过来也一样。一张票只配一张，多出来的照价收（与一次挂两份照价收的一样多）
  const ticketLine = async (id: number) => (await linesOf(id)).find((l) => l.ticketTypeId !== null && l.status === 'active');
  test('个人单买、抵扣和团队配券', async ({ step }) => {
    await step('12 小时票、08:10 与 08:20 各挂一份畅玩卷、18:00 结账：收 168 + 198 = 366，与一次挂两份一样（原来只收 267）', async () => {
      const g = await enterAt(clock(8), type['12小时浴票']!);
      await buyPass(g.id, clock(8, 10));
      await buyPass(g.id, clock(8, 20));
      expect((await linesOf(g.id)).filter((l) => l.name === '畅玩卷').map((l) => [l.amount, l.final])).toEqual([
        [9900, 0],
        [9900, 0],
      ]);
      const { preview, checkout: c } = await settle(g.id, clock(18));
      expect(preview.visits[0]!.ticket!).toMatchObject({ typeId: type['12小时浴票'], amount: 16800 + 2 * 9900 });
      expect(preview.visits[0]!.ticket!.pick).toMatchObject({ cards: [{ pass: { source: 'manual', amount: 2 * 9900, extra: { count: 1, amount: 9900 } } }] });
      expect(preview.visits[0]!.amount - (preview.visits[0]!.lineDiscount ?? 0)).toBe(36600);
      expect(c.status).toBe('completed');
      expect(await ticketLine(g.id)).toMatchObject({ amount: 16800 + 2 * 9900 });
      await checks();

      // 对照：同样时序一次挂两份，照价挂 198、门票 168，合计一样 366
      const once = await enterAt(clock(8), type['12小时浴票']!);
      await buyPass(once.id, clock(8, 10), 2);
      const o = await settle(once.id, clock(18));
      expect(o.preview.visits[0]!.amount - (o.preview.visits[0]!.lineDiscount ?? 0)).toBe(36600);
      await checks();
    });
    await step('A、B 各单独买了一份，把 A 的转给 B：B 那张票只配一张、转来的照价收，两人合计 534（原来 435）', async () => {
      const a = await enterAt(clock(8), type['12小时浴票']!);
      const b = await enterAt(clock(8), type['12小时浴票']!);
      await buyPass(a.id, clock(8, 10));
      await buyPass(b.id, clock(8, 15));
      const moved = (
        await ctx.sql<{ id: number }[]>`
      SELECT l.id FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${a.id} AND l.status = 'active' AND l.name = '畅玩卷'`
      ).map((r) => Number(r.id));
      await moveLines(deps, { clientKey: randomUUID(), lineIds: moved, toTagCode: b.tagCode, reason: '挂错手牌' }, { actor: owner, at: clock(9) });
      expect((await linesOf(b.id)).filter((l) => l.status === 'active' && l.name === '畅玩卷').map((l) => l.final)).toEqual([0, 0]);
      const sa = await settle(a.id, clock(18));
      const sb = await settle(b.id, clock(18));
      const due = (s: typeof sa) => s.preview.visits[0]!.amount - (s.preview.visits[0]!.lineDiscount ?? 0);
      expect(due(sa)).toBe(16800);
      expect(due(sb)).toBe(16800 + 2 * 9900);
      expect(due(sa) + due(sb)).toBe(53400);
      expect(await ticketLine(b.id)).toMatchObject({ amount: 16800 + 2 * 9900 });
      await checks();
    });
    await step('单独买的畅玩券折成 0 以后规则关了：结账照价收进随票娱乐费 99（不能当没有，R39）', async () => {
      const g = await enterAt(clock(9), type['12小时浴票']!);
      await buyPass(g.id, clock(9, 10));
      expect(await putRules({ enabled: false })).toMatchObject({ active: false });
      const { preview, checkout: c } = await settle(g.id, clock(16));
      expect(preview.visits[0]!.ticket!).toMatchObject({ typeId: type['12小时浴票'], amount: 16800 });
      expect(preview.visits[0]!.ticket!.pick).toMatchObject({ leisureAmount: 9900 });
      expect(preview.visits[0]!.amount - (preview.visits[0]!.lineDiscount ?? 0)).toBe(16800 + 9900);
      expect(c.status).toBe('completed');
      await checks();
      await putRules({});
    });
    await step('随门票结的网吧挂错手牌：转到另一位有票的客人，那边照样折成 0、按开台时间算进那边的票（随票娱乐费 39）', async () => {
      const a = await enterAt(clock(9), type['12小时浴票']!);
      const b = await enterAt(clock(9), type['12小时浴票']!);
      await play(a, 'NB03', clock(10), clock(12));
      const ids = (
        await ctx.sql<{ id: number }[]>`
      SELECT l.id FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${a.id} AND l.status = 'active' ORDER BY l.id`
      ).map((r) => Number(r.id));
      expect(ids).toHaveLength(1);
      await moveLines(deps, { clientKey: randomUUID(), lineIds: ids, toTagCode: b.tagCode, reason: '挂错手牌' }, { actor: owner, at: clock(12, 5) });
      expect((await linesOf(a.id)).filter((l) => l.status === 'active')).toEqual([]);
      expect((await linesOf(b.id)).filter((l) => l.status === 'active')).toEqual([expect.objectContaining({ amount: 3900, final: 0, rule: 'play_pass' })]);
      const { preview, checkout: c } = await settle(b.id, clock(16));
      expect(preview.visits[0]!.ticket!.pick).toMatchObject({ leisureAmount: 3900 });
      expect(c.status).toBe('completed');
      expect((await linesOf(b.id)).find((l) => l.chargeKind === 'leisure_extra')).toMatchObject({ name: '随票娱乐费 · 网吧', amount: 3900 });
      await checks();
    });
    await step('团队套餐清单配了畅玩卷：团员没玩也收一张、主手牌付；没配的团员录了新生乐园门票，那张畅玩券团员自付', async () => {
      const shift = await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 });
      expect([200, 409]).toContain(shift.status);
      const today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
      const team = async (code: string, withPass: boolean) => {
        const lines = [{ kind: 'ticket', refId: type['12小时浴票'], qty: 1 }, ...(withPass ? [{ kind: 'item', refId: passItemId, qty: 1 }] : [])];
        const pkg = await api<{ id: number; code: string }[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', { code, name: `团队${code}`, defaultPayMode: 'partial_self', lines });
        expect(pkg.status, JSON.stringify(pkg.body)).toBe(200);
        const b = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/group-bookings', {
          clientKey: randomUUID(),
          businessDate: today,
          leaderName: '负责人',
          teamName: `团${code}`,
          expectedCount: 2,
          packageId: pkg.body.find((p) => p.code === code)!.id,
          ticketTypeId: type['12小时浴票'],
          payMode: 'partial_self',
        });
        expect(b.status, JSON.stringify(b.body)).toBe(200);
        const codes = [`Q${String(++tagNo).padStart(3, '0')}`, `Q${String(++tagNo).padStart(3, '0')}`];
        const r = await api<{ visits: { id: number; tagCode: string }[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
          clientKey: randomUUID(),
          guests: codes.map((tagCode) => ({ tagCode, zone: 'male', ticketTypeId: type['12小时浴票'] })),
          groupBookingId: b.body.id,
        });
        expect(r.status, JSON.stringify(r.body)).toBe(201);
        return r.body.visits.find((v) => v.tagCode === codes[1])!;
      };
      const splitAt = (id: number, at: Date) => ctx.sql.begin((tx) => teamSplitOf(tx, deps, id, at));
      const later = new Date(Date.now() + 10 * 3_600_000);

      const withPass = await team('PP-1', true);
      const s1 = (await splitAt(withPass.id, later))!;
      // 团队套餐按成交价收（店主 2026-12-11 TD7、TD12）：主手牌付 1 份成交价（门票 + 畅玩卷的清单合计），门票与畅玩卷都在套餐内
      expect(s1.lines.filter((l) => l.lineId === null).map((l) => [l.name, l.payer, l.amount])).toEqual([
        ['团队套餐（1 份）', 'master', 16800 + 9900],
        [expect.stringContaining('门票'), 'master', 0],
        ['畅玩卷（随门票）（套餐内）', 'master', 0],
      ]);
      expect(s1.selfAmount).toBe(0);
      expect(s1.masterAmount).toBe(16800 + 9900);

      const noPass = await team('PP-2', false);
      const park = await api(ctx.app, ctx.clerk, 'POST', '/api/leisure/park-tickets', { clientKey: randomUUID(), tagCode: noPass.tagCode });
      expect(park.status, JSON.stringify(park.body)).toBe(200);
      const s2 = (await splitAt(noPass.id, later))!;
      expect(s2.lines.filter((l) => l.lineId === null).map((l) => [l.name, l.payer, l.amount])).toEqual([
        ['团队套餐（1 份）', 'master', 16800],
        [expect.stringContaining('门票'), 'master', 0],
        ['畅玩卷（随门票）', 'self', 9900],
      ]);
      expect(s2.selfAmount).toBe(9900);

      // 清单配 1 份畅玩卷、团员又分两次单独买了两份（这张票配一张、多出来一张）：套餐只抵一张，多出来的那张团员照价付。
      // 拦的是：结账与核对（group-deal.ts passAmountsOf）把并进门票的 198 当成一张，整笔被套餐抵掉、多出来那张白送（#444 审查 P1）
      const extra = await team('PP-3', true);
      await buyPass(extra.id, new Date(Date.now() + 3_600_000));
      await buyPass(extra.id, new Date(Date.now() + 2 * 3_600_000));
      const p3 = await previewCheckout(deps, [extra.id], later);
      const v3 = p3.visits[0]!;
      expect(v3.ticket!.pick).toMatchObject({ cards: [{ pass: { amount: 2 * 9900, extra: { count: 1, amount: 9900 } } }] });
      expect(v3.deal).toMatchObject({ price: 16800 + 9900, coveredTotal: 16800 + 9900 });
      expect(v3.amount - (v3.lineDiscount ?? 0)).toBe(16800 + 9900 + 9900);
      const s3 = (await splitAt(extra.id, later))!;
      expect(s3.lines.filter((l) => l.lineId === null).map((l) => [l.name, l.payer, l.amount])).toEqual([
        ['团队套餐（1 份）', 'master', 16800 + 9900],
        [expect.stringContaining('门票'), 'master', 0],
        ['畅玩卷（随门票）（套餐内）', 'master', 0],
        ['畅玩卷（随门票）', 'self', 9900],
      ]);
      expect(s3.selfAmount).toBe(9900);
    });
  });
});
