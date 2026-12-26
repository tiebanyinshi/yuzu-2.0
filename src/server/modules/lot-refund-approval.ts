// 退储值审批（店主 2026-12-24、12-25；docs/WALLET_LOTS.md 第 6 节；CZT7、CZT8、CZT17）。
//
//   · 同一位会员近 30 天累计（按营业日、含这一次）没超过界限、能原路退、没有没红冲的发票：照旧当场授权（approvalNeeds 返回空）；
//   · 其余走申请单：收银员提交 → 财务核对 → 店主批准 → 办理。三步不能是同一个人，这里核对，表上的约束再兜一层；
//   · 提交时锁住要退的批（holdLots），驳回、撤回、办完解开。退多少按提交时的退款设置算，批准以后不变；
//   · 不能原路退的批准以后是「待打款」：财务从公司账户转账，填银行流水号、传凭证图片，这时才出退储值单；
//   · 每日核对：当场授权退的，财务第二天逐张核对，有出入写备注；自己办的、自己授权的不能自己核对。
// 加锁顺序：操作编号的咨询锁（与「确认作废」串行）→ 经办人或所选钱箱的班次（共享锁，照原路退的办理才有）→ 会员一行（FOR UPDATE）
//   → 申请单一行 → 储值批次、赠金批次（id 升序，在 wallet-lots、lot-refunds 里）→ 附件行。每日核对只锁那张退储值单一行。
//   累计退了多少在会员锁里算：两笔同时来，后一笔看得到前一笔。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { businessDateOf } from '@shared/business-date';
import { PAYMENT_METHOD_LABELS, PAYMENT_METHODS, type PaymentMethod } from '@shared/labels';
import type { LotRefundPlan } from '@shared/lot-refunds';
import { REFUND_ROUTES, REFUND_SOURCES } from '@shared/member-refunds';
import { formatYuan } from '@shared/money';
import { can } from '@shared/permissions';
import {
  daysSince,
  maskAccount,
  OPEN_REFUND_REQUEST_STATUSES,
  overApprovalLimit,
  refundWindowStart,
  samePerson,
  type ApprovalNeed,
  type RefundCheckList,
  type RefundCheckRow,
  type RefundRequestAction,
  type RefundRequestEventKind,
  type RefundRequestList,
  type RefundRequestPlan,
  type RefundRequestRoute,
  type RefundRequestStatus,
  type RefundRequestView,
} from '@shared/refund-requests';
import { guard, guardAny } from '../auth/guard';
import { isUniqueViolation, type Db, type Fragment, type Tx } from '../db';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { auditOp } from '../lib/op-audit';
import { claimOp, saveErpOp } from '../lib/op-keys';
import { countCheck } from '../lib/self-check';
import { currentStoreId } from '../lib/store-context';
import { nextDocNo, withTx } from '../lib/tx';
import { dateSchema, idParam, parse, positiveCents } from '../lib/validate';
import { expireDueLots } from './bonus';
import { holdersOf } from './frontdesk/index';
import { createLotRefundTx, planLotRefund, refundPolicyOf } from './lot-refunds';
import { onlineRouteAvailable } from './member-refunds';
import { attachmentsOf, bindAttachments, notify, registerAttachmentRef } from './oa/index';
import { activeRechargeInvoices } from './sales-invoices';
import { loadSettings } from './settings';
import { lockPaymentShift, lockRefundShift, openShiftOf } from './shifts';
import { holdLots, lotsEnabled, releaseLots } from './wallet-lots';
import { lockMember } from './wallet-core';

const VOUCHER_REF = 'refund_request';
const link = (id: number) => `/crm/refund-requests?r=${id}`;

// ───────────────────────── 什么时候要走申请 ─────────────────────────

/** 这位会员从 from 那个营业日起退过多少储值（所有门店；合并进来的会员退过的也算，免得合并一下就清零） */
export async function refundedSince(db: Db, memberId: number, from: string): Promise<number> {
  const [r] = await db<{ s: number }[]>`
    WITH RECURSIVE same AS (
      SELECT ${memberId}::bigint AS id
      UNION SELECT m.id FROM members m JOIN same ON m.merged_into_id = same.id
    )
    SELECT coalesce(sum(r.principal), 0)::bigint AS s FROM member_refunds r WHERE r.member_id IN (SELECT id FROM same) AND r.business_date >= ${from}`;
  return Number(r!.s);
}

/**
 * 这次退储值为什么要审批；空数组 = 可以当场授权。入账前要在会员锁里调：累计退了多少才不会被同时来的另一笔漏掉
 */
export async function approvalNeeds(db: Db, deps: Deps, memberId: number, plan: LotRefundPlan, at: Date): Promise<ApprovalNeed[]> {
  const settings = await loadSettings(db);
  const policy = refundPolicyOf(settings);
  const today = businessDateOf(at, deps.config.timezone, settings.businessDayStartHour);
  const needs: ApprovalNeed[] = [];
  const before = await refundedSince(db, memberId, refundWindowStart(today, policy.approvalDays));
  const total = before + plan.out;
  if (overApprovalLimit(total, policy.approvalLimit)) {
    needs.push({
      kind: 'amount',
      text:
        policy.approvalLimit === 0
          ? '现在的设置是每一笔退储值都要审批'
          : `近 ${policy.approvalDays} 天累计退 ${formatYuan(total)}（含这一次 ${formatYuan(plan.out)}），超过 ${formatYuan(policy.approvalLimit)}`,
    });
  }
  for (const l of plan.lines) {
    const text = routeProblem(l, policy.routeDays, today);
    if (text) needs.push({ kind: 'route', text });
  }
  if (policy.invoice === 'hold') {
    const text = await openInvoices(db, plan);
    if (text) needs.push({ kind: 'invoice', text: `开过发票还没红冲：${text}` });
  }
  return needs;
}

/** 要退的充值上还有效的发票（号码连起来）；没有返回 null。先锁充值行，和登记已开、交服务商串行（sales-invoices.ts 的 loadSource） */
async function openInvoices(db: Db, plan: LotRefundPlan): Promise<string | null> {
  const ids = plan.lots.filter((l) => l.out > 0 && l.rechargeId !== null).map((l) => l.rechargeId!);
  if (!ids.length) return null;
  await db`SELECT id FROM recharges WHERE id IN ${db(ids)} ORDER BY id FOR KEY SHARE`;
  const invoices = await activeRechargeInvoices(db, ids);
  return invoices.length ? invoices.map((i) => i.invoiceNo || i.requestNo).join('、') : null;
}

/** 这一行为什么不能照原收款方式退；能退返回 null */
function routeProblem(l: LotRefundPlan['lines'][number], routeDays: Partial<Record<PaymentMethod, number | null>>, today: string): string | null {
  if (l.method === null) return `${l.docNo} 没有原收款方式，不能原路退`;
  const limit = routeDays[l.method] ?? null;
  if (limit === null || l.rechargedOn === null) return null;
  const passed = daysSince(l.rechargedOn, today);
  return passed > limit ? `${l.docNo} 是 ${l.rechargedOn} 用${PAYMENT_METHOD_LABELS[l.method]}付的，已经 ${passed} 天，超过 ${limit} 天不能原路退` : null;
}

// ───────────────────────── 申请单 ─────────────────────────

interface Row {
  id: number;
  requestNo: string;
  storeId: number;
  memberId: number;
  memberNo: string;
  memberName: string;
  mode: 'latest' | 'all';
  reasonName: string;
  note: string;
  amount: number;
  plan: RefundRequestPlan;
  policy: ReturnType<typeof refundPolicyOf>;
  needs: ApprovalNeed[];
  route: RefundRequestRoute;
  payerName: string;
  payeeName: string;
  payeeBank: string;
  payeeAccount: string;
  payeeReason: string;
  status: RefundRequestStatus;
  requestedBy: number;
  requestedByName: string;
  requestedAt: Date;
  businessDate: string;
  reviewedBy: number | null;
  approvedBy: number | null;
  approvedByName: string | null;
  bankRef: string;
  refundId: number | null;
  refundNo: string | null;
}

const rowsOf = (db: Db, where: Fragment, tail: Fragment) => db<Row[]>`
  SELECT q.id, q.request_no, q.store_id, q.member_id, m.member_no, m.name AS member_name, q.mode, q.reason_name, q.note, q.amount, q.plan, q.policy, q.needs, q.route,
         q.payer_name, q.payee_name, q.payee_bank, q.payee_account, q.payee_reason, q.status, q.requested_by, rs.display_name AS requested_by_name, q.requested_at,
         to_char(q.business_date, 'YYYY-MM-DD') AS business_date, q.reviewed_by, q.approved_by, ab.display_name AS approved_by_name, q.bank_ref, q.refund_id, r.refund_no
  FROM wallet_refund_requests q JOIN members m ON m.id = q.member_id JOIN staff rs ON rs.id = q.requested_by
  LEFT JOIN staff ab ON ab.id = q.approved_by LEFT JOIN member_refunds r ON r.id = q.refund_id
  WHERE q.store_id = ${currentStoreId()} AND ${where} ${tail}`;

const same = (a: number | null, b: number) => a !== null && Number(a) === b;

/** 此刻这个人能对这张单做什么；轮到他但前面的步骤是他做的，写明为什么不能 */
function actionsOf(q: Pick<Row, 'status' | 'requestedBy' | 'reviewedBy'>, actor: Actor): { actions: RefundRequestAction[]; notice: string | null } {
  const review = can(actor, 'memberRefund.review');
  const approve = can(actor, 'memberRefund.approve');
  const refund = can(actor, 'member.refund');
  const mine = same(q.requestedBy, actor.id);
  const actions: RefundRequestAction[] = [];
  let notice: string | null = null;
  if (q.status === 'submitted') {
    if (review && !mine) actions.push('review');
    else if (review) notice = '你提交的申请要由别人核对';
    if (review || approve) actions.push('reject');
  } else if (q.status === 'reviewed') {
    if (approve && !mine && !same(q.reviewedBy, actor.id)) actions.push('approve');
    else if (approve) notice = mine ? '你提交的申请要由别人批准' : '你核对过这张申请，要由别人批准';
    if (approve) actions.push('reject');
  } else if (q.status === 'approved') {
    if (refund) actions.push('complete');
    if (approve) actions.push('reject');
  } else if (q.status === 'awaiting_payment') {
    if (review) actions.push('pay');
    if (approve) actions.push('reject');
  }
  // 待打款的钱可能已经转出去了，不能由提交人自己撤；要停下由店主驳回
  if (mine && (q.status === 'submitted' || q.status === 'reviewed' || q.status === 'approved')) actions.push('withdraw');
  return { actions, notice };
}

const seesAccount = (q: Pick<Row, 'requestedBy'>, actor: Actor) => can(actor, 'memberRefund.review') || can(actor, 'memberRefund.approve') || same(q.requestedBy, actor.id);

async function toViews(db: Db, rows: readonly Row[], actor: Actor): Promise<RefundRequestView[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => Number(r.id));
  const events = await db<{ id: number; requestId: number; kind: RefundRequestEventKind; actorName: string; note: string; createdAt: Date }[]>`
    SELECT e.id, e.request_id, e.kind, s.display_name AS actor_name, e.note, e.created_at
    FROM wallet_refund_request_events e JOIN staff s ON s.id = e.actor_id WHERE e.request_id IN ${db(ids)} ORDER BY e.id`;
  const onlineRoute = rows.some((q) => q.status === 'approved') && (await onlineRouteAvailable(db));
  const out: RefundRequestView[] = [];
  for (const q of rows) {
    const id = Number(q.id);
    out.push({
      id,
      requestNo: q.requestNo,
      memberId: Number(q.memberId),
      memberNo: q.memberNo,
      memberName: q.memberName,
      mode: q.mode,
      reasonName: q.reasonName,
      note: q.note,
      amount: Number(q.amount),
      plan: q.plan,
      needs: q.needs,
      route: q.route,
      payerName: q.payerName,
      payeeName: q.payeeName,
      payeeBank: q.payeeBank,
      payeeAccount: seesAccount(q, actor) ? q.payeeAccount : maskAccount(q.payeeAccount),
      payeeReason: q.payeeReason,
      status: q.status,
      requestedByName: q.requestedByName,
      requestedAt: new Date(q.requestedAt).toISOString(),
      businessDate: q.businessDate,
      bankRef: q.bankRef,
      refundId: q.refundId === null ? null : Number(q.refundId),
      refundNo: q.refundNo,
      ...actionsOf(q, actor),
      events: events.filter((e) => Number(e.requestId) === id).map((e) => ({ id: Number(e.id), kind: e.kind, actorName: e.actorName, note: e.note, createdAt: new Date(e.createdAt).toISOString() })),
      vouchers: q.route === 'transfer' && q.status === 'done' && seesAccount(q, actor) ? await attachmentsOf(db, { type: VOUCHER_REF, id }) : [],
      onlineRoute: onlineRoute && q.status === 'approved',
    });
  }
  return out;
}

export async function getRefundRequest(db: Db, id: number, actor: Actor): Promise<RefundRequestView> {
  const rows = await rowsOf(db, db`q.id = ${id}`, db``);
  if (!rows.length) throw notFound('申请单不存在');
  return (await toViews(db, rows, actor))[0]!;
}

/** 轮到我处理的排前面；其余最近的 100 张 */
export async function listRefundRequests(deps: Deps, actor: Actor, at = new Date()): Promise<RefundRequestList> {
  const db = deps.sql;
  const settings = await loadSettings(db);
  const open = await rowsOf(db, db`q.status IN ${db([...OPEN_REFUND_REQUEST_STATUSES])}`, db`ORDER BY q.id`);
  const recent = await rowsOf(db, db`true`, db`ORDER BY q.id DESC LIMIT 100`);
  const forward = (r: Row) => actionsOf(r, actor).actions.some((a) => a !== 'reject' && a !== 'withdraw');
  const todo = open.filter(forward);
  const ids = new Set(todo.map((r) => Number(r.id)));
  return {
    enabled: lotsEnabled(settings, businessDateOf(at, deps.config.timezone, settings.businessDayStartHour)),
    todo: await toViews(db, todo, actor),
    others: await toViews(
      db,
      recent.filter((r) => !ids.has(Number(r.id))),
      actor,
    ),
  };
}

// ───────────────────────── 提交 ─────────────────────────

const ClientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');
const short = (max: number, label: string) => z.string().trim().max(max, `${label}最多 ${max} 个字`).default('');
const SubmitInput = z.object({
  clientKey: ClientKey,
  mode: z.enum(['latest', 'all'], '请选择退最近一笔还是全部结清'),
  reasonName: z.string('请选择退款原因').trim().min(1, '请选择退款原因').max(40, '退款原因最多 40 个字'),
  note: short(200, '说明'),
  /** 页面上看到的退款金额：和服务端此刻算的不一样就请重新核对 */
  expectedOut: positiveCents('退款金额'),
  payerName: short(40, '付款人'),
  payeeName: short(40, '收款人'),
  payeeBank: short(60, '开户行'),
  payeeAccount: z
    .string()
    .default('')
    .transform((v) => v.replace(/[\s-]/g, ''))
    .pipe(z.string().max(40, '收款账号最多 40 位')),
  payeeReason: short(200, '原因'),
});

const step = (type: 'refund_request' | 'refund_check', key: string, payload: unknown, ctx: OpContext) => ({ key, type, requestHash: hashRequest(payload), staffId: ctx.actor.id }) as const;

const snapshotOf = (plan: LotRefundPlan): RefundRequestPlan => ({
  lots: plan.lots.filter((l) => l.out > 0).map((l) => ({ lotId: l.lotId, docNo: l.docNo, date: l.date, paid: l.paid, spent: l.spent, out: l.out, converted: l.converted, bonusVoid: l.bonusVoid })),
  lines: plan.lines.map((l) => ({ source: l.source, id: l.id, docNo: l.docNo, date: l.date, method: l.method, channel: l.channel, amount: l.amount })),
  out: plan.out,
  converted: plan.converted,
  clawback: plan.clawback,
  bonusVoid: plan.bonusVoid,
  reasonKind: plan.reasonKind,
  bonusDeducted: plan.bonusDeducted,
});

async function addEvent(tx: Tx, requestId: number, kind: RefundRequestEventKind, ctx: OpContext, note: string, at: Date): Promise<void> {
  await tx`INSERT INTO wallet_refund_request_events (request_id, kind, actor_id, note, created_at) VALUES (${requestId}, ${kind}, ${ctx.actor.id}, ${note}, ${at})`;
}

/** 轮到谁就通知谁（不通知自己，也不通知前面做过、这一步不能做的人） */
async function tell(tx: Tx, to: readonly number[], q: { id: number; requestNo: string; memberName: string; amount: number }, what: string, body: string, todo: boolean): Promise<void> {
  await notify(tx, to, {
    kind: todo ? 'approval_todo' : 'approval_result',
    title: `退储值申请${what}：${q.memberName} ${formatYuan(q.amount)}`,
    body: `${q.requestNo}。${body}`,
    link: link(q.id),
    ref: { type: VOUCHER_REF, id: q.id },
  });
}

export async function submitRefundRequest(deps: Deps, memberId: number, raw: unknown, ctx: OpContext): Promise<{ id: number; replayed: boolean }> {
  const { clientKey, ...input } = parse(SubmitInput, raw);
  const op = step('refund_request', clientKey, { step: 'submit', memberId, ...input }, ctx);
  try {
    return await withTx(deps.sql, async (tx) => {
      const prior = await claimOp(tx, op);
      if (prior !== null) return { id: prior, replayed: true };
      const at = ctx.at ?? new Date();
      const settings = await loadSettings(tx);
      const date = businessDateOf(at, deps.config.timezone, settings.businessDayStartHour);
      if (!lotsEnabled(settings, date)) throw unprocessable('LOTS_NOT_ENABLED', '新的退款规则还没启用，请照原来的办法退储值');
      // 到期的赠金先作废、没分批的当场分好，再算退多少
      const member = await expireDueLots(tx, deps, await lockMember(tx, memberId), at);
      const plan = await planLotRefund(tx, deps, memberId, { mode: input.mode, reasonName: input.reasonName }, { at });
      if (plan.blocked) throw unprocessable('REFUND_NOT_AVAILABLE', plan.blocked);
      if (plan.out !== input.expectedOut) throw conflict('REFUND_PLAN_CHANGED', `应退的钱现在是 ${formatYuan(plan.out)}（余额刚刚有变化），请重新核对`, { out: plan.out });
      const needs = await approvalNeeds(tx, deps, memberId, plan, at);
      if (!needs.length) throw unprocessable('APPROVAL_NOT_NEEDED', '这次可以请店主或店总当场授权，不用走申请');
      const route: RefundRequestRoute = needs.some((n) => n.kind === 'route') ? 'transfer' : 'original';
      const pay = route === 'transfer' ? payeeOf(input) : { payerName: '', payeeName: '', payeeBank: '', payeeAccount: '', payeeReason: '' };
      const requestNo = await nextDocNo(tx, 'wallet_refund_request', 'TSQ', date);
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO wallet_refund_requests (request_no, member_id, mode, reason_name, note, amount, plan, policy, needs, route,
                                            payer_name, payee_name, payee_bank, payee_account, payee_reason, requested_by, requested_at, business_date)
        VALUES (${requestNo}, ${memberId}, ${input.mode}, ${input.reasonName}, ${input.note}, ${plan.out}, ${tx.json(snapshotOf(plan) as never)},
                ${tx.json(refundPolicyOf(settings) as never)}, ${tx.json(needs as never)}, ${route},
                ${pay.payerName}, ${pay.payeeName}, ${pay.payeeBank}, ${pay.payeeAccount}, ${pay.payeeReason}, ${ctx.actor.id}, ${at}, ${date})
        RETURNING id`;
      const id = Number(row!.id);
      await holdLots(
        tx,
        plan.lots.filter((l) => l.out > 0).map((l) => l.lotId),
        id,
      );
      await addEvent(tx, id, 'submit', ctx, input.note, at);
      // 审计不写收款账号
      await audit(tx, ctx, id, date, {
        step: 'submit',
        docNo: requestNo,
        memberName: member.name,
        amount: plan.out,
        route,
        needs: needs.map((n) => n.text),
        ...(pay.payeeReason ? { payeeReason: pay.payeeReason } : {}),
      });
      await tell(
        tx,
        await holdersOf(tx, 'memberRefund.review', ctx.actor.id),
        { id, requestNo, memberName: member.name, amount: plan.out },
        '待核对',
        `${ctx.actor.displayName}提交，${needs[0]!.text}`,
        true,
      );
      await saveErpOp(tx, op, id);
      return { id, replayed: false };
    });
  } catch (e) {
    if (isUniqueViolation(e, 'wallet_refund_requests_open_uq')) throw conflict('REQUEST_PENDING', '这位会员已经有一张没办完的退储值申请，先办完、撤回或驳回');
    throw e;
  }
}

/** 公司转账的收款资料：收款人要和付款人一致，不一致要写原因（CZT8） */
function payeeOf(i: Omit<z.output<typeof SubmitInput>, 'clientKey'>) {
  if (i.payerName.length < 2) throw badRequest('不能原路退，要由公司转账：请填当时付款的人');
  if (i.payeeName.length < 2 || i.payeeBank.length < 2 || i.payeeAccount.length < 6) throw badRequest('请填收款人、开户行和收款账号');
  if (samePerson(i.payerName, i.payeeName)) return { ...i, payeeName: i.payerName, payeeReason: '' };
  if (i.payeeReason.length < 2) throw unprocessable('PAYEE_MISMATCH', '收款人和付款人不是同一个人：钱要退给付款的人；确实要转给别人的，写明原因');
  return i;
}

async function audit(tx: Tx, ctx: OpContext, id: number, businessDate: string, detail: Record<string, unknown>): Promise<void> {
  await auditOp(tx, ctx, { action: 'refund_request', targetType: 'refund_request', targetId: id, detail, businessDate });
}

// ───────────────────────── 核对、批准、驳回、撤回 ─────────────────────────

/** 先锁会员一行再锁申请单（会员不会变：没办完的不能合并），锁住以后重读 */
async function lockRequest(tx: Tx, id: number): Promise<Row> {
  const [peek] = await tx<{ memberId: number }[]>`SELECT member_id FROM wallet_refund_requests WHERE id = ${id} AND store_id = ${currentStoreId()}`;
  if (!peek) throw notFound('申请单不存在');
  await lockMember(tx, Number(peek.memberId));
  await tx`SELECT id FROM wallet_refund_requests WHERE id = ${id} FOR UPDATE`;
  return (await rowsOf(tx, tx`q.id = ${id}`, tx``))[0]!;
}

const NEED_STATUS: Record<Exclude<RefundRequestAction, 'reject' | 'withdraw'>, RefundRequestStatus> = { review: 'submitted', approve: 'reviewed', complete: 'approved', pay: 'awaiting_payment' };

/** 锁住以后核对这个人此刻能不能做这一步 */
function assertCan(q: Row, action: RefundRequestAction, actor: Actor): void {
  const { actions, notice } = actionsOf(q, actor);
  if (actions.includes(action)) return;
  const wanted = action === 'reject' || action === 'withdraw' ? null : NEED_STATUS[action];
  if (wanted ? q.status !== wanted : !(OPEN_REFUND_REQUEST_STATUSES as readonly string[]).includes(q.status)) {
    throw conflict('REQUEST_STATE', `申请单 ${q.requestNo} 的状态已经变了，请刷新`, { status: q.status });
  }
  if (action === 'withdraw') throw forbidden(same(q.requestedBy, actor.id) ? '已经在等打款，钱可能已经转出去：要停下请店主驳回' : '只有提交的人能撤回');
  if (notice && (action === 'review' || action === 'approve')) throw forbidden(notice);
  throw forbidden();
}

const DecideInput = z.object({
  clientKey: ClientKey,
  action: z.enum(['review', 'approve', 'reject', 'withdraw'], '不支持的操作'),
  note: short(200, '意见'),
});

export async function decideRefundRequest(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<{ id: number; replayed: boolean }> {
  const { clientKey, action, note } = parse(DecideInput, raw);
  const op = step('refund_request', clientKey, { step: action, id, note }, ctx);
  return withTx(deps.sql, async (tx) => {
    const prior = await claimOp(tx, op);
    if (prior !== null) return { id: prior, replayed: true };
    const at = ctx.at ?? new Date();
    const q = await lockRequest(tx, id);
    assertCan(q, action, ctx.actor);
    if (action === 'reject' && note.length < 2) throw badRequest('驳回要写原因（至少 2 个字）');
    if (action === 'approve' && q.needs.some((n) => n.kind === 'invoice') && note.length < 2) throw badRequest('发票还没红冲就退款，请写明放行的原因');
    const requester = Number(q.requestedBy);
    if (action === 'review') {
      await tx`UPDATE wallet_refund_requests SET status = 'reviewed', reviewed_by = ${ctx.actor.id} WHERE id = ${id}`;
      const next = (await holdersOf(tx, 'memberRefund.approve', ctx.actor.id)).filter((s) => s !== requester);
      await tell(tx, next, q, '待批准', `${q.requestedByName}提交，${ctx.actor.displayName}已核对`, true);
    } else if (action === 'approve') {
      const status: RefundRequestStatus = q.route === 'transfer' ? 'awaiting_payment' : 'approved';
      await tx`UPDATE wallet_refund_requests SET status = ${status}, approved_by = ${ctx.actor.id} WHERE id = ${id}`;
      if (q.route === 'transfer') await tell(tx, await holdersOf(tx, 'memberRefund.review', ctx.actor.id), q, '待打款', `${ctx.actor.displayName}已批准，请从公司账户转账`, true);
      else await tell(tx, [requester], q, '已批准', '可以给客人办理退款了', true);
    } else {
      const status: RefundRequestStatus = action === 'reject' ? 'rejected' : 'withdrawn';
      await tx`UPDATE wallet_refund_requests SET status = ${status}, closed_at = ${at} WHERE id = ${id}`;
      await releaseLots(tx, id);
      if (action === 'reject' && requester !== ctx.actor.id) await tell(tx, [requester], q, '被驳回', `${ctx.actor.displayName}：${note}`, false);
    }
    await addEvent(tx, id, action, ctx, note, at);
    await audit(tx, ctx, id, await dateOf(tx, deps, at), { step: action, docNo: q.requestNo, memberName: q.memberName, amount: Number(q.amount), note });
    await saveErpOp(tx, op, id);
    return { id, replayed: false };
  });
}

const dateOf = async (db: Db, deps: Deps, at: Date) => businessDateOf(at, deps.config.timezone, (await loadSettings(db)).businessDayStartHour);

// ───────────────────────── 办理、打款 ─────────────────────────

const CompleteInput = z.object({
  clientKey: ClientKey,
  lines: z
    .array(
      z.object({
        source: z.enum(REFUND_SOURCES),
        id: z.number().int().positive(),
        method: z.enum(PAYMENT_METHODS, '请选择退款方式'),
        amount: positiveCents('退的金额'),
        ref: short(64, '退款单号'),
        route: z.enum(REFUND_ROUTES).default('manual'),
      }),
    )
    .min(1, '请核对退回的明细')
    .max(60),
  refundShiftId: z.number('钱箱班次不正确').int().positive().nullish(),
});
const PayInput = z.object({
  clientKey: ClientKey,
  bankRef: z.string('请填银行流水号').trim().min(4, '请填银行流水号（至少 4 位）').max(64, '银行流水号最多 64 位'),
  attachmentIds: z.array(z.number().int().positive()).min(1, '请上传转账凭证').max(5, '转账凭证最多 5 张'),
});

/** 批准过的明细和此刻算出来的逐批比：退给客人的钱有一分不同就不办（赠金到期作废的不影响） */
function assertSamePlan(q: Row, now: LotRefundPlan): void {
  const key = (lots: readonly { lotId: number; out: number }[]) =>
    lots
      .filter((l) => l.out > 0)
      .map((l) => `${l.lotId}:${l.out}`)
      .sort()
      .join();
  if (now.blocked) throw unprocessable('REFUND_NOT_AVAILABLE', now.blocked);
  if (now.out !== Number(q.amount) || key(now.lots) !== key(q.plan.lots)) {
    throw conflict('REQUEST_PLAN_CHANGED', `批准的是 ${formatYuan(Number(q.amount))}，现在算出来是 ${formatYuan(now.out)}，不能照这张单退；请撤回或驳回后重新提交`, { out: now.out });
  }
}

/** 照这张批准过的申请出退储值单、解开锁住的批（会员、申请单已锁） */
async function settle(
  tx: Tx,
  deps: Deps,
  q: Row,
  ctx: OpContext,
  at: Date,
  extra: Omit<Parameters<typeof createLotRefundTx>[2]['input'], 'mode' | 'reasonName' | 'expectedOut' | 'note'>,
  shiftId: number | null,
): Promise<number> {
  const id = Number(q.id);
  const memberId = Number(q.memberId);
  const plan = await planLotRefund(tx, deps, memberId, { mode: q.mode, reasonName: q.reasonName }, { at, requestId: id, policy: q.policy });
  assertSamePlan(q, plan);
  // 批准以后才开的发票，店主没有放行过：先红冲，或者重新走申请
  if (q.policy.invoice === 'hold' && !q.needs.some((n) => n.kind === 'invoice')) {
    const invoices = await openInvoices(tx, plan);
    if (invoices) throw conflict('REQUEST_INVOICED', `提交申请以后又开了发票（${invoices}）：先红冲再退，或者撤回后重新提交、由店主放行`);
  }
  const refundId = await createLotRefundTx(tx, deps, {
    memberId,
    input: { mode: q.mode, reasonName: q.reasonName, note: q.note, expectedOut: Number(q.amount), ...extra },
    approval: { approverId: Number(q.approvedBy), approverName: q.approvedByName! },
    requestId: id,
    policy: q.policy,
    shiftId,
    ctx,
    at,
  });
  await releaseLots(tx, id);
  return refundId;
}

/** 照原收款方式退的：批准以后收银员办理（现金选钱箱，扫码、银行卡填退款单号） */
export async function completeRefundRequest(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<{ id: number; replayed: boolean }> {
  const { clientKey, ...input } = parse(CompleteInput, raw);
  const op = step('refund_request', clientKey, { step: 'complete', id, ...input }, ctx);
  const drawer = input.refundShiftId ?? undefined;
  const seenShift = drawer === undefined ? await openShiftOf(deps.sql, ctx.actor.id) : null;
  return withTx(deps.sql, async (tx) => {
    const prior = await claimOp(tx, op);
    if (prior !== null) return { id: prior, replayed: true };
    const shiftId = drawer === undefined ? await lockPaymentShift(tx, ctx.actor.id, seenShift) : await lockRefundShift(tx, drawer);
    const at = ctx.at ?? new Date();
    const q = await lockRequest(tx, id);
    assertCan(q, 'complete', ctx.actor);
    const refundId = await settle(tx, deps, q, ctx, at, { clientKey, requestHash: op.requestHash, lines: input.lines }, shiftId);
    await tx`UPDATE wallet_refund_requests SET status = 'done', refund_id = ${refundId}, closed_at = ${at} WHERE id = ${id}`;
    await addEvent(tx, id, 'complete', ctx, '', at);
    await audit(tx, ctx, id, await dateOf(tx, deps, at), { step: 'complete', docNo: q.requestNo, memberName: q.memberName, amount: Number(q.amount), refundId });
    if (!same(q.requestedBy, ctx.actor.id)) await tell(tx, [Number(q.requestedBy)], q, '已退完', `${ctx.actor.displayName}已办理`, false);
    await saveErpOp(tx, op, id);
    return { id, replayed: false };
  });
}

/** 公司转账的：填银行流水号、传凭证图片才算退完 */
export async function payRefundRequest(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<{ id: number; replayed: boolean }> {
  const { clientKey, ...input } = parse(PayInput, raw);
  const op = step('refund_request', clientKey, { step: 'pay', id, ...input }, ctx);
  try {
    return await withTx(deps.sql, async (tx) => {
      const prior = await claimOp(tx, op);
      if (prior !== null) return { id: prior, replayed: true };
      const at = ctx.at ?? new Date();
      const q = await lockRequest(tx, id);
      assertCan(q, 'pay', ctx.actor);
      const refundId = await settle(tx, deps, q, ctx, at, { clientKey, requestHash: op.requestHash, transfer: { ref: input.bankRef } }, null);
      await bindAttachments(tx, input.attachmentIds, ctx.actor, { type: VOUCHER_REF, id });
      // 上传时已经按文件头核对过格式，这里只收图片
      if ((await attachmentsOf(tx, { type: VOUCHER_REF, id })).some((a) => !a.isImage)) throw badRequest('转账凭证请传图片（JPEG、PNG、WebP）');
      await tx`UPDATE wallet_refund_requests SET status = 'done', refund_id = ${refundId}, bank_ref = ${input.bankRef}, closed_at = ${at} WHERE id = ${id}`;
      await addEvent(tx, id, 'pay', ctx, `银行流水号 ${input.bankRef}`, at);
      await audit(tx, ctx, id, await dateOf(tx, deps, at), { step: 'pay', docNo: q.requestNo, memberName: q.memberName, amount: Number(q.amount), refundId, bankRef: input.bankRef });
      if (!same(q.requestedBy, ctx.actor.id)) await tell(tx, [Number(q.requestedBy)], q, '已打款', `${ctx.actor.displayName}已从公司账户转账`, false);
      await saveErpOp(tx, op, id);
      return { id, replayed: false };
    });
  } catch (e) {
    if (isUniqueViolation(e, 'wallet_refund_requests_bank_ref_uq')) throw conflict('BANK_REF_USED', '这个银行流水号已经用在另一张退储值申请上，请核对');
    throw e;
  }
}

// ───────────────────────── 每日核对 ─────────────────────────

const CHECK_DAYS = 31;

/** 这家店某个营业日当场授权退的（走申请单的已经核对、批准过，不在这里） */
export async function refundCheckList(deps: Deps, actor: Actor, date: string | undefined, at = new Date()): Promise<RefundCheckList> {
  const db = deps.sql;
  const settings = await loadSettings(db);
  const today = businessDateOf(at, deps.config.timezone, settings.businessDayStartHour);
  const day = date ?? refundWindowStart(today, 2);
  const enabled = lotsEnabled(settings, today);
  const onSpot = db`r.store_id = ${currentStoreId()} AND NOT EXISTS (SELECT 1 FROM wallet_refund_requests q WHERE q.refund_id = r.id)`;
  const rows = await db<(Omit<RefundCheckRow, 'createdAt' | 'check' | 'mine'> & { createdAt: Date; operatorId: number; approvedBy: number; check: RefundCheckRow['check'] })[]>`
    SELECT r.id AS refund_id, r.refund_no, r.member_id, m.member_no, m.name AS member_name, r.principal, r.bonus, r.reason, r.operator_id, r.approved_by,
           o.display_name AS operator_name, a.display_name AS approver_name, r.created_at,
           (SELECT json_agg(json_build_object('method', l.method, 'amount', l.amount, 'ref', l.ref) ORDER BY l.id) FROM member_refund_lines l WHERE l.refund_id = r.id) AS lines,
           (SELECT json_build_object('result', c.result, 'note', c.note, 'byName', s.display_name, 'at', c.created_at)
            FROM wallet_refund_checks c JOIN staff s ON s.id = c.checked_by WHERE c.refund_id = r.id ORDER BY c.id DESC LIMIT 1) AS check
    FROM member_refunds r JOIN members m ON m.id = r.member_id JOIN staff o ON o.id = r.operator_id JOIN staff a ON a.id = r.approved_by
    WHERE r.business_date = ${day} AND ${onSpot} ORDER BY r.id`;
  // 只催启用以后的：以前的退储值照原来的流程，不要求补核对
  const others = enabled
    ? await db<{ date: string; count: number }[]>`
        SELECT to_char(r.business_date, 'YYYY-MM-DD') AS date, count(*)::int AS count FROM member_refunds r
        WHERE r.business_date >= ${settings.walletLotsFrom!} AND r.business_date < ${today} AND r.business_date <> ${day} AND ${onSpot}
          AND NOT EXISTS (SELECT 1 FROM wallet_refund_checks c WHERE c.refund_id = r.id AND c.result = 'ok')
        GROUP BY r.business_date ORDER BY r.business_date LIMIT ${CHECK_DAYS}`
    : [];
  return {
    enabled,
    today,
    date: day,
    otherDates: [...others],
    rows: rows.map(({ operatorId, approvedBy, ...r }) => ({
      ...r,
      refundId: Number(r.refundId),
      memberId: Number(r.memberId),
      principal: Number(r.principal),
      bonus: Number(r.bonus),
      createdAt: new Date(r.createdAt).toISOString(),
      check: r.check ? { ...r.check, at: new Date(r.check.at).toISOString() } : null,
      mine: same(operatorId, actor.id) || same(approvedBy, actor.id),
    })),
  };
}

const CheckInput = z
  .object({ clientKey: ClientKey, result: z.enum(['ok', 'issue'], '请选择对得上还是有出入'), note: short(200, '备注') })
  .refine((v) => v.result === 'ok' || v.note.length >= 2, '有出入的请写备注（至少 2 个字）');

export async function checkRefund(deps: Deps, refundId: number, raw: unknown, ctx: OpContext): Promise<{ checkId: number; replayed: boolean }> {
  const { clientKey, ...input } = parse(CheckInput, raw);
  const op = step('refund_check', clientKey, { refundId, ...input }, ctx);
  return withTx(deps.sql, async (tx) => {
    const prior = await claimOp(tx, op);
    if (prior !== null) return { checkId: prior, replayed: true };
    const at = ctx.at ?? new Date();
    const [r] = await tx<{ refundNo: string; operatorId: number; approvedBy: number }[]>`
      SELECT refund_no, operator_id, approved_by FROM member_refunds WHERE id = ${refundId} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!r) throw notFound('退储值单不存在');
    if (same(r.operatorId, ctx.actor.id) || same(r.approvedBy, ctx.actor.id)) throw forbidden('自己办的、自己授权的退储值要由别人核对');
    const [requested] = await tx`SELECT 1 FROM wallet_refund_requests WHERE refund_id = ${refundId}`;
    if (requested) throw unprocessable('CHECK_NOT_NEEDED', '这张走过申请，已经核对、批准过');
    const [done] = await tx`SELECT 1 FROM wallet_refund_checks WHERE refund_id = ${refundId} AND result = 'ok'`;
    if (done) throw conflict('ALREADY_CHECKED', `${r.refundNo} 已经核对过了，请刷新`);
    const [c] = await tx<{ id: number }[]>`
      INSERT INTO wallet_refund_checks (refund_id, result, note, checked_by, created_at) VALUES (${refundId}, ${input.result}, ${input.note}, ${ctx.actor.id}, ${at}) RETURNING id`;
    const checkId = Number(c!.id);
    await auditOp(tx, ctx, {
      action: 'refund_check',
      targetType: 'member_refund',
      targetId: refundId,
      detail: { docNo: r.refundNo, result: input.result, note: input.note },
      businessDate: await dateOf(tx, deps, at),
    });
    await saveErpOp(tx, op, checkId);
    return { checkId, replayed: false };
  });
}

// ───────────────────────── 自检 ─────────────────────────

/** 退储值审批的自检（2 项）：办完的申请单和它出的退储值单对得上；锁着的批都有一张没办完的申请单，没办完的都锁着批 */
export async function refundApprovalChecks(db: Db): Promise<{ label: string; ok: boolean; detail: string }[]> {
  const open = db([...OPEN_REFUND_REQUEST_STATUSES]);
  const [r] = await db<{ paid: number; held: number }[]>`
    SELECT (SELECT count(*) FROM wallet_refund_requests q JOIN member_refunds r ON r.id = q.refund_id
            WHERE r.member_id <> q.member_id OR r.principal <> q.amount OR r.approved_by <> q.approved_by)::int AS paid,
           ((SELECT count(*) FROM wallet_lots l JOIN wallet_refund_requests q ON q.id = l.hold_request_id WHERE q.status NOT IN ${open} OR q.member_id <> l.member_id)
            + (SELECT count(*) FROM wallet_refund_requests q WHERE q.status IN ${open} AND NOT EXISTS (SELECT 1 FROM wallet_lots l WHERE l.hold_request_id = q.id)))::int AS held`;
  return [
    countCheck('退储值审批：办完的申请单 = 退储值单（会员、金额、批准人）', r!.paid, `${r!.paid} 张申请单和退储值单对不上`, '逐张核对一致'),
    countCheck('退储值审批：锁着的余额都有没办完的申请单', r!.held, `${r!.held} 处锁着的余额和申请单对不上`, '逐张核对一致'),
  ];
}

// ───────────────────────── 接口 ─────────────────────────

const CheckQuery = z.object({ date: dateSchema('日期').optional() });

export function registerRefundApprovalRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const readers = guardAny('member.refund', 'memberRefund.review', 'memberRefund.approve');
  const idOf = (req: { params: unknown }) => parse(idParam, req.params).id;
  const respond = async (actor: Actor, r: { id: number; replayed: boolean }) => ({ request: await getRefundRequest(sql, r.id, actor), replayed: r.replayed });
  // 转账凭证：财务、店主看得到（传的人本来就看得到）
  registerAttachmentRef(VOUCHER_REF, async (db, actor, refId) => {
    if (!can(actor, 'memberRefund.review') && !can(actor, 'memberRefund.approve')) return false;
    const [q] = await db`SELECT 1 FROM wallet_refund_requests WHERE id = ${refId} AND store_id = ${currentStoreId()}`;
    return !!q;
  });
  app.get('/api/refund-requests', { preHandler: readers }, async (req) => listRefundRequests(deps, req.actor));
  app.get('/api/refund-requests/:id', { preHandler: readers }, async (req) => getRefundRequest(sql, idOf(req), req.actor));
  app.post('/api/members/:id/refund-requests', { preHandler: guard('member.refund') }, async (req) => respond(req.actor, await submitRefundRequest(deps, idOf(req), req.body, ctxOf(req))));
  app.post('/api/refund-requests/:id/decide', { preHandler: readers }, async (req) => respond(req.actor, await decideRefundRequest(deps, idOf(req), req.body, ctxOf(req))));
  app.post('/api/refund-requests/:id/complete', { preHandler: guard('member.refund') }, async (req) => respond(req.actor, await completeRefundRequest(deps, idOf(req), req.body, ctxOf(req))));
  app.post('/api/refund-requests/:id/pay', { preHandler: guard('memberRefund.review') }, async (req) => respond(req.actor, await payRefundRequest(deps, idOf(req), req.body, ctxOf(req))));
  app.get('/api/refund-checks', { preHandler: guard('memberRefund.review') }, async (req) => refundCheckList(deps, req.actor, parse(CheckQuery, req.query ?? {}).date));
  app.post('/api/refund-checks/:id', { preHandler: guard('memberRefund.review') }, async (req) => checkRefund(deps, idOf(req), req.body, ctxOf(req)));
}
