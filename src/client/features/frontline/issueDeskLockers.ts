/**
 * 发卡台：这一单里的柜有什么要当面说一声的（试营业前排查，2026-12-31）。只提示，不拦发牌：
 *   · 还没打扫的——打扫过的不够用、或者店员自己点了那一张；
 *   · 锁报「离线」的——泰格网关掉线时整店都是，好柜不够就按应急发。
 */
import { isPlaceholderTag, type BoardTag } from '@shared/frontdesk';
import { lockerHealth } from '@shared/lockers';

// 手牌板轮询中断时，缓存里的故障也会过期。缺报不拦分牌，保留原回报给接待单提示试锁。
export function currentIssueTags(tags: readonly BoardTag[], now: number): BoardTag[] {
  return tags
    .filter((t) => !isPlaceholderTag(t.code))
    .map((t) => {
      if (!t.lockerFault || !t.lockerReport) return t;
      const health = lockerHealth(true, t.lockerReport, now);
      return health === 'stale' || health === 'missing' ? { ...t, lockerFault: null } : t;
    });
}

const SHOWN = 3;
/** 「A8060、A8061」；多的写「A8060、A8061、A8062 等 5 个柜」 */
const codesText = (codes: readonly string[]) => (codes.length > SHOWN ? `${codes.slice(0, SHOWN).join('、')} 等 ${codes.length} 个柜` : `${codes.join('、')} `);

export function dirtyTagsText(tags: readonly Pick<BoardTag, 'code' | 'needsCleaning'>[]): string | null {
  const codes = tags.filter((t) => t.needsCleaning).map((t) => t.code);
  return codes.length ? `${codesText(codes)}还没打扫` : null;
}

export function offlineTagsText(tags: readonly Pick<BoardTag, 'code' | 'lockerFault'>[]): string | null {
  const codes = tags.filter((t) => t.lockerFault === 'comm_fault').map((t) => t.code);
  return codes.length ? `${codesText(codes)}锁离线，按应急发：发给客人前先确认柜锁打得开，或安排工作人员协助` : null;
}

/** 未配置同步的店不报整店缺报；缺报不影响自动分配或人工应急。 */
export function unconfirmedTagsText(tags: readonly Pick<BoardTag, 'code' | 'lockerReport'>[], now: number): string | null {
  const codes = tags
    .filter((t) => {
      const health = lockerHealth(!!t.lockerReport, t.lockerReport, now);
      return health === 'missing' || health === 'stale';
    })
    .map((t) => t.code);
  return codes.length ? `${codesText(codes)}锁况不明，发牌前请先试锁` : null;
}
