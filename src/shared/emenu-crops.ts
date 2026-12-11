// 后台「分类与版面」点页面预览里的图片裁切（店主 2026-12-11《品牌部电子菜单工作台需求汇总》第 5 条，docs/EMENU_STUDIO_1211.md 第 5 节）：
// 每一页记下各个图片位置的焦点（图上哪一点留在框里，百分比）与放大倍数；平板照它画，比工作台里这个位置的裁切优先，没写的位置照工作台的。
// 前后端共用：后台存之前按这里核对，平板、后台预览、工作台都读这一份。

import { z } from 'zod';
import type { EmenuLayout } from './emenu';
import { EMENU_TEMPLATES, type EmenuSlotDef } from './studio/emenu-templates';

/** 一个图片位置的裁切：焦点 0–100（%），放大 1–4 */
export interface EmenuCrop {
  x: number;
  y: number;
  zoom: number;
}

/** 一页各个图片位置的裁切（位置键 → 裁切） */
export type EmenuCrops = Record<string, EmenuCrop>;

export const EMENU_CROP_ZOOM_MAX = 4;

/** 这种版面里的图片位置（餐品图、特写图） */
export const cropSlots = (layout: EmenuLayout): readonly EmenuSlotDef[] => (EMENU_TEMPLATES[layout]?.slots ?? []).filter((s) => s.kind === 'photo');

const one = (n: number) => Math.round(n * 10) / 10;

export const CropSchema = z.object({
  x: z.number('焦点不对').finite().min(0, '焦点不对').max(100, '焦点不对'),
  y: z.number('焦点不对').finite().min(0, '焦点不对').max(100, '焦点不对'),
  zoom: z.number('放大倍数不对').finite().min(1, '放大倍数最小 1').max(EMENU_CROP_ZOOM_MAX, `放大倍数最大 ${EMENU_CROP_ZOOM_MAX}`),
});

/** 存之前收拾：只留这种版面里的图片位置，数字留一位小数；一个都没有为空对象 */
export function cleanCrops(layout: EmenuLayout, crops: Record<string, EmenuCrop> | undefined): EmenuCrops {
  const out: EmenuCrops = {};
  if (!crops) return out;
  for (const s of cropSlots(layout)) {
    const c = crops[s.key];
    if (c) out[s.key] = { x: one(c.x), y: one(c.y), zoom: one(c.zoom) };
  }
  return out;
}

/** 换了某个位置上的菜（或撤下了）：那道菜的图片位置的裁切丢掉（裁的是原来那道菜的图） */
export function cropsWithoutDish(layout: EmenuLayout, crops: EmenuCrops | undefined, dishIndex: number): EmenuCrops {
  const out: EmenuCrops = { ...crops };
  for (const s of cropSlots(layout)) if (s.dish === dishIndex) delete out[s.key];
  return out;
}

export const hasCrops = (crops: EmenuCrops | undefined): crops is EmenuCrops => !!crops && Object.keys(crops).length > 0;
