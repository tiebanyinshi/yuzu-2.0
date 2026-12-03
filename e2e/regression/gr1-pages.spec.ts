// 测试会话 · G-R1 页面回归：HANDOFF_GR1 第 6 节里还没有浏览器用例覆盖的页面行为（店主 2026-10-29 签认的 R1.2 规则）。
//   S1 充值确认页：没开班时出现开班提示、不能入账，就地开班后可以入账；
//   （S1 反结账、R6 重结、R7 结账记录、O1「其他」收款是在旧版收银台上测的，8.3.22 起旧版发卡台、收银台删了（店主 2026-12-03 QM9），
//    服务端规则见 tests/refund-drawer.test.ts、tests/r1-funds.test.ts、tests/checkout.test.ts）
//   D9 日结营业口径分列应收、优惠、净营业额、实收；看板写明应收与优惠。
// 依赖四套演示数据（仅独立演示库）；会改数据，只在门店电脑尺寸执行；每次自动挑空闲手牌、先交掉上次留下的班次，可重复执行。
import { expect, test, type Page } from '@playwright/test';
import { relaxRechargeMinimum } from '../membership';
import { clickNav } from '../nav';
import { passPortal } from '../portal';

const PASSWORD = 'yuzu2026';

// 用例按常泡 500 的小额充值（v0.7.23 起默认首充 / 续充最低 5,000）：开始前放开最低，结束恢复
relaxRechargeMinimum();

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

interface Shift {
  id: number;
  summary: { cash: { expected: number } };
}
const currentShift = async (page: Page) => ((await (await page.request.get('/api/shifts/current')).json()) as { shift: Shift | null }).shift;

/** 交掉本人未交班的班次（应有现金为负时实点 0），让页面从「没有开班」开始 */
async function closeOpenShift(page: Page) {
  const s = await currentShift(page);
  if (!s) return;
  const expected = s.summary.cash.expected;
  const res = await page.request.post(`/api/shifts/${s.id}/close`, { data: { countedCash: Math.max(0, expected), expectedCash: expected, note: 'E2E：从没有开班开始' } });
  expect(res.ok(), await res.text()).toBe(true);
}

async function ensureShift(page: Page) {
  const res = await page.request.post('/api/shifts', { data: { openingCash: 0 } });
  expect([200, 409], await res.text()).toContain(res.status());
}

interface BoardTag {
  code: string;
  zone: 'male' | 'female';
  kind: 'normal' | 'vip';
  locked: boolean;
  active: boolean;
  visit: { id: number } | null;
}

/** 接待一位散客（默认票种「不含餐」），返回手牌号与来访 */
async function newGuest(page: Page) {
  const tags = ((await (await page.request.get('/api/frontdesk/board')).json()) as { tags: BoardTag[] }).tags;
  const code = tags.find((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit)!.code;
  const res = await page.request.post('/api/frontdesk/checkins', { data: { clientKey: crypto.randomUUID(), guests: [{ tagCode: code, zone: 'male' }] } });
  expect(res.status(), await res.text()).toBe(201);
  return { code, visitId: ((await res.json()) as { visits: { id: number }[] }).visits[0]!.id };
}

/** 开班提示里登记备用金 0 后开班，提示随之消失 */
async function startShiftInGate(scope: Pick<Page, 'getByTestId'>) {
  const gate = scope.getByTestId('shift-gate');
  await gate.getByLabel('备用金').fill('0');
  await gate.getByTestId('shift-start-submit').click();
  await expect(scope.getByTestId('shift-gate')).toHaveCount(0);
}

test.describe('G-R1 页面回归', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会改数据的流程只在门店电脑尺寸执行一次');

  test('S1 充值：没开班时确认页出现开班提示、不能入账；就地开班后可以入账', async ({ page }) => {
    await login(page, 'xiaozhou');
    await closeOpenShift(page);
    await page.goto('/crm');
    await page.getByLabel('搜索会员').fill('黎明月');
    await page.getByRole('option').filter({ hasText: '黎明月' }).first().click();
    await expect(page.getByText('可用余额').first()).toBeVisible();
    await page.getByRole('button', { name: /^充值(\s|$)/ }).click(); // 不是「充值记录」的展开按钮（8.0.4）
    await page.getByRole('button', { name: /常泡 500/ }).click();
    await page.getByRole('button', { name: '支付宝' }).click();
    await page.getByRole('button', { name: '下一步：核对收款' }).click();
    await expect(page.getByTestId('shift-gate')).toContainText('充值前要先开班');
    await page.getByText('我已核实').click();
    await expect(page.getByRole('button', { name: /确认入账/ })).toBeDisabled();
    await startShiftInGate(page);
    await expect(page.getByRole('button', { name: /确认入账/ })).toBeEnabled();
    await page.getByRole('button', { name: /确认入账/ }).click();
    await expect(page.getByText('充值已入账')).toBeVisible();
  });

  test('D9 日结分列应收、优惠、净营业额、实收；看板写明应收与优惠', async ({ page }) => {
    await login(page, 'linlan');
    // 本营业日先有一张带优惠的结账单（营业日刚切换、还没有单据时日结不显示营业口径）
    await ensureShift(page);
    const guest = await newGuest(page);
    const grant = await page.request.post('/api/auth/authorize', {
      data: { username: 'zhangjl', password: PASSWORD, purpose: 'checkout_discount', scope: { visitIds: [guest.visitId], amount: 100, reason: 'E2E 抹零' } },
    });
    expect(grant.status(), await grant.text()).toBe(200);
    const paid = await page.request.post('/api/frontdesk/checkouts', {
      data: {
        clientKey: crypto.randomUUID(),
        visitIds: [guest.visitId],
        expectedTotal: 49900,
        payments: [
          { method: 'discount', amount: 100, grantId: ((await grant.json()) as { grantId: string }).grantId },
          { method: 'cash', amount: 49800 },
        ],
      },
    });
    expect(paid.status(), await paid.text()).toBe(200);
    await clickNav(page, '日结');
    const breakdown = page.getByTestId('settlement-breakdown');
    // v0.7.20 起净营业额还减券抵扣与退款，实收减去退款；v0.7.25 起还减会员折扣
    for (const label of ['应收（结账 − 反结账）', '优惠 / 免单（当场授权）', '净营业额（应收 − 优惠 − 券抵扣 − 会员折扣 − 退款）', '实收（现金、扫码、银行卡、其他，减去退款）']) {
      await expect(breakdown).toContainText(label);
    }
    // 看板 2026-11-10 起在后台「数据看板」
    await page.goto('/admin/dashboard/today');
    await expect(page.getByTestId('dashboard')).toContainText('今日净营业额（应收 − 优惠 − 券抵扣 − 会员折扣 − 退款）');
    await expect(page.getByTestId('dashboard-discount')).toContainText('优惠');
  });
});
