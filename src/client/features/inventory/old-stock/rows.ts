// 旧货入库、旧货出库页的每一行怎么判断（docs/OLD_STOCK.md 第 2、3 节）：对上系统里的哪一样、新物品归哪个小类、出到哪个部门、还差什么要改。
// 名称、日期、部门怎么认用 shared/old-stock.ts，和服务端同一份；这里只管页面上说什么，服务端确认时还会再核对一遍。
import type { Department, Material } from '@shared/inventory';
import { guessCategoryCode } from '@shared/category-guess';
import type { MaterialCategory } from '@shared/material-categories';
import {
  buildMatchIndex,
  isStoppedMaterial,
  matchCategory,
  matchOldStock,
  oldDateProblem,
  oldStockKey,
  parseOldDate,
  parseOldPrice,
  recordedBefore,
  sameUnit,
  tidyName,
  usedOnTake,
  type OldStockCol,
  type OldStockContext,
  type OldStockOutRowInput,
  type OldStockRecorded,
  type OldStockRowInput,
  type OldStockSheet,
  type OldStockWay,
} from '@shared/old-stock';
import { fitsDecimals, formatQty, parseQty, toBaseQty } from '@shared/quantity';
import { brokenCells, sayBroken, unlessBroken, type BrokenCell } from './formulas';

export interface OldRow {
  key: number;
  /** 表格里的第几行；逐样录入的从 1 往下排 */
  no: number;
  name: string;
  spec: string;
  unit: string;
  qty: string;
  location: string;
  /** 单价：元 / 这一行写的单位 */
  price: string;
  /** 这一行自己的日期：认得出的是 YYYY-MM-DD，认不出的留着原来写的；空 = 按整张的日期 */
  date: string;
  /** 出给哪个部门；null = 按整张的部门，或表里写的没认出来（看 deptText） */
  dept: number | null;
  deptText: string;
  note: string;
  /** 领走就算用掉；undefined = 没动过，食材默认算用掉 */
  used: boolean | undefined;
  /** 表格里写的 SKU 编码、小类：只当线索 */
  code: string;
  categoryText: string;
  /** undefined = 没动过，用表里写的或按名称猜的；null = 库管说分不清 */
  categoryId: number | null | undefined;
  /** 名称相近时库管点的：物料 id = 就是它，'new' = 都不是 */
  pick: number | 'new' | null;
  /** 以前录过，库管说是另一笔 */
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
  price: '',
  date: '',
  dept: null,
  deptText: '',
  note: '',
  used: undefined,
  code: '',
  categoryText: '',
  categoryId: undefined,
  pick: null,
  again: false,
  autoUnit: false,
  rejected: null,
  ...over,
});
/** 只有公式、没填东西的行：公式往下多拉了几行，算出来的都是 #N/A，不是要录的货 */
const isUnusedRow = (r: OldRow) => !r.name.trim() && ![r.spec, r.unit, r.qty, r.location].some(unlessBroken);
export const isBlankRow = (r: OldRow) => !(r.name.trim() || r.spec.trim() || r.unit.trim() || r.qty.trim() || r.location.trim());
/** 同一份表里写法一样的行：点一次「是哪一样」「哪个小类」，一起改 */
export const sameWriting = (a: OldRow, b: OldRow) => a.name === b.name && a.spec === b.spec && a.code === b.code;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
/** 「男宾部」「男宾」都认成男宾部，「员工餐」「食堂」「饭堂」认成员工食堂；对不上的不猜 */
export function matchDepartment<T extends { name: string; canteen?: boolean }>(text: string, departments: readonly T[]): T | null {
  const t = tidyName(text).replace(/小仓$/, '');
  const short = (n: string) => tidyName(n).replace(/部$/, '');
  return (
    departments.find((d) => tidyName(d.name) === t) ??
    departments.find((d) => short(d.name) === short(t)) ??
    (/^((员工|职工)(餐|餐厅|厨房)|(员工|职工)?(食堂|饭堂))$/.test(t) ? departments.find((d) => d.canteen) : undefined) ??
    null
  );
}

export type ColumnMap = Record<OldStockCol, number | null>;
export function rowsFromSheet(sheet: OldStockSheet, map: ColumnMap, o: Pick<JudgeOptions, 'way' | 'today' | 'departments'>): OldRow[] {
  // 日期、部门常常只写在每一组的第一行：空着的、写「同上」的跟上面那行
  const above: Partial<Record<OldStockCol, string>> = {};
  return sheet.rows
    .map((r) => {
      const at = (c: OldStockCol) => (map[c] === null ? '' : (r.cells[map[c]] ?? '').trim());
      const down = (c: OldStockCol) => {
        const t = at(c);
        if (t && !/^(同上|〃|["”″]+)$/.test(t)) above[c] = t;
        return above[c] ?? '';
      };
      const [date, deptText] = [down('date'), down('dept')];
      return blankRow(r.row, {
        // 出库单只写了编码、没写名称的，按编码对
        name: at('name') || (o.way === 'out' ? unlessBroken(at('code')) : ''),
        spec: at('spec'),
        unit: at('unit'),
        qty: at('qty'),
        location: at('location'),
        price: at('price'),
        date: date && (parseOldDate(date, o.today) ?? date),
        deptText,
        dept: (deptText && matchDepartment(deptText, o.departments)?.id) || null,
        note: at('note'),
        code: at('code'),
        categoryText: at('category'),
      });
    })
    .filter((r) => !isUnusedRow(r));
}

export type IssueKind = 'formula' | 'name' | 'spec' | 'unit' | 'qty' | 'location' | 'date' | 'dept' | 'near' | 'missing' | 'stopped' | 'again' | 'short' | 'server';
export interface Judged {
  /** 对上了系统里的哪一样；null = 新物品（入库）、还没对上（出库） */
  material: Material | null;
  near: Material[];
  category: MaterialCategory | null;
  /** 小类是系统按名称猜的 */
  guessed: boolean;
  qtyMilli: number | null;
  priceE4: number | null;
  /** 出给哪个部门 */
  dept: Department | null;
  /** 领走就算用掉 */
  used: boolean;
  issue: { kind: IssueKind; text: string } | null;
  /** 写的是采购单位（箱），能换算成库存单位（瓶）的；单价跟着换 */
  convert: { unit: string; qty: string; price: string } | null;
  before: { qtyMilli: number; lastOn: string } | null;
  /** 表里公式坏了的格子 */
  broken: BrokenCell[];
}
export type Judge = (row: OldRow) => Judged;

export interface Matcher {
  match: (r: OldRow) => { exact: Material | null; near: Material[]; stopped: Material | null };
  categoryOf: (r: OldRow) => { category: MaterialCategory | null; guessed: boolean };
  byId: (id: number) => Material | null;
  codeOf: (categoryId: number | null) => string | null;
}
/** 名称、规格一样的只对一次：几千种物料逐个比名称，一千行每敲一个字都重算会卡 */
export function makeMatcher(materials: readonly Material[], categories: readonly MaterialCategory[], context: OldStockContext): Matcher {
  const usable = buildMatchIndex(
    materials.filter((m) => m.active && m.tracked),
    context.aliases,
  );
  const stopped = buildMatchIndex(materials.filter(isStoppedMaterial), []);
  const active = categories.filter((c) => c.active);
  const codes = new Map(categories.map((c) => [c.id, c.code]));
  const matches = new Map<string, ReturnType<Matcher['match']>>();
  const guesses = new Map<string, ReturnType<Matcher['categoryOf']>>();
  return {
    match: (r) => {
      const key = [r.name, r.spec, r.code].join('\n');
      let hit = matches.get(key);
      if (!hit) {
        const found = matchOldStock(r.name, r.spec, usable, r.code);
        hit = { ...found, stopped: found.exact ? null : matchOldStock(r.name, r.spec, stopped).exact };
        matches.set(key, hit);
      }
      return hit;
    },
    categoryOf: (r) => {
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
    },
    byId: (id) => usable.byId.get(id) ?? null,
    codeOf: (id) => (id === null ? null : (codes.get(id) ?? null)),
  };
}

export interface JudgeOptions {
  way: OldStockWay;
  context: OldStockContext;
  today: string;
  departments: readonly Department[];
  /** 没写部门的行出给哪个部门 */
  departmentId: number | null;
}
export function makeJudge(matcher: Matcher, o: JudgeOptions): Judge {
  const out = o.way === 'out';
  const seenKey = (materialId: number, departmentId: number | null) => `${materialId}/${departmentId ?? ''}`;
  const seen = new Map<string, OldStockRecorded[]>();
  for (const x of out ? o.context.issued.map((r) => ({ ...r, k: seenKey(r.materialId, r.departmentId) })) : o.context.recorded.map((r) => ({ ...r, k: seenKey(r.materialId, null) }))) {
    const list = seen.get(x.k);
    if (list) list.push(x);
    else seen.set(x.k, [x]);
  }
  const deptById = new Map(o.departments.map((d) => [d.id, d]));
  const done = new WeakMap<OldRow, Judged>();

  const judge = (r: OldRow): Judged => {
    const none: Judged = {
      material: null,
      near: [],
      category: null,
      guessed: false,
      qtyMilli: null,
      priceE4: null,
      dept: null,
      used: false,
      issue: null,
      convert: null,
      before: null,
      broken: brokenCells(r, o.way),
    };
    const name = r.name.trim();
    const bad = none.broken.filter((c) => c.blocks);
    const formula = bad.length ? { kind: 'formula' as const, text: `${sayBroken(bad)}：改成对的内容` } : null;
    // 名称、规格不知道是什么，就没法说是系统里的哪一样
    if (bad.some((c) => c.col === 'name' || c.col === 'spec')) return { ...none, issue: formula };
    if (!name) return { ...none, issue: { kind: 'name', text: '名称没填' } };
    const m = matcher.match(r);
    const material = m.exact ?? (typeof r.pick === 'number' ? matcher.byId(r.pick) : null);
    const near = !material && r.pick === null ? m.near : [];
    const { category, guessed } = material || out ? { category: null, guessed: false } : matcher.categoryOf(r);
    const qtyMilli = parseQty(r.qty);
    const deptId = r.dept ?? (r.deptText ? null : o.departmentId);
    const dept = out && deptId !== null ? (deptById.get(deptId) ?? null) : null;
    const before = material && (!out || dept) ? recordedBefore(seen.get(seenKey(material.id, dept?.id ?? null)), r.date || null) : null;
    const used = out && !!material && (material.counterUse || (r.used ?? usedOnTake(material, matcher.codeOf(material.categoryId ?? null))));
    const unit = r.unit.trim();
    const base: Judged = { material, near, category, guessed, qtyMilli, priceE4: parseOldPrice(r.price), dept, used, issue: null, convert: null, before, broken: none.broken };
    const stop = (kind: IssueKind, text: string, more: Partial<Judged> = {}): Judged => ({ ...base, ...more, issue: { kind, text } });

    if (formula) return { ...base, issue: formula };
    if (!material && m.stopped) return stop('stopped', `系统里有「${m.stopped.name}」（${m.stopped.code}），但${m.stopped.active ? '还是候选、没纳入库存' : '已经停用'}：请采购先启用，再录`);
    if (near.length) return stop('near', '系统里有名称相近的，点一下是哪一样');
    if (out && !material) return stop('missing', '系统里没有对上：在这里找一下是哪一样；以前没录过进货的，先到「旧货入库」录');
    if (name.length > 40) return stop('name', '名称最多 40 个字，多的写到规格里');
    if (r.spec.trim().length > 80) return stop('spec', '规格最多 80 个字');
    if (!unit) return stop('unit', material ? `单位没填，系统里按「${material.inventoryUnit}」记` : '单位没填');
    if (unit.length > 8) return stop('unit', '单位最多 8 个字');
    if (r.location.trim().length > 20) return stop('location', '存放位置最多 20 个字');
    if (!r.qty.trim()) return stop('qty', '数量没填');
    if (qtyMilli === null) return stop('qty', '数量只写数字，最多 3 位小数');
    if (qtyMilli === 0) return stop('qty', '数量是 0，不用录');
    if (material && !sameUnit(unit, material.inventoryUnit)) {
      const factor = material.purchaseFactorMilli;
      const packs = sameUnit(unit, material.purchaseUnit) && factor !== 1000 ? toBaseQty(qtyMilli, factor) : null;
      const price = base.priceE4 === null ? r.price : String(Math.round((base.priceE4 * 1000) / factor) / 10_000);
      return stop('unit', `系统里按「${material.inventoryUnit}」记，请换算成${material.inventoryUnit}的数量`, {
        convert: packs !== null ? { unit: material.inventoryUnit, qty: formatQty(packs), price } : null,
      });
    }
    if (material && !fitsDecimals(qtyMilli, material.decimals)) return stop('qty', material.decimals ? `数量最多 ${material.decimals} 位小数` : '这样东西按整数记');
    if (r.date) {
      const problem = ISO.test(r.date) ? oldDateProblem(r.date, o.today) : `日期「${r.date}」没认出来，选一下是哪天`;
      if (problem) return stop('date', problem);
    }
    if (out && !dept) return stop('dept', r.deptText ? `系统里没有「${r.deptText}」这个部门，选一下是哪个` : '要选领用部门');
    if (r.rejected) return stop('server', r.rejected);
    if (before && !r.again) {
      const day = r.date ? `${r.date} 这天` : `${before.lastOn} `;
      return stop('again', `${day}${dept ? `给${dept.name}` : ''}录过 ${formatQty(before.qtyMilli)} ${material!.inventoryUnit}，是另一笔吗`);
    }
    return base;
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
  /** 和上面第几行是同一样：数量加在一起，新物品只建一样 */
  sameAs: OldRow | null;
  ready: boolean;
}
export function judgeAll(rows: readonly OldRow[], judge: Judge, way: OldStockWay): JudgedRow[] {
  const seen = new Map<string, OldRow>();
  /** 出库：总仓还剩多少，按行往下减；有问题的行不占数量 */
  const left = new Map<number, number>();
  return rows
    .filter((r) => !isBlankRow(r))
    .map((row) => {
      let judged = judge(row);
      const m = judged.material;
      let sameAs: OldRow | null = null;
      // 名称、规格、单位还不知道是什么的，不拿来和别的行比
      const unknown = judged.broken.some((c) => c.col === 'name' || c.col === 'spec' || c.col === 'unit');
      if (row.name.trim() && !unknown && !judged.near.length && judged.issue?.kind !== 'stopped' && (m || way === 'in')) {
        const key = m ? `m:${m.id}` : `n:${oldStockKey(row.name, row.spec)}`;
        sameAs = seen.get(key) ?? null;
        if (!sameAs) seen.set(key, row);
      }
      if (!judged.issue && !m && sameAs && !sameUnit(sameAs.unit, row.unit)) {
        judged = { ...judged, issue: { kind: 'unit', text: `和第 ${sameAs.no} 行是同一样，单位要一样（那行写的是「${sameAs.unit.trim() || '空'}」）` } };
      }
      if (way === 'out' && m && !judged.issue) {
        const rest = left.get(m.id) ?? m.stockMilli;
        if (judged.qtyMilli! > rest) {
          const has = rest === m.stockMilli ? '总仓现在只有' : '前面几行出完，总仓只剩';
          judged = { ...judged, issue: { kind: 'short', text: `${has} ${formatQty(rest)} ${m.inventoryUnit}，不够出：先把进货录进来，或改数量` } };
        } else left.set(m.id, rest - judged.qtyMilli!);
      }
      return { row, judged, sameAs, ready: !judged.issue };
    });
}

const line = ({ row, judged }: JudgedRow) => ({
  row: row.no,
  name: row.name.trim(),
  spec: row.spec.trim(),
  unit: row.unit.trim(),
  qtyMilli: judged.qtyMilli!,
  date: row.date || null,
  again: row.again,
});
export const toInput = (x: JudgedRow): OldStockRowInput => ({
  ...line(x),
  materialId: x.judged.material?.id ?? null,
  categoryId: x.judged.material ? null : (x.judged.category?.id ?? null),
  location: unlessBroken(x.row.location),
  priceE4: x.judged.priceE4,
});
export const toOutInput = (x: JudgedRow): OldStockOutRowInput => ({
  ...line(x),
  materialId: x.judged.material!.id,
  departmentId: x.judged.dept!.id,
  used: x.judged.used,
  note: unlessBroken(x.row.note).slice(0, 200),
});
