// 储值按每笔充值分开扣、分开退：启用以后的浏览器验收（docs/WALLET_LOTS.md 第 3、5 节）。
//   ① 收银台：客人充过两笔，结一张跨两笔的账（会员卡）→ 会员页退「最近一笔」；
//   ② 桌台：同样结一张跨两笔的账（会员储值）→ 会员页「全部结清」。
//   页面上的金额、扣款单的本金赠金、每笔充值剩多少、储值余额逐项核对。
// 启用不能撤回，而且启用以后每分钟的处理会给全部会员分批：只能在一次性库上跑，跑完整库删掉。
// playwright.config.ts 只在设了 E2E_WALLET_LOTS_DB（应用连的那个库）时收这个文件；库名不是 yuzu_verify_ 开头、不在本机的直接失败。
// 启用日期由用例直接写进库里：后台不让填今天以前的日期，跑法见 docs/TESTING.md。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { TableSessionDetail, TablesAdmin } from '../src/shared/dining';
import { formatYuan } from '../src/shared/money';
import { ensureDish, ensureStation } from './dish-fixture';
import { relaxRechargeMinimum } from './membership';
import { passPortal } from './portal';
import { ensureShift } from './shift';

const DB = process.env.E2E_WALLET_LOTS_DB ?? '';
const PASSWORD = 'yuzu2026';
const TABLE = 'E2E分批扣款桌';
const DISH = { name: 'E2E分批扣款套餐', price: 30_000 };

/** 只认本机的一次性库 */
function openDb() {
  const url = new URL(DB);
  if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !url.pathname.startsWith('/yuzu_verify_run_')) throw new Error('E2E_WALLET_LOTS_DB 只能是本机的一次性库（yuzu_verify_run_ 开头）');
  return postgres(DB, { max: 1, onnotice: () => undefined });
}

async function get<T>(page: Page, url: string): Promise<T> {
  const r = await page.request.get(url);
  expect(r.ok(), `${url} → ${r.status()} ${await r.text()}`).toBe(true);
  return (await r.json()) as T;
}
async function send<T>(page: Page, method: 'post' | 'put', url: string, data: unknown): Promise<T> {
  const r = await page.request[method](url, { data });
  expect(r.ok(), `${url} → ${r.status()} ${await r.text()}`).toBe(true);
  return (await r.json()) as T;
}

let seq = 0;
async function newMember(page: Page, name: string) {
  const phone = `193${String(Date.now() + seq++).slice(-8)}`;
  return { ...(await send<{ id: number }>(page, 'post', '/api/members', { name, phone })), name };
}
const recharge = (page: Page, memberId: number, paidAmount: number, bonusAmount: number) =>
  send(page, 'post', '/api/recharges', { idempotencyKey: randomUUID(), memberId, planId: null, paidAmount, bonusAmount, bonusMode: 'custom', paymentMethod: 'cash', paymentConfirmed: true });

/** 每笔充值按先后：本金剩多少、赠金剩多少、赠金花掉多少 */
const lotsOf = async (sql: postgres.Sql, id: number) =>
  (
    await sql<{ principal: number; bonus: number; used: number }[]>`
      SELECT w.principal_left::int AS principal, w.bonus_used::int AS used,
             coalesce((SELECT sum(b.remaining) FROM bonus_lots b WHERE b.wallet_lot_id = w.id), 0)::int AS bonus
      FROM wallet_lots w WHERE w.member_id = ${id} ORDER BY w.occurred_at, w.id`
  ).map((l) => [l.principal, l.bonus, l.used]);
const spentOf = async (sql: postgres.Sql, id: number) => {
  const [c] = await sql<
    { principal: number; bonus: number }[]
  >`SELECT principal_amount::int AS principal, bonus_amount::int AS bonus FROM consumptions WHERE member_id = ${id} ORDER BY id DESC LIMIT 1`;
  return c;
};

/** 会员页退储值：选退法与原因，核对大字与说明，店主授权，等退完 */
async function refund(page: Page, member: { id: number; name: string }, mode: string, out: number, note: string[]) {
  await page.goto(`/crm?m=${member.id}`);
  await page.getByTestId('member-account').getByTestId('member-refund-open').click();
  const dialog = page.getByRole('dialog').filter({ hasText: '退储值' });
  await dialog.getByText(mode, { exact: true }).click();
  // 说明文字跟着算法走：门店原因花掉的赠金不扣，客人原因「充 − 花」
  await dialog.getByTestId('lot-refund-reason').selectOption('门店停业');
  await expect(dialog).toContainText('退的钱 = 这笔还剩的本金。门店原因，花掉的赠金不扣');
  await expect(dialog.getByTestId('lot-refund-lots')).toContainText('不扣）');
  await dialog.getByTestId('lot-refund-reason').selectOption('个人原因');
  await expect(dialog).toContainText('退的钱 = 充的钱 − 花在这笔上的钱。');
  await expect(dialog.getByTestId('lot-refund-out')).toHaveText(formatYuan(out));
  for (const t of note) await expect(dialog.getByTestId('lot-refund-note-line')).toContainText(t);
  await expect(dialog.getByTestId('member-refund-drawer')).not.toHaveValue('');
  await dialog.getByTestId('member-refund-submit').click();
  const other = page.getByTestId('authorize-other');
  await expect(page.getByTestId('authorize-submit')).toBeVisible();
  if (await other.isVisible()) await other.click();
  await page.fill('#authorize-username', 'linlan');
  await page.fill('#authorize-password', PASSWORD);
  await page.getByTestId('authorize-submit').click();
  await expect(page.getByText('已退储值').first()).toBeVisible();
  await expect(page.getByTestId('member-refund-list')).toContainText(formatYuan(out));
}

test.describe('储值按每笔充值分开扣、分开退（启用以后）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会改数据的流程只在门店电脑尺寸执行一次');
  test.setTimeout(60_000);
  relaxRechargeMinimum();
  let sql: postgres.Sql;

  test.beforeAll(async () => {
    sql = openDb();
    await sql`INSERT INTO settings (key, value) VALUES ('wallet_lots_from', '"2020-01-01"'::jsonb) ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  });
  test.afterAll(async () => {
    await sql.end();
  });
  test.beforeEach(async ({ page }) => {
    await page.goto('/login');
    await page.fill('#username', 'linlan');
    await page.fill('#password', PASSWORD);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await passPortal(page);
    await ensureShift(page);
    // 按比例扣：跨两笔时各算各的，和整个钱包一起算的结果不一样
    await send(page, 'put', '/api/settings', { deductionRule: 'proportional', rechargeSpendPct: null });
  });

  test('收银台：会员卡结一张跨两笔充值的账，再退最近一笔', async ({ page }) => {
    const member = await newMember(page, 'E2E 分批收银');
    const board = await get<{ tags: { code: string; zone: string; kind: string; active: boolean; locked: boolean; serviceStatus: string; visit: unknown }[] }>(page, '/api/frontdesk/board');
    const tag = board.tags.filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)[0]!.code;
    const { visits } = await send<{ visits: { id: number }[] }>(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male' }] });
    const visitId = visits[0]!.id;
    await send(page, 'post', `/api/frontdesk/visits/${visitId}/member`, { via: 'new_member', memberId: member.id });
    const { totalAmount: due } = await get<CheckoutPreview>(page, `/api/frontdesk/checkout-preview?ids=${visitId}`);
    expect(due).toBeGreaterThan(5_000);

    // 第一笔比应收少 ¥50、没有赠金；第二笔 400 送 100：差的 ¥50 按 4 比 1 从第二笔扣，本金 40、赠金 10
    await recharge(page, member.id, due - 5_000, 0);
    await recharge(page, member.id, 40_000, 10_000);

    await page.goto('/crm/cashier');
    await expect(page.getByTestId('desk-stats')).toBeVisible();
    await page.keyboard.type(tag, { delay: 60 });
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('bill-tag')).toHaveText(tag);
    await page.keyboard.press('F12');
    await expect(page.getByTestId('pay-dock')).toBeVisible();
    await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(due));
    await page.locator('[data-testid="pay-methods"] [data-pay="wallet"]').click();
    await page.getByTestId('cashier-search').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('settle-summary')).toContainText(formatYuan(due));
    await expect(page.getByTestId('settle-summary')).toHaveAttribute('data-ripe', 'true');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('pay-done-amount')).toHaveText(formatYuan(due));

    expect(await spentOf(sql, member.id)).toEqual({ principal: due - 1_000, bonus: 1_000 });
    expect(await lotsOf(sql, member.id)).toEqual([
      [0, 0, 0],
      [36_000, 9_000, 1_000],
    ]);

    // 最近一笔：充 400、花了 50 → 退 350；花掉的赠金 10 转收入，没用完的赠金 90 作废
    await refund(page, member, '退最近一笔', 35_000, [`没用完的赠金 ${formatYuan(9_000)} 作废`, `剩下的本金 ${formatYuan(1_000)} 转收入`, `还剩 ${formatYuan(0)}`]);
    expect(await lotsOf(sql, member.id)).toEqual([
      [0, 0, 0],
      [0, 0, 1_000],
    ]);
    expect(await get(page, `/api/members/${member.id}`)).toMatchObject({ principalBalance: 0, bonusBalance: 0 });
  });

  test('桌台：会员储值结一张跨两笔充值的账，再全部结清', async ({ page }) => {
    const member = await newMember(page, 'E2E 分批桌台');
    await send(page, 'put', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true });
    const area = '休闲水吧区'; // 不用手牌、桌台结账的一区
    const tables = (await get<TablesAdmin>(page, '/api/admin/dining/tables')).tables;
    if (!tables.some((t) => t.name === TABLE)) await send(page, 'post', '/api/admin/dining/tables', { name: TABLE, area, seats: 4 });
    const itemId = await ensureDish(page.request, { ...DISH, stationId: await ensureStation(page.request, 'E2E分批扣款档口'), slot: 'restaurant:餐饮' });
    const tableId = (await get<TablesAdmin>(page, '/api/admin/dining/tables')).tables.find((t) => t.name === TABLE)!.id;
    // 第一笔 200、没有赠金；第二笔 400 送 100：吃了 300，差的 100 按 4 比 1 从第二笔扣，本金 80、赠金 20
    await recharge(page, member.id, 20_000, 0);
    await recharge(page, member.id, 40_000, 10_000);
    const s = await send<TableSessionDetail>(page, 'post', '/api/dining/tables/open', { clientKey: randomUUID(), tableId, guests: 2, memberId: member.id });
    await send(page, 'post', `/api/dining/tables/sessions/${s.id}/orders`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal: DISH.price });

    await page.goto('/crm/dining/tables');
    await expect(page.getByTestId(`tables-tile-${TABLE}`)).toHaveAttribute('data-state', /^(open|eat|late)$/);
    await page.getByTestId('tables-input').focus();
    await page.keyboard.type(TABLE);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId(`tables-line-${DISH.name}`)).toBeVisible();
    await page.keyboard.press('F8');
    await page
      .getByTestId('ask-panel')
      .getByRole('button', { name: /^1\s*结账/ })
      .click();
    const ask = page.getByTestId('tables-ask');
    await expect(ask).toContainText(`结账 · ${TABLE} · ${formatYuan(DISH.price)}`);
    await page.getByRole('button', { name: `会员储值（${member.name}）` }).click();
    await expect(page.getByTestId('tables-recent')).toContainText(`${TABLE} 已结账`);
    await send(page, 'post', `/api/dining/tables/${tableId}/clear`, { clientKey: randomUUID() }); // 清台：同一个库再跑一次还能开台

    expect(await spentOf(sql, member.id)).toEqual({ principal: 28_000, bonus: 2_000 });
    expect(await lotsOf(sql, member.id)).toEqual([
      [0, 0, 0],
      [32_000, 8_000, 2_000],
    ]);

    // 结清以前再充一笔 100：第二笔退 300（充 400 花 100），第三笔没花过退 100
    await recharge(page, member.id, 10_000, 0);
    await refund(page, member, '全部结清', 40_000, [`没用完的赠金 ${formatYuan(8_000)} 作废`, `剩下的本金 ${formatYuan(2_000)} 转收入`, `还剩 ${formatYuan(0)}`]);
    expect(await lotsOf(sql, member.id)).toEqual([
      [0, 0, 0],
      [0, 0, 2_000],
      [0, 0, 0],
    ]);
    expect(await get(page, `/api/members/${member.id}`)).toMatchObject({ principalBalance: 0, bonusBalance: 0 });
  });
});
