// 康美部的房内项目操作与房态作用域辅助接口（迁移 1019，店主 2026-12-19 迁移 1033 扩展）：
//   · 仅适用技师房、休息床位和已开的轰趴房；不授予通用钟房权限或前台发卡台权限；
//   · 退项目、补单、切换过夜均严格限定在房间作用域内；
//   · 房内消费明细、预结单、刷卡查牌号与房态挂账幂等查回/作废均按房态作用域隔离，不开放通用 /api/frontdesk/* 接口。
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import type { FrontdeskOpLookup } from '@shared/frontdesk';
import { can } from '@shared/permissions';
import { hostsTechnicians, partyHostsItems, roomKindOf, type RoomCard } from '@shared/room-center';
import { parseRoomKey } from '@shared/room-orders';
import { guardAny } from '../auth/guard';
import { readSnapshot, type Db } from '../db';
import { ctxOf, type Actor, type Deps } from '../lib/context';
import { forbidden, notFound } from '../lib/errors';
import { idParam, parse } from '../lib/validate';
import { currentStoreId } from '../lib/store-context';
import { loadUsageRules } from './usages';
import { loadRoomCenterRules } from './room-center-fees';
import { startSession, finishSession, voidSession } from './clockroom';
import { arriveCore } from './clockroom-arrive';
import { changeSessionItem } from './clockroom-change';
import { settleQuietly } from './room-waits';
import { currentVisitIds } from './room-orders';
import { tagByCard } from './frontdesk/tags';
import { abandonFrontdeskOp, getVisit, lookupFrontdeskOp } from './frontdesk/visits';
import { previewCheckout } from './frontdesk/checkout';

export const roomSessionCard = (r: Pick<RoomCard, 'kind' | 'businessType' | 'wormhole' | 'usageOpen'>) =>
  hostsTechnicians(r.kind, r.businessType, !!r.wormhole) || (!!r.usageOpen && partyHostsItems(r.kind, r.businessType, !!r.wormhole));

/** 核对空间属于技师房、休息床位或已开的轰趴房（仅允许在这些空间上通过 room.session 操作项目/退项目/补单/切换过夜） */
export async function assertRoomSessionSpace(deps: Deps, spaceId: number): Promise<void> {
  const [sp] = await deps.sql<{ businessType: string; usageOpen: boolean }[]>`
    SELECT s.business_type, EXISTS(SELECT 1 FROM space_usages u WHERE u.space_id=s.id AND u.store_id=s.store_id AND u.status='open') AS usage_open
    FROM spaces s WHERE s.id=${spaceId} AND s.store_id=${currentStoreId()}`;
  if (!sp) throw notFound('房间不存在，请刷新');
  const [usage, rules] = await Promise.all([loadUsageRules(deps.sql), loadRoomCenterRules(deps.sql)]);
  const kind = roomKindOf(sp.businessType, usage.businessTypes);
  const wormhole = rules.wormhole.businessTypes.includes(sp.businessType);
  if (!hostsTechnicians(kind, sp.businessType, wormhole) && !(sp.usageOpen && partyHostsItems(kind, sp.businessType, wormhole))) {
    throw forbidden('请在技师房、休息床位或已开的轰趴房里操作项目');
  }
}

export function roomSessionGuard(deps: Deps): preHandlerAsyncHookHandler[] {
  return [
    guardAny('technician.dispatch', 'room.session'),
    async (req) => {
      if (can(req.actor, 'technician.dispatch') && can(req.actor, 'frontdesk.operate')) return;
      if (!can(req.actor, 'room.session')) throw forbidden();
      const { id } = parse(idParam, req.params);
      await assertRoomSessionSpace(deps, id);
    },
  ];
}

/** 房态补单守卫：原「钟房派钟 + 前台挂账 + 补录纸质单」照旧；有「房内项目操作」（room.session）的按房间作用域放通 */
export function roomBackfillGuard(deps: Deps): preHandlerAsyncHookHandler[] {
  return [
    guardAny('frontdesk.backfill', 'room.session'),
    async (req) => {
      if (can(req.actor, 'technician.dispatch') && can(req.actor, 'frontdesk.operate') && can(req.actor, 'frontdesk.backfill')) return;
      if (!can(req.actor, 'room.session')) throw forbidden('补单要「房内项目操作」，或同时有「钟房派钟」「前台挂账」「补录纸质单」权限');
      const { id } = parse(idParam, req.params);
      await assertRoomSessionSpace(deps, id);
    },
  ];
}

const params = idParam.extend({ sessionId: z.coerce.number().int().positive() });
export function registerRoomSessionRoutes(app: FastifyInstance, deps: Deps, preHandler: preHandlerAsyncHookHandler[], board: (req: { actor: Actor }) => Promise<unknown>) {
  for (const action of ['start', 'arrive', 'finish', 'change', 'void'] as const) {
    app.post(`/api/room-center/rooms/:id/sessions/:sessionId/${action}`, { preHandler }, async (req) => {
      const { id, sessionId } = parse(params, req.params);
      const ctx = ctxOf(req);
      if (action === 'arrive') await arriveCore(deps, sessionId, req.body, ctx, undefined, id);
      else if (action === 'start') await startSession(deps, sessionId, ctx, id);
      else if (action === 'finish') {
        await finishSession(deps, sessionId, ctx, id);
        await settleQuietly(deps);
      } else if (action === 'void') {
        await voidSession(deps, sessionId, req.body, ctx, id);
      } else {
        const parsedMove = z.object({ toSpaceId: z.number().int().positive().optional() }).safeParse(req.body ?? {});
        const toSpaceId = parsedMove.success ? parsedMove.data.toSpaceId : undefined;
        if (toSpaceId !== undefined && toSpaceId !== id && !(can(req.actor, 'technician.dispatch') && can(req.actor, 'frontdesk.operate'))) {
          await assertRoomSessionSpace(deps, toSpaceId);
        }
        await changeSessionItem(deps, sessionId, req.body, ctx, id);
      }
      // 不返回全店钟房看板。和加钟、换技师一样按操作岗位取房态。
      return board(req);
    });
  }
}

/** 核对 visitId 当前正在这间房（s<spaceId> / r<roomId> / 纯数字 spaceId）内消费（含登记、钟单、使用单、虫洞单、客房入住单） */
async function assertVisitInRoom(db: Db, rawRoom: string, visitId: number): Promise<void> {
  const ref = /^\d+$/.test(rawRoom) ? { spaceId: Number(rawRoom) } : parseRoomKey(rawRoom);
  if (!ref) throw notFound('房间不存在，请刷新');
  if ('spaceId' in ref) {
    const [sp] = await db<{ id: number }[]>`SELECT id FROM spaces WHERE id = ${ref.spaceId} AND store_id = ${currentStoreId()}`;
    if (!sp) throw notFound('房间不存在，请刷新');
    const inRoom = await currentVisitIds(db, ref);
    if (inRoom.includes(visitId)) return;
    const [worm] = await db<{ id: number }[]>`
      SELECT w.id FROM wormhole_stays w JOIN visits v ON v.id = w.visit_id
      WHERE w.space_id = ${ref.spaceId} AND w.visit_id = ${visitId} AND w.status = 'open' AND v.status = 'open' LIMIT 1`;
    if (worm) return;
    throw forbidden('该手牌不在当前房间内，无法查看消费明细');
  }
  const [rm] = await db<{ id: number }[]>`SELECT id FROM rooms WHERE id = ${ref.roomId} AND store_id = ${currentStoreId()}`;
  if (!rm) throw notFound('房间不存在，请刷新');
  const inRoom = await currentVisitIds(db, ref);
  if (!inRoom.includes(visitId)) throw forbidden('该手牌不在当前房间内，无法查看消费明细');
}

/**
 * 康美部移除前台权限后的房态作用域辅助路由（迁移 1033）：
 *   · 房内消费明细与预结单：强制核对 visitId 必须属于该房间当前在用客人，严防越权查全店账单；
 *   · 芯片查手牌号：供康美养生与项目安排刷手牌使用，不放开 /api/frontdesk/tags/*；
 *   · 房态/项目安排挂账「结果待确认」查回与作废：只认 bill_post，查回只给精简 visitId，不返回整张前台账单。
 */
export function registerRoomScopedExtraRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const roomGuestRead = guardAny('frontdesk.read', 'room.session', 'room.dispatch');
  const RoomGuestParams = z.object({ id: z.string().min(1).max(24), visitId: z.coerce.number().int().positive() });

  app.get('/api/room-center/rooms/:id/guests/:visitId/bill', { preHandler: roomGuestRead }, async (req) => {
    const { id, visitId } = parse(RoomGuestParams, req.params);
    await assertVisitInRoom(sql, id, visitId);
    return readSnapshot(sql, (tx) => getVisit(tx, visitId, deps.config.timezone));
  });

  app.get('/api/room-center/rooms/:id/guests/:visitId/prebill', { preHandler: roomGuestRead }, async (req) => {
    const { id, visitId } = parse(RoomGuestParams, req.params);
    await assertVisitInRoom(sql, id, visitId);
    return previewCheckout(deps, [visitId], undefined, undefined, { massageGift: true, roomCheckout: true });
  });

  app.get('/api/room-center/tags/by-card', { preHandler: guardAny('technician.dispatch', 'room.arrange', 'room.dispatch', 'room.session', 'room.operate', 'frontdesk.read') }, async (req) => {
    const { uid } = parse(z.object({ uid: z.string('请刷卡或填写芯片号').max(64, '芯片号不正确') }), req.query ?? {});
    return tagByCard(sql, uid);
  });

  const billOpsGuard = guardAny('technician.dispatch', 'room.arrange', 'room.dispatch', 'room.session', 'frontdesk.operate');
  const OpKey = z.object({ key: z.uuid('操作编号格式不正确') });
  const roomBillResult = (r: FrontdeskOpLookup): FrontdeskOpLookup => {
    if (!r.found) return r;
    if (r.type !== 'bill_post') return { found: false, abandoned: false };
    return { found: true, type: 'room_bill', visitId: r.visit.id };
  };
  app.get('/api/room-center/bill-ops/:key', { preHandler: billOpsGuard }, async (req) => {
    const { key } = parse(OpKey, req.params);
    return roomBillResult((await lookupFrontdeskOp(sql, key, deps.config.timezone, 'bill_post')) as FrontdeskOpLookup);
  });
  app.post('/api/room-center/bill-ops/:key/abandon', { preHandler: billOpsGuard }, async (req) => {
    const { key } = parse(OpKey, req.params);
    return roomBillResult((await abandonFrontdeskOp(deps, key, 'bill_post', ctxOf(req))) as FrontdeskOpLookup);
  });
}
