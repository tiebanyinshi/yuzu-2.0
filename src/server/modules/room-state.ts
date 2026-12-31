// 房态中心（8.1.15，docs/ROOM_CENTER_V8115.md）里别的模块要用到的几处，单独放一个文件——钟房、使用单、餐饮引它，它不引它们：
//   · 占用的房间（店主 2026-12-18，docs/CRM_ROOM_FLOW.md 第 70 节）不能派钟、不能换进来、不能开单；维修中的房间不能开单（派对房等使用单），
//     派钟、换进来照常（维修只拦自动派房）：只读房态行、不加锁。设维修、占用时在房态行之后锁空间一行（FOR NO KEY UPDATE），
//     派钟、换房间（共享锁）与开单（FOR NO KEY UPDATE）都先锁同一行再来读，两边排着队，不会一边占了、一边刚好派进去；
//   · 客人结账离店、撤销来访时，他在服务房间里的登记单一起结束（房间跟着转待清）：与结束使用单同一个时机，
//     登记单排在使用单之前锁（id 升序），不碰房态行——房态中心的写操作先锁房态行、再锁来访，这里反过来锁会互相等；
//   · 这间房里现在是哪位客人（currentGuestOfSpace）：餐饮「只填房号」点单按它找到手牌，只读、不加锁。

import { isLobbyBusinessType, isPartyHostType } from '@shared/room-center';
import { effectiveOrderSwitches, type OrderSwitch } from '@shared/room-orders';
import { ROOM_BUSINESS_TYPE } from '@shared/spaces';
import type { Db, Tx } from '../db';
import { conflict } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';
import { endIdleFeeRunsTx } from './room-fee-runs-core';
import { payerVisitSql } from './usage-payer';

/** 这间房占用中（店主 2026-12-18）：拒绝（label 是提示里怎么称呼这间房，如「房间 S301 · 合成 SPA」） */
export async function assertSpaceNotBlocked(db: Db, spaceId: number, label: string): Promise<void> {
  const [st] = await db<{ blockedReason: string | null }[]>`SELECT blocked_reason FROM space_room_states WHERE space_id = ${spaceId} AND blocked_at IS NOT NULL`;
  if (st) throw conflict('ROOM_BLOCKED', `${label} 占用中（${st.blockedReason ?? ''}）：不能安排项目、开房、计费，取消占用以后才能用，请换一间`);
}

/** 这间房在维修：拒绝（label 是提示里怎么称呼这间房，如「房间 S301 · 合成 SPA」）。店主 2026-12-18 起只有开单（使用单）还拦，派钟不拦 */
export async function assertSpaceNotInMaintenance(db: Db, spaceId: number, label: string): Promise<void> {
  const [st] = await db<{ maintenanceReason: string | null }[]>`SELECT maintenance_reason FROM space_room_states WHERE space_id = ${spaceId} AND maintenance`;
  if (st) throw conflict('SPACE_MAINTENANCE', `${label} 在维修（${st.maintenanceReason ?? ''}），恢复以后才能用，请换一间`);
}

/**
 * 这几位客人开着的登记单一起结束（调用方已经锁好来访、账单等；这里只按 id 升序锁登记单）。
 * 结账离店的记「已结清」，撤销来访的记「撤销来访」（没用过房间，不算待清）；各记一条房间事件。
 * 房间因此空了的，在计费的计费单（第 3 批 3b）跟着收尾：登记单之后锁计费单，与退房同一个顺序。
 */
export async function closeRegistrationsOfVisits(tx: Tx, visitIds: number[], kind: 'checkout' | 'visit_cancel', c: { at: Date; staffId: number }): Promise<void> {
  if (visitIds.length === 0) return;
  const open = await tx<{ id: number; spaceId: number; tagCode: string }[]>`
    SELECT r.id, r.space_id, h.code AS tag_code
    FROM room_registrations r JOIN visits v ON v.id = r.visit_id JOIN hand_tags h ON h.id = v.tag_id
    WHERE r.visit_id IN ${tx(visitIds)} AND r.status = 'open' ORDER BY r.id FOR UPDATE OF r`;
  if (open.length === 0) return;
  await tx`
    UPDATE room_registrations SET status = 'closed', closed_at = greatest(opened_at, ${c.at}), closed_by = ${c.staffId},
           close_kind = ${kind === 'checkout' ? 'settled' : 'visit_cancel'}, unpaid_cents = 0
    WHERE id IN ${tx(open.map((r) => r.id))}`;
  for (const r of open) {
    await tx`
      INSERT INTO space_room_events (space_id, kind, registration_id, detail, staff_id, created_at)
      VALUES (${r.spaceId}, 'checkout', ${r.id}, ${tx.json({ tag: r.tagCode, auto: kind })}, ${c.staffId}, ${c.at})`;
  }
  // 第 3 批 3b：房间里不再有开着的登记单的，计费单收尾（房费在这之前的 cashierRoomFees 里已经按整张算过；撤销来访的不收）
  await endIdleFeeRunsTx(
    tx,
    open.map((r) => Number(r.spaceId)),
    c.at,
    c.staffId,
  );
}

/**
 * 钟都下了的登记（接在 `FROM room_registrations r` 的条件里，取反用）：在轰趴房、休息大厅的床位上不算还在房里，与 loadRoomFacts 同一条。
 * 轰趴房（店主 2026-12-16，docs/CRM_ROOM_FLOW.md 第 59 节）整间由使用单占着，房里客人的登记只管派技师；床位（福田店 FT-12）下钟即空。
 * 两处的登记单都要到客人另登记或结账时才收尾，休息的登记（kind rest）照旧算在床位上。
 * Codex 审查 #683、#691：不然下了钟以后「只填房号」的点单会挂到已经走了的客人身上
 */
export const leftRegSql = (db: Db | Tx) => db`
  (r.kind <> 'rest' AND r.session_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM technician_sessions x WHERE x.visit_id = r.visit_id AND (x.id >= r.session_id OR x.space_id = r.space_id) AND x.status IN ('waiting', 'serving')))`;

/** 这一间里下了钟的登记算不算已经离开（用不用 leftRegSql）：轰趴房与休息大厅的床位，与 loadRoomFacts 同一条；别家店的按不算 */
export async function leftRegsDrop(db: Db | Tx, spaceId: number): Promise<boolean> {
  const [sp] = await db<{ businessType: string }[]>`SELECT business_type FROM spaces WHERE id = ${spaceId} AND store_id = ${currentStoreId()}`;
  return !!sp && (isPartyHostType(sp.businessType) || isLobbyBusinessType(sp.businessType));
}

/**
 * 这间房里现在的客人（餐饮「只填房号」点单按它找到手牌，8.1.16）：开着使用单的（派对房等）取主手牌（店主 2026-12-20：能换，没换过是开房的那一位）；没有使用单、有登记单的
 * 取先登记的那一位；钟房直接派进来的，取还没结束的钟里最早那一张的客人；都没有（空房、待清、维修、大厅）为 null。
 * 使用单排第一（店主 2026-12-16，docs/CRM_ROOM_FLOW.md 第 59 节）：轰趴房先开房、再给房里的客人安排康美项目，点单照旧挂开房的手牌，
 * 不因为有人登记了项目改挂到他身上；别的房间不会同时有使用单和登记单，先后不变。轰趴房、休息大厅的床位上钟都下了的登记不算（leftRegSql）。
 * 只读、不加锁；传事务或连接都行。别家店的空间按没有算。
 */
export async function currentGuestOfSpace(db: Db, spaceId: number): Promise<{ visitId: number; tagNo: string; memberId: number | null } | null> {
  const drop = await leftRegsDrop(db, spaceId);
  const [row] = await db<{ visitId: number; tagNo: string; memberId: number | null }[]>`
    SELECT g.visit_id, h.code AS tag_no, v.member_id
    FROM (
      SELECT ${payerVisitSql(db)} AS visit_id, 0 AS rank, u.id AS seq FROM space_usages u
      WHERE u.space_id = ${spaceId} AND u.status = 'open' AND u.store_id = ${currentStoreId()}
      UNION ALL
      SELECT r.visit_id, 1 AS rank, r.id AS seq FROM room_registrations r
      WHERE r.space_id = ${spaceId} AND r.status = 'open' AND r.store_id = ${currentStoreId()} ${drop ? db`AND NOT ${leftRegSql(db)}` : db``}
      UNION ALL
      SELECT s.visit_id, 2 AS rank, s.id AS seq FROM technician_sessions s
      WHERE s.space_id = ${spaceId} AND s.status IN ('waiting', 'serving') AND s.store_id = ${currentStoreId()}
    ) g JOIN visits v ON v.id = g.visit_id JOIN hand_tags h ON h.id = v.tag_id
    WHERE v.status = 'open'
    ORDER BY g.rank, g.seq LIMIT 1`;
  return row ? { visitId: Number(row.visitId), tagNo: row.tagNo, memberId: row.memberId === null ? null : Number(row.memberId) } : null;
}

/**
 * 这几位客人现在在哪（吧台、厨房的出品卡片写「人在 R201」；试营业前排查，2026-12-31：在麻将、电竞台位或休息大厅床位上点的，卡片只写手牌，端过去找不到人）：
 * 开着的使用单（主手牌与房里登记着的）、开着的登记，取最后进去的那一处；轰趴房、休息大厅的床位上钟都下了的登记不算（leftRegSql）。
 * 床位有自定义编号的写编号。只读、不加锁；三张表都按来访的索引找
 */
export async function guestSpotsOf(db: Db, visitIds: readonly number[]): Promise<Map<number, string>> {
  const ids = [...new Set(visitIds)];
  const out = new Map<number, string>();
  if (ids.length === 0) return out;
  const rows = await db<{ visitId: number; label: string; businessType: string; gone: boolean }[]>`
    SELECT w.visit_id, coalesce(nullif(sp.bed_no, ''), sp.code) AS label, sp.business_type, w.gone
    FROM (
      SELECT r.visit_id, r.space_id, r.opened_at AS at, ${leftRegSql(db)} AS gone FROM room_registrations r WHERE r.visit_id IN ${db(ids)} AND r.status = 'open'
      UNION ALL
      SELECT g.visit_id, u.space_id, g.joined_at, false FROM space_usage_guests g JOIN space_usages u ON u.id = g.usage_id
      WHERE g.visit_id IN ${db(ids)} AND g.left_at IS NULL AND u.status = 'open'
      UNION ALL
      SELECT u.visit_id, u.space_id, u.opened_at, false FROM space_usages u
      WHERE u.visit_id IN ${db(ids)} AND u.status = 'open' AND NOT EXISTS (SELECT 1 FROM space_usage_guests g WHERE g.usage_id = u.id)
    ) w JOIN spaces sp ON sp.id = w.space_id ORDER BY w.at`;
  // 按进去的先后，后面的盖掉前面的
  for (const r of rows) if (!r.gone || !(isPartyHostType(r.businessType) || isLobbyBusinessType(r.businessType))) out.set(Number(r.visitId), r.label);
  return out;
}

/** 这间房开放的点单（8.2.37 第六项 / 店主 2026-12-19 迁移 1033：单间覆盖 → 房型 → 默认）；客房按绑定房型/空间覆盖，兜底按「客房」房型 */
export async function roomSwitchesOf(db: Db, ref: { spaceId: number } | { roomId: number }): Promise<OrderSwitch[]> {
  // 房型台账按房号直接指定的房型（在用）在先，没指定的按业态（迁移 910）
  const catOf = (bt: string, categoryId: number | null = null, roomTypeId: number | null = null) => db<{ orderOutlets: OrderSwitch[] | null }[]>`
    SELECT order_outlets FROM room_categories
    WHERE store_id = ${currentStoreId()} AND active
      AND (id = ${categoryId} OR (${roomTypeId}::bigint IS NOT NULL AND hotel_room_type_id = ${roomTypeId}) OR ${bt} = ANY(business_types))
    ORDER BY (id = ${categoryId}) IS TRUE DESC, (${roomTypeId}::bigint IS NOT NULL AND hotel_room_type_id = ${roomTypeId}) DESC, sort_order, id LIMIT 1`;
  if ('spaceId' in ref) {
    const [sp] = await db<{ businessType: string; orderOutlets: OrderSwitch[] | null; roomCategoryId: number | null }[]>`
      SELECT business_type, order_outlets, room_category_id FROM spaces WHERE id = ${ref.spaceId} AND store_id = ${currentStoreId()}`;
    if (!sp) return [];
    const [c] = await catOf(sp.businessType, sp.roomCategoryId === null ? null : Number(sp.roomCategoryId));
    return effectiveOrderSwitches(c?.orderOutlets ?? null, sp.orderOutlets, sp.businessType);
  }
  const [rm] = await db<{ roomTypeId: number | null; spaceId: number | null; roomCategoryId: number | null; orderOutlets: OrderSwitch[] | null }[]>`
    SELECT r.room_type_id, r.space_id, s.room_category_id, s.order_outlets
    FROM rooms r LEFT JOIN spaces s ON s.id = r.space_id AND s.store_id = r.store_id
    WHERE r.id = ${ref.roomId} AND r.store_id = ${currentStoreId()}`;
  const [c] = await catOf(
    ROOM_BUSINESS_TYPE,
    rm?.roomCategoryId === null || rm?.roomCategoryId === undefined ? null : Number(rm.roomCategoryId),
    rm?.roomTypeId === null || rm?.roomTypeId === undefined ? null : Number(rm.roomTypeId),
  );
  return effectiveOrderSwitches(c?.orderOutlets ?? null, rm?.orderOutlets ?? null, ROOM_BUSINESS_TYPE);
}

/** 按房号（客房房号或空间编码/床位号）查这间房开放的点单开关；本店没有这个房号返回 null（不拦截自由备注文本） */
export async function roomSwitchesByCode(db: Db, roomCode: string): Promise<{ code: string; outlets: OrderSwitch[] } | null> {
  const [rm] = await db<{ id: number; roomNo: string }[]>`
    SELECT id, room_no FROM rooms WHERE store_id = ${currentStoreId()} AND upper(btrim(room_no)) = upper(btrim(${roomCode})) ORDER BY id LIMIT 1`;
  if (rm) return { code: rm.roomNo, outlets: await roomSwitchesOf(db, { roomId: Number(rm.id) }) };
  const [sp] = await db<{ id: number; code: string }[]>`
    SELECT id, coalesce(bed_no, code) AS code FROM spaces
    WHERE store_id = ${currentStoreId()} AND active AND business_type <> ${ROOM_BUSINESS_TYPE}
      AND (upper(btrim(code)) = upper(btrim(${roomCode})) OR (bed_no IS NOT NULL AND upper(btrim(bed_no)) = upper(btrim(${roomCode}))))
    ORDER BY id LIMIT 1`;
  if (sp) return { code: sp.code, outlets: await roomSwitchesOf(db, { spaceId: Number(sp.id) }) };
  return null;
}
