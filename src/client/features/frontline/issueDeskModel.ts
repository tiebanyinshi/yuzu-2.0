/**
 * 发卡台（IssueDeskPage）用到的纯数据和纯函数：类型、常量、分牌、在店分组、区域说明。
 * 都不碰组件状态，要用的东西从参数传进来。
 */
import { AREA_BUSY_WINDOW_MINUTES, AREA_STATE_LABELS, type AreaStatus } from '@shared/desk-areas';
import { tagArea, tagIssuable, TAG_ZONES, type BoardTag, type BoardVisit, type TagZone } from '@shared/frontdesk';
import { overstayOf } from '@shared/frontdesk-risk';
import { highRiskOf, type GuestRules } from '@shared/frontdesk-v8223';
import type { Ask } from './deskKit';

export type Sex = 'male' | 'female';
export const SEXES: readonly Sex[] = ['male', 'female'];
export type View = 'areas' | 'tags';
/** 柚子发牌接口一次最多收几位（服务端的规矩）。一单超过这个数，页面分几次提交，后面的并进第一次那一组 */
export const MAX_GUESTS = 12;
/** 发卡台的 F 键（照 demo 的键位）。st：ok 已接上；todo 柚子有现成接口、下一批接；wait 要等主线加接口 */
export const KEYS: { key: string; name: string; st: 'ok' | 'todo' | 'wait' }[] = [
  { key: 'F2', name: '称呼 / 票种', st: 'ok' },
  { key: 'F3', name: '快记客诉', st: 'ok' },
  { key: 'F4', name: '会员', st: 'ok' },
  { key: 'F5', name: '有预约', st: 'wait' },
  { key: 'F6', name: '验券', st: 'wait' },
  { key: 'F7', name: '看手牌 / 看区域', st: 'ok' },
  { key: 'F8', name: '客人卡', st: 'ok' },
  { key: 'F9', name: '异常待办', st: 'ok' },
];
export const areaKey = (zone: string, area: string) => `${zone}:${area}`;
// 同 localeCompare(b, 'en', { numeric: true })，但只建一次比较器：分牌每敲一个字要排几千次，localeCompare 带参数每次都新建一个，
// 慢的读卡器打卡号时页面跟不上、字与字的间隔被拖长到认不出是刷卡（2026-12-01 走查量过：每个字多花 12 毫秒）
const CODE_COLLATOR = new Intl.Collator('en', { numeric: true });
export const byCode = (a: string, b: string) => CODE_COLLATOR.compare(a, b);

/** 这一单里某张牌记的会员 */
export type IssueMember = { id: number; name: string; level: number; grade: string; owing: string };
/** 男、女各分到哪几张牌、还差几张、落在哪几个区 */
export type IssuePlan = Record<Sex, { codes: string[]; short: number; areas: string[] }>;
/** 在店的一组：主牌、组里的牌（按发牌先后）、最后一张的发牌时刻 */
export type IssueGroup = { key: string; lead: BoardTag; tags: BoardTag[]; latest: string };

/** 分牌（照 demo）：手点 / 手输的牌先占位；其余先找一个能一次放下的区（想要的区优先，再按推荐顺序），放不下就接着往下一个区分 */
export function planTags(tags: readonly BoardTag[], areas: readonly AreaStatus[], typedCount: (s: Sex) => number, pref: Record<Sex, string | null>, manual: Record<Sex, string[]>): IssuePlan {
  const out: Record<Sex, { codes: string[]; short: number; areas: string[] }> = { male: { codes: [], short: 0, areas: [] }, female: { codes: [], short: 0, areas: [] } };
  for (const s of SEXES) {
    const taken = manual[s].filter((c) => tags.some((t) => t.code === c && t.zone === s && tagIssuable(t)));
    const need = Math.max(typedCount(s), taken.length) - taken.length;
    const order = areas.filter((a) => a.zone === s && a.state !== 'full').map((a) => a.area);
    const wanted = pref[s] !== null && order.includes(pref[s]!) ? [pref[s]!, ...order.filter((a) => a !== pref[s])] : order;
    const freeOf = (area: string) =>
      tags
        .filter((t) => t.zone === s && t.kind === 'normal' && tagArea(t.code) === area && tagIssuable(t) && !taken.includes(t.code))
        .map((t) => t.code)
        .sort(byCode);
    const fit = pref[s] === null ? wanted.find((a) => freeOf(a).length >= need) : undefined;
    const seq = fit !== undefined ? [fit, ...wanted.filter((a) => a !== fit)] : wanted;
    const auto: string[] = [];
    for (const a of seq) for (const c of freeOf(a)) if (auto.length < need) auto.push(c);
    const codes = [...taken, ...auto];
    out[s] = { codes, short: need - auto.length, areas: [...new Set(codes.map((c) => tagArea(c)))] };
  }
  return out;
}

/**
 * 一单超过 12 位、只发出去一部分以后留在接待单里的：没发的牌照原顺序留作手点，男 / 女格只算大人，
 * 没发的儿童回到儿童格（儿童牌在那一边排最后，留下的还是最后几张）。不把儿童算进男 / 女格，免得再多分几张
 */
export function leftAfterPartial(plan: IssuePlan, got: ReadonlySet<string>, kids: ReadonlySet<string>, kidSex: Sex) {
  const manual: Record<Sex, string[]> = { male: plan.male.codes.filter((c) => !got.has(c)), female: plan.female.codes.filter((c) => !got.has(c)) };
  const kidsLeft = manual[kidSex].filter((c) => kids.has(c)).length;
  const adults = (s: Sex) => manual[s].length - (s === kidSex ? kidsLeft : 0);
  const str = (n: number) => (n ? String(n) : '');
  return { manual, buf: { male: str(adults('male')), female: str(adults('female')) }, kidBuf: str(kidsLeft) };
}

/** 在店已登记，一组一行；主牌 = 组里最早发的那张（柚子没有「主牌」，页面自己算） */
export function groupTags(tags: readonly BoardTag[]): IssueGroup[] {
  const map = new Map<string, BoardTag[]>();
  for (const t of tags) if (t.visit) map.set(t.visit.groupId ? `g${t.visit.groupId}` : `v${t.visit.id}`, [...(map.get(t.visit.groupId ? `g${t.visit.groupId}` : `v${t.visit.id}`) ?? []), t]);
  return [...map.entries()]
    .map(([key, list]) => {
      const sorted = [...list].sort((a, b) => a.visit!.checkedInAt.localeCompare(b.visit!.checkedInAt) || byCode(a.code, b.code));
      return { key, lead: sorted[0]!, tags: sorted, latest: sorted[sorted.length - 1]!.visit!.checkedInAt };
    })
    .sort((a, b) => b.latest.localeCompare(a.latest));
}

const minutesSince = (iso: string | null, now: number) => (iso ? Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000)) : null);
/** 区域卡片、接待单上那句「空闲 / 繁忙 / 几分钟前发过」 */
export const areaText = (a: AreaStatus, now: number) => {
  const m = minutesSince(a.lastIssuedAt, now);
  return a.state === 'full'
    ? '已满'
    : a.state === 'busy'
      ? `繁忙 · ${AREA_BUSY_WINDOW_MINUTES} 分钟发了 ${a.recent} 张`
      : a.state === 'idle'
        ? m === null
          ? '空闲 · 还没发过'
          : `空闲 ${m} 分钟`
        : m === null
          ? AREA_STATE_LABELS.normal
          : `${m} 分钟前发过`;
};

// ───────────── 超时 / 高风险标记、整页手牌板（店主 2026-12-02，docs/FRONTLINE_MERGE.md 第 3 节「补」的几条） ─────────────

/** 在店客人身上有没有要标出来的状态（超时在店、高风险、外出、锁牌外出、异常待办）：在店已登记那一栏只给有标记的牌列色标 */
export function visitMarked(v: Pick<BoardVisit, 'checkedInAt' | 'amountCents' | 'awaySince' | 'awayLockUntil' | 'awayLocked' | 'openTodos'>, now: number, rules: Pick<GuestRules, 'risk'>): boolean {
  const stay = minutesSince(v.checkedInAt, now) ?? 0;
  return !!(v.awaySince || v.awayLockUntil || v.awayLocked || v.openTodos > 0 || overstayOf(stay) || highRiskOf(stay, v.amountCents, rules));
}
/** 页头「高风险」上的人数：在店超过、挂账超过后台阈值的（阈值为 0 = 那一条不算），和旧版发卡台的角标同一个算法 */
export const highRiskCount = (tags: readonly BoardTag[], now: number, rules: Pick<GuestRules, 'risk'>) =>
  tags.reduce((n, t) => (t.visit && highRiskOf(minutesSince(t.visit.checkedInAt, now) ?? 0, t.visit.amountCents, rules) ? n + 1 : n), 0);

/** 整页手牌板（「手牌」视图的「全部」页签）按状态筛 */
export type BoardStatus = 'all' | 'in' | 'free' | 'locked';
export const BOARD_STATUSES: { value: BoardStatus; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'in', label: '在店' },
  { value: 'free', label: '空闲' },
  { value: 'locked', label: '锁定 / 暂停维修' },
];
/** 板上列哪几个分区：男宾、女宾；库里还有旧儿童区的牌才另列儿童区 */
export const boardZones = (tags: readonly BoardTag[]): TagZone[] => TAG_ZONES.filter((z) => z !== 'child' || tags.some((t) => t.zone === 'child'));
/** 这张牌在这个状态筛选下列不列：空闲 = 现在能发的；锁定一栏也列暂停使用、维修中的 */
export function boardShows(t: BoardTag, status: BoardStatus): boolean {
  switch (status) {
    case 'in':
      return t.visit !== null;
    case 'free':
      return tagIssuable(t);
    case 'locked':
      return t.locked || t.serviceStatus !== 'normal';
    default:
      return true;
  }
}
/** 客人卡开着时，板上和它同一组的在店客人（描一圈边） */
export function groupMates(groups: readonly IssueGroup[], visitId: number | null): ReadonlySet<number> {
  const g = visitId === null ? undefined : groups.find((x) => x.tags.some((t) => t.visit?.id === visitId));
  return new Set(g ? g.tags.map((t) => t.visit!.id) : []);
}

// ───────────── 认刷卡（需求方 2026-12-01，共用部件 deskCard.ts） ─────────────

/**
 * 就地问一句里问的是牌号的那几处（滴卡填进去）：order 这一单里的牌（F2、F4 先问哪一张）；inStore 在店的牌（F3 快记、同行调整）；
 * group 右边选中的那一组里的牌（F8 客人卡问看哪一张，只收 codes 里的）；any 交给流程自己核对（换牌的新牌、对上几张时问是哪一张）。
 * 别的问句（金额、原因、会员尾号……）滴卡不读，只提示一句
 */
export type TagAskKind = 'order' | 'inStore' | 'group' | 'any';
/** 问一句牌号（同 kit.askFor，另记下问的是哪一种牌号，滴卡时照它填）；codes：kind 为 group 时只收这几张 */
export type AskTagFn = (kind: TagAskKind, a: Omit<Ask, 'resolve'>, codes?: readonly string[]) => Promise<string | null>;

/**
 * 数字键动作先等一下再做：键盘式读卡器打卡号时，前几个字（慢的读卡器整串）会先进页面，客人卡开着时 1–9 是卡上的动作、
 * 就地问一句有选项时 1–9 是选哪一项——卡号里的数字会把动作按下去。等这么久里又来了字（读卡器的下一个字，或者读卡器的回车被认出来），
 * 这一下就不算；人按一个数字键只是晚一点点才动。比 deskCard 认慢读卡器的字符间隔（120 毫秒）稍长。
 * 「又来了字」要在 window 捕获阶段、抢在 deskCard 之前看（IssueDeskPage 的 useSwipeGuardCancel）：deskCard 从一串的第 4 个字起就拦下，
 * 页面自己的监听收不到，读卡器 17–50 毫秒一个字时回车要在第 3 个字后约 200 毫秒才来，只靠回车取消就晚了（审稿 2026-12-01）
 */
export const SWIPE_GUARD_MS = 140;

export function createKeyGuard(ms = SWIPE_GUARD_MS) {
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
    /** 不做了（读卡器的字） */
    cancel() {
      take();
    },
    /** 马上做（人按了别的键，例如回车） */
    flush() {
      take()?.();
    },
    pending: () => run !== null,
  };
}
