// 项目配可用房型与房间号、排队等房（1206-05，店主 2026-12-06；设计见 docs/ROOM_WAITS.md）：
//   · 项目配了可用房型（整类房）或可用房间（单独几间、几个床位）的，只能在这些房间里登记；两样都空 = 不限房（升级前一样）；
//   · 没有能做的空房时客人排队；房间空出来时按排队先后留给项目对得上、排最前的那位（一间房只留给一位、一位只留一间）。
// 服务端登记时的核对、每分钟的扫描、房态中心的推荐与提醒用同一个算法（这里），不各写一份。

import { massageFits, massageSection, massageScopeLabel } from './massage-rooms';
import type { PriceTier } from './catalog';

/** 项目能在哪些房间做（收银项目上的两列） */
export interface ItemRooms {
  roomCategoryIds: number[];
  roomSpaceIds: number[];
}

/** 判断项目进不进得了一间房要看的：可用房型、房间，加上项目的分类（归了按摩项目分类的照项目分类）、要不要技师（店主 2026-12-15 需求 4：房型能做哪几类） */
export interface ItemFit extends ItemRooms {
  catalogCategory?: { code: string; name: string } | null;
  massageRoomTypes?: readonly string[] | null;
  category: string;
  /** 按摩项目分类（店主 2026-12-18，迁移 1022，docs/ITEM_ROOM_GROUPS.md）：归了项目分类的排房照它；没归的（null、不带）照原来的分类 */
  roomGroup?: string | null;
  technicianRequired: boolean;
}

/** 排房按的项目分类（「项目与房间」那张表的行）：归了按摩项目分类的照项目分类，没归的照项目原来的分类（升级前一样） */
export const roomGroupOf = (i: Pick<ItemFit, 'category' | 'roomGroup'>) => (i.roomGroup ?? i.category).trim();

/**
 * 一间房：空间编号、属于哪个房型（room_categories.id；没归到房型的为 null）、这个房型能做的项目分类
 * （房态中心规则里设的；没设、不限的为 null）
 */
export interface RoomSlot {
  businessType?: string;
  spaceId: number;
  categoryId: number | null;
  itemCategories: readonly string[] | null;
  /** 店主 2026-12-15（FJ35）：这个房型首选的项目分类（「房间 → 项目与房间」设的）；没设为空或不带 */
  preferredCategories?: readonly string[];
  /** 核定人数（房间价格表 5e-2c，第 5 节）：同一级里人数小的先排；没设的排在设了的后面 */
  capacity?: number | null;
}

/** 项目限定了房间（配了房型或房间） */
export const itemRoomLimited = (i: ItemRooms) => i.roomCategoryIds.length > 0 || i.roomSpaceIds.length > 0;

/** 房型准不准做这个项目（需求 4）：没设的房型不限；不要技师的项目（零售、杂项）不管；设了的只做勾的那几类 */
export const roomTypeAllows = (list: readonly string[] | null, i: Pick<ItemFit, 'category' | 'roomGroup' | 'technicianRequired'>) =>
  list === null || !i.technicianRequired || list.includes(roomGroupOf(i));

/**
 * 这个项目能不能在这间房做。项目自己配了可用房型、房间的照项目的：房间单独勾了、或房间所在的房型勾了（1206-05）；
 * 没配的照房型能做的项目分类（需求 4）；两样都没设不限（升级前一样）。服务端登记、加项目、换项目、派钟、排队留房与页面的选项都用它
 */
export const itemFitsRoom = (i: ItemFit, r: RoomSlot) => {
  const fit = r.businessType === undefined ? null : massageFits(i, r.businessType);
  if (fit === false) return false;
  // 大堂局部项目通用。其他价目项目还须遵守后台给单项设的白名单，不能勾选不合适的房间扩大范围。
  if (fit && massageSection(i) === '大堂按摩') return true;
  if (itemRoomLimited(i)) return i.roomSpaceIds.includes(r.spaceId) || (r.categoryId !== null && i.roomCategoryIds.includes(r.categoryId));
  return roomTypeAllows(r.itemCategories, i);
};

/** 一间房对一个项目：首选 / 能做 / 不能做（「房间 → 项目与房间」那张表的一格；店主 2026-12-15 FJ24、FJ35） */
export type RoomFitLevel = 'preferred' | 'ok' | 'no';

/** 首选：能做、房型把这个项目的分类设成了首选 */
export const roomFitLevel = (i: ItemFit, r: RoomSlot): RoomFitLevel =>
  !itemFitsRoom(i, r) ? 'no' : i.technicianRequired && (r.preferredCategories ?? []).includes(roomGroupOf(i)) ? 'preferred' : 'ok';

/** 表上一格的意思（后台、页面提示同一套字） */
export const ROOM_FIT_LABELS: Record<RoomFitLevel, string> = { preferred: '首选', ok: '能做', no: '不能做' };

/** 不能做时说的那一句（服务端拒绝、页面提示同一句） */
export const itemNotFitText = (i: ItemFit & { name: string }, roomLabel: string) =>
  massageSection(i)
    ? `「${i.name}」不能在${roomLabel}做，价目表支持${massageScopeLabel(massageSection(i)!, i.massageRoomTypes)}，请核对项目与房间设置`
    : itemRoomLimited(i)
      ? `「${i.name}」只在配好的房型、房间里做，${roomLabel} 不在里面：请换一间（项目的可用房间在后台「房间 → 项目与房间」里配）`
      : `「${i.name}」是「${roomGroupOf(i) || '没分类'}」的项目，${roomLabel} 不做这一类：请换一间能做的（房型能做哪几类在后台「房间 → 项目与房间」里配）`;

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
    ...(/按摩|推拿|踩背|康疗|康养|中医/.test(text) ? pick(/康疗|康养|中医|推拿|踩背/) : []),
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
}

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
    const room = snug(open.filter((r) => roomFitLevel(w.rooms, r) === 'preferred')) ?? snug(open.filter((r) => itemFitsRoom(w.rooms, r)));
    if (!room) continue;
    taken.add(room.spaceId);
    out.push([w.id, room.spaceId]);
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
  /**
   * 这一次留房的编号（排队经过里最后一行「留房」的编号；升级前留的房没有那一行，为 0）。
   * 点「已通知客人」时带上：放回排队又留了房以后，迟到的、重提的旧请求对不上，不会记到新的这次留房上
   */
  holdId: number;
  createdAt: string;
  /** 这一次留房以后，员工点了「已通知客人」的时刻与人（店主 2026-12-18 PW4）；没点过、或还没留房为 null */
  informedAt: string | null;
  informedBy: string | null;
}

/** 两个时刻之间隔了几分钟（不足 1 分钟算 0，倒过来的算 0） */
const minutesBetween = (from: string, now: number) => Math.max(0, Math.floor((now - new Date(from).getTime()) / 60_000));

/** 排队等房那一行的写法：「H012 · 足疗 60 分钟 · 等了 12 分钟」 */
export const waitText = (w: Pick<RoomWaitView, 'tagCode' | 'itemName' | 'createdAt'>, now: number) => `${w.tagCode} · ${w.itemName} · 等了 ${minutesBetween(w.createdAt, now)} 分钟`;

// ───────────────────────── 排队记录与提醒员工通知客人（店主 2026-12-18，docs/ROOM_WAITS.md 第 8 节，PW1–PW8） ─────────────────────────

/** 门店时区的「14:05」 */
export const clockText = (iso: string, timeZone: string) => new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone }).format(new Date(iso));

/** 留房满几分钟还没通知客人、也没安排，那一行变红（PW5，待确认） */
export const WAIT_INFORM_ALERT_MINUTES = 5;

/**
 * 留了房的那一行怎么提醒员工（PW5、PW7）：留了几分钟、通知了没有；满 WAIT_INFORM_ALERT_MINUTES 分钟还没通知的算慢（变红）。
 * 不是留了房的返回 null
 */
export function heldNotice(w: Pick<RoomWaitView, 'status' | 'heldAt' | 'informedAt' | 'informedBy'>, now: number, timeZone: string): { minutes: number; text: string; late: boolean } | null {
  if (w.status !== 'held' || !w.heldAt) return null;
  const minutes = minutesBetween(w.heldAt, now);
  if (w.informedAt) return { minutes, text: `${w.informedBy ?? ''} ${clockText(w.informedAt, timeZone)} 已通知客人`.trim(), late: false };
  const late = minutes >= WAIT_INFORM_ALERT_MINUTES;
  return { minutes, text: minutes < 1 ? '刚留出来，还没通知客人' : `已留 ${minutes} 分钟，还没通知客人`, late };
}

/** 客人现在在哪（PW3）：登记在哪间房、哪张床位；都不在的按手牌找 */
export const whereText = (room: string | null) => (room ? `客人现在在 ${room}` : '客人不在房间、床位上，按手牌找');

/** 排队经过的一步（room_wait_events 的 kind，加上 room_waits 自己记的排队、取消、离店） */
export type WaitStepKind = 'create' | 'hold' | 'release' | 'informed' | 'done' | 'cancelled' | 'left';
export const WAIT_STEP_LABELS: Record<WaitStepKind, string> = {
  create: '排队',
  hold: '留房',
  release: '放回排队',
  informed: '已通知客人',
  done: '进房',
  cancelled: '取消排队',
  left: '客人离店',
};

/** 排队结束了没有、怎么结束的（room_waits.status） */
export type WaitRecordStatus = 'waiting' | 'held' | 'done' | 'cancelled' | 'left';

export interface WaitStep {
  kind: WaitStepKind;
  at: string;
  /** 哪间房（留房、放回、进房、已通知时留的那间） */
  room: string | null;
  /** 谁（系统做的为空） */
  staff: string | null;
}

/** 排队记录一行的结果（PW6）：排着 / 留了房（通知了没有）/ 已进房 / 已取消 / 已离店 */
export function waitResultText(status: WaitRecordStatus, informed: boolean): string {
  if (status === 'waiting') return '排着';
  if (status === 'held') return informed ? '留了房，已通知客人' : '留了房，还没通知客人';
  return status === 'done' ? '已进房' : status === 'cancelled' ? '已取消' : '已离店';
}

/**
 * 排队记录的一行（PW6）：一位客人排一次。steps 按时间先后；最后一次留房以后有「已通知客人」才算通知了。
 * 等了多久 = 排队到第一次留房（没留过房的到结束，还排着的到现在）
 */
export function waitRecordSummary(
  w: { tagCode: string; itemName: string; position: number; status: WaitRecordStatus; createdAt: string; endedAt: string | null; steps: readonly WaitStep[] },
  now: number,
): { text: string; result: string; room: string; waitedMinutes: number; informed: boolean } {
  const lastHold = w.steps.reduce((i, s, k) => (s.kind === 'hold' ? k : i), -1);
  const informed = lastHold >= 0 && w.steps.slice(lastHold + 1).some((s) => s.kind === 'informed');
  const firstHold = w.steps.find((s) => s.kind === 'hold');
  const end = firstHold?.at ?? w.endedAt;
  const waitedMinutes = minutesBetween(w.createdAt, end ? new Date(end).getTime() : now);
  const done = [...w.steps].reverse().find((s) => s.kind === 'done');
  const held = lastHold >= 0 ? w.steps[lastHold]!.room : null;
  const room = done?.room ?? held ?? '';
  const parts = [`手牌 ${w.tagCode} 排第 ${w.position} 位等「${w.itemName}」`];
  if (firstHold) parts.push(`等了 ${waitedMinutes} 分钟留到 ${firstHold.room ?? '房间'}`);
  else parts.push(w.status === 'waiting' ? `已等 ${waitedMinutes} 分钟` : `等了 ${waitedMinutes} 分钟没留到房`);
  if (done?.room) parts.push(`进了 ${done.room}`);
  return { text: parts.join('，'), result: waitResultText(w.status, informed), room, waitedMinutes, informed };
}
