// 只开房（房间价格表 5e-2b，店主 2026-12-16 JG6、FJ6、FJ52，docs/ROOM_PRICE_TABLE.md 第 4.2 节、第 8 节第 3 条）：
// 足浴包房、棋牌房这类按小时（或只卖套餐）收的房，客人只用房、不做项目也能开：写一张「只开房」登记单（kind = room，迁移 1006），
// 不挂账、不派钟，房间算在用；开房时前台照房型「开房时问不问计费」接着点「开始计费」或「暂不计费」（开始计费走 room-fee-runs.ts，
// 从开房那一刻起按价格表收），以后在房里加项目照常走「加项目」。只在门店开关「新房费计价」开着、这间房的房型在价格表里是按小时 /
// 只卖套餐时能用（按摩后计时的房下钟后才计费，不只开房；关着时照旧要先选项目）。
// 锁：房态行（openRooms）→ 登记单（这位客人在别处的，assertNotRegistered）→ 排队等房（takeHeldRoom）→ 来访，与登记、休息同一顺序
// （docs/LOCKING.md「房态中心」）。操作编号记成调度一类 space_dispatch，ref 是房间事件。

import { z } from 'zod';
import { MAX_ROOM_NOTE } from '@shared/room-center';
import { newRoomFeeApplies } from '@shared/room-center-rules';
import type { Tx } from '../db';
import type { Deps, OpContext } from '../lib/context';
import { conflict, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { parse } from '../lib/validate';
import { assertOpen, hashRequest, lockVisits } from './frontdesk';
import { assertRoomVersion, bumpRoomVersion, logRoomEvent } from './room-center-core';
import { loadRoomCenterRules } from './room-center-fees';
import { assertNotRegistered, assertOpenable, assertRoomCapacity, openRooms, roomCategoryOf, roomOf, runRoomOp } from './room-center-ops';
import { feePlansByCategory, feeSourceOf, pricePlansByCategory } from './room-fee-plans';
import { endIdleFeeRunsTx } from './room-fee-runs-core';
import { tagCodeInput, visitOfTag } from './room-tag-guest';
import { takeHeldRoom } from './room-waits';

export const OpenRoomInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  expectedVersion: z.number('缺少房态版本号，请刷新页面后重试').int().min(0),
  tagCode: tagCodeInput('请填写手牌号'),
  /** 同房加人：这间房已经有人，再加一位只用房的 */
  join: z.boolean().default(false),
  note: z.string().trim().max(MAX_ROOM_NOTE, `备注最多 ${MAX_ROOM_NOTE} 字`).default(''),
});

/** 不挂项目的登记（只开房 room、大厅床位休息 rest）：建登记单、记事件与审计，返回事件编号。没有出单员，记经办人 */
export async function registerWithoutItem(
  tx: Tx,
  ctx: OpContext,
  a: { spaceId: number; label: string; visitId: number; tagCode: string; note: string; key: string; kind: 'room' | 'rest'; at: Date; today: string },
): Promise<number> {
  const { spaceId, at } = a;
  const seller = ctx.actor.displayName || ctx.actor.username;
  const [reg] = await tx<{ id: number }[]>`
    INSERT INTO room_registrations (space_id, visit_id, session_id, seller_no, seller_name, note, opened_at, opened_by, open_key, overnight, kind)
    VALUES (${spaceId}, ${a.visitId}, NULL, ${ctx.actor.username.slice(0, 32)}, ${seller.slice(0, 32)}, ${a.note}, ${at}, ${ctx.actor.id}, ${a.key}, false, ${a.kind})
    RETURNING id`;
  await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
  const detail = { room: a.label, tag: a.tagCode, ...(a.kind === 'room' ? { roomOnly: true } : { rest: true }), seller, ...(a.note ? { note: a.note } : {}) };
  const eventId = await logRoomEvent(tx, { spaceId, kind: 'register', registrationId: Number(reg!.id), detail, staffId: ctx.actor.id, at });
  await auditOp(tx, ctx, { action: 'room_center_register', targetType: 'space', targetId: spaceId, detail, businessDate: a.today });
  return eventId;
}

/** 只开房：客人不做项目、只用房（按小时 / 只卖套餐的房）。开没开始计费另由前台点（FJ6） */
export async function openRoomOnly(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { clientKey: key, ...input } = parse(OpenRoomInput, raw);
  await runRoomOp(deps, ctx, { key, opType: 'space_dispatch', requestHash: hashRequest({ op: 'room_open_only', spaceId, ...input }) }, async (tx, at, today) => {
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    assertRoomVersion(x.version, input.expectedVersion, x.label);
    if (x.kind !== 'service') throw unprocessable('OPEN_ONLY_KIND', `${x.label} 不是包房：只开房只用于足浴包房、棋牌房这类按小时收的房`);
    const rules = await loadRoomCenterRules(tx);
    if (!rules.newRoomFee.enabled || !newRoomFeeApplies(rules, at)) {
      throw unprocessable('NEW_ROOM_FEE_OFF', '门店还没打开「新房费计价」：照原来的规矩，开房先选项目');
    }
    const cat = await roomCategoryOf(tx, x.room.space);
    const categoryId = cat.key.startsWith('c') ? Number(cat.key.slice(1)) : null;
    const source = feeSourceOf(categoryId, await pricePlansByCategory(tx), await feePlansByCategory(tx));
    const mode = source?.kind === 'price' ? source.price.plan.mode : source?.kind === 'legacy' ? source.plan.mode : null;
    if (mode !== 'hourly' && mode !== 'package') {
      throw unprocessable('OPEN_ONLY_PLAN', `${x.label} 的房型「${cat.name}」${mode === 'massage' ? '是按摩后计时（下钟后才计费），开房要选项目' : '不按小时收'}：只开房只用于按小时、只卖套餐的房`);
    }
    assertOpenable(x, input.join, deps.config.timezone);
    if (input.join && x.room.guests.length === 0) throw conflict('ROOM_EMPTY', `${x.label} 现在没有客人：直接开房，不用「同房加人」`);
    const guest = await visitOfTag(tx, input.tagCode, '，请核对牌号；客人要先在发卡台接待、领手牌');
    const visitId = Number(guest.id);
    assertRoomCapacity(x, [visitId], rules);
    await assertNotRegistered(tx, visitId, input.tagCode, ctx.actor.id, at, { spaceId, label: x.label });
    await takeHeldRoom(tx, { spaceId, label: x.label, visitIds: [visitId], at, actorId: ctx.actor.id });
    assertOpen((await lockVisits(tx, [visitId])).get(visitId)!);
    // 从没人到有人：别的路径空出这间房、没收尾的旧计费单先收尾，新开的房不接着它算（与登记一样）
    if (x.room.guests.length === 0) await endIdleFeeRunsTx(tx, [spaceId], at, ctx.actor.id);
    return registerWithoutItem(tx, ctx, { spaceId, label: x.label, visitId, tagCode: input.tagCode, note: input.note, key, kind: 'room', at, today });
  });
}
