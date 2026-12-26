// 旧货入库页的每一行怎么判断（docs/OLD_STOCK.md 第 2 节）：对上系统里的哪一样、新物品归哪个小类、还差什么要改。
// 名称怎么对用 shared/old-stock.ts，和服务端同一份；这里只管页面上说什么，服务端确认入库时还会再核对一遍。
import type { Material } from '@shared/inventory';
import { guessCategoryCode } from '@shared/category-guess';
import type { MaterialCategory } from '@shared/material-categories';
import {
  buildMatchIndex,
  isStoppedMaterial,
  matchCategory,
  matchOldStock,
  oldStockKey,
  sameUnit,
  type OldStockCol,
  type OldStockContext,
  type OldStockRowInput,
  type OldStockSheet,
} from '@shared/old-stock';
import { fitsDecimals, formatQty, parseQty, toBaseQty } from '@shared/quantity';

export interface OldRow {
  key: number;
  /** 表格里的第几行；逐样录入的从 1 往下排 */
  no: number;
  name: string;
  spec: string;
  unit: string;
  qty: string;
  location: string;
  /** 表格里写的 SKU 编码、小类：只当线索 */
  code: string;
  categoryText: string;
  /** undefined = 没动过，用表里写的或按名称猜的；null = 库管说分不清 */
  categoryId: number | null | undefined;
  /** 名称相近时库管点的：物料 id = 就是它，'new' = 都不是 */
  pick: number | 'new' | null;
  /** 以前录过，库管说是另一批 */
  again: boolean;
  /** 单位是按系统里那一样自动带出来的 */
  autoUnit: boolean;
  /** 服务端核对时说的，改一下这一行就去掉 */
  rejected: string | null;
}

let lastKey = 0;
export const blankRow = (no: number, over: Partial<OldRow> = {}): OldRow => ({
  key: ++lastKey,
  no,
  name: '',
  spec: '',
  unit: '',
  qty: '',
  location: '',
  code: '',
  categoryText: '',
  categoryId: undefined,
  pick: null,
  again: false,
  autoUnit: false,
  rejected: null,
  ...over,
});
export const isBlankRow = (r: OldRow) => !(r.name.trim() || r.spec.trim() || r.unit.trim() || r.qty.trim() || r.location.trim());

export type ColumnMap = Record<OldStockCol, number | null>;
export function rowsFromSheet(sheet: OldStockSheet, map: ColumnMap): OldRow[] {
  return sheet.rows
    .map((r) => {
      const at = (c: OldStockCol) => (map[c] === null ? '' : (r.cells[map[c]] ?? '').trim());
      return blankRow(r.row, { name: at('name'), spec: at('spec'), unit: at('unit'), qty: at('qty'), location: at('location'), code: at('code'), categoryText: at('category') });
    })
    .filter((r) => !isBlankRow(r));
}

export type IssueKind = 'name' | 'spec' | 'unit' | 'qty' | 'location' | 'near' | 'stopped' | 'again' | 'dup' | 'server';
export interface Judged {
  /** 对上了系统里的哪一样；null = 新物品 */
  material: Material | null;
  near: Material[];
  category: MaterialCategory | null;
  /** 小类是系统按名称猜的 */
  guessed: boolean;
  qtyMilli: number | null;
  issue: { kind: IssueKind; text: string } | null;
  /** 写的是采购单位（箱），能换算成库存单位（瓶）的 */
  convert: { unit: string; qty: string } | null;
  before: { qtyMilli: number; lastOn: string } | null;
}

export type Judge = (row: OldRow) => Judged;

/** 名称、规格一样的只对一次：几千种物料逐个比名称，一千行每敲一个字都重算会卡 */
export function makeJudge(materials: readonly Material[], categories: readonly MaterialCategory[], context: OldStockContext): Judge {
  const usable = buildMatchIndex(
    materials.filter((m) => m.active && m.tracked),
    context.aliases,
  );
  const stopped = buildMatchIndex(materials.filter(isStoppedMaterial), []);
  const recorded = new Map(context.recorded.map((x) => [x.materialId, x]));
  const active = categories.filter((c) => c.active);
  const matches = new Map<string, { exact: Material | null; near: Material[]; stopped: Material | null }>();
  const guesses = new Map<string, { category: MaterialCategory | null; guessed: boolean }>();
  const done = new WeakMap<OldRow, Judged>();

  const match = (r: OldRow) => {
    const key = [r.name, r.spec, r.code].join('\n');
    let hit = matches.get(key);
    if (!hit) {
      const found = matchOldStock(r.name, r.spec, usable, r.code);
      hit = { ...found, stopped: found.exact ? null : matchOldStock(r.name, r.spec, stopped).exact };
      matches.set(key, hit);
    }
    return hit;
  };
  const categoryOf = (r: OldRow) => {
    if (r.categoryId !== undefined) return { category: active.find((c) => c.id === r.categoryId) ?? null, guessed: false };
    const key = [r.name, r.categoryText].join('\n');
    let hit = guesses.get(key);
    if (!hit) {
      const written = matchCategory(r.categoryText, active);
      const code = written ? null : guessCategoryCode(r.name, r.categoryText);
      const guess = code ? (active.find((c) => c.code === code) ?? null) : null;
      hit = { category: written ?? guess, guessed: !written && !!guess };
      guesses.set(key, hit);
    }
    return hit;
  };

  const judge = (r: OldRow): Judged => {
    const none = { material: null, near: [], category: null, guessed: false, qtyMilli: null, convert: null, before: null };
    const name = r.name.trim();
    if (!name) return { ...none, issue: { kind: 'name', text: '名称没填' } };
    const m = match(r);
    const material = m.exact ?? (typeof r.pick === 'number' ? (usable.byId.get(r.pick) ?? null) : null);
    const near = !material && r.pick === null ? m.near : [];
    const { category, guessed } = material ? { category: null, guessed: false } : categoryOf(r);
    const qtyMilli = parseQty(r.qty);
    const before = material ? (recorded.get(material.id) ?? null) : null;
    const unit = r.unit.trim();
    const base = { material, near, category, guessed, qtyMilli, convert: null, before };
    const stop = (kind: IssueKind, text: string, more: Partial<Judged> = {}): Judged => ({ ...base, ...more, issue: { kind, text } });

    if (!material && m.stopped) return stop('stopped', `系统里有「${m.stopped.name}」（${m.stopped.code}），但${m.stopped.active ? '还是候选、没纳入库存' : '已经停用'}：请采购先启用，再录`);
    if (near.length) return stop('near', '系统里有名称相近的，点一下是哪一样');
    if (name.length > 40) return stop('name', '名称最多 40 个字，多的写到规格里');
    if (r.spec.trim().length > 80) return stop('spec', '规格最多 80 个字');
    if (!unit) return stop('unit', material ? `单位没填，系统里按「${material.inventoryUnit}」记` : '单位没填');
    if (unit.length > 8) return stop('unit', '单位最多 8 个字');
    if (r.location.trim().length > 20) return stop('location', '存放位置最多 20 个字');
    if (!r.qty.trim()) return stop('qty', '数量没填');
    if (qtyMilli === null) return stop('qty', '数量只写数字，最多 3 位小数');
    if (qtyMilli === 0) return stop('qty', '数量是 0，不用录');
    if (material && !sameUnit(unit, material.inventoryUnit)) {
      const packs = sameUnit(unit, material.purchaseUnit) && material.purchaseFactorMilli !== 1000 ? toBaseQty(qtyMilli, material.purchaseFactorMilli) : null;
      return stop('unit', `系统里按「${material.inventoryUnit}」记，请换算成${material.inventoryUnit}的数量`, {
        convert: packs !== null ? { unit: material.inventoryUnit, qty: formatQty(packs) } : null,
      });
    }
    if (material && !fitsDecimals(qtyMilli, material.decimals)) return stop('qty', material.decimals ? `数量最多 ${material.decimals} 位小数` : '这样东西按整数记');
    if (r.rejected) return stop('server', r.rejected);
    if (before && !r.again) return stop('again', `之前录过 ${formatQty(before.qtyMilli)} ${material!.inventoryUnit}（${before.lastOn}），是另一批吗`);
    return { ...base, issue: null };
  };
  return (r) => {
    let j = done.get(r);
    if (!j) {
      j = judge(r);
      done.set(r, j);
    }
    return j;
  };
}

export interface JudgedRow {
  row: OldRow;
  judged: Judged;
  /** 和上面第几行是同一样 */
  dupOf: OldRow | null;
  ready: boolean;
}
export function judgeAll(rows: readonly OldRow[], judge: Judge): JudgedRow[] {
  const seen = new Map<string, OldRow>();
  return rows
    .filter((r) => !isBlankRow(r))
    .map((row) => {
      const judged = judge(row);
      let dupOf: OldRow | null = null;
      if (row.name.trim() && judged.issue?.kind !== 'near' && judged.issue?.kind !== 'stopped') {
        const key = judged.material ? `m:${judged.material.id}` : `n:${oldStockKey(row.name, row.spec)}`;
        dupOf = seen.get(key) ?? null;
        if (!dupOf) seen.set(key, row);
      }
      return { row, judged, dupOf, ready: !judged.issue && !dupOf };
    });
}

/** 同一样写了两行（放在两处）：数量加到上面那一行。单位不一样、数量没写对的加不了 */
export function mergedQty(into: OldRow, from: OldRow): string | null {
  const [a, b] = [parseQty(into.qty), parseQty(from.qty)];
  return a !== null && b !== null && sameUnit(into.unit, from.unit) ? formatQty(a + b) : null;
}

export const toInput = ({ row, judged }: JudgedRow): OldStockRowInput => ({
  row: row.no,
  materialId: judged.material?.id ?? null,
  name: row.name.trim(),
  spec: row.spec.trim(),
  unit: row.unit.trim(),
  qtyMilli: judged.qtyMilli!,
  categoryId: judged.material ? null : (judged.category?.id ?? null),
  location: row.location.trim(),
  again: row.again,
});
