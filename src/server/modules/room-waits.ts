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
import { isLobbyBusinessType, roomKindOf } from '@shared/room-center';
import { itemFitsRoom, itemRoomLimited, planHolds, type ItemRoomOptions, type ItemRooms, type RoomSlot, type RoomWaitView } from '@shared/room-waits';
import type { Db, Sql, Tx } from '../db';
import { guard } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { assertNotFenced, fenceKey, isFenced } from '../lib/fences';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { currentStoreId, forEachStore } from '../lib/store-context';
import { eachIsolated } from '../lib/throttle';
import { setTxTimeouts } from '../lib/tx';
import { idParam, parse } from '../lib/validate';
import { businessDate } from './frontdesk';
import { loadRoomFacts, lockRoomStates, statusOfFacts, type RoomFacts } from './room-center-core';
import { loadRoomCenterRules } from './room-center-fees';
import { loadUsageRules } from './usages';

export const WaitInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  visitId: z.number('请先刷手牌').int().positive('请先刷手牌'),
  itemId: z.number('请选择项目').int().positive('请选择项目'),
  tier: z.enum(PRICE_TIERS, '档次不正确').nullable().default(null),
});

const roomsOf = (r: { roomCategoryIds: number[] | null; roomSpaceIds: number[] | null }): ItemRooms => ({
  roomCategoryIds: (r.roomCategoryIds ?? []).map(Number),
  roomSpaceIds: (r.roomSpaceIds ?? []).map(Number),
});

type CategoryRow = { id: number; businessTypes: string[] };

/** 本店启用的房态中心房型（按排序） */
const activeCategories = (db: Db) =>
  db<(CategoryRow & { name: string })[]>`SELECT id, name, business_types FROM room_categories WHERE store_id = ${currentStoreId()} AND active ORDER BY sort_order, id`;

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
function freeForWait(f: RoomFacts, usageTypes: readonly string[]): boolean {
  const kind = roomKindOf(f.space.businessType, usageTypes);
  if (kind !== 'service' && !(kind === 'hall' && isLobbyBusinessType(f.space.businessType))) return false;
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

/** 这几个项目都能在这间房做（登记、换房都调）：项目配了可用房型 / 房间、这间不在里面的拒绝（ROOM_NOT_FOR_ITEM） */
export async function assertItemsFitRoom(tx: Tx, a: { spaceId: number; businessType: string; roomCategoryId: number | null; label: string; itemIds: readonly number[] }) {
  const ids = [...new Set(a.itemIds)];
  if (!ids.length) return;
  const items = await tx<{ name: string; roomCategoryIds: number[] | null; roomSpaceIds: number[] | null }[]>`
    SELECT name, room_category_ids, room_space_ids FROM service_items WHERE id IN ${tx(ids)} ORDER BY id`;
  const limited = items.filter((i) => itemRoomLimited(roomsOf(i)));
  if (!limited.length) return;
  const categoryId = categoryResolver(await activeCategories(tx))(a);
  const bad = limited.find((i) => !itemFitsRoom(roomsOf(i), { spaceId: a.spaceId, categoryId }));
  if (bad) {
    throw unprocessable('ROOM_NOT_FOR_ITEM', `「${bad.name}」只在配好的房型、房间里做，${a.label} 不在里面：请换一间（项目的可用房间在后台「价目与套餐 → 消费项目」里配）`);
  }
}

/**
 * 登记进一间房以前（房态行已锁）：项目能不能在这间房做、这间房是不是留给了别人；登记的是留给自己的房间、或排队时要做的项目的，这一位的排队结束。
 * 在 registerRoom 里、挂账（锁来访）以前调
 */
export async function claimRoomForItem(tx: Tx, a: { spaceId: number; businessType: string; roomCategoryId: number | null; label: string; itemId: number; visitId: number; at: Date; actorId: number }) {
  await assertItemsFitRoom(tx, { spaceId: a.spaceId, businessType: a.businessType, roomCategoryId: a.roomCategoryId, label: a.label, itemIds: [a.itemId] });
  await takeHeldRoom(tx, { spaceId: a.spaceId, label: a.label, visitIds: [a.visitId], at: a.at, actorId: a.actorId });
  await tx`
    UPDATE room_waits SET status = 'done', ended_at = ${a.at}, ended_by = ${a.actorId}
    WHERE visit_id = ${a.visitId} AND status IN ('waiting', 'held') AND item_id = ${a.itemId}`;
}

/** 排队：没有能做这个项目的空房时（前台在房态中心点「排队」）。返回排队编号；排进去以后马上按排队先后留一次房 */
export async function createWait(deps: Deps, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(WaitInput, raw);
  const at = ctx.at ?? new Date();
  const store = currentStoreId();
  const id = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    // 先按编号取咨询锁、核对没被作废（与「确认作废」串行）：作废先登记的整笔不做；先排上的，作废那边只查回
    await assertNotFenced(tx, input.clientKey, 'room_wait', abandoned);
    const [dup] = await tx<{ id: number; visitId: number; itemId: number }[]>`SELECT id, visit_id, item_id FROM room_waits WHERE client_key = ${input.clientKey}`;
    if (dup) {
      if (Number(dup.visitId) !== input.visitId || Number(dup.itemId) !== input.itemId) throw conflict('IDEMPOTENCY_MISMATCH', '这个操作编号已经用在另一次排队上，请刷新页面后重新排');
      return Number(dup.id);
    }
    const [v] = await tx<{ tagCode: string }[]>`
      SELECT h.code AS tag_code FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${input.visitId} AND v.status = 'open' AND v.store_id = ${store}`;
    if (!v) throw conflict('VISIT_NOT_OPEN', '这位客人已经结账离店或不在本店，不能排队');
    const [item] = await tx<{ name: string; active: boolean; technicianRequired: boolean }[]>`
      SELECT name, active, technician_required FROM service_items WHERE id = ${input.itemId}`;
    if (!item?.active || !item.technicianRequired) throw unprocessable('ITEM_NOT_FOR_ROOM', '只有在用、要技师的项目能排队等房');
    const already = async () => {
      const [open] = await tx<{ itemName: string }[]>`
        SELECT i.name AS item_name FROM room_waits w JOIN service_items i ON i.id = w.item_id WHERE w.visit_id = ${input.visitId} AND w.status IN ('waiting', 'held')`;
      if (open) throw conflict('ALREADY_WAITING', `手牌 ${v.tagCode} 已经在排队等房（${open.itemName}）：要换项目，先在「排队等房」里取消原来的`);
    };
    await already();
    // 同一位客人、同一个编号同时提交两次：唯一索引兜底，后到的不插入（等先到的提交以后再按上面两条答复）
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO room_waits (client_key, visit_id, item_id, tier, created_by, created_at)
      VALUES (${input.clientKey}, ${input.visitId}, ${input.itemId}, ${input.tier}, ${ctx.actor.id}, ${at})
      ON CONFLICT DO NOTHING RETURNING id`;
    if (!row) {
      const [again] = await tx<{ id: number; visitId: number; itemId: number }[]>`SELECT id, visit_id, item_id FROM room_waits WHERE client_key = ${input.clientKey}`;
      if (again && Number(again.visitId) === input.visitId && Number(again.itemId) === input.itemId) return Number(again.id);
      if (again) throw conflict('IDEMPOTENCY_MISMATCH', '这个操作编号已经用在另一次排队上，请刷新页面后重新排');
      await already();
      throw conflict('WAIT_BUSY', '这位客人正在排队，请刷新后再看');
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'room_wait',
      targetType: 'visit',
      targetId: input.visitId,
      detail: { op: 'create', waitId: row.id, tagCode: v.tagCode, item: item.name, tier: input.tier },
      ip: ctx.ip,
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
  const out = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const r = await fenceKey(tx, key, 'room_wait', ctx.actor.id);
    if ('inserted' in r && r.inserted) {
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'frontdesk_abandon',
        targetType: 'operation',
        targetId: key,
        detail: { key, type: 'room_wait' },
        ip: ctx.ip,
        businessDate: await businessDate(tx, deps, at),
      });
    }
    return r;
  });
  return 'existingOpType' in out ? lookupWaitOp(deps.sql, key) : { found: false, abandoned: true };
}

/** 取消排队（前台）：排着的、留了房的都能取消；已经结束的原样返回。留着的房间接着留给下一位 */
export async function cancelWait(deps: Deps, id: number, ctx: OpContext): Promise<void> {
  const at = ctx.at ?? new Date();
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [w] = await tx<{ status: string; visitId: number }[]>`SELECT status, visit_id FROM room_waits WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!w) throw notFound('这条排队不在了，请刷新');
    if (w.status !== 'waiting' && w.status !== 'held') return;
    await tx`UPDATE room_waits SET status = 'cancelled', ended_at = ${at}, ended_by = ${ctx.actor.id} WHERE id = ${id}`;
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'room_wait', targetType: 'visit', targetId: Number(w.visitId), detail: { op: 'cancel', waitId: id }, ip: ctx.ip });
  });
  await settleQuietly(deps, at);
}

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
  const waits = await db<{ id: number; status: 'waiting' | 'held'; heldSpaceId: number | null; roomCategoryIds: number[] | null; roomSpaceIds: number[] | null }[]>`
    SELECT w.id, w.status, w.held_space_id, i.room_category_ids, i.room_space_ids
    FROM room_waits w JOIN service_items i ON i.id = w.item_id
    WHERE w.store_id = ${store} AND w.status IN ('waiting', 'held') ORDER BY w.id`;
  if (waits.length === 0) return 0;
  const today = await businessDate(db, deps as Deps, at);
  const [facts, usage, cats, rules] = await Promise.all([loadRoomFacts(db, today), loadUsageRules(db), activeCategories(db), loadRoomCenterRules(db)]);
  // 房态优化需求 10：后台设了「不加入自动排房」的房间不自动留给排队的客人（前台手动给照样能用）
  const excluded = new Set(rules.autoExcluded);
  const categoryOf = categoryResolver(cats);
  const free = (spaceId: number) => {
    const f = facts.get(spaceId);
    return !!f && freeForWait(f, usage.businessTypes);
  };
  // 一间放不回、留不成（整笔回滚、下一分钟重来）不耽误后面的；两步都做完再把错误抛给任务记日志
  const kept = new Set<number>();
  let n = 0;
  // 留着的房间不空了：放回排队（排队的先后不变）
  const release = () =>
    eachIsolated(
      waits.filter((x) => x.status === 'held'),
      async (w) => {
        const spaceId = Number(w.heldSpaceId);
        if (free(spaceId)) {
          kept.add(spaceId);
          return;
        }
        await db.begin(async (tx) => {
          await setTxTimeouts(tx);
          await lockRoomStates(tx, [spaceId]);
          const now = (await loadRoomFacts(tx, today, [spaceId])).get(spaceId);
          if (now && freeForWait(now, usage.businessTypes)) return;
          await tx`UPDATE room_waits SET status = 'waiting', held_space_id = NULL, held_at = NULL WHERE id = ${w.id} AND status = 'held' AND held_space_id = ${spaceId}`;
        });
      },
      (w) => `放回等房 ${w.id}`,
    );
  // 空着的房间按排队先后留给等房的客人
  const hold = () => {
    const slots: RoomSlot[] = [...facts.values()]
      .filter((f) => !kept.has(Number(f.space.id)) && !excluded.has(Number(f.space.id)) && freeForWait(f, usage.businessTypes))
      .map((f) => ({ spaceId: Number(f.space.id), categoryId: categoryOf(f.space) }));
    const plan = planHolds(
      waits.filter((w) => w.status === 'waiting').map((w) => ({ id: Number(w.id), rooms: roomsOf(w) })),
      slots,
    );
    return eachIsolated(
      plan,
      async ([waitId, spaceId]) => {
        n += await db.begin(async (tx) => {
          await setTxTimeouts(tx);
          await lockRoomStates(tx, [spaceId]);
          const now = (await loadRoomFacts(tx, today, [spaceId])).get(spaceId);
          if (!now || !freeForWait(now, usage.businessTypes)) return 0;
          const rows = await tx`
            UPDATE room_waits SET status = 'held', held_space_id = ${spaceId}, held_at = ${at}
            WHERE id = ${waitId} AND status = 'waiting'
              AND NOT EXISTS (SELECT 1 FROM room_waits o WHERE o.held_space_id = ${spaceId} AND o.status = 'held')`;
          return rows.count;
        });
      },
      ([waitId, spaceId]) => `等房 ${waitId} 留房间 ${spaceId}`,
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
export async function sweepRoomWaits(deps: Pick<Deps, 'sql' | 'config'>, at = new Date()): Promise<number> {
  let n = 0;
  await forEachStore(deps.sql as Sql, async () => {
    n += await settleRoomWaits(deps, at);
  });
  return n;
}

/** 看板上排队等房的客人（还排着的、留了房的），按排队先后；showGuests 为 false 时不给客人称呼 */
export async function loadWaitViews(db: Db, showGuests: boolean): Promise<RoomWaitView[]> {
  const rows = await db<(Omit<RoomWaitView, 'position' | 'guest' | 'heldAt' | 'createdAt'> & { memberName: string | null; guestLabel: string | null; heldAt: Date | null; createdAt: Date })[]>`
    SELECT w.id, w.visit_id, h.code AS tag_code, m.name AS member_name, v.guest_label, w.item_id, i.name AS item_name, w.tier, w.status, w.held_space_id, w.held_at, w.created_at
    FROM room_waits w JOIN visits v ON v.id = w.visit_id JOIN hand_tags h ON h.id = v.tag_id JOIN service_items i ON i.id = w.item_id
    LEFT JOIN members m ON m.id = v.member_id
    WHERE w.store_id = ${currentStoreId()} AND w.status IN ('waiting', 'held') AND v.status = 'open' ORDER BY w.id`;
  return rows.map(({ memberName, guestLabel, ...r }, i) => ({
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
  }));
}

/** 后台给项目配可用房间时的选项：本店在用的技师房、休息大厅床位，按房型分组（没归到房型的在「其他」，只能单独勾房间） */
export async function itemRoomOptions(db: Db): Promise<ItemRoomOptions> {
  const store = currentStoreId();
  const [usage, cats, spaces] = await Promise.all([
    loadUsageRules(db),
    activeCategories(db),
    db<{ id: number; code: string; name: string | null; businessType: string; roomCategoryId: number | null }[]>`
      SELECT sp.id, coalesce(sp.bed_no, sp.code) AS code, sp.display_name AS name, sp.business_type, sp.room_category_id
      FROM spaces sp JOIN floors f ON f.id = sp.floor_id WHERE sp.store_id = ${store} AND sp.active ORDER BY f.sort_order, f.code, coalesce(sp.bed_no, sp.code)`,
  ]);
  const hostable = spaces.filter((s) => {
    const kind = roomKindOf(s.businessType, usage.businessTypes);
    return kind === 'service' || (kind === 'hall' && isLobbyBusinessType(s.businessType));
  });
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

/** 路由（房态中心 registerRoomCenterRoutes 里调）：排队、取消与登记同一组权限；可用房间的选项与改项目同一个权限 */
export function registerRoomWaitRoutes(app: FastifyInstance, deps: Deps, h: { post: preHandlerAsyncHookHandler; board: (req: { actor: Actor }) => Promise<unknown> }) {
  app.post('/api/room-center/waits', { preHandler: h.post }, async (req) => {
    await createWait(deps, req.body, ctxOf(req));
    return h.board(req);
  });
  app.post('/api/room-center/waits/:id/cancel', { preHandler: h.post }, async (req) => {
    await cancelWait(deps, parse(idParam, req.params).id, ctxOf(req));
    return h.board(req);
  });
  // 「结果待确认」：按排队的编号只读查回、确认作废（与排队同一组权限）
  const OpKey = z.object({ key: z.uuid('操作编号格式不正确') });
  app.get('/api/room-center/wait-ops/:key', { preHandler: h.post }, async (req) => lookupWaitOp(deps.sql, parse(OpKey, req.params).key));
  app.post('/api/room-center/wait-ops/:key/abandon', { preHandler: h.post }, async (req) => abandonWaitOp(deps, parse(OpKey, req.params).key, ctxOf(req)));
  app.get('/api/items/room-options', { preHandler: guard('catalog.manage') }, async () => itemRoomOptions(deps.sql));
}
