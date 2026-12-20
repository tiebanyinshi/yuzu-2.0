// 「房间 → 导入导出」浏览器验收（docs/SPACES.md 第 13、14 节，第 4 批 FJ25 起房型与房间只从《房间与房价》导）：
// 《房间与房价》原样预览——头疗房 8 间、校验通过；间数与标注对不上的文件定位到行、写明原因；
// 不再收的旧模版（《娱乐设备》4a，《房间列表》、八列的房型台账 4b）选了的写明改导哪一张、给个导出按钮；
// 《桌台列表》不在这里导、指去「餐饮 → 桌台」（TZ16，两种写入方式的用例在 e2e/dining-table-import.spec.ts）。
// 写入的几条（新房型确认、以新表为准的二次确认、新房型多选、跳过有问题的行）各建合成房型，可重复执行。账号：店主 linlan，密码 yuzu2026（仅独立演示库）。
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

const login = async (page: Page) => {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await page.goto('/admin/rooms/import');
};
const choose = (page: Page, name: string, text: string) => page.getByTestId('room-type-file').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(`﻿${text}`, 'utf8') });

test.describe('房间导入：预览', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑一次');

  test('《房间与房价》原样预览通过；间数对不上的报第几行、什么原因', async ({ page }) => {
    await login(page);
    const card = page.getByTestId('room-type-import');
    await expect(card).toContainText('导入房间、台位');
    // 第 4 批（FJ25）：「下载模版」「导出现有房型」去掉，导出《房间与房价》改了再导
    await expect(page.getByTestId('room-type-template')).toHaveCount(0);
    await expect(page.getByTestId('room-type-export')).toHaveCount(0);
    await expect(page.getByTestId('space-template-devices')).toHaveCount(0);
    await expect(page.getByTestId('room-price-sheet-export')).toHaveAttribute('href', '/api/admin/room-categories/price-sheet');

    const sheet = ['房型,大类,板块,种类,房间号,几人间,收费方式,收费标准,套餐,能挂开瓶费,备注', '头疗房,,,,"单人间：S310—S311（2间）\n双人间：S312—S318（6间）",,,,,,'].join('\r\n');
    await choose(page, '房间与房价.csv', sheet);
    await page.getByTestId('room-type-preview').click();
    const result = page.getByTestId('room-type-result');
    await expect(result).toContainText('校验通过');
    const row = page.getByTestId('room-type-row-头疗房');
    await expect(row).toContainText('8 间');
    await expect(page.getByTestId('room-type-row-kind-头疗房')).toBeVisible();
    await expect(row).toContainText('S310');
    await expect(row).toContainText('S318');
    await expect(row).toContainText('S314 不算');

    const csv = ['房型,房间号', '错数房,"单人间：S310—S311（2间）\n双人间：S312—S313（6间）"'].join('\r\n');
    await choose(page, '错数.csv', csv);
    await page.getByTestId('room-type-preview').click();
    await expect(page.getByTestId('room-type-issues')).toContainText('第 2 行');
    await expect(page.getByTestId('room-type-issues')).toContainText('解析出 2 间但标注 6 间');
  });

  test('不再收的旧模版：写明改导哪一张、给导出它的按钮（店主 2026-12-15 FJ25；只预览不写）', async ({ page }) => {
    await login(page);
    // 拦的缺陷：《娱乐设备》《房间列表》、八列的房型台账不收了，页面只报一句错、不说去哪导
    const devices = ['填写须知：请勿修改表格结构', '设备号,设备名称,mac地址,英文名,设备类型,设备分组,位置号,消费分区,设备描述,设备品牌,型号', ',,,,e2e合成电玩,,E2E01,三楼,,,'].join('\r\n');
    const roomList = ['填写须知：请勿修改表格结构', '房号,房间类型,消费分区,可容纳人数,房间名称,英文名,房间描述', `Q${String(Date.now()).slice(-4)},e2e合成茶室,一楼,4,,,`].join('\r\n');
    const ledger = ['房型,总数,收费参考,费用备注,区域,CRM模块,房间备注,其他备注', '头疗房,8间,399/2H起开,,SPA,房态中心,"单人间：S310—S311（2间）\n双人间：S312—S318（6间）",'].join('\r\n');
    for (const [file, text, msg, href] of [
      ['娱乐设备.csv', devices, '《娱乐设备》不再收', '/api/admin/table-prices/sheet'],
      ['房间列表.csv', roomList, '《房间列表》已整合到「房间 → 价格表 → 导入房间列表」', '/admin/rooms?import=room-list'],
      ['房型台账.csv', ledger, '《房型台账》不再收', '/api/admin/room-categories/price-sheet'],
    ] as const) {
      await choose(page, file, text);
      await page.getByTestId('room-type-preview').click();
      await expect(page.getByTestId('space-import-retired')).toContainText(msg);
      await expect(page.getByTestId('space-import-retired-go')).toHaveAttribute('href', href);
      await expect(page.getByTestId('room-type-result')).toHaveCount(0);
    }
  });

  test('《桌台列表》不在这里导：预览写明去「餐饮 → 桌台」、给链接（店主 2026-12-13 第三次，TZ16；不写）', async ({ page }) => {
    await login(page);
    await expect(page.getByTestId('space-import-tables-link')).toHaveAttribute('href', '/admin/dining/tables');
    const csv = ['填写须知：请勿修改表格结构', '桌台号,桌台类型,消费分区,标准用餐人数,桌台名称,英文名,桌台描述', 'N2E0001,散台,,4,,,'].join('\r\n');
    await choose(page, '桌台列表.csv', csv);
    await page.getByTestId('room-type-preview').click();
    await expect(page.getByTestId('space-import-tables-elsewhere')).toContainText('餐饮 → 桌台');
    await expect(page.getByTestId('room-type-result')).toHaveCount(0);
    await page.getByTestId('space-import-tables-go').click();
    await expect(page).toHaveURL(/\/admin\/dining\/tables$/);
    await expect(page.getByTestId('dining-table-import')).toBeVisible();
  });
});

test.describe('房间导入：写入', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑一次');

  test('覆盖：新房型确认后建好、导入记录里有一条，后台能改它的大类与板块；以新表为准：二次确认写明删几个房型几间、勾选以后才能确认（这里取消，不动演示库）', async ({ page }) => {
    const stamp = String(Date.now()).slice(-5);
    // 房型名带「按摩」：新房间的业态照房型名推（按摩，技师服务房）
    const name = `E2E按摩${stamp.slice(-3)}`;
    const a = `Q3${stamp}`;
    await login(page);
    const csv = ['房型,房间号,几人间', `${name},${a},单人间`].join('\r\n');
    await choose(page, `e2e-${stamp}.csv`, csv);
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
    await page.goto('/admin/rooms');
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

test.describe('房间导入：新房型多选', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑一次');

  // 2026-12-08 店主：房型一多，滚到下面勾「确定创建」屏幕只剩底色（隐藏的勾选框以整页为准定位，获得焦点时整页外壳被滚走）；
  // 预览以后新房型要能多选、一键创建。只预览不写库，可重复执行。
  test('十几个新房型：最上面多选、全选 / 全不选；滚到下面逐行勾，页面外壳不被滚走', async ({ page }) => {
    const stamp = String(Date.now()).slice(-4);
    await login(page);
    const lines = ['房型,房间号,几人间'];
    const names = Array.from({ length: 14 }, (_, i) => `多选按摩${stamp}${String.fromCharCode(65 + i)}`);
    names.forEach((n, i) => lines.push(`${n},Q3${stamp}${String(i).padStart(2, '0')},单人间`));
    await choose(page, `multi-${stamp}.csv`, lines.join('\r\n'));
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

test.describe('房间导入：有问题的行', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑一次');

  // 2026-12-08 店主：预览里有一行有问题时整块「写入」不显示，勾了新房型找不到保存。现在写入一直在，写明为什么不能点；覆盖可以跳过有问题的行
  test('有问题的行：写入按钮在、写明原因；勾「跳过有问题的行」与新房型后写入，只建没问题的', async ({ page }) => {
    const stamp = String(Date.now()).slice(-4);
    const good = `好行按摩${stamp}`;
    const bad = `坏行按摩${stamp}`;
    await login(page);
    const csv = ['房型,房间号,几人间', `${good},Q3${stamp}1,单人间`, `${bad},Q3${stamp}2,一个半`].join('\r\n');
    await choose(page, `bad-${stamp}.csv`, csv);
    await page.getByTestId('room-type-preview').click();
    await expect(page.getByTestId(`room-type-row-issues-${bad}`)).toContainText('几人间「一个半」看不懂');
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

  test('停用的空间在台账默认隐藏，不再展示停用列表（后台 API 仍支持删除）', async ({ page }) => {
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

    await page.goto('/admin/rooms');
    await expect(page.getByTestId('spaces-inactive-toggle')).toHaveCount(0);
    await expect(page.getByTestId(`spaces-inactive-${code}`)).toHaveCount(0);
    // 清理：通过 API 删除合成停用空间
    const del = await page.request.post('/api/admin/spaces/delete', { data: { spaces: [{ id: made.id, version: made.version + 1 }] } });
    expect(del.ok()).toBe(true);
    expect((await ledger()).spaces.find((s) => s.code === code)).toBeUndefined();
  });
});
