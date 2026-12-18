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
//   按编号比，不按房号「包含」（查 S50 不会带出 S501）；只看一间房时 kind=all 几类合在一起按时间倒排，每行带类别。
// 店主 2026-12-18（docs/ROOM_WAITS.md 第 8 节，PW6、PW8）：加第五类「排队记录」——一位客人排一次一行，按排队的时刻查；
//   经过读 room_wait_events（留房、放回、已通知客人、进房），排队、取消、离店读 room_waits；升级前的排队照 room_waits 原来几列补出留房、进房。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { formatYuan } from '@shared/money';
import { ROOM_EVENT_LABELS, type RoomEventKind } from '@shared/room-center';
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
  type RoomRecordKind,
  type RoomRecordRow,
  type RoomRecordsResult,
} from '@shared/room-center-1211';
import { guardAny } from '../auth/guard';
import type { Db } from '../db';
import { writeAudit } from '../lib/audit';
import { csvReply, toCsv } from '../lib/csv';
import type { Deps } from '../lib/context';
import { unprocessable } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';
import { dateSchema, parse } from '../lib/validate';
import { WAIT_STEP_LABELS, clockText, waitRecordSummary, type WaitRecordStatus, type WaitStep, type WaitStepKind } from '@shared/room-waits';
import { eventText } from './room-center';
import { remindersBetween } from './room-reminders';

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
  })
  .refine((q) => q.kind !== ROOM_RECORD_ALL || q.space !== undefined, { path: ['kind'], message: '几类合在一起只能看一间房：全店请分开查排房、下单、提醒、清扫、排队' });

const ARRANGE_KINDS: readonly RoomEventKind[] = ['register', 'move_out', 'move_in', 'checkout', 'merge', 'unmerge', 'revoke', 'assign', 'amend'];
// 开始计费、撤销计费（第 3 批 3b，FJ41）进下单这一类，与房费在一起
const ORDER_KINDS: readonly RoomEventKind[] = ['register', 'extend', 'add_item', 'goods', 'backfill', 'room_fee', 'queue', 'credit'];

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
      // 登记既是排房也是下单：几类合在一起时两行各有各的 key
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
  const hm = (iso: string) => new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz }).format(new Date(iso));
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
  const hm = (d: Date) => new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz }).format(new Date(d));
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
    };
  });
}

/**
 * 排队记录（PW6）：一位客人排一次一行，按排队的时刻查。只看一间房的，列留过这间、进了这间的排队。
 * 升级前的排队（迁移 1025 以前）没有经过：照 room_waits 的最后一次留房、结束补出留房、进房（PW8）
 */
async function waitRows(db: Db, { from, to, tz, space, limit }: Range): Promise<RoomRecordRow[]> {
  const waits = await db<
    {
      id: number;
      status: WaitRecordStatus;
      tagCode: string;
      itemName: string;
      createdAt: Date;
      createdBy: string;
      heldAt: Date | null;
      heldRoom: string | null;
      endedAt: Date | null;
      endedBy: string | null;
      position: number;
    }[]
  >`
    SELECT w.id, w.status, h.code AS tag_code, i.name AS item_name, w.created_at, cb.display_name AS created_by,
           w.held_at, coalesce(hs.bed_no, hs.code) AS held_room, w.ended_at, eb.display_name AS ended_by,
           1 + (SELECT count(*)::int FROM room_waits o
                WHERE o.store_id = w.store_id AND o.id < w.id AND (o.ended_at IS NULL OR o.ended_at > w.created_at)) AS position
    FROM room_waits w JOIN visits v ON v.id = w.visit_id JOIN hand_tags h ON h.id = v.tag_id JOIN service_items i ON i.id = w.item_id
    JOIN staff cb ON cb.id = w.created_by LEFT JOIN staff eb ON eb.id = w.ended_by LEFT JOIN spaces hs ON hs.id = w.held_space_id
    WHERE w.store_id = ${currentStoreId()}
      AND w.created_at >= (${from}::date)::timestamp AT TIME ZONE ${tz} AND w.created_at < ((${to}::date) + 1)::timestamp AT TIME ZONE ${tz}
      AND (${space}::bigint IS NULL OR w.held_space_id = ${space}::bigint
           OR EXISTS (SELECT 1 FROM room_wait_events e WHERE e.wait_id = w.id AND e.space_id = ${space}::bigint))
    ORDER BY w.created_at DESC, w.id DESC LIMIT ${limit}`;
  if (!waits.length) return [];
  const events = await db<
    { waitId: number; kind: Exclude<WaitStepKind, 'create' | 'cancelled' | 'left'>; createdAt: Date; room: string | null; staff: string | null; detail: Record<string, unknown> }[]
  >`
    SELECT e.wait_id, e.kind, e.created_at, coalesce(sp.bed_no, sp.code) AS room, st.display_name AS staff, e.detail
    FROM room_wait_events e LEFT JOIN spaces sp ON sp.id = e.space_id LEFT JOIN staff st ON st.id = e.staff_id
    WHERE e.wait_id IN ${db(waits.map((w) => w.id))} ORDER BY e.id`;
  const byWait = new Map<number, (typeof events)[number][]>();
  for (const e of events) byWait.set(Number(e.waitId), [...(byWait.get(Number(e.waitId)) ?? []), e]);
  const iso = (d: Date) => new Date(d).toISOString();
  const day = (d: Date) => new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz }).format(new Date(d));
  const now = Date.now();
  return waits.map((w) => {
    const own = byWait.get(Number(w.id)) ?? [];
    const steps: (WaitStep & { note: string })[] = [{ kind: 'create', at: iso(w.createdAt), room: null, staff: w.createdBy, note: `排第 ${w.position} 位` }];
    for (const e of own) {
      const d = e.detail ?? {};
      const note =
        e.kind === 'hold'
          ? [typeof d.where === 'string' && d.where ? `客人在 ${d.where}` : '客人不在房间、床位上', typeof d.notified === 'number' ? `提醒了 ${d.notified} 位员工` : ''].filter(Boolean).join('，')
          : '';
      steps.push({ kind: e.kind, at: iso(e.createdAt), room: e.room, staff: e.staff, note });
    }
    // 升级前的排队：没有经过，按 room_waits 记的最后一次留房、进房补出来
    if (!own.some((e) => e.kind === 'hold') && w.heldAt) steps.push({ kind: 'hold', at: iso(w.heldAt), room: w.heldRoom, staff: null, note: '' });
    if (w.endedAt && w.status !== 'done') steps.push({ kind: w.status === 'cancelled' ? 'cancelled' : 'left', at: iso(w.endedAt), room: null, staff: w.endedBy, note: '' });
    if (w.endedAt && w.status === 'done' && !own.some((e) => e.kind === 'done')) steps.push({ kind: 'done', at: iso(w.endedAt), room: w.heldRoom, staff: w.endedBy, note: '' });
    steps.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
    const sum = waitRecordSummary(
      { tagCode: w.tagCode, itemName: w.itemName, position: w.position, status: w.status, createdAt: iso(w.createdAt), endedAt: w.endedAt ? iso(w.endedAt) : null, steps },
      now,
    );
    return {
      key: `w${w.id}`,
      kind: 'wait' as const,
      at: iso(w.createdAt),
      action: `排队等房 · ${w.itemName}`,
      room: sum.room,
      tags: [w.tagCode],
      operator: w.createdBy,
      text: sum.text,
      result: sum.result,
      detail: [
        // 详情左边一栏窄（88px）：左边写哪一步，时刻写在右边
        ...steps.map((x) => ({
          label: WAIT_STEP_LABELS[x.kind],
          value: [day(new Date(x.at)), x.room, x.staff ?? '系统', x.note].filter(Boolean).join(' · '),
        })),
        { label: '等房', value: `${sum.waitedMinutes} 分钟${steps.some((x) => x.kind === 'hold') ? `（排队到 ${clockText(steps.find((x) => x.kind === 'hold')!.at, tz)} 留到房）` : ''}` },
      ],
    };
  });
}

/** 新的在上；同一时刻的按 key 排，顺序固定 */
const newestFirst = (rows: RoomRecordRow[]) => rows.sort((x, y) => new Date(y.at).getTime() - new Date(x.at).getTime() || y.key.localeCompare(x.key));

/** 一类记录 */
function kindRows(db: Db, kind: RoomRecordKind, range: Range): Promise<RoomRecordRow[]> {
  if (kind === 'arrange') return eventRows(db, 'arrange', ARRANGE_KINDS, range);
  if (kind === 'order') return Promise.all([eventRows(db, 'order', ORDER_KINDS, range), lineOpRows(db, range)]).then(([a, b]) => newestFirst([...a, ...b]).slice(0, range.limit));
  if (kind === 'wait') return waitRows(db, range);
  return kind === 'remind' ? remindRows(db, range) : cleanRows(db, range);
}

/** 查一种记录（先按日期取、再按房间、手牌、操作人筛）；带 space 只查那一间房，这时 kind=all 几类合在一起 */
export async function roomRecords(db: Db, deps: Pick<Deps, 'config'>, raw: unknown): Promise<RoomRecordsResult> {
  const q = parse(RecordsQuery, raw);
  rangeOf(q.from, q.to);
  // 多取一行看有没有超过上限；筛选在取出来以后做，所以多取一些（筛掉的不占名额）
  const take = MAX_RECORD_ROWS * 3 + 1;
  const range: Range = { from: q.from, to: q.to, tz: deps.config.timezone, space: q.space ?? null, limit: take };
  const all = q.kind === ROOM_RECORD_ALL ? newestFirst((await Promise.all(ROOM_RECORD_KINDS.map((k) => kindRows(db, k, range)))).flat()) : await kindRows(db, q.kind, range);
  const rows = all.filter((r) => recordMatches(r, q));
  return { kind: q.kind, space: range.space, from: q.from, to: q.to, rows: rows.slice(0, MAX_RECORD_ROWS), truncated: rows.length > MAX_RECORD_ROWS || all.length >= take };
}

export function recordsCsv(r: RoomRecordsResult, tz: string): string {
  const at = (iso: string) => new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', hour12: false, timeZone: tz }).format(new Date(iso));
  // 几类合在一起导出时多一列「类别」
  const mixed = r.kind === ROOM_RECORD_ALL;
  return toCsv([
    ['时间', ...(mixed ? ['类别'] : []), '动作', '房间', '手牌', '操作人', '内容', '结果', '详情'],
    ...r.rows.map((x) => [
      at(x.at),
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

/** 路由：看得到房态中心客人的岗位（前台、钟房、客房）查与导出 */
export function registerRoomRecordRoutes(app: FastifyInstance, deps: Deps) {
  const read = guardAny('technician.dispatch', 'room.operate', 'room.housekeep', 'frontdesk.read');
  app.get('/api/room-center/records/list', { preHandler: read }, async (req) => roomRecords(deps.sql, deps, req.query));
  app.get('/api/room-center/records/export.csv', { preHandler: read }, async (req, reply) => {
    const r = await roomRecords(deps.sql, deps, req.query);
    await writeAudit(deps.sql, {
      staffId: req.actor.id,
      action: 'export',
      targetType: 'room_records',
      detail: { kind: 'room_records', recordKind: r.kind, ...(r.space !== null ? { spaceId: r.space } : {}), from: r.from, to: r.to, rows: r.rows.length },
      ip: req.ip,
    });
    return csvReply(reply, await exportName(deps.sql, r), recordsCsv(r, deps.config.timezone));
  });
}
