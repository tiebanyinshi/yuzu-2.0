// 重点观察：同行与待处理标记不能遮住收银金额或在发卡台手牌卡内被裁掉；到期 2027-01-19；来源 PR #237
import { test, expect, type Page } from '@playwright/test';
import { settleAnimations } from './fits';
import { passPortal } from './portal';
import { formatYuan } from '../src/shared/money';

const amountCents = 952150;
const groupNo = 'QA-88-17';
const memberName = '合成超长会员姓名用于核对收银台窄屏';
async function prepare(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  const response = await page.request.get('/api/frontdesk/board');
  expect(response.ok()).toBe(true);
  const data = (await response.json()) as { tags: { code: string; zone: string; kind: string; visit: Record<string, unknown> | null }[] };
  const tag = data.tags.find((item) => item.zone === 'male' && item.visit && item.kind === 'normal');
  if (!tag?.visit) throw new Error('演示库缺少在店男宾普通手牌');
  Object.assign(tag.visit, {
    amountCents,
    groupNo,
    groupOpenCount: 2,
    prepaidCents: 0,
    debtAckCents: null,
    memberName,
    memberGradeLabel: '黄金会员',
    awaySince: new Date(Date.now() - 120_000).toISOString(),
    awayLocked: false,
    awayLockUntil: null,
  });
  await page.route(/\/api\/frontdesk\/board(?:\?.*)?$/, (route) => route.fulfill({ json: data }));
  return tag.code;
}

for (const width of [1280, 1920]) {
  test(`收银台 ${width}：同行、待处理、金额三个区域可见且不重叠`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 1280 ? 720 : 1080 });
    const code = await prepare(page);
    await page.goto('/crm/cashier');
    const row = page.getByTestId(`queue-${code}`);
    const mark = row.getByTitle(`同行组 ${groupNo}，2 人在店`);
    // 待处理的红标（店主 2026-12-27 起外出只在「外出」里看，这一行标第几张浴票、挂账多、上报、未结离店）
    const risk = row.getByText('挂账多', { exact: true });
    const money = row.getByText(formatYuan(amountCents), { exact: false });
    await expect(mark).toHaveText(/同行17·2人/);
    await expect(risk).toBeVisible();
    await expect(money).toBeVisible();
    await settleAnimations(page); // 过场走完再量，几个框才落在同一帧（docs/VERIFICATION.md 第 6 节）
    const outer = (await row.boundingBox())!;
    const boxes = await Promise.all([mark, risk, money].map((element) => element.boundingBox()));
    for (const box of boxes) {
      expect(box!.x).toBeGreaterThanOrEqual(outer.x);
      expect(box!.x + box!.width).toBeLessThanOrEqual(outer.x + outer.width + 1);
    }
    const sameArea = (a: NonNullable<(typeof boxes)[0]>, b: NonNullable<(typeof boxes)[0]>) =>
      Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1 && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1;
    expect(sameArea(boxes[0]!, boxes[1]!)).toBe(false);
    expect(sameArea(boxes[0]!, boxes[2]!)).toBe(false);
    expect(sameArea(boxes[1]!, boxes[2]!)).toBe(false);
  });
}

test('发卡台：共享的同行标记在手牌卡内完整显示', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const code = await prepare(page);
  await page.goto('/crm/frontdesk');
  await expect(page.getByTestId('issue-desk')).toBeVisible();
  await expect(page.locator('[data-testid^="area-male-"]').first()).toBeVisible();
  await page.keyboard.press('F7');
  await page.getByTestId('area-tab-all').click();
  const tile = page.getByTestId('issue-board').getByTestId(`tag-${code}`);
  const mark = tile.getByTitle(`同行组 ${groupNo}`, { exact: true });
  await expect(mark).toHaveText('同行17');
  await settleAnimations(page);
  const [b, t] = await Promise.all([mark.boundingBox(), tile.boundingBox()]);
  expect(b!.x + b!.width).toBeLessThanOrEqual(t!.x + t!.width + 1);
});
