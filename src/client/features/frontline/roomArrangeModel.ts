/**
 * CRM 房态流程优化 P04 需求 12「项目安排」（店主 2026-12-08，docs/CRM_ROOM_FLOW.md 第 10 节）不带界面的部分：
 * 一行一位客人，提交前逐行核对（与房态中心登记同一套口径：核定人数、重房与预约、点钟只派空闲的），没问题再按「点钟的先、轮钟的后」
 * 排出轮钟派给谁（服务端照同样的先后派），给人在确认框里核对。服务端还会整批再核一遍，任何一行不过整批不出。
 * 第二份文档 P03（店主 2026-12-09，第 15 节）：一列一位客人（第几列就是原来的第几行）；选房、选项目都能敲字搜或按分类点，
 * 用不了的房间（有人用、预约撞上、维修、待清、这一批满了）列出来但点不了、写原因；项目可以选档（双价的专业 / 资深）；每列另有过夜。
 * 店主 2026-12-12（docs/CRM_ROOM_FLOW.md 第 42 节）：多人间有人在用、还没满的能接着安排（同房加人），选的时候再确认一次；康美养生的「开单」用同一套选房、选项目。
 * 店主 2026-12-12（第 43 节）：点一下「自动排房」，按人数与空闲房间排（autoArrange）：一起来的几位尽量排进一间放得下的、最小的空房。
 * 店主 2026-12-12（第 45 节）：自动排房按项目排房型——前面一排房型勾选（没动过时按项目自动勾：头疗项目勾头疗房），只排进勾的那几类。
 */
import { itemCategoryKey, itemCategoryTabs, matchesItemSearch, type PriceTier } from '@shared/catalog';
import type { BoardTechnician } from '@shared/clockroom';
import type { ImageRef } from '@shared/requests';
import { isLobbyBusinessType, type RoomCard, type RoomGuestLookup } from '@shared/room-center';
import type { RoomWaitView } from '@shared/room-waits';
import { gradeTier, type CallType, type TechnicianRules } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { bookingClash, notIdleText } from './roomDeskCrm';
import { canHost, cantServe, fitsItem, heldFor, isDual, isServiceRoom, priceFor, roomItemsFor, roomName, rotationQueue, techLabel, tierAsked } from './roomDeskModel';
import { formatTime } from '../../lib/utils';

/** 一位客人（第二份文档起是一列，原来是表格的一行）：手牌查到的客人、项目、技师（null 是轮钟）、房间（看板卡片的 key） */
export interface ArrangeRow {
  id: string;
  tag: string;
  guest: RoomGuestLookup | null;
  /** 手牌查不到、查的时候出错 */
  lookupError: string | null;
  itemId: number | null;
  /** 选的档（双价项目的专业 / 资深，或别的分档项目）；没选为 null：双价按技师等级或专业价，别的照默认 */
  tier: PriceTier | null;
  techId: number | null;
  /** 技师框里敲了还没选定的字（店主 2026-12-10：点钟敲工号回车）；没选定就出单会拦下，不悄悄按轮排 */
  techText: string;
  roomKey: string | null;
  /** 选的是有人在用的多人间、确认过同房加人（店主 2026-12-12）：出单时按同房加人提交 */
  join: boolean;
  /** 房间是「自动排房」排的（店主 2026-12-12）：出单带 autoRoom，排房记录里写「自动排房」；手选、复制的为 false */
  autoRoom: boolean;
  /** 第二份文档需求 8：过夜，默认不过夜 */
  overnight: boolean;
  /** 留夜确认单（店主 2026-12-11，选填）：过夜时拍的，已传成附件、还没挂；出单成功以后挂到这一位的登记单上 */
  photos: ImageRef[];
}

export const blankRow = (id: string): ArrangeRow => ({
  id,
  tag: '',
  guest: null,
  lookupError: null,
  itemId: null,
  tier: null,
  techId: null,
  techText: '',
  roomKey: null,
  join: false,
  autoRoom: false,
  overnight: false,
  photos: [],
});

/** 核对通过以后的一行：提交给服务端的就是这些 */
export interface PlannedRow {
  /** 第几位（第几列，从 1 起；与服务端 details.row 同一个数） */
  row: number;
  tagCode: string;
  visitId: number;
  guest: string;
  item: ServiceItem;
  /** 候排（awaitTech）的为 null：轮钟此刻没有空闲、做得了的技师，先开房，钟房补排 */
  tech: BoardTechnician | null;
  callType: CallType;
  /** 店主 2026-12-10：轮钟没人空时不拦，先开房候排（不挂账、不派钟，房间进「待排钟」，钟房补排技师后卡片上写技师） */
  awaitTech: boolean;
  room: RoomCard;
  /** 进的是有人在用的多人间（确认过的同房加人）：提交带 join */
  join: boolean;
  /** 房间是自动排房排的：提交带 autoRoom（记进排房记录） */
  autoRoom: boolean;
  /** 提交时带的档次；价格跟技师等级时不带 */
  sendTier: PriceTier | undefined;
  /** 这一位的价钱；候排的是按默认档估的，补排技师时按技师定价挂账 */
  unit: number;
  overnight: boolean;
}

export interface ArrangeEnv {
  items: readonly ServiceItem[];
  rooms: readonly RoomCard[];
  techs: readonly BoardTechnician[];
  rules: TechnicianRules | undefined;
  capacityCheck: boolean;
  designatedIdleOnly: boolean;
  /** 项目没写时长时一个钟按几分钟（钟房规则，与派钟同一个） */
  defaultMinutes: number;
  now: number;
  /** 这位客人有没有还没处理的「挂账结果待确认」 */
  pendingVisit: (visitId: number) => boolean;
}

export type RowProblem = { row: number; text: string };

/** 双价项目按哪一档派：选了档按选的；没选的点了技师按他的等级，轮钟按专业价（与房态中心登记的默认一样） */
function dualTierFor(item: ServiceItem, tech: BoardTechnician | null, picked: PriceTier | null = null): PriceTier | null {
  if (!isDual(item)) return null;
  if (picked && item.prices.some((p) => p.tier === picked)) return picked;
  return (
    (tech &&
      gradeTier(
        tech.grade,
        item.prices.map((p) => p.tier),
      )) ??
    'professional'
  );
}

// ───────────── 第二份文档需求 1、5：选房、选项目（敲字搜 + 按分类点） ─────────────

/** 选房列表的一间：能不能选、不能的写原因（置灰）；mates 是这一批别的列也排在这间的位数 */
export interface RoomPick {
  room: RoomCard;
  ok: boolean;
  why: string | null;
  mates: number;
  /** 有人在用的多人间、还没满（店主 2026-12-12）：能选，选了先再确认一次，按同房加人安排 */
  join: boolean;
}

/** 选房时另外要看的（康美养生的开单用）：这一单还要进几位（一次安排几位的），房间留给了排队等房的别人写原因 */
export interface RoomPickOpts {
  coming?: number;
  held?: (r: RoomCard) => string | null;
}

/**
 * 多人间（店主 2026-12-12「如果房间是多人间，还没安排满的话需要支持可以继续安排，但需要二次提醒确认」）：
 * 技师房填了核定人数、两人以上的；休息大厅的床位一人一床、客房不排项目、没填核定人数的不算（要加人照旧选中那间按 F8 同房加人）
 */
export const isMultiRoom = (r: RoomCard) => r.kind === 'service' && r.spaceId !== null && !isLobbyBusinessType(r.businessType) && !!r.capacity && r.capacity > 1;

/**
 * 选房列表：康美养生的技师房、床位都列出来（看得到房态），能选的是空着的、或这一批别的列排了还有位置的（同房）、
 * 或有人在用但还没满的多人间（同房加人，选的时候再确认一次）；
 * 不能选的写原因——有人用着的写「该房间已被手牌 … 占用」，预约撞上这一单时段的写几点的预约，维修、待清、这一批已满、项目不在这间做。
 * 与「一次性出单」时的核对、服务端的核对同一个口径（选的时候先拦，出单时再核一遍）
 */
export function roomPicks(env: Pick<ArrangeEnv, 'rooms' | 'now' | 'capacityCheck' | 'defaultMinutes'>, item: ServiceItem | null, others: readonly (string | null)[], o: RoomPickOpts = {}): RoomPick[] {
  return env.rooms
    .filter((r) => isServiceRoom(r) && r.department === 'kangmei')
    .map((room) => {
      const mates = others.filter((k) => k === room.key).length;
      const why = roomBlock(room, item, mates, env, o);
      return { room, ok: why === null, why, mates, join: why === null && room.status === 'in_use' };
    });
}

function roomBlock(r: RoomCard, item: ServiceItem | null, mates: number, env: Pick<ArrangeEnv, 'now' | 'capacityCheck' | 'defaultMinutes'>, o: RoomPickOpts): string | null {
  const coming = Math.max(1, o.coming ?? 1);
  if (item && !fitsItem(item, r)) return `「${item.name}」不在这间做`;
  if (r.status === 'maintenance') return `维修中${r.maintenance?.reason ? `：${r.maintenance.reason}` : ''}`;
  if (r.status === 'dirty') return '待清：打扫完成后才能用';
  if (r.status === 'in_use') {
    const tags = r.guests.map((g) => g.tagCode);
    const busy = tags.length ? `该房间已被手牌 ${tags.join('、')} 占用` : '有人在用';
    // 多人间还没满的能接着安排（同房加人）；满了、不是多人间的照旧写谁占着
    if (!isMultiRoom(r) || (env.capacityCheck && r.guests.length + mates + coming > r.capacity!)) return busy;
  } else if (!canHost(r)) return '现在不能安排';
  if (mates > 0 && isLobbyBusinessType(r.businessType)) return '休息大厅的床位一位客人，这一批已经排了';
  if (r.status !== 'in_use' && env.capacityCheck && r.capacity && r.capacity > 0 && mates + coming > r.capacity) {
    return mates > 0 ? `已满：核定 ${r.capacity} 人，这一批已经排了 ${mates} 位` : `放不下 ${coming} 位：核定 ${r.capacity} 人`;
  }
  if (r.booking && bookingClash(r, env.now, item?.durationMinutes ?? env.defaultMinutes)) return `已预订 ${formatTime(r.booking.startsAt)}（${r.booking.bookingNo}），和这一单的时段重叠`;
  return o.held?.(r) ?? null;
}

/** 选房卡片上、二次确认里写的：多人间里已经有谁、还能进几位（没开按核定人数拦、已经到了核定人数的写「已到核定 N 人」） */
export function joinText(p: Pick<RoomPick, 'room' | 'mates'>): string {
  const r = p.room;
  const tags = r.guests.map((g) => g.tagCode);
  const left = (r.capacity ?? 0) - r.guests.length - p.mates;
  const who = tags.length ? `已有手牌 ${tags.join('、')}` : '有人在用';
  return `${who}${p.mates > 0 ? `，这一批又排了 ${p.mates} 位` : ''} · ${left > 0 ? `还能进 ${left} 位` : `已到核定 ${r.capacity} 人`}`;
}

/** 选房的两种分类：房型（房态页签的 key）、区域（楼层）；null 是不限 */
export interface RoomFilter {
  type: string | null;
  floor: string | null;
}
export const NO_ROOM_FILTER: RoomFilter = { type: null, floor: null };

const squash = (s: string) => s.replace(/\s+/g, '').toLowerCase();

/** 选房的筛选：敲的房号、房间名（包含就算，房号完全一样的排最前）与分类；敲了字就不看分类（照点单的搜法） */
export function filterRoomPicks(list: readonly RoomPick[], q: string, f: RoomFilter): RoomPick[] {
  const k = squash(q);
  if (!k) return list.filter((p) => (f.type === null || p.room.categoryKey === f.type) && (f.floor === null || p.room.floor === f.floor));
  const out = list.filter((p) => squash(p.room.code).includes(k) || squash(p.room.name).includes(k));
  return [...out].sort((a, b) => Number(squash(b.room.code) === k) - Number(squash(a.room.code) === k));
}

/** 在选房框里敲房号回车：房号完全一样的那一间（能选选它，不能选说原因）；没有完全一样的取列表里第一间能选的 */
export function roomByText(list: readonly RoomPick[], q: string, f: RoomFilter): { pick: RoomPick | null; why: string | null } {
  const k = squash(q);
  const exact = k ? list.find((p) => squash(p.room.code) === k) : undefined;
  if (exact) return exact.ok ? { pick: exact, why: null } : { pick: null, why: `${roomName(exact.room)}：${exact.why}` };
  // 没敲全房号时先取空着的，有人在用的多人间（同房加人）排在后面
  const shown = filterRoomPicks(list, q, f);
  const first = shown.find((p) => p.ok && !p.join) ?? shown.find((p) => p.ok);
  return first ? { pick: first, why: null } : { pick: null, why: k ? `没有对得上「${q.trim()}」又能用的房间` : '这一类没有能用的房间' };
}

/** 选房的分类按钮：房型照房态的先后（只列有房间的），区域照楼层（两层以上才列）；每一格写能选几间 / 共几间 */
export function roomFacets(list: readonly RoomPick[], categories: readonly { key: string; name: string }[]) {
  const count = (pick: (p: RoomPick) => boolean) => {
    const all = list.filter(pick);
    return { ok: all.filter((p) => p.ok).length, total: all.length };
  };
  const types = categories.flatMap((c) => {
    const n = count((p) => p.room.categoryKey === c.key);
    return n.total > 0 ? [{ key: c.key, name: c.name, ...n }] : [];
  });
  const names = [...new Set(list.map((p) => p.room.floor).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
  const floors = names.length > 1 ? names.map((f) => ({ key: f, name: f, ...count((p) => p.room.floor === f) })) : [];
  return { types, floors };
}

/** 选项目：敲的名称、编号（照前台加项目的搜法，敲了字就不看分类）或按分类；按价目表的分类分组，先后照价目表 */
export function itemGroups(items: readonly ServiceItem[], q: string, category: string | null): { key: string; name: string; items: ServiceItem[] }[] {
  const shown = q.trim() ? items.filter((i) => matchesItemSearch(i, q)) : category === null ? items : items.filter((i) => itemCategoryKey(i) === category);
  return itemCategoryTabs(shown).map((t) => ({ key: t.key, name: t.label, items: shown.filter((i) => itemCategoryKey(i) === t.key) }));
}

/** 在选项目框里敲字回车：名称或编号完全一样的那一个，没有就取列表里第一个 */
export function itemByText(items: readonly ServiceItem[], q: string, category: string | null): ServiceItem | null {
  const k = squash(q);
  const exact = k ? items.find((i) => squash(i.name) === k || (!!i.catalogCode && squash(i.catalogCode) === k)) : undefined;
  return exact ?? itemGroups(items, q, category)[0]?.items[0] ?? null;
}

// ───────────── 店主 2026-12-12：自动排房（第 43 节）——按人数和空闲房间排 ─────────────

/** 自动排上的一位：哪一间、为什么排这间（选房弹窗的按钮旁、排好以后的说明里写） */
export interface AutoSeat {
  room: RoomCard;
  reason: string;
}

/** 选房弹窗里自动排房推荐的那一间（开单、项目安排）：pick 为空时 reason 写为什么排不上 */
export interface RoomAuto {
  pick: RoomPick | null;
  reason: string;
}

/**
 * 自动排房另外要看的：后台「不加入自动排房」的房间（空间编号）、排队等房留出来的房；include：没刷手牌、没选项目也要排的那一列（选房弹窗里点的那一位）；
 * scope：这一位能排进哪几类房（店主 2026-12-12 勾的房型，autoTypeScope），不给或给 null 是不限房型
 */
export interface AutoOpts {
  excluded: ReadonlySet<number>;
  waits?: readonly RoomWaitView[];
  include?: string;
  scope?: (item: ServiceItem | null) => TypeScope | null;
}

// ───────────── 店主 2026-12-12：自动排房按项目、按勾的房型排（第 45 节） ─────────────

/** 自动排房的房型勾选：null = 没动过，按项目勾（每一位按自己的项目对得上的房型）；数组 = 店员勾过的（都不勾 = 不限房型） */
export type AutoTypes = readonly string[] | null;

/** 勾选框里的一类房：房型（看板页签的 key）、名字、空着能自动排的几间、共几间 */
export interface AutoTypeChoice {
  key: string;
  name: string;
  free: number;
  total: number;
}

/**
 * 一位客人自动排房只排进这几类房（keys），names 是写给人看的「头疗房、按摩房」；
 * prefer：勾了几类、这位的项目只对得上其中一部分时，先排进对得上的那几类（preferNames），排不下再排进勾的别的类；没有为 null
 */
export interface TypeScope {
  keys: ReadonlySet<string>;
  names: string;
  prefer: ReadonlySet<string> | null;
  preferNames: string;
}

/** 能勾的房型：康美养生有技师房、床位的那几类（与选房同一批房间），照房态的先后；free 数空着、没设「不加入自动排房」的 */
export function autoTypeChoices(rooms: readonly RoomCard[], categories: readonly { key: string; name: string }[], excluded: ReadonlySet<number>): AutoTypeChoice[] {
  const mine = rooms.filter((r) => isServiceRoom(r) && r.department === 'kangmei');
  return categories.flatMap((c) => {
    const all = mine.filter((r) => r.categoryKey === c.key);
    if (all.length === 0) return [];
    const free = all.filter((r) => canHost(r) && !(r.spaceId !== null && excluded.has(r.spaceId))).length;
    return [{ key: c.key, name: c.name, free, total: all.length }];
  });
}

/** 房型名去掉末尾的「房」「间」「室」再比（头疗房 → 头疗，SPA 房 → spa）；剩不到两个字的不拿来对 */
const typeCore = (name: string) => squash(name).replace(/(房间|房|间|室)$/, '');

/**
 * 这个项目对得上哪几类房（店主 2026-12-12「自动排房应该根据项目来安排房间」）：
 * 项目在后台配了可用房型、房间的（「价目与套餐 → 消费项目」）就是那几类；没配的按名字对——
 * 房型名去掉末尾的「房」（头疗房 → 头疗）出现在项目的分类或名称里的（「头疗」分类的卡诗黑钻头疗 → 头疗房）。都对不上为空（不限房型）
 */
export function itemRoomTypes(item: ServiceItem | null, choices: readonly Pick<AutoTypeChoice, 'key' | 'name'>[], rooms: readonly RoomCard[]): Set<string> {
  if (!item) return new Set();
  const keys = new Set(choices.map((c) => c.key));
  if (item.roomCategoryIds.length > 0 || item.roomSpaceIds.length > 0) {
    const byType = item.roomCategoryIds.map((id) => `c${id}`);
    const byRoom = rooms.filter((r) => r.spaceId !== null && item.roomSpaceIds.includes(r.spaceId)).map((r) => r.categoryKey);
    return new Set([...byType, ...byRoom].filter((k) => keys.has(k)));
  }
  const hay = [item.catalogCategory?.name, item.category, item.name].filter((x): x is string => !!x).map(squash);
  return new Set(
    choices
      .filter((c) => {
        const core = typeCore(c.name);
        return core.length >= 2 && hay.some((h) => h.includes(core));
      })
      .map((c) => c.key),
  );
}

/** 勾选框里打勾的：勾过的照勾的；没勾过的是这几个项目对得上的房型合起来 */
export function shownTypes(picked: AutoTypes, items: readonly (ServiceItem | null)[], choices: readonly AutoTypeChoice[], rooms: readonly RoomCard[]): Set<string> {
  if (picked !== null) return new Set(picked.filter((k) => choices.some((c) => c.key === k)));
  return new Set(items.flatMap((i) => [...itemRoomTypes(i, choices, rooms)]));
}

/** 这一位自动排房能进的房型：勾过的照勾的（都不勾 = 不限）；没勾过的按这位的项目对得上的（对不上不限）。null 是不限房型 */
export function autoTypeScope(picked: AutoTypes, item: ServiceItem | null, choices: readonly AutoTypeChoice[], rooms: readonly RoomCard[]): TypeScope | null {
  const keys = shownTypes(picked, [item], choices, rooms);
  if (keys.size === 0) return null;
  const nameOf = (set: ReadonlySet<string>) =>
    choices
      .filter((c) => set.has(c.key))
      .map((c) => c.name)
      .join('、');
  // 勾过的几类里和这位的项目对得上的先排（例：勾了头疗房、足浴房，头疗的先进头疗房、足浴的先进足浴房）
  const mine = picked === null ? null : new Set([...itemRoomTypes(item, choices, rooms)].filter((k) => keys.has(k)));
  const prefer = mine && mine.size > 0 && mine.size < keys.size ? mine : null;
  return { keys, names: nameOf(keys), prefer, preferNames: prefer ? nameOf(prefer) : '' };
}

/**
 * 自动排房一间排几位：核定人数；没填核定人数的按一位（不往没写人数的房里塞人），休息大厅的床位一位。
 * 后台关了「按核定人数拦」也照这个排：自动排的不超员，要多进人手动选
 */
export const autoSeats = (r: Pick<RoomCard, 'capacity' | 'businessType'>) => (isLobbyBusinessType(r.businessType) ? 1 : r.capacity && r.capacity > 0 ? r.capacity : 1);
const codeOrder = (a: RoomCard, b: RoomCard) => a.code.localeCompare(b.code, 'zh-Hans-CN', { numeric: true });
const capName = (r: RoomCard) => (isLobbyBusinessType(r.businessType) ? '休息大厅床位' : r.capacity && r.capacity > 0 ? `${r.capacity} 人间` : '没填核定人数，按一位排');

/**
 * 「项目安排」的自动排房（店主 2026-12-12「根据人数和空闲房间自动安排」）：给还没选房间的几位（刷了手牌或选了项目的，另加 include 那一列）排房，
 * 已经选了房间的不动。能进的房与选房弹窗同一个口径（项目在这间做、空着、预约不撞、没留给排队的别人），另外跳过后台「不加入自动排房」的房间，
 * 不排进有人在用的房（同房加人要人确认，手动选）。先后：
 * 1. 排队等房等到的，留给他的那间先给他；
 * 2. 这一批已经排了人、还有空位的房间先坐满（一起来的客人排在一起）；
 * 3. 剩下的几位按人数挑空房：一间放得下剩下所有人的，挑核定人数最小的那间（不占大房）；放不下的先挑能放最多的，其余再排；
 *    一样大的先挑填了核定人数的，再按房号。一间房先给能去的房间少的几位（项目只在几间做的），再按第几位。
 * 排不上的写原因（第几位、为什么）。只算不改：页面拿结果去填
 */
export function autoArrange(
  rows: readonly ArrangeRow[],
  env: Pick<ArrangeEnv, 'items' | 'rooms' | 'now' | 'capacityCheck' | 'defaultMinutes'>,
  o: AutoOpts,
): { seats: Map<string, AutoSeat>; misses: RowProblem[]; targets: number } {
  const no = (r: ArrangeRow) => rows.indexOf(r) + 1;
  const filled = (r: ArrangeRow) => !!r.tag.trim() || r.guest !== null || r.itemId !== null;
  const targets = rows.filter((r) => r.roomKey === null && (filled(r) || r.id === o.include));
  const seats = new Map<string, AutoSeat>();
  const misses: RowProblem[] = [];
  /** 这一批每间房排了几位：手选的，加上这一次自动排上的 */
  const count = new Map<string, number>();
  for (const r of rows) if (r.roomKey) count.set(r.roomKey, (count.get(r.roomKey) ?? 0) + 1);
  const left = (r: RoomCard) => autoSeats(r) - (count.get(r.key) ?? 0);
  const itemOf = (r: ArrangeRow) => env.items.find((i) => i.id === r.itemId) ?? null;
  /**
   * 每一位能进的空房（房间 key）；留给排队等房的，留给的是这一批里的客人才能进（他先进，一起来的同房）；勾了房型的只进那几类（店主 2026-12-12）。
   * first 是先排的那几间：勾的房型里和这位的项目对得上的（勾了几类、项目对上其中一部分时），排不下再排进勾的别的类；all 是勾的全部
   */
  const first = new Map<string, Set<string>>();
  const all = new Map<string, Set<string>>();
  /** 这一位的房型范围，与不看房型时有没有能进的空房（没排上时说是不是房型勾窄了） */
  const scopes = new Map<string, { scope: TypeScope | null; wider: boolean }>();
  const batch = new Set(targets.flatMap((t) => (t.guest ? [t.guest.visitId] : [])));
  for (const t of targets) {
    const list = roomPicks(env, itemOf(t), [], {
      held: (r) => {
        const h = heldFor(o.waits, r);
        return h && !batch.has(h.visitId) ? `留给了排队等房的手牌 ${h.tagCode}` : null;
      },
    }).filter((p) => p.ok && !p.join && !(p.room.spaceId !== null && o.excluded.has(p.room.spaceId)));
    const scope = o.scope?.(itemOf(t)) ?? null;
    const inScope = scope ? list.filter((p) => scope.keys.has(p.room.categoryKey)) : list;
    all.set(t.id, new Set(inScope.map((p) => p.room.key)));
    first.set(t.id, new Set(inScope.filter((p) => !scope?.prefer || scope.prefer.has(p.room.categoryKey)).map((p) => p.room.key)));
    scopes.set(t.id, { scope, wider: inScope.length < list.length });
  }
  let usable = first;
  const can = (t: ArrangeRow, r: RoomCard) => usable.get(t.id)!.has(r.key);
  const put = (t: ArrangeRow, r: RoomCard, reason: string) => {
    seats.set(t.id, { room: r, reason });
    count.set(r.key, (count.get(r.key) ?? 0) + 1);
  };
  /** 已经在这间的是第几位（手选的、先排上的） */
  const inRoom = (r: RoomCard) => rows.filter((x) => x.roomKey === r.key || seats.get(x.id)?.room.key === r.key).map(no);
  const rest = () => targets.filter((t) => !seats.has(t.id));
  /** second：第二轮（和项目对得上的那几类排满了，排进勾的别的类），理由后面写一句 */
  const place = (second: boolean) => {
    const tail = (t: ArrangeRow) => (second ? ` · ${scopes.get(t.id)!.scope!.preferNames}没有空位了，排进勾的别的房型` : '');
    // 1. 排队等房等到的
    for (const t of rest()) {
      const visit = t.guest?.visitId;
      if (visit === undefined) continue;
      const r = env.rooms.find((x) => heldFor(o.waits, x)?.visitId === visit && can(t, x) && left(x) > 0);
      if (r) put(t, r, `留给这位客人（排队等到的）${tail(t)}`);
    }
    // 2. 这一批已经排了人、还有空位的房间
    for (const t of rest()) {
      const r = env.rooms.filter((x) => count.has(x.key) && can(t, x) && left(x) > 0).sort((a, b) => left(a) - left(b) || codeOrder(a, b))[0];
      if (r) put(t, r, `和第 ${inRoom(r).join('、')} 位同房 · ${capName(r)}${tail(t)}`);
    }
    // 3. 剩下的按人数挑空房；一间房先给能去的房间少的几位（项目只在几间做的），免得被哪儿都能做的占了位置
    const options = (t: ArrangeRow) => usable.get(t.id)!.size;
    const queue = () => rest().sort((a, b) => options(a) - options(b) || no(a) - no(b));
    for (let todo = queue(); todo.length > 0; todo = queue()) {
      let best: { r: RoomCard; who: ArrangeRow[]; fit: number } | null = null;
      for (const r of env.rooms) {
        if (count.has(r.key)) continue;
        const fit = todo.filter((t) => can(t, r));
        const who = fit.slice(0, autoSeats(r));
        if (who.length === 0) continue;
        // 放得下的人多的先；一样多的核定人数小的先（不占大房）；再先填了核定人数的；再按房号
        const cmp = best ? best.who.length - who.length || autoSeats(r) - autoSeats(best.r) || Number(!!best.r.capacity) - Number(!!r.capacity) || codeOrder(r, best.r) : -1;
        if (cmp < 0) best = { r, who, fit: fit.length };
      }
      if (!best) break;
      const { r } = best;
      const who = [...best.who].sort((a, b) => no(a) - no(b));
      const nums = `第 ${who.map(no).join('、')} 位`;
      const together = who.length > 1 ? `${nums}排在一起` : '';
      // 「放不下」只数能进这间的几位（项目不同、房型不同的不算）
      const reason =
        who.length < best.fit
          ? `${capName(r)}：${best.fit} 位一间放不下，${nums}先排这间`
          : r.capacity && r.capacity > 0 && !isLobbyBusinessType(r.businessType)
            ? `${capName(r)}，${r.capacity === who.length ? `刚好 ${who.length} 位` : `够 ${who.length} 位里最小的`}${together ? ` · ${together}` : ''}`
            : capName(r);
      for (const t of who) put(t, r, `${reason}${tail(t)}`);
    }
  };
  place(false);
  // 勾了几类、先排了和项目对得上的那几类：没排上的再排进勾的别的类
  if (rest().some((t) => scopes.get(t.id)!.scope?.prefer)) {
    usable = all;
    place(true);
  }
  usable = all;
  for (const t of rest()) {
    const it = itemOf(t);
    const { scope, wider } = scopes.get(t.id)!;
    misses.push({
      row: no(t),
      text:
        usable.get(t.id)!.size > 0
          ? scope && wider
            ? `勾的房型（${scope.names}）这一批都排满了：多勾几类再自动排房，或手动选一间`
            : '能用的空房这一批都排满了：手动选一间，或少排一位'
          : scope && wider
            ? `勾的房型（${scope.names}）没有${it ? `能做「${it.name}」的` : ''}空房：多勾几类再自动排房，或手动选一间`
            : it
              ? `没有能做「${it.name}」的空房（不加入自动排房的、留给排队等房的不算）`
              : '没有空着的技师房、床位（不加入自动排房的、留给排队等房的不算）',
    });
  }
  return { seats, misses, targets: targets.length };
}

/** 一行一行核对；都没问题再排轮钟、算价。返回要提交的行，或出问题的行（第几行、为什么） */
export function planArrange(rows: readonly ArrangeRow[], env: ArrangeEnv): { plan: PlannedRow[]; problems: RowProblem[] } {
  const problems: RowProblem[] = [];
  const say = (row: number, text: string) => problems.push({ row, text });
  const filled = rows.filter((r) => r.tag.trim() || r.itemId !== null || r.techId !== null || r.techText.trim() || r.roomKey !== null);
  if (filled.length === 0) return { plan: [], problems: [{ row: 1, text: '至少填一位：刷手牌、选房间与项目' }] };
  type Draft = { row: number; r: ArrangeRow; guest: RoomGuestLookup; item: ServiceItem; room: RoomCard; named: BoardTechnician | null; join: boolean };
  const drafts: Draft[] = [];
  rows.forEach((r, i) => {
    const row = i + 1;
    if (!filled.includes(r)) return;
    const before = rows.slice(0, i);
    const g = r.guest;
    if (!g) return say(row, r.lookupError ?? (r.tag.trim() ? '手牌还没查到客人：在手牌框里按回车查' : '请刷手牌'));
    if (g.registeredIn) return say(row, `手牌 ${g.tagCode} 的客人还登记在 ${g.registeredIn}：先在康美养生退房，或用「换房」`);
    const same = before.findIndex((x) => x.guest?.visitId === g.visitId);
    if (same >= 0) return say(row, `手牌 ${g.tagCode} 和第 ${same + 1} 位是同一位客人：一位客人一列`);
    if (env.pendingVisit(g.visitId)) return say(row, `手牌 ${g.tagCode} 上一笔挂账结果待确认：先到康美养生查回或作废，再安排`);
    const item = roomItemsFor(env.items, g.zone).find((x) => x.id === r.itemId);
    if (!item) return say(row, r.itemId === null ? '请选项目' : '这个项目在房间里做不了（或不合这位客人），请换一个');
    const room = env.rooms.find((x) => x.key === r.roomKey);
    if (!room) return say(row, '请选房间');
    const earlier = before.filter((x) => x.roomKey === room.key).length;
    if (!isServiceRoom(room) || room.department !== 'kangmei') return say(row, `${roomName(room)} 不是康美部的技师房，不能在这里安排`);
    if (!fitsItem(item, room)) return say(row, `「${item.name}」不在 ${roomName(room)} 做，请换一间`);
    // 店主 2026-12-12：有人在用的多人间、还没满的能接着安排（同房加人）——选房时确认过的才算，选的时候还空着、现在有人了的要重新点选确认
    const inUse = room.status === 'in_use';
    if (inUse && (!r.join || !isMultiRoom(room))) {
      const tags = room.guests.map((g) => g.tagCode).join('、');
      return say(
        row,
        isMultiRoom(room) ? `${roomName(room)} 现在有人在用${tags ? `（手牌 ${tags}）` : ''}：要同房加人，重新点选这间房确认；不然请换一间` : `${roomName(room)} 现在不是空房（有人在用），请换一间`,
      );
    }
    if (!inUse && earlier === 0 && !canHost(room))
      return say(row, `${roomName(room)} 现在不是空房（${room.status === 'dirty' ? '待清' : room.status === 'maintenance' ? '维修' : '有人在用'}），请换一间`);
    if (earlier > 0 && isLobbyBusinessType(room.businessType)) return say(row, `${roomName(room)} 是休息大厅的床位，一个床位一位客人`);
    const here = inUse ? room.guests.length : 0;
    if (env.capacityCheck && room.capacity && room.capacity > 0 && here + earlier + 1 > room.capacity) {
      return say(row, `已达房间人数上限：${roomName(room)} 核定 ${room.capacity} 人，${here ? `已有 ${here} 位${earlier ? `，这一批又排了 ${earlier} 位` : ''}` : `这一批已经排了 ${earlier} 位`}`);
    }
    if (bookingClash(room, env.now, item.durationMinutes ?? env.defaultMinutes)) {
      return say(row, `${roomName(room)} 今天有预约（${room.booking!.bookingNo}），和这一单的时段重叠，请换一间`);
    }
    let named: BoardTechnician | null = null;
    if (r.techId === null && r.techText.trim()) return say(row, `技师「${r.techText.trim()}」还没选定：在技师框里按回车选定，或清空按轮排`);
    if (r.techId !== null) {
      named = env.techs.find((t) => t.id === r.techId) ?? null;
      if (!named) return say(row, '点的技师不在名册里了，请重新选');
      const why = cantServe(named, item, env.rules, dualTierFor(item, named, r.tier));
      if (why) return say(row, `${techLabel(named)}${why}，请换一位`);
      const busy = notIdleText(named);
      if (busy && env.designatedIdleOnly) return say(row, `${techLabel(named)}现在${busy}：点钟只能选当班、空闲的技师，请改选或按轮钟`);
      const twice = drafts.find((d) => d.named?.id === named!.id);
      if (twice) return say(row, `${techLabel(named)}已经在第 ${twice.row} 位点了：一位技师同一时间只接一位`);
    }
    drafts.push({ row, r, guest: g, item, room, named, join: inUse });
  });
  if (problems.length > 0) return { plan: [], problems };
  // 轮钟：点了名的技师先拿走，其余按此刻的排位一个个派给空闲的（服务端照这个先后派）；
  // 没人空的不拦（店主 2026-12-10）：先开房候排，有没有技师是钟房的事，补排以后卡片上写技师
  const used = new Set(drafts.flatMap((d) => (d.named ? [d.named.id] : [])));
  const plan: PlannedRow[] = [];
  for (const d of drafts) {
    let tech = d.named;
    if (!tech) {
      tech = rotationQueue([...env.techs], d.item, env.rules, dualTierFor(d.item, null, d.r.tier)).find((t) => !used.has(t.id)) ?? null;
      if (tech) used.add(tech.id);
    }
    const dual = dualTierFor(d.item, d.named ? tech : null, d.r.tier);
    const picked = d.r.tier && tierAsked(d.item, env.rules) && d.item.prices.some((x) => x.tier === d.r.tier) ? d.r.tier : null;
    const price = priceFor(d.item, tech, env.rules, dual ?? picked);
    const unit = price.unit;
    if (unit === null || unit <= 0) {
      say(d.row, `「${d.item.name}」没有这一档的价格，请换一位技师或换项目`);
      continue;
    }
    plan.push({
      row: d.row,
      tagCode: d.guest.tagCode,
      visitId: d.guest.visitId,
      guest: d.guest.guest,
      item: d.item,
      tech,
      callType: d.named ? 'designated' : 'rotation',
      awaitTech: !tech,
      room: d.room,
      join: d.join,
      autoRoom: d.r.autoRoom && !d.join,
      sendTier: price.sendTier,
      unit,
      overnight: d.r.overnight && !isLobbyBusinessType(d.room.businessType),
    });
  }
  return problems.length > 0 ? { plan: [], problems } : { plan, problems };
}

/** 技师框里敲的字（店主 2026-12-10）：去掉前面的 # 或 J，工号一样（不分大小写，数字的 8 与 08 算一样）或名字一样的那一位 */
export function techByText<T extends Pick<BoardTechnician, 'techNo' | 'name'>>(techs: readonly T[], text: string): T | null {
  const q = text
    .trim()
    .replace(/^[#＃jJ]/, '')
    .trim();
  if (!q) return null;
  const up = q.toUpperCase();
  const num = /^\d+$/.test(q) ? Number(q) : null;
  return (
    techs.find((t) => t.techNo.toUpperCase() === up) ?? (num !== null ? techs.find((t) => /^\d+$/.test(t.techNo) && Number(t.techNo) === num) : undefined) ?? techs.find((t) => t.name === q) ?? null
  );
}

/** 敲着字时下面列出来的技师：工号开头对得上、或名字里有这几个字的，工号顺序 */
export function techHits<T extends Pick<BoardTechnician, 'techNo' | 'name'>>(techs: readonly T[], text: string): T[] {
  const q = text
    .trim()
    .replace(/^[#＃jJ]/, '')
    .trim();
  if (!q) return [];
  const up = q.toUpperCase();
  const trimmed = /^\d+$/.test(q) ? String(Number(q)) : null;
  return techs.filter((t) => t.techNo.toUpperCase().startsWith(up) || (trimmed !== null && /^\d+$/.test(t.techNo) && String(Number(t.techNo)).startsWith(trimmed)) || t.name.includes(q));
}
