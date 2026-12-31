// 8.1.7 点菜单（小票可视化，docs/DINING_V817.md 第 6 节，PENDING_DECISIONS.md CF8、CF9）：
// 一桌（开台）或一位手牌客人（来访）点过的餐饮明细，按每次下单分段（同一张出品单号；不进厨房的按同一次挂账），
// 每道菜标已上 / 未上 / 制作中 / 已出餐 / 已退。只读，不加锁；已经结账、撤台、离店的也能看。
// 8.1.15（块 B3）：每次下单一段的整单备注、送达房号（出品单上记的）。

import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import {
  diningOutletsOf,
  diningSlotOf,
  receiptLineState,
  servedTrackedFor,
  type DiningGroupSummary,
  type DiningReceipt,
  type DiningReceiptLine,
  type DiningReceiptOrder,
  type KitchenStatus,
} from '@shared/dining';
import type { DishPart } from '@shared/dishes';
import type { Db } from '../db';
import type { Deps } from '../lib/context';
import { notFound } from '../lib/errors';
import { parse } from '../lib/validate';
import { guardAny } from '../auth/guard';
import { currentStoreId } from '../lib/store-context';
import { loadDiningRules } from './dining';
import { tagTableLineIds } from './tag-tables';

const ReceiptQuery = z
  .object({
    session: z.coerce.number().int().positive().optional(),
    visit: z.coerce.number().int().positive().optional(),
  })
  .refine((q) => (q.session === undefined) !== (q.visit === undefined), '请指定一桌（session）或一位手牌客人（visit）');

interface Head {
  id: number;
  title: string;
  zone: string;
  guest: string;
  guests: number | null;
  openedAt: string;
  closed: boolean;
  billId: number;
}

interface LineRow {
  billLineId: number;
  name: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  status: 'active' | 'voided';
  postedAt: string;
  postKey: string | null;
  postedByName: string;
  category: string | null;
  diningOutlet: string | null;
  diningGroup: string | null;
  stationName: string | null;
  kitchenStatus: KitchenStatus | null;
  note: string | null;
  parts: DishPart[] | null;
  orderNo: string | null;
  orderNote: string | null;
  deliverRoom: string | null;
}

export async function diningReceipt(db: Db, q: { session?: number; visit?: number }): Promise<DiningReceipt> {
  const rules = await loadDiningRules(db);
  let head: Head | undefined;
  if (q.session !== undefined) {
    [head] = await db<Head[]>`
      SELECT s.id, t.name AS title, t.area AS zone, coalesce(m.name, nullif(s.guest_label, ''), '散客') AS guest, s.guests,
             s.opened_at, s.status <> 'open' AS closed, s.bill_id
      FROM table_sessions s JOIN dining_tables t ON t.id = s.table_id LEFT JOIN members m ON m.id = s.member_id
      WHERE s.id = ${q.session} AND s.store_id = ${currentStoreId()}`;
    if (!head) throw notFound('开台记录不存在');
  } else {
    [head] = await db<Head[]>`
      SELECT v.id, h.code AS title, '' AS zone, coalesce(m.name, nullif(v.guest_label, ''), '散客') AS guest, NULL::int AS guests,
             v.checked_in_at AS opened_at, v.status <> 'open' AS closed, v.bill_id
      FROM visits v JOIN hand_tags h ON h.id = v.tag_id JOIN bills b ON b.id = v.bill_id AND b.store_id = ${currentStoreId()}
      LEFT JOIN members m ON m.id = v.member_id
      WHERE v.id = ${q.visit!}`;
    if (!head) throw notFound('这位客人的来访记录不存在');
  }

  // 平板刷手牌开的台：桌台账单是空的，点菜单列这一桌记在手牌上的菜（试营业前排查，2026-12-31）
  const tagLines = q.session !== undefined ? await tagTableLineIds(db, q.session) : [];
  const rows = await db<LineRow[]>`
    SELECT l.id AS bill_line_id, l.name, l.quantity,
           CASE WHEN EXISTS (SELECT 1 FROM bill_line_discounts d WHERE d.line_id = l.id AND d.status = 'active' AND d.rule = 'buffet' AND d.reason = '免费水果')
                THEN 0::bigint ELSE l.unit_price END AS unit_price,
           CASE WHEN EXISTS (SELECT 1 FROM bill_line_discounts d WHERE d.line_id = l.id AND d.status = 'active' AND d.rule = 'buffet' AND d.reason = '免费水果')
                THEN 0::bigint ELSE l.amount END AS amount,
           l.status, l.posted_at, l.post_key, p.display_name AS posted_by_name,
           si.category, CASE WHEN l.item_id IS NULL THEN kst.outlet ELSE si.dining_outlet END AS dining_outlet, si.dining_group, CASE WHEN l.item_id IS NULL THEN kst.name ELSE ks.name END AS station_name,
           k.status AS kitchen_status, k.note, k.parts, k.order_no, k.order_note, k.deliver_room
    FROM bill_lines l JOIN staff p ON p.id = l.posted_by
    LEFT JOIN service_items si ON si.id = l.item_id LEFT JOIN kitchen_stations ks ON ks.id = si.station_id
    LEFT JOIN kitchen_items k ON k.bill_line_id = l.id LEFT JOIN kitchen_stations kst ON kst.id = k.station_id
    WHERE (l.bill_id = ${head.billId} ${tagLines.length ? db`OR l.id IN ${db(tagLines)}` : db``}) AND l.source = 'dining'
    ORDER BY l.posted_at, l.id`;

  // 每次下单一段：同一张出品单号；没有出品单的按同一次挂账（操作编号），再没有就一条一段
  const groups = new Map<string, { orderNo: string | null; postedAt: string; postedByName: string; lines: DiningReceiptLine[]; orderNote: string; deliverRoom: string }>();
  for (const r of rows) {
    const key = r.orderNo ? `o:${r.orderNo}` : r.postKey ? `k:${r.postKey}` : `l:${r.billLineId}`;
    const slot = diningSlotOf({ outlet: r.diningOutlet, group: r.diningGroup, category: r.category, stationName: r.stationName }, diningOutletsOf(rules));
    const line: DiningReceiptLine = {
      billLineId: Number(r.billLineId),
      name: r.name,
      outlet: slot.outlet,
      group: slot.group,
      quantity: r.quantity,
      unitPrice: Number(r.unitPrice),
      amount: Number(r.amount),
      note: r.note ?? '',
      parts: r.parts ?? [],
      kitchenStatus: r.kitchenStatus,
      // 水吧、果吧做好了是「待取餐」，客人取走才算已上（水吧功能变更需求第 2 条）
      state: receiptLineState(r.status, r.kitchenStatus, servedTrackedFor(slot.outlet, rules.trackServed)),
    };
    const g = groups.get(key);
    if (g) g.lines.push(line);
    else
      groups.set(key, {
        orderNo: r.orderNo,
        postedAt: new Date(r.postedAt).toISOString(),
        postedByName: r.postedByName,
        lines: [line],
        orderNote: r.orderNote ?? '',
        deliverRoom: r.deliverRoom ?? '',
      });
  }
  // 水吧取餐号（8.2.19）：这几单有的带上号与查进度的编号
  const orderNos = [...groups.values()].flatMap((g) => (g.orderNo ? [g.orderNo] : []));
  const pickups = orderNos.length
    ? new Map(
        (await db<{ orderNo: string; pickupNo: number; token: string }[]>`SELECT order_no, pickup_no, token FROM pickup_tickets WHERE order_no IN ${db(orderNos)}`).map((p) => [
          p.orderNo,
          { no: Number(p.pickupNo), token: p.token },
        ]),
      )
    : new Map<string, { no: number; token: string }>();
  const orders: DiningReceiptOrder[] = [...groups.values()]
    .sort((a, b) => a.postedAt.localeCompare(b.postedAt))
    .map((g, i) => ({ seq: i + 1, ...g, pickup: (g.orderNo && pickups.get(g.orderNo)) || null }));

  const all = orders.flatMap((o) => o.lines);
  const sum = (list: DiningReceiptLine[]) => list.reduce((n, l) => n + l.quantity, 0);
  const active = all.filter((l) => l.state !== 'voided');
  return {
    kind: q.session !== undefined ? 'table' : 'tag',
    id: Number(head.id),
    title: head.title,
    zone: head.zone,
    guest: head.guest,
    guests: head.guests,
    openedAt: new Date(head.openedAt).toISOString(),
    closed: head.closed,
    serverTime: new Date().toISOString(),
    trackServed: rules.trackServed,
    orders,
    totals: {
      quantity: sum(active),
      served: sum(active.filter((l) => l.state === 'served')),
      waiting: sum(active.filter((l) => l.state !== 'served')),
      voided: sum(all.filter((l) => l.state === 'voided')),
      amount: active.reduce((n, l) => n + l.amount, 0),
    },
  };
}

/**
 * 同组客人的点单汇总（福田店 CY-01）：这位客人所在的同行组里每位客人（撤销的来访不算）的点菜单，退掉的不算，一屏看全组的单价、份数与合计。
 * 只读、不加锁；用的就是点菜单的读法（每位客人一份），合计按有效的明细算
 */
export async function diningGroupSummary(db: Db, visitId: number): Promise<DiningGroupSummary> {
  const [v] = await db<{ groupId: number | null }[]>`SELECT group_id FROM visits WHERE id = ${visitId} AND store_id = ${currentStoreId()}`;
  if (!v) throw notFound('这位客人的来访记录不存在');
  const ids = v.groupId
    ? (await db<{ id: number }[]>`SELECT id FROM visits WHERE group_id = ${v.groupId} AND status <> 'cancelled' AND store_id = ${currentStoreId()} ORDER BY id`).map((r) => Number(r.id))
    : [visitId];
  const members: DiningGroupSummary['members'] = [];
  for (const id of ids) {
    const r = await diningReceipt(db, { visit: id });
    const lines = r.orders.flatMap((o) => o.lines).filter((l) => l.state !== 'voided');
    members.push({
      visitId: id,
      tagCode: r.title,
      guest: r.guest,
      closed: r.closed,
      lines: lines.map((l) => ({ billLineId: l.billLineId, name: l.name, unitPrice: l.unitPrice, quantity: l.quantity, amount: l.amount, state: l.state })),
      quantity: lines.reduce((n, l) => n + l.quantity, 0),
      amount: lines.reduce((n, l) => n + l.amount, 0),
    });
  }
  return {
    groupId: v.groupId === null ? null : Number(v.groupId),
    members,
    quantity: members.reduce((n, m) => n + m.quantity, 0),
    amount: members.reduce((n, m) => n + m.amount, 0),
  };
}

export function registerDiningReceiptRoutes(app: FastifyInstance, deps: Deps) {
  // 与桌台详情、点单相同的岗位：点单的、结账的
  app.get('/api/dining/receipt', { preHandler: guardAny('dining.order', 'frontdesk.checkout') }, async (req) => diningReceipt(deps.sql, parse(ReceiptQuery, req.query)));
  // 同组客人的点单汇总（福田店 CY-01）：与点菜单同一批岗位
  app.get('/api/dining/group', { preHandler: guardAny('dining.order', 'frontdesk.checkout') }, async (req) =>
    diningGroupSummary(deps.sql, parse(z.object({ visit: z.coerce.number().int().positive('请指定一位手牌客人') }), req.query).visit),
  );
}
