// 成本卡系统第一批（docs/COST_CARDS.md）浏览器验收：作废没收到结果时进「结果待确认」（Codex 审查 #266 第 2 轮）。可重复执行（品名带这一次的时间）。
// 依赖演示数据（仅独立演示库），账号：店主 linlan，密码 yuzu2026。
//   · 作废已经生效、回复丢了（服务器回 502）：「结果待确认」先自动查回，提示「作废成本卡已登记」，卡显示已作废；
//   · 作废请求没到服务器（网关回 504）：刷新页面「结果待确认」里还有这一笔，按原内容重新提交以后卡显示已作废、只作废一次。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const stamp = String(Date.now()).slice(-6);

async function login(page: Page, username = 'linlan') {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
}

/** 用接口建一张卡，返回卡号 */
async function makeCard(page: Page, name: string): Promise<string> {
  return (await makeCardOn(page, name)).cardNo;
}

/** 用接口建一张卡，返回卡号与它记在哪个营业日 */
async function makeCardOn(page: Page, name: string): Promise<{ cardNo: string; businessDate: string }> {
  const opts = (await (await page.request.get('/api/erp/cost-cards/options')).json()) as { materials: { id: number }[] };
  const r = await page.request.post('/api/erp/cost-cards', {
    data: { clientKey: randomUUID(), board: 'daily', name, lines: [{ materialId: opts.materials[0]!.id, qtyMilli: 1000 }] },
  });
  expect(r.ok()).toBe(true);
  return ((await r.json()) as { card: { cardNo: string; businessDate: string } }).card;
}

async function startVoid(page: Page, cardNo: string, reason: string) {
  await page.goto('/erp/cost-cards/today');
  await page.getByTestId(`cc-row-${cardNo}`).click();
  await page.getByTestId('cc-void').click();
  await page.getByTestId('cc-void-dialog-reason').fill(reason);
}

test('成本卡历史只显示当前日期范围内的单据', async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑一次');
  await login(page);
  const { cardNo, businessDate } = await makeCardOn(page, `历史日期${stamp}`);
  await page.goto('/erp/cost-cards/history');
  const from = page.getByLabel('从', { exact: true });
  const to = page.getByLabel('到', { exact: true });
  const currentFrom = await from.inputValue();
  const currentTo = await to.inputValue();
  // 卡记在营业日上，「到」默认是自然日：零点到营业日切换（默认 6 点）之间两者差一天，按卡的营业日点
  const selected = page.getByRole('button', { name: new RegExp(businessDate) });
  await selected.click();
  await expect(page.getByTestId(`cc-row-${cardNo}`)).toBeVisible();
  await to.fill('2020-01-02');
  await expect(page.getByTestId('cc-history')).toHaveCount(0);
  await from.fill('2020-01-01');
  await expect(page.getByText('这段日期没有成本卡')).toBeVisible();
  await expect(page.getByTestId('cc-history')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '导出这一天' })).toHaveCount(0);
  await to.fill(currentTo);
  await from.fill(currentFrom);
  await expect(page.getByTestId(`cc-row-${cardNo}`)).toBeVisible();
});

test.describe('成本卡：作废的结果待确认', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑一次');

  test('作废生效但回复丢了：自动查回；没到服务器的：原样重提只作废一次', async ({ page }) => {
    await login(page);

    // ① 服务器作废了、回复丢了
    const lost = await makeCard(page, `回复丢了${stamp}`);
    await startVoid(page, lost, '重复建了');
    const refreshes: string[] = [];
    let confirmed = false;
    await page.route(
      '**/api/erp/ops/*?type=cost_card_void',
      async (route) => {
        const response = await route.fetch();
        const result = (await response.json()) as { found: boolean };
        confirmed = result.found;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await page.route('**/api/erp/cost-cards/day', async (route) => {
      refreshes.push(confirmed ? 'confirmed' : 'premature');
      await route.continue();
    });
    await page.route(
      '**/api/erp/cost-cards/*/void',
      async (route) => {
        await route.fetch();
        await route.fulfill({ status: 502, body: 'bad gateway' });
      },
      { times: 1 },
    );
    await page.getByTestId('cc-void-dialog-confirm').click();
    await expect(page.getByText('这张卡还不确定作废了没有').first()).toBeVisible();
    // 页面上方「结果待确认」一拿到这一笔就先查回：服务器上已经作废了，提示查回、不用再操作
    await expect(page.getByText('已查回：作废成本卡已登记').first()).toBeVisible();
    await expect(page.getByTestId('erp-pending')).toHaveCount(0);
    await expect(page.getByTestId(`cc-row-${lost}`)).toContainText('已作废');
    expect(refreshes).toEqual(['confirmed']);
    await page.unroute('**/api/erp/cost-cards/day');

    // ② 请求没到服务器
    const cut = await makeCard(page, `断网${stamp}`);
    await startVoid(page, cut, '写错了');
    // 服务器没收到（网关回 504）：查回查不到，留在「结果待确认」里
    await page.route('**/api/erp/cost-cards/*/void', (route) => route.fulfill({ status: 504, body: 'gateway timeout' }), { times: 1 });
    await page.getByTestId('cc-void-dialog-confirm').click();
    await expect(page.getByText('这张卡还不确定作废了没有').first()).toBeVisible();
    await page.reload();
    const pending = page.getByTestId('erp-pending');
    await expect(pending).toContainText(`作废成本卡 ${cut}`);
    await pending.getByTestId('erp-pending-resend').click();
    await expect(pending).toHaveCount(0);
    await expect(page.getByTestId(`cc-row-${cut}`)).toContainText('已作废');
    const day = (await (await page.request.get('/api/erp/cost-cards/day')).json()) as { cards: { cardNo: string; voided: { reason: string } | null }[] };
    expect(day.cards.find((c) => c.cardNo === cut)?.voided?.reason).toBe('写错了');
  });
});

test.describe('成本卡第二批：原料价格与按现价重算', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑一次');

  test('改参考价：记一条价格浮动、曲线出来；用这样原料的卡按现价标出涨了', async ({ page }) => {
    await login(page);
    // 新建一样没入库过、有参考价的原料：单价按参考价折算，改参考价单价就跟着变
    const code = `CC${stamp}`;
    const made = await page.request.post('/api/inventory/materials', {
      data: { code, name: `改价原料${stamp}`, inventoryUnit: 'g', purchaseUnit: '斤', purchaseFactorMilli: 500_000, refPriceCents: 2000 },
    });
    expect(made.ok(), await made.text()).toBe(true);
    const prices = (await (await page.request.get('/api/erp/cost-cards/prices')).json()) as { materialId: number; code: string; name: string; refPriceCents: number | null }[];
    const fresh = prices.find((p) => p.code === code);
    const r = await page.request.post('/api/erp/cost-cards', {
      data: { clientKey: randomUUID(), board: 'dining', name: `改价看涨跌${stamp}`, lines: [{ materialId: fresh!.materialId, qtyMilli: 1000 }] },
    });
    const cardNo = ((await r.json()) as { card: { cardNo: string } }).card.cardNo;

    await page.goto('/erp/cost-cards/prices');
    await page.getByTestId(`cc-price-${fresh!.code}`).click();
    const detail = page.getByTestId('cc-price-detail');
    await expect(page.getByRole('dialog')).toContainText(`${fresh!.name} · 价格浮动`);
    await expect(detail).toContainText('起点');
    const doubled = ((fresh!.refPriceCents! * 2) / 100).toFixed(2);
    await page.getByTestId('cc-ref-price').fill(doubled);
    await page.getByTestId('cc-ref-price-save').click();
    // 记了一条「改参考价」：曲线出来、明细里有「旧价 → 新价」
    await expect(page.getByTestId('cc-price-chart')).toBeVisible();
    await expect(detail).toContainText('→');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId(`cc-price-${fresh!.code}`)).toContainText('涨');

    await page.goto('/erp/cost-cards/today');
    await expect(page.getByTestId(`cc-row-${cardNo}`)).toContainText('涨到');
  });
});

test.describe('成本卡第三批：管理者看板', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑一次');

  test('看板页签：四个板块的合计、每天的曲线与明细、导出；ERP「库存 → 成本」里也有这一块', async ({ page }) => {
    await login(page);
    const opts = (await (await page.request.get('/api/erp/cost-cards/options')).json()) as { materials: { id: number }[] };
    await page.request.post('/api/erp/cost-cards', { data: { clientKey: randomUUID(), board: 'kangmei', name: `看板${stamp}`, lines: [{ materialId: opts.materials[0]!.id, qtyMilli: 2000 }] } });
    await page.goto('/erp/cost-cards/board');
    const board = page.getByTestId('cc-board');
    await expect(board).toContainText('成本卡 · 四个板块');
    await expect(page.getByTestId('cc-board-totals')).toContainText('康美');
    await expect(page.getByTestId('cc-board-chart')).toBeVisible();
    await expect(page.getByTestId('cc-board-days')).toBeVisible();
    await expect(page.getByTestId('cc-board-export')).toHaveAttribute('href', /\/api\/erp\/cost-cards\/board\/export\?from=/);
    await page.goto('/inventory/cost');
    await expect(page.getByTestId('cost-tab').getByTestId('cc-board')).toBeVisible();
  });
});
