// CRM 房态流程优化 P04 需求 12「项目安排」（店主 2026-12-08，docs/CRM_ROOM_FLOW.md 第 10 节）：几位客人在一张表里一行一位填好，一次出单。
// 每一行就是房态中心的一次登记（挂账 + 派钟 + 占房，registerRoom 的两段 prepareRegister / finishRegister，核定人数、重房、预约冲突、
// 轮钟排位、点钟只派空闲的都照登记，不另设口径），全在同一个事务里：任何一行不过整批不出，错误写明第几行（details.row）。
//
// 加锁顺序（docs/LOCKING.md「房态中心」）：这一批所有房间的房态行（id 升序，openRooms）→ 这几位客人开着的登记单（id 升序）
//   → 逐行前半段（排队等房那一行）→ 这几位客人的来访（id 升序）→ 账单（id 升序）
//   → 逐行后半段（点钟的行先、轮钟的行后；技师队列在第一笔拿到、一直拿着 → 空间一行（共享锁）→ 钟单 → 技师状态 → 位置），
//   之后只插入登记单、房间事件与审计。
// 操作编号：整批一个（挂账一类 bill_post，指向第一行的来访），最后写下（写之前核对「确认作废」，作废先登记的整批回滚）；
// 每一行的挂账用由它算出来的固定编号（derivedKey），原样重提得到同一个结果。
// 店主 2026-12-10：轮钟此刻没有空闲、做得了的技师时不拦，那一行先开房候排（awaitTech，与单间登记的候排同一条路 registerAwaiting：
// 不挂账、不派钟，房间进「待排钟」，钟房补排技师后卡片上写技师）；候排的行稍后上钟、排在最后做（不拿技师队列）。
// 店主 2026-12-14（docs/CRM_ROOM_FLOW.md 第 51 节）：每一位可以填自己的开单员（行上的 sellerNo）；没填的照最下面那一个，那个也没填记登录账号。

import { z } from 'zod';
import { PRICE_TIERS } from '@shared/catalog';
import { normalizeTagCode } from '@shared/frontdesk';
import { MAX_ROOM_NOTE, MAX_SELLER_NO, ROOM_BATCH_MAX } from '@shared/room-center';
import { CALL_TYPES } from '@shared/technicians';
import type { Tx } from '../db';
import type { Deps, OpContext } from '../lib/context';
import { AppError, badRequest, conflict, notFound } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { parse, positiveCents } from '../lib/validate';
import { businessDate, derivedKey, hashRequest, lockVisits, runIdempotent, saveKey } from './frontdesk';
import { wakeGuestMassageWatchers } from './guest-massage-live';
import { lockBookingsForRoomTx } from './room-center-bookings';
import { openRefusalFor } from './room-center-cards';
import { finishRegister, openRooms, prepareRegister, RegisterInput, registerAwaiting, roomOf, type RegisterPlan } from './room-center-ops';

const BatchRow = z.object({
  tagCode: z.string('请填写手牌号'),
  spaceId: z.number('请选择房间').int().positive('请选择房间'),
  itemId: z.number('请选择项目').int().positive('请选择项目'),
  tier: z.enum(PRICE_TIERS, '档次不正确').optional(),
  quantity: z.number('请填写钟数').int('钟数要是整数').min(1, '钟数至少为 1').max(9, '一次最多 9 个钟').default(1),
  /** 候排的行不带 */
  technicianId: z.number('请选择技师').int().positive('请选择技师').optional(),
  callType: z.enum(CALL_TYPES, '上钟方式应为轮钟、点钟或扩钟'),
  /** 店主 2026-12-10：轮钟没人空时先开房候排（钟房补排技师）；不带时与以前的请求一样（摘要不变） */
  awaitTech: z.boolean().optional(),
  /** 店主 2026-12-16：关联的技师预约（已到店或待使用）；不带时与以前的请求一样（摘要不变） */
  bookingId: z.number('预约编号不正确').int().positive().optional(),
  overnight: z.boolean().default(false),
  /** 店主 2026-12-12：进的是有人在用、还没满的多人间，页面上确认过同房加人；不带时与以前的请求一样（摘要不变） */
  join: z.boolean().optional(),
  /** 店主 2026-12-12：房间是页面上「自动排房」排的，记进排房记录（与单间登记的 autoRoom 一样）；不带时与以前的请求一样（摘要不变） */
  autoRoom: z.boolean().optional(),
  /** 特殊情况：康美部员工手动二次确认后硬性安排到不支持房型（客房除外，自动排房禁用）。不带时与以前的请求一样（摘要不变） */
  overrideRoomFit: z.boolean().optional(),
  /** 康美养生 VIP 优先服务（迁移 1027）：候排加入 VIP 队列。不带时与以前的请求一样（摘要不变） */
  vip: z.boolean().optional(),
  /** 关联的对客按摩 APK 待排房单：同一事务内校验并标为已排房（arranged），防刷新或弱网丢失状态回写。不带时与以前的请求一样（摘要不变） */
  guestMassageOrderId: z.number('对客按摩单编号不正确').int().positive().optional(),
  /** 店主 2026-12-14：这一位自己的开单员工号，空着照这一批最下面的那一个（batch.sellerNo）；不带时与以前的请求一样（摘要不变） */
  sellerNo: z.string('开单员的工号不正确').trim().max(MAX_SELLER_NO, `工号最多 ${MAX_SELLER_NO} 位`).optional(),
  note: z.string().trim().max(MAX_ROOM_NOTE, `备注最多 ${MAX_ROOM_NOTE} 字`).default(''),
  expectedTotal: positiveCents('这一行的合计'),
});

export const BatchRegisterInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 开单员的工号：店主 2026-12-14 起选填，空着记这次登录的系统账号（与单间登记同一条，`sellerOf`）；某一位填了自己的（行上的 sellerNo）照那一位的 */
  sellerNo: z.string('开单员的工号不正确').trim().max(MAX_SELLER_NO, `工号最多 ${MAX_SELLER_NO} 位`).default(''),
  /** 这一批都「现在开始」或都「稍后上钟」（技师到房核对开着时只能稍后上钟） */
  start: z.enum(['now', 'later'], '请选择开始时间'),
  rows: z.array(z.unknown()).min(1, '至少填一行').max(ROOM_BATCH_MAX, `一次最多安排 ${ROOM_BATCH_MAX} 位，多的分两批出单`),
});

/**
 * 这一行出错：错误前面写上第几位（页面上一列一位，第二份文档 P03），details.row 给页面定位（业务错误照原来的码与状态）。
 * refine：先改说法（康美部的账户被拦时不写预约与房里客人，RF116），再写第几位
 */
async function atRow<T>(i: number, fn: () => T | Promise<T>, refine: (e: unknown) => unknown = (e) => e): Promise<T> {
  try {
    return await fn();
  } catch (raw) {
    const e = refine(raw);
    if (e instanceof AppError) throw new AppError(e.status, e.code, `第 ${i + 1} 位：${e.message}`, { ...e.details, row: i + 1 });
    throw e;
  }
}

type Row = { spaceId: number; input: z.infer<typeof RegisterInput>; guestMassageOrderId?: number; key: string; requestHash: string };

/** 每一行照登记的请求核对（手牌格式、项目、技师、合计）；同一张手牌只能占一行（同房加人在 dispatchOrder 里按派的先后定） */
async function parseRows(batch: z.infer<typeof BatchRegisterInput>): Promise<Row[]> {
  const rows: Row[] = [];
  const seen = new Map<string, number>();
  const seenBookings = new Map<number, number>();
  const seenGuestMassage = new Map<number, number>();
  for (const [i, raw] of batch.rows.entries()) {
    rows.push(
      await atRow(i, () => {
        const r = parse(BatchRow, raw);
        const tag = normalizeTagCode(r.tagCode);
        const dup = seen.get(tag);
        if (dup !== undefined) throw badRequest(`手牌 ${tag} 和第 ${dup + 1} 位重复：一位客人一列`, { field: 'tagCode' });
        seen.set(tag, i);
        if (r.bookingId !== undefined) {
          const dupB = seenBookings.get(r.bookingId);
          if (dupB !== undefined) throw badRequest(`同一张技师预约和第 ${dupB + 1} 位重复：一张预约只能派一钟`, { field: 'bookingId' });
          seenBookings.set(r.bookingId, i);
        }
        if (r.guestMassageOrderId !== undefined) {
          const dupG = seenGuestMassage.get(r.guestMassageOrderId);
          if (dupG !== undefined) throw badRequest(`同一笔对客按摩单和第 ${dupG + 1} 位重复`, { field: 'guestMassageOrderId' });
          seenGuestMassage.set(r.guestMassageOrderId, i);
        }
        const key = derivedKey(batch.clientKey, `room-batch:${i}`);
        const { spaceId, sellerNo: own, guestMassageOrderId, ...rest } = r;
        // 这一位自己填的开单员（空的当没填）进这一行的摘要；没填的行摘要与以前一样
        const mine = own ? { sellerNo: own } : {};
        const gm = guestMassageOrderId === undefined ? {} : { guestMassageOrderId };
        const input = parse(RegisterInput, {
          ...rest,
          clientKey: key,
          sellerNo: own || batch.sellerNo,
          // 候排的补排技师、技师到房以后才开始（与单间登记的候排一样），这一批「现在开始」也不例外
          start: rest.awaitTech ? 'later' : batch.start,
        });
        return { spaceId, input, guestMassageOrderId, key, requestHash: hashRequest({ op: 'room_batch_row', batch: batch.clientKey, row: i, spaceId, ...rest, ...mine, ...gm }) };
      }),
    );
  }
  return rows;
}

/**
 * 派的先后：点钟的行先、轮钟的行后、候排的最后（各按行的先后），点名的技师不会先被轮钟派走；页面照同样的先后算轮钟派给谁。
 * 同一间房先派的那一行开房，后派的按同房加人——不按行的先后：轮钟的行写在点钟的前面时，是点钟的那一行先进房。
 * 页面上确认过同房加人的行（店主 2026-12-12：有人在用、还没满的多人间）本来就按同房加人；没确认的进有人的房照旧拒绝（ROOM_IN_USE）
 */
const dispatchRank = (r: Row) => (r.input.awaitTech ? 2 : r.input.callType === 'rotation' ? 1 : 0);
function dispatchOrder(rows: Row[]): number[] {
  const order = [...rows.keys()].sort((x, y) => dispatchRank(rows[x]!) - dispatchRank(rows[y]!) || x - y);
  const entered = new Set<number>();
  for (const i of order) {
    const r = rows[i]!;
    r.input = { ...r.input, join: r.input.join || entered.has(r.spaceId) };
    entered.add(r.spaceId);
  }
  return order;
}

/** 这几位客人开着的登记单（休息大厅床位上做完的那种会在登记时收尾）：逐行核对以前先按 id 升序锁住 */
async function lockOpenRegistrations(tx: Tx, tags: string[]) {
  await tx`
    SELECT r.id FROM room_registrations r JOIN visits v ON v.id = r.visit_id JOIN hand_tags h ON h.id = v.tag_id
    WHERE h.code IN ${tx(tags)} AND h.store_id = ${currentStoreId()} AND v.status = 'open' AND r.status = 'open'
    ORDER BY r.id FOR UPDATE OF r`;
}

const sellerText = (p: RegisterPlan) => `${p.seller.no} ${p.seller.name}`;

/** 「项目安排」一次出单：整批在一个事务里，任何一行不过都不出；返回出了几单 */
export async function registerBatch(deps: Deps, raw: unknown, ctx: OpContext): Promise<number> {
  const batch = parse(BatchRegisterInput, raw);
  const rows = await parseRows(batch);
  const order = dispatchOrder(rows);
  const { clientKey: key, ...payload } = batch;
  const requestHash = hashRequest({ op: 'room_batch_register', ...payload });
  let wokeGuestMassage = false;
  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const today = await businessDate(tx, deps, at);
    // 加锁顺序：若这一批有关联的技师预约，在锁房态行之前先按 id 升序锁住 bookings 行
    const lockedBookings = await lockBookingsForRoomTx(
      tx,
      rows.map((r) => r.input.bookingId),
    );
    const opened = await openRooms(tx, today, [...new Set(rows.map((r) => r.spaceId))]);
    await lockOpenRegistrations(
      tx,
      rows.map((r) => r.input.tagCode),
    );
    const plans: RegisterPlan[] = [];
    for (const [i, r] of rows.entries()) {
      const batchBefore = plans.filter((p) => p.spaceId === r.spaceId).map((p) => p.visitId);
      // 房间的说法要房号：openRooms 已经读到这一批的房（没有这间的 prepareRegister 自己报「房间不存在」）
      const label = opened.facts.has(r.spaceId) ? roomOf(opened, r.spaceId).label : '';
      plans.push(await atRow(i, () => prepareRegister(tx, deps, { spaceId: r.spaceId, input: r.input, opened, at, ctx, batchBefore }), openRefusalFor(ctx.actor, label)));
    }
    // 来访、账单按 id 升序先锁好：逐行挂账时（技师队列锁已在手里）不再按行的先后去等它们
    const visits = await lockVisits(
      tx,
      plans.map((p) => p.visitId),
    );
    const billIds = [...new Set([...visits.values()].map((v) => Number(v.billId)))].sort((a, b) => a - b);
    await tx`SELECT id FROM bills WHERE id IN ${tx(billIds)} ORDER BY id FOR UPDATE`;
    // 若关联了包房按摩待排房单：在锁账单之后、锁技师队列之前按 id 升序锁住（与钟房 2 分钟撤销同序），核对归属与状态并同事务标为已排房
    const gmEntries = rows.map((r, i) => ({ i, orderId: r.guestMassageOrderId, plan: plans[i]! })).filter((x): x is { i: number; orderId: number; plan: RegisterPlan } => x.orderId !== undefined);
    const verifiedGmRows = new Set<number>();
    if (gmEntries.length) {
      const store = currentStoreId();
      const gmIds = gmEntries.map((x) => x.orderId).sort((a, b) => a - b);
      const gmRows = await tx<{ id: number; status: string; visitId: number; technicianId: number }[]>`
        SELECT id::int AS id, status, visit_id::int AS visit_id, technician_id::int AS technician_id
        FROM guest_massage_orders WHERE id IN ${tx(gmIds)} AND store_id = ${store} ORDER BY id FOR UPDATE`;
      const gmById = new Map(gmRows.map((g) => [g.id, g]));
      for (const e of gmEntries) {
        await atRow(e.i, async () => {
          const g = gmById.get(e.orderId);
          if (!g) throw notFound('关联的对客按摩单不存在，请刷新后重试');
          if (g.visitId !== e.plan.visitId) throw conflict('ORDER_VISIT_MISMATCH', '关联的对客按摩单与当前手牌客人不一致，请刷新核对');
          if (g.status === 'cancelled') throw conflict('ORDER_NOT_PENDING', '这笔对客按摩单已被取消，不能再排房，请刷新后重试');
          if (g.status !== 'pending') throw conflict('ORDER_NOT_PENDING', '这笔对客按摩单已经处理过了，请刷新核对，勿重复排房');
          await tx`
            UPDATE guest_massage_orders
            SET status = 'arranged', arranged_space_id = ${e.plan.spaceId}, arranged_by = ${ctx.actor.id}, arranged_at = ${at},
                acked_by = coalesce(acked_by, ${ctx.actor.id}), acked_at = coalesce(acked_at, ${at})
            WHERE id = ${g.id}`;
          await auditOp(tx, ctx, {
            action: 'guest_massage_order_arranged',
            targetType: 'visit',
            targetId: g.visitId,
            detail: { orderId: g.id, arrangedSpaceId: e.plan.spaceId },
            businessDate: today,
          });
          if (e.plan.input.technicianId === g.technicianId) verifiedGmRows.add(e.i);
          wokeGuestMassage = true;
        });
      }
    }
    // 按派的先后（dispatchOrder）：轮钟按此刻的排位派给空闲的（页面照同样的先后算好给人核对）；候排的只开房、写登记单
    for (const i of order) {
      const r = rows[i]!;
      const p = plans[i]!;
      await atRow(
        i,
        () =>
          r.input.awaitTech
            ? registerAwaiting(tx, {
                input: p.input,
                key: r.key,
                requestHash: r.requestHash,
                x: p.x,
                spaceId: p.spaceId,
                visitId: p.visitId,
                seller: p.seller,
                at,
                today,
                ctx,
                rules: p.rules,
                roomFitOverride: p.roomFitOverride,
              })
            : finishRegister(tx, deps, p, { key: r.key, requestHash: r.requestHash, at, today, ctx, lockedBookings, allowBusyDesignated: verifiedGmRows.has(i) }),
        openRefusalFor(ctx.actor, p.x.label),
      );
    }
    await saveKey(tx, key, 'bill_post', requestHash, plans[0]!.visitId, ctx.actor.id);
    const detail = {
      count: plans.length,
      // 每一位可以有自己的开单员（店主 2026-12-14）：这里写这一批出现过的几位，每一行另写自己的
      seller: [...new Set(plans.map(sellerText))].join('、'),
      start: batch.start,
      rows: plans.map((p, i) => ({
        row: i + 1,
        room: p.x.label,
        tag: p.input.tagCode,
        seller: sellerText(p),
        itemId: p.input.itemId,
        ...(p.input.awaitTech ? { awaitTech: true } : { technicianId: p.input.technicianId }),
        ...(p.roomFitOverride ? { roomFitOverride: p.roomFitOverride } : {}),
        callType: p.input.callType,
      })),
    };
    await auditOp(tx, ctx, { action: 'room_center_batch_register', targetType: 'space', targetId: plans[0]!.spaceId, detail, businessDate: today });
    return plans[0]!.visitId;
  });
  if (wokeGuestMassage) wakeGuestMassageWatchers();
  return rows.length;
}
