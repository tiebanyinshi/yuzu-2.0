// 新增 SKU 时「名称相近」的提醒（店主 2026-12-25，docs/DEPT_ASSETS.md 第 3.1 节）：同一样东西建了两个编码，库存、用量、价格就各算各的。
// 只提醒不拦：去掉空格与标点以后一样、一个包着另一个、或大部分字相同的列出来，人看过说「不是同一样」就照建。

/** 比名字用的写法：全角转半角、小写，去掉空格、标点与括号 */
export const nameKey = (s: string): string =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');

const pairs = (s: string): string[] => {
  const chars = [...s];
  return chars.length < 2 ? chars : chars.slice(1).map((c, i) => chars[i]! + c);
};

/** 两个名字像不像：1 = 去掉标点以后一样；0 = 不像。相邻两个字一组，看重合多少（Dice） */
export function nameSimilarity(a: string, b: string): number {
  const x = nameKey(a);
  const y = nameKey(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const [short, long] = [...x].length <= [...y].length ? [x, y] : [y, x];
  const contained = [...short].length >= 2 && long.includes(short) ? [...short].length / [...long].length : 0;
  const px = pairs(x);
  const rest = pairs(y);
  const total = px.length + rest.length;
  let same = 0;
  for (const p of px) {
    const i = rest.indexOf(p);
    if (i < 0) continue;
    same += 1;
    rest.splice(i, 1);
  }
  return Math.max((2 * same) / total, contained);
}

/** 像到这个程度才提醒：太低每次都弹，人就不看了 */
export const SIMILAR_MIN = 0.6;
export const SIMILAR_LIMIT = 8;

/** 最像的几样，像的排前面 */
export function similarByName<T extends { name: string }>(name: string, list: readonly T[], limit = SIMILAR_LIMIT): T[] {
  return list
    .map((m) => ({ m, score: nameSimilarity(name, m.name) }))
    .filter((x) => x.score >= SIMILAR_MIN)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.m);
}

/** 服务端拒绝（SIMILAR_MATERIAL）时带回来的 */
export interface SimilarMaterial {
  id: number;
  code: string;
  name: string;
  specification: string;
  active: boolean;
}

/**
 * 批量导入时认「名称和规格相同」用的写法（店主 2026-12-26「加上同名提醒」，ES51，docs/ERP_SUPPLY_1209.md 第 27 节）：
 * 全角半角、大小写、空格、括号这类写法不同的算一样；夹在两个数字中间的标点留着——「2.5KG*6包」和「25KG*6包」不是同一样。
 * 比 nameKey 严：导入一次几百行，只列确实一样的，像不像的不列
 */
export const sameItemKey = (s: string): string =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(\d)\s*[x×✕]\s*(?=\d)/g, '$1*')
    .replace(/[^\p{L}\p{N}]+/gu, (m, at: number, all: string) => (/\d/.test(all[at - 1] ?? '') && /\d/.test(all[at + m.length] ?? '') ? (m.trim()[0] ?? ' ') : ''));

/** 「通用」就是不限规格（门店《SKU 录入》表的写法），和没写规格一样看 */
export const specKey = (s: string) => {
  const key = sameItemKey(s);
  return key === '通用' ? '' : key;
};

interface SameEntry<T> {
  item: T;
  spec: string;
  full: string;
}

/**
 * 按名称、规格找同一样东西。算相同的：名称一样、规格也一样；名称一样、有一边没写规格（写漏了还是两样，要人看）；
 * 规格写在名称里的（「清水笋 2.5KG*6包」和名称「清水笋」规格「2.5KG*6包」）。两边规格都写了又不一样的不算。
 */
export class SameItemIndex<T> {
  private readonly byName = new Map<string, SameEntry<T>[]>();
  private readonly byFull = new Map<string, SameEntry<T>[]>();

  add(name: string, specification: string, item: T): void {
    const key = sameItemKey(name);
    if (!key) return;
    const spec = specKey(specification);
    const e: SameEntry<T> = { item, spec, full: spec ? sameItemKey(`${name} ${specification}`) : key };
    for (const [map, k] of [
      [this.byName, key],
      [this.byFull, e.full],
    ] as const) {
      const list = map.get(k);
      if (list) list.push(e);
      else map.set(k, [e]);
    }
  }

  /** 名称、规格都一样的排前面，其余照加进来的先后；同一个 item 只出一次 */
  find(name: string, specification: string): T[] {
    const key = sameItemKey(name);
    if (!key) return [];
    const spec = specKey(specification);
    const exact = this.byFull.get(spec ? sameItemKey(`${name} ${specification}`) : key) ?? [];
    const loose = (this.byName.get(key) ?? []).filter((e) => e.spec === spec || !e.spec || !spec);
    return [...new Set([...exact, ...loose].map((e) => e.item))];
  }
}
