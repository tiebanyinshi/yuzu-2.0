import { expect, type Page } from '@playwright/test';

/** 用例在首次导航前安装 page.clock。只推进浏览器里的 5 秒缓存期，切回窗口仍要等真实请求成功。 */
export async function refreshOnReturn(page: Page, matches: (url: string) => boolean) {
  await page.clock.fastForward(5_500);
  const response = page.waitForResponse((r) => r.request().method() === 'GET' && matches(r.url()));
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  const refreshed = await response;
  expect(refreshed.ok(), refreshed.url()).toBe(true);
}
