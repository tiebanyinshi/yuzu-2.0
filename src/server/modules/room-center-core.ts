// 房态中心（8.1.15，docs/ROOM_CENTER_V8115.md）的底层：一间房此刻的事实怎么读（房态行、登记单、钟单、使用单、最近一次用完的时刻、今天的预约），
// 状态怎么从事实推出来，房态行怎么锁，房间事件怎么记。看板（room-center.ts）与写操作（room-center-ops.ts）共用这一份——
// 页面上看到的状态与写操作核对的状态是同一个口径。
//
// 「在用」：这间房有开着的登记单，或有还没结束的钟单（客人在店；钟房直接派进来的也算），或有开着的使用单。
// 「待清」：没人用，而且最近一次「清洁完成」（没点过的按房态行建的时刻）之后——有钟单在这间房做完（或上了钟被退钟）、
//          有使用单结束（撤单不算）、有登记单退房或客人结账离店（撤销来访不算）、或被手动标过（换房换出去也记在这里）。
//          福田店整改（2026-11-26）：撤房（FT-09）作废的钟、补单（FT-19）补录的钟与它们的登记单不算用过（钟单记 room_neutral）。
// 「维修」：房态行上记着。  「已预订」：今天有订这间房、还没到店的预约（派对房等按房间订；技师预约、客房预约不订具体房间）。

import type { FastifyRequest } from 'fastify';
import { isLobbyBusinessType, isPartyHostType, roomStatusOf, type RegistrationKind, type RoomEventKind, type RoomMaintenance, type RoomStatus } from '@shared/room-center';
import { spaceLabel } from '@shared/spaces';
import type { PriceTier } from '@shared/catalog';
import type { CallType } from '@shared/technicians';
import type { Db, Tx } from '../db';
import type { Actor, Deps, OpContext } from '../lib/context';
import { conflict, notFound } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';

export interface SpaceRow {
  id: number;
  /** 显示的房号：空间编码；休息大厅自定义了床位号的是床位号（8.2.37，迁移 773） */
  code: string;
  displayName: string;
  businessType: string;
  capacity: number | null;
  active: boolean;
  sellable: boolean;
  floorCode: string;
  createdAt: string;
  /** 直接指定的房型（房型台账导入按房号写，迁移 910）；空 = 按业态归 */
  roomCategoryId: number | null;
}

export interface StateRow {
  spaceId: number;
  cleanedAt: string;
  dirtyAt: string | null;
  dirtyNote: string;
  maintenance: boolean;
  maintenanceReason: string | null;
  maintenanceUntil: string | null;
  maintenanceAt: string | null;
  maintenanceByName: string | null;
  mergedInto: number | null;
  version: number;
  /** CRM 房态 P02 需求 2：自动转待清按哪一次下钟起算、到点时刻（每分钟的任务记的；没在倒计时为空） */
  autoDirtyFrom: string | null;
  autoDirtyAt: string | null;
  /** 店主 2026-12-14（迁移 890）：清洁完成、等查房的那一刻；没在等查房的为空 */
  inspectAt: string | null;
  /** 店主 2026-12-18（迁移 1020）：占用的时刻、原因、经办人；没占用为空 */
  blockedAt: string | null;
  blockedReason: string | null;
  blockedByName: string | null;
}

export interface SessionFact {
  id: number;
  sessionNo: string;
  spaceId: number | null;
  spaceVersion: number;
  visitId: number;
  technicianId: number;
  techNo: string;
  techName: string;
  itemId: number;
  itemName: string;
  callType: CallType;
  clocks: number;
  minutes: number;
  status: 'waiting' | 'serving' | 'done';
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  amount: number;
  unitPrice: number | null;
  /** 这张钟单第一条明细的价格档（加钟跟它走，店主 2026-12-15）；没有明细为 null */
  tier: PriceTier | null;
  /** 要技师到房核对手牌、还没核对（8.2.37） */
  needsTagCheck: boolean;
  /** 包房终端暂停计时（迁移 990）：正在暂停的起点、已结束的暂停累计秒数 */
  pausedAt: string | null;
  pausedSeconds: number;
}

export interface VisitFact {
  id: number;
  tagCode: string;
  zone: 'male' | 'female' | 'child';
  memberId: number | null;
  memberName: string | null;
  guestLabel: string;
  billAmount: number;
}

export interface RegistrationFact {
  id: number;
  spaceId: number;
  visitId: number;
  /** 登记时建的钟单；候排（8.2.37，还没排技师）的为 null */
  sessionId: number | null;
  /** 候排的项目、档次、钟数（8.2.37）；不是候排的为 null */
  pendingItemId: number | null;
  pendingItemName: string | null;
  pendingTier: 'standard' | 'professional' | 'premium' | null;
  pendingQuantity: number | null;
  sellerNo: string;
  sellerName: string;
  note: string;
  openedAt: string;
  /** 客人是否过夜（重做第五批） */
  overnight: boolean;
  /** 普通 / 括单 / 补单（福田店整改 FT-07、FT-19；开着的不会是补单） */
  kind: RegistrationKind;
  /** 开单时加进 VIP 队列（房态功能优化需求 6）与那时的会员等级（0 = 没有等级） */
  vip: boolean;
  vipLevel: number;
  /** 等满 20 分钟后由员工手动纳入「优先保护」的时刻（迁移 1027） */
  priorityProtectedAt: string | null;
}

/** 房间里的一位客人：登记单（钟房直接派进来的没有）与他在这间房的钟单 */
export interface GuestFact {
  registration: RegistrationFact | null;
  visit: VisitFact;
  sessions: SessionFact[];
}

export interface BookingFact {
  id: number;
  bookingNo: string;
  spaceId: number;
  guests: number;
  guestName: string;
  memberName: string | null;
  startsAt: string;
  endsAt: string;
}

export interface RoomFacts {
  space: SpaceRow;
  state: StateRow | null;
  guests: GuestFact[];
  /** 有开着的使用单（派对房等） */
  usageOpen: boolean;
  /** 最近一次用完的时刻（钟单做完、使用单结束、登记单结束、手动标待清里最晚的）；没有为 null */
  lastUsedAt: string | null;
  booking: BookingFact | null;
}

const later = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : new Date(a).getTime() >= new Date(b).getTime() ? a : b);

/**
 * 这几间房（不给就是本店全部空间）此刻的事实。只读、不加锁；写操作在锁住房态行以后再读一次（那时同一间房上别的写操作都排在后面）。
 * today 是营业日（预约按它算「今天」）。
 */
export async function loadRoomFacts(db: Db, today: string, spaceIds?: number[]): Promise<Map<number, RoomFacts>> {
  const ids = spaceIds ? [...new Set(spaceIds)] : null;
  if (ids && ids.length === 0) return new Map();
  const only = (col: string) => (ids ? db`AND ${db(col)} IN ${db(ids)}` : db``);
  const store = currentStoreId();
  const spaces = await db<SpaceRow[]>`
    SELECT sp.id, coalesce(sp.bed_no, sp.code) AS code, sp.display_name, sp.business_type, sp.capacity, sp.active, sp.sellable, f.code AS floor_code, sp.created_at,
           sp.room_category_id
    FROM spaces sp JOIN floors f ON f.id = sp.floor_id
    WHERE sp.store_id = ${store} ${only('sp.id')}
    ORDER BY f.sort_order, f.code, coalesce(sp.bed_no, sp.code)`;
  const states = await db<StateRow[]>`
    SELECT st.space_id, st.cleaned_at, st.dirty_at, st.dirty_note, st.maintenance, st.maintenance_reason, st.maintenance_until, st.maintenance_at,
           ms.display_name AS maintenance_by_name, st.merged_into, st.version,
           st.auto_dirty_from, st.auto_dirty_at, st.inspect_at, st.blocked_at, st.blocked_reason, bs.display_name AS blocked_by_name
    FROM space_room_states st LEFT JOIN staff ms ON ms.id = st.maintenance_by LEFT JOIN staff bs ON bs.id = st.blocked_by
    WHERE st.store_id = ${store} ${only('st.space_id')}`;
  // 开着的登记单（客人还在店；结账、撤销来访时登记单一起结束，这里再按来访核对一次）
  const regs = await db<RegistrationFact[]>`
    SELECT r.id, r.space_id, r.visit_id, r.session_id, r.seller_no, r.seller_name, r.note, r.opened_at, r.overnight, r.kind,
           r.vip, r.vip_level, r.priority_protected_at, r.pending_item_id, pi.name AS pending_item_name, r.pending_tier, r.pending_quantity
    FROM room_registrations r JOIN visits v ON v.id = r.visit_id LEFT JOIN service_items pi ON pi.id = r.pending_item_id
    WHERE r.status = 'open' AND v.status = 'open' AND r.store_id = ${store} ${only('r.space_id')}
    ORDER BY r.id`;
  // 钟单：在这些房间里还没结束的；加上登记了的客人这次登记里的钟单（做完的也要：下钟以后客人还在房里，金额也算它）
  const sessions = await db<SessionFact[]>`
    SELECT s.id, s.session_no, s.space_id, s.space_version, s.visit_id, s.technician_id, t.tech_no, t.name AS tech_name, s.item_id, i.name AS item_name,
           s.call_type, s.clocks, s.minutes, s.status, s.created_at, s.started_at, s.ended_at, (s.tag_check AND s.tag_checked_at IS NULL) AS needs_tag_check,
           s.paused_at, s.paused_seconds,
           (SELECT coalesce(sum(l.amount), 0)::int FROM bill_lines l WHERE l.session_id = s.id AND l.status = 'active') AS amount,
           (SELECT l.unit_price FROM bill_lines l WHERE l.session_id = s.id AND l.status = 'active' ORDER BY l.id LIMIT 1) AS unit_price,
           (SELECT l.tier FROM bill_lines l WHERE l.session_id = s.id ORDER BY l.id LIMIT 1) AS tier
    FROM technician_sessions s JOIN visits v ON v.id = s.visit_id JOIN technicians t ON t.id = s.technician_id JOIN service_items i ON i.id = s.item_id
    WHERE v.status = 'open' AND v.store_id = ${store} AND s.status IN ('waiting', 'serving', 'done')
      AND NOT EXISTS (SELECT 1 FROM session_amendments a WHERE a.session_id = s.id AND a.new_session_id IS NOT NULL)
      AND ((s.status IN ('waiting', 'serving') AND s.space_id IS NOT NULL ${only('s.space_id')})
           OR EXISTS (SELECT 1 FROM room_registrations r WHERE r.visit_id = s.visit_id AND r.status = 'open' AND s.id >= r.session_id ${only('r.space_id')}))
    ORDER BY s.id`;
  const visitIds = [...new Set([...regs.map((r) => Number(r.visitId)), ...sessions.map((s) => Number(s.visitId))])];
  const visits = new Map(
    (visitIds.length
      ? await db<VisitFact[]>`
          SELECT v.id, h.code AS tag_code, v.zone, v.member_id, m.name AS member_name, v.guest_label, b.amount_cents AS bill_amount
          FROM visits v JOIN hand_tags h ON h.id = v.tag_id JOIN bills b ON b.id = v.bill_id LEFT JOIN members m ON m.id = v.member_id
          WHERE v.id IN ${db(visitIds)}`
      : []
    ).map((v) => [Number(v.id), v]),
  );
  const usages = new Set(
    (await db<{ spaceId: number }[]>`SELECT u.space_id FROM space_usages u WHERE u.status = 'open' AND u.store_id = ${store} ${only('u.space_id')}`).map((u) => Number(u.spaceId)),
  );
  const used = new Map(
    (
      await db<{ id: number; sessionEnd: string | null; usageEnd: string | null; regEnd: string | null; restEnd: string | null }[]>`
        SELECT sp.id,
               (SELECT max(s.ended_at) FROM technician_sessions s WHERE s.space_id = sp.id AND s.status IN ('done', 'rejected') AND NOT s.room_neutral) AS session_end,
               (SELECT max(u.closed_at) FROM space_usages u WHERE u.space_id = sp.id AND u.status = 'closed') AS usage_end,
               (SELECT max(r.closed_at) FROM room_registrations r WHERE r.space_id = sp.id AND r.status = 'closed'
                  AND r.close_kind NOT IN ('visit_cancel', 'revoked', 'backfill')) AS reg_end,
               (SELECT max(r.closed_at) FROM room_registrations r WHERE r.space_id = sp.id AND r.status = 'closed' AND r.kind = 'rest'
                  AND r.close_kind IN ('checkout', 'settled')) AS rest_end
        FROM spaces sp WHERE sp.store_id = ${store} ${only('sp.id')}`
    ).map((r) => [Number(r.id), { any: later(later(r.sessionEnd, r.usageEnd), r.regEnd), worked: later(r.sessionEnd, r.usageEnd), rest: r.restEnd }]),
  );
  const bookings = await db<BookingFact[]>`
    SELECT b.id, b.booking_no, b.space_id, b.guests, b.guest_name, m.name AS member_name, b.starts_at, b.ends_at
    FROM bookings b LEFT JOIN members m ON m.id = b.member_id
    WHERE b.kind = 'space' AND b.status IN ('pending', 'confirmed') AND b.business_date = ${today} AND b.store_id = ${store} ${only('b.space_id')}
    ORDER BY b.starts_at, b.id`;

  const stateOf = new Map(states.map((s) => [Number(s.spaceId), s]));
  const out = new Map<number, RoomFacts>();
  for (const sp of spaces) {
    const id = Number(sp.id);
    const state = stateOf.get(id) ?? null;
    const mine = regs.filter((r) => Number(r.spaceId) === id);
    // 休息大厅的床位（福田店 FT-12）：技师下钟就空出来——钟都结束了的客人不再占床位，也不让床位转待清（只有手动标的才待清）
    const lobby = isLobbyBusinessType(sp.businessType);
    // 轰趴房（店主 2026-12-16，docs/CRM_ROOM_FLOW.md 第 59 节）：整间由使用单占着，房里客人的登记只管派技师——钟都下了就不算还在房里（同床位）
    const party = isPartyHostType(sp.businessType);
    const guests: GuestFact[] = mine.flatMap((r) => {
      const visit = visits.get(Number(r.visitId));
      // 这次登记里的钟单：编号不小于登记单记的那张；候排的（8.2.37，还没排技师）登记单还没有钟单，床位照样占着。
      // 另外这位客人还没结束、就在这间房的钟单也算（换项目转候排只把换的那张摘下来，同一位客人另一张还在上钟的照样在房里，
      // 补排技师以后登记单记的是新钟单、编号更大，也不能把它丢了：Codex 审查 #4992261473）
      const mineSessions = sessions.filter(
        (s) =>
          Number(s.visitId) === Number(r.visitId) &&
          ((r.sessionId !== null && Number(s.id) >= Number(r.sessionId)) || ((s.status === 'waiting' || s.status === 'serving') && s.spaceId !== null && Number(s.spaceId) === Number(r.spaceId))),
      );
      // 休息的登记（8.3.57 FL5，房11）：客人在床位上休息，钟都下了也还占着床位，离开床位（退房）或结账离店才空出来
      if ((lobby || party) && r.kind !== 'rest' && r.sessionId !== null && !mineSessions.some((s) => s.status !== 'done')) return [];
      return visit ? [{ registration: r, visit, sessions: mineSessions }] : [];
    });
    // 钟房直接派进这间房、没有登记单的：一位客人一组，只算还没结束的钟
    const registered = new Set(mine.map((r) => Number(r.visitId)));
    const loose = sessions.filter((s) => Number(s.spaceId) === id && s.status !== 'done' && !registered.has(Number(s.visitId)));
    for (const visitId of new Set(loose.map((s) => Number(s.visitId)))) {
      const visit = visits.get(visitId);
      if (visit) guests.push({ registration: null, visit, sessions: loose.filter((s) => Number(s.visitId) === visitId) });
    }
    out.set(id, {
      space: sp,
      state,
      guests,
      usageOpen: usages.has(id),
      // 休息大厅的床位只有手动标的才待清（FT-12）；休息的客人离开床位或结账离店以后也转待清（8.3.57 FL5）。
      // 轰趴房看使用单与钟：房里客人的登记单在客人另登记、结账时才收尾，收尾的时刻不算用过（已经清好的房不会因此又变待清）
      lastUsedAt: lobby ? later(used.get(id)?.rest ?? null, state?.dirtyAt ?? null) : later((party ? used.get(id)?.worked : used.get(id)?.any) ?? null, state?.dirtyAt ?? null),
      booking: bookings.find((b) => Number(b.spaceId) === id) ?? null,
    });
  }
  return out;
}

/**
 * CRM 房态 P02 需求 2：这间房下钟后能不能自动转待清——技师服务的房间（不含休息大厅的床位），客人都登记了、都不过夜、
 * 都排了技师，钟都做完了（没有还没上、正在上的钟），没有开着的使用单。能的返回最后一个下钟的时刻，不能的为 null。
 * 钟房直接派进来、没有登记单的客人下钟时房间本来就转待清，不在这里。排队的钟另外查（看板有 queued、每分钟的任务查表）
 */
export function autoDirtyLastEnd(f: RoomFacts, service: boolean): string | null {
  if (!service || isLobbyBusinessType(f.space.businessType) || f.usageOpen || f.guests.length === 0) return null;
  let last: string | null = null;
  for (const g of f.guests) {
    const r = g.registration;
    if (!r || r.overnight || r.kind === 'rest' || r.sessionId === null || g.sessions.length === 0) return null;
    for (const s of g.sessions) {
      if (s.status !== 'done' || !s.endedAt) return null;
      last = later(last, new Date(s.endedAt).toISOString());
    }
  }
  return last;
}

export interface RoomStatusFacts {
  status: RoomStatus;
  inUse: boolean;
  dirty: boolean;
  /** 从什么时候起待清（最近一次用完的时刻） */
  dirtySince: string | null;
  /** 待查（店主 2026-12-14）：清洁完成了、还没查房，又没再用过 */
  inspect: boolean;
  /** 从什么时候起待查（清洁完成的那一刻） */
  inspectSince: string | null;
}

/** 从事实推出状态（先后见 @shared/room-center 的 roomStatusOf） */
export function statusOfFacts(f: RoomFacts): RoomStatusFacts {
  const inUse = f.guests.length > 0 || f.usageOpen;
  const cleaned = new Date(f.state?.cleanedAt ?? f.space.createdAt).getTime();
  const dirty = f.lastUsedAt !== null && new Date(f.lastUsedAt).getTime() > cleaned;
  // 待查：清洁完成时记下了等查房的时刻；查房以前又用了的是待清（再清洁完成重新记）
  const inspect = !dirty && !!f.state?.inspectAt;
  const status = roomStatusOf({ maintenance: f.state?.maintenance ?? false, blocked: !!f.state?.blockedAt, inUse, dirty, inspect, booked: f.booking !== null });
  return {
    status,
    inUse,
    dirty,
    dirtySince: status === 'dirty' ? f.lastUsedAt : null,
    inspect,
    inspectSince: status === 'inspect' && f.state?.inspectAt ? new Date(f.state.inspectAt).toISOString() : null,
  };
}

/** 卡片上的维修（不在维修为 null）：维修期间客人走了、还没清洁或查房的写 pending（店主 2026-12-18，第 70 节） */
export function maintenanceView(f: RoomFacts, st: RoomStatusFacts): RoomMaintenance | null {
  const s = f.state;
  if (!s?.maintenance) return null;
  return { reason: s.maintenanceReason ?? '', expectedAt: s.maintenanceUntil!, at: s.maintenanceAt!, byName: s.maintenanceByName ?? '', pending: st.dirty ? 'dirty' : st.inspect ? 'inspect' : null };
}

export const roomLabel = (sp: Pick<SpaceRow, 'code' | 'displayName'>) => spaceLabel(sp.code, sp.displayName);

/** 客人怎么称呼：会员名、称呼，都没有就是「手牌 A023」 */
export const guestName = (v: Pick<VisitFact, 'memberName' | 'guestLabel' | 'tagCode'>) => v.memberName ?? (v.guestLabel || `手牌 ${v.tagCode}`);

// ───────────────────────── 房态行：加锁、版本号 ─────────────────────────

/**
 * 锁房态行（id 升序）：房态中心的写操作都先拿它，同一间房上的登记、换房、退房、并房、改状态串行。
 * 还没有房态行的空间先建一行——「最近一次清洁完成」记成空间建好的时刻，与没有这一行时看板的算法一样，建行不会让待清的房间变回空闲。
 * 之后才锁来访、账单、技师队列、钟单、空间一行（各模块原来的顺序）；别的模块不锁房态行，所以没有反过来的路径。
 */
export async function lockRoomStates(tx: Tx, spaceIds: number[]): Promise<Map<number, { version: number; mergedInto: number | null; maintenance: boolean }>> {
  const ids = [...new Set(spaceIds)].sort((a, b) => a - b);
  if (ids.length === 0) return new Map();
  await tx`
    INSERT INTO space_room_states (space_id, store_id, cleaned_at)
    SELECT id, store_id, created_at FROM spaces WHERE id IN ${tx(ids)} AND store_id = ${currentStoreId()} ORDER BY id
    ON CONFLICT (space_id) DO NOTHING`;
  const rows = await tx<{ spaceId: number; version: number; mergedInto: number | null; maintenance: boolean }[]>`
    SELECT space_id, version, merged_into, maintenance FROM space_room_states
    WHERE space_id IN ${tx(ids)} AND store_id = ${currentStoreId()} ORDER BY space_id FOR UPDATE`;
  // 别家店的空间（8.0.22）：与不存在一样
  if (rows.length !== ids.length) throw notFound('房间不存在，请刷新后重试');
  return new Map(rows.map((r) => [Number(r.spaceId), { version: r.version, mergedInto: r.mergedInto === null ? null : Number(r.mergedInto), maintenance: r.maintenance }]));
}

/** 这间房并房时一起的几间（它并入的主房、并入它的几间）：加锁前先看一眼，好把它们的房态行一起按 id 升序锁上 */
export async function mergePartners(db: Db, spaceId: number): Promise<number[]> {
  const rows = await db<{ id: number }[]>`
    SELECT merged_into AS id FROM space_room_states WHERE space_id = ${spaceId} AND merged_into IS NOT NULL
    UNION SELECT space_id FROM space_room_states WHERE merged_into = ${spaceId}`;
  return rows.map((r) => Number(r.id)).sort((a, b) => a - b);
}

/** 页面上看到的房态版本号对不上：这间房刚被别人动过（或这一笔已经做过了、是迟到的重发），拒绝 */
export function assertRoomVersion(actual: number, expected: number, label: string) {
  if (actual !== expected) throw conflict('ROOM_STATE_MOVED', `${label} 的状态刚刚变了（别的终端动过，或这一步已经做过），请刷新后再操作`);
}

/** 版本号加一（这间房每一次写操作都加；带着旧版本号迟到的请求因此对不上） */
export async function bumpRoomVersion(tx: Tx, spaceIds: number[], staffId: number, at: Date) {
  if (spaceIds.length === 0) return;
  await tx`UPDATE space_room_states SET version = version + 1, updated_at = ${at}, updated_by = ${staffId} WHERE space_id IN ${tx([...new Set(spaceIds)])}`;
}

/** 记一条房间事件，返回它的编号（带操作编号的房间动作把第一条记进 idempotency_keys，查回时按它找） */
export async function logRoomEvent(tx: Tx, e: { spaceId: number; kind: RoomEventKind; registrationId?: number | null; detail?: Record<string, unknown>; staffId: number; at: Date }): Promise<number> {
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO space_room_events (space_id, kind, registration_id, detail, staff_id, created_at)
    VALUES (${e.spaceId}, ${e.kind}, ${e.registrationId ?? null}, ${tx.json((e.detail ?? {}) as never)}, ${e.staffId}, ${e.at})
    RETURNING id`;
  return Number(row!.id);
}

/** 房态中心登记各批接口时共用的（room-center.ts 给）：看板，和对一间房做的动作——核对房间在本店，做完回看板 */
export interface RoomRouteKit {
  board: (req: { actor: Actor }) => Promise<unknown>;
  onRoom: (run: (deps: Deps, spaceId: number, raw: unknown, ctx: OpContext) => Promise<unknown>) => (req: FastifyRequest) => Promise<unknown>;
}
