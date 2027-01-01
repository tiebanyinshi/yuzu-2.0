// 交班（S3.4；店主 2026-10-27 #11：店员交班时需要做交班表或日结）。
//
//   · 开班：登记备用金；一位员工同时只能有一个未交班的班次；
//   · 交班表：本班次本人经办的结账与充值，按收款方式汇总；会员储值、团购券、优惠 / 免单单列（不是现金）；
//     结账收款算在收款时的班次，之后被反结账也不减；本班次内本人做的反结账按原收款方式列出退款：
//     现金从本班钱箱退，扣减应有现金（原单与反结账在同一班次时两者相抵），扫码、银行卡、团购在商户后台原路退回、只列提醒
//     （R1.2，店主 2026-10-29 签认）；应有现金 = 备用金 + 结账现金 + 充值现金 − 反结账退现金。
//     这个口径只用于升级（迁移 017）之后开的班次：升级时已有的班次里做的反结账仍只列提醒、不扣现金，
//     原单也不计入收款时的班次；反结账时没有开班的（规则关闭时）同样不计入原单的班次——退款没有记到任何班次；
//   · 跨钱箱退款（店主 2026-10-30 定，方案 A）：反结账退现金时可以选从哪个钱箱退——此刻当班的任一班次（默认原单收款的班次，
//     已交班时是反结账人自己的班次）；退款（含其他方式的退款提醒）记到所选班次，扣减它的应有现金，各人交班不再出现负数；
//   · 退款单（v0.7.20，离店后部分退款）：记到办理时的班次（退现金时是所选钱箱当班的班次），现金退款扣减应有现金，
//     微信、支付宝、银行卡、其他列出退款单号只作提醒；当班作废的退款单不算；
//   · 收款前必须先开班（经营规则开关，默认开）：没有开班时充值、结账、反结账整笔拒绝（SHIFT_REQUIRED）；
//   · 交班：员工实点现金，系统记下应有现金、差额与汇总快照；员工确认时看到的应有现金与此刻不一致（期间又有收款）时拒绝；
//   · 本人交本人的班；值班经理及以上可以替别人交班（例如员工忘了交班就下班）。
//   · 按钱箱交班（v0.7.28 ⑨，N11 待确认，后台可选，默认按人交班）：开班选钱箱，同一个钱箱的人「加入」同一个班次，
//     收款记到经办人此刻所在的班次（当班成员表 shift_members）；可以中途「离开钱箱」，班次照常开着；交班时点这个钱箱的钱，
//     在上面的人一起离开（在上面的人或值班经理及以上可以交）。交班表另列各人经办的结账与充值。切换交班方式后新开的班按新做法，
//     开着的班照旧到交班为止。按人交班时成员只有开班人自己，与原来一样。
//
// 班次边界（迁移 016）：充值、结账、反结账在入账事务里记下经办人的班次（lockPaymentShift），交班表按班次汇总，
// 不按单据时间：收款取时间在等锁之前，按时间窗口会把交班之后才提交的收款算进已交的班次之内、又不在快照里。
// 收款与交班的共同协议（G3 复测第 2 轮）：收款开始处理时记下经办人所在的班次（openShiftOf），入账事务在锁业务行之前
// 对班次加共享锁；交班加排他锁。先拿到班次的收款提交后才能交班、计入本班次；先交班的，之后拿到锁的收款若开始时
// 在这个班次上就整笔拒绝（SHIFT_CLOSED），不会出现「开班期间发起、交班之后完成、哪个班次都不算」的收款。
// 加锁顺序：收款先对班次加共享锁（会员记账在会员锁之后），再锁业务行；交班只锁班次一行（排他）、不锁业务行，
// 二者不会互相等待成环。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { businessDateOf, businessDayStart, ISO_DATE } from '@shared/business-date';
import { CASH_DRAWER_KEY, type DrawerBoard, type RefundShiftOptions, type ShiftMember, type ShiftRecord, type ShiftSummary } from '@shared/checkout';
import { DEFAULT_FRONTDESK_RULES } from '@shared/frontdesk';
import { shiftDate, type PaymentMethod } from '@shared/labels';
import { can } from '@shared/permissions';
import { isUniqueViolation, type Db, type Tx } from '../db';
import { guard } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import type { Deps, OpContext } from '../lib/context';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { cents, idParam, parse } from '../lib/validate';
import { notLeavePrepay } from './leave-prepay';
import { resolveReadableDate } from './ledger';
import { loadSettings } from './settings';
import { nextDocNo, setTxTimeouts } from '../lib/tx';
import { ctxOf } from '../lib/context';
import { unsettledPayOfShift } from './pay-shift-summary';
import { currentStoreId } from '../lib/store-context';
import { settingRow } from '../lib/store-settings';
import { blindCountsOf, recordBlindCount, type VoidedCount } from './shift-blind';

/**
 * 收款开始处理时经办人所在的班次（不加锁，没有开班时为 null）；入账事务里交给 lockPaymentShift 核对。
 * 按当班成员找（v0.7.28）：按人交班时就是本人未交班的班次，按钱箱交班时是本人加入的钱箱的班次
 */
export async function openShiftOf(db: Db, staffId: number): Promise<number | null> {
  const [row] = await db<{ id: number }[]>`
    SELECT s.id FROM shift_members m JOIN shifts s ON s.id = m.shift_id
    WHERE m.staff_id = ${staffId} AND m.left_at IS NULL AND s.status = 'open' AND s.store_id = ${currentStoreId()}`;
  return row?.id ?? null;
}

/**
 * 收款事务（充值、结账、反结账）在锁业务行之前调用（重复提交查回原单时不调用）：对经办人此刻未交班的班次加共享锁
 * 直到事务结束，返回这笔要记入的班次（没有开班且规则允许时为 null）。
 *   · 交班对班次加排他锁：已拿到共享锁、正在入账的收款提交后才能交班，计入本班次（员工看到的应有现金过期时 SHIFT_CHANGED）；
 *   · 收款开始处理时（seen）经办人在班上，拿到锁时这个班次已经交班：整笔拒绝（SHIFT_CLOSED），不入账——
 *     否则这笔收款既不在已交班次的快照里，也不属于之后的班次。员工开新班后重新办理，记到新班次；
 *   · 收款前必须先开班（经营规则，默认开）：此刻没有未交班的班次就整笔拒绝（SHIFT_REQUIRED），员工开班后原样重提；
 *     规则关闭时没有开班的照常收款、不记班次，期间开了班的记到新开的班次。
 */
export async function lockPaymentShift(tx: Tx, staffId: number, seen: number | null): Promise<number | null> {
  // 只锁班次一行（共享锁）：交班的排他锁在班次上；按钱箱交班时同时离开钱箱的，这笔开始时还在钱箱上，照样记进这个钱箱的班次
  const [row] = await tx<{ id: number }[]>`
    SELECT s.id FROM shift_members m JOIN shifts s ON s.id = m.shift_id
    WHERE m.staff_id = ${staffId} AND m.left_at IS NULL AND s.status = 'open' AND s.store_id = ${currentStoreId()} FOR SHARE OF s`;
  const id = row?.id ?? null;
  if (seen !== null && id !== seen) {
    const [s] = await tx<{ shiftNo: string; status: string; drawerName: string | null }[]>`SELECT shift_no, status, drawer_name FROM shifts WHERE id = ${seen}`;
    if (s!.status === 'open') {
      throw conflict('SHIFT_CLOSED', `你在这笔收款入账之前已经离开${s!.drawerName ?? ''}的班次 ${s!.shiftNo}，这笔没有入账，也不会记入任何班次；请加入钱箱后重新办理`, {
        shiftNo: s!.shiftNo,
      });
    }
    throw conflict('SHIFT_CLOSED', `班次 ${s!.shiftNo} 在这笔收款入账之前已经交班，这笔没有入账，也不会记入任何班次；请开新班后重新办理`, {
      shiftNo: s!.shiftNo,
    });
  }
  if (id === null && (await loadSettings(tx)).requireOpenShift) {
    throw conflict('SHIFT_REQUIRED', '还没有开班：充值、结账、反结账前请先开班（登记备用金），开班后再办理这一笔');
  }
  return id;
}

/**
 * 跨钱箱退款：反结账的退款记到所选的班次（所选钱箱当班的班次）。与 lockPaymentShift 同一协议——在锁业务行之前
 * 对所选班次加共享锁，交班要等这笔反结账提交后才能汇总（计入它）；所选班次此刻已交班则整笔拒绝，请重新选择。
 * 升级（迁移 017）之前开的班次按原口径不扣现金，不能选。
 */
export async function lockRefundShift(tx: Tx, shiftId: number): Promise<number> {
  const [row] = await tx<{ id: number; status: string; shiftNo: string; staffName: string; legacyRefund: boolean }[]>`
    SELECT s.id, s.status, s.shift_no, coalesce(s.drawer_name, st.display_name) AS staff_name, s.legacy_refund
    FROM shifts s JOIN staff st ON st.id = s.staff_id WHERE s.id = ${shiftId} AND s.store_id = ${currentStoreId()} FOR SHARE OF s`;
  // 别家店的班次与不存在一样（8.2.30 Codex 审查 06b2eee：批准退款申请时钱箱由批准人选，只能是这家店的）
  if (!row) throw notFound('所选钱箱的班次不存在，请刷新后重新选择');
  if (row.status !== 'open') {
    throw conflict('REFUND_SHIFT_CLOSED', `${row.staffName}的班次 ${row.shiftNo} 已经交班，不能再从这个钱箱退款；这笔反结账没有办理，请重新选择钱箱`, {
      shiftNo: row.shiftNo,
    });
  }
  if (row.legacyRefund) throw conflict('REFUND_SHIFT_LEGACY', `班次 ${row.shiftNo} 是升级前开的，退款不按钱箱记；请选别的钱箱或先交班后重新开班`);
  return row.id;
}

/**
 * 反结账退现金可以选的钱箱：此刻当班（未交班、不是升级前开的）的班次。建议的默认：原单收款的班次仍在班上时选它
 * （钱是收进那个钱箱的）；否则是反结账人自己的班次；只有一个当班的班次时选它；都没有时不预选。
 */
export async function refundShiftOptions(db: Db, checkoutId: number, actorId: number): Promise<RefundShiftOptions> {
  const [c] = await db<{ shiftId: number | null }[]>`SELECT shift_id FROM checkouts WHERE id = ${checkoutId} AND store_id = ${currentStoreId()}`;
  if (!c) throw notFound('结账单不存在');
  const shifts = (await openDrawerShifts(db, actorId)).map((r) => ({ ...r, original: r.id === c.shiftId }));
  const suggested = (shifts.find((x) => x.original) ?? shifts.find((x) => x.mine) ?? (shifts.length === 1 ? shifts[0] : undefined))?.id ?? null;
  return { shifts, suggested };
}

/**
 * 此刻当班（未交班、不是升级前开的）的班次，给退现金选钱箱用：按钱箱交班开的显示钱箱名；
 * mine 是本人此刻在这个班次上（按人交班时是自己的班次）
 */
export async function openDrawerShifts(db: Db, actorId: number): Promise<Omit<RefundShiftOptions['shifts'][number], 'original'>[]> {
  const rows = await db<{ id: number; shiftNo: string; staffName: string; drawerName: string | null; startedAt: string; mine: boolean }[]>`
    SELECT s.id, s.shift_no, st.display_name AS staff_name, s.drawer_name, s.started_at,
           EXISTS (SELECT 1 FROM shift_members m WHERE m.shift_id = s.id AND m.staff_id = ${actorId} AND m.left_at IS NULL) AS mine
    FROM shifts s JOIN staff st ON st.id = s.staff_id WHERE s.status = 'open' AND NOT s.legacy_refund AND s.store_id = ${currentStoreId()} ORDER BY s.started_at, s.id`;
  return rows.map((r) => ({ id: r.id, shiftNo: r.shiftNo, staffName: r.staffName, drawerName: r.drawerName, startedAt: new Date(r.startedAt).toISOString(), mine: r.mine }));
}

/** 审计、提示里写「记到了谁的钱箱」：按钱箱交班的是钱箱名，按人交班的是开班人；mine 是经办人此刻在这个班次上 */
export async function shiftDrawerLabel(db: Db, shiftId: number, actorId: number): Promise<{ shiftNo: string; label: string; mine: boolean }> {
  const [row] = await db<{ shiftNo: string; label: string; mine: boolean }[]>`
    SELECT s.shift_no, coalesce(s.drawer_name, st.display_name) AS label,
           EXISTS (SELECT 1 FROM shift_members m WHERE m.shift_id = s.id AND m.staff_id = ${actorId} AND m.left_at IS NULL) AS mine
    FROM shifts s JOIN staff st ON st.id = s.staff_id WHERE s.id = ${shiftId}`;
  return row!;
}

interface ShiftScope {
  id: number;
  staffId: number;
  /** 按钱箱交班开的班（v0.7.28）：钱箱名；交班表写明每笔是谁办的，另列各人经办的结账与充值 */
  drawerName: string | null;
  startedAt: string;
  openingCash: number;
  /** 升级（迁移 016）时仍未交班的班次：升级前的单据没有记班次 */
  legacyWindow: boolean;
  /** 升级（迁移 017）时已有的班次：本班次做的反结账按原口径，只列提醒、不扣现金 */
  legacyRefund: boolean;
}

/**
 * 本班次的收款汇总；to 是汇总时刻（显示用，也是时间窗口补算的终点）。
 * 各项用一条语句汇总，取自同一个快照：交班汇总期间其他员工可能正好反结账本班次的单，分多条查询会各自看到
 * 不同时刻的数据，保存的快照里结账合计、收款方式与团购券互相对不上。不用可重复读事务：交班要先等正在入账的
 * 收款提交（班次排他锁），可重复读的快照取在第一条语句开始、早于等锁，会漏掉等到的收款。
 */
async function shiftSummary(db: Db, s: ShiftScope, to: Date | string): Promise<ShiftSummary> {
  const from = s.startedAt;
  // 按钱箱交班：一个钱箱几个人收款，反结账、退款单、退储值都写明是谁办的
  const named = s.drawerName !== null;
  // 单据属于本班次：按单据记下的班次。升级时仍未交班的班次，再补上升级前没有记班次、开班之后本人经办的单据
  // （原来的时间窗口口径）；升级之后经办人有未交班的班次时单据都会记下班次，补算不会多算
  const ofShift = (shiftCol: string, staffCol: string, timeCol: string) =>
    s.legacyWindow
      ? db`(${db(shiftCol)} = ${s.id} OR (${db(shiftCol)} IS NULL AND ${db(staffCol)} = ${s.staffId} AND ${db(timeCol)} >= ${from} AND ${db(timeCol)} < ${to}))`
      : db`${db(shiftCol)} = ${s.id}`;
  // co 本班次收款的结账单（含之后被反结账的：收款算在收款时的班次；退款没有按新口径记到班次的反结账除外）；rc 本班次的充值；团购券随结账单登记
  // （同一事务、同一经办人），按结账单的班次；vd 本班次做的反结账（反结账人当时未交班的班次），rf 按原收款方式的退款：
  // 现金扣减应有现金，原单与反结账在同一班次时两者相抵；会员工作台的储值消费不是收款，只作参考，
  // 仍按开班到此刻的时间窗口统计（消费单不记班次）
  const [row] = await db<
    (Omit<ShiftSummary, 'from' | 'to' | 'recharges' | 'cash'> & {
      recharges: Omit<ShiftSummary['recharges'], 'byMethod'>;
      rechargeByMethod: ShiftSummary['recharges']['byMethod'];
      refunds: Omit<NonNullable<ShiftSummary['refunds']>, 'byMethod'>;
      refundByMethod: NonNullable<ShiftSummary['refunds']>['byMethod'];
      depositReceived: NonNullable<ShiftSummary['deposits']>['received'];
      depositRefunded: NonNullable<ShiftSummary['deposits']>['refunded'];
      refundSlipTotals: { count: number; total: number };
      refundSlipByMethod: NonNullable<ShiftSummary['refundSlips']>['byMethod'];
      refundSlipList: NonNullable<ShiftSummary['refundSlips']>['list'];
      memberRefundTotals: { count: number; total: number };
      memberRefundByMethod: NonNullable<ShiftSummary['memberRefunds']>['byMethod'];
      memberRefundList: NonNullable<ShiftSummary['memberRefunds']>['list'];
      countCardSales: { method: PaymentMethod; count: number; amount: number }[];
      countCardRefunds: { method: PaymentMethod; count: number; amount: number }[];
      cardDepositReceived: NonNullable<ShiftSummary['cardDeposits']>['received'];
      cardDepositRefunded: NonNullable<ShiftSummary['cardDeposits']>['refunded'];
      byOperator: NonNullable<ShiftSummary['byOperator']>;
      hkdTotals: { count: number; expected: number; worth: number };
      scanRefunds: NonNullable<ShiftSummary['scanRefunds']>;
    })[]
  >`
    WITH co AS (
      SELECT c.id, c.total_amount, c.operator_id FROM checkouts c LEFT JOIN shifts vs ON vs.id = c.void_shift_id
      WHERE ${ofShift('c.shift_id', 'c.operator_id', 'c.created_at')}
        AND (c.status = 'completed' OR (vs.id IS NOT NULL AND NOT vs.legacy_refund))
    ), rc AS (
      SELECT r.payment_method, r.paid_amount, r.bonus_amount, r.operator_id FROM recharges r
      WHERE ${ofShift('r.shift_id', 'r.operator_id', 'r.created_at')}
    ), pay AS (
      SELECT p.method, count(*) AS count, sum(p.amount) AS amount FROM checkout_payments p JOIN co ON co.id = p.checkout_id
      GROUP BY p.method
    ), rcm AS (
      SELECT payment_method AS method, count(*) AS count, sum(paid_amount) AS amount FROM rc GROUP BY payment_method
    ), cp AS (
      SELECT g.platform, count(*) AS count, sum(g.amount) AS amount FROM group_buy_coupons g JOIN co ON co.id = g.checkout_id
      GROUP BY g.platform
    ), vd AS (
      -- 跨钱箱退款时反结账的是别人（例如值班经理从收银员的钱箱退）：写明是谁做的反结账
      SELECT c.id, c.checkout_no, c.total_amount, c.void_reason, c.voided_at,
             CASE WHEN ${named} OR c.voided_by <> ${s.staffId} THEN vb.display_name END AS voided_by_name,
             (SELECT coalesce(sum(p.amount), 0) FROM checkout_payments p WHERE p.checkout_id = c.id AND p.method = 'cash') AS cash_refund
      FROM checkouts c LEFT JOIN staff vb ON vb.id = c.voided_by
      WHERE ${ofShift('c.void_shift_id', 'c.voided_by', 'c.voided_at')}
    ), rf AS (
      SELECT p.method, sum(p.amount) AS amount FROM checkout_payments p JOIN vd ON vd.id = p.checkout_id GROUP BY p.method
    ), wc AS (
      -- 按当班成员在班上的时段（按人交班时就是开班人从开班到此刻）；团员结账离场时刷卡的算在最后那张结账单里（CX103），不算单独扣卡
      SELECT w.total_amount FROM consumptions w
      WHERE w.checkout_id IS NULL AND ${notLeavePrepay(db, 'w')} AND w.status = 'completed' AND w.created_at >= ${from} AND w.created_at < ${to}
        AND EXISTS (SELECT 1 FROM shift_members m WHERE m.shift_id = ${s.id} AND m.staff_id = w.operator_id
                    AND w.created_at >= m.joined_at AND (m.left_at IS NULL OR w.created_at < m.left_at))
    ), dp AS (
      -- 客房押金（S7）与手牌押金（8.2.1）：收、退都记在经办人当班的班次；手牌押金从会员储值扣的、挂账的（CX100）不进钱箱，不列在这里
      SELECT kind, method, count(*) AS count, sum(amount) AS amount FROM (
        SELECT kind, method, amount FROM room_deposits WHERE shift_id = ${s.id} AND kind IN ('receive', 'refund')
        UNION ALL
        SELECT 'receive', method, amount FROM tag_deposits WHERE shift_id = ${s.id} AND method NOT IN ('wallet', 'on_account')
        UNION ALL
        SELECT 'refund', method, amount FROM tag_deposits WHERE refund_shift_id = ${s.id} AND status = 'refunded' AND method NOT IN ('wallet', 'on_account')
      ) x GROUP BY kind, method
    ), rs AS (
      -- 退款单（v0.7.20）：记到本班次的、生效的（作废只能在班次交班前，作废后不算）；别人从本班钱箱退的写明是谁
      SELECT r.id, r.refund_no, r.amount, r.reason, r.created_at, c.checkout_no,
             CASE WHEN ${named} OR r.operator_id <> ${s.staffId} THEN ob.display_name END AS operator_name
      FROM refunds r JOIN checkouts c ON c.id = r.checkout_id JOIN staff ob ON ob.id = r.operator_id
      WHERE r.shift_id = ${s.id} AND r.status = 'completed'
    ), rsp AS (
      SELECT p.refund_id, p.method, p.amount, p.ref FROM refund_payments p JOIN rs ON rs.id = p.refund_id
    ), mr AS (
      -- 储值退回（v0.7.26）：记到本班次的退储值单（不能作废）；别人从本班钱箱退的写明是谁
      SELECT r.id, r.refund_no, r.principal, r.reason, r.created_at, m.name AS member_name,
             CASE WHEN ${named} OR r.operator_id <> ${s.staffId} THEN ob.display_name END AS operator_name
      FROM member_refunds r JOIN members m ON m.id = r.member_id JOIN staff ob ON ob.id = r.operator_id
      WHERE r.shift_id = ${s.id}
    ), mrl AS (
      SELECT l.refund_id, l.method, l.amount, l.ref FROM member_refund_lines l JOIN mr ON mr.id = l.refund_id
    ), ccs AS (
      -- 次卡（v0.7.28）：本班次卖的卡（售价按收款方式）
      SELECT payment_method AS method, count(*)::int AS count, sum(price)::bigint AS amount FROM count_cards
      WHERE shift_id = ${s.id} AND source = 'sale' GROUP BY payment_method
    ), ccr AS (
      -- 次卡（v0.7.28）：本班次退的卡（不能作废）
      SELECT method, count(*)::int AS count, sum(amount)::bigint AS amount FROM count_card_refunds WHERE shift_id = ${s.id} GROUP BY method
    ), cdp AS (
      -- 会员卡押金（8.1.15）：收、退都记在经办人当班的班次；押金是负债，不算营业额、不进储值
      SELECT kind, method, count(*)::int AS count, sum(amount)::int AS amount FROM member_card_deposits
      WHERE shift_id = ${s.id} GROUP BY kind, method
    ), ops AS (
      -- 按钱箱交班：各人经办的结账与充值
      SELECT x.operator_id, sum(x.cn)::int AS checkout_count, sum(x.ct)::bigint AS checkout_total, sum(x.rn)::int AS recharge_count, sum(x.rp)::bigint AS recharge_paid
      FROM (SELECT operator_id, 1 AS cn, total_amount AS ct, 0 AS rn, 0 AS rp FROM co
            UNION ALL SELECT operator_id, 0, 0, 1, paid_amount FROM rc) x
      GROUP BY x.operator_id
    )
    SELECT
      (SELECT json_build_object('count', count(*), 'total', coalesce(sum(total_amount), 0)) FROM co) AS checkouts,
      (SELECT coalesce(json_agg(json_build_object('method', method, 'count', count, 'amount', amount) ORDER BY method), '[]'::json) FROM pay)
        AS checkout_by_method,
      (SELECT json_build_object('count', count(*), 'paid', coalesce(sum(paid_amount), 0), 'bonus', coalesce(sum(bonus_amount), 0)) FROM rc)
        AS recharges,
      (SELECT coalesce(json_agg(json_build_object('method', method, 'count', count, 'amount', amount) ORDER BY method), '[]'::json) FROM rcm)
        AS recharge_by_method,
      (SELECT json_build_object('count', count(*), 'total', coalesce(sum(total_amount), 0)) FROM wc) AS wallet_consumes,
      (SELECT coalesce(json_agg(json_build_object('platform', platform, 'count', count, 'amount', amount) ORDER BY platform), '[]'::json) FROM cp)
        AS coupons,
      (SELECT coalesce(json_agg(json_build_object('checkoutNo', checkout_no, 'amount', total_amount, 'reason', void_reason, 'voidedAt', voided_at,
                                                  'cashRefund', cash_refund, 'voidedByName', voided_by_name)
                                ORDER BY voided_at), '[]'::json) FROM vd) AS voids,
      (SELECT json_build_object('count', count(*), 'total', coalesce(sum(total_amount), 0)) FROM vd) AS refunds,
      (SELECT coalesce(json_agg(json_build_object('method', method, 'amount', amount) ORDER BY method), '[]'::json) FROM rf) AS refund_by_method,
      (SELECT coalesce(json_agg(json_build_object('method', method, 'count', count, 'amount', amount) ORDER BY method), '[]'::json)
       FROM dp WHERE kind = 'receive') AS deposit_received,
      (SELECT coalesce(json_agg(json_build_object('method', method, 'count', count, 'amount', amount) ORDER BY method), '[]'::json)
       FROM dp WHERE kind = 'refund') AS deposit_refunded,
      (SELECT json_build_object('count', count(*), 'total', coalesce(sum(amount), 0)) FROM rs) AS refund_slip_totals,
      (SELECT coalesce(json_agg(json_build_object('method', method, 'count', count, 'amount', amount) ORDER BY method), '[]'::json)
       FROM (SELECT method, count(*) AS count, sum(amount) AS amount FROM rsp GROUP BY method) x) AS refund_slip_by_method,
      (SELECT coalesce(json_agg(json_build_object(
                'refundNo', rs.refund_no, 'checkoutNo', rs.checkout_no, 'amount', rs.amount, 'reason', rs.reason, 'createdAt', rs.created_at,
                'operatorName', rs.operator_name,
                'cash', coalesce((SELECT sum(rsp.amount) FROM rsp WHERE rsp.refund_id = rs.id AND rsp.method = 'cash'), 0),
                'refs', coalesce((SELECT json_agg(json_build_object('method', rsp.method, 'amount', rsp.amount, 'ref', rsp.ref) ORDER BY rsp.method)
                                  FROM rsp WHERE rsp.refund_id = rs.id), '[]'::json))
              ORDER BY rs.created_at, rs.id), '[]'::json) FROM rs) AS refund_slip_list,
      (SELECT json_build_object('count', count(*), 'total', coalesce(sum(principal), 0)) FROM mr) AS member_refund_totals,
      (SELECT coalesce(json_agg(json_build_object('method', method, 'count', count, 'amount', amount) ORDER BY method), '[]'::json)
       FROM (SELECT method, count(DISTINCT refund_id) AS count, sum(amount) AS amount FROM mrl GROUP BY method) x) AS member_refund_by_method,
      (SELECT coalesce(json_agg(json_build_object(
                'refundNo', mr.refund_no, 'memberName', mr.member_name, 'amount', mr.principal, 'reason', mr.reason, 'createdAt', mr.created_at,
                'operatorName', mr.operator_name,
                'cash', coalesce((SELECT sum(mrl.amount) FROM mrl WHERE mrl.refund_id = mr.id AND mrl.method = 'cash'), 0),
                'refs', coalesce((SELECT json_agg(json_build_object('method', mrl.method, 'amount', mrl.amount, 'ref', mrl.ref) ORDER BY mrl.method)
                                  FROM mrl WHERE mrl.refund_id = mr.id), '[]'::json))
              ORDER BY mr.created_at, mr.id), '[]'::json) FROM mr) AS member_refund_list,
      (SELECT coalesce(json_agg(json_build_object('method', method, 'count', count, 'amount', amount) ORDER BY method), '[]'::json) FROM ccs) AS count_card_sales,
      (SELECT coalesce(json_agg(json_build_object('method', method, 'count', count, 'amount', amount) ORDER BY method), '[]'::json) FROM ccr) AS count_card_refunds,
      (SELECT coalesce(json_agg(json_build_object('method', method, 'count', count, 'amount', amount) ORDER BY method), '[]'::json)
       FROM cdp WHERE kind = 'receive') AS card_deposit_received,
      (SELECT coalesce(json_agg(json_build_object('method', method, 'count', count, 'amount', amount) ORDER BY method), '[]'::json)
       FROM cdp WHERE kind = 'refund') AS card_deposit_refunded,
      (SELECT coalesce(json_agg(json_build_object('staffId', ops.operator_id, 'staffName', st.display_name,
                                                  'checkouts', json_build_object('count', ops.checkout_count, 'total', ops.checkout_total),
                                                  'recharges', json_build_object('count', ops.recharge_count, 'paid', ops.recharge_paid))
                                ORDER BY st.display_name, ops.operator_id), '[]'::json)
       FROM ops JOIN staff st ON st.id = ops.operator_id) AS by_operator,
      -- 港元现金（8.2.30）：本班次收的港元（进钱箱）与折成的人民币（收款 + 找零，不在钱箱里）——结账收的，加上团员结账离场时收的（CX100，
      -- 记在预付上；最后一起结账的抵扣行不带港元，不会再数一次；预付后来退没退，钱箱里的港元都在）
      (SELECT json_build_object('count', count(*), 'expected', coalesce(sum(p.fx_tendered), 0), 'worth', coalesce(sum(p.fx_worth), 0))
       FROM (SELECT x.fx_tendered, x.fx_worth FROM checkout_payments x JOIN co ON co.id = x.checkout_id WHERE x.fx_currency = 'HKD'
             UNION ALL
             SELECT d.fx_tendered, d.fx_worth FROM tag_deposits d WHERE d.shift_id = ${s.id} AND d.fx_currency = 'HKD') p) AS hkd_totals,
      -- 收银台改版 CX56：扫码原路退回失败、线下用现金退的，记在所选钱箱的班次
      (SELECT json_build_object('count', count(*), 'total', coalesce(sum(r.amount_cents), 0),
                                'list', coalesce(json_agg(json_build_object('outRefundNo', r.out_refund_no, 'amount', r.amount_cents, 'note', r.offline_note,
                                                                            'createdAt', r.updated_at, 'operatorName', ob.display_name) ORDER BY r.updated_at, r.id), '[]'::json))
       FROM pay_refunds r JOIN staff ob ON ob.id = r.staff_id
       WHERE r.offline_shift_id = ${s.id} AND r.status = 'offline' AND r.offline_method = 'cash') AS scan_refunds`;
  const { checkouts, checkoutByMethod, recharges, rechargeByMethod, walletConsumes, coupons, refunds, refundByMethod, depositReceived, depositRefunded } = row!;
  const { refundSlipTotals, refundSlipByMethod, refundSlipList, memberRefundTotals, memberRefundByMethod, memberRefundList, countCardSales, countCardRefunds } = row!;
  const cashCheckout = checkoutByMethod.find((m) => m.method === 'cash')?.amount ?? 0;
  const cashRecharge = rechargeByMethod.find((m) => m.method === 'cash')?.amount ?? 0;
  // 升级时已有的班次：反结账按原口径只列提醒（与 v0.3 的交班表相同），不列退款、不扣现金
  const cashRefund = s.legacyRefund ? 0 : (refundByMethod.find((m) => m.method === 'cash')?.amount ?? 0);
  // 客房押金、手牌押金（8.2.1）的现金：收的计入、退的扣减（押金是负债，交班时钱箱里有这笔钱）；本班次没有押金往来时不列这一项
  const hasDeposits = depositReceived.length > 0 || depositRefunded.length > 0;
  const hasCashDeposit = [...depositReceived, ...depositRefunded].some((m) => m.method === 'cash');
  const cashDeposit = (depositReceived.find((m) => m.method === 'cash')?.amount ?? 0) - (depositRefunded.find((m) => m.method === 'cash')?.amount ?? 0);
  // 退款单（v0.7.20）：现金从本班钱箱退，扣减应有现金；本班次没有退款单时不列这一项
  const hasSlips = refundSlipTotals.count > 0;
  const cashSlip = refundSlipByMethod.find((m) => m.method === 'cash')?.amount ?? 0;
  // 储值退回（v0.7.26）：现金从本班钱箱退，扣减应有现金；本班次没有退储值时不列这一项
  const hasMemberRefunds = memberRefundTotals.count > 0;
  const cashMemberRefund = Number(memberRefundByMethod.find((m) => m.method === 'cash')?.amount ?? 0);
  // 收银台改版 CX56：扫码线下已退的现金从本班钱箱拿，扣减应有现金；本班次没有时不列这一项
  const scanRefunds = row!.scanRefunds;
  const hasScanRefunds = Number(scanRefunds.count) > 0;
  const cashScanRefund = Number(scanRefunds.total);
  // 次卡（v0.7.28）：卖卡收的现金计入、退卡退的现金扣减；本班次没有次卡往来时不列这一项
  const hasCountCards = countCardSales.length > 0 || countCardRefunds.length > 0;
  const cashCountCard = Number(countCardSales.find((m) => m.method === 'cash')?.amount ?? 0) - Number(countCardRefunds.find((m) => m.method === 'cash')?.amount ?? 0);
  // 会员卡押金（8.1.15）的现金：收的计入、退的扣减（押金是负债，交班时钱箱里有这笔钱）；本班次没有会员卡押金往来时不列这一项
  const { cardDepositReceived, cardDepositRefunded } = row!;
  const hasCardDeposits = cardDepositReceived.length > 0 || cardDepositRefunded.length > 0;
  const hasCashCardDeposit = [...cardDepositReceived, ...cardDepositRefunded].some((m) => m.method === 'cash');
  const cashCardDeposit = (cardDepositReceived.find((m) => m.method === 'cash')?.amount ?? 0) - (cardDepositRefunded.find((m) => m.method === 'cash')?.amount ?? 0);
  // 港元现金（8.2.30）：结账现金、押金现金（CX100 团员离场收的）里含港元折成的人民币，钱箱里实际是港元，扣掉后另按港元对实点
  const hkd = { count: Number(row!.hkdTotals.count), expected: Number(row!.hkdTotals.expected), worth: Number(row!.hkdTotals.worth) };
  const hasHkd = hkd.count > 0;
  const cardRows = (rows: { method: PaymentMethod; count: number; amount: number }[]) => rows.map((m) => ({ ...m, amount: Number(m.amount) }));
  const cardSum = (rows: { count: number; amount: number }[]) => ({ count: rows.reduce((t, m) => t + m.count, 0), total: rows.reduce((t, m) => t + Number(m.amount), 0) });
  return {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    checkouts,
    checkoutByMethod,
    recharges: { ...recharges, byMethod: rechargeByMethod },
    walletConsumes,
    coupons,
    // JSON 里的时间是 PostgreSQL 的格式，与单独查询时一样换成 ISO 字符串
    voids: row!.voids.map(({ cashRefund: refund, voidedByName, ...v }) => ({
      ...v,
      voidedAt: new Date(v.voidedAt).toISOString(),
      ...(s.legacyRefund ? {} : { cashRefund: refund }),
      ...(voidedByName ? { voidedByName } : {}),
    })),
    ...(s.legacyRefund ? {} : { refunds: { ...refunds, byMethod: refundByMethod } }),
    ...(hasDeposits ? { deposits: { received: depositReceived, refunded: depositRefunded } } : {}),
    ...(hasSlips
      ? {
          refundSlips: {
            ...refundSlipTotals,
            byMethod: refundSlipByMethod,
            list: refundSlipList.map(({ operatorName, ...r }) => ({
              ...r,
              createdAt: new Date(r.createdAt).toISOString(),
              ...(operatorName ? { operatorName } : {}),
            })),
          },
        }
      : {}),
    ...(hasMemberRefunds
      ? {
          memberRefunds: {
            count: memberRefundTotals.count,
            total: Number(memberRefundTotals.total),
            byMethod: memberRefundByMethod.map((m) => ({ ...m, amount: Number(m.amount) })),
            list: memberRefundList.map(({ operatorName, ...r }) => ({
              ...r,
              amount: Number(r.amount),
              cash: Number(r.cash),
              createdAt: new Date(r.createdAt).toISOString(),
              ...(operatorName ? { operatorName } : {}),
            })),
          },
        }
      : {}),
    ...(hasCountCards
      ? {
          countCards: {
            sales: { ...cardSum(countCardSales), byMethod: cardRows(countCardSales) },
            refunds: { ...cardSum(countCardRefunds), byMethod: cardRows(countCardRefunds) },
          },
        }
      : {}),
    ...(hasCardDeposits ? { cardDeposits: { received: cardDepositReceived, refunded: cardDepositRefunded } } : {}),
    ...(named
      ? {
          byOperator: row!.byOperator.map((o) => ({
            ...o,
            checkouts: { count: o.checkouts.count, total: Number(o.checkouts.total) },
            recharges: { count: o.recharges.count, paid: Number(o.recharges.paid) },
          })),
        }
      : {}),
    ...(hasHkd ? { hkd } : {}),
    ...(hasScanRefunds
      ? {
          scanRefunds: {
            count: Number(scanRefunds.count),
            total: cashScanRefund,
            list: scanRefunds.list.map((x) => ({ ...x, amount: Number(x.amount) })),
          },
        }
      : {}),
    cash: {
      opening: s.openingCash,
      checkout: cashCheckout,
      recharge: cashRecharge,
      ...(s.legacyRefund ? {} : { refund: cashRefund }),
      ...(hasCashDeposit ? { deposit: cashDeposit } : {}),
      ...(hasSlips ? { refundSlip: cashSlip } : {}),
      ...(hasMemberRefunds ? { memberRefund: cashMemberRefund } : {}),
      ...(hasCountCards ? { countCard: cashCountCard } : {}),
      ...(hasCashCardDeposit ? { cardDeposit: cashCardDeposit } : {}),
      ...(hasHkd ? { hkd: hkd.worth } : {}),
      ...(hasScanRefunds ? { scanRefund: cashScanRefund } : {}),
      expected: s.openingCash + cashCheckout + cashRecharge - cashRefund + cashDeposit - cashSlip - cashMemberRefund + cashCountCard + cashCardDeposit - hkd.worth - cashScanRefund,
    },
  };
}

interface ShiftRow extends Omit<ShiftRecord, 'summary' | 'members' | 'blindCount' | 'blindVoided' | 'blind'> {
  blindCountedCash: number | null;
  blindCountedHkd: number | null;
  blindCountedAt: Date | null;
  summary: ShiftSummary | null;
  legacyWindow: boolean;
  legacyRefund: boolean;
}

/** 班次上的人（加入、离开的时间） */
async function shiftMembers(db: Db, shiftId: number): Promise<ShiftMember[]> {
  const rows = await db<{ staffId: number; staffName: string; joinedAt: Date; leftAt: Date | null }[]>`
    SELECT m.staff_id, st.display_name AS staff_name, m.joined_at, m.left_at
    FROM shift_members m JOIN staff st ON st.id = m.staff_id WHERE m.shift_id = ${shiftId} ORDER BY m.joined_at, m.id`;
  return rows.map((r) => ({
    staffId: r.staffId,
    staffName: r.staffName,
    joinedAt: new Date(r.joinedAt).toISOString(),
    leftAt: r.leftAt ? new Date(r.leftAt).toISOString() : null,
  }));
}

/** 已交班的返回交班时的快照；当班中的按此刻汇总 */
export async function getShift(db: Db, id: number, now = new Date()): Promise<ShiftRecord> {
  const [row] = await db<ShiftRow[]>`
    SELECT s.id, s.shift_no, s.staff_id, st.display_name AS staff_name, s.status, s.business_date, s.started_at, s.opening_cash,
           s.ended_at, s.expected_cash, s.counted_cash, s.expected_hkd, s.counted_hkd, s.note, h.display_name AS handed_to_name, c.display_name AS closed_by_name, s.summary,
           -- 按钱箱时，交班触发器把当时还在的成员一起记为离开（059）。不能用姓名、开班人或曾经加入来判定代交。
           s.status = 'closed' AND CASE WHEN s.drawer_name IS NULL THEN s.closed_by <> s.staff_id ELSE NOT EXISTS (
             SELECT 1 FROM shift_members m WHERE m.shift_id = s.id AND m.staff_id = s.closed_by
               AND m.left_at = greatest(s.ended_at, m.joined_at) AND m.left_by = s.closed_by
           ) END AS closed_on_behalf,
           s.legacy_window, s.legacy_refund, s.drawer_name,
           b.counted_cash AS blind_counted_cash, b.counted_hkd AS blind_counted_hkd, b.counted_at AS blind_counted_at
    FROM shifts s JOIN staff st ON st.id = s.staff_id LEFT JOIN staff h ON h.id = s.handed_to LEFT JOIN staff c ON c.id = s.closed_by
    LEFT JOIN shift_blind_counts b ON b.shift_id = s.id
    WHERE s.id = ${id}`;
  if (!row) throw notFound('班次不存在');
  const { legacyWindow: _legacy, legacyRefund: _legacyRefund, blindCountedCash, blindCountedHkd, blindCountedAt, ...shift } = row;
  const first = blindCountedAt
    ? { countedCash: Number(blindCountedCash), countedHkd: blindCountedHkd === null ? null : Number(blindCountedHkd), countedAt: new Date(blindCountedAt).toISOString() }
    : null;
  const summary = row.summary ?? (await shiftSummary(db, row, now));
  const counts = await blindCountsOf(db, row, first, summary);
  return { ...shift, blindCount: counts.current, ...(counts.voided.length ? { blindVoided: counts.voided } : {}), summary, members: await shiftMembers(db, id) };
}

/**
 * 交班盲点（8.2.30 CM-9；Codex 审查 06b2eee）：门店开了盲点、班次还开着、还没提交实点时，接口不给当班的人看应有现金——
 * 交班页、「今天的班次」、打印预览都取这几个接口。汇总里能推出应有现金的金额都去掉（按方式的收款、各项现金），只留笔数，
 * cash 只剩备用金，金额记 0，并标 blind（页面看到 blind 不显示金额）；收过港元的留 hkd.count（页面要知道填不填实点港元）。
 * 能看历史营业日的岗位（默认值班经理及以上，看别人班次的同一项权限）照旧看得到。
 */
export async function blindView(db: Db, actor: OpContext['actor'], s: ShiftRecord): Promise<ShiftRecord> {
  if (!(await blindHidden(db, actor, s))) return s;
  const m = s.summary;
  return {
    ...s,
    blind: true,
    expectedCash: null,
    expectedHkd: null,
    // 作废的那几次只留报了多少：当时应有多少加上后来收的，就推得出现在应有多少
    ...(s.blindVoided ? { blindVoided: s.blindVoided.map(({ expectedCash: _expected, ...v }) => v) } : {}),
    summary: {
      from: m.from,
      to: m.to,
      checkouts: { count: m.checkouts.count, total: 0 },
      checkoutByMethod: [],
      recharges: { count: m.recharges.count, paid: 0, bonus: 0, byMethod: [] },
      walletConsumes: { count: m.walletConsumes.count, total: 0 },
      coupons: [],
      voids: [],
      ...(m.hkd ? { hkd: { count: m.hkd.count, expected: 0, worth: 0 } } : {}),
      cash: { opening: s.openingCash, checkout: 0, recharge: 0, expected: 0 },
    },
  };
}

/** 门店开没开交班盲点（前台规则 frontdesk_rules.shiftBlind，CX72 起默认开）；直接读设置，不引用前台模块（前台模块引用这里的班次锁） */
async function shiftBlindOn(db: Db): Promise<boolean> {
  const row = await settingRow<{ shiftBlind?: boolean }>(db, 'frontdesk_rules');
  return row?.value?.shiftBlind ?? DEFAULT_FRONTDESK_RULES.shiftBlind;
}

/**
 * 交班盲点（Codex 审查 dcf1966，安全）：调用的人在一个开着、还没提交实点的班次上待过（按人交班是自己的，按钱箱交班是在上面待过的——
 * 离开了也算，Codex 审查 1d6d77e：不然离开钱箱看完日结再加入回来提交实点），
 * 门店开了盲点，又没有「查看历史营业日」（看别人班次的同一项）——当日按收款方式的合计（日结、看板的收款方式）也不给，
 * 不然从门店当日的现金合计就推得出应有现金。提交实点以后照常；提交以后又有现金进出、实点作废了的（2026-12-31），与没提交一样
 */
export async function blindRestricted(db: Db, actor: OpContext['actor']): Promise<boolean> {
  if (can(actor, 'ledger.readHistory')) return false;
  if (!(await shiftBlindOn(db))) return false;
  const open = await db<{ id: number; counted: boolean }[]>`
    SELECT s.id, EXISTS (SELECT 1 FROM shift_blind_counts b WHERE b.shift_id = s.id) AS counted FROM shifts s
    WHERE s.status = 'open' AND s.store_id = ${currentStoreId()}
      AND EXISTS (SELECT 1 FROM shift_members m WHERE m.shift_id = s.id AND m.staff_id = ${actor.id})`;
  if (open.some((s) => !s.counted)) return true;
  for (const s of open) if (!(await getShift(db, s.id)).blindCount) return true;
  return false;
}

export const shiftBlindError = () => conflict('SHIFT_BLIND', '店里开了交班盲点：先在交班页提交实点，再看当日的收款合计');

async function blindHidden(db: Db, actor: OpContext['actor'], s: ShiftRecord): Promise<boolean> {
  if (s.status !== 'open' || s.blindCount || can(actor, 'ledger.readHistory')) return false;
  return shiftBlindOn(db);
}

/**
 * 交班实点 / 应有现金的技术防溢出上限（分，100 亿元 = 1e12 分，为单笔押金技术上限的 10 倍且远低于 JS Number.MAX_SAFE_INTEGER）。
 * 取消手牌押金 10 万硬上限后，避免单笔或多笔大额现金押金（及跨钱箱退款）导致无法提交盲点或交班（PR #1081 Codex P1）。
 */
const SHIFT_CASH_SAFE_MAX_CENTS = 1_000_000_000_000;
const shiftCountedCash = z.number('实点现金必须是数字').int('实点现金必须精确到分').nonnegative('实点现金不能为负数').max(SHIFT_CASH_SAFE_MAX_CENTS, '实点现金过大');

const BlindCountInput = z.object({
  countedCash: shiftCountedCash,
  countedHkd: z.number('实点港元要精确到港仙').int('实点港元要精确到港仙').min(0, '实点港元不能为负').max(1_000_000_000, '实点港元过大').optional(),
  /** 重新点的：顶替哪一次作废的实点（ShiftRecord.blindVoided 最后一个的 id） */
  recountOf: z.number('作废的实点编号不对').int().positive().optional(),
});

/** 报过实点以后又有现金进出：交班、旧页面重提都要重新点。不带金额——应有现金这时又遮住了 */
const RECOUNT_FIRST = '上次报的实点作废了：报过以后这个班又收了或退了现金。请把钱箱重新点一遍，再提交实点';

/**
 * 交班盲点：提交实点，之后接口才给看应有现金；交班时实点要与这里一致。提交以后不能改；这个班又有了现金进出的那次作废，
 * 重新点一遍再报（2026-12-31，存法见 shift-blind.ts）——要写明顶替的是哪一次作废的，断网后原样重提的旧实点不会当成重新点。
 * 锁顺序：班次一行（共享锁，与交班的排他锁串行；与收款的共享锁不互斥）→ 插入实点（重新报的只写审计，不另加锁）。
 * 正在入账、还没提交的现金收款这里看不到，它提交以后这次就作废：点钱的时候它多半不在钱箱里。同样的实点重提照旧返回班次
 */
export async function submitBlindCount(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<ShiftRecord> {
  const input = parse(BlindCountInput, raw);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [s] = await tx<ClosingShift[]>`
      SELECT ${closingShiftColumns(tx, ctx.actor.id)} FROM shifts WHERE id = ${id} AND store_id = ${currentStoreId()} FOR SHARE`;
    if (!s) throw notFound('班次不存在');
    if (s.status !== 'open') throw conflict('SHIFT_CLOSED', `班次 ${s.shiftNo} 已交班`);
    assertCanClose(s, ctx.actor);
    const at = ctx.at ?? new Date();
    const summary = await shiftSummary(tx, s, at);
    if (summary.hkd && input.countedHkd === undefined) throw badRequest('这个班次收过港元，请填实点港元');
    const countedHkd = summary.hkd ? input.countedHkd! : null;
    const [inserted] = await tx`
      INSERT INTO shift_blind_counts (shift_id, counted_cash, counted_hkd, counted_by, counted_at)
      VALUES (${s.id}, ${input.countedCash}, ${countedHkd}, ${ctx.actor.id}, ${at})
      ON CONFLICT (shift_id) DO NOTHING RETURNING shift_id`;
    let voided: VoidedCount | null = null;
    if (!inserted) {
      // 两端可同时持有班次共享锁。等唯一键冲突落定后，另起一条查询核对先提交的两种实点。
      const counts = await blindCountsOf(tx, s, await firstBlindCount(tx, s.id), summary);
      if (counts.current) {
        if (counts.current.countedCash === input.countedCash && counts.current.countedHkd === countedHkd) return;
        throw conflict('BLIND_COUNTED', '实点已经提交过了，提交以后不能再改');
      }
      voided = counts.voided.at(-1)!;
      if (input.recountOf !== voided.id) throw conflict('BLIND_COUNT_VOID', RECOUNT_FIRST);
    }
    const settings = await loadSettings(tx);
    await recordBlindCount(tx, s, { countedCash: input.countedCash, countedHkd, at }, summary, voided, {
      staffId: ctx.actor.id,
      ip: ctx.ip,
      businessDate: businessDateOf(at, deps.config.timezone, settings.businessDayStartHour),
    });
  });
  return getShift(deps.sql, id);
}

/** 报实点、交班时锁的班次：汇总要的几项，加上班次号、状态、本人在不在上面、盲点实点作不作数要看的几项 */
type ClosingShift = ShiftScope & { shiftNo: string; status: string; businessDate: string; endedAt: Date | null; countedCash: number | null; onShift: boolean };
const closingShiftColumns = (tx: Tx, actorId: number) => tx`
  id, shift_no, staff_id, status, business_date, ended_at, counted_cash, started_at, opening_cash, legacy_window, legacy_refund, drawer_name,
  EXISTS (SELECT 1 FROM shift_members m WHERE m.shift_id = shifts.id AND m.staff_id = ${actorId} AND m.left_at IS NULL) AS on_shift`;

/** 第一次报的实点（shift_blind_counts，一个班次一行）；没报过为 null */
async function firstBlindCount(db: Db, shiftId: number) {
  const [row] = await db<{ countedCash: number; countedHkd: number | null; countedAt: Date }[]>`
    SELECT counted_cash, counted_hkd, counted_at FROM shift_blind_counts WHERE shift_id = ${shiftId}`;
  return row ? { countedCash: Number(row.countedCash), countedHkd: row.countedHkd === null ? null : Number(row.countedHkd), countedAt: new Date(row.countedAt).toISOString() } : null;
}

/** 按人交班：本人交本人的班；按钱箱交班：此刻在这个钱箱上的人都可以交；值班经理及以上可以替别人交 */
function assertCanClose(s: { drawerName: string | null; staffId: number; onShift: boolean }, actor: OpContext['actor']) {
  if (s.drawerName === null ? s.staffId !== actor.id : !s.onShift) {
    if (!can(actor, 'frontdesk.correct')) {
      throw forbidden(s.drawerName === null ? '只能交自己的班；替别人交班需要值班经理及以上' : `你不在${s.drawerName}的班次上；替别人交班需要值班经理及以上`);
    }
  }
}

/** 本人此刻所在的班次（按人交班是自己未交班的班次，按钱箱交班是加入的钱箱的班次） */
export async function currentShift(db: Db, staffId: number): Promise<ShiftRecord | null> {
  const id = await openShiftOf(db, staffId);
  return id ? getShift(db, id) : null;
}

/**
 * 某个营业日的班次：那天开的，加上之前开的、还没交的。closedIn（那个营业日的起止）带了的再加上那天交的（2026-12-31）：
 * 夜班昨晚开、今早交，只按开班那天列的话一交完就从「今天的班次」里消失，当班的人打不了交班表。对账只数那天开的，不带
 */
export async function listShifts(db: Db, date: string, closedIn?: { from: Date; to: Date }): Promise<ShiftRecord[]> {
  const closedThatDay = closedIn ? db`OR (ended_at >= ${closedIn.from} AND ended_at < ${closedIn.to})` : db``;
  const rows = await db<{ id: number }[]>`
    SELECT id FROM shifts WHERE (business_date = ${date} OR (status = 'open' AND business_date < ${date}) ${closedThatDay})
      AND store_id = ${currentStoreId()} ORDER BY started_at DESC`;
  return Promise.all(rows.map((r) => getShift(db, r.id)));
}

/** 能看这个班次：自己开的或在上面待过的（按钱箱交班），或能看历史营业日的岗位（默认值班经理及以上） */
const canSeeShift = (actor: OpContext['actor'], s: ShiftRecord) => s.staffId === actor.id || s.members.some((m) => m.staffId === actor.id) || can(actor, 'ledger.readHistory');

/** 按钱箱交班时开班页选钱箱：每个钱箱此刻有没有开着的班次、谁在上面；本人此刻所在的班次 */
export async function drawerBoard(db: Db, actorId: number): Promise<DrawerBoard> {
  const settings = await loadSettings(db);
  const open = await db<{ id: number; shiftNo: string; drawer: string; drawerName: string; startedAt: Date; openingCash: number }[]>`
    SELECT id, shift_no, drawer, drawer_name, started_at, opening_cash FROM shifts WHERE status = 'open' AND drawer IS NOT NULL AND store_id = ${currentStoreId()} ORDER BY started_at, id`;
  const members = open.length
    ? await db<{ shiftId: number; staffId: number; staffName: string; joinedAt: Date }[]>`
        SELECT m.shift_id, m.staff_id, st.display_name AS staff_name, m.joined_at FROM shift_members m JOIN staff st ON st.id = m.staff_id
        WHERE m.shift_id IN ${db(open.map((o) => o.id))} AND m.left_at IS NULL ORDER BY m.joined_at, m.id`
    : [];
  const shiftOf = (o: (typeof open)[number]) => ({
    id: o.id,
    shiftNo: o.shiftNo,
    startedAt: new Date(o.startedAt).toISOString(),
    openingCash: Number(o.openingCash),
    members: members.filter((m) => m.shiftId === o.id).map((m) => ({ staffId: m.staffId, staffName: m.staffName, joinedAt: new Date(m.joinedAt).toISOString(), leftAt: null })),
  });
  const listed = new Set(settings.cashDrawers.map((d) => d.key));
  const drawers: DrawerBoard['drawers'] = [
    ...settings.cashDrawers
      .map((d) => ({ d, o: open.find((x) => x.drawer === d.key) }))
      .filter(({ d, o }) => d.active || o)
      .map(({ d, o }) => ({ key: d.key, name: d.label, active: d.active, shift: o ? shiftOf(o) : null })),
    // 清单里没有了的钱箱（不会发生：钱箱只能停用不能删），开着的班照样列出来
    ...open.filter((o) => !listed.has(o.drawer)).map((o) => ({ key: o.drawer, name: o.drawerName, active: false, shift: shiftOf(o) })),
  ];
  return { mode: settings.shiftMode, drawers, mine: await openShiftOf(db, actorId) };
}

const StartInput = z.object({
  openingCash: cents('备用金'),
  /** 按钱箱交班时在哪个钱箱开班（按人交班时不填） */
  drawer: z.string().regex(CASH_DRAWER_KEY, '钱箱不正确，请刷新后重新选择').nullable().optional(),
});
const CloseInput = z.object({
  countedCash: shiftCountedCash,
  /**
   * 员工交班时看到的应有现金；与此刻计算的不一致说明期间又有收款，需要刷新后重新核对。
   * 可以是负数：反结账退的现金算在执行人的班次（R1.2），备用金为 0 的值班经理反结账别人的现金单后应有现金为负，
   * 同一钱箱的人合并核对时与原收款班次相抵
   */
  expectedCash: z.number('应有现金必须是数字').int('应有现金必须精确到分').min(-SHIFT_CASH_SAFE_MAX_CENTS, '应有现金过大').max(SHIFT_CASH_SAFE_MAX_CENTS, '应有现金过大'),
  note: z.string().trim().max(200, '备注最多 200 字').default(''),
  handedTo: z.number().int().positive().nullable().default(null),
  /** 港元（8.2.30）：本班次收过港元时要填实点港元（港仙），并带上看到的应有港元；没收过不带 */
  countedHkd: z.number('实点港元要精确到港仙').int('实点港元要精确到港仙').min(0, '实点港元不能为负').max(1_000_000_000, '实点港元过大').optional(),
  expectedHkd: z.number().int().min(0).max(1_000_000_000).optional(),
});

/** 本人此刻所在的班次：已经在一个班次上的不能再开班或加入别的钱箱 */
async function assertNotOnShift(tx: Tx, staffId: number) {
  // 一位员工同时只在一个班次上（全公司）：在别家店的班次上时提示是哪家店（8.0.22）
  const [mine] = await tx<{ shiftNo: string; drawerName: string | null; storeName: string | null }[]>`
    SELECT s.shift_no, s.drawer_name, CASE WHEN s.store_id <> ${currentStoreId()} THEN st.name END AS store_name
    FROM shift_members m JOIN shifts s ON s.id = m.shift_id JOIN stores st ON st.id = s.store_id
    WHERE m.staff_id = ${staffId} AND m.left_at IS NULL`;
  if (mine) {
    const where = mine.storeName ? `${mine.storeName}` : '';
    throw conflict(
      'SHIFT_OPEN',
      mine.drawerName ? `你还在${where}${mine.drawerName}的班次 ${mine.shiftNo} 上，请先离开钱箱或交班` : `你还有${where ? `${where}的` : ''}未交班的班次 ${mine.shiftNo}，请先交班`,
      { shiftNo: mine.shiftNo },
    );
  }
}

/** 同一位员工同时开两次、同一个钱箱同时开两次：唯一索引兜底，换成和先查时一样的提示 */
function shiftConflict(e: unknown): never {
  if (isUniqueViolation(e, 'shift_members_current_uq')) throw conflict('SHIFT_OPEN', '你已经在一个班次上了，请刷新后再看');
  if (isUniqueViolation(e, 'shifts_drawer_open_uq')) throw conflict('DRAWER_OPEN', '这个钱箱刚刚有人开班了，请刷新后点「加入」');
  throw e;
}

export async function startShift(deps: Deps, raw: unknown, ctx: OpContext): Promise<ShiftRecord> {
  const input = parse(StartInput, raw);
  const at = ctx.at ?? new Date();
  const id = await deps.sql
    .begin(async (tx) => {
      await assertNotOnShift(tx, ctx.actor.id);
      const settings = await loadSettings(tx);
      // 按钱箱交班：选一个启用的、还没开班的钱箱；按人交班不选钱箱
      let drawer: { key: string; label: string } | null = null;
      if (settings.shiftMode === 'drawer') {
        if (!input.drawer) throw badRequest('现在是按钱箱交班：请选择在哪个钱箱开班');
        const d = settings.cashDrawers.find((x) => x.key === input.drawer);
        if (!d || !d.active) throw badRequest('这个钱箱不存在或已停用，请刷新后重新选择');
        const [open] = await tx<{ id: number; shiftNo: string }[]>`SELECT id, shift_no FROM shifts WHERE drawer = ${d.key} AND status = 'open' AND store_id = ${currentStoreId()}`;
        if (open) throw conflict('DRAWER_OPEN', `${d.label}已经开班（班次 ${open.shiftNo}），请点「加入」`, { shiftId: open.id, shiftNo: open.shiftNo });
        drawer = { key: d.key, label: d.label };
      } else if (input.drawer) {
        throw conflict('SHIFT_MODE_CHANGED', '现在是按人交班，开班不用选钱箱；请刷新页面后再开班');
      }
      const date = businessDateOf(at, deps.config.timezone, settings.businessDayStartHour);
      const shiftNo = await nextDocNo(tx, 'shift', 'BC', date);
      // 开班人自动加入这个班次（触发器写当班成员）
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO shifts (shift_no, staff_id, business_date, started_at, opening_cash, drawer, drawer_name)
        VALUES (${shiftNo}, ${ctx.actor.id}, ${date}, ${at}, ${input.openingCash}, ${drawer?.key ?? null}, ${drawer?.label ?? null}) RETURNING id`;
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'shift_started',
        targetType: 'shift',
        targetId: row!.id,
        detail: { docNo: shiftNo, openingCash: input.openingCash, ...(drawer ? { drawer: drawer.label } : {}) },
        ip: ctx.ip,
        businessDate: date,
      });
      return row!.id;
    })
    .catch(shiftConflict);
  return getShift(deps.sql, id);
}

/**
 * 按钱箱交班：加入同一个钱箱开着的班次，之后本人的收款记到这个班次。对班次加共享锁（与交班串行：交班之后不能再加入）；
 * 已经在一个班次上的不能加入（先离开钱箱或交班）。
 */
export async function joinShift(deps: Deps, id: number, ctx: OpContext): Promise<ShiftRecord> {
  const at = ctx.at ?? new Date();
  await deps.sql
    .begin(async (tx) => {
      const [s] = await tx<{ id: number; shiftNo: string; status: string; drawerName: string | null; businessDate: string }[]>`
        SELECT id, shift_no, status, drawer_name, to_char(business_date, 'YYYY-MM-DD') AS business_date FROM shifts WHERE id = ${id} AND store_id = ${currentStoreId()} FOR SHARE`;
      if (!s) throw notFound('班次不存在');
      if (s.status !== 'open') throw conflict('SHIFT_CLOSED', `班次 ${s.shiftNo} 已交班，不能再加入；请在这个钱箱开新班`);
      if (s.drawerName === null) throw conflict('NOT_DRAWER_SHIFT', `班次 ${s.shiftNo} 是按人交班开的，不能加入；请自己开班`);
      await assertNotOnShift(tx, ctx.actor.id);
      await tx`INSERT INTO shift_members (shift_id, staff_id, joined_at) VALUES (${s.id}, ${ctx.actor.id}, ${at})`;
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'shift_joined',
        targetType: 'shift',
        targetId: s.id,
        detail: { docNo: s.shiftNo, drawer: s.drawerName },
        ip: ctx.ip,
        businessDate: s.businessDate,
      });
    })
    .catch(shiftConflict);
  return getShift(deps.sql, id);
}

/**
 * 按钱箱交班：离开钱箱（例如下班、换到别的钱箱），班次照常开着，钱箱里的钱等交班时一起点；之后本人的收款不再记到这个班次。
 * 只锁本人那一条当班记录（交班时也要改它，二者串行）；按人交班的班次不能离开，要交班。
 */
export async function leaveShift(deps: Deps, id: number, ctx: OpContext): Promise<ShiftRecord> {
  const at = ctx.at ?? new Date();
  await deps.sql.begin(async (tx) => {
    const [m] = await tx<{ id: number; shiftNo: string; drawerName: string | null; businessDate: string }[]>`
      SELECT m.id, s.shift_no, s.drawer_name, to_char(s.business_date, 'YYYY-MM-DD') AS business_date
      FROM shift_members m JOIN shifts s ON s.id = m.shift_id
      WHERE m.shift_id = ${id} AND m.staff_id = ${ctx.actor.id} AND m.left_at IS NULL FOR UPDATE OF m`;
    if (!m) throw conflict('NOT_ON_SHIFT', '你现在不在这个班次上（可能已经交班），请刷新');
    if (m.drawerName === null) throw conflict('NOT_DRAWER_SHIFT', `班次 ${m.shiftNo} 是按人交班开的，不能离开，请交班`);
    await tx`UPDATE shift_members SET left_at = greatest(${at}::timestamptz, joined_at), left_by = ${ctx.actor.id} WHERE id = ${m.id}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'shift_left',
      targetType: 'shift',
      targetId: id,
      detail: { docNo: m.shiftNo, drawer: m.drawerName },
      ip: ctx.ip,
      businessDate: m.businessDate,
    });
  });
  return getShift(deps.sql, id);
}

export async function closeShift(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<ShiftRecord> {
  const input = parse(CloseInput, raw);
  await deps.sql.begin(async (tx) => {
    // 排他锁：等已对本班次加了共享锁、正在入账的收款提交后再汇总（它们计入本班次）；
    // 之后才拿锁的收款看到本班次已交，不会记进来，所以汇总快照不会漏掉记在本班次的单据
    const [s] = await tx<ClosingShift[]>`
      SELECT ${closingShiftColumns(tx, ctx.actor.id)} FROM shifts WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    // 交班时刻取在拿到锁之后：快照里的单据都不晚于交班时刻
    const at = ctx.at ?? new Date();
    if (!s) throw notFound('班次不存在');
    if (s.status !== 'open') throw conflict('SHIFT_CLOSED', `班次 ${s.shiftNo} 已交班`);
    // 按人交班：本人交本人的班；按钱箱交班：此刻在这个钱箱上的人都可以交（交班后所有人一起离开）；值班经理及以上可以替别人交
    assertCanClose(s, ctx.actor);
    if (input.handedTo === s.staffId) throw conflict('HANDOVER_SELF', '接班人不能是交班人自己');
    // 扫码收款（8.0.21）：这个班次收了钱没入账、还在支付中的先处理（挂到结账 / 充值，或原路退回）
    const pay = await unsettledPayOfShift(tx, s.id);
    if (pay.unconsumed || pay.paying) {
      throw conflict(
        'PAY_UNSETTLED',
        pay.paying ? `这个班次还有 ${pay.paying} 笔扫码收款在支付中，等出了结果再交班` : `这个班次还有 ${pay.unconsumed} 笔扫码收款收了钱没入账：先挂到结账、充值，或原路退回，再交班`,
        pay,
      );
    }
    const summary = await shiftSummary(tx, s, at);
    // 交班盲点（8.2.30）：开了盲点的先提交实点（看到应有之前），交班时实点要与提交的一致；提交以后才收的港元（提交时没有港元）照填。
    // 放在核对应有现金之前（Codex 审查 e7132c4）：SHIFT_CHANGED 的 details 带着应有现金、应有港元，没提交实点的不能先看到。
    // 提交以后又有现金进出的，那次作废、当作没提交（2026-12-31）：不然拿旧的数交班，必记一笔假短款
    const counts = await blindCountsOf(tx, s, await firstBlindCount(tx, s.id), summary);
    if (!counts.current && (await shiftBlindOn(tx))) {
      throw conflict('BLIND_COUNT_REQUIRED', counts.voided.length ? RECOUNT_FIRST : '店里开了交班盲点：请先提交实点，再确认交班');
    }
    if (
      counts.current &&
      (counts.current.countedCash !== input.countedCash || (counts.current.countedHkd !== null && input.countedHkd !== undefined && counts.current.countedHkd !== input.countedHkd))
    ) {
      throw conflict('BLIND_COUNT_MISMATCH', '实点要与提交的一致（交班盲点提交以后不能再改实点），请刷新');
    }
    if (summary.cash.expected !== input.expectedCash) {
      throw conflict('SHIFT_CHANGED', '交班期间又有收款，应有现金已变化，请刷新后重新核对', { expectedCash: summary.cash.expected });
    }
    // 港元（8.2.30）：收过港元的班次要分币种对实点；页面看到的应有港元与此刻不一致（交班期间又收了港元）同样要刷新
    const expectedHkd = summary.hkd?.expected ?? null;
    if (expectedHkd !== null) {
      if (input.countedHkd === undefined) throw badRequest('这个班次收过港元，请填实点港元');
      if (input.expectedHkd !== expectedHkd) throw conflict('SHIFT_CHANGED', '交班期间又收了港元，应有港元已变化，请刷新后重新核对', { expectedHkd });
    } else if (input.countedHkd !== undefined && input.countedHkd !== 0) {
      throw badRequest('这个班次没有收过港元，不用填实点港元');
    }
    const countedHkd = expectedHkd === null ? null : input.countedHkd!;
    await tx`
      UPDATE shifts SET status = 'closed', ended_at = ${at}, expected_cash = ${summary.cash.expected}, counted_cash = ${input.countedCash},
                        expected_hkd = ${expectedHkd}, counted_hkd = ${countedHkd},
                        summary = ${tx.json(summary as never)}, note = ${input.note}, handed_to = ${input.handedTo}, closed_by = ${ctx.actor.id}
      WHERE id = ${s.id}`;
    const settings = await loadSettings(tx);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'shift_closed',
      targetType: 'shift',
      targetId: s.id,
      detail: {
        docNo: s.shiftNo,
        expectedCash: summary.cash.expected,
        countedCash: input.countedCash,
        diff: input.countedCash - summary.cash.expected,
        ...(expectedHkd !== null ? { expectedHkd, countedHkd, diffHkd: countedHkd! - expectedHkd } : {}),
        note: input.note,
        ...(s.drawerName ? { drawer: s.drawerName } : {}),
      },
      ip: ctx.ip,
      businessDate: businessDateOf(at, deps.config.timezone, settings.businessDayStartHour),
    });
  });
  return getShift(deps.sql, id);
}

export function registerShiftRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;

  // today：此刻的营业日（与 /api/auth/me 同一算法）。页面每 30 秒轮询这个接口，过了营业日切换时间不用刷新页面也能提醒跨营业日的班次
  app.get('/api/shifts/current', { preHandler: guard('ledger.readToday') }, async (req) => {
    const settings = await loadSettings(sql);
    const shift = await currentShift(sql, req.actor.id);
    return { shift: shift && (await blindView(sql, req.actor, shift)), today: businessDateOf(new Date(), deps.config.timezone, settings.businessDayStartHour) };
  });

  app.get('/api/shifts', { preHandler: guard('ledger.readToday') }, async (req) => {
    const { date } = parse(z.object({ date: z.string().regex(ISO_DATE, '日期格式应为 YYYY-MM-DD').optional() }), req.query ?? {});
    const day = await resolveReadableDate(deps, req, date);
    const { businessDayStartHour } = await loadSettings(sql);
    const startOf = (d: string) => businessDayStart(d, deps.config.timezone, businessDayStartHour);
    const list = await listShifts(sql, day, { from: startOf(day), to: startOf(shiftDate(day, 1)) });
    // 别人的班次（备用金、实点现金、长短款）与单个班次同一规则：只给能看历史营业日的岗位（默认值班经理及以上）；
    // 按钱箱交班时在上面待过的人也能看
    return Promise.all(list.filter((s) => canSeeShift(req.actor, s)).map((s) => blindView(sql, req.actor, s)));
  });

  // 按钱箱交班时开班选钱箱（v0.7.28 ⑨）；按人交班时 mode 为 person，页面照旧只填备用金
  app.get('/api/shifts/drawers', { preHandler: guard('ledger.readToday') }, async (req) => drawerBoard(sql, req.actor.id));

  app.get('/api/shifts/:id', { preHandler: guard('ledger.readToday') }, async (req) => {
    const { id } = parse(idParam, req.params);
    // 别家店的班次（8.0.22）：与不存在一样
    const [own] = await sql`SELECT 1 FROM shifts WHERE id = ${id} AND store_id = ${currentStoreId()}`;
    if (!own) throw notFound('班次不存在');
    const shift = await getShift(sql, id);
    if (!canSeeShift(req.actor, shift)) throw forbidden('只能查看自己的班次');
    return blindView(sql, req.actor, shift);
  });

  app.post('/api/shifts', { preHandler: guard('ledger.readToday') }, async (req) => blindView(sql, req.actor, await startShift(deps, req.body, ctxOf(req))));

  app.post('/api/shifts/:id/join', { preHandler: guard('ledger.readToday') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return blindView(sql, req.actor, await joinShift(deps, id, ctxOf(req)));
  });

  app.post('/api/shifts/:id/leave', { preHandler: guard('ledger.readToday') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return blindView(sql, req.actor, await leaveShift(deps, id, ctxOf(req)));
  });

  // 交班盲点（8.2.30）：先提交实点，之后才给看应有现金
  app.post('/api/shifts/:id/blind-count', { preHandler: guard('ledger.readToday') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return blindView(sql, req.actor, await submitBlindCount(deps, id, req.body, ctxOf(req)));
  });

  app.post('/api/shifts/:id/close', { preHandler: guard('ledger.readToday') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return blindView(sql, req.actor, await closeShift(deps, id, req.body, ctxOf(req)));
  });
}
