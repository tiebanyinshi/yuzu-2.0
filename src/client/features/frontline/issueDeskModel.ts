/**
 * 发卡台（IssueDeskPage）用到的纯数据和纯函数：类型、常量、分牌、在店分组、区域说明。
 * 都不碰组件状态，要用的东西从参数传进来。
 */
import { AREA_BUSY_WINDOW_MINUTES, AREA_STATE_LABELS, type AreaStatus } from '@shared/desk-areas';
import { MAX_CHECKIN_GUESTS, NO_KIDS, tagArea, tagAutoIssuable, tagIssuable, tagOfflineIssuable, TAG_ZONES, type BoardTag, type BoardVisit, type TagZone, type VisitKids } from '@shared/frontdesk';
import { overstayOf } from '@shared/frontdesk-risk';
import type { GuestRules } from '@shared/frontdesk-v8223';
import { pendingReasons, type PendingInput } from '@shared/guest-pending';
import type { Ask } from './deskKit';

export type Sex = 'male' | 'female';
export const SEXES: readonly Sex[] = ['male', 'female'];
export type View = 'areas' | 'tags';
/**
 * 柚子发牌接口一次最多收几位（服务端的规矩）。店主 2026-12-16 取消原来一次 12 张的限制：一单一次提交、要么全发要么全不发；
 * 只有超过这个数（500）时页面才分几次提交，后面的并进第一次那一组
 */
export const MAX_GUESTS = MAX_CHECKIN_GUESTS;
/** 当场授权（VIP 柜、免票、上次未结放行）一次最多几张：服务端授权的上限（auth/grants.ts），没跟着发牌放开 */
export const MAX_GRANT_TAGS = 12;
/**
 * 发卡台的 F 键（照 demo 的键位）。st：ok 已接上；todo 柚子有现成接口、下一批接；wait 要等主线加接口。
 * 前台体验 12（店主 2026-12-15）：没接上的键在按键旁直接写「未开放」（原来只有鼠标停上去才看得到），where 写这件事现在去哪办——
 * 按下去的提示也带这一句。验券不都引到收银台 F11：F11 只录团购券，别的券各有各的入口。
 * F2 只填称呼（CRMZ3、CRMZ5）：散客发牌沿用默认票种，票种在收银台调，发卡台不选。
 */
export const KEYS: { key: string; name: string; st: 'ok' | 'todo' | 'wait'; where?: string }[] = [
  { key: 'F2', name: '称呼', st: 'ok' },
  { key: 'F3', name: '快记客诉', st: 'ok' },
  { key: 'F4', name: '会员', st: 'ok' },
  { key: 'F5', name: '有预约', st: 'wait', where: '团队预订在上面「团队」页签登记到店；客房、派对房的预约在导航「预约」里办；散客照常发牌' },
  { key: 'F6', name: '验券', st: 'wait', where: '美团、抖音团购券在收银台结账时按 F11 录；门店券、次卡、签赠券在收银台敲「/权益」；别的券先问值班经理，不要都当团购券录' },
  { key: 'F7', name: '看手牌 / 看区域', st: 'ok' },
  { key: 'F8', name: '客人卡', st: 'ok' },
  { key: 'F9', name: '客人待处理', st: 'ok' },
];
/** 没接上的键按键旁写的状态 */
export const KEY_OFF_TEXT = '未开放';
/** 一个键在提示里的写法：「F5 有预约（未开放）」 */
export const keyText = (k: (typeof KEYS)[number]) => `${k.key} ${k.name}${k.st === 'ok' ? '' : `（${KEY_OFF_TEXT}）`}`;
export const areaKey = (zone: string, area: string) => `${zone}:${area}`;
// 同 localeCompare(b, 'en', { numeric: true })，但只建一次比较器：分牌每敲一个字要排几千次，localeCompare 带参数每次都新建一个，
// 慢的读卡器打卡号时页面跟不上、字与字的间隔被拖长到认不出是刷卡（2026-12-01 走查量过：每个字多花 12 毫秒）
const CODE_COLLATOR = new Intl.Collator('en', { numeric: true });
export const byCode = (a: string, b: string) => CODE_COLLATOR.compare(a, b);

/** 同一分区、同一字母前缀有普通柜页签时，VIP 柜随该页签显示；其余按男女各补一个页签。 */
export function issueTabs(tags: readonly BoardTag[], areas: readonly AreaStatus[]) {
  const shownAreas = SEXES.flatMap((zone) => areas.filter((a) => a.zone === zone));
  const areaKeys = new Set(shownAreas.map((a) => areaKey(a.zone, a.area)));
  const vipTabs = SEXES.flatMap((zone) => {
    const list = tags.filter((t) => t.zone === zone && t.kind === 'vip' && !areaKeys.has(areaKey(zone, tagArea(t.code)))).sort((a, b) => byCode(a.code, b.code));
    return list.length ? [{ zone, key: `${zone}:vip-only`, list }] : [];
  });
  return { shownAreas, areaKeys, vipTabs };
}

/** 按接待单顺序累计各区张数，VIP 柜另列。找不到的牌沿用原来按牌号前缀统计的做法。 */
export function orderCounts(codes: readonly string[], tags: ReadonlyMap<string, BoardTag>) {
  const normal = new Map<string, number>();
  let vip = 0;
  for (const code of codes) {
    if (tags.get(code)?.kind === 'vip') vip += 1;
    else {
      const area = tagArea(code);
      normal.set(area, (normal.get(area) ?? 0) + 1);
    }
  }
  return { normal, vip };
}

/** 这一单里某张牌记的会员 */
export type IssueMember = { id: number; name: string; level: number; grade: string; owing: string };
/** 男、女各分到哪几张牌、还差几张、落在哪几个区 */
export type IssuePlan = Record<Sex, { codes: string[]; short: number; areas: string[] }>;
/** 在店的一组：主牌、组里的牌（按发牌先后）、最后一张的发牌时刻 */
export type IssueGroup = { key: string; lead: BoardTag; tags: BoardTag[]; latest: string };

/** 发牌时少用哪几张（防并发 BK19）：2 别处正在发，1 这一单开始以后别处发过、又放回来的（不跟着跳回去：牌可能已经拿在手上了） */
export type AvoidTags = ReadonlyMap<string, 1 | 2>;
const NO_AVOID: AvoidTags = new Map();
const NO_KEEP: Record<Sex, readonly string[]> = { male: [], female: [] };
/** 分牌先后（见 planTags 的 cost）归成三档：0 好发，1 锁报离线、没有好柜才用，2 别处正在发 */
const tierOf = (cost: number) => (cost >= 16 ? 2 : cost >= 8 ? 1 : 0);

/**
 * 男 / 女格：人数和牌号共用一格（满三位、或字母开头就是牌号）。原来一律接在后面：8001 进单后格子写着 1，接着敲 8002 成了「18002」；
 * 进单 1 张后敲 3 成了 13 位（真按回车就发 13 张）。VIP 柜整号都是数字，一单发两张必踩
 */
export interface CountCell {
  text: string;
  /** 敲牌号以前这一格定下的几位：牌进单以后还是这么多位，不够的页面接着分 */
  kept: number;
  /** 几位已经定下（牌进了单）、或这个牌号没找到：再敲一个字从头算，不接在后面 */
  settled: boolean;
}
export const EMPTY_CELL: CountCell = { text: '', kept: 0, settled: false };
export const isCodeText = (text: string): boolean => text.length >= 3 || /^[A-Za-z]/.test(text);
/** 这一格要几位；正在敲牌号时是敲牌号以前定下的 */
export const cellCount = (c: CountCell): number => (/^\d{1,2}$/.test(c.text) ? Number(c.text) : isCodeText(c.text) ? c.kept : 0);
const countCell = (n: number): CountCell => (n ? { text: String(n), kept: 0, settled: true } : EMPTY_CELL);
/** 敲一个字：定下的几位、没找到的牌号从头算；人数里没有字母，敲字母就是开始敲牌号 */
export const typeCell = (c: CountCell, ch: string): CountCell =>
  c.settled || (!/^\d$/.test(ch) && !isCodeText(c.text)) ? { text: ch, kept: cellCount(c), settled: false } : { text: (c.text + ch).slice(0, 6), kept: c.kept, settled: false };
/** 退格；刚开始敲的牌号删没了就回到原来的几位 */
export const eraseCell = (c: CountCell): CountCell => (isCodeText(c.text) && c.text.length === 1 ? countCell(c.kept) : { ...c, text: c.text.slice(0, -1), settled: false });
/** 离开这一格（换格、这张牌进了另一格）：不敲的牌号收掉，回到敲牌号以前的几位；几位就算定下，回来再敲从头算（原来敲过 1、换走再回来敲 2 成了 12 位） */
export const dropCode = (c: CountCell): CountCell => countCell(cellCount(c));
/** 手动进单到第 n 张：几位不少于 n */
export const tagIntoCell = (c: CountCell, n: number): CountCell => countCell(Math.max(cellCount(c), n));
/** 一张牌进了 s 那一格（手动第 n 张）；敲在 focus 这一格里的牌号用完了，一起收掉（女宾的牌敲在男宾格里，原来一直留在男宾格） */
export const tagIntoCells = (cells: Record<Sex, CountCell>, focus: Sex, s: Sex, n: number): Record<Sex, CountCell> => {
  const next = { ...cells, [focus]: dropCode(cells[focus]) };
  return { ...next, [s]: tagIntoCell(next[s], n) };
};
/** 敲的牌号没找到、不能发：留在格子里看得到，再敲就是下一个（tried 是那时敲的，已经改了的不动） */
export const missCell = (c: CountCell, tried: string): CountCell => (c.text === tried ? { ...c, settled: true } : c);

/**
 * 分牌（照 demo）：手点 / 手输的牌先占位；其余先找一个能一次放下的区（想要的区优先，再按推荐顺序），放不下就接着往下一个区分。
 * 别处正在发的排在最后：只有别的空牌都用完了才分到（发之前会问要不要接手），不会因为别处开着接待单就说空牌不够。
 * keep：这一单上次自动分到的。还能发的原样留着，不因为推荐的区变了、别的牌打扫好了就换（手里可能已经拿着这几张）；
 * 不能发了的、别处正在发或锁离线而还有更好的，只换那几张，补在原来的位置上（类型、儿童按先后算，不跟着串）
 */
export function planTags(
  tags: readonly BoardTag[],
  areas: readonly AreaStatus[],
  typedCount: (s: Sex) => number,
  pref: Record<Sex, string | null>,
  manual: Record<Sex, string[]>,
  avoid: AvoidTags = NO_AVOID,
  keep: Record<Sex, readonly string[]> = NO_KEEP,
): IssuePlan {
  const out: Record<Sex, { codes: string[]; short: number; areas: string[] }> = { male: { codes: [], short: 0, areas: [] }, female: { codes: [], short: 0, areas: [] } };
  for (const s of SEXES) {
    const taken = manual[s].filter((c) => tags.some((t) => t.code === c && t.zone === s && tagIssuable(t)));
    const need = Math.max(typedCount(s), taken.length) - taken.length;
    const order = areas.filter((a) => a.zone === s && (a.state !== 'full' || a.offlineFree > 0)).map((a) => a.area);
    const wanted = pref[s] !== null && order.includes(pref[s]!) ? [pref[s]!, ...order.filter((a) => a !== pref[s])] : order;
    // 先取哪张（试营业前排查，2026-12-31）：分越小越先。别处正在发的最后；锁报离线的在它前面，好柜不够才用（锁具异常的不用）；
    // 再是别处放回来的、不在你选的那一区的；同一区里打扫过的先，还没打扫的后
    const cost = (t: BoardTag) => {
      const held = avoid.get(t.code);
      return (held === 2 ? 16 : 0) + (t.lockerFault ? 8 : 0) + (held === 1 ? 4 : 0) + (pref[s] !== null && tagArea(t.code) !== pref[s] ? 2 : 0) + (t.needsCleaning ? 1 : 0);
    };
    const open = tags
      .filter((t) => t.zone === s && t.kind === 'normal' && (tagAutoIssuable(t) || tagOfflineIssuable(t)) && !taken.includes(t.code))
      .map((t) => ({ code: t.code, area: tagArea(t.code), cost: cost(t) }));
    const prior = keep[s].filter((c) => !taken.includes(c)).slice(0, need);
    const better = Math.min(...open.filter((t) => !prior.includes(t.code)).map((t) => tierOf(t.cost)));
    const stay = open.filter((t) => prior.includes(t.code) && tierOf(t.cost) <= better);
    const left = need - stay.length;
    const free = open.filter((t) => !stay.includes(t));
    // 没选区时，最好的那一档里有一个区放得下就都放那个区
    const best = Math.min(...free.map((t) => t.cost));
    const fit = pref[s] === null ? wanted.find((a) => free.filter((t) => t.area === a && t.cost === best).length >= left) : undefined;
    let seq = fit !== undefined ? [fit, ...wanted.filter((a) => a !== fit)] : wanted;
    // 有留着的：补的先从他们那个区里拿
    if (stay.length) seq = [...seq].sort((a, b) => Number(stay.some((t) => t.area === b)) - Number(stay.some((t) => t.area === a)));
    const auto: string[] = [];
    for (const c of [...new Set(free.map((t) => t.cost))].sort((a, b) => a - b)) {
      const more = free
        .filter((t) => t.cost === c && seq.includes(t.area))
        .sort((a, b) => seq.indexOf(a.area) - seq.indexOf(b.area) || byCode(a.code, b.code))
        .slice(0, left - auto.length);
      auto.push(...more.map((t) => t.code));
      // 这一档不够、要用下一档的：先从已经拿了牌的区里拿，一行人少分几个区
      const used = new Set(more.map((t) => t.area));
      seq = [...seq.filter((a) => used.has(a)), ...seq.filter((a) => !used.has(a))];
    }
    const short = left - auto.length;
    const inPlace = prior.flatMap((c) => (stay.some((t) => t.code === c) ? [c] : auto.splice(0, 1)));
    const codes = [...taken, ...inPlace, ...auto];
    out[s] = { codes, short, areas: [...new Set(codes.map((c) => tagArea(c)))] };
  }
  return out;
}

/** 换掉的牌 → 换上的牌（各自在男、女里按先后对应；没有换上的不算） */
export function movedCodes(from: IssuePlan, to: IssuePlan): Map<string, string> {
  return new Map(
    SEXES.flatMap((s) => {
      const added = to[s].codes.filter((c) => !from[s].codes.includes(c));
      return from[s].codes.filter((c) => !to[s].codes.includes(c)).flatMap((c, i) => (added[i] ? [[c, added[i]!] as const] : []));
    }),
  );
}
/** 按牌号记的东西（会员、称呼、类型）跟着换过去 */
export const carryMarks = <T>(of: Record<string, T>, moved: ReadonlyMap<string, string>): Record<string, T> =>
  Object.keys(of).some((c) => moved.has(c)) ? Object.fromEntries(Object.entries(of).map(([c, v]) => [moved.get(c) ?? c, v])) : of;

/**
 * 一单超过 MAX_GUESTS 位分几次提交、只发出去一部分以后留在接待单里的：没发的牌照原顺序留作手点，男 / 女格是留下的张数。
 * 1 米以下儿童不占牌（店主 2026-12-17），记在哪张牌上看 kidHosts，没记上的用 kidsLeftAfterPartial 留下
 */
export function leftAfterPartial(plan: IssuePlan, got: ReadonlySet<string>) {
  const manual: Record<Sex, string[]> = { male: plan.male.codes.filter((c) => !got.has(c)), female: plan.female.codes.filter((c) => !got.has(c)) };
  return { manual, cells: { male: countCell(manual.male.length), female: countCell(manual.female.length) } };
}

/**
 * 1 米以下儿童记在这一单的哪张牌上（店主 2026-12-17，docs/KIDS_REGISTRATION.md）：免票、不发牌，记在带孩子的大人的牌上。
 * 男童记在这一单第一张男宾牌、女童记在第一张女宾牌；这一单没有那一边的大人，就记在第一张牌（提交顺序男宾在前）。
 * 没有牌（只填了儿童）时什么都不记，页面拦住不发
 */
export function kidHosts(plan: IssuePlan, kids: VisitKids): Record<string, VisitKids> {
  const first = plan.male.codes[0] ?? plan.female.codes[0];
  const out: Record<string, VisitKids> = {};
  const add = (code: string | undefined, boys: number, girls: number) => {
    if (!code || (!boys && !girls)) return;
    const had = out[code] ?? NO_KIDS;
    out[code] = { boys: had.boys + boys, girls: had.girls + girls };
  };
  add(plan.male.codes[0] ?? first, kids.boys, 0);
  add(plan.female.codes[0] ?? first, 0, kids.girls);
  return out;
}

/** 只发出去一部分以后还没记上的儿童：记在没发出去的那几张牌上的（留在接待单里，接着发时再记） */
export function kidsLeftAfterPartial(hosts: Record<string, VisitKids>, got: ReadonlySet<string>): VisitKids {
  let boys = 0;
  let girls = 0;
  for (const [code, k] of Object.entries(hosts)) {
    if (got.has(code)) continue;
    boys += k.boys;
    girls += k.girls;
  }
  return { boys, girls };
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
    ? a.offlineFree > 0
      ? `锁离线，应急 ${a.offlineFree} 张`
      : '已满'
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

// ───────────── 状态标记、整页手牌板（店主 2026-12-02，docs/FRONTLINE_MERGE.md 第 3 节「补」的几条） ─────────────

/** 在店客人身上有没有要标出来的状态（客人待处理的几样、满了 24 小时、外出、锁牌外出）：在店已登记那一栏只给有标记的牌列色标 */
export function visitMarked(v: PendingInput & Pick<BoardVisit, 'awaySince' | 'awayLockUntil' | 'awayLocked'>, now: number, rules: Pick<GuestRules, 'risk'>): boolean {
  return !!(v.awaySince || v.awayLockUntil || v.awayLocked || overstayOf(minutesSince(v.checkedInAt, now) ?? 0) || pendingReasons(v, now, rules).length);
}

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
 * 就地问一句有选项时 1–9 是选哪一项——卡号里的数字会把动作按下去（roomDeskModel 的 createDigitHold）。等这么久里又来了字（读卡器的下一个字，或者读卡器的回车被认出来），
 * 这一下就不算；人按一个数字键只是晚一点点才动。比 deskCard 认慢读卡器的字符间隔（120 毫秒）稍长。
 * 「又来了字」要在 window 捕获阶段、抢在 deskCard 之前看（IssueDeskPage 的 useSwipeGuardCancel）：deskCard 从一串的第 4 个字起就拦下，
 * 页面自己的监听收不到，读卡器 17–50 毫秒一个字时回车要在第 3 个字后约 200 毫秒才来，只靠回车取消就晚了（审稿 2026-12-01）
 */
export const SWIPE_GUARD_MS = 140;
