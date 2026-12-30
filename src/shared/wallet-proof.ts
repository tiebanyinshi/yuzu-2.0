// 储值付款的当场凭证（亮会员码结账，店主 2026-12-30 LM1–LM14；docs/CASHIER_REVAMP.md 第 22 节）。
// 后台打开「储值付款要当场凭证」（frontdesk_rules.walletProofRequired）以后，用储值付款先换一张一次性的凭证：
//   · mp_code：扫客人小程序的会员码——免消费密码（LM1）；
//   · card：刷实体会员卡——设了消费密码的照旧要输（LM2、LM8）；
//   · grant：客人没带手机也没带卡，值班经理核对手机后 4 位当场授权（LM2、LM7）——设了消费密码的照旧要输，进日报。
// 凭证认会员、签发的收银员与门店，WALLET_PROOF_TTL_MINUTES 分钟内有效，入账时与扣款同一个事务核销，一张只能用在一笔上。

export const WALLET_PROOF_VIAS = ['mp_code', 'card', 'grant'] as const;
export type WalletProofVia = (typeof WALLET_PROOF_VIAS)[number];
export const WALLET_PROOF_VIA_LABELS: Record<WalletProofVia, string> = {
  mp_code: '扫小程序会员码',
  card: '刷会员卡',
  grant: '值班经理授权',
};

/** 凭证几分钟内有效（与当场授权一样） */
export const WALLET_PROOF_TTL_MINUTES = 5;

/** 这种凭证之后还要不要输消费密码（会员设了的话）：只有扫会员码的不用（LM1、LM8） */
export const walletProofSkipsPin = (via: WalletProofVia) => via === 'mp_code';

/** 换到的凭证（POST /api/frontdesk/wallet-proofs） */
export interface WalletProof {
  id: string;
  memberId: number;
  memberName: string;
  via: WalletProofVia;
  expiresAt: string;
  /** 入账时还要带消费密码：会员设了密码、而且不是扫会员码换的 */
  pinRequired: boolean;
}

/**
 * 换凭证的请求。id 是页面生成的操作编号：同一个编号、同样的内容重提拿回同一张。
 * memberId 是要扣的那位会员：带了就核对会员码、卡是不是这一位的（不是的拒绝，会员码不算用过）
 */
export type WalletProofRequest =
  | { id: string; via: 'mp_code'; code: string; memberId?: number }
  | { id: string; via: 'card'; cardNo: string; memberId?: number }
  | { id: string; via: 'grant'; memberId: number; grantId: string; phoneLast4: string };

/** 页面收之前问的一句（GET /api/frontdesk/wallet-proofs/state）：要不要当场凭证；手里那张（上一笔被拒时留下的）还能不能接着用 */
export interface WalletProofState {
  /** 后台「储值付款要当场凭证」开没开 */
  required: boolean;
  memberId: number;
  memberName: string;
  /** 带来的那张还能用（没用过、没过期、是这位收银员给这位会员换的）就原样返回，否则 null */
  proof: WalletProof | null;
}

/** 储值付款随请求带的两样（都不进请求摘要、不存进「结果待确认」记录）：消费密码（CX61）、当场凭证编号 */
export interface WalletAuth {
  pin?: string;
  proofId?: string;
}

/** 敲进来的是不是手机后 4 位（都没带时请值班经理授权，LM2）：4 位数字，或整个 11 位手机号 */
export function phoneLast4Of(raw: string): string | null {
  const s = raw.replace(/[\s-]/g, '');
  return /^\d{4}$/.test(s) || /^1\d{10}$/.test(s) ? s.slice(-4) : null;
}
