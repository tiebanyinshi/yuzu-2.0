// 康美部员工出单项目数据统计与多场景提成计算（店主 2026-12-19 确认方案）：
//   · 仅统计康美部员工；房态详情「提成人 / 扩钟人」（room_credit_marks）归技师口径，绝不混入；
//   · 出单量统一按出单项目数（单 / 项）统计，不按钟数；
//   · 房内后续「加项目 / 加钟」默认继承该房当前登记单首单开单员，并支持独立指定出单员（bill_line_sellers）；
//   · 金额一律整数「分」，比例一律整数「万分比」（rateBp，100 = 1.00%，支持两位小数）；
//   · 默认计提基数：挂账原价（折扣 / 优惠券 / 免单由门店承担）；默认阶梯算法：分段算（超额累进），支持后台切换达标全提（全额跳档）。

import { businessDateOf } from './business-date';
import type { PriceTier } from './catalog';
import { formatAmount } from './money';
import { matchesQuery } from './pinyin-initials';

/** 提成计算场景模式 */
export const KANGMEI_RULE_MODES = ['item', 'price', 'volume', 'combined'] as const;
export type KangmeiRuleMode = (typeof KANGMEI_RULE_MODES)[number];

export const KANGMEI_RULE_MODE_LABELS: Record<KangmeiRuleMode, string> = {
  item: '按指定项目',
  price: '按项目价格',
  volume: '按出单量阶梯',
  combined: '组合规则（推荐）',
};

/** 计提基数口径：挂账原价（默认） / 折后实收 */
export const KANGMEI_BASE_KINDS = ['list', 'net'] as const;
export type KangmeiBaseKind = (typeof KANGMEI_BASE_KINDS)[number];

/** 出单量阶梯算法：分段算（超额累进，默认） / 达标全提（全额跳档） */
export const KANGMEI_VOLUME_CALCS = ['progressive', 'jump'] as const;
export type KangmeiVolumeCalc = (typeof KANGMEI_VOLUME_CALCS)[number];

/** 出单量累计周期：按自然月（默认） / 按日 / 按查询时段 */
export const KANGMEI_VOLUME_PERIODS = ['month', 'day', 'range'] as const;
export type KangmeiVolumePeriod = (typeof KANGMEI_VOLUME_PERIODS)[number];

/** 组合模式下出单量阶梯与基础率的合并方式：额外叠加（默认） / 覆盖基础率 / 两者取高 */
export const KANGMEI_VOLUME_COMBINES = ['add', 'override', 'max'] as const;
export type KangmeiVolumeCombine = (typeof KANGMEI_VOLUME_COMBINES)[number];

/** 房内加项目 / 加钟默认归属：继承首单开单员（支持独立指定，默认） / 按操作人 */
export const KANGMEI_ROOM_ADD_MODES = ['inherit_or_override', 'operator'] as const;
export type KangmeiRoomAddMode = (typeof KANGMEI_ROOM_ADD_MODES)[number];

/** 统计口径：仅已结账（正式发薪） / 含在店未结账（实时） */
export const KANGMEI_SALES_SCOPES = [
  { key: 'settled', label: '仅已结账（正式发薪）' },
  { key: 'live', label: '含在店未结账（实时）' },
] as const;
export type KangmeiSalesScope = (typeof KANGMEI_SALES_SCOPES)[number]['key'];

/** 单据来源标签 */
export const KANGMEI_LINE_SOURCES = ['arrange', 'room_open', 'add_inherit', 'add_override', 'extend_inherit', 'extend_override', 'backfill'] as const;
export type KangmeiLineSource = (typeof KANGMEI_LINE_SOURCES)[number];

export const KANGMEI_LINE_SOURCE_LABELS: Record<KangmeiLineSource, string> = {
  arrange: '项目安排',
  room_open: '康美开房',
  add_inherit: '加项继承首单',
  add_override: '加项独立指定',
  extend_inherit: '加钟继承首单',
  extend_override: '加钟独立指定',
  backfill: '补单',
};

/** 比例上限（万分比，10000 = 100.00%） */
export const KANGMEI_MAX_RATE_BP = 10_000;
/** 区间与项目配置上限 */
export const KANGMEI_MAX_ITEM_RULES = 200;
export const KANGMEI_MAX_CATEGORY_RULES = 50;
export const KANGMEI_MAX_PRICE_TIERS = 20;
export const KANGMEI_MAX_VOLUME_TIERS = 12;

export interface KangmeiItemRule {
  itemId: number;
  rateBp: number;
  /** 是否计入出单量阶梯（默认 true） */
  countForVolume: boolean;
}

export interface KangmeiCategoryRule {
  category: string;
  rateBp: number;
  countForVolume: boolean;
}

export interface KangmeiPriceTier {
  /** 左闭边界（分，含） */
  minCents: number;
  /** 右开边界（分，不含）；最后一档为 null 表示不封顶 */
  maxCents: number | null;
  rateBp: number;
}

export interface KangmeiVolumeTier {
  /** 档位起始项目数（含，首档从 1 起） */
  minCount: number;
  /** 档位结束项目数（含）；最高档为 null 表示无上限 */
  maxCount: number | null;
  /** 本档比例（万分比）：volume 模式下为基础提成率；combined + add 模式下为额外加成比例 */
  rateBp: number;
  /** 展示标签，如「L1 达标」 */
  label: string;
}

export interface KangmeiCommissionRules {
  /** 提成计算总开关：false 时仅统计康美部出单数量与金额，不计算也不展示提成（原有配置规则完整保留，随时可恢复开启） */
  commissionEnabled: boolean;
  mode: KangmeiRuleMode;
  baseKind: KangmeiBaseKind;
  volumeCalc: KangmeiVolumeCalc;
  volumePeriod: KangmeiVolumePeriod;
  volumeCombine: KangmeiVolumeCombine;
  roomAddSellerMode: KangmeiRoomAddMode;
  /** 计入出单量阶梯的最低单价门槛（分）；0 表示不限 */
  volumeMinUnitPrice: number;
  /** 未命中指定项目/分类/价格区间时的兜底比例（万分比） */
  defaultRateBp: number;
  /** 单笔最高提成比例封顶（万分比，防止组合叠加超预期） */
  maxRateBp: number;
  itemRules: KangmeiItemRule[];
  categoryRules: KangmeiCategoryRule[];
  priceTiers: KangmeiPriceTier[];
  volumeTiers: KangmeiVolumeTier[];
}

export interface KangmeiRuleVersion {
  id: number | null;
  rules: KangmeiCommissionRules;
  effectiveAt: string | null;
  note: string;
  createdByName: string | null;
}

export interface KangmeiRuleCatalogItem {
  id: number;
  name: string;
  category: string;
  priceCents: number;
  professionalCents: number | null;
  premiumCents: number | null;
}

export interface KangmeiCommissionSettings {
  current: KangmeiRuleVersion;
  history: KangmeiRuleVersion[];
  items: KangmeiRuleCatalogItem[];
  categories: string[];
}

/** 默认规则（待店主在后台确认或调整；已按店主 2026-12-19 拍板设好默认：挂账原价、分段算、按项目数、加项继承可另指定） */
export const DEFAULT_KANGMEI_RULES: KangmeiCommissionRules = {
  commissionEnabled: true,
  mode: 'combined',
  baseKind: 'list',
  volumeCalc: 'progressive',
  volumePeriod: 'month',
  volumeCombine: 'add',
  roomAddSellerMode: 'inherit_or_override',
  volumeMinUnitPrice: 0,
  defaultRateBp: 250,
  maxRateBp: 1500,
  itemRules: [],
  categoryRules: [],
  priceTiers: [
    { minCents: 0, maxCents: 50_000, rateBp: 250 },
    { minCents: 50_000, maxCents: 100_000, rateBp: 400 },
    { minCents: 100_000, maxCents: 200_000, rateBp: 600 },
    { minCents: 200_000, maxCents: null, rateBp: 800 },
  ],
  volumeTiers: [
    { minCount: 1, maxCount: 20, rateBp: 0, label: 'L0 基础' },
    { minCount: 21, maxCount: 40, rateBp: 80, label: 'L1 达标' },
    { minCount: 41, maxCount: 60, rateBp: 150, label: 'L2 优秀' },
    { minCount: 61, maxCount: null, rateBp: 250, label: 'L3 销冠' },
  ],
};

/** 补齐缺省字段，兼容旧版本 JSON */
export function normalizeKangmeiRules(raw: Partial<KangmeiCommissionRules> | null | undefined): KangmeiCommissionRules {
  return {
    commissionEnabled: raw?.commissionEnabled !== false,
    mode: raw?.mode ?? DEFAULT_KANGMEI_RULES.mode,
    baseKind: raw?.baseKind ?? DEFAULT_KANGMEI_RULES.baseKind,
    volumeCalc: raw?.volumeCalc ?? DEFAULT_KANGMEI_RULES.volumeCalc,
    volumePeriod: raw?.volumePeriod ?? DEFAULT_KANGMEI_RULES.volumePeriod,
    volumeCombine: raw?.volumeCombine ?? DEFAULT_KANGMEI_RULES.volumeCombine,
    roomAddSellerMode: raw?.roomAddSellerMode ?? DEFAULT_KANGMEI_RULES.roomAddSellerMode,
    volumeMinUnitPrice: raw?.volumeMinUnitPrice ?? DEFAULT_KANGMEI_RULES.volumeMinUnitPrice,
    defaultRateBp: raw?.defaultRateBp ?? DEFAULT_KANGMEI_RULES.defaultRateBp,
    maxRateBp: raw?.maxRateBp ?? DEFAULT_KANGMEI_RULES.maxRateBp,
    itemRules: Array.isArray(raw?.itemRules) ? raw.itemRules.map((x) => ({ itemId: Number(x.itemId), rateBp: Number(x.rateBp), countForVolume: x.countForVolume !== false })) : [],
    categoryRules: Array.isArray(raw?.categoryRules)
      ? raw.categoryRules.map((x) => ({ category: String(x.category).trim(), rateBp: Number(x.rateBp), countForVolume: x.countForVolume !== false }))
      : [],
    priceTiers: Array.isArray(raw?.priceTiers)
      ? raw.priceTiers.map((x) => ({ minCents: Number(x.minCents), maxCents: x.maxCents === null || x.maxCents === undefined ? null : Number(x.maxCents), rateBp: Number(x.rateBp) }))
      : DEFAULT_KANGMEI_RULES.priceTiers.map((x) => ({ ...x })),
    volumeTiers: Array.isArray(raw?.volumeTiers)
      ? raw.volumeTiers.map((x) => ({
          minCount: Number(x.minCount),
          maxCount: x.maxCount === null || x.maxCount === undefined ? null : Number(x.maxCount),
          rateBp: Number(x.rateBp),
          label: String(x.label ?? '').trim(),
        }))
      : DEFAULT_KANGMEI_RULES.volumeTiers.map((x) => ({ ...x })),
  };
}

/** 万分比格式化为可读百分比，例如 650 → "6.5%"、250 → "2.5%"、1000 → "10%" */
export function formatRateBp(bp: number): string {
  const pct = (bp / 100).toFixed(2).replace(/\.?0+$/, '');
  return `${pct}%`;
}

/** 校验规则结构连续性与无冲突；返回错误提示，无错返回 null */
export function validateKangmeiRules(rules: KangmeiCommissionRules): string | null {
  if (rules.defaultRateBp < 0 || rules.defaultRateBp > KANGMEI_MAX_RATE_BP) return '默认提成比例应在 0% 到 100% 之间';
  if (rules.maxRateBp < 0 || rules.maxRateBp > KANGMEI_MAX_RATE_BP) return '单笔提成上限应在 0% 到 100% 之间';
  if (rules.volumeMinUnitPrice < 0) return '合格单最低单价不能为负';

  const seenItems = new Set<number>();
  for (const r of rules.itemRules) {
    if (seenItems.has(r.itemId)) return '指定项目规则里有重复的项目';
    seenItems.add(r.itemId);
    if (r.rateBp < 0 || r.rateBp > KANGMEI_MAX_RATE_BP) return '指定项目提成比例应在 0% 到 100% 之间';
  }
  const seenCats = new Set<string>();
  for (const c of rules.categoryRules) {
    if (!c.category) return '项目分类名称不能为空';
    if (seenCats.has(c.category)) return `项目分类「${c.category}」重复配置`;
    seenCats.add(c.category);
    if (c.rateBp < 0 || c.rateBp > KANGMEI_MAX_RATE_BP) return '项目分类提成比例应在 0% 到 100% 之间';
  }

  if (rules.mode === 'price' || rules.mode === 'combined') {
    if (rules.commissionEnabled && rules.priceTiers.length === 0) return '请至少设置一个项目价格区间';
    const sorted = [...rules.priceTiers].sort((a, b) => a.minCents - b.minCents);
    for (let i = 0; i < sorted.length; i++) {
      const t = sorted[i]!;
      if (t.minCents < 0) return '价格区间下限不能为负';
      if (t.rateBp < 0 || t.rateBp > KANGMEI_MAX_RATE_BP) return '价格区间提成比例应在 0% 到 100% 之间';
      if (i < sorted.length - 1) {
        if (t.maxCents === null) return '只有最高一档价格区间可以不设上限';
        if (t.maxCents <= t.minCents) return '价格区间上限必须大于下限';
        const next = sorted[i + 1]!;
        if (next.minCents < t.maxCents) return '项目价格区间存在重叠，请调整边界';
      } else if (t.maxCents !== null && t.maxCents <= t.minCents) {
        return '价格区间上限必须大于下限';
      }
    }
  }

  if (rules.mode === 'volume' || rules.mode === 'combined') {
    if (rules.commissionEnabled && rules.volumeTiers.length === 0) return '请至少设置一个出单量阶梯档位';
    const sorted = [...rules.volumeTiers].sort((a, b) => a.minCount - b.minCount);
    for (let i = 0; i < sorted.length; i++) {
      const t = sorted[i]!;
      if (t.minCount < 1) return '出单量阶梯起始单数至少为 1';
      if (t.rateBp < 0 || t.rateBp > KANGMEI_MAX_RATE_BP) return '出单量阶梯比例应在 0% 到 100% 之间';
      if (i < sorted.length - 1) {
        if (t.maxCount === null) return '只有最高一档出单量阶梯可以不设上限';
        if (t.maxCount < t.minCount) return '出单量阶梯上限不能小于下限';
        const next = sorted[i + 1]!;
        if (next.minCount <= t.maxCount) return '出单量阶梯区间存在重叠，请调整边界';
      } else if (t.maxCount !== null && t.maxCount < t.minCount) {
        return '出单量阶梯上限不能小于下限';
      }
    }
  }
  return null;
}

/** 一位康美部员工的基础档案（名册） */
export interface KangmeiStaffProfile {
  /** 规范化唯一标识（优先工号大写，否则账号小写） */
  sellerKey: string;
  /** 展示工号（优先 emp_no，否则登录名） */
  sellerNo: string;
  name: string;
  /** 岗位名称（如 康美部负责人 / 康美部员工） */
  title: string;
  active: boolean;
}

/** 参与计算的一条原始康美项目明细（已结账或待结账） */
export interface RawKangmeiOrderLine {
  /** 1 = 已结账或待结账正向；-1 = 反结账冲回 */
  sign: 1 | -1;
  settled: boolean;
  checkoutId: number | null;
  checkoutNo: string | null;
  checkoutAt: string;
  businessDate: string;
  lineId: number;
  tagCode: string;
  roomLabel: string;
  sellerKey: string;
  sellerNo: string;
  sellerName: string;
  source: KangmeiLineSource;
  itemId: number | null;
  itemName: string;
  category: string;
  tier: PriceTier | null;
  unitPrice: number;
  quantity: number;
  /** 挂账原价行金额（分） */
  listAmount: number;
  /** 折后净额（分，扣除单项打折与结账单级整单优惠/会员折扣/门店券分摊） */
  netAmount: number;
  /** 实际挂账时刻（用于待结账归入营业日） */
  postedAt: string;
  /** 按结账时刻匹配到的规则版本（正式口径；试算模式下由试算规则覆盖） */
  ruleVersionId: number | null;
  rules: KangmeiCommissionRules;
  /** 跨窗反结账冲回时，原正向结账单在原周期实际算得的计提快照（精确原额冲回，不受冲回当期阶梯归零影响） */
  reversalOf?: KangmeiOrderEval | null;
}

export interface KangmeiOrderEval {
  baseAmount: number;
  baseMatch: BaseMatchKind;
  baseRateBp: number;
  bonusRateBp: number;
  effectiveRateBp: number;
  tierLabel: string | null;
  baseCommission: number;
  bonusCommission: number;
  totalCommission: number;
  countForVolume: boolean;
  formula: string;
  orderRank?: number | null;
}

export interface CheckoutLineForAlloc {
  lineId: number;
  listAmount: number;
  /** 已扣 bill_line_discounts 后的单行净额（分） */
  afterLineDiscount: number;
}

export interface CheckoutDiscountPayment {
  method: 'discount' | 'member_discount' | 'store_coupon';
  amount: number;
  /** 适用的明细 ID（member_discount / store_coupon 带 coupon_lines；discount 为空代表整单） */
  lineIds: readonly number[] | null;
}

export interface CheckoutGroupBuyOffset {
  amount: number;
  lineIds: readonly number[];
}

export interface KangmeiRuleOpLookup {
  found: boolean;
  version: KangmeiRuleVersion | null;
}

export type BaseMatchKind = 'item' | 'category' | 'price' | 'volume' | 'default';

export interface ComputedKangmeiLine {
  sign: 1 | -1;
  settled: boolean;
  checkoutId: number | null;
  checkoutNo: string | null;
  checkoutAt: string;
  businessDate: string;
  lineId: number;
  tagCode: string;
  roomLabel: string;
  sellerKey: string;
  sellerNo: string;
  sellerName: string;
  source: KangmeiLineSource;
  itemId: number | null;
  itemName: string;
  category: string;
  tier: PriceTier | null;
  unitPrice: number;
  quantity: number;
  /** 计提基数金额（带符号，分） */
  baseAmount: number;
  /** 挂账原价（带符号，分） */
  listAmount: number;
  /** 折后实收（带符号，分） */
  netAmount: number;
  ruleVersionId: number | null;
  baseMatch: BaseMatchKind;
  baseRateBp: number;
  bonusRateBp: number;
  effectiveRateBp: number;
  /** 在本周期的有效出单序号（不参与冲量或被冲回配对的为 null） */
  orderRank: number | null;
  tierLabel: string | null;
  /** 基础提成（带符号，分） */
  baseCommission: number;
  /** 阶梯加成提成（带符号，分） */
  bonusCommission: number;
  /** 总提成（带符号，分） */
  totalCommission: number;
  /** 人类可读的透明计算公式 */
  formula: string;
}

export interface KangmeiStaffUnsettled {
  orderCount: number;
  amount: number;
  baseCommission: number;
  bonusCommission: number;
  totalCommission: number;
}

export interface KangmeiStaffSummaryRow {
  sellerKey: string;
  sellerNo: string;
  name: string;
  title: string;
  active: boolean;
  /** 有效出单项目数（按项目计，不按钟数；反结账冲回扣减） */
  orderCount: number;
  /** 其中命中指定项目/分类的单数 */
  designatedCount: number;
  /** 有效出单总额（按当前规则基数，分） */
  amount: number;
  /** 指定项目/分类出单额（分） */
  designatedAmount: number;
  /** 价格档/其余出单额（分） */
  priceTierAmount: number;
  /** 当前命中的最高阶梯标签 */
  tierLabel: string | null;
  /** 当前命中的最高阶梯比例（万分比） */
  tierRateBp: number;
  /** 距离下一阶梯还差几单（已到最高档或未开阶梯为 null） */
  nextTierGap: { nextLabel: string; remaining: number } | null;
  /** 基础提成合计（分） */
  baseCommission: number;
  /** 阶梯加成合计（分） */
  bonusCommission: number;
  /** 应发提成合计（分） */
  totalCommission: number;
  /** 综合提成率（万分比） */
  avgRateBp: number;
  /** 在店未结账（实时预计，不混入正式字段） */
  unsettled: KangmeiStaffUnsettled;
}

export interface KangmeiItemSummaryRow {
  itemId: number | null;
  itemName: string;
  category: string;
  orderCount: number;
  amount: number;
  totalCommission: number;
  avgRateBp: number;
  unsettledCount: number;
  unsettledCommission: number;
}

export interface KangmeiCategoryShare {
  category: string;
  orderCount: number;
  amount: number;
  commission: number;
  shareBp: number;
}

export interface KangmeiSalesTotals {
  orderCount: number;
  voidCount: number;
  amount: number;
  designatedCount: number;
  designatedAmount: number;
  priceTierCount: number;
  priceTierAmount: number;
  highPriceAmount: number;
  baseCommission: number;
  bonusCommission: number;
  totalCommission: number;
  avgRateBp: number;
  activeStaffCount: number;
  tieredStaffCount: number;
  maxEffectiveRateBp: number;
  unsettledOrderCount: number;
  unsettledAmount: number;
  unsettledCommission: number;
}

export interface KangmeiSalesSummary {
  from: string;
  to: string;
  simulated: boolean;
  ruleVersionId: number | null;
  activeRules: KangmeiCommissionRules;
  totals: KangmeiSalesTotals;
  staffRows: KangmeiStaffSummaryRow[];
  itemRows: KangmeiItemSummaryRow[];
  categories: KangmeiCategoryShare[];
}

export interface KangmeiStaffDetailResult {
  from: string;
  to: string;
  staff: KangmeiStaffSummaryRow;
  lines: ComputedKangmeiLine[];
}

const yuanText = (cents: number) => `¥${formatAmount(Math.abs(cents))}`;

/** 匹配项目价格区间 */
export function matchPriceTier(tiers: readonly KangmeiPriceTier[], unitPriceCents: number): KangmeiPriceTier | null {
  const sorted = [...tiers].sort((a, b) => a.minCents - b.minCents);
  for (const t of sorted) {
    if (unitPriceCents >= t.minCents && (t.maxCents === null || unitPriceCents < t.maxCents)) return t;
  }
  return null;
}

/** 匹配出单量阶梯档位 */
export function matchVolumeTier(tiers: readonly KangmeiVolumeTier[], count: number): KangmeiVolumeTier | null {
  if (count <= 0) return null;
  const sorted = [...tiers].sort((a, b) => a.minCount - b.minCount);
  for (const t of sorted) {
    if (count >= t.minCount && (t.maxCount === null || count <= t.maxCount)) return t;
  }
  return sorted.at(-1) && count >= sorted.at(-1)!.minCount ? sorted.at(-1)! : null;
}

/** 距离下一更高出单量阶梯还差几单 */
export function nextVolumeGap(tiers: readonly KangmeiVolumeTier[], count: number): { nextLabel: string; remaining: number } | null {
  const sorted = [...tiers].sort((a, b) => a.minCount - b.minCount);
  for (const t of sorted) {
    if (t.minCount > count && t.rateBp > 0) {
      return { nextLabel: t.label || `满${t.minCount}单`, remaining: t.minCount - count };
    }
  }
  return null;
}

/** 单笔计算纯函数（供后端计算与前端「单笔规则实时试算」共用，保证零偏差） */
/** 判断一条明细是否计入出单量阶梯（单价门槛 + 指定项目/分类 countForVolume；周期前序种子与正文计算共用同一口径） */
export function isOrderCountableForVolume(rules: KangmeiCommissionRules, input: { itemId: number | null; category: string; unitPrice: number }): boolean {
  if (input.unitPrice < rules.volumeMinUnitPrice) return false;
  const itemRule = input.itemId !== null ? rules.itemRules.find((x) => x.itemId === input.itemId) : undefined;
  if (itemRule) return itemRule.countForVolume;
  const catRule = input.category ? rules.categoryRules.find((x) => x.category === input.category) : undefined;
  if (catRule) return catRule.countForVolume;
  return true;
}

/** 整数按权重比例分摊（最大余数法，尾差按余数降序、权重降序、明细号升序落定；单行不超过 cap） */
function distributeInteger(targets: readonly { lineId: number; weight: number; cap: number }[], total: number): Map<number, number> {
  const out = new Map<number, number>();
  for (const t of targets) out.set(t.lineId, 0);
  const maxCap = targets.reduce((s, t) => s + Math.max(0, t.cap), 0);
  let remaining = Math.min(Math.max(0, Math.trunc(total)), maxCap);
  if (remaining <= 0) return out;

  // 多轮按剩余容量权重分配，避免某行触及 cap 后导致总额少分
  while (remaining > 0) {
    const active = targets.map((t) => ({ lineId: t.lineId, weight: Math.max(0, t.weight), room: Math.max(0, t.cap - (out.get(t.lineId) ?? 0)) })).filter((t) => t.room > 0);
    if (active.length === 0) break;
    const sumW = active.reduce((s, t) => s + t.weight, 0);
    const useRoom = sumW <= 0;
    const denom = useRoom ? active.reduce((s, t) => s + t.room, 0) : sumW;
    if (denom <= 0) break;

    const parts = active.map((t) => {
      const w = useRoom ? t.room : t.weight;
      const num = w * remaining;
      const floor = Math.floor(num / denom);
      const frac = num % denom;
      const take = Math.min(t.room, floor);
      return { ...t, w, take, frac, capped: floor >= t.room };
    });

    let given = 0;
    for (const p of parts) {
      if (p.take > 0) {
        out.set(p.lineId, (out.get(p.lineId) ?? 0) + p.take);
        given += p.take;
      }
    }
    remaining -= given;
    if (remaining <= 0) break;

    const uncapped = parts.filter((p) => !p.capped && p.room - p.take > 0);
    if (uncapped.length === 0) continue;
    uncapped.sort((a, b) => b.frac - a.frac || b.w - a.w || a.lineId - b.lineId);
    let distributed = 0;
    for (const p of uncapped) {
      if (remaining <= 0) break;
      out.set(p.lineId, (out.get(p.lineId) ?? 0) + 1);
      remaining -= 1;
      distributed += 1;
    }
    if (given === 0 && distributed === 0) break;
  }
  return out;
}

/**
 * 将结账单级优惠（会员折扣 member_discount、门店券 store_coupon、整单优惠/免单 discount）精确分摊到结账单内各明细行，
 * 返回每行扣除全部优惠后的折后实收净额（分）。与数据库函数 yuzu_snapshot_checkout_items 口径一致。
 */
export function allocateCheckoutLevelDiscounts(
  lines: readonly CheckoutLineForAlloc[],
  payments: readonly CheckoutDiscountPayment[],
  groupBuys: readonly CheckoutGroupBuyOffset[] = [],
): Map<number, number> {
  const rem = new Map<number, number>();
  for (const l of lines) rem.set(l.lineId, Math.max(0, Math.trunc(l.afterLineDiscount)));
  if (lines.length === 0 || payments.length === 0) return rem;

  // 1. 团购券抵扣额仅用于整单优惠的分摊基数扣减（团购券本身是客人已付核销，不属于门店优惠）
  const gcByLine = new Map<number, number>();
  for (const gb of groupBuys) {
    if (gb.amount <= 0 || gb.lineIds.length === 0) continue;
    const set = new Set(gb.lineIds);
    const eligible = lines.filter((l) => set.has(l.lineId));
    const alloc = distributeInteger(
      eligible.map((l) => ({ lineId: l.lineId, weight: rem.get(l.lineId) ?? 0, cap: Math.max(0, (rem.get(l.lineId) ?? 0) - (gcByLine.get(l.lineId) ?? 0)) })),
      gb.amount,
    );
    for (const [id, v] of alloc.entries()) gcByLine.set(id, (gcByLine.get(id) ?? 0) + v);
  }

  // 2. 会员折扣（member_discount）与门店券（store_coupon）：按各自适用的 coupon_lines 分摊
  for (const p of payments) {
    if (p.method !== 'member_discount' && p.method !== 'store_coupon') continue;
    if (p.amount <= 0) continue;
    const eligible = p.lineIds && p.lineIds.length > 0 ? lines.filter((l) => p.lineIds!.includes(l.lineId)) : lines;
    const alloc = distributeInteger(
      eligible.map((l) => ({ lineId: l.lineId, weight: l.listAmount, cap: rem.get(l.lineId) ?? 0 })),
      p.amount,
    );
    for (const [id, v] of alloc.entries()) rem.set(id, Math.max(0, (rem.get(id) ?? 0) - v));
  }

  // 3. 整单优惠 / 免单（discount）：按扣除单项折扣、会员折扣/门店券与团购券后的基数分摊
  const wholeDisc = payments.filter((p) => p.method === 'discount' && p.amount > 0).reduce((s, p) => s + p.amount, 0);
  if (wholeDisc > 0) {
    const netWeights = lines.map((l) => ({
      lineId: l.lineId,
      weight: Math.max(0, (rem.get(l.lineId) ?? 0) - (gcByLine.get(l.lineId) ?? 0)),
      cap: rem.get(l.lineId) ?? 0,
    }));
    const useFallback = netWeights.every((x) => x.weight <= 0);
    const targets = useFallback ? lines.map((l) => ({ lineId: l.lineId, weight: rem.get(l.lineId) ?? 0, cap: rem.get(l.lineId) ?? 0 })) : netWeights;
    const alloc = distributeInteger(targets, wholeDisc);
    for (const [id, v] of alloc.entries()) rem.set(id, Math.max(0, (rem.get(id) ?? 0) - v));
  }

  return rem;
}

export function evaluateSingleOrder(
  rules: KangmeiCommissionRules,
  input: {
    itemId: number | null;
    itemName: string;
    category: string;
    unitPrice: number;
    listAmount: number;
    netAmount: number;
    /** 本单在周期内的累计有效出单数（分段算为本单序号，达标全提为周期总有效出单数） */
    volumeRank: number | null;
    versionLabel?: string;
  },
): KangmeiOrderEval {
  const baseAmount = rules.baseKind === 'net' ? input.netAmount : input.listAmount;
  const countForVolume = isOrderCountableForVolume(rules, { itemId: input.itemId, category: input.category, unitPrice: input.unitPrice });

  // 提成总开关关闭：保留出单数量与金额统计，不计算提成（原有配置规则不受影响）
  if (!rules.commissionEnabled) {
    return {
      baseAmount,
      baseMatch: 'default',
      baseRateBp: 0,
      bonusRateBp: 0,
      effectiveRateBp: 0,
      tierLabel: null,
      baseCommission: 0,
      bonusCommission: 0,
      totalCommission: 0,
      countForVolume,
      formula: '提成计算已暂停（仅统计出单数量与金额）',
    };
  }

  const itemRule = input.itemId !== null ? rules.itemRules.find((x) => x.itemId === input.itemId) : undefined;
  const catRule = input.category ? rules.categoryRules.find((x) => x.category === input.category) : undefined;
  const priceTier = matchPriceTier(rules.priceTiers, input.unitPrice);

  let baseMatch: BaseMatchKind = 'default';
  let baseRateBp = rules.defaultRateBp;
  let baseDesc = `默认 ${formatRateBp(baseRateBp)}`;

  if (rules.mode === 'item') {
    if (itemRule) {
      baseMatch = 'item';
      baseRateBp = itemRule.rateBp;
      baseDesc = `指定项目 ${formatRateBp(baseRateBp)}`;
    } else if (catRule) {
      baseMatch = 'category';
      baseRateBp = catRule.rateBp;
      baseDesc = `分类「${catRule.category}」${formatRateBp(baseRateBp)}`;
    }
  } else if (rules.mode === 'price') {
    if (priceTier) {
      baseMatch = 'price';
      baseRateBp = priceTier.rateBp;
      const rangeStr = priceTier.maxCents === null ? `≥${yuanText(priceTier.minCents)}` : `${yuanText(priceTier.minCents)}–${yuanText(priceTier.maxCents)}`;
      baseDesc = `价格档(${rangeStr}) ${formatRateBp(baseRateBp)}`;
    }
  } else if (rules.mode === 'volume') {
    const vTier = countForVolume && input.volumeRank ? matchVolumeTier(rules.volumeTiers, input.volumeRank) : null;
    if (vTier) {
      baseMatch = 'volume';
      baseRateBp = vTier.rateBp;
      baseDesc = `${vTier.label || `阶梯`} ${formatRateBp(baseRateBp)}`;
    }
  } else {
    // combined 组合模式：指定项目 > 项目分类 > 项目价格区间 > 默认比例
    if (itemRule) {
      baseMatch = 'item';
      baseRateBp = itemRule.rateBp;
      baseDesc = `指定项目 ${formatRateBp(baseRateBp)}`;
    } else if (catRule) {
      baseMatch = 'category';
      baseRateBp = catRule.rateBp;
      baseDesc = `分类「${catRule.category}」${formatRateBp(baseRateBp)}`;
    } else if (priceTier) {
      baseMatch = 'price';
      baseRateBp = priceTier.rateBp;
      const rangeStr = priceTier.maxCents === null ? `≥${yuanText(priceTier.minCents)}` : `${yuanText(priceTier.minCents)}–${yuanText(priceTier.maxCents)}`;
      baseDesc = `价格档(${rangeStr}) ${formatRateBp(baseRateBp)}`;
    }
  }

  let bonusRateBp = 0;
  let effectiveRateBp = baseRateBp;
  let tierLabel: string | null = null;
  let tierDesc = '';

  if (rules.mode === 'volume') {
    const vTier = countForVolume && input.volumeRank ? matchVolumeTier(rules.volumeTiers, input.volumeRank) : null;
    tierLabel = vTier?.label ?? null;
    effectiveRateBp = Math.min(baseRateBp, rules.maxRateBp);
    baseRateBp = effectiveRateBp;
  } else if (rules.mode === 'combined') {
    const vTier = countForVolume && input.volumeRank ? matchVolumeTier(rules.volumeTiers, input.volumeRank) : null;
    tierLabel = vTier?.label ?? null;
    const vRate = vTier?.rateBp ?? 0;
    if (vTier && vRate > 0) {
      if (rules.volumeCombine === 'add') {
        effectiveRateBp = Math.min(baseRateBp + vRate, rules.maxRateBp);
        bonusRateBp = Math.max(0, effectiveRateBp - baseRateBp);
        tierDesc = ` + ${vTier.label || '阶梯'} ${formatRateBp(bonusRateBp)}`;
      } else if (rules.volumeCombine === 'override') {
        effectiveRateBp = Math.min(vRate, rules.maxRateBp);
        bonusRateBp = Math.max(0, effectiveRateBp - baseRateBp);
        baseRateBp = Math.min(baseRateBp, effectiveRateBp);
        tierDesc = ` → ${vTier.label || '阶梯'}覆盖 ${formatRateBp(effectiveRateBp)}`;
      } else {
        // max
        effectiveRateBp = Math.min(Math.max(baseRateBp, vRate), rules.maxRateBp);
        bonusRateBp = Math.max(0, effectiveRateBp - baseRateBp);
        tierDesc = bonusRateBp > 0 ? ` → ${vTier.label || '阶梯'}取高 ${formatRateBp(effectiveRateBp)}` : '';
      }
    } else {
      effectiveRateBp = Math.min(baseRateBp, rules.maxRateBp);
      baseRateBp = effectiveRateBp;
    }
  } else {
    effectiveRateBp = Math.min(baseRateBp, rules.maxRateBp);
    baseRateBp = effectiveRateBp;
  }

  const totalCommission = Math.round((baseAmount * effectiveRateBp) / 10_000);
  const baseCommission = Math.round((baseAmount * baseRateBp) / 10_000);
  const bonusCommission = totalCommission - baseCommission;

  const prefix = input.versionLabel ? `${input.versionLabel} ` : '';
  const rankNote = input.volumeRank && (rules.mode === 'volume' || rules.mode === 'combined') ? `第${input.volumeRank}单：` : '';
  const formula = `${prefix}${baseDesc}${tierDesc} = ${formatRateBp(effectiveRateBp)}（${rankNote}${yuanText(baseAmount)} × ${formatRateBp(effectiveRateBp)}）`;

  return {
    baseAmount,
    baseMatch,
    baseRateBp,
    bonusRateBp,
    effectiveRateBp,
    tierLabel,
    baseCommission,
    bonusCommission,
    totalCommission,
    countForVolume,
    formula,
  };
}

/** 计算出单量统计的周期桶键 */
function periodBucket(businessDate: string, period: KangmeiVolumePeriod): string {
  if (period === 'day') return businessDate;
  if (period === 'month') return businessDate.slice(0, 7);
  return 'range';
}

/**
 * 汇总计算康美部员工出单绩效与逐笔提成：
 *   · 仅统计 roster 中的康美部员工（在职全列，离职有单才列）；
 *   · 同结账单 + 反结账冲回在查询窗内配对抵消（不虚增出单阶梯计数，且冲回行与原行提成正负完全相抵）；
 *   · 支持分段算（progressive）与达标全提（jump）两种阶梯算法；
 *   · 在店未结账单独汇总在 unsettled，不混入已结账正式字段。
 */
export function computeKangmeiSales(params: {
  from: string;
  to: string;
  roster: readonly KangmeiStaffProfile[];
  settledLines: readonly RawKangmeiOrderLine[];
  unsettledLines: readonly RawKangmeiOrderLine[];
  activeRules: KangmeiCommissionRules;
  ruleVersionId: number | null;
  simulated?: boolean;
  /** 试算模式下用该规则覆盖全部已结账/待结账单据 */
  overrideRules?: KangmeiCommissionRules | null;
  /** 查询时段之前同周期（如月初到 from 前一天）各员工已累计的有效合格出单数，保证跨天查部分时段时分段阶梯衔接准确 */
  priorCounts?: ReadonlyMap<string, number>;
}): { summary: KangmeiSalesSummary; linesBySeller: Map<string, ComputedKangmeiLine[]> } {
  const { from, to, roster, settledLines, unsettledLines, activeRules, ruleVersionId, simulated = false, overrideRules = null, priorCounts } = params;
  const displayRules = overrideRules ?? activeRules;
  // 若当前生效方案（或试算方案）处于「暂不计算提成」纯统计模式，则整张看板按纯统计口径核算（全量出单数与金额照常统计，提成归零）
  const commissionOff = !displayRules.commissionEnabled;

  const rosterMap = new Map<string, KangmeiStaffProfile>();
  for (const s of roster) rosterMap.set(s.sellerKey, s);

  // 1. 先找出在当前查询窗内发生反结账配对（同 checkoutId + lineId 有 +1 也有 -1）的明细，防止冲回单虚增出单量阶梯
  const netByCheckoutLine = new Map<string, number>();
  for (const l of settledLines) {
    const k = `${l.checkoutId ?? 0}:${l.lineId}`;
    netByCheckoutLine.set(k, (netByCheckoutLine.get(k) ?? 0) + l.sign);
  }

  // 2. 按时间顺序统计每个员工在每个周期桶内的净有效合格出单序号
  const bucketTotals = new Map<string, number>();
  const lineRank = new Map<number, number | null>();

  const seedPrior = (sellerKey: string, bucketKey: string) => {
    const composite = `${sellerKey}::${bucketKey}`;
    if (!bucketTotals.has(composite)) {
      bucketTotals.set(composite, priorCounts?.get(composite) ?? 0);
    }
    return composite;
  };

  // 先过一遍正向净有效单（排除窗口内已冲回配对的，防冲回虚增阶梯）
  for (let i = 0; i < settledLines.length; i++) {
    const l = settledLines[i]!;
    if (!rosterMap.has(l.sellerKey)) continue;
    const rules = overrideRules ?? l.rules;
    const clKey = `${l.checkoutId ?? 0}:${l.lineId}`;
    const isPaired = (netByCheckoutLine.get(clKey) ?? 0) === 0;
    const bucketKey = periodBucket(l.businessDate, rules.volumePeriod);
    const composite = seedPrior(l.sellerKey, bucketKey);

    const countable = l.sign === -1 && !isPaired && l.reversalOf ? l.reversalOf.countForVolume : isOrderCountableForVolume(rules, { itemId: l.itemId, category: l.category, unitPrice: l.unitPrice });

    if (l.sign === 1 && !isPaired && countable) {
      const nextSigned = (bucketTotals.get(composite) ?? 0) + 1;
      bucketTotals.set(composite, nextSigned);
      lineRank.set(i, Math.max(1, nextSigned));
    } else if (isPaired && countable) {
      // 同窗冲回配对：正负两行用同一参考序号（当前已累计值或 1）确保正负提成完全抵消，且不增加净单数
      const cur = Math.max(1, bucketTotals.get(composite) ?? 1);
      lineRank.set(i, cur);
    } else if (l.sign === -1 && countable) {
      // 跨窗反结账冲回：优先还原原单计提快照，同时在当前周期桶做带符号 -1 扣减，避免后续新单虚高进档
      const prev = bucketTotals.get(composite) ?? 0;
      lineRank.set(i, l.reversalOf?.orderRank ?? Math.max(1, prev));
      bucketTotals.set(composite, prev - 1);
    } else {
      lineRank.set(i, null);
    }
  }

  // 3. 逐条计算已结账明细提成（支持分段算 progressive 与达标全提 jump）
  const linesBySeller = new Map<string, ComputedKangmeiLine[]>();
  const computedSettled: ComputedKangmeiLine[] = [];
  let voidCount = 0;

  for (let i = 0; i < settledLines.length; i++) {
    const l = settledLines[i]!;
    if (!rosterMap.has(l.sellerKey)) continue;
    if (l.sign === -1) voidCount += 1;
    const rules = overrideRules ?? l.rules;
    const clKey = `${l.checkoutId ?? 0}:${l.lineId}`;
    const isPaired = (netByCheckoutLine.get(clKey) ?? 0) === 0;
    const bucketKey = periodBucket(l.businessDate, rules.volumePeriod);
    const composite = `${l.sellerKey}::${bucketKey}`;
    const totalInBucket = Math.max(0, bucketTotals.get(composite) ?? 0);
    const rawRank = lineRank.get(i) ?? null;
    const vId = overrideRules ? null : l.ruleVersionId;
    const versionLabel = simulated ? '试算' : vId !== null ? `v${vId}` : '默认';

    let ev: KangmeiOrderEval;
    let effectiveRank: number | null;
    let formulaText: string;

    if (commissionOff) {
      effectiveRank = null;
      ev = evaluateSingleOrder(
        { ...rules, commissionEnabled: false },
        {
          itemId: l.itemId,
          itemName: l.itemName,
          category: l.category,
          unitPrice: l.unitPrice,
          listAmount: l.listAmount,
          netAmount: l.netAmount,
          volumeRank: null,
          versionLabel,
        },
      );
      formulaText = l.sign === -1 ? '提成计算已暂停（反结账冲回，仅扣减出单数与金额）' : ev.formula;
    } else if (l.sign === -1 && !isPaired && l.reversalOf) {
      // 跨窗反结账：严格按原正向单在原周期实际算得的计提结果原额冲回，避免跨月/跨期少扣阶梯加成
      ev = l.reversalOf;
      effectiveRank = l.reversalOf.orderRank ?? rawRank;
      formulaText = `${ev.formula}（跨期反结账原额冲回）`;
    } else {
      effectiveRank = rawRank === null ? null : rules.volumeCalc === 'jump' ? Math.max(rawRank, totalInBucket) : rawRank;
      ev = evaluateSingleOrder(rules, {
        itemId: l.itemId,
        itemName: l.itemName,
        category: l.category,
        unitPrice: l.unitPrice,
        listAmount: l.listAmount,
        netAmount: l.netAmount,
        volumeRank: effectiveRank,
        versionLabel,
      });
      formulaText = l.sign === -1 ? `${ev.formula}（反结账冲回）` : ev.formula;
    }

    const row: ComputedKangmeiLine = {
      sign: l.sign,
      settled: true,
      checkoutId: l.checkoutId,
      checkoutNo: l.checkoutNo,
      checkoutAt: l.checkoutAt,
      businessDate: l.businessDate,
      lineId: l.lineId,
      tagCode: l.tagCode,
      roomLabel: l.roomLabel,
      sellerKey: l.sellerKey,
      sellerNo: l.sellerNo,
      sellerName: l.sellerName,
      source: l.source,
      itemId: l.itemId,
      itemName: l.itemName,
      category: l.category,
      tier: l.tier,
      unitPrice: l.unitPrice,
      quantity: l.quantity,
      baseAmount: l.sign * ev.baseAmount,
      listAmount: l.sign * l.listAmount,
      netAmount: l.sign * l.netAmount,
      ruleVersionId: vId,
      baseMatch: ev.baseMatch,
      baseRateBp: ev.baseRateBp,
      bonusRateBp: ev.bonusRateBp,
      effectiveRateBp: ev.effectiveRateBp,
      orderRank: effectiveRank,
      tierLabel: ev.tierLabel,
      baseCommission: l.sign * ev.baseCommission,
      bonusCommission: l.sign * ev.bonusCommission,
      totalCommission: l.sign * ev.totalCommission,
      formula: formulaText,
    };
    computedSettled.push(row);
    const list = linesBySeller.get(l.sellerKey) ?? [];
    list.push(row);
    linesBySeller.set(l.sellerKey, list);
  }

  // 4. 逐条估算在店未结账明细（接续已结账计数，单独记在 unsettled）
  const unsettledBucketRunning = new Map(bucketTotals);
  const computedUnsettled: ComputedKangmeiLine[] = [];
  for (const u of unsettledLines) {
    if (!rosterMap.has(u.sellerKey)) continue;
    const rules = overrideRules ?? activeRules;
    const bucketKey = periodBucket(u.businessDate, rules.volumePeriod);
    const composite = `${u.sellerKey}::${bucketKey}`;
    const countable = isOrderCountableForVolume(rules, { itemId: u.itemId, category: u.category, unitPrice: u.unitPrice });
    let rank: number | null = null;
    if (countable) {
      const nextSigned = (unsettledBucketRunning.get(composite) ?? 0) + 1;
      unsettledBucketRunning.set(composite, nextSigned);
      rank = Math.max(1, nextSigned);
    }
    const versionLabel = simulated ? '试算' : ruleVersionId !== null ? `v${ruleVersionId}` : '默认';
    const ev = evaluateSingleOrder(rules, {
      itemId: u.itemId,
      itemName: u.itemName,
      category: u.category,
      unitPrice: u.unitPrice,
      listAmount: u.listAmount,
      netAmount: u.netAmount,
      volumeRank: rank,
      versionLabel,
    });
    const row: ComputedKangmeiLine = {
      sign: 1,
      settled: false,
      checkoutId: null,
      checkoutNo: null,
      checkoutAt: u.postedAt,
      businessDate: u.businessDate,
      lineId: u.lineId,
      tagCode: u.tagCode,
      roomLabel: u.roomLabel,
      sellerKey: u.sellerKey,
      sellerNo: u.sellerNo,
      sellerName: u.sellerName,
      source: u.source,
      itemId: u.itemId,
      itemName: u.itemName,
      category: u.category,
      tier: u.tier,
      unitPrice: u.unitPrice,
      quantity: u.quantity,
      baseAmount: ev.baseAmount,
      listAmount: u.listAmount,
      netAmount: u.netAmount,
      ruleVersionId: simulated ? null : ruleVersionId,
      baseMatch: ev.baseMatch,
      baseRateBp: ev.baseRateBp,
      bonusRateBp: ev.bonusRateBp,
      effectiveRateBp: ev.effectiveRateBp,
      orderRank: rank,
      tierLabel: ev.tierLabel,
      baseCommission: ev.baseCommission,
      bonusCommission: ev.bonusCommission,
      totalCommission: ev.totalCommission,
      formula: commissionOff ? '在店待结账（仅统计出单数量与金额）' : `${ev.formula}（在店待结账预计）`,
    };
    computedUnsettled.push(row);
    const list = linesBySeller.get(u.sellerKey) ?? [];
    list.push(row);
    linesBySeller.set(u.sellerKey, list);
  }

  // 5. 聚合员工汇总表（在职康美员工全列，离职有单才列）
  const staffMap = new Map<string, KangmeiStaffSummaryRow>();
  const ensureStaff = (sellerKey: string): KangmeiStaffSummaryRow => {
    const had = staffMap.get(sellerKey);
    if (had) return had;
    const p = rosterMap.get(sellerKey)!;
    const row: KangmeiStaffSummaryRow = {
      sellerKey: p.sellerKey,
      sellerNo: p.sellerNo,
      name: p.name,
      title: p.title,
      active: p.active,
      orderCount: 0,
      designatedCount: 0,
      amount: 0,
      designatedAmount: 0,
      priceTierAmount: 0,
      tierLabel: null,
      tierRateBp: 0,
      nextTierGap: null,
      baseCommission: 0,
      bonusCommission: 0,
      totalCommission: 0,
      avgRateBp: 0,
      unsettled: { orderCount: 0, amount: 0, baseCommission: 0, bonusCommission: 0, totalCommission: 0 },
    };
    staffMap.set(sellerKey, row);
    return row;
  };
  for (const p of roster) if (p.active) ensureStaff(p.sellerKey);

  // 项目汇总 & 分类占比
  const itemMap = new Map<string, KangmeiItemSummaryRow>();
  const catMap = new Map<string, { orderCount: number; amount: number; commission: number }>();

  let highPriceAmount = 0;
  let maxEffectiveRateBp = 0;
  let designatedCountTotal = 0;
  let designatedAmountTotal = 0;
  let priceTierCountTotal = 0;
  let priceTierAmountTotal = 0;

  for (const l of computedSettled) {
    const s = ensureStaff(l.sellerKey);
    s.orderCount += l.sign;
    s.amount += l.baseAmount;
    s.baseCommission += l.baseCommission;
    s.bonusCommission += l.bonusCommission;
    s.totalCommission += l.totalCommission;
    if (l.baseMatch === 'item' || l.baseMatch === 'category') {
      s.designatedCount += l.sign;
      s.designatedAmount += l.baseAmount;
      designatedCountTotal += l.sign;
      designatedAmountTotal += l.baseAmount;
    } else {
      s.priceTierAmount += l.baseAmount;
      priceTierCountTotal += l.sign;
      priceTierAmountTotal += l.baseAmount;
    }
    if (l.unitPrice >= 100_000) highPriceAmount += l.baseAmount;
    if (l.sign === 1 && l.effectiveRateBp > maxEffectiveRateBp) maxEffectiveRateBp = l.effectiveRateBp;

    const ik = l.itemId !== null ? `id:${l.itemId}` : `name:${l.itemName}`;
    const ir = itemMap.get(ik) ?? {
      itemId: l.itemId,
      itemName: l.itemName,
      category: l.category || '未分类',
      orderCount: 0,
      amount: 0,
      totalCommission: 0,
      avgRateBp: 0,
      unsettledCount: 0,
      unsettledCommission: 0,
    };
    ir.orderCount += l.sign;
    ir.amount += l.baseAmount;
    ir.totalCommission += l.totalCommission;
    itemMap.set(ik, ir);

    const ck = l.category || '未分类';
    const cr = catMap.get(ck) ?? { orderCount: 0, amount: 0, commission: 0 };
    cr.orderCount += l.sign;
    cr.amount += l.baseAmount;
    cr.commission += l.totalCommission;
    catMap.set(ck, cr);
  }

  for (const u of computedUnsettled) {
    const s = ensureStaff(u.sellerKey);
    s.unsettled.orderCount += 1;
    s.unsettled.amount += u.baseAmount;
    s.unsettled.baseCommission += u.baseCommission;
    s.unsettled.bonusCommission += u.bonusCommission;
    s.unsettled.totalCommission += u.totalCommission;

    const ik = u.itemId !== null ? `id:${u.itemId}` : `name:${u.itemName}`;
    const ir = itemMap.get(ik) ?? {
      itemId: u.itemId,
      itemName: u.itemName,
      category: u.category || '未分类',
      orderCount: 0,
      amount: 0,
      totalCommission: 0,
      avgRateBp: 0,
      unsettledCount: 0,
      unsettledCommission: 0,
    };
    ir.unsettledCount += 1;
    ir.unsettledCommission += u.totalCommission;
    itemMap.set(ik, ir);
  }

  const targetBucket = periodBucket(to, displayRules.volumePeriod);
  let tieredStaffCount = 0;
  let totalOrderCount = 0;
  let totalAmount = 0;
  let totalBase = 0;
  let totalBonus = 0;
  let totalCommission = 0;
  let unsettledOrderCount = 0;
  let unsettledAmount = 0;
  let unsettledCommission = 0;

  const staffRows: KangmeiStaffSummaryRow[] = [];
  for (const s of staffMap.values()) {
    s.avgRateBp = s.amount > 0 ? Math.round((s.totalCommission * 10_000) / s.amount) : 0;
    const curBucketCount = bucketTotals.get(`${s.sellerKey}::${targetBucket}`) ?? s.orderCount;
    if (!commissionOff && (displayRules.mode === 'volume' || displayRules.mode === 'combined')) {
      const vt = matchVolumeTier(displayRules.volumeTiers, Math.max(0, curBucketCount));
      s.tierLabel = vt?.label ?? (displayRules.volumeTiers[0]?.label || 'L0 基础');
      s.tierRateBp = vt?.rateBp ?? 0;
      s.nextTierGap = nextVolumeGap(displayRules.volumeTiers, Math.max(0, curBucketCount));
      if (s.tierRateBp > 0) tieredStaffCount += 1;
    }
    totalOrderCount += s.orderCount;
    totalAmount += s.amount;
    totalBase += s.baseCommission;
    totalBonus += s.bonusCommission;
    totalCommission += s.totalCommission;
    unsettledOrderCount += s.unsettled.orderCount;
    unsettledAmount += s.unsettled.amount;
    unsettledCommission += s.unsettled.totalCommission;
    staffRows.push(s);
  }

  staffRows.sort((a, b) => b.totalCommission - a.totalCommission || b.amount - a.amount || a.sellerNo.localeCompare(b.sellerNo));

  // 每个员工明细按时间倒序展示
  for (const list of linesBySeller.values()) {
    list.sort((a, b) => {
      if (a.settled !== b.settled) return a.settled ? 1 : -1;
      return b.checkoutAt.localeCompare(a.checkoutAt) || b.lineId - a.lineId;
    });
  }

  const itemRows: KangmeiItemSummaryRow[] = [...itemMap.values()]
    .map((x) => ({ ...x, avgRateBp: x.amount > 0 ? Math.round((x.totalCommission * 10_000) / x.amount) : 0 }))
    .sort((a, b) => b.amount - a.amount || b.orderCount - a.orderCount);

  const categories: KangmeiCategoryShare[] = [...catMap.entries()]
    .map(([category, v]) => ({
      category,
      orderCount: v.orderCount,
      amount: v.amount,
      commission: v.commission,
      shareBp: totalAmount > 0 ? Math.round((v.amount * 10_000) / totalAmount) : 0,
    }))
    .sort((a, b) => b.amount - a.amount);

  return {
    summary: {
      from,
      to,
      simulated,
      ruleVersionId: simulated ? null : ruleVersionId,
      activeRules: displayRules,
      totals: {
        orderCount: totalOrderCount,
        voidCount,
        amount: totalAmount,
        designatedCount: designatedCountTotal,
        designatedAmount: designatedAmountTotal,
        priceTierCount: priceTierCountTotal,
        priceTierAmount: priceTierAmountTotal,
        highPriceAmount,
        baseCommission: totalBase,
        bonusCommission: totalBonus,
        totalCommission,
        avgRateBp: totalAmount > 0 ? Math.round((totalCommission * 10_000) / totalAmount) : 0,
        activeStaffCount: roster.filter((r) => r.active).length,
        tieredStaffCount,
        maxEffectiveRateBp,
        unsettledOrderCount,
        unsettledAmount,
        unsettledCommission,
      },
      staffRows,
      itemRows,
      categories,
    },
    linesBySeller,
  };
}

/** 按姓名、工号或拼音首字母匹配康美部员工 */
export function matchesKangmeiStaff(query: string, row: Pick<KangmeiStaffSummaryRow, 'sellerNo' | 'name' | 'title'>): boolean {
  return matchesQuery(query, [row.name, row.sellerNo, row.title]);
}

/** 构造待结账单据所在门店营业日 */
export function unsettledBusinessDate(postedAt: Date | string, clock: { tz: string; startHour: number }): string {
  return businessDateOf(new Date(postedAt), clock.tz, clock.startHour);
}
