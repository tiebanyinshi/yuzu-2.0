/**
 * 各工作台刷手牌、敲手牌共用的判断与那几句话（纯逻辑，不依赖 React 与 DOM）：像不像读卡器打进来的、刷卡没有读、这张牌为什么用不了。
 * 认刷卡本身在 deskCard.ts。
 */
import { normalizeTagCode, TAG_CODE_PATTERN } from '@shared/frontdesk';
import { CARD_UID_PATTERN, normalizeCardUid } from '@shared/frontdesk-risk';

/** 要用字写的（原因、备注、内容）像不像读卡器打进来的（牌号或芯片号：只有字母数字、没有别的字）——慢的读卡器认不出来时防着当原因记下 */
export function looksLikeScan(raw: string): boolean {
  const t = raw.trim();
  return TAG_CODE_PATTERN.test(normalizeTagCode(t)) || (/^[0-9A-Za-z:\-\s]+$/.test(t) && /\d/.test(t) && CARD_UID_PATTERN.test(normalizeCardUid(t)));
}

/** 问的不是手牌（项目、房号、金额、原因、日期……）时滴卡：不读，只提示这一句 */
export const swipePaused = (title: string) => `正在「${title}」这一步，刷卡没有读，卡号也没有打进框里；先回车或 Esc 结束这一步再刷`;

/** 按芯片号查到的牌（只看这几样） */
interface FoundTag {
  state: string;
  tag: { code: string; lockReason?: string | null };
}
/** 要有在店的客人才能做 what（登记进餐、点单、当主牌）：能做为 null，不能做写原因 */
export function tagBlocked({ state, tag }: FoundTag, what: string): string | null {
  if (state === 'in_use') return null;
  if (state === 'inactive') return `手牌 ${tag.code} 已停用，不能${what}`;
  return `手牌 ${tag.code} ${state === 'locked' ? `已锁定（${tag.lockReason ?? '原因未填'}），` : ''}现在没有在店的客人，不能${what}`;
}

/** 这张牌没有在店的来访时写的原因 */
export function noGuestReason({ state, tag }: FoundTag): string {
  if (state === 'inactive') return `手牌 ${tag.code} 已停用，没有在店的客人`;
  if (state === 'locked') return `手牌 ${tag.code} 已锁定（${tag.lockReason ?? '原因未填'}），没有在店的客人`;
  return `手牌 ${tag.code} 没有在店的客人（还没发出去：先在发卡台接待发牌）`;
}
