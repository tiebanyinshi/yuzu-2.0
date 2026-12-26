// 团员结账离场时打的会员折扣（店主 2026-12-25 CX104，docs/CASHIER_REVAMP.md 第 15.9 节，迁移 1139 / 1140）——存、读、最后一起结账时怎么用。
//   · 离场那一刻按谁、哪项权益、付几成打的，和他自己付了哪几行，存一份（一次来访一行，只追加）。钱已经收了，会员的档阶、权益、星期几以后怎么变都照它；
//   · 最后一起结账（核对、结账、反结账重结）照存的付几成记成那几行的自动折扣（规则 team_member）。行没变时与离场时一分不差；
//     反结账以后作废了的、另外手工打了折的、登了团购券抵的、进了团队套餐的行不再折，剩下的行按同一个付几成重算；
//   · 折过的行不再用券、次卡、会员折扣（couponLines 排除）；没折到、但他已经按原价付清的行也不再进会员折扣（member-discounts.ts 排除），
//     不然团员付了原价、便宜了主手牌。
// 只读的不加锁（结账、离场都已锁住来访与账单）；放在模块根目录，写法同 group-deal.ts，避免与 frontdesk 互相引用。
// 每个入口都先看这几张里有没有团里先离场的，没有就返回、不碰这张表：散客结账不多查（升级时旧库里也还没有它，tests/upgrade-shift.test.ts）。

import { leaveDiscountSplit, type LeaveDiscountLine, type LeaveMemberDiscount } from '@shared/leave-discount';
import { formatYuan } from '@shared/money';
import type { Db, Tx } from '../db';

/** 小票、折扣原因上那一句的开头；抹零合进同一条折扣时在后面写明（自检 checks.ts 按它认） */
const REASON = '团员会员折扣';
export const REASON_WITH_ROUND_OFF = `${REASON}（含自动抹零`;

/** 这一行折扣的原因（最多 64 字）：roundOff 是合进这一条的自动抹零（没有别的行能记时，见 checkout-charges.ts roundOffPlanOf） */
export const leaveDiscountReason = (who: string, roundOff = 0): string => `${roundOff > 0 ? `${REASON_WITH_ROUND_OFF} ${formatYuan(roundOff)}）` : REASON} ${who}`.slice(0, 64);

/** 存离场时打的会员折扣：就是离场核对给的、按它收了钱的那一份（没有就不存） */
export async function saveLeaveDiscount(tx: Tx, a: { visitId: number; discount: LeaveMemberDiscount | null | undefined; key: string; date: string; staffId: number; at: Date }): Promise<void> {
  const d = a.discount;
  if (!d) return;
  await tx`
    INSERT INTO team_leave_discounts (visit_id, member_id, benefit_id, benefit_version, rate, base_cents, amount_cents, lines, cover_ticket, ticket_cents, ticket_hit,
                                      ref, client_key, business_date, created_by, created_at)
    VALUES (${a.visitId}, ${d.memberId}, ${d.benefitId}, ${d.version}, ${d.rate}, ${d.base}, ${d.amount},
            ${tx.json(d.lines.map((l) => ({ line_id: l.lineId, amount: l.amount, hit: l.hit })))}, ${d.ticketCents > 0}, ${d.ticketCents}, ${d.ticketHit},
            ${d.label}, ${a.key}, ${a.date}, ${a.staffId}, ${a.at})`;
}

/** 这几张里团里先离场的（代付离场的不是团队，也查得到，只是没有记录） */
const leftIn = async (db: Db, by: { visitIds: readonly number[] } | { billIds: readonly number[] }): Promise<Set<number>> => {
  const ids = 'visitIds' in by ? by.visitIds : by.billIds;
  if (ids.length === 0) return new Set();
  const rows = await db<{ id: number }[]>`
    SELECT id FROM visits WHERE ${'visitIds' in by ? db`id` : db`bill_id`} IN ${db([...ids])} AND group_id IS NOT NULL AND team_left_at IS NOT NULL`;
  return new Set(rows.map((r) => Number(r.id)));
};

/** 最后结账时折到的一行：ref 与抹零、团队套餐同一个写法（line:明细编号 / ticket:来访编号） */
export interface LeaveDiscountRow {
  ref: string;
  visitId: number;
  /** 门票那一行结账时才挂上账单，这里为 null */
  lineId: number | null;
  /** 这一行的原价、折掉多少 */
  list: number;
  off: number;
  /** 哪位会员、哪项权益、几折（折扣原因用，leaveDiscountReason） */
  who: string;
}

export interface LeaveDiscounts {
  total: number;
  rows: LeaveDiscountRow[];
  byVisit: ReadonlyMap<number, number>;
  byLine: ReadonlyMap<number, number>;
  /** 门票折掉多少、那一句（来访编号 →） */
  tickets: ReadonlyMap<number, { amount: number; note: string }>;
  /** 离场时折过门票的、门票由他自己付过的（最后不再用券、不再打会员折扣） */
  ticketHit: ReadonlySet<number>;
  ticketPaid: ReadonlySet<number>;
  /** 团里先离场的每位存的那一份（amount 是此刻还算数的）；没有记录的不在里面 */
  saved: ReadonlyMap<number, LeaveMemberDiscount>;
  /** 团里先离场的（有没有记录都在） */
  left: ReadonlySet<number>;
}

/**
 * 这几位先离场的团员离场时打的会员折扣，此刻落到哪几行、各多少。ticket 是这位此刻的门票（没选票种、手工打过折、团购券或团队套餐抵了的给 0）；
 * dealLines 是团队套餐此刻抵到的明细。算出来的与离场时存的在行没变时一分不差（同一个付几成、同几行、同一个分法）
 */
export async function leaveDiscountsOf(db: Db, visits: readonly { visitId: number; ticket: number; dealLines?: ReadonlyMap<number, number> }[]): Promise<LeaveDiscounts> {
  const left = await leftIn(db, { visitIds: visits.map((v) => v.visitId) });
  const rows: LeaveDiscountRow[] = [];
  const saved = new Map<number, LeaveMemberDiscount>();
  const recs = left.size
    ? await db<
        {
          visitId: number;
          memberId: number;
          memberName: string;
          benefitId: number;
          version: number;
          rate: number;
          base: number;
          lines: { lineId: number; amount: number; hit: boolean }[];
          ticketCents: number;
          ticketHit: boolean;
          ref: string;
        }[]
      >`
        SELECT t.visit_id, t.member_id, m.name AS member_name, t.benefit_id, t.benefit_version AS version, t.rate, t.base_cents AS base,
               (SELECT coalesce(json_agg(json_build_object('lineId', (x->>'line_id')::bigint, 'amount', (x->>'amount')::bigint, 'hit', (x->>'hit')::boolean) ORDER BY n), '[]'::json)
                FROM jsonb_array_elements(t.lines) WITH ORDINALITY AS e (x, n)) AS lines,
               t.ticket_cents, t.ticket_hit, t.ref
        FROM team_leave_discounts t JOIN members m ON m.id = t.member_id WHERE t.visit_id IN ${db([...left])} ORDER BY t.visit_id`
    : [];
  const hitIds = recs.flatMap((r) => r.lines.flatMap((l) => (l.hit ? [Number(l.lineId)] : [])));
  // 还能折的行：离场时折到的里面，没作废、没有别的折扣、没登团购券抵（与 couponLines 排除的同一套；团队套餐抵到的由调用方给）
  const live = new Map(
    (hitIds.length
      ? await db<{ id: number; amount: number }[]>`
          SELECT l.id, l.amount FROM bill_lines l WHERE l.id IN ${db(hitIds)} AND l.status = 'active'
            AND NOT EXISTS (SELECT 1 FROM bill_line_discounts d WHERE d.line_id = l.id AND d.status = 'active')
            AND NOT EXISTS (SELECT 1 FROM visit_group_buys h WHERE h.status = 'active' AND h.line_ids @> ARRAY[l.id]::bigint[])`
      : []
    ).map((l) => [Number(l.id), Number(l.amount)]),
  );
  const tickets = new Map<number, { amount: number; note: string }>();
  for (const r of recs) {
    const visitId = Number(r.visitId);
    const v = visits.find((x) => x.visitId === visitId)!;
    const who = `${r.memberName} ${r.ref}`;
    const parts = r.lines.flatMap((l) => {
      const lineId = Number(l.lineId);
      const list = v.dealLines?.has(lineId) ? 0 : (live.get(lineId) ?? 0);
      return list > 0 ? [{ ref: `line:${lineId}`, lineId: lineId as number | null, list, weight: Math.min(list, Number(l.amount)) }] : [];
    });
    if (r.ticketHit && v.ticket > 0) parts.push({ ref: `ticket:${visitId}`, lineId: null, list: v.ticket, weight: Math.min(v.ticket, Number(r.ticketCents)) });
    const mine = leaveDiscountSplit(parts, Number(r.rate)).map((p): LeaveDiscountRow => ({ ref: p.ref, visitId, lineId: p.lineId, list: p.list, off: p.amount, who }));
    rows.push(...mine);
    const cut = mine.find((x) => x.lineId === null);
    if (cut) tickets.set(visitId, { amount: cut.off, note: leaveDiscountReason(who) });
    saved.set(visitId, {
      memberId: Number(r.memberId),
      benefitId: Number(r.benefitId),
      version: Number(r.version),
      rate: Number(r.rate),
      base: Number(r.base),
      amount: mine.reduce((n, x) => n + x.off, 0),
      label: r.ref,
      lines: r.lines.map((l): LeaveDiscountLine => ({ lineId: Number(l.lineId), amount: Number(l.amount), hit: l.hit })),
      ticketCents: Number(r.ticketCents),
      ticketHit: r.ticketHit,
    });
  }
  const byVisit = new Map<number, number>();
  for (const x of rows) byVisit.set(x.visitId, (byVisit.get(x.visitId) ?? 0) + x.off);
  return {
    total: rows.reduce((n, x) => n + x.off, 0),
    rows,
    byVisit,
    byLine: new Map(rows.flatMap((x): [number, number][] => (x.lineId === null ? [] : [[x.lineId, x.off]]))),
    tickets,
    ticketHit: new Set([...saved].flatMap(([id, s]) => (s.ticketHit ? [id] : []))),
    ticketPaid: new Set([...saved].flatMap(([id, s]) => (s.ticketCents > 0 ? [id] : []))),
    saved,
    left,
  };
}

/**
 * 这几张账单上团员离场时已经付清的明细（明细编号，含结账时挂上的门票那一行）：hitOnly 只要折过的（券、次卡、会员折扣、抹零都不再用），
 * 不带的连没折到的一起（会员折扣不再打）。只按离场时记的算，不看这一行现在还折不折得着——挂上折扣前后挑的是同一批
 */
export async function leavePaidLineIds(db: Db, billIds: readonly number[], hitOnly: boolean): Promise<Set<number>> {
  const left = await leftIn(db, { billIds });
  if (left.size === 0) return new Set();
  const rows = await db<{ id: number }[]>`
    SELECT l.id FROM team_leave_discounts t JOIN visits v ON v.id = t.visit_id JOIN bill_lines l ON l.bill_id = v.bill_id
    WHERE t.visit_id IN ${db([...left])} AND l.status = 'active'
      AND CASE WHEN l.ticket_type_id IS NOT NULL THEN ${hitOnly ? db`t.ticket_hit` : db`t.cover_ticket`}
               ELSE t.lines @> jsonb_build_array(jsonb_build_object('line_id', l.id${hitOnly ? db`, 'hit', true` : db``})) END`;
  return new Set(rows.map((r) => Number(r.id)));
}

/**
 * 这段时间一起结了账（没反结账）的团员离场折扣，一位一行：哪位会员、哪项权益、哪张结账单、折掉多少。会员权益看板、营销成本按它把结账单里归在
 * 「单项折扣」的这一部分加上；合进去的自动抹零不算（least：最多是离场时省的）
 */
export const settledLeaveDiscounts = (db: Db, from: string, to: string) => db`
  SELECT t.member_id, t.benefit_id, cb.checkout_id, least(sum(d.list_amount - d.final_amount), t.amount_cents) AS amount
  FROM team_leave_discounts t
  JOIN checkout_bills cb ON cb.visit_id = t.visit_id
  JOIN checkouts c ON c.id = cb.checkout_id AND c.status = 'completed' AND c.business_date BETWEEN ${from} AND ${to}
  JOIN bill_line_discounts d ON d.bill_id = cb.bill_id AND d.rule = 'team_member' AND d.status = 'active'
  GROUP BY t.visit_id, cb.checkout_id`;
