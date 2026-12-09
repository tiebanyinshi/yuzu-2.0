// 团队负责人先离场以后又回来了（收银台改版 CX25，店主 2026-12-07；docs/CASHIER_REVAMP.md 第 12 节）：
// 在原预订下按普通客人另发一张牌——照发卡台的接待发牌（POST /api/frontdesk/checkins）走，多带一个 leaderReturnBookingId：
//   · 只发一张、不选同行、不按预订续发、不补录；
//   · 这张牌不进团的同行组、不是主手牌、不能挂主（挂主只认团的同行组），自己的消费自己结；
//   · 「在原预订下」记在 group_booking_returns（另发的来访 → 原预订、原来的主手牌来访），只追加；不算进这张预订已发的人数（人数从 visits.group_booking_id 数）。
// 只有负责人（主手牌）办过先离场（CX23，人走了不能回来）的团才能这样发；预订取消了的不行。
// 加锁：在接待发牌最前面锁团队预订一行（与按预订发牌同一个位置），之后照接待发牌原来的顺序；写完来访以后插入关联一行。

import type { Tx } from '../../db';
import { conflict, unprocessable } from '../../lib/errors';
import { lockGroupBooking } from './group-reception';

export interface LeaderReturn {
  bookingId: number;
  bookingNo: string;
  teamName: string;
  masterVisitId: number;
}

/** 接待发牌的事务里最先调：锁预订一行，核对负责人办过先离场 */
export async function lockLeaderReturn(tx: Tx, bookingId: number): Promise<LeaderReturn> {
  const b = await lockGroupBooking(tx, bookingId);
  if (b.status === 'cancelled') throw conflict('GROUP_BOOKING_CLOSED', `团队「${b.teamName}」的预订已取消`);
  const [m] = await tx<{ masterVisitId: number | null; leftAt: string | null }[]>`
    SELECT g.master_visit_id, mv.team_left_at AS left_at
    FROM visit_groups g LEFT JOIN visits mv ON mv.id = g.master_visit_id WHERE g.id = ${b.visitGroupId ?? 0}`;
  if (!m?.masterVisitId || !m.leftAt) {
    throw unprocessable('LEADER_NOT_LEFT', `团队「${b.teamName}」的负责人（主手牌）没办过先离场；还在店的负责人用原来的主手牌，不另发`);
  }
  return { bookingId: b.id, bookingNo: b.bookingNo, teamName: b.teamName, masterVisitId: Number(m.masterVisitId) };
}

/** 发完牌：记上「在原预订下」（只追加） */
export async function linkLeaderReturn(tx: Tx, r: LeaderReturn, o: { visitId: number; staffId: number; at: Date }) {
  await tx`
    INSERT INTO group_booking_returns (visit_id, group_booking_id, master_visit_id, created_by, created_at)
    VALUES (${o.visitId}, ${r.bookingId}, ${r.masterVisitId}, ${o.staffId}, ${o.at})`;
}
