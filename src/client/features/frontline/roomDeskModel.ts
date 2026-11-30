/**
 * 前端线第二波：房态新版（RoomDeskPage）用到的、不带界面的小工具。
 * 规矩都是柚子现有的（看板字段见 src/shared/room-center.ts），这里只做页面上的挑选与写法。
 */
import { tierPrice, type PriceTier } from '@shared/catalog';
import type { BoardTechnician } from '@shared/clockroom';
import { TAG_CODE_PATTERN, normalizeTagCode } from '@shared/frontdesk';
import { isLobbyBusinessType, type RoomCard, type RoomGuestView, type RoomSessionView } from '@shared/room-center';
import { spaceLabel } from '@shared/spaces';
import { canServe, gradeLabel, tierFor, type TechnicianRules } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';

/** 房态页的 F 键（照 demo 的键位）。st：ok 已接上；todo 柚子有现成接口、后面几批接；wait 还没有接口（暂未开放） */
export type DeskKey = { key: string; name: string; st: 'ok' | 'todo' | 'wait' };

/** 派了钟多久还没到房算超时（分钟）：跟钟房统一（店主 2026-11-28 给钟房定的 5 分钟；需求方 2026-11-30 同意按默认做） */
export const LATE_ARRIVE_MINUTES = 5;
/** 待清多久标红（分钟）：demo 的数，柚子后台没有这一项（RM-10 备注：可以补进柚子） */
export const DIRTY_LATE_MINUTES = 15;

export const roomName = (r: Pick<RoomCard, 'code' | 'name'>) => spaceLabel(r.code, r.name);
export const techLabel = (t: Pick<BoardTechnician, 'techNo' | 'name'>) => `${t.techNo} 号 ${t.name}`;

/** 像不像手牌号（柚子的手牌：1～2 个字母加 1～5 位数字，src/shared/frontdesk.ts） */
export const tagLike = (s: string) => TAG_CODE_PATTERN.test(normalizeTagCode(s));

/** 技师服务的房间、休息大厅的床位（能在这里登记项目的空间） */
export const isServiceRoom = (r: RoomCard) => r.spaceId !== null && (r.kind === 'service' || (r.kind === 'hall' && isLobbyBusinessType(r.businessType)));
/** 能安排项目、而且现在空着的（已预订的也能排，照柚子现在的规矩） */
export const canHost = (r: RoomCard) => isServiceRoom(r) && (r.status === 'free' || r.status === 'booked');

/** 房里的钟单，带是哪位客人的 */
export type GuestSession = { g: RoomGuestView; s: RoomSessionView };
export const sessionsOf = (r: RoomCard): GuestSession[] => r.guests.flatMap((g) => g.sessions.map((s) => ({ g, s })));
/** 还没做完的（待上钟、在钟上） */
export const openSessionsOf = (r: RoomCard): GuestSession[] => sessionsOf(r).filter((x) => x.s.status !== 'done');
/** 候排的客人（先开房、还没排技师） */
export const awaitingOf = (r: RoomCard) => r.guests.filter((g) => !!g.pending && g.registrationId !== null);

/** 已经过了几分钟 */
export const minutesSince = (iso: string, now: number) => Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));

/** 一张钟单的写法（照 demo：「07 号 · 剩 25 分钟」「07 号 · 下钟超时 5 分钟」「已派 07 号，3 分钟还没上钟」） */
export function sessionText(s: RoomSessionView, now: number, dispatchedAt: string | null): { text: string; late: boolean } {
  if (s.status === 'done') return { text: `${s.techNo} 号 · 已下钟`, late: false };
  if (s.status === 'serving') {
    if (!s.plannedEnd) return { text: `${s.techNo} 号 · 在钟上`, late: false };
    const left = Math.round((new Date(s.plannedEnd).getTime() - now) / 60_000);
    return left >= 0 ? { text: `${s.techNo} 号 · 剩 ${left} 分钟`, late: false } : { text: `${s.techNo} 号 · 下钟超时 ${-left} 分钟`, late: true };
  }
  const waited = dispatchedAt ? minutesSince(dispatchedAt, now) : null;
  const what = s.needsTagCheck ? '还没到房核对' : '还没上钟';
  return { text: waited === null ? `已派 ${s.techNo} 号，${what}` : `已派 ${s.techNo} 号，${waited} 分钟${what}`, late: waited !== null && waited >= LATE_ARRIVE_MINUTES };
}

/** 卡片要不要标「下钟超时」：服务中的钟过了计划下钟时刻 */
export const overdueOf = (r: RoomCard, now: number) => openSessionsOf(r).some(({ s }) => s.status === 'serving' && !!s.plannedEnd && new Date(s.plannedEnd).getTime() < now);

/** 输入框里的一样东西，按空格、逗号拆开；全角转半角由各查询自己做 */
export const splitTokens = (raw: string) =>
  raw
    .trim()
    .split(/[\s,，]+/)
    .filter(Boolean);

// ── 技师与价钱：算法照柚子的登记框（room-center/RegisterDialog.tsx、AwaitDialogs.tsx），后端还会再核一遍 ──

/** 能派的技师：在用、没停牌、在牌上或暂离（点钟能点在钟上的，要等钟） */
export const dispatchable = (t: BoardTechnician) => t.active && !t.suspendedAt && (t.state === 'on' || t.state === 'rest');
export const byTechNo = (a: BoardTechnician, b: BoardTechnician) => Number(a.techNo) - Number(b.techNo) || a.techNo.localeCompare(b.techNo);

/** 双价项目（价目表上只有专业价、资深价两档） */
export const isDual = (item: ServiceItem) => !!item.catalogCategory && item.prices.length === 2 && item.prices.every((p) => p.tier === 'professional' || p.tier === 'premium');

/** 这位技师做不了的原因；做得了为 null */
export function cantServe(t: BoardTechnician, item: ServiceItem | null, rules: TechnicianRules | undefined, dualTier: PriceTier | null): string | null {
  if (!item || !rules) return null;
  const why = canServe(t, item, rules.tierByGrade);
  if (why) return why;
  return isDual(item) && rules.tierByGrade && item.prices.length > 1 && dualTier && t.grade !== dualTier ? `是${gradeLabel(t.grade)}，做不了这一档` : null;
}

/** 轮钟的队：在牌上、空闲、能做这个项目的，按排位；第一位就是该派的 */
export const rotationQueue = (techs: BoardTechnician[], item: ServiceItem | null, rules: TechnicianRules | undefined, dualTier: PriceTier | null) =>
  techs.filter((t) => t.state === 'on' && !t.busy && !t.suspendedAt && !cantServe(t, item, rules, dualTier)).sort((a, b) => a.position! - b.position!);

/** 这一钟按哪一档、单价多少（分）；价格跟技师等级时档次由技师定，提交时不带档次 */
export function priceFor(item: ServiceItem, tech: BoardTechnician | null, rules: TechnicianRules | undefined, picked: PriceTier | null) {
  const dual = isDual(item);
  const byGrade = !!rules?.tierByGrade && item.prices.length > 1;
  const base = picked ?? (dual ? 'professional' : item.prices[0]!.tier);
  const tier: PriceTier = dual ? base : tech && rules ? tierFor(tech, item, base, rules.tierByGrade) : base;
  return { tier, unit: tierPrice(item.prices, tier), sendTier: byGrade && !dual ? undefined : tier };
}
