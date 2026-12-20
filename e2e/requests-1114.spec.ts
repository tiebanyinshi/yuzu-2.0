// 店主 2026-11-14 的七条需求里登记消费（1、4）与预约（2、3、6）这几条的浏览器验收（点单页的 5 在 dining.spec，平板点餐的 7 在 emenu.spec）。
// 都只看页面，不收款、不扣款；预约那一条建一间派对房、约它明天的一场，用完取消、停用（12.14 起前台「预约」不再有技师预约）。
// 依赖四套演示数据（仅独立演示库）；账号：店主 linlan、前台 xiaozhou，密码 yuzu2026。
import { expect, test, type Page } from '@playwright/test';
import type { BookingBoard } from '../src/shared/bookings';
import { passPortal } from './portal';
import { logoutByApi } from './session';

const PASSWORD = 'yuzu2026';
/** 预约那一条自己建的派对房（演示库没有派对房；做完停用，再跑时启用接着用） */
const PARTY_CODE = 'E1114';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

async function getJson<T>(page: Page, url: string): Promise<T> {
  const res = await page.request.get(url);
  expect(res.ok(), `${url} → ${res.status()}`).toBe(true);
  return (await res.json()) as T;
}

async function send(page: Page, method: 'post' | 'put', url: string, data?: unknown) {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return res;
}

const shift = (iso: string, days: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

test.describe('店主 2026-11-14 的需求：登记消费与预约', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸执行一次');
  test.setTimeout(150_000);

  test('登记消费：项目取不回来写明加载失败、有重试、填的备注不丢；数量可以直接输（1–99）', async ({ page }) => {
    // 需求 4：项目接口失败原来显示「还没有消费项目」、让店主去添加
    await page.route('**/api/catalog', (route) => route.abort('connectionreset'));
    await login(page, 'xiaozhou');
    await page.goto('/crm');
    await page.getByLabel('搜索会员').fill('周以安');
    const options = page.getByRole('listbox', { name: '会员列表' }).getByRole('option');
    await options.filter({ hasText: '周以安' }).first().click();
    await expect(page.getByText('可用余额').first()).toBeVisible();
    await page.getByRole('button', { name: /^消费(\s|$)/ }).click();
    const failed = page.getByTestId('consume-catalog-error');
    await expect(failed).toBeVisible({ timeout: 30_000 });
    await expect(failed).toContainText('项目列表加载失败，请检查网络');
    await expect(page.getByText('还没有消费项目')).toHaveCount(0);
    await expect(page.getByText('套餐与项目')).toHaveCount(0);
    await page.locator('#cnote').fill('E2E 备注留着');
    // 网络恢复：点重试，项目出来，备注还在
    await page.unroute('**/api/catalog');
    await page.getByTestId('consume-catalog-error-retry').click();
    const soda = page.getByRole('button', { name: /^柚子气泡水/ });
    await expect(soda).toBeVisible();
    await expect(failed).toHaveCount(0);
    await expect(page.locator('#cnote')).toHaveValue('E2E 备注留着');

    // 需求 1：数量中间是输入框。1 → 4 直接输；加减按钮还在、与输入是同一个数
    await soda.click();
    const qty = page.locator('input[data-testid^="consume-qty-"]');
    await expect(qty).toHaveValue('1');
    await expect(qty).toHaveAttribute('inputmode', 'numeric');
    await qty.fill('4');
    const next = page.getByRole('button', { name: '下一步：核对扣款' });
    const footer = next.locator('xpath=..');
    await expect(footer).toContainText('88.00');
    await page.getByRole('button', { name: /^增加 柚子气泡水/ }).click();
    await expect(qty).toHaveValue('5');
    await page.getByRole('button', { name: /^减少 柚子气泡水/ }).click();
    await expect(qty).toHaveValue('4');
    // 小数点、负号、字母、全角数字都不采用：数量回到点进来之前的数并提示，框里照样显示输的那一串——
    // 不能删掉这些字符再算（「1.5」不能变成 15、「-3」不能变成 3，测试会话在 5545835 上报的）
    for (const bad of ['1.5', '-3', '1a2', '４']) {
      await qty.fill(bad);
      await expect(qty).toHaveValue(bad);
      await expect(qty).toHaveAttribute('aria-invalid', 'true');
      await expect(page.getByTestId('consume-qty-hint')).toContainText(`「${bad}」没有采用，仍按 4 算`);
      await expect(footer).toContainText('88.00');
      await expect(footer).not.toContainText('330.00');
      await qty.blur();
      await expect(qty).toHaveValue('4');
      await expect(qty).toHaveAttribute('aria-invalid', 'false');
    }
    // 先清空、再敲字母、再移开：框里回到原来的 4，不是空的（测试会话在 524a371 上报的）
    await qty.click();
    await page.keyboard.press('Backspace');
    await expect(qty).toHaveValue('');
    await page.keyboard.type('a');
    await expect(qty).toHaveValue('a');
    await expect(page.getByTestId('consume-qty-hint')).toContainText('「a」没有采用，仍按 4 算');
    await qty.blur();
    await expect(qty).toHaveValue('4');
    await expect(footer).toContainText('88.00');
    // 一个键一个键敲「1.5」：敲到小数点起整串不采用，数量回到 4（不会停在 1，更不会变成 15）；删回整数就采用
    await qty.click();
    await qty.pressSequentially('1.5');
    await expect(qty).toHaveValue('1.5');
    await expect(footer).toContainText('88.00');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await expect(qty).toHaveValue('1');
    await expect(footer).toContainText('22.00');
    await expect(page.getByTestId('consume-qty-hint')).toHaveCount(0);
    await qty.fill('4');
    // 超过 99 按 99 算并提示；输空了、输 0 离开时回到原来的数并提示
    await qty.fill('150');
    await expect(qty).toHaveValue('99');
    await expect(page.getByTestId('consume-qty-hint')).toContainText('最多 99');
    await qty.fill('0');
    await qty.blur();
    await expect(qty).toHaveValue('99');
    await expect(page.getByTestId('consume-qty-hint')).toContainText('1–99');
    await qty.fill('2');
    await expect(page.getByTestId('consume-qty-hint')).toHaveCount(0);
    await expect(footer).toContainText('44.00');
    // 核对页按输的数量算（不确认扣款）
    await next.click();
    await expect(page.getByText('扣款构成')).toBeVisible();
    await expect(page.getByRole('button', { name: /确认扣款 ¥44\.00/ })).toBeVisible();
  });

  // 店主 2026-12-14（TB5，docs/TECH_1213.md 第 10 节）：技师预约从前台「预约」撤掉，这一条改按派对房核对（演示库没有派对房，自己建一间
  // E1114，做完停用）；原来的需求 6「项目能搜」只在技师预约里有，前台不再有这一项（技师预约页的新建另有项目下拉）
  test('预约：能翻到明天、最远到规则里的那一天；新建弹窗写明并能改预约日期；时段取不回来有重试、已填的不丢；看历史的页面照旧只到今天', async ({ page }) => {
    // 准备：一间能预约的派对房（开单即占用的业态里有派对房，演示数据默认有）
    await login(page, 'linlan');
    type Space = {
      id: number;
      code: string;
      floorId: number;
      zoneId: number | null;
      businessType: string;
      capacity: number;
      areaCentiM2: number | null;
      displayName: string;
      nameEn: string;
      sellable: boolean;
      sourceLabel: string;
      note: string;
      active: boolean;
      version: number;
    };
    type Ledger = { floors: { id: number; active: boolean }[]; spaces: Space[] };
    const ledger = () => getJson<Ledger>(page, '/api/admin/spaces');
    const putSpace = (sp: Space, active: boolean) =>
      send(page, 'put', `/api/admin/spaces/${sp.id}`, {
        floorId: sp.floorId,
        zoneId: sp.zoneId,
        businessType: sp.businessType,
        capacity: sp.capacity,
        areaCentiM2: sp.areaCentiM2,
        displayName: sp.displayName,
        nameEn: sp.nameEn,
        sellable: sp.sellable,
        sourceLabel: sp.sourceLabel,
        note: sp.note,
        active,
        version: sp.version,
      });
    let space = (await ledger()).spaces.find((x) => x.code === PARTY_CODE);
    if (!space) {
      const floorId = (await ledger()).floors.find((f) => f.active)!.id;
      await send(page, 'post', '/api/admin/spaces', {
        code: PARTY_CODE,
        floorId,
        zoneId: null,
        businessType: '派对房',
        capacity: 6,
        areaCentiM2: null,
        displayName: 'E2E 预约派对房',
        nameEn: '',
        sellable: true,
        sourceLabel: '',
        note: '',
        verifyStatus: 'confirmed',
      });
    } else if (!space.active) await putSpace(space, true);
    space = (await ledger()).spaces.find((x) => x.code === PARTY_CODE)!;
    const me = await getJson<{ today: string }>(page, '/api/auth/me');
    try {
      // 看历史的页面不放开（店主能翻历史营业日）：流水页今天「后一天」照旧禁用、日期框最晚今天
      await page.goto('/crm/ledger');
      await expect(page.getByLabel('选择营业日')).toHaveAttribute('max', me.today);
      await expect(page.getByRole('button', { name: '后一天' })).toBeDisabled();
      await logoutByApi(page);

      // 前台「预约」（派对房、客房）用值班经理
      await login(page, 'zhangjl');
      const board = await getJson<BookingBoard>(page, `/api/bookings?date=${me.today}`);
      const ahead = board.rules.maxDaysAhead;
      expect(ahead).toBeGreaterThanOrEqual(1);
      const tomorrow = shift(me.today, 1);
      const lastDay = shift(me.today, ahead);

      // 需求 2：今天打开预约页，「后一天」能点，切到明天；日期框最远到「今天 + 规则里的天数」；到那一天「后一天」禁用
      await page.goto('/crm/bookings');
      await expect(page.getByTestId('bookings-space')).toBeVisible();
      // TB5：前台不再列技师预约
      await expect(page.getByTestId('bookings-technician')).toHaveCount(0);
      const nextDay = page.getByRole('button', { name: '后一天' });
      await expect(nextDay).toBeEnabled();
      await expect(page.getByLabel('选择营业日')).toHaveAttribute('max', lastDay);
      await nextDay.click();
      await expect(page).toHaveURL(new RegExp(`d=${tomorrow}`));
      await page.goto(`/crm/bookings?d=${lastDay}`);
      await expect(page.getByTestId('bookings-space')).toBeVisible();
      await expect(nextDay).toBeDisabled();

      // 新建弹窗：在「今天」打开，最上面是预约日期（今天），点「明天」时段按明天取
      await page.goto('/crm/bookings');
      await expect(page.getByTestId('bookings-space')).toBeVisible();
      // 需求 3：时段接口失败——写明加载失败、有重试，不是一直转
      await page.route('**/api/bookings/slots**', (route) => route.abort('connectionreset'));
      await page.getByTestId('booking-new').click();
      const dialog = page.getByTestId('booking-create');
      // TB5：新建里没有「技师」
      const kinds = page.getByRole('dialog').getByRole('radiogroup', { name: '预约什么' });
      await expect(kinds.getByRole('radio', { name: '派对房等' })).toBeVisible();
      await expect(kinds.getByRole('radio', { name: '技师' })).toHaveCount(0);
      const day = dialog.getByTestId('booking-day');
      await expect(day).toHaveValue(me.today);
      await expect(day).toHaveAttribute('min', me.today);
      await expect(day).toHaveAttribute('max', lastDay);
      await dialog.getByTestId('booking-day-1').click();
      await expect(day).toHaveValue(tomorrow);
      // 只改了预约日期就关掉：再打开日期还是明天、有「带回来了」的提示（测试会话在 5545835 上报的：原来回到今天）；
      // 「清空重填」回到默认的今天；什么都没动就关掉，再打开没有提示
      await page.getByRole('dialog').getByRole('button', { name: '取消' }).click();
      await expect(dialog).toHaveCount(0);
      await page.getByTestId('booking-new').click();
      await expect(dialog.getByTestId('booking-draft-restored')).toBeVisible();
      await expect(day).toHaveValue(tomorrow);
      await dialog.getByTestId('booking-draft-clear').click();
      await expect(day).toHaveValue(me.today);
      await expect(dialog.getByTestId('booking-draft-restored')).toHaveCount(0);
      await page.getByRole('dialog').getByRole('button', { name: '取消' }).click();
      await page.getByTestId('booking-new').click();
      await expect(dialog.getByTestId('booking-draft-restored')).toHaveCount(0);
      await expect(day).toHaveValue(me.today);
      await dialog.getByTestId('booking-day-1').click();
      await expect(day).toHaveValue(tomorrow);
      await expect(page.getByRole('dialog')).toContainText('明天');
      // 选这间派对房，填客人与备注；时段取不回来
      await dialog.getByTestId('booking-space').selectOption(String(space.id));
      await dialog.getByTestId('booking-guest-name').fill('E2E 需求客人');
      await dialog.getByTestId('booking-guest-phone').fill('13900001114');
      await dialog.locator('#booking-note').fill('E2E 备注');
      const failed = dialog.getByTestId('booking-slots-error');
      await expect(failed).toBeVisible({ timeout: 30_000 });
      await expect(failed).toContainText('时段加载失败');
      await expect(dialog.getByTestId('booking-slots-loading')).toHaveCount(0);
      // 先关掉弹窗再打开：已填的房间、客人、备注、日期都带回来
      await page.getByRole('dialog').getByRole('button', { name: '取消' }).click();
      await expect(dialog).toHaveCount(0);
      await page.getByTestId('booking-new').click();
      await expect(dialog.getByTestId('booking-draft-restored')).toBeVisible();
      await expect(day).toHaveValue(tomorrow);
      await expect(dialog.getByTestId('booking-space')).toHaveValue(String(space.id));
      await expect(dialog.getByTestId('booking-guest-name')).toHaveValue('E2E 需求客人');
      await expect(dialog.locator('#booking-note')).toHaveValue('E2E 备注');
      // 网络恢复：点重试出时段，已填的不丢
      await expect(failed).toBeVisible({ timeout: 30_000 });
      await page.unroute('**/api/bookings/slots**');
      const slotsReq = page.waitForRequest((r) => r.url().includes('/api/bookings/slots') && r.url().includes(`date=${tomorrow}`));
      await dialog.getByTestId('booking-slots-error-retry').click();
      await slotsReq;
      const slot = dialog.getByTestId('booking-slots').locator('button:not([disabled])').first();
      await expect(slot).toBeVisible();
      await expect(dialog.getByTestId('booking-guest-name')).toHaveValue('E2E 需求客人');
      // 约成：看板自动切到明天，看得到这张；再打开新建弹窗是空的
      await slot.click();
      const created = page.waitForResponse((r) => r.url().endsWith('/api/bookings') && r.request().method() === 'POST');
      await page.getByTestId('booking-create-submit').click();
      const booking = (await (await created).json()) as { id: number; businessDate: string };
      expect(booking.businessDate).toBe(tomorrow);
      await expect(page).toHaveURL(new RegExp(`d=${tomorrow}`));
      await expect(page.locator(`#booking-${booking.id}`)).toContainText('E2E 需求客人');
      await page.getByTestId('booking-new').click();
      await expect(dialog.getByTestId('booking-draft-restored')).toHaveCount(0);
      await expect(dialog.getByTestId('booking-guest-name')).toHaveValue('');
      await page.getByRole('dialog').getByRole('button', { name: '取消' }).click();
      // 收尾：取消这张预约
      await send(page, 'post', `/api/bookings/${booking.id}/change`, { clientKey: crypto.randomUUID(), action: 'cancel', reason: 'E2E：需求用例收尾' });
    } finally {
      // 这间派对房停用（不删），别的用例看到的房间照旧
      await logoutByApi(page);
      await login(page, 'linlan');
      const sp = (await ledger()).spaces.find((x) => x.code === PARTY_CODE);
      if (sp?.active) await putSpace(sp, false);
    }
  });
});
