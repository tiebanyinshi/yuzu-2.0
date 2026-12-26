// 「按摩项目分类」用完恢复（docs/ITEM_ROOM_GROUPS.md 第 8 节，R29）。
// 全品类价目表切换生效会按表里的板块自动补建项目分类、把项目归进去；价目表整体回滚不删分类。
// 留在库里的分类会让同一条通道后面的用例预览价目表时多出「存疑分类」要先确认（2026-12-19 修复线 #867 起的几班列车）。
// 会切换价目表的用例在 describe 里调一次：每条用例开始前记下分类与各项目归在哪，结束后改回那时的样子。
import { expect, request, test } from '@playwright/test';
import type { ItemRoomGroupsAdmin } from '../src/shared/item-room-groups';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const URL = '/api/admin/item-room-groups';

async function ownerApi() {
  const api = await request.newContext({ baseURL: BASE });
  const r = await api.post('/api/auth/login', { data: { username: 'linlan', password: 'yuzu2026' } });
  if (!r.ok()) throw new Error(`店主登录失败（${r.status()}）`);
  const call = async (method: 'get' | 'put' | 'post', url: string, data?: unknown): Promise<ItemRoomGroupsAdmin> => {
    const res = await api[method](url, data === undefined ? {} : { data });
    if (!res.ok()) throw new Error(`${url} → ${res.status()} ${await res.text()}`);
    return (await res.json()) as ItemRoomGroupsAdmin;
  };
  return { call, dispose: () => api.dispose() };
}

const groupsOf = (x: ItemRoomGroupsAdmin) => x.groups.map((g) => ({ id: g.id, name: g.name }));
const itemGroups = (x: ItemRoomGroupsAdmin) => new Map([...x.items, ...x.outside].map((i) => [i.id, i.groupId]));

/** 改回 before 那时的样子：改过归类的项目改回、新加的分类清空后删掉、改过的名字与先后改回；最后核对分类一个不多、一个不少 */
async function restore(before: ItemRoomGroupsAdmin) {
  const { call, dispose } = await ownerApi();
  try {
    let now = await call('get', URL);
    const kept = new Set(before.groups.map((g) => g.id));
    const was = itemGroups(before);
    const moves = new Map<number | null, number[]>();
    for (const [id, groupId] of itemGroups(now)) {
      const to = was.has(id) ? was.get(id)! : groupId !== null && !kept.has(groupId) ? null : groupId;
      if (to !== groupId) moves.set(to, [...(moves.get(to) ?? []), id]);
    }
    for (const [groupId, itemIds] of moves) now = await call('put', `${URL}/items`, { itemIds, groupId });
    for (const g of now.groups.filter((x) => !kept.has(x.id))) now = await call('post', `${URL}/${g.id}/delete`, {});
    for (const g of before.groups) {
      const cur = now.groups.find((x) => x.id === g.id);
      if (cur && cur.name !== g.name) now = await call('put', `${URL}/${g.id}`, { name: g.name, from: cur.name });
    }
    if (now.groups.map((g) => g.id).join() !== before.groups.map((g) => g.id).join()) now = await call('put', `${URL}/order`, { ids: before.groups.map((g) => g.id) });
    expect(groupsOf(now), '用例留下了按摩项目分类').toEqual(groupsOf(before));
  } finally {
    await dispose();
  }
}

/** 在 describe 里调：这里的每条用例跑完，按摩项目分类改回开始前的样子 */
export function restoreItemRoomGroupsAfterEach() {
  let before: ItemRoomGroupsAdmin | null = null;
  test.beforeEach(async () => {
    const { call, dispose } = await ownerApi();
    try {
      before = await call('get', URL);
    } finally {
      await dispose();
    }
  });
  test.afterEach(async () => {
    if (!before) return;
    const saved = before;
    before = null;
    await restore(saved);
  });
}
