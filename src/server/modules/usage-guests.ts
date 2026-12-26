// 房间价格表 5e-3b（店主 2026-12-16 JG8，docs/ROOM_PRICE_TABLE.md 第 4.5 节、第 8 节第 6 条）：电竞房、拼豆房按人按小时。
//   · 门店打开「新房费计价」以后、价格表那一行是「按人按小时」的房：一间一张使用单，开单的那位是第一段、默认付费人；
//     别的手牌「加人」登记进来各记一段（从登记起算），「移出」停（迁移 1009 的 space_usage_guests）；
//   · 房费按人一段一行（@shared/room-price-plan 的按人按小时）：5e-3b-2（JG44）起手牌上有门票的挂他自己、按他自己的门票随票结，没门票的照价挂付费人（usage-guest-charges.ts）；付费人能改；
//   · 结账：没门票的同伴自动移出、不拦；带门票的同伴先「移出」挂上自己那一段（USAGE_GUEST_UNCHARGED）；付费人照旧要先结束或换付费人（USAGE_UNCHARGED）；
//   · 一张手牌同时只在一台休闲娱乐里（沿用 8.3.47 休1：加人也算）。
// 店主 2026-12-20（docs/CRM_ROOM_FLOW.md 第 75 节）：棋牌房、轰趴房这类开房计时房（不按人按小时）也能「加人」「移出」「换主手牌」——
//   · 房费只挂一位主手牌（payer），房里别的客人登记了也不挂房费，移出、结账都不收；轰趴房里做康美项目的照康美挂他自己的手牌（不在这里）；
//   · 第一次加人时补上开单那位的一段（付费人，从开单起）；没加过人的使用单照旧没有这张表的行，房费挂开单的那位；
//   · 主手牌能换成房里登记着的另一位（轰趴房里在做康美项目的客人也算，换的时候补他一段）；房费结束时才挂，换的时候没有要转的钱；
//   · 不按核定人数拦（FJ34 开房计时房只提醒），一张手牌同时在几间开房计时房不拦（与开单一样）。
// 加人、移出、换付费人带操作编号（usage_guest，结果待确认照前台），作废要房间操作的权限。
// 锁顺序（docs/LOCKING.md「派对房等的使用单」）：来访（id 升序，FOR NO KEY UPDATE）→ 使用单一行（FOR UPDATE）→ 这一单的几段（FOR UPDATE）→ 位置，
// 与开单（来访 → 空间 → 位置）、结束（来访 → 账单 → 使用单）、结账（来访 → 账单 → 使用单）同一个方向。
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { usageHostsGuests, type UsageGuestView } from '@shared/usages';
import { isPartyHostType } from '@shared/room-center';
import type { RoomPricePlanFull } from '@shared/room-price-plan';
import type { Db, Tx } from '../db';
import { guard } from '../auth/guard';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { idParam, parse } from '../lib/validate';
import { assertVisitWritable, businessDate, hashRequest, runIdempotent, saveKey } from './frontdesk/index';
import { leaveUsages, locateUsage } from './locations';
import { leisureExclusiveTypesOf } from './play-pass-data';
import { leftRegSql } from './room-state';
import { tagCodeInput, visitOfTag } from './room-tag-guest';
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

/** 结束使用、撤单、主手牌结账结束了不计费的房：还没停的几段都停在 at（使用单已锁） */
export async function closeGuestsTx(tx: Tx, usageId: number, kind: 'end' | 'cancel' | 'checkout', at: Date, staffId: number): Promise<void> {
  await tx`
    UPDATE space_usage_guests SET left_at = greatest(joined_at, ${at}), left_by = ${staffId}, left_kind = ${kind}
    WHERE usage_id = ${usageId} AND left_at IS NULL`;
}

/** 这张使用单的付费人（还在的那一段）；没有这张表的行（没加过人的开房计时房、升级前开的）为 null，房费挂开单的那位 */
export async function payerOf(db: Db, usageId: number): Promise<number | null> {
  const [p] = await db<{ visitId: number }[]>`SELECT visit_id FROM space_usage_guests WHERE usage_id = ${usageId} AND payer AND left_at IS NULL`;
  return p ? Number(p.visitId) : null;
}

/**
 * 结账、撤销来访前（调用方已锁这几位客人的来访、账单）：这几位在别人付费的使用单里的那一段自动移出（结账）或停掉（撤销来访），不拦
 * （按人按小时的；店主 2026-12-20 起开房计时房里登记的客人也是，他们不挂房费）；
 * 5e-3b-2（JG44）：结账时手牌上有门票的同伴那一段记在他自己的手牌上，要先在房态「移出」把房费挂上（USAGE_GUEST_UNCHARGED），与付费人要先结束一样；
 * 没门票的照旧自动移出，那一段结束时照价挂付费人。返回这几位是付费人（主手牌）、还开着的使用单（结账要先结束或换付费人）
 */
export async function leaveGuestsOfVisitsTx(tx: Tx, visitIds: number[], kind: 'checkout' | 'visit_cancel', c: { at: Date; staffId: number }): Promise<{ payerUsageIds: number[] }> {
  if (!visitIds.length) return { payerUsageIds: [] };
  const rows = await tx<{ id: number; usageId: number; visitId: number; payer: boolean; spaceId: number; spaceCode: string; tagCode: string; ticket: boolean; person: boolean }[]>`
    SELECT g.id, g.usage_id, g.visit_id, g.payer, u.space_id, sp.code AS space_code, h.code AS tag_code, v.ticket_type_id IS NOT NULL AS ticket,
           coalesce(u.price->'plan'->>'mode', '') = 'person' AS person
    FROM space_usage_guests g JOIN space_usages u ON u.id = g.usage_id JOIN spaces sp ON sp.id = u.space_id
      JOIN visits v ON v.id = g.visit_id JOIN hand_tags h ON h.id = v.tag_id
    WHERE g.visit_id IN ${tx(visitIds)} AND g.left_at IS NULL AND u.status = 'open' ORDER BY g.usage_id, g.id FOR UPDATE OF g`;
  // 开房计时房（店主 2026-12-20）里登记的客人不挂房费：结账照样自动移出，不拦
  const own = kind === 'checkout' ? rows.filter((r) => !r.payer && r.ticket && r.person) : [];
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
  tagCode: tagCodeInput(TAG_REQUIRED),
});
export const GuestActionInput = z.object({ clientKey, visitId: z.number('请选择是哪一位客人').int().positive('请选择是哪一位客人') });

export type GuestOp = 'join' | 'leave' | 'payer' | 'payer_leave';
const OP_TEXT: Record<GuestOp, string> = { join: '加人', leave: '移出', payer: '换付费人', payer_leave: '付费人先走' };

/**
 * 锁这一张使用单（来访已锁），读这一单还在的几段。按人按小时的照旧；店主 2026-12-20 起开房计时房（棋牌房、轰趴房……）也能登记，
 * 台位、电竞房这类一台一张手牌的拒绝（usageHostsGuests）
 */
async function lockGuestUsage(tx: Tx, usageId: number) {
  const [u] = await tx<
    {
      id: number;
      usageNo: string;
      status: string;
      spaceId: number;
      spaceCode: string;
      businessType: string;
      capacity: number | null;
      person: boolean;
      plan: RoomPricePlanFull;
      visitId: number;
      openedAt: Date;
      openedBy: number;
    }[]
  >`
    SELECT u.id, u.usage_no, u.status, u.space_id, sp.code AS space_code, sp.business_type, sp.capacity,
           coalesce(u.price->'plan'->>'mode', '') = 'person' AS person, u.price->'plan' AS plan, u.visit_id, u.opened_at, u.opened_by
    FROM space_usages u JOIN spaces sp ON sp.id = u.space_id WHERE u.id = ${usageId} AND u.store_id = ${currentStoreId()} FOR UPDATE OF u`;
  if (!u) throw notFound('使用单不存在');
  if (u.status !== 'open') throw conflict('USAGE_CLOSED', `使用单 ${u.usageNo}（${u.spaceCode}）已经结束或撤单，请刷新`);
  if (!u.person && !usageHostsGuests(u.businessType, await leisureExclusiveTypesOf(tx, (await loadUsageRules(tx)).leisureTypes ?? []))) {
    throw unprocessable('USAGE_NOT_PERSON', `${u.spaceCode} 不是按人按小时收的台位、电竞房：一台一张手牌，不用加人`);
  }
  const guests = await tx<{ id: number; visitId: number; payer: boolean }[]>`
    SELECT id, visit_id, payer FROM space_usage_guests WHERE usage_id = ${usageId} AND left_at IS NULL ORDER BY id FOR UPDATE`;
  const [ever] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM space_usage_guests WHERE usage_id = ${usageId}`;
  return { u, guests, fresh: Number(ever!.n) === 0 };
}

/** 轰趴房里这位客人现在在不在房里做康美项目（开着的登记、上下钟没完的钟；钟都下了的不算，leftRegSql）。只读 */
async function inPartyRoom(tx: Tx, spaceId: number, visitId: number): Promise<boolean> {
  const [x] = await tx<{ ok: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM room_registrations r WHERE r.space_id = ${spaceId} AND r.visit_id = ${visitId} AND r.status = 'open' AND NOT ${leftRegSql(tx)})
        OR EXISTS (SELECT 1 FROM technician_sessions s WHERE s.space_id = ${spaceId} AND s.visit_id = ${visitId} AND s.status IN ('waiting', 'serving')) AS ok`;
  return !!x?.ok;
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
      const v = await visitOfTag(tx, payload.tagCode, '，请核对牌号；客人要先在前台接待、买门票');
      visitId = Number(v.id);
    } else visitId = payload.visitId;
    // 现在的付费人（主手牌）：有这张表的行取还在的付费人；开房计时房还没加过人的是开单的那位（第一次加人补他一段，也要锁他的来访，
    // 免得与他结账同时到——结账先锁来访、再看这张表）
    const [peekU] = await tx<{ visitId: number; person: boolean; fresh: boolean }[]>`
      SELECT u.visit_id, coalesce(u.price->'plan'->>'mode', '') = 'person' AS person,
             NOT EXISTS (SELECT 1 FROM space_usage_guests g WHERE g.usage_id = u.id) AS fresh
      FROM space_usages u WHERE u.id = ${usageId} AND u.store_id = ${currentStoreId()}`;
    const [peekPayer] = await tx<{ visitId: number }[]>`SELECT visit_id FROM space_usage_guests WHERE usage_id = ${usageId} AND payer AND left_at IS NULL`;
    const curPayer = peekPayer ? Number(peekPayer.visitId) : peekU && !peekU.person && peekU.fresh ? Number(peekU.visitId) : null;
    const withPayer = op === 'payer' || op === 'payer_leave' || (!!peekU && !peekU.person);
    const visitIds = [...new Set([visitId, ...(withPayer && curPayer !== null ? [curPayer] : [])])].sort((a, b) => a - b);
    const locked = await tx<{ id: number; status: string; visitNo: string; tagCode: string; ticket: boolean; billId: number; billLockedAt: Date | null }[]>`
      SELECT v.id, v.status, v.visit_no, h.code AS tag_code, v.ticket_type_id IS NOT NULL AS ticket, v.bill_id, v.bill_locked_at
      FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id IN ${tx(visitIds)} AND v.store_id = ${currentStoreId()} ORDER BY v.id FOR NO KEY UPDATE OF v`;
    const me = locked.find((v) => Number(v.id) === visitId);
    if (!me) throw notFound('客人不存在，请刷新');
    const person = !!peekU?.person;
    // 5e-3b-2（JG44）：带门票的移出时他那一段挂到他自己的手牌账单上——先锁账单（来访 → 账单 → 使用单）。开房计时房登记的客人不挂房费
    const ownBill = op === 'leave' && person && me.status === 'open' && me.ticket ? await lockBandBills(tx, [{ ...me, id: visitId }]) : null;
    if (op !== 'leave' && me.status !== 'open') throw conflict('VISIT_CLOSED', `来访 ${me.visitNo} 已经结账或撤销，请刷新`);
    if (op === 'join') await assertVisitWritable(tx, visitId, (payload as { tagCode: string }).tagCode);
    if (op === 'payer_leave' && !person) throw unprocessable('USAGE_NOT_PERSON', '主手牌要先走：先把主手牌换成房里另一位，再结账');
    // 付费人先走（请客的人先走）：他自己那段结到现在挂他——先锁他的账单（来访 → 账单 → 使用单）
    const leaver = op === 'payer_leave' && peekPayer ? locked.find((v) => Number(v.id) === Number(peekPayer.visitId)) : undefined;
    if (op === 'payer_leave' && !leaver) throw conflict('GUEST_NOT_IN', '这一单现在没有付费人，请刷新');
    if (leaver && leaver.status !== 'open') throw conflict('VISIT_CLOSED', `来访 ${leaver.visitNo} 已经结账或撤销，请刷新`);
    const leaverBill = leaver ? await lockBandBills(tx, [{ ...leaver, id: Number(leaver.id) }]) : null;
    // ② 使用单与这一单还在的几段
    const { u, guests: held, fresh } = await lockGuestUsage(tx, usageId);
    if (u.person !== person) throw conflict('USAGE_CHANGED', `${u.spaceCode} 刚有变化，请刷新`);
    let guests: { id: number; visitId: number; payer: boolean }[] = [...held];
    if (!person) {
      // 锁了使用单以后再看一次主手牌：与锁来访时看的不一样（刚加了人、换了主手牌）整笔拒绝，刷新再来
      const nowPayer = guests.find((g) => g.payer)?.visitId ?? (fresh ? u.visitId : null);
      if (nowPayer === null || Number(nowPayer) !== curPayer) throw conflict('USAGE_PAYER_MOVED', `${u.spaceCode} 刚换了主手牌，请刷新`);
      if (fresh) {
        // 第一次加人、换主手牌：补上开单那位的一段（主手牌，从开单起）
        const opener = locked.find((v) => Number(v.id) === Number(u.visitId));
        if (!opener || opener.status !== 'open') throw conflict('VISIT_CLOSED', `${u.spaceCode} 开单的客人已经结账或撤销，请先结束使用`);
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO space_usage_guests (usage_id, visit_id, payer, joined_at, joined_by)
          VALUES (${usageId}, ${u.visitId}, true, ${u.openedAt}, ${u.openedBy}) RETURNING id`;
        guests = [{ id: Number(row!.id), visitId: Number(u.visitId), payer: true }];
      }
    }
    let charged: { amount: number } | null = null;
    let mine = guests.find((g) => Number(g.visitId) === visitId);
    if (op === 'join') {
      if (mine) throw conflict('GUEST_ALREADY_IN', `这张手牌已经在 ${u.spaceCode} 里了`);
      if (person) {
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
      }
      // 开房计时房（店主 2026-12-20）：不按核定人数拦（FJ34 只提醒），同一张手牌在别的开房计时房里也不拦（与开单一样）
      await addGuestTx(tx, { usageId, visitId, payer: false, at, staffId: ctx.actor.id });
      await locateUsage(tx, visitId, Number(u.spaceId), usageId, { at, staffId: ctx.actor.id });
    } else if (op === 'leave') {
      if (!mine) throw conflict('GUEST_NOT_IN', `这位客人已经不在 ${u.spaceCode} 里了，请刷新`);
      if (mine.payer) throw conflict('GUEST_IS_PAYER', person ? `这位是付费人：先换别人付，再移出；或直接结束使用` : `这位是主手牌：先把主手牌换成房里另一位，再移出；或直接结束使用`);
      await tx`UPDATE space_usage_guests SET left_at = greatest(joined_at, ${at}), left_by = ${ctx.actor.id}, left_kind = 'leave' WHERE id = ${mine.id}`;
      await leaveUsages(tx, [{ id: usageId, visitId, spaceId: Number(u.spaceId) }], { at, staffId: ctx.actor.id });
      if (ownBill) {
        const payer = guests.find((g) => g.payer);
        charged = await chargeBandsTx(tx, {
          usage: { id: usageId, spaceCode: u.spaceCode, businessType: u.businessType },
          plan: u.plan,
          bands: (await bandsOf(tx, usageId)).filter((b) => b.id === Number(mine!.id)),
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
      if (!mine && !person && isPartyHostType(u.businessType) && (await inPartyRoom(tx, Number(u.spaceId), visitId))) {
        // 轰趴房里正在做康美项目、还没登记进这间的客人也能当主手牌：补他一段（从现在起）
        await assertVisitWritable(tx, visitId, me.tagCode);
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO space_usage_guests (usage_id, visit_id, payer, joined_at, joined_by) VALUES (${usageId}, ${visitId}, false, ${at}, ${ctx.actor.id}) RETURNING id`;
        mine = { id: Number(row!.id), visitId, payer: false };
      }
      if (!mine) throw conflict('GUEST_NOT_IN', person ? `这位客人不在 ${u.spaceCode} 里：付费人要是房里登记着的客人` : `这位客人不在 ${u.spaceCode} 里：主手牌要是房里登记着的客人，先加人`);
      if (mine.payer) throw conflict('GUEST_IS_PAYER', person ? '这位已经是付费人了' : '这位已经是主手牌了');
      // 开房计时房：新主手牌外出锁着牌的拒绝（与转单转入、换付费人 3d-1 同一个核对）
      if (!person) await assertVisitWritable(tx, visitId, me.tagCode);
      await tx`UPDATE space_usage_guests SET payer = false WHERE usage_id = ${usageId} AND payer AND left_at IS NULL`;
      await tx`UPDATE space_usage_guests SET payer = true WHERE id = ${mine.id}`;
    }
    const date = await businessDate(tx, deps, at);
    await saveKey(tx, key, 'usage_guest', requestHash, usageId, ctx.actor.id);
    await auditOp(tx, ctx, {
      action: 'usage_guest',
      targetType: 'space_usage',
      targetId: usageId,
      detail: {
        action: person || op !== 'payer' ? OP_TEXT[op] : '换主手牌',
        usageNo: u.usageNo,
        space: u.spaceCode,
        visitId,
        ...(op === 'payer' && curPayer !== null ? { fromVisitId: curPayer } : {}),
        ...(person ? {} : { primary: true }),
        ...(charged ? { fee: charged.amount } : {}),
      },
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
