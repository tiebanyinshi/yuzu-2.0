// v0.7.28 ⑨ 浏览器验收：按钱箱交班（N11）。后台「经营规则」切到按钱箱交班 → 交班页选钱箱开班 → 别人加入、他的收款记进这个钱箱 →
// 交班表列出当班的人与各人经办 → 交班 → 切回按人交班。依赖演示数据（仅独立演示库）；账号：店主 linlan、店员 ajie，密码 yuzu2026。
// 交班方式是全店的规则：用例结束（含失败）时切回按人交班，之后的用例照旧按人开班（浏览器验收串行执行）。可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page, type Request } from '@playwright/test';
import type { ShiftRecord } from '../src/shared/checkout';
import type { FrontdeskBoard } from '../src/shared/frontdesk';
import { getJson } from './api';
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
    await page.goto(`/print/shift/${shift.id}`);
    await expect(page.getByTestId('print-shift-conclusion')).toHaveText(shortage);
  } finally {
    // 交班方式是全店的规则：切回按人交班，之后的用例照旧；中途失败留下的钱箱班次交掉
    await offShift(ajie, true);
    await offShift(page.request);
    expect((await page.request.put('/api/settings', { data: { shiftMode: 'person' } })).ok()).toBe(true);
    await ajie.dispose();
  }
});
