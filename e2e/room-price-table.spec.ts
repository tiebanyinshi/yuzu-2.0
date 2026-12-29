// 「房间 → 价格表」（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 3 节，5d-2）浏览器验收：
// 新建一个房间类型（自编名字），页面上加一行按小时（起开 188/2 小时、之后 88、封顶 799/12 小时），表上照店里的写法显示；
// 改房号先预览再确认（新建两间、放在演示库的第一层）；点房号开单间设置改显示名，房号旁带小点；
// 试算 3 小时 15 分收 ¥364；改一行再从改动记录改回去；在「改」里删这一行（确认框列出一起停用的两间，店主 2026-12-18）。做完删掉房间类型。
// 5d-5：导出的第二张「单间设置」改了再导回，预览列出改了哪些（只预览，1920、1280）。
// 房费没照价格表收的房顶上列出来（2026-12-26，第 4.7 节）：「新房费计价」没开时技师房在列，打开以后不在。
// 账号：店主 linlan，密码 yuzu2026（仅独立演示库）。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { RoomPriceTableView } from '../src/shared/room-groups';
import type { SpaceLedger } from '../src/shared/spaces';
import { passPortal } from './portal';
import { dropPriceRow, makePriceRow, priceTag, setNewRoomFee } from './price-room';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { buildWorkbook } from '../src/server/lib/xlsx';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

async function call<T>(page: Page, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? undefined : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

test('价格表：加一行、改房号、单间设置、试算、改动记录改回去', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会建一个房间类型（做完删掉），只在门店电脑尺寸跑一次');
  await login(page);
  const s = String(Date.now()).slice(-4);
  const group = `E2E组${s}`;
  const row = `E2E包房${s}`;
  const codes = [`Q${s}1`, `Q${s}2`];
  const ledger = await call<SpaceLedger>(page, 'get', '/api/admin/spaces');
  const floor = ledger.floors.find((f) => f.active)!;
  await page.goto('/admin/rooms/types');
  const card = page.getByTestId('room-price-table-card');
  await expect(card).toBeVisible();

  // 新建房间类型
  await card.getByTestId('rpt-group-new').click();
  const gd = page.getByTestId('rpt-group-dialog');
  await gd.getByTestId('rpt-group-name').fill(group);
  await gd.getByTestId('rpt-group-biz').fill(`包${s}`);
  await page.getByTestId('rpt-group-save').click();
  await expect(gd).toHaveCount(0);
  const section = card.getByTestId(`rpt-group-${group}`);
  await expect(section).toBeVisible();

  let categoryId = 0;
  try {
    // 加一行：按小时
    await section.getByTestId(`rpt-row-new-${group}`).click();
    const rd = page.getByTestId('rpt-row-dialog');
    await rd.getByTestId('rpt-row-name').fill(row);
    await rd.getByTestId('rpt-row-capacity').fill('4');
    await rd.getByRole('radio', { name: '按小时', exact: true }).click();
    await rd.getByTestId('rpt-plan-startPrice').fill('188');
    await rd.getByTestId('rpt-plan-startHours').fill('2');
    await rd.getByTestId('rpt-plan-hourPrice').fill('88');
    await rd.getByTestId('rpt-plan-capPrice').fill('799');
    await rd.getByTestId('rpt-plan-capHours').fill('12');
    await rd.getByTestId('rpt-row-more-toggle').click();
    await expect(rd.getByTestId('rpt-revenue')).toBeVisible();
    await expect(rd.getByText(/开房时问不问计费|做按摩开的房免房费|超人数拦住/)).toHaveCount(0);
    await page.getByTestId('rpt-row-save').click();
    await expect(rd).toHaveCount(0);
    const tr = section.getByTestId(`rpt-row-${row}`);
    await expect(tr).toContainText('按小时');
    await expect(tr).toContainText('188/2小时');
    await expect(tr).toContainText('799/12H');
    await expect(tr).toContainText('待补充');
    categoryId = (await call<RoomPriceTableView>(page, 'get', '/api/admin/room-price-table')).groups.flatMap((g) => g.rows).find((r) => r.name === row)!.categoryId;

    // 改房号：这一行还没有房，先选楼层；先看会改什么，再确认
    await tr.getByTestId(`rpt-cell-${row}`).click();
    const cd = page.getByTestId('rpt-cell-dialog');
    await cd.getByTestId('rpt-cell-rooms').fill(codes.join('、'));
    await cd.getByTestId('rpt-cell-floor').selectOption(String(floor.id));
    await page.getByTestId('rpt-cell-preview-save').click();
    await expect(cd.getByTestId('rpt-cell-plan')).toContainText(`新建：${codes.join('、')}`);
    await page.getByTestId('rpt-cell-save').click();
    await expect(cd).toHaveCount(0);
    await expect(tr.getByTestId(`rpt-room-${codes[0]}`)).toBeVisible();

    // 单间设置：改显示名，房号旁带小点
    await tr.getByTestId(`rpt-room-${codes[0]}`).click();
    const sd = page.getByTestId('rpt-space-dialog');
    await sd.getByTestId('rpt-space-name').fill(`大包${s}`);
    await page.getByTestId('rpt-space-save').click();
    await expect(sd).toHaveCount(0);
    await expect(tr.getByTestId(`rpt-room-${codes[0]}`)).toContainText(`大包${s}`);
    await expect(tr.getByTestId(`rpt-room-${codes[0]}`).getByLabel('跟这一行不一样')).toBeVisible();

    // 试算：3 小时 15 分 = 起开 188 + 之后 2 小时 176 = 364
    await card.getByTestId('rpt-try').click();
    const td = page.getByTestId('rpt-try-dialog');
    await td.getByTestId('rpt-try-row').selectOption(String(categoryId));
    await td.getByTestId('rpt-try-start').fill('2026-12-16T14:00');
    await td.getByTestId('rpt-try-end').fill('2026-12-16T17:15');
    await expect(td.getByTestId('rpt-try-amount')).toHaveText('¥364.00');
    await page.keyboard.press('Escape');
    await expect(td).toHaveCount(0);

    // 改人数，再从这一行的改动记录改回去
    await tr.getByTestId(`rpt-edit-${row}`).click();
    await page.getByTestId('rpt-row-capacity').fill('6');
    await page.getByTestId('rpt-row-save').click();
    await expect(page.getByTestId('rpt-row-dialog')).toHaveCount(0);
    await expect(tr.locator('td').nth(2)).toHaveText('6');
    await tr.getByTestId(`rpt-history-${row}`).click();
    const hd = page.getByTestId('rpt-changes-dialog');
    const top = hd.locator('li[data-testid^="rpt-change-"]').first();
    await expect(top).toContainText('人数');
    // 改回去以后列表最上面多一条「改回去」：按编号盯住原来那一条
    const last = hd.getByTestId((await top.getAttribute('data-testid'))!);
    await last.getByRole('button', { name: '改回去' }).click();
    await expect(last).toContainText('已改回', { timeout: 10_000 });
    await page.keyboard.press('Escape');
    await expect(tr.locator('td').nth(2)).toHaveText('4');

    // 删这一行：「改」里点「删这一行」，确认框列出一起停用的两间；确认以后这一行与两间都不在价格表上
    await tr.getByTestId(`rpt-edit-${row}`).click();
    await page.getByTestId('rpt-row-delete').click();
    await expect(page.getByTestId('rpt-row-dialog')).toHaveCount(0);
    const dd = page.getByTestId('rpt-row-delete-dialog');
    await expect(dd.getByTestId('rpt-row-delete-plan')).toContainText(`房号一起停用：${codes.join('、')}`);
    await expect(page.getByTestId('rpt-row-delete-problem')).toHaveCount(0);
    await page.getByTestId('rpt-row-delete-confirm').click();
    await expect(dd).toHaveCount(0);
    await expect(tr).toHaveCount(0);
    await expect(section).toContainText('这一组还没有房型');
    const after = await call<RoomPriceTableView>(page, 'get', '/api/admin/room-price-table');
    expect(after.groups.flatMap((g) => g.rows).some((r) => r.categoryId === categoryId)).toBe(false);
  } finally {
    // 收拾（上面没走到删这一行时）：停用这两间与这一行，删掉房间类型
    const t = await call<RoomPriceTableView>(page, 'get', '/api/admin/room-price-table');
    const r = t.groups.flatMap((g) => g.rows).find((x) => x.name === row);
    if (r) {
      if (r.rooms.length) {
        const p = await call<{ version: number; disable: string[] }>(page, 'post', `/api/admin/room-price-table/rows/${r.categoryId}/rooms/preview`, { rooms: '' });
        await call(page, 'put', `/api/admin/room-price-table/rows/${r.categoryId}/rooms`, { rooms: '', version: p.version, expect: { create: [], restore: [], move: [], disable: p.disable } });
      }
      const fresh = (await call<RoomPriceTableView>(page, 'get', '/api/admin/room-price-table')).groups.flatMap((g) => g.rows).find((x) => x.name === row)!;
      await call(page, 'put', `/api/admin/room-categories/${r.categoryId}`, { name: row, source: fresh.source, businessTypes: [], sortOrder: 9999, active: false, version: fresh.version });
      const cats = await call<{ categories: { id: number; version: number }[] }>(page, 'get', '/api/admin/room-categories');
      const c = cats.categories.find((x) => x.id === r.categoryId);
      if (c) await call(page, 'post', '/api/admin/room-categories/delete', { categories: [{ id: c.id, version: c.version }] });
    }
    const g = (await call<RoomPriceTableView>(page, 'get', '/api/admin/room-price-table')).groups.find((x) => x.name === group);
    if (g) await call(page, 'post', `/api/admin/room-price-table/groups/${g.id}/delete`, { version: g.version });
  }
});

test('价格表导入：只预览（以表为准会停用演示库里的房，不在这里真导）；中文房号给建议编号、斯诺克标黄', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '只读的预览，门店电脑尺寸跑一次');
  await login(page);
  await page.goto('/admin/rooms/types');
  const card = page.getByTestId('room-price-table-card');
  await card.getByTestId('rpt-import').click();
  const dlg = page.getByTestId('rpt-import-dialog');
  const csv = [
    '房间价格表',
    '房间类型,房间名称,可入住人数,房间数量,起开价,超时每小时/其他时段,过夜/封顶,备注,房号',
    '台球,台球,1,2,29/1小时,29,,,台球01、台球02',
    '斯诺克,斯诺克,1,1,19/1小时,59.9,,,SNK01',
  ].join('\n');
  await dlg.getByTestId('rpt-import-file').setInputFiles({ name: '房间价格.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
  await expect(dlg.getByTestId('rpt-import-summary')).toBeVisible({ timeout: 20_000 });
  await expect(dlg.getByTestId('rpt-named-台球01')).toHaveValue('TQ01');
  await expect(dlg.getByTestId('rpt-import-warns')).toContainText('写反');
  // 演示库里别的房表里没有：以表为准会停用（列出来）
  await expect(dlg.getByTestId('rpt-import-disabled')).toBeVisible();
  // 编号是建议填上的，要重新预览才算确认
  await expect(page.getByTestId('rpt-import-repreview')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);
});

// 店主 2026-12-18「上传如果有问题要流程里解决，而不是跳出流程」：有问题的格子在框里改、重新预览；上一次没收到结果的在框里作废；
// 「确认导入」灰着时按钮旁边写还差什么；选过的文件框清空（改完表再选同一个文件也重新读）。只预览不导（理由同上）
test('价格表导入：有问题的格子在框里改；上一次没收到结果的在框里处理；按钮旁写还差什么', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '只读的预览（作废的是一笔从没发出去的编号），门店电脑尺寸跑一次');
  await login(page);
  // 一笔没收到结果的价格表导入（编号从没发到服务器）
  const stale = randomUUID();
  await page.evaluate(
    (key) =>
      localStorage.setItem(
        'yuzu.erpPending.v1',
        JSON.stringify([
          {
            key,
            type: 'space_import',
            url: '/api/admin/room-price-table/import',
            body: {},
            summary: '房间价格表 · 以表为准 · 旧的一份.csv',
            staffName: 'E2E',
            createdAt: new Date().toISOString(),
            uncertain: true,
          },
        ]),
      ),
    stale,
  );
  await page.goto('/admin/rooms/types');
  await page.getByTestId('room-price-table-card').getByTestId('rpt-import').click();
  const dlg = page.getByTestId('rpt-import-dialog');
  const reason = page.getByTestId('rpt-import-blocked-reason');
  await expect(dlg.getByTestId('rpt-import-pending')).toContainText('旧的一份.csv');
  await expect(reason).toContainText('上一次导入还没收到结果');

  const header = '房间类型,房间名称,可入住人数,房间数量,起开价,超时每小时/其他时段,过夜/封顶,备注,房号';
  const bad = ['房间价格表', header, '斯诺克,斯诺克,1,1,19/1小时,59.9,,,'].join('\n');
  const file = dlg.getByTestId('rpt-import-file');
  await file.setInputFiles({ name: '房间价格.csv', mimeType: 'text/csv', buffer: Buffer.from(bad, 'utf8') });
  await expect(file).toHaveValue('');
  const row = dlg.getByTestId('rpt-fix-row-3');
  await expect(row).toContainText('房号没填');

  // 在框里作废那一笔，提示换成这一份还差什么
  await dlg.getByTestId('erp-pending-abandon').click();
  await dlg.getByTestId('erp-pending-abandon-confirm').click();
  await expect(dlg.getByTestId('rpt-import-pending')).toHaveCount(0);
  await expect(reason).toContainText('在「在这里改」里改');

  // 框里填上房号 → 重新预览 → 这一行没问题了（不点确认导入：以表为准会停用演示库里的房）
  await row.getByTestId('rpt-fix-3-房号').fill('SNK01');
  await expect(reason).toContainText('重新预览');
  await page.getByTestId('rpt-import-repreview').click();
  await expect(row).toContainText('这一行没问题了');
  await expect(row.getByTestId('rpt-fix-3-房号')).toHaveValue('SNK01');
  await expect(dlg.getByTestId('rpt-import-blocked')).not.toContainText('房号没填');
  await expect(reason).not.toContainText('在「在这里改」里改');

  // 「这一行照文件」：回到文件里的样子，要重新预览
  await row.getByTestId('rpt-fix-reset-3').click();
  await expect(page.getByTestId('rpt-import-repreview')).toBeVisible();

  // 改好的表再选一次：重新读，框里改的清掉
  const good = ['房间价格表', header, '斯诺克,斯诺克,1,1,19/1小时,59.9,,,SNK01'].join('\n');
  await file.setInputFiles({ name: '房间价格.csv', mimeType: 'text/csv', buffer: Buffer.from(good, 'utf8') });
  await expect(dlg.getByTestId('rpt-import-summary')).toBeVisible({ timeout: 20_000 });
  await expect(dlg.getByTestId('rpt-fix-row-3')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);
});

// 5d-5（JG51）：导出的工作簿第二张「单间设置」改一间的几人间再导回，预览多一块「单间设置改了哪些」。只预览不导（理由同上）；
// 1920、1280 两个宽度都走一遍（弹窗不溢出、这一块看得到）
test('价格表导入：第二张「单间设置」改了的在预览里列出来（1920、1280）', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会建一个房间类型（做完删掉），门店电脑这一组里换两个宽度跑');
  await login(page);
  const s = String(Date.now()).slice(-4);
  const group = `E2E单间${s}`;
  const row = `E2E单间房${s}`;
  const roomCode = `U${s}1`;
  const floor = (await call<SpaceLedger>(page, 'get', '/api/admin/spaces')).floors.find((f) => f.active)!;
  const g0 = await call<{ id: number }>(page, 'post', '/api/admin/room-price-table/groups', {
    name: group,
    department: 'kangmei',
    dispatchTechnician: false,
    businessType: `单${s}`,
    boardTab: '',
    productCategoryCode: '',
  });
  try {
    const r0 = await call<{ id: number }>(page, 'post', '/api/admin/room-price-table/rows', {
      groupId: g0.id,
      name: row,
      capacity: 2,
      remark: '',
      plan: { mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800 },
    });
    const pv = await call<{ version: number; create: string[] }>(page, 'post', `/api/admin/room-price-table/rows/${r0.id}/rooms/preview`, { rooms: roomCode, floorId: floor.id });
    await call(page, 'put', `/api/admin/room-price-table/rows/${r0.id}/rooms`, {
      rooms: roomCode,
      floorId: floor.id,
      version: pv.version,
      expect: { create: pv.create, restore: [], move: [], disable: [] },
    });

    const res = await page.request.get('/api/admin/room-price-table/export');
    expect(res.ok()).toBe(true);
    const book = readXlsx(await res.body());
    const grid = (name: string) => {
      const ws = book.sheets.find((x) => x.name === name)!;
      const width = Math.max(...[...ws.rows.values()].map((r) => Math.max(...r.keys()) + 1));
      return [...ws.rows.keys()].sort((a, b) => a - b).map((r) => Array.from({ length: width }, (_, c) => ws.rows.get(r)!.get(c)?.value ?? ''));
    };
    const settings = grid('单间设置');
    const cap = settings[0]!.indexOf('几人间');
    expect(settings.find((r) => r[0] === roomCode)?.[cap]).toBe('2');
    const file = buildWorkbook([
      { name: '房间价格表', widths: [], rows: grid('房间价格表').map((r) => ({ cells: r })) },
      { name: '单间设置', widths: [], rows: settings.map((r) => ({ cells: r[0] === roomCode ? r.map((v, c) => (c === cap ? '3' : v)) : r })) },
    ]);
    for (const width of [1920, 1280]) {
      await page.setViewportSize({ width, height: width === 1920 ? 1080 : 720 });
      await page.goto('/admin/rooms/types');
      await page.getByTestId('room-price-table-card').getByTestId('rpt-import').click();
      const dlg = page.getByTestId('rpt-import-dialog');
      await dlg.getByTestId('rpt-import-file').setInputFiles({ name: '房间价格.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: file });
      await expect(dlg.getByTestId('rpt-import-summary')).toBeVisible({ timeout: 20_000 });
      const block = dlg.getByTestId('rpt-import-settings');
      await block.scrollIntoViewIfNeeded();
      await expect(block).toContainText(`${roomCode} · 几人间`);
      await expect(block).toContainText('→ 3');
      const box = await dlg.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      await page.keyboard.press('Escape');
      await expect(dlg).toHaveCount(0);
    }

    // JG55（店主 2026-12-18）：单间设置的问题单列、在框里改——区域从台账里选（楼层跟着那一层），第一张表里没有的房选「这一行不导」
    // 演示库里不一定有区域：这里建一个（做完停用）
    const zoneName = `E2E区${s}`;
    const ledger = await call<SpaceLedger>(page, 'post', '/api/admin/spaces/zones', { name: zoneName, nameEn: '', note: '', sortOrder: 0, floorId: floor.id });
    const zone = ledger.zones.find((z) => z.name === zoneName)!;
    const zoneFloor = floor;
    const zoneCol = settings[0]!.indexOf('区域');
    const myRow = settings.findIndex((r) => r[0] === roomCode) + 1;
    const ghostRow = settings.length + 1;
    const bad = buildWorkbook([
      { name: '房间价格表', widths: [], rows: grid('房间价格表').map((r) => ({ cells: r })) },
      {
        name: '单间设置',
        widths: [],
        rows: [
          ...settings.map((r) => ({ cells: r[0] === roomCode ? r.map((v, c) => (c === zoneCol ? `E2E没有的区${s}` : v)) : r })),
          { cells: settings[0]!.map((h) => (h === '房号' ? `Z${s}9` : h === '几人间' ? '2' : '')) },
        ],
      },
    ]);
    await page.goto('/admin/rooms/types');
    await page.getByTestId('room-price-table-card').getByTestId('rpt-import').click();
    const dlg = page.getByTestId('rpt-import-dialog');
    await dlg.getByTestId('rpt-import-file').setInputFiles({ name: '房间价格.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: bad });
    const sfix = dlg.getByTestId('rpt-import-settings-fix');
    await expect(sfix).toBeVisible({ timeout: 20_000 });
    const mine = sfix.getByTestId(`rpt-sfix-row-${myRow}`);
    await expect(mine).toContainText(`区域「E2E没有的区${s}」`);
    await expect(sfix.getByTestId(`rpt-sfix-row-${ghostRow}`)).toContainText('不在第一张表的房号里');
    // 不挂到第一张表同号的行上：第一张表本身没问题，「在这里改」那一块不出现（原来挂着第二张表的这两行）
    await expect(dlg.getByTestId('rpt-import-fix')).toHaveCount(0);
    await expect(page.getByTestId('rpt-import-blocked-reason')).toContainText('「单间设置」的问题在「单间设置 · 在这里改」里改');
    // 区域从台账里选：楼层跟着写成那一层
    await mine.getByTestId(`rpt-sfix-${myRow}-区域`).selectOption(`${zoneFloor.name}\u0001${zone.name}`);
    await expect(mine.getByTestId(`rpt-sfix-${myRow}-楼层`)).toHaveValue(zoneFloor.name);
    await sfix.getByTestId(`rpt-sfix-skip-${ghostRow}`).click();
    await expect(sfix.getByTestId(`rpt-sfix-row-${ghostRow}`)).toContainText('这一行不导');
    await page.getByTestId('rpt-import-repreview').click();
    await expect(mine).toContainText('这一行没问题了', { timeout: 20_000 });
    await expect(sfix.getByTestId(`rpt-sfix-row-${ghostRow}`)).toContainText('这一行不导');
    await expect(page.getByTestId('rpt-import-blocked-reason')).not.toContainText('单间设置');
    await page.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);
  } finally {
    // 收拾：停用这一节建的区域
    const z = (await call<SpaceLedger>(page, 'get', '/api/admin/spaces')).zones.find((x) => x.name === `E2E区${s}`);
    if (z) await call(page, 'put', `/api/admin/spaces/zones/${z.id}`, { name: z.name, nameEn: z.nameEn, note: z.note, sortOrder: z.sortOrder, active: false, version: z.version });
    // 收拾：停用这间与这一行，删掉房间类型（只预览没导，库里照旧）
    const t = await call<RoomPriceTableView>(page, 'get', '/api/admin/room-price-table');
    const r = t.groups.flatMap((g) => g.rows).find((x) => x.name === row);
    if (r) {
      if (r.rooms.length) {
        const p = await call<{ version: number; disable: string[] }>(page, 'post', `/api/admin/room-price-table/rows/${r.categoryId}/rooms/preview`, { rooms: '' });
        await call(page, 'put', `/api/admin/room-price-table/rows/${r.categoryId}/rooms`, { rooms: '', version: p.version, expect: { create: [], restore: [], move: [], disable: p.disable } });
      }
      const fresh = (await call<RoomPriceTableView>(page, 'get', '/api/admin/room-price-table')).groups.flatMap((g) => g.rows).find((x) => x.name === row)!;
      await call(page, 'put', `/api/admin/room-categories/${r.categoryId}`, { name: row, source: fresh.source, businessTypes: [], sortOrder: 9999, active: false, version: fresh.version });
      const cats = await call<{ categories: { id: number; version: number }[] }>(page, 'get', '/api/admin/room-categories');
      const c = cats.categories.find((x) => x.id === r.categoryId);
      if (c) await call(page, 'post', '/api/admin/room-categories/delete', { categories: [{ id: c.id, version: c.version }] });
    }
    const g = (await call<RoomPriceTableView>(page, 'get', '/api/admin/room-price-table')).groups.find((x) => x.name === group);
    if (g) await call(page, 'post', `/api/admin/room-price-table/groups/${g.id}/delete`, { version: g.version });
  }
});

test('价格表：定了价、房费还没照价格表收的技师房顶上列出来，打开「新房费计价」以后没有', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会建一个房间类型、开关「新房费计价」（做完改回），只在门店电脑尺寸跑一次');
  await login(page);
  const s = priceTag();
  const def = { group: `E2E旧价${s}`, row: `E2E踩背房${s}`, businessType: '踩背', room: `V${s}1`, plan: { mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800 } as const };
  const ctx = page.request;
  try {
    await setNewRoomFee(ctx, false);
    await makePriceRow(ctx, def);
    await page.goto('/admin/rooms/types');
    const notice = page.getByTestId('rpt-legacy');
    await expect(notice).toContainText('的房费没照价格表收');
    await notice.getByTestId('rpt-legacy-open').click();
    const mine = page.getByRole('dialog', { name: '房费没照价格表收的房' }).getByRole('row').filter({ hasText: def.row });
    await expect(mine).toContainText(def.room);
    await expect(mine).toContainText('在「房间 → 规则」打开「新房费计价」');
    await page.keyboard.press('Escape');

    await setNewRoomFee(ctx, true);
    await page.reload();
    await expect(page.getByTestId(`rpt-row-${def.row}`)).toBeVisible();
    // 演示库里别的房可能还在列；这一间不在了
    const scan = await call<{ rows: { code: string }[] }>(page, 'get', '/api/admin/room-price-table/legacy-fallback');
    expect(scan.rows.map((r) => r.code)).not.toContain(def.room);
  } finally {
    await setNewRoomFee(ctx, false);
    await dropPriceRow(ctx, def.group);
  }
});
