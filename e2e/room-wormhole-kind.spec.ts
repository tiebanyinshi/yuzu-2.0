// 房型种类「虫洞」（店主 2026-12-15 第 2 批 2d，docs/ROOM_BILLING_1215.md 第 3.1 节、FJ3、FJ21）浏览器验收：
// 自己建一间自编业态的空间、一个管这种业态的休息大厅房型；在后台房型「修改」里把种类改成虫洞（写明清洁时段、虫洞费照旧在规则里设），
// 树上的房型写「虫洞」，房态里那间是虫洞位；「房间 → 规则」的虫洞位业态那一格写明这种业态不用再写。
// 做完把房间、房型停用。账号：店主 linlan，密码 yuzu2026（仅独立演示库）。
import { expect, test, type Page } from '@playwright/test';
import type { RoomCategoriesAdmin, RoomCenterBoard } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { SpaceLedger } from '../src/shared/spaces';
import { loginToMain as login } from './portal';

async function call<T>(page: Page, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? undefined : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

test('房型种类改成虫洞：树上写虫洞，房间是虫洞位，规则那一格写明不用再写', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会建一间房、一个房型（做完停用），只在门店电脑尺寸跑一次');
  await login(page, 'linlan');
  const s = String(Date.now()).slice(-4);
  const name = `E2E虫洞${s}`;
  const type = `胶囊${s}`;
  const code = `EW${s}`;
  let categoryId: number | null = null;
  let spaceId: number | null = null;
  try {
    const floorId = (await call<SpaceLedger>(page, 'get', '/api/admin/spaces')).floors.find((f) => f.active)!.id;
    const l = await call<SpaceLedger>(page, 'post', '/api/admin/spaces', {
      code,
      floorId,
      zoneId: null,
      businessType: type,
      capacity: 1,
      areaCentiM2: null,
      displayName: `${name}位`,
      nameEn: '',
      sellable: true,
      sourceLabel: '',
      note: '',
      verifyStatus: 'confirmed',
    });
    spaceId = l.spaces.find((x) => x.code === code)!.id;
    const d = await call<RoomCategoriesAdmin>(page, 'post', '/api/admin/room-categories', { name, source: 'hall', businessTypes: [type], sortOrder: 9400, department: 'leisure' });
    categoryId = d.categories.find((c) => c.name === name)!.id;
    const board = async () => (await call<RoomCenterBoard>(page, 'get', '/api/room-center')).rooms.find((r) => r.code === code);
    expect((await board())?.wormhole).toBeNull();

    // 后台房型「修改」：种类选虫洞，写明清洁时段、虫洞费照旧在规则里设
    await page.goto('/admin/rooms');
    await page.getByTestId(`room-category-${name}`).click();
    const detail = page.getByTestId('room-tree-detail');
    await expect(detail.getByText('休息大厅', { exact: true })).toBeVisible();
    await page.getByTestId(`room-category-edit-${name}`).click();
    const dlg = page.getByTestId('room-category-dialog');
    await expect(dlg.getByRole('radiogroup', { name: '种类' }).getByRole('radio')).toHaveCount(5);
    await dlg.getByTestId('room-category-source-wormhole').click();
    await expect(dlg.getByTestId('room-category-source-wormhole')).toHaveAttribute('aria-checked', 'true');
    await expect(dlg.getByText('管的业态里的房间都算虫洞位；清洁时段、虫洞费照旧在「房间 → 规则」里设')).toBeVisible();
    await page.getByTestId('room-category-save').click();
    await expect(dlg).toHaveCount(0);
    await expect(detail.getByText('虫洞', { exact: true })).toBeVisible();

    // 房态里那间是虫洞位；规则带上这种业态
    expect((await board())?.wormhole).toEqual({ stay: null });
    expect((await call<RoomCenterRules>(page, 'get', '/api/admin/room-center-rules')).wormhole.kindTypes).toContain(type);
    await page.goto('/admin/rooms/rules');
    await expect(page.getByTestId('rc-rule-wormhole')).toContainText(`种类是虫洞的房型管的「${type}」不用写在这里，也算虫洞位`);
  } finally {
    if (categoryId !== null) {
      const c = (await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories')).categories.find((x) => x.id === categoryId);
      if (c?.active)
        await call(page, 'put', `/api/admin/room-categories/${c.id}`, { name: c.name, source: c.source, businessTypes: c.businessTypes, sortOrder: c.sortOrder, active: false, version: c.version });
    }
    if (spaceId !== null) {
      const sp = (await call<SpaceLedger>(page, 'get', '/api/admin/spaces')).spaces.find((x) => x.id === spaceId);
      if (sp?.active)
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
  }
});
