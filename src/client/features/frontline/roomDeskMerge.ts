/**
 * 8.3.22 换到原地址之前补的（docs/FRONTLINE_MERGE.md 第 3 节「房态」，验收在 docs/FRONTLINE_ROOMS.md 第 2.10 节）：不带界面的小工具。
 * 规矩照柚子旧版房态：登记框的开始时间（room-center/RegisterDialog）、加钟框（room-center/RoomActions）、
 * 派对房开单（rooms/UsageDialogs）、点单面板与点单记录（room-center/RoomOrders），这里只做挑选与写法。
 */
import { tierPrice, type PriceTier } from '@shared/catalog';
import type { BoardTechnician } from '@shared/clockroom';
import { OUTLET_VOID_PERMISSIONS } from '@shared/frontdesk-v8117';
import type { Permission } from '@shared/permissions';
import { ROOM_START_LABELS, type RoomStartMode } from '@shared/room-center';
import type { RoomOrderHistory, RoomOrderLineView, RoomOrderView } from '@shared/room-orders';
import { tierFor, type TechnicianRules } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { MAX_USAGE_GUESTS } from '@shared/usages';
import { formatTime } from '../../lib/utils';

/** 购物车的一行（零售 / 杂项、房里点水吧果吧）；note 是这一样的口味备注，只有点单写 */
export type CartLine = { id: number; name: string; price: number; qty: number; note: string };

/** 「可乐×2（少冰）、雪碧×1」 */
export const cartText = (lines: readonly CartLine[]) => lines.map((l) => `${l.name}×${l.qty}${l.note ? `（${l.note}）` : ''}`).join('、');

/** 房态点单的明细：备注空着的不带（照柚子旧版点单面板） */
export const orderLinesOf = (lines: readonly CartLine[]) => lines.map((l) => ({ itemId: l.id, quantity: l.qty, ...(l.note ? { note: l.note } : {}) }));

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

/**
 * 加钟另选一个项目时的档次与单价（照柚子旧版加钟框）：价格跟技师等级走、项目不止一档时由这位技师的等级定，提交时不带档次；
 * 不然用选的那一档（没选用价目表第一档）
 */
export function extendPrice(item: ServiceItem, tech: BoardTechnician, rules: TechnicianRules, picked: PriceTier | null) {
  const byGrade = rules.tierByGrade && item.prices.length > 1;
  const tier = tierFor(tech, item, picked ?? item.prices[0]!.tier, rules.tierByGrade);
  return { tier, unit: tierPrice(item.prices, tier), sendTier: byGrade ? undefined : tier };
}

/** 这一单的这个出品口，这个岗位能不能撤：前台挂账或这个出品口的退菜权限（照柚子旧版点单记录） */
export const canVoidOrder = (o: Pick<RoomOrderView, 'outlet'>, can: (p: Permission) => boolean) => can('frontdesk.operate') || can(OUTLET_VOID_PERMISSIONS[o.outlet]);

/** 点单记录里能撤的几行：客人还在店（没结账）、这一行没退、这个岗位能撤；新的在前 */
export const voidableLines = (h: Pick<RoomOrderHistory, 'orders'>, can: (p: Permission) => boolean): { o: RoomOrderView; l: RoomOrderLineView }[] =>
  h.orders.filter((o) => o.visitOpen && canVoidOrder(o, can)).flatMap((o) => o.lines.filter((l) => l.status === 'posted').map((l) => ({ o, l })));
