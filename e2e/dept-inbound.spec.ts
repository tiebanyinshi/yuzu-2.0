// 部门入库（店主 2026-12-25，docs/DEPT_ASSETS.md 第 6.2 节）：
//   自己买的，系统里没有 → 写名称先交上去 → 采购选上物料、折好数量 → 库管签字 → 进部门小仓，不记货款。
//   直接送到部门 → 库管写原因、填票据上的价 → 签字后进部门小仓。
// 依赖演示数据（店主 linlan、物资 lixiao、采购 zhouyi，密码 yuzu2026）。会登记单据，只在门店电脑尺寸执行；断言用相对变化。
import { expect, test, type Browser, type Page } from '@playwright/test';
import { passPortal } from './portal';
import { RECEIPT_PNG } from './receipt-photo';
import { pickNth } from './pick-item';

async function as(browser: Browser, username: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  return page;
}
const json = async <T>(p: Page, url: string) => (await (await p.request.get(url)).json()) as T;
async function addPhoto(page: Page) {
  await page.getByTestId('inbound-photos-input').setInputFiles({ name: '小票.png', mimeType: 'image/png', buffer: Buffer.from(RECEIPT_PNG, 'base64') });
  await page.getByTestId('inbound-photos').locator('..').locator('img').first().waitFor();
}

test.describe('部门入库', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会登记单据的流程只在门店电脑尺寸执行一次');

  test('自己买的、系统里没有的：先交上去 → 采购补物料 → 库管签字进小仓', async ({ browser }) => {
    test.setTimeout(150_000);
    const owner = await as(browser, 'linlan');
    const bar = (await json<{ id: number; name: string }[]>(owner, '/api/inventory/departments')).find((d) => d.name === '餐饮部')!;
    const stock = async () => (await json<{ code: string; stockMilli: number }[]>(owner, `/api/erp/dept-stock/${bar.id}/stock`)).find((r) => r.code === 'M001')?.stockMilli ?? 0;
    const before = await stock();
    const name = `E2E 小店拖鞋 ${Date.now()}`;

    // 从部门资产页的「入库」进来
    await owner.goto(`/erp/dept-assets?dept=${bar.id}`);
    await owner.getByTestId('dept-inbound').click();
    await owner.getByTestId('inbound-self').click();
    const submit = owner.getByTestId('inbound-submit');
    await expect(submit).toBeDisabled();
    await owner.getByTestId('inbound-unknown').click();
    await owner.getByTestId('inbound-name').fill(name);
    await owner.getByTestId('inbound-unit').fill('箱');
    await owner.getByTestId('inbound-qty').fill('1');
    await owner.getByTestId('inbound-amount').fill('60');
    await addPhoto(owner);
    await submit.click();
    const row = owner.getByTestId('inbound-list').getByRole('button').filter({ hasText: name });
    await expect(row).toContainText('等采购建物料');
    await row.click();
    const id = Number(new URL(owner.url()).searchParams.get('in'));

    const buyer = await as(browser, 'zhouyi');
    await buyer.goto(`/inventory/dept-inbound?view=missing&in=${id}`);
    const detail = buyer.getByTestId('inbound-detail');
    await detail.getByPlaceholder(/选建好的物料/).fill('M001');
    await buyer.getByRole('listbox').getByRole('option').first().click();
    await detail.getByLabel(/折合多少/).fill('20');
    await buyer.getByTestId('inbound-link').click();
    await expect(detail.getByTestId('inbound-status')).toHaveText('等库管签字');

    const keeper = await as(browser, 'lixiao');
    await keeper.goto('/inventory/dept-inbound');
    await keeper.getByTestId(`inbound-${id}`).click();
    await keeper.getByTestId('inbound-sign').click();
    await expect(keeper.getByTestId('inbound-detail').getByTestId('inbound-status')).toHaveText('已入库');
    expect(await stock()).toBe(before + 20_000);
    const b = await json<{ receipt: { id: number } }>(keeper, `/api/erp/dept-inbounds/${id}`);
    expect(await json(owner, `/api/inventory/docs/${b.receipt.id}`)).toMatchObject({ amountCents: 6000, supplier: null });
  });

  test('直接送到部门：库管写原因、填票据上的价才能签字', async ({ browser }) => {
    test.setTimeout(120_000);
    const owner = await as(browser, 'linlan');
    const bar = (await json<{ id: number; name: string }[]>(owner, '/api/inventory/departments')).find((d) => d.name === '餐饮部')!;
    await owner.goto(`/erp/dept-inbound/new/direct?dept=${bar.id}`);
    await pickNth(owner, 'inbound-supplier');
    await owner.getByPlaceholder(/搜收到的东西/).fill('M001');
    await owner.getByRole('listbox').getByRole('option').first().click();
    await owner.getByTestId('inbound-qty').fill('3');
    await addPhoto(owner);
    await owner.getByTestId('inbound-submit').click();
    const row = owner.getByTestId('inbound-list').getByRole('button').first();
    await expect(row).toContainText('等库管签字');
    await row.click();
    const id = Number(new URL(owner.url()).searchParams.get('in'));

    const keeper = await as(browser, 'lixiao');
    await keeper.goto(`/inventory/dept-inbound?in=${id}`);
    await expect(keeper.getByTestId('inbound-sign')).toBeDisabled();
    await keeper.getByTestId('inbound-sign-note').fill('E2E 直接送到位');
    await keeper.getByTestId('inbound-detail').getByLabel('票据上的单价').fill('2');
    await keeper.getByTestId('inbound-sign').click();
    await expect(keeper.getByTestId('inbound-detail').getByTestId('inbound-status')).toHaveText('已入库');
  });
});
