import { expect, test } from '@playwright/test';
import { shiftDate } from '../src/shared/labels';
import { loginToMain } from './portal';
import { expectFits } from './fits';

test('日结只确认本次看到的汇总，取消、换日、刷新与提交冲突都要重新核对', async ({ page }) => {
  await loginToMain(page, 'linlan');
  const { today } = await (await page.request.get('/api/auth/me')).json();
  const date = shiftDate(today, -32);
  const url = `/api/settlements/${date}`;
  const open = page.locator('header').getByRole('button', { name: /确认日结/ });
  const dialog = page.getByRole('dialog');
  const submit = dialog.getByRole('button', { name: '确认日结' });
  const check = dialog.getByText(/我已按收款方式核对/);
  const note = dialog.getByLabel('日结备注');
  const refresh = page.getByTestId('settlement-refresh');
  // 从本店的日结构造分次回包，不给其他浏览器用例留下日结单。
  const data = await (await page.request.get(url)).json();
  data.recharge = { ...data.recharge, count: 0, paid: 0, byMethod: [] };
  const sent: unknown[] = [];
  let incomplete = true;
  await page.route('**' + url, (route) => {
    const review = incomplete ? { ...data.review, unshifted: undefined } : data.review;
    incomplete = false;
    return route.fulfill({ json: { ...data, review } });
  });
  await page.route('**' + url + '/close', (route) => {
    sent.push(route.request().postDataJSON());
    if (sent.length === 1) {
      data.review.version = 'b'.repeat(64);
      return route.fulfill({ status: 409, json: { error: { code: 'SETTLEMENT_CHANGED', message: '日结数据已变化，请重新核对后再确认' } } });
    }
    if (sent.length === 2) return route.fulfill({ status: 500, json: {} });
    return route.fulfill({ json: { ...data, closed: { revision: 1, note: '本日备注' } } });
  });
  // 缺失未归班合计时不能当作零笔。重试恢复后才有确认入口。
  await page.goto(`/crm/settlement/${date}`);
  await expect(page.getByText('日结与未归班收款未能核对')).toBeVisible();
  await expect(open).toHaveCount(0);
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await open.click();
  await expect(dialog).toContainText(date);
  await expect(dialog).toContainText('减退款');
  await expect(submit).toBeDisabled();
  await note.fill('旧备注');
  await check.click();
  await expect(submit).toBeEnabled();
  await dialog.getByRole('button', { name: '取消' }).click();
  await open.click();
  await expect(submit).toBeDisabled();
  await note.fill('本日备注');
  await check.click();
  // 模拟其他终端收款，再触发与定时刷新相同的日结查询，不等 15 秒。
  data.review.version = 'a'.repeat(64);
  data.review.unshifted = { count: 1, total: 12800 };
  data.business.byMethod = [{ method: 'cash', count: 1, amount: 12800, voidCount: 0 }];
  data.business.refunds = { count: 1, total: 800, byMethod: [{ method: 'cash', count: 1, amount: 800 }] };
  await refresh.dispatchEvent('click');
  await expect(dialog.getByText(/已更新，请重新核对/)).toBeVisible();
  await expect(dialog.getByRole('checkbox')).not.toBeChecked();
  await expect(note).toHaveValue('本日备注');
  await expect(dialog).toContainText('1 笔结账未归班');
  await expect(dialog.locator('[data-money="key"]')).toHaveText('¥120.00');
  await expect(submit).toBeDisabled();

  // 这次另一台恰好在勾选之后、刷新之前确认，后端须拒绝旧版本。
  await check.click();
  const rejected = page.waitForResponse((r) => r.url().endsWith(url + '/close'));
  await submit.click();
  expect((await rejected).status()).toBe(409);
  await expect(dialog.getByText(/已变化，请重新核对/)).toBeVisible();
  await expect(submit).toBeDisabled();
  await expect(dialog.getByRole('checkbox')).not.toBeChecked();
  await expect(note).toBeEnabled();
  await check.click();
  // 回包不确定时保留同一版本与原备注，取消后重新核对才可原样重提。
  await submit.click();
  await expect(dialog.getByText(/上次日结结果待确认/)).toBeVisible();
  await dialog.getByRole('button', { name: '取消' }).click();
  await open.click();
  await expect(note).toBeDisabled();
  await expect(note).toHaveValue('本日备注');
  await expect(submit).toBeDisabled();
  await check.click();
  const success = page.waitForResponse((r) => r.url().endsWith(url + '/close'));
  await submit.click();
  expect((await (await success).json()).closed.note).toBe('本日备注');
  await expect(dialog).toHaveCount(0);
  expect(sent).toEqual(['a', 'b', 'b'].map((digit) => ({ version: digit.repeat(64), note: '本日备注' })));

  await open.click();
  await note.fill('不能带到前一天');
  await check.click();
  await page.getByRole('button', { name: '前一天', exact: true }).dispatchEvent('click');
  await expect(dialog).toHaveCount(0);
  await page.setViewportSize({ width: 360, height: 800 });
  await open.click();
  await expect(dialog).toContainText(shiftDate(date, -1));
  await expect(note).toHaveValue('');
  await expect(submit).toBeDisabled();
  await expectFits(page);
  await expect(submit).toBeInViewport();
});
