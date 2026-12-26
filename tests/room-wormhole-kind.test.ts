// 店主 2026-12-15 第 2 批 2d（docs/ROOM_BILLING_1215.md 第 3.1 节、FJ3、FJ21）：房型种类「虫洞」，接上数据库走一遍。
//   · 种类是虫洞的房型管的业态在门店里就是虫洞位（卡片带虫洞、能下虫洞单），不用再写进「房间 → 规则」的「虫洞位的业态」；
//   · 这几样是读规则时从房型带上的，后台存规则时不写进去（停用房型、改了种类就不算了）；
//   · 开单即占用的业态不能放进虫洞房型，虫洞房型管的业态也不能新加进开单即占用；别的业态的房间不能按房号归到虫洞房型；
//   · 虫洞房型的收费只能不收房费；旧设置换算写明虫洞费照旧按规则收。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { FeeConvertPreview } from '../src/shared/room-fee-convert';
import { defaultFeePlan } from '../src/shared/room-fees';
import type { SpaceLedger } from '../src/shared/spaces';
import type { UsageRules } from '../src/shared/usages';
import { api, setup, type TestContext } from './helpers';
import { roomKit, importSpaces } from './room-kit';

let ctx: TestContext;
const { spaceId, board } = roomKit(() => ctx);

const admin = async () => (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
const ledger = async () => (await api<SpaceLedger>(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body;
const card = async (code: string) => (await board()).rooms.find((r) => r.code === code)!;
const rules = async () => (await api<RoomCenterRules>(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body;
const stored = async () => {
  const [row] = await ctx.sql<{ value: RoomCenterRules }[]>`SELECT value FROM settings WHERE key = 'room_center_rules'`;
  return row?.value ?? null;
};
const err = (r: { body: unknown }) => (r.body as { error?: { code: string; message: string } }).error;
const open = (code: string) => api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId[code]}/wormhole`, { clientKey: randomUUID(), tagCode: 'Z999', gender: 'female', expectedFee: 0 });
const saveCategory = (id: number | null, body: Record<string, unknown>) =>
  api<RoomCategoriesAdmin>(ctx.app, ctx.owner, id === null ? 'POST' : 'PUT', id === null ? '/api/admin/room-categories' : `/api/admin/room-categories/${id}`, {
    sortOrder: 9200,
    active: true,
    ...body,
  });

beforeAll(async () => {
  ctx = await setup();
  const zones = ['楼层,区域名(中文),区域名(英文),备注', 'L3,合成三楼,Sample L3,合成样例'].join('\r\n');
  const spaces = [
    '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
    'L3,W,W301,合成胶囊位,1,合成胶囊 W301,,,',
    'L3,W,W302,合成胶囊位,1,合成胶囊 W302,,,',
    'L3,T,T301,合成茶位,2,合成茶位 T301,,,',
  ].join('\r\n');
  await importSpaces(ctx, { zones: zones, spaces: spaces });
  for (const s of (await ledger()).spaces) spaceId[s.code] = s.id;
});

describe('房型种类：虫洞', () => {
  it('种类是虫洞的房型管的业态是虫洞位；不存进规则；停用房型就不算了', async () => {
    // 先是大厅一类：不是虫洞位
    const hall = await saveCategory(null, { name: '合成胶囊', source: 'hall', businessTypes: ['合成胶囊位'] });
    expect(hall.status, JSON.stringify(hall.body)).toBe(200);
    const cat = hall.body.categories.find((c) => c.name === '合成胶囊')!;
    expect((await card('W301')).wormhole).toBeNull();
    expect(err(await open('W301'))?.code).toBe('NOT_WORMHOLE');
    expect((await rules()).wormhole.kindTypes).toEqual([]);

    // 改成虫洞：卡片带虫洞、能下虫洞单（这里没有在店客人，走到核对手牌那一步）
    const made = await saveCategory(cat.id, { name: '合成胶囊', source: 'wormhole', businessTypes: ['合成胶囊位'], version: cat.version });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect((await card('W301')).wormhole).toEqual({ stay: null });
    expect(err(await open('W302'))?.code).toBe('TAG_NOT_IN_STORE');
    const loaded = await rules();
    expect(loaded.wormhole.kindTypes).toEqual(['合成胶囊位']);
    expect(loaded.wormhole.businessTypes).toEqual(['虫洞']);

    // 后台存规则（带着读到的整份）：清单照旧，从房型带上的不写进去
    const saved = await api<RoomCenterRules>(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...loaded, tagCheck: !loaded.tagCheck });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.wormhole.kindTypes).toEqual(['合成胶囊位']);
    expect((await stored())!.wormhole).toEqual({ businessTypes: ['虫洞'], cleanWindows: [], feeItemId: null });

    // 停用这个房型：不再是虫洞位
    const now = (await admin()).categories.find((c) => c.id === cat.id)!;
    const off = await saveCategory(cat.id, { name: '合成胶囊', source: 'wormhole', businessTypes: ['合成胶囊位'], active: false, version: now.version });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect((await rules()).wormhole.kindTypes).toEqual([]);
    expect((await card('W301')).wormhole).toBeNull();
    const back = (await admin()).categories.find((c) => c.id === cat.id)!;
    expect((await saveCategory(cat.id, { name: '合成胶囊', source: 'wormhole', businessTypes: ['合成胶囊位'], version: back.version })).status).toBe(200);
  });

  it('开单即占用的业态不能放进虫洞房型；技师服务类不行；别的业态的房间不能按房号归进来', async () => {
    const usage = await saveCategory(null, { name: '合成虫洞二', source: 'wormhole', businessTypes: ['宠物轰趴房'] });
    expect(usage.status).toBe(409);
    expect(err(usage)).toMatchObject({ code: 'CATEGORY_TYPE_IS_USAGE' });
    expect(err(usage)!.message).toContain('「宠物轰趴房」在「开单即占用」的业态里');
    const tech = await saveCategory(null, { name: '合成虫洞二', source: 'wormhole', businessTypes: ['合成足疗位', '足浴'] });
    expect(tech.status).toBe(422);
    expect(err(tech)!.message).toContain('「足浴」是技师服务类的业态');

    // 反过来：虫洞房型管的业态不能新加进开单即占用
    const usageRules = (await api<UsageRules>(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body;
    const timed = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', { businessTypes: [...usageRules.businessTypes, '合成胶囊位'] });
    expect(timed.status).toBe(409);
    expect(err(timed)).toMatchObject({ code: 'USAGE_TYPE_IS_WORMHOLE', message: '「合成胶囊位」在虫洞房型「合成胶囊」里，是虫洞位；要按开房计时开，先在「房间 → 房型与房价」把它从这个房型里去掉' });
    expect((await api<UsageRules>(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body.businessTypes).toEqual(usageRules.businessTypes);

    const cat = (await admin()).categories.find((c) => c.name === '合成胶囊')!;
    const version = (await ledger()).spaces.find((s) => s.code === 'T301')!.version;
    const assign = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/spaces/${spaceId.T301}/category`, { categoryId: cat.id, version });
    expect(assign.status).toBe(422);
    expect(err(assign)!.message).toBe('T301 是「合成茶位」，不是虫洞位：要归到「合成胶囊」，先把「合成茶位」加进这个房型管的业态');
    expect((await ledger()).spaces.find((s) => s.code === 'T301')!.version).toBe(version);
  });

  it('收费只能不收房费；换算写明虫洞费照旧按规则收', async () => {
    const cat = (await admin()).categories.find((c) => c.name === '合成胶囊')!;
    const hourly = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${cat.id}/fee-plan`, { ...defaultFeePlan('service'), mode: 'hourly', hourPrice: 3800, minHours: 1 });
    expect(hourly.status).toBe(422);
    expect(err(hourly)!.message).toBe('这类房间的收费只能选「不收房费」');

    const fee = ((await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '合成虫洞费', category: '虫洞', price: 3800 })).body.items as { id: number; name: string }[]).find(
      (i) => i.name === '合成虫洞费',
    )!.id;
    const cur = await rules();
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { wormhole: { ...cur.wormhole, feeItemId: fee } })).status).toBe(200);
    const preview = (await api<FeeConvertPreview>(ctx.app, ctx.owner, 'GET', '/api/admin/room-fee-plans/convert')).body;
    expect(preview.rows.find((r) => r.name === '合成胶囊')).toMatchObject({
      source: 'wormhole',
      result: {
        status: 'diff',
        plan: { mode: 'none' },
        olds: ['虫洞费「合成虫洞费」每次 ¥38：W301、W302'],
        notes: ['虫洞费「合成虫洞费」每次 ¥38 照旧在「房间 → 规则」里收，房型上写不收房费'],
      },
    });
    const none = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${cat.id}/fee-plan`, defaultFeePlan('wormhole'));
    expect(none.status, JSON.stringify(none.body)).toBe(200);
  });
});
