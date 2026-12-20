// 价目表录入（店主 2026-11-22《汤崎宝安全品类价目表录入系统需求说明》，docs/PRICE_CATALOG.md，PC1 起）。
// 第一批：数据模型与导入——六张表导入成「草稿」价目表数据集（替换原来的草稿），逐行校验带工作表、行号、字段与原因，
// 条数对照（门店 0、娱乐 8、房间 12、按摩 67；零点菜品 3c 起不在价目表里管）。单条新增、改价、停用、改价留痕、切换生效与回滚在 edit.ts（第三批），
// 读数据集在 read.ts，开单取新价在第四批。
// 权限沿用「管理充值套餐与消费项目」（catalog.manage，需求说明：不改权限模型）。
// 加锁：导入草稿只碰这家门店的草稿那一行——先按门店锁住数据集（FOR UPDATE 门店的草稿行，没有就靠「一家门店一份草稿」的唯一索引兜底），
//   再删旧草稿的条目、写新条目。草稿不参与开单，不涉及别的模块的锁。

import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { MAX_ITEM_ROOM_GROUP_NAME, MAX_ITEM_ROOM_GROUPS } from '@shared/item-room-groups';
import {
  PRICE_IMPORT_MODES,
  PRICE_SHEET_NAMES,
  PRICE_SHEETS,
  priceCounts,
  priceNameKey,
  splitAppend,
  type PriceCatalogEntry,
  type PriceCatalogSet,
  type PriceImportPreview,
} from '@shared/price-catalog';
import { guard, guardAny } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../../lib/context';
import { attachment } from '../../lib/csv';
import { conflict, unprocessable } from '../../lib/errors';
import { assertNotFenced, lockOpKey } from '../../lib/fences';
import { erpOpAbandoned } from '../erp-ops';
import { currentStoreId } from '../../lib/store-context';
import { parse } from '../../lib/validate';
import { buildWorkbook } from '../../lib/xlsx';
import { readXlsx, XlsxReadError } from '../../lib/xlsx-read';
import { exportPriceCatalog, priceCategoryChecks } from './checks';
import { assignItemCodes, backfillPriceItemCodes } from './item-codes';
import { registerPriceCatalogEditRoutes } from './edit';
import { lockStoreCatalog, registerPriceLinkRoutes } from './links';
import { parsePriceCatalog, PriceFileError } from './parse';
import { priceSheet, priceSheets } from './sheet-io';
import { activePriceCatalog, entriesOf, priceCatalogOverview, priceCatalogSet, rowOf } from './read';
import { backfillStoreLinkedCodes, storeLinkedRows } from './store-linked';
import { alignPriceItemCategories } from './materialize';
import { buildImportRoomSyncPreview, diffTouchedMatrixGroups, syncGroupAssignToMassageTypes, syncItemRoomsToMassageTypes, syncMatrixToMassageItems, updateDraftRoomSyncPlan } from './room-sync';
import type { Db, Tx } from '../../db';
import { usageItemIds } from './audit';
// 商品库（modules/product-library）读门票、餐段连同它们的门店编码用 storeLinkedRows
export { activePriceCatalog, alignPriceItemCategories, backfillPriceItemCodes, backfillStoreLinkedCodes, storeLinkedRows };
// 按摩项目分类（modules/item-room-groups，XF7）认价目表里的项目、停用不在价目表里的：读条目、门店锁、「开单即占用」在用的项目；双向同步支持房型
export { diffTouchedMatrixGroups, entriesOf, lockStoreCatalog, syncGroupAssignToMassageTypes, syncItemRoomsToMassageTypes, syncMatrixToMassageItems, usageItemIds };

const FileFields = z.object({
  fileName: z.string().trim().min(1, '缺少文件名').max(120, '文件名太长'),
  xlsxBase64: z.string().min(1, '请选择 Excel 文件').max(6_000_000, '文件太大'),
  /** 只导这一张表（各模块单独的模板：门店 / 娱乐 / 房间 / 按摩及助浴）；不写是整份 */
  sheet: z.enum(PRICE_SHEETS, '工作表不对').optional(),
  /** 以新表为准（覆盖，默认，与原来一样）或只追加原来没有的（店主 2026-12-11） */
  mode: z.enum(PRICE_IMPORT_MODES, '导入方式不对').default('replace'),
});
const ImportInput = FileFields.extend({
  /** 用户看过的那次预览的摘要：与这次读出来的不一样（换了文件）就不导 */
  previewDigest: z.string().regex(/^[0-9a-f]{64}$/, '请先预览，核对后再导入'),
  title: z.string().trim().max(60, '名称最多 60 个字').optional(),
  /** 操作编号：结果不确定（断网、超时）原样重提时返回第一次的结果，不再替换草稿 */
  opKey: z.uuid('缺少操作编号'),
  /** 预览阶段人工确认的「按摩项目分类」分配（entryKey → 分类名）；不带则生效时按自动建议归类 */
  roomGroupAssignments: z
    .record(z.string().min(1).max(200), z.string('请填写项目分类名称').trim().min(1, '请填写项目分类名称').max(MAX_ITEM_ROOM_GROUP_NAME, `项目分类名称最多 ${MAX_ITEM_ROOM_GROUP_NAME} 个字`))
    .optional(),
  /** 有存疑分类时是否已由操作人确认（页面显式传 true；明确传 false 且存在存疑时拒绝） */
  roomSyncConfirmed: z.boolean().optional(),
});

// ───────────────────────── 读文件 ─────────────────────────

function previewOf(f: z.infer<typeof FileFields>): PriceImportPreview & { digest: string } {
  const buf = Buffer.from(f.xlsxBase64, 'base64');
  if (!/\.xlsx$/i.test(f.fileName)) throw unprocessable('IMPORT_FILE_INVALID', '只能导入 Excel（.xlsx）；老版本的 .xls 请另存为 .xlsx');
  let book;
  let parsed;
  try {
    book = readXlsx(buf);
    parsed = parsePriceCatalog(book, { only: f.sheet, fileName: f.fileName });
  } catch (error) {
    if (error instanceof XlsxReadError || error instanceof PriceFileError) throw unprocessable('IMPORT_FILE_INVALID', error.message);
    throw error;
  }
  // 只导一张表：条数对照只列这一张（别的表照旧，不算差了几项）
  const all = priceCounts(parsed.entries);
  const counts = f.sheet ? all.counts.filter((c) => c.sheet === f.sheet) : all.counts;
  const total = f.sheet ? { expected: counts[0]!.expected, actual: counts[0]!.actual } : all.total;
  const sha256 = createHash('sha256').update(buf).digest('hex');
  const errorCount = parsed.issues.filter((i) => i.level === 'error').length;
  const preview: PriceImportPreview = {
    fileName: f.fileName,
    sha256,
    entries: parsed.entries,
    issues: parsed.issues,
    errorCount,
    warningCount: parsed.issues.length - errorCount,
    counts,
    total,
    notes: parsed.notes,
    ...(f.sheet ? { sheet: f.sheet } : {}),
  };
  // 导入方式也算进摘要：预览时选的「只追加」，导入时换成「以新表为准」的拒绝（要重新预览、看清楚再导）
  const digest = createHash('sha256')
    .update(JSON.stringify({ sheet: f.sheet ?? null, mode: f.mode, entries: parsed.entries, notes: parsed.notes }))
    .digest('hex');
  return { ...preview, digest };
}

// ───────────────────────── 导入成草稿 ─────────────────────────

/** 只导一张表、只追加时对着的那一份：现在的草稿，没有草稿就是生效中的 */
async function baseSet(db: Db | Tx, draft?: { id: number; title: string; notes: Record<string, string> | null }) {
  return (
    draft ??
    (
      await db<{ id: number; title: string; notes: Record<string, string> | null }[]>`
      SELECT id, title, notes FROM price_catalog_sets WHERE store_id = ${currentStoreId()} AND status = 'active'`
    )[0]
  );
}

export async function previewPriceCatalog(deps: Deps, raw: unknown): Promise<PriceImportPreview & { digest: string }> {
  const f = parse(FileFields, raw);
  const p = previewOf(f);
  if (f.mode !== 'append') {
    const roomSync = await buildImportRoomSyncPreview(deps.sql, p.entries);
    return roomSync ? { ...p, roomSync } : p;
  }
  const [draft] = await deps.sql<{ id: number; title: string; notes: Record<string, string> | null }[]>`
    SELECT id, title, notes FROM price_catalog_sets WHERE store_id = ${currentStoreId()} AND status = 'draft'`;
  const base = await baseSet(deps.sql, draft);
  const baseEntries = base ? await entriesOf(deps.sql, Number(base.id)) : [];
  const { added, existing } = splitAppend(baseEntries, p.entries);
  const roomSync = await buildImportRoomSyncPreview(deps.sql, added);
  return { ...p, append: { base: base?.title ?? null, added: added.length, existing: existing.map((e) => e.name) }, ...(roomSync ? { roomSync } : {}) };
}

export async function importPriceCatalog(deps: Deps, raw: unknown, ctx: OpContext): Promise<PriceCatalogSet> {
  const f = parse(ImportInput, raw);
  const p = previewOf(f);
  if (p.digest !== f.previewDigest) throw unprocessable('IMPORT_STALE', '这份文件与预览时的不一样，请重新预览、核对后再导入');
  if (p.errorCount > 0) throw unprocessable('IMPORT_INVALID', `有 ${p.errorCount} 处问题，整份没有导入；请按预览里写的工作表、行号改好再导`);
  if (f.roomSyncConfirmed === false || f.roomGroupAssignments) {
    let checkEntries = p.entries;
    if (f.mode === 'append') {
      const [draft] = await deps.sql<{ id: number; title: string; notes: Record<string, string> | null }[]>`
        SELECT id, title, notes FROM price_catalog_sets WHERE store_id = ${currentStoreId()} AND status = 'draft'`;
      const base = await baseSet(deps.sql, draft);
      const baseEntries = base ? await entriesOf(deps.sql, Number(base.id)) : [];
      checkEntries = splitAppend(baseEntries, p.entries).added;
    }
    const previewSync = await buildImportRoomSyncPreview(deps.sql, checkEntries);
    if (f.roomSyncConfirmed === false && (previewSync?.ambiguousCount ?? 0) > 0) {
      throw unprocessable('ROOM_GROUP_UNCONFIRMED', `还有 ${previewSync!.ambiguousCount} 项存疑的按摩项目分类未确认，请在预览核对确认后再导入`);
    }
    if (f.roomGroupAssignments && previewSync) {
      const merged = new Set([
        ...previewSync.existingGroups,
        ...Object.values(f.roomGroupAssignments)
          .map((v) => v.trim())
          .filter(Boolean),
      ]);
      if (merged.size > MAX_ITEM_ROOM_GROUPS) {
        throw unprocessable('ITEM_GROUP_LIMIT', `按摩项目分类总数不能超过 ${MAX_ITEM_ROOM_GROUPS} 个，请合并部分分类后再导入`);
      }
    }
  }
  const imported = await deps.sql.begin(async (tx) => {
    // 同一个操作编号排队；已经做过的返回第一次的那份草稿（草稿后来被替换或放弃的拒绝，不再替换别人新导的）
    await lockOpKey(tx, f.opKey);
    const [done] = await tx<{ setId: number | null; fileSha256: string; storeId: number }[]>`
      SELECT set_id, file_sha256, store_id FROM price_catalog_import_ops WHERE op_key = ${f.opKey}`;
    if (done) {
      if (Number(done.storeId) !== currentStoreId() || done.fileSha256 !== p.sha256) throw conflict('IMPORT_OP_REUSED', '这个操作编号已经用过了，请刷新页面后重新导入');
      if (done.setId === null) throw conflict('IMPORT_DONE', '这次导入之前已经成功了，但那份草稿后来被替换或放弃；刷新页面看现在的草稿');
      return { setId: Number(done.setId), replayed: true, replacedDraftId: null as number | null, activeMassageKeys: [] as string[], view: await priceCatalogSet(tx, Number(done.setId)) };
    }
    // 页面上「确认作废」过的编号：原请求晚到也不导
    await assertNotFenced(tx, f.opKey, 'price_import', erpOpAbandoned);
    // 一家门店一份草稿：门店级咨询锁（与切换、回滚、放弃同一把）→ 原来的草稿行，删掉它与它的条目，再写新的
    await lockStoreCatalog(tx);
    const [old] = await tx<{ id: number; title: string; notes: Record<string, string> | null; replaceRooms: boolean }[]>`
      SELECT id, title, notes, replace_rooms FROM price_catalog_sets WHERE store_id = ${currentStoreId()} AND status = 'draft' FOR UPDATE`;
    // 只导一张表：别的表照现在的草稿（没有草稿就照生效中的那份）原样带过来，只换这一张。
    // 只追加（店主 2026-12-11）：那一份的项目全都带过来、不动，新表里只加原来没有的（排在同一张表的后面）
    const append = f.mode === 'append';
    let kept: PriceCatalogEntry[] = [];
    let keptNotes: Record<string, string> = {};
    let baseTitle = '';
    if (f.sheet || append) {
      const base = await baseSet(tx, old);
      if (base) {
        // 以前导进来的零点菜品读的时候就略过了（3c），不带进新草稿
        const all = await entriesOf(tx, Number(base.id));
        kept = append ? all : all.filter((e) => e.sheet !== f.sheet);
        keptNotes = base.notes ?? {};
        baseTitle = base.title;
      }
    }
    let incoming = p.entries;
    let existing: PriceCatalogEntry[] = [];
    if (append) {
      const split = splitAppend(kept, p.entries);
      existing = split.existing;
      if (split.added.length === 0) throw unprocessable('IMPORT_NOTHING', `新表里的 ${p.entries.length} 项原来都有，没有要追加的（要按新表改价，选「以新表为准」）`);
      const last = new Map<string, number>();
      for (const e of kept) last.set(e.sheet, Math.max(last.get(e.sheet) ?? 0, e.sortOrder));
      incoming = split.added.map((e) => {
        const n = (last.get(e.sheet) ?? 0) + 1;
        last.set(e.sheet, n);
        return { ...e, sortOrder: n };
      });
    }
    if (old) await tx`DELETE FROM price_catalog_sets WHERE id = ${old.id}`;
    // 以新表为准导进了「房间价格」已退休（2026-12-19 整合到「CRM 设置 → 房间 → 价格表」）：新起草的不再标记 replaceRooms
    const replaceRooms = old?.replaceRooms ?? false;
    const stem = baseTitle.replace(/（(导入|追加)[^）]*）$/, '') || '价目表';
    const title = (
      f.title || (append ? `${stem}（追加${f.sheet ? PRICE_SHEET_NAMES[f.sheet] : ''}）` : f.sheet ? `${stem}（导入${PRICE_SHEET_NAMES[f.sheet]}）` : `价目表 ${f.fileName.replace(/\.xlsx$/i, '')}`)
    ).slice(0, 60);
    const [set] = await tx<{ id: number }[]>`
      INSERT INTO price_catalog_sets (status, title, file_name, file_sha256, notes, created_by, replace_rooms)
      VALUES ('draft', ${title}, ${f.fileName}, ${p.sha256}, ${tx.json(append ? { ...p.notes, ...keptNotes } : { ...keptNotes, ...p.notes })}, ${ctx.actor.id}, ${replaceRooms})
      RETURNING id`;
    const setId = Number(set!.id);
    await tx`INSERT INTO price_catalog_import_ops (op_key, set_id, file_sha256, staff_id) VALUES (${f.opKey}, ${setId}, ${p.sha256}, ${ctx.actor.id})`;
    // 项目编码（2026-12-09 需求 11）：带过来的照旧；新导进来的按名称键拿回原来的编码，没有的取新号
    const coded = await assignItemCodes(tx, [...kept, ...incoming], { storeId: currentStoreId(), staffId: ctx.actor.id, source: 'import' });
    const rows = coded.entries;
    for (let i = 0; i < rows.length; i += 100) {
      await tx`INSERT INTO price_catalog_entries ${tx(rows.slice(i, i + 100).map((e) => rowOf(setId, e)) as never[])}`;
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'price_catalog',
      targetType: 'price_catalog_set',
      targetId: String(setId),
      detail: {
        action: 'import',
        label: append
          ? `追加${f.sheet ? PRICE_SHEET_NAMES[f.sheet] : ''}到草稿「${title}」（新加 ${incoming.length} 项，原来有的 ${existing.length} 项不动）`
          : f.sheet
            ? `导入${PRICE_SHEET_NAMES[f.sheet]}到草稿「${title}」（${p.total.actual} 项，别的表照原样）`
            : `导入草稿「${title}」（${p.total.actual} 项）`,
        mode: f.mode,
        ...(append ? { added: incoming.map((e) => e.name), existing: existing.map((e) => e.name) } : {}),
        fileName: f.fileName,
        sha256: p.sha256,
        total: p.total.actual,
        ...(f.sheet ? { sheet: f.sheet } : {}),
        replacedDraft: old ? Number(old.id) : null,
        newItemCodes: coded.created.length,
        ...(replaceRooms ? { replaceRooms: true } : {}),
      },
      ip: ctx.ip,
    });
    return {
      setId,
      replayed: false,
      replacedDraftId: old ? Number(old.id) : null,
      activeMassageKeys: rows.filter((e) => e.sheet === 'massage' && e.active).map((e) => priceNameKey(e)),
      // 回给页面的这份在事务里读好：提交以后另一次导入（门店级的锁排在后面）可能马上把它换掉，再读就没有了（两次同时导入只回一个 201）
      view: await priceCatalogSet(tx, setId),
    };
  });
  if (!imported.replayed) {
    const carryExisting = f.mode === 'append' || Boolean(f.sheet && f.sheet !== 'massage');
    await updateDraftRoomSyncPlan(deps.sql, {
      setId: imported.setId,
      replacedDraftId: imported.replacedDraftId,
      carryExisting,
      validEntryKeys: imported.activeMassageKeys,
      assignments: f.roomGroupAssignments,
      staffId: ctx.actor.id,
    });
  }
  return imported.view;
}

// ───────────────────────── 导入模板 ─────────────────────────

/** 与《价目表 1119》同结构的几张表（表头照原表；数据行留空、没有项目编码一列，TZ1；零点菜品 3c 起不在里面） */
export function priceCatalogTemplate(storeName = ''): Buffer {
  return buildWorkbook(priceSheets([], storeName, {}, [], true));
}

export function registerPriceCatalogRoutes(app: FastifyInstance, deps: Deps) {
  const manage = guard('catalog.manage');
  const bodyLimit = 8_500_000;
  const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  app.get('/api/admin/price-catalog', { preHandler: manage }, async () => priceCatalogOverview(deps.sql));
  app.get('/api/admin/price-catalog/sets/:id', { preHandler: manage }, async (req) => priceCatalogSet(deps.sql, parse(z.object({ id: z.coerce.number().int().positive() }), req.params).id));
  const SheetQuery = z.object({ sheet: z.enum(PRICE_SHEETS, '工作表不对').optional() });
  const storeName = async () => (await deps.sql<{ name: string }[]>`SELECT name FROM stores WHERE id = ${currentStoreId()}`)[0]?.name ?? '';
  app.get('/api/admin/price-catalog/template', { preHandler: manage }, async (req, reply) => {
    // 各模块单独的模板（?sheet=room……）：照门店从总表拆出来的那张表的格式，数据留空
    const { sheet } = parse(SheetQuery, req.query ?? {});
    if (sheet) {
      attachment(reply, `${PRICE_SHEET_NAMES[sheet]}.xlsx`, XLSX);
      return reply.send(buildWorkbook([{ ...priceSheet(sheet, [], await storeName(), [], true), active: true }]));
    }
    attachment(reply, '价目表导入模板.xlsx', XLSX);
    return reply.send(priceCatalogTemplate(await storeName()));
  });
  // 按导入模板的格式导出（?sheet= 只导这一张）：页面改过的也在里面，导出的文件原样再导入不丢、不重复
  app.get('/api/admin/price-catalog/sets/:id/export-sheets', { preHandler: manage }, async (req, reply) => {
    const id = parse(z.object({ id: z.coerce.number().int().positive() }), req.params).id;
    const { sheet } = parse(SheetQuery, req.query ?? {});
    const set = await priceCatalogSet(deps.sql, id);
    const name = await storeName();
    // 门店价格里带上门票、夜间票与餐价（PL4：照门票页、餐段现在的；再导入时这几行跳过、逐行提示）
    const linked = !sheet || sheet === 'store' ? await storeLinkedRows(deps.sql) : [];
    const entries = set.entries;
    attachment(reply, sheet ? `${PRICE_SHEET_NAMES[sheet]}.xlsx` : `${set.title}（导入格式）.xlsx`, XLSX);
    return reply.send(buildWorkbook(sheet ? [{ ...priceSheet(sheet, entries, name, linked), active: true }] : priceSheets(entries, name, set.notes, linked)));
  });
  // 门店价格里只看的门票、夜间票与餐价（店主 2026-12-11，PL1：在门票页、餐段改；带门店的项目编码）
  app.get('/api/admin/price-catalog/store-linked', { preHandler: manage }, async () => storeLinkedRows(deps.sql));
  app.post('/api/admin/price-catalog/import/preview', { preHandler: manage, bodyLimit }, async (req) => previewPriceCatalog(deps, req.body));
  app.post('/api/admin/price-catalog/import', { preHandler: manage, bodyLimit }, async (req, reply) => {
    const set = await importPriceCatalog(deps, req.body, ctxOf(req));
    reply.code(201);
    return set;
  });
  // 重做第四批：分类核对、导出一份价目表
  app.get('/api/admin/price-catalog/category-checks', { preHandler: manage }, async () => priceCategoryChecks(deps.sql));
  app.get('/api/admin/price-catalog/sets/:id/export', { preHandler: manage }, async (req, reply) => {
    const id = parse(z.object({ id: z.coerce.number().int().positive() }), req.params).id;
    const set = await priceCatalogSet(deps.sql, id);
    attachment(reply, `${set.title}.xlsx`, XLSX);
    return reply.send(await exportPriceCatalog(deps.sql, id));
  });
  // 第四批：生效中的价目表（在用的条目），收银台「价目试算」与开单页取价用；前台能看账单的、管价目的都能读
  app.get('/api/price-catalog/active', { preHandler: guardAny('frontdesk.read', 'catalog.manage') }, async () => activePriceCatalog(deps.sql));
  registerPriceCatalogEditRoutes(app, deps);
  registerPriceLinkRoutes(app, deps);
}
