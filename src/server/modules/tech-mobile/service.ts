// 技师手机端核心业务服务（docs/TECH_MOBILE.md）：
//   · 本人技师身份解析（复用 technicians.staff_id，迁移 793）；
//   · 工作台概览（状态、排位、待确认预约、最近回执、今日钟数与提成概览、收派钟提醒）；
//   · 预约接钟确认闭环（钟房推送 → 技师本人确认接钟 / 婉拒 → 状态与通知回传钟房等待客人到来）；
//   · 钟单查询（今日/近期真实 technician_sessions）、收派钟提醒（technician_events + tech_mobile_events）；
//   · 提成明细与当前生效规则（直接复用 commission.ts，与财务/技师提成绩效 100% 同口径）；
//   · 提成申诉（技师提交，保健部/管理员在后台复核处理）。

import { z } from 'zod';
import { ISO_DATE } from '@shared/business-date';
import { CALL_TYPE_LABELS, queueRankText, type CallType } from '@shared/technicians';
import {
  commissionMinutes,
  EARLY_FINISH_REASON_MAX,
  EARLY_FINISH_REASON_MIN,
  EARLY_FINISH_THRESHOLD_MINUTES,
  earlyFinishCheckOf,
  EVENT_KIND_LABELS,
  isHalfClock,
  isV3Commission,
  lineCommission,
  plannedEndIso,
  type ClockEventKind,
} from '@shared/clockroom';
import { normalizeTagCode } from '@shared/frontdesk';
import { shiftDate } from '@shared/labels';
import { can } from '@shared/permissions';
import { departmentName, isPositionKey, positionOf } from '@shared/positions';
import { isLobbyBusinessType } from '@shared/room-center';
import { maskTag } from '@shared/room-terminal';
import type { TechConfirmStatus } from '@shared/tech-bookings';
import { spaceLabel } from '@shared/spaces';
import {
  distributeUnsettledMinutes,
  TECH_MOBILE_COMMISSION_PERIODS,
  TECH_MOBILE_SIDE_LABELS,
  type MobileDispatchStatus,
  type TechMobileBookingItem,
  type TechMobileCommissionLine,
  type TechMobileCommissionPeriod,
  type TechMobileCommissionView,
  type TechMobileDashboard,
  type TechMobileDisputeRow,
  type TechMobilePendingDispatch,
  type TechMobileReminderItem,
  type TechMobileSessionFinishResult,
  type TechMobileSessionItem,
  type TechMobileSessionStartResult,
  type TechMobileSide,
} from '@shared/tech-mobile';
import { readSnapshot, type Db, type Sql, type Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { AppError, conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { storeTimeZone } from '../../lib/dates';
import { hashRequest } from '../../lib/idempotency';
import { currentStoreId } from '../../lib/store-context';
import { withTx } from '../../lib/tx';
import { parse } from '../../lib/validate';
import { checkVersion, lockBooking, monthDayTime, stillOpen } from '../bookings';
import { finishLocked, lockQueue, lockSession, logEvent, queueSnapshot } from '../clockroom';
import { arriveCore } from '../clockroom-arrive';
import { notifyEarlyFinishClockroomTx } from '../clockroom-early-finish';
import { commissionSettings, itemSpecColumns, itemSpecJoin, settledTechnicianLines, withCommission } from '../commission';
import { businessDate, runIdempotent, saveKey } from '../frontdesk';
import { wakeGuestMassageCatalogWatchers } from '../guest-massage-live';
import { notify, orgScope, storeCond } from '../oa';
import { loadPricedItems } from '../pricing';
import { releaseQueued } from '../room-center-queue';
import { settleQuietly } from '../room-waits';
import { assertDeviceReady, getDeviceState, listAdminRebindRequests, listMyRebindRequests, type RequestDeviceMeta } from './devices';
import { loadTechMobileSettings, storeNameOf, storeRecipientsFor } from './settings';
import { loadClockroomAlerts } from '../clockroom-alerts';

const iso = (v: Date | string | null | undefined) => (v == null ? null : new Date(v).toISOString());

export interface LinkedTechnician {
  id: number;
  storeId: number;
  techNo: string;
  name: string;
  nickname: string;
  kind: string;
  /** 兼做工种（技师板块第 4 批） */
  extraKinds: string[];
  grade: 'standard' | 'professional' | 'premium';
  star: number | null;
}

/** 找当前 WCP 员工在本店绑定的在职技师档案（复用 technicians.staff_id） */
export async function myTechnician(db: Db, staffId: number): Promise<LinkedTechnician | null> {
  const [row] = await db<LinkedTechnician[]>`
    SELECT id, store_id, tech_no, name, nickname, kind, extra_kinds, grade, star
    FROM technicians
    WHERE staff_id = ${staffId} AND active AND store_id = ${currentStoreId()}
    LIMIT 1`;
  return row ? { ...row, id: Number(row.id), storeId: Number(row.storeId) } : null;
}

/** 校验应用已开启，并返回设置 */
export async function requireTechMobileOpen(db: Db) {
  const settings = await loadTechMobileSettings(db);
  if (!settings.enabled) {
    throw new AppError(503, 'TECH_MOBILE_CLOSED', '技师手机端尚未开启：请联系管理员在「WCP 设置 → 应用工作台 → 技师手机端」中开启');
  }
  return settings;
}

export async function requireBoundTechnician(db: Db, actor: Actor, meta: RequestDeviceMeta) {
  const settings = await requireTechMobileOpen(db);
  await assertDeviceReady(db, actor.id, meta);
  const tech = await myTechnician(db, actor.id);
  if (!tech) {
    throw new AppError(409, 'TECH_NOT_LINKED', '你的员工账号尚未关联技师档案：请联系保健部负责人或管理员在「WCP 应用工作台 → 技师手机端 → 技师关联」完成绑定');
  }
  return { settings, tech };
}

// ───────────────────────── 钟房推送与收派钟提醒钩子 ─────────────────────────

/**
 * 钟房新建或推进技师预约时推送到技师手机端（供 tech-bookings.ts 在已持 bookings 锁的事务里调用）。
 * 写入 tech_confirm_status = 'pending'、同步流水，并向已关联 WCP 账号的技师发站内通知。
 */
export async function pushBookingToTechTx(tx: Tx, bookingId: number, actorId: number, at: Date): Promise<void> {
  const settings = await loadTechMobileSettings(tx);
  const [b] = await tx<
    {
      id: number;
      storeId: number;
      bookingNo: string;
      technicianId: number | null;
      guestName: string;
      tagCode: string;
      itemName: string | null;
      startsAt: Date | string;
      note: string;
      staffId: number | null;
      techNo: string | null;
      techName: string | null;
    }[]
  >`
    SELECT b.id, b.store_id, b.booking_no, b.technician_id, b.guest_name, b.tag_code,
           i.name AS item_name, b.starts_at, b.note,
           t.staff_id, t.tech_no, t.name AS tech_name
    FROM bookings b
    LEFT JOIN technicians t ON t.id = b.technician_id
    LEFT JOIN service_items i ON i.id = b.item_id
    WHERE b.id = ${bookingId}`;
  if (!b || b.technicianId === null) return;
  const techId = Number(b.technicianId);
  await tx`
    UPDATE bookings
    SET tech_confirm_status = 'pending',
        tech_confirm_pushed_at = ${at},
        tech_confirmed_at = NULL,
        tech_confirmed_by = NULL,
        tech_decline_reason = ''
    WHERE id = ${bookingId}`;
  const startLabel = monthDayTime(new Date(b.startsAt), storeTimeZone());
  const summary = `预约 ${b.bookingNo}：${b.itemName ?? '技师项目'} · 客人 ${b.guestName}${b.tagCode ? `（手牌 ${b.tagCode}）` : ''}，待 ${b.techNo ?? ''} 号本人确认接钟`;
  await tx`
    INSERT INTO tech_mobile_events (store_id, technician_id, booking_id, kind, source_side, target_side, ref_no, summary, actor_id)
    VALUES (${b.storeId}, ${techId}, ${bookingId}, 'booking_pushed', 'clockroom', 'mobile', ${b.bookingNo}, ${summary.slice(0, 300)}, ${actorId})`;
  if (settings.notifyOnBooking && b.staffId !== null) {
    await notify(tx, [Number(b.staffId)], {
      kind: 'system',
      title: `待确认接钟：${b.itemName ?? '预约项目'}（${b.guestName}）`,
      body: `钟房已为你安排预约单 ${b.bookingNo}（预计 ${startLabel}${b.tagCode ? ` · 手牌 ${b.tagCode}` : ''}）${b.note ? `，备注：${b.note}` : ''}。请在技师手机端本人确认接钟。`,
      link: '/pages/tech-mobile/index',
      ref: { type: 'tech_booking_push', id: bookingId },
    });
  }
}

const DISPATCH_NOTIFY_KINDS: ReadonlySet<ClockEventKind> = new Set(['dispatch', 'extend', 'start', 'finish', 'cancel', 'reject', 'call', 'transfer', 'change']);

/**
 * 钟房收派钟提醒钩子（由 clockroom.ts 的 logEvent 在同一事务内调用，无新增锁）：
 * 当发生派钟、上钟、下钟、加钟、退钟、取消、转钟、换项目、叫号且技师已绑定 WCP 账号时，实时写站内通知与同步流水。
 */
const SELF_NOTIFIED_AUTO = new Set(['mobile_start_overdue', 'mobile_accepted', 'call_in', 'call_in_reply', 'start_overdue', 'start_overdue_repeat', 'accept_timeout_remind']);

export async function notifyClockEventTx(
  tx: Tx,
  e: { technicianId: number | null; sessionId?: number | null; kind: ClockEventKind; detail?: Record<string, unknown>; staffId: number; at: Date },
): Promise<void> {
  if (!e.technicianId || !DISPATCH_NOTIFY_KINDS.has(e.kind)) return;
  if (e.detail?.backfill || e.detail?.mobilePending) return;
  // 系统自己另发通知的几种（起钟超时、接单回执、叫来加班与回复、接单超时提醒）及手机端/对客屏自主上下钟不再重复发一条泛化「收派钟提醒」
  if (typeof e.detail?.auto === 'string' && SELF_NOTIFIED_AUTO.has(e.detail.auto)) return;
  if ((e.kind === 'start' || e.kind === 'finish') && (e.detail?.via === 'mobile' || e.detail?.via === 'guest_massage')) return;
  const [tech] = await tx<{ id: number; storeId: number; staffId: number | null; techNo: string; name: string }[]>`
    SELECT id, store_id, staff_id, tech_no, name FROM technicians WHERE id = ${e.technicianId} AND active`;
  if (!tech || tech.staffId === null) return;
  const settings = await loadTechMobileSettings(tx);
  if (!settings.notifyOnDispatch) return;
  const d = e.detail ?? {};
  const str = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '');
  const label = EVENT_KIND_LABELS[e.kind] ?? '钟房动态';
  let body = '';
  if (e.kind === 'dispatch') {
    body = `${str('tag') ? `手牌 ${maskTag(str('tag'))} ` : ''}${str('item')} × ${d.clocks ?? 1}（${CALL_TYPE_LABELS[d.callType as CallType] ?? ''}）${str('room') ? `，房间 ${str('room')}` : ''}`;
  } else if (e.kind === 'call') {
    body = `钟房叫号${str('room') ? `，请前往 ${str('room')}` : ''}`;
  } else if (e.kind === 'extend') {
    body = `加钟 × ${d.clocks ?? 1}（${CALL_TYPE_LABELS[d.callType as CallType] ?? ''}）`;
  } else if (e.kind === 'finish') {
    body = `已下钟，实际 ${d.minutes ?? '?'} 分钟`;
  } else if (e.kind === 'cancel' || e.kind === 'reject') {
    body = `${label}${str('reason') ? `：${str('reason')}` : ''}`;
  } else {
    body = `${label}${str('reason') ? `：${str('reason')}` : ''}`;
  }
  const refNo = e.sessionId ? `ZD-${e.sessionId}` : '';
  await tx`
    INSERT INTO tech_mobile_events (store_id, technician_id, kind, source_side, target_side, ref_no, summary, actor_id)
    VALUES (${tech.storeId}, ${tech.id}, 'dispatch', 'clockroom', 'mobile', ${refNo.slice(0, 40)}, ${`${label}：${body}`.slice(0, 300)}, ${e.staffId})`;
  await notify(tx, [Number(tech.staffId)], {
    kind: 'system',
    title: `收派钟提醒 · ${label}`,
    body: body || `钟房更新了你的钟单状态（${label}）`,
    link: '/pages/tech-mobile/index',
    ...(e.sessionId ? { ref: { type: `clock_${e.kind}`, id: e.sessionId } } : {}),
  });
}

// ───────────────────────── 预约列表与接钟确认闭环 ─────────────────────────

type BookingQueryRow = Omit<TechMobileBookingItem, 'itemName' | 'itemMinutes' | 'itemPriceCents' | 'estimatedCommissionCents' | 'techConfirmStatus'> & {
  itemId: number | null;
  itemName: string | null;
  itemTier: 'standard' | 'professional' | 'premium' | null;
  category: string | null;
  roomGroupId: number | null;
  durationMinutes: number | null;
  techConfirmStatus: TechConfirmStatus | null;
};

export async function listMyBookings(
  db: Db,
  deps: Deps,
  tech: LinkedTechnician,
  filter: 'pending' | 'confirmed' | 'declined' | 'all' = 'all',
  showCommission = false,
): Promise<TechMobileBookingItem[]> {
  const today = await businessDate(db, deps, new Date());
  const from = shiftDate(today, -7);
  const to = shiftDate(today, 14);
  const [rows, comm] = await Promise.all([
    db<BookingQueryRow[]>`
      SELECT b.id, b.booking_no, b.status, b.stage, b.booking_type, b.guest_name, b.tag_code,
             b.item_id, i.name AS item_name, b.item_tier, i.category, i.room_group_id::int AS room_group_id, i.duration_minutes,
             b.starts_at, b.ends_at, b.business_date::text AS business_date, b.note,
             b.tech_confirm_status, b.tech_confirm_pushed_at, b.tech_confirmed_at, b.tech_decline_reason, b.version
      FROM bookings b
      LEFT JOIN service_items i ON i.id = b.item_id
      WHERE b.kind = 'technician' AND b.store_id = ${currentStoreId()}
        AND b.technician_id = ${tech.id}
        AND b.status IN ('pending', 'confirmed', 'arrived')
        AND b.business_date BETWEEN ${from} AND ${to}
      ORDER BY (coalesce(b.tech_confirm_status, CASE WHEN b.stage = 'accepting' THEN 'pending' ELSE 'confirmed' END) = 'pending') DESC,
               b.starts_at ASC, b.id DESC`,
    showCommission ? commissionSettings(db) : Promise.resolve(null),
  ]);
  const itemIds = [
    ...new Set(
      rows
        .map((r) => r.itemId)
        .filter((x): x is number => x !== null)
        .map(Number),
    ),
  ];
  const priced = itemIds.length ? await loadPricedItems(db, itemIds) : new Map();

  const items: TechMobileBookingItem[] = rows.map(({ itemId, itemTier, category, roomGroupId, durationMinutes, ...r }) => {
    const p = itemId !== null ? priced.get(itemId) : null;
    const tier = itemTier ?? tech.grade;
    const priceCents = p ? (p.prices.find((x: { tier: string; price: number }) => x.tier === tier)?.price ?? p.prices[0]?.price ?? 0) : 0;
    const mins = durationMinutes ?? Math.max(30, Math.round((Date.parse(r.endsAt) - Date.parse(r.startsAt)) / 60_000));
    const est = comm
      ? lineCommission(comm.current.rules, {
          itemId,
          roomGroupId,
          tier,
          quantity: 1,
          amount: priceCents,
          callType: 'designated',
          star: tech.star,
          category,
          minutes: mins,
        })
      : null;
    const effStatus: TechConfirmStatus = r.techConfirmStatus ?? (r.stage === 'accepting' || r.status === 'pending' ? 'pending' : 'confirmed');
    return {
      ...r,
      itemName: r.itemName ?? '技师项目',
      itemMinutes: mins,
      itemPriceCents: priceCents,
      estimatedCommissionCents: est ? est.base + est.bonus : null,
      techConfirmStatus: effStatus,
    };
  });

  if (filter === 'all') return items;
  return items.filter((b) => b.techConfirmStatus === filter);
}

const ConfirmBookingInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新后重试'),
  expectedVersion: z.number().int().positive(),
});

/** 技师本人确认接钟：写入回执、推进预约到「待使用（等待客人到来）」并回传通知钟房 */
export async function confirmMyBooking(deps: Deps, actor: Actor, bookingId: number, raw: unknown, meta: RequestDeviceMeta, ip: string): Promise<TechMobileBookingItem> {
  const { settings, tech } = await requireBoundTechnician(deps.sql, actor, meta);
  const showCommission = settings.showCommission && can(actor, 'techMobile.commission');
  const input = parse(ConfirmBookingInput, raw);
  const requestHash = hashRequest({ techMobileConfirm: true, bookingId, staffId: actor.id, expectedVersion: input.expectedVersion });

  await runIdempotent(deps, { key: input.clientKey, opType: 'booking_change', requestHash }, async (tx) => {
    const at = new Date();
    const b = await lockBooking(tx, bookingId);
    if (b.kind !== 'technician') throw notFound('技师预约不存在');
    if (b.technicianId === null || Number(b.technicianId) !== tech.id) {
      throw forbidden('这张预约单不是指定给你的，只有指定技师本人才能确认接钟');
    }
    checkVersion(b, input.expectedVersion);
    stillOpen(b);
    const [extra] = await tx<{ techConfirmStatus: TechConfirmStatus | null; createdBy: number; guestName: string; tagCode: string; itemName: string | null }[]>`
      SELECT b.tech_confirm_status, b.created_by, b.guest_name, b.tag_code, i.name AS item_name
      FROM bookings b LEFT JOIN service_items i ON i.id = b.item_id WHERE b.id = ${bookingId}`;
    if (extra?.techConfirmStatus === 'confirmed') {
      throw conflict('ALREADY_CONFIRMED', `预约 ${b.bookingNo} 已经确认接钟，请刷新`);
    }
    if (b.stage === 'unpaid') {
      throw conflict('BOOKING_UNPAID', `预约 ${b.bookingNo} 尚未完成付款登记，请等待钟房更新后再确认`);
    }
    // 技师本人确认后推进至「待使用（ready）」，回传钟房等待客人到来
    const nextStage = b.stage === 'accepting' || b.stage === 'confirming' ? 'ready' : b.stage;
    const nextStatus = b.status === 'pending' ? 'confirmed' : b.status;
    await tx`
      UPDATE bookings
      SET status = ${nextStatus},
          stage = ${nextStage},
          accepted_at = coalesce(accepted_at, ${at}),
          accepted_by = coalesce(accepted_by, ${actor.id}),
          confirmed_at = coalesce(confirmed_at, ${at}),
          confirmed_by = coalesce(confirmed_by, ${actor.id}),
          tech_confirm_status = 'confirmed',
          tech_confirmed_at = ${at},
          tech_confirmed_by = ${actor.id},
          tech_decline_reason = '',
          version = version + 1
      WHERE id = ${bookingId}`;
    const storeId = currentStoreId();
    await tx`
      INSERT INTO tech_mobile_events (store_id, technician_id, booking_id, kind, source_side, target_side, ref_no, summary, actor_id)
      VALUES
        (${storeId}, ${tech.id}, ${bookingId}, 'booking_confirmed', 'mobile', 'system', ${b.bookingNo},
         ${`${tech.techNo} 号 ${tech.name} 本人确认接钟（${extra?.itemName ?? '预约项目'} · ${extra?.guestName ?? ''}）`.slice(0, 300)}, ${actor.id}),
        (${storeId}, ${tech.id}, ${bookingId}, 'booking_confirmed', 'system', 'clockroom', ${b.bookingNo},
         ${`已回传钟房：技师已确认接钟，等待客人到来`.slice(0, 300)}, ${actor.id})`;
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'tech_mobile_booking_confirm',
      targetType: 'booking',
      targetId: bookingId,
      detail: { bookingNo: b.bookingNo, technicianId: tech.id, techNo: tech.techNo, fromStage: b.stage, toStage: nextStage },
      ip,
      businessDate: b.businessDate,
    });
    // 推送确认回执回钟房（建单人 + 保健部负责人/总经办）
    const clockRecipients = new Set<number>(await storeRecipientsFor(tx, storeId, 'booking.technician'));
    if (extra?.createdBy) clockRecipients.add(Number(extra.createdBy));
    clockRecipients.delete(actor.id);
    if (clockRecipients.size > 0) {
      await notify(tx, [...clockRecipients], {
        kind: 'system',
        title: `技师已确认接钟：${tech.techNo} 号 ${tech.name}（${b.bookingNo}）`,
        body: `${tech.techNo} 号 ${tech.name} 已在手机端本人确认预约 ${b.bookingNo}（${extra?.itemName ?? '预约项目'} · 客人 ${extra?.guestName ?? ''}${extra?.tagCode ? ` · 手牌 ${extra.tagCode}` : ''}），状态已回传钟房等待客人到来。`,
        link: `/crm/tech-bookings?b=${bookingId}`,
        ref: { type: 'tech_booking_confirmed', id: bookingId },
      });
    }
    await saveKey(tx, input.clientKey, 'booking_change', requestHash, bookingId, actor.id);
    return bookingId;
  });

  const all = await listMyBookings(deps.sql, deps, tech, 'all', showCommission);
  const found = all.find((x) => x.id === bookingId);
  if (!found) throw notFound('预约单不存在');
  return found;
}

const DeclineBookingInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新后重试'),
  expectedVersion: z.number().int().positive(),
  reason: z.string('请选择或填写婉拒原因').trim().min(2, '婉拒原因至少 2 个字').max(150, '婉拒原因过长'),
  note: z.string().trim().max(100, '补充说明最多 100 字').default(''),
});

/** 技师本人婉拒预约：必填原因，回传钟房重新指派 */
export async function declineMyBooking(deps: Deps, actor: Actor, bookingId: number, raw: unknown, meta: RequestDeviceMeta, ip: string): Promise<TechMobileBookingItem> {
  const { settings, tech } = await requireBoundTechnician(deps.sql, actor, meta);
  if (!settings.allowDecline) throw forbidden('门店当前未开放手机端婉拒预约，请直接联系钟房协调');
  const showCommission = settings.showCommission && can(actor, 'techMobile.commission');
  const input = parse(DeclineBookingInput, raw);
  const fullReason = (input.note ? `${input.reason}（${input.note}）` : input.reason).slice(0, 200);
  const requestHash = hashRequest({ techMobileDecline: true, bookingId, staffId: actor.id, expectedVersion: input.expectedVersion, fullReason });

  await runIdempotent(deps, { key: input.clientKey, opType: 'booking_change', requestHash }, async (tx) => {
    const at = new Date();
    const b = await lockBooking(tx, bookingId);
    if (b.kind !== 'technician') throw notFound('技师预约不存在');
    if (b.technicianId === null || Number(b.technicianId) !== tech.id) {
      throw forbidden('这张预约单不是指定给你的，不能操作');
    }
    checkVersion(b, input.expectedVersion);
    stillOpen(b);
    const [extra] = await tx<{ techConfirmStatus: TechConfirmStatus | null; createdBy: number; guestName: string; itemName: string | null }[]>`
      SELECT b.tech_confirm_status, b.created_by, b.guest_name, i.name AS item_name
      FROM bookings b LEFT JOIN service_items i ON i.id = b.item_id WHERE b.id = ${bookingId}`;
    if (extra?.techConfirmStatus === 'confirmed') {
      throw conflict('ALREADY_CONFIRMED', `预约 ${b.bookingNo} 已确认接钟，不能再婉拒，请联系钟房处理`);
    }
    const nextStage = b.stage === 'ready' ? 'accepting' : b.stage;
    await tx`
      UPDATE bookings
      SET stage = ${nextStage},
          tech_confirm_status = 'declined',
          tech_confirmed_at = ${at},
          tech_confirmed_by = ${actor.id},
          tech_decline_reason = ${fullReason},
          version = version + 1
      WHERE id = ${bookingId}`;
    const storeId = currentStoreId();
    await tx`
      INSERT INTO tech_mobile_events (store_id, technician_id, booking_id, kind, source_side, target_side, ref_no, summary, actor_id)
      VALUES
        (${storeId}, ${tech.id}, ${bookingId}, 'booking_declined', 'mobile', 'system', ${b.bookingNo},
         ${`${tech.techNo} 号 ${tech.name} 婉拒接钟：${fullReason}`.slice(0, 300)}, ${actor.id}),
        (${storeId}, ${tech.id}, ${bookingId}, 'booking_declined', 'system', 'clockroom', ${b.bookingNo},
         ${`已回传钟房：技师已婉拒，请重新指派技师（${fullReason}）`.slice(0, 300)}, ${actor.id})`;
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'tech_mobile_booking_decline',
      targetType: 'booking',
      targetId: bookingId,
      detail: { bookingNo: b.bookingNo, technicianId: tech.id, techNo: tech.techNo, reason: fullReason },
      ip,
      businessDate: b.businessDate,
    });
    const clockRecipients = new Set<number>(await storeRecipientsFor(tx, storeId, 'booking.technician'));
    if (extra?.createdBy) clockRecipients.add(Number(extra.createdBy));
    clockRecipients.delete(actor.id);
    if (clockRecipients.size > 0) {
      await notify(tx, [...clockRecipients], {
        kind: 'system',
        title: `技师已婉拒预约：${tech.techNo} 号 ${tech.name}（${b.bookingNo}）`,
        body: `${tech.techNo} 号 ${tech.name} 婉拒了预约 ${b.bookingNo}（${extra?.itemName ?? '预约项目'} · 客人 ${extra?.guestName ?? ''}），原因：${fullReason}。请尽快在钟房重新指派技师。`,
        link: `/crm/tech-bookings?b=${bookingId}`,
        ref: { type: 'tech_booking_declined', id: bookingId },
      });
    }
    await saveKey(tx, input.clientKey, 'booking_change', requestHash, bookingId, actor.id);
    return bookingId;
  });

  const all = await listMyBookings(deps.sql, deps, tech, 'all', showCommission);
  const found = all.find((x) => x.id === bookingId);
  if (!found) throw notFound('预约单不存在');
  return found;
}

// ───────────────────────── 钟单与收派钟提醒 ─────────────────────────

export async function listMySessions(db: Db, deps: Deps, tech: LinkedTechnician, dateInput?: string): Promise<{ date: string; today: string; sessions: TechMobileSessionItem[] }> {
  const now = new Date();
  const today = await businessDate(db, deps, now);
  const date = dateInput && ISO_DATE.test(dateInput) ? dateInput : today;
  const rows = await db<(Omit<TechMobileSessionItem, 'plannedEnd'> & { pausedAt: string | null; pausedSeconds: number })[]>`
    SELECT s.id, s.session_no, s.status, s.call_type, s.clocks, s.minutes,
           i.name AS item_name, s.space_id::int AS space_id, coalesce(sp.bed_no, sp.code) AS room_code, sp.display_name AS room_name,
           h.code AS tag_code, s.business_date::text AS business_date,
           s.created_at, s.started_at, s.ended_at, s.paused_at, s.paused_seconds::int AS paused_seconds, s.void_reason,
           s.mobile_dispatch_status, s.mobile_accept_deadline, s.mobile_accepted_at,
           s.mobile_start_deadline, s.mobile_start_overdue_at, s.mobile_expired_at
    FROM technician_sessions s
    JOIN service_items i ON i.id = s.item_id
    JOIN visits v ON v.id = s.visit_id
    JOIN hand_tags h ON h.id = v.tag_id
    LEFT JOIN spaces sp ON sp.id = s.space_id
    WHERE s.technician_id = ${tech.id} AND s.business_date = ${date} AND v.store_id = ${currentStoreId()}
    ORDER BY (s.status = 'serving') DESC, (s.status = 'waiting') DESC, s.id DESC`;
  const nowMs = now.getTime();
  return {
    date,
    today,
    sessions: rows.map((r) => ({
      ...r,
      // 待上钟时手牌号脱敏展示，避免未到岗直接照抄起钟；到岗核对上钟后恢复完整牌号供对账
      tagCode: r.status === 'waiting' ? maskTag(r.tagCode) : r.tagCode,
      plannedEnd: r.status === 'serving' ? plannedEndIso({ startedAt: r.startedAt, minutes: r.minutes, pausedSeconds: r.pausedSeconds, pausedAt: r.pausedAt }, nowMs) : null,
    })),
  };
}

/** 查当前技师待在手机端接钟的开房派单（5 分钟占屏接钟窗口内） */
export async function listMyPendingDispatches(db: Db, tech: LinkedTechnician, now = new Date()): Promise<{ serverTime: string; dispatches: TechMobilePendingDispatch[] }> {
  const rows = await db<TechMobilePendingDispatch[]>`
    SELECT s.id AS session_id, s.session_no, i.name AS item_name, s.call_type, s.clocks, s.minutes,
           coalesce(sp.bed_no, sp.code) AS room_code, sp.display_name AS room_name, h.code AS tag_code,
           s.created_at AS dispatched_at, s.mobile_accept_deadline AS accept_deadline
    FROM technician_sessions s
    JOIN visits v ON v.id = s.visit_id AND v.status = 'open'
    JOIN hand_tags h ON h.id = v.tag_id
    JOIN service_items i ON i.id = s.item_id
    LEFT JOIN spaces sp ON sp.id = s.space_id
    WHERE s.store_id = ${currentStoreId()}
      AND s.technician_id = ${tech.id}
      AND s.status = 'waiting'
      AND s.mobile_dispatch_status = 'pending'
      AND s.mobile_accept_deadline IS NOT NULL
      AND s.mobile_accept_deadline > ${now}
    ORDER BY s.created_at ASC, s.id ASC`;
  return {
    serverTime: now.toISOString(),
    dispatches: rows.map((r) => ({ ...r, tagCode: maskTag(r.tagCode) })),
  };
}

const AcceptDispatchInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新后重试'),
});

/** 技师在汤崎 OA 手机端点击「立即接钟」：取消 5 分钟占屏弹窗并开始 10 分钟包房终端起钟倒计时 */
export async function acceptMyDispatch(
  deps: Deps,
  actor: Actor,
  sessionId: number,
  raw: unknown,
  meta: RequestDeviceMeta,
  ip: string,
): Promise<{ sessionId: number; sessionNo: string; status: string; acceptedAt: string; startDeadline: string }> {
  const { tech } = await requireBoundTechnician(deps.sql, actor, meta);
  const input = parse(AcceptDispatchInput, raw);
  const requestHash = hashRequest({ techMobileDispatchAccept: true, sessionId, staffId: actor.id });
  const storeId = currentStoreId();

  await runIdempotent(deps, { key: input.clientKey, opType: 'technician_state', requestHash }, async (tx) => {
    const at = new Date();
    await lockQueue(tx);
    const [s] = await tx<
      {
        id: number;
        sessionNo: string;
        technicianId: number;
        status: string;
        mobileDispatchStatus: MobileDispatchStatus | null;
        mobileAcceptDeadline: Date | string | null;
        mobileAcceptedAt: Date | string | null;
        mobileStartDeadline: Date | string | null;
        visitOpen: boolean;
        itemName: string;
        tagCode: string;
        spaceCode: string | null;
        spaceName: string | null;
      }[]
    >`
      SELECT s.id, s.session_no, s.technician_id, s.status,
             s.mobile_dispatch_status, s.mobile_accept_deadline, s.mobile_accepted_at, s.mobile_start_deadline,
             (v.status = 'open') AS visit_open, i.name AS item_name, h.code AS tag_code,
             coalesce(sp.bed_no, sp.code) AS space_code, sp.display_name AS space_name
      FROM technician_sessions s
      JOIN visits v ON v.id = s.visit_id
      JOIN hand_tags h ON h.id = v.tag_id
      JOIN service_items i ON i.id = s.item_id
      LEFT JOIN spaces sp ON sp.id = s.space_id
      WHERE s.id = ${sessionId} AND s.store_id = ${storeId} FOR UPDATE OF s`;
    if (!s) throw notFound('钟单不存在');
    if (Number(s.technicianId) !== tech.id) throw forbidden('这张派单不是指定给你的，只有本人可以接钟');
    if (!s.visitOpen || (s.status !== 'waiting' && s.status !== 'serving')) {
      throw conflict('SESSION_CLOSED', `钟单 ${s.sessionNo} 已结束或取消，无需接钟`);
    }
    if (s.status === 'serving' || s.mobileDispatchStatus === 'accepted') {
      await saveKey(tx, input.clientKey, 'technician_state', requestHash, tech.id, actor.id); // 编号记在技师上，不是钟单（Issue #976）；下面几处同
      return tech.id;
    }
    if (s.mobileDispatchStatus === 'expired' || (s.mobileAcceptDeadline && new Date(s.mobileAcceptDeadline).getTime() <= at.getTime())) {
      throw conflict('DISPATCH_EXPIRED', '派单已超过接单时限未接单，系统已自动倒牌（轮钟单会改派给下一位）');
    }
    const { startMinutes } = await loadClockroomAlerts(tx);
    const startDeadline = new Date(at.getTime() + startMinutes * 60_000);
    await tx`
      UPDATE technician_sessions
      SET mobile_dispatch_status = 'accepted',
          mobile_accepted_at = ${at},
          mobile_accepted_by = ${actor.id},
          mobile_start_deadline = ${startDeadline}
      WHERE id = ${sessionId}`;
    const today = await businessDate(tx, deps, at);
    const room = s.spaceCode ? spaceLabel(s.spaceCode, s.spaceName ?? '') : '';
    await logEvent(tx, {
      technicianId: tech.id,
      sessionId,
      kind: 'call',
      detail: {
        auto: 'mobile_accepted',
        ...(room ? { room } : {}),
        tag: s.tagCode,
        item: s.itemName,
        reason: `技师手机端已接钟${room ? `（${room} · 手牌 ${s.tagCode} · ${s.itemName}）` : `（手牌 ${s.tagCode} · ${s.itemName}）`}，请 ${startMinutes} 分钟内到对应终端起钟`,
      },
      staffId: actor.id,
      businessDate: today,
      at,
    });
    await tx`
      INSERT INTO tech_mobile_events (store_id, technician_id, kind, source_side, target_side, ref_no, summary, actor_id)
      VALUES (${storeId}, ${tech.id}, 'dispatch', 'mobile', 'clockroom', ${s.sessionNo.slice(0, 40)},
              ${`${tech.techNo} 号 ${tech.name} 已在手机端确认接钟（${room ? `${room} · ` : ''}${s.itemName}），请 ${startMinutes} 分钟内到包房终端起钟`.slice(0, 300)}, ${actor.id})`;
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'tech_mobile_dispatch_accept',
      targetType: 'technician_session',
      targetId: sessionId,
      detail: { sessionNo: s.sessionNo, technicianId: tech.id, techNo: tech.techNo, room, startDeadline: startDeadline.toISOString() },
      ip,
      businessDate: today,
    });
    await saveKey(tx, input.clientKey, 'technician_state', requestHash, tech.id, actor.id);
    return tech.id;
  });

  const [after] = await deps.sql<{ id: number; sessionNo: string; status: string; mobileAcceptedAt: Date | string | null; mobileStartDeadline: Date | string | null }[]>`
    SELECT id, session_no, status, mobile_accepted_at, mobile_start_deadline FROM technician_sessions WHERE id = ${sessionId} AND store_id = ${storeId}`;
  if (!after) throw notFound('钟单不存在');
  const acceptedAt = iso(after.mobileAcceptedAt) ?? new Date().toISOString();
  const startDeadline = iso(after.mobileStartDeadline) ?? new Date(Date.parse(acceptedAt) + (await loadClockroomAlerts(deps.sql)).startMinutes * 60_000).toISOString();
  return { sessionId: Number(after.id), sessionNo: after.sessionNo, status: after.status, acceptedAt, startDeadline };
}

const MobileStartSessionInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新后重试'),
  tagCode: z.string('请填写客人手牌号').trim().min(1, '请填写客人手牌号').max(32, '手牌号格式不正确'),
});

/** 技师在手机端到岗核对客人手牌起钟（与到房核对共用 arriveCore；支持「结果待确认」原样重提） */
export async function startMySession(deps: Deps, actor: Actor, sessionId: number, raw: unknown, meta: RequestDeviceMeta, ip: string): Promise<TechMobileSessionStartResult> {
  const { tech } = await requireBoundTechnician(deps.sql, actor, meta);
  const input = parse(MobileStartSessionInput, raw);
  const normalizedTag = normalizeTagCode(input.tagCode);
  const storeId = currentStoreId();
  const requestHash = hashRequest({ techMobileSessionStart: true, sessionId, staffId: actor.id, tagCode: normalizedTag });

  const res = await arriveCore(
    deps,
    sessionId,
    { tagCode: normalizedTag },
    { actor, ip },
    {
      technicianId: tech.id,
      via: 'mobile',
      idempotency: { key: input.clientKey, requestHash },
      afterStartTx: async (tx, info) => {
        const [metaRow] = await tx<{ itemName: string; spaceCode: string | null; spaceDisplayName: string | null; spaceBusinessType: string | null }[]>`
          SELECT i.name AS item_name, coalesce(sp.bed_no, sp.code) AS space_code, sp.display_name AS space_display_name, sp.business_type AS space_business_type
          FROM technician_sessions s JOIN service_items i ON i.id = s.item_id LEFT JOIN spaces sp ON sp.id = s.space_id
          WHERE s.id = ${info.sessionId}`;
        const spLabel = metaRow?.spaceCode ? (isLobbyBusinessType(metaRow.spaceBusinessType ?? '') ? metaRow.spaceCode : spaceLabel(metaRow.spaceCode, metaRow.spaceDisplayName ?? '')) : '';
        await tx`
          INSERT INTO tech_mobile_events (store_id, technician_id, kind, source_side, target_side, ref_no, summary, actor_id)
          VALUES (${storeId}, ${tech.id}, 'dispatch', 'mobile', 'clockroom', ${info.sessionNo.slice(0, 40)},
                  ${`${tech.techNo} 号 ${tech.name} 已在手机端到岗核对手牌起钟（${spLabel ? `${spLabel} · ` : ''}${metaRow?.itemName ?? ''}）`.slice(0, 300)}, ${actor.id})`;
        await writeAudit(tx, {
          staffId: actor.id,
          action: 'tech_mobile_session_start',
          targetType: 'technician_session',
          targetId: info.sessionId,
          detail: { sessionNo: info.sessionNo, techNo: tech.techNo, techName: tech.name, tagCode: info.tagCode, spaceLabel: spLabel || null },
          ip,
          businessDate: info.today,
        });
      },
    },
  );

  if (!res.replayed) wakeGuestMassageCatalogWatchers();

  return {
    sessionId: res.sessionId,
    sessionNo: res.sessionNo,
    status: 'serving',
    startedAt: res.startedAt,
    plannedEnd: res.plannedEnd,
    roomLabel: res.spaceLabel,
    itemName: res.itemName,
  };
}

const MobileFinishSessionInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新后重试'),
  reason: z.string().trim().max(EARLY_FINISH_REASON_MAX, `原因最多 ${EARLY_FINISH_REASON_MAX} 字`).optional().default(''),
});

/** 技师在手机端结束服务下钟（剩余 <= 5 分钟直接下钟；超过 5 分钟须填原因并推送钟房提醒、写入日志） */
export async function finishMySession(deps: Deps, actor: Actor, sessionId: number, raw: unknown, meta: RequestDeviceMeta, ip: string): Promise<TechMobileSessionFinishResult> {
  const { tech } = await requireBoundTechnician(deps.sql, actor, meta);
  const input = parse(MobileFinishSessionInput, raw);
  const storeId = currentStoreId();
  const requestHash = hashRequest({ techMobileSessionFinish: true, sessionId, staffId: actor.id, reason: input.reason });

  let finishedVisitId: number | null = null;
  const run = await runIdempotent(deps, { key: input.clientKey, opType: 'technician_state', requestHash }, async (tx) => {
    const at = new Date();
    await lockQueue(tx);
    const s = await lockSession(tx, sessionId);
    if (!s) throw notFound('钟单不存在');
    if (Number(s.technicianId) !== tech.id) throw forbidden('这张钟单不是派给你的，只有本人可以下钟');
    if (s.status === 'done') {
      await saveKey(tx, input.clientKey, 'technician_state', requestHash, tech.id, actor.id);
      return tech.id;
    }
    if (s.status !== 'serving') {
      throw conflict('SESSION_NOT_SERVING', `钟单 ${s.sessionNo} 当前不是上钟中（${s.status === 'waiting' ? '尚未上钟' : '已取消或退钟'}），请刷新`);
    }
    const [metaRow] = await tx<
      {
        itemName: string;
        tagCode: string;
        pausedAt: Date | string | null;
        pausedSeconds: number;
        spaceCode: string | null;
        spaceDisplayName: string | null;
        spaceBusinessType: string | null;
      }[]
    >`
      SELECT i.name AS item_name, h.code AS tag_code, s.paused_at, s.paused_seconds::int AS paused_seconds,
             coalesce(sp.bed_no, sp.code) AS space_code, sp.display_name AS space_display_name, sp.business_type AS space_business_type
      FROM technician_sessions s
      JOIN service_items i ON i.id = s.item_id
      JOIN visits v ON v.id = s.visit_id
      JOIN hand_tags h ON h.id = v.tag_id
      LEFT JOIN spaces sp ON sp.id = s.space_id
      WHERE s.id = ${s.id}`;
    const spLabel = metaRow?.spaceCode ? (isLobbyBusinessType(metaRow.spaceBusinessType ?? '') ? metaRow.spaceCode : spaceLabel(metaRow.spaceCode, metaRow.spaceDisplayName ?? '')) : null;
    const itemName = metaRow?.itemName ?? '';
    const tagCode = metaRow?.tagCode ?? '';

    const check = earlyFinishCheckOf({ startedAt: s.startedAt, minutes: s.minutes, pausedSeconds: metaRow?.pausedSeconds ?? 0, pausedAt: metaRow?.pausedAt ?? null }, at.getTime());
    if (check.requiresReason && input.reason.length < EARLY_FINISH_REASON_MIN) {
      throw unprocessable(
        'EARLY_FINISH_REASON_REQUIRED',
        `距离项目结束还剩约 ${check.remainingMinutes} 分钟（超过 ${EARLY_FINISH_THRESHOLD_MINUTES} 分钟），请填写提前结束原因（至少 ${EARLY_FINISH_REASON_MIN} 个字）`,
      );
    }

    const earlyFinish = check.requiresReason;
    await finishLocked(tx, deps, s, actor, at, undefined, true, {
      via: 'mobile',
      earlyFinish,
      ...(earlyFinish ? { earlyRemainingMinutes: check.remainingMinutes, earlyReason: input.reason } : {}),
    });

    let notifiedCount = 0;
    if (earlyFinish) {
      notifiedCount = await notifyEarlyFinishClockroomTx(tx, {
        storeId,
        sessionId: s.id,
        sessionNo: s.sessionNo,
        techNo: tech.techNo,
        techName: tech.name,
        roomLabel: spLabel,
        tagCode,
        itemName,
        remainingMinutes: check.remainingMinutes,
        reason: input.reason,
        via: 'mobile',
      });
    }

    const where = spLabel ? `${spLabel} · ` : '';
    const summary = earlyFinish
      ? `${tech.techNo} 号 ${tech.name} 在手机端提前下钟（${where}${itemName}，距结束剩约 ${check.remainingMinutes} 分钟，原因：${input.reason}）`
      : `${tech.techNo} 号 ${tech.name} 已在手机端结束服务下钟（${where}${itemName}）`;
    await tx`
      INSERT INTO tech_mobile_events (store_id, technician_id, kind, source_side, target_side, ref_no, summary, actor_id)
      VALUES (${storeId}, ${tech.id}, 'dispatch', 'mobile', 'clockroom', ${s.sessionNo.slice(0, 40)}, ${summary.slice(0, 300)}, ${actor.id})`;

    const today = await businessDate(tx, deps, at);
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'tech_mobile_session_finish',
      targetType: 'technician_session',
      targetId: s.id,
      detail: {
        sessionNo: s.sessionNo,
        techNo: tech.techNo,
        techName: tech.name,
        roomLabel: spLabel,
        earlyFinish,
        earlyRemainingMinutes: earlyFinish ? check.remainingMinutes : 0,
        earlyReason: earlyFinish ? input.reason : null,
        notifiedCount,
      },
      ip,
      businessDate: today,
    });

    await saveKey(tx, input.clientKey, 'technician_state', requestHash, tech.id, actor.id);
    finishedVisitId = Number(s.visitId);
    return tech.id;
  });

  if (!run.replayed && finishedVisitId !== null) {
    await releaseQueued(deps, { visitId: finishedVisitId, actor });
    await settleQuietly(deps);
    wakeGuestMassageCatalogWatchers();
  }

  const [after] = await deps.sql<{ id: number; sessionNo: string; endedAt: Date | string | null }[]>`
    SELECT id::int AS id, session_no, ended_at FROM technician_sessions WHERE id = ${sessionId} AND store_id = ${storeId}`;
  if (!after) throw notFound('钟单不存在');
  const [ev] = await deps.sql<{ detail: Record<string, unknown> }[]>`
    SELECT detail FROM technician_events WHERE session_id = ${sessionId} AND kind = 'finish' ORDER BY id DESC LIMIT 1`;
  const d = ev?.detail ?? {};
  const earlyFinish = d.earlyFinish === true;
  return {
    sessionId: after.id,
    sessionNo: after.sessionNo,
    status: 'done',
    endedAt: iso(after.endedAt) ?? new Date().toISOString(),
    earlyFinish,
    earlyRemainingMinutes: typeof d.earlyRemainingMinutes === 'number' ? d.earlyRemainingMinutes : 0,
    earlyReason: typeof d.earlyReason === 'string' && d.earlyReason ? d.earlyReason : null,
    notifiedClockroom: earlyFinish,
  };
}

/**
 * 对待上钟钟单对应的收派钟流水摘要做手牌脱敏（含历史已入库明文摘要，PR #937 审查 P1）：
 *   1. refNo 命中当前待上钟钟单（sessionNo 或 ZD-<id>）时，将摘要中的完整手牌号替换为 maskTag；
 *   2. 兼容 refNo 缺失或被截断的 dispatch 记录：对当前待上钟手牌列表中的「手牌 <code>」一并脱敏。
 */
export function maskWaitingTagInSummary(summary: string, opts: { refNo: string; kind: string; waitingByRef: ReadonlyMap<string, string>; waitingTags: readonly string[] }): string {
  let out = summary;
  const exact = opts.refNo ? opts.waitingByRef.get(opts.refNo) : undefined;
  if (exact) out = out.split(exact).join(maskTag(exact));
  if (opts.kind === 'dispatch' && opts.waitingTags.length) {
    for (const tag of opts.waitingTags) {
      const token = `手牌 ${tag}`;
      if (out.includes(token)) out = out.split(token).join(`手牌 ${maskTag(tag)}`);
    }
  }
  return out;
}

export async function listMyReminders(db: Db, tech: LinkedTechnician): Promise<TechMobileReminderItem[]> {
  const store = currentStoreId();
  const [mobileEvs, clockEvs, waitingRows] = await Promise.all([
    db<{ id: number; kind: string; sourceSide: TechMobileSide; targetSide: TechMobileSide; refNo: string; summary: string; createdAt: Date | string }[]>`
      SELECT id, kind, source_side, target_side, ref_no, summary, created_at
      FROM tech_mobile_events
      WHERE technician_id = ${tech.id} AND store_id = ${store}
      ORDER BY id DESC LIMIT 40`,
    db<{ id: number; kind: ClockEventKind; detail: Record<string, unknown>; sessionNo: string | null; sessionStatus: string | null; createdAt: Date | string }[]>`
      SELECT e.id, e.kind, e.detail, s.session_no, s.status AS session_status, e.created_at
      FROM technician_events e
      LEFT JOIN technician_sessions s ON s.id = e.session_id
      WHERE e.technician_id = ${tech.id}
        AND e.kind IN ('dispatch', 'start', 'finish', 'extend', 'cancel', 'reject', 'call', 'transfer', 'change')
      ORDER BY e.id DESC LIMIT 30`,
    db<{ id: number; sessionNo: string; tagCode: string }[]>`
      SELECT s.id::int AS id, s.session_no, h.code AS tag_code
      FROM technician_sessions s
      JOIN visits v ON v.id = s.visit_id
      JOIN hand_tags h ON h.id = v.tag_id
      WHERE s.technician_id = ${tech.id} AND s.store_id = ${store} AND s.status = 'waiting'`,
  ]);

  const waitingByRef = new Map<string, string>();
  const waitingTagSet = new Set<string>();
  for (const w of waitingRows) {
    if (!w.tagCode) continue;
    waitingTagSet.add(w.tagCode);
    if (w.sessionNo) {
      waitingByRef.set(w.sessionNo, w.tagCode);
      waitingByRef.set(w.sessionNo.slice(0, 40), w.tagCode);
    }
    waitingByRef.set(`ZD-${w.id}`, w.tagCode);
  }
  const waitingTags = [...waitingTagSet].sort((a, b) => b.length - a.length);

  const KIND_TITLE: Record<string, string> = {
    booking_pushed: '钟房预约推送',
    booking_confirmed: '预约确认回执',
    booking_declined: '预约婉拒回执',
    dispatch: '收派钟提醒',
    dispute_created: '提成申诉提交',
    dispute_resolved: '提成申诉复核',
    device_bound: '设备绑定',
    device_rebind_requested: '发起换机审批',
    device_rebind_decided: '换机审批结果',
  };

  const out: TechMobileReminderItem[] = [];
  for (const m of mobileEvs) {
    out.push({
      id: `m-${m.id}`,
      source: 'mobile',
      kind: m.kind,
      title: KIND_TITLE[m.kind] ?? m.kind,
      summary: maskWaitingTagInSummary(m.summary, { refNo: m.refNo, kind: m.kind, waitingByRef, waitingTags }),
      fromLabel: TECH_MOBILE_SIDE_LABELS[m.sourceSide] ?? m.sourceSide,
      toLabel: TECH_MOBILE_SIDE_LABELS[m.targetSide] ?? m.targetSide,
      refNo: m.refNo,
      at: iso(m.createdAt)!,
    });
  }
  // 如果没有对应的 mobile dispatch 记录，补充原始钟房事件（如历史钟房记录）
  for (const c of clockEvs) {
    const label = EVENT_KIND_LABELS[c.kind] ?? c.kind;
    const d = c.detail ?? {};
    const str = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '');
    const rawTag = str('tag');
    const safeTag = rawTag && c.sessionStatus === 'waiting' ? maskTag(rawTag) : rawTag;
    const rawReason = str('reason');
    let safeReason = rawTag && c.sessionStatus === 'waiting' ? rawReason.split(rawTag).join(safeTag) : rawReason;
    if (c.sessionStatus === 'waiting') {
      safeReason = maskWaitingTagInSummary(safeReason, { refNo: c.sessionNo ?? '', kind: 'dispatch', waitingByRef, waitingTags });
    }
    const summary =
      c.kind === 'dispatch'
        ? `${safeTag ? `手牌 ${safeTag} ` : ''}${str('item')} × ${d.clocks ?? 1}${str('room') ? ` · 房间 ${str('room')}` : ''}`
        : c.kind === 'finish'
          ? d.earlyFinish
            ? `提前下钟（剩约 ${d.earlyRemainingMinutes ?? '?'} 分钟，原因：${str('earlyReason')}）· 实际 ${d.minutes ?? '?'} 分钟（计划 ${d.planned ?? '?'} 分钟）`
            : `实际 ${d.minutes ?? '?'} 分钟（计划 ${d.planned ?? '?'} 分钟）`
          : safeReason || `${label}${c.sessionNo ? ` · ${c.sessionNo}` : ''}`;
    out.push({
      id: `c-${c.id}`,
      source: 'clock',
      kind: c.kind,
      title: `钟房 · ${label}`,
      summary,
      fromLabel: '钟房',
      toLabel: '技师',
      refNo: c.sessionNo ?? '',
      at: iso(c.createdAt)!,
    });
  }
  out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return out.slice(0, 50);
}

// ───────────────────────── 提成明细、规则与申诉 ─────────────────────────

export function periodRange(today: string, period: TechMobileCommissionPeriod): { from: string; to: string } {
  if (period === 'today') return { from: today, to: today };
  if (period === 'week') return { from: shiftDate(today, -6), to: today };
  return { from: `${today.slice(0, 7)}-01`, to: today };
}

export async function getMyCommission(db: Db, deps: Deps, actor: Actor, tech: LinkedTechnician, period: TechMobileCommissionPeriod = 'today'): Promise<TechMobileCommissionView> {
  const settings = await requireTechMobileOpen(db);
  if (!settings.showCommission || !can(actor, 'techMobile.commission')) {
    throw forbidden('当前岗位或门店设置未开放手机端查看提成明细');
  }
  const today = await businessDate(db, deps, new Date());
  const { from, to } = periodRange(today, period);
  const [settledRaw, comm, unsettledRows, disputes] = await Promise.all([
    settledTechnicianLines(db, from, to),
    commissionSettings(db),
    db<
      {
        lineId: number;
        sessionId: number | null;
        postedAt: Date | string;
        businessDate: string;
        tagCode: string;
        itemId: number | null;
        name: string;
        tier: 'standard' | 'professional' | 'premium' | null;
        quantity: number;
        amount: number;
        callType: CallType;
        star: number | null;
        category: string | null;
        roomGroupId?: number | null;
        duration: number | null;
        plannedMinutes: number | null;
        clockExtendMode: string | null;
        startedAt: string | null;
        endedAt: string | null;
        pausedSeconds: number | null;
        sessionPlanned: number | null;
        adjustedMinutes: number | null;
        sessionStatus: string | null;
      }[]
    >`
      SELECT l.id AS line_id, l.session_id, l.posted_at, v.business_date::text AS business_date, h.code AS tag_code,
             l.item_id, l.name, l.tier, l.quantity, l.amount, l.call_type, l.tech_star AS star,
             ${itemSpecColumns(db)}, l.planned_minutes, l.clock_extend_mode,
             s.started_at, s.ended_at, s.paused_seconds, s.minutes AS session_planned, da.adjusted_minutes, s.status AS session_status
      FROM bill_lines l
      JOIN visits v ON v.bill_id = l.bill_id AND v.status = 'open' AND v.store_id = ${currentStoreId()}
      JOIN hand_tags h ON h.id = v.tag_id
      LEFT JOIN service_items i ON i.id = l.item_id
      ${itemSpecJoin(db)}
      LEFT JOIN technician_sessions s ON s.id = l.session_id
      LEFT JOIN LATERAL (
        SELECT a.adjusted_minutes FROM technician_session_duration_adjustments a
        WHERE a.session_id = l.session_id ORDER BY a.id DESC LIMIT 1
      ) da ON true
      WHERE l.technician_id = ${tech.id} AND l.status = 'active' AND v.business_date BETWEEN ${from} AND ${to}
      ORDER BY l.id DESC`,
    listDisputes(db, actor, { technicianId: tech.id }),
  ]);

  const mineSettled = await withCommission(
    db,
    settledRaw.filter((l) => Number(l.technicianId) === tech.id),
  );
  const lines: TechMobileCommissionLine[] = mineSettled.map((l) => ({
    lineId: Number(l.lineId),
    checkoutNo: l.checkoutNo,
    businessDate: l.businessDate,
    checkoutAt: iso(l.checkoutAt)!,
    tagCode: l.tagCode,
    itemName: l.name,
    callType: l.callType,
    quantity: l.sign * l.quantity,
    minutes: l.minutes,
    amountCents: l.sign * l.amount,
    baseCents: l.base,
    callBonusCents: l.bonus,
    commissionCents: l.base + l.bonus,
    formula: l.formula,
    settled: true,
    callPending: l.call?.status === 'pending',
    callStatus: l.call?.status ?? null,
  }));

  let pendingCents = 0;
  const nowIso = new Date().toISOString();
  const capped = isV3Commission(comm.current.rules);
  const unsettledMinutes = distributeUnsettledMinutes(unsettledRows, nowIso, capped);
  // 不按分钟算的照原始实际分钟给看，与结账后同一个样子
  const actualMinutes = distributeUnsettledMinutes(unsettledRows, nowIso);
  unsettledRows.forEach((u, idx) => {
    const mins = unsettledMinutes[idx] ?? null;
    const c = lineCommission(comm.current.rules, {
      itemId: u.itemId === null ? null : Number(u.itemId),
      roomGroupId: u.roomGroupId ?? null,
      tier: u.tier,
      quantity: u.quantity,
      amount: u.amount,
      callType: u.callType,
      star: u.star,
      category: u.category,
      minutes: mins,
      halfClock: isHalfClock(u),
    });
    const amt = c.base + c.bonus;
    const isPerMinCall = !!comm.current.rules.perMinute && u.callType === 'call';
    // 分钟不是照实际算的（补录、改小、超时封顶）写明为什么，与结账后的计算式同一句
    const why = c.minutes !== null && u.sessionId !== null ? commissionMinutes(u, nowIso, capped).why : '';
    pendingCents += amt;
    lines.push({
      lineId: Number(u.lineId),
      checkoutNo: '待前台结账',
      businessDate: u.businessDate,
      checkoutAt: iso(u.postedAt)!,
      tagCode: u.sessionStatus === 'waiting' ? maskTag(u.tagCode) : u.tagCode,
      itemName: u.name,
      callType: u.callType,
      quantity: u.quantity,
      minutes: c.board !== null ? c.minutes : (actualMinutes[idx] ?? null),
      amountCents: u.amount,
      baseCents: c.base,
      callBonusCents: c.bonus,
      commissionCents: amt,
      formula: `${c.formula}${why}${isPerMinCall ? '（预计 · 结账后需扩钟页确认）' : '（预计）'}`,
      settled: false,
      callPending: isPerMinCall,
      callStatus: isPerMinCall ? 'pending' : null,
    });
  });

  lines.sort((a, b) => Date.parse(b.checkoutAt) - Date.parse(a.checkoutAt));
  const settledCents = mineSettled.reduce((sum, l) => sum + l.base + l.bonus, 0);
  return {
    period,
    from,
    to,
    totalCents: settledCents + pendingCents,
    settledCents,
    pendingCents,
    count: lines.length,
    lines,
    rules: {
      versionId: comm.current.id,
      effectiveAt: comm.current.effectiveAt,
      note: comm.current.note,
      rules: comm.current.rules,
    },
    disputes,
  };
}

const DisputeCreateInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新后重试'),
  billLineId: z.number().int().positive().nullable().default(null),
  summary: z.string().trim().max(120).default(''),
  note: z.string('请填写申诉说明').trim().min(2, '申诉说明至少 2 个字').max(300, '申诉说明最多 300 字'),
});

export async function submitDispute(sql: Sql, actor: Actor, raw: unknown, meta: RequestDeviceMeta, ip: string): Promise<TechMobileDisputeRow> {
  const { settings, tech } = await requireBoundTechnician(sql, actor, meta);
  if (!settings.allowDispute || !settings.showCommission || !can(actor, 'techMobile.commission')) {
    throw forbidden('当前设置或岗位权限不允许提交提成申诉');
  }
  const input = parse(DisputeCreateInput, raw);
  const storeId = currentStoreId();
  const id = await withTx(sql, async (tx) => {
    const [existing] = await tx<{ id: number; staffId: number }[]>`SELECT id, staff_id FROM tech_mobile_disputes WHERE client_key = ${input.clientKey}`;
    if (existing) {
      if (Number(existing.staffId) !== actor.id) throw conflict('IDEMPOTENCY_CONFLICT', '操作编号冲突，请刷新后重试');
      return Number(existing.id);
    }
    let summary = input.summary;
    if (input.billLineId !== null) {
      const [line] = await tx<{ name: string; amount: number; technicianId: number | null }[]>`
        SELECT l.name, l.amount, l.technician_id FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id
        WHERE l.id = ${input.billLineId} AND v.store_id = ${storeId}`;
      if (!line || Number(line.technicianId) !== tech.id) throw notFound('关联的本人提成明细不存在');
      if (!summary) summary = `${line.name} · ¥${(line.amount / 100).toFixed(2)}`;
    }
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO tech_mobile_disputes (store_id, staff_id, technician_id, bill_line_id, summary, note, client_key)
      VALUES (${storeId}, ${actor.id}, ${tech.id}, ${input.billLineId}, ${summary.slice(0, 120)}, ${input.note}, ${input.clientKey})
      RETURNING id`;
    const disputeId = Number(row!.id);
    await tx`
      INSERT INTO tech_mobile_events (store_id, technician_id, kind, source_side, target_side, ref_no, summary, actor_id)
      VALUES (${storeId}, ${tech.id}, 'dispute_created', 'mobile', 'admin', ${`SS-${disputeId}`},
              ${`提交提成申诉：${summary ? `${summary} · ` : ''}${input.note}`.slice(0, 300)}, ${actor.id})`;
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'tech_mobile_dispute_created',
      targetType: 'tech_mobile_dispute',
      targetId: disputeId,
      detail: { technicianId: tech.id, billLineId: input.billLineId, summary, note: input.note },
      ip,
    });
    const managers = (await storeRecipientsFor(tx, storeId, 'techMobile.manage')).filter((sid) => sid !== actor.id);
    if (managers.length) {
      await notify(tx, managers, {
        kind: 'system',
        title: `技师提成申诉：${tech.techNo} 号 ${tech.name}`,
        body: `${summary ? `${summary}：` : ''}${input.note}`,
        link: '/admin/tech-mobile?tab=disputes',
        ref: { type: 'tech_mobile_dispute', id: disputeId },
      });
    }
    return disputeId;
  });
  const rows = await listDisputes(sql, actor, { id });
  if (!rows[0]) throw notFound('提成申诉不存在');
  return rows[0];
}

const ResolveDisputeInput = z.object({
  status: z.enum(['resolved', 'rejected'], '请选择处理结论'),
  resolveNote: z.string('请填写复核说明').trim().min(2, '复核说明至少 2 个字').max(300, '复核说明最多 300 字'),
});

export async function resolveDispute(sql: Sql, actor: Actor, id: number, raw: unknown, ip: string): Promise<TechMobileDisputeRow> {
  const input = parse(ResolveDisputeInput, raw);
  const storeId = currentStoreId();
  await withTx(sql, async (tx) => {
    const [d] = await tx<{ id: number; staffId: number; technicianId: number; status: string; summary: string }[]>`
      SELECT id, staff_id, technician_id, status, summary FROM tech_mobile_disputes WHERE id = ${id} AND store_id = ${storeId} FOR UPDATE`;
    if (!d) throw notFound('提成申诉不存在');
    if (d.status !== 'open') throw conflict('DISPUTE_CLOSED', '这条提成申诉已经复核处理过，请刷新');
    await tx`
      UPDATE tech_mobile_disputes
      SET status = ${input.status}, resolved_by = ${actor.id}, resolved_at = now(), resolve_note = ${input.resolveNote}
      WHERE id = ${id}`;
    await tx`
      INSERT INTO tech_mobile_events (store_id, technician_id, kind, source_side, target_side, ref_no, summary, actor_id)
      VALUES (${storeId}, ${d.technicianId}, 'dispute_resolved', 'admin', 'mobile', ${`SS-${id}`},
              ${`提成申诉${input.status === 'resolved' ? '已处理' : '已驳回'}：${input.resolveNote}`.slice(0, 300)}, ${actor.id})`;
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'tech_mobile_dispute_resolved',
      targetType: 'tech_mobile_dispute',
      targetId: id,
      detail: { status: input.status, resolveNote: input.resolveNote },
      ip,
    });
    await notify(tx, [Number(d.staffId)], {
      kind: 'system',
      title: `提成申诉${input.status === 'resolved' ? '已复核处理' : '未通过'}`,
      body: `${d.summary ? `${d.summary}：` : ''}${actor.displayName} 复核说明：${input.resolveNote}`,
      link: '/pages/tech-mobile/index',
      ref: { type: 'tech_mobile_dispute_result', id },
    });
  });
  const rows = await listDisputes(sql, actor, { id });
  if (!rows[0]) throw notFound('提成申诉不存在');
  return rows[0];
}

export async function listDisputes(db: Db, actor: Actor, filter: { technicianId?: number; id?: number; adminAll?: boolean } = {}): Promise<TechMobileDisputeRow[]> {
  const scope = filter.adminAll ? await orgScope(db, actor) : null;
  return db<TechMobileDisputeRow[]>`
    SELECT d.id, d.staff_id, s.display_name AS staff_name, d.technician_id, t.tech_no, t.name AS tech_name,
           d.bill_line_id, d.summary, d.note, d.status, rs.display_name AS resolved_by_name, d.resolved_at, d.resolve_note, d.created_at
    FROM tech_mobile_disputes d
    JOIN staff s ON s.id = d.staff_id
    JOIN technicians t ON t.id = d.technician_id
    LEFT JOIN staff rs ON rs.id = d.resolved_by
    WHERE d.store_id = ${currentStoreId()}
      ${filter.id === undefined ? db`` : db`AND d.id = ${filter.id}`}
      ${filter.technicianId === undefined ? db`` : db`AND d.technician_id = ${filter.technicianId}`}
      ${scope ? db`AND ${storeCond(db, scope)}` : db``}
    ORDER BY (d.status = 'open') DESC, d.id DESC
    LIMIT 100`;
}

// ───────────────────────── 工作台首页聚合 ─────────────────────────

export async function getTechMobileDashboard(deps: Deps, actor: Actor, meta: RequestDeviceMeta): Promise<TechMobileDashboard> {
  return readSnapshot(deps.sql, async (tx) => {
    const today = await businessDate(tx, deps, new Date());
    const [settings, storeName, tech, devState, myRebinds] = await Promise.all([
      loadTechMobileSettings(tx),
      storeNameOf(tx),
      myTechnician(tx, actor.id),
      getDeviceState(tx, actor.id, meta.deviceKey),
      listMyRebindRequests(tx, actor.id),
    ]);
    const pos = isPositionKey(actor.position) ? positionOf(actor.position) : null;
    const perms = {
      use: can(actor, 'techMobile.use'),
      commission: can(actor, 'techMobile.commission') && settings.showCommission,
      manage: can(actor, 'techMobile.manage'),
      deviceApprove: can(actor, 'techMobile.deviceApprove'),
    };
    const pendingRebindApproveCount = perms.deviceApprove ? (await listAdminRebindRequests(tx, actor)).filter((r) => r.status === 'pending').length : 0;

    let techView: TechMobileDashboard['technician'] = null;
    let pendingBookingCount = 0;
    let pendingBookingPreview: TechMobileBookingItem | null = null;
    let latestReceipt: TechMobileBookingItem | null = null;
    let pendingDispatches: TechMobilePendingDispatch[] = [];
    let activeSessions: TechMobileSessionItem[] = [];
    let recentReminders: TechMobileReminderItem[] = [];
    const todayStats = { clocks: 0, waitingSessions: 0, servingSessions: 0, doneSessions: 0, settledCommissionCents: 0, pendingCommissionCents: 0 };
    const now = new Date();

    if (tech && (devState.state === 'matched' || devState.state === 'bypass')) {
      const [snap, bookings, sessView, reminders, pendingDisp] = await Promise.all([
        queueSnapshot(tx, today),
        listMyBookings(tx, deps, tech, 'all', perms.commission),
        listMySessions(tx, deps, tech, today),
        listMyReminders(tx, tech),
        listMyPendingDispatches(tx, tech, now),
      ]);
      pendingDispatches = pendingDisp.dispatches;
      activeSessions = sessView.sessions.filter((s) => s.status === 'waiting' || s.status === 'serving');
      const st = snap.get(tech.id);
      const activeCount = activeSessions.length;
      techView = {
        id: tech.id,
        techNo: tech.techNo,
        name: tech.name,
        nickname: tech.nickname,
        kind: tech.kind,
        grade: tech.grade,
        todayState: st?.state ?? 'off',
        queueRank: st?.position ?? null,
        queueTotalRank: st?.rank?.total ?? null,
        extraKinds: tech.extraKinds,
        queueKindRanks: st?.rank?.byKind ?? {},
        queueText: queueRankText(tech.kind.trim(), st?.rank),
        activeSessionCount: activeCount,
      };
      const pending = bookings.filter((b) => b.techConfirmStatus === 'pending' && b.status !== 'arrived');
      pendingBookingCount = pending.length;
      pendingBookingPreview = pending[0] ?? null;
      latestReceipt = bookings.filter((b) => b.techConfirmedAt !== null).sort((a, b) => Date.parse(b.techConfirmedAt!) - Date.parse(a.techConfirmedAt!))[0] ?? null;
      recentReminders = reminders.slice(0, 12);
      for (const s of sessView.sessions) {
        if (s.status === 'waiting') todayStats.waitingSessions += 1;
        else if (s.status === 'serving') todayStats.servingSessions += 1;
        else if (s.status === 'done') {
          todayStats.doneSessions += 1;
          todayStats.clocks += s.clocks;
        }
      }
      if (perms.commission) {
        const comm = await getMyCommission(tx, deps, actor, tech, 'today');
        todayStats.settledCommissionCents = comm.settledCents;
        todayStats.pendingCommissionCents = comm.pendingCents;
      }
    } else if (tech) {
      techView = {
        id: tech.id,
        techNo: tech.techNo,
        name: tech.name,
        nickname: tech.nickname,
        kind: tech.kind,
        grade: tech.grade,
        todayState: 'off',
        queueRank: null,
        activeSessionCount: 0,
      };
    }

    return {
      serverTime: now.toISOString(),
      today,
      storeName,
      settings,
      permissions: perms,
      staff: {
        id: actor.id,
        displayName: actor.displayName,
        username: actor.username,
        department: pos ? departmentName(pos.department) || null : null,
        positionTitle: pos?.title ?? null,
      },
      technician: techView,
      device: {
        state: devState.state,
        active: devState.active,
        pendingRebind: myRebinds.find((r) => r.status === 'pending') ?? null,
        recentRebinds: myRebinds.slice(0, 5),
      },
      pendingBookingCount,
      pendingBookingPreview,
      latestReceipt,
      pendingDispatches,
      activeSessions,
      todayStats,
      recentReminders,
      pendingRebindApproveCount,
    };
  });
}

export const BookingFilterQuery = z.object({ filter: z.enum(['pending', 'confirmed', 'declined', 'all']).default('all') });
export const SessionDateQuery = z.object({ date: z.string().regex(ISO_DATE, '日期格式应为 YYYY-MM-DD').optional() });
export const CommissionPeriodQuery = z.object({ period: z.enum(TECH_MOBILE_COMMISSION_PERIODS).default('today') });
