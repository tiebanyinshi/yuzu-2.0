// 菜品管理的改价记录与 Excel 导出（从 dishes.ts 拆出来，菜品理顺第 4a 批：那个文件超过 1500 行）。只读，不加锁。

import { z } from 'zod';
import { DINING_OUTLET_LABELS } from '@shared/dining';
import { DISH_EXPORT_EXTRA_COLUMNS, DISH_SHEET_COLUMNS, keptDishPrice, DISH_ZONES_SEPARATOR, methodsCellText, partsText, remainingText, type DishesBoard, type DishPriceChange } from '@shared/dishes';
import { salePeriodsText } from '@shared/menu-rules';
import type { Db } from '../db';
import { parse } from '../lib/validate';
import { writeXlsx } from '../spreadsheets/run';
import { skuCodesOf } from './product-sku-codes';

const HistoryQuery = z.object({
  itemId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  /** 按门店筛（8.1.17 BW-11）：hq 只看全公司的价目，数字只看那家店的本店价；不带是全部 */
  store: z.union([z.literal('hq'), z.coerce.number().int().positive()]).optional(),
});

/** 改价记录：新的在前；给了菜品只看这一道；本店价的（8.1.17）带门店与那时的全公司价，能按门店筛 */
export async function dishPriceChanges(db: Db, raw: unknown): Promise<DishPriceChange[]> {
  const q = parse(HistoryQuery, raw ?? {});
  const where = [...(q.itemId ? [db`c.item_id = ${q.itemId}`] : []), ...(q.store === 'hq' ? [db`c.store_id IS NULL`] : q.store !== undefined ? [db`c.store_id = ${q.store}`] : [])];
  return db<DishPriceChange[]>`
    SELECT c.id, c.item_id, c.item_name, c.tier, c.old_price, c.new_price, c.reason, c.source, s.display_name AS staff_name, c.created_at,
           c.store_id, st.name AS store_name, c.base_price
    FROM dish_price_changes c LEFT JOIN staff s ON s.id = c.staff_id LEFT JOIN stores st ON st.id = c.store_id
    ${where.length ? db`WHERE ${where.reduce((a, b) => db`${a} AND ${b}`)}` : db``} ORDER BY c.id DESC LIMIT ${q.limit}`.then((rows) =>
    rows.map((r) => ({ ...r, storeId: r.storeId === null ? null : Number(r.storeId), basePrice: r.basePrice === null ? null : Number(r.basePrice) })),
  );
}

const yuan = (cents: number | null) => (cents === null ? null : cents / 100);

/** 导出全部菜品（Excel）：列与导入认的一样，改完可以原样导回来；后面三列只读。board 是菜品表（dishesBoard） */
export async function dishesXlsx(db: Db, board: DishesBoard): Promise<{ buffer: Buffer; fileName: string; count: number }> {
  const zoneName = (id: number) => board.zones?.find((z) => z.id === id)?.name ?? '';
  // 商品库的 SKU 编码（店主 2026-12-11）：导回来先按它找菜，改了名也对得上；还没建档的空着
  const skus = await skuCodesOf(db, 'service_item');
  // 删除了的（8.1.17）不导出：菜品表上默认也不列
  const rows = board.dishes
    .filter((d) => !d.deleted)
    .map((d) => [
      skus.get(String(d.id)) ?? '',
      d.id,
      d.name,
      d.category,
      DINING_OUTLET_LABELS[d.outlet],
      d.group,
      d.stationName,
      // 3d（SM11）：一道菜一个售价
      yuan(keptDishPrice(d.prices)),
      d.active ? '上架' : '下架',
      methodsCellText(d.methodOptions, d.methodGroups),
      d.addons.map((a) => a.name).join('、'),
      partsText(d.combo),
      // 2026-12-11：限定能点的分区（没限的空着；导回来空着是不改）
      (d.zoneIds ?? []).map(zoneName).join(DISH_ZONES_SEPARATOR),
      // 2026-12-11：售卖餐段（不按餐段卖的空着；导回来空着是不改）
      d.salePeriods ? salePeriodsText(d.salePeriods) : '',
      remainingText(d.remaining),
      d.imageUrl ? '有' : '',
      d.emenuDish ?? '',
    ]);
  const widths: Record<string, number> = {
    'SKU 编码': 11,
    编号: 8,
    名称: 22,
    分类: 12,
    出品口: 8,
    小类: 10,
    档口: 12,
    状态: 8,
    做法: 26,
    加料: 26,
    套餐内容: 34,
    关联消费分区: 20,
    售卖餐段: 16,
    今日沽清: 10,
    图片: 6,
    电子菜单: 18,
  };
  const buffer = await writeXlsx({
    name: '菜品',
    columns: [...DISH_SHEET_COLUMNS, ...DISH_EXPORT_EXTRA_COLUMNS].map((header) => ({ header, width: widths[header] ?? 10 })),
    rows,
  });
  return { buffer, fileName: `菜品_${board.businessDate}.xlsx`, count: rows.length };
}
