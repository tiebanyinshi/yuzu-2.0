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
//   · 第四次优化（店主 2026-12-14，第 13 节）：原料货架旁的「快捷成本卡」面板（搜索、选用后货架只列这张卡的原料、修改、删除）、
//     当日汇总的卡片、导入弹窗的「下载模板」与板块。
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page, type Request } from '@playwright/test';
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

/** 按钮正中间最上面的是它自己（没被固定条、裁切盖住），点得到 */
async function expectOnTop(l: Locator, what: string) {
  const hit = await l.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return top && el.contains(top) ? 'self' : `${top?.tagName.toLowerCase()}.${(top?.getAttribute('class') ?? '').split(' ').slice(0, 2).join('.')}`;
  });
  expect(hit, `${what}没被盖住`).toBe('self');
}

/** 整块落在每个裁切（overflow: hidden / clip）的外层里：被裁掉的部分看不见、也点不到（#555：「改价」整个被单价说明那一行裁掉） */
async function expectNotClipped(l: Locator, what: string) {
  const clippedBy = await l.evaluate((el) => {
    const r = el.getBoundingClientRect();
    for (let p = el.parentElement; p; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (![s.overflowX, s.overflowY].some((o) => o === 'hidden' || o === 'clip')) continue;
      const c = p.getBoundingClientRect();
      if (r.left < c.left - 1 || r.right > c.right + 1 || r.top < c.top - 1 || r.bottom > c.bottom + 1)
        return `${p.tagName.toLowerCase()}.${(p.getAttribute('class') ?? '').split(' ').slice(0, 2).join('.')}`;
    }
    return null;
  });
  expect(clippedBy, `${what}没被外层裁掉`).toBeNull();
}

/** 明细表的表头与名称以外的格子都只占一行（手机上不拆成一字一行、数字与单位不分开）：同一格里的字，上沿相差超过 6px 算换了行 */
async function expectCellsOneLine(table: Locator) {
  await expect(table).toBeVisible();
  const wrapped = await table.evaluate((el) =>
    [...el.querySelectorAll('th, td:not(.nm)')]
      .filter((c) => {
        const range = document.createRange();
        range.selectNodeContents(c);
        const tops = [...range.getClientRects()].filter((r) => r.width > 0).map((r) => r.top);
        return tops.length > 0 && Math.max(...tops) - Math.min(...tops) > 6;
      })
      .map((c) => (c.textContent ?? '').trim()),
  );
  expect(wrapped, '表头与数字一行').toEqual([]);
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
    // 明细里写明菜名、售价在菜品表里改：成本卡没有对接菜品，跳过去按品名搜（docs/DISH_SKU_MATRIX.md 第 3.1 节）
    await histCard.getByRole('button', { name: '查看明细' }).click();
    const detail = page.getByTestId('cc-detail');
    const toDish = detail.getByTestId('dish-manage-link');
    await expect(toDish).toHaveAttribute('href', /^\/admin\/dining\/dishes\?q=.+&back=/);
    expect(new URL((await toDish.getAttribute('href'))!, page.url()).searchParams.get('q')).toBe(cardName);
    await detail.getByRole('button', { name: '关闭' }).click();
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

  test('快捷成本卡：建单时设上；原料货架旁的按钮打开面板搜索、选用（货架只列这张卡的原料）；历史记录里修改卡跟着换；修改快捷成本卡；当日汇总的卡片；删除', async ({ page }) => {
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

    // 清空单子
    await page.getByRole('button', { name: '清空', exact: true }).click();
    await page.getByTestId('cc-confirm-ok').click();
    await expect(page.getByTestId('cc-row')).toHaveCount(0);

    // 原料货架旁的「快捷成本卡」（店主 2026-12-14）：面板打开就能打字；搜不到的给「清除搜索」；只剩一张时回车选用
    const panel = page.getByTestId('cc-quick-panel');
    const rowOf = () => panel.getByTestId('cc-quick-row').filter({ hasText: name });
    await page.getByTestId('cc-quick-open').click();
    const search = panel.getByTestId('cc-quick-search');
    await expect(search).toBeFocused();
    await search.fill(`没有这张${stamp}`);
    await expect(panel.getByTestId('cc-quick-row')).toHaveCount(0);
    await panel.getByTestId('cc-quick-clear').click();
    await expect(search).toHaveValue('');
    await search.fill(name);
    await expect(panel.getByTestId('cc-quick-row')).toHaveCount(1);
    await expect(rowOf()).toContainText('1 样原料');
    await search.press('Enter');
    await expect(panel).toHaveCount(0);
    await expect(page.getByTestId('cc-name')).toHaveValue(name);
    await expect(page.getByTestId('cc-row')).toHaveCount(1);
    await expect(page.getByTestId('cc-qty')).toHaveValue('100');
    // 原料货架只列这张卡的原料；「显示全部原料」回到整个货架
    await expect(page.getByTestId('cc-shelf-from')).toContainText(name);
    await expect(page.getByTestId('cc-shelf-item')).toHaveCount(1);
    await page.getByTestId('cc-shelf-all').click();
    await expect(page.getByTestId('cc-shelf-from')).toHaveCount(0);
    await expect(page.getByTestId('cc-shelf-item').filter({ hasText: potato.name })).toHaveCount(1);

    // 历史记录里修改：单子里有东西先确认；加一样原料，保存后原卡作废、新卡接替，快捷成本卡跟着换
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
    await page.getByTestId('cc-tab-history').click();
    await expect(histCard).toHaveCount(1);
    await expect(histCard).toContainText('已修改');
    const cardsBefore = await page.getByTestId('cc-hist-card').count();

    // 修改快捷成本卡：品名不能改、不能再设快捷；能填单换价的每行有「改价」；去掉一样原料后保存，当天不多一张卡
    await page.getByTestId('cc-tab-calc').click();
    await page.getByTestId('cc-quick-open').click();
    await search.fill(name);
    await expect(rowOf()).toContainText('2 样原料');
    await rowOf().getByTestId('cc-quick-edit').click();
    await expect(page.getByTestId('cc-editing-quick')).toContainText(name);
    await expect(page.getByTestId('cc-name')).toHaveAttribute('readonly', '');
    await expect(page.getByTestId('cc-quick-opt')).toHaveCount(0);
    await expect(page.getByTestId('cc-row-price')).toHaveCount(2);
    await page.getByRole('button', { name: `移除${potato.name}` }).click();
    await expect(page.getByTestId('cc-generate')).toContainText('保存快捷成本卡');
    await page.getByTestId('cc-generate').click();
    await expect(page.getByTestId('cc-editing-quick')).toHaveCount(0);
    await page.getByTestId('cc-quick-open').click();
    await search.fill(name);
    await expect(rowOf()).toContainText('1 样原料');
    await panel.getByRole('button', { name: '关闭' }).click();
    await page.getByTestId('cc-tab-history').click();
    await expect(page.getByTestId('cc-hist-card')).toHaveCount(cardsBefore);

    // 当日汇总的卡片：搜得到，看明细，带到原料货架
    await page.getByTestId('cc-tab-today').click();
    const wall = page.getByTestId('cc-quick-wall');
    await wall.getByTestId('cc-wall-search').fill(name);
    const tile = wall.getByTestId('cc-quick-tile');
    await expect(tile).toHaveCount(1);
    await tile.getByTestId('cc-quick-tile-info').click();
    await expect(page.getByTestId('cc-quick-detail')).toContainText(beef.name);
    await page.getByTestId('cc-quick-detail-use').click();
    await expect(page.getByTestId('cc-view-calc')).toBeVisible();
    await expect(page.getByTestId('cc-shelf-from')).toContainText(name);
    await expect(page.getByTestId('cc-row')).toHaveCount(1);

    // 删除：确认以后回到面板，这张不再列出
    await page.getByTestId('cc-quick-open').click();
    await search.fill(name);
    await rowOf().getByTestId('cc-quick-del').click();
    await page.getByTestId('cc-confirm-ok').click();
    await expect(panel).toBeVisible();
    await expect(rowOf()).toHaveCount(0);
  });

  test('导入成本卡表：下载模板；预览 → 确认导入 → 快捷成本卡里搜得到；再导一次全是没变跳过；老版 .xls 提示另存', async ({ page }) => {
    await login(page);
    await page.goto('/erp/cost-cards');
    const file = { name: `成本卡${stamp}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: costBook() };

    await page.getByTestId('cc-import-open').click();
    const dialog = page.getByTestId('cc-import');
    await expect(dialog.getByTestId('cc-import-board')).toHaveValue('dining');
    await expect(dialog.getByTestId('cc-import-dept')).toHaveValue('kitchen');
    await expect(dialog.getByTestId('cc-import-apply')).toBeDisabled();
    // 下载模板（店主 2026-12-14）
    const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByTestId('cc-import-template').click()]);
    expect((await readFile((await download.path())!)).subarray(0, 2).toString('latin1')).toBe('PK'); // .xlsx 是 zip
    // 文件名在响应头里，链接上也写明（无头浏览器的 suggestedFilename 不一定认 filename*）
    await expect(dialog.getByTestId('cc-import-template')).toHaveAttribute('download', '成本卡导入模板.xlsx');
    const head = await page.request.get('/api/erp/cost-cards/import/template');
    expect(decodeURIComponent(head.headers()['content-disposition'] ?? '')).toContain('成本卡导入模板.xlsx');
    // 换板块，部门跟着换；换回来
    await dialog.getByTestId('cc-import-board').selectOption('ent');
    await expect(dialog.getByTestId('cc-import-dept')).toHaveValue('ent');
    await dialog.getByTestId('cc-import-board').selectOption('dining');
    await expect(dialog.getByTestId('cc-import-dept')).toHaveValue('kitchen');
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

    // 我要建单：原料货架旁的快捷成本卡里搜得到
    await page.getByTestId('cc-quick-open').click();
    const panel = page.getByTestId('cc-quick-panel');
    await panel.getByTestId('cc-quick-search').fill(`导入炒蛋${stamp}`);
    await expect(panel.getByTestId('cc-quick-row')).toHaveCount(1);
    await expect(panel.getByTestId('cc-quick-row')).toContainText('2 样原料');
    await panel.getByRole('button', { name: '关闭' }).click();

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

  // #555 扫描（360 × 800，商米 V3）：手机底部的「成本合计」条贴着这一页的底、盖住「一键生成成本」过（页面过场留下的 transform
  // 让固定条改成相对这一页）；弹窗里的明细表一格一个字、收件人框超出弹窗过；修改快捷成本卡时每行的「改价」被说明那一行裁掉过
  test('手机 360 × 800：「一键生成成本」不被底部合计条盖住；弹窗明细表不拆字、收件人框不超出；「改价」点得到（#555）', async ({ page }) => {
    test.setTimeout(90_000);
    await login(page);
    const beef = await makeItem(page, `牛腩手机${stamp}`, 6000);
    const egg = await makeItem(page, `鸡蛋手机${stamp}`, 1200);
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/erp/cost-cards');
    const name = `手机建单${stamp}`;
    await draft(page, beef.name, name);
    await page.getByTestId('cc-shelf-item').filter({ hasText: egg.name }).click();
    await expect(page.getByTestId('cc-row')).toHaveCount(2);
    await page.getByTestId('cc-quick-opt').click();

    const generate = page.getByTestId('cc-generate');
    await generate.scrollIntoViewIfNeeded();
    await expectOnTop(generate, '「一键生成成本」');
    await expect(page.locator('.cc-app .m-total.on')).toBeVisible();
    const bar = await page.locator('.cc-app .m-total.on').boundingBox();
    expect(bar!.y + bar!.height, '合计条贴着屏幕底，不是贴着这一页的底').toBeGreaterThanOrEqual(800 - 1);
    await generate.click();

    // 成本卡已生成：原料、用量、折算单价、小计四栏，表头和数字都一行
    const generated = page.getByTestId('cc-generated');
    await expect(generated).toContainText(name);
    await expectCellsOneLine(generated.locator('table.dtable'));
    await generated.getByRole('button', { name: '关闭' }).click();

    // 当日出单完成：五栏的出单明细不拆字；收件人框在弹窗里，弹窗内容不横着滚
    await page.getByTestId('cc-tab-today').click();
    const billRow = page.getByTestId('cc-bill-row').filter({ hasText: name });
    const tick = billRow.getByRole('button', { name: `勾选${name}` });
    if ((await tick.getAttribute('aria-pressed')) !== 'true') await tick.click();
    await page.getByTestId('cc-bill').click();
    const done = page.getByTestId('cc-bill-done');
    await expect(done).toContainText(/出单号 RC\d{8}-\d{4}/);
    await expectCellsOneLine(done.locator('table.dtable'));
    const modal = (await done.boundingBox())!;
    const to = (await done.getByTestId('cc-send-to').boundingBox())!;
    expect(to.x + to.width, '收件人框不超出弹窗右边').toBeLessThanOrEqual(modal.x + modal.width + 1);
    expect(await done.locator('.modal-body').evaluate((el) => el.scrollWidth - el.clientWidth), '弹窗内容不横着滚').toBeLessThanOrEqual(1);
    await done.getByRole('button', { name: '关闭' }).click();

    // 修改快捷成本卡：每行的「改价」露在外面，点得到
    await page.getByTestId('cc-tab-calc').click();
    const panel = page.getByTestId('cc-quick-panel');
    await page.getByTestId('cc-quick-open').click();
    await panel.getByTestId('cc-quick-search').fill(name);
    const row = panel.getByTestId('cc-quick-row').filter({ hasText: name });
    await row.getByTestId('cc-quick-edit').click();
    // 单子里还有刚才的两样原料：先问要不要换成这张卡
    await page.getByTestId('cc-confirm-ok').click();
    await expect(page.getByTestId('cc-editing-quick')).toContainText(name);
    const price = page.getByTestId('cc-row-price');
    await expect(price).toHaveCount(2);
    for (const b of await price.all()) {
      // 先量有没有被裁：滚进视野会把 overflow: hidden 的那一行也横着滚过去，裁掉的按钮就「露」出来了
      await expectNotClipped(b, '「改价」');
      await b.scrollIntoViewIfNeeded();
      await expectOnTop(b, '「改价」');
    }
    // 旁边的单价说明看得全（放不下时「改价」换到下一行，不把单价挤成「¥6…」）
    for (const note of await page.getByTestId('cc-row').locator('.r-meta > span').all()) await expectNotClipped(note, `单价说明「${await note.textContent()}」`);
    const cut = await page
      .getByTestId('cc-row')
      .locator('.r-meta > span')
      .evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
    expect(cut, '单价说明没被截断').toEqual([]);
    await price.first().click();
    await expect(page.getByTestId('cc-price-edit')).toBeVisible();
    await page.getByTestId('cc-price-edit').getByRole('button', { name: '关闭' }).click();

    // 收尾：删掉这张快捷成本卡
    await page.getByTestId('cc-quick-open').click();
    await panel.getByTestId('cc-quick-search').fill(name);
    await row.getByTestId('cc-quick-del').click();
    await page.getByTestId('cc-confirm-ok').click();
    await expect(row).toHaveCount(0);
  });

  test('管理者看板还在 ERP「库存 → 成本」里', async ({ page }) => {
    await login(page);
    await page.goto('/inventory/cost');
    await expect(page.getByTestId('cost-tab').getByTestId('cc-board')).toBeVisible();
    await expect(page.getByTestId('cc-board-export')).toHaveAttribute('href', /\/api\/erp\/cost-cards\/board\/export\?from=/);
  });
});
