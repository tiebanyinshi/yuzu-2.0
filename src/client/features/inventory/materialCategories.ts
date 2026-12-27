// 物料分类的树（店主 2026-12-11）：分类是物品资料上的一段字，SCM 导入的写成「大类/子类」（如「食品类/蔬菜」，material-import-format.ts 的 scmCategory）。
// 「物品资料」（ES31：不用输入，单独一个下拉选分类）与「库存」（原来一排分类按钮，店主「改成下拉的样式，树状图一级一级选择」，ES34）共用这一份：
// 按「/」拆成一级一级，先选大类、再选子类；每一级的第一项是「全部 X」（这一支下的都算）。没填分类的列在最后叫「未分类」。
// 只看页面上已经取回来的物料，不另取数。

/** 选的值：'' 全部；'cat:<分类原文>' 只看这一种（'cat:' 是未分类）；'major:<路径>' 这一支下的都算（「食品类」含「食品类/蔬菜」） */
export type CategoryPick = string;

export interface CategoryNode {
  /** 有下一级的是 'major:<路径>'，没有的是 'cat:<分类原文>' */
  value: CategoryPick;
  /** 这一级的名字（「蔬菜」）；分类本身就写到这一级、底下又有子类的，另列一项「X（没分子类）」 */
  label: string;
  /** 从大类起的完整写法（「食品类/蔬菜」），按钮上显示 */
  path: string;
  count: number;
  children: CategoryNode[];
}

export const UNCATEGORIZED = '未分类';

interface Trie {
  own: number;
  sub: Map<string, Trie>;
}

const zh = (a: string, b: string) => a.localeCompare(b, 'zh-Hans-CN');

function toNodes(sub: Map<string, Trie>, prefix: string): CategoryNode[] {
  return [...sub.keys()].sort(zh).map((name) => {
    const t = sub.get(name)!;
    const path = prefix ? `${prefix}/${name}` : name;
    if (!t.sub.size) return { value: `cat:${path}`, label: name, path, count: t.own, children: [] };
    const kids = toNodes(t.sub, path);
    const children = t.own ? [{ value: `cat:${path}`, label: `${name}（没分子类）`, path, count: t.own, children: [] }, ...kids] : kids;
    return { value: `major:${path}`, label: name, path, count: children.reduce((n, c) => n + c.count, 0), children };
  });
}

/** 按物料算分类树：每一级按名称排，未分类排最后；每项带件数（传进来的都算，调用方先挑好要算哪些） */
export function categoryTree(materials: readonly { category: string }[]): CategoryNode[] {
  const root = new Map<string, Trie>();
  let none = 0;
  for (const m of materials) {
    const c = m.category.trim();
    if (!c) {
      none += 1;
      continue;
    }
    // 拆不成一级一级的（「食品类/」「/蔬菜」）整段当一项，不拆
    const parts = c.split('/');
    const steps = parts.every((p) => p.trim()) ? parts : [c];
    let level = root;
    let node: Trie | undefined;
    for (const p of steps) {
      node = level.get(p);
      if (!node) level.set(p, (node = { own: 0, sub: new Map() }));
      level = node.sub;
    }
    node!.own += 1;
  }
  const nodes = toNodes(root, '');
  if (none) nodes.push({ value: 'cat:', label: UNCATEGORIZED, path: UNCATEGORIZED, count: none, children: [] });
  return nodes;
}

/** 这样物料在不在选的分类里 */
export function inCategory(category: string, pick: CategoryPick): boolean {
  const c = category.trim();
  if (pick.startsWith('cat:')) return c === pick.slice(4);
  if (pick.startsWith('major:')) {
    const major = pick.slice(6);
    return c === major || c.startsWith(`${major}/`);
  }
  return true;
}

/** 从根到选的那一项的一串节点（找不到返回空） */
export function trailOf(tree: readonly CategoryNode[], pick: CategoryPick): CategoryNode[] {
  for (const n of tree) {
    if (n.value === pick) return [n];
    const below = trailOf(n.children, pick);
    if (below.length) return [n, ...below];
  }
  return [];
}

/** 选的值还在不在树里；不在的回到「全部」（''），免得按钮写着全部、列表却还按旧分类筛着 */
export function validPick(tree: readonly CategoryNode[], pick: CategoryPick): CategoryPick {
  return pick && trailOf(tree, pick).length ? pick : '';
}

/** 按钮上写的：全部分类 / 全部食品类 / 食品类/蔬菜 */
export function pickLabel(tree: readonly CategoryNode[], pick: CategoryPick): string {
  const n = trailOf(tree, pick).at(-1);
  if (!n) return '全部分类';
  return n.children.length ? `全部${n.path}` : n.path;
}

/**
 * 物品资料列表看哪一组（列表只列在用的，店主 2026-12-13，`docs/PENDING_DECISIONS.md` LS13，`docs/CONVENTIONS.md` 第 4 节）：
 * 默认只看在用的（还没管库存的候选也算在用），停用的在状态筛选「已停用」里单独看；分类下拉的件数、「全部」的件数都只算这一组
 */
export function materialsInView<T extends { active: boolean }>(materials: readonly T[], inactiveOnly: boolean): T[] {
  return materials.filter((m) => (inactiveOnly ? !m.active : m.active));
}

/** 按参考价筛（店主 2026-12-27，docs/PENDING_DECISIONS.md ES69）：'' 不限；unset 还没设的（列表里是「—」），筛出来逐个补；set 已设的 */
export type RefPriceFilter = '' | 'unset' | 'set';

/** 0 元算设过（列表里写着 ¥0.00），只有空着的才算没设 */
export function inRefPriceFilter(m: { refPriceCents: number | null }, filter: RefPriceFilter): boolean {
  return !filter || (m.refPriceCents === null) === (filter === 'unset');
}
