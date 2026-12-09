// 休息大厅床位上休息的客人（8.3.57，店主 2026-12-04「按需求方」，PENDING_DECISIONS FL5，房11；设计见 docs/ROOM_FL_V8357.md 第 2 节）：
//   · 发卡台发牌后、或房态里点一张空床位，把客人安排在床位上休息：写一张「休息」登记单（kind = rest），不挂账、不派钟，床位算在用；
//   · 就地加项目：走房态的「加项目」（addRoomItem），加出来的钟补到这张登记单上；钟下了客人还在床位上（不按 FT-12「下钟即空」）；
//   · 离开床位：走这张床位的「退房」（checkoutRoom，与别的房间同一套核对）；客人去别处登记、结账离店也一起收尾。之后床位转待清。
// 锁：房态行 → 登记单（这位客人在别处的，id 升序）→ 排队等房的一行（1206-05）→ 来访（与登记、候排同一顺序，docs/LOCKING.md「房态中心」）。

import { z } from 'zod';
import { normalizeTagCode, TAG_CODE_PATTERN } from '@shared/frontdesk';
import { isLobbyBusinessType, MAX_ROOM_NOTE } from '@shared/room-center';
import { writeAudit } from '../lib/audit';
import type { Deps, OpContext } from '../lib/context';
import { conflict, unprocessable } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';
import { parse } from '../lib/validate';
import { assertOpen, businessDate, hashRequest, lockVisits, runIdempotent, saveKey } from './frontdesk';
import { bumpRoomVersion, logRoomEvent } from './room-center-core';
import { assertNotRegistered, assertOpenable, openRooms, roomOf } from './room-center-ops';
import { takeHeldRoom } from './room-waits';

export const RestInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  tagCode: z
    .string('请填写手牌号')
    .transform((v) => normalizeTagCode(v))
    .pipe(z.string().min(1, '请填写手牌号').regex(TAG_CODE_PATTERN, '牌号格式不正确（例如 A023、1088）')),
  note: z.string().trim().max(MAX_ROOM_NOTE, `备注最多 ${MAX_ROOM_NOTE} 字`).default(''),
});

/**
 * 安排客人在这张休息大厅的床位上休息。出单员记经办人（休息不挂账，没有出单员）。
 * 操作编号照候排记成挂账一类（bill_post，指向这次来访），原样重提得到同一个结果
 */
export async function restOnBed(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(RestInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'room_rest', spaceId, ...payload });
  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const today = await businessDate(tx, deps, at);
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    if (x.kind !== 'hall' || !isLobbyBusinessType(x.room.space.businessType)) {
      throw unprocessable('NOT_LOBBY_BED', `${x.label} 不是休息大厅的床位：安排休息只用于休息大厅（技师服务的房间请用「登记」）`);
    }
    assertOpenable(x, false, deps.config.timezone);
    const [guest] = await tx<{ id: number }[]>`
      SELECT v.id FROM visits v JOIN hand_tags t ON t.id = v.tag_id
      WHERE t.code = ${input.tagCode} AND v.status = 'open' AND t.store_id = ${currentStoreId()}`;
    if (!guest) throw conflict('TAG_NOT_IN_STORE', `手牌 ${input.tagCode} 没有在店客人，请核对牌号；客人要先在发卡台接待、领手牌`);
    const visitId = Number(guest.id);
    // 一位客人同时只登记在一个地方：在别的床位上钟都下了（或也是休息）的，那张收尾（离开那张床位）；别的房间里的拒绝
    await assertNotRegistered(tx, visitId, input.tagCode, ctx.actor.id, at);
    // 1206-05：床位留给了排队等房的别的客人的不能安排（留给的就是这位客人的，这一位的排队结束）
    await takeHeldRoom(tx, { spaceId, label: x.label, visitIds: [visitId], at, actorId: ctx.actor.id });
    assertOpen((await lockVisits(tx, [visitId])).get(visitId)!);
    await saveKey(tx, key, 'bill_post', requestHash, visitId, ctx.actor.id);
    const [reg] = await tx<{ id: number }[]>`
      INSERT INTO room_registrations (space_id, visit_id, session_id, seller_no, seller_name, note, opened_at, opened_by, open_key, overnight, kind)
      VALUES (${spaceId}, ${visitId}, NULL, ${ctx.actor.username.slice(0, 32)}, ${(ctx.actor.displayName || ctx.actor.username).slice(0, 32)}, ${input.note},
              ${at}, ${ctx.actor.id}, ${key}, false, 'rest')
      RETURNING id`;
    await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
    const detail = { room: x.label, tag: input.tagCode, rest: true, seller: ctx.actor.displayName || ctx.actor.username, ...(input.note ? { note: input.note } : {}) };
    await logRoomEvent(tx, { spaceId, kind: 'register', registrationId: Number(reg!.id), detail, staffId: ctx.actor.id, at });
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'room_center_register', targetType: 'space', targetId: spaceId, detail, ip: ctx.ip, businessDate: today });
    return visitId;
  });
}
