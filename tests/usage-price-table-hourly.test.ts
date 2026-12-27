// 店主 2026-12-20（docs/PENDING_DECISIONS.md JG58、JG59）：规则页照价格表显示；开单即占用的房（棋牌房、轰趴房、台位、电竞房、拼豆房）
// 收费完全照价格表，不看「新房费计价」开关。接上数据库走一遍，开关从头到尾关着（最后一步才打开，核对收银台一步结束），全部是合成数据：
//   · 棋牌房（业态「娱乐室」，按业态归价格表一行）按小时：起开 188 / 2 小时，之后每小时 88，封顶 799 / 12 小时（第 4.2 节的样子，合成价）；
//     用 2 小时 8 分收 188（整点后 10 分钟内不加收）、3 小时 15 分收 364（188 + 2 × 88）、8 小时 20 分收 799（按小时 804，满封顶）；
//     看板、使用单、结账预览的估价与结束时挂的同一个数；结账前要先结束（USAGE_UNCHARGED）；规则页那份计费设了也照价格表；
//   · 开单以后改了价格表照开单那一刻的快照；价格表那一行还没启用时开的（没快照）照规则页的计费收完；
//   · 台位（台球，休闲娱乐页上的业态）只认按房号直接指定的：T101 指定了照价格表（每小时 30），T102 没指定照规则页的计费，规则页列在「价格表里没有的」；
//   · 价格表写「不收」的（茶室）：结束不挂房费、结账不拦；
//   · 规则页「派对房等」照价格表显示（/api/admin/usage-rules/prices）；打开开关以后收银台一步「结束并结账」按小时的也是同一个数；自检照常通过。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { UsageBoard, UsageDetail, UsageRulePrices, UsageRules } from '../src/shared/usages';
import type { Deps } from '../src/server/lib/context';
import { frontdeskChecks } from '../src/server/modules/frontdesk/checks';
import { readSnapshot } from '../src/server/db';
import { readNetcafeSeat } from '../src/server/modules/netcafe-seat';
import { endUsage } from '../src/server/modules/usages';
import { api, setup, type TestContext, expectAllOk, errCode } from './helpers';
import { checkoutPreview, postCheckout, cash, addItem, enterWithBill, seqTag } from './desk-kit';
import { importSpaces } from './room-kit';
import { clerkActor, endUsageAfter, usageFeeLines, ageUsage as shiftUsage } from './usage-kit';

let ctx: TestContext;
let deps: Deps;
let tagNo = 0;
const cat: Record<string, number> = {};
const sid: Record<string, number> = {};

const ZONES_CSV = ['楼层,区域名(中文),区域名(英文),备注', 'L3,合成娱乐区,Sample Leisure,合成样例'].join('\r\n');
const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,Q,Q101,娱乐室,6,合成棋牌房一,,合成棋牌房 Q101,',
  'L3,Q,Q102,娱乐室,6,合成棋牌房二,,合成棋牌房 Q102,',
  'L3,T,T101,台球,4,合成台球一,,合成台球 T101,',
  'L3,T,T102,台球,4,合成台球二,,合成台球 T102,',
  'L3,F,F101,茶室,4,合成茶室,,合成茶室 F101,',
].join('\r\n');

const enter = () => enterWithBill(ctx, seqTag('Q', ++tagNo));
const open = async (code: string, tagCode: string) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: sid[code], tagCode, guests: 2 });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as UsageDetail;
};
const actor = () => clerkActor(ctx);
const endAfter = (u: UsageDetail, minutes: number) => endUsageAfter(ctx, u, minutes);
const feeLines = (billId: number) => usageFeeLines(ctx, billId);
/** 把使用单的开单时刻往前挪（结账预览、看板按此刻算） */
const ageUsage = (id: number, minutes: number) => shiftUsage(ctx, id, minutes);
const preview = (visitId: number) => checkoutPreview(ctx, [visitId]);
const pay = (visitId: number, total: number, extra: Record<string, unknown> = {}) => postCheckout(ctx, [visitId], total, cash(total), extra);
const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/usages/board')).body as UsageBoard;
const selfCheck = async () => expectAllOk(await frontdeskChecks(ctx.sql));

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  Object.assign(sid, await importSpaces(ctx, { zones: ZONES_CSV, spaces: SPACES_CSV }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  // 规则页那份计费（照旧的那条路）：娱乐室、台球都设了每小时 200、起步 60 分钟、每 30 分钟计一次
  const feeItemId = await addItem(ctx, { name: '合成娱乐房费', category: '娱乐', price: 20000 });
  const p = { feeItemId, minMinutes: 60, stepMinutes: 30, openFeeItemId: null };
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body as UsageRules;
  const u = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', {
    ...cur,
    businessTypes: ['娱乐室', '台球', '茶室'],
    pricing: { 娱乐室: p, 台球: p },
    leisureTypes: ['台球'],
  });
  expect(u.status, JSON.stringify(u.body)).toBe(200);
  // 价格表：「娱乐」一组三行——棋牌房按小时（按业态管「娱乐室」）、台球按小时（业态也写了「台球」，台位只认直接指定的）、茶室不收（按业态）。
  // 默认的「派对房」房型也管「娱乐室」：按业态归排在前面的第一个（与价格表、房态页同一个归法），这几行排在它前面
  const [owner] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'owner'`;
  const by = owner!.id;
  const [g] = await ctx.sql<{ id: number }[]>`INSERT INTO room_groups (name, department, created_by, updated_by) VALUES ('娱乐', 'leisure', ${by}, ${by}) RETURNING id`;
  for (const [key, name, types] of [
    ['chess', '合成棋牌房', ['娱乐室']],
    ['pool', '合成台球', ['台球']],
    ['tea', '合成茶室', ['茶室']],
  ] as const) {
    const [c] = await ctx.sql<{ id: number }[]>`
      INSERT INTO room_categories (name, source, sort_order, group_id, business_types, created_by, updated_by)
      VALUES (${name}, 'party', 1, ${g!.id}, ${ctx.sql.array([...types])}, ${by}, ${by}) RETURNING id`;
    cat[key] = Number(c!.id);
  }
  await ctx.sql`
    INSERT INTO room_category_fee_plans (category_id, updated_by, price_mode, start_price, start_hours, plan_hour_price, cap_price, cap_hours)
    VALUES (${cat.chess!}, ${by}, 'hourly', 18800, 2, 8800, 79900, 12)`;
  await ctx.sql`INSERT INTO room_category_fee_plans (category_id, updated_by, price_mode, plan_hour_price) VALUES (${cat.pool!}, ${by}, 'hourly', 3000)`;
  await ctx.sql`INSERT INTO room_category_fee_plans (category_id, updated_by, price_mode) VALUES (${cat.tea!}, ${by}, 'free')`;
  await ctx.sql`UPDATE spaces SET room_category_id = ${cat.pool!} WHERE id = ${sid.T101!}`;
});
afterAll(async () => ctx?.close());

test('开单即占用照价格表收（JG58、JG59）', async ({ step }) => {
  await step('开关关着：看板照价格表写收法，规则页的计费不用', async () => {
    const rules = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
    expect(rules.newRoomFee.enabled).toBe(false);
    const b = await board();
    const of = (code: string) => b.spaces.find((s) => s.code === code)!;
    expect([of('Q101').pricePlan?.mode, of('Q101').pricing ?? null, of('Q101').partyTiers ?? null, of('Q101').priced]).toEqual(['hourly', null, null, true]);
    expect(of('Q101').pricePlan?.text).toContain('188');
    expect([of('T101').pricePlan?.mode, of('T101').pricing ?? null]).toEqual(['hourly', null]);
    // 没指定的台位照规则页那份
    expect([of('T102').pricePlan ?? null, of('T102').pricing?.hourPrice ?? null, of('T102').priced]).toEqual([null, 20000, true]);
    expect([of('F101').pricePlan?.mode, of('F101').priced]).toEqual(['free', false]);
  });

  await step('棋牌房按小时：2 小时 8 分收 188、3 小时 15 分收 364、8 小时 20 分收 799（满封顶）', async () => {
    for (const [minutes, amount] of [
      [128, 18800],
      [195, 36400],
      [500, 79900],
    ] as const) {
      const g = await enter();
      const u = await open('Q101', g.tagCode);
      expect([u.price?.mode, u.pricing ?? null, u.priced]).toEqual(['hourly', null, true]);
      const done = await endAfter(u, minutes);
      expect([minutes, done.fee?.amount]).toEqual([minutes, amount]);
      expect((await feeLines(g.billId)).map((l) => l.amount)).toEqual([amount]);
      expect((await pay(g.visitId, (await preview(g.visitId)).totalAmount)).status).toBe(200);
    }
  });

  await step('看板、使用单、结账预览的估价与结束时挂的同一个数；结账前要先结束', async () => {
    const g = await enter();
    const u = await open('Q102', g.tagCode);
    await ageUsage(u.id, 195);
    const one = (await api(ctx.app, ctx.clerk, 'GET', `/api/usages/${u.id}`)).body as UsageDetail;
    expect(one.price).toMatchObject({ mode: 'hourly', tierHours: null, amount: 36400 });
    const p = await preview(g.visitId);
    expect(p.usages?.find((x) => x.usageId === u.id)).toMatchObject({ priced: true, estimate: 36400 });
    const early = await pay(g.visitId, p.totalAmount);
    expect([early.status, errCode(early)]).toEqual([409, 'USAGE_UNCHARGED']);
    const done = await endUsage(deps, u.id, { clientKey: randomUUID() }, { actor: actor() });
    expect(done.fee?.amount).toBe(36400);
    expect((await feeLines(g.billId)).map((l) => l.amount)).toEqual([36400]);
    expect((await pay(g.visitId, (await preview(g.visitId)).totalAmount)).status).toBe(200);
  });

  await step('开单以后改了价格表：照开单那一刻的快照收', async () => {
    const g = await enter();
    const u = await open('Q101', g.tagCode);
    await ctx.sql`UPDATE room_category_fee_plans SET plan_hour_price = 9900 WHERE category_id = ${cat.chess!}`;
    const done = await endAfter(u, 195);
    expect(done.fee?.amount).toBe(36400);
    await ctx.sql`UPDATE room_category_fee_plans SET plan_hour_price = 8800 WHERE category_id = ${cat.chess!}`;
    expect((await pay(g.visitId, (await preview(g.visitId)).totalAmount)).status).toBe(200);
  });

  await step('价格表那一行还没启用时开的（没快照）：照规则页的计费收完，不中途变价', async () => {
    await ctx.sql`UPDATE room_categories SET active = false WHERE id = ${cat.chess!}`;
    const g = await enter();
    const u = await open('Q102', g.tagCode);
    expect([u.price ?? null, u.pricing?.minMinutes]).toEqual([null, 60]);
    await ctx.sql`UPDATE room_categories SET active = true WHERE id = ${cat.chess!}`;
    const done = await endAfter(u, 60);
    expect([done.fee?.amount, done.price ?? null]).toEqual([20000, null]);
    expect((await pay(g.visitId, (await preview(g.visitId)).totalAmount)).status).toBe(200);
  });

  await step('台位只认直接指定的：T101 照价格表每小时 30，T102 照规则页的计费', async () => {
    const a = await enter();
    const ua = await open('T101', a.tagCode);
    expect(ua.price?.mode).toBe('hourly');
    // 机位报到时按同一刻取整分钟与价格表快照，不能拿发查询时的钟算钱。改作房间的绑定不再有效。
    const at = new Date(Date.parse(ua.openedAt) + 75 * 60_000);
    const read = (id: number) => readSnapshot(ctx.sql, (tx) => readNetcafeSeat(tx, id, at));
    expect(await read(ua.spaceId)).toMatchObject({ status: 'active', minutes: 75, estimate: 6000, nextExtraAt: null });
    expect(await read(sid.Q101!)).toEqual({ status: 'unbound', serverTime: at.toISOString() });
    expect((await endAfter(ua, 75)).fee?.amount).toBe(6000);
    const b = await enter();
    const ub = await open('T102', b.tagCode);
    expect([ub.price ?? null, ub.pricing?.hourPrice ?? null]).toEqual([null, 20000]);
    expect((await endAfter(ub, 60)).fee?.amount).toBe(20000);
    for (const g of [a, b]) expect((await pay(g.visitId, (await preview(g.visitId)).totalAmount)).status).toBe(200);
  });

  await step('价格表写「不收」：结束不挂房费；开着也不拦结账', async () => {
    const a = await enter();
    const ua = await open('F101', a.tagCode);
    expect([ua.price?.mode, ua.priced]).toEqual(['free', false]);
    const done = await endAfter(ua, 180);
    expect(done.fee ?? null).toBeNull();
    expect(await feeLines(a.billId)).toEqual([]);
    expect((await pay(a.visitId, (await preview(a.visitId)).totalAmount)).status).toBe(200);
    const b = await enter();
    const ub = await open('F101', b.tagCode);
    await ageUsage(ub.id, 120);
    const paid = await pay(b.visitId, (await preview(b.visitId)).totalAmount);
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(await feeLines(b.billId)).toEqual([]);
    const [row] = await ctx.sql<{ status: string }[]>`SELECT status FROM space_usages WHERE id = ${ub.id}`;
    expect(row!.status).toBe('closed');
  });

  await step('规则页照价格表显示：每个业态归哪几行、怎么收，价格表里没有的列出房号', async () => {
    const r = await api(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules/prices');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const view = r.body as UsageRulePrices;
    const of = (t: string) => view.types.find((x) => x.businessType === t)!;
    expect(of('娱乐室')).toMatchObject({ rows: [{ categoryId: cat.chess, group: '娱乐', name: '合成棋牌房', mode: 'hourly', rooms: ['Q101', 'Q102'] }], outside: [] });
    expect(of('娱乐室').rows[0]!.text).toContain('188');
    expect(of('台球')).toMatchObject({ rows: [{ categoryId: cat.pool, name: '合成台球', mode: 'hourly', rooms: ['T101'] }], outside: ['T102'] });
    expect(of('茶室')).toMatchObject({ rows: [{ categoryId: cat.tea, mode: 'free', rooms: ['F101'] }], outside: [] });
    // 店员看不到后台规则
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/admin/usage-rules/prices')).status).toBe(403);
  });

  await step('打开开关以后：收银台一步「结束并结账」按小时的也是同一个数（364）；自检', async () => {
    const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
    const on = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...cur, newRoomFee: { ...cur.newRoomFee, enabled: true } });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    const g = await enter();
    const u = await open('Q101', g.tagCode);
    await ageUsage(u.id, 195);
    const p = await preview(g.visitId);
    expect(p.usages?.find((x) => x.usageId === u.id)).toMatchObject({ priced: true, due: 36400 });
    const r = await pay(g.visitId, p.totalAmount, { usageCheckouts: [{ usageId: u.id, expectedFee: 36400 }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await feeLines(g.billId)).map((l) => l.amount)).toEqual([36400]);
    await selfCheck();
  });
});
