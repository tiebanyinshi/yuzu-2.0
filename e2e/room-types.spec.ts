// 空间台账新模版「房型台账」第一批（docs/SPACES.md 第 13 节）浏览器验收：下载的模版原样预览——头疗房 8 间、新房型、校验通过；
// 间数与标注对不上的文件定位到行、写明原因。只预览不写库，可重复执行。账号：店主 linlan，密码 yuzu2026（仅独立演示库）。
import { expect, test } from '@playwright/test';
import { passPortal } from './portal';

test.describe('空间台账：房型台账导入预览', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑一次');

  test('模版原样预览通过；间数对不上的报第几行、什么原因', async ({ page }) => {
    await page.goto('/login');
    await page.fill('#username', 'linlan');
    await page.fill('#password', 'yuzu2026');
    await page.getByRole('button', { name: '登录' }).click();
    await passPortal(page);
    await page.goto('/admin/spaces/import');
    const card = page.getByTestId('room-type-import');
    await expect(card).toContainText('房型台账导入');
    await expect(page.getByTestId('room-type-template')).toHaveAttribute('href', '/api/admin/spaces/room-types/template');
    await expect(page.getByTestId('room-type-export')).toHaveAttribute('href', '/api/admin/spaces/room-types/export');

    const tpl = await (await page.request.get('/api/admin/spaces/room-types/template')).body();
    await page.getByTestId('room-type-file').setInputFiles({ name: '空间台账导入模版.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: tpl });
    await page.getByTestId('room-type-preview').click();
    const result = page.getByTestId('room-type-result');
    await expect(result).toContainText('校验通过');
    const row = page.getByTestId('room-type-row-头疗房');
    await expect(row).toContainText('8 间');
    await expect(row).toContainText('区域 SPA · 板块 房态中心');
    await expect(row).toContainText('S310');
    await expect(row).toContainText('S318');
    await expect(row).toContainText('S314 不算');

    const csv = ['房型,总数,区域,房间备注', '错数房,8间,SPA,"单人间：S310—S311（2间）\n双人间：S312—S313（6间）"'].join('\r\n');
    await page.getByTestId('room-type-file').setInputFiles({ name: '错数.csv', mimeType: 'text/csv', buffer: Buffer.from(`﻿${csv}`, 'utf8') });
    await page.getByTestId('room-type-preview').click();
    await expect(page.getByTestId('room-type-issues')).toContainText('第 2 行');
    await expect(page.getByTestId('room-type-issues')).toContainText('解析出 2 间但标注 6 间');
  });
});

test.describe('空间台账：房型台账写入', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑一次');

  test('覆盖：新房型确认后建好、导入记录里有一条，后台能改它的大类与板块；更替：二次确认写明删几个房型几间、勾选以后才能确认（这里取消，不动演示库）', async ({ page }) => {
    const stamp = String(Date.now()).slice(-5);
    const name = `E2E房${stamp.slice(-3)}`;
    const a = `Q3${stamp}`;
    await page.goto('/login');
    await page.fill('#username', 'linlan');
    await page.fill('#password', 'yuzu2026');
    await page.getByRole('button', { name: '登录' }).click();
    await passPortal(page);
    await page.goto('/admin/spaces/import');
    const csv = ['房型,总数,收费参考,费用备注,区域,CRM模块,房间备注', `${name},1间,99/H,,SPA,房态中心,"单人间：${a}（1间）"`].join('\r\n');
    await page.getByTestId('room-type-file').setInputFiles({ name: `e2e-${stamp}.csv`, mimeType: 'text/csv', buffer: Buffer.from(`﻿${csv}`, 'utf8') });
    await page.getByTestId('room-type-preview').click();
    await expect(page.getByTestId(`room-type-row-${name}`)).toContainText('新');
    // 没确认新房型不能写
    await expect(page.getByTestId('room-type-apply')).toBeDisabled();

    // 以新表为准（表里没有的删掉；原名「只用导入的房型」「更替所有房型」，店主 2026-12-12 改成直接删）：二次确认的文字、会删几个，勾选才能确认；取消
    await page.getByTestId(`room-type-confirm-${name}`).getByText('该房型系统中不存在，是否确定创建？').click();
    await page.getByRole('radio', { name: '以新表为准（表里没有的删掉）' }).click();
    await expect(page.getByTestId('room-type-replace-summary')).toContainText('将删除现有全部');
    await expect(page.getByTestId('room-type-replace-removes')).toContainText(/表里没有、会删掉的：\d+ 个房型、\d+ 间/);
    await page.getByTestId('room-type-apply').click();
    const dialog = page.getByTestId('room-type-replace-dialog');
    await expect(dialog).toContainText(/将删除现有全部 \d+ 个房型 \/ \d+ 个房间，替换为导入的 1 个房型/);
    await expect(page.getByTestId('room-type-replace-confirm')).toBeDisabled();
    await page.getByRole('button', { name: '取消' }).click();

    // 覆盖：写入
    await page.getByRole('radio', { name: '覆盖房型（表里没有的不动）' }).click();
    await expect(page.getByTestId('room-type-overlay-summary')).toContainText('更新 0 / 新建 1 / 未变 0');
    await page.getByTestId('room-type-apply').click();
    await expect(page.getByText('更新 0 / 新建 1 / 未变 0').first()).toBeVisible();
    await expect(page.getByTestId('room-type-history')).toContainText(`e2e-${stamp}.csv`);
    const spaces = (await (await page.request.get('/api/admin/spaces')).json()) as { spaces: { code: string; active: boolean }[] };
    expect(spaces.spaces.find((s) => s.code === a)?.active).toBe(true);

    // 店主 2026-12-10：后台「房态房型」里改这个导入的房型（按房号直接管房间、没选业态）的大类与板块，能保存
    await page.goto('/admin/spaces/room-categories');
    await expect(page.getByTestId(`room-category-n-${name}`)).toHaveText('1 间');
    // 2026-12-10 起房态房型是左树右详情：先在树上点这个房型，「修改」在右边
    await page.getByTestId(`room-category-${name}`).click();
    await page.getByTestId(`room-category-edit-${name}`).click();
    const edit = page.getByTestId('room-category-dialog');
    await expect(edit).toContainText('这个房型按房号直接管 1 间');
    await edit.getByTestId('room-category-group').fill(`E2E大类${stamp.slice(-3)}`);
    await edit.getByTestId('room-category-dept-leisure').click();
    await page.getByTestId('room-category-save').click();
    await expect(edit).toHaveCount(0);
    await expect(page.getByTestId('room-category-section-leisure').getByTestId(`room-category-${name}`)).toBeVisible();
  });
});

test.describe('空间台账：房型台账新房型多选', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑一次');

  // 2026-12-08 店主：房型一多，滚到下面勾「确定创建」屏幕只剩底色（隐藏的勾选框以整页为准定位，获得焦点时整页外壳被滚走）；
  // 预览以后新房型要能多选、一键创建。只预览不写库，可重复执行。
  test('十几个新房型：最上面多选、全选 / 全不选；滚到下面逐行勾，页面外壳不被滚走', async ({ page }) => {
    const stamp = String(Date.now()).slice(-4);
    await page.goto('/login');
    await page.fill('#username', 'linlan');
    await page.fill('#password', 'yuzu2026');
    await page.getByRole('button', { name: '登录' }).click();
    await passPortal(page);
    await page.goto('/admin/spaces/import');
    const lines = ['房型,总数,收费参考,费用备注,区域,CRM模块,房间备注'];
    const names = Array.from({ length: 14 }, (_, i) => `多选房${stamp}${String.fromCharCode(65 + i)}`);
    names.forEach((n, i) => lines.push(`${n},1间,99/H,,SPA,房态中心,"单人间：Q3${stamp}${String(i).padStart(2, '0')}（1间）"`));
    await page.getByTestId('room-type-file').setInputFiles({ name: `multi-${stamp}.csv`, mimeType: 'text/csv', buffer: Buffer.from(`\ufeff${lines.join('\r\n')}`, 'utf8') });
    await page.getByTestId('room-type-preview').click();
    const picker = page.getByTestId('room-type-new-picker');
    await expect(picker).toContainText('新房型 14 个');
    await expect(page.getByTestId('room-type-apply')).toBeDisabled();

    await page.getByTestId('room-type-confirm-all').click();
    await expect(page.getByTestId('room-type-overlay-summary')).toContainText('更新 0 / 新建 14 / 未变 0');
    await expect(page.getByTestId('room-type-apply')).toContainText('新建 14 个');
    await page.getByTestId('room-type-confirm-none').click();
    await expect(page.getByTestId('room-type-overlay-summary')).toContainText('新建 0');
    await page.getByTestId(`room-type-pick-${names[0]}`).click();
    await page.getByTestId(`room-type-pick-${names[1]}`).click();
    await expect(page.getByTestId('room-type-overlay-summary')).toContainText('新建 2');
    await expect(page.getByTestId('room-type-apply')).toBeEnabled();

    // 滚到下面逐行勾：整页（html）不滚动，导航栏还在屏幕上，两处勾选同步
    const last = names[names.length - 1]!;
    await page.getByTestId(`room-type-confirm-${last}`).getByText('该房型系统中不存在，是否确定创建？').click();
    expect(await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0)).toBe(0);
    await expect(page.locator('header[data-surface="rail"]')).toBeInViewport();
    await expect(page.getByTestId('room-type-overlay-summary')).toContainText('新建 3');
    await expect(page.getByTestId(`room-type-pick-${last}`).locator('input')).toBeChecked();
  });
});

test.describe('空间台账：房型台账有问题的行', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑一次');

  // 2026-12-08 店主：预览里有一行有问题时整块「写入」不显示，勾了新房型找不到保存。现在写入一直在，写明为什么不能点；覆盖可以跳过有问题的行
  test('有问题的行：写入按钮在、写明原因；勾「跳过有问题的行」与新房型后写入，只建没问题的', async ({ page }) => {
    const stamp = String(Date.now()).slice(-4);
    const good = `好行房${stamp}`;
    const bad = `坏行房${stamp}`;
    await page.goto('/login');
    await page.fill('#username', 'linlan');
    await page.fill('#password', 'yuzu2026');
    await page.getByRole('button', { name: '登录' }).click();
    await passPortal(page);
    await page.goto('/admin/spaces/import');
    const csv = ['房型,总数,收费参考,费用备注,区域,CRM模块,房间备注', `${good},1间,,,SPA,房态中心,"单人间：Q3${stamp}1（1间）"`, `${bad},3间,,,SPA,房态中心,"单人间：Q3${stamp}2（1间）"`].join('\r\n');
    await page.getByTestId('room-type-file').setInputFiles({ name: `bad-${stamp}.csv`, mimeType: 'text/csv', buffer: Buffer.from(`﻿${csv}`, 'utf8') });
    await page.getByTestId('room-type-preview').click();
    await expect(page.getByTestId(`room-type-row-issues-${bad}`)).toContainText('总间数与房间明细不符');
    await expect(page.getByTestId(`room-type-confirm-${bad}`)).toHaveCount(0);

    const apply = page.getByTestId('room-type-apply');
    await expect(apply).toBeVisible();
    await expect(apply).toBeDisabled();
    await expect(page.getByTestId('room-type-why-not')).toContainText('跳过有问题的行');

    await page.getByTestId('room-type-skip-invalid').getByText('跳过有问题的 1 行').click();
    await expect(page.getByTestId('room-type-why-not')).toContainText('还没勾选要创建的新房型');
    await page.getByTestId(`room-type-pick-${good}`).click();
    await expect(page.getByTestId('room-type-why-not')).toHaveCount(0);
    await apply.click();
    await expect(page.getByText('更新 0 / 新建 1 / 未变 0').first()).toBeVisible();
    await expect(page.getByTestId('room-type-history')).toContainText(`bad-${stamp}.csv`);
    const spaces = (await (await page.request.get('/api/admin/spaces')).json()) as { spaces: { code: string; active: boolean }[] };
    expect(spaces.spaces.find((s) => s.code === `Q3${stamp}1`)?.active).toBe(true);
    expect(spaces.spaces.find((s) => s.code === `Q3${stamp}2`)).toBeUndefined();
  });
});

// 店主 2026-12-12（docs/CRM_ROOM_FLOW.md 第 46 节）：台账「停用的空间」多选删除——勾选、二次确认（勾上「页面上不能恢复」）以后不再列
test.describe('空间台账：停用的空间多选删除', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑一次');

  test('点「多选删除」勾上一间、确认删除以后停用列表与台账都不再有它', async ({ page }) => {
    const code = `Q4${String(Date.now()).slice(-5)}`;
    await page.goto('/login');
    await page.fill('#username', 'linlan');
    await page.fill('#password', 'yuzu2026');
    await page.getByRole('button', { name: '登录' }).click();
    await passPortal(page);
    // 一间合成的停用空间（建好再停用）
    type Ledger = { floors: { id: number; active: boolean }[]; spaces: { id: number; code: string; version: number; active: boolean }[] };
    const ledger = async () => (await (await page.request.get('/api/admin/spaces')).json()) as Ledger;
    const floorId = (await ledger()).floors.find((f) => f.active)!.id;
    expect((await page.request.post('/api/admin/spaces', { data: { code, floorId, businessType: 'SPA', displayName: code } })).status()).toBe(200);
    const made = (await ledger()).spaces.find((s) => s.code === code)!;
    const off = await page.request.put(`/api/admin/spaces/${made.id}`, { data: { floorId, businessType: 'SPA', displayName: code, active: false, version: made.version } });
    expect(off.status(), await off.text()).toBe(200);

    await page.goto('/admin/spaces');
    await page.getByTestId('spaces-inactive-toggle').click();
    await expect(page.getByTestId(`spaces-inactive-${code}`)).toBeVisible();
    await page.getByTestId('spaces-inactive-delete-pick').click();
    await expect(page.getByTestId('spaces-inactive-delete-delete')).toBeDisabled();
    await page.getByTestId(`spaces-inactive-delete-item-${code}`).check();
    await expect(page.getByTestId('spaces-inactive-delete-count')).toHaveText('已选 1 个');
    await page.getByTestId('spaces-inactive-delete-delete').click();
    await expect(page.getByTestId('spaces-inactive-delete-dialog')).toContainText(code);
    await expect(page.getByTestId('spaces-inactive-delete-confirm')).toBeDisabled();
    await page.getByTestId('spaces-inactive-delete-sure').click();
    await page.getByTestId('spaces-inactive-delete-confirm').click();
    await expect(page.getByText('删除了 1 个停用的空间')).toBeVisible();
    await expect(page.getByTestId(`spaces-inactive-${code}`)).toHaveCount(0);
    expect((await ledger()).spaces.find((s) => s.code === code)).toBeUndefined();
  });
});
