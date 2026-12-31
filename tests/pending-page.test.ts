// 顶部「结果待确认」的「去处理」去哪一页（试营业前排查 2026-12-31）：娱乐部开台没收到结果，点「去处理」被送去康美养生、
// 那一页娱乐部不许进，最后落在「采购需求单」；康美部的点单、「项目安排」一次出的单，哪一页都接不住。
// 接得住、这个岗位也进得去的才跳过去；其余的留在当前页就地处理（PendingBanner 的「处理这一笔」）。
import { expect } from 'vitest';
import { test } from './steps';
import { ALL_PERMISSIONS, type Permission } from '../src/shared/permissions';
import { POSITIONS, positionDefaults, type PositionKey } from '../src/shared/positions';
import { storePageDenied } from '../src/client/components/storeNav';
import { FRONTDESK_OP_LABELS, pendingFor, type FrontdeskOpType, type FrontdeskPendingOp } from '../src/client/features/frontdesk/pending';
import { canSeePending, pendingPage, pendingPageFor } from '../src/client/features/frontdesk/pendingPage';

const op = (type: FrontdeskOpType, p: Partial<FrontdeskPendingOp> = {}): FrontdeskPendingOp => ({
  key: 'k1',
  type,
  url: '/api/x',
  body: {},
  visitId: 3,
  tagCodes: ['A8060'],
  summary: '',
  amount: null,
  staffName: '',
  createdAt: '2027-01-01T04:00:00.000Z',
  ...p,
});
const who = (position: Exclude<PositionKey, 'president'>) => {
  const perms = positionDefaults(position, ALL_PERMISSIONS);
  return [(p: Permission) => perms.includes(p), { role: 'clerk', position, duties: [] }] as const;
};
const line = POSITIONS.map((p) => p.key).filter((k): k is Exclude<PositionKey, 'president'> => k !== 'president');

test('「去处理」去的那一页，这个岗位一定进得去、那一页也接得住', async ({ step }) => {
  await step('每个岗位、每一种操作：要么去进得去的页面，要么留在当前页就地处理', () => {
    for (const k of line) {
      const [can, staff] = who(k);
      for (const type of Object.keys(FRONTDESK_OP_LABELS) as FrontdeskOpType[]) {
        const to = pendingPageFor(op(type, { spaceId: 7, tableId: 2, sessionIds: [4], roomId: 5, stayIds: [6] }), can, staff);
        if (to) expect(storePageDenied(to.split('?')[0]!, can, staff), `${k} ${type} → ${to}`).toBe(false);
      }
    }
  });
  await step('娱乐部：开台、房间动作、房态点单在康美养生处理，娱乐部进不去——就地处理；前厅照旧去那一页', () => {
    const [can, staff] = who('ent.staff');
    for (const type of ['usage_open', 'usage_end', 'space_state', 'room_order'] as const) {
      expect(pendingPage(op(type, { spaceId: 7 }))).toMatch(/^\/crm\/room-center\?resume=/);
      expect(pendingPageFor(op(type, { spaceId: 7 }), can, staff), type).toBeNull();
    }
    expect(pendingPageFor(op('checkin', { visitId: null }), can, staff)).toBe('/crm/frontdesk?resume=checkin');
  });
  await step('「项目安排」一次出的单、按房间派的钟（没有手牌的挂账）：收银台按手牌认、接不住，一律就地处理；带手牌的挂账照旧去收银台', () => {
    const batch = op('bill_post', { visitId: null, url: '/api/room-center/arrange-batch' });
    expect(pendingPage(batch)).toBeNull();
    expect(pendingPage(op('bill_post', { visitId: 9, url: '/api/frontdesk/visits/9/charges' }))).toBe('/crm/cashier?resume=bill_post&v=9');
    const [can, staff] = who('kangmei.staff');
    expect(pendingPageFor(op('bill_post', { visitId: 9, url: '/api/dining/orders' }), can, staff)).toBeNull();
  });
  await step('桌台的照旧：点单回那一桌的点单页，开台、结账回桌台页', () => {
    expect(pendingPage(op('table_post', { sessionIds: [4] }))).toBe('/crm/dining/order?table=4');
    expect(pendingPage(op('table_checkout', { tableId: 2, sessionIds: [4] }))).toBe('/crm/dining/tables?resume=table_checkout&t=2&s=4');
  });
});

test('谁看得到这条提醒：会写这种记录的岗位都看得到（康美部没有「发牌、挂账」，原来看不到自己没收到结果的单）', () => {
  for (const k of ['kangmei.staff', 'kangmei.lead', 'wellness.staff', 'ent.staff', 'front.staff', 'dining.staff'] as const) expect(canSeePending(who(k)[0]), k).toBe(true);
  expect(canSeePending(who('finance.staff')[0])).toBe(false);
});

test('就地处理按操作编号认那一笔：同一种操作有两笔时不会处理到另一笔', () => {
  const list = [op('bill_post', { key: 'a', visitId: null }), op('bill_post', { key: 'b', visitId: null })];
  expect(pendingFor(list, 'bill_post', null, { opKey: 'b' })?.key).toBe('b');
  expect(pendingFor(list, 'bill_post', null, { opKey: 'c' })).toBeUndefined();
});
