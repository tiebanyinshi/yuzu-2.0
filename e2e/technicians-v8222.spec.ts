// 8.2.2 浏览器验收（docs/V8222_TECHNICIANS.md）：预约「一报多」默认 3 行、能再加一行；后台与门店技师名册均有批量导入与模板下载，
// 且取消技师星级（2027-01-02 店主决定）。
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

test('后台与门店技师名册：批量导入、填写说明、模板下载且取消星级', async ({ page }) => {
  await login(page, 'linlan');
  const adminRes = await page.request.get('/api/admin/technicians');
  expect(adminRes.ok()).toBe(true);
  const wasEnabled = ((await adminRes.json()) as { rules: { enabled: boolean } }).rules.enabled;
  if (!wasEnabled) {
    const on = await page.request.put('/api/admin/technicians/rules', { data: { enabled: true } });
    expect(on.ok()).toBe(true);
  }
  try {
    // 后台「技师 → 技师名册」：导入卡片、填写说明可展开、模板不含星级
    await page.goto('/admin/technicians/roster');
    await expect(page.getByTestId('technician-import')).toBeVisible();
    await page.getByTestId('technician-import-guide-toggle').click();
    await expect(page.getByTestId('technician-import-guide')).toBeVisible();
    const res = await page.request.get('/api/admin/technicians/import-template.csv');
    expect(res.ok()).toBe(true);
    const csvText = await res.text();
    expect(csvText).toContain('工号,姓名,花名,性别,电话,组别,身高（厘米）,体重（公斤）,技师等级,入职日期,可做项目分类');
    expect(csvText).not.toContain('星级');

    // 门店「技师管理 → 技师名册」：批量导入入口弹窗与新建弹窗均不含星级
    await page.goto('/crm/technicians/roster');
    await expect(page.getByTestId('tech-roster-import')).toBeVisible();
    await page.getByTestId('tech-roster-import').click();
    await expect(page.getByTestId('technician-import-dialog')).toBeVisible();
    await expect(page.getByTestId('technician-import-guide')).toBeVisible();
    await expect(page.getByTestId('technician-import-template')).toBeVisible();
    await page.getByRole('button', { name: '关闭' }).first().click();

    await page.getByTestId('tech-roster-new').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('星级')).toHaveCount(0);
    await dialog.getByRole('button', { name: '取消' }).click();

    // 后台「对客屏 → 技师榜单」：不再显示星级开关
    await page.goto('/admin/screens');
    await expect(page.getByTestId('ranking-rules')).toBeVisible();
    await expect(page.getByTestId('ranking-display-star')).toHaveCount(0);
  } finally {
    if (!wasEnabled) {
      await page.request.put('/api/admin/technicians/rules', { data: { enabled: false } });
    }
  }
});
