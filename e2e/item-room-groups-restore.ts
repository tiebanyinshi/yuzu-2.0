// 「按摩项目分类」用完恢复（docs/ITEM_ROOM_GROUPS.md 第 8 节，R29）。
// 全品类价目表切换生效会按表里的板块自动补建项目分类、把项目归进去；价目表整体回滚不删分类。
// 留在库里的分类会让同一条通道后面的用例预览价目表时多出「存疑分类」要先确认（2026-12-19 修复线 #867 起的几班列车）。
// 会切换价目表的用例在 describe 里调一次：每条用例开始前记下分类与各项目归在哪，结束后改回那时的样子。
// 2026-12-26 起切换生效还会停掉价目表里没有的技师项目（docs/PRICE_CATALOG.md 第 19 节）：演示库自带的那些也一样启用回来，
// 正占着、记了「空下来再停」的先停再启用（停过的不再记着），免得后面的用例跑到一半被每分钟的任务停掉。
import { expect, request, test } from '@playwright/test';
import type { ItemRoomGroupsAdmin } from '../src/shared/item-room-groups';
import type { OfficialPlan } from '../src/shared/tangqi-items';
import type { Catalog, ServiceItem } from '../src/shared/types';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const URL = '/api/admin/item-room-groups';

async function ownerApi() {
  const api = await request.newContext({ baseURL: BASE });
  const r = await api.post('/api/auth/login', { data: { username: 'linlan', password: 'yuzu2026' } });
  if (!r.ok()) throw new Error(`店主登录失败（${r.status()}）`);
  const call = async <T = ItemRoomGroupsAdmin>(method: 'get' | 'put' | 'post', url: string, data?: unknown): Promise<T> => {
    const res = await api[method](url, data === undefined ? {} : { data });
    if (!res.ok()) throw new Error(`${url} → ${res.status()} ${await res.text()}`);
    return (await res.json()) as T;
  };
  return { call, dispose: () => api.dispose() };
}

const groupsOf = (x: ItemRoomGroupsAdmin) => x.groups.map((g) => ({ id: g.id, name: g.name }));
const itemGroups = (x: ItemRoomGroupsAdmin) => new Map([...x.items, ...x.outside].map((i) => [i.id, i.groupId]));

/** 在用、要技师、不是价目表建的：演示库自带的，和别的用例另建的 */
const ownItems = async (call: Awaited<ReturnType<typeof ownerApi>>['call']) =>
  (await call<Catalog>('get', '/api/catalog?all=1')).items.filter((i) => i.technicianRequired && !i.catalogManaged && !i.deleted);

/** 价目表切换时停掉的技师项目启用回来 */
async function restoreItems(before: ReadonlySet<number>) {
  const { call, dispose } = await ownerApi();
  try {
    const plan = await call<OfficialPlan>('get', '/api/admin/catalog/official');
    const waiting = plan.source === 'price' ? plan.rows.filter((r) => r.action === 'outside' && r.stop !== 'now' && r.stop !== 'later' && before.has(r.itemId!)).map((r) => r.itemId!) : [];
    if (waiting.length) await call('post', `${URL}/stop-outside`, { itemIds: waiting });
    for (const i of (await ownItems(call)).filter((x) => !x.active && before.has(x.id))) await call('put', `/api/items/${i.id}`, bodyOf(i));
    const left = (await ownItems(call)).filter((i) => !i.active && before.has(i.id)).map((i) => i.name);
    expect(left, '用例留下了停用的技师项目').toEqual([]);
  } finally {
    await dispose();
  }
}
const bodyOf = (i: ServiceItem) => ({
  name: i.name,
  category: i.category,
  prices: Object.fromEntries(i.prices.map((p) => [p.tier, p.price])),
  durationMinutes: i.durationMinutes,
  gender: i.gender,
  strength: i.strength,
  essentialOil: i.essentialOil,
  heatTherapy: i.heatTherapy,
  popular: i.popular,
  note: i.note,
  sortOrder: i.sortOrder,
  active: true,
});

/** 改回 before 那时的样子：改过归类的项目改回、临时分类里的项目先迁回或停用后再删掉临时分类、改过的名字/元数据与先后改回；最后核对分类一个不多、一个不少 */
async function restore(before: ItemRoomGroupsAdmin) {
  const { call, dispose } = await ownerApi();
  try {
    let now = await call('get', URL);
    const kept = new Set(before.groups.map((g) => g.id));
    const fallbackGroupId = before.groups[0]?.id ?? null;
    const was = itemGroups(before);
    const moves = new Map<number, number[]>();
    const toDeactivate: number[] = [];
    for (const [id, groupId] of itemGroups(now)) {
      const target = was.has(id) ? was.get(id)! : groupId !== null && !kept.has(groupId) ? fallbackGroupId : groupId;
      if (target !== null && target !== groupId) moves.set(target, [...(moves.get(target) ?? []), id]);
      if (!was.has(id) && groupId !== null && !kept.has(groupId)) toDeactivate.push(id);
    }
    for (const [groupId, itemIds] of moves) now = await call('put', `${URL}/items`, { itemIds, groupId });
    if (toDeactivate.length) {
      const allItems = (await call<Catalog>('get', '/api/catalog?all=1')).items;
      for (const id of toDeactivate) {
        const item = allItems.find((x) => x.id === id);
        // 有旧分类可迁回时只停用非价目表项目；当通道开始前原本无项目分类（fallbackGroupId === null）时，
        // 本次用例新激活价目表建出的项目也需停用，才能把自动补建的临时分类清空并删净
        if (item?.active && (!item.catalogManaged || fallbackGroupId === null)) {
          await call('put', `/api/items/${id}`, { ...bodyOf(item), active: false });
        }
      }
      now = await call('get', URL);
    }
    for (const g of now.groups.filter((x) => !kept.has(x.id))) {
      if (g.items === 0) now = await call('post', `${URL}/${g.id}/delete`, {});
    }
    for (const g of before.groups) {
      const cur = now.groups.find((x) => x.id === g.id);
      if (
        cur &&
        (cur.name !== g.name ||
          cur.venueScope !== g.venueScope ||
          cur.guestDisplayName !== g.guestDisplayName ||
          cur.giftEligible !== g.giftEligible ||
          cur.hotkey !== g.hotkey ||
          cur.productCategoryCode !== g.productCategoryCode)
      ) {
        now = await call('put', `${URL}/${g.id}`, {
          name: g.name,
          from: cur.name,
          venueScope: g.venueScope,
          guestDisplayName: g.guestDisplayName,
          giftEligible: g.giftEligible,
          hotkey: g.hotkey,
          productCategoryCode: g.productCategoryCode,
        });
      }
    }
    if (before.groups.length > 0 && now.groups.map((g) => g.id).join() !== before.groups.map((g) => g.id).join()) {
      now = await call('put', `${URL}/order`, { ids: before.groups.map((g) => g.id) });
    }
    expect(groupsOf(now), '用例留下了按摩项目分类').toEqual(groupsOf(before));
  } finally {
    await dispose();
  }
}

/** 在 describe 里调：这里的每条用例跑完，按摩项目分类改回开始前的样子，切换价目表时停掉的技师项目启用回来 */
export function restoreItemRoomGroupsAfterEach() {
  let before: ItemRoomGroupsAdmin | null = null;
  let items: ReadonlySet<number> = new Set();
  test.beforeEach(async () => {
    const { call, dispose } = await ownerApi();
    try {
      before = await call('get', URL);
      items = new Set((await ownItems(call)).filter((i) => i.active).map((i) => i.id));
    } finally {
      await dispose();
    }
  });
  test.afterEach(async () => {
    if (!before) return;
    const saved = before;
    before = null;
    await restoreItems(items);
    await restore(saved);
  });
}
