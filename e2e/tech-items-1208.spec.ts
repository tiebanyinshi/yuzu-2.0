// 技师项目与提成 12.08 第 3 批（docs/TECH_COMMISSION_1208.md 第 6 节）的浏览器验收：后台 → 价目与套餐 → 「技师项目正式表」——
//   · 按正式表核对：表格列出要处理的（默认只看要处理的，切「全部」列满正式表 57 项）、套用按钮写明改几个新建几个、正式表缺数据的写「待补」；
//   · 分类的数字快捷键：每个分类一个选择框，「按正式表的顺序」「都不设」改了草稿才能保存；
//   · 套用没收到结果（Codex 审查 cb3ba02 的 P1）：发出以前存进本机，断网时卡片上列「上次套用没收到结果」、刷新页面还在、不能另外再套用；
//     按原内容重提用同一个编号与原来的摘要。
// 演示库不动：不保存快捷键；套用的请求在浏览器里拦下（第一次断网、重提时回一份「之前已经套用过」），不到服务端。
// 店主 linlan（密码 yuzu2026）。只在门店电脑尺寸跑。
import { expect, test, type Page } from '@playwright/test';
import { TANGQI_ITEMS } from '../src/shared/tangqi-items';
import { passPortal } from './portal';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|后台/ }).first()).toBeVisible({ timeout: 30_000 });
}

test.describe('技师项目正式表（12.08 第 3 批）', () => {
  test('按正式表核对：只看要处理的 / 全部、套用按钮写明数目、缺数据的待补；分类快捷键改了才能保存', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '后台页面只在门店电脑尺寸跑');
    await login(page);
    await page.goto('/admin/catalog/official');
    const card = page.getByTestId('official-table');
    await expect(card).toBeVisible();
    await expect(card).toContainText(`共 ${TANGQI_ITEMS.length} 项`);
    await expect(card).toContainText('价格一律不动');
    const apply = page.getByTestId('official-apply');
    await expect(apply).toContainText(/套用（改 \d+ 个、新建 \d+ 个）/);

    // 切「全部」：正式表每一项一行；缺时长与价格的那一项写「待补」、不处理
    await card.getByRole('radio', { name: '全部' }).click();
    const rows = page.getByTestId('official-rows');
    for (const o of TANGQI_ITEMS.slice(0, 3)) await expect(page.getByTestId(`official-row-${o.name}`)).toBeVisible();
    const missing = TANGQI_ITEMS.find((o) => o.minutes === null)!;
    const row = page.getByTestId(`official-row-${missing.name}`);
    await expect(row).toContainText('待补');
    await expect(row).toContainText('不处理');
    await expect(rows).toContainText('70 分钟 · 单钟');
    // 切回只看要处理的：已一致的不列
    await card.getByRole('radio', { name: '只看要处理的' }).click();
    await expect(page.getByTestId('official-rows').getByText('已一致', { exact: true })).toHaveCount(0);

    // 分类快捷键：没改草稿时保存按钮灰着；「按正式表的顺序」以后能保存（这里不存）
    const keys = page.getByTestId('category-keys');
    await expect(keys).toBeVisible();
    const save = page.getByTestId('category-keys-save');
    await expect(save).toBeDisabled();
    await page.getByTestId('category-keys-official').click();
    await expect(save).toBeEnabled();
  });

  test('套用没收到结果：先存本机、刷新还在、按原内容重提同一个编号', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '后台页面只在门店电脑尺寸跑');
    await login(page);
    await page.goto('/admin/catalog/official');
    const apply = page.getByTestId('official-apply');
    await expect(apply).toBeVisible();
    test.skip(await apply.isDisabled(), '演示库和正式表已经一致，没有可套用的');
    const sent: { clientKey: string; planHash: string }[] = [];
    // 第一次：请求发出就断网（服务端收没收到不知道）
    await page.route('**/api/admin/catalog/official', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      sent.push(route.request().postDataJSON());
      await route.abort('connectionreset');
    });
    await apply.click();
    const pending = page.getByTestId('official-pending');
    await expect(pending).toContainText('上次套用没收到结果');
    await expect(apply).toBeDisabled();
    expect(sent).toHaveLength(1);
    // 刷新页面：记录在本机，照样列出来
    await page.reload();
    await expect(page.getByTestId('official-pending')).toBeVisible();
    await expect(page.getByTestId('official-apply')).toBeDisabled();
    // 按原内容重提：同一个编号、同一份摘要；回一份「之前已经套用过」，记录清掉
    const plan = await (await page.request.get('/api/admin/catalog/official')).json();
    await page.unroute('**/api/admin/catalog/official');
    await page.route('**/api/admin/catalog/official', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      sent.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ updated: 0, created: 0, plan, replayed: true }) });
    });
    await page.getByTestId('official-resend').click();
    await expect(page.getByTestId('official-pending')).toHaveCount(0);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    await expect(page.getByText('这一次之前已经套用过')).toBeVisible();
  });
});
