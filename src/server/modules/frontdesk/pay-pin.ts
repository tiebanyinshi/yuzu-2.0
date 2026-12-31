// 会员消费密码（收银台改版 ⑦，店主 2026-12-07 CX61、CX63、CX65；docs/CASHIER_REVAMP.md 第 13 节）。
//
//   · 6 位数字，库里只存 scrypt 摘要（auth/password 的 hashPassword，与登录密码同一套）；储值付款（结账的 wallet 收款、桌台结账）
//     与储值押金（收押金、锁牌外出收预售）都要输；没设密码的会员照旧不用输。
//   · 验密码在业务事务之前（scrypt 要几十毫秒，事务里不做长计算）：错了在自己的短事务里记一次（member_pin_failures，按营业日），
//     这一营业日满 5 次锁住、今天不能再用储值；对了记下「验过的是哪一版密码」（pay_pin_set_at）。
//     业务事务里锁住会员一行以后（钱包记账锁的那一把）再核对：这位会员设了密码，就要有验过的、而且密码在这之间没改过——
//     同一个操作编号重提时先查编号、返回原结果，不再要密码（页面保存的待确认记录里不存密码）。
//   · 请求摘要不含密码（同一笔原样重提，密码不同也是同一笔）。
//   · 前台设、改密码（CX63）：客人自己输两次；已有密码的要先输对旧密码（输错算一次错）；忘了的在小程序重置（CX64，小程序线做）。
//   · 会员管理页「取消密码」（CX65）：要改资料权限（member.write，与编辑会员同一项）、写原因、进日报（审计 member_pay_pin_cancel）；
//     取消后储值付款不用密码，直到重新设。设、改、取消都记一条 member_pin_events（只追加），会员管理页列出来。
//   · 改密码、取消密码时清掉这一营业日的错误次数（默认，待确认）。
//   · 亮会员码结账（店主 2026-12-30 LM1、LM8，docs/CASHIER_REVAMP.md 第 22 节）：后台打开「储值付款要当场凭证」以后，入账时先核销
//     这位会员的当场凭证（wallet-proof.ts），再核对消费密码——扫小程序会员码换的凭证免输密码，刷卡、经理授权的照上面的规矩输。
//     凭证编号与密码一样不进请求摘要（同一笔原样重提，换了一张凭证也是同一笔）。
// 加锁顺序（docs/LOCKING.md 前台）：设、改、取消先取操作编号锁（与「确认作废」串行）→ 会员一行（FOR NO KEY UPDATE）→ 写记录；结账、收押金在钱包锁住会员以后只读核对。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { businessDateOf } from '@shared/business-date';
import { PAY_PIN_MAX_FAILURES, PAY_PIN_RE, weakPayPin, type PayPinDetail, type PayPinEvent, type PayPinState } from '@shared/member-pin';
import { walletProofSkipsPin } from '@shared/wallet-proof';
import { hashPassword, verifyPassword } from '../../auth/password';
import { guard, guardAny } from '../../auth/guard';
import type { Db, Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import { ctxOf, type Actor, type Deps, type OpContext } from '../../lib/context';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { assertNotFenced, isFenced } from '../../lib/fences';
import { hashRequest } from '../../lib/idempotency';
import { setTxTimeouts } from '../../lib/tx';
import { idParam, parse } from '../../lib/validate';
import { erpOpAbandoned } from '../erp-ops';
import { loadSettings } from '../settings';
import { redeemWalletProof } from '../wallet-proof';
import { businessDate, findKey, type FrontdeskOp } from './common';

const PinField = z.string('请输 6 位消费密码').regex(PAY_PIN_RE, '消费密码是 6 位数字');

/** 储值付款带的密码（结账 wallet 收款、收押金）：可以不带（没设密码的会员、原样重提） */
export const PayPinField = PinField.optional();

/** 储值付款带的当场凭证编号（亮会员码结账 LM1）：后台没打开「储值付款要当场凭证」时不用带、带了也不看；不进请求摘要 */
export const WalletProofField = z.uuid('凭证编号不对，请客人重新亮会员码或刷卡').optional();

async function dateOf(db: Db, timezone: string, at: Date) {
  return businessDateOf(at, timezone, (await loadSettings(db)).businessDayStartHour);
}

/** 几位会员此刻的密码状态（按门店此刻的营业日数错误次数）；不存在的不返回 */
export async function payPinStatesOf(db: Db, timezone: string, memberIds: readonly number[], at = new Date()): Promise<Map<number, PayPinState>> {
  if (memberIds.length === 0) return new Map();
  const date = await dateOf(db, timezone, at);
  const rows = await db<{ id: number; name: string; setAt: string | null; failures: number | null }[]>`
    SELECT m.id, m.name, m.pay_pin_set_at AS set_at, f.failures
    FROM members m LEFT JOIN member_pin_failures f ON f.member_id = m.id AND f.business_date = ${date}
    WHERE m.id IN ${db([...new Set(memberIds)])}`;
  return new Map(
    rows.map((r) => {
      const failures = Number(r.failures ?? 0);
      const set = r.setAt !== null;
      return [
        Number(r.id),
        { memberId: Number(r.id), memberName: r.name, set, setAt: r.setAt, failures, remaining: Math.max(0, PAY_PIN_MAX_FAILURES - failures), locked: set && failures >= PAY_PIN_MAX_FAILURES },
      ];
    }),
  );
}

export async function payPinStateOf(db: Db, timezone: string, memberId: number): Promise<PayPinState> {
  const s = (await payPinStatesOf(db, timezone, [memberId])).get(memberId);
  if (!s) throw notFound('会员不存在');
  return s;
}

/** 会员管理页：状态与设、改、取消的记录（最近 50 条） */
export async function payPinDetail(db: Db, timezone: string, memberId: number): Promise<PayPinDetail> {
  const state = await payPinStateOf(db, timezone, memberId);
  const events = await db<PayPinEvent[]>`
    SELECT e.id, e.kind, e.created_at AS at, s.display_name AS staff_name, e.reason
    FROM member_pin_events e JOIN staff s ON s.id = e.staff_id
    WHERE e.member_id = ${memberId} ORDER BY e.id DESC LIMIT 50`;
  return { ...state, events: events.map((e) => ({ ...e, id: Number(e.id) })) };
}

const lockedError = (name: string) => unprocessable('PAY_PIN_LOCKED', `会员「${name}」今天消费密码已经错了 ${PAY_PIN_MAX_FAILURES} 次，今天不能再用储值；请换别的方式付，明天自动解开`);

/** 记一次输错（自己的短事务，业务失败也留着）；返回这一营业日一共错了几次 */
async function recordFailure(deps: Deps, memberId: number, at: Date): Promise<number> {
  const date = await businessDate(deps.sql, deps, at);
  const [row] = await deps.sql<{ failures: number }[]>`
    INSERT INTO member_pin_failures (member_id, business_date, failures, last_failed_at) VALUES (${memberId}, ${date}, 1, ${at})
    ON CONFLICT (member_id, business_date) DO UPDATE SET failures = member_pin_failures.failures + 1, last_failed_at = excluded.last_failed_at
    RETURNING failures`;
  return Number(row!.failures);
}

/**
 * 核对一次密码（事务外）：没设密码返回 null；锁着的拒绝；错了记一次并拒绝（写明还能错几次，满了说锁住）；
 * 对了返回验过的那一版（pay_pin_set_at），入账时再核对没被改过
 */
async function checkPin(deps: Deps, memberId: number, pin: string, at: Date): Promise<string | null> {
  const s = await payPinStateOf(deps.sql, deps.config.timezone, memberId);
  if (!s.set) return null;
  if (s.locked) throw lockedError(s.memberName);
  const [row] = await deps.sql<{ hash: string; setAt: string }[]>`SELECT pay_pin_hash AS hash, pay_pin_set_at AS set_at FROM members WHERE id = ${memberId}`;
  if (!row?.hash) return null;
  if (await verifyPassword(pin, row.hash)) return String(row.setAt);
  const failures = await recordFailure(deps, memberId, at);
  if (failures >= PAY_PIN_MAX_FAILURES) throw lockedError(s.memberName);
  throw unprocessable('PAY_PIN_WRONG', `消费密码不对，今天还能再试 ${PAY_PIN_MAX_FAILURES - failures} 次（错满 ${PAY_PIN_MAX_FAILURES} 次今天不能再用储值）`, {
    memberId,
    remaining: PAY_PIN_MAX_FAILURES - failures,
  });
}

/** 储值付款入账时要核对的：验过的密码（会员 → 那一版密码的设定时间）、带来的当场凭证（会员 → 凭证编号）、是哪一笔业务 */
export interface PinProofs {
  readonly pins: ReadonlyMap<number, string>;
  readonly walletProofs: ReadonlyMap<number, string>;
  readonly op: { key: string; opType: FrontdeskOp };
}
type PayAuthEntry = { memberId: number; pin?: string | undefined; proofId?: string | undefined };

/**
 * 储值付款之前（事务外）逐位核对带来的密码：带了就核对（错了记次数、拒绝），没带的先放过——
 * 同一个操作编号原样重提时页面不再存密码，入账事务查过编号以后才决定要不要（assertPinInTx）
 */
async function verifyPayPins(deps: Deps, entries: readonly PayAuthEntry[], at = new Date()): Promise<ReadonlyMap<number, string>> {
  const proofs = new Map<number, string>();
  for (const e of entries) {
    if (!e.pin) continue;
    const v = await checkPin(deps, e.memberId, e.pin, at);
    if (v !== null) proofs.set(e.memberId, v);
  }
  return proofs;
}

/**
 * 带操作编号的储值付款先核对密码（#332 之后验收报的 cashier-wallet-pin-rechecked-on-successful-replay）：
 * 同一编号已经入账的原样重提，先按编号查回——查到了就不再核对带来的密码，改过密码、今天锁住了也照样拿回第一次的结果，
 * 不记输错（runIdempotent 在事务里查回，不进 assertPinInTx）；编号属于另一笔或已作废的，照 findKey 原样拒绝。
 * 收银结账、桌台结账、收押金、锁牌外出收预售都走这里
 */
export async function verifyPayPinsForOp(deps: Deps, op: { key: string; opType: FrontdeskOp; requestHash: string }, entries: readonly PayAuthEntry[], at = new Date()): Promise<PinProofs> {
  // 当场凭证只记下编号，入账时锁住会员以后才核销（redeemWalletProof）
  const base = { walletProofs: new Map(entries.flatMap((e) => (e.proofId ? [[e.memberId, e.proofId] as const] : []))), op: { key: op.key, opType: op.opType } };
  if (!entries.some((e) => e.pin)) return { ...base, pins: new Map() };
  if ((await findKey(deps.sql, op.key, op.opType, op.requestHash)) !== null) return { ...base, pins: new Map() };
  return { ...base, pins: await verifyPayPins(deps, entries, at) };
}

/**
 * 业务事务里、钱包锁住会员一行以后核对：这位会员设了密码，就要有验过的、而且这之间没改过；
 * 没设的不用。锁住会员以后读，设 / 改 / 取消密码锁同一行，不会在这之间变
 */
export async function assertPinInTx(tx: Tx, memberId: number, proofs: PinProofs | undefined) {
  const [m] = await tx<{ name: string; setAt: string | null }[]>`SELECT name, pay_pin_set_at AS set_at FROM members WHERE id = ${memberId}`;
  if (!m || m.setAt === null) return;
  const seen = proofs?.pins.get(memberId);
  if (seen === undefined) throw unprocessable('PAY_PIN_REQUIRED', `会员「${m.name}」设了消费密码，用储值要请客人输 6 位消费密码`, { memberId });
  if (new Date(seen).getTime() !== new Date(m.setAt).getTime()) throw conflict('PAY_PIN_CHANGED', `会员「${m.name}」的消费密码刚刚改过，请客人重新输`, { memberId });
}

/**
 * 业务事务里、钱包锁住会员一行以后，储值付款的两道核对（结账、桌台结账、收预付、锁牌外出、团员离场都走这里）：
 * 先核销这位会员的当场凭证（后台「储值付款要当场凭证」关着时不核对）；扫小程序会员码换的凭证免消费密码（LM1），
 * 别的照旧核对消费密码（LM8）。history：演示数据补的历史结账单（只由 seed 经 checkout 的 options.history 传，接口不传），
 * 客人不在场，不核对当场凭证（LM19），消费密码照旧
 */
export async function assertWalletPayInTx(
  tx: Tx,
  deps: Deps,
  a: { memberId: number; amount: number; proofs: PinProofs | undefined; actor: Actor; at: Date; ip?: string | undefined; history?: boolean | undefined },
) {
  if (a.history) return assertPinInTx(tx, a.memberId, a.proofs);
  const via = await redeemWalletProof(tx, deps, {
    memberId: a.memberId,
    proofId: a.proofs?.walletProofs.get(a.memberId),
    actor: a.actor,
    // 没带凭证时 proofs 可能整个没有：开关开着会在核销里拒绝，用不到这两项
    op: a.proofs?.op.opType ?? 'checkout',
    ref: a.proofs?.op.key ?? '',
    amount: a.amount,
    at: a.at,
    ip: a.ip,
  });
  if (via !== null && walletProofSkipsPin(via)) return;
  await assertPinInTx(tx, a.memberId, a.proofs);
}

// ───────────────────────── 设、改、取消 ─────────────────────────

const SetPinInput = z
  .object({
    clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
    pin: PinField,
    pinAgain: PinField,
    /** 已经有密码的，改要先输对旧密码（CX63） */
    oldPin: PinField.optional(),
  })
  .refine((v) => v.pin === v.pinAgain, { message: '两次输的消费密码不一样，请客人重新输', path: ['pinAgain'] });

const CancelPinInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  reason: z.string('请写取消的原因').trim().min(2, '请写取消的原因（至少 2 个字）').max(100, '原因最多 100 个字'),
});

/** 同一个操作编号已经办过：返回此刻的状态；编号用在了别的请求上拒绝 */
type PinOp = 'member_pay_pin' | 'member_pay_pin_cancel';

/**
 * 同一编号已经办过（原样重提）：返回 true，调用方返回此刻的状态。没办过、但页面在「结果待确认」时确认作废了这个编号：
 * 拒绝（OP_ABANDONED），作废以后原请求即使才到也不再生效（Codex #334 第 1 轮：编号与原请求存在本机，查回、重提、作废走 ERP 那一套）
 */
async function replayed(db: Db, key: string, requestHash: string, op: PinOp): Promise<boolean> {
  const [e] = await db<{ requestHash: string }[]>`SELECT request_hash FROM member_pin_events WHERE client_key = ${key}`;
  if (!e) {
    if (await isFenced(db, key, [op])) throw erpOpAbandoned();
    return false;
  }
  if (e.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已用于另一笔，请刷新页面后重新办理');
  return true;
}

/** 事务里、锁会员之前：与「确认作废」串行（同一把编号锁），作废了的整笔拒绝；锁住编号以后再查一次重提（两个同编号的请求同时到） */
async function claimPinKey(tx: Tx, key: string, requestHash: string, op: PinOp): Promise<boolean> {
  await assertNotFenced(tx, key, op, erpOpAbandoned);
  return replayed(tx, key, requestHash, op);
}

/** 前台设、改消费密码（CX63）：客人自己输两次；已有密码的先输对旧密码 */
export async function setPayPin(deps: Deps, memberId: number, raw: unknown, ctx: OpContext): Promise<PayPinState> {
  const input = parse(SetPinInput, raw);
  const weak = weakPayPin(input.pin);
  if (weak) throw unprocessable('PAY_PIN_WEAK', weak, { field: 'pin' });
  // 摘要不含密码：同一笔重提，返回此刻的状态
  const requestHash = hashRequest({ op: 'pay_pin_set', memberId });
  if (await replayed(deps.sql, input.clientKey, requestHash, 'member_pay_pin')) return payPinStateOf(deps.sql, deps.config.timezone, memberId);
  const at = ctx.at ?? new Date();
  const before = await payPinStateOf(deps.sql, deps.config.timezone, memberId);
  // 改密码：旧密码要对（输错照样记次数；今天锁着的不能改，去小程序重置）
  if (before.set) {
    if (!input.oldPin) throw unprocessable('PAY_PIN_OLD_REQUIRED', `会员「${before.memberName}」已经设过消费密码，改要先输旧密码；忘了请客人在小程序里重置`, { field: 'oldPin' });
    await checkPin(deps, memberId, input.oldPin, at);
  }
  const hash = await hashPassword(input.pin);
  const date = await businessDate(deps.sql, deps, at);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    if (await claimPinKey(tx, input.clientKey, requestHash, 'member_pay_pin')) return;
    const [m] = await tx<{ name: string; status: string; mergedIntoId: number | null; setAt: string | null }[]>`
      SELECT name, status, merged_into_id, pay_pin_set_at AS set_at FROM members WHERE id = ${memberId} FOR NO KEY UPDATE`;
    if (!m) throw notFound('会员不存在');
    if (m.mergedIntoId !== null) throw unprocessable('MEMBER_MERGED', `会员「${m.name}」已合并到别的会员，请给合并后的那位设`);
    if (m.status !== 'active') throw unprocessable('MEMBER_FROZEN', `会员「${m.name}」已停用，不能设消费密码`);
    // 核对旧密码到这里之间别人改过、取消过：重新来
    if ((m.setAt === null) !== !before.set || (m.setAt !== null && new Date(m.setAt).getTime() !== new Date(before.setAt!).getTime())) {
      throw conflict('PAY_PIN_CHANGED', `会员「${m.name}」的消费密码刚刚有变化，请刷新后重新设`);
    }
    await tx`UPDATE members SET pay_pin_hash = ${hash}, pay_pin_set_at = ${at} WHERE id = ${memberId}`;
    await tx`DELETE FROM member_pin_failures WHERE member_id = ${memberId} AND business_date = ${date}`;
    const kind = before.set ? 'change' : 'set';
    await tx`
      INSERT INTO member_pin_events (member_id, kind, staff_id, reason, client_key, request_hash, business_date, created_at)
      VALUES (${memberId}, ${kind}, ${ctx.actor.id}, '', ${input.clientKey}, ${requestHash}, ${date}, ${at})`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: before.set ? 'member_pay_pin_change' : 'member_pay_pin_set',
      targetType: 'member',
      targetId: memberId,
      detail: { memberName: m.name },
      ip: ctx.ip,
      businessDate: date,
    });
  });
  return payPinStateOf(deps.sql, deps.config.timezone, memberId);
}

/** 会员管理页取消密码（CX65）：要改资料权限（路由上管）、写原因、进日报 */
export async function cancelPayPin(deps: Deps, memberId: number, raw: unknown, ctx: OpContext): Promise<PayPinDetail> {
  const input = parse(CancelPinInput, raw);
  const requestHash = hashRequest({ op: 'pay_pin_cancel', memberId, reason: input.reason });
  if (await replayed(deps.sql, input.clientKey, requestHash, 'member_pay_pin_cancel')) return payPinDetail(deps.sql, deps.config.timezone, memberId);
  const at = ctx.at ?? new Date();
  const date = await businessDate(deps.sql, deps, at);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    if (await claimPinKey(tx, input.clientKey, requestHash, 'member_pay_pin_cancel')) return;
    const [m] = await tx<{ name: string; memberNo: string; setAt: string | null }[]>`
      SELECT name, member_no, pay_pin_set_at AS set_at FROM members WHERE id = ${memberId} FOR NO KEY UPDATE`;
    if (!m) throw notFound('会员不存在');
    if (m.setAt === null) throw conflict('PAY_PIN_NOT_SET', `会员「${m.name}」没有设消费密码，不用取消`);
    await tx`UPDATE members SET pay_pin_hash = NULL, pay_pin_set_at = NULL WHERE id = ${memberId}`;
    await tx`DELETE FROM member_pin_failures WHERE member_id = ${memberId} AND business_date = ${date}`;
    await tx`
      INSERT INTO member_pin_events (member_id, kind, staff_id, reason, client_key, request_hash, business_date, created_at)
      VALUES (${memberId}, 'cancel', ${ctx.actor.id}, ${input.reason}, ${input.clientKey}, ${requestHash}, ${date}, ${at})`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'member_pay_pin_cancel',
      targetType: 'member',
      targetId: memberId,
      detail: { memberName: m.name, memberNo: m.memberNo, reason: input.reason },
      ip: ctx.ip,
      businessDate: date,
    });
  });
  return payPinDetail(deps.sql, deps.config.timezone, memberId);
}

export function registerPayPinRoutes(app: FastifyInstance, deps: Deps) {
  // 前台：收银台、发卡台问密码之前先看这位设没设、今天锁没锁；客人在前台设、改密码
  const desk = guardAny('frontdesk.operate', 'frontdesk.checkout');
  app.get('/api/frontdesk/members/:id/pay-pin', { preHandler: desk }, async (req) => payPinStateOf(deps.sql, deps.config.timezone, parse(idParam, req.params).id));
  app.post('/api/frontdesk/members/:id/pay-pin', { preHandler: desk }, async (req) => setPayPin(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  // 会员管理页：看状态与记录（看会员的权限），取消（改资料的权限，与编辑会员同一项）
  app.get('/api/members/:id/pay-pin', { preHandler: guard('member.read') }, async (req) => payPinDetail(deps.sql, deps.config.timezone, parse(idParam, req.params).id));
  app.post('/api/members/:id/pay-pin/cancel', { preHandler: guard('member.write') }, async (req) => cancelPayPin(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
}

/** 请求摘要、审计里不带密码与当场凭证编号：收款里储值那几笔去掉 pin、proofId（没带的原样，摘要与升级前一样） */
export function withoutPins<T extends object>(payments: readonly T[]): T[] {
  return payments.map((p) => ('pin' in p || 'proofId' in p ? (Object.fromEntries(Object.entries(p).filter(([k]) => k !== 'pin' && k !== 'proofId')) as T) : p));
}

/** 收款里储值那几笔带的密码（结账、桌台结账）；团员离场时已经扣过、转过来的（带押金编号，CX103）不用密码 */
export const walletPinsOf = (payments: readonly { method: string; memberId?: number; pin?: string; proofId?: string; depositNo?: string }[]) =>
  payments.flatMap((p) => (p.method === 'wallet' && p.memberId !== undefined && !p.depositNo ? [{ memberId: p.memberId, pin: p.pin, proofId: p.proofId }] : []));
