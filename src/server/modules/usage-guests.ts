// 房间价格表 5e-3b（店主 2026-12-16 JG8，docs/ROOM_PRICE_TABLE.md 第 4.5 节、第 8 节第 6 条）：电竞房、拼豆房按人按小时。
//   · 门店打开「新房费计价」以后、价格表那一行是「按人按小时」的房：一间一张使用单，开单的那位是第一段、默认付费人；
//     别的手牌「加人」登记进来各记一段（从登记起算），「移出」停（迁移 1009 的 space_usage_guests）；
//   · 房费在结束使用时按人一段一行（@shared/room-price-plan 的按人按小时），都挂付费人的手牌账单；付费人能改；
//   · 结账：不是付费人的客人自动移出、不拦；付费人照旧要先结束或换付费人（USAGE_UNCHARGED）；
//   · 一张手牌同时只在一台休闲娱乐里（沿用 8.3.47 休1：加人也算）。
// 加人、移出、换付费人带操作编号（usage_guest，结果待确认照前台），作废要房间操作的权限。
// 锁顺序（docs/LOCKING.md「派对房等的使用单」）：来访（id 升序，FOR NO KEY UPDATE）→ 使用单一行（FOR UPDATE）→ 这一单的几段（FOR UPDATE）→ 位置，
// 与开单（来访 → 空间 → 位置）、结束（来访 → 账单 → 使用单）、结账（来访 → 账单 → 使用单）同一个方向。
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { normalizeTagCode, TAG_CODE_PATTERN } from '@shared/frontdesk';
import type { UsageGuestView } from '@shared/usages';
import type { Db, Tx } from '../db';
import { guard } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';
import { idParam, parse } from '../lib/validate';
import { businessDate, hashRequest, runIdempotent, saveKey } from './frontdesk/common';
import { assertVisitWritable } from './frontdesk/index';
import { leaveUsages, locateUsage } from './locations';
import { getUsage, loadUsageRules } from './usages';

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
 * 返回这几位是付费人、还开着的按人按小时使用单（结账要先结束或换付费人，与原来的「计费的先结束」一样）
 */
export async function leaveGuestsOfVisitsTx(tx: Tx, visitIds: number[], c: { at: Date; staffId: number }): Promise<{ payerUsageIds: number[] }> {
  if (!visitIds.length) return { payerUsageIds: [] };
  const rows = await tx<{ id: number; usageId: number; visitId: number; payer: boolean; spaceId: number }[]>`
    SELECT g.id, g.usage_id, g.visit_id, g.payer, u.space_id FROM space_usage_guests g JOIN space_usages u ON u.id = g.usage_id
    WHERE g.visit_id IN ${tx(visitIds)} AND g.left_at IS NULL AND u.status = 'open' ORDER BY g.usage_id, g.id FOR UPDATE OF g`;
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

type GuestOp = 'join' | 'leave' | 'payer';
const OP_TEXT: Record<GuestOp, string> = { join: '加人', leave: '移出', payer: '换付费人' };

/** 锁这一张按人按小时的使用单（来访已锁），读这一单还在的几段 */
async function lockPersonUsage(tx: Tx, usageId: number) {
  const [u] = await tx<{ id: number; usageNo: string; status: string; spaceId: number; spaceCode: string; capacity: number | null; person: boolean }[]>`
    SELECT u.id, u.usage_no, u.status, u.space_id, sp.code AS space_code, sp.capacity, (u.price->'plan'->>'mode') = 'person' AS person
    FROM space_usages u JOIN spaces sp ON sp.id = u.space_id WHERE u.id = ${usageId} AND u.store_id = ${currentStoreId()} FOR UPDATE OF u`;
  if (!u) throw notFound('使用单不存在');
  if (u.status !== 'open') throw conflict('USAGE_CLOSED', `使用单 ${u.usageNo}（${u.spaceCode}）已经结束或撤单，请刷新`);
  if (!u.person) throw unprocessable('USAGE_NOT_PERSON', `${u.spaceCode} 不是按人按小时收的：一间一张手牌，不用加人`);
  const guests = await tx<{ id: number; visitId: number; payer: boolean }[]>`
    SELECT id, visit_id, payer FROM space_usage_guests WHERE usage_id = ${usageId} AND left_at IS NULL ORDER BY id FOR UPDATE`;
  return { u, guests };
}

/** 加人、移出、换付费人（带操作编号；ref 是这张使用单） */
async function guestOp(deps: Deps, usageId: number, op: GuestOp, raw: unknown, ctx: OpContext) {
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
    const visitIds = [...new Set([visitId, ...(op === 'payer' && peekPayer ? [Number(peekPayer.visitId)] : [])])].sort((a, b) => a - b);
    const locked = await tx<{ id: number; status: string; visitNo: string }[]>`
      SELECT id, status, visit_no FROM visits WHERE id IN ${tx(visitIds)} AND store_id = ${currentStoreId()} ORDER BY id FOR NO KEY UPDATE`;
    const me = locked.find((v) => Number(v.id) === visitId);
    if (!me) throw notFound('客人不存在，请刷新');
    if (op !== 'leave' && me.status !== 'open') throw conflict('VISIT_CLOSED', `来访 ${me.visitNo} 已经结账或撤销，请刷新`);
    if (op === 'join') await assertVisitWritable(tx, visitId, (payload as { tagCode: string }).tagCode);
    // ② 使用单与这一单还在的几段
    const { u, guests } = await lockPersonUsage(tx, usageId);
    const mine = guests.find((g) => Number(g.visitId) === visitId);
    if (op === 'join') {
      if (mine) throw conflict('GUEST_ALREADY_IN', `这张手牌已经在 ${u.spaceCode} 里了`);
      if (u.capacity !== null && Number(u.capacity) > 0 && guests.length >= Number(u.capacity)) {
        throw conflict('ROOM_FULL', `${u.spaceCode} 核定 ${u.capacity} 人，已经登记了 ${guests.length} 位：请换一间`);
      }
      // 一张手牌同时只在一台休闲娱乐里（8.3.47 休1；自己开的、加进别人那一台的都算）
      const leisure = (await loadUsageRules(tx)).leisureTypes ?? [];
      const [busy] = await tx<{ spaceCode: string }[]>`
        SELECT sp.code AS space_code FROM space_usages x JOIN spaces sp ON sp.id = x.space_id
        WHERE x.status = 'open' AND x.id <> ${usageId} AND sp.business_type IN ${tx(leisure.length ? leisure : [''])}
          AND (x.visit_id = ${visitId} OR EXISTS (SELECT 1 FROM space_usage_guests g WHERE g.usage_id = x.id AND g.visit_id = ${visitId} AND g.left_at IS NULL))
        LIMIT 1`;
      if (busy) throw conflict('TAG_USAGE_OPEN', `这张手牌已经在用一台了（${busy.spaceCode}），先移出或结束那一台`);
      await addGuestTx(tx, { usageId, visitId, payer: false, at, staffId: ctx.actor.id });
      await locateUsage(tx, visitId, Number(u.spaceId), usageId, { at, staffId: ctx.actor.id });
    } else if (op === 'leave') {
      if (!mine) throw conflict('GUEST_NOT_IN', `这位客人已经不在 ${u.spaceCode} 里了，请刷新`);
      if (mine.payer) throw conflict('GUEST_IS_PAYER', `这位是付费人：先换别人付，再移出；或直接结束使用`);
      await tx`UPDATE space_usage_guests SET left_at = greatest(joined_at, ${at}), left_by = ${ctx.actor.id}, left_kind = 'leave' WHERE id = ${mine.id}`;
      await leaveUsages(tx, [{ id: usageId, visitId, spaceId: Number(u.spaceId) }], { at, staffId: ctx.actor.id });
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
      detail: { action: OP_TEXT[op], usageNo: u.usageNo, space: u.spaceCode, visitId },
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
  app.post('/api/usages/:id/guests', { preHandler: operate }, async (req) => guestOp(deps, parse(idParam, req.params).id, 'join', req.body, ctxOf(req)));
  app.post('/api/usages/:id/guests/leave', { preHandler: operate }, async (req) => guestOp(deps, parse(idParam, req.params).id, 'leave', req.body, ctxOf(req)));
  app.post('/api/usages/:id/payer', { preHandler: operate }, async (req) => guestOp(deps, parse(idParam, req.params).id, 'payer', req.body, ctxOf(req)));
}
