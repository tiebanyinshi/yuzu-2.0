// 一种业态只能是房间或台位（店主 2026-12-10 确认，docs/CRM_ROOM_FLOW.md 第 22 节，PENDING_DECISIONS RF30）：
// 设成台位（开单即占用规则的 leisureTypes，休闲娱乐页「台位」只列这些）的每个入口都用这里核对——
// 房态房型树「台位」、休闲娱乐「按价目表一键建」、「客房 → 客房规则」保存。反方向（台位的业态加进房型）在房型的新建、修改里拦。
// 放在单独的模块里：房型的锁与这条核对不依赖 room-center / usages，几个模块都能引而不成环。

import { isLobbyBusinessType } from '@shared/room-center';
import { isTechnicianBusinessType, ROOM_BUSINESS_TYPE } from '@shared/spaces';
import type { Tx } from '../db';
import { conflict, unprocessable } from '../lib/errors';
import { currentStoreId, DEFAULT_STORE_ID } from '../lib/store-context';

/** 房型的写入都串行（按门店一把锁）：同一种业态不会同时被两个在用的房型管上，也不会一边进房型一边被设成台位 */
export const lockCategories = (tx: Tx) => tx`SELECT pg_advisory_xact_lock(hashtext(${currentStoreId() === DEFAULT_STORE_ID ? 'room_categories' : `room_categories:${currentStoreId()}`}))`;

/** 不加锁也能判断的：客房、技师服务类、休息大厅一类不能当台位 */
export function assertTableTypeKind(type: string): void {
  if (type === ROOM_BUSINESS_TYPE) throw unprocessable('TABLE_TYPE', '「客房」按入住单算占用，不能当台位');
  if (isTechnicianBusinessType(type)) throw unprocessable('TABLE_TYPE', `「${type}」是技师服务类的业态，按钟单算占用，不能当台位`);
  if (isLobbyBusinessType(type)) throw unprocessable('TABLE_TYPE', `「${type}」是休息大厅一类的床位，不能当台位`);
}

/**
 * 新设成台位的业态（原来就是台位的不再核对，免得以前的数据挡住别的修改）：种类不对、还在在用的房型里、
 * 有房间按房号直接归在在用的房型里的都拒绝。在规则设置的锁之内调用；这里拿房型锁（只读核对）。
 */
export async function assertNewTableTypes(tx: Tx, added: readonly string[]): Promise<void> {
  if (added.length === 0) return;
  for (const t of added) assertTableTypeKind(t);
  await lockCategories(tx);
  const cats = await tx<{ name: string; businessTypes: string[] }[]>`
    SELECT name, business_types FROM room_categories WHERE store_id = ${currentStoreId()} AND active ORDER BY sort_order, id`;
  for (const t of added) {
    const c = cats.find((x) => x.businessTypes.includes(t));
    if (c) throw conflict('TABLE_TYPE_IN_CATEGORY', `「${t}」还在房型「${c.name}」里：一种业态只能是房间或台位，先在房型「${c.name}」的修改里去掉它`);
  }
  const direct = await tx<{ code: string; businessType: string; category: string }[]>`
    SELECT coalesce(s.bed_no, s.code) AS code, s.business_type, c.name AS category FROM spaces s JOIN room_categories c ON c.id = s.room_category_id
    WHERE s.store_id = ${currentStoreId()} AND s.active AND c.active AND s.business_type IN ${tx([...added])} ORDER BY 1 LIMIT 6`;
  if (direct.length) {
    const d = direct[0]!;
    throw conflict(
      'TABLE_TYPE_IN_CATEGORY',
      `「${d.businessType}」有房间按房号直接归在房型「${d.category}」里（${direct.map((x) => x.code).join('、')}${direct.length > 5 ? ' 等' : ''}）：先在这些房间的详情里改成「按业态归」`,
    );
  }
}
