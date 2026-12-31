// 没到钟就下钟先问一句（店主 12.08 技师部第 8 条，PENDING_DECISIONS JB6；试营业前排查 2026-12-31 补上）：康美养生、泡池两页的用例共用。
import { expect, type Page } from '@playwright/test';

/** 按了下钟（F5 / 回车）以后：右下问「提前下钟？」，点「确认下钟」。问出来 300 毫秒内的连按不算确认、会再问一遍，所以点到它关掉为止 */
export async function confirmEarlyFinish(page: Page, askId: 'room-ask' | 'pool-ask') {
  const ask = page.getByTestId(askId);
  const asked = ask.getByText('提前下钟');
  await expect(asked).toBeVisible();
  await expect(async () => {
    if (await asked.count()) await ask.getByRole('button', { name: '确认下钟' }).click({ timeout: 1_000 });
    await expect(asked).toHaveCount(0, { timeout: 300 });
  }).toPass();
}
