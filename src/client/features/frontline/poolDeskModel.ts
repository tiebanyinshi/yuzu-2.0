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
 *
 * 门店 2026-12-14《泡池系统点单逻辑优化详细需求》（docs/FRONTLINE_POOL.md 第 8 节）：技师不会拼音，取消输项目首字母，
 * 改成一级「项目面板」按分类点选（poolMenu、menuGroups）→ 二级男汤 / 女汤（原页面）→ 刷手牌 → 技师 → 派钟。
 *
 * 店主 2026-12-15（docs/FRONTLINE_POOL.md 第 9 节，PENDING_DECISIONS.md PO7）：「项目里面只留助浴的项目，其余的不需要」——
 * 项目面板只列「助浴」分类（poolMenu）；SPA、足疗、头疗、康养、中医这些照旧在钟房、康美养生下单，服务端派钟不变。
 */
import { AFTER_DESIGNATED_LABELS, AFTER_ROTATION_LABELS, DEFAULT_CLOCKROOM_RULES, designatedToEndAt, type BoardSession, type BoardTechnician, type ClockroomRules } from '@shared/clockroom';
import { tierPrice, type PriceTier } from '@shared/catalog';
import { POOL_CATEGORY, type PoolSide } from '@shared/pool';
import { bookingInWay, canServe, servesItem, tierFor, type CallType } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { serverNowMs } from '../../lib/serverClock';

/** 泡池页只列这一类项目（店主 2026-12-15：只留助浴；只有「泡池」权限的服务端也按它核对） */
export const BATH_CATEGORY = POOL_CATEGORY;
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

/** 类型名里写着这些的就是助浴技师（勾了「全能」、没逐项勾助浴的也认得出来） */
const BATH_KIND_WORDS = ['助浴', '搓澡', '搓背', '泡池'];
/** 这张钟单是不是在泡池做的：助浴的项目、没进房间（服务端只给「泡池」权限看的也是这几张，server/modules/pool.ts 的 poolClockBoard） */
export const isBathSession = (s: Pick<BoardSession, 'space' | 'itemId'>, bathIds: ReadonlySet<number>) => s.space === null && bathIds.has(s.itemId);

/**
 * 没分汤的助浴技师：类型名不带「男汤」「女汤」，不属于任何一队（试营业前排查，2026-12-31：类型建成「其他」的助浴技师一上钟就从页面上消失，
 * 准备中的到不了岗、在做的下不了钟，只有记得工号才敲得出来）。单列在队的下面，不并进队里——
 * 轮钟照旧只按技师类型排（服务端 queueOrderSharing 也是），他们只能点钟；要排轮钟到「技师管理」把类型分成男汤 / 女汤。
 * 归哪一边：正在泡池做的跟着客人那一边（一定列，不看勾没勾助浴）；没在做的按技师自己的性别，只列会做助浴的。
 * 全能的（什么项目都能做）只有类型名写着助浴 / 搓澡这样的才列，不然全店技师都挤进来
 */
export function looseTechs<T extends Pick<BoardTechnician, 'kind' | 'active' | 'gender' | 'allItems' | 'skillItems' | 'busy' | 'state' | 'techNo'>>(
  techs: readonly T[],
  sessions: readonly Pick<BoardSession, 'id' | 'itemId' | 'space' | 'zone'>[],
  bathIds: ReadonlySet<number>,
  side: PoolSide,
): T[] {
  const rank = (t: T) => (t.busy ? 0 : t.state === 'on' ? 1 : 2);
  return techs
    .filter((t) => {
      if (!t.active || sideOfKind(t.kind) !== null) return false;
      const s = t.busy ? sessions.find((x) => x.id === t.busy!.sessionId) : undefined;
      if (s && isBathSession(s, bathIds)) return s.zone === side;
      const canBath = t.allItems ? BATH_KIND_WORDS.some((w) => t.kind.includes(w)) : [...bathIds].some((id) => servesItem(t, { id }));
      return canBath && t.gender === side;
    })
    .sort((a, b) => rank(a) - rank(b) || byTechNo(a.techNo, b.techNo));
}

type FreeTech = Pick<BoardTechnician, 'state' | 'busy' | 'suspendedAt' | 'booking'> & Partial<Pick<BoardTechnician, 'listed'>>;
/** 空闲、能接轮钟：在岗、挂了牌（1205-10）、手上没钟、没停牌、没有到了锁定时间的预约（服务端轮钟也这样排除） */
export const isFree = (t: FreeTech) => t.state === 'on' && t.listed !== false && !t.busy && !t.suspendedAt && !t.booking?.locked;

/**
 * 轮到谁（第三步直接回车按轮钟派给他）：这一队排位里第一位空闲、会做这个项目、这一钟不撞他接下来预约的。
 * 和服务端派轮钟的核对同一个算法（clockroom.ts：同工种、在岗、不在钟上、没停牌、没约、canServe），轮不到的服务端会拦下并说该派谁
 */
export function rotationPick<T extends Pick<BoardTechnician, 'position' | 'skills' | 'skillItems' | 'grade' | 'active'> & FreeTech>(
  list: readonly T[],
  item: Pick<ServiceItem, 'id' | 'category' | 'prices' | 'durationMinutes'> | null,
  tierByGrade: boolean,
  nowMs = serverNowMs(),
): T | null {
  const minutes = item ? (item.durationMinutes ?? DEFAULT_CLOCKROOM_RULES.defaultMinutes) : 0;
  return (
    [...list].filter((t) => t.position !== null && isFree(t) && !bookingInWay(t.booking, nowMs, minutes) && (!item || !canServe(t, item, tierByGrade))).sort((a, b) => a.position! - b.position!)[0] ??
    null
  );
}

/**
 * 项目面板（一级）列的项目（MC2 场所属性隔离）：在用、「需要技师」、归属场所属性为 pool_bath（泡池助浴）的项目，
 * 不再写死分类名称「助浴」（改名为「泡池助浴」等照常可用）；老数据尚未带 venueScope 时兜底认「助浴」。
 */
export function poolMenu(items: readonly ServiceItem[]): ServiceItem[] {
  return items.filter((i) => i.active && i.technicianRequired && isBathItem(i));
}
const isBathItem = (i: ServiceItem) => (i.roomGroupVenueScope ? i.roomGroupVenueScope === 'pool_bath' : menuGroupOf(i) === BATH_CATEGORY);
/** 助浴的项目编号，认在泡池做的钟用：停用的也算（停用以前派出去的钟照样要下） */
export const bathItemIds = (items: readonly ServiceItem[]): Set<number> => new Set(items.filter(isBathItem).map((i) => i.id));

/** 这一边能下的项目：项目面板里性别不限或同性别的 */
export function poolItems(items: readonly ServiceItem[], side: PoolSide): ServiceItem[] {
  return poolMenu(items).filter((i) => !i.gender || i.gender === side);
}

/** 项目在面板上归哪一类：唯一项目分类名优先，没有的用价目表分类名或项目自己的分类；都空的归「其他」 */
export const menuGroupOf = (i: Pick<ServiceItem, 'category' | 'catalogCategory' | 'roomGroup'>) => i.roomGroup?.trim() || i.catalogCategory?.name.trim() || i.category.trim() || '其他';

/** 项目面板的分类（一级的页签与分段）：照 poolMenu 的先后，每类第一次出现的位置定先后；只留助浴以后只有一段，页签不显示 */
export function menuGroups(list: readonly ServiceItem[]): { name: string; items: ServiceItem[] }[] {
  const groups = new Map<string, ServiceItem[]>();
  for (const i of list) {
    const g = menuGroupOf(i);
    const mine = groups.get(g);
    if (mine) mine.push(i);
    else groups.set(g, [i]);
  }
  return [...groups].map(([name, items]) => ({ name, items }));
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
