// 商品库：读——类目与商品清单、改动记录、导出（docs/PRODUCT_LIBRARY.md 第 6 节）。只读、不加锁。
// 名称、规格、价格、在不在用都是从原来的档案现读的（商品库只存编码、类目与名称快照）；原来的档案没了的用快照。

import type { PriceTier } from '@shared/catalog';
import {
  categoryPath,
  PRODUCT_CHANGE_LABELS,
  PRODUCT_EDITABLE_TEXT,
  PRODUCT_SHEET,
  PRODUCT_SHEET_COLUMNS,
  PRODUCT_ROOTS,
  PRODUCT_RULES,
  PRODUCT_SOURCE_LABELS,
  TIER_SUFFIX,
  tierSkuCode,
  type LibraryCategory,
  type LibraryProduct,
  type ProductChange,
  type ProductChangeAction,
  type ProductLibrary,
  type ProductSourceKind,
} from '@shared/product-library';
import type { Db } from '../../db';
import { buildWorkbook, type WbCell, type WbSheet } from '../../lib/xlsx';
import { loadItems } from '../catalog';
import { editableOf } from './import';
import { loadSources, sourceId } from './sources';

async function loadCategories(db: Db): Promise<LibraryCategory[]> {
  const rows = await db<LibraryCategory[]>`
    SELECT c.id, c.code, c.parent_id, c.level, c.prefix, c.name, c.note, c.sort_order, c.active, c.builtin, c.version
    FROM product_categories c JOIN product_categories r ON r.code = c.prefix
    ORDER BY r.sort_order, r.code, c.level, c.sort_order, c.code`;
  return rows.map((r) => ({ ...r, id: Number(r.id), parentId: r.parentId === null ? null : Number(r.parentId) }));
}

export async function loadLibrary(db: Db): Promise<ProductLibrary> {
  const categories = await loadCategories(db);
  const sources = new Map((await loadSources(db)).map((s) => [sourceId(s.kind, s.key), s]));
  const rows = await db<
    {
      id: number;
      sourceKind: ProductSourceKind;
      sourceKey: string;
      skuCode: string | null;
      codeOrigin: 'price' | 'library' | null;
      categoryId: number | null;
      categoryLocked: boolean;
      name: string;
      formerCodes: string[];
      note: string;
      gone: boolean;
      version: number;
    }[]
  >`
    SELECT id, source_kind, source_key, sku_code, code_origin, category_id, category_locked, name, former_codes, note, gone, version
    FROM product_skus ORDER BY sku_code NULLS FIRST, id`;
  const products: LibraryProduct[] = rows.map((r) => {
    const src = sources.get(sourceId(r.sourceKind, r.sourceKey));
    return {
      id: Number(r.id),
      skuCode: r.skuCode,
      codeOrigin: r.codeOrigin,
      formerCodes: r.formerCodes,
      categoryId: r.categoryId === null ? null : Number(r.categoryId),
      categoryLocked: r.categoryLocked,
      sourceKind: r.sourceKind,
      sourceKey: r.sourceKey,
      name: src?.name ?? r.name,
      spec: src?.spec ?? '',
      priceText: src?.priceText ?? '—',
      prices: src?.prices ?? [],
      active: !r.gone && (src?.active ?? false),
      gone: r.gone || !src,
      link: r.gone ? null : (src?.link ?? null),
      note: r.note,
      version: Number(r.version),
    };
  });
  return { categories, products };
}

/** 类目编码 → 全名（「康美理疗 / SPA」）；找不到的照写编码 */
function pathByCode(categories: readonly LibraryCategory[]): (code: unknown) => string {
  const byCode = new Map(categories.map((c) => [c.code, c]));
  return (code) => {
    const c = typeof code === 'string' ? byCode.get(code) : undefined;
    return c ? `${c.code} ${categoryPath(categories, c.id)}` : typeof code === 'string' ? code : '';
  };
}

function changeText(action: ProductChangeAction, d: Record<string, unknown>, path: (code: unknown) => string): string {
  switch (action) {
    case 'register':
      return d.pending ? '登记进商品库，系统认不出类目，待建档' : `建档 ${String(d.code)} · ${path(d.category)}${d.origin === 'price' ? '（沿用价目表的编码）' : ''}`;
    case 'file':
      return `${d.from ? path(d.from) : '待建档'} → ${path(d.to)}${d.auto ? '（来源改了，自动换）' : ''}`;
    case 'recode':
      return `${String(d.from)} → ${String(d.to)} · ${path(d.category)}${d.why === 'price' ? '（跟着价目表的编码）' : '（换了一级类目，原来的编码作废留档）'}`;
    case 'link':
      return `价目表里的这一项落成了${PRODUCT_SOURCE_LABELS[d.source as ProductSourceKind] ?? '档案'}，编码 ${String(d.code)} 不变`;
    case 'gone':
      return '原来的档案删了，编码留着不再给别的用';
    case 'back':
      return '原来的档案恢复了';
    case 'note':
      return d.to ? `备注：${String(d.to)}` : '清掉了备注';
  }
}

export async function listChanges(db: Db, q: { before?: number; limit: number; skuId?: number }): Promise<{ items: ProductChange[]; nextCursor: number | null }> {
  const path = pathByCode(await loadCategories(db));
  const rows = await db<{ id: number; skuId: number; action: ProductChangeAction; detail: Record<string, unknown>; createdAt: Date; name: string; skuCode: string | null; staffName: string | null }[]>`
    SELECT c.id, c.sku_id, c.action, c.detail, c.created_at, s.name, s.sku_code, st.display_name AS staff_name
    FROM product_sku_changes c JOIN product_skus s ON s.id = c.sku_id LEFT JOIN staff st ON st.id = c.staff_id
    WHERE true ${q.before ? db`AND c.id < ${q.before}` : db``} ${q.skuId ? db`AND c.sku_id = ${q.skuId}` : db``}
    ORDER BY c.id DESC LIMIT ${q.limit + 1}`;
  const page = rows.slice(0, q.limit);
  return {
    items: page.map((r) => ({
      id: Number(r.id),
      skuId: Number(r.skuId),
      action: r.action,
      name: r.name,
      skuCode: r.skuCode,
      text: PRODUCT_CHANGE_LABELS[r.action] ? changeText(r.action, r.detail ?? {}, path) : '',
      staffName: r.staffName,
      createdAt: new Date(r.createdAt).toISOString(),
    })),
    nextCursor: rows.length > q.limit ? Number(page[page.length - 1]!.id) : null,
  };
}

const head = (labels: string[]): { cells: WbCell[] } => ({ cells: labels.map((v) => ({ v, style: 'optional' as const })) });

/** 一个类目往上的三级名称（不够三级的后面空着） */
function levelNames(categories: readonly LibraryCategory[], id: number | null): [string, string, string] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const names: string[] = [];
  for (let c = id === null ? undefined : byId.get(id); c; c = c.parentId === null ? undefined : byId.get(c.parentId)) names.unshift(c.name);
  return [names[0] ?? '', names[1] ?? '', names[2] ?? ''];
}

/** 导出：编码规则、类目、商品清单、分档明细四张表（发给同事、导到别的系统用） */
export async function exportLibrary(db: Db): Promise<Buffer> {
  const { categories, products } = await loadLibrary(db);
  const byId = new Map(categories.map((c) => [c.id, c]));
  const counts = new Map<number, number>();
  for (const p of products) if (p.categoryId !== null) counts.set(p.categoryId, (counts.get(p.categoryId) ?? 0) + 1);
  const status = (p: LibraryProduct) => (p.gone ? '档案已删' : p.skuCode === null ? '待建档' : p.active ? '在用' : '停用');

  const rules: WbSheet = {
    name: '编码规则',
    widths: [16, 110],
    rows: [
      { cells: [{ v: '商品库编码规则', style: 'title' }, ''] },
      ...PRODUCT_RULES.flatMap((g) => g.lines.map((line, i) => ({ cells: [i === 0 ? g.title : '', { v: line, style: 'body' as const }] }))),
      { cells: ['', ''] },
      head(['一级类目', '放什么']),
      ...categories
        .filter((c) => c.level === 1)
        .map((c) => ({ cells: [`${c.code} ${c.name}`, { v: c.note || (PRODUCT_ROOTS.find((r) => r.prefix === c.code)?.scope ?? ''), style: 'body' as const }] })),
    ],
  };
  const cats: WbSheet = {
    name: '类目',
    widths: [12, 14, 18, 18, 40, 8, 8, 10],
    freezeRows: 1,
    rows: [
      head(['类目编码', '一级类目', '二级类目', '三级类目', '说明', '内置', '状态', '商品数']),
      ...categories.map((c) => {
        const [l1, l2, l3] = levelNames(categories, c.id);
        return { cells: [c.code, l1, l2, l3, c.note, c.builtin ? '是' : '', c.active ? '在用' : '停用', counts.get(c.id) ?? 0] };
      }),
    ],
  };
  const order = new Map(categories.map((c, i) => [c.id, i]));
  const sorted = [...products].sort(
    (a, b) =>
      (a.categoryId === null ? -1 : (order.get(a.categoryId) ?? 0)) - (b.categoryId === null ? -1 : (order.get(b.categoryId) ?? 0)) || (a.skuCode ?? '').localeCompare(b.skuCode ?? '') || a.id - b.id,
  );
  // 「商品清单」也是导入的表（import.ts）：登记号、三档价格（元）与「导入能改」是给改完导回来用的
  const items = new Map((await loadItems(db, true, true)).map((i) => [String(i.id), i]));
  const tierYuan = (p: LibraryProduct, tier: PriceTier) => {
    const t = p.prices.find((x) => x.tier === tier);
    return t ? t.cents / 100 : '';
  };
  const list: WbSheet = {
    name: PRODUCT_SHEET,
    widths: [8, 12, 12, 14, 16, 16, 28, 30, 26, 9, 9, 9, 8, 12, 12, 16, 24, 30],
    freezeRows: 1,
    active: true,
    rows: [
      head([...PRODUCT_SHEET_COLUMNS]),
      ...sorted.map((p) => {
        const [l1, l2, l3] = levelNames(categories, p.categoryId);
        const item = p.sourceKind === 'service_item' ? items.get(p.sourceKey) : undefined;
        return {
          cells: [
            p.id,
            p.skuCode ?? '',
            p.categoryId === null ? '' : (byId.get(p.categoryId)?.code ?? ''),
            l1,
            l2,
            l3,
            p.name,
            p.spec,
            p.priceText,
            tierYuan(p, 'standard'),
            tierYuan(p, 'professional'),
            tierYuan(p, 'premium'),
            status(p),
            PRODUCT_SOURCE_LABELS[p.sourceKind] ?? p.sourceKind,
            p.codeOrigin === 'price' ? '价目表' : p.codeOrigin === 'library' ? '商品库' : '',
            p.formerCodes.join('、'),
            p.note,
            PRODUCT_EDITABLE_TEXT[editableOf(p, item, p.gone)],
          ],
        };
      }),
    ],
  };
  const tiers: WbSheet = {
    name: '分档明细',
    widths: [14, 12, 28, 8, 12, 8],
    freezeRows: 1,
    rows: [
      head(['分档编码', 'SKU 编码', '名称', '档', '价格（元）', '状态']),
      ...sorted
        .filter((p) => p.skuCode !== null && p.prices.length > 0)
        .flatMap((p) =>
          p.prices.map((t) => ({
            cells: [p.prices.length > 1 && t.tier in TIER_SUFFIX ? tierSkuCode(p.skuCode!, t.tier as keyof typeof TIER_SUFFIX) : p.skuCode!, p.skuCode!, p.name, t.label, t.cents / 100, status(p)],
          })),
        ),
    ],
  };
  return buildWorkbook([rules, cats, list, tiers]);
}
