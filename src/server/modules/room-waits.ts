// 项目配可用房型与房间号、排队等房（1206-05，店主 2026-12-06《1206 需求》第 5 条；RE05；设计见 docs/ROOM_WAITS.md）：
//   · 登记时核对：项目配了可用房型 / 房间的，只能登记进这些房间（ROOM_NOT_FOR_ITEM）；房间留给了排队的别的客人的，
//     登记、安排休息、换房都进不来（ROOM_HELD）；进了留给自己的房间、或登记了排队时要做的项目，这一位的排队就结束了（done）；
//   · 排队：没有能做的空房时前台点「排队」（带操作编号，同一编号原样重提返回同一行）；一位客人同时只排一个；
//   · 留房（settleRoomWaits）：房间空出来（清洁完成、大厅床位下钟以后，以及每分钟）按排队先后把空房留给项目对得上、排最前的那位，
//     房态中心提醒前台去安排；技师照旧由前台 / 钟房派。留着的房间不空了（维修、有人用了）放回排队；客人结账离店的从队里拿掉（left）。
//     只记排队与留房，不挂账、不派钟、不改房态行（房间状态照旧由事实推出，看板上「空闲」的房间多一行「留给 H012」）。
// 加锁顺序（docs/LOCKING.md「房态中心」）：
//   登记、安排休息 = 房态行 →（这位客人在别处的登记单）→ 排队行（这间房留给谁、这一位的排队）→ 来访 → 账单 →（照原来的顺序）；
//   换房 = 房态行（两间）→ 排队行（换去的那间留给谁）→ 钟单 →（照原来的顺序）；
//   留房、放回排队 = 房态行（一间）→ 排队行，一间房一笔事务；排队 = 操作编号（咨询锁，与「确认作废」串行）→ 新插入一行（不锁来访）；
//   取消、离店 = 只锁排队行；确认作废 = 只取操作编号的咨询锁。
// 「结果待确认」（Codex #291 第 1 轮）：页面提交前本机保存原编号与原请求；超时、断网、服务器出错时按编号查回（/api/room-center/wait-ops/:key）、
//   按原内容重提或确认作废（作废登记 room_wait，原请求之后即使到达也整笔不做，OP_ABANDONED）。

import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import { PRICE_TIERS, type PriceTier } from '@shared/catalog';
import type { FrontdeskOpLookup } from '@shared/frontdesk';
import type { ItemVenueScope } from '@shared/item-room-groups';
import { isTopAccount } from '@shared/positions';
import { hostsTechnicians, roomKindOf } from '@shared/room-center';
import { itemCategoriesOf, itemCategoryIdsOf, itemPreferredIdsOf, itemPreferredOf } from '@shared/room-center-rules';
import {
  heldText,
  HOLD_REMIND_MINUTES,
  isBathVenueItem,
  itemFitsRoom,
  itemNotFitText,
  itemRoomLimited,
  planHoldsWithPriority,
  roomGroupOf,
  type ItemFit,
  type ItemRoomOptions,
  type ItemRooms,
  type RoomSlot,
  type RoomWaitView,
} from '@shared/room-waits';
import { PRIORITY_PROTECT_MINUTES, waitedMinutesAt } from '@shared/vip-priority-queue';
import { ROOM_BUSINESS_TYPE } from '@shared/spaces';
import type { Db, Sql, Tx } from '../db';
import { guard } from '../auth/guard';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { assertNotFenced, fenceKey, isFenced } from '../lib/fences';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { countIsolated, sumStores } from '../lib/store-sweep';
import { eachIsolated } from '../lib/throttle';
import { withTx } from '../lib/tx';
import { idParam, parse } from '../lib/validate';
import { businessDate, staffWhoCan } from './frontdesk';
import { notify } from './oa/index';
import { loadRoomFacts, lockRoomStates, statusOfFacts, type RoomFacts, type RoomRouteKit } from './room-center-core';
import { loadRoomCenterRules } from './room-center-fees';
import { loadUsageRules } from './usages';
import { loadVipQueueStates, protectAwaiting, recordWaitHoldCutInTx, restoreWaitCutInTx } from './vip-queue-state';

export const WaitInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  visitId: z.number('请先刷手牌').int().positive('请先刷手牌'),
  itemId: z.number('请选择项目').int().positive('请选择项目'),
  tier: z.enum(PRICE_TIERS, '档次不正确').nullable().default(null),
  /** 指定目标房型（迁移 1027；排队等房二级页面必传；未满房时拒绝排队并提示空闲房号） */
  targetCategoryId: z.number('请选择目标房型').int().positive('目标房型不正确').nullable().optional().default(null),
  /** 康美养生 VIP 优先服务（迁移 1027）：是否加入优先服务队列 */
  vip: z.boolean().optional().default(false),
});

const roomsOf = (r: { roomCategoryIds: number[] | null; roomSpaceIds: number[] | null }): ItemRooms => ({
  roomCategoryIds: (r.roomCategoryIds ?? []).map(Number),
  roomSpaceIds: (r.roomSpaceIds ?? []).map(Number),
});
/** 项目进房要看的几样（可用房型、房间，唯一项目分类 ID / 名称 / 场所属性，要不要技师） */
type FitRow = {
  roomCategoryIds: number[] | null;
  roomSpaceIds: number[] | null;
  category: string;
  technicianRequired: boolean;
  catalogCategoryCode: string | null;
  catalogCategoryName: string | null;
  massageRoomTypes: string[] | null;
  roomGroupId: number | null;
  roomGroup: string | null;
  roomGroupVenueScope: ItemVenueScope | null;
};
const fitOf = (r: FitRow): ItemFit => ({
  catalogCategory: r.catalogCategoryCode ? { code: r.catalogCategoryCode, name: r.catalogCategoryName ?? '' } : null,
  ...roomsOf(r),
  category: r.category,
  roomGroupId: r.roomGroupId ?? null,
  roomGroup: r.roomGroup ?? null,
  roomGroupVenueScope: r.roomGroupVenueScope ?? null,
  technicianRequired: r.technicianRequired,
});

type CategoryRow = { id: number; businessTypes: string[]; groupId: number | null; source: string };

/** 本店启用的房态中心房型（按排序） */
const activeCategories = (db: Db) =>
  db<(CategoryRow & { name: string })[]>`
    SELECT id, name, business_types, group_id, source FROM room_categories WHERE store_id = ${currentStoreId()} AND active AND deleted_at IS NULL ORDER BY sort_order, id`;

/**
 * 「项目与房间」一列一个房间类型（JG9；房间价格表 5e-2c，第 8 节第 9 条）：能做、首选的项目按这个房型所在的组读——组里第一个能做项目的房型存的，
 * 与后台那一列显示的一样（组里几行原来设得不一样的也照第一行）；没归组的照房型自己。返回读哪个房型编号的设置
 */
function itemColumnResolver(rows: readonly CategoryRow[]): (categoryId: number | null) => number | null {
  const first = new Map<number, number>();
  // 组里没有技师服务的房间、休息大厅的（按小时收的足浴包房、轰趴房，店主 2026-12-18 RF136）：读组里第一个开单即占用的房型（与后台那一列一样）
  const firstParty = new Map<number, number>();
  const groupOf = new Map<number, number | null>();
  for (const r of rows) {
    const g = r.groupId === null ? null : Number(r.groupId);
    groupOf.set(Number(r.id), g);
    if (g !== null && (r.source === 'service' || r.source === 'hall') && !first.has(g)) first.set(g, Number(r.id));
    if (g !== null && r.source === 'party' && !firstParty.has(g)) firstParty.set(g, Number(r.id));
  }
  return (id) => {
    if (id === null) return null;
    const g = groupOf.get(id);
    return g === null || g === undefined ? id : (first.get(g) ?? firstParty.get(g) ?? id);
  };
}

/** 一间房能做哪几类、首选哪几类（按房间类型读，MC2 / MC3 / MC4：按 category_id 优先，未配置默认空 = 不能做） */
function slotOf(
  rules: Parameters<typeof itemCategoriesOf>[0] & Parameters<typeof itemPreferredOf>[0] & Parameters<typeof itemCategoryIdsOf>[0] & Parameters<typeof itemPreferredIdsOf>[0],
  column: (id: number | null) => number | null,
  spaceId: number,
  categoryId: number | null,
  businessType: string,
): RoomSlot {
  const col = column(categoryId);
  const ids = itemCategoryIdsOf(rules, col);
  const names = itemCategoriesOf(rules, col);
  return {
    spaceId,
    categoryId,
    businessType,
    itemCategoryIds: ids ?? (names === null ? [] : null),
    preferredCategoryIds: itemPreferredIdsOf(rules, col),
    itemCategories: names ?? [],
    preferredCategories: itemPreferredOf(rules, col),
  };
}

/** 房态卡片上这间房能做、首选的项目（与登记核对、自动排房同一个口径）：返回按房型编号取的函数。只读 */
export async function itemSlotsOf(db: Db, rules: Parameters<typeof slotOf>[0]) {
  const column = itemColumnResolver(await activeCategories(db));
  return (categoryId: number | null) => {
    const col = column(categoryId);
    const ids = itemCategoryIdsOf(rules, col);
    const names = itemCategoriesOf(rules, col);
    return {
      itemCategoryIds: ids ?? (names === null ? [] : null),
      preferredCategoryIds: itemPreferredIdsOf(rules, col),
      itemCategories: names ?? [],
      preferredCategories: itemPreferredOf(rules, col),
    };
  };
}

/**
 * 一间房归哪个房型（与房态中心的 categoryOf 一致）：直接指定了启用房型的（房型台账按房号写，迁移 910）归它，
 * 否则按业态归到排在最前、含这个业态的启用房型；都没有的不归房型（null）
 */
function categoryResolver(rows: readonly CategoryRow[]): (s: { businessType: string; roomCategoryId: number | null }) => number | null {
  const ids = new Set(rows.map((r) => Number(r.id)));
  const byType = new Map<string, number>();
  for (const r of rows) for (const t of r.businessTypes) if (!byType.has(t)) byType.set(t, Number(r.id));
  return (s) => (s.roomCategoryId !== null && ids.has(Number(s.roomCategoryId)) ? Number(s.roomCategoryId) : (byType.get(s.businessType) ?? null));
}

/** 能登记项目的房间（技师服务的房间、休息大厅的床位）现在空着、能留：在用、可售、没并房 */
function freeForWait(f: RoomFacts, usageTypes: readonly string[], wormholeTypes: readonly string[]): boolean {
  const kind = roomKindOf(f.space.businessType, usageTypes);
  // 店主 2026-12-15 需求 3：虫洞位、电竞机位、娱乐室不安排技师，也不留给排队等房的客人
  if (!hostsTechnicians(kind, f.space.businessType, wormholeTypes.includes(f.space.businessType))) return false;
  if (!f.space.active || !f.space.sellable || f.state?.mergedInto) return false;
  return statusOfFacts(f).status === 'free';
}

/**
 * 客人要进这间房（房态行已锁；登记、安排休息、换房都调）：留给了排队的别的客人的不能进（ROOM_HELD）；留给的就是要进来的客人，这一位的排队结束（done）。
 * 留给的客人已经离店的不算（每分钟的扫描再把那一行拿掉）
 */
export async function takeHeldRoom(tx: Tx, a: { spaceId: number; label: string; visitIds: readonly number[]; at: Date; actorId: number }) {
  const [held] = await tx<{ id: number; visitId: number; tagCode: string }[]>`
    SELECT w.id, w.visit_id, h.code AS tag_code FROM room_waits w JOIN visits v ON v.id = w.visit_id JOIN hand_tags h ON h.id = v.tag_id
    WHERE w.held_space_id = ${a.spaceId} AND w.status = 'held' AND v.status = 'open' FOR UPDATE OF w`;
  if (!held) return;
  if (!a.visitIds.includes(Number(held.visitId))) {
    throw conflict('ROOM_HELD', `${a.label} 留给了排队等房的手牌 ${held.tagCode}：先给这位客人安排，或在「排队等房」里取消以后再用这间`);
  }
  await tx`UPDATE room_waits SET status = 'done', ended_at = ${a.at}, ended_by = ${a.actorId} WHERE id = ${held.id}`;
}

/** 特殊情况跨房型安排留痕（康美部手动二次确认后放行，客房与浴区项目除外） */
export interface RoomFitOverrideRecord {
  itemName: string;
  expectedScope: string;
  actualBusinessType: string;
}

/**
 * 这几个项目都能在这间房做（登记、加项目、换项目、补单、换房、钟房派钟都调）：项目配了可用房型 / 房间、这间不在里面的，
 * 或项目没配、这间房的房型不做这一类的（店主 2026-12-15 需求 4）拒绝（ROOM_NOT_FOR_ITEM）。
 * 康美部在特殊情况下手动确认（overrideRoomFit=true）时允许放行非客房房间，但客房与浴区项目绝不放行。只读，不加锁
 */
export async function assertItemsFitRoom(
  tx: Tx,
  a: { spaceId: number; businessType: string; roomCategoryId: number | null; label: string; itemIds: readonly number[]; overrideRoomFit?: boolean },
): Promise<RoomFitOverrideRecord | null> {
  const ids = [...new Set(a.itemIds)];
  if (!ids.length) return null;
  const items = await tx<(FitRow & { name: string })[]>`
    SELECT i.name, i.category, i.technician_required, i.room_category_ids, i.room_space_ids, i.catalog_category_code, i.catalog_category_name, i.massage_room_types,
      i.room_group_id::int AS room_group_id, g.name AS room_group, g.venue_scope AS room_group_venue_scope
    FROM service_items i LEFT JOIN item_room_groups g ON g.id = i.room_group_id WHERE i.id IN ${tx(ids)} ORDER BY i.id`;
  const [cats, rules] = await Promise.all([activeCategories(tx), loadRoomCenterRules(tx)]);
  const column = itemColumnResolver(cats);
  const slot = slotOf(rules, column, a.spaceId, categoryResolver(cats)(a), a.businessType);
  const bad = items.find((i) => !itemFitsRoom(fitOf(i), slot));
  if (!bad) return null;
  const fit = fitOf(bad);
  // 从本店「项目与房间」矩阵计算该分类允许的房型名列表（MC2：不再读价目表支持房型）
  const allowedRoomNames = [...new Set(cats.filter((c) => itemFitsRoom(fit, slotOf(rules, column, -1, Number(c.id), c.businessTypes[0] ?? c.name))).map((c) => c.name))];
  if (!a.overrideRoomFit || a.businessType === ROOM_BUSINESS_TYPE || isBathVenueItem(fit)) {
    throw unprocessable('ROOM_NOT_FOR_ITEM', itemNotFitText({ ...fit, name: bad.name }, a.label, slot, allowedRoomNames));
  }
  const expectedScope = itemRoomLimited(fit) ? '项目限定房型' : allowedRoomNames.length > 0 ? allowedRoomNames.join('、') : `支持「${roomGroupOf(fit) || '未分类'}」的房型`;
  return { itemName: bad.name, expectedScope, actualBusinessType: a.businessType };
}

/** 同上，只知道空间编号时（钟房派钟、改钟单的房间、换项目）：先读这间的房号、业态、房型 */
export async function assertItemsFitSpace(tx: Tx, spaceId: number, itemIds: readonly number[]) {
  if (!itemIds.length) return;
  const [sp] = await tx<{ label: string; businessType: string; roomCategoryId: number | null }[]>`
    SELECT coalesce(nullif(bed_no, ''), code) AS label, business_type, room_category_id FROM spaces WHERE id = ${spaceId}`;
  if (!sp) return;
  await assertItemsFitRoom(tx, { spaceId, businessType: sp.businessType, roomCategoryId: sp.roomCategoryId === null ? null : Number(sp.roomCategoryId), label: sp.label, itemIds });
}

/** 钟房派钟、加项目、换工种（attachSessions）：这几条明细的项目都要是这间房能做的 */
export const assertLinesFitSpace = (tx: Tx, spaceId: number, lines: readonly { itemId: number }[]) =>
  assertItemsFitSpace(
    tx,
    spaceId,
    lines.map((l) => l.itemId),
  );

/** 钟房给钟单补选、改房间：钟单的项目要是新房间能做的；已经在这间的（重发）照常返回，不再核对 */
export async function assertSessionFitsSpace(tx: Tx, sessionId: number, spaceId: number) {
  const [cur] = await tx<{ itemId: number; spaceId: number | null }[]>`
    SELECT item_id, space_id FROM technician_sessions WHERE id = ${sessionId} AND store_id = ${currentStoreId()}`;
  if (cur && Number(cur.spaceId) !== spaceId) await assertItemsFitSpace(tx, spaceId, [Number(cur.itemId)]);
}

/**
 * 登记进一间房以前（房态行已锁）：项目能不能在这间房做、这间房是不是留给了别人；登记的是留给自己的房间、或排队时要做的项目的，这一位的排队结束。
 * 在 registerRoom 里、挂账（锁来访）以前调
 */
export async function claimRoomForItem(
  tx: Tx,
  a: { spaceId: number; businessType: string; roomCategoryId: number | null; label: string; itemId: number; visitId: number; at: Date; actorId: number; overrideRoomFit?: boolean },
): Promise<RoomFitOverrideRecord | null> {
  const override = await assertItemsFitRoom(tx, {
    spaceId: a.spaceId,
    businessType: a.businessType,
    roomCategoryId: a.roomCategoryId,
    label: a.label,
    itemIds: [a.itemId],
    overrideRoomFit: a.overrideRoomFit,
  });
  await takeHeldRoom(tx, { spaceId: a.spaceId, label: a.label, visitIds: [a.visitId], at: a.at, actorId: a.actorId });
  await tx`
    UPDATE room_waits SET status = 'done', ended_at = ${a.at}, ended_by = ${a.actorId}
    WHERE visit_id = ${a.visitId} AND status IN ('waiting', 'held') AND item_id = ${a.itemId}`;
  return override;
}

/** 排队：没有能做这个项目的空房时（前台在房态中心点「排队」）。返回排队编号；排进去以后马上按排队先后留一次房 */
export async function createWait(deps: Deps, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(WaitInput, raw);
  const at = ctx.at ?? new Date();
  const store = currentStoreId();
  const id = await withTx(deps.sql, async (tx) => {
    // 先按编号取咨询锁、核对没被作废（与「确认作废」串行）：作废先登记的整笔不做；先排上的，作废那边只查回
    await assertNotFenced(tx, input.clientKey, 'room_wait', abandoned);
    const sameWait = (r: { visitId: number; itemId: number; targetCategoryId: number | null; vip: boolean }) =>
      Number(r.visitId) === input.visitId && Number(r.itemId) === input.itemId && (r.targetCategoryId === null ? null : Number(r.targetCategoryId)) === input.targetCategoryId && r.vip === input.vip;
    const [dup] = await tx<{ id: number; visitId: number; itemId: number; targetCategoryId: number | null; vip: boolean }[]>`
      SELECT id, visit_id, item_id, target_category_id, vip FROM room_waits WHERE client_key = ${input.clientKey}`;
    if (dup) {
      if (!sameWait(dup)) throw conflict('IDEMPOTENCY_MISMATCH', '这个操作编号已经用在另一次排队上，请刷新页面后重新排');
      return Number(dup.id);
    }
    const [v] = await tx<{ tagCode: string }[]>`
      SELECT h.code AS tag_code FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${input.visitId} AND v.status = 'open' AND v.store_id = ${store}`;
    if (!v) throw conflict('VISIT_NOT_OPEN', '这位客人已经结账离店或不在本店，不能排队');
    const [item] = await tx<(FitRow & { name: string; active: boolean })[]>`
      SELECT i.name, i.active, i.technician_required, i.category, i.room_category_ids, i.room_space_ids,
             i.catalog_category_code, i.catalog_category_name, i.massage_room_types,
             i.room_group_id::int AS room_group_id, g.name AS room_group, g.venue_scope AS room_group_venue_scope
      FROM service_items i LEFT JOIN item_room_groups g ON g.id = i.room_group_id WHERE i.id = ${input.itemId}`;
    if (!item?.active || !item.technicianRequired) throw unprocessable('ITEM_NOT_FOR_ROOM', '只有在用、要技师的项目能排队等房');
    if (input.vip || input.targetCategoryId !== null) {
      const rules = await loadRoomCenterRules(tx);
      if (input.vip && !rules.vipQueue.enabled) throw unprocessable('VIP_QUEUE_OFF', '后台没有开 VIP 队列（「房态中心规则」），请不要勾「加入 VIP 队列」');
      if (input.targetCategoryId !== null) {
        const today = await businessDate(tx, deps, at);
        const [cats, usage, facts, heldRows] = await Promise.all([
          activeCategories(tx),
          loadUsageRules(tx),
          loadRoomFacts(tx, today),
          tx<{ heldSpaceId: number }[]>`SELECT held_space_id FROM room_waits WHERE store_id = ${store} AND status = 'held' AND held_space_id IS NOT NULL`,
        ]);
        const cat = cats.find((c) => Number(c.id) === input.targetCategoryId);
        const categoryOf = categoryResolver(cats);
        const column = itemColumnResolver(cats);
        const excluded = new Set(rules.autoExcluded);
        const held = new Set(heldRows.map((r) => Number(r.heldSpaceId)));
        const fit = fitOf(item);
        const catRooms = [...facts.values()].filter(
          (f) =>
            categoryOf(f.space) === input.targetCategoryId &&
            f.space.active &&
            f.space.sellable &&
            hostsTechnicians(roomKindOf(f.space.businessType, usage.businessTypes), f.space.businessType, rules.wormhole.businessTypes.includes(f.space.businessType)),
        );
        // 照房间认，不照房型的种类认（试营业前排查，2026-12-31）：按小时收的足浴包房种类是开单即占用（party），房间照样安排技师
        if (!cat || catRooms.length === 0) throw unprocessable('ROOM_NOT_SERVICE', '请选择康美养生里能安排技师的房型（轰趴房、棋牌房不参加排队等房）');
        const fitting = catRooms.filter((f) => itemFitsRoom(fit, slotOf(rules, column, Number(f.space.id), input.targetCategoryId, f.space.businessType)));
        if (fitting.length === 0) throw unprocessable('ROOM_NOT_FOR_ITEM', itemNotFitText({ ...fit, name: item.name }, `「${cat.name}」`));
        const freeAvailable = fitting.filter((f) => !held.has(Number(f.space.id)) && !excluded.has(Number(f.space.id)) && freeForWait(f, usage.businessTypes, rules.wormhole.businessTypes));
        if (freeAvailable.length > 0) {
          const codes = freeAvailable.map((f) => f.space.code);
          const preview = codes.length <= 4 ? codes.join('、') : `${codes.slice(0, 4).join('、')} 等 ${codes.length} 间`;
          throw conflict('ROOM_CATEGORY_AVAILABLE', `还有空闲的「${cat.name}」（${preview}），不需要排队等房`, {
            categoryId: input.targetCategoryId,
            categoryName: cat.name,
            rooms: freeAvailable.map((f) => ({ spaceId: Number(f.space.id), code: f.space.code })),
          });
        }
      }
    }
    const already = async () => {
      const [open] = await tx<{ itemName: string }[]>`
        SELECT i.name AS item_name FROM room_waits w JOIN service_items i ON i.id = w.item_id WHERE w.visit_id = ${input.visitId} AND w.status IN ('waiting', 'held')`;
      if (open) throw conflict('ALREADY_WAITING', `手牌 ${v.tagCode} 已经在排队等房（${open.itemName}）：要换项目，先在「排队等房」里取消原来的`);
    };
    await already();
    // 同一位客人、同一个编号同时提交两次：唯一索引兜底，后到的不插入（等先到的提交以后再按上面两条答复）
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO room_waits (client_key, visit_id, item_id, tier, target_category_id, vip, created_by, created_at)
      VALUES (${input.clientKey}, ${input.visitId}, ${input.itemId}, ${input.tier}, ${input.targetCategoryId}, ${input.vip}, ${ctx.actor.id}, ${at})
      ON CONFLICT DO NOTHING RETURNING id`;
    if (!row) {
      const [again] = await tx<{ id: number; visitId: number; itemId: number; targetCategoryId: number | null; vip: boolean }[]>`
        SELECT id, visit_id, item_id, target_category_id, vip FROM room_waits WHERE client_key = ${input.clientKey}`;
      if (again && sameWait(again)) return Number(again.id);
      if (again) throw conflict('IDEMPOTENCY_MISMATCH', '这个操作编号已经用在另一次排队上，请刷新页面后重新排');
      await already();
      throw conflict('WAIT_BUSY', '这位客人正在排队，请刷新后再看');
    }
    await auditOp(tx, ctx, {
      action: 'room_wait',
      targetType: 'visit',
      targetId: input.visitId,
      detail: { op: 'create', waitId: row.id, tagCode: v.tagCode, item: item.name, tier: input.tier, targetCategoryId: input.targetCategoryId, vip: input.vip },
    });
    return Number(row.id);
  });
  await settleQuietly(deps, at);
  return id;
}

const abandoned = () => conflict('OP_ABANDONED', '这次排队已在「结果待确认」时由员工作废，不会再生效；如仍需要，请重新排队');

/** 「结果待确认」查回：这个编号排上了没有（只认本店的排队；别的业务、别家店的编号答「没查到」） */
export async function lookupWaitOp(db: Db, key: string): Promise<FrontdeskOpLookup> {
  const [w] = await db<{ visitId: number }[]>`SELECT visit_id FROM room_waits WHERE client_key = ${key} AND store_id = ${currentStoreId()}`;
  if (w) return { found: true, type: 'room_wait', visitId: Number(w.visitId) };
  return { found: false, abandoned: await isFenced(db, key, ['room_wait']) };
}

/** 「结果待确认」确认作废：已经排上的只查回、不作废；没排上的登记作废（原请求之后即使到达也整笔不做），写审计 */
export async function abandonWaitOp(deps: Deps, key: string, ctx: OpContext): Promise<FrontdeskOpLookup> {
  const at = ctx.at ?? new Date();
  const out = await withTx(deps.sql, async (tx) => {
    const r = await fenceKey(tx, key, 'room_wait', ctx.actor.id);
    if ('inserted' in r && r.inserted) {
      await auditOp(tx, ctx, {
        action: 'frontdesk_abandon',
        targetType: 'operation',
        targetId: key,
        detail: { key, type: 'room_wait' },
        businessDate: await businessDate(tx, deps, at),
      });
    }
    return r;
  });
  return 'existingOpType' in out ? lookupWaitOp(deps.sql, key) : { found: false, abandoned: true };
}

/** 排队等房手动加入「优先保护」（店主 2026-12-19 V1.0）：须客人主动反馈且系统核实等满 20 分钟；保留原排队时间 created_at 不变 */
export async function protectWait(deps: Deps, id: number, ctx: OpContext): Promise<void> {
  const at = ctx.at ?? new Date();
  await withTx(deps.sql, async (tx) => {
    const [w] = await tx<{ status: string; visitId: number; tagCode: string; vip: boolean; priorityProtectedAt: Date | null; createdAt: Date }[]>`
      SELECT w.status, w.visit_id, h.code AS tag_code, w.vip, w.priority_protected_at, w.created_at
      FROM room_waits w JOIN visits v ON v.id = w.visit_id JOIN hand_tags h ON h.id = v.tag_id
      WHERE w.id = ${id} AND w.store_id = ${currentStoreId()} FOR UPDATE OF w`;
    if (!w) throw notFound('这条排队不在了，请刷新');
    if (w.status !== 'waiting') {
      throw conflict('WAIT_NOT_WAITING', w.status === 'held' ? `手牌 ${w.tagCode} 已经留好房间，直接安排进房即可` : '这条排队已经结束，请刷新');
    }
    if (w.vip || w.priorityProtectedAt !== null) return;
    const waited = waitedMinutesAt(new Date(w.createdAt).toISOString(), at.getTime());
    if (waited < PRIORITY_PROTECT_MINUTES) {
      throw unprocessable('WAIT_TOO_SHORT', `手牌 ${w.tagCode} 当前已等候 ${waited} 分钟，须等满 ${PRIORITY_PROTECT_MINUTES} 分钟且客人主动反馈后才能加入优先保护`, {
        waitedMinutes: waited,
        requiredMinutes: PRIORITY_PROTECT_MINUTES,
      });
    }
    await tx`UPDATE room_waits SET priority_protected_at = ${at}, priority_protected_by = ${ctx.actor.id} WHERE id = ${id}`;
    await auditOp(tx, ctx, {
      action: 'room_wait',
      targetType: 'visit',
      targetId: Number(w.visitId),
      detail: { op: 'priority_protect', waitId: id, tagCode: w.tagCode, waitedMinutes: waited },
    });
  });
  await settleQuietly(deps, at);
}

/** 取消排队（前台）：排着的、留了房的都能取消；已经结束的原样返回。留着的房间接着留给下一位 */
export async function cancelWait(deps: Deps, id: number, ctx: OpContext): Promise<void> {
  const at = ctx.at ?? new Date();
  await withTx(deps.sql, async (tx) => {
    const [w] = await tx<{ status: string; visitId: number }[]>`SELECT status, visit_id FROM room_waits WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!w) throw notFound('这条排队不在了，请刷新');
    if (w.status !== 'waiting' && w.status !== 'held') return;
    await tx`UPDATE room_waits SET status = 'cancelled', ended_at = ${at}, ended_by = ${ctx.actor.id} WHERE id = ${id}`;
    await auditOp(tx, ctx, { action: 'room_wait', targetType: 'visit', targetId: Number(w.visitId), detail: { op: 'cancel', waitId: id } });
  });
  await settleQuietly(deps, at);
}

type WaitRow = FitRow & {
  id: number;
  status: 'waiting' | 'held';
  heldSpaceId: number | null;
  targetCategoryId: number | null;
  vip: boolean;
  priorityProtectedAt: Date | null;
  createdAt: Date;
};

/** 本店还在排的、留着房的（排队先后），带项目能进哪些房 */
const readOpenWaits = (db: Db) => db<WaitRow[]>`
  SELECT w.id, w.status, w.held_space_id, w.target_category_id, w.vip, w.priority_protected_at, w.created_at,
    i.room_category_ids, i.room_space_ids, i.category, i.technician_required, i.catalog_category_code, i.catalog_category_name, i.massage_room_types,
    i.room_group_id::int AS room_group_id, g.name AS room_group, g.venue_scope AS room_group_venue_scope
  FROM room_waits w JOIN service_items i ON i.id = w.item_id LEFT JOIN item_room_groups g ON g.id = i.room_group_id
  WHERE w.store_id = ${currentStoreId()} AND w.status IN ('waiting', 'held') ORDER BY w.id`;

/**
 * 按排队先后留房（本店）：客人已离店的拿掉；留着的房间不空了的放回排队；空房按排队先后留给项目对得上、排最前的那位。
 * 读事实不加锁，每一间房的留、放回各一笔事务：锁房态行以后再核对一次（那时同一间房上的登记、换房都排在后面）。返回这次留了几间
 */
export async function settleRoomWaits(deps: Pick<Deps, 'sql' | 'config'>, at = new Date()): Promise<number> {
  const db = deps.sql as Sql;
  const store = currentStoreId();
  await db`
    UPDATE room_waits w SET status = 'left', ended_at = ${at}
    FROM visits v WHERE v.id = w.visit_id AND w.store_id = ${store} AND w.status IN ('waiting', 'held') AND v.status <> 'open'`;
  const waits = await readOpenWaits(db);
  if (waits.length === 0) return 0;
  const today = await businessDate(db, deps as Deps, at);
  const [facts, usage, cats, rules, vipStates] = await Promise.all([loadRoomFacts(db, today), loadUsageRules(db), activeCategories(db), loadRoomCenterRules(db), loadVipQueueStates(db)]);
  // 房态优化需求 10（店主 2026-12-19 明确：默认所有房间参与自动排房与自动留房，除非在后台显式加入「不参加自动排房」；不再按按小时/套餐收费模式硬跳过）
  const excluded = new Set(rules.autoExcluded);
  const categoryOf = categoryResolver(cats);
  const column = itemColumnResolver(cats);
  const free = (spaceId: number) => {
    const f = facts.get(spaceId);
    return !!f && freeForWait(f, usage.businessTypes, rules.wormhole.businessTypes);
  };
  // 一间放不回、留不成（整笔回滚、下一分钟重来）不耽误后面的；两步都做完再把错误抛给任务记日志
  const kept = new Set<number>();
  let released = 0;
  let n = 0;
  // 留着的房间不空了：放回排队（排队的先后不变；普通客人留房时清零的 2:1 名额一起补回）
  const release = () =>
    eachIsolated(
      waits.filter((x) => x.status === 'held'),
      async (w) => {
        const spaceId = Number(w.heldSpaceId);
        if (free(spaceId)) {
          kept.add(spaceId);
          return;
        }
        await withTx(db, async (tx) => {
          await lockRoomStates(tx, [spaceId]);
          const now = (await loadRoomFacts(tx, today, [spaceId])).get(spaceId);
          if (now && freeForWait(now, usage.businessTypes, rules.wormhole.businessTypes)) return;
          const [back] = await tx<{ id: number; targetCategoryId: number | null; vip: boolean; priorityProtectedAt: Date | null }[]>`
            UPDATE room_waits SET status = 'waiting', held_space_id = NULL, held_at = NULL
            WHERE id = ${w.id} AND status = 'held' AND held_space_id = ${spaceId}
            RETURNING id, target_category_id, vip, priority_protected_at`;
          if (!back) return;
          released += 1;
          await restoreWaitCutInTx(tx, { released: back, rules, at });
        });
      },
      (w) => `放回等房 ${w.id}`,
    );
  // 空着的房间按 VIP 优先服务（2:1 实际插队 + 20 分钟手动优先保护）与排队先后留给等房的客人
  const hold = async () => {
    // 刚放回的那位这一轮就参加排位：不重新读的话他在这份旧名单里还是「留着房」，这时空着的房会留给排在他后面的人
    const [queue, cutIns] = released > 0 ? await Promise.all([readOpenWaits(db), loadVipQueueStates(db).then((s) => s.waitCutIns)]) : [waits, vipStates.waitCutIns];
    const slots: RoomSlot[] = [...facts.values()]
      .filter((f) => !kept.has(Number(f.space.id)) && !excluded.has(Number(f.space.id)) && freeForWait(f, usage.businessTypes, rules.wormhole.businessTypes))
      .map((f) => ({ ...slotOf(rules, column, Number(f.space.id), categoryOf(f.space), f.space.businessType), capacity: f.space.capacity === null ? null : Number(f.space.capacity) }));
    const plan = planHoldsWithPriority(
      queue
        .filter((w) => w.status === 'waiting')
        .map((w) => ({
          id: Number(w.id),
          rooms: fitOf(w),
          targetCategoryId: w.targetCategoryId === null ? null : Number(w.targetCategoryId),
          vip: w.vip,
          priorityProtected: w.priorityProtectedAt !== null,
          since: new Date(w.createdAt).toISOString(),
        })),
      slots,
      cutIns,
      rules.vipQueue.enabled,
    );
    return eachIsolated(
      plan,
      async ({ waitId, spaceId }) => {
        n += await withTx(db, async (tx) => {
          await lockRoomStates(tx, [spaceId]);
          const now = (await loadRoomFacts(tx, today, [spaceId])).get(spaceId);
          if (!now || !freeForWait(now, usage.businessTypes, rules.wormhole.businessTypes)) return 0;
          const [heldRow] = await tx<{ id: number; targetCategoryId: number | null; vip: boolean; priorityProtectedAt: Date | null; createdAt: Date }[]>`
            UPDATE room_waits SET status = 'held', held_space_id = ${spaceId}, held_at = ${at}
            WHERE id = ${waitId} AND status = 'waiting'
              AND NOT EXISTS (SELECT 1 FROM room_waits o WHERE o.held_space_id = ${spaceId} AND o.status = 'held')
            RETURNING id, target_category_id, vip, priority_protected_at, created_at`;
          if (!heldRow) return 0;
          await recordWaitHoldCutInTx(tx, {
            held: {
              id: Number(heldRow.id),
              targetCategoryId: heldRow.targetCategoryId === null ? null : Number(heldRow.targetCategoryId),
              vip: heldRow.vip,
              priorityProtectedAt: heldRow.priorityProtectedAt,
              createdAt: heldRow.createdAt,
            },
            rules,
            at,
          });
          return 1;
        });
      },
      ({ waitId, spaceId }) => `等房 ${waitId} 留房间 ${spaceId}`,
    );
  };
  await eachIsolated(
    [release, hold],
    (step) => step(),
    (step) => (step === release ? '放回排队' : '留房'),
  );
  return n;
}

/** 写操作（清洁完成、下钟、排队、取消）提交以后接着留一次房：留不成不影响那一步（每分钟还会再留） */
export async function settleQuietly(deps: Pick<Deps, 'sql' | 'config'>, at = new Date()): Promise<void> {
  try {
    await settleRoomWaits(deps, at);
  } catch {
    // 每分钟的扫描再来
  }
}

/** 每分钟的任务：各店按排队先后留房 */
export const sweepRoomWaits = (deps: Pick<Deps, 'sql' | 'config'>, at = new Date()) => sumStores(deps.sql, () => settleRoomWaits(deps, at));

/** 提醒谁：安排得了的（「项目安排」，或者「钟房派钟」加「前台操作」，与点「安排进房」要的权限一样），不打扰店主与全部权限的岗位；只有他们能安排时才发给他们 */
async function waitArrangers(tx: Tx): Promise<number[]> {
  const operators = new Set((await staffWhoCan(tx, ['frontdesk.operate'])).map((s) => s.id));
  const able = [...(await staffWhoCan(tx, ['room.arrange'])), ...(await staffWhoCan(tx, ['technician.dispatch'])).filter((s) => operators.has(s.id))];
  const staff = able.filter((s) => !isTopAccount(s.role, s.position));
  return (staff.length ? staff : able).map((s) => s.id);
}

const HELD_NOTICE = 'room_wait_held';

/**
 * 每分钟的任务（店主 2027-01-02，JD11）：留好的房满 30 分钟还没安排的，站内提醒负责安排的员工一次；不自动放，留房先后、别人进不去都照旧。
 * 同一次留房只提醒一次：那条通知的时刻晚于留房的时刻就是提醒过了（看没看过都算），放回排队再留的时刻更晚，重新算。
 * 一位一笔事务，只锁排队那一行（与安排、取消、放回串行）：锁住以后再核对还留着、客人还在店。返回提醒了几间
 */
export const remindHeldWaits = (deps: Pick<Deps, 'sql'>, now = new Date()): Promise<number> =>
  sumStores(deps.sql, async () => {
    const before = new Date(now.getTime() - HOLD_REMIND_MINUTES * 60_000);
    const due = await deps.sql<{ id: number }[]>`
      SELECT w.id FROM room_waits w JOIN visits v ON v.id = w.visit_id
      WHERE w.store_id = ${currentStoreId()} AND w.status = 'held' AND w.held_at <= ${before} AND v.status = 'open' ORDER BY w.held_at, w.id`;
    return countIsolated(
      due,
      (d) =>
        withTx(deps.sql, async (tx) => {
          const [w] = await tx<{ heldAt: string; room: string; tagCode: string; itemName: string }[]>`
            SELECT w.held_at, coalesce(sp.bed_no, sp.code) AS room, h.code AS tag_code, i.name AS item_name
            FROM room_waits w JOIN visits v ON v.id = w.visit_id JOIN hand_tags h ON h.id = v.tag_id JOIN service_items i ON i.id = w.item_id
            JOIN spaces sp ON sp.id = w.held_space_id
            WHERE w.id = ${d.id} AND w.status = 'held' AND w.held_at <= ${before} AND v.status = 'open' FOR UPDATE OF w`;
          if (!w) return false;
          const [told] = await tx`SELECT 1 FROM oa_notifications WHERE ref_type = ${HELD_NOTICE} AND ref_id = ${d.id} AND refreshed_at >= ${w.heldAt} LIMIT 1`;
          if (told) return false;
          const to = await waitArrangers(tx);
          await notify(tx, to, {
            kind: 'system',
            title: `留好的房还没安排：${w.room} 手牌 ${w.tagCode}`,
            body: `${w.room} 给手牌 ${w.tagCode}${heldText(w, now.getTime())}，还没安排客人进去（${w.itemName}）。客人要做就在「排队等房」点「安排进房」；不做了点「取消」，房间马上能给别人`,
            link: '/crm/room-center/waits',
            ref: { type: HELD_NOTICE, id: Number(d.id) },
          });
          return to.length > 0;
        }),
      (d) => `留房提醒 ${d.id}`,
    );
  });

/** 看板上排队等房的客人（还排着的、留了房的），按排队先后；showGuests 为 false 时不给客人称呼 */
export async function loadWaitViews(db: Db, showGuests: boolean): Promise<RoomWaitView[]> {
  const rows = await db<
    (Omit<RoomWaitView, 'position' | 'guest' | 'heldAt' | 'createdAt' | 'priorityProtected' | 'priorityProtectedAt'> & {
      memberName: string | null;
      guestLabel: string | null;
      heldAt: Date | null;
      createdAt: Date;
      priorityProtectedAt: Date | null;
    })[]
  >`
    SELECT w.id, w.visit_id, h.code AS tag_code, m.name AS member_name, v.guest_label, w.item_id, i.name AS item_name, w.tier, w.status, w.held_space_id, w.held_at, w.created_at,
           w.target_category_id, rc.name AS target_category_name, w.vip, w.priority_protected_at
    FROM room_waits w JOIN visits v ON v.id = w.visit_id JOIN hand_tags h ON h.id = v.tag_id JOIN service_items i ON i.id = w.item_id
    LEFT JOIN members m ON m.id = v.member_id LEFT JOIN room_categories rc ON rc.id = w.target_category_id
    WHERE w.store_id = ${currentStoreId()} AND w.status IN ('waiting', 'held') AND v.status = 'open' ORDER BY w.id`;
  return rows.map(({ memberName, guestLabel, priorityProtectedAt, ...r }, i) => ({
    ...r,
    id: Number(r.id),
    position: i + 1,
    visitId: Number(r.visitId),
    itemId: Number(r.itemId),
    tier: (r.tier ?? null) as PriceTier | null,
    guest: showGuests ? (memberName ?? (guestLabel || null)) : null,
    heldSpaceId: r.heldSpaceId === null ? null : Number(r.heldSpaceId),
    heldAt: r.heldAt ? new Date(r.heldAt).toISOString() : null,
    createdAt: new Date(r.createdAt).toISOString(),
    targetCategoryId: r.targetCategoryId === null || r.targetCategoryId === undefined ? null : Number(r.targetCategoryId),
    targetCategoryName: r.targetCategoryName ?? null,
    vip: Boolean(r.vip),
    priorityProtected: priorityProtectedAt !== null,
    priorityProtectedAt: priorityProtectedAt ? new Date(priorityProtectedAt).toISOString() : null,
  }));
}

/** 后台给项目配可用房间时的选项：本店在用的技师房、休息大厅床位，按房型分组（没归到房型的在「其他」，只能单独勾房间） */
export async function itemRoomOptions(db: Db): Promise<ItemRoomOptions> {
  const store = currentStoreId();
  const [usage, cats, spaces, rules] = await Promise.all([
    loadUsageRules(db),
    activeCategories(db),
    db<{ id: number; code: string; name: string | null; businessType: string; roomCategoryId: number | null }[]>`
      SELECT sp.id, coalesce(sp.bed_no, sp.code) AS code, sp.display_name AS name, sp.business_type, sp.room_category_id
      FROM spaces sp JOIN floors f ON f.id = sp.floor_id WHERE sp.store_id = ${store} AND sp.active ORDER BY f.sort_order, f.code, coalesce(sp.bed_no, sp.code)`,
    loadRoomCenterRules(db),
  ]);
  // 虫洞位不列（店主 2026-12-15 需求 3）
  const hostable = spaces.filter((s) => hostsTechnicians(roomKindOf(s.businessType, usage.businessTypes), s.businessType, rules.wormhole.businessTypes.includes(s.businessType)));
  const categoryOf = categoryResolver(cats);
  const groups: ItemRoomOptions['groups'] = [];
  const placed = new Set<number>();
  for (const c of cats) {
    const rooms = hostable.filter((s) => categoryOf(s) === Number(c.id));
    if (!rooms.length) continue;
    rooms.forEach((s) => placed.add(Number(s.id)));
    groups.push({ categoryId: Number(c.id), name: c.name, rooms: rooms.map((s) => ({ id: Number(s.id), code: s.code, name: s.name })) });
  }
  const rest = hostable.filter((s) => !placed.has(Number(s.id)));
  if (rest.length) groups.push({ categoryId: null, name: '其他', rooms: rest.map((s) => ({ id: Number(s.id), code: s.code, name: s.name })) });
  return { groups };
}

/** 路由（房态中心 registerRoomCenterRoutes 里调）：排队、取消、优先保护给钟房派钟与康美部项目安排；可用房间选项与改项目同权限 */
export function registerRoomWaitRoutes(app: FastifyInstance, deps: Deps, h: RoomRouteKit & { write: preHandlerAsyncHookHandler[] }) {
  app.post('/api/room-center/waits', { preHandler: h.write }, async (req) => {
    await createWait(deps, req.body, ctxOf(req));
    return h.board(req);
  });
  app.post('/api/room-center/waits/:id/cancel', { preHandler: h.write }, async (req) => {
    await cancelWait(deps, parse(idParam, req.params).id, ctxOf(req));
    return h.board(req);
  });
  app.post('/api/room-center/waits/:id/protect', { preHandler: h.write }, async (req) => {
    await protectWait(deps, parse(idParam, req.params).id, ctxOf(req));
    return h.board(req);
  });
  app.post('/api/room-center/rooms/:id/await-protect', { preHandler: h.write }, h.onRoom(protectAwaiting));
  // 「结果待确认」：按排队的编号只读查回、确认作废（与排队同一组权限）
  const OpKey = z.object({ key: z.uuid('操作编号格式不正确') });
  app.get('/api/room-center/wait-ops/:key', { preHandler: h.write }, async (req) => lookupWaitOp(deps.sql, parse(OpKey, req.params).key));
  app.post('/api/room-center/wait-ops/:key/abandon', { preHandler: h.write }, async (req) => abandonWaitOp(deps, parse(OpKey, req.params).key, ctxOf(req)));
  app.get('/api/items/room-options', { preHandler: guard('catalog.manage') }, async () => itemRoomOptions(deps.sql));
}
