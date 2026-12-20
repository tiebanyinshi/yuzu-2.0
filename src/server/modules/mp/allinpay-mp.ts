// 小程序线经通联「统一支付」收款（W06 微信小程序支付；docs/MP_RECHARGE.md 第 10 节，docs/ALLINPAY.md 第 8 节）。
// 与微信支付直连同一个形状（WxPayClient），充值单与原路退回的流程照旧，只是换了收款通道；参数是小程序自己那一套 MP_ALLINPAY_*（TL20），
// 签名、验签、发请求用主线的 allinpayCaller（只读引用，不另写一套）：
//   · 下单 /unitorder/pay：paytype=W06、acct=顾客在这个小程序的 openid、sub_appid=小程序 AppID、notify_url 指到网关。
//     回包 trxstatus=0000 只是「下单成功」，不是到账；payinfo（JSON）原样交给 wx.requestPayment——通联签好的，门店系统重签不了，
//     所以由调用方存在「下单」那一条记录里，「继续支付」拿出来用；
//   · 查单 /tranx/query：0000 已付、2000 / 2008 / 空 没付、1001 没有这一单、3050 撤销了、别的 3 开头没付成；
//   · 关单 /tranx/close：下单满 5 分钟才能关（通联说间隔太短容易错账）。没到时间抛 CLOSE_TOO_SOON，调用方先在本地关、清理任务晚一点再关；
//   · 退款：到账满 5 分钟以后发；当天、整笔、普通微信支付（VSP501）的走撤销 /tranx/cancel（实时），其余走 /tranx/refund；
//     资金管控的「预消费」（W11，VSP681）只能退款、不能撤销（附录 5.13）；
//   · 没回包、SYSTEMERR、回包签名不对、商户号 / 单号 / 金额对不上，一律当「不知道」（不带 status 的 WxPayError），不当成没成；
//     退款发出去没回应的，原单号再发（同一个单号通联只受理一次，重复的回 3888，再按单号查结果）。

import { MP_REFUND_NO, type MpPayParams } from '@shared/mp';
import type { InstanceKind } from '@shared/instance';
import { allinpayCaller, allinpayTime, allinpayVerify, loadAllinpayCredentials, type AllinpayCall, type AllinpayCredentials } from '../../integrations/allinpay';
import { WxPayError, type JsapiOrderInput, type RefundInput, type WxPayClient, type WxRefund, type WxTransaction } from './wxpay';

/** 小程序这一套通联参数的前缀（门店收银的是 ALLINPAY_，两套分开配，TL20） */
export const MP_ALLINPAY_PREFIX = 'MP_ALLINPAY_';
/** 小程序这一套另外要的：小程序 AppID、网关上的通联通知地址 */
export const MP_ALLINPAY_EXTRA_ENV = ['MP_ALLINPAY_SUB_APPID', 'MP_ALLINPAY_NOTIFY_URL'] as const;
/** 下单满这么久才请通联关单（通联要求 5 分钟，留半分钟余量） */
export const MP_ALLINPAY_CLOSE_AFTER_MS = 5.5 * 60_000;
/** 到账满这么久才退款（通联建议 5 分钟，留半分钟余量）；当天整笔的撤销不用等 */
export const MP_ALLINPAY_REFUND_AFTER_MS = 5.5 * 60_000;
/** 离北京时间零点不到这么久的不走撤销（怕跨了通联的日切），改走退款 */
const CANCEL_MARGIN_MS = 10 * 60_000;

export interface AllinpayMpConfig {
  /** 商户号、应用 ID、两把密钥、接口地址（MP_ALLINPAY_*） */
  cred: AllinpayCredentials;
  /** 小程序的 AppID（sub_appid）。到账核对时当作「AppID」比——通联的查单不回 sub_appid，下单时核对 payinfo 里的 appId */
  appId: string;
  /** 通联商户号（cusid）。到账核对时当作「商户号」比 */
  mchId: string;
  /** 网关上的通联通知地址 https://<域名>/v1/pay/allinpay-notify */
  notifyUrl: string;
}

export interface AllinpayMpClient extends WxPayClient {
  /** 下单：prepay_id（从 payinfo 的 package 里取，记在单子上）与通联签好的支付参数 */
  jsapiOrder(o: JsapiOrderInput): Promise<{ prepayId: string; params: MpPayParams }>;
  /** 关单：给了下单时刻的，不满 5 分钟抛 CLOSE_TOO_SOON（不发请求） */
  closeOrder(outTradeNo: string, createdAt?: Date): Promise<void>;
}

const PROCESSING = new Set(['2000', '2008', '']);
/** 小程序支付的收款交易类型：微信支付、资金管控的预消费（附录 5.3、5.13） */
const MP_PAY_TRXCODES = new Set(['VSP501', 'VSP681']);
const SIGN_TYPES = new Set<MpPayParams['signType']>(['RSA', 'MD5', 'HMAC-SHA256']);

const short = (s: string | undefined, n = 120) => (s ?? '').slice(0, n);
/** 不知道结果：没回包、SYSTEMERR、签名不对、对不上（不带 status，调用方当「不知道」，不当成没成） */
const unknown = (code: string, message: string) => new WxPayError(code, message);
/** 通联明确拒绝（带 4xx status，调用方当「没成」） */
const refused = (code: string, message: string, status = 400) => new WxPayError(code, message, status);

/** 按 UTF-8 字节截断（统一支付的 body 最多 100 字节），不截半个字 */
function truncateUtf8(s: string, maxBytes: number): string {
  let out = '';
  let bytes = 0;
  for (const ch of s) {
    const n = Buffer.byteLength(ch, 'utf8');
    if (bytes + n > maxBytes) break;
    out += ch;
    bytes += n;
  }
  return out;
}

/** 北京时间的哪一天：通联「当天才能撤销」按北京时间切日（与门店时区、营业日无关） */
const shanghaiDay = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
const msToShanghaiMidnight = (ms: number) => 86_400_000 - ((ms + 8 * 3_600_000) % 86_400_000);

/** 读小程序这一套通联参数：没配返回 null；配了一部分、写错、与实例对不上的抛错（启动时报出来） */
export function loadAllinpayMpConfig(env: NodeJS.ProcessEnv, instance: InstanceKind): AllinpayMpConfig | null {
  const cred = loadAllinpayCredentials(env, instance, MP_ALLINPAY_PREFIX, MP_ALLINPAY_EXTRA_ENV);
  if (!cred) return null;
  const v = (k: string) => (env[k] ?? '').trim();
  const subAppid = v('MP_ALLINPAY_SUB_APPID');
  if (!/^wx[0-9a-f]{16}$/.test(subAppid)) throw new Error('MP_ALLINPAY_SUB_APPID 应为小程序的 AppID（wx 开头，18 个字符），并且已经在通联报备、绑定到这个商户号');
  const notifyUrl = v('MP_ALLINPAY_NOTIFY_URL');
  if (!/^https:\/\/[^/?#:]+\/v1\/pay\/allinpay-notify$/.test(notifyUrl)) {
    throw new Error('MP_ALLINPAY_NOTIFY_URL 应为网关的 https://<域名>/v1/pay/allinpay-notify（通联要求 https、默认端口，不带参数）');
  }
  return { cred, appId: subAppid, mchId: cred.cusid, notifyUrl };
}

/** 收到的回包是不是这个商户、这一笔（查单、下单、退款共用）；对不上的当「不知道」 */
function assertOurs(cfg: AllinpayMpConfig, r: Record<string, string>, reqsn: string) {
  if (r.cusid !== cfg.cred.cusid || r.appid !== cfg.cred.appid) throw unknown('ALLINPAY_MISMATCH', '通联回包的商户号或应用 ID 不是这一套（不认这个结果）');
  if (r.reqsn && r.reqsn !== reqsn) throw unknown('ALLINPAY_MISMATCH', `通联回包的单号不是 ${reqsn}（不认这个结果）`);
}

/** 金额字段：整数分；读不出来的当没有 */
const cents = (s: string | undefined): number | null => (s && /^\d{1,12}$/.test(s) ? Number(s) : null);

/** 查单回包 → 微信支付直连的同一个形状（调用方照旧核对金额、付款人、商户号） */
function transactionOf(cfg: AllinpayMpConfig, r: Record<string, string>, reqsn: string): WxTransaction | null {
  const st = r.trxstatus ?? '';
  if (st === '1001') return null;
  assertOurs(cfg, r, reqsn);
  let tradeState: string;
  if (st === '0000') tradeState = 'SUCCESS';
  else if (PROCESSING.has(st)) tradeState = 'NOTPAY';
  else if (st === '3050') tradeState = 'REVOKED';
  else if (st.startsWith('3')) tradeState = 'CLOSED';
  else throw unknown('ALLINPAY_STATE', `通联返回了不认识的交易状态 ${st.slice(0, 8)}`);
  if (tradeState === 'SUCCESS') {
    // 按本店单号查到的应该是这一笔收款；是别的类型（退款、撤销、差错调整……）不当成到账
    if (!MP_PAY_TRXCODES.has(r.trxcode ?? '')) throw unknown('ALLINPAY_TRXCODE', `通联这一笔的交易类型是 ${short(r.trxcode, 12) || '空'}，不是小程序支付的收款`);
    if (!r.trxid) throw unknown('ALLINPAY_MISMATCH', '通联说已付，但没有给交易流水号');
  }
  // initamt 是下单的金额、trxamt 是实付；两个都有又不一样的按实付比（对不上就记已付款待处理）
  const amount = cents(r.trxamt) ?? cents(r.initamt);
  // 付款人：通联给的 acct（微信的 openid）；空的或 000000 是通联没给，不当成别人付的
  const acct = r.acct && r.acct !== '000000' ? r.acct : null;
  return {
    appId: cfg.appId,
    mchId: r.cusid ?? '',
    outTradeNo: r.reqsn || reqsn,
    transactionId: r.trxid || null,
    tradeState,
    amountTotal: amount,
    payerOpenid: acct,
    successTime: tradeState === 'SUCCESS' ? (allinpayTime(r.fintime)?.toISOString() ?? null) : null,
  };
}

/** 退款（撤销）这个编号在通联的结果 → 微信支付直连的同一个形状 */
function refundOf(r: Record<string, string>, outRefundNo: string): WxRefund {
  const st = r.trxstatus ?? '';
  const status = st === '0000' ? 'SUCCESS' : PROCESSING.has(st) ? 'PROCESSING' : st === '3089' ? 'ABNORMAL' : st.startsWith('3') ? 'CLOSED' : null;
  if (!status) throw unknown('ALLINPAY_STATE', `通联返回了不认识的退款状态 ${st.slice(0, 8)}`);
  if (status === 'SUCCESS' && !r.trxid) throw unknown('ALLINPAY_MISMATCH', '通联说退款成功，但没有给退款流水号');
  const amount = cents(r.trxamt);
  return {
    refundId: r.trxid || '',
    outRefundNo: r.reqsn || outRefundNo,
    transactionId: r.srctrxid || null,
    outTradeNo: null,
    status,
    // 回包没给金额的记成 -1：原路退回单按金额核对，对不上只记一条、不改状态
    refund: amount ?? -1,
    total: amount ?? -1,
    userReceivedAccount: null,
    successTime: status === 'SUCCESS' ? (allinpayTime(r.fintime)?.toISOString() ?? null) : null,
  };
}

export function createAllinpayMpClient(cfg: AllinpayMpConfig, opts: { timeoutMs?: number; now?: () => number; call?: AllinpayCall } = {}): AllinpayMpClient {
  const raw = opts.call ?? allinpayCaller(cfg.cred);
  // 建单时还要在网关等门店系统的 8 秒里回给小程序：通联的请求 6 秒超时（与微信支付直连一样）
  const timeout = opts.timeoutMs ?? 6_000;
  const clock = () => opts.now?.() ?? Date.now();
  const call = async (path: string, fields: Record<string, string>) => {
    try {
      return await raw(path, fields, timeout);
    } catch (e) {
      throw unknown('ALLINPAY_UNREACHABLE', short(e instanceof Error ? e.message : String(e), 200) || '连不上通联');
    }
  };
  /** 没受理的回包：FAIL 是明确拒绝；SYSTEMERR 等是不知道 */
  const notAccepted = (r: Record<string, string>, what: string) =>
    r.retcode === 'FAIL'
      ? refused('ALLINPAY_REJECTED', `通联没有受理${what}：${short(r.retmsg) || '没有说明'}`)
      : unknown('ALLINPAY_SYSTEMERR', `通联${what}没有结果（${short(r.retcode, 16) || '没有返回码'}）：${short(r.retmsg) || '没有说明'}`);

  const query = async (reqsn: string): Promise<Record<string, string>> => {
    const r = await call('/tranx/query', { version: '11', reqsn });
    // 查询没受理（FAIL 也一样）：不知道这一笔怎样了，不当成没有
    if (r.retcode !== 'SUCCESS') throw unknown('ALLINPAY_QUERY_FAILED', `通联查询没有结果（${short(r.retcode, 16) || '没有返回码'}）：${short(r.retmsg) || '没有说明'}`);
    return r;
  };
  const queryOrder = async (outTradeNo: string) => transactionOf(cfg, await query(outTradeNo), outTradeNo);

  /** 退款编号在通联的结果；没有这一笔返回 null。查不了、对不上的抛「不知道」 */
  const lookupRefund = async (outRefundNo: string, amount?: number): Promise<WxRefund | null> => {
    const r = await query(outRefundNo);
    if ((r.trxstatus ?? '') === '1001') return null;
    assertOurs(cfg, r, outRefundNo);
    if (MP_PAY_TRXCODES.has(r.trxcode ?? '')) throw unknown('ALLINPAY_MISMATCH', `退款编号 ${outRefundNo} 在通联是一笔收款`);
    if (amount !== undefined && r.trxamt && r.trxamt !== String(amount)) throw unknown('ALLINPAY_MISMATCH', `通联这笔退款的金额（${r.trxamt} 分）和要退的（${amount} 分）不一样`);
    return refundOf(r, outRefundNo);
  };

  return {
    async jsapiOrder(o) {
      const validtime = Math.min(1440, Math.max(1, Math.floor((o.expiresAt.getTime() - clock()) / 60_000)));
      const r = await call('/unitorder/pay', {
        version: '11',
        trxamt: String(o.amountCents),
        reqsn: o.outTradeNo,
        paytype: 'W06',
        body: truncateUtf8(o.description, 100),
        validtime: String(validtime),
        acct: o.payerOpenid,
        sub_appid: cfg.appId,
        notify_url: cfg.notifyUrl,
        ...(cfg.cred.subbranch ? { subbranch: cfg.cred.subbranch } : {}),
      });
      if (r.retcode !== 'SUCCESS') throw notAccepted(r, '下单');
      assertOurs(cfg, r, o.outTradeNo);
      const st = r.trxstatus ?? '';
      // 单号重复：之前那次下单其实到了通联、回包没收到。那一单的支付参数拿不回来了，这张单只能关掉、重新下单
      if (st === '3888') throw refused('ALLINPAY_DUPLICATE', '上一次下单的结果没有收到，这张单付不了了，请重新下单', 409);
      if (st.startsWith('3')) throw refused(`ALLINPAY_${st}`, `通联下单没成功：${short(r.errmsg) || st}`);
      if (st !== '0000') throw unknown('ALLINPAY_STATE', `通联下单的状态是 ${st.slice(0, 8) || '空'}，不知道下成没有`);
      let info: Record<string, unknown>;
      try {
        info = JSON.parse(r.payinfo ?? '') as Record<string, unknown>;
      } catch {
        throw unknown('ALLINPAY_BAD_PAYINFO', '通联下单回包里的支付参数（payinfo）读不出来');
      }
      const str = (k: string) => (info && typeof info[k] === 'string' ? info[k] : '');
      const prepay = /^prepay_id=([A-Za-z0-9_-]{1,64})$/.exec(str('package'));
      const signType = str('signType') as MpPayParams['signType'];
      if (str('appId') !== cfg.appId) throw unknown('ALLINPAY_BAD_PAYINFO', '通联给的支付参数不是这个小程序的（appId 对不上）');
      if (!prepay || !SIGN_TYPES.has(signType) || !/^\d{1,12}$/.test(str('timeStamp')) || !str('nonceStr') || !str('paySign')) {
        throw unknown('ALLINPAY_BAD_PAYINFO', '通联下单回包里的支付参数（payinfo）不完整');
      }
      return {
        prepayId: prepay[1]!,
        params: { timeStamp: str('timeStamp'), nonceStr: str('nonceStr'), package: str('package'), signType, paySign: str('paySign') },
      };
    },

    queryOrder,

    async closeOrder(outTradeNo, createdAt) {
      if (createdAt && clock() - createdAt.getTime() < MP_ALLINPAY_CLOSE_AFTER_MS) {
        throw unknown('CLOSE_TOO_SOON', '通联要求下单满 5 分钟才能关单');
      }
      const before = await queryOrder(outTradeNo);
      if (!before) throw refused('ORDER_NOT_EXIST', '通联没有这一单', 404);
      if (before.tradeState === 'SUCCESS') throw refused('ORDERPAID', '这一单已经付了', 400);
      if (before.tradeState !== 'NOTPAY') return;
      const r = await call('/tranx/close', { version: '12', oldreqsn: outTradeNo });
      const accepted = r.retcode === 'SUCCESS' && (r.trxstatus ?? '') === '0000';
      // 关完再查一次：这中间顾客付成了的不算关掉（调用方转去查单入账）
      const after = await queryOrder(outTradeNo);
      if (after?.tradeState === 'SUCCESS') throw refused('ORDERPAID', '关单时这一单已经付了', 400);
      if (accepted || (after && after.tradeState !== 'NOTPAY')) return;
      throw unknown('ALLINPAY_CLOSE_FAILED', `通联没关上：${short(r.retcode === 'SUCCESS' ? r.errmsg || r.trxstatus : r.retmsg || r.retcode) || '没有说明'}`);
    },

    async tradeBill() {
      // 通联没有微信那样的交易账单接口：对账改为逐笔查单（recharge-recon.ts），日终文件等主线三期
      throw new WxPayError('NO_BILL', '通联没有交易账单接口，对账按逐笔查单');
    },

    async refund(rq: RefundInput) {
      if (!MP_REFUND_NO.test(rq.outRefundNo)) throw refused('BAD_REFUND_NO', '退款单号格式不对');
      // 先查原来那笔：到账了没有、什么时候到的、是不是资金管控的预消费（W11 不能撤销）
      const orig = await query(rq.outTradeNo);
      const ost = orig.trxstatus ?? '';
      if (ost === '1001') throw refused('ORDER_NOT_EXIST', '通联没有原来那笔收款', 404);
      assertOurs(cfg, orig, rq.outTradeNo);
      if (ost !== '0000') {
        // 原来那笔不是已付：可能是上一次当天整笔撤销其实成了、回包没收到（通联把原交易记成 3050 已撤销）。
        // 先按这个退款编号查回，退到了的照通联的结果，不能记成没能退（有人另行处理就是退两次）
        const prior = await lookupRefund(rq.outRefundNo, rq.refundCents);
        if (prior?.status === 'CLOSED') throw refused('ALLINPAY_REFUND_FAILED', '通联那边这个退款单号已经是一笔没退成的退款');
        if (prior) return prior;
        throw refused('ORDER_NOT_PAID', `通联那边原来那笔不是已付（${ost.slice(0, 8) || '处理中'}），退不了`);
      }
      if (!MP_PAY_TRXCODES.has(orig.trxcode ?? '') || !orig.trxid) throw unknown('ALLINPAY_MISMATCH', '通联查到的原交易不是小程序支付的收款');
      if (rq.transactionId && orig.trxid !== rq.transactionId) throw unknown('ALLINPAY_MISMATCH', '通联查到的原交易流水号和门店记的不一样');
      if (cents(orig.trxamt) !== rq.totalCents) throw unknown('ALLINPAY_MISMATCH', '通联查到的原交易金额和门店记的不一样');
      const paidAt = allinpayTime(orig.fintime)?.getTime() ?? null;
      const now = clock();
      const sameDayFull =
        orig.trxcode === 'VSP501' && rq.refundCents === rq.totalCents && paidAt !== null && shanghaiDay(paidAt) === shanghaiDay(now) && msToShanghaiMidnight(now) > CANCEL_MARGIN_MS;
      // 部分退、隔天退、预消费（W11）要等到账满 5 分钟（没到时间算没发出去，原单号过一会儿再试）
      if (!sameDayFull && (paidAt === null || paidAt + MP_ALLINPAY_REFUND_AFTER_MS > now)) {
        throw unknown('REFUND_TOO_SOON', '通联建议到账满 5 分钟再退款，过一会儿自动再试');
      }
      const r = sameDayFull
        ? await call('/tranx/cancel', { version: '11', reqsn: rq.outRefundNo, trxamt: String(rq.totalCents), oldtrxid: orig.trxid })
        : await call('/tranx/refund', { version: '11', reqsn: rq.outRefundNo, trxamt: String(rq.refundCents), oldtrxid: orig.trxid, reason: truncateUtf8(rq.reason, 50) });
      if (r.retcode === 'SUCCESS') {
        assertOurs(cfg, r, rq.outRefundNo);
        const st = r.trxstatus ?? '';
        // 退款繁忙（3024）、余额不足（3008）：通联记成一笔失败的交易，这个编号不能再用了——记没能退，店主补足或稍后点重试（换新编号）
        if (st === '0000' || PROCESSING.has(st) || st === '3089') {
          if (r.trxamt && r.trxamt !== String(rq.refundCents)) throw unknown('ALLINPAY_MISMATCH', '通联退款回包的金额和要退的不一样');
          return refundOf({ ...r, trxamt: r.trxamt || String(rq.refundCents) }, rq.outRefundNo);
        }
        if (st !== '3888') {
          if (!st.startsWith('3')) throw unknown('ALLINPAY_STATE', `通联返回了不认识的退款状态 ${st.slice(0, 8)}`);
          throw refused(st === '3008' ? 'ALLINPAY_NOT_ENOUGH' : `ALLINPAY_${st}`, `通联没退成：${short(r.errmsg) || st}`);
        }
      } else if (r.retcode !== 'FAIL') {
        throw notAccepted(r, '退款');
      }
      // 单号重复（3888），或者没受理（FAIL）：按这个编号查通联那边实际有没有、成没成——
      // 上一次其实发到了、已经退了的，不能因为这一次被拒就记成没能退（有人另行处理就是退两次）
      const seen = await lookupRefund(rq.outRefundNo, rq.refundCents);
      if (!seen) {
        if (r.retcode === 'SUCCESS') throw unknown('ALLINPAY_MISMATCH', '通联说退款单号重复，却查不到这一笔');
        throw notAccepted(r, '这笔退款');
      }
      if (seen.status === 'CLOSED') throw refused('ALLINPAY_REFUND_FAILED', '通联那边这个退款单号已经是一笔没退成的退款');
      return seen;
    },

    queryRefund: (outRefundNo) => lookupRefund(outRefundNo),
  };
}

/**
 * 通联的交易结果通知（网关原样转来的表单）：读成字段、用通联公钥验签。验不过、签名方式不是 RSA 的抛 401（不记库）。
 * 通知只是「提醒去查」：调用方核对商户号、本店单号、金额以后再按单号去通联查一次，查到已付才入账
 */
export function parseAllinpayNotify(cfg: AllinpayMpConfig, body: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(body)) {
    if (k in fields) throw new WxPayError('ALLINPAY_BAD_NOTIFY', '通联通知里有重复的字段', 401);
    fields[k] = v;
  }
  if (fields.signtype !== 'RSA') throw new WxPayError('ALLINPAY_BAD_NOTIFY', '通联通知的签名方式不是 RSA（这一套只认 RSA）', 401);
  if (!allinpayVerify(fields, cfg.cred.publicKey)) throw new WxPayError('ALLINPAY_BAD_SIGN', '通联通知的签名不对', 401);
  return fields;
}
