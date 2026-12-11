// 商品库：人做的事——建类目、改类目、给商品归类（含换一级类目时换码）、改建档备注（docs/PRODUCT_LIBRARY.md 第 5 节）。
// 都不带操作编号（配置类的写入，不动钱、不动单据）：归类、改类目、改备注按页面带来的版本号核对，建类目靠「同一级不重名」挡重复——
//   没收到结果的那一次如果其实生效了，原样再提会被版本号或重名挡住（不会做两遍）；晚到的那一次也叠不到后来的操作上。
// 加锁（docs/LOCKING.md「商品库」）：商品库的咨询锁 → 类目行、商品行（按编号升序）→ 取号计数行（按 sheet 升序，最后锁）。

import {
  CATEGORY_BUILTIN_RESERVED,
  CATEGORY_MAX_CHILDREN,
  CATEGORY_MAX_LEVEL,
  CATEGORY_OTHER_NO,
  categoryNameKey,
  childCategoryCode,
  counterKeyOf,
  SKU_RESERVED_PREFIXES,
  skuPrefixOf,
  type LibraryCategory,
} from '@shared/product-library';
import type { Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { withTx } from '../../lib/tx';
import { CodeCounters, loadCategoryRows, lockLibrary, writeChanges, type ChangeRow } from './sync';

const CATEGORY_COLUMNS = ['id', 'code', 'parent_id', 'level', 'prefix', 'name', 'note', 'sort_order', 'active', 'builtin', 'version'] as const;
const categoryOf = (r: LibraryCategory): LibraryCategory => ({ ...r, id: Number(r.id), parentId: r.parentId === null ? null : Number(r.parentId) });

async function assertNameFree(tx: Tx, parentId: number | null, name: string, exceptId: number | null): Promise<void> {
  const [same] = await tx<{ id: number }[]>`
    SELECT id FROM product_categories
    WHERE coalesce(parent_id, 0) = ${parentId ?? 0} AND lower(regexp_replace(name, '\\s+', '', 'g')) = ${categoryNameKey(name)} AND id <> ${exceptId ?? 0}`;
  if (same) throw conflict('CATEGORY_NAME_TAKEN', `同一级下面已经有「${name}」了`);
}

export interface CategoryInput {
  /** 上一级；不给是新的一级（要给 prefix） */
  parentId: number | null;
  /** 新的一级的前缀：两位大写字母 */
  prefix?: string;
  name: string;
  note: string;
}

/** 建类目：下一级自动排号；新的一级另选两位字母、顺带建好它的「其他」与取号计数 */
export async function createCategory(deps: Deps, ctx: OpContext, input: CategoryInput): Promise<LibraryCategory> {
  return withTx(deps.sql, async (tx) => {
    await lockLibrary(tx);
    await assertNameFree(tx, input.parentId, input.name, null);
    let created: LibraryCategory;
    if (input.parentId === null) {
      const prefix = input.prefix ?? '';
      if (SKU_RESERVED_PREFIXES.includes(prefix)) throw unprocessable('CATEGORY_PREFIX_RESERVED', `「${prefix}」是系统里单号用的字母，容易看混，请换两个字母`);
      const [taken] = await tx<{ name: string }[]>`SELECT name FROM product_categories WHERE code = ${prefix}`;
      if (taken) throw conflict('CATEGORY_PREFIX_TAKEN', `前缀 ${prefix} 已经是「${taken.name}」的了`);
      const [{ n }] = await tx<[{ n: number }]>`SELECT coalesce(max(sort_order), 0)::int AS n FROM product_categories WHERE level = 1`;
      [created] = await tx<[LibraryCategory]>`
        INSERT INTO product_categories (code, parent_id, level, prefix, name, note, sort_order, counter_key, created_by, updated_by)
        VALUES (${prefix}, NULL, 1, ${prefix}, ${input.name}, ${input.note}, ${n + 10}, ${counterKeyOf(prefix)}, ${ctx.actor.id}, ${ctx.actor.id})
        RETURNING ${tx(CATEGORY_COLUMNS)}`;
      await tx`
        INSERT INTO product_categories (code, parent_id, level, prefix, name, sort_order, created_by, updated_by)
        VALUES (${childCategoryCode(prefix, CATEGORY_OTHER_NO)}, ${created.id}, 2, ${prefix}, '其他', 990, ${ctx.actor.id}, ${ctx.actor.id})`;
      // 计数行最后写
      await tx`INSERT INTO price_item_code_counters (sheet, last_no) VALUES (${counterKeyOf(prefix)}, 0) ON CONFLICT (sheet) DO NOTHING`;
    } else {
      const [parent] = await tx<{ id: number; code: string; level: number; prefix: string; name: string; active: boolean; lastChildNo: number }[]>`
        SELECT id, code, level, prefix, name, active, last_child_no FROM product_categories WHERE id = ${input.parentId} FOR UPDATE`;
      if (!parent) throw notFound('上一级类目不存在');
      if (!parent.active) throw unprocessable('CATEGORY_INACTIVE', `「${parent.name}」已经停用，不能在它下面加类目`);
      if (parent.level >= CATEGORY_MAX_LEVEL) throw unprocessable('CATEGORY_TOO_DEEP', `类目最多 ${CATEGORY_MAX_LEVEL} 级`);
      const no = Math.max(Number(parent.lastChildNo), parent.level === 1 ? CATEGORY_BUILTIN_RESERVED : 0) + 1;
      if (no > CATEGORY_MAX_CHILDREN) throw unprocessable('CATEGORY_FULL', `「${parent.name}」下面的类目排满了（最多到 ${CATEGORY_MAX_CHILDREN} 号）`);
      const [{ n }] = await tx<[{ n: number }]>`SELECT coalesce(max(sort_order) FILTER (WHERE code NOT LIKE '%-99'), 0)::int AS n FROM product_categories WHERE parent_id = ${parent.id}`;
      [created] = await tx<[LibraryCategory]>`
        INSERT INTO product_categories (code, parent_id, level, prefix, name, note, sort_order, created_by, updated_by)
        VALUES (${childCategoryCode(parent.code, no)}, ${parent.id}, ${parent.level + 1}, ${parent.prefix}, ${input.name}, ${input.note}, ${n + 10}, ${ctx.actor.id}, ${ctx.actor.id})
        RETURNING ${tx(CATEGORY_COLUMNS)}`;
      await tx`UPDATE product_categories SET last_child_no = ${no}, updated_at = now() WHERE id = ${parent.id}`;
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'product_library',
      targetType: 'product_categories',
      targetId: created.id,
      detail: { action: 'category_create', label: `商品库新建类目 ${created.code} ${created.name}`, code: created.code, name: created.name },
      ip: ctx.ip,
    });
    return categoryOf(created);
  });
}

export interface CategoryPatch {
  name: string;
  note: string;
  sortOrder: number;
  active: boolean;
  version: number;
}

/** 改类目：名称、说明、排序、停用。编码不改；内置的不能停用；还有商品或在用的下一级时不能停用 */
export async function updateCategory(deps: Deps, ctx: OpContext, id: number, patch: CategoryPatch): Promise<LibraryCategory> {
  return withTx(deps.sql, async (tx) => {
    await lockLibrary(tx);
    const [had] = await tx<(LibraryCategory & { parentId: number | null })[]>`SELECT ${tx(CATEGORY_COLUMNS)} FROM product_categories WHERE id = ${id} FOR UPDATE`;
    if (!had) throw notFound('类目不存在');
    if (Number(had.version) !== patch.version) throw conflict('VERSION_CONFLICT', '这个类目刚被别人改过，请刷新后再改');
    const parentId = had.parentId === null ? null : Number(had.parentId);
    if (categoryNameKey(patch.name) !== categoryNameKey(had.name)) await assertNameFree(tx, parentId, patch.name, id);
    if (!patch.active && had.active) {
      if (had.builtin) throw unprocessable('CATEGORY_BUILTIN', '内置的类目不能停用（可以改名）');
      const [{ items, children }] = await tx<[{ items: number; children: number }]>`
        SELECT (SELECT count(*)::int FROM product_skus WHERE category_id = ${id}) AS items,
               (SELECT count(*)::int FROM product_categories WHERE parent_id = ${id} AND active) AS children`;
      if (items > 0) throw unprocessable('CATEGORY_IN_USE', `「${had.name}」下面还有 ${items} 样商品，先把它们归到别的类目再停用`);
      if (children > 0) throw unprocessable('CATEGORY_IN_USE', `「${had.name}」下面还有 ${children} 个在用的类目，先停用它们`);
    }
    if (patch.active && !had.active && parentId !== null) {
      const [parent] = await tx<{ name: string; active: boolean }[]>`SELECT name, active FROM product_categories WHERE id = ${parentId}`;
      if (parent && !parent.active) throw unprocessable('CATEGORY_INACTIVE', `上一级「${parent.name}」停用着，先启用它`);
    }
    const [next] = await tx<[LibraryCategory]>`
      UPDATE product_categories SET name = ${patch.name}, note = ${patch.note}, sort_order = ${patch.sortOrder}, active = ${patch.active},
        version = version + 1, updated_by = ${ctx.actor.id}, updated_at = now()
      WHERE id = ${id} RETURNING ${tx(CATEGORY_COLUMNS)}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'product_library',
      targetType: 'product_categories',
      targetId: id,
      detail: {
        action: 'category_update',
        label: `商品库改类目 ${had.code} ${next.name}${patch.active === had.active ? '' : patch.active ? '（启用）' : '（停用）'}`,
        code: had.code,
        before: { name: had.name, note: had.note, sortOrder: had.sortOrder, active: had.active },
        after: { name: next.name, note: next.note, sortOrder: next.sortOrder, active: next.active },
      },
      ip: ctx.ip,
    });
    return categoryOf(next);
  });
}

export interface FileResult {
  /** 归了类的（含新发编码的） */
  filed: number;
  /** 其中新发了编码的（原来待建档） */
  coded: number;
  /** 其中换了编码的（换一级类目） */
  recoded: number;
}

/**
 * 给商品归类：放到一个二级或三级类目里。待建档的这时取号；同一个一级下面换，编码不变；换到另一个一级要 allowRecode（页面先问一句），
 * 换新编码、原来的作废留档；价目表发的编码不能换一级。归过的标「人归过类」，自动归类不再动它。一批要么都成、要么都不成
 */
export async function fileProducts(deps: Deps, ctx: OpContext, input: { items: { id: number; version: number }[]; categoryId: number; allowRecode: boolean }): Promise<FileResult> {
  const seen = new Map(input.items.map((i) => [i.id, i.version]));
  const ids = [...seen.keys()].sort((a, b) => a - b);
  return withTx(deps.sql, async (tx) => {
    await lockLibrary(tx);
    const categories = await loadCategoryRows(tx);
    const byId = new Map(categories.map((c) => [c.id, c]));
    const target = byId.get(input.categoryId);
    if (!target) throw notFound('类目不存在');
    if (!target.active) throw unprocessable('CATEGORY_INACTIVE', `「${target.name}」已经停用，请选别的类目`);
    if (target.level < 2) throw unprocessable('CATEGORY_NOT_LEAF', `请选「${target.name}」下面的一个类目（拿不准的放「其他」）`);
    const skus = await tx<
      { id: number; skuCode: string | null; codeOrigin: 'price' | 'library' | null; categoryId: number | null; categoryLocked: boolean; name: string; formerCodes: string[]; version: number }[]
    >`SELECT id, sku_code, code_origin, category_id, category_locked, name, former_codes, version FROM product_skus WHERE id IN ${tx(ids)} ORDER BY id FOR UPDATE`;
    if (skus.length !== ids.length) throw notFound('有商品不在商品库里了，请刷新后再试');
    // 锁住以后核对版本：页面上看到的不是现在的（别人刚归过类、同步刚换过码或标了已删）整批不做
    const stale = skus.filter((s) => Number(s.version) !== seen.get(Number(s.id)));
    if (stale.length > 0) {
      const names = `${stale
        .slice(0, 3)
        .map((s) => `「${s.name}」`)
        .join('、')}${stale.length > 3 ? ` 等 ${stale.length} 样` : ''}`;
      throw conflict('VERSION_CONFLICT', `${names}刚变过（别人归了类，或同步更新了），请刷新后再归类`, { ids: stale.map((s) => Number(s.id)) });
    }
    const crossing = skus.filter((s) => s.skuCode !== null && skuPrefixOf(s.skuCode) !== target.prefix);
    const fromPrice = crossing.filter((s) => s.codeOrigin === 'price');
    if (fromPrice.length > 0) {
      const names = `${fromPrice
        .slice(0, 3)
        .map((s) => `「${s.name}」`)
        .join('、')}${fromPrice.length > 3 ? ` 等 ${fromPrice.length} 样` : ''}`;
      throw unprocessable('PRODUCT_CODE_FROM_PRICE', `${names}的编码是价目表发的，跟着价目表的板块走，不能换到别的一级类目`, { ids: fromPrice.map((s) => Number(s.id)) });
    }
    if (crossing.length > 0 && !input.allowRecode) {
      throw conflict('PRODUCT_RECODE_CONFIRM', `有 ${crossing.length} 样要换到另一个一级类目，会换成新的编码（原来的编码作废留档）`, {
        count: crossing.length,
        items: crossing.slice(0, 20).map((s) => ({ id: Number(s.id), name: s.name, skuCode: s.skuCode })),
      });
    }
    const allocating = skus.some((s) => s.skuCode === null) || crossing.length > 0;
    const counters = await CodeCounters.lock(tx, categories, allocating ? [target.prefix] : []);
    const changes: ChangeRow[] = [];
    const result: FileResult = { filed: 0, coded: 0, recoded: 0 };
    for (const s of skus) {
      const id = Number(s.id);
      const from = s.categoryId === null ? null : (byId.get(Number(s.categoryId))?.code ?? null);
      if (s.skuCode === null) {
        const code = counters.next(target.prefix);
        await tx`
          UPDATE product_skus SET sku_code = ${code}, code_origin = 'library', category_id = ${target.id}, category_locked = true, filed_by = ${ctx.actor.id},
            coded_at = now(), version = version + 1, updated_at = now()
          WHERE id = ${id}`;
        changes.push({ sku_id: id, action: 'register', detail: { code, category: target.code, origin: 'library' }, staff_id: ctx.actor.id });
        result.coded += 1;
      } else if (skuPrefixOf(s.skuCode) !== target.prefix) {
        const code = counters.next(target.prefix);
        await tx`
          UPDATE product_skus SET sku_code = ${code}, code_origin = 'library', category_id = ${target.id}, category_locked = true, filed_by = ${ctx.actor.id},
            former_codes = ${[...s.formerCodes, s.skuCode]}::text[], version = version + 1, updated_at = now()
          WHERE id = ${id}`;
        changes.push({ sku_id: id, action: 'recode', detail: { from: s.skuCode, to: code, category: target.code, fromCategory: from }, staff_id: ctx.actor.id });
        result.recoded += 1;
      } else {
        if (Number(s.categoryId) === target.id && s.categoryLocked) continue;
        await tx`
          UPDATE product_skus SET category_id = ${target.id}, category_locked = true, filed_by = ${ctx.actor.id}, version = version + 1, updated_at = now()
          WHERE id = ${id}`;
        changes.push({ sku_id: id, action: 'file', detail: { from, to: target.code }, staff_id: ctx.actor.id });
      }
      result.filed += 1;
    }
    await counters.flush(tx);
    await writeChanges(tx, changes);
    if (result.filed > 0) {
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'product_library',
        targetType: 'product_skus',
        detail: {
          action: 'file',
          label: `商品库归类 ${result.filed} 样到 ${target.code} ${target.name}${result.coded ? `，新发编码 ${result.coded} 样` : ''}${result.recoded ? `，换编码 ${result.recoded} 样` : ''}`,
          category: target.code,
          ...result,
          first: skus.slice(0, 20).map((s) => s.name),
        },
        ip: ctx.ip,
      });
    }
    return result;
  });
}

/** 改建档备注（商品库自己的一句话，不影响开单） */
export async function setProductNote(deps: Deps, ctx: OpContext, id: number, input: { note: string; version: number }): Promise<{ id: number; note: string; version: number }> {
  return withTx(deps.sql, async (tx) => {
    await lockLibrary(tx);
    const [had] = await tx<{ note: string; version: number; name: string; skuCode: string | null }[]>`SELECT note, version, name, sku_code FROM product_skus WHERE id = ${id} FOR UPDATE`;
    if (!had) throw notFound('商品不在商品库里');
    if (Number(had.version) !== input.version) throw conflict('VERSION_CONFLICT', '这样商品刚被改过，请刷新后再改');
    if (had.note === input.note) return { id, note: had.note, version: Number(had.version) };
    const [next] = await tx<[{ version: number }]>`UPDATE product_skus SET note = ${input.note}, version = version + 1, updated_at = now() WHERE id = ${id} RETURNING version`;
    await writeChanges(tx, [{ sku_id: id, action: 'note', detail: { from: had.note, to: input.note }, staff_id: ctx.actor.id }]);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'product_library',
      targetType: 'product_skus',
      targetId: id,
      detail: { action: 'note', label: `商品库改备注 ${had.skuCode ?? '待建档'} ${had.name}`, before: had.note, after: input.note },
      ip: ctx.ip,
    });
    return { id, note: input.note, version: Number(next.version) };
  });
}
