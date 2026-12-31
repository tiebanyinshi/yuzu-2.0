// 消费项目的多档价格与属性（店主 2026-10-27 #8）。前后端共用。
//
// 同一项目可设「标准 / 专业 / 优选」多档价格，某一档不提供时不设；力道、精油、热疗、「超人气」是项目属性，不影响计价。
// 不带档位的请求（升级前留下的待确认请求、旧页面）按默认档计价：标准 → 专业 → 优选中第一个提供的。

export const PRICE_TIERS = ['standard', 'professional', 'premium'] as const;
export type PriceTier = (typeof PRICE_TIERS)[number];
export const PRICE_TIER_LABELS: Record<PriceTier, string> = { standard: '标准', professional: '专业', premium: '优选' };

export const STRENGTHS = ['light', 'medium', 'strong'] as const;
export type Strength = (typeof STRENGTHS)[number];

/** 钟型（12.08 第 3 批，正式表时长后面的括号）：单钟 / 双钟 */
export const CLOCK_KINDS = ['single', 'double'] as const;
export type ClockKind = (typeof CLOCK_KINDS)[number];
export const CLOCK_KIND_LABELS: Record<ClockKind, string> = { single: '单钟', double: '双钟' };

/** 三档场所属性（MC2）：room 房厅可排房 / pool_bath 泡池助浴 / bath_care 浴区护理 */
export const ITEM_VENUE_SCOPES = ['room', 'pool_bath', 'bath_care'] as const;
export type ItemVenueScope = (typeof ITEM_VENUE_SCOPES)[number];

/**
 * 半个项目的价格（分）：双钟项目加单钟（半个项目）按客人这一档价格的一半，四舍五入到整分、至少 1 分。
 * 加钟入账（clockroom.ts quoteExtension）与商品库的半价编码（-4 专业加单钟、-5 资深加单钟）用的是这同一个算法
 */
export const halfClockCents = (cents: number): number => Math.max(1, Math.round(cents / 2));

/** 项目时长一句：「70 分钟 · 单钟」；没填时长的「时长待补」 */
export const itemDurationText = (i: { durationMinutes: number | null; clockKind?: ClockKind | null }): string =>
  i.durationMinutes ? `${i.durationMinutes} 分钟${i.clockKind ? ` · ${CLOCK_KIND_LABELS[i.clockKind]}` : ''}` : '时长待补';
export const STRENGTH_LABELS: Record<Strength, string> = { light: '轻柔', medium: '适中', strong: '强劲' };

export interface TierPrice {
  tier: PriceTier;
  price: number;
}

/** 默认档：标准 → 专业 → 优选中第一个提供的 */
/** 护理类项目（8.0.8，F1）：类别或名称含「护理」——新建时默认「需要技师」（钟房能派钟），店主可在后台「技师」里取消 */
export const isCareItem = (category: string, name: string) => category.includes('护理') || name.includes('护理');

export function defaultTier(prices: readonly TierPrice[]): PriceTier | null {
  for (const t of PRICE_TIERS) if (prices.some((p) => p.tier === t)) return t;
  return null;
}

export function tierPrice(prices: readonly TierPrice[], tier: PriceTier): number | null {
  return prices.find((p) => p.tier === tier)?.price ?? null;
}

/** 按「标准、专业、优选」排序 */
export function sortTiers<T extends { tier: PriceTier }>(prices: readonly T[]): T[] {
  return [...prices].sort((a, b) => PRICE_TIERS.indexOf(a.tier) - PRICE_TIERS.indexOf(b.tier));
}

/**
 * 明细名称（随明细留存）：多档项目带上档位，例如「日式指压（专业）」；只有一档的项目只写名称。
 * labels：需要技师的项目传技师的叫法（12.08 起「资深」，TECH_TIER_LABELS），菜品照旧「优选」
 */
export function lineName(name: string, prices: readonly TierPrice[], tier: PriceTier, labels: Record<PriceTier, string> = PRICE_TIER_LABELS): string {
  return prices.length > 1 ? `${name}（${labels[tier]}）` : name;
}

/** 项目属性的简短标签，例如「力道适中」「精油」「热疗」「超人气」 */
export function itemTags(item: { strength: Strength | null; essentialOil: boolean; heatTherapy: boolean; popular: boolean }): string[] {
  return [...(item.strength ? [`力道${STRENGTH_LABELS[item.strength]}`] : []), ...(item.essentialOil ? ['精油'] : []), ...(item.heatTherapy ? ['热疗'] : []), ...(item.popular ? ['超人气'] : [])];
}

// ───────────── 点单页的分类切换（价目表重做第一批，PC19）─────────────
// 价目表来的项目按价目表的分类（名称与顺序和表格一致）；不是价目表来的按收银项目的类别，排在后面。

export interface ItemCategoryTab {
  key: string;
  label: string;
  /** 上一级（零点菜品的餐段、工作表名）；不是价目表来的为空 */
  group: string;
  count: number;
  /** 唯一项目分类 ID（按摩项目） */
  roomGroupId?: number | null;
  /** 挂在唯一项目分类上的数字快捷键（1–9） */
  hotkey?: string | null;
}

type TabItem = {
  category: string;
  catalogCategory?: { code: string; name: string; group: string; sort: number } | null;
  roomGroupId?: number | null;
  roomGroup?: string | null;
  roomGroupSortOrder?: number | null;
  roomGroupHotkey?: string | null;
};

/** 一个项目在分类切换里属于哪一格：归属唯一项目分类的按 group:<id>（改名不丢 Tab 定位），其余照价目表分类或收银分类 */
export const itemCategoryKey = (i: TabItem): string => (i.roomGroupId != null && i.roomGroup ? `group:${i.roomGroupId}` : i.catalogCategory ? i.catalogCategory.code : `item:${i.category || '其他'}`);

/** 分类切换的各格（不含「全部」）：按摩项目按唯一项目分类顺序，其余价目表按表格顺序，非价目表按出现先后 */
export function itemCategoryTabs(items: readonly TabItem[]): ItemCategoryTab[] {
  const tabs = new Map<string, ItemCategoryTab & { sort: number; order: number }>();
  items.forEach((i, order) => {
    const key = itemCategoryKey(i);
    const had = tabs.get(key);
    if (had) {
      had.count += 1;
      return;
    }
    if (i.roomGroupId != null && i.roomGroup) {
      const sort = i.roomGroupSortOrder != null ? 3000 + i.roomGroupSortOrder : (i.catalogCategory?.sort ?? 3999);
      tabs.set(key, {
        key,
        label: i.roomGroup,
        group: i.catalogCategory?.group ?? '按摩及助浴价格',
        count: 1,
        roomGroupId: i.roomGroupId,
        hotkey: i.roomGroupHotkey ?? null,
        sort,
        order,
      });
      return;
    }
    const c = i.catalogCategory;
    tabs.set(key, { key, label: c ? c.name : i.category || '其他', group: c?.group ?? '', count: 1, sort: c ? c.sort : Number.MAX_SAFE_INTEGER, order });
  });
  const list = [...tabs.values()].sort((a, b) => a.sort - b.sort || a.order - b.order);
  const dup = new Set(list.map((t) => t.label).filter((l, i, all) => all.indexOf(l) !== i));
  return list.map(({ key, label, group, count, roomGroupId, hotkey }) => ({
    key,
    label: dup.has(label) && group ? `${group} · ${label}` : label,
    group,
    count,
    ...(roomGroupId !== undefined ? { roomGroupId } : {}),
    ...(hotkey !== undefined ? { hotkey } : {}),
  }));
}

/** 分类的数字快捷键（12.08 第 3 批 / 2026-12-31 MC5）：优先用唯一项目分类挂的 hotkey，其余兼容 item_category_keys 或按先后 1–9 */
export const CATEGORY_HOTKEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;
export type CategoryHotkeys = Record<string, string>;
/** 一格分类的名字（快捷键按它对）：门店自己的分类按分类名，其余按标签名 */
export const categoryTabName = (t: Pick<ItemCategoryTab, 'key' | 'label'>) => (t.key.startsWith('item:') ? t.key.slice(5) : t.label);
/** 各格分类的快捷键：唯一项目分类自带的 hotkey 优先；有手工配置的按配置（含 item_category_keys），全都没有的按先后 1–9 */
export function categoryHotkeyMap(tabs: readonly Pick<ItemCategoryTab, 'key' | 'label' | 'hotkey'>[], keys: CategoryHotkeys | null | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const hasGroupHotkey = tabs.some((t) => !!t.hotkey);
  const set = (keys && Object.keys(keys).length > 0) || hasGroupHotkey;
  tabs.forEach((t, i) => {
    const k = t.hotkey ?? (set ? keys?.[categoryTabName(t)] : CATEGORY_HOTKEYS[i]);
    if (k) out.set(t.key, k);
  });
  return out;
}

/**
 * 敲「/数字」按分类筛项目（12.08 第 3 批，TK14：选选项时数字键是选第几个，所以分类前面加一个「/」隔开）。
 * 不是「/数字」返回 null；是的话返回那一类的名字与项目（没有这个键的分类为 null 名字、空列表）
 */
export function itemsByHotkey<T extends TabItem>(raw: string, items: readonly T[], keys: CategoryHotkeys | null | undefined): { name: string | null; items: T[] } | null {
  const m = /^[/／]\s*([1-9])$/.exec(raw.trim());
  if (!m) return null;
  const tabs = itemCategoryTabs(items);
  const map = categoryHotkeyMap(tabs, keys);
  const tab = tabs.find((t) => map.get(t.key) === m[1]);
  return tab ? { name: categoryTabName(tab), items: items.filter((i) => itemCategoryKey(i) === tab.key) } : { name: null, items: [] };
}

/** 点单时搜项目（重做第五批）：名称、价目表编号或商品库的 SKU 编码（店主 2026-12-11），不分大小写、不管空格，包含就算 */
export function matchesItemSearch(i: { name: string; catalogCode?: string | null; skuCode?: string | null; catalogCategory?: { name: string } | null }, q: string): boolean {
  const k = q.replace(/\s+/g, '').toLowerCase();
  if (!k) return true;
  const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase();
  return (
    norm(i.name).includes(k) ||
    (!!i.catalogCode && norm(i.catalogCode).includes(k)) ||
    (!!i.skuCode && norm(i.skuCode).includes(k)) ||
    (!!i.catalogCategory && norm(i.catalogCategory.name).includes(k))
  );
}
