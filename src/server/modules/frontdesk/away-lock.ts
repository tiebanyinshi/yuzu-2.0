// 收银台「锁牌外出」（8.2.7，docs/V8227_AWAY_LOCK.md；店主 2026-11-27：收银台要能锁牌，锁牌时间不超过四个小时，客人外出锁牌要先收预售的钱）。
//
//   · 锁：在店客人要出去一会儿——同一笔里先收预售（一张手牌押金，原因「锁牌外出预收」，现金类或这位会员自己的储值），
//     再锁牌（锁多久由收银员选，最多 4 小时），这次来访记成「外出」；锁着期间这张牌上不能再挂账（防止牌被别人拿去消费）；
//   · 解锁：客人回来在收银台点「客人回来」（同时取消外出）；结账时在结账的事务里自动解锁；
//     限时的到点还没回来：收银台改版 CX34（店主 2026-12-07）起不自动解锁，手牌上变橙，每分钟的任务通知值班经理一次（due_notified_at 防重复）；
//   · 预售就是押金：锁着期间不能单独退（要退先解锁），结账时照押金抵扣（结账核对列出、同方式先填好收款）；
//   · 锁、解锁都带操作编号（tag_away_lock / tag_away_unlock），结果待确认照前台的做法；都记审计。
// 店主 2026-12-04「按需求方」（PENDING_DECISIONS FL1、FL2）：默认不限时、不自动解锁，押金可收可不收、和锁牌不绑在一起。
// 收银台改版 ⑤b（CX30–CX35，docs/CASHIER_REVAMP.md 第 11 节）：发卡台的临时外出也到这里锁牌；锁的时候填手牌放在哪（keep_at，打保管条）；
// 几个人一起外出一次锁几张（away-batch.ts）；外出清单（away-batch.ts）。
// 原来的「锁牌」（把空闲的牌停用，hand_tags.locked）不变：这里锁的是在店客人的牌，牌照旧挂在这次来访上。
// 加锁顺序（docs/LOCKING.md 第 1 节）：经办人的班次（共享锁）→ 来访（FOR UPDATE）→ 锁牌记录 → 会员一行（储值收预售）。
// 结账在锁来访以后解锁（同一个事务）；到点通知先锁来访再锁锁牌记录，与锁、解锁同一个方向。

import { z } from 'zod';
import { AWAY_KEEP_AT_MAX, AWAY_LOCK_MAX_HOURS, AWAY_LOCK_REASON, type AwayLock, type AwayLockBrief, type AwayLockReleaseKind } from '@shared/away-lock';
import { PREPAY_REASON, type TagDepositMethod } from '@shared/tag-deposit';
import { formatYuan } from '@shared/money';
import { can, permissionsOf, type Duty, type Permission, type Role } from '@shared/permissions';
import type { PositionKey } from '@shared/positions';
import { loadRoleOverrides, positionFrom, staffSubject } from '../../auth/role-permissions';
import type { Db, Fragment, Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { currentStoreId, forEachStore } from '../../lib/store-context';
import { eachIsolated } from '../../lib/throttle';
import { parse } from '../../lib/validate';
import { notify } from '../oa/index';
import { lockPaymentShift, openShiftOf } from '../shifts';
import { systemAutoStaffId } from '../system-staff';
import { assertBillUnlocked, assertOpen, businessDate, hashRequest, lockTagsByCode, lockVisits, runIdempotent, saveKey, setTxTimeouts } from './common';
import { CollectDepositInput, depositPinProofs, insertDeposit } from './tag-deposits';
import { clockIn, storeTimeZone } from '../../lib/dates';

const MAX_MINUTES = AWAY_LOCK_MAX_HOURS * 60;
/** 只锁牌不收钱时锁牌记录的原因（8.3.28 I05 起；店主 2026-12-04 FL2 起有应收也能不收） */
export const NO_PREPAY_REASON = '外出锁牌（未收预付）';

/** 锁多久：分钟（限时的 15 分钟到 4 小时）；null = 不限时外出（8.3.28 I05：只能人工解锁或结账时解锁） */
export const AwayMinutes = z.number('请选锁多久').int('锁牌时长按分钟填').min(15, '锁牌至少 15 分钟').max(MAX_MINUTES, `限时锁牌最多 ${AWAY_LOCK_MAX_HOURS} 小时`).nullable();
/** 手牌放在哪（收银台改版 CX35）：短文字，可以不填（升级前的页面不带） */
export const AwayKeepAt = z.string('保管位置要写字').trim().max(AWAY_KEEP_AT_MAX, `保管位置最多 ${AWAY_KEEP_AT_MAX} 个字`).default('');

export const AwayLockInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 锁多久（分钟，限时的最多 4 小时）；null = 不限时外出（8.3.28 I05：只能人工解锁或结账时解锁） */
  minutes: AwayMinutes,
  /** 手牌放在哪（CX35） */
  keepAt: AwayKeepAt,
  /**
   * 锁之前先收的预售 / 预付当前消费（手牌押金）：金额、方式、收款备注、种类、付款人备注；储值扣的要带员工确认时看到的扣款构成。
   * null = 只锁牌不收钱（8.3.28 I05 起；店主 2026-12-04 FL2：押金可收可不收，有应收也能不收）
   */
  deposit: z
    .object({
      amount: z.unknown(),
      method: z.unknown(),
      ref: z.unknown().optional(),
      expectedSplit: z.unknown().optional(),
      kind: z.unknown().optional(),
      payerNote: z.unknown().optional(),
      /** 收银台改版 CX61：储值扣的消费密码（不进摘要） */
      pin: z.unknown().optional(),
      /** 亮会员码结账 LM3：储值扣的当场凭证编号（不进摘要） */
      proofId: z.unknown().optional(),
    })
    .nullable(),
});
const UnlockInput = z.object({ clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试') });

/** 这次来访此刻锁着的那一把（没锁为 null） */
export async function awayLockOf(db: Db, visitId: number): Promise<AwayLock | null> {
  const [r] = await db<
    {
      id: number;
      lockedAt: Date;
      lockUntil: Date | null;
      reason: string;
      lockedByName: string;
      depositId: number | null;
      depositNo: string | null;
      method: TagDepositMethod | null;
      amount: number | null;
      methods: TagDepositMethod[] | null;
      keepAt: string;
    }[]
  >`
    SELECT l.id, l.locked_at, l.lock_until, l.reason, l.keep_at, s.display_name AS locked_by_name,
           d.id AS deposit_id, d.deposit_no, d.method, coalesce(pp.amount, d.amount) AS amount, pp.methods
    FROM visit_tag_locks l JOIN staff s ON s.id = l.locked_by LEFT JOIN tag_deposits d ON d.id = l.tag_deposit_id
    LEFT JOIN LATERAL (${lockPrepaysOf(db)}) pp ON true
    WHERE l.visit_id = ${visitId} AND l.released_at IS NULL`;
  if (!r) return null;
  return {
    id: Number(r.id),
    lockedAt: new Date(r.lockedAt).toISOString(),
    lockUntil: r.lockUntil ? new Date(r.lockUntil).toISOString() : null,
    reason: r.reason,
    lockedByName: r.lockedByName,
    deposit: lockDepositOf(r),
    keepAt: r.keepAt,
  };
}

/**
 * 这把锁收的预付合计与方式（AW3 起一次外出可以收几笔：锁的那一刻在这次来访上记的「预付当前消费」都算这把锁的，tag_deposit_id 只记第一笔）。
 * 放在 LEFT JOIN LATERAL 里用，外面的锁牌记录叫 l
 */
export function lockPrepaysOf(db: Db): Fragment {
  return db`
    SELECT sum(x.amount)::bigint AS amount, array_agg(x.method ORDER BY x.id) AS methods FROM tag_deposits x
    WHERE x.visit_id = l.visit_id AND (x.id = l.tag_deposit_id OR (x.created_at = l.locked_at AND x.kind = 'current_bill_prepay'))`;
}

/** 锁牌记录的那一行押金（几笔的合计成一笔显示，方式按先后去重） */
export function lockDepositOf(r: {
  depositId: number | null;
  depositNo: string | null;
  method: TagDepositMethod | null;
  amount: number | null;
  methods?: TagDepositMethod[] | null;
}): AwayLock['deposit'] {
  if (!r.depositId || !r.depositNo || !r.method) return null;
  const methods = [...new Set(r.methods?.length ? r.methods : [r.method])];
  return { id: Number(r.depositId), depositNo: r.depositNo, method: r.method, amount: Number(r.amount), methods };
}

/** 刷牌预览用（8.3.47 餐厅入口 入2、泡池 池4）：此刻锁着的那一把锁到几点；只读、不加锁，提交时照旧由挂账、派钟在锁里拦 */
export async function awayLockBriefOf(db: Db, visitId: number): Promise<AwayLockBrief | null> {
  const [l] = await db<{ lockUntil: Date | string | null }[]>`SELECT lock_until FROM visit_tag_locks WHERE visit_id = ${visitId} AND released_at IS NULL`;
  return l ? { lockUntil: l.lockUntil ? new Date(l.lockUntil).toISOString() : null } : null;
}

/** 锁着的来访不能再挂账（postChargesTx 在锁住来访以后调用）；发牌后的异常处置（加收）不拦 */
export async function assertNotAwayLocked(tx: Tx, visitId: number, tagCode?: string) {
  const [l] = await tx<{ lockUntil: Date | null }[]>`SELECT lock_until FROM visit_tag_locks WHERE visit_id = ${visitId} AND released_at IS NULL`;
  if (!l) return;
  const until = l.lockUntil ? new Date(l.lockUntil) : null;
  // CX34：限时的到点不自动解锁，照旧拦着，写明已经到点
  const when = until ? `到 ${clockIn(storeTimeZone(), until)}${until.getTime() <= Date.now() ? '，已到点' : ''}` : '不限时';
  throw conflict('TAG_AWAY_LOCKED', `手牌${tagCode ? ` ${tagCode} ` : ''}的客人外出、牌锁着（${when}），不能挂账；客人回来先在收银台解锁`);
}

/**
 * 挂账、开单、转入的入口核对（8.3.27）：锁牌外出（8.2.7）与结账锁单（I04）都拦。调用方已锁来访（FOR UPDATE 或共享锁），这里只读
 */
export async function assertVisitWritable(tx: Tx, visitId: number, tagCode?: string) {
  const [v] = await tx<{ visitNo: string; billLockedAt: Date | null }[]>`SELECT visit_no, bill_locked_at FROM visits WHERE id = ${visitId}`;
  if (v) assertBillUnlocked(v, tagCode);
  await assertNotAwayLocked(tx, visitId, tagCode);
}

/** 锁牌外出：先收预售再锁，返回来访编号 */
export async function awayLockVisit(deps: Deps, visitId: number, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(AwayLockInput, raw);
  // 预售照收押金的规矩核对（金额、方式、储值的扣款构成）；原因：预付当前消费写「预付当前消费」，原来的预售写「锁牌外出预收」
  const prepay = (input.deposit?.kind ?? 'deposit') === 'current_bill_prepay';
  const deposit = input.deposit ? parse(CollectDepositInput, { ...input.deposit, clientKey: input.clientKey, reason: prepay ? PREPAY_REASON : AWAY_LOCK_REASON }) : null;
  if (deposit?.method === 'wallet' && !can(ctx.actor, 'consume.create')) throw forbidden('当前岗位不能用会员储值收预售');
  // 团队主牌预付（8.3.39）只在收银台给主手牌单独收，不跟着锁牌外出收
  if (deposit?.kind === 'group_master_prepay') throw badRequest('锁牌外出不收团队主牌预付；主手牌先离场请在收银台办');
  // 摘要：原来的字段照旧（升级前没收到结果的那一笔原样重提对得上）；不限时、免收、种类、付款人备注不是默认值时才进
  const requestHash = hashRequest({
    op: 'tag_away_lock',
    visitId,
    minutes: input.minutes,
    amount: deposit?.amount ?? 0,
    method: deposit?.method ?? null,
    ref: deposit?.ref ?? '',
    ...(deposit && deposit.kind !== 'deposit' ? { kind: deposit.kind } : {}),
    ...(deposit?.payerNote ? { payerNote: deposit.payerNote } : {}),
    // CX35：填了保管位置才进摘要（升级前没收到结果的那一笔原样重提对得上）
    ...(input.keepAt ? { keepAt: input.keepAt } : {}),
  });
  // CX61：储值扣的预售先核对消费密码（事务外，同收押金）
  const pinProofs =
    deposit?.method === 'wallet'
      ? await depositPinProofs(deps, visitId, { pin: deposit.pin, proofId: deposit.proofId }, ctx, { key: input.clientKey, opType: 'tag_away_lock', requestHash })
      : undefined;
  const seenShift = await openShiftOf(deps.sql, ctx.actor.id);
  await runIdempotent(deps, { key: input.clientKey, opType: 'tag_away_lock', requestHash }, async (tx) => {
    const shiftId = await lockPaymentShift(tx, ctx.actor.id, seenShift);
    const at = ctx.at ?? new Date();
    // 加锁顺序（AGENTS.md）：手牌 → 来访。写锁牌记录会对手牌取外键锁，先锁手牌，免得与换牌（先锁牌再锁来访）互相等
    const [peek] = await tx<{ tagId: number; code: string }[]>`
      SELECT v.tag_id, t.code FROM visits v JOIN hand_tags t ON t.id = v.tag_id WHERE v.id = ${visitId}`;
    if (!peek) throw notFound('来访记录不存在');
    await lockTagsByCode(tx, [peek.code]);
    const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
    assertOpen(visit);
    if (visit.tagId !== peek.tagId) throw conflict('VISIT_CHANGED', '这位客人刚刚换过牌，请刷新后再锁');
    const tag = { code: peek.code };
    const [held] = await tx<{ lockUntil: Date }[]>`SELECT lock_until FROM visit_tag_locks WHERE visit_id = ${visit.id} AND released_at IS NULL FOR UPDATE`;
    if (held) throw conflict('TAG_AWAY_LOCKED', `手牌 ${tag.code} 已经锁着了（外出中），客人回来先解锁`);
    // 押金可收可不收、和锁牌不绑在一起（店主 2026-12-04「按需求方」，PENDING_DECISIONS FL2，收18）：不收钱也能只锁牌，
    // 不再按此刻应收拦（8.3.28 起应收不为 ¥0 时回 PREPAY_REQUIRED）。收押金不等于结清或离场，离场照旧走完结账收款。
    // 收了的：收不到（储值不够、方式不对……）整笔不锁
    const depositId = deposit ? await insertDeposit(tx, deps, { visit, input: deposit, key: input.clientKey, shiftId, at, ctx, pinProofs }) : null;
    const until = input.minutes === null ? null : new Date(at.getTime() + input.minutes * 60_000);
    const [lock] = await tx<{ id: number }[]>`
      INSERT INTO visit_tag_locks (visit_id, tag_id, locked_at, lock_until, reason, tag_deposit_id, client_key, locked_by, keep_at)
      VALUES (${visit.id}, ${visit.tagId}, ${at}, ${until}, ${deposit ? (prepay ? PREPAY_REASON : AWAY_LOCK_REASON) : NO_PREPAY_REASON}, ${depositId}, ${input.clientKey}, ${ctx.actor.id}, ${input.keepAt})
      RETURNING id`;
    // 记成外出（已经外出的照旧，从原来的时刻算）
    await tx`UPDATE visits SET away_since = ${at}, away_by = ${ctx.actor.id} WHERE id = ${visit.id} AND away_since IS NULL`;
    await saveKey(tx, input.clientKey, 'tag_away_lock', requestHash, visit.id, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'tag_away_locked',
      targetType: 'visit',
      targetId: visit.id,
      detail: {
        lockId: Number(lock!.id),
        visitNo: visit.visitNo,
        tagCode: tag.code,
        minutes: input.minutes,
        lockUntil: until?.toISOString() ?? null,
        deposit: deposit ? { amount: deposit.amount, method: deposit.method, kind: deposit.kind } : null,
        ...(input.keepAt ? { keepAt: input.keepAt } : {}),
      },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
    return visit.id;
  });
  return visitId;
}

/** 客人回来解锁（同时取消外出），返回来访编号 */
export async function awayUnlockVisit(deps: Deps, visitId: number, raw: unknown, ctx: OpContext): Promise<number> {
  const { clientKey: key } = parse(UnlockInput, raw);
  const requestHash = hashRequest({ op: 'tag_away_unlock', visitId });
  await runIdempotent(deps, { key, opType: 'tag_away_unlock', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
    assertOpen(visit);
    const released = await releaseLocked(tx, visit.id, 'return', ctx.actor.id, at);
    if (!released) throw conflict('NOT_AWAY_LOCKED', '这张牌没有锁着（可能已经解锁或结过账了），请刷新');
    await tx`UPDATE visits SET away_since = NULL, away_by = NULL WHERE id = ${visit.id}`;
    await saveKey(tx, key, 'tag_away_unlock', requestHash, visit.id, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'tag_away_unlocked',
      targetType: 'visit',
      targetId: visit.id,
      detail: { lockId: released.id, visitNo: visit.visitNo, kind: 'return' },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
    return visit.id;
  });
  return visitId;
}

/** 前台「返回」（异常处置）时一并解锁（调用方已锁来访）：不留下「已返回、牌却还锁着」的状态；返回解开的那把锁 */
export async function releaseAwayLockOnReturn(tx: Tx, visitId: number, staffId: number, at: Date): Promise<{ id: number } | null> {
  return releaseLocked(tx, visitId, 'return', staffId, at);
}

/** 解开这次来访锁着的那一把（调用方已锁来访）；没锁着返回 null */
async function releaseLocked(tx: Tx, visitId: number, kind: AwayLockReleaseKind, staffId: number | null, at: Date): Promise<{ id: number } | null> {
  const [l] = await tx<{ id: number }[]>`
    UPDATE visit_tag_locks SET released_at = ${at}, released_by = ${staffId}, release_kind = ${kind}
    WHERE visit_id = ${visitId} AND released_at IS NULL RETURNING id`;
  return l ? { id: Number(l.id) } : null;
}

/** 结账时解锁（结账的事务里、来访已锁）：结了账的客人不用再锁着 */
export async function releaseAwayLocksAtCheckout(tx: Tx, visitIds: number[], staffId: number, at: Date) {
  for (const id of visitIds) await releaseLocked(tx, id, 'checkout', staffId, at);
}

/**
 * 锁着的预售不能单独退（要退先解锁）；退押金在锁住来访以后调用。AW3 起一次外出可以收几笔（收款区几种方式合着收）：
 * 锁的那一刻在这次来访上记的「预付当前消费」都算这把锁的（tag_deposit_id 只记第一笔）
 */
export async function assertDepositNotLocking(tx: Tx, depositId: number, depositNo: string) {
  const [l] = await tx`
    SELECT 1 FROM tag_deposits d JOIN visit_tag_locks l ON l.visit_id = d.visit_id AND l.released_at IS NULL
    WHERE d.id = ${depositId} AND (l.tag_deposit_id = d.id OR (d.created_at = l.locked_at AND d.kind = 'current_bill_prepay'))`;
  if (l) throw conflict('DEPOSIT_LOCKING', `押金 ${depositNo} 是锁牌外出的预售，牌还锁着不能单独退；客人回来先解锁，结账时会一起抵扣`);
}

/**
 * 推给谁（收银台改版 CX34，选法待确认，PENDING_DECISIONS「开发时补的默认值」）：这家店在职、有「前台更正」（frontdesk.correct）
 * 或「授权打折」（auth.discount）权限的员工（店主不用挂店；没挂任何店的算全店），按岗位与个人微调算权限，与收银申请找审批人同一个写法
 */
export async function dutyManagers(tx: Tx): Promise<number[]> {
  return (await staffWhoCan(tx, ['frontdesk.correct', 'auth.discount'])).map((s) => s.id);
}

/** 这家店在职、有这几项权限里任一项的员工（按岗位与个人微调算），带岗位 */
export async function staffWhoCan(tx: Tx, want: readonly Permission[]): Promise<{ id: number; role: Role; position: PositionKey | null }[]> {
  const list = await tx<{ id: number; role: Role; duties: Duty[] | null; position: unknown; permissionAdjust: unknown }[]>`
    SELECT s.id, s.role, s.duties, s.position, s.permission_adjust FROM staff s
    WHERE s.active AND NOT s.system
      AND (s.role = 'owner' OR EXISTS (SELECT 1 FROM staff_stores ss WHERE ss.staff_id = s.id AND ss.store_id = ${currentStoreId()})
           OR NOT EXISTS (SELECT 1 FROM staff_stores ss WHERE ss.staff_id = s.id))
    ORDER BY s.id`;
  const overrides = await loadRoleOverrides(tx);
  return list
    .filter((s) => {
      const subject = { role: s.role, duties: s.duties ?? [], permissions: permissionsOf(staffSubject(s), overrides) };
      return want.some((p) => can(subject, p));
    })
    .map((s) => ({ id: Number(s.id), role: s.role, position: positionFrom(s.position) }));
}

/**
 * 每分钟（收银台改版 CX34，店主 2026-12-07「不自动解锁：变橙、通知值班经理」）：限时外出到点还锁着的，不解锁，
 * 通知值班经理一次（记下 due_notified_at，同一把锁只通知一次）；返回这一次通知了几把。
 * 以前（8.2.7）是到点自动解锁（release_kind = 'expired'），那些旧记录照旧留着。不限时的不碰
 */
export async function sweepAwayLocks(deps: Deps, now = new Date()): Promise<number> {
  let n = 0;
  await forEachStore(deps.sql, async () => {
    const due = await deps.sql<{ visitId: number }[]>`
      SELECT visit_id FROM visit_tag_locks
      WHERE store_id = ${currentStoreId()} AND released_at IS NULL AND due_notified_at IS NULL AND lock_until <= ${now}
      ORDER BY lock_until LIMIT 200`;
    // 一把锁通知不了（整笔回滚、下一分钟重来）不耽误后面的
    await eachIsolated(
      due,
      async (d) => {
        const done = await deps.sql.begin(async (tx) => {
          await setTxTimeouts(tx);
          const visit = (await lockVisits(tx, [Number(d.visitId)])).get(Number(d.visitId));
          if (!visit) return false;
          // 锁住来访以后再核对：等锁期间客人回来解了、结了账、别的进程已经通知过的不动
          const [l] = await tx<{ id: number; lockUntil: Date | null; amount: number | null; keepAt: string; dueNotifiedAt: Date | null }[]>`
          SELECT l.id, l.lock_until, pp.amount, l.keep_at, l.due_notified_at FROM visit_tag_locks l LEFT JOIN LATERAL (${lockPrepaysOf(tx)}) pp ON true
          WHERE l.visit_id = ${visit.id} AND l.released_at IS NULL FOR UPDATE OF l`;
          // 不限时外出（lock_until 空）不提醒（店主 2026-12-04 CQ2）
          if (!l || !l.lockUntil || l.dueNotifiedAt || new Date(l.lockUntil).getTime() > now.getTime()) return false;
          await tx`UPDATE visit_tag_locks SET due_notified_at = ${now} WHERE id = ${l.id}`;
          const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
          const until = new Date(l.lockUntil);
          const hm = clockIn(deps.config.timezone, until);
          await writeAudit(tx, {
            staffId: await systemAutoStaffId(tx),
            action: 'tag_away_due',
            targetType: 'visit',
            targetId: visit.id,
            detail: { lockId: Number(l.id), visitNo: visit.visitNo, tagCode: tag!.code, lockUntil: until.toISOString(), auto: true },
            businessDate: await businessDate(tx, deps, now),
          });
          await notify(tx, await dutyManagers(tx), {
            kind: 'system',
            title: `外出到点：手牌 ${tag!.code}`,
            body: `手牌 ${tag!.code} 限时外出锁到 ${hm}，已到点，客人还没回来（${l.amount ? `预付 ${formatYuan(Number(l.amount))}` : '没收预付'}${l.keepAt ? `，手牌放在${l.keepAt}` : ''}）。牌照旧锁着、不自动解锁，请前台跟进；客人回来在收银台解锁`,
            link: `/crm/cashier?v=${visit.id}`,
            ref: { type: 'visit_tag_lock', id: Number(l.id) },
          });
          return true;
        });
        if (done) n += 1;
      },
      (d) => `来访 ${d.visitId}`,
    );
  });
  return n;
}
