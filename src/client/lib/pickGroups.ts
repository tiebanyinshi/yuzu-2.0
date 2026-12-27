// 公共选物料、选供应商部件（components/ItemPicker）的分组与搜索：各页的名单只给编号、编码、名称，
// 属于哪个大类小类、还能按什么搜（条形码、换过的旧编码）统一取一份（服务端 modules/inventory/pick-groups.ts）。
// 取不到时照名单自己带的分类分组，照样能搜能选。

import { useQuery } from '@tanstack/react-query';
import { pinyinInitials } from '@shared/pinyin-initials';
import { splitCategory, toPickBrief, type PickGroup, type PickGroupsBrief } from '@shared/pick-groups';
import { api } from './api';

export type PickKind = 'materials' | 'suppliers';

export interface PickableItem {
  id: number;
  name: string;
  code?: string;
  /** 物料的规格、供应商的联系人：写在名称下面，也参与搜索 */
  specification?: string | null;
  contact?: string | null;
  /** 只参与搜索、不显示的 */
  brand?: string | null;
  location?: string | null;
  /** 名单自己带的分类「大类/小类」（可以有好几个）：统一的分类里查不到这一样时用 */
  category?: string | readonly string[] | null;
}

/** 名称下面的灰字 */
export const pickNote = (i: PickableItem) => i.specification || i.contact || '';

/** 键挂在库存下面：建了物料、改了分类，这里跟着重取 */
export const usePickGroups = (kind: PickKind, enabled = true) =>
  useQuery({
    queryKey: ['inv', 'pick-groups', kind],
    queryFn: () => api.get<PickGroupsBrief>(`/api/inventory/pick-groups/${kind}`),
    enabled,
    staleTime: 60_000,
    retry: false,
  });

export interface PickRow<T extends PickableItem = PickableItem> {
  item: T;
  /** 属于哪几组：PickList.groups 的序号，从小到大 */
  at: readonly number[];
  /** 搜索用：原文（去空格、小写）、名称的拼音首字母、编码与条形码 */
  text: string;
  initials: string;
  codes: readonly string[];
}

export interface PickList<T extends PickableItem = PickableItem> {
  groups: readonly PickGroup[];
  rows: readonly PickRow<T>[];
}

/** 停在哪：null 全部；没给 minor 是整个大类 */
export type PickAt = PickGroup | { major: string; minor?: undefined } | null;

const plain = (s: string) => s.replace(/\s+/g, '').toLowerCase();

/** 给名单配上大类小类与搜索用的字，只留名单里用到的组（纯函数，用例里核对） */
export function toPickList<T extends PickableItem>(items: readonly T[], brief?: PickGroupsBrief): PickList<T> {
  const known = new Map(brief?.items.map((i) => [i.id, i]));
  const sorted = toPickBrief(
    brief?.groups ?? [],
    items.map((i) => {
      const found = known.get(i.id);
      return { id: i.id, groups: found ? found.groups.map((g) => brief!.groups[g]!) : [i.category ?? ''].flat().map(splitCategory), keys: found?.keys ?? '' };
    }),
  );
  return {
    groups: sorted.groups,
    rows: items.map((item, n) => {
      const { groups: at, keys = '' } = sorted.items[n]!;
      const names = at.map((g) => `${sorted.groups[g]!.major}/${sorted.groups[g]!.minor}`);
      return {
        item,
        at,
        text: [item.code, item.name, item.specification, item.contact, item.brand, item.location, keys, ...names].map((s) => plain(s ?? '')).join(' '),
        initials: pinyinInitials(item.name),
        codes: [item.code ?? '', ...keys.split(' ')].filter(Boolean).map((c) => c.toLowerCase()),
      };
    }),
  };
}

/** 空格隔开的几段都要对得上：原文，或（只打字母时）名称的拼音首字母 */
function searcher(q: string): (r: PickRow) => boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return (r) => words.every((w) => r.text.includes(w) || (/^[a-z]+$/.test(w) && r.initials.includes(w)));
}

const within = (g: PickGroup, at: PickAt) => !at || (g.major === at.major && (at.minor === undefined || g.minor === at.minor));

export interface PickMajor {
  major: string;
  count: number;
  /** 只有一种小类、又没写名字的不再往下分，这里是空的 */
  minors: { minor: string; count: number }[];
}

/** 有哪些大类、各自有哪些小类、各多少（纯函数，用例里核对） */
export function pickMajors(list: PickList): PickMajor[] {
  const majors = new Map<string, PickMajor>();
  const nodes = list.groups.map((g) => {
    const major = majors.get(g.major) ?? { major: g.major, count: 0, minors: [] };
    majors.set(g.major, major);
    const minor = { minor: g.minor, count: 0 };
    major.minors.push(minor);
    return { major, minor };
  });
  for (const r of list.rows) {
    for (const g of r.at) nodes[g]!.minor.count += 1;
    for (const m of new Set(r.at.map((g) => nodes[g]!.major))) m.count += 1;
  }
  return [...majors.values()].map((m) => (m.minors.length === 1 && !m.minors[0]!.minor ? { ...m, minors: [] } : m));
}

/** 名单：搜到的按小类分段；供好几类的供应商只在排在前面的那一段里出现一次（纯函数，用例里核对） */
export function pickSections<T extends PickableItem>(list: PickList<T>, q: string, at: PickAt): { group: PickGroup; items: T[] }[] {
  const hit = searcher(q);
  const by = new Map<number, T[]>();
  for (const r of list.rows) {
    const g = r.at.find((i) => within(list.groups[i]!, at));
    if (g === undefined || !hit(r)) continue;
    const items = by.get(g);
    if (items) items.push(r.item);
    else by.set(g, [r.item]);
  }
  return [...by.entries()].sort(([a], [b]) => a - b).map(([g, items]) => ({ group: list.groups[g]!, items }));
}

/** 编码、条形码、旧编码一字不差的那一样（扫码枪、手输编号回车就选它）；没有或不止一样是 undefined */
export function exactPick<T extends PickableItem>(list: PickList<T>, q: string): T | undefined {
  const code = q.trim().toLowerCase();
  const hits = code ? list.rows.filter((r) => r.codes.includes(code)) : [];
  return hits.length === 1 ? hits[0]!.item : undefined;
}
