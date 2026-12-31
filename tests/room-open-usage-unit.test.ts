// 店主 2026-12-18（docs/CRM_ROOM_FLOW.md 第 71 节）：「康美养生的板块的棋牌房还有休闲娱乐板块的轰趴房 都要项客房那样有单独的开房按钮，
// 其中轰趴房开放后能选技师项目 同时 也能下单餐饮」。
// 秒级、不连数据库的几条：
//   · 哪间房右栏主按钮写「开房」、与选中回车同一个开单计时（opensUsageRoom：空着的开单即占用的房，跟台位一样开的电竞房、虫洞不算）；
//   · 开着的轰趴房「安排康美项目」「点单」提到上面做成两个大按钮（partyLeadActs），用不了的留在「操作」里；
//   · 轰趴房默认能点餐饮（defaultOrderSwitches），房型、单间设过的照设的；
//   · 空着的房说一句能做什么：开单计时的说「回车开房」；业态像棋牌、轰趴却没加进开单即占用的，说去「房间 → 规则」加（cannotOpenText）。
// 服务端开单计时、轰趴房开了才能登记项目、点单挂开房的手牌照旧，见 tests/party-room-items.test.ts。
//   · 谁能开（RF135，店主 2026-12-18「只给娱乐部」）：娱乐部负责人、员工的默认岗位有「客房入住、退房」，康美部没有（已有库见迁移 1024，tests/upgrade-ent-room-operate.test.ts）。

import { expect } from 'vitest';
import { test } from './steps';
import type { RoomCard } from '../src/shared/room-center';
import { defaultOrderSwitches, effectiveOrderSwitches } from '../src/shared/room-orders';
import { POSITION_DEFAULTS } from '../src/shared/positions';
import { cannotOpenText, opensUsageRoom, partyLeadActs, projectRoomActions, stateHintOf } from '../src/client/features/frontline/roomDeskModel';

type Opts = { status?: RoomCard['status']; spaceId?: number | null; department?: RoomCard['department']; wormhole?: boolean; open?: boolean; statusOnly?: boolean };
const card = (kind: RoomCard['kind'], businessType: string, o: Opts = {}) =>
  ({
    key: `s-${businessType}`,
    spaceId: o.spaceId === undefined ? 1 : o.spaceId,
    code: 'Q301',
    name: null,
    kind,
    businessType,
    department: o.department ?? 'kangmei',
    status: o.status ?? (o.open ? 'in_use' : 'free'),
    usage: o.open && !o.statusOnly ? { id: 1, usageNo: 'U1', tagCode: 'A8188', visitId: 9, guests: 2, note: '', people: null } : null,
    usageOpen: !!o.open,
    wormhole: o.wormhole ? { stay: null } : null,
    guests: [],
    hotel: null,
    orderOutlets: ['restaurant', 'water', 'fruit'],
  }) as unknown as RoomCard;

test('右栏主按钮写「开房」的开单计时空房（opensUsageRoom）', async ({ step }) => {
  await step('康美养生的棋牌房（娱乐室这类开单即占用）、休闲娱乐的轰趴房：空闲、已预订的有', () => {
    expect(opensUsageRoom(card('party', '娱乐室'))).toBe(true);
    expect(opensUsageRoom(card('party', '棋牌房'))).toBe(true);
    expect(opensUsageRoom(card('party', '轰趴房', { department: 'leisure' }))).toBe(true);
    expect(opensUsageRoom(card('party', '派对房', { department: 'leisure', status: 'booked' }))).toBe(true);
  });
  await step('在用、待清、待查、维修的没有（在用的回车照旧问结束、加人）', () => {
    for (const status of ['in_use', 'dirty', 'inspect', 'maintenance'] as const) expect(opensUsageRoom(card('party', '棋牌房', { status })), status).toBe(false);
  });
  await step('跟台位一样开的电竞房、虫洞位不算（它们回车开台）；技师房、客房、业态认不出的大厅一类、不是房间的不算', () => {
    expect(opensUsageRoom(card('party', '电竞房', { department: 'leisure' }))).toBe(false);
    expect(opensUsageRoom(card('hall', '虫洞', { wormhole: true }))).toBe(false);
    expect(opensUsageRoom(card('service', '足浴'))).toBe(false);
    expect(opensUsageRoom(card('hotel', '客房'))).toBe(false);
    expect(opensUsageRoom(card('hall', '棋牌房'))).toBe(false);
    expect(opensUsageRoom(card('party', '棋牌房', { spaceId: null }))).toBe(false);
  });
});

test('开着的轰趴房：「安排康美项目」「点单」提到上面做成两个大按钮（partyLeadActs）', async ({ step }) => {
  const actsOf = (r: RoomCard, canArrange: boolean, dd: boolean) => [
    ...projectRoomActions(r, true, canArrange, () => undefined),
    { key: 'dd', name: '点单', on: dd },
    { key: 'cx', name: '房态记录', on: true },
  ];
  await step('开着、两项都能做：先安排康美项目、再点单，「操作」里不再重复这两项', () => {
    const r = card('party', '轰趴房', { department: 'leisure', open: true });
    const { lead, rest } = partyLeadActs(r, actsOf(r, true, true));
    expect(lead.map((a) => [a.key, a.name])).toEqual([
      ['F8', '安排康美项目'],
      ['dd', '点单'],
    ]);
    expect(rest.some((a) => a.key === 'F8' || a.key === 'dd')).toBe(false);
    expect(rest.some((a) => a.key === 'cx')).toBe(true);
  });
  await step('康美部只看房态（卡片上没有使用单、只有 usageOpen）照样认得开着', () => {
    const r = card('party', '轰趴房', { department: 'leisure', open: true, statusOnly: true });
    expect(partyLeadActs(r, actsOf(r, true, true)).lead.map((a) => a.key)).toEqual(['F8', 'dd']);
  });
  await step('用不了的不提上来、留在「操作」里写为什么：没有派钟、项目安排权限的只提点单；没开点单的只提安排项目', () => {
    const r = card('party', '轰趴房', { department: 'leisure', open: true });
    const noArrange = partyLeadActs(r, actsOf(r, false, true));
    expect(noArrange.lead.map((a) => a.key)).toEqual(['dd']);
    expect(noArrange.rest.find((a) => a.key === 'F8')?.on).toBe(false);
    expect(partyLeadActs(r, actsOf(r, true, false)).lead.map((a) => a.key)).toEqual(['F8']);
  });
  await step('没开的轰趴房、开着的棋牌房（不安排技师）、技师房：不提，「操作」照旧', () => {
    for (const r of [card('party', '轰趴房', { department: 'leisure' }), card('party', '棋牌房', { open: true }), card('service', '足浴', { status: 'in_use' })]) {
      const acts = actsOf(r, true, true);
      const { lead, rest } = partyLeadActs(r, acts);
      expect(lead, r.businessType).toEqual([]);
      expect(rest, r.businessType).toEqual(acts);
    }
  });
});

test('房间默认点单开关：足浴房、客房、轰趴房（店主 2026-12-19）和棋牌、电竞等娱乐房（店主 2026-12-31）默认开全出品口（defaultOrderSwitches）', async ({ step }) => {
  await step('足浴房、客房、轰趴/派对房默认餐厅、水吧、果吧全开', () => {
    for (const t of ['轰趴房', '宠物轰趴房', '派对房', '足浴', '足浴房', '客房']) expect(defaultOrderSwitches(t), t).toEqual(['restaurant', 'water', 'fruit']);
  });
  await step('娱乐部的房型默认也全开：棋牌房、娱乐室、电竞房、台球、影音房……（issue #1230）', () => {
    for (const t of ['棋牌房', '麻将房', '娱乐室', '娱乐包厢', '电竞房', '大厅电竞', '台球', '桌球', '网吧', 'KTV包房', '影音房', 'PS5游戏机'])
      expect(defaultOrderSwitches(t), t).toEqual(['restaurant', 'water', 'fruit']);
  });
  await step('按摩/SPA/休息大厅/虫洞等其他房型默认关闭点单，名字里带「影音」「娱乐」的按摩房、休息厅也不开', () => {
    for (const t of ['按摩', 'SPA', '休息大厅', '头疗', '虫洞', '茶室', '影音按摩房', '影音SPA', '娱乐休息区']) expect(defaultOrderSwitches(t), t).toEqual([]);
  });
  await step('房型、单间上设过的照设的（后台「房型配置」或单间开关优先于默认）', () => {
    expect(effectiveOrderSwitches(['water'], null, '轰趴房')).toEqual(['water']);
    expect(effectiveOrderSwitches(['restaurant', 'water'], ['fruit'], '派对房')).toEqual(['fruit']);
    expect(effectiveOrderSwitches(null, null, '轰趴房')).toEqual(['restaurant', 'water', 'fruit']);
    expect(effectiveOrderSwitches(null, null, '客房')).toEqual(['restaurant', 'water', 'fruit']);
    expect(effectiveOrderSwitches(['water', 'fruit'], null, '按摩')).toEqual(['water', 'fruit']);
    expect(effectiveOrderSwitches(null, ['water'], 'SPA')).toEqual(['water']);
    expect(effectiveOrderSwitches([], null, '足浴')).toEqual([]);
    expect(effectiveOrderSwitches([], null, '棋牌房')).toEqual([]);
    expect(effectiveOrderSwitches(['restaurant'], ['water'], '电竞房')).toEqual(['water']);
  });
});

test('空着的房说一句能做什么（stateHintOf、cannotOpenText）', async ({ step }) => {
  await step('开单计时的说「回车开房」；轰趴房说开了能安排康美项目、点单', () => {
    expect(stateHintOf(card('party', '娱乐室'))).toBe('回车开房（开单计时），F10 标待清，F11 维修');
    expect(stateHintOf(card('party', '轰趴房', { department: 'leisure' }))).toBe('回车开房（登记开房的手牌），开了再给客人安排康美项目、点单，F10 标待清，F11 维修');
  });
  await step('业态像棋牌、轰趴，却没加进开单即占用（价格表导入时业态写成了房间类型名）：说去「房间 → 规则」的开单即占用里加', () => {
    for (const t of ['棋牌房', '麻将房', '轰趴房', 'KTV包房']) {
      const hint = stateHintOf(card('hall', t));
      expect(hint, t).toBe(`开不了房：业态「${t}」还没加进开单即占用，请店长在后台「房间 → 规则 → 派对房等：开单即占用」里加上「${t}」；F10 标待清，F11 维修`);
    }
  });
  await step('别的认不出的照旧说去「房间 → 价格表」改业态（第 69 节）', () => {
    expect(cannotOpenText('足浴包房')).toBe('开不了房：业态「足浴包房」不是技师服务类、也不在开单即占用里，请店长在后台「房间 → 价格表」改这一组的业态');
    expect(cannotOpenText('泰式房')).toContain('「房间 → 价格表」改这一组的业态');
  });
});

test('谁能开开单即占用的房（RF135，店主 2026-12-18「只给娱乐部」）', async ({ step }) => {
  await step('娱乐部负责人、员工默认有「客房入住、退房」，休闲娱乐的轰趴房自己开；康美部照旧没有（棋牌房由店长、前厅开）', () => {
    for (const key of ['ent.lead', 'ent.staff'] as const) expect(POSITION_DEFAULTS[key], key).toContain('room.operate');
    for (const key of ['kangmei.lead', 'kangmei.staff'] as const) expect(POSITION_DEFAULTS[key], key).not.toContain('room.operate');
  });
});
