// 房间按导入的价目表「房间价格」结房费（店主 2026-12-11 追加第 3 条：「房间在结束的时候需要开始结算，按导入的房间价格计算，特别是足浴区的房间」；
// docs/CRM_ROOM_FLOW.md 第 36 节，PENDING_DECISIONS RF44 待确认）。
// 一间房对哪一行价：价目表那一行的房号里写到了这间的，就是那一行；没写到的，按这间房的房型（名字、或它所在的大类）对价目表的名字
// （不分大小写、不管空格：价目表的「足浴房」就是房型「足浴房」）。在用的价目表里没有、或那一行没有价的不按这个算（照旧按房态中心规则里的房费设置）。
// 只读，不加锁：价目表切换生效与房型台账各有自己的锁，这里读到的是提交了的那一版。

import type { CatalogRoomPrice } from '@shared/room-center-1211';
import type { Db } from '../db';
import { currentStoreId } from '../lib/store-context';

const nameKey = (name: string) => name.replace(/\s+/g, '').toLowerCase();

/** 房态中心房间价格对得上的价目表行：房间价格这一张里、按房型算的（派对房、餐厅包房各有自己的计费，不在这里） */
const ROOM_PRICE_KINDS = new Set(['room_type']);

/** 这几间房（空间编号）各对哪一行价；对不上的不在结果里 */
export async function catalogRoomPrices(db: Db, spaceIds: readonly number[]): Promise<Map<number, CatalogRoomPrice>> {
  const out = new Map<number, CatalogRoomPrice>();
  const ids = [...new Set(spaceIds)];
  if (!ids.length) return out;
  // 价目表模块的入口牵着收银台一大串，静态引用会在启动时绕成环（room-center-fees ← 收银台 ← …），用到时再取
  const { activePriceCatalog } = await import('./price-catalog');
  const { entries } = await activePriceCatalog(db);
  const priced = entries.filter((e) => e.sheet === 'room' && ROOM_PRICE_KINDS.has(e.kind) && e.priceCents !== null && e.priceCents > 0);
  if (!priced.length) return out;
  const spaces = await db<{ id: number; code: string; businessType: string; roomCategoryId: number | null }[]>`
    SELECT id, coalesce(bed_no, code) AS code, business_type, room_category_id FROM spaces WHERE id IN ${db(ids)} AND store_id = ${currentStoreId()}`;
  const cats = await db<{ id: number; name: string; groupName: string; businessTypes: string[] }[]>`
    SELECT id, name, group_name, business_types FROM room_categories WHERE store_id = ${currentStoreId()} AND active ORDER BY sort_order, id`;
  const byCode = new Map<string, (typeof priced)[number]>();
  for (const e of priced) for (const code of e.roomNumbers) if (!byCode.has(code.toUpperCase())) byCode.set(code.toUpperCase(), e);
  const byName = new Map<string, (typeof priced)[number]>();
  for (const e of priced) if (!byName.has(nameKey(e.name))) byName.set(nameKey(e.name), e);
  for (const s of spaces) {
    // 房型：直接指定了启用房型的归它，否则按业态归到排在最前、含这个业态的启用房型（与房态中心一致）
    const cat = cats.find((c) => s.roomCategoryId !== null && Number(c.id) === Number(s.roomCategoryId)) ?? cats.find((c) => c.businessTypes.includes(s.businessType));
    const e =
      byCode.get(s.code.toUpperCase()) ??
      (cat ? (byName.get(nameKey(cat.name)) ?? (cat.groupName ? byName.get(nameKey(cat.groupName)) : undefined)) : undefined) ??
      byName.get(nameKey(s.businessType));
    if (!e) continue;
    out.set(Number(s.id), {
      entryId: Number(e.id),
      name: e.name,
      priceCents: Number(e.priceCents),
      durationMinutes: e.durationMinutes,
      extraPriceCents: e.extraPriceCents === null ? null : Number(e.extraPriceCents),
      extraMinutes: e.extraMinutes,
      capCents: e.capCents === null ? null : Number(e.capCents),
    });
  }
  return out;
}
