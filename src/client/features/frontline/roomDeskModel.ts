/**
 * 前端线第二波：房态新版（RoomDeskPage）用到的、不带界面的小工具。
 * 规矩都是柚子现有的（看板字段见 src/shared/room-center.ts），这里只做页面上的挑选与写法。
 */
import { categoryIdOfKey, itemFitsRoom, type ItemRooms, type RoomWaitView } from '@shared/room-waits';
import { tierPrice, type PriceTier } from '@shared/catalog';
import type { BoardTechnician } from '@shared/clockroom';
import { TAG_CODE_PATTERN, normalizeTagCode } from '@shared/frontdesk';
import type { TagCardFound } from '@shared/frontdesk-risk';
import { formatYuan } from '@shared/money';
import { ROOM_SERVICE_EXCLUDED_CATEGORIES } from '@shared/price-catalog';
import { isLobbyBusinessType, MAX_ROOM_NOTE, type RoomCard, type RoomGuestLookup, type RoomGuestView, type RoomSessionView } from '@shared/room-center';
import { spaceLabel } from '@shared/spaces';
import { canServe, gradeLabel, gradeTier, tierFor, tierLabelsOf, type TechnicianRules } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { SWIPE_SLOW_GAP_MS } from './deskCard';
import type { Ask, useAsk } from './deskKit';

/** 房态页的 F 键（照 demo 的键位）。st：ok 已接上；wait 还没有接口（暂未开放） */
export type DeskKey = { key: string; name: string; st: 'ok' | 'wait' };
export const ROOM_KEYS: DeskKey[] = [
  { key: 'F2', name: '加钟 / 选技师', st: 'ok' },
  { key: 'F3', name: '加项目', st: 'ok' },
  { key: 'F4', name: '换技师', st: 'ok' },
  { key: 'F5', name: '上钟 / 下钟', st: 'ok' },
  { key: 'F6', name: '退房', st: 'ok' },
  { key: 'F7', name: '换房', st: 'ok' },
  { key: 'F8', name: '同房加人', st: 'ok' },
  { key: 'F9', name: '排候排的技师', st: 'ok' },
  { key: 'F10', name: '标待清', st: 'ok' },
  { key: 'F11', name: '维修', st: 'ok' },
  { key: 'F12', name: '按状态筛', st: 'ok' },
];
/** 两个字母的命令（F 键用完了，照 demo；也认汉字） */
export type RoomCommand = 'jl' | 'pm' | 'dd' | 'cf' | 'ft' | 'ch' | 'fx' | 'zx' | 'bd' | 'ls' | 'dt' | 'dj' | 'cd' | 'wf' | 'hx' | 'tx' | 'tc' | 'xf' | 'dy' | 'qs' | 'cx';
export const ROOM_COMMANDS: Record<string, RoomCommand> = {
  jl: 'jl',
  记录: 'jl',
  // 第二份文档需求 6（店主 2026-12-09）：换项目也有个直接的入口（原来只在回车的客人菜单里）
  hx: 'hx',
  换项目: 'hx',
  pm: 'pm',
  平面图: 'pm',
  dd: 'dd',
  点单: 'dd',
  cf: 'cf',
  撤房: 'cf',
  ft: 'ft',
  房态: 'ft',
  ch: 'ch',
  撤回: 'ch',
  fx: 'fx',
  房型: 'fx',
  // 需求方 2026-12-01 第 7 条：柚子旧版房态有的几样搬进来
  zx: 'zx',
  零售: 'zx',
  杂项: 'zx',
  bd: 'bd',
  补单: 'bd',
  ls: 'ls',
  历史: 'ls',
  // 需求方 2026-12-01 第 9 条选 A：柚子的「休息大厅开单」现在搬进来
  dt: 'dt',
  大厅: 'dt',
  大厅开单: 'dt',
  // 8.3.23：房内点单记录、逐行撤点单（照柚子旧版房态的点单记录）
  dj: 'dj',
  点单记录: 'dj',
  cd: 'cd',
  撤点单: 'cd',
  // 没有房间的钟（QM13，店主 2026-12-04 定 A）：选房间、上钟、下钟
  wf: 'wf',
  没房间: 'wf',
  无房: 'wf',
  // 房态优化 2026-12-11（roomDesk1211.tsx）：客人提醒、提成人 / 扩钟人、消费明细、打消费单、清扫指派
  tx: 'tx',
  提醒: 'tx',
  叫醒: 'tx',
  tc: 'tc',
  提成: 'tc',
  提成人: 'tc',
  扩钟人: 'tc',
  xf: 'xf',
  消费: 'xf',
  消费明细: 'xf',
  dy: 'dy',
  打单: 'dy',
  打消费单: 'dy',
  qs: 'qs',
  清扫: 'qs',
  cx: 'cx',
  查记录: 'cx',
  房态记录: 'cx',
};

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
/** 休息大厅的床位：看板上开单即占用的棋牌房、轰趴房 kind 也是 hall，不算 */
export const isLobbyBed = (r: Pick<RoomCard, 'kind' | 'businessType'>) => r.kind === 'hall' && isLobbyBusinessType(r.businessType);
/**
 * 休息大厅分区（第几排）那一行数的床位（店主 2026-12-11「只显示在康美养生里的休息大厅模块」，docs/CRM_ROOM_FLOW.md 第 31 节）：
 * 只在选了一个房型页签（allTabs = 「全部」页签时没有）、里面有休息大厅床位时有；没有床位的页签不出分区那一行、不按分区筛
 */
export const zoneBedsOf = <R extends Pick<RoomCard, 'kind' | 'businessType'>>(inTab: readonly R[], allTabs: boolean): R[] => (allTabs ? [] : inTab.filter(isLobbyBed));
/**
 * 客房暂时不安排项目（店主 2026-12-12「暂时我们客房是不允许安排项目的」，docs/CRM_ROOM_FLOW.md 第 40 节）：
 * 选中客房时只列、只认这几个键——退房（F6）、标待清（F10）、维修（F11）、改 / 撤回房态、消费明细、打消费单、点单、点单记录、撤点单、零售杂项、客房详情、房态记录；
 * 加钟、加项目、换技师、换项目、上下钟、换房、同房加人、候排、提成人、补单、撤房这些不列，按了也只说一句（服务端本来就不让往客房排项目）
 */
export const HOTEL_ACTION_KEYS: ReadonlySet<string> = new Set(['F6', 'F10', 'F11', 'ft', 'ch', 'xf', 'dy', 'dd', 'dj', 'cd', 'zx', 'ls', 'cx']);
/** 这间是客房、这个键在客房上不用 */
export const hotelBlocks = (r: Pick<RoomCard, 'kind'>, key: string) => r.kind === 'hotel' && !HOTEL_ACTION_KEYS.has(key);
export const HOTEL_NO_ITEMS = '客房暂时不能安排项目';
export const HOTEL_KEYS_HINT = '客房能办：回车入住，F6 退房，F10 标待清，F11 维修，dd 点单';

/** 能安排项目、而且现在空着的（已预订的也能排，照柚子现在的规矩） */
export const canHost = (r: RoomCard) => isServiceRoom(r) && (r.status === 'free' || r.status === 'booked');

/** 这个项目能不能在这间房做（1206-05：项目配了可用房型、房间的只在这些房间做；与服务端同一个判断） */
export const fitsItem = (item: ItemRooms | null, r: Pick<RoomCard, 'spaceId' | 'categoryKey'>) =>
  !item || r.spaceId === null || itemFitsRoom(item, { spaceId: r.spaceId, categoryId: categoryIdOfKey(r.categoryKey) });
/** 排队等房的「结果待确认」查回到了（1206-05）：只说排上了，看板上读得到排在第几位 */
export const waitFound = () => true as const;
/** 这间房留给了哪位排队等房的客人（1206-05）；没留为 null */
export const heldFor = (waits: readonly RoomWaitView[] | undefined, r: Pick<RoomCard, 'spaceId'>) =>
  r.spaceId === null ? null : (waits?.find((w) => w.status === 'held' && w.heldSpaceId === r.spaceId) ?? null);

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
export function sessionText(s: Pick<RoomSessionView, 'status' | 'plannedEnd' | 'techNo' | 'needsTagCheck'>, now: number, dispatchedAt: string | null): { text: string; late: boolean } {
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

/** 能派的技师：在用、挂了牌（1205-10）、没停牌、在牌上或暂离（点钟能点在钟上的，要等钟） */
export const dispatchable = (t: BoardTechnician) => t.active && t.listed && !t.suspendedAt && (t.state === 'on' || t.state === 'rest');
export const byTechNo = (a: BoardTechnician, b: BoardTechnician) => Number(a.techNo) - Number(b.techNo) || a.techNo.localeCompare(b.techNo);

/** 双价项目（价目表上只有专业价、资深价两档） */
export const isDual = (item: ServiceItem) => !!item.catalogCategory && item.prices.length === 2 && item.prices.every((p) => p.tier === 'professional' || p.tier === 'premium');

/** 这位技师做不了的原因；做得了为 null */
export function cantServe(t: BoardTechnician, item: ServiceItem | null, rules: TechnicianRules | undefined, dualTier: PriceTier | null): string | null {
  if (!item || !rules) return null;
  const why = canServe(t, item, rules.tierByGrade);
  if (why) return why;
  // 双价项目选了档：专业、优选技师只做自己那一档（gradeTier 严格对档位，与服务端同一个算法；标准技师在上面 canServe 就拦了，1206-04）
  const tiers = item.prices.map((p) => p.tier);
  const own = gradeTier(t.grade, tiers);
  return isDual(item) && rules.tierByGrade && item.prices.length > 1 && dualTier && own !== dualTier ? `是${gradeLabel(t.grade)}，做不了这一档` : null;
}

/** 选技师的列表只列做得了这个项目的（1206-04「等级不对的不列」）；敲 #工号 点到做不了的照旧说明为什么 */
export const canDo = (item: ServiceItem | null, rules: TechnicianRules | undefined, dualTier: PriceTier | null) => (t: BoardTechnician) => !cantServe(t, item, rules, dualTier);

/** 轮钟的队：在牌上、空闲、能做这个项目的，按排位；第一位就是该派的 */
export const rotationQueue = (techs: BoardTechnician[], item: ServiceItem | null, rules: TechnicianRules | undefined, dualTier: PriceTier | null) =>
  techs.filter((t) => t.state === 'on' && t.listed && !t.busy && !t.suspendedAt && !cantServe(t, item, rules, dualTier)).sort((a, b) => a.position! - b.position!);

/** 这一钟按哪一档、单价多少（分）；价格跟技师等级时档次由技师定，提交时不带档次 */
export function priceFor(item: ServiceItem, tech: BoardTechnician | null, rules: TechnicianRules | undefined, picked: PriceTier | null) {
  const dual = isDual(item);
  const byGrade = !!rules?.tierByGrade && item.prices.length > 1;
  const base = picked ?? (dual ? 'professional' : item.prices[0]!.tier);
  const tier: PriceTier = dual ? base : tech && rules ? tierFor(tech, item, base, rules.tierByGrade) : base;
  return { tier, unit: tierPrice(item.prices, tier), sendTier: byGrade && !dual ? undefined : tier };
}

/** 能在房间里登记的项目：要技师、在用、合这位客人的性别；浴区的助浴、护理不在房间里做（照柚子登记框，PC22） */
export const roomItemsFor = (items: readonly ServiceItem[], zone: RoomGuestLookup['zone'] | null) =>
  items.filter((i) => i.active && i.technicianRequired && (!i.gender || !zone || i.gender === zone) && !ROOM_SERVICE_EXCLUDED_CATEGORIES.includes(i.catalogCategory?.code ?? ''));

/** 价目表来的项目各档的叫法（照柚子登记框的 DUAL_LABELS：专业价、资深价）；别的项目照收银项目的档次名 */
export const TIER_PRICE_LABELS: Record<PriceTier, string> = { standard: '标准价', professional: '专业价', premium: '资深价' };
export const tierLabel = (item: Pick<ServiceItem, 'catalogCategory' | 'technicianRequired'>, tier: PriceTier) => (item.catalogCategory ? TIER_PRICE_LABELS[tier] : tierLabelsOf(item)[tier]);
/** 双价项目这一钟按哪一档派技师（价格跟技师等级时只派这一档的）；不是双价为 null */
export const dualTierOf = (item: ServiceItem | null, picked: PriceTier | null): PriceTier | null => (item && isDual(item) ? (picked ?? 'professional') : null);
/**
 * 选了项目要不要问做哪一档（照柚子登记框、大厅开单、加项目、补单）：双价项目专业价 / 资深价二选一；
 * 别的多档项目价格不跟技师等级走时选一档（跟等级走的由技师定，不问）
 */
export const tierAsked = (item: ServiceItem, rules: Pick<TechnicianRules, 'tierByGrade'> | undefined) => isDual(item) || (item.prices.length > 1 && !rules?.tierByGrade);

/** 问做哪一档：回车 = 双价的专业价、别的第一档；Esc 为 null（不做了） */
export async function askTier(kit: ReturnType<typeof useAsk>, item: ServiceItem, title: string): Promise<PriceTier | null> {
  const dual = isDual(item);
  const prices = dual ? [...item.prices].sort((a, b) => Number(b.tier === 'professional') - Number(a.tier === 'professional')) : item.prices;
  const v = await kit.askFor({
    title: `${title} · ${dual ? '专业价 / 资深价' : '哪一档'}`,
    prompt: dual ? '二选一，按所选计费；回车 = 专业价' : '回车用第一档',
    options: prices.map((p) => ({ label: tierLabel(item, p.tier), sub: formatYuan(p.price), value: p.tier })),
  });
  if (v === null) return null;
  return prices.find((p) => p.tier === v)?.tier ?? prices[0]!.tier;
}

/**
 * 选填的一句说明、备注（照柚子旧版对话框里选填的「说明」「备注」框，最多 MAX_ROOM_NOTE 个字）：空着回车 = 不写；Esc 为 null（不做了）。
 * 写长了再问一遍（旧版的框打不进去更多的字）
 */
export async function askNote(kit: ReturnType<typeof useAsk>, title: string, hint: string): Promise<string | null> {
  for (let long = 0; ; ) {
    const v = await kit.askFor({
      title,
      prompt: `${long ? `刚才写了 ${long} 个字，最多 ${MAX_ROOM_NOTE} 个，写短一点。` : ''}${hint}；选填，空着回车 = 不写`,
      placeholder: '选填',
      fallback: '',
    });
    if (v === null) return null;
    const t = v.trim();
    if (t.length <= MAX_ROOM_NOTE) return t;
    long = t.length;
  }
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
