// 休息大厅床位上休息的客人（8.3.57，店主 2026-12-04「按需求方」，PENDING_DECISIONS FL5，房11；设计见 docs/ROOM_FL_V8357.md 第 2 节）：
//   · 发卡台发牌后、或房态里点一张空床位，把客人安排在床位上休息：写一张「休息」登记单（kind = rest），不挂账、不派钟，床位算在用；
//   · 就地加项目：走房态的「加项目」（addRoomItem），加出来的钟补到这张登记单上；钟下了客人还在床位上（不按 FT-12「下钟即空」）；
//   · 离开床位：走这张床位的「退房」（checkoutRoom，与别的房间同一套核对）；客人去别处登记、结账离店也一起收尾。之后床位转待清。
// 锁：房态行 → 登记单（这位客人在别处的，id 升序）→ 排队等房的一行（1206-05）→ 来访（与登记、候排同一顺序，docs/LOCKING.md「房态中心」）。

import { z } from 'zod';
import { isLobbyBusinessType, MAX_ROOM_NOTE } from '@shared/room-center';
import { isWormholeType } from '@shared/room-center-rules';
import type { Deps, OpContext } from '../lib/context';
import { unprocessable } from '../lib/errors';
import { parse } from '../lib/validate';
import { assertOpen, businessDate, hashRequest, lockVisits, runIdempotent, saveKey } from './frontdesk';
import { openRefusalFor } from './room-center-cards';
import { loadRoomCenterRules } from './room-center-fees';
import { registerWithoutItem } from './room-center-open';
import { assertNotRegistered, assertOpenable, openRooms, roomOf } from './room-center-ops';
import { tagCodeInput, visitOfTag } from './room-tag-guest';
import { takeHeldRoom } from './room-waits';

export const RestInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  tagCode: tagCodeInput('请填写手牌号'),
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
  const dest = { label: '这张床位' }; // 康美部（FT-13）被拦时的说法要房号（openRefusalFor）
  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const today = await businessDate(tx, deps, at);
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    dest.label = x.label;
    // 虫洞位不算床位（店主 2026-12-15 需求 3：不走康美养生那一套），业态带「大厅」也不行
    if (x.kind !== 'hall' || !isLobbyBusinessType(x.room.space.businessType) || isWormholeType(await loadRoomCenterRules(tx), x.room.space.businessType)) {
      throw unprocessable('NOT_LOBBY_BED', `${x.label} 不是休息大厅的床位：安排休息只用于休息大厅（技师服务的房间请用「登记」）`);
    }
    assertOpenable(x, false, deps.config.timezone);
    const guest = await visitOfTag(tx, input.tagCode, '，请核对牌号；客人要先在发卡台接待、领手牌');
    const visitId = Number(guest.id);
    // 一位客人同时只登记在一个地方：在别的床位上钟都下了（或也是休息）的，那张收尾（离开那张床位）；别的房间里的拒绝
    await assertNotRegistered(tx, visitId, input.tagCode, ctx.actor.id, at, { spaceId, label: x.label });
    // 1206-05：床位留给了排队等房的别的客人的不能安排（留给的就是这位客人的，这一位的排队结束）
    await takeHeldRoom(tx, { spaceId, label: x.label, visitIds: [visitId], at, actorId: ctx.actor.id });
    assertOpen((await lockVisits(tx, [visitId])).get(visitId)!);
    await saveKey(tx, key, 'bill_post', requestHash, visitId, ctx.actor.id);
    await registerWithoutItem(tx, ctx, { spaceId, label: x.label, visitId, tagCode: input.tagCode, note: input.note, key, kind: 'rest', at, today });
    return visitId;
  }).catch((e: unknown) => {
    throw openRefusalFor(ctx.actor, dest.label)(e);
  });
}
