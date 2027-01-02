// 按摩礼遇（店主 2026-12-12 至 12-13，docs/CASHIER_GIFTS.md，docs/PENDING_DECISIONS.md AY1–AY15）：结账核对与结账共用。
// 每张手牌按摩（价目表「按摩及助浴」）打完折的金额，挂了会员的每满 ¥1600、没挂的每满 ¥1800 得一张，减「对应时长的裸票」（后台选的那张门票此刻的价）；
// 先减本牌、再减同一张结账单里的同行（@shared/cashier-gifts 的 massageGiftPlan）。结账时挂上门票那一行以后记成那一行的自动折扣
// （单项打折表，档 auto、规则 massage_gift），反结账撤下（checkout-charges.ts 的 voidCheckoutCharges）。

import { MASSAGE_GIFT_CATEGORIES, massageGiftCap, massageGiftPlan, massageGiftPrices, type MassageGiftPlan, type MassageGiftPrices, type MassageGiftRules } from '@shared/cashier-gifts';
import type { PickCard } from '@shared/ticket-pick';
import type { Db } from '../../db';
import { conflict } from '../../lib/errors';
import { listTicketTypes } from './tickets';

export interface MassageGiftVisitInput {
  visitId: number;
  billId: number;
  tagCode: string;
  member: boolean;
  /** 这位客人此刻的几张票（没选票种的为 null） */
  cards: readonly Pick<PickCard, 'base' | 'segments'>[] | null;
  /** 这张牌的门票不减、不占张数（AY11）：收银台打过折、赠送、改过价的，团队套餐抵到的 */
  ticketExcluded: boolean;
  /**
   * 这张门票最多还能减多少：团员离场时登记的团购券已经抵掉的那一截（CX100）不能再减——减了券就用不上，整团结不了账；不带 = 不限
   */
  room?: number;
  /** 团队套餐抵掉的明细（行 id → 抵多少）：这几行的按摩算 0（AY6） */
  dealCovered?: ReadonlyMap<number, number>;
}

export interface MassageGiftResult {
  plan: MassageGiftPlan;
  /** 每张手牌算进按摩金额的明细（AY7：得了礼遇的牌，这几行不能再用次卡、券抵） */
  lines: Map<number, number[]>;
  /** 这几行各算了多少按摩 */
  lineAmounts: Map<number, number>;
  /** 收银员点了「不用按摩礼遇」 */
  off: boolean;
}

/**
 * 这几张账单上算「按摩」的明细（价目表「按摩及助浴」那几个板块，没作废的）与原价、单项打折以后的价；按摩礼遇与过夜标准（需求 2，
 * room-overnight.ts）共用这一个口径。团员离场时打过的会员折扣（CX104）不算单项打折：会员折扣本来就不从按摩金额里扣（AY6）。
 * rule 是这一行的折扣由哪条自动规则记的（手工打折、没打折为 null）。只读
 */
export async function massageLinesOf(db: Db, billIds: readonly number[]) {
  if (billIds.length === 0) return [];
  return db<{ id: number; billId: number; amount: number; finalAmount: number | null; rule: string | null }[]>`
    SELECT l.id, l.bill_id, l.amount, d.final_amount, d.rule
    FROM bill_lines l
    JOIN service_items i ON i.id = l.item_id
    LEFT JOIN item_room_groups g ON g.id = i.room_group_id
    LEFT JOIN bill_line_discounts d ON d.line_id = l.id AND d.status = 'active' AND d.rule IS DISTINCT FROM 'team_member'
    WHERE l.status = 'active' AND l.bill_id IN ${db([...billIds])}
      AND (
        (i.room_group_id IS NOT NULL AND g.gift_eligible)
        OR (i.room_group_id IS NULL AND (i.catalog_key LIKE 'massage|%' OR i.category = ANY(${[...MASSAGE_GIFT_CATEGORIES]}::text[])))
      )
    ORDER BY l.id`;
}

/** 只留减得下的几张（减得多的先，与 massageGiftPlan 同一个先后）：合计不超过 room */
function withinRoom<T extends { index: number; base: number; segments: 1 | 2 }>(tickets: T[], prices: MassageGiftPrices, room: number | undefined): T[] {
  if (room === undefined) return tickets;
  let left = room;
  return [...tickets]
    .sort((a, b) => massageGiftCap(prices, b) - massageGiftCap(prices, a) || a.index - b.index)
    .filter((t) => {
      const cap = massageGiftCap(prices, t);
      if (cap > left) return false;
      left -= cap;
      return true;
    });
}

/**
 * 按此刻的账单算按摩礼遇。holdLineIds 是收款前登记的团购券抵的明细（算 0，AY6）；off = 这一单不用礼遇（AY7）。
 * 只读：来访、账单在结账事务里已锁，核对时在只读事务里
 */
export async function massageGiftOf(db: Db, rules: MassageGiftRules, visits: readonly MassageGiftVisitInput[], o: { holdLineIds: ReadonlySet<number>; off: boolean }): Promise<MassageGiftResult> {
  const empty = { plan: { visits: [], total: 0, earned: 0, used: 0 }, lines: new Map<number, number[]>(), lineAmounts: new Map<number, number>(), off: o.off };
  if (!rules.enabled || o.off || visits.length === 0) return empty;
  const rows = await massageLinesOf(
    db,
    visits.map((v) => v.billId),
  );
  const lines = new Map<number, number[]>();
  const lineAmounts = new Map<number, number>();
  const massage = new Map<number, number>();
  for (const v of visits) {
    let sum = 0;
    const ids: number[] = [];
    for (const r of rows) {
      if (Number(r.billId) !== v.billId) continue;
      const id = Number(r.id);
      // 团队套餐、团购券抵掉的那一行算 0；单项打折、赠送过的按折后算
      if (o.holdLineIds.has(id) || (v.dealCovered?.get(id) ?? 0) > 0) continue;
      sum += r.finalAmount ?? r.amount;
      lineAmounts.set(id, r.finalAmount ?? r.amount);
      ids.push(id);
    }
    massage.set(v.visitId, sum);
    lines.set(v.visitId, ids);
  }
  // 裸票价跟门票价走（店主 2026-12-13）：有牌够一档才读门票，按后台选的编码取那张票此刻的价
  const reaches = visits.some((v) => (massage.get(v.visitId) ?? 0) >= (v.member ? rules.memberEvery : rules.guestEvery));
  const prices = reaches ? massageGiftPrices(rules, await listTicketTypes(db)) : { bare12h: 0, bare24h: 0 };
  const plan = massageGiftPlan(
    { ...rules, ...prices },
    visits.map((v) => ({
      visitId: v.visitId,
      tagCode: v.tagCode,
      member: v.member,
      massage: massage.get(v.visitId) ?? 0,
      tickets:
        v.ticketExcluded || !v.cards
          ? []
          : withinRoom(
              v.cards.map((c, index) => ({ index, base: c.base, segments: c.segments })),
              prices,
              v.room,
            ),
    })),
  );
  return { plan, lines, lineAmounts, off: false };
}

/** 一张手牌的按摩礼遇，结账时记在结账单上（checkout_bills.ticket_detail 的 gift）：结账后退掉按摩，照当时的门槛、金额扣回门票（JD8） */
export interface MassageGiftRecord {
  /** 每满多少得一张 */
  every: number;
  /** 算进去的按摩合计与每一行各多少 */
  massage: number;
  lines: [lineId: number, amount: number][];
  /** 这张牌的按摩免掉的票各多少钱（减在本人或同行的票上都算） */
  cuts: number[];
}

/** 这次真的免了票时，按摩够一张的手牌各记一份（够了却没票可减的也记：别人的按摩退掉以后还能顶上） */
export function massageGiftRecordOf(g: MassageGiftResult, visitId: number): { gift?: MassageGiftRecord } {
  const v = g.plan.visits.find((x) => x.visitId === visitId);
  if (!v || v.earned === 0 || g.plan.used === 0) return {};
  return {
    gift: {
      every: v.every,
      massage: v.massage,
      lines: (g.lines.get(visitId) ?? []).map((id) => [id, g.lineAmounts.get(id) ?? 0]),
      cuts: g.plan.visits.flatMap((x) => x.cuts.filter((c) => c.fromVisitId === visitId).map((c) => c.amount)),
    },
  };
}

/** 这张牌的门票减了多少（没减为 0） */
export const giftCutOf = (g: MassageGiftResult, visitId: number) => g.plan.visits.find((v) => v.visitId === visitId)?.amount ?? 0;

/**
 * 礼遇真的减了票（本牌或同行的票）的那几张牌算进按摩的明细：这几行不能再用次卡、券抵（AY7）。
 * 得了张数却没有票可减的（同行都是免票、团队套餐的票）没送出东西，不拦次卡、券
 */
export function giftMassageLines(g: MassageGiftResult): Set<number> {
  const giving = new Set(g.plan.visits.flatMap((v) => v.cuts.map((c) => c.fromVisitId)));
  const out = new Set<number>();
  for (const id of giving) for (const line of g.lines.get(id) ?? []) out.add(line);
  return out;
}

/** AY7：按摩用了次卡或券就不送——没点「不用按摩礼遇」又用次卡、券抵了得礼遇那张牌的按摩，整笔拒绝 */
export function assertNoGiftConflict(giftLines: ReadonlySet<number>, used: readonly number[], what: string) {
  if (used.some((id) => giftLines.has(id))) {
    throw conflict('MASSAGE_GIFT_CONFLICT', `${what}抵的是已经算了按摩礼遇的按摩：按摩用了次卡或券就不送礼遇。要用${what}，先点「不用按摩礼遇」再结账；要礼遇就别用${what}抵按摩`);
  }
}
