// 成本卡系统（2026-12-09 按店主样稿重做，docs/COST_CARDS.md 第 10 节）浏览器验收。可重复执行（原料名、品名带这一次的时间）。
// 依赖演示数据（仅独立演示库），账号：店主 linlan，密码 yuzu2026（「成本卡：全部」与「填单换价」都有）。
//   · 整屏页面（不套 ERP 侧栏），顶栏常显实例标识与版本；
//   · 填单换价新增原料、改价 → 我要建单点原料出成本 → 当日汇总一键出单 → 历史记录看卡、删除；
//   · 建单没收到结果（网关回 504）：结果没定以前再点「生成」不另建一张；刷新后「结果待确认」里还有这一笔，原样重提只建一张；回复丢了（502）的先自动查回；
//   · 外联部只看到「填单换价」「价格浮动」两页（样稿里供应链看到的板块）；
//   · 第三次开发（店主 2026-12-10）：顶栏没有账号按钮；建单时设快捷成本卡，下次点它带出原料；历史记录里修改卡（原卡作废、新卡接替），
//     快捷成本卡跟着换；「转交成本卡」去掉了。
//   · 导入成本卡表（店主 2026-12-12，第 12.2 节）：顶栏按钮 → 选 .xlsx 自动预览 → 确认导入 → 快捷成本卡里搜得到；同一份再导全是没变跳过；
//     老版 .xls 提示另存；外联部看不到按钮。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Request } from '@playwright/test';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { afterPasswordChange, passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const stamp = String(Date.now()).slice(-6);

async function login(page: Page, username = 'linlan', password = PASSWORD) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', password);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
}

/** 用接口新增一样餐饮原料（¥/斤，500 克） */
async function makeItem(page: Page, name: string, priceCents: number): Promise<{ id: number; name: string }> {
  const r = await page.request.post('/api/erp/cost-cards/items', {
    data: { clientKey: randomUUID(), board: 'dining', name, unit: 'g', pack: '斤', sizeMilli: 500_000, priceCents },
  });
  expect(r.ok(), await r.text()).toBe(true);
  return ((await r.json()) as { item: { id: number; name: string } }).item;
}

/** 在「我要建单」点一样原料、填品名 */
async function draft(page: Page, itemName: string, cardName: string) {
  await page.getByTestId('cc-tab-calc').click();
  await page.getByTestId('cc-board-dining').click();
  await page.getByTestId('cc-shelf-item').filter({ hasText: itemName }).click();
  await page.getByTestId('cc-name').fill(cardName);
}

/** 一份门店样式的成本卡表：西厨房两张卡（原料、品名带这一次的时间，可重复执行） */
function costBook(): Buffer {
  const header = ['材料名称', '规格', '单位', '购入价钱', '使用量', '单位', '成本价钱'];
  const card = (title: string, lines: (string | number)[][], total: number) => [[title], header, ...lines, ['', '', '', '', '总成本', '', total], []];
  return buildWorkbook([
    {
      name: '西厨房零点成本卡',
      widths: [12, 8, 6, 8, 8, 6, 8],
      rows: [
        ...card(
          `导入炒蛋${stamp}`,
          [
            [`导入黄油${stamp}`, 1000, 'g', 60, 50, 'g', 3],
            [`导入鸡蛋${stamp}`, 10, '枚', 26, 2, '枚', 5.2],
          ],
          8.2,
        ),
        ...card(`导入单面煎${stamp}`, [[`导入鸡蛋${stamp}`, 10, '枚', 26, 2, '枚', 5.2]], 5.2),
      ].map((cells) => ({ cells })),
    },
  ]);
}

test.describe('成本卡', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑一次');

  test('填单换价 → 建单 → 一键出单 → 历史记录 → 删除', async ({ page }) => {
    await login(page);
    await page.goto('/erp/cost-cards');
    await expect(page.getByTestId('cc-page')).toBeVisible();
    await expect(page.getByTestId('erp-shell')).toHaveCount(0);
    await expect(page.getByTestId('cc-instance')).toContainText(/v\d+\.\d+\.\d+/);
    await expect(page.getByTestId('cc-scope')).toContainText('全公司');
    await expect(page.locator('.cc-app .user-wrap')).toHaveCount(0);

    // 填单换价：新增原料（¥60 / 斤 → ¥12.00 / 100g），再改成 ¥66
    const itemName = `牛腩${stamp}`;
    await page.getByTestId('cc-tab-price').click();
    await page.getByTestId('cc-add-item').click();
    await page.getByLabel('原料名称', { exact: true }).fill(itemName);
    await page.getByLabel('所属板块', { exact: true }).selectOption('dining');
    await page.getByLabel('采购单位', { exact: true }).fill('斤');
    await page.getByLabel('每采购单位含量', { exact: true }).fill('500');
    await page.getByTestId('cc-f-price').fill('60');
    await page.getByTestId('cc-add-item-save').click();
    const row = page.getByTestId('cc-price-row').filter({ hasText: itemName });
    await expect(row).toContainText('¥12.00 / 100g');
    await row.getByTestId('cc-price-edit').click();
    await row.getByTestId('cc-price-input').fill('66');
    await row.getByTestId('cc-price-save').click();
    await expect(row).toContainText('¥13.20 / 100g');
    await expect(row).toContainText('1 次调价');

    // 我要建单：点一下加 100 克，再点一下加 10 克 → 110 克 × ¥13.20 / 100g = ¥14.52
    const cardName = `黄焖牛腩${stamp}`;
    await draft(page, itemName, cardName);
    await page.getByTestId('cc-shelf-item').filter({ hasText: itemName }).click();
    await expect(page.getByTestId('cc-qty')).toHaveValue('110');
    await expect(page.getByTestId('cc-total')).toContainText('14.52');
    await page.getByTestId('cc-generate').click();
    const generated = page.getByTestId('cc-generated');
    await expect(generated).toContainText(cardName);
    await expect(page.getByTestId('cc-generated-total')).toContainText('14.52');
    // 「转交成本卡」去掉了
    await expect(generated.getByTestId('cc-send-to')).toHaveCount(0);
    await generated.getByRole('button', { name: '关闭' }).click();

    // 当日汇总：一键出单
    await page.getByTestId('cc-tab-today').click();
    const billRow = page.getByTestId('cc-bill-row').filter({ hasText: cardName });
    await expect(billRow).toContainText('待出单');
    // 样稿：进页面时把当天的卡全勾上，之后新建的卡要自己勾
    const tick = billRow.getByRole('button', { name: `勾选${cardName}` });
    if ((await tick.getAttribute('aria-pressed')) !== 'true') await tick.click();
    await expect(tick).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('cc-bill').click();
    await expect(page.getByTestId('cc-bill-done')).toContainText(/出单号 RC\d{8}-\d{4}/);
    await page.getByTestId('cc-bill-done').getByRole('button', { name: '关闭' }).click();
    await expect(billRow).toContainText('已出单');

    // 历史记录：卡在今天这一栏；删除要确认
    await page.getByTestId('cc-tab-history').click();
    const histCard = page.getByTestId('cc-hist-card').filter({ hasText: cardName });
    await expect(histCard).toContainText('14.52');
    await histCard.getByRole('button', { name: `删除${cardName}` }).click();
    await page.getByTestId('cc-confirm-ok').click();
    await expect(histCard).toHaveCount(0);
  });

  test('建单没收到结果：回复丢了的先查回；没到服务器的刷新后原样重提，只建一张', async ({ page }) => {
    await login(page);
    const item = await makeItem(page, `排骨${stamp}`, 3500);
    await page.goto('/erp/cost-cards');

    // ① 服务器建好了、回复丢了（502）：「结果待确认」一拿到就查回
    const lost = `回复丢了${stamp}`;
    await draft(page, item.name, lost);
    await page.route(
      '**/api/erp/cost-cards',
      async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        await route.fetch();
        await route.fulfill({ status: 502, body: 'bad gateway' });
      },
      { times: 1 },
    );
    await page.getByTestId('cc-generate').click();
    await expect(page.getByText('已查回：建成本卡已登记').first()).toBeVisible();
    await expect(page.getByTestId('erp-pending')).toHaveCount(0);

    // ② 请求没到服务器（504）：刷新后还在，原样重提
    const cut = `断网${stamp}`;
    await draft(page, item.name, cut);
    await page.route('**/api/erp/cost-cards', (route) => (route.request().method() === 'POST' ? route.fulfill({ status: 504, body: 'gateway timeout' }) : route.continue()), {
      times: 1,
    });
    await page.getByTestId('cc-generate').click();
    await expect(page.getByText('这张成本卡还不确定成功没有').first()).toBeVisible();
    // 结果没定以前再点「生成」：不换个编号再建一张（Codex 审查 50ea1f1），提示先去「结果待确认」
    let posts = 0;
    const countPost = (r: Request) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/erp/cost-cards') posts += 1;
    };
    page.on('request', countPost);
    await page.getByTestId('cc-generate').click();
    await expect(page.getByText('上一次建卡还不确定成功没有').first()).toBeVisible();
    page.off('request', countPost);
    expect(posts).toBe(0);
    await page.reload();
    const pending = page.getByTestId('erp-pending');
    await expect(pending).toContainText(cut);
    await pending.getByTestId('erp-pending-resend').click();
    await expect(pending).toHaveCount(0);

    const today = (await (await page.request.get('/api/erp/cost-cards/options')).json()) as { today: string };
    const cards = (await (await page.request.get(`/api/erp/cost-cards/cards?date=${today.today}`)).json()) as { name: string }[];
    expect(cards.filter((c) => c.name === lost)).toHaveLength(1);
    expect(cards.filter((c) => c.name === cut)).toHaveLength(1);
  });

  test('快捷成本卡：建单时设上，下次点它带出原料；历史记录里修改，快捷成本卡跟着换；移除', async ({ page }) => {
    await login(page);
    const beef = await makeItem(page, `牛腱${stamp}`, 5000);
    const potato = await makeItem(page, `土豆${stamp}`, 300);
    await page.goto('/erp/cost-cards');

    const name = `红烧牛腱${stamp}`;
    await draft(page, beef.name, name);
    const opt = page.getByTestId('cc-quick-opt');
    await opt.click();
    await expect(opt).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('cc-generate').click();
    await expect(page.getByTestId('cc-generated-note')).toContainText('已设为快捷成本卡');
    await page.getByTestId('cc-generated').getByRole('button', { name: '关闭' }).click();
    await expect(opt).toHaveAttribute('aria-checked', 'false');

    // 清空单子，点快捷成本卡：品名与原料带回来
    await page.getByRole('button', { name: '清空', exact: true }).click();
    await page.getByTestId('cc-confirm-ok').click();
    await expect(page.getByTestId('cc-row')).toHaveCount(0);
    const chip = page.getByTestId('cc-quick-chip').filter({ hasText: name });
    await expect(chip).toContainText('1 样');
    // 搜索（店主 2026-12-12）：搜不到的给「清除搜索」；只剩一张时回车带出；Esc 清空
    const search = page.getByTestId('cc-quick-search');
    await search.fill(`没有这张${stamp}`);
    await expect(page.getByTestId('cc-quick-chip')).toHaveCount(0);
    await page.getByTestId('cc-quick-clear').click();
    await expect(search).toHaveValue('');
    await expect(chip).toHaveCount(1);
    await search.fill(name);
    await expect(page.getByTestId('cc-quick-chip')).toHaveCount(1);
    await search.press('Enter');
    await expect(page.getByTestId('cc-name')).toHaveValue(name);
    await expect(page.getByTestId('cc-row')).toHaveCount(1);
    await expect(page.getByTestId('cc-qty')).toHaveValue('100');
    await search.press('Escape');
    await expect(search).toHaveValue('');

    // 历史记录里修改：单子里有东西先确认；加一样原料，保存后原卡作废、新卡接替
    await page.getByTestId('cc-tab-history').click();
    const histCard = page.getByTestId('cc-hist-card').filter({ hasText: name });
    await expect(histCard).toHaveCount(1);
    await histCard.getByRole('button', { name: `修改${name}` }).click();
    await page.getByTestId('cc-confirm-ok').click();
    await expect(page.getByTestId('cc-editing')).toContainText(name);
    await page.getByTestId('cc-shelf-item').filter({ hasText: potato.name }).click();
    await expect(page.getByTestId('cc-generate')).toContainText('保存修改');
    await page.getByTestId('cc-generate').click();
    const done = page.getByTestId('cc-generated');
    await expect(done).toContainText('成本卡已修改');
    await expect(page.getByTestId('cc-generated-note')).toContainText('已作废');
    await done.getByRole('button', { name: '关闭' }).click();
    await expect(page.getByTestId('cc-editing')).toHaveCount(0);
    await expect(chip).toContainText('2 样');
    await page.getByTestId('cc-tab-history').click();
    await expect(histCard).toHaveCount(1);
    await expect(histCard).toContainText('已修改');

    // 移除快捷成本卡
    await page.getByTestId('cc-tab-calc').click();
    await page.getByTestId('cc-quick-manage').click();
    await page.getByRole('button', { name: `移除快捷成本卡${name}` }).click();
    await page.getByTestId('cc-confirm-ok').click();
    await expect(chip).toHaveCount(0);
  });

  test('导入成本卡表：预览 → 确认导入 → 快捷成本卡里搜得到；再导一次全是没变跳过；老版 .xls 提示另存', async ({ page }) => {
    await login(page);
    await page.goto('/erp/cost-cards');
    const file = { name: `成本卡${stamp}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: costBook() };

    await page.getByTestId('cc-import-open').click();
    const dialog = page.getByTestId('cc-import');
    await expect(dialog.getByTestId('cc-import-dept')).toHaveValue('kitchen');
    await expect(dialog.getByTestId('cc-import-apply')).toBeDisabled();
    // 老版 .xls：不上传，直接说怎么办
    await dialog
      .getByTestId('cc-import-file')
      .setInputFiles({ name: '成本卡.xls', mimeType: 'application/vnd.ms-excel', buffer: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]) });
    await expect(dialog.getByTestId('cc-import-error')).toContainText('另存为');

    await dialog.getByTestId('cc-import-file').setInputFiles(file);
    await expect(dialog.getByTestId('cc-import-cards')).toHaveText('2 张');
    await expect(dialog.getByTestId('cc-import-items')).toHaveText('2 样');
    await expect(dialog.getByTestId('cc-import-quicks')).toContainText('新建 2');
    await expect(dialog.getByTestId('cc-import-error')).toHaveCount(0);
    await dialog.getByTestId('cc-import-apply').click();
    await expect(dialog.getByTestId('cc-import-done')).toContainText('2 张');
    await dialog.getByTestId('cc-import-go').click();

    // 我要建单：快捷成本卡里搜得到，点了带出原料
    const search = page.getByTestId('cc-quick-search');
    await search.fill(`导入炒蛋${stamp}`);
    await expect(page.getByTestId('cc-quick-chip')).toHaveCount(1);
    await expect(page.getByTestId('cc-quick-chip')).toContainText('2 样');
    await search.fill('');

    // 同一份再导一次：全是没变跳过，什么都不多建
    await page.getByTestId('cc-import-open').click();
    await dialog.getByTestId('cc-import-file').setInputFiles(file);
    await expect(dialog.getByTestId('cc-import-quicks')).toContainText('没变跳过 2');
    await expect(dialog.getByTestId('cc-import-items')).toHaveText('2 样');
    await expect(dialog.getByTestId('cc-import-replaced')).toHaveCount(0);
    await dialog.getByRole('button', { name: '取消' }).click();
    await expect(dialog).toHaveCount(0);
  });

  test('外联部只看到填单换价与价格浮动', async ({ page, browser }) => {
    await login(page);
    const username = `ccwl${stamp}`;
    const made = await page.request.post('/api/staff', { data: { username, displayName: `外联${stamp}`, position: 'outreach.staff', password: 'Temp-2026-a' } });
    expect(made.status(), await made.text()).toBe(201);
    const context = await browser.newContext();
    const other = await context.newPage();
    await other.goto('/login');
    await other.fill('#username', username);
    await other.fill('#password', 'Temp-2026-a');
    await other.getByRole('button', { name: '登录' }).click();
    const fields = other.locator('input[type=password]');
    await expect(fields).toHaveCount(3);
    await fields.nth(0).fill('Temp-2026-a');
    await fields.nth(1).fill('Yuzu-2026-b');
    await fields.nth(2).fill('Yuzu-2026-b');
    await other.getByRole('button', { name: '保存新密码' }).click();
    await afterPasswordChange(other);
    await other.goto('/erp/cost-cards');
    await expect(other.getByTestId('cc-view-price')).toBeVisible();
    await expect(other.getByTestId('cc-scope')).toContainText('供应链');
    await expect(other.locator('[data-testid^="cc-tab-"]')).toHaveCount(2);
    await expect(other.getByTestId('cc-tab-price')).toBeVisible();
    await expect(other.getByTestId('cc-tab-hist')).toBeVisible();
    // 导入成本卡表只有「成本卡：全部」看得到（CC37）
    await expect(other.getByTestId('cc-import-open')).toHaveCount(0);
    await context.close();
  });

  test('管理者看板还在 ERP「库存 → 成本」里', async ({ page }) => {
    await login(page);
    await page.goto('/inventory/cost');
    await expect(page.getByTestId('cost-tab').getByTestId('cc-board')).toBeVisible();
    await expect(page.getByTestId('cc-board-export')).toHaveAttribute('href', /\/api\/erp\/cost-cards\/board\/export\?from=/);
  });
});
