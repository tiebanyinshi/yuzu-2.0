// 通联全电发票（店主 2026-12-19「我们也要求开通发票服务，我们采用使用api的方式」、选「印码自助＋前台代开」TL28；docs/ALLINPAY.md 第 13 节）。
//   · 设置（TL29–TL31、TL34）：开票内容、税收分类编码、税率、优惠政策、单位，结账单 / 回款一类、会员充值一类；总开关、印码、前台自动交。
//     税率不预设，没填不交；运行环境没写 ALLINPAY_EINVOICE=on 的也不交。
//   · 前台代开：前台登记抬头以后记「等交」，每分钟任务交通联开（openInvoiceBasic，前台不等通联）；财务点「交给通联开」的当场交——先在锁里记「交了」（单号存下、读得回来），事务外调通联，
//     再写结果。通联明确没受理的改回「申请中」并写原因；不知道的（超时、断网、5xx）留在「交了」，每分钟任务按单号去查：
//     查到的照通联那边的走；5 分钟还查不到的按原单号原样再交一次（单号唯一，通联不会开两张）；30 分钟还查不到改回「申请中」写原因。
//     财务点交的时候，来源（结账、充值、回款）不满 15 秒的也先记「等交」，到点由每分钟任务交（通联要交易完成 10 秒以后再开）。
//   · 开好：查到 ISSUED 去拿详情（发票号码、金额），马上下载 PDF 存进柚子；PDF 没下下来的先记已开，之后再下。
//   · 冲红（TL35）：作废通联开的发票 = 交通联冲红；通联回「已冲红」才记「已作废」，之后可以重新申请。
//   · 小票上的码（印码自助）：打结账单时向通联要一个码（generateInvoiceQR，一张结账单、一个金额一个码），客人微信扫、自己填抬头；
//     每分钟任务按「越久查得越少」去查，开好的记进开票申请（requested_via = allinpay_qr，经办人记系统账号）。
//     这张结账单已经有申请中（还没交通联）的，那张自动驳回、记客人扫的这张；已经交了或已开的，标「重复开票」等财务冲红其中一张（TL32）。
// 锁：交与冲红都只锁申请一行（FOR UPDATE，带版本号的由页面带来）；记扫码开的先锁结账单一行（FOR KEY SHARE，与前台申请同一把）、再锁码一行、
//     再锁这张结账单现在的申请，同一来源靠部分唯一索引兜底。调通联都在事务外。

import { randomInt, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  DEFAULT_EINVOICE_RULES,
  EINVOICE_RATES,
  EINVOICE_TAX_CODE,
  TAX_NO_PATTERN,
  type EinvoiceDuplicate,
  type EinvoiceItem,
  type EinvoiceRules,
  type EinvoiceSettingsView,
  type InvoiceSourceType,
  type SalesInvoice,
} from '@shared/sales-invoices';
import { guard } from '../auth/guard';
import { isUniqueViolation, type Db, type Tx } from '../db';
import { createAllinpayInvoiceApi, InvoiceRefused, type AllinpayInvoiceApi, type InvoiceDetail, type InvoiceLine } from '../integrations/allinpay-invoice';
import { withCallLog } from '../integrations/calls';
import { ctxOf, type Actor, type Deps } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { todayIn } from '../lib/dates';
import { hashRequest } from '../lib/idempotency';
import { saveRuleSetting } from '../lib/rule-settings';
import { runInStore } from '../lib/store-context';
import { settingRow } from '../lib/store-settings';
import { eachIsolated } from '../lib/throttle';
import { nextDocNo, setTxTimeouts } from '../lib/tx';
import { parse } from '../lib/validate';
import { preparePdfForTx, savePreparedPdfTx } from './inventory/index';
import { lockSalesInvoiceNo } from './sales-invoice-recon';
import { assertStillInvoiceable, auditInvoice, checkoutInvoiceable, getSalesInvoice } from './sales-invoices';
import { systemStaffId } from './system-staff';

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** 通联要交易完成 10 秒以后再开，留 5 秒 */
export const EINVOICE_SOURCE_FRESH_MS = 15 * SEC;
/** 交了不知道结果：多久以后去查 */
const CHECK_AFTER_SUBMIT_MS = 90 * SEC;
/** 交了查不到：满这么久按原单号再交一次 */
export const EINVOICE_RESEND_AFTER_MS = 5 * MIN;
/** 交了一直查不到：满这么久改回「申请中」 */
export const EINVOICE_GIVE_UP_AFTER_MS = 30 * MIN;
/** 冲红交了还是「已开」：满这么久再交一次冲红 */
const REVERSE_RESEND_AFTER_MS = 3 * MIN;
/** 小票上的码满这么久不再查 */
export const EINVOICE_QR_EXPIRE_MS = 31 * DAY;
/** 每分钟任务一次最多查多少张 */
const SWEEP_LIMIT = 20;
/** 打结账单时向通联要码最多等多久 */
const QR_TIMEOUT_MS = 5 * SEC;

const yuan = (cents: number) => `¥${Math.trunc(cents / 100)}.${String(Math.abs(cents) % 100).padStart(2, '0')}`;
const cut = (s: string, n = 200) => (s.length > n ? s.slice(0, n) : s);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ───────────────────────── 单号 ─────────────────────────

const NO_CHARS = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const tail = (n: number) => Array.from({ length: n }, () => NO_CHARS[randomInt(NO_CHARS.length)]).join('');
/** 单号里的日期段：只是让单号好认、不撞，按 UTC 取（不当营业日、自然日用，见 docs/CONVENTIONS.md 第 7 节） */
const stamp = (d: Date) => d.toISOString().slice(2, 10).replaceAll('-', '');
/** 交通联开的单号：YZI + 日期 + 8 位申请编号 + 6 位随机尾巴（另一套实例、恢复过的库排出同一个编号也撞不上） */
export const invoiceOrderNo = (id: number, now = new Date()) => `YZI${stamp(now)}${String(id).padStart(8, '0')}${tail(6)}`;
/** 小票开票码的单号：YZQ + 日期 + 11 位随机（通联这个接口单号最多 20 位） */
export const qrOrderNo = (now = new Date()) => `YZQ${stamp(now)}${tail(11)}`;

// ───────────────────────── 设置 ─────────────────────────

export async function loadEinvoiceRules(db: Db): Promise<EinvoiceRules> {
  const v = (await settingRow<Partial<EinvoiceRules>>(db, 'einvoice_rules'))?.value ?? {};
  return {
    ...DEFAULT_EINVOICE_RULES,
    ...v,
    service: { ...DEFAULT_EINVOICE_RULES.service, ...v.service },
    recharge: { ...DEFAULT_EINVOICE_RULES.recharge, ...v.recharge },
  };
}

const ItemInput = z
  .object({
    goodsName: z.string('请填写开票内容').trim().min(1, '请填写开票内容').max(40, '开票内容最多 40 个字'),
    taxCode: z.string('请填写税收分类编码').trim().regex(EINVOICE_TAX_CODE, '税收分类编码是 19 位数字'),
    ratePermyriad: z
      .number('税率不对')
      .int('税率不对')
      .refine((r) => (EINVOICE_RATES as readonly number[]).includes(r), '税率不在通联支持的那几档里')
      .nullable(),
    policyCode: z.number('优惠政策不对').int().min(1, '优惠政策不对').max(18, '优惠政策不对').nullable(),
    unit: z.string().trim().max(10, '单位最多 10 个字'),
  })
  .refine((i) => !(i.policyCode === 3 || i.policyCode === 4) || i.ratePermyriad === null || i.ratePermyriad === 0, {
    message: '免税、不征税的税率要选 0',
    path: ['ratePermyriad'],
  });

const RulesInput = z
  .object({
    enabled: z.boolean('请选择开不开'),
    printQr: z.boolean('请选择印不印码'),
    autoIssue: z.boolean('请选择自动交不交'),
    service: ItemInput,
    recharge: ItemInput,
    remark: z.string().trim().max(100, '发票备注最多 100 个字'),
  })
  .refine((v) => !v.enabled || (v.service.ratePermyriad !== null && v.recharge.ratePermyriad !== null), {
    message: '要打开通联开票，先把两类开票内容的税率都填上（以会计说的为准）',
    path: ['enabled'],
  });

/** 现在不交通联的原因（空 = 会交） */
export function einvoiceBlockers(deps: Deps, rules: EinvoiceRules): string[] {
  const out: string[] = [];
  if (!deps.config.integrations.allinpayInvoice) out.push('运行环境没接通联开票（门店收银那套通联参数配齐，再把 ALLINPAY_EINVOICE 写成 on）');
  if (!rules.enabled) out.push('「通联开票」总开关没开');
  if (rules.service.ratePermyriad === null) out.push('结账单、回款开票内容的税率没填');
  if (rules.recharge.ratePermyriad === null) out.push('会员充值开票内容的税率没填');
  return out;
}

/** 通联开票的接口（运行环境接了就有；查回、冲红在总开关关了以后也照样用，免得交出去的没人管） */
export function allinpayInvoiceApi(deps: Deps): AllinpayInvoiceApi | null {
  const cfg = deps.config.integrations.allinpayInvoice;
  return cfg ? createAllinpayInvoiceApi(cfg) : null;
}

/** 现在交不交通联：接了、开了、税率都填了才交 */
export async function einvoiceActive(deps: Deps, db: Db): Promise<{ api: AllinpayInvoiceApi; rules: EinvoiceRules } | null> {
  const api = allinpayInvoiceApi(deps);
  if (!api) return null;
  const rules = await loadEinvoiceRules(db);
  return einvoiceBlockers(deps, rules).length ? null : { api, rules };
}

/** 一张发票开什么：充值开「预付卡销售」那一类，其余开服务那一类；整笔一行（TL29） */
function linesFor(rules: EinvoiceRules, type: InvoiceSourceType, amountCents: number): InvoiceLine[] {
  const item: EinvoiceItem = type === 'recharge' ? rules.recharge : rules.service;
  return [{ goodsName: item.goodsName, taxCode: item.taxCode, ratePermyriad: item.ratePermyriad ?? 0, policyCode: item.policyCode, unit: item.unit, amountCents }];
}

// ───────────────────────── 交通联开（前台代开） ─────────────────────────

interface SubmitRow {
  status: string;
  version: number;
  issuedVia: string | null;
  requestNo: string;
  amountCents: string;
  sourceType: InvoiceSourceType;
  sourceId: number;
  titleType: 'personal' | 'company';
  title: string;
  taxNo: string;
  email: string;
  phone: string;
  invoiceKind: 'normal' | 'special';
}

interface Payload {
  requestNo: string;
  amountCents: number;
  sourceType: InvoiceSourceType;
  titleType: 'personal' | 'company';
  title: string;
  taxNo: string;
  email: string;
  phone: string;
  special: boolean;
}

/** 交给通联开的内容（不含单号）：真交出去时记进 provider_request，查不到原样重交时照这份交，不按后来改过的设置重算 */
type IssueContent = Omit<Parameters<AllinpayInvoiceApi['issue']>[0], 'orderNo'>;

const contentOf = (rules: EinvoiceRules, p: Payload): IssueContent => ({
  amountCents: p.amountCents,
  lines: linesFor(rules, p.sourceType, p.amountCents),
  title: { type: p.titleType === 'company' ? 'ORGANIZATION' : 'INDIVIDUAL', name: p.title, taxNo: p.taxNo, email: p.email, phone: p.phone },
  special: p.special,
  remark: rules.remark,
});

const payloadOf = (r: SubmitRow): Payload => ({
  requestNo: r.requestNo,
  amountCents: Number(r.amountCents),
  sourceType: r.sourceType,
  titleType: r.titleType,
  title: r.title,
  taxNo: r.taxNo,
  email: r.email,
  phone: r.phone,
  special: r.invoiceKind === 'special',
});

async function sourceCreatedAt(db: Db, type: InvoiceSourceType, id: number): Promise<Date | null> {
  const [r] =
    type === 'checkout'
      ? await db<{ at: Date }[]>`SELECT created_at AS at FROM checkouts WHERE id = ${id}`
      : type === 'recharge'
        ? await db<{ at: Date }[]>`SELECT created_at AS at FROM recharges WHERE id = ${id}`
        : await db<{ at: Date }[]>`SELECT created_at AS at FROM ar_collections WHERE id = ${id}`;
  return r ? new Date(r.at) : null;
}

const SUBMIT_COLUMNS = (db: Db) => db`
  status, version, issued_via, request_no, amount_cents::text AS amount_cents, source_type, source_id, title_type, title, tax_no, email, phone, invoice_kind`;

/**
 * 交通联开（前台登记后自动交、财务点「交给通联开」、开失败以后重交）：先在锁里记「交了」（新单号存下），事务外调通联，再写结果。
 * 返回 queued（来源不满 15 秒，等每分钟任务交）/ sent（通联受理了）/ refused（通联明确没受理，已改回申请中）/ unknown（不知道，等查回）
 */
export async function submitToAllinpay(
  deps: Deps,
  id: number,
  by: { staffId: number | null; version?: number; ip?: string; defer?: boolean },
  now = new Date(),
): Promise<'queued' | 'sent' | 'refused' | 'unknown'> {
  const active = await einvoiceActive(deps, deps.sql);
  if (!active) throw unprocessable('EINVOICE_OFF', `现在不交通联开票：${einvoiceBlockers(deps, await loadEinvoiceRules(deps.sql)).join('；')}`);
  // 结账单的：小票上的通联码先查一次（客人可能已经扫码开好了，那样这张会被自动驳回，不交第二张）；
  // 只记「等交」的（前台登记、客人扫码页）不在这里调通联，交的时候由每分钟任务查
  if (!by.defer) {
    const [src] = await deps.sql<{ sourceType: InvoiceSourceType; sourceId: number }[]>`SELECT source_type, source_id FROM invoice_requests WHERE id = ${id}`;
    if (src?.sourceType === 'checkout') await settleOpenQr(deps, active.api, Number(src.sourceId), now);
  }
  const plan = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [r] = await tx<SubmitRow[]>`SELECT ${SUBMIT_COLUMNS(tx)} FROM invoice_requests WHERE id = ${id} FOR UPDATE`;
    if (!r) throw notFound('开票申请不存在');
    if (by.version !== undefined && r.version !== by.version) throw conflict('INVOICE_REQUEST_CHANGED', '这张申请刚被别人处理过，请刷新后再看');
    if (r.status !== 'requested') throw conflict('INVOICE_REQUEST_DONE', '这张申请已经处理过了');
    if (r.issuedVia === 'sending') throw conflict('INVOICE_SENDING', '这张已经交给通联了，等结果');
    await assertStillInvoiceable(tx, id);
    const staffId = by.staffId ?? (await systemStaffId(tx));
    const orderNo = invoiceOrderNo(id, now);
    const at = await sourceCreatedAt(tx, r.sourceType, Number(r.sourceId));
    const sendAt = Math.max(at ? at.getTime() + EINVOICE_SOURCE_FRESH_MS : 0, by.defer ? now.getTime() : 0);
    const queued = !!by.defer || sendAt > now.getTime();
    // 新的一次交：上一次（开失败的）通联申请单号清掉，查回只按这一次的单号查；真交出去的这就记下交的内容
    const content = queued ? null : contentOf(active.rules, payloadOf(r));
    await tx`
      UPDATE invoice_requests
      SET issued_via = 'sending', provider_order_no = ${orderNo}, provider_ref = NULL, provider_request = ${content ? tx.json(content as never) : null},
          provider_status = ${queued ? 'queued' : 'submitted'}, provider_error = NULL,
          provider_next_check_at = ${queued ? new Date(sendAt) : new Date(now.getTime() + CHECK_AFTER_SUBMIT_MS)},
          handled_by = ${staffId}, handled_at = ${now}, version = version + 1
      WHERE id = ${id}`;
    await auditInvoice(tx, staffId, id, { op: 'allinpay_submit', requestNo: r.requestNo, orderNo, queued }, by.ip);
    return { orderNo, staffId, requestNo: r.requestNo, content };
  });
  if (!plan.content) return 'queued';
  return sendIssue(deps, active.api, id, plan.orderNo, plan.requestNo, plan.content, plan.staffId, now);
}

/** 把一张「交了」的申请发给通联（事务外）；结果按单号写回，中间被人改过的不写 */
async function sendIssue(
  deps: Deps,
  api: AllinpayInvoiceApi,
  id: number,
  orderNo: string,
  requestNo: string,
  content: IssueContent,
  staffId: number | null,
  now: Date,
  /** 不知道结果时记成什么：第一次交是 submitted；5 分钟查不到原样再交的那一次是 resent（只再交这一次，之后只查） */
  unknownStatus: 'submitted' | 'resent' = 'submitted',
): Promise<'sent' | 'refused' | 'unknown'> {
  const stillOurs = (db: Db) => db`id = ${id} AND status = 'requested' AND issued_via = 'sending' AND provider_order_no = ${orderNo}`;
  try {
    const { applyId } = await withCallLog(
      deps.sql,
      {
        kind: 'einvoice',
        provider: 'allinpay',
        action: 'issue',
        mode: 'live',
        refType: 'invoice_request',
        refId: id,
        staffId,
        request: { requestNo, orderNo, amountCents: content.amountCents, special: content.special, titleType: content.title.type === 'ORGANIZATION' ? 'company' : 'personal' },
      },
      () => api.issue({ orderNo, ...content }),
      (r) => ({ applyId: r.applyId }),
    );
    await deps.sql`
      UPDATE invoice_requests SET provider_ref = ${applyId}, provider_status = 'ISSUE_ACCEPTED', provider_next_check_at = ${new Date(now.getTime() + MIN)}, version = version + 1
      WHERE ${stillOurs(deps.sql)}`;
    return 'sent';
  } catch (error) {
    if (error instanceof InvoiceRefused) {
      // 「没受理」也可能是这个单号上一次其实交到了（重交时撞上了）：先按单号查一次，查到的照通联那边的走，不记失败（记了失败有人重交就是两张）
      const seen = await api.status({ orderNo }).catch(() => null);
      if (seen && seen.status !== 'none') {
        await deps.sql`
          UPDATE invoice_requests SET provider_status = ${seen.status}, provider_next_check_at = ${now}, version = version + 1 WHERE ${stillOurs(deps.sql)}`;
        return 'unknown';
      }
      if (!seen) {
        await deps.sql`UPDATE invoice_requests SET provider_next_check_at = ${new Date(now.getTime() + MIN)} WHERE ${stillOurs(deps.sql)}`;
        return 'unknown';
      }
      await deps.sql`
        UPDATE invoice_requests
        SET issued_via = NULL, provider_status = 'ISSUE_FAILED', provider_error = ${cut(`通联没受理：${error.message}`)}, provider_next_check_at = NULL, version = version + 1
        WHERE ${stillOurs(deps.sql)}`;
      return 'refused';
    }
    // 不知道（超时、断网、5xx、回包对不上）：留在「交了」，每分钟任务按单号去查
    await deps.sql`
      UPDATE invoice_requests SET provider_status = ${unknownStatus}, provider_next_check_at = ${new Date(now.getTime() + CHECK_AFTER_SUBMIT_MS)}, version = version + 1
      WHERE ${stillOurs(deps.sql)}`;
    return 'unknown';
  }
}

/**
 * 前台（或客人扫柚子的码）申请以后：开了「前台自动交」的记「等交」，由每分钟任务交（一分钟以内）。
 * 申请这一步不等通联（通联慢、不通时前台不用干等，客人扫码页也不会卡住）；交不成不影响申请本身（申请已经存好，财务能看到、能再交）
 */
export async function autoSubmitAfterRequest(deps: Deps, id: number, staffId: number | null, ip?: string): Promise<void> {
  const active = await einvoiceActive(deps, deps.sql);
  if (!active?.rules.autoIssue) return;
  try {
    await submitToAllinpay(deps, id, { staffId, ip, defer: true });
  } catch {
    // 申请已经在了：交不成的（来源刚变了、别人刚处理了）留给财务在「开票」里看
  }
}

// ───────────────────────── 冲红（TL35） ─────────────────────────

/** 作废通联开的发票：先在锁里记「冲红中」（原因、经办人），事务外交通联冲红；通联回已冲红才记「已作废」 */
export async function requestAllinpayReverse(deps: Deps, id: number, input: { version: number; reason: string }, actor: Actor, ip?: string, now = new Date()): Promise<SalesInvoice> {
  const api = allinpayInvoiceApi(deps);
  if (!api) throw unprocessable('EINVOICE_OFF', '运行环境没接通联开票，柚子交不了冲红：请到通联好老板 APP 冲红这张');
  const applyId = await deps.sql.begin(async (tx) => {
    const [r] = await tx<{ status: string; version: number; issuedVia: string | null; requestNo: string; providerRef: string | null; reverseRequestedAt: Date | null }[]>`
      SELECT status, version, issued_via, request_no, provider_ref, reverse_requested_at FROM invoice_requests WHERE id = ${id} FOR UPDATE`;
    if (!r) throw notFound('开票申请不存在');
    if (r.version !== input.version) throw conflict('INVOICE_REQUEST_CHANGED', '这张申请刚被别人处理过，请刷新后再看');
    if (r.status !== 'issued' || r.issuedVia !== 'allinpay') throw conflict('INVOICE_REQUEST_DONE', '这张不是通联开出来的已开发票');
    if (r.reverseRequestedAt) throw conflict('INVOICE_REVERSING', '这张已经在冲红了，等通联回话');
    if (!r.providerRef) throw conflict('INVOICE_NO_APPLY_ID', '这张没有通联的申请单号，柚子交不了冲红：请到通联好老板 APP 冲红');
    await tx`
      UPDATE invoice_requests
      SET reverse_reason = ${input.reason}, reverse_requested_by = ${actor.id}, reverse_requested_at = ${now}, provider_status = 'reverse_submitted', provider_error = NULL,
          provider_next_check_at = ${new Date(now.getTime() + CHECK_AFTER_SUBMIT_MS)}, version = version + 1
      WHERE id = ${id}`;
    await auditInvoice(tx, actor.id, id, { op: 'allinpay_reverse', requestNo: r.requestNo, reason: input.reason }, ip);
    return r.providerRef;
  });
  await sendReverse(deps, api, id, applyId, actor.id, now);
  return getSalesInvoice(deps.sql, id);
}

async function sendReverse(deps: Deps, api: AllinpayInvoiceApi, id: number, applyId: string, staffId: number | null, now: Date): Promise<void> {
  const stillOurs = (db: Db) => db`id = ${id} AND status = 'issued' AND reverse_requested_at IS NOT NULL AND provider_ref = ${applyId}`;
  try {
    await withCallLog(deps.sql, { kind: 'einvoice', provider: 'allinpay', action: 'reverse', mode: 'live', refType: 'invoice_request', refId: id, staffId, request: { applyId } }, () =>
      api.reverse(applyId),
    );
    await deps.sql`
      UPDATE invoice_requests SET provider_status = 'REVERSE_ACCEPTED', provider_next_check_at = ${new Date(now.getTime() + MIN)}, version = version + 1 WHERE ${stillOurs(deps.sql)}`;
  } catch (error) {
    if (error instanceof InvoiceRefused) {
      // 没受理也可能是上一次的冲红已经交到了：先查一次
      const seen = await api.status({ applyId }).catch(() => null);
      if (!seen || seen.status === 'REVERSE_ACCEPTED' || seen.status === 'REVERSED') {
        await deps.sql`UPDATE invoice_requests SET provider_next_check_at = ${now} WHERE ${stillOurs(deps.sql)}`;
        return;
      }
      await deps.sql`
        UPDATE invoice_requests
        SET reverse_reason = NULL, reverse_requested_by = NULL, reverse_requested_at = NULL, provider_status = 'REVERSE_FAILED',
            provider_error = ${cut(`通联没受理冲红：${error.message}`)}, provider_next_check_at = NULL, version = version + 1
        WHERE ${stillOurs(deps.sql)}`;
      throw unprocessable('EINVOICE_REVERSE_FAILED', `通联没受理冲红：${error.message}`);
    }
    await deps.sql`UPDATE invoice_requests SET provider_next_check_at = ${new Date(now.getTime() + CHECK_AFTER_SUBMIT_MS)} WHERE ${stillOurs(deps.sql)}`;
  }
}

// ───────────────────────── 每分钟查回：开票申请 ─────────────────────────

interface DueRow {
  id: number;
  sourceType: InvoiceSourceType;
  sourceId: number;
  status: string;
  issuedVia: string | null;
  requestNo: string;
  amountCents: string;
  providerOrderNo: string | null;
  providerRef: string | null;
  providerStatus: string | null;
  fileId: number | null;
  reverseRequestedAt: Date | null;
  handledAt: Date | null;
}

/** 存发票 PDF（存在库里：发票文件小，不走库外存储） */
async function savePdf(deps: Deps, tx: Tx, pdf: Buffer, staffId: number): Promise<number> {
  const prepared = await preparePdfForTx(tx, deps.config, 'sales_invoice', pdf.toString('base64'), { forceDb: true });
  return (await savePreparedPdfTx(tx, prepared, { id: staffId } as Actor)).id;
}

/** 通联说开好了：拿详情（发票号码、金额），下载 PDF，记「已开」 */
async function finishIssued(deps: Deps, api: AllinpayInvoiceApi, r: DueRow, now: Date): Promise<void> {
  const d = await api.detail(r.providerRef ? { applyId: r.providerRef } : { orderNo: r.providerOrderNo! });
  if (d.status !== 'ISSUED' || !d.invoiceNo) {
    await deps.sql`UPDATE invoice_requests SET provider_next_check_at = ${new Date(now.getTime() + MIN)} WHERE id = ${r.id}`;
    return;
  }
  const amount = Number(r.amountCents);
  const mismatch = d.totalCents !== null && d.totalCents !== amount ? `通联开出来的金额 ${yuan(d.totalCents)} 和申请的 ${yuan(amount)} 不一样，请核对` : null;
  const pdf = await api.download(d.applyId).catch(() => null);
  // 开票日：门店时区的自然日（与「登记已开」填的开票日同一口径，不按营业日）
  const today = todayIn(deps.config.timezone);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [cur] = await tx<{ status: string; issuedVia: string | null; providerOrderNo: string | null; handledBy: number | null }[]>`
      SELECT status, issued_via, provider_order_no, handled_by FROM invoice_requests WHERE id = ${r.id} FOR UPDATE`;
    const staffId = cur?.handledBy ?? (await systemStaffId(tx));
    if (!cur || cur.status !== 'requested' || cur.issuedVia !== 'sending' || cur.providerOrderNo !== r.providerOrderNo) {
      await auditInvoice(tx, staffId, r.id, { op: 'provider_late', invoiceNo: d.invoiceNo, providerRef: d.applyId, via: 'allinpay' });
      return;
    }
    await lockSalesInvoiceNo(tx, d.invoiceNo!);
    const fileId = pdf ? await savePdf(deps, tx, pdf, staffId) : null;
    await tx`
      UPDATE invoice_requests
      SET status = 'issued', invoice_no = ${d.invoiceNo}, invoice_date = ${today}, file_id = ${fileId}, issued_via = 'allinpay', provider_ref = ${d.applyId},
          provider_status = 'ISSUED', provider_error = ${mismatch}, provider_next_check_at = ${fileId ? null : new Date(now.getTime() + 10 * MIN)},
          handled_at = ${now}, version = version + 1
      WHERE id = ${r.id}`;
    await auditInvoice(tx, staffId, r.id, { op: 'issue', requestNo: r.requestNo, invoiceNo: d.invoiceNo, via: 'allinpay' });
  });
}

/** 一张「交了」的申请：按单号（受理了的按申请单号）去查 */
async function checkSending(deps: Deps, api: AllinpayInvoiceApi, r: DueRow, now: Date): Promise<void> {
  const orderNo = r.providerOrderNo!;
  const stillOurs = (db: Db) => db`id = ${r.id} AND status = 'requested' AND issued_via = 'sending' AND provider_order_no = ${orderNo}`;
  const elapsed = now.getTime() - (r.handledAt ? new Date(r.handledAt).getTime() : now.getTime());
  if (r.providerStatus === 'queued') {
    const active = await einvoiceActive(deps, deps.sql);
    if (!active) {
      await deps.sql`
        UPDATE invoice_requests SET issued_via = NULL, provider_status = NULL, provider_error = '通联开票关了，这张没交出去', provider_next_check_at = NULL, version = version + 1
        WHERE ${stillOurs(deps.sql)}`;
      return;
    }
    // 结账单的：交之前先把小票上的码查一次，客人已经扫码开好的，这张会被自动驳回（下面锁里看得到），不交第二张
    if (r.sourceType === 'checkout') await settleOpenQr(deps, active.api, Number(r.sourceId), now);
    const p = await deps.sql.begin(async (tx) => {
      const [cur] = await tx<(SubmitRow & { providerOrderNo: string | null; providerStatus: string | null })[]>`
        SELECT ${SUBMIT_COLUMNS(tx)}, provider_order_no, provider_status FROM invoice_requests WHERE id = ${r.id} FOR UPDATE`;
      if (!cur || cur.status !== 'requested' || cur.issuedVia !== 'sending' || cur.providerOrderNo !== orderNo || cur.providerStatus !== 'queued') return null;
      try {
        await assertStillInvoiceable(tx, r.id);
      } catch (e) {
        await tx`
          UPDATE invoice_requests SET issued_via = NULL, provider_status = NULL, provider_error = ${cut(`没交通联：${errText(e)}`)}, provider_next_check_at = NULL, version = version + 1
          WHERE id = ${r.id}`;
        return null;
      }
      const content = contentOf(active.rules, payloadOf(cur));
      await tx`
        UPDATE invoice_requests SET provider_status = 'submitted', provider_request = ${tx.json(content as never)}, provider_next_check_at = ${new Date(now.getTime() + CHECK_AFTER_SUBMIT_MS)}
        WHERE id = ${r.id}`;
      return { requestNo: cur.requestNo, content };
    });
    if (p) await sendIssue(deps, active.api, r.id, orderNo, p.requestNo, p.content, null, now);
    return;
  }
  const s = await api.status(r.providerRef ? { applyId: r.providerRef } : { orderNo });
  if (s.status === 'ISSUED') return finishIssued(deps, api, r, now);
  if (s.status === 'ISSUE_FAILED') {
    await deps.sql`
      UPDATE invoice_requests
      SET issued_via = NULL, provider_status = 'ISSUE_FAILED', provider_error = ${cut(`通联开失败：${s.error || '通联没有说明原因'}`)}, provider_next_check_at = NULL, version = version + 1
      WHERE ${stillOurs(deps.sql)}`;
    return;
  }
  if (s.status === 'ISSUE_ACCEPTED') {
    if (elapsed > DAY) {
      await deps.sql`
        UPDATE invoice_requests
        SET provider_status = 'ISSUE_ACCEPTED', provider_error = '通联受理满一天还没开出来：请到通联好老板 APP 核对；确认没开出来再「改回申请中」', provider_next_check_at = NULL
        WHERE ${stillOurs(deps.sql)}`;
      return;
    }
    await deps.sql`
      UPDATE invoice_requests SET provider_status = 'ISSUE_ACCEPTED', provider_next_check_at = ${new Date(now.getTime() + (elapsed < 10 * MIN ? MIN : 5 * MIN))}
      WHERE ${stillOurs(deps.sql)}`;
    return;
  }
  if (s.status === 'none') {
    if (elapsed >= EINVOICE_GIVE_UP_AFTER_MS) {
      // 放回申请中与保留旧号同一条语句完成。若申请已被别的操作改掉，不会凭空生成补查。
      await deps.sql`
        WITH abandoned AS (
          UPDATE invoice_requests
          SET issued_via = NULL, provider_status = 'none', provider_error = '交了 30 分钟，通联一直查不到这张开票申请：请重新交或手工开', provider_next_check_at = NULL, version = version + 1
          WHERE ${stillOurs(deps.sql)}
          RETURNING id, provider_order_no
        )
        INSERT INTO einvoice_followups (request_id, order_no, abandoned_at, next_check_at)
        SELECT id, provider_order_no, ${now}, ${new Date(now.getTime() + 15 * MIN)} FROM abandoned
        ON CONFLICT (order_no) DO NOTHING`;
      return;
    }
    if (r.providerStatus === 'submitted' && elapsed >= EINVOICE_RESEND_AFTER_MS) {
      // 当时的请求没到通联：按原单号、照当时记下的内容原样再交一次（通联按单号只开一张；设置后来改了也不重算；只再交这一次，之后记 resent 只查不交）
      const active = await einvoiceActive(deps, deps.sql);
      const [cur] = await deps.sql<{ requestNo: string; providerRequest: IssueContent | null }[]>`
        SELECT request_no, provider_request FROM invoice_requests WHERE ${stillOurs(deps.sql)}`;
      if (active && cur?.providerRequest) {
        await deps.sql`UPDATE invoice_requests SET provider_next_check_at = ${new Date(now.getTime() + CHECK_AFTER_SUBMIT_MS)} WHERE ${stillOurs(deps.sql)}`;
        await sendIssue(deps, active.api, r.id, orderNo, cur.requestNo, cur.providerRequest, null, now, 'resent');
        return;
      }
    }
    await deps.sql`UPDATE invoice_requests SET provider_next_check_at = ${new Date(now.getTime() + MIN)} WHERE ${stillOurs(deps.sql)}`;
    return;
  }
  await deps.sql`
    UPDATE invoice_requests SET provider_status = ${s.status}, provider_error = ${cut(`通联回了没想到的状态 ${s.status}`)}, provider_next_check_at = ${new Date(now.getTime() + 10 * MIN)}
    WHERE ${stillOurs(deps.sql)}`;
}

/** 一张「冲红中」的：通联回已冲红记「已作废」，冲红失败撤回「冲红中」 */
async function checkReversing(deps: Deps, api: AllinpayInvoiceApi, r: DueRow, now: Date): Promise<void> {
  const applyId = r.providerRef!;
  const stillOurs = (db: Db) => db`id = ${r.id} AND status = 'issued' AND reverse_requested_at IS NOT NULL AND provider_ref = ${applyId}`;
  const s = await api.status({ applyId });
  const since = now.getTime() - new Date(r.reverseRequestedAt!).getTime();
  if (s.status === 'REVERSED') {
    await deps.sql.begin(async (tx) => {
      const [cur] = await tx<{ requestNo: string; reverseRequestedBy: number }[]>`
        SELECT request_no, reverse_requested_by FROM invoice_requests WHERE ${stillOurs(tx)} FOR UPDATE`;
      if (!cur) return;
      await tx`
        UPDATE invoice_requests
        SET status = 'voided', void_reason = reverse_reason, voided_by = reverse_requested_by, voided_at = ${now}, provider_status = 'REVERSED',
            provider_next_check_at = NULL, version = version + 1
        WHERE id = ${r.id}`;
      await auditInvoice(tx, cur.reverseRequestedBy, r.id, { op: 'void', requestNo: cur.requestNo, wasIssued: true, via: 'allinpay_reversed' });
    });
    return;
  }
  if (s.status === 'REVERSE_FAILED') {
    await deps.sql`
      UPDATE invoice_requests
      SET reverse_reason = NULL, reverse_requested_by = NULL, reverse_requested_at = NULL, provider_status = 'REVERSE_FAILED',
          provider_error = ${cut(`通联冲红失败：${s.error || '通联没有说明原因'}`)}, provider_next_check_at = NULL, version = version + 1
      WHERE ${stillOurs(deps.sql)}`;
    return;
  }
  if (s.status === 'ISSUED' && since >= EINVOICE_GIVE_UP_AFTER_MS) {
    await deps.sql`
      UPDATE invoice_requests
      SET reverse_reason = NULL, reverse_requested_by = NULL, reverse_requested_at = NULL, provider_status = 'ISSUED',
          provider_error = '交了 30 分钟，通联那边还是已开、没有冲红：请重新作废，或到通联好老板 APP 冲红', provider_next_check_at = NULL, version = version + 1
      WHERE ${stillOurs(deps.sql)}`;
    return;
  }
  if (s.status === 'ISSUED' && r.providerStatus === 'reverse_submitted' && since >= REVERSE_RESEND_AFTER_MS) {
    await deps.sql`UPDATE invoice_requests SET provider_next_check_at = ${new Date(now.getTime() + CHECK_AFTER_SUBMIT_MS)} WHERE ${stillOurs(deps.sql)}`;
    await sendReverse(deps, api, r.id, applyId, null, now).catch(() => undefined);
    return;
  }
  await deps.sql`
    UPDATE invoice_requests SET provider_status = ${s.status === 'ISSUED' ? r.providerStatus : s.status}, provider_next_check_at = ${new Date(now.getTime() + (since < 10 * MIN ? MIN : 5 * MIN))}
    WHERE ${stillOurs(deps.sql)}`;
}

/** 已开、PDF 还没下下来的：再下；开出来满一天还下不下来的不再试 */
async function retryDownload(deps: Deps, api: AllinpayInvoiceApi, r: DueRow, now: Date): Promise<void> {
  const stillOurs = (db: Db) => db`id = ${r.id} AND status = 'issued' AND file_id IS NULL AND reverse_requested_at IS NULL`;
  try {
    const pdf = await api.download(r.providerRef!);
    await deps.sql.begin(async (tx) => {
      const [cur] = await tx<{ handledBy: number | null }[]>`SELECT handled_by FROM invoice_requests WHERE ${stillOurs(tx)} FOR UPDATE`;
      if (!cur) return;
      const fileId = await savePdf(deps, tx, pdf, cur.handledBy ?? (await systemStaffId(tx)));
      await tx`UPDATE invoice_requests SET file_id = ${fileId}, provider_next_check_at = NULL, version = version + 1 WHERE id = ${r.id}`;
    });
  } catch (error) {
    const old = r.handledAt && now.getTime() - new Date(r.handledAt).getTime() > DAY;
    await deps.sql`
      UPDATE invoice_requests
      SET provider_error = ${cut(`发票 PDF 没下载下来：${errText(error)}${old ? '（不再自动下，请到通联好老板 APP 下载）' : ''}`)},
          provider_next_check_at = ${old ? null : new Date(now.getTime() + 10 * MIN)}
      WHERE ${stillOurs(deps.sql)}`;
  }
}

async function sweepRequests(deps: Deps, api: AllinpayInvoiceApi, now: Date): Promise<number> {
  const rows = await deps.sql<DueRow[]>`
    SELECT id, source_type, source_id, status, issued_via, request_no, amount_cents::text AS amount_cents, provider_order_no, provider_ref, provider_status, file_id,
           reverse_requested_at, handled_at
    FROM invoice_requests
    WHERE provider_next_check_at <= ${now} AND status IN ('requested', 'issued')
    ORDER BY provider_next_check_at, id LIMIT ${SWEEP_LIMIT}`;
  await eachIsolated(
    rows,
    async (r) => {
      try {
        if (r.status === 'requested' && r.issuedVia === 'sending' && r.providerOrderNo) return await checkSending(deps, api, r, now);
        if (r.status === 'issued' && r.reverseRequestedAt && r.providerRef) return await checkReversing(deps, api, r, now);
        if (r.status === 'issued' && r.fileId === null && r.issuedVia === 'allinpay' && r.providerRef) return await retryDownload(deps, api, r, now);
        // 不用再查的（被人手工处理了）
        await deps.sql`UPDATE invoice_requests SET provider_next_check_at = NULL WHERE id = ${r.id}`;
      } catch (error) {
        // 查不成（通联不通、回包验不过）：往后挪一分钟再查，排到队尾，一直查不成的不占住每轮那 20 张
        await deps.sql`UPDATE invoice_requests SET provider_next_check_at = ${new Date(now.getTime() + MIN)} WHERE id = ${r.id} AND provider_next_check_at IS NOT NULL`;
        throw error;
      }
    },
    (r) => `开票申请 ${r.requestNo}`,
  );
  return rows.length;
}

// ───────────────────────── 小票上的码（印码自助） ─────────────────────────

/** 下次去查一个码：越久查得越少（打出去 1 小时内大约 10 分钟一次，最多一天一次，TL33） */
/** 码在通联那边还没开出发票、也没在开的状态（满 31 天的码查到这几种才不再查） */
const QR_NOTHING_ISSUED = new Set(['scan', 'none', 'ISSUE_FAILED']);

export function qrNextCheck(createdAt: Date, now: Date): Date {
  const age = Math.max(0, now.getTime() - createdAt.getTime());
  return new Date(now.getTime() + Math.min(DAY, Math.max(10 * MIN, Math.round(age / 6))));
}

/**
 * 打结账单之前：印码开着、这张结账单已结清、还没在开票、现在能开的金额大于 0 的，确认有一个这个金额的码（没有就向通联要一个）。
 * 要不到的不打码（记原因）；两台同时打靠部分唯一索引只要一次。
 */
export async function prepareCheckoutQr(deps: Deps, checkoutId: number, now = new Date()): Promise<void> {
  const active = await einvoiceActive(deps, deps.sql);
  if (!active?.rules.printQr) return;
  const [c] = await deps.sql<{ status: string; storeId: number }[]>`SELECT status, store_id FROM checkouts WHERE id = ${checkoutId}`;
  if (!c || c.status !== 'completed') return;
  if (await invoiceUnderway(deps.sql, checkoutId)) return;
  const { invoiceableCents } = await checkoutInvoiceable(deps.sql, checkoutId);
  if (invoiceableCents <= 0) return;
  const [open] = await deps.sql<{ id: number; state: string; createdAt: Date }[]>`
    SELECT id, state, created_at FROM einvoice_qr_codes WHERE checkout_id = ${checkoutId} AND amount_cents = ${invoiceableCents} AND state IN ('creating', 'open')`;
  if (open?.state === 'open') return;
  if (open) {
    // 正在要（别的打印）；要了 1 分钟还没回来的（进程中断）记没要到，下面重新要
    if (now.getTime() - new Date(open.createdAt).getTime() < MIN) return;
    await deps.sql`UPDATE einvoice_qr_codes SET state = 'failed', last_error = '向通联要码没有回音', updated_at = now() WHERE id = ${open.id} AND state = 'creating'`;
  }
  const orderNo = qrOrderNo(now);
  let id: number;
  try {
    // 在事务里写（按店分的表，R09）：门店照结账单的记
    id = await deps.sql.begin(async (tx) => {
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO einvoice_qr_codes (store_id, checkout_id, amount_cents, order_no) VALUES (${c.storeId}, ${checkoutId}, ${invoiceableCents}, ${orderNo}) RETURNING id`;
      return Number(row!.id);
    });
  } catch (error) {
    if (isUniqueViolation(error, 'einvoice_qr_codes_open_uq')) return;
    throw error;
  }
  // 打印在等：要码最多等 5 秒（要不到就不打码，不拖住打印）
  const cfg = deps.config.integrations.allinpayInvoice!;
  const quick = createAllinpayInvoiceApi({ ...cfg, timeoutMs: Math.min(cfg.timeoutMs ?? 15 * SEC, QR_TIMEOUT_MS) });
  try {
    const r = await withCallLog(
      deps.sql,
      { kind: 'einvoice', provider: 'allinpay', action: 'qr', mode: 'live', refType: 'einvoice_qr', refId: id, staffId: null, request: { orderNo, amountCents: invoiceableCents, checkoutId } },
      () => quick.qr({ orderNo, amountCents: invoiceableCents, lines: linesFor(active.rules, 'checkout', invoiceableCents), remark: active.rules.remark }),
      (x) => ({ applyId: x.applyId }),
    );
    await deps.sql`
      UPDATE einvoice_qr_codes SET state = 'open', provider_ref = ${r.applyId}, qr_url = ${r.qrUrl}, provider_status = 'scan', next_check_at = ${qrNextCheck(now, now)}, updated_at = now()
      WHERE id = ${id}`;
  } catch (error) {
    // 没要到（不管通联收没收到）：这个码没打出去，客人扫不到，不用查
    await deps.sql`UPDATE einvoice_qr_codes SET state = 'failed', last_error = ${cut(errText(error))}, updated_at = now() WHERE id = ${id}`;
  }
}

/** 这张结账单已经在开票了（有申请中、已开的申请，或客人已扫码开好）：不再印码（再印就可能开两张） */
async function invoiceUnderway(db: Db, checkoutId: number): Promise<boolean> {
  const rows = await db`
    SELECT 1 FROM invoice_requests WHERE source_type = 'checkout' AND source_id = ${checkoutId} AND status IN ('requested', 'issued')
    UNION ALL
    SELECT 1 FROM einvoice_qr_codes WHERE checkout_id = ${checkoutId} AND state = 'issued'
    LIMIT 1`;
  return rows.length > 0;
}

/**
 * 打印用的通联开票码：通联印码没开时返回 undefined（照旧用柚子自己的码）；开着的先确认有码，再按这张结账单现在能开的金额取那个码
 * （要不到的返回 null，不打码）
 */
export async function allinpayPrintQr(deps: Deps, checkoutId: number): Promise<{ url: string; invoiceableCents: number; provider: 'allinpay' } | null | undefined> {
  const active = await einvoiceActive(deps, deps.sql);
  if (!active?.rules.printQr) return undefined;
  await prepareCheckoutQr(deps, checkoutId);
  if (await invoiceUnderway(deps.sql, checkoutId)) return null;
  const { invoiceableCents } = await checkoutInvoiceable(deps.sql, checkoutId);
  if (invoiceableCents <= 0) return null;
  const [row] = await deps.sql<{ qrUrl: string }[]>`
    SELECT qr_url FROM einvoice_qr_codes WHERE checkout_id = ${checkoutId} AND amount_cents = ${invoiceableCents} AND state = 'open' AND qr_url IS NOT NULL`;
  return row ? { url: row.qrUrl, invoiceableCents, provider: 'allinpay' } : null;
}

interface QrRow {
  id: number;
  storeId: number;
  checkoutId: number;
  orderNo: string;
  applyId: string;
  state: string;
  createdAt: Date;
}

/** 客人扫码开好了：记进开票申请；这张结账单已经有交了的、已开的，标重复（TL32） */
async function attachQr(deps: Deps, qr: QrRow, d: InvoiceDetail, now: Date): Promise<'attached' | 'duplicate' | 'skip'> {
  // 开票日、申请号里的日期：门店时区的自然日（与前台申请同一口径）
  const today = todayIn(deps.config.timezone);
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [c] = await tx<{ checkoutNo: string }[]>`SELECT checkout_no FROM checkouts WHERE id = ${qr.checkoutId} FOR KEY SHARE`;
    const [cur] = await tx<{ state: string; invoiceRequestId: number | null; invoiceNo: string | null; issuedCents: string | null }[]>`
      SELECT state, invoice_request_id, invoice_no, issued_cents::text AS issued_cents FROM einvoice_qr_codes WHERE id = ${qr.id} FOR UPDATE`;
    if (!c || !cur || cur.state !== 'issued' || cur.invoiceRequestId !== null || !cur.invoiceNo || !cur.issuedCents) return 'skip';
    const sys = await systemStaffId(tx);
    let [active] = await tx<{ id: number; requestNo: string; status: string; issuedVia: string | null; providerStatus: string | null }[]>`
      SELECT id, request_no, status, issued_via, provider_status FROM invoice_requests
      WHERE source_type = 'checkout' AND source_id = ${qr.checkoutId} AND status IN ('requested', 'issued') FOR UPDATE`;
    const notSent = active?.status === 'requested' && (active.issuedVia === null || (active.issuedVia === 'sending' && active.providerStatus === 'queued'));
    if (active && notSent) {
      // 前台登记了、还没交到通联的（没交、等交）：客人已经自己开好了，那张驳回
      await tx`
        UPDATE invoice_requests SET status = 'rejected', reject_reason = ${cut(`客人已扫小票上的通联码自己开好了发票（号码 ${cur.invoiceNo}）`)}, handled_by = ${sys}, handled_at = ${now},
               issued_via = NULL, provider_status = NULL, provider_next_check_at = NULL, version = version + 1
        WHERE id = ${active.id}`;
      await auditInvoice(tx, sys, active.id, { op: 'reject', requestNo: active.requestNo, reason: 'allinpay_qr_issued', invoiceNo: cur.invoiceNo });
      active = undefined;
    }
    if (active) {
      await tx`UPDATE einvoice_qr_codes SET duplicate = true, next_check_at = ${new Date(now.getTime() + 30 * MIN)}, updated_at = now() WHERE id = ${qr.id}`;
      return 'duplicate';
    }
    const t = d.title;
    const titleType = t.type === 'ORGANIZATION' ? 'company' : 'personal';
    const taxNo = TAX_NO_PATTERN.test(t.taxNo.toUpperCase()) ? t.taxNo.toUpperCase() : '';
    const email = t.email.length <= 100 && /^[^\s@]+@[^\s@]+$/.test(t.email) ? t.email : '';
    const phone = /^[0-9+\-\s]{6,20}$/.test(t.phone) ? t.phone : '';
    const kind = d.billType === 'VAT_FAPIAO' && titleType === 'company' && taxNo ? 'special' : 'normal';
    const title = (t.name.trim() || '（客人在通联页面填的抬头）').slice(0, 100);
    await lockSalesInvoiceNo(tx, cur.invoiceNo);
    const requestNo = await nextDocNo(tx, 'invoice_request', 'KP', today);
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO invoice_requests (request_no, source_type, source_id, source_no, amount_cents, title_type, title, tax_no, email, phone, invoice_kind, note,
                                    status, invoice_no, invoice_date, issued_via, provider_ref, provider_order_no, provider_status, provider_next_check_at,
                                    client_key, request_hash, requested_by, requested_via, handled_by, handled_at, entity_id)
      VALUES (${requestNo}, 'checkout', ${qr.checkoutId}, ${c.checkoutNo}, ${Number(cur.issuedCents)}, ${titleType}, ${title}, ${taxNo}, ${email}, ${phone}, ${kind}, '',
              'issued', ${cur.invoiceNo}, ${today}, 'allinpay', ${qr.applyId}, ${qr.orderNo}, 'ISSUED', ${now},
              ${randomUUID()}, ${hashRequest({ allinpayQr: qr.orderNo })}, ${sys}, 'allinpay_qr', ${sys}, ${now},
              coalesce((SELECT entity_id FROM stores WHERE id = (SELECT store_id FROM checkouts WHERE id = ${qr.checkoutId})), yuzu_entity()))
      RETURNING id`;
    await tx`UPDATE einvoice_qr_codes SET invoice_request_id = ${row!.id}, duplicate = false, next_check_at = NULL, updated_at = now() WHERE id = ${qr.id}`;
    await auditInvoice(tx, sys, row!.id, { op: 'request', requestNo, source: `结账单 ${c.checkoutNo}`, amountCents: Number(cur.issuedCents), via: 'allinpay_qr', invoiceNo: cur.invoiceNo });
    return 'attached';
  });
}

async function checkQr(deps: Deps, api: AllinpayInvoiceApi, qr: QrRow, now: Date): Promise<void> {
  const s = await api.status({ applyId: qr.applyId });
  if (s.status === 'ISSUED' || s.status === 'REVERSED') {
    const d = await api.detail({ applyId: qr.applyId });
    if ((d.status === 'ISSUED' || d.status === 'REVERSED') && d.invoiceNo && d.totalCents && d.totalCents > 0) {
      if (d.status === 'REVERSED') {
        await deps.sql`
          UPDATE einvoice_qr_codes SET state = 'reversed', provider_status = 'REVERSED', invoice_no = ${d.invoiceNo}, issued_cents = ${d.totalCents}, duplicate = false,
                 next_check_at = NULL, updated_at = now()
          WHERE id = ${qr.id} AND state IN ('open', 'issued') AND invoice_request_id IS NULL`;
        return;
      }
      await deps.sql`
        UPDATE einvoice_qr_codes SET state = 'issued', provider_status = 'ISSUED', invoice_no = ${d.invoiceNo}, issued_cents = ${d.totalCents}, checked_at = now(), updated_at = now()
        WHERE id = ${qr.id} AND state IN ('open', 'issued')`;
      await attachQr(deps, qr, d, now);
      return;
    }
  }
  if (qr.state === 'issued') {
    // 重复开票的还挂着：过一会儿再看（财务冲红了前台那张以后记进来）
    await deps.sql`UPDATE einvoice_qr_codes SET next_check_at = ${new Date(now.getTime() + 30 * MIN)}, checked_at = now() WHERE id = ${qr.id}`;
    return;
  }
  // 满 31 天：先查过这一次、通联那边没开也没在开的才不再查（快到期时客人刚开的、过期那几天门店系统停着的，都在上面记进来）
  if (QR_NOTHING_ISSUED.has(s.status) && now.getTime() - new Date(qr.createdAt).getTime() > EINVOICE_QR_EXPIRE_MS) {
    await deps.sql`
      UPDATE einvoice_qr_codes SET state = 'expired', provider_status = ${s.status}, next_check_at = NULL, checked_at = now(), updated_at = now()
      WHERE id = ${qr.id} AND state = 'open'`;
    return;
  }
  const next = s.status === 'ISSUE_ACCEPTED' ? new Date(now.getTime() + MIN) : qrNextCheck(new Date(qr.createdAt), now);
  await deps.sql`
    UPDATE einvoice_qr_codes SET provider_status = ${s.status}, last_error = ${s.status === 'ISSUE_FAILED' && s.error ? cut(s.error) : null}, next_check_at = ${next},
           checked_at = now(), updated_at = now()
    WHERE id = ${qr.id} AND state = 'open'`;
}

/** 交一张结账单的申请之前：这张结账单小票上还开着的码先查一次（查不成的不拦，照常交） */
async function settleOpenQr(deps: Deps, api: AllinpayInvoiceApi, checkoutId: number, now: Date): Promise<void> {
  const rows = await deps.sql<QrRow[]>`
    SELECT id, store_id, checkout_id, order_no, provider_ref AS apply_id, state, created_at FROM einvoice_qr_codes
    WHERE checkout_id = ${checkoutId} AND state IN ('open', 'issued') AND provider_ref IS NOT NULL ORDER BY id`;
  for (const r of rows) {
    const qr = { ...r, id: Number(r.id), storeId: Number(r.storeId), checkoutId: Number(r.checkoutId) };
    await runInStore(qr.storeId, () => checkQr(deps, api, qr, now)).catch(() => undefined);
  }
}

async function sweepQr(deps: Deps, api: AllinpayInvoiceApi, now: Date): Promise<number> {
  const rows = await deps.sql<QrRow[]>`
    SELECT id, store_id, checkout_id, order_no, provider_ref AS apply_id, state, created_at FROM einvoice_qr_codes
    WHERE next_check_at <= ${now} AND state IN ('open', 'issued') AND provider_ref IS NOT NULL
    ORDER BY next_check_at, id LIMIT ${SWEEP_LIMIT}`;
  await eachIsolated(
    rows.map((r) => ({ ...r, id: Number(r.id), storeId: Number(r.storeId), checkoutId: Number(r.checkoutId) })),
    async (qr) => {
      try {
        await runInStore(qr.storeId, () => checkQr(deps, api, qr, now));
      } catch (error) {
        await deps.sql`UPDATE einvoice_qr_codes SET next_check_at = ${new Date(now.getTime() + 10 * MIN)} WHERE id = ${qr.id} AND next_check_at IS NOT NULL`;
        throw error;
      }
    },
    (qr) => `通联开票码 ${qr.orderNo}`,
  );
  return rows.length;
}

/** 每分钟：查交了的、冲红中的、PDF 没下的申请，再查小票上的码（运行环境没接通联开票的什么都不做） */
export async function sweepEinvoice(deps: Deps, now = new Date()): Promise<number> {
  const api = allinpayInvoiceApi(deps);
  if (!api) return 0;
  let n = 0;
  const errors: unknown[] = [];
  for (const step of [sweepRequests, sweepQr, sweepOldOrders]) {
    try {
      n += await step(deps, api, now);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw errors[0];
  return n;
}

// ───────────────────────── 设置页、接口 ─────────────────────────

/** 旧号只查不交，不修改原申请。先用一条短语句领取，事务外查通联。失败留下 15 分钟退避，旧回包不能覆盖后来一轮。 */
async function sweepOldOrders(deps: Deps, api: AllinpayInvoiceApi, now: Date): Promise<number> {
  const lease = new Date(now.getTime() + 15 * MIN);
  const rows = await deps.sql<{ orderNo: string; abandonedAt: Date; detectedAt: Date | null }[]>`
    WITH due AS (
      SELECT order_no FROM einvoice_followups WHERE next_check_at <= ${now}
      ORDER BY next_check_at, order_no LIMIT 5 FOR UPDATE SKIP LOCKED
    )
    UPDATE einvoice_followups f SET next_check_at = ${lease}
    FROM due WHERE f.order_no = due.order_no RETURNING f.order_no, f.abandoned_at, f.detected_at`;
  await eachIsolated(
    rows,
    async (r) => {
      const { status } = await api.status({ orderNo: r.orderNo });
      const reversed = status === 'REVERSED';
      const issued = ['ISSUED', 'REVERSE_ACCEPTED', 'REVERSE_FAILED'].includes(status);
      const age = now.getTime() - new Date(r.abandonedAt).getTime();
      // 旧号已开票，只有确认冲红才撤下。仍在受理的也不能按「查不到」停止。
      const done = reversed || (!r.detectedAt && (status === 'ISSUE_FAILED' || (status === 'none' && age >= 3 * DAY)));
      const delay = issued || r.detectedAt ? HOUR : age < DAY ? 6 * HOUR : DAY;
      await deps.sql`
        UPDATE einvoice_followups
        SET checked_at = ${now}, next_check_at = ${done ? null : new Date(now.getTime() + delay)},
            detected_at = CASE WHEN ${issued} THEN coalesce(detected_at, ${now}) ELSE detected_at END,
            reversed_at = CASE WHEN ${reversed} THEN ${now} ELSE reversed_at END
        WHERE order_no = ${r.orderNo} AND next_check_at = ${lease}`;
    },
    (r) => `补查旧开票单号 ${r.orderNo}`,
  );
  return rows.length;
}

export async function einvoiceSettingsView(deps: Deps, db: Db): Promise<EinvoiceSettingsView> {
  const rules = await loadEinvoiceRules(db);
  const blockers = einvoiceBlockers(deps, rules);
  const cfg = deps.config.integrations.allinpayInvoice;
  const dup = await db<{ id: number; checkoutId: number; checkoutNo: string; invoiceNo: string; issuedCents: string; activeRequestNo: string | null; createdAt: Date }[]>`
    SELECT q.id, q.checkout_id, c.checkout_no, q.invoice_no, q.issued_cents::text AS issued_cents, q.created_at,
           (SELECT i.request_no FROM invoice_requests i WHERE i.source_type = 'checkout' AND i.source_id = q.checkout_id AND i.status IN ('requested', 'issued') LIMIT 1) AS active_request_no
    FROM einvoice_qr_codes q JOIN checkouts c ON c.id = q.checkout_id
    WHERE q.duplicate ORDER BY q.id DESC LIMIT 100`;
  const duplicates: EinvoiceDuplicate[] = dup.map((r) => ({
    qrId: Number(r.id),
    checkoutId: Number(r.checkoutId),
    checkoutNo: r.checkoutNo,
    invoiceNo: r.invoiceNo,
    issuedCents: Number(r.issuedCents),
    activeRequestNo: r.activeRequestNo,
    createdAt: new Date(r.createdAt).toISOString(),
  }));
  const lateIssues = await db<{ orderNo: string; requestNo: string; detectedAt: Date }[]>`
    SELECT f.order_no, i.request_no, f.detected_at
    FROM einvoice_followups f JOIN invoice_requests i ON i.id = f.request_id
    WHERE f.detected_at IS NOT NULL AND f.reversed_at IS NULL ORDER BY f.detected_at DESC, f.order_no`;
  return {
    rules,
    configured: !!cfg,
    env: cfg?.env ?? null,
    active: blockers.length === 0,
    blockers,
    duplicates,
    lateIssues: lateIssues.map((r) => ({ orderNo: r.orderNo, requestNo: r.requestNo, detectedAt: new Date(r.detectedAt).toISOString() })),
  };
}

export function registerEinvoiceRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  app.get('/api/erp/einvoice/settings', { preHandler: guard('invoice.issue') }, async () => einvoiceSettingsView(deps, sql));
  app.put('/api/erp/einvoice/settings', { preHandler: guard('settings.manage') }, async (req) => {
    await saveRuleSetting(sql, 'einvoice_rules', loadEinvoiceRules, (before) => parse(RulesInput, { ...before, ...(req.body && typeof req.body === 'object' ? req.body : {}) }), ctxOf(req));
    return einvoiceSettingsView(deps, sql);
  });
  // 联调用：问通联这个商户号开通数电发票没有（2.5.2）
  app.post('/api/erp/einvoice/open-status', { preHandler: guard('settings.manage') }, async (req) => {
    const api = allinpayInvoiceApi(deps);
    if (!api) throw unprocessable('EINVOICE_OFF', '运行环境没接通联开票（门店收银那套通联参数配齐，再把 ALLINPAY_EINVOICE 写成 on）');
    try {
      return await withCallLog(
        sql,
        { kind: 'einvoice', provider: 'allinpay', action: 'open_status', mode: 'live', staffId: req.actor.id, request: {} },
        () => api.openStatus(),
        (r) => r,
      );
    } catch (error) {
      throw unprocessable('EINVOICE_CHECK_FAILED', `问通联没问成：${errText(error)}`);
    }
  });
}
