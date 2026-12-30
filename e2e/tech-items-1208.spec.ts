// 技师项目与提成 12.08 第 3 批（docs/TECH_COMMISSION_1208.md 第 6 节）的浏览器验收：后台 → 价目与套餐 → 「技师项目正式表」——
//   · 核对：表格列出要处理的（默认只看要处理的，切「全部」全列）、套用按钮写明改几个新建几个。同一条通道前面的用例切换过价目表时照
//     生效中的价目表核对（店主 2026-12-26，docs/PRICE_CATALOG.md 第 19 节），没有时照正式表 57 项、缺数据的写「待补」：先读一份核对结果，照它是哪种来核对页面；
//   · 分类的数字快捷键：每个分类一个选择框，「按正式表的顺序」「都不设」改了草稿才能保存；
//   · 套用没收到结果（Codex 审查 cb3ba02 的 P1）：发出以前存进本机，断网时卡片上列「上次套用没收到结果」、刷新页面还在、不能另外再套用；
//     按原内容重提用同一个编号与原来的摘要。
// 演示库不动：不保存快捷键；套用的请求在浏览器里拦下（第一次断网、重提时回一份「之前已经套用过」），不到服务端。
// 店主 linlan（密码 yuzu2026）。只在门店电脑尺寸跑。
import { expect, test, type Page } from '@playwright/test';
import { TANGQI_ITEMS, type OfficialPlan } from '../src/shared/tangqi-items';
import type { Catalog } from '../src/shared/types';
import { loginToMainOrAdmin as login } from './portal';

const planOf = async (page: Page) => (await (await page.request.get('/api/admin/catalog/official')).json()) as OfficialPlan;
const totalOf = (plan: OfficialPlan) => plan.rows.length - plan.counts.outside;

test.describe('技师项目正式表（12.08 第 3 批）', () => {
  test('核对：只看要处理的 / 全部、套用按钮写明数目、缺数据的待补；分类快捷键改了才能保存', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '后台页面只在门店电脑尺寸跑');
    await login(page, 'linlan');
    const plan = await planOf(page);
    await page.goto('/admin/catalog/official');
    const card = page.getByTestId('official-table');
    await expect(card).toBeVisible();
    await expect(card).toContainText(`共 ${totalOf(plan)} 项`);
    const apply = page.getByTestId('official-apply');
    await expect(apply).toContainText(/套用（改 \d+ 个、新建 \d+ 个/);

    // 切「全部」：每一项一行
    await card.getByRole('radio', { name: '全部' }).click();
    for (const o of plan.rows.slice(0, 3)) await expect(page.getByTestId(`official-row-${o.name}`).first()).toBeVisible();
    if (plan.source === 'sheet') {
      expect(totalOf(plan)).toBe(TANGQI_ITEMS.length);
      await expect(card).toContainText('价格一律不动');
      // 缺时长与价格的那一项写「待补」、不处理
      const missing = TANGQI_ITEMS.find((o) => o.minutes === null)!;
      const row = page.getByTestId(`official-row-${missing.name}`);
      await expect(row).toContainText('待补');
      await expect(row).toContainText('不处理');
      await expect(page.getByTestId('official-rows')).toContainText('70 分钟 · 单钟');
    } else {
      await expect(card).toContainText('按价目表核对技师项目');
      await expect(card).toContainText(`价目表里没有 ${plan.counts.outside}`);
    }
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
    await login(page, 'linlan');
    // 照生效中的价目表核对时平时没有要套用的：另建一个不在价目表里的技师项目，核对结果里就有一个要停用；用完停掉
    const stray = { name: `演练套用${Date.now() % 100000}`, category: '演练', technicianRequired: true, durationMinutes: 60, price: 19800 };
    let strayId: number | null = null;
    if ((await planOf(page)).source === 'price') {
      const made = await page.request.post('/api/items', { data: stray });
      expect(made.ok()).toBe(true);
      strayId = ((await made.json()) as Catalog).items.find((i) => i.name === stray.name)!.id;
    }
    await page.goto('/admin/catalog/official');
    const apply = page.getByTestId('official-apply');
    // 等核对结果加载完再看按钮是否禁用，避免接口尚未返回时 !plan 导致误判跳过
    await expect(page.getByTestId('official-table')).toContainText(`共 ${totalOf(await planOf(page))} 项`);
    await expect(apply).toBeVisible();
    test.skip(await apply.isDisabled(), '演示库已经一致，没有可套用的');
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
    if (strayId !== null) expect((await page.request.put(`/api/items/${strayId}`, { data: { ...stray, active: false } })).ok()).toBe(true);
  });
});
