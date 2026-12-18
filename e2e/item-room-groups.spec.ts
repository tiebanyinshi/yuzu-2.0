// 「价目与套餐 → 按摩项目分类」（店主 2026-12-18，docs/ITEM_ROOM_GROUPS.md）浏览器验收：
// 自己建一个编造分类的要技师项目，加一个项目分类、把项目归进去，「房间 → 项目与房间」里这一行列出来、点开看得到这个项目；
// 改名以后那张表跟着改名；把项目改回「不归类」（这一步模拟回复丢了：页面说「结果待确认」并重新读回），删掉项目分类。做完项目停用。
// 账号：店主 linlan，密码 yuzu2026（仅独立演示库）。
import { expect, test, type Page } from '@playwright/test';
import type { Catalog } from '../src/shared/types';
import { passPortal } from './portal';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

test('按摩项目分类：加分类、项目归进去、项目与房间跟着列、改名、改回不归类、删掉', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会改项目分类（做完还原），只在门店电脑尺寸跑一次');
  await login(page);
  const s = String(Date.now()).slice(-5);
  const cat = `E2E原类${s}`;
  const group = `E2E分类${s}`;
  const renamed = `E2E改名${s}`;
  const name = `E2E按摩${s}`;
  const res = await page.request.post('/api/items', { data: { name, category: cat, durationMinutes: 60, technicianRequired: true, price: 9900 } });
  expect(res.ok(), await res.text()).toBe(true);
  const itemId = ((await res.json()) as Catalog).items.find((i) => i.name === name)!.id;
  try {
    await page.goto('/admin/catalog/groups');
    const pane = page.getByTestId('item-groups');
    await expect(pane).toBeVisible();
    await expect(page.getByTestId('subnav-groups')).toHaveAttribute('aria-current', 'page');

    // 加项目分类：回车提交，列表里出现
    await page.getByTestId('item-group-name').fill(group);
    await page.getByTestId('item-group-name').press('Enter');
    await expect(page.getByTestId(`item-group-${group}`)).toContainText('还没有项目');
    await expect(page.getByTestId('item-group-name')).toHaveValue('');

    // 项目归进去：搜出来、在下拉里选
    await page.getByTestId('item-groups-search').fill(name);
    const row = page.getByTestId(`item-groups-row-${name}`);
    await expect(row).toContainText(`原来的分类：${cat}`);
    await expect(row).toContainText('没归类');
    await row.getByTestId(`item-groups-select-${name}`).selectOption({ label: group });
    await expect(page.getByTestId(`item-group-${group}`)).toContainText('1 个项目');
    await expect(row).not.toContainText('没归类');

    // 「项目与房间」：这一行按项目分类列出来，点开看得到项目；原来的分类那一行没有了
    await page.goto('/admin/rooms/items');
    const card = page.getByTestId('room-item-matrix');
    await expect(card).toBeVisible();
    await expect(card).toContainText('价目与套餐 → 按摩项目分类');
    await expect(card.getByTestId(`rim-expand-${group}`)).toContainText('1 个');
    await expect(card.getByTestId(`rim-row-${cat}`)).toHaveCount(0);
    await card.getByTestId(`rim-expand-${group}`).click();
    await expect(card.getByTestId(`rim-item-${name}`)).toBeVisible();

    // 改名：那张表跟着改
    await page.goto('/admin/catalog/groups');
    await page.getByTestId(`item-group-edit-${group}`).click();
    await page.getByTestId('item-group-edit-name').fill(renamed);
    await page.getByTestId('item-group-save').click();
    await expect(page.getByTestId(`item-group-${renamed}`)).toContainText('1 个项目');
    await page.goto('/admin/rooms/items');
    await expect(page.getByTestId('room-item-matrix').getByTestId(`rim-expand-${renamed}`)).toContainText('1 个');
    await expect(page.getByTestId('room-item-matrix').getByTestId(`rim-row-${group}`)).toHaveCount(0);

    // 有项目的不能删（没有删除按钮）；改回不归类以后删掉
    await page.goto('/admin/catalog/groups');
    await page.getByTestId(`item-group-edit-${renamed}`).click();
    await expect(page.getByTestId('item-group-delete')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByTestId('item-groups-search').fill(name);
    // 改回不归类时回复丢了（服务端已经改好）：页面说「结果待确认」，重新读回来看得到已经改好
    await page.route(
      '**/api/admin/item-room-groups/items',
      async (route) => {
        await route.fetch();
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: '模拟：回复丢了' } }) });
      },
      { times: 1 },
    );
    await page.getByTestId(`item-groups-select-${name}`).selectOption({ label: `不归类（照「${cat}」）` });
    await expect(page.getByTestId('item-groups-error')).toContainText('结果待确认');
    await expect(page.getByTestId(`item-group-${renamed}`)).toContainText('还没有项目');
    await expect(page.getByTestId(`item-groups-row-${name}`)).toContainText('没归类');
    await page.getByTestId(`item-group-edit-${renamed}`).click();
    await page.getByTestId('item-group-delete').click();
    await page.getByTestId('item-group-delete-confirm').click();
    await expect(page.getByTestId(`item-group-${renamed}`)).toHaveCount(0);
  } finally {
    await page.request.put(`/api/admin/item-room-groups/items`, { data: { itemIds: [itemId], groupId: null } });
    const left = (await (await page.request.get('/api/admin/item-room-groups')).json()) as { groups: { id: number; name: string }[] };
    for (const g of left.groups.filter((x) => x.name === group || x.name === renamed)) await page.request.post(`/api/admin/item-room-groups/${g.id}/delete`, { data: {} });
    const cur = ((await (await page.request.get('/api/catalog?all=1')).json()) as Catalog).items.find((i) => i.id === itemId);
    if (cur) await page.request.put(`/api/items/${itemId}`, { data: { name: cur.name, category: cur.category, durationMinutes: 60, technicianRequired: true, price: 9900, active: false } });
  }
});
