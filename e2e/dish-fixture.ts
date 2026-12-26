// 菜品 SKU 表第 3 批 3e（docs/DISH_SKU_MATRIX.md 第 5 节）：旧接口「PUT /api/admin/dining/items」（把价目里的项目挂到档口当菜）删了，
// 用例备菜都走菜品管理的接口：
//   · ensureDish：没有就在菜品管理里建（档口、点单分类、售价；不带出餐位置，和以前挂档口的菜一样按默认）；删了的恢复、下架的上架，
//     档口、点单分类、售价和要的不一样的改过来（上一轮中断留下的）；返回菜的编号；
//   · offDish：用例收尾把菜下架（以前是从档口上摘下来，现在菜一直是菜）；
//   · ensureStation、offStation：用例专用的出品档口，没有就建、停用了的开回来；收尾停用。演示库里原来没有档口，也没有菜。
// 价目里已经有同名的、但不是菜（在后台价目里建的项目）明确失败：换一个用例里的名字，不悄悄挪用。
// 建菜要「管理价目」与定价的权限：传店主的请求。

import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext } from '@playwright/test';
import { splitSlotKey, type DiningAdmin } from '../src/shared/dining';
import type { DishesBoard, DishRow, DishSaveResult } from '../src/shared/dishes';

async function call<T>(req: APIRequestContext, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await req[method](url, data === undefined ? undefined : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

export interface DishFixture {
  name: string;
  /** 价目分类（券、部门营业额按它）；不带的按出品口给 */
  category?: string;
  stationId: number;
  /** 出品口与点单分类，写成「restaurant:餐饮」「water:手作饮料」「fruit」 */
  slot: string;
  /** 售价（分） */
  price: number;
}

/** 菜品管理里这个名字的菜（删了的也算） */
export async function findDish(owner: APIRequestContext, name: string): Promise<DishRow | undefined> {
  const board = await call<DishesBoard>(owner, 'get', `/api/dining/dishes?q=${encodeURIComponent(name)}&deleted=1`);
  return board.dishes.find((d) => d.name === name);
}

/** 这道菜的出品口与点单分类是不是要的那个 */
const sameSlot = (d: DishRow, slot: string) => {
  const want = splitSlotKey(slot);
  return d.outlet === want.outlet && d.group === want.group;
};

/** 没有就建，有就照要的样子改好、上架；返回菜的编号 */
export async function ensureDish(owner: APIRequestContext, want: DishFixture): Promise<number> {
  let cur = await findDish(owner, want.name);
  if (!cur) {
    const catalog = await call<{ items: { name: string }[] }>(owner, 'get', '/api/catalog?all=1');
    expect(
      catalog.items.some((i) => i.name === want.name),
      `价目里已经有「${want.name}」、但不是菜：换一个用例里的名字`,
    ).toBe(false);
    const made = await call<DishSaveResult>(owner, 'post', '/api/dining/dishes', {
      clientKey: randomUUID(),
      name: want.name,
      ...(want.category === undefined ? {} : { category: want.category }),
      slot: want.slot,
      stationId: want.stationId,
      prices: { standard: want.price },
    });
    return made.dish.id;
  }
  if (cur.deleted) cur = (await call<DishSaveResult>(owner, 'post', `/api/dining/dishes/${cur.id}/restore`, { clientKey: randomUUID(), rev: cur.rev })).dish;
  if (cur.stationId !== want.stationId || !sameSlot(cur, want.slot) || (want.category !== undefined && cur.category !== want.category)) {
    cur = (
      await call<DishSaveResult>(owner, 'put', `/api/dining/dishes/${cur.id}`, {
        clientKey: randomUUID(),
        rev: cur.rev,
        name: cur.name,
        category: want.category ?? cur.category,
        slot: want.slot,
        stationId: want.stationId,
        imageId: cur.imageId,
        methods: cur.methodOptions.map((m) => ({ name: m.name, group: m.group, price: m.price })),
        methodGroups: cur.methodGroups.map((g) => ({ name: g.name, required: g.required })),
        addons: cur.addons.map((a) => a.itemId),
      })
    ).dish;
  }
  if (cur.price !== want.price) {
    cur = (
      await call<DishSaveResult>(owner, 'post', `/api/dining/dishes/${cur.id}/price`, {
        clientKey: randomUUID(),
        rev: cur.rev,
        prices: { standard: want.price },
        expected: { standard: cur.price },
        reason: 'E2E：恢复用例的售价',
      })
    ).dish;
  }
  if (!cur.active) cur = (await call<DishSaveResult>(owner, 'post', `/api/dining/dishes/${cur.id}/active`, { clientKey: randomUUID(), active: true, rev: cur.rev })).dish;
  return cur.id;
}

/** 收尾：把这道菜下架（没有、已经下架的不动） */
export async function offDish(owner: APIRequestContext, idOrName: number | string): Promise<void> {
  const board = await call<DishesBoard>(owner, 'get', '/api/dining/dishes');
  const cur = board.dishes.find((d) => (typeof idOrName === 'number' ? d.id === idOrName : d.name === idOrName));
  if (!cur || !cur.active) return;
  await call<DishSaveResult>(owner, 'post', `/api/dining/dishes/${cur.id}/active`, { clientKey: randomUUID(), active: false, rev: cur.rev });
}

const findStation = async (owner: APIRequestContext, name: string) => (await call<DiningAdmin>(owner, 'get', '/api/admin/dining')).stations.find((s) => s.name === name);

/** 用例专用的出品档口（属于哪一处照名字算，不带「水吧」「果吧」的是餐厅）：没有就建，停用了的开回来；返回编号 */
export async function ensureStation(owner: APIRequestContext, name: string): Promise<number> {
  const cur = await findStation(owner, name);
  if (cur?.active) return cur.id;
  if (cur) await call(owner, 'put', `/api/admin/dining/stations/${cur.id}`, { name, sortOrder: cur.sortOrder, active: true });
  else await call(owner, 'post', '/api/admin/dining/stations', { name });
  return (await findStation(owner, name))!.id;
}

/** 收尾：停用这个档口（没有、已经停用的不动；先把它的菜下架） */
export async function offStation(owner: APIRequestContext, name: string): Promise<void> {
  const cur = await findStation(owner, name);
  if (cur?.active) await call(owner, 'put', `/api/admin/dining/stations/${cur.id}`, { name, sortOrder: cur.sortOrder, active: false });
}
