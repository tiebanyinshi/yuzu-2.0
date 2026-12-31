// 福田店整改（2026-11-26《福田店餐饮与房态中心整改需求文档》，docs/FUTIAN_1126.md）：房态中心后台可配置的参数——
// 三个时限（换技师 FT-06、撤房免费 FT-09、下钟后免房费 FT-10），房间按时间计费的规则（FT-17 ④），虫洞的清洁时段（FT-18）。
// 存在 settings 表的 room_center_rules 一行；没设过的按下面的默认（默认建议都是 15 分钟，房间计费默认不开）。

import { HHMM, minuteOfDay } from './business-date';
import { chargedUsageMinutes } from './usages';

export const ROOM_CENTER_RULES_KEY = 'room_center_rules';

/** 房间按时间计费（FT-17 ④）：按业态设；计费项目的价格是每小时多少（与派对房一样），封顶 0 为不封顶 */
export interface RoomFeeRule {
  businessType: string;
  enabled: boolean;
  /** 房费记在哪个项目上（价目表里的项目，价格 = 每小时多少；项目的分类就是部门营业额里的部门） */
  feeItemId: number | null;
  /** 起步时长（分钟）：计费以后不足起步的按起步算 */
  minMinutes: number;
  /** 计费单位（分钟）：之后每多少分钟计一次，不足一个单位按一个单位 */
  stepMinutes: number;
  /** 封顶（分）：0 不封顶 */
  capCents: number;
}

/** 虫洞清洁时段（FT-18）：每天几点到几点（HH:MM，门店时区）；跨零点的写成 22:00–02:00 */
export interface CleanWindow {
  start: string;
  end: string;
}

export interface RoomCenterRules {
  /** FT-06：技师上钟后多少分钟内可以在房态中心换技师（0 = 不让换） */
  swapTechMinutes: number;
  /** FT-09：登记（开房）后多少分钟内可以撤房，撤房不收费（0 = 不让撤） */
  revokeMinutes: number;
  /** FT-10：技师下钟后多少分钟内不收房间费用 */
  freeAfterClockOffMinutes: number;
  /** FT-17 ④：房间按时间计费的规则（按业态）；没设的业态不收房费 */
  roomFees: RoomFeeRule[];
  /** FT-18：虫洞位（这几种业态）与清洁时段 */
  wormhole: {
    businessTypes: string[];
    cleanWindows: CleanWindow[];
    feeItemId: number | null;
    /** 种类是虫洞的房型（在用的）管的业态：读规则时从房型带上（loadRoomCenterRules），不存进规则；与 businessTypes 一起算虫洞位（2d，FJ21） */
    kindTypes?: string[];
  };
  /** FT-17 ②③：房间里能挂的零售商品与杂项费——这几个分类里的项目（项目在后台「价目」里维护名称、编号、价格） */
  goodsCategories: string[];
  /** 8.2.37 第五项：技师到房核对手牌（核对通过才开始计时）；店主文档里是固定环节，默认开 */
  tagCheck: boolean;
  /** 8.2.37 第五项：候排（先开房、还没排技师）超过几分钟在房态中心提醒前台（0 = 不提醒） */
  awaitTechAlertMinutes: number;
  /**
   * CRM 房态流程优化 P01 需求 3（店主 2026-12-08）：登记、同房加人、换房按房间的核定人数（空间台账的容量）拦，满了拒绝「已达房间人数上限」。
   * 没填容量的房间不拦。默认开（待确认 RF1）
   */
  capacityCheck: boolean;
  /**
   * CRM 房态 P02 需求 2：技师下钟后，房里客人的钟都做完了，过几分钟自动按退房收尾、转待清（0 = 不自动，照旧由前台退房）。
   * 过夜的客人不动；倒计时从最后一个下钟起算，期间又上钟、加人的取消。默认 20（待确认 RF8）
   */
  autoDirtyMinutes: number;
  /**
   * CRM 房态 P02 需求 9：点钟（指定技师）只能选当班、空闲的技师——在钟上、派了没到、暂离、没上牌的拒绝，请重新选。
   * 关掉照旧：在钟上的能点、等下钟（默认开，待确认 RF11）
   */
  designatedIdleOnly: boolean;
  /**
   * CRM 房态 P02 需求 11：房间按部门（板块）划分。第二份文档需求 3（店主 2026-12-09）改了归属：
   * 「康美养生」只留康美的——休息大厅、按摩房、足浴房、娱乐室（棋牌房）、SPA 房、客房；轰趴房（派对房、宠物轰趴房）、电竞房等归「休闲娱乐」。
   * 所以这里的业态清单就是全部归休闲娱乐的业态（不再是「使用计费的都算、另外再加」），加上勾的房型；其余都归康美养生（待确认 RF16）。
   * rev：2 是这个写法；没有的是第一份文档时存的（业态只写了「另外加的」），读的时候补上派对房、宠物轰趴房
   */
  leisure: { categoryIds: number[]; businessTypes: string[]; rev: 2 };
  /**
   * 房态优化需求 6（店主 2026-12-11）：开单时「加入 VIP 队列」。enabled 关了开单不问、不收；byGrade：同是 VIP 的按会员等级从高到低、
   * 同等级再按登记先后；alertMinutes：VIP 候排（还没排到技师）超过几分钟标红提醒前台（预留时长，0 不提醒）。默认开、按等级、10 分钟（已定 RF42）
   */
  vipQueue: { enabled: boolean; byGrade: boolean; alertMinutes: number };
  /** 房态优化需求 10（店主 2026-12-19 明确：默认全部房间参与自动排房，除非后台手动或批量设为不参加）：不加入自动排房的房间（空间编号）；自动排房、排队等房自动留房都跳过它们，手动敲房号照样能选 */
  autoExcluded: number[];
  /**
   * 店主 2026-12-11 追加第 2、3 条：技师服务的房间在价目表「房间价格」里有价的（足浴房 399/2H起开、超时 199/H……），
   * 房间结束（退房、下钟后自动转待清、立即转待清、收银台结账）时按「从开房到结束用了多少时间」照这个价结房费、记进客人的消费；
   * 有房费的退房要经办人看过金额确认，不许直接退。graceMinutes：超出起步价含的时间几分钟以内不算超时。
   * 关掉照旧按上面 roomFees 的规则（下钟后免费时长、按小时价）。默认开、宽限 10 分钟（已定 RF45）
   */
  roomPrice: { enabled: boolean; graceMinutes: number };
  /**
   * 店主 2026-12-14：清洁完成以后要查房——待清 →（清洁完成）→ 待查 →（查房完成）→ 空闲，待查的派给当天的查房员（docs/CRM_ROOM_FLOW.md 第 50 节）。
   * 关掉照旧：清洁完成直接空闲。默认开（待确认 RF65）；客房不在这里（照客房自己的房态）
   */
  inspectStep: boolean;
  /**
   * 房型能做哪几类按摩项目（MC2 / MC3 / MC4，店主 2026-12-31）：键是房型编号，值是唯一项目分类 ID（item_room_groups.id）数组。
   * 取消「不限 / 照价目表」隐式状态：未配置的房型列或新增分类默认「不能做」。
   */
  itemCategoryIds: Record<string, number[]>;
  /** 房型首选的项目分类（键是房型编号，值是唯一项目分类 ID 数组；必为 itemCategoryIds 对应列的子集） */
  itemPreferredIds: Record<string, number[]>;
  /** 旧版按分类名存的矩阵镜像（兼容历史读取与审计展示） */
  itemCategories: Record<string, string[]>;
  /** 旧版按分类名存的首选镜像 */
  itemPreferred: Record<string, string[]>;
  /**
   * 店主 2026-12-15 需求 2：今日过夜标准（分）。退房、收银台结账时把这间房客人的按摩（照按摩礼遇的口径，打折、改价以后的）加起来，
   * 到了这个数前厅可以免这间房的房费（「免房费（已达过夜标准）」），没到不能免。0 = 没设，一律不能免（docs/CRM_ROOM_FLOW.md 第 56 节，RF91）
   */
  overnightStandard: number;
  /**
   * 店主 2026-12-15 第 3 批（FJ47，docs/ROOM_BILLING_1215.md 第 4、8 节）：门店开关「新房费计价」。打开以后房间按房型的收费方案收房费——
   * 点「开始计费」才计（为做按摩开的房默认未计费，FJ4），按开始那一刻的价格快照算（@shared/room-fee-calc）；没开始计费的不收房费。
   * since 是（最近一次）打开的那一刻：在这之前开的房照旧按原来的规则结算，不中途变价。默认关。
   * 关掉时 since 留着不清（newRoomFeeUsed）：打开过的店可能还有在计费的房，结账、退房要照计费单收完；没打开过的不用去查。
   * periods 是以前打开过的几段（关掉时记一段 from = 那次打开、to = 关掉）：那几段里开的房照新规矩收完——没开始计费的不收、
   * 关掉以后也能开始计费，不因为关了开关就退回原来的规矩把整段补收（Codex 审查 #686）；最多留最近 MAX_NEW_ROOM_FEE_PERIODS 段
   */
  newRoomFee: { enabled: boolean; since: string | null; periods: NewRoomFeePeriod[] };
}

/** 「新房费计价」打开过的一段：from 打开、to 关掉（ISO 时刻） */
export interface NewRoomFeePeriod {
  from: string;
  to: string;
}

/** 「新房费计价」以前打开过的几段最多留几段（再早的房早就结完了） */
export const MAX_NEW_ROOM_FEE_PERIODS = 20;

/** 默认归「休闲娱乐」的业态（第二份文档需求 3：轰趴房、电竞房等；娱乐室即棋牌房归康美养生） */
export const DEFAULT_LEISURE_BUSINESS_TYPES = ['派对房', '宠物轰趴房', '电竞房'];
/** 第一份文档时「使用计费」里本来就归休闲娱乐、第二份文档照样归休闲娱乐的业态（旧写法存的清单读出来时补上） */
const LEGACY_LEISURE_USAGE_TYPES = ['派对房', '宠物轰趴房'];

export const DEFAULT_ROOM_CENTER_RULES: RoomCenterRules = {
  swapTechMinutes: 15,
  revokeMinutes: 15,
  freeAfterClockOffMinutes: 15,
  roomFees: [],
  wormhole: { businessTypes: ['虫洞'], cleanWindows: [], feeItemId: null },
  goodsCategories: ['零售', '杂项'],
  tagCheck: true,
  awaitTechAlertMinutes: 30,
  capacityCheck: true,
  autoDirtyMinutes: 20,
  designatedIdleOnly: false,
  leisure: { categoryIds: [], businessTypes: [...DEFAULT_LEISURE_BUSINESS_TYPES], rev: 2 },
  vipQueue: { enabled: true, byGrade: true, alertMinutes: 10 },
  autoExcluded: [],
  roomPrice: { enabled: true, graceMinutes: 10 },
  inspectStep: true,
  itemCategoryIds: {},
  itemPreferredIds: {},
  itemCategories: {},
  itemPreferred: {},
  overnightStandard: 0,
  newRoomFee: { enabled: false, since: null, periods: [] },
};
/** 今日过夜标准最多填多少（分）：¥100,000 */
export const MAX_OVERNIGHT_STANDARD = 10_000_000;
/** 不加入自动排房的房间最多几间（支持后台批量排除大型门店的整组/整行房间） */
export const MAX_AUTO_EXCLUDED = 1000;

export const MAX_RULE_MINUTES = 240;
export const ROOM_FEE_STEP_OPTIONS = [15, 30, 60] as const;
export const MAX_ROOM_FEE_MIN_MINUTES = 600;
export const MAX_CLEAN_WINDOWS = 6;

/** 读出来的设置补齐默认（旧数据、少了几项的都照默认） */
export function normalizeRoomCenterRules(raw: unknown): RoomCenterRules {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<RoomCenterRules>;
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_RULE_MINUTES ? v : d);
  const w = (r.wormhole ?? {}) as Partial<RoomCenterRules['wormhole']>;
  const l = (r.leisure ?? {}) as Partial<RoomCenterRules['leisure']>;
  return {
    swapTechMinutes: num(r.swapTechMinutes, DEFAULT_ROOM_CENTER_RULES.swapTechMinutes),
    revokeMinutes: num(r.revokeMinutes, DEFAULT_ROOM_CENTER_RULES.revokeMinutes),
    freeAfterClockOffMinutes: num(r.freeAfterClockOffMinutes, DEFAULT_ROOM_CENTER_RULES.freeAfterClockOffMinutes),
    roomFees: Array.isArray(r.roomFees) ? r.roomFees.filter((f) => f && typeof f.businessType === 'string') : [],
    wormhole: {
      businessTypes: Array.isArray(w.businessTypes) ? w.businessTypes.filter((t) => typeof t === 'string' && t.trim()) : [...DEFAULT_ROOM_CENTER_RULES.wormhole.businessTypes],
      cleanWindows: Array.isArray(w.cleanWindows) ? w.cleanWindows.filter((c) => c && HHMM.test(c.start) && HHMM.test(c.end)) : [],
      feeItemId: typeof w.feeItemId === 'number' ? w.feeItemId : null,
    },
    goodsCategories: Array.isArray(r.goodsCategories) ? r.goodsCategories.filter((c) => typeof c === 'string' && c.trim()) : [...DEFAULT_ROOM_CENTER_RULES.goodsCategories],
    tagCheck: typeof r.tagCheck === 'boolean' ? r.tagCheck : DEFAULT_ROOM_CENTER_RULES.tagCheck,
    awaitTechAlertMinutes: num(r.awaitTechAlertMinutes, DEFAULT_ROOM_CENTER_RULES.awaitTechAlertMinutes),
    capacityCheck: typeof r.capacityCheck === 'boolean' ? r.capacityCheck : DEFAULT_ROOM_CENTER_RULES.capacityCheck,
    autoDirtyMinutes: num(r.autoDirtyMinutes, DEFAULT_ROOM_CENTER_RULES.autoDirtyMinutes),
    designatedIdleOnly: typeof r.designatedIdleOnly === 'boolean' ? r.designatedIdleOnly : DEFAULT_ROOM_CENTER_RULES.designatedIdleOnly,
    leisure: normalizeLeisure(l),
    vipQueue: {
      enabled: typeof r.vipQueue?.enabled === 'boolean' ? r.vipQueue.enabled : DEFAULT_ROOM_CENTER_RULES.vipQueue.enabled,
      byGrade: typeof r.vipQueue?.byGrade === 'boolean' ? r.vipQueue.byGrade : DEFAULT_ROOM_CENTER_RULES.vipQueue.byGrade,
      alertMinutes: num(r.vipQueue?.alertMinutes, DEFAULT_ROOM_CENTER_RULES.vipQueue.alertMinutes),
    },
    autoExcluded: Array.isArray(r.autoExcluded) ? [...new Set(r.autoExcluded.filter((id) => typeof id === 'number' && Number.isInteger(id) && id > 0))].slice(0, MAX_AUTO_EXCLUDED) : [],
    roomPrice: {
      enabled: typeof r.roomPrice?.enabled === 'boolean' ? r.roomPrice.enabled : DEFAULT_ROOM_CENTER_RULES.roomPrice.enabled,
      graceMinutes: num(r.roomPrice?.graceMinutes, DEFAULT_ROOM_CENTER_RULES.roomPrice.graceMinutes),
    },
    inspectStep: typeof r.inspectStep === 'boolean' ? r.inspectStep : DEFAULT_ROOM_CENTER_RULES.inspectStep,
    itemCategoryIds: normalizeItemCategoryIds(r.itemCategoryIds),
    itemPreferredIds: preferredIdsWithin(normalizeItemCategoryIds(r.itemPreferredIds), normalizeItemCategoryIds(r.itemCategoryIds)),
    itemCategories: normalizeItemCategories(r.itemCategories),
    itemPreferred: preferredWithin(normalizeItemCategories(r.itemPreferred), normalizeItemCategories(r.itemCategories)),
    overnightStandard:
      typeof r.overnightStandard === 'number' && Number.isInteger(r.overnightStandard) && r.overnightStandard >= 0 && r.overnightStandard <= MAX_OVERNIGHT_STANDARD ? r.overnightStandard : 0,
    newRoomFee: normalizeNewRoomFee(r.newRoomFee),
  };
}

const isoOf = (v: unknown): string | null => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

/** 「新房费计价」补齐：开着的要有打开的时刻（没有的当没开）；关着的留着上次打开的时刻；以前的几段去掉不成样的、按时刻排好、留最近几段 */
function normalizeNewRoomFee(raw: unknown): RoomCenterRules['newRoomFee'] {
  const n = (raw && typeof raw === 'object' ? raw : {}) as { enabled?: unknown; since?: unknown; periods?: unknown };
  const since = isoOf(n.since);
  const periods = (Array.isArray(n.periods) ? n.periods : [])
    .flatMap((p) => {
      const o = (p && typeof p === 'object' ? p : {}) as { from?: unknown; to?: unknown };
      const from = isoOf(o.from);
      const to = isoOf(o.to);
      return from && to && Date.parse(from) < Date.parse(to) ? [{ from, to }] : [];
    })
    .sort((a, b) => Date.parse(a.from) - Date.parse(b.from))
    .slice(-MAX_NEW_ROOM_FEE_PERIODS);
  return { enabled: n.enabled === true && since !== null, since, periods };
}

/**
 * 后台改开关（第 3 批 3b，店主 2026-12-15 FJ47）：打开的那一刻记成 since（已经开着的不改）；关掉时把这次打开到现在记成一段，
 * since 留着（newRoomFeeUsed）。没变的原样返回
 */
export function toggleNewRoomFee(before: RoomCenterRules['newRoomFee'], enabled: boolean, at: Date): RoomCenterRules['newRoomFee'] {
  if (enabled === before.enabled) return before;
  if (enabled) return { ...before, enabled: true, since: at.toISOString() };
  const opened = before.since !== null && Date.parse(before.since) < at.getTime() ? [{ from: before.since, to: at.toISOString() }] : [];
  return { enabled: false, since: before.since, periods: [...before.periods, ...opened].slice(-MAX_NEW_ROOM_FEE_PERIODS) };
}

/**
 * 门店打开过「新房费计价」（现在开着，或开过又关了）：只有这样的店会有计费单，收银台结账才去查（第 3 批 3b）。
 * 没打开过的店不碰计费单这几张表（升级用例在旧库上结账也照旧）
 */
export const newRoomFeeUsed = (rules: Pick<RoomCenterRules, 'newRoomFee'>): boolean => rules.newRoomFee.since !== null || rules.newRoomFee.periods.length > 0;

/**
 * 这一段（从 segmentStart 开房起）按不按新房费计价：开关开着、这一段是打开以后开的；或者是以前打开着的那几段里开的
 * （关掉以前开的照新规矩收完，不中途变价）。打开以前开的房照旧按原来的规则结算（FJ47）；开关关了以后新开的也照旧
 */
export function newRoomFeeApplies(rules: Pick<RoomCenterRules, 'newRoomFee'>, segmentStart: Date): boolean {
  const { enabled, since, periods } = rules.newRoomFee;
  const t = segmentStart.getTime();
  if (enabled && since !== null && t >= Date.parse(since)) return true;
  return periods.some((p) => t >= Date.parse(p.from) && t < Date.parse(p.to));
}

/** 一个房型最多勾几类项目、一类的名字最长几个字、最多给几个房型设 */
export const MAX_ROOM_ITEM_CATEGORIES = 40;
export const MAX_ITEM_CATEGORY_LENGTH = 20;
export const MAX_ROOM_ITEM_CATEGORY_ROOMS = 100;

/** 房型能做的项目分类 ID 补齐（MC3 / MC4）：键是正整数房型编号，值是正整数唯一项目分类 ID 数组（去重） */
export function normalizeItemCategoryIds(raw: unknown): Record<string, number[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, MAX_ROOM_ITEM_CATEGORY_ROOMS)) {
    if (!/^[1-9]\d{0,17}$/.test(k) || !Array.isArray(v)) continue;
    const list = v.map((c) => (typeof c === 'number' ? c : typeof c === 'string' && /^[1-9]\d*$/.test(c) ? Number(c) : NaN)).filter((c) => Number.isInteger(c) && c > 0);
    out[k] = [...new Set(list)].slice(0, MAX_ROOM_ITEM_CATEGORIES);
  }
  return out;
}

/** 首选 ID 只留能做列表里的（MC4：没有「不限」，不在 allowed[k] 里的一律剔除） */
function preferredIdsWithin(preferred: Record<string, number[]>, allowed: Record<string, number[]>): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const [k, list] of Object.entries(preferred)) {
    const ok = allowed[k];
    if (!ok || ok.length === 0) continue;
    const kept = list.filter((id) => ok.includes(id));
    if (kept.length) out[k] = kept;
  }
  return out;
}

/** 这个房型首选的项目分类 ID；没设或房间没归房型为空 */
export const itemPreferredIdsOf = (rules: Pick<RoomCenterRules, 'itemPreferredIds'>, categoryId: number | null): number[] =>
  categoryId === null ? [] : (rules.itemPreferredIds[String(categoryId)] ?? []);

/** 这个房型能做的项目分类 ID（MC4：没设的返回空数组即「不能做」，除非尚处于未迁旧规则只有 itemCategories） */
export const itemCategoryIdsOf = (rules: Pick<RoomCenterRules, 'itemCategoryIds'>, categoryId: number | null): number[] | null =>
  categoryId === null ? null : (rules.itemCategoryIds[String(categoryId)] ?? null);

/** 房型能做的项目分类补齐（旧名称镜像）：键是正整数的房型编号，值去空白、去重；别的丢掉 */
export function normalizeItemCategories(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, MAX_ROOM_ITEM_CATEGORY_ROOMS)) {
    if (!/^[1-9]\d{0,17}$/.test(k) || !Array.isArray(v)) continue;
    const list = v
      .filter((c): c is string => typeof c === 'string')
      .map((c) => c.trim())
      .filter((c) => c && c.length <= MAX_ITEM_CATEGORY_LENGTH);
    out[k] = [...new Set(list)].slice(0, MAX_ROOM_ITEM_CATEGORIES);
  }
  return out;
}

/** 首选只留能做的（能做的没设 = 不限，都留）；空的房型不记 */
function preferredWithin(preferred: Record<string, string[]>, allowed: Record<string, string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [k, list] of Object.entries(preferred)) {
    const ok = allowed[k];
    const kept = ok ? list.filter((c) => ok.includes(c)) : list;
    if (kept.length) out[k] = kept;
  }
  return out;
}

/** 这个房型首选的项目分类；没设或房间没归房型为空 */
export const itemPreferredOf = (rules: Pick<RoomCenterRules, 'itemPreferred'>, categoryId: number | null): string[] => (categoryId === null ? [] : (rules.itemPreferred[String(categoryId)] ?? []));

/** 这个房型能做的项目分类；没设（不限）或房间没归房型为 null */
export const itemCategoriesOf = (rules: Pick<RoomCenterRules, 'itemCategories'>, categoryId: number | null): string[] | null =>
  categoryId === null ? null : (rules.itemCategories[String(categoryId)] ?? null);

/**
 * 部门划分的设置补齐：没存过的照默认；第二份文档的写法（rev 2）照存的；第一份文档时存的（业态只是「另外加的」，
 * 使用计费的派对房、宠物轰趴房、娱乐室本来就算休闲娱乐）补上派对房、宠物轰趴房——娱乐室从这一版起归康美养生
 */
function normalizeLeisure(l: Partial<RoomCenterRules['leisure']> & { rev?: unknown }): RoomCenterRules['leisure'] {
  const categoryIds = Array.isArray(l.categoryIds) ? l.categoryIds.filter((id) => typeof id === 'number' && Number.isInteger(id) && id > 0) : [];
  const saved = Array.isArray(l.businessTypes) ? l.businessTypes.filter((t) => typeof t === 'string' && t.trim()) : null;
  if (saved === null) return { categoryIds, businessTypes: [...DEFAULT_LEISURE_BUSINESS_TYPES], rev: 2 };
  return { categoryIds, businessTypes: l.rev === 2 ? saved : [...new Set([...LEGACY_LEISURE_USAGE_TYPES, ...saved])], rev: 2 };
}

/** 这种业态的房费规则（开着、设了项目的才算） */
export function roomFeeRuleOf(rules: RoomCenterRules, businessType: string): RoomFeeRule | null {
  const r = rules.roomFees.find((f) => f.businessType === businessType);
  return r && r.enabled && r.feeItemId ? r : null;
}

/**
 * 房费从什么时候开始算（FT-10）：最后一位技师下钟的时刻 + 免费时长；还有钟没下的、一个钟都没做完的不算房费（null）
 */
export function roomFeeStartsAt(lastClockOff: string | null, freeMinutes: number): Date | null {
  if (!lastClockOff) return null;
  return new Date(new Date(lastClockOff).getTime() + freeMinutes * 60_000);
}

/**
 * 房费（FT-17 ④）：从开始计费到现在的分钟（向下取整）——不到开始计费的为 0（不收）；
 * 收的按起步与计费单位取整（与派对房同一个算法），单价 = 每小时价 × 单位 ÷ 60，四舍五入到分；超过封顶的按封顶。
 */
export function roomTimeFee(startsAt: Date | null, at: Date, rule: Pick<RoomFeeRule, 'minMinutes' | 'stepMinutes' | 'capCents'>, hourPrice: number) {
  const minutes = startsAt ? Math.max(0, Math.floor((at.getTime() - startsAt.getTime()) / 60_000)) : 0;
  if (minutes <= 0 || hourPrice <= 0) return { minutes, chargedMinutes: 0, amount: 0, capped: false };
  const charged = chargedUsageMinutes(minutes, rule);
  const steps = Math.ceil(charged / rule.stepMinutes);
  const raw = Math.round((hourPrice * rule.stepMinutes) / 60) * steps;
  const capped = rule.capCents > 0 && raw > rule.capCents;
  return { minutes, chargedMinutes: steps * rule.stepMinutes, amount: capped ? rule.capCents : raw, capped };
}

/** 现在是不是在某个清洁时段里（FT-18；HH:MM 按门店时区，跨零点的时段照算） */
export function inCleanWindow(windows: readonly CleanWindow[], at: Date, timeZone: string): boolean {
  const now = minuteOfDay(at, timeZone);
  const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  return windows.some((w) => {
    const [s, e] = [toMin(w.start), toMin(w.end)];
    return s <= e ? now >= s && now < e : now >= s || now < e;
  });
}

/** 是不是虫洞位（FT-18）：「虫洞位的业态」清单里的，或种类是虫洞的房型管的业态（2d，FJ21） */
export const isWormholeType = (rules: Pick<RoomCenterRules, 'wormhole'>, businessType: string) =>
  rules.wormhole.businessTypes.includes(businessType) || (rules.wormhole.kindTypes ?? []).includes(businessType);

/**
 * 这间房归哪个部门（板块）。第二份文档需求 3（店主 2026-12-09）：业态在「休闲娱乐」清单里的（默认派对房、宠物轰趴房、电竞房）、
 * 房型勾了的归休闲娱乐；其余（休息大厅、按摩房、足浴房、娱乐室即棋牌房、SPA 房、客房）归康美养生。
 * 第一份文档时「使用计费」的都归休闲娱乐，这一版起不看计费方式（娱乐室也按使用单计时，归康美养生）
 */
export const ROOM_DEPARTMENTS = ['kangmei', 'leisure'] as const;
export type RoomDepartment = (typeof ROOM_DEPARTMENTS)[number];
/** 店主 2026-12-10：房型上单独设的板块在先（后台房型里选，或房型台账的「CRM模块」写了这两个名字之一） */
export function roomDepartmentOf(rules: Pick<RoomCenterRules, 'leisure'>, room: { businessType: string; categoryId: number | null; categoryDepartment?: RoomDepartment | null }): RoomDepartment {
  if (room.categoryDepartment) return room.categoryDepartment;
  if (room.categoryId !== null && rules.leisure.categoryIds.includes(room.categoryId)) return 'leisure';
  return rules.leisure.businessTypes.includes(room.businessType) ? 'leisure' : 'kangmei';
}

/** 两个板块的名字（也是存进房型「CRM模块」那一列的字） */
export const DEPARTMENT_NAMES: Record<RoomDepartment, string> = { kangmei: '康美养生', leisure: '休闲娱乐' };
/** 房型的「CRM模块」→ 单独设的板块：写的正是两个板块之一的才算；空着、旧默认「房态中心」、别的字都不算（按业态分） */
export function departmentOfModule(module: string): RoomDepartment | null {
  const t = module.trim();
  return t === DEPARTMENT_NAMES.kangmei ? 'kangmei' : t === DEPARTMENT_NAMES.leisure ? 'leisure' : null;
}

/**
 * 一个房型在哪个板块（一间房都没有时页签放哪一页、房间分在两边时后台列在哪一栏）：单独设了的照设的；勾过的（旧的「按部门划分」里勾房型）归休闲娱乐；
 * 管的业态里有在休闲娱乐清单里的归休闲娱乐；其余归康美养生
 */
export function categoryDepartmentOf(rules: Pick<RoomCenterRules, 'leisure'>, c: { id: number; businessTypes: readonly string[]; department: RoomDepartment | null }): RoomDepartment {
  if (c.department) return c.department;
  if (rules.leisure.categoryIds.includes(c.id)) return 'leisure';
  // 管的业态里有归休闲娱乐的就算休闲娱乐（旧默认「派对房」管派对房、娱乐室，店主 2026-12-10：派对房属于休闲娱乐）
  return c.businessTypes.some((t) => rules.leisure.businessTypes.includes(t)) ? 'leisure' : 'kangmei';
}

/**
 * 需求 2：自动转待清的到点时刻——房里客人的钟都做完了才有（lastEnd 是最后一个下钟的时刻）。
 * 房态行上已经记过同一次下钟的，用记下的（改分钟数只影响之后的房间）；没记过的按现在的分钟数算。0 分钟 = 不自动
 */
export function autoDirtyDue(lastEnd: string | null, minutes: number, stamped: { from: string | null; at: string | null }): string | null {
  if (!lastEnd || minutes <= 0) return null;
  if (stamped.from && stamped.at && new Date(stamped.from).getTime() === new Date(lastEnd).getTime()) return new Date(stamped.at).toISOString();
  return new Date(new Date(lastEnd).getTime() + minutes * 60_000).toISOString();
}
