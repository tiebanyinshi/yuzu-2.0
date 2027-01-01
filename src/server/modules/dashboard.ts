// 经营看板（S3.5）：今天的在店、营业额与收款，近 7 个营业日走势。只读汇总，口径与日结一致。

import type { FastifyInstance } from 'fastify';
import { businessDateOf, businessDayStart } from '@shared/business-date';
import type { CheckoutMethod, DashboardData } from '@shared/checkout';
import { shiftDate } from '@shared/labels';
import { can } from '@shared/permissions';
import { readSnapshot, type Db } from '../db';
import { guard } from '../auth/guard';
import type { Deps } from '../lib/context';
import { loadFrontdeskRules } from './frontdesk/common';
import { loadTicketPick, pickVisitTicket } from './frontdesk/index';
import { DEFAULT_SETTINGS } from './settings';
import { memberTicketExtensions } from './ticket-extensions';
import { currentStoreId, DEFAULT_STORE_ID, storeIn } from '../lib/store-context';
import { withReportScope } from './stores';
import { blindRestricted } from './shifts';

async function dayNet(db: Db, date: string) {
  const [row] = await db<{ net: number; checkouts: number; rechargePaid: number }[]>`
    SELECT
      (SELECT coalesce(sum(total_amount) FILTER (WHERE business_date = ${date}), 0)
              - coalesce(sum(total_amount) FILTER (WHERE void_business_date = ${date}), 0)
       FROM checkouts WHERE (business_date = ${date} OR void_business_date = ${date}) AND ${storeIn(db, 'store_id')}) AS net,
      ((SELECT count(*) FROM checkouts WHERE business_date = ${date} AND ${storeIn(db, 'store_id')})
        - (SELECT count(*) FROM checkouts WHERE void_business_date = ${date} AND ${storeIn(db, 'store_id')}))::int AS checkouts,
      (SELECT coalesce(sum(paid_amount), 0) FROM recharges WHERE business_date = ${date} AND ${storeIn(db, 'store_id')}) AS recharge_paid`;
  return row!;
}

// 金额与结账沿用看板所选的营业日期。合并看客流时，各店分别从自己的切换点算起。
async function storeDays(db: Db, at: Date, timeZone: string) {
  const rows = await db<{ id: number; hour: number | null }[]>`
    SELECT s.id, coalesce(local.value, base.value)::int AS hour
    FROM stores s LEFT JOIN settings base ON base.key = 'business_day_start_hour'
    LEFT JOIN store_settings local ON local.store_id = s.id AND s.id <> ${DEFAULT_STORE_ID} AND local.key = 'business_day_start_hour'
    WHERE ${storeIn(db, 's.id')}`;
  return rows.map(({ id, hour }) => {
    const startHour = hour ?? DEFAULT_SETTINGS.businessDayStartHour;
    const date = businessDateOf(at, timeZone, startHour);
    return { id, date, start: businessDayStart(date, timeZone, startHour).toISOString() };
  });
}

async function inStoreStats(db: Db, at: Date, today: string, clocks: Awaited<ReturnType<typeof storeDays>>, timeZone: string) {
  // 本日来访与未结手牌直接取 visits。跨日且已结的用本日有效结账单定位，避免每分钟扫描来访历史。
  // 反结重结、团员或代付先离场都按首次离场截断。买单不离场仍继续累计；外出返回会清标记，无法回扣历次外出。
  type Stats = Omit<NonNullable<DashboardData['inStore']>, 'ticketEstimate' | 'noTicket' | 'differentDates'>;
  const [store] = await db<Stats[]>`
    WITH days AS (
      SELECT * FROM unnest(${clocks.map((c) => c.id)}::bigint[], ${clocks.map((c) => c.date)}::date[], ${clocks.map((c) => c.start)}::timestamptz[]) AS d(store_id, day, start_at)
    ), relevant AS (
      SELECT v.id, d.day, d.start_at FROM days d JOIN visits v ON v.store_id = d.store_id
      WHERE v.business_date = d.day AND v.status <> 'cancelled'
      UNION ALL
      SELECT v.id, d.day, d.start_at FROM days d JOIN visits v ON v.store_id = d.store_id
      WHERE v.business_date <> d.day AND v.status = 'open'
      UNION ALL
      SELECT v.id, d.day, d.start_at FROM days d JOIN checkouts c ON c.store_id = d.store_id AND c.business_date = d.day
      JOIN checkout_bills cb ON cb.checkout_id = c.id JOIN visits v ON v.id = cb.visit_id AND v.store_id = d.store_id
      WHERE c.status = 'completed' AND v.business_date <> d.day AND v.status = 'settled'
    ), spans AS (
      SELECT v.status = 'open' AS unpaid, b.amount_cents, v.business_date = r.day AS arrived_today,
             v.checked_in_at, r.start_at, v.away_since, coalesce(v.team_left_at, v.ticket_end_at, v.closed_at) AS left_at
      FROM relevant r JOIN visits v ON v.id = r.id LEFT JOIN bills b ON b.id = v.bill_id AND v.status = 'open'
    )
    SELECT count(*) FILTER (WHERE unpaid)::int AS count, coalesce(sum(amount_cents), 0) AS unsettled,
           count(*) FILTER (WHERE arrived_today AND checked_in_at <= ${at})::int AS arrivals,
           count(*) FILTER (WHERE left_at IS NULL AND away_since IS NULL AND checked_in_at <= ${at} AND arrived_today)::int AS here_today,
           count(*) FILTER (WHERE left_at IS NULL AND away_since IS NULL AND checked_in_at <= ${at} AND NOT arrived_today)::int AS here_earlier,
           count(*) FILTER (WHERE left_at IS NULL AND away_since IS NOT NULL AND checked_in_at <= ${at})::int AS away,
           coalesce(sum(greatest(0, extract(epoch FROM least(left_at, ${at}::timestamptz) - greatest(checked_in_at, start_at)))), 0) / 3600 AS person_hours
    FROM spans`;
  // 在店客人的门票按此刻（反结账后重结的按第一次结账的时刻）估算，与结账前核对同一算法（含会员的浴票延迟，v0.7.25 续）；没选票种的不计入
  const { overtimeGraceMinutes } = await loadFrontdeskRules(db);
  const open = await db<
    {
      id: number;
      ticketTypeId: number | null;
      ticketName: string | null;
      checkedInAt: string;
      price12h: number | null;
      price24h: number | null;
      ticketEndAt: string | null;
      memberId: number | null;
      ticketSegmentsDelta: number;
    }[]
  >`
    SELECT v.id, v.ticket_type_id, t.name AS ticket_name, v.checked_in_at, v.ticket_price_12h AS price12h, v.ticket_price_24h AS price24h, v.ticket_end_at,
           v.member_id, v.ticket_segments_delta
    FROM visits v LEFT JOIN ticket_types t ON t.id = v.ticket_type_id WHERE v.status = 'open' AND ${storeIn(db, 'v.store_id')}`;
  const extensions = await memberTicketExtensions(
    db,
    open.map((v) => v.memberId),
    today,
  );
  // 1206-06 / 07 / 08：按实际定票种估（门票 + 随票餐费，结账时两样都收）
  const pickCtx = await loadTicketPick(
    db,
    open.map((v) => Number(v.id)),
    timeZone,
  );
  let ticketEstimate = 0;
  for (const v of open) {
    const end = new Date(v.ticketEndAt ?? at);
    const extra = v.memberId ? (extensions.get(Number(v.memberId))?.minutes ?? 0) : 0;
    ticketEstimate += pickVisitTicket(pickCtx, v, end, overtimeGraceMinutes + extra)?.amount ?? 0;
  }
  const noTicket = open.filter((v) => v.price12h === null).length;
  return { ...store!, ticketEstimate, noTicket, differentDates: clocks.some((c) => c.date !== today) };
}

export async function dashboard(db: Db, at: Date, days: number, opts: { inStore: boolean; timeZone: string }): Promise<DashboardData> {
  const clocks = await storeDays(db, at, opts.timeZone);
  const today = clocks.find((c) => c.id === currentStoreId())!.date;
  const inStore = opts.inStore ? await inStoreStats(db, at, today, clocks, opts.timeZone) : null;
  const t = await dayNet(db, today);
  // 结账客人、门票、收款构成与日结同一营业口径（v0.7.1，测试会话 PR #15 问题 2）：当天结的计正数、当天反结账的计负数，
  // 前一营业日的单今天反结账时，原营业日不变、今天冲回
  const [guests] = await db<{ n: number; ticket: number }[]>`
    SELECT (coalesce(sum(cb.guests) FILTER (WHERE c.business_date = ${today}), 0) - coalesce(sum(cb.guests) FILTER (WHERE c.void_business_date = ${today}), 0))::int AS n,
           coalesce(sum(cb.ticket_amount) FILTER (WHERE c.business_date = ${today}), 0)
             - coalesce(sum(cb.ticket_amount) FILTER (WHERE c.void_business_date = ${today}), 0) AS ticket
    FROM checkout_bills cb JOIN checkouts c ON c.id = cb.checkout_id WHERE (c.business_date = ${today} OR c.void_business_date = ${today}) AND ${storeIn(db, 'c.store_id')}`;
  // 当天的退款单（v0.7.20）按退款方式冲减
  const byMethod = await db<{ method: CheckoutMethod; amount: number }[]>`
    WITH x AS (
      SELECT p.method,
             coalesce(sum(p.amount) FILTER (WHERE c.business_date = ${today}), 0) - coalesce(sum(p.amount) FILTER (WHERE c.void_business_date = ${today}), 0) AS amount
      FROM checkout_payments p JOIN checkouts c ON c.id = p.checkout_id
      WHERE (c.business_date = ${today} OR c.void_business_date = ${today}) AND ${storeIn(db, 'c.store_id')}
      GROUP BY p.method
      UNION ALL
      SELECT p.method, -sum(p.amount) FROM refund_payments p JOIN refunds r ON r.id = p.refund_id
      WHERE r.status = 'completed' AND r.business_date = ${today} AND ${storeIn(db, 'r.store_id')} GROUP BY p.method
    )
    SELECT method, sum(amount)::bigint AS amount FROM x GROUP BY method HAVING sum(amount) <> 0 ORDER BY amount DESC`;
  // 优惠 / 免单与营业额同一口径（与日结 businessTotals 一致）：当日结账的加上、当日反结账的减去，
  // 前一营业日带优惠的单今天反结账时冲回优惠，净营业额只减「应收 − 优惠」
  const [discount] = await db<{ amount: number; coupon: number; memberDiscount: number; refund: number }[]>`
    SELECT coalesce(sum(p.amount) FILTER (WHERE p.method IN ('discount', 'line_discount') AND c.business_date = ${today}), 0)
             - coalesce(sum(p.amount) FILTER (WHERE p.method IN ('discount', 'line_discount') AND c.void_business_date = ${today}), 0) AS amount,
           coalesce(sum(p.amount) FILTER (WHERE p.method = 'store_coupon' AND c.business_date = ${today}), 0)
             - coalesce(sum(p.amount) FILTER (WHERE p.method = 'store_coupon' AND c.void_business_date = ${today}), 0) AS coupon,
           -- 会员折扣（v0.7.25）：口径同券抵扣
           coalesce(sum(p.amount) FILTER (WHERE p.method = 'member_discount' AND c.business_date = ${today}), 0)
             - coalesce(sum(p.amount) FILTER (WHERE p.method = 'member_discount' AND c.void_business_date = ${today}), 0) AS member_discount,
           (SELECT coalesce(sum(amount), 0) FROM refunds WHERE status = 'completed' AND business_date = ${today} AND ${storeIn(db, 'store_id')}) AS refund
    FROM checkout_payments p JOIN checkouts c ON c.id = p.checkout_id
    WHERE p.method IN ('discount', 'store_coupon', 'member_discount', 'line_discount') AND (c.business_date = ${today} OR c.void_business_date = ${today})
      AND ${storeIn(db, 'c.store_id')}`;
  const [rc] = await db<{ n: number; online: number; onlineN: number }[]>`
    SELECT count(*)::int AS n, coalesce(sum(paid_amount) FILTER (WHERE channel = 'mp'), 0)::bigint AS online,
           (count(*) FILTER (WHERE channel = 'mp'))::int AS online_n
    FROM recharges WHERE business_date = ${today} AND ${storeIn(db, 'store_id')}`;
  // 储值退回（v0.7.26）：退的本金，与充值并列（不是营业额）
  const [mr] = await db<{ n: number; amount: number }[]>`
    SELECT count(*)::int AS n, coalesce(sum(principal), 0)::bigint AS amount FROM member_refunds WHERE business_date = ${today} AND ${storeIn(db, 'store_id')}`;
  const tickets = await db<DashboardData['tickets']>`
    SELECT cb.ticket_name AS name,
           (count(*) FILTER (WHERE c.business_date = ${today}) - count(*) FILTER (WHERE c.void_business_date = ${today}))::int AS count,
           coalesce(sum(cb.ticket_amount) FILTER (WHERE c.business_date = ${today}), 0) - coalesce(sum(cb.ticket_amount) FILTER (WHERE c.void_business_date = ${today}), 0) AS amount
    FROM checkout_bills cb JOIN checkouts c ON c.id = cb.checkout_id
    WHERE (c.business_date = ${today} OR c.void_business_date = ${today}) AND cb.ticket_name IS NOT NULL AND ${storeIn(db, 'c.store_id')}
    GROUP BY cb.ticket_name
    HAVING count(*) FILTER (WHERE c.business_date = ${today}) <> count(*) FILTER (WHERE c.void_business_date = ${today})
        OR coalesce(sum(cb.ticket_amount) FILTER (WHERE c.business_date = ${today}), 0) <> coalesce(sum(cb.ticket_amount) FILTER (WHERE c.void_business_date = ${today}), 0)
    ORDER BY count DESC`;
  const history: DashboardData['days'] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = shiftDate(today, -i);
    history.push({ date, ...(i === 0 ? t : await dayNet(db, date)) });
  }
  const openShifts = await db<DashboardData['openShifts']>`
    SELECT s.shift_no,
           -- 按钱箱交班的：钱箱名（此刻在上面的人）
           CASE WHEN s.drawer IS NULL THEN st.display_name
                ELSE s.drawer_name || coalesce('（' || (SELECT string_agg(ms.display_name, '、' ORDER BY m.joined_at, m.id)
                                                       FROM shift_members m JOIN staff ms ON ms.id = m.staff_id
                                                       WHERE m.shift_id = s.id AND m.left_at IS NULL) || '）', '') END AS staff_name,
           s.started_at
    FROM shifts s JOIN staff st ON st.id = s.staff_id
    WHERE s.status = 'open' AND ${storeIn(db, 's.store_id')} ORDER BY s.started_at`;
  return {
    today,
    inStore,
    todayStats: {
      checkouts: t.checkouts,
      guests: guests!.n,
      net: t.net,
      ticket: guests!.ticket,
      byMethod,
      discount: discount!.amount,
      coupon: discount!.coupon,
      memberDiscount: discount!.memberDiscount,
      refund: discount!.refund,
      rechargePaid: t.rechargePaid,
      rechargeCount: rc!.n,
      rechargeOnline: Number(rc!.online),
      rechargeOnlineCount: rc!.onlineN,
      memberRefund: Number(mr!.amount),
      memberRefundCount: mr!.n,
    },
    tickets,
    days: history,
    openShifts,
  };
}

export function registerDashboardRoutes(app: FastifyInstance, deps: Deps) {
  app.get('/api/dashboard', { preHandler: guard('ledger.readToday') }, async (req) => {
    // 历史营业日需要对应权限；没有时只看今天
    const days = can(req.actor, 'ledger.readHistory') ? 7 : 1;
    // 合并看（?scope=all，8.0.22 MD18）：店主与挂着几家店的人看自己能进的几家店的合计
    const data = await readSnapshot(deps.sql, (tx) => withReportScope(tx, req, () => dashboard(tx, new Date(), days, { inStore: can(req.actor, 'frontdesk.read'), timeZone: deps.config.timezone })));
    // 交班盲点（8.2.30）：还没提交实点的当班的人看不到今天按收款方式的合计（推得出应有现金），标 blind
    if (await blindRestricted(deps.sql, req.actor)) return { ...data, todayStats: { ...data.todayStats, byMethod: [], blind: true } };
    return data;
  });
}
