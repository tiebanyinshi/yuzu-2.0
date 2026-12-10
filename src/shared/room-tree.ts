// 后台「空间台账 → 房态房型」的树（店主 2026-12-10，docs/CRM_ROOM_FLOW.md 第 22 节）：从 GET /api/admin/room-categories 搭出来，
// 页面与单元用例共用。板块（康美养生 / 休闲娱乐）→ 大类（两个以上房型同一个大类才有这一层，与房态页页签一致）→ 房型 → 房间；
// 休闲娱乐下另有「台位 → 业态 → 台位」（PS5、台球、乒乓球……不归房型）；有空间却没归到房型的、停用的房型各一个顶层节点。
// 房型列在哪个板块照原来卡片的分法：房间都在一边的列那一边，按业态分在两边的（没单独设板块）列在房型本身算的那一栏。

import { categoryProblem, isLobbyBusinessType, type RoomCategoriesAdmin, type RoomCategory } from './room-center';
import { DEPARTMENT_NAMES, ROOM_DEPARTMENTS, type RoomDepartment } from './room-center-rules';
import { isTechnicianBusinessType, ROOM_BUSINESS_TYPE } from './spaces';

export type TreeSpace = RoomCategoriesAdmin['spaces'][number];

interface NodeBase {
  /** 树里唯一：dept:kangmei、group:kangmei:按摩房、cat:12、tables、table:台球、space:301、unplaced、inactive */
  id: string;
  label: string;
  /** 下面有几间（台位节点是几台；停用的房型节点是几个房型） */
  count: number;
  children: RoomTreeNode[];
}

export type RoomTreeNode = NodeBase &
  (
    | { kind: 'dept'; dept: RoomDepartment; categories: RoomCategory[] }
    | { kind: 'group'; dept: RoomDepartment; categories: RoomCategory[] }
    | { kind: 'category'; category: RoomCategory; split: boolean }
    | { kind: 'tables'; types: string[] }
    | { kind: 'tableType'; type: string }
    | { kind: 'space'; space: TreeSpace }
    | { kind: 'unplaced' }
    | { kind: 'inactive' }
  );

const byCode = (a: TreeSpace, b: TreeSpace) => a.code.localeCompare(b.code, 'zh-CN', { numeric: true });

const spaceNode = (s: TreeSpace): RoomTreeNode => ({ kind: 'space', id: `space:${s.spaceId}`, label: s.code, count: 0, children: [], space: s });

export function buildRoomTree(d: RoomCategoriesAdmin): RoomTreeNode[] {
  const place = new Map(d.placement.map((p) => [p.id, p]));
  const sectionOf = (c: RoomCategory): RoomDepartment => {
    const p = place.get(c.id);
    return !p ? 'kangmei' : p.department === 'split' ? p.home : p.department;
  };
  const roomsOf = (c: RoomCategory) => place.get(c.id)?.rooms ?? 0;
  const categoryNode = (c: RoomCategory): RoomTreeNode => ({
    kind: 'category',
    id: `cat:${c.id}`,
    label: c.name,
    count: roomsOf(c),
    // 客房的卡片来自「客房 → 房间」，这里不列
    children:
      c.source === 'hotel'
        ? []
        : d.spaces
            .filter((s) => s.categoryId === c.id)
            .sort(byCode)
            .map(spaceNode),
    category: c,
    split: place.get(c.id)?.department === 'split',
  });
  const tree: RoomTreeNode[] = ROOM_DEPARTMENTS.map((dept) => {
    const list = d.categories.filter((c) => c.active && sectionOf(c) === dept);
    const groups = new Map<string, RoomCategory[]>();
    for (const c of list) groups.set(c.groupName || c.name, [...(groups.get(c.groupName || c.name) ?? []), c]);
    const children: RoomTreeNode[] = [...groups].map(([g, cats]) =>
      cats.length > 1
        ? { kind: 'group', id: `group:${dept}:${g}`, label: g, count: cats.reduce((n, c) => n + roomsOf(c), 0), children: cats.map(categoryNode), dept, categories: cats }
        : categoryNode(cats[0]!),
    );
    if (dept === 'leisure') {
      const types = d.tableTypes.map((t) => ({
        kind: 'tableType' as const,
        id: `table:${t}`,
        label: t,
        children: d.spaces
          .filter((s) => s.table && s.businessType === t)
          .sort(byCode)
          .map(spaceNode),
        type: t,
      }));
      children.push({
        kind: 'tables',
        id: 'tables',
        label: '台位',
        count: types.reduce((n, t) => n + t.children.length, 0),
        children: types.map((t) => ({ ...t, count: t.children.length })),
        types: d.tableTypes,
      });
    }
    return { kind: 'dept', id: `dept:${dept}`, label: DEPARTMENT_NAMES[dept], count: list.reduce((n, c) => n + roomsOf(c), 0), children, dept, categories: list };
  });
  const unplaced = d.spaces.filter((s) => !s.table && s.categoryId === null).sort(byCode);
  if (unplaced.length) tree.push({ kind: 'unplaced', id: 'unplaced', label: '还没归到房型', count: unplaced.length, children: unplaced.map(spaceNode) });
  const inactive = d.categories.filter((c) => !c.active);
  if (inactive.length) tree.push({ kind: 'inactive', id: 'inactive', label: '停用的房型', count: inactive.length, children: inactive.map(categoryNode) });
  return tree;
}

/** 搜索用的字：房号、空间编码、显示名、业态；房型名、大类、管的业态 */
function words(n: RoomTreeNode): string[] {
  if (n.kind === 'space') return [n.space.code, n.space.spaceCode, n.space.name, n.space.businessType];
  if (n.kind === 'category') return [n.category.name, n.category.groupName, ...n.category.businessTypes];
  return [n.label];
}

/** 按关键字留下对得上的节点：节点本身对得上留整棵，否则只留对得上的子孙（连着路上的父节点） */
export function filterRoomTree(nodes: readonly RoomTreeNode[], q: string): RoomTreeNode[] {
  const key = q.trim().toLowerCase();
  if (!key) return [...nodes];
  const out: RoomTreeNode[] = [];
  for (const n of nodes) {
    if (words(n).some((w) => w.toLowerCase().includes(key))) out.push(n);
    else {
      const children = filterRoomTree(n.children, key);
      if (children.length) out.push({ ...n, children });
    }
  }
  return out;
}

/** 从根到这个节点的一路节点（含它自己）；找不到为空 */
export function roomTreePath(nodes: readonly RoomTreeNode[], id: string): RoomTreeNode[] {
  for (const n of nodes) {
    if (n.id === id) return [n];
    const sub = roomTreePath(n.children, id);
    if (sub.length) return [n, ...sub];
  }
  return [];
}

/** 展开着的节点按屏幕上从上到下的顺序排开（方向键上下走） */
export function visibleRoomTree(nodes: readonly RoomTreeNode[], expanded: ReadonlySet<string>, level = 1): { node: RoomTreeNode; level: number; parent: string | null }[] {
  return nodes.flatMap((node) => [
    { node, level, parent: null as string | null },
    ...(expanded.has(node.id) ? visibleRoomTree(node.children, expanded, level + 1).map((x) => ({ ...x, parent: x.parent ?? node.id })) : []),
  ]);
}

/** 这种业态为什么不能设成台位（客房、技师服务类、大厅类、还在房型里、有房间按房号直接归在房型里）；能设、已经是台位的为 null。服务端 saveTableTypes 再核对一遍 */
export function tableTypeProblem(d: RoomCategoriesAdmin, type: string): string | null {
  if (d.tableTypes.includes(type)) return null;
  if (type === ROOM_BUSINESS_TYPE) return '客房按入住单算占用';
  if (isTechnicianBusinessType(type)) return '技师服务类，按钟单算占用';
  if (isLobbyBusinessType(type)) return '休息大厅一类的床位';
  const cats = d.categories.filter((c) => c.active);
  const inCat = cats.find((c) => c.businessTypes.includes(type));
  if (inCat) return `在房型「${inCat.name}」里`;
  const direct = d.spaces.find((s) => s.businessType === type && s.roomCategoryId !== null && cats.some((c) => c.id === s.roomCategoryId));
  return direct ? `${direct.code} 按房号归在「${cats.find((c) => c.id === direct.roomCategoryId)!.name}」` : null;
}

/** 台位那一页列出来点选的业态：已经设了的与空间台账里用到的；客房、技师服务类、大厅类永远当不了台位，不列（敲进去照样说为什么） */
export function tableTypeChoices(d: RoomCategoriesAdmin): { type: string; spaces: number; blocked: string | null }[] {
  const never = (t: string) => t === ROOM_BUSINESS_TYPE || isTechnicianBusinessType(t) || isLobbyBusinessType(t);
  return [...new Set([...d.tableTypes, ...d.businessTypes.map((t) => t.type).filter((t) => !never(t))])].map((type) => ({
    type,
    spaces: d.businessTypes.find((t) => t.type === type)?.spaces ?? 0,
    blocked: tableTypeProblem(d, type),
  }));
}

/** 这间房能归到的房型：在用、不是客房那一类、来源与它的业态对得上 */
export function categoriesFor(d: RoomCategoriesAdmin, s: TreeSpace): RoomCategory[] {
  return d.categories.filter((c) => c.active && c.source !== 'hotel' && categoryProblem(c.source, [s.businessType]) === null);
}
