// SKU 表里带的商品图（店主 2026-12-27「三样都做」：初次导入的表里有图，跟着物料一起进去，docs/ERP_V11.md 第 4.7 节）。
// 图片本体不随表格上传：浏览器先把 xl/media/ 去掉，表格里还留着「哪一格是哪一张」（单元格图的编号与路径）；
// 图在浏览器里压缩、一张张传进 erp_images，写入时带「路径 → 图片编号」的清单，这里按路径对回每一格。
// 规矩：加到已有图的后面，同一张不重复，一样物料最多 6 张；没放图的行不动。只有图放得不对的那几格不带并提醒，资料照导。

import { createHash } from 'node:crypto';
import type { MaterialImportIssue, MaterialImportPicture } from '@shared/inventory';
import { isImageHeader } from '@shared/material-rules';
import { SHOP_MAX_MATERIAL_IMAGES } from '@shared/shop';
import type { Tx } from '../../db';
import { unprocessable } from '../../lib/errors';
import { colName } from '../../lib/xlsx';
import { dispImgId, type XlsxWorkbook } from '../../lib/xlsx-read';

const HOW_TO_EMBED = '请用 WPS「插入 → 图片 → 嵌入单元格」放进「商品图」那几列';

/** 写入时带的清单：文件里的路径 → 传好的图片编号 */
export interface UploadedPicture {
  path: string;
  imageId: number;
}
/** 要加图的一行：materialId 为 null 的是这次新建的，写入时按编码找回 */
export type PicturePlan = MaterialImportPicture & { materialId: number | null };

export interface SheetPictures {
  /** 行号 → 这一行的图（文件里的路径），按列的先后 */
  byRow: Map<number, string[]>;
  issues: MaterialImportIssue[];
}

/** 从认出表头的那张工作表里找图；CSV 没有图 */
export function sheetPictures(book: XlsxWorkbook | null, sheet: { name?: string; headerRow: number; header: string[] }): SheetPictures {
  const out: SheetPictures = { byRow: new Map(), issues: [] };
  const ws = book?.sheets.find((s) => s.name === sheet.name);
  if (!book || !ws) return out;
  const say = (row: number, message: string) => out.issues.push({ row, code: '', message });
  const floating = new Set((ws.floatingImageRows ?? []).filter((r) => r > sheet.headerRow));
  for (const row of [...new Set([...ws.rows.keys(), ...floating])].sort((a, b) => a - b)) {
    if (row <= sheet.headerRow) continue;
    if (floating.has(row)) say(row, `有图片浮在格子上面，没带进来：${HOW_TO_EMBED}`);
    const paths: string[] = [];
    for (const [c, cell] of [...(ws.rows.get(row) ?? [])].sort((a, b) => a[0] - b[0])) {
      const id = dispImgId(cell.formula);
      const header = (sheet.header[c] ?? '').trim();
      if (!id) {
        // Excel 的「放置在单元格中」存成一个出错的格子，图片读不出来
        if (cell.type === 'error' && isImageHeader(header)) say(row, `「${header}」这一格读不出图片，没带进来：${HOW_TO_EMBED}`);
        continue;
      }
      if (!isImageHeader(header)) {
        say(row, `${header ? `「${header}」` : `${colName(c)} `}列里有图片，没带进来：把这一列的表头改成「商品图」再导`);
        continue;
      }
      const path = book.cellImageTargets.get(id);
      if (!path) say(row, `「${header}」这一格的图片在文件里找不到，没带进来：${HOW_TO_EMBED}`);
      else if (!paths.includes(path)) paths.push(path);
    }
    if (paths.length) out.byRow.set(row, paths);
  }
  return out;
}

/** 表格一样、图换过的算另一份文件：查重的摘要带上图片的指纹（浏览器按各张图的校验码算的） */
export const pictureSha = (sheetSha: string, mediaKey: string) => (mediaKey ? createHash('sha256').update(`${sheetSha}\n${mediaKey}`).digest('hex') : sheetSha);

/** 预览里先说一声放不放得下；真放几张写入时在锁里算（同一张图不重复） */
export const crowded = (row: number, code: string, now: number, more: number): MaterialImportIssue[] =>
  now + more > SHOP_MAX_MATERIAL_IMAGES ? [{ row, code, message: `一样物料最多 ${SHOP_MAX_MATERIAL_IMAGES} 张商品图：现有 ${now} 张，表里 ${more} 张，放满为止` }] : [];

/** 清单里的图都要是传好的；在写任何东西以前核对 */
export async function loadUploaded(tx: Tx, uploaded: readonly UploadedPicture[]): Promise<Map<string, number>> {
  if (!uploaded.length) return new Map();
  const ids = [...new Set(uploaded.map((u) => u.imageId))];
  const ok = await tx<{ id: number }[]>`SELECT id FROM erp_images WHERE id = ANY(${ids}::bigint[]) AND scope = 'general'`;
  if (ok.length !== ids.length) throw unprocessable('IMAGE_INVALID', '有的图片没传好，请重新选文件再导');
  return new Map(uploaded.map((u) => [u.path, u.imageId]));
}

/** 加图：要加图的已有物料调用前都锁住了；新建的就在这个事务里。返回加了几张、几样，放不下的、没传上来的写明 */
export async function addPictures(tx: Tx, pictures: readonly PicturePlan[], newIds: ReadonlyMap<string, number>, uploaded: ReadonlyMap<string, number>) {
  const lost: MaterialImportIssue[] = [];
  const at = pictures.flatMap((p) => {
    const id = p.materialId ?? newIds.get(p.code);
    // 物料没建成的，那一行已经写了原因
    return id ? [{ ...p, id }] : [];
  });
  if (!at.length) return { images: 0, materials: 0, lost };
  const have = new Map<number, number[]>();
  for (const r of await tx<{ materialId: number; imageId: number }[]>`
    SELECT material_id, image_id FROM material_images WHERE material_id = ANY(${[...new Set(at.map((p) => p.id))]}::bigint[]) ORDER BY material_id, sort_no`) {
    have.set(Number(r.materialId), [...(have.get(Number(r.materialId)) ?? []), Number(r.imageId)]);
  }
  const add: { material_id: number; sort_no: number; image_id: number }[] = [];
  for (const p of at) {
    const list = have.get(p.id) ?? [];
    have.set(p.id, list);
    const ids = p.paths.flatMap((path) => uploaded.get(path) ?? []);
    if (ids.length < p.paths.length) lost.push({ row: p.row, code: p.code, message: `有 ${p.paths.length - ids.length} 张图没传上来，没加` });
    const fresh = [...new Set(ids)].filter((id) => !list.includes(id));
    const fit = fresh.slice(0, Math.max(0, SHOP_MAX_MATERIAL_IMAGES - list.length));
    if (fit.length < fresh.length) lost.push({ row: p.row, code: p.code, message: `一样物料最多 ${SHOP_MAX_MATERIAL_IMAGES} 张商品图，已经放满，有 ${fresh.length - fit.length} 张没加` });
    for (const image_id of fit) {
      list.push(image_id);
      add.push({ material_id: p.id, sort_no: list.length, image_id });
    }
  }
  if (add.length) {
    await tx`
      INSERT INTO material_images (material_id, sort_no, image_id)
      SELECT x.material_id, x.sort_no, x.image_id FROM jsonb_to_recordset(${tx.json(add as never)}) AS x(material_id bigint, sort_no int, image_id bigint)`;
  }
  return { images: add.length, materials: new Set(add.map((a) => a.material_id)).size, lost };
}
