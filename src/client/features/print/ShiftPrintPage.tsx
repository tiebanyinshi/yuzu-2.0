import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { clockTextOf, stampTextOf } from '@shared/business-date';
import { CHECKOUT_METHOD_LABELS, COUPON_PLATFORM_LABELS, type CheckoutMethod, type ShiftRecord, type ShiftSummary } from '@shared/checkout';
import { PAYMENT_METHOD_LABELS } from '@shared/labels';
import { formatHkd } from '@shared/cashier-v8230';
import { drawerDelegate, shiftCashConclusion, shiftHandBy, shiftVoidedCounts } from '@shared/shift-cash';
import type { PrintLayout } from '@shared/print-design';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { PaperCanvas } from '../print-design/PaperCanvas';
import { PrintedAt, PrintFrame, Row, yuan } from './PrintFrame';
import { canRenderCustomLayout, shiftDesignFields, usePublishedPrintDesign } from './printDesignFields';
import { pair, TouchillBrandHead, TouchillCallout, TouchillMetaList, TouchillSectionTitle, TouchillSignRow, TouchillStripeBanner } from './TouchillSlip';

// 80mm 交班表（汤崎极简高定风）：顶部钱箱实点核对摘要卡 + 分节细线对账 + 并排双签省纸。

type Summary = ShiftSummary & {
  refunds?: { count: number; total: number; byMethod: { method: string; amount: number }[] };
  cash: ShiftSummary['cash'] & { refund?: number };
};
const methodLabel = (m: string) => CHECKOUT_METHOD_LABELS[m as CheckoutMethod] ?? m;

export function ShiftPrintPage() {
  const id = Number(useParams().id);
  const valid = Number.isInteger(id) && id > 0;
  const q = useQuery({
    queryKey: ['print', 'shift', id],
    queryFn: () => api.get<ShiftRecord>(`/api/shifts/${id}`),
    enabled: valid,
    refetchOnWindowFocus: false,
  });
  const design = usePublishedPrintDesign('shift', valid);
  return (
    <PrintFrame title={q.data ? `交班表 ${q.data.shiftNo}` : '交班表'} ready={!!q.data && design.loaded} error={q.error ? errorMessage(q.error) : null}>
      {q.data && <ShiftSlip s={q.data} layout={design.layout} />}
    </PrintFrame>
  );
}

function ShiftSlip({ s, layout }: { s: ShiftRecord; layout: PrintLayout | null }) {
  const session = useSession();
  // 交班盲点（8.2.30）：提交实点之前接口不给金额，不打预览
  if (s.blind) {
    return (
      <div data-testid="print-shift-blind">
        <TouchillBrandHead pill="交班表（预览）" pillVariant="outline" />
        <TouchillCallout title="交班盲点已开启">
          <p className="font-bold">店里开了交班盲点：先在交班页提交实点，再打印交班表</p>
        </TouchillCallout>
      </div>
    );
  }
  return <ShiftSlipBody s={s} tz={session.timezone} storeName={session.store.name} instance={session.instance} layout={layout} />;
}

function ShiftSlipBody({ s, tz, storeName, instance, layout }: { s: ShiftRecord; tz: string; storeName: string; instance?: string; layout: PrintLayout | null }) {
  const sum = s.summary as Summary;
  const closed = s.status === 'closed';
  const expectedCash = s.expectedCash ?? sum.cash.expected;
  const diff = closed && s.countedCash !== null && s.expectedCash !== null ? s.countedCash - s.expectedCash : null;

  const delegate = drawerDelegate(s);
  const native = (
    <>
      {!closed && <TouchillStripeBanner left="当班中，尚未交班（预览）" right="PREVIEW" />}
      <TouchillBrandHead pill={closed ? '交班表' : '交班表（预览）'} pillVariant={closed ? 'dark' : 'outline'} />

      {closed && s.countedCash !== null && (
        <div className="mb-2 border-b border-black pb-2">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <p className="text-[10px] font-bold tracking-[0.08em]">应有现金</p>
              <p className="num text-[17px] font-extrabold">{yuan(expectedCash)}</p>
            </div>
            <div className="text-right">
              <p className="text-[10px] font-bold tracking-[0.08em]">实点现金</p>
              <p className="num text-[17px] font-extrabold">{yuan(s.countedCash)}</p>
            </div>
          </div>
          <div className="mt-1.5 flex items-center justify-between border-t border-dotted border-black pt-1 text-[12px] font-extrabold">
            <span className="shrink-0">钱箱核对结论</span>
            <div className="num text-right" data-testid="print-shift-conclusion">
              {shiftCashConclusion(s).map((text) => (
                <div key={text}>{text}</div>
              ))}
            </div>
          </div>
          {shiftVoidedCounts(s, tz).map((text) => (
            <p key={text} className="mt-1 text-[10.5px]" data-testid="print-shift-voided">
              {text}
            </p>
          ))}
        </div>
      )}

      <TouchillMetaList
        rows={[
          {
            left: pair('班次', s.shiftNo, 'mono'),
            right: pair('营业日', s.businessDate, 'num'),
          },
          s.drawerName
            ? {
                left: pair('钱箱', s.drawerName),
              }
            : {
                left: pair('交班人', shiftHandBy(s)),
              },
          ...(delegate ? [{ left: pair('代交', delegate) }] : []),
          {
            left: pair('开班', stampTextOf(s.startedAt, tz), 'num'),
          },
          {
            left: pair('交班', s.endedAt ? stampTextOf(s.endedAt, tz) : '—', 'num'),
          },
        ]}
      />
      {s.drawerName && (
        <p className="border-b border-dotted border-black py-1 text-[10.5px]" data-testid="print-shift-members">
          当班：{s.members.map((m) => `${m.staffName} ${clockTextOf(m.joinedAt, tz)}${m.leftAt ? `–${clockTextOf(m.leftAt, tz)}` : ' 起'}`).join('、')}
        </p>
      )}

      <div className="mt-2">
        <Row left="备用金" right={yuan(s.openingCash)} strong />
      </div>

      <TouchillSectionTitle left={`前台结账 ${sum.checkouts.count} 张`} right={yuan(sum.checkouts.total)} />
      {sum.checkoutByMethod.length === 0 && <p className="text-[11px]">无</p>}
      <div className="space-y-0.5 text-[11px]">
        {sum.checkoutByMethod.map((m) => (
          <Row key={m.method} left={`${methodLabel(m.method)} · ${m.count} 笔`} right={yuan(m.amount)} />
        ))}
        <Row left="结账合计" right={yuan(sum.checkouts.total)} strong />
      </div>
      {sum.coupons.length > 0 && <p className="mt-0.5 text-[10.5px]">团购：{sum.coupons.map((c) => `${COUPON_PLATFORM_LABELS[c.platform]} ${c.count} 张 ${yuan(c.amount)}`).join('、')}</p>}

      <TouchillSectionTitle left={`会员充值 ${sum.recharges.count} 笔`} right={yuan(sum.recharges.paid)} />
      {sum.recharges.byMethod.length === 0 && <p className="text-[11px]">无</p>}
      <div className="space-y-0.5 text-[11px]">
        {sum.recharges.byMethod.map((m) => (
          <Row key={m.method} left={`${PAYMENT_METHOD_LABELS[m.method] ?? m.method} · ${m.count} 笔`} right={yuan(m.amount)} />
        ))}
        <Row left="充值实收" right={yuan(sum.recharges.paid)} strong />
        <Row left="赠送赠金（不是收款）" right={yuan(sum.recharges.bonus)} />
      </div>

      {(
        [
          ['print-shift-deposits', '客房、手牌押金（不算营业额）', sum.deposits],
          ['print-shift-card-deposits', '会员卡押金（不算营业额）', sum.cardDeposits],
        ] as const
      ).map(
        ([testId, title, d]) =>
          d && (
            <div key={testId} data-testid={testId}>
              <TouchillSectionTitle left={title} />
              <div className="space-y-0.5 text-[11px]">
                {d.received.map((m) => (
                  <Row key={`r-${m.method}`} left={`收 ${PAYMENT_METHOD_LABELS[m.method] ?? m.method} · ${m.count} 笔`} right={yuan(m.amount)} />
                ))}
                {d.refunded.map((m) => (
                  <Row key={`f-${m.method}`} left={`退 ${PAYMENT_METHOD_LABELS[m.method] ?? m.method} · ${m.count} 笔`} right={yuan(m.amount)} />
                ))}
              </div>
            </div>
          ),
      )}

      {sum.countCards && (
        <div data-testid="print-shift-count-cards">
          <TouchillSectionTitle left="次卡（收款，不算营业额）" />
          <div className="space-y-0.5 text-[11px]">
            {sum.countCards.sales.byMethod.map((m) => (
              <Row key={`s-${m.method}`} left={`卖 ${PAYMENT_METHOD_LABELS[m.method] ?? m.method} · ${m.count} 笔`} right={yuan(m.amount)} />
            ))}
            {sum.countCards.refunds.byMethod.map((m) => (
              <Row key={`r-${m.method}`} left={`退 ${PAYMENT_METHOD_LABELS[m.method] ?? m.method} · ${m.count} 笔`} right={yuan(m.amount)} />
            ))}
          </div>
        </div>
      )}

      <p className="mt-1.5 text-[10.5px]">
        会员工作台储值消费 {sum.walletConsumes.count} 笔 {yuan(sum.walletConsumes.total)}（不是现金）
      </p>

      {sum.byOperator && sum.byOperator.length > 0 && (
        <div data-testid="print-shift-operators">
          <TouchillSectionTitle left="各人经办（结账 / 充值）" />
          <div className="space-y-0.5 text-[11px]">
            {sum.byOperator.map((o) => (
              <Row key={o.staffId} left={`${o.staffName} · ${o.checkouts.count} 张 / ${o.recharges.count} 笔`} right={yuan(o.checkouts.total + o.recharges.paid)} />
            ))}
          </div>
        </div>
      )}

      <div className="mt-2 border-t-[1.5px] border-black pt-1.5">
        <TouchillSectionTitle left="现金明细核对" />
        <div className="space-y-0.5 text-[11px]">
          <Row left="备用金" right={yuan(sum.cash.opening)} />
          <Row left="+ 结账现金" right={yuan(sum.cash.checkout)} />
          <Row left="+ 充值现金" right={yuan(sum.cash.recharge)} />
          {!!sum.cash.refund && <Row left="− 反结账退现金" right={yuan(sum.cash.refund)} />}
          {!!sum.cash.deposit && <Row left={sum.cash.deposit > 0 ? '+ 押金现金（收 − 退）' : '− 押金现金（退 − 收）'} right={yuan(Math.abs(sum.cash.deposit))} />}
          {!!sum.cash.refundSlip && <Row left="− 退款单退现金" right={yuan(sum.cash.refundSlip)} />}
          {!!sum.cash.memberRefund && <Row left="− 储值退回的现金" right={yuan(sum.cash.memberRefund)} />}
          {!!sum.cash.scanRefund && <Row left="− 扫码线下退的现金" right={yuan(sum.cash.scanRefund)} />}
          {!!sum.cash.countCard && <Row left={sum.cash.countCard > 0 ? '+ 次卡现金（卖 − 退）' : '− 次卡现金（退 − 卖）'} right={yuan(Math.abs(sum.cash.countCard))} />}
          {!!sum.cash.cardDeposit && <Row left={sum.cash.cardDeposit > 0 ? '+ 会员卡押金现金（收 − 退）' : '− 会员卡押金现金（退 − 收）'} right={yuan(Math.abs(sum.cash.cardDeposit))} />}
          {!!sum.cash.hkd && <Row left="− 收港元折的人民币（港元另点）" right={yuan(sum.cash.hkd)} />}
        </div>
        <div className="mt-1 space-y-0.5 border-t border-black pt-1">
          <Row left="= 应有现金" right={yuan(expectedCash)} strong />
          {closed && s.countedCash !== null && (
            <>
              <Row left="实点现金" right={yuan(s.countedCash)} strong />
              <div data-testid="print-shift-diff">
                <Row left={diff === 0 ? '长短款' : diff! > 0 ? '长款' : '短款'} right={diff === 0 ? '无' : yuan(Math.abs(diff!))} big />
              </div>
              {s.expectedHkd !== null && (
                <div className="mt-1 border-t border-dotted border-black pt-1 text-[11px]" data-testid="print-shift-hkd">
                  <Row left={`港元应有（${sum.hkd?.count ?? 0} 笔）`} right={formatHkd(s.expectedHkd)} />
                  <Row left="港元实点" right={formatHkd(s.countedHkd ?? 0)} strong />
                  {(s.countedHkd ?? 0) !== s.expectedHkd && (
                    <Row left={(s.countedHkd ?? 0) > s.expectedHkd ? '港元长款' : '港元短款'} right={formatHkd(Math.abs((s.countedHkd ?? 0) - s.expectedHkd))} />
                  )}
                </div>
              )}
              {(s.expectedCash ?? 0) < 0 && (
                <p className="mt-1 text-[10.5px]" data-testid="print-shift-cross-drawer">
                  应有现金为负：反结账退的现金比本班收的多 {yuan(-(s.expectedCash ?? 0))}，这部分从别的钱箱或保险柜拿出，记成长款，与出钱那个钱箱的短款相抵。
                </p>
              )}
            </>
          )}
        </div>
      </div>

      {sum.voids.length > 0 && (
        <TouchillCallout title={`本班次反结账 ${sum.voids.length} 张${sum.refunds ? ` · 退款 ${yuan(sum.refunds.total)}` : '（提醒）'}`}>
          {sum.voids.map((v) => (
            <p key={v.checkoutNo} className="break-all">
              {v.checkoutNo} {yuan(v.amount)} · {v.reason}
              {v.voidedByName ? ` · ${v.voidedByName}反结账、从本班钱箱退` : ''}
            </p>
          ))}
          {sum.refunds ? (
            <p className="mt-1 text-[10.5px]" data-testid="print-shift-refunds">
              退款按原收款方式：{sum.refunds.byMethod.map((m) => `${methodLabel(m.method)} ${yuan(m.amount)}`).join('、')}
              。现金从本班钱箱退，已从应有现金里扣掉；扫码、银行卡、团购在商户后台原路退回。原单是别人收的款时仍算在原收款人的班次，同一钱箱合并核对时相抵；反结账时选了别人的钱箱的，退款记在那个班次。
            </p>
          ) : (
            <p className="mt-1 text-[10.5px]">原单收过的现金不计入应有现金，请核对是否已退还或已重新收取。</p>
          )}
        </TouchillCallout>
      )}

      {sum.refundSlips && (
        <div data-testid="print-shift-refund-slips">
          <TouchillCallout title={`退款单 ${sum.refundSlips.count} 张 · ${yuan(sum.refundSlips.total)}`}>
            {sum.refundSlips.list.map((r) => (
              <p key={r.refundNo} className="break-all">
                {r.refundNo}（原单 {r.checkoutNo}）{yuan(r.amount)} · {r.reason}
                {r.operatorName ? ` · ${r.operatorName}从本班钱箱退` : ''}
                {r.refs
                  .filter((x) => x.method !== 'cash')
                  .map((x) => ` · ${PAYMENT_METHOD_LABELS[x.method] ?? x.method} ${x.ref}`)
                  .join('')}
              </p>
            ))}
            <p className="mt-0.5 text-[10.5px]">现金从本班钱箱退，已从应有现金里扣掉；扫码、银行卡在商户后台原路退回。</p>
          </TouchillCallout>
        </div>
      )}

      {sum.memberRefunds && (
        <div data-testid="print-shift-member-refunds">
          <TouchillCallout title={`储值退回 ${sum.memberRefunds.count} 张 · ${yuan(sum.memberRefunds.total)}`}>
            {sum.memberRefunds.list.map((r) => (
              <p key={r.refundNo} className="break-all">
                {r.refundNo} {r.memberName} {yuan(r.amount)} · {r.reason}
                {r.operatorName ? ` · ${r.operatorName}从本班钱箱退` : ''}
              </p>
            ))}
          </TouchillCallout>
        </div>
      )}

      {s.note && (
        <TouchillCallout title="交班备注 · NOTE">
          <p className="break-all">{s.note}</p>
        </TouchillCallout>
      )}
    </>
  );

  const customValues = layout ? shiftDesignFields(s, { storeName, tz, instance }) : null;
  const useCustom = !!(customValues && canRenderCustomLayout(layout, customValues));
  return (
    <div data-testid="print-shift">
      {useCustom ? <PaperCanvas layout={layout!} values={customValues!} fallback={native} /> : native}
      <div className="mt-2 grid grid-cols-2 gap-3 border-t border-black pt-1">
        <TouchillSignRow label="交班人签字" />
        <TouchillSignRow label="接班人签字" name={s.handedToName} />
      </div>
      <PrintedAt />
    </div>
  );
}
