// 8.2.47 柚子饭堂网页停用（docs/V8247_CANTEEN_RETIRE.md）：staff 域名（员工端口）打开只有一张提示页——
// 已贴出去的巡场二维码（https://staff…/#patrol=<码>）用手机相机扫开也是这一页；接口一律 410。手机尺寸上看一眼。

import { expect, test } from '@playwright/test';

const staffUrl = process.env.E2E_CANTEEN_URL ?? 'http://localhost:8090';

test('staff 域名：提示页（含旧巡场码地址）、接口 410', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN' });
  const page = await ctx.newPage();
  await page.goto(`${staffUrl}/#patrol=ABCDEFGHJKLM`);
  await expect(page.getByRole('heading', { name: '柚子饭堂网页已停用' })).toBeVisible();
  await expect(page.getByText(/安保巡场\s*→\s*扫码巡场，扫这个码/)).toBeVisible();
  await page.screenshot({ path: 'test-results/canteen-retired.png' });
  const api = await ctx.request.get(`${staffUrl}/api/canteen/me`);
  expect(api.status()).toBe(410);
  expect((await api.json()).error.code).toBe('CANTEEN_WEB_RETIRED');
  await ctx.close();
});
