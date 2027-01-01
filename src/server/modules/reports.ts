// 数据看板（v0.6.0）：经营总览（任选时段、环比）、会员总览、今日值班数据。只读汇总，口径与日结一致。

import { clockKindLabel } from '@shared/technicians';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { businessDateOf } from '@shared/business-date';
import { shiftDate } from '@shared/labels';
import { channelLabel } from '@shared/members';
import { gradeLabel } from '@shared/membership';
import { can } from '@shared/permissions';
import {
  departmentItemTable,
  MAX_REPORT_DAYS,
  productRootTable,
  sharePercent,
  SKU_ROOT_MIXED,
  type DepartmentItem,
  type DepartmentItemTable,
  type DepartmentRevenue,
  type DutyExtras,
  type ExecutiveReport,
  type MemberBrief,
  type MembersReport,
  type PeriodKpis,
} from '@shared/reports';
import type { RoomBoardStatus, RoomsReport } from '@shared/rooms';
import { readSnapshot, type Db } from '../db';
import { guard } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { toCsv, CSV_TYPE, attachment, csvReply } from '../lib/csv';
import { downloadSignal, writeWorkbook } from '../spreadsheets/run';
import type { WbSheet } from '../lib/xlsx';
import type { Deps } from '../lib/context';
import { badRequest } from '../lib/errors';
import { dateSchema, parse } from '../lib/validate';
import { loadMembershipRules } from './membership';
import { loadSettings } from './settings';
import { loadTechnicians, technicianReport, withoutCommission } from './technicians';
import { settledTechnicianLines, withCommission } from './commission';
import { storeIn } from '../lib/store-context';
import { withReportScope } from './stores';
import { loadGuestRules } from './frontdesk';
import { lineSkuRefSql } from './product-sku-codes';

export interface Clock {
  tz: string;
  startHour: number;
}

/** 某个时间戳所属的营业日（SQL 片段） */
const bizDate = (db: Db, col: string, c: Clock) => db`((${db(col)} AT TIME ZONE ${c.tz}) - make_interval(hours => ${c.startHour}))::date`;

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

async function periodKpis(db: Db, from: string, to: string, c: Clock): Promise<PeriodKpis> {
  const [r] = await db<Omit<PeriodKpis, 'net' | 'perGuest'>[]>`
    SELECT
      (SELECT coalesce(sum(total_amount) FILTER (WHERE business_date BETWEEN ${from} AND ${to}), 0)
              - coalesce(sum(total_amount) FILTER (WHERE void_business_date BETWEEN ${from} AND ${to}), 0)
       FROM checkouts WHERE (business_date BETWEEN ${from} AND ${to} OR void_business_date BETWEEN ${from} AND ${to}) AND ${storeIn(db, 'store_id')}) AS receivable,
      (SELECT coalesce(sum(p.amount) FILTER (WHERE c.business_date BETWEEN ${from} AND ${to}), 0)
              - coalesce(sum(p.amount) FILTER (WHERE c.void_business_date BETWEEN ${from} AND ${to}), 0)
       FROM checkout_payments p JOIN checkouts c ON c.id = p.checkout_id
       WHERE p.method IN ('discount', 'line_discount') AND (c.business_date BETWEEN ${from} AND ${to} OR c.void_business_date BETWEEN ${from} AND ${to}) AND ${storeIn(db, 'c.store_id')}) AS discount,
      -- 券抵扣与退款单（v0.7.20）：券抵扣随结账单（反结账冲回），退款单按退款的营业日（作废的不算）
      (SELECT coalesce(sum(p.amount) FILTER (WHERE c.business_date BETWEEN ${from} AND ${to}), 0)
              - coalesce(sum(p.amount) FILTER (WHERE c.void_business_date BETWEEN ${from} AND ${to}), 0)
       FROM checkout_payments p JOIN checkouts c ON c.id = p.checkout_id
       WHERE p.method = 'store_coupon' AND (c.business_date BETWEEN ${from} AND ${to} OR c.void_business_date BETWEEN ${from} AND ${to}) AND ${storeIn(db, 'c.store_id')}) AS coupon,
      -- 会员折扣（v0.7.25）：口径同券抵扣
      (SELECT coalesce(sum(p.amount) FILTER (WHERE c.business_date BETWEEN ${from} AND ${to}), 0)
              - coalesce(sum(p.amount) FILTER (WHERE c.void_business_date BETWEEN ${from} AND ${to}), 0)
       FROM checkout_payments p JOIN checkouts c ON c.id = p.checkout_id
       WHERE p.method = 'member_discount' AND (c.business_date BETWEEN ${from} AND ${to} OR c.void_business_date BETWEEN ${from} AND ${to}) AND ${storeIn(db, 'c.store_id')}) AS member_discount,
      (SELECT coalesce(sum(amount), 0) FROM refunds WHERE status = 'completed' AND business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')}) AS refund,
      -- 结账客人、结账单、储值消费与日结同一营业口径（v0.7.1）：时段内结的计正数、时段内反结账 / 撤销的计负数
      -- 结账客人按人数：手牌每位 1 人，桌台按开台人数（餐饮第二步）
      (SELECT coalesce(sum(cb.guests) FILTER (WHERE c.business_date BETWEEN ${from} AND ${to}), 0)
              - coalesce(sum(cb.guests) FILTER (WHERE c.void_business_date BETWEEN ${from} AND ${to}), 0)
       FROM checkout_bills cb JOIN checkouts c ON c.id = cb.checkout_id
       WHERE (c.business_date BETWEEN ${from} AND ${to} OR c.void_business_date BETWEEN ${from} AND ${to}) AND ${storeIn(db, 'c.store_id')})::int AS guests,
      (SELECT count(*) FILTER (WHERE business_date BETWEEN ${from} AND ${to}) - count(*) FILTER (WHERE void_business_date BETWEEN ${from} AND ${to})
       FROM checkouts WHERE (business_date BETWEEN ${from} AND ${to} OR void_business_date BETWEEN ${from} AND ${to}) AND ${storeIn(db, 'store_id')})::int AS checkouts,
      (SELECT coalesce(sum(paid_amount), 0) FROM recharges WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')}) AS recharge_paid,
      (SELECT count(*) FROM recharges WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')})::int AS recharge_count,
      -- 储值退回（v0.7.26）：退的本金，与充值并列（不是营业额）
      (SELECT coalesce(sum(principal), 0) FROM member_refunds WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')})::bigint AS member_refund,
      (SELECT count(*) FROM member_refunds WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')})::int AS member_refund_count,
      ((SELECT coalesce(sum(total_amount), 0) FROM consumptions WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')})
        - (SELECT coalesce(sum(principal_amount + bonus_amount), 0) FROM reversals WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')})) AS wallet_consumed,
      (SELECT count(*) FROM members WHERE ${bizDate(db, 'created_at', c)} BETWEEN ${from} AND ${to})::int AS new_members`;
  const net = r!.receivable - r!.discount - r!.coupon - r!.memberDiscount - r!.refund;
  return { ...r!, net, perGuest: r!.guests ? Math.round(net / r!.guests) : 0 };
}

/**
 * 部门（项目分类）与项目：结账时记下的快照（v0.7.6，与对账包的部门参考表同一口径；以后改价目、改分类不影响已结的单），
 * 时段内结的计正数、反结账的计负数。discount 是分摊到这一项的优惠 / 免单与券抵扣；
 * refund 是时段内退款单退的金额（v0.7.20，按退款的营业日，作废的不算），份数减去退的份数
 */
async function itemLines(db: Db, from: string, to: string) {
  return db<{ category: string; name: string; quantity: number; amount: number; discount: number; refund: number }[]>`
    WITH k AS (
      SELECT id, 1 AS sign FROM checkouts WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')}
      UNION ALL
      SELECT id, -1 FROM checkouts WHERE void_business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')}
    ),
    x AS (
      SELECT ci.category, ci.name, k.sign * ci.quantity AS quantity, k.sign * ci.amount AS amount, k.sign * ci.discount AS discount, 0::bigint AS refund
      FROM k JOIN checkout_items ci ON ci.checkout_id = k.id
      UNION ALL
      SELECT ri.category, ri.name, -ri.quantity, 0, 0, ri.amount
      FROM refund_items ri JOIN refunds r ON r.id = ri.refund_id
      WHERE r.status = 'completed' AND r.business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'r.store_id')}
    )
    SELECT category, name, sum(quantity)::int AS quantity, sum(amount)::bigint AS amount, sum(discount)::bigint AS discount, sum(refund)::bigint AS refund
    FROM x
    GROUP BY 1, 2
    HAVING sum(quantity) <> 0 OR sum(amount) <> 0 OR sum(discount) <> 0 OR sum(refund) <> 0`;
}

/**
 * 部门项目明细的每一行是商品库的哪几样（店主 2026-12-11，docs/PRODUCT_LIBRARY.md 第 12 节）。结账快照只记了部门与名称，
 * 这里把这段时间结的、反结账的、退款单退的那几张结账单的明细（结账那一刻有效的）重新归一遍——部门、名称的归法与快照函数
 * yuzu_snapshot_checkout_items 同一套（快照函数改了归法，这里跟着改），再按明细对到商品库（product-sku-codes.ts）。
 * 结账以后改过项目分类的，现在归出来的部门与快照里的不一样，对不上就空着，不影响金额。只读
 */
async function itemSkus(db: Db, from: string, to: string): Promise<Map<string, { code: string; prefix: string | null }[]>> {
  const ref = lineSkuRefSql(db, 'l');
  const rows = await db<{ category: string; name: string; skuCode: string; prefix: string | null }[]>`
    WITH k AS (
      SELECT id FROM checkouts
      WHERE (business_date BETWEEN ${from} AND ${to} OR void_business_date BETWEEN ${from} AND ${to}) AND ${storeIn(db, 'store_id')}
      UNION
      SELECT ri.checkout_id FROM refund_items ri JOIN refunds r ON r.id = ri.refund_id
      WHERE r.status = 'completed' AND r.business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'r.store_id')}
    ),
    x AS (
      SELECT CASE WHEN l.ticket_type_id IS NOT NULL THEN '门票'
                  WHEN l.source = 'room' THEN coalesce(l.room_department, '客房')
                  WHEN uc.line_id IS NOT NULL THEN coalesce(nullif(btrim(su.price->>'department'), ''), nullif(sp.business_type, ''), '派对房')
                  WHEN l.item_id IS NULL THEN '其他（手动金额、赔偿等）'
                  ELSE coalesce(nullif(si.category, ''), '未分类') END AS category,
             CASE WHEN rc.kind = 'night' THEN '房费（全天房）' WHEN rc.kind = 'half_day' THEN '超时半天' WHEN rc.kind = 'block' THEN '钟点房'
                  WHEN uc.kind = 'fee' THEN '房费' WHEN uc.kind = 'open_fee' THEN '开台费' ELSE l.name END AS name,
             ${ref.kind} AS kind, ${ref.key} AS key
      FROM k JOIN checkouts ck ON ck.id = k.id JOIN checkout_bills cb ON cb.checkout_id = k.id
      JOIN bill_lines l ON l.bill_id = cb.bill_id AND l.posted_at <= ck.created_at AND (l.voided_at IS NULL OR l.voided_at > ck.created_at)
      LEFT JOIN service_items si ON si.id = l.item_id
      LEFT JOIN room_stay_charges rc ON rc.line_id = l.id
      LEFT JOIN space_usage_charges uc ON uc.line_id = l.id
      LEFT JOIN space_usages su ON su.id = uc.usage_id
      LEFT JOIN spaces sp ON sp.id = su.space_id
    )
    SELECT DISTINCT x.category, x.name, s.sku_code, c.prefix
    FROM x JOIN product_skus s ON s.source_kind = x.kind AND s.source_key = x.key AND s.sku_code IS NOT NULL
    LEFT JOIN product_categories c ON c.id = s.category_id
    ORDER BY s.sku_code`;
  const out = new Map<string, { code: string; prefix: string | null }[]>();
  for (const r of rows) {
    const k = `${r.category}\u0000${r.name}`;
    out.set(k, [...(out.get(k) ?? []), { code: r.skuCode, prefix: r.prefix }]);
  }
  return out;
}

/** 给部门项目明细的每一行带上 SKU 编码与一级类目 */
function withSkus<T extends { category: string; name: string }>(lines: T[], skus: Map<string, { code: string; prefix: string | null }[]>): (T & { skuCodes: string[]; skuRoot: string | null })[] {
  return lines.map((l) => {
    const hits = skus.get(`${l.category}\u0000${l.name}`) ?? [];
    const prefixes = new Set(hits.map((h) => h.prefix ?? ''));
    return { ...l, skuCodes: hits.map((h) => h.code), skuRoot: prefixes.size === 0 ? null : prefixes.size > 1 ? SKU_ROOT_MIXED : [...prefixes][0] || null };
  });
}

function byCategory(lines: { category: string; quantity: number; amount: number; discount: number; refund: number }[]) {
  const map = new Map<string, DepartmentRevenue>();
  for (const l of lines) {
    const x = map.get(l.category) ?? { category: l.category, quantity: 0, amount: 0, discount: 0, refund: 0 };
    x.quantity += l.quantity;
    x.amount += l.amount;
    x.discount += l.discount;
    x.refund += l.refund;
    map.set(l.category, x);
  }
  return [...map.values()].sort((a, b) => b.amount - a.amount);
}

export async function executiveReport(db: Db, from: string, to: string, c: Clock): Promise<ExecutiveReport> {
  const days = daysBetween(from, to);
  const prevTo = shiftDate(from, -1);
  const prevFrom = shiftDate(prevTo, -(days - 1));
  const kpis = await periodKpis(db, from, to, c);
  const prev = await periodKpis(db, prevFrom, prevTo, c);
  const trend = await db<ExecutiveReport['trend']>`
    WITH d AS (SELECT generate_series(${from}::date, ${to}::date, interval '1 day')::date AS date),
    rec AS (
      SELECT business_date AS date, sum(total_amount) AS amount FROM checkouts WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')} GROUP BY 1
      UNION ALL
      SELECT void_business_date, -sum(total_amount) FROM checkouts WHERE void_business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')} GROUP BY 1
    ),
    dis AS (
      -- 优惠 / 免单、券抵扣（v0.7.20）、会员折扣（v0.7.25），以及退款单（按退款的营业日）都从净营业额里减
      SELECT c.business_date AS date, sum(p.amount) AS amount FROM checkout_payments p JOIN checkouts c ON c.id = p.checkout_id
      WHERE p.method IN ('discount', 'store_coupon', 'member_discount', 'line_discount') AND c.business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'c.store_id')} GROUP BY 1
      UNION ALL
      SELECT c.void_business_date, -sum(p.amount) FROM checkout_payments p JOIN checkouts c ON c.id = p.checkout_id
      WHERE p.method IN ('discount', 'store_coupon', 'member_discount', 'line_discount') AND c.void_business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'c.store_id')} GROUP BY 1
      UNION ALL
      SELECT business_date, sum(amount) FROM refunds WHERE status = 'completed' AND business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')} GROUP BY 1
    ),
    g AS (
      SELECT c.business_date AS date, sum(cb.guests) AS n FROM checkout_bills cb JOIN checkouts c ON c.id = cb.checkout_id
      WHERE c.business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'c.store_id')} GROUP BY 1
      UNION ALL
      SELECT c.void_business_date, -sum(cb.guests) FROM checkout_bills cb JOIN checkouts c ON c.id = cb.checkout_id
      WHERE c.void_business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'c.store_id')} GROUP BY 1
    ),
    r AS (SELECT business_date AS date, sum(paid_amount) AS amount FROM recharges WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')} GROUP BY 1)
    SELECT to_char(d.date, 'YYYY-MM-DD') AS date,
           (coalesce((SELECT sum(amount) FROM rec WHERE rec.date = d.date), 0) - coalesce((SELECT sum(amount) FROM dis WHERE dis.date = d.date), 0))::bigint AS net,
           coalesce((SELECT sum(n) FROM g WHERE g.date = d.date), 0)::int AS guests,
           coalesce((SELECT amount FROM r WHERE r.date = d.date), 0)::bigint AS recharge_paid
    FROM d ORDER BY d.date`;
  // 收款构成、门票与日结同一营业口径：时段内结的计正数、时段内反结账的计负数（v0.7.1，测试会话 PR #15 问题 2）
  const inRange = (col: string) => db`${db(col)} BETWEEN ${from} AND ${to}`;
  // 退款单（v0.7.20）按退款方式冲减（按退款的营业日）
  const byMethod = await db<ExecutiveReport['byMethod']>`
    WITH x AS (
      SELECT p.method, (coalesce(sum(p.amount) FILTER (WHERE ${inRange('c.business_date')}), 0)
                        - coalesce(sum(p.amount) FILTER (WHERE ${inRange('c.void_business_date')}), 0))::bigint AS amount
      FROM checkout_payments p JOIN checkouts c ON c.id = p.checkout_id
      WHERE (${inRange('c.business_date')} OR ${inRange('c.void_business_date')}) AND ${storeIn(db, 'c.store_id')}
      GROUP BY p.method
      UNION ALL
      SELECT p.method, -sum(p.amount)::bigint FROM refund_payments p JOIN refunds r ON r.id = p.refund_id
      WHERE r.status = 'completed' AND ${inRange('r.business_date')} AND ${storeIn(db, 'r.store_id')} GROUP BY p.method
    )
    SELECT method, sum(amount)::bigint AS amount FROM x GROUP BY method HAVING sum(amount) <> 0 ORDER BY amount DESC`;
  const tickets = await db<ExecutiveReport['tickets']>`
    SELECT cb.ticket_name AS name,
           (count(*) FILTER (WHERE ${inRange('c.business_date')}) - count(*) FILTER (WHERE ${inRange('c.void_business_date')}))::int AS count,
           (coalesce(sum(cb.ticket_amount) FILTER (WHERE ${inRange('c.business_date')}), 0)
             - coalesce(sum(cb.ticket_amount) FILTER (WHERE ${inRange('c.void_business_date')}), 0))::bigint AS amount
    FROM checkout_bills cb JOIN checkouts c ON c.id = cb.checkout_id
    WHERE (${inRange('c.business_date')} OR ${inRange('c.void_business_date')}) AND cb.ticket_name IS NOT NULL AND ${storeIn(db, 'c.store_id')}
    GROUP BY cb.ticket_name
    HAVING count(*) FILTER (WHERE ${inRange('c.business_date')}) <> count(*) FILTER (WHERE ${inRange('c.void_business_date')})
        OR coalesce(sum(cb.ticket_amount) FILTER (WHERE ${inRange('c.business_date')}), 0) <> coalesce(sum(cb.ticket_amount) FILTER (WHERE ${inRange('c.void_business_date')}), 0)
    ORDER BY count DESC`;
  // 每一行带上商品库的 SKU 编码与一级类目（店主 2026-12-11）：只多两项，金额不动
  const lines = withSkus(await itemLines(db, from, to), await itemSkus(db, from, to));
  // 部门 × 项目明细（8.0.15）：就是这一份 lines，排好序给页面（分组、小计、占比由 departmentItemTable 算，页面与 CSV 共用）
  const items: DepartmentItem[] = departmentItemTable(lines).groups.flatMap((g) => g.items.map(({ net: _net, share: _share, ...i }) => i));
  const arrivals = await db<ExecutiveReport['arrivals']>`
    SELECT extract(hour FROM checked_in_at AT TIME ZONE ${c.tz})::int AS hour, count(*)::int AS count
    FROM visits WHERE business_date BETWEEN ${from} AND ${to} AND status <> 'cancelled' AND ${storeIn(db, 'store_id')}
    GROUP BY 1 ORDER BY 1`;
  const baseCategory = (await loadGuestRules(db)).categories[0] ?? '普通';
  // 1205-12：同一批来访按小时 × 男宾 / 女宾 / 儿童 × 客人类型（儿童 = 客人类型选了「儿童」的；旧的儿童区手牌也算儿童）
  const arrivalMix = await db<ExecutiveReport['arrivalMix']>`
    SELECT extract(hour FROM checked_in_at AT TIME ZONE ${c.tz})::int AS hour,
           CASE WHEN guest_category = '儿童' OR zone = 'child' THEN 'child' WHEN zone = 'female' THEN 'female' ELSE 'male' END AS sex,
           coalesce(nullif(guest_category, ''), ${baseCategory}) AS category, count(*)::int AS count
    FROM visits WHERE business_date BETWEEN ${from} AND ${to} AND status <> 'cancelled' AND ${storeIn(db, 'store_id')}
    GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`;
  // 1 米以下儿童（店主 2026-12-17）：不算在到店人数里，单列；按那张牌的接待时间分小时。
  // 敲错改的（mistake）冲掉，孩子先走（left）减的那部分不冲（到过店）
  const arrivalKids = await db<NonNullable<ExecutiveReport['arrivalKids']>>`
    WITH k AS (
      SELECT k.visit_id,
             sum(CASE WHEN k.kind = 'left' THEN greatest(k.boys, 0) ELSE k.boys END) AS boys,
             sum(CASE WHEN k.kind = 'left' THEN greatest(k.girls, 0) ELSE k.girls END) AS girls
      FROM visit_kids k JOIN visits v ON v.id = k.visit_id
      WHERE v.business_date BETWEEN ${from} AND ${to} AND v.status <> 'cancelled' AND ${storeIn(db, 'v.store_id')}
      GROUP BY k.visit_id
    )
    SELECT extract(hour FROM v.checked_in_at AT TIME ZONE ${c.tz})::int AS hour,
           sum(greatest(k.boys, 0))::int AS boys, sum(greatest(k.girls, 0))::int AS girls
    FROM k JOIN visits v ON v.id = k.visit_id
    GROUP BY 1 HAVING sum(greatest(k.boys, 0)) + sum(greatest(k.girls, 0)) > 0 ORDER BY 1`;
  return {
    from,
    to,
    days,
    prevFrom,
    prevTo,
    kpis,
    prev,
    trend,
    byMethod,
    tickets,
    departments: byCategory(lines),
    topItems: lines
      .filter((l) => l.category !== '门票' && l.amount > 0)
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 10),
    items,
    productRoots: await productRootsOf(db),
    arrivals,
    arrivalMix,
    arrivalKids,
  };
}

/** 商品库的一级类目（含门店自己加的；停用的也列，以前的单可能用过） */
const productRootsOf = (db: Db) => db<{ prefix: string; name: string }[]>`SELECT prefix, name FROM product_categories WHERE level = 1 ORDER BY sort_order, id`;

const csvYuan = (c: number) => `${c < 0 ? '-' : ''}${Math.trunc(Math.abs(c) / 100)}.${String(Math.abs(c) % 100).padStart(2, '0')}`;

type ItemAmounts = DepartmentItemTable['total'];

/**
 * 项目明细的两种 CSV 共用：一行一个项目，每一组后面一行小计，最后一行合计；再下面两行是对照用的应收与净营业额
 * （与经营总览上面的数同一次查询），合计行与它们应当一分不差。heads 是前面几列文字（最后一列是项目）
 */
async function itemsCsv<I extends ItemAmounts & { share: number | null }>(
  db: Db,
  period: { from: string; to: string; c: Clock },
  o: { heads: string[]; shareLabel: string; groups: { name: string; group: ItemAmounts; items: I[] }[]; total: ItemAmounts; textOf: (groupName: string, i: I) => string[] },
): Promise<{ csv: string; rows: number }> {
  const { from, to, c } = period;
  const kpis = await periodKpis(db, from, to, c);
  const blanks = o.heads.slice(1).map(() => '');
  const line = (text: string[], x: ItemAmounts, share: string) => [...text, x.quantity, csvYuan(x.amount), share, csvYuan(x.discount), csvYuan(x.refund), csvYuan(x.net)];
  const rows: (string | number)[][] = [[...o.heads, '销售数量', '销售金额（应收，元）', o.shareLabel, '优惠（元）', '退款（元）', '净额（元）']];
  for (const g of o.groups) {
    for (const i of g.items) rows.push(line(o.textOf(g.name, i), i, sharePercent(i.share)));
    rows.push(line([g.name, ...blanks.slice(1), '小计'], g.group, sharePercent(g.group.amount > 0 ? 1 : null)));
  }
  rows.push(line(['合计', ...blanks], o.total, ''));
  rows.push([`对照：应收（${from} 至 ${to}）`, ...blanks, '', csvYuan(kpis.receivable), '', '', '', '']);
  rows.push([`对照：净营业额（${from} 至 ${to}）`, ...blanks, '', '', '', '', '', csvYuan(kpis.net)]);
  return { csv: toCsv(rows), rows: o.groups.reduce((n, g) => n + g.items.length, 0) };
}

/** 部门项目明细的 CSV（8.0.15，docs/ORDERS_V8015.md 第 3 节）：按部门分组 */
export async function departmentItemsCsv(db: Db, from: string, to: string, c: Clock): Promise<{ csv: string; rows: number }> {
  const { groups, total } = departmentItemTable(await itemLines(db, from, to));
  return itemsCsv(
    db,
    { from, to, c },
    { heads: ['部门', '项目'], shareLabel: '占该部门金额比', groups: groups.map((g) => ({ name: g.category, group: g, items: g.items })), total, textOf: (name, i) => [name, i.name] },
  );
}

/**
 * 按商品类目的 CSV（店主 2026-12-11，docs/PRODUCT_LIBRARY.md 第 12 节）：部门项目明细按商品库的一级类目重新分组，
 * 每个项目带 SKU 编码与部门——与部门项目明细同一份数，合计一分不差
 */
export async function productRootsCsv(db: Db, from: string, to: string, c: Clock): Promise<{ csv: string; rows: number }> {
  const { groups, total } = productRootTable(withSkus(await itemLines(db, from, to), await itemSkus(db, from, to)), await productRootsOf(db));
  return itemsCsv(
    db,
    { from, to, c },
    {
      heads: ['商品类目（一级）', 'SKU 编码', '部门', '项目'],
      shareLabel: '占该类目金额比',
      groups: groups.map((g) => ({ name: g.name, group: g, items: g.items })),
      total,
      textOf: (name, i) => [name, (i.skuCodes ?? []).join('、'), i.category, i.name],
    },
  );
}

const MEMBER_BRIEF = (db: Db) => db`
  m.id, m.member_no, m.name, right(m.phone, 4) AS phone_tail, m.principal_balance + m.bonus_balance AS balance,
  (SELECT max(le.created_at) FROM ledger_entries le WHERE le.member_id = m.id) AS last_activity_at`;

export async function membersReport(db: Db, from: string, to: string, c: Clock): Promise<MembersReport> {
  const settings = await loadSettings(db);
  const rules = await loadMembershipRules(db);
  const [t] = await db<MembersReport['totals'][]>`
    SELECT count(*)::int AS members, count(*) FILTER (WHERE principal_balance + bonus_balance > 0)::int AS with_balance,
           coalesce(sum(principal_balance), 0) AS principal, coalesce(sum(bonus_balance), 0) AS bonus,
           count(*) FILTER (WHERE status = 'frozen')::int AS frozen
    FROM members`;
  const [a] = await db<MembersReport['activity'][]>`
    WITH x AS (
      SELECT m.principal_balance + m.bonus_balance AS balance, (SELECT max(le.created_at) FROM ledger_entries le WHERE le.member_id = m.id) AS last_at
      FROM members m WHERE m.principal_balance + m.bonus_balance > 0
    )
    SELECT count(*) FILTER (WHERE last_at >= now() - interval '30 days')::int AS active30,
           count(*) FILTER (WHERE last_at < now() - interval '30 days' AND last_at >= now() - interval '90 days')::int AS active90,
           count(*) FILTER (WHERE last_at IS NULL OR last_at < now() - interval '90 days')::int AS dormant,
           coalesce(sum(balance) FILTER (WHERE last_at IS NULL OR last_at < now() - interval '90 days'), 0) AS dormant_balance
    FROM x`;
  const [p] = await db<MembersReport['period'][]>`
    SELECT (SELECT count(*) FROM members WHERE ${bizDate(db, 'created_at', c)} BETWEEN ${from} AND ${to})::int AS new_members,
           (SELECT coalesce(sum(paid_amount), 0) FROM recharges WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')}) AS recharge_paid,
           (SELECT count(*) FROM recharges WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')})::int AS recharge_count,
           (SELECT count(DISTINCT member_id) FROM recharges WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')})::int AS recharge_members,
           (SELECT coalesce(sum(principal), 0) FROM member_refunds WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')})::bigint AS member_refund,
           (SELECT count(*) FROM member_refunds WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')})::int AS member_refund_count,
           (SELECT coalesce(sum(total_amount), 0) FROM consumptions WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')} AND status = 'completed') AS wallet_consumed,
           (SELECT count(DISTINCT member_id) FROM consumptions WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')} AND status = 'completed')::int AS consume_members`;
  const channelRows = await db<{ channel: string | null; total: number; fresh: number }[]>`
    SELECT channel, count(*)::int AS total,
           count(*) FILTER (WHERE ${bizDate(db, 'created_at', c)} BETWEEN ${from} AND ${to})::int AS fresh
    FROM members GROUP BY channel`;
  const label = (key: string | null) => channelLabel(settings.memberChannels, key) ?? '未登记';
  const channels = (pick: 'total' | 'fresh') =>
    channelRows
      .filter((r) => r[pick] > 0)
      .map((r) => ({ channel: r.channel, label: label(r.channel), count: r[pick] }))
      .sort((x, y) => y.count - x.count);

  // 档级分布（会员体系 v2：档级存在会员一行上；19 个状态的分布见后台「会员体系」看板）
  const gradeRows = await db<{ grade: number; count: number; balance: number }[]>`
    SELECT grade, count(*)::int AS count, coalesce(sum(principal_balance + bonus_balance), 0) AS balance FROM members GROUP BY grade`;
  const levels = rules.grades.map((g, i) => {
    const r = gradeRows.find((x) => x.grade === i);
    return { level: i, name: `L${i} ${g.name}`, count: r?.count ?? 0, balance: Number(r?.balance ?? 0) };
  });

  const withLevel = async (rows: (Omit<MemberBrief, 'levelName'> & Record<string, unknown>)[]) => {
    if (!rows.length) return [];
    const lv = await db<{ id: number; grade: number; tier: number | null }[]>`SELECT id, grade, tier FROM members WHERE id IN ${db(rows.map((r) => r.id))}`;
    const map = new Map(lv.map((x) => [x.id, gradeLabel(rules, x.grade, x.tier)]));
    return rows.map((r) => ({ ...r, levelName: map.get(r.id) ?? '' }));
  };
  const topBalance = await withLevel(await db`SELECT ${MEMBER_BRIEF(db)} FROM members m WHERE m.principal_balance + m.bonus_balance > 0 ORDER BY balance DESC, m.id LIMIT 10`);
  const topRecharge = (await withLevel(
    await db`
      SELECT ${MEMBER_BRIEF(db)}, x.paid FROM (
        SELECT member_id, sum(paid_amount) AS paid FROM recharges WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')} GROUP BY member_id
      ) x JOIN members m ON m.id = x.member_id ORDER BY x.paid DESC, m.id LIMIT 10`,
  )) as (MemberBrief & { paid: number })[];
  const dormantList = await withLevel(
    await db`
      SELECT * FROM (SELECT ${MEMBER_BRIEF(db)} FROM members m WHERE m.principal_balance + m.bonus_balance > 0) x
      WHERE last_activity_at IS NULL OR last_activity_at < now() - interval '90 days'
      ORDER BY balance DESC, id LIMIT 10`,
  );
  const [bx] = await db<MembersReport['bonusExpiring'][]>`
    SELECT coalesce(sum(remaining), 0) AS amount, count(DISTINCT member_id)::int AS members
    FROM bonus_lots WHERE remaining > 0 AND expires_at IS NOT NULL AND expires_at < now() + interval '30 days'`;
  return {
    from,
    to,
    totals: t!,
    activity: a!,
    period: p!,
    newByChannel: channels('fresh'),
    allByChannel: channels('total'),
    levels: [...levels.values()],
    topBalance: topBalance as MemberBrief[],
    topRecharge,
    dormantList: dormantList as MemberBrief[],
    bonusExpiring: bx!,
  };
}

/** 今日看板的值班数据：分时结账与接待、部门构成、在店最久的客人（在店客人只给能看前台的岗位） */
export async function dutyExtras(db: Db, today: string, c: Clock, opts: { inStore: boolean } = { inStore: true }): Promise<DutyExtras> {
  const rows = await db<{ hour: number; checkouts: number; arrivals: number }[]>`
    SELECT h AS hour,
           (SELECT count(*) FROM checkouts WHERE business_date = ${today} AND status = 'completed' AND ${storeIn(db, 'store_id')}
              AND extract(hour FROM created_at AT TIME ZONE ${c.tz}) = h)::int AS checkouts,
           (SELECT count(*) FROM visits WHERE business_date = ${today} AND status <> 'cancelled' AND ${storeIn(db, 'store_id')}
              AND extract(hour FROM checked_in_at AT TIME ZONE ${c.tz}) = h)::int AS arrivals
    FROM generate_series(0, 23) h ORDER BY h`;
  // 按营业日的顺序排（从切换时刻起），例如 06 点切换时 06、07 … 23、00 … 05
  const hourly = [...rows.slice(c.startHour), ...rows.slice(0, c.startHour)];
  const longStays = opts.inStore
    ? await db<NonNullable<DutyExtras['longStays']>>`
        SELECT v.id AS visit_id, t.code AS tag_code, coalesce(m.name, nullif(v.guest_label, ''), '散客') AS guest, v.checked_in_at, b.amount_cents
        FROM visits v JOIN hand_tags t ON t.id = v.tag_id JOIN bills b ON b.id = v.bill_id LEFT JOIN members m ON m.id = v.member_id
        WHERE v.status = 'open' AND v.team_left_at IS NULL AND v.ticket_end_at IS NULL AND v.away_since IS NULL AND v.checked_in_at <= now()
          AND ${storeIn(db, 'v.store_id')} ORDER BY v.checked_in_at, v.id LIMIT 8`
    : null;
  return { hourly, departments: byCategory(await itemLines(db, today, today)), longStays };
}

const PeriodQuery = z.object({ from: dateSchema('开始日期'), to: dateSchema('结束日期') });

/** 门店时区与营业日切换时刻，以及此刻的营业日（看板、ERP 营业数据共用） */
/** 看板「客房」（S7）：此刻的房态与押金；时段内的入住、挂的晚数 / 段数、房费营业额（结账口径，与部门参考表同一口径）与押金 */
export async function roomsReport(db: Db, from: string, to: string): Promise<RoomsReport> {
  const status = await db<{ housekeeping: string; occupied: boolean }[]>`
    SELECT r.housekeeping, EXISTS (SELECT 1 FROM room_stays s WHERE s.room_id = r.id AND s.status = 'open') AS occupied FROM rooms r WHERE r.active AND ${storeIn(db, 'r.store_id')}`;
  const counts: Record<RoomBoardStatus, number> = { vacant: 0, occupied: 0, dirty: 0, maintenance: 0 };
  for (const r of status) counts[r.occupied ? 'occupied' : r.housekeeping === 'clean' ? 'vacant' : (r.housekeeping as RoomBoardStatus)] += 1;
  const [held] = await db<{ amount: number }[]>`
    SELECT coalesce(sum(CASE WHEN d.kind = 'receive' THEN d.amount ELSE -d.amount END), 0) AS amount
    FROM room_deposits d JOIN room_stays s ON s.id = d.stay_id WHERE s.status = 'open' AND ${storeIn(db, 's.store_id')}`;
  // 房费营业额：每张结账单结账那一刻的房费明细，时段内结的计正数、反结账的计负数
  const revenueRows = await db<{ date: string; kind: string; quantity: number; amount: number }[]>`
    WITH k AS (
      SELECT id, created_at, business_date AS d, 1 AS sign FROM checkouts WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')}
      UNION ALL
      SELECT id, created_at, void_business_date, -1 FROM checkouts WHERE void_business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')}
    )
    SELECT k.d AS date, rc.kind, sum(k.sign * l.quantity)::int AS quantity, sum(k.sign * l.amount)::bigint AS amount
    FROM k JOIN checkout_bills cb ON cb.checkout_id = k.id
    JOIN bill_lines l ON l.bill_id = cb.bill_id AND l.source = 'room' AND l.posted_at <= k.created_at AND (l.voided_at IS NULL OR l.voided_at > k.created_at)
    JOIN room_stay_charges rc ON rc.line_id = l.id
    GROUP BY 1, 2`;
  const stays = await db<{ date: string; checkins: number }[]>`
    SELECT business_date AS date, count(*)::int AS checkins FROM room_stays
    WHERE business_date BETWEEN ${from} AND ${to} AND status <> 'cancelled' AND ${storeIn(db, 'store_id')} GROUP BY 1`;
  const nightRows = await db<{ date: string; nights: number }[]>`
    SELECT c.night_date AS date, count(*)::int AS nights FROM room_stay_charges c JOIN bill_lines l ON l.id = c.line_id
    JOIN room_stays rs ON rs.id = c.stay_id AND ${storeIn(db, 'rs.store_id')}
    WHERE c.kind = 'night' AND l.status = 'active' AND c.night_date BETWEEN ${from} AND ${to} GROUP BY 1`;
  const [blocks] = await db<{ n: number }[]>`
    SELECT count(*)::int AS n FROM room_stay_charges c JOIN bill_lines l ON l.id = c.line_id
    JOIN room_stays rs ON rs.id = c.stay_id AND ${storeIn(db, 'rs.store_id')}
    WHERE c.kind = 'block' AND l.status = 'active' AND l.business_date BETWEEN ${from} AND ${to}`;
  const [dep] = await db<{ received: number; refunded: number }[]>`
    SELECT coalesce(sum(amount) FILTER (WHERE kind = 'receive'), 0) AS received,
           coalesce(sum(amount) FILTER (WHERE kind = 'refund'), 0) AS refunded
    FROM room_deposits WHERE business_date BETWEEN ${from} AND ${to} AND stay_id IN (SELECT id FROM room_stays WHERE ${storeIn(db, 'store_id')})`;
  const KIND_NAMES: Record<string, string> = { night: '房费（全天房）', half_day: '超时半天', block: '钟点房' };
  const byKind = ['night', 'half_day', 'block'].flatMap((kind) => {
    const rows = revenueRows.filter((r) => r.kind === kind);
    const quantity = rows.reduce((t, r) => t + r.quantity, 0);
    const amount = rows.reduce((t, r) => t + r.amount, 0);
    return quantity || amount ? [{ name: KIND_NAMES[kind]!, quantity, amount }] : [];
  });
  const total = byKind.reduce((t, r) => t + r.amount, 0);
  const night = byKind.find((r) => r.name === KIND_NAMES.night);
  const days: RoomsReport['days'] = [];
  for (let d = from; d <= to; d = shiftDate(d, 1)) {
    days.push({
      date: d,
      checkins: stays.find((x) => x.date === d)?.checkins ?? 0,
      nights: nightRows.find((x) => x.date === d)?.nights ?? 0,
      revenue: revenueRows.filter((x) => x.date === d).reduce((t, x) => t + x.amount, 0),
    });
  }
  return {
    from,
    to,
    now: { counts, rooms: status.length, depositHeld: held!.amount },
    checkins: stays.reduce((t, x) => t + x.checkins, 0),
    nights: nightRows.reduce((t, x) => t + x.nights, 0),
    blocks: blocks!.n,
    revenue: { total, byKind },
    averageRate: night && night.quantity > 0 ? Math.round(night.amount / night.quantity) : null,
    deposits: dep!,
    days,
  };
}

export async function reportClock(deps: Deps): Promise<{ c: Clock; today: string }> {
  const s = await loadSettings(deps.sql);
  const c: Clock = { tz: deps.config.timezone, startHour: s.businessDayStartHour };
  return { c, today: businessDateOf(new Date(), c.tz, c.startHour) };
}

/** 任选时段的查询参数：日期真实存在、开始不晚于结束、结束不晚于今天的营业日、不超过 MAX_REPORT_DAYS 天 */
export function reportPeriod(q: unknown, today: string) {
  const { from, to } = parse(PeriodQuery, q);
  if (from > to) throw badRequest('开始日期不能晚于结束日期');
  if (to > today) throw badRequest('结束日期不能晚于今天的营业日');
  if (daysBetween(from, to) > MAX_REPORT_DAYS) throw badRequest(`一次最多看 ${MAX_REPORT_DAYS} 天`);
  return { from, to };
}

type CommissionedLine = Awaited<ReturnType<typeof withCommission>>[number];

/** 提成明细（CSV、Excel）共用的列：从营业日到实际分钟；技师的工号两份表叫法不同 */
const commissionHeads = (techNo: string) => `营业日 结账单号 计入 手牌 ${techNo} 技师 项目 钟数 上钟方式 金额（元） 基本提成（元） 点钟奖励（元） 提成合计（元） 提成规则 实际分钟`.split(' ');

/** 提成明细的一行：cells 对着 commissionHeads，后面的计算式、扩钟确认单给（Excel 在它们前面多一列补录时长）；yuan 是金额的写法 */
function commissionCells<M extends string | number>(l: CommissionedLine, techs: Awaited<ReturnType<typeof loadTechnicians>>, yuan: (cents: number) => M) {
  const t = techs.get(l.technicianId)!;
  return {
    cells: [
      l.businessDate,
      l.checkoutNo,
      l.sign > 0 ? '结账' : '反结账冲回',
      l.tagCode,
      t.techNo,
      t.name,
      l.name,
      l.sign * l.quantity,
      clockKindLabel(l.callType, l.extension),
      yuan(l.sign * l.amount),
      yuan(l.base),
      yuan(l.bonus),
      yuan(l.base + l.bonus),
      l.versionId ? `第 ${l.versionId} 版` : '默认',
      // 12.08：按分钟的实际分钟、计算式（金额取正数写），扩钟的确认状态
      l.minutes === null ? '' : l.sign * l.minutes,
    ],
    formula: l.formula,
    confirmed: l.call ? (l.call.status === 'confirmed' ? `已确认（${l.call.reviewedBy ?? ''}）` : '待确认') : '',
  };
}

export function registerDashboardReportRoutes(app: FastifyInstance, deps: Deps) {
  /** 按任选的时段取一份报表：合并看几家店时一起算，都在同一个快照里读 */
  const report = async <T>(req: FastifyRequest, read: (tx: Db, from: string, to: string, c: Clock) => Promise<T>) => {
    const { c, today } = await reportClock(deps);
    const { from, to } = reportPeriod(req.query, today);
    return { from, to, data: await withReportScope(deps.sql, req, () => readSnapshot(deps.sql, (tx) => read(tx, from, to, c))) };
  };
  /** 项目明细的导出：记审计 */
  const itemsExport = (path: string, targetType: string, name: string, read: typeof departmentItemsCsv) =>
    app.get(path, { preHandler: guard('report.executive') }, async (req, reply) => {
      const { from, to, data } = await report(req, read);
      await writeAudit(deps.sql, { staffId: req.actor.id, action: 'export', targetType, targetId: `${from}~${to}`, detail: { from, to, rows: data.rows }, ip: req.ip });
      return csvReply(reply, `${name}_${from}_${to}.csv`, data.csv);
    });

  app.get('/api/reports/executive', { preHandler: guard('report.executive') }, async (req) => (await report(req, executiveReport)).data);

  // 部门项目明细（8.0.15）、按商品类目（店主 2026-12-11）的导出：时段与权限同经营总览
  itemsExport('/api/reports/executive/items.csv', 'executive_items', '部门项目明细', departmentItemsCsv);
  itemsExport('/api/reports/executive/skus.csv', 'executive_skus', '商品类目汇总', productRootsCsv);

  app.get('/api/reports/members', { preHandler: guard('report.members') }, async (req) => (await report(req, membersReport)).data);

  // 客房（S7）：经营总览的岗位看
  app.get('/api/reports/rooms', { preHandler: guard('report.executive') }, async (req) => (await report(req, roomsReport)).data);

  app.get('/api/reports/technicians', { preHandler: guard('report.technicians') }, async (req) => {
    const { data } = await report(req, technicianReport);
    return can(req.actor, 'report.commission') ? data : withoutCommission(data);
  });

  // 提成明细（发工资核对用）：每条技师明细的结账单、手牌、项目、钟数、点钟 / 轮钟、金额与提成，按结账时刻的规则版本
  app.get('/api/reports/technicians/commission.csv', { preHandler: guard('report.commission') }, async (req, reply) => {
    const {
      from,
      to,
      data: { lines, techs },
    } = await report(req, async (tx, from, to) => ({
      lines: await withCommission(tx, await settledTechnicianLines(tx, from, to)),
      techs: await loadTechnicians(tx),
    }));
    await writeAudit(deps.sql, { staffId: req.actor.id, action: 'export', targetType: 'technician_commission', targetId: `${from}~${to}`, ip: req.ip });
    attachment(reply, `技师提成明细_${from}_${to}.csv`, CSV_TYPE);
    return toCsv([
      [...commissionHeads('工号'), '计算式', '扩钟确认'],
      ...lines.map((l) => {
        const { cells, formula, confirmed } = commissionCells(l, techs, csvYuan);
        return [...cells, formula, confirmed];
      }),
    ]);
  });

  // 标准 Excel 提成明细导出（店主 2026-12-22 技师 0→1 断点 4）：带 OA 工号 emp_no 与员工编号 staff_id，纯明细行方便直接对接发薪
  app.get('/api/reports/technicians/commission.xlsx', { preHandler: guard('report.commission') }, async (req, reply) => {
    const {
      from,
      to,
      data: { lines, techs, staffByTech },
    } = await report(req, async (tx, from, to) => {
      const settled = await withCommission(tx, await settledTechnicianLines(tx, from, to));
      const allTechs = await loadTechnicians(tx);
      const ids = [...new Set(settled.map((l) => Number(l.technicianId)))];
      const links = ids.length
        ? await tx<{ id: number; staffId: number | null; empNo: string | null }[]>`
            SELECT t.id::int AS id, t.staff_id::int AS staff_id, p.emp_no
            FROM technicians t LEFT JOIN staff_profiles p ON p.staff_id = t.staff_id
            WHERE t.id IN ${tx(ids)}`
        : [];
      return {
        lines: settled,
        techs: allTechs,
        staffByTech: new Map(links.map((x) => [x.id, { staffId: x.staffId, empNo: x.empNo }])),
      };
    });
    const headers = ['OA工号', '员工编号', ...commissionHeads('技师工号'), '补录时长', '计算式', '扩钟确认'];
    const yuanNum = (c: number) => Number((c / 100).toFixed(2));
    const sheet: WbSheet = {
      name: '技师提成明细',
      active: true,
      freezeRows: 1,
      widths: headers.map((h) => Math.max(11, h.length * 2 + 2)),
      rows: [
        { height: 24, cells: headers.map((h, i) => ({ v: h, style: i < 2 ? ('required' as const) : ('optional' as const) })) },
        ...lines.map((l) => {
          const link = staffByTech.get(Number(l.technicianId));
          const { cells, formula, confirmed } = commissionCells(l, techs, yuanNum);
          const adj = l.board !== null && l.minutes === null ? '' : (l.adjustedMinutes ?? '');
          return { cells: [link?.empNo ?? '', link?.staffId ?? '', ...cells, adj, formula, confirmed] };
        }),
      ],
    };
    const buffer = await writeWorkbook([sheet], [], downloadSignal(reply));
    await writeAudit(deps.sql, {
      staffId: req.actor.id,
      action: 'export',
      targetType: 'technician_commission_xlsx',
      targetId: `${from}~${to}`,
      detail: { from, to, rows: lines.length, format: 'xlsx' },
      ip: req.ip,
    });
    attachment(reply, `技师提成明细_${from}_${to}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return reply.send(buffer);
  });

  app.get('/api/reports/duty', { preHandler: guard('ledger.readToday') }, async (req) => {
    const { c, today } = await reportClock(deps);
    // 在店客人（姓名、手牌、入场时间、未结金额）属于「查看在店手牌」：没有这项权限的岗位（例如客户经理）看不到
    return withReportScope(deps.sql, req, () => readSnapshot(deps.sql, (tx) => dutyExtras(tx, today, c, { inStore: can(req.actor, 'frontdesk.read') })));
  });
}
