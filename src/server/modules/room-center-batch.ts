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

import { z } from 'zod';
import { PRICE_TIERS } from '@shared/catalog';
import { normalizeTagCode } from '@shared/frontdesk';
import { MAX_ROOM_NOTE, MAX_SELLER_NO, ROOM_BATCH_MAX } from '@shared/room-center';
import { CALL_TYPES } from '@shared/technicians';
import type { Tx } from '../db';
import { writeAudit } from '../lib/audit';
import type { Deps, OpContext } from '../lib/context';
import { AppError, badRequest } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';
import { parse, positiveCents } from '../lib/validate';
import { businessDate, derivedKey, hashRequest, lockVisits, runIdempotent, saveKey } from './frontdesk';
import { finishRegister, openRooms, prepareRegister, RegisterInput, registerAwaiting, type RegisterPlan } from './room-center-ops';

const BatchRow = z.object({
  tagCode: z.string('请填写手牌号'),
  spaceId: z.number('请选择房间').int().positive('请选择房间'),
  itemId: z.number('请选择项目').int().positive('请选择项目'),
  tier: z.enum(PRICE_TIERS, '档次不正确').optional(),
  quantity: z.number('请填写钟数').int('钟数要是整数').min(1, '钟数至少为 1').max(9, '一次最多 9 个钟').default(1),
  /** 候排的行不带 */
  technicianId: z.number('请选择技师').int().positive('请选择技师').optional(),
  callType: z.enum(CALL_TYPES, '上钟方式应为点钟或轮钟'),
  /** 店主 2026-12-10：轮钟没人空时先开房候排（钟房补排技师）；不带时与以前的请求一样（摘要不变） */
  awaitTech: z.boolean().optional(),
  overnight: z.boolean().default(false),
  /** 店主 2026-12-12：进的是有人在用、还没满的多人间，页面上确认过同房加人；不带时与以前的请求一样（摘要不变） */
  join: z.boolean().optional(),
  /** 店主 2026-12-12：房间是页面上「自动排房」排的，记进排房记录（与单间登记的 autoRoom 一样）；不带时与以前的请求一样（摘要不变） */
  autoRoom: z.boolean().optional(),
  note: z.string().trim().max(MAX_ROOM_NOTE, `备注最多 ${MAX_ROOM_NOTE} 字`).default(''),
  expectedTotal: positiveCents('这一行的合计'),
});

export const BatchRegisterInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  sellerNo: z.string('请填写出单员的工号').trim().min(1, '请填写出单员的工号').max(MAX_SELLER_NO, `工号最多 ${MAX_SELLER_NO} 位`),
  /** 这一批都「现在开始」或都「稍后上钟」（技师到房核对开着时只能稍后上钟） */
  start: z.enum(['now', 'later'], '请选择开始时间'),
  rows: z.array(z.unknown()).min(1, '至少填一行').max(ROOM_BATCH_MAX, `一次最多安排 ${ROOM_BATCH_MAX} 位，多的分两批出单`),
});

/** 这一行出错：错误前面写上第几位（页面上一列一位，第二份文档 P03），details.row 给页面定位（业务错误照原来的码与状态） */
async function atRow<T>(i: number, fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof AppError) throw new AppError(e.status, e.code, `第 ${i + 1} 位：${e.message}`, { ...e.details, row: i + 1 });
    throw e;
  }
}

type Row = { spaceId: number; input: z.infer<typeof RegisterInput>; key: string; requestHash: string };

/** 每一行照登记的请求核对（手牌格式、项目、技师、合计）；同一张手牌只能占一行（同房加人在 dispatchOrder 里按派的先后定） */
async function parseRows(batch: z.infer<typeof BatchRegisterInput>): Promise<Row[]> {
  const rows: Row[] = [];
  const seen = new Map<string, number>();
  for (const [i, raw] of batch.rows.entries()) {
    rows.push(
      await atRow(i, () => {
        const r = parse(BatchRow, raw);
        const tag = normalizeTagCode(r.tagCode);
        const dup = seen.get(tag);
        if (dup !== undefined) throw badRequest(`手牌 ${tag} 和第 ${dup + 1} 位重复：一位客人一列`, { field: 'tagCode' });
        seen.set(tag, i);
        const key = derivedKey(batch.clientKey, `room-batch:${i}`);
        const { spaceId, ...rest } = r;
        const input = parse(RegisterInput, {
          ...rest,
          clientKey: key,
          sellerNo: batch.sellerNo,
          // 候排的补排技师、技师到房以后才开始（与单间登记的候排一样），这一批「现在开始」也不例外
          start: rest.awaitTech ? 'later' : batch.start,
        });
        return { spaceId, input, key, requestHash: hashRequest({ op: 'room_batch_row', batch: batch.clientKey, row: i, spaceId, ...rest }) };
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

/** 「项目安排」一次出单：整批在一个事务里，任何一行不过都不出；返回出了几单 */
export async function registerBatch(deps: Deps, raw: unknown, ctx: OpContext): Promise<number> {
  const batch = parse(BatchRegisterInput, raw);
  const rows = await parseRows(batch);
  const order = dispatchOrder(rows);
  const { clientKey: key, ...payload } = batch;
  const requestHash = hashRequest({ op: 'room_batch_register', ...payload });
  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const today = await businessDate(tx, deps, at);
    const opened = await openRooms(tx, today, [...new Set(rows.map((r) => r.spaceId))]);
    await lockOpenRegistrations(
      tx,
      rows.map((r) => r.input.tagCode),
    );
    const plans: RegisterPlan[] = [];
    for (const [i, r] of rows.entries()) {
      const batchBefore = plans.filter((p) => p.spaceId === r.spaceId).map((p) => p.visitId);
      plans.push(await atRow(i, () => prepareRegister(tx, deps, { spaceId: r.spaceId, input: r.input, opened, at, ctx, batchBefore })));
    }
    // 来访、账单按 id 升序先锁好：逐行挂账时（技师队列锁已在手里）不再按行的先后去等它们
    const visits = await lockVisits(
      tx,
      plans.map((p) => p.visitId),
    );
    const billIds = [...new Set([...visits.values()].map((v) => Number(v.billId)))].sort((a, b) => a - b);
    await tx`SELECT id FROM bills WHERE id IN ${tx(billIds)} ORDER BY id FOR UPDATE`;
    // 按派的先后（dispatchOrder）：轮钟按此刻的排位派给空闲的（页面照同样的先后算好给人核对）；候排的只开房、写登记单
    for (const i of order) {
      const r = rows[i]!;
      const p = plans[i]!;
      await atRow(i, () =>
        r.input.awaitTech
          ? registerAwaiting(tx, { input: p.input, key: r.key, requestHash: r.requestHash, x: p.x, spaceId: p.spaceId, visitId: p.visitId, seller: p.seller, at, today, ctx, rules: p.rules })
          : finishRegister(tx, deps, p, { key: r.key, requestHash: r.requestHash, at, today, ctx }),
      );
    }
    await saveKey(tx, key, 'bill_post', requestHash, plans[0]!.visitId, ctx.actor.id);
    const detail = {
      count: plans.length,
      seller: `${plans[0]!.seller.no} ${plans[0]!.seller.name}`,
      start: batch.start,
      rows: plans.map((p, i) => ({
        row: i + 1,
        room: p.x.label,
        tag: p.input.tagCode,
        itemId: p.input.itemId,
        ...(p.input.awaitTech ? { awaitTech: true } : { technicianId: p.input.technicianId }),
        callType: p.input.callType,
      })),
    };
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'room_center_batch_register', targetType: 'space', targetId: plans[0]!.spaceId, detail, ip: ctx.ip, businessDate: today });
    return plans[0]!.visitId;
  });
  return rows.length;
}
