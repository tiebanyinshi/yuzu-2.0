// 预约技师（店主 2026-12-13 第一份技师需求第 5 条，docs/TECH_1213.md 第 6 节；TO7–TO10）：
//   · GET  /api/tech-bookings?from&to：一段日期里的技师预约（「预约技师」看一天，「技师预约查询」看一段，最多 92 天），带订单状态要的规则、组别、技师、项目；
//   · POST /api/tech-bookings：新建（预约类型、手牌号、技师、项目与等级、时间、电话、姓名、备注、先付款）——时段核对、锁、操作编号都走原来的新建预约；
//   · POST /api/tech-bookings/:id/step：下一步（登记已付款、技师接单、钟房确认）；到店、取消、小程序的确认照旧走 /api/bookings/:id/change。
// 权限「技师预约」（booking.technician，原来就有）。不在这里收钱（TO7）：登记已付款只记谁、几点登记的。
// 锁：新建与原来的新建一样（技师预约的咨询锁）；下一步锁预约单一行（与确认、取消同一个顺序），操作编号类型照旧 booking_change。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ISO_DATE } from '@shared/business-date';
import { canServe, TECH_GRADES } from '@shared/technicians';
import {
  firstStage,
  nextStage,
  TECH_BOOKING_MAX_DAYS,
  TECH_BOOKING_STEP_LABELS,
  TECH_BOOKING_STEPS,
  TECH_BOOKING_TYPES,
  TECH_ORDER_STATUS_LABELS,
  type TechBookingList,
  type TechBookingRow,
} from '@shared/tech-bookings';
import { MAX_BOOKING_NOTE } from '@shared/bookings';
import { readSnapshot, type Db } from '../db';
import { guard } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { daysBetween } from '../lib/dates';
import { badRequest, conflict, notFound } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { currentStoreId } from '../lib/store-context';
import { idParam, parse } from '../lib/validate';
import { checkVersion, createBookingTx, loadBookingRules, lockBooking, stillOpen, TagCodeField } from './bookings';
import { businessDate, runIdempotent, saveKey } from './frontdesk';
import { loadPricedItems } from './pricing';
import { pushBookingToTechTx } from './tech-mobile';
import { loadTechnicianRules, loadTechnicians } from './technicians';

const iso = (v: Date | string | null) => (v === null ? null : new Date(v).toISOString());

type Row = Omit<TechBookingRow, 'startsAt' | 'endsAt' | 'paidAt' | 'acceptedAt' | 'confirmedAt' | 'arrivedAt' | 'techConfirmPushedAt' | 'techConfirmedAt'> & {
  startsAt: Date;
  endsAt: Date;
  paidAt: Date | null;
  acceptedAt: Date | null;
  confirmedAt: Date | null;
  arrivedAt: Date | null;
  techConfirmPushedAt: Date | null;
  techConfirmedAt: Date | null;
};

/** 这一段日期（营业日）里本店的技师预约，按开始时刻排 */
export async function techBookingRows(db: Db, from: string, to: string, id?: number): Promise<TechBookingRow[]> {
  const rows = await db<Row[]>`
    SELECT b.id, b.booking_no, b.source, b.status, b.stage, b.booking_type, b.guest_name, b.guest_phone, m.name AS member_name, b.tag_code,
           b.technician_id, t.tech_no, t.name AS tech_name, t.group_id, b.item_id, i.name AS item_name, b.item_tier,
           b.starts_at, b.ends_at, b.business_date::text AS business_date, b.note, st.display_name AS created_by_name,
           b.paid_at, b.accepted_at, b.confirmed_at, b.arrived_at, b.cancel_reason, b.version,
           b.tech_confirm_status, b.tech_confirm_pushed_at, b.tech_confirmed_at, tcs.display_name AS tech_confirmed_by_name, b.tech_decline_reason,
           -- 已到店的派了哪一钟（与前台预约看板同一个取法，bookings.ts）：没派的页面给「去派钟」（店主 2026-12-14 TB5）
           (SELECT s.session_no FROM technician_sessions s WHERE s.booking_id = b.id AND s.status IN ('waiting', 'serving', 'done') ORDER BY s.id DESC LIMIT 1) AS session_no
    FROM bookings b JOIN staff st ON st.id = b.created_by
    LEFT JOIN members m ON m.id = b.member_id LEFT JOIN technicians t ON t.id = b.technician_id LEFT JOIN service_items i ON i.id = b.item_id
    LEFT JOIN staff tcs ON tcs.id = b.tech_confirmed_by
    WHERE b.kind = 'technician' AND b.store_id = ${currentStoreId()}
      AND ${id === undefined ? db`b.business_date BETWEEN ${from} AND ${to}` : db`b.id = ${id}`}
    ORDER BY b.starts_at, b.id`;
  return rows.map((r) => ({
    ...r,
    id: Number(r.id),
    technicianId: r.technicianId === null ? null : Number(r.technicianId),
    groupId: r.groupId === null ? null : Number(r.groupId),
    itemId: r.itemId === null ? null : Number(r.itemId),
    startsAt: iso(r.startsAt)!,
    endsAt: iso(r.endsAt)!,
    paidAt: iso(r.paidAt),
    acceptedAt: iso(r.acceptedAt),
    confirmedAt: iso(r.confirmedAt),
    arrivedAt: iso(r.arrivedAt),
    techConfirmPushedAt: iso(r.techConfirmPushedAt),
    techConfirmedAt: iso(r.techConfirmedAt),
  }));
}

async function techBookingList(db: Db, deps: Deps, from: string, to: string): Promise<TechBookingList> {
  const today = await businessDate(db, deps, new Date());
  const [rules, techRules, rows, groups, techs, itemRows] = await Promise.all([
    loadBookingRules(db),
    loadTechnicianRules(db),
    techBookingRows(db, from, to),
    db<{ id: number; name: string }[]>`SELECT id, name FROM technician_groups WHERE active AND store_id = ${currentStoreId()} ORDER BY sort_order, id`,
    loadTechnicians(db),
    db<{ id: number; durationMinutes: number | null }[]>`SELECT id, duration_minutes FROM service_items WHERE active AND technician_required ORDER BY sort_order, id`,
  ]);
  const priced = await loadPricedItems(
    db,
    itemRows.map((i) => Number(i.id)),
  );
  const items = itemRows.flatMap((r) => {
    const i = priced.get(Number(r.id));
    return i ? [{ id: i.id, name: i.name, category: i.category || '其他', minutes: r.durationMinutes ?? rules.defaultServiceMinutes, tiered: i.prices.length > 1 }] : [];
  });
  const technicians = [...techs.values()]
    .filter((t) => t.active)
    .map((t) => {
      const can = items.filter((i) => canServe(t, priced.get(i.id)!, techRules.tierByGrade) === null).map((i) => i.id);
      return {
        id: t.id,
        techNo: t.techNo,
        name: t.name,
        nickname: t.nickname,
        grade: t.grade,
        groupId: t.groupId === null ? null : Number(t.groupId),
        itemIds: can.length === items.length ? null : can,
      };
    });
  return { from, to, today, noShowMinutes: rules.noShowMinutes, rows, groups: groups.map((g) => ({ id: Number(g.id), name: g.name })), technicians, items };
}

const ListQuery = z.object({
  from: z.string().regex(ISO_DATE, '开始日期格式应为 YYYY-MM-DD').optional(),
  to: z.string().regex(ISO_DATE, '结束日期格式应为 YYYY-MM-DD').optional(),
});

const CreateInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  bookingType: z.enum(TECH_BOOKING_TYPES, '请选预约类型'),
  tagCode: TagCodeField,
  technicianId: z.number('请选技师').int().positive('请选技师'),
  itemId: z.number('请选项目').int().positive('请选项目'),
  itemTier: z.enum(TECH_GRADES, '项目等级只能是专业或资深').nullable().default(null),
  startsAt: z.iso.datetime({ offset: true, message: '请选预约时间' }),
  guestPhone: z
    .string('请填联系电话')
    .transform((s) => s.replace(/[\s-]/g, ''))
    .pipe(z.string().regex(/^1\d{10}$/, '联系电话请输入 11 位手机号')),
  guestName: z.string('请填姓名').trim().min(1, '请填姓名').max(32, '姓名最多 32 字'),
  note: z.string().trim().max(MAX_BOOKING_NOTE, `备注最多 ${MAX_BOOKING_NOTE} 字`).default(''),
  payFirst: z.boolean().default(false),
});

/** 新建技师预约：原来的新建（时段、锁、预约单号、审计）之后，同一个事务里记上类型、等级与从哪一步开始 */
export async function createTechBooking(deps: Deps, raw: unknown, ctx: OpContext): Promise<TechBookingRow> {
  const input = parse(CreateInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ techBooking: true, ...payload });
  const run = await runIdempotent(deps, { key, opType: 'booking_create', requestHash }, async (tx) => {
    // 项目等级：双价的项目才记，没选的按这位技师的等级；单价的不记
    const item = (await loadPricedItems(tx, [payload.itemId])).get(payload.itemId);
    const tier = item && item.prices.length > 1 ? (payload.itemTier ?? (await loadTechnicians(tx, [payload.technicianId])).get(payload.technicianId)?.grade ?? null) : null;
    // 若手机号在本店/在用会员中唯一命中，顺带绑定 member_id，方便发卡台与康美养生刷手牌自动识别预约
    const matchedMembers = await tx<{ id: number }[]>`SELECT id FROM members WHERE phone = ${payload.guestPhone} AND status = 'active' LIMIT 2`;
    const memberId = matchedMembers.length === 1 ? Number(matchedMembers[0]!.id) : null;
    const id = await createBookingTx(
      tx,
      deps,
      {
        kind: 'technician',
        source: 'front',
        memberId,
        guestName: payload.guestName,
        guestPhone: payload.guestPhone,
        guests: 1,
        itemId: payload.itemId,
        technicianId: payload.technicianId,
        startsAt: new Date(payload.startsAt),
        note: payload.note,
        strictGrid: false,
        tagCode: payload.tagCode,
      },
      ctx.actor,
      key,
      requestHash,
      ctx.at ?? new Date(),
    );
    const initStage = firstStage(payload.bookingType, payload.payFirst);
    await tx`
      UPDATE bookings SET booking_type = ${payload.bookingType}, item_tier = ${tier}, stage = ${initStage}
      WHERE id = ${id}`;
    // 钟房录入预约并指定技师后（非待支付），自动推送到技师本人手机端待确认接钟
    if (initStage !== 'unpaid') await pushBookingToTechTx(tx, id, ctx.actor.id, ctx.at ?? new Date());
    await saveKey(tx, key, 'booking_create', requestHash, id, ctx.actor.id);
    return id;
  });
  return rowOf(deps.sql, run.refId);
}

const StepInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  action: z.enum(TECH_BOOKING_STEPS, '不认识的操作'),
  expectedVersion: z.number().int().positive(),
});

/** 下一步：登记已付款、技师接单、钟房确认（锁预约单一行，核对版本与这一步能不能做） */
export async function stepTechBooking(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<TechBookingRow> {
  const { clientKey: key, ...p } = parse(StepInput, raw);
  const requestHash = hashRequest({ id, step: p.action, expectedVersion: p.expectedVersion });
  await runIdempotent(deps, { key, opType: 'booking_change', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const b = await lockBooking(tx, id);
    if (b.kind !== 'technician') throw notFound('技师预约不存在');
    checkVersion(b, p.expectedVersion);
    stillOpen(b);
    const next = b.status === 'confirmed' ? nextStage(b.bookingType, b.stage, p.action) : null;
    if (!next) {
      const now = b.stage ? TECH_ORDER_STATUS_LABELS[b.stage] : '待使用';
      throw conflict('BOOKING_STAGE', `预约 ${b.bookingNo} 现在是「${now}」，不能「${TECH_BOOKING_STEP_LABELS[p.action]}」，请刷新`);
    }
    if (p.action === 'pay') {
      await tx`UPDATE bookings SET stage = ${next}, paid_at = ${at}, paid_by = ${ctx.actor.id}, version = version + 1 WHERE id = ${id}`;
      // 完成付款登记进入待接单/待确认时，自动推送到技师本人手机端
      await pushBookingToTechTx(tx, id, ctx.actor.id, at);
    } else if (p.action === 'accept') await tx`UPDATE bookings SET stage = ${next}, accepted_at = ${at}, accepted_by = ${ctx.actor.id}, version = version + 1 WHERE id = ${id}`;
    else await tx`UPDATE bookings SET stage = ${next}, confirmed_at = ${at}, confirmed_by = ${ctx.actor.id}, version = version + 1 WHERE id = ${id}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'booking_step',
      targetType: 'booking',
      targetId: id,
      detail: { bookingNo: b.bookingNo, step: TECH_BOOKING_STEP_LABELS[p.action], from: b.stage, to: next },
      ip: ctx.ip,
      businessDate: b.businessDate,
    });
    await saveKey(tx, key, 'booking_change', requestHash, id, ctx.actor.id);
    return id;
  });
  return rowOf(deps.sql, id);
}

async function rowOf(db: Db, id: number): Promise<TechBookingRow> {
  const [row] = await techBookingRows(db, '', '', id);
  if (!row) throw notFound('技师预约不存在');
  return row;
}

const PushTechInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新后重试'),
  expectedVersion: z.number().int().positive(),
});

/** 钟房手动向指定技师推送/重推手机端接钟确认（带操作编号幂等 + 版本核对，避免网络重试覆盖技师已确认回执） */
async function pushTechBooking(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<TechBookingRow> {
  const input = parse(PushTechInput, raw);
  const requestHash = hashRequest({ techBookingPush: true, id, expectedVersion: input.expectedVersion });
  await runIdempotent(deps, { key: input.clientKey, opType: 'booking_change', requestHash }, async (tx) => {
    const b = await lockBooking(tx, id);
    if (b.kind !== 'technician') throw notFound('技师预约不存在');
    checkVersion(b, input.expectedVersion);
    stillOpen(b);
    if (b.technicianId === null) throw badRequest('请先为预约指定技师后再推送确认');
    if (b.techConfirmStatus === 'confirmed') throw conflict('ALREADY_CONFIRMED', `预约 ${b.bookingNo} 技师已确认接钟，无需重复推送`);
    await pushBookingToTechTx(tx, id, ctx.actor.id, ctx.at ?? new Date());
    await tx`UPDATE bookings SET version = version + 1 WHERE id = ${id}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'tech_mobile_booking_push',
      targetType: 'booking',
      targetId: id,
      detail: { bookingNo: b.bookingNo, technicianId: b.technicianId },
      ip: ctx.ip,
      businessDate: b.businessDate,
    });
    await saveKey(tx, input.clientKey, 'booking_change', requestHash, id, ctx.actor.id);
    return id;
  });
  return rowOf(deps.sql, id);
}

export function registerTechBookingRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const op = guard('booking.technician');
  app.get('/api/tech-bookings', { preHandler: op }, async (req) => {
    const q = parse(ListQuery, req.query ?? {});
    const today = await businessDate(sql, deps, new Date());
    const from = q.from ?? q.to ?? today;
    const to = q.to ?? from;
    if (to < from) throw badRequest('结束日期不能早于开始日期');
    if (daysBetween(from, to) >= TECH_BOOKING_MAX_DAYS) throw badRequest(`一次最多查 ${TECH_BOOKING_MAX_DAYS} 天`);
    return readSnapshot(sql, (tx) => techBookingList(tx, deps, from, to));
  });
  app.post('/api/tech-bookings', { preHandler: op }, async (req) => createTechBooking(deps, req.body, ctxOf(req)));
  app.post('/api/tech-bookings/:id/step', { preHandler: op }, async (req) => stepTechBooking(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.post('/api/tech-bookings/:id/push-tech', { preHandler: op }, async (req) => pushTechBooking(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
}
