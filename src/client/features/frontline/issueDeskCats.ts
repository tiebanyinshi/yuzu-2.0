/**
 * 发卡台接待单的客人类型（柚子叫「类别」：普通 / 港客 / 外宾 / 儿童……清单在后台）：一份数据算出每张牌的类型（8.3.26，I08）。
 *
 * 原来页面上有四份状态（整单默认 defCat、左边按类型的 otherCats 与 catCount、单张改的 catOf），显示和提交各算各的，
 * 切到「儿童」以后右边不显示「儿童」、左边「儿童」消失、敲的数字跑进男宾格、单张改过的再也跟不上整单、剩 2 位却报「只剩 0 位」。
 * 现在只有两样输入：
 * - counts：每一类要几位（不含第一类「普通」，它是没分到别的类型的人）；
 * - pinned：店员单独点过、改过类型的牌（牌号 → 类型）。
 * 每张牌的类型由 assignCats 一次算出，接待单上的标签和发牌提交的 category 都读它，两边不会对不上。
 */

export type CatState = { counts: Record<string, number>; pinned: Record<string, string> };
/** 发卡台左边「儿童」格记的类型（1205-02）：后台类型清单里有这一类才显示儿童格 */
export const KID_CAT = '儿童';
export const EMPTY_CATS: CatState = { counts: {}, pinned: {} };

/**
 * 每张牌的类型：单独改过的先定；其余按 counts 从第二类起依次往前面的牌上分（牌按接待单的顺序：先男后女、各自按分牌顺序）；
 * 没分到的都是第一类（普通）。结果里每张牌都有类型，且一定是 cats 里的一个。
 */
export function assignCats(codes: readonly string[], cats: readonly string[], st: CatState): Record<string, string> {
  const base = cats[0] ?? '';
  const out: Record<string, string> = {};
  for (const c of codes) {
    const p = st.pinned[c];
    if (p !== undefined && cats.includes(p)) out[c] = p;
  }
  const free = codes.filter((c) => out[c] === undefined);
  let i = 0;
  for (const cat of cats.slice(1)) {
    const pinnedHere = codes.filter((c) => out[c] === cat).length;
    const need = Math.max(0, (st.counts[cat] ?? 0) - pinnedHere);
    for (let k = 0; k < need && i < free.length; k++) out[free[i++]!] = cat;
  }
  for (; i < free.length; i++) out[free[i]!] = base;
  return out;
}

/** 每一类现在几位（按 assignCats 的结果数，接待单上的数字都用它） */
export function catTally(codes: readonly string[], cats: readonly string[], st: CatState): Record<string, number> {
  const of = assignCats(codes, cats, st);
  const out: Record<string, number> = Object.fromEntries(cats.map((c) => [c, 0]));
  for (const c of codes) out[of[c]!] = (out[of[c]!] ?? 0) + 1;
  return out;
}

/** 这一类最多能填几位：总数减去别的非普通类已有的、减去单独改成普通的 */
export function catRoom(codes: readonly string[], cats: readonly string[], st: CatState, cat: string): number {
  const of = assignCats(codes, cats, st);
  const base = cats[0] ?? '';
  return codes.filter((c) => {
    const k = of[c]!;
    if (k === cat) return true;
    if (k === base) return st.pinned[c] !== base;
    return false;
  }).length;
}

/**
 * 左边「按类型」里给某一类填人数 n（第一类「普通」不能直接填：它是剩下的人）。
 * 别的类型已有的人数照留（优先保留）；超出能填的就停在最多能填的数上，返回 clamped = true 让页面提示。
 * 填得比单独改成这一类的牌还少：多出来的那几张不再单独记（从后往前放回），保证各类数量之和等于总数、显示与提交一致。
 * counts 都收成实际的数（总数减少以后留着的旧数不再占名额）。
 */
export function setCatCount(codes: readonly string[], cats: readonly string[], st: CatState, cat: string, n: number): { state: CatState; value: number; room: number; clamped: boolean } {
  const room = catRoom(codes, cats, st, cat);
  if (cat === (cats[0] ?? '') || !cats.includes(cat)) return { state: st, value: catTally(codes, cats, st)[cat] ?? 0, room, clamped: false };
  const value = Math.max(0, Math.min(Math.floor(n), room));
  const tally = catTally(codes, cats, st);
  const counts: Record<string, number> = {};
  for (const k of cats.slice(1)) if (k !== cat && (tally[k] ?? 0) > 0) counts[k] = tally[k]!;
  if (value > 0) counts[cat] = value;
  const pinned = { ...st.pinned };
  for (const c of codes.filter((x) => pinned[x] === cat).slice(value)) delete pinned[c];
  return { state: { counts, pinned }, value, room, clamped: n > room };
}

/** 整单换成某一类（↑ ↓）：单独改过的全部放开，全部牌都是这一类 */
export function setAllCat(codes: readonly string[], cats: readonly string[], cat: string): CatState {
  if (cat === (cats[0] ?? '') || !cats.includes(cat)) return EMPTY_CATS;
  return { counts: { [cat]: codes.length }, pinned: {} };
}

/** 点一张牌：这一张换到下一类（单独记下）。其余牌的类型不变：它原来占的那一类的人数跟着让出来 */
export function cycleTagCat(codes: readonly string[], cats: readonly string[], st: CatState, code: string): CatState {
  if (cats.length < 2 || !codes.includes(code)) return st;
  const of = assignCats(codes, cats, st);
  const next = cats[(cats.indexOf(of[code]!) + 1) % cats.length]!;
  // 先把现在的分法固定下来（每一类的人数照实际），再改这一张，免得别的牌跟着挪
  const counts: Record<string, number> = {};
  const tally = catTally(codes, cats, st);
  for (const k of cats.slice(1)) if ((tally[k] ?? 0) > 0) counts[k] = tally[k]!;
  const prev = of[code]!;
  if (prev !== (cats[0] ?? '')) counts[prev] = Math.max(0, (counts[prev] ?? 0) - 1);
  if (next !== (cats[0] ?? '')) counts[next] = (counts[next] ?? 0) + 1;
  for (const k of Object.keys(counts)) if (!counts[k]) delete counts[k];
  return { counts, pinned: { ...st.pinned, [code]: next } };
}
