// 排房、下单、提醒、清扫记录（房态功能优化需求 9，店主 2026-12-11；设计见 docs/CRM_ROOM_FLOW.md 第 36 节）：
// 按日期范围、房间、手牌、操作人查，列出内容、时间、操作人与结果，能看详情、导出。
// 基于已有的留痕，不另记一份：排房、下单记录读房态中心的房间事件（space_room_events，只追加），提醒、清扫记录读各自的表。
//   · 排房记录：登记（含自动排房、VIP 队列）、换房、退房（含下钟后自动转待清）、并房、拆并、撤房、补排技师、改安排；
//   · 下单记录：登记的项目、加钟、加项目、零售 / 杂项、补单、房费、排队的钟、提成人 / 扩钟人；再加收银台对这几位客人账单的
//     拆项、退项、转项、改价、打折、赠送、恢复原价（读收银台原来的审计 audit_logs，只列登记过房间的来访）；
//   · 提醒记录：按提醒时刻，全部状态（未到点 / 待处理 / 已完成 / 已取消）；
//   · 清扫记录：按分配时刻，一键分配与手动指派，做到哪一步（清扫中 / 已完成 / 已改派 / 没打扫就结束）。
// 只读。日期是门店时区的自然日，一次最多 31 天、1000 行。
// 店主 2026-12-13（docs/CRM_ROOM_FLOW.md 第 48 节）：带上 space（空间编号）只查这一间房——房态页选中房间点「房态记录」用；
//   按编号比，不按房号「包含」（查 S50 不会带出 S501）；只看一间房时 kind=all 四类合在一起按时间倒排，每行带类别。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { zonedText, type Instant } from '@shared/business-date';
import { formatYuan } from '@shared/money';
import { isRoomStatusOnly, ROOM_EVENT_LABELS, type RoomEventKind } from '@shared/room-center';
import {
  CLEAN_MODE_LABELS,
  cleanTaskStatusText,
  type CleanDuty,
  MAX_RECORD_DAYS,
  MAX_RECORD_ROWS,
  REMINDER_STATUS_LABELS,
  ROOM_RECORD_ALL,
  ROOM_RECORD_KIND_LABELS,
  ROOM_RECORD_KINDS,
  ROOM_RECORD_SHORT_LABELS,
  recordMatches,
  type CleanTaskStatus,
  type RoomRecordCycleRole,
  type RoomRecordKind,
  type RoomRecordRow,
  type RoomRecordsResult,
} from '@shared/room-center-1211';
import { can } from '@shared/permissions';
import { ROOM_TIMELINE_LABELS } from '@shared/rooms';
import { durationText } from '@shared/usages';
import type { Db } from '../db';
import { csvReply, toCsv } from '../lib/csv';
import type { Deps } from '../lib/context';
import { forbidden, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { dateSchema, parse } from '../lib/validate';
import { eventText } from './room-center';
import { remindersBetween } from './room-reminders';
import { roomTimeline } from './rooms-808';
import { roomDocumentVisitSql } from './usage-payer';

export const RecordsQuery = z
  .object({
    kind: z.enum([...ROOM_RECORD_KINDS, ROOM_RECORD_ALL], '请选查哪一种记录'),
    from: dateSchema('开始日期'),
    to: dateSchema('结束日期'),
    room: z.string().trim().max(16).default(''),
    tag: z.string().trim().max(16).default(''),
    operator: z.string().trim().max(32).default(''),
    /** 只看这一间房（空间编号） */
    space: z.coerce.number('房间编号不正确').int('房间编号不正确').positive('房间编号不正确').optional(),
    /** 只看这一间客房（客房编号，合并原「客房详情」进统一的「房态记录」） */
    hotelRoomId: z.coerce.number('客房编号不正确').int('客房编号不正确').positive('客房编号不正确').optional(),
  })
  .refine((q) => q.kind !== ROOM_RECORD_ALL || q.space !== undefined || q.hotelRoomId !== undefined, {
    path: ['kind'],
    message: '四类合在一起只能看一间房：全店请分开查排房、下单、提醒、清扫',
  });

const ARRANGE_KINDS: readonly RoomEventKind[] = ['register', 'move_out', 'move_in', 'checkout', 'merge', 'unmerge', 'revoke', 'assign', 'amend', 'wormhole_in', 'wormhole_out'];
// 开始计费、撤销计费（第 3 批 3b，FJ41）进下单这一类，与房费在一起
const ORDER_KINDS: readonly RoomEventKind[] = ['register', 'extend', 'add_item', 'goods', 'backfill', 'room_fee', 'queue', 'credit'];
// 房态变更与核对（标待清、清洁完成、查房完成、维修、恢复、占用、取消占用、到房核对）补齐进「房态与清扫」
const STATE_KINDS: readonly RoomEventKind[] = ['dirty', 'cleaned', 'inspected', 'maintenance', 'restore', 'block', 'unblock', 'tag_check'];

/** 详情里一项一项列的（房间事件 detail 里认得的几样；别的不列，内容一句已经说清楚） */
const DETAIL_LABELS: Record<string, string> = {
  item: '项目',
  tier: '档次',
  clocks: '钟数',
  technician: '技师',
  seller: '出单员',
  amount: '金额',
  roomFee: '房费',
  unpaid: '未结金额',
  note: '备注',
  reason: '原因',
  to: '换到',
  from: '原来',
  into: '并入',
  sessionNo: '钟单',
  bookingNo: '预约单',
  slipNo: '单号',
  commission: '提成人',
  extender: '扩钟人',
  person: '记成',
  kindLabel: '标记',
  price: '价格',
  minutes: '用了（分钟）',
  plan: '怎么收',
};
const MONEY_KEYS = new Set(['amount', 'roomFee', 'unpaid']);

/** 起止日期（门店时区的自然日，含两头）→ 时刻 */
function rangeOf(from: string, to: string): { fromAt: string; toAt: string } {
  if (from > to) throw unprocessable('RANGE_REVERSED', '开始日期不能晚于结束日期');
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
  if (days > MAX_RECORD_DAYS) throw unprocessable('RANGE_TOO_LONG', `一次最多查 ${MAX_RECORD_DAYS} 天`);
  return { fromAt: from, toAt: to };
}

const tagsOf = (d: Record<string, unknown>): string[] =>
  [...(typeof d.tag === 'string' ? [d.tag] : []), ...(Array.isArray(d.tags) ? d.tags.filter((t): t is string => typeof t === 'string') : [])].filter(Boolean);

function eventAction(kind: RoomEventKind, d: Record<string, unknown>): string {
  const label = ROOM_EVENT_LABELS[kind];
  if (kind === 'register' && d.autoRoom) return `${label}（自动排房）`;
  if (kind === 'checkout' && d.auto === true) return '下钟后自动转待清';
  if (kind === 'checkout' && d.auto) return `${label}（自动）`;
  return label;
}

/** 查哪一段、哪一间：space 为 null 是全店 */
interface Range {
  from: string;
  to: string;
  tz: string;
  space: number | null;
  limit: number;
}

function eventCycleRole(kind: RoomEventKind, d: Record<string, unknown>): RoomRecordCycleRole {
  switch (kind) {
    case 'register':
      return d.join ? 'join' : 'open';
    case 'wormhole_in':
    case 'move_in':
      return 'open';
    case 'checkout':
    case 'wormhole_out':
    case 'move_out':
      return 'close';
    case 'revoke':
      return 'revoke';
    case 'dirty':
    case 'clean_assign':
      return 'clean';
    case 'cleaned':
      return d.inspect ? 'clean' : 'clean_done';
    case 'inspected':
      return 'clean_done';
    case 'maintenance':
    case 'restore':
    case 'block':
    case 'unblock':
      return 'standalone';
    default:
      return 'mid';
  }
}

async function eventRows(db: Db, as: RoomRecordKind, kinds: readonly RoomEventKind[], { from, to, tz, space, limit }: Range): Promise<RoomRecordRow[]> {
  const events = await db<{ id: number; kind: RoomEventKind; detail: Record<string, unknown> | null; createdAt: Date; room: string; operator: string; username: string }[]>`
    SELECT e.id, e.kind, e.detail, e.created_at, coalesce(sp.bed_no, sp.code) AS room, st.display_name AS operator, st.username
    FROM space_room_events e JOIN spaces sp ON sp.id = e.space_id JOIN staff st ON st.id = e.staff_id
    WHERE e.store_id = ${currentStoreId()} AND e.kind IN ${db(kinds as RoomEventKind[])}
      AND e.created_at >= (${from}::date)::timestamp AT TIME ZONE ${tz} AND e.created_at < ((${to}::date) + 1)::timestamp AT TIME ZONE ${tz}
      AND (${space}::bigint IS NULL OR e.space_id = ${space}::bigint)
    ORDER BY e.created_at DESC, e.id DESC LIMIT ${limit}`;
  return events.map((e) => {
    const d = e.detail ?? {};
    const detail = Object.entries(DETAIL_LABELS).flatMap(([k, label]) => {
      const v = d[k];
      if (typeof v === 'number' && v !== 0) return [{ label, value: MONEY_KEYS.has(k) ? formatYuan(v) : String(v) }];
      if (typeof v === 'string' && v) return [{ label, value: v }];
      return [];
    });
    if (d.vip) detail.push({ label: 'VIP 队列', value: typeof d.vipLevel === 'number' && d.vipLevel > 0 ? `是（L${d.vipLevel}）` : '是' });
    if (d.autoRoom) detail.push({ label: '排房方式', value: '自动排房（系统推荐的房间）' });
    return {
      // 登记既是排房也是下单：单房合在一起时后面按事件号去重，单独切页签仍各自保留
      key: `e${e.id}${as === 'order' ? 'o' : ''}`,
      kind: as,
      at: new Date(e.createdAt).toISOString(),
      action: eventAction(e.kind, d),
      room: e.room,
      tags: tagsOf(d),
      operator: e.operator,
      text: eventText(e.kind, d, tz),
      result: e.kind === 'checkout' && d.auto ? '已自动处理' : '成功',
      detail,
      cycleRole: eventCycleRole(e.kind, d),
    };
  });
}

/** 收银台对房里客人账单的调整（需求 5、9：拆、退、转、改价、打折、赠送）：读收银台原来的审计，只列登记过房间的来访 */
const LINE_OP_ACTIONS = ['frontdesk_void', 'frontdesk_move', 'frontdesk_line_split', 'frontdesk_line_discount', 'frontdesk_line_discount_revoke'] as const;
type LineOpAction = (typeof LINE_OP_ACTIONS)[number];

const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const money = (v: unknown) => (typeof v === 'number' ? formatYuan(v) : str(v));

/** 一条调整的动作名与一句话 */
export function lineOpText(action: LineOpAction, d: Record<string, unknown>): { action: string; text: string } {
  const name = str(d.name);
  if (action === 'frontdesk_void') return { action: '退项', text: `退项「${name}」×${str(d.quantity) || 1}，${money(d.amount)}${d.addonOf ? '（随主菜一起退）' : ''}` };
  if (action === 'frontdesk_move') {
    const lines = Array.isArray(d.lines) ? d.lines.map(str).join('、') : '';
    return { action: '转项', text: `转项 ${lines}：手牌 ${str(d.from)} → ${str(d.to)}${typeof d.total === 'number' ? `，${formatYuan(d.total)}` : ''}` };
  }
  if (action === 'frontdesk_line_split') {
    const parts = Array.isArray(d.parts) ? d.parts.map(str).join(' + ') : '';
    return { action: '拆项', text: `拆项「${name}」${str(d.from)} 份拆成 ${parts}` };
  }
  if (action === 'frontdesk_line_discount_revoke') return { action: '恢复原价', text: `「${name}」恢复原价` };
  const final = typeof d.finalAmount === 'number' ? d.finalAmount : null;
  const kind = final === 0 ? '赠送' : d.rateText ? '打折' : '改价';
  return {
    action: kind,
    text: kind === '赠送' ? `赠送「${name}」（原价 ${money(d.listAmount)}）` : `「${name}」${kind === '打折' ? str(d.rateText) : '改价'}：${money(d.listAmount)} → ${money(final)}`,
  };
}

async function lineOpRows(db: Db, { from, to, space, limit }: Range): Promise<RoomRecordRow[]> {
  // 记在哪间房：调整那一刻客人登记着的那一间（reg）；只看一间房时按这一间的空间编号比
  const rows = await db<{ id: number; action: LineOpAction; detail: Record<string, unknown> | null; createdAt: Date; operator: string | null; tag: string; room: string | null }[]>`
    SELECT a.id, a.action, a.detail, a.created_at, st.display_name AS operator, t.code AS tag, reg.room
    FROM audit_logs a
    JOIN visits v ON v.id::text = a.target_id
    JOIN hand_tags t ON t.id = v.tag_id
    LEFT JOIN staff st ON st.id = a.staff_id
    LEFT JOIN LATERAL (
      SELECT coalesce(sp.bed_no, sp.code) AS room, r.space_id FROM room_registrations r JOIN spaces sp ON sp.id = r.space_id
      WHERE r.visit_id = v.id ORDER BY (r.opened_at <= a.created_at) DESC, r.opened_at DESC, r.id DESC LIMIT 1
    ) reg ON true
    WHERE a.store_id = ${currentStoreId()} AND a.target_type = 'visit' AND a.action IN ${db(LINE_OP_ACTIONS as unknown as string[])}
      AND a.business_date BETWEEN ${from}::date AND ${to}::date
      AND EXISTS (SELECT 1 FROM room_registrations r WHERE r.visit_id = v.id)
      AND (${space}::bigint IS NULL OR reg.space_id = ${space}::bigint)
    ORDER BY a.created_at DESC, a.id DESC LIMIT ${limit}`;
  return rows.map((a) => {
    const d = a.detail ?? {};
    const { action, text } = lineOpText(a.action, d);
    const reason = str(d.reason);
    const approver = str(d.approverName);
    return {
      key: `a${a.id}`,
      kind: 'order' as const,
      at: new Date(a.createdAt).toISOString(),
      action,
      room: a.room ?? '',
      tags: [...new Set([a.tag, ...(a.action === 'frontdesk_move' ? [str(d.to)] : [])].filter(Boolean))],
      operator: a.operator ?? '系统',
      text,
      result: '成功',
      detail: [...(reason ? [{ label: '原因', value: reason }] : []), ...(approver ? [{ label: '授权', value: approver }] : [])],
    };
  });
}

async function remindRows(db: Db, { from, to, tz, space, limit }: Range): Promise<RoomRecordRow[]> {
  const [range] = await db<{ fromAt: Date; toAt: Date }[]>`
    SELECT (${from}::date)::timestamp AT TIME ZONE ${tz} AS from_at, ((${to}::date) + 1)::timestamp AT TIME ZONE ${tz} AS to_at`;
  const list = (await remindersBetween(db, range!.fromAt, range!.toAt, limit)).filter((r) => space === null || r.spaceId === space);
  const hm = (at: Instant) => zonedText(at, tz, 'M/D HH:mm');
  return list.map((r) => ({
    key: `r${r.id}`,
    kind: 'remind' as const,
    at: r.remindAt,
    action: r.content,
    room: r.room,
    tags: [r.tagCode],
    operator: r.createdByName,
    text: `${hm(r.remindAt)} 提醒 ${r.room} 手牌 ${r.tagCode}：${r.content}`,
    result: REMINDER_STATUS_LABELS[r.status],
    detail: [
      { label: '设提醒的人', value: `${r.createdByName}（${hm(r.createdAt)}）` },
      ...(r.notifiedAt ? [{ label: '到点推送', value: hm(r.notifiedAt) }] : []),
      ...(r.endedAt ? [{ label: r.status === 'done' ? '处理人' : '取消人', value: `${r.endedByName ?? ''}（${hm(r.endedAt)}）` }] : []),
      ...(r.endNote ? [{ label: '说明', value: r.endNote }] : []),
    ],
  }));
}

async function cleanRows(db: Db, { from, to, tz, space, limit }: Range): Promise<RoomRecordRow[]> {
  const rows = await db<
    {
      id: number;
      room: string;
      mode: 'auto' | 'manual';
      kind: CleanDuty;
      status: CleanTaskStatus;
      assignedAt: Date;
      dirtySince: Date;
      endedAt: Date | null;
      assignee: string;
      assignedBy: string;
      endedBy: string | null;
    }[]
  >`
    SELECT t.id, coalesce(sp.bed_no, sp.code) AS room, t.mode, t.kind, t.status, t.assigned_at, t.dirty_since, t.ended_at,
           a.display_name AS assignee, b.display_name AS assigned_by, e.display_name AS ended_by
    FROM room_clean_tasks t JOIN spaces sp ON sp.id = t.space_id JOIN staff a ON a.id = t.assignee_id JOIN staff b ON b.id = t.assigned_by LEFT JOIN staff e ON e.id = t.ended_by
    WHERE t.store_id = ${currentStoreId()}
      AND t.assigned_at >= (${from}::date)::timestamp AT TIME ZONE ${tz} AND t.assigned_at < ((${to}::date) + 1)::timestamp AT TIME ZONE ${tz}
      AND (${space}::bigint IS NULL OR t.space_id = ${space}::bigint)
    ORDER BY t.assigned_at DESC, t.id DESC LIMIT ${limit}`;
  const hm = (at: Instant) => zonedText(at, tz, 'M/D HH:mm');
  return rows.map((t) => {
    const minutes = t.endedAt && t.status === 'done' ? Math.max(0, Math.round((new Date(t.endedAt).getTime() - new Date(t.assignedAt).getTime()) / 60_000)) : null;
    return {
      key: `c${t.id}`,
      kind: 'clean' as const,
      at: new Date(t.assignedAt).toISOString(),
      // 店主 2026-12-14：打扫（清房员）与查房（查房员）两种指派都列在这里，写清是哪一种
      action: `${CLEAN_MODE_LABELS[t.mode]} · ${t.kind === 'inspect' ? '查房' : '打扫'}`,
      room: t.room,
      tags: [],
      operator: t.assignedBy,
      text:
        t.kind === 'inspect'
          ? `${t.room} 交给 ${t.assignee} 查房${minutes !== null ? `，${minutes} 分钟查完` : ''}`
          : `${t.room} 交给 ${t.assignee} 打扫${minutes !== null ? `，${minutes} 分钟扫完` : ''}`,
      result: cleanTaskStatusText(t.status, t.kind),
      detail: [
        { label: t.kind === 'inspect' ? '查房员' : '清房员', value: t.assignee },
        { label: t.kind === 'inspect' ? '待查起' : '待清起', value: hm(t.dirtySince) },
        ...(t.endedAt ? [{ label: '结束', value: `${hm(t.endedAt)}${t.endedBy ? `（${t.endedBy}）` : ''}` }] : []),
      ],
      cycleRole: 'clean' as const,
    };
  });
}

/** 单间/单台视图补齐原「房间历史」里的钟单流转（钟房直派、稍后上钟、下钟、退钟、取消派钟）与开单计时（开单、结束使用、撤单） */
async function spaceSessionAndUsageRows(db: Db, { from, to, tz, space, limit }: Range): Promise<RoomRecordRow[]> {
  if (space === null) return [];
  const [sp] = await db<{ room: string }[]>`SELECT coalesce(bed_no, code) AS room FROM spaces WHERE id = ${space} AND store_id = ${currentStoreId()}`;
  const room = sp?.room ?? '';
  const [range] = await db<{ fromAt: string | Date; toAt: string | Date }[]>`
    SELECT (${from}::date)::timestamp AT TIME ZONE ${tz} AS from_at, ((${to}::date) + 1)::timestamp AT TIME ZONE ${tz} AS to_at`;
  const fromAt = new Date(range!.fromAt);
  const toAt = new Date(range!.toAt);
  const fromMs = fromAt.getTime();
  const toMs = toAt.getTime();
  const inRange = (iso: string | Date) => {
    const t = new Date(iso).getTime();
    return t >= fromMs && t < toMs;
  };
  const out: RoomRecordRow[] = [];

  const sessions = await db<
    {
      id: number;
      sessionNo: string;
      status: string;
      createdAt: string;
      startedAt: string | null;
      endedAt: string | null;
      voidReason: string | null;
      tagCode: string;
      techNo: string;
      techName: string;
      itemName: string;
      clocks: number;
      registered: boolean;
      createdBy: string;
      startedBy: string | null;
      endedBy: string | null;
    }[]
  >`
    SELECT s.id, s.session_no, s.status, s.created_at, s.started_at, s.ended_at, s.void_reason, h.code AS tag_code, t.tech_no, t.name AS tech_name, i.name AS item_name, s.clocks,
           EXISTS (SELECT 1 FROM room_registrations r WHERE r.session_id = s.id) AS registered,
           cb.display_name AS created_by, sb.display_name AS started_by, eb.display_name AS ended_by
    FROM technician_sessions s JOIN visits v ON v.id = s.visit_id JOIN hand_tags h ON h.id = v.tag_id JOIN technicians t ON t.id = s.technician_id
    JOIN service_items i ON i.id = s.item_id JOIN staff cb ON cb.id = s.created_by LEFT JOIN staff sb ON sb.id = s.started_by LEFT JOIN staff eb ON eb.id = s.ended_by
    WHERE s.space_id = ${space} AND s.store_id = ${currentStoreId()}
      AND (
        (s.created_at >= ${fromAt} AND s.created_at < ${toAt})
        OR (s.started_at >= ${fromAt} AND s.started_at < ${toAt})
        OR (s.ended_at >= ${fromAt} AND s.ended_at < ${toAt})
      )
    ORDER BY s.id DESC LIMIT ${limit}`;

  for (const s of sessions) {
    const what = `${s.sessionNo} · 手牌 ${s.tagCode} · ${s.itemName} × ${s.clocks} · ${s.techNo} 号 ${s.techName}`;
    const baseDetail = [
      { label: '钟单', value: s.sessionNo },
      { label: '项目', value: `${s.itemName} × ${s.clocks}` },
      { label: '技师', value: `${s.techNo} 号 ${s.techName}` },
    ];
    if (!s.registered && inRange(s.createdAt)) {
      out.push({
        key: `sd${s.id}`,
        kind: 'arrange',
        at: new Date(s.createdAt).toISOString(),
        action: '派钟',
        room,
        tags: [s.tagCode],
        operator: s.createdBy,
        text: `${what}（钟房派进这间房）`,
        result: '成功',
        detail: baseDetail,
        cycleRole: 'open',
      });
    }
    const startedLater = s.startedAt !== null && new Date(s.startedAt).getTime() > new Date(s.createdAt).getTime();
    if (s.startedAt && (!s.registered || startedLater) && inRange(s.startedAt)) {
      out.push({
        key: `ss${s.id}`,
        kind: 'order',
        at: new Date(s.startedAt).toISOString(),
        action: '上钟',
        room,
        tags: [s.tagCode],
        operator: s.startedBy ?? `${s.techNo} 号 ${s.techName}`,
        text: what,
        result: '服务中',
        detail: baseDetail,
        cycleRole: 'mid',
      });
    }
    if (s.endedAt && inRange(s.endedAt)) {
      const label = s.status === 'done' ? '下钟' : s.status === 'rejected' ? '退钟' : '取消派钟';
      const minutes = s.startedAt ? Math.max(0, Math.round((new Date(s.endedAt).getTime() - new Date(s.startedAt).getTime()) / 60_000)) : 0;
      const tail = s.status === 'done' ? `，实际 ${durationText(minutes)}` : s.voidReason ? `：${s.voidReason}` : '';
      out.push({
        key: `se${s.id}`,
        kind: 'order',
        at: new Date(s.endedAt).toISOString(),
        action: label,
        room,
        tags: [s.tagCode],
        operator: s.endedBy ?? `${s.techNo} 号 ${s.techName}`,
        text: `${what}${tail}`,
        result: label,
        detail: [...baseDetail, ...(s.voidReason ? [{ label: '原因', value: s.voidReason }] : [])],
        cycleRole: 'mid',
      });
    }
  }

  const usages = await db<
    {
      id: number;
      usageNo: string;
      tagCode: string;
      openingTag: string;
      guests: number;
      status: string;
      openedAt: string;
      closedAt: string | null;
      closeKind: string | null;
      closeReason: string | null;
      openedBy: string;
      closedBy: string | null;
    }[]
  >`
    SELECT u.id, u.usage_no, h.code AS tag_code, original.code AS opening_tag, u.guests, u.status, u.opened_at, u.closed_at, u.close_kind, u.close_reason, so.display_name AS opened_by, sc.display_name AS closed_by
    FROM space_usages u JOIN visits v ON v.id = ${roomDocumentVisitSql(db)} JOIN hand_tags h ON h.id = v.tag_id
    JOIN visits opener ON opener.id = u.visit_id JOIN hand_tags original ON original.id = opener.tag_id
    JOIN staff so ON so.id = u.opened_by LEFT JOIN staff sc ON sc.id = u.closed_by
    WHERE u.space_id = ${space} AND u.store_id = ${currentStoreId()}
      AND ((u.opened_at >= ${fromAt} AND u.opened_at < ${toAt}) OR (u.closed_at >= ${fromAt} AND u.closed_at < ${toAt}))
    ORDER BY u.id DESC LIMIT ${limit}`;
  const CLOSE_LABEL: Record<string, string> = { end: '结束使用', checkout: '结账时结束', visit_cancel: '撤销来访时结束', cancel: '撤单' };
  for (const u of usages) {
    const tags = [...new Set([u.tagCode, u.openingTag].filter(Boolean))];
    const tagText = u.openingTag === u.tagCode ? `手牌 ${u.tagCode}` : `开单手牌 ${u.openingTag} · 主手牌 ${u.tagCode}`;
    const what = `${u.usageNo} · ${tagText} · ${u.guests} 人`;
    if (inRange(u.openedAt)) {
      out.push({
        key: `uo${u.id}`,
        kind: 'arrange',
        at: new Date(u.openedAt).toISOString(),
        action: '开单',
        room,
        tags,
        operator: u.openedBy,
        text: what,
        result: '成功',
        detail: [
          { label: '使用单', value: u.usageNo },
          { label: '人数', value: `${u.guests} 人` },
        ],
        cycleRole: 'open',
      });
    }
    if (u.closedAt && inRange(u.closedAt)) {
      const minutes = Math.max(0, Math.floor((new Date(u.closedAt).getTime() - new Date(u.openedAt).getTime()) / 60_000));
      const label = CLOSE_LABEL[u.closeKind ?? 'end'] ?? '结束使用';
      out.push({
        key: `uc${u.id}`,
        kind: 'arrange',
        at: new Date(u.closedAt).toISOString(),
        action: label,
        room,
        tags,
        operator: u.closedBy ?? '系统',
        text: `${what}${u.status === 'cancelled' ? `：${u.closeReason ?? ''}` : `，用了 ${durationText(minutes)}`}`,
        result: u.status === 'cancelled' ? '已撤单' : '已结束',
        detail: [{ label: '使用单', value: u.usageNo }, ...(u.closeReason ? [{ label: '原因', value: u.closeReason }] : [{ label: '用了（分钟）', value: String(minutes) }])],
        cycleRole: u.status === 'cancelled' ? 'revoke' : 'close',
      });
    }
  }
  return out;
}

/** 客房时间线并入统一「房态记录」（原「客房详情」与「房态记录」合二为一） */
async function hotelTimelineRows(deps: Deps, hotelRoomId: number, from: string, to: string): Promise<RoomRecordRow[]> {
  const tl = await roomTimeline(deps, hotelRoomId, { from, to });
  return tl.entries.map((e) => {
    const kind: RoomRecordKind = e.kind === 'stay' ? 'arrange' : e.kind === 'housekeeping' ? 'clean' : 'order';
    const cycleRole: RoomRecordCycleRole =
      e.kind === 'stay'
        ? e.title.includes('退房') || e.title.includes('换出')
          ? 'close'
          : e.title.includes('撤销')
            ? 'revoke'
            : 'open'
        : e.kind === 'housekeeping'
          ? e.title.includes('→ 已打扫') || e.title.includes('→ 干净')
            ? 'clean_done'
            : e.title.includes('维修')
              ? 'standalone'
              : 'clean'
          : 'mid';
    const tagMatch = /手牌\s+([A-Z0-9-]+)/i.exec(e.detail);
    return {
      key: `ht-${e.key}`,
      kind,
      at: new Date(e.at).toISOString(),
      action: e.title,
      room: tl.room.roomNo,
      tags: tagMatch ? [tagMatch[1]!] : [],
      operator: e.staffName,
      text: [e.detail, e.amount !== null ? formatYuan(e.amount) : '', e.status ?? ''].filter(Boolean).join(' · ') || e.title,
      result: e.status ?? '成功',
      detail: [
        { label: '类别', value: ROOM_TIMELINE_LABELS[e.kind] },
        ...(e.ref ? [{ label: '单号', value: e.ref }] : []),
        ...(e.amount !== null ? [{ label: '金额', value: formatYuan(e.amount) }] : []),
        ...(e.status ? [{ label: '状态', value: e.status }] : []),
      ],
      cycleRole,
    };
  });
}

/** 新的在上；同一时刻的按 key 排，顺序固定 */
const newestFirst = (rows: RoomRecordRow[]) => rows.sort((x, y) => new Date(y.at).getTime() - new Date(x.at).getTime() || y.key.localeCompare(x.key));

/** 一类记录 */
function kindRows(db: Db, kind: RoomRecordKind, range: Range): Promise<RoomRecordRow[]> {
  if (kind === 'arrange') return eventRows(db, 'arrange', ARRANGE_KINDS, range);
  if (kind === 'order') return Promise.all([eventRows(db, 'order', ORDER_KINDS, range), lineOpRows(db, range)]).then(([a, b]) => newestFirst([...a, ...b]).slice(0, range.limit));
  if (kind === 'remind') return remindRows(db, range);
  return Promise.all([cleanRows(db, range), eventRows(db, 'clean', STATE_KINDS, range)]).then(([a, b]) => newestFirst([...a, ...b]).slice(0, range.limit));
}

/** 单房「全部」去重：登记既是排房又是下单，合并展示时只保留排房那一行，避免重复两行 */
function dedupeMixedEvents(rows: RoomRecordRow[]): RoomRecordRow[] {
  const seenEvents = new Set<string>();
  const out: RoomRecordRow[] = [];
  for (const r of rows) {
    const m = /^e(\d+)o?$/.exec(r.key);
    if (m) {
      if (seenEvents.has(m[1]!)) continue;
      seenEvents.add(m[1]!);
    }
    out.push(r);
  }
  return out;
}

/** 查一种记录（先按日期取、再按房间、手牌、操作人筛）；带 space 或 hotelRoomId 只查那一间房，这时 kind=all 四类合在一起 */
export async function roomRecords(db: Db, deps: Deps, raw: unknown): Promise<RoomRecordsResult> {
  const q = parse(RecordsQuery, raw);
  rangeOf(q.from, q.to);
  // 多取一行看有没有超过上限；筛选在取出来以后做，所以多取一些（筛掉的不占名额）
  const take = MAX_RECORD_ROWS * 3 + 1;
  const range: Range = { from: q.from, to: q.to, tz: deps.config.timezone, space: q.space ?? null, limit: take };
  let resolvedHotelRoomId = q.hotelRoomId ?? null;
  if (!resolvedHotelRoomId && range.space !== null) {
    const [hr] = await db<{ id: number }[]>`SELECT id FROM rooms WHERE space_id = ${range.space} AND store_id = ${currentStoreId()} LIMIT 1`;
    if (hr) resolvedHotelRoomId = Number(hr.id);
  }
  const hotelRows = resolvedHotelRoomId ? await hotelTimelineRows(deps, resolvedHotelRoomId, q.from, q.to) : [];
  let all: RoomRecordRow[];
  if (q.kind === ROOM_RECORD_ALL) {
    const [byKind, extra] = await Promise.all([
      range.space !== null ? Promise.all(ROOM_RECORD_KINDS.map((k) => kindRows(db, k, range))) : Promise.resolve([]),
      range.space !== null ? spaceSessionAndUsageRows(db, range) : Promise.resolve([]),
    ]);
    // arrange 在前，确保 register 去重时保留排房类别
    all = newestFirst([...dedupeMixedEvents(byKind.flat()), ...extra, ...hotelRows]);
  } else {
    const [base, extra] = await Promise.all([
      range.space !== null || !resolvedHotelRoomId ? kindRows(db, q.kind, range) : Promise.resolve([]),
      range.space !== null && (q.kind === 'arrange' || q.kind === 'order') ? spaceSessionAndUsageRows(db, range) : Promise.resolve([]),
    ]);
    const filteredExtra = extra.filter((r) => r.kind === q.kind);
    const filteredHotel = hotelRows.filter((r) => r.kind === q.kind);
    all = newestFirst([...base, ...filteredExtra, ...filteredHotel]);
  }
  const rows = all.filter((r) => recordMatches(r, q));
  return { kind: q.kind, space: range.space, from: q.from, to: q.to, rows: rows.slice(0, MAX_RECORD_ROWS), truncated: rows.length > MAX_RECORD_ROWS || all.length >= take };
}

export function recordsCsv(r: RoomRecordsResult, tz: string): string {
  // 四类合在一起导出时多一列「类别」
  const mixed = r.kind === ROOM_RECORD_ALL;
  return toCsv([
    ['时间', ...(mixed ? ['类别'] : []), '动作', '房间', '手牌', '操作人', '内容', '结果', '详情'],
    ...r.rows.map((x) => [
      zonedText(x.at, tz, 'YYYY/M/D HH:mm'),
      ...(mixed ? [ROOM_RECORD_SHORT_LABELS[x.kind]] : []),
      x.action,
      x.room,
      x.tags.join(' '),
      x.operator,
      x.text,
      x.result,
      x.detail.map((d) => `${d.label}：${d.value}`).join('；'),
    ]),
  ]);
}

/** 导出的文件名：只看一间房的带上房号 */
async function exportName(db: Db, r: RoomRecordsResult): Promise<string> {
  const what = r.kind === ROOM_RECORD_ALL ? '房态记录' : ROOM_RECORD_KIND_LABELS[r.kind];
  if (r.space === null) return `${what}-${r.from}至${r.to}.csv`;
  const [sp] = await db<{ room: string }[]>`SELECT coalesce(bed_no, code) AS room FROM spaces WHERE id = ${r.space} AND store_id = ${currentStoreId()}`;
  return `${what}-${sp?.room ?? r.space}-${r.from}至${r.to}.csv`;
}

/** 路由：看得到房态与台位以及所有康美部员工（2027-01-02 店主确认）均可查与导出房态记录 */
export function registerRoomRecordRoutes(app: FastifyInstance, deps: Deps) {
  const recordPerms = ['technician.dispatch', 'room.operate', 'room.housekeep', 'frontdesk.read', 'frontdesk.checkout', 'room.dispatch', 'room.session', 'room.arrange'] as const;
  const read = async (req: { actor: Parameters<typeof can>[0] & { role: string; position?: string | null; duties: readonly string[] } }) => {
    if (isRoomStatusOnly(req.actor) || recordPerms.some((p) => can(req.actor, p))) return;
    throw forbidden('没有查看房态记录的权限');
  };
  app.get('/api/room-center/records/list', { preHandler: read }, async (req) => roomRecords(deps.sql, deps, req.query));
  app.get('/api/room-center/records/export.csv', { preHandler: read }, async (req, reply) => {
    const r = await roomRecords(deps.sql, deps, req.query);
    await auditOp(deps.sql, req, {
      action: 'export',
      targetType: 'room_records',
      detail: { kind: 'room_records', recordKind: r.kind, ...(r.space !== null ? { spaceId: r.space } : {}), from: r.from, to: r.to, rows: r.rows.length },
    });
    return csvReply(reply, await exportName(deps.sql, r), recordsCsv(r, deps.config.timezone));
  });
}
