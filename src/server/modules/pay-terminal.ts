// 支付直连 · 扫码收款（8.0.21，docs/INTEGRATIONS_V8021.md 第 2 节，CW-G / CW7；迁移 148）。
//
// 收款：扫付款码 → 先写一条「支付中」的交易（提交）→ 事务外调支付方 → 结果回写。支付方说「用户正在输密码」时页面每 3 秒查一次
// （服务端去支付方查），最多 60 秒；超时、断网的状态不确定，按支付方查回为准：每分钟的任务继续查，超过 5 分钟没结果的去支付方撤单。
// 到账以后收银员照常点结账 / 充值，请求里带交易编号：入账在结账 / 充值原来的锁之后锁交易一行，核对到账、没被用过、方式与金额一致，
// 记下用在哪（同一笔只能用一次）。收了钱没入账（结账被拒、关了页面）的停在「没入账」：前台顶上提示，可以挂到下一次结账 / 充值，
// 或「原路退回」。交班时有没入账、还在支付中的拦着。反结账解开它用过的交易（不自动退钱）。退款单上扫码收的那部分默认原路退回。
// 现在手选「微信 / 支付宝」、手输金额的做法照旧留着（没配置、或客人用的是别的码时用）。
// 正式通道是通联收银宝（docs/ALLINPAY.md，TL1）：它要求下单满 5 分钟才能撤单、到账满 5 分钟才能退款（当天整笔退的除外），
// 这里按适配器给的时间等（TL9、TL10）；退款没有回应的留在「退款中」等查回，不记成失败（TL11）。
//
// 锁：收款先取操作编号的咨询锁（`pay_terminal`，与「确认作废」串行）→ 经办人的班次（共享锁，与结账、充值一样）→ 写交易（新行）；
// 查询、撤单、原路退回只锁交易一行（`FOR UPDATE`），对外调用都在事务外；入账在结账 / 充值原来的锁之后锁交易行（几笔按 id 升序）；
// 反结账在结账单之后锁它用过的交易（id 升序），再锁在这张单上抵掉的外出 / 离场预付用的那几笔扫码（id 升序）；退款单在结账单之后锁原路退回的交易（id 升序）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AUTH_CODE_PATTERN,
  DEFAULT_INTEGRATION_SWITCHES,
  type IntegrationSwitches,
  type PayProvider,
  type PayConsumeKind,
  type PayPurpose,
  type PayRefundView,
  type PayTerminalStatus,
  type PayTxView,
  PAY_OFFLINE_METHODS,
  SCAN_SELF_REFUND_MINUTES,
} from '@shared/integrations';
import { can } from '@shared/permissions';
import { PAYMENT_METHOD_LABELS } from '@shared/labels';
import { formatYuan } from '@shared/money';
import type { Db, Fragment, Sql, Tx } from '../db';
import { guard, guardAny } from '../auth/guard';
import { modeOf, SCAN_LIVE_KEYS } from '../integrations/config';
import { maskTail, withCallLog } from '../integrations/calls';
import { payTerminalAdapter, type PayResult, type PayTerminal, type RefundResult } from '../integrations/pay-terminal';
import { writeAudit } from '../lib/audit';
import type { Actor, Deps } from '../lib/context';
import { AppError, badRequest, conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { assertNotFenced, fenceKey } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { randomInt } from 'node:crypto';
import { setTxTimeouts } from '../lib/tx';
import { idParam, LARGE_GROUP_BODY_LIMIT, parse } from '../lib/validate';
import { assertNoPayConflict, lockPayTarget } from './pay-conflict';
import { lockPaymentShift, lockRefundShift, openDrawerShifts, openShiftOf } from './shifts';
import type { RefundShiftOptions } from '@shared/checkout';
import { loadSettings } from './settings';
import { businessDateOf } from '@shared/business-date';
import { DEFAULT_FRONTDESK_RULES, MAX_GROUP_CHECKOUT_VISITS } from '@shared/frontdesk';
import { settingRow } from '../lib/store-settings';

export { unsettledPayOfShift } from './pay-shift-summary';

/** 支付中超过这么久没结果的去支付方撤单 */
export const PAYING_CLOSE_AFTER_MS = 5 * 60_000;

export async function loadIntegrationSwitches(db: Db): Promise<IntegrationSwitches> {
  const row = await settingRow<Partial<IntegrationSwitches>>(db, 'integration_switches');
  const v = row?.value ?? {};
  return {
    payTerminal: typeof v.payTerminal === 'boolean' ? v.payTerminal : DEFAULT_INTEGRATION_SWITCHES.payTerminal,
    platformVoucher: typeof v.platformVoucher === 'boolean' ? v.platformVoucher : DEFAULT_INTEGRATION_SWITCHES.platformVoucher,
    voucherReconcileAt: typeof v.voucherReconcileAt === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v.voucherReconcileAt) ? v.voucherReconcileAt : DEFAULT_INTEGRATION_SWITCHES.voucherReconcileAt,
  };
}

export async function payTerminalStatus(deps: Deps): Promise<PayTerminalStatus> {
  const gate = await manualScanPayGate(deps.sql, deps);
  return {
    mode: modeOf(deps.config.integrations, 'pay_terminal'),
    usable: payTerminalAdapter(deps.config.integrations) !== null,
    enabled: gate.enabled,
    fault: gate.fault,
    manualAllowed: !gate.blocked,
  };
}

// ───────────────────────── 手工登记微信 / 支付宝（收银台改版 CX74） ─────────────────────────
// 店主 2026-12-07：扫码通道正常时不能手工登记微信 / 支付宝（后台开关，默认开），服务端也拦；通道故障时自动放开，这几笔进日报（「手工登记的电子支付」一类）。
//   · 只管有扫码收款可用的两处：结账（手牌、桌台）与充值；补录不管；押金这类没有扫码收款的照旧手工登记。
//   · 「故障」是待确认的默认（docs/PENDING_DECISIONS.md CX74 的补充）：10 分钟内最近一次调支付方（收款、查单）抛了错（断网、超时、
//     对方系统出错），或者有一笔扫码收款发出去超过 2 分钟还在支付中。客人余额不足、输错密码这类支付方明确回了「没付成」的不算故障。
//     POS 刷卡（bank_card，通联云MIS）的调用与支付中不算：那是另一条通道，坏了不放开手工登记微信 / 支付宝。

/** 多久以内的调用失败算「刚出故障」 */
export const SCAN_FAULT_WINDOW_MINUTES = 10;
/** 一笔扫码收款支付中超过多久算通道卡住 */
export const SCAN_STUCK_MINUTES = 2;

/** 通道能用（配好了、门店没关）时，此刻有没有故障；null = 没有 */
async function scanChannelFault(db: Db): Promise<string | null> {
  const [last] = await db<{ ok: boolean; createdAt: Date }[]>`
    SELECT ok, created_at FROM integration_calls
    WHERE kind = 'pay_terminal' AND provider IN ('wechat', 'alipay') AND action IN ('pay', 'query') AND created_at > now() - make_interval(mins => ${SCAN_FAULT_WINDOW_MINUTES})
    ORDER BY created_at DESC, id DESC LIMIT 1`;
  if (last && !last.ok) return `刚才调用支付方失败（${SCAN_FAULT_WINDOW_MINUTES} 分钟内最近一次）`;
  const [stuck] = await db<{ n: number }[]>`
    SELECT count(*)::int AS n FROM pay_transactions
    WHERE status = 'paying' AND provider IN ('wechat', 'alipay') AND created_at < now() - make_interval(mins => ${SCAN_STUCK_MINUTES})`;
  if (stuck && stuck.n > 0) return `有 ${stuck.n} 笔扫码收款超过 ${SCAN_STUCK_MINUTES} 分钟没有结果`;
  return null;
}

export interface ManualScanPayGate {
  /** 门店开着扫码收款（后台「对外接口」） */
  enabled: boolean;
  /** 通道能用时的故障；没配置、门店关了、正常都是 null */
  fault: string | null;
  /** 此刻手工登记微信 / 支付宝要不要拦 */
  blocked: boolean;
}

export async function manualScanPayGate(db: Db, deps: Deps): Promise<ManualScanPayGate> {
  const enabled = (await loadIntegrationSwitches(db)).payTerminal;
  const usable = enabled && payTerminalAdapter(deps.config.integrations) !== null;
  if (!usable) return { enabled, fault: null, blocked: false };
  const fault = await scanChannelFault(db);
  const row = await settingRow<{ manualScanPayBlock?: boolean }>(db, 'frontdesk_rules');
  const on = row?.value?.manualScanPayBlock ?? DEFAULT_FRONTDESK_RULES.manualScanPayBlock;
  return { enabled, fault, blocked: on && fault === null };
}

/** 结账、充值里手工登记了微信 / 支付宝（没挂扫码收款）时调用：通道正常、开关开着就拒绝 */
export async function assertManualScanPayAllowed(db: Db, deps: Deps, methods: readonly string[]): Promise<void> {
  const manual = methods.filter((m) => m === 'wechat' || m === 'alipay');
  if (!manual.length) return;
  if (!(await manualScanPayGate(db, deps)).blocked) return;
  throw conflict('MANUAL_SCAN_PAY_BLOCKED', '扫码收款通道正常：微信、支付宝请扫客人的付款码收（通道出故障时这里会自动放开）', { methods: manual });
}

/** 现在能用的付款码支付；没配置、门店关了的拒绝 */
async function adapterOrThrow(deps: Deps): Promise<PayTerminal> {
  const a = payTerminalAdapter(deps.config.integrations);
  if (!a)
    throw conflict(
      'PAY_TERMINAL_OFF',
      deps.config.integrations.liveConfigured.some((k) => (SCAN_LIVE_KEYS as readonly string[]).includes(k))
        ? '扫码收款已配置，等联调以后才能用；现在请手选微信 / 支付宝并核实到账'
        : '没有配置扫码收款；请手选微信 / 支付宝并核实到账',
    );
  if (!(await loadIntegrationSwitches(deps.sql)).payTerminal) throw conflict('PAY_TERMINAL_OFF', '门店关了扫码收款（后台「对外接口」）；请手选微信 / 支付宝并核实到账');
  return a;
}

// ───────────────────────── 读取 ─────────────────────────

async function refundsOf(db: Db, txIds: number[]): Promise<PayRefundView[]> {
  if (!txIds.length) return [];
  const rows = await db<PayRefundView[]>`
    SELECT r.id, r.tx_id, r.out_refund_no, r.amount_cents, r.reason, r.status, r.provider_refund_no, r.fail_reason, r.offline_note, r.offline_method,
           rf.refund_no, s.display_name AS staff_name, r.created_at
    FROM pay_refunds r JOIN staff s ON s.id = r.staff_id LEFT JOIN refunds rf ON rf.id = r.refund_id
    WHERE r.tx_id IN ${db(txIds)} ORDER BY r.id`;
  return rows.map((r) => ({ ...r, id: Number(r.id), txId: Number(r.txId), amountCents: Number(r.amountCents) }));
}

async function views(db: Db, where: Fragment): Promise<PayTxView[]> {
  const rows = await db<
    (Omit<PayTxView, 'consumed' | 'refunds' | 'scope'> & {
      consumedKind: PayConsumeKind | null;
      consumedId: number | null;
      consumedNo: string | null;
      visitIds: string[] | null;
      tableSessionIds: string[] | null;
      scopeTags: string[] | null;
      scopeTables: string[] | null;
      posDeskNo: string | null;
      posDetail: Record<string, string> | null;
    })[]
  >`
    SELECT t.id, t.out_trade_no, t.provider, t.purpose, t.amount_cents, t.status, t.provider_trade_no, t.paid_at, t.fail_reason, t.refund_cents,
           t.consumed_kind, t.consumed_id, t.visit_ids, t.table_session_ids,
           (SELECT array_agg(h.code ORDER BY h.code) FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ANY (t.visit_ids)) AS scope_tags,
           (SELECT array_agg(dt.name ORDER BY dt.name) FROM table_sessions ts JOIN dining_tables dt ON dt.id = ts.table_id WHERE ts.id = ANY (t.table_session_ids)) AS scope_tables,
           CASE t.consumed_kind WHEN 'checkout' THEN (SELECT checkout_no FROM checkouts WHERE id = t.consumed_id)
                                WHEN 'recharge' THEN (SELECT doc_no FROM recharges WHERE id = t.consumed_id)
                                WHEN 'team_leave' THEN (SELECT visit_no FROM visits WHERE id = t.consumed_id)
                                WHEN 'away_lock' THEN (SELECT visit_no FROM visits WHERE id = t.consumed_id) END AS consumed_no,
           t.staff_id, s.display_name AS staff_name, t.created_at, t.pos_desk_no, t.pos_detail
    FROM pay_transactions t JOIN staff s ON s.id = t.staff_id
    WHERE ${where}
    ORDER BY t.id DESC LIMIT 200`;
  const refunds = await refundsOf(
    db,
    rows.map((r) => Number(r.id)),
  );
  return rows.map(({ consumedKind, consumedId, consumedNo, visitIds, tableSessionIds, scopeTags, scopeTables, posDeskNo, posDetail, ...r }) => ({
    ...r,
    id: Number(r.id),
    staffId: Number(r.staffId),
    amountCents: Number(r.amountCents),
    refundCents: Number(r.refundCents),
    consumed: consumedKind ? { kind: consumedKind, id: Number(consumedId), docNo: consumedNo ?? '' } : null,
    scope:
      visitIds || tableSessionIds ? { visitIds: (visitIds ?? []).map(Number), tagCodes: scopeTags ?? [], tableSessionIds: (tableSessionIds ?? []).map(Number), tableNames: scopeTables ?? [] } : null,
    refunds: refunds.filter((x) => x.txId === Number(r.id)),
    // POS 刷卡的（docs/ALLINPAY.md 第 7 节）：这台 POS 叫什么、是不是还在等 POS 回结果由 pay-pos.ts 补上
    pos: posDeskNo ? { cashId: posDeskNo, terminalName: null, waiting: false, cardTail: posDetail?.cardTail ?? null, traceNo: posDetail?.traceNo ?? null, issuer: posDetail?.issuer ?? null } : null,
  }));
}

export async function payTxView(db: Db, id: number): Promise<PayTxView> {
  const [v] = await views(db, db`t.id = ${id}`);
  if (!v) throw notFound('扫码收款记录不存在');
  return v;
}

// ───────────────────────── 收款 ─────────────────────────

const StartInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  provider: z.enum(['wechat', 'alipay'], '请选择微信或支付宝'),
  purpose: z.enum(['checkout', 'recharge'], '用途不对'),
  amountCents: z.number('请填写金额').int('金额要是整数分').positive('金额要大于 0').max(10_000_000, '单笔最多 ¥100,000'),
  /** 付款码：只在这一次调用支付方时用，不存、不记 */
  authCode: z.string('请扫客人的付款码').trim().regex(AUTH_CODE_PATTERN, '付款码不对（16–24 位数字），请重新扫'),
  /** 收银台改版 CX54：结账扫的是为哪几张手牌（来访）或哪几桌（开台）收的；入账时要结其中的。不带时不进入请求摘要（不限） */
  visitIds: z.array(z.number().int().positive()).min(1).max(MAX_GROUP_CHECKOUT_VISITS, `一次最多合并 ${MAX_GROUP_CHECKOUT_VISITS} 张手牌`).optional(),
  tableSessionIds: z.array(z.number().int().positive()).min(1).max(10, '一次最多合并 10 桌').optional(),
  /** 防并发 BK3：页面上已经记进这次收款的几笔（分几笔收）；别的到账没入账的都拦。只用来核对，不进请求摘要 */
  attachedTxIds: z.array(z.number().int().positive()).max(20).optional(),
});

const abandoned = () => conflict('OP_ABANDONED', '这笔扫码收款已经确认作废，没有收款；请重新扫码');

const dateStamp = (d: Date) => d.toISOString().slice(2, 10).replaceAll('-', '');

const NO_TAIL_CHARS = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';
/**
 * 本店单号、退款编号后面的 6 位随机尾巴：序号是这一个库自己的，另一套实例、恢复过备份的库会排出同一个序号，
 * 而单号在支付方那边要全商户唯一——撞上了支付方会按旧的那一笔回答。加了尾巴就撞不上（docs/ALLINPAY.md 第 4.3 节）
 */
const noTail = () => Array.from({ length: 6 }, () => NO_TAIL_CHARS[randomInt(NO_TAIL_CHARS.length)]).join('');
/** 本店单号（扫码收款与 POS 推单共用）：YZP + 日期 + 8 位序号 + 6 位随机尾巴 */
export const newOutTradeNo = (id: string) => `YZP${dateStamp(new Date())}${id.padStart(8, '0')}${noTail()}`;

/** 记进对外调用记录的结果摘要 */
const payLog = (r: PayResult) => ({ status: r.status, providerTradeNo: r.providerTradeNo ?? null, error: r.error ?? null, ...r.info });
/** 支付方没受理（通道不对）的记成失败的调用：CX74 按它放开手工登记 */
const payFault = (r: PayResult) => (r.fault ? (r.error ?? '支付方没有受理') : null);

/** 同一笔上一次去支付方（收款、查询）是什么时候：页面每 3 秒问一次，不到支付方要求的间隔就只读本店的记录。只在本进程里记 */
const lastProviderCall = new Map<number, number>();
function touchProviderCall(id: number, at = Date.now()) {
  if (lastProviderCall.size > 2000) lastProviderCall.clear();
  lastProviderCall.set(id, at);
}

/** 结果回写：只认「支付中」的交易；支付方说还在等、查不到的不动 */
async function applyResult(db: Sql, id: number, r: PayResult): Promise<void> {
  if (r.status === 'paying' || r.status === 'unknown') return;
  await db.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [t] = await tx<{ status: string }[]>`SELECT status FROM pay_transactions WHERE id = ${id} FOR UPDATE`;
    if (!t || t.status !== 'paying') return;
    if (r.status === 'paid') {
      await tx`UPDATE pay_transactions SET status = 'paid', provider_trade_no = ${r.providerTradeNo ?? null}, paid_at = ${r.paidAt ?? new Date()}, updated_at = now() WHERE id = ${id}`;
    } else {
      await tx`UPDATE pay_transactions SET status = ${r.status}, fail_reason = ${(r.error ?? (r.status === 'closed' ? '已撤单' : '没付成')).slice(0, 200)}, updated_at = now() WHERE id = ${id}`;
    }
  });
}

async function callPay(deps: Deps, a: PayTerminal, t: { id: number; provider: PayProvider; outTradeNo: string; amountCents: number }, authCode: string, staffId: number): Promise<PayResult> {
  try {
    return await withCallLog(
      deps.sql,
      {
        kind: 'pay_terminal',
        provider: t.provider,
        action: 'pay',
        mode: a.mode,
        refType: 'pay_transaction',
        refId: t.id,
        request: { outTradeNo: t.outTradeNo, amountCents: t.amountCents, authCode: maskTail(authCode), ...(a.channel ? { via: a.channel } : {}) },
        staffId,
      },
      () => a.pay({ provider: t.provider, outTradeNo: t.outTradeNo, amountCents: t.amountCents, authCode, subject: '浴场消费' }),
      payLog,
      payFault,
    );
  } catch {
    // 断网、超时、回包验不过：结果不确定，按支付方查回为准
    return { status: 'unknown' };
  } finally {
    touchProviderCall(t.id);
  }
}

async function callQuery(deps: Deps, a: PayTerminal, t: { id: number; provider: PayProvider; outTradeNo: string; amountCents: number }): Promise<PayResult> {
  try {
    return await withCallLog(
      deps.sql,
      {
        kind: 'pay_terminal',
        provider: t.provider,
        action: 'query',
        mode: a.mode,
        refType: 'pay_transaction',
        refId: t.id,
        request: { outTradeNo: t.outTradeNo, ...(a.channel ? { via: a.channel } : {}) },
      },
      () => a.query({ provider: t.provider, outTradeNo: t.outTradeNo, amountCents: t.amountCents }),
      payLog,
      payFault,
    );
  } catch {
    return { status: 'unknown' };
  } finally {
    touchProviderCall(t.id);
  }
}

/** 去支付方撤单（事务外）：没撤成、还不能撤、没有回应的都是 closed=false，error 是能给收银员看的原因 */
async function callClose(
  deps: Deps,
  a: PayTerminal,
  t: { id: number; provider: PayProvider; outTradeNo: string; amountCents: number; createdAt: Date },
  staffId?: number,
): Promise<{ closed: boolean; error?: string }> {
  return withCallLog(
    deps.sql,
    {
      kind: 'pay_terminal',
      provider: t.provider,
      action: 'close',
      mode: a.mode,
      refType: 'pay_transaction',
      refId: t.id,
      request: { outTradeNo: t.outTradeNo, ...(a.channel ? { via: a.channel } : {}) },
      ...(staffId ? { staffId } : {}),
    },
    () => a.close({ provider: t.provider, outTradeNo: t.outTradeNo, amountCents: t.amountCents, createdAt: new Date(t.createdAt) }),
    (x) => ({ closed: x.closed, error: x.error ?? null }),
  ).catch(() => ({ closed: false }));
}

export async function startPay(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<{ tx: PayTxView; replayed: boolean }> {
  const input = parse(StartInput, raw);
  if (!can(actor, input.purpose === 'checkout' ? 'frontdesk.checkout' : 'recharge.create')) throw forbidden(input.purpose === 'checkout' ? '当前岗位不能结账收款' : '当前岗位不能充值');
  const a = await adapterOrThrow(deps);
  if (input.visitIds && input.tableSessionIds) throw badRequest('一笔扫码只能是为手牌或为桌台收的');
  if ((input.visitIds || input.tableSessionIds) && input.purpose !== 'checkout') throw badRequest('充值扫码不用带手牌');
  const visitIds = input.visitIds ? [...new Set(input.visitIds)].sort((x, y) => x - y) : null;
  const tableSessionIds = input.tableSessionIds ? [...new Set(input.tableSessionIds)].sort((x, y) => x - y) : null;
  const requestHash = hashRequest({
    provider: input.provider,
    purpose: input.purpose,
    amountCents: input.amountCents,
    ...(visitIds ? { visitIds } : {}),
    ...(tableSessionIds ? { tableSessionIds } : {}),
  });
  const seenShift = await openShiftOf(deps.sql, actor.id);
  const r = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await assertNotFenced(tx, input.clientKey, 'pay_terminal', abandoned);
    const [prev] = await tx<{ id: number; requestHash: string }[]>`SELECT id, request_hash FROM pay_transactions WHERE client_key = ${input.clientKey}`;
    if (prev) {
      if (prev.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已经用在另一笔扫码收款上，请刷新后重新扫码');
      return { id: Number(prev.id), replayed: true };
    }
    const shiftId = await lockPaymentShift(tx, actor.id, seenShift);
    // CX54：为哪几张手牌（桌）收的要是本店在店的；防并发 BK2：锁住它们再看有没有别处在收，一张手牌（一桌）只能一处收
    const target = { visitIds: visitIds ?? [], tableSessionIds: tableSessionIds ?? [] };
    await lockPayTarget(tx, target, '重新扫码');
    await assertNoPayConflict(tx, target, { actorId: actor.id, attachedTxIds: input.attachedTxIds });
    const [seq] = await tx<{ id: string }[]>`SELECT nextval('pay_transactions_id_seq')::text AS id`;
    const id = seq!.id;
    const outTradeNo = newOutTradeNo(id);
    await tx`
      INSERT INTO pay_transactions (id, out_trade_no, provider, adapter, purpose, amount_cents, client_key, request_hash, staff_id, shift_id, visit_ids, table_session_ids)
      VALUES (${id}, ${outTradeNo}, ${input.provider}, ${a.mode}, ${input.purpose}, ${input.amountCents}, ${input.clientKey}, ${requestHash}, ${actor.id}, ${shiftId}, ${visitIds}, ${tableSessionIds})`;
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'pay_terminal',
      targetType: 'pay_transaction',
      targetId: Number(id),
      detail: {
        op: 'start',
        outTradeNo,
        provider: input.provider,
        amountCents: input.amountCents,
        purpose: input.purpose,
        ...(visitIds ? { visitIds } : {}),
        ...(tableSessionIds ? { tableSessionIds } : {}),
      },
      ip,
    });
    return { id: Number(id), replayed: false };
  });
  if (!r.replayed) {
    const [t] = await deps.sql<{ outTradeNo: string }[]>`SELECT out_trade_no FROM pay_transactions WHERE id = ${r.id}`;
    const result = await callPay(deps, a, { id: r.id, provider: input.provider, outTradeNo: t!.outTradeNo, amountCents: input.amountCents }, input.authCode, actor.id);
    await applyResult(deps.sql, r.id, result);
  }
  return { tx: await payTxView(deps.sql, r.id), replayed: r.replayed };
}

/** 页面每 3 秒查一次：还在支付中的去支付方查（支付方要求查询间隔的，不到间隔只读本店的记录） */
export async function refreshPay(deps: Deps, id: number): Promise<PayTxView> {
  const [t] = await deps.sql<{ status: string; provider: PayProvider | 'bank_card'; outTradeNo: string; amountCents: number }[]>`
    SELECT status, provider, out_trade_no, amount_cents FROM pay_transactions WHERE id = ${id}`;
  if (!t) throw notFound('扫码收款记录不存在');
  // POS 刷卡的不在这里查（去云MIS 查走 pay-pos.ts）
  if (t.status === 'paying' && t.provider !== 'bank_card') {
    const a = payTerminalAdapter(deps.config.integrations);
    const tooSoon = !!a?.minQueryIntervalMs && Date.now() - (lastProviderCall.get(id) ?? 0) < a.minQueryIntervalMs;
    if (a && !tooSoon) await applyResult(deps.sql, id, await callQuery(deps, a, { id, provider: t.provider as PayProvider, outTradeNo: t.outTradeNo, amountCents: Number(t.amountCents) }));
  } else lastProviderCall.delete(id);
  return payTxView(deps.sql, id);
}

/** 每分钟：还在支付中的去查；超过 5 分钟没结果的撤单。返回处理了几笔 */
export async function sweepPaying(deps: Deps, now = new Date()): Promise<number> {
  const a = payTerminalAdapter(deps.config.integrations);
  if (!a) return 0;
  const rows = await deps.sql<{ id: number; provider: PayProvider; outTradeNo: string; amountCents: number; createdAt: Date }[]>`
    SELECT id, provider, out_trade_no, amount_cents, created_at FROM pay_transactions WHERE status = 'paying' AND provider IN ('wechat', 'alipay') ORDER BY id LIMIT 50`;
  // 支付方要求下单后更久才能撤的（通联 5 分钟），照长的那个
  const closeAfterMs = Math.max(PAYING_CLOSE_AFTER_MS, a.closeAfterMs ?? 0);
  let n = 0;
  for (const t of rows) {
    const id = Number(t.id);
    const tx = { id, provider: t.provider, outTradeNo: t.outTradeNo, amountCents: Number(t.amountCents), createdAt: new Date(t.createdAt) };
    const r = await callQuery(deps, a, tx);
    if (r.status !== 'paying' && r.status !== 'unknown') {
      await applyResult(deps.sql, id, r);
      n += 1;
    } else if (now.getTime() - tx.createdAt.getTime() > closeAfterMs) {
      const c = await callClose(deps, a, tx);
      if (c.closed) {
        await applyResult(deps.sql, id, { status: 'closed', error: '超过 5 分钟没有结果，已去支付方撤单' });
        n += 1;
      }
    }
  }
  return n;
}

/**
 * 收银台改版 CX57：结果不确定（支付中、查不到）的一笔，收银员先「撤销这次扫码」才能换收款方式：
 * 先去支付方查一次（已经付了的不撤，照到账处理），没付的去支付方撤单，撤成了记「已撤单」。撤不掉的照旧支付中，页面上继续等或查回。
 */
export async function cancelPay(deps: Deps, id: number, actor: Actor): Promise<PayTxView> {
  const [t] = await deps.sql<{ status: string; provider: PayProvider | 'bank_card'; outTradeNo: string; amountCents: number; staffId: number; createdAt: Date }[]>`
    SELECT status, provider, out_trade_no, amount_cents, staff_id, created_at FROM pay_transactions WHERE id = ${id}`;
  if (!t) throw notFound('扫码收款记录不存在');
  if (t.provider === 'bank_card') throw conflict('POS_NO_CANCEL', 'POS 刷卡没有撤单：在 POS 上核实没刷成以后点「确认没收」');
  if (Number(t.staffId) !== actor.id && !can(actor, 'frontdesk.refund')) throw forbidden('不是你扫的这一笔，请值班经理处理');
  if (t.status !== 'paying') return payTxView(deps.sql, id);
  const a = payTerminalAdapter(deps.config.integrations);
  if (!a) throw conflict('PAY_TERMINAL_OFF', '扫码收款现在没有配置，撤不了；请值班经理到商户后台核对这一笔');
  const tx = { id, provider: t.provider, outTradeNo: t.outTradeNo, amountCents: Number(t.amountCents), createdAt: new Date(t.createdAt) };
  const q = await callQuery(deps, a, tx);
  if (q.status !== 'paying' && q.status !== 'unknown') {
    await applyResult(deps.sql, id, q);
    return payTxView(deps.sql, id);
  }
  // 还不能撤（通联要下单满 5 分钟，TL9）、没撤成的：适配器给了原因就照它说
  const c = await callClose(deps, a, tx, actor.id);
  if (!c.closed) throw conflict('PAY_CLOSE_FAILED', c.error ?? '支付方没撤成：先别换收款方式，过一会儿点「查回」看客人付了没有');
  await applyResult(deps.sql, id, { status: 'closed', error: '收银员撤销了这次扫码' });
  return payTxView(deps.sql, id);
}

// ───────────────────────── 入账、解开 ─────────────────────────

/**
 * 结账 / 充值入账时用掉一笔扫码收款（调用方已经锁好自己的业务行）：锁交易一行，核对到账、没被用过、没退过款、方式与金额一致。
 * 返回支付方单号（记在收款明细 / 充值单的参考号上）。
 */
/**
 * 入账前锁住这笔扫码收款并核对（结账、充值）：到账、没用过、没退过，方式与金额一致；
 * 收银台改版 CX54：结账收的与充值收的不能互挪；结账扫的只能回到扫码时的那几张手牌（桌），挪去结别的要值班经理授权（pay_tx_reuse，
 * 交易锁之后核销），记一条审计进日报「扫码收款挪用」。target 是这次结的来访或开台（充值不带）
 */
export async function lockPayTxForUse(
  tx: Tx,
  id: number,
  expect: {
    provider: string;
    amountCents: number;
    kind: PayPurpose;
    target?: {
      visitIds: readonly number[];
      tableSessionIds: readonly number[];
      /** CX12：这次一起先付的留下的几张手牌（扫码时为它们收的也算这次的，不用授权；挪用授权照旧只绑结的那几张） */
      alsoVisitIds?: readonly number[];
      docNo: string;
      date: string;
      actor: Actor;
      /** 挪用的授权与核销它的函数（auth/grants 的 consumePayTxReuseGrant；由结账传进来，免得这里引授权模块成环） */
      reuse?: {
        grantId: string;
        consume: (
          tx: Tx,
          o: { grantId: string; actor: Actor; txId: number; visitIds: readonly number[]; tableSessionIds: readonly number[]; usedRef: string },
        ) => Promise<{ approverId: number; approverName: string; reason: string }>;
      };
    };
  },
): Promise<string> {
  const [t] = await tx<
    {
      status: string;
      provider: string;
      purpose: PayPurpose;
      amountCents: number;
      consumedKind: string | null;
      refundCents: number;
      providerTradeNo: string | null;
      outTradeNo: string;
      visitIds: string[] | null;
      tableSessionIds: string[] | null;
    }[]
  >`
    SELECT status, provider, purpose, amount_cents, consumed_kind, refund_cents, provider_trade_no, out_trade_no, visit_ids, table_session_ids
    FROM pay_transactions WHERE id = ${id} FOR UPDATE`;
  if (!t) throw notFound('扫码收款记录不存在，请刷新后重试');
  if (t.status !== 'paid') throw conflict('PAY_TX_NOT_PAID', '这笔扫码收款还没到账，不能入账');
  if (t.consumedKind) throw conflict('PAY_TX_USED', '这笔扫码收款已经入过账了，不能再用');
  if (Number(t.refundCents) > 0) throw conflict('PAY_TX_REFUNDED', '这笔扫码收款已经申请过原路退回，不能再入账');
  if (t.provider !== expect.provider) throw unprocessable('PAY_TX_MISMATCH', `这笔扫码收款是${PAYMENT_METHOD_LABELS[t.provider as 'wechat'] ?? t.provider}，和登记的收款方式不一样`);
  if (Number(t.amountCents) !== expect.amountCents) throw unprocessable('PAY_TX_MISMATCH', `这笔扫码收款是 ${formatYuan(Number(t.amountCents))}，和登记的金额不一样`);
  if (t.purpose !== expect.kind) {
    throw unprocessable(
      'PAY_TX_PURPOSE',
      t.purpose === 'recharge' ? '这笔扫码是充值收的，不能用来结账（结账的钱与充值的钱不能互挪）' : '这笔扫码是结账收的，不能用来充值（结账的钱与充值的钱不能互挪）',
    );
  }
  const scopeVisits = t.visitIds?.map(Number) ?? null;
  const scopeTables = t.tableSessionIds?.map(Number) ?? null;
  if (scopeVisits || scopeTables) {
    const target = expect.target;
    const own = !!target && (scopeVisits ? scopeVisits.some((x) => target.visitIds.includes(x) || !!target.alsoVisitIds?.includes(x)) : scopeTables!.some((x) => target.tableSessionIds.includes(x)));
    if (!own) {
      const [from] = await tx<{ names: string[] | null }[]>`
        SELECT CASE WHEN ${scopeVisits !== null}
                    THEN (SELECT array_agg(h.code ORDER BY h.code) FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ANY (${scopeVisits ?? []}::bigint[]))
                    ELSE (SELECT array_agg(dt.name ORDER BY dt.name) FROM table_sessions ts JOIN dining_tables dt ON dt.id = ts.table_id WHERE ts.id = ANY (${scopeTables ?? []}::bigint[])) END AS names`;
      const fromText = `${scopeVisits ? '手牌' : '桌台'} ${(from?.names ?? []).join('、')}`;
      if (!target?.reuse) {
        throw conflict('PAY_TX_OTHER_TAG', `这笔扫码是${fromText}的钱，挪到这次结账要值班经理授权`, { txId: id, from: fromText });
      }
      const g = await target.reuse.consume(tx, {
        grantId: target.reuse.grantId,
        actor: target.actor,
        txId: id,
        visitIds: target.visitIds,
        tableSessionIds: target.tableSessionIds,
        usedRef: `checkout:${target.docNo}`,
      });
      await writeAudit(tx, {
        staffId: target.actor.id,
        action: 'pay_terminal',
        targetType: 'pay_transaction',
        targetId: id,
        detail: {
          op: 'reuse',
          outTradeNo: t.outTradeNo,
          amountCents: Number(t.amountCents),
          from: fromText,
          checkoutNo: target.docNo,
          reason: g.reason,
          approverId: g.approverId,
          approverName: g.approverName,
        },
        businessDate: target.date,
      });
    }
  }
  return t.providerTradeNo!;
}

export async function markPayTxUsed(tx: Tx, id: number, kind: PayConsumeKind, targetId: number, staffId: number) {
  await tx`UPDATE pay_transactions SET consumed_kind = ${kind}, consumed_id = ${targetId}, updated_at = now() WHERE id = ${id}`;
  await tx`INSERT INTO pay_tx_events (tx_id, action, kind, target_id, staff_id) VALUES (${id}, 'consume', ${kind}, ${targetId}, ${staffId})`;
}

/**
 * 收款区收预付时的扫码与手工登记（团员结账离场 CX89、锁牌外出 AW3，收款方式「和普通买单完全一样」）：手工登记的微信、支付宝在扫码通道正常时
 * 不收（CX74，与结账同一个开关）；扫码收的在锁住来访以后按交易 id 升序锁住核对——到账、没用过、没退过、方式与金额一致、是这几张牌扫的
 * （别的手牌扫的钱不能挪来，CX54）——记成被这次用掉（consumed_id 是第一张牌的来访）。返回每笔扫码的支付方单号（记在预付的参考号上）
 */
export async function claimPrepayScans(
  tx: Tx,
  deps: Deps,
  a: {
    payments: readonly { method: string; amount: number; payTxId?: number | undefined }[];
    visitIds: readonly number[];
    kind: Extract<PayConsumeKind, 'team_leave' | 'away_lock'>;
    consumedId: number;
    actor: Actor;
    date: string;
  },
): Promise<Map<number, string>> {
  await assertManualScanPayAllowed(
    tx,
    deps,
    a.payments.filter((p) => !p.payTxId).map((p) => p.method),
  );
  const scans = a.payments.filter((p): p is typeof p & { payTxId: number } => !!p.payTxId);
  if (new Set(scans.map((p) => p.payTxId)).size !== scans.length) throw unprocessable('PAY_TX_USED', '同一笔扫码收款写了两次，请刷新后重试');
  const refs = new Map<number, string>();
  for (const p of [...scans].sort((x, y) => x.payTxId - y.payTxId)) {
    const target = { visitIds: a.visitIds, tableSessionIds: [], docNo: '', date: a.date, actor: a.actor };
    refs.set(p.payTxId, await lockPayTxForUse(tx, p.payTxId, { provider: p.method, amountCents: p.amount, kind: 'checkout', target }));
    await markPayTxUsed(tx, p.payTxId, a.kind, a.consumedId, a.actor.id);
  }
  return refs;
}

/** 反结账：解开这张结账单用过的扫码收款（id 升序锁），回到「没入账」；不自动退钱 */
export async function releasePayTxs(tx: Tx, kind: PayPurpose, targetId: number, staffId: number, note: string): Promise<number> {
  const rows = await tx<{ id: number }[]>`
    SELECT id FROM pay_transactions WHERE consumed_kind = ${kind} AND consumed_id = ${targetId} ORDER BY id FOR UPDATE`;
  for (const r of rows) {
    await tx`UPDATE pay_transactions SET consumed_kind = NULL, consumed_id = NULL, updated_at = now() WHERE id = ${r.id}`;
    await tx`INSERT INTO pay_tx_events (tx_id, action, kind, target_id, note, staff_id) VALUES (${r.id}, 'release', ${kind}, ${targetId}, ${note.slice(0, 200)}, ${staffId})`;
  }
  return rows.length;
}

/**
 * 反结账：外出、团员离场时扫码收、在这张结账单上抵掉的预付，那笔扫码也回到「没入账」（CW23）——交易记的是被那次外出 / 离场用掉，
 * 上面按结账单找不到它。只解开整笔钱都抵在这张单上、也没退过的；预付那几行不动（各种预付反结账以后都不回到押着）。
 * 一笔扫码由几张手牌分着用、还有别的手牌的份的不解开：没入账的是整笔退，会把别人那份也退掉，或者退两次。
 * 同一张手牌上一次抵掉、那张单已经反结账的不算还在用：那时解开过，才能又拿来付这一次
 */
export async function releasePrepayTxs(tx: Tx, checkoutId: number, staffId: number, note: string): Promise<void> {
  const rows = await tx<{ id: number; kind: PayConsumeKind; targetId: number }[]>`
    SELECT t.id, t.consumed_kind AS kind, t.consumed_id AS target_id FROM pay_transactions t
    WHERE t.id IN (SELECT pay_tx_id FROM tag_deposits WHERE checkout_id = ${checkoutId} AND pay_tx_id IS NOT NULL)
      AND t.consumed_kind IN ('away_lock', 'team_leave') AND t.refund_cents = 0
      AND NOT EXISTS (
        SELECT 1 FROM tag_deposits o LEFT JOIN checkouts oc ON oc.id = o.checkout_id
        WHERE o.pay_tx_id = t.id AND o.checkout_id IS DISTINCT FROM ${checkoutId}
          AND (oc.status IS DISTINCT FROM 'voided' OR o.visit_id NOT IN (SELECT visit_id FROM tag_deposits WHERE checkout_id = ${checkoutId} AND pay_tx_id = t.id)))
    ORDER BY t.id FOR UPDATE OF t`;
  for (const r of rows) {
    await tx`UPDATE pay_transactions SET consumed_kind = NULL, consumed_id = NULL, updated_at = now() WHERE id = ${r.id}`;
    await tx`INSERT INTO pay_tx_events (tx_id, action, kind, target_id, note, staff_id) VALUES (${r.id}, 'release', ${r.kind}, ${r.targetId}, ${note.slice(0, 200)}, ${staffId})`;
  }
}

// ───────────────────────── 原路退回 ─────────────────────────

const refundNo = (id: string | number) => `YZR${dateStamp(new Date())}${String(id).padStart(8, '0')}${noTail()}`;

async function insertRefund(tx: Tx, a: { txId: number; amountCents: number; reason: string; refundId: number | null; clientKey: string | null; staffId: number }) {
  const [seq] = await tx<{ id: string }[]>`SELECT nextval('pay_refunds_id_seq')::text AS id`;
  const id = seq!.id;
  await tx`
    INSERT INTO pay_refunds (id, tx_id, out_refund_no, amount_cents, reason, refund_id, client_key, staff_id)
    VALUES (${id}, ${a.txId}, ${refundNo(id)}, ${a.amountCents}, ${a.reason}, ${a.refundId}, ${a.clientKey}, ${a.staffId})`;
  await tx`UPDATE pay_transactions SET refund_cents = refund_cents + ${a.amountCents}, updated_at = now() WHERE id = ${a.txId}`;
  return Number(id);
}

/**
 * 收银台改版 CX52：结账时多扫的部分原路退回（调用方在结账事务里、已用 lockPayTxForUse 锁好这笔交易）。
 * 写待退与审计（日报「收款中原路退回」），返回待退的记录，结账提交以后 processRefunds 去支付方退。
 */
export async function refundOverScan(tx: Tx, a: { txId: number; amountCents: number; staffId: number; checkoutNo: string; date: string }): Promise<number> {
  const id = await insertRefund(tx, { txId: a.txId, amountCents: a.amountCents, reason: `结账多扫，自动原路退回（${a.checkoutNo}）`, refundId: null, clientKey: null, staffId: a.staffId });
  const [t] = await tx<{ outTradeNo: string }[]>`SELECT out_trade_no FROM pay_transactions WHERE id = ${a.txId}`;
  await writeAudit(tx, {
    staffId: a.staffId,
    action: 'pay_terminal',
    targetType: 'pay_transaction',
    targetId: a.txId,
    // refundId：日报按它看这笔原路退成没有（没退成改线下已退的不在「收款中原路退回」重复记金额，#332）
    detail: { op: 'refund_overscan', outTradeNo: t!.outTradeNo, amountCents: a.amountCents, checkoutNo: a.checkoutNo, refundId: id },
    businessDate: a.date,
  });
  return id;
}

/**
 * 收银台改版 CX13：扫码先付的预付（tag_deposits.pay_tx_id）退钱都原路退回付款人——留下的那张结账时多出来的部分，或单独退掉 / 撤销来访时整笔。
 * 在押金一行锁之后锁交易一行（insertRefund 更新它）；返回待退记录，提交以后由调用方 processRefunds 去支付方退
 */
export async function refundLinkedDeposit(tx: Tx, a: { txId: number; amountCents: number; staffId: number; depositNo: string; why: string; date: string }): Promise<number> {
  await tx`SELECT id FROM pay_transactions WHERE id = ${a.txId} FOR UPDATE`;
  const id = await insertRefund(tx, {
    txId: a.txId,
    amountCents: a.amountCents,
    reason: `${a.why}，原路退回付款人（${a.depositNo}）`.slice(0, 200),
    refundId: null,
    clientKey: null,
    staffId: a.staffId,
  });
  const [t] = await tx<{ outTradeNo: string }[]>`SELECT out_trade_no FROM pay_transactions WHERE id = ${a.txId}`;
  await writeAudit(tx, {
    staffId: a.staffId,
    action: 'pay_terminal',
    targetType: 'pay_transaction',
    targetId: a.txId,
    // refundId：日报按它看这笔原路退成没有（同 refund_overscan，#332）
    detail: { op: 'refund_stay_prepay', outTradeNo: t!.outTradeNo, amountCents: a.amountCents, depositNo: a.depositNo, reason: a.why, refundId: id },
    businessDate: a.date,
  });
  return id;
}

/**
 * 退款单（refunds.ts）上原路退回的部分：在结账单之后按交易 id 升序锁这张结账单用这种方式扫码收的交易，按还能退的分配，写待退。
 * 返回待退的记录（事务提交以后由调用方 processRefunds 去支付方退）；扫码收的不够退的抛错。
 */
export async function queueCheckoutRefund(tx: Tx, a: { checkoutId: number; provider: string; amountCents: number; reason: string; refundId: number; staffId: number }): Promise<number[]> {
  // CX12：替留下的手牌先付的那部分（押着的、或已在那张手牌结账时抵掉的）不是这张结账单的钱，不能从这里退；
  // 单独退掉的预付已经算进 refund_cents，不再扣（多出的原路退回也算进了 refund_cents，这里照旧扣着：少退不多退）
  // 只扣这张结账单替别人付的：反结账解开、又挂到这张单上的扫码，名下还留着原来那张外出 / 离场的预付（抵在作废的单上），那不是别人的钱
  const txs = await tx<{ id: number; amountCents: number; refundCents: number; stayCents: number }[]>`
    SELECT t.id, t.amount_cents, t.refund_cents,
           (SELECT COALESCE(sum(d.amount), 0) FROM tag_deposits d
            WHERE d.pay_tx_id = t.id AND d.paid_in_checkout_id = ${a.checkoutId} AND (d.status = 'held' OR d.refund_kind = 'checkout'))::bigint AS stay_cents
    FROM pay_transactions t
    WHERE t.consumed_kind = 'checkout' AND t.consumed_id = ${a.checkoutId} AND t.provider = ${a.provider} ORDER BY t.id FOR UPDATE OF t`;
  let left = a.amountCents;
  const ids: number[] = [];
  for (const t of txs) {
    const can = Number(t.amountCents) - Number(t.refundCents) - Number(t.stayCents);
    if (can <= 0 || left <= 0) continue;
    const take = Math.min(can, left);
    ids.push(await insertRefund(tx, { txId: Number(t.id), amountCents: take, reason: a.reason, refundId: a.refundId, clientKey: null, staffId: a.staffId }));
    left -= take;
  }
  if (left > 0)
    throw unprocessable(
      'PAY_REFUND_OVER',
      `这张结账单${PAYMENT_METHOD_LABELS[a.provider as 'wechat'] ?? a.provider}扫码收的钱只够原路退 ${formatYuan(a.amountCents - left)}；多出的请不勾「原路退回」，登记商户后台的退款单号`,
    );
  return ids;
}

/**
 * 去支付方退（事务外）：只处理「退款中」的；结果回写。
 *   · 支付方要求到账后等一阵才能退的（通联：部分退、隔天退要满 5 分钟，TL10），没到时间的这一次不发，留在「退款中」，每分钟的任务到时间再发；
 *   · 支付方说还在处理、或者发出去没有回应的，也留在「退款中」（TL11）：下一分钟用原来的退款编号再问，支付方按编号只退一次。
 *     没有回应不能记成「退款失败」——那一笔可能已经退了，记成失败以后改「线下已退」再给一次就是退两次；
 *   · 支付方明确说没退成的才记「退款失败」（可以重试或改线下已退）。
 */
export async function processRefunds(deps: Deps, ids: number[]): Promise<void> {
  const a = payTerminalAdapter(deps.config.integrations);
  for (const id of ids) {
    const [r] = await deps.sql<
      {
        status: string;
        outRefundNo: string;
        amountCents: number;
        reason: string;
        outTradeNo: string;
        provider: PayProvider | 'bank_card';
        totalCents: number;
        refundCents: number;
        providerTradeNo: string | null;
        paidAt: Date | null;
      }[]
    >`
      SELECT r.status, r.out_refund_no, r.amount_cents, r.reason, t.out_trade_no, t.provider, t.amount_cents AS total_cents, t.refund_cents, t.provider_trade_no, t.paid_at
      FROM pay_refunds r JOIN pay_transactions t ON t.id = r.tx_id WHERE r.id = ${id}`;
    if (!r || r.status !== 'pending') continue;
    const amountCents = Number(r.amountCents);
    const totalCents = Number(r.totalCents);
    const paidAt = r.paidAt ? new Date(r.paidAt) : null;
    // 这一条把整笔都退掉、这笔交易上也没有别的退款
    const full = amountCents === totalCents && Number(r.refundCents) === amountCents;
    let result: RefundResult;
    // POS 刷卡的不走接口退（TL15）：在 POS 上撤销 / 退货，再登记「线下已退」
    if (r.provider === 'bank_card') result = { status: 'failed', error: 'POS 刷卡的钱要在 POS 上退（当天撤销、隔天退货）：退了以后点「线下已退」选银行卡登记，不要另给客人现金' };
    else if (!a) result = { status: 'failed', error: '扫码收款现在没有配置，退不了：不要另给客人现金，请值班经理在商户后台退了以后登记「线下已退」' };
    else if (paidAt && (a.refundWaitMs?.({ paidAt, full }) ?? 0) > 0) continue;
    else {
      result = await withCallLog(
        deps.sql,
        {
          kind: 'pay_terminal',
          provider: r.provider,
          action: 'refund',
          mode: a.mode,
          refType: 'pay_refund',
          refId: id,
          request: { outTradeNo: r.outTradeNo, outRefundNo: r.outRefundNo, amountCents, ...(a.channel ? { via: a.channel } : {}) },
        },
        () =>
          a.refund({
            provider: r.provider as PayProvider,
            outTradeNo: r.outTradeNo,
            providerTradeNo: r.providerTradeNo,
            outRefundNo: r.outRefundNo,
            amountCents,
            totalCents,
            reason: r.reason,
            paidAt,
            full,
          }),
        (x) => ({ status: x.status, providerRefundNo: x.providerRefundNo ?? null, error: x.error ?? null, ...x.info }),
      ).catch((): RefundResult => ({ status: 'pending' }));
    }
    await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      const [cur] = await tx<{ status: string }[]>`SELECT status FROM pay_refunds WHERE id = ${id} FOR UPDATE`;
      if (cur?.status !== 'pending') return;
      if (result.status === 'done') {
        await tx`UPDATE pay_refunds SET status = 'done', provider_refund_no = ${result.providerRefundNo ?? r.outRefundNo}, done_at = now(), updated_at = now() WHERE id = ${id}`;
      } else if (result.status === 'failed') {
        await tx`UPDATE pay_refunds SET status = 'failed', fail_reason = ${(result.error ?? '退款失败').slice(0, 200)}, updated_at = now() WHERE id = ${id}`;
      } else {
        // 还在处理、没有回应：留在「退款中」，记下这次问过的时刻（每分钟的任务隔 1 分钟再问）
        await tx`UPDATE pay_refunds SET updated_at = now() WHERE id = ${id}`;
      }
    });
  }
}

const Reason = z.string('请写原因').trim().min(2, '请写原因（至少 2 个字）').max(200, '原因最多 200 个字');

/** 退款这一刻的营业日（审计记上，日报按它找） */
const refundDate = async (db: Db, deps: Deps) => businessDateOf(new Date(), deps.config.timezone, (await loadSettings(db)).businessDayStartHour);

/**
 * 收银台改版 CX55：没有「原路退回」权限的（收银员）只能退自己扫的、扫码后 30 分钟内、还在扫码时的那个班次上（班次没交班、本人没离开）；
 * 其余请值班经理退。
 */
async function assertSelfRefund(tx: Tx, t: { staffId: number; shiftId: number | null; ageMinutes: number }, actor: Actor): Promise<void> {
  const manager = (why: string) => new AppError(403, 'SCAN_REFUND_NEEDS_MANAGER', `${why}：请值班经理退`);
  if (Number(t.staffId) !== actor.id) throw manager('不是你扫的');
  if (Number(t.ageMinutes) > SCAN_SELF_REFUND_MINUTES) throw manager(`扫码已经超过 ${SCAN_SELF_REFUND_MINUTES} 分钟`);
  const [on] = t.shiftId
    ? await tx<{ ok: boolean }[]>`
        SELECT true AS ok FROM shifts s WHERE s.id = ${t.shiftId} AND s.status = 'open'
          AND (s.staff_id = ${actor.id} OR EXISTS (SELECT 1 FROM shift_members m WHERE m.shift_id = s.id AND m.staff_id = ${actor.id} AND m.left_at IS NULL))`
    : [];
  if (!on) throw manager('扫码时的班次已经交班或你已离开');
}

/** 没入账的扫码收款整笔原路退回 */
export async function refundUnconsumed(deps: Deps, txId: number, raw: unknown, actor: Actor, ip?: string): Promise<PayTxView> {
  const input = parse(z.object({ clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'), reason: Reason }), raw);
  const ids = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [prev] = await tx<{ id: number; txId: number }[]>`SELECT id, tx_id FROM pay_refunds WHERE client_key = ${input.clientKey}`;
    if (prev) {
      if (Number(prev.txId) !== txId) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已经用在另一笔退款上，请刷新后重试');
      return [Number(prev.id)];
    }
    const [t] = await tx<{ status: string; consumedKind: string | null; refundCents: number; amountCents: number; outTradeNo: string; staffId: number; shiftId: number | null; ageMinutes: number }[]>`
      SELECT status, consumed_kind, refund_cents, amount_cents, out_trade_no, staff_id, shift_id,
             extract(epoch FROM now() - created_at) / 60 AS age_minutes
      FROM pay_transactions WHERE id = ${txId} FOR UPDATE`;
    if (!t) throw notFound('扫码收款记录不存在');
    if (!can(actor, 'frontdesk.refund')) await assertSelfRefund(tx, t, actor);
    if (t.status !== 'paid') throw conflict('PAY_TX_NOT_PAID', '这笔没到账，不用退');
    if (t.consumedKind) throw conflict('PAY_TX_USED', '这笔已经入账了：要退请开退款单（原路退回）或反结账');
    // CX52：结账时多扫的部分已经原路退了、后来又反结账解开的，退剩下的
    const left = Number(t.amountCents) - Number(t.refundCents);
    if (left <= 0) throw conflict('PAY_TX_REFUNDED', '这笔已经申请过原路退回');
    const id = await insertRefund(tx, { txId, amountCents: left, reason: input.reason, refundId: null, clientKey: input.clientKey, staffId: actor.id });
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'pay_terminal',
      targetType: 'pay_transaction',
      targetId: txId,
      detail: { op: 'refund_unconsumed', outTradeNo: t.outTradeNo, amountCents: left, reason: input.reason, refundId: id },
      ip,
      // CX70：进那一天的日报「收款中原路退回」
      businessDate: await refundDate(tx, deps),
    });
    return [id];
  });
  await processRefunds(deps, ids);
  return payTxView(deps.sql, txId);
}

/** 原路退款失败的：重试，或改成线下已退（写明怎么退的） */
/** 原路退款请求发出去以后等这么久还停在「退款中」，才再去支付方退一次（同一个退款编号，支付方只退一次） */
export const REFUND_RESUME_AFTER_MS = 60_000;

/**
 * 每分钟：停在「退款中」超过 1 分钟的再去退一次（Codex 审查 55ccc5e 后补）——记下退款以后进程停了、没去支付方退的，
 * 支付方要求等到账满 5 分钟才能退的，支付方还在处理、上一次没有回应的（TL10、TL11）。
 * 用原来的退款编号，支付方按它去重；没配置扫码收款时记「退款失败」，页面上可以改「线下已退」。
 */
export async function sweepRefunds(deps: Deps, now = new Date()): Promise<number> {
  const rows = await deps.sql<{ id: number }[]>`
    SELECT id FROM pay_refunds WHERE status = 'pending' AND updated_at < ${new Date(now.getTime() - REFUND_RESUME_AFTER_MS)} ORDER BY id LIMIT 50`;
  if (!rows.length) return 0;
  await processRefunds(
    deps,
    rows.map((r) => Number(r.id)),
  );
  return rows.length;
}

export async function resolveRefund(deps: Deps, refundId: number, raw: unknown, actor: Actor, ip?: string): Promise<PayTxView> {
  const input = parse(
    z.discriminatedUnion('action', [
      z.object({ action: z.literal('retry') }),
      z
        .object({
          action: z.literal('offline'),
          note: Reason,
          // CX56：必须选实际怎么退的；现金要选从哪个钱箱拿的（记进那个班次，交班应有现金扣掉）
          method: z.enum(PAY_OFFLINE_METHODS, '请选实际怎么退的'),
          shiftId: z.number().int().positive().nullish(),
        })
        .refine((x) => x.method !== 'cash' || !!x.shiftId, { message: '现金退的请选从哪个钱箱拿的', path: ['shiftId'] }),
    ]),
    raw,
  );
  const txId = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    // 线下已退是终态（迁移 148、931：以后方式、钱箱、经过都不能改）：内容一样的原样重提先回原结果，不看钱箱交没交班（#332 第三节）
    if (input.action === 'offline') {
      const drawer = input.method === 'cash' ? input.shiftId! : null;
      const [done] = await tx<{ txId: number }[]>`
        SELECT tx_id FROM pay_refunds WHERE id = ${refundId} AND status = 'offline' AND offline_method = ${input.method} AND offline_note = ${input.note}
          AND offline_shift_id IS NOT DISTINCT FROM ${drawer}::bigint`;
      if (done) return Number(done.txId);
    }
    // 现金退：先对钱箱的班次加共享锁（与退款、反结账同一协议），再锁退款一行
    const shiftId = input.action === 'offline' && input.method === 'cash' ? await lockRefundShift(tx, input.shiftId!) : null;
    const [r] = await tx<{ status: string; txId: number; amountCents: number }[]>`SELECT status, tx_id, amount_cents FROM pay_refunds WHERE id = ${refundId} FOR UPDATE`;
    if (!r) throw notFound('原路退款记录不存在');
    if (input.action === 'retry') {
      if (r.status === 'pending') return Number(r.txId);
      if (r.status !== 'failed') throw conflict('INVALID_STATE', '只有退款失败的能重试');
      await tx`UPDATE pay_refunds SET status = 'pending', fail_reason = NULL, updated_at = now() WHERE id = ${refundId}`;
    } else {
      if (r.status === 'offline') return Number(r.txId);
      if (r.status !== 'failed') throw conflict('INVALID_STATE', '只有退款失败的能改成线下已退');
      await tx`UPDATE pay_refunds SET status = 'offline', offline_note = ${input.note}, offline_method = ${input.method}, offline_shift_id = ${shiftId},
                                      updated_at = now() WHERE id = ${refundId}`;
    }
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'pay_terminal',
      targetType: 'pay_refund',
      targetId: refundId,
      detail: {
        op: input.action,
        ...(input.action === 'offline' ? { note: input.note, method: input.method, amountCents: Number(r.amountCents), ...(shiftId ? { shiftId } : {}) } : {}),
      },
      ip,
      // CX70：改成线下已退的进那一天的日报「线下已退」
      businessDate: await refundDate(tx, deps),
    });
    return Number(r.txId);
  });
  if (input.action === 'retry') await processRefunds(deps, [refundId]);
  return payTxView(deps.sql, txId);
}

// ───────────────────────── 路由 ─────────────────────────

export function registerPayTerminalRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const payers = guardAny('frontdesk.checkout', 'recharge.create');
  app.get('/api/pay/terminal/status', { preHandler: payers }, async () => payTerminalStatus(deps));
  app.post('/api/pay/terminal', { preHandler: payers, bodyLimit: LARGE_GROUP_BODY_LIMIT }, async (req, reply) => {
    const r = await startPay(deps, req.body, req.actor, req.ip);
    reply.code(r.replayed ? 200 : 201);
    return r.tx;
  });
  /** 没入账、退款失败的（前台顶上的提示与处理）：全店的，最多 200 笔 */
  app.get('/api/pay/terminal/open', { preHandler: payers }, async () =>
    views(
      sql,
      sql`(t.status = 'paid' AND t.consumed_kind IS NULL AND t.refund_cents < t.amount_cents) OR t.status = 'paying' OR EXISTS (SELECT 1 FROM pay_refunds r WHERE r.tx_id = t.id AND r.status IN ('pending', 'failed'))`,
    ),
  );
  app.get('/api/pay/terminal/:id', { preHandler: payers }, async (req) => refreshPay(deps, parse(idParam, req.params).id));
  // 结果待确认：按操作编号查回（交易在调支付方之前就提交了，查不到就是请求没到）；确认作废后原请求即使到达也不生效
  const KeyParam = z.object({ key: z.uuid('操作编号格式不正确') });
  app.get('/api/pay/terminal/by-key/:key', { preHandler: payers }, async (req) => {
    const { key } = parse(KeyParam, req.params);
    const [t] = await sql<{ id: number }[]>`SELECT id FROM pay_transactions WHERE client_key = ${key}`;
    if (!t) throw new AppError(404, 'NOT_FOUND', '没有查到这笔扫码收款（请求可能没到服务器）');
    return refreshPay(deps, Number(t.id));
  });
  app.post('/api/pay/terminal/by-key/:key/abandon', { preHandler: payers }, async (req) => {
    const { key } = parse(KeyParam, req.params);
    const r = await sql.begin(async (tx) => fenceKey(tx, key, 'pay_terminal', req.actor.id));
    if ('existingOpType' in r) {
      const [t] = await sql<{ id: number }[]>`SELECT id FROM pay_transactions WHERE client_key = ${key}`;
      return { abandoned: false, tx: t ? await refreshPay(deps, Number(t.id)) : null };
    }
    return { abandoned: true, tx: null };
  });
  app.post('/api/pay/terminal/:id/cancel', { preHandler: payers }, async (req) => cancelPay(deps, parse(idParam, req.params).id, req.actor));
  // CX55：收银员能退自己 30 分钟内、本班扫的（函数里核对），其余要「原路退回」权限
  app.post('/api/pay/terminal/:id/refund', { preHandler: guardAny('frontdesk.refund', 'frontdesk.checkout', 'recharge.create') }, async (req) =>
    refundUnconsumed(deps, parse(idParam, req.params).id, req.body, req.actor, req.ip),
  );
  // CX56：线下用现金退时选从哪个钱箱拿（此刻当班的班次；自己在的那个、或只有一个时默认选它）
  app.get('/api/pay/refunds/:id/refund-shifts', { preHandler: guard('frontdesk.refund') }, async (req): Promise<RefundShiftOptions> => {
    const shifts = (await openDrawerShifts(sql, req.actor.id)).map((r) => ({ ...r, original: false }));
    return { shifts, suggested: (shifts.find((x) => x.mine) ?? (shifts.length === 1 ? shifts[0] : undefined))?.id ?? null };
  });
  app.post('/api/pay/refunds/:id/resolve', { preHandler: guard('frontdesk.refund') }, async (req) => resolveRefund(deps, parse(idParam, req.params).id, req.body, req.actor, req.ip));
}
