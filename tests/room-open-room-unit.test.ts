// 店主 2026-12-18（docs/CRM_ROOM_FLOW.md 第 69 节）：「F8 不是只开房啊，能跟客房一样做一个开房按钮吗，这个配置在后台那里配置呢」。
// 秒级、不连数据库的几条：
//   · 哪间房右栏有「开房」、选中回车就是只开房（opensRoomOnly：空着、服务端算的 openOnly）；
//   · 空着的房说一句能做什么：能只开房的先说回车开房；业态门店认不出的（价格表导入写成了「足浴包房」）说去后台哪里改；
//   · 价格表组头的业态让这一组开不了房时，提示怎么改（groupBusinessTypeProblem，与房态 roomKindOf、hostsTechnicians 同一套认法）。
// 接上数据库的那一条（业态从「足浴包房」改成「足浴」以后能只开房）见 tests/room-open-room.test.ts。

import { expect } from 'vitest';
import { test } from './steps';
import type { RoomCard } from '../src/shared/room-center';
import { groupBusinessTypeProblem } from '../src/shared/room-groups';
import { opensRoomOnly, stateHintOf } from '../src/client/features/frontline/roomDeskModel';

const card = (kind: RoomCard['kind'], businessType: string, o: { status?: RoomCard['status']; openOnly?: boolean; spaceId?: number | null } = {}) =>
  ({
    key: `s-${businessType}`,
    spaceId: o.spaceId === undefined ? 1 : o.spaceId,
    code: 'F305',
    name: null,
    kind,
    businessType,
    department: 'kangmei',
    status: o.status ?? 'free',
    usage: null,
    usageOpen: false,
    wormhole: null,
    guests: [],
    hotel: null,
    openOnly: o.openOnly,
  }) as unknown as RoomCard;

test('右栏「开房」、选中回车只开房的是哪几间（opensRoomOnly）', async ({ step }) => {
  await step('空闲、已预订，服务端说这间能只开房的：有', () => {
    expect(opensRoomOnly(card('service', '足浴', { openOnly: true }))).toBe(true);
    expect(opensRoomOnly(card('service', '足浴', { openOnly: true, status: 'booked' }))).toBe(true);
  });
  await step('在用、待清、待查、维修的没有（在用的同房加人照旧按 F8）', () => {
    for (const status of ['in_use', 'dirty', 'inspect', 'maintenance', 'blocked'] as const) expect(opensRoomOnly(card('service', '足浴', { openOnly: true, status })), status).toBe(false);
  });
  await step('服务端没说能只开房的（按摩后计时、「新房费计价」关着、升级前的服务端没有这一项）、不是房间的没有', () => {
    expect(opensRoomOnly(card('service', '按摩', { openOnly: false }))).toBe(false);
    expect(opensRoomOnly(card('service', '足浴'))).toBe(false);
    expect(opensRoomOnly(card('service', '足浴', { openOnly: true, spaceId: null }))).toBe(false);
  });
});

test('空着的房说一句能做什么（stateHintOf）', async ({ step }) => {
  await step('能只开房的先说回车开房，接着照旧能刷手牌安排项目', () => {
    const hint = stateHintOf(card('service', '足浴', { openOnly: true }));
    expect(hint.startsWith('回车开房（不做项目），刷手牌安排项目')).toBe(true);
    expect(stateHintOf(card('service', '按摩'))).toBe('刷手牌安排项目，F8 指定这间，F10 标待清，F11 维修');
  });
  await step('业态门店认不出（价格表导入写成「足浴包房」）：说开不了房、去后台「房间 → 价格表」改业态', () => {
    const hint = stateHintOf(card('hall', '足浴包房'));
    expect(hint).toContain('开不了房：业态「足浴包房」');
    expect(hint).toContain('后台「房间 → 价格表」改这一组的业态');
    expect(hint.endsWith('F10 标待清，F11 维修')).toBe(true);
  });
  await step('开房计时的、休息大厅床位照旧', () => {
    // 第 71 节：开单计时的房右栏也有「开房」按钮，这一句跟着说「回车开房」
    expect(stateHintOf(card('party', '娱乐室'))).toBe('回车开房（开单计时），F10 标待清，F11 维修');
    expect(stateHintOf(card('hall', '休息大厅'))).toBe('刷手牌安排项目，F8 安排休息，F10 标待清，F11 维修');
  });
});

test('价格表组头的业态开不开得了房（groupBusinessTypeProblem）', async ({ step }) => {
  const usage = ['派对房', '宠物轰趴房', '娱乐室'];
  const wormhole = ['虫洞'];
  await step('「足浴包房」不是技师服务类：提示改成「足浴」；名字里带投影足浴的提示投影足浴', () => {
    expect(groupBusinessTypeProblem('足浴包房', usage, wormhole)).toBe('业态「足浴包房」不是技师服务类：这一组的房在门店里开不了房、做不了项目。要能开房、做足浴项目，业态改成「足浴」');
    expect(groupBusinessTypeProblem('投影足浴包房', usage, wormhole)).toContain('业态改成「投影足浴」');
    expect(groupBusinessTypeProblem('Spa房', usage, wormhole)).toContain('业态改成「SPA」');
  });
  await step('认不出该写哪一种的（泰式房、没加进开单即占用的棋牌房）：列技师服务类，也说开单即占用在哪加', () => {
    for (const t of ['泰式房', '棋牌房']) {
      const p = groupBusinessTypeProblem(t, usage, wormhole)!;
      expect(p, t).toContain('SPA、按摩、踩背、头疗、足浴、投影足浴');
      expect(p, t).toContain(`「房间 → 规则」的开单即占用里加上「${t}」`);
    }
  });
  await step('开得了的不提示：技师服务类、开单即占用、客房、休息大厅、虫洞位；没设业态的不提示', () => {
    for (const t of ['足浴', 'SPA', '按摩', '娱乐室', '客房', '休息大厅', '大堂休息区', '虫洞', '', '  ']) expect(groupBusinessTypeProblem(t, usage, wormhole), t).toBeNull();
    expect(groupBusinessTypeProblem('棋牌房', [...usage, '棋牌房'], wormhole)).toBeNull();
  });
});
