// 8.2.32 采购链路第一批（docs/V8232_PROCUREMENT.md）的浏览器验收，走文档「回归测试清单」第 1 条主流程：
//   店主替一个部门提需求单（棉柔巾 2 箱，总仓 20 包 ≈ 1 箱）→ 核库领用 1 箱、剩 1 箱转采购 → 采购通过、转采购单、按单收货 20 包（接口造）
//   → 采购单详情：明细行「订 ｜ 已收 ｜ 未到」与「有 1 箱到货待补发」（R3、R1 (d)）
//   → 库存首页待办「N 笔到货待补发」（R1 (e)）
//   → 需求单详情「去补发」：预填弹窗、只能改小、生成领料单（R1 (b)）
//   → 领料单详情写来源需求单与来源收货单；收货单详情写来源需求单（R1 (c)）
//   → 店主在「本部门小仓」签收两张领料单 → 需求单这一行「已完成」、「去补发」消失（第 1.4 节第 4 条）。
//   另：拒收的采购单行点「拒收」段，列出收货单、点单号进收货单（R3 第 3.3 节第 2 条）。
//   R2（回归清单第 3 条）：拒收 1 箱 → 列表与详情「拒收待处理」→ 路径 A「要求补发」（供应商留言、补发中、收货页提示本次为拒收补发、收齐）；
//   路径 B「按实收关闭」（原因带收货单号、关后不能再要求补发）；货款都按合格实收 × 单价。
//   第三批：R4 自主申请缺项清单与必填标记、点提交滚到缺的；R5 采购单列表「登记收货」；R6 核库弹窗换算、超量拦下、拆分摘要；
//   R7 没有所属部门「去补齐」直达自己的档案、存好回来不用刷新；R8 一起验收的选项「姓名（岗位）」与「显示全部」；R9 领料换单位先问换算。
// 依赖演示数据（seed-demo 与 seed-inventory-demo：店主 linlan，密码 yuzu2026）。会登记单据（物料编号带时间），只在门店电脑尺寸执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';
import { receiptPhotoIds } from './receipt-photo';

const PASSWORD = 'yuzu2026';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|ERP 导航/ })).toBeVisible({ timeout: 30_000 });
}

async function json<T>(page: Page, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? undefined : { data });
  expect(res.ok(), `${method.toUpperCase()} ${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

interface Ctx {
  today: string;
  supplierId: number;
  dept: { id: number; name: string };
}

async function prepare(page: Page): Promise<Ctx> {
  await json(page, 'put', '/api/inventory/purchase-rules', { stockCheckEnabled: true, approvalFreeDays: 0 });
  const today = (await json<{ calendarToday: string }>(page, 'get', '/api/auth/me')).calendarToday;
  const supplierId = (await json<{ id: number; active?: boolean }[]>(page, 'get', '/api/inventory/suppliers'))[0]!.id;
  const dept = (await json<{ id: number; name: string }[]>(page, 'get', '/api/inventory/departments'))[0]!;
  return { today, supplierId, dept };
}

async function material(page: Page, c: Ctx, code: string, name: string, inventoryUnit: string, purchaseUnit: string, factorMilli: number, stockMilli: number) {
  const m = await json<{ id: number }>(page, 'post', '/api/inventory/materials', { code, name, inventoryUnit, purchaseUnit, purchaseFactorMilli: factorMilli });
  if (stockMilli > 0) {
    const d = await json<{ doc: { status: string } }>(page, 'post', '/api/inventory/docs', {
      clientKey: randomUUID(),
      docType: 'opening',
      docDate: c.today,
      approveNow: true,
      lines: [{ materialId: m.id, qtyMilli: stockMilli }],
    });
    expect(d.doc.status).toBe('confirmed');
  }
  return m.id;
}

/** 转采购单、确认、按单收货（送达、合格，库存单位千分之一） */
async function buyAndReceive(page: Page, c: Ctx, materialId: number, purchaseQtyMilli: number, requestLineId: number, delivered: number, accepted: number, reason = '') {
  const po = (
    await json<{ po: { id: number; docNo: string; status: string; lines: { id: number }[] } }>(page, 'post', '/api/purchase-orders', {
      clientKey: randomUUID(),
      supplierId: c.supplierId,
      orderDate: c.today,
      lines: [{ materialId, purchaseQtyMilli, priceCents: 50, requestLineIds: [requestLineId] }],
    })
  ).po;
  if (po.status !== 'approved') {
    if (po.status === 'draft') await json(page, 'post', `/api/purchase-orders/${po.id}/submit`, {});
    const cur = await json<{ status: string }>(page, 'get', `/api/purchase-orders/${po.id}`);
    if (cur.status !== 'approved') await json(page, 'post', `/api/purchase-orders/${po.id}/approve`, {});
  }
  const rk = await json<{ doc: { id: number; docNo: string; status: string } }>(page, 'post', '/api/inventory/docs', {
    clientKey: randomUUID(),
    docType: 'receipt',

    photoImageIds: await receiptPhotoIds(page.request),
    docDate: c.today,
    supplierId: c.supplierId,
    purchaseOrderId: po.id,
    lines: [{ materialId, poLineId: po.lines[0]!.id, deliveredMilli: delivered, acceptedMilli: accepted, rejectReason: reason }],
  });
  if (rk.doc.status !== 'confirmed') await json(page, 'post', `/api/inventory/docs/${rk.doc.id}/approve`, {});
  return { po, poLineId: po.lines[0]!.id, rk: rk.doc };
}

test.describe('8.2.32 采购链路：到货补发闭环与采购单数量拆解', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会登记单据的流程只在门店电脑尺寸执行一次');

  test('主流程：核库部分领用、剩下的采购到货 → 去补发 → 部门签收 → 需求行已完成', async ({ page }) => {
    test.setTimeout(180_000);
    await login(page, 'linlan');
    const c = await prepare(page);
    const tag = String(Date.now()).slice(-7);
    const name = `E2E 补发棉柔巾${tag}`;
    const tissue = await material(page, c, `E2E8232A${tag}`, name, '包', '箱', 20_000, 20_000); // 1 箱 = 20 包，总仓 20 包

    const r = (
      await json<{ request: { id: number; docNo: string; stockCheck: string; lines: { id: number }[] } }>(page, 'post', '/api/erp/requests', {
        clientKey: randomUUID(),
        departmentId: c.dept.id,
        lines: [{ materialId: tissue, name, purpose: '客用消耗', qtyMilli: 2000, unit: '箱' }],
      })
    ).request;
    expect(r.stockCheck).toBe('pending');
    const lineId = r.lines[0]!.id;
    const checked = await json<{ request: { lines: { stock: { issueDoc: { id: number } } }[] } }>(page, 'post', `/api/erp/requests/${r.id}/stock-check`, {
      clientKey: randomUUID(),
      lines: [{ lineId, decision: 'issue', qtyMilli: 1000 }],
    });
    const stockDocId = checked.request.lines[0]!.stock.issueDoc.id;
    await json(page, 'post', `/api/erp/requests/${r.id}/approve`, {});
    const { po, poLineId, rk } = await buyAndReceive(page, c, tissue, 1000, lineId, 20_000, 20_000);

    // 采购单详情：数量拆解与「有 1 箱到货待补发」
    await page.goto(`/purchasing?po=${po.id}`);
    const bar = page.getByTestId(`po-line-breakdown-${poLineId}`);
    await expect(bar.getByTestId(`po-seg-ordered-${poLineId}`)).toContainText('订 20 包');
    await expect(bar.getByTestId(`po-seg-received-${poLineId}`)).toContainText('已收 20');
    await expect(bar.getByTestId(`po-seg-pending-${poLineId}`)).toContainText('未到 0');
    await expect(page.getByTestId(`po-line-reissue-hint-${poLineId}`)).toContainText('有 1 箱到货待补发');
    // 点「已收」：列出这张收货单
    await bar.getByTestId(`po-seg-received-${poLineId}`).click();
    await expect(page.getByTestId('po-seg-docs').getByTestId(`po-seg-doc-${rk.id}`)).toHaveText(rk.docNo);
    await page.keyboard.press('Escape');

    // 库存首页待办：N 笔到货待补发 → 物料发配记录顶部的列表里有这一行
    await page.goto('/inventory');
    await expect(page.getByTestId('todo-reissue')).toContainText('笔到货待补发');
    await page.getByTestId('todo-reissue').click();
    await expect(page).toHaveURL(/\/inventory\/dispatch\?view=reissue/);
    await expect(page.getByTestId('reissue-list').getByTestId(`reissue-row-${lineId}`)).toContainText('待补发 1');

    // 需求单详情：到货 1 · 已补发 0 · 待补发 1 箱；「去补发」→ 预填弹窗 → 只能改小 → 生成领料单
    await page.goto(`/erp/requests?request=${r.id}`);
    const sheet = page.getByTestId('request-sheet');
    const row = sheet.getByTestId('request-line-1');
    await expect(row.getByTestId('request-reissue-info-1')).toContainText('待补发 1');
    await row.getByTestId('request-reissue-btn').click();
    const modal = page.getByTestId('request-reissue-modal');
    await expect(modal).toBeVisible();
    await expect(modal).toContainText(c.dept.name);
    await expect(modal).toContainText(rk.docNo);
    await expect(modal.getByTestId('reissue-qty')).toHaveValue('1');
    await expect(modal.getByTestId('reissue-note')).toHaveValue(`${r.docNo} 采购到货补发`);
    await modal.getByTestId('reissue-qty').fill('2');
    await expect(page.getByTestId('reissue-submit')).toBeDisabled();
    await modal.getByTestId('reissue-qty').fill('1');
    await page.getByTestId('reissue-submit').click();
    await expect(page.getByText(/已生成领料单 LY\S+，等待部门签收/)).toBeVisible();
    await expect(modal).toHaveCount(0);
    await expect(row.getByTestId('request-reissue-info-1')).toContainText('已补发 1');
    await expect(row.getByTestId('request-reissue-btn')).toHaveCount(0);

    // 领料单详情：来源需求单 / 来源收货单
    const line = (await json<{ lines: { reissue: { reissuedMilli: number } }[] }>(page, 'get', `/api/erp/requests/${r.id}`)).lines[0]!;
    expect(line.reissue.reissuedMilli).toBe(1000);
    const issues = (await json<{ issues: { docId: number; docNo: string; kind: string }[] }>(page, 'get', `/api/inventory/dispatch/lines/${lineId}`)).issues;
    const ly = issues.find((i) => i.kind === 'arrival')!;
    expect(ly.docId).not.toBe(stockDocId);
    await page.goto(`/inventory/docs?doc=${ly.docId}`);
    const source = page.getByTestId('doc-issue-source');
    await expect(source).toContainText('采购到货补发');
    await expect(source).toContainText(r.docNo);
    await expect(source).toContainText(rk.docNo);
    // 收货单详情：来源需求单（补完了，没有「去补发」）
    await page.goto(`/inventory/docs?doc=${rk.id}`);
    await expect(page.getByTestId('doc-source-requests').getByTestId(`doc-source-request-${r.id}`)).toHaveText(r.docNo);
    await expect(page.getByTestId('receipt-reissue-btn')).toHaveCount(0);

    // 店主在「本部门小仓」签收两张领料单（核库领用那张、补发这张）
    for (const id of [stockDocId, ly.docId]) {
      await page.goto(`/erp/dept-stock?dept=${c.dept.id}&view=sign`);
      await page.getByTestId(`dept-doc-${id}`).click();
      await page.getByLabel('签收差异说明').fill('E2E：数量无误');
      await page.getByTestId('dept-sign-submit').click();
      await expect(page.getByText('E2E：数量无误')).toBeVisible();
      await page.keyboard.press('Escape');
    }
    // 需求单这一行：已完成
    await page.goto(`/erp/requests?request=${r.id}`);
    await expect(page.getByTestId('request-sheet').getByTestId('request-line-done-1')).toHaveText('已完成');
  });

  test('拒收的采购单行：数量拆解写拒收与原因，点「拒收」段列出收货单、点单号进收货单', async ({ page }) => {
    test.setTimeout(120_000);
    await login(page, 'linlan');
    const c = await prepare(page);
    const tag = String(Date.now()).slice(-7);
    const name = `E2E 拒收拖鞋${tag}`;
    const slipper = await material(page, c, `E2E8232B${tag}`, name, '双', '双', 1000, 0);
    const r = (
      await json<{ request: { id: number; stockCheck: string; lines: { id: number }[] } }>(page, 'post', '/api/erp/requests', {
        clientKey: randomUUID(),
        departmentId: c.dept.id,
        lines: [{ materialId: slipper, name, purpose: '客用消耗', qtyMilli: 10_000, unit: '双' }],
      })
    ).request;
    await json(page, 'post', `/api/erp/requests/${r.id}/approve`, {});
    const { po, poLineId, rk } = await buyAndReceive(page, c, slipper, 10_000, r.lines[0]!.id, 10_000, 9_000, '质量不合格');
    await page.goto(`/purchasing?po=${po.id}`);
    const bar = page.getByTestId(`po-line-breakdown-${poLineId}`);
    await expect(bar.getByTestId(`po-seg-received-${poLineId}`)).toContainText('已收 9');
    await expect(bar.getByTestId(`po-seg-rejected-${poLineId}`)).toContainText('拒收 1（质量不合格）');
    await expect(bar.getByTestId(`po-seg-pending-${poLineId}`)).toContainText('未到 0');
    await bar.getByTestId(`po-seg-rejected-${poLineId}`).click();
    const list = page.getByTestId('po-seg-docs');
    await expect(list).toContainText('拒收 1 双（质量不合格）');
    await list.getByTestId(`po-seg-doc-${rk.id}`).click();
    await expect(page).toHaveURL(new RegExp(`/inventory/docs\\?doc=${rk.id}`));
    await expect(page.getByRole('dialog', { name: '库存单据详情' })).toContainText(rk.docNo);
  });

  test('拒收后处理：路径 A 要求补发 → 收货页提示拒收补发 → 收齐；路径 B 按实收关闭', async ({ page }) => {
    test.setTimeout(180_000);
    await login(page, 'linlan');
    const c = await prepare(page);
    // 订 10 箱 ¥270 过了询价门槛：用完改回去
    const rules = await json<{ quoteThresholdCents: number }>(page, 'get', '/api/inventory/purchase-rules');
    await json(page, 'put', '/api/inventory/purchase-rules', { quoteThresholdCents: 100_000_000 });
    try {
      const tag = String(Date.now()).slice(-7);
      const makePo = async (code: string, name: string) => {
        const m = await material(page, c, code, name, '箱', '箱', 1000, 0);
        const po = (
          await json<{ po: { id: number; docNo: string; status: string; lines: { id: number }[] } }>(page, 'post', '/api/purchase-orders', {
            clientKey: randomUUID(),
            supplierId: c.supplierId,
            orderDate: c.today,
            lines: [{ materialId: m, purchaseQtyMilli: 10_000, priceCents: 27_000 }],
          })
        ).po;
        if (po.status === 'draft') await json(page, 'post', `/api/purchase-orders/${po.id}/submit`, {});
        if ((await json<{ status: string }>(page, 'get', `/api/purchase-orders/${po.id}`)).status !== 'approved') await json(page, 'post', `/api/purchase-orders/${po.id}/approve`, {});
        const rk = await json<{ doc: { id: number; docNo: string; status: string } }>(page, 'post', '/api/inventory/docs', {
          clientKey: randomUUID(),
          docType: 'receipt',

          photoImageIds: await receiptPhotoIds(page.request),
          docDate: c.today,
          supplierId: c.supplierId,
          purchaseOrderId: po.id,
          lines: [{ materialId: m, poLineId: po.lines[0]!.id, deliveredMilli: 10_000, acceptedMilli: 9_000, rejectReason: '质量不合格' }],
        });
        if (rk.doc.status !== 'confirmed') await json(page, 'post', `/api/inventory/docs/${rk.doc.id}/approve`, {});
        return { po, lineId: po.lines[0]!.id, rk: rk.doc };
      };

      // 路径 A：要求补发
      const a = await makePo(`E2E8232C${tag}`, `E2E 拒收浴巾${tag}`);
      await page.goto(`/purchasing?q=${a.po.docNo}`);
      await expect(page.getByTestId(`po-reject-pending-${a.po.id}`)).toHaveText('拒收待处理');
      await page.goto(`/purchasing?po=${a.po.id}`);
      await expect(page.getByTestId('po-reject-pending-tag')).toBeVisible();
      await expect(page.getByTestId(`po-seg-rejected-${a.lineId}`)).toContainText('拒收 1（质量不合格）');
      await page.getByTestId('po-line-reissue-request').click();
      const modal = page.getByTestId('po-reject-reissue-modal');
      await expect(modal.getByTestId('po-reject-summary')).toContainText(`拒收 1 箱（质量不合格），关联 ${a.rk.docNo}`);
      await page.getByTestId('po-reject-submit').click();
      await expect(page.getByText('已要求供应商补发')).toBeVisible();
      const line = page.getByTestId(`po-line-reject-${a.lineId}`);
      await expect(line).toHaveAttribute('data-state', 'reissue_pending');
      await expect(page.getByTestId(`po-seg-pending-${a.lineId}`)).toContainText('未到 1');
      await expect(page.getByTestId('po-supplier-messages')).toContainText(`请补发不合格数量：E2E 拒收浴巾${tag} 1 箱，原因：质量不合格，关联 ${a.rk.docNo}`);
      await expect(page.getByTestId('po-reject-pending-tag')).toHaveCount(0);
      await expect(page.getByTestId('po-line-close-as-rejected')).toHaveCount(0);
      // 收货页：本次为拒收补发
      await page.goto(`/inventory/new/receipt?po=${a.po.id}`);
      await expect(page.getByTestId('receipt-reissue-context')).toContainText(`本次为拒收补发：预期 E2E 拒收浴巾${tag} 1 箱（关联 ${a.rk.docNo}）`);
      // 收齐（接口登记，页面的收货录入在别的用例里测）：行回到「无待处理」，货款 = 10 × ¥270
      await json(page, 'post', '/api/inventory/docs', {
        clientKey: randomUUID(),
        docType: 'receipt',

        photoImageIds: await receiptPhotoIds(page.request),
        docDate: c.today,
        supplierId: c.supplierId,
        purchaseOrderId: a.po.id,
        lines: [
          {
            materialId: (await json<{ lines: { materialId: number }[] }>(page, 'get', `/api/purchase-orders/${a.po.id}`)).lines[0]!.materialId,
            poLineId: a.lineId,
            deliveredMilli: 1000,
            acceptedMilli: 1000,
          },
        ],
        approveNow: true,
      });
      await page.goto(`/purchasing?po=${a.po.id}`);
      await expect(page.getByTestId(`po-seg-received-${a.lineId}`)).toContainText('已收 10');
      await expect(page.getByTestId(`po-line-reject-${a.lineId}`)).toHaveAttribute('data-state', 'none');

      // 路径 B：按实收关闭
      const b = await makePo(`E2E8232D${tag}`, `E2E 拒收面巾${tag}`);
      await page.goto(`/purchasing?po=${b.po.id}`);
      await page.getByTestId('po-line-close-as-rejected').click();
      const close = page.getByTestId('po-reject-close-modal');
      await expect(close).toContainText('拒收不合格-按实收结束');
      await expect(close.getByTestId('po-reject-summary')).toContainText(b.rk.docNo);
      await page.getByTestId('po-reject-submit').click();
      await expect(page.getByText('采购单已按实收关闭')).toBeVisible();
      await expect(page.getByTestId('po-close-reason')).toContainText(`拒收不合格-按实收结束：E2E 拒收面巾${tag} 拒收 1 箱（质量不合格），关联 ${b.rk.docNo}`);
      await expect(page.getByText('应收发票按合格实收 ¥2430.00')).toBeVisible();
      await expect(page.getByTestId('po-line-reissue-request')).toHaveCount(0);
    } finally {
      await json(page, 'put', '/api/inventory/purchase-rules', { quoteThresholdCents: rules.quoteThresholdCents });
    }
  });

  test('R4 自主申请：必填标记、缺项清单逐项减少、点提交滚到第一个缺的并标红；补齐后提交生成需求单', async ({ page }) => {
    test.setTimeout(120_000);
    await login(page, 'linlan');
    const c = await prepare(page);
    const stamp = Date.now().toString(36);
    await page.goto('/erp/shop/custom');
    await page.locator('#sc-name').fill(`E2E 收纳筐 ${stamp}`);
    await page.locator('#sc-qty').fill('2');
    await page.locator('#sc-details').fill('塑料，40×30cm');
    await page.locator('#sc-reason').fill('布草间收纳');
    await page.locator('#shop-dept').selectOption('');
    await page.locator('#shop-entity').selectOption('');
    const hint = page.getByTestId('shop-custom-missing-hint');
    await expect(hint).toHaveText('还差：申请部门、费用承担主体、预算项目、期望到货日期、收货地点');
    // 预算项目带必填星号
    await expect(page.locator('label[for="shop-budget"]')).toContainText('*');
    await expect(page.locator('label[for="shop-budget"]')).toContainText('必填');
    // 缺项时按钮照样能点：滚到第一个缺的（申请部门）、标红
    await page.getByTestId('shop-custom-submit').click();
    await expect(page.locator('#shop-dept')).toBeFocused();
    await expect(page.locator('#shop-dept')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#shop-budget')).toHaveAttribute('aria-invalid', 'true');
    // 逐项补，清单跟着减少
    await page.locator('#shop-dept').selectOption({ index: 1 });
    await expect(hint).toHaveText('还差：费用承担主体、预算项目、期望到货日期、收货地点');
    await page.locator('#shop-entity').selectOption({ index: 1 });
    await expect(hint).toHaveText('还差：预算项目、期望到货日期、收货地点');
    await page.locator('#shop-budget').fill('E2E 布草消耗');
    await expect(hint).toHaveText('还差：期望到货日期、收货地点');
    await page.locator('#shop-needby').fill(c.today);
    await expect(hint).toHaveText('还差：收货地点');
    await page.locator('#shop-address').fill('本店布草仓');
    await expect(hint).toHaveCount(0);
    await expect(page.getByTestId('shop-custom-submit')).toBeEnabled();
    await page.getByTestId('shop-custom-submit').click();
    await expect(page.getByTestId('shop-request-detail')).toContainText(`E2E 收纳筐 ${stamp}`, { timeout: 20_000 });
  });

  test('R5 采购单列表：没有裸文案「已收货」，行尾是次要按钮「登记收货」', async ({ page }) => {
    await login(page, 'linlan');
    const c = await prepare(page);
    const tag = String(Date.now()).slice(-7);
    const m = await material(page, c, `E2E8232E${tag}`, `E2E 登记收货${tag}`, '个', '个', 1000, 0);
    const po = (
      await json<{ po: { id: number; docNo: string; status: string } }>(page, 'post', '/api/purchase-orders', {
        clientKey: randomUUID(),
        supplierId: c.supplierId,
        orderDate: c.today,
        lines: [{ materialId: m, purchaseQtyMilli: 2000, priceCents: 50 }],
      })
    ).po;
    if ((await json<{ status: string }>(page, 'get', `/api/purchase-orders/${po.id}`)).status !== 'approved') await json(page, 'post', `/api/purchase-orders/${po.id}/approve`, {});
    await page.goto(`/purchasing?q=${po.docNo}`);
    const row = page.getByTestId(`po-row-${po.id}`);
    await expect(row).toBeVisible();
    await expect(page.getByText('已收货', { exact: true })).toHaveCount(0);
    await expect(row.getByTestId(`po-row-receive-${po.id}`)).toHaveText('登记收货');
    await row.getByTestId(`po-row-receive-${po.id}`).click();
    await expect(page.getByText(`按采购单 ${po.docNo} 收货`)).toBeVisible();
  });

  test('R6 核库弹窗：换算与总仓现有、超过可领拦下、剩余转采购、按钮带拆分摘要', async ({ page }) => {
    await login(page, 'linlan');
    const c = await prepare(page);
    const tag = String(Date.now()).slice(-7);
    const name = `E2E 核库提示${tag}`;
    const m = await material(page, c, `E2E8232F${tag}`, name, '包', '箱', 20_000, 20_000);
    const r = (
      await json<{ request: { id: number; stockCheck: string } }>(page, 'post', '/api/erp/requests', {
        clientKey: randomUUID(),
        departmentId: c.dept.id,
        lines: [{ materialId: m, name, purpose: '客用消耗', qtyMilli: 2000, unit: '箱' }],
      })
    ).request;
    expect(r.stockCheck).toBe('pending');
    await page.goto(`/erp/requests?request=${r.id}`);
    await page.getByTestId('request-stock-check').click();
    const dialog = page.getByTestId('stock-check-dialog');
    await expect(dialog.getByTestId('stock-qty-1')).toHaveValue('1');
    await expect(dialog.getByTestId('stock-hint-1')).toContainText('1 箱 = 20 包，总仓现有 20 包');
    await expect(dialog.getByTestId('stock-rest-1')).toHaveText('剩余 1 箱将自动转采购');
    await expect(page.getByTestId('stock-check-submit')).toHaveText('核库完成（领用 1 箱 + 1 箱转采购）');
    await dialog.getByTestId('stock-qty-1').fill('2');
    await expect(dialog.getByTestId('stock-over-1')).toContainText('总仓只够领 1 箱');
    await expect(page.getByTestId('stock-check-submit')).toBeDisabled();
    await dialog.getByTestId('stock-qty-1').fill('1');
    await page.getByTestId('stock-check-submit').click();
    await expect(dialog).toHaveCount(0);
  });

  test('R7 店主没有所属部门：提示说清是自己的档案，「去补齐」直达自己的档案，存好回来不用刷新', async ({ page, playwright, baseURL }) => {
    test.setTimeout(120_000);
    // 用自己新建的店主账号，不用 linlan：别的用例（erp-819、purchase-ledger）给 linlan 打过备用金、没退完，
    // 手上还有备用金的人改领料小仓会被拒（GF_HANDOVER_REQUIRED），排在它们后面跑就存不了
    const boss = await playwright.request.newContext({ baseURL });
    expect((await boss.post('/api/auth/login', { data: { username: 'linlan', password: PASSWORD } })).ok()).toBe(true);
    const username = `e2eboss${Date.now().toString(36)}`;
    const first = `E2e-${randomUUID().slice(0, 8)}`;
    const account = { displayName: 'E2E 临时店主', role: 'owner', duties: [] };
    const made = await boss.post('/api/staff', { data: { ...account, username, password: first } });
    expect(made.ok(), await made.text()).toBe(true);
    const self = (await made.json()) as { id: number };
    try {
      const own = await playwright.request.newContext({ baseURL });
      expect((await own.post('/api/auth/login', { data: { username, password: first } })).ok()).toBe(true);
      const changed = await own.post('/api/auth/change-password', { data: { currentPassword: first, newPassword: PASSWORD } });
      expect(changed.ok(), await changed.text()).toBe(true);
      await own.dispose();
      await login(page, username);
      await page.goto('/erp/shop/custom');
      await expect(page.getByTestId('shop-dept-hint')).toContainText('你的员工档案还没有所属部门');
      await expect(page.getByTestId('shop-route-missing-dept')).toContainText('你的员工档案还没有所属部门');
      await page.getByTestId('shop-dept-hint').getByTestId('shop-fix-dept-link').click();
      await expect(page).toHaveURL(new RegExp(`/admin/staff\\?edit=${self.id}`));
      const dept = page.getByTestId('staff-dept');
      await expect(dept).toBeVisible();
      if (!(await page.getByTestId('staff-org-dept').inputValue())) await page.getByTestId('staff-org-dept').selectOption('company');
      await dept.selectOption({ index: 1 });
      await page.getByRole('button', { name: '保存', exact: true }).click();
      // 回到自主申请，不刷新：提示没了、申请部门带上了
      await expect(page).toHaveURL(/\/erp\/shop\/custom/);
      await expect(page.getByTestId('shop-dept-hint')).toHaveCount(0);
      await expect(page.locator('#shop-dept')).not.toHaveValue('');
    } finally {
      const stopped = await boss.put(`/api/staff/${self.id}`, { data: { ...account, active: false } });
      expect(stopped.ok(), await stopped.text()).toBe(true);
      await boss.dispose();
    }
  });

  test('R8 收货「一起验收的采购」：选项写「姓名（岗位）」，默认只列验收角色，「显示全部」列全部', async ({ page }) => {
    await login(page, 'linlan');
    const all = await json<{ id: number; displayName: string; positionLabel: string; receiving: boolean }[]>(page, 'get', '/api/inventory/co-acceptors');
    await page.goto('/inventory/new/receipt');
    const select = page.getByTestId('co-acceptor');
    await expect(select).toBeVisible();
    const me = (await json<{ staff: { id: number } }>(page, 'get', '/api/auth/me')).staff.id;
    const defaults = all.filter((x) => x.receiving && x.id !== me);
    const everyone = all.filter((x) => x.id !== me);
    await expect(select.locator('option')).toHaveCount(defaults.length + 1);
    for (const x of defaults) await expect(select.locator('option', { hasText: `${x.displayName}（${x.positionLabel}）` })).toHaveCount(1);
    await page.getByTestId('co-acceptor-all').check();
    await expect(select.locator('option')).toHaveCount(everyone.length + 1);
  });

  test('R9 领料换单位：「包」下填 20 切「箱」先问换算为 1，确认后是 1；除不尽的只能清空或不换；生效数量对', async ({ page }) => {
    await login(page, 'linlan');
    const c = await prepare(page);
    const tag = String(Date.now()).slice(-7);
    const code = `E2E8232U${tag}`;
    const name = `E2E 换单位${tag}`;
    const m = await material(page, c, code, name, '包', '箱', 20_000, 40_000);
    await page.goto('/inventory/new/issue');
    await page.getByRole('radio', { name: '餐饮部' }).click();
    await page.fill('#handler', '水吧小吴');
    await page.getByLabel('添加物料').fill(code);
    await page.keyboard.press('Enter');
    const qty = page.getByLabel('领料数量（包）');
    await expect(qty).toBeFocused();
    await page.keyboard.type('20');
    await page.getByRole('radio', { name: '箱' }).first().click();
    // 先问，数字和单位都还没动
    await expect(page.getByTestId('qty-unit-convert-text')).toHaveText('按 1 箱 = 20 包换算为 1 箱？');
    await expect(qty).toHaveValue('20');
    await page.getByTestId('qty-unit-convert-ok').click();
    const packQty = page.getByLabel('领料数量（箱）');
    await expect(packQty).toHaveValue('1');
    await expect(page.getByTestId('qty-unit-converted')).toHaveText('已换算：20 包 = 1 箱');
    // 切回包、选清空：数字清掉，单位换成包
    await page.getByRole('radio', { name: '包' }).first().click();
    await expect(page.getByTestId('qty-unit-convert-text')).toHaveText('按 1 箱 = 20 包换算为 20 包？');
    await page.getByTestId('qty-unit-convert-clear').click();
    await expect(qty).toHaveValue('');
    // 换不整的：0.33 箱 = 6.6 包，只能清空或不换单位
    await page.getByRole('radio', { name: '箱' }).first().click();
    await packQty.fill('0.33');
    await page.getByRole('radio', { name: '包' }).first().click();
    await expect(page.getByTestId('qty-unit-convert-text')).toContainText('不是整包');
    await expect(page.getByTestId('qty-unit-convert-ok')).toHaveCount(0);
    await page.getByTestId('qty-unit-convert-cancel').click();
    await expect(packQty).toHaveValue('0.33');
    // 按 1 箱领用：生效后总仓少 20 包
    await packQty.fill('1');
    await page.getByRole('button', { name: /确认领料/ }).click();
    await expect(page.getByText('部门领料已生效')).toBeVisible();
    const after = (await json<{ id: number; stockMilli: number }[]>(page, 'get', '/api/inventory/materials')).find((x) => x.id === m)!;
    expect(after.stockMilli).toBe(20_000);
  });
});
