// 通联收银宝 · 统一被扫（付款码收款）的正式实现（docs/ALLINPAY.md 第 4 节，店主 2026-12-19 TL1）。
// 照通联《统一下单 API》写：统一被扫 4.2、撤销 4.3、退款 4.4、查询 4.5、关单 4.9、安全规范 3.2、返回码 5.1 / 5.2、终端信息 5.9。
//
// 几条和「模拟」不一样的规矩（都是文档要求，页面与每分钟任务照着走）：
//   · 签名：除 sign 以外的非空字段按字段名排序拼成 k=v&k=v，商户 RSA 私钥做 SHA1WithRSA；回包（retcode=SUCCESS 的）用通联公钥验，
//     验不过、单号或金额对不上的一律不认（抛错，这一笔停在「支付中」等查回，TL12）。
//   · retcode 只是通信标识，付没付成看 trxstatus：0000 成功，2000 / 2008 / 空 处理中，1001 没有这笔，3 开头失败。
//   · 关单要等下单满 5 分钟（「间隔过短容易导致错账」，TL9）；关之前先查、关完再查一次，客人已经付了的不算撤掉。
//   · 退款（部分退、隔天退）要等到账满 5 分钟；当天、整笔退的走「撤销」，当场退（TL10）。同一条退款用同一个编号，通联按编号只退一次；
//     编号上一次明确失败了的，重试时在后面接 R1、R2…（失败的编号通联不让再用），撤销异常（3089，可能已经动了钱）的不换编号、不再发。
//   · 没回应、系统异常（SYSTEMERR）都当「不知道」：收款等查回，退款留在「退款中」（TL11）。
//
// 密钥：商户私钥、通联公钥只从运行环境指的文件里读（PEM，或通联商户后台给的那种一行 base64），放在内存里的 KeyObject 上，不进库、不进日志。

import { createPrivateKey, createPublicKey, createSign, createVerify, randomBytes, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { InstanceKind } from '@shared/instance';
import type { PayResult, PayTerminal, RefundResult } from './pay-terminal.ts';

export type AllinpayEnv = 'prod' | 'test';

/** 通联的接口地址（到 /apiweb 为止）：只有这两个，环境变量里不能另写（免得把付款码发到别处去） */
export const ALLINPAY_API_BASE: Record<AllinpayEnv, string> = {
  prod: 'https://vsp.allinpay.com/apiweb',
  test: 'https://syb-test.allinpay.com/apiweb',
};

/** 终端信息（附录 5.9）：每笔被扫交易都要带 */
export interface AllinpayTermInfo {
  termno: string;
  devicetype: string;
  termsn?: string;
  longitude?: string;
  latitude?: string;
  deviceip?: string;
}

/** 一套通联商户参数（门店收银一套、小程序一套，TL20）：接口地址、商户号、应用 ID、两把密钥 */
export interface AllinpayCredentials {
  env: AllinpayEnv;
  /** 接口地址（到 /apiweb 为止）。读环境变量时只会是通联的两个地址之一；用例里指到本机的仿通联服务 */
  apiBase: string;
  cusid: string;
  appid: string;
  /** 集团 / 代理商商户号（共享集团参数时才有） */
  orgid: string | null;
  privateKey: KeyObject;
  publicKey: KeyObject;
  /** 门店号（通联侧的 4 位分店号，没有就不带） */
  subbranch: string | null;
}

export interface AllinpayConfig extends AllinpayCredentials {
  terminfo: AllinpayTermInfo;
  /** 每一类调用等多久（毫秒）；不写用下面的默认。用例里调小 */
  timeouts?: Partial<Record<'pay' | 'query' | 'refund', number>>;
  /** 现在几点（毫秒）；不写用系统的钟。只给用例换钟用（5 分钟、当天这些规矩要能在用例里走到） */
  now?: () => number;
}

/** 一套通联参数必填的那几样（前缀：门店收银 ALLINPAY_，小程序 MP_ALLINPAY_） */
export const allinpayCredentialEnv = (prefix: string) => ['ENV', 'CUSID', 'APPID', 'PRIVATE_KEY_PATH', 'PUBLIC_KEY_PATH'].map((n) => `${prefix}${n}`);
/** 一套通联参数选填的那几样 */
export const allinpayCredentialOptionalEnv = (prefix: string) => ['ORGID', 'SUBBRANCH'].map((n) => `${prefix}${n}`);

/** 都配了才算配置好的那几样（config.ts 的 LIVE_ENV 用同一份） */
export const ALLINPAY_REQUIRED_ENV = [...allinpayCredentialEnv('ALLINPAY_'), 'ALLINPAY_TERMNO'];
/** 终端信息里选填的 */
const ALLINPAY_TERMINAL_OPTIONAL_ENV = ['ALLINPAY_DEVICE_TYPE', 'ALLINPAY_TERMSN', 'ALLINPAY_LONGITUDE', 'ALLINPAY_LATITUDE', 'ALLINPAY_DEVICE_IP'];
/** 选填的 */
export const ALLINPAY_OPTIONAL_ENV = [...allinpayCredentialOptionalEnv('ALLINPAY_'), ...ALLINPAY_TERMINAL_OPTIONAL_ENV];

/** 下单后多久才能关单：文档说最短 5 分钟，留半分钟余量（本店记下单的时刻比通联收到的早一点） */
export const ALLINPAY_CLOSE_AFTER_MS = 5.5 * 60_000;
/** 到账后多久才能调退款接口：文档说最短 5 分钟，同样留半分钟 */
export const ALLINPAY_REFUND_AFTER_MS = 5.5 * 60_000;
/** 同一笔支付中的，最多隔这么久去通联查一次（文档建议 10 秒，TL18 先按 5 秒） */
export const ALLINPAY_QUERY_INTERVAL_MS = 5_000;
/** 一条退款最多换几次编号重试；再不成请到通联商户后台退、登记「线下已退」 */
export const ALLINPAY_REFUND_MAX_RETRY = 5;

const DEFAULT_TIMEOUTS = { pay: 20_000, query: 10_000, refund: 20_000 } as const;
/** 当天、整笔退走「撤销」；离零点不到这么久的不走（怕跨了通联的日切），改走退款 */
const CANCEL_MARGIN_BEFORE_MIDNIGHT_MS = 10 * 60_000;
/** 设备类型填这几种时必须带终端序列号（附录 5.9） */
const TERMSN_REQUIRED_TYPES = ['02', '03', '04', '05', '06', '08', '09', '10'];

// ───────────────────────── 读配置 ─────────────────────────

function keyFromFile(path: string, kind: 'private' | 'public', label: string): KeyObject {
  let text: string;
  try {
    text = readFileSync(path, 'utf8').trim();
  } catch {
    throw new Error(`${label} 指的文件读不到（${path}）`);
  }
  if (!text) throw new Error(`${label} 指的文件是空的（${path}）`);
  try {
    let key: KeyObject;
    if (text.includes('-----BEGIN')) key = kind === 'private' ? createPrivateKey(text) : createPublicKey(text);
    else {
      // 通联商户后台给的是一行 base64：私钥 PKCS#8、公钥 X.509
      const der = Buffer.from(text.replaceAll(/\s+/g, ''), 'base64');
      key = kind === 'private' ? createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }) : createPublicKey({ key: der, format: 'der', type: 'spki' });
    }
    if (key.asymmetricKeyType !== 'rsa') throw new Error('不是 RSA 密钥');
    return key;
  } catch (e) {
    // 不带原文：密钥内容不进报错
    throw new Error(
      `${label} 指的文件不是能用的 RSA ${kind === 'private' ? '私钥' : '公钥'}（要 PEM，或通联商户后台生成的那一行 base64；SM2 这一版不支持）${e instanceof Error && e.message === '不是 RSA 密钥' ? '：不是 RSA 密钥' : ''}`,
    );
  }
}

/**
 * 读一套通联参数（前缀 ALLINPAY_ 是门店收银的，MP_ALLINPAY_ 是小程序的，两套分开配，TL20）。
 * 必填的一样都没配返回 null（没接通联）；只配了一部分、写错的启动时就报出来——
 * 免得以为配好了，其实没有打开，或者第一笔真钱才发现签名不对。
 * 实例与环境对不上的也拒绝（TL8）：正式服不能连测试环境，不作数的实例不能连正式环境。
 * extraRequired / extraOptional 是这一套另外要的变量（门店收银的终端号、终端位置），一起算「配齐没有」。
 */
export function loadAllinpayCredentials(
  env: NodeJS.ProcessEnv,
  instance: InstanceKind,
  prefix: string,
  extraRequired: readonly string[] = [],
  extraOptional: readonly string[] = [],
): AllinpayCredentials | null {
  const get = (name: string) => (env[name] ?? '').trim();
  const v = (name: string) => get(`${prefix}${name}`);
  const required = [...allinpayCredentialEnv(prefix), ...extraRequired];
  const missing = required.filter((name) => !get(name));
  if (missing.length === required.length) {
    const stray = [...allinpayCredentialOptionalEnv(prefix), ...extraOptional].filter((name) => get(name));
    if (stray.length) throw new Error(`配了 ${stray.join('、')}，但通联必填的环境变量一样都没配（${required.join('、')}）`);
    return null;
  }
  if (missing.length) throw new Error(`通联的环境变量没配齐，还缺 ${missing.join('、')}（要么配齐，要么全部去掉）`);

  const which = v('ENV');
  if (which !== 'prod' && which !== 'test') throw new Error(`${prefix}ENV 只能是 prod（通联正式环境）或 test（通联测试环境）`);
  if (which === 'test' && instance === 'prod') throw new Error(`正式服不能连通联测试环境（${prefix}ENV=test）：测试环境里的假钱会记成真收款`);
  if (which === 'prod' && instance !== 'prod' && instance !== 'trial') {
    throw new Error(`${prefix}ENV=prod（通联正式环境，真钱）只能用在正式服或试用实例；现在的实例是 ${instance}，请改用 ${prefix}ENV=test，或先设好 YUZU_INSTANCE`);
  }

  const cusid = v('CUSID');
  if (!/^[0-9A-Za-z]{1,15}$/.test(cusid)) throw new Error(`${prefix}CUSID（商户号）最多 15 位字母数字`);
  const appid = v('APPID');
  if (!/^[0-9A-Za-z]{1,8}$/.test(appid)) throw new Error(`${prefix}APPID（应用 ID）最多 8 位字母数字`);
  const orgid = v('ORGID') || null;
  if (orgid && !/^[0-9A-Za-z]{1,15}$/.test(orgid)) throw new Error(`${prefix}ORGID（集团 / 代理商商户号）最多 15 位字母数字`);
  const subbranch = v('SUBBRANCH') || null;
  if (subbranch && !/^[0-9A-Za-z]{1,4}$/.test(subbranch)) throw new Error(`${prefix}SUBBRANCH（通联的门店号）最多 4 位字母数字`);

  return {
    env: which,
    apiBase: ALLINPAY_API_BASE[which],
    cusid,
    appid,
    orgid,
    privateKey: keyFromFile(v('PRIVATE_KEY_PATH'), 'private', `${prefix}PRIVATE_KEY_PATH`),
    publicKey: keyFromFile(v('PUBLIC_KEY_PATH'), 'public', `${prefix}PUBLIC_KEY_PATH`),
    subbranch,
  };
}

/** 读门店收银（扫码枪）那一套通联参数：一套商户参数 + 终端号与终端位置（每笔被扫都要带，附录 5.9） */
export function loadAllinpayConfig(env: NodeJS.ProcessEnv, instance: InstanceKind): AllinpayConfig | null {
  const cred = loadAllinpayCredentials(env, instance, 'ALLINPAY_', ['ALLINPAY_TERMNO'], ALLINPAY_TERMINAL_OPTIONAL_ENV);
  if (!cred) return null;
  const get = (name: string) => (env[name] ?? '').trim();

  const termno = get('ALLINPAY_TERMNO');
  if (!/^\d{8}$/.test(termno)) throw new Error('ALLINPAY_TERMNO（终端号）要是 8 位数字，并且已经向通联报备');
  const devicetype = get('ALLINPAY_DEVICE_TYPE') || '11';
  if (!/^(0[1-9]|1[0-3])$/.test(devicetype)) throw new Error('ALLINPAY_DEVICE_TYPE（设备类型）要是 01–13 的两位数字；扫码枪接电脑一般是 11（条码支付辅助受理终端），以通联报备时填的为准');
  const termsn = get('ALLINPAY_TERMSN');
  if (termsn.length > 50) throw new Error('ALLINPAY_TERMSN（终端序列号）最多 50 位');
  if (!termsn && TERMSN_REQUIRED_TYPES.includes(devicetype)) throw new Error(`设备类型 ${devicetype} 必须配 ALLINPAY_TERMSN（终端序列号）`);
  const longitude = get('ALLINPAY_LONGITUDE');
  const latitude = get('ALLINPAY_LATITUDE');
  if (!!longitude !== !!latitude) throw new Error('ALLINPAY_LONGITUDE 与 ALLINPAY_LATITUDE 要一起配');
  if (longitude && !/^[+-]\d{1,3}\.\d{1,6}$/.test(longitude)) throw new Error('ALLINPAY_LONGITUDE 写成 +121.48352 这样（带正负号）');
  if (latitude && !/^[+-]\d{1,2}\.\d{1,6}$/.test(latitude)) throw new Error('ALLINPAY_LATITUDE 写成 +31.221345 这样（带正负号）');
  const deviceip = get('ALLINPAY_DEVICE_IP');
  if (deviceip && !/^[0-9A-Fa-f.:]{3,40}$/.test(deviceip)) throw new Error('ALLINPAY_DEVICE_IP 要是一个 IP 地址');
  if (!longitude && !deviceip) throw new Error('通联要求带终端位置：配 ALLINPAY_LONGITUDE + ALLINPAY_LATITUDE（门店经纬度），或 ALLINPAY_DEVICE_IP（门店出口 IP）');
  const terminfo: AllinpayTermInfo = { termno, devicetype, ...(termsn ? { termsn } : {}), ...(longitude ? { longitude, latitude } : {}), ...(deviceip ? { deviceip } : {}) };
  if (JSON.stringify(terminfo).length > 200) throw new Error('通联的终端信息太长（最多 200 个字符）：终端序列号、经纬度、IP 不用都配');

  return { ...cred, terminfo };
}

// ───────────────────────── 签名、验签 ─────────────────────────

/** 待签名串：除 sign 以外的非空字段，按字段名排序，k=v 用 & 连起来（不做 URL 编码） */
export function allinpaySignContent(fields: Record<string, string>): string {
  return Object.keys(fields)
    .filter((k) => k !== 'sign' && fields[k] !== undefined && fields[k] !== '')
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join('&');
}

export function allinpaySign(fields: Record<string, string>, privateKey: KeyObject): string {
  return createSign('RSA-SHA1').update(allinpaySignContent(fields), 'utf8').sign(privateKey, 'base64');
}

export function allinpayVerify(fields: Record<string, string>, publicKey: KeyObject): boolean {
  const sign = fields.sign;
  if (!sign) return false;
  try {
    return createVerify('RSA-SHA1').update(allinpaySignContent(fields), 'utf8').verify(publicKey, sign, 'base64');
  } catch {
    return false;
  }
}

/** 回包（JSON）读成字段名 → 字符串；格式不认识的抛错（不拿读歪了的值去验签、去比金额） */
function fieldsOf(text: string): Record<string, string> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('通联的回包不是 JSON');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('通联的回包格式不认识');
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === null || v === undefined) continue;
    if (typeof v === 'string') out[k] = v;
    else if (typeof v === 'boolean') out[k] = String(v);
    else if (typeof v === 'number' && (Number.isSafeInteger(v) || !Number.isInteger(v))) out[k] = String(v);
    else throw new Error(`通联的回包里 ${k} 的格式不认识`);
  }
  return out;
}

// ───────────────────────── 回包怎么认 ─────────────────────────

/** 收款一类的交易类型（附录 5.3）：微信、支付宝、扫码、银联、数字人民币、分期。退款、撤销一类的不在里面 */
const PAY_TRXCODES = new Set(['VSP501', 'VSP511', 'VSP541', 'VSP551', 'VSP611', 'VSP651', 'VSP621']);
const PROCESSING = new Set(['2000', '2008', '']);

/** yyyyMMddHHmmss（北京时间）→ 时刻；读不出来的返回 undefined */
export function allinpayTime(s: string | undefined): Date | undefined {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(s ?? '');
  if (!m) return undefined;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]) - 8, Number(m[5]), Number(m[6])));
  return Number.isNaN(d.getTime()) ? undefined : d;
}

// 下面两个算的是通联的日子：通联的时间、「当天才能撤销」的日切都按北京时间（文档写的），和门店时区、营业日切换点无关——
// 所以这里固定用东八区，不取 config.timezone（门店设在别的时区，通联那边照样按北京时间切日）。
/** 北京时间的哪一天（yyyy-mm-dd，自然日） */
const shanghaiDay = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
/** 北京时间离下一个零点还有多久 */
const msToShanghaiMidnight = (ms: number) => 86_400_000 - ((ms + 8 * 3_600_000) % 86_400_000);

const waitText = (ms: number) => {
  const s = Math.max(1, Math.ceil(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${s} 秒`;
};

class Mismatch extends Error {}

interface Expect {
  /** 本店单号（收款是 YZP…，退款是 YZR…） */
  reqsn: string;
  amountCents: number;
}

/** 回包是不是我们这一笔：商户号、单号对得上；对不上的抛错（TL12） */
function assertOurs(r: Record<string, string>, cfg: AllinpayConfig, e: Expect): void {
  if (r.cusid && r.cusid !== cfg.cusid) throw new Mismatch('通联回包里的商户号不是本店的');
  if (r.reqsn && r.reqsn !== e.reqsn) throw new Mismatch(`通联回包里的单号（${r.reqsn.slice(0, 40)}）不是这一笔（${e.reqsn}）`);
}

/** 收款、查收款的回包 → 结果。source 是哪个接口来的：被扫接口没受理是明确没收（并且算通道故障），查询没受理是不知道 */
function payResultOf(r: Record<string, string>, cfg: AllinpayConfig, e: Expect, source: 'pay' | 'query'): PayResult {
  const info = { ...(r.trxcode ? { trxcode: r.trxcode } : {}), ...(r.chnltrxid ? { chnltrxid: r.chnltrxid } : {}), ...(r.trxstatus ? { trxstatus: r.trxstatus } : {}) };
  if (r.retcode !== 'SUCCESS') {
    const why = (r.retmsg || r.retcode || '没有说明').slice(0, 120);
    if (r.retcode === 'SYSTEMERR' || source === 'query') throw new Error(`通联${source === 'query' ? '查询' : '收款'}没有结果（${r.retcode ?? '没有返回码'}）：${why}`);
    return { status: 'failed', fault: true, error: `通联没有受理这笔收款：${why}`, info };
  }
  assertOurs(r, cfg, e);
  const st = r.trxstatus ?? '';
  if (st === '0000') {
    if (r.reqsn !== e.reqsn) throw new Mismatch('通联说成功，但回包里没有这一笔的单号');
    if (!r.trxid) throw new Mismatch('通联说成功，但没有给交易流水号');
    if (r.trxcode && !PAY_TRXCODES.has(r.trxcode)) throw new Mismatch(`通联回包的交易类型（${r.trxcode}）不是收款`);
    // initamt 是原交易金额（等于我们发的 trxamt）；有优惠活动时 trxamt 是实付，会小于它
    const amt = r.initamt || r.trxamt;
    if (amt && amt !== String(e.amountCents)) throw new Mismatch(`通联回包的金额（${amt} 分）和这一笔（${e.amountCents} 分）不一样`);
    return { status: 'paid', providerTradeNo: r.trxid, paidAt: allinpayTime(r.fintime) ?? new Date(), info: { ...info, ...(r.trxamt && r.trxamt !== amt ? { paidCents: r.trxamt } : {}) } };
  }
  if (PROCESSING.has(st)) return { status: 'paying', info };
  if (st === '1001') return { status: 'unknown', error: '通联没有这笔交易', info };
  if (st === '3050') return { status: 'closed', error: (r.errmsg || '交易已被撤销').slice(0, 120), info };
  if (st === '3888' && source === 'pay') {
    // 我们从不重发被扫请求（付款码不存）：单号重复说明撞上了别的交易（别的实例、恢复过的库）。这一次没有受理、没有收钱
    return { status: 'failed', fault: true, error: '本店单号在通联已经用过（3888），这一次没有收款：请重新扫码；反复出现请找管理员', info };
  }
  if (st.startsWith('3')) return { status: 'failed', error: (r.errmsg || `没付成（通联返回 ${st}）`).slice(0, 120), info };
  throw new Error(`通联返回了不认识的交易状态 ${st.slice(0, 8)}`);
}

// ───────────────────────── 适配器 ─────────────────────────

export type AllinpayCall = (path: string, fields: Record<string, string>, timeoutMs: number) => Promise<Record<string, string>>;

/**
 * 发一次通联的接口调用：补上商户号、应用 ID、随机串，签名，POST 表单，回包读成字段并验签。
 * 小程序线的「统一支付」也用这一个（docs/ALLINPAY.md 第 8 节），不另写一套签名与验签。
 * 连不上、超时、HTTP 不是 2xx、回包签名不对都抛错——调用方一律当「不知道」，不当成没成。
 */
export function allinpayCaller(cfg: Pick<AllinpayCredentials, 'apiBase' | 'cusid' | 'appid' | 'orgid' | 'privateKey' | 'publicKey'>): AllinpayCall {
  return async (path, fields, timeoutMs) => {
    const params: Record<string, string> = {
      ...(cfg.orgid ? { orgid: cfg.orgid } : {}),
      cusid: cfg.cusid,
      appid: cfg.appid,
      ...fields,
      randomstr: randomBytes(12).toString('hex'),
      signtype: 'RSA',
    };
    params.sign = allinpaySign(params, cfg.privateKey);
    let res: Response;
    try {
      res = await fetch(`${cfg.apiBase}${path}`, {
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
    if (!res.ok) throw new Error(`通联接口返回 HTTP ${res.status}`);
    const r = fieldsOf(await res.text());
    // 只有 retcode=SUCCESS 的回包带业务字段，必须验签；没受理的（FAIL 等）只有说明，调用方不拿它当成功
    if (r.retcode === 'SUCCESS' && !allinpayVerify(r, cfg.publicKey)) throw new Mismatch('通联回包的签名不对（不认这个结果）');
    return r;
  };
}

/** 退款编号：第一次用原编号；上一次明确失败了的接 R1、R2…（失败的编号通联不让再用） */
const refundReqsn = (outRefundNo: string, attempt: number) => (attempt === 0 ? outRefundNo : `${outRefundNo}R${attempt}`);

type RefundLookup = { found: false } | { found: true; result: RefundResult; retryable: boolean };

export function createAllinpayTerminal(cfg: AllinpayConfig): PayTerminal {
  const call = allinpayCaller(cfg);
  const t = { ...DEFAULT_TIMEOUTS, ...cfg.timeouts };
  const clock = () => cfg.now?.() ?? Date.now();
  /** 当天、整笔退：走「撤销」（离零点太近的不走，怕跨了通联的日切） */
  const cancelable = (a: { paidAt?: Date | null; full?: boolean }, now: number) =>
    !!a.full && !!a.paidAt && shanghaiDay(a.paidAt.getTime()) === shanghaiDay(now) && msToShanghaiMidnight(now) > CANCEL_MARGIN_BEFORE_MIDNIGHT_MS;

  const query = async (e: Expect): Promise<PayResult> => payResultOf(await call('/tranx/query', { version: '11', reqsn: e.reqsn }, t.query), cfg, e, 'query');

  /** 退款、撤销、查退款的回包（retcode=SUCCESS）→ 结果；retryable 是能不能换编号再发 */
  const refundOutcome = (r: Record<string, string>): { result: RefundResult; retryable: boolean } => {
    const st = r.trxstatus ?? '';
    const info = { ...(r.trxcode ? { trxcode: r.trxcode } : {}), ...(st ? { trxstatus: st } : {}) };
    if (st === '0000') {
      if (!r.trxid) throw new Mismatch('通联说退款成功，但没有给退款流水号');
      return { result: { status: 'done', providerRefundNo: r.trxid, info }, retryable: false };
    }
    if (PROCESSING.has(st)) return { result: { status: 'pending', info }, retryable: false };
    if (st === '3089') {
      return { result: { status: 'failed', error: '通联说撤销异常（3089），可能已经退了：先到通联商户后台核对这一笔，别再重试、别另给客人钱', info }, retryable: false };
    }
    if (st.startsWith('3')) return { result: { status: 'failed', error: (r.errmsg || `退款失败（通联返回 ${st}）`).slice(0, 160), info }, retryable: true };
    throw new Error(`通联返回了不认识的退款状态 ${st.slice(0, 8)}`);
  };

  /** 退款（撤销）这个编号在通联有没有、成了没有。查询没受理、对不上的抛错（调用方留在「退款中」） */
  const lookupRefund = async (e: Expect): Promise<RefundLookup> => {
    const r = await call('/tranx/query', { version: '11', reqsn: e.reqsn }, t.query);
    if (r.retcode !== 'SUCCESS') throw new Error(`通联查询没有结果（${r.retcode ?? '没有返回码'}）：${(r.retmsg || '没有说明').slice(0, 120)}`);
    const st = r.trxstatus ?? '';
    if (st === '1001') return { found: false };
    assertOurs(r, cfg, e);
    if (r.trxcode && PAY_TRXCODES.has(r.trxcode)) throw new Mismatch(`退款编号 ${e.reqsn} 在通联是一笔收款（${r.trxcode}）`);
    if (r.trxamt && r.trxamt !== String(e.amountCents)) throw new Mismatch(`通联这笔退款的金额（${r.trxamt} 分）和要退的（${e.amountCents} 分）不一样`);
    return { found: true, ...refundOutcome(r) };
  };

  return {
    mode: 'live',
    channel: 'allinpay',
    minQueryIntervalMs: ALLINPAY_QUERY_INTERVAL_MS,
    closeAfterMs: ALLINPAY_CLOSE_AFTER_MS,

    async pay({ outTradeNo, amountCents, authCode, subject }) {
      const r = await call(
        '/unitorder/scanqrpay',
        {
          version: '11',
          trxamt: String(amountCents),
          reqsn: outTradeNo,
          body: subject,
          authcode: authCode,
          terminfo: JSON.stringify(cfg.terminfo),
          ...(cfg.subbranch ? { subbranch: cfg.subbranch } : {}),
        },
        t.pay,
      );
      return payResultOf(r, cfg, { reqsn: outTradeNo, amountCents }, 'pay');
    },

    query: ({ outTradeNo, amountCents }) => query({ reqsn: outTradeNo, amountCents }),

    async close({ outTradeNo, amountCents, createdAt }) {
      const wait = createdAt.getTime() + ALLINPAY_CLOSE_AFTER_MS - clock();
      if (wait > 0) {
        return { closed: false, error: `通联要求下单满 5 分钟才能撤单，还要等 ${waitText(wait)}。客人在手机上付完或取消以后点「查回」当场就有结果；先别换收款方式` };
      }
      const e = { reqsn: outTradeNo, amountCents };
      const before = await query(e);
      if (before.status === 'paid') return { closed: false, error: '客人已经付了，不能撤：点「查回」按到账处理' };
      if (before.status === 'failed' || before.status === 'closed') return { closed: true };
      // 过了 5 分钟通联还没有这笔：请求当时没有到通联（我们不重发），按没收处理
      if (before.status === 'unknown') return { closed: true };
      const r = await call('/tranx/close', { version: '12', oldreqsn: outTradeNo }, t.query);
      if (r.retcode !== 'SUCCESS') return { closed: false, error: `通联没有受理撤单：${(r.retmsg || r.retcode || '没有说明').slice(0, 120)}` };
      if ((r.trxstatus ?? '') !== '0000') return { closed: false, error: `通联没撤成：${(r.errmsg || r.trxstatus || '还在处理').slice(0, 120)}` };
      // 关完再查一次：这中间客人付成了的不算撤掉（下一次查回按到账处理）
      const after = await query(e);
      if (after.status === 'paid') return { closed: false, error: '撤单时客人已经付了：点「查回」按到账处理' };
      if (after.status === 'paying') return { closed: false, error: '通联还没确认撤掉，过一会儿再试' };
      return { closed: true };
    },

    refundWaitMs({ paidAt, full }) {
      const now = clock();
      return cancelable({ paidAt, full }, now) ? 0 : Math.max(0, paidAt.getTime() + ALLINPAY_REFUND_AFTER_MS - now);
    },

    async refund({ outTradeNo, providerTradeNo, outRefundNo, amountCents, totalCents, paidAt, full }) {
      const old: Record<string, string> = providerTradeNo ? { oldtrxid: providerTradeNo } : { oldreqsn: outTradeNo };
      for (let attempt = 0; attempt <= ALLINPAY_REFUND_MAX_RETRY; attempt += 1) {
        const e = { reqsn: refundReqsn(outRefundNo, attempt), amountCents };
        const now = clock();
        const sameDayFull = amountCents === totalCents && cancelable({ paidAt, full }, now);
        // 部分退、隔天退要等到账满 5 分钟（调用方按 refundWaitMs 等，这里再挡一次）
        if (!sameDayFull && paidAt && paidAt.getTime() + ALLINPAY_REFUND_AFTER_MS > now) return { status: 'pending' };
        const r = sameDayFull
          ? await call('/tranx/cancel', { version: '11', reqsn: e.reqsn, trxamt: String(totalCents), ...old }, t.refund)
          : await call('/tranx/refund', { version: '11', reqsn: e.reqsn, trxamt: String(amountCents), ...old }, t.refund);
        if (r.retcode === 'SYSTEMERR') throw new Error(`通联退款没有结果（SYSTEMERR）：${(r.retmsg || '没有说明').slice(0, 120)}`);
        const st = r.retcode === 'SUCCESS' ? (r.trxstatus ?? '') : null;
        if (st !== null) {
          // 退款繁忙：下一分钟自动再试
          if (st === '3024') return { status: 'pending', info: { trxstatus: st } };
          if (st === '0000' || PROCESSING.has(st)) {
            if (r.reqsn && r.reqsn !== e.reqsn) throw new Mismatch('通联退款回包里的单号不是这一笔');
            return refundOutcome(r).result;
          }
          // 这一次发出去、通联明确说没退成的（不是单号重复）：就是失败；下次重试会撞上这个编号、换下一个
          if (st !== '3888') return refundOutcome(r).result;
        }
        // 单号重复（3888），或者请求没被受理（FAIL 等）：按这个编号去查通联那边实际有没有、成没成——
        // 这个编号上一次其实发到了、已经退了的，不能因为这一次被拒就记成失败（记成失败有人改「线下已退」就是退两次）
        const seen = await lookupRefund(e);
        if (!seen.found) {
          const why = st !== null ? r.errmsg || `通联返回 ${st}` : r.retmsg || r.retcode || '没有说明';
          return { status: 'failed', error: `通联没有受理这笔退款：${why.slice(0, 140)}` };
        }
        // 这个编号上一次明确失败了（失败的编号通联不让再用）：换下一个编号重发；别的（已退、退款中、撤销异常）照通联那边的结果
        if (!(seen.result.status === 'failed' && seen.retryable)) return seen.result;
      }
      return { status: 'failed', error: `已经换编号重试了 ${ALLINPAY_REFUND_MAX_RETRY} 次都没退成：请到通联商户后台退，再登记「线下已退」` };
    },
  };
}
