// 开票防错（docs/WALLET_LOTS.md 第 8 节，CZT13）：发票号码查重、开票对账表。
//   · 查重：手工「登记已开」时，同一个号码已经登记在别的有效（已开、没作废）申请上就拦下。没有加唯一索引：升级前可能已有重复，
//     服务商回来的号码也不能拒绝（票已经开出来了）；改为按号码取咨询锁、在锁里核对。服务商写号码的几处取同一把锁，不拦，重复的列在对账表上。
//   · 对账表：当前门店按营业日逐日列收了多少、开了多少、没开多少、要红冲的。每个数都由 invoiceSources 的逐笔加出来，与申请时的可开金额同一处算。
// 锁：申请一行 → 来源一行 → 号码的咨询锁 → 发票文件。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { normalizeInvoiceNo } from '@shared/invoices';
import { formatAmount } from '@shared/money';
import {
  DIGITAL_INVOICE_NO,
  INVOICE_MARK_LABELS,
  INVOICE_RECON_MAX_DAYS,
  INVOICE_SOURCE_LABELS,
  type InvoiceNoDuplicate,
  type InvoiceRecon,
  type InvoiceReconDay,
  type InvoiceReconItem,
  type InvoiceReconSums,
  type InvoiceSourceType,
} from '@shared/sales-invoices';
import { guard } from '../auth/guard';
import { readSnapshot, type Db, type Tx } from '../db';
import { writeAudit } from '../lib/audit';
import type { Deps } from '../lib/context';
import { csvReply, toCsv } from '../lib/csv';
import { daysBetween } from '../lib/dates';
import { badRequest, conflict } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';
import { dateSchema, parse } from '../lib/validate';
import { invoiceSources, markOf, overInvoiced, type InvoiceSourceLine } from './sales-invoice-sources';

// ───────────────────────── 号码查重 ─────────────────────────

/** 库里的号码按同一个写法比（以前登记的可能带空白、小写） */
const NO_KEY = (db: Db) => db`upper(regexp_replace(i.invoice_no, '\\s', '', 'g'))`;

/** 同一个发票号码的登记串行；服务商回来的号码写进申请之前也取这一把 */
export async function lockSalesInvoiceNo(tx: Tx, invoiceNo: string) {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`sales_invoice_no:${normalizeInvoiceNo(invoiceNo)}`}, 0))`;
}

/** 手工登记：号码已经在别的有效发票上就拦下，写明在哪一笔上。20 位数电票号码全国唯一，全公司比；老票的短号码只在同一个开票主体里比 */
export async function assertInvoiceNoFree(tx: Tx, requestId: number, invoiceNo: string) {
  await lockSalesInvoiceNo(tx, invoiceNo);
  const no = normalizeInvoiceNo(invoiceNo);
  const [dup] = await tx<{ requestNo: string; sourceType: InvoiceSourceType; sourceNo: string; amountCents: number; invoiceDate: string }[]>`
    SELECT i.request_no, i.source_type, i.source_no, i.amount_cents, i.invoice_date::text AS invoice_date
    FROM invoice_requests i
    WHERE i.status = 'issued' AND i.id <> ${requestId} AND ${NO_KEY(tx)} = ${no}
      ${DIGITAL_INVOICE_NO.test(no) ? tx`` : tx`AND i.entity_id = (SELECT entity_id FROM invoice_requests WHERE id = ${requestId})`}
    ORDER BY i.id LIMIT 1`;
  if (!dup) return;
  throw conflict(
    'INVOICE_NO_DUPLICATE',
    `发票号码 ${no} 已经登记在 ${INVOICE_SOURCE_LABELS[dup.sourceType]} ${dup.sourceNo} 上（申请 ${dup.requestNo}，¥${formatAmount(dup.amountCents)}，开票日 ${dup.invoiceDate}）：请核对号码；是那一张登记错了的，先作废那一张`,
    { requestNo: dup.requestNo, sourceType: dup.sourceType, sourceNo: dup.sourceNo },
  );
}

async function duplicateNos(db: Db): Promise<InvoiceNoDuplicate[]> {
  return db<InvoiceNoDuplicate[]>`
    SELECT k.no AS invoice_no,
           json_agg(json_build_object('requestNo', k.request_no, 'sourceType', k.source_type, 'sourceNo', k.source_no, 'amountCents', k.amount_cents) ORDER BY k.id) AS requests
    FROM (SELECT i.*, ${NO_KEY(db)} AS no FROM invoice_requests i WHERE i.status = 'issued') k
    GROUP BY k.no, CASE WHEN k.no ~ '^[0-9]{20}$' THEN 0 ELSE k.entity_id END
    HAVING count(*) > 1
    ORDER BY max(k.id) DESC LIMIT 100`;
}

// ───────────────────────── 对账表 ─────────────────────────

const toItem = (s: InvoiceSourceLine): InvoiceReconItem => {
  const issued = s.active?.status === 'issued' ? s.active.amountCents : 0;
  const uninvoiced = Math.max(0, s.invoiceableCents - issued);
  return {
    type: s.type,
    id: s.id,
    no: s.no,
    date: s.date,
    receivedCents: s.receivedCents,
    refundedCents: s.refundedCents,
    invoiceableCents: s.invoiceableCents,
    issuedCents: issued,
    overCents: overInvoiced(s),
    uninvoicedCents: uninvoiced,
    requestedCents: s.active?.status === 'requested' ? Math.min(s.active.amountCents, uninvoiced) : 0,
    voided: s.voided,
    mark: markOf(s),
    invoiceDate: s.active?.invoiceDate ?? null,
    title: s.active?.title ?? null,
  };
};

/** 当前门店这几天的逐笔：充值、结账；没有能开的、也没开过的（全用储值付的、反结账的）不列 */
async function reconItems(db: Db, from: string, to: string): Promise<InvoiceReconItem[]> {
  const scope = { storeIds: [currentStoreId()], from, to };
  const recharges = await invoiceSources(db, 'recharge', scope);
  const checkouts = await invoiceSources(db, 'checkout', scope);
  return [...recharges, ...checkouts.filter((s) => s.invoiceableCents > 0 || s.active)].map(toItem).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

const zero = (): InvoiceReconSums => ({
  rechargeCents: 0,
  rechargeRefundedCents: 0,
  checkoutCents: 0,
  invoiceableCents: 0,
  issuedCents: 0,
  overCents: 0,
  uninvoicedCents: 0,
  requestedCents: 0,
  redCount: 0,
});
const add = (t: InvoiceReconSums, i: InvoiceReconItem) => {
  if (i.type === 'recharge') {
    t.rechargeCents += i.receivedCents;
    t.rechargeRefundedCents += i.refundedCents;
  } else t.checkoutCents += i.invoiceableCents;
  t.invoiceableCents += i.invoiceableCents;
  t.issuedCents += i.issuedCents;
  t.overCents += i.overCents;
  t.uninvoicedCents += i.uninvoicedCents;
  t.requestedCents += i.requestedCents;
  if (i.overCents > 0) t.redCount += 1;
};

function sumItems(items: readonly InvoiceReconItem[]): { days: InvoiceReconDay[]; totals: InvoiceReconSums } {
  const days = new Map<string, InvoiceReconDay>();
  const totals = zero();
  for (const i of items) {
    const day = days.get(i.date) ?? { date: i.date, ...zero() };
    days.set(i.date, day);
    add(day, i);
    add(totals, i);
  }
  return { days: [...days.values()].reverse(), totals };
}

const PeriodQuery = z.object({ from: dateSchema('开始日期'), to: dateSchema('结束日期') });
function period(raw: unknown) {
  const { from, to } = parse(PeriodQuery, raw);
  if (from > to) throw badRequest('开始日期不能晚于结束日期');
  if (daysBetween(from, to) >= INVOICE_RECON_MAX_DAYS) throw badRequest(`一次最多看 ${INVOICE_RECON_MAX_DAYS} 天`);
  return { from, to };
}

export async function invoiceRecon(db: Db, raw: unknown): Promise<InvoiceRecon> {
  const { from, to } = period(raw);
  const items = await reconItems(db, from, to);
  return { from, to, ...sumItems(items), red: items.filter((i) => i.overCents > 0), duplicates: await duplicateNos(db) };
}

const yuan = (cents: number) => formatAmount(cents);

/** 导出：上半逐日，下半逐笔，各带合计；两个合计由同一批逐笔加出来 */
export function invoiceReconCsv(items: readonly InvoiceReconItem[]): string {
  const { days, totals } = sumItems(items);
  const dayRow = (label: string, d: InvoiceReconSums) => [
    label,
    yuan(d.rechargeCents),
    yuan(d.rechargeRefundedCents),
    yuan(d.checkoutCents),
    yuan(d.invoiceableCents),
    yuan(d.issuedCents),
    yuan(d.overCents),
    yuan(d.uninvoicedCents),
    yuan(d.requestedCents),
    d.redCount,
  ];
  const sum = (key: 'receivedCents' | 'refundedCents' | 'invoiceableCents' | 'issuedCents' | 'overCents' | 'uninvoicedCents' | 'requestedCents') => yuan(items.reduce((t, i) => t + i[key], 0));
  return toCsv([
    ['营业日', '充值实收', '退储值', '结账可开', '可开合计', '已开', '其中要红冲', '没开', '其中申请中', '要红冲张数'],
    ...[...days].reverse().map((d) => dayRow(d.date, d)),
    dayRow('合计', totals),
    [],
    ['营业日', '来源', '单号', '实收', '已退', '可开', '已开', '要红冲', '没开', '申请中', '状态', '申请号', '发票号码', '开票日', '抬头'],
    ...items.map((i) => [
      i.date,
      INVOICE_SOURCE_LABELS[i.type],
      i.no,
      yuan(i.receivedCents),
      yuan(i.refundedCents),
      yuan(i.invoiceableCents),
      yuan(i.issuedCents),
      yuan(i.overCents),
      yuan(i.uninvoicedCents),
      yuan(i.requestedCents),
      `${i.voided ? '已反结账 · ' : ''}${i.mark ? INVOICE_MARK_LABELS[i.mark.state] : '没有可开的'}`,
      i.mark?.requestNo ?? '',
      // 20 位号码在表格软件里会变成科学计数法丢掉末几位：前面加制表符，按文本显示
      i.mark?.invoiceNo ? `\t${i.mark.invoiceNo}` : '',
      i.invoiceDate ?? '',
      i.title ?? '',
    ]),
    ['合计', '', `${items.length} 笔`, sum('receivedCents'), sum('refundedCents'), sum('invoiceableCents'), sum('issuedCents'), sum('overCents'), sum('uninvoicedCents'), sum('requestedCents')],
  ]);
}

export function registerInvoiceReconRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const ISSUE = guard('invoice.issue');
  app.get('/api/erp/sales-invoices/recon', { preHandler: ISSUE }, async (req) => readSnapshot(sql, (tx) => invoiceRecon(tx, req.query ?? {})));
  app.get('/api/erp/sales-invoices/recon/items', { preHandler: ISSUE }, async (req) => {
    const { date } = parse(z.object({ date: dateSchema('营业日') }), req.query ?? {});
    return readSnapshot(sql, (tx) => reconItems(tx, date, date));
  });
  app.get('/api/erp/sales-invoices/recon/export', { preHandler: ISSUE }, async (req, reply) => {
    const { from, to } = period(req.query ?? {});
    const items = await readSnapshot(sql, (tx) => reconItems(tx, from, to));
    await writeAudit(sql, { staffId: req.actor.id, action: 'export', targetType: 'invoice_recon', targetId: `${from}_${to}`, detail: { count: items.length }, ip: req.ip });
    return csvReply(reply, `开票对账_${from}_${to}.csv`, invoiceReconCsv(items));
  });
}
