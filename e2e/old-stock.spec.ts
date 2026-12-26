// 旧货入库、旧货出库（店主 2026-12-24、2026-12-26，docs/OLD_STOCK.md）：库管按钮进来、导入自己的登记表、有问题的留着改不挡别的先入、断网不多录一遍；
// 出库单导进来按部门出到小仓，总仓不够的留着；
// 采购补资料换正式编码、并到已有的；店主关掉以后入口没了、库存还在。
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { passPortal } from './portal';

const PHONE = { width: 360, height: 800 };
const stamp = () => randomUUID().slice(0, 6);
type Mat = {
  id: number;
  code: string;
  name: string;
  stockMilli: number;
  deptStockMilli: number;
  active: boolean;
  inventoryUnit: string;
  refPriceCents: number | null;
  formerCodes: string[];
  infoPending: boolean;
};

async function as(browser: Browser, username: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page).not.toHaveURL(/login/);
  return page;
}
const mats = async (page: Page) => (await (await page.request.get('/api/inventory/materials')).json()) as Mat[];
const all = async (page: Page) => (await (await page.request.get('/api/inventory/materials?all=1')).json()) as Mat[];
const upload = (page: Page, lines: string[]) =>
  page.getByTestId('old-file').setInputFiles({ name: 'old.csv', mimeType: 'text/csv', buffer: Buffer.from(`\ufeff${['序号,品名,规格,单位,数量,库位', ...lines].join('\n')}`) });
const rowOf = (page: Page, name: string) => page.getByTestId('old-row').filter({ has: page.locator(`input[value="${name}"]`) });
const submit = async (page: Page) => {
  await page.getByTestId('old-submit').click();
  await page.getByTestId('old-confirm').click();
};
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width);

test.describe('旧货入库', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会录库存的流程只在门店电脑尺寸执行一次');

  test('库管导入自己的登记表：已有的加数量，没有的自动建，差数量的留着改；同一份表再导先提醒；手机宽度也放得下', async ({ browser }) => {
    test.setTimeout(120_000);
    // 自己建一样系统里已有的：共用的演示物料别的用例也会录，重跑时会变成「之前录过」
    const buyer = await as(browser, 'zhouyi');
    const existing = await buyer.request.post('/api/inventory/materials', {
      data: { code: `E2E${stamp()}`, name: `验收梳子${stamp()}`, category: '', inventoryUnit: '把', purchaseUnit: '箱', purchaseFactorMilli: 300_000 },
    });
    expect(existing.ok(), await existing.text()).toBe(true);
    const known = (await existing.json()) as Mat;
    const keeper = await as(browser, 'lixiao');
    const [soap, odd, warm] = [`验收沐浴露${stamp()}`, `验收${stamp()}`, `验收暖贴${stamp()}`];
    await keeper.goto('/inventory');
    await keeper.getByTestId('inv-old-stock').click();
    await expect(keeper.getByTestId('old-file')).toBeAttached();
    const lines = [`1,${known.name},,箱,2,`, `2,${soap},1L,瓶,30,A-01`, `3,${odd},,件,3,`, `4,${warm},,片,,C-03`, '合计,,,,35,'];
    await upload(keeper, lines);
    await expect(keeper.getByTestId('old-row')).toHaveCount(4);
    // 写的是箱：一键换算成系统的单位
    await rowOf(keeper, known.name).getByTestId('old-convert').click();
    await expect(rowOf(keeper, known.name).getByTestId('old-convert')).toHaveCount(0);
    await expect(rowOf(keeper, warm)).toContainText('数量没填');
    await expect(keeper.getByTestId('old-ready')).toContainText('可以入库 3 行');

    await keeper.setViewportSize(PHONE);
    await fits(keeper);
    await keeper.setViewportSize({ width: 1280, height: 720 });
    await expect(keeper.getByTestId('old-submit')).toBeInViewport();

    await submit(keeper);
    await expect(keeper.getByTestId('old-done')).toContainText('已入库 3 行');
    await expect(keeper.getByTestId('old-row')).toHaveCount(1);
    await expect(rowOf(keeper, warm)).toBeVisible();
    const now = await mats(keeper);
    expect(now.find((m) => m.id === known.id)!.stockMilli).toBe(600_000);
    expect(now.find((m) => m.name === soap)).toMatchObject({ stockMilli: 30_000, infoPending: true, code: expect.stringMatching(/^\d{8}$/) });
    expect(now.find((m) => m.name === odd)).toMatchObject({ stockMilli: 3000, infoPending: true, code: expect.stringMatching(/^LS-\d{4,}$/) });

    // 同一份表又导一遍：录过的先问，一次都去掉
    await upload(keeper, lines);
    await expect(rowOf(keeper, soap)).toContainText('录过 30 瓶');
    await keeper.getByTestId('old-drop-again').click();
    await expect(rowOf(keeper, soap)).toHaveCount(0);
  });

  test('表里的公式坏了：写明是哪一列、怎么改；好的照样入库，坏的在那一行改好再入；出库一样', async ({ browser }) => {
    const keeper = await as(browser, 'lixiao');
    const [good, bad] = [`${stamp()}验收毛刷`, `${stamp()}验收水桶`];
    await keeper.goto('/inventory/old-stock');
    await upload(keeper, [`1,${good},,把,5,#REF!`, `2,#REF!,,个,2,`, `3,#REF!,,个,2,`]);
    const notice = keeper.getByTestId('old-formula-errors');
    await expect(notice).toContainText('品名 · 2 行：表里是 #REF!，公式要取数的工作表或格子被删掉了');
    await expect(notice).toContainText('粘贴为数值');
    await expect(keeper.getByTestId('old-row').nth(0)).toContainText('存放位置的公式坏了，表里是 #REF!，当没填');
    await expect(keeper.getByTestId('old-row').nth(2)).toContainText('名称的公式坏了，表里是 #REF!');
    await expect(keeper.getByTestId('old-ready')).toContainText('可以入库 1 行');
    await keeper.setViewportSize(PHONE);
    await fits(keeper);
    await keeper.setViewportSize({ width: 1280, height: 720 });
    // 改好一行，那一行的提示就没了
    await keeper.getByTestId('old-row').nth(1).getByLabel('第 2 行名称').fill(bad);
    await expect(notice).toContainText('品名 · 1 行');
    await expect(keeper.getByTestId('old-ready')).toContainText('可以入库 2 行');
    await submit(keeper);
    await expect(keeper.getByTestId('old-done')).toContainText('已入库 2 行');
    await expect(keeper.getByTestId('old-row')).toHaveCount(1);
    const now = await mats(keeper);
    expect(now.find((m) => m.name === good)).toMatchObject({ stockMilli: 5000 });
    expect(now.find((m) => m.name === bad)).toMatchObject({ stockMilli: 2000 });
    expect(now.filter((m) => m.name.startsWith('#'))).toHaveLength(0);

    // 出库：部门坏了的一行一行选，不会选一个就都跟着变
    await keeper.goto('/inventory/old-stock/out');
    await keeper.getByTestId('old-file').setInputFiles({
      name: '出库单.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(`\ufeff商品名称,单位,实发数量,领用部门\n${good},把,1,#REF!\n${bad},个,1,#REF!`),
    });
    await expect(notice).toContainText('领用部门 · 2 行');
    await expect(notice).toContainText('部门要是整列都坏了');
    await keeper.getByTestId('old-row').nth(0).getByLabel('领用部门').selectOption({ label: '男宾部' });
    await expect(notice).toContainText('领用部门 · 1 行');
    await expect(keeper.getByTestId('old-row').nth(1)).toContainText('部门的公式坏了');
    await expect(keeper.getByTestId('old-ready')).toContainText('可以出库 1 行');
  });

  test('断网没收到结果：在页面上查回，只录了一次，录好的那几行去掉', async ({ browser }) => {
    const keeper = await as(browser, 'lixiao');
    const name = `断网旧货${stamp()}`;
    await keeper.goto('/inventory/old-stock');
    await upload(keeper, [`1,${name},,个,7,`]);
    await expect(keeper.getByTestId('old-row')).toHaveCount(1);
    // 服务端写进去了、回答丢在路上
    await keeper.route('**/api/inventory/old-stock', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      await route.fetch();
      await route.abort('connectionreset');
    });
    // 进页面会自动查一次：先让它也查不到，看得见「待确认」时明细锁着
    await keeper.route('**/api/erp/ops/**', (route) => route.abort('connectionreset'));
    await submit(keeper);
    await expect(keeper.getByText('旧货入库结果待确认')).toBeVisible();
    await expect(keeper.getByTestId('old-row').locator('input').first()).toBeDisabled();
    await expect(keeper.getByTestId('old-submit')).toBeDisabled();
    await keeper.unroute('**/api/inventory/old-stock');
    await keeper.unroute('**/api/erp/ops/**');
    await keeper.getByRole('button', { name: '查回结果' }).click();
    await expect(keeper.getByTestId('old-done')).toContainText('已入库 1 行');
    await expect(keeper.getByTestId('old-row')).toHaveCount(0);
    const list = (await mats(keeper)).filter((m) => m.name === name);
    expect(list).toMatchObject([{ stockMilli: 7000 }]);
  });

  test('库管导入出库单：选部门、认不出的部门选一次、总仓不够的留着；出到部门小仓；同一张单再导先提醒', async ({ browser }) => {
    test.setTimeout(120_000);
    const keeper = await as(browser, 'lixiao');
    // 随机码放前面：小类按名称末尾的品名猜，「牛肉a64f11」这样以字母接着的认不出是食材
    const [towel, beef] = [`${stamp()}验收浴巾`, `${stamp()}验收牛肉`];
    // 先照进货表录进来：同一样分两天、两行写，数量加在一起
    await keeper.goto('/inventory/old-stock');
    await keeper.getByTestId('old-file').setInputFiles({
      name: '入库明细.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        `\ufeff序号,日期,供应商/部门,名称,规格及单位,数量,单价,总价\n1,2026-12-01,合成供应商,${towel},条,30,12.5,375\n2,,,${beef},斤,10,40,400\n3,2026-12-03,,${towel},条,10,12.5,125`,
      ),
    });
    await expect(keeper.getByTestId('old-row')).toHaveCount(3);
    await expect(keeper.getByTestId('old-row').nth(2)).toContainText('和第 2 行是同一样');
    await expect(keeper.getByTestId('old-ready')).toContainText('可以入库 3 行（2 样');
    await submit(keeper);
    await expect(keeper.getByTestId('old-done')).toContainText('2026-12-03');
    // 表里的单价带上了：库管的物料列表不带参考价，用采购的账号看
    const buyer = await as(browser, 'zhouyi');
    expect((await mats(buyer)).find((m) => m.name === towel)).toMatchObject({ stockMilli: 40_000, refPriceCents: 1250 });

    await keeper.goto('/inventory');
    await keeper.getByTestId('inv-old-stock-out').click();
    await expect(keeper).toHaveURL(/old-stock\/out$/);
    const bill = (lines: string[]) =>
      keeper.getByTestId('old-file').setInputFiles({
        name: '出库单.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(`\ufeff${['序号,商品编码,商品名称,规格型号,单位,应发数量,实发数量,单价,金额,备注,部门', ...lines].join('\n')}`),
      });
    // 只有序号的空白单子：说清楚，不是没反应
    await bill(['1,,,,,,,,,,', '2,,,,,,,,,,']);
    await expect(keeper.getByTestId('old-empty')).toBeVisible();
    const lines = [`1,,${towel},,条,12,10,,,,`, `2,,${beef},,斤,4,4,,,,后厨那边`, `3,,${beef},,斤,2,2,,,,后厨那边`, `4,,${towel},,条,99,99,,,,男宾`];
    await bill(lines);
    await expect(keeper.getByTestId('old-row')).toHaveCount(4);
    // 没写部门的按上面选的；认不出的选一次，写法一样的一起改
    const first = keeper.getByTestId('old-row').nth(0);
    await expect(first).toContainText('要选领用部门');
    await keeper.locator('#old-dept').selectOption({ label: '男宾部' });
    await expect(first).toContainText('放进男宾部小仓');
    const second = keeper.getByTestId('old-row').nth(1);
    await expect(second).toContainText('没有「后厨那边」这个部门');
    await second.getByLabel('领用部门').selectOption({ label: '出品部' });
    await expect(keeper.getByTestId('old-row').nth(2)).toContainText('出品部领走就算用掉');
    await expect(keeper.getByTestId('old-row').nth(3)).toContainText('总仓只剩 30 条');
    await expect(keeper.getByTestId('old-ready')).toContainText('可以出库 3 行（2 样）');
    await keeper.setViewportSize(PHONE);
    await fits(keeper);
    await keeper.setViewportSize({ width: 1280, height: 720 });
    await submit(keeper);
    await expect(keeper.getByTestId('old-done')).toContainText('已出库 3 行');
    await expect(keeper.getByTestId('old-done')).toContainText('出品部');
    await expect(keeper.getByTestId('old-row')).toHaveCount(1);
    const now = await mats(keeper);
    expect(now.find((m) => m.name === towel)).toMatchObject({ stockMilli: 30_000, deptStockMilli: 10_000 });
    expect(now.find((m) => m.name === beef)).toMatchObject({ stockMilli: 4000, deptStockMilli: 0 });

    await bill(lines.slice(0, 1));
    await expect(keeper.getByTestId('old-row').first()).toContainText('给男宾部录过 10 条');
    await keeper.getByTestId('old-again').click();
    await expect(keeper.getByTestId('old-ready')).toContainText('可以出库 1 行');
  });

  test('采购补资料：新物品补齐换正式编码；其实已有的并过去，数量跟着走', async ({ browser }) => {
    test.setTimeout(120_000);
    const keeper = await as(browser, 'lixiao');
    const [fresh, twin] = [`验收${stamp()}`, `验收重的${stamp()}`];
    const base = (await mats(keeper)).find((m) => m.code === 'M003')!;
    const made = await keeper.request.post('/api/inventory/old-stock', {
      data: {
        clientKey: randomUUID(),
        fileName: '',
        rows: [
          { row: 1, materialId: null, name: fresh, spec: '', unit: '件', qtyMilli: 3000, categoryId: null, location: '', again: false },
          { row: 2, materialId: null, name: twin, spec: '', unit: base.inventoryUnit, qtyMilli: 20_000, categoryId: null, location: '', again: false },
        ],
      },
    });
    expect(made.ok(), await made.text()).toBe(true);

    const buyer = await as(browser, 'zhouyi');
    await buyer.goto('/erp/info');
    await buyer.getByTestId('material-fill-filter').click();
    await buyer
      .getByRole('row', { name: new RegExp(fresh) })
      .getByRole('button', { name: '补资料' })
      .click();
    const dialog = buyer.getByTestId('fill-dialog');
    await dialog.getByTestId('fill-category').click();
    await dialog.getByTestId('fill-category-0407').click();
    await dialog.getByRole('textbox', { name: /参考价/ }).fill('12.5');
    // 先补一部分也能存，说清还缺什么
    await buyer.getByTestId('fill-save').click();
    await expect(buyer.getByText('已保存，还缺供应商')).toBeVisible();
    await buyer
      .getByRole('row', { name: new RegExp(fresh) })
      .getByRole('button', { name: '补资料' })
      .click();
    await dialog.getByRole('combobox', { name: '供应商' }).selectOption({ index: 1 });
    await buyer.getByTestId('fill-save').click();
    await expect(buyer.getByRole('row', { name: new RegExp(fresh) })).toHaveCount(0);
    expect((await mats(buyer)).find((m) => m.name === fresh)).toMatchObject({
      code: expect.stringMatching(/^0407\d{4}$/),
      refPriceCents: 1250,
      infoPending: false,
      stockMilli: 3000,
      formerCodes: [expect.stringMatching(/^LS-/)],
    });

    const before = (await mats(buyer)).find((m) => m.id === base.id)!;
    await buyer
      .getByRole('row', { name: new RegExp(twin) })
      .getByRole('button', { name: '补资料' })
      .click();
    await dialog.getByRole('radio', { name: '其实已有，合并过去' }).click();
    await dialog.getByTestId('fill-into-search').fill(base.code);
    await dialog.getByTestId(`fill-into-${base.id}`).click();
    await buyer.setViewportSize(PHONE);
    await fits(buyer);
    await buyer.setViewportSize({ width: 1280, height: 720 });
    await buyer.getByTestId('fill-save').click();
    await expect(buyer.getByText(`已并到「${base.name}」`)).toBeVisible();
    const after = await all(buyer);
    expect(after.find((m) => m.id === base.id)!.stockMilli).toBe(before.stockMilli + 20_000);
    expect(after.find((m) => m.name === twin)).toMatchObject({ active: false, stockMilli: 0 });
  });

  test('店主关掉：入口没了、页面录不了；再打开又有', async ({ browser }) => {
    const owner = await as(browser, 'linlan');
    const set = async (on: boolean) => {
      await owner.goto('/erp/settings/inventory');
      await owner.getByTestId('inv-old-stock-switch').getByRole('checkbox').setChecked(on);
      const saved = owner.waitForResponse((r) => r.url().endsWith('/api/inventory/settings') && r.request().method() === 'PUT');
      await owner.getByRole('button', { name: '保存库存规则' }).click();
      expect((await saved).ok()).toBe(true);
    };
    try {
      await set(false);
      await owner.goto('/inventory');
      await expect(owner.getByRole('link', { name: '收货入库' })).toBeVisible();
      await expect(owner.getByTestId('inv-old-stock')).toHaveCount(0);
      await expect(owner.getByTestId('inv-old-stock-out')).toHaveCount(0);
      await owner.goto('/inventory/old-stock');
      await expect(owner.getByTestId('old-off')).toBeVisible();
      await expect(owner.getByTestId('old-file')).toHaveCount(0);
    } finally {
      await set(true);
    }
    await owner.goto('/inventory');
    await expect(owner.getByTestId('inv-old-stock')).toBeVisible();
  });
});
