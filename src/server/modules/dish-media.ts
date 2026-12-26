// 菜品理顺第 2 批：平板上的图文跟着菜品走（店主 2026-12-13 LS3、LS10，docs/DISH_UNIFY.md 第 4 节，迁移 929）。
//   · 菜名、英文、单位、图片、介绍、卖点、口味标签、详情大图只存在菜品上；平板的一张卡读它第一个规格的那道菜（emenu/core.ts dishViews）。
//   · 在菜品管理里改：有这道菜所在出品口的菜品维护权限的，图文都能改；只有「维护电子菜单」（emenu.manage）的人「只改图文」（LS3）——
//     图片、详情大图、英文、介绍、卖点、口味标签能改，平板菜名、单位（跟价格一起看）改不了；服务端逐项核对，绕过页面改别的也拒绝。
//   · 升级时以电子菜单为准改了哪几道（settings 的 dish_media_moved）在菜品管理顶上列清单（LS10）。
// 加锁（docs/LOCKING.md「菜品管理」）：操作编号的咨询锁（dish_ops，类型 media）→「菜品维护」咨询锁 → 这道菜（FOR NO KEY UPDATE）→ 核对 → 改这一行、审计。
//   与编辑菜品同一个顺序；不锁电子菜单的表（平板读的时候直接读菜品）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DINING_OUTLET_LABELS } from '@shared/dining';
import { DISH_MEDIA_LIMITS as L, DISH_OUTLET_PERMISSIONS, DISH_PERMISSIONS, type DishMediaMoved, type DishSaveResult } from '@shared/dishes';
import { can, type Permission } from '@shared/permissions';
import type { Db } from '../db';
import { guardAny } from '../auth/guard';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { forbidden, notFound, unprocessable, conflict } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { auditOp } from '../lib/op-audit';
import { parse } from '../lib/validate';
import { getDish, isDishState, lockItems, runDishOp, slotOfState } from './dishes';
import { settingRow } from '../lib/store-settings';

/** 「只改图文」的权限（LS3：有电子菜单权限、没有这一处菜品权限的人） */
export const DISH_MEDIA_PERMISSION: Permission = 'emenu.manage';

const text = (max: number, what: string) => z.string().trim().max(max, `${what}最多 ${max} 个字`).default('');
const lines = (max: number, what: string) =>
  z
    .array(z.string().trim().min(1, `${what}不能有空行`).max(max, `${what}每行最多 ${max} 个字`))
    .max(L.attrs, `${what}最多 ${L.attrs} 行`)
    .default([]);
const imageRef = z.number().int().positive().nullable().default(null);

const MediaInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  rev: z.string('缺少版本，请刷新后重试').regex(/^[0-9]{1,20}$/, '版本不对，请刷新后重试'),
  menuName: text(L.menuName, '平板上的菜名'),
  nameEn: text(L.nameEn, '英文名'),
  unit: text(L.unit, '单位'),
  unitEn: text(L.unitEn, '单位的英文'),
  tagline: text(L.tagline, '菜名后的小字'),
  taglineEn: text(L.taglineEn, '小字的英文'),
  intro: text(L.intro, '介绍'),
  introEn: text(L.introEn, '英文介绍'),
  attrs: lines(L.attr, '口味标签'),
  attrsEn: lines(L.attrEn, '口味标签的英文'),
  imageId: imageRef,
  detailImageId: imageRef,
});
type Media = Omit<z.output<typeof MediaInput>, 'clientKey' | 'rev'>;

interface MediaRow {
  menuName: string;
  nameEn: string;
  unit: string;
  unitEn: string;
  tagline: string;
  taglineEn: string;
  intro: string;
  introEn: string;
  attrs: string[];
  attrsEn: string[];
  imageId: number | null;
  detailImageId: number | null;
}

const LABELS: Record<keyof Media, string> = {
  menuName: '平板上的菜名',
  nameEn: '英文名',
  unit: '单位',
  unitEn: '单位的英文',
  tagline: '菜名后的小字',
  taglineEn: '小字的英文',
  intro: '介绍',
  introEn: '英文介绍',
  attrs: '口味标签',
  attrsEn: '口味标签的英文',
  imageId: '图片',
  detailImageId: '详情大图',
};
/**
 * 只有「维护电子菜单」的人改不了的：中文单位跟着价格看（LS3；MU33 起在菜品编辑框里改）。
 * 平板上的菜名 2026-12-14 起设计师能改（docs/EMENU_MENUS.md 第 3 节、MU17：名字两行放不下时写个短的）
 */
const MANAGER_ONLY: readonly (keyof Media)[] = ['unit'];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** 只改图文：一道菜的平板图文整组换（带页面看到的版本，别人先改过的拒绝） */
export async function saveDishMedia(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<DishSaveResult> {
  const { clientKey, rev, ...media } = parse(MediaInput, raw);
  const run = await runDishOp(deps, { key: clientKey, opType: 'media', requestHash: hashRequest({ id, rev, media }), staffId: ctx.actor.id }, async (tx) => {
    const cur = (await lockItems(tx, [id])).get(id);
    if (!cur || !isDishState(cur)) throw notFound('菜品不存在（或不是菜品）');
    if (cur.deleted) throw notFound(`「${cur.name}」已经删掉了，请刷新后再看`);
    if (cur.rev !== rev) throw conflict('VERSION_CONFLICT', `「${cur.name}」刚被别人改过，请刷新后再改`);
    const [before] = await tx<MediaRow[]>`
      SELECT dish_menu_name AS menu_name, dish_name_en AS name_en, dish_unit AS unit, dish_unit_en AS unit_en, dish_tagline AS tagline,
             dish_tagline_en AS tagline_en, dish_intro AS intro, dish_intro_en AS intro_en, dish_attrs AS attrs, dish_attrs_en AS attrs_en,
             dish_image_id AS image_id, dish_detail_image_id AS detail_image_id
      FROM service_items WHERE id = ${id}`;
    const was: Media = { ...before!, imageId: before!.imageId === null ? null : Number(before!.imageId), detailImageId: before!.detailImageId === null ? null : Number(before!.detailImageId) };
    const changed = (Object.keys(LABELS) as (keyof Media)[]).filter((k) => !same(was[k], media[k]));
    // 权限：这道菜所在出品口的维护权限 = 都能改；只有「维护电子菜单」= 平板菜名、单位以外的
    const outlet = slotOfState(cur).outlet;
    const manager = can(ctx.actor, DISH_OUTLET_PERMISSIONS[outlet]);
    if (!manager) {
      if (!can(ctx.actor, DISH_MEDIA_PERMISSION)) throw forbidden(`没有${DINING_OUTLET_LABELS[outlet]}的菜品维护权限，也没有「维护电子菜单」的权限，不能改「${cur.name}」的图文`);
      const blocked = changed.filter((k) => MANAGER_ONLY.includes(k));
      if (blocked.length) throw forbidden(`只能改平板上的菜名、图片、英文、介绍、卖点、口味标签；「${blocked.map((k) => LABELS[k]).join('」「')}」要有${DINING_OUTLET_LABELS[outlet]}的菜品维护权限`);
    }
    for (const img of [media.imageId, media.detailImageId]) {
      if (img === null || img === was.imageId || img === was.detailImageId) continue;
      const [hit] = await tx<{ id: number }[]>`SELECT id FROM emenu_images WHERE id = ${img}`;
      if (!hit) throw unprocessable('IMAGE_NOT_FOUND', '图片不存在，请重新上传');
    }
    if (changed.length) {
      await tx`
        UPDATE service_items SET dish_menu_name = ${media.menuName}, dish_name_en = ${media.nameEn}, dish_unit = ${media.unit}, dish_unit_en = ${media.unitEn},
               dish_tagline = ${media.tagline}, dish_tagline_en = ${media.taglineEn}, dish_intro = ${media.intro}, dish_intro_en = ${media.introEn},
               dish_attrs = ${media.attrs}, dish_attrs_en = ${media.attrsEn}, dish_image_id = ${media.imageId}, dish_detail_image_id = ${media.detailImageId},
               updated_at = clock_timestamp()
        WHERE id = ${id}`;
      await auditOp(tx, ctx, {
        action: 'dish_saved',
        targetType: 'item',
        targetId: id,
        detail: { name: cur.name, summary: `改「${cur.name}」的图文：${changed.map((k) => LABELS[k]).join('、')}${manager ? '' : '（只改图文）'}` },
      });
    }
    return { itemId: id, result: { changed: changed.length } };
  });
  return { dish: await getDish(deps.sql, deps, id), replayed: run.replayed };
}

/** 升级时以电子菜单为准改了的菜、合成一张卡的（迁移 929 记的；没有记录的返回 null） */
export async function dishMediaMoved(db: Db): Promise<DishMediaMoved | null> {
  const row = await settingRow<DishMediaMoved>(db, 'dish_media_moved');
  if (!row || (row.value.moved.length === 0 && row.value.combined.length === 0)) return null;
  return row.value;
}

export function registerDishMediaRoutes(app: FastifyInstance, deps: Deps) {
  // 能进菜品管理的（任一处菜品维护）或「维护电子菜单」的；具体到哪道菜、哪一项在事务里核对
  const media = guardAny(...Object.values(DISH_OUTLET_PERMISSIONS), DISH_MEDIA_PERMISSION);
  app.post('/api/dining/dishes/:id/media', { preHandler: media }, async (req) => {
    const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
    return saveDishMedia(deps, id, req.body, ctxOf(req));
  });
  app.get('/api/dining/dishes/media-moved', { preHandler: guardAny(...DISH_PERMISSIONS, DISH_MEDIA_PERMISSION) }, async () => ({ moved: await dishMediaMoved(deps.sql) }));
}
