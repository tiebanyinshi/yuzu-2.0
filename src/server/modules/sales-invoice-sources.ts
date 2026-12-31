// 开票来源的实收与可开金额（docs/FINANCE_V8021.md 第 3 节 CW13、docs/WALLET_LOTS.md 第 8 节 CZT13）：只有这一处算。
//   · 结账单：现金类收款 − 已完成的退款，反结账的为 0；储值、券、优惠、挂账不算（储值在充值时开）；
//     谁付款谁开（CX14，店主 2026-12-07）：替买单不离场的人先付的算进付款那张，留下的人离场那张不再算（试营业前排查，2026-12-31：
//     原来只按各自的收款明细算，结清页写能开 ¥998、开票框只给开 ¥499）；留下的人那张后来退款，先退他自己付的，退超的那一截
//     是付款人的钱，从付款人那张减：两边加起来正好是实收减退款，哪边都不会是负数；
//   · 会员充值：实收 − 退储值退掉的（退回明细按这笔充值记的），赠金不开票。
// 申请、处理时的核对（sales-invoices.ts loadSource）、列表与详情上的「已开票 / 未开票」、开票对账表都从这里取，合计对得上逐笔。只读，不加锁。

import { PAYMENT_METHODS } from '@shared/labels';
import type { InvoiceMark, InvoiceMarkState } from '@shared/sales-invoices';
import type { Db, Fragment } from '../db';

/** 一笔替别人先付的（d）在留下的人离场时抵掉了多少：多出的已经退给付款人，不能开票 */
const stayUsed = (db: Db) => db`(SELECT coalesce(sum(u.amount), 0) FROM checkout_payments u WHERE u.checkout_id = d.checkout_id AND position(d.deposit_no in u.ref) > 0)`;
/** 这张单里替买单不离场的人先付的：还押着的按全额，抵过的按抵掉的；退掉的不算，留下的人那张反结账了的也不算（钱整份退回去了，重新结账时另收） */
export const stayPaidFor = (db: Db, id: Fragment) =>
  db`(SELECT coalesce(sum(CASE WHEN d.status = 'held' THEN d.amount WHEN d.refund_kind = 'checkout' THEN ${stayUsed(db)} ELSE 0 END), 0) FROM tag_deposits d
      WHERE d.paid_in_checkout_id = ${id} AND NOT EXISTS (SELECT 1 FROM checkouts back WHERE back.id = d.checkout_id AND back.status = 'voided'))`;
/** 别人先付、这张单里抵掉的；付款那张反结账了的不算（没有别的单能开，照旧在这张开） */
export const stayPaidBy = (db: Db, id: Fragment) =>
  db`(SELECT coalesce(sum(${stayUsed(db)}), 0) FROM tag_deposits d JOIN checkouts payer ON payer.id = d.paid_in_checkout_id AND payer.status <> 'voided' WHERE d.checkout_id = ${id})`;
/** 这张结账单收款明细里的现金类（别人先付、在这张抵掉的也在里面） */
const cashRows = (db: Db, id: Fragment) => db`(SELECT coalesce(sum(p.amount), 0) FROM checkout_payments p WHERE p.checkout_id = ${id} AND p.method IN ${db([...PAYMENT_METHODS])})`;
/** 这张结账单能开票的现金类实收（CX14 谁付款谁开）：自己的收款明细 + 替别人先付的 − 别人先付的 */
const checkoutCash = (db: Db, id: Fragment) => db`(${cashRows(db, id)} + ${stayPaidFor(db, id)} - ${stayPaidBy(db, id)})::bigint`;
/** 这张结账单已完成的退款 */
const checkoutRefunded = (db: Db, id: Fragment) =>
  db`(SELECT coalesce(sum(rp.amount), 0) FROM refund_payments rp JOIN refunds r ON r.id = rp.refund_id WHERE r.checkout_id = ${id} AND r.status = 'completed')::bigint`;
/** 这张的退款里，超过他自己付的那一截：退的是替他先付的人的钱（没人替他付的，退款超不过他付的，恒为 0） */
export const stayRefundOver = (db: Db, id: Fragment) => db`greatest(0, ${checkoutRefunded(db, id)} - (${cashRows(db, id)} - ${stayPaidBy(db, id)}))`;
/** 替别人先付的，后来在留下的人那张里退掉了多少；几个人替他付的，按预付的先后扣，每人最多扣到自己替付的那么多 */
export const stayRefundedFor = (db: Db, id: Fragment) => db`(
  SELECT coalesce(sum(greatest(0, least(o.used, o.excess - o.earlier))), 0)
  FROM (SELECT d.paid_in_checkout_id AS payer_id, ${stayUsed(db)} AS used, sum(${stayUsed(db)}) OVER (PARTITION BY d.checkout_id ORDER BY d.id) - ${stayUsed(db)} AS earlier,
               ${stayRefundOver(db, db`stayer.id`)} AS excess
        FROM tag_deposits d JOIN checkouts payer ON payer.id = d.paid_in_checkout_id AND payer.status <> 'voided' JOIN checkouts stayer ON stayer.id = d.checkout_id AND stayer.status <> 'voided'
        WHERE d.checkout_id IN (SELECT mine.checkout_id FROM tag_deposits mine WHERE mine.paid_in_checkout_id = ${id})) o
  WHERE o.payer_id = ${id})`;
/** 开票要减的退款：这张自己的退款，去掉退到付款人头上的，加上替别人先付、后来在别人那张里退掉的 */
const checkoutRefundShare = (db: Db, id: Fragment) => db`(${checkoutRefunded(db, id)} - ${stayRefundOver(db, id)} + ${stayRefundedFor(db, id)})::bigint`;
/** 这笔充值退储值退掉的 */
const rechargeRefunded = (db: Db, id: Fragment) => db`(SELECT coalesce(sum(l.amount), 0) FROM member_refund_lines l WHERE l.recharge_id = ${id})::bigint`;

/** 来源已经反结账 / 冲销（开了票的要红冲）：别名 i 是 invoice_requests */
export const SOURCE_VOIDED = (db: Db) => db`
  CASE i.source_type
    WHEN 'checkout' THEN EXISTS (SELECT 1 FROM checkouts c WHERE c.id = i.source_id AND c.status = 'voided')
    WHEN 'ar_collection' THEN EXISTS (SELECT 1 FROM ar_collections a WHERE a.id = i.source_id AND a.voided_at IS NOT NULL)
    ELSE false END`;
/**
 * 开票金额超过来源现在的可开金额（申请或开票以后结账单退了款、充值退了储值；反结账、作废的由 SOURCE_VOIDED 标）：
 * 已开的要红冲后按现在的金额重开，没开的处理时拦下（Codex 审查 0edd8df 后补）
 */
export const SOURCE_REDUCED = (db: Db) => db`
  coalesce(CASE i.source_type
    WHEN 'checkout' THEN i.amount_cents > ${checkoutCash(db, db`i.source_id`)} - ${checkoutRefundShare(db, db`i.source_id`)}
    WHEN 'recharge' THEN i.amount_cents > (SELECT r.paid_amount FROM recharges r WHERE r.id = i.source_id) - ${rechargeRefunded(db, db`i.source_id`)}
    ELSE false END, false)`;

/** 一笔来源（结账单、充值）的实收、可开与现在那张有效的申请 */
export interface InvoiceSourceLine {
  type: 'checkout' | 'recharge';
  id: number;
  no: string;
  date: string;
  voided: boolean;
  /** 结账单：现金类收款；充值：实收 */
  receivedCents: number;
  /** 从这张的可开金额里减掉的退款（买单不离场：退超了留下的人自己付的，那一截算在付款人这张） */
  refundedCents: number;
  /** 现在能开多少（发票按这个封顶） */
  invoiceableCents: number;
  /** 申请中 / 已开的那一张（同一笔同时只有一张） */
  active: {
    requestNo: string;
    status: 'requested' | 'issued';
    sending: boolean;
    reversing: boolean;
    amountCents: number;
    invoiceNo: string | null;
    invoiceDate: string | null;
    title: string;
  } | null;
}

type Scope = { ids: readonly number[] } | { storeIds: readonly number[]; from: string; to: string };

/** 一批来源一次查完：按编号，或按门店与营业日区间（日期、编号从早到晚） */
export async function invoiceSources(db: Db, type: InvoiceSourceLine['type'], scope: Scope): Promise<InvoiceSourceLine[]> {
  if ('ids' in scope && scope.ids.length === 0) return [];
  const where = 'ids' in scope ? db`s.id = ANY(${[...new Set(scope.ids)]}::bigint[])` : db`s.store_id IN ${db([...scope.storeIds])} AND s.business_date BETWEEN ${scope.from} AND ${scope.to}`;
  const source =
    type === 'checkout'
      ? db`SELECT s.id, s.checkout_no AS no, s.business_date, s.status = 'voided' AS voided, ${checkoutCash(db, db`s.id`)} AS received, ${checkoutRefundShare(db, db`s.id`)} AS refunded
           FROM checkouts s WHERE ${where}`
      : db`SELECT s.id, s.doc_no AS no, s.business_date, false AS voided, s.paid_amount AS received, ${rechargeRefunded(db, db`s.id`)} AS refunded
           FROM recharges s WHERE ${where}`;
  const rows = await db<
    {
      id: number;
      no: string;
      date: string;
      voided: boolean;
      received: number;
      refunded: number;
      requestNo: string | null;
      status: 'requested' | 'issued';
      sending: boolean;
      reversing: boolean;
      amountCents: number;
      invoiceNo: string | null;
      invoiceDate: string | null;
      title: string;
    }[]
  >`
    SELECT q.id, q.no, q.business_date::text AS date, q.voided, q.received, q.refunded,
           i.request_no, i.status, i.status = 'requested' AND i.issued_via IS NOT DISTINCT FROM 'sending' AS sending, i.reverse_requested_at IS NOT NULL AS reversing,
           i.amount_cents, i.invoice_no, i.invoice_date::text AS invoice_date, i.title
    FROM (${source}) q
    LEFT JOIN invoice_requests i ON i.source_type = ${type} AND i.source_id = q.id AND i.status IN ('requested', 'issued')
    ORDER BY q.business_date, q.id`;
  return rows.map((r) => ({
    type,
    id: Number(r.id),
    no: r.no,
    date: r.date,
    voided: r.voided,
    receivedCents: Number(r.received),
    refundedCents: Number(r.refunded),
    invoiceableCents: r.voided ? 0 : Math.max(0, Number(r.received) - Number(r.refunded)),
    active:
      r.requestNo === null
        ? null
        : {
            requestNo: r.requestNo,
            status: r.status,
            sending: r.sending,
            reversing: r.reversing,
            amountCents: Number(r.amountCents),
            invoiceNo: r.invoiceNo,
            invoiceDate: r.invoiceDate,
            title: r.title,
          },
  }));
}

/** 已开的超过现在可开的多少（大于 0 就要红冲） */
export const overInvoiced = (s: InvoiceSourceLine) => (s.active?.status === 'issued' ? Math.max(0, s.active.amountCents - s.invoiceableCents) : 0);

/** 这一笔开票到哪一步；没开过、也没有能开的（全用储值付的、反结账的、退完了的）是 null，不显示 */
export function markOf(s: InvoiceSourceLine): InvoiceMark | null {
  const a = s.active;
  const state: InvoiceMarkState | null = !a
    ? s.invoiceableCents > 0
      ? 'none'
      : null
    : a.status === 'requested'
      ? a.sending
        ? 'sending'
        : 'requested'
      : a.reversing
        ? 'reversing'
        : overInvoiced(s) > 0
          ? 'red'
          : 'issued';
  return state && { state, requestNo: a?.requestNo ?? null, invoiceNo: a?.invoiceNo ?? null, amountCents: a?.amountCents ?? null };
}

/** 一批结账单 / 充值的开票状态（列表一次查完） */
export async function invoiceMarks(db: Db, type: InvoiceSourceLine['type'], ids: readonly number[]): Promise<Map<number, InvoiceMark | null>> {
  return new Map((await invoiceSources(db, type, { ids })).map((s) => [s.id, markOf(s)]));
}

/** 给一列记录各补上开票状态；of 说这一行是哪张结账单 / 哪笔充值，不是的返回 null */
export async function withInvoiceMarks<T extends object>(
  db: Db,
  type: InvoiceSourceLine['type'],
  rows: readonly T[],
  of: (row: T) => number | null,
): Promise<(T & { invoice?: InvoiceMark | null })[]> {
  const marks = await invoiceMarks(
    db,
    type,
    rows.map(of).filter((id) => id !== null),
  );
  return rows.map((row) => {
    const id = of(row);
    return id === null ? { ...row } : { ...row, invoice: marks.get(Number(id)) ?? null };
  });
}
