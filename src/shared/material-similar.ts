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
