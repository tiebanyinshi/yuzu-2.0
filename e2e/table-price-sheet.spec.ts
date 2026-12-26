// 《台位与价格》导入导出（店主 2026-12-16 第 2 批 2g，FJ25、FJ49，docs/ROOM_BILLING_1215.md 第 2.2 节第 5 条、第 10 节）浏览器验收：
// 「房间 → 台位」列出每种台位与收费，有「导出《台位与价格》」与「导入」；导出那一份是 Excel；
// 在「导入导出」选一份《台位与价格》（一种新台位两台、不收台费，另一行收费写错），预览写出台数、要设成台位、收费不变、写错的那一行。
// 只预览不写库，可重复执行。账号：店主 linlan，密码 yuzu2026（仅独立演示库）。
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

test('《台位与价格》：台位页签导出、导入预览写出台数与收费，写错的收费报第几行', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '只预览不写库，只在门店电脑尺寸跑一次');
  await login(page);
  const s = String(Date.now()).slice(-5);
  const type = `E2E台${s.slice(-3)}`;

  await page.goto('/admin/rooms/tables');
  const card = page.getByTestId('table-prices');
  await expect(card).toContainText('按时长写「39/2H，加钟/19.9」');
  // 演示库不一定有台位：有的列表，没有的写怎么加
  await expect(card.getByTestId(/^table-prices-table(-empty)?$/)).toBeVisible();
  await expect(card.getByTestId('table-prices-export')).toHaveAttribute('href', '/api/admin/table-prices/sheet');
  const file = await page.request.get('/api/admin/table-prices/sheet');
  expect(file.status()).toBe(200);
  expect(file.headers()['content-type']).toContain('spreadsheetml');

  await card.getByTestId('table-prices-import').click();
  await expect(page).toHaveURL(/\/admin\/rooms\/import$/);
  await expect(page.getByTestId('table-price-sheet-export')).toHaveAttribute('href', '/api/admin/table-prices/sheet');
  const csv = ['台位类型,消费分区,台位号,收费方式,收费标准,收费项目,开台费', `${type},一楼,E${s}1—E${s}2,不收,,,`, `${type}B,一楼,F${s}1,按时长,39元两小时,,`].join('\r\n');
  await page.getByTestId('room-type-file').setInputFiles({ name: `e2e-tables-${s}.csv`, mimeType: 'text/csv', buffer: Buffer.from(`﻿${csv}`, 'utf8') });
  await page.getByTestId('room-type-preview').click();
  const preview = page.getByTestId('space-import-devices');
  await expect(preview).toContainText('《台位与价格》 · 2 台');
  await expect(page.getByTestId('space-import-device-types')).toContainText(`${type}2 台导入时设成台位`);
  await expect(page.getByTestId(`space-import-table-fee-${type}`)).toContainText('不收（不变）');
  await expect(page.getByTestId('space-import-devices-issues')).toContainText('第 3 行');
  await expect(page.getByTestId('space-import-devices-issues')).toContainText('收费标准「39元两小时」看不懂');
  await expect(page.getByTestId('space-import-devices-apply')).toContainText('导入 2 台（新建 2、更新 0）');
  await expect(page.getByTestId('space-import-devices-why-not')).toContainText('有问题的行');
});

// 价目表切换生效以后台位、排房没跟上的提示（店主 2026-12-26，docs/PRICE_CATALOG.md 第 18 节）：同步真失败由 tests/price-sync-status.test.ts 验，
// 这里只核对页面：哪几页亮、台位页只说台位的事、点「重新同步」把看到的几条都交上去、做成了提示就没了。接口在浏览器里替掉，不写库
test('没同步上的提示：后台「房间」与台位页都亮，重新同步以后消失', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '接口在浏览器里替掉，只在门店电脑尺寸跑一次');
  const at = new Date().toISOString();
  let failures = [
    { id: 'f-table', kind: 'leisure', source: '切换生效「合成价目表」', reason: '服务器出错', at, staffName: '林岚' },
    { id: 'f-rooms', kind: 'rooms', source: '切换生效「合成价目表」', reason: '服务器出错', at, staffName: '林岚' },
  ];
  const sent: unknown[] = [];
  await page.route('**/api/admin/price-catalog/sync-status', (r) => r.fulfill({ json: { failures } }));
  await page.route('**/api/admin/price-catalog/sync-status/retry', (r) => {
    sent.push(r.request().postDataJSON());
    failures = [];
    return r.fulfill({ json: { failures, done: 2, skipped: [] } });
  });
  await login(page);

  await page.goto('/crm/leisure');
  const notice = page.getByTestId('price-sync-notice');
  await expect(notice).toContainText('没同步上：台位计费没跟上价目表');
  await expect(notice).not.toContainText('按摩项目分类');

  await page.goto('/admin/rooms/items');
  await expect(notice).toContainText('有 2 样没同步上');
  await expect(notice).toContainText('林岚 切换生效「合成价目表」以后没做成，服务器出错');
  await notice.getByTestId('price-sync-retry').click();
  const dialog = page.getByRole('dialog', { name: '重新同步' });
  await expect(dialog).toContainText('手工改过的会被盖掉');
  await dialog.getByTestId('price-sync-confirm').click();
  await expect(notice).toHaveCount(0);
  expect(sent).toEqual([{ ids: ['f-table', 'f-rooms'] }]);
});
