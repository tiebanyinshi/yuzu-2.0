// 储值付款的当场凭证（亮会员码结账，店主 2026-12-30 LM1–LM14；docs/CASHIER_REVAMP.md 第 22 节）。
//
// 后台「储值付款要当场凭证」（frontdesk_rules.walletProofRequired，默认开——店主 2026-12-30）开着时，用储值付款先换一张一次性的凭证，
// 入账时服务端核销；不带凭证不扣。关着时不核对，一切照旧（带来的凭证也不看）。
//   · 换凭证（POST /api/frontdesk/wallet-proofs）：扫客人小程序的会员码（mp_code，会员码的签名、时间窗、绑定由小程序线的
//     resolveMemberCode 核对）、刷实体会员卡（card，在用的卡），或值班经理核对手机后 4 位当场授权（grant，用途 wallet_pay）。
//     凭证认会员、签发的收银员与门店，WALLET_PROOF_TTL_MINUTES 分钟内有效。
//   · 一码一付（LM6）：同一个会员码只换一张凭证——同一位收银员再扫，那张还没用、没过期的原样拿回（上一笔被拒、重新收时不用等码换新）；
//     已经付过一笔的、别的收银员扫过的拒绝，请客人等码换新（不到一分钟）。挂会员（CX60）扫的码不算用过。
//     带了要扣的会员而码不是这一位的，拒绝，这个码也不算用过。
//   · 页面再收之前先问一句（GET /api/frontdesk/wallet-proofs/state）：开关开没开、手里这张还能不能用（没用过、没过期、是自己换的）。
//   · 凭证编号由页面生成，兼作操作编号：同一个编号、同样的内容重提拿回同一张（按编号查回排最前，不再核对会员码过没过期）；
//     同一个编号换了内容、或别人的编号，拒绝。
//   · 核销（redeemWalletProof）：业务事务里、钱包锁住会员一行以后，锁住凭证一行再核对——是这位会员、这位收银员、这家店的，
//     没用过、没过期；刷卡的再看一次这张卡还在用。同一笔业务里同一位会员的几笔共用一张（金额累加）。业务回滚时核销一起回滚，
//     凭证在有效期内还能再用。凭经理授权的凭证扣款时记一条审计（wallet_pay_grant），进日报「经理授权储值付款」（LM13）。
//   · 消费密码（LM1、LM8）：扫会员码换的凭证免输；刷卡、经理授权的，会员设了密码照旧要输（核对在 frontdesk/pay-pin.ts）。
// 加锁顺序（docs/LOCKING.md 前台）：换凭证——这位会员的咨询锁 → （授权一行）→ 写凭证；核销——会员一行（钱包的锁）→ 凭证一行。
// 两边没有反着拿的：换凭证不锁会员一行、不锁已有的凭证。

import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { businessDateOf } from '@shared/business-date';
import { DEFAULT_FRONTDESK_RULES, type FrontdeskRules } from '@shared/frontdesk';
import { PHONE_LAST4_RE } from '@shared/member-pin';
import { formatYuan } from '@shared/money';
import { MP_CODE } from '@shared/mp';
import { WALLET_PROOF_TTL_MINUTES, WALLET_PROOF_VIA_LABELS, walletProofSkipsPin, type WalletProof, type WalletProofState, type WalletProofVia } from '@shared/wallet-proof';
import { consumeWalletPayGrant } from '../auth/grants';
import { guardAny } from '../auth/guard';
import type { Db, Tx } from '../db';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { AppError, conflict, notFound, unprocessable } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { currentStoreId } from '../lib/store-context';
import { settingRow } from '../lib/store-settings';
import { setTxTimeouts } from '../lib/tx';
import { parse } from '../lib/validate';
import { CardNo } from './member-card-deposits';
import { activeCardMemberId } from './members';
import { resolveMemberCode } from './mp/member';
import { loadSettings } from './settings';

/** 后台「储值付款要当场凭证」开没开（按店；改了以后下一笔立即按新的来） */
export async function walletProofRequired(db: Db): Promise<boolean> {
  return (await settingRow<Partial<FrontdeskRules>>(db, 'frontdesk_rules'))?.value?.walletProofRequired ?? DEFAULT_FRONTDESK_RULES.walletProofRequired;
}

const ProofId = z.uuid('缺少有效的凭证编号，请刷新页面后重试');
const MemberId = z.number('请说明哪位会员').int().positive('请说明哪位会员');

/** 换凭证的请求（WalletProofRequest）：扫码、刷卡可以带上要扣的那位会员（码、卡不是这一位的拒绝） */
export const WalletProofInput = z.discriminatedUnion(
  'via',
  [
    z.object({
      id: ProofId,
      via: z.literal('mp_code'),
      code: z
        .string('请扫小程序会员码')
        .transform((v) => v.replace(/[\s-]/g, ''))
        .refine((v) => MP_CODE.test(v), '这不是小程序的会员码'),
      memberId: MemberId.optional(),
    }),
    z.object({ id: ProofId, via: z.literal('card'), cardNo: CardNo, memberId: MemberId.optional() }),
    z.object({
      id: ProofId,
      via: z.literal('grant'),
      memberId: MemberId,
      grantId: z.uuid('授权编号不对，请重新授权'),
      phoneLast4: z.string('请核对手机后 4 位').regex(PHONE_LAST4_RE, '手机后 4 位是 4 位数字'),
    }),
  ],
  '用储值付款要扫小程序会员码或刷会员卡；都没带的请值班经理授权',
);
type ProofInput = z.output<typeof WalletProofInput>;

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

interface ProofRow {
  id: string;
  storeId: number;
  memberId: number;
  memberName: string;
  via: WalletProofVia;
  staffId: number;
  requestHash: string;
  expiresAt: string;
  pinSet: boolean;
  /** 没用过、没过期 */
  usable: boolean;
}

async function proofById(db: Db, id: string): Promise<ProofRow | undefined> {
  const [row] = await db<ProofRow[]>`
    SELECT p.id, p.store_id, p.member_id, m.name AS member_name, p.via, p.staff_id, p.request_hash, p.expires_at, m.pay_pin_set_at IS NOT NULL AS pin_set,
           (p.used_at IS NULL AND p.expires_at > now()) AS usable
    FROM wallet_pay_proofs p JOIN members m ON m.id = p.member_id WHERE p.id = ${id}`;
  return row;
}

const view = (p: ProofRow): WalletProof => ({
  id: p.id,
  memberId: Number(p.memberId),
  memberName: p.memberName,
  via: p.via,
  expiresAt: p.expiresAt,
  pinRequired: p.pinSet && !walletProofSkipsPin(p.via),
});

/** 同一个编号已经换过：同样的内容、同一位收银员拿回原来那张；别的一律拒绝 */
function replayOf(p: ProofRow | undefined, requestHash: string, actor: Actor): WalletProof | null {
  if (!p) return null;
  if (p.requestHash !== requestHash || Number(p.staffId) !== actor.id || Number(p.storeId) !== currentStoreId()) {
    throw conflict('IDEMPOTENCY_CONFLICT', '这个凭证编号已经用在另一次扫码上，请重新扫码');
  }
  return view(p);
}

/** 扫码、刷卡先认出是哪位会员（事务外：会员码核验是只读的签名校验） */
async function memberOf(deps: Deps, input: ProofInput, at: number): Promise<number> {
  if (input.via === 'mp_code') {
    try {
      return (await resolveMemberCode(deps, input.code, at)).memberId;
    } catch (e) {
      // 门店系统没配会员码（小程序线回 503）：这里什么都没写，改成明确的拒绝，页面才不会当成「结果不明」
      if (e instanceof AppError && e.code === 'MP_CODE_UNAVAILABLE') {
        throw unprocessable('MP_CODE_UNAVAILABLE', '门店系统还没有配小程序会员码，扫不了；请客人刷会员卡，都没带的请值班经理授权');
      }
      throw e;
    }
  }
  if (input.via === 'card') {
    const id = await activeCardMemberId(deps.sql, input.cardNo);
    if (id === null) throw notFound(`卡号 ${input.cardNo} 不是在用的会员卡（挂失、退了的卡不能用）；请客人亮小程序会员码，都没带的请值班经理授权`);
    return id;
  }
  return input.memberId;
}

/** 换一张储值付款的当场凭证 */
export async function issueWalletProof(deps: Deps, raw: unknown, ctx: OpContext): Promise<WalletProof> {
  const input = parse(WalletProofInput, raw);
  const expected = input.memberId ?? null;
  // 摘要不含会员码原文（只留它的摘要）；授权的手机后 4 位是客人报的，进摘要
  const requestHash = hashRequest({
    op: 'wallet_proof',
    via: input.via,
    memberId: expected,
    ...(input.via === 'mp_code' ? { code: sha256(input.code) } : input.via === 'card' ? { cardNo: input.cardNo } : { grantId: input.grantId, phoneLast4: input.phoneLast4 }),
  });
  // 按编号查回排最前：换过的原样拿回，不再核对会员码过没过期、授权用没用过
  const before = replayOf(await proofById(deps.sql, input.id), requestHash, ctx.actor);
  if (before) return before;
  const at = ctx.at ?? new Date();
  const memberId = await memberOf(deps, input, at.getTime());
  const made = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    // 同一位会员的换凭证串行：一码一付的核对与写入之间不会插进另一次
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${'wallet_pay_proof:' + memberId}, 0))`;
    const again = replayOf(await proofById(tx, input.id), requestHash, ctx.actor);
    if (again) return again;
    const [m] = await tx<{ name: string; status: string; mergedIntoId: number | null; phone: string | null }[]>`
      SELECT name, status, merged_into_id, phone FROM members WHERE id = ${memberId}`;
    if (!m) throw notFound('会员不存在，请重新查找');
    if (m.mergedIntoId !== null) throw unprocessable('MEMBER_MERGED', `会员「${m.name}」已合并到别的会员，请按合并后的那位付`);
    if (m.status !== 'active') throw unprocessable('MEMBER_FROZEN', `会员「${m.name}」已停用，不能用储值付款`);
    if (expected !== null && expected !== memberId) {
      const [want] = await tx<{ name: string }[]>`SELECT name FROM members WHERE id = ${expected}`;
      throw unprocessable(
        'WALLET_PROOF_OTHER_MEMBER',
        `${input.via === 'card' ? '这张卡' : '这个会员码'}是「${m.name}」的，不是要扣的「${want?.name ?? ''}」；请要扣储值的那位客人${input.via === 'card' ? '刷卡' : '亮码'}`,
        { memberId: expected },
      );
    }
    let codeHash: string | null = null;
    let cardNo: string | null = null;
    let approval: { grantId: string; approverId: number; approverName: string } | null = null;
    if (input.via === 'mp_code') {
      codeHash = sha256(input.code);
      // 一码一付（LM6）：会员码最多认两分钟，往回看 10 分钟足够。同一位收银员再扫、那张还能用的原样拿回；别的拒绝
      const [prior] = await tx<{ id: string }[]>`
        SELECT id FROM wallet_pay_proofs WHERE code_hash = ${codeHash} AND created_at > now() - interval '10 minutes' ORDER BY created_at DESC LIMIT 1`;
      if (prior) {
        const p = (await proofById(tx, prior.id))!;
        if (p.usable && Number(p.staffId) === ctx.actor.id && Number(p.storeId) === currentStoreId()) return view(p);
        throw conflict('MP_CODE_USED', '这个会员码已经扫过了（一个码只能付一笔）；请客人等会员码换新（不到一分钟）再扫', { memberId });
      }
    } else if (input.via === 'card') {
      cardNo = input.cardNo;
      // 认出会员到这里之间卡挂失、换下了的不认
      if ((await activeCardMemberId(tx, cardNo)) !== memberId) throw conflict('CARD_CHANGED', `卡号 ${cardNo} 刚刚挂失或换下了，请重新刷卡`);
    } else {
      // 经理授权（LM2、LM7）：客人报的手机后 4 位要对得上，授权必须是这位会员、给这位收银员的
      const last4 = (m.phone ?? '').replace(/\D/g, '').slice(-4);
      if (last4.length !== 4 || last4 !== input.phoneLast4) {
        throw unprocessable('PHONE_LAST4_MISMATCH', `手机后 4 位对不上「${m.name}」留的号码，不能用储值付款；请再核对客人身份`, { memberId });
      }
      const g = await consumeWalletPayGrant(tx, { grantId: input.grantId, actor: ctx.actor, memberId, usedRef: `wallet_pay_proof:${input.id}` });
      if (g.scope.phoneLast4 !== last4) throw conflict('GRANT_SCOPE', '会员的手机号在授权之后改过，请重新授权');
      approval = { grantId: input.grantId, approverId: g.approverId, approverName: g.approverName };
    }
    await tx`
      INSERT INTO wallet_pay_proofs (id, member_id, via, staff_id, request_hash, code_hash, card_no, grant_id, approver_id, expires_at)
      VALUES (${input.id}, ${memberId}, ${input.via}, ${ctx.actor.id}, ${requestHash}, ${codeHash}, ${cardNo}, ${approval?.grantId ?? null}, ${approval?.approverId ?? null},
              now() + make_interval(mins => ${WALLET_PROOF_TTL_MINUTES}))`;
    const settings = await loadSettings(tx);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'wallet_pay_proof',
      targetType: 'member',
      targetId: memberId,
      detail: {
        proofId: input.id,
        memberName: m.name,
        via: input.via,
        viaText: WALLET_PROOF_VIA_LABELS[input.via],
        ...(cardNo ? { cardTail: cardNo.slice(-4) } : {}),
        ...(approval && input.via === 'grant' ? { approverId: approval.approverId, approverName: approval.approverName, phoneLast4: input.phoneLast4 } : {}),
      },
      ip: ctx.ip,
      businessDate: businessDateOf(at, deps.config.timezone, settings.businessDayStartHour),
    });
    return view((await proofById(tx, input.id))!);
  });
  return made;
}

/** 这张凭证用在哪种业务上（wallet_pay_proofs.used_op 记的是业务的操作类型；审计、日报里的说法） */
const WALLET_PROOF_OPS: Record<string, string> = {
  checkout: '结账',
  table_checkout: '桌台结账',
  tag_deposit: '收预付',
  tag_away_lock: '锁牌外出',
  team_leave: '团员离场',
  consume: '会员消费',
};

export interface WalletProofUse {
  memberId: number;
  /** 这位会员这次带来的凭证（没带是 undefined） */
  proofId: string | undefined;
  actor: Actor;
  /** 这笔业务的操作类型（checkout、table_checkout、tag_deposit、tag_away_lock、team_leave、consume） */
  op: string;
  /** 这笔业务的操作编号 */
  ref: string;
  /** 这一笔扣多少储值（分） */
  amount: number;
  at: Date;
  ip?: string | undefined;
}

const again = (memberId: number) => ({ memberId });

/**
 * 业务事务里、钱包锁住会员一行以后核销这位会员的当场凭证。开关关着：不核对，返回 null（带来的凭证也不看）。
 * 开着：没带的、不是这位会员 / 这位收银员 / 这家店的、用过的、过期的一律拒绝（details.memberId 告诉页面该请哪位重新亮码）；
 * 通过的记上用在哪一笔、扣了多少，返回是怎么证明的（扫会员码的之后免消费密码）
 */
export async function redeemWalletProof(tx: Tx, deps: Deps, use: WalletProofUse): Promise<WalletProofVia | null> {
  if (!(await walletProofRequired(tx))) return null;
  const [m] = await tx<{ name: string }[]>`SELECT name FROM members WHERE id = ${use.memberId}`;
  const name = m?.name ?? '';
  if (!use.proofId) {
    throw unprocessable('WALLET_PROOF_REQUIRED', `用会员「${name}」的储值付款，要客人当场亮小程序会员码或刷会员卡；都没带的请值班经理授权`, again(use.memberId));
  }
  const [p] = await tx<
    {
      storeId: number;
      memberId: number;
      via: WalletProofVia;
      staffId: number;
      cardNo: string | null;
      approverId: number | null;
      approverName: string | null;
      expired: boolean;
      usedAt: string | null;
      usedOp: string | null;
      usedRef: string | null;
    }[]
  >`
    SELECT p.store_id, p.member_id, p.via, p.staff_id, p.card_no, p.approver_id, s.display_name AS approver_name,
           p.expires_at <= now() AS expired, p.used_at, p.used_op, p.used_ref
    FROM wallet_pay_proofs p LEFT JOIN staff s ON s.id = p.approver_id
    WHERE p.id = ${use.proofId} FOR UPDATE OF p`;
  if (!p || Number(p.storeId) !== currentStoreId() || Number(p.memberId) !== use.memberId) {
    throw unprocessable('WALLET_PROOF_INVALID', `找不到会员「${name}」这次的当场凭证，请客人重新亮会员码或刷卡`, again(use.memberId));
  }
  if (Number(p.staffId) !== use.actor.id) {
    throw unprocessable('WALLET_PROOF_INVALID', `会员「${name}」的会员码（卡）是别的收银员扫的，请在你这里重新扫`, again(use.memberId));
  }
  if (p.usedAt !== null) {
    // 同一笔业务里同一位会员的另一笔（几张手牌各扣一笔）：共用这一张，金额累加
    if (p.usedOp === use.op && p.usedRef === use.ref) {
      await tx`UPDATE wallet_pay_proofs SET used_amount = used_amount + ${use.amount} WHERE id = ${use.proofId}`;
      if (p.via === 'grant') await auditGrantUse(tx, deps, use, name, p);
      return p.via;
    }
    throw unprocessable('WALLET_PROOF_USED', `会员「${name}」这次亮的码（刷的卡）已经付过一笔了，一次只能付一笔；请客人重新亮会员码或刷卡`, again(use.memberId));
  }
  if (p.expired) {
    throw unprocessable('WALLET_PROOF_EXPIRED', `会员「${name}」亮码（刷卡）已经超过 ${WALLET_PROOF_TTL_MINUTES} 分钟，请客人重新亮会员码或刷卡`, again(use.memberId));
  }
  if (p.via === 'card' && (await activeCardMemberId(tx, p.cardNo!)) !== use.memberId) {
    throw unprocessable('WALLET_PROOF_INVALID', `卡号 ${p.cardNo} 刚刚挂失或换下了，请客人重新亮会员码或刷卡`, again(use.memberId));
  }
  await tx`UPDATE wallet_pay_proofs SET used_at = now(), used_op = ${use.op}, used_ref = ${use.ref}, used_amount = ${use.amount} WHERE id = ${use.proofId}`;
  if (p.via === 'grant') await auditGrantUse(tx, deps, use, name, p);
  return p.via;
}

/** 凭经理授权的凭证扣了储值：记一条审计，日报「经理授权储值付款」按它列（LM13） */
async function auditGrantUse(tx: Tx, deps: Deps, use: WalletProofUse, memberName: string, p: { approverId: number | null; approverName: string | null }) {
  const settings = await loadSettings(tx);
  await writeAudit(tx, {
    staffId: use.actor.id,
    action: 'wallet_pay_grant',
    targetType: 'member',
    targetId: use.memberId,
    detail: {
      proofId: use.proofId,
      memberName,
      amount: use.amount,
      amountText: formatYuan(use.amount),
      op: use.op,
      opText: WALLET_PROOF_OPS[use.op] ?? use.op,
      ref: use.ref,
      approverId: p.approverId,
      approverName: p.approverName ?? '',
    },
    ip: use.ip,
    businessDate: businessDateOf(use.at, deps.config.timezone, settings.businessDayStartHour),
  });
}

const StateQuery = z.object({
  memberId: z.coerce.number('请说明哪位会员').int('请说明哪位会员').positive('请说明哪位会员'),
  proofId: z.uuid('凭证编号不对').optional(),
});

/** 页面用储值收款之前问一句：要不要当场凭证；手里那张（上一笔被拒时留下的）还能不能接着用。只读 */
export async function walletProofState(deps: Deps, raw: unknown, ctx: OpContext): Promise<WalletProofState> {
  const q = parse(StateQuery, raw);
  const [m] = await deps.sql<{ name: string }[]>`SELECT name FROM members WHERE id = ${q.memberId}`;
  if (!m) throw notFound('会员不存在，请重新查找');
  const required = await walletProofRequired(deps.sql);
  const p = required && q.proofId ? await proofById(deps.sql, q.proofId) : undefined;
  const mine = p && p.usable && Number(p.memberId) === q.memberId && Number(p.staffId) === ctx.actor.id && Number(p.storeId) === currentStoreId();
  return { required, memberId: q.memberId, memberName: m.name, proof: mine ? view(p) : null };
}

export function registerWalletProofRoutes(app: FastifyInstance, deps: Deps) {
  // 能收储值的人：收银结账、前台收预付、会员工作台消费
  const desk = guardAny('frontdesk.operate', 'frontdesk.checkout', 'consume.create');
  app.get('/api/frontdesk/wallet-proofs/state', { preHandler: desk }, async (req): Promise<WalletProofState> => walletProofState(deps, req.query, ctxOf(req)));
  app.post('/api/frontdesk/wallet-proofs', { preHandler: desk }, async (req): Promise<WalletProof> => issueWalletProof(deps, req.body, ctxOf(req)));
}
