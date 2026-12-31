// 收银台结手牌前要看的：这几张牌当「主牌」的桌上还有多少餐费没结（2026-12-31 试营业前排查 dining-2）。
//   散桌、景观包厢开台感应的主牌写在称呼里（@shared/table-main-tag），餐费记在桌上、在桌台结，不在手牌账单里；
//   不提醒的话收银台只收门票，客人走了整桌餐费没人收。只读：不锁、不改任何东西。
//   换过牌的按每张牌在这位客人手上的那一段认（visit_tag_changes）：换下来的牌再发给别人，前后两位各算各的。

import { MAIN_TAG_PREFIX, type OpenTableBill } from '@shared/table-main-tag';
import type { Db } from '../db';
import { currentStoreId } from '../lib/store-context';

/** 只带收费台（自助桌不收钱、平板手牌开的台菜在手牌账单里）、还没结、有金额的；转挂账的照带 */
export async function openTableBillsOf(db: Db, visitIds: number[]): Promise<OpenTableBill[]> {
  if (visitIds.length === 0) return [];
  const rows = await db<OpenTableBill[]>`
    WITH held AS (
      -- 现在拿着的牌：从发牌（换过牌的从最近一次换牌）起
      SELECT v.id AS visit_id, h.code, coalesce((SELECT max(c.created_at) FROM visit_tag_changes c WHERE c.visit_id = v.id), v.checked_in_at) AS from_at, NULL::timestamptz AS to_at
        FROM visits v JOIN hand_tags h ON h.id = v.tag_id
       WHERE v.id IN ${db(visitIds)} AND v.store_id = ${currentStoreId()}
      UNION ALL
      -- 换下来的牌：到换牌那一刻为止
      SELECT v.id, h.code, coalesce(lag(c.created_at) OVER (PARTITION BY c.visit_id ORDER BY c.id), v.checked_in_at), c.created_at
        FROM visit_tag_changes c JOIN visits v ON v.id = c.visit_id JOIN hand_tags h ON h.id = c.from_tag_id
       WHERE c.visit_id IN ${db(visitIds)} AND v.store_id = ${currentStoreId()}
    )
    SELECT s.id AS session_id, coalesce(mt.id, t.id) AS table_id, t.name AS table_name, mt.name AS merged_into, now_tag.code AS tag_code,
           (b.amount_cents - coalesce((
             SELECT sum(d.list_amount - d.final_amount) FROM bill_line_discounts d JOIN bill_lines l ON l.id = d.line_id
              WHERE d.bill_id = b.id AND d.status = 'active' AND l.status = 'active'), 0))::bigint AS amount,
           s.parked_at IS NOT NULL AS parked
      FROM held
      JOIN visits v ON v.id = held.visit_id JOIN hand_tags now_tag ON now_tag.id = v.tag_id
      JOIN table_sessions s ON s.store_id = ${currentStoreId()} AND s.status = 'open' AND s.kind = 'regular' AND s.guest_label = ${MAIN_TAG_PREFIX}::text || held.code
                           AND s.opened_at >= held.from_at AND (held.to_at IS NULL OR s.opened_at < held.to_at)
      JOIN bills b ON b.id = s.bill_id JOIN dining_tables t ON t.id = s.table_id
      LEFT JOIN table_sessions ms ON ms.id = s.merged_into LEFT JOIN dining_tables mt ON mt.id = ms.table_id
     ORDER BY now_tag.code, t.name, s.id`;
  return rows.map((r) => ({ ...r, sessionId: Number(r.sessionId), tableId: Number(r.tableId), amount: Number(r.amount) })).filter((r) => r.amount > 0);
}
