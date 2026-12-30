// ERP 供应链优化 P03（店主 2026-12-09《ERP供应链模块优化需求开发文档》，docs/ERP_SUPPLY_1209.md 第 8–11 节）的浏览器验收：
//   ① 需求 3：库管收货在表头选「入库仓库」（选一个部门小仓），每行的入库位置跟着显示，单据详情写进了那个小仓，库存按那个仓查得到；
//   ② 需求 5、7：申请人在需求单每行写供应商信息，详情里看得到；转采购单时采购看得到；下单后库管在「库存 → 采购在途」看到这一行和申请部门；
//   ③ 需求 8：盘点单可选盘点库位，默认全部，点一个库位只剩那个范围；
//   ④ 店主 2026-12-10（第 13 节）：证照由新增供应商的人在「新增供应商」里一并填，档案里打开一家是管理与审批（证照只读、准入），补登 / 换证收起来。
//   ⑤ 需求 10（第 7 节）：按店主的模板导入供应商——有问题的行跳过、其余照写（ES32）；新建「待审核」；已有的列出会改什么、选「覆盖」才更新；
//      批量准入里没营业执照的勾不了；档案里打开看得到入库资料。
// 依赖演示数据（seed-demo 与 seed-inventory-demo：店主 linlan，密码 yuzu2026）。会登记单据，只在门店电脑尺寸执行；名称与货架带时间戳，重跑不撞。
// 收货只进部门小仓（不动总仓的数，不改别的用例要看的总仓库存）；采购单只下不收，留在途里。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';
import { addReceiptPhoto } from './receipt-photo';
import { pickItem } from './pick-item';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|ERP 导航/ })).toBeVisible({ timeout: 30_000 });
}

const today = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

/** 统一社会信用代码：照 GB 32100 补上校验位（重跑用时间戳造新的，不撞唯一索引） */
function creditCode(body17: string) {
  const chars = '0123456789ABCDEFGHJKLMNPQRTUWXY';
  const w = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];
  const sum = [...body17].reduce((acc, c, i) => acc + chars.indexOf(c) * w[i]!, 0);
  return body17 + chars[(31 - (sum % 31)) % 31];
}

test.describe('ERP 供应链优化 P03（2026-12-09）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会登记单据的流程只在门店电脑尺寸执行一次');

  test('需求 3：收货选部门小仓 → 每行入库位置跟着变 → 单据与库存都在那个小仓', async ({ page }) => {
    test.setTimeout(120_000);
    const tag = String(Date.now()).slice(-5);
    const shelf = `P03${tag} 吧台下柜`;
    await login(page);
    const supplier = ((await (await page.request.get('/api/inventory/suppliers')).json()) as { id: number }[])[0]!;
    const mat = ((await (await page.request.get('/api/inventory/materials')).json()) as { id: number; code: string }[]).find((m) => m.code === 'M006')!;
    const today = ((await (await page.request.get('/api/auth/me')).json()) as { calendarToday: string }).calendarToday;
    const made = await page.request.post('/api/purchase-orders', {
      data: {
        clientKey: randomUUID(),
        supplierId: supplier.id,
        orderDate: today,
        approveNow: true,
        lines: [{ materialId: mat.id, purchaseQtyMilli: 1000, priceCents: 500 }],
      },
    });
    expect(made.status(), await made.text()).toBe(201);
    const { po } = (await made.json()) as { po: { id: number } };

    await page.goto(`/inventory/new/receipt?po=${po.id}`);
    await expect(page.getByTestId('receipt-place')).toHaveCount(1);
    const wh = page.getByTestId('receipt-doc-warehouse');
    await expect(wh).toHaveValue('1');
    await expect(wh.locator('option').first()).toHaveText('总仓');
    // 选第一个部门小仓
    const option = wh.locator('option').nth(1);
    const whName = (await option.textContent())!.trim();
    const whId = (await option.getAttribute('value'))!;
    await wh.selectOption(whId);

    await expect(page.getByTestId('receipt-warehouse').first()).toContainText(whName);
    await page.getByTestId('receipt-shelf').first().fill(shelf);
    await addReceiptPhoto(page);
    await page.getByRole('button', { name: /确认收货/ }).click();
    await expect(page.getByRole('heading', { name: '收货入库已生效' })).toBeVisible();
    await page.getByRole('button', { name: '查看单据' }).click();
    await expect(page.getByTestId('doc-line-shelf').first()).toContainText(`入库位置：${whName} · 货架 ${shelf}`);

    // 库存按这个小仓、这个货架查：有这次入的棉签（小仓的列表叫「部门小仓结存」）
    await page.goto(`/inventory/stock?wh=${whId}&shelf=${encodeURIComponent(shelf)}`);
    await expect(page.getByRole('combobox', { name: '仓库' })).toHaveValue(whId);
    const list = page.getByRole('list', { name: '部门小仓结存' });
    await expect(list.getByRole('button')).toHaveCount(1);
    await expect(list).toContainText('棉签小包');
    await expect(list.getByTestId('shelf-qty')).toContainText('这个货架');
  });

  test('需求 5、7：申请人写供应商 → 详情与转采购单看得到 → 下单后「采购在途」列出这一行和申请部门', async ({ page }) => {
    test.setTimeout(150_000);
    const tag = String(Date.now()).slice(-6);
    const supplierInfo = `P03 东门市场 王老板 ${tag}`;
    await login(page);
    const dept = ((await (await page.request.get('/api/inventory/departments')).json()) as { id: number; name: string }[])[0]!;
    const meta = (await (await page.request.get('/api/erp/requests/meta')).json()) as { materials: { id: number; code: string }[]; suppliers: { id: number; code: string; name: string }[] };
    const mat = meta.materials.find((m) => m.code === 'M016')!; // 一次性护理床单，1 箱 = 500 张
    const supplier = meta.suppliers[0]!;

    // 这条看的是采购审核、转采购单：常规物资不用审批（2026-12-25）先关掉，照旧审批
    expect((await page.request.put('/api/inventory/purchase-rules', { data: { approvalFreeDays: 0, stockHoldEnabled: false } })).ok()).toBe(true);
    await page.goto('/erp/requests/new');
    await expect(page.getByTestId('request-form')).toBeVisible();
    await page.getByTestId('rq-dept').selectOption(String(dept.id));
    await page.getByTestId('rq-line-0').getByRole('radio', { name: '已有物料' }).click();
    await pickItem(page, 'rq-material-0', mat.id);
    await page.getByTestId('rq-purpose-0').selectOption('客用消耗');
    await page.getByTestId('rq-qty-0').fill('2');
    await pickItem(page, 'rq-supplier-0', supplier.id);
    await page.getByTestId('rq-supplier-info-0').fill(`  ${supplierInfo}  `);
    await page.getByTestId('rq-submit').click();

    await expect(page).toHaveURL(/\/erp\/requests\?request=\d+/);
    const requestId = Number(new URL(page.url()).searchParams.get('request'));
    // 申请人提交后看得到自己写的供应商（存的时候去掉首尾空格）
    await expect(page.getByTestId('request-line-supplier-info-1')).toHaveText(`申请人写的供应商：${supplierInfo}`);
    const created = (await (await page.request.get(`/api/erp/requests/${requestId}`)).json()) as { stockCheck: string; lines: { id: number }[] };
    if (created.stockCheck === 'pending') {
      await page.getByTestId('request-stock-check').click();
      const dialog = page.getByTestId('stock-check-dialog');
      await dialog.getByTestId('stock-line-1').getByRole('radio', { name: '转采购' }).click();
      await page.getByTestId('stock-check-submit').click();
      await expect(dialog).toHaveCount(0);
    }
    await page.getByTestId('request-approve').click();
    await expect(page.getByTestId('request-sheet')).toContainText('已通过');

    // 转采购单：采购看得到申请人写的供应商，档案里的那家默认选上
    const lineId = created.lines[0]!.id;
    await page.goto(`/purchasing/new?requestLines=${lineId}`);
    await expect(page.getByTestId('po-applicant-suppliers')).toContainText(supplierInfo);
    await expect(page.getByTestId('po-supplier')).toHaveAttribute('data-value', String(supplier.id));

    // 下单（接口下，预计到货是今天起第 3 天），不收货：留在在途里
    const res = await page.request.post('/api/purchase-orders', {
      data: {
        clientKey: crypto.randomUUID(),
        supplierId: supplier.id,
        orderDate: today(),
        expectedDate: new Date(Date.now() + 8 * 3600_000 + 3 * 86400_000).toISOString().slice(0, 10),
        lines: [{ materialId: mat.id, purchaseQtyMilli: 2000, priceCents: 100, requestLineIds: [lineId] }],
      },
    });
    expect(res.status(), await res.text()).toBe(201);
    const po = ((await res.json()) as { po: { id: number; status: string; lines: { id: number }[] } }).po;
    if (po.status !== 'approved') expect((await page.request.post(`/api/purchase-orders/${po.id}/approve`, { data: {} })).ok()).toBe(true);
    const poLineId = po.lines[0]!.id;

    await page.goto('/inventory/transit');
    await expect(page.getByTestId('in-transit-tab')).toBeVisible();
    const row = page.getByTestId(`in-transit-${poLineId}`);
    await expect(row).toContainText('一次性护理床单');
    await expect(page.getByTestId(`in-transit-depts-${poLineId}`)).toContainText(dept.name);
    await expect(page.getByTestId('in-transit-summary')).toBeVisible();
    // 只看近 7 天也在（今天下的单）
    await page.getByRole('radio', { name: '近 7 天' }).click();
    await expect(row).toBeVisible();
  });

  test('需求 8：盘点单选盘点库位（默认全部，可单选）', async ({ page }) => {
    await login(page);
    await page.goto('/inventory/new/count');
    const picker = page.getByTestId('count-locations');
    await expect(picker).toBeVisible();
    await expect(page.getByTestId('count-location-all')).toHaveAttribute('aria-pressed', 'true');
    // 演示物料都没填库位：选「没填库位」这一项，「全部库位」就不亮了
    const none = page.getByTestId('count-location-none');
    await none.click();
    await expect(none).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('count-location-all')).toHaveAttribute('aria-pressed', 'false');
    await page.getByTestId('count-location-all').click();
    await expect(page.getByTestId('count-location-all')).toHaveAttribute('aria-pressed', 'true');
  });

  test('店主 2026-12-10：新增供应商时一并填营业执照 → 打开这家证照只读、没有填写框，负责人准入；补登 / 换证点开才有', async ({ page }) => {
    const tag = String(Date.now()).slice(-6);
    // 编码排在演示供应商（S001…）后面，不挤动别的用例按顺序选的供应商
    const code = `ZE${tag}`;
    const name = `E2E 证照供应商 ${tag}`;
    const licNo = `91E2E${tag}`;
    await login(page);
    await page.goto('/erp/info/suppliers');
    await page.getByRole('button', { name: '新增供应商' }).click();
    const dlg = page.getByRole('dialog', { name: '新增供应商' });
    await dlg.locator('#s-code').fill(code);
    await dlg.locator('#s-name').fill(name);
    const lic = dlg.getByTestId('supplier-new-licenses');
    await expect(lic.getByRole('combobox', { name: '种类' }).first()).toHaveValue('business');
    await lic.getByTestId('new-license-0-no').fill(licNo);
    await lic.getByTestId('new-license-0-until').fill(`${Number(today().slice(0, 4)) + 2}${today().slice(4)}`);
    // 再加一张、只选了文件没填号码：保存时拦下，写明是第几张
    await lic.getByTestId('new-license-more').click();
    await lic.getByTestId('new-license-1-file').setInputFiles({ name: 'e2e-food.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% e2e\n%%EOF\n') });
    await dlg.getByRole('button', { name: '保存' }).click();
    await expect(dlg.getByText('第 2 张证照：请填写证照号码')).toBeVisible();
    await lic.getByRole('button', { name: '去掉第 2 张证照' }).click();
    await dlg.getByRole('button', { name: '保存' }).click();
    await expect(dlg).toBeHidden();

    // 打开这家：证照是新增的人登记的，只读；没有填写框，负责人准入
    await page.getByRole('button', { name: new RegExp(code) }).click();
    const edit = page.getByRole('dialog', { name: new RegExp(`编辑供应商 · ${name}`) });
    const adm = edit.getByTestId('supplier-admission');
    await expect(adm.getByTestId('supplier-licenses')).toContainText(licNo);
    await expect(adm.getByTestId('license-no')).toHaveCount(0);
    await expect(adm.getByText('待准入', { exact: true })).toBeVisible();
    await adm.getByTestId('admission-approve').click();
    await expect(adm.getByText('已准入', { exact: true })).toBeVisible();
    await expect(adm.getByTestId('admission-approve')).toHaveCount(0);
    // 补登 / 换证：维护档案的人点开才有填写框与「撤下」
    await adm.getByTestId('license-fill-open').click();
    await expect(adm.getByTestId('license-no')).toBeVisible();
    await expect(adm.getByRole('button', { name: '撤下' })).toHaveCount(1);
    await page.keyboard.press('Escape');

    // 用完停用（不留在别的用例的下拉里）
    const sup = ((await (await page.request.get('/api/inventory/suppliers')).json()) as { id: number; code: string }[]).find((x) => x.code === code)!;
    expect((await page.request.put(`/api/inventory/suppliers/${sup.id}`, { data: { code, name, active: false } })).ok()).toBe(true);
  });

  test('店主 2026-12-27：证照点得开 → 没传照片的写明、当场补传，点开看得到照片；「补登 / 换证」填了没登记，点「保存」拦下', async ({ page }) => {
    const tag = String(Date.now()).slice(-6);
    const code = `ZP${tag}`;
    const name = `E2E 证照照片 ${tag}`;
    const licNo = `91PIC${tag}`;
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    await login(page);
    const list = (await (await page.request.post('/api/inventory/suppliers', { data: { code, name } })).json()) as { id: number; code: string }[];
    const sup = list.find((x) => x.code === code)!;
    expect((await page.request.post(`/api/inventory/suppliers/${sup.id}/licenses`, { data: { kind: 'business', licenseNo: licNo } })).ok()).toBe(true);

    await page.goto('/erp/info/suppliers');
    await page.getByRole('button', { name: new RegExp(code) }).click();
    const edit = page.getByRole('dialog', { name: new RegExp(`编辑供应商 · ${name}`) });
    const row = edit.getByTestId('supplier-licenses').getByRole('button', { name: new RegExp(licNo) });
    // 只登记了号码：列表上就写明没传照片，点开也写明，补传不用重新填号码
    await expect(row).toContainText('没传照片');
    await row.click();
    const view = page.getByRole('dialog', { name: `营业执照 · ${licNo}` });
    await expect(view.getByTestId('license-no-media')).toContainText('没有传照片');
    await view.getByTestId('license-media-file').setInputFiles({ name: 'license.png', mimeType: 'image/png', buffer: png });
    const photo = view.getByTestId('license-photo');
    await expect(photo).toBeVisible();
    await expect.poll(() => photo.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    await expect(view.getByTestId('license-no-media')).toHaveCount(0);
    await view.getByRole('button', { name: '关闭' }).last().click();
    await expect(view).toHaveCount(0);
    // 还是一张（没有多记），写着「查看照片」，再点开照样看得到
    await expect(edit.getByTestId('supplier-licenses').getByRole('listitem')).toHaveCount(1);
    await expect(row).toContainText('查看照片');
    await row.click();
    await expect(view.getByTestId('license-photo')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(view).toHaveCount(0);

    // 「补登 / 换证」里选了文件、没点「登记证照」就点「保存」：拦下写明；收起以后能存
    await edit.getByTestId('license-fill-open').click();
    await edit.getByTestId('license-no').fill('HALF-1');
    await edit.getByRole('button', { name: '保存' }).click();
    await expect(edit.getByText(/填的证照还没登记/)).toBeVisible();
    await edit.getByRole('button', { name: '收起' }).click();
    await edit.getByRole('button', { name: '保存' }).click();
    await expect(edit).toBeHidden();

    // 用完停用（不留在别的用例的下拉里）
    expect((await page.request.put(`/api/inventory/suppliers/${sup.id}`, { data: { code, name, active: false } })).ok()).toBe(true);
  });

  test('需求 10：按模板导入供应商 → 只有问题行没有可写的、可以取消导入 → 提醒有问题的供应商、只导入没问题的（新建待审核） → 已有的选覆盖才更新 → 批量准入勾不了没执照的 → 档案里看得到入库资料', async ({
    page,
  }) => {
    const tag = String(Date.now()).slice(-6);
    // 编码排在演示供应商（S001…）后面，不挤动别的用例按顺序选的供应商
    const code = `ZM${tag}`;
    const name = `E2E 模板供应商 ${tag}`;
    const credit = creditCode(`91440300MA5${tag}`);
    const head = '供应商全称,主体类型,统一社会信用代码,供货品类,联系人,联系电话,适用门店,供货方式,供应商编码';
    const csv = (cc: string, phone = '0755-1234') => [head, `${name},境内企业,${cc},布草、工服,林,${phone},宝安店,现货,${code}`].join('\n');
    await login(page);
    await page.goto('/erp/info/suppliers');
    await page.getByTestId('supplier-import-link').click();
    await expect(page).toHaveURL(/\/inventory\/suppliers\/import/);
    await expect(page.getByTestId('supplier-import-template')).toBeVisible();

    // 校验位不对：报出来；只有这一行，跳过它就没有可写的，写入按钮不能点
    const fileInput = page.getByTestId('supplier-import-file');
    const apply = page.getByTestId('supplier-import-apply');
    const wrong = `${credit.slice(0, 17)}${credit.endsWith('0') ? '1' : '0'}`;
    await fileInput.setInputFiles({ name: '主档-错.csv', mimeType: 'text/csv', buffer: Buffer.from(csv(wrong), 'utf8') });
    await page.getByTestId('supplier-import-preview').click();
    await expect(page.getByTestId('supplier-import-issues')).toContainText('校验位');
    await expect(apply).toBeDisabled();
    // 店主 2026-12-11：可以取消导入——预览与文件都清掉
    await page.getByTestId('supplier-import-cancel').click();
    await expect(page.getByTestId('supplier-import-preview-result')).toHaveCount(0);
    await expect(page.getByTestId('supplier-import-preview')).toBeDisabled();

    // 店主 2026-12-11（ES32）：一份里有好有坏——提醒哪几家有问题、不会导入；「只导入没问题的」新建一家、待审核
    const badName = `E2E 模板跳过 ${tag}`;
    const mixed = [csv(credit), `${badName},境内企业,${wrong},布草,林,0755-1,宝安店,现货,`].join('\n');
    await fileInput.setInputFiles({ name: '主档.csv', mimeType: 'text/csv', buffer: Buffer.from(mixed, 'utf8') });
    await page.getByTestId('supplier-import-preview').click();
    await expect(page.getByTestId('supplier-import-lines')).toContainText(name);
    await expect(page.getByTestId('supplier-import-outcome-2')).toContainText('新建 · 待审核');
    await expect(page.getByTestId('supplier-import-outcome-3')).toContainText('有问题 · 不写入');
    const warn = page.getByTestId('supplier-import-bad-suppliers');
    await expect(warn).toContainText('有 1 家供应商有问题，不会导入');
    await expect(warn).toContainText(badName);
    await expect(warn).toContainText('校验位');
    await expect(apply).toHaveText(/只导入没问题的 1 家（新建 1 家）/);
    await apply.click();
    await expect(page.getByTestId('supplier-import-result')).toContainText(`${code} ${name}`);
    await expect(page.getByTestId('supplier-import-rejected')).toContainText(badName);
    await expect(page.getByTestId('supplier-import-history')).toContainText('主档.csv');

    // 店主 2026-12-10：已有的不悄悄跳过——改了电话再导，列出会改什么，不选不能写入；选「覆盖」以后按表更新
    await fileInput.setInputFiles({ name: '主档-改电话.csv', mimeType: 'text/csv', buffer: Buffer.from(csv(credit, '0755-9999'), 'utf8') });
    await page.getByTestId('supplier-import-preview').click();
    const existing = page.getByTestId(`supplier-import-existing-${code}`);
    await expect(existing).toContainText('联系电话');
    await expect(existing).toContainText('0755-9999');
    await expect(page.getByTestId('supplier-import-undecided')).toBeVisible();
    await expect(apply).toBeDisabled();
    await page.getByTestId('supplier-import-overwrite').click();
    await expect(apply).toHaveText(/更新已有的 1 家/);
    await apply.click();
    await expect(page.getByTestId('supplier-import-result')).toContainText('更新已有的 1 家');

    // 负责人批量准入：这家还没登记营业执照，列出来但勾不了
    await page.goto('/erp/info/suppliers');
    await page.getByTestId('batch-admission-open').click();
    const batch = page.getByTestId('batch-admission');
    await expect(batch).toContainText(name);
    await expect(page.getByTestId(`batch-admission-${code}`)).toBeDisabled();
    await expect(page.getByTestId('batch-admission-submit')).toBeDisabled();
    await page.keyboard.press('Escape');

    // 档案里打开这家：入库资料是导入的那份，准入还没做
    await page.getByRole('button', { name: new RegExp(code) }).click();
    const edit = page.getByRole('dialog', { name: new RegExp(`编辑供应商 · ${name}`) });
    await expect(edit.getByTestId('sp-entity')).toHaveValue('domestic');
    await expect(edit.getByTestId('sp-credit')).toHaveValue(credit);
    await expect(edit.getByTestId('supplier-admission').getByText('待准入', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');

    // 用完停用（不留在别的用例的下拉里）
    const sup = ((await (await page.request.get('/api/inventory/suppliers')).json()) as { id: number; code: string }[]).find((x) => x.code === code)!;
    expect((await page.request.put(`/api/inventory/suppliers/${sup.id}`, { data: { code, name, active: false } })).ok()).toBe(true);
  });
});
