// 8.1.17 菜品补完浏览器验收（docs/DISHES_V8117.md）：
// ① 会写数据的流程（只在门店电脑这一组执行一次）：
//    菜品编辑里做法分组、必选与加价（BW6）、套餐的一样标「可换」与差价（BW7）→ 排序（BW10）→ 批量下架、上架 → 删除与恢复
//    → 点单页（8.3.24 起是新版）的菜单上写着规格、套餐含哪几样 → 接口下单（规格、做法加价、加料、套餐换菜，合计对）
//    → 子项单：套餐里在水吧做的一样单独出一张（开始做、出餐），套餐那一张写着进度 → 退主菜带加料（BW8）。都用接口核对
//    （旧版点单的选做法对话框、旧版厨房屏 8.3.24 删了，店主 2026-12-03 QM10；新版的见 frontline-order / frontline-kitchen.spec.ts）。
// ② 各尺寸（合成数据代替接口、只读，门店电脑、平板横屏跑）：平板的选做法抽屉（必选、换菜）不横向滚动、按钮在屏幕里
//    （旧版点单的选做法对话框、旧版厨房屏的子项单 8.3.24 随旧版删了）。
// 依赖四套演示数据（仅独立演示库）；账号：店主 linlan，密码 yuzu2026。
// 菜品不真删：每次用不同的后缀建菜，结束时都下架、删除；专用档口（E2E 菜品 开头）留着下次沿用；餐饮功能的开关恢复成开始时的样子。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { DiningAdmin, DiningMenu, KitchenBoard, KitchenItem, KitchenPartItem } from '../src/shared/dining';
import type { DishRow, DishSaveResult, DishesBoard } from '../src/shared/dishes';
import { DEFAULT_EMENU_PERIODS, type EmenuMenu } from '../src/shared/emenu';
import { expectFits } from './fits';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const HOT = 'E2E 菜品 热菜';
const BAR = 'E2E 菜品 水吧';
const RUN = Date.now().toString(36).slice(-5).toUpperCase();
const FISH = `水煮鱼 ${RUN}`;
const EGG = `加蛋 ${RUN}`;
const RICE = `米饭 ${RUN}`;
const COLA = `可乐 ${RUN}`;
const JUICE = `橙汁 ${RUN}`;
const SET = `午餐套餐 ${RUN}`;
const FRUIT_A = `果盘甲 ${RUN}`;
const FRUIT_B = `果盘乙 ${RUN}`;

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|ERP 导航/ })).toBeVisible({ timeout: 30_000 });
}

async function getJson<T>(page: Page, url: string): Promise<T> {
  const res = await page.request.get(url);
  expect(res.ok(), `${url} → ${res.status()}`).toBe(true);
  return (await res.json()) as T;
}

async function send<T = unknown>(page: Page, method: 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

const dishes = async (page: Page) => (await getJson<DishesBoard>(page, '/api/dining/dishes?deleted=1')).dishes;
const dishOf = async (page: Page, name: string) => (await dishes(page)).find((d) => d.name === name)!;
const row = (page: Page, name: string) => page.getByTestId(`dish-row-${name}`);

interface BoardTag {
  code: string;
  zone: 'male' | 'female';
  kind: 'normal' | 'vip';
  active: boolean;
  locked: boolean;
  visit: { id: number } | null;
}

test.describe('8.1.17 菜品补完', () => {
  test('做法分组与加价、可换的套餐 → 排序、批量上下架、删除 → 点单选规格、必选、换菜 → 退主菜带加料 → 厨房屏的子项单', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '会写数据的流程只在门店电脑这一组执行一次');
    test.setTimeout(300_000);
    await login(page, 'linlan');
    const before = (await getJson<DiningAdmin>(page, '/api/admin/dining')).rules;
    let visitId: number | null = null;
    try {
      // ① 准备：开着餐饮、出餐后要点上菜；两个专用档口；菜用接口建（做法分组、可换在页面上设）
      await send(page, 'put', '/api/admin/dining/rules', { enabled: true, trackServed: true });
      let admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
      for (const name of [HOT, BAR]) {
        const old = admin.stations.find((s) => s.name === name);
        if (!old) admin = await send<DiningAdmin>(page, 'post', '/api/admin/dining/stations', { name });
        else if (!old.active) admin = await send<DiningAdmin>(page, 'put', `/api/admin/dining/stations/${old.id}`, { name, sortOrder: old.sortOrder, active: true });
      }
      const hot = admin.stations.find((s) => s.name === HOT)!.id;
      const bar = admin.stations.find((s) => s.name === BAR)!.id;
      const make = async (body: Record<string, unknown>) => (await send<DishSaveResult>(page, 'post', '/api/dining/dishes', { clientKey: randomUUID(), category: 'E2E 菜品', ...body })).dish;
      const egg = await make({ name: EGG, slot: 'restaurant:餐饮', stationId: hot, prices: { standard: 300 } });
      await make({ name: FISH, slot: 'restaurant:餐饮', stationId: hot, prices: { standard: 3800, premium: 4800 }, addons: [egg.id] });
      const rice = await make({ name: RICE, slot: 'restaurant:餐饮', stationId: hot, prices: { standard: 200 } });
      const cola = await make({ name: COLA, slot: 'water:手作饮料', stationId: bar, prices: { standard: 800 } });
      await make({ name: JUICE, slot: 'water:手作饮料', stationId: bar, prices: { standard: 1200 } });
      await make({
        name: SET,
        slot: 'restaurant:餐饮',
        stationId: hot,
        prices: { standard: 4800 },
        combo: [
          { itemId: rice.id, quantity: 1 },
          { itemId: cola.id, quantity: 1 },
        ],
      });
      await make({ name: FRUIT_A, slot: 'fruit', stationId: hot, prices: { standard: 3800 } });
      await make({ name: FRUIT_B, slot: 'fruit', stationId: hot, prices: { standard: 4800 } });

      // 菜品管理 12-10 起在后台「餐饮 → 菜品管理」
      await page.goto('/admin/dining/dishes');
      await expect(page.getByTestId('dishes')).toBeVisible();
      await page.getByTestId('dishes-search').fill(RUN);
      await expect(row(page, FISH)).toBeVisible();

      // ② 做法分组（BW6）：辣度一组、必选；微辣、特辣（加 ¥2）在这一组；免葱不分组
      await page.getByTestId(`dish-edit-${FISH}`).click();
      await expect(page.getByTestId('dish-editor')).toBeVisible();
      await page.getByTestId('dish-group-input').fill('辣度');
      await page.getByTestId('dish-group-add').click();
      await page.getByTestId('dish-group-required-辣度').check();
      for (const name of ['微辣', '特辣', '免葱']) {
        await page.getByTestId('dish-method-input').fill(name);
        await page.getByTestId('dish-method-add').click();
      }
      await page.getByTestId('dish-method-group-微辣').selectOption('辣度');
      await page.getByTestId('dish-method-group-特辣').selectOption('辣度');
      await page.getByTestId('dish-method-price-特辣').fill('2');
      await expect(page.getByTestId('dish-method-特辣')).toContainText('+¥2');
      await expectFits(page);
      await page.getByTestId('dish-save').click();
      await expect(page.getByText(`「${FISH}」已保存`)).toBeVisible();
      const fish = await dishOf(page, FISH);
      expect(fish.methodGroups).toEqual([{ name: '辣度', required: true }]);
      expect(fish.methodOptions).toEqual([
        { name: '微辣', group: '辣度', price: 0 },
        { name: '特辣', group: '辣度', price: 200 },
        { name: '免葱', group: '', price: 0 },
      ]);

      // ③ 套餐可换（BW7）：可乐标「可换」、能换成橙汁、每份补 ¥3
      await page.getByTestId(`dish-edit-${SET}`).click();
      await page.getByTestId(`dish-combo-swappable-${COLA}`).check();
      await page.getByTestId(`dish-combo-swap-${COLA}-search`).fill(JUICE);
      await page.getByTestId(`dish-combo-swap-${COLA}-pick-${JUICE}`).click();
      await page.getByTestId(`dish-combo-swap-diff-${COLA}-${JUICE}`).fill('3');
      await expectFits(page);
      await page.getByTestId('dish-save').click();
      await expect(page.getByText(`「${SET}」已保存`)).toBeVisible();
      await expect(page.getByTestId(`dish-combo-${SET}`)).toContainText(`${COLA}×1（可换 ${JUICE} +¥3）`);
      await expect(row(page, JUICE)).toContainText(`套餐「${SET}」里可换成的菜`);

      // ④ 排序（BW10）：果吧这一类里把果盘乙挪到果盘甲前面
      await page.getByTestId('dishes-sort').click();
      await expect(page.getByTestId('dish-sort')).toBeVisible();
      await page.getByTestId('dish-sort-slot').selectOption('fruit');
      await expect(page.getByTestId(`dish-sort-row-${FRUIT_B}`)).toBeVisible();
      // 这一类里可能还有别的菜：一格一格往上挪，挪到果盘甲前面为止
      const order = async () => (await page.locator('[data-sort-row]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-testid')))).map((id) => id!.replace('dish-sort-row-', ''));
      while ((await order()).indexOf(FRUIT_B) > (await order()).indexOf(FRUIT_A)) await page.getByTestId(`dish-sort-up-${FRUIT_B}`).click();
      await expectFits(page);
      await page.getByTestId('dish-sort-save').click();
      await expect(page.getByText('「果吧」已排好')).toBeVisible();
      const [a, b] = [await dishOf(page, FRUIT_A), await dishOf(page, FRUIT_B)];
      expect(b.sort).not.toBeNull();
      expect(b.sort!).toBeLessThan(a.sort!);
      // 菜品表这一页按第一次取到的先后排（12-11，CY6）：排序以后照新的先后重排
      const listed = () => page.locator('[data-testid^="dish-row-"]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-testid')!.replace('dish-row-', '')));
      await expect.poll(async () => (await listed()).indexOf(FRUIT_B) < (await listed()).indexOf(FRUIT_A)).toBe(true);

      // ⑤ 批量下架、上架：12-11 起点顶栏「多选」才出勾选框，批量做完留在多选里（CY5）；
      //    上下架以后这几道留在原处，不挪到「上架的在前」那一段去（CY6：挪了浏览器跟着滚，页面就跳了，店主 12-11 报的）
      await expect(page.getByTestId(`dish-select-${FRUIT_A}`)).toBeHidden();
      await expect(page.getByTestId('dishes-bulk')).toHaveCount(0);
      await page.getByTestId('dishes-multi').click();
      await expect(page.getByTestId('dishes-multi')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('dishes-bulk')).toContainText('已选 0 道');
      await expect(page.getByTestId('dishes-bulk-on')).toBeDisabled();
      const placed = await listed();
      await page.getByTestId(`dish-select-${FRUIT_A}`).check();
      await page.getByTestId(`dish-select-${FRUIT_B}`).check();
      await expect(page.getByTestId('dishes-bulk')).toContainText('已选 2 道');
      await expectFits(page);
      await page.getByTestId('dishes-bulk-off').click();
      await expect(page.getByText('已批量下架 2 道')).toBeVisible();
      await expect(row(page, FRUIT_A)).toHaveAttribute('data-active', 'false');
      await expect(row(page, FRUIT_B)).toHaveAttribute('data-active', 'false');
      expect(await listed()).toEqual(placed);
      await page.getByTestId(`dish-select-${FRUIT_A}`).check();
      await page.getByTestId(`dish-select-${FRUIT_B}`).check();
      await page.getByTestId('dishes-bulk-on').click();
      await expect(page.getByText('已批量上架 2 道')).toBeVisible();
      await expect(row(page, FRUIT_A)).toHaveAttribute('data-active', 'true');
      expect(await listed()).toEqual(placed);
      // 全选 = 现在列着的里能维护、没删除的；退出多选，勾选框收起来
      await page.getByTestId('dishes-bulk-all').click();
      await expect(page.getByTestId(`dish-select-${FRUIT_A}`)).toBeChecked();
      await expect(page.getByTestId(`dish-select-${FRUIT_B}`)).toBeChecked();
      await page.getByTestId('dishes-bulk-clear').click();
      await expect(page.getByTestId('dishes-bulk')).toHaveCount(0);
      await expect(page.getByTestId(`dish-select-${FRUIT_A}`)).toBeHidden();
      // 单个下架、上架也留在原处
      await page.getByTestId(`dish-toggle-${FRUIT_B}`).click();
      await expect(row(page, FRUIT_B)).toHaveAttribute('data-active', 'false');
      expect(await listed()).toEqual(placed);
      await page.getByTestId(`dish-toggle-${FRUIT_B}`).click();
      await expect(row(page, FRUIT_B)).toHaveAttribute('data-active', 'true');
      expect(await listed()).toEqual(placed);

      // ⑥ 删除与恢复：删除 = 下架并隐藏；勾「显示已删除」找回来、恢复（还是下架的）
      await page.getByTestId(`dish-edit-${FRUIT_A}`).click();
      await page.getByTestId('dish-delete').click();
      await page.getByTestId('dish-delete-confirm').click();
      await expect(page.getByText(`「${FRUIT_A}」已删除`)).toBeVisible();
      await expect(row(page, FRUIT_A)).toHaveCount(0);
      await page.getByTestId('dishes-show-deleted').locator('input').check();
      await expect(row(page, FRUIT_A)).toContainText('已删除');
      await page.getByTestId(`dish-restore-${FRUIT_A}`).click();
      await expect(page.getByText(`「${FRUIT_A}」已恢复`)).toBeVisible();
      await expect(row(page, FRUIT_A)).toHaveAttribute('data-active', 'false');
      expect((await dishOf(page, FRUIT_A)).deleted).toBe(false);

      // ⑦ 点单（8.3.24 起点单是新版、旧版的选做法对话框删了，店主 2026-12-03 QM10；新版的规格、必选、换菜面板见 frontline-order.spec.ts，
      //    必选的做法没选不能下单的规矩见 tests/dishes-v8117.test.ts）：新版菜单上套餐写着可选换菜；接待一位男宾，用接口下单——
      //    水煮鱼优选、特辣（+¥2）、加蛋配水煮鱼，套餐可乐换橙汁（+¥3）
      const tags = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags;
      const tag = tags
        .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit)
        .map((t) => t.code)
        .reverse()[0]!;
      await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male', guestLabel: 'E2E 菜品补完客人' }] });
      visitId = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((t) => t.code === tag)!.visit!.id;
      const menu = await getJson<DiningMenu>(page, '/api/dining/menu');
      const idOf = (name: string) => menu.dishes.find((d) => d.name === name)!.id;
      // 菜品管理搬到后台以后，点单要回前台餐饮
      await page.goto('/crm/dining');
      await page.getByTestId('dining-tab-order').click();
      await expect(page.getByTestId('order-desk')).toBeVisible();
      await page.getByTestId('order-outlets').getByRole('tab', { name: '餐厅' }).click();
      await expect(page.getByTestId(`dish-${idOf(FISH)}`)).toContainText('规格');
      await expect(page.getByTestId(`dish-${idOf(SET)}`)).toContainText(`含 ${RICE}、${COLA}`);
      // 选了客人点水煮鱼：右下就地选做法的面板一组一步（规格、必选的辣度、加料）；Esc 不加
      const input = page.getByTestId('order-input');
      await input.click();
      await page.keyboard.type(tag, { delay: 40 });
      await expect(input).toHaveValue(tag);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('order-target')).toContainText('E2E 菜品补完客人');
      await page.getByTestId(`dish-${idOf(FISH)}`).click();
      const pick = page.getByTestId('pick-panel');
      await expect(pick).toContainText('优选');
      await expect(pick).toContainText('辣度');
      await expect(pick).toContainText(EGG);
      await expectFits(page);
      await page.keyboard.press('Escape');
      await expect(pick).toHaveCount(0);
      await expect(page.getByTestId('cart-0')).toHaveCount(0);
      await send(page, 'post', '/api/dining/orders', {
        clientKey: randomUUID(),
        visitId,
        lines: [
          { itemId: idOf(FISH), quantity: 1, tier: 'premium', methods: ['特辣'] },
          { itemId: idOf(EGG), quantity: 1, addonOf: 0 },
          { itemId: idOf(SET), quantity: 1, swaps: [{ from: idOf(COLA), to: idOf(JUICE) }] },
        ],
        // 合计：水煮鱼优选 48 + 特辣 2 + 加蛋 3 + 套餐 48 + 换橙汁 3 = 104
        expectedTotal: 10_400,
      });
      const bill = await getJson<{ lines: { id: number; name: string; unitPrice: number; amount: number; status: string; addonOf?: number | null }[] }>(page, `/api/frontdesk/visits/${visitId}`);
      expect(bill.lines.filter((l) => l.status === 'active').map((l) => `${l.name}|${l.unitPrice}`)).toEqual([`${FISH}（优选）|5000`, `${EGG}|300`, `${SET}|5100`]);

      // ⑧ 出品：可乐换成的橙汁在水吧单独出一张子项单；套餐那一张在热菜，写着水吧那一样做到哪了（接口；新版厨房屏的子项单见 frontline-kitchen.spec.ts）
      const board = await getJson<KitchenBoard>(page, '/api/kitchen');
      const ticket = board.parts!.find((p: KitchenPartItem) => p.comboName === SET)!;
      const combo = board.items.find((k: KitchenItem) => k.visitId === visitId && k.name === SET)!;
      expect(ticket).toMatchObject({ name: JUICE, swappedFrom: COLA, stationName: BAR, status: 'queued' });
      expect(combo.parts.map((p) => `${p.name}×${p.quantity}${p.from ? `（原 ${p.from}）` : ''}`)).toEqual([`${RICE}×1`, `${JUICE}×1（原 ${COLA}）`]);
      for (const action of ['start', 'done'] as const) await send(page, 'post', `/api/kitchen/parts/${ticket.id}/${action}`, {});
      const after8 = await getJson<KitchenBoard>(page, '/api/kitchen');
      expect(after8.items.find((k: KitchenItem) => k.id === combo.id)!.partTickets).toMatchObject([{ name: JUICE, stationName: BAR, status: 'done' }]);

      // ⑨ 退主菜带加料（BW8，接口带 withAddons；新版点单、吧台的退菜见 frontline-order / frontline-bar.spec.ts）：水煮鱼与它的加蛋一起退
      const fishLine = bill.lines.find((l) => l.name === `${FISH}（优选）`)!;
      await send(page, 'post', `/api/frontdesk/lines/${fishLine.id}/void`, { reason: '客人不要了', blame: 'guest', withAddons: true });
      const after = await getJson<{ lines: { name: string; status: string }[] }>(page, `/api/frontdesk/visits/${visitId}`);
      expect(after.lines.map((l) => `${l.name}|${l.status}`)).toEqual([`${FISH}（优选）|voided`, `${EGG}|voided`, `${SET}|active`]);
    } finally {
      // 收尾：退掉点的菜、客人撤销离店（不结账、不碰钱箱）；这一次建的菜都下架、删除；餐饮功能恢复成开始时的样子
      if (visitId !== null) {
        const v = await getJson<{ lines: { id: number; status: string }[] }>(page, `/api/frontdesk/visits/${visitId}`);
        for (const l of v.lines.filter((x) => x.status === 'active')) await page.request.post(`/api/frontdesk/lines/${l.id}/void`, { data: { reason: 'E2E：菜品补完收尾' } });
        await page.request.post(`/api/frontdesk/visits/${visitId}/cancel`, { data: { reason: 'E2E：菜品补完收尾' } });
      }
      for (const d of (await dishes(page)).filter((x: DishRow) => x.name.endsWith(RUN) && !x.deleted)) {
        await page.request.post(`/api/dining/dishes/${d.id}/delete`, { data: { clientKey: randomUUID(), rev: d.rev } });
      }
      const res = await page.request.put('/api/admin/dining/rules', { data: { enabled: before.enabled, trackServed: before.trackServed } });
      expect(res.ok(), await res.text()).toBe(true);
    }
  });

  // 原来还看旧版点单的选做法对话框、旧版厨房屏的子项单，8.3.24 随旧版删了（店主 2026-12-03 QM10）；新版点单的做法面板在上面一条里看
  test('各尺寸：平板的选做法抽屉放得下（合成数据，只读）', async ({ page }, info) => {
    // 平板点餐页不在手机上用（docs/DEVICES.md），手机这一组不看
    test.skip(info.project.name === '手机', '平板点餐页不在手机上用');
    await login(page, 'linlan');
    const before = ((await (await page.request.get('/api/admin/dining')).json()) as { rules: { enabled: boolean } }).rules;
    if (!before.enabled) await send(page, 'put', '/api/admin/dining/rules', { enabled: true });
    try {
      // 平板：选做法抽屉（必选的组、换菜）
      await mockEmenu(page);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto('/emenu');
      await page.evaluate(() =>
        Object.keys(localStorage)
          .filter((k) => k.startsWith('yuzu.emenu.'))
          .forEach((k) => localStorage.removeItem(k)),
      );
      await page.goto('/emenu');
      await page.getByTestId('emenu-start').click();
      for (const d of '8060') await page.getByTestId(`emenu-key-${d}`).click();
      await page.getByTestId('emenu-field-table').click();
      await page.getByTestId('emenu-key-clear').click();
      for (const d of '01') await page.getByTestId(`emenu-key-${d}`).click();
      await page.getByTestId('emenu-field-guests').click();
      await page.getByTestId('emenu-key-2').click();
      await page.getByTestId('emenu-ask-go').click();
      await expect(page.getByTestId('emenu-header')).toBeVisible();
      await page.getByTestId('emenu-add-1').click();
      await expect(page.getByTestId('emenu-options')).toBeVisible();
      await expect(page.getByTestId('emenu-option-required-辣度')).toBeVisible();
      await expect(page.getByTestId('emenu-options-add')).toBeDisabled();
      await page.getByTestId('emenu-option-特辣').click();
      await expect(page.getByTestId('emenu-options-add')).toContainText('44');
      await noScroll(page);
      await page.getByTestId('emenu-options-add').click();
      await page.getByTestId('emenu-add-2').click();
      await expect(page.getByTestId('emenu-swap-合成柠檬茶')).toBeVisible();
      await page.getByTestId('emenu-swap-option-合成柠檬茶-合成杨枝甘露').click();
      await expect(page.getByTestId('emenu-options-note')).toContainText('合成柠檬茶换合成杨枝甘露 +¥6');
      await noScroll(page);
      await page.getByTestId('emenu-options-add').click();
      await expect(page.getByTestId('emenu-order-count')).toHaveText('2');
      await page.getByTestId('emenu-order-open').click();
      await expect(page.getByTestId('emenu-cart-detail-9001:特辣')).toContainText('特辣 +¥2');
      await expect(page.getByTestId('emenu-cart-detail-9002:~9105>9107')).toContainText('合成柠檬茶换合成杨枝甘露 +¥6');
      await noScroll(page);
    } finally {
      if (!before.enabled) await send(page, 'put', '/api/admin/dining/rules', { enabled: false });
    }
  });
});

// ───────────── 合成数据（只读用例用，代替接口） ─────────────

/** 平板：合成的菜单（一页两道：要选做法的水煮鱼、可换菜的套餐），按手牌找客人、核对桌号；写请求一律掐掉 */
async function mockEmenu(page: Page) {
  const spec = (itemId: number, price: number, options: NonNullable<EmenuMenu['categories'][number]['pages'][number]['dishes'][number]>['specs'][number]['options']) => ({
    itemId,
    label: '',
    labelEn: '',
    price,
    state: 'ok' as const,
    remaining: null,
    options,
  });
  const view = (id: number, name: string, specs: ReturnType<typeof spec>[]) => ({
    id,
    name,
    nameEn: '',
    tagline: '',
    description: '',
    attrs: [],
    unit: '份',
    taglineEn: '',
    descriptionEn: '',
    attrsEn: [],
    unitEn: '',
    imageUrl: null,
    detailUrl: null,
    specs,
  });
  const menu: EmenuMenu = {
    serverTime: new Date().toISOString(),
    businessDate: '2026-11-20',
    enabled: true,
    rules: {
      footerText: 'COPYRIGHT©2026 汤崎 ALL RIGHTS RESERVED',
      avoidOptions: ['不加香菜'],
      serveOptions: ['即起'],
      idleMinutes: 0,
      offHours: 'hide',
      langSwitch: true,
      optionsEn: {},
      motion: true,
      requirePin: true,
      textSize: 'design',
      periods: [...DEFAULT_EMENU_PERIODS],
      coverUrl: null,
    },
    period: { ...DEFAULT_EMENU_PERIODS[1]!, end: DEFAULT_EMENU_PERIODS[2]!.start },
    nextChangeAt: null,
    categories: [
      {
        id: 1,
        name: '午餐',
        nameEn: 'LUNCH',
        periods: [],
        window: null,
        open: true,
        pages: [
          {
            layout: 'duo_row',
            title: '',
            titleEn: '',
            dishes: [
              view(1, '合成水煮鱼', [
                spec(9001, 4200, {
                  methods: [
                    { name: '微辣', group: '辣度', price: 0 },
                    { name: '特辣', group: '辣度', price: 200 },
                    { name: '免葱', group: '', price: 0 },
                  ],
                  groups: [{ name: '辣度', required: true }],
                  addons: [{ itemId: 9003, name: '合成加蛋', price: 300, state: 'ok', remaining: null }],
                }),
              ]),
              view(2, '合成午餐套餐', [
                spec(9002, 6800, {
                  methods: [],
                  groups: [],
                  addons: [],
                  swaps: [
                    {
                      itemId: 9105,
                      name: '合成柠檬茶',
                      quantity: 1,
                      state: 'ok',
                      choices: [
                        { itemId: 9106, name: '合成柚子水', priceDiff: 0, state: 'ok' },
                        { itemId: 9107, name: '合成杨枝甘露', priceDiff: 600, state: 'ok' },
                      ],
                    },
                  ],
                }),
              ]),
            ],
          },
        ],
      },
    ],
    later: [],
    tables: [],
  };
  await page.route('**/api/emenu/**', (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'GET') return route.abort();
    if (url.pathname === '/api/emenu/menu') return route.fulfill({ json: menu });
    if (url.pathname === '/api/emenu/guest') return route.fulfill({ json: { visitId: 1, tagCode: 'A8060', ordered: [], orderedTotal: 0 } });
    if (url.pathname === '/api/emenu/table') return route.fulfill({ json: { tableName: 'A01' } });
    return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '没有' } } });
  });
}

/** 平板页整页不出滚动条（舞台按 1024×768 等比缩放） */
const noScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
