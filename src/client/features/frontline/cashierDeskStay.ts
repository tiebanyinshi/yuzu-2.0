/**
 * 收银台改版 ⑤a（店主 2026-12-07 CX10–CX14，docs/CASHIER_REVAMP.md 第 10 节）：买单不离场按手牌。
 *
 * 同组里标成「买单不离场」（原来叫「留下 · 先付到现在」，店主 2026-12-12 改名）的几张，和离场的一起收：每张此刻的全额由服务端按结账同一套算法算（prepay-quote 的 currentDueCents），
 * 结账带 stays（服务端再算一遍，对不上拒绝 STAY_AMOUNT_CHANGED）；要收的 = 离场的应收 + 留下的全额。
 * 已经先付够了的（全额是 0）不带。发票（CX14）：谁付款谁开、离场时开，替别人先付的也算付款人的。
 */
import { useQueries } from '@tanstack/react-query';
import { formatYuan } from '@shared/money';
import type { CheckoutDetail } from '@shared/checkout';
import type { PrepayQuote, TagDeposit } from '@shared/tag-deposit';
import { api } from '../../lib/api';

export interface StayLine {
  visitId: number;
  tagCode: string;
  /** 此刻的全额（还没取到为 null） */
  amount: number | null;
}

export const stayQuoteKey = (id: number) => ['frontdesk', 'prepay-quote', id] as const;

/** 留下的几张此刻的全额；ready = 都取到了 */
export function useStays(stayIds: readonly number[], codeOf: (id: number) => string, enabled: boolean) {
  const qs = useQueries({
    queries: stayIds.map((id) => ({
      queryKey: stayQuoteKey(id),
      queryFn: () => api.get<PrepayQuote>(`/api/frontdesk/visits/${id}/prepay-quote`),
      enabled,
      staleTime: 0,
    })),
  });
  const lines: StayLine[] = stayIds.map((id, i) => ({ visitId: id, tagCode: codeOf(id), amount: qs[i]?.data?.currentDueCents ?? null }));
  const total = lines.reduce((n, l) => n + (l.amount ?? 0), 0);
  return {
    lines,
    total,
    ready: lines.every((l) => l.amount !== null),
    failed: qs.some((q) => q.isError),
    /** 结账请求里的 stays：全额是 0 的（已经先付够了）不带 */
    body: lines.flatMap((l) => (l.amount && l.amount > 0 ? [{ visitId: l.visitId, amount: l.amount }] : [])),
  };
}

/**
 * 收款前底部大字、小票的应收（店主 2026-12-12）：离场的应收 + 买单不离场的几张此刻的全额。
 * 原来只算离场的那几张，买单不离场的要按了 F12 才加进去，看着像没收它们的钱。
 * leaving = 离场的张数（0 张时 leaveDue 不用）；还有没算出来的（离场的应收或哪张的全额）为 null
 */
export function dueWithStays(leaveDue: number | null, leaving: number, stays: readonly StayLine[]): number | null {
  if (stays.length === 0) return leaveDue;
  if ((leaving > 0 && leaveDue === null) || stays.some((l) => l.amount === null)) return null;
  return (leaving > 0 ? leaveDue! : 0) + stays.reduce((n, l) => n + (l.amount ?? 0), 0);
}

/** 结账区「本次结账 · …」那一行：离场的牌号，买单不离场的另写；一组只有一张、又没有买单不离场的写「应收」 */
export function payScopeLabel(o: { mates: number; leaveCodes: readonly string[]; stayCodes: readonly string[] }): string {
  const leave = o.leaveCodes.length > 0 ? `手牌 ${o.leaveCodes.join('、')}` : '';
  const stay = o.stayCodes.length > 0 ? `买单不离场 ${o.stayCodes.join('、')}` : '';
  if (stay) return `本次结账 · ${[leave, stay].filter(Boolean).join(' · ')}`;
  if (o.mates <= 1) return '应收';
  if (!leave) return '本次结账 · 一张都没选';
  return o.leaveCodes.length < o.mates ? `本次结账 · ${leave}` : '团队应收';
}

/** 结账核对里押着的、别人付的现金类预付（不是扫码的）：多出来的当面退，要写一句退给谁（CX13）。offsets = 收款里各押金抵了多少 */
export function cashReturnsOf(deposits: readonly TagDeposit[] | undefined, offsets: ReadonlyMap<string, number>): { depositNo: string; payerNote: string; surplus: number }[] {
  return (deposits ?? []).flatMap((d) => {
    if (d.status !== 'held' || d.method === 'wallet' || d.byScan || !d.payerNote) return [];
    const surplus = d.amount - (offsets.get(d.depositNo) ?? 0);
    return surplus > 0 ? [{ depositNo: d.depositNo, payerNote: d.payerNote, surplus }] : [];
  });
}

/**
 * 发票怎么开（CX14）：离场的这张结账单能开的 = 实收（不含替别人先付的）+ 替留下的先付的；
 * 别人替这几张先付过的，那部分由付款人开票。返回给结清汇总与小票的几行
 */
export function invoiceLines(o: { paid: number; stays: readonly { tagCode: string; amount: number }[]; paidByOthers: readonly { payerNote: string; amount: number }[] }): string[] {
  const out: string[] = [];
  const stay = o.stays.reduce((n, s) => n + s.amount, 0);
  out.push(`可开发票 ${formatYuan(o.paid + stay)}${stay > 0 ? `（含 ${o.stays.map((s) => s.tagCode).join('、')} 买单不离场的 ${formatYuan(stay)}）` : ''}，离场时开`);
  for (const x of o.paidByOthers) out.push(`${x.payerNote.replace(/^由 /, '').replace(/ 结账时先付$/, '')} 已先付 ${formatYuan(x.amount)}，这部分由付款人开票`);
  return out;
}

/** 结清以后这张结账单的发票几行：实收不含优惠类；别人替这几张先付、这次抵掉的（按押金编号对上抵扣行）由付款人开，不算进来 */
export function checkoutInvoice(detail: CheckoutDetail, stays: readonly { tagCode: string; amount: number }[], deposits: readonly TagDeposit[] | undefined): string[] {
  const NOT_PAID = new Set(['discount', 'line_discount', 'member_discount', 'store_coupon', 'count_card', 'coupon', 'company', 'on_account']);
  const paid = detail.payments.reduce((n, p) => (NOT_PAID.has(p.method) ? n : n + p.amount), 0);
  const paidByOthers = (deposits ?? []).flatMap((d) => {
    if (!d.paidByOther || !d.payerNote) return [];
    const used = Math.min(
      d.amount,
      detail.payments.reduce((n, p) => (p.ref?.includes(d.depositNo) ? n + p.amount : n), 0),
    );
    return used > 0 ? [{ payerNote: d.payerNote, amount: used }] : [];
  });
  const others = paidByOthers.reduce((n, d) => n + d.amount, 0);
  return invoiceLines({ paid: Math.max(0, paid - others), stays, paidByOthers });
}
