// 房型的大类与板块（店主 2026-12-10，docs/CRM_ROOM_FLOW.md 第 18 节）浏览器验收：后台「空间台账 → 房态房型」按板块、大类列房型，
// 修改里能改大类与板块；康美养生的页签按大类合并、下面一行是细分房型，没有「其他」页签；改到休闲娱乐的房型去休闲娱乐的房间页。
// 自己建两个空房型（编造的业态，不建房间），做完停用。账号：店主 linlan，密码 yuzu2026（仅独立演示库）。
import { expect, test, type Page } from '@playwright/test';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import { passPortal } from './portal';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

async function call<T>(page: Page, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? undefined : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

const tabNamed = (page: Page, name: string) => page.getByTestId('room-tabs').getByRole('tab', { name: new RegExp(`^${name}\\s`) });

test.describe('房型的大类与板块（店主 2026-12-10）', () => {
  test('后台按板块、大类列房型，改板块；房态页签按大类合并、下面一行细分房型，没有「其他」', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '会建房型、改板块（做完停用），只在门店电脑尺寸跑一次');
    await login(page);
    const s = String(Date.now()).slice(-4);
    const [G, A, B] = [`E2E大类${s}`, `E2E甲${s}`, `E2E乙${s}`];
    const made: number[] = [];
    try {
      for (const [name, type] of [
        [A, `E${s}甲`],
        [B, `E${s}乙`],
      ] as const) {
        const d = await call<RoomCategoriesAdmin>(page, 'post', '/api/admin/room-categories', {
          name,
          // 编造的业态不是技师服务类，按大厅类建
          source: 'hall',
          businessTypes: [type],
          sortOrder: 9000,
          groupName: G,
          department: 'kangmei',
        });
        made.push(d.categories.find((c) => c.name === name)!.id);
      }

      // 后台：康美养生下面一个大类，两个细分房型
      await page.goto('/admin/spaces/room-categories');
      const kangmei = page.getByTestId('room-category-section-kangmei');
      await expect(kangmei.getByTestId(`room-category-group-${G}`)).toBeVisible();
      await expect(kangmei.getByTestId(`room-category-${A}`)).toBeVisible();
      await expect(kangmei.getByTestId(`room-category-${B}`)).toBeVisible();
      // 规则另在「房态规则」页签
      await expect(page.getByTestId('room-center-rules')).toHaveCount(0);

      // 康美养生：页签一个大类（不单列两个细分房型）；点开下面一行「全部大类」与两个细分房型；没有「其他」
      await page.goto('/crm/room-center');
      await expect(page.getByTestId('room-tabs').getByRole('tab', { name: /^全部/ })).toBeVisible();
      await expect(tabNamed(page, '其他')).toHaveCount(0);
      await expect(tabNamed(page, A)).toHaveCount(0);
      await tabNamed(page, G).click();
      const sub = page.getByTestId('room-subtabs');
      await expect(sub.getByRole('button', { name: new RegExp(`^全部${G}\\s`) })).toHaveAttribute('aria-pressed', 'true');
      await sub.getByRole('button', { name: new RegExp(`^${B}\\s`) }).click();
      await expect(sub.getByRole('button', { name: new RegExp(`^${B}\\s`) })).toHaveAttribute('aria-pressed', 'true');
      await expect(page).toHaveURL(new RegExp(`tab=c${made[1]}`));

      // 后台把乙改到休闲娱乐：大类照旧带着；康美养生只剩甲（只有一个房型的大类就是房型本身），乙到休闲娱乐的房间页
      await page.goto('/admin/spaces/room-categories');
      await page.getByTestId(`room-category-edit-${B}`).click();
      const dlg = page.getByTestId('room-category-dialog');
      await expect(dlg.getByTestId('room-category-group')).toHaveValue(G);
      await expect(dlg.getByTestId('room-category-dept-kangmei')).toHaveAttribute('aria-checked', 'true');
      await dlg.getByTestId('room-category-dept-leisure').click();
      await page.getByTestId('room-category-save').click();
      await expect(dlg).toHaveCount(0);
      await expect(page.getByTestId('room-category-section-leisure').getByTestId(`room-category-${B}`)).toBeVisible();
      const after = await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories');
      expect(after.categories.find((c) => c.name === B)).toMatchObject({ groupName: G, department: 'leisure' });

      await page.goto('/crm/room-center');
      await expect(tabNamed(page, A)).toBeVisible();
      await expect(tabNamed(page, G)).toHaveCount(0);
      await expect(tabNamed(page, B)).toHaveCount(0);
      await page.goto('/crm/leisure/rooms');
      await expect(tabNamed(page, B)).toBeVisible();
    } finally {
      // 房型不删，停用
      const d = await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories');
      for (const id of made) {
        const c = d.categories.find((x) => x.id === id)!;
        await call(page, 'put', `/api/admin/room-categories/${id}`, { name: c.name, source: c.source, businessTypes: c.businessTypes, sortOrder: c.sortOrder, active: false, version: c.version });
      }
    }
  });
});
