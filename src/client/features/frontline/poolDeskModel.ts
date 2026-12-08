/**
 * 前端线第三波：泡池新版的纯逻辑（分队、轮到谁、项目、价钱、排位规则那一句）。页面在 PoolDeskPage.tsx，右栏在 poolDeskSide.tsx。
 *
 * 需求方 2026-12-01 定（docs/FRONTLINE_POOL.md「需求方定的」）：
 *   1 A 泡池技师单独一队用柚子现成的「技师类型」：门店后台建「搓背·男汤」「搓背·女汤」，这一页按类型分队——
 *       类型名里带「男汤」的是男汤的一队，带「女汤」的是女汤的一队（一边可以有几队，各排各的，服务端 queueOrderOfKind 也是按类型排）；
 *   3 C 「点钟不动牌」是全店钟房规则的一项设置，要店主确认，这一页不改设置：照服务端现在的规则排位、只把规则写出来；
 *   5 C 价目表里建「泡池」分类、每项一个价，输首字母选。
 *
 * 店主 2026-12-02 新老页面合并（docs/FRONTLINE_MERGE.md 第 3 节「泡池」）改掉了两处：
 *   · 项目不再只列「泡池」分类：价目表里「需要技师」的项目都能下（同旧版，服务端派钟也只收需要技师的），「泡池」分类排在前面；
 *   · 男汤 / 女汤是两个常驻的按钮，不靠技师类型推：每一边下面是这一边的几队（poolStops 排成 Tab 轮着走的一串）。
 */
import { AFTER_DESIGNATED_LABELS, AFTER_ROTATION_LABELS, designatedToEndAt, type BoardSession, type BoardTechnician, type ClockroomRules } from '@shared/clockroom';
import { tierPrice, type PriceTier } from '@shared/catalog';
import { matchesQuery, normalizeQuery } from '@shared/pinyin-initials';
import type { PoolSide } from '@shared/pool';
import { canServe, tierFor, type CallType } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';

/** 价目表里泡池项目的分类名（需求方 5 C） */
export const POOL_CATEGORY = '泡池';
/** 「刚刚」角标留多久（照休闲娱乐：原型 wkLast 2 分钟） */
export const JUST_MS = 2 * 60_000;

/** 一队：一个技师类型，属于男汤或女汤 */
export interface PoolQueue {
  kind: string;
  side: PoolSide;
}

/** 技师类型属于哪一边：名字里带「女汤」的是女汤，带「男汤」的是男汤；都不带的不是泡池的队 */
export function sideOfKind(kind: string): PoolSide | null {
  const k = kind.trim();
  if (k.includes('女汤')) return 'female';
  if (k.includes('男汤')) return 'male';
  return null;
}

/** 泡池的几队：门店的技师类型清单与在职技师身上的类型里，名字带「男汤」「女汤」的；男汤在前 */
export function poolQueues(kinds: readonly string[], techs: readonly Pick<BoardTechnician, 'kind' | 'active'>[]): PoolQueue[] {
  const names = new Set<string>();
  for (const k of kinds) if (k.trim()) names.add(k.trim());
  for (const t of techs) if (t.active && t.kind.trim()) names.add(t.kind.trim());
  return [...names]
    .map((kind) => ({ kind, side: sideOfKind(kind) }))
    .filter((q): q is PoolQueue => q.side !== null)
    .sort((a, b) => (a.side === b.side ? a.kind.localeCompare(b.kind, 'zh-CN') : a.side === 'male' ? -1 : 1));
}

/** 工号的先后（同服务端名册的排法）：数字工号在前、按数值；其余先短后长，再按字母（C4 在 C10 前面） */
const byTechNo = (a: string, b: string) => {
  const [nx, ny] = [/^\d+$/.test(a), /^\d+$/.test(b)];
  if (nx && ny) return Number(a) - Number(b) || a.localeCompare(b);
  if (nx !== ny) return nx ? -1 : 1;
  return a.length - b.length || a.localeCompare(b);
};

/** 这一队的在职技师：在排位里的按排位在前，不在排位里的（暂离、没上牌、休假）按工号排在后面 */
export function queueTechs<T extends Pick<BoardTechnician, 'kind' | 'active' | 'position' | 'techNo'>>(techs: readonly T[], kind: string): T[] {
  return techs.filter((t) => t.active && t.kind.trim() === kind).sort((a, b) => (a.position ?? 9999) - (b.position ?? 9999) || byTechNo(a.techNo, b.techNo));
}

type FreeTech = Pick<BoardTechnician, 'state' | 'busy' | 'suspendedAt' | 'booking'> & Partial<Pick<BoardTechnician, 'listed'>>;
/** 空闲、能接轮钟：在岗、挂了牌（1205-10）、手上没钟、没停牌、没有到了锁定时间的预约（服务端轮钟也这样排除） */
export const isFree = (t: FreeTech) => t.state === 'on' && t.listed !== false && !t.busy && !t.suspendedAt && !t.booking?.locked;

/**
 * 轮到谁（第三步直接回车按轮钟派给他）：这一队排位里第一位空闲、会做这个项目的。
 * 和服务端派轮钟的核对同一个算法（clockroom.ts：同工种、在岗、不在钟上、没停牌、没约、canServe），轮不到的服务端会拦下并说该派谁
 */
export function rotationPick<T extends Pick<BoardTechnician, 'position' | 'skills' | 'skillItems' | 'grade' | 'active'> & FreeTech>(
  list: readonly T[],
  item: Pick<ServiceItem, 'id' | 'category' | 'prices'> | null,
  tierByGrade: boolean,
): T | null {
  return [...list].filter((t) => t.position !== null && isFree(t) && (!item || !canServe(t, item, tierByGrade))).sort((a, b) => a.position! - b.position!)[0] ?? null;
}

/** 这一项是不是价目表「泡池」分类的（项目的分类或价目表分类叫「泡池」） */
export const isPoolCategory = (i: Pick<ServiceItem, 'category' | 'catalogCategory'>) => i.category.trim() === POOL_CATEGORY || i.catalogCategory?.name.trim() === POOL_CATEGORY;

/**
 * 这一边能下的项目：在用、价目表里「需要技师」、性别不限或同性别（同旧版泡池；服务端派钟碰到不需要技师的会拒绝）。
 * 「泡池」分类的排在前面（需求方 5 C 的意思留着：首字母提示、点选的按钮先列泡池项目），其余照价目表原来的先后
 */
export function poolItems(items: readonly ServiceItem[], side: PoolSide): ServiceItem[] {
  const list = items.filter((i) => i.active && i.technicianRequired && (!i.gender || i.gender === side));
  return [...list.filter(isPoolCategory), ...list.filter((i) => !isPoolCategory(i))];
}

/** Tab 轮着走的一站：一边的一队；那一边没有泡池的队时就是那一边本身（kind 为 null） */
export interface PoolStop {
  side: PoolSide;
  kind: string | null;
}
/** 男汤、女汤各自的队排平成一串（男汤在前）：两边各一队时 Tab 就是男汤 ↔ 女汤；没建类型时 Tab 也能换边 */
export function poolStops(queues: readonly PoolQueue[]): PoolStop[] {
  return (['male', 'female'] as const).flatMap((side): PoolStop[] => {
    const mine = queues.filter((q) => q.side === side);
    return mine.length ? mine.map((q) => ({ side, kind: q.kind })) : [{ side, kind: null }];
  });
}
/** 从现在这一站往前（delta 1）或往后（-1）走一站 */
export function nextStop(stops: readonly PoolStop[], at: PoolStop, delta: number): PoolStop {
  const i = Math.max(
    0,
    stops.findIndex((s) => s.side === at.side && s.kind === at.kind),
  );
  return stops[(i + delta + stops.length) % stops.length] ?? at;
}

/** 敲的字对上哪几项：名字完全一样的先；再按名字、拼音首字母、价目表编号（cb → 搓背） */
export function matchItems(raw: string, items: readonly ServiceItem[]): ServiceItem[] {
  const q = normalizeQuery(raw);
  if (!q) return [];
  const exact = items.filter((i) => normalizeQuery(i.name) === q);
  if (exact.length) return exact;
  return items.filter((i) => matchesQuery(q, [i.name, i.catalogCode ?? '']));
}

/** 这一项要不要先问价格档：价格不跟技师等级、又有几档价（每项一个价的不问，需求方 5 C） */
export const needsTier = (item: Pick<ServiceItem, 'prices'>, tierByGrade: boolean) => !tierByGrade && item.prices.length > 1;

/**
 * 这一钟按哪一档、多少钱（分），照旧版泡池页：价格跟技师等级、项目分档时由技师定档，提交时不带档次（服务端按技师等级算）；
 * 否则用问过的那一档（没问过的取第一档）
 */
export function poolPrice(item: Pick<ServiceItem, 'prices'>, tech: Pick<BoardTechnician, 'grade'> | null, tierByGrade: boolean, picked: PriceTier | null) {
  const base = picked && item.prices.some((p) => p.tier === picked) ? picked : item.prices[0]!.tier;
  const tier = tech ? tierFor(tech, item, base, tierByGrade) : base;
  return { tier, unit: tierPrice(item.prices, tier), sendTier: tierByGrade && item.prices.length > 1 ? undefined : tier };
}

/** 还要几分钟（负数是超时了几分钟）；没有计划下钟时刻的为 null */
export function minutesLeft(s: Pick<BoardSession, 'plannedEnd'> | null, now: number): number | null {
  if (!s?.plannedEnd) return null;
  return Math.ceil((new Date(s.plannedEnd).getTime() - now) / 60_000);
}

/** 这一页上方写的钟房规则（全店一条，服务端排位照它；需求方 3 C：改「点钟不动牌」要店主确认后在后台改） */
export const ruleText = (r: ClockroomRules) => `轮钟${AFTER_ROTATION_LABELS[r.afterRotation]} · ${AFTER_DESIGNATED_LABELS[r.afterDesignated]}`;

/** 派完以后排位怎么动（照服务端现在的钟房规则说一句） */
export function afterDispatchText(call: CallType, r: ClockroomRules): string {
  if (call === 'rotation') return r.afterRotation === 'dispatch' ? '轮钟，排到末尾' : '轮钟，下钟后排到末尾';
  if (r.afterDesignated === 'rotation') return r.afterRotation === 'dispatch' ? '点钟，与轮钟一样排到末尾' : '点钟，与轮钟一样下钟后排到末尾';
  if (r.afterDesignated === 'keep') return '点钟，排位不动';
  if (r.afterDesignated === 'end') return '点钟，排到末尾';
  if (r.afterDesignated === 'passed') return '点钟，点钟期间轮到就排到末尾';
  return '点钟，下钟后排到末尾';
}

/** 下钟以后排位怎么动 */
export function afterFinishText(call: CallType, r: ClockroomRules): string {
  if (call === 'rotation') return r.afterRotation === 'finish' ? '排到末尾' : '排位照旧（派钟时已经排到末尾）';
  const at = designatedToEndAt(r);
  if (at === 'finish') return '点钟下钟，排到末尾';
  return at === 'dispatch' ? '排位照旧（派钟时已经排到末尾）' : '排位按钟房规则不动';
}

/** 敲的是不是工号：#C1、c1（工号是 1–6 位数字或字母）；返回大写的工号 */
export function techNoOf(raw: string): string | null {
  const m = /^#?([0-9A-Za-z]{1,6})$/.exec(raw.trim());
  return m ? m[1]!.toUpperCase() : null;
}
