// 房间价格表 5d-1（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 2、3 节，迁移 1000）：价格表的库与接口走一遍。
//   · 组头（房间类型）新建、改、带版本号，板块与房态页签带到组里的房型；重名、有行的组不能删；
//   · 一行新建（更多设置照组里第一行带）、改（两个版本号）、收法按 @shared/room-price-plan 核对；一起改整批要么都写、要么都不写；
//   · 改动记录与改回去（之后又被改过的拒绝）；
//   · 不动钱：价格表建的收费方案旧的 mode 为空，旧的收费方案接口（旧计费读的那一份）看不到它；旧的保存照旧能设、不冲掉新收法；
//   · 权限照现在：前台岗位改不了。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { RoomCellPlan, RoomPriceChangeView, RoomPriceTableView } from '../src/shared/room-groups';
import { api, setup, type TestContext, errCode as code } from './helpers';

let ctx: TestContext;

const table = async () => (await api<RoomPriceTableView>(ctx.app, ctx.owner, 'GET', '/api/admin/room-price-table')).body;
const more = { openAsk: 'ask', freeForService: true, corkage: false, capacityBlock: false, orderOutlets: null, revenueItem: '' } as const;
const head = { department: 'kangmei', dispatchTechnician: true, businessType: '', boardTab: '', productCategoryCode: '' } as const;
const rowOf = (t: RoomPriceTableView, name: string) => [...t.groups.flatMap((g) => g.rows), ...t.ungrouped].find((r) => r.name === name)!;
const massage = { mode: 'massage', freeMinutes: 30, hourPrice: 8800, overnightPrice: 49900 } as const;

beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx?.close());

describe('房间价格表', () => {
  let groupId = 0;
  let rowId = 0;

  it('组头：新建、改带版本号、重名拒绝；前台岗位改不了', async () => {
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/admin/room-price-table')).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/admin/room-price-table/groups', { name: '按摩房', ...head })).status).toBe(403);
    const made = await api<{ id: number; table: RoomPriceTableView }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/groups', { name: '按摩房', ...head });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    groupId = made.body.id;
    const g = made.body.table.groups.find((x) => x.id === groupId)!;
    expect(g).toMatchObject({ name: '按摩房', department: 'kangmei', dispatchTechnician: true, version: 1, defaultProductCategoryCode: 'FX-01', rows: [] });
    // 旧的房型（升级前建的）都还没归组
    expect(made.body.table.ungrouped.length).toBeGreaterThan(0);

    const dup = await api(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/groups', { name: ' 按摩房 ', ...head });
    expect([dup.status, code(dup)]).toEqual([409, 'ROOM_GROUP_DUPLICATE']);
    const bad = await api(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/groups', { name: '台球', ...head, productCategoryCode: 'CP-01' });
    expect([bad.status, code(bad)]).toEqual([422, 'ROOM_GROUP_INVALID']);
    const stale = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/groups/${groupId}`, { name: '按摩房', ...head, version: 9 });
    expect([stale.status, code(stale)]).toEqual([409, 'ROOM_GROUP_STALE']);
  });

  it('新建一行：收法照 5a 核对；旧计费看不到价格表建的收费方案', async () => {
    const wrong = await api(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/rows', {
      groupId,
      name: '中式按摩房',
      capacity: 2,
      remark: '',
      plan: { mode: 'massage', hourPrice: 50000, overnightPrice: 49900 },
    });
    expect([wrong.status, code(wrong)]).toEqual([422, 'ROOM_PRICE_PLAN_INVALID']);

    const made = await api<{ id: number; table: RoomPriceTableView }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/rows', {
      groupId,
      name: '中式按摩房 · 双人',
      capacity: 2,
      remark: '0点后开始卖过夜',
      plan: massage,
      more: { ...more, corkage: true, revenueItem: '按摩类房' },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    rowId = made.body.id;
    const row = rowOf(made.body.table, '中式按摩房 · 双人');
    expect(row).toMatchObject({ groupId, capacity: 2, source: 'service', remark: '0点后开始卖过夜', planVersion: 1, legacyText: null });
    expect(row.plan).toMatchObject({ mode: 'massage', freeMinutes: 30, hourPrice: 8800, overnightPrice: 49900, tiers: [] });
    expect(row.more).toMatchObject({ corkage: true, revenueItem: '按摩类房' });

    // 旧计费读的那一份（后台房型接口的 feePlans）没有这一行：价格表的新收法这一批不收钱
    const admin = (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
    expect(admin.feePlans.find((p) => p.categoryId === rowId)).toBeUndefined();
    // 房型带上组头的房态页签与板块
    expect(admin.categories.find((c) => c.id === rowId)).toMatchObject({ groupName: '按摩房', department: 'kangmei' });

    // 第二行没给更多设置：照组里第一行带
    const second = await api<{ id: number; table: RoomPriceTableView }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/rows', {
      groupId,
      name: '中式按摩房 · 单人',
      capacity: 1,
      remark: '',
      plan: massage,
    });
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    expect(rowOf(second.body.table, '中式按摩房 · 单人').more).toMatchObject({ corkage: true, revenueItem: '按摩类房' });
  });

  it('改一行要带两个版本号；旧的保存照旧能设、不冲掉新收法', async () => {
    const t = await table();
    const row = rowOf(t, '中式按摩房 · 双人');
    const body = { name: row.name, capacity: 3, remark: row.remark, plan: { ...massage, hourPrice: 9800 }, more: row.more, groupId, version: row.version, planVersion: row.planVersion };
    const stale = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/rows/${rowId}`, { ...body, planVersion: 99 });
    expect([stale.status, code(stale)]).toEqual([409, 'ROOM_PRICE_ROW_STALE']);
    const ok = await api<RoomPriceTableView>(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/rows/${rowId}`, body);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const after = rowOf(ok.body, '中式按摩房 · 双人');
    expect(after).toMatchObject({ capacity: 3, planVersion: 2 });
    expect(after.plan?.hourPrice).toBe(9800);
    // 同样的再提一遍：版本号变了，挡住
    const again = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/rows/${rowId}`, body);
    expect([again.status, code(again)]).toEqual([409, 'ROOM_PRICE_ROW_STALE']);

    // 旧的「改收费」（第 2 批）对价格表建的行当作第一次设：不带版本号能存，新收法原样留着
    const legacy = await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${rowId}/fee-plan`, {
      mode: 'none',
      hourPrice: null,
      minHours: 0,
      graceMinutes: 10,
      autoPackage: false,
      nightPrice: null,
      packages: [],
      openAsk: 'ask',
      freeForService: true,
      corkage: true,
      capacityBlock: false,
    });
    expect(legacy.status, JSON.stringify(legacy.body)).toBe(200);
    expect(legacy.body.feePlans.find((p) => p.categoryId === rowId)?.mode).toBe('none');
    const t2 = rowOf(await table(), '中式按摩房 · 双人');
    expect(t2.plan?.hourPrice).toBe(9800);
    expect(t2.legacyText).toBeTruthy();
  });

  it('一起改：有一行不对整批不写', async () => {
    const t = await table();
    const rows = t.groups.find((g) => g.id === groupId)!.rows.map((r) => ({ categoryId: r.categoryId, version: r.version, planVersion: r.planVersion }));
    const bad = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-price-table/batch', {
      column: 'plan',
      plan: { mode: 'hourly', hourPrice: 8800, startPrice: 18800, startHours: 2 },
      rows: rows.map((r, i) => (i === 0 ? { ...r, version: 99 } : r)),
    });
    expect([bad.status, code(bad)]).toEqual([409, 'ROOM_PRICE_ROW_STALE']);
    expect(rowOf(await table(), '中式按摩房 · 单人').plan?.mode).toBe('massage');

    const ok = await api<{ changed: number; table: RoomPriceTableView }>(ctx.app, ctx.owner, 'PUT', '/api/admin/room-price-table/batch', {
      column: 'more',
      more: { capacityBlock: true },
      rows,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.changed).toBe(2);
    expect(ok.body.table.groups.find((g) => g.id === groupId)!.rows.every((r) => r.more.capacityBlock && r.more.corkage)).toBe(true);
  });

  it('改动记录与改回去；之后又被改过的不能改回去', async () => {
    const changes = (await api<RoomPriceChangeView[]>(ctx.app, ctx.owner, 'GET', `/api/admin/room-price-table/changes?categoryId=${rowId}`)).body;
    expect(changes.map((c) => c.action)).toEqual(['batch', 'edit', 'create']);
    const edit = changes.find((c) => c.action === 'edit')!;
    expect(edit.fields).toEqual(expect.arrayContaining(['人数', '收费']));
    expect(edit.before).toMatchObject({ 人数: 2 });
    expect(edit.after).toMatchObject({ 人数: 3 });

    // 改回 batch 那一条（超人数拦住）：现在还是那一次改成的样子，能改回
    const batch = changes.find((c) => c.action === 'batch')!;
    const back = await api<RoomPriceTableView>(ctx.app, ctx.owner, 'POST', `/api/admin/room-price-table/changes/${batch.id}/revert`);
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(rowOf(back.body, '中式按摩房 · 双人').more.capacityBlock).toBe(false);
    const twice = await api(ctx.app, ctx.owner, 'POST', `/api/admin/room-price-table/changes/${batch.id}/revert`);
    expect([twice.status, code(twice)]).toEqual([409, 'ROOM_PRICE_REVERTED']);

    // 再改人数，然后想改回 edit 那一条：人数之后又被改过，拒绝
    const row = rowOf(await table(), '中式按摩房 · 双人');
    await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/rows/${rowId}`, {
      name: row.name,
      capacity: 4,
      remark: row.remark,
      plan: row.plan,
      more: row.more,
      groupId,
      version: row.version,
      planVersion: row.planVersion,
    });
    const blocked = await api(ctx.app, ctx.owner, 'POST', `/api/admin/room-price-table/changes/${edit.id}/revert`);
    expect([blocked.status, code(blocked)]).toEqual([409, 'ROOM_PRICE_REVERT_STALE']);
    const log = (await api<RoomPriceChangeView[]>(ctx.app, ctx.owner, 'GET', `/api/admin/room-price-table/changes?categoryId=${rowId}`)).body;
    expect(log.find((c) => c.id === batch.id)?.reverted).toBe(true);
  });

  it('改组头：房态页签、板块带到组里的房型；组里有行不能删，空组能删', async () => {
    const g = (await table()).groups.find((x) => x.id === groupId)!;
    const ok = await api<RoomPriceTableView>(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/groups/${groupId}`, {
      ...head,
      name: '按摩房',
      boardTab: '按摩区',
      department: 'leisure',
      version: g.version,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const admin = (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
    expect(admin.categories.find((c) => c.id === rowId)).toMatchObject({ groupName: '按摩区', department: 'leisure' });

    const g2 = ok.body.groups.find((x) => x.id === groupId)!;
    const busy = await api(ctx.app, ctx.owner, 'POST', `/api/admin/room-price-table/groups/${groupId}/delete`, { version: g2.version });
    expect([busy.status, code(busy)]).toEqual([409, 'ROOM_GROUP_NOT_EMPTY']);
    const empty = await api<{ id: number; table: RoomPriceTableView }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/groups', { name: '休息大厅', ...head, department: null });
    const gone = await api<RoomPriceTableView>(ctx.app, ctx.owner, 'POST', `/api/admin/room-price-table/groups/${empty.body.id}/delete`, { version: 1 });
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    expect(gone.body.groups.some((x) => x.name === '休息大厅')).toBe(false);
  });
});

describe('房号格子与单间设置（5d-2）', () => {
  let gid = 0;
  let footId = 0;
  let massageId = 0;
  let floor = 0;
  const preview = (id: number, rooms: string, extra: object = {}) => api<RoomCellPlan>(ctx.app, ctx.owner, 'POST', `/api/admin/room-price-table/rows/${id}/rooms/preview`, { rooms, ...extra });
  const apply = async (id: number, rooms: string, extra: object = {}) => {
    const p = (await preview(id, rooms, extra)).body;
    return api<{ plan: RoomCellPlan; table: RoomPriceTableView }>(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/rows/${id}/rooms`, {
      rooms,
      ...extra,
      version: p.version,
      expect: { create: p.create, restore: p.restore, move: p.move.map((m) => m.code), disable: p.disable },
    });
  };

  beforeAll(async () => {
    const [f] = await ctx.sql<{ id: number }[]>`INSERT INTO floors (code, name) VALUES ('L7', '合成七楼') RETURNING id`;
    floor = Number(f!.id);
    const g = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/groups', { name: '足浴包房', ...head, dispatchTechnician: false, businessType: '足浴' });
    gid = g.body.id;
    const hourly = { mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800, capPrice: 79900, capHours: 12 };
    footId = (await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/rows', { groupId: gid, name: '足浴包房 · 双人', capacity: 2, remark: '', plan: hourly })).body.id;
    massageId = (await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/rows', { groupId: gid, name: '足浴包房 · 四人', capacity: 4, remark: '', plan: hourly })).body.id;
  });

  it('新建：这一行还没有房的要选楼层；区间照写的展开（确认框里列出每一间）', async () => {
    const noFloor = (await preview(footId, 'F301–F303、F305')).body;
    expect(noFloor.blocked.map((b) => b.reason).join()).toMatch(/选放在哪一层/);
    const r = await apply(footId, 'F301–F303、F305', { floorId: floor });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.plan.create).toEqual(['F301', 'F302', 'F303', 'F305']);
    const row = r.body.table.groups.flatMap((g) => g.rows).find((x) => x.categoryId === footId)!;
    expect(row.rooms.map((x) => x.code).sort()).toEqual(['F301', 'F302', 'F303', 'F305']);
    expect(row.rooms[0]).toMatchObject({ floorId: floor, capacity: 2, inUse: false });
    const [s] = await ctx.sql<{ businessType: string }[]>`SELECT business_type FROM spaces WHERE code = 'F301'`;
    expect(s!.businessType).toBe('足浴');
  });

  it('移过来、停用；确认时跟预览对不上拒绝；有人在用的不能停', async () => {
    // 从「双人」移 F305 到「四人」，新的放在这一行默认（不用再选楼层，跟这一行别的房间一样——这一行还没有房，所以要选）
    const moved = await apply(massageId, 'F305、F306', { floorId: floor });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.plan.move).toEqual([{ code: 'F305', from: '足浴包房 · 双人' }]);
    expect(moved.body.plan.create).toEqual(['F306']);

    // 预览以后有人动了：确认拒绝
    const p = (await preview(footId, 'F301、F302')).body;
    expect(p.disable).toEqual(['F303']);
    await apply(massageId, 'F303、F305、F306');
    const stale = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/rows/${footId}/rooms`, {
      rooms: 'F301、F302',
      version: p.version,
      expect: { create: p.create, restore: p.restore, move: p.move.map((m) => m.code), disable: p.disable },
    });
    expect([stale.status, code(stale)]).toEqual([409, 'ROOM_CELL_CHANGED']);

    // F301 有人在用：不能停
    await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'R', from: 1, to: 2, width: 3, zone: 'female' });
    const v = await api<{ visits: { id: number }[] }>(ctx.app, ctx.owner, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'R001', zone: 'female' }] });
    expect(v.status, JSON.stringify(v.body)).toBe(201);
    const [f301] = await ctx.sql<{ id: number }[]>`SELECT id FROM spaces WHERE code = 'F301'`;
    await ctx.sql`
      INSERT INTO wormhole_stays (space_id, visit_id, gender, open_key, opened_at, opened_by)
      VALUES (${f301!.id}, ${v.body.visits[0]!.id}, 'female', ${randomUUID()}, now(), ${ctx.ownerId})`;
    const busy = (await preview(footId, 'F302')).body;
    expect(busy.blocked).toEqual([{ code: 'F301', reason: 'F301 有人在用，不能停用' }]);
    const blocked = await apply(footId, 'F302');
    expect([blocked.status, code(blocked)]).toEqual([409, 'ROOM_CELL_BLOCKED']);
    const row = (await table()).groups.flatMap((g) => g.rows).find((x) => x.categoryId === footId)!;
    expect(row.rooms.find((x) => x.code === 'F301')?.inUse).toBe(true);
  });

  it('停用的同一房号写回来按原来那间恢复；改动记录写房号', async () => {
    const off = await apply(massageId, 'F305、F306');
    expect(off.body.plan.disable).toEqual(['F303']);
    const back = await apply(footId, 'F301、F302、F303');
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.plan.restore).toEqual(['F303']);
    const log = (await api<RoomPriceChangeView[]>(ctx.app, ctx.owner, 'GET', `/api/admin/room-price-table/changes?categoryId=${footId}`)).body;
    expect(log[0]).toMatchObject({ fields: ['房号'], note: '恢复 F303' });
  });

  it('单间设置：显示名、几人间、点单开关；带版本号', async () => {
    const room = (await table()).groups
      .flatMap((g) => g.rows)
      .find((x) => x.categoryId === footId)!
      .rooms.find((x) => x.code === 'F302')!;
    const body = { displayName: '情侣足浴 F302', capacity: 2, floorId: floor, zoneId: null, orderOutlets: ['water'], version: room.version };
    expect((await api(ctx.app, ctx.clerk, 'PUT', `/api/admin/room-price-table/spaces/${room.spaceId}`, body)).status).toBe(403);
    const ok = await api<RoomPriceTableView>(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/spaces/${room.spaceId}`, body);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const after = ok.body.groups
      .flatMap((g) => g.rows)
      .flatMap((r) => r.rooms)
      .find((x) => x.code === 'F302')!;
    expect(after).toMatchObject({ displayName: '情侣足浴 F302', orderOutlets: ['water'], version: room.version + 1 });
    const stale = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/spaces/${room.spaceId}`, body);
    expect([stale.status, code(stale)]).toEqual([409, 'SPACE_STALE']);
  });
});

describe('台位行（娱乐区的台球、斯诺克）', () => {
  it('台位房态页不归房型，价格表上照直接指定的归到这一行；再改房号照旧对得上', async () => {
    await ctx.sql`
      INSERT INTO settings (key, value) VALUES ('usage_rules', ${ctx.sql.json({ businessTypes: ['台球'], leisureTypes: ['台球'] })})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    const [f] = await ctx.sql<{ id: number }[]>`INSERT INTO floors (code, name) VALUES ('L5', '合成五楼') RETURNING id`;
    const g = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/groups', {
      name: '娱乐区',
      ...head,
      department: 'leisure',
      dispatchTechnician: false,
      businessType: '台球',
    });
    const row = (
      await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/rows', {
        groupId: g.body.id,
        name: '台球',
        capacity: 1,
        remark: '',
        plan: { mode: 'hourly', startPrice: 2900, startHours: 1, hourPrice: 2900 },
      })
    ).body.id;
    const cell = async (rooms: string) => {
      const p = (await api<RoomCellPlan>(ctx.app, ctx.owner, 'POST', `/api/admin/room-price-table/rows/${row}/rooms/preview`, { rooms, floorId: Number(f!.id) })).body;
      return {
        p,
        r: await api<{ table: RoomPriceTableView }>(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/rows/${row}/rooms`, {
          rooms,
          floorId: Number(f!.id),
          version: p.version,
          expect: { create: p.create, restore: p.restore, move: p.move.map((m) => m.code), disable: p.disable },
        }),
      };
    };
    const first = await cell('TQ01、TQ02');
    expect(first.r.status, JSON.stringify(first.r.body)).toBe(200);
    const mine = first.r.body.table.groups.flatMap((x) => x.rows).find((x) => x.categoryId === row)!;
    expect(mine.rooms.map((x) => x.code)).toEqual(['TQ01', 'TQ02']);
    // 房态页上照旧不当房间：后台房型接口里这两间不归房型
    const admin = (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
    expect(admin.spaces.filter((s) => ['TQ01', 'TQ02'].includes(s.code)).map((s) => [s.table, s.categoryId])).toEqual([
      [true, null],
      [true, null],
    ]);
    const again = (await api<RoomCellPlan>(ctx.app, ctx.owner, 'POST', `/api/admin/room-price-table/rows/${row}/rooms/preview`, { rooms: 'TQ01、TQ02、TQ03' })).body;
    expect([again.keep, again.move, again.create]).toEqual([['TQ01', 'TQ02'], [], ['TQ03']]);
  });
});

describe('业态跟着房间类型、项目与房间跟着那一列（5d-4，JG9、JG16）', () => {
  it('改组头的业态：组里的房跟着改；有人在用的整笔拒绝；新加的行抄组里第一行的能做项目', async () => {
    const [f] = await ctx.sql<{ id: number }[]>`INSERT INTO floors (code, name) VALUES ('L6', '合成六楼') RETURNING id`;
    const g = await api<{ id: number; table: RoomPriceTableView }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/groups', { name: '泰式房', ...head, businessType: '泰式' });
    const gid = g.body.id;
    const plan = { mode: 'massage', freeMinutes: 30, hourPrice: 8800 };
    const r1 = (await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/rows', { groupId: gid, name: '泰式房 · 单人', capacity: 1, remark: '', plan })).body.id;
    const cell = async (id: number, rooms: string) => {
      const p = (await api<RoomCellPlan>(ctx.app, ctx.owner, 'POST', `/api/admin/room-price-table/rows/${id}/rooms/preview`, { rooms, floorId: Number(f!.id) })).body;
      return api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/rows/${id}/rooms`, {
        rooms,
        floorId: Number(f!.id),
        version: p.version,
        expect: { create: p.create, restore: p.restore, move: p.move.map((m) => m.code), disable: p.disable },
      });
    };
    expect((await cell(r1, 'T601、T602')).status).toBe(200);
    // 组里第一行设了能做的项目分类；新加的行跟着这一列（先建唯一项目分类「泰式按摩」）
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/item-room-groups', { name: '泰式按摩' })).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', { types: [{ categoryId: r1, categories: ['泰式按摩'], preferred: ['泰式按摩'] }] })).status).toBe(200);
    const r2 = (await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/rows', { groupId: gid, name: '泰式房 · 双人', capacity: 2, remark: '', plan })).body.id;
    const admin = (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
    expect([admin.itemCategories[String(r2)], admin.itemPreferred[String(r2)]]).toEqual([['泰式按摩'], ['泰式按摩']]);

    const bt = async () => (await ctx.sql<{ code: string; bt: string }[]>`SELECT code, business_type AS bt FROM spaces WHERE code IN ('T601', 'T602') ORDER BY code`).map((x) => x.bt);
    expect(await bt()).toEqual(['泰式', '泰式']);
    const ver = async () => (await table()).groups.find((x) => x.id === gid)!.version;

    // T601 有人在用：改业态整笔拒绝
    await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 2, width: 3, zone: 'female' });
    const v = await api<{ visits: { id: number }[] }>(ctx.app, ctx.owner, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'K001', zone: 'female' }] });
    const [t601] = await ctx.sql<{ id: number }[]>`SELECT id FROM spaces WHERE code = 'T601'`;
    const [stay] = await ctx.sql<{ id: number }[]>`
      INSERT INTO wormhole_stays (space_id, visit_id, gender, open_key, opened_at, opened_by)
      VALUES (${t601!.id}, ${v.body.visits[0]!.id}, 'female', ${randomUUID()}, now(), ${ctx.ownerId}) RETURNING id`;
    const busy = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/groups/${gid}`, { name: '泰式房', ...head, businessType: '按摩', version: await ver() });
    expect([busy.status, code(busy)]).toEqual([409, 'ROOM_GROUP_IN_USE']);
    expect(await bt()).toEqual(['泰式', '泰式']);

    await ctx.sql`UPDATE wormhole_stays SET status = 'closed', closed_at = now(), closed_by = ${ctx.ownerId} WHERE id = ${stay!.id}`;
    const ok = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/groups/${gid}`, { name: '泰式房', ...head, businessType: '按摩', version: await ver() });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await bt()).toEqual(['按摩', '按摩']);
  });
});
