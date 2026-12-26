// 团队套餐第二期：结账按成交价收（店主 2026-12-11，docs/GROUP_DEAL_PRICE.md 第 5 节，TD5、TD7–TD10、TD12）——读库的那一半，
// 算法在 @shared/group-deal。结账核对、结账、团员分账、定金估算、会员折扣与券挑明细（coupon-checkout.ts couponLines）共用。
//
//   · 套餐团：同行组记着预订、预订记着每人成交价（第一期起建的预订都有；以前建的没有，照旧按门市价收）、同行组抄着清单套餐的清单；
//   · 每张牌的每一笔（账上的明细按先后、此刻的门票、并进门票的畅玩券、随票娱乐费）按清单抵，抵不了的（按规则自动折过的、随票餐费、房费）
//     不占份数；套餐内的明细打过折、登了团购券的报出来（TD10，结账时拦）；
//   · 账上已经记了「团队套餐」自动折扣的明细（结账事务里刚记的）照原价算、照样占份数——结账时记完再挑会员折扣、券的明细，与核对时挑的一样。
// 只读，不加锁：结账在已有的锁里调（班次 → 团队预订 → 同行组 → 来访 → 账单），核对在只读事务里。

import { dealMasterBlocker, dealSettleNote, dealShortfall, dealVisitPlan, type DealCharge, type DealVisitPlan, type GroupDealView } from '@shared/group-deal';
import { storedQuota, type GroupQuotaLine } from '@shared/group-reception';
import type { PriceTier } from '@shared/catalog';
import { splitPassFromTicket } from '@shared/play-pass';
import { cardPassAmounts, type PickCard } from '@shared/ticket-pick';
import type { Db, Tx } from '../db';
import { conflict } from '../lib/errors';
import { loadPlayPass } from './play-pass-data';

/** 一个套餐团（按同行组） */
export interface DealTeam {
  groupId: number;
  bookingId: number;
  bookingNo: string;
  teamName: string;
  /** 每人成交价（分） */
  deal: number;
  minCount: number | null;
  /** 实到人数：这张预订发过的牌（撤销的不算） */
  arrived: number;
  masterVisitId: number | null;
  /** 主手牌的手牌号 */
  masterTag: string | null;
  packageName: string | null;
  quota: GroupQuotaLine[];
}

/**
 * 这几张牌里是套餐团的（来访编号 → 团）；不是的不在里面。先只看在不在同行组里：散客结账、核对不去连团队预订的表
 * （也不碰升级时旧库里还没有的团队表，tests/upgrade-shift.test.ts 在 016 以前的库上用现版本结账）
 */
export async function dealTeamsOf(db: Db, visitIds: readonly number[]): Promise<Map<number, DealTeam>> {
  if (visitIds.length === 0) return new Map();
  const grouped = await db<{ id: number }[]>`SELECT id FROM visits WHERE id IN ${db(visitIds as number[])} AND group_id IS NOT NULL`;
  return groupedDealTeams(
    db,
    grouped.map((g) => Number(g.id)),
  );
}

/**
 * 清单里的菜标上「不按档位对」（菜品 SKU 表第 3 批 3d，SM11）：迁移 918 把菜并成一个售价、留下的档改记成「标准」，清单（套餐、预订、同行组里
 * 抄的那一份）存的还是当时的档位，不标的话以后点的「标准」只按清单上的单价封顶、做法加价要客人自付。只认菜（挂了出品档口、不要技师），
 * 别的项目照旧按档位对。团队套餐结账（dealVisitPlan）与团员分账（team-leave 的 quotaCover）都用这一份
 */
export async function withDishAnyTier(db: Db, lines: readonly GroupQuotaLine[]): Promise<GroupQuotaLine[]> {
  return markAnyTier(lines, await dishIdsOf(db, lines));
}

async function dishIdsOf(db: Db, lines: readonly GroupQuotaLine[]): Promise<Set<number>> {
  const ids = [...new Set(lines.filter((l) => l.kind === 'item').map((l) => l.refId))];
  if (ids.length === 0) return new Set();
  const rows = await db<{ id: number }[]>`SELECT id FROM service_items WHERE id IN ${db(ids)} AND station_id IS NOT NULL AND NOT technician_required`;
  return new Set(rows.map((r) => Number(r.id)));
}

const markAnyTier = (lines: readonly GroupQuotaLine[], dishes: ReadonlySet<number>): GroupQuotaLine[] => lines.map((l) => (l.kind === 'item' && dishes.has(l.refId) ? { ...l, anyTier: true } : l));

/** dealTeamsOf 的后一半：这几张牌都在同行组里 */
async function groupedDealTeams(db: Db, visitIds: readonly number[]): Promise<Map<number, DealTeam>> {
  if (visitIds.length === 0) return new Map();
  const rows = await db<(Omit<DealTeam, 'quota'> & { visitId: number; rules: { lines?: unknown } | null })[]>`
    SELECT v.id AS visit_id, g.id AS group_id, b.id AS booking_id, b.booking_no, b.team_name, b.deal_price_cents AS deal, b.min_count,
           g.master_visit_id, p.name AS package_name, g.master_cover_rules AS rules,
           (SELECT h.code FROM visits mv JOIN hand_tags h ON h.id = mv.tag_id WHERE mv.id = g.master_visit_id) AS master_tag,
           (SELECT count(*) FROM visits x WHERE x.group_booking_id = b.id AND x.status <> 'cancelled')::int AS arrived
    FROM visits v JOIN visit_groups g ON g.id = v.group_id JOIN group_bookings b ON b.id = g.group_booking_id
    LEFT JOIN group_packages p ON p.id = b.package_id
    WHERE v.id IN ${db(visitIds as number[])} AND b.deal_price_cents IS NOT NULL`;
  const out = new Map<number, DealTeam>();
  for (const r of rows) {
    const quota = storedQuota(r.rules?.lines);
    if (!quota) continue;
    out.set(Number(r.visitId), {
      groupId: Number(r.groupId),
      bookingId: Number(r.bookingId),
      bookingNo: r.bookingNo,
      teamName: r.teamName,
      deal: Number(r.deal),
      minCount: r.minCount === null ? null : Number(r.minCount),
      arrived: Number(r.arrived),
      masterVisitId: r.masterVisitId === null ? null : Number(r.masterVisitId),
      masterTag: r.masterTag,
      packageName: r.packageName,
      quota,
    });
  }
  // 清单里的菜不按档位对（这一批牌的清单一次查完）
  const dishes = await dishIdsOf(
    db,
    [...out.values()].flatMap((t) => t.quota),
  );
  for (const t of out.values()) t.quota = markAnyTier(t.quota, dishes);
  return out;
}

/** 账上有效的明细（服务费、随票餐费这类结账时按规则记的不算）按套餐能不能抵，按先后 */
async function billLineCharges(db: Db, billIds: readonly number[]): Promise<Map<number, DealCharge[]>> {
  const rows = await db<
    {
      id: number;
      billId: number;
      name: string;
      amount: number;
      quantity: number;
      tier: PriceTier | null;
      itemId: number | null;
      ticketTypeId: number | null;
      dTier: string | null;
      dRule: string | null;
      held: boolean;
    }[]
  >`
    SELECT l.id, l.bill_id, l.name, l.amount, l.quantity, l.tier, l.item_id, l.ticket_type_id, d.tier AS d_tier, d.rule AS d_rule,
           EXISTS (SELECT 1 FROM visit_group_buys h WHERE h.status = 'active' AND h.line_ids @> ARRAY[l.id]::bigint[]) AS held
    FROM bill_lines l
    LEFT JOIN LATERAL (SELECT x.tier, x.rule FROM bill_line_discounts x WHERE x.line_id = l.id AND x.status = 'active' ORDER BY x.id DESC LIMIT 1) d ON true
    WHERE l.bill_id IN ${db(billIds as number[])} AND l.status = 'active' AND l.charge_kind IS NULL
    ORDER BY l.id`;
  const out = new Map<number, DealCharge[]>();
  for (const r of rows) {
    // 按规则自动折过的（含餐、自助、水吧赠饮、随门票结……）不再抵、不占份数；刚记了「团队套餐」折扣的照原价算（与核对时一样）
    const auto = r.dTier === 'auto' && r.dRule !== 'group_package';
    const amount = auto ? 0 : Number(r.amount);
    const ticket = r.ticketTypeId !== null;
    const charge: DealCharge = {
      ref: `line:${Number(r.id)}`,
      name: r.name,
      quota: ticket
        ? { kind: 'ticket', refId: Number(r.ticketTypeId), tier: null, quantity: 1, amount }
        : { kind: 'item', refId: r.itemId === null ? null : Number(r.itemId), tier: r.tier, quantity: Number(r.quantity), amount },
      manual: r.dTier !== null && r.dTier !== 'auto',
      groupBuy: r.held,
    };
    const list = out.get(Number(r.billId)) ?? [];
    list.push(charge);
    out.set(Number(r.billId), list);
  }
  return out;
}

/**
 * 会员折扣、券、次卡、自动抹零挑明细时要排除的：套餐团账上被套餐抵到的明细（明细编号）。没有同行组的账单只查一次就返回
 */
export async function dealCoveredLineIds(db: Db, billIds: readonly number[]): Promise<Set<number>> {
  if (billIds.length === 0) return new Set();
  const grouped = await db<{ id: number; billId: number }[]>`
    SELECT id, bill_id FROM visits WHERE bill_id IN ${db(billIds as number[])} AND group_id IS NOT NULL`;
  if (grouped.length === 0) return new Set();
  const teams = await groupedDealTeams(
    db,
    grouped.map((v) => Number(v.id)),
  );
  const visits = grouped.filter((v) => teams.has(Number(v.id)));
  if (visits.length === 0) return new Set();
  const charges = await billLineCharges(
    db,
    visits.map((v) => Number(v.billId)),
  );
  const out = new Set<number>();
  for (const v of visits) {
    const team = teams.get(Number(v.id));
    if (!team) continue;
    const plan = dealVisitPlan('', team.deal, team.quota, charges.get(Number(v.billId)) ?? []);
    for (const c of plan.covered) if (c.ref.startsWith('line:')) out.add(Number(c.ref.slice(5)));
  }
  return out;
}

/** 算套餐用的一张牌：账单、手牌号，此刻的门票（门市价，含并进门票的畅玩券）、门票打过折没有、随票娱乐费 */
export interface DealVisitInput {
  visitId: number;
  billId: number;
  tagCode: string;
  ticket: { typeId: number; name: string; amount: number; discounted: boolean; passes: readonly number[]; leisure: number } | null;
}

export interface DealPlanVisit extends DealVisitPlan {
  team: DealTeam;
  /** 门票那一行（结账时才挂）抵多少：门票 + 并进门票的畅玩券 */
  ticketCovered: number;
  /** 随票娱乐费那一行（结账时才挂）抵多少 */
  leisureCovered: number;
  /** 已挂的明细各抵多少（明细编号 → 分） */
  lineCovered: Map<number, number>;
}

export interface DealPlan {
  /** 来访编号 → 这张牌按套餐怎么收（不是套餐团的不在里面） */
  visits: Map<number, DealPlanVisit>;
  /** 主手牌来访编号 → 保底差额（主手牌在这几张里、差人时才有） */
  shortfalls: Map<number, { count: number; amount: number; team: DealTeam }>;
}

/** 这几张牌按套餐怎么收（与 dealCoveredLineIds 同一套明细、同一个顺序：已挂的明细在前，此刻的门票、畅玩券、随票娱乐费在后） */
export async function dealPlanOf(db: Db, visits: readonly DealVisitInput[]): Promise<DealPlan> {
  const plan: DealPlan = { visits: new Map(), shortfalls: new Map() };
  const teams = await dealTeamsOf(
    db,
    visits.map((v) => v.visitId),
  );
  if (teams.size === 0) return plan;
  const ours = visits.filter((v) => teams.has(v.visitId));
  const charges = await billLineCharges(
    db,
    ours.map((v) => v.billId),
  );
  const heldTickets = new Set(
    (
      await db<{ visitId: number }[]>`
        SELECT DISTINCT visit_id FROM visit_group_buys WHERE status = 'active' AND cover_ticket AND visit_id IN ${db(ours.map((v) => v.visitId))}`
    ).map((r) => Number(r.visitId)),
  );
  const needPass = ours.some((v) => v.ticket && (v.ticket.passes.some((p) => p > 0) || v.ticket.leisure > 0));
  const passItem = needPass ? (await loadPlayPass(db, { withItems: true })).passItem : null;
  for (const v of ours) {
    const team = teams.get(v.visitId)!;
    const list = [...(charges.get(v.billId) ?? [])];
    if (v.ticket) {
      const t = v.ticket;
      const passTier = passItem ? (team.quota.find((q) => q.kind === 'item' && q.refId === passItem.id)?.tier ?? null) : null;
      // 并进门票的畅玩券拆成单独一笔、按畅玩券项目抵（同团员分账，WQ19）；认不出畅玩券项目的整张按门票算
      const split = splitPassFromTicket(t.amount, t.amount, passItem ? t.passes : []);
      const flags = { manual: t.discounted, groupBuy: heldTickets.has(v.visitId) };
      list.push({ ref: 'ticket', name: `门票（${t.name}）`, quota: { kind: 'ticket', refId: t.typeId, tier: null, quantity: 1, amount: split.ticket }, ...flags });
      split.passes.forEach((amount, i) => {
        if (amount > 0) list.push({ ref: `pass:${i}`, name: `${passItem!.name}（随门票）`, quota: { kind: 'item', refId: passItem!.id, tier: passTier, quantity: 1, amount }, ...flags });
      });
      if (t.leisure > 0) {
        list.push({ ref: 'leisure', name: '随票娱乐费', quota: { kind: 'item', refId: passItem?.id ?? null, tier: passTier, quantity: 1, amount: t.leisure } });
      }
    }
    const p = dealVisitPlan(v.tagCode, team.deal, team.quota, list);
    const lineCovered = new Map<number, number>();
    let ticketCovered = 0;
    let leisureCovered = 0;
    for (const c of p.covered) {
      if (c.ref.startsWith('line:')) lineCovered.set(Number(c.ref.slice(5)), c.amount);
      else if (c.ref === 'leisure') leisureCovered += c.amount;
      else ticketCovered += c.amount;
    }
    plan.visits.set(v.visitId, { ...p, team, ticketCovered, leisureCovered, lineCovered });
  }
  // 保底差额：主手牌在这几张里的团（主手牌最后一起结，TD7）
  const seen = new Set<number>();
  for (const team of teams.values()) {
    if (seen.has(team.groupId) || team.masterVisitId === null || !plan.visits.has(team.masterVisitId)) continue;
    seen.add(team.groupId);
    const s = dealShortfall(team.deal, team.arrived, team.minCount);
    if (s.count > 0) plan.shortfalls.set(team.masterVisitId, { ...s, team });
  }
  return plan;
}

/** 这张牌按套餐多收的（1 份成交价 + 主手牌的保底差额）与抵掉的 */
export function dealAmountsOf(plan: DealPlan, visitId: number): { add: number; covered: number } {
  const v = plan.visits.get(visitId);
  const s = plan.shortfalls.get(visitId);
  return { add: (v?.deal ?? 0) + (s?.amount ?? 0), covered: v?.coveredTotal ?? 0 };
}

/**
 * 并进门票的畅玩券，一张一笔（分）：一张票里分几次单独买、多出来的每张单列（`cardPassAmounts`，与团员分账 team-leave.ts 同一个拆法），
 * 清单配 1 份畅玩卷的套餐只抵第一张、多出来的照价收（2026-12-11 P1 修了以后 pass.amount 含多出来的，整笔当一张会被套餐全抵掉）
 */
export const passAmountsOf = (cards: readonly Pick<PickCard, 'pass'>[] | undefined): number[] => (cards ?? []).flatMap((c) => cardPassAmounts(c));

/** 这次结账（核对）里的套餐团：保底差额、提醒、不能结的原因（TD8：主手牌不在这次里；TD10：套餐内的打过折、登了团购券） */
export function dealGroupViews(plan: DealPlan, visitIds: readonly number[]): GroupDealView[] {
  const byGroup = new Map<number, GroupDealView>();
  for (const [visitId, v] of plan.visits) {
    const t = v.team;
    let g = byGroup.get(t.groupId);
    if (!g) {
      const masterIn = t.masterVisitId !== null && visitIds.includes(t.masterVisitId);
      const s = masterIn ? (plan.shortfalls.get(t.masterVisitId!) ?? null) : null;
      g = {
        groupId: t.groupId,
        bookingNo: t.bookingNo,
        teamName: t.teamName,
        packageName: t.packageName,
        price: t.deal,
        arrived: t.arrived,
        minCount: t.minCount,
        masterTag: t.masterTag,
        visitIds: [],
        shortfall: s ? { count: s.count, amount: s.amount } : null,
        note: masterIn ? dealSettleNote({ deal: t.deal, arrived: t.arrived, minCount: t.minCount }) : '',
        blockers: masterIn ? [] : [dealMasterBlocker(t.teamName, t.masterTag)],
      };
      byGroup.set(t.groupId, g);
    }
    g.visitIds.push(visitId);
    g.blockers.push(...v.blockers);
  }
  return [...byGroup.values()];
}

/** 结账时：有不能结的原因整笔拒绝（与核对给页面的同一份） */
export function assertDealSettlable(plan: DealPlan, visitIds: readonly number[]): GroupDealView[] {
  const views = dealGroupViews(plan, visitIds);
  const blockers = views.flatMap((g) => g.blockers);
  if (blockers.length) throw conflict('GROUP_DEAL_BLOCKED', blockers.join('；'), { blockers });
  return views;
}

/**
 * 结账：在班次之后、同行组之前先锁这几个团的团队预订（id 升序，与按预订发牌同一个顺序：预订 → 同行组 → 来访），
 * 管家同时改成交价、保底人数，前台同时按预订发牌，都排在这一笔后面（docs/LOCKING.md 团队接待）
 */
export async function lockTeamBookings(tx: Tx, groupIds: readonly (number | null)[]): Promise<void> {
  const ids = [...new Set(groupIds.filter((g): g is number => g !== null))];
  if (ids.length === 0) return;
  await tx`
    SELECT b.id FROM group_bookings b
    WHERE b.id IN (SELECT g.group_booking_id FROM visit_groups g WHERE g.id IN ${tx(ids)} AND g.group_booking_id IS NOT NULL)
    ORDER BY b.id FOR UPDATE OF b`;
}

/**
 * TD10（店主 2026-12-11：套餐内的不能打折、不能用团购券）：这张牌是套餐团的，套餐此刻抵到哪几行明细、抵不抵门票（清单里有门票就抵）。
 * 单项打折、门票打折、登记团购券时在已锁的来访里调；不是套餐团为 null。结账时还按结账那一刻再核对一遍（dealVisitPlan 的 blockers）
 */
export async function dealCoverOfVisit(db: Db, visit: { id: number; billId: number }): Promise<{ teamName: string; lines: Set<number>; ticket: boolean } | null> {
  const team = (await dealTeamsOf(db, [Number(visit.id)])).get(Number(visit.id));
  if (!team) return null;
  return { teamName: team.teamName, lines: await dealCoveredLineIds(db, [Number(visit.billId)]), ticket: team.quota.some((q) => q.kind === 'ticket') };
}
