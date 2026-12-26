// 商品库（product-library/）的只读一角：别的模块按 SKU 编码找档案、给档案带上 SKU 编码（docs/PRODUCT_LIBRARY.md 第 7、12 节）。只读、不加锁。
//   · 菜品导出、账单明细、营业报表、点单与前台的搜索带上 SKU 编码。
// 单独放在 modules/ 下、只依赖共用的类型与数据库：桌台、来访、打印、报表、消费项目、菜品都引它，
// 从商品库的入口引会把商品库的导入（它又引消费项目）带进这些模块，形成循环引用，模块顶层用到的东西（如桌台结账的收款格式）还没初始化。
// 商品库的行只有拿着商品库咨询锁的事务会写（product-library/sync.ts）；这里读到的是最近一次提交的样子，还没登记上的新商品暂时没有编码（照常可用，平时保存后就登记）。

import { SURCHARGE_LINE_NAME } from '@shared/frontdesk-risk';
import type { ProductSourceKind } from '@shared/product-library';
import type { Db } from '../db';

/** 这一类来源里每一样的 SKU 编码（还没编码的不在里面） */
export async function skuCodesOf(db: Db, kind: ProductSourceKind): Promise<Map<string, string>> {
  const rows = await db<{ sourceKey: string; skuCode: string }[]>`
    SELECT source_key, sku_code FROM product_skus WHERE source_kind = ${kind} AND sku_code IS NOT NULL`;
  return new Map(rows.map((r) => [r.sourceKey, r.skuCode]));
}

/**
 * 账单明细对到商品库的哪一样（SQL 片段，line 是 bill_lines 的别名；docs/PRODUCT_LIBRARY.md 第 12 节）：
 *   · 挂的项目、菜 → 消费项目；门票 → 票种；
 *   · 结账时按规则自动记的低消补差、包厢费、随票餐费、随票娱乐费 → 系统收费那几样；手牌丢失赔偿、超时加收 → 系统收费；
 *   · 别的没有项目的明细（手动金额、临时项目）→ 系统收费「手动金额」；
 *   · 按价格表收的房费（5e-1，JG27）记了是哪个房型 → 价格表的房型（房间 FX、台位 YL）；
 *   · 按价格表开的使用单（轰趴房 5e-3a、电竞房与拼豆房 5e-3b）记的房费：使用单开单那一刻的快照（space_usages.price）记了是哪个房型 → 同上（5e-4b）；
 *   · 服务费、旧的客房房费、派对房的场地费是按价目表的条目算出来的，明细上没记是哪一条，先不对（为空）。
 * 判断「手动金额」的条件与来访明细的「改价」标记（visits.ts manual_price）同一套
 */
export const lineSkuRefSql = (db: Db, line: string) => {
  const col = (c: string) => db(`${line}.${c}`);
  /** 这一行是按价格表开的使用单记的房费：开单快照里的房型（5e-4b，JG27）；不是的为空。一行明细最多一条使用单计费 */
  const usageCategory = db`(SELECT su.price->>'categoryId' FROM space_usage_charges uc JOIN space_usages su ON su.id = uc.usage_id
                             WHERE uc.line_id = ${col('id')} AND su.price IS NOT NULL)`;
  /** 哪一种来源、来源里的键：两个 CASE 的分支一一对应（拆成两列才用得上 product_skus 的唯一索引） */
  const pick = (field: 'kind' | 'key') => {
    const v = (kind: string, key: ReturnType<typeof db>) => (field === 'kind' ? db`${kind}::text` : key);
    return db`CASE
      WHEN ${col('item_id')} IS NOT NULL THEN ${v('service_item', db`${col('item_id')}::text`)}
      WHEN ${col('ticket_type_id')} IS NOT NULL THEN ${v('ticket_type', db`${col('ticket_type_id')}::text`)}
      WHEN ${col('room_category_id')} IS NOT NULL THEN ${v('room_category', db`${col('room_category_id')}::text`)}
      WHEN ${col('charge_kind')} IN ('min_spend', 'room_fee', 'meal_extra', 'leisure_extra') THEN ${v('builtin', db`'charge:' || ${col('charge_kind')}`)}
      WHEN ${col('charge_kind')} IS NULL AND ${usageCategory} IS NOT NULL THEN ${v('room_category', db`${usageCategory}`)}
      WHEN ${col('charge_kind')} IS NOT NULL OR ${col('source')} = 'room' THEN NULL
      WHEN ${col('name')} LIKE '手牌丢失赔偿%' THEN ${v('builtin', db`'fee:lost_tag'`)}
      WHEN ${col('name')} = ${SURCHARGE_LINE_NAME} THEN ${v('builtin', db`'fee:overtime'`)}
      WHEN EXISTS (SELECT 1 FROM space_usage_charges uc WHERE uc.line_id = ${col('id')}) THEN NULL
      ELSE ${v('builtin', db`'fee:manual'`)} END`;
  };
  return { kind: pick('kind'), key: pick('key') };
};

/** 账单明细的 SKU 编码（SQL 片段）：对不上的、还没编码的为空 */
export const lineSkuCodeSql = (db: Db, line: string) => {
  const ref = lineSkuRefSql(db, line);
  return db`(SELECT s.sku_code FROM product_skus s WHERE s.source_kind = ${ref.kind} AND s.source_key = ${ref.key})`;
};
