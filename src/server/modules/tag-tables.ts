// 平板刷手牌开的台（table_sessions.kind = 'tag'，MU6）：桌台账单不记菜，菜记在客人手牌上，出品单只写着下单那一刻的桌名（deliver_to）。
// 试营业前排查（2026-12-31）：点单页、桌台页、厨房屏、平板选桌页各按桌名认，转了台菜还写旧桌号、桌台页永远「待点菜」。
// 这里统一认「这道菜是哪一次开台的、那张桌现在叫什么」，读的时候算，不改出品单：
//   · 桌台开台的菜（table_session_id）本来就是读的时候连桌名，转台跟着变，这里和它一个口径；
//   · 出品单上的桌名要和平板下单记录（emenu_orders，只追加）一样，自检按它核对，改了会报不一致；
//   · 转台时另一台终端正在给这张手牌下单也不会漏：不用为了改桌号去锁来访。
// 自助桌上另收费的酒水（店主 2027-01-02 MX6，迁移 1205）：账也在手牌上，出品单记着是哪次自助开台点的（buffet_session_id），
// 不用按桌名认；桌名、清没清台照样读的时候算，换了台跟着变。
// 只读、不加锁。

import type { TableSessionBrief, TableTagDrink } from '@shared/dining';
import type { Db } from '../db';
import { currentStoreId } from '../lib/store-context';

/**
 * 出品单 k 是手牌开台 tgs（桌 tgd）的：同一次来访、开台期间下的单、送到的是这张桌，或者这次开台转走以前的那张桌
 * （转台以后客人手里的平板还写着旧桌号，再下的单也算）。送到房间的不算
 */
const ofTagTable = (db: Db) => db`
  tgs.kind = 'tag' AND tgs.visit_id = k.visit_id AND k.deliver_to <> '' AND btrim(k.deliver_room) = ''
  AND k.created_at >= tgs.opened_at AND (tgs.closed_at IS NULL OR k.created_at <= tgs.closed_at)
  AND (lower(btrim(tgd.name)) = lower(btrim(k.deliver_to))
    OR EXISTS (SELECT 1 FROM table_session_moves tgm JOIN dining_tables tgf ON tgf.id = tgm.from_table_id
                WHERE tgm.session_id = tgs.id AND lower(btrim(tgf.name)) = lower(btrim(k.deliver_to))))`;

/**
 * 接在 kitchen_items k 后面：tg.id 是这道菜的手牌开台（自助桌的酒水是那次自助开台），tg.name 是那张桌现在的桌名，
 * tg.status 不是 open 的已经清了台；两样都不是的菜都为空
 */
export const tagTableJoin = (db: Db) => db`
  LEFT JOIN LATERAL (
    SELECT tgs.id, tgd.name, tgs.status FROM table_sessions tgs JOIN dining_tables tgd ON tgd.id = tgs.table_id WHERE tgs.id = k.buffet_session_id
    UNION ALL
    (SELECT tgs.id, tgd.name, tgs.status FROM table_sessions tgs JOIN dining_tables tgd ON tgd.id = tgs.table_id
     WHERE k.buffet_session_id IS NULL AND ${ofTagTable(db)} ORDER BY tgs.id DESC LIMIT 1)
  ) tg ON true`;

/** 这次来访开着的手牌开台（一张手牌只开得了一张桌）；没有为 null */
export async function openTagTableOf(db: Db, visitId: number): Promise<{ sessionId: number; name: string; area: string } | null> {
  const [t] = await db<{ sessionId: number; name: string; area: string }[]>`
    SELECT s.id AS session_id, d.name, d.area FROM table_sessions s JOIN dining_tables d ON d.id = s.table_id
    WHERE s.visit_id = ${visitId} AND s.kind = 'tag' AND s.status = 'open' AND s.store_id = ${currentStoreId()} LIMIT 1`;
  return t ? { ...t, sessionId: Number(t.sessionId) } : null;
}

/** 这几次手牌开台点的菜在手牌账单上的明细编号（退了的也在） */
export async function tagTableLineIds(db: Db, sessionId: number): Promise<number[]> {
  const rows = await db<{ id: number }[]>`
    SELECT k.bill_line_id AS id FROM table_sessions tgs JOIN dining_tables tgd ON tgd.id = tgs.table_id JOIN kitchen_items k ON ${ofTagTable(db)}
    WHERE tgs.id = ${sessionId} ORDER BY k.id`;
  return rows.map((r) => Number(r.id));
}

type TagTableStats = Pick<TableSessionBrief, 'amount' | 'lineCount' | 'pendingDishes' | 'oldestWaitingAt' | 'tagCode' | 'tagLeft'>;

/** 桌台看板：手牌开台各点了几道、多少钱（记在手牌上、扣掉优惠的）、还差几份没上、最早一道等了多久；现在是哪张手牌、客人离店没有 */
export async function tagTableStats(db: Db, sessionIds: number[]): Promise<Map<number, TagTableStats>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await db<(TagTableStats & { id: number })[]>`
    SELECT tgs.id, h.code AS tag_code, v.status <> 'open' AS tag_left,
           coalesce(sum(coalesce(ld.final_amount, l.amount)) FILTER (WHERE l.status = 'active'), 0)::bigint AS amount,
           (count(*) FILTER (WHERE l.status = 'active'))::int AS line_count,
           coalesce(sum(k.quantity - k.served_qty) FILTER (WHERE k.status IN ('queued', 'cooking', 'done')), 0)::int AS pending_dishes,
           min(k.created_at) FILTER (WHERE k.status IN ('queued', 'cooking') AND NOT k.hold) AS oldest_waiting_at
    FROM table_sessions tgs JOIN dining_tables tgd ON tgd.id = tgs.table_id JOIN visits v ON v.id = tgs.visit_id JOIN hand_tags h ON h.id = v.tag_id
    LEFT JOIN kitchen_items k ON ${ofTagTable(db)}
    LEFT JOIN bill_lines l ON l.id = k.bill_line_id
    LEFT JOIN LATERAL (SELECT d.final_amount FROM bill_line_discounts d WHERE d.line_id = l.id AND d.status = 'active' ORDER BY d.id DESC LIMIT 1) ld ON true
    WHERE tgs.id IN ${db(sessionIds)} AND tgs.kind = 'tag'
    GROUP BY tgs.id, h.code, v.status`;
  return new Map(rows.map(({ id, amount, ...r }) => [Number(id), { ...r, amount: Number(amount) }]));
}

/** 自助桌这次开台另收费的酒水：记在哪几张手牌上、要付多少、还差几份没上（退了的也在）。转给别人手牌的跟着写现在那张 */
export async function buffetDrinksOf(db: Db, sessionId: number): Promise<TableTagDrink[]> {
  const rows = await db<TableTagDrink[]>`
    SELECT l.id AS line_id, h.code AS tag_code, l.name, l.quantity, coalesce(ld.final_amount, l.amount)::bigint AS amount, l.status,
           (CASE WHEN k.status IN ('queued', 'cooking', 'done') THEN k.quantity - k.served_qty ELSE 0 END)::int AS pending, l.posted_at
      FROM kitchen_items k JOIN bill_lines l ON l.id = k.bill_line_id JOIN visits v ON v.id = k.visit_id JOIN hand_tags h ON h.id = v.tag_id
      LEFT JOIN LATERAL (SELECT d.final_amount FROM bill_line_discounts d WHERE d.line_id = l.id AND d.status = 'active' ORDER BY d.id DESC LIMIT 1) ld ON true
     WHERE k.buffet_session_id = ${sessionId} ORDER BY l.id`;
  return rows.map((r) => ({ ...r, lineId: Number(r.lineId), amount: Number(r.amount), postedAt: new Date(r.postedAt).toISOString() }));
}
