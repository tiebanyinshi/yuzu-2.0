// 重点观察：正常只显支持房型、大堂项目全非客房通用、自动排房不跨、康美部手动跨房型需二次确认且排除客房；到期 2027-02-19；来源 PR #867
import { describe, expect, it } from 'vitest';
import type { RoomCard, RoomGuestLookup } from '../src/shared/room-center';
import type { ServiceItem } from '../src/shared/types';
import { autoArrange, blankRow, overrideRoomFitText, overrideRoomPicks, planArrange, roomFacets, roomPicks, soloArrangeBody, type ArrangeEnv } from '../src/client/features/frontline/roomArrangeModel';

const mkRoom = (code: string, businessType: string, kind: RoomCard['kind'], categoryKey: string, extra: Partial<RoomCard> = {}): RoomCard => ({
  key: `s${code}`,
  spaceId: Number(code.replace(/\D/g, '')) || 1,
  code,
  name: code,
  floor: '3F',
  businessType,
  kind,
  department: 'kangmei',
  categoryKey,
  capacity: 1,
  status: 'free',
  version: 1,
  guests: [],
  usage: null,
  usageOpen: false,
  usagePriced: false,
  hotel: kind === 'hotel' ? ({ id: 99, roomNo: code } as RoomCard['hotel']) : null,
  maintenance: null,
  blocked: null,
  dirtySince: null,
  dirtyNote: '',
  dirtyOvernight: false,
  hallZone: null,
  booking: null,
  merged: [],
  guestText: null,
  techText: null,
  since: null,
  amount: null,
  phase: null,
  plannedEnd: null,
  autoDirtyAt: null,
  orders: { count: 0, amount: 0 },
  orderOutlets: [],
  itemCategories: null,
  preferredCategories: [],
  wormhole: null,
  fee: null,
  openOnly: false,
  ...extra,
});

const mkItem = (id: number, name: string, groupName: string, code: string, extra: Partial<ServiceItem> = {}): ServiceItem => ({
  id,
  name,
  category: groupName,
  price: 38000,
  prices: [{ tier: 'standard', price: 38000 }],
  active: true,
  sortOrder: id,
  durationMinutes: 60,
  gender: null,
  technicianRequired: true,
  noServiceFee: false,
  roomCategoryIds: [],
  roomSpaceIds: [],
  roomGroupId: id,
  roomGroup: groupName,
  roomGroupVenueScope: 'room',
  massageRoomTypes: null,
  catalogCategory: { code, name: groupName, group: '按摩及助浴价格', sort: 4000 + id },
  catalogCode: String(id),
  catalogManaged: true,
  strength: null,
  essentialOil: false,
  heatTherapy: false,
  popular: false,
  note: '',
  ...extra,
});

const rooms: RoomCard[] = [
  mkRoom('S301', 'SPA', 'service', 'c1', { itemCategories: ['SPA', '大堂足疗'] }),
  mkRoom('M301', '按摩', 'service', 'c2', { itemCategories: ['大堂足疗'] }),
  mkRoom('T301', '头疗', 'service', 'c3', { itemCategories: ['头疗', '大堂足疗'] }),
  mkRoom('F301', '足浴', 'service', 'c4', { itemCategories: ['包房足浴', '大堂足疗'] }),
  mkRoom('Z301', '中医', 'service', 'c5', { itemCategories: ['中医', '大堂足疗'] }),
  mkRoom('L101', '休息大厅', 'hall', 'c6', { itemCategories: ['大堂足疗'] }),
  mkRoom('R01', '客房', 'hotel', 'c7', { itemCategories: [] }),
];

const categories = [
  { key: 'c1', name: 'SPA房' },
  { key: 'c2', name: '按摩房' },
  { key: 'c3', name: '头疗房' },
  { key: 'c4', name: '足浴房' },
  { key: 'c5', name: '中医房' },
  { key: 'c6', name: '休息大厅' },
  { key: 'c7', name: '客房' },
];

const spaOnlyItem = mkItem(1, '古法SPA（仅SPA）', 'SPA', 'massage.02');
const headOnlyItem = mkItem(2, '头疗入静.SPA归心套餐', '头疗', 'massage.05');
const tcmOnlyItem = mkItem(3, '古法艾灸', '中医', 'massage.03');
const footRoomItem = mkItem(4, '伊索足浴（房间）', '包房足浴', 'massage.13');
const lobbyFootItem = mkItem(5, '足部疗愈', '大堂足疗', 'massage.06');
const bathItem = mkItem(6, '泡池助浴', '助浴', 'massage.08', { roomGroupVenueScope: 'pool_bath' });

const guest: RoomGuestLookup = {
  visitId: 10,
  tagCode: 'A001',
  guest: '测试宾客',
  zone: 'male',
  checkedInAt: '2026-12-19T01:00:00Z',
  registeredIn: null,
  memberGradeLabel: null,
  billAmount: 0,
  profile: {
    gender: '男宾',
    phone: null,
    dining: { amount: 0, count: 0, lastAt: null },
    massage: { amount: 0, count: 0, lastAt: null },
    remark: '',
  },
  itemNotes: [],
  pendingBookings: [],
};

const baseEnv = (canOverrideRoomFit = false): ArrangeEnv => ({
  items: [spaOnlyItem, headOnlyItem, tcmOnlyItem, footRoomItem, lobbyFootItem],
  rooms,
  techs: [],
  rules: { tierByGrade: false } as ArrangeEnv['rules'],
  capacityCheck: true,
  designatedIdleOnly: true,
  defaultMinutes: 60,
  now: Date.now(),
  pendingVisit: () => false,
  canOverrideRoomFit,
});

describe('支持房型筛选、大堂通用与康美部特殊跨房型规则', () => {
  it('平常选定项目后只显示支持房型与房型页签；大堂项目显示全部非客房房间且排除客房', () => {
    const env = baseEnv(true);
    expect(roomPicks(env, spaOnlyItem, []).map((p) => p.room.code)).toEqual(['S301']);
    expect(roomFacets(roomPicks(env, spaOnlyItem, []), categories).types.map((t) => t.name)).toEqual(['SPA房']);

    expect(roomPicks(env, headOnlyItem, []).map((p) => p.room.code)).toEqual(['T301']);
    expect(roomPicks(env, tcmOnlyItem, []).map((p) => p.room.code)).toEqual(['Z301']);
    expect(roomPicks(env, footRoomItem, []).map((p) => p.room.code)).toEqual(['F301']);

    // 大堂项目：除客房 R01 外所有可排房房间都支持
    const lobbyCodes = roomPicks(env, lobbyFootItem, []).map((p) => p.room.code);
    expect(lobbyCodes).toEqual(['S301', 'M301', 'T301', 'F301', 'Z301', 'L101']);
    expect(lobbyCodes).not.toContain('R01');
  });

  it('特殊情况候选只列不支持的非客房房间（绝不含客房），浴区项目禁止跨房型，自动排房永不跨房型', () => {
    const env = baseEnv(true);
    const extras = overrideRoomPicks(env, spaOnlyItem, []);
    expect(extras.map((p) => p.room.code)).toEqual(['M301', 'T301', 'F301', 'Z301', 'L101']);
    expect(extras.every((p) => p.overrideFit && p.ok)).toBe(true);
    expect(extras.map((p) => p.room.code)).not.toContain('R01');
    // MC2：泡池助浴 / 浴区护理严禁跨房型二次确认进任何房间
    expect(overrideRoomPicks(env, bathItem, [])).toEqual([]);

    // 当唯一 SPA 房已被占用时，自动排房绝不跨到按摩房/头疗房
    const busySpaEnv = { ...env, rooms: rooms.map((r) => (r.code === 'S301' ? { ...r, status: 'in_use' as const } : r)) };
    const row = { ...blankRow('r1'), tag: 'A001', guest, itemId: spaOnlyItem.id };
    const auto = autoArrange([row], busySpaEnv, { excluded: new Set() });
    expect(auto.seats.size).toBe(0);
    expect(auto.misses[0]?.text).toContain('没有能做');
  });

  it('康美部手动跨房型必须二次确认且非自动排房；无权角色与未确认均拦截', () => {
    const massageKey = 'sM301';
    const rowBase = { ...blankRow('r1'), tag: 'A001', guest, itemId: spaOnlyItem.id, roomKey: massageKey };

    // 未二次确认：康美部也拦
    const unconfirmed = planArrange([{ ...rowBase, overrideRoomFit: false }], baseEnv(true));
    expect(unconfirmed.problems[0]?.text).toContain('二次确认');

    // 无权角色（非康美部）：带了 overrideRoomFit 也拦
    const forbidden = planArrange([{ ...rowBase, overrideRoomFit: true }], baseEnv(false));
    expect(forbidden.problems[0]?.text).toContain('不在');

    // 自动排房标记：绝不允许跨房型
    const autoBad = planArrange([{ ...rowBase, autoRoom: true, overrideRoomFit: true }], baseEnv(true));
    expect(autoBad.problems[0]?.text).toContain('自动排房不能跨房型');

    // 康美部手动二次确认：通过并透传 overrideRoomFit
    const ok = planArrange([{ ...rowBase, autoRoom: false, overrideRoomFit: true }], baseEnv(true));
    expect(ok.problems).toEqual([]);
    expect(ok.plan[0]?.overrideRoomFit).toBe(true);

    // 提醒文案读取本店矩阵允许房型（MC2）并含项目名、目标房间与房型
    const msg = overrideRoomFitText(spaOnlyItem, rooms[1]!, rooms);
    expect(msg).toContain('古法SPA（仅SPA）');
    expect(msg).toContain('SPA');
    expect(msg).toContain('M301');
    expect(msg).toContain('按摩');

    // 康美养生单人出单 payload 仅在手动跨房型时带 overrideRoomFit
    const body = soloArrangeBody('00000000-0000-4000-8000-000000000001', {
      tagCode: 'A001',
      spaceId: 301,
      itemId: spaOnlyItem.id,
      sendTier: null,
      technicianId: null,
      callType: 'rotation',
      overnight: false,
      join: false,
      autoRoom: false,
      overrideRoomFit: true,
      sellerNo: '',
      note: '',
      start: 'later',
      expectedTotal: 38000,
    });
    expect(body.rows[0]?.overrideRoomFit).toBe(true);
  });
});
