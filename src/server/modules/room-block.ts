// 康美房态的「占用」（店主 2026-12-18，docs/CRM_ROOM_FLOW.md 第 70 节、docs/PENDING_DECISIONS.md RF129–RF133；迁移 1020）：
//   · 改房态多一样「占用」：空闲、已预订的房间才能占，必须写原因（2–100 字）；已经占着的再提交一次是改原因；
//   · 占用的房间不参与自动派房、排队等房留房，不能登记（安排项目）、只开房、开单、换进来、派钟、计费、安排休息、虫洞入住——
//     各处的拦法在 room-center-ops.ts 的 assertOpenable、room-state.ts 的 assertSpaceNotBlocked、room-center-hall.ts；
//   · 要用先「取消占用」，回到占用以前的样子（今天有预订的回到已预订，否则空闲）。
// 与维修、恢复一样走改房态的外壳（room-center-ops.ts 的 changeState：操作编号类型 space_state、锁房态行、核对版本号、记房间事件与审计），
// 权限也一样（客房打扫、维修，或房间调度）。客房有自己的改房态，不在这里占。

import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import { MAX_BLOCK_REASON, MAX_ROOM_NOTE, ROOM_STATUS_LABELS, type RoomBlock } from '@shared/room-center';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { conflict } from '../lib/errors';
import { parse } from '../lib/validate';
import type { StateRow } from './room-center-core';
import { changeState, spaceBusy } from './room-center-ops';

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');
const expectedVersion = z.number('缺少房态版本号，请刷新页面后重试').int().min(0);

export const BlockInput = z.object({
  clientKey,
  reason: z.string('请填写占用原因').trim().min(2, '请填写占用原因（至少 2 个字）').max(MAX_BLOCK_REASON, `原因最多 ${MAX_BLOCK_REASON} 字`),
  expectedVersion,
});

/**
 * 占用：空闲、已预订的房间才能占，必须写原因；已经占着的再提交一次是改原因（占用的时刻不变，经办人记改的人）。
 * 与设维修一样，房态行之后锁空间一行再看有没有人（spaceBusy）：派钟、开单先锁同一行再读「占用」，不会一边占了一边刚好派进去。
 * 维修的房间不能占（先恢复使用），占着的也不能设维修——两样不叠在一起
 */
export async function setBlock(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(BlockInput, raw);
  await changeState(deps, spaceId, input, 'block', ctx, async (tx, x, at) => {
    if (x.st.inUse || (await spaceBusy(tx, spaceId))) throw conflict('ROOM_IN_USE', `${x.label} 正在用，不能占用：先退房（或下钟、结束使用）`);
    const update = !!x.room.state?.blockedAt;
    if (!update && x.st.status !== 'free' && x.st.status !== 'booked') {
      throw conflict('ROOM_NOT_FREE', `${x.label} 现在${ROOM_STATUS_LABELS[x.st.status]}：空闲、已预订的房间才能占用，请刷新`);
    }
    await tx`
      UPDATE space_room_states SET blocked_at = ${update ? tx`blocked_at` : at}, blocked_reason = ${input.reason}, blocked_by = ${ctx.actor.id}
      WHERE space_id = ${spaceId}`;
    return { reason: input.reason, ...(update ? { update: true, from: x.room.state!.blockedReason } : {}) };
  });
}

export const UnblockInput = z.object({ clientKey, expectedVersion, note: z.string().trim().max(MAX_ROOM_NOTE, `说明最多 ${MAX_ROOM_NOTE} 字`).default('') });

/** 取消占用：回到占用以前的样子（今天有预订的回到已预订，否则空闲）；占用的原因与时刻记进这一条事件留底 */
export async function unblockRoom(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(UnblockInput, raw);
  await changeState(deps, spaceId, input, 'unblock', ctx, async (tx, x) => {
    const st = x.room.state;
    if (!st?.blockedAt) throw conflict('NOT_BLOCKED', `${x.label} 没有占用，请刷新`);
    await tx`UPDATE space_room_states SET blocked_at = NULL, blocked_reason = NULL, blocked_by = NULL WHERE space_id = ${spaceId}`;
    return { reason: st.blockedReason, since: new Date(st.blockedAt).toISOString(), ...(input.note ? { note: input.note } : {}) };
  });
}

/** 看板卡片上的占用（没占用为 null） */
export const blockOf = (st: Pick<StateRow, 'blockedAt' | 'blockedReason' | 'blockedByName'> | null | undefined): RoomBlock | null =>
  st?.blockedAt ? { reason: st.blockedReason ?? '', at: new Date(st.blockedAt).toISOString(), byName: st.blockedByName ?? '' } : null;

/** 房间历史里「占用」「取消占用」那一行的说明 */
export function blockEventText(kind: 'block' | 'unblock', d: Record<string, unknown>, since: (iso: string) => string): string {
  const s = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '');
  if (kind === 'block') return [d.update ? `改占用原因${s('from') ? `（原来：${s('from')}）` : ''}` : '', s('reason')].filter(Boolean).join(' · ');
  return [`取消占用${s('reason') ? `（${s('reason')}）` : ''}`, s('since') ? `${since(s('since'))} 起占用` : '', s('note')].filter(Boolean).join(' · ');
}

/** 路由：与维修、恢复同一个权限（housekeep：客房打扫、维修，或房间调度） */
export function registerBlockRoutes(
  app: FastifyInstance,
  deps: Deps,
  h: { housekeep: preHandlerAsyncHookHandler; board: (req: { actor: Actor }) => Promise<unknown>; space: (req: { params: unknown }) => Promise<number> },
) {
  app.post('/api/room-center/rooms/:id/block', { preHandler: h.housekeep }, async (req) => {
    await setBlock(deps, await h.space(req), req.body, ctxOf(req));
    return h.board(req);
  });
  app.post('/api/room-center/rooms/:id/unblock', { preHandler: h.housekeep }, async (req) => {
    await unblockRoom(deps, await h.space(req), req.body, ctxOf(req));
    return h.board(req);
  });
}
