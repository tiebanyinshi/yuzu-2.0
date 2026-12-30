// 系统门户页（店主 2026-11-24，docs/PORTAL.md）：登录后先到门户页选板块。店主 2026-11-24 起门户就是首页 /，CRM 在 /crm（docs/BOARDS.md 第 8 节）。
// 以前的用例登录后直接在门店首页（会员工作台，或按岗位跳到 ERP、餐饮……）继续：登录以后从门户页进 CRM 首页 /crm，原来的落点不变。
// 门户页本身的用例在 e2e/portal.spec.ts。
import { expect, type Page } from '@playwright/test';

/** 等登录完成；落在门户页的，进 CRM 首页继续（首页按岗位落到会员工作台、ERP、餐饮……） */
export async function passPortal(page: Page): Promise<void> {
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
  if (new URL(page.url()).pathname === '/') await page.goto('/crm');
}

/** 首次登录改好密码以后（回到门户页；点餐平板直接进点餐页，只用 ERP 的直接进库存……）：按原来的首页继续 */
export async function afterPasswordChange(page: Page): Promise<void> {
  // 强制改密码的页面不换地址（登录后常常就停在 /）：只看地址会立刻通过，接着跳页把还在路上的保存打断，
  // 密码没改成、下一页还是「设置你的密码」（2026-12-10 #382 的 verify 里 cost-cards「外联部」那条碰到过）。
  // 所以先等保存完、这一页消失，再等落定：离开了门户页（按岗位直接进的），或门户页已经出来
  await expect(page.getByRole('button', { name: '保存新密码' })).toHaveCount(0, { timeout: 30_000 });
  const settled = async () => new URL(page.url()).pathname !== '/' || (await page.getByTestId('portal').isVisible());
  await expect.poll(settled, { timeout: 30_000 }).toBe(true);
  if (new URL(page.url()).pathname === '/') await page.goto('/crm');
}

/** 从登录页进入演示账号。必须由用例明确指定账号，换过密码的传当前密码。 */
export async function loginThroughPortal(page: Page, username: string, password = 'yuzu2026') {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await passPortal(page);
}

export async function loginToMain(page: Page, username: string, password?: string) {
  await loginThroughPortal(page, username, password);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

export async function loginToMainOrErp(page: Page, username: string, password?: string) {
  await loginThroughPortal(page, username, password);
  await expect(page.getByRole('navigation', { name: /主导航|ERP 导航/ })).toBeVisible({ timeout: 30_000 });
}

export async function loginToMainOrAdmin(page: Page, username: string, password?: string) {
  await loginThroughPortal(page, username, password);
  await expect(page.getByRole('navigation', { name: /主导航|后台/ }).first()).toBeVisible({ timeout: 30_000 });
}

export async function loginAndCheckRedirect(page: Page, username: string, password?: string) {
  await loginThroughPortal(page, username, password);
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}
