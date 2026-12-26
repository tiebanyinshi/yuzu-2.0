// 「价目与套餐 → 按摩项目分类」（店主 2026-12-18，docs/ITEM_ROOM_GROUPS.md）浏览器验收：
// 自己建一个编造分类的要技师项目，加一个项目分类、把项目归进去，「房间 → 项目与房间」里这一行列出来、点开看得到这个项目；
// 改名以后那张表跟着改名；把项目改回「不归类」（这一步模拟回复丢了：页面说「结果待确认」并重新读回），删掉项目分类。做完项目停用。
// 「不在价目表里的 → 停用」另一条：读和停用两个接口用合成数据接住，只看页面、不写库。
// 账号：店主 linlan，密码 yuzu2026（仅独立演示库）。
import { expect, test, type Page } from '@playwright/test';
import type { ItemRoomGroupsAdmin } from '../src/shared/item-room-groups';
import type { Catalog } from '../src/shared/types';
import { passPortal } from './portal';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

test('按摩项目分类：加分类、项目归进去、项目与房间跟着列、改名、改回不归类、删掉', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会改项目分类（做完还原），只在门店电脑尺寸跑一次');
  await login(page);
  const s = String(Date.now()).slice(-5);
  const cat = `E2E原类${s}`;
  const group = `E2E分类${s}`;
  const renamed = `E2E改名${s}`;
  const name = `E2E按摩${s}`;
  const res = await page.request.post('/api/items', { data: { name, category: cat, durationMinutes: 60, technicianRequired: true, price: 9900 } });
  expect(res.ok(), await res.text()).toBe(true);
  const itemId = ((await res.json()) as Catalog).items.find((i) => i.name === name)!.id;
  try {
    await page.goto('/admin/catalog/groups');
    const pane = page.getByTestId('item-groups');
    await expect(pane).toBeVisible();
    await expect(page.getByTestId('subnav-groups')).toHaveAttribute('aria-current', 'page');

    // 加项目分类：回车提交，列表里出现
    await page.getByTestId('item-group-name').fill(group);
    await page.getByTestId('item-group-name').press('Enter');
    await expect(page.getByTestId(`item-group-${group}`)).toContainText('还没有项目');
    await expect(page.getByTestId('item-group-name')).toHaveValue('');

    // 项目归进去：搜出来、在下拉里选
    await page.getByTestId('item-groups-search').fill(name);
    const row = page.getByTestId(`item-groups-row-${name}`);
    await expect(row).toContainText(`原来的分类：${cat}`);
    await expect(row).toContainText('没归类');
    await row.getByTestId(`item-groups-select-${name}`).selectOption({ label: group });
    await expect(page.getByTestId(`item-group-${group}`)).toContainText('1 个项目');
    await expect(row).not.toContainText('没归类');

    // 「项目与房间」：这一行按项目分类列出来，点开看得到项目；原来的分类那一行没有了
    await page.goto('/admin/rooms/items');
    const card = page.getByTestId('room-item-matrix');
    await expect(card).toBeVisible();
    await expect(card).toContainText('价目与套餐 → 按摩项目分类');
    await expect(card.getByTestId(`rim-expand-${group}`)).toContainText('1 个');
    await expect(card.getByTestId(`rim-row-${cat}`)).toHaveCount(0);
    await card.getByTestId(`rim-expand-${group}`).click();
    await expect(card.getByTestId(`rim-item-${name}`)).toBeVisible();

    // 改名：那张表跟着改
    await page.goto('/admin/catalog/groups');
    await page.getByTestId(`item-group-edit-${group}`).click();
    await page.getByTestId('item-group-edit-name').fill(renamed);
    await page.getByTestId('item-group-save').click();
    await expect(page.getByTestId(`item-group-${renamed}`)).toContainText('1 个项目');
    await page.goto('/admin/rooms/items');
    await expect(page.getByTestId('room-item-matrix').getByTestId(`rim-expand-${renamed}`)).toContainText('1 个');
    await expect(page.getByTestId('room-item-matrix').getByTestId(`rim-row-${group}`)).toHaveCount(0);

    // 有项目的不能删（没有删除按钮）；改回不归类以后删掉
    await page.goto('/admin/catalog/groups');
    await page.getByTestId(`item-group-edit-${renamed}`).click();
    await expect(page.getByTestId('item-group-delete')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByTestId('item-groups-search').fill(name);
    // 改回不归类时回复丢了（服务端已经改好）：页面说「结果待确认」，重新读回来看得到已经改好
    // 拦截一直留着（页面只发这一次）：用 times: 1 的话，这一次用完 Playwright 就关掉拦截，正好撞上页面重新读回的那一条，
    // 那条 GET 发出去没有回应，页面停在「1 个项目」（2026-12-19 列车 run 50511529641，docs/VERIFICATION.md 第 6 节）
    await page.route('**/api/admin/item-room-groups/items', async (route) => {
      await route.fetch();
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: '模拟：回复丢了' } }) });
    });
    await page.getByTestId(`item-groups-select-${name}`).selectOption({ label: `不归类（照「${cat}」）` });
    await expect(page.getByTestId('item-groups-error')).toContainText('结果待确认');
    await expect(page.getByTestId(`item-group-${renamed}`)).toContainText('还没有项目');
    await expect(page.getByTestId(`item-groups-row-${name}`)).toContainText('没归类');
    await page.getByTestId(`item-group-edit-${renamed}`).click();
    await page.getByTestId('item-group-delete').click();
    await page.getByTestId('item-group-delete-confirm').click();
    await expect(page.getByTestId(`item-group-${renamed}`)).toHaveCount(0);
  } finally {
    await page.request.put(`/api/admin/item-room-groups/items`, { data: { itemIds: [itemId], groupId: null } });
    const left = (await (await page.request.get('/api/admin/item-room-groups')).json()) as { groups: { id: number; name: string }[] };
    for (const g of left.groups.filter((x) => x.name === group || x.name === renamed)) await page.request.post(`/api/admin/item-room-groups/${g.id}/delete`, { data: {} });
    const cur = ((await (await page.request.get('/api/catalog?all=1')).json()) as Catalog).items.find((i) => i.id === itemId);
    if (cur) await page.request.put(`/api/items/${itemId}`, { data: { name: cur.name, category: cur.category, durationMinutes: 60, technicianRequired: true, price: 9900, active: false } });
  }
});

// 「不在价目表里的项目 → 停用」（docs/ITEM_ROOM_GROUPS.md 第 7 节）。共享演示库里不能真做：停用会把同一条通道后面用例要用的技师项目一起停掉，
// 第一次切换价目表也回滚不回去。所以这一条把读和停用两个接口都接住，只看页面；服务端的规则在 tests/item-room-groups-price.test.ts。
test('不在价目表里的项目：单列出来，当房费用着的不停；确认了才停用，只送要停的那几个；被拒写原因、停好从列表拿掉', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '只看页面，在门店电脑尺寸跑一次');
  await login(page);
  const API = '/api/admin/item-room-groups';
  const real = (await (await page.request.get(API)).json()) as ItemRoomGroupsAdmin;
  let now: ItemRoomGroupsAdmin = {
    ...real,
    priceList: { id: 990_000, title: 'E2E 合成价目表' },
    outside: [
      { id: 990_001, name: 'E2E表外精油SPA', category: 'E2E正式表', groupId: null, lastSoldAt: '2026-12-01T04:00:00.000Z', kept: false },
      { id: 990_002, name: 'E2E表外头疗', category: '', groupId: null, lastSoldAt: null, kept: false },
      { id: 990_003, name: 'E2E包房按摩费', category: 'E2E包房', groupId: null, lastSoldAt: null, kept: true },
    ],
  };
  const sent: unknown[] = [];
  let refuse = true;
  await page.route(
    (u) => u.pathname === API,
    (r) => (r.request().method() === 'GET' ? r.fulfill({ json: now }) : r.abort()),
  );
  await page.route(
    (u) => u.pathname === `${API}/stop-outside`,
    async (r) => {
      sent.push(r.request().postDataJSON());
      if (refuse) {
        refuse = false;
        return r.fulfill({ status: 409, json: { error: { code: 'ITEM_OUTSIDE_CHANGED', message: '「E2E表外头疗」已经在价目表里或不要技师了，请刷新后再选' } } });
      }
      now = { ...now, outside: now.outside.filter((i) => i.kept) };
      return r.fulfill({ json: now });
    },
  );
  try {
    await page.goto('/admin/catalog/groups');
    const card = page.getByTestId('item-groups-outside');
    await expect(card).toContainText('不在价目表里的技师项目（3 个）');
    await expect(card).toContainText('E2E 合成价目表');
    await expect(card.getByTestId('item-groups-outside-E2E表外精油SPA')).toContainText('最近开单 2026/12/01');
    await expect(card.getByTestId('item-groups-outside-E2E表外头疗')).toContainText('原来的分类：没分类 · 没开过单');
    await expect(card.getByTestId('item-groups-outside-E2E包房按摩费')).toContainText('当房费、开台费用着，不停用');
    // 先看清再停：弹窗只列要停的两个，取消不发请求
    const stop = card.getByTestId('item-groups-outside-stop');
    await expect(stop).toHaveText('停用这 2 个');
    await stop.click();
    const dialog = page.getByRole('dialog', { name: '停用 2 个不在价目表里的项目？' });
    await expect(dialog).toContainText('E2E表外精油SPA');
    await expect(dialog).toContainText('E2E表外头疗');
    await expect(dialog).not.toContainText('E2E包房按摩费');
    await dialog.getByRole('button', { name: '取消' }).click();
    await expect(dialog).toHaveCount(0);
    expect(sent).toEqual([]);
    // 被拒：写原因，列表照旧
    await stop.click();
    await page.getByTestId('item-groups-outside-confirm').click();
    await expect(page.getByTestId('item-groups-outside-error')).toContainText('已经在价目表里或不要技师了');
    await expect(card).toContainText('（3 个）');
    // 再停一次：停好的从列表拿掉，当房费用着的留下，没有停用按钮
    await stop.click();
    await page.getByTestId('item-groups-outside-confirm').click();
    await expect(card).toContainText('（1 个）');
    await expect(card.getByTestId('item-groups-outside-E2E表外精油SPA')).toHaveCount(0);
    await expect(card.getByTestId('item-groups-outside-E2E包房按摩费')).toBeVisible();
    await expect(stop).toHaveCount(0);
    expect(sent).toEqual([{ itemIds: [990_001, 990_002] }, { itemIds: [990_001, 990_002] }]);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});
