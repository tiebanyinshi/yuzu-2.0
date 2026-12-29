// 当场退储值与提交审批共用同一套判断。办理已批准的申请时还要重新核对充值发票。
import { businessDateOf } from '@shared/business-date';
import { PAYMENT_METHOD_LABELS, type PaymentMethod } from '@shared/labels';
import type { LotRefundPlan, LotRefundPolicy } from '@shared/lot-refunds';
import { formatYuan } from '@shared/money';
import { daysSince, overApprovalLimit, refundWindowStart, type ApprovalNeed } from '@shared/refund-requests';
import type { Db } from '../db';
import type { Deps } from '../lib/context';
import { activeRechargeInvoices } from './sales-invoices';
import { loadSettings, type StoreSettings } from './settings';

/** 退款设置（设置键 wallet_refund_policy，读出来已补齐默认值） */
export const refundPolicyOf = (s: Pick<StoreSettings, 'walletRefundPolicy'>): LotRefundPolicy => s.walletRefundPolicy;

/** 这位会员从 from 那个营业日起退过多少储值（所有门店；合并进来的会员退过的也算，免得合并一下就清零） */
export async function refundedSince(db: Db, memberId: number, from: string): Promise<number> {
  const [r] = await db<{ s: number }[]>`
    WITH RECURSIVE same AS (
      SELECT ${memberId}::bigint AS id
      UNION SELECT m.id FROM members m JOIN same ON m.merged_into_id = same.id
    )
    SELECT coalesce(sum(r.principal), 0)::bigint AS s FROM member_refunds r WHERE r.member_id IN (SELECT id FROM same) AND r.business_date >= ${from}`;
  return Number(r!.s);
}

/**
 * 这次退储值为什么要审批；空数组 = 可以当场授权。入账前要在会员锁里调：累计退了多少才不会被同时来的另一笔漏掉
 */
export async function approvalNeeds(db: Db, deps: Deps, memberId: number, plan: LotRefundPlan, at: Date): Promise<ApprovalNeed[]> {
  const settings = await loadSettings(db);
  const policy = refundPolicyOf(settings);
  const today = businessDateOf(at, deps.config.timezone, settings.businessDayStartHour);
  const needs: ApprovalNeed[] = [];
  const before = await refundedSince(db, memberId, refundWindowStart(today, policy.approvalDays));
  const total = before + plan.out;
  if (overApprovalLimit(total, policy.approvalLimit)) {
    needs.push({
      kind: 'amount',
      text:
        policy.approvalLimit === 0
          ? '现在的设置是每一笔退储值都要审批'
          : `近 ${policy.approvalDays} 天累计退 ${formatYuan(total)}（含这一次 ${formatYuan(plan.out)}），超过 ${formatYuan(policy.approvalLimit)}`,
    });
  }
  for (const l of plan.lines) {
    const text = routeProblem(l, policy.routeDays, today);
    if (text) needs.push({ kind: 'route', text });
  }
  if (policy.invoice === 'hold') {
    const text = await openInvoices(db, plan);
    if (text) needs.push({ kind: 'invoice', text: `开过发票还没红冲：${text}` });
  }
  return needs;
}

/** 要退的充值上还有效的发票（号码连起来）；没有返回 null。先锁充值行，和登记已开、交服务商串行（sales-invoices.ts 的 loadSource） */
export async function openInvoices(db: Db, plan: LotRefundPlan): Promise<string | null> {
  const ids = plan.lots.filter((l) => l.out > 0 && l.rechargeId !== null).map((l) => l.rechargeId!);
  if (!ids.length) return null;
  await db`SELECT id FROM recharges WHERE id IN ${db(ids)} ORDER BY id FOR KEY SHARE`;
  const invoices = await activeRechargeInvoices(db, ids);
  return invoices.length ? invoices.map((i) => i.invoiceNo || i.requestNo).join('、') : null;
}

/** 这一行为什么不能照原收款方式退；能退返回 null */
function routeProblem(l: LotRefundPlan['lines'][number], routeDays: Partial<Record<PaymentMethod, number | null>>, today: string): string | null {
  if (l.method === null) return `${l.docNo} 没有原收款方式，不能原路退`;
  const limit = routeDays[l.method] ?? null;
  if (limit === null || l.rechargedOn === null) return null;
  const passed = daysSince(l.rechargedOn, today);
  return passed > limit ? `${l.docNo} 是 ${l.rechargedOn} 用${PAYMENT_METHOD_LABELS[l.method]}付的，已经 ${passed} 天，超过 ${limit} 天不能原路退` : null;
}
