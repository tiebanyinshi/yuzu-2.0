// 《房间与房价》导入导出（店主 2026-12-15 第 2 批 2f，FJ25，docs/ROOM_BILLING_1215.md 第 7 节、第 10 节）浏览器验收：
// 「房型与房价」顶上的价格总览有「导出《房间与房价》」与「导入」；导出那一份表头是十一列；
// 在「导入导出」选一份《房间与房价》（一个新房型、一间新房），预览写出种类、大类、板块与房费，勾上新房型写入，
// 回到价格总览这个房型按导入的收费列出来。做完把房间、房型停用。账号：店主 linlan，密码 yuzu2026（仅独立演示库）。
import { expect, test, type Page } from '@playwright/test';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import { loginToMain as login } from './portal';

async function call<T>(page: Page, method: 'get' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? undefined : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

test('《房间与房价》：价格总览导出、导入一个新房型，预览写出种类与房费，写入后按导入的收费列出', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会建一个房型、一间房（做完停用），只在门店电脑尺寸跑一次');
  await login(page, 'linlan');
  const s = String(Date.now()).slice(-5);
  const name = `E2E足浴${s.slice(-3)}`;
  const code = `Q3${s}`;
  try {
    await page.goto('/admin/rooms');
    const overview = page.getByTestId('room-price-overview');
    await expect(overview.getByTestId('room-price-export')).toHaveAttribute('href', '/api/admin/room-categories/price-sheet');
    const file = await page.request.get('/api/admin/room-categories/price-sheet');
    expect(file.status()).toBe(200);
    expect(file.headers()['content-type']).toContain('spreadsheetml');

    await overview.getByTestId('room-price-import').click();
    await expect(page).toHaveURL(/\/admin\/rooms\/import$/);
    await expect(page.getByTestId('room-price-sheet-export')).toBeVisible();
    const csv = ['房型,大类,板块,种类,房间号,几人间,收费方式,收费标准,套餐,能挂开瓶费,备注', `${name},E2E足浴区,康美养生,技师服务房,${code},双人间,按小时,88/1H/2H起开,699/12H,,E2E验收`].join('\r\n');
    await page.getByTestId('room-type-file').setInputFiles({ name: `e2e-prices-${s}.csv`, mimeType: 'text/csv', buffer: Buffer.from(`﻿${csv}`, 'utf8') });
    await page.getByTestId('room-type-preview').click();
    await expect(page.getByTestId(`room-type-row-kind-${name}`)).toHaveText('技师服务房 · 大类 E2E足浴区 · 康美养生');
    await expect(page.getByTestId(`room-type-row-fee-${name}`)).toHaveText('房费 按小时 ¥88，起开 2 小时；12 小时 ¥699 满额转');
    await page.getByTestId(`room-type-confirm-${name}`).getByText('该房型系统中不存在，是否确定创建？').click();
    await expect(page.getByTestId('room-type-overlay-summary')).toContainText('新建 1');
    await page.getByTestId('room-type-apply').click();
    await expect(page.getByTestId('room-type-history')).toContainText(`e2e-prices-${s}.csv`);

    await page.goto('/admin/rooms');
    const row = page.getByTestId(`room-price-row-${name}`);
    await expect(row).toContainText('技师服务房');
    await expect(row).toContainText('¥88');
    await expect(row).toContainText(code);
  } finally {
    const ledger = await call<SpaceLedger>(page, 'get', '/api/admin/spaces');
    for (const sp of ledger.spaces.filter((x) => x.code === code && x.active)) {
      await call(page, 'put', `/api/admin/spaces/${sp.id}`, {
        floorId: sp.floorId,
        zoneId: sp.zoneId,
        businessType: sp.businessType,
        capacity: sp.capacity,
        areaCentiM2: sp.areaCentiM2,
        displayName: sp.displayName,
        nameEn: sp.nameEn,
        sellable: sp.sellable,
        sourceLabel: sp.sourceLabel,
        note: sp.note,
        active: false,
        version: sp.version,
      });
    }
    const c = (await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories')).categories.find((x) => x.name === name && x.active);
    if (c) await call(page, 'put', `/api/admin/room-categories/${c.id}`, { name: c.name, source: c.source, businessTypes: c.businessTypes, sortOrder: c.sortOrder, active: false, version: c.version });
  }
});
