// 康美部的账户（FT-13）换房被拦时的说法（店主 2026-12-16，docs/CRM_ROOM_FLOW.md 第 60 节；Codex 审查 P1），不要数据库：
// 房里客人与钟单号（ROOM_IN_USE）、预约的单号与客人（ROOM_BOOKED）、维修原因（ROOM_MAINTENANCE）、占用原因（ROOM_BLOCKED，第 70 节）、项目名称（ROOM_NOT_FOR_ITEM）不写，details 不带；
// 别的拦法原样（手牌号、房号、房型康美部本来看得到）；钟房、前厅的账户原样。连库的那一半在 tests/kangmei-room-dispatch.test.ts「换房」。
// 有「房内项目操作」的康美部看完整房内明细（RF125），房间本身的维修、占用、待清说明照旧不给（RF120、RF132，sessionDetailCard）；
// 今天订这间房的预约只给时段与人数，不给单号与称呼（RF157），页面上几处说法跟着写「这间已订」；加钟被预约拦下时康美部与包房终端都换说法（RF158）。
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { RoomCard as RoomCardView } from '../src/client/features/frontline/RoomCard';
import { RoomDetailBox } from '../src/client/features/frontline/RoomDeskSide';
import { GuestProfileBox } from '../src/client/features/frontline/roomDeskGuest';
import { blankRow, planArrange, roomPicks, type ArrangeEnv } from '../src/client/features/frontline/roomArrangeModel';
import { bookedTyped, bookingClash } from '../src/client/features/frontline/roomDeskCrm';
import type { Actor } from '../src/server/lib/context';
import { AppError, conflict, unprocessable } from '../src/server/lib/errors';
import { arrangeOnlyGuest, refuseAsStatusOnly, refuseOpening, sessionDetailCard, statusOnlyRefusal } from '../src/server/modules/room-center-cards';
import type { RoomCard, RoomGuestLookup } from '../src/shared/room-center';
import type { ServiceItem } from '../src/shared/types';

const km = { role: 'staff', position: 'kangmei.staff', duties: [] } as unknown as Actor;
const desk = { role: 'staff', position: 'front.staff', duties: [] } as unknown as Actor;
/** 房里的平板、对客按摩屏登录的终端号：客人自己看得到屏 */
const terminal = { role: 'room_terminal', position: null, duties: [] } as unknown as Actor;

const leaky = [
  conflict('ROOM_IN_USE', 'S711 这个时段已有有效订单：ZD-SYN-1（王合成（手牌 K001），10:00–11:30）', { conflicts: [{ no: 'ZD-SYN-1', guest: '王合成' }] }),
  conflict('ROOM_BOOKED', 'S711 这个时段已有预约 YY-SYN-1（合成预约客，10:00–12:00），不能再排', { conflicts: [{ no: 'YY-SYN-1', guest: '合成预约客' }] }),
  conflict('ROOM_MAINTENANCE', 'S711 在维修（合成：空调漏水），不参与自动派房：要用请手动选这间，或换一间'),
  conflict('ROOM_BLOCKED', 'S711 占用中（合成：留给老板的朋友）：不能安排项目、开房、计费，取消占用以后才能用，请换一间'),
  unprocessable('ROOM_NOT_FOR_ITEM', '「合成全身康疗」只能在 SPA 房做，S711 不行'),
];

describe('康美部换房被拦时的说法', () => {
  it('五种会带出客人、预约、维修与占用原因、项目的拦法：照样拦（同一个代码、同一个状态），说法只写房号，不带 details', () => {
    for (const e of leaky) {
      const r = statusOnlyRefusal(e, 'S711 · 合成SPA 甲') as AppError;
      expect(r).toBeInstanceOf(AppError);
      expect([r.status, r.code]).toEqual([e.status, e.code]);
      expect(r.message.startsWith('S711 · 合成SPA 甲 ')).toBe(true);
      expect(r.message).not.toMatch(/ZD-SYN|YY-SYN|王合成|合成预约客|空调漏水|老板的朋友|合成全身康疗/);
      expect(r.details).toBeUndefined();
    }
  });

  it('别的拦法与不是业务错误的原样', () => {
    const full = conflict('ROOM_FULL', '已达房间人数上限：S711 核定 2 人，现在 2 位（手牌 K001、K002）');
    expect(statusOnlyRefusal(full, 'S711')).toBe(full);
    const crash = new Error('connection reset');
    expect(statusOnlyRefusal(crash, 'S711')).toBe(crash);
  });

  it('只对康美部的账户改说法；前厅、钟房的照旧全写', () => {
    const e = leaky[1]!;
    expect(() => refuseAsStatusOnly(desk, { label: 'S711' })(e)).toThrow(e);
    let thrown: unknown;
    try {
      refuseAsStatusOnly(km, { label: 'S711' })(e);
    } catch (x) {
      thrown = x;
    }
    expect(thrown).not.toBe(e);
    expect((thrown as AppError).code).toBe('ROOM_BOOKED');
    expect((thrown as AppError).message).not.toContain('YY-SYN-1');
  });

  it('加钟、单间登记被预约拦下：康美部与包房终端都不写下一位客人的单号、称呼，也不带 details；前厅照旧全写（RF116、RF158）', () => {
    const e = leaky[1]!;
    const said = (actor: Actor) => {
      try {
        refuseOpening(actor, 'S711')(e);
      } catch (x) {
        return x as AppError;
      }
      throw new Error('没有抛出来');
    };
    for (const actor of [km, terminal]) {
      const r = said(actor);
      expect([r.status, r.code]).toEqual([409, 'ROOM_BOOKED']);
      expect(r.message).toContain('S711 这个时段已有预约');
      expect(r.message).not.toMatch(/YY-SYN|合成预约客|10:00/);
      expect(r.details).toBeUndefined();
    }
    expect(said(desk)).toBe(e);
  });
});

describe('有「房内项目操作」的康美部看到的房间卡片（RF125、RF120、RF132）', () => {
  const card = {
    key: 's1',
    code: 'S711',
    status: 'in_use',
    version: 7,
    guests: [{ tagCode: 'K001', guest: '王合成（手牌 K001）', amount: 98000, sessions: [{ sessionNo: 'ZD-SYN-1', techNo: '01' }], queued: [] }],
    guestText: '王合成（手牌 K001）',
    techText: '01 合成技师',
    amount: 98000,
    booking: { id: 1, bookingNo: 'YY-SYN-1', guest: '合成预约客', guests: 2, startsAt: '2026-12-24T10:00:00.000Z', endsAt: '2026-12-24T12:00:00.000Z' },
    maintenance: { reason: '合成：空调漏水', expectedAt: '2026-12-24T18:00:00.000Z', pending: 'dirty' },
    blocked: { reason: '合成：留给老板的朋友', at: '2026-12-24T08:00:00.000Z', by: '合成店主' },
    dirtySince: '2026-12-24T09:00:00.000Z',
    dirtyNote: '合成：茶水打翻',
    dirtyOvernight: true,
    cleanTask: { id: 3, kind: 'clean', assigneeId: 9 },
    fee: { state: 'running' },
  } as unknown as RoomCard;

  it('客人、项目、技师、金额照给；维修、占用、几点起待清与说明不给，别的格子原样', () => {
    const { maintenance, blocked, dirtySince, dirtyNote, ...rest } = card;
    expect([maintenance, blocked, dirtySince, dirtyNote].every(Boolean)).toBe(true);
    const seen = sessionDetailCard(card, true);
    expect(seen).toEqual({ ...rest, maintenance: null, blocked: null, dirtySince: null, dirtyNote: '', booking: { ...card.booking, bookingNo: '', guest: '' } });
    expect(JSON.stringify(seen)).not.toMatch(/空调漏水|老板的朋友|茶水打翻|YY-SYN-1|合成预约客/);
  });

  it('今天订这间房的预约：时段、人数照给，单号与称呼不给；有看预约权限的（第三个参数）照旧给全；没有预约的还是没有（RF157）', () => {
    const { startsAt, endsAt, guests } = card.booking!;
    expect(sessionDetailCard(card, true).booking).toEqual({ id: 1, bookingNo: '', guest: '', guests, startsAt, endsAt });
    expect(sessionDetailCard(card, true, true).booking).toEqual(card.booking);
    expect(sessionDetailCard({ ...card, booking: null }, true).booking).toBeNull();
  });

  it('排着的钟撞上技师的预约没派成：记下的原因里照给几点到几点，不给单号与称呼；能看技师预约的（第四个参数）照旧给全（RF158）', () => {
    const why = '02 号 合成技师02 13:30–14:30 有预约（YY-SYN-T2，王合成（老客）），这一钟会和预约冲突：是预约的客人到了，请先在「预约」里点到店';
    const queued = (holdReason: string | null) => ({ ...card, guests: [{ ...card.guests[0]!, queued: [{ id: 5, holdReason }] }] }) as unknown as RoomCard;
    const told = (r: RoomCard) => r.guests[0]!.queued[0]!.holdReason;
    expect(told(sessionDetailCard(queued(why)))).toBe('02 号 合成技师02 13:30–14:30 有预约，这一钟会和预约冲突：是预约的客人到了，请先在「预约」里点到店');
    expect(told(sessionDetailCard(queued(why), false, false, true))).toBe(why);
    // 约的客人已经在店的（JD7）：手牌号也不给，约的几点照给
    const here = '02 号 合成技师02 13:30–14:30 有预约（YY-SYN-T2，王合成（老客）），这一钟会和预约冲突：这位客人已经在店（手牌 E003），约的是 13:30，请换一位技师或等他做完';
    expect(told(sessionDetailCard(queued(here)))).toBe('02 号 合成技师02 13:30–14:30 有预约，这一钟会和预约冲突：这位客人已经在店，约的是 13:30，请换一位技师或等他做完');
    expect(told(sessionDetailCard(queued(here), false, false, true))).toBe(here);
    // 别的原因（停牌、下牌）与还没到点的原样
    expect(told(sessionDetailCard(queued('02 号 合成技师02停牌中')))).toBe('02 号 合成技师02停牌中');
    expect(told(sessionDetailCard(queued(null)))).toBeNull();
  });

  it('房费看第二个参数（能管计费的才给）', () => {
    expect(sessionDetailCard(card, true).fee).toEqual({ state: 'running' });
    expect(sessionDetailCard(card).fee).toBeNull();
  });
});

describe('看不到单号的预约在页面上怎么写（RF157）', () => {
  const T0 = Date.parse('2026-12-24T09:30:00.000Z');
  const full = {
    key: 's1',
    spaceId: 1,
    code: 'S711',
    name: null,
    kind: 'service',
    businessType: 'SPA',
    categoryKey: 't:SPA',
    department: 'kangmei',
    status: 'booked',
    capacity: 2,
    guests: [],
    merged: [],
    orders: null,
    usage: null,
    hotel: null,
    maintenance: null,
    blocked: null,
    itemCategories: ['足疗'],
    preferredCategories: [],
    booking: { id: 1, bookingNo: 'YY-SYN-1', guest: '合成预约客', guests: 2, startsAt: '2026-12-24T10:00:00.000Z', endsAt: '2026-12-24T12:00:00.000Z' },
  } as unknown as RoomCard;
  const cut = sessionDetailCard(full);
  const item = {
    id: 1,
    name: '合成足疗',
    category: '足疗',
    active: true,
    technicianRequired: true,
    gender: null,
    catalogCategory: null,
    durationMinutes: 90,
    prices: [{ tier: 'standard', price: 19800 }],
    roomCategoryIds: [],
    roomSpaceIds: [],
  } as unknown as ServiceItem;
  const env = (room: RoomCard) =>
    ({
      items: [item],
      rooms: [room],
      techs: [],
      rules: { enabled: true, tierByGrade: false },
      capacityCheck: true,
      designatedIdleOnly: true,
      defaultMinutes: 60,
      now: T0,
      pendingVisit: () => false,
    }) as unknown as ArrangeEnv;
  const row = { ...blankRow('r1'), tag: 'F001', guest: { visitId: 1, tagCode: 'F001', zone: 'female', guest: '女宾散客', registeredIn: null } as unknown as RoomGuestLookup, itemId: 1, roomKey: 's1' };
  const picked = (room: RoomCard) => roomPicks(env(room), item, [])[0]!;
  const planned = (room: RoomCard) => planArrange([row], env(room)).problems[0]!.text;
  const typed = (room: RoomCard) => bookedTyped('S711', room.booking!).join('；');
  const cardHtml = (room: RoomCard) => renderToStaticMarkup(h(RoomCardView, { room, now: T0, hint: null, onOpen: () => {}, onDetail: () => {} }));
  const detailHtml = (room: RoomCard) => renderToStaticMarkup(h(MemoryRouter, null, h(RoomDetailBox, { room, now: T0, dispatchedAt: () => null, acts: [], showMoney: false, canBook: false })));

  it('撞没撞上照旧算得出来：自动排房、换房照旧避开这间', () => {
    for (const minutes of [20, 90]) expect(bookingClash(cut, T0, minutes)).toBe(bookingClash(full, T0, minutes));
    expect(bookingClash(cut, T0, 90)).toBe(true);
    expect([picked(cut).ok, picked(full).ok]).toEqual([false, false]);
  });

  it('选房列表、敲房号、逐行核对、房间卡片、右栏详情五处都写「这间已订」，不留空括号；看得到的照旧写单号与称呼', () => {
    const at: [string, (room: RoomCard) => string][] = [
      ['选房列表', (r) => picked(r).why!],
      ['敲房号', typed],
      ['逐行核对', planned],
      ['房间卡片', cardHtml],
      ['右栏详情', detailHtml],
    ];
    for (const [where, text] of at) {
      expect(text(cut), where).toContain('这间已订');
      expect(text(cut), where).not.toMatch(/（）|（，| · {2}·|：\s*·|YY-SYN|合成预约客/);
      expect(text(full), where).toMatch(/YY-SYN-1|合成预约客/);
      expect(text(full), where).not.toContain('这间已订');
    }
  });
});

describe('康美部查手牌裁剪（arrangeOnlyGuest，2027-01-02）', () => {
  const full = {
    visitId: 9,
    tagCode: 'A6020',
    zone: 'male',
    guest: '林合成',
    memberGradeLabel: 'VIP 3',
    checkedInAt: '2027-01-02T01:00:00Z',
    billAmount: 88800,
    registeredIn: null,
    profile: {
      gender: '男',
      phone: '138****8888',
      dining: { amount: 26800, count: 3, lastAt: '2027-01-02T02:00:00Z' },
      massage: { amount: 62000, count: 1, lastAt: '2027-01-02T02:30:00Z' },
      remark: '肩颈怕痒，按摩力度偏轻',
    },
    itemNotes: [{ at: '2027-01-02T02:00:00Z', room: 'S201 · 泰式SPA', item: '泰式古法按摩', note: '重点按肩背' }],
  } as unknown as RoomGuestLookup;

  it('保留会员档阶、前台备注与上次项目备注（有 room.session 时带项目名、撤权时隐去项目名）；隐藏手机号与消费金额，并标注 spendHidden', () => {
    const kmView = arrangeOnlyGuest(full, true);
    expect(kmView.memberGradeLabel).toBe('VIP 3');
    expect(kmView.billAmount).toBe(0);
    expect(kmView.profile).toEqual({
      spendHidden: true,
      gender: '男',
      phone: null,
      dining: { amount: 0, count: 0, lastAt: null },
      massage: { amount: 0, count: 0, lastAt: null },
      remark: '肩颈怕痒，按摩力度偏轻',
    });
    expect(kmView.itemNotes).toEqual(full.itemNotes);

    const kmNoSession = arrangeOnlyGuest(full, false);
    expect(kmNoSession.itemNotes).toEqual([{ ...full.itemNotes[0]!, item: null }]);

    const html = renderToStaticMarkup(h(GuestProfileBox, { guest: kmView, showMoney: false }));
    expect(html).toContain('肩颈怕痒，按摩力度偏轻');
    expect(html).toContain('重点按肩背');
    expect(html).toContain('泰式古法按摩');
    expect(html).not.toContain('room-guest-spend-餐饮娱乐');
    expect(html).not.toContain('room-guest-spend-按摩项目');
  });
});
