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
