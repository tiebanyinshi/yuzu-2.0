// 通联云MIS · 推单到 POS 刷卡（docs/ALLINPAY.md 第 7 节，店主 2026-12-19「刷卡用POS」TL2）。
// 照通联《云MIS 交易接口规范 v1.1》写：接口环境 1、订单支付银行卡收款 100100003、订单支付结果查询 600000002、通讯握手 CFFFFFFFF、
// 返回码 4、报文签名附录 1。
//
//   · POS 开着云MIS 应用、和通联云保持长连接；门店系统 POST 一个 JSON 给通联云，通联云转给款台号对应的那台 POS，
//     客人刷完卡结果原路回来——同一次调用要等到刷完才回包，文档要求调用方等 90 秒。
//   · 签名：SIGN_DATA = MD5(APP_ID + BUSINESS_ID + CUST_DATA + 激活码)；回包 MD5(APP_ID + BUSINESS_ID + RSP_DATA + 激活码)。
//     激活码（文档叫 licence）是 POS 入网时在云MIS 管理平台生成的，按台分，只从运行环境指的文件里读，不进库、不进日志。
//   · RSP_CODE 是云MIS 服务的返回码（Y0000 调用成功），刷没刷成看 RSP_DATA 里的 REJCODE（00 成功）。
//   · 只有生产环境（真钱）：只许正式服、试用实例配（TL8 的同一个规矩）。
//   · 没有撤单接口：推出去没结果的，要么查回有了结果，要么值班经理在 POS 上核实没刷成以后点「确认没收」（模块里做）。
//
// 不确定的一律当「不知道」（抛错或 unknown）：超时、断网、处理中、系统故障、回包签名不对、单号或金额对不上——这一笔停在「支付中」等查回。

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { InstanceKind } from '@shared/instance';

/** 通联云MIS 的交易接口（只有生产环境） */
export const ALLINPAY_MIS_URL = 'https://cloudmiscash.allinpay.com/cloudMis-transaction/api/v2/process';

/** 都配了才算配置好的那几样（config.ts 的 LIVE_ENV 用同一份） */
export const ALLINPAY_MIS_ENV = ['ALLINPAY_MIS_APP_ID', 'ALLINPAY_MIS_STORE_ID', 'ALLINPAY_MIS_TERMINALS_FILE'] as const;

/** 调用方等多久：文档说 90 秒，留 5 秒余量 */
export const ALLINPAY_MIS_PAY_TIMEOUT_MS = 95_000;
const QUERY_TIMEOUT_MS = 20_000;
const HANDSHAKE_TIMEOUT_MS = 8_000;

export interface MisTerminal {
  /** 款台号（云MIS 管理平台登记的，一台 POS 一个） */
  cashId: string;
  /** 店里怎么叫这台 POS（收银台上显示） */
  name: string;
  /** 激活码：签名用的密钥 */
  license: string;
}

export interface MisConfig {
  /** 接口地址：读环境变量时只会是通联的生产地址；用例里指到本机的仿云MIS */
  url: string;
  appId: string;
  /** 分店号 */
  storeId: string;
  terminals: MisTerminal[];
  timeouts?: Partial<Record<'pay' | 'query' | 'handshake', number>>;
  /** 现在几点（毫秒）；只给用例换钟 */
  now?: () => number;
}

export interface PosResult {
  status: 'paid' | 'failed' | 'paying' | 'unknown';
  /** 系统参考号（和原来手输的「交易参考号」是同一个号） */
  providerTradeNo?: string;
  paidAt?: Date;
  /** POS 回来的凭证信息：卡号后四位、凭证号、批次号、终端号、云MIS 流水号、发卡行（不存完整卡号） */
  detail?: Record<string, string>;
  error?: string;
  /** 请求没到 POS（POS 没连上、参数或签名不对）：明确没收，算通道故障 */
  fault?: boolean;
  info?: Record<string, string>;
}

export interface PosTerminalAdapter {
  mode: 'mock' | 'live';
  channel: string;
  /** 能推的 POS（不带激活码） */
  terminals: { cashId: string; name: string }[];
  /** 推单：等 POS 刷完才回（最长约 90 秒） */
  pay(a: { cashId: string; orderNo: string; amountCents: number }): Promise<PosResult>;
  /** 按本店单号查这一笔（查回来不是成功的一律当不知道：文档没给返回码表，分不出「没刷成」和「没有这笔」） */
  query(a: { cashId: string; orderNo: string; amountCents: number; createdAt: Date }): Promise<PosResult>;
  /** 这台 POS 在不在线 */
  handshake(cashId: string): Promise<boolean>;
}

// ───────────────────────── 读配置 ─────────────────────────

/**
 * 读云MIS 的环境变量。一样都没配返回 null（没接 POS 推单）；只配了一部分、写错的启动就报错。
 * 款台号、名称、激活码放在 ALLINPAY_MIS_TERMINALS_FILE 指的一个 JSON 文件里：[{ "cashId": "…", "name": "前台 POS", "license": "…" }]。
 */
export function loadAllinpayMisConfig(env: NodeJS.ProcessEnv, instance: InstanceKind): MisConfig | null {
  const get = (name: string) => (env[name] ?? '').trim();
  const missing = ALLINPAY_MIS_ENV.filter((name) => !get(name));
  if (missing.length === ALLINPAY_MIS_ENV.length) return null;
  if (missing.length) throw new Error(`通联云MIS（POS 刷卡）的环境变量没配齐，还缺 ${missing.join('、')}（要么配齐，要么全部去掉）`);
  if (instance !== 'prod' && instance !== 'trial') {
    throw new Error(`通联云MIS 只有生产环境（真钱），只能配在正式服或试用实例；现在的实例是 ${instance}（没设 YUZU_INSTANCE 的先设好）`);
  }
  const appId = get('ALLINPAY_MIS_APP_ID');
  if (!/^[0-9A-Za-z_-]{1,64}$/.test(appId)) throw new Error('ALLINPAY_MIS_APP_ID（云MIS 的应用 ID）最多 64 位字母数字');
  const storeId = get('ALLINPAY_MIS_STORE_ID');
  if (!/^[0-9A-Za-z_-]{1,32}$/.test(storeId)) throw new Error('ALLINPAY_MIS_STORE_ID（云MIS 的分店号）最多 32 位字母数字');
  const path = get('ALLINPAY_MIS_TERMINALS_FILE');
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    // 不带文件内容：里面有激活码
    throw new Error(`ALLINPAY_MIS_TERMINALS_FILE 指的文件读不到或不是 JSON（${path}）`);
  }
  return { url: ALLINPAY_MIS_URL, appId, storeId, terminals: parseTerminals(raw) };
}

function parseTerminals(raw: unknown): MisTerminal[] {
  const bad = (why: string) => new Error(`ALLINPAY_MIS_TERMINALS_FILE 的内容不对：${why}（写成 [{"cashId":"款台号","name":"前台 POS","license":"激活码"}]）`);
  if (!Array.isArray(raw) || raw.length === 0) throw bad('要是一个列表，至少一台 POS');
  if (raw.length > 20) throw bad('最多 20 台 POS');
  const out: MisTerminal[] = [];
  for (const [i, t] of raw.entries()) {
    const o = (t ?? {}) as Record<string, unknown>;
    const cashId = typeof o.cashId === 'string' ? o.cashId.trim() : '';
    const name = typeof o.name === 'string' ? o.name.trim() : '';
    const license = typeof o.license === 'string' ? o.license.trim() : '';
    if (!/^[0-9A-Za-z_-]{1,32}$/.test(cashId)) throw bad(`第 ${i + 1} 台的款台号（cashId）要是 1–32 位字母数字`);
    if (!name || name.length > 20) throw bad(`第 ${i + 1} 台的名称（name）要写，最多 20 个字`);
    if (!license || license.length > 200) throw bad(`第 ${i + 1} 台的激活码（license）要写`);
    if (out.some((x) => x.cashId === cashId)) throw bad(`款台号 ${cashId} 写了两次`);
    out.push({ cashId, name, license });
  }
  return out;
}

// ───────────────────────── 签名 ─────────────────────────

/** 附录 1：MD5(APP_ID + BUSINESS_ID + 数据 + 激活码)，小写十六进制（回包是大写的，比的时候不分大小写） */
export function misSign(appId: string, businessId: string, data: string, license: string): string {
  return createHash('md5').update(`${appId}${businessId}${data}${license}`, 'utf8').digest('hex');
}

// ───────────────────────── 回包怎么认 ─────────────────────────

class Mismatch extends Error {}

/** 请求没到 POS 的几种（终端没连上、参数、签名、商户信息不对）：明确没刷，算通道故障 */
const NOT_SENT = new Set(['E0001', 'E0003', 'E0004', 'E0005', 'E0008', 'E0009', 'E0010', 'E0011', 'E0013', 'E0015', 'E0017', 'E0021', 'E0029']);
/** POS 回了不成功、但不能断定没扣钱的交易返回码（银联「交易超时」「系统故障」这类）：当不知道，等查回、等人核实 */
const REJ_UNSURE = new Set(['98', '96', 'A0', 'N1', 'E0002']);

/** 12 位、单位分、左补零 */
const amount12 = (cents: number) => String(cents).padStart(12, '0');
const digits = (s: string | undefined) => (s ?? '').replace(/\D/g, '');

/** POS 回来的 DATE（MMDD）+ TIME（HHmmss）是北京时间，没有年份：取离现在最近、不晚于现在一天的那一年 */
export function misTime(date: string | undefined, time: string | undefined, now: number): Date | undefined {
  const d = /^(\d{2})(\d{2})$/.exec(date ?? '');
  const t = /^(\d{2})(\d{2})(\d{2})$/.exec(time ?? '');
  if (!d || !t) return undefined;
  const year = new Date(now + 8 * 3_600_000).getUTCFullYear();
  for (const y of [year, year - 1]) {
    const ms = Date.UTC(y, Number(d[1]) - 1, Number(d[2]), Number(t[1]) - 8, Number(t[2]), Number(t[3]));
    if (!Number.isNaN(ms) && ms <= now + 86_400_000) return new Date(ms);
  }
  return undefined;
}

/** POS 的北京时间日期 MMDD（查询要带原交易日期） */
const shanghaiMmdd = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(5, 10).replace('-', '');

function detailOf(d: Record<string, string>): Record<string, string> {
  const pick: Record<string, string | undefined> = {
    cardTail: digits(d.CARDNO).slice(-4) || undefined,
    traceNo: d.TRACE_NO,
    batchNo: d.BATCH_NO,
    terId: d.TER_ID,
    ssn: d.ClOUD_MIS_TRX_SSN,
    ticketNo: d.TRANS_TICKET_NO,
    issuer: d.ISS_NAME?.trim(),
    cardKind: d.CARD_TYPE_IDENTY === '1' ? 'credit' : d.CARD_TYPE_IDENTY === '0' ? 'debit' : undefined,
  };
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(pick)) if (v) out[k] = v.slice(0, 64);
  return out;
}

interface MisReply {
  rspCode: string;
  rspDesc: string;
  data: Record<string, string> | null;
}

/** 回包读成字段；Y0000 的必须验签（APP_ID 是本店的、签名对得上），对不上抛 Mismatch */
function readReply(text: string, cfg: MisConfig, license: string): MisReply {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error('云MIS 的回包不是 JSON');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('云MIS 的回包格式不认识');
  const str = (k: string) => (typeof raw[k] === 'string' ? (raw[k] as string) : '');
  const rspCode = str('RSP_CODE');
  const rspData = str('RSP_DATA');
  if (rspCode === 'Y0000') {
    if (str('APP_ID') !== cfg.appId) throw new Mismatch('云MIS 回包里的应用 ID 不是本店的');
    const sign = str('SIGN_DATA').toLowerCase();
    if (!sign || sign !== misSign(str('APP_ID'), str('BUSINESS_ID'), rspData, license)) throw new Mismatch('云MIS 回包的签名不对（不认这个结果）');
  }
  let data: Record<string, string> | null = null;
  if (rspData) {
    try {
      const d = JSON.parse(rspData) as Record<string, unknown>;
      data = {};
      for (const [k, v] of Object.entries(d ?? {})) if (typeof v === 'string' || typeof v === 'number') data[k] = String(v);
    } catch {
      if (rspCode === 'Y0000') throw new Error('云MIS 回包里的交易数据不是 JSON');
    }
  }
  return { rspCode, rspDesc: (str('RSP_DESC') || str('RSP_MSG')).trim().slice(0, 120), data };
}

/** 推单、查单的回包 → 结果 */
function resultOf(r: MisReply, e: { orderNo: string; amountCents: number }, source: 'pay' | 'query', now: number): PosResult {
  const info: Record<string, string> = { rspCode: r.rspCode, ...(r.data?.REJCODE ? { rejCode: r.data.REJCODE } : {}) };
  if (r.rspCode !== 'Y0000') {
    if (source === 'pay' && NOT_SENT.has(r.rspCode)) {
      const why = r.rspCode === 'E0001' || r.rspCode === 'E0029' ? 'POS 没连上（开机、联网、云MIS 应用开着再推）' : `通联云MIS 没有受理（${r.rspCode}）`;
      return { status: 'failed', fault: true, error: `${why}：${r.rspDesc || '没有说明'}`.slice(0, 160), info };
    }
    // 处理中（E0002）、处理超时、系统故障、查询失败：都不能断定
    throw new Error(`云MIS 没有结果（${r.rspCode || '没有返回码'}）：${r.rspDesc || '没有说明'}`);
  }
  const d = r.data;
  if (!d) throw new Error('云MIS 说调用成功，但没有交易数据');
  const rej = d.REJCODE ?? '';
  if (rej === '00') {
    if (d.ORDER_NO && d.ORDER_NO !== e.orderNo) throw new Mismatch(`POS 回来的订单号（${d.ORDER_NO.slice(0, 40)}）不是这一笔（${e.orderNo}）`);
    const amt = digits(d.AMOUNT);
    if (!amt || Number(amt) !== e.amountCents) throw new Mismatch(`POS 回来的金额（${amt || '没有'} 分）和这一笔（${e.amountCents} 分）不一样`);
    const ref = (d.REF_NO || d.TRANS_TICKET_NO || d.ClOUD_MIS_TRX_SSN || '').trim();
    if (!ref) throw new Mismatch('POS 说刷成了，但没有参考号');
    // 实扣金额和订单金额不一样的（银行优惠）记进凭证；入账照订单金额
    const paid = digits(d.ACTUALLY_AMOUNT);
    const actual: Record<string, string> = paid && Number(paid) !== e.amountCents ? { actualCents: String(Number(paid)) } : {};
    return { status: 'paid', providerTradeNo: ref.slice(0, 64), paidAt: misTime(d.DATE, d.TIME, now) ?? new Date(now), detail: { ...detailOf(d), ...actual }, info: { ...info, ...actual } };
  }
  if (REJ_UNSURE.has(rej)) throw new Error(`POS 没有确定的结果（${rej || '没有返回码'}）：${(d.REJCODE_CN ?? '').trim().slice(0, 80)}`);
  // 查回来不是成功的：分不出「没刷成」和「还在刷、没有这笔」，回「不知道」（不改这一笔的状态）；和扫码查到「没有这笔」一样，调用本身算回了话
  if (source === 'query') return { status: 'unknown', error: `POS 查不到刷成的这一笔（${rej || '没有返回码'}）：${(d.REJCODE_CN ?? '').trim().slice(0, 80)}`, info };
  return { status: 'failed', error: `POS 上没刷成：${(d.REJCODE_CN ?? '').trim() || `返回码 ${rej}`}`.slice(0, 160), info };
}

// ───────────────────────── 适配器 ─────────────────────────

export function createAllinpayMis(cfg: MisConfig): PosTerminalAdapter {
  const t = { pay: ALLINPAY_MIS_PAY_TIMEOUT_MS, query: QUERY_TIMEOUT_MS, handshake: HANDSHAKE_TIMEOUT_MS, ...cfg.timeouts };
  const clock = () => cfg.now?.() ?? Date.now();
  const terminal = (cashId: string) => {
    const x = cfg.terminals.find((y) => y.cashId === cashId);
    if (!x) throw new Error(`没有款台号 ${cashId} 这台 POS（看 ALLINPAY_MIS_TERMINALS_FILE）`);
    return x;
  };
  const call = async (cashId: string, businessId: string, cust: Record<string, string> | null, timeoutMs: number): Promise<MisReply> => {
    const term = terminal(cashId);
    const CUST_DATA = cust ? JSON.stringify(cust) : '';
    const body = {
      BUSINESS_ID: businessId,
      CUST_DATA,
      CASH_ID: term.cashId,
      STORE_ID: cfg.storeId,
      APP_ID: cfg.appId,
      SIGN_DATA: misSign(cfg.appId, businessId, CUST_DATA, term.license),
      APP_PACKAGE_NM: '',
      APP_CLASS_NM: '',
    };
    let res: Response;
    try {
      res = await fetch(cfg.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json;charset=UTF-8' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const name = e instanceof Error ? e.name : '';
      throw new Error(name === 'TimeoutError' || name === 'AbortError' ? `云MIS ${Math.round(timeoutMs / 1000)} 秒没有回应` : '连不上通联云MIS（断网或对方不通）');
    }
    if (!res.ok) throw new Error(`云MIS 返回 HTTP ${res.status}`);
    return readReply(await res.text(), cfg, term.license);
  };

  return {
    mode: 'live',
    channel: 'allinpay_mis',
    terminals: cfg.terminals.map(({ cashId, name }) => ({ cashId, name })),

    async pay({ cashId, orderNo, amountCents }) {
      const cust = { BUSINESS_ID: '100100003', AMOUNT: amount12(amountCents), ORDER_NO: orderNo };
      return resultOf(await call(cashId, '100100003', cust, t.pay), { orderNo, amountCents }, 'pay', clock());
    },

    async query({ cashId, orderNo, amountCents, createdAt }) {
      const cust = { BUSINESS_ID: '600000002', AMOUNT: amount12(amountCents), ORDER_NO: orderNo, ORIG_DATE: shanghaiMmdd(createdAt.getTime()) };
      return resultOf(await call(cashId, '600000002', cust, t.query), { orderNo, amountCents }, 'query', clock());
    },

    async handshake(cashId) {
      try {
        return (await call(cashId, 'CFFFFFFFF', null, t.handshake)).rspCode === 'Y0000';
      } catch {
        return false;
      }
    },
  };
}

// ───────────────────────── 模拟 ─────────────────────────

/**
 * 模拟 POS（INTEGRATIONS_MOCK=true，只在开发、演示）：一台「模拟 POS」，按金额的分位给结果——
 * 尾数 44 分刷卡被拒，尾数 55 分一直没结果（查也查不到，要「确认没收」），其余 1 秒后刷成。
 */
export const mockPosTerminal: PosTerminalAdapter = {
  mode: 'mock',
  channel: 'mock',
  terminals: [{ cashId: 'MOCK01', name: '模拟 POS' }],
  async pay({ orderNo, amountCents }) {
    await new Promise((r) => setTimeout(r, 1_000));
    if (amountCents % 100 === 44) return { status: 'failed', error: 'POS 上没刷成：模拟的「卡被拒」' };
    if (amountCents % 100 === 55) return { status: 'unknown' };
    return { status: 'paid', providerTradeNo: `MOCK${orderNo.slice(-10)}`, paidAt: new Date(), detail: { cardTail: '0000', traceNo: '000001' } };
  },
  async query({ orderNo, amountCents }) {
    if (amountCents % 100 === 55) return { status: 'unknown' };
    if (amountCents % 100 === 44) return { status: 'unknown' };
    return { status: 'paid', providerTradeNo: `MOCK${orderNo.slice(-10)}`, paidAt: new Date(), detail: { cardTail: '0000', traceNo: '000001' } };
  },
  async handshake() {
    return true;
  },
};
