// 客人待处理、手牌待处理（店主 2026-12-27，docs/GUEST_PENDING.md，GP1–GP12）：一位客人身上要有人去处理的几样，按人算一次。
// 发卡台、收银台、餐饮点单、康美养生与服务端「已处理」都用这一份，同一位客人在哪都是同样的说法、处理一次一起消。金额为分。

import { isPlaceholderTag, type VisitDetail } from './frontdesk';
import { overstayOf, type VisitIncident } from './frontdesk-risk';
import type { GuestRules } from './frontdesk-v8223';
import { formatYuan } from './money';
import type { Permission } from './permissions';

/** 谁能点「已处理」、取消超时提醒（GP4）：前厅部负责人及以上 */
export const HANDLE_PERMISSION = 'auth.checkinRisk' satisfies Permission;
/** 谁能找回、解锁手牌（GP4）：前厅部负责人及以上；管手牌池的照旧能 */
export const UNLOCK_PERMISSIONS = ['auth.checkinRisk', 'frontdesk.tags'] as const satisfies readonly Permission[];

/** overstay 满 24、48……小时的浴票；amount 挂账多；report 上报；unsettled 未结离店 */
export type PendingKind = 'overstay' | 'amount' | 'report' | 'unsettled';

export interface PendingReason {
  kind: PendingKind;
  /** 小标上的短字：「第 2 张浴票」「挂账多」「上报」「未结离店」 */
  short: string;
  /** 清单里写全的 */
  text: string;
  /** 上报、未结离店：当时写的那句话，谁、什么时候记的 */
  note?: { text: string; by: string; at: string };
  /** overstay：满几小时开始的那一张 */
  hours?: number;
  /** report、unsettled：哪一条异常 */
  incidentId?: number;
}

/** 没处理完的上报、未结离店 */
export interface PendingIncident {
  id: number;
  kind: 'report' | 'unsettled';
  note: string;
  /** 未结离店：登记时的应收；上报为 null */
  amountCents: number | null;
  byName: string;
  at: string;
}

/** 算待处理要用的几项；后几项升级前的服务端没有 */
export interface PendingInput {
  checkedInAt: string;
  /** 人已经走了：结清离店的，和团员、被代付的先离场、账等一起结的（离场占位牌）。不提醒浴票和挂账，只剩上报、未结离店 */
  leftEarly?: boolean;
  overtimeDismissedHours?: number;
  /** 账单上挂着多少（不含门票） */
  amountCents?: number;
  /** 押着的押金、预付合计 */
  prepaidCents?: number;
  /** 最近一次处理「挂账多」时的挂账（已减预付）；没处理过为 null */
  debtAckCents?: number | null;
  pendingIncidents?: readonly PendingIncident[];
}

const incidentReason = (i: PendingIncident): PendingReason => ({
  kind: i.kind,
  short: i.kind === 'report' ? '上报' : '未结离店',
  text: i.kind === 'report' ? '上报' : `未结离店 ${formatYuan(i.amountCents ?? 0)}`,
  note: { text: i.note, by: i.byName, at: i.at },
  incidentId: i.id,
});

/** 一位在店客人此刻要处理的几样；没有为空数组。now 是门店系统的钟（毫秒） */
export function pendingReasons(v: PendingInput, now: number, rules: Pick<GuestRules, 'risk'>): PendingReason[] {
  const incidents = (v.pendingIncidents ?? []).map(incidentReason);
  if (v.leftEarly) return incidents;
  const out: PendingReason[] = [];
  const over = overstayOf(Math.max(0, Math.floor((now - Date.parse(v.checkedInAt)) / 60_000)), v.overtimeDismissedHours);
  if (over && !over.dismissed) out.push({ kind: 'overstay', short: over.label, text: `满 ${over.hours} 小时，开始算第 ${over.ticketNo} 张浴票`, hours: over.hours });
  // 挂账先减押着的押金、预付；处理过的要比那时再多出一个门槛才重新提醒（GP3）
  const limit = rules.risk.amountCents;
  const prepaid = v.prepaidCents ?? 0;
  const net = (v.amountCents ?? 0) - prepaid;
  if (limit > 0 && net >= (v.debtAckCents ?? 0) + limit) out.push({ kind: 'amount', short: '挂账多', text: `挂账 ${formatYuan(net)}（不含门票${prepaid > 0 ? '，已减预付' : ''}）` });
  return [...out, ...incidents];
}

/** 账单详情里登记过的异常 → 没处理完的上报、未结离店 */
export const pendingIncidentsOf = (list: readonly VisitIncident[]): PendingIncident[] =>
  list.flatMap((i) =>
    (i.kind === 'report' || i.kind === 'unsettled') && !i.resolved ? [{ id: i.id, kind: i.kind, note: i.note, amountCents: i.amountCents, byName: i.createdByName, at: i.createdAt }] : [],
  );

/** 收银台账单上的待处理（GP8）：和「客人待处理」清单同一套算法 */
export const billReasons = (v: VisitDetail, now: number, rules: Pick<GuestRules, 'risk'>): PendingReason[] =>
  pendingReasons(
    {
      checkedInAt: v.checkedInAt,
      leftEarly: v.status !== 'open' || isPlaceholderTag(v.tag.code),
      overtimeDismissedHours: v.overtimeDismissedHours,
      amountCents: v.bill.amountCents,
      prepaidCents: (v.deposits ?? []).reduce((sum, d) => sum + (d.status === 'held' ? d.amount : 0), 0),
      debtAckCents: v.debtAckCents,
      pendingIncidents: pendingIncidentsOf(v.incidents),
    },
    now,
    rules,
  );

/** 已经离店、但上报或未结离店还没人处理的一位 */
export interface PendingLeft {
  visitId: number;
  tagCode: string;
  guest: string;
  checkedInAt: string;
  closedAt: string;
  incidents: PendingIncident[];
}

export interface PendingGuest<T = unknown> {
  visitId: number;
  tagCode: string;
  guest: string;
  checkedInAt: string;
  /** 已经离店的：什么时候走的；在店为 null */
  leftAt: string | null;
  reasons: PendingReason[];
  /** 在店的那张牌；已经离店的为 null */
  tag: T | null;
}

type TagLike = { code: string; visit: (PendingInput & { id: number; memberName: string | null; guestLabel: string }) | null };

/** 一张在店手牌上的那位客人此刻要处理的几样 */
export const tagReasons = (tag: Pick<TagLike, 'code' | 'visit'>, now: number, rules: Pick<GuestRules, 'risk'>): PendingReason[] =>
  tag.visit ? pendingReasons({ ...tag.visit, leftEarly: isPlaceholderTag(tag.code) }, now, rules) : [];

/** 全店的客人待处理，一位只算一次：上报、未结离店在前，其余先看有几样、再按在店时间长的在前 */
export function pendingGuests<T extends TagLike>(tags: readonly T[], left: readonly PendingLeft[], now: number, rules: Pick<GuestRules, 'risk'>): PendingGuest<T>[] {
  const rank = (g: PendingGuest) => (g.reasons.some((r) => r.kind === 'report' || r.kind === 'unsettled') ? 0 : g.reasons.length > 1 ? 1 : 2);
  const inStore = tags.flatMap((tag): PendingGuest<T>[] => {
    const v = tag.visit;
    const reasons = tagReasons(tag, now, rules);
    return v && reasons.length ? [{ visitId: v.id, tagCode: tag.code, guest: v.memberName ?? (v.guestLabel || '散客'), checkedInAt: v.checkedInAt, leftAt: null, reasons, tag }] : [];
  });
  const gone = left.map(
    (v): PendingGuest<T> => ({ visitId: v.visitId, tagCode: v.tagCode, guest: v.guest, checkedInAt: v.checkedInAt, leftAt: v.closedAt, reasons: v.incidents.map(incidentReason), tag: null }),
  );
  return [...inStore, ...gone].sort((a, b) => rank(a) - rank(b) || Date.parse(a.checkedInAt) - Date.parse(b.checkedInAt) || a.tagCode.localeCompare(b.tagCode));
}

/** 点「已处理」时页面上看到的是哪几样：和服务端此刻的对不上（刚多了一条）就拒绝，免得把没看到的一起消掉 */
export interface PendingSeen {
  hours: number | null;
  amount: boolean;
  incidentIds: number[];
}
export const seenOf = (reasons: readonly PendingReason[]): PendingSeen => ({
  hours: reasons.find((r) => r.kind === 'overstay')?.hours ?? null,
  amount: reasons.some((r) => r.kind === 'amount'),
  incidentIds: reasons.flatMap((r) => (r.incidentId === undefined ? [] : [r.incidentId])),
});
/** 服务端此刻有、页面上没看到的几样 */
export const unseenReasons = (reasons: readonly PendingReason[], seen: PendingSeen): PendingReason[] =>
  reasons.filter((r) => (r.kind === 'overstay' ? r.hours !== seen.hours : r.kind === 'amount' ? !seen.amount : !seen.incidentIds.includes(r.incidentId!)));

/** 「已处理」页签的一行（客人） */
export interface GuestHandledRow {
  key: string;
  tagCode: string;
  guest: string;
  /** 当时为什么提醒 */
  reasons: string[];
  /** 怎么处理的 */
  note: string;
  byName: string;
  at: string;
  /** 结账收齐了钱自动消掉的 */
  auto: boolean;
}

/** 「已处理」页签的一行（手牌）：找回、解锁 */
export interface TagHandledRow {
  id: number;
  tagCode: string;
  /** 找回（挂失、未交回的）还是解锁 */
  recovered: boolean;
  /** 当时为什么锁着；以前没记的为 null */
  lockReason: string | null;
  /** 找回、解锁的原因；以前没写的为 null */
  reason: string | null;
  byName: string;
  at: string;
}

/** 钱收齐了自动消掉的那一句 */
export const AUTO_SETTLED_NOTE = '钱收齐了，自动消掉';
