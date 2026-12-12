// 价目表录入（店主 2026-11-22《汤崎宝安全品类价目表录入系统需求说明》，docs/PRICE_CATALOG.md，PC1 起）。
// 第一批：数据模型与导入——六张表导入成「草稿」价目表数据集（替换原来的草稿），逐行校验带工作表、行号、字段与原因，
// 条数对照（门店 9、娱乐 8、房间 9、零点 131、按摩 67）。单条新增、改价、停用、改价留痕、切换生效与回滚在 edit.ts（第三批），
// 读数据集在 read.ts，开单取新价在第四批。
// 权限沿用「管理充值套餐与消费项目」（catalog.manage，需求说明：不改权限模型）。
// 加锁：导入草稿只碰这家门店的草稿那一行——先按门店锁住数据集（FOR UPDATE 门店的草稿行，没有就靠「一家门店一份草稿」的唯一索引兜底），
//   再删旧草稿的条目、写新条目。草稿不参与开单，不涉及别的模块的锁。

import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { PRICE_IMPORT_MODES, PRICE_SHEET_NAMES, PRICE_SHEETS, priceCounts, splitAppend, type PriceCatalogEntry, type PriceCatalogSet, type PriceImportPreview } from '@shared/price-catalog';
import { guard, guardAny } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../../lib/context';
import { attachment } from '../../lib/csv';
import { conflict, unprocessable } from '../../lib/errors';
import { assertNotFenced, lockOpKey } from '../../lib/fences';
import { erpOpAbandoned } from '../erp-ops';
import { currentStoreId } from '../../lib/store-context';
import { parse } from '../../lib/validate';
import { buildWorkbook, type WbSheet } from '../../lib/xlsx';
import { readXlsx, XlsxReadError } from '../../lib/xlsx-read';
import { exportPriceCatalog, priceCategoryChecks } from './checks';
import { assignItemCodes, backfillPriceItemCodes } from './item-codes';
import { registerPriceCatalogEditRoutes } from './edit';
import { lockStoreCatalog, registerPriceLinkRoutes } from './links';
import { parsePriceCatalog, PriceFileError } from './parse';
import { priceSheet, priceSheets, ROOM_SHEET_HEAD } from './sheet-io';
import { activePriceCatalog, entriesOf, priceCatalogOverview, priceCatalogSet, rowOf } from './read';
import { backfillStoreLinkedCodes, storeLinkedRows } from './store-linked';
import type { Db, Tx } from '../../db';
import { emenuImage, saveEmenuImage } from '../emenu';
// 电子菜单「按价目表覆盖」（emenu/replace.ts）要的：哪些是能点的菜、餐厅里哪些算酒水饮品、电子菜单菜名的长度
export { DRINK_GROUP, emenuDishName, NOT_ITEMS, sellable } from './materialize';
// 商品库（modules/product-library）读门票、餐段连同它们的门店编码用 storeLinkedRows
export { activePriceCatalog, backfillPriceItemCodes, backfillStoreLinkedCodes, storeLinkedRows };
export { floorHintsOf, roomCodesNoFour, roomLabelsOf } from './parse';
export { priceLinkedItemIds } from './linked';

/** 一份表最多多少张图（品牌部的零点总表 61 张） */
const IMAGES_MAX = 500;
const FileFields = z.object({
  fileName: z.string().trim().min(1, '缺少文件名').max(120, '文件名太长'),
  xlsxBase64: z.string().min(1, '请选择 Excel 文件').max(6_000_000, '文件太大'),
  /** 只导这一张表（各模块单独的模板：门店 / 娱乐 / 房间 / 零点菜品 / 按摩及助浴）；不写是整份六张表 */
  sheet: z.enum(PRICE_SHEETS, '工作表不对').optional(),
  /**
   * 零点菜品的图：表格文件里的路径（xl/media/image13.jpeg）→ 上传后的图片编号。很大的表格在浏览器里先去掉图片本体再上传（xlsxBase64 里只剩表格），
   * 图片逐张压缩上传（POST /api/admin/price-catalog/images），再按这里对回每一格；不写是还没上传（预览照样看，导入时表里有图的行报错）
   */
  images: z
    .record(z.string().min(1).max(200), z.number().int().positive())
    .refine((m) => Object.keys(m).length <= IMAGES_MAX, `图片最多 ${IMAGES_MAX} 张`)
    .optional(),
  /** 以新表为准（覆盖，默认，与原来一样）或只追加原来没有的（店主 2026-12-11） */
  mode: z.enum(PRICE_IMPORT_MODES, '导入方式不对').default('replace'),
});
const ImportInput = FileFields.extend({
  /** 覆盖餐厅原有的菜：这份切换生效时，餐厅里没对上这份零点菜品的菜下架（只在导零点菜品、或整份导入时有意义） */
  replaceDishes: z.boolean().default(false),
  /** 用户看过的那次预览的摘要：与这次读出来的不一样（换了文件）就不导 */
  previewDigest: z.string().regex(/^[0-9a-f]{64}$/, '请先预览，核对后再导入'),
  title: z.string().trim().max(60, '名称最多 60 个字').optional(),
  /** 操作编号：结果不确定（断网、超时）原样重提时返回第一次的结果，不再替换草稿 */
  opKey: z.uuid('缺少操作编号'),
});

// ───────────────────────── 读文件 ─────────────────────────

/**
 * 零点菜品的图对回每一格：表里这一格有图（imageRef）就按「路径 → 图片编号」找上传好的那张；还没上传的，strict（导入、带了图片的预览）时报错——
 * 有图的菜不能悄悄没图导进去，也不会拿别的格子的图顶上（只按这一格自己的路径对，不按先后）
 */
function attachImages(entries: PriceCatalogEntry[], issues: PriceImportPreview['issues'], images: Record<string, number> | undefined, strict: boolean, fileName: string): string[] {
  const refs: string[] = [];
  for (const e of entries) {
    if (!e.imageRef) continue;
    if (!refs.includes(e.imageRef)) refs.push(e.imageRef);
    const id = images?.[e.imageRef];
    e.imageId = id ?? null;
    if (id === undefined && strict) {
      issues.push({
        file: fileName,
        sheet: PRICE_SHEET_NAMES[e.sheet],
        row: e.sourceRow,
        field: '图片',
        message: `「${e.name}」的图片还没有上传（${e.imageRef}），请重新选文件再预览`,
        level: 'error',
      });
    }
  }
  return refs;
}

function previewOf(f: z.infer<typeof FileFields>, opts: { strict?: boolean } = {}): PriceImportPreview & { digest: string } {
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
  const imageRefs = attachImages(parsed.entries, parsed.issues, f.images, opts.strict === true || f.images !== undefined, f.fileName);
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
    ...(imageRefs.length ? { imageRefs } : {}),
  };
  // 导入方式也算进摘要：预览时选的「只追加」，导入时换成「以新表为准」的拒绝（要重新预览、看清楚再导）
  const digest = createHash('sha256')
    .update(JSON.stringify({ sheet: f.sheet ?? null, mode: f.mode, entries: parsed.entries, notes: parsed.notes }))
    .digest('hex');
  return { ...preview, digest };
}

// ───────────────────────── 导入成草稿 ─────────────────────────

/** 带过来的图片编号都要在图片表里（不存在的拒绝，不等到写条目时撞外键） */
async function assertImages(db: Db | Tx, entries: PriceCatalogEntry[]): Promise<void> {
  const ids = [...new Set(entries.map((e) => e.imageId).filter((v): v is number => typeof v === 'number'))];
  if (!ids.length) return;
  const found = new Set((await db<{ id: number }[]>`SELECT id FROM emenu_images WHERE id IN ${db(ids)}`).map((r) => Number(r.id)));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) throw unprocessable('IMAGE_MISSING', `有 ${missing.length} 张图片在系统里找不到（编号 ${missing.slice(0, 5).join('、')}），请重新选文件再预览`);
}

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
  await assertImages(deps.sql, p.entries);
  if (f.mode !== 'append') return p;
  const [draft] = await deps.sql<{ id: number; title: string; notes: Record<string, string> | null }[]>`
    SELECT id, title, notes FROM price_catalog_sets WHERE store_id = ${currentStoreId()} AND status = 'draft'`;
  const base = await baseSet(deps.sql, draft);
  const { added, existing } = splitAppend(base ? await entriesOf(deps.sql, Number(base.id)) : [], p.entries);
  return { ...p, append: { base: base?.title ?? null, added: added.length, existing: existing.map((e) => e.name) } };
}

export async function importPriceCatalog(deps: Deps, raw: unknown, ctx: OpContext): Promise<PriceCatalogSet> {
  const f = parse(ImportInput, raw);
  const p = previewOf(f, { strict: true });
  if (p.digest !== f.previewDigest) throw unprocessable('IMPORT_STALE', '这份文件与预览时的不一样，请重新预览、核对后再导入');
  if (p.errorCount > 0) throw unprocessable('IMPORT_INVALID', `有 ${p.errorCount} 处问题，整份没有导入；请按预览里写的工作表、行号改好再导`);
  if (f.replaceDishes && f.sheet && f.sheet !== 'dish') throw unprocessable('IMPORT_INVALID', '「覆盖餐厅原有的菜」只在导零点菜品时用');
  if (f.replaceDishes && f.mode === 'append') throw unprocessable('IMPORT_INVALID', '只追加时不能勾「覆盖餐厅原有的菜」（那是以新表为准）');
  await assertImages(deps.sql, p.entries);
  const id = await deps.sql.begin(async (tx) => {
    // 同一个操作编号排队；已经做过的返回第一次的那份草稿（草稿后来被替换或放弃的拒绝，不再替换别人新导的）
    await lockOpKey(tx, f.opKey);
    const [done] = await tx<{ setId: number | null; fileSha256: string; storeId: number }[]>`
      SELECT set_id, file_sha256, store_id FROM price_catalog_import_ops WHERE op_key = ${f.opKey}`;
    if (done) {
      if (Number(done.storeId) !== currentStoreId() || done.fileSha256 !== p.sha256) throw conflict('IMPORT_OP_REUSED', '这个操作编号已经用过了，请刷新页面后重新导入');
      if (done.setId === null) throw conflict('IMPORT_DONE', '这次导入之前已经成功了，但那份草稿后来被替换或放弃；刷新页面看现在的草稿');
      return Number(done.setId);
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
    // 以新表为准导进了「房间价格」（整份或只导这一张）：切换生效时表里写到的房型大类里、表里没有的房间停用（迁移 984，店主 2026-12-11）。
    // 「房间价格」照原来的草稿带过来的（接着导别的表、或只追加）：照那份草稿的记法，不因为后导了一张娱乐价格就丢了
    const replaceRooms = (!append && (!f.sheet || f.sheet === 'room')) || (old?.replaceRooms ?? false);
    const stem = baseTitle.replace(/（(导入|追加)[^）]*）$/, '') || '价目表';
    const title = (
      f.title || (append ? `${stem}（追加${f.sheet ? PRICE_SHEET_NAMES[f.sheet] : ''}）` : f.sheet ? `${stem}（导入${PRICE_SHEET_NAMES[f.sheet]}）` : `价目表 ${f.fileName.replace(/\.xlsx$/i, '')}`)
    ).slice(0, 60);
    const [set] = await tx<{ id: number }[]>`
      INSERT INTO price_catalog_sets (status, title, file_name, file_sha256, notes, created_by, replace_dishes, replace_rooms)
      VALUES ('draft', ${title}, ${f.fileName}, ${p.sha256}, ${tx.json(append ? { ...p.notes, ...keptNotes } : { ...keptNotes, ...p.notes })}, ${ctx.actor.id}, ${f.replaceDishes},
              ${replaceRooms}) RETURNING id`;
    const setId = Number(set!.id);
    await tx`INSERT INTO price_catalog_import_ops (op_key, set_id, file_sha256, staff_id) VALUES (${f.opKey}, ${setId}, ${p.sha256}, ${ctx.actor.id})`;
    // 只用来对图的路径不进库。项目编码（2026-12-09 需求 11）：带过来的照旧；新导进来的按名称键拿回原来的编码，没有的取新号
    const coded = await assignItemCodes(tx, [...kept, ...incoming.map(({ imageRef: _ref, ...e }) => e)], { storeId: currentStoreId(), staffId: ctx.actor.id, source: 'import' });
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
        ...(f.replaceDishes ? { replaceDishes: true } : {}),
        ...(replaceRooms ? { replaceRooms: true } : {}),
        images: p.entries.filter((e) => e.imageId).length,
      },
      ip: ctx.ip,
    });
    return setId;
  });
  return priceCatalogSet(deps.sql, id);
}

// ───────────────────────── 导入模板 ─────────────────────────

/** 与《价目表 1119》同结构的六张表（表头照原表；数据行留空） */
export function priceCatalogTemplate(): Buffer {
  const head = (cells: string[]) => ({ height: 22, cells: cells.map((v) => ({ v, style: 'optional' as const })) });
  const title = (v: string, span: number) => ({ height: 28, cells: [{ v, style: 'title' as const }, ...Array.from({ length: span - 1 }, () => null)] });
  const dishHead = ['序号', '菜品分类', '菜品名称', '售价', '单位'];
  const sheets: WbSheet[] = [
    { name: PRICE_SHEET_NAMES.store, widths: [10, 16, 10, 16, 24], rows: [title('门店价格', 5), head(['类型', '项目', '价格', '备注', '时间'])], merges: ['A1:E1'] },
    // 店主 2026-12-11 新模版：多一列「其他备注」写设备号 / 房间号（休闲娱乐的台位按它建）
    { name: PRICE_SHEET_NAMES.entertainment, widths: [14, 8, 12, 16, 48], rows: [title('娱乐价格', 5), head(['类型', '数量', '价格', '备注', '其他备注'])], merges: ['A1:E1'] },
    // 店主 2026-12-11 新版式：与房型台账同一个版式（区域、CRM模块、房间备注）
    { name: PRICE_SHEET_NAMES.room, widths: [12, 8, 22, 18, 10, 10, 40, 30], rows: [head(ROOM_SHEET_HEAD)] },
    {
      name: PRICE_SHEET_NAMES.dish,
      widths: [6, 12, 30, 8, 6],
      rows: ['2楼餐厅零点菜品', '早餐自助零点菜品', '午餐自助零点菜品', '晚餐自助零点菜品'].flatMap((t) => [title(t, 5), head(dishHead), { cells: [] }]),
      merges: [0, 1, 2, 3].map((i) => `A${i * 3 + 1}:E${i * 3 + 1}`),
    },
    {
      name: PRICE_SHEET_NAMES.massage,
      widths: [10, 6, 22, 10, 8, 8, 8, 30, 30, 30],
      rows: [head(['板块分类', '编号', '项目名称', '类型', '时长', '专业价', '资深价', '核心针对人群', '服务操作内容', '项目亮点'])],
    },
    { name: '储值政策', widths: [40], rows: [title('储值政策', 1)] },
  ];
  sheets[0]!.active = true;
  return buildWorkbook(sheets);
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
      return reply.send(buildWorkbook([{ ...priceSheet(sheet, [], await storeName()), active: true }]));
    }
    attachment(reply, '价目表导入模板.xlsx', XLSX);
    return reply.send(priceCatalogTemplate());
  });
  // 按导入模板的格式导出（?sheet= 只导这一张）：页面改过的也在里面，导出的文件原样再导入不丢、不重复
  app.get('/api/admin/price-catalog/sets/:id/export-sheets', { preHandler: manage }, async (req, reply) => {
    const id = parse(z.object({ id: z.coerce.number().int().positive() }), req.params).id;
    const { sheet } = parse(SheetQuery, req.query ?? {});
    const set = await priceCatalogSet(deps.sql, id);
    const name = await storeName();
    // 门店价格里带上门票、夜间票与餐价（PL4：照门票页、餐段现在的；再导入时这几行跳过、逐行提示）
    const linked = !sheet || sheet === 'store' ? await storeLinkedRows(deps.sql) : [];
    attachment(reply, sheet ? `${PRICE_SHEET_NAMES[sheet]}.xlsx` : `${set.title}（导入格式）.xlsx`, XLSX);
    return reply.send(buildWorkbook(sheet ? [{ ...priceSheet(sheet, set.entries, name, linked), active: true }] : priceSheets(set.entries, name, set.notes, linked)));
  });
  // 门店价格里只看的门票、夜间票与餐价（店主 2026-12-11，PL1：在门票页、餐段改；带门店的项目编码）
  app.get('/api/admin/price-catalog/store-linked', { preHandler: manage }, async () => storeLinkedRows(deps.sql));
  app.post('/api/admin/price-catalog/import/preview', { preHandler: manage, bodyLimit }, async (req) => previewPriceCatalog(deps, req.body));
  // 零点菜品的图：页面从表格里取出一张、压缩好再传（与电子菜单、菜品管理同一张图片表，按内容去重）；预览、条目里按编号看
  app.post('/api/admin/price-catalog/images', { preHandler: manage, bodyLimit: 1_600_000 }, async (req, reply) => {
    const img = await saveEmenuImage(deps.sql, deps.config, req.body, req.actor);
    reply.code(201);
    return { id: img.id };
  });
  app.get('/api/admin/price-catalog/images/:id', { preHandler: manage }, async (req, reply) => {
    const img = await emenuImage(deps.sql, deps.config, parse(z.object({ id: z.coerce.number().int().positive() }), req.params).id, req.actor.id);
    reply.header('content-type', img.mime).header('cache-control', 'private, max-age=31536000, immutable');
    return reply.send(img.data);
  });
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
