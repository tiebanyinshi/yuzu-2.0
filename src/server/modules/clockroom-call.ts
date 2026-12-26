// 手动叫号（8.1.15，8.3.44 从 clockroom.ts 搬出来）：再叫一次这位技师。只记一条叫号（只追加），不动排位与钟单；主播报终端取看板时念。
// 8.3.44（docs/FRONTLINE_SCREENS_API.md 第 2 项）：带了钟单的只能重叫「派了钟、还没到房」的——已经上钟的拒绝（CALL_NOT_WAITING），
// 两台电脑同时、或从旧版播报页叫也拦得住；不带钟单的（旧版播报页每位在岗技师一个「叫号」）照旧。
// 不加锁：只插叫号与钟房日志各一行。

import { z } from 'zod';
import type { Deps, OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';
import { businessDate } from './frontdesk';
import { loadTechnicians } from './technicians';
import { recordCall, spokenRoom } from './clock-calls';
import { clockroomBoard, logEvent, offStatus, statusMap } from './clockroom';
import { queuePositions } from './clockroom-order';

const CallInput = z.object({
  technicianId: z.number().int().positive(),
  /** 叫的是哪一张钟单（念它的房间）；不带的念这位技师手上先派的那一张，没有就只念排位 */
  sessionId: z.number().int().positive().nullish(),
});

export async function callTechnician(deps: Deps, raw: unknown, ctx: OpContext) {
  const { technicianId, sessionId } = parse(CallInput, raw);
  await withTx(deps.sql, async (tx) => {
    const at = ctx.at ?? new Date();
    const t = (await loadTechnicians(tx, [technicianId])).get(technicianId);
    if (!t || !t.active) throw notFound('技师不存在或已停用');
    const today = await businessDate(tx, deps, at);
    const statuses = await statusMap(tx, today);
    const s = statuses.get(t.id) ?? offStatus;
    const why = t.suspendedAt ? '停牌中' : s.state === 'leave' ? '今天休假' : s.state === 'off' ? '今天还没上牌' : null;
    if (why) throw unprocessable('TECHNICIAN_NOT_ON', `${t.techNo} 号 ${t.name}${why}，不能叫号`);
    const [session] = await tx<{ id: number; status: 'waiting' | 'serving'; code: string | null; displayName: string | null }[]>`
      SELECT s.id, s.status, coalesce(sp.bed_no, sp.code) AS code, sp.display_name FROM technician_sessions s JOIN visits v ON v.id = s.visit_id LEFT JOIN spaces sp ON sp.id = s.space_id
      WHERE s.technician_id = ${t.id} AND s.status IN ('waiting', 'serving') AND v.status = 'open' ${sessionId ? tx`AND s.id = ${sessionId}` : tx``}
      ORDER BY (s.status = 'waiting') DESC, s.id LIMIT 1`;
    if (sessionId && !session) throw conflict('SESSION_CLOSED', '这张钟单已经结束，或者不是这位技师的，请刷新');
    if (sessionId && session!.status !== 'waiting') throw conflict('CALL_NOT_WAITING', `${t.techNo} 号 ${t.name}已经到房（在钟上），不用重叫`);
    const position = s.state === 'on' ? (queuePositions(statuses, await loadTechnicians(tx)).get(t.id) ?? null) : null;
    const room = spokenRoom(session?.code ? { code: session.code, displayName: session.displayName } : null);
    await recordCall(tx, { technician: t, sessionId: session?.id ?? null, kind: 'manual', position, room, businessDate: today, staffId: ctx.actor.id, at });
    // 技师 12.02：重叫也记一条钟房日志（叫号记录页签、谁叫的一眼看到）
    await logEvent(tx, { technicianId: t.id, sessionId: session?.id ?? null, kind: 'call', detail: { room: room ?? '', position }, staffId: ctx.actor.id, businessDate: today, at });
  });
  return clockroomBoard(deps.sql, deps);
}
