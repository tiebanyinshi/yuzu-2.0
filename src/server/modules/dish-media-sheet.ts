// 电子菜单第 E1 批「菜品图文」批量上传（店主 2026-12-14 确认，docs/EMENU_MENUS.md 第 5 节，MU4、MU15、MU27、MU28）：
//   · 图文表（导出的那张，第一列 SKU 编码）与照片（文件名写 SKU 编码或中文菜名，加「-大图」是详情大图）可以一起传，也可以只传一样；
//   · 只对现有的 SKU：编码、菜名对不上的整行不收、照片不收，列出来；绝不新建 SKU（MU4）；同名的两道菜按菜名对不上，要用编码（MU15）；
//   · 格子空着的不动原来的；先看变更清单（预览，只读），确认才生效。
// 照片先一张一张传进电子菜单的图片表（/api/dining/dishes/images，按内容去重、只追加），这里只带图片编号与原文件名。
//
// 加锁（docs/LOCKING.md「菜品管理」，与改一道菜的图文同一个顺序）：操作编号的咨询锁（dish_ops，类型 media_bulk）→「菜品维护」咨询锁
// → 要改的这几道菜按 id 升序（FOR NO KEY UPDATE）→ 锁里用同一份代码重算，和预览的摘要对不上回 IMPORT_CHANGED → 改这几行、一条审计。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DINING_OUTLET_LABELS } from '@shared/dining';
import { DISH_MEDIA_LIMITS as L, DISH_OUTLET_PERMISSIONS } from '@shared/dishes';
import {
  DISH_MEDIA_MAX_PHOTOS,
  DISH_MEDIA_SHEET_COLUMNS,
  DISH_MEDIA_SHEET_FIELDS,
  DISH_MEDIA_SHEET_MAX_ROWS,
  DISH_MEDIA_TEXT_LABELS,
  dishEnglishGaps,
  longNameIssues,
  parsePhotoName,
  splitAttrs,
  type DishMediaChange,
  type DishMediaReject,
  type DishMediaSheetPlan,
  type DishMediaSheetResult,
  type DishMediaText,
} from '@shared/dish-media-sheet';
import { can } from '@shared/permissions';
import type { Db, Tx } from '../db';
import { guardAny } from '../auth/guard';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { conflict, unprocessable } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { auditOp } from '../lib/op-audit';
import { prepareImport, readImportFile } from '../spreadsheets/run';
import type { Sheet } from '../lib/sheet-read';
import { parse } from '../lib/validate';
import { DISH_MEDIA_PERMISSION } from './dish-media';
import { isDishState, lockItems, readItems, runDishOp, slotOfState } from './dishes';
import { skuCodesOf } from './product-sku-codes';

const FileFields = z.object({
  fileName: z.string().trim().max(200).default(''),
  csv: z.string().max(2_800_000, '图文表太大，请分几次传').optional(),
  xlsxBase64: z.string().max(2_800_000, '图文表太大，请分几次传').optional(),
  photos: z
    .array(z.object({ fileName: z.string().trim().min(1).max(200), imageId: z.number().int().positive() }))
    .max(DISH_MEDIA_MAX_PHOTOS, `一次最多传 ${DISH_MEDIA_MAX_PHOTOS} 张照片，请分几次传`)
    .default([]),
});
const checks = <T extends z.infer<typeof FileFields>>(s: z.ZodType<T>) =>
  s
    .refine((f) => !(f.csv !== undefined && f.xlsxBase64 !== undefined), '一次只传一份图文表')
    .refine((f) => f.csv !== undefined || f.xlsxBase64 !== undefined || f.photos.length > 0, '请选图文表或照片');
const PreviewInput = checks(FileFields);
const ApplyInput = checks(
  FileFields.extend({
    clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
    planHash: z.string().regex(/^[0-9a-f]{64}$/, '请先看变更清单再确认'),
  }),
);
type FileInput = z.infer<typeof FileFields>;

type MediaNow = DishMediaText & { imageId: number | null; detailImageId: number | null };
type Target = MediaNow & { id: number; name: string };

const TEXT_LIMITS: Record<keyof DishMediaText, number> = {
  menuName: L.menuName,
  nameEn: L.nameEn,
  tagline: L.tagline,
  taglineEn: L.taglineEn,
  intro: L.intro,
  introEn: L.introEn,
  attrs: L.attr,
  attrsEn: L.attrEn,
  unitEn: L.unitEn,
};

/** 没删掉的菜（挂了出品档口、不要技师的价目项目）此刻的图文 */
async function loadTargets(db: Db | Tx): Promise<Target[]> {
  const rows = await db<
    {
      id: number;
      name: string;
      menuName: string;
      nameEn: string;
      tagline: string;
      taglineEn: string;
      intro: string;
      introEn: string;
      attrs: string[];
      attrsEn: string[];
      unitEn: string;
      imageId: number | null;
      detailImageId: number | null;
    }[]
  >`
    SELECT id, name, dish_menu_name AS menu_name, dish_name_en AS name_en, dish_tagline AS tagline, dish_tagline_en AS tagline_en,
           dish_intro AS intro, dish_intro_en AS intro_en, dish_attrs AS attrs, dish_attrs_en AS attrs_en, dish_unit_en AS unit_en,
           dish_image_id AS image_id, dish_detail_image_id AS detail_image_id
    FROM service_items WHERE station_id IS NOT NULL AND NOT technician_required AND dish_deleted_at IS NULL ORDER BY id`;
  return rows.map((r) => ({
    ...r,
    id: Number(r.id),
    imageId: r.imageId === null ? null : Number(r.imageId),
    detailImageId: r.detailImageId === null ? null : Number(r.detailImageId),
  }));
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * 把图文表与照片对到现有的菜上，算出每道改什么（预览与生效同一份代码；生效时在锁里再算一遍）。
 * actor：按这个人的权限核对每道菜（这一处的菜品维护，或「维护电子菜单」），没权限的那一行不收
 */
const readMediaSheet = async (f: FileInput) => (f.csv === undefined && f.xlsxBase64 === undefined ? null : readImportFile(f, { required: [['SKU 编码', 'SKU编码']], anySheet: true }));

async function planDishMediaSheet(db: Db | Tx, f: FileInput, actor: Actor, sheet: Sheet | null): Promise<DishMediaSheetPlan & { after: Map<number, MediaNow> }> {
  const targets = await loadTargets(db);
  const byId = new Map(targets.map((t) => [t.id, t]));
  const codes = await skuCodesOf(db, 'service_item');
  const codeOf = new Map<number, string>();
  const byCode = new Map<string, number>();
  for (const [key, code] of codes) {
    const id = Number(key);
    if (!byId.has(id)) continue;
    codeOf.set(id, code);
    byCode.set(code.trim().toUpperCase(), id);
  }
  const byName = new Map<string, number[]>();
  for (const t of targets) byName.set(t.name.trim(), [...(byName.get(t.name.trim()) ?? []), t.id]);

  const rejects: DishMediaReject[] = [];
  /** 按编码或菜名找：找不到、同名的返回原因 */
  const resolve = (key: string): number | string => {
    const k = key.trim();
    const hit = byCode.get(k.toUpperCase());
    if (hit !== undefined) return hit;
    const named = byName.get(k) ?? [];
    if (named.length === 1) return named[0]!;
    if (named.length > 1) return `有 ${named.length} 道菜都叫「${k}」，请改用 SKU 编码`;
    return `对不上现有的菜（编码、菜名都没有「${k}」）：不新建 SKU，请先在菜品管理里建好`;
  };

  const after = new Map<number, MediaNow>();
  const touched = (id: number) => {
    if (!after.has(id)) {
      const { id: _id, name: _name, ...now } = byId.get(id)!;
      after.set(id, { ...now, attrs: [...now.attrs], attrsEn: [...now.attrsEn] });
    }
    return after.get(id)!;
  };
  /** 先把每行要写的收齐，整行没问题才写进 after（整行不收） */
  const sheetRows: { id: number; row: number; patch: Partial<DishMediaText> }[] = [];

  if (sheet) {
    const colOf = (name: string) => sheet.header.findIndex((h) => h.replace(/\s+/g, '') === name.replace(/\s+/g, ''));
    const codeCol = colOf('SKU 编码');
    const nameCol = colOf('菜名');
    if (codeCol < 0 && nameCol < 0) throw unprocessable('IMPORT_COLUMNS', `表头要有「SKU 编码」或「菜名」：请用「导出图文表」导出的表（${DISH_MEDIA_SHEET_COLUMNS.join('、')}）`);
    const fieldCols = Object.entries(DISH_MEDIA_SHEET_FIELDS)
      .map(([label, field]) => ({ label, field: field as keyof DishMediaText, col: colOf(label) }))
      .filter((c) => c.col >= 0);
    if (fieldCols.length === 0) throw unprocessable('IMPORT_COLUMNS', `表里没有要改的列：${Object.keys(DISH_MEDIA_SHEET_FIELDS).join('、')}`);
    if (sheet.rows.length > DISH_MEDIA_SHEET_MAX_ROWS) throw unprocessable('IMPORT_TOO_MANY', `一次最多 ${DISH_MEDIA_SHEET_MAX_ROWS} 行，这份有 ${sheet.rows.length} 行，请分几次传`);
    const seen = new Map<number, number>();
    for (const r of sheet.rows) {
      const cell = (c: number) => (c < 0 ? '' : (r.cells[c] ?? '').trim());
      const code = cell(codeCol);
      const name = cell(nameCol);
      const key = code || name;
      if (!key) {
        if (fieldCols.some((c) => cell(c.col))) rejects.push({ row: r.row, fileName: null, key: '', message: '没写 SKU 编码，也没写菜名' });
        continue;
      }
      let id: number;
      if (code) {
        const hit = byCode.get(code.toUpperCase());
        if (hit === undefined) {
          rejects.push({ row: r.row, fileName: null, key, message: `编码「${code}」对不上现有的菜：不新建 SKU，请先在菜品管理里建好` });
          continue;
        }
        const dish = byId.get(hit)!;
        if (name && name !== dish.name.trim() && name !== dish.menuName.trim()) {
          rejects.push({ row: r.row, fileName: null, key, message: `编码「${code}」是「${dish.name}」，和表里的菜名「${name}」对不上` });
          continue;
        }
        id = hit;
      } else {
        const hit = resolve(name);
        if (typeof hit === 'string') {
          rejects.push({ row: r.row, fileName: null, key, message: hit });
          continue;
        }
        id = hit;
      }
      if (seen.has(id)) {
        rejects.push({ row: r.row, fileName: null, key, message: `「${byId.get(id)!.name}」在第 ${seen.get(id)} 行已经有了` });
        continue;
      }
      seen.set(id, r.row);
      const patch: Partial<DishMediaText> = {};
      const problems: string[] = [];
      for (const c of fieldCols) {
        const v = cell(c.col);
        if (!v) continue; // 空着的不动原来的
        const limit = TEXT_LIMITS[c.field];
        if (c.field === 'attrs' || c.field === 'attrsEn') {
          const list = splitAttrs(v);
          if (list.length > L.attrs) problems.push(`${c.label}最多 ${L.attrs} 个`);
          else if (list.some((a) => a.length > limit)) problems.push(`${c.label}每个最多 ${limit} 个字`);
          else patch[c.field] = list;
        } else if (v.length > limit) problems.push(`${c.label}最多 ${limit} 个字`);
        else patch[c.field] = v;
      }
      if (problems.length) {
        rejects.push({ row: r.row, fileName: null, key, message: problems.join('；') });
        continue;
      }
      sheetRows.push({ id, row: r.row, patch });
    }
  }

  // 照片：图片编号要在电子菜单的图片表里（页面先传进去的）
  const photoIds = [...new Set(f.photos.map((p) => p.imageId))];
  const existing = new Set(photoIds.length ? (await db<{ id: number }[]>`SELECT id FROM emenu_images WHERE id IN ${db(photoIds)}`).map((r) => Number(r.id)) : []);
  const photoRows: { id: number; fileName: string; slot: 'image' | 'detail'; imageId: number }[] = [];
  const photoSeen = new Map<string, string>();
  for (const p of f.photos) {
    const parsed = parsePhotoName(p.fileName);
    if (!parsed) {
      rejects.push({ row: null, fileName: p.fileName, key: p.fileName, message: '不是照片（只收 jpg、png、webp）' });
      continue;
    }
    const hit = resolve(parsed.key);
    if (typeof hit === 'string') {
      rejects.push({ row: null, fileName: p.fileName, key: parsed.key, message: hit });
      continue;
    }
    if (!existing.has(p.imageId)) {
      rejects.push({ row: null, fileName: p.fileName, key: parsed.key, message: '照片没传上去，请重新选' });
      continue;
    }
    const slotKey = `${hit}:${parsed.slot}`;
    if (photoSeen.has(slotKey)) {
      rejects.push({ row: null, fileName: p.fileName, key: parsed.key, message: `和「${photoSeen.get(slotKey)}」是同一道菜的${parsed.slot === 'detail' ? '详情大图' : '主图'}，只用前一张` });
      continue;
    }
    photoSeen.set(slotKey, p.fileName);
    photoRows.push({ id: hit, fileName: p.fileName, slot: parsed.slot, imageId: p.imageId });
  }

  // 权限：这道菜所在出品口的菜品维护，或「维护电子菜单」（设计师）；都没有的那一行、那张照片不收
  const ids = [...new Set([...sheetRows.map((r) => r.id), ...photoRows.map((p) => p.id)])];
  const states = await readItems(db, ids);
  const allowed = (id: number) => {
    const st = states.get(id);
    if (!st || !isDishState(st)) return false;
    return can(actor, DISH_OUTLET_PERMISSIONS[slotOfState(st).outlet]) || can(actor, DISH_MEDIA_PERMISSION);
  };
  const deny = (id: number) => {
    const st = states.get(id);
    const outlet = st && isDishState(st) ? DINING_OUTLET_LABELS[slotOfState(st).outlet] : '这一处';
    return `没有${outlet}的菜品维护权限，也没有「维护电子菜单」的权限`;
  };
  for (const r of sheetRows) {
    if (!allowed(r.id)) {
      rejects.push({ row: r.row, fileName: null, key: byId.get(r.id)!.name, message: deny(r.id) });
      continue;
    }
    Object.assign(touched(r.id), r.patch);
  }
  for (const p of photoRows) {
    if (!allowed(p.id)) {
      rejects.push({ row: null, fileName: p.fileName, key: byId.get(p.id)!.name, message: deny(p.id) });
      continue;
    }
    touched(p.id)[p.slot === 'detail' ? 'detailImageId' : 'imageId'] = p.imageId;
  }

  const changes: DishMediaChange[] = [];
  let unchanged = 0;
  for (const [id, next] of [...after].sort((a, b) => a[0] - b[0])) {
    const was = byId.get(id)!;
    const fields = (Object.keys(DISH_MEDIA_TEXT_LABELS) as (keyof DishMediaText)[]).filter((k) => !same(was[k], next[k])).map((k) => DISH_MEDIA_TEXT_LABELS[k]);
    if (was.imageId !== next.imageId) fields.push('主图');
    if (was.detailImageId !== next.detailImageId) fields.push('详情大图');
    if (fields.length === 0) {
      unchanged += 1;
      after.delete(id);
      continue;
    }
    changes.push({
      itemId: id,
      code: codeOf.get(id) ?? '',
      name: was.name,
      fields,
      englishGaps: dishEnglishGaps(next),
      longName: longNameIssues({ name: was.name, menuName: next.menuName, nameEn: next.nameEn }),
    });
  }
  rejects.sort((a, b) => (a.row ?? Infinity) - (b.row ?? Infinity));
  // 摘要：每道改之前、改之后的样子（预览以后别人改过这几道菜，生效时对不上）与不收的那几行
  const planHash = hashRequest({
    changes: changes.map((c) => ({ id: c.itemId, before: byId.get(c.itemId), after: after.get(c.itemId) })),
    rejects: rejects.map((r) => [r.row, r.fileName, r.message]),
  });
  return { changes, rejects, unchanged, planHash, after };
}

export async function previewDishMediaSheet(deps: Deps, raw: unknown, ctx: OpContext): Promise<DishMediaSheetPlan> {
  const f = parse(PreviewInput, raw);
  const { after: _after, ...plan } = await planDishMediaSheet(deps.sql, f, ctx.actor, await readMediaSheet(f));
  return plan;
}

export async function applyDishMediaSheet(deps: Deps, raw: unknown, ctx: OpContext): Promise<DishMediaSheetResult> {
  const { clientKey, planHash, ...f } = parse(ApplyInput, raw);
  const requestHash = hashRequest({ ...f, planHash });
  const prepared = await prepareImport(readMediaSheet(f));
  const run = await runDishOp(deps, { key: clientKey, opType: 'media_bulk', requestHash, staffId: ctx.actor.id }, async (tx) => {
    // 先不加锁算一遍知道要锁哪几道，按 id 升序锁住，再在锁里用同一份代码重算、和预览的摘要比
    const sheet = prepared();
    const first = await planDishMediaSheet(tx, f, ctx.actor, sheet);
    await lockItems(
      tx,
      first.changes.map((c) => c.itemId),
    );
    const plan = await planDishMediaSheet(tx, f, ctx.actor, sheet);
    if (plan.planHash !== planHash) throw conflict('IMPORT_CHANGED', '看完变更清单以后，这几道菜的图文被别人改过：请重新看一遍变更清单再确认');
    if (plan.changes.length === 0) throw unprocessable('IMPORT_NOTHING', '没有要改的：表里、照片里的内容和现在一样');
    for (const c of plan.changes) {
      const m = plan.after.get(c.itemId)!;
      await tx`
        UPDATE service_items SET dish_menu_name = ${m.menuName}, dish_name_en = ${m.nameEn}, dish_unit_en = ${m.unitEn},
               dish_tagline = ${m.tagline}, dish_tagline_en = ${m.taglineEn}, dish_intro = ${m.intro}, dish_intro_en = ${m.introEn},
               dish_attrs = ${m.attrs}, dish_attrs_en = ${m.attrsEn}, dish_image_id = ${m.imageId}, dish_detail_image_id = ${m.detailImageId},
               updated_at = clock_timestamp()
        WHERE id = ${c.itemId}`;
    }
    const list = plan.changes
      .slice(0, 30)
      .map((c) => `「${c.name}」${c.fields.join('、')}`)
      .join('；');
    await auditOp(tx, ctx, {
      action: 'dish_saved',
      targetType: 'item',
      targetId: plan.changes[0]!.itemId,
      detail: {
        summary: `批量上传图文${f.fileName ? `（${f.fileName}）` : ''}${f.photos.length ? `、照片 ${f.photos.length} 张` : ''}：改了 ${plan.changes.length} 道——${list}${plan.changes.length > 30 ? '……' : ''}${plan.rejects.length ? `；${plan.rejects.length} 处对不上没收` : ''}`,
        itemIds: plan.changes.map((c) => c.itemId),
        rejects: plan.rejects.length,
      },
    });
    return { itemId: null, result: { changed: plan.changes.length, rejected: plan.rejects.length } };
  });
  return { changed: Number(run.result.changed), rejected: Number(run.result.rejected), replayed: run.replayed };
}

/** 导出图文表要的 SKU 编码（菜品表里没带）：菜 id → 编码 */
async function dishSkuCodes(db: Db): Promise<Record<string, string>> {
  return Object.fromEntries(await skuCodesOf(db, 'service_item'));
}

export function registerDishMediaSheetRoutes(app: FastifyInstance, deps: Deps) {
  // 与改一道菜的图文同一道门：任一处菜品维护，或「维护电子菜单」；具体到哪道菜在算的时候核对
  const media = guardAny(...Object.values(DISH_OUTLET_PERMISSIONS), DISH_MEDIA_PERMISSION);
  app.get('/api/dining/dishes/sku-codes', { preHandler: media }, async () => ({ codes: await dishSkuCodes(deps.sql) }));
  app.post('/api/dining/dishes/media-sheet/preview', { preHandler: media, bodyLimit: 4_000_000 }, async (req) => previewDishMediaSheet(deps, req.body, ctxOf(req)));
  app.post('/api/dining/dishes/media-sheet/apply', { preHandler: media, bodyLimit: 4_000_000 }, async (req) => applyDishMediaSheet(deps, req.body, ctxOf(req)));
}
