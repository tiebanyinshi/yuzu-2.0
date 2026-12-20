// CRM 房态流程优化 P01 需求 1（店主 2026-12-08）：已下单的客人「换房间」——房里几位时只换其中一位。
// 保留原订单与手牌：钟单还是那几张（只改记的房间，与整间换房、钟房的「换房间」同一个函数），明细、金额、开始时间都不动，
// 登记单改到新房间；新房间可以是空房，也可以是还有位置的在用房间（按核定人数拦，需求 3）。原房间还有别的客人照常在用；
// 这一位是最后一位、上过钟的，原房间转待清（与整间换房一样）。两间房各记一条事件（换出、换入，写明是哪张手牌），审计「房态中心 · 换房」。
// 计费中最后一位（JG50，店主 2026-12-17）：换到空房或没在计费的有人的房，计费单跟着走；换到正在计费的房，原来那间的房费结到现在挂他（seenRoomFee 核对），他算在那间那一份里。
// 加锁顺序与整间换房相同（docs/LOCKING.md 第 1 节「房态中心」）：两间房的房态行 → 钟单一行（id 升序）→ 新房间的空间一行（共享锁）→ 当前位置 → 登记单。

import { z } from 'zod';
import { MAX_ROOM_NOTE } from '@shared/room-center';
import { formatYuan } from '@shared/money';
import type { Deps, OpContext } from '../lib/context';
import { writeAudit } from '../lib/audit';
import { conflict, unprocessable } from '../lib/errors';
import { parse } from '../lib/validate';
import { lockServiceSpace, setSessionSpaceTx } from './clockroom';
import { assertBillUnlocked, hashRequest, lockVisits } from './frontdesk';
import { assertNoBookingClash, remainingMinutes } from './room-center-conflicts';
import { assertRoomVersion, bumpRoomVersion, logRoomEvent } from './room-center-core';
import { carryFeeRunTx, chargeRoomEndFeeTx, loadRoomCenterRules, quoteRoomFee } from './room-center-fees';
import { endIdleFeeRunsTx, runningFeeRun } from './room-fee-runs-core';
import { assertLobbyBedEmpty, assertMovable, assertMoveRoomType, assertOpenable, assertRoomCapacity, movedOutDirty, openRooms, roomOf, runRoomOp } from './room-center-ops';
import { assertItemsFitRoom, takeHeldRoom } from './room-waits';
import { refuseAsStatusOnly } from './room-center-cards';

export const MoveGuestInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  visitId: z.number('请选择换哪一位客人').int().positive('请选择换哪一位客人'),
  toSpaceId: z.number('请选择换到哪间房').int().positive('请选择换到哪间房'),
  expectedVersion: z.number('缺少房态版本号，请刷新页面后重试').int().min(0),
  note: z.string().trim().max(MAX_ROOM_NOTE, `说明最多 ${MAX_ROOM_NOTE} 字`).default(''),
  /** 最后一位换到正在计费的房（JG50）：原来那间的房费结到现在，经办人看过的金额（与退房的 seenRoomFee 一样）；别的情况不用带 */
  seenRoomFee: z.number().int().min(0).nullable().default(null),
});

/** 单独换一位客人（操作编号记成调度一类 space_dispatch，与整间换房一样；ref 是原房间的「换出」事件） */
export async function moveGuest(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { clientKey: key, ...input } = parse(MoveGuestInput, raw);
  if (input.toSpaceId === spaceId) throw unprocessable('MOVE_SAME', '换到的是同一间房，请换一间');
  const dest = { label: '换去的房间' }; // 康美部（FT-13）被拦时的说法要房号（refuseAsStatusOnly）
  await runRoomOp(deps, ctx, { key, opType: 'space_dispatch', requestHash: hashRequest({ op: 'room_move_guest', spaceId, ...input }) }, async (tx, at, today) => {
    const opened = await openRooms(tx, today, [spaceId, input.toSpaceId]);
    const from = roomOf(opened, spaceId);
    const to = roomOf(opened, input.toSpaceId);
    dest.label = to.label;
    assertRoomVersion(from.version, input.expectedVersion, from.label);
    // 技师服务的房间、休息大厅的床位之间（床位店主 2026-12-18 放开，docs/CRM_ROOM_FLOW.md 第 68 节）
    assertMovable(from, to, await loadRoomCenterRules(tx), true);
    const guest = from.room.guests.find((g) => Number(g.visit.id) === input.visitId);
    if (!guest) throw conflict('GUEST_NOT_IN_ROOM', `这位客人已经不在 ${from.label}，请刷新后再换`);
    // 并房的房间先拆并再单独换（并房只是显示上连在一起，单独换一位时谁接替主房说不清）
    const merged = opened.versions.get(spaceId)!.mergedInto !== null || [...opened.versions.values()].some((v) => v.mergedInto === spaceId);
    if (merged) throw conflict('MOVE_GUEST_MERGED', `${from.label} 和别的房间并着房：先拆并，再单独换一位；或整间一起换`);
    const toCategoryId = await assertMoveRoomType(tx, { label: from.label, space: from.room.space }, { label: to.label, space: to.room.space }, at);
    // 去的房间：空房，或还有位置的在用房间（同房加人一样的核对：维修、待清的不行）
    assertOpenable(to, true, deps.config.timezone);
    assertLobbyBedEmpty(to);
    // 在计费的房里最后一位换走（JG50，店主 2026-12-17：按摩类一间一份房费）：换去的房没在计费的，计费单整张跟过去接着算（下面 carryFeeRunTx；
    // 那间之后不再另开，一间只许一张在计）；换去的房正在计费的，原来那间的房费在换房这一刻收尾、结到现在挂他，他过去以后算在那一张里
    const left = from.room.guests.filter((g) => g !== guest);
    const settle = !left.length && to.room.guests.length > 0 && (await runningFeeRun(tx, spaceId)) && (await runningFeeRun(tx, input.toSpaceId)) ? await settleBeforeJoin() : null;
    async function settleBeforeJoin() {
      const fee = await quoteRoomFee(tx, from.room, at, await loadRoomCenterRules(tx));
      if (!fee || fee.amount <= 0) return { fee: null, billId: 0 };
      if (fee.visitId !== input.visitId) {
        throw conflict('FEE_RUN_PAYER_OTHER', `${from.label} 的房费挂在手牌 ${fee.tagCode}：先在这间「改由哪张手牌付」改成手牌 ${guest!.visit.tagCode}，再换房`);
      }
      const over = fee.overMinutes > 0 ? `已超过规定时间 ${fee.overMinutes} 分钟（${fee.priceText}），` : '';
      if (input.seenRoomFee === null) {
        throw unprocessable('ROOM_FEE_CONFIRM', `${to.label} 正在计费：${from.label} ${over}房费 ${formatYuan(fee.amount)} 要结到现在、记进手牌 ${fee.tagCode} 的消费，请看过金额、确认以后再换`, {
          roomFee: fee.amount,
        });
      }
      if (input.seenRoomFee !== fee.amount) throw conflict('ROOM_FEE_CHANGED', `房费在你看过以后变了（现在 ${formatYuan(fee.amount)}），请重新看一遍再换`, { roomFee: fee.amount });
      // 来访 → 账单（与退房同一个顺序：房态行之后、钟单与登记单之前）
      const v = (await lockVisits(tx, [input.visitId])).get(input.visitId)!;
      const [bill] = await tx<{ id: number; status: string }[]>`SELECT id, status FROM bills WHERE id = ${v.billId} FOR UPDATE`;
      if (bill!.status !== 'open') throw conflict('BILL_CLOSED', `手牌 ${fee.tagCode} 的账单已结束，请刷新`);
      assertBillUnlocked(v, fee.tagCode);
      return { fee, billId: Number(bill!.id) };
    }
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
    // 第 3 批 3b：换去的房间空着、剩下没收尾的计费单（那间房从别的路径空出来的）先收尾，不接着它算；有人的不动
    await endIdleFeeRunsTx(tx, [input.toSpaceId], at, ctx.actor.id);
    if (guest.registration) await tx`UPDATE room_registrations SET space_id = ${input.toSpaceId} WHERE id = ${Number(guest.registration.id)} AND status = 'open'`;
    // 第 3 批 3b：最后一位换到空房，在计费的计费单跟着换过去、接一段（登记单之后锁计费单）。
    // 房里还有别人的，计费单留在原来的房间接着算（这一位开始计费的也一样，房费照旧挂给他，见 quoteRoomFee）
    if (settle) {
      // 原来那间的房费结到现在（登记单已改到新房间，原来那间空了）：照退房记一行、计费单收尾
      if (settle.fee) {
        await chargeRoomEndFeeTx(tx, settle.fee, {
          registrationId: Number(guest.registration!.id),
          spaceId,
          label: from.label,
          businessType: from.room.space.businessType,
          code: from.room.space.code,
          billId: settle.billId,
          key,
          at,
          today,
          staffId: ctx.actor.id,
        });
      }
      await endIdleFeeRunsTx(tx, [spaceId], at, ctx.actor.id);
    } else if (!left.length) {
      await carryFeeRunTx(tx, {
        fromSpaceId: spaceId,
        to: { spaceId: input.toSpaceId, room: to.room.space.code, label: to.label, categoryId: toCategoryId },
        at,
        staffId: ctx.actor.id,
      });
    }
    // 原房间：这一位走了以后没人了、而且这间房里有人上过钟的，转待清（都还没上钟的不算用过，与整间换房一样；休息大厅的床位照退房，movedOutDirty）
    if (!left.length && movedOutDirty(from.room)) {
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
  }).catch(refuseAsStatusOnly(ctx.actor, dest));
}
