// 房态中心（8.1.15，docs/ROOM_CENTER_V8115.md）的写操作：登记、续钟、换房、退房、并房 / 拆并、维修 / 恢复、标待清 / 清洁完成，
// 以及从房态中心给派对房开单。钱只走原来的路：登记、续钟都是前台挂账（frontdesk/bills.ts 的 postChargesTx，同一个事务里建钟单、派技师），
// 派对房开单是使用单（usages.ts 的 openUsageTx），这里不另写一遍金额、技师、幂等的核对。
//
// 加锁顺序（写进 docs/LOCKING.md 第 1 节）：先锁房态行（space_room_states，id 升序；并房的几间一起锁），之后照各模块原来的顺序——
//   · 登记、续钟：房态行 → 来访 → 账单 → 技师队列 → 空间一行（共享锁）→ 钟单 → 技师状态 → 技师预约咨询锁 → 当前位置；之后只插入登记单与事件；
//   · 派对房开单：房态行 → 来访（共享锁）→ 空间一行（FOR NO KEY UPDATE）→ 当前位置；
//   · 换房：两间房的房态行 → 钟单一行（id 升序）→ 新房间的空间一行（共享锁）→ 当前位置 → 登记单；
//   · 退房：房态行 → 登记单（id 升序）；读账单、钟单不加锁；
//   · 维修：房态行 → 空间一行（FOR NO KEY UPDATE，与派钟、换房间、开单的空间锁排队）；恢复、标待清、清洁完成、并房、拆并只锁房态行。
// 别的模块里只有钟房选房间也锁房态行，同样最先锁（clockroom-rooms.ts，防并发 BK8），使用单只读它上面的「维修」；结账、撤销来访在各自的锁之后锁登记单——都没有反过来的路径。
// 登记、续钟记成「挂账」的操作编号（bill_post），派对房开单记成 usage_open；换房、退房、并房、拆并记成 space_dispatch，
// 维修、恢复、标待清、清洁完成记成 space_state（8.1.16，迁移 193）：超时、断网以后都照前台的「结果待确认」查回、原样重提或确认作废。
// 这八样另外带页面看到的房态版本号（每次写操作加一），是第二道核对：两个人同时点、带着旧状态重做的，对不上就拒绝。

import { z } from 'zod';
import { PRICE_TIERS, type ClockKind } from '@shared/catalog';
import { EXTEND_MODES, quoteExtension } from '@shared/clockroom';
import { formatYuan } from '@shared/money';
import { can } from '@shared/permissions';
import { OVERNIGHT_WAIVE_LABEL, overnightRefusal } from '@shared/room-overnight';
import {
  MAX_MAINTENANCE_DAYS,
  MAX_MAINTENANCE_REASON,
  MAX_ROOM_NOTE,
  MAX_SELLER_NO,
  MAX_START_BACKDATE_MINUTES,
  asksOvernight,
  hostsTechnicians,
  isLobbyBusinessType,
  isPartyHostType,
  isRoomStatusOnly,
  notHostText,
  partyHostsItems,
  partyNotOpenText,
  roomKindOf,
  type RoomActionResult,
  type RoomCheckoutPreview,
  type RoomEventKind,
  type RoomSellerLookup,
  type RoomSource,
} from '@shared/room-center';
import { CALL_TYPE_LABELS, CALL_TYPES, TECH_TIER_LABELS } from '@shared/technicians';
import type { UsageDetail } from '@shared/usages';
import { isWormholeType, newRoomFeeApplies, type RoomCenterRules } from '@shared/room-center-rules';
import type { Db, Tx } from '../db';
import type { Deps, OpContext } from '../lib/context';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { parse, positiveCents } from '../lib/validate';
import { loadClockroomRules, lockServiceSpace, setSessionSpaceTx } from './clockroom';
import { extensionLine } from './clockroom-extend';
import { lockBookingsForRoomTx, prepareRoomBookingTx, type LockedRoomBooking } from './room-center-bookings';
import { PostInput, postChargesTx } from './frontdesk/bills';
import { assertBillUnlocked, assertOpen, businessDate, hashRequest, lockVisits, runIdempotent, saveKey } from './frontdesk/common';
import {
  assertRoomVersion,
  bumpRoomVersion,
  guestName,
  loadRoomFacts,
  lockRoomStates,
  logRoomEvent,
  mergePartners,
  roomLabel,
  statusOfFacts,
  type GuestFact,
  type RoomFacts,
  type RoomStatusFacts,
} from './room-center-core';
import { getUsage, loadUsageRules, OpenUsageInput, openUsageTx } from './usages';
import { carryFeeRunTx, chargeRoomEndFeeTx, loadRoomCenterRules, quoteRoomFee } from './room-center-fees';
import { leaveSharedRoomTx, othersInRoomSql, queuedClockSql } from './room-center-leave';
import { endIdleFeeRunsTx } from './room-fee-runs-core';
import { roomOvernightOf, waiveRoomFeeLineTx } from './room-overnight';
import { assertDesignatedIdle, assertNoBookingClash, conflictText, guestConflicts, remainingMinutes } from './room-center-conflicts';
import { assertItemsFitRoom, claimRoomForItem, takeHeldRoom, type RoomFitOverrideRecord } from './room-waits';
import { recordAwaitAssignCutInTx } from './vip-queue-state';
import { refuseAsStatusOnly, refuseOpening } from './room-center-cards';
import { memberGradeBadges } from './membership';
import { tagCodeInput, visitOfTag } from './room-tag-guest';
import { plannedEndMs } from '@shared/clockroom';

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');
const expectedVersion = z.number('缺少房态版本号，请刷新页面后重试').int().min(0);

export interface Opened {
  facts: Map<number, RoomFacts>;
  versions: Map<number, { version: number; mergedInto: number | null; maintenance: boolean }>;
  usageTypes: string[];
}

/**
 * 写操作的开头：锁住这几间房的房态行（连同它们并房的伙伴，id 升序），再读一次这些房间的事实。
 * 加锁之前先看一眼并房的伙伴；锁住以后再看一眼，多出来没锁到的（刚好有人并房）让页面刷新重来。
 */
export async function openRooms(tx: Tx, today: string, primary: number[]): Promise<Opened> {
  const ids = new Set(primary);
  for (const id of primary) for (const p of await mergePartners(tx, id)) ids.add(p);
  const versions = await lockRoomStates(tx, [...ids]);
  for (const id of primary) {
    for (const p of await mergePartners(tx, id)) if (!versions.has(p)) throw conflict('ROOM_STATE_MOVED', '房间的并房关系刚刚变了，请刷新后再操作');
  }
  const facts = await loadRoomFacts(tx, today, [...versions.keys()]);
  return { facts, versions, usageTypes: (await loadUsageRules(tx)).businessTypes };
}

export function roomOf(o: Opened, spaceId: number): { room: RoomFacts; st: RoomStatusFacts; kind: RoomSource; label: string; version: number } {
  const room = o.facts.get(spaceId);
  if (!room) throw notFound('房间不存在，请刷新后重试');
  return { room, st: statusOfFacts(room), kind: roomKindOf(room.space.businessType, o.usageTypes), label: roomLabel(room.space), version: o.versions.get(spaceId)!.version };
}

export const HOTEL_ELSEWHERE = '客房的入住、退房与房态在客房的入住单、「改房态」里办（房态中心的客房卡片会打开它们）';

/** 占用的房间被拦时的说法（店主 2026-12-18，docs/CRM_ROOM_FLOW.md 第 70 节） */
export const blockedText = (label: string, reason: string | null) => `${label} 占用中${reason ? `（${reason}）` : ''}：不能安排项目、开房、计费，取消占用以后才能用，请换一间`;

/**
 * 能不能开这间房（登记、开单、换进来）：占用、待清、待查的不行；有人用着的不行（同房加人除外）。
 * 店主 2026-12-18（docs/CRM_ROOM_FLOW.md 第 70 节）：维修的房间不参与自动派房（autoRoom 的拒绝），手动派照常；
 * 占用的房间什么都不能开，取消占用以后才能用。派对房的开单照旧拦维修（openRoomUsage、usages.ts，待确认 RF133）。
 * 有人用着的（CRM 房态 P02 需求 6 重房检查）写出冲突的单号、客人、时段，details.conflicts 给页面「查看冲突订单」
 */
export function assertOpenable(x: { room: RoomFacts; st: RoomStatusFacts; label: string }, join: boolean, timeZone: string, opts: { autoRoom?: boolean } = {}) {
  const { room, st, label } = x;
  if (!room.space.active || !room.space.sellable) throw conflict('SPACE_INACTIVE', `${label} 在空间台账里停用或不可售，请换一间`);
  if (room.state?.blockedAt) throw conflict('ROOM_BLOCKED', blockedText(label, room.state.blockedReason));
  if (room.state?.maintenance && opts.autoRoom) {
    throw conflict('ROOM_MAINTENANCE', `${label} 在维修（${room.state.maintenanceReason ?? ''}），不参与自动派房：要用请手动选这间，或换一间`);
  }
  if (st.inUse) {
    if (join) return;
    const list = guestConflicts(x);
    const who = list.length ? `：${list.map((c) => conflictText(c, timeZone)).join('；')}` : '';
    throw conflict('ROOM_IN_USE', `${label} 这个时段已有有效订单${who}，请换一间；同一间房再加一位客人，点开这间房用「同房加人」`, { conflicts: list });
  }
  if (st.dirty) throw conflict('ROOM_DIRTY', `${label} 待清，点「清洁完成」以后才能用`);
  // 店主 2026-12-14：待清 → 待查 → 空闲，查房完成以前同样不能开
  if (st.inspect) throw conflict('ROOM_INSPECT', `${label} 待查，查房员点「查房完成」以后才能用`);
}

const tagsOf = (guests: GuestFact[]) => guests.map((g) => g.visit.tagCode);

/**
 * CRM 房态 P01 需求 3（店主 2026-12-08）：按房间的核定人数（空间台账的容量）拦——这几位客人进来以后超过容量的拒绝（ROOM_FULL）。
 * 已经在这间房里的不重复算；没填容量的房间、后台「房态中心规则」关了「按核定人数拦」的不拦。登记、同房加人、换房（整间、单独一位）都走这里
 */
export function assertRoomCapacity(x: { room: RoomFacts; label: string }, visitIds: number[], rules: Pick<RoomCenterRules, 'capacityCheck'>) {
  const full = roomFullText(x, visitIds, rules);
  if (full !== null) throw conflict('ROOM_FULL', full);
}

/** 这几位进来会不会超过核定人数：超了返回说法，没超为 null。本来就都在房里的（没有多一个人）不算超——值班经理放行过的房间照常加项目 */
export function roomFullText(x: { room: RoomFacts; label: string }, visitIds: number[], rules: Pick<RoomCenterRules, 'capacityCheck'>): string | null {
  const cap = x.room.space.capacity === null ? 0 : Number(x.room.space.capacity);
  if (!rules.capacityCheck || cap <= 0) return null;
  const here = new Set(x.room.guests.map((g) => Number(g.visit.id)));
  const after = new Set([...here, ...visitIds]).size;
  if (after <= cap || after === here.size) return null;
  const who = tagsOf(x.room.guests);
  return `已达房间人数上限：${x.label} 核定 ${cap} 人，现在 ${here.size} 位${who.length ? `（手牌 ${who.join('、')}）` : ''}，再进 ${after - here.size} 位就超了；请换一间${cap > 1 ? '人数够的' : ''}房间`;
}

/**
 * 这间房归在哪个房型（启用的房态中心房型；没归房型的按业态本身算一类）：换房只能换同类型的（福田店 FT-11）。
 * 房型台账按房号直接指定的房型（那个房型在用）在先，没指定的按业态（迁移 910）
 */
export async function roomCategoryOf(db: Db, space: { businessType: string; roomCategoryId: number | null }): Promise<{ key: string; name: string }> {
  const businessType = space.businessType;
  const [c] = await db<{ id: number; name: string }[]>`
    SELECT id, name FROM room_categories WHERE store_id = ${currentStoreId()} AND active
      AND (id = ${space.roomCategoryId === null ? null : Number(space.roomCategoryId)} OR ${businessType} = ANY(business_types))
    ORDER BY (id = ${space.roomCategoryId === null ? null : Number(space.roomCategoryId)}) IS TRUE DESC, sort_order, id LIMIT 1`;
  return c ? { key: `c${c.id}`, name: c.name } : { key: `t:${businessType}`, name: businessType };
}

/**
 * 换房能不能换到这一间（整间换、只换一位同一个口径）：同一个房型照旧能换（福田店 FT-11）；门店打开「新房费计价」以后，
 * 同一个房间类型（价格表的组）里的房型之间也能换，房费从换的那刻按新房型（房间价格表 5e-2c，docs/ROOM_PRICE_TABLE.md 第 8 节第 8 条）。
 * 在计费的房换到收法不一样的房型，换房那一步再拦（carryFeeRunTx）。返回换去那间的房型编号（没归房型的为 null）
 */
export async function assertMoveRoomType(
  tx: Tx,
  from: { label: string; space: { businessType: string; roomCategoryId: number | null } },
  to: { label: string; space: { businessType: string; roomCategoryId: number | null } },
  at: Date,
): Promise<number | null> {
  const [fromCat, toCat] = [await roomCategoryOf(tx, from.space), await roomCategoryOf(tx, to.space)];
  const toId = toCat.key.startsWith('c') ? Number(toCat.key.slice(1)) : null;
  if (fromCat.key === toCat.key) return toId;
  const rules = await loadRoomCenterRules(tx);
  const priced = rules.newRoomFee.enabled && newRoomFeeApplies(rules, at);
  if (priced && toId !== null && fromCat.key.startsWith('c')) {
    const groups = await tx<{ groupId: number | null }[]>`
      SELECT group_id FROM room_categories WHERE id IN ${tx([Number(fromCat.key.slice(1)), toId])} AND store_id = ${currentStoreId()}`;
    if (groups.length === 2 && groups[0]!.groupId !== null && Number(groups[0]!.groupId) === Number(groups[1]!.groupId)) return toId;
  }
  throw unprocessable(
    'MOVE_OTHER_TYPE',
    priced
      ? `${from.label} 是「${fromCat.name}」，${to.label} 是「${toCat.name}」，不在同一个房间类型：换房只能在同一个房间类型（价格表的一组）里换`
      : `${from.label} 是「${fromCat.name}」，${to.label} 是「${toCat.name}」：换房只能换同类型的房间，请换一间「${fromCat.name}」`,
  );
}

// ───────────────────────── 房间动作的操作编号（8.1.16） ─────────────────────────

/** 房间动作的两类操作编号：改房态（维修、恢复、标待清、清洁完成）、调度（换房、退房、并房、拆并）——作废时按各自的权限 */
type RoomOp = 'space_state' | 'space_dispatch';

/**
 * 换房、退房、并房、拆并、维修、恢复、标待清、清洁完成：带操作编号，照前台的「结果待确认」——同一个编号原样重提返回第一次的结果、
 * 不再做一遍（两次几乎同时到的，后到的那次撞上版本号以后也按编号查回）；换了内容拒绝；确认作废以后原请求再到整笔不做
 * （saveKey 写编号前在编号的咨询锁里核对作废登记，作废先登记的整笔回滚）。编号记在 idempotency_keys，ref_id 是这一步记下的
 * 第一条房间事件。房态版本号照旧在 body 里核对，是第二道。
 */
export async function runRoomOp(deps: Deps, ctx: OpContext, opts: { key: string; opType: RoomOp; requestHash: string }, body: (tx: Tx, at: Date, today: string) => Promise<number>) {
  await runIdempotent(deps, opts, async (tx) => {
    const at = ctx.at ?? new Date();
    const eventId = await body(tx, at, await businessDate(tx, deps, at));
    await saveKey(tx, opts.key, opts.opType, opts.requestHash, eventId, ctx.actor.id);
    return eventId;
  });
}

/** 「结果待确认」按编号查回（frontdesk/visits.ts 的 lookupFrontdeskOp）：编号记下的那一条房间事件 */
export async function roomActionOf(db: Db, eventId: number): Promise<RoomActionResult> {
  const [e] = await db<{ id: number; spaceId: number; kind: RoomEventKind; createdAt: string }[]>`
    SELECT id, space_id, kind, created_at FROM space_room_events WHERE id = ${eventId}`;
  if (!e) throw notFound('这条房间记录不存在');
  return { eventId: Number(e.id), spaceId: Number(e.spaceId), kind: e.kind, at: new Date(e.createdAt).toISOString(), replayed: true };
}

// ───────────────────────── 出单员 ─────────────────────────

/**
 * 出单员的工号：先找员工名单（柚子饭堂的全员名单，在职的）里的工号，没有再按系统账号的登录名找（都不分大小写）。
 * 找不到拒绝——工号写错了登记不上，不会记成一个不存在的人。
 */
export async function findSeller(db: Db, no: string): Promise<RoomSellerLookup> {
  const key = no.trim();
  if (!key) throw unprocessable('SELLER_REQUIRED', '请填写开单员的工号');
  const [emp] = await db<{ empNo: string; name: string }[]>`SELECT emp_no, name FROM canteen_employees WHERE emp_no = upper(${key}) AND active`;
  if (emp) return { no: emp.empNo, name: emp.name };
  const [st] = await db<{ username: string; displayName: string }[]>`
    SELECT username, display_name FROM staff WHERE username = lower(${key}) AND active AND NOT system`;
  if (st) return { no: st.username, name: st.displayName };
  throw unprocessable('SELLER_NOT_FOUND', `没有工号「${key}」的在职员工：开单员填员工名单里的工号，或系统账号的登录名（不填记登录账号）`);
}

/**
 * 开单员（店主 2026-12-14：开房、项目安排出单时在下面填「开单员」，选填）：填了的照 findSeller 核对，
 * 没填的记这次登录的系统账号（登录名、显示名），不再要求页面先核对自己的工号
 */
export async function sellerOf(db: Db, no: string, ctx: Pick<OpContext, 'actor'>): Promise<RoomSellerLookup> {
  return no.trim() ? findSeller(db, no) : { no: ctx.actor.username, name: ctx.actor.displayName };
}

/**
 * 房内加项目 / 加钟独立指定出单员（店主 2026-12-19，迁移 1026）：填了工号就校验并写入 bill_line_sellers（只追加），
 * 留空不写，康美出单统计查询时自动继承所属登记单首单开单员。与技师侧「提成人 / 扩钟人」（room_credit_marks）完全分离。
 */
export async function recordBillLineSellerTx(tx: Tx, a: { billLineId: number; sellerNo?: string; actorId: number; at: Date }): Promise<RoomSellerLookup | null> {
  const key = a.sellerNo?.trim() ?? '';
  if (!key) return null;
  const seller = await findSeller(tx, key);
  await tx`
    INSERT INTO bill_line_sellers (bill_line_id, seller_no, seller_name, created_by, created_at)
    VALUES (${a.billLineId}, ${seller.no}, ${seller.name}, ${a.actorId}, ${a.at})`;
  return seller;
}

// ───────────────────────── 登记 ─────────────────────────

export const RegisterInput = z
  .object({
    clientKey,
    tagCode: tagCodeInput('请填写手牌号'),
    itemId: z.number('请选择项目').int().positive('请选择项目'),
    /** 档次（价格档）；价格跟技师等级时不带，按技师的等级定 */
    tier: z.enum(PRICE_TIERS, '档次不正确').optional(),
    quantity: z.number('请填写钟数').int('钟数要是整数').min(1, '钟数至少为 1').max(9, '一次最多 9 个钟').default(1),
    /** 候排（8.2.37 5.1）时不带：先开房、暂不指定技师 */
    technicianId: z.number('请选择技师').int().positive('请选择技师').optional(),
    callType: z.enum(CALL_TYPES, '上钟方式应为轮钟、点钟或扩钟'),
    skipReason: z.string().trim().max(100, '原因最多 100 字').optional(),
    /** 8.2.37 5.1：轮钟先开房、暂不指定技师（候排），房间进「待排钟」，有空闲技师时再补排。不带时与以前的请求一样（摘要不变） */
    awaitTech: z.boolean().optional(),
    /** 店主 2026-12-16：关联的技师预约（已到店或待使用）；开单时自动核销到店并写入钟单 booking_id。不带时与以前的请求一样（摘要不变） */
    bookingId: z.number('预约编号不正确').int().positive().optional(),
    /** 开单员（原「出单员」）的工号。店主 2026-12-14：选填，空着记这次登录的系统账号（`sellerOf`） */
    sellerNo: z.string('开单员的工号不正确').trim().max(MAX_SELLER_NO, `工号最多 ${MAX_SELLER_NO} 位`).default(''),
    note: z.string().trim().max(MAX_ROOM_NOTE, `备注最多 ${MAX_ROOM_NOTE} 字`).default(''),
    /** 开始时间：现在开始 / 已经开始了（补记几点开始的）/ 稍后上钟（先占房，技师到了再点上钟） */
    start: z.enum(['now', 'at', 'later'], '请选择开始时间'),
    startedAt: z.iso.datetime({ offset: true, message: '开始时间不正确' }).optional(),
    /** 同房加人：这间房已经有客人，再登记一位（休息大厅不行，PC24） */
    join: z.boolean().default(false),
    /** 客人是否过夜（按摩房、足浴房、SPA 房问，PC25） */
    overnight: z.boolean().default(false),
    /** 括单（福田店 FT-07）：技师自己约的客人；只能点钟（就是约他的那位技师）。不带时与以前的请求一样（摘要不变） */
    bracket: z.boolean().optional(),
    /** 房态优化需求 6（店主 2026-12-11）：加入 VIP 队列（候排补排技师时排在普通单前面）。不带时与以前的请求一样（摘要不变） */
    vip: z.boolean().optional(),
    /** 房态优化需求 10：房间是系统推荐（自动排房）的，记进排房记录。不带时与以前的请求一样 */
    autoRoom: z.boolean().optional(),
    /** 特殊情况：康美部员工手动二次确认后硬性安排到不支持房型（客房除外，自动排房禁用）。不带时与以前的请求一样（摘要不变） */
    overrideRoomFit: z.boolean().optional(),
    expectedTotal: positiveCents('本次合计'),
  })
  .refine((v) => v.start !== 'at' || !!v.startedAt, '已经开始了的，请填写几点开始的')
  .refine((v) => (v.awaitTech ? v.technicianId === undefined : v.technicianId !== undefined), '请选择技师（全员上钟时可以选「暂不指定技师」先开房）')
  .refine((v) => !v.awaitTech || (v.callType === 'rotation' && !v.bracket && v.start === 'later' && v.bookingId === undefined), '暂不指定技师只用于轮钟：补排技师后技师到房再开始')
  .refine((v) => !v.bracket || v.callType === 'designated', '括单是技师自己约的客人，上钟方式请选点钟（约他的那位技师）');

/**
 * 休息大厅的床位上、钟都已结束的登记（福田店 FT-12：下钟即空出床位，登记单在客人另登记或结账时收尾）的条件；
 * 候排（8.2.37，还没排技师）的登记不算结束。休息的登记（8.3.57 FL5）手上没有还没结束的钟就算：客人去别处登记即离开床位
 */
export const finishedLobbyRegSql = (db: Db | Tx) => db`
  ((r.session_id IS NOT NULL OR r.kind = 'rest')
   AND NOT EXISTS (SELECT 1 FROM technician_sessions s WHERE s.visit_id = r.visit_id AND (s.id >= coalesce(r.session_id, 0) OR s.space_id = r.space_id) AND s.status IN ('waiting', 'serving')))`;

/**
 * 这位客人已经登记在别的房间：一位客人同时只登记在一间房。
 * 休息大厅的床位上钟都下了的（FT-12）不算占着：在这里把那张登记单按退房收尾（锁那一行；不动那张床位的房态行），再登记新的。
 * 轰趴房里钟都下了的同样（店主 2026-12-16，第 59 节）：整间由使用单占着，登记只管派技师。
 * 同房还有别人、他先做完了的，也算离开那间（试营业前排查，2026-12-31，room-center-leave.ts）；to 是这次登记去的那间
 */
export async function assertNotRegistered(tx: Tx, visitId: number, tagCode: string, actorId: number, at: Date, to: { spaceId: number; label: string }) {
  const [r] = await tx<{ id: number; spaceId: number; code: string; displayName: string; businessType: string; finished: boolean; billAmount: number; othersOpen: boolean; queued: boolean }[]>`
    SELECT r.id, r.space_id, sp.code, sp.display_name, sp.business_type, ${finishedLobbyRegSql(tx)} AS finished, b.amount_cents AS bill_amount,
           ${othersInRoomSql(tx)} AS others_open, ${queuedClockSql(tx)} AS queued
    FROM room_registrations r JOIN spaces sp ON sp.id = r.space_id JOIN visits v ON v.id = r.visit_id JOIN bills b ON b.id = v.bill_id
    WHERE r.visit_id = ${visitId} AND r.status = 'open' FOR UPDATE OF r`;
  if (!r) return;
  if ((isLobbyBusinessType(r.businessType) || isPartyHostType(r.businessType)) && r.finished) {
    await tx`
      UPDATE room_registrations SET status = 'closed', closed_at = greatest(opened_at, ${at}), closed_by = ${actorId}, close_kind = 'checkout', unpaid_cents = ${Number(r.billAmount)}
      WHERE id = ${r.id}`;
    return;
  }
  if (r.finished && r.othersOpen && Number(r.spaceId) !== to.spaceId) {
    const left = { id: Number(r.id), spaceId: Number(r.spaceId), visitId, tagCode, label: roomLabel(r), billAmount: Number(r.billAmount), queued: r.queued };
    return leaveSharedRoomTx(tx, left, { at, actorId, to: to.label });
  }
  throw conflict('GUEST_REGISTERED', `手牌 ${tagCode} 的客人还登记在 ${roomLabel(r)}：先在那间房退房，或用「换房」换过来`);
}

/**
 * 卡片式登记（技师服务的房间）：挂账 + 派钟 + 占房在一个事务里。
 * 挂账、建钟单、核对技师与价格、写操作编号都由 postChargesTx 做（与钟房派钟同一条路）；这里在它前面锁房态行、核对房间能不能开，
 * 在它后面补记开始时间、写登记单与房间事件。任何一步不过整笔回滚：不会挂了账没占房，也不会占了房没挂账。
 * CRM 房态 P04 需求 12「项目安排」一次出几单（room-center-batch.ts）走同样的两段：先逐行 prepareRegister，再逐行 finishRegister
 */
export async function registerRoom(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(RegisterInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'room_register', spaceId, ...payload });
  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const today = await businessDate(tx, deps, at);
    // 加锁顺序：若关联技师预约，在锁房态行（space_room_states）之前先锁 bookings 行，与 bookings 模块同向
    const lockedBookings = await lockBookingsForRoomTx(tx, [input.bookingId]);
    const opened = await openRooms(tx, today, [spaceId]);
    const plan = await prepareRegister(tx, deps, { spaceId, input, opened, at, ctx }).catch((e) => refuseOpening(ctx.actor, roomOf(opened, spaceId).label)(e));
    if (input.awaitTech) {
      return registerAwaiting(tx, {
        input,
        key,
        requestHash,
        x: plan.x,
        spaceId,
        visitId: plan.visitId,
        seller: plan.seller,
        at,
        today,
        ctx,
        rules: plan.rules,
        roomFitOverride: plan.roomFitOverride,
      });
    }
    return finishRegister(tx, deps, plan, { key, requestHash, at, today, ctx, lockedBookings });
  });
}

/** 登记的前半段核对完的结果：后半段（挂账、派钟、写登记单）照它做 */
export interface RegisterPlan {
  input: z.infer<typeof RegisterInput>;
  spaceId: number;
  x: { room: RoomFacts; label: string };
  rules: RoomCenterRules;
  seller: RoomSellerLookup;
  visitId: number;
  startedAt: Date | null;
  /** 进的是有人的房间：同房加人，或开着的轰趴房（店主 2026-12-16）——钟房同时派进来的别的客人不算撞房 */
  together: boolean;
  /** 特殊情况跨房型安排记录（确认放行后写入房间事件与审计） */
  roomFitOverride: RoomFitOverrideRecord | null;
}

/**
 * 登记的前半段（房态行已锁）：房间能不能开（维修、待清、重房、预约冲突、核定人数）、项目、客人、出单员、开始时间；
 * 锁这位客人开着的登记单（id）、排队等房的那一行，不锁来访。
 * batchBefore：「项目安排」同一批里排在前面、进同一间房的客人（来访 id）——这一位按同房加人核对，核定人数把他们算进去
 */
export async function prepareRegister(
  tx: Tx,
  deps: Deps,
  a: { spaceId: number; input: z.infer<typeof RegisterInput>; opened: Opened; at: Date; ctx: OpContext; batchBefore?: number[] },
): Promise<RegisterPlan> {
  const { spaceId, input, opened, at, ctx } = a;
  const x = roomOf(opened, spaceId);
  const rules = await loadRoomCenterRules(tx);
  const wormhole = isWormholeType(rules, x.room.space.businessType);
  // 店主 2026-12-16（docs/CRM_ROOM_FLOW.md 第 59 节）：轰趴房开单计时以后，能给房里的客人登记康美项目；房间由使用单占着，登记按同房加人进
  const party = partyHostsItems(x.kind, x.room.space.businessType, wormhole);
  // 休息大厅的床位（福田店 FT-16）也能登记：开单选床位、技师、项目，下钟即空（FT-12）；虫洞位、电竞机位、娱乐室不行（店主 2026-12-15 需求 3）
  if (!party && !hostsTechnicians(x.kind, x.room.space.businessType, wormhole)) {
    throw unprocessable('ROOM_NOT_SERVICE', x.kind === 'hotel' ? HOTEL_ELSEWHERE : notHostText(x.label, x.room.space.businessType, wormhole));
  }
  if (party && !x.room.usageOpen) throw conflict('PARTY_NOT_OPEN', partyNotOpenText(x.label));
  if (input.join && isLobbyBusinessType(x.room.space.businessType)) throw unprocessable('LOBBY_NO_JOIN', `${x.label} 是休息大厅，不能同房加人：请另选一个位置登记`);
  if (input.overnight && !asksOvernight(x.kind, x.room.space.businessType)) throw unprocessable('OVERNIGHT_NOT_HERE', `${x.label} 不登记过夜（只有按摩房、足浴房、SPA 房问）`);
  assertOpenable(x, input.join || party, deps.config.timezone, { autoRoom: input.autoRoom });
  // 8.2.37 5.2：技师到房核对手牌开着时，计时从核对通过那一刻起——登记只能「稍后上钟」（技师到房核对后开始）
  if (rules.tagCheck && input.start !== 'later') {
    throw unprocessable('TAG_CHECK_REQUIRED', '技师到房与客人核对手牌后才开始计时：开始时间请选「稍后上钟」（后台「房态中心规则」里可以关掉到房核对）');
  }
  const seller = await sellerOf(tx, input.sellerNo, ctx);
  // 价目表的项目（重做第五批，PC23）：时长由项目带出，不自选钟数——一次登记一个项目
  const [picked] = await tx<{ catalogKey: string | null; durationMinutes: number | null; name: string }[]>`
    SELECT catalog_key, duration_minutes, name FROM service_items WHERE id = ${input.itemId}`;
  if (picked?.catalogKey && picked.durationMinutes !== null && input.quantity !== 1) {
    throw unprocessable('CATALOG_FIXED_DURATION', `「${picked.name}」的时长由价目表带出（${picked.durationMinutes} 分钟），不能自选钟数`);
  }
  // CRM 房态 P02 需求 6：这一单的时段（现在起项目时长 × 钟数）和这间房今天的预约重叠的拒绝；项目没写时长的照派钟按钟房规则的默认分钟数
  // 轰趴房已经开着（使用单占着），预约冲突是开单那时的事，这里不再按这一钟核对
  const perClock = picked?.durationMinutes ?? (await loadClockroomRules(tx)).defaultMinutes;
  if (!party) await assertNoBookingClash(tx, x, at, perClock * input.quantity, deps.config.timezone);
  const guest = await visitOfTag(tx, input.tagCode, '，请核对牌号；客人要先在发卡台接待、领手牌');
  const visitId = Number(guest.id);
  await assertNotRegistered(tx, visitId, input.tagCode, ctx.actor.id, at, { spaceId, label: x.label });
  // 轰趴房这类开房计时房的人位只提醒不拦（店主 2026-12-15 FJ34），给房里的客人安排项目也不按核定人数拦
  if (!party) assertRoomCapacity(x, [...(a.batchBefore ?? []), visitId], rules);
  // 特殊情况跨房型安排：自动排房严禁跨房型；仅康美部员工/具备「项目安排」权限的账号手动二次确认后才允许
  if (input.overrideRoomFit && input.autoRoom) {
    throw unprocessable('AUTO_ROOM_NO_OVERRIDE', '自动排房不能跨房型安排：如需特殊情况安排，请手动选房并二次确认');
  }
  if (input.overrideRoomFit && !can(ctx.actor, 'room.arrange')) {
    throw forbidden('仅康美部员工或具备「项目安排」权限的账号可在特殊情况下跨房型安排');
  }
  // 1206-05：项目的可用房型、房间；房间留给了排队的别人不能用；登记进留给自己的房间（或排队时要做的项目）这一位的排队结束
  const roomFitOverride = await claimRoomForItem(tx, {
    spaceId,
    businessType: x.room.space.businessType,
    roomCategoryId: x.room.space.roomCategoryId,
    label: x.label,
    itemId: input.itemId,
    visitId,
    at,
    actorId: ctx.actor.id,
    overrideRoomFit: input.overrideRoomFit,
  });
  // 开始时间（补记的）：不用查库的几条先核对
  const startedAt = input.start === 'at' ? new Date(input.startedAt!) : null;
  if (startedAt) {
    if (startedAt.getTime() > at.getTime() + 60_000) throw unprocessable('START_IN_FUTURE', '开始时间比现在还晚：还没开始的请选「稍后上钟」');
    if (startedAt.getTime() < at.getTime() - MAX_START_BACKDATE_MINUTES * 60_000) {
      throw unprocessable('START_TOO_EARLY', `开始时间最多补记到 ${MAX_START_BACKDATE_MINUTES} 分钟以前，再早的请按实际情况处理（补录纸质单在发卡台）`);
    }
    if (startedAt.getTime() < new Date(guest.checkedInAt).getTime()) throw unprocessable('START_BEFORE_CHECKIN', '开始时间比这位客人入场还早，请核对');
  }
  return { input, spaceId, x, rules, seller, visitId, startedAt, together: input.join || party, roomFitOverride };
}

/**
 * VIP 队列（房态优化需求 6）：勾了的记下客人此刻的会员等级（散客 0）；后台关了 VIP 队列的不收（VIP_QUEUE_OFF）。没勾的为 null
 */
export async function vipOf(tx: Tx, a: { vip?: boolean; visitId: number; today: string; rules: RoomCenterRules }): Promise<{ level: number } | null> {
  if (!a.vip) return null;
  if (!a.rules.vipQueue.enabled) throw unprocessable('VIP_QUEUE_OFF', '后台没有开 VIP 队列（「房态中心规则」），请不要勾「加入 VIP 队列」');
  const [v] = await tx<{ memberId: number | null }[]>`SELECT member_id FROM visits WHERE id = ${a.visitId}`;
  if (!v?.memberId) return { level: 0 };
  const badge = (await memberGradeBadges(tx, [Number(v.memberId)], a.today)).get(Number(v.memberId));
  return { level: Math.max(0, Math.min(9, badge?.grade ?? 0)) };
}

/** 登记事件里记下的 VIP 与自动排房（房间历史、排房记录用） */
const registerFlags = (vip: { level: number } | null, autoRoom?: boolean) => ({
  ...(vip ? { vip: true, vipLevel: vip.level } : {}),
  ...(autoRoom ? { autoRoom: true } : {}),
});

/**
 * 登记的后半段：挂账 + 派钟（来访 → 账单 → 技师队列 → 空间一行 → 钟单 → 技师状态 → 位置；操作编号 key 也在这里写下），
 * 补记开始时间，写登记单、房间事件与审计。返回来访 id
 */
export async function finishRegister(
  tx: Tx,
  deps: Deps,
  plan: RegisterPlan,
  a: { key: string; requestHash: string; at: Date; today: string; ctx: OpContext; lockedBookings?: Map<number, LockedRoomBooking>; allowBusyDesignated?: boolean },
): Promise<number> {
  const { input, spaceId, x, rules, seller, visitId, startedAt, together, roomFitOverride } = plan;
  const { key, requestHash, at, today, ctx } = a;
  const booking = await prepareRoomBookingTx(tx, {
    bookingId: input.bookingId,
    locked: a.lockedBookings ?? new Map(),
    visitId,
    tagCode: input.tagCode,
    technicianId: input.technicianId,
    callType: input.callType,
    canDispatch: can(ctx.actor, 'technician.dispatch'),
    actorId: ctx.actor.id,
    at,
    ip: ctx.ip,
  });
  const posted = await postChargesTx(
    tx,
    deps,
    visitId,
    parse(PostInput, {
      clientKey: key,
      lines: [{ itemId: input.itemId, quantity: input.quantity, tier: input.tier, technicianId: input.technicianId!, callType: input.callType }],
      expectedTotal: input.expectedTotal,
    }),
    { key, requestHash, backfill: null },
    ctx,
    // 需求 4：项目在 prepareRegister 里已经对这间房核对过（claimRoomForItem）
    {
      session: {
        dispatch: {
          startNow: input.start !== 'later',
          skipReason: input.skipReason,
          spaceId,
          tagCheck: rules.tagCheck,
          itemChecked: true,
          ...(input.bookingId === undefined ? {} : { bookingId: input.bookingId }),
        },
      },
    },
  );
  const line = posted.lines[0]!;
  const [s] = await tx<{ id: number; sessionNo: string; status: string; technicianId: number; techNo: string; techName: string; tier: keyof typeof TECH_TIER_LABELS | null }[]>`
    SELECT s.id, s.session_no, s.status, s.technician_id, t.tech_no, t.name AS tech_name, l.tier
    FROM bill_lines l JOIN technician_sessions s ON s.id = l.session_id JOIN technicians t ON t.id = s.technician_id WHERE l.id = ${line.lineId}`;
  if (!s) throw unprocessable('TECHNICIAN_REQUIRED', `「${line.name}」不是需要技师的项目，不能在房态中心登记（请到发卡台挂账）`);
  const sessionId = Number(s.id);
  const techLabel = `${s.techNo} 号 ${s.techName}`;
  // CRM 房态 P02 需求 9：点钟只派给当班、空闲的技师（括单与经服务端核验的对客按摩 APK「排下一钟」预约单不拦）
  if (input.callType === 'designated' && !input.bracket && !a.allowBusyDesignated && rules.designatedIdleOnly)
    await assertDesignatedIdle(tx, { technicianId: Number(s.technicianId), sessionId, today });
  // 这时技师队列锁在手里（派钟时拿的）：钟房同时把别的客人派进了这间房的，这里看得到
  if (!together) {
    const [other] = await tx<{ tagCode: string }[]>`
      SELECT h.code AS tag_code FROM technician_sessions o JOIN visits v ON v.id = o.visit_id JOIN hand_tags h ON h.id = v.tag_id
      WHERE o.space_id = ${spaceId} AND o.status IN ('waiting', 'serving') AND v.status = 'open' AND o.visit_id <> ${visitId} LIMIT 1`;
    if (other) throw conflict('ROOM_IN_USE', `${x.label} 刚刚被钟房派进了手牌 ${other.tagCode} 的客人，请换一间，或用「同房加人」`);
  }
  // 来访已经锁住：再核对一次没登记在别的房间（部分唯一索引兜底）
  await assertNotRegistered(tx, visitId, input.tagCode, ctx.actor.id, at, { spaceId, label: x.label });
  if (startedAt) {
    if (s.status !== 'serving') throw conflict('START_NOT_SERVING', `${techLabel}还在别的钟上，这一钟要等钟，不能补记开始时间；请选「现在开始」或「稍后上钟」`);
    const [prev] = await tx<{ endedAt: string | null }[]>`
      SELECT max(ended_at) AS ended_at FROM technician_sessions WHERE technician_id = ${s.technicianId} AND id <> ${sessionId} AND status IN ('done', 'rejected')`;
    if (prev?.endedAt && new Date(prev.endedAt).getTime() > startedAt.getTime()) {
      throw unprocessable('START_OVERLAP', `${techLabel}的上一个钟在这个时间以后才下钟，开始时间不能比它早`);
    }
    await tx`UPDATE technician_sessions SET started_at = ${new Date(Math.min(startedAt.getTime(), at.getTime()))} WHERE id = ${sessionId} AND status = 'serving'`;
  }
  const vip = await vipOf(tx, { vip: input.vip, visitId, today, rules });
  // 第 3 批 3b：房间空着时剩下没收尾的计费单（房间从别的路径空出来的）先收尾，新开的房不接着它算；同房加人的房里有人，不动
  await endIdleFeeRunsTx(tx, [spaceId], at, ctx.actor.id);
  const [reg] = await tx<{ id: number }[]>`
    INSERT INTO room_registrations (space_id, visit_id, session_id, seller_no, seller_name, note, opened_at, opened_by, open_key, overnight, kind, vip, vip_level)
    VALUES (${spaceId}, ${visitId}, ${sessionId}, ${seller.no}, ${seller.name}, ${input.note}, ${at}, ${ctx.actor.id}, ${key}, ${input.overnight},
            ${input.bracket ? 'bracket' : 'normal'}, ${vip !== null}, ${vip?.level ?? 0})
    RETURNING id`;
  await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
  const detail = {
    room: x.label,
    tag: input.tagCode,
    item: line.name,
    tier: s.tier ? TECH_TIER_LABELS[s.tier] : null,
    clocks: input.quantity,
    technician: `${techLabel}（${CALL_TYPE_LABELS[input.callType]}）`,
    seller: `${seller.no} ${seller.name}`,
    amount: posted.total,
    sessionNo: s.sessionNo,
    start: input.start,
    ...(startedAt ? { startedAt: startedAt.toISOString() } : {}),
    ...(input.note ? { note: input.note } : {}),
    ...(input.join ? { join: true } : {}),
    ...(input.overnight ? { overnight: true } : {}),
    ...(booking ? { bookingNo: booking.bookingNo } : {}),
    ...(input.bracket ? { bracket: true } : {}),
    ...(roomFitOverride ? { roomFitOverride } : {}),
    ...registerFlags(vip, input.autoRoom),
  };
  await logRoomEvent(tx, { spaceId, kind: 'register', registrationId: Number(reg!.id), detail, staffId: ctx.actor.id, at });
  await auditOp(tx, ctx, { action: 'room_center_register', targetType: 'space', targetId: spaceId, detail, businessDate: today });
  return visitId;
}

// ───────────────────────── 8.2.37 5.1 候排：先开房、后排技师 ─────────────────────────

/**
 * 轮钟先开房、暂不指定技师（候排）：在 registerRoom 的事务里（房态行、来访都锁好、已核对没登记在别处）。
 * 只写登记单（记下候排的项目、档次、钟数），不挂账、不派钟——补排技师时（assignTechnician）再挂账派钟；客人在房里点单、消费、结账照常。
 * 操作编号照登记记成挂账一类（bill_post，指向这次来访），原样重提得到同一个结果
 */
export async function registerAwaiting(
  tx: Tx,
  a: {
    input: z.infer<typeof RegisterInput>;
    key: string;
    requestHash: string;
    x: { room: RoomFacts; label: string };
    spaceId: number;
    visitId: number;
    seller: RoomSellerLookup;
    at: Date;
    today: string;
    ctx: OpContext;
    rules: RoomCenterRules;
    roomFitOverride?: RoomFitOverrideRecord | null;
  },
): Promise<number> {
  const { input, key, requestHash, x, spaceId, visitId, seller, at, today, ctx, roomFitOverride } = a;
  const [item] = await tx<{ name: string; active: boolean; technicianRequired: boolean }[]>`
    SELECT name, active, technician_required FROM service_items WHERE id = ${input.itemId}`;
  if (!item || !item.active) throw unprocessable('ITEM_INACTIVE', '项目已停用或不存在，请重新选择');
  if (!item.technicianRequired) throw unprocessable('TECHNICIAN_REQUIRED', `「${item.name}」不是需要技师的项目，不能在房态中心登记（请到发卡台挂账）`);
  // 与挂账同一顺序锁来访并复核仍在店：收银同时结账时，不会给已结账的来访留下一张开着的登记单
  assertOpen((await lockVisits(tx, [visitId])).get(visitId)!);
  await saveKey(tx, key, 'bill_post', requestHash, visitId, ctx.actor.id);
  const vip = await vipOf(tx, { vip: input.vip, visitId, today, rules: a.rules });
  // 第 3 批 3b：房间空着时剩下没收尾的计费单（房间从别的路径空出来的）先收尾，新开的房不接着它算；同房加人的房里有人，不动
  await endIdleFeeRunsTx(tx, [spaceId], at, ctx.actor.id);
  const [reg] = await tx<{ id: number }[]>`
    INSERT INTO room_registrations (space_id, visit_id, session_id, seller_no, seller_name, note, opened_at, opened_by, open_key, overnight, kind,
                                    pending_item_id, pending_tier, pending_quantity, vip, vip_level)
    VALUES (${spaceId}, ${visitId}, NULL, ${seller.no}, ${seller.name}, ${input.note}, ${at}, ${ctx.actor.id}, ${key}, ${input.overnight}, 'normal',
            ${input.itemId}, ${input.tier ?? null}, ${input.quantity}, ${vip !== null}, ${vip?.level ?? 0})
    RETURNING id`;
  await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
  const detail = {
    room: x.label,
    tag: input.tagCode,
    item: item.name,
    clocks: input.quantity,
    technician: '暂不指定（候排）',
    seller: `${seller.no} ${seller.name}`,
    awaitTech: true,
    ...(input.note ? { note: input.note } : {}),
    ...(input.join ? { join: true } : {}),
    ...(input.overnight ? { overnight: true } : {}),
    ...(roomFitOverride ? { roomFitOverride } : {}),
    ...registerFlags(vip, input.autoRoom),
  };
  await logRoomEvent(tx, { spaceId, kind: 'register', registrationId: Number(reg!.id), detail, staffId: ctx.actor.id, at });
  await auditOp(tx, ctx, { action: 'room_center_register', targetType: 'space', targetId: spaceId, detail, businessDate: today });
  return visitId;
}

export const AssignInput = z.object({
  clientKey,
  registrationId: z.number('请选择是哪位客人').int().positive(),
  technicianId: z.number('请选择技师').int().positive('请选择技师'),
  callType: z.enum(CALL_TYPES, '上钟方式应为点钟或轮钟'),
  skipReason: z.string().trim().max(100, '原因最多 100 字').optional(),
  /** 档次：价格跟技师等级的不带 */
  tier: z.enum(PRICE_TIERS, '档次不正确').optional(),
  expectedTotal: positiveCents('本次合计'),
});

/**
 * 补排技师（8.2.37 5.1）：候排的客人有空闲技师了——挂账、派钟与登记同一条路（postChargesTx：价格、轮钟该派给谁、跳过要原因都照登记），
 * 钟单补到登记单上（只能从空补一次）。之后与正常开房一样：技师到房核对手牌（开着时）后开始计时
 */
export async function assignTechnician(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(AssignInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'room_assign', spaceId, ...payload });
  const rules = await loadRoomCenterRules(deps.sql);
  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const today = await businessDate(tx, deps, at);
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    const guest = x.room.guests.find((g) => g.registration && Number(g.registration.id) === input.registrationId);
    if (!guest) throw conflict('GUEST_NOT_IN_ROOM', `这位客人没有登记在 ${x.label}（可能刚退房或换了房），请刷新`);
    const visitId = Number(guest.visit.id);
    // 先锁来访、再锁登记单：与结账（锁来访 → 关登记单）同一顺序，同时结账与补排不会互相等死
    assertOpen((await lockVisits(tx, [visitId])).get(visitId)!);
    const [reg] = await tx<
      {
        id: number;
        sessionId: number | null;
        pendingItemId: number | null;
        pendingTier: (typeof PRICE_TIERS)[number] | null;
        pendingQuantity: number | null;
        vip: boolean;
        priorityProtectedAt: Date | null;
        openedAt: Date;
      }[]
    >`
      SELECT id, session_id, pending_item_id, pending_tier, pending_quantity, vip, priority_protected_at, opened_at FROM room_registrations WHERE id = ${input.registrationId} AND status = 'open' FOR UPDATE`;
    if (!reg) throw conflict('GUEST_NOT_IN_ROOM', `这位客人已经退房了，请刷新`);
    if (reg.sessionId !== null || reg.pendingItemId === null) throw conflict('ALREADY_ASSIGNED', `手牌 ${guest.visit.tagCode} 已经排了技师，请刷新`);
    // 店主 2026-12-18（第 70 节）：维修的房间手动派进来的客人照常补排技师；占用的房间不会有客人（两台终端同时操作的也拦）
    if (x.room.state?.blockedAt) throw conflict('ROOM_BLOCKED', blockedText(x.label, x.room.state.blockedReason));
    const posted = await postChargesTx(
      tx,
      deps,
      visitId,
      parse(PostInput, {
        clientKey: key,
        lines: [
          {
            itemId: Number(reg.pendingItemId),
            quantity: reg.pendingQuantity ?? 1,
            tier: input.tier ?? reg.pendingTier ?? undefined,
            technicianId: input.technicianId,
            callType: input.callType,
          },
        ],
        expectedTotal: input.expectedTotal,
      }),
      { key, requestHash, backfill: null },
      ctx,
      // 需求 4：候排的项目登记时已经对这间房核对过（claimRoomForItem），补排技师不再核对
      { session: { dispatch: { startNow: !rules.tagCheck, skipReason: input.skipReason, spaceId, tagCheck: rules.tagCheck, itemChecked: true } } },
    );
    const line = posted.lines[0]!;
    const [sess] = await tx<{ id: number; sessionNo: string; techNo: string; techName: string }[]>`
      SELECT s.id, s.session_no, t.tech_no, t.name AS tech_name FROM bill_lines l JOIN technician_sessions s ON s.id = l.session_id JOIN technicians t ON t.id = s.technician_id
      WHERE l.id = ${line.lineId}`;
    if (!sess) throw unprocessable('TECHNICIAN_REQUIRED', `「${line.name}」不是需要技师的项目`);
    // CRM 房态 P02 需求 9：补排技师时点钟也只派给当班、空闲的
    if (input.callType === 'designated' && rules.designatedIdleOnly) await assertDesignatedIdle(tx, { technicianId: input.technicianId, sessionId: Number(sess.id), today });
    await tx`UPDATE room_registrations SET session_id = ${sess.id} WHERE id = ${reg.id}`;
    await recordAwaitAssignCutInTx(tx, { assigned: { id: Number(reg.id), vip: reg.vip, priorityProtectedAt: reg.priorityProtectedAt, openedAt: reg.openedAt }, rules, at });
    await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
    const detail = {
      room: x.label,
      tag: guest.visit.tagCode,
      item: line.name,
      technician: `${sess.techNo} 号 ${sess.techName}（${CALL_TYPE_LABELS[input.callType]}）`,
      amount: posted.total,
      sessionNo: sess.sessionNo,
      waitedMinutes: Math.max(0, Math.round((at.getTime() - new Date(guest.registration!.openedAt).getTime()) / 60_000)),
    };
    await logRoomEvent(tx, { spaceId, kind: 'assign', registrationId: reg.id, detail, staffId: ctx.actor.id, at });
    await auditOp(tx, ctx, { action: 'room_center_register', targetType: 'space', targetId: spaceId, detail: { ...detail, assign: true }, businessDate: today });
    return visitId;
  });
}

// ───────────────────────── 续钟 ─────────────────────────

export const RoomExtendInput = z.object({
  clientKey,
  sessionId: z.number('请选择续哪一张钟').int().positive(),
  /**
   * 加钟只能加客人正在做的那个项目（店主 2026-12-15 做法二，取代 PC27 的「加钟＝再选一个项目」）：不用带；
   * 升级前的页面带了的要与钟单的项目一致，别的项目拒绝（EXTEND_SAME_ITEM_ONLY），要做别的按「加项目」另挂一行
   */
  itemId: z.number('请选择项目').int().positive('请选择项目').optional(),
  /**
   * 档次（价格档）：加钟跟客人原来那张钟单的档位走（店主 2026-12-15「客人做的专业就只能按自己做的项目价格加」），服务端按原钟单定，
   * 页面不用带；升级前的页面带了的要与原钟单的档位一致，不一致拒绝（EXTEND_TIER_LOCKED）
   */
  tier: z.enum(PRICE_TIERS, '档次不正确').optional(),
  quantity: z.number('请填写钟数').int('钟数要是整数').min(1, '续钟至少 1 个').max(9, '一次最多续 9 个钟').default(1),
  /** 单双钟加钟方式（2026-12-15 需求 2）：single 加单钟 / double 加双钟；不带则按原项目完整时长与原价 */
  extendMode: z.enum(EXTEND_MODES, '加钟方式应为加单钟或加双钟').optional(),
  expectedTotal: positiveCents('本次合计'),
  /** 续钟时改「客人是否过夜」（不带不改；PC25） */
  overnight: z.boolean().optional(),
  /** 店主 2026-12-19：加钟时独立指定的出单员工号（选填，留空默认继承首单开单员）；不带时与升级前请求摘要一致 */
  sellerNo: z.string('出单员的工号不正确').trim().max(MAX_SELLER_NO, `工号最多 ${MAX_SELLER_NO} 位`).optional(),
});

/** 续钟：就是钟房的加钟（按这张钟单的项目与档次加收、钟数与计划时长累加），多记一条房间事件 */
export async function extendRoom(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(RoomExtendInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'room_extend', spaceId, ...payload });
  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const today = await businessDate(tx, deps, at);
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    const guest = x.room.guests.find((g) => g.sessions.some((s) => Number(s.id) === input.sessionId));
    const s = guest?.sessions.find((it) => Number(it.id) === input.sessionId);
    if (!guest || !s) throw conflict('SESSION_NOT_IN_ROOM', `这张钟单不在 ${x.label}（可能刚换了房或已经退房），请刷新`);
    if (input.overnight !== undefined && !asksOvernight(x.kind, x.room.space.businessType)) throw unprocessable('OVERNIGHT_NOT_HERE', `${x.label} 不登记过夜（只有按摩房、足浴房、SPA 房问）`);
    const ext = await extensionLine(tx, input.sessionId, input.quantity);
    const [orig] = await tx<{ catalogKey: string | null; durationMinutes: number | null; name: string }[]>`
      SELECT catalog_key, duration_minutes, name FROM service_items WHERE id = ${ext.line.itemId}`;
    // 加钟只能加客人正在做的项目（店主 2026-12-15 做法二）：想做别的项目按「加项目」另挂一行
    if (input.itemId !== undefined && input.itemId !== ext.line.itemId) {
      throw unprocessable('EXTEND_SAME_ITEM_ONLY', `加钟只能加客人正在做的「${s.itemName}」；要做别的项目，请按「加项目」另挂一行`);
    }
    // 档位跟原钟单走（extensionLine 定好）：升级前的页面带了别的档拒绝
    if (input.tier !== undefined && ext.line.tier !== undefined && input.tier !== ext.line.tier) {
      throw conflict('EXTEND_TIER_LOCKED', `加钟要按客人原来做的${TECH_TIER_LABELS[ext.line.tier]}档计价，不能改成${TECH_TIER_LABELS[input.tier]}：请刷新后重新加钟`);
    }
    // 价目表的项目（有时长的）只能一次一个：时长由项目带出，不选钟数（PC23）
    if (orig?.catalogKey && orig.durationMinutes !== null && input.quantity !== 1) {
      throw unprocessable('CATALOG_FIXED_DURATION', `「${orig.name}」的时长由价目表带出（${orig.durationMinutes} 分钟），一次加一钟，不选钟数`);
    }
    const line = { ...ext.line, ...(input.extendMode ? { extendMode: input.extendMode } : {}) };
    // CRM 房态 P02 需求 6（续钟 = 文档里的「续住」）：加的这一段（从这一钟计划下钟起）和这间房今天的预约重叠的拒绝
    const [added] = await tx<{ durationMinutes: number | null; clockKind: ClockKind | null }[]>`SELECT duration_minutes, clock_kind FROM service_items WHERE id = ${line.itemId}`;
    // 包房终端暂停计时（迁移 990）：正在暂停、暂停过的，计划下钟顺延暂停的时长
    const base = s.startedAt ? Math.max(at.getTime(), plannedEndMs(s, at.getTime())!) : at.getTime() + s.minutes * 60_000;
    const clockRules = await loadClockroomRules(tx);
    const rawPerClock = added?.durationMinutes ?? clockRules.defaultMinutes;
    // 单双钟：项目标了钟型的按标的，没标的按时长与分界（与挂账同一个判断）
    const perClock = input.extendMode ? quoteExtension(rawPerClock, 100, input.extendMode, clockRules.singleClockMaxMinutes, added?.clockKind ?? null).minutes : rawPerClock;
    const addMinutes = perClock * line.quantity;
    await assertNoBookingClash(tx, x, new Date(base), addMinutes, deps.config.timezone).catch(refuseOpening(ctx.actor, x.label));
    const posted = await postChargesTx(tx, deps, ext.visitId, parse(PostInput, { clientKey: key, lines: [line], expectedTotal: input.expectedTotal }), { key, requestHash, backfill: null }, ctx, {
      session: { extendId: input.sessionId },
    });
    const customSeller = posted.lines[0] ? await recordBillLineSellerTx(tx, { billLineId: posted.lines[0].lineId, sellerNo: input.sellerNo, actorId: ctx.actor.id, at }) : null;
    if (input.overnight !== undefined && guest.registration) await tx`UPDATE room_registrations SET overnight = ${input.overnight} WHERE id = ${guest.registration.id}`;
    await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
    const detail = {
      room: x.label,
      tag: guest.visit.tagCode,
      item: s.itemName,
      technician: `${s.techNo} 号 ${s.techName}`,
      clocks: input.quantity,
      minutes: addMinutes,
      ...(input.extendMode ? { extendMode: input.extendMode } : {}),
      amount: posted.total,
      sessionNo: s.sessionNo,
      ...(customSeller ? { seller: `${customSeller.no} ${customSeller.name}` } : {}),
      ...(input.overnight !== undefined ? { overnight: input.overnight } : {}),
    };
    await logRoomEvent(tx, { spaceId, kind: 'extend', registrationId: guest.registration ? Number(guest.registration.id) : null, detail, staffId: ctx.actor.id, at });
    await auditOp(tx, ctx, { action: 'room_center_extend', targetType: 'space', targetId: spaceId, detail, businessDate: today });
    return ext.visitId;
  });
}

// ───────────────────────── 过夜 / 不过夜（CRM 房态 第二份文档 需求 8） ─────────────────────────

export const RoomOvernightInput = z.object({
  clientKey,
  /** 哪一位客人（房里登记了的来访） */
  visitId: z.number('请选择客人').int().positive('请选择客人'),
  /** 改成过夜还是不过夜（设成这个值，不是来回切） */
  overnight: z.boolean('请选择过夜还是不过夜'),
});

const nightText = (v: boolean) => (v ? '过夜' : '不过夜');

/**
 * 在详情里直接切换这一位客人「过夜 / 不过夜」：只改登记单上的过夜标记（下钟转待清、卡片「过夜」、留宿照片都照它），不动钟、账、房态。
 * 带操作编号（space_dispatch，与换技师、换房同一类：查回、作废要「钟房派钟」，与这个接口要的权限对得上——只管打扫的后勤作废不了，
 * 有这个接口权限的都作废得了（Codex 审查 #354）；超时进「结果待确认」，按编号查回那一条房间事件）：同一编号原样重提只做一次；
 * 新编号设成已经是的那个值拒绝（OVERNIGHT_UNCHANGED，多半是别的终端刚改过）。
 * 留痕：房间事件「改安排」（手牌、改前 → 改后，房间历史里看得到）与审计 room_center_overnight（改前、改后、登记单、经办人）。
 * 加锁：操作编号 → 房态行（并房的一起）→ 登记单（照房态中心的总顺序，只改登记单一行）
 */
export async function setRoomOvernight(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { clientKey: key, ...input } = parse(RoomOvernightInput, raw);
  await runRoomOp(deps, ctx, { key, opType: 'space_dispatch', requestHash: hashRequest({ op: 'room_overnight', spaceId, ...input }) }, async (tx, at, today) => {
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    const guest = x.room.guests.find((g) => Number(g.visit.id) === input.visitId);
    if (!guest?.registration) throw conflict('GUEST_NOT_IN_ROOM', `这位客人不在 ${x.label}（可能刚换了房或已经退房），请刷新`);
    if (!asksOvernight(x.kind, x.room.space.businessType)) throw unprocessable('OVERNIGHT_NOT_HERE', `${x.label} 不登记过夜（只有按摩房、足浴房、SPA 房问）`);
    const [reg] = await tx<{ overnight: boolean }[]>`SELECT overnight FROM room_registrations WHERE id = ${guest.registration.id} FOR UPDATE`;
    if (!reg) throw conflict('GUEST_NOT_IN_ROOM', `这位客人不在 ${x.label}，请刷新`);
    if (reg.overnight === input.overnight) throw conflict('OVERNIGHT_UNCHANGED', `手牌 ${guest.visit.tagCode} 已经是「${nightText(input.overnight)}」了（可能别的终端刚改过），请刷新`);
    await tx`UPDATE room_registrations SET overnight = ${input.overnight} WHERE id = ${guest.registration.id}`;
    await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
    const summary = `${nightText(reg.overnight)} → ${nightText(input.overnight)}`;
    const eventId = await logRoomEvent(tx, { spaceId, kind: 'amend', detail: { tag: guest.visit.tagCode, summary, reason: '' }, staffId: ctx.actor.id, at });
    await auditOp(tx, ctx, {
      action: 'room_center_overnight',
      targetType: 'space',
      targetId: spaceId,
      detail: { room: x.label, tag: guest.visit.tagCode, registrationId: Number(guest.registration.id), before: reg.overnight, after: input.overnight },
      businessDate: today,
    });
    return eventId;
  });
}

// ───────────────────────── 派对房等：从房态中心开单 ─────────────────────────

/**
 * 开单（使用单）：与平面图、派对房看板上的开单是同一张单、同一个操作编号类型，多一步——先锁房态行，待清、维修、有人用着的不开。
 * 摘要与 usages.ts 的 openUsage 算法一样（同一个编号从哪边重提都认得）。
 */
export async function openRoomUsage(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<UsageDetail> {
  const input = parse(OpenUsageInput, { ...(raw && typeof raw === 'object' ? raw : {}), spaceId });
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest(payload);
  const run = await runIdempotent(deps, { key, opType: 'usage_open', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const x = roomOf(await openRooms(tx, await businessDate(tx, deps, at), [spaceId]), spaceId);
    if (x.kind === 'hotel') throw unprocessable('ROOM_NOT_USAGE', HOTEL_ELSEWHERE);
    assertOpenable(x, false, deps.config.timezone);
    // 开单（派对房、台位）照旧拦维修（第 70 节，待确认 RF133）：与平面图、派对房看板的开单（usages.ts）同一条
    if (x.room.state?.maintenance) throw conflict('ROOM_MAINTENANCE', `${x.label} 在维修（${x.room.state.maintenanceReason ?? ''}），恢复以后才能开单，请换一间`);
    const usageId = await openUsageTx(tx, deps, payload, key, ctx, { guardBookings: true });
    await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
    await saveKey(tx, key, 'usage_open', requestHash, usageId, ctx.actor.id);
    return usageId;
  });
  return getUsage(deps.sql, run.refId);
}

// ───────────────────────── 换房 ─────────────────────────

/**
 * 换房换得了的房间：技师服务的房间，与休息大厅的床位（店主 2026-12-18「这里应该可以换房，或者说换位置」，docs/CRM_ROOM_FLOW.md 第 68 节）。
 * 派对房、虫洞位、电竞机位、客房不在这里换（派对房等结束使用后在新房间开单，客房在入住单里换）。整间换、只换一位同一个口径
 */
export function assertMovable(from: { kind: RoomSource; room: RoomFacts }, to: { kind: RoomSource; room: RoomFacts }, rules: RoomCenterRules, one: boolean) {
  const ok = (x: { kind: RoomSource; room: RoomFacts }) =>
    x.kind === 'service' || (x.kind === 'hall' && isLobbyBusinessType(x.room.space.businessType) && !isWormholeType(rules, x.room.space.businessType));
  if (ok(from) && ok(to)) return;
  throw unprocessable(
    'MOVE_NOT_SERVICE',
    from.kind === 'hotel' || to.kind === 'hotel'
      ? HOTEL_ELSEWHERE
      : one
        ? '只有技师服务的房间、休息大厅的床位之间可以单独换一位客人（派对房、虫洞位不行）'
        : '只有技师服务的房间、休息大厅的床位之间可以这样换房（派对房等请结束使用后在新房间开单）',
  );
}

/** 休息大厅的床位一人一床（与登记的 LOBBY_NO_JOIN 一样）：只换一位时换去的床位上已经有客人的拒绝 */
export function assertLobbyBedEmpty(to: { room: RoomFacts; label: string }) {
  if (isLobbyBusinessType(to.room.space.businessType) && to.room.guests.length > 0) {
    throw conflict('LOBBY_NO_JOIN', `${to.label} 是休息大厅的床位，一人一床，已经有客人（手牌 ${tagsOf(to.room.guests).join('、')}）：请换一张空床位`);
  }
}

/**
 * 换走以后原来那间转不转待清（整间换、最后一位换走同一个口径）：技师服务的房间有人上过钟就算用过（FT6），都还没上钟的不算；
 * 休息大厅的床位照退房——休息的客人（FL5）离开床位才转待清，只做项目的下钟即空、不转待清（FT-12）
 */
export const movedOutDirty = (room: RoomFacts) =>
  isLobbyBusinessType(room.space.businessType) ? room.guests.some((g) => g.registration?.kind === 'rest') : room.guests.some((g) => g.sessions.some((s) => s.status !== 'waiting'));

export const MoveInput = z.object({
  clientKey,
  toSpaceId: z.number('请选择换到哪间房').int().positive('请选择换到哪间房'),
  expectedVersion,
  note: z.string().trim().max(MAX_ROOM_NOTE, `说明最多 ${MAX_ROOM_NOTE} 字`).default(''),
});

/**
 * 换房：这间房里的客人整间换到另一间空房。单与计时都不动——钟单还是那一张（只改它记的房间，与钟房的「换房间」同一个函数），
 * 明细、金额、开始时间不变；登记单改到新房间；两间房各记一条事件（从哪间到哪间）。原来的房间有人上过钟就转待清。
 * 并房的关系跟着走（新房间接替原来那间）。休息大厅的床位之间也能换（换位置，店主 2026-12-18）：换去空床位，原来的床位照退房转不转待清（movedOutDirty）。
 */
export async function moveRoom(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { clientKey: key, ...input } = parse(MoveInput, raw);
  if (input.toSpaceId === spaceId) throw unprocessable('MOVE_SAME', '换到的是同一间房，请换一间');
  const dest = { label: '换去的房间' }; // 康美部（FT-13）被拦时的说法要房号（refuseAsStatusOnly）
  await runRoomOp(deps, ctx, { key, opType: 'space_dispatch', requestHash: hashRequest({ op: 'room_move', spaceId, ...input }) }, async (tx, at, today) => {
    const opened = await openRooms(tx, today, [spaceId, input.toSpaceId]);
    const from = roomOf(opened, spaceId);
    const to = roomOf(opened, input.toSpaceId);
    dest.label = to.label;
    assertRoomVersion(from.version, input.expectedVersion, from.label);
    const rules = await loadRoomCenterRules(tx);
    assertMovable(from, to, rules, false);
    if (from.room.guests.length === 0) throw conflict('ROOM_NOT_IN_USE', `${from.label} 现在没有客人，不用换房，请刷新`);
    // 福田店 FT-11：只能换到同类型（同一个房态中心房型；没归房型的按业态）的房间；新房费计价打开以后同一个房间类型里也能换（5e-2c）
    const toCategoryId = await assertMoveRoomType(tx, { label: from.label, space: from.room.space }, { label: to.label, space: to.room.space }, at);
    assertOpenable(to, false, deps.config.timezone);
    // 需求 6：换去的房间在这几位还要做的时段里有预约的拒绝
    await assertNoBookingClash(
      tx,
      to,
      at,
      remainingMinutes(
        from.room.guests.flatMap((g) => g.sessions),
        at,
      ),
      deps.config.timezone,
    );
    assertRoomCapacity(
      to,
      from.room.guests.map((g) => Number(g.visit.id)),
      rules,
    );
    // 1206-05：还没做完的项目（在钟上、派了没上、候排的）都要能在换去的房间做；换去的房间留给了排队的别的客人的不能换（留给的就是这几位客人的，这一位的排队结束）
    const itemIds = from.room.guests.flatMap((g) => [
      ...g.sessions.filter((s) => Number(s.spaceId) === spaceId && s.status !== 'done').map((s) => Number(s.itemId)),
      ...(g.registration?.pendingItemId ? [Number(g.registration.pendingItemId)] : []),
    ]);
    await assertItemsFitRoom(tx, { spaceId: input.toSpaceId, businessType: to.room.space.businessType, roomCategoryId: to.room.space.roomCategoryId, label: to.label, itemIds });
    await takeHeldRoom(tx, { spaceId: input.toSpaceId, label: to.label, visitIds: from.room.guests.map((g) => Number(g.visit.id)), at, actorId: ctx.actor.id });
    // 钟单：在这间房里还没结束的几张，按编号一张张换（钟单一行 → 新房间共享锁 → 位置）
    const moving = from.room.guests.flatMap((g) => g.sessions).filter((s) => Number(s.spaceId) === spaceId && s.status !== 'done');
    if (moving.length === 0) await lockServiceSpace(tx, input.toSpaceId);
    for (const s of moving.sort((a, b) => Number(a.id) - Number(b.id))) {
      await setSessionSpaceTx(tx, deps, Number(s.id), { spaceId: input.toSpaceId, expectedVersion: s.spaceVersion }, ctx);
    }
    const regIds = from.room.guests.flatMap((g) => (g.registration ? [Number(g.registration.id)] : []));
    // 第 3 批 3b：换去的空房剩下没收尾的计费单（那间房从别的路径空出来的）先收尾，不接着它算
    await endIdleFeeRunsTx(tx, [input.toSpaceId], at, ctx.actor.id);
    if (regIds.length) await tx`UPDATE room_registrations SET space_id = ${input.toSpaceId} WHERE id IN ${tx(regIds)} AND status = 'open'`;
    // 第 3 批 3b：在计费的跟着换过去、接一段（FJ36；登记单之后锁计费单，与退房同一个顺序）
    await carryFeeRunTx(tx, { fromSpaceId: spaceId, to: { spaceId: input.toSpaceId, room: to.room.space.code, label: to.label, categoryId: toCategoryId }, at, staffId: ctx.actor.id });
    // 原来的房间：有人上过钟（在钟上，或已经做完）就算用过，转待清；都还没上钟的不算。休息大厅的床位照退房（movedOutDirty）
    if (movedOutDirty(from.room)) await tx`UPDATE space_room_states SET dirty_at = ${at}, dirty_note = ${`换房换到 ${to.label}`.slice(0, 100)} WHERE space_id = ${spaceId}`;
    // 并房跟着走：原来并入别人的，新房间接着并入；并入原来这间的，改成并入新房间
    const main = opened.versions.get(spaceId)!.mergedInto;
    await tx`UPDATE space_room_states SET merged_into = NULL WHERE space_id IN ${tx([spaceId, input.toSpaceId])} OR merged_into = ${input.toSpaceId}`;
    if (main !== null && main !== input.toSpaceId) await tx`UPDATE space_room_states SET merged_into = ${main} WHERE space_id = ${input.toSpaceId}`;
    const followers = await tx<{ spaceId: number }[]>`
      UPDATE space_room_states SET merged_into = ${input.toSpaceId} WHERE merged_into = ${spaceId} AND space_id <> ${input.toSpaceId} RETURNING space_id`;
    await bumpRoomVersion(tx, [spaceId, input.toSpaceId, ...(main !== null ? [main] : []), ...followers.map((f) => Number(f.spaceId))], ctx.actor.id, at);
    const detail = { from: from.label, to: to.label, tags: tagsOf(from.room.guests), sessions: moving.map((s) => s.sessionNo), ...(input.note ? { note: input.note } : {}) };
    const first = await logRoomEvent(tx, { spaceId, kind: 'move_out', detail, staffId: ctx.actor.id, at });
    await logRoomEvent(tx, { spaceId: input.toSpaceId, kind: 'move_in', detail, staffId: ctx.actor.id, at });
    await auditOp(tx, ctx, { action: 'room_center_move', targetType: 'space', targetId: spaceId, detail, businessDate: today });
    return first;
  }).catch(refuseAsStatusOnly(ctx.actor, dest));
}

// ───────────────────────── 退房 ─────────────────────────

/** 这间房里登记了的客人与他们的账：退房前的预览、退房时的核对用同一份 */
function checkoutGuests(room: RoomFacts): RoomCheckoutPreview['guests'] {
  return room.guests.flatMap((g) =>
    g.registration
      ? [
          {
            registrationId: Number(g.registration.id),
            visitId: Number(g.visit.id),
            tagCode: g.visit.tagCode,
            guest: guestName(g.visit),
            roomAmount: g.sessions.reduce((n, s) => n + s.amount, 0),
            billAmount: g.visit.billAmount,
            lines: g.sessions.filter((s) => s.amount > 0).map((s) => ({ name: s.itemName, quantity: s.clocks, amount: s.amount, technician: `${s.techNo} 号 ${s.techName}` })),
            running: g.sessions
              .filter((s): s is typeof s & { status: 'waiting' | 'serving' } => s.status !== 'done')
              .map((s) => ({ sessionId: Number(s.id), sessionNo: s.sessionNo, techNo: s.techNo, techName: s.techName, status: s.status })),
          },
        ]
      : [],
  );
}

/** 退房前的预览（只读）：每位客人这次登记的明细、手牌账单的合计、还没下钟的钟单 */
export async function roomCheckoutPreview(deps: Deps, spaceId: number): Promise<RoomCheckoutPreview> {
  const today = await businessDate(deps.sql, deps, new Date());
  const room = (await loadRoomFacts(deps.sql, today, [spaceId])).get(spaceId);
  if (!room) throw notFound('房间不存在，请刷新后重试');
  const guests = checkoutGuests(room);
  // 房费：按现在退房、截止到这一刻要收多少（店主 2026-12-11 追加第 2 条起退房时就记进客人的消费，退房要带回这个金额）
  const rules = await loadRoomCenterRules(deps.sql);
  const q = roomKindOf(room.space.businessType, (await loadUsageRules(deps.sql)).businessTypes) === 'service' ? await quoteRoomFee(deps.sql, room, new Date(), rules) : null;
  // 需求 2：有房费的带上这间房客人的按摩合计与今日过夜标准（到了前台可以选免房费）
  const overnight =
    q && q.amount > 0
      ? await roomOvernightOf(
          deps.sql,
          spaceId,
          guests.map((g) => g.registrationId),
          rules.overnightStandard,
        )
      : undefined;
  const roomFee = q
    ? {
        amount: q.amount,
        minutes: q.minutes,
        chargedMinutes: q.chargedMinutes,
        startsAt: q.startsAt,
        freeMinutes: q.freeMinutes,
        capped: q.capped,
        tagCode: q.tagCode,
        mode: q.mode,
        priceText: q.priceText,
        ...(q.planText ? { planText: q.planText } : {}),
        includedMinutes: q.includedMinutes,
        overMinutes: q.overMinutes,
        alreadyCharged: q.alreadyCharged,
        ...(overnight ? { overnight } : {}),
      }
    : null;
  return { spaceId, code: room.space.code, version: room.state?.version ?? 0, guests, unpaidTotal: guests.reduce((n, g) => n + g.billAmount, 0), roomFee };
}

export const RoomCheckoutInput = z.object({
  clientKey,
  expectedVersion,
  /** 预览里看到的几位客人手牌账单的合计：看过以后账又变了（加了菜、续了钟）要重新看一遍 */
  seenUnpaid: z.number('请先看一遍结账预览').int().min(0),
  /** 账还没结时的确认：客人带着手牌继续在店，离店时在收银台结 */
  inHouse: z.boolean().default(false),
  /**
   * 店主 2026-12-11 追加第 2 条：预览里看到的房费（分）。有房费的退房要带着它（经办人看过金额），房费按使用时间记进客人的消费；
   * 没带、或与这一刻算出来的对不上的拒绝（ROOM_FEE_CONFIRM / ROOM_FEE_CHANGED），不许直接退
   */
  seenRoomFee: z.number().int().min(0).nullable().default(null),
  /**
   * 店主 2026-12-15 需求 2：免房费（已达过夜标准）。这间房客人的按摩合计到了今日过夜标准才行（退房这一刻重算，没到的拒绝 OVERNIGHT_NOT_REACHED）；
   * 房费照常记进消费，再记一条收 0 的单项折扣
   */
  waiveRoomFee: z.boolean().default(false),
});

/**
 * 退房（技师服务的房间）：把房间腾出来、转待清。
 *   · 技师还在钟上（或派了还没上钟）的不能退：先下钟，或取消派钟；
 *   · 「退房前须结清或预览结账」：浴场的账挂在手牌上、离店时在收银台一起结，做完项目就离开房间的客人这时多半还没结。
 *     所以这里要的是——看过结账预览（带回预览里的合计，对不上说明账又变了，重新看），账没结的由经办人明确确认
 *     「客人带着手牌继续在店，离店时在收银台结」，未结金额记在登记单与房间事件上；已经在收银台结清的客人，登记单在结账时就结束了，不用再退。
 * 钟房直接派进来、没经房态中心登记的钟，下钟以后房间自己转待清，不用退房。
 */
export async function checkoutRoom(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { clientKey: key, ...input } = parse(RoomCheckoutInput, raw);
  // 不免房费的照升级前的写法算请求摘要（升级前没收到结果的那一笔原样重提照样认）
  const { waiveRoomFee, ...hashed } = input;
  const requestHash = hashRequest({ op: 'room_checkout', spaceId, ...hashed, ...(waiveRoomFee ? { waiveRoomFee } : {}) });
  /**
   * 店主 2026-12-16（docs/CRM_ROOM_FLOW.md 第 60 节）：康美部的账户（FT-13）靠「房间调度」退房，预览里看不到客人的账、技师与按摩合计——
   * 不核对账单合计（看不到），账没结的一律记成客人带着手牌在店、到前厅收银台结；报错里不写技师与项目。
   * 免房费要看得到按摩合计与标准：照旧只给有「钟房派钟」、不是只看房态的账户；康美部与只靠「房间调度」的由前厅在收银台办（收银台的免房费）
   */
  const statusOnly = isRoomStatusOnly(ctx.actor);
  if (waiveRoomFee && (statusOnly || !can(ctx.actor, 'technician.dispatch'))) {
    throw forbidden(`${OVERNIGHT_WAIVE_LABEL}由前厅在收银台办：这里先记房费退房，客人结账时前厅照今日过夜标准免`);
  }
  await runRoomOp(deps, ctx, { key, opType: 'space_dispatch', requestHash }, async (tx, at, today) => {
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    assertRoomVersion(x.version, input.expectedVersion, x.label);
    if (x.kind === 'hotel') throw unprocessable('ROOM_NOT_SERVICE', HOTEL_ELSEWHERE);
    // 来访（id 升序）→ 账单（id 升序）→ 登记单（id 升序）：与撤房、收银台结账同一个顺序（店主 2026-12-11 追加第 2 条起退房要记房费，先锁来访与账单）。
    // 房里几位的账单都锁上：房费记给谁要等登记单锁住以后才定（#435），定下来的那位的账单已经在锁里，不在登记单之后再锁账单
    const visits = await lockVisits(
      tx,
      x.room.guests.filter((g) => g.registration).map((g) => Number(g.visit.id)),
    );
    const billIds = [...new Set([...visits.values()].map((v) => Number(v.billId)))].sort((a, b) => a - b);
    if (billIds.length) await tx`SELECT id FROM bills WHERE id IN ${tx(billIds)} ORDER BY id FOR UPDATE`;
    // 登记单按 id 升序锁（与结账时结束登记单同一个顺序）；锁住以后以它为准
    const regs = await tx<{ id: number }[]>`SELECT id FROM room_registrations WHERE space_id = ${spaceId} AND status = 'open' ORDER BY id FOR UPDATE`;
    const open = new Set(regs.map((r) => Number(r.id)));
    const guests = checkoutGuests(x.room).filter((g) => open.has(g.registrationId));
    // 房费（店主 2026-12-11 追加第 2、3 条，改了福田店 2026-11-26「只在收银台收」）：房间结束就按规则结——有房费的要经办人看过金额，
    // 记进先登记的那位客人的消费（收银台结账时不再收）；超过规定时间的提示超了多少。没带、对不上的不许直接退。
    // 登记单锁住以后只按还开着的那几张算（#435）：先登记的那位刚好在收银台结账走了（收银台不锁房态行，房间是锁之前读的），
    // 这一段他已经收过的扣掉、补差记给留下的人里先登记的那位——原来按锁之前的房间定付款人，记给已经走了的那位，等于这次补差没记
    const rules = await loadRoomCenterRules(tx);
    const stillOpen = { ...x.room, guests: x.room.guests.filter((g) => !g.registration || open.has(Number(g.registration.id))) };
    const fee = x.kind === 'service' ? await quoteRoomFee(tx, stillOpen, at, rules) : null;
    if (guests.length === 0) {
      throw conflict(
        'NO_REGISTRATION',
        x.st.inUse ? `${x.label} 里的钟是钟房直接派进来的，没有登记单：下钟以后房间自己转待清，不用退房` : `${x.label} 现在没有登记的客人（可能已经退房，或客人已经结账离店），请刷新`,
      );
    }
    const running = guests.flatMap((g) => g.running);
    if (running.length) {
      const r = running[0]!;
      const what = statusOnly
        ? `${x.label} 还有 ${running.length} 个项目没做完（${running.some((s) => s.status === 'serving') ? '有在钟上的' : '派了还没上钟'}）：请技师下钟或钟房取消派钟，再退房`
        : `${r.techNo} 号 ${r.techName}${r.status === 'serving' ? '还在钟上' : '的钟派了还没上'}（${r.sessionNo}）：先下钟或取消派钟，再退房`;
      throw conflict('SESSION_RUNNING', what, { sessionIds: running.map((s) => s.sessionId) });
    }
    // 排队的钟（8.3.57 FL3，房2）还排着的：到点要派进这间房，先派或退掉再退房（排进去也先锁房态行，与这里排队）
    const [queued] = await tx<{ tagCode: string; itemName: string }[]>`
      SELECT t.code AS tag_code, l.name AS item_name FROM queued_clocks q
      JOIN room_registrations r ON r.visit_id = q.visit_id JOIN visits v ON v.id = q.visit_id JOIN hand_tags t ON t.id = v.tag_id JOIN bill_lines l ON l.id = q.line_id
      WHERE r.id IN ${tx(guests.map((g) => g.registrationId))} AND q.status = 'queued' ORDER BY q.id LIMIT 1`;
    if (queued)
      throw conflict(
        'QUEUE_PENDING',
        statusOnly
          ? `手牌 ${queued.tagCode} 还有排着的钟：请钟房在「排队的钟」里现在就派或退掉，再退房`
          : `手牌 ${queued.tagCode} 还有排着的钟（${queued.itemName}）：先在「排队的钟」里现在就派或退掉，再退房`,
      );
    const billed = guests.reduce((n, g) => n + g.billAmount, 0);
    if (!statusOnly && billed !== input.seenUnpaid) throw conflict('BILL_CHANGED', `账单在你看过预览以后有变化（现在 ${formatYuan(billed)}），请重新看一遍再退房`, { unpaid: billed });
    const feeAmount = fee && guests.some((g) => g.visitId === fee.visitId) ? fee.amount : 0;
    if (fee && feeAmount > 0) {
      const over = fee.overMinutes > 0 ? `已超过规定时间 ${fee.overMinutes} 分钟（${fee.priceText}），` : '';
      if (input.seenRoomFee === null) {
        throw unprocessable('ROOM_FEE_CONFIRM', `${x.label} ${over}房费 ${formatYuan(feeAmount)} 要按使用时间（${fee.minutes} 分钟）记进手牌 ${fee.tagCode} 的消费：请看过金额、确认以后再退房`, {
          roomFee: feeAmount,
        });
      }
      if (input.seenRoomFee !== feeAmount)
        throw conflict('ROOM_FEE_CHANGED', `房费在你看过以后变了（现在 ${formatYuan(feeAmount)}，用了 ${fee.minutes} 分钟），请重新看一遍再退房`, { roomFee: feeAmount });
      assertBillUnlocked(visits.get(fee.visitId)!, fee.tagCode);
    }
    // 店主 2026-12-15 需求 2：免房费（已达过夜标准）——退房这一刻重算这间房客人的按摩合计，到了今日过夜标准才行，没到照「房间价格」收
    if (input.waiveRoomFee && (!fee || feeAmount <= 0)) throw unprocessable('NO_ROOM_FEE', `${x.label} 这次没有房费，不用${OVERNIGHT_WAIVE_LABEL}`);
    const waive = input.waiveRoomFee
      ? await roomOvernightOf(
          tx,
          spaceId,
          guests.map((g) => g.registrationId),
          rules.overnightStandard,
        )
      : null;
    if (waive && !waive.reached) throw unprocessable('OVERNIGHT_NOT_REACHED', overnightRefusal(x.label, waive), { ...waive });
    const feeOwed = waive ? 0 : feeAmount;
    const unpaid = billed + feeOwed;
    if (unpaid > 0 && !input.inHouse && !statusOnly) {
      throw unprocessable('UNPAID_CONFIRM', `账单还有 ${formatYuan(unpaid)} 没结：请客人到收银台结清，或确认「客人带着手牌继续在店，离店时在收银台结」再退房`, { unpaid });
    }
    if (fee && feeAmount > 0) {
      const v = visits.get(fee.visitId)!;
      const reg = guests.find((g) => g.visitId === fee.visitId)!;
      const charged = await chargeRoomEndFeeTx(tx, fee, {
        registrationId: reg.registrationId,
        x,
        billId: Number(v.billId),
        key,
        at,
        today,
        staffId: ctx.actor.id,
      });
      // 免的房费：照常记进消费，再记一条收 0 的单项折扣（写明按摩多少、标准多少、谁免的）
      if (waive && charged) {
        await waiveRoomFeeLineTx(tx, { lineId: charged.lineId, billId: Number(v.billId), amount: charged.amount, check: waive, visit: v, ctx, opKey: key, date: today, at });
      }
    }
    for (const g of guests) {
      const owed = g.billAmount + (fee && g.visitId === fee.visitId ? feeOwed : 0);
      await tx`
        UPDATE room_registrations SET status = 'closed', closed_at = greatest(opened_at, ${at}), closed_by = ${ctx.actor.id}, close_kind = 'checkout', unpaid_cents = ${owed}
        WHERE id = ${g.registrationId}`;
    }
    // 第 3 批 3b：计费单收尾（登记单之后锁；房费上面已经照它记了）
    await endIdleFeeRunsTx(tx, [spaceId], at, ctx.actor.id);
    // 并房：这间房退了，它的并房关系解除
    const partners = await tx<{ spaceId: number }[]>`
      UPDATE space_room_states SET merged_into = NULL WHERE (space_id = ${spaceId} AND merged_into IS NOT NULL) OR merged_into = ${spaceId} RETURNING space_id`;
    await bumpRoomVersion(tx, [spaceId, ...partners.map((p) => Number(p.spaceId))], ctx.actor.id, at);
    const events: number[] = [];
    for (const g of guests) {
      const owed = g.billAmount + (fee && g.visitId === fee.visitId ? feeOwed : 0);
      const payerFee = fee && g.visitId === fee.visitId && feeAmount > 0;
      const detail = {
        room: x.label,
        tag: g.tagCode,
        roomAmount: g.roomAmount,
        unpaid: owed,
        inHouse: owed > 0,
        ...(payerFee ? { roomFee: feeAmount } : {}),
        ...(payerFee && waive ? { roomFeeWaived: true, massage: waive.massage, overnightStandard: waive.standard } : {}),
      };
      events.push(await logRoomEvent(tx, { spaceId, kind: 'checkout', registrationId: g.registrationId, detail, staffId: ctx.actor.id, at }));
    }
    await auditOp(tx, ctx, {
      action: 'room_center_checkout',
      targetType: 'space',
      targetId: spaceId,
      detail: {
        room: x.label,
        tags: guests.map((g) => g.tagCode),
        unpaid,
        inHouse: unpaid > 0,
        ...(feeAmount > 0 ? { roomFee: feeAmount, roomMinutes: fee!.minutes } : {}),
        ...(waive ? { roomFeeWaived: true, massage: waive.massage, overnightStandard: waive.standard } : {}),
      },
      businessDate: today,
    });
    return events[0]!;
  });
}

// ───────────────────────── 并房、拆并 ─────────────────────────

export const MergeInput = z.object({ clientKey, withSpaceId: z.number('请选择并到哪间房').int().positive('请选择并到哪间房'), expectedVersion });

/**
 * 并房：两间都在用的房间记成一起的（这一间并入 withSpaceId，那一间是主房）。只是显示与历史上连在一起——
 * 账还在各自客人的手牌上，不搬明细、不动钱；哪一间退房、换空了，关系自己解除。
 */
export async function mergeRooms(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { clientKey: key, ...input } = parse(MergeInput, raw);
  if (input.withSpaceId === spaceId) throw unprocessable('MERGE_SAME', '不能和自己并房，请选另一间');
  await runRoomOp(deps, ctx, { key, opType: 'space_dispatch', requestHash: hashRequest({ op: 'room_merge', spaceId, ...input }) }, async (tx, at, today) => {
    const opened = await openRooms(tx, today, [spaceId, input.withSpaceId]);
    const me = roomOf(opened, spaceId);
    const main = roomOf(opened, input.withSpaceId);
    assertRoomVersion(me.version, input.expectedVersion, me.label);
    for (const r of [me, main]) {
      if (r.kind === 'hotel' || r.kind === 'hall') throw unprocessable('MERGE_KIND', `${r.label} 是${r.kind === 'hotel' ? '客房' : '大厅类'}，不参加并房`);
      if (isLobbyBusinessType(r.room.space.businessType)) throw unprocessable('MERGE_KIND', `${r.label} 是休息大厅，不参加并房`);
      if (!r.st.inUse) throw conflict('ROOM_NOT_IN_USE', `${r.label} 现在没有客人：两间都在用的房间才能并房`);
    }
    const inUse = (id: number) => (opened.facts.has(id) ? statusOfFacts(opened.facts.get(id)!).inUse : false);
    // 还作数的并房关系（两头都在用）才拦；一头已经空了的旧关系直接盖掉
    const mainInto = opened.versions.get(input.withSpaceId)!.mergedInto;
    if (mainInto !== null && mainInto !== spaceId && inUse(mainInto)) {
      throw conflict('MERGE_CHAIN', `${main.label} 已经并入 ${roomLabel(opened.facts.get(mainInto)!.space)}，请直接并到那一间`);
    }
    const followers = [...opened.versions].filter(([id, v]) => v.mergedInto === spaceId && id !== input.withSpaceId && inUse(id)).map(([id]) => id);
    if (followers.length) throw conflict('MERGE_CHAIN', `${me.label} 是主房（带着 ${followers.map((id) => opened.facts.get(id)!.space.code).join('、')}），先拆并再并到别的房间`);
    const mine = opened.versions.get(spaceId)!.mergedInto;
    if (mine === input.withSpaceId) throw conflict('MERGE_EXISTS', `${me.label} 已经并入 ${main.label} 了，请刷新`);
    if (mine !== null && inUse(mine)) throw conflict('MERGE_CHAIN', `${me.label} 已经并入 ${roomLabel(opened.facts.get(mine)!.space)}，先拆并再并到别的房间`);
    await tx`UPDATE space_room_states SET merged_into = NULL WHERE merged_into = ${spaceId} OR (space_id = ${input.withSpaceId} AND merged_into IS NOT NULL)`;
    await tx`UPDATE space_room_states SET merged_into = ${input.withSpaceId} WHERE space_id = ${spaceId}`;
    await bumpRoomVersion(tx, [...opened.versions.keys()], ctx.actor.id, at);
    const detail = { room: me.label, into: main.label, tags: [...tagsOf(me.room.guests), ...tagsOf(main.room.guests)] };
    const first = await logRoomEvent(tx, { spaceId, kind: 'merge', detail, staffId: ctx.actor.id, at });
    await logRoomEvent(tx, { spaceId: input.withSpaceId, kind: 'merge', detail, staffId: ctx.actor.id, at });
    await auditOp(tx, ctx, { action: 'room_center_merge', targetType: 'space', targetId: spaceId, detail, businessDate: today });
    return first;
  });
}

export const VersionInput = z.object({ clientKey, expectedVersion });

/** 拆并：这间并入别人的，解除它自己；这间是主房的，并入它的几间都解除 */
export async function unmergeRoom(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { clientKey: key, ...input } = parse(VersionInput, raw);
  await runRoomOp(deps, ctx, { key, opType: 'space_dispatch', requestHash: hashRequest({ op: 'room_unmerge', spaceId, ...input }) }, async (tx, at, today) => {
    const opened = await openRooms(tx, today, [spaceId]);
    const me = roomOf(opened, spaceId);
    assertRoomVersion(me.version, input.expectedVersion, me.label);
    const cleared = await tx<{ spaceId: number }[]>`
      UPDATE space_room_states SET merged_into = NULL WHERE (space_id = ${spaceId} AND merged_into IS NOT NULL) OR merged_into = ${spaceId} RETURNING space_id`;
    if (cleared.length === 0) throw conflict('NOT_MERGED', `${me.label} 没有并房，请刷新`);
    const all = [...new Set([spaceId, ...opened.versions.keys()])];
    await bumpRoomVersion(tx, all, ctx.actor.id, at);
    const detail = { room: me.label, rooms: all.map((id) => opened.facts.get(id)?.space.code ?? '') };
    const events: number[] = [];
    for (const id of all) events.push(await logRoomEvent(tx, { spaceId: id, kind: 'unmerge', detail, staffId: ctx.actor.id, at }));
    await auditOp(tx, ctx, { action: 'room_center_merge', targetType: 'space', targetId: spaceId, detail: { ...detail, unmerge: true }, businessDate: today });
    return events[0]!;
  });
}

// ───────────────────────── 维修 / 恢复、标待清 / 清洁完成 ─────────────────────────

export const MaintenanceInput = z.object({
  clientKey,
  reason: z.string('请填写维修原因').trim().min(2, '请填写维修原因（至少 2 个字）').max(MAX_MAINTENANCE_REASON, `原因最多 ${MAX_MAINTENANCE_REASON} 字`),
  expectedAt: z.iso.datetime({ offset: true, message: '请填写预计完成时间' }),
  expectedVersion,
});

/** 店主 2026-12-18（迁移 1020）：多两样「占用」「取消占用」（room-block.ts） */
type StateChange = 'maintenance' | 'restore' | 'dirty' | 'cleaned' | 'inspected' | 'block' | 'unblock';

/**
 * 改房态的几样共用的外壳：带操作编号（space_state）；锁房态行、核对版本号与房间种类（客房不在这里改），写完加版本号、记事件与审计。
 * request 是原请求（摘要按除操作编号以外的内容算：同一个编号换了内容拒绝）
 */
export async function changeState(
  deps: Deps,
  spaceId: number,
  request: { clientKey: string; expectedVersion: number } & Record<string, unknown>,
  kind: StateChange,
  ctx: OpContext,
  apply: (tx: Tx, x: ReturnType<typeof roomOf>, at: Date) => Promise<Record<string, unknown>>,
): Promise<void> {
  const { clientKey: key, ...rest } = request;
  await runRoomOp(deps, ctx, { key, opType: 'space_state', requestHash: hashRequest({ op: `room_${kind}`, spaceId, ...rest }) }, async (tx, at, today) => {
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    assertRoomVersion(x.version, request.expectedVersion, x.label);
    if (x.kind === 'hotel') throw unprocessable('ROOM_IS_HOTEL', HOTEL_ELSEWHERE);
    const detail = { room: x.label, ...(await apply(tx, x, at)) };
    // 待清、待查的指派（房态优化需求 7，店主 2026-12-14 分清房员、查房员两套；room-clean.ts）：清洁完成的打扫、查房完成的查房记「已完成」（点的人），
    // 设了维修、查房不合格标回待清的记「没打扫就结束」（还挂着的别的指派一起结束；每分钟的任务也会收）
    if (kind === 'cleaned' || kind === 'inspected') {
      await tx`UPDATE room_clean_tasks SET status = 'done', ended_by = ${ctx.actor.id}, ended_at = ${at}
        WHERE space_id = ${spaceId} AND status = 'assigned' AND kind = ${kind === 'cleaned' ? 'clean' : 'inspect'}`;
    }
    if (kind !== 'restore' && kind !== 'unblock') {
      await tx`UPDATE room_clean_tasks SET status = 'dropped', ended_by = ${ctx.actor.id}, ended_at = ${at} WHERE space_id = ${spaceId} AND status = 'assigned'`;
    }
    await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
    const eventId = await logRoomEvent(tx, { spaceId, kind, detail, staffId: ctx.actor.id, at });
    await auditOp(tx, ctx, { action: 'room_center_state', targetType: 'space', targetId: spaceId, detail: { change: kind, ...detail }, businessDate: today });
    return eventId;
  });
}

/**
 * 锁住空间一行（FOR NO KEY UPDATE）以后再看一眼这间房里有没有人（钟单、使用单、登记单；这以前排在前面的派钟、开单都已经提交）：
 * 设维修、占用（room-block.ts）都在房态行之后这样核对。派钟（共享锁）、开单都先锁这一行再读「占用」（派对房的开单还读「维修」），两边排队
 */
export async function spaceBusy(tx: Tx, spaceId: number): Promise<boolean> {
  await tx`SELECT id FROM spaces WHERE id = ${spaceId} FOR NO KEY UPDATE`;
  const [busy] = await tx<{ n: number }[]>`
    SELECT ((SELECT count(*) FROM technician_sessions s JOIN visits v ON v.id = s.visit_id WHERE s.space_id = ${spaceId} AND s.status IN ('waiting', 'serving') AND v.status = 'open')
          + (SELECT count(*) FROM space_usages u WHERE u.space_id = ${spaceId} AND u.status = 'open')
          + (SELECT count(*) FROM room_registrations r JOIN visits v ON v.id = r.visit_id WHERE r.space_id = ${spaceId} AND r.status = 'open' AND v.status = 'open'))::int AS n`;
  return busy!.n > 0;
}

/**
 * 维修：要原因与预计完成时间。有人用着的房间不能设（先退房、下钟、结束使用）。已经在维修的再提交一次是改原因与预计完成时间。
 * 店主 2026-12-18（docs/CRM_ROOM_FLOW.md 第 70 节）：维修只拦自动派房，手动派照常，所以设了以后手动派进来的客人不拦（派对房的开单照旧拦）。
 */
export async function setMaintenance(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(MaintenanceInput, raw);
  // 摘要按预计完成时间的那一刻算（同一刻换一种时区写法不算换了内容）
  await changeState(deps, spaceId, { ...input, expectedAt: new Date(input.expectedAt).toISOString() }, 'maintenance', ctx, async (tx, x, at) => {
    const until = new Date(input.expectedAt);
    if (until.getTime() <= at.getTime()) throw unprocessable('MAINTENANCE_PAST', '预计完成时间要比现在晚');
    if (until.getTime() > at.getTime() + MAX_MAINTENANCE_DAYS * 86_400_000) throw unprocessable('MAINTENANCE_FAR', `预计完成时间最远到 ${MAX_MAINTENANCE_DAYS} 天以后`);
    if (x.st.inUse || (await spaceBusy(tx, spaceId))) throw conflict('ROOM_IN_USE', `${x.label} 正在用，不能设成维修：先退房（或下钟、结束使用）`);
    // 店主 2026-12-18（第 70 节）：占用与维修不叠在一起，占着的先取消占用
    if (x.room.state?.blockedAt) throw conflict('ROOM_BLOCKED', `${x.label} 占用中：先取消占用，再设维修`);
    const update = x.room.state?.maintenance ?? false;
    await tx`
      UPDATE space_room_states SET maintenance = true, maintenance_reason = ${input.reason}, maintenance_until = ${until},
             maintenance_at = ${update ? tx`maintenance_at` : at}, maintenance_by = ${ctx.actor.id}
      WHERE space_id = ${spaceId}`;
    return { reason: input.reason, expectedAt: until.toISOString(), ...(update ? { update: true } : {}) };
  });
}

export const RestoreInput = z.object({ clientKey, expectedVersion, note: z.string().trim().max(MAX_ROOM_NOTE, `说明最多 ${MAX_ROOM_NOTE} 字`).default('') });

/** 恢复：维修结束。回到维修以前的样子——维修前就待清的仍是待清，否则空闲 */
export async function restoreRoom(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(RestoreInput, raw);
  await changeState(deps, spaceId, input, 'restore', ctx, async (tx, x) => {
    if (!x.room.state?.maintenance) throw conflict('NOT_MAINTENANCE', `${x.label} 不在维修，请刷新`);
    await tx`
      UPDATE space_room_states SET maintenance = false, maintenance_reason = NULL, maintenance_until = NULL, maintenance_at = NULL, maintenance_by = NULL
      WHERE space_id = ${spaceId}`;
    return { reason: x.room.state.maintenanceReason, since: x.room.state.maintenanceAt, ...(input.note ? { note: input.note } : {}) };
  });
}

export const DirtyInput = z.object({ clientKey, expectedVersion, note: z.string().trim().max(MAX_ROOM_NOTE, `说明最多 ${MAX_ROOM_NOTE} 字`).default('') });

/**
 * 手动标成待清（客人弄脏了、借用过）：空闲、已预订的房间才用得着。
 * 店主 2026-12-14：待查的也能标回待清（查房不合格，重新打扫；查房的指派没查就结束）
 */
export async function markDirty(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(DirtyInput, raw);
  await changeState(deps, spaceId, input, 'dirty', ctx, async (tx, x, at) => {
    // 店主 2026-12-11 追加第 1 条：有登记的客人、钟都做完了的房间也能马上转待清——那是退房（按规则结房费），页面走退房；这里只收空闲、已预订的
    if (x.st.inUse) throw conflict('ROOM_NOT_FREE', `${x.label} 还有客人：钟都做完了的点「退房」马上转待清（按规则结房费），不用等自动转待清`);
    if (x.st.status !== 'free' && x.st.status !== 'booked' && x.st.status !== 'inspect') throw conflict('ROOM_NOT_FREE', `${x.label} 现在不是空闲，不用标待清，请刷新`);
    await tx`UPDATE space_room_states SET dirty_at = ${at}, dirty_note = ${input.note}, inspect_at = NULL WHERE space_id = ${spaceId}`;
    return { ...(input.note ? { note: input.note } : {}), ...(x.st.status === 'inspect' ? { fromInspect: true } : {}) };
  });
}

/**
 * 清洁完成：待清 → 空闲（今天有预订的回到已预订）。
 * 店主 2026-12-14：房态中心规则「清洁完成以后要查房」开着（默认）时转「待查」，等查房员查房完成；虫洞位按清洁时段打扫，不查房。
 * 店主 2026-12-15：休闲娱乐的台位（PS5、台球、大厅电竞……开单即占用里选进台位的业态）在台位页收拾，清洁完成直接空闲，也不走待查（待确认 RF75）
 */
export async function markCleaned(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(VersionInput, raw);
  await changeState(deps, spaceId, input, 'cleaned', ctx, async (tx, x, at) => {
    if (x.st.inUse) throw conflict('ROOM_IN_USE', `${x.label} 还有客人，退房以后再点清洁完成`);
    if (!x.st.dirty) throw conflict('ROOM_NOT_DIRTY', `${x.label} 不是待清，请刷新`);
    // 记成「最近一次用完」以后的时刻（两台电脑的钟差一点也不会刚点完又变回待清）
    const cleanedAt = new Date(Math.max(at.getTime(), x.room.lastUsedAt ? new Date(x.room.lastUsedAt).getTime() : 0));
    const rules = await loadRoomCenterRules(tx);
    const tables = (await loadUsageRules(tx)).leisureTypes ?? [];
    const inspect = rules.inspectStep && !isWormholeType(rules, x.room.space.businessType) && !tables.includes(x.room.space.businessType);
    await tx`UPDATE space_room_states SET cleaned_at = ${cleanedAt}, dirty_at = NULL, dirty_note = '', inspect_at = ${inspect ? cleanedAt : null} WHERE space_id = ${spaceId}`;
    return { since: x.room.lastUsedAt, ...(inspect ? { inspect: true } : {}) };
  });
}

/**
 * 查房完成（店主 2026-12-14）：待查 → 空闲（今天有预订的回到已预订）；查房的指派记「已完成」（点的人）。
 * 店主 2026-12-18（第 70 节）：维修期间客人走了、清洁完成了的房间照旧显示维修，也能查房完成（还在维修）
 */
export async function markInspected(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(VersionInput, raw);
  await changeState(deps, spaceId, input, 'inspected', ctx, async (tx, x) => {
    if (x.st.inUse || !x.st.inspect) throw conflict('ROOM_NOT_INSPECT', `${x.label} 不是待查，请刷新`);
    await tx`UPDATE space_room_states SET inspect_at = NULL WHERE space_id = ${spaceId}`;
    return { since: x.st.inspectSince };
  });
}
