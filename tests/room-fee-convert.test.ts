// 店主 2026-12-15 第 2 批 2c（docs/ROOM_BILLING_1215.md 第 8 节、FJ47）：旧设置换算成房型收费，接上数据库走一遍。
//   · 预览照结账时实际用的那一处读：价目表「房间价格」先于按业态的房费、价目表「轰趴房」的档先于开单即占用的计费、客房按房间挂的客房房型；
//   · 一次写几个房型：同一个事务，带每个房型看到的版本号；有一个刚被改过、收费方式不合这一类、房型不在，整批都不写；
//   · 只有能管房型的岗位能看、能写；每个写了的房型记一条操作记录，后面写「旧设置换算」。
// 全部是合成数据。

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { FeeConvertPreview, FeeConvertRow } from '../src/shared/room-fee-convert';
import type { RoomFeePlan } from '../src/shared/room-fees';
import { api, setup, type TestContext } from './helpers';
import { importSpaces } from './room-kit';

let ctx: TestContext;

const preview = async (cookie = ctx.owner) => api<FeeConvertPreview>(ctx.app, cookie, 'GET', '/api/admin/room-fee-plans/convert');
const rowOf = (p: FeeConvertPreview, name: string) => p.rows.find((r) => r.name === name)!;
const itemOf = (r: FeeConvertRow) => ({ categoryId: r.categoryId, ...(r.version === null ? {} : { version: r.version }), ...r.result.plan! });
const saveAll = (items: unknown[], cookie = ctx.owner) => api<RoomCategoriesAdmin>(ctx.app, cookie, 'PUT', '/api/admin/room-fee-plans', { note: '旧设置换算', items });
const code = (r: { body: unknown }) => (r.body as { error?: { code: string; message: string } }).error;
const plans = async () => (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body.feePlans;

beforeAll(async () => {
  ctx = await setup();
  const zones = ['楼层,区域名(中文),区域名(英文),备注', 'L3,合成三楼,Sample L3,合成样例'].join('\r\n');
  const spaces = [
    '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
    'L3,F,F301,足浴,2,合成足浴 F301,,,',
    'L3,F,F302,足浴,2,合成足浴 F302,,,',
    'L3,A,A301,按摩,1,合成按摩 A301,,,',
    'L3,P,P301,派对房,12,合成派对房 P301,,,',
    'L3,P,P303,宠物轰趴房,6,合成宠物轰趴房 P303,,,',
  ].join('\r\n');
  await importSpaces(ctx, { zones: zones, spaces: spaces });
  const item = async (name: string, price: number) => {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name, category: '包房', price });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return (r.body.items as { id: number; name: string }[]).find((i) => i.name === name)!.id;
  };
  const footFee = await item('合成足浴房费', 9900);
  const massageFee = await item('合成按摩房费', 6000);
  const playFee = await item('合成宠物轰趴房费', 6800);
  const openFee = await item('合成开台费', 2000);
  // 房态中心规则：足浴、按摩按业态收房费（足浴另在价目表里有价，价目表先算）；「按导入的房间价格」开着、宽限 10 分钟
  const cur = (await api<RoomCenterRules>(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body;
  const rules = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', {
    ...cur,
    roomPrice: { enabled: true, graceMinutes: 10 },
    roomFees: [
      { businessType: '足浴', enabled: true, feeItemId: footFee, minMinutes: 120, stepMinutes: 60, capCents: 0 },
      { businessType: '按摩', enabled: true, feeItemId: massageFee, minMinutes: 60, stepMinutes: 30, capCents: 60000 },
    ],
  });
  expect(rules.status, JSON.stringify(rules.body)).toBe(200);
  // 开单即占用：宠物轰趴房按业态每小时 ¥68、起步 2 小时，另收开台费；派对房在价目表「轰趴房」里有档
  const usage = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', {
    businessTypes: ['派对房', '宠物轰趴房', '娱乐室'],
    pricing: { 宠物轰趴房: { feeItemId: playFee, minMinutes: 120, stepMinutes: 60, openFeeItemId: openFee } },
  });
  expect(usage.status, JSON.stringify(usage.body)).toBe(200);
  const [set] = await ctx.sql<{ id: number }[]>`
    INSERT INTO price_catalog_sets (status, title, created_by, activated_by, activated_at) VALUES ('active', '合成价目表', ${ctx.ownerId}, ${ctx.ownerId}, now()) RETURNING id`;
  await ctx.sql`
    INSERT INTO price_catalog_entries (set_id, sheet, kind, name, price_mode, price_cents, duration_minutes, extra_price_cents, extra_minutes, room_numbers, sort_order)
    VALUES (${set!.id}, 'room', 'room_type', '足浴房', 'single', 17600, 120, 8800, 60, ${ctx.sql.array(['F301'])}, 1)`;
  const variants = [
    { label: '70平 12小时', minutes: 720, priceCents: 159900, unit: '', roomNumbers: ['P301'], seats: 12 },
    { label: '70平 6小时', minutes: 360, priceCents: 99900, unit: '', roomNumbers: ['P301'], seats: 12 },
  ];
  await ctx.sql`
    INSERT INTO price_catalog_entries (set_id, sheet, kind, name, price_mode, price_cents, duration_minutes, room_numbers, variants, sort_order)
    VALUES (${set!.id}, 'room', 'party_room', '轰趴房', 'single', 99900, 360, ${ctx.sql.array(['P301'])}, ${ctx.sql.json(variants)}, 2)`;
  // 客房：只有一个客房房型，客房都归它；全天房 ¥599、钟点房 3 小时 ¥399
  await ctx.sql`UPDATE rooms SET active = false`;
  const [day] = await ctx.sql<{ id: number }[]>`INSERT INTO room_types (name, kind, price) VALUES ('合成大床房', 'daily', 59900) RETURNING id`;
  const [hour] = await ctx.sql<{ id: number }[]>`INSERT INTO room_types (name, kind, price, block_minutes) VALUES ('合成钟点房', 'hourly', 39900, 180) RETURNING id`;
  await ctx.sql`INSERT INTO rooms (room_no, floor, room_type_id) VALUES ('R901', '9', ${day!.id}), ('R902', '9', ${day!.id}), ('R903', '9', ${hour!.id})`;
});
afterAll(async () => ctx?.close());

describe('旧设置换算成房型收费', () => {
  it('预览照结账实际用的那一处读，按房型换；只有能管房型的岗位能看', async () => {
    expect((await preview(ctx.clerk)).status).toBe(403);
    const r = await preview();
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const p = r.body;
    expect(p).toMatchObject({ catalogOn: true, graceMinutes: 10, notes: [] });
    // 足浴房：F301 写在价目表里，F302 按房型名对上同一行（价目表先于按业态的 ¥99）
    expect(rowOf(p, '足浴房').result).toMatchObject({ status: 'ok', plan: { mode: 'hourly', hourPrice: 8800, minHours: 2, graceMinutes: 10 }, notes: [] });
    expect(rowOf(p, '足浴房').result.olds).toEqual(['价目表「足浴房」¥176 / 2 小时起，超时 ¥88 / 1 小时（从开房起算）：F301、F302']);
    // 按摩房：按业态 ¥60 / 小时，30 分钟一段、起步 1 小时、封顶 ¥600
    expect(rowOf(p, '按摩房').result).toMatchObject({ status: 'diff', plan: { mode: 'hourly', hourPrice: 6000, minHours: 1 } });
    expect(rowOf(p, '按摩房').result.notes).toEqual(['原来每 30 分钟一段，换成按整小时算（FJ8）', '原来封顶 ¥600，换过来不封顶；要封顶请加一档套餐、勾「满额自动转」']);
    expect(rowOf(p, '派对房').result).toMatchObject({
      status: 'ok',
      plan: {
        mode: 'package',
        packages: [
          { hours: 6, price: 99900 },
          { hours: 12, price: 159900 },
        ],
      },
    });
    expect(rowOf(p, '宠物轰趴房').result).toMatchObject({ status: 'diff', plan: { mode: 'hourly', hourPrice: 6800, minHours: 2 } });
    expect(rowOf(p, '宠物轰趴房').result.notes).toEqual(['原来另收开台费 ¥20，收费方案里还没有开台费这一项（第 3 批随计费加上）']);
    expect(rowOf(p, '客房').result).toMatchObject({ status: 'ok', plan: { mode: 'hotel', nightPrice: 59900, graceMinutes: 15, packages: [{ hours: 3, price: 39900 }] } });
    expect(rowOf(p, '客房').result.olds).toEqual(['客房房型「合成大床房」：全天房每晚 ¥599：R901、R902', '客房房型「合成钟点房」：钟点房 3 小时 ¥399：R903']);
    expect(rowOf(p, 'SPA 房').result).toMatchObject({ status: 'none', plan: null, notes: ['这个房型还没有房间，旧设置里找不到它的价'] });
  });

  it('勾选的一次写进去，带版本号、留痕；再看是「跟现在一样」', async () => {
    const p = (await preview()).body;
    const picked = ['足浴房', '派对房', '客房', '宠物轰趴房'].map((n) => rowOf(p, n));
    expect((await saveAll(picked.map(itemOf), ctx.clerk)).status).toBe(403);
    const r = await saveAll(picked.map(itemOf));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    for (const row of picked) expect(r.body.feePlans.find((x) => x.categoryId === row.categoryId)).toMatchObject({ ...row.result.plan, version: 1 });
    const audit = await ctx.sql<{ summary: string }[]>`
      SELECT detail->>'summary' AS summary FROM audit_logs WHERE action = 'room_fee_plan' ORDER BY id`;
    expect(audit.map((a) => a.summary)).toEqual(
      expect.arrayContaining(['房型「足浴房」收费：按小时 ¥88，起开 2 小时，不封顶（旧设置换算）', '房型「客房」收费：过夜 ¥599；钟点 3 小时 ¥399（旧设置换算）']),
    );
    expect(audit).toHaveLength(4);
    const again = (await preview()).body;
    for (const n of ['足浴房', '派对房', '客房', '宠物轰趴房']) expect(rowOf(again, n)).toMatchObject({ version: 1, result: { status: 'same' } });
    expect(rowOf(again, '按摩房')).toMatchObject({ version: null, result: { status: 'diff' } });
  });

  it('有一个刚被改过、收费方式不合、房型不在、同一个选两次：整批都不写', async () => {
    const p = (await preview()).body;
    const massage = itemOf(rowOf(p, '按摩房'));
    const foot = rowOf(p, '足浴房');
    const before = await plans();
    // 足浴房看到的是没设过（不带版本号）：当成别人刚设过
    const stale = await saveAll([massage, { ...itemOf(foot), version: undefined }]);
    expect([stale.status, code(stale)?.code]).toEqual([409, 'FEE_PLAN_STALE']);
    expect(code(stale)?.message).toContain('足浴房');
    const hall = rowOf(p, '休息大厅');
    const wrong = await saveAll([massage, { ...(foot.result.plan as RoomFeePlan), categoryId: hall.categoryId }]);
    expect([wrong.status, code(wrong)?.code]).toEqual([422, 'FEE_PLAN_INVALID']);
    expect(code(wrong)?.message).toContain('房型「休息大厅」');
    expect((await saveAll([massage, massage])).status).toBe(422);
    expect((await saveAll([massage, { ...massage, categoryId: 999999 }])).status).toBe(404);
    expect(await plans()).toEqual(before);
    // 照看到的写：按摩房这一份单独写得进
    const ok = await saveAll([massage]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.feePlans.find((x) => x.categoryId === massage.categoryId)).toMatchObject({ hourPrice: 6000, minHours: 1, version: 1 });
  });

  // 拦的缺陷：开单即占用的计费设了套餐（第 3 批 3d-4，满额转），换算只看按小时那几项，照「每小时 ¥68」写进房型，套餐丢了、多收钱
  it('开单即占用设了套餐的：换不过去，照原样标出来', async () => {
    const cur = (await api<{ pricing: Record<string, object> }>(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body;
    const play = cur.pricing['宠物轰趴房']!;
    const put = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', {
      ...cur,
      pricing: { ...cur.pricing, 宠物轰趴房: { ...play, packages: [{ hours: 3, price: 15000 }] } },
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const row = rowOf((await preview()).body, '宠物轰趴房');
    expect(row.result).toMatchObject({ status: 'none', plan: null, notes: ['开单即占用「宠物轰趴房」设了套餐，旧设置换算不带套餐，请在房型收费里照着设'] });
  });
});
