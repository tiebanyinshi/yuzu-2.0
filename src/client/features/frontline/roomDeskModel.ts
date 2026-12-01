/**
 * 前端线第二波：房态新版（RoomDeskPage）用到的、不带界面的小工具。
 * 规矩都是柚子现有的（看板字段见 src/shared/room-center.ts），这里只做页面上的挑选与写法。
 */
import { tierPrice, type PriceTier } from '@shared/catalog';
import type { BoardTechnician } from '@shared/clockroom';
import { TAG_CODE_PATTERN, normalizeTagCode } from '@shared/frontdesk';
import type { TagCardFound } from '@shared/frontdesk-risk';
import { isLobbyBusinessType, type RoomCard, type RoomGuestView, type RoomSessionView } from '@shared/room-center';
import { spaceLabel } from '@shared/spaces';
import { canServe, gradeLabel, tierFor, type TechnicianRules } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { SWIPE_SLOW_GAP_MS } from './deskCard';
import type { Ask, useAsk } from './deskKit';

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

// ── 认刷卡（需求方 2026-12-01：敲手牌号的地方都认刷卡，共用部件 deskCard.ts） ──

/**
 * 就地问的是手牌号（大厅开单的一行、包房开单、客房入住、补单、到房核对）：问的时候记在这里，页面的认刷卡看到它就把滴到的牌号填进去。
 * used：这一次里前面已经用了的手牌（大厅开单前面几行），再滴不读，只提示「本次已刷」。
 * 一个页面同时只问一句，记一份就够；对上标题、说明才算（问句被别的问句顶掉时不会认错）
 */
export type TagAsk = { title: string; prompt: string; used: readonly string[] };
export const roomTagAsk: { current: TagAsk | null } = { current: null };

/** 问一句手牌号（同 kit.askFor；另记下「问的是手牌」，滴卡时填进去） */
export async function askTag(kit: ReturnType<typeof useAsk>, a: Omit<Ask, 'resolve'>, used: readonly string[] = []): Promise<string | null> {
  const mark: TagAsk = { title: a.title, prompt: a.prompt, used };
  roomTagAsk.current = mark;
  try {
    return await kit.askFor(a);
  } finally {
    if (roomTagAsk.current === mark) roomTagAsk.current = null;
  }
}

/** 现在问的是不是手牌号 */
export const tagAskOf = (ask: Pick<Ask, 'title' | 'prompt'> | null): TagAsk | null => {
  const t = roomTagAsk.current;
  return ask && t && ask.title === t.title && ask.prompt === t.prompt ? t : null;
};

/**
 * 选项里列的是几位客人 / 几个钟（label 以「手牌 牌号」开头：几位客人先问是哪一位、几个钟先问是哪一个；
 * 输入框里敲的对上几样时 label 是「手牌 · 手牌 牌号」）时，滴到的牌对上哪几项；不是这种问句为 undefined。
 * 一张牌对上几项（同一位客人的几个钟）由页面让人按数字键选
 */
export function tagOptionsOf(ask: Pick<Ask, 'options'> | null, code: string): { value: string }[] | undefined {
  const opts = ask?.options ?? [];
  const tagged = opts.map((o) => ({ o, tag: /^(?:手牌 · )?手牌 (\S+)/.exec(o.label)?.[1] ?? null })).filter((x) => x.tag !== null && x.tag !== '·');
  if (!tagged.length) return undefined;
  return tagged.filter((x) => x.tag === code).map((x) => x.o);
}

/** 按芯片号查到的牌在房态能不能用：要有在店的客人（房态只给在店的客人安排、挂账）；能用为 null */
export function roomCardProblem(f: TagCardFound): string | null {
  if (f.visit) return null;
  const code = f.tag.code;
  if (f.state === 'inactive') return `手牌 ${code} 已停用，没有在店的客人`;
  if (f.state === 'locked') return `手牌 ${code} 已锁定（${f.tag.lockReason ?? '原因未填'}），没有在店的客人`;
  return `手牌 ${code} 没有在店的客人（还没发出去：先在发卡台接待发牌）`;
}

/** 滴卡没读时给的那句话（问的不是手牌的问句：项目、房号、金额、原因……） */
export const swipePaused = (title: string) => `正在「${title}」这一步，刷卡没有读，卡号也没有打进框里；先回车或 Esc 结束这一步再刷`;

/**
 * 数字键选项先等一下再选：键盘式读卡器打卡号时前三个字（慢的读卡器整串）会先进页面，就地问一句有选项时 1–9 是选哪一项——
 * 卡号以 1–9 开头就会把选项按下去。等这么久里又来了字（读卡器的下一个字、读卡器的回车）这一下就不算；人按一个数字键只是晚一点点才选。
 * 要比 deskCard 认慢读卡器的字间隔（SWIPE_SLOW_GAP_MS，120 毫秒；房态页用的就是它）长出一截：认得出的读卡器下一个字一定在这之前到。
 * 比它还慢的读卡器整串都不算刷卡（同人手敲），第一个数字照样选中那一项
 */
export const DIGIT_HOLD_MS = SWIPE_SLOW_GAP_MS + 30;
export function createDigitHold(ms = DIGIT_HOLD_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let run: (() => void) | null = null;
  const take = () => {
    clearTimeout(timer);
    timer = undefined;
    const r = run;
    run = null;
    return r;
  };
  return {
    /** 等 ms 再做 fn（替掉还没做的那一下） */
    defer(fn: () => void) {
      take();
      run = fn;
      timer = setTimeout(() => take()?.(), ms);
    },
    /** 不做了（是读卡器的字） */
    cancel() {
      take();
    },
    /** 马上做（人接着按了回车） */
    flush() {
      take()?.();
    },
    pending: () => run !== null,
  };
}
