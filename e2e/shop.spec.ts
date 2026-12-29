// 采购商城（8.1.32，docs/MALL_V8132.md）：店主建两家供应商的报价并审核上架 → 在商城里比价、加清单、提交 → 我的采购需求看到这张单；
// 自主申请；没有报价的物品按物品下单（ES38）；SKU 维护页（店主 2026-12-10 起在信息管理，/erp/shop/skus 跳过去）；SKU 批量导入（8.3.60）。只在门店电脑尺寸跑一次（会写数据：SKU 与需求单）。
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';
import { pickNth } from './pick-item';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
}

test.describe('采购商城', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会写数据的流程只在门店电脑尺寸执行一次');

  test('比价 → 加清单 → 提交 → 我的采购需求；自主申请；SKU 维护', async ({ page }) => {
    await login(page);
    const stamp = Date.now().toString(36);
    // 准备：两家供应商的报价，店主自己提交、自己审核上架（店主可以）
    const mats = (await (await page.request.get('/api/inventory/materials')).json()) as { id: number; active: boolean; tracked: boolean }[];
    const sups = (await (await page.request.get('/api/inventory/suppliers')).json()) as { id: number; active: boolean; admission: string }[];
    const mat = mats.find((m) => m.active && m.tracked)!;
    const ok = sups.filter((s) => s.active && s.admission === 'approved').slice(0, 2);
    expect(ok.length).toBe(2);
    const today = ((await (await page.request.get('/api/auth/me')).json()) as { calendarToday: string }).calendarToday;
    const valid = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`;
    const skuIds: number[] = [];
    for (const [i, s] of ok.entries()) {
      const r = await page.request.post('/api/erp/shop/skus', {
        data: {
          materialId: mat.id,
          supplierId: s.id,
          skuCode: `E2E-${stamp}-${i}`,
          priceCents: 1000 + i * 100,
          taxRateBp: 1300,
          moqMilli: 2000,
          leadDays: 3,
          freightCents: 0,
          validUntil: valid,
          storeIds: [],
        },
      });
      expect(r.status()).toBe(201);
      const id = ((await r.json()) as { id: number }).id;
      expect((await page.request.post(`/api/erp/shop/skus/${id}/submit`, { data: {} })).ok()).toBe(true);
      expect((await page.request.post(`/api/erp/shop/skus/${id}/approve`, { data: {} })).ok()).toBe(true);
      skuIds.push(id);
    }

    // 商城首页 → 比价
    await page.goto('/erp/shop');
    await expect(page.getByTestId('shop-home')).toBeVisible();
    await page.getByTestId(`shop-item-${mat.id}`).click();
    await expect(page.getByTestId(`shop-offer-${skuIds[0]}`)).toContainText('可采购');
    await expect(page.getByTestId(`shop-offer-${skuIds[1]}`)).toBeVisible();
    // 低于起订量加不进去
    await page.locator(`#shop-qty-${skuIds[0]}`).fill('1');
    await page.getByTestId(`shop-add-${skuIds[0]}`).click();
    await expect(page.getByText(/数量不能低于起订量/)).toBeVisible();
    await page.locator(`#shop-qty-${skuIds[0]}`).fill('3');
    await page.getByTestId(`shop-add-${skuIds[0]}`).click();
    await expect(page.getByText('已加入采购清单（3', { exact: false })).toBeVisible();

    // 清单 → 提交
    await page
      .getByTestId('shop-tabs')
      .getByRole('link', { name: /采购清单/ })
      .click();
    await expect(page.getByTestId(`shop-cart-line-${skuIds[0]}`)).toBeVisible();
    // 3 × 10.00 ×1.13 = 33.90
    await expect(page.getByTestId('shop-cart-total')).toContainText('33.90');
    await page.getByTestId('shop-to-checkout').click();
    // 第 1 步：采购业务信息（店主没有所属部门：替一个部门提，与 ERP 填单页一样）
    await page.locator('#shop-dept').selectOption({ index: 1 });
    if (!(await page.locator('#shop-entity').inputValue())) await page.locator('#shop-entity').selectOption({ index: 1 });
    await page.locator('#shop-budget').fill('E2E 预算');
    await page.getByTestId('shop-checkout-next').click();
    // 第 2 步：交付要求
    await page.locator('#shop-needby').fill(today);
    await page.locator('#shop-address').fill('本店仓库');
    await page.getByTestId('shop-priority-high').click();
    await page.getByTestId('shop-checkout-next').click();
    // 第 3 步：提交前确认 + 审批路由预览
    await expect(page.getByTestId('shop-route-preview-nodes')).toBeVisible();
    await page.getByTestId('shop-submit').click();
    await expect(page.getByTestId('shop-request-detail')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('shop-request-detail')).toContainText('XQ');
    await expect(page.getByTestId('shop-request-detail')).toContainText('E2E 预算');

    // 我的采购需求里有它；清单已清空
    await page.getByTestId('shop-tabs').getByRole('link', { name: '我的采购需求' }).click();
    await expect(page.getByTestId('shop-mine')).toBeVisible();
    await page
      .getByTestId('shop-tabs')
      .getByRole('link', { name: /采购清单/ })
      .click();
    await expect(page.getByTestId('shop-cart-empty')).toBeVisible();

    // 自主申请
    await page.getByTestId('shop-tabs').getByRole('link', { name: '自主申请' }).click();
    await page.locator('#sc-name').fill(`E2E 定制物品 ${stamp}`);
    await page.locator('#sc-details').fill('规格：蓝色，30cm');
    await page.locator('#sc-reason').fill('E2E 测试用');
    await page.locator('#shop-budget').fill('E2E 预算');
    await page.locator('#shop-needby').fill(today);
    await page.locator('#shop-address').fill('本店仓库');
    // 店主没有所属部门：替一个部门提（与 ERP 填单页一样）
    await page.locator('#shop-dept').selectOption({ index: 1 });
    if (!(await page.locator('#shop-entity').inputValue())) await page.locator('#shop-entity').selectOption({ index: 1 });
    await page.getByTestId('shop-custom-submit').click();
    await expect(page.getByTestId('shop-request-detail')).toContainText(`E2E 定制物品 ${stamp}`, { timeout: 20_000 });

    // SKU 维护：店主 2026-12-10 起在「信息管理」（商城的页签里没有了），报价是「SKU 维护」里的「供应商报价」；店主看得到
    await page.goto('/erp/info');
    await page.getByRole('radiogroup', { name: 'SKU 维护的视图' }).getByRole('radio', { name: '供应商报价' }).click();
    await expect(page.getByTestId(`shop-sku-${skuIds[0]}`)).toContainText('已上架');
    // 用完停掉，免得重复执行时清单里报价越来越多
    for (const id of skuIds) await page.request.post(`/api/erp/shop/skus/${id}/disable`, { data: {} });
  });

  // 店主 2026-12-11 ES37：物品资料里的物品都进商城，没有报价的写「暂无报价」（docs/ERP_SUPPLY_1209.md 第 19 节）；
  // 店主 2026-12-12 ES38：已录入的物品没有报价、没有库存也直接下单，不用自主申请，提交后先核库（第 20 节）
  test('没有报价的物品（ES37 / ES38）：商城里搜得到、写「暂无报价」→ 卡片上直接加清单 → 商品页按物品下单改数量 → 清单单列、价格待定、数量合在一起', async ({ page }) => {
    await login(page);
    const stamp = Date.now().toString(36).slice(-6).toUpperCase();
    const code = `ES38${stamp}`;
    const name = `E2E 没报价 ${stamp}`;
    const r = await page.request.post('/api/inventory/materials', {
      data: { code, name, category: 'E2E/没报价', specification: '500g/袋', inventoryUnit: '袋', purchaseUnit: '袋', purchaseFactorMilli: 1000 },
    });
    expect(r.status()).toBe(201);
    const id = ((await r.json()) as { id: number }).id;
    await page.goto('/erp/shop');
    await page.getByTestId('shop-search').fill(code);
    const card = page.getByTestId(`shop-item-${id}`);
    await expect(card).toContainText('暂无报价');
    await expect(page.getByTestId(`shop-card-meta-${id}`)).toHaveText('还没有供应商报价');
    // 卡片上直接加 1 袋（不再是自主申请）
    await page.getByTestId(`shop-add-material-${id}`).click();
    // 商品页：写明没有报价，给「按物品下单」；店主能维护报价，多一个「去加报价」
    await card.click();
    await expect(page.getByTestId('shop-item-no-quote')).toBeVisible();
    await expect(page.getByTestId('shop-item-add-quote')).toBeVisible();
    await page.getByTestId('shop-item-order').click();
    await page.getByTestId('shop-material-qty').fill('2');
    await page.getByTestId('shop-add-material').click();
    // 清单：按物品下单单列一组，数量合在一起（1 + 2 = 3 袋），价格待定
    await page.goto('/erp/shop/cart');
    const row = page.getByTestId(`shop-cart-material-${id}`);
    await expect(row).toContainText(name);
    await expect(row).toContainText('价格待定');
    await expect(page.getByTestId(`shop-cart-material-qty-${id}`)).toHaveValue('3');
  });

  test('SKU 批量导入（8.3.60）：选 CSV → 预览分能建、有问题 → 写入建成草稿，列表里看得到', async ({ page }) => {
    await login(page);
    const stamp = Date.now().toString(36);
    const mats = (await (await page.request.get('/api/inventory/materials')).json()) as { code: string; active: boolean; tracked: boolean }[];
    const sups = (await (await page.request.get('/api/inventory/suppliers')).json()) as { code: string; active: boolean }[];
    const mat = mats.find((m) => m.active && m.tracked)!;
    const sup = sups.find((s) => s.active)!;
    const today = ((await (await page.request.get('/api/auth/me')).json()) as { calendarToday: string }).calendarToday;
    const valid = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`;
    const csv = ['SKU编码,物料编码,供应商编码,未税单价（元）,价格有效期至', `IMP-${stamp},${mat.code},${sup.code},12.5,${valid}`, `IMP-${stamp}-X,NOPE,${sup.code},12.5,${valid}`].join('\n');
    await page.goto('/erp/shop/skus');
    await page.getByTestId('shop-sku-import-btn').click();
    await expect(page.getByTestId('shop-sku-import-template')).toHaveAttribute('href', '/api/erp/shop/sku-imports/template');
    await page.getByTestId('shop-sku-import-file').setInputFiles({ name: 'sku.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
    await page.getByTestId('shop-sku-import-preview').click();
    const result = page.getByTestId('shop-sku-import-result');
    await expect(result).toContainText('共 2 行');
    await expect(result).toContainText('能建 1');
    await expect(page.getByTestId('shop-sku-import-failed')).toContainText('NOPE');
    await page.getByTestId('shop-sku-import-apply').click();
    await expect(page.getByTestId('shop-sku-import-history')).toContainText('建了 1 条（草稿）');
    await page.getByRole('dialog').getByRole('button', { name: '关闭' }).last().click();
    await expect(page.getByTestId('shop-skus')).toContainText(`IMP-${stamp}`);
  });

  // 2026-12-09 需求 1：采购商城的「物料主档」与物料档案去重，商品图在物料档案里编辑物料时换（docs/ERP_SUPPLY_1209.md）
  test('商品图（8.1.50）：物料档案里传一张图、保存 → 商城卡片与商品页都换上这张图', async ({ page }) => {
    await login(page);
    const cat = (await (await page.request.get('/api/erp/shop/catalog')).json()) as { items: { material: { id: number; code: string; name: string; imageIds: number[] } }[] };
    const item = cat.items[0];
    expect(item, '前一条用例上架过报价，目录里应该有东西').toBeTruthy();
    const id = item!.material.id;
    // 先清空（重复跑时从没有图开始）
    await page.request.put(`/api/erp/shop/materials/${id}/images`, { data: { imageIds: [], expectedImageIds: item!.material.imageIds, clientKey: crypto.randomUUID() } });
    // 旧地址跳到物料档案
    await page.goto('/erp/shop/materials');
    // 物料档案 2026-12-09 挪进「信息管理」（需求 4），2026-12-10 并进第一个页签「SKU 维护」的物品资料
    await expect(page).toHaveURL(/\/erp\/info$/);
    await page.getByLabel('搜索物品资料').fill(item!.material.code);
    await page.getByText(item!.material.name, { exact: true }).first().click();
    const box = page.getByTestId('shop-mat-images');
    await expect(box).toContainText('商品图');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    await page.getByTestId('shop-mat-images-add-input').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: png });
    await expect(box.locator('img')).toHaveCount(1);
    await page.getByTestId('shop-mat-images-save').click();
    await expect(page.getByText('商品图已保存')).toBeVisible();
    // 商城：卡片的封面是这张图（不是占位）
    await page.goto('/erp/shop');
    const card = page.getByTestId(`shop-item-${id}`);
    await expect(card.locator('img')).toHaveAttribute('src', /\/api\/erp\/shop\/images\/\d+$/);
    await card.click();
    await expect(page.getByTestId('shop-gallery').locator('img')).toHaveAttribute('src', /\/api\/erp\/shop\/images\/\d+$/);
    // 收尾：清空，别影响别的用例
    const now = (await (await page.request.get('/api/erp/shop/catalog')).json()) as { items: { material: { id: number; imageIds: number[] } }[] };
    const cur = now.items.find((i) => i.material.id === id)!.material.imageIds;
    expect((await page.request.put(`/api/erp/shop/materials/${id}/images`, { data: { imageIds: [], expectedImageIds: cur, clientKey: crypto.randomUUID() } })).ok()).toBe(true);
  });

  test('试点（8.1.51）：定制申请 → 退回 → 在原单补资料重提 → 采购接单、记成交方案 → 部门确认方案', async ({ page }) => {
    await login(page);
    const stamp = Date.now().toString(36);
    const today = ((await (await page.request.get('/api/auth/me')).json()) as { calendarToday: string }).calendarToday;
    await page.goto('/erp/shop/custom');
    await page.getByTestId('sc-kind-custom').click();
    await page.locator('#sc-name').fill(`E2E 易拉宝 ${stamp}`);
    await page.locator('#sc-size').fill('80×200cm');
    await page.locator('#sc-material').fill('PP 合成纸');
    await page.locator('#sc-craft').fill('四色印刷');
    await page.locator('#sc-drawing').fill('https://example.com/e2e-v1.pdf');
    await page.getByTestId('sc-sample').check();
    await page.locator('#sc-reason').fill('店庆活动');
    await page.locator('#shop-budget').fill('E2E 品牌物料');
    await page.locator('#shop-needby').fill(today);
    await page.locator('#shop-address').fill('总店前台');
    await page.locator('#shop-dept').selectOption({ index: 1 });
    if (!(await page.locator('#shop-entity').inputValue())) await page.locator('#shop-entity').selectOption({ index: 1 });
    await expect(page.getByTestId('shop-custom-submit')).toHaveText('提交定制申请');
    await page.getByTestId('shop-custom-submit').click();
    const detail = page.getByTestId('shop-request-detail');
    await expect(detail).toContainText(`E2E 易拉宝 ${stamp}`, { timeout: 20_000 });
    await expect(detail).toContainText('80×200cm');
    await expect(detail).toContainText('需要先打样');
    const id = Number(/\/erp\/shop\/mine\/(\d+)/.exec(page.url())![1]);

    // 采购退回（8.2.6：逐项标「本次必补」）：部门在原单上只补必补项、重新提交（单号不变，存 V2）
    const lineId = ((await (await page.request.get(`/api/erp/shop/requests/${id}`)).json()) as { lines: { id: number }[] }).lines[0]!.id;
    const fixItems = [{ lineId, field: 'details', requirement: '写清画面用哪一版' }];
    expect((await page.request.post(`/api/erp/requests/${id}/return`, { data: { reason: '请补设计稿说明', fixItems } })).ok()).toBe(true);
    await page.reload();
    await expect(page.getByTestId('shop-resubmit-notice')).toContainText('请补设计稿说明');
    await expect(page.getByTestId('shop-resubmit-notice')).toContainText('本次必补 1 项');
    await page.getByTestId('shop-resubmit-open').click();
    const panel = page.getByTestId('shop-resubmit');
    await expect(page.getByTestId('shop-resubmit-mode-fix')).toHaveAttribute('aria-checked', 'true');
    await expect(panel.getByTestId('shop-fix-fields')).toContainText('写清画面用哪一版');
    await panel.getByTestId('shop-fix-fields').locator('textarea').first().fill('画面按品牌部 11 月版');
    await expect(page.getByTestId('shop-resubmit-send')).toHaveText('补齐后重新提交');
    await page.getByTestId('shop-resubmit-send').click();
    await expect(page.getByText('已补好资料、重新提交')).toBeVisible();
    await expect(page.getByTestId('shop-resubmit-notice')).toHaveCount(0);
    await expect(detail).toContainText('画面按品牌部 11 月版');
    await expect(page.getByTestId('shop-versions')).toContainText('V2');
    await expect(page.getByTestId('shop-fix-history')).toContainText('补的：画面按品牌部 11 月版');

    // 采购接单、记成交方案；部门（这里店主替部门）确认
    await page.getByTestId('shop-claim').click();
    await expect(page.getByTestId('shop-sourcing-owner')).toContainText('在跟进');
    await page.getByTestId('shop-quote-add').click();
    await pickNth(page, 'shop-quote-supplier');
    await page.locator('#qf-price').fill('120');
    await page.locator('#qf-lead').fill('5');
    await page.locator('#qf-plan').fill('PP 合成纸 + 铝合金架，先出一张样');
    await page.getByTestId('shop-quote-save').click();
    const quote = page.locator('li[data-testid^="shop-quote-"]').filter({ hasText: '先出一张样' }).first();
    await expect(quote).toContainText('交期约 5 天');
    await quote.locator('[data-testid^="shop-quote-confirm-"]').click();
    await expect(quote).toContainText('部门已确认');
  });

  test('分类树（大类→小类逐级查找与侧边栏收起/展开）', async ({ page }) => {
    await login(page);
    // POST /api/inventory/materials 的 category 上限为 16 字符，保持「大类/小类」在 12 字符内
    const stamp = Date.now().toString(36).slice(-4).toUpperCase();
    const majorA = `类A${stamp}`;
    const minorA1 = `甲${stamp}`;
    const majorB = `类B${stamp}`;
    const minorB1 = `乙${stamp}`;
    const createMat = async (code: string, name: string, category: string) => {
      const r = await page.request.post('/api/inventory/materials', {
        data: { code, name, category, specification: '测试规格', inventoryUnit: '个', purchaseUnit: '个', purchaseFactorMilli: 1000 },
      });
      expect(r.status()).toBe(201);
      return ((await r.json()) as { id: number }).id;
    };
    const idA = await createMat(`CTA${stamp}`, `分类测试甲 ${stamp}`, `${majorA}/${minorA1}`);
    const idB = await createMat(`CTB${stamp}`, `分类测试乙 ${stamp}`, `${majorB}/${minorB1}`);

    await page.goto('/erp/shop');
    await expect(page.getByTestId('shop-cat-sidebar')).toBeVisible();
    // 按分类名快速过滤并逐级选大类 -> 小类
    await page.getByTestId('shop-cat-tree-search').fill(majorA);
    await page.getByTestId(`shop-cat-major-${majorA}`).click();
    await expect(page.getByTestId(`shop-cat-minor-${majorA}/${minorA1}`)).toBeVisible();
    await page.getByTestId(`shop-cat-minor-${majorA}/${minorA1}`).click();
    await expect(page.getByTestId(`shop-item-${idA}`)).toBeVisible();
    await expect(page.getByTestId(`shop-item-${idB}`)).toHaveCount(0);

    // 在大类 A 下搜大类 B 的商品：提示其他分类有匹配，一键切全部
    await page.getByTestId('shop-search').fill(`CTB${stamp}`);
    await expect(page.getByTestId('shop-cat-elsewhere')).toBeVisible();
    await page.getByTestId('shop-cat-elsewhere').click();
    await expect(page.getByTestId(`shop-item-${idB}`)).toBeVisible();

    // 侧边栏收起 -> 显示吸顶展开按钮与快速切类 -> 恢复展开
    await page.getByTestId('shop-cat-collapse').click();
    await expect(page.getByTestId('shop-cat-sidebar')).toHaveCount(0);
    await expect(page.getByTestId('shop-cat-expand')).toBeVisible();
    await page.getByTestId('shop-cat-quick').click();
    await expect(page.getByTestId('shop-cat-dialog-search')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByTestId('shop-cat-expand').click();
    await expect(page.getByTestId('shop-cat-sidebar')).toBeVisible();
  });
});
