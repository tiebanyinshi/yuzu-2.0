/**
 * 8.3.23 换到原地址之前补的（docs/FRONTLINE_MERGE.md 第 3 节「房态」，验收在 docs/FRONTLINE_ROOMS.md 第 2.10 节）：不带界面的小工具。
 * 规矩照柚子旧版房态（8.3.23 删了）：登记框的开始时间、派对房开单、点单面板与点单记录，这里只做挑选与写法。
 */
import { readPref, savePref } from './devicePref';
import type { BoardTechnician } from '@shared/clockroom';
import { OUTLET_VOID_PERMISSIONS } from '@shared/frontdesk-v8117';
import type { Permission } from '@shared/permissions';
import type { BookingDetail } from '@shared/bookings';
import { cupLines } from '@shared/drink-cups';
import { shiftDate } from '@shared/labels';
import { formatYuan } from '@shared/money';
import { ROOM_START_LABELS, ROOM_STATUSES, type RoomCard, type RoomCategoryView, type RoomOrder, type RoomStartMode, type RoomStatus } from '@shared/room-center';
import type { RoomOrderHistory, RoomOrderLineView, RoomOrderView } from '@shared/room-orders';
import { HOUSEKEEPING_LABELS, MAX_ROOM_TIMELINE_DAYS, MAX_STAY_GUESTS, type Housekeeping, type RoomBoardRoom } from '@shared/rooms';
import { MAX_USAGE_GUESTS } from '@shared/usages';
import { formatTime } from '../../lib/utils';
import type { FrontdeskOpType } from '../frontdesk/pending';
import { dueText } from './orderDeskCart';

/** 购物车的一行（零售 / 杂项、房里点水吧果吧）；note 是这一样的口味备注，只有点单写 */
export type CartLine = { id: number; name: string; price: number; qty: number; note: string };

/** 「可乐×2（少冰）、雪碧×1」 */
export const cartText = (lines: readonly CartLine[]) => lines.map((l) => `${l.name}×${l.qty}${l.note ? `（${l.note}）` : ''}`).join('、');

/** 房态点单的明细：备注空着的不带（照柚子旧版点单面板）；水吧的饮品一杯一行 */
export const orderLinesOf = (lines: readonly CartLine[], outlet: string) =>
  cupLines(
    lines.map((l) => ({ itemId: l.id, quantity: l.qty, ...(l.note ? { note: l.note } : {}) })),
    () => outlet === 'water',
  );

/**
 * 房里下完单「刚刚」写的钱（试营业前排查，2026-12-31：原来写菜单价合计，点两瓶水吧赠了一瓶也写两瓶的钱，和账单对不上）：
 * 照服务端回来的这一单写实际收多少、几杯是赠的；没拿到这一单的（查回来只知道生效了）写菜单价，说明赠的不收
 */
export function roomOrderPaid(order: Pick<RoomOrderView, 'outlet' | 'due' | 'freeQty'> | null, tagCode: string, menuTotal: number): string {
  if (!order) return menuTotal ? `菜单价 ${formatYuan(menuTotal)}，挂在手牌 ${tagCode}（有免费的不收，实际收多少看账单）` : `${dueText(0)} 挂在手牌 ${tagCode}`;
  const gift = order.outlet !== 'water' || !order.freeQty ? '' : order.due === 0 ? '，是赠的' : `，其中 ${order.freeQty} 杯是赠的`;
  return `${dueText(order.due)} 挂在手牌 ${tagCode}${gift}`;
}

/** 派对房开单的人数：1 到 MAX_USAGE_GUESTS 的整数，认全角数字，后面可以带「人」「位」；没看懂为 null */
export function parseGuests(raw: string): number | null {
  const t = raw
    .trim()
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/\s*[人位]$/, '');
  if (!/^\d{1,3}$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= MAX_USAGE_GUESTS ? n : null;
}

/** 登记时「已经开始了」可选的几分钟前（照柚子旧版登记框） */
export const START_AGO_CHOICES = [5, 10, 15, 20, 30] as const;

type StartRules = { tagCheck: boolean; awaitTech: boolean };
/** 实际提交的开始时间：到房核对开着、先开房候排的一律稍后上钟（照柚子） */
export const startModeOf = (picked: RoomStartMode, o: StartRules): RoomStartMode => (o.tagCheck || o.awaitTech ? 'later' : picked);

/** 「这一单」里开始时间一行的写法 */
export function startText(picked: RoomStartMode, ago: number, nowMs: number, o: StartRules): string {
  if (o.tagCheck) return '技师到房与客人当面核对手牌（技师自己填牌号）后开始计时';
  if (o.awaitTech) return '候排：补排技师、技师到房以后才开始计时';
  if (picked === 'at') return `${ROOM_START_LABELS.at} · ${ago} 分钟前，按 ${formatTime(new Date(nowMs - ago * 60_000).toISOString())} 开始计时`;
  if (picked === 'now') return `${ROOM_START_LABELS.now} · 派钟同时开始计时`;
  return `${ROOM_START_LABELS.later} · 技师到房后选中这间按 F5 上钟`;
}

/** 「已经开始了」补记不了的：技师还在钟上（这一钟要等钟），照柚子；没问题为 null */
export const startProblem = (mode: RoomStartMode, tech: Pick<BoardTechnician, 'techNo' | 'busy'> | null) =>
  mode === 'at' && tech?.busy ? `${tech.techNo} 号还在钟上，这一钟要等钟，不能补记开始时间` : null;

/** 提交时带的开始时刻：按服务器的钟往前推几分钟；不是「已经开始了」不带 */
export const startedAtOf = (mode: RoomStartMode, ago: number, serverNow: number) => (mode === 'at' ? new Date(serverNow - ago * 60_000).toISOString() : undefined);

/** 这一单的这个出品口，这个岗位能不能撤：前台挂账或这个出品口的退菜权限（照柚子旧版点单记录） */
export const canVoidOrder = (o: Pick<RoomOrderView, 'outlet'>, can: (p: Permission) => boolean) => can('frontdesk.operate') || can(OUTLET_VOID_PERMISSIONS[o.outlet]);

/** 点单记录里能撤的几行：客人还在店（没结账）、这一行没退、这个岗位能撤；新的在前 */
export const voidableLines = (h: Pick<RoomOrderHistory, 'orders'>, can: (p: Permission) => boolean): { o: RoomOrderView; l: RoomOrderLineView }[] =>
  h.orders.filter((o) => o.visitOpen && canVoidOrder(o, can)).flatMap((o) => o.lines.filter((l) => l.status === 'posted').map((l) => ({ o, l })));

/**
 * 「房间历史」（输 ls）为什么看不了（能看为 null）：康美部的账户（看板 statusOnly，FT-13）服务端不给（里面有客人、项目、技师），
 * 原来按钮照样亮着、点了才报 403「没取到」（试营业前排查，2026-12-31）。客房那一键看的是客房详情，照旧
 */
export const historyWhy = (r: Pick<RoomCard, 'hotel' | 'spaceId'>, statusOnly: boolean): string | null =>
  r.hotel ? null : r.spaceId === null ? '这间没有房间历史' : statusOnly ? '康美部的账户不看房间历史（带客人、项目和技师）；排房、下单、清扫的经过看「房态记录」' : null;

// ── 地址上的筛选（R-13）：照柚子旧版房态（8.3.23 删了）认的那几样 ──

/** 「全部」页签 */
export const ALL_TABS = 'all';
/** 视图（R-17）：房间卡片 / 平面图（地址上 ?view=map） */
export type RoomView = 'cards' | 'map';
/** zone：休息大厅的排（店主 2026-12-14 起是床位号的排 L1、L2……，地址上 ?zone=L1）或 none（没分出排的床位，旧链接照认） */
export type RoomFilterUrl = { tab: string; status: RoomStatus | null; overnight: boolean; zone: string | 'none' | null; view: RoomView };

/** 页签上要的房型几样（地址、大类合页签都用）：group 没有的（旧数据、合成的看板）就是房型自己 */
type TabCat = Pick<RoomCategoryView, 'key' | 'source'> & { group?: string; department?: RoomCard['department'] };
const groupOf = (c: TabCat) => c.group ?? c.key;

/** 大类页签的键（店主 2026-12-10）：「g:」+ 大类名；只有一个房型的大类不用它，照旧用房型的键 */
export const GROUP_TAB_PREFIX = 'g:';

/** 一个页签管哪几个房型（键）：「全部」为 null；大类页签是这个大类里的房型；房型页签是它自己 */
export function tabKeys(tab: string, cats: readonly TabCat[]): string[] | null {
  if (tab === ALL_TABS) return null;
  if (!tab.startsWith(GROUP_TAB_PREFIX)) return [tab];
  const name = tab.slice(GROUP_TAB_PREFIX.length);
  return cats.filter((c) => groupOf(c) === name).map((c) => c.key);
}

/** 地址上（或要换到）的页签认不认得：房型的键要有这个房型；大类的键这个大类要有两个以上的房型（只有一个的换成那个房型的键）；认不得的为「全部」 */
export function resolveTab(tab: string | null | undefined, cats: readonly TabCat[]): string {
  if (!tab || tab === ALL_TABS) return ALL_TABS;
  if (!tab.startsWith(GROUP_TAB_PREFIX)) return cats.some((c) => c.key === tab) ? tab : ALL_TABS;
  const keys = tabKeys(tab, cats)!;
  return keys.length === 0 ? ALL_TABS : keys.length === 1 ? keys[0]! : tab;
}

export type RoomTabGroup<C> = { key: string; name: string; n: number; members: C[] };
/**
 * 房型页签按大类合并（店主 2026-12-10：按摩房下分按摩中式房、按摩泰式房……）：大类按里面第一个房型的先后排；
 * 只有一个房型的大类页签就是那个房型（名字、键都用它的），两个以上的写大类名、键用「g:大类」，members 是里面的房型
 */
export function groupTabs<C extends { key: string; name: string; group?: string; counts: { total: number } }>(cats: readonly C[]): RoomTabGroup<C>[] {
  const groups = new Map<string, C[]>();
  for (const c of cats) groups.set(c.group ?? c.key, [...(groups.get(c.group ?? c.key) ?? []), c]);
  return [...groups].map(([name, members]) => {
    const n = members.reduce((sum, m) => sum + m.counts.total, 0);
    return members.length === 1 ? { key: members[0]!.key, name: members[0]!.name, n, members: [] } : { key: `${GROUP_TAB_PREFIX}${name}`, name, n, members };
  });
}

/**
 * 排页签（店主 2026-12-12）：按页签的新先后列出房型编号，交给服务端改「排序」——大类里的几个房型照原来的先后挨着，
 * 只有一个房型的页签是它自己；没有编号的不列
 */
export function tabOrderIds(groups: readonly { key: string; members: readonly { id: number | null }[] }[], cats: readonly { key: string; id: number | null }[]): number[] {
  return groups.flatMap((g) => (g.members.length ? g.members : cats.filter((c) => c.key === g.key))).flatMap((c) => (c.id === null ? [] : [c.id]));
}

/** 把第 from 个挪到第 to 个的位置（拖动、上移下移共用）；越界的照原样 */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return [...list];
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

/** 地址上的筛选：tab 是房型的键（或大类的「g:大类」），hotel / party 是第一个客房 / 派对房页签；对不上的一律当没写 */
export function filtersFromUrl(p: URLSearchParams, cats: readonly TabCat[], zoneIds: readonly string[]): RoomFilterUrl {
  const t = p.get('tab');
  const wanted = t === 'hotel' || t === 'party' ? cats.find((c) => c.source === t)?.key : t;
  const s = p.get('status');
  const z = p.get('zone');
  return {
    tab: resolveTab(wanted, cats),
    status: (ROOM_STATUSES as readonly string[]).includes(s ?? '') ? (s as RoomStatus) : null,
    overnight: p.get('overnight') === '1',
    // 店主 2026-12-14 以前的链接写的是分区编号（数字）：排里没有，当没写
    zone: z === 'none' ? 'none' : (zoneIds.find((id) => id === z) ?? null),
    view: p.get('view') === 'map' ? 'map' : 'cards',
  };
}

/**
 * 第二份文档需求 3：康美养生、休闲娱乐分成两页以后，旧链接（预约、别的页带过来的 ?tab=party 等）上的房型页签在这一页一间都没有、
 * 全在另一个部门：返回那个部门，页面带着地址上的筛选跳过去；别的为 null。
 * 店主 2026-12-10：一间房都没有的房型按它的板块放页签，所以没有房间时看房型的板块（宠物轰趴房空着也在休闲娱乐）；
 * 店主 2026-12-14 起一间房都没有的房型不出页签，没有房间的为 null
 */
export function tabElsewhere(p: URLSearchParams, board: { categories: readonly TabCat[]; rooms: readonly Pick<RoomCard, 'categoryKey' | 'department'>[] }, dept: RoomCard['department']) {
  const { tab } = filtersFromUrl(p, board.categories, []);
  const keys = tabKeys(tab, board.categories);
  if (keys === null) return null;
  const rooms = board.rooms.filter((r) => keys.includes(r.categoryKey));
  // 店主 2026-12-14：一间房都没有的房型哪一页都不出页签，不用跳（这一页看全部）
  if (rooms.length === 0) return null;
  return rooms.some((r) => r.department === dept) ? null : rooms[0]!.department;
}

/** 顶部「结果待确认」的「去处理」带来的那几样（PendingBanner）、预约页「去开房」带来的预约（?booking=，R-19）：页面认过以后从地址上去掉 */
const RESUME_KEYS = ['resume', 'r', 's', 'sp', 'u', 'v', 'rk', 'booking'] as const;

/** 写回地址：筛选照现在的写（「全部」不写），「去处理」带来的去掉，别的照留 */
export function filtersToUrl(p: URLSearchParams, f: RoomFilterUrl): URLSearchParams {
  const next = new URLSearchParams(p);
  for (const k of RESUME_KEYS) next.delete(k);
  const put = (k: string, v: string | null) => (v === null ? next.delete(k) : next.set(k, v));
  put('tab', f.tab === ALL_TABS ? null : f.tab);
  put('status', f.status);
  put('overnight', f.overnight ? '1' : null);
  put('zone', f.zone);
  put('view', f.view === 'map' ? 'map' : null);
  return next;
}

// ── 「结果待确认」的「去处理」（R-12）：PendingBanner 把房间、使用单、房间动作、房态点单送到房态 ──

/** 横幅送到房态的几类，各带哪一样（照 PendingBanner 与旧版房态认的） */
const RESUME_SCOPE: Partial<Record<FrontdeskOpType, 'r' | 's' | 'sp' | 'u' | 'rk'>> = {
  room_checkin: 'r',
  room_extend: 's',
  room_deposit: 's',
  room_refund: 's',
  room_close: 's',
  usage_open: 'sp',
  usage_end: 'u',
  usage_cancel: 'u',
  space_state: 'sp',
  space_dispatch: 'sp',
  room_order: 'rk',
};
export const RESUME_TYPES = Object.keys(RESUME_SCOPE) as FrontdeskOpType[];

export type ResumeAt = { type: FrontdeskOpType; roomId: number | null; stayId: number | null; spaceId: number | null; usageId: number | null; roomKey: string | null };

/** 地址上的「去处理」：不是送到房态的类、没带那一类要的那一样，为 null */
export function parseResume(p: URLSearchParams): ResumeAt | null {
  const type = p.get('resume') as FrontdeskOpType | null;
  const scope = type ? RESUME_SCOPE[type] : undefined;
  if (!type || !scope) return null;
  const num = (k: string) => {
    const n = Number(p.get(k));
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  };
  const rk = p.get('rk');
  const at: ResumeAt = { type, roomId: num('r'), stayId: num('s'), spaceId: num('sp'), usageId: num('u'), roomKey: rk && /^[sr]\d+$/.test(rk) ? rk : null };
  const has = { r: at.roomId, s: at.stayId, sp: at.spaceId, u: at.usageId, rk: at.roomKey }[scope];
  return has === null ? null : at;
}

/** 「去处理」的那一笔在哪一间（选中它）；那间房现在对不上（入住单退了、使用单结束了……）为 null */
export function resumeRoomOf(rooms: readonly RoomCard[], at: ResumeAt): RoomCard | null {
  const scope = RESUME_SCOPE[at.type];
  return (
    rooms.find((r) =>
      scope === 'r'
        ? r.hotel?.id === at.roomId
        : scope === 's'
          ? r.hotel?.stay?.id === at.stayId
          : scope === 'sp'
            ? r.kind !== 'hotel' && r.spaceId === at.spaceId
            : scope === 'u'
              ? r.usage?.id === at.usageId
              : r.key === at.roomKey,
    ) ?? null
  );
}

// ── 搜客人姓名（R-10）：照旧版房态的搜索（matchesRoomSearch）找客人；房号、手牌、技师、项目照旧在别处查 ──

/** 敲的字里有汉字才按客人姓名找（数字、字母是房号、手牌、工号、首字母），按客人的称呼、会员名、客房的入住人，包含就算 */
export function roomsByGuestName(rooms: readonly RoomCard[], tok: string): RoomCard[] {
  const k = tok.replace(/\s+/g, '').toLowerCase();
  if (!/[\u3400-\u9fff]/.test(k)) return [];
  const hit = (s: string | null | undefined) => !!s && s.replace(/\s+/g, '').toLowerCase().includes(k);
  return rooms.filter((r) => r.guests.some((g) => hit(g.guest)) || hit(r.guestText) || hit(r.hotel?.stay?.guestLabel));
}

// ── 改房态（R-11）：照柚子旧版房态的右键菜单（8.3.23 从 room-center/RoomStateMenu.tsx 挪到这里，新旧两版共用） ──

/**
 * 改房态能选的几样（店主 2026-12-14 加了待查：清洁完成 → 待查，查房完成 → 空闲，查房没过标回待清；
 * 店主 2026-12-18 加了占用：block 占用 / 改占用原因，unblock 取消占用，docs/CRM_ROOM_FLOW.md 第 70 节）
 */
export type StateTarget = 'cleaned' | 'inspected' | 'restore' | 'dirty' | 'maintenance' | 'block' | 'unblock';

/**
 * 右键菜单里能选的目标房态（按这间房现在的状态给）；空的说明为什么不能改（客房的另见 hotelStateTargets）。
 * inspectStep：后台「清洁完成以后先待查」开着没有（看板的 inspectStep，没带的按开）；虫洞位不走待查。
 * 占用（店主 2026-12-18）：空闲、已预订的才能占（要写原因）；占着的只能取消占用、改原因——不叠维修、待清。
 * 维修的房间里手动派进了客人（照在用显示）：只能结束维修；维修期间客人走了还没清洁、查房的先清洁完成、查房完成
 */
export function stateTargets(room: RoomCard, inspectStep = true): { key: StateTarget; label: string }[] {
  if (room.kind === 'hotel') return [];
  if (room.status === 'in_use') return room.maintenance ? [{ key: 'restore', label: '恢复使用（结束维修，房里的客人不动）' }] : [];
  if (room.status === 'blocked')
    return [
      { key: 'unblock', label: '取消占用（取消以后才能用）' },
      { key: 'block', label: '改占用原因' },
    ];
  const out: { key: StateTarget; label: string }[] = [];
  const pending = room.status === 'maintenance' ? (room.maintenance?.pending ?? null) : null;
  if (room.status === 'dirty' || pending === 'dirty')
    out.push({ key: 'cleaned', label: pending ? '清洁完成（维修期间客人走了，还在维修）' : inspectStep && !room.wormhole ? '待查（清洁完成）' : '空闲（清洁完成）' });
  if (room.status === 'inspect') out.push({ key: 'inspected', label: '空闲（查房完成）' }, { key: 'dirty', label: '待清（查房没过，标回去）' });
  if (pending === 'inspect') out.push({ key: 'inspected', label: '查房完成（还在维修）' });
  if (room.status === 'maintenance') out.push({ key: 'restore', label: '恢复使用（结束维修）' });
  const idle = room.status === 'free' || room.status === 'booked';
  if (idle) out.push({ key: 'dirty', label: '待清' });
  out.push({ key: 'maintenance', label: room.status === 'maintenance' ? '改维修信息' : '维修…' });
  // 占用排在维修后面：原来的 1 待清、2 维修不变
  if (idle) out.push({ key: 'block', label: '占用…（不参与自动派房，不能安排项目、计费）' });
  return out;
}

// ── 客房改房态与撤回（R-19）：照柚子旧版客房的改房态框（rooms/RoomDetail 的 HousekeepingDialog） ──

/** 改房态时显示的名字：打扫好了就是空闲（在住的房另说） */
export const hotelStateText = (s: Housekeeping, occupied: boolean) => (s === 'clean' ? (occupied ? '已打扫（在住）' : '已打扫（空闲）') : HOUSEKEEPING_LABELS[s]);

/** 客房能改成什么：不是现在这一样；有人住的不能设维修（照旧版的框） */
export function hotelStateTargets(h: Pick<RoomBoardRoom, 'housekeeping' | 'stay'>): { key: Housekeeping; label: string }[] {
  const occupied = !!h.stay;
  return (['clean', 'dirty', 'maintenance'] as const)
    .filter((k) => k !== h.housekeeping && !(k === 'maintenance' && occupied))
    .map((k) => ({ key: k, label: k === 'maintenance' ? '维修…' : hotelStateText(k, occupied) }));
}

// ── 房号排序（R-18）：记在这台设备上，与旧版房态同一个键（8.1.40）；存不进、读不出时按默认（从小到大） ──

const ROOM_ORDER_PREF = 'yuzu.roomCenter.order';
export const readRoomOrder = (): RoomOrder => (readPref(ROOM_ORDER_PREF) === 'desc' ? 'desc' : 'asc');
export const saveRoomOrder = (v: RoomOrder) => savePref(ROOM_ORDER_PREF, v === 'asc' ? null : v);

// ── 按预约入住（R-20）：预约页「去开房」带 ?booking=（照旧版房态：已到店、没入住的客房预约） ──

/** 这张预约能不能按它入住；能的为 null */
export function bookingProblem(bk: Pick<BookingDetail, 'bookingNo' | 'kind' | 'status' | 'service'>): string | null {
  if (bk.kind !== 'room' || bk.status !== 'arrived') return `预约 ${bk.bookingNo} 不是已到店的客房预约`;
  if (bk.service) return `预约 ${bk.bookingNo} 已经入住了（${bk.service.no}）`;
  return null;
}

/** 按预约入住带上的：到店的手牌、人数（1 到 MAX_STAY_GUESTS）、称呼（会员名或预约人，最多 16 个字），照旧版的入住框 */
export const bookingCheckin = (bk: Pick<BookingDetail, 'arrivalTagCode' | 'guests' | 'memberName' | 'guestName'>) => ({
  tagCode: bk.arrivalTagCode ?? '',
  guests: Math.min(MAX_STAY_GUESTS, Math.max(1, bk.guests)),
  guestLabel: (bk.memberName ?? bk.guestName ?? '').slice(0, 16),
});

/** 标出来的空房：空闲、同房型的客房 */
export const bookingFits = (r: Pick<RoomCard, 'kind' | 'hotel'>, roomTypeName: string | null) => r.kind === 'hotel' && r.hotel?.status === 'vacant' && r.hotel.typeName === roomTypeName;

// ── 客房详情的日子（R-21）：照旧版房间详情，止日不晚于今天、一次最多 MAX_ROOM_TIMELINE_DAYS 天 ──

/**
 * 敲的起止日期：「2026-11-01 2026-11-30」「11-01~11-30」「2026-11-03」（只一天）；不写年份的按今年，算出来晚于今天的按去年。
 * 看不懂、不合规矩的给出原因
 */
export function parseDateRange(raw: string, today: string): { from: string; to: string } | { error: string } {
  const parts = raw
    .trim()
    .replace(/[／/.]/g, '-')
    .split(/\s*(?:\s|~|～|至|到|—|–)\s*/)
    .filter(Boolean);
  if (parts.length < 1 || parts.length > 2) return { error: '输起止日期，例如 2026-11-01 2026-11-30' };
  const day = (t: string): string | null => {
    const m = t.match(/^(?:(\d{4})-)?(\d{1,2})-(\d{1,2})$/);
    if (!m) return null;
    const pad = (n: string) => n.padStart(2, '0');
    const at = (y: string) => `${y}-${pad(m[2]!)}-${pad(m[3]!)}`;
    let d = at(m[1] ?? today.slice(0, 4));
    if (!m[1] && d > today) d = at(String(Number(today.slice(0, 4)) - 1));
    const ms = Date.parse(`${d}T00:00:00Z`);
    return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== d ? null : d;
  };
  const from = day(parts[0]!);
  const to = parts[1] ? day(parts[1]) : from;
  if (!from || !to) return { error: '日期看不懂，例如 2026-11-01 或 11-01' };
  if (from > to) return { error: '开始日期不能晚于结束日期' };
  if (to > today) return { error: '结束日期不能晚于今天' };
  if (shiftDate(from, MAX_ROOM_TIMELINE_DAYS - 1) < to) return { error: `一次最多查 ${MAX_ROOM_TIMELINE_DAYS} 天` };
  return { from, to };
}
