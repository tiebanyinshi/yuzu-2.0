// 商品库（product-library/）的只读一角：别的模块按 SKU 编码找档案、给档案带上 SKU 编码（docs/PRODUCT_LIBRARY.md 第 7、12 节）。只读、不加锁。
//   · 菜品导入按「SKU 编码」一列找菜（改了名也对得上）；以前的编码（换过一级类目作废的）也认，找到的是它现在那一样；
//   · 菜品导出、账单明细、营业报表、点单与前台的搜索带上 SKU 编码。
// 单独放在 modules/ 下、只依赖共用的类型与数据库：桌台、来访、打印、报表、消费项目、菜品都引它，
// 从商品库的入口引会把商品库的导入（它又引消费项目）带进这些模块，形成循环引用，模块顶层用到的东西（如桌台结账的收款格式）还没初始化。
// 商品库的行只有拿着商品库咨询锁的事务会写（product-library/sync.ts）；这里读到的是最近一次提交的样子，晚一分钟登记的新商品暂时没有编码（照常可用）。

import { SURCHARGE_LINE_NAME } from '@shared/frontdesk-risk';
import type { ProductSourceKind } from '@shared/product-library';
import type { Db } from '../db';

export interface SkuHit {
  /** 来源里的键（消费项目是它的编号） */
  sourceKey: string;
  /** 现在的编码（按以前的编码找到时与写的不一样） */
  skuCode: string;
}

/** 编码（含以前用过的）→ 这一类来源里的哪一样；档案已删的不算 */
export async function sourcesBySkuCode(db: Db, kind: ProductSourceKind): Promise<Map<string, SkuHit>> {
  const rows = await db<{ sourceKey: string; skuCode: string; formerCodes: string[] }[]>`
    SELECT source_key, sku_code, former_codes FROM product_skus WHERE source_kind = ${kind} AND sku_code IS NOT NULL AND NOT gone`;
  const out = new Map<string, SkuHit>();
  // 以前的编码先放、现在的后放：万一同一个编码既是谁的现在、又是谁的以前（不该发生：发过的号不重用），以现在的为准
  for (const r of rows) for (const c of r.formerCodes) out.set(c, { sourceKey: r.sourceKey, skuCode: r.skuCode });
  for (const r of rows) out.set(r.skuCode, { sourceKey: r.sourceKey, skuCode: r.skuCode });
  return out;
}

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
 *   · 服务费、客房房费、派对房的场地费是按价目表的条目算出来的，明细上没记是哪一条，先不对（为空）。
 * 判断「手动金额」的条件与来访明细的「改价」标记（visits.ts manual_price）同一套
 */
export const lineSkuRefSql = (db: Db, line: string) => {
  const col = (c: string) => db(`${line}.${c}`);
  /** 哪一种来源、来源里的键：两个 CASE 的分支一一对应（拆成两列才用得上 product_skus 的唯一索引） */
  const pick = (field: 'kind' | 'key') => {
    const v = (kind: string, key: ReturnType<typeof db>) => (field === 'kind' ? db`${kind}::text` : key);
    return db`CASE
      WHEN ${col('item_id')} IS NOT NULL THEN ${v('service_item', db`${col('item_id')}::text`)}
      WHEN ${col('ticket_type_id')} IS NOT NULL THEN ${v('ticket_type', db`${col('ticket_type_id')}::text`)}
      WHEN ${col('charge_kind')} IN ('min_spend', 'room_fee', 'meal_extra', 'leisure_extra') THEN ${v('builtin', db`'charge:' || ${col('charge_kind')}`)}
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
