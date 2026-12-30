// 「房间 → 房型与房价」的价格总览与「改收费」（店主 2026-12-15 第 2 批，docs/ROOM_BILLING_1215.md 第 3.2、3.3 节）浏览器验收：
// 自己建一个开房计时房的房型（自编业态，没有房间），总览里先是红字「未定价」；点「改收费」按小时 ¥68、起开 2 小时、加一档 12 小时 ¥699 勾满额转，
// 存好总览照运营表的写法；再从房型树的房型详情改成「只卖套餐」两档（填的先后反着），树上与总览一起变；填得不对存不了。
// 「试算房费」（第 3 批 3a）照新算法算：按小时、满额转、只卖套餐超时升档。做完把房型停用。
// 账号：店主 linlan，密码 yuzu2026（仅独立演示库）。
import { expect, test, type Page } from '@playwright/test';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import { loginToMain as login } from './portal';

async function call<T>(page: Page, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? undefined : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

test('价格总览：未定价标红；改收费按小时、只卖套餐，总览与房型树一起变', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会建一个房型（做完停用），只在门店电脑尺寸跑一次');
  await login(page, 'linlan');
  const s = String(Date.now()).slice(-5);
  const name = `E2E计时房${s}`;
  const made = await call<RoomCategoriesAdmin>(page, 'post', '/api/admin/room-categories', {
    name,
    source: 'party',
    businessTypes: [`计时${s}`],
    sortOrder: 9200,
    groupName: '',
    department: 'leisure',
  });
  const id = made.categories.find((c) => c.name === name)!.id;
  try {
    await page.goto('/admin/rooms/types');
    const overview = page.getByTestId('room-price-overview');
    const fee = overview.getByTestId(`room-price-fee-${name}`);
    await expect(fee).toHaveText('未定价');
    await expect(fee).toHaveClass(/text-clay/);
    await expect(overview.getByTestId('room-price-unpriced')).toContainText(name);

    // 按小时：开房计时房默认就是按小时、起开 2 小时
    await overview.getByTestId(`room-price-edit-${name}`).click();
    const dlg = page.getByTestId('fee-plan-dialog');
    await expect(dlg.getByRole('radio', { name: '按小时' })).toHaveAttribute('aria-checked', 'true');
    await expect(dlg.getByTestId('fee-plan-min-hours')).toHaveValue('2');
    await dlg.getByTestId('fee-plan-hour-price').fill('68');
    await dlg.getByTestId('fee-plan-package-add').click();
    await dlg.getByTestId('fee-plan-package-hours-0').fill('12');
    await dlg.getByTestId('fee-plan-package-price-0').fill('699');
    await dlg.getByText('满额自动转：', { exact: false }).click();
    await page.getByTestId('fee-plan-save').click();
    await expect(dlg).toHaveCount(0);
    await expect(fee).toHaveText('按小时 ¥68，起开 2 小时；12 小时 ¥699 满额转');
    await expect(overview.getByTestId(`room-price-row-${name}`)).toContainText('每次问');
    await expect(overview.getByTestId('room-price-unpriced')).not.toContainText(name);

    // 试算房费（第 3 批 3a）：整点后 10 分钟内不加收、过了按下一整小时；按小时累计到套餐价转套餐
    await overview.getByTestId('room-price-try').click();
    const tryDlg = page.getByTestId('fee-try-dialog');
    await tryDlg.getByTestId('fee-try-category').selectOption({ label: name });
    await expect(tryDlg.getByTestId('fee-try-text')).toHaveText('4 小时 ¥272');
    await tryDlg.getByTestId('fee-try-minutes').fill('10');
    await expect(tryDlg.getByTestId('fee-try-text')).toHaveText('3 小时 ¥204');
    await tryDlg.getByTestId('fee-try-hours').fill('11');
    await expect(tryDlg.getByTestId('fee-try-amount')).toHaveText('¥699');
    await expect(tryDlg.getByTestId('fee-try-text')).toHaveText('12 小时套餐 ¥699');
    await tryDlg.getByTestId('fee-try-minutes').fill('75');
    await expect(tryDlg.getByTestId('fee-try-problem')).toHaveText('用时填整数：几小时、几分（0–59）');
    await page.getByTestId('fee-try-close').click();
    await expect(tryDlg).toHaveCount(0);

    // 从房型树改：只卖套餐，两档填的先后反着；套餐越长越便宜存不了
    await page.getByTestId('room-tree-search').fill(name);
    await page.getByTestId(`room-category-${name}`).click();
    const detail = page.getByTestId('room-tree-detail');
    await expect(detail.getByTestId(`room-category-fee-text-${name}`)).toHaveText('按小时 ¥68，起开 2 小时；12 小时 ¥699 满额转');
    await detail.getByTestId(`room-category-fee-${name}`).click();
    await dlg.getByRole('radio', { name: '只卖套餐' }).click();
    await expect(dlg.getByTestId('fee-plan-grace')).toHaveValue('10');
    await dlg.getByTestId('fee-plan-package-add').click();
    await dlg.getByTestId('fee-plan-package-hours-1').fill('6');
    await dlg.getByTestId('fee-plan-package-price-1').fill('999');
    await expect(page.getByTestId('fee-plan-problem')).toHaveText('12 小时的套餐要比 6 小时的贵');
    await expect(page.getByTestId('fee-plan-save')).toBeDisabled();
    await dlg.getByTestId('fee-plan-package-price-0').fill('1599');
    await expect(page.getByTestId('fee-plan-problem')).toHaveCount(0);
    await page.getByTestId('fee-plan-save').click();
    await expect(dlg).toHaveCount(0);
    await expect(detail.getByTestId(`room-category-fee-text-${name}`)).toHaveText('只卖套餐：6 小时 ¥999 / 12 小时 ¥1,599');
    await expect(fee).toHaveText('只卖套餐：6 小时 ¥999 / 12 小时 ¥1,599');
    const plan = (await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories')).feePlans.find((p) => p.categoryId === id);
    expect(plan).toMatchObject({
      mode: 'package',
      hourPrice: null,
      minHours: 0,
      autoPackage: false,
      graceMinutes: 10,
      version: 2,
      packages: [
        { hours: 6, price: 99900 },
        { hours: 12, price: 159900 },
      ],
    });

    // 只卖套餐试算：选 6 小时档用了 7 小时，升 12 小时档
    await overview.getByTestId('room-price-try').click();
    await tryDlg.getByTestId('fee-try-category').selectOption({ label: name });
    await tryDlg.getByTestId('fee-try-choice').selectOption({ label: '6 小时档 ¥999' });
    await tryDlg.getByTestId('fee-try-hours').fill('7');
    await tryDlg.getByTestId('fee-try-minutes').fill('0');
    await expect(tryDlg.getByTestId('fee-try-text')).toHaveText('12 小时档 ¥1,599');
    await tryDlg.getByTestId('fee-try-hours').fill('6');
    await tryDlg.getByTestId('fee-try-minutes').fill('10');
    await expect(tryDlg.getByTestId('fee-try-text')).toHaveText('6 小时档 ¥999');
  } finally {
    const c = (await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories')).categories.find((x) => x.id === id);
    if (c) await call(page, 'put', `/api/admin/room-categories/${id}`, { name: c.name, source: c.source, businessTypes: c.businessTypes, sortOrder: c.sortOrder, active: false, version: c.version });
  }
});
