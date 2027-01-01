// 使用单现在房费挂谁（店主 2026-12-20，docs/CRM_ROOM_FLOW.md 第 75 节）：开房计时房的主手牌、按人按小时的付费人。
// 单独一个文件、不引别的模块：usages.ts、usage-guests.ts、room-state.ts、room-orders.ts 都要用，免得互相引用。
import type { Db, Tx } from '../db';
import { currentStoreId } from '../lib/store-context';

/**
 * SQL 片段：使用单 u 现在房费挂谁（主手牌 / 付费人的来访）。有还在的付费人那一段取他；这张单从没加过人取开单的那位；
 * 加过人、却没有还在的付费人（已结束的单）为 NULL。接在 `FROM space_usages u` 后面用
 */
export const payerVisitSql = (db: Db | Tx) => db`
  coalesce((SELECT pg.visit_id FROM space_usage_guests pg WHERE pg.usage_id = u.id AND pg.payer AND pg.left_at IS NULL LIMIT 1),
           CASE WHEN NOT EXISTS (SELECT 1 FROM space_usage_guests pg WHERE pg.usage_id = u.id) THEN u.visit_id END)`;

/**
 * 房间历史、使用单导出和开房单的主手牌。结束时登记段一起关闭，但最后的主手牌仍有 payer 标记。
 * 单人旧单没有登记段。按人按小时的各段可分别挂账，保留原使用人，不把付费人当作全房主手牌。
 */
export const roomDocumentVisitSql = (db: Db | Tx) => db`
  CASE WHEN u.price->'plan'->>'mode' = 'person' THEN u.visit_id
       ELSE coalesce((SELECT pg.visit_id FROM space_usage_guests pg WHERE pg.usage_id = u.id AND pg.payer
                      ORDER BY pg.left_at DESC NULLS FIRST, pg.joined_at DESC, pg.id DESC LIMIT 1), u.visit_id) END`;

/**
 * 这间房开着的使用单里，这位客人是不是主手牌或还登记着（在店的）：是的话返回手牌号。房态挂零售、开瓶费时用（店主 2026-12-20：
 * 轰趴房、棋牌房的费用挂主手牌，房里没人做康美项目也能挂）。只读、不加锁
 */
export async function usageGuestTag(db: Db | Tx, spaceId: number, visitId: number): Promise<string | null> {
  const [row] = await db<{ tagCode: string }[]>`
    SELECT h.code AS tag_code
    FROM space_usages u JOIN visits v ON v.id = ${visitId} AND v.status = 'open' JOIN hand_tags h ON h.id = v.tag_id
    WHERE u.space_id = ${spaceId} AND u.status = 'open' AND u.store_id = ${currentStoreId()}
      AND (${payerVisitSql(db)} = ${visitId}
           OR EXISTS (SELECT 1 FROM space_usage_guests g WHERE g.usage_id = u.id AND g.visit_id = ${visitId} AND g.left_at IS NULL))
    LIMIT 1`;
  return row?.tagCode ?? null;
}
