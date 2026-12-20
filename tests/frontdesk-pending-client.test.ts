// 前台「结果待确认」查回、作废走哪个地址（8.1.15，Codex 审查 f6327a4）：点单页的下单（挂账）走餐饮的地址——
// 下单只要「餐饮点单」，康美部没有前台权限；其余照旧走前台的。不要数据库。

import { expect } from 'vitest';
import { test } from './steps';
import { CLIENT_ERROR_CODES } from '../src/shared/error-codes';
import {
  CASH_RULES_STALE_CODES,
  isCashierApproval,
  isTechBookingOp,
  isTrustedPending,
  opsPath,
  pendingFor,
  ROOM_WAIT_URL,
  roomWaitRequest,
  type FrontdeskPendingOp,
} from '../src/client/features/frontdesk/pending';

test('结果待确认的查回、作废地址', async ({ step: checkStep }) => {
  await checkStep('点单页的下单走 /api/dining/ops；前台加项目、桌台点单、发牌照旧走 /api/frontdesk/ops', () => {
    expect(opsPath({ key: 'k1', type: 'bill_post', url: '/api/dining/orders' })).toBe('/api/dining/ops/k1');
    expect(opsPath({ key: 'k2', type: 'bill_post', url: '/api/frontdesk/visits/3/charges' })).toBe('/api/frontdesk/ops/k2');
    expect(opsPath({ key: 'k3', type: 'table_post', url: '/api/dining/tables/sessions/5/orders' })).toBe('/api/frontdesk/ops/k3');
    expect(opsPath({ key: 'k4', type: 'checkin', url: '/api/frontdesk/checkins' })).toBe('/api/frontdesk/ops/k4');
  });
  await checkStep('桌台动作（Codex 审查 9ef9424）：清台、维修、恢复按桌台认，并台、拆台按开台认', () => {
    const base = { url: '', body: {}, visitId: null, tagCodes: [], summary: '', amount: null, staffName: '', createdAt: '' };
    const list: FrontdeskPendingOp[] = [
      { ...base, key: 'a', type: 'table_state', tableId: 5 },
      { ...base, key: 'b', type: 'table_merge', sessionIds: [9] },
    ];
    expect(pendingFor(list, 'table_state', null, { tableId: 5 })?.key).toBe('a');
    expect(pendingFor(list, 'table_state', null, { tableId: 6 })).toBeUndefined();
    expect(pendingFor(list, 'table_merge', null, { sessionId: 9 })?.key).toBe('b');
    expect(pendingFor(list, 'table_merge', null, { sessionId: 8 })).toBeUndefined();
  });
  await checkStep('收银申请的批准（8.2.30 Codex 审查 06b2eee）：退款记作退款单、反结账记作 cashier_void_approve，按结账单认，走前台的查回地址', () => {
    const base = { body: {}, visitId: null, tagCodes: [], summary: '', amount: null, staffName: '', createdAt: '' };
    const list: FrontdeskPendingOp[] = [
      { ...base, key: 'r', type: 'checkout_refund', url: '/api/cashier-requests/7/approve', checkoutIds: [3] },
      { ...base, key: 'v', type: 'cashier_void_approve', url: '/api/cashier-requests/8/approve', checkoutIds: [4] },
      { ...base, key: 'd', type: 'checkout_refund', url: '/api/frontdesk/checkouts/5/refunds', checkoutIds: [5] },
    ];
    expect(list.filter(isCashierApproval).map((p) => p.key)).toEqual(['r', 'v']);
    expect(pendingFor(list, 'checkout_refund', null, { checkoutId: 3 })?.key).toBe('r');
    expect(pendingFor(list, 'cashier_void_approve', null, { checkoutId: 4 })?.key).toBe('v');
    expect(pendingFor(list, 'cashier_void_approve', null, { checkoutId: 3 })).toBeUndefined();
    expect(opsPath(list[1]!)).toBe('/api/frontdesk/ops/v');
  });
  await checkStep('技师预约的「去处理」回技师预约页（店主 2026-12-14 TB5）：记了 bookingPage 的；旧记录按地址、按新建的种类认；派对房、客房回前台「预约」', () => {
    const op = (type: FrontdeskPendingOp['type'], url: string, body: unknown = {}, bookingPage?: 'tech') => ({ type, url, body, bookingPage });
    // 技师预约页发起的：新建、下一步、到店 / 取消 / 确认（走 /api/bookings/:id/change）、改时间、记爽约、一报多
    expect(isTechBookingOp(op('booking_create', '/api/tech-bookings', {}, 'tech'))).toBe(true);
    expect(isTechBookingOp(op('booking_change', '/api/bookings/7/change', { action: 'arrive' }, 'tech'))).toBe(true);
    // 没记 bookingPage 的旧记录：技师预约的地址、一报多、新建技师预约
    expect(isTechBookingOp(op('booking_change', '/api/tech-bookings/7/step'))).toBe(true);
    expect(isTechBookingOp(op('booking_create', '/api/bookings/batch'))).toBe(true);
    expect(isTechBookingOp(op('booking_create', '/api/bookings', { kind: 'technician' }))).toBe(true);
    // 前台「预约」的派对房、客房照旧回前台
    expect(isTechBookingOp(op('booking_create', '/api/bookings', { kind: 'space' }))).toBe(false);
    expect(isTechBookingOp(op('booking_change', '/api/bookings/8/change', { action: 'cancel' }))).toBe(false);
    // 不是预约的不算
    expect(isTechBookingOp(op('technician_state', '/api/tech-bookings', {}, 'tech'))).toBe(false);
  });
  await checkStep('结账因港元规则变了被拒（汇率改了、停收港元）：重新取收银台规则（8.2.30 Codex 审查 1d6d77e）', () => {
    expect([...CASH_RULES_STALE_CODES].sort()).toEqual(['HKD_DISABLED', 'HKD_RATE_CHANGED']);
    for (const c of CASH_RULES_STALE_CODES) expect(CLIENT_ERROR_CODES).toHaveProperty(c);
  });
});

test('排队等房的待确认记录只认固定的样子（Codex 安全审查 #291）', async ({ step: checkStep }) => {
  // 拦的是：同一台终端上有人改了浏览器里存的记录（换成反结账之类的地址、别的内容），下一位有权限的同事点「按原内容重新提交」就借他的权限发出去
  const key = '0d4c6a52-9a1e-4c3b-8f5e-2b7d9c1a4e60';
  const op = (patch: Partial<FrontdeskPendingOp> & { body?: unknown } = {}): FrontdeskPendingOp => ({
    key,
    type: 'room_wait',
    url: ROOM_WAIT_URL,
    body: { clientKey: key, visitId: 12, itemId: 7, tier: 'standard' },
    visitId: 12,
    tagCodes: ['H012'],
    summary: '排队等房 · 足疗',
    amount: null,
    staffName: '前台',
    createdAt: '2026-12-07T08:00:00.000Z',
    ...patch,
  });
  await checkStep('对得上的照认，发出去的按这几样重新拼', () => {
    expect(roomWaitRequest(op())).toEqual({ url: ROOM_WAIT_URL, body: { clientKey: key, visitId: 12, itemId: 7, tier: 'standard' } });
    expect(roomWaitRequest(op({ body: { clientKey: key, visitId: 12, itemId: 7 } }))?.body.tier).toBeNull();
    expect(roomWaitRequest(op({ body: { clientKey: key, visitId: 12, itemId: 7, tier: null, targetCategoryId: 3, vip: true } }))).toEqual({
      url: ROOM_WAIT_URL,
      body: { clientKey: key, visitId: 12, itemId: 7, tier: null, targetCategoryId: 3, vip: true },
    });
    expect(isTrustedPending(op())).toBe(true);
  });
  await checkStep('地址、编号、来访、内容有一样对不上就不认（不列、不重提）', () => {
    const bad = [
      op({ url: '/api/frontdesk/checkouts/9/void' }),
      op({ key: '../../frontdesk/checkouts/9/void', body: { clientKey: '../../frontdesk/checkouts/9/void', visitId: 12, itemId: 7, tier: null } }),
      op({ body: { clientKey: '11111111-1111-4111-8111-111111111111', visitId: 12, itemId: 7, tier: null } }),
      op({ visitId: 13 }),
      op({ body: { clientKey: key, visitId: 12, itemId: 7, tier: null, reason: '反结账' } }),
      op({ body: { clientKey: key, visitId: 12, itemId: 7, tier: 'vip' } }),
      op({ body: { clientKey: key, visitId: 12, itemId: '7', tier: null } }),
      op({ body: { clientKey: key, visitId: 12, itemId: 7, tier: null, targetCategoryId: -1 } }),
      op({ body: { clientKey: key, visitId: 12, itemId: 7, tier: null, vip: 'yes' } }),
      op({ body: [key] }),
      op({ body: null }),
    ];
    for (const b of bad) {
      expect(roomWaitRequest(b)).toBeNull();
      expect(isTrustedPending(b)).toBe(false);
    }
  });
  await checkStep('别的业务类型照旧（这一条只管排队等房）', () => expect(isTrustedPending(op({ type: 'checkout', url: '/api/frontdesk/checkouts', body: { clientKey: key } }))).toBe(true));
});
