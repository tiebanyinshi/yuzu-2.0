// POS 刷卡 · 收银台推单到通联 POS（通联云MIS，docs/ALLINPAY.md 第 7 节，店主 2026-12-19「刷卡用POS」TL2；迁移 1031–1032）。
//
// 收款：收银台选「POS机」回车 → 先写一条「支付中」的交易（provider = bank_card，记下推到哪台 POS，提交）→ 事务外把金额推到那台 POS，
// 客人刷卡；云MIS 要等刷完才回包（最长约 90 秒），所以推单在后台跑，接口马上把「支付中」那一笔还给页面，页面每 2 秒问一次。
// 刷成了记到账（参考号、卡号后四位、凭证号这些 POS 回来的凭证一起记下），收银员照常结账：入账、没入账提示、交班拦截、反结账都和扫码收款同一套。
//
// 没结果的（超时、断网、云MIS 说处理中、回包验不过）停在「支付中」，不能断定刷没刷：
//   · 每分钟的任务、页面上的「查回」去云MIS 按本店单号查（600000002；要通联在终端上关掉「订单冲正」，TL22）；
//   · 云MIS 没有撤单：查不到的，收银员（自己推的）或值班经理在 POS 上核实没刷成以后点「确认没收」，写原因、记审计（TL23）。
//     确认没收之前再查一次，查到刷成了的照到账记。确认没收以后 POS 上才发现刷成了的，按 POS 小票在 POS 上退（第 3 期对账也会标出来）。
// 退钱不走云MIS（TL15）：刷卡的钱在 POS 上撤销 / 退货，柚子里登记「线下已退」。
// 同一台 POS 同一时间只有一笔「支付中」（部分唯一索引兜底）：上一笔没结果不推下一笔，免得两笔在同一台 POS 上搅在一起。
//
// 锁：收款同扫码——操作编号的咨询锁（`pay_terminal`，与「确认作废」串行）→ 经办人的班次（共享锁）→ 写交易（新行，唯一索引管一台 POS 一笔）；
// 结果回写、确认没收只锁交易一行（FOR UPDATE）；对外调用都在事务外。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MAX_GROUP_CHECKOUT_VISITS } from '@shared/frontdesk';
import { POS_VOID_AFTER_MS, type PayPosStatus, type PayTxView } from '@shared/integrations';
import { can } from '@shared/permissions';
import { businessDateOf } from '@shared/business-date';
import type { Sql } from '../db';
import { guardAny } from '../auth/guard';
import { withCallLog } from '../integrations/calls';
import type { PosResult, PosTerminalAdapter } from '../integrations/allinpay-mis';
import { posTerminalAdapter } from '../integrations/pay-terminal';
import { writeAudit } from '../lib/audit';
import type { Actor, Deps } from '../lib/context';
import { AppError, badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { assertNotFenced, fenceKey } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { eachIsolated } from '../lib/throttle';
import { setTxTimeouts } from '../lib/tx';
import { idParam, LARGE_GROUP_BODY_LIMIT, parse } from '../lib/validate';
import { assertNoPayConflict, lockPayTarget } from './pay-conflict';
import { lockPaymentShift, openShiftOf } from './shifts';
import { loadSettings } from './settings';
import { newOutTradeNo, payTxView } from './pay-terminal';

/** 同一笔多久以内不重复去云MIS 查（页面上连点「查回」；推单那次调用不算） */
const POS_QUERY_GAP_MS = 5_000;
/** 每分钟的任务查多久以内推的（更早的还没结果，要值班经理核实处理） */
export const POS_SWEEP_WITHIN_MS = 12 * 3_600_000;
/** 推出去多久还没结果才由每分钟的任务去查（推单那次调用最长约 95 秒） */
export const POS_SWEEP_AFTER_MS = 2 * 60_000;

// ───────────────────────── 状态 ─────────────────────────

/** 推单还在等 POS 回结果的（本进程里）：交易 id → 那次调用；用例用它等推单跑完 */
const inflight = new Map<number, Promise<void>>();
/** 同一笔上一次去云MIS 是什么时候 */
const lastQuery = new Map<number, number>();

/** 用例：等这一笔推单跑完（没有在跑的直接返回） */
export async function posSettled(id: number): Promise<void> {
  await inflight.get(id);
}

export function posStatus(deps: Deps): PayPosStatus {
  const a = posTerminalAdapter(deps.config.integrations);
  return { mode: a ? a.mode : 'off', usable: !!a, terminals: a?.terminals ?? [] };
}

/** 扫码收款记录的视图，补上这台 POS 在店里怎么叫、是不是还在等 POS 回结果 */
export async function posView(deps: Deps, id: number): Promise<PayTxView> {
  const v = await payTxView(deps.sql, id);
  if (!v.pos) return v;
  const name = posTerminalAdapter(deps.config.integrations)?.terminals.find((t) => t.cashId === v.pos!.cashId)?.name ?? null;
  return { ...v, pos: { ...v.pos, terminalName: name, waiting: v.status === 'paying' && inflight.has(id) } };
}

// ───────────────────────── 调云MIS ─────────────────────────

interface PosRow {
  id: number;
  outTradeNo: string;
  amountCents: number;
  cashId: string;
  createdAt: Date;
}

const posLog = (r: PosResult) => ({ status: r.status, providerTradeNo: r.providerTradeNo ?? null, error: r.error ?? null, ...r.info });
const posFault = (r: PosResult) => (r.fault ? (r.error ?? '通联云MIS 没有受理') : null);

async function callPos(deps: Deps, a: PosTerminalAdapter, action: 'pay' | 'query', t: PosRow, staffId?: number): Promise<PosResult & { unavailable?: true }> {
  try {
    return await withCallLog(
      deps.sql,
      {
        kind: 'pay_terminal',
        provider: 'bank_card',
        action,
        mode: a.mode,
        refType: 'pay_transaction',
        refId: t.id,
        request: { outTradeNo: t.outTradeNo, amountCents: t.amountCents, cashId: t.cashId, via: a.channel },
        ...(staffId ? { staffId } : {}),
      },
      () =>
        action === 'pay'
          ? a.pay({ cashId: t.cashId, orderNo: t.outTradeNo, amountCents: t.amountCents })
          : a.query({ cashId: t.cashId, orderNo: t.outTradeNo, amountCents: t.amountCents, createdAt: new Date(t.createdAt) }),
      posLog,
      posFault,
    );
  } catch {
    // 超时、断网、处理中、回包验不过：不能断定刷没刷，停在「支付中」
    return { status: 'unknown', unavailable: true };
  } finally {
    // 只在查单之间限频：推单刚超时回来，收银员马上点「查回」要能查
    if (action === 'query') {
      if (lastQuery.size > 2000) lastQuery.clear();
      lastQuery.set(t.id, Date.now());
    }
  }
}

/** 结果回写：只认「支付中」的；不知道的不动 */
async function applyPosResult(db: Sql, id: number, r: PosResult): Promise<void> {
  if (r.status !== 'paid' && r.status !== 'failed') return;
  await db.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [t] = await tx<{ status: string }[]>`SELECT status FROM pay_transactions WHERE id = ${id} FOR UPDATE`;
    if (!t || t.status !== 'paying') return;
    if (r.status === 'paid') {
      await tx`UPDATE pay_transactions SET status = 'paid', provider_trade_no = ${r.providerTradeNo ?? null}, paid_at = ${r.paidAt ?? new Date()},
                                          pos_detail = ${r.detail ? tx.json(r.detail as never) : null}, updated_at = now() WHERE id = ${id}`;
    } else {
      await tx`UPDATE pay_transactions SET status = 'failed', fail_reason = ${(r.error ?? 'POS 上没刷成').slice(0, 200)}, updated_at = now() WHERE id = ${id}`;
    }
  });
}

async function posRow(deps: Deps, id: number): Promise<(PosRow & { status: string; provider: string; staffId: number }) | null> {
  const [t] = await deps.sql<{ id: number; outTradeNo: string; amountCents: number; cashId: string | null; createdAt: Date; status: string; provider: string; staffId: number }[]>`
    SELECT id, out_trade_no, amount_cents, pos_desk_no AS cash_id, created_at, status, provider, staff_id FROM pay_transactions WHERE id = ${id}`;
  if (!t) return null;
  if (t.provider !== 'bank_card' || !t.cashId) throw badRequest('这一笔不是推到 POS 刷卡的');
  return { ...t, id: Number(t.id), amountCents: Number(t.amountCents), staffId: Number(t.staffId), cashId: t.cashId };
}

/** 后台跑推单（不等）：同一笔只跑一次 */
function launch(deps: Deps, a: PosTerminalAdapter, t: PosRow, staffId: number) {
  if (inflight.has(t.id)) return;
  const run = (async () => {
    const r = await callPos(deps, a, 'pay', t, staffId);
    await applyPosResult(deps.sql, t.id, r);
  })()
    .catch(() => undefined)
    .finally(() => inflight.delete(t.id));
  inflight.set(t.id, run);
}

// ───────────────────────── 推单 ─────────────────────────

const StartInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  cashId: z
    .string('请选推到哪台 POS')
    .trim()
    .regex(/^[0-9A-Za-z_-]{1,32}$/, '请选推到哪台 POS'),
  purpose: z.enum(['checkout', 'recharge'], '用途不对'),
  amountCents: z.number('请填写金额').int('金额要是整数分').positive('金额要大于 0').max(10_000_000, '单笔最多 ¥100,000'),
  /** 结账推的是为哪几张手牌（来访）或哪几桌（开台）收的（同扫码收款 CX54）；不带时不进请求摘要 */
  visitIds: z.array(z.number().int().positive()).min(1).max(MAX_GROUP_CHECKOUT_VISITS, `一次最多合并 ${MAX_GROUP_CHECKOUT_VISITS} 张手牌`).optional(),
  tableSessionIds: z.array(z.number().int().positive()).min(1).max(10, '一次最多合并 10 桌').optional(),
  /** 防并发 BK3：页面上已经记进这次收款的几笔（分几笔收）；别的到账没入账的都拦。只用来核对，不进请求摘要 */
  attachedTxIds: z.array(z.number().int().positive()).max(20).optional(),
});

const abandoned = () => conflict('OP_ABANDONED', '这笔推单已经确认作废，没有收款；请重新推');

const posBusy = (name: string) => conflict('POS_BUSY', `「${name}」上一笔推单还没有结果：先在收银台处理那一笔（查回，或在 POS 上核实以后确认没收），再推下一笔`);

export async function startPosPay(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<{ tx: PayTxView; replayed: boolean }> {
  const input = parse(StartInput, raw);
  if (!can(actor, input.purpose === 'checkout' ? 'frontdesk.checkout' : 'recharge.create')) throw forbidden(input.purpose === 'checkout' ? '当前岗位不能结账收款' : '当前岗位不能充值');
  const a = posTerminalAdapter(deps.config.integrations);
  if (!a) throw conflict('POS_PUSH_OFF', '没有配置推单到 POS：请在 POS 上照常输金额刷卡，再输小票上的参考号');
  const term = a.terminals.find((t) => t.cashId === input.cashId);
  if (!term) throw conflict('POS_UNKNOWN', `没有款台号 ${input.cashId} 这台 POS（配置改过了），请在收银台重新选这台电脑推到哪台 POS`);
  if (input.visitIds && input.tableSessionIds) throw badRequest('一笔推单只能是为手牌或为桌台收的');
  if ((input.visitIds || input.tableSessionIds) && input.purpose !== 'checkout') throw badRequest('充值推单不用带手牌');
  const visitIds = input.visitIds ? [...new Set(input.visitIds)].sort((x, y) => x - y) : null;
  const tableSessionIds = input.tableSessionIds ? [...new Set(input.tableSessionIds)].sort((x, y) => x - y) : null;
  const requestHash = hashRequest({
    via: 'pos',
    cashId: input.cashId,
    purpose: input.purpose,
    amountCents: input.amountCents,
    ...(visitIds ? { visitIds } : {}),
    ...(tableSessionIds ? { tableSessionIds } : {}),
  });
  const seenShift = await openShiftOf(deps.sql, actor.id);
  let r: { id: number; replayed: boolean };
  try {
    r = await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      await assertNotFenced(tx, input.clientKey, 'pay_terminal', abandoned);
      const [prev] = await tx<{ id: number; requestHash: string }[]>`SELECT id, request_hash FROM pay_transactions WHERE client_key = ${input.clientKey}`;
      if (prev) {
        if (prev.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已经用在另一笔收款上，请刷新后重新推');
        return { id: Number(prev.id), replayed: true };
      }
      const shiftId = await lockPaymentShift(tx, actor.id, seenShift);
      // CX54：为哪几张手牌（桌）收的要是本店在店的；防并发 BK2：锁住它们再看有没有别处在收，一张手牌（一桌）只能一处收
      const target = { visitIds: visitIds ?? [], tableSessionIds: tableSessionIds ?? [] };
      await lockPayTarget(tx, target, '重新推');
      await assertNoPayConflict(tx, target, { actorId: actor.id, attachedTxIds: input.attachedTxIds });
      const [busy] = await tx<{ id: number }[]>`SELECT id FROM pay_transactions WHERE pos_desk_no = ${input.cashId} AND status = 'paying' LIMIT 1`;
      if (busy) throw posBusy(term.name);
      const [seq] = await tx<{ id: string }[]>`SELECT nextval('pay_transactions_id_seq')::text AS id`;
      const id = seq!.id;
      const outTradeNo = newOutTradeNo(id);
      await tx`
        INSERT INTO pay_transactions (id, out_trade_no, provider, adapter, purpose, amount_cents, client_key, request_hash, staff_id, shift_id, visit_ids, table_session_ids, pos_desk_no)
        VALUES (${id}, ${outTradeNo}, 'bank_card', ${a.mode}, ${input.purpose}, ${input.amountCents}, ${input.clientKey}, ${requestHash}, ${actor.id}, ${shiftId}, ${visitIds}, ${tableSessionIds}, ${input.cashId})`;
      await writeAudit(tx, {
        staffId: actor.id,
        action: 'pay_terminal',
        targetType: 'pay_transaction',
        targetId: Number(id),
        detail: {
          op: 'pos_start',
          outTradeNo,
          provider: 'bank_card',
          cashId: input.cashId,
          amountCents: input.amountCents,
          purpose: input.purpose,
          ...(visitIds ? { visitIds } : {}),
          ...(tableSessionIds ? { tableSessionIds } : {}),
        },
        ip,
      });
      return { id: Number(id), replayed: false };
    });
  } catch (e) {
    // 两台收银电脑同时推到同一台 POS：唯一索引挡下后到的那一笔
    if ((e as { code?: string; constraint_name?: string }).code === '23505' && (e as { constraint_name?: string }).constraint_name === 'pay_transactions_pos_paying_key') throw posBusy(term.name);
    throw e;
  }
  if (!r.replayed) {
    const t = await posRow(deps, r.id);
    launch(deps, a, t!, actor.id);
  }
  return { tx: await posView(deps, r.id), replayed: r.replayed };
}

// ───────────────────────── 查回、确认没收 ─────────────────────────

/** 页面问一次：query=true 时（「查回」）去云MIS 查（推单还在等 POS 的不查；同一笔 5 秒内不重复查） */
export async function refreshPos(deps: Deps, id: number, query: boolean): Promise<PayTxView> {
  const t = await posRow(deps, id);
  if (!t) throw notFound('这笔推单不存在');
  if (query && t.status === 'paying' && !inflight.has(id) && Date.now() - (lastQuery.get(id) ?? 0) >= POS_QUERY_GAP_MS) {
    const a = posTerminalAdapter(deps.config.integrations);
    if (a) await applyPosResult(deps.sql, id, await callPos(deps, a, 'query', t));
  }
  return posView(deps, id);
}

/** 每分钟：推出去 2 分钟还没结果的（推单那次调用已经回来了或进程重启过）去云MIS 查；不自动作废。返回出了结果的笔数 */
export async function sweepPos(deps: Deps, now = new Date()): Promise<number> {
  const a = posTerminalAdapter(deps.config.integrations);
  if (!a) return 0;
  const rows = await deps.sql<{ id: number; outTradeNo: string; amountCents: number; cashId: string; createdAt: Date }[]>`
    SELECT id, out_trade_no, amount_cents, pos_desk_no AS cash_id, created_at FROM pay_transactions
    WHERE status = 'paying' AND provider = 'bank_card'
      AND created_at < ${new Date(now.getTime() - POS_SWEEP_AFTER_MS)} AND created_at > ${new Date(now.getTime() - POS_SWEEP_WITHIN_MS)}
    ORDER BY id LIMIT 20`;
  let n = 0;
  // 逐笔互不依赖：一笔写不进去不耽误后面的，全部跑完再把错误抛给任务记日志
  await eachIsolated(
    rows.filter((row) => !inflight.has(Number(row.id))),
    async (row) => {
      const id = Number(row.id);
      const r = await callPos(deps, a, 'query', { ...row, id, amountCents: Number(row.amountCents) });
      if (r.status === 'paid' || r.status === 'failed') {
        await applyPosResult(deps.sql, id, r);
        n += 1;
      }
    },
    (row) => `POS 推单 ${row.outTradeNo}`,
  );
  return n;
}

const Reason = z.string('请写原因').trim().min(2, '请写原因（至少 2 个字，例如「POS 上看了没有这笔」）').max(200, '原因最多 200 个字');

/**
 * 「确认没收」（TL23）：推单没结果、云MIS 也查不到的一笔，在 POS 上核实没刷成以后记成「没付成」，才能换收款方式或重新推。
 * 自己推的收银员或值班经理（原路退回权限）能做；推单还在等 POS 的（约 90 秒内）不能做；做之前再去云MIS 查一次，查到刷成了的照到账记。
 */
export async function voidPosPay(deps: Deps, id: number, raw: unknown, actor: Actor, ip?: string): Promise<PayTxView> {
  const input = parse(z.object({ reason: Reason }), raw);
  const t = await posRow(deps, id);
  if (!t) throw notFound('这笔推单不存在');
  if (t.staffId !== actor.id && !can(actor, 'frontdesk.refund')) throw forbidden('不是你推的这一笔，请值班经理在 POS 上核实以后处理');
  if (t.status !== 'paying') return posView(deps, id);
  if (inflight.has(id) || Date.now() - new Date(t.createdAt).getTime() < POS_VOID_AFTER_MS) {
    throw conflict('POS_WAITING', 'POS 还在等客人刷卡（最长约 90 秒），等它回了结果再处理');
  }
  const a = posTerminalAdapter(deps.config.integrations);
  const q = a ? await callPos(deps, a, 'query', t, actor.id) : null;
  if (q?.status === 'paid') {
    await applyPosResult(deps.sql, id, q);
    return posView(deps, id);
  }
  // 找不到原交易（25）和没拿到可信回包都不是到账凭据，审计要能区分。只摘录交易返回码。
  const queryStatus = !q ? 'not_configured' : q.unavailable ? 'unavailable' : q.status;
  const rejCode = q?.info?.rejCode;
  const date = businessDateOf(new Date(), deps.config.timezone, (await loadSettings(deps.sql)).businessDayStartHour);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [cur] = await tx<{ status: string }[]>`SELECT status FROM pay_transactions WHERE id = ${id} FOR UPDATE`;
    if (cur?.status !== 'paying') return;
    await tx`UPDATE pay_transactions SET status = 'failed', fail_reason = ${`确认没收：${input.reason}`.slice(0, 200)}, updated_at = now() WHERE id = ${id}`;
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'pay_terminal',
      targetType: 'pay_transaction',
      targetId: id,
      detail: {
        op: 'pos_void',
        outTradeNo: t.outTradeNo,
        cashId: t.cashId,
        amountCents: t.amountCents,
        reason: input.reason,
        queried: !!q,
        queryStatus,
        ...(/^[A-Z0-9]{2,4}$/.test(rejCode ?? '') ? { queryRejCode: rejCode } : {}),
      },
      ip,
      businessDate: date,
    });
  });
  return posView(deps, id);
}

// ───────────────────────── 路由 ─────────────────────────

export function registerPayPosRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const payers = guardAny('frontdesk.checkout', 'recharge.create');
  app.get('/api/pay/pos', { preHandler: payers }, async () => posStatus(deps));
  app.post('/api/pay/pos', { preHandler: payers, bodyLimit: LARGE_GROUP_BODY_LIMIT }, async (req, reply) => {
    const r = await startPosPay(deps, req.body, req.actor, req.ip);
    reply.code(r.replayed ? 200 : 201);
    return r.tx;
  });
  /** 收银台设置这台电脑推到哪台 POS 时试一下通不通（云MIS 的握手） */
  app.post('/api/pay/pos/handshake', { preHandler: payers }, async (req) => {
    const { cashId } = parse(
      z.object({
        cashId: z
          .string()
          .trim()
          .regex(/^[0-9A-Za-z_-]{1,32}$/, '请选一台 POS'),
      }),
      req.body,
    );
    const a = posTerminalAdapter(deps.config.integrations);
    if (!a?.terminals.some((t) => t.cashId === cashId)) throw conflict('POS_UNKNOWN', '没有这台 POS');
    return { online: await a.handshake(cashId) };
  });
  const KeyParam = z.object({ key: z.uuid('操作编号格式不正确') });
  // 结果待确认：按操作编号查回（交易在推单之前就提交了，查不到就是请求没到）
  app.get('/api/pay/pos/by-key/:key', { preHandler: payers }, async (req) => {
    const { key } = parse(KeyParam, req.params);
    const [t] = await sql<{ id: number }[]>`SELECT id FROM pay_transactions WHERE client_key = ${key}`;
    if (!t) throw new AppError(404, 'NOT_FOUND', '没有查到这笔推单（请求可能没到服务器）');
    return posView(deps, Number(t.id));
  });
  // 确认作废这个操作编号（和扫码收款同一个业务类型）：作废以后原请求即使晚到也不生效；已经有这一笔的照它的状态
  app.post('/api/pay/pos/by-key/:key/abandon', { preHandler: payers }, async (req) => {
    const { key } = parse(KeyParam, req.params);
    const r = await sql.begin(async (tx) => fenceKey(tx, key, 'pay_terminal', req.actor.id));
    if ('existingOpType' in r) {
      const [t] = await sql<{ id: number }[]>`SELECT id FROM pay_transactions WHERE client_key = ${key}`;
      return { abandoned: false, tx: t ? await posView(deps, Number(t.id)) : null };
    }
    return { abandoned: true, tx: null };
  });
  app.get('/api/pay/pos/:id', { preHandler: payers }, async (req) => refreshPos(deps, parse(idParam, req.params).id, false));
  app.post('/api/pay/pos/:id/query', { preHandler: payers }, async (req) => refreshPos(deps, parse(idParam, req.params).id, true));
  app.post('/api/pay/pos/:id/void', { preHandler: payers }, async (req) => voidPosPay(deps, parse(idParam, req.params).id, req.body, req.actor, req.ip));
}
