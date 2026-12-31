// 按摩及助浴项目分类统一收口（MC1–MC5，店主 2026-12-31，docs/MASSAGE_CATEGORY_UNIFICATION.md）浏览器端到端验收：
//   · MC5：/admin/catalog 页签收口（下线「技师项目正式表」，保留「项目分类」与快捷键 1–9）；
//   · MC2 / MC3：在「项目分类」新建房厅分类（room）与泡池助浴分类（pool_bath），设置对客展示名与快捷键，
//     在「房间 → 项目与房间」验证显式三态（默认不能做、无「不限/照价目表」）且浴区分类排除出矩阵；
//   · MC1 / MC5：在「全品类价目表」验证按摩辅助属性折叠区（力道/精油/热疗），在生效价目表新增按摩单品后自动弹出
//     「顺手勾选能做的技师」弹窗（按同分类置顶，支持勾选开通），并在「技师 → 技师名册」核验显式「全能 / 按勾选单品」开关与「全选本类 / 清空本类」。
// 账号：店主 linlan，密码 yuzu2026（仅独立演示库）。
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { CATEGORY_HOTKEYS } from '../src/shared/catalog';
import type { ItemRoomGroupsAdmin } from '../src/shared/item-room-groups';
import type { PriceCatalogEntry, PriceCatalogOverview } from '../src/shared/price-catalog';
import type { Catalog } from '../src/shared/types';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { restoreItemRoomGroupsAfterEach } from './item-room-groups-restore';
import { loginToMain as login } from './portal';

test.describe('按摩及助浴项目分类统一收口（MC1–MC5）', () => {
  pinBusinessDayAwayFromNow();
  restoreItemRoomGroupsAfterEach();

  test('项目分类元数据与三档场所隔离 → 房间矩阵显式三态 → 价目表新增单品顺手勾技师 → 技师纯单品界面', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '后台配置收口验收，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');

    const s = String(Date.now()).slice(-5);
    const roomGroupName = `E2E理疗${s}`;
    const bathGroupName = `E2E泡池${s}`;
    const newItemName = `E2E新建舒压${s}`;
    let createdEntryId: number | null = null;
    let activeSetId: number | null = null;
    let createdItemId: number | null = null;

    try {
      // 1. MC5：后台「价目与套餐」页签收口，已下线「技师项目正式表」，保留「项目分类」
      await page.goto('/admin/catalog');
      const subnav = page.getByTestId('subnav').getByRole('link');
      await expect(subnav).toHaveText(['消费项目', '全品类价目表', '项目分类', '门票', '畅玩券', '充值套餐']);

      // 2. MC2 / MC3 / MC5：进入「项目分类」，新建房厅分类（room）与泡池助浴分类（pool_bath），配置对客展示名与空余快捷键
      await page.goto('/admin/catalog/groups');
      await expect(page.getByTestId('item-groups')).toBeVisible();
      const beforeGroups = (await (await page.request.get('/api/admin/item-room-groups')).json()) as ItemRoomGroupsAdmin;
      const usedHotkeys = new Set(beforeGroups.groups.map((g) => g.hotkey).filter(Boolean));
      const freeHotkey = CATEGORY_HOTKEYS.find((k) => !usedHotkeys.has(k)) ?? null;

      await page.getByTestId('item-group-name').fill(roomGroupName);
      await page.getByTestId('item-group-venue-new').selectOption('room');
      await page.getByTestId('item-group-add').click();
      await expect(page.getByTestId(`item-group-${roomGroupName}`)).toContainText('房厅可排房');

      await page.getByTestId('item-group-name').fill(bathGroupName);
      await page.getByTestId('item-group-venue-new').selectOption('pool_bath');
      await page.getByTestId('item-group-add').click();
      await expect(page.getByTestId(`item-group-${bathGroupName}`)).toContainText('泡池助浴');

      // 打开「设置或删除」弹窗，设置对客展示名与快捷键（若演示库尚有空余数字键）
      await page.getByTestId(`item-group-edit-${roomGroupName}`).click();
      await page.getByTestId('item-group-edit-guest-name').fill('E2E对客理疗');
      if (freeHotkey) await page.getByTestId('item-group-edit-hotkey').selectOption(freeHotkey);
      await page.getByTestId('item-group-save').click();
      await expect(page.getByTestId(`item-group-${roomGroupName}`)).toContainText('对客显示：E2E对客理疗');
      if (freeHotkey) await expect(page.getByTestId(`item-group-${roomGroupName}`)).toContainText(`快捷键 ${freeHotkey}`);

      // 3. MC2 / MC4：切到「房间 → 项目与房间」核验显式三态（默认不能做、无「不限/照价目表」）且浴区分类排除出矩阵
      await page.goto('/admin/rooms/items');
      const matrix = page.getByTestId('room-item-matrix');
      await expect(matrix).toBeVisible();
      await expect(matrix).not.toContainText('照价目表');
      await expect(matrix.getByTestId(`rim-row-${roomGroupName}`)).toBeVisible();
      await expect(matrix.getByTestId(`rim-row-${bathGroupName}`)).toHaveCount(0);
      const firstCell = matrix.locator(`[data-testid^="rim-cell-"][data-testid$="-${roomGroupName}"]`).first();
      if ((await firstCell.count()) > 0) await expect(firstCell).toHaveValue('no');

      // 4. MC1 / MC5：进入「全品类价目表」，若当前存在生效价目表，新增按摩单品验证辅助属性折叠区与「顺手勾选能做的技师」弹窗
      const ov = (await (await page.request.get('/api/admin/price-catalog')).json()) as PriceCatalogOverview;
      if (ov.active) {
        activeSetId = ov.active.id;
        await page.goto('/admin/catalog/full');
        const root = page.getByTestId('price-catalog');
        await expect(root).toBeVisible();
        await root.getByTestId('price-catalog-add').click();
        await page.getByTestId('price-entry-sheet').selectOption('massage');
        await page.getByTestId('price-entry-section').selectOption({ label: roomGroupName });
        await page.getByTestId('price-entry-name').fill(newItemName);
        await page.getByTestId('price-entry-price').fill('398');
        await expect(page.getByTestId('price-entry-aux')).toBeVisible();
        await page.getByTestId('price-entry-save').click();

        const quickDialog = page.getByTestId('quick-assign-tech-dialog');
        await expect(quickDialog).toBeVisible();
        const firstTechBtn = quickDialog.locator('[data-testid^="quick-assign-tech-"]:not([disabled])').first();
        if ((await firstTechBtn.count()) > 0) await firstTechBtn.click();
        await page.getByTestId('quick-assign-tech-save').click();
        await expect(quickDialog).toHaveCount(0);

        const setDetail = (await (await page.request.get(`/api/admin/price-catalog/sets/${activeSetId}`)).json()) as { entries: PriceCatalogEntry[] };
        createdEntryId = setDetail.entries.find((e) => e.name === newItemName && e.active)?.id ?? null;
        const catalog = (await (await page.request.get('/api/catalog?all=1')).json()) as Catalog;
        createdItemId = catalog.items.find((i) => i.name === newItemName && i.active)?.id ?? null;
      }

      // 5. MC1：进入「技师 → 技师名册」核验新建/编辑技师弹窗具备显式「按勾选单品 / 全能」开关与「全选本类 / 清空本类」按钮
      await page.goto('/admin/technicians/roster');
      await expect(page.getByTestId('technician-roster')).toBeVisible();
      await page.getByTestId('technician-new').click();
      await expect(page.getByTestId('technician-all-items')).toBeVisible();
      await expect(page.getByTestId('technician-skills')).toBeVisible();
      const wholeBtn = page.locator('[data-testid^="skill-whole-"]').first();
      if ((await wholeBtn.count()) > 0) {
        await expect(wholeBtn).toHaveText('全选本类');
        await wholeBtn.click();
        await expect(wholeBtn).toHaveText('清空本类');
      }
      await page.keyboard.press('Escape');
    } finally {
      if (activeSetId && createdEntryId) {
        const setDetail = (await (await page.request.get(`/api/admin/price-catalog/sets/${activeSetId}`)).json()) as { entries: PriceCatalogEntry[] };
        const cur = setDetail.entries.find((e) => e.id === createdEntryId);
        if (cur?.active) {
          await page.request.post(`/api/admin/price-catalog/entries/${createdEntryId}/active`, {
            data: { opKey: randomUUID(), version: cur.version, active: false, reason: 'E2E 收尾停用' },
          });
        }
      }
      if (createdItemId) {
        const catalog = (await (await page.request.get('/api/catalog?all=1')).json()) as Catalog;
        const item = catalog.items.find((i) => i.id === createdItemId);
        if (item?.active) {
          await page.request.put(`/api/items/${createdItemId}`, {
            data: { name: item.name, category: item.category, durationMinutes: item.durationMinutes ?? 60, technicianRequired: true, price: item.price, active: false },
          });
        }
      }
    }
  });
});
