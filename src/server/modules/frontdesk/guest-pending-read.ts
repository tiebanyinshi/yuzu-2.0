// 客人待处理、手牌待处理的读取（店主 2026-12-27，docs/GUEST_PENDING.md）：手牌板、账单、餐饮点单与康美养生的提醒，和两个「已处理」页签。
// 都是只读、不加锁；写入在 guest-pending.ts（它要读来访详情，来访详情又要读这里，所以读的这一半单放一个文件）。

import { businessDayStart } from '@shared/business-date';
import { BATH_TICKET_HOURS, INCIDENT_KIND_LABELS, type IncidentKind } from '@shared/frontdesk-risk';
import type { GuestHandledRow, PendingIncident, PendingLeft, TagHandledRow } from '@shared/guest-pending';
import { shiftDate } from '@shared/labels';
import { formatYuan } from '@shared/money';
import type { Db } from '../../db';
import { currentStoreId } from '../../lib/store-context';
import { loadSettings } from '../settings';

/** 一次来访（v）押着的押金、预付合计（分） */
export const prepaidSql = (db: Db) => db`(SELECT coalesce(sum(d.amount), 0)::bigint FROM tag_deposits d WHERE d.visit_id = v.id AND d.status = 'held')`;
/** 一次来访（v）最近一次处理「挂账多」时的挂账；没处理过为空 */
export const debtAckSql = (db: Db) => db`(SELECT h.debt_cents FROM visit_handlings h WHERE h.visit_id = v.id AND h.debt_cents IS NOT NULL ORDER BY h.id DESC LIMIT 1)`;

type OpenIncidentRow = {
  id: number;
  visitId: number;
  kind: 'report' | 'unsettled';
  note: string;
  amountCents: number | null;
  byName: string;
  at: string;
  visitOpen: boolean;
  tagCode: string;
  guest: string;
  checkedInAt: string;
  closedAt: string | null;
};

/** 本店没处理完的上报、未结离店：在店的按来访归好（手牌板带上），已经离店的单独一份 */
export async function openIncidents(db: Db): Promise<{ inStore: Map<number, PendingIncident[]>; left: PendingLeft[] }> {
  const rows = await db<OpenIncidentRow[]>`
    SELECT i.id, i.visit_id, i.kind, i.note, i.amount_cents, s.display_name AS by_name, i.created_at AS at, v.status = 'open' AS visit_open,
           t.code AS tag_code, coalesce(m.name, nullif(v.guest_label, ''), '散客') AS guest, v.checked_in_at, v.closed_at
    FROM visit_incidents i JOIN visits v ON v.id = i.visit_id JOIN hand_tags t ON t.id = v.tag_id JOIN staff s ON s.id = i.created_by
    LEFT JOIN members m ON m.id = v.member_id
    WHERE i.store_id = ${currentStoreId()} AND i.kind IN ('report', 'unsettled')
      AND NOT EXISTS (SELECT 1 FROM visit_incident_events e WHERE e.incident_id = i.id AND e.action = 'resolve')
    ORDER BY i.id LIMIT 500`;
  const inStore = new Map<number, PendingIncident[]>();
  const left = new Map<number, PendingLeft>();
  for (const r of rows) {
    const visitId = Number(r.visitId);
    const one: PendingIncident = { id: Number(r.id), kind: r.kind, note: r.note, amountCents: r.amountCents === null ? null : Number(r.amountCents), byName: r.byName, at: r.at };
    if (r.visitOpen) inStore.set(visitId, [...(inStore.get(visitId) ?? []), one]);
    else {
      const v = left.get(visitId) ?? { visitId, tagCode: r.tagCode, guest: r.guest, checkedInAt: r.checkedInAt, closedAt: r.closedAt ?? r.checkedInAt, incidents: [] };
      v.incidents.push(one);
      left.set(visitId, v);
    }
  }
  return { inStore, left: [...left.values()] };
}

/** 挂失、未交回还没找回的几张（「手牌待处理」上的数字，和清单同一个范围） */
export async function tagsToRecoverCount(db: Db): Promise<number> {
  const [row] = await db<{ n: number }[]>`
    SELECT count(*)::int AS n FROM hand_tags WHERE store_id = ${currentStoreId()} AND deleted_at IS NULL AND locked AND lock_kind IS NOT NULL`;
  return row!.n;
}

/** 一次来访的处理记录（操作记录用），与各自一并写上处理结果的那几条异常 */
export async function visitHandlings(db: Db, visitId: number) {
  const rows = await db<{ auto: boolean; reasons: string[]; note: string; incidentIds: (number | string)[]; byName: string; at: string }[]>`
    SELECT h.auto, h.reasons, h.note, h.incident_ids, s.display_name AS by_name, h.created_at AS at
    FROM visit_handlings h JOIN staff s ON s.id = h.created_by WHERE h.visit_id = ${visitId} ORDER BY h.id`;
  return rows.map((r) => ({ ...r, incidentIds: r.incidentIds.map(Number) }));
}

const HANDLED_LIMIT = 500;

/** 一个营业日从哪一刻到哪一刻（门店时区、营业日开始的钟点） */
async function dayRange(db: Db, timezone: string, date: string): Promise<[Date, Date]> {
  const { businessDayStartHour: h } = await loadSettings(db);
  return [businessDayStart(date, timezone, h), businessDayStart(shiftDate(date, 1), timezone, h)];
}

/**
 * 「已处理」页签（客人）：这一天处理过的，新的在前。除了 visit_handlings，还列不经「已处理」消掉的——收银台「取消超时提醒」、
 * 锁牌外出时锁单（visit_overtime_dismissals），和这一版以前在「异常待办」里写的处理结果（visit_incident_events）；同一次处理只列一行
 */
export async function guestHandled(db: Db, timezone: string, date: string): Promise<GuestHandledRow[]> {
  const [from, to] = await dayRange(db, timezone, date);
  const guest = db`t.code AS tag_code, coalesce(m.name, nullif(v.guest_label, ''), '散客') AS guest, s.display_name AS by_name`;
  const handled = await db<{ id: number; tagCode: string; guest: string; byName: string; reasons: string[]; note: string; at: string; auto: boolean }[]>`
    SELECT h.id, ${guest}, h.reasons, h.note, h.created_at AS at, h.auto
    FROM visit_handlings h JOIN visits v ON v.id = h.visit_id JOIN hand_tags t ON t.id = v.tag_id JOIN staff s ON s.id = h.created_by LEFT JOIN members m ON m.id = v.member_id
    WHERE h.store_id = ${currentStoreId()} AND h.business_date = ${date} ORDER BY h.id DESC LIMIT ${HANDLED_LIMIT}`;
  const dismissed = await db<{ id: number; tagCode: string; guest: string; byName: string; hours: number; note: string; at: string }[]>`
    SELECT o.id, ${guest}, o.hours, o.reason AS note, o.created_at AS at
    FROM visit_overtime_dismissals o JOIN visits v ON v.id = o.visit_id JOIN hand_tags t ON t.id = v.tag_id JOIN staff s ON s.id = o.created_by LEFT JOIN members m ON m.id = v.member_id
    WHERE o.store_id = ${currentStoreId()} AND o.business_date = ${date}
      AND NOT EXISTS (SELECT 1 FROM visit_handlings h WHERE h.client_key = o.client_key)
    ORDER BY o.id DESC LIMIT ${HANDLED_LIMIT}`;
  const resolved = await db<
    { id: number; tagCode: string; guest: string; byName: string; kind: IncidentKind; amountCents: number | null; hours: number | null; what: string; note: string; at: string }[]
  >`
    SELECT e.id, ${guest}, i.kind, i.amount_cents, i.overtime_hours AS hours, i.note AS what, e.note, e.created_at AS at
    FROM visit_incident_events e JOIN visit_incidents i ON i.id = e.incident_id JOIN visits v ON v.id = i.visit_id JOIN hand_tags t ON t.id = v.tag_id
    JOIN staff s ON s.id = e.operator_id LEFT JOIN members m ON m.id = v.member_id
    WHERE i.store_id = ${currentStoreId()} AND e.action = 'resolve' AND e.created_at >= ${from} AND e.created_at < ${to}
      AND NOT EXISTS (SELECT 1 FROM visit_overtime_dismissals o WHERE o.incident_id = i.id)
      AND NOT EXISTS (SELECT 1 FROM visit_handlings h WHERE h.visit_id = i.visit_id AND i.id = ANY (h.incident_ids))
    ORDER BY e.id DESC LIMIT ${HANDLED_LIMIT}`;
  const ticket = (hours: number) => `满 ${hours} 小时，第 ${hours / BATH_TICKET_HOURS + 1} 张浴票`;
  return [
    ...handled.map((r): GuestHandledRow => ({ key: `h${r.id}`, tagCode: r.tagCode, guest: r.guest, reasons: r.reasons, note: r.note, byName: r.byName, at: r.at, auto: r.auto })),
    ...dismissed.map((r): GuestHandledRow => ({ key: `o${r.id}`, tagCode: r.tagCode, guest: r.guest, reasons: [ticket(Number(r.hours))], note: r.note, byName: r.byName, at: r.at, auto: false })),
    ...resolved.map((r): GuestHandledRow => {
      const label =
        r.kind === 'overtime' && Number(r.hours) >= BATH_TICKET_HOURS
          ? ticket(Number(r.hours))
          : `${INCIDENT_KIND_LABELS[r.kind]}${r.amountCents === null ? '' : ` ${formatYuan(Number(r.amountCents))}`}`;
      return { key: `e${r.id}`, tagCode: r.tagCode, guest: r.guest, reasons: [r.kind === 'overtime' ? label : `${label}：${r.what}`], note: r.note, byName: r.byName, at: r.at, auto: false };
    }),
  ]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, HANDLED_LIMIT);
}

/** 「已处理」页签（手牌）：这一天找回、解锁的，从操作审计里读（只追加） */
export async function tagHandled(db: Db, timezone: string, date: string): Promise<TagHandledRow[]> {
  const [from, to] = await dayRange(db, timezone, date);
  const rows = await db<{ id: number; tagCode: string | null; recovered: string | null; lockReason: string | null; reason: string | null; byName: string | null; at: string }[]>`
    SELECT a.id, a.detail->>'code' AS tag_code, a.detail->>'recovered' AS recovered, a.detail->>'lockReason' AS lock_reason, a.detail->>'reason' AS reason,
           s.display_name AS by_name, a.created_at AS at
    FROM audit_logs a LEFT JOIN staff s ON s.id = a.staff_id
    WHERE a.store_id = ${currentStoreId()} AND a.action = 'hand_tag_unlocked' AND a.created_at >= ${from} AND a.created_at < ${to}
    ORDER BY a.id DESC LIMIT ${HANDLED_LIMIT}`;
  return rows.map((r) => ({ id: Number(r.id), tagCode: r.tagCode ?? '', recovered: !!r.recovered, lockReason: r.lockReason, reason: r.reason, byName: r.byName ?? '', at: r.at }));
}
