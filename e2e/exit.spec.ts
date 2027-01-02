// 8.1.15 追加：平板电子菜单与设计师工作台的退出（docs/EMENU.md 第 18 节，PENDING_DECISIONS「8.1.15 追加」TC1–TC10）。
//   ① 平板电子菜单：只在选桌页角上的「退出平板点餐」离开（菜单页左下角的「返回」只回选桌页，在 e2e/emenu-desk.spec.ts）。
//      点开「退出界面」；员工的键点一下只提示「请按住」，按住约 1.5 秒以后总是要一位点单的同事输点单密码，
//      后台「点单密码」关着的店一样要（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 第 2.3 节：打开平板不要密码了，
//      这是离开平板点餐唯一的一关）；密码对了才离开，店主的账号回门店系统的首页；
//   ② 设计师工作台：顶栏最左边有带字的「退出」，点了回后台的「工作台」；草稿没存上时先存，存不上停下来问
//      （继续编辑 / 再存一次 / 不保存直接退出）。
// 平板的两条自己定后台的「点单密码」（关着走一遍、开着走一遍），用完放回原样；点单密码用店主自己生成的那一个，走真的接口核对。
// 依赖演示数据（seed-demo：店主 linlan，密码 yuzu2026）。会改工作台的草稿（用完放回默认版面），只在门店电脑尺寸执行。
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { EmenuAdmin } from '../src/shared/emenu';
import { defaultStudioDoc, type StudioState } from '../src/shared/studio';
import { expectDesk, mockDesk } from './emenu-tablet';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
}

/** 平板点餐的「点单密码」（下单要不要密码）设成 on，返回原来的值（用完放回）。离开平板点餐不看它，关着、开着都要密码 */
async function setRequirePin(page: Page, on: boolean): Promise<boolean> {
  const res = await page.request.get('/api/admin/emenu');
  expect(res.ok(), `GET /api/admin/emenu → ${res.status()}`).toBe(true);
  const admin = (await res.json()) as EmenuAdmin;
  const before = admin.rules.requirePin;
  if (before !== on) {
    const put = await page.request.put('/api/admin/emenu/rules', { data: { rev: admin.rulesRev, requirePin: on } });
    expect(put.ok(), `PUT /api/admin/emenu/rules → ${put.status()} ${await put.text()}`).toBe(true);
  }
  return before;
}

/** 店主给自己生成一个点单密码（真的接口），返回密码与收回它的收尾 */
async function makePin(page: Page): Promise<{ pin: string; drop: () => Promise<void> }> {
  const me = (await (await page.request.get('/api/auth/me')).json()) as { staff: { id: number } };
  const res = await page.request.post('/api/auth/order-pin');
  expect(res.ok(), `POST /api/auth/order-pin → ${res.status()} ${await res.text()}`).toBe(true);
  const { pin } = (await res.json()) as { pin: string };
  expect(pin).toMatch(/^\d{6}$/);
  return {
    pin,
    drop: async () => {
      expect((await page.request.post(`/api/staff/${me.staff.id}/order-pin/clear`)).ok()).toBe(true);
    },
  };
}

/**
 * 打开平板，停在选桌页：区域、桌是合成的（演示库里不一定排了菜单），平板点餐照 enabled 开着或关着；
 * 点单密码照真的接口核对。返回平板向它核对了几次
 */
async function openTablet(page: Page, enabled = true): Promise<{ checks: number }> {
  const seen = { checks: 0 };
  await page.route('**/api/emenu/menu*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...((await response.json()) as object), enabled } });
  });
  await mockDesk(page);
  await page.route('**/api/emenu/staff-check', (route) => {
    seen.checks += 1;
    return route.continue();
  });
  await page.goto('/emenu');
  return seen;
}

/** 按住员工的键走满，出来「员工确认」再松手 */
async function holdForCheck(page: Page, key: Locator): Promise<Locator> {
  // 界面是从左下角长出来的（em-leave-in，0.34 秒，又移又放大）：先等它长完再按——
  // 动画刚开头的两帧位置没变，hover 会当它「停稳了」，按下去的点随后被移走的键甩开，按住就没开始（主线 CI 076e9a2）
  await page.getByTestId('emenu-leave').evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await key.hover();
  await page.mouse.down();
  const check = page.getByRole('dialog', { name: '员工确认' });
  await expect(check).toBeVisible({ timeout: 10_000 });
  await page.mouse.up();
  await expect(check).toContainText('点单密码');
  return check;
}

async function resetDraft(page: Page) {
  const res = await page.request.get('/api/studio/emenu');
  expect(res.ok()).toBe(true);
  const s = (await res.json()) as StudioState;
  expect((await page.request.put('/api/studio/emenu/draft', { data: { rev: s.draft.rev, doc: defaultStudioDoc('emenu') } })).ok()).toBe(true);
}

test.describe('8.1.15 平板电子菜单与工作台的退出', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸执行一次');

  test('平板电子菜单：选桌页的「退出平板点餐」→ 点一下只提示、按住 → 下单不要密码的店也要输点单密码，对了才回门店系统的首页', async ({ page }) => {
    await login(page, 'linlan');
    const pinBefore = await setRequirePin(page, false);
    const { pin, drop } = await makePin(page);
    try {
      const seen = await openTablet(page);
      await expectDesk(page, 'tables');
      const key = page.getByTestId('emenu-desk-exit');
      await expect(key).toHaveText('退出平板点餐');
      // 选桌页只有这一个退出
      await expect(page.getByTestId('emenu-leave-key')).toHaveCount(0);
      await key.click();
      const sheet = page.getByTestId('emenu-leave');
      await expect(sheet).toBeVisible();
      await expect(sheet.getByTestId('emenu-leave-who')).toContainText('现在登录的是');
      // 店主的账号有主系统：两个员工的键
      const home = sheet.getByTestId('emenu-leave-home');
      await expect(home).toContainText('返回工作台');
      await expect(sheet.getByTestId('emenu-leave-signout')).toContainText('退出登录');
      // 点一下（没按住）不离开，只提示
      await home.click();
      await expect(sheet.getByTestId('emenu-leave-hint')).toContainText('按住约 1.5 秒');
      await expect(page).toHaveURL(/\/emenu/);
      // 「留在这里」收起来，回到选桌页，键还在
      await sheet.getByTestId('emenu-leave-stay').click();
      await expect(sheet).toHaveCount(0);
      await expectDesk(page, 'tables');
      await key.click();
      // 按住到一半松手：取消。先等界面长完再按（见 holdForCheck）
      await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
      await home.hover();
      await page.mouse.down();
      await expect(home).toHaveAttribute('data-holding', '');
      await page.waitForTimeout(500);
      // 键上的进度条跟着走
      const fill = await home.evaluate((el) =>
        Math.max(
          0,
          ...Array.from(el.querySelectorAll('span'))
            .filter((sp) => sp.style.width.endsWith('%'))
            .map((sp) => sp.getBoundingClientRect().width),
        ),
      );
      expect(fill).toBeGreaterThan(10);
      await page.mouse.up();
      await expect(home).not.toHaveAttribute('data-holding', '');
      await expect(page.getByTestId('emenu-leave-check')).toHaveCount(0);
      // 按住走满：还不走，先要点单密码（后台下单不要密码也一样）
      const check = await holdForCheck(page, home);
      await expect(page).toHaveURL(/\/emenu/);
      // 没输满不核对；输错留在这里、清掉重输
      const field = check.getByTestId('emenu-field-pin');
      await check.getByTestId('emenu-leave-check-ok').click();
      await expect(check).toContainText('位点单密码');
      expect(seen.checks).toBe(0);
      await page.keyboard.type(pin === '111111' ? '222222' : '111111');
      await check.getByTestId('emenu-leave-check-ok').click();
      await expect(check).toContainText('点单密码不正确');
      await expect(field).toHaveAttribute('data-value', '');
      await expect(page).toHaveURL(/\/emenu/);
      // 输对了才离开：回系统的首页（店主 2026-11-24 起首页是门户，docs/BOARDS.md 第 8 节）
      await page.keyboard.type(pin);
      await expect(field).toHaveAttribute('data-value', '******');
      await check.getByTestId('emenu-leave-check-ok').click();
      await page.waitForURL((u) => u.pathname === '/', { timeout: 15_000 });
      await expect(page.getByTestId('portal')).toBeVisible({ timeout: 30_000 });
      expect(seen.checks).toBe(2);
    } finally {
      await drop();
      await setRequirePin(page, pinBefore);
    }
  });

  test('平板电子菜单：后台开着「点单密码」时，按住走满先要一位点单的同事输密码；取消就留在平板点餐', async ({ page }) => {
    await login(page, 'linlan');
    const pinBefore = await setRequirePin(page, true);
    try {
      const seen = await openTablet(page);
      await expectDesk(page, 'tables');
      await page.getByTestId('emenu-desk-exit').click();
      const sheet = page.getByTestId('emenu-leave');
      const check = await holdForCheck(page, sheet.getByTestId('emenu-leave-home'));
      await expect(page).toHaveURL(/\/emenu/);
      await check.getByRole('button', { name: '取消' }).click();
      await expect(check).toHaveCount(0);
      // 退出登录也是同一关
      const again = await holdForCheck(page, sheet.getByTestId('emenu-leave-signout'));
      await again.getByRole('button', { name: '取消' }).click();
      await sheet.getByTestId('emenu-leave-stay').click();
      await expectDesk(page, 'tables');
      await expect(page).toHaveURL(/\/emenu/);
      expect(seen.checks).toBe(0);
      expect((await page.request.get('/api/auth/me')).ok(), '没退出登录').toBe(true);
    } finally {
      await setRequirePin(page, pinBefore);
    }
  });

  test('平板点餐没有开启的那一屏：左下角「退出」，一样要按住再输点单密码', async ({ page }) => {
    await login(page, 'linlan');
    await openTablet(page, false);
    await expect(page.getByTestId('emenu-disabled')).toBeVisible({ timeout: 30_000 });
    const key = page.getByTestId('emenu-leave-key');
    await expect(key).toHaveAttribute('data-kind', 'exit');
    await expect(key).toContainText('退出');
    await key.click();
    const check = await holdForCheck(page, page.getByTestId('emenu-leave-home'));
    await check.getByRole('button', { name: '取消' }).click();
    await expect(check).toHaveCount(0);
    await expect(page).toHaveURL(/\/emenu/);
  });

  test('设计师工作台：带字的「退出」回后台的工作台；草稿没存上时先存，存不上停下来问', async ({ page }) => {
    test.setTimeout(120_000);
    await login(page, 'linlan');
    await resetDraft(page);
    try {
      await page.goto('/studio/emenu');
      const exit = page.getByTestId('studio-exit');
      await expect(exit).toBeVisible({ timeout: 30_000 });
      await expect(exit).toHaveText('退出');
      await expect(page.getByTestId('studio-save-status')).toHaveAttribute('data-status', 'saved');
      // 没有改动：直接回后台的「工作台」
      await exit.click();
      await expect(page).toHaveURL(/\/admin\/studio$/);

      // 有改动、存不上：拦下来问
      await page.goto('/studio/emenu');
      await expect(page.getByTestId('studio-canvas')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('studio-save-status')).toHaveAttribute('data-status', 'saved');
      await page.getByTestId('studio-screen-start').click();
      await page.route('**/api/studio/emenu/draft', (route) => route.abort('failed'));
      // 画布上把字标往左上拖一下
      const layer = (await page.getByTestId('studio-canvas-layer').boundingBox())!;
      const k = layer.width / 1024;
      const from = { x: layer.x + (472.6 + 39) * k, y: layer.y + (342.8 + 38) * k };
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x - 120 * k, from.y - 90 * k, { steps: 8 });
      await page.mouse.up();
      await expect(page.getByTestId('studio-save-status')).not.toHaveAttribute('data-status', 'saved');
      await exit.click();
      const dialog = page.getByTestId('studio-exit-dialog');
      await expect(dialog).toHaveAttribute('data-step', 'failed', { timeout: 30_000 });
      await expect(page).toHaveURL(/\/studio\/emenu/);
      // 继续编辑：留在这里
      await page.getByTestId('studio-exit-stay').click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('studio-canvas')).toBeVisible();
      // 网络好了：再点退出，先存好再走
      await page.unroute('**/api/studio/emenu/draft');
      await exit.click();
      await expect(page).toHaveURL(/\/admin\/studio$/, { timeout: 30_000 });
      // 改动存进去了：草稿里字标不在原位
      const s = (await (await page.request.get('/api/studio/emenu')).json()) as StudioState;
      const logo = s.draft.doc.screens.start!.nodes.find((n) => n.id === 'start-logo')!;
      expect(logo.x).toBeLessThan(472);
    } finally {
      await page.unroute('**/api/studio/emenu/draft').catch(() => {});
      await resetDraft(page);
    }
  });
});
