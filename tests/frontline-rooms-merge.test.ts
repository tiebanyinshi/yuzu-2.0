// 房态新版 8.3.23 照旧版补的（docs/FRONTLINE_MERGE.md 第 3 节「房态」、docs/FRONTLINE_ROOMS.md 第 2.10 节）的纯逻辑：
// 点单每样、整单写备注，派对房开单的人数，登记的开始时间，加钟换别的项目的档次与单价，点单记录里能撤的几行；
// 第二批：选项目时问不问档次与叫法（R-9），搜客人姓名（R-10），「去处理」认哪一笔、选中哪一间（R-12），地址上的筛选（R-13），右键改房态能改成什么（R-11）。
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BookingDetail } from '../src/shared/bookings';
import type { BoardTechnician } from '../src/shared/clockroom';
import type { RoomCard, RoomCategoryView } from '../src/shared/room-center';
import type { RoomOrderHistory, RoomOrderView } from '../src/shared/room-orders';
import type { TechnicianRules } from '../src/shared/technicians';
import type { ServiceItem } from '../src/shared/types';
import type { Permission } from '../src/shared/permissions';
import { MAX_USAGE_GUESTS } from '../src/shared/usages';
import { HOUSEKEEPING_LABELS, MAX_STAY_GUESTS, type RoomBoardRoom } from '../src/shared/rooms';
import {
  ALL_TABS,
  RESUME_TYPES,
  START_AGO_CHOICES,
  bookingCheckin,
  bookingFits,
  bookingProblem,
  cartText,
  canVoidOrder,
  extendPrice,
  filtersFromUrl,
  filtersToUrl,
  hotelStateTargets,
  hotelStateText,
  orderLinesOf,
  parseDateRange,
  parseGuests,
  parseResume,
  readRoomOrder,
  resumeRoomOf,
  roomsByGuestName,
  saveRoomOrder,
  startModeOf,
  startProblem,
  startText,
  startedAtOf,
  stateTargets,
  voidableLines,
} from '../src/client/features/frontline/roomDeskMerge';
import { dualTierOf, tierAsked, tierLabel } from '../src/client/features/frontline/roomDeskModel';

const item = (prices: ServiceItem['prices'], extra: Partial<ServiceItem> = {}) => ({ id: 9, name: '刮痧', price: prices[0]!.price, prices, ...extra }) as ServiceItem;
const tech = (grade: BoardTechnician['grade'], busy: BoardTechnician['busy'] = null) => ({ id: 3, techNo: '07', name: '小林', grade, busy }) as BoardTechnician;
const rules = (tierByGrade: boolean) => ({ enabled: true, requireTechnician: true, tierByGrade }) as TechnicianRules;
const canOnly =
  (...ps: Permission[]) =>
  (p: Permission) =>
    ps.includes(p);

describe('点单写备注（每样、整单）', () => {
  const lines = [
    { id: 1, name: '柠檬茶', price: 1800, qty: 2, note: '少冰' },
    { id: 2, name: '西瓜汁', price: 2200, qty: 1, note: '' },
  ];
  it('购物车的写法：有备注的在括号里', () => {
    expect(cartText(lines)).toBe('柠檬茶×2（少冰）、西瓜汁×1');
    expect(cartText([])).toBe('');
  });
  it('提交的明细：备注空着的不带 note（照旧版点单面板）', () => {
    expect(orderLinesOf(lines)).toEqual([
      { itemId: 1, quantity: 2, note: '少冰' },
      { itemId: 2, quantity: 1 },
    ]);
  });
});

describe('派对房开单的人数', () => {
  it('1 到上限的整数；认全角数字、后面带「人」「位」', () => {
    expect(parseGuests('1')).toBe(1);
    expect(parseGuests(' 12 ')).toBe(12);
    expect(parseGuests('６人')).toBe(6);
    expect(parseGuests('3 位')).toBe(3);
    expect(parseGuests(String(MAX_USAGE_GUESTS))).toBe(MAX_USAGE_GUESTS);
  });
  it('0、超过上限、小数、字母都不认', () => {
    for (const bad of ['0', String(MAX_USAGE_GUESTS + 1), '2.5', 'abc', '', '-1']) expect(parseGuests(bad)).toBeNull();
  });
});

describe('登记的开始时间', () => {
  const NOW = new Date('2026-12-03T14:30:00+08:00').getTime();
  it('可选的几分钟前照旧版登记框', () => {
    expect([...START_AGO_CHOICES]).toEqual([5, 10, 15, 20, 30]);
  });
  it('到房核对开着、先开房候排的一律稍后上钟', () => {
    expect(startModeOf('now', { tagCheck: false, awaitTech: false })).toBe('now');
    expect(startModeOf('at', { tagCheck: true, awaitTech: false })).toBe('later');
    expect(startModeOf('now', { tagCheck: false, awaitTech: true })).toBe('later');
  });
  it('「这一单」一行的写法', () => {
    expect(startText('at', 10, NOW, { tagCheck: false, awaitTech: false })).toBe('已经开始了 · 10 分钟前，按 14:20 开始计时');
    expect(startText('now', 10, NOW, { tagCheck: false, awaitTech: false })).toContain('现在开始');
    expect(startText('later', 10, NOW, { tagCheck: false, awaitTech: false })).toContain('稍后上钟');
    expect(startText('now', 10, NOW, { tagCheck: true, awaitTech: false })).toContain('核对手牌');
    expect(startText('now', 10, NOW, { tagCheck: false, awaitTech: true })).toContain('候排');
  });
  it('技师还在钟上的不能补记开始时间；别的没问题', () => {
    const busy = tech('standard', { sessionId: 1, status: 'serving' } as BoardTechnician['busy']);
    expect(startProblem('at', busy)).toBe('07 号还在钟上，这一钟要等钟，不能补记开始时间');
    expect(startProblem('now', busy)).toBeNull();
    expect(startProblem('at', tech('standard'))).toBeNull();
    expect(startProblem('at', null)).toBeNull();
  });
  it('提交的开始时刻按服务器的钟往前推；不是「已经开始了」不带', () => {
    expect(startedAtOf('at', 15, NOW)).toBe(new Date(NOW - 15 * 60_000).toISOString());
    expect(startedAtOf('now', 15, NOW)).toBeUndefined();
    expect(startedAtOf('later', 15, NOW)).toBeUndefined();
  });
});

describe('加钟换别的项目：档次与单价（照旧版加钟框）', () => {
  const three = item([
    { tier: 'standard', price: 9800 },
    { tier: 'professional', price: 12800 },
    { tier: 'premium', price: 16800 },
  ]);
  it('价格跟技师等级走：按这位技师的等级取价，提交时不带档次', () => {
    expect(extendPrice(three, tech('professional'), rules(true), null)).toEqual({ tier: 'professional', unit: 12800, sendTier: undefined });
  });
  it('不跟等级：用选的那一档，没选用第一档；提交时带档次', () => {
    expect(extendPrice(three, tech('professional'), rules(false), 'premium')).toEqual({ tier: 'premium', unit: 16800, sendTier: 'premium' });
    expect(extendPrice(three, tech('professional'), rules(false), null)).toEqual({ tier: 'standard', unit: 9800, sendTier: 'standard' });
  });
  it('只有一档的项目跟不跟等级都带这一档', () => {
    const one = item([{ tier: 'standard', price: 9900 }]);
    expect(extendPrice(one, tech('premium'), rules(true), null)).toEqual({ tier: 'standard', unit: 9900, sendTier: 'standard' });
  });
  it('技师的等级在价目表上没有这一档：单价为空（页面拦下）', () => {
    const old = item([
      { tier: 'standard', price: 9800 },
      { tier: 'professional', price: 12800 },
    ]);
    expect(extendPrice(old, tech('premium'), rules(true), null).unit).toBeNull();
  });
  // 1205-10 原来按专业价（RD10）；店主 2026-12-06（1206-04，RE04）改为标准技师做不了只有专业、优选两档的项目
  it('1206-04：标准技师加钟换成只有专业、优选两档的项目：没有这一档，单价为空（页面拦下）', () => {
    const dual = item([
      { tier: 'professional', price: 12800 },
      { tier: 'premium', price: 16800 },
    ]);
    expect(extendPrice(dual, tech('standard'), rules(true), null)).toEqual({ tier: 'standard', unit: null, sendTier: undefined });
    expect(extendPrice(dual, tech('professional'), rules(true), null)).toEqual({ tier: 'professional', unit: 12800, sendTier: undefined });
  });
});

describe('点单记录里能撤的几行（照旧版点单记录）', () => {
  const line = (lineId: number, status: 'posted' | 'voided') => ({
    lineId,
    name: `菜${lineId}`,
    quantity: 1,
    unitPrice: 1000,
    amount: 1000,
    note: '',
    status,
    voidReason: null,
    voidedByName: null,
    voidedAt: null,
  });
  const order = (id: number, outlet: RoomOrderView['outlet'], visitOpen: boolean, lines: RoomOrderView['lines']) => ({ id, outlet, visitOpen, tagCode: 'A801', lines }) as RoomOrderView;
  const h = {
    orders: [order(2, 'water', true, [line(21, 'posted'), line(22, 'voided')]), order(1, 'fruit', true, [line(11, 'posted')]), order(0, 'water', false, [line(1, 'posted')])],
  } as RoomOrderHistory;
  it('前台挂账能撤所有出品口的；客人已结账的、已经退掉的不列', () => {
    expect(voidableLines(h, canOnly('frontdesk.operate')).map((x) => x.l.lineId)).toEqual([21, 11]);
  });
  it('只有水吧退菜权限的只列水吧的', () => {
    expect(voidableLines(h, canOnly('dining.voidWater')).map((x) => x.l.lineId)).toEqual([21]);
    expect(canVoidOrder({ outlet: 'fruit' }, canOnly('dining.voidWater'))).toBe(false);
  });
  it('都没有权限：一行也不列', () => {
    expect(voidableLines(h, canOnly())).toEqual([]);
  });
});

describe('选项目时问不问档次、怎么叫（照旧版登记框、加项目框、补单框，R-9）', () => {
  const dual = item(
    [
      { tier: 'premium', price: 16800 },
      { tier: 'professional', price: 12800 },
    ],
    { catalogCategory: { code: 'massage', name: '按摩' } } as Partial<ServiceItem>,
  );
  const three = item([
    { tier: 'standard', price: 9800 },
    { tier: 'professional', price: 12800 },
  ]);
  const one = item([{ tier: 'standard', price: 9900 }]);
  it('双价项目（价目表来的、专业价 + 资深价）跟不跟等级都问；别的多档项目价格不跟等级才问；一档的不问', () => {
    expect(tierAsked(dual, rules(true))).toBe(true);
    expect(tierAsked(dual, rules(false))).toBe(true);
    expect(tierAsked(three, rules(false))).toBe(true);
    expect(tierAsked(three, rules(true))).toBe(false);
    expect(tierAsked(one, rules(false))).toBe(false);
  });
  it('双价项目没选按专业价派技师，选了资深价按资深价；不是双价的为空', () => {
    expect(dualTierOf(dual, null)).toBe('professional');
    expect(dualTierOf(dual, 'premium')).toBe('premium');
    expect(dualTierOf(three, 'professional')).toBeNull();
    expect(dualTierOf(null, null)).toBeNull();
  });
  it('价目表来的项目叫「专业价」「资深价」，别的照收银项目的档次名', () => {
    expect(tierLabel(dual, 'premium')).toBe('资深价');
    expect(tierLabel(dual, 'professional')).toBe('专业价');
    expect(tierLabel(three, 'professional')).toBe('专业');
  });
});

const room = (x: Partial<RoomCard>) =>
  ({ key: 's1', categoryKey: 'c1', kind: 'service', spaceId: 1, code: 'A101', name: '', status: 'free', guests: [], guestText: null, hotel: null, usage: null, ...x }) as RoomCard;
const guest = (name: string) => ({ visitId: 7, tagCode: 'A12', guest: name, sessions: [] }) as unknown as RoomCard['guests'][number];

describe('搜客人姓名（照旧版房态的搜索，R-10）', () => {
  const rooms = [
    room({ key: 's1', code: 'A101', guests: [guest('王先生')], guestText: '王先生', status: 'in_use' }),
    room({ key: 's2', code: 'A102', guests: [guest('手牌 B3')], guestText: '手牌 B3', status: 'in_use' }),
    room({ key: 'r3', code: '8301', kind: 'hotel', hotel: { stay: { guestLabel: '李 女士', tagCode: 'C9' } } as RoomCard['hotel'], guestText: '手牌 C9', status: 'in_use' }),
    room({ key: 's4', code: 'A103' }),
  ];
  it('按客人的称呼、会员名、客房的入住人找，包含就算、不管空格', () => {
    expect(roomsByGuestName(rooms, '王').map((r) => r.key)).toEqual(['s1']);
    expect(roomsByGuestName(rooms, '李女士').map((r) => r.key)).toEqual(['r3']);
    expect(roomsByGuestName(rooms, '手牌').map((r) => r.key)).toEqual(['s2', 'r3']);
  });
  it('没有汉字的不按姓名找（房号、手牌、工号、首字母在别处查）', () => {
    expect(roomsByGuestName(rooms, 'A101')).toEqual([]);
    expect(roomsByGuestName(rooms, 'B3')).toEqual([]);
    expect(roomsByGuestName(rooms, 'wxs')).toEqual([]);
  });
});

describe('顶部「结果待确认」的「去处理」（PendingBanner 带来的，R-12）', () => {
  const q = (s: string) => new URLSearchParams(s);
  it('横幅送到房态的 11 类都认', () => {
    expect([...RESUME_TYPES].sort()).toEqual(
      ['room_checkin', 'room_close', 'room_deposit', 'room_extend', 'room_order', 'room_refund', 'space_dispatch', 'space_state', 'usage_cancel', 'usage_end', 'usage_open'].sort(),
    );
  });
  it('各类带的那一样：入住带房间，入住单的几样带入住单，开单、房间动作带空间，结束、撤单带使用单，点单带房间卡片', () => {
    expect(parseResume(q('resume=room_checkin&r=5'))).toMatchObject({ type: 'room_checkin', roomId: 5 });
    expect(parseResume(q('resume=room_deposit&s=9'))).toMatchObject({ type: 'room_deposit', stayId: 9 });
    expect(parseResume(q('resume=space_dispatch&sp=12'))).toMatchObject({ type: 'space_dispatch', spaceId: 12 });
    expect(parseResume(q('resume=usage_cancel&sp=12&u=4'))).toMatchObject({ type: 'usage_cancel', spaceId: 12, usageId: 4 });
    expect(parseResume(q('resume=room_order&rk=s12'))).toMatchObject({ type: 'room_order', roomKey: 's12' });
  });
  it('没带那一类要的那一样、编号不对、不是送到房态的类：不认', () => {
    expect(parseResume(q('resume=room_order'))).toBeNull();
    expect(parseResume(q('resume=room_close&r=5'))).toBeNull();
    expect(parseResume(q('resume=usage_end&u=-1'))).toBeNull();
    expect(parseResume(q('resume=room_order&rk=x1'))).toBeNull();
    expect(parseResume(q('resume=checkout&v=3'))).toBeNull();
    expect(parseResume(q('tab=hotel'))).toBeNull();
  });
  it('选中哪一间：照那一类带的那一样对房间；对不上（入住单退了、使用单结束了）为空，在右栏单独处理', () => {
    const rooms = [room({ key: 's12', spaceId: 12, usage: { id: 4 } as RoomCard['usage'] }), room({ key: 'r5', kind: 'hotel', spaceId: 12, hotel: { id: 5, stay: { id: 9 } } as RoomCard['hotel'] })];
    const at = (s: string) => parseResume(q(s))!;
    expect(resumeRoomOf(rooms, at('resume=space_state&sp=12'))?.key).toBe('s12');
    expect(resumeRoomOf(rooms, at('resume=usage_end&u=4'))?.key).toBe('s12');
    expect(resumeRoomOf(rooms, at('resume=room_checkin&r=5'))?.key).toBe('r5');
    expect(resumeRoomOf(rooms, at('resume=room_refund&s=9'))?.key).toBe('r5');
    expect(resumeRoomOf(rooms, at('resume=room_order&rk=r5'))?.key).toBe('r5');
    expect(resumeRoomOf(rooms, at('resume=room_close&s=10'))).toBeNull();
    expect(resumeRoomOf(rooms, at('resume=usage_end&u=5'))).toBeNull();
  });
});

describe('地址上的筛选（照旧版房态认的那几样，R-13）', () => {
  const cats = [
    { key: 'c1', source: 'service' },
    { key: 'c7', source: 'party' },
    { key: 'c8', source: 'party' },
    { key: 'c9', source: 'hotel' },
  ] as Pick<RoomCategoryView, 'key' | 'source'>[];
  const read = (s: string) => filtersFromUrl(new URLSearchParams(s), cats, [3, 4]);
  it('tab 是房型的键；hotel / party 是第一个客房 / 派对房页签；对不上的当「全部」', () => {
    expect(read('tab=c8').tab).toBe('c8');
    expect(read('tab=party').tab).toBe('c7');
    expect(read('tab=hotel').tab).toBe('c9');
    expect(read('tab=c99').tab).toBe(ALL_TABS);
    expect(read('').tab).toBe(ALL_TABS);
  });
  it('status、overnight=1、zone（分区编号或 none）；对不上的当没写', () => {
    expect(read('status=dirty&overnight=1&zone=4')).toEqual({ tab: ALL_TABS, status: 'dirty', overnight: true, zone: 4, view: 'cards' });
    expect(read('status=nope&overnight=yes&zone=5')).toEqual({ tab: ALL_TABS, status: null, overnight: false, zone: null, view: 'cards' });
    expect(read('zone=none').zone).toBe('none');
  });
  it('view=map 是平面图（R-17），别的都是房间卡片', () => {
    expect(read('view=map').view).toBe('map');
    expect(read('view=cards').view).toBe('cards');
    expect(read('view=MAP').view).toBe('cards');
  });
  it('写回地址：「全部」与没筛的不写，「去处理」与预约（booking）带来的去掉，别的照留', () => {
    const p = new URLSearchParams('resume=space_state&sp=12&r=1&s=2&u=3&v=4&rk=s1&booking=8&view=map&status=free&x=1');
    expect(filtersToUrl(p, { tab: 'c7', status: null, overnight: true, zone: 'none', view: 'cards' }).toString()).toBe('x=1&tab=c7&overnight=1&zone=none');
    expect(filtersToUrl(p, { tab: ALL_TABS, status: 'maintenance', overnight: false, zone: 3, view: 'map' }).toString()).toBe('view=map&status=maintenance&x=1&zone=3');
    // 读进来再写回去不变
    const back = filtersToUrl(new URLSearchParams('tab=c8&status=dirty&overnight=1&zone=4'), read('tab=c8&status=dirty&overnight=1&zone=4'));
    expect(back.toString()).toBe('tab=c8&status=dirty&overnight=1&zone=4');
  });
});

describe('右键改房态能改成什么（照旧版房态的右键菜单 stateTargets，R-11）', () => {
  const keys = (x: Partial<RoomCard>) => stateTargets(room(x)).map((t) => t.key);
  it('待清：清洁完成、维修；维修中：恢复使用、改维修信息；空闲、已预订：待清、维修', () => {
    expect(keys({ status: 'dirty' })).toEqual(['cleaned', 'maintenance']);
    expect(keys({ status: 'maintenance' })).toEqual(['restore', 'maintenance']);
    expect(keys({ status: 'free' })).toEqual(['dirty', 'maintenance']);
    expect(keys({ status: 'booked' })).toEqual(['dirty', 'maintenance']);
  });
  it('有客人在用的不能改；客房不走这一张（客房按自己的房态改，R-19）', () => {
    expect(keys({ status: 'in_use' })).toEqual([]);
    expect(keys({ kind: 'hotel', status: 'free' })).toEqual([]);
  });
});

// ── 8.3.23 第三批（R-17 至 R-21） ──

describe('客房改房态（照旧版客房的改房态框，R-19）', () => {
  const stay = { id: 5 } as NonNullable<RoomBoardRoom['stay']>;
  const keys = (housekeeping: RoomBoardRoom['housekeeping'], occupied = false) => hotelStateTargets({ housekeeping, stay: occupied ? stay : null }).map((t) => t.key);
  it('能改成的不含现在这一样', () => {
    expect(keys('dirty')).toEqual(['clean', 'maintenance']);
    expect(keys('clean')).toEqual(['dirty', 'maintenance']);
    expect(keys('maintenance')).toEqual(['clean', 'dirty']);
  });
  it('有人住的不能设维修', () => {
    expect(keys('dirty', true)).toEqual(['clean']);
    expect(keys('clean', true)).toEqual(['dirty']);
  });
  it('打扫好了按住没住分开写；维修要写原因（带「…」）', () => {
    expect(hotelStateText('clean', false)).toBe('已打扫（空闲）');
    expect(hotelStateText('clean', true)).toBe('已打扫（在住）');
    expect(hotelStateText('dirty', false)).toBe(HOUSEKEEPING_LABELS.dirty);
    expect(hotelStateTargets({ housekeeping: 'clean', stay: null }).map((t) => t.label)).toEqual([HOUSEKEEPING_LABELS.dirty, '维修…']);
  });
});

describe('房号倒序记在这台设备上（R-18，与旧版房态同一个键）', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('倒序记下来，正序删掉', () => {
    const m = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
    expect(readRoomOrder()).toBe('asc');
    saveRoomOrder('desc');
    expect(m.get('yuzu.roomCenter.order')).toBe('desc');
    expect(readRoomOrder()).toBe('desc');
    saveRoomOrder('asc');
    expect(m.has('yuzu.roomCenter.order')).toBe(false);
    expect(readRoomOrder()).toBe('asc');
  });
  it('存不进、读不出（隐私窗口、清过站点数据）：按默认从小到大，不报错', () => {
    const boom = () => {
      throw new Error('blocked');
    };
    vi.stubGlobal('localStorage', { getItem: boom, setItem: boom, removeItem: boom });
    expect(readRoomOrder()).toBe('asc');
    expect(() => saveRoomOrder('desc')).not.toThrow();
  });
});

describe('按预约入住（照旧版房态的 ?booking=，R-20）', () => {
  const bk = (x: Partial<BookingDetail> = {}) =>
    ({
      id: 8,
      bookingNo: 'YD2026',
      kind: 'room',
      status: 'arrived',
      service: null,
      arrivalTagCode: 'A12',
      guests: 2,
      memberName: null,
      guestName: '王先生',
      roomTypeName: '大床房',
      ...x,
    }) as BookingDetail;
  it('只认已到店、还没入住的客房预约', () => {
    expect(bookingProblem(bk())).toBeNull();
    expect(bookingProblem(bk({ status: 'confirmed' }))).toBe('预约 YD2026 不是已到店的客房预约');
    expect(bookingProblem(bk({ kind: 'technician' }))).toBe('预约 YD2026 不是已到店的客房预约');
    expect(bookingProblem(bk({ service: { kind: 'stay', no: 'RZ1' } }))).toBe('预约 YD2026 已经入住了（RZ1）');
  });
  it('带上到店的手牌、人数（1 到上限）、称呼（会员名优先，最多 16 个字）', () => {
    expect(bookingCheckin(bk())).toEqual({ tagCode: 'A12', guests: 2, guestLabel: '王先生' });
    expect(bookingCheckin(bk({ arrivalTagCode: null, guests: 0, memberName: '林会员' }))).toEqual({ tagCode: '', guests: 1, guestLabel: '林会员' });
    expect(bookingCheckin(bk({ guests: 99 })).guests).toBe(MAX_STAY_GUESTS);
    expect(bookingCheckin(bk({ guestName: '一二三四五六七八九十一二三四五六七八' })).guestLabel).toHaveLength(16);
  });
  it('标出来的：空闲、同房型的客房', () => {
    const hotel = (status: RoomBoardRoom['status'], typeName: string) => room({ kind: 'hotel', hotel: { status, typeName } as RoomBoardRoom });
    expect(bookingFits(hotel('vacant', '大床房'), '大床房')).toBe(true);
    expect(bookingFits(hotel('vacant', '双床房'), '大床房')).toBe(false);
    expect(bookingFits(hotel('dirty', '大床房'), '大床房')).toBe(false);
    expect(bookingFits(room({ kind: 'service' }), '大床房')).toBe(false);
  });
});

describe('客房详情换日子（照旧版房间详情，R-21）', () => {
  const today = '2026-12-03';
  it('起止日期：带年份、不带年份、只一天，分隔写法都认', () => {
    expect(parseDateRange('2026-11-01 2026-11-30', today)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(parseDateRange('11-01~11-30', today)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(parseDateRange('11/1 至 11/30', today)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(parseDateRange('2026-11-03', today)).toEqual({ from: '2026-11-03', to: '2026-11-03' });
  });
  it('不带年份、算出来晚于今天的按去年', () => {
    expect(parseDateRange('12-25', today)).toEqual({ from: '2025-12-25', to: '2025-12-25' });
  });
  it('看不懂、倒过来、晚于今天、超过 92 天的写原因', () => {
    expect(parseDateRange('abc', today)).toEqual({ error: '日期看不懂，例如 2026-11-01 或 11-01' });
    expect(parseDateRange('2026-02-30', today)).toEqual({ error: '日期看不懂，例如 2026-11-01 或 11-01' });
    expect(parseDateRange('11-30 11-01', today)).toEqual({ error: '开始日期不能晚于结束日期' });
    expect(parseDateRange('2026-12-01 2026-12-04', today)).toEqual({ error: '结束日期不能晚于今天' });
    expect(parseDateRange('2026-09-03 2026-12-03', today)).toEqual({ from: '2026-09-03', to: '2026-12-03' });
    expect(parseDateRange('2026-09-02 2026-12-03', today)).toEqual({ error: '一次最多查 92 天' });
  });
});
