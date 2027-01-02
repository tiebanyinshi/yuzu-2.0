// 自检（8.0.10）：平板点餐单与餐饮明细一致。前台自检（frontdesk/checks.ts）里的一条。三种单都核对：
//   · 收费区的单（只有来访）：合计、行数、份数 = 这次挂账（同一个操作编号）记在这张手牌账单上的餐饮明细之和；
//   · 自助桌带手牌的单（来访、开台都有，店主 2027-01-02 拆成两张账）：桌台账单上的明细 = 合计减酒水合计，手牌账单上的 = 酒水合计，
//     行数、份数两张加起来 = 点餐单；自助菜品都折成了 0，酒水一条都没按自助折；
//   · 自助桌只填桌号的单（只有开台，断网补单）：合计、行数、份数 = 这次点单记在桌台账单上的餐饮明细之和。
// 明细之后退掉的也算（只作废、不删除）。在前台转到别的手牌的（bill_line_moves）：原来那一行作废、还在原账单上，出品单跟着新的一行走，
// 所以转走的不再找它的出品单（2027-01-02 以前会误报「出品单不符」，拦住升级）。经办人是确认的那位服务员。
// 操作编号在、业务类型对、指向对；这几条明细都有出品单，记在手牌上的写着点餐单上的桌号、整单备注一致
// （兼容历史上整单备注曾写在单品备注列的老单）。

import type { FrontdeskCheck } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import type { Db } from '../../db';

export async function emenuCheck(db: Db): Promise<FrontdeskCheck> {
  const diff = await db<{ ref: string }[]>`
    SELECT '点餐单 ' || o.id AS ref
    FROM emenu_orders o LEFT JOIN visits v ON v.id = o.visit_id LEFT JOIN table_sessions ts ON ts.id = o.table_session_id
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS n, coalesce(sum(l.quantity), 0)::int AS quantity,
             coalesce(sum(l.amount) FILTER (WHERE x.at_table), 0) AS at_table,
             coalesce(sum(l.amount) FILTER (WHERE NOT x.at_table), 0) AS at_tag,
             coalesce(bool_or(x.at_table AND l.status = 'active' AND NOT x.zeroed), false) AS unzeroed,
             coalesce(bool_or(NOT x.at_table AND x.zeroed), false) AS zeroed_drink
      FROM bill_lines l
      CROSS JOIN LATERAL (
        SELECT l.bill_id IS NOT DISTINCT FROM ts.bill_id AS at_table,
               EXISTS (SELECT 1 FROM bill_line_discounts d WHERE d.line_id = l.id AND d.status = 'active' AND d.rule = 'buffet' AND d.reason = '自助' AND d.final_amount = 0) AS zeroed
      ) x
      WHERE l.post_key = o.client_key AND l.source = 'dining' AND l.posted_by = o.waiter_id
        AND (x.at_table OR l.bill_id = v.bill_id)
    ) s ON true
    WHERE s.n <> o.line_count OR s.quantity <> o.quantity
       OR s.at_table <> (CASE WHEN o.table_session_id IS NULL THEN 0 ELSE o.total - coalesce(o.drinks_total, 0) END)
       OR s.at_tag <> (CASE WHEN o.table_session_id IS NULL THEN o.total ELSE coalesce(o.drinks_total, 0) END)
       OR (o.drinks_total IS NOT NULL AND (s.unzeroed OR s.zeroed_drink))
       OR NOT EXISTS (
         SELECT 1 FROM idempotency_keys k WHERE k.key = o.client_key
            AND k.op_type = (CASE WHEN o.visit_id IS NULL THEN 'table_post' ELSE 'bill_post' END) AND k.ref_id = coalesce(o.visit_id, o.table_session_id))
       OR EXISTS (SELECT 1 FROM bill_lines l LEFT JOIN kitchen_items ki ON ki.bill_line_id = l.id
                  WHERE l.post_key = o.client_key AND NOT EXISTS (SELECT 1 FROM bill_line_moves m WHERE m.from_line_id = l.id)
                    AND (ki.id IS NULL OR (ki.table_session_id IS NULL AND (ki.deliver_to <> o.table_name
                         OR (ki.order_note <> o.note AND NOT (ki.order_note = '' AND ki.note = o.note))))))
    ORDER BY o.id LIMIT 5`;
  const [t] = await db<{ n: number; amount: number; drinks: number }[]>`
    SELECT count(*)::int AS n, coalesce(sum(total), 0) AS amount, coalesce(sum(drinks_total), 0) AS drinks FROM emenu_orders`;
  return {
    key: 'emenu_orders',
    label: '平板点餐单与餐饮明细一致',
    ok: diff.length === 0,
    detail: diff.length
      ? `${diff.length} 张点餐单与餐饮明细、出品单不符（如 ${diff.map((d) => d.ref).join('、')}）`
      : `平板点餐单 ${t!.n} 张（下单时照价合计 ${formatYuan(Number(t!.amount))}，其中自助桌另收费的酒水 ${formatYuan(Number(t!.drinks))}），每张都对应这次下单的餐饮明细与出品单，经办人是确认的服务员`,
  };
}
