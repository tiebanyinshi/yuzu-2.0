// 8.1.15《浴族系统需求汇总》块 B 浏览器验收（docs/DINING_V8115.md 第 8 节）：
//   桌台（8.3.25 起是新版，店主 2026-12-03 QM9、QM10；敲桌号选中、F 键做）：F7 并台 → 附台写明在主台结 → 主台 F8 结账核对一组都带上 →
//   接口结账 → 两桌待清台 → F9 清台；F8 设为维修（原因、预计恢复时间）→ F8 桌台历史 → F8 恢复使用；
//   台账：退菜带责任岗位（接口）→ 旧地址 /dining/voids 跳到台账的「退菜」，写原因、怎么批的、责任岗位、退菜率。
//   康美部只看得到水吧、果吧、只填房号找客人、厨房屏写「送到房」与整单备注的那一条是在旧版点单、厨房出品上测的，8.3.23 随旧版删了
//   （店主 2026-12-03 QM10）；服务端的规矩见 tests/dining-v8115.test.ts、tests/dining-v8115-orders.test.ts。
// 只在独立演示库跑（CI 的几套 seed 或 demo-prepare 都行）；账号：店主 linlan、前台 xiaozhou，密码 yuzu2026。
// 专用菜品、档口、桌台（E2E 8115 开头）留着下次沿用；开始时把这两张桌收拾成空闲，结束时退菜、撤销来访，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { DiningAdmin, TableSessionDetail, TablesAdmin, TablesBoard } from '../src/shared/dining';
import type { BoardTag } from '../src/shared/frontdesk';
import { ensureShift } from './shift';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const DISHES = [
  { name: 'E2E 8115 炒饭', category: 'E2E 8115 餐饮', price: 2800, station: 'E2E 8115 热菜', slot: 'restaurant:餐饮' },
  { name: 'E2E 8115 柠檬茶', category: 'E2E 8115 饮品', price: 1800, station: 'E2E 8115 水吧', slot: 'water:手作饮料' },
  { name: 'E2E 8115 果盘', category: 'E2E 8115 果吧', price: 3800, station: 'E2E 8115 果吧', slot: 'fruit' },
] as const;
const [RICE, TEA, FRUIT] = DISHES;
const MAIN = 'E2E 8115 甲';
const SUB = 'E2E 8115 乙';

async function login(page: Page, username: string, password = PASSWORD) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await passPortal(page);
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

/** 新版桌台：在整页唯一的输入框里敲字再回车（人手的速度，不当刷卡） */
async function typeEnter(page: Page, text: string) {
  await page.getByTestId('tables-input').focus();
  await page.keyboard.type(text, { delay: 90 });
  await page.keyboard.press('Enter');
}

const tileOf = async (page: Page, name: string) => (await getJson<TablesBoard>(page, '/api/dining/tables')).tables.find((t) => t.name === name)!;

/** 把两张桌收拾成空闲：开着的台退菜、拆台、撤台；待清台的清台；维修中的恢复（店主） */
async function resetTables(page: Page) {
  for (const name of [SUB, MAIN]) {
    const t = await tileOf(page, name);
    if (t.session) {
      const d = await getJson<TableSessionDetail>(page, `/api/dining/tables/sessions/${t.session.id}`);
      if (d.mergedInto) await send(page, 'post', `/api/dining/tables/sessions/${d.id}/split`, { clientKey: randomUUID() });
      for (const m of d.merged) await send(page, 'post', `/api/dining/tables/sessions/${m.sessionId}/split`, { clientKey: randomUUID() });
      for (const l of d.lines.filter((x) => x.status === 'active')) await send(page, 'post', `/api/dining/tables/lines/${l.id}/void`, { reason: 'E2E：收掉上次留下的' });
      await send(page, 'post', `/api/dining/tables/sessions/${d.id}/cancel`, { reason: 'E2E：收掉上次留下的' });
    }
  }
  for (const name of [MAIN, SUB]) {
    const t = await tileOf(page, name);
    if (t.state === 'dirty') await send(page, 'post', `/api/dining/tables/${t.id}/clear`, { clientKey: randomUUID() });
    if (t.state === 'maintenance') await send(page, 'post', `/api/dining/tables/${t.id}/restore`, { clientKey: randomUUID() });
  }
}

/** 店主：专用菜品、档口、点单分类、两张桌台；开启餐饮、桌台点单与「结账后先待清台」 */
async function prepare(page: Page) {
  for (const d of DISHES) {
    const items = (await getJson<{ items: { id: number; name: string; active: boolean }[] }>(page, '/api/catalog?all=1')).items;
    const old = items.find((i) => i.name === d.name);
    const body = { name: d.name, category: d.category, price: d.price };
    if (!old) await send(page, 'post', '/api/items', body);
    else if (!old.active) await send(page, 'put', `/api/items/${old.id}`, { ...body, active: true });
  }
  let admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
  for (const name of new Set(DISHES.map((d) => d.station))) {
    const old = admin.stations.find((s) => s.name === name);
    if (!old) admin = await send<DiningAdmin>(page, 'post', '/api/admin/dining/stations', { name });
    else if (!old.active) admin = await send<DiningAdmin>(page, 'put', `/api/admin/dining/stations/${old.id}`, { name, sortOrder: old.sortOrder, active: true });
  }
  const items = DISHES.map((d) => ({ id: admin.items.find((i) => i.name === d.name)!.id, stationId: admin.stations.find((s) => s.name === d.station)!.id, slot: d.slot }));
  await send(page, 'put', '/api/admin/dining/items', { items });
  await send(page, 'put', '/api/admin/dining/rules', { enabled: true, trackServed: true, warnMinutes: 15, tablesEnabled: true, voidFreeCents: 5000, clearAfterCheckout: true });
  let tables = await getJson<TablesAdmin>(page, '/api/admin/dining/tables');
  for (const [i, name] of [MAIN, SUB].entries()) {
    const old = tables.tables.find((x) => x.name === name);
    const body = { name, area: '散桌', seats: 4, sortOrder: 9200 + i, active: true };
    if (!old) tables = await send<TablesAdmin>(page, 'post', '/api/admin/dining/tables', body);
    else if (!old.active || old.area !== '散桌') tables = await send<TablesAdmin>(page, 'put', `/api/admin/dining/tables/${old.id}`, body);
  }
  await resetTables(page);
}

const itemId = async (page: Page, name: string) => (await getJson<DiningAdmin>(page, '/api/admin/dining')).items.find((i) => i.name === name)!.id;

test.describe('8.1.15 餐饮：桌台动作、台账退菜', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会改规则、写数据的流程只在门店电脑尺寸执行一次');
  test.setTimeout(240_000);

  test('并台 → 主台一起结 → 待清台 → 清台；维修 → 历史 → 恢复（新版桌台）', async ({ page }) => {
    await login(page, 'linlan');
    await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
    await prepare(page);
    await ensureShift(page);
    try {
      const open = async (name: string) => (await send<TableSessionDetail>(page, 'post', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: (await tileOf(page, name)).id, guests: 2 })).id;
      const main = await open(MAIN);
      const sub = await open(SUB);
      await send(page, 'post', `/api/dining/tables/sessions/${main}/orders`, { clientKey: randomUUID(), lines: [{ itemId: await itemId(page, RICE.name), quantity: 1 }], expectedTotal: RICE.price });
      await send(page, 'post', `/api/dining/tables/sessions/${sub}/orders`, { clientKey: randomUUID(), lines: [{ itemId: await itemId(page, TEA.name), quantity: 1 }], expectedTotal: TEA.price });

      // 8.3.25 起桌台是新版（店主 2026-12-03 QM9、QM10）：敲桌号选中、F 键做，就地问一句在右下（docs/FRONTLINE_TABLES.md）
      const ask = page.getByTestId('tables-ask');
      const recent = page.getByTestId('tables-recent');
      const tile = (name: string) => page.getByTestId(`tables-tile-${name}`);
      const pick = (label: RegExp) => page.getByTestId('ask-panel').getByRole('button', { name: label }).click();
      await page.goto('/crm/dining/tables');
      await expect(tile(MAIN)).toHaveAttribute('data-state', /^(eat|late)$/);

      // ① 选中甲、F7 并台：敲乙
      await typeEnter(page, MAIN);
      await expect(tile(MAIN)).toHaveAttribute('data-selected', 'true');
      await page.keyboard.press('F7');
      await expect(ask).toContainText(`并台：把哪桌并进 ${MAIN}`);
      await typeEnter(page, SUB);
      await expect(recent).toContainText(`${SUB} 已并入 ${MAIN}`);

      // ② 附台的格子写明在主台结；选中乙按 F9 也只说去主台
      await expect(tile(SUB)).toContainText(`并入 ${MAIN}，在那边结账`);
      await typeEnter(page, SUB);
      await page.keyboard.press('F9');
      await expect(page.getByText(`${SUB} 并入了 ${MAIN}，在主台结账、清台`).first()).toBeVisible();

      // ③ 主台结账：核对时一组都带上（甲 + 乙）；收款走接口（收款见 frontline-tables.spec.ts）
      await typeEnter(page, MAIN);
      await page.keyboard.press('F8');
      await pick(/^1\s*结账/);
      await expect(ask).toContainText(`结账 · ${MAIN} + ${SUB}`);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);
      await send(page, 'post', '/api/dining/tables/checkout', {
        clientKey: randomUUID(),
        sessionIds: [main, sub],
        expectedTotal: RICE.price + TEA.price,
        payments: [{ method: 'cash', amount: RICE.price + TEA.price }],
      });

      // ④ 两桌都待清台；甲 F9 清台回到空闲
      await page.reload();
      await expect(tile(MAIN)).toHaveAttribute('data-state', 'dirty');
      await expect(tile(SUB)).toHaveAttribute('data-state', 'dirty');
      await expect(tile(MAIN)).toContainText('按 F9 清台');
      await typeEnter(page, MAIN);
      await page.keyboard.press('F9');
      await expect(recent).toContainText(`${MAIN} 已清台`);
      await expect(tile(MAIN)).toHaveAttribute('data-state', 'free');

      // ⑤ 乙维修：原因与预计恢复时间（都必填），格子上写出来
      await typeEnter(page, SUB);
      await page.keyboard.press('F8');
      await pick(/设为维修/);
      await expect(ask).toContainText(`${SUB} · 设为维修`);
      await typeEnter(page, 'E2E 桌腿松了');
      await expect(ask).toContainText('预计什么时候恢复');
      await typeEnter(page, '明天 9:00');
      await expect(recent).toContainText(`${SUB} 设为维修中`);
      await expect(tile(SUB)).toHaveAttribute('data-state', 'fix');
      await expect(tile(SUB)).toContainText('E2E 桌腿松了');

      // ⑥ 历史：维修、结账、并台、开台都在；然后恢复使用
      await page.keyboard.press('F8');
      await pick(/桌台历史/);
      await expect(ask).toContainText(`${SUB} · 桌台历史`);
      for (const label of ['维修', '结账', '并台', '开台']) await expect(page.getByTestId('ask-panel'), label).toContainText(label);
      await expect(page.getByTestId('ask-panel')).toContainText(MAIN);
      await page.keyboard.press('Escape');
      await page.reload();
      await typeEnter(page, SUB);
      await page.keyboard.press('F8');
      await pick(/恢复使用/);
      await expect(recent).toContainText(`${SUB} 已恢复使用`);
      await expect(tile(SUB)).toHaveAttribute('data-state', 'free');
    } finally {
      await resetTables(page);
    }
  });

  test('退菜带责任岗位；旧地址跳到台账的「退菜」，写原因、怎么批的、责任岗位与退菜率', async ({ page }) => {
    await login(page, 'linlan');
    await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
    await prepare(page);
    const free = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit);
    const tag = free.at(-1)!.code;
    await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male', guestLabel: 'E2E 8115 退菜' }] });
    const visitId = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((t) => t.code === tag)!.visit!.id;
    try {
      await send(page, 'post', '/api/dining/orders', { clientKey: randomUUID(), visitId, lines: [{ itemId: await itemId(page, FRUIT.name), quantity: 1 }], expectedTotal: FRUIT.price });
      // 退菜的对话框原来在旧版点单页上，8.3.23 随旧版删了（店主 2026-12-03 QM10）：这里用接口退，带责任岗位（没带责任岗位不能退的规矩见 tests/dining-v8115.test.ts；
      // 新版点单、平板上菜的退菜见 frontline-order / frontline-tablet.spec.ts）
      const fruitLine = (await getJson<{ lines: { id: number; name: string; status: string }[] }>(page, `/api/frontdesk/visits/${visitId}`)).lines.find(
        (l) => l.name === FRUIT.name && l.status === 'active',
      )!;
      await send(page, 'post', `/api/frontdesk/lines/${fruitLine.id}/void`, { reason: 'E2E 果吧缺货', blame: 'fruit' });

      await page.goto('/crm/dining/voids');
      await expect(page).toHaveURL(/\/dining\/ledger\?type=voided/);
      await expect(page.getByTestId('dining-tab-voids')).toHaveCount(0);
      const row = page.getByTestId('dining-ledger').locator('tbody tr').filter({ hasText: FRUIT.name }).first();
      await expect(row).toContainText('E2E 果吧缺货');
      await expect(row).toContainText('小额直接退');
      await expect(row).toContainText('果吧');
      await expect(row).toHaveAttribute('data-kind', 'voided');
      await expect(page.getByTestId('dining-ledger-void-rate')).toContainText('%');
      // 换到「正常」：退了的不在
      await page.getByTestId('dining-ledger-type').getByRole('radio', { name: '正常' }).click();
      await expect(page).toHaveURL(/type=normal/);
      await expect(page.getByTestId('dining-ledger').locator('tbody tr').filter({ hasText: 'E2E 果吧缺货' })).toHaveCount(0);
    } finally {
      await page.request.post(`/api/frontdesk/visits/${visitId}/cancel`, { data: { reason: 'E2E：收尾' } });
    }
  });
});
