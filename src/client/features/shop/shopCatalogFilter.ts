// 采购商城（/erp/shop）大类 / 小类分类树与检索纯逻辑（店主 2026-12-29：按大类小类逐级查找，左侧分类树可收起）：
// 优先复用服务端统一分类（/api/inventory/pick-groups/materials，按 material_categories 编码排序并补条形码/旧编码），
// 尚未取到或新建物料尚未进入缓存时自动按物料自身「大类/小类」文字兜底。

import { pinyinInitials } from '@shared/pinyin-initials';
import { splitCategory, toPickBrief, type PickGroup, type PickGroupsBrief } from '@shared/pick-groups';
import type { ShopItem } from '@shared/shop';

/** 当前分类定位：null = 全部商品；仅 major = 整个大类；major + minor = 指定小类 */
export type ShopCategoryScope = { major: string; minor?: string } | null;

interface ShopMinorNode {
  minor: string;
  label: string;
  count: number;
}

export interface ShopMajorNode {
  major: string;
  label: string;
  count: number;
  /** 仅有一个无名小类（如未分类、无斜杠旧分类）时为空数组，不再多出一层 */
  minors: ShopMinorNode[];
}

interface ShopIndexedItem {
  item: ShopItem;
  group: PickGroup;
  searchText: string;
  initials: string;
}

interface ShopCatalogIndex {
  groups: readonly PickGroup[];
  indexed: readonly ShopIndexedItem[];
}

export const majorLabel = (major: string) => major || '未分类';
export const minorLabel = (minor: string) => minor || '未分小类';

const plain = (s: string) => s.replace(/\s+/g, '').toLowerCase();

/** 兼容旧版 sessionStorage 里的扁平分类串（"大类/小类"） */
export function parseLegacyCategory(cat: string | null | undefined): ShopCategoryScope {
  if (!cat) return null;
  if (cat === '未分类') return { major: '' };
  const g = splitCategory(cat);
  return g.minor ? { major: g.major, minor: g.minor } : { major: g.major };
}

/** 建立商品索引与分类顺序（保持 c.items 既有的可下单优先排序，只补充归属大小类与检索串） */
export function buildShopIndex(items: readonly ShopItem[], brief?: PickGroupsBrief): ShopCatalogIndex {
  const known = new Map(brief?.items.map((i) => [i.id, i]));
  const rawGroups = items.map((i) => {
    const found = known.get(i.material.id);
    const group = found && found.groups.length > 0 ? brief!.groups[found.groups[0]!]! : splitCategory(i.material.category);
    return { id: i.material.id, groups: [group], keys: found?.keys ?? '' };
  });
  const sorted = toPickBrief(brief?.groups ?? [], rawGroups);
  const indexed: ShopIndexedItem[] = items.map((item, idx) => {
    const entry = sorted.items[idx]!;
    const group = sorted.groups[entry.groups[0]!] ?? { major: '', minor: '' };
    const m = item.material;
    const catText = group.minor ? `${majorLabel(group.major)}/${group.minor}` : majorLabel(group.major);
    return {
      item,
      group,
      searchText: [m.name, m.code, ...(m.formerCodes ?? []), m.specification, m.category, catText, entry.keys ?? ''].map((s) => plain(s ?? '')).join(' '),
      initials: pinyinInitials(m.name),
    };
  });
  return { groups: sorted.groups, indexed };
}

/** 空格隔开的词段需全部命中：原文子串，或纯英文字母命中名称拼音首字母 */
function matchesKeyword(entry: ShopIndexedItem, kw: string): boolean {
  const words = kw.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  return words.every((w) => entry.searchText.includes(w) || (/^[a-z]+$/.test(w) && entry.initials.includes(w)));
}

function withinScope(group: PickGroup, scope: ShopCategoryScope): boolean {
  if (!scope) return true;
  if (group.major !== scope.major) return false;
  return scope.minor === undefined || group.minor === scope.minor;
}

interface ShopCatalogFiltered {
  /** 生效中的分类（若门店切换后原分类已不存在，则自动回到 null） */
  effectiveScope: ShopCategoryScope;
  /** 命中当前分类 + 搜索词 + 仅看可下单的商品 */
  entries: ShopIndexedItem[];
  /** 在当前搜索词 + 仅看可下单下，全部分类的命中总数 */
  allCount: number;
  /** 当前限定在某分类下时，其他分类里同样匹配当前搜索词 + 仅看可下单的商品数 */
  elsewhereCount: number;
  /** 按分类表顺序排好的大类 / 小类树，计数随搜索词与「仅看可下单」实时更新 */
  majors: ShopMajorNode[];
}

export function filterShopCatalog(index: ShopCatalogIndex, opts: { scope: ShopCategoryScope; kw: string; onlyQuoted: boolean }): ShopCatalogFiltered {
  const majorMap = new Map<string, { major: string; count: number; minors: Map<string, number> }>();
  for (const g of index.groups) {
    let m = majorMap.get(g.major);
    if (!m) {
      m = { major: g.major, count: 0, minors: new Map() };
      majorMap.set(g.major, m);
    }
    if (!m.minors.has(g.minor)) m.minors.set(g.minor, 0);
  }

  // 先按「仅看可下单 + 搜索词」筛出全局命中，同步统计各大类 / 小类计数
  const baseMatched: ShopIndexedItem[] = [];
  for (const entry of index.indexed) {
    if (opts.onlyQuoted && entry.item.purchasable === 0) continue;
    if (!matchesKeyword(entry, opts.kw)) continue;
    baseMatched.push(entry);
    const m = majorMap.get(entry.group.major);
    if (m) {
      m.count += 1;
      m.minors.set(entry.group.minor, (m.minors.get(entry.group.minor) ?? 0) + 1);
    }
  }

  const majors: ShopMajorNode[] = [...majorMap.values()].map((m) => {
    const minors: ShopMinorNode[] = [...m.minors.entries()].map(([minor, count]) => ({
      minor,
      label: minorLabel(minor),
      count,
    }));
    const singleUnnamed = minors.length === 1 && minors[0]!.minor === '';
    return {
      major: m.major,
      label: majorLabel(m.major),
      count: m.count,
      minors: singleUnnamed ? [] : minors,
    };
  });

  // 校验选中的分类仍在当前目录里；若切门店后不存在则自动回退到全部
  let effectiveScope: ShopCategoryScope = opts.scope;
  if (effectiveScope) {
    const foundMajor = majors.find((m) => m.major === effectiveScope!.major);
    if (!foundMajor) effectiveScope = null;
    else if (effectiveScope.minor !== undefined && !foundMajor.minors.some((x) => x.minor === effectiveScope!.minor)) {
      effectiveScope = { major: foundMajor.major };
    }
  }

  const entries = effectiveScope ? baseMatched.filter((e) => withinScope(e.group, effectiveScope)) : baseMatched;
  const allCount = baseMatched.length;
  const elsewhereCount = effectiveScope ? allCount - entries.length : 0;

  return { effectiveScope, entries, allCount, elsewhereCount, majors };
}

interface FilteredMajorBranch {
  node: ShopMajorNode;
  minors: ShopMinorNode[];
  matchedByMajor: boolean;
}

/** 在左侧分类树或快速切类弹窗里按分类名 / 拼音首字母过滤大类与小类 */
export function filterCategoryTree(majors: readonly ShopMajorNode[], query: string): FilteredMajorBranch[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return majors.map((node) => ({ node, minors: node.minors, matchedByMajor: false }));
  }
  const hitText = (label: string) => {
    const low = label.toLowerCase();
    const py = pinyinInitials(label);
    return words.every((w) => low.includes(w) || (/^[a-z]+$/.test(w) && py.includes(w)));
  };
  const out: FilteredMajorBranch[] = [];
  for (const node of majors) {
    const byMajor = hitText(node.label);
    if (byMajor) {
      out.push({ node, minors: node.minors, matchedByMajor: true });
      continue;
    }
    const matchedMinors = node.minors.filter((min) => hitText(`${node.label} ${min.label}`));
    if (matchedMinors.length > 0) {
      out.push({ node, minors: matchedMinors, matchedByMajor: false });
    }
  }
  return out;
}
