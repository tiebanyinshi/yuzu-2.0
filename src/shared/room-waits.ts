// 项目配可用房型与房间号、排队等房（1206-05，店主 2026-12-06；设计见 docs/ROOM_WAITS.md）：
//   · 项目配了可用房型（整类房）或可用房间（单独几间、几个床位）的，只能在这些房间里登记；两样都空 = 不限房（升级前一样）；
//   · 没有能做的空房时客人排队；房间空出来时按排队先后留给项目对得上、排最前的那位（一间房只留给一位、一位只留一间）。
// 服务端登记时的核对、每分钟的扫描、房态中心的推荐与提醒用同一个算法（这里），不各写一份。

import type { ItemVenueScope } from './item-room-groups';
import { isPartyHostType } from './room-center';
import { TECHNICIAN_BUSINESS_TYPES } from './spaces';
import type { PriceTier } from './catalog';
import { nextCutInCount, predictPriorityOrder, waitBucketKey } from './vip-priority-queue';

/** 项目能在哪些房间做（收银项目上的两列） */
export interface ItemRooms {
  roomCategoryIds: number[];
  roomSpaceIds: number[];
}

/** 判断项目进不进得了一间房要看的（MC2 / MC4）：三档场所属性、单项白名单、唯一项目分类 ID / 名称、要不要技师 */
export interface ItemFit extends ItemRooms {
  catalogCategory?: { code: string; name: string } | null;
  /** @deprecated MC2 起废弃排房作用，仅保留字段兼容旧接口 */
  massageRoomTypes?: readonly string[] | null;
  category: string;
  /** 唯一项目分类 ID（item_room_groups.id，MC3 主关联键） */
  roomGroupId?: number | null;
  /** 唯一项目分类名（item_room_groups.name） */
  roomGroup?: string | null;
  /** 三档场所属性（MC2）：room 房厅可排房 / pool_bath 泡池助浴 / bath_care 浴区护理 */
  roomGroupVenueScope?: ItemVenueScope | null;
  technicianRequired: boolean;
}

/** 排房按的项目分类名：归了项目分类的照项目分类，没归的照项目原来的分类 */
export const roomGroupOf = (i: Pick<ItemFit, 'category' | 'roomGroup'>) => (i.roomGroup ?? i.category).trim();

/** 该项目是否属于仅浴区项目（pool_bath / bath_care）：一律禁止进任何房间（含轰趴房与跨房型二次确认） */
export function isBathVenueItem(i: Pick<ItemFit, 'roomGroupVenueScope' | 'catalogCategory' | 'category' | 'roomGroup'>): boolean {
  if (i.roomGroupVenueScope !== undefined && i.roomGroupVenueScope !== null) return i.roomGroupVenueScope !== 'room';
  const code = i.catalogCategory?.code ?? '';
  if (code === 'massage.08' || code === 'massage.09') return true;
  const g = roomGroupOf(i);
  return g === '助浴' || g === '泡池助浴' || g === '护理' || g === '浴区护理';
}

/**
 * 一间房：空间编号、属于哪个房型（room_categories.id；没归到房型的为 null）、这个房型能做与首选的项目分类（按唯一 ID 优先，兼容名称数组）
 */
export interface RoomSlot {
  businessType?: string;
  spaceId: number;
  categoryId: number | null;
  /** 按唯一项目分类 ID 存的可做列表（MC2 / MC3 / MC4 主真相；空数组 = 不能做） */
  itemCategoryIds?: readonly number[] | null;
  /** 按唯一项目分类 ID 存的首选列表 */
  preferredCategoryIds?: readonly number[];
  /** 旧版按分类名存的可做列表（兼容过渡） */
  itemCategories: readonly string[] | null;
  /** 旧版按分类名存的首选列表（兼容过渡） */
  preferredCategories?: readonly string[];
  /** 核定人数（房间价格表 5e-2c，第 5 节）：同一级里人数小的先排；没设的排在设了的后面 */
  capacity?: number | null;
}

/** 项目限定了房间（人工显式配了单项可用房型或房间） */
export const itemRoomLimited = (i: ItemRooms) => i.roomCategoryIds.length > 0 || i.roomSpaceIds.length > 0;

/** 房型准不准做这个项目（MC4 显式态，取消 null = 不限）：不要技师的零售/杂项不管；未配置列（null / []）默认不能做 */
export const roomTypeAllows = (list: readonly string[] | null, i: Pick<ItemFit, 'category' | 'roomGroup' | 'roomGroupId' | 'technicianRequired'>, idList?: readonly number[] | null) => {
  if (!i.technicianRequired) return true;
  if (idList !== undefined && idList !== null) return i.roomGroupId !== undefined && i.roomGroupId !== null && idList.includes(i.roomGroupId);
  if (list !== null) return list.includes(roomGroupOf(i));
  return false;
};

/** 「项目与房间」能设的房型种类：技师服务的房间、休息大厅、开单即占用的房，或价格表组头显式开了「派技师」（JG57）；普通客房、虫洞位不设 */
export const itemsColumnSource = (source: string, groupDispatch = false) => source === 'service' || source === 'hall' || source === 'party' || groupDispatch;

/** 业态是技师服务类，或名字里带一种（价格表导入时业态写成了房间类型名，如「足浴包房」，第 69 节：改成「足浴」才开得了房） */
const technicianLike = (t: string) => TECHNICIAN_BUSINESS_TYPES.some((x) => t.toUpperCase().includes(x.toUpperCase()));

/**
 * 「项目与房间」里的一列是哪种（店主 2026-12-18，RF136）。businessTypes：这个房型的房间实际的业态（加上房型自己写的）。
 * - normal：照原来——价目表的支持房型先管、表再收窄，没设的不限。技师服务的房间、休息大厅，加上按小时收、业态是技师服务类的足浴包房；
 * - party：轰趴房（业态带「轰趴」「派对」）——设过的照表，没设的照价目表（partyRoomByTable）；
 * - null：不进表（客房、虫洞位、棋牌房、娱乐室、电竞房……不安排技师）
 */
export function itemColumnKind(source: string, businessTypes: readonly string[]): 'normal' | 'party' | null {
  if (source === 'service' || source === 'hall') return 'normal';
  if (source !== 'party') return null;
  if (businessTypes.some(technicianLike)) return 'normal';
  if (businessTypes.some(isPartyHostType)) return 'party';
  return null;
}

/**
 * 轰趴房（业态带「轰趴」「派对」）在 MC2 / MC4 下与其他房型一样完全按「项目与房间」矩阵判定，不再存在「没设照价目表」隐式状态
 */
export const partyRoomByTable = (r: Pick<RoomSlot, 'businessType' | 'itemCategories' | 'itemCategoryIds'>) =>
  r.businessType !== undefined && isPartyHostType(r.businessType) && (r.itemCategoryIds !== undefined || r.itemCategories !== null);

/**
 * 排房单一闸门判定（MC2 / MC4，店主 2026-12-31）：只看三层明确规则，彻底取消价目表支持房型与隐式不限/大堂特判——
 *   1) venue_scope !== 'room'（泡池助浴 / 浴区护理）→ 一律不可进任何房间（含轰趴房，也不允许单项白名单或二次确认放行）；
 *   2) 人工显式配置了单项白名单（roomCategoryIds / roomSpaceIds）→ 按单项白名单；
 *   3) 查当前门店「房间 → 项目与房间」矩阵中该房型列对该 category_id（兼容旧名称列表）的显式配置，未配置默认不能做。
 */
export const itemFitsRoom = (i: ItemFit, r: RoomSlot) => {
  if (!i.technicianRequired) return true;
  if (isBathVenueItem(i)) return false;
  if (itemRoomLimited(i)) return i.roomSpaceIds.includes(r.spaceId) || (r.categoryId !== null && i.roomCategoryIds.includes(r.categoryId));
  return roomTypeAllows(r.itemCategories, i, r.itemCategoryIds);
};

/** 一间房对一个项目：首选 / 能做 / 不能做（「房间 → 项目与房间」那张表的一格；店主 2026-12-15 FJ24、FJ35） */
export type RoomFitLevel = 'preferred' | 'ok' | 'no';

/** 首选：能做、房型把这个项目的分类设成了首选 */
export const roomFitLevel = (i: ItemFit, r: RoomSlot): RoomFitLevel => {
  if (!itemFitsRoom(i, r)) return 'no';
  if (!i.technicianRequired) return 'ok';
  if (r.preferredCategoryIds !== undefined && i.roomGroupId !== undefined && i.roomGroupId !== null) {
    return r.preferredCategoryIds.includes(i.roomGroupId) ? 'preferred' : 'ok';
  }
  return (r.preferredCategories ?? []).includes(roomGroupOf(i)) ? 'preferred' : 'ok';
};

/** 表上一格的意思（后台、页面提示同一套字） */
export const ROOM_FIT_LABELS: Record<RoomFitLevel, string> = { preferred: '首选', ok: '能做', no: '不能做' };

/**
 * 不能做时说的那一句（MC2：不再读价目表支持房型；浴区拦截直指场所属性，房型拦截可带本店矩阵允许的房型名列表）。
 * 没归到任何房型的房间（r.categoryId 为 null）一个项目都做不了，「项目与房间」里也没有它的一列：先说归进一个房型（试营业前排查，2026-12-31）
 */
export const itemNotFitText = (
  i: ItemFit & { name: string },
  roomLabel: string,
  r?: Pick<RoomSlot, 'businessType' | 'itemCategories' | 'itemCategoryIds'> & Partial<Pick<RoomSlot, 'categoryId'>>,
  allowedRoomNames?: readonly string[],
) => {
  if (isBathVenueItem(i)) {
    const scopeText = i.roomGroupVenueScope === 'pool_bath' ? '泡池助浴' : i.roomGroupVenueScope === 'bath_care' ? '浴区护理' : '仅浴区';
    return `「${i.name}」是${scopeText}项目，只能在浴区做，不能安排到房间 ${roomLabel}`;
  }
  if (itemRoomLimited(i)) {
    return `「${i.name}」只在配好的房型、房间里做，${roomLabel} 不在里面：请换一间（项目的可用房间在后台「房间 → 项目与房间」里配）`;
  }
  if (r?.categoryId === null) {
    return `「${i.name}」安排不进 ${roomLabel}：${roomLabel} 还没归到房型，一个项目都做不了，先在后台「房间」里把它归进一个房型（在「还没归到房型」下面点它）`;
  }
  if (allowedRoomNames && allowedRoomNames.length > 0) {
    return `「${i.name}」是「${roomGroupOf(i) || '未分类'}」的项目，${roomLabel} 不做这一类；门店矩阵允许房型：${allowedRoomNames.join('、')}（可在后台「房间 → 项目与房间」调整）`;
  }
  return `「${i.name}」是「${roomGroupOf(i) || '未分类'}」的项目，${roomLabel} 不做这一类：请换一间能做的（房型能做哪几类在后台「房间 → 项目与房间」里配）`;
};

/**
 * 「按店主说的填好」（需求 4，店主 2026-12-15）：按房型的名称与业态、照店里现有的项目分类给一份建议，后台核对后保存（待确认 RF82）——
 * 休息大厅只做大堂的局部项目；足浴房加足浴类；SPA 房加 SPA、面护；头疗房加头疗；按摩房加康疗、康养、中医；技师房都能加「加项」。
 * 助浴、护理在浴区做，不进房间。认不出是哪种房的为 null（不建议，照旧不限）
 */
export function suggestedItemCategories(room: { name: string; businessTypes: readonly string[]; source: string }, present: readonly string[]): string[] | null {
  const text = [room.name, ...room.businessTypes].join(' ');
  const pick = (re: RegExp) => present.filter((c) => re.test(c));
  const lobby = pick(/大堂|大厅|局部/);
  // 店里还没有这几类项目的（分类叫法不一样）不建议，免得一保存就一样都做不了
  if (room.source === 'hall' || (/休息|大厅|大堂/.test(text) && room.source !== 'service')) return lobby.length ? lobby : null;
  if (room.source !== 'service') return null;
  const own = [
    ...(/足/.test(text) ? pick(/足/) : []),
    ...(/SPA|水疗/i.test(text) ? pick(/SPA|面护|面部/i) : []),
    ...(/头疗/.test(text) ? pick(/头疗/) : []),
    ...(/按摩|推拿|踩背|康美|康疗|康养|中医/.test(text) ? pick(/康美|康疗|康养|中医|推拿|踩背/) : []),
  ].filter((c) => !/助浴|护理/.test(c) || /面/.test(c));
  return own.length ? [...new Set([...lobby, ...own, ...pick(/加项/)])] : null;
}

/** 看板上房型的键（c<id>）对应的房型编号；「其他」等没有编号的为 null */
export const categoryIdOfKey = (key: string): number | null => (/^c\d+$/.test(key) ? Number(key.slice(1)) : null);

/** 后台给项目配可用房间时的选项：本店在用的技师房、休息大厅床位，按房型分组（没归到房型的 categoryId 为 null，只能单独勾房间） */
export interface ItemRoomOptions {
  groups: { categoryId: number | null; name: string; rooms: { id: number; code: string; name: string | null }[] }[];
}

/** 页面上勾的房间（整类勾的展开成这一类的每一间） */
export function pickedRooms(value: ItemRooms, groups: ItemRoomOptions['groups']): Set<number> {
  const out = new Set(value.roomSpaceIds);
  for (const g of groups) if (g.categoryId !== null && value.roomCategoryIds.includes(g.categoryId)) for (const r of g.rooms) out.add(r.id);
  return out;
}

/** 勾的房间换成要存的：一类全勾的记整类（这一类以后新加的房间也算），其余逐个记 */
export function roomsFromPicked(picked: ReadonlySet<number>, groups: ItemRoomOptions['groups']): ItemRooms {
  const out: ItemRooms = { roomCategoryIds: [], roomSpaceIds: [] };
  for (const g of groups) {
    const on = g.rooms.filter((r) => picked.has(r.id));
    if (g.categoryId !== null && on.length === g.rooms.length && on.length > 0) out.roomCategoryIds.push(g.categoryId);
    else out.roomSpaceIds.push(...on.map((r) => r.id));
  }
  return out;
}

/** 一个可用房间、房型的上限（后台勾选） */
export const MAX_ITEM_ROOMS = 200;

/** 一条排着的（扫描按它留房） */
export interface WaitSlot {
  id: number;
  rooms: ItemFit;
  /** 指定目标房型（迁移 1027）；空 = 兼容未指定房型的旧排队，按项目能做的全部房型挑 */
  targetCategoryId?: number | null;
  /** 是否加入 VIP 优先服务队列 */
  vip?: boolean;
  /** 是否已手动加入优先保护 */
  priorityProtected?: boolean;
  /** 原登记时刻（ISO 字符串；优先队列排序用） */
  since?: string;
}

const fitsWaitSlot = (w: WaitSlot, r: RoomSlot): boolean => {
  if (w.targetCategoryId !== null && w.targetCategoryId !== undefined && r.categoryId !== w.targetCategoryId) return false;
  return itemFitsRoom(w.rooms, r);
};

/**
 * 空出来的房间按排队先后留（每分钟的扫描、清洁完成与下钟之后各算一次）：排在前面的先挑，挑空房里排在前面的第一间首选的房型（FJ35），
 * 没有首选的空着再挑第一间能做的；一间房只留给一位，一位只留一间。同一级里核定人数小的先排（人数刚好的优先，房间价格表第 5 节），
 * 再按房号。waits 按排队先后、free 按房号给（调用方排好）。返回 [排队编号, 空间编号]
 */
export function planHolds(waits: readonly WaitSlot[], free: readonly RoomSlot[]): [number, number][] {
  const taken = new Set<number>();
  const out: [number, number][] = [];
  const cap = (r: RoomSlot) => (r.capacity && r.capacity > 0 ? r.capacity : Number.MAX_SAFE_INTEGER);
  const snug = (list: RoomSlot[]) => list.reduce<RoomSlot | undefined>((best, r) => (!best || cap(r) < cap(best) ? r : best), undefined);
  for (const w of waits) {
    const open = free.filter((r) => !taken.has(r.spaceId));
    const room = snug(open.filter((r) => fitsWaitSlot(w, r) && roomFitLevel(w.rooms, r) === 'preferred')) ?? snug(open.filter((r) => fitsWaitSlot(w, r)));
    if (!room) continue;
    taken.add(room.spaceId);
    out.push([w.id, room.spaceId]);
  }
  return out;
}

export interface PlannedPriorityHold {
  waitId: number;
  spaceId: number;
  bucketKey: string;
}

/**
 * 带 VIP 优先服务（2:1 实际插队 + 20 分钟手动优先保护）的自动留房计划（店主 2026-12-19 V1.0）：
 * 按目标房型分桶（cat:<categoryId> / any），每个桶内严格执行 predictPriorityOrder + 2:1 实际插队计数；
 * 优先满足指定了目标房型的桶（按桶内最早登记先后），再满足未指定房型的旧排队。
 */
export function planHoldsWithPriority(
  waits: readonly WaitSlot[],
  free: readonly RoomSlot[],
  cutIns: Readonly<Record<string, number>> = {},
  vipEnabled = true,
  skipUnboundCategories?: ReadonlySet<number>,
): PlannedPriorityHold[] {
  const taken = new Set<number>();
  const out: PlannedPriorityHold[] = [];
  const cap = (r: RoomSlot) => (r.capacity && r.capacity > 0 ? r.capacity : Number.MAX_SAFE_INTEGER);
  const snug = (list: RoomSlot[]) => list.reduce<RoomSlot | undefined>((best, r) => (!best || cap(r) < cap(best) ? r : best), undefined);

  const byBucket = new Map<string, WaitSlot[]>();
  for (const w of waits) {
    const key = waitBucketKey(w.targetCategoryId);
    const list = byBucket.get(key) ?? [];
    list.push(w);
    byBucket.set(key, list);
  }

  // 指定了目标房型的桶先挑（按桶内最早一条的 id 升序），未指定房型的 'any' 排最后
  const bucketKeys = [...byBucket.keys()].sort((a, b) => {
    if (a === 'any' && b !== 'any') return 1;
    if (b === 'any' && a !== 'any') return -1;
    const minA = Math.min(...byBucket.get(a)!.map((x) => x.id));
    const minB = Math.min(...byBucket.get(b)!.map((x) => x.id));
    return minA - minB;
  });

  for (const bucketKey of bucketKeys) {
    let remaining = [...byBucket.get(bucketKey)!];
    let used = cutIns[bucketKey] ?? 0;
    while (remaining.length > 0) {
      const ordered = predictPriorityOrder(
        remaining.map((w) => ({
          id: w.id,
          vip: Boolean(w.vip),
          priorityProtected: Boolean(w.priorityProtected),
          since: w.since ?? new Date(w.id * 1000).toISOString(),
          slot: w,
        })),
        used,
        vipEnabled,
      );
      const open = free.filter((r) => !taken.has(r.spaceId) && (bucketKey !== 'any' || !skipUnboundCategories || r.categoryId === null || !skipUnboundCategories.has(r.categoryId)));
      if (!open.length) break;
      let matched: { entry: (typeof ordered)[number]['entry']; room: RoomSlot } | null = null;
      for (const step of ordered) {
        const w = step.entry.slot;
        const room = snug(open.filter((r) => fitsWaitSlot(w, r) && roomFitLevel(w.rooms, r) === 'preferred')) ?? snug(open.filter((r) => fitsWaitSlot(w, r)));
        if (room) {
          matched = { entry: step.entry, room };
          break;
        }
      }
      if (!matched) break;
      taken.add(matched.room.spaceId);
      out.push({ waitId: matched.entry.slot.id, spaceId: matched.room.spaceId, bucketKey });
      const others = ordered.map((s) => s.entry).filter((e) => e.id !== matched.entry.id);
      used = nextCutInCount(matched.entry, others, used, vipEnabled).nextUsed;
      remaining = remaining.filter((w) => w.id !== matched.entry.slot.id);
    }
  }
  return out;
}

export type RoomWaitStatus = 'waiting' | 'held';

/** 看板上的一位排队等房的客人（只列还排着的、有房间留给的） */
export interface RoomWaitView {
  id: number;
  /** 排第几（1 起） */
  position: number;
  visitId: number;
  tagCode: string;
  /** 客人怎么称呼；只看房态的岗位（只管打扫的后勤）为 null */
  guest: string | null;
  itemId: number;
  itemName: string;
  tier: PriceTier | null;
  status: RoomWaitStatus;
  /** 留给这位客人的房间（看板上房间卡片的 key：s<空间编号>） */
  heldSpaceId: number | null;
  heldAt: string | null;
  createdAt: string;
  /** 排队指定的目标房型（迁移 1027）；空 = 未指定特定房型 */
  targetCategoryId?: number | null;
  targetCategoryName?: string | null;
  /** 是否加入 VIP 优先服务队列（迁移 1027） */
  vip?: boolean;
  /** 是否由员工核实等满 20 分钟后手动纳入「优先保护」（迁移 1027） */
  priorityProtected?: boolean;
  priorityProtectedAt?: string | null;
}

/** 留好的房满多少分钟还没安排，提醒负责安排的员工一次、页面标出来（店主 2027-01-02，JD11：写死 30 分钟，不自动放） */
export const HOLD_REMIND_MINUTES = 30;
const heldMinutes = (w: Pick<RoomWaitView, 'heldAt'>, now: number) => (w.heldAt ? Math.max(0, Math.floor((now - Date.parse(w.heldAt)) / 60_000)) : null);
/** 留好的房那一行写「已留 12 分钟」（now 是门店系统的钟）；没留着房的不写 */
export const heldText = (w: Pick<RoomWaitView, 'heldAt'>, now: number): string => (w.heldAt ? `已留 ${heldMinutes(w, now)} 分钟` : '');
/** 留满 30 分钟了 */
export const heldTooLong = (w: Pick<RoomWaitView, 'heldAt'>, now: number): boolean => (heldMinutes(w, now) ?? 0) >= HOLD_REMIND_MINUTES;

/** 排队等房那一行的写法：「H012 · 足疗 60 分钟 · 等了 12 分钟」 */
export const waitText = (w: Pick<RoomWaitView, 'tagCode' | 'itemName' | 'createdAt'>, now: number) =>
  `${w.tagCode} · ${w.itemName} · 等了 ${Math.max(0, Math.floor((now - new Date(w.createdAt).getTime()) / 60_000))} 分钟`;
