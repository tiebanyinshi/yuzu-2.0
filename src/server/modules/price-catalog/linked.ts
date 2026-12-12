// 价目表第四批（docs/PRICE_CATALOG.md 第 6 节，PC17）：对接了「全品类价目表」的收银项目，价格以价目表为准。
// 后台价目（单个项目）、菜品改价、本店价改到这些项目的价格时拒绝（PRICE_LINKED），不再出现两套价格；
// 8.1.34（店主 2026-11-24：价目只认价目表）起名称、分类、时长、性别限定也只在价目表里改，菜品不能删（上下架、属性、档口、做法照常）。
// 单独放一个文件：后台价目（catalog.ts）、菜品（dishes.ts）都要用，只依赖数据库，不引价目表的其余模块。

import type { Db, Tx } from '../../db';
import { conflict } from '../../lib/errors';
import { DEFAULT_STORE_ID } from '../../lib/store-context';

/**
 * 调用方已经锁住这几个收银项目（与对接、同步排队）。改的是全公司的价目（本店、后台价目、菜品改价）查编号 1 的对接；
 * 改第二家店的本店价查那家店的对接。
 */
/**
 * managedOnly：只拦价目表新建的项目（catalog_managed）。名称、分类、时长、性别限定只有这些项目会随价目表同步（materialize.ts）；
 * 门店原有、后来对接上的项目这几样价目表不改，也就不拦，不然改价目表改不到、在这里又改不了（Codex 审查）。改价、删菜照旧全拦
 */
export async function assertNotPriceLinked(db: Db | Tx, itemIds: number[], opts: { storeId?: number; what?: string; managedOnly?: boolean } = {}): Promise<void> {
  if (itemIds.length === 0) return;
  const [hit] = await db<{ name: string }[]>`
    SELECT i.name FROM price_catalog_links l JOIN service_items i ON i.id = l.item_id
    WHERE l.store_id = ${opts.storeId ?? DEFAULT_STORE_ID} AND l.item_id IN ${db([...new Set(itemIds)])} AND (${!opts.managedOnly} OR i.catalog_managed) ORDER BY i.id LIMIT 1`;
  if (hit) {
    throw conflict('PRICE_LINKED', `「${hit.name}」的${opts.what ?? '价格'}由「全品类价目表」管：请到 后台 → 价目与套餐 → 全品类价目表 里改，或先取消对接`);
  }
}

/** 对接了「全品类价目表」的收银项目（价格以价目表为准；门店模板导入菜品时这几道的价格那一格不用）。调用方已经锁住收银项目 */
export async function priceLinkedItemIds(db: Db | Tx, storeId: number = DEFAULT_STORE_ID): Promise<Set<number>> {
  const rows = await db<{ itemId: number }[]>`SELECT item_id FROM price_catalog_links WHERE store_id = ${storeId}`;
  return new Set(rows.map((r) => Number(r.itemId)));
}
