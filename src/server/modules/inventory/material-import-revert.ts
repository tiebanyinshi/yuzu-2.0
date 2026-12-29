// 「SKU 物料信息导入」的全部覆盖能退回（店主 2026-12-27「这里的全部覆盖太危险了，能不能加一个退回上一个版本或回撤的功能」，
// docs/ERP_V11.md 第 4.8 节，ES85–ES91，迁移 1162）。
//   · 每次全部覆盖（追加以外的方式都算）在同一个事务里留一份底：真有变化的物料改之前、改之后的资料，和停用了哪几样（takeSnapshot，material-import.ts 调）；
//   · 退回 = 停用的重新启用、改过的改回原样、那次新建的停用（档案不删）、一并提交的报价退回草稿；先看一遍再退；
//   · 只退那次导入动过、之后没人再动过的：一项一项和「改之后」比，后来又改过的不动；新建的已经用上了（出入库、单据、配方……）不停用；
//   · 只能退最近一次没退过的全部覆盖，退完再退前一次；一次导入只能退一次，退回也留记录、写审计。
// 锁：操作编号的咨询锁（与「确认作废」串行）→ 物料导入的咨询锁（与导入串行）→ 那次建的报价（id 升序）→ 那次动过的物料（id 升序）→ 锁里重新算一遍。

import { usageMaterials } from './usage-materials';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ISSUED_CODE_RE } from '@shared/material-categories';
import type { MaterialImportKept, MaterialImportResult, MaterialImportRevertPreview } from '@shared/inventory';
import { isUniqueViolation, type Db, type Tx } from '../../db';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import { toColumns } from '../../lib/columns';
import type { Actor, Deps } from '../../lib/context';
import { conflict, notFound } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { claimOp, saveErpOp } from '../../lib/op-keys';
import { replyOnce } from '../../lib/replies';
import { withTx } from '../../lib/tx';
import { idParam, parse } from '../../lib/validate';

/** 导入会改到的资料，留底、改回都是这几列 */
interface Snap {
  id: number;
  code: string;
  name: string;
  formerCodes: string[];
  category: string;
  categoryId: number | null;
  manageMode: string | null;
  brand: string;
  specification: string;
  inventoryUnit: string;
  decimals: number;
  purchaseUnit: string;
  purchaseFactorMilli: number;
  issueUnit: string;
  issueFactorMilli: number;
  refPriceCents: number | null;
  lowStockMilli: number | null;
  defaultSupplierId: number | null;
  expiryTracked: boolean;
  shelfLifeDays: number | null;
  location: string;
  barcode: string | null;
  note: string;
  /** 商品图（erp_images 编号），第一张是封面 */
  imageIds: number[];
  active: boolean;
}
type Field = Exclude<keyof Snap, 'id' | 'active'>;

/**
 * 一起改、一起退的几项：组里有一项后来又改过，这一组都不动。
 * 单位、换算、参考价、低库存提醒放一组：参考价按采购单位记、提醒按库存单位记，只退一半数就不对了。
 * 编码、分类放一组：换了小类编码跟着换（店主 2026-12-27，DA83），只退一项两边就对不上
 */
const CODE_GROUP: Partial<Record<Field, string>> = { code: '编码', formerCodes: '编码', category: '分类', categoryId: '分类', manageMode: '管法' };
const GROUPS: Partial<Record<Field, string>>[] = [
  CODE_GROUP,
  { name: '名称' },
  { specification: '规格' },
  { brand: '品牌' },
  {
    inventoryUnit: '库存单位',
    decimals: '小数位',
    purchaseUnit: '采购单位',
    purchaseFactorMilli: '采购换算',
    issueUnit: '领用单位',
    issueFactorMilli: '领用换算',
    refPriceCents: '参考价',
    lowStockMilli: '低库存提醒',
  },
  { defaultSupplierId: '供应商' },
  { expiryTracked: '保质期', shelfLifeDays: '保质期' },
  { location: '库位' },
  { barcode: '条形码' },
  { note: '备注' },
  { imageIds: '商品图' },
];

const readSnaps = (db: Db, ids: readonly number[]) => db<Snap[]>`
  SELECT id, code, name, former_codes, category, category_id, manage_mode, brand, specification, inventory_unit, decimals, purchase_unit, purchase_factor_milli,
         issue_unit, issue_factor_milli, ref_price_cents, low_stock_milli, default_supplier_id, expiry_tracked, shelf_life_days, location, barcode, note, active,
         coalesce((SELECT jsonb_agg(i.image_id ORDER BY i.sort_no) FROM material_images i WHERE i.material_id = materials.id), '[]') AS image_ids
  FROM materials WHERE id = ANY(${[...ids]}::bigint[]) ORDER BY id`;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** 归了小类的，文字分类跟着小类走（小类后来改了名不算有人改过这样物料）；旧编码只看现在的编码动没动（换走又换回来的不算改过） */
const sameField = (k: Field, a: Snap, b: Snap) => (k === 'category' && a.categoryId !== null && a.categoryId === b.categoryId) || (k === 'formerCodes' && a.code === b.code) || same(a[k], b[k]);
/**
 * 编码退回去以后的旧编码：和导入以前一样。那次是换了小类才换码的，系统编给它的八位号另外留着：
 * 用过的号不能再给别的物品，以后再换到那个小类也拿回它（DA84）
 */
const formerAfter = (b: Snap, a: Snap, m: Snap) =>
  a.categoryId === b.categoryId ? b.formerCodes : [...b.formerCodes, ...[...m.formerCodes, m.code].filter((c) => ISSUED_CODE_RE.test(c) && c !== b.code && !b.formerCodes.includes(c))];

/**
 * 留底：改之前调一次，拿到的函数在改完、写了导入记录以后再调（都在导入那个事务里，物料已经锁住）。
 * ids 给导入时读到的全部物料：改前改后各读一遍、只留真变了的，不管导入改的是哪几项都漏不掉；停用的只记编号
 */
export async function takeSnapshot(tx: Tx, ids: readonly number[], deactivatedIds: readonly number[]) {
  const off = new Set(deactivatedIds.map(Number));
  const watched = ids.map(Number).filter((id) => !off.has(id));
  const before = await readSnaps(tx, watched);
  return async (importId: number) => {
    const now = new Map((await readSnaps(tx, watched)).map((m) => [Number(m.id), m]));
    const changed = before.map((b) => ({ before: b, after: now.get(Number(b.id))! })).filter((x) => !same(x.before, x.after));
    await tx`
      INSERT INTO material_import_snapshots (import_id, before_rows, after_rows, deactivated_ids)
      VALUES (${importId}, ${tx.json(changed.map((x) => x.before) as never)}, ${tx.json(changed.map((x) => x.after) as never)}, ${[...deactivatedIds]}::bigint[])`;
  };
}

/** 最近一次留了底、还没退过的导入：只有它能退 */
export const latestRevertibleSql = (db: Db) => db`
  (SELECT max(x.import_id) FROM material_import_snapshots x WHERE NOT EXISTS (SELECT 1 FROM material_import_reverts v WHERE v.import_id = x.import_id))`;

interface Target {
  id: number;
  fileName: string;
  createdByName: string;
  createdAt: string;
  quoteSkuIds: number[];
  before: Snap[];
  after: Snap[];
  deactivatedIds: number[];
}

async function loadTarget(db: Db, importId: number): Promise<Target> {
  const [head] = await db<{ kind: string; fileName: string; createdByName: string; createdAt: string; revertedAt: string | null; latest: boolean; quoteSkuIds: number[] | null }[]>`
    SELECT i.kind, i.file_name, s.display_name AS created_by_name, i.created_at, v.created_at AS reverted_at, i.id = ${latestRevertibleSql(db)} AS latest,
           i.result -> 'quoteSkuIds' AS quote_sku_ids
    FROM erp_imports i JOIN staff s ON s.id = i.created_by LEFT JOIN material_import_reverts v ON v.import_id = i.id
    WHERE i.id = ${importId} AND i.kind IN ('materials', 'materials_replace')`;
  if (!head) throw notFound('导入记录不存在');
  if (head.kind !== 'materials_replace') throw conflict('REVERT_NOT_REPLACE', '「追加」的导入不能退回');
  if (head.revertedAt) throw conflict('REVERT_DONE', '这次导入已经退回过了，请刷新后再看');
  const [snap] = await db<{ beforeRows: Snap[]; afterRows: Snap[]; deactivatedIds: number[] }[]>`
    SELECT before_rows, after_rows, deactivated_ids FROM material_import_snapshots WHERE import_id = ${importId}`;
  if (!snap) throw conflict('REVERT_NO_SNAPSHOT', '这次导入时系统还没有退回功能，没留下原来的资料，退不了');
  if (!head.latest) throw conflict('REVERT_NOT_LATEST', '后面还有一次导入没退：先退后面那次，再退这一次');
  return {
    id: importId,
    fileName: head.fileName,
    createdByName: head.createdByName,
    createdAt: head.createdAt,
    quoteSkuIds: (head.quoteSkuIds ?? []).map(Number),
    before: snap.beforeRows,
    after: snap.afterRows,
    deactivatedIds: snap.deactivatedIds.map(Number),
  };
}

/**
 * 已经用上了的：有出入库，或开了单据、写进配方……。fresh 是那次新建的，用过就算；
 * back 是那次由停用变成在用的，只算导入以后才有的（以前的单据不算）
 */
async function usedSince(db: Db, t: Target, fresh: readonly number[], back: readonly number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!fresh.length && !back.length) return out;
  // t.since 为空的（那次新建的）用过就算；有时刻的只算那以后的
  const rows = await db<{ materialId: number; why: string }[]>`
    WITH t AS (
      SELECT unnest(${[...fresh]}::bigint[]) AS id, NULL::timestamptz AS since
      UNION ALL SELECT unnest(${[...back]}::bigint[]), ${t.createdAt}::timestamptz
    ), seen AS (
      SELECT l.material_id, 1 AS k, '已经有出入库' AS why, l.created_at AS at FROM stock_moves l
      UNION ALL SELECT l.material_id, 2, '已经开了库存单据', d.created_at FROM inv_doc_lines l JOIN inv_docs d ON d.id = l.doc_id
      UNION ALL SELECT l.material_id, 3, '已经开了采购单', d.created_at FROM purchase_order_lines l JOIN purchase_orders d ON d.id = l.po_id
      UNION ALL SELECT l.material_id, 4, '已经有人申购', d.created_at FROM purchase_request_lines l JOIN purchase_requests d ON d.id = l.request_id
      UNION ALL SELECT l.substitute_material_id, 5, '已经用来替代申购的东西', l.decided_at FROM request_line_stock l
      UNION ALL SELECT l.material_id, 6, '已经在询价', d.created_at FROM sourcing_lines l JOIN sourcing_events d ON d.id = l.event_id
      UNION ALL SELECT l.material_id, 7, '已经写进合同', d.created_at FROM contract_lines l JOIN contract_revisions r ON r.id = l.revision_id JOIN contracts d ON d.id = r.contract_id
      UNION ALL SELECT l.material_id, 8, '已经写进配方', d.created_at FROM item_recipe_lines l JOIN item_recipes d ON d.id = l.recipe_id
      UNION ALL SELECT l.material_id, 9, '已经写进成本卡', d.created_at FROM cost_card_lines l JOIN cost_cards d ON d.id = l.card_id
      UNION ALL SELECT l.material_id, 10, '已经登记部门入库', d.created_at FROM dept_inbound_lines l JOIN dept_inbounds d ON d.id = l.inbound_id
      UNION ALL SELECT l.material_id, 11, '已经登记报销', d.created_at FROM expense_claim_lines l JOIN expense_claims d ON d.id = l.claim_id
      UNION ALL SELECT l.material_id, 12, '已经在盘点', l.counted_at FROM stock_count_entries l
      UNION ALL SELECT l.material_id, 13, '已经建了资产卡片', l.created_at FROM asset_cards l
      UNION ALL SELECT l.material_id, 14, '已经登记赠品', l.created_at FROM gift_receipts l
      UNION ALL SELECT l.gift_material_id, 15, '已经用在赠品券上', l.created_at FROM coupon_templates l
      UNION ALL SELECT l.material_id, 16, '已经设了部门最低数量', l.updated_at FROM dept_minimums l
      UNION ALL SELECT l.material_id, 17, '报价已经上架到采购商城', l.created_at FROM mall_skus l WHERE l.status = 'approved'
    )
    SELECT DISTINCT ON (t.id) t.id AS material_id, seen.why FROM t JOIN seen ON seen.material_id = t.id AND (t.since IS NULL OR seen.at >= t.since)
    ORDER BY t.id, seen.k`;
  for (const r of rows) out.set(Number(r.materialId), r.why);
  return out;
}

interface RevertPlan {
  view: Omit<MaterialImportRevertPreview, 'digest'>;
  digest: string;
  enableIds: number[];
  deactivateIds: number[];
  /** 改回以后的整行（没退的几项照现在的） */
  restore: Snap[];
  /** 其中商品图也要改回的 */
  imageIds: number[];
  draftQuoteIds: number[];
}

const createdIds = async (db: Db, importId: number) => (await db<{ id: number }[]>`SELECT id FROM materials WHERE import_id = ${importId} ORDER BY id`).map((r) => Number(r.id));

/** 算这次退回要动什么（先看一遍与退回用同一份；退回时在事务里、锁住以后再算一次） */
async function planRevert(db: Db, t: Target): Promise<RevertPlan> {
  const fresh = await createdIds(db, t.id);
  const touched = [...new Set([...t.before.map((s) => Number(s.id)), ...t.deactivatedIds, ...fresh])];
  const now = new Map((await readSnaps(db, touched)).map((m) => [Number(m.id), m]));
  const facts = new Map(
    (
      await db<{ id: number; hasMoves: boolean; usedInRecipe: boolean; merged: boolean; weighed: boolean }[]>`
        SELECT m.id, (m.last_move_id IS NOT NULL OR EXISTS (SELECT 1 FROM stock_moves s WHERE s.material_id = m.id)) AS has_moves, u.material_id IS NOT NULL AS used_in_recipe, m.merged_into_id IS NOT NULL AS merged, m.weighed
        FROM materials m LEFT JOIN (${usageMaterials(db)}) u ON u.material_id = m.id WHERE m.id = ANY(${touched}::bigint[])`
    ).map((r) => [Number(r.id), r]),
  );
  const kept: MaterialImportKept[] = [];
  const keep = (m: Snap, reason: string) => kept.push({ code: m.code, name: m.name, reason });
  const enable: Snap[] = [];
  const deactivate: Snap[] = [];
  const enableOrKeep = (m: Snap) => (facts.get(Number(m.id))!.merged ? void keep(m, '已经并到别的物品，不能再启用') : void enable.push(m));

  // 那次停用的：重新启用（后来已经启用的不用动）
  for (const id of t.deactivatedIds) {
    const m = now.get(id);
    if (m && !m.active) enableOrKeep(m);
  }

  const wasOff = t.before.filter((b, i) => !b.active && t.after[i]!.active).map((b) => Number(b.id));
  const used = await usedSince(db, t, fresh, wasOff);
  const deactivateOrKeep = (m: Snap) => {
    const why = used.get(Number(m.id));
    if (why) keep(m, `${why}，不停用`);
    else deactivate.push(m);
  };

  // 改过的：一组一组和改完的样子比，后来没人动过的改回去
  const restore: { now: Snap; next: Snap; fields: Set<string> }[] = [];
  for (const [i, b] of t.before.entries()) {
    const a = t.after[i]!;
    const m = now.get(Number(b.id));
    if (!m) continue;
    const fact = facts.get(Number(b.id))!;
    if (fact.merged) {
      keep(m, '已经并到别的物品，不改回');
      continue;
    }
    const next: Snap = { ...m };
    const fields = new Set<string>();
    for (const group of GROUPS) {
      const keys = Object.keys(group) as Field[];
      let back = keys.filter((k) => !sameField(k, b, a));
      if (!back.length) continue;
      const later = keys.filter((k) => !sameField(k, a, m));
      if (later.length) {
        // 已经改回原来那样的（手工改回去了）不用说
        if (back.some((k) => !sameField(k, b, m))) keep(m, `导入以后又改过${labels(group, later)}，${labels(group, back)}不改回`);
        continue;
      }
      // 有了出入库的不能改库存单位、不能减少小数位（同手工改物料，master.ts）；称重的至少一位小数
      const lockReason = fact.hasMoves ? '已经有出入库' : fact.usedInRecipe ? '有在用配方或待扣用料' : null;
      if (back.includes('inventoryUnit') && lockReason) {
        keep(m, `${lockReason}，库存单位改不回「${b.inventoryUnit}」，${labels(group, back)}都不改回`);
        continue;
      }
      if (back.includes('decimals') && b.decimals < m.decimals && (lockReason || (fact.weighed && b.decimals < 1))) {
        keep(m, lockReason ? `${lockReason}，小数位不能减少，不改回` : '现在按称重收发，小数位不能减少，不改回');
        back = back.filter((k) => k !== 'decimals');
      }
      for (const k of back) {
        Object.assign(next, { [k]: k === 'formerCodes' ? formerAfter(b, a, m) : b[k] });
        fields.add(group[k]!);
      }
    }
    if (fields.size) restore.push({ now: m, next, fields });
    if (b.active && !a.active && !m.active) enableOrKeep(m);
    if (!b.active && a.active && m.active) deactivateOrKeep(m);
  }

  // 那次新建的：没用上的停用，档案不删
  for (const id of fresh) {
    const m = now.get(id);
    if (m?.active) deactivateOrKeep(m);
  }

  await dropTaken(db, restore, keep);
  const back = restore.filter((r) => r.fields.size);
  const quotes = t.quoteSkuIds.length ? await db<{ id: number; status: string }[]>`SELECT id, status FROM mall_skus WHERE id = ANY(${t.quoteSkuIds}::bigint[]) ORDER BY id` : [];
  const draftQuoteIds = quotes.filter((q) => q.status === 'pending').map((q) => Number(q.id));
  const brief = (m: Snap) => ({ code: m.code, name: m.name });
  const view = {
    importId: t.id,
    fileName: t.fileName,
    createdByName: t.createdByName,
    createdAt: t.createdAt,
    enable: enable.map(brief),
    restore: back.map((r) => ({
      ...brief(r.now),
      toCode: r.next.code === r.now.code ? null : r.next.code,
      toName: r.next.name === r.now.name ? null : r.next.name,
      fields: [...r.fields],
    })),
    deactivate: deactivate.map(brief),
    quotesToDraft: draftQuoteIds.length,
    quotesKept: quotes.filter((q) => q.status === 'approved' || q.status === 'disabled').length,
    kept,
  };
  const ids = (rows: Snap[]) => rows.map((m) => Number(m.id));
  const enableIds = ids(enable);
  const deactivateIds = ids(deactivate);
  const next = back.map((r) => r.next);
  return {
    view,
    digest: hashRequest({ enableIds, deactivateIds, next, draftQuoteIds, kept }),
    enableIds,
    deactivateIds,
    restore: next,
    imageIds: ids(back.filter((r) => r.fields.has('商品图')).map((r) => r.now)),
    draftQuoteIds,
  };
}

const labels = (group: Partial<Record<Field, string>>, keys: Field[]) => [...new Set(keys.map((k) => group[k]!))].join('、');

/** 原来的编码、条形码后来给了别的物品：这一项不改回，别的照退 */
async function dropTaken(db: Db, restore: { now: Snap; next: Snap; fields: Set<string> }[], keep: (m: Snap, reason: string) => unknown) {
  const codes = restore.filter((r) => r.next.code !== r.now.code).map((r) => r.next.code);
  const barcodes = restore.flatMap((r) => (r.next.barcode !== null && r.next.barcode !== r.now.barcode ? [r.next.barcode] : []));
  if (!codes.length && !barcodes.length) return;
  const owners = await db<{ id: number; code: string; formerCodes: string[]; barcode: string | null; name: string }[]>`
    SELECT id, code, former_codes, barcode, name FROM materials
    WHERE code = ANY(${codes}::text[]) OR former_codes && ${codes}::text[] OR barcode = ANY(${barcodes}::text[])`;
  for (const r of restore) {
    const others = owners.filter((o) => Number(o.id) !== Number(r.now.id));
    if (r.next.code !== r.now.code) {
      const o = others.find((x) => x.code === r.next.code || x.formerCodes.includes(r.next.code));
      if (o) {
        // 编码退不回去的，分类也不退：编码和分类要对得上
        const what = Object.values(CODE_GROUP).filter((x, i, all) => r.fields.has(x) && all.indexOf(x) === i);
        keep(r.now, `原来的编码 ${r.next.code} 已经给了「${o.name}」，${what.join('、')}不改回`);
        for (const k of Object.keys(CODE_GROUP) as Field[]) Object.assign(r.next, { [k]: r.now[k] });
        for (const x of what) r.fields.delete(x);
      }
    }
    if (r.next.barcode !== null && r.next.barcode !== r.now.barcode) {
      const o = others.find((x) => x.barcode === r.next.barcode);
      if (o) {
        keep(r.now, `原来的条形码 ${r.next.barcode} 已经给了「${o.name}」，条形码不改回`);
        r.next.barcode = r.now.barcode;
        r.fields.delete('条形码');
      }
    }
  }
}

export async function previewMaterialImportRevert(db: Db, importId: number): Promise<MaterialImportRevertPreview> {
  const p = await planRevert(db, await loadTarget(db, importId));
  return { ...p.view, digest: p.digest };
}

/** 导入记录里留着的退回结果 */
export interface StoredRevert {
  enabled: number;
  restored: number;
  deactivated: number;
  quotesToDraft: number;
  quotesKept: number;
  kept: MaterialImportKept[];
}

const RevertInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  digest: z.string().regex(/^[0-9a-f]{64}$/, '请先看一遍会退什么，再退回'),
});
const CHANGED = '看过以后物品资料又有改动，还没有退回：请重新看一遍会退什么，再确认';

export async function revertMaterialImport(deps: Deps, importId: number, raw: unknown, actor: Actor, ip?: string): Promise<{ id: number; replayed: boolean }> {
  const input = parse(RevertInput, raw);
  const op = { key: input.clientKey, type: 'erp_import', requestHash: hashRequest({ op: 'material_import_revert', importId, digest: input.digest }), staffId: actor.id } as const;
  try {
    return await withTx(deps.sql, async (tx) => {
      const prior = await claimOp(tx, op, { mismatch: '该操作编号已用于另一次操作，请刷新页面后重新退回' });
      if (prior !== null) return { id: prior, replayed: true };
      // 与物料导入串行：退到一半不会有人又导一份，也只有一个人能退成
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('erp_import:materials', 0))`;
      const t = await loadTarget(tx, importId);
      if (t.quoteSkuIds.length) await tx`SELECT id FROM mall_skus WHERE id = ANY(${t.quoteSkuIds}::bigint[]) ORDER BY id FOR UPDATE`;
      const ids = [...t.before.map((s) => Number(s.id)), ...t.deactivatedIds, ...(await createdIds(tx, importId))];
      await tx`SELECT id FROM materials WHERE id = ANY(${ids}::bigint[]) ORDER BY id FOR UPDATE`;
      const p = await planRevert(tx, t);
      if (p.digest !== input.digest) throw conflict('REVERT_CHANGED', CHANGED);
      // 参考价改回去的，价格流水上写明是谁（迁移 882 的触发器读它）
      await tx`SELECT set_config('yuzu.staff_id', ${String(actor.id)}, true)`;
      if (p.enableIds.length) await tx`UPDATE materials SET active = true, updated_at = now() WHERE id = ANY(${p.enableIds}::bigint[])`;
      if (p.deactivateIds.length) await tx`UPDATE materials SET active = false, updated_at = now() WHERE id = ANY(${p.deactivateIds}::bigint[])`;
      await writeBack(tx, p.restore);
      await writeImages(tx, p.restore, p.imageIds);
      if (p.draftQuoteIds.length) {
        await tx`UPDATE mall_skus SET status = 'draft', submitted_by = NULL, submitted_at = NULL, note = '建它的那次导入已退回', version = version + 1, updated_at = now()
                 WHERE id = ANY(${p.draftQuoteIds}::bigint[]) AND status = 'pending'`;
      }
      const result: StoredRevert = {
        enabled: p.enableIds.length,
        restored: p.restore.length,
        deactivated: p.deactivateIds.length,
        quotesToDraft: p.draftQuoteIds.length,
        quotesKept: p.view.quotesKept,
        kept: p.view.kept,
      };
      await tx`INSERT INTO material_import_reverts (import_id, result, created_by) VALUES (${importId}, ${tx.json(result as never)}, ${actor.id})`;
      await saveErpOp(tx, op, importId);
      await writeAudit(tx, {
        staffId: actor.id,
        action: 'erp_import',
        targetType: 'erp_import',
        targetId: importId,
        detail: {
          op: 'revert',
          fileName: t.fileName,
          ...result,
          kept: result.kept.length,
          enabledIds: p.enableIds,
          restoredIds: p.restore.map((m) => Number(m.id)),
          deactivatedIds: p.deactivateIds,
          quoteSkuIds: p.draftQuoteIds,
        },
        ip,
      });
      return { id: importId, replayed: false };
    });
  } catch (error) {
    // 锁里核对过以后，别处刚好把原来的编码、条形码给了新的物品
    if (isUniqueViolation(error, 'materials_code_key') || isUniqueViolation(error, 'materials_barcode_uq')) throw conflict('REVERT_CHANGED', CHANGED);
    throw error;
  }
}

/** 改回原样：归了小类的，文字分类照小类现在的名字写 */
async function writeBack(tx: Tx, rows: Snap[]) {
  if (!rows.length) return;
  const data = rows.map(({ active: _active, imageIds: _imageIds, ...m }) => toColumns(m));
  await tx`
    UPDATE materials m SET code = x.code, name = x.name, former_codes = ARRAY(SELECT jsonb_array_elements_text(x.former_codes)),
           category = coalesce((SELECT c.major_name || '/' || c.name FROM material_categories c WHERE c.id = x.category_id), x.category), category_id = x.category_id,
           manage_mode = x.manage_mode, brand = x.brand, specification = x.specification, inventory_unit = x.inventory_unit, decimals = x.decimals,
           purchase_unit = x.purchase_unit, purchase_factor_milli = x.purchase_factor_milli, issue_unit = x.issue_unit, issue_factor_milli = x.issue_factor_milli,
           ref_price_cents = x.ref_price_cents, low_stock_milli = x.low_stock_milli, default_supplier_id = x.default_supplier_id, expiry_tracked = x.expiry_tracked,
           shelf_life_days = x.shelf_life_days, location = x.location, barcode = x.barcode, note = x.note, updated_at = now()
    FROM jsonb_to_recordset(${tx.json(data as never)}) AS x(id bigint, code text, name text, former_codes jsonb, category text, category_id bigint, manage_mode text, brand text,
         specification text, inventory_unit text, decimals smallint, purchase_unit text, purchase_factor_milli bigint, issue_unit text, issue_factor_milli bigint,
         ref_price_cents bigint, low_stock_milli bigint, default_supplier_id bigint, expiry_tracked boolean, shelf_life_days int, location text, barcode text, note text)
    WHERE m.id = x.id`;
}

/** 商品图整组换回（物料已经锁住；图片本体还在 erp_images，同物料主档里换图） */
async function writeImages(tx: Tx, rows: Snap[], ids: number[]) {
  if (!ids.length) return;
  const pics = rows.filter((m) => ids.includes(Number(m.id))).flatMap((m) => m.imageIds.map((image_id, i) => ({ material_id: Number(m.id), sort_no: i + 1, image_id })));
  await tx`DELETE FROM material_images WHERE material_id = ANY(${ids}::bigint[])`;
  await tx`
    INSERT INTO material_images (material_id, sort_no, image_id)
    SELECT x.material_id, x.sort_no, x.image_id FROM jsonb_to_recordset(${tx.json(pics as never)}) AS x(material_id bigint, sort_no int, image_id bigint)`;
}

export function registerMaterialImportRevertRoutes(app: FastifyInstance, deps: Deps, view: (id: number) => Promise<MaterialImportResult>) {
  const master = guard('inventory.master');
  app.get('/api/inventory/material-imports/:id/revert', { preHandler: master }, async (req) => previewMaterialImportRevert(deps.sql, parse(idParam, req.params).id));
  app.post('/api/inventory/material-imports/:id/revert', { preHandler: master }, async (req, reply) => {
    const r = await revertMaterialImport(deps, parse(idParam, req.params).id, req.body, req.actor, req.ip);
    return replyOnce(reply, { import: await view(r.id), replayed: r.replayed });
  });
}
