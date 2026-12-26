// 8.2.4 餐饮浏览器验收（docs/V8224_DINING.md）：后台建包房房型、桌台挂房型；餐饮规则里的门店服务费、返台时限。
// 分组默认档口（8.2.4）菜品 SKU 表第 3 批 3a 删掉（SM8）：餐饮设置那一处换成「去菜品管理改」，这里点过去、再回来。
// 「N 道菜」点过去按那个档口、那个出餐位置筛好，回来再点一次照新的筛；包房菜品管理同一道套餐点两次，两次都打开编辑框（第 3.1 节）。
// 依赖演示数据（仅独立演示库）；账号：店主 linlan，密码 yuzu2026。房型名带随机后缀，可重复执行（房型不删，留着停用也行）；
// 专用档口「E2E 跳转档口」与两道菜留在库里下次沿用，收尾下架、停用。
import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext, type Page } from '@playwright/test';
import type { DiningZonesAdmin, TablesAdmin } from '../src/shared/dining';
import type { DishSaveResult } from '../src/shared/dishes';
import { diningTest } from './dining-setup';
import { ensureDish, ensureStation, findDish, offDish, offStation } from './dish-fixture';
import { expectFits } from './fits';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

// 菜品管理只在开了餐饮功能时显示（「← 回到…」也在里面）。同一通道里先跑的 dining-817 结束时会关掉餐饮：
// 这里先开，用完照原样还回去（#610 CI 分通道时发现，与它在不在同一通道无关）
const test = diningTest();

test.describe('8.2.4 餐饮后台', () => {
  test('建房型（低消 + 中消按人数）→ 列表写明低消与中消；餐饮设置里「去菜品管理改」点过去、再回来', async ({ page }) => {
    await login(page, 'linlan');
    const name = `E2E${randomUUID().slice(0, 4)}`;
    await page.goto('/admin/dining/tables');
    await page.getByTestId('room-type-new').click();
    await page.getByTestId('room-type-name').fill(name);
    await page.getByTestId('room-type-min').fill('500');
    await page.getByTestId('room-type-mid').fill('300');
    await page.getByLabel('或人数不超过').fill('2');
    await page.getByTestId('room-type-save').click();
    await expect(page.getByTestId(`room-type-${name}`)).toContainText('低消 ¥500.00 · 中消 ¥300.00（2 人以下）');
    const admin = (await (await page.request.get('/api/admin/dining/tables')).json()) as TablesAdmin;
    expect(admin.roomTypes.find((r) => r.name === name)).toMatchObject({ chargeMode: 'min_spend', minSpend: 50000, midSpend: 30000, midMaxGuests: 2 });

    // 菜单配置第 1 批（店主 2026-12-10）：「餐饮规则」「档口与出品」合成「餐饮设置」一页
    await page.goto('/admin/dining/settings');
    await expect(page.getByTestId('dining-group-stations')).toHaveCount(0);
    await expect(page.getByTestId('dining-groups-editor')).toHaveCount(0);
    const jump = page.getByTestId('dining-rules-card').getByTestId('dish-manage-link');
    await expect(jump).toHaveText('去菜品管理改');
    await jump.click();
    await expect(page).toHaveURL(/\/admin\/dining\/dishes\?/);
    await expect(page.getByTestId('dishes-jump-back')).toHaveText('← 回到餐饮设置');
    await page.getByTestId('dishes-jump-back').click();
    await expect(page).toHaveURL(/\/admin\/dining\/settings$/);

    await expect(page.getByTestId('dining-service-fee')).toBeVisible();
    await expect(page.getByTestId('dining-return-window')).toHaveValue('30');
  });

  const JUMP = { station: 'E2E 跳转档口', dish: 'E2E 跳转试菜', set: 'E2E 跳转包房套餐' } as const;
  /** 收尾：两道菜下架、专用档口停用 */
  const jumpOff = async (owner: APIRequestContext) => {
    await offDish(owner, JUMP.set);
    await offDish(owner, JUMP.dish);
    await offStation(owner, JUMP.station);
  };

  test('餐饮设置里档口、出餐位置的「N 道菜」点过去就按它筛好；回来再点别的，照新的筛', async ({ page, diningOwner }, info) => {
    test.skip(info.project.name !== '门店电脑', '会建菜，只在门店电脑这一组执行一次');
    await login(page, 'linlan');
    try {
      await offDish(diningOwner, JUMP.set);
      await ensureDish(diningOwner, { name: JUMP.dish, stationId: await ensureStation(diningOwner, JUMP.station), slot: 'restaurant:餐饮', price: 2800 });

      // 出品档口后面的「1 道菜」：菜品管理里正好 1 行，写着按哪个档口筛的
      await page.goto('/admin/dining/settings');
      const station = page.getByTestId(`dining-station-${JUMP.station}`).getByTestId('dish-manage-link');
      await expect(station).toHaveText('1 道菜');
      await station.click();
      const rows = page.getByTestId('dishes-list').getByRole('listitem');
      await expect(page.getByTestId('dishes-at')).toContainText(`档口「${JUMP.station}」`);
      await expect(rows).toHaveCount(1);
      await expect(page.getByTestId(`dish-row-${JUMP.dish}`)).toBeVisible();

      // 回来点出餐位置后面的「N 道菜」：页签只藏不卸，也要照新的筛（不停在上一次的档口）
      await page.getByTestId('dishes-jump-back').click();
      await expect(page).toHaveURL(/\/admin\/dining\/settings$/);
      const { zones } = (await (await diningOwner.get('/api/admin/dining/zones')).json()) as DiningZonesAdmin;
      const zone = zones.find((z) => z.active)!;
      expect(zone.dishCount, `「${zone.name}」有几道菜`).toBeGreaterThan(0);
      const place = page.getByTestId(`dining-zone-${zone.name}`).getByTestId('dish-manage-link');
      await expect(place).toHaveText(`${zone.dishCount} 道菜`);
      await place.click();
      await expect(page.getByTestId('dishes-at')).toContainText(`出餐位置「${zone.name}」`);
      await expect(page.getByTestId('dishes-at')).not.toContainText(JUMP.station);
      await expect(rows).toHaveCount(zone.dishCount!);

      // 名字长的在手持点单机上折行，不撑出屏幕
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto(`/admin/dining/dishes?${new URLSearchParams({ station: String(await ensureStation(diningOwner, JUMP.station)), zone: String(zone.id) })}`);
      await expect(page.getByTestId('dishes-at')).toContainText(`档口「${JUMP.station}」、出餐位置「${zone.name}」`);
      await expectFits(page);

      // 标签点一下看全部
      await page.getByTestId('dishes-at').click();
      await expect(page.getByTestId('dishes-at')).toHaveCount(0);
    } finally {
      await jumpOff(diningOwner);
    }
  });

  test('包房菜品管理：同一道套餐点两次「去菜品管理改」，两次都打开它的编辑框', async ({ page, diningOwner }, info) => {
    test.skip(info.project.name !== '门店电脑', '会建菜，只在门店电脑这一组执行一次');
    await login(page, 'linlan');
    try {
      const stationId = await ensureStation(diningOwner, JUMP.station);
      const itemId = await ensureDish(diningOwner, { name: JUMP.dish, stationId, slot: 'restaurant:餐饮', price: 2800 });
      let set = await findDish(diningOwner, JUMP.set);
      if (!set) {
        const res = await diningOwner.post('/api/dining/dishes', {
          data: {
            clientKey: randomUUID(),
            name: JUMP.set,
            slot: 'restaurant:餐饮',
            stationId,
            prices: { standard: 88800 },
            combo: [{ itemId, quantity: 1 }],
            roomSet: { minGuests: 6, maxGuests: 8 },
          },
        });
        expect(res.ok(), await res.text()).toBe(true);
        set = ((await res.json()) as DishSaveResult).dish;
      } else if (!set.active) {
        const res = await diningOwner.post(`/api/dining/dishes/${set.id}/active`, { data: { clientKey: randomUUID(), active: true, rev: set.rev } });
        expect(res.ok(), await res.text()).toBe(true);
      }
      await page.goto('/admin/dining/room-sets');
      await page.getByTestId(`room-set-${set.id}`).click();
      for (const nth of ['第一次', '第二次']) {
        await page.getByTestId('room-set-sheet-note').getByTestId('dish-manage-link').click();
        await expect(page.getByRole('dialog', { name: `编辑菜品 · ${JUMP.set}` }), nth).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('dish-editor'), nth).toHaveCount(0);
        await page.getByTestId('dishes-jump-back').click();
        await expect(page).toHaveURL(/\/admin\/dining\/room-sets$/);
      }
    } finally {
      await jumpOff(diningOwner);
    }
  });
});
