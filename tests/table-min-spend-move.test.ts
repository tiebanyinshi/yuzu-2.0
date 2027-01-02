// 包房点了菜以后换台、改人数，低消还算不算（店主 2027-01-02 定 JD1）。
// 拦的是：店员靠换到大厅、换到低档包房、把人数改小，让「还差的低消」变少，不经值班经理或餐饮主管就结了账。
// 同时拦误伤：没点菜就换（开错台、填错人数）、大厅互换、同档更高档、低消够了、人数改多、自助桌、转挂账的单，店员照旧自己办。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { DiningZonesAdmin } from '../src/shared/dining';
import { createStaff } from '../src/server/modules/staff';
import { api, errCode, hireStaff, login, mapItems, ok, PASSWORD, patchDiningRules, setup, type TestContext } from './helpers';
import { addItem } from './desk-kit';

let ctx: TestContext;
let duty: string;
let diningLead: string;
let dish = 0;
const table: Record<string, number> = {};

const PRICE = 50_000;
const open = async (name: string, guests: number) => (await ok(api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: table[name], guests }))).id as number;
const order = (id: number, quantity: number) =>
  ok(api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${id}/orders`, { clientKey: randomUUID(), lines: [{ itemId: dish, quantity }], expectedTotal: PRICE * quantity }));
/** 开一桌并点几份菜（一份 ¥500） */
const seated = async (name: string, guests: number, quantity: number) => {
  const id = await open(name, guests);
  await order(id, quantity);
  return id;
};
const detail = (id: number) => ok(api(ctx.app, ctx.clerk, 'GET', `/api/dining/tables/sessions/${id}`));
const preview = (id: number) => ok(api(ctx.app, ctx.clerk, 'GET', `/api/dining/tables/checkout-preview?ids=${id}`));
const move = (id: number, to: string, cookie = ctx.clerk) => api(ctx.app, cookie, 'POST', `/api/dining/tables/sessions/${id}/move`, { toTableId: table[to], reason: '客人换位' });
const people = (id: number, guests: number, cookie = ctx.clerk, extra: Record<string, unknown> = {}) =>
  api(ctx.app, cookie, 'PUT', `/api/dining/tables/sessions/${id}`, { guests, guestLabel: '', ...extra });
/** 用完这一桌：店主把菜都退了再撤台，桌子空出来给下一段用 */
const leave = async (id: number) => {
  const d = (await detail(id)) as { lines: { id: number; status: string }[] };
  for (const l of d.lines.filter((x) => x.status === 'active')) await ok(api(ctx.app, ctx.owner, 'POST', `/api/dining/tables/lines/${l.id}/void`, { reason: '用例收尾' }));
  await ok(api(ctx.app, ctx.owner, 'POST', `/api/dining/tables/sessions/${id}/cancel`, { reason: '用例收尾' }));
};

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'duty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'duty');
  diningLead = (await hireStaff(ctx, 'dining_lead', 'dining.lead', '餐饮主管')).cookie;
  await ok(api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false }));
  await patchDiningRules(ctx, { serviceFeeBp: 1500, serviceFeeScope: 'rooms' });
  const st = await ok(api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '中厨' }));
  dish = await addItem(ctx, { name: '小炒肉', category: '热菜', price: PRICE });
  await mapItems(ctx, [{ id: dish, stationId: st.stations.find((s: { name: string }) => s.name === '中厨').id, slot: 'restaurant:餐饮' }]);
  const roomType = async (body: Record<string, unknown>) =>
    (await ok(api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/room-types', { chargeMode: 'min_spend', ...body }))).roomTypes.find((r: { name: string }) => r.name === body.name).id as number;
  // 大房：低消 ¥6,888，4 位及以下按中消 ¥2,888；小房低消 ¥3,000；豪华低消 ¥8,888
  const big = await roomType({ name: '大房', minSpend: 688_800, midSpend: 288_800, midMaxGuests: 4 });
  const small = await roomType({ name: '小房', minSpend: 300_000 });
  const lux = await roomType({ name: '豪华', minSpend: 888_800 });
  for (const [name, area, more] of [
    ['A1', '大厅', {}],
    ['A2', '大厅', {}],
    ['包A', '包间', { roomTypeId: big }],
    ['包B', '包间', { roomTypeId: big }],
    ['小包', '包间', { roomTypeId: small }],
    ['豪华包', '包间', { roomTypeId: lux }],
    ['Z1', '自助区', { minSpend: 100_000 }],
    ['Z2', '自助区', {}],
  ] as const) {
    const base = { name, area, seats: 10 };
    const t = await ok(api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', base));
    table[name] = t.tables.find((x: { name: string }) => x.name === name).id;
    await ok(api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/tables/${table[name]}`, { ...base, ...more }));
  }
  const zones = await ok<DiningZonesAdmin>(api(ctx.app, ctx.owner, 'GET', '/api/admin/dining/zones'));
  const z = zones.zones.find((x) => x.name === '自助区')!;
  await ok(api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${z.id}`, { name: z.name, active: true, buffet: true }));
});
afterAll(async () => ctx.close());

test('点了菜再换台，会让还差的低消变少的，要值班经理及以上或餐饮主管来换', async ({ step }) => {
  await step('店员把 10 位、吃了 ¥1,000 的包房换到大厅：拒绝，写明现在差多少、换了变成多少、请谁来；什么都没动', async () => {
    const s = await seated('包A', 10, 2);
    expect(await preview(s)).toMatchObject({ totalAmount: 115_000, minSpendShortfall: 588_800 });
    const no = await move(s, 'A1');
    expect([no.status, errCode(no)]).toEqual([403, 'MIN_SPEND_DROP']);
    for (const words of ['「包A」', '还差 ¥5,888.00', '「A1」', '¥0.00', '值班经理及以上', '餐饮主管']) expect(no.body.error.message).toContain(words);
    expect(no.body.error.details).toMatchObject({ shortfall: { from: 588_800, to: 0 } });
    expect(await detail(s)).toMatchObject({ tableId: table['包A'], moves: [] });
    expect(await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'table_move' AND target_id = ${String(s)}`).toHaveLength(0);
    // 大厅那张没被占住
    expect(await ctx.sql`SELECT 1 FROM table_sessions WHERE table_id = ${table.A1!} AND status = 'open'`).toHaveLength(0);

    // 换到低一档的包房也会少补：同样要经理，写明变成还差多少（¥3,000 − ¥1,000）
    const lower = await move(s, '小包');
    expect(errCode(lower)).toBe('MIN_SPEND_DROP');
    expect(lower.body.error.message).toContain('还差 ¥2,000.00');

    // 餐饮主管、值班经理照旧直接换
    await ok(move(s, '小包', diningLead));
    expect((await preview(s)).minSpendShortfall).toBe(200_000);
    await ok(move(s, 'A1', duty));
    expect((await preview(s)).minSpendShortfall).toBe(0);
    // 操作记录里看得出少补了多少、谁换的
    const logs = await ctx.sql<{ detail: unknown }[]>`SELECT detail FROM audit_logs WHERE action = 'table_move' AND target_id = ${String(s)} ORDER BY id`;
    expect(logs.map((l) => l.detail)).toMatchObject([{ shortfall: { from: 588_800, to: 200_000 } }, { shortfall: { from: 200_000, to: 0 } }]);
    await leave(s);
  });
  await step('不误伤：没点菜就换、换同档、换更高档、低消够了换大厅、大厅互换、自助桌互换，店员照旧自己换', async () => {
    // 开错台：还没点菜，包房换大厅；之后大厅点了菜互换
    const wrong = await open('包A', 10);
    await ok(move(wrong, 'A1'));
    await order(wrong, 1);
    await ok(move(wrong, 'A2'));
    await leave(wrong);
    // 点过又全退了：账单上没有有效明细，等于没点
    const undone = await seated('包A', 10, 1);
    const [line] = (await detail(undone)).lines as { id: number }[];
    await ok(api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/lines/${line!.id}/void`, { reason: '点错了' }));
    await ok(move(undone, 'A1'));
    await leave(undone);
    // 同档（差额不变）→ 更高档（差额变多）
    const same = await seated('包A', 10, 2);
    await ok(move(same, '包B'));
    await ok(move(same, '豪华包'));
    expect((await preview(same)).minSpendShortfall).toBe(788_800);
    await leave(same);
    // 低消够了（¥7,000 > ¥6,888）：服务费少了也不拦，差额本来就是 0
    const enough = await seated('包A', 10, 14);
    expect((await preview(enough)).minSpendShortfall).toBe(0);
    await ok(move(enough, 'A1'));
    await leave(enough);
    // 自助桌不收钱、不结账：那张桌误设了低消也不拦
    const buffet = await seated('Z1', 2, 1);
    await ok(move(buffet, 'Z2'));
  });
});

test('点了菜再改人数，会让还差的低消变少的，要值班经理及以上或餐饮主管来改', async ({ step }) => {
  await step('店员把 10 位改成 4 位（低消变中消）：拒绝，写明差额怎么变、请谁来；人数、会员都没存', async () => {
    const s = await seated('包B', 10, 6);
    expect((await preview(s)).minSpendShortfall).toBe(388_800);
    const no = await people(s, 4, ctx.clerk, { guestLabel: '王先生' });
    expect([no.status, errCode(no)]).toEqual([403, 'MIN_SPEND_DROP']);
    for (const words of ['「包B」', '还差 ¥3,888.00', '10 位改成 4 位', '¥0.00', '值班经理及以上', '餐饮主管']) expect(no.body.error.message).toContain(words);
    expect(await detail(s)).toMatchObject({ guests: 10, guestLabel: '' });
    expect(await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'table_update' AND target_id = ${String(s)}`).toHaveLength(0);

    // 不误伤：人数不动只改称呼、少几位但还是按低消（差额没变）、改多，店员照旧
    await ok(people(s, 10, ctx.clerk, { guestLabel: '王先生' }));
    await ok(people(s, 8));
    await ok(people(s, 12));
    await ok(people(s, 4, duty));
    expect((await preview(s)).minSpendShortfall).toBe(0);
    await ok(people(s, 10));
    await ok(people(s, 4, diningLead));
    await leave(s);
  });
  await step('不误伤：没点菜就改（填错人数）、中消已经够了的、大厅的桌，店员照旧自己改；转挂账的单照旧按挂账拦', async () => {
    const typo = await open('包B', 10);
    await ok(people(typo, 4));
    // 4 位按中消 ¥2,888，点了 ¥3,000 已经够：改 3 位照旧
    await order(typo, 6);
    await ok(people(typo, 3));
    await leave(typo);
    const hall = await seated('A1', 4, 1);
    await ok(people(hall, 2));
    await leave(hall);
    const parked = await seated('包B', 10, 1);
    await ok(api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${parked}/park`, { reason: '客户经理跟进' }));
    expect(errCode(await people(parked, 4))).toBe('TABLE_PARKED');
    expect(errCode(await move(parked, 'A1'))).toBe('TABLE_PARKED');
  });
});
