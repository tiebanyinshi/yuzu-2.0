// SKU 维护「物品资料」的分类下拉（店主 2026-12-11，ES30，docs/ERP_SUPPLY_1209.md 第 15 节）：不用输入，单独一个下拉选分类。
// 分类是物品资料上的一段字，SCM 导入的写成「大类/子类」（如「食品类/蔬菜」，material-import-format.ts 的 scmCategory）。
// 同一个大类下有两种以上分类的收成一组：组里先是「全部 X」（这个大类下的都算），再是各个子类；只有一种的直接列整段。
// 没填分类的列在最后叫「未分类」。只看页面上已经取回来的物品资料，不另取数。

/** 下拉的值：'' 全部；'cat:<分类原文>' 只看这一种（'cat:' 是未分类）；'major:<大类>' 这个大类下的都算 */
export type CategoryPick = string;

export interface CategoryOption {
  value: CategoryPick;
  label: string;
  count: number;
}

export interface CategoryGroup {
  /** 大类；null 表示不分组、直接列的一项（options 只有这一项） */
  major: string | null;
  options: CategoryOption[];
}

export const UNCATEGORIZED = '未分类';

const majorOf = (category: string) => {
  const i = category.indexOf('/');
  return i > 0 ? category.slice(0, i) : category;
};

/** 按物品资料算下拉的选项：大类按名称排，未分类排最后；每项带件数（停用的也算，表里照样列着） */
export function categoryGroups(materials: readonly { category: string }[]): CategoryGroup[] {
  const counts = new Map<string, number>();
  for (const m of materials) {
    const c = m.category.trim();
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const byMajor = new Map<string, string[]>();
  for (const c of counts.keys()) {
    if (!c) continue;
    const major = majorOf(c);
    byMajor.set(major, [...(byMajor.get(major) ?? []), c]);
  }
  const zh = (a: string, b: string) => a.localeCompare(b, 'zh-Hans-CN');
  const groups: CategoryGroup[] = [...byMajor.keys()].sort(zh).map((major) => {
    const cats = byMajor.get(major)!.sort(zh);
    if (cats.length === 1) return { major: null, options: [{ value: `cat:${cats[0]}`, label: cats[0]!, count: counts.get(cats[0]!)! }] };
    const total = cats.reduce((n, c) => n + counts.get(c)!, 0);
    return {
      major,
      options: [
        { value: `major:${major}`, label: `全部${major}`, count: total },
        ...cats.map((c) => ({ value: `cat:${c}`, label: c === major ? `${major}（没分子类）` : c.slice(major.length + 1), count: counts.get(c)! })),
      ],
    };
  });
  const none = counts.get('');
  if (none) groups.push({ major: null, options: [{ value: 'cat:', label: UNCATEGORIZED, count: none }] });
  return groups;
}

/** 这样物品在不在选的分类里；选的分类已经不在选项里（改了分类、删到没有）的当「全部」，由调用方先用 validPick 核对 */
export function inCategory(category: string, pick: CategoryPick): boolean {
  const c = category.trim();
  if (pick.startsWith('cat:')) return c === pick.slice(4);
  if (pick.startsWith('major:')) {
    const major = pick.slice(6);
    return c === major || c.startsWith(`${major}/`);
  }
  return true;
}

/** 选的值还在不在这些选项里；不在的回到「全部」（''），免得下拉显示「全部」、表里却还按旧分类筛着 */
export function validPick(groups: readonly CategoryGroup[], pick: CategoryPick): CategoryPick {
  if (!pick) return '';
  return groups.some((g) => g.options.some((o) => o.value === pick)) ? pick : '';
}
