// 通联每天对账（docs/ALLINPAY.md 第 9 节，店主 2026-12-19 TL16；先做逐笔查回这一半，TL26；上传通联对账单等拿到样本再做）：
// 每天过了 06:20（门店时区），把最近 3 个营业日里本店记「没付成」「已撤单」「支付中」的正式扫码与 POS 交易逐笔去通联查一次，
// 看客人是不是其实付了；本店记到账的按收款方式汇总笔数、金额，好对通联的结算单。
// 只读、不改账：对不上的列在后台「对外接口」给店长处理（补收、退款照原来的流程）。到账那一笔当时有通联签名的回包，不再逐笔查。
// 每分钟最多查 20 笔，查过的记在对外调用记录里（action reconcile_query，不算进 CX74 的扫码通道故障），一天查完记一行 reconcile_day 汇总。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { businessDateOf, businessDayStart } from '@shared/business-date';
import { PAY_TX_STATUS_LABELS, type PayReconcileDay, type PayReconcileMismatch, type PayTxProvider, type PayTxStatus } from '@shared/integrations';
import { shiftDate } from '@shared/labels';
import { guard } from '../auth/guard';
import { recordCall, withCallLog } from '../integrations/calls';
import { payTerminalAdapter, posTerminalAdapter, type PayResult } from '../integrations/pay-terminal';
import type { Deps } from '../lib/context';
import { parse } from '../lib/validate';
import { loadSettings } from './settings';

/** 每天几点以后对（门店时区，TL26）：营业日 06:00 切换以后、平台验券对账（06:10）之后 */
export const PAY_RECONCILE_AT = '06:20';
/** 往回看几个营业日（门店系统停了一两天，回来以后补上） */
export const PAY_RECONCILE_DAYS = 3;
/** 每分钟最多去通联查几笔（不拖住每分钟的其他任务） */
const PER_RUN = 20;
/** 一笔查几次都没结果就算「查不到」 */
const MAX_TRIES = 3;
const MAX_LISTED = 50;

const localHm = (now: Date, tz: string) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
const label = (s: string) => PAY_TX_STATUS_LABELS[s as PayTxStatus] ?? (s === 'unknown' ? '查不到结果' : s);

/** 本店记的和通联查回的对不上时，写给店长看的一句；对得上是 null */
export function reconcileNote(ours: string, theirs: string): string | null {
  if (theirs === 'paid' && ours !== 'paid') return `通联那边已经付了，本店记的是「${label(ours)}」：客人可能扣了钱、本店没入账，核对后补收或退给客人`;
  if (ours === 'paying') return `本店还停在「支付中」（通联：${label(theirs)}），到收银台查回或确认没收`;
  if (theirs === 'paying') return `通联那边还在处理中，本店记的是「${label(ours)}」，隔天再核对`;
  return null;
}

interface Row {
  id: number;
  provider: PayTxProvider;
  outTradeNo: string;
  amountCents: number;
  status: string;
  posDeskNo: string | null;
  createdAt: Date;
}

const dayWindow = async (deps: Deps, date: string) => {
  const settings = await loadSettings(deps.sql);
  const tz = deps.config.timezone;
  return { from: businessDayStart(date, tz, settings.businessDayStartHour), to: businessDayStart(shiftDate(date, 1), tz, settings.businessDayStartHour) };
};

/** 一笔去通联查一次并记下来。通联回了话（含「没有这笔」）算查过；没回应、回包验不过的记成失败，下一分钟再查（最多 3 次） */
async function checkOne(deps: Deps, date: string, t: Row): Promise<void> {
  const cfg = deps.config.integrations;
  const scan = payTerminalAdapter(cfg);
  const pos = posTerminalAdapter(cfg);
  const query = (): Promise<PayResult> => {
    if (t.provider === 'bank_card') return pos!.query({ cashId: t.posDeskNo ?? '', orderNo: t.outTradeNo, amountCents: t.amountCents, createdAt: t.createdAt });
    return scan!.query({ provider: t.provider, outTradeNo: t.outTradeNo, amountCents: t.amountCents });
  };
  await withCallLog(
    deps.sql,
    {
      kind: 'pay_terminal',
      provider: t.provider,
      action: 'reconcile_query',
      mode: 'live',
      refType: 'pay_transaction',
      refId: t.id,
      request: { date, outTradeNo: t.outTradeNo, amountCents: t.amountCents, ours: t.status },
    },
    query,
    (r) => ({ date, ours: t.status, theirs: r.status, providerTradeNo: r.providerTradeNo ?? null, error: r.error ?? null, note: reconcileNote(t.status, r.status) }),
  ).catch(() => undefined);
}

/** 这一天查完了：记一行汇总（对得上 ok = true） */
async function closeDay(deps: Deps, date: string, from: Date, to: Date, live: PayTxProvider[]): Promise<void> {
  const paid = await deps.sql<{ provider: PayTxProvider; count: number; cents: number; refundCents: number }[]>`
    SELECT provider, count(*)::int AS count, sum(amount_cents)::bigint AS cents, sum(refund_cents)::bigint AS refund_cents
    FROM pay_transactions WHERE adapter = 'live' AND status = 'paid' AND created_at >= ${from} AND created_at < ${to}
    GROUP BY provider ORDER BY provider`;
  const rows = await deps.sql<(Row & { ok: boolean | null; result: Record<string, unknown> | null })[]>`
    SELECT t.id, t.provider, t.out_trade_no, t.amount_cents, t.status, c.ok, c.result_summary AS result
    FROM pay_transactions t
    LEFT JOIN LATERAL (
      SELECT ok, result_summary FROM integration_calls c
      WHERE c.ref_type = 'pay_transaction' AND c.ref_id = t.id AND c.action = 'reconcile_query' ORDER BY c.ok DESC, c.id DESC LIMIT 1
    ) c ON true
    WHERE t.adapter = 'live' AND t.status <> 'paid' AND t.provider IN ${deps.sql(live)} AND t.created_at >= ${from} AND t.created_at < ${to}
    ORDER BY t.id`;
  const mismatches: PayReconcileMismatch[] = [];
  let unreachable = 0;
  for (const r of rows) {
    if (!r.ok) {
      unreachable += 1;
      // 本店还停在支付中、又查不到的：照样要人去看
      if (r.status === 'paying')
        mismatches.push({
          id: Number(r.id),
          outTradeNo: r.outTradeNo,
          provider: r.provider,
          amountCents: Number(r.amountCents),
          ours: r.status,
          theirs: 'unknown',
          note: reconcileNote('paying', 'unknown')!,
        });
      continue;
    }
    const note = typeof r.result?.note === 'string' ? r.result.note : null;
    if (note) mismatches.push({ id: Number(r.id), outTradeNo: r.outTradeNo, provider: r.provider, amountCents: Number(r.amountCents), ours: r.status, theirs: String(r.result?.theirs ?? ''), note });
  }
  const result = {
    date,
    paid: paid.map((p) => ({ provider: p.provider, count: Number(p.count), cents: Number(p.cents), refundCents: Number(p.refundCents) })),
    checked: rows.length,
    unreachable,
    mismatchCount: mismatches.length,
    mismatches: mismatches.slice(0, MAX_LISTED),
  };
  await recordCall(deps.sql, {
    kind: 'pay_terminal',
    provider: 'allinpay',
    action: 'reconcile_day',
    mode: 'live',
    request: { date },
    ok: mismatches.length === 0,
    result,
    error: mismatches.length ? `${mismatches.length} 笔和通联对不上` : null,
    durationMs: 0,
  });
}

/** 每分钟的任务调：过了 06:20 才动；返回这一轮查了几笔、对完了几天 */
export async function runPayReconcile(deps: Deps, now = new Date()): Promise<{ checked: number; closed: string[] }> {
  const cfg = deps.config.integrations;
  const live: PayTxProvider[] = [];
  if (payTerminalAdapter(cfg)?.mode === 'live') live.push('wechat', 'alipay');
  if (posTerminalAdapter(cfg)?.mode === 'live') live.push('bank_card');
  const out = { checked: 0, closed: [] as string[] };
  if (!live.length || localHm(now, deps.config.timezone) < PAY_RECONCILE_AT) return out;
  const settings = await loadSettings(deps.sql);
  const today = businessDateOf(now, deps.config.timezone, settings.businessDayStartHour);
  for (let k = PAY_RECONCILE_DAYS; k >= 1 && out.checked < PER_RUN; k -= 1) {
    const date = shiftDate(today, -k);
    const [done] = await deps.sql`SELECT 1 FROM integration_calls WHERE kind = 'pay_terminal' AND action = 'reconcile_day' AND request_summary->>'date' = ${date} LIMIT 1`;
    if (done) continue;
    const { from, to } = await dayWindow(deps, date);
    const todo = await deps.sql<Row[]>`
      SELECT t.id, t.provider, t.out_trade_no, t.amount_cents, t.status, t.pos_desk_no, t.created_at
      FROM pay_transactions t
      WHERE t.adapter = 'live' AND t.status <> 'paid' AND t.provider IN ${deps.sql(live)} AND t.created_at >= ${from} AND t.created_at < ${to}
        AND NOT EXISTS (SELECT 1 FROM integration_calls c WHERE c.ref_type = 'pay_transaction' AND c.ref_id = t.id AND c.action = 'reconcile_query' AND c.ok)
        AND (SELECT count(*) FROM integration_calls c WHERE c.ref_type = 'pay_transaction' AND c.ref_id = t.id AND c.action = 'reconcile_query') < ${MAX_TRIES}
      ORDER BY t.id LIMIT ${PER_RUN - out.checked}`;
    for (const t of todo) {
      await checkOne(deps, date, { ...t, id: Number(t.id), amountCents: Number(t.amountCents), createdAt: new Date(t.createdAt) });
      out.checked += 1;
    }
    // 这一天的都查过了（下一轮再看一眼还有没有要查的，没有了才收尾）
    if (!todo.length) {
      await closeDay(deps, date, from, to, live);
      out.closed.push(date);
    }
  }
  return out;
}

export async function payReconcileDays(deps: Deps, days: number): Promise<PayReconcileDay[]> {
  const rows = await deps.sql<{ result: Omit<PayReconcileDay, 'at'>; createdAt: Date }[]>`
    SELECT result_summary AS result, created_at FROM integration_calls
    WHERE kind = 'pay_terminal' AND action = 'reconcile_day' ORDER BY id DESC LIMIT ${days}`;
  return rows.map((r) => ({ ...r.result, at: new Date(r.createdAt).toISOString() }));
}

export function registerPayReconcileRoutes(app: FastifyInstance, deps: Deps) {
  app.get('/api/admin/integrations/pay-reconcile', { preHandler: guard('settings.manage') }, async (req) => {
    const { days } = parse(z.object({ days: z.coerce.number().int().min(1).max(62).default(14) }), req.query);
    return payReconcileDays(deps, days);
  });
}
