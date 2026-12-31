// 钟房选房间时的房间检查（防并发第一期 BK8，店主 2026-12-22；docs/PENDING_DECISIONS.md）。
//   · 超过核定人数：默认拦（跟后台「房态中心规则」的「按核定人数拦」走，没填核定人数的房间不拦）；换房间这一步值班经理以上写原因可以放行；
//   · 房里有别的客人、还没满：只提醒——页面带着「看过谁在里面」再提交就照常排进去。没带这一项的（旧页面、直接调接口）不问，照旧排。
// 两边同时往一间房排人：钟房与房态中心都先锁这间房的房态行再数人，后到的数得到先到的那位。
// 锁：房态行（带并房的几间，id 升序）→ 之后照原来的顺序（派钟、补派：来访 → 账单 → 技师队列……；换房间：钟单 → 新房间共享锁），与房态中心同向。
// 客人在座位屏、包房屏自己下的单不走这里（那是他已经坐着的位置）。

import { z } from 'zod';
import { ROOM_FULL_CODE, ROOM_OCCUPIED_CODE, type RoomTaken } from '@shared/clock-rooms';
import { spaceLabel } from '@shared/spaces';
import { GRANT_APPROVER_PERMISSION } from '@shared/grants';
import { can } from '@shared/permissions';
import { consumeRoomOverCapacityGrant } from '../auth/grants';
import type { Tx } from '../db';
import type { Deps, OpContext } from '../lib/context';
import { conflict, unprocessable } from '../lib/errors';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';
import { currentStoreId } from '../lib/store-context';
import { clockroomBoard, setSessionSpaceTx } from './clockroom';
import { businessDate } from './frontdesk';
import { loadRoomCenterRules } from './room-center-fees';
import { assertRoomCapacity, openRooms, roomFullText, roomOf } from './room-center-ops';
import { assertSessionFitsSpace } from './room-waits';

/** 派钟、补派、一次派多张：选了房间的先锁房态行、核对核定人数（一批里进同一间的一起数）。超了整笔不派 */
export async function assertDispatchRooms(tx: Tx, deps: Deps, wants: { spaceId?: number | null; visitId: number }[], at: Date) {
  const rooms = new Map<number, number[]>();
  for (const w of wants) if (w.spaceId != null) rooms.set(w.spaceId, [...(rooms.get(w.spaceId) ?? []), w.visitId]);
  if (rooms.size === 0) return;
  const opened = await openRooms(tx, await businessDate(tx, deps, at), [...rooms.keys()]);
  const rules = await loadRoomCenterRules(tx);
  for (const [spaceId, visitIds] of rooms) assertRoomCapacity(roomOf(opened, spaceId), visitIds, rules);
}

export const SessionSpaceInput = z.object({
  /** 换到的房间；null 为清掉房间 */
  spaceId: z.number().int().positive().nullable(),
  /**
   * 页面上看到的房间版本号（每换一次加 1）：对不上就拒绝，不悄悄覆盖。只比房间会漏掉「A 换成 C 又换回 A」，
   * 超时后迟到的「A → B」旧请求就会盖掉后来的修改；版本号只增不减，中间有过任何修改都对不上
   */
  expectedVersion: z.number().int().min(0),
  /** 看过、确认要排在一起的（房里现在的客人，来访编号）；带了才问「房里有人」。旧页面不带 */
  seenVisitIds: z.array(z.number().int().positive()).max(100).optional(),
  /** 超过核定人数照样安排：原因；自己不是值班经理以上的另带授权编号 */
  over: z.object({ reason: z.string('请填写原因').trim().min(2, '请填写原因（至少 2 个字）').max(60, '原因最多 60 个字'), grantId: z.uuid('授权编号不正确，请重新授权').optional() }).optional(),
});

/** 这个钟要排进去的房间：还装不装得下、有没有别人。返回要记进审计的（超员放行：谁放的、原因、房里几位） */
async function checkRoom(tx: Tx, deps: Deps, sessionId: number, visitId: number, input: z.output<typeof SessionSpaceInput> & { spaceId: number }, at: Date, ctx: OpContext) {
  const { spaceId, seenVisitIds, over } = input;
  const x = roomOf(await openRooms(tx, await businessDate(tx, deps, at), [spaceId]), spaceId);
  const others = x.room.guests.filter((g) => Number(g.visit.id) !== visitId);
  // 这位客人本来就在这间：不多一个人
  if (others.length < x.room.guests.length || others.length === 0) return {};
  const guestIds = others.map((g) => Number(g.visit.id));
  const taken: RoomTaken = {
    spaceId,
    visitId,
    room: x.label,
    capacity: Number(x.room.space.capacity ?? 0) || null,
    guests: others.map((g) => ({ visitId: Number(g.visit.id), tagCode: g.visit.tagCode })),
  };
  const full = roomFullText(x, [visitId], await loadRoomCenterRules(tx));
  if (full !== null) {
    if (!over) throw conflict(ROOM_FULL_CODE, full, { taken });
    let approver = ctx.actor.displayName;
    let reason = over.reason;
    if (!can(ctx.actor, GRANT_APPROVER_PERMISSION.room_over_capacity)) {
      if (!over.grantId) throw unprocessable('GRANT_REQUIRED', `${full}；一定要安排，请值班经理、店总或店主授权`);
      const g = await consumeRoomOverCapacityGrant(tx, { grantId: over.grantId, actor: ctx.actor, spaceId, visitId, guestIds, usedRef: `technician_session:${sessionId}` });
      approver = g.approverName;
      reason = g.reason;
    }
    return { overCapacity: { capacity: taken.capacity, here: taken.guests.map((g) => g.tagCode), approver, reason } };
  }
  if (seenVisitIds && guestIds.some((id) => !seenVisitIds.includes(id))) {
    throw conflict(ROOM_OCCUPIED_CODE, `${x.label} 里已经有手牌 ${taken.guests.map((g) => g.tagCode).join('、')}，还没有排进去；确定要排在一起再确认一次`, { taken });
  }
  return {};
}

/** 派钟后改服务的房间、补选房间（前台挂账建的钟单没有房间）、清掉房间 */
export async function setSessionSpace(deps: Deps, id: number, raw: unknown, ctx: OpContext) {
  const input = parse(SessionSpaceInput, raw);
  await withTx(deps.sql, async (tx) => {
    // 房态行最先锁（房间没变的不用看）；钟单、版本号、客人在不在店由后面锁住钟单以后核对
    const [s] = await tx<{ visitId: number; spaceId: number | null }[]>`SELECT visit_id, space_id FROM technician_sessions WHERE id = ${id} AND store_id = ${currentStoreId()}`;
    const { spaceId } = input;
    const note = s && spaceId !== null && Number(s.spaceId) !== spaceId ? await checkRoom(tx, deps, id, Number(s.visitId), { ...input, spaceId }, ctx.at ?? new Date(), ctx) : {};
    // 8.1.37：在房态中心登记了房间的客人，钟单的房间跟着登记走——钟房这里只改钟单会让客人同时出现在两间房（登记那间、钟单那间），
    // 要换到房态中心「换房」（客人、钟单一起挪，锁两间房的房态）
    const [reg] = await tx<{ spaceId: number; code: string; displayName: string }[]>`
      SELECT r.space_id, coalesce(sp.bed_no, sp.code) AS code, sp.display_name FROM technician_sessions s
      JOIN room_registrations r ON r.visit_id = s.visit_id AND r.status = 'open'
        AND (s.id >= r.session_id OR (s.space_id = r.space_id AND s.status IN ('waiting', 'serving')))
      JOIN spaces sp ON sp.id = r.space_id
      WHERE s.id = ${id}`;
    if (reg && Number(reg.spaceId) !== input.spaceId) {
      throw conflict('SESSION_REGISTERED', `这位客人在房态中心登记在 ${spaceLabel(reg.code, reg.displayName)}，换房请到房态中心点「换房」（客人和钟一起换）`);
    }
    // 店主 2026-12-15 需求 4：补选、改到的房间要能做这张钟单的项目（在 lockServiceSpace 确认目标为在用可售技师房后再核对）
    const fitCheck = input.spaceId !== null ? () => assertSessionFitsSpace(tx, id, input.spaceId!) : undefined;
    await setSessionSpaceTx(tx, deps, id, input, ctx, note, fitCheck);
  });
  return clockroomBoard(deps.sql, deps);
}
