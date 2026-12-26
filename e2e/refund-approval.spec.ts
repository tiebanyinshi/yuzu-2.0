// 退储值审批页面（docs/WALLET_LOTS.md 第 6 节）：390 宽的手机上能看清金额与原因、能核对、批准、登记打款，不横向滚动；
// 收款人和付款人不一致要写在显眼处；没填流水号、没传凭证点了只提示、不发请求；没收到结果的留在「结果待确认」。
// 新规则要到启用日才有申请单，演示库里没有：接口用合成数据代替，不写库。账号：店主 linlan，密码 yuzu2026。
import { expect, test, type Page } from '@playwright/test';
import type { RefundCheckList, RefundRequestView } from '../src/shared/refund-requests';
import { passPortal } from './portal';

const at = '2026-12-24T06:30:00.000Z';
const base: RefundRequestView = {
  id: 7,
  requestNo: 'TSQ20261224-0001',
  memberId: 1,
  memberNo: 'VIP000001',
  memberName: '欧阳合成测试会员',
  mode: 'latest',
  reasonName: '搬家',
  note: '客人下月搬去外地',
  amount: 1_234_567_00,
  plan: {
    lots: [{ lotId: 1, docNo: 'CZ20251101-0001', date: '2025-11-01', paid: 1_300_000_00, spent: 65_433_00, out: 1_234_567_00, converted: 0, bonusVoid: 20_000_00 }],
    lines: [{ source: 'recharge', id: 1, docNo: 'CZ20251101-0001', date: '2025-11-01', method: 'wechat', channel: 'counter', amount: 1_234_567_00 }],
    out: 1_234_567_00,
    converted: 0,
    clawback: 0,
    bonusVoid: 20_000_00,
    reasonKind: 'customer',
    bonusDeducted: true,
  },
  needs: [
    { kind: 'amount', text: '近 30 天累计退 ¥1,234,567.00（含这一次 ¥1,234,567.00），超过 ¥5,000.00' },
    { kind: 'route', text: 'CZ20251101-0001 是 2025-11-01 用微信付的，已经 418 天，超过 365 天不能原路退' },
  ],
  route: 'transfer',
  payerName: '欧阳合成测试会员',
  payeeName: '合成配偶',
  payeeBank: '招商银行深圳南山支行',
  payeeAccount: '6222020200001234567',
  payeeReason: '付款人已注销账户，转给配偶',
  status: 'reviewed',
  requestedByName: '小周',
  requestedAt: at,
  businessDate: '2026-12-24',
  bankRef: '',
  refundId: null,
  refundNo: null,
  actions: ['approve', 'reject'],
  notice: null,
  events: [
    { id: 1, kind: 'submit', actorName: '小周', note: '', createdAt: at },
    { id: 2, kind: 'review', actorName: '财务小李', note: '', createdAt: at },
  ],
  vouchers: [],
  onlineRoute: false,
};
const checks: RefundCheckList = {
  enabled: true,
  today: '2026-12-24',
  date: '2026-12-23',
  otherDates: [{ date: '2026-12-20', count: 2 }],
  rows: [
    {
      refundId: 3,
      refundNo: 'TC20261223-0001',
      memberId: 1,
      memberNo: 'VIP000001',
      memberName: '欧阳合成测试会员',
      principal: 300_000,
      bonus: 0,
      reason: '个人原因',
      operatorName: '小周',
      approverName: '店总',
      createdAt: at,
      lines: [{ method: 'cash', amount: 300_000, ref: '' }],
      check: null,
      mine: false,
    },
  ],
};

async function open(page: Page, r: RefundRequestView, path = '/crm/refund-requests?r=7') {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  const posts: { url: string; body: Record<string, unknown> }[] = [];
  let current = r;
  await page.route('**/api/refund-requests', (route) => route.fulfill({ json: { enabled: true, todo: current.actions.length ? [current] : [], others: current.actions.length ? [] : [current] } }));
  await page.route('**/api/refund-checks*', (route) => route.fulfill({ json: checks }));
  await page.route(/\/api\/refund-(requests|checks)\/\d+/, (route) => {
    posts.push({ url: new URL(route.request().url()).pathname, body: route.request().postDataJSON() as Record<string, unknown> });
    current = { ...current, status: 'awaiting_payment', actions: [] };
    return route.fulfill({ json: { request: current, checkId: 1, replayed: false } });
  });
  await page.goto(path);
  return posts;
}
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

test.describe('退储值审批（手机 390）', () => {
  test.beforeEach(({ page: _page }, info) => {
    test.skip(info.project.name !== '门店电脑', '用例自己设成手机宽度，跑一次就够');
  });
  test('店主批准：金额、原因、收款人不一致都看得到，点一下就批', async ({ page }) => {
    const posts = await open(page, base);
    const card = page.getByTestId('refund-request-TSQ20261224-0001');
    await expect(card).toContainText('¥1,234,567.00');
    await expect(card.getByTestId('refund-payee-differs')).toContainText('付款人已注销账户，转给配偶');
    await expect(card).toContainText('不能原路退');
    await expect(card.getByTestId('refund-formula')).toHaveText('退的钱 = 充的钱 − 花在这笔上的钱');
    await noSideScroll(page);
    await card.getByTestId('refund-approve').click();
    await expect(card).toContainText('待打款');
    expect(posts.map((p) => [p.url, p.body.action])).toEqual([['/api/refund-requests/7/decide', 'approve']]);
    expect(posts[0]!.body.clientKey).toMatch(/^[0-9a-f-]{36}$/);
  });
  test('门店原因：写明按剩的本金退、花掉的赠金不扣', async ({ page }) => {
    const lot = { ...base.plan.lots[0]!, paid: 500_000, spent: 200_000, out: 333_333, converted: 0, bonusVoid: 66_667 };
    await open(page, { ...base, amount: 333_333, plan: { ...base.plan, lots: [lot], out: 333_333, bonusVoid: 66_667, reasonKind: 'store', bonusDeducted: false } });
    const card = page.getByTestId('refund-request-TSQ20261224-0001');
    await expect(card.getByTestId('refund-formula')).toHaveText('退的钱 = 这笔还剩的本金。门店原因，花掉的赠金不扣');
    await expect(card).toContainText('花了 ¥2,000.00（其中赠金 ¥333.33 不扣）');
    await noSideScroll(page);
  });
  test('发票没红冲的，批准要先写原因', async ({ page }) => {
    const posts = await open(page, { ...base, needs: [{ kind: 'invoice', text: '开过发票还没红冲：24440001' }] });
    await page.getByTestId('refund-approve').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: '批准退款' })).toBeDisabled();
    await dialog.getByRole('textbox').fill('客人急用，发票本周红冲');
    await dialog.getByRole('button', { name: '批准退款' }).click();
    await expect(dialog).toBeHidden();
    expect(posts[0]!.body).toMatchObject({ action: 'approve', note: '客人急用，发票本周红冲' });
  });
  test('登记打款：没填流水号、没传凭证只提示不提交；没收到结果的留在页面上方', async ({ page }) => {
    const posts = await open(page, { ...base, status: 'awaiting_payment', actions: ['pay', 'reject'] });
    await page.getByTestId('refund-pay').click();
    await page.getByTestId('refund-pay-submit').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('请填银行流水号');
    await expect(dialog).toContainText('请上传转账凭证');
    await noSideScroll(page);
    expect(posts).toEqual([]);
    await page.route('**/api/oa/attachments', (route) =>
      route.fulfill({ status: 201, json: { id: 55, fileName: '凭证.jpg', mime: 'image/jpeg', sizeBytes: 100, isImage: true, hasThumb: false, url: '/favicon.ico', thumbUrl: null } }),
    );
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    await page.getByTestId('refund-voucher').setInputFiles({ name: '凭证.png', mimeType: 'image/png', buffer: png });
    await dialog.getByLabel('银行流水号').fill('BK20261224001');
    await page.route('**/api/refund-requests/7/pay', (route) => route.abort());
    await page.getByTestId('refund-pay-submit').click();
    await expect(page.getByTestId('erp-pending')).toContainText('退储值');
    await expect(page.getByTestId('erp-pending').getByRole('button', { name: /按原内容重新提交/ })).toBeVisible();
  });
  test('每日核对：逐张点已核对，别的日子没核对完的能跳过去', async ({ page }) => {
    const posts = await open(page, base, '/crm/refund-requests?tab=checks');
    const row = page.getByTestId('refund-check-TC20261223-0001');
    await expect(row).toContainText('¥3,000.00');
    await expect(page.getByRole('button', { name: /2026-12-20/ })).toBeVisible();
    await noSideScroll(page);
    await row.getByTestId('refund-check-ok').click();
    await expect.poll(() => posts.map((p) => [p.url, p.body.result])).toEqual([['/api/refund-checks/3', 'ok']]);
  });
});
