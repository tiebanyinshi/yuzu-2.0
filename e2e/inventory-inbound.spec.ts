// 库存入库优化（店主 2026-12-07《库存入库功能优化需求说明》，docs/INBOUND.md）的浏览器验收：
//   ① 档案 → 货架：总仓加两个货架；
//   ② 收货不关联采购单（库管入库开着）：输入名称加一行，查不到时提示「物品未建档」；焦点在数量框时「扫」物料编号，
//      扫进来的字不落在数量框里，而是另加一行（P01 扫码防串、P03 每扫一次一行）；
//   ③ 没选货架时整单不能提交，提示第几行；勾选两行批量指定货架，再单独改第 2 行，确认入库；
//   ④ 库存 → 按货架筛：第 1 个货架上有这次入的数量。
// 依赖演示数据（seed-demo 与 seed-inventory-demo：店主 linlan，密码 yuzu2026）。只收别的用例不用的棉签小包（M006）、一次性内裤（M007），
// 不改别的用例要看的「上次价格」。会登记单据、加货架，只在门店电脑尺寸执行；
// 结束时（含失败）把这次加的货架停用：总仓没有在用的货架时收货不要求选货架，别的用例照旧。
import { expect, test, type Page } from '@playwright/test';
import { swipe } from './card-reader';
import { passPortal } from './portal';
import { addReceiptPhoto } from './receipt-photo';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|ERP 导航/ })).toBeVisible({ timeout: 30_000 });
}

interface ShelfJson {
  id: number;
  warehouseId: number;
  code: string;
  name: string;
  active: boolean;
}

test.describe('库存入库优化（2026-12-07）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会登记单据的流程只在门店电脑尺寸执行一次');

  test('货架档案 → 不关联采购单收货（查找、扫码加行、批量指定货架）→ 按货架查库存', async ({ page }) => {
    test.setTimeout(120_000);
    const tag = String(Date.now()).slice(-5);
    const codes = [`E${tag}A`, `E${tag}B`];
    await login(page);
    try {
      // ① 档案 → 货架
      await page.goto('/inventory/master');
      await page.getByRole('radio', { name: '货架' }).click();
      for (const code of codes) {
        await page.getByTestId('shelf-code').fill(code);
        await page.getByLabel('新货架说明').fill('E2E');
        await page.getByTestId('shelf-add').click();
        await expect(page.getByTestId('shelf-list')).toContainText(code);
      }
      const shelves = ((await (await page.request.get('/api/inventory/shelves')).json()) as ShelfJson[]).filter((s) => codes.includes(s.code));
      expect(shelves).toHaveLength(2);
      const s1 = shelves.find((s) => s.code === codes[0])!;
      const s2 = shelves.find((s) => s.code === codes[1])!;

      // ② 收货：不关联采购单
      await page.goto('/inventory/new/receipt');
      await page.locator('#supplier').selectOption({ index: 2 });
      await expect(page.getByTestId('receipt-po')).toHaveValue('');
      await expect(page.getByTestId('receipt-po').locator('option').first()).toHaveText('不关联采购单');
      const picker = page.getByLabel('添加物料');
      await picker.fill(`没有这个物品${tag}`);
      await expect(page.getByTestId('inbound-not-found')).toContainText('物品未建档，请先到物品档案建档');
      await expect(page.getByTestId('inbound-create-material')).toBeVisible();
      await picker.fill('棉签');
      await expect(page.getByTestId('inbound-option').first()).toContainText('M006');
      await page.keyboard.press('Enter');
      // 焦点已经在第 1 行的送达数量（填数量用 fill：不发按键，不会和后面的扫码连成一串）
      const qty = page.getByRole('textbox', { name: /^送达数量/ });
      await expect(qty.first()).toBeFocused();
      await qty.first().fill('3');
      // 扫码枪：焦点在数量框里扫物料编号。扫进去的字要撤回，改成另加一行，焦点到新行的数量
      await swipe(page, 'M007');
      await expect(page.getByTestId('receipt-place')).toHaveCount(2);
      await expect(qty.first()).toHaveValue('3');
      await expect(qty.nth(1)).toBeFocused();
      await qty.nth(1).fill('1');
      await page
        .getByLabel(/^单价（元\//)
        .nth(0)
        .fill('12.5');
      await page
        .getByLabel(/^单价（元\//)
        .nth(1)
        .fill('20');
      await addReceiptPhoto(page);

      // ③ 没选货架：整单不能提交，列出行号
      await expect(page.getByText(/第 1、2 行需要修改：请选货架/)).toBeVisible();
      await expect(page.getByRole('button', { name: /确认收货/ })).toBeDisabled();
      await page.getByLabel('全选明细行').check();
      await page.getByTestId('batch-shelf-select').selectOption(String(s1.id));
      await expect(page.getByTestId('receipt-shelf').nth(0)).toHaveValue(String(s1.id));
      await expect(page.getByTestId('receipt-shelf').nth(1)).toHaveValue(String(s1.id));
      await page.getByTestId('receipt-shelf').nth(1).selectOption(String(s2.id));
      await expect(page.getByTestId('receipt-warehouse').first()).toContainText('总仓');
      await page.getByRole('button', { name: /确认收货/ }).click();
      await expect(page.getByRole('heading', { name: '库管入库已生效' })).toBeVisible();
      await page.getByRole('button', { name: '查看单据' }).click();
      await expect(page.getByTestId('doc-line-shelf').first()).toContainText(s1.code);
      await expect(page.getByTestId('doc-line-shelf').nth(1)).toContainText(s2.code);

      // ④ 库存 → 按货架
      await page.goto(`/inventory/stock?shelf=${s1.id}`);
      await expect(page.getByTestId('shelf-select')).toHaveValue(String(s1.id));
      const list = page.getByRole('list', { name: '物料库存' });
      await expect(list.getByRole('button')).toHaveCount(1);
      await expect(list).toContainText('棉签小包');
      await expect(list.getByTestId('shelf-qty')).toContainText('这个货架');
      await page.getByTestId('shelf-select').selectOption(String(s2.id));
      await expect(list).toContainText('一次性内裤');
    } finally {
      const all = (await (await page.request.get('/api/inventory/shelves?all=1')).json()) as ShelfJson[];
      for (const s of all.filter((x) => codes.includes(x.code) && x.active)) {
        const res = await page.request.put(`/api/inventory/shelves/${s.id}`, { data: { code: s.code, name: s.name, active: false } });
        expect(res.ok(), await res.text()).toBe(true);
      }
    }
  });
});
