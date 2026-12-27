// 选物料、选供应商时「按大类、小类找」用的一份（店主 2026-12-27「支持分大小类去选中或手动输入搜索」）。前后端共用。
// 各页的名单照旧只给编号与名称，属于哪一类、还能按什么搜（条形码、换过的旧编码）由这里统一给。

/** 大类与小类：没分小类的 minor 是空的，没分类的两样都空 */
export interface PickGroup {
  major: string;
  minor: string;
}

export interface PickGroupsBrief {
  /** 按显示的先后排好：门店分类表里的照编码，旧的文字分类跟在后面，没分类的在最后 */
  groups: PickGroup[];
  /** groups 是上面的序号：物料只有一个，供应商可能供好几类。keys 只用来搜，不显示 */
  items: { id: number; groups: number[]; keys?: string }[];
}

/** 物料的文字分类「大类/小类」拆成两级；拆不开的整段算大类 */
export function splitCategory(text: string): PickGroup {
  const t = text.trim();
  const at = t.indexOf('/');
  const [major, minor] = [t.slice(0, at).trim(), t.slice(at + 1).trim()];
  return at > 0 && major && minor ? { major, minor } : { major: t, minor: '' };
}

const keyOf = (g: PickGroup) => `${g.major}/${g.minor}`;
const zh = (a: string, b: string) => a.localeCompare(b, 'zh-Hans-CN');

/** 供应商档案里手写的「供货品类」（蔬菜、日用品）对到分类表：先认小类、再认大类，都不是的自己算一个大类 */
export function supplierGroups(text: string, table: readonly PickGroup[]): PickGroup[] {
  return text
    .split(/[、，,；;\n]+/)
    .map((w) => w.trim())
    .filter(Boolean)
    .map((w) => table.find((g) => g.minor === w) ?? (table.some((g) => g.major === w) ? { major: w, minor: '' } : splitCategory(w)));
}

/** 把每一样的分类收成一份：重复的分类只列一次，顺序见 PickGroupsBrief.groups */
export function toPickBrief(table: readonly PickGroup[], items: readonly { id: number; groups: readonly PickGroup[]; keys: string }[]): PickGroupsBrief {
  const used = new Map<string, PickGroup>();
  for (const i of items) for (const g of i.groups.length ? i.groups : [{ major: '', minor: '' }]) used.set(keyOf(g), g);
  const minorAt = new Map(table.map((g, i) => [keyOf(g), i]));
  const majorAt = new Map([...table.entries()].reverse().map(([i, g]) => [g.major, i]));
  // 大类照分类表的先后；同一个大类里照小类的先后，没分小类的放这个大类最后
  const rank = (g: PickGroup) => (g.major ? (majorAt.get(g.major) ?? table.length) : Infinity);
  const inMajor = (g: PickGroup) => minorAt.get(keyOf(g)) ?? (g.minor ? table.length : Infinity);
  const groups = [...used.values()].sort((a, b) => {
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    if (a.major !== b.major) return zh(a.major, b.major);
    return inMajor(a) === inMajor(b) ? zh(a.minor, b.minor) : inMajor(a) - inMajor(b);
  });
  const at = new Map(groups.map((g, i) => [keyOf(g), i]));
  return {
    groups,
    items: items.map((i) => ({
      id: i.id,
      groups: [...new Set((i.groups.length ? i.groups : [{ major: '', minor: '' }]).map((g) => at.get(keyOf(g))!))].sort((a, b) => a - b),
      ...(i.keys ? { keys: i.keys } : {}),
    })),
  };
}
