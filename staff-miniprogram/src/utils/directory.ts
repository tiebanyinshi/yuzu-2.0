// 通讯录（docs/STAFF_MP.md 第 2.4 节）：搜姓名、工号、手机号（打码的不按手机号搜，与门店系统 matchPerson 同一口径）。
// 手机号谁能看由门店系统定（看不到的给打码的）；打码的不能直接拨。
// 1.14.0（店主 2026-12-06「小程序通讯录这里应该按层级去显示」）：按门店系统组织架构的上下级（parentKey）一层一层点进去——
// 最上面是公司，下面是各个板块（汤崎·汤泉生活、新生乐园、池里商业、PAJAMA酒吧），再往下是各部门；每一层先列下级部门（带人数），
// 再列直接在这一层的人。搜索时不分层，按部门分组、组名写上级路径。

import type { Directory, DirectoryPerson } from '../../../src/shared/oa-directory';

export function matchPerson(p: DirectoryPerson, q: string): boolean {
  const k = q.trim().toLowerCase();
  if (!k) return true;
  return p.name.toLowerCase().includes(k) || (p.empNo ?? '').toLowerCase().includes(k) || (!p.phoneMasked && (p.phone ?? '').includes(k));
}

export interface PersonRow {
  id: number;
  name: string;
  /** 头像上写的姓名首字 */
  initial: string;
  sub: string;
  phone: string;
  callable: boolean;
  head: boolean;
}

export interface DeptGroup {
  key: string;
  name: string;
  people: PersonRow[];
  /** 部门群（1.7.0）：有的写 open（我在里面能直接进；不在的只标有），没有、我又能建的写 create，别的为空 */
  chat: '' | 'open' | 'create';
}

const rowOf = (p: DirectoryPerson): PersonRow => ({
  id: p.staffId,
  name: p.name,
  initial: p.name.trim().charAt(0) || '·',
  sub: [p.positionName, p.empNo ? `工号 ${p.empNo}` : ''].filter(Boolean).join(' · '),
  phone: p.phone ?? '',
  callable: !!p.phone && !p.phoneMasked,
  head: p.headOf.length > 0,
});

function chatOf(dir: Directory, key: string): DeptGroup['chat'] {
  const d = dir.departments.find((x) => x.key === key);
  if (!d) return '';
  if (d.group) return d.group.id ? 'open' : '';
  return d.canCreateGroup ? 'create' : '';
}

/** 按部门分组（部门的顺序照门店系统给的，主管排在前面）；没有部门的放最后。fullName 为真时组名写上级路径（搜索时用，最上面的公司不写） */
export function directoryGroups(dir: Directory, q = '', fullName = false): DeptGroup[] {
  const people = dir.people.filter((p) => matchPerson(p, q));
  const nameOf = (key: string, name: string) => {
    if (!fullName) return name;
    const path = deptPath(dir, key);
    return (path.length > 1 ? path.slice(1) : path).map((x) => x.name).join(' / ');
  };
  const order = dir.departments.map((d) => ({ key: d.key as string, name: nameOf(d.key, d.name) }));
  const groups: DeptGroup[] = [];
  for (const d of order) {
    const list = people.filter((p) => p.department === d.key);
    if (list.length) groups.push({ key: d.key, name: d.name, people: list.sort((a, b) => Number(b.headOf.length > 0) - Number(a.headOf.length > 0)).map(rowOf), chat: chatOf(dir, d.key) });
  }
  const rest = people.filter((p) => !p.department || !order.some((d) => d.key === p.department));
  if (rest.length) groups.push({ key: '_none', name: '其他', people: rest.map(rowOf), chat: '' });
  return groups;
}

// ── 按层级（1.14.0） ──

export interface DeptRow {
  key: string;
  name: string;
  /** 这个部门连同下面各级一共多少人（按当前搜索） */
  count: number;
  /** 还有没有下级部门 */
  hasChildren: boolean;
}

export interface LevelView {
  /** 现在看的这一层（null 是最上面） */
  key: string | null;
  title: string;
  /** 从最上面到这一层的路径（点哪一级回到哪一级） */
  crumbs: { key: string; name: string }[];
  subs: DeptRow[];
  people: PersonRow[];
  /** 这一层的部门群 */
  chat: DeptGroup['chat'];
}

/** 部门的上下级（上级不存在的当最上面）；有环的切断 */
function treeOf(dir: Directory): { parent: Map<string, string | null>; children: Map<string | null, string[]> } {
  const known = new Set(dir.departments.map((d) => d.key));
  const parent = new Map<string, string | null>();
  for (const d of dir.departments) parent.set(d.key, d.parentKey && known.has(d.parentKey) && d.parentKey !== d.key ? d.parentKey : null);
  // 有环的（数据坏了）：从环里切断一处，当最上面
  for (const d of dir.departments) {
    const seen = new Set<string>([d.key]);
    let p = parent.get(d.key) ?? null;
    while (p) {
      if (seen.has(p)) {
        parent.set(d.key, null);
        break;
      }
      seen.add(p);
      p = parent.get(p) ?? null;
    }
  }
  const children = new Map<string | null, string[]>();
  for (const d of dir.departments) {
    const p = parent.get(d.key) ?? null;
    children.set(p, [...(children.get(p) ?? []), d.key]);
  }
  return { parent, children };
}

/** 从最上面到这个部门的路径 */
export function deptPath(dir: Directory, key: string): { key: string; name: string }[] {
  const { parent } = treeOf(dir);
  const out: { key: string; name: string }[] = [];
  let k: string | null = key;
  while (k) {
    const d = dir.departments.find((x) => x.key === k);
    if (!d) break;
    out.unshift({ key: d.key, name: d.name });
    k = parent.get(k) ?? null;
  }
  return out;
}

/**
 * 看某一层：下级部门（按门店系统给的顺序，没人的也列）与直接在这一层的人（主管在前）。
 * key 为 null 时：最上面只有一个部门（公司）就直接进公司那一层；不属于任何部门的人放在最上面一层
 */
export function directoryLevel(dir: Directory, key: string | null): LevelView {
  const { children } = treeOf(dir);
  const roots = children.get(null) ?? [];
  const at = key ?? (roots.length === 1 ? roots[0]! : null);
  const known = new Set(dir.departments.map((d) => d.key));
  const inDept = (p: DirectoryPerson) => (p.department && known.has(p.department) ? p.department : null);
  const subtreeCount = (k: string): number => dir.people.filter((p) => inDept(p) === k).length + (children.get(k) ?? []).reduce((n, c) => n + subtreeCount(c), 0);
  const subs: DeptRow[] = (children.get(at) ?? []).map((k) => {
    const d = dir.departments.find((x) => x.key === k)!;
    return { key: k, name: d.name, count: subtreeCount(k), hasChildren: (children.get(k) ?? []).length > 0 };
  });
  const here = dir.people.filter((p) => inDept(p) === at || (at === (roots.length === 1 ? roots[0] : null) && inDept(p) === null));
  const people = here.sort((a, b) => Number(b.headOf.length > 0) - Number(a.headOf.length > 0)).map(rowOf);
  const crumbs = at ? deptPath(dir, at) : [];
  const title = crumbs.length ? crumbs[crumbs.length - 1]!.name : '通讯录';
  return { key: at, title, crumbs, subs, people, chat: at ? chatOf(dir, at) : '' };
}
