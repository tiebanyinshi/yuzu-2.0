// v0.7.28 ⑨ 浏览器验收：按钱箱交班（N11）。后台「经营规则」切到按钱箱交班 → 交班页选钱箱开班 → 别人加入、他的收款记进这个钱箱 →
// 交班表列出当班的人与各人经办 → 交班 → 切回按人交班。依赖演示数据（仅独立演示库）；账号：店主 linlan、店员 ajie，密码 yuzu2026。
// 交班方式是全店的规则：用例结束（含失败）时切回按人交班，之后的用例照旧按人开班（浏览器验收串行执行）。可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page, type Request } from '@playwright/test';
import type { ShiftRecord } from '../src/shared/checkout';
import { DEFAULT_OUTLET_GROUPS, type DiningAdmin } from '../src/shared/dining';
import type { FrontdeskBoard } from '../src/shared/frontdesk';
import { getJson } from './api';
import { closeOrderTable, ensureOrderTable, orderAtTable } from './dining-table';
import { ensureDish, ensureStation, offDish, offStation } from './dish-fixture';
import { refreshOnReturn } from './refresh-on-return';
import { loginToMain as login } from './portal';
import { closeShiftAtExpected } from './shift';

const PASSWORD = 'yuzu2026';

/**
 * 这个账号此刻在班上（之前的用例或上次中断留下的）：按应有现金交掉（店主可以替别人交，钱箱上别人也一起离开）；
 * leaveOnly 时按钱箱交班的只离开钱箱
 */
async function offShift(req: APIRequestContext, leaveOnly = false) {
  const s = ((await (await req.get('/api/shifts/current')).json()) as { shift: ShiftRecord | null }).shift;
  if (!s) return;
  if (s.drawerName && leaveOnly) {
    expect((await req.post(`/api/shifts/${s.id}/leave`, { data: {} })).ok()).toBe(true);
    return;
  }
  const res = await closeShiftAtExpected(req, s, 'E2E：清理未交的班');
  expect(res.ok(), await res.text()).toBe(true);
}

// 用一笔等额港元结账，不找零，人民币应有数保持不变。
async function takeHkd(page: Page) {
  const { tags, rules } = await getJson<FrontdeskBoard>(page, '/api/frontdesk/board');
  const tag = tags.find((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)!;
  const types = await getJson<{ id: number; isDefault: boolean; active: boolean }[]>(page, '/api/frontdesk/ticket-types');
  const ticket = types.find((t) => t.isDefault && t.active)!;
  const checkin = await page.request.post('/api/frontdesk/checkins', { data: { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: 'male', ticketTypeId: ticket.id }] } });
  expect(checkin.ok(), await checkin.text()).toBe(true);
  const id = ((await checkin.json()) as { visits: { id: number }[] }).visits[0]!.id;
  const { totalAmount } = await getJson<{ totalAmount: number }>(page, `/api/frontdesk/checkout-preview?ids=${id}`);
  const ratePpm = 1_000_000;
  const rate = async (hkdRatePpm: number | null) => expect((await page.request.put('/api/frontdesk/rules', { data: { hkdRatePpm } })).ok()).toBe(true);
  try {
    await rate(ratePpm);
    const payments = [{ method: 'cash', amount: totalAmount, hkd: { tendered: totalAmount, ratePpm } }];
    const paid = await page.request.post('/api/frontdesk/checkouts', { data: { clientKey: randomUUID(), visitIds: [id], expectedTotal: totalAmount, payments } });
    expect(paid.ok(), await paid.text()).toBe(true);
    return totalAmount;
  } finally {
    await rate(rules.hkdRatePpm);
  }
}

/** 已开班，重新打开页面没有缓存。断开首查和原有重试，恢复后只许读回原班。 */
async function checkShiftRecovery(page: Page, shiftNo: string, phone: string) {
  const writes: string[] = [];
  const watchWrite = (r: Request) => {
    if (r.method() !== 'GET' && /\/api\/(shifts|recharges)\b/.test(r.url())) writes.push(r.url());
  };
  page.on('request', watchWrite);
  const current = '**/api/shifts/current';
  const list = '**/api/shifts?date=*';
  const retry = (title: string) => page.getByRole('alert').filter({ hasText: title }).getByRole('button', { name: '重试' });
  const retryCurrent = retry('当前班次加载失败');

  await page.route(current, (r) => r.abort('connectionreset'));
  await page.goto('/crm');
  await page.getByLabel('搜索会员').fill(phone);
  await page.getByRole('option').filter({ hasText: 'E2E 钱箱' }).first().click();
  await page.getByRole('button', { name: /^充值(\s|$)/ }).click();
  await page.getByText('自定义金额').click();
  await page.fill('#paid', '5000');
  await expect(retryCurrent).toBeVisible();
  await expect(page.getByTestId('shift-gate')).toHaveCount(0);
  await page.unroute(current);
  const recovered = page.waitForResponse(current);
  await retryCurrent.click();
  expect((await (await recovered).json()).shift.shiftNo).toBe(shiftNo);
  await expect(retryCurrent).toHaveCount(0);
  await expect(page.locator('#paid')).toHaveValue('5000');
  await page.getByRole('button', { name: '关闭' }).first().click();
  await expect(page.locator('#paid')).toHaveCount(0);

  let reads = 0;
  await page.route(current, (r) => {
    reads++;
    return r.abort('connectionreset');
  });
  await page.route(list, (r) => r.abort('connectionreset'));
  await page.goto('/crm/shift');
  const retryList = retry('今天的班次加载失败');
  await expect(retryCurrent).toBeVisible();
  await expect(retryList).toBeVisible();
  expect(reads).toBe(3);
  await expect(page.getByTestId('shift-start')).toHaveCount(0);
  await expect(page.getByText('今天还没有班次')).toHaveCount(0);
  await page.unroute(current);
  await page.unroute(list);
  await retryCurrent.click();
  await expect(page.getByTestId('shift-open')).toContainText(shiftNo);
  await retryList.click();
  await expect(page.getByTestId('shift-list')).toContainText(shiftNo);
  page.off('request', watchWrite);
  expect(writes).toEqual([]);
}

test('按钱箱交班：后台切换 → 选钱箱开班 → 别人加入、收款记进来 → 交班 → 切回按人交班', async ({ page, playwright, baseURL }, info) => {
  test.skip(info.project.name !== '门店电脑', '写数据的只在门店电脑尺寸执行一次');
  await login(page, 'linlan');
  const ajie = await playwright.request.newContext({ baseURL });
  expect((await ajie.post('/api/auth/login', { data: { username: 'ajie', password: PASSWORD } })).ok()).toBe(true);
  try {
    await offShift(ajie, true);
    await offShift(page.request);

    // ① 后台「经营规则」：交班方式切到按钱箱交班（用已有的 1 号钱箱，不新增：钱箱不能删）
    // 8.0.17：「交班方式」是门店基本规则的一个页签
    await page.goto('/admin/rules/shift');
    const card = page.getByTestId('shift-mode-card');
    await card.getByRole('radio', { name: '按钱箱交班' }).click();
    if ((await card.getByRole('radio', { name: '启用' }).first().getAttribute('aria-checked')) !== 'true') {
      await card.getByRole('radio', { name: '启用' }).first().click();
    }
    // 上次中断时可能已经是按钱箱交班（没有改动时保存按钮是灰的）
    if (await card.getByTestId('shift-mode-save').isEnabled()) {
      await card.getByTestId('shift-mode-save').click();
      await expect(page.getByText('交班方式：按钱箱交班')).toBeVisible();
    }
    const k1 = ((await (await page.request.get('/api/settings')).json()) as { cashDrawers: { key: string; label: string }[] }).cashDrawers[0]!;
    // 上次中断时 1 号钱箱可能还开着班：店主替交掉
    const board = (await (await page.request.get('/api/shifts/drawers')).json()) as { drawers: { key: string; shift: { id: number } | null }[] };
    const left = board.drawers.find((d) => d.key === k1.key)?.shift;
    if (left) {
      const s = (await (await page.request.get(`/api/shifts/${left.id}`)).json()) as ShiftRecord;
      expect((await closeShiftAtExpected(page.request, s, 'E2E：清理上次中断留下的钱箱班次')).ok()).toBe(true);
    }

    // ② 交班页：选钱箱、登记备用金、开班
    await page.clock.install();
    await page.route('**/api/shifts/drawers', (r) => r.abort('connectionreset'));
    await page.goto('/crm/shift');
    const failed = page.getByRole('alert').filter({ hasText: '钱箱信息加载失败' });
    await expect(failed).toBeVisible();
    await expect(page.getByTestId('shift-start-submit')).toHaveCount(0);
    await expect(page.getByTestId('shift-join-submit')).toHaveCount(0);
    await page.unroute('**/api/shifts/drawers');
    await failed.getByRole('button', { name: '重试' }).click();
    await page.getByTestId('shift-drawer').selectOption(k1.key);
    await page.getByTestId('shift-opening-cash').fill('200');
    const started = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/api/shifts'));
    await page.getByTestId('shift-start-submit').click();
    const open = page.getByTestId('shift-open');
    await expect(open).toContainText(k1.label);
    await expect(page.getByTestId('shift-members')).toContainText('林岚');

    // 复用下方充值的会员，避免和其他页面用例抢同一个会员的充值占用。
    const phone = `194${String(Date.now()).slice(-8)}`;
    const m = (await (await ajie.post('/api/members', { data: { name: `E2E 钱箱 ${phone.slice(-4)}`, phone } })).json()) as { id: number };
    const first = (await (await started).json()) as ShiftRecord;
    await checkShiftRecovery(page, first.shiftNo, phone);

    // 另一端在确认期间交班并用同一个钱箱重新开班，页面直接从上一班刷新到下一班。
    const cash = page.getByTestId('shift-counted-cash');
    const note = page.getByLabel('交班备注');
    const refresh = () => refreshOnReturn(page, (url) => url.endsWith('/api/shifts/current'));
    await cash.fill('201');
    await note.fill('上一班多一元');
    // 已有班次刷新失败，实点和备注留在原班。拒绝只发生一次，不额外等待退避。
    await page.route('**/api/shifts/current', (r) => r.fulfill({ status: 403, json: {} }), { times: 1 });
    await page.clock.fastForward(30_000);
    await page.getByRole('alert').filter({ hasText: '当前班次刷新失败' }).getByRole('button', { name: '重试' }).click();
    await expect(page.getByText('当前班次刷新失败')).toHaveCount(0);
    await expect(cash).toHaveValue('201');
    await expect(note).toHaveValue('上一班多一元');
    await page.getByTestId('shift-reveal').click();
    await expect(page.getByTestId('shift-reveal-confirm')).toBeVisible();
    await refresh();
    await expect(page.getByTestId('shift-reveal-summary')).toContainText('¥201.00');
    await expect(note).toHaveValue('上一班多一元');
    await offShift(page.request);
    const next = await page.request.post('/api/shifts', { data: { openingCash: 20000, drawer: k1.key } });
    expect(next.ok(), await next.text()).toBe(true);
    const shift = (await next.json()) as ShiftRecord;
    await refresh();
    await expect(open).toContainText(shift.shiftNo);
    await expect(page.getByTestId('shift-reveal-confirm')).toHaveCount(0);
    await expect(cash).toHaveValue('');
    await expect(note).toHaveValue('');
    await expect(page.getByTestId('shift-reveal')).toBeDisabled();

    // ③ 阿杰加入同一个钱箱，他的现金充值记到这个钱箱的班次
    expect((await ajie.post(`/api/shifts/${shift.id}/join`, { data: {} })).ok()).toBe(true);
    const body = { idempotencyKey: randomUUID(), memberId: m.id, planId: null, paidAmount: 500000, bonusAmount: 0, bonusMode: 'auto', paymentMethod: 'cash', paymentConfirmed: true };
    let r = await ajie.post('/api/recharges', { data: body });
    if (r.status() === 409) {
      const err = (await r.json()) as { error: { code: string; details?: { bonusCents?: number } } };
      expect(err.error.code).toBe('BONUS_CHANGED');
      r = await ajie.post('/api/recharges', { data: { ...body, idempotencyKey: randomUUID(), bonusAmount: err.error.details!.bonusCents } });
    }
    expect(r.ok(), await r.text()).toBe(true);
    await refresh();
    await expect(page.getByTestId('shift-members')).toContainText('阿杰');
    // 交班盲点默认开（CX72）：各人经办的金额在提交实点以后才显示（第 ④ 步再看）
    await expect(page.getByTestId('shift-operators')).toHaveCount(0);
    // 阿杰离开钱箱：班次照常开着
    expect((await ajie.post(`/api/shifts/${shift.id}/leave`, { data: {} })).ok()).toBe(true);
    const hkd = await takeHkd(page);
    await refresh();
    await expect(page.getByTestId('shift-members')).toContainText('阿杰');
    await expect(open).toContainText('当班中');

    // ④ 交班：港元短一仙，人民币实点 = 应有（备用金 200 + 阿杰收的现金 5,000）。交班盲点默认开（CX72）：先提交实点，才显示差额
    await cash.fill('5200');
    await page.getByTestId('shift-counted-hkd').fill(((hkd - 1) / 100).toFixed(2));
    await expect(page.getByTestId('shift-blind')).toBeVisible();
    await page.getByTestId('shift-reveal').click();
    // 提交实点前再确认一次（S2 流程测试 #7）：写着实点金额，确认了才提交
    await expect(page.getByTestId('shift-reveal-summary')).toContainText('¥5,200.00');
    await page.getByTestId('shift-reveal-confirm').click();
    await expect(page.getByTestId('shift-diff')).toContainText('与应有一致');
    const shortage = '港元短款 HK$0.01';
    await expect(page.getByTestId('shift-diff-hkd')).toContainText(shortage);
    await expect(page.getByTestId('shift-operators')).toContainText('阿杰');
    await page.getByTestId('shift-close').click();
    await expect(page.getByText(/已交班 BC/)).toBeVisible();
    await expect(page.locator('[data-mo-out="toast"]').filter({ hasText: shift.shiftNo })).toContainText(shortage);
    const row = page.getByTestId('shift-list').getByRole('button').filter({ hasText: shift.shiftNo });
    await expect(row).toContainText(`${k1.label}（林岚、阿杰）`);
    await expect(row).toContainText(shortage);
    await expect(row).not.toContainText('现金一致');
    // 交完留下「已交班」一块、只有一份（2026-12-31：清单刷新前两块用同一个 key，画成过两份），里面就能打交班表
    await expect(page.getByTestId('shift-closed')).toHaveCount(1);
    await expect(page.getByTestId('shift-closed')).toContainText(shortage);
    await expect(page.getByTestId('shift-closed-print')).toBeVisible();
    await page.goto(`/print/shift/${shift.id}`);
    await expect(page.getByTestId('print-shift-conclusion')).toHaveText(shortage);
    await expect(page.getByTestId('print-shift')).not.toContainText('代交');

    // ⑤ 阿杰重新开同一钱箱，林岚没加入，代交时提示和交班表都写清谁交的。
    const reopened = await ajie.post('/api/shifts', { data: { drawer: k1.key, openingCash: 0 } });
    expect(reopened.ok(), await reopened.text()).toBe(true);
    const delegatedShift = (await reopened.json()) as ShiftRecord;
    await page.goto('/crm/shift');
    await page.getByTestId(`shift-behalf-${delegatedShift.shiftNo}`).click();
    await expect(page.getByTestId('shift-behalf')).toContainText('打印的交班表上写「代交：林岚」');
    const record = await getJson<ShiftRecord>(page, `/api/shifts/${delegatedShift.id}`);
    expect((await closeShiftAtExpected(page.request, record, 'E2E：替同事交班')).ok()).toBe(true);
    await page.goto(`/print/shift/${delegatedShift.id}`);
    await expect(page.getByTestId('print-shift-members')).toContainText('阿杰');
    await expect(page.getByTestId('print-shift')).toContainText(/代交\s*林岚/);
  } finally {
    // 交班方式是全店的规则：切回按人交班，之后的用例照旧；中途失败留下的钱箱班次交掉
    await offShift(ajie, true);
    await offShift(page.request);
    expect((await page.request.put('/api/settings', { data: { shiftMode: 'person' } })).ok()).toBe(true);
    await ajie.dispose();
  }
});

/** 收一位客人的现金（票价原价），返回结账单 */
async function cashSale(req: APIRequestContext) {
  const read = async <T>(url: string) => {
    const r = await req.get(url);
    expect(r.ok(), await r.text()).toBe(true);
    return (await r.json()) as T;
  };
  const { tags } = await read<FrontdeskBoard>('/api/frontdesk/board');
  const tag = tags.find((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)!;
  const checkin = await req.post('/api/frontdesk/checkins', { data: { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: 'male' }] } });
  expect(checkin.ok(), await checkin.text()).toBe(true);
  const id = ((await checkin.json()) as { visits: { id: number }[] }).visits[0]!.id;
  const { totalAmount } = await read<{ totalAmount: number }>(`/api/frontdesk/checkout-preview?ids=${id}`);
  const paid = await req.post('/api/frontdesk/checkouts', { data: { clientKey: randomUUID(), visitIds: [id], expectedTotal: totalAmount, payments: [{ method: 'cash', amount: totalAmount }] } });
  expect(paid.ok(), await paid.text()).toBe(true);
  return (await paid.json()) as { id: number; totalAmount: number };
}

// 试营业前排查（2026-12-31，din5-1）：没开班就从桌台结账，光标要先落在备用金框里。原来停在弹窗外框上，敲的 500 哪也没进、回车没反应，班开不成
test('没开班时从桌台结账：光标就在备用金框，敲完回车开班，接着收得了款', async ({ page, playwright, baseURL }, info) => {
  test.skip(info.project.name !== '门店电脑', '会开台、开班、收款，只在门店电脑尺寸执行一次');
  const TABLE = 'E2E开班桌';
  const STATION = 'E2E开班档口';
  const owner = await playwright.request.newContext({ baseURL });
  expect((await owner.post('/api/auth/login', { data: { username: 'linlan', password: PASSWORD } })).ok()).toBe(true);
  await login(page, 'zhangjl');
  const dish = { name: 'E2E开班汤面', category: 'E2E 开班', price: 3000 };
  let dishId = 0;
  // 结完账的桌待清台：不清掉，同一个库再跑一次开不了台
  const clearTable = async () => {
    const t = ((await (await owner.get('/api/dining/tables')).json()) as { tables: { id: number; name: string; state: string }[] }).tables.find((x) => x.name === TABLE);
    if (t?.state === 'dirty') expect((await owner.post(`/api/dining/tables/${t.id}/clear`, { data: { clientKey: randomUUID() } })).ok()).toBe(true);
  };
  try {
    await offShift(page.request);
    await clearTable();
    const admin = (await (await owner.get('/api/admin/dining')).json()) as DiningAdmin;
    const stationId = await ensureStation(owner, STATION);
    dishId = await ensureDish(owner, { ...dish, stationId, slot: `restaurant:${admin.rules.outletGroups.restaurant[0] ?? DEFAULT_OUTLET_GROUPS.restaurant[0]}` });
    const table = await ensureOrderTable(owner, TABLE);
    await orderAtTable(owner, table.sessionId, [{ itemId: dishId, quantity: 1 }], dish.price);

    await page.goto('/crm/dining/tables');
    await page.getByTestId(`tables-tile-${TABLE}`).click();
    await page.keyboard.press('F8');
    const ask = page.getByTestId('ask-panel');
    await ask.getByRole('button', { name: /^1\s*结账/ }).click();
    await ask.getByRole('button', { name: /打开柚子的结账面板/ }).click();
    const dialog = page.getByRole('dialog', { name: '桌台结账' });
    await expect(dialog.getByTestId('shift-opening-cash')).toBeFocused();
    // 照店员的做法直接敲，不点格子
    await page.keyboard.type('500', { delay: 120 });
    await page.keyboard.press('Enter');
    await expect(dialog.getByTestId('shift-opening-cash')).toHaveCount(0);
    expect((await getJson<{ shift: ShiftRecord | null }>(page, '/api/shifts/current')).shift?.openingCash).toBe(50000);
    await dialog.getByTestId('pay-add-cash').click();
    await dialog.getByTestId('checkout-submit').click();
    await expect(page.getByRole('dialog', { name: /已结清/ })).toBeVisible();
    await page.getByTestId('checkout-finish').click();
  } finally {
    await closeOrderTable(owner, TABLE);
    await clearTable();
    if (dishId) await offDish(owner, dishId);
    await offStation(owner, STATION);
    const t = ((await (await owner.get('/api/admin/dining/tables')).json()) as { tables: { id: number; name: string; area: string; seats: number }[] }).tables.find((x) => x.name === TABLE);
    if (t) await owner.put(`/api/admin/dining/tables/${t.id}`, { data: { name: t.name, area: t.area, seats: t.seats, active: false } });
    await offShift(page.request);
    await owner.dispose();
  }
});

// 试营业前排查（2026-12-31）：当班的人和值班经理交班时会卡住的几处，走一遍。值班经理 zhangjl 全程不开班。
//   · 收银申请：批反结账时选现金从哪个钱箱退，默认原收款那个班——原来要批准人先开班，钱却记到他自己班上；
//   · 上一位没交班就走了：在「今天的班次」里替他交——原来只有接口能交，页面上没有入口；
//   · 报了实点还没交班又收了现金：那次作废、重新点——原来只能拿旧的数交班，必记一笔假短款；
//   · 交完就能打交班表，作废过的实点列在班次里。
test('按人交班：批收银申请选钱箱 → 替人交班 → 报了实点又收现金重新点 → 打交班表', async ({ page, playwright, baseURL }, info) => {
  test.skip(info.project.name !== '门店电脑', '写数据的只在门店电脑尺寸执行一次');
  const yuan = (cents: number) => (cents / 100).toFixed(2);
  const ajie = await playwright.request.newContext({ baseURL });
  expect((await ajie.post('/api/auth/login', { data: { username: 'ajie', password: PASSWORD } })).ok()).toBe(true);
  await page.clock.install();
  await login(page, 'zhangjl');
  try {
    await offShift(ajie);
    await offShift(page.request);
    const opened = await ajie.post('/api/shifts', { data: { openingCash: 10000 } });
    expect(opened.ok(), await opened.text()).toBe(true);
    const shift = (await opened.json()) as ShiftRecord;
    const first = await cashSale(ajie);
    const asked = await ajie.post('/api/cashier-requests', { data: { clientKey: randomUUID(), kind: 'void', checkoutId: first.id, reason: 'E2E：收款方式记错' } });
    expect(asked.ok(), await asked.text()).toBe(true);
    const { requestNo } = (await asked.json()) as { requestNo: string };

    // ① 没开班的值班经理批反结账：默认选原收款那个班，不用自己先开班；退的现金扣在收银员班上
    await page.goto('/crm/cashier-requests');
    const card = page.getByTestId(`cashier-request-${requestNo}`);
    await expect(card.getByTestId(`refund-drawer-${shift.shiftNo}`)).toHaveAttribute('aria-checked', 'true');
    await expect(card.getByTestId('shift-start-submit')).toHaveCount(0);
    await card.getByTestId('request-approve').click();
    await expect(page.getByText(`已批准 ${requestNo}`)).toBeVisible();
    const after = await getJson<ShiftRecord>(page, `/api/shifts/${shift.id}`);
    expect(after.summary.cash).toMatchObject({ checkout: first.totalAmount, refund: first.totalAmount, expected: 10000 });

    // ② 收银员没交班就走了：值班经理在今天的班次里替他交，写明替谁，盲点照样先报实点
    await page.goto('/crm/shift');
    await page.getByTestId(`shift-behalf-${shift.shiftNo}`).click();
    const behalf = page.getByTestId('shift-behalf');
    await expect(behalf).toContainText('替阿杰交班');
    // 交班表上印的「交班人 你（代 他）」，面板上照实写（原来还写「打印的交班表上不写」）
    await expect(behalf).toContainText('打印的交班表上写「交班人 张经理（代 阿杰）」');
    await expect(behalf).not.toContainText('打印的交班表上不写');
    const cash = behalf.getByTestId('shift-counted-cash');
    const count = async (cents: number) => {
      await cash.fill(yuan(cents));
      await behalf.getByTestId('shift-reveal').click();
      await page.getByTestId('shift-reveal-confirm').click();
      await expect(behalf.getByTestId('shift-diff')).toContainText('与应有一致');
    };
    await expect(behalf.getByTestId('shift-diff')).toHaveCount(0);
    await count(10000);
    await expect(cash).toBeDisabled();

    // ③ 报完实点又收了一笔现金：那次作废，填的数清掉，应有和差额重新遮住；重新点了再交，没有长短款
    const second = await cashSale(ajie);
    await refreshOnReturn(page, (url) => url.includes('/api/shifts?date='));
    await expect(behalf.getByTestId('shift-recount')).toContainText('¥100.00');
    await expect(cash).toHaveValue('');
    await expect(behalf.getByTestId('shift-diff')).toHaveCount(0);
    await expect(behalf.getByTestId('shift-close')).toHaveCount(0);
    await count(10000 + second.totalAmount);
    await behalf.getByTestId('shift-close').click();

    // ④ 交完留着打印交班表的入口；班次里列着作废的那次
    const closed = page.getByTestId('shift-closed');
    await expect(closed).toHaveCount(1);
    await expect(closed).toContainText(shift.shiftNo);
    await expect(closed).toContainText('现金一致');
    await expect(closed.getByTestId('shift-closed-print')).toBeVisible();
    await expect(behalf).toHaveCount(0);
    const row = page.getByTestId('shift-list').getByRole('button').filter({ hasText: shift.shiftNo });
    await expect(row).toContainText('现金一致');
    await row.click();
    await expect(page.getByTestId('shift-voided-counts')).toContainText('¥100.00');
  } finally {
    await offShift(ajie);
    await offShift(page.request);
    await ajie.dispose();
  }
});
