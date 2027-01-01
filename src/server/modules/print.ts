// 打印用的只读数据（R1.3）：80mm 结账单。交班表直接用 /api/shifts/:id 的班次记录。
// 不改任何单据；结账单在同一个快照里读结账单、明细与余额流水。
//
// v0.7.28 ⑥ 业务单据打到小票机（docs/SCHEDULE_FINISH.md 第 7 节，N7）：结账单、退款单、交班表、日结单（80mm 汇总）
// 在只读快照里排好 ESC/POS 内容（不加业务锁），建成打印任务交给按台的队列；能不能打看「打印单据到小票机」与能不能看那张单据
// （与浏览器打印同一套）。打印机离线、故障时进「等打印机恢复」，恢复后自动补打（devices.ts 的断网打印队列）。
// 杯贴（店主 2026-12-12，docs/HARDWARE.md 第 11.3 节）同一条路打到标签打印机：一杯一张，按那台登记的标签宽高与指令排好。

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { businessDateOf, ISO_DATE } from '@shared/business-date';
import { isDocJobKind, PRINT_PAYLOAD_MAX_BYTES, type DeviceJob, type DeviceJobKind, type DeviceOptions } from '@shared/devices';
import { INSTANCE_LABELS } from '@shared/instance';
import { can } from '@shared/permissions';
import { PRINT_PRINTER_KINDS, printerKindOf, type CheckoutPrint, type CheckoutPrintLine, type PrintDoc, type PrintPrinter, type PrintPrinterKind } from '@shared/print';
import { invoiceQrUrl, type CheckoutInvoiceQr } from '@shared/sales-invoices';
import { guard } from '../auth/guard';
import { readSnapshot, type Db } from '../db';
import { buildCupLabels, cupLabelOptionsOf, labelSpecOf } from '../devices/cup-labels';
import { publishedPrints } from './print-design';
import { buildCheckoutSlip, buildRefundSlip, buildSettlementSlip, buildShiftSlip, type SlipMeta } from '../devices/slips';
import { ctxOf, type Deps } from '../lib/context';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { idParam, parse } from '../lib/validate';
import { cancelJob, createDocJob, getStoreJob, listJobs } from './devices';
import { cupLabels } from './cup-label-data';
import { getCheckout } from './frontdesk/checkout';
import { loadFrontdeskRules } from './frontdesk';
import { checkoutInvoiceable } from './sales-invoices';
import { allinpayPrintQr } from './einvoice-allinpay';
import { getRefund } from './frontdesk/refunds';
import { resolveReadableDate } from './ledger';
import { loadSettings } from './settings';
import { computeSettlement } from './settlement';
import { blindRestricted, blindView, getShift, shiftBlindError } from './shifts';
import { lineSkuCodeSql } from './product-sku-codes';
import { technicianTextSql } from './technicians';
import { currentStoreId } from '../lib/store-context';

/** 结账单的开票码（8.3.35 I20）：已结清、能开票的金额大于 0、后台填了对外地址、结账单有令牌（8.3.35 起结的）才给 */
async function invoiceQrOf(db: Db, id: number, status: string): Promise<CheckoutInvoiceQr | null> {
  if (status !== 'completed') return null;
  const base = (await loadFrontdeskRules(db)).invoiceQrBaseUrl;
  if (!base) return null;
  const [row] = await db<{ token: string | null }[]>`SELECT invoice_qr_token AS token FROM checkouts WHERE id = ${id}`;
  if (!row?.token) return null;
  const { invoiceableCents } = await checkoutInvoiceable(db, id);
  return invoiceableCents > 0 ? { url: invoiceQrUrl(base, row.token), invoiceableCents, provider: 'yuzu' } : null;
}

/**
 * 打结账单用通联的开票码（TL28，印码自助）：通联印码开着的，换成通联的码（先确认有这个金额的码，没有就向通联要；要不到的不打码）；
 * 没开的照旧用柚子自己的码。向通联要码在读快照以外（调对外接口不放在事务里）
 */
async function withAllinpayQr(deps: Deps, d: CheckoutPrint): Promise<CheckoutPrint> {
  if (d.status !== 'completed') return d;
  const qr = await allinpayPrintQr(deps, d.id);
  return qr === undefined ? d : { ...d, invoiceQr: qr };
}

export async function checkoutForPrint(db: Db, id: number): Promise<CheckoutPrint> {
  const detail = await getCheckout(db, id);
  const billIds = detail.bills.map((b) => b.billId);
  // 结账那一刻的明细：结账时已经挂上、当时还没作废的。反结账时作废的门票照样打出，之后新挂的明细不算这张单
  const lines = billIds.length
    ? await db<(Omit<CheckoutPrintLine, 'perks' | 'lineDiscount' | 'skuCode'> & { billId: number; finalAmount: number | null; rule: string | null; reason: string | null; skuCode: string | null })[]>`
        SELECT l.id, l.bill_id, l.name, l.unit_price, l.quantity, l.amount, ${technicianTextSql(db, 'l')} AS technician,
               d.final_amount, d.rule, d.reason, ${lineSkuCodeSql(db, 'l')} AS sku_code
        FROM bill_lines l JOIN checkouts c ON c.id = ${id}
        -- 结账那一刻这一行的单项打折（8.2.1；8.2.8 / 8.2.19 的自动折扣也在这张表）
        LEFT JOIN LATERAL (SELECT x.final_amount, x.rule, x.reason FROM bill_line_discounts x
                           WHERE x.line_id = l.id AND x.created_at <= c.created_at AND (x.status = 'active' OR x.revoked_at > c.created_at)
                           ORDER BY x.id DESC LIMIT 1) d ON true
        WHERE l.bill_id IN ${db(billIds)} AND l.posted_at <= c.created_at AND (l.voided_at IS NULL OR l.voided_at > c.created_at)
        ORDER BY l.bill_id, l.id`
    : [];
  const consumptionIds = detail.payments.flatMap((p) => (p.consumption ? [p.consumption.id] : []));
  const entries = consumptionIds.length
    ? await db<{ consumptionId: number; principalDelta: number; bonusDelta: number; principalAfter: number; bonusAfter: number }[]>`
        SELECT consumption_id, principal_delta, bonus_delta, principal_after, bonus_after FROM ledger_entries
        WHERE consumption_id IN ${db(consumptionIds)} AND entry_type = 'consume'`
    : [];
  const invoiceQr = await invoiceQrOf(db, id, detail.status);
  return {
    ...detail,
    invoiceQr,
    bills: detail.bills.map((b) => {
      // 这一行被哪几类权益抵到了（8.1.15）：结账单的「优惠与赠送」里记了适用明细的（签赠、券、会员折扣）
      const own = lines
        .filter((l) => l.billId === b.billId)
        .map(
          ({ id: lineId, name, unitPrice, quantity, amount, technician, finalAmount, rule, reason, skuCode }): CheckoutPrintLine => ({
            id: Number(lineId),
            perks: [...new Set(detail.perks.filter((p) => p.lineIds.includes(Number(lineId))).map((p) => p.kind))],
            name,
            unitPrice,
            quantity,
            amount,
            technician,
            skuCode,
            lineDiscount:
              finalAmount === null
                ? null
                : {
                    finalAmount: Number(finalAmount),
                    rule: (rule as NonNullable<CheckoutPrintLine['lineDiscount']>['rule']) ?? null,
                    // 按摩礼遇（AY14）：小票上写减了多少、为什么；团员离场时打的会员折扣（CX104）写哪位会员、几折
                    ...((rule === 'massage_gift' || rule === 'team_member') && reason ? { note: reason } : {}),
                  },
          }),
        );
      return { ...b, lines: own, linesTotal: own.reduce((s, l) => s + l.amount, 0) };
    }),
    payments: detail.payments.map((p) => {
      // 团员离场时刷卡付的（CX103，这里认「此前先付」）不印卡余额：那是他离场那一刻的数，单子交给的是主手牌
      const earlier = detail.prepaid?.some((x) => x.paymentId === Number(p.id));
      const e = p.consumption && !earlier ? entries.find((x) => x.consumptionId === p.consumption!.id) : undefined;
      return {
        ...p,
        balance: e
          ? {
              before: { principal: e.principalAfter - e.principalDelta, bonus: e.bonusAfter - e.bonusDelta },
              after: { principal: e.principalAfter, bonus: e.bonusAfter },
            }
          : null,
      };
    }),
  };
}

// ───────────────────────── 业务单据打到小票机（v0.7.28） ─────────────────────────

/** 设备登记的打印设置（devices.options） */
type PrinterOptions = Pick<DeviceOptions, 'touchill' | 'paperWidth' | 'labelLanguage' | 'labelWidthMm' | 'labelHeightMm' | 'labelCut' | 'labelLeftMarginMm' | 'labelGapMm'>;
/** 标签打印机的标签：没填的按登记时的默认（TSPL、40 × 30 毫米，devices.ts） */
const labelOf = labelSpecOf;

/** 「打到小票机 / 标签机」能选的打印机：启用的、配好了地址的小票打印机或标签打印机（按区域、编号），带这台排队、等恢复的张数 */
export async function listPrinters(db: Db, kind: PrintPrinterKind = 'printer'): Promise<PrintPrinter[]> {
  const rows = await db<(Omit<PrintPrinter, 'paperWidth' | 'label'> & { options: PrinterOptions })[]>`
    SELECT d.id, d.code, d.name, d.area, d.status, d.status_code, d.options,
           (SELECT count(*)::int FROM device_jobs j WHERE j.device_id = d.id AND j.status IN ('queued', 'sending', 'waiting')) AS waiting
    FROM devices d
    WHERE d.enabled AND d.kind = ${kind} AND d.connection IN ('network', 'print_server') AND d.host IS NOT NULL AND d.port IS NOT NULL
      AND d.store_id = ${currentStoreId()}
    ORDER BY d.area, d.code`;
  return rows.map(({ options, ...r }) => ({ ...r, paperWidth: options.paperWidth === 58 ? 58 : 80, ...(kind === 'label_printer' ? { label: labelOf(options) } : {}) }));
}

const PrintDocInput = z.discriminatedUnion(
  'type',
  [
    z.object({ type: z.literal('checkout'), id: z.number().int().positive() }),
    z.object({ type: z.literal('refund'), id: z.number().int().positive() }),
    z.object({ type: z.literal('shift'), id: z.number().int().positive() }),
    z.object({ type: z.literal('settlement'), date: z.string().regex(ISO_DATE, '营业日格式应为 YYYY-MM-DD') }),
    z.object({ type: z.literal('cup_labels'), orderNo: z.string().trim().min(1, '缺少点单号').max(40, '点单号太长') }),
  ],
  '请选择要打的单据',
);
const PrintJobInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  deviceId: z.number('请选择打印机').int().positive('请选择打印机'),
  doc: PrintDocInput,
});

const KIND_OF: Record<PrintDoc['type'], DeviceJobKind> = {
  checkout: 'checkout_slip',
  refund: 'refund_slip',
  shift: 'shift_slip',
  settlement: 'settlement_slip',
  cup_labels: 'cup_label',
};
const PrintersQuery = z.object({ kind: z.enum(PRINT_PRINTER_KINDS, '打印机种类不对').default('printer') });

/**
 * 核对能看这张单据（与浏览器打印同一套权限），在只读快照里排好内容。
 * 结账单、退款单：前台查询；交班表：只能打自己的，能看历史营业日的岗位能打别人的；日结单：按能看的营业日；
 * 杯贴：与浏览器的杯贴页同一套（厨房屏或点单），按那台标签机登记的标签宽高与指令排。
 */
async function renderDoc(deps: Deps, req: FastifyRequest, doc: PrintDoc, options: PrinterOptions) {
  const paperWidth = options.paperWidth === 58 ? 58 : 80;
  const { sql, config } = deps;
  const settings = await loadSettings(sql);
  const meta: SlipMeta = {
    storeName: settings.storeName,
    instanceLabel: INSTANCE_LABELS[config.instance],
    production: config.instance === 'prod',
    timeZone: config.timezone,
    paperWidth,
    touchill: options.touchill,
    issuedAt: new Date(),
    issuedBy: req.actor.displayName,
    businessDayStartHour: settings.businessDayStartHour,
  };
  const need = (perm: Parameters<typeof can>[1]) => {
    if (!can(req.actor, perm)) throw forbidden();
  };
  switch (doc.type) {
    case 'checkout': {
      need('frontdesk.read');
      const d = await withAllinpayQr(deps, await readSnapshot(sql, (tx) => checkoutForPrint(tx, doc.id)));
      if (meta.touchill && paperWidth === 80) meta.layout = (await publishedPrints(sql, ['checkout'])).checkout;
      return { ref: String(doc.id), label: `结账单 ${d.checkoutNo}`, payload: buildCheckoutSlip(d, meta) };
    }
    case 'refund': {
      need('frontdesk.read');
      const d = await readSnapshot(sql, (tx) => getRefund(tx, doc.id));
      if (paperWidth === 80) meta.layout = (await publishedPrints(sql, ['refund'])).refund;
      return { ref: String(doc.id), label: `退款单 ${d.refundNo}`, payload: buildRefundSlip(d, meta) };
    }
    case 'shift': {
      need('ledger.readToday');
      const shift = await getShift(sql, doc.id);
      if (shift.staffId !== req.actor.id && !can(req.actor, 'ledger.readHistory')) throw forbidden('只能打印自己的交班表');
      // 交班盲点（8.2.30）：提交实点之前不打印（打出来就看到应有现金了）
      if ((await blindView(sql, req.actor, shift)).blind) throw conflict('SHIFT_BLIND', '店里开了交班盲点：先在交班页提交实点，再打印交班表');
      if (paperWidth === 80) meta.layout = (await publishedPrints(sql, ['shift'])).shift;
      return { ref: String(doc.id), label: `交班表 ${shift.shiftNo}`, payload: buildShiftSlip(shift, meta) };
    }
    case 'settlement': {
      need('ledger.readToday');
      const target = await resolveReadableDate(deps, req, doc.date);
      if (await blindRestricted(sql, req.actor)) throw shiftBlindError();
      const today = businessDateOf(new Date(), config.timezone, settings.businessDayStartHour);
      const st = await readSnapshot(sql, (tx) => computeSettlement(tx, target, today));
      return { ref: target, label: `日结单 ${target}`, payload: buildSettlementSlip(st, meta) };
    }
    case 'cup_labels': {
      if (!can(req.actor, 'dining.kitchen') && !can(req.actor, 'dining.order')) throw forbidden();
      const d = await readSnapshot(sql, (tx) => cupLabels(tx, doc.orderNo));
      const payload = buildCupLabels(d, cupLabelOptionsOf(options, config.timezone));
      return { ref: d.orderNo, label: `杯贴 ${d.orderNo}（${d.labels.length} 张）`, payload };
    }
  }
}

export function registerPrintRoutes(app: FastifyInstance, deps: Deps) {
  const log = (msg: string, err: unknown) => app.log.error({ err }, msg);

  app.get('/api/print/checkouts/:id', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const d = await withAllinpayQr(deps, await readSnapshot(deps.sql, (tx) => checkoutForPrint(tx, id)));
    const layout = (await publishedPrints(deps.sql, ['checkout'])).checkout;
    if (layout) {
      const values = {};
      const { config } = deps;
      buildCheckoutSlip(
        d,
        {
          storeName: (await loadSettings(deps.sql)).storeName,
          instanceLabel: INSTANCE_LABELS[config.instance],
          production: config.instance === 'prod',
          timeZone: config.timezone,
          paperWidth: 80,
          touchill: true,
          issuedAt: new Date(),
          issuedBy: req.actor.displayName,
        },
        values,
      );
      d.design = { layout, values };
    }
    return d;
  });

  app.get('/api/print/printers', { preHandler: guard('print.network') }, async (req) => listPrinters(deps.sql, parse(PrintersQuery, req.query).kind));

  // 打一张单据：先核对、排好内容（只读，不加锁），再建打印任务（操作编号的咨询锁 → 打印机一行）
  app.post('/api/print/jobs', { preHandler: guard('print.network') }, async (req) => {
    const input = parse(PrintJobInput, req.body);
    const [printer] = await deps.sql<{ kind: string; options: PrinterOptions }[]>`SELECT kind, options FROM devices WHERE id = ${input.deviceId} AND store_id = ${currentStoreId()}`;
    if (!printer) throw notFound('打印机不存在');
    // 杯贴只打到标签打印机，别的单据只打到小票打印机（建任务时锁住设备一行再核对一次，createDocJob）
    if (printer.kind !== printerKindOf(input.doc.type)) throw unprocessable('DEVICE_UNSUPPORTED', input.doc.type === 'cup_labels' ? '杯贴只能打到标签打印机' : '单据只能打到小票打印机');
    const r = await renderDoc(deps, req, input.doc, printer.options);
    if (r.payload.length > PRINT_PAYLOAD_MAX_BYTES) throw unprocessable('PRINT_TOO_LONG', '这张单据太长，打不到小票机上，请用浏览器打印');
    return createDocJob(deps, { clientKey: input.clientKey, deviceId: input.deviceId, kind: KIND_OF[input.doc.type], docRef: r.ref, docLabel: r.label, payload: r.payload }, ctxOf(req), log);
  });

  app.get('/api/print/jobs/:id', { preHandler: guard('print.network') }, async (req): Promise<DeviceJob> => getStoreJob(deps.sql, parse(idParam, req.params).id));

  // 还没打完的单据（排队、发送中、等打印机恢复）：设备页的「打印队列」
  app.get('/api/print/queue', { preHandler: guard('print.network') }, async () => {
    const jobs = await listJobs(deps.sql, { open: true, limit: 100 });
    return jobs.filter((j) => isDocJobKind(j.kind));
  });

  app.post('/api/print/jobs/:id/cancel', { preHandler: guard('print.network') }, async (req) => cancelJob(deps, parse(idParam, req.params).id, ctxOf(req), can(req.actor, 'device.manage')));
}
