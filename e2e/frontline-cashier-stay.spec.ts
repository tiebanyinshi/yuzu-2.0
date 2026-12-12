// 收银台「买单不离场」（店主 2026-12-12 截图：原来叫「留下 · 先付到现在」，按 F12 之前底部大字和右边小票只算离场的那一张，
// 看着像没收另外两张的钱）。在同组里把一张标成买单不离场：
// ① 左栏、计数写「买单不离场」；② 底部大字 = 离场的应收 + 那一张此刻的全额，下面拆开写；「本次结账 · …」写出那一张；小票另起一节、应收一样算进去；
// ③ 只有买单不离场、没有离场的：主按钮写「买单不离场」，不写「一张都没勾」，小票照样列出那一张。改回「这次不管」以后都回到原样。
// 只读：只在页面上标、不按 F12 收钱；挑演示库里此刻在店的一组（seed-demo：同行 01 三张）；只在门店电脑尺寸跑一次。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：前台 xiaozhou，密码 yuzu2026；仅独立演示库）。
import { expect, test, type Locator } from '@playwright/test';
import { passPortal } from './portal';

/** 人手敲字的间隔：快于 50 毫秒的一串会被认成读卡器（同 frontline-cashier.spec.ts 的 HAND_DELAY） */
const HAND_DELAY = 90;

/** 里面最后一个「¥7,088.00」→ 708800 分（同一行前面有牌号，不能把数字全拼起来） */
async function cents(el: Locator): Promise<number> {
  const all = [...((await el.textContent()) ?? '').matchAll(/¥\s*([\d,]+\.\d{2})/g)];
  return Math.round(Number(all[all.length - 1]?.[1]?.replace(/,/g, '') ?? NaN) * 100);
}

test('收银台：同组里标一张「买单不离场」，底部大字和小票把它算进去', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '只在门店电脑尺寸跑一次');
  await page.goto('/login');
  await page.fill('#username', 'xiaozhou');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  const res = await page.request.get('/api/frontdesk/board');
  expect(res.ok()).toBe(true);
  const board = (await res.json()) as { tags: { code: string; visit: { id: number; groupNo: string | null } | null }[] };
  const groups = new Map<string, string[]>();
  for (const t of board.tags) if (t.visit?.groupNo) groups.set(t.visit.groupNo, [...(groups.get(t.visit.groupNo) ?? []), t.code]);
  const group = [...groups.values()].find((g) => g.length >= 2);
  test.skip(!group, '库里此刻没有两张以上在店的同行手牌（只读的用例不自己发牌）');
  const [first, other] = group!;

  await page.goto('/crm/cashier');
  await expect(page.getByTestId('cashier-desk')).toBeVisible();
  await expect(page.getByTestId(`queue-${first}`)).toBeVisible();
  await page.keyboard.type(first!, { delay: HAND_DELAY });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId(`team-check-${first}`)).toBeChecked();
  const due = page.getByTestId('checkout-due');
  const scope = page.getByTestId('checkout-area');
  await expect(due).toBeVisible();
  await expect(page.getByTestId('receipt-stays')).toHaveCount(0);
  const leave = await cents(due);
  expect(await cents(page.getByTestId('receipt-due'))).toBe(leave);

  // ① 焦点换到同组另一张（不算滴），⇧空格 标成买单不离场
  await page.getByTestId(`team-tag-${other}`).click();
  await expect(page.getByTestId(`team-tag-${other}`)).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Shift+Space');
  const count = page.getByTestId('team-count');
  await expect(count).toHaveAttribute('data-stay', '1');
  await expect(count).toContainText('买单不离场 1');
  await expect(page.getByTestId(`mate-stay-${other}`)).toHaveText('买单不离场');
  await expect(page.getByText('留下 · 先付到现在')).toHaveCount(0);

  // ② 等那一张此刻的全额取回来：大字 = 离场的 + 它的；「本次结账 · …」写出它；小票另起一节，应收一样
  const stayCell = page.getByTestId(`receipt-stay-${other}`);
  await expect(stayCell).not.toContainText('算着');
  await expect(due).toHaveAttribute('data-stays', /^\d+$/);
  const stays = Number(await due.getAttribute('data-stays'));
  await expect.poll(() => cents(due)).toBe(leave + stays);
  expect(await cents(page.getByTestId('receipt-due'))).toBe(leave + stays);
  await expect(scope).toContainText(`手牌 ${first} · 买单不离场 ${other}`);
  await expect(page.getByTestId('checkout-due-split')).toContainText('买单不离场');
  if (stays > 0) expect(await cents(stayCell)).toBe(stays);

  // ③ 离场的那张改成这次不管：只剩买单不离场，主按钮写「买单不离场」，不写「一张都没勾」
  await page.getByTestId(`team-tag-${first}`).click();
  await expect(page.getByTestId(`team-tag-${first}`)).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Space');
  await expect(page.getByTestId(`team-check-${first}`)).not.toBeChecked();
  await expect(page.getByTestId('checkout-start')).toContainText('买单不离场');
  await expect(scope).not.toContainText('一张手牌都没勾');
  await expect(page.getByTestId('receipt-stays')).toBeVisible();
  await expect.poll(() => cents(due)).toBe(stays);

  // 改回原样：离场的勾回来、买单不离场的改回这次不管
  await page.keyboard.press('Space');
  await expect(page.getByTestId(`team-check-${first}`)).toBeChecked();
  await page.getByTestId(`team-tag-${other}`).click();
  await expect(page.getByTestId(`team-tag-${other}`)).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Shift+Space');
  await expect(count).toHaveAttribute('data-stay', '0');
  await expect(page.getByTestId('receipt-stays')).toHaveCount(0);
  await expect.poll(() => cents(due)).toBe(leave);
  await expect(page.getByTestId('checkout-start')).toContainText('结账');
});
