// 测试服交互层 E2E 报告（PR #15 评论，测的是 v0.4.1）在 v0.6.0 上的回归：响应头带 x-content-type-options: nosniff。
// BUG-1（小屏电脑主导航）与流水页手机宽度在 viewports.spec.ts。8.3.23 起旧版发卡台、收银台删了（店主 2026-12-03 QM9）：在旧版结账框里测的 BUG-2（客人实给少于现金不能结清）随之删掉。
import { expect, test } from '@playwright/test';

test.describe('测试服 E2E 报告的回归', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸执行一次');

  test('响应头带 x-content-type-options: nosniff', async ({ page }) => {
    for (const url of ['/login', '/api/health', '/api/public/info']) {
      const res = await page.request.get(url);
      expect(res.headers()['x-content-type-options'], url).toBe('nosniff');
    }
  });
});
