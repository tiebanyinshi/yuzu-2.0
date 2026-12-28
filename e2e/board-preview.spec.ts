import { expect, test } from '@playwright/test';
import { buildXlsx } from '../src/server/lib/xlsx';
import { DEMO_PASSWORD } from './dining-setup';
test('董事会预检使用合成 Excel，换表清除旧结果，窄屏不溢出', async ({ page }) => {
  const login = await page.request.post('/api/auth/login', { data: { username: 'linlan', password: DEMO_PASSWORD } });
  expect(login.ok()).toBe(true);
  await page.goto('/admin/dashboard/data-center');
  const date = page.getByLabel('营业日期', { exact: true });
  await expect(date).toBeVisible();
  const day = await date.inputValue();
  const file = page.getByLabel('项目收入明细表', { exact: true });
  const upload = (buffer: Buffer) => file.setInputFiles({ name: '合成数据.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer });
  const run = page.getByRole('button', { name: '开始预检' });
  await upload(
    buildXlsx({
      name: '明细',
      columns: ['营业日期', '订单号', '手牌号', '项目名称', '销售金额', '优惠金额', '销售收入'].map((header) => ({ header })),
      rows: [
        [day, 'TEST', '001', '项目甲', 42, 2, 40],
        [day, 'TEST', '002', '项目乙', 0, 0, 0],
      ],
    }),
  );
  await run.click();
  await expect(page.getByTestId('board-visits')).toContainText('2');
  await expect(page.getByTestId('board-orders')).toContainText('1');
  await expect(page.getByTestId('board-revenue')).toContainText('40');
  await expect(page.getByText('原表缺少门店信息', { exact: false })).toBeVisible();
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(page.getByTestId('board-revenue')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await upload(Buffer.from('bad'));
  await expect(page.getByTestId('board-revenue')).toHaveCount(0);
  await run.click();
  await expect(page.getByText(/无法读取工作簿/)).toBeVisible();
  await page.getByRole('button', { name: '清除', exact: true }).click();
  await expect(run).toBeDisabled();
});

test('数据管理中心去掉复核二审：预检后一步直接发布，本人可撤下与回退', async ({ page }) => {
  expect((await page.request.post('/api/auth/login', { data: { username: 'linlan', password: DEMO_PASSWORD } })).ok()).toBe(true);
  await page.goto('/admin/dashboard/data-center');
  // 没有历史待复核时，不展示「待复核」页签
  await expect(page.getByRole('button', { name: '版本记录' })).toBeVisible();
  await expect(page.getByRole('button', { name: /待复核/ })).toHaveCount(0);

  const day = '2025-02-02';
  const amount = 200 + (Math.floor(Date.now() / 1000) % 7000);
  await page.getByLabel('营业日期', { exact: true }).fill(day);
  await page.getByLabel('项目收入明细表', { exact: true }).setInputFiles({
    name: '直发合成数据.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: buildXlsx({
      name: '明细',
      columns: ['营业日期', '订单号', '手牌号', '项目名称', '销售金额', '优惠金额', '销售收入'].map((header) => ({ header })),
      rows: [[day, 'DIRECT01', '001', '项目甲', amount, 0, amount]],
    }),
  });
  await page.getByRole('button', { name: '开始预检' }).click();
  await expect(page.getByText('直接发布到董事会看板')).toBeVisible();
  // 不再要求二次手填收入、人次、订单数
  await expect(page.getByLabel('核对收入（元）')).toHaveCount(0);
  await page.getByLabel('日结凭据编号或核对依据').fill('E2E外部日结凭据');
  await page.getByLabel('核对意见或原因').fill('一步直接发布验证');
  await page.getByText(/确认对董事发布/).click();
  await page.getByRole('button', { name: '确认发布' }).click();

  // 发布后自动跳到「版本记录」并立即生效，仍不出现「待复核」页签
  await expect(page.getByText(`${day} · 当前发布 V`)).toBeVisible();
  await expect(page.getByText(/送审人不能发布自己的报表/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /待复核/ })).toHaveCount(0);

  // 撤下本次测试发布，保持演示库干净
  await page.getByRole('button', { name: '撤下', exact: true }).click();
  await page.getByLabel('核对意见或原因').fill('测试后撤下');
  await page.getByText(/撤下此日数据/).click();
  await page.getByRole('button', { name: '确认撤下' }).click();
  await expect(page.getByText(`${day} · 尚未发布`)).toBeVisible();
  // 本人发布的旧版本可点击「回退到此版」且不要求手填三项数字
  const restoreBtn = page.getByRole('button', { name: '回退到此版' }).first();
  await expect(restoreBtn).toBeVisible();
  await restoreBtn.click();
  await expect(page.getByLabel('核对收入（元）')).toHaveCount(0);
  await page.getByLabel('核对意见或原因').fill('本人直接回退验证');
  await page.getByText(/用所选历史版生成新的发布记录/).click();
  await page.getByRole('button', { name: '确认回退' }).click();
  await expect(page.getByText(`${day} · 当前发布 V`)).toBeVisible();
  // 再次撤下恢复干净状态
  await page.getByRole('button', { name: '撤下', exact: true }).click();
  await page.getByLabel('核对意见或原因').fill('验证结束撤下');
  await page.getByText(/撤下此日数据/).click();
  await page.getByRole('button', { name: '确认撤下' }).click();
  await expect(page.getByText(`${day} · 尚未发布`)).toBeVisible();
});

test('董事会电脑、手机查看已发布区间，缺期提示并可展开版本', async ({ page }) => {
  expect((await page.request.post('/api/auth/login', { data: { username: 'linlan', password: DEMO_PASSWORD } })).ok()).toBe(true);
  await page.route(/\/api\/erp\/revenue\/board\?storeId=\d+$/, (route) => {
    const storeId = Number(new URL(route.request().url()).searchParams.get('storeId'));
    return route.fulfill({
      json: {
        storeId,
        months: [],
        days: [{ version: 8, businessDate: '2026-02-02', publishedAt: '2026-02-03T01:00:00Z', orders: 10, visits: 20, revenue: 1200000, sales: 1220000, discount: 20000, categories: null }],
      },
    });
  });
  await page.goto('/admin/dashboard/board');
  const board = page.getByTestId('directors-board');
  await expect(board.getByText(/有 1 天未发布/)).toBeVisible();
  await board.getByText(/逐日明细/).click();
  await expect(board.getByText(/2026-02-02 · V8/)).toBeVisible();
  await page.setViewportSize({ width: 360, height: 800 });
  await board.getByRole('button', { name: '最近一天' }).click();
  await expect(board.getByText(/有 1 天未发布/)).toHaveCount(0);
  await board.getByRole('button', { name: '上月', exact: true }).click();
  await expect(board.getByText('所选期间暂无发布数据')).toBeVisible();
  await board.getByRole('button', { name: '自选' }).click();
  await expect(board.getByLabel('开始日期')).toBeVisible();
  expect(await board.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
});
