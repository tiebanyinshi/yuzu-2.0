/**
 * 备用金框里来了一个回车：是人敲完备用金要开班，还是读卡器打完一张卡（试营业前排查，2026-12-31，front3-3）。
 *   code = 识别器认出来的那一串（deskCard.ts 的 createSwipeRecognizer）；before = 这一串开头时框里的字；value = 现在框里的字。
 * 卡号只在整串都认出来时才交出去（从空框打起）：框里原来就有字的，分不清那是先敲的备用金还是同一张卡的前半截
 * （读卡器中间顿了一下就断成两串），这时交出去会登记成半截卡号，留着前半截又会当成备用金——都不要，清空请人重来。
 * 没认出来但有 8 位以上的也一样：备用金不会有千万，是断开的卡号，不开班。
 */
export type CashEnter = { kind: 'start' } | { kind: 'card'; code: string } | { kind: 'unread' };

const CARD_DIGITS = 8;

export function cashEnter({ code, before, value }: { code: string | null; before: string; value: string }): CashEnter {
  if (code !== null) return before.trim() === '' ? { kind: 'card', code } : { kind: 'unread' };
  const whole = value.replace(/[,，\s]/g, '').split(/[.．。]/)[0] ?? '';
  return whole.length >= CARD_DIGITS ? { kind: 'unread' } : { kind: 'start' };
}
