// 商品库：同步建档（docs/PRODUCT_LIBRARY.md 第 4 节）。把各来源里的商品登记进商品库——新来的自动归类、发编码，
// 归不了类的先登记成「待建档」；改了名的跟着改名称快照，删掉的标「档案已删」（编码留着不重用）；价目表发的编码原样沿用。
//   · 应用启动时（迁移与价目表补号之后）跑一次，把存量一次建档；之后每分钟的任务与打开商品库页面时补新来的。
//   · 先只读地对一遍，没有要改的不开事务；有才开事务、取锁、重新对一遍再写（两次之间来源可能又变了）。
//   · 自动同步不写审计（只写 product_sku_changes，经办人为空）：一分钟一次，写了审计只会把别的记录淹掉。
// 加锁（docs/LOCKING.md「商品库」）：商品库的咨询锁（事务级，全公司一把）→ 取号计数行（price_item_code_counters，
//   要取号时按 sheet 升序一次全锁上，与价目表「计数行永远最后锁」同一个规矩）→ 写商品库自己的三张表。
//   来源的表只读不锁；商品库的行只有拿着咨询锁的事务会写，所以计数行之后再写它们不会和谁等成环。

import {
  categoryForCode,
  childCategoryCode,
  classifyProduct,
  otherCategoryCode,
  PRODUCT_ROOTS,
  SKU_MAX_NO,
  skuCode,
  skuPrefixOf,
  type ProductChangeAction,
  type ProductSyncResult,
} from '@shared/product-library';
import type { Sql, Tx } from '../../db';
import { unprocessable } from '../../lib/errors';
import { withTx } from '../../lib/tx';
import { registerStoreLinkedCodes } from '../store-linked-codes';
import { loadSources, snapshotName, sourceId, type SourceProduct } from './sources';

/** 商品库的咨询锁：改类目、归类、同步建档都先取它（事务级，提交或回滚自动放） */
export const lockLibrary = async (tx: Tx): Promise<void> => {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended('product_library', 0))`;
};

export interface CategoryRow {
  id: number;
  code: string;
  parentId: number | null;
  level: number;
  prefix: string;
  name: string;
  active: boolean;
  builtin: boolean;
  counterKey: string | null;
  lastChildNo: number;
  version: number;
}

export interface SkuRow {
  id: number;
  sourceKind: string;
  sourceKey: string;
  skuCode: string | null;
  codeOrigin: 'price' | 'library' | null;
  categoryId: number | null;
  categoryLocked: boolean;
  name: string;
  formerCodes: string[];
  gone: boolean;
  version: number;
}

export async function loadCategoryRows(db: Sql | Tx): Promise<CategoryRow[]> {
  const rows = await db<CategoryRow[]>`
    SELECT id, code, parent_id, level, prefix, name, active, builtin, counter_key, last_child_no, version FROM product_categories ORDER BY code`;
  return rows.map((r) => ({ ...r, id: Number(r.id), parentId: r.parentId === null ? null : Number(r.parentId) }));
}

async function loadSkuRows(db: Sql | Tx): Promise<SkuRow[]> {
  const rows = await db<SkuRow[]>`
    SELECT id, source_kind, source_key, sku_code, code_origin, category_id, category_locked, name, former_codes, gone, version FROM product_skus ORDER BY id`;
  return rows.map((r) => ({ ...r, id: Number(r.id), categoryId: r.categoryId === null ? null : Number(r.categoryId) }));
}

/**
 * 内置的一级、二级类目与新一级的取号计数行：没有的补上（做过的不再做）。清单在 src/shared/product-library.ts，
 * 以后清单加了新的内置类目，下次启动或同步时自动补；已经有同名、同编码的不动。
 */
export async function ensureBuiltinCategories(sql: Sql): Promise<void> {
  const codes = new Set((await sql<{ code: string }[]>`SELECT code FROM product_categories`).map((r) => r.code));
  const counters = new Set((await sql<{ sheet: string }[]>`SELECT sheet FROM price_item_code_counters`).map((r) => r.sheet));
  const complete = PRODUCT_ROOTS.every((r) => codes.has(r.prefix) && counters.has(r.counterKey) && r.children.every(([no]) => codes.has(childCategoryCode(r.prefix, no))));
  if (complete) return;
  await withTx(sql, async (tx) => {
    await lockLibrary(tx);
    for (const [i, r] of PRODUCT_ROOTS.entries()) {
      await tx`
        INSERT INTO product_categories (code, parent_id, level, prefix, name, note, sort_order, builtin, counter_key)
        VALUES (${r.prefix}, NULL, 1, ${r.prefix}, ${r.name}, ${r.scope.slice(0, 100)}, ${(i + 1) * 10}, true, ${r.counterKey})
        ON CONFLICT DO NOTHING`;
      const [root] = await tx<{ id: number }[]>`SELECT id FROM product_categories WHERE code = ${r.prefix}`;
      if (!root) continue;
      for (const [j, [no, name]] of r.children.entries()) {
        await tx`
          INSERT INTO product_categories (code, parent_id, level, prefix, name, sort_order, builtin)
          VALUES (${childCategoryCode(r.prefix, no)}, ${root.id}, 2, ${r.prefix}, ${name}, ${(j + 1) * 10}, true)
          ON CONFLICT DO NOTHING`;
      }
    }
    // 计数行最后写（新的一级各占一行；价目表原有的五行已经在）
    for (const r of PRODUCT_ROOTS) await tx`INSERT INTO price_item_code_counters (sheet, last_no) VALUES (${r.counterKey}, 0) ON CONFLICT (sheet) DO NOTHING`;
  });
}

// ───────────── 对一遍：现在的来源与商品库差在哪 ─────────────

interface Plan {
  /** 新登记的（有价目表编码的沿用；归得了类的取号；归不了的待建档） */
  inserts: { src: SourceProduct; categoryId: number | null }[];
  /** 价目表条目落成了消费项目：原来按条目登记的那一行改挂到消费项目上（编码不变） */
  repoints: { id: number; src: SourceProduct }[];
  /** 同上，但消费项目自己已经登记过：按条目登记的那一行并进来（删掉），消费项目那一行用价目表的编码 */
  merges: { fromId: number; into: SkuRow; src: SourceProduct; categoryId: number }[];
  /** 改用价目表的编码（原来的编码作废留档） */
  recodes: { sku: SkuRow; code: string; categoryId: number }[];
  /** 待建档的现在归得了类了：取号 */
  files: { sku: SkuRow; categoryId: number }[];
  /** 没被人归过类的，按规则换到同一个一级下面的另一格 */
  moves: { sku: SkuRow; categoryId: number }[];
  names: { id: number; name: string }[];
  gone: { sku: SkuRow; gone: boolean }[];
  /** 门票、餐段还没有编码的登记键（先补号再对一遍） */
  needLinked: string[];
}

const planSize = (p: Plan) => p.inserts.length + p.repoints.length + p.merges.length + p.recodes.length + p.files.length + p.moves.length + p.names.length + p.gone.length + p.needLinked.length;

function makePlan(categories: CategoryRow[], skus: SkuRow[], sources: SourceProduct[]): Plan {
  const plan: Plan = { inserts: [], repoints: [], merges: [], recodes: [], files: [], moves: [], names: [], gone: [], needLinked: [] };
  const catByCode = new Map(categories.map((c) => [c.code, c]));
  const catById = new Map(categories.map((c) => [c.id, c]));
  /** 类目编码 → 在用的类目编号；没有（或停用了）的退到这个一级的「其他」，再没有就归不了 */
  const resolve = (code: string | null): number | null => {
    if (!code) return null;
    const c = catByCode.get(code);
    if (c?.active) return c.id;
    const other = catByCode.get(otherCategoryCode(code.slice(0, 2)));
    return other?.active ? other.id : null;
  };
  const bySource = new Map(skus.map((s) => [sourceId(s.sourceKind, s.sourceKey), s]));
  const byCode = new Map(skus.filter((s) => s.skuCode).map((s) => [s.skuCode!, s]));
  const seen = new Set<string>();

  for (const src of sources) {
    const id = sourceId(src.kind, src.key);
    seen.add(id);
    const sku = bySource.get(id);
    // 门票、餐段的编码归价目表那一套计数发：还没有的先补号，这一轮不登记（补完再对一遍）
    if (src.linkedKey && !src.priceCode) {
      plan.needLinked.push(src.linkedKey);
      continue;
    }
    const classified = classifyProduct(src.facts);
    // 价目表的编码现在在谁手里
    const holder = src.priceCode ? byCode.get(src.priceCode) : undefined;
    // 能沿用价目表编码：没人用着，或用着的是「按价目表条目登记」的那一行（同一样东西，现在落成了消费项目）
    const fromEntry = holder && holder.sourceKind === 'price_entry' && src.kind !== 'price_entry' ? holder : undefined;
    const priceCode = src.priceCode && (!holder || fromEntry) ? src.priceCode : null;
    const codeCategory = priceCode ? resolve(categoryForCode(priceCode, classified)) : null;

    if (!sku) {
      if (src.deleted) continue;
      if (src.kind === 'price_entry' && holder) continue; // 这个编码已经是别的商品的了
      if (fromEntry) {
        plan.repoints.push({ id: fromEntry.id, src });
        byCode.set(src.priceCode!, { ...fromEntry, sourceKind: src.kind, sourceKey: src.key });
        bySource.delete(sourceId(fromEntry.sourceKind, fromEntry.sourceKey));
        continue;
      }
      // 价目表的编码所在的一级还没有类目（不该发生：内置的五个一级启动时就补齐）：这一轮先不登记，免得另发一个编码
      if (priceCode && codeCategory === null) continue;
      plan.inserts.push({ src: { ...src, priceCode }, categoryId: priceCode ? codeCategory : resolve(classified) });
      continue;
    }

    const name = snapshotName(src.name);
    if (name !== sku.name) plan.names.push({ id: sku.id, name });
    if (src.deleted !== sku.gone) plan.gone.push({ sku, gone: src.deleted });

    if (priceCode && codeCategory !== null && sku.skuCode !== priceCode) {
      // 原来的类目在同一个一级下面就留着（人归过的不动）
      const kept = sku.categoryId !== null && catById.get(sku.categoryId)?.prefix === skuPrefixOf(priceCode) ? sku.categoryId : codeCategory;
      if (fromEntry) {
        plan.merges.push({ fromId: fromEntry.id, into: sku, src, categoryId: kept });
        bySource.delete(sourceId(fromEntry.sourceKind, fromEntry.sourceKey));
      } else plan.recodes.push({ sku, code: priceCode, categoryId: kept });
      if (sku.skuCode) byCode.delete(sku.skuCode);
      byCode.set(priceCode, sku);
      continue;
    }
    if (src.deleted) continue;
    if (sku.skuCode === null) {
      const categoryId = resolve(classified);
      if (categoryId !== null) plan.files.push({ sku, categoryId });
      continue;
    }
    if (!sku.categoryLocked) {
      const categoryId = resolve(categoryForCode(sku.skuCode, classified));
      if (categoryId !== null && categoryId !== sku.categoryId) plan.moves.push({ sku, categoryId });
    }
  }
  // 来源里已经没有的：标成档案已删
  for (const [id, sku] of bySource) if (!seen.has(id) && !sku.gone) plan.gone.push({ sku, gone: true });
  return plan;
}

// ───────────── 写 ─────────────

/** 取号：调用方已按 sheet 升序锁好计数行。用完 flush 写回 */
export class CodeCounters {
  private readonly last = new Map<string, number>();
  private readonly dirty = new Set<string>();
  private constructor(private readonly keyByPrefix: Map<string, string>) {}

  /** 锁住要用的计数行（不给就全锁），读出各自用到第几号 */
  static async lock(tx: Tx, categories: readonly Pick<CategoryRow, 'level' | 'prefix' | 'counterKey'>[], prefixes?: readonly string[]): Promise<CodeCounters> {
    const keyByPrefix = new Map(categories.filter((c) => c.level === 1 && c.counterKey).map((c) => [c.prefix, c.counterKey!]));
    const c = new CodeCounters(keyByPrefix);
    const keys = prefixes ? [...new Set(prefixes.map((p) => keyByPrefix.get(p)).filter((k): k is string => !!k))].sort() : null;
    if (keys && keys.length === 0) return c;
    const rows = keys
      ? await tx<{ sheet: string; lastNo: number }[]>`SELECT sheet, last_no FROM price_item_code_counters WHERE sheet IN ${tx(keys)} ORDER BY sheet FOR UPDATE`
      : await tx<{ sheet: string; lastNo: number }[]>`SELECT sheet, last_no FROM price_item_code_counters ORDER BY sheet FOR UPDATE`;
    for (const r of rows) c.last.set(r.sheet, Number(r.lastNo));
    return c;
  }

  /** 别人（门票、餐段补号）在同一个事务里动过门店那一行以后重读 */
  async reread(tx: Tx, sheet: string): Promise<void> {
    const [r] = await tx<{ lastNo: number }[]>`SELECT last_no FROM price_item_code_counters WHERE sheet = ${sheet}`;
    if (r) this.last.set(sheet, Number(r.lastNo));
  }

  next(prefix: string): string {
    const key = this.keyByPrefix.get(prefix);
    const last = key === undefined ? undefined : this.last.get(key);
    if (key === undefined || last === undefined) throw unprocessable('SKU_COUNTER_MISSING', `一级类目 ${prefix} 还没有取号计数，请刷新后再试`);
    if (last >= SKU_MAX_NO) throw unprocessable('SKU_COUNTER_FULL', `一级类目 ${prefix} 的编码用完了`);
    this.last.set(key, last + 1);
    this.dirty.add(key);
    return skuCode(prefix, last + 1);
  }

  async flush(tx: Tx): Promise<void> {
    for (const key of [...this.dirty].sort()) await tx`UPDATE price_item_code_counters SET last_no = ${this.last.get(key)!} WHERE sheet = ${key}`;
    this.dirty.clear();
  }
}

export interface ChangeRow {
  sku_id: number;
  action: ProductChangeAction;
  detail: Record<string, unknown>;
  staff_id: number | null;
}

export async function writeChanges(tx: Tx, rows: ChangeRow[]): Promise<void> {
  for (let i = 0; i < rows.length; i += 500) {
    const part = rows.slice(i, i + 500).map((r) => ({ ...r, detail: tx.json(r.detail as never) }));
    await tx`INSERT INTO product_sku_changes ${tx(part as never[])}`;
  }
}

async function apply(tx: Tx, categories: CategoryRow[], plan: Plan, counters: CodeCounters): Promise<Pick<ProductSyncResult, 'coded' | 'pending' | 'recoded' | 'gone'>> {
  const catById = new Map(categories.map((c) => [c.id, c]));
  const catCode = (id: number | null) => (id === null ? null : (catById.get(id)?.code ?? null));
  const changes: ChangeRow[] = [];
  const log = (skuId: number, action: ProductChangeAction, detail: Record<string, unknown>) => changes.push({ sku_id: skuId, action, detail, staff_id: null });
  const result = { coded: 0, pending: 0, recoded: 0, gone: 0 };

  for (const m of plan.merges) {
    await tx`UPDATE product_sku_changes SET sku_id = ${m.into.id} WHERE sku_id = ${m.fromId}`;
    await tx`DELETE FROM product_skus WHERE id = ${m.fromId}`;
    log(m.into.id, 'link', { code: m.src.priceCode, source: m.src.kind, merged: true });
  }
  for (const r of plan.repoints) {
    await tx`
      UPDATE product_skus SET source_kind = ${r.src.kind}, source_key = ${r.src.key}, name = ${snapshotName(r.src.name)}, gone = false, version = version + 1, updated_at = now()
      WHERE id = ${r.id}`;
    log(r.id, 'link', { code: r.src.priceCode, source: r.src.kind });
  }
  for (const r of [...plan.merges.map((m) => ({ sku: m.into, code: m.src.priceCode!, categoryId: m.categoryId })), ...plan.recodes]) {
    const former = r.sku.skuCode ? [...r.sku.formerCodes, r.sku.skuCode] : r.sku.formerCodes;
    await tx`
      UPDATE product_skus SET sku_code = ${r.code}, code_origin = 'price', category_id = ${r.categoryId}, former_codes = ${former}::text[],
        coded_at = COALESCE(coded_at, now()), version = version + 1, updated_at = now()
      WHERE id = ${r.sku.id}`;
    if (r.sku.skuCode) {
      log(r.sku.id, 'recode', { from: r.sku.skuCode, to: r.code, category: catCode(r.categoryId), why: 'price' });
      result.recoded += 1;
    } else {
      log(r.sku.id, 'register', { code: r.code, category: catCode(r.categoryId), origin: 'price' });
      result.coded += 1;
    }
  }
  for (const f of plan.files) {
    const code = counters.next(catById.get(f.categoryId)!.prefix);
    await tx`
      UPDATE product_skus SET sku_code = ${code}, code_origin = 'library', category_id = ${f.categoryId}, coded_at = now(), version = version + 1, updated_at = now()
      WHERE id = ${f.sku.id}`;
    log(f.sku.id, 'register', { code, category: catCode(f.categoryId), origin: 'library' });
    result.coded += 1;
  }
  // 新登记的一批一批写（存量第一次建档有上千样）
  const fresh = plan.inserts.map(({ src, categoryId }) => {
    const code = src.priceCode ?? (categoryId === null ? null : counters.next(catById.get(categoryId)!.prefix));
    return {
      source_kind: src.kind,
      source_key: src.key,
      sku_code: code,
      code_origin: code === null ? null : src.priceCode ? 'price' : 'library',
      category_id: code === null ? null : categoryId,
      name: snapshotName(src.name),
      coded_at: code === null ? null : new Date(),
    };
  });
  for (let i = 0; i < fresh.length; i += 500) {
    const part = fresh.slice(i, i + 500);
    const made = await tx<{ id: number; sourceKind: string; sourceKey: string }[]>`INSERT INTO product_skus ${tx(part as never[])} RETURNING id, source_kind, source_key`;
    const idOf = new Map(made.map((r) => [sourceId(r.sourceKind, r.sourceKey), Number(r.id)]));
    for (const row of part) {
      const id = idOf.get(sourceId(row.source_kind, row.source_key))!;
      if (row.sku_code === null) {
        log(id, 'register', { pending: true });
        result.pending += 1;
      } else {
        log(id, 'register', { code: row.sku_code, category: catCode(row.category_id), origin: row.code_origin });
        result.coded += 1;
      }
    }
  }
  for (const m of plan.moves) {
    await tx`UPDATE product_skus SET category_id = ${m.categoryId}, version = version + 1, updated_at = now() WHERE id = ${m.sku.id}`;
    log(m.sku.id, 'file', { from: catCode(m.sku.categoryId), to: catCode(m.categoryId), auto: true });
  }
  for (const n of plan.names) await tx`UPDATE product_skus SET name = ${n.name}, updated_at = now() WHERE id = ${n.id}`;
  for (const g of plan.gone) {
    await tx`UPDATE product_skus SET gone = ${g.gone}, version = version + 1, updated_at = now() WHERE id = ${g.sku.id}`;
    log(g.sku.id, g.gone ? 'gone' : 'back', {});
    if (g.gone) result.gone += 1;
  }
  await counters.flush(tx);
  await writeChanges(tx, changes);
  return result;
}

const pendingCount = async (db: Sql | Tx): Promise<number> => Number((await db<{ n: number }[]>`SELECT count(*)::int AS n FROM product_skus WHERE sku_code IS NULL AND NOT gone`)[0]!.n);

/**
 * 同步建档：各来源里的商品与商品库对一遍，差的补上。可以随时重跑，做过的不再做。
 * 返回这一次新建档、待建档、换码、标删的件数与现在一共还有多少待建档
 */
export async function syncProductLibrary(sql: Sql, log: (msg: string) => void = () => {}): Promise<ProductSyncResult> {
  await ensureBuiltinCategories(sql);
  const dry = makePlan(await loadCategoryRows(sql), await loadSkuRows(sql), await loadSources(sql));
  if (planSize(dry) === 0) return { coded: 0, pending: 0, recoded: 0, gone: 0, pendingTotal: await pendingCount(sql) };
  const result = await withTx(sql, async (tx) => {
    await lockLibrary(tx);
    const categories = await loadCategoryRows(tx);
    let plan = makePlan(categories, await loadSkuRows(tx), await loadSources(tx));
    if (planSize(plan) === 0) return { coded: 0, pending: 0, recoded: 0, gone: 0 };
    const allocates = plan.needLinked.length > 0 || plan.files.length > 0 || plan.inserts.some((i) => !i.src.priceCode && i.categoryId !== null);
    const counters = await CodeCounters.lock(tx, categories, allocates ? undefined : []);
    if (plan.needLinked.length > 0) {
      // 门票、餐段还没有编码的先补上（与价目表同一个门店计数），再对一遍
      await registerStoreLinkedCodes(tx, plan.needLinked, { staffId: null, source: 'backfill' });
      await counters.reread(tx, 'store');
      plan = makePlan(categories, await loadSkuRows(tx), await loadSources(tx));
    }
    return apply(tx, categories, plan, counters);
  });
  const total = { ...result, pendingTotal: await pendingCount(sql) };
  if (result.coded + result.pending + result.recoded + result.gone > 0) {
    log(
      `商品库：新建档 ${result.coded} 样${result.pending ? `、待建档 ${result.pending} 样` : ''}${result.recoded ? `、跟着价目表换码 ${result.recoded} 样` : ''}${result.gone ? `、档案已删 ${result.gone} 样` : ''}`,
    );
  }
  return total;
}

/**
 * 应用启动时用的那一次：出错只记一行、不往外抛。商品库是登记处，收银、开单都不靠它——
 * 某一样档案让建档出错时，不该连应用都起不来；每分钟的任务接着重试，后台「商品库」页面点「同步」也会把错报出来
 */
export async function syncProductLibraryAtStartup(sql: Sql, log: (msg: string) => void = () => {}, logError: (msg: string, error: unknown) => void = () => {}): Promise<ProductSyncResult | null> {
  try {
    return await syncProductLibrary(sql, log);
  } catch (error) {
    logError('商品库同步建档失败：不拦启动，每分钟的任务会接着重试', error);
    return null;
  }
}
