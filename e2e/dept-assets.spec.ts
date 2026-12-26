// 部门资产页（店主 2026-12-25，docs/DEPT_ASSETS.md 第 4 节）浏览器验收：打开就有东西、按大类筛、拼音首字母搜、行里直接填用掉了与报损、
// 勾几样一起填、整张耗用单打开就列出现有的、断网时记进「结果待确认」只记一次、旧地址跳转。
// 依赖 seed-demo 与 seed-inventory-demo（仅独立演示库）。账号：店主 linlan，密码 yuzu2026。会改演示数据，断言都用相对变化。
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

async function login(page: Page, username: string, landing: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('heading', { name: landing })).toBeVisible({ timeout: 30_000 });
}
const getJson = async <T>(page: Page, url: string) => (await (await page.request.get(url)).json()) as T;

/** 建几样自己的东西、补录进水吧：别的用例改不到 */
async function prepare(page: Page, names: string[]) {
  const tag = String(Date.now()).slice(-8);
  const bar = (await getJson<{ departments: { id: number; name: string; warehouseId: number }[] }>(page, '/api/erp/dept-stock/meta')).departments.find((d) => d.name === '餐饮部')!;
  const me = await getJson<{ calendarToday: string }>(page, '/api/auth/me');
  const items: { id: number; code: string; name: string }[] = [];
  for (const [i, n] of names.entries()) {
    const r = await page.request.post('/api/inventory/materials', {
      data: { code: `DA${tag}${i}`, name: `${n}${tag}`, inventoryUnit: '个', purchaseUnit: '箱', purchaseFactorMilli: 10_000 },
    });
    expect(r.status(), await r.text()).toBe(201);
    items.push({ id: ((await r.json()) as { id: number }).id, code: `DA${tag}${i}`, name: `${n}${tag}` });
  }
  const open = await page.request.post('/api/erp/dept-stock/docs', {
    data: {
      clientKey: crypto.randomUUID(),
      action: 'submit',
      approveNow: true,
      docType: 'opening',
      docDate: me.calendarToday,
      warehouseId: bar.warehouseId,
      lines: items.map((x) => ({ materialId: x.id, qtyMilli: 20_000 })),
    },
  });
  expect(open.status(), await open.text()).toBe(201);
  const left = async (code: string) => (await getJson<{ code: string; stockMilli: number }[]>(page, `/api/erp/dept-stock/${bar.id}/stock`)).find((r) => r.code === code)!.stockMilli / 1000;
  return { bar, items, left };
}

test.describe('部门资产', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会登记单据的流程只在门店电脑尺寸执行一次');

  test('打开就有东西；拼音首字母搜；行里填用掉了、报损；勾两样一起填', async ({ page }) => {
    await login(page, 'linlan', '会员工作台');
    const { bar, items, left } = await prepare(page, ['验收抹布', '验收纸杯']);
    const [cloth, cup] = [items[0]!, items[1]!];
    // 以前的地址照样打得开
    await page.goto(`/erp/dept-stock?dept=${bar.id}`);
    await expect(page).toHaveURL(new RegExp(`/erp/dept-assets\\?dept=${bar.id}`));
    const list = page.getByTestId('dept-stock-list');
    await expect(list.getByRole('listitem').first()).toBeVisible();
    await page.getByTestId('dept-search').fill('ysmb');
    const row = list.getByRole('listitem').filter({ hasText: cloth.code });
    await expect(row).toBeVisible();
    await expect(list.getByText(cup.name)).toHaveCount(0);

    await page.getByTestId(`row-direct_use-${cloth.code}`).click();
    const submit = page.getByTestId('quick-submit');
    await expect(submit).toBeDisabled();
    await row.getByRole('textbox', { name: /用掉多少/ }).fill('3');
    await row.getByRole('radio', { name: '清洁卫生' }).click();
    await submit.click();
    await expect(page.getByText('已记耗用，库存已减')).toBeVisible();
    expect(await left(cloth.code)).toBe(17);

    // 选「其他」要写明
    await page.getByTestId(`row-direct_use-${cloth.code}`).click();
    await row.getByRole('textbox', { name: /用掉多少/ }).fill('1');
    await row.getByRole('radio', { name: '其他' }).click();
    await expect(submit).toBeDisabled();
    await expect(row.getByText('写明用在哪')).toBeVisible();
    await row.getByRole('button', { name: '取消' }).click();

    await page.getByTestId(`row-damage-${cloth.code}`).click();
    await row.getByRole('textbox', { name: /报损多少/ }).fill('2');
    await row.getByLabel('报损原因').fill('E2E 破了');
    await submit.click();
    await expect(page.getByText(/已记报损，库存已减|已提交，负责人确认后才减库存/)).toBeVisible();

    await page.getByTestId('dept-search').fill(cloth.name.slice(-8));
    await page.getByTestId('dept-pick').click();
    await page.getByTestId(`pick-${cloth.code}`).check();
    await page.getByTestId(`pick-${cup.code}`).check();
    const before = await left(cloth.code);
    await page.getByTestId('batch-direct_use').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox', { name: new RegExp(`${cloth.name}用掉多少`) }).fill('4');
    await expect(dialog.getByText('每样都要填数量')).toBeVisible();
    await dialog.getByRole('textbox', { name: new RegExp(`${cup.name}用掉多少`) }).fill('5');
    await dialog.getByRole('radio', { name: '客用消耗' }).click();
    await dialog.getByTestId('quick-submit').click();
    await expect(dialog).toBeHidden();
    expect(await left(cloth.code)).toBe(before - 4);
    expect(await left(cup.code)).toBe(15);
    // 两样在同一张单里
    await page.getByRole('radio', { name: '记录' }).click();
    await expect(page.getByText(new RegExp(`直接耗用 · .*${cloth.name}`)).first()).toContainText(cup.name);
  });

  test('整张耗用单：打开就列出现有的，只填用掉的几样，选了用途不用写说明', async ({ page }) => {
    await login(page, 'linlan', '会员工作台');
    const { bar, items, left } = await prepare(page, ['整单抹布', '整单纸杯', '整单吸管']);
    await page.goto(`/erp/dept-assets?dept=${bar.id}`);
    await page.getByTestId('dept-new-direct_use').click();
    await expect(page.getByTestId(`fill-${items[0]!.code}`)).toBeVisible();
    const go = page.getByRole('button', { name: '确认耗用' });
    await page.getByTestId('use-purpose').selectOption('客用消耗');
    await expect(go).toBeDisabled();
    await page
      .getByTestId(`fill-${items[0]!.code}`)
      .getByRole('textbox', { name: /耗用数量/ })
      .fill('2');
    await page.getByTestId('fill-search').fill('zdzb');
    await page
      .getByTestId(`fill-${items[1]!.code}`)
      .getByRole('textbox', { name: /耗用数量/ })
      .fill('30');
    await expect(page.getByText('库存不足，当前 20 个')).toBeVisible();
    await expect(go).toBeDisabled();
    await page
      .getByTestId(`fill-${items[1]!.code}`)
      .getByRole('textbox', { name: /耗用数量/ })
      .fill('6');
    await page.getByTestId('fill-only-filled').click();
    await expect(page.getByTestId(`fill-${items[0]!.code}`)).toBeVisible();
    await expect(page.getByTestId(`fill-${items[2]!.code}`)).toHaveCount(0);
    await go.click();
    await expect(page.getByText('直接耗用已生效')).toBeVisible();
    expect([await left(items[0]!.code), await left(items[1]!.code), await left(items[2]!.code)]).toEqual([18, 14, 20]);
  });

  test('没收到结果：记进「结果待确认」，按原内容重新提交只减一次', async ({ page }) => {
    await login(page, 'linlan', '会员工作台');
    const { bar, items, left } = await prepare(page, ['断网抹布']);
    const code = items[0]!.code;
    await page.goto(`/erp/dept-assets?dept=${bar.id}`);
    // 请求到了服务端、回包丢了；查回也先断着，留给员工自己点
    await page.route('**/api/erp/dept-stock/docs', async (route) => {
      await route.fetch();
      await route.abort('connectionreset');
    });
    await page.route('**/api/erp/ops/**', (route) => route.abort('connectionreset'));
    await page.getByTestId('dept-search').fill(code);
    await page.getByTestId(`row-direct_use-${code}`).click();
    await page.getByRole('textbox', { name: /用掉多少/ }).fill('3');
    await page.getByRole('radio', { name: '客用消耗' }).click();
    await page.getByTestId('quick-submit').click();
    const pending = page.getByTestId('erp-pending');
    await expect(pending).toContainText(items[0]!.name);
    expect(await left(code)).toBe(17);
    await page.unroute('**/api/erp/dept-stock/docs');
    await page.unroute('**/api/erp/ops/**');
    await pending.getByRole('button', { name: /重新提交/ }).click();
    await expect(pending).toHaveCount(0);
    expect(await left(code)).toBe(17);
  });

  test('位置：设两处、排路线、站在一处勾东西、一样放两处；签收时写出放哪；二维码打开这一处', async ({ page }) => {
    await login(page, 'linlan', '会员工作台');
    const { bar, items } = await prepare(page, ['位置抹布', '位置纸杯']);
    const tag = String(Date.now()).slice(-6);
    const [front, back] = [`前台${tag}`, `库房${tag}`];
    await page.goto(`/erp/dept-assets?dept=${bar.id}`);
    await page.getByTestId('places-open').click();
    const sheet = page.getByTestId('places-sheet');
    await expect(sheet).toBeVisible();
    for (const name of [front, back]) {
      if (!(await sheet.getByTestId('place-name').isVisible())) await sheet.getByTestId('place-add').click();
      await sheet.getByTestId('place-name').fill(name);
      await sheet.getByTestId('place-save').click();
      await expect(sheet.getByRole('button', { name: new RegExp(name) }).first()).toBeVisible();
      // 列表先刷新、录入框随后才收起：等它收起再加下一处，不然会往正要消失的框里填
      await expect(sheet.getByTestId('place-name')).toHaveCount(0);
    }
    const places = async () =>
      await getJson<{ places: { id: number; name: string; active: boolean }[]; materials: { materialId: number; placeId: number; parMilli: number | null; receiveHere: boolean }[] }>(
        page,
        `/api/erp/dept-stock/${bar.id}/places`,
      );
    const idOf = async (name: string) => (await places()).places.find((p) => p.name === name)!.id;
    const [frontId, backId] = [await idOf(front), await idOf(back)];
    await sheet.getByRole('button', { name: `${back}往前` }).click();
    await expect.poll(async () => (await places()).places.filter((p) => p.id === frontId || p.id === backId).map((p) => p.id)).toEqual([backId, frontId]);

    // 站在库房勾
    await sheet
      .getByTestId(`place-${backId}`)
      .getByRole('button', { name: new RegExp(back) })
      .first()
      .click();
    await expect(page.getByTestId('place-here')).toContainText(back);
    await page.getByTestId('add-here').click();
    for (const x of items) await page.getByTestId(`here-${x.code}`).check();
    await page.getByTestId('add-here-save').click();
    const list = page.getByTestId('dept-stock-list');
    await expect(list.getByRole('listitem')).toHaveCount(2);

    // 抹布另放前台，来货先放前台
    await page.getByTestId(`row-place-${items[0]!.code}`).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByTestId(`at-${frontId}`).check();
    await dialog.getByLabel(`${front}应放多少`).fill('5');
    await dialog.getByRole('checkbox', { name: '来货先放这里' }).last().check();
    await dialog.getByTestId('item-places-save').click();
    await expect(dialog).toBeHidden();
    expect((await places()).materials.filter((m) => m.materialId === items[0]!.id && m.receiveHere).map((m) => m.placeId)).toEqual([frontId]);

    // 仓库再发来 3 个抹布：签收时写着放前台
    const me = await getJson<{ calendarToday: string }>(page, '/api/auth/me');
    const post = async (data: Record<string, unknown>) => {
      const r = await page.request.post('/api/inventory/docs', { data: { clientKey: crypto.randomUUID(), docDate: me.calendarToday, ...data } });
      expect(r.status(), await r.text()).toBe(201);
      return ((await r.json()) as { doc: { id: number } }).doc.id;
    };
    await post({ docType: 'opening', approveNow: true, lines: [{ materialId: items[0]!.id, qtyMilli: 9000 }] });
    const issue = await post({ docType: 'issue', departmentId: bar.id, handler: 'E2E', lines: [{ materialId: items[0]!.id, qtyMilli: 3000 }] });
    await page.goto(`/erp/dept-assets?dept=${bar.id}&view=todo&doc=${issue}`);
    await expect(page.getByTestId(`sign-place-${items[0]!.code}`)).toContainText(front);
    await page.getByTestId('dept-sign-submit').click();
    await expect(page.getByText('没有差异', { exact: true })).toBeVisible();

    await page.goto(`/print/dept-places/${bar.id}`);
    const label = page.getByTestId('place-label').filter({ hasText: back });
    const url = await label.locator('svg').getAttribute('data-qr');
    await page.goto(url!);
    await expect(page.getByTestId('place-here')).toContainText(back);

    // 停用以后不再出现，不留给别的用例
    await page.getByTestId('places-open').click();
    for (const id of [frontId, backId]) {
      await page.getByTestId(`place-edit-${id}`).click();
      await page.getByTestId('place-stop').click();
      await expect(page.getByTestId(`place-${id}`)).toHaveCount(0);
    }
  });

  test('设备：换保管人；报损批准以后卡片报废、从列表去掉', async ({ page }) => {
    await login(page, 'linlan', '会员工作台');
    const bar = (await getJson<{ id: number; name: string }[]>(page, '/api/inventory/departments')).find((d) => d.name === '餐饮部')!;
    const me = await getJson<{ calendarToday: string }>(page, '/api/auth/me');
    const made = await page.request.post('/api/erp/assets', {
      data: { clientKey: crypto.randomUUID(), name: `E2E 冰箱${Date.now()}`, category: 'fixed', departmentId: bar.id, originalCents: 200_000, acquiredOn: me.calendarToday },
    });
    expect(made.status(), await made.text()).toBe(201);
    const card = ((await made.json()) as { card: { id: number; assetNo: string; name: string } }).card;
    await page.goto(`/erp/dept-assets?dept=${bar.id}&cat=fixed`);
    const row = page.getByTestId(`asset-${card.assetNo}`);
    await expect(row).toContainText('没有保管人');
    await expect(row).not.toContainText('2,000');
    await page.getByTestId(`asset-move-${card.assetNo}`).click();
    await page.getByTestId('asset-keeper').selectOption({ index: 1 });
    await page.getByTestId('asset-move-save').click();
    await expect(row).toContainText('保管人');
    // 店主自己报的一并批准：卡片直接报废、从列表里去掉
    await page.getByTestId(`asset-scrap-${card.assetNo}`).click();
    await expect(page.getByTestId('asset-scrap-save')).toBeDisabled();
    await page.getByTestId('asset-scrap-reason').fill('E2E 压缩机烧了');
    await page.getByTestId('asset-scrap-save').click();
    await expect(row).toHaveCount(0);
    expect((await getJson<{ status: string }>(page, `/api/erp/assets/${card.id}`)).status).toBe('scrapped');
  });
});

test('部门资产在各种宽度都不横向溢出', async ({ page }) => {
  await login(page, 'linlan', '会员工作台');
  const bar = (await getJson<{ id: number; name: string }[]>(page, '/api/inventory/departments')).find((d) => d.name === '餐饮部')!;
  const at = `/erp/dept-assets?dept=${bar.id}`;
  for (const url of [
    at,
    `${at}&view=todo`,
    `${at}&view=use`,
    `${at}&view=virtual`,
    `${at}&cat=fixed`,
    `/erp/dept-assets/new/direct_use?dept=${bar.id}`,
    `/erp/dept-assets/new/damage?dept=${bar.id}`,
  ]) {
    await page.goto(url);
    await page.waitForLoadState('networkidle');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), url).toBeLessThanOrEqual(1);
  }
});
