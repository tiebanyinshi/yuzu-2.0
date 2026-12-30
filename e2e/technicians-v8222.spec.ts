// 8.2.2 浏览器验收（docs/V8222_TECHNICIANS.md）：预约「一报多」默认 3 行、能再加一行；后台技师名册下面有「导入技师」与模板下载。
// 店主 2026-12-14（TB5，docs/TECH_1213.md 第 10 节）：「一报多」从前台「预约」挪到技师预约页的页头。
// 依赖演示数据（仅独立演示库）；账号：店主 linlan，密码 yuzu2026。只看页面、不提交。
import { expect, test } from '@playwright/test';
import { loginToMain as login } from './portal';

test('一报多：默认 3 行，再加一行变 4 行；没填客人时不能提交', async ({ page }) => {
  await login(page, 'linlan');
  await page.goto('/crm/tech-bookings');
  await page.getByTestId('tb-batch').click();
  const rows = page.getByTestId('batch-booking-rows');
  await expect(rows.getByLabel(/第 \d+ 行客人姓氏/)).toHaveCount(3);
  await page.getByTestId('batch-booking-add').click();
  await expect(rows.getByLabel(/第 \d+ 行客人姓氏/)).toHaveCount(4);
  await expect(page.getByTestId('batch-booking-submit')).toBeDisabled();
});

test('后台技师名册：导入技师与模板下载', async ({ page }) => {
  await login(page, 'linlan');
  await page.goto('/admin/technicians/roster');
  await expect(page.getByTestId('technician-import')).toBeVisible();
  const res = await page.request.get('/api/admin/technicians/import-template.csv');
  expect(res.ok()).toBe(true);
  expect(await res.text()).toContain('工号,姓名,花名,性别,电话,组别');
});
