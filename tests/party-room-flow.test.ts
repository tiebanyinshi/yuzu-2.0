// 店主 2026-12-16（docs/CRM_ROOM_FLOW.md 第 59 节）：
//   「关于休闲娱乐板块只允许轰趴房可以安排康美养生的项目，虫洞和电竞房开台的流程还是跟台位那边的流程是一样的操作」；
//   「轰趴房的开单流程，首先应该是先开房，开房需要登记客人手牌号，开完房的房间里面才可以支持去给客人安排康养项目和点餐流程等操作，
//    项目安排和点餐流程都遵循原部门康美和餐饮的操作流程」。
// 这里是秒级、不连数据库的那几条：哪间算轰趴房、休闲娱乐「房间」页刷到手牌做什么、「开哪一间」列什么、点餐挂谁的手牌。
// 服务端（没开房拒绝、开了能登记、不按核定人数拦、房费只按使用单收、点单挂开房的手牌）见 tests/party-room-items.test.ts。

import { expect } from 'vitest';
import { test } from './steps';
import { hostsTechnicians, isPartyHostType, notHostText, partyHostsItems, partyNotOpenText, takesSessions, type RoomCard } from '../src/shared/room-center';
import {
  canMoveIntoOccupiedRoom,
  enterEndsUsageDirectly,
  isPartyHost,
  isServiceRoom,
  noHostBlocks,
  noHostText,
  openable,
  opensLikeTable,
  partyOpen,
  stateHintOf,
  tagOpenAt,
  TECH_ONLY_KEYS,
} from '../src/client/features/frontline/roomDeskModel';
import { leisureChoices, leisureTagRoute, wormholeGenderOf } from '../src/client/features/frontline/roomDeskTableLike';
import { roomOrderTarget } from '../src/client/features/frontline/roomOutlets';

/** statusOnly：康美部的账户看到的卡片（FT-13）——使用单不给（usage 为 null），只有 usageOpen 说开着 */
type Opts = { key?: string; status?: RoomCard['status']; usageTag?: string; stayTag?: string; wormhole?: boolean; department?: RoomCard['department']; guests?: string[]; statusOnly?: boolean };
const card = (kind: RoomCard['kind'], businessType: string, o: Opts = {}) =>
  ({
    key: o.key ?? `s-${businessType}`,
    spaceId: 1,
    code: o.key ?? 'X1',
    name: null,
    kind,
    businessType,
    department: o.department ?? 'leisure',
    status: o.status ?? (o.usageTag || o.stayTag ? 'in_use' : 'free'),
    usage: o.usageTag && !o.statusOnly ? { visitId: 900, tagCode: o.usageTag } : null,
    usageOpen: !!o.usageTag,
    wormhole: o.wormhole || o.stayTag ? { stay: o.stayTag ? { id: 1, tagCode: o.stayTag, gender: 'male', fee: 0, openedAt: '' } : null } : null,
    guests: (o.guests ?? []).map((t, i) => ({ visitId: 100 + i, tagCode: t })),
    hotel: null,
  }) as unknown as RoomCard;

test('哪间算轰趴房（isPartyHostType、partyHostsItems）', async ({ step }) => {
  await step('业态带「轰趴」「派对」的算（门店的轰趴房、宠物轰趴房、默认的派对房）；电竞房、棋牌房、娱乐室不算', () => {
    for (const t of ['轰趴房', '宠物轰趴房', '派对房']) expect(isPartyHostType(t), t).toBe(true);
    for (const t of ['电竞房', '棋牌房', '娱乐室', '大厅电竞', '虫洞']) expect(isPartyHostType(t), t).toBe(false);
  });
  await step('能登记康美项目的只有开单即占用（party）的轰趴房；虫洞位、技师房、大厅类不走这一条', () => {
    expect(partyHostsItems('party', '轰趴房', false)).toBe(true);
    expect(partyHostsItems('party', '轰趴房', true)).toBe(false);
    expect(partyHostsItems('hall', '轰趴房', false)).toBe(false);
    expect(partyHostsItems('party', '电竞房', false)).toBe(false);
    // 技师房那一条不变：轰趴房本身不是技师房（不进自动排房、排队等房、项目安排）
    expect(hostsTechnicians('party', '轰趴房', false)).toBe(false);
  });
  await step('钟单能记在哪种空间（takesSessions，#680；派钟、改业态、每日自检共用）：技师服务类、休息大厅床位、开着使用单的轰趴房', () => {
    for (const t of ['足浴', 'SPA', '休息大厅', '大堂休息区']) expect(takesSessions(t, false), t).toBe(true);
    expect(takesSessions('派对房', true)).toBe(true);
    // 没开单的轰趴房、娱乐室、客房、大厅电竞不行；不是轰趴房的开着使用单也不行
    for (const t of ['派对房', '轰趴房', '娱乐室', '客房', '大厅电竞']) expect(takesSessions(t, false), t).toBe(false);
    expect(takesSessions('娱乐室', true)).toBe(false);
  });
  await step('没开房时拒绝的那一句、不能安排的那一句', () => {
    expect(partyNotOpenText('P01')).toBe('P01 是轰趴房：先开单计时，再给房里的客人安排康美项目');
    expect(notHostText('E01', '电竞房', false)).toContain('开着的轰趴房');
  });
});

test('房间页上轰趴房的键（noHostBlocks）：开房以后康美那一套能用，只不换房、不补单', async ({ step }) => {
  const party = card('party', '轰趴房', { usageTag: 'A001' });
  await step('轰趴房：加钟、加项目、换技师、换项目、上下钟、F8、候排、提醒都不拦；换房（F7）、补单（bd）照旧拦', () => {
    expect(isServiceRoom(party)).toBe(false);
    expect(isPartyHost(party)).toBe(true);
    for (const k of TECH_ONLY_KEYS) expect(noHostBlocks(party, k), k).toBe(k === 'F7' || k === 'bd');
    expect(noHostText(party)).toContain('不换房、不补单');
  });
  await step('电竞房、娱乐室、虫洞位照旧全拦', () => {
    for (const r of [card('party', '电竞房'), card('party', '娱乐室'), card('hall', '虫洞', { wormhole: true })])
      for (const k of TECH_ONLY_KEYS) expect(noHostBlocks(r, k), `${r.businessType} ${k}`).toBe(true);
  });
  await step('开着（使用单在计时）才算开房；空着的、待清的不算', () => {
    expect(partyOpen(party)).toBe(true);
    expect(partyOpen(card('party', '轰趴房'))).toBe(false);
    expect(partyOpen(card('party', '电竞房', { usageTag: 'A002' }))).toBe(false);
  });
  await step('康美部只看房态（卡片上没有使用单，Codex 审查 #683）：照样认得开着的轰趴房，选中它刷手牌就是安排康美项目', () => {
    const kmParty = card('party', '轰趴房', { usageTag: 'A001', statusOnly: true });
    expect(kmParty.usage).toBeNull();
    expect(partyOpen(kmParty)).toBe(true);
    expect(leisureTagRoute([kmParty], kmParty, 'B009')).toEqual({ kind: 'items', room: kmParty });
    expect(leisureChoices([kmParty], null)).toEqual([{ room: kmParty, act: 'items' }]);
  });
});

test('跟台位一样开的（opensLikeTable）', async ({ step }) => {
  await step('虫洞位、休闲娱乐里开单计时的电竞房算；娱乐室、棋牌房（照旧开单计时）、轰趴房、技师房、康美养生的包房不算', () => {
    expect(opensLikeTable(card('hall', '虫洞', { wormhole: true }))).toBe(true);
    expect(opensLikeTable(card('party', '电竞房'))).toBe(true);
    expect(opensLikeTable(card('party', '大厅电竞'))).toBe(true);
    expect(opensLikeTable(card('hall', '大厅电竞'))).toBe(false);
    expect(opensLikeTable(card('party', '棋牌房'))).toBe(false);
    expect(opensLikeTable(card('party', '娱乐室'))).toBe(false);
    expect(opensLikeTable(card('party', '轰趴房'))).toBe(false);
    expect(opensLikeTable(card('party', '电竞房', { department: 'kangmei' }))).toBe(false);
    expect(opensLikeTable(card('service', 'SPA'))).toBe(false);
  });
  await step('空闲、已预订的能开；待清、待查、维修、占用、在用的不能', () => {
    expect(openable({ status: 'free' })).toBe(true);
    expect(openable({ status: 'booked' })).toBe(true);
    for (const s of ['dirty', 'inspect', 'maintenance', 'blocked', 'in_use'] as const) expect(openable({ status: s }), s).toBe(false);
  });
  await step('这张手牌开着哪一间：使用单的开单手牌、虫洞位上的客人', () => {
    const e = card('party', '电竞房', { key: 'E01', usageTag: 'A001' });
    const w = card('hall', '虫洞', { key: 'W01', stayTag: 'A002' });
    expect(tagOpenAt([e, w], 'A001')).toBe(e);
    expect(tagOpenAt([e, w], 'A002')).toBe(w);
    expect(tagOpenAt([e, w], 'A003')).toBeNull();
  });
  await step('开着的电竞房按回车：非按人按小时直接结束（RF110）；按人按小时进加人/移出/换付费人（JG8/JG43）', () => {
    const plain = card('party', '电竞房', { key: 'E01', usageTag: 'A001' });
    const person = {
      ...plain,
      usage: { ...plain.usage!, people: [{ visitId: 900, tagCode: 'A001', payer: true, joinedAt: '2026-12-18T10:00:00Z', leftAt: null }] },
    } as unknown as RoomCard;
    expect(enterEndsUsageDirectly(plain)).toBe(true);
    expect(stateHintOf(plain)).toContain('回车或按 F6 结束');
    expect(enterEndsUsageDirectly(person)).toBe(false);
    expect(stateHintOf(person)).toContain('回车加人、移出或换付费人');
  });
  await step('最后一位换到还有位置的在用房间（JG50）：非并房单人房允许，并房单人房与多人整间换不允许', () => {
    const single = { guests: [{ visitId: 1 }], merged: [] };
    const singleMerged = { guests: [{ visitId: 1 }], merged: ['M01', 'M02'] };
    const multi = { guests: [{ visitId: 1 }, { visitId: 2 }], merged: [] };
    expect(canMoveIntoOccupiedRoom(single, false)).toBe(true);
    expect(canMoveIntoOccupiedRoom(singleMerged, false)).toBe(false);
    expect(canMoveIntoOccupiedRoom(multi, false)).toBe(false);
    expect(canMoveIntoOccupiedRoom(multi, true)).toBe(true);
  });
});

test('休闲娱乐「房间」页刷到手牌（leisureTagRoute）', async ({ step }) => {
  const e1 = card('party', '电竞房', { key: 'E01' });
  const e2 = card('party', '电竞房', { key: 'E02', usageTag: 'A001' });
  const w1 = card('hall', '虫洞', { key: 'W01', wormhole: true });
  const w2 = card('hall', '虫洞', { key: 'W02', stayTag: 'A002' });
  const p1 = card('party', '轰趴房', { key: 'P01', usageTag: 'A003' });
  const p2 = card('party', '轰趴房', { key: 'P02' });
  const y1 = card('party', '娱乐室', { key: 'Y01' });
  const y2 = card('party', '娱乐室', { key: 'Y02', usageTag: 'A004' });
  const all = [e1, e2, w1, w2, p1, p2, y1, y2];
  await step('跟台位一样：这张手牌开着的电竞房、虫洞，再刷就是问结束（选中哪间都一样）', () => {
    expect(leisureTagRoute(all, null, 'A001')).toEqual({ kind: 'end', room: e2 });
    expect(leisureTagRoute(all, e1, 'A002')).toEqual({ kind: 'end', room: w2 });
    // 娱乐室这类开单计时的，开单的手牌再刷也是问结束
    expect(leisureTagRoute(all, null, 'A004')).toEqual({ kind: 'end', room: y2 });
  });
  await step('开房的那张手牌再刷：问给他安排康美项目还是结束计时', () => {
    expect(leisureTagRoute(all, null, 'A003')).toEqual({ kind: 'opener', room: p1 });
  });
  await step('选中开着的轰趴房再刷别的手牌：给这位客人在这间安排康美项目', () => {
    expect(leisureTagRoute(all, p1, 'B001')).toEqual({ kind: 'items', room: p1 });
  });
  await step('选中空着的电竞房、虫洞：开这一间；选中空着的轰趴房、娱乐室：用这张手牌开单计时（照旧问人数、备注）', () => {
    expect(leisureTagRoute(all, e1, 'B001')).toEqual({ kind: 'open', room: e1 });
    expect(leisureTagRoute(all, w1, 'B001')).toEqual({ kind: 'open', room: w1 });
    expect(leisureTagRoute(all, p2, 'B001')).toEqual({ kind: 'party', room: p2 });
    expect(leisureTagRoute(all, y1, 'B001')).toEqual({ kind: 'party', room: y1 });
  });
  await step('没选中、选中的开着或开不了：照台位问「开哪一间」', () => {
    expect(leisureTagRoute(all, null, 'B001')).toEqual({ kind: 'choose' });
    expect(leisureTagRoute(all, e2, 'B001')).toEqual({ kind: 'choose' });
    expect(leisureTagRoute(all, card('party', '电竞房', { key: 'E09', status: 'dirty' }), 'B001')).toEqual({ kind: 'choose' });
  });
  await step('「开哪一间」：空着的电竞房、虫洞在前（选中的排第一，回车就开它），开着的轰趴房在后（安排康美项目），最多 9 项', () => {
    expect(leisureChoices(all, null).map((x) => `${x.room.key}:${x.act}`)).toEqual(['E01:open', 'W01:open', 'P01:items']);
    expect(leisureChoices(all, w1).map((x) => x.room.key)).toEqual(['W01', 'E01', 'P01']);
    const many = Array.from({ length: 12 }, (_, i) => card('party', '电竞房', { key: `E${i + 10}` }));
    expect(leisureChoices(many, null)).toHaveLength(9);
  });
  await step('虫洞的性别按入场的区带上；儿童区、没查到的问', () => {
    expect(wormholeGenderOf('male')).toBe('male');
    expect(wormholeGenderOf('female')).toBe('female');
    expect(wormholeGenderOf('child')).toBeNull();
    expect(wormholeGenderOf(null)).toBeNull();
  });
});

test('开着的轰趴房点餐挂开房的手牌（roomOrderTarget，与服务端 currentGuestOfSpace 同一个先后）', async ({ step }) => {
  await step('房里有人登记了康美项目也挂开房的那一位；技师房照旧挂第一位登记的客人', () => {
    expect(roomOrderTarget(card('party', '轰趴房', { usageTag: 'A001', guests: ['B001'] }))).toMatchObject({ visitId: 900, tagCode: 'A001' });
    expect(roomOrderTarget(card('service', 'SPA', { guests: ['B001', 'B002'] }))).toMatchObject({ visitId: 100, tagCode: 'B001' });
  });
});
