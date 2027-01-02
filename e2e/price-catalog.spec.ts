// 价目表录入（docs/PRICE_CATALOG.md）的浏览器验收：后台 → 价目 → 「全品类价目表」——
//   第二批：选一份合成的六张表（照《价目表 1119》的版式）→ 预览：条数对照、问题与提醒 → 导入成草稿 → 条数对照、列表、
//   按工作表 / 板块筛、搜名称与房号。
//   第三批：改价（改动记录写旧价 → 新价）、改成待定价（写「待定价」不写 0 元）、补价校验、单条新增、停用、
//   切换生效（条数对不上要写原因）、再切换一份、整体回滚到上一版。
//   菜品 SKU 表第 3 批 3c（店主 2026-12-14，docs/DISH_SKU_MATRIX.md 第 5 节）：零点菜品不在价目表里管了。合成的那份照旧带着
//   旧的「零点菜品价格」一张：整张跳过、提示去菜品管理，不算条数、不进草稿、不能单独导出。
//   第四批：对接一个收银项目（价格换成价目表的价）；旧版收银台的「价目试算」8.3.23 随旧版删了（店主 2026-12-03 QM9）。
// 店主 linlan（密码 yuzu2026）。导入只替换草稿，不影响正在用的价格；可重复执行。只在门店电脑尺寸跑。
import { expect, request, type Locator } from '@playwright/test';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import { buildWorkbook, type WbSheet } from '../src/server/lib/xlsx';
import { restoreItemRoomGroupsAfterEach } from './item-room-groups-restore';
import { diningTest } from './dining-setup';
import { passPortal, loginToMainOrAdmin as login } from './portal';

/**
 * 切换生效会照价目表重设全店「房型能做哪几类项目」：整份跑完换回原来的。留着的话，同一通道里后面的用例
 * 自己建的项目派不进 SPA 房、足浴房（ROOM_NOT_FOR_ITEM，docs/VERIFICATION.md 第 6 节 2026-12-23）
 */
async function owner() {
  const api = await request.newContext({ baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:8080' });
  expect((await api.post('/api/auth/login', { data: { username: 'linlan', password: 'yuzu2026' } })).ok()).toBe(true);
  return api;
}
// 「零点菜品去菜品管理改」点过去要餐饮功能开着（用完照原样还回去）
const test = diningTest();
let matrix: { categoryId: number; categories: string[]; preferred: string[] }[] = [];
test.beforeAll(async () => {
  const api = await owner();
  const now = (await (await api.get('/api/admin/room-categories')).json()) as RoomCategoriesAdmin;
  matrix = now.categories
    .filter((c) => c.active && (c.source === 'service' || c.source === 'hall'))
    .map((c) => ({ categoryId: c.id, categories: now.itemCategories[String(c.id)] ?? [], preferred: now.itemPreferred[String(c.id)] ?? [] }));
  await api.dispose();
});
test.afterAll(async () => {
  if (!matrix.length) return;
  const api = await owner();
  const res = await api.put('/api/admin/room-item-matrix', { data: { types: matrix } });
  expect(res.ok(), await res.text()).toBe(true);
  await api.dispose();
});

type Row = (string | number | null)[];
const sheet = (name: string, rows: Row[], merges: string[] = []): WbSheet => ({ name, widths: [10], rows: rows.map((cells) => ({ cells })), merges });
const book = () =>
  buildWorkbook([
    sheet(
      '门店价格',
      [['汤崎（宝安池里）'], ['类型', '项目', '价格', '备注', '时间'], ['门票', '12H', 499, '不含餐'], [null, '24H', 899, '含3餐'], ['服务费', '服务费', 0.1, '全场消费加10%']],
      ['A3:A4'],
    ),
    sheet('娱乐价格', [['汤崎'], ['类型', '数量', '价格', '备注'], ['台球', 4, '39/2h', '加钟/19.9']]),
    sheet('房间价格', [
      ['房型', '总数', '收费参考', null, '备注'],
      ['spa房', '3间', '399/2H起开', '超时199/H\n999封顶过夜', 'S301-S303'],
    ]),
    sheet(
      '零点菜品价格',
      [
        ['2楼餐厅零点菜品'],
        ['序号', '菜品分类', '菜品名称', '售价', '单位'],
        [1, '中餐零点', '蚝皇扣鲍鱼', null, '位'],
        ['早餐自助零点菜品'],
        ['序号', '菜品分类', '菜品名称', '售价', '单位'],
        [1, '生滚粥', '生滚牛肉粥', 38, '份'],
      ],
      ['A1:E1', 'A4:E4'],
    ),
    sheet('按摩及助浴价格', [
      ['板块分类', '编号', '项目名称', '类型', '时长', '专业价', '资深价', '核心针对人群', '服务操作内容', '项目亮点'],
      ['康疗', 1, '古法中式', '房间', '80min', 499, 599],
      ['助浴', 60, '茱莉蔻柑橘护理', '浴区', '45min', 400, '男/女'],
    ]),
    sheet('储值政策', [['储值政策'], ['同步大客部门  建议两店通用']]),
  ]);

test.describe('价目表录入 第二批：列表与搜索', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会导入草稿，只在门店电脑尺寸执行一次');

  test('导入成草稿 → 条数对照、列表、筛选与搜索', async ({ page }) => {
    await page.goto('/login');
    await page.fill('#username', 'linlan');
    await page.fill('#password', 'yuzu2026');
    await page.getByRole('button', { name: '登录' }).click();
    await passPortal(page);
    await expect(page.getByRole('navigation', { name: /主导航|后台/ }).first()).toBeVisible({ timeout: 30_000 });
    await page.goto('/admin/catalog/full');
    const root = page.getByTestId('price-catalog');
    await expect(root.getByTestId('price-catalog-import')).toBeVisible();
    await expect(root.getByTestId('price-catalog-template')).toHaveAttribute('download', '价目表导入模板.xlsx');

    await root.getByTestId('price-catalog-file').setInputFiles({
      name: '汤崎宝安全品类价目表1119.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: book(),
    });
    await root.getByTestId('price-catalog-preview').click();
    const result = root.getByTestId('price-catalog-preview-result');
    // 1206-03：门票两行跳过并提示（门票只在「门票」页配），不挡导入
    await expect(result).toContainText('没有问题：3 项（表格应有 10 项）');
    await expect(result.getByTestId('price-catalog-issues')).toContainText('「门票」这一行没有导入');
    // 3c：旧文件里的零点菜品整张跳过，提示去「餐饮 → 菜品管理」
    await expect(result.getByTestId('price-catalog-issues')).toContainText('零点菜品不在价目表里管了');
    await expect(result.getByTestId('price-catalog-issues')).not.toContainText('蚝皇扣鲍鱼');
    await expect(result.getByTestId('price-count-massage')).toContainText('康疗 1/1');
    await root.getByTestId('price-catalog-apply').click();
    await expect(root.getByTestId('price-catalog-done')).toContainText('已存成草稿');

    // 条数对照与列表
    await expect(root.getByTestId('price-catalog-meta')).toContainText('草稿不参与开单');
    await expect(root.getByTestId('price-count-total')).toContainText('3');
    await expect(root.getByTestId('price-catalog-shown')).toContainText('共 4 项');
    await expect(root.getByTestId('price-entry').filter({ hasText: '生滚牛肉粥' })).toHaveCount(0);
    await expect(root.getByTestId('price-catalog-moved')).toContainText('「价目与套餐 → 门票」');
    // 门票、夜间票与餐价只看（店主 2026-12-11，PL1）：列在服务费上面，每一行带「去改」
    await expect(root.getByTestId('store-linked-list')).toContainText('早餐');
    await expect(root.getByTestId('store-linked-go').first()).toBeVisible();
    // 只看按摩、康疗板块
    await root.getByRole('radio', { name: '按摩及助浴' }).click();
    await root.getByTestId('price-catalog-section').selectOption('康疗');
    await expect(root.getByTestId('price-entry')).toHaveCount(1);
    await expect(root.getByTestId('price-entry').first()).toContainText('专业 ¥499.00 / 资深 ¥599.00');
    // 搜项目名（房间价格已下线，改为搜娱乐项目）
    await root.getByRole('radio', { name: '全部', exact: true }).click();
    await root.getByTestId('price-catalog-search').fill('台球');
    await expect(root.getByTestId('price-entry')).toHaveCount(1);
    await expect(root.getByTestId('price-entry').first()).toContainText('台球');
    // 原来「零点菜品」那张的位置写着去菜品管理改，点过去能一下回来（docs/DISH_SKU_MATRIX.md 第 3.1 节）；导入那张卡的说明后面也有一个
    await expect(root.getByTestId('price-catalog-import').getByTestId('dish-manage-link')).toHaveAttribute('href', /^\/admin\/dining\/dishes\?.*back=/);
    await root.getByTestId('price-catalog-dishes-moved').getByTestId('dish-manage-link').click();
    await expect(page.getByTestId('dishes-jump-back')).toHaveText('← 回到全品类价目表');
    await page.getByTestId('dishes-jump-back').click();
    await expect(root.getByTestId('price-catalog-dishes-moved')).toBeVisible();
  });
});

/** 导入合成的那份成草稿（页面随即看草稿） */
async function importDraft(root: Locator) {
  await root.getByTestId('price-catalog-file').setInputFiles({ name: '演练价目表.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: book() });
  await root.getByTestId('price-catalog-preview').click();
  await expect(root.getByTestId('price-catalog-preview-result')).toContainText('没有问题');
  await expect(root.getByTestId('price-catalog-apply')).toBeEnabled();
  await root.getByTestId('price-catalog-apply').click();
  await expect(root.getByTestId('price-catalog-done')).toContainText('已存成草稿');
  // 导入以后页面直接看草稿
  await expect(root.getByTestId('price-catalog-activate')).toBeVisible();
}

test.describe('价目表录入 第三批：编辑与校验', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会改价目表，只在门店电脑尺寸执行一次');
  restoreItemRoomGroupsAfterEach();

  test('改价留痕、校验、补价、新增、停用、切换生效、整体回滚', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto('/admin/catalog/full');
    const root = page.getByTestId('price-catalog');
    await importDraft(root);
    const row = (name: string) => root.getByTestId('price-entry').filter({ hasText: name });
    const dialog = page.getByRole('dialog');

    // 改价：专业价 499 → 529；改动记录写旧价 → 新价
    await row('古法中式').getByTestId('price-entry-edit').click();
    await dialog.getByTestId('price-entry-price').fill('529');
    await dialog.getByTestId('price-entry-reason').fill('11 月调价');
    await dialog.getByTestId('price-entry-save').click();
    await expect(root.getByTestId('price-catalog-entry-notice')).toContainText('已保存「古法中式」');
    await expect(row('古法中式')).toContainText('专业 ¥529.00 / 资深 ¥599.00');
    const change = root.getByTestId('price-change').first();
    await expect(change).toContainText('古法中式');
    await expect(change).toContainText('专业 ¥499.00 / 资深 ¥599.00');
    await expect(change).toContainText('专业 ¥529.00 / 资深 ¥599.00');
    await expect(change).toContainText('11 月调价');

    // 改成待定价：只看待定价里有它，写「待定价」不写 0 元；补价时 0 元不能保存，填了才存
    await row('台球').getByTestId('price-entry-edit').click();
    await dialog.getByRole('radio', { name: '待定价' }).click();
    await dialog.getByTestId('price-entry-save').click();
    await expect(root.getByTestId('price-catalog-entry-notice')).toContainText('已保存「台球」');
    await root.getByTestId('price-catalog-only').selectOption('none');
    const none = root.getByTestId('price-entry');
    await expect(none).toHaveCount(1);
    await expect(none.first()).toContainText('台球');
    await expect(none.first()).toContainText('待定价');
    await expect(none.first()).not.toContainText('¥0');
    await row('台球').getByTestId('price-entry-edit').click();
    await dialog.getByRole('radio', { name: '单价' }).click();
    await dialog.getByTestId('price-entry-price').fill('0');
    await expect(dialog.getByTestId('price-entry-problems')).toContainText('价格要大于 0');
    await expect(dialog.getByTestId('price-entry-save')).toBeDisabled();
    await dialog.getByTestId('price-entry-price').fill('39');
    await expect(dialog.getByTestId('price-entry-problems')).toHaveCount(0);
    await dialog.getByTestId('price-entry-save').click();
    await expect(root.getByTestId('price-entry')).toHaveCount(0);
    await root.getByTestId('price-catalog-only').selectOption('active');
    await expect(row('台球')).toContainText('¥39.00');

    // 单条新增（按摩及助浴，康疗板块）
    await root.getByTestId('price-catalog-add').click();
    await dialog.getByTestId('price-entry-sheet').selectOption('massage');
    await dialog.getByTestId('price-entry-name').fill('肩颈放松');
    await dialog.getByTestId('price-entry-price').fill('199');
    await dialog.getByTestId('price-entry-save').click();
    await expect(root.getByTestId('price-catalog-entry-notice')).toContainText('已新增「肩颈放松」');
    await expect(row('肩颈放松')).toContainText('¥199.00');

    // 新增时的同名提醒（店主 2026-12-11，CY4）：助浴板块已有「茱莉蔻柑橘护理」，在康疗再加一个同名的先弹框列出来；
    // 「不加了」不新增，「仍然新增」才加
    await root.getByTestId('price-catalog-add').click();
    await dialog.getByTestId('price-entry-sheet').selectOption('massage');
    await dialog.getByTestId('price-entry-name').fill('茱莉蔻 柑橘护理');
    await dialog.getByTestId('price-entry-price').fill('420');
    await dialog.getByTestId('price-entry-save').click();
    await expect(page.getByTestId('price-entry-same-list')).toContainText('按摩及助浴价格 · 助浴');
    await page.getByTestId('price-entry-same-cancel').click();
    await expect(page.getByTestId('price-entry-same-list')).toHaveCount(0);
    await expect(row('柑橘护理')).toHaveCount(1);
    await dialog.getByTestId('price-entry-save').click();
    await page.getByTestId('price-entry-same-confirm').click();
    await expect(root.getByTestId('price-catalog-entry-notice')).toContainText('已新增「茱莉蔻 柑橘护理」');
    await expect(row('柑橘护理')).toHaveCount(2);

    // 停用：写原因；停用不删除。列表只列在用的（LS13，店主 2026-12-13）：停用的从列表拿掉，「只看 → 已停用」里有，标「已停用」
    await row('肩颈放松').getByTestId('price-entry-toggle').click();
    await page.getByTestId('price-entry-off-reason').fill('暂不做');
    await page.getByTestId('price-entry-off-confirm').click();
    await expect(row('肩颈放松')).toHaveCount(0);
    await root.getByTestId('price-catalog-only').selectOption('inactive');
    await expect(row('肩颈放松')).toContainText('已停用');
    await root.getByTestId('price-catalog-only').selectOption('active');

    // 切换生效：合成的表娱乐只有 1 项，条数对不上，要写原因；按摩导进来几项就是几项（PC43）。
    // 弹窗里先列这次技师项目会新建、停用哪几个（docs/PRICE_CATALOG.md 第 19 节）：另建一个不在表里的，切换以后自动停
    const stray = `演练旧项目${Date.now() % 100000}`;
    const strayBody = { name: stray, category: '演练', technicianRequired: true, durationMinutes: 60, price: 19800 };
    expect((await page.request.post('/api/items', { data: strayBody })).ok()).toBe(true);
    await root.getByTestId('price-catalog-activate').click();
    await expect(page.getByTestId('price-catalog-mismatches')).toContainText('娱乐价格');
    await expect(page.getByTestId('price-catalog-mismatches')).not.toContainText('按摩及助浴价格');
    await expect(page.getByTestId('price-item-plan-stop')).toContainText(`「${stray}」`);
    await page.getByTestId('price-catalog-activate-reason').fill('演练用的合成表');
    await page.getByTestId('price-catalog-activate-confirm').click();
    // 等「生效中」才算切换完：草稿的说明里也有「切换生效」四个字，按钮在请求发出时就收起来了（#1253 的 CI 抢在切换前读了结果）
    await expect(root.getByText('生效中', { exact: true })).toBeVisible();
    await expect(root.getByTestId('price-catalog-meta')).toContainText('切换生效');
    await expect(root.getByTestId('price-catalog-activate')).toHaveCount(0);
    // 3c：生效的这一版里也没有零点菜品；按摩照旧能改
    await expect(row('蚝皇扣鲍鱼')).toHaveCount(0);
    await expect(row('古法中式').getByTestId('price-entry-edit')).toBeVisible();
    // MC5：下线「技师项目正式表」页签，保留只读核对接口 + 切到「项目分类」确认同步已一致
    const official = (await (await page.request.get('/api/admin/catalog/official')).json()) as {
      source: string;
      counts: { same: number; update: number; create: number };
      rows: { name: string }[];
    };
    expect(official.source).toBe('price');
    expect(official.counts.same).toBeGreaterThan(0);
    expect([official.counts.update, official.counts.create]).toEqual([0, 0]);
    expect(official.rows.some((r) => r.name === stray)).toBe(false);
    const items = (await (await page.request.get('/api/catalog?all=1')).json()).items as { name: string; active: boolean }[];
    expect(items.find((i) => i.name === stray)!.active).toBe(false);
    await page.goto('/admin/catalog/groups');
    await expect(page.getByTestId('item-groups')).toBeVisible();
    await page.goto('/admin/catalog/full');

    // 再导一份、切换：刚才那份成了上一版；整体回滚回到它（改过的价还在）
    await importDraft(root);
    await root.getByTestId('price-catalog-activate').click();
    await page.getByTestId('price-catalog-activate-reason').fill('演练第二份');
    await page.getByTestId('price-catalog-activate-confirm').click();
    await expect(root.getByTestId('price-catalog-rollback')).toBeVisible();
    await expect(row('古法中式')).toContainText('专业 ¥499.00 / 资深 ¥599.00');
    await root.getByTestId('price-catalog-rollback').click();
    await page.getByTestId('price-catalog-rollback-reason').fill('演练回滚');
    await page.getByTestId('price-catalog-rollback-confirm').click();
    await expect(row('古法中式')).toContainText('专业 ¥529.00 / 资深 ¥599.00');
    await expect(root.getByTestId('price-catalog-rollback')).toBeVisible();
  });
});

test.describe('价目表录入 第四批：对接收银项目', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会改收银项目的价，只在门店电脑尺寸执行一次');
  restoreItemRoomGroupsAfterEach();

  test('对接收银项目后价格换成价目表的价', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto('/admin/catalog/full');
    const root = page.getByTestId('price-catalog');
    // 前面两批没跑过（单独跑这一条）时先导一份、切换生效
    if (
      !(await root
        .getByTestId('price-links')
        .isVisible()
        .catch(() => false))
    ) {
      if (await root.getByTestId('price-catalog-activate').isHidden()) await importDraft(root);
      await root.getByTestId('price-catalog-activate').click();
      await page.getByTestId('price-catalog-activate-reason').fill('演练用的合成表');
      await page.getByTestId('price-catalog-activate-confirm').click();
    }
    const links = root.getByTestId('price-links');
    await expect(links).toBeVisible();
    // 1206-03：切换生效时已自动对上 / 建好收银项目，默认只列没同步上的；改对接到「全部」里
    await links.getByRole('radio', { name: '全部' }).click();

    // 对接：新建一个收银项目（名称每次不同），把价目表的「台球」对上它；它的价换成价目表的 ¥39.00
    const name = `演练台球${Date.now() % 100000}`;
    expect((await page.request.post('/api/items', { data: { name, category: '娱乐', price: 3000 } })).ok()).toBe(true);
    const row = links.getByTestId('price-link-row').filter({ hasText: '台球' }).first();
    await row.getByTestId('price-link-pick').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('搜收银项目').fill(name);
    await dialog.getByTestId('price-link-item').filter({ hasText: name }).click();
    await expect(links.getByTestId('price-links-message')).toContainText('1 个收银项目的价格已换成价目表的价');
    await expect(row).toContainText(name);
    await expect(row).toContainText('一致');
    const catalog = await (await page.request.get('/api/catalog?all=1')).json();
    expect(catalog.items.find((i: { name: string }) => i.name === name).price).toBe(3900);

    // 在本页改生效中的「台球」：对接卡片不刷新页面也跟着变（收银价换成新价、仍「一致」，不显示「不一致」）；改完再改回 39，别的用例照旧
    const entry = root.getByTestId('price-entry').filter({ hasText: '台球' }).first();
    for (const [yuan, cents] of [
      ['42', 4200],
      ['39', 3900],
    ] as const) {
      await entry.getByTestId('price-entry-edit').click();
      await dialog.getByTestId('price-entry-price').fill(yuan);
      await dialog.getByTestId('price-entry-save').click();
      await expect(root.getByTestId('price-catalog-entry-notice')).toContainText('已保存「台球」');
      await expect(row.getByText(`¥${yuan}.00`).first()).toBeVisible();
      await expect(row).not.toContainText('不一致');
      await expect(row).toContainText('一致');
      const after = await (await page.request.get('/api/catalog?all=1')).json();
      expect(after.items.find((i: { name: string }) => i.name === name).price).toBe(cents);
    }
    // 旧版收银台的「价目试算」8.3.23 随旧版收银台删了（店主 2026-12-03 QM9）；试算的算法见 tests/price-catalog.test.ts，
    // 收银台新版「/」敲 jmss 打开价目试算见 frontline-cashier.spec.ts
  });
});

test.describe('价目表模板替换（店主 2026-11-24）：各模块单独导入一张表、模板、按模板导出', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会导入草稿，只在门店电脑尺寸执行一次');

  test('只导「娱乐价格」（用这一份导出的文件改价再导回）→ 草稿里只换了娱乐，别的表照原样；房间价格入口已下线', async ({ page }) => {
    await login(page, 'linlan');
    // 先有一份草稿（整份）
    await page.goto('/admin/catalog/full');
    const root = page.getByTestId('price-catalog');
    await importDraft(root);
    // 2026-12-19：「房间价格」已下线，房间页面不再有指向全品类价目表 room 的链接
    await page.goto('/admin/rooms');
    await expect(page.getByTestId('price-sheet-link-room')).toHaveCount(0);
    await page.goto('/admin/catalog/full?sheet=entertainment');
    await expect(root.getByTestId('price-catalog-target')).toHaveValue('entertainment');
    await expect(root.getByTestId('price-catalog-template')).toHaveAttribute('href', '/api/admin/price-catalog/template?sheet=entertainment');
    // 按模板格式导出这一张，把台球 39/2h 改成 49/2h 再导回
    const ov = await (await page.request.get('/api/admin/price-catalog')).json();
    const exported = await page.request.get(`/api/admin/price-catalog/sets/${ov.draft.id}/export-sheets?sheet=entertainment`);
    expect(exported.ok()).toBe(true);
    const { readXlsx } = await import('../src/server/lib/xlsx-read');
    const rows = [...readXlsx(Buffer.from(await exported.body())).sheets[0]!.rows.values()].map((r) => Array.from({ length: Math.max(...r.keys()) + 1 }, (_, i) => r.get(i)?.value ?? null));
    expect(rows.flat()).toContain('39/2h');
    const edited = buildWorkbook([
      {
        name: '娱乐价格',
        widths: [10],
        rows: rows.map((cells) => ({ cells: cells.map((v) => (v === '39/2h' ? '49/2h' : v)) })),
      },
    ]);
    await root.getByTestId('price-catalog-file').setInputFiles({ name: '娱乐价格.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: edited });
    await root.getByTestId('price-catalog-preview').click();
    await expect(root.getByTestId('price-catalog-preview-result')).toContainText('没有问题：1 项');
    await root.getByTestId('price-catalog-apply').click();
    await expect(root.getByTestId('price-catalog-done')).toContainText('娱乐价格已导入草稿');
    const after = await (await page.request.get(`/api/admin/price-catalog/sets/${(await (await page.request.get('/api/admin/price-catalog')).json()).draft.id}`)).json();
    expect(after.entries.find((e: { name: string }) => e.name === '台球').priceCents).toBe(4900);
    // 别的表照原样：门店（服务费）、按摩都还在；零点菜品和房间价格不在草稿里
    for (const name of ['服务费', '古法中式']) expect(after.entries.some((e: { name: string }) => e.name === name)).toBe(true);
    expect(after.entries.some((e: { name: string }) => e.name === '生滚牛肉粥')).toBe(false);
    expect(after.entries.some((e: { name: string }) => e.name === 'spa房')).toBe(false);
    // 按模板格式导出的几个入口：三张表各一个，没有零点菜品与房间价格
    await expect(root.getByTestId('price-catalog-export-sheets')).toBeVisible();
    await expect(root.getByTestId('price-export-massage')).toHaveAttribute('href', /export-sheets\?sheet=massage/);
    await expect(root.getByTestId('price-export-room')).toHaveCount(0);
    await expect(root.getByTestId('price-export-dish')).toHaveCount(0);
  });
});
