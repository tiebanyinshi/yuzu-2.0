// 通联全电发票（收银宝「电子发票能力服务」2.5 节，API 方式，店主 2026-12-19 TL28；docs/ALLINPAY.md 第 13 节）。
// 照通联文档写：开具（基础产品行业）2.5.10.3、二维码 2.5.4、状态查询 2.5.6.1、详情 2.5.6.2、下载 2.5.7、冲红 2.5.8、开通状态 2.5.2；
// 商品行 3.11、抬头 3.12；签名照收银宝安全规范（与收款同一套：除 sign 以外的非空字段排序拼串，商户 RSA 私钥 SHA1WithRSA，回包用通联公钥验）。
//
// 几条规矩（页面与每分钟任务照着走）：
//   · 用门店收银那一套通联参数（ALLINPAY_*，商户号要先开通数电发票），运行环境再写 ALLINPAY_EINVOICE=on 才接（TL34）；
//     地址只有通联的两个（正式 cus.allinpay.com、测试 syb-test.allinpay.com），跟着 ALLINPAY_ENV 走，环境变量里不能另写。
//   · 开具是异步的：交上去通联只回「已受理」和申请单号（applyid），开好没有要过 1 分钟以上再去查（TL33，不接通知）。
//   · retcode 只是通信标识：FAIL / PARAMERR / SIGNAUTHERR 是通联明确没受理（抛 InvoiceRefused，可以改了重交）；
//     连不上、超时、HTTP 不是 2xx、SYSTEMERR、回包签名不对都当「不知道」（抛普通的错，调用方按单号去查，不当成没交）。
//   · 金额：通联收「元」（两位小数），这里进出都换成分；读金额只认整数或最多两位小数，读歪了的不认。
//   · 下载地址 30 秒有效：拿到就下，只认 https、最多 10 MB、开头是 %PDF 的文件。
//
// 联调时要核对（docs/HANDOFF_ALLINPAY.md）：详情回包里商品、抬头是 JSON 数组 / 对象时通联怎么算签名（这里按紧凑 JSON 串算），
// 下载地址是哪个域名（服务器出网要放行）。

import { randomBytes, type KeyObject } from 'node:crypto';
import { allinpaySign, allinpayVerify, type AllinpayConfig, type AllinpayEnv } from './allinpay.ts';

/** 通联发票接口的地址（到 /tlinvoice 为止）：只有这两个 */
export const ALLINPAY_INVOICE_API_BASE: Record<AllinpayEnv, string> = {
  prod: 'https://cus.allinpay.com/cusapi/tlinvoice',
  test: 'https://syb-test.allinpay.com/vsppcusapi/tlinvoice',
};

/** 打开通联开票的环境变量（TL34）：只认 on */
export const ALLINPAY_EINVOICE_ENV = 'ALLINPAY_EINVOICE';

export interface AllinpayInvoiceConfig {
  env: AllinpayEnv;
  /** 发票接口地址（到 /tlinvoice 为止）。读环境变量时只会是通联的两个地址之一；用例里指到本机的仿通联服务 */
  apiBase: string;
  cusid: string;
  appid: string;
  orgid: string | null;
  privateKey: KeyObject;
  publicKey: KeyObject;
  /** 每次调用等多久（毫秒）；不写 15 秒。用例里调小 */
  timeoutMs?: number;
  /** 下载发票文件的 fetch（只给用例换成本机的）；不写用全局 fetch */
  fetchFile?: typeof fetch;
}

/**
 * 读通联开票的配置：ALLINPAY_EINVOICE 没写返回 null（不接）；写了别的值、门店收银那套通联参数没配的，启动就报错。
 * 参数沿用门店收银的（store 是 loadAllinpayConfig 读出来的那一份），地址按 ALLINPAY_ENV 换成发票接口的。
 */
export function loadAllinpayInvoiceConfig(env: NodeJS.ProcessEnv, store: AllinpayConfig | null): AllinpayInvoiceConfig | null {
  const v = (env[ALLINPAY_EINVOICE_ENV] ?? '').trim();
  if (!v) return null;
  if (v !== 'on') throw new Error(`${ALLINPAY_EINVOICE_ENV} 只能写 on（要接通联开票就写 on，不接就去掉这一行）`);
  if (!store) throw new Error(`写了 ${ALLINPAY_EINVOICE_ENV}=on，但门店收银那套通联参数（ALLINPAY_*）没配：通联开票用的就是那一套`);
  return {
    env: store.env,
    apiBase: ALLINPAY_INVOICE_API_BASE[store.env],
    cusid: store.cusid,
    appid: store.appid,
    orgid: store.orgid,
    privateKey: store.privateKey,
    publicKey: store.publicKey,
  };
}

// ───────────────────────── 金额、商品行、抬头 ─────────────────────────

/** 分 → 元（两位小数的字符串） */
export const yuanText = (cents: number) => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

/** 元（整数或最多两位小数）→ 分；读不出来的返回 null */
export function centsOfYuan(s: string | undefined): number | null {
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec((s ?? '').trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

/** 一行开票内容（3.11）：金额是这一行的价税合计 */
export interface InvoiceLine {
  goodsName: string;
  taxCode: string;
  /** 税率，万分之一（600 = 6%） */
  ratePermyriad: number;
  /** 优惠政策标识（4 = 不征税）；没有不填 */
  policyCode: number | null;
  unit: string;
  amountCents: number;
}

const prodcodeOf = (lines: InvoiceLine[]) =>
  JSON.stringify(
    lines.map((l) => ({
      goodsname: l.goodsName,
      quantity: 100000000,
      taxcode: l.taxCode,
      rate: l.ratePermyriad,
      ...(l.policyCode !== null ? { policycode: l.policyCode } : {}),
      ...(l.unit ? { unit: l.unit } : {}),
      discount: 0,
      samt: l.amountCents / 100,
    })),
  );

/** 发票抬头（3.12） */
export interface InvoiceTitle {
  type: 'INDIVIDUAL' | 'ORGANIZATION';
  name: string;
  taxNo: string;
  email: string;
  phone: string;
}

const titleOf = (t: InvoiceTitle) =>
  JSON.stringify({
    type: t.type,
    name: t.name,
    ...(t.taxNo ? { taxpayer_id: t.taxNo } : {}),
    ...(t.phone ? { phone: t.phone } : {}),
    ...(t.email ? { email: t.email } : {}),
  });

// ───────────────────────── 调用 ─────────────────────────

/** 通联明确没受理（retcode 是 FAIL / PARAMERR / SIGNAUTHERR）：可以改了重交 */
export class InvoiceRefused extends Error {}
/** 回包对不上（签名、商户号、申请单号、金额）：不认这个结果，当「不知道」 */
class Mismatch extends Error {}

const REFUSED_CODES = new Set(['FAIL', 'PARAMERR', 'SIGNAUTHERR']);

/**
 * 回包（JSON）读成字段名 → 字符串：数字保留原样的写法（12.50 不会变成 12.5，签名才对得上）；
 * 数组、对象记成紧凑的 JSON 串（通联怎么算这类字段的签名，联调时核对）。
 */
function fieldsOf(text: string): Record<string, string> {
  let raw: unknown;
  let plain: Record<string, unknown>;
  try {
    // 顶层的数字取原文（ctx.source，Node 22 起有）；数组、对象用普通读法再写回紧凑 JSON
    raw = JSON.parse(text, function (this: unknown, _key: string, value: unknown, ctx?: { source?: string }) {
      return typeof value === 'number' && ctx?.source ? ctx.source : value;
    } as (this: unknown, key: string, value: unknown) => unknown);
    plain = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error('通联的回包不是 JSON');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('通联的回包格式不认识');
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === null || v === undefined) continue;
    out[k.trim()] = typeof v === 'string' ? v : typeof v === 'boolean' || typeof v === 'number' ? String(v) : JSON.stringify(plain[k]);
  }
  return out;
}

/** 发一次发票接口：补商户号、应用 ID、版本、随机串，签名，POST 表单；回包验签。没受理的抛 InvoiceRefused，不知道的抛普通的错 */
async function call(cfg: AllinpayInvoiceConfig, path: string, fields: Record<string, string>): Promise<Record<string, string>> {
  const timeoutMs = cfg.timeoutMs ?? 15_000;
  const params: Record<string, string> = {
    ...(cfg.orgid ? { orgid: cfg.orgid } : {}),
    cusid: cfg.cusid,
    appid: cfg.appid,
    version: '12',
    ...fields,
    randomstr: randomBytes(12).toString('hex'),
    signtype: 'RSA',
  };
  params.sign = allinpaySign(params, cfg.privateKey);
  let res: Response;
  try {
    res = await fetch(`${cfg.apiBase}/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: new URLSearchParams(params).toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const name = e instanceof Error ? e.name : '';
    throw new Error(name === 'TimeoutError' || name === 'AbortError' ? `通联 ${Math.round(timeoutMs / 1000)} 秒没有回应` : '连不上通联（断网或对方不通）');
  }
  if (!res.ok) throw new Error(`通联发票接口返回 HTTP ${res.status}`);
  const r = fieldsOf(await res.text());
  if (r.retcode === 'SUCCESS') {
    if (!allinpayVerify(r, cfg.publicKey)) throw new Mismatch('通联回包的签名不对（不认这个结果）');
    if (r.cusid && r.cusid !== cfg.cusid) throw new Mismatch('通联回包里的商户号不是本店的');
    return r;
  }
  const why = (r.retmsg || r.retcode || '没有说明').slice(0, 160);
  if (REFUSED_CODES.has(r.retcode ?? '')) throw new InvoiceRefused(why);
  throw new Error(`通联没有结果（${(r.retcode ?? '没有返回码').slice(0, 16)}）：${why}`);
}

// ───────────────────────── 接口 ─────────────────────────

/** 通联那边一张发票（申请）的状态：ISSUE_ACCEPTED / ISSUED / REVERSE_ACCEPTED / REVERSED / ISSUE_FAILED / REVERSE_FAILED / none / scan */
export interface InvoiceStatus {
  status: string;
  error: string;
}

export interface InvoiceDetail extends InvoiceStatus {
  applyId: string;
  invoiceNo: string;
  /** 价税合计（分）；读不出来的是 null */
  totalCents: number | null;
  billType: 'COMM_FAPIAO' | 'VAT_FAPIAO' | '';
  title: { type: 'INDIVIDUAL' | 'ORGANIZATION' | ''; name: string; taxNo: string; email: string; phone: string };
}

export interface AllinpayInvoiceApi {
  readonly env: AllinpayEnv;
  /** 商户开通了数电发票没有（2.5.2） */
  openStatus(): Promise<{ opened: boolean; message: string }>;
  /** 交通联开（2.5.10.3 基础产品行业）：回通联的申请单号；开好没有要过 1 分钟再查 */
  issue(r: { orderNo: string; amountCents: number; lines: InvoiceLine[]; title: InvoiceTitle; special: boolean; remark: string }): Promise<{ applyId: string }>;
  /** 要一个开票二维码（2.5.4）：客人微信扫、自己填抬头 */
  qr(r: { orderNo: string; amountCents: number; lines: InvoiceLine[]; remark: string }): Promise<{ applyId: string; qrUrl: string }>;
  /** 查状态（2.5.6.1），按申请单号或本店单号 */
  status(q: { applyId?: string; orderNo?: string }): Promise<InvoiceStatus>;
  /** 查详情（2.5.6.2）：发票号码、金额、抬头 */
  detail(q: { applyId?: string; orderNo?: string }): Promise<InvoiceDetail>;
  /** 下载发票 PDF（2.5.7 拿 30 秒有效的地址，马上下） */
  download(applyId: string): Promise<Buffer>;
  /** 冲红（2.5.8）：通联回「冲红已受理」，冲好没有再查 */
  reverse(applyId: string): Promise<void>;
}

const MAX_PDF_BYTES = 10 * 1024 * 1024;

const queryFields = (q: { applyId?: string; orderNo?: string }): Record<string, string> => {
  if (!q.applyId && !q.orderNo) throw new Error('查通联发票要申请单号或本店单号');
  return { ...(q.applyId ? { applyid: q.applyId } : {}), ...(q.orderNo ? { cusorderid: q.orderNo } : {}) };
};

const statusOf = (r: Record<string, string>): InvoiceStatus => {
  const status = (r.status ?? '').trim();
  if (!/^[A-Za-z_]{1,40}$/.test(status)) throw new Mismatch(`通联回了不认识的发票状态（${status.slice(0, 20) || '空'}）`);
  return { status, error: (r.errmsg ?? '').replace(/^无$/, '').slice(0, 200) };
};

function titleFrom(text: string | undefined): InvoiceDetail['title'] {
  const empty = { type: '' as const, name: '', taxNo: '', email: '', phone: '' };
  if (!text) return empty;
  let t: Record<string, unknown>;
  try {
    t = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return empty;
  }
  if (!t || typeof t !== 'object') return empty;
  const s = (k: string) => (typeof t[k] === 'string' ? (t[k] as string).trim() : '');
  const type = s('type');
  return { type: type === 'INDIVIDUAL' || type === 'ORGANIZATION' ? type : '', name: s('name'), taxNo: s('taxpayer_id'), email: s('email'), phone: s('phone') };
}

export function createAllinpayInvoiceApi(cfg: AllinpayInvoiceConfig): AllinpayInvoiceApi {
  const fetchFile = cfg.fetchFile ?? fetch;
  return {
    env: cfg.env,

    async openStatus() {
      const r = await call(cfg, 'getInvoiceOpenStatus', {});
      return { opened: r.code === '0', message: (r.message || r.retmsg || '').slice(0, 100) };
    },

    async issue({ orderNo, amountCents, lines, title, special, remark }) {
      const r = await call(cfg, 'openInvoiceBasic', {
        version: '11',
        cusorderid: orderNo,
        amt: yuanText(amountCents),
        prodcode: prodcodeOf(lines),
        title: titleOf(title),
        fapiaobilltype: special ? 'VAT_FAPIAO' : 'COMM_FAPIAO',
        ...(remark ? { remark: remark.slice(0, 200) } : {}),
      });
      const applyId = (r.applyid ?? '').trim();
      if (!applyId || applyId.length > 50) throw new Mismatch('通联说受理了，但没有给发票申请单号');
      return { applyId };
    },

    async qr({ orderNo, amountCents, lines, remark }) {
      const r = await call(cfg, 'generateInvoiceQR', {
        cusorderid: orderNo,
        amt: yuanText(amountCents),
        prodcode: prodcodeOf(lines),
        ...(remark ? { remark: remark.slice(0, 100) } : {}),
      });
      const applyId = (r.applyid ?? '').trim();
      const qrUrl = (r.qrurl ?? '').trim();
      if (!applyId || applyId.length > 50) throw new Mismatch('通联给了开票码，但没有发票申请单号');
      if (!/^https:\/\/\S{1,500}$/.test(qrUrl)) throw new Mismatch('通联给的开票链接不是 https 地址');
      return { applyId, qrUrl };
    },

    async status(q) {
      return statusOf(await call(cfg, 'getRecordStatus', queryFields(q)));
    },

    async detail(q) {
      const r = await call(cfg, 'getRecordDetail', queryFields(q));
      const s = statusOf(r);
      const applyId = (r.applyid ?? '').trim();
      if (q.applyId && applyId && applyId !== q.applyId) throw new Mismatch('通联详情里的申请单号不是这一张');
      const billType = r.fapiaobilltype === 'COMM_FAPIAO' || r.fapiaobilltype === 'VAT_FAPIAO' ? r.fapiaobilltype : '';
      return { ...s, applyId: applyId || q.applyId || '', invoiceNo: (r.fapiaono ?? '').trim().slice(0, 50), totalCents: centsOfYuan(r.totalamt), billType, title: titleFrom(r.title) };
    },

    async download(applyId) {
      const r = await call(cfg, 'getInvoiceDownloadUrl', { applyid: applyId, filetype: 'PDF' });
      const url = (r.downloadurl ?? '').trim();
      if (!/^https:\/\/\S+$/.test(url)) throw new Mismatch('通联给的发票下载地址不是 https 地址');
      let res: Response;
      try {
        res = await fetchFile(url, { redirect: 'follow', signal: AbortSignal.timeout(20_000) });
      } catch {
        throw new Error('发票文件没下载下来（下载地址连不上或超时）');
      }
      if (!res.ok) throw new Error(`发票文件没下载下来（HTTP ${res.status}）`);
      if (res.url && !res.url.startsWith('https://')) throw new Error('发票文件的下载地址跳到了不是 https 的地方');
      const declared = Number(res.headers.get('content-length') ?? '0');
      if (declared > MAX_PDF_BYTES) throw new Error('发票文件超过 10 MB，不收');
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_PDF_BYTES) throw new Error('发票文件超过 10 MB，不收');
      if (buf.subarray(0, 4).toString('latin1') !== '%PDF') throw new Error('下载下来的不是 PDF 文件');
      return buf;
    },

    async reverse(applyId) {
      const r = await call(cfg, 'cancleInvoice', { applyid: applyId });
      if ((r.status ?? '') !== 'REVERSE_ACCEPTED') throw new Mismatch(`通联冲红回的状态不认识（${(r.status ?? '空').slice(0, 20)}）`);
    },
  };
}
