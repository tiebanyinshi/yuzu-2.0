// 价格表上临时建一组一行（可以带一间新房），用完整组删掉；开关「新房费计价」。
// 走后台「房间」那几个接口，不点页面（价格表页面本身由 room-price-table.spec.ts 走）。只给只在门店电脑跑的用例用：
// 「新房费计价」是全店的，在用例里开、finally 里关回去（R29）；一条通道一套应用、一次只跑一条用例，不影响同通道别的用例。
// 每次用新的编号：组名最多 12 个字、业态最多 8 个字，编号取时刻末 4 位。每跑一次在库里留一间停用的空间，与 room-price-table.spec.ts 一样。
import { expect, type APIRequestContext } from '@playwright/test';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { RoomPriceTableView } from '../src/shared/room-groups';
import type { RoomPricePlan } from '../src/shared/room-price-plan';
import type { SpaceLedger } from '../src/shared/spaces';

const TABLE = '/api/admin/room-price-table';

async function call<T>(ctx: APIRequestContext, method: 'get' | 'post' | 'put', url: string, data: unknown = {}): Promise<T> {
  const res = method === 'get' ? await ctx.get(url) : await ctx[method](url, { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

const groupOf = async (ctx: APIRequestContext, name: string) => (await call<RoomPriceTableView>(ctx, 'get', TABLE)).groups.find((g) => g.name === name);

/** 用例里的编号：时刻末 4 位（组名、业态、房号都带它，重跑不撞名） */
export const priceTag = () => String(Date.now()).slice(-4);

interface PriceRowDef {
  group: string;
  row: string;
  businessType: string;
  plan: RoomPricePlan;
  capacity?: number;
  /** 再放一间这个房号的新房；不写就只建组与行 */
  room?: string;
}

/** 建一组一行（康美养生板块、不派技师），写了 room 的再放一间新房。返回房型编号、版本号与空间编号 */
export async function makePriceRow(ctx: APIRequestContext, def: PriceRowDef): Promise<{ categoryId: number; version: number; spaceId: number | null }> {
  const head = { name: def.group, department: 'kangmei', dispatchTechnician: false, businessType: def.businessType, boardTab: '', productCategoryCode: '' };
  const g = await call<{ id: number }>(ctx, 'post', `${TABLE}/groups`, head);
  const r = await call<{ id: number }>(ctx, 'post', `${TABLE}/rows`, { groupId: g.id, name: def.row, capacity: def.capacity ?? 1, remark: '', plan: def.plan });
  if (def.room) {
    const floorId = (await call<SpaceLedger>(ctx, 'get', '/api/admin/spaces')).floors.find((f) => f.active)!.id;
    const p = await call<{ version: number; create: string[] }>(ctx, 'post', `${TABLE}/rows/${r.id}/rooms/preview`, { rooms: def.room, floorId });
    await call(ctx, 'put', `${TABLE}/rows/${r.id}/rooms`, { rooms: def.room, floorId, version: p.version, expect: { create: p.create, restore: [], move: [], disable: [] } });
  }
  const row = (await groupOf(ctx, def.group))!.rows[0]!;
  return { categoryId: r.id, version: row.version, spaceId: row.rooms[0]?.spaceId ?? null };
}

/** 删掉这一组：每行「删这一行」（里面的房一起停用），再删组。没建成的什么也不做；房里还有人的服务端不让删，先收拾房间 */
export async function dropPriceRow(ctx: APIRequestContext, group: string): Promise<void> {
  for (const r of (await groupOf(ctx, group))?.rows ?? []) {
    const p = await call<{ disable: string[] }>(ctx, 'post', `${TABLE}/rows/${r.categoryId}/delete/preview`);
    await call(ctx, 'post', `${TABLE}/rows/${r.categoryId}/delete`, { version: r.version, planVersion: r.planVersion, disable: p.disable });
  }
  const g = await groupOf(ctx, group);
  if (g) await call(ctx, 'post', `${TABLE}/groups/${g.id}/delete`, { version: g.version });
}

/** 开、关「新房费计价」（后台「房间 → 规则」，默认关）：只改这一项，别的规则照旧 */
export async function setNewRoomFee(ctx: APIRequestContext, on: boolean): Promise<void> {
  const rules = await call<RoomCenterRules>(ctx, 'get', '/api/admin/room-center-rules');
  if (rules.newRoomFee.enabled !== on) await call(ctx, 'put', '/api/admin/room-center-rules', { ...rules, newRoomFee: { enabled: on } });
}
