// 8.1.18 组织架构与岗位（docs/POSITIONS_V8118.md）：后台「添加员工」先选部门、再选岗位，系统按岗位套用管理员级别与权限模板；
// 新账号登录后按岗位的权限（外联部员工进 ERP 的库存）；「岗位权限」第一个页签按岗位逐项开关。
// 老账号第一次登录选岗要改库里的标记，浏览器用例不做，接口与级别封顶见 tests/positions-api.test.ts。

import { expect, test } from '@playwright/test';
import { afterPasswordChange, loginAndCheckRedirect as login } from './portal';

test.describe('8.1.18 组织架构与岗位', () => {
  test('添加员工：选外联部 → 员工，套用管理员级别；新账号改完密码直接进 ERP 的库存', async ({ page, browser }, info) => {
    test.skip(info.project.name !== '门店电脑', '后台页面的流程，只跑一次');
    // 8.2.41 起登录账号就是手机号
    const username = `1${String(Date.now()).slice(-10)}`;
    await login(page, 'linlan');
    await page.goto('/admin/staff');
    await page.getByRole('button', { name: '添加员工', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '添加员工' });
    await dialog.getByLabel('手机号', { exact: true }).fill(username);
    await dialog.getByLabel('姓名').fill('外联小新');
    await dialog.getByTestId('staff-org-dept').selectOption('outreach');
    // F5（S2 #11 / E17 C05）：岗位只写「负责人」「员工」，不带「（管理员）」；旁边提示前台店员怎么选
    await expect(dialog.getByRole('radio', { name: /管理员/ })).toHaveCount(0);
    await expect(dialog.getByTestId('staff-position-hint')).toHaveText('前台店员、收银员选「前厅部」→「员工」；级别见下方卡片');
    await dialog.getByRole('radio', { name: '员工', exact: true }).click();
    const template = dialog.getByTestId('staff-position-template');
    await expect(template).toContainText('外联部员工');
    await expect(template).toContainText('管理员');
    await expect(template).toContainText('✘ 单据审核 / 审批');
    await dialog.getByRole('button', { name: '保存' }).click();
    const temp = (await page.getByTestId('staff-secret').innerText()).trim();
    await page.getByRole('button', { name: '我已告知' }).click();
    await expect(page.getByTestId(`staff-position-${username}`)).toContainText('外联部员工');

    const ctx = await browser.newContext();
    const staff = await ctx.newPage();
    await login(staff, username, temp);
    await staff.fill('#cur', temp);
    await staff.fill('#new', 'Outreach2026');
    await staff.fill('#confirm', 'Outreach2026');
    await staff.getByRole('button', { name: '保存新密码' }).click();
    await afterPasswordChange(staff);
    // 只用 ERP 的人登录后直接进第一个能用的模块（库存）
    await expect(staff).toHaveURL(/\/inventory/);
    const me = await (await staff.request.get('/api/auth/me')).json();
    expect(me.staff.position).toBe('outreach.staff');
    expect(me.permissions).toContain('purchase.manage');
    expect(me.permissions).not.toContain('inventory.approve');
    await ctx.close();
  });

  test('岗位权限：第一个页签按岗位分组显示表上的八列与建议值（只读）', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '后台页面的流程，只跑一次');
    await login(page, 'linlan');
    await page.goto('/admin/permissions');
    await expect(page.getByTestId('position-permissions')).toBeVisible();
    await page.getByTestId('position-permissions-select').selectOption('finance.lead');
    await expect(page.getByTestId('pos-perm-finance.lead-expense.approve')).toBeChecked();
    await expect(page.getByTestId('pos-perm-finance.lead-staff.dept')).not.toBeChecked();
    await expect(page.getByTestId('pos-perm-finance.lead-settings.manage')).toBeDisabled();
  });

  test('员工账号：康美部等不具备平板点单权限的员工不显示点单密码按钮；历史遗留密码仅允许收回', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '后台页面的流程，只跑一次');
    const phone = `139${String(Date.now()).slice(-8)}`;
    await login(page, 'linlan');
    const created = await page.request.post('/api/staff', {
      data: { phone, displayName: '康美无点单密码', position: 'kangmei.staff' },
    });
    expect(created.status()).toBe(201);
    const { id } = (await created.json()) as { id: number };
    try {
      await page.goto('/admin/staff');
      await expect(page.getByTestId(`staff-row-${phone}`)).toBeVisible();
      // 前台小周具备「餐饮点单 + 前台挂账」：显示点单密码按钮；康美部员工不显示
      await expect(page.getByTestId('staff-pin-xiaozhou')).toBeVisible();
      await expect(page.getByTestId(`staff-pin-${phone}`)).toHaveCount(0);

      // 模拟历史已生成点单密码（如调岗或收回前台挂账前生成）：保留入口用于收回，弹窗不再提供生成 / 重新生成
      const makePin = await page.request.post(`/api/staff/${id}/order-pin`);
      expect(makePin.status()).toBe(200);
      await page.reload();
      await expect(page.getByTestId(`staff-pin-badge-${phone}`)).toBeVisible();
      await expect(page.getByTestId(`staff-pin-${phone}`)).toBeVisible();
      await page.getByTestId(`staff-pin-${phone}`).click();
      await expect(page.getByTestId('staff-pin-make')).toHaveCount(0);
      await expect(page.getByTestId('staff-pin-clear')).toBeVisible();
      await expect(page.getByRole('dialog', { name: '点单密码' })).toContainText('现有密码在平板上无法使用');
      await page.getByTestId('staff-pin-clear').click();
      await expect(page.getByTestId(`staff-pin-badge-${phone}`)).toHaveCount(0);
      await expect(page.getByTestId(`staff-pin-${phone}`)).toHaveCount(0);
    } finally {
      await page.request.put(`/api/staff/${id}`, {
        data: { displayName: '康美无点单密码', position: 'kangmei.staff', active: false },
      });
    }
  });
});
