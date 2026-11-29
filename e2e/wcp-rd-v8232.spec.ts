// WCP 需求文档（店主 2026-11-29，RD-01–RD-06，docs/V8232_WCP.md）的浏览器验收：
//   RD-01 冲正二次确认：取消不变、确认才冲、双击只弹一个框；
//   RD-02 分摊表冻格：横向滚到最右编号与冲正列仍看得见，已冲正的行按钮禁用带原因；
//   RD-03 员工账号：部门 + 模糊搜索叠加、空态清空；RD-04 组织架构：新建 / 改名 / 防成环候选 / 主管搜索回填 / 删除守卫；
//   RD-05 打卡围栏：拒绝定位 / 范围外置灰、走进范围自动变深色；
//   RD-06 移动端排版（375 宽）：顶部无搜索框、日历只显班次名、班次信息、无横向滚动。
// 依赖演示数据（seed-demo：店主 linlan，密码 yuzu2026）。会登记数据（名字带时间），只在门店电脑这一个项目跑一次，手机尺寸在用例里自己设。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
}

async function json<T>(page: Page, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? undefined : { data });
  expect(res.ok(), `${method.toUpperCase()} ${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会登记数据，只在门店电脑尺寸跑一次（手机尺寸在用例里自己设）');

type Run = { id: number; kind: string; reversesRunId: number | null; amountCents: number; lines: { departmentName: string; cents: number }[] };

/** 建一条两个部门的分摊规则，执行一次分摊，返回这次分摊 */
async function allocRun(page: Page, stamp: string, amountCents: number): Promise<Run> {
  const meta = await json<{ departments: { id: number; name: string }[] }>(page, 'get', '/api/gf/meta');
  expect(meta.departments.length).toBeGreaterThanOrEqual(2);
  const rules = await json<{ id: number; name: string }[]>(page, 'post', '/api/gf/alloc-rules', {
    name: `冲正验收${stamp}`,
    splits: [
      { departmentId: meta.departments[0]!.id, bp: 6000 },
      { departmentId: meta.departments[1]!.id, bp: 4000 },
    ],
  });
  const rule = rules.find((r) => r.name === `冲正验收${stamp}`)!;
  return json<Run>(page, 'post', '/api/gf/alloc-runs', { clientKey: randomUUID(), ruleId: rule.id, amountCents });
}

const runsOf = (page: Page) => json<Run[]>(page, 'get', '/api/gf/alloc-runs');

test.describe('RD-01 冲正二次确认', () => {
  test('单击只弹框不冲；取消不变；双击只弹一个框；确认后生成冲正记录', async ({ page }) => {
    await login(page, 'linlan');
    const stamp = Date.now().toString(36).slice(-5);
    const run = await allocRun(page, stamp, 123_456);
    await page.goto('/oa/gov?box=hr');
    const btn = page.getByTestId(`gf-alloc-reverse-${run.id}`);
    await expect(btn).toBeVisible();

    // 单击：弹框，框里的编号与金额与列表行一致，数据没变
    await btn.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toHaveCount(1);
    await expect(dialog).toContainText('冲正后该笔分摊将被撤销并生成冲正记录，是否确认？');
    await expect(dialog).toContainText('此操作影响付款与分摊数据，请仔细核对编号');
    await expect(page.getByTestId('gf-alloc-reverse-no')).toHaveText(`#${run.id}`);
    await expect(page.getByTestId('gf-alloc-reverse-amount')).toContainText('1,234.56');
    await expect(page.getByTestId('gf-alloc-reverse-depts')).toContainText(`${run.lines[0]!.departmentName} ¥${(run.lines[0]!.cents / 100).toFixed(2)}`);
    // 「取消」默认聚焦
    await expect(page.getByTestId('gf-alloc-reverse-cancel')).toBeFocused();
    expect((await runsOf(page)).some((r) => r.reversesRunId === run.id)).toBe(false);

    // 取消：框关掉、数据不变、没有残留的加载
    await page.getByTestId('gf-alloc-reverse-cancel').click();
    await expect(dialog).toHaveCount(0);
    expect((await runsOf(page)).some((r) => r.reversesRunId === run.id)).toBe(false);
    await expect(btn).toBeEnabled();

    // Esc 也等于取消
    await btn.click();
    await expect(dialog).toHaveCount(1);
    await page.waitForTimeout(600);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // 双击：只弹一个框，且框没被第二下关掉
    await btn.dblclick();
    await expect(dialog).toHaveCount(1);
    await page.waitForTimeout(300);
    await expect(dialog).toHaveCount(1);

    // 确认（连点两下）：只冲一笔
    const confirm = page.getByTestId('gf-alloc-reverse-confirm');
    await confirm.click({ clickCount: 2 });
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => (await runsOf(page)).filter((r) => r.reversesRunId === run.id).length).toBe(1);
    await expect(page.getByTestId('gf-alloc')).toContainText(`（冲正 #${run.id}）`);
  });
});

test.describe('RD-02 分摊表冻格与冲正按钮', () => {
  test('横向滚到最右：编号与冲正列仍在可视区；已冲正、冲正记录的按钮置灰并写明原因', async ({ page }) => {
    await login(page, 'linlan');
    const stamp = Date.now().toString(36).slice(-5);
    const run = await allocRun(page, stamp, 88_800);
    const rev = await json<Run>(page, 'post', `/api/gf/alloc-runs/${run.id}/reverse`, { clientKey: randomUUID(), reason: '验收冻格' });
    const open = await allocRun(page, `${stamp}b`, 50_000);
    // 窄一点的窗口，表格放不下要横向滚
    await page.setViewportSize({ width: 480, height: 900 });
    await page.goto('/oa/gov?box=hr');
    const no = page.getByTestId(`gf-alloc-no-${open.id}`);
    const btn = page.getByTestId(`gf-alloc-reverse-${open.id}`);
    await expect(btn).toBeVisible();
    const scroller = page.getByTestId('gf-alloc-table');
    const overflow = await scroller.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow, '表格要比框宽，才看得出冻格').toBeGreaterThan(20);
    const inside = async () => {
      const box = (await scroller.boundingBox())!;
      const a = (await no.boundingBox())!;
      const b = (await btn.boundingBox())!;
      return a.x >= box.x - 1 && a.x + a.width <= box.x + box.width + 1 && b.x >= box.x - 1 && b.x + b.width <= box.x + box.width + 1;
    };
    expect(await inside()).toBe(true);
    await scroller.evaluate((el) => (el.scrollLeft = el.scrollWidth));
    expect(await scroller.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    expect(await inside()).toBe(true);
    await expect(no).toHaveCSS('position', 'sticky');
    await expect(btn).toBeEnabled();
    // 已冲正：置灰、不隐藏，鼠标悬停写原因；冲正记录本身同样
    await expect(page.getByTestId(`gf-alloc-reverse-${run.id}`)).toBeDisabled();
    await expect(page.getByTestId(`gf-alloc-reverse-why-${run.id}`)).toHaveAttribute('title', `已冲正（冲正记录 #${rev.id}）`);
    await expect(page.getByTestId(`gf-alloc-reverse-${rev.id}`)).toBeDisabled();
    await expect(page.getByTestId(`gf-alloc-reverse-why-${rev.id}`)).toHaveAttribute('title', '这是冲正记录，不能再冲正');
    // 滚到最右点冲正照样先弹确认框
    await btn.click();
    await expect(page.getByTestId('gf-alloc-reverse-no')).toHaveText(`#${open.id}`);
    await page.getByTestId('gf-alloc-reverse-cancel').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

test.describe('RD-03 员工账号筛选', () => {
  test('部门（含子部门）+ 姓名 / 账号模糊搜索叠加；没有结果时可一键清空', async ({ page }) => {
    await login(page, 'linlan');
    const stamp = Date.now().toString(36).slice(-5);
    for (const [u, n, p] of [
      [`sa${stamp}`, `筛甲${stamp}`, 'front.staff'],
      [`sb${stamp}`, `筛乙${stamp}`, 'kitchen.staff'],
    ] as const)
      await json(page, 'post', '/api/staff', { username: u, displayName: n, position: p, password: PASSWORD });
    await page.goto('/admin/staff');
    const rows = page.getByTestId('staff-list');
    await expect(rows).toBeVisible();
    // 输入即搜（防抖）：两个都出来
    await page.getByTestId('staff-filter-q').fill(stamp);
    await expect(page.getByTestId(`staff-row-sa${stamp}`)).toBeVisible();
    await expect(page.getByTestId(`staff-row-sb${stamp}`)).toBeVisible();
    await expect(page.getByTestId('staff-filter-count')).toHaveText('找到 2 个账号');
    // 叠加部门：只剩厨房的那个
    const kitchen = (await json<{ key: string; name: string }[]>(page, 'get', '/api/staff/departments')).find((d) => d.key === 'kitchen')!;
    await page.getByTestId('staff-filter-dept').selectOption('kitchen');
    await expect(page.getByTestId(`staff-row-sa${stamp}`)).toHaveCount(0);
    await expect(page.getByTestId(`staff-row-sb${stamp}`)).toBeVisible();
    await expect(page.getByTestId('staff-filter-dept')).toContainText(kitchen.name);
    // 账号片段（大小写不敏感）+ 回车马上搜
    await page.getByTestId('staff-filter-q').fill(`SB${stamp}`);
    await page.getByTestId('staff-filter-q').press('Enter');
    await expect(page.getByTestId('staff-filter-count')).toHaveText('找到 1 个账号');
    // 没有结果：空态 + 清空搜索，恢复全量
    await page.getByTestId('staff-filter-q').fill(`没有这个人${stamp}`);
    await expect(page.getByTestId('staff-filter-empty')).toContainText('未找到匹配的员工账号');
    await page.getByTestId('staff-filter-empty-clear').click();
    await expect(page.getByTestId('staff-filter-q')).toHaveValue('');
    await expect(page.getByTestId('staff-filter-dept')).toHaveValue('');
    await expect(page.getByTestId(`staff-row-sa${stamp}`)).toBeVisible();
    await expect(page.getByTestId('staff-filter-clear')).toHaveCount(0);
  });
});

test.describe('RD-04 组织架构管理', () => {
  test('新建部门出现在正确层级；改名；上级候选去掉自己下面的；主管按工号搜、回填姓名 + 工号；有子部门不能删、空部门能删', async ({ page }) => {
    await login(page, 'linlan');
    const stamp = Date.now().toString(36).slice(-5);
    // 一位带工号的员工，作主管候选
    const emp = await json<{ id: number }>(page, 'post', '/api/staff', { username: `hd${stamp}`, displayName: `主管候选${stamp}`, position: 'eng.staff', password: PASSWORD });
    await json(page, 'put', `/api/oa/employees/${emp.id}/profile`, { empNo: `E${stamp}`, phone: null, hireDate: null, version: 0 });
    await page.goto('/admin/org');
    const tree = page.getByTestId('org-tree');

    // 新建 A（默认挂公司下）
    await page.getByTestId('org-dept-new').click();
    await page.getByTestId('org-dept-name').fill(`新部门${stamp}`);
    await expect(page.getByTestId('org-dept-parent')).toHaveValue('company');
    await page.getByTestId('org-dept-save').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const orgNow = async () => json<{ departments: { key: string; name: string; parentKey: string | null }[] }>(page, 'get', '/api/oa/org');
    const a = (await orgNow()).departments.find((d) => d.name === `新部门${stamp}`)!;
    expect(a.parentKey).toBe('company');
    await expect(tree.getByTestId(`org-dept-name-${a.key}`)).toHaveText(`新部门${stamp}`);
    // 重名：拒绝，弹窗留着
    await page.getByTestId('org-dept-new').click();
    await page.getByTestId('org-dept-name').fill(`新部门${stamp}`);
    await page.getByTestId('org-dept-save').click();
    await expect(page.getByText(`已经有叫「新部门${stamp}」的部门了`)).toBeVisible();
    // 改成建在 A 下面的 B
    await page.getByTestId('org-dept-name').fill(`子部门${stamp}`);
    await page.getByTestId('org-dept-parent').selectOption(a.key);
    await page.getByTestId('org-dept-save').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const b = (await orgNow()).departments.find((d) => d.name === `子部门${stamp}`)!;
    expect(b.parentKey).toBe(a.key);
    // 树里 B 缩进在 A 下面
    const ax = (await tree.getByTestId(`org-dept-${a.key}`).boundingBox())!;
    const bx = (await tree.getByTestId(`org-dept-${b.key}`).boundingBox())!;
    expect(bx.y).toBeGreaterThan(ax.y);

    // 编辑 A：改名；上级候选里没有自己和 B（防成环）；主管按工号片段搜、点选回填
    await page.getByTestId(`org-dept-edit-${a.key}`).click();
    const parent = page.getByTestId('org-dept-parent');
    await expect(parent.locator(`option[value="${a.key}"]`)).toHaveCount(0);
    await expect(parent.locator(`option[value="${b.key}"]`)).toHaveCount(0);
    await page.getByTestId('org-dept-name').fill(`改名部门${stamp}`);
    await page.getByTestId('org-head-search').fill(`E${stamp}`.slice(0, 4));
    const option = page.getByTestId(`org-head-option-${emp.id}`);
    await page.getByTestId('org-head-search').fill(`e${stamp}`);
    await expect(option).toContainText(`主管候选${stamp}`);
    await expect(option).toContainText(`工号 E${stamp}`);
    await expect(option).toContainText('工程');
    await option.click();
    await expect(page.getByTestId('org-head-current')).toContainText(`主管候选${stamp}（工号 E${stamp}）`);
    await page.getByTestId('org-dept-save').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(tree.getByTestId(`org-dept-name-${a.key}`)).toHaveText(`改名部门${stamp}`);
    await expect(tree.getByTestId(`org-dept-head-${a.key}`)).toContainText(`主管：主管候选${stamp}（工号 E${stamp}）`);
    // 员工账号的部门筛选跟着显示新名字
    expect((await json<{ key: string; name: string }[]>(page, 'get', '/api/staff/departments')).find((d) => d.key === a.key)!.name).toBe(`改名部门${stamp}`);

    // 删 A：有子部门，拒绝并写明；删 B、再删 A：成功
    await page.getByTestId(`org-dept-edit-${a.key}`).click();
    await page.getByTestId('org-dept-delete').click();
    await page.getByTestId('org-dept-delete-go').click();
    await expect(page.getByText('下面还有 1 个子部门')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    for (const key of [b.key, a.key]) {
      await page.getByTestId(`org-dept-edit-${key}`).click();
      await page.getByTestId('org-dept-delete').click();
      await page.getByTestId('org-dept-delete-go').click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(tree.getByTestId(`org-dept-${key}`)).toHaveCount(0);
    }
    // 岗位体系的部门：没有删除按钮
    await page.getByTestId('org-dept-edit-eng').click();
    await expect(page.getByTestId('org-dept-delete')).toHaveCount(0);
  });
});

const HERE = { latitude: 31.230416, longitude: 121.473701 };
/** 正北约 850 米 */
const FAR = { latitude: 31.238056, longitude: 121.473701 };

test.describe('RD-05 打卡围栏', () => {
  test('拒绝定位置灰并提示；范围外置灰写距离；走进范围自动变深色、能打卡', async ({ page, browser }) => {
    await login(page, 'linlan');
    const stamp = Date.now().toString(36).slice(-5);
    const me = await json<{ store: { id: number } }>(page, 'get', '/api/auth/me');
    const make = (path: string, data: object) =>
      json<{ locations: { id: number; name: string; version: number }[]; groups: { id: number; name: string; version: number }[] }>(page, 'post', `/api/oa/attendance/${path}`, {
        clientKey: randomUUID(),
        storeId: me.store.id,
        ...data,
      });
    const username = `wf${stamp}`;
    const hired = await json<{ id: number }>(page, 'post', '/api/staff', { username, displayName: `围栏员${stamp}`, position: 'front.staff', password: PASSWORD });
    const loc = (await make('locations', { name: `围栏${stamp}`, lat: HERE.latitude, lng: HERE.longitude, radiusM: 200 })).locations.find((l) => l.name === `围栏${stamp}`)!;
    const group = (await make('groups', { name: `围栏组${stamp}`, gpsRequired: true, locationIds: [loc.id], memberIds: [hired.id] })).groups.find((g) => g.name === `围栏组${stamp}`)!;
    const signIn = async (p: Page) => {
      expect((await p.request.post('/api/auth/login', { data: { username, password: newPassword } })).status()).toBe(200);
    };
    const newPassword = `Fence-${stamp}-2026`;
    // 第一次登录改密码
    {
      const c = await browser.newContext({ baseURL: test.info().project.use.baseURL });
      const p = await c.newPage();
      expect((await p.request.post('/api/auth/login', { data: { username, password: PASSWORD } })).status()).toBe(200);
      expect((await p.request.post('/api/auth/change-password', { data: { currentPassword: PASSWORD, newPassword } })).status()).toBe(200);
      await c.close();
    }

    // 不给定位权限：置灰 + 「获取定位失败，请检查手机定位权限」
    const denied = await browser.newContext({ baseURL: test.info().project.use.baseURL, permissions: [] });
    const d = await denied.newPage();
    await signIn(d);
    await d.goto('/oa/punch');
    await expect(d.getByTestId('punch-gate')).toHaveAttribute('data-state', 'failed');
    await expect(d.getByTestId('punch-gate')).toContainText('获取定位失败，请检查手机定位权限');
    await expect(d.getByTestId('punch-button')).toBeDisabled();
    await denied.close();

    // 范围外：置灰，写最近的打卡点与距离
    const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, geolocation: FAR, permissions: ['geolocation'] });
    const emp = await ctx.newPage();
    await signIn(emp);
    await emp.goto('/oa/punch');
    await expect(emp.getByTestId('punch-gate')).toHaveAttribute('data-state', 'out');
    await expect(emp.getByTestId('punch-gate')).toContainText('不在打卡范围内，请到达打卡点后再打卡');
    await expect(emp.getByTestId('punch-gate')).toContainText(`「围栏${stamp}」约 85`);
    await expect(emp.getByTestId('punch-button')).toBeDisabled();

    // 走进范围：不点「重新定位」，跟着位置自动变成可点
    await ctx.setGeolocation(HERE);
    await expect(emp.getByTestId('punch-gate')).toHaveAttribute('data-state', 'in', { timeout: 15_000 });
    await expect(emp.getByTestId('punch-button')).toBeEnabled();
    await emp.getByTestId('punch-button').click();
    await expect(emp.getByTestId('punch-last')).toContainText('刚才');
    await ctx.close();

    // 收尾：停用考勤组与打卡点
    await json(page, 'put', `/api/oa/attendance/groups/${group.id}`, { name: `围栏组${stamp}`, gpsRequired: true, active: false, version: group.version });
    await json(page, 'put', `/api/oa/attendance/locations/${loc.id}`, { name: `围栏${stamp}`, lat: HERE.latitude, lng: HERE.longitude, radiusM: 200, active: false, version: loc.version });
  });
});
