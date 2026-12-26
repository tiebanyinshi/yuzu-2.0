// 每个部门一个小仓，部门档案跟着组织架构（店主 2026-12-26，docs/DEPT_ORG.md）浏览器验收：
// 组织架构里新建部门 → 部门档案和小仓自动有；建员工账号选了岗位，领料小仓自动带出；不在组织架构里的标出来，停用了收在下面，名字起错的归过去、没用过的删掉；手机宽度也放得下。
// 依赖 seed-demo 与 seed-inventory-demo（仅独立演示库）。账号：店主 linlan，密码 yuzu2026。自己建的部门用完删掉。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('heading', { name: '会员工作台' })).toBeVisible({ timeout: 30_000 });
}
const getJson = async <T>(page: Page, url: string) => (await (await page.request.get(url)).json()) as T;
type Dept = { id: number; name: string; active: boolean; orgKey: string | null; canteen: boolean };
type Org = { departments: { key: string; name: string; version: number }[] };

test.describe('每个部门一个小仓', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会建部门的流程只在门店电脑尺寸执行一次');

  test('组织架构里新建部门，部门档案和小仓自动有；建账号选了岗位，领料小仓自动带出', async ({ page }) => {
    await login(page);
    const name = `养护部${String(Date.now()).slice(-6)}`;
    let single = 0;
    try {
      // 从部门档案去组织架构新建
      await page.goto('/erp/info/departments');
      await expect(page.getByTestId('departments')).toContainText('男宾部');
      await page.getByTestId('department-org-link').click();
      await page.getByTestId('org-dept-new').click();
      await page.getByTestId('org-dept-name').fill(name);
      await page.getByTestId('org-dept-save').click();
      await expect(page.getByTestId('org-dept-name')).toHaveCount(0);

      await page.goto('/erp/info/departments');
      const dept = (await getJson<Dept[]>(page, '/api/inventory/departments')).find((d) => d.name === name)!;
      const row = page.getByTestId(`department-row-${dept.id}`);
      await expect(row).toContainText(name);
      await expect(row).not.toContainText('不在组织架构里');
      // 员工食堂不在组织架构里，是单独的小仓，不当成没收尾的旧部门
      const canteen = (await getJson<Dept[]>(page, '/api/inventory/departments')).find((d) => d.canteen)!;
      const canteenRow = page.getByTestId(`department-row-${canteen.id}`);
      await expect(canteenRow).toContainText('员工餐用');
      await expect(canteenRow).not.toContainText('不在组织架构里');
      const houses = await getJson<{ name: string; departmentId: number | null }[]>(page, '/api/inventory/warehouses');
      expect(houses.find((w) => w.departmentId === dept.id)?.name).toBe(`${name}小仓`);

      // 不在组织架构里的单独小仓：标出来；停用了收在下面，点开才看得到
      single = ((await (await page.request.post('/api/inventory/departments', { data: { name: `单独${name}` } })).json()) as Dept[]).find((d) => d.name === `单独${name}`)!.id;
      await page.reload();
      const alone = page.getByTestId(`department-row-${single}`);
      await expect(alone).toContainText('不在组织架构里');
      await page.getByTestId(`department-active-${single}`).click();
      await expect(alone).toHaveCount(0);
      await page.getByTestId('department-stopped-toggle').click();
      await expect(alone).toContainText('已停用');
      single = 0;

      // 建账号：选了部门，领料小仓跟着
      await page.goto('/admin/staff');
      await page.getByRole('button', { name: '添加员工' }).click();
      await page.getByTestId('staff-org-dept').selectOption({ label: '男宾部' });
      await expect(page.getByTestId('staff-dept').locator('option:checked')).toHaveText('男宾部');
      await page.getByTestId('staff-org-dept').selectOption({ label: '女宾部' });
      await expect(page.getByTestId('staff-dept').locator('option:checked')).toHaveText('女宾部');
      // 自己改过的不再跟着岗位变
      await page.getByTestId('staff-dept').selectOption({ label: '工程部' });
      await page.getByTestId('staff-org-dept').selectOption({ label: '男宾部' });
      await expect(page.getByTestId('staff-dept').locator('option:checked')).toHaveText('工程部');

      // 手机宽度：不横向溢出
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto('/erp/info/departments');
      await expect(page.getByTestId('departments')).toContainText('男宾部');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    } finally {
      if (single) await page.request.put(`/api/inventory/departments/${single}`, { data: { name: `单独${name}`, active: false } });
      const made = (await getJson<Org>(page, '/api/oa/org')).departments.find((d) => d.name === name);
      if (made) await page.request.post(`/api/oa/org/departments/${made.key}/delete`, { data: { version: made.version } });
    }
    const left = (await getJson<Dept[]>(page, '/api/inventory/departments?all=1')).find((d) => d.name === name);
    expect(left).toMatchObject({ active: false, orgKey: null });
  });

  test('旧部门：名字起错的归到真正的部门，没用过的删掉', async ({ page }) => {
    await login(page);
    const tag = String(Date.now()).slice(-6);
    const [real, wrong, extra] = [`理疗部${tag}`, `旧理疗${tag}`, `多余${tag}`];
    const all = () => getJson<Dept[]>(page, '/api/inventory/departments?all=1');
    const made = await page.request.post('/api/oa/org/departments', { data: { clientKey: randomUUID(), name: real, parentKey: 'company', headStaffId: null } });
    expect(made.status(), await made.text()).toBe(201);
    try {
      for (const name of [wrong, extra]) expect((await page.request.post('/api/inventory/departments', { data: { name } })).ok()).toBe(true);
      const old = (await all()).find((d) => d.name === wrong)!;
      const spare = (await all()).find((d) => d.name === extra)!;
      const fresh = (await all()).find((d) => d.name === real)!;
      await page.goto('/erp/info/departments');

      // 组织架构里的、员工食堂没有这两个按钮
      await expect(page.getByTestId(`department-row-${fresh.id}`)).toBeVisible();
      await expect(page.getByTestId(`department-drop-${fresh.id}`)).toHaveCount(0);
      await expect(page.getByTestId(`department-drop-${(await all()).find((d) => d.canteen)!.id}`)).toHaveCount(0);

      // 归过去：先选部门才点得动，确认以后旧名称没有了，还是原来那一行
      await expect(page.getByTestId(`department-take-${old.id}`)).toBeDisabled();
      await page.getByTestId(`department-into-${old.id}`).selectOption({ label: real });
      await page.getByTestId(`department-take-${old.id}`).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('不能撤回');
      await page.getByTestId('department-old-confirm').click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId(`department-row-${old.id}`)).toContainText(real);
      await expect(page.getByTestId(`department-row-${old.id}`)).not.toContainText('不在组织架构里');
      await expect(page.getByTestId(`department-row-${fresh.id}`)).toHaveCount(0);
      expect((await all()).filter((d) => [real, wrong].includes(d.name))).toMatchObject([{ id: old.id, name: real, active: true }]);

      // 没用过的删掉；手机宽度也放得下
      await page.setViewportSize({ width: 360, height: 800 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await page.getByTestId(`department-drop-${spare.id}`).click();
      await page.getByTestId('department-old-confirm').click();
      await expect(page.getByTestId(`department-row-${spare.id}`)).toHaveCount(0);
      expect((await all()).some((d) => d.id === spare.id)).toBe(false);
    } finally {
      const org = (await getJson<Org>(page, '/api/oa/org')).departments.find((d) => d.name === real);
      if (org) await page.request.post(`/api/oa/org/departments/${org.key}/delete`, { data: { version: org.version } });
      // 收尾：没走完时剩下的旧部门删掉
      for (const d of (await all()).filter((x) => [wrong, extra, real].includes(x.name) && x.orgKey === null)) await page.request.post(`/api/inventory/departments/${d.id}/delete`, { data: {} });
    }
  });
});
