// 店主 2026-12-19（docs/CRM_ROOM_FLOW.md 第 73 节，RF139–RF140）：
//   · 加钟、加项目、换技师、换项目、上下钟均须基于房间已有进行中项目（加钟还须已上钟）；
//   · 已开房但尚无进行中项目的技师房 / 休息床位（只开房、休息中、原项目全已下钟未退房），跟轰趴房一样在右栏顶部出「安排项目」大按钮。
// 秒级、不连数据库。

import { expect } from 'vitest';
import { test } from './steps';
import type { RoomCard, RoomGuestView, RoomSessionView } from '../src/shared/room-center';
import { needsArrangeInRoom, partyLeadActs, projectRoomActions } from '../src/client/features/frontline/roomDeskModel';

const session = (status: RoomSessionView['status'], id = 1): RoomSessionView => ({
  id,
  sessionNo: `ZD00${id}`,
  visitId: 10,
  technicianId: 1,
  techNo: '01',
  techName: '合成技师',
  itemId: 1,
  itemName: '足浴 60 分',
  callType: 'rotation',
  clocks: 1,
  minutes: 60,
  status,
  startedAt: status === 'waiting' ? null : '2026-12-19T01:00:00Z',
  plannedEnd: status === 'serving' ? '2026-12-19T02:00:00Z' : null,
  endedAt: status === 'done' ? '2026-12-19T02:00:00Z' : null,
  amount: 19800,
  unitPrice: 19800,
  tier: 'professional',
  needsTagCheck: false,
});

const guest = (o: Partial<RoomGuestView> = {}): RoomGuestView => ({
  registrationId: 101,
  visitId: 10,
  tagCode: 'A001',
  guest: '散客',
  memberGradeLabel: null,
  sellerNo: 'linlan',
  sellerName: '林岚',
  note: '',
  overnight: false,
  overnightPhotos: [],
  kind: 'normal',
  since: '2026-12-19T01:00:00Z',
  sessions: [],
  amount: 0,
  billAmount: 0,
  pending: null,
  queued: [],
  vip: false,
  vipLevel: 0,
  ...o,
});

const room = (o: Partial<RoomCard> = {}): RoomCard =>
  ({
    key: 's1',
    categoryKey: 'c1',
    spaceId: 1,
    code: 'F301',
    name: '足浴房',
    floor: 'L3',
    kind: 'service',
    businessType: '足浴',
    capacity: 2,
    department: 'kangmei',
    status: 'in_use',
    version: 1,
    guests: [],
    usage: null,
    usageOpen: false,
    usagePriced: false,
    partyTiers: null,
    hotel: null,
    maintenance: null,
    blocked: null,
    dirtySince: null,
    dirtyNote: '',
    dirtyOvernight: false,
    inspectSince: null,
    booking: null,
    merged: [],
    guestText: null,
    hallZone: null,
    wormhole: null,
    techText: null,
    since: null,
    amount: null,
    phase: null,
    plannedEnd: null,
    autoDirtyAt: null,
    orderOutlets: ['water', 'fruit'],
    ...o,
  }) as RoomCard;

const actMap = (r: RoomCard, roomActions = true, canArrange = true) => {
  const list = projectRoomActions(
    r,
    roomActions,
    canArrange,
    () => undefined,
    () => undefined,
  );
  return { list, byKey: new Map(list.map((a) => [a.key, a])) };
};

test('无进行中项目的已开房（只开房 / 休息中 / 原项目全已下钟）：出「安排项目」大按钮，加钟/加项目/换技师/换项目/上下钟全关', async ({ step }) => {
  const cases: [string, RoomCard][] = [
    ['只开房（kind=room）', room({ guests: [guest({ kind: 'room' })] })],
    ['休息大厅只休息（kind=rest）', room({ kind: 'hall', businessType: '休息大厅', code: 'L101', guests: [guest({ kind: 'rest' })] })],
    ['项目全已下钟未退房', room({ guests: [guest({ sessions: [session('done')] })] })],
  ];
  for (const [label, r] of cases) {
    await step(label, () => {
      expect(needsArrangeInRoom(r)).toBe(true);
      const { list, byKey } = actMap(r);
      for (const k of ['F2', 'F3', 'F4', 'hx', 'F5']) expect(byKey.get(k)?.on, `${label} ${k}`).toBe(false);
      expect(byKey.get('F3')?.why).toContain('安排项目');
      const { lead, rest } = partyLeadActs(r, list);
      expect(lead.map((a) => [a.key, a.name, a.noKbd])).toEqual([['arrange', '安排项目', true]]);
      expect(rest.some((a) => a.key === 'arrange')).toBe(false);
    });
  }
  await step('没有房内项目操作权限时，「安排项目」不提成大按钮、留在「操作」里写原因', () => {
    const r = room({ guests: [guest({ kind: 'room' })] });
    const { list, byKey } = actMap(r, false, false);
    const { lead, rest } = partyLeadActs(r, list);
    expect(lead).toEqual([]);
    expect(byKey.get('arrange')?.on).toBe(false);
    expect(rest.some((a) => a.key === 'arrange')).toBe(true);
  });
});

test('空房、候排中、轰趴房刚开单：房内项目操作全关，不出误导入口', async ({ step }) => {
  await step('空房：F2/F3/F4/hx/F5 全关，不出「安排项目」大按钮', () => {
    const r = room({ status: 'free', guests: [] });
    expect(needsArrangeInRoom(r)).toBe(false);
    const { list, byKey } = actMap(r);
    for (const k of ['F2', 'F3', 'F4', 'hx', 'F5']) expect(byKey.get(k)?.on, k).toBe(false);
    expect(byKey.has('arrange')).toBe(false);
    expect(partyLeadActs(r, list).lead).toEqual([]);
  });
  await step('整间候排中（pending 非空）：只亮 F9 排候排的技师，F2/F3/F4/hx/F5 全关，不出「安排项目」', () => {
    const r = room({ guests: [guest({ pending: { itemId: 1, itemName: '足浴', tier: 'professional', quantity: 1 } })] });
    expect(needsArrangeInRoom(r)).toBe(false);
    const { byKey } = actMap(r);
    expect(byKey.get('F9')?.on).toBe(true);
    for (const k of ['F2', 'F3', 'F4', 'hx', 'F5']) expect(byKey.get(k)?.on, k).toBe(false);
    expect(byKey.get('F3')?.why).toContain('候排');
    expect(byKey.has('arrange')).toBe(false);
  });
  await step('轰趴房刚开单（无康美项目）：顶部大按钮为 F8 安排康美项目 + 点单，F2/F3/F4/hx/F5 全关', () => {
    const r = room({ kind: 'party', businessType: '轰趴房', department: 'leisure', usageOpen: true, guests: [] });
    expect(needsArrangeInRoom(r)).toBe(false);
    const { list, byKey } = actMap(r);
    for (const k of ['F2', 'F3', 'F4', 'hx', 'F5']) expect(byKey.get(k)?.on, k).toBe(false);
    expect(byKey.get('F3')?.why).toContain('安排康美项目');
    expect(partyLeadActs(r, [...list, { key: 'dd', name: '点单', on: true }]).lead.map((a) => a.key)).toEqual(['F8', 'dd']);
  });
});

test('几位同房、有人先做完：别人还在钟上也能给做完的那位安排项目（留在「操作」里，不提成大按钮）', async ({ step }) => {
  const done = (tagCode: string, visitId: number) => guest({ tagCode, visitId, registrationId: visitId, sessions: [session('done')] });
  const busy = guest({ tagCode: 'A8059', visitId: 9, registrationId: 9, sessions: [session('serving')] });
  await step('一位先做完：按钮写明是给哪张手牌', () => {
    const r = room({ capacity: 4, guests: [busy, done('A8060', 10)] });
    expect(needsArrangeInRoom(r)).toBe(false);
    const { list, byKey } = actMap(r);
    expect([byKey.get('arrange')?.name, byKey.get('arrange')?.on]).toEqual(['给 A8060 安排项目', true]);
    expect(partyLeadActs(r, list).lead).toEqual([]);
    expect(byKey.get('F3')?.on).toBe(true); // 还在做的那位照样能加项目
  });
  await step('两位先做完：写几位；都还在做、在候排的不出', () => {
    expect(actMap(room({ capacity: 4, guests: [busy, done('A8060', 10), done('A8061', 11)] })).byKey.get('arrange')?.name).toBe('给 A8060 等 2 位 安排项目');
    const waiting = guest({ tagCode: 'A8062', visitId: 12, registrationId: 12, pending: { itemId: 1, itemName: '足浴', tier: 'professional', quantity: 1 } });
    expect(actMap(room({ capacity: 4, guests: [busy, waiting] })).byKey.has('arrange')).toBe(false);
  });
});

test('有待上钟 / 上钟中项目：按阶段精准开放动作', async ({ step }) => {
  await step('待上钟（waiting）：开放 F3 加项目、F4 换技师、hx 换项目、F5 上钟；F2 加钟仍关闭并提示需先上钟', () => {
    const r = room({ guests: [guest({ sessions: [session('waiting')] })] });
    expect(needsArrangeInRoom(r)).toBe(false);
    const { byKey } = actMap(r);
    expect(byKey.has('arrange')).toBe(false);
    expect(byKey.get('F2')?.on).toBe(false);
    expect(byKey.get('F2')?.why).toContain('上钟');
    for (const k of ['F3', 'F4', 'hx', 'F5']) expect(byKey.get(k)?.on, k).toBe(true);
  });
  await step('上钟中（serving）：F2 加钟、F3 加项目、F4 换技师、hx 换项目、F5 下钟全部开放', () => {
    const r = room({ guests: [guest({ sessions: [session('serving')] })] });
    expect(needsArrangeInRoom(r)).toBe(false);
    const { byKey } = actMap(r);
    for (const k of ['F2', 'F3', 'F4', 'hx', 'F5']) expect(byKey.get(k)?.on, k).toBe(true);
  });
  await step('轰趴房已有上钟中项目时：F2/F3/F4/hx/F5 均开放', () => {
    const r = room({ kind: 'party', businessType: '轰趴房', department: 'leisure', usageOpen: true, guests: [guest({ sessions: [session('serving')] })] });
    const { byKey } = actMap(r);
    for (const k of ['F2', 'F3', 'F4', 'hx', 'F5']) expect(byKey.get(k)?.on, k).toBe(true);
  });
});
