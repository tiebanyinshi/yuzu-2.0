// 回测整改 P07（回测 3-1，docs/YUZU_REQ_V820.md 第 8 节，RT15 起）：房态中心「在用」的房间直接点水吧、果吧。
//   · 下单 = 挂到这间房现在那位客人的手牌账单上（frontdesk/bills.ts 的 postChargesTx，与点单页同一个挂账：只能点进厨房的菜、价格以服务端为准、
//     核对确认时的合计、口味备注与整单备注印在出品单上、扣沽清、出出品单），出品单的「送到哪」写「房 V08」；出品屏、自动打印照旧；
//   · 操作编号按出品口单独成类 room_order_water / room_order_fruit（Codex 安全审查 e1c3203、404eb2f：不与挂账 bill_post 共用，水吧果吧也分开，
//     只有一个出品口下单权限的人确认作废时碰不到别的挂账、另一个出品口的点单）；断网后的「结果待确认」在 /api/room-center/order-ops/:outlet/:key 查回、作废；同一编号原样重提返回第一次的那一单，不会重复挂账；
//   · 只能点这一个出品口、菜品表里「其他包房」勾了的菜（每道菜的出餐位置，SM4、SM27），逐行按出品口核对下单权限（与点单页同一个 assertOrderOutlets）；
//   · 每一单另记 room_orders / room_order_lines（只追加）：哪间房、挂在哪位客人上、出品单号、经办人与时间；撤单就是作废那几行账单明细
//     （/api/frontdesk/lines/:id/void，「退菜：水吧 / 果吧的菜」逐行核对、留审计），这里不另做一套。
// 锁（docs/LOCKING.md「房态点单」）：操作编号 → 房间一行（客房或空间，共享键锁）→ 来访 → 账单 → 沽清 → 出品单（postChargesTx 原来的顺序）→ 最后写 room_orders；
// 房间与客人只读：来访锁住以后再核对一次这间房还是这位客人（PostOptions.toRoom），换了客人整单拒绝。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MAX_DISH_NOTE, diningSlotOf } from '@shared/dining';
import { roomsAllowed } from '@shared/dish-locations';
import { loadDiningOutlets } from './dining-v8139';
import { loadDishLocations } from './dish-locations';
import { MAX_ORDER_NOTE } from '@shared/dining-v8115';
import {
  MAX_ROOM_ORDER_LINES,
  MAX_ROOM_ORDER_QUANTITY,
  ROOM_DINING_HISTORY_DAYS,
  ROOM_ORDER_HISTORY_LIMIT,
  ROOM_ORDER_OUTLET_LABELS,
  ROOM_ORDER_PERMISSIONS,
  ROOM_ORDER_OUTLETS,
  isRoomOrderOutlet,
  parseRoomKey,
  type RoomDiningOrderView,
  type RoomOrderHistory,
  type RoomOrderOutlet,
  type RoomOrderResult,
  type RoomOrderSummary,
  type RoomOrderView,
} from '@shared/room-orders';
import type { FrontdeskOpLookup } from '@shared/frontdesk';
import { ROOM_BUSINESS_TYPE } from '@shared/spaces';
import type { Db } from '../db';
import { guardAny } from '../auth/guard';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { can } from '@shared/permissions';
import { AppError, conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { isFenced } from '../lib/fences';
import { currentStoreId } from '../lib/store-context';
import { parse } from '../lib/validate';
import { assertOrderOutlets } from './dining-order-v8115';
import { DishLineFields, KitchenFlagFields } from './dish-lines';
import { PriceModeFields } from './dish-price-mode';
import { diningMenu } from './dining';
import type { DiningMenu } from '@shared/dining';
import { PostInput, postChargesTx } from './frontdesk/bills';
import { hashRequest, runIdempotent } from './frontdesk/common';
import { freeLineDue } from './frontdesk/index';
import { currentGuestOfSpace, leftRegsDrop, leftRegSql, roomSwitchesOf } from './room-state';

type RoomRef = { spaceId: number } | { roomId: number };

const OrderBody = z.object({
  clientKey: z.uuid('操作编号格式不正确'),
  outlet: z.enum(ROOM_ORDER_OUTLETS, '请选水吧或果吧'),
  lines: z
    .array(
      z.object({
        itemId: z.number().int().positive(),
        quantity: z.number('份数不对').int('份数要是整数').min(1, '份数至少 1').max(MAX_ROOM_ORDER_QUANTITY, `一样最多点 ${MAX_ROOM_ORDER_QUANTITY} 份`),
        note: z.string().trim().max(MAX_DISH_NOTE, `备注最多 ${MAX_DISH_NOTE} 字`).optional(),
        /** 选的做法（冰量、甜度……；必选组要选上），与点单页同一个校验与计价（Codex 审查 90a09c7） */
        methods: DishLineFields.methods,
        /**
         * 店主 2026-12-15（docs/CRM_ROOM_FLOW.md 第 57 节）：康美部在房间里点单改到点单页、照餐饮部在桌台点菜一样点，
         * 加料、套餐换菜、时价 / 称重、等叫 / 加急 / 打包与点单页同一份字段，交给挂账同一个校验与计价；
         * 都不带时与升级前的请求完全相同（幂等摘要不变）。一道菜一个售价（菜品 SKU 表 3d），点单页不再交价格档，这里也不收
         */
        addonOf: DishLineFields.addonOf,
        swaps: DishLineFields.swaps,
        ...PriceModeFields,
        ...KitchenFlagFields,
      }),
    )
    .min(1, '请至少点一样')
    .max(MAX_ROOM_ORDER_LINES, `一次最多点 ${MAX_ROOM_ORDER_LINES} 样`),
  orderNote: z.string().trim().max(MAX_ORDER_NOTE, `整单备注最多 ${MAX_ORDER_NOTE} 字`).optional(),
  /** 店员确认时看到的合计：与服务端按现在的价格算的不一致时拒绝（价格刚改过） */
  expectedTotal: z.number().int().min(0),
  /**
   * 挂到房里的哪一位（来访编号）：点单页的房间点单先问了「挂到哪位客人」（店主 2026-12-15，Codex 审查 ac0ad2d P1），
   * 要是这间房现在的客人，锁住来访以后再核对一次；不带的照旧挂这间房的第一位（房态里就地点的，升级前的请求摘要不变）
   */
  visitId: z.number().int().positive().optional(),
});

// ───────────────────────── 房间与客人 ─────────────────────────

/** 路由上的房间（s12 / r3）：本店的空间或客房；客房业态的空间按客房的房间点（卡片也是按房间出的） */
/** 床位有自定义编号（8.2.37 第三项）的用编号：送餐单、新点单记下的房号与房态卡片一致；已记下的旧单不动 */
async function resolveRoom(db: Db, key: string): Promise<{ ref: RoomRef; code: string }> {
  const ref = parseRoomKey(key);
  if (!ref) throw notFound('房间不存在，请刷新后重试');
  if ('spaceId' in ref) {
    const [sp] = await db<{ code: string; businessType: string }[]>`
      SELECT coalesce(bed_no, code) AS code, business_type FROM spaces WHERE id = ${ref.spaceId} AND store_id = ${currentStoreId()}`;
    if (!sp || sp.businessType === ROOM_BUSINESS_TYPE) throw notFound('房间不存在，请刷新后重试');
    return { ref, code: sp.code };
  }
  const [room] = await db<{ roomNo: string }[]>`SELECT room_no FROM rooms WHERE id = ${ref.roomId} AND store_id = ${currentStoreId()}`;
  if (!room) throw notFound('房间不存在，请刷新后重试');
  return { ref, code: room.roomNo };
}

const switchesOf = roomSwitchesOf;

/** 这间房现在的客人（点单挂在他的手牌上）：空间按 currentGuestOfSpace（开着的使用单、先登记的、最早的钟）；客房取在住的那一张入住单；没人为 null */
async function guestOf(db: Db, ref: RoomRef): Promise<{ visitId: number; tagCode: string } | null> {
  if ('spaceId' in ref) {
    // 店主 2026-12-18（docs/CRM_ROOM_FLOW.md 第 70 节）：维修的房间能手动派进客人，房里有人照常点单（以前维修的房一律当没人）；占用的房间不会有人
    const g = await currentGuestOfSpace(db, ref.spaceId);
    return g ? { visitId: g.visitId, tagCode: g.tagNo } : null;
  }
  const [stay] = await db<{ visitId: number; tagCode: string }[]>`
    SELECT s.visit_id, h.code AS tag_code FROM room_stays s JOIN visits v ON v.id = s.visit_id JOIN hand_tags h ON h.id = v.tag_id
    WHERE s.room_id = ${ref.roomId} AND s.status = 'open' AND v.status = 'open' ORDER BY s.id LIMIT 1`;
  return stay ? { visitId: Number(stay.visitId), tagCode: stay.tagCode } : null;
}

/** 这间房里现在的几位客人（卡片上的单数与金额只算他们的）：空间是登记、钟、使用单上的全部在店来访（使用单开单那位与房里登记着的客人，店主 2026-12-20）（轰趴房、休息大厅的床位上钟都下了的登记不算，leftRegSql）；客房是在住的入住单 */
export async function currentVisitIds(db: Db, ref: RoomRef): Promise<number[]> {
  const drop = 'spaceId' in ref && (await leftRegsDrop(db, ref.spaceId));
  const rows =
    'spaceId' in ref
      ? await db<{ visitId: number }[]>`
          SELECT g.visit_id FROM (
            SELECT r.visit_id FROM room_registrations r WHERE r.space_id = ${ref.spaceId} AND r.status = 'open' ${drop ? db`AND NOT ${leftRegSql(db)}` : db``}
            UNION SELECT visit_id FROM technician_sessions WHERE space_id = ${ref.spaceId} AND status IN ('waiting', 'serving')
            UNION SELECT u.visit_id FROM space_usages u WHERE u.space_id = ${ref.spaceId} AND u.status = 'open'
              AND NOT EXISTS (SELECT 1 FROM space_usage_guests x WHERE x.usage_id = u.id)
            UNION SELECT g.visit_id FROM space_usage_guests g JOIN space_usages u ON u.id = g.usage_id
              WHERE u.space_id = ${ref.spaceId} AND u.status = 'open' AND g.left_at IS NULL
          ) g JOIN visits v ON v.id = g.visit_id WHERE v.status = 'open'`
      : await db<{ visitId: number }[]>`
          SELECT s.visit_id FROM room_stays s JOIN visits v ON v.id = s.visit_id WHERE s.room_id = ${ref.roomId} AND s.status = 'open' AND v.status = 'open'`;
  return [...new Set(rows.map((r) => Number(r.visitId)))];
}

// ───────────────────────── 配置 ─────────────────────────

/**
 * 房态点单面板的菜单（Codex 审查 4eef781）：只要水吧或果吧的下单权限就能读（平板、康美部不一定有点单页的菜单权限），
 * 只给这个账号能下单的出品口、门店配置里能点的分类；做法、加料、套餐内容与点单页同一份
 */
async function roomOrderMenu(db: Db, deps: Deps, actor: Actor): Promise<DiningMenu> {
  const [menu, locations] = await Promise.all([diningMenu(db, deps), loadDishLocations(db)]);
  const dishes = menu.dishes.filter((d) => {
    if (!isRoomOrderOutlet(d.outlet) || !can(actor, ROOM_ORDER_PERMISSIONS[d.outlet])) return false;
    // 菜品 SKU 表第 2 批（SM28）：看菜品表「其他包房」那一列（SM4、SM27）
    return roomsAllowed(locations.get(d.id), d.outlet);
  });
  return { ...menu, dishes };
}

// ───────────────────────── 下单 ─────────────────────────

/** 逐行核对：都在这一个出品口、「其他包房」都勾了、都进厨房（不在这里的整单拒绝，写明哪几样） */
async function assertRoomOrderItems(db: Db, outlet: RoomOrderOutlet, itemIds: number[]) {
  const ids = [...new Set(itemIds)];
  const rows = await db<{ id: number; name: string; category: string; diningOutlet: string | null; diningGroup: string; stationName: string | null }[]>`
    SELECT i.id, i.name, i.category, i.dining_outlet, i.dining_group, s.name AS station_name
    FROM service_items i LEFT JOIN kitchen_stations s ON s.id = i.station_id WHERE i.id IN ${db(ids)}`;
  if (rows.length !== ids.length) throw unprocessable('ITEM_NOT_FOUND', '有菜已经停用或删除，请刷新后重新点');
  const locations = await loadDishLocations(db);
  const wrong: string[] = [];
  const blocked: { id: number; name: string }[] = [];
  const slots = await loadDiningOutlets(db);
  for (const r of rows) {
    if (r.stationName === null) {
      wrong.push(r.name);
      continue;
    }
    const slot = diningSlotOf({ outlet: r.diningOutlet, group: r.diningGroup, category: r.category, stationName: r.stationName }, slots);
    if (slot.outlet !== outlet) wrong.push(r.name);
    else if (!roomsAllowed(locations.get(Number(r.id)), slot.outlet)) blocked.push({ id: Number(r.id), name: r.name });
  }
  if (wrong.length) {
    throw unprocessable('ROOM_ORDER_OUTLET', `${wrong.map((n) => `「${n}」`).join('')}不是${ROOM_ORDER_OUTLET_LABELS[outlet]}的，请在对应的页签里点`);
  }
  if (blocked.length) {
    throw new AppError(403, 'ROOM_ORDER_CATEGORY', `${blocked.map((b) => `「${b.name}」`).join('')}在房间里不能点（菜品表里「其他包房」没勾），请删掉或到点单页点`, {
      items: blocked.map((b) => b.name),
      itemIds: blocked.map((b) => b.id),
    });
  }
}

/** 这个出品口的房态点单记成哪一类操作编号 */
const opTypeOf = (outlet: RoomOrderOutlet) => (outlet === 'water' ? 'room_order_water' : 'room_order_fruit') as 'room_order_water' | 'room_order_fruit';

export async function placeRoomOrder(deps: Deps, roomKey: string, raw: unknown, ctx: OpContext): Promise<RoomOrderResult> {
  const { ref, code } = await resolveRoom(deps.sql, roomKey);
  const body = parse(OrderBody, raw);
  const { clientKey: key, ...payload } = body;
  // 摘要只算提交上来的（哪间房、出品口、点了什么、备注、合计），不算查出来的客人：生效了但回复丢了以后客人换了，原样重提照样认得出是同一笔
  const requestHash = hashRequest({ roomOrder: roomKey, ...payload });
  const input = parse(PostInput, {
    clientKey: key,
    // 带了什么交什么：挂账（PostInput）再校验一遍、按同一套规则计价；没带的不写进去（升级前的请求照旧）
    lines: body.lines.map((l) => Object.fromEntries(Object.entries(l).filter(([, v]) => v !== undefined && v !== ''))),
    customLines: [],
    expectedTotal: body.expectedTotal,
    ...(body.orderNote ? { orderNote: body.orderNote } : {}),
  });
  const r = await runIdempotent(deps, { key, opType: opTypeOf(body.outlet), requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    // 先锁房间一行（共享键锁，room_orders 的外键要的就是它），再进挂账去锁来访：与客房退房（入住单 → 客房 → 来访）、
    // 钟房换房间（空间一行 → …）同一个先后，不会出现我拿着来访等房间、对方拿着房间等来访（Codex 审查 90a09c7）
    if ('roomId' in ref) await tx`SELECT id FROM rooms WHERE id = ${ref.roomId} FOR KEY SHARE`;
    else await tx`SELECT id FROM spaces WHERE id = ${ref.spaceId} FOR KEY SHARE`;
    const guest = await guestOf(tx, ref);
    if (!guest) throw conflict('ROOM_NOT_IN_USE', `${code} 现在不是在用（没有客人、已退房或在维修），不能点单，请刷新`);
    // 点单页选了房里的哪一位：要在这间房现在的客人里（换了房、离了店的拒绝，不挂到别人账上）
    const picked = body.visitId;
    const inRoom = async (t: Db) => picked === undefined || (await currentVisitIds(t, ref)).includes(picked);
    const notInRoom = () => conflict('ROOM_GUEST_CHANGED', `${code} 里已经没有这位客人了（换了房或离店），请刷新后重新点`);
    if (!(await inRoom(tx))) throw notInRoom();
    const visitId = picked ?? guest.visitId;
    // 8.2.37 第六项：房型 / 单间关了这个出品口的，不能下新单（已挂未结的照常结账）
    if (!(await switchesOf(tx, ref)).includes(body.outlet)) {
      throw conflict('ROOM_ORDER_CLOSED', `${code} 没有开放${ROOM_ORDER_OUTLET_LABELS[body.outlet]}点单（后台「房型配置」里的点单开关），请刷新`);
    }
    await assertRoomOrderItems(
      tx,
      body.outlet,
      body.lines.map((l) => l.itemId),
    );
    await assertOrderOutlets(
      tx,
      ctx.actor,
      body.lines.map((l) => l.itemId),
    );
    const posted = await postChargesTx(
      tx,
      deps,
      visitId,
      input,
      { key, requestHash, backfill: null, opType: opTypeOf(body.outlet) },
      { ...ctx, at },
      {
        dining: { onlyKitchen: true },
        // 来访锁住以后再核对一次：这间房还是这位客人（选了哪一位的，那一位还在这间房）
        toRoom: async (t) => {
          const again = await guestOf(t, ref);
          if (!again || (picked === undefined && again.visitId !== guest.visitId)) throw conflict('ROOM_GUEST_CHANGED', `${code} 刚刚换了客人或退了房，请刷新后重新点`);
          if (!(await inRoom(t))) throw notInRoom();
          return `房 ${code}`;
        },
      },
    );
    const [order] = await tx<{ id: number }[]>`
      INSERT INTO room_orders (op_key, space_id, room_id, room_code, visit_id, outlet, order_no, note, total_cents, staff_id, created_at)
      VALUES (${key}, ${'spaceId' in ref ? ref.spaceId : null}, ${'roomId' in ref ? ref.roomId : null}, ${code}, ${visitId}, ${body.outlet},
              ${posted.orderNo}, ${body.orderNote ?? ''}, ${posted.total}, ${ctx.actor.id}, ${at})
      RETURNING id`;
    await tx`INSERT INTO room_order_lines (room_order_id, bill_line_id) SELECT ${order!.id}, unnest(${posted.lines.map((l) => l.lineId)}::bigint[])`;
    return visitId;
  });
  const [order] = await loadOrders(deps.sql, { opKey: key });
  // 同一编号已经用在别的挂账上（不是从房态点的）：findKey 按摘要已拦下；这里兜底
  if (!order) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一笔不同的业务，请刷新页面后重新发起');
  return { order, replayed: r.replayed };
}

// ───────────────────────── 查看 ─────────────────────────

type OrderFilter = { opKey: string } | { ref: RoomRef; limit: number };

async function loadOrders(db: Db, f: OrderFilter): Promise<RoomOrderView[]> {
  const where =
    'opKey' in f
      ? db`o.op_key = ${f.opKey}`
      : 'spaceId' in f.ref
        ? db`o.space_id = ${f.ref.spaceId} AND o.store_id = ${currentStoreId()}`
        : db`o.room_id = ${f.ref.roomId} AND o.store_id = ${currentStoreId()}`;
  const limit = 'opKey' in f ? 1 : f.limit;
  const orders = await db<
    {
      id: number;
      roomCode: string;
      outlet: string;
      orderNo: string | null;
      tagCode: string;
      visitOpen: boolean;
      note: string;
      totalCents: number;
      staffUsername: string;
      staffName: string;
      createdAt: string;
    }[]
  >`
    SELECT o.id, o.room_code, o.outlet, o.order_no, h.code AS tag_code, v.status = 'open' AS visit_open, o.note, o.total_cents,
           s.username AS staff_username, s.display_name AS staff_name, o.created_at
    FROM room_orders o JOIN visits v ON v.id = o.visit_id JOIN hand_tags h ON h.id = v.tag_id JOIN staff s ON s.id = o.staff_id
    WHERE ${where} ORDER BY o.id DESC LIMIT ${limit}`;
  if (orders.length === 0) return [];
  const lines = await db<
    {
      orderId: number;
      lineId: number;
      name: string;
      quantity: number;
      unitPrice: number;
      amount: number;
      freeFruit: boolean;
      due: number;
      note: string | null;
      status: string;
      voidReason: string | null;
      voidedByName: string | null;
      voidedAt: string | null;
    }[]
  >`
    SELECT ol.room_order_id AS order_id, l.id AS line_id, l.name, l.quantity, l.unit_price, l.amount,
           EXISTS (SELECT 1 FROM bill_line_discounts d
                    WHERE d.line_id = l.id AND d.status = 'active' AND d.rule = 'buffet' AND d.reason = '免费水果') AS free_fruit,
           coalesce(${freeLineDue(db, db`l.id`)}, l.amount)::int AS due,
           k.note, l.status, l.void_reason,
           vs.display_name AS voided_by_name, l.voided_at
    FROM room_order_lines ol JOIN bill_lines l ON l.id = ol.bill_line_id
    LEFT JOIN kitchen_items k ON k.bill_line_id = l.id
    LEFT JOIN staff vs ON vs.id = l.voided_by
    WHERE ol.room_order_id IN ${db(orders.map((o) => o.id))} ORDER BY l.id`;
  return orders.map((o) => {
    const mine = lines.filter((l) => Number(l.orderId) === Number(o.id));
    const netOf = (l: (typeof mine)[number]) => (l.freeFruit ? 0 : l.amount);
    const freeSum = mine.filter((l) => l.freeFruit).reduce((n, l) => n + l.amount, 0);
    const postedNet = Math.max(0, o.totalCents - freeSum);
    const live = mine.filter((l) => l.status !== 'voided');
    return {
      id: Number(o.id),
      roomCode: o.roomCode,
      outlet: isRoomOrderOutlet(o.outlet) ? o.outlet : 'water',
      orderNo: o.orderNo,
      tagCode: o.tagCode,
      visitOpen: o.visitOpen,
      note: o.note,
      postedTotal: postedNet,
      total: live.reduce((n, l) => n + netOf(l), 0),
      // 与点菜单同一条（freeLineDue）：水吧赠的那一杯、免费的水果不收；一行两瓶只赠一瓶的也数得出来
      due: live.reduce((n, l) => n + l.due, 0),
      freeQty: live.reduce((n, l) => n + (l.unitPrice > 0 ? Math.round((l.amount - l.due) / l.unitPrice) : 0), 0),
      staffUsername: o.staffUsername,
      staffName: o.staffName,
      createdAt: o.createdAt,
      lines: mine.map((l) => ({
        lineId: Number(l.lineId),
        name: l.name,
        quantity: l.quantity,
        unitPrice: l.freeFruit ? 0 : l.unitPrice,
        amount: netOf(l),
        note: l.note ?? '',
        status: l.status === 'voided' ? 'voided' : 'posted',
        voidReason: l.voidReason,
        voidedByName: l.voidedByName,
        voidedAt: l.voidedAt,
      })),
    };
  });
}

/** 免费水果（自助餐）那一行客人不付钱，算进房间的合计时按 0（与房态点单同一个口径） */
const freeFruitSql = (db: Db) => db`EXISTS (SELECT 1 FROM bill_line_discounts d WHERE d.line_id = l.id AND d.status = 'active' AND d.rule = 'buffet' AND d.reason = '免费水果')`;

/**
 * 点单页下的、送到这间房的单子（试营业前排查 2026-12-31）：康美部从房间点餐饮走的是点单页（RF98），只出一张写着「房 X」的出品单、不进 room_orders，
 * 这间房的点单记录里就没有它，客人问「点的菜呢」时查不到。这里照出品单读出来，只看不改：账、出品、退菜都还是点单页的。
 * 客房「送到客房」写的是「客房 X」，也算；房态点单出的那几行（room_order_lines）不重复列
 */
async function loadRoomDining(db: Db, ref: RoomRef, code: string): Promise<RoomDiningOrderView[]> {
  const rows = await db<
    {
      orderNo: string;
      tagCode: string;
      visitOpen: boolean;
      staffName: string;
      createdAt: string;
      lineId: number;
      name: string;
      quantity: number;
      unitPrice: number;
      amount: number;
      freeFruit: boolean;
      note: string;
      status: string;
      voidReason: string | null;
      voidedByName: string | null;
      voidedAt: string | null;
    }[]
  >`
    SELECT k.order_no, h.code AS tag_code, v.status = 'open' AS visit_open, s.display_name AS staff_name, k.created_at,
           l.id AS line_id, l.name, l.quantity, l.unit_price, l.amount, ${freeFruitSql(db)} AS free_fruit, k.note, l.status, l.void_reason,
           vs.display_name AS voided_by_name, l.voided_at
    FROM kitchen_items k JOIN bill_lines l ON l.id = k.bill_line_id JOIN visits v ON v.id = k.visit_id JOIN hand_tags h ON h.id = v.tag_id
    JOIN staff s ON s.id = k.created_by LEFT JOIN staff vs ON vs.id = l.voided_by
    WHERE k.store_id = ${currentStoreId()} AND k.business_date > (SELECT max(business_date) FROM kitchen_items WHERE store_id = ${currentStoreId()}) - ${ROOM_DINING_HISTORY_DAYS}::int
      AND (k.deliver_room = ${code}${'roomId' in ref ? db` OR k.deliver_to = ${`客房 ${code}`}` : db``})
      AND NOT EXISTS (SELECT 1 FROM room_order_lines ol WHERE ol.bill_line_id = l.id)
    ORDER BY k.id DESC`;
  const out = new Map<string, RoomDiningOrderView>();
  for (const r of rows) {
    const o = out.get(r.orderNo) ?? { orderNo: r.orderNo, tagCode: r.tagCode, visitOpen: r.visitOpen, total: 0, staffName: r.staffName, createdAt: r.createdAt, lines: [] };
    const amount = r.freeFruit ? 0 : r.amount;
    const voided = r.status === 'voided';
    if (!voided) o.total += amount;
    // 按编号倒着取的（新的一单在前），一单里的几样放回下单的先后
    o.lines.unshift({
      lineId: Number(r.lineId),
      name: r.name,
      quantity: r.quantity,
      unitPrice: r.freeFruit ? 0 : r.unitPrice,
      amount,
      note: r.note,
      status: voided ? 'voided' : 'posted',
      voidReason: r.voidReason,
      voidedByName: r.voidedByName,
      voidedAt: r.voidedAt,
    });
    out.set(r.orderNo, o);
  }
  return [...out.values()].slice(0, ROOM_ORDER_HISTORY_LIMIT);
}

/** 一间房的点单记录：最近的在前；current 是现在房里的客人点的（卡片上那两个数） */
export async function roomOrderHistory(db: Db, roomKey: string): Promise<RoomOrderHistory> {
  const { ref, code } = await resolveRoom(db, roomKey);
  const orders = await loadOrders(db, { ref, limit: ROOM_ORDER_HISTORY_LIMIT + 1 });
  const dining = await loadRoomDining(db, ref, code);
  const visits = await currentVisitIds(db, ref);
  const sums = await roomOrderSums(db, visits);
  const current: RoomOrderSummary = { count: 0, amount: 0 };
  for (const s of sums.values()) {
    current.count += s.count;
    current.amount += s.amount;
  }
  return { roomKey, roomCode: code, current, orders: orders.slice(0, ROOM_ORDER_HISTORY_LIMIT), dining, limit: ROOM_ORDER_HISTORY_LIMIT, truncated: orders.length > ROOM_ORDER_HISTORY_LIMIT };
}

/**
 * 几位在店客人在房里点的单：按来访合计（还有没退的行的单数、没退的金额）。房态中心看板给每间房的卡片按房里现在的客人加起来。
 * 从房态点的，加上点单页送到房间的（餐饮走点单页，2026-12-31）；只算还在店的来访；退光了的单不算一单
 */
export async function roomOrderSums(db: Db, visitIds: number[]): Promise<Map<number, RoomOrderSummary>> {
  const ids = [...new Set(visitIds)];
  if (ids.length === 0) return new Map();
  const rows = await db<{ visitId: number; count: number; amount: number }[]>`
    SELECT x.visit_id, count(DISTINCT x.order_ref)::int AS count, coalesce(sum(CASE WHEN ${freeFruitSql(db)} THEN 0 ELSE l.amount END), 0)::int AS amount
    FROM (
      SELECT o.visit_id, 'R' || o.id AS order_ref, ol.bill_line_id
      FROM room_orders o JOIN room_order_lines ol ON ol.room_order_id = o.id
      WHERE o.visit_id IN ${db(ids)} AND o.store_id = ${currentStoreId()}
      UNION ALL
      SELECT k.visit_id, 'K' || k.order_no, k.bill_line_id
      FROM kitchen_items k
      WHERE k.visit_id IN ${db(ids)} AND k.store_id = ${currentStoreId()} AND (k.deliver_room <> '' OR k.deliver_to LIKE '客房 %')
        AND NOT EXISTS (SELECT 1 FROM room_order_lines ol WHERE ol.bill_line_id = k.bill_line_id)
    ) x JOIN bill_lines l ON l.id = x.bill_line_id
    WHERE l.status <> 'voided'
    GROUP BY x.visit_id`;
  return new Map(rows.map((r) => [Number(r.visitId), { count: r.count, amount: r.amount }]));
}

// ───────────────────────── 路由 ─────────────────────────

export function registerRoomOrderRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  // 点：有水吧或果吧的下单权限（逐行再按出品口核对）；看记录：能点的、能看房态的
  const order = guardAny('dining.orderWater', 'dining.orderFruit');
  const read = guardAny(
    'dining.orderRestaurant',
    'dining.orderRestaurantDrinks',
    'dining.orderWater',
    'dining.orderFruit',
    'room.operate',
    'technician.dispatch',
    'frontdesk.checkout',
    'room.session',
    'room.dispatch',
  );
  const roomKey = (req: { params: unknown }) => parse(z.object({ id: z.string().max(24) }), req.params).id;

  app.get('/api/room-center/order-menu', { preHandler: order }, async (req) => roomOrderMenu(sql, deps, req.actor));

  // 「结果待确认」的查回与确认作废：按出品口——只认这个出品口的房态点单编号，要这个出品口的下单权限（Codex 安全审查 404eb2f）；
  // 别的业务、另一个出品口的编号只答「没查到」、不作废；查回只说生效没生效、记在哪次来访上
  const OpParams = z.object({ outlet: z.enum(ROOM_ORDER_OUTLETS, '出品口不对'), key: z.uuid('操作编号格式不正确') });
  const opParams = (req: { params: unknown; actor: Actor }) => {
    const p = parse(OpParams, req.params);
    if (!can(req.actor, ROOM_ORDER_PERMISSIONS[p.outlet])) throw forbidden(`你的岗位不能在${ROOM_ORDER_OUTLET_LABELS[p.outlet]}下单，也不能处理它的待确认点单`);
    return p;
  };
  app.get('/api/room-center/order-ops/:outlet/:key', { preHandler: order }, async (req) => {
    const { outlet, key } = opParams(req);
    return lookupOutletOp(key, outlet);
  });
  app.post('/api/room-center/order-ops/:outlet/:key/abandon', { preHandler: order }, async (req) => {
    const { outlet, key } = opParams(req);
    const { abandonFrontdeskOp } = await import('./frontdesk/visits');
    // 编号已经有结果（不管是哪一类）：不作废，只按查回答（只有这个出品口的房态点单才答「生效了」）
    const [existing] = await sql`SELECT 1 FROM idempotency_keys WHERE key = ${key}`;
    if (existing) return lookupOutletOp(key, outlet);
    let done: FrontdeskOpLookup;
    try {
      done = (await abandonFrontdeskOp(deps, key, opTypeOf(outlet), ctxOf(req))) as FrontdeskOpLookup;
    } catch (e) {
      // 编号刚好被别的业务用上（不是前台那几类）：不说是哪一类，照「没查到」答
      if (e instanceof AppError && e.code === 'IDEMPOTENCY_CONFLICT') return lookupOutletOp(key, outlet);
      throw e;
    }
    // 作废时编号刚好有了结果（原请求先写了编号）：同样只按查回答（Codex 审查 0995112、1e30017）
    return done.found ? lookupOutletOp(key, outlet) : done;
  });
  /**
   * 查回：只读一次编号（Codex 审查 1e30017），在同一次读取里核对它是这个出品口的房态点单才答「生效了」、记在哪次来访上；
   * 别的业务、另一个出品口的一律「没查到」。还没有结果的看有没有这个出品口这一类的作废登记
   */
  async function lookupOutletOp(key: string, outlet: RoomOrderOutlet): Promise<FrontdeskOpLookup> {
    const [row] = await sql<{ opType: string; refId: number }[]>`SELECT op_type, ref_id FROM idempotency_keys WHERE key = ${key}`;
    if (!row) return { found: false, abandoned: await isFenced(sql, key, [opTypeOf(outlet)]) };
    if (row.opType !== opTypeOf(outlet)) return { found: false, abandoned: false };
    return { found: true, type: 'room_order', visitId: Number(row.refId) };
  }
  app.get('/api/room-center/rooms/:id/orders', { preHandler: read }, async (req) => roomOrderHistory(sql, roomKey(req)));
  app.post('/api/room-center/rooms/:id/orders', { preHandler: order }, async (req) => placeRoomOrder(deps, roomKey(req), req.body, ctxOf(req)));

  // 菜单配置第 1 批（MC24）：这张卡在「餐饮设置」页上，只开了「餐饮设置」的人看得到（只读，卡上写「只有店主能改」）；改照旧只有店主
}
