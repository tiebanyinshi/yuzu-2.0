// 店主 2027-01-02（JD13）：没进价格表的计时房，开着时后台改了规则页的计费，整段按新价收（算法不改、不拦）。
// 这份拦的是「改价的人不知道」：保存前能查、保存后回包里都要列出此刻还开着、会跟着变的那几间（房号、已开多久），只列这家店的。
// 不能误伤：没改价、没开着的不提醒；照价格表、照价目表「轰趴房」收的不列；结束时收多少与原来一样。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { repricedNotes, type UsageDetail, type UsagePricing, type UsageRepriced, type UsageRules, type UsageRulesSaved } from '../src/shared/usages';
import { addItem, enterWithBill, seqTag } from './desk-kit';
import { api, ok, setup, type TestContext, withOwnerInStore } from './helpers';
import { importSpaces } from './room-kit';
import { ageUsage, endUsageAfter, setupPartyRoom } from './usage-kit';

const PATH = '/api/admin/usage-rules';
let ctx: TestContext;
let tagNo = 0;
let feeItemId = 0;
let sameItemId = 0;
const sid: Record<string, number> = {};
const TYPES = ['轰趴房', '派对房', '娱乐室', '网吧'];

const perHour = (hourPrice: number | null, extra: Partial<UsagePricing> = {}): UsagePricing => ({ feeItemId, minMinutes: 60, stepMinutes: 30, openFeeItemId: null, hourPrice, ...extra });
/** 规则页平时的样子：四种业态都按每小时 300，网吧是台位 */
const usual = () => ({ businessTypes: TYPES, pricing: Object.fromEntries(TYPES.map((t) => [t, perHour(30000)])), leisureTypes: ['网吧'] });
const save = (body: object) => ok<UsageRulesSaved>(api(ctx.app, ctx.owner, 'PUT', PATH, body));
const look = (body: object, who = ctx.owner) => api<UsageRepriced[]>(ctx.app, who, 'POST', `${PATH}/open`, body);
const open = async (space: string, minutes: number, extra: object = {}) => {
  const g = await enterWithBill(ctx, seqTag('W', ++tagNo));
  const u = await ok<UsageDetail>(api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: sid[space], tagCode: g.tagCode, guests: 2, ...extra }));
  if (minutes) await ageUsage(ctx, u.id, minutes);
  return u;
};
const end = (u: UsageDetail) => ok<UsageDetail>(api(ctx.app, ctx.clerk, 'POST', `/api/usages/${u.id}/end`, { clientKey: randomUUID() }));
const brief = (list: UsageRepriced[] | undefined) => (list ?? []).map((r) => [r.businessType, r.spaceCode, r.minutes, r.charged]);

beforeAll(async () => {
  ctx = await setup();
  // P301 在价格表里（只卖套餐，开单记快照）；价目表「轰趴房」另写上 P302（还没进价格表，照那几档收）
  await setupPartyRoom(ctx);
  Object.assign(
    sid,
    await importSpaces(ctx, {
      zones: ['楼层,区域名(中文),区域名(英文),备注', 'L3,合成娱乐区,Sample Fun,合成样例'].join('\r\n'),
      spaces: [
        '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
        'L3,P,P302,轰趴房,20,合成轰趴房二,,合成轰趴房 P302,',
        'L3,X,X301,派对房,12,合成派对房一,,合成派对房 X301,',
        'L3,X,X302,派对房,12,合成派对房二,,合成派对房 X302,',
        'L3,Y,Y301,娱乐室,6,合成娱乐室,,合成娱乐室 Y301,',
        'L3,N,N301,网吧,1,合成机位,,合成机位 N301,',
      ].join('\r\n'),
    }),
  );
  await ctx.sql`UPDATE price_catalog_entries SET room_numbers = ${['P301', 'P302']}, variants = replace(variants::text, '"P301"', '"P301","P302"')::jsonb WHERE kind = 'party_room'`;
  feeItemId = await addItem(ctx, { name: '合成房费', category: '娱乐', price: 30000 });
  sameItemId = await addItem(ctx, { name: '合成房费（另一个部门）', category: '派对房', price: 30000 });
  await save(usual());
});
afterAll(async () => ctx?.close());

describe('提醒怎么写', () => {
  it('会按新价收的与不再收的分开写；给了上限的只写前几间、写明一共几间；没有就不写', () => {
    const of = (spaceCode: string, minutes: number, charged = true): UsageRepriced => ({ usageId: 1, businessType: '派对房', spaceCode, minutes, charged });
    expect(repricedNotes([])).toEqual([]);
    expect(repricedNotes([of('X301', 115), of('X302', 20)])).toEqual(['这几间还开着，会按新价收：派对房 X301（已开 1 小时 55 分）、派对房 X302（已开 20 分）']);
    expect(repricedNotes([of('X301', 115), of('X302', 20, false)])).toEqual([
      '这几间还开着，会按新价收：派对房 X301（已开 1 小时 55 分）',
      '这几间还开着，去掉计费以后不再收房费：派对房 X302（已开 20 分）',
    ]);
    expect(repricedNotes([of('X301', 5), of('X302', 4), of('X303', 3)], 2)).toEqual(['这几间还开着，会按新价收：派对房 X301（已开 5 分）、派对房 X302（已开 4 分）等 3 间']);
  });
});

test('改规则页的计费：列出还开着、会跟着变的那几间', async ({ step }) => {
  await step('没有开着的房：怎么改都不提醒', async () => {
    const next = { ...usual(), pricing: { ...usual().pricing, 派对房: perHour(50000) } };
    expect((await look(next)).body).toEqual([]);
    expect(await save(next)).not.toHaveProperty('repriced');
    expect(await save(usual())).not.toHaveProperty('repriced');
  });

  await step('改了每小时价：保存前查得到、查了不算存；保存后回包也列；只列这种业态开着的，结束照新价收整段', async () => {
    const a = await open('X301', 115);
    const b = await open('X302', 20);
    const other = await open('Y301', 30);
    const next = { ...usual(), pricing: { ...usual().pricing, 派对房: perHour(50000) } };
    const rows = [
      ['派对房', 'X301', 115, true],
      ['派对房', 'X302', 20, true],
    ];
    const before = await ok<UsageRules>(api(ctx.app, ctx.owner, 'GET', PATH));
    expect(brief((await look(next)).body)).toEqual(rows);
    expect(await ok<UsageRules>(api(ctx.app, ctx.owner, 'GET', PATH))).toEqual(before);
    const saved = await save(next);
    expect(brief(saved.repriced)).toEqual(rows);
    expect(saved.pricing['派对房']!.hourPrice).toBe(50000);
    // 算法没动：用了 115 分钟计 120 分钟，照保存以后的每小时 500 收
    expect((await end(a)).fee).toMatchObject({ amount: 100000, chargedMinutes: 120 });
    // 结束了的不再列
    expect(brief((await save(usual())).repriced)).toEqual([['派对房', 'X302', 20, true]]);
    expect((await end(b)).fee).toMatchObject({ amount: 30000 });
    await end(other);
  });

  await step('把某个业态的计费去掉：写明不再收；再加回来又按新价收', async () => {
    const u = await open('Y301', 45);
    const { 娱乐室: _off, ...rest } = usual().pricing;
    expect(brief((await look({ ...usual(), pricing: rest })).body)).toEqual([['娱乐室', 'Y301', 45, false]]);
    expect(brief((await save({ ...usual(), pricing: rest })).repriced)).toEqual([['娱乐室', 'Y301', 45, false]]);
    expect(brief((await save(usual())).repriced)).toEqual([['娱乐室', 'Y301', 45, true]]);
    // 连业态一起去掉，计费跟着没了，一样写明
    expect(brief((await save({ ...usual(), businessTypes: TYPES.filter((t) => t !== '娱乐室'), pricing: rest })).repriced)).toEqual([['娱乐室', 'Y301', 45, false]]);
    expect((await end(u)).fee).toBeNull();
    await save(usual());
  });

  await step('起步、计费单位、开台费也算计费；网咖机位这类台位一样列', async () => {
    const u = await open('N301', 10);
    const openFeeItemId = sameItemId;
    for (const p of [perHour(30000, { minMinutes: 120 }), perHour(30000, { stepMinutes: 60 }), perHour(30000, { openFeeItemId }), perHour(30000, { extraPrice: 5000 }), perHour(12000)]) {
      expect(brief((await look({ ...usual(), pricing: { ...usual().pricing, 网吧: p } })).body)).toEqual([['网吧', 'N301', 10, true]]);
    }
    expect(brief((await save({ ...usual(), pricing: { ...usual().pricing, 网吧: perHour(12000) } })).repriced)).toEqual([['网吧', 'N301', 10, true]]);
    expect((await end(u)).fee).toMatchObject({ amount: 12000 });
    await save(usual());
  });
});

test('不该提醒的不提醒', async ({ step }) => {
  await step('没改价的保存：原样再存、只加业态、换收银项目价没变、不带计费的老页面，都不列', async () => {
    const u = await open('X301', 90);
    const { leisureTypes: _l, ...noTables } = usual();
    for (const body of [
      usual(),
      noTables,
      { businessTypes: [...TYPES, '合成茶室'], pricing: usual().pricing },
      { businessTypes: TYPES },
      // 手填价清空、项目的价正好一样；换一个同价的项目
      { ...usual(), pricing: { ...usual().pricing, 派对房: perHour(null) } },
      { ...usual(), pricing: { ...usual().pricing, 派对房: perHour(30000, { feeItemId: sameItemId }) } },
    ]) {
      expect((await look(body)).body).toEqual([]);
      expect(await save(body)).not.toHaveProperty('repriced');
    }
    await save(usual());
    expect((await end(u)).fee).toMatchObject({ amount: 45000 });
  });

  await step('照价格表开的（有开单快照）、照价目表「轰趴房」那几档收的：改规则页的价收多少不变，不列', async () => {
    sid.P301 = (await ctx.sql<{ id: number }[]>`SELECT id FROM spaces WHERE code = 'P301'`)[0]!.id;
    const table = await open('P301', 60, { tierHours: 4 });
    const legacy = await open('P302', 60);
    expect([!!table.price, !!legacy.price, legacy.catalog?.name]).toEqual([true, false, '轰趴房']);
    const next = { ...usual(), pricing: { ...usual().pricing, 轰趴房: perHour(99000) } };
    expect((await look(next)).body).toEqual([]);
    expect(await save(next)).not.toHaveProperty('repriced');
    expect((await endUsageAfter(ctx, table, 60)).fee).toMatchObject({ amount: 99900 });
    expect((await endUsageAfter(ctx, legacy, 60)).fee).toMatchObject({ amount: 259900 });
    await save(usual());
  });

  await step('查不查得到照保存的权限；填得不对的照保存时一样说', async () => {
    expect((await look(usual(), ctx.clerk)).status).toBe(403);
    expect((await look({ ...usual(), pricing: { 派对房: perHour(30000, { stepMinutes: 25 as 30 }) } })).status).toBe(400);
  });

  await step('按门店分开：别的店开着的房不列', async () => {
    const u = await open('X301', 30);
    const entity = await ok<{ id: number }>(api(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: '合成公司二' }), 201);
    const store = await ok<{ id: number }>(api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'SB', name: '合成二店', entityId: entity.id }), 201);
    await withOwnerInStore(ctx, store.id, async () => {
      await save({ businessTypes: TYPES, pricing: {} });
      const next = { businessTypes: TYPES, pricing: { 派对房: perHour(50000) } };
      expect((await look(next)).body).toEqual([]);
      const saved = await save(next);
      expect(saved.pricing['派对房']!.hourPrice).toBe(50000);
      expect(saved).not.toHaveProperty('repriced');
    });
    expect((await end(u)).fee).toMatchObject({ amount: 30000 });
  });
});
