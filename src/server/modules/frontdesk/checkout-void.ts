// 反结账（从 checkout.ts 拆出，收银台抢救 2026-12-05）：作废结账单，储值按原单撤销、券与团购券登记作废、门票明细作废，账单与来访恢复在店未结。
// 加锁顺序见 checkout.ts 开头与 docs/LOCKING.md。

import type { CheckoutDetail } from '@shared/checkout';
import { describeHours } from '@shared/labels';
import type { Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { parse } from '../../lib/validate';
import { returnCheckoutCountCards } from '../count-cards';
import { returnCheckoutCoupons } from '../coupon-checkout';
import { releasePayTxs } from '../pay-terminal';
import { releaseVerifications } from '../platform-verify';
import { voidChargesOfCheckout } from '../receivables';
import { loadSettings } from '../settings';
import { lockPaymentShift, lockRefundShift, openShiftOf, shiftDrawerLabel } from '../shifts';
import { reverseSaleUsage } from '../stock-usage';
import { reverseForCheckout } from '../wallet';
import { assertNoPendingRequest } from './cashier-request-guard';
import { VoidCheckoutInput } from './checkout-input';
import { getCheckout } from './checkout-read';
import { businessDate, lockGroups, lockVisits, setTxTimeouts } from './common';
import { reopenGroupBuyHolds } from './group-buy-holds';
import { assertNoRefunds } from './refunds';
import { voidCheckoutCharges } from './checkout-charges';
import { reopenTicketDiscounts } from './ticket-line-discount';

// ───────────────────────── 反结账 ─────────────────────────

/**
 * 反结账：撤销一张结账单，账单与来访恢复为在店未结，之后可更正后重新结账。
 * 手牌已发给其他客人、已锁定或停用，或会员已持有其他在店手牌时不能反结账。
 * 储值消费按原单撤销（本金、赠金按原构成恢复），团购券登记作废（券码可重新登记），门票明细作废并留痕。
 */
/** 反结账的附加步骤（8.2.4 返台，tables-v8224.ts）：在同一事务里、账单与开台恢复以后做；抛错整笔回滚 */
export interface VoidCheckoutHooks {
  afterRestore?: (tx: Tx, c: { id: number; checkoutNo: string; createdAt: Date; at: Date }) => Promise<void>;
  /** 8.2.30 收银申请：执行的就是这张「反结账申请」，不按「有待审批的申请」拦 */
  requestId?: number;
}

export async function voidCheckout(deps: Deps, checkoutId: number, raw: unknown, ctx: OpContext, hooks: VoidCheckoutHooks = {}): Promise<CheckoutDetail> {
  const { reason, refundShiftId } = parse(VoidCheckoutInput, raw);
  // 反结账开始处理时反结账人所在的班次：退款记到这个班次，入账前它已交班则拒绝（见 shifts.ts lockPaymentShift）。
  // 选了钱箱（跨钱箱退款）时记到所选的班次，不要求反结账人自己开班
  const seenShift = refundShiftId === undefined ? await openShiftOf(deps.sql, ctx.actor.id) : null;
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    // 只有这个事务允许「已结 → 未结」（见迁移 014 的账单、来访保护）
    await tx.unsafe("SET LOCAL yuzu.reopen = 'on'");
    // 先对班次加共享锁，再锁结账单与手牌、来访、账单
    const voidShiftId = refundShiftId === undefined ? await lockPaymentShift(tx, ctx.actor.id, seenShift) : await lockRefundShift(tx, refundShiftId);
    const at = ctx.at ?? new Date();
    const [c] = await tx<{ id: number; checkoutNo: string; clientKey: string; status: string; createdAt: string }[]>`
      SELECT id, checkout_no, client_key, status, created_at FROM checkouts WHERE id = ${checkoutId} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!c) throw notFound('结账单不存在');
    if (c.status !== 'completed') throw conflict('ALREADY_VOIDED', `结账单 ${c.checkoutNo} 已反结账`);
    // 8.2.30：有待审批的收银申请时不能直接反结账（先批准或驳回那张申请）
    await assertNoPendingRequest(tx, c, hooks.requestId, at);
    // 退款单（v0.7.20）：有生效的退款单的结账单不能反结账（结账单已锁，开退款单要等这里提交）
    await assertNoRefunds(tx, c);
    // 挂账（8.0.7）：在结账单之后锁这张结账的挂账，已经回款核销过的不能反结账；没核销的作废
    await voidChargesOfCheckout(tx, c.id, c.checkoutNo, ctx.actor.id, at);
    // 选钱箱只用于退现金（PR #17 复测 P2）：原单没收现金时，扫码等原路退回的提醒记到反结账人自己的班次，
    // 与页面一致要求先开班（R1.2），不能借别人的班次绕过；收款明细只追加不修改，在这里核对即可
    if (refundShiftId !== undefined) {
      const [cash] = await tx<{ amount: number }[]>`
        SELECT coalesce(sum(amount), 0)::int AS amount FROM checkout_payments WHERE checkout_id = ${c.id} AND method = 'cash'`;
      if (cash!.amount === 0) {
        throw unprocessable('REFUND_SHIFT_NOT_CASH', `结账单 ${c.checkoutNo} 没有收现金，不用选退款钱箱；请先开班，再反结账（原路退回的提醒记到你当班的交班表）`);
      }
    }
    // 撤销与反结账时限（#10，默认 48 小时）：超过时限只有店主可以反结账
    const windowHours = (await loadSettings(tx)).reversalWindowHours;
    if (windowHours !== null && ctx.actor.role !== 'owner' && at.getTime() - new Date(c.createdAt).getTime() > windowHours * 3_600_000) {
      throw unprocessable('REVERSAL_WINDOW', `结账单 ${c.checkoutNo} 已超过反结账时限（结账后 ${describeHours(windowHours)}内），只有店主可以反结账`, {
        windowHours,
        checkedOutAt: new Date(c.createdAt).toISOString(),
      });
    }
    // 手牌结账单恢复来访；桌台结账单（餐饮第二步）恢复开台
    const all = await tx<{ visitId: number | null; tableSessionId: number | null; billId: number; tagId: number | null; groupId: number | null; memberId: number | null }[]>`
      SELECT cb.visit_id, cb.table_session_id, cb.bill_id, v.tag_id, v.group_id, v.member_id
      FROM checkout_bills cb LEFT JOIN visits v ON v.id = cb.visit_id WHERE cb.checkout_id = ${c.id}`;
    const items = all.filter((i): i is typeof i & { visitId: number; tagId: number } => i.visitId !== null);
    const tableItems = all.filter((i) => i.tableSessionId !== null).map((i) => ({ sessionId: i.tableSessionId!, billId: i.billId }));

    // ① 手牌（id 升序）：必须启用、未锁定、没有其他在店客人（团队成员离场换到的占位牌本来就停用、只给那一位用，1205-11）
    const tags = items.length
      ? await tx<{ id: number; code: string; locked: boolean; active: boolean; serviceStatus: string; placeholder: boolean }[]>`
          SELECT id, code, locked, active, service_status, placeholder_of IS NOT NULL AS placeholder FROM hand_tags WHERE id IN ${tx(items.map((i) => i.tagId))} ORDER BY id FOR UPDATE`
      : [];
    for (const t of tags) {
      if (!t.placeholder && (!t.active || t.locked || (t.serviceStatus !== 'normal' && t.serviceStatus !== 'cleaning'))) {
        const why = !t.active ? '停用' : t.locked ? '锁定' : t.serviceStatus === 'repair' ? '标了维修中' : '标了暂停使用';
        throw conflict('TAG_UNAVAILABLE', `手牌 ${t.code} 已${why}，不能恢复在店；请先在手牌管理里处理`);
      }
    }
    const busy = tags.length
      ? await tx<{ code: string }[]>`
          SELECT t.code FROM visits v JOIN hand_tags t ON t.id = v.tag_id WHERE v.status = 'open' AND v.tag_id IN ${tx(tags.map((t) => t.id))}`
      : [];
    if (busy.length) throw conflict('TAG_REISSUED', `手牌 ${busy.map((b) => b.code).join('、')} 已发给其他客人，不能反结账`);
    const memberIds = items.flatMap((i) => (i.memberId ? [i.memberId] : []));
    if (memberIds.length) {
      const [inStore] = await tx<{ name: string }[]>`
        SELECT m.name FROM visits v JOIN members m ON m.id = v.member_id WHERE v.status = 'open' AND v.member_id IN ${tx(memberIds)}`;
      if (inStore) throw conflict('MEMBER_IN_STORE', `会员「${inStore.name}」已持有其他在店手牌，不能反结账`);
    }
    // ② 同行组 → ③ 来访 → 账单
    await lockGroups(
      tx,
      items.map((i) => i.groupId),
    );
    const visits = await lockVisits(
      tx,
      items.map((i) => i.visitId),
    );
    for (const v of visits.values()) {
      if (v.status !== 'settled') throw conflict('VISIT_CHANGED', `来访 ${v.visitNo} 状态已变化，请刷新后重试`);
    }
    // 桌台结账单：桌台（id 升序）此刻不能已开给别的客人 → 开台（id 升序）
    const tables = tableItems.length
      ? await tx<{ id: number; name: string }[]>`
          SELECT t.id, t.name FROM dining_tables t
          WHERE t.id IN (SELECT table_id FROM table_sessions WHERE id IN ${tx(tableItems.map((i) => i.sessionId))} AND parked_at IS NULL) ORDER BY t.id FOR UPDATE`
      : [];
    // 8.1.39：转挂账的单（批房挂账）不占桌台——反结账恢复它不用看桌台空不空（上面只锁、只查没转挂账的那几桌）；桌台上转挂账的单也不算占着
    if (tables.length) {
      const taken = await tx<{ name: string }[]>`
        SELECT t.name FROM table_sessions s JOIN dining_tables t ON t.id = s.table_id
        WHERE s.status = 'open' AND s.parked_at IS NULL AND s.table_id IN ${tx(tables.map((t) => t.id))}`;
      if (taken.length) throw conflict('TABLE_TAKEN', `桌台「${taken.map((t) => t.name).join('、')}」已开给别的客人，不能反结账；请先把那一桌转到别的桌台`);
      const sessions = await tx<{ id: number; sessionNo: string; status: string }[]>`
        SELECT id, session_no, status FROM table_sessions WHERE id IN ${tx(tableItems.map((i) => i.sessionId))} ORDER BY id FOR UPDATE`;
      for (const s of sessions) if (s.status !== 'settled') throw conflict('VISIT_CHANGED', `开台 ${s.sessionNo} 状态已变化，请刷新后重试`);
    }
    const billIds = all.map((i) => i.billId).sort((a, b) => a - b);
    await tx`SELECT id FROM bills WHERE id IN ${tx(billIds)} ORDER BY id FOR UPDATE`;

    const date = await businessDate(tx, deps, at);
    const voidText = `反结账 ${c.checkoutNo}：${reason}`.slice(0, 200);
    // 恢复在店：同行组、账单、来访
    const groupIds = [...new Set(items.flatMap((i) => (i.groupId ? [i.groupId] : [])))];
    if (groupIds.length) await tx`UPDATE visit_groups SET status = 'open', closed_at = NULL WHERE id IN ${tx(groupIds)} AND status = 'closed'`;
    await tx`UPDATE bills SET status = 'open', closed_at = NULL WHERE id IN ${tx(billIds)}`;
    // 门票计到第一次结账的时刻（客人已离店，只是更正）；多次反结账保留第一次的时刻
    if (items.length) {
      const cleaningTagIds = tags.filter((t) => !t.placeholder && t.serviceStatus === 'cleaning').map((t) => t.id);
      if (cleaningTagIds.length) {
        // 结账刚自动标的待清洁（cleaning）随反结账恢复正常；泰格柜锁仍照 GK8 不自动下发解锁，由柜况页标「锁态不一致」人工确认恢复
        await tx`
          UPDATE hand_tags SET service_status = 'normal', service_note = NULL, service_by = NULL, service_at = NULL, updated_at = now()
          WHERE id IN ${tx(cleaningTagIds)} AND service_status = 'cleaning'`;
      }
      await tx`
        UPDATE visits SET status = 'open', closed_at = NULL, closed_by = NULL, ticket_end_at = coalesce(ticket_end_at, closed_at)
        WHERE id IN ${tx(items.map((i) => i.visitId))}`;
    }
    if (tableItems.length) {
      await tx`UPDATE table_sessions SET status = 'open', closed_at = NULL, closed_by = NULL WHERE id IN ${tx(tableItems.map((i) => i.sessionId))}`;
    }
    // 门票明细作废（下次结账按届时的在店时长重新计算）
    const ticketLines = await tx<{ id: number; billId: number; amount: number }[]>`
      SELECT id, bill_id, amount FROM bill_lines
      WHERE post_key = ${c.clientKey} AND ticket_type_id IS NOT NULL AND status = 'active' AND bill_id IN ${tx(billIds)} FOR UPDATE`;
    for (const l of ticketLines) {
      await tx`UPDATE bill_lines SET status = 'voided', void_reason = ${voidText}, voided_by = ${ctx.actor.id}, voided_at = ${at} WHERE id = ${l.id}`;
      await tx`UPDATE bills SET amount_cents = amount_cents - ${l.amount}, line_count = line_count - 1 WHERE id = ${l.billId}`;
    }
    // 8.3.32：门票上的打折回到有效（门票那一行作废了，重新结账时再记成单项折扣）
    await reopenTicketDiscounts(
      tx,
      ticketLines.map((l) => l.id),
    );
    // 门店需求 1205-00 / 1205-18：服务费那几行作废、自动抹零撤下（重新结账时按那时重算）
    await voidCheckoutCharges(tx, { clientKey: c.clientKey, billIds, voidText, staffId: ctx.actor.id, at });
    // 储值消费按原单撤销（会员 id 升序；同一位会员有几张——团员离场时一张卡付了几张手牌的，CX103——再按消费单先后）
    const walletPays = await tx<{ consumptionId: number; memberId: number }[]>`
      SELECT consumption_id, member_id FROM checkout_payments WHERE checkout_id = ${c.id} AND method = 'wallet' ORDER BY member_id, consumption_id`;
    for (const w of walletPays) await reverseForCheckout(tx, deps, { consumptionId: w.consumptionId, reason: voidText, businessDate: date, ctx, at });
    // 团购券登记作废：券码可以重新登记
    await tx`
      UPDATE group_buy_coupons SET status = 'voided', voided_at = ${at}, voided_by = ${ctx.actor.id}, void_reason = ${voidText}
      WHERE checkout_id = ${c.id} AND status = 'active'`;
    // 平台验券（8.0.21）：团购券作废以后，验过的券回到「没用」（挂到重新结账，或撤销核销）
    await releaseVerifications(tx, c.id);
    // 收款前登记的团购券（8.3.34）回到登记着，重新结账时再一起结
    await reopenGroupBuyHolds(tx, c.id);
    // 用掉的券退回（v0.7.20；在会员之后锁券）
    await returnCheckoutCoupons(tx, { checkoutId: c.id, reason: voidText, date, at, staffId: ctx.actor.id });
    // 用掉的次卡次数退回（v0.7.28；在券之后按卡的 id 升序锁卡）
    await returnCheckoutCountCards(tx, { checkoutId: c.id, reason: voidText, date, at, staffId: ctx.actor.id });
    // 扣库存（8.0.20）：这张结账单记过的扣料各记一条冲回（重新结账时再记）
    await reverseSaleUsage(tx, c.id);
    // 收银台改版 CX12：这张结账单的扫码钱还替留下的手牌押着预付（或已在那张手牌结账时抵掉）的不能反结账——解开以后那笔扫码会按
    // 「没入账」整笔退，那部分就退了两次；要反结账先把那笔预付单独退掉（原路退回付款人）
    const linked = await tx<{ depositNo: string; status: string }[]>`
      SELECT deposit_no, status FROM tag_deposits
      WHERE paid_in_checkout_id = ${c.id} AND pay_tx_id IS NOT NULL AND (status = 'held' OR refund_kind = 'checkout') ORDER BY id`;
    if (linked.length) {
      throw conflict(
        'STAY_PREPAY_LINKED',
        `这张结账单的扫码钱替买单不离场的手牌付了预付 ${linked.map((d) => d.depositNo).join('、')}${linked.some((d) => d.status !== 'held') ? '（有的已在那张手牌结账时抵掉）' : ''}，不能反结账；还押着的先单独退掉再反结账`,
        { depositNos: linked.map((d) => d.depositNo) },
      );
    }
    // 扫码收款（8.0.21）：解开这张结账单用过的交易（id 升序），回到「没入账」，由收银员挂到重新结账或原路退回——反结账不自动退钱
    await releasePayTxs(tx, 'checkout', c.id, ctx.actor.id, `反结账：${voidText}`);
    // 8.2.4 返台：核对能不能返台、作废自动记的几行、桌台回到用餐中（不行的整笔回滚）
    if (hooks.afterRestore) await hooks.afterRestore(tx, { id: c.id, checkoutNo: c.checkoutNo, createdAt: new Date(c.createdAt), at });
    // 退款记到反结账人的班次，或所选钱箱当班的班次（事务开头已加锁核对）
    await tx`
      UPDATE checkouts SET status = 'voided', voided_at = ${at}, voided_by = ${ctx.actor.id}, void_reason = ${reason}, void_business_date = ${date},
                           void_shift_id = ${voidShiftId}
      WHERE id = ${c.id}`;
    // 从别人的钱箱退：审计写明记到了谁的哪个班次
    const drawer = voidShiftId ? await shiftDrawerLabel(tx, voidShiftId, ctx.actor.id) : null;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_checkout_void',
      targetType: 'checkout',
      targetId: c.id,
      detail: {
        docNo: c.checkoutNo,
        tags: tags.map((t) => t.code),
        ...(tables.length ? { tables: tables.map((t) => t.name) } : {}),
        reason,
        ...(drawer && !drawer.mine ? { refundShift: drawer.shiftNo, refundDrawer: drawer.label } : {}),
      },
      ip: ctx.ip,
      businessDate: date,
    });
  });
  return getCheckout(deps.sql, checkoutId);
}
