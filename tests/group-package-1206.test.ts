// 1206-10（店主 2026-12-06）团队套餐改成清单：门票 × 数量 + 项目（带档位）× 数量，每人一份（RE10）。要数据库的一半：
//   · 存清单套餐：每人价 = 清单合计、发牌票种 = 第一种门票；多档项目没选档、重复行、不存在的项目拒绝；清单套餐用旧页面改拒绝（STALE_PAGE）；
//   · 建预订照套餐现在的清单抄一份，之后改价目不影响已建的预订；改预订没换套餐的照旧用抄好的那一份；
//   · 先离场分账：清单里的份数挂主手牌、超出的自付（同项目换档主付清单单价、差价自付），团队卡片写明清单与每人价。
//     店主 2026-12-11 团队套餐按成交价收（TD2、TD7，docs/GROUP_DEAL_PRICE.md）以后，清单套餐的预订都记了成交价（没设优惠价的是清单合计）：
//     主手牌付 1 份成交价，清单里的份数在团员这边写「（套餐内）」0 元，超出与清单外的照旧自付，本人应付不变。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { VisitDetail } from '@shared/frontdesk';
import type { GroupBookingDetail, GroupPackage, GroupPackageOptions, TeamSplit, VisitTeamCard } from '@shared/group-reception';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;
let foot = 0;
let spa = 0;
let fruit = 0;
let ticket = { id: 0, price: 0, name: '' };

const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const savePkg = (body: object, id?: number) => api<GroupPackage[]>(ctx.app, ctx.owner, id ? 'PUT' : 'POST', id ? `/api/group-packages/${id}` : '/api/group-packages', body);
const book = async (body: object) => {
  const b = await api<GroupBookingDetail>(ctx.app, ctx.owner, 'POST', '/api/group-bookings', { clientKey: randomUUID(), businessDate: today, leaderName: '负责人', ...body });
  expect(b.status, JSON.stringify(b.body)).toBe(200);
  return b.body;
};
const checkin = async (bookingId: number, codes: string[]) => {
  const r = await api<{ visits: { id: number; tagCode: string }[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: codes.map((tagCode) => ({ tagCode, zone: 'male' })),
    groupBookingId: bookingId,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return Object.fromEntries(r.body.visits.map((v) => [v.tagCode, v.id])) as Record<string, number>;
};
const charge = async (visitId: number, line: object, expectedTotal: number) => {
  const r = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [line], expectedTotal });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const split = async (visitId: number) => {
  const r = await api<{ split: TeamSplit | null }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}/team-split`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.split!;
};

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'P', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足底', category: '足疗', price: 9800 });
  foot = a.body.items.find((i: { name: string }) => i.name === '足底').id;
  const b = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '精油 SPA', category: 'SPA', prices: { professional: 29800, premium: 39800 } });
  expect(b.status, JSON.stringify(b.body)).toBe(200);
  spa = b.body.items.find((i: { name: string }) => i.name === '精油 SPA').id;
  const c = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '水果拼盘', category: '饮品', price: 6800 });
  fruit = c.body.items.find((i: { name: string }) => i.name === '水果拼盘').id;
  const opts = (await api<GroupPackageOptions>(ctx.app, ctx.owner, 'GET', '/api/group-packages/options')).body;
  const t = opts.ticketTypes[0]!;
  ticket = { id: t.id, price: t.price12h!, name: t.name };
  expect(opts.items.find((i) => i.id === spa)!.prices).toEqual([
    { tier: 'professional', price: 29800 },
    { tier: 'premium', price: 39800 },
  ]);
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
}, 60_000);
afterAll(async () => ctx?.close());

const LINES = () => [
  { kind: 'ticket', refId: ticket.id, qty: 1 },
  { kind: 'item', refId: foot, qty: 2 },
  { kind: 'item', refId: spa, tier: 'professional', qty: 1 },
];

describe('存清单套餐', () => {
  it('每人价 = 清单合计，发牌票种 = 第一种门票；名字带档位；店员不能存', async () => {
    const body = { code: 'L-1', name: '足疗 SPA 套餐', defaultPayMode: 'partial_self', lines: LINES() };
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/group-packages', body)).status).toBe(403);
    const r = await savePkg(body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const p = r.body.find((x) => x.code === 'L-1')!;
    expect(p).toMatchObject({ listed: true, ticketTypeId: ticket.id, perPersonPriceCents: ticket.price + 2 * 9800 + 29800 });
    expect(p.rules.lines!.map((l) => [l.name, l.qty, l.unitCents])).toEqual([
      [ticket.name, 1, ticket.price],
      ['足底', 2, 9800],
      ['精油 SPA（专业）', 1, 29800],
    ]);
    // 单档项目不用选档，存的时候补上
    expect(p.rules.lines![1]!.tier).toBe('standard');
  });

  it('多档项目没选档、写了两行、不存在的项目、空清单都拒绝；清单套餐用旧页面（不带清单）改拒绝', async () => {
    const bad = async (lines: object[]) => code(await savePkg({ code: 'L-BAD', name: '坏的', lines }));
    expect(await bad([{ kind: 'item', refId: spa, qty: 1 }])).toBe('PACKAGE_LINE_INVALID');
    expect(await bad([{ kind: 'item', refId: spa, tier: 'standard', qty: 1 }])).toBe('PACKAGE_LINE_INVALID');
    expect(await bad([...LINES(), { kind: 'item', refId: foot, qty: 1 }])).toBe('PACKAGE_LINE_INVALID');
    expect(await bad([{ kind: 'item', refId: 999_999, qty: 1 }])).toBe('PACKAGE_LINE_INVALID');
    expect((await savePkg({ code: 'L-BAD', name: '坏的', lines: [] })).status).toBe(400);
    expect((await savePkg({ code: 'L-BAD', name: '坏的', lines: [{ kind: 'item', refId: foot, qty: 100 }] })).status).toBe(400);
    const id = (await api<GroupPackage[]>(ctx.app, ctx.owner, 'GET', '/api/group-packages?all=1')).body.find((x) => x.code === 'L-1')!.id;
    expect(code(await savePkg({ code: 'L-1', name: '旧页面', defaultPayMode: 'partial_self', rules: { coverTicket: true } }, id))).toBe('STALE_PAGE');
  });
});

describe('建预订、改预订', () => {
  it('建预订照套餐现在的清单抄一份；之后改价目，套餐跟着变、已建的预订不变；改预订没换套餐的照旧', async () => {
    const r = await savePkg({ code: 'L-2', name: '改价套餐', defaultPayMode: 'partial_self', lines: [{ kind: 'item', refId: fruit, qty: 1 }] });
    const pkgId = r.body.find((x) => x.code === 'L-2')!.id;
    const b = await book({ teamName: '抄清单团', expectedCount: 2, packageId: pkgId, payMode: 'partial_self' });
    expect(b.rules.lines!.map((l) => [l.name, l.unitCents])).toEqual([['水果拼盘', 6800]]);
    // 页面发来的规则不认：清单套餐的预订照套餐抄
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/items/${fruit}`, { name: '水果拼盘', category: '饮品', price: 7800 })).status).toBe(200);
    const pkgs = (await api<GroupPackage[]>(ctx.app, ctx.owner, 'GET', '/api/group-packages?all=1')).body;
    expect(pkgs.find((x) => x.id === pkgId)!.perPersonPriceCents).toBe(7800);
    const put = await api<GroupBookingDetail>(ctx.app, ctx.owner, 'PUT', `/api/group-bookings/${b.id}`, {
      businessDate: today,
      teamName: '抄清单团',
      leaderName: '换了负责人',
      leaderPhone: '',
      expectedCount: 2,
      packageId: pkgId,
      ticketTypeId: b.ticketTypeId,
      payMode: 'partial_self',
      rules: { coverTicket: false, includedCategories: ['饮品'] },
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.leaderName).toBe('换了负责人');
    expect(put.body.rules.lines!.map((l) => [l.name, l.unitCents])).toEqual([['水果拼盘', 6800]]);
  });
});

describe('先离场分账（部分自付）', () => {
  it('清单里的份数挂主手牌、超出的自付；同项目换档主付清单单价、差价自付；清单里没有的自付；团队卡片写明清单与每人价', async () => {
    const pkgId = (await api<GroupPackage[]>(ctx.app, ctx.owner, 'GET', '/api/group-packages?all=1')).body.find((x) => x.code === 'L-1')!.id;
    const b = await book({ teamName: '清单分账团', expectedCount: 2, packageId: pkgId, payMode: 'partial_self' });
    const v = await checkin(b.id, ['P001', 'P002']);
    await charge(v.P002!, { itemId: foot, quantity: 3 }, 3 * 9800);
    await charge(v.P002!, { itemId: spa, quantity: 1, tier: 'premium' }, 39800);
    await charge(v.P002!, { itemId: fruit, quantity: 1 }, 7800);
    const s = await split(v.P002!);
    const of = (name: string) => s.lines.filter((l) => l.name === name).map((l) => [l.payer, l.amount]);
    // 主手牌付 1 份成交价（这个套餐没设优惠价，成交价 = 清单合计）；清单里的份数「套餐内」0 元
    const deal = ticket.price + 2 * 9800 + 29800;
    expect(of('团队套餐（1 份）')).toEqual([['master', deal]]);
    expect(of('足底（套餐内）')).toEqual([['master', 0]]);
    expect(of('足底（超出套餐）')).toEqual([['self', 9800]]);
    expect(s.lines.filter((l) => l.name.startsWith('精油 SPA')).map((l) => [l.payer, l.amount])).toEqual([
      ['master', 0],
      ['self', 10000],
    ]);
    expect(of('水果拼盘')).toEqual([['self', 7800]]);
    // 门票（此刻计的那一张）同票种在套餐内
    expect(s.lines.filter((l) => l.lineId === null && l.name.startsWith('门票')).every((l) => l.payer === 'master' && l.amount === 0)).toBe(true);
    expect(s.selfAmount).toBe(9800 + 10000 + 7800);
    expect(s.masterAmount).toBe(deal);

    const card = (await api<{ team: VisitTeamCard | null }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${v.P002!}/team`)).body.team!;
    expect(card.quota!.map((l) => l.name)).toEqual([ticket.name, '足底', '精油 SPA（专业）']);
    expect(card.perPersonPriceCents).toBe(ticket.price + 2 * 9800 + 29800);
  });
});
