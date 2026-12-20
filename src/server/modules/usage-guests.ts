// 房间价格表 5e-3b（店主 2026-12-16 JG8，docs/ROOM_PRICE_TABLE.md 第 4.5 节、第 8 节第 6 条）：电竞房、拼豆房按人按小时。
//   · 门店打开「新房费计价」以后、价格表那一行是「按人按小时」的房：一间一张使用单，开单的那位是第一段、默认付费人；
//     别的手牌「加人」登记进来各记一段（从登记起算），「移出」停（迁移 1009 的 space_usage_guests）；
//   · 房费按人一段一行（@shared/room-price-plan 的按人按小时）：5e-3b-2（JG44）起手牌上有门票的挂他自己、按他自己的门票随票结，没门票的照价挂付费人（usage-guest-charges.ts）；付费人能改；
//   · 结账：没门票的同伴自动移出、不拦；带门票的同伴先「移出」挂上自己那一段（USAGE_GUEST_UNCHARGED）；付费人照旧要先结束或换付费人（USAGE_UNCHARGED）；
//   · 一张手牌同时只在一台休闲娱乐里（沿用 8.3.47 休1：加人也算）。
// 加人、移出、换付费人带操作编号（usage_guest，结果待确认照前台），作废要房间操作的权限。
// 锁顺序（docs/LOCKING.md「派对房等的使用单」）：来访（id 升序，FOR NO KEY UPDATE）→ 使用单一行（FOR UPDATE）→ 这一单的几段（FOR UPDATE）→ 位置，
// 与开单（来访 → 空间 → 位置）、结束（来访 → 账单 → 使用单）、结账（来访 → 账单 → 使用单）同一个方向。
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { normalizeTagCode, TAG_CODE_PATTERN } from '@shared/frontdesk';
import type { UsageGuestView } from '@shared/usages';
import type { RoomPricePlanFull } from '@shared/room-price-plan';
import type { Db, Tx } from '../db';
import { guard } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';
import { idParam, parse } from '../lib/validate';
import { assertVisitWritable, businessDate, hashRequest, runIdempotent, saveKey } from './frontdesk/index';
import { leaveUsages, locateUsage } from './locations';
import { leisureExclusiveTypesOf } from './play-pass-data';
import { getUsage, loadUsageRules } from './usages';
import { bandsOf, chargeBandsTx, lockBandBills } from './usage-guest-charges';

/** 开单时插第一段（开单的事务里，来访、空间已锁） */
export async function addGuestTx(tx: Tx, a: { usageId: number; visitId: number; payer: boolean; at: Date; staffId: number }): Promise<void> {
  await tx`
    INSERT INTO space_usage_guests (usage_id, visit_id, payer, joined_at, joined_by)
    VALUES (${a.usageId}, ${a.visitId}, ${a.payer}, ${a.at}, ${a.staffId})`;
}

/** 这几张使用单里每张手牌的一段（按登记先后）。只读 */
export async function guestsOf(db: Db, usageIds: readonly number[]): Promise<Map<number, UsageGuestView[]>> {
  const out = new Map<number, UsageGuestView[]>();
  if (!usageIds.length) return out;
  const rows = await db<(Omit<UsageGuestView, 'joinedAt' | 'leftAt'> & { usageId: number; joinedAt: Date; leftAt: Date | null })[]>`
    SELECT g.usage_id, g.visit_id, h.code AS tag_code, g.payer, g.joined_at, g.left_at
    FROM space_usage_guests g JOIN visits v ON v.id = g.visit_id JOIN hand_tags h ON h.id = v.tag_id
    WHERE g.usage_id IN ${db([...new Set(usageIds)])} ORDER BY g.usage_id, g.joined_at, g.id`;
  for (const r of rows) {
    const list = out.get(Number(r.usageId)) ?? [];
    list.push({ visitId: Number(r.visitId), tagCode: r.tagCode, payer: r.payer, joinedAt: new Date(r.joinedAt).toISOString(), leftAt: r.leftAt ? new Date(r.leftAt).toISOString() : null });
    out.set(Number(r.usageId), list);
  }
  return out;
}

/** 结束使用、撤单：还没停的几段都停在 at（使用单已锁） */
export async function closeGuestsTx(tx: Tx, usageId: number, kind: 'end' | 'cancel', at: Date, staffId: number): Promise<void> {
  await tx`
    UPDATE space_usage_guests SET left_at = greatest(joined_at, ${at}), left_by = ${staffId}, left_kind = ${kind}
    WHERE usage_id = ${usageId} AND left_at IS NULL`;
}

/** 这张使用单的付费人（还在的那一段）；不是按人按小时的为 null */
export async function payerOf(db: Db, usageId: number): Promise<number | null> {
  const [p] = await db<{ visitId: number }[]>`SELECT visit_id FROM space_usage_guests WHERE usage_id = ${usageId} AND payer AND left_at IS NULL`;
  return p ? Number(p.visitId) : null;
}

/**
 * 结账、撤销来访前（调用方已锁这几位客人的来访、账单）：这几位在别人付费的按人按小时使用单里的那一段自动移出（结账）或停掉（撤销来访），不拦；
 * 5e-3b-2（JG44）：结账时手牌上有门票的同伴那一段记在他自己的手牌上，要先在房态「移出」把房费挂上（USAGE_GUEST_UNCHARGED），与付费人要先结束一样；
 * 没门票的照旧自动移出，那一段结束时照价挂付费人。返回这几位是付费人、还开着的按人按小时使用单（结账要先结束或换付费人）
 */
export async function leaveGuestsOfVisitsTx(tx: Tx, visitIds: number[], kind: 'checkout' | 'visit_cancel', c: { at: Date; staffId: number }): Promise<{ payerUsageIds: number[] }> {
  if (!visitIds.length) return { payerUsageIds: [] };
  const rows = await tx<{ id: number; usageId: number; visitId: number; payer: boolean; spaceId: number; spaceCode: string; tagCode: string; ticket: boolean }[]>`
    SELECT g.id, g.usage_id, g.visit_id, g.payer, u.space_id, sp.code AS space_code, h.code AS tag_code, v.ticket_type_id IS NOT NULL AS ticket
    FROM space_usage_guests g JOIN space_usages u ON u.id = g.usage_id JOIN spaces sp ON sp.id = u.space_id
      JOIN visits v ON v.id = g.visit_id JOIN hand_tags h ON h.id = v.tag_id
    WHERE g.visit_id IN ${tx(visitIds)} AND g.left_at IS NULL AND u.status = 'open' ORDER BY g.usage_id, g.id FOR UPDATE OF g`;
  const own = kind === 'checkout' ? rows.filter((r) => !r.payer && r.ticket) : [];
  if (own.length) {
    throw conflict('USAGE_GUEST_UNCHARGED', `${own.map((r) => `手牌 ${r.tagCode} 在 ${r.spaceCode}`).join('、')} 按人计时，房费记在这张手牌上：请先在房态这间房回车「移出」把房费挂上，再结账`, {
      usageIds: [...new Set(own.map((r) => Number(r.usageId)))],
    });
  }
  const leaving = rows.filter((r) => !r.payer);
  if (leaving.length) {
    await tx`
      UPDATE space_usage_guests SET left_at = greatest(joined_at, ${c.at}), left_by = ${c.staffId}, left_kind = 'checkout'
      WHERE id IN ${tx(leaving.map((r) => r.id))}`;
    await leaveUsages(
      tx,
      leaving.map((r) => ({ id: Number(r.usageId), visitId: Number(r.visitId), spaceId: Number(r.spaceId) })),
      c,
    );
  }
  return { payerUsageIds: rows.filter((r) => r.payer).map((r) => Number(r.usageId)) };
}

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');
const TAG_REQUIRED = '请填写要加进来的客人的手牌号';
export const JoinGuestInput = z.object({
  clientKey,
  tagCode: z
    .string(TAG_REQUIRED)
    .transform((v) => normalizeTagCode(v))
    .pipe(z.string().min(1, TAG_REQUIRED).regex(TAG_CODE_PATTERN, '牌号格式不正确（例如 A023、1088）')),
});
export const GuestActionInput = z.object({ clientKey, visitId: z.number('请选择是哪一位客人').int().positive('请选择是哪一位客人') });

export type GuestOp = 'join' | 'leave' | 'payer' | 'payer_leave';
const OP_TEXT: Record<GuestOp, string> = { join: '加人', leave: '移出', payer: '换付费人', payer_leave: '付费人先走' };

/** 锁这一张按人按小时的使用单（来访已锁），读这一单还在的几段 */
async function lockPersonUsage(tx: Tx, usageId: number) {
  const [u] = await tx<{ id: number; usageNo: string; status: string; spaceId: number; spaceCode: string; businessType: string; capacity: number | null; person: boolean; plan: RoomPricePlanFull }[]>`
    SELECT u.id, u.usage_no, u.status, u.space_id, sp.code AS space_code, sp.business_type, sp.capacity, (u.price->'plan'->>'mode') = 'person' AS person, u.price->'plan' AS plan
    FROM space_usages u JOIN spaces sp ON sp.id = u.space_id WHERE u.id = ${usageId} AND u.store_id = ${currentStoreId()} FOR UPDATE OF u`;
  if (!u) throw notFound('使用单不存在');
  if (u.status !== 'open') throw conflict('USAGE_CLOSED', `使用单 ${u.usageNo}（${u.spaceCode}）已经结束或撤单，请刷新`);
  if (!u.person) throw unprocessable('USAGE_NOT_PERSON', `${u.spaceCode} 不是按人按小时收的：一间一张手牌，不用加人`);
  const guests = await tx<{ id: number; visitId: number; payer: boolean }[]>`
    SELECT id, visit_id, payer FROM space_usage_guests WHERE usage_id = ${usageId} AND left_at IS NULL ORDER BY id FOR UPDATE`;
  return { u, guests };
}

/** 加人、移出、换付费人（带操作编号；ref 是这张使用单） */
export async function usageGuestOp(deps: Deps, usageId: number, op: GuestOp, raw: unknown, ctx: OpContext) {
  const input = op === 'join' ? parse(JoinGuestInput, raw) : parse(GuestActionInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: `usage_guest_${op}`, usageId, ...payload });
  await runIdempotent(deps, { key, opType: 'usage_guest', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    // ① 来访：加人的那位、移出的那位、换付费人的新旧两位（id 升序；与结账同一个方向，先来访后使用单）
    let visitId: number;
    if ('tagCode' in payload) {
      const [v] = await tx<{ id: number }[]>`
        SELECT v.id FROM visits v JOIN hand_tags t ON t.id = v.tag_id WHERE t.code = ${payload.tagCode} AND v.status = 'open' AND t.store_id = ${currentStoreId()}`;
      if (!v) throw conflict('TAG_NOT_IN_STORE', `手牌 ${payload.tagCode} 没有在店客人，请核对牌号；客人要先在前台接待、买门票`);
      visitId = Number(v.id);
    } else visitId = payload.visitId;
    const [peekPayer] = await tx<{ visitId: number }[]>`SELECT visit_id FROM space_usage_guests WHERE usage_id = ${usageId} AND payer AND left_at IS NULL`;
    const visitIds = [...new Set([visitId, ...((op === 'payer' || op === 'payer_leave') && peekPayer ? [Number(peekPayer.visitId)] : [])])].sort((a, b) => a - b);
    const locked = await tx<{ id: number; status: string; visitNo: string; ticket: boolean; billId: number; billLockedAt: Date | null }[]>`
      SELECT id, status, visit_no, ticket_type_id IS NOT NULL AS ticket, bill_id, bill_locked_at
      FROM visits WHERE id IN ${tx(visitIds)} AND store_id = ${currentStoreId()} ORDER BY id FOR NO KEY UPDATE`;
    const me = locked.find((v) => Number(v.id) === visitId);
    if (!me) throw notFound('客人不存在，请刷新');
    // 5e-3b-2（JG44）：带门票的移出时他那一段挂到他自己的手牌账单上——先锁账单（来访 → 账单 → 使用单）
    const ownBill = op === 'leave' && me.status === 'open' && me.ticket ? await lockBandBills(tx, [{ ...me, id: visitId }]) : null;
    if (op !== 'leave' && me.status !== 'open') throw conflict('VISIT_CLOSED', `来访 ${me.visitNo} 已经结账或撤销，请刷新`);
    if (op === 'join') await assertVisitWritable(tx, visitId, (payload as { tagCode: string }).tagCode);
    // 付费人先走（请客的人先走）：他自己那段结到现在挂他——先锁他的账单（来访 → 账单 → 使用单）
    const leaver = op === 'payer_leave' && peekPayer ? locked.find((v) => Number(v.id) === Number(peekPayer.visitId)) : undefined;
    if (op === 'payer_leave' && !leaver) throw conflict('GUEST_NOT_IN', '这一单现在没有付费人，请刷新');
    if (leaver && leaver.status !== 'open') throw conflict('VISIT_CLOSED', `来访 ${leaver.visitNo} 已经结账或撤销，请刷新`);
    const leaverBill = leaver ? await lockBandBills(tx, [{ ...leaver, id: Number(leaver.id) }]) : null;
    // ② 使用单与这一单还在的几段
    const { u, guests } = await lockPersonUsage(tx, usageId);
    let charged: { amount: number } | null = null;
    const mine = guests.find((g) => Number(g.visitId) === visitId);
    if (op === 'join') {
      if (mine) throw conflict('GUEST_ALREADY_IN', `这张手牌已经在 ${u.spaceCode} 里了`);
      if (u.capacity !== null && Number(u.capacity) > 0 && guests.length >= Number(u.capacity)) {
        throw conflict('ROOM_FULL', `${u.spaceCode} 核定 ${u.capacity} 人，已经登记了 ${guests.length} 位：请换一间`);
      }
      // 一张手牌同时只在一台休闲娱乐里（8.3.47 休1；台位与按人按小时房型互通，自己开的、加进别人那一台的都算；付费人先走后不再占原房）
      const leisure = await leisureExclusiveTypesOf(tx, (await loadUsageRules(tx)).leisureTypes ?? []);
      const [busy] = await tx<{ spaceCode: string }[]>`
        SELECT sp.code AS space_code FROM space_usages x JOIN spaces sp ON sp.id = x.space_id
        WHERE x.status = 'open' AND x.id <> ${usageId}
          AND (${leisure.length ? tx`sp.business_type IN ${tx(leisure)} OR` : tx``} (x.price->'plan'->>'mode') = 'person')
          AND (
            EXISTS (SELECT 1 FROM space_usage_guests g WHERE g.usage_id = x.id AND g.visit_id = ${visitId} AND g.left_at IS NULL)
            OR (x.visit_id = ${visitId} AND NOT EXISTS (SELECT 1 FROM space_usage_guests g WHERE g.usage_id = x.id))
          )
        LIMIT 1`;
      if (busy) throw conflict('TAG_USAGE_OPEN', `这张手牌已经在用一台了（${busy.spaceCode}），先移出或结束那一台`);
      await addGuestTx(tx, { usageId, visitId, payer: false, at, staffId: ctx.actor.id });
      await locateUsage(tx, visitId, Number(u.spaceId), usageId, { at, staffId: ctx.actor.id });
    } else if (op === 'leave') {
      if (!mine) throw conflict('GUEST_NOT_IN', `这位客人已经不在 ${u.spaceCode} 里了，请刷新`);
      if (mine.payer) throw conflict('GUEST_IS_PAYER', `这位是付费人：先换别人付，再移出；或直接结束使用`);
      await tx`UPDATE space_usage_guests SET left_at = greatest(joined_at, ${at}), left_by = ${ctx.actor.id}, left_kind = 'leave' WHERE id = ${mine.id}`;
      await leaveUsages(tx, [{ id: usageId, visitId, spaceId: Number(u.spaceId) }], { at, staffId: ctx.actor.id });
      if (ownBill) {
        const payer = guests.find((g) => g.payer);
        charged = await chargeBandsTx(tx, {
          usage: { id: usageId, spaceCode: u.spaceCode, businessType: u.businessType },
          plan: u.plan,
          bands: (await bandsOf(tx, usageId)).filter((b) => b.id === Number(mine.id)),
          payerVisitId: payer ? Number(payer.visitId) : visitId,
          bills: ownBill,
          at,
          date: await businessDate(tx, deps, at),
          key,
          staffId: ctx.actor.id,
        });
      }
    } else if (op === 'payer_leave') {
      const old = guests.find((g) => g.payer);
      if (!old || Number(old.visitId) !== Number(leaver!.id)) throw conflict('USAGE_PAYER_MOVED', `${u.spaceCode} 刚换了付费人，请刷新`);
      if (!mine) throw conflict('GUEST_NOT_IN', `这位客人不在 ${u.spaceCode} 里：新付费人要是房里还在的客人`);
      if (mine.payer) throw conflict('GUEST_IS_PAYER', '先走的就是这一位：请选房里另一位接着付');
      const leaverId = Number(old.visitId);
      // 他这一段停在现在、不再是付费人；新付费人接着付（没门票的那几段——还在的、已经先走的——整段留给结束时的付费人，不切开、不多收起开价）
      await tx`UPDATE space_usage_guests SET left_at = greatest(joined_at, ${at}), left_by = ${ctx.actor.id}, left_kind = 'leave', payer = false WHERE id = ${old.id}`;
      await tx`UPDATE space_usage_guests SET payer = true WHERE id = ${mine.id}`;
      await leaveUsages(tx, [{ id: usageId, visitId: leaverId, spaceId: Number(u.spaceId) }], { at, staffId: ctx.actor.id });
      charged = await chargeBandsTx(tx, {
        usage: { id: usageId, spaceCode: u.spaceCode, businessType: u.businessType },
        plan: u.plan,
        // 店主 2026-12-17 定（JG49）：先走的只结他自己那段；别人的段（还在的、已经先走没门票的）结束时挂当时的付费人
        bands: (await bandsOf(tx, usageId)).filter((b) => !b.charged && b.leftAt !== null && b.visitId === leaverId),
        payerVisitId: leaverId,
        bills: leaverBill!,
        at,
        date: await businessDate(tx, deps, at),
        key,
        staffId: ctx.actor.id,
      });
    } else {
      if (!mine) throw conflict('GUEST_NOT_IN', `这位客人不在 ${u.spaceCode} 里：付费人要是房里登记着的客人`);
      if (mine.payer) throw conflict('GUEST_IS_PAYER', '这位已经是付费人了');
      await tx`UPDATE space_usage_guests SET payer = false WHERE usage_id = ${usageId} AND payer AND left_at IS NULL`;
      await tx`UPDATE space_usage_guests SET payer = true WHERE id = ${mine.id}`;
    }
    const date = await businessDate(tx, deps, at);
    await saveKey(tx, key, 'usage_guest', requestHash, usageId, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'usage_guest',
      targetType: 'space_usage',
      targetId: usageId,
      detail: { action: OP_TEXT[op], usageNo: u.usageNo, space: u.spaceCode, visitId, ...(charged ? { fee: charged.amount } : {}) },
      ip: ctx.ip,
      businessDate: date,
    });
    return usageId;
  });
  return getUsage(deps.sql, usageId);
}

/** 路由（usages.ts 的 registerUsageRoutes 里调）：与开单、结束同一道门（房间操作） */
export function registerUsageGuestRoutes(app: FastifyInstance, deps: Deps): void {
  const operate = guard('room.operate');
  app.post('/api/usages/:id/guests', { preHandler: operate }, async (req) => usageGuestOp(deps, parse(idParam, req.params).id, 'join', req.body, ctxOf(req)));
  app.post('/api/usages/:id/guests/leave', { preHandler: operate }, async (req) => usageGuestOp(deps, parse(idParam, req.params).id, 'leave', req.body, ctxOf(req)));
  app.post('/api/usages/:id/payer', { preHandler: operate }, async (req) => usageGuestOp(deps, parse(idParam, req.params).id, 'payer', req.body, ctxOf(req)));
  // 请客的人先走：收银台结账前，付费人那几段结到现在、改由房里另一位付（visitId 是新付费人）
  app.post('/api/usages/:id/payer-leave', { preHandler: operate }, async (req) => usageGuestOp(deps, parse(idParam, req.params).id, 'payer_leave', req.body, ctxOf(req)));
}
