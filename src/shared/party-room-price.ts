// 轰趴房按价目表计房费（店主 2026-12-11，主线交接「附 3」；docs/CRM_ROOM_FLOW.md 第 40 节，PENDING_DECISIONS RF48–RF50 待确认）：
// 开单即占用的房间，在当前生效的价目表「轰趴房」那一行里写了房号的，结束使用时按这间房的几档（6 小时、12 小时、包天……）算房费。
// 页面估算与结束时记账同一个算法（这里），服务端在 usages.ts 记账、room-price.ts 找这间房的几档。
// 口径（模拟默认值，待店主确认）：
//   · 用了多久：开单到结束，过了宽限（与房态中心「按导入的房间价格」同一个宽限）才往下一档走；
//   · 落到哪一档：盖得住这段时间的几档里收最便宜的一档（价目表里 12 小时比 6 小时还便宜的，6 小时内也只收 12 小时那一档的价）；
//   · 超出最长的一档：按最长的一档一档一档收，剩下的零头再按盖得住它的最便宜一档收；
//   · 包天：算 24 小时（1440 分钟），与别的档一起比。

/** 包天按多少分钟算（待确认 RF50） */
export const PARTY_ROOM_DAY_MINUTES = 1440;

/** 一档：「70平 6小时」¥2999 含 360 分钟 */
export interface PartyRoomTier {
  label: string;
  minutes: number;
  priceCents: number;
}

/** 页面估算用：这间房对上的价目表那一行与它的几档、宽限 */
export interface PartyRoomPriceView {
  /** 价目表那一行的名字（「轰趴房」） */
  name: string;
  tiers: PartyRoomTier[];
  graceMinutes: number;
}

export interface PartyRoomFeePart {
  label: string;
  minutes: number;
  priceCents: number;
  count: number;
}

export interface PartyRoomFee {
  /** 应收（分） */
  amount: number;
  /** 实际用了多少分钟 */
  usedMinutes: number;
  /** 扣掉宽限以后按多少分钟落档 */
  billableMinutes: number;
  /** 收了哪几档、各几次（超出最长一档的才有两样） */
  parts: PartyRoomFeePart[];
  /** 这几档一共含多少分钟 */
  chargedMinutes: number;
}

/** 能用来算的几档：分钟、价都是正整数 */
export function usableTiers(tiers: readonly PartyRoomTier[]): PartyRoomTier[] {
  return tiers.filter((t) => Number.isInteger(t.minutes) && t.minutes > 0 && Number.isInteger(t.priceCents) && t.priceCents > 0);
}

/** 盖得住 m 分钟的几档里最便宜的一档（一样便宜的取时长短的）；一档都盖不住为 null */
function cheapestCovering(tiers: readonly PartyRoomTier[], m: number): PartyRoomTier | null {
  let best: PartyRoomTier | null = null;
  for (const t of tiers) {
    if (t.minutes < m) continue;
    if (!best || t.priceCents < best.priceCents || (t.priceCents === best.priceCents && t.minutes < best.minutes)) best = t;
  }
  return best;
}

/** 用了 usedMinutes 分钟（宽限 graceMinutes）按这几档收多少；没有能用的档为 null */
export function partyRoomFee(tiers: readonly PartyRoomTier[], usedMinutes: number, graceMinutes: number): PartyRoomFee | null {
  const list = usableTiers(tiers);
  if (!list.length) return null;
  const used = Math.max(0, Math.floor(usedMinutes));
  const billable = Math.max(0, used - Math.max(0, Math.floor(graceMinutes)));
  const longest = Math.max(...list.map((t) => t.minutes));
  const parts: PartyRoomFeePart[] = [];
  const add = (t: PartyRoomTier, count: number) => {
    const same = parts.find((p) => p.label === t.label && p.minutes === t.minutes && p.priceCents === t.priceCents);
    if (same) same.count += count;
    else parts.push({ label: t.label, minutes: t.minutes, priceCents: t.priceCents, count });
  };
  if (billable <= longest) {
    add(cheapestCovering(list, billable)!, 1);
  } else {
    const blocks = Math.floor(billable / longest);
    const rest = billable - blocks * longest;
    add(cheapestCovering(list, longest)!, blocks);
    if (rest > 0) add(cheapestCovering(list, rest)!, 1);
  }
  return {
    amount: parts.reduce((s, p) => s + p.priceCents * p.count, 0),
    usedMinutes: used,
    billableMinutes: billable,
    parts,
    chargedMinutes: parts.reduce((s, p) => s + p.minutes * p.count, 0),
  };
}

/** 几档怎么写给人看：「6小时 ¥2999、12小时 ¥2599、包天 ¥3999」 */
export function partyRoomPriceText(v: Pick<PartyRoomPriceView, 'tiers'>, yuan: (cents: number) => string): string {
  return usableTiers(v.tiers)
    .slice()
    .sort((a, b) => a.minutes - b.minutes || a.priceCents - b.priceCents)
    .map((t) => `${t.label} ${yuan(t.priceCents)}`)
    .join('、');
}

/** 收了哪几档：「12小时 ¥2599」「12小时 ¥2599 × 2 + 6小时 ¥2999」 */
export function partyRoomPartsText(parts: readonly PartyRoomFeePart[], yuan: (cents: number) => string): string {
  return parts.map((p) => `${p.label} ${yuan(p.priceCents)}${p.count > 1 ? ` × ${p.count}` : ''}`).join(' + ');
}
