// 付款码支付（B 扫 C，docs/INTEGRATIONS_V8021.md 第 2 节）：收银员扫客人的付款码。
// 正式实现：通联收银宝「统一被扫」（docs/ALLINPAY.md，店主 2026-12-19 TL1，`allinpay.ts`）——配了通联的环境变量就用它。
// 微信付款码支付、支付宝当面付各自直连的正式实现没有做（CW22），只配了它们的显示「已配置，等联调」。
// 模拟按付款码的尾号给结果（只在开发、测试实例里用，见 config.ts）：
//   · …0000 余额不足（失败）；
//   · …1111 要客人输密码：第一次查询还在等，第二次查询成功；
//   · …2222 一直在等（之后撤单）；
//   · …3333 退款失败（付款照常成功）；
//   · 其余直接成功。
// 支付方单号：模拟的是 MOCK 加本店单号。

import { createAllinpayTerminal } from './allinpay';
import { createAllinpayMis, mockPosTerminal, type PosTerminalAdapter } from './allinpay-mis';
import { modeOf, type IntegrationsConfig } from './config';

export type PayProvider = 'wechat' | 'alipay';
export interface PayResult {
  status: 'paid' | 'paying' | 'failed' | 'closed' | 'unknown';
  providerTradeNo?: string;
  paidAt?: Date;
  error?: string;
  /**
   * 这一笔明确没收，但原因是通道本身不对（支付方没受理：签名、参数、终端没报备、单号重复）：
   * 对外调用记成失败，手工登记微信 / 支付宝按通道故障放开（CX74）。客人余额不足、付款码过期这类不算
   */
  fault?: boolean;
  /** 记进对外调用记录的补充（交易类型、渠道单号……），不含付款码、密钥 */
  info?: Record<string, string>;
}
export interface RefundResult {
  /** pending：支付方受理了、还没退完，或者现在还不能发（等下一分钟的任务再问） */
  status: 'done' | 'failed' | 'pending';
  providerRefundNo?: string;
  error?: string;
  info?: Record<string, string>;
}
export interface PayTerminal {
  mode: 'mock' | 'live';
  /** 走的哪家（正式的才有，记在对外调用记录里） */
  channel?: string;
  /** 同一笔支付中的，最少隔多久才再去支付方查一次（页面每 3 秒问一次，不到间隔的只读本店的记录） */
  minQueryIntervalMs?: number;
  /** 下单后至少多久才能撤单（通联 5 分钟）；每分钟的任务照「超过 5 分钟」与它之间长的那个 */
  closeAfterMs?: number;
  pay(a: { provider: PayProvider; outTradeNo: string; amountCents: number; authCode: string; subject: string }): Promise<PayResult>;
  /** amountCents：本店这一笔的金额，正式实现拿它核对回包 */
  query(a: { provider: PayProvider; outTradeNo: string; amountCents: number }): Promise<PayResult>;
  /** 撤单：成了以后这一笔不会再收到钱。还不能撤、没撤成的 closed=false，error 写给收银员看 */
  close(a: { provider: PayProvider; outTradeNo: string; amountCents: number; createdAt: Date }): Promise<{ closed: boolean; error?: string }>;
  /** 这笔退款现在还要等多久才能发给支付方（0 = 现在就能发）；不写就是随时能发 */
  refundWaitMs?(a: { paidAt: Date; full: boolean }): number;
  /**
   * 原路退回。同一条退款每次都用同一个 outRefundNo 调（支付方按它只退一次）。
   * full：这一条把整笔都退掉、这笔交易上也没有别的退款。没有回应的抛错（调用方留在「退款中」）
   */
  refund(a: {
    provider: PayProvider;
    outTradeNo: string;
    providerTradeNo?: string | null;
    outRefundNo: string;
    amountCents: number;
    totalCents: number;
    reason: string;
    paidAt?: Date | null;
    full?: boolean;
  }): Promise<RefundResult>;
}

interface MockState {
  tail: string;
  queries: number;
  closed: boolean;
}
const mockState = new Map<string, MockState>();

export const mockPayTerminal: PayTerminal = {
  mode: 'mock',
  async pay({ outTradeNo, authCode }) {
    const tail = authCode.slice(-4);
    mockState.set(outTradeNo, { tail, queries: 0, closed: false });
    if (tail === '0000') return { status: 'failed', error: '余额不足（模拟）' };
    if (tail === '1111' || tail === '2222') return { status: 'paying' };
    return { status: 'paid', providerTradeNo: `MOCK${outTradeNo}`, paidAt: new Date() };
  },
  async query({ outTradeNo }) {
    const s = mockState.get(outTradeNo);
    // 进程重启过（模拟的状态只在内存里）：按查不到处理
    if (!s) return { status: 'unknown', error: '支付方查不到这笔（模拟的状态已经没了）' };
    if (s.closed) return { status: 'closed' };
    s.queries += 1;
    if (s.tail === '0000') return { status: 'failed', error: '余额不足（模拟）' };
    if (s.tail === '2222') return { status: 'paying' };
    if (s.tail === '1111' && s.queries < 2) return { status: 'paying' };
    return { status: 'paid', providerTradeNo: `MOCK${outTradeNo}`, paidAt: new Date() };
  },
  async close({ outTradeNo }) {
    const s = mockState.get(outTradeNo);
    if (s) s.closed = true;
    return { closed: true };
  },
  async refund({ outTradeNo, outRefundNo }) {
    const s = mockState.get(outTradeNo);
    if (s?.tail === '3333') return { status: 'failed', error: '退款失败（模拟）' };
    return { status: 'done', providerRefundNo: `MOCKR${outRefundNo}` };
  },
};

/** 正式实现按配置只建一次（密钥对象、超时都在里面）；配置对象换了（用例）就重建 */
const liveTerminals = new WeakMap<object, PayTerminal>();

/** 现在能用的付款码支付：模拟的，或配好了通联的；没配置、只配了还没接的（微信、支付宝各自直连）都是空 */
export function payTerminalAdapter(cfg: IntegrationsConfig): PayTerminal | null {
  const mode = modeOf(cfg, 'pay_terminal');
  if (mode === 'mock') return mockPayTerminal;
  if (mode !== 'live' || !cfg.allinpay) return null;
  let a = liveTerminals.get(cfg.allinpay);
  if (!a) {
    a = createAllinpayTerminal(cfg.allinpay);
    liveTerminals.set(cfg.allinpay, a);
  }
  return a;
}

const livePos = new WeakMap<object, PosTerminalAdapter>();

/** 现在能用的推单到 POS（通联云MIS，docs/ALLINPAY.md 第 7 节）：模拟的，或配好了云MIS 的；没配是空 */
export function posTerminalAdapter(cfg: IntegrationsConfig): PosTerminalAdapter | null {
  if (cfg.mock) return mockPosTerminal;
  if (!cfg.allinpayMis) return null;
  let a = livePos.get(cfg.allinpayMis);
  if (!a) {
    a = createAllinpayMis(cfg.allinpayMis);
    livePos.set(cfg.allinpayMis, a);
  }
  return a;
}
