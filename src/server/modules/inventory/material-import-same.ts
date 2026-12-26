// 物料导入的「名称和规格相同、编码不同」（店主 2026-12-26「加上同名提醒」，ES51，docs/ERP_SUPPLY_1209.md 第 27 节）：
// 导入只按编码认是不是同一样，同一样东西在几张表里编码不同就会建成两样，库存分开记。要新建的行逐行和已有物料、表里前面的行比，
// 相同的列出来由导入的人选：是同一样（不新建）还是不是（照建）；没选完不写。
// 只做纯函数，不碰数据库；预览与写入（锁里）用同一份。

import { samePickFits, type MaterialImportMode, type MaterialImportSameMatch, type MaterialImportSameName, type MaterialImportSamePick } from '@shared/inventory';
import { nameKey, SameItemIndex, SIMILAR_LIMIT } from '@shared/material-similar';

interface SameLine {
  row: number;
  code: string;
  name: string;
  patch: { specification: string | null; inventoryUnit: string | null; brand: string | null };
}
interface SameMaterial {
  id: number;
  code: string;
  name: string;
  specification: string;
  inventoryUnit: string;
  active: boolean;
  brand: string;
}

export interface SameResult<L, M> {
  /** 问过的行：页面照它列 */
  asks: Map<L, MaterialImportSameName>;
  /** 还没选的行对上的已有物料（条形码与它相同不算问题；全部覆盖时先不停用） */
  waiting: Map<L, M[]>;
  /** 选了是同一样、不新建也不改资料的行 → 是哪一样已有物料 */
  stays: Map<L, M>;
  /** 选了是同一样、按这一行更新的 → 哪一样：全部覆盖，或《SKU 录入》表里那一样还没换成八位新编码 */
  adopts: Map<L, M>;
  /** 选了和表里前面一行（也要新建）是同一样的 → 那一行 */
  joins: Map<L, L>;
  /** 选的是同一样、现在已经对不上了的行（预览以后被人改名、换了编码） */
  stale: number[];
}

const matchOf = (m: SameMaterial, row: number | null): MaterialImportSameMatch => ({
  code: m.code,
  name: m.name,
  specification: m.specification,
  unit: m.inventoryUnit,
  active: m.active,
  existing: true,
  row,
});

/**
 * fresh：要新建的行（没有别的问题）；landed：按编码、原编码已经对上已有物料的行；
 * claimed：全部覆盖时已经有别的行按它更新的物料（这里接着往里加）
 */
export function matchSameNames<L extends SameLine, M extends SameMaterial>(input: {
  mode: MaterialImportMode;
  existing: readonly M[];
  landed: ReadonlyMap<L, M>;
  fresh: readonly L[];
  claimed: Set<number>;
  picks: readonly MaterialImportSamePick[];
  /** 表里前后重名的要不要问 */
  withinSheet: boolean;
  /** 追加时，选了是同一样的哪些按这一行更新；不给就都不改 */
  adoptable?: (m: M) => boolean;
}): SameResult<L, M> {
  const { mode, existing, landed, fresh, claimed, withinSheet, adoptable } = input;
  /** 两边都写了品牌、又不一样的，是两样 */
  const otherBrand = (a: string | null, b: string | null) => !!a && !!b && nameKey(a) !== nameKey(b);
  const picks = new Map(input.picks.map((p) => [p.row, p]));
  const out: SameResult<L, M> = { asks: new Map(), waiting: new Map(), stays: new Map(), adopts: new Map(), joins: new Map(), stale: [] };
  const known = new SameItemIndex<M>();
  // 在用的排前面；已经对上的行，表里写的名称也算（资料里的名称可能是旧的）
  for (const m of [...existing].sort((a, b) => Number(b.active) - Number(a.active) || a.id - b.id)) known.add(m.name, m.specification, m);
  const rowOf = new Map<number, number>();
  for (const [l, m] of landed) {
    known.add(l.name, l.patch.specification ?? '', m);
    rowOf.set(m.id, l.row);
  }
  const earlier = new SameItemIndex<L>();
  for (const l of fresh) {
    const spec = l.patch.specification ?? '';
    const found = known
      .find(l.name, spec)
      .filter((m) => !otherBrand(m.brand, l.patch.brand))
      .slice(0, SIMILAR_LIMIT);
    const first = found.length || !withinSheet ? undefined : earlier.find(l.name, spec)[0];
    earlier.add(l.name, spec, l);
    const matches = first
      ? [{ code: first.code, name: first.name, specification: first.patch.specification ?? '', unit: first.patch.inventoryUnit ?? '', active: true, existing: false, row: first.row }]
      : found.map((m) => matchOf(m, rowOf.get(m.id) ?? null));
    if (!matches.length) continue;
    const pick = picks.get(l.row);
    const decided = samePickFits(matches, pick);
    out.asks.set(l, { row: l.row, code: l.code, name: l.name, specification: spec, unit: l.patch.inventoryUnit ?? '', matches, decided, same: decided ? pick.same : null });
    if (!decided) {
      out.waiting.set(l, found);
      continue;
    }
    if (pick.same === null) continue;
    // 前面那一行自己也选了是哪一样的，跟着它走
    const lead = first && (out.joins.get(first) ?? first);
    const m = lead ? (out.adopts.get(lead) ?? out.stays.get(lead)) : found.find((x) => x.code === pick.same);
    if (!m) out.joins.set(l, lead!);
    else if ((mode === 'replace' || adoptable?.(m)) && !claimed.has(m.id)) {
      claimed.add(m.id);
      rowOf.set(m.id, l.row);
      out.adopts.set(l, m);
    } else out.stays.set(l, m);
  }
  const asked = new Set([...out.asks.keys()].map((l) => l.row));
  out.stale = input.picks.filter((p) => p.same !== null && !asked.has(p.row)).map((p) => p.row);
  return out;
}
