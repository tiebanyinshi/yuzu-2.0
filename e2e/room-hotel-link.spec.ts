// 客房房型对上客房房价、客房房间自动挂接（店主 2026-12-15 第 2 批 2e，docs/ROOM_BILLING_1215.md 第 10 节、FJ23、FJ28）浏览器验收：
// 自己建一个客房房型（「房间 → 客房」里的，带每晚房价）、一个一种业态都不管的客房这一类的房型；在房型树上「选客房房型」挂上它，
// 再「批量建客房」建一间：房型详情的「客房房间」里列出来、房态里在这个房型的页签、能入住（客房房间挂着它）。
// 做完把客房房间取消挂接停用、空间停用、房型与客房房型停用。账号：店主 linlan，密码 yuzu2026（仅独立演示库）。
import { expect, test, type Page } from '@playwright/test';
import type { RoomCategoriesAdmin, RoomCenterBoard } from '../src/shared/room-center';
import type { RoomRules, RoomsAdmin } from '../src/shared/rooms';
import type { SpaceLedger } from '../src/shared/spaces';
import { loginToMain as login } from './portal';

async function call<T>(page: Page, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? undefined : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

const rulesBody = (r: RoomRules, enabled: boolean) => ({ ...r, enabled });

test('客房房型选客房房型、批量建客房：列在房型下、房态归这个页签、建好就能入住', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会建一间客房、一个房型（做完停用），只在门店电脑尺寸跑一次');
  await login(page, 'linlan');
  const s = String(Date.now()).slice(-4);
  const name = `E2E大房${s}`;
  const typeName = `E2E大床${s}`;
  // 编码前缀：E + 三个字母（按时间取，不同次跑开头不一样）
  const prefix = `E${s
    .slice(1)
    .split('')
    .map((d) => String.fromCharCode(65 + Number(d)))
    .join('')}`;
  let categoryId: number | null = null;
  let typeId: number | null = null;
  const before = await call<RoomsAdmin>(page, 'get', '/api/admin/rooms');
  try {
    if (!before.rules.enabled) await call(page, 'put', '/api/admin/rooms/rules', rulesBody(before.rules, true));
    const t = await call<RoomsAdmin>(page, 'post', '/api/admin/rooms/types', { name: typeName, kind: 'daily', price: 69900 });
    typeId = t.types.find((x) => x.name === typeName)!.id;
    const d = await call<RoomCategoriesAdmin>(page, 'post', '/api/admin/room-categories', { name, source: 'hotel', businessTypes: [], sortOrder: 9500 });
    categoryId = d.categories.find((c) => c.name === name)!.id;

    await page.goto('/admin/rooms');
    await page.getByTestId(`room-category-${name}`).click();
    const detail = page.getByTestId('room-tree-detail');
    await expect(detail.getByTestId(`room-category-hotel-type-${name}`)).toContainText('还没选');
    await expect(detail.getByTestId(`hotel-unlinked-${name}`)).toBeVisible();
    await expect(detail.getByTestId(`room-category-count-${name}`)).toBeDisabled();

    // 选客房房型
    await detail.getByTestId(`room-category-hotel-type-edit-${name}`).click();
    await page.getByTestId('hotel-type-select').selectOption(String(typeId));
    await page.getByTestId('hotel-type-save').click();
    await expect(page.getByTestId('hotel-type-select')).toHaveCount(0);
    await expect(detail.getByTestId(`room-category-hotel-type-${name}`)).toHaveText(`${typeName}（全天房 每晚 ¥699.00）`);
    await expect(detail.getByTestId(`hotel-unlinked-${name}`)).toHaveCount(0);

    // 批量建客房：一间
    await detail.getByTestId(`room-category-count-${name}`).click();
    await page.getByTestId('room-count-prefix').fill(prefix);
    await expect(page.getByTestId('room-count-preview')).toContainText(`${prefix}`);
    await page.getByTestId('room-count-save').click();
    await expect(page.getByTestId('room-count-save')).toHaveCount(0);
    const code = (await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories')).hotel.rooms.find((r) => r.categoryId === categoryId)!.roomNo;
    expect(code.startsWith(prefix)).toBe(true);
    const table = detail.getByTestId(`hotel-room-table-${name}`);
    await expect(table.getByText(code, { exact: true })).toBeVisible();
    await expect(table.getByText(typeName, { exact: true })).toBeVisible();

    // 房态：在这个房型的页签；客房房态里有这间、挂着这个客房房型
    const card = (await call<RoomCenterBoard>(page, 'get', '/api/room-center')).rooms.find((r) => r.code === code);
    expect(card?.categoryKey).toBe(`c${categoryId}`);
    const room = (await call<RoomsAdmin>(page, 'get', '/api/admin/rooms')).rooms.find((r) => r.roomNo === code);
    expect(room).toMatchObject({ roomTypeId: typeId, active: true });
  } finally {
    const rooms = await call<RoomsAdmin>(page, 'get', '/api/admin/rooms');
    for (const r of rooms.rooms.filter((x) => x.roomNo.startsWith(prefix) && x.active)) {
      await call(page, 'put', `/api/admin/rooms/rooms/${r.id}`, {
        roomNo: r.roomNo,
        floor: r.floor,
        roomTypeId: r.roomTypeId,
        sortOrder: r.sortOrder,
        active: false,
        spaceId: null,
        linkReason: '验收做完收掉',
      });
    }
    const ledger = await call<SpaceLedger>(page, 'get', '/api/admin/spaces');
    for (const sp of ledger.spaces.filter((x) => x.code.startsWith(prefix) && x.active)) {
      await call(page, 'put', `/api/admin/spaces/${sp.id}`, {
        floorId: sp.floorId,
        zoneId: sp.zoneId,
        businessType: sp.businessType,
        capacity: sp.capacity,
        areaCentiM2: sp.areaCentiM2,
        displayName: sp.displayName,
        nameEn: sp.nameEn,
        sellable: sp.sellable,
        sourceLabel: sp.sourceLabel,
        note: sp.note,
        active: false,
        version: sp.version,
      });
    }
    if (categoryId !== null) {
      const c = (await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories')).categories.find((x) => x.id === categoryId);
      if (c?.active)
        await call(page, 'put', `/api/admin/room-categories/${c.id}`, { name: c.name, source: c.source, businessTypes: c.businessTypes, sortOrder: c.sortOrder, active: false, version: c.version });
    }
    if (typeId !== null) {
      const t = rooms.types.find((x) => x.id === typeId);
      if (t?.active) await call(page, 'put', `/api/admin/rooms/types/${t.id}`, { name: t.name, kind: t.kind, price: t.price, blockMinutes: t.blockMinutes, sortOrder: t.sortOrder, active: false });
    }
    if (!before.rules.enabled) await call(page, 'put', '/api/admin/rooms/rules', rulesBody(before.rules, false));
  }
});
