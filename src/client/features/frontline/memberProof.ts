// 敲进来、扫进来的是哪一种会员凭证（收银台改版 CX60）：挂会员、当场办卡、储值付款的当场凭证（亮会员码结账）共用。
import { MEMBER_CARD_RE, normalizeCardNo } from '@shared/member-cards';
import { MP_CODE } from '@shared/mp';

/** 敲进来的是什么：小程序会员码、手机号、像卡号的、别的（名字） */
export function memberProofOf(raw: string): { kind: 'mp_code'; code: string } | { kind: 'phone'; phone: string } | { kind: 'card'; cardNo: string } | { kind: 'other' } {
  const s = raw.replace(/[\s-]/g, '');
  if (MP_CODE.test(s)) return { kind: 'mp_code', code: s };
  if (/^1\d{10}$/.test(s)) return { kind: 'phone', phone: s };
  const card = normalizeCardNo(raw);
  if (MEMBER_CARD_RE.test(card)) return { kind: 'card', cardNo: card };
  return { kind: 'other' };
}
