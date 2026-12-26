// 回测整改 P09（回测 4-2，docs/YUZU_REQ_V820.md 第 10 节）：技师上钟轮播的数据（只读）。
// 与钟房、排位播报同一份排位（clockroomBoard），只多查一下房间在哪个区域；不带客人的姓名，大屏上只看技师与钟。
// 8.3.44（docs/FRONTLINE_SCREENS_API.md 第 5–7 项）：每张钟单带第一次叫号的时刻；顶上一行最新叫号（念的那句、项目、手牌、房间），
// 给只有「上钟轮播」权限、读不到排位的休息区电视用。手牌只在这一行写。
// 技师第 2 批（docs/TECH_1216.md 第 4 节）：每张钟单多带准备截止与手机端接单、起钟的截止，候钟大屏算倒计时（shared/waiting-screen.ts）。
// 技师第 2 批跟进：带各工种缺技师（第 1 批）、钟房提醒设置与近 10 分钟的接单超时改派（第 3 批），大屏的字幕与播报用。
// 不加锁、不写任何东西。

import type { FastifyInstance } from 'fastify';
import { techFilterOf } from '@shared/clockroom';
import { NO_AREA, type TechBoardReassign, type TechBoardSession, type TechBoardStatus, type TechBoardTech, type TechBoardView } from '@shared/tech-board';
import type { Db } from '../db';
import { guardAny } from '../auth/guard';
import type { Deps } from '../lib/context';
import { clockroomBoard } from './clockroom';
import { loadClockroomAlerts } from './clockroom-alerts';
import { currentStoreId } from '../lib/store-context';
import { sharedRead } from '../lib/shared-read';

/** 大屏念「改派」看多久以内的 */
const REASSIGN_WITHIN_MINUTES = 10;

const byText = (a: string, b: string) => a.localeCompare(b, 'zh-CN');

export async function techBoard(db: Db, deps: Deps): Promise<TechBoardView> {
  const board = await clockroomBoard(db, deps);
  const spaceIds = [...new Set(board.sessions.flatMap((s) => (s.space ? [s.space.id] : [])))];
  const areaRows = spaceIds.length
    ? await db<{ id: number; area: string }[]>`
        SELECT s.id, coalesce(z.name, f.name) AS area FROM spaces s JOIN floors f ON f.id = s.floor_id LEFT JOIN zones z ON z.id = s.zone_id
        WHERE s.id IN ${db(spaceIds)}`
    : [];
  const areaOf = new Map(areaRows.map((r) => [Number(r.id), r.area]));
  const sessionIds = board.sessions.map((s) => s.id);
  const callRows = sessionIds.length
    ? await db<{ sessionId: number; firstAt: string; lastId: number; lastAt: string; lastText: string; lastKind: string }[]>`
        SELECT DISTINCT ON (session_id) session_id, min(created_at) OVER (PARTITION BY session_id) AS first_at,
               id AS last_id, created_at AS last_at, text AS last_text, kind AS last_kind
        FROM technician_calls WHERE session_id IN ${db(sessionIds)} ORDER BY session_id, id DESC`
    : [];
  const callOf = new Map(callRows.map((c) => [Number(c.sessionId), c]));
  const techs: TechBoardTech[] = board.technicians
    .flatMap((t) => {
      const status = techFilterOf(t);
      if (status === 'leave' || status === 'off') return [];
      return [
        {
          id: t.id,
          techNo: t.techNo,
          name: t.nickname || t.name,
          kind: t.kind,
          status: status as TechBoardStatus,
          position: t.position,
          totalPosition: t.totalPosition,
          extraKinds: t.extraKinds,
          kindPositions: t.kindPositions,
        },
      ];
    })
    // 技师板块第 4 批：「排钟顺序」按全店总排位排（以前按各工种自己的号，几个工种的号混在一起）
    .sort((a, b) => (a.totalPosition ?? Infinity) - (b.totalPosition ?? Infinity) || a.techNo.localeCompare(b.techNo, 'zh-CN', { numeric: true }));
  const sessions: TechBoardSession[] = board.sessions.map((s) => ({
    id: s.id,
    technicianId: s.technicianId,
    itemName: s.itemName,
    status: s.status,
    room: s.space?.code ?? null,
    area: s.space ? (areaOf.get(s.space.id) ?? null) : null,
    startedAt: s.startedAt,
    plannedEnd: s.plannedEnd,
    minutes: s.minutes,
    clocks: s.clocks,
    calledAt: callOf.has(s.id) ? new Date(callOf.get(s.id)!.firstAt).toISOString() : s.createdAt,
    lastCalledAt: callOf.has(s.id) ? new Date(callOf.get(s.id)!.lastAt).toISOString() : s.createdAt,
    prepUntil: s.prepUntil ?? null,
    // 到房起算点、手机端接单与起钟截止：钟房看板同一份（服务端超时也按这几个算，技师板块收尾）
    arriveFrom: s.arriveFrom ?? null,
    mobile: s.mobileDispatchStatus ? { status: s.mobileDispatchStatus, acceptDeadline: s.mobileAcceptDeadline ?? null, startDeadline: s.mobileStartDeadline ?? null } : null,
  }));
  const latest = board.sessions.filter((s) => s.status === 'waiting' && callOf.has(s.id)).sort((a, b) => Number(callOf.get(b.id)!.lastId) - Number(callOf.get(a.id)!.lastId))[0];
  const lastCall = latest ? callOf.get(latest.id)! : null;
  const next = techs.find((t) => t.status === 'idle' && t.totalPosition != null) ?? null;
  const alerts = await loadClockroomAlerts(db);
  const reassignRows = await db<{ id: number; createdAt: Date; techNo: string | null; name: string | null; nickname: string | null; reassignedTo: string | null; shortage: boolean }[]>`
    SELECT e.id, e.created_at, t.tech_no, t.name, t.nickname, e.detail->>'reassignedTo' AS reassigned_to, coalesce((e.detail->>'shortage')::boolean, false) AS shortage
    FROM technician_events e LEFT JOIN technicians t ON t.id = e.technician_id
    WHERE e.business_date = ${board.businessDate} AND coalesce(t.store_id, 1) = ${currentStoreId()} AND e.kind = 'to_end' AND e.detail->>'auto' = 'mobile_accept_timeout'
      AND e.created_at > ${new Date(Date.parse(board.serverTime) - REASSIGN_WITHIN_MINUTES * 60_000)}
    ORDER BY e.id`;
  const reassigns: TechBoardReassign[] = reassignRows.map((r) => ({
    id: Number(r.id),
    at: new Date(r.createdAt).toISOString(),
    from: r.techNo ? `${r.techNo} 号 ${r.nickname || r.name}` : '技师',
    to: r.reassignedTo || null,
    shortage: r.shortage,
  }));
  return {
    serverTime: board.serverTime,
    businessDate: board.businessDate,
    techs,
    sessions,
    next: next ? { techNo: next.techNo, name: next.name } : null,
    latestCall:
      latest && lastCall
        ? {
            sessionId: latest.id,
            text: lastCall.lastText,
            at: new Date(lastCall.lastAt).toISOString(),
            firstCalledAt: new Date(lastCall.firstAt).toISOString(),
            recalled: lastCall.lastKind === 'manual',
            itemName: latest.itemName,
            tagCode: latest.tagCode,
            room: latest.space?.code ?? null,
          }
        : null,
    // 第 4 批：兼做的工种也算（大屏、筛选里有这一列）
    kinds: [...new Set(techs.flatMap((t) => [t.kind, ...(t.extraKinds ?? [])]).filter(Boolean))].sort(byText),
    items: [...new Set(sessions.map((s) => s.itemName))].sort(byText),
    areas: [...new Set(sessions.map((s) => s.area ?? NO_AREA))].sort(byText),
    arriveMinutes: board.arriveMinutes,
    shortage: (board.shortage ?? []).filter((k) => k.short > 0).map((k) => ({ kind: k.kind, short: k.short, since: k.since })),
    alerts: {
      acceptMinutes: alerts.acceptMinutes,
      acceptWarnMinutes: alerts.acceptWarnMinutes,
      startMinutes: alerts.startMinutes,
      startWarnMinutes: alerts.startWarnMinutes,
      startRepeatMinutes: alerts.startRepeatMinutes,
      startRepeatTimes: alerts.startRepeatTimes,
      announce: alerts.announce,
    },
    reassigns,
  };
}

export function registerTechBoardRoutes(app: FastifyInstance, deps: Deps) {
  // 只读：有「技师上钟轮播」的（值班经理、排位员）；钟房、排位播报看得到排位的也能看
  app.get('/api/tech-board', { preHandler: guardAny('technician.board', 'technician.dispatch', 'technician.announce') }, async () =>
    sharedRead(deps.sql, 'tech-board', () => techBoard(deps.sql, deps)),
  );
}
