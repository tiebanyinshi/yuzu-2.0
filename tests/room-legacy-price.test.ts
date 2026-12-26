// 已纳入「房间 → 价格表」的房型不许再回退到旧「房间价格」（店主 2026-12-26，docs/ROOM_PRICE_TABLE.md 第 4.7 节），接上数据库走一遍。
// 拦的缺陷：房价搬到价格表以后，旧价还能从房号、房型名对上并收钱——改归别的房型、换成别的收法，旧价仍跟着房号走。
//   · 技师服务的房：「新房费计价」没开时照旧价收（店主没定以前不改收多少），扫描逐间标出来；打开以后开的房不读旧价，
//     打开以前开着的那一段照旧价收完；
//   · 开单计时的房：价格表那一行的收法用不上时也不读旧价——照规则页收，规则页没设就不收，看板、预览、结账、结束四处一致，扫描标「现在收不到房费」；
//   · 还没设收法的房型照旧；「从旧设置换算」不再换算已设收法的房型；扫描只给管价目的岗位看。
// 时间用改库里的时刻模拟。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { FeeConvertPreview } from '../src/shared/room-fee-convert';
import { groupLegacyRooms, type LegacyRoomPriceRow, type LegacyRoomPriceScan } from '../src/shared/room-legacy-price';
import type { RoomPricePlan } from '../src/shared/room-price-plan';
import type { UsageBoard, UsageDetail } from '../src/shared/usages';
import { addItem, enterWithBill, seqTag } from './desk-kit';
import { api, setup, type TestContext } from './helpers';
import { roomFeeKit } from './room-fee-kit';
import { endUsageAfter, setupPartyRoom, usageFeeLines } from './usage-kit';

let ctx: TestContext;
let foot = 0;
let party = 0;
let partyRoom = 0;
let tagNo = 0;
const kit = roomFeeKit(() => ctx);
const { spaceId, roomRules, register, enter, setPrice, age, finishAll, checkout, feeLines, clean } = kit;

const SPACES_CSV = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', 'L3,F,F331,足浴,2,,,合成 F331,', 'L3,F,F332,足浴,2,,,合成 F332,'].join('\r\n');
const HOURLY: RoomPricePlan = { mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800 };
const PACKAGE: RoomPricePlan = { mode: 'package', tiers: [{ hours: 4, price: 99900 }] };

const scan = async () => {
  const r = await api<LegacyRoomPriceScan>(ctx.app, ctx.owner, 'GET', '/api/admin/room-price-table/legacy-fallback');
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const rowOf = async (code: string): Promise<LegacyRoomPriceRow | undefined> => (await scan()).rows.find((r) => r.code === code);
const board = async () => ((await api(ctx.app, ctx.clerk, 'GET', '/api/usages/board')).body as UsageBoard).spaces.find((s) => s.code === 'P301')!;
const openParty = async (extra: Record<string, unknown> = {}) => {
  const g = await enterWithBill(ctx, seqTag('W', ++tagNo));
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: partyRoom, tagCode: g.tagCode, guests: 8, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { ...g, usage: r.body as UsageDetail };
};

beforeAll(async () => {
  ctx = await setup();
  ({ spaceId: partyRoom, categoryId: party } = await setupPartyRoom(ctx));
  ({ categoryId: foot } = await kit.start(SPACES_CSV));
  await kit.useLegacyPlan();
  // 旧「房间价格」：足浴两间写了房号，399 元含 2 小时、超时 199 元 / 小时（与轰趴房同一份在用的价目表）
  await ctx.sql`
    INSERT INTO price_catalog_entries (set_id, sheet, kind, name, price_mode, price_cents, duration_minutes, extra_price_cents, extra_minutes, room_numbers, sort_order)
    SELECT id, 'room', 'room_type', '旧足浴包房', 'single', 39900, 120, 19900, 60, ${ctx.sql.array(['F331', 'F332'])}, 2 FROM price_catalog_sets WHERE status = 'active'`;
});
afterAll(async () => ctx?.close());

test('已纳入价格表的房型不再回退旧「房间价格」', async ({ step }) => {
  await step('技师服务的房还没设收法：照旧价收；扫描写「还没设」。扫描只给管价目的岗位看', async () => {
    expect(await rowOf('F331')).toMatchObject({ kind: 'service', tableText: null, legacyBy: 'code', now: 'legacy', issue: 'unset', running: null });
    expect((await rowOf('F331'))!.legacyText).toBe('「旧足浴包房」¥399 / 2 小时起，超时 ¥199 / 1 小时');
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/admin/room-price-table/legacy-fallback')).status).toBe(403);
  });

  await step('设了收法、「新房费计价」没开：仍照旧价收（不擅自改收多少），扫描标「价格表定了价，还没启用」', async () => {
    await setPrice(HOURLY, '足浴包房', foot);
    expect(await rowOf('F331')).toMatchObject({ now: 'legacy', issue: 'switch' });
    expect((await rowOf('F331'))!.tableText).toContain('按小时');
    const convert = (await api<FeeConvertPreview>(ctx.app, ctx.owner, 'GET', '/api/admin/room-fee-plans/convert')).body;
    const row = convert.rows.find((r) => r.categoryId === foot)!;
    expect([row.result.status, row.result.plan, row.result.olds]).toEqual(['none', null, []]);
    expect(row.result.notes[0]).toContain('已经在价格表设了收法');
  });

  await step('打开开关：以前开着的那一段照旧价收完（4 小时 = 399 + 2 × 199），扫描列出这一间；以后开的房不读旧价', async () => {
    const [before] = await enter();
    await register('F331', before!.tagCode, '01');
    await finishAll('F331');
    await age('F331', 240);
    await roomRules({ newRoomFee: { enabled: true } });
    expect(await rowOf('F331')).toMatchObject({ now: 'table', issue: null, running: { usageNo: null } });
    expect(await rowOf('F332')).toBeUndefined();
    // 用了 4 小时零几秒：超出 2 小时、宽限 10 分钟以内的零头不加收
    expect((await checkout('F331')).roomFee?.amount).toBe(39900 + 2 * 19900);
    expect((await feeLines(before!.visitId)).map((l) => l.amount)).toEqual([79700]);
    await clean('F331');
    expect(await rowOf('F331')).toBeUndefined();

    const [after] = await enter();
    await register('F332', after!.tagCode, '02');
    await finishAll('F332');
    await ctx.sql`UPDATE settings SET value = jsonb_set(value, '{newRoomFee,since}', to_jsonb((now() - interval '1 day')::text)) WHERE key = 'room_center_rules'`;
    await age('F332', 240);
    // 没点「开始计费」：不收房费，也不许拿旧价补（退房、收银台结账同一个判断）
    const preview = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${after!.visitId}`)).body as { roomFees?: unknown[] };
    expect(preview.roomFees ?? []).toEqual([]);
    expect((await checkout('F332')).roomFee).toBeNull();
    expect(await feeLines(after!.visitId)).toEqual([]);
    await clean('F332');
  });

  await step('打开以后，技师房里定不出房费的只列价格表、旧收费方案都没有的', async () => {
    const unpriced = async () =>
      ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules/unpriced-rooms')).body as { code: string; tabled: boolean }[]).filter((r) => r.code.startsWith('F33'));
    expect(await unpriced()).toEqual([]);
    await ctx.sql`DELETE FROM room_category_fee_plans WHERE category_id = ${foot}`;
    expect(await unpriced()).toEqual([
      { spaceId: spaceId.F331, code: 'F331', category: expect.any(String), tabled: false },
      { spaceId: spaceId.F332, code: 'F332', category: expect.any(String), tabled: false },
    ]);
    expect(await rowOf('F331')).toMatchObject({ now: 'none', issue: 'unset' });
  });

  await step('开单计时、收法用得上：照价格表；改动以前开的那一单扫描列出来，收完就没了', async () => {
    expect(await rowOf('P301')).toBeUndefined();
    // 合成「改动以前开的」：这间房暂时不归价格表任何一行时开单，开完再归回去
    await ctx.sql`UPDATE spaces SET room_category_id = NULL WHERE id = ${partyRoom}`;
    expect(await rowOf('P301')).toMatchObject({ kind: 'party', now: 'legacy', issue: 'unset', running: null });
    const old = await openParty();
    await ctx.sql`UPDATE spaces SET room_category_id = ${party} WHERE id = ${partyRoom}`;
    expect(await rowOf('P301')).toMatchObject({ now: 'table', issue: null, running: { usageNo: old.usage.usageNo } });
    expect((await board()).catalog ?? null).toBeNull();
    expect((await endUsageAfter(ctx, old.usage, 7 * 60)).fee?.amount).toBe(259900);
    expect(await rowOf('P301')).toBeUndefined();
  });

  await step('收法用不上（按摩后计时）：旧价还写着房号也不读——看板、预览、结束、结账都不收，扫描标「现在收不到房费」排最前', async () => {
    await setPrice({ mode: 'massage', freeMinutes: 30, hourPrice: 8800 }, '', party);
    expect(await rowOf('P301')).toMatchObject({ now: 'none', issue: 'zero', legacyText: expect.stringContaining('轰趴房') });
    expect(groupLegacyRooms((await scan()).rows)[0]).toMatchObject({ issue: 'zero', codes: ['P301'] });
    expect(await board()).toMatchObject({ priced: false, catalog: null, pricing: null, pricePlan: null });
    const g = await openParty();
    expect([g.usage.priced, g.usage.catalog ?? null, g.usage.price ?? null]).toEqual([false, null, null]);
    const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${g.visitId}`)).body as { usages: { usageId: number; priced: boolean; estimate: number | null }[] };
    expect(p.usages.find((x) => x.usageId === g.usage.id)).toMatchObject({ priced: false, estimate: null });
    expect((await endUsageAfter(ctx, g.usage, 7 * 60)).fee).toBeNull();
    expect(await usageFeeLines(ctx, g.billId)).toEqual([]);
  });

  await step('同一行、规则页设了这个业态的计费：照规则页收（每小时 ¥200），不读旧价；扫描改标「收法用不上」', async () => {
    const feeItemId = await addItem(ctx, { name: '合成轰趴房费', category: '房费', price: 20000 });
    const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', { businessTypes: ['轰趴房'], pricing: { 轰趴房: { feeItemId, minMinutes: 60, stepMinutes: 60 } } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await rowOf('P301')).toMatchObject({ now: 'rule', issue: 'mode' });
    const g = await openParty();
    expect([g.usage.priced, g.usage.catalog ?? null, g.usage.pricing?.hourPrice]).toEqual([true, null, 20000]);
    expect((await endUsageAfter(ctx, g.usage, 120)).fee?.amount).toBe(40000);
    // 换回用得上的收法：马上照价格表
    await setPrice(PACKAGE, '', party);
    expect(await rowOf('P301')).toBeUndefined();
    expect((await board()).pricePlan?.mode).toBe('package');
  });
});
