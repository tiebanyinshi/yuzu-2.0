// 前台模块的公共能力：规则、营业日、单号、按固定顺序加锁、幂等键。
//
// 并发规则：
//   · 加锁顺序固定为「手牌（id 升序）→ 同行组（id 升序）→ 来访（id 升序）→ 账单」，任何操作都不反向加锁；
//   · 「一牌一人」「一位会员只持一张在店手牌」由部分唯一索引兜底，即使漏锁也不会出现双占；
//   · 账单合计与明细在同一事务内更新，自检核对二者一致。

import { DEFAULT_FRONTDESK_RULES, TAG_SERVICE_LABELS, type FrontdeskRules, type TagKind, type TagZone, ZONE_LABELS } from '@shared/frontdesk';
import { resolveDiscountPolicy } from '@shared/line-discount';
import { resolveTagDepositMaxCents } from '@shared/tag-deposit';
import { HANDLE_PERMISSION } from '@shared/guest-pending';
import { can, type Permission } from '@shared/permissions';
import { isUniqueViolation, type Db, type Tx } from '../../db';
import type { Actor, Deps } from '../../lib/context';
import { AppError, conflict, forbidden, unprocessable } from '../../lib/errors';
import { assertNotFenced, isFenced } from '../../lib/fences';
import { nextDocNo, setTxTimeouts } from '../../lib/tx';
import { businessDay } from '../settings';
import { settingRow } from '../../lib/store-settings';
import { currentStoreId } from '../../lib/store-context';

export { nextDocNo, setTxTimeouts };

export async function loadFrontdeskRules(db: Db): Promise<FrontdeskRules> {
  const row = await settingRow<Partial<FrontdeskRules>>(db, 'frontdesk_rules');
  // 店主 2026-12-16 去掉收银台「买角」，2026-12-27 收银台优惠权限重构为 WCP 四层级（discountPolicy），
  // 2026-12-28（YJ1）取消手牌押金 / 预付 10 万硬上限改为留空不限、默认不限：
  // 升级前存下的 buyCodes、旧 lineDiscountFloors、旧 compLimits、内部版本标记 tagDepositMaxV2 不带给页面；
  // 未带 tagDepositMaxV2 且存量值正好是旧强制默认 10_000_000 的门店平滑视作 null（不限），刻意调过其他值的保留原设值
  const {
    buyCodes: _droppedBuyCodes,
    lineDiscountFloors: _droppedFloors,
    compLimits: _droppedCompLimits,
    tagDepositMaxV2: _droppedTagDepositMaxV2,
    ...value
  } = (row?.value ?? {}) as Partial<FrontdeskRules> & {
    buyCodes?: unknown;
    lineDiscountFloors?: unknown;
    compLimits?: unknown;
    tagDepositMaxV2?: unknown;
  };
  return {
    ...DEFAULT_FRONTDESK_RULES,
    ...value,
    discountPolicy: resolveDiscountPolicy(value),
    tagDepositMaxCents: resolveTagDepositMaxCents(row?.value),
  };
}

/** 前台按会员业务同一套营业日（例如凌晨 6 点切换），跨夜在店的客人归入入场时的营业日 */
export async function businessDate(db: Db, deps: Deps, at: Date): Promise<string> {
  return businessDay(db, deps.config.timezone, at);
}

export { hashRequest } from '../../lib/idempotency';

/**
 * 前台的幂等业务类型；table_open / table_post / table_checkout 是餐饮第二步的开台、桌台点单与桌台结账；
 * room_* 是客房（S7）的入住、续住加段、收押金、退押金、退房；line_move 是转单（v0.7.6，明细转到另一张手牌）；
 * usage_* 是派对房等的使用单（v0.7.19）：开单、结束、撤单；checkout_refund 是退款单（v0.7.20，离店后部分退款）
 */
export const FRONTDESK_OPS = [
  'checkin',
  'bill_post',
  'tag_swap',
  'checkout',
  'table_open',
  'table_post',
  'table_checkout',
  'room_checkin',
  'room_extend',
  'room_deposit',
  'room_refund',
  'room_close',
  'line_move',
  'usage_open',
  'usage_end',
  'usage_cancel',
  'usage_guest',
  'checkout_refund',
  'booking_create',
  'booking_change',
  // 技师停牌、复牌、休假（8.0.8 合并前 Codex 审查 e2cb70d）：对象是技师，在钟房处理
  'technician_state',
  // 发牌后的异常处置（8.1.15，docs/FRONTDESK_RISK_V8115.md）：提醒、加收、上报、外出、返回、未结离店；对象是来访，在发卡台处理
  'visit_incident',
  // 桌台动作（8.1.15，docs/DINING_V8115.md 第 6 节）：清台、维修、恢复（对象是桌台），并台、拆台（对象是开台）；在「桌台」页处理
  'table_state',
  'table_merge',
  // 房态中心的房间动作（8.1.16，docs/ROOM_CENTER_V8115.md 第 5 节）：维修、恢复、标待清、清洁完成（space_state），换房、退房、并房、拆并（space_dispatch）；
  // 对象是房间（空间），在「房态中心」处理
  'space_state',
  'space_dispatch',
  // 房态点单（回测整改 P07，room-orders.ts）：挂账，但编号按出品口单独成类；查回、作废在 /api/room-center/order-ops/:outlet（那个出品口的下单权限）
  'room_order_water',
  'room_order_fruit',
  // 8.2.1（docs/V8221_CASHIER.md）：单项打折（对象是来访，在收银台）；手牌押金的收、退（对象是来访，两个台都能办）
  'line_discount',
  'tag_deposit',
  'tag_deposit_refund',
  // 返台补低消（8.2.4；8.2.5 起进「结果待确认」，Codex 审查）：对象是那次开台，在「桌台」页处理
  'table_return',
  // 锁牌外出（8.2.7，docs/V8227_AWAY_LOCK.md）：锁（同一笔先收预售）、客人回来解锁；对象是来访，在收银台处理
  'tag_away_lock',
  'tag_away_unlock',
  // 餐厅入口登记进餐（8.2.8，docs/V8228_DINING_MEALS.md）：对象是来访，在「餐厅入口」处理（记一行餐费，含餐的折成 0）
  'meal_entry',
  // 收银申请（8.2.30，docs/V8230_CASHIER.md 第 2 节）：没权限的收银员提交退款、反结账的申请；对象是结账单，在「收银申请」处理
  'cashier_request',
  // 批准反结账申请（8.2.30 Codex 审查 06b2eee P1）：ref_id 是那张申请；批准退款申请用开退款单自己的编号（checkout_refund）
  'cashier_void_approve',
  // 结账锁单、解锁（8.3.27 I04，docs/CASHIER_V8326.md 第 6 节）：对象是一起结账的来访（ref_id 是第一张），在收银台处理
  'bill_lock',
  'bill_unlock',
  // 整单调整与撤销（8.3.30 I17，docs/CASHIER_V8326.md 第 13 节）：ref_id 是挂的那张来访（一起结的几张里最小的一张）
  'bill_adjustment',
  'bill_adjustment_revoke',
  'ticket_downgrade',
  'ticket_downgrade_revoke',
  'ticket_discount',
  'ticket_discount_revoke',
  // 团购券收款前登记、撤掉（8.3.34 I19，docs/CASHIER_V8326.md 第 21 节）：ref_id 是那位客人的来访
  'group_buy_hold',
  'group_buy_hold_remove',
  // 团队成员先离场（8.3.39 I09，docs/CASHIER_V8326.md 第 31 节）：ref_id 是离场的那张来访，在收银台处理
  'team_leave',
  // 1205-06（迁移 857）：团队换主手牌（编号记在 idempotency_keys，ref_id 是新的主手牌来访）
  'group_master',
  // 收银台改版 ⑦（迁移 941）：撤下会员（CX66，收银台、发卡台）、设 / 撤代付（CX49，收银台）；ref_id 是那张手牌的来访
  'member_detach',
  'visit_pay_by',
  // 代付离场（店主 2026-12-16，迁移 703，docs/CASHIER_REVAMP.md 第 20 节）：ref_id 是第一张离场的来访，在收银台处理
  'visit_pay_by_leave',
  // 收银台改版 CX23（迁移 939）：团队负责人先离场的预授权登记、做单、撤销（ref_id 是这个团的主手牌来访），在收银台处理
  'team_preauth',
  // 收银台改版 CX37（迁移 937）：值班经理取消一张浴票的超时提醒（ref_id 是那次来访，编号也记在 visit_overtime_dismissals.client_key）
  'overtime_dismiss',
  // 客人待处理点「已处理」（店主 2026-12-27，迁移 1160，docs/GUEST_PENDING.md）：ref_id 是那次来访，编号也记在 visit_handlings.client_key；在发卡台处理
  'guest_handled',
  // 1 米以下儿童（店主 2026-12-17，迁移 1014，docs/KIDS_REGISTRATION.md）：在店里改记在这张牌上的男童、女童人数；对象是来访，在发卡台处理
  'visit_kids',
] as const;
export type FrontdeskOp = (typeof FRONTDESK_OPS)[number];

/**
 * 作废「结果待确认」的操作要有原业务本身的权限（全部都要，与原接口一致；原接口是任一项的见 ANY_ONE）：
 * 没有结账收款权限的人不能作废结账、桌台结账，没有餐饮点单权限的人不能作废开台、桌台点单。
 * 挂账（含点单、派钟挂到手牌上）按前台挂账权限。
 */
export const FRONTDESK_OP_PERMISSIONS: Record<FrontdeskOp, readonly Permission[]> = {
  checkin: ['frontdesk.operate'],
  bill_post: ['frontdesk.operate'],
  tag_swap: ['frontdesk.operate'],
  checkout: ['frontdesk.checkout'],
  table_open: ['dining.order', 'frontdesk.operate'],
  table_post: ['dining.order', 'frontdesk.operate'],
  table_checkout: ['frontdesk.checkout'],
  room_checkin: ['room.operate'],
  room_extend: ['room.operate'],
  room_deposit: ['room.operate'],
  room_refund: ['room.operate'],
  room_close: ['room.operate'],
  line_move: ['frontdesk.operate'],
  usage_open: ['room.operate'],
  usage_end: ['room.operate'],
  usage_cancel: ['room.operate'],
  usage_guest: ['room.operate'],
  checkout_refund: ['frontdesk.refund'],
  booking_create: ['booking.manage'],
  booking_change: ['booking.manage'],
  technician_state: ['technician.dispatch'],
  visit_incident: ['frontdesk.operate'],
  table_state: ['dining.order', 'frontdesk.operate'],
  table_merge: ['dining.order', 'frontdesk.operate'],
  // 与房态中心各自的接口一致：改房态要「客房打扫、维修」，换房、退房、并房要「钟房派钟」
  space_state: ['room.housekeep'],
  space_dispatch: ['technician.dispatch'],
  // 与下单一致：作废水吧的房态点单要「在水吧下单」，果吧的要「在果吧下单」
  room_order_water: ['dining.orderWater'],
  room_order_fruit: ['dining.orderFruit'],
  line_discount: ['frontdesk.checkout'],
  tag_deposit: ['frontdesk.operate'],
  tag_deposit_refund: ['frontdesk.operate'],
  table_return: ['dining.returnTable'],
  tag_away_lock: ['frontdesk.operate'],
  tag_away_unlock: ['frontdesk.operate'],
  meal_entry: ['dining.orderRestaurant'],
  cashier_request: ['frontdesk.checkout'],
  cashier_void_approve: ['frontdesk.checkoutVoid'],
  bill_lock: ['frontdesk.checkout'],
  bill_unlock: ['frontdesk.checkout'],
  bill_adjustment: ['frontdesk.checkout'],
  bill_adjustment_revoke: ['frontdesk.checkout'],
  ticket_downgrade: ['frontdesk.checkout'],
  ticket_downgrade_revoke: ['frontdesk.checkout'],
  ticket_discount: ['frontdesk.checkout'],
  ticket_discount_revoke: ['frontdesk.checkout'],
  group_buy_hold: ['frontdesk.checkout'],
  group_buy_hold_remove: ['frontdesk.checkout'],
  team_leave: ['frontdesk.checkout'],
  group_master: ['frontdesk.operate'],
  // 撤下会员两个台都能办：有一项就行（见 ANY_ONE）
  member_detach: ['frontdesk.operate', 'frontdesk.checkout'],
  visit_pay_by: ['frontdesk.checkout'],
  visit_pay_by_leave: ['frontdesk.checkout'],
  team_preauth: ['frontdesk.checkout'],
  overtime_dismiss: [HANDLE_PERMISSION],
  guest_handled: [HANDLE_PERMISSION],
  visit_kids: ['frontdesk.operate'],
};

/** 接口本身是「有一项权限就行」的，作废也一样。原来只认「结账」：男宾、女宾、娱乐部撤得了会员，没收到结果时自己却作废不了（试营业前排查 2026-12-31） */
const ANY_ONE: ReadonlySet<FrontdeskOp> = new Set(['member_detach']);
export const mayAbandonOp = (type: FrontdeskOp, can: (p: Permission) => boolean): boolean => (ANY_ONE.has(type) ? FRONTDESK_OP_PERMISSIONS[type].some(can) : FRONTDESK_OP_PERMISSIONS[type].every(can));

export const abandonedError = () => conflict('OP_ABANDONED', '这笔操作已在「结果待确认」时由员工作废，不会再生效；如仍需要，请重新填写一笔');

interface KeyRow {
  opType: string;
  requestHash: string;
  refId: number;
}

/** 查找操作编号；同一编号用于不同的请求时拒绝，避免把两笔业务混成一笔；已作废（同一类型）时拒绝 */
export async function findKey(db: Db, key: string, opType: FrontdeskOp, requestHash: string): Promise<number | null> {
  const [row] = await db<KeyRow[]>`SELECT op_type, request_hash, ref_id FROM idempotency_keys WHERE key = ${key}`;
  if (!row) {
    if (await isFenced(db, key, [opType])) throw abandonedError();
    return null;
  }
  // 005 版本的作废登记直接占用了编号，仍按已作废处理
  if (row.opType === 'abandoned') throw abandonedError();
  if (row.opType !== opType || row.requestHash !== requestHash) {
    throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一笔不同的业务，请刷新页面后重新发起');
  }
  return row.refId;
}

/** 写下操作编号（事务最后一步）：先与「确认作废」串行检查，处理期间被作废（同一类型）则整笔回滚 */
export async function saveKey(tx: Tx, key: string, opType: FrontdeskOp, requestHash: string, refId: number, staffId: number) {
  await assertNotFenced(tx, key, opType, abandonedError);
  await tx`
    INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id)
    VALUES (${key}, ${opType}, ${requestHash}, ${refId}, ${staffId})`;
}

/**
 * 执行一笔幂等写操作：同一编号重复提交时返回第一次的结果编号。
 *
 * 同一编号的两次提交并发时（网络重试），后到的那次开头查编号时第一次还没提交，接着排在第一次的锁后面；
 * 等它拿到锁，看到的是第一次的结果（手牌已发出、桌台已开、客人已结账……），或在写编号时撞上主键。
 * 这两种失败都先按编号查回：是同一笔就返回第一次的结果，不提示「被其他终端」占用（店主 2026-10-30）；
 * 查不到，或编号属于另一笔，照原样拒绝。
 */
export async function runIdempotent(deps: Deps, opts: { key: string; opType: FrontdeskOp; requestHash: string }, body: (tx: Tx) => Promise<number>): Promise<{ refId: number; replayed: boolean }> {
  try {
    return await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      const existing = await findKey(tx, opts.key, opts.opType, opts.requestHash);
      if (existing !== null) return { refId: existing, replayed: true };
      return { refId: await body(tx), replayed: false };
    });
  } catch (error) {
    const mapped = mapUniqueViolation(error);
    if (mapped instanceof AppError || isUniqueViolation(error, 'idempotency_keys_pkey')) {
      const existing = await findKey(deps.sql, opts.key, opts.opType, opts.requestHash);
      if (existing !== null) return { refId: existing, replayed: true };
    }
    throw mapped;
  }
}

/** 部分唯一索引兜底时，翻译成店员看得懂的提示 */
export function mapUniqueViolation(error: unknown): unknown {
  if (isUniqueViolation(error, 'visits_tag_open_uq')) {
    return conflict('TAG_OCCUPIED', '这张手牌刚刚被其他终端发出，请换一张空闲手牌');
  }
  if (isUniqueViolation(error, 'table_sessions_table_open_uq')) {
    return conflict('TABLE_TAKEN', '这张桌台刚刚被其他终端开台，请换一张空桌');
  }
  if (isUniqueViolation(error, 'visits_member_open_uq')) {
    return conflict('MEMBER_IN_STORE', '这位会员已持有一张在店手牌，请先在状态板上找到原手牌');
  }
  if (isUniqueViolation(error, 'room_stays_room_open_uq')) {
    return conflict('ROOM_TAKEN', '这间房刚刚被其他终端入住，请换一间空房');
  }
  if (isUniqueViolation(error, 'technician_sessions_transferred_uq')) {
    return conflict('SESSION_TRANSFERRED', '这张钟单刚刚已经转给别的技师了，请刷新');
  }
  if (isUniqueViolation(error, 'technician_sessions_booking_uq')) {
    return conflict('BOOKING_DISPATCHED', '这张预约刚刚已经派过钟了，请刷新');
  }
  if (isUniqueViolation(error, 'room_stays_booking_uq')) {
    return conflict('BOOKING_CHECKED_IN', '这张预约刚刚已经入住了，请刷新');
  }
  if (isUniqueViolation(error, 'space_usages_one_open')) {
    return conflict('USAGE_TAKEN', '这间房刚刚被其他终端开单，先结束那张再开单');
  }
  if (isUniqueViolation(error, 'group_buy_coupons_code_uq')) {
    return conflict('COUPON_USED', '这张团购券刚刚已在其他终端登记，同一张券不能重复使用');
  }
  return error;
}

export interface LockedTag {
  id: number;
  code: string;
  zone: TagZone;
  kind: TagKind;
  vipLevel: number | null;
  locked: boolean;
  lockReason: string | null;
  active: boolean;
  /** 手牌柜的使用状态（店主 2026-11-24）：暂停使用、维修中的发不出 */
  serviceStatus: 'normal' | 'paused' | 'repair';
  serviceNote: string | null;
}

/** 按 id 升序锁定手牌；牌号不存在时提示具体牌号 */
export async function lockTagsByCode(tx: Tx, codes: string[]): Promise<Map<string, LockedTag>> {
  const unique = [...new Set(codes)];
  if (unique.length === 0) return new Map();
  const rows = await tx<LockedTag[]>`
    SELECT id, code, zone, kind, vip_level, locked, lock_reason, active, service_status, service_note FROM hand_tags
    WHERE code IN ${tx(unique)} AND store_id = ${currentStoreId()} ORDER BY id FOR UPDATE`;
  const byCode = new Map(rows.map((r) => [r.code, r]));
  const missing = unique.filter((c) => !byCode.has(c));
  if (missing.length) throw unprocessable('TAG_NOT_FOUND', `手牌池里没有牌号 ${missing.join('、')}，请核对牌号`, { codes: missing });
  return byCode;
}

/** 手牌可以发给这位宾客吗：启用、未锁定、分区一致 */
/** zone 为宾客分区；旧的儿童区来访（迁移 008 之前）换牌时仍按原分区核对 */
export function assertTagIssuable(tag: LockedTag, zone: TagZone) {
  if (!tag.active) throw unprocessable('TAG_INACTIVE', `手牌 ${tag.code} 已停用，请换一张`);
  if (tag.locked) throw unprocessable('TAG_LOCKED', `手牌 ${tag.code} 已锁定（${tag.lockReason}），请换一张`);
  if (tag.serviceStatus !== 'normal') {
    throw unprocessable('TAG_OUT_OF_SERVICE', `手牌 ${tag.code} ${TAG_SERVICE_LABELS[tag.serviceStatus]}${tag.serviceNote ? `（${tag.serviceNote}）` : ''}，请换一张`);
  }
  if (tag.zone !== zone) {
    throw unprocessable('ZONE_MISMATCH', `手牌 ${tag.code} 是${ZONE_LABELS[tag.zone].title}牌，不能发给${ZONE_LABELS[zone].title}，请换一张${ZONE_LABELS[zone].title}牌`, {
      tagZone: tag.zone,
      guestZone: zone,
    });
  }
}

/** 已锁定手牌上的在店来访（用来提示「已在店」） */
export async function openVisitsOnTags(tx: Tx, tagIds: number[]) {
  if (tagIds.length === 0) return [];
  return tx<{ tagId: number; visitNo: string; checkedInAt: string }[]>`
    SELECT tag_id, visit_no, checked_in_at FROM visits WHERE status = 'open' AND tag_id IN ${tx(tagIds)}`;
}

export interface LockedVisit {
  id: number;
  visitNo: string;
  billId: number;
  tagId: number;
  zone: TagZone;
  memberId: number | null;
  groupId: number | null;
  status: 'open' | 'settled' | 'cancelled';
  checkedInAt: string;
  checkedInBy: number;
  /** 结账锁单（8.3.27 I04）：锁着的时间；没锁为 null */
  billLockedAt: Date | null;
}

export async function lockVisits(tx: Tx, ids: number[]): Promise<Map<number, LockedVisit>> {
  const unique = [...new Set(ids)].sort((a, b) => a - b);
  if (unique.length === 0) return new Map();
  const rows = await tx<LockedVisit[]>`
    SELECT id, visit_no, bill_id, tag_id, zone, member_id, group_id, status, checked_in_at, checked_in_by, bill_locked_at
    FROM visits WHERE id IN ${tx(unique)} AND store_id = ${currentStoreId()} ORDER BY id FOR UPDATE`;
  // 别家店的来访（8.0.22）：与不存在一样
  if (rows.length !== unique.length) throw unprocessable('VISIT_NOT_FOUND', '来访记录不存在，请刷新后重试');
  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * 结账锁单（8.3.27 I04）：锁着的手牌不能挂账、转单、作废、打折、改票种（调用方已锁来访）。要改先在收银台解锁；结账照常
 */
export function assertBillUnlocked(v: Pick<LockedVisit, 'billLockedAt' | 'visitNo'>, tagCode?: string) {
  if (v.billLockedAt) {
    throw conflict('BILL_LOCKED', `手牌${tagCode ? ` ${tagCode} ` : ''}的账单已锁单（客人核对过预打单），不能再改；要改先在收银台解锁`);
  }
}

export function assertOpen(v: LockedVisit) {
  if (v.status !== 'open') {
    throw conflict('VISIT_CLOSED', `来访 ${v.visitNo} 已${v.status === 'settled' ? '结账离店' : '撤销'}，不能再操作`);
  }
}

export async function lockGroups(tx: Tx, ids: (number | null)[]) {
  const unique = [...new Set(ids.filter((x): x is number => x !== null))].sort((a, b) => a - b);
  if (unique.length === 0) return;
  await tx`SELECT id FROM visit_groups WHERE id IN ${tx(unique)} ORDER BY id FOR UPDATE`;
}

/** 同行组没有在店客人时关闭 */
export async function closeGroupIfEmpty(tx: Tx, groupId: number | null, at: Date) {
  if (!groupId) return;
  const [row] = await tx<{ open: number }[]>`SELECT count(*) AS open FROM visits WHERE group_id = ${groupId} AND status = 'open'`;
  if (row!.open === 0) {
    await tx`UPDATE visit_groups SET status = 'closed', closed_at = ${at} WHERE id = ${groupId} AND status = 'open'`;
  }
}

/**
 * 更正权限：有「作废与撤销」权限的岗位随时可以；
 * 其他人只能处理自己在规定分钟内登记的内容。
 */
export function assertCanFix(actor: Actor, ownerId: number, createdAt: string, rules: FrontdeskRules, now: Date, what: string) {
  if (can(actor, 'frontdesk.correct')) return;
  const minutes = (now.getTime() - new Date(createdAt).getTime()) / 60_000;
  if (ownerId === actor.id && minutes <= rules.selfVoidMinutes) return;
  throw forbidden(ownerId === actor.id ? `${what}已超过 ${rules.selfVoidMinutes} 分钟，请由店主处理` : `${what}不是你登记的，请由店主或登记人处理`);
}
