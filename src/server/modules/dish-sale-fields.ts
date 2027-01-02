// 菜品编辑里两个各写一列的开关（从 dishes.ts 拆出来，治理基线：单个源文件不超过 1500 行）：
//   · 售卖餐段 sale_periods（菜单配置第 3a 批，MC8）；
//   · 参与水吧赠送 water_gift（店主 2026-12-13 WG5，docs/CASHIER_GIFTS.md）；
//   · 中文单位 dish_unit（店主 2026-12-14 MU33，docs/EMENU_MENUS.md 第 5 节：从平板图文挪进编辑框，小票、出品单要用）。
// 都是不带的不改、有变化的直接写，返回改了什么（调用方跟别的改动一起改版本）。
// 加锁照 dishes.ts（docs/LOCKING.md「菜品管理」）：调用方已取「菜品维护」咨询锁与这道菜那一行。

import { isSalePeriod, normalizeSalePeriods, salePeriodsText, type SalePeriod } from '@shared/menu-rules';
import type { Tx } from '../db';

const periodsText = (p: SalePeriod[] | null) => (p ? salePeriodsText(p) : '不按餐段（看售卖时段）');

/** 按餐段卖：不带的不改；fresh = 新建的菜（库里还没有这一列的值） */
export async function writeSalePeriods(tx: Tx, id: number, raw: SalePeriod[] | null | undefined, opts: { fresh?: boolean } = {}) {
  if (raw === undefined) return [];
  const next = normalizeSalePeriods(raw);
  const [row] = opts.fresh ? [{ salePeriods: null }] : await tx<{ salePeriods: string[] | null }[]>`SELECT sale_periods FROM service_items WHERE id = ${id}`;
  const cur = normalizeSalePeriods((row?.salePeriods ?? []).filter(isSalePeriod));
  if (periodsText(cur) === periodsText(next)) return [];
  await tx`UPDATE service_items SET sale_periods = ${next}::text[] WHERE id = ${id}`;
  return [{ label: '售卖餐段', before: periodsText(cur), after: periodsText(next) }];
}

/** 参与水吧赠送：不带的不改；新建的菜库里默认参与 */
export async function writeWaterGift(tx: Tx, id: number, next: boolean | undefined, opts: { fresh?: boolean } = {}) {
  if (next === undefined) return [];
  const [row] = opts.fresh ? [{ waterGift: true }] : await tx<{ waterGift: boolean }[]>`SELECT water_gift FROM service_items WHERE id = ${id}`;
  if (row?.waterGift === next) return [];
  await tx`UPDATE service_items SET water_gift = ${next} WHERE id = ${id}`;
  const text = (v: boolean | undefined) => (v === false ? '不参与' : '参与');
  return [{ label: '参与水吧赠送', before: text(row?.waterGift), after: text(next) }];
}

/** 中文单位（份、例……，MU33）：不带的不改；空 = 没有单位 */
export async function writeDishUnit(tx: Tx, id: number, next: string | undefined, opts: { fresh?: boolean } = {}) {
  if (next === undefined) return [];
  const [row] = opts.fresh ? [{ dishUnit: '' }] : await tx<{ dishUnit: string }[]>`SELECT dish_unit FROM service_items WHERE id = ${id}`;
  if ((row?.dishUnit ?? '') === next) return [];
  await tx`UPDATE service_items SET dish_unit = ${next} WHERE id = ${id}`;
  return [{ label: '单位', before: row?.dishUnit || '（没有）', after: next || '（没有）' }];
}

/** 基础规格/容量（如 550ml、330ml/瓶；店主 2027-01-02，迁移 1207）：不带的不改；空 = 清空 */
export async function writeDishSpec(tx: Tx, id: number, next: string | undefined, opts: { fresh?: boolean } = {}) {
  if (next === undefined) return [];
  const value = next.trim();
  const [row] = opts.fresh ? [{ dishSpec: '' }] : await tx<{ dishSpec: string }[]>`SELECT dish_spec FROM service_items WHERE id = ${id}`;
  if ((row?.dishSpec ?? '') === value) return [];
  await tx`UPDATE service_items SET dish_spec = ${value} WHERE id = ${id}`;
  return [{ label: '规格/容量', before: row?.dishSpec || '（没有）', after: value || '（没有）' }];
}
