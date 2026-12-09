// CRM 房态流程优化 P01 需求 1（店主 2026-12-08）：已下单的客人「换房间」——房里几位时只换其中一位。
// 保留原订单与手牌：钟单还是那几张（只改记的房间，与整间换房、钟房的「换房间」同一个函数），明细、金额、开始时间都不动，
// 登记单改到新房间；新房间可以是空房，也可以是还有位置的在用房间（按核定人数拦，需求 3）。原房间还有别的客人照常在用；
// 这一位是最后一位、上过钟的，原房间转待清（与整间换房一样）。两间房各记一条事件（换出、换入，写明是哪张手牌），审计「房态中心 · 换房」。
// 加锁顺序与整间换房相同（docs/LOCKING.md 第 1 节「房态中心」）：两间房的房态行 → 钟单一行（id 升序）→ 新房间的空间一行（共享锁）→ 当前位置 → 登记单。

import { z } from 'zod';
import { MAX_ROOM_NOTE } from '@shared/room-center';
import type { Deps, OpContext } from '../lib/context';
import { writeAudit } from '../lib/audit';
import { conflict, unprocessable } from '../lib/errors';
import { parse } from '../lib/validate';
import { lockServiceSpace, setSessionSpaceTx } from './clockroom';
import { hashRequest } from './frontdesk';
import { assertNoBookingClash, remainingMinutes } from './room-center-conflicts';
import { assertRoomVersion, bumpRoomVersion, logRoomEvent } from './room-center-core';
import { loadRoomCenterRules } from './room-center-fees';
import { assertOpenable, assertRoomCapacity, HOTEL_ELSEWHERE, openRooms, roomCategoryOf, roomOf, runRoomOp } from './room-center-ops';
import { assertItemsFitRoom, takeHeldRoom } from './room-waits';

export const MoveGuestInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  visitId: z.number('请选择换哪一位客人').int().positive('请选择换哪一位客人'),
  toSpaceId: z.number('请选择换到哪间房').int().positive('请选择换到哪间房'),
  expectedVersion: z.number('缺少房态版本号，请刷新页面后重试').int().min(0),
  note: z.string().trim().max(MAX_ROOM_NOTE, `说明最多 ${MAX_ROOM_NOTE} 字`).default(''),
});

/** 单独换一位客人（操作编号记成调度一类 space_dispatch，与整间换房一样；ref 是原房间的「换出」事件） */
export async function moveGuest(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { clientKey: key, ...input } = parse(MoveGuestInput, raw);
  if (input.toSpaceId === spaceId) throw unprocessable('MOVE_SAME', '换到的是同一间房，请换一间');
  await runRoomOp(deps, ctx, { key, opType: 'space_dispatch', requestHash: hashRequest({ op: 'room_move_guest', spaceId, ...input }) }, async (tx, at, today) => {
    const opened = await openRooms(tx, today, [spaceId, input.toSpaceId]);
    const from = roomOf(opened, spaceId);
    const to = roomOf(opened, input.toSpaceId);
    assertRoomVersion(from.version, input.expectedVersion, from.label);
    if (from.kind !== 'service' || to.kind !== 'service') {
      throw unprocessable('MOVE_NOT_SERVICE', from.kind === 'hotel' || to.kind === 'hotel' ? HOTEL_ELSEWHERE : '只有技师服务的房间之间可以单独换一位客人（休息大厅的床位、派对房不行）');
    }
    const guest = from.room.guests.find((g) => Number(g.visit.id) === input.visitId);
    if (!guest) throw conflict('GUEST_NOT_IN_ROOM', `这位客人已经不在 ${from.label}，请刷新后再换`);
    // 并房的房间先拆并再单独换（并房只是显示上连在一起，单独换一位时谁接替主房说不清）
    const merged = opened.versions.get(spaceId)!.mergedInto !== null || [...opened.versions.values()].some((v) => v.mergedInto === spaceId);
    if (merged) throw conflict('MOVE_GUEST_MERGED', `${from.label} 和别的房间并着房：先拆并，再单独换一位；或整间一起换`);
    const [fromCat, toCat] = [await roomCategoryOf(tx, from.room.space), await roomCategoryOf(tx, to.room.space)];
    if (fromCat.key !== toCat.key) {
      throw unprocessable('MOVE_OTHER_TYPE', `${from.label} 是「${fromCat.name}」，${to.label} 是「${toCat.name}」：换房只能换同类型的房间，请换一间「${fromCat.name}」`);
    }
    // 去的房间：空房，或还有位置的在用房间（同房加人一样的核对：维修、待清的不行）
    assertOpenable(to, true, deps.config.timezone);
    // CRM 房态 P02 需求 6：换去的房间在这位还要做的时段里有预约的拒绝
    await assertNoBookingClash(tx, to, at, remainingMinutes(guest.sessions, at), deps.config.timezone);
    assertRoomCapacity(to, [input.visitId], await loadRoomCenterRules(tx));
    const mine = guest.sessions.filter((s) => Number(s.spaceId) === spaceId && s.status !== 'done');
    const itemIds = [...mine.map((s) => Number(s.itemId)), ...(guest.registration?.pendingItemId ? [Number(guest.registration.pendingItemId)] : [])];
    await assertItemsFitRoom(tx, { spaceId: input.toSpaceId, businessType: to.room.space.businessType, roomCategoryId: to.room.space.roomCategoryId, label: to.label, itemIds });
    await takeHeldRoom(tx, { spaceId: input.toSpaceId, label: to.label, visitIds: [input.visitId], at, actorId: ctx.actor.id });
    if (mine.length === 0) await lockServiceSpace(tx, input.toSpaceId);
    for (const s of [...mine].sort((a, b) => Number(a.id) - Number(b.id))) {
      await setSessionSpaceTx(tx, deps, Number(s.id), { spaceId: input.toSpaceId, expectedVersion: s.spaceVersion }, ctx);
    }
    if (guest.registration) await tx`UPDATE room_registrations SET space_id = ${input.toSpaceId} WHERE id = ${Number(guest.registration.id)} AND status = 'open'`;
    // 原房间：这一位走了以后没人了、而且这间房里有人上过钟的，转待清（都还没上钟的不算用过，与整间换房一样）
    const left = from.room.guests.filter((g) => g !== guest);
    if (!left.length && from.room.guests.some((g) => g.sessions.some((s) => s.status !== 'waiting'))) {
      await tx`UPDATE space_room_states SET dirty_at = ${at}, dirty_note = ${`换房换到 ${to.label}`.slice(0, 100)} WHERE space_id = ${spaceId}`;
    }
    await bumpRoomVersion(tx, [spaceId, input.toSpaceId], ctx.actor.id, at);
    const detail = {
      from: from.label,
      to: to.label,
      tags: [guest.visit.tagCode],
      sessions: mine.map((s) => s.sessionNo),
      one: true,
      ...(left.length ? { stay: left.map((g) => g.visit.tagCode) } : {}),
      ...(input.note ? { note: input.note } : {}),
    };
    const first = await logRoomEvent(tx, { spaceId, kind: 'move_out', detail, staffId: ctx.actor.id, at });
    await logRoomEvent(tx, { spaceId: input.toSpaceId, kind: 'move_in', detail, staffId: ctx.actor.id, at });
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'room_center_move', targetType: 'space', targetId: spaceId, detail, ip: ctx.ip, businessDate: today });
    return first;
  });
}
