// 结账单开票二维码（8.3.35，店主 2026-12-03《发卡台与收银台优化 PRD》I20、D5；docs/CASHIER_V8326.md 第 23 节）：
//   · 结账时生成令牌（checkouts.invoice_qr_token，迁移 816 的默认值），打结账单（浏览器、小票机）时，已结清、能开票的金额大于 0、
//     后台「收银台」填了对外地址的，在签字栏下面打一个开票码：对外地址 + /p/invoice/令牌。预打单（结账核对）不出码；
//   · 客人扫码（不用登录）：看门店、单号、结账时间、能开多少、这一笔的申请进度（不给消费明细、会员与手机号）；
//     填抬头申请开票，照前台申请的那一套写进开票申请（invoice_requests，来源这张结账单、经办人记系统账号、requested_via = qr），
//     财务在 ERP「财务 → 开票」照常处理；开好的发票有文件的能下载；
//   · 同一来源地址 10 分钟里令牌试错最多 30 次（与对账链接一样，进程内计数）。
// 锁：申请与前台申请同一条路径（操作编号的咨询锁 → 结账单一行 FOR KEY SHARE → 写申请），这里只先按令牌找到结账单（不加锁）。

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { INVOICE_QR_TOKEN, type InvoiceQrRequest, type InvoiceQrView } from '@shared/sales-invoices';
import { readSnapshot, type Db } from '../db';
import { AttemptLimiter } from '../lib/attempt-limiter';
import type { Deps } from '../lib/context';
import { notFound } from '../lib/errors';
import { runInStore } from '../lib/store-context';
import { parse } from '../lib/validate';
import { readFile } from './inventory';
import { checkoutInvoiceable, requestInvoiceByQr } from './sales-invoices';
import { loadSettings } from './settings';

const NOT_FOUND = '开票码不对或已失效，请联系门店前台';

/** 客人扫码页看到的这一笔 */
export async function invoiceQrView(db: Db, checkoutId: number): Promise<InvoiceQrView> {
  const [c] = await db<{ checkoutNo: string; createdAt: Date; businessDate: string; status: string }[]>`
    SELECT checkout_no, created_at, business_date::text AS business_date, status FROM checkouts WHERE id = ${checkoutId}`;
  if (!c) throw notFound(NOT_FOUND);
  const { storeName } = await loadSettings(db);
  const { invoiceableCents, voided } = await checkoutInvoiceable(db, checkoutId);
  const rows = await db<
    {
      requestNo: string;
      status: string;
      titleType: InvoiceQrRequest['titleType'];
      title: string;
      invoiceKind: InvoiceQrRequest['invoiceKind'];
      amountCents: string;
      invoiceNo: string | null;
      invoiceDate: string | null;
      fileId: number | null;
      requestedAt: Date;
      rejectReason: string | null;
    }[]
  >`
    SELECT request_no, status, title_type, title, invoice_kind, amount_cents::text AS amount_cents, invoice_no, invoice_date::text AS invoice_date,
           file_id, requested_at, reject_reason
    FROM invoice_requests WHERE source_type = 'checkout' AND source_id = ${checkoutId} ORDER BY id DESC`;
  const a = rows.find((r) => r.status === 'requested' || r.status === 'issued');
  const latest = rows[0];
  return {
    storeName,
    checkoutNo: c.checkoutNo,
    checkoutAt: new Date(c.createdAt).toISOString(),
    businessDate: c.businessDate,
    voided,
    invoiceableCents,
    active: a
      ? {
          requestNo: a.requestNo,
          status: a.status as InvoiceQrRequest['status'],
          titleType: a.titleType,
          title: a.title,
          invoiceKind: a.invoiceKind,
          amountCents: Number(a.amountCents),
          invoiceNo: a.status === 'issued' ? a.invoiceNo : null,
          invoiceDate: a.status === 'issued' ? a.invoiceDate : null,
          hasFile: a.status === 'issued' && a.fileId !== null,
          requestedAt: new Date(a.requestedAt).toISOString(),
        }
      : null,
    lastRejected: !a && latest?.status === 'rejected' ? { requestNo: latest.requestNo, reason: latest.rejectReason ?? '' } : null,
  };
}

const TokenParam = z.object({ token: z.string() });

export function registerInvoiceQrRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const limiter = new AttemptLimiter();

  /** 按令牌找结账单（不对的记一次试错）；之后都在那张结账单的门店里办 */
  const open = async (params: unknown, ip: string, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
    limiter.check(ip);
    const { token } = parse(TokenParam, params);
    const [c] = INVOICE_QR_TOKEN.test(token) ? await sql<{ id: number; storeId: number }[]>`SELECT id, store_id FROM checkouts WHERE invoice_qr_token = ${token}` : [];
    if (!c) {
      limiter.fail(ip);
      throw notFound(NOT_FOUND);
    }
    return { id: Number(c.id), storeId: Number(c.storeId) };
  };

  app.get('/api/public/invoice-qr/:token', async (req, reply) => {
    const c = await open(req.params, req.ip, reply);
    return runInStore(c.storeId, () => readSnapshot(sql, (tx) => invoiceQrView(tx, c.id)));
  });

  // 申请开票：与前台申请同一套核对（已反结账、没有能开的、金额超过能开的、已经有申请中 / 已开的都拒）；没收到结果原样重提只记一张
  app.post('/api/public/invoice-qr/:token/request', async (req, reply) => {
    const c = await open(req.params, req.ip, reply);
    return runInStore(c.storeId, async () => {
      const r = await requestInvoiceByQr(deps, c.id, req.body, req.ip);
      reply.code(r.replayed ? 200 : 201);
      return readSnapshot(sql, (tx) => invoiceQrView(tx, c.id));
    });
  });

  // 开好的发票文件（这一笔现在已开、有文件的那张）
  app.get('/api/public/invoice-qr/:token/file', async (req, reply) => {
    const c = await open(req.params, req.ip, reply);
    const [row] = await sql<{ fileId: number; invoiceNo: string }[]>`
      SELECT file_id, invoice_no FROM invoice_requests
      WHERE source_type = 'checkout' AND source_id = ${c.id} AND status = 'issued' AND file_id IS NOT NULL ORDER BY id DESC LIMIT 1`;
    const file = row ? await readFile(sql, deps.config, Number(row.fileId), 'sales_invoice', { staffId: null, via: 'invoice_qr.sales_invoice' }) : null;
    if (!row || !file) throw notFound('发票还没开好，或开好的发票没有文件（请留意邮箱，或联系门店前台）');
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(`发票-${row.invoiceNo}.pdf`)}`);
    return reply.send(file.data);
  });
}
