// 库存入库优化（店主 2026-12-07《库存入库功能优化需求说明》，docs/INBOUND.md）的浏览器验收：
//   ① 按采购单收货：扫码找到已有行，删行后支持搜索与扫码加回，查不到时提示「物品未建档」，
//      扫进来的字不落在数量框里（P01 扫码防串）；
//   ② 勾选两行批量填货架位置，再单独改第 2 行，确认入库；货架位置是一段选填的说明文字
//      （店主 2026-12-08：不建货架档案、选填），单据详情上显示；
//   ③ 库存 → 按货架筛：第 1 个位置上有这次入的数量。
//   ④ 同一供应商的两张采购单一起收、明细逐行选仓、与采购单对不上的提醒（店主 2026-12-12，docs/INBOUND.md 第 7 节）：
//      第 2 张从「再加一张」选进来，第 2 行改进部门小仓（表头变成「不选」），删掉第 1 行提醒「没在明细里」、一键加回来，
//      少收提醒「部分到货」、勾「已核对」才能确认；提交后按采购单 × 仓生成两张收货单。
// 依赖演示数据（seed-demo 与 seed-inventory-demo：店主 linlan，密码 yuzu2026）。只收别的用例不用的棉签小包（M006）、一次性内裤（M007），
// 不改别的用例要看的「上次价格」。会登记单据，只在门店电脑尺寸执行；货架位置带时间戳，重跑不撞。
import { expect, test, type Page } from '@playwright/test';
import { swipe } from './card-reader';
import { loginToMainOrErp as login } from './portal';
import { addReceiptPhoto } from './receipt-photo';

const getJson = async <T>(page: Page, url: string) => (await (await page.request.get(url)).json()) as T;

test.describe('库存入库优化（2026-12-07）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会登记单据的流程只在门店电脑尺寸执行一次');

  test('按采购单收货（查找、扫码加行、批量填货架位置）→ 按货架查库存', async ({ page }) => {
    test.setTimeout(120_000);
    const tag = String(Date.now()).slice(-5);
    const places = [`E${tag} 干货架一层`, `E${tag} 冷库二层`];
    await login(page, 'linlan');
    const me = await getJson<{ calendarToday: string }>(page, '/api/auth/me');
    const supplier = (await getJson<{ id: number; code: string }[]>(page, '/api/inventory/suppliers')).find((s) => s.code === 'S001')!;
    const mats = await getJson<{ id: number; code: string }[]>(page, '/api/inventory/materials');
    const poRes = await page.request.post('/api/purchase-orders', {
      data: {
        clientKey: crypto.randomUUID(),
        supplierId: supplier.id,
        orderDate: me.calendarToday,
        approveNow: true,
        lines: [
          { materialId: mats.find((m) => m.code === 'M006')!.id, purchaseQtyMilli: 3000, priceCents: 1250 },
          { materialId: mats.find((m) => m.code === 'M007')!.id, purchaseQtyMilli: 1000, priceCents: 2000 },
        ],
      },
    });
    expect(poRes.status(), await poRes.text()).toBe(201);
    const po = (await poRes.json()).po as { id: number };

    // ① 已带出的行保留人工数量；删掉的行还能通过搜索与扫码接回。
    await page.goto(`/inventory/new/receipt?po=${po.id}`);
    await expect(page.getByRole('button', { name: '存草稿' })).toBeVisible();
    await expect(page.getByTestId('receipt-place')).toHaveCount(2);
    const qty = page.getByRole('textbox', { name: /^送达数量/ });
    await qty.first().fill('2');
    await qty.nth(1).focus();
    await swipe(page, 'M006');
    await expect(qty.first()).toBeFocused();
    await expect(qty.first()).toHaveValue('2');
    await expect(qty).toHaveCount(2);
    await page.getByRole('button', { name: '删除这一行' }).first().click();
    await page.getByRole('button', { name: '删除这一行' }).first().click();
    await expect(page.getByTestId('receipt-place')).toHaveCount(0);
    const picker = page.getByLabel('添加物料');
    await picker.fill(`没有这个物品${tag}`);
    await expect(page.getByTestId('inbound-not-found')).toContainText('物品未建档，请先到物品档案建档');
    await expect(page.getByTestId('inbound-create-material')).toBeVisible();
    await picker.fill('棉签');
    await expect(page.getByTestId('inbound-option').first()).toContainText('M006');
    await page.keyboard.press('Enter');
    // 焦点已经在第 1 行的送达数量（填数量用 fill：不发按键，不会和后面的扫码连成一串）
    await expect(qty.first()).toBeFocused();
    await qty.first().fill('3');
    // 扫码枪：焦点在数量框里扫物料编号。扫进去的字要撤回，改成另加一行，焦点到新行的数量
    await swipe(page, 'M007');
    await expect(page.getByTestId('receipt-place')).toHaveCount(2);
    await expect(qty.first()).toHaveValue('3');
    await expect(qty.nth(1)).toBeFocused();
    await qty.nth(1).fill('1');
    await addReceiptPhoto(page);

    // ② 货架位置选填：没填也能提交；勾选两行批量填，再单独改第 2 行
    await expect(page.getByRole('button', { name: /确认收货/ })).toBeEnabled();
    await page.getByLabel('全选明细行').check();
    await page.getByTestId('batch-shelf-input').fill(places[0]!);
    await page.getByTestId('batch-shelf-apply').click();
    await expect(page.getByTestId('receipt-shelf').nth(0)).toHaveValue(places[0]!);
    await expect(page.getByTestId('receipt-shelf').nth(1)).toHaveValue(places[0]!);
    await page.getByTestId('receipt-shelf').nth(1).fill(places[1]!);
    await expect(page.getByTestId('receipt-warehouse').first()).toContainText('总仓');
    await page.getByRole('button', { name: /确认收货/ }).click();
    await expect(page.getByRole('heading', { name: '收货入库已生效' })).toBeVisible();
    await page.getByRole('button', { name: '查看单据' }).click();
    await expect(page.getByTestId('doc-line-shelf').first()).toContainText(`货架 ${places[0]}`);
    await expect(page.getByTestId('doc-line-shelf').nth(1)).toContainText(`货架 ${places[1]}`);

    // ③ 库存 → 按货架
    await page.goto(`/inventory/stock?shelf=${encodeURIComponent(places[0]!)}`);
    await expect(page.getByTestId('shelf-select')).toHaveValue(places[0]!);
    const list = page.getByRole('list', { name: '物料库存' });
    await expect(list.getByRole('button')).toHaveCount(1);
    await expect(list).toContainText('棉签小包');
    await expect(list.getByTestId('shelf-qty')).toContainText('这个货架');
    await page.getByTestId('shelf-select').selectOption(places[1]!);
    await expect(list).toContainText('一次性内裤');
  });

  test('同一供应商两张采购单一起收、逐行选仓、与采购单对不上的提醒 → 按采购单 × 仓生成两张收货单', async ({ page }) => {
    test.setTimeout(120_000);
    await login(page, 'linlan');
    const me = await getJson<{ calendarToday: string }>(page, '/api/auth/me');
    const supplier = (await getJson<{ id: number; code: string }[]>(page, '/api/inventory/suppliers')).find((s) => s.code === 'S001')!;
    const mats = await getJson<{ id: number; code: string }[]>(page, '/api/inventory/materials');
    // 两张单都买同一个物料，沿用上一条的采购价。
    const makePo = async () => {
      const res = await page.request.post('/api/purchase-orders', {
        data: {
          clientKey: crypto.randomUUID(),
          supplierId: supplier.id,
          orderDate: me.calendarToday,
          approveNow: true,
          lines: [{ materialId: mats.find((m) => m.code === 'M006')!.id, purchaseQtyMilli: 1000, priceCents: 1250 }],
        },
      });
      expect(res.status(), await res.text()).toBe(201);
      return (await res.json()).po as { id: number; docNo: string };
    };
    const a = await makePo();
    const b = await makePo();

    await page.goto(`/inventory/new/receipt?po=${a.id}`);
    await expect(page.getByTestId('receipt-po-chip')).toHaveCount(1);
    await expect(page.getByTestId('receipt-place')).toHaveCount(1);
    // 再加一张（同一供应商）：带出第 2 张的行
    await page.getByTestId('receipt-po').selectOption(String(b.id));
    await expect(page.getByTestId('receipt-po-chip')).toHaveCount(2);
    await expect(page.getByTestId('receipt-place')).toHaveCount(2);
    await expect(page.getByTestId('receipt-place').nth(1)).toContainText(b.docNo);

    // 同一物料两张单都在收，必须选行，不能擅自改第一行或加成单外物品。
    const picker = page.getByLabel('添加物料');
    await picker.fill('M006');
    await picker.press('Enter');
    const choose = page.getByRole('dialog', { name: '选择采购行' });
    await expect(choose).toContainText(a.docNo);
    await choose.getByRole('button').filter({ hasText: b.docNo }).click();
    await expect(page.getByRole('textbox', { name: /^送达数量/ }).nth(1)).toBeFocused();
    await expect(page.getByTestId('receipt-place')).toHaveCount(2);

    await expect(picker).toHaveAttribute('aria-expanded', 'false');

    // 第 2 行改进部门小仓：表头「入库仓库」变成「不选」，第 1 行照旧进总仓
    const lineWh = page.getByTestId('receipt-warehouse');
    const dept = lineWh.nth(1).locator('option').nth(1);
    const deptName = (await dept.textContent())!.trim();
    await lineWh.nth(1).selectOption((await dept.getAttribute('value'))!);
    await expect(page.getByTestId('receipt-doc-warehouse')).toHaveValue('lines');
    await expect(lineWh.nth(0)).toHaveValue('1');

    // 删掉第 1 行：提醒采购单的那一行没在明细里，一键加回来（排到最后）
    await page.getByRole('button', { name: '删除这一行' }).first().click();
    await expect(page.getByTestId('receipt-po-diff-missing')).toContainText(a.docNo);
    await page.getByTestId('receipt-po-restore').click();
    await expect(page.getByTestId('receipt-po-check')).toHaveCount(0);
    await expect(page.getByTestId('receipt-place')).toHaveCount(2);

    // 少收：提醒部分到货，勾「已核对」才能确认收货
    await page
      .getByRole('textbox', { name: /^送达数量/ })
      .nth(1)
      .fill('0.5');
    await expect(page.getByTestId('receipt-po-diff-short')).toContainText('部分到货');
    await addReceiptPhoto(page);
    const confirm = page.getByRole('button', { name: /确认收货/ });
    await expect(confirm).toBeDisabled();
    await page.getByTestId('receipt-po-confirm').click();
    await expect(confirm).toBeEnabled();
    await confirm.click();

    const done = page.getByTestId('receipt-done-docs');
    await expect(done.getByRole('listitem')).toHaveCount(2);
    // 第 1 张进总仓（演示库里叫「后勤总库」），第 2 张进选的部门小仓
    await expect(done.getByRole('listitem').filter({ hasText: a.docNo })).not.toContainText(deptName);
    await expect(done.getByRole('listitem').filter({ hasText: b.docNo })).toContainText(deptName);
    // 单据详情列出同一次验收的另一张
    await done.getByRole('button').first().click();
    await expect(page.getByTestId('doc-receipt-group')).toBeVisible();
  });
});
