import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { clockTextOf, stampTextOf } from '@shared/business-date';
import type { CheckoutPreview } from '@shared/checkout';
import { previewPayable } from '@shared/checkout-payable';
import { serviceFeeText } from '@shared/table-charges';
import { ticketExtraLines, ticketPassSuffix } from '@shared/ticket-pick';
import { TAG_DEPOSIT_KIND_LABELS, TAG_DEPOSIT_METHOD_LABELS } from '@shared/tag-deposit';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { PrintedAt, PrintFrame, Row, yuan } from './PrintFrame';
import { pair, TouchillBrandHead, TouchillCallout, TouchillHero, TouchillMetaList, TouchillSectionTitle, TouchillSignRow, TouchillStripeBanner } from './TouchillSlip';

// 收银台「预付当前消费」确认单（80mm 汤崎极简高定风）：
// 顶部斜纹提醒带 + 预付金额主角 + 置顶/醒目左竖线须知卡（未离场/多退少补/离场结账开票）+ 紧凑签字栏。

export function PrepayPrintPage() {
  const params = useParams();
  const visitId = Number(params.visitId);
  const depositId = Number(params.depositId);
  const ok = Number.isInteger(visitId) && visitId > 0 && Number.isInteger(depositId) && depositId > 0;
  const q = useQuery({
    queryKey: ['print', 'prepay', visitId, depositId],
    queryFn: () => api.get<CheckoutPreview>(`/api/frontdesk/checkout-preview?ids=${visitId}`),
    enabled: ok,
    refetchOnWindowFocus: false,
  });
  const deposit = q.data?.deposits?.find((d) => d.id === depositId) ?? null;
  const error = !ok ? '没有要打的预付' : q.error ? errorMessage(q.error) : q.data && !deposit ? '这张手牌上找不到这笔预付' : null;
  return (
    <PrintFrame title="当前消费预付确认单" ready={!!deposit} error={error}>
      {q.data && deposit && <PrepaySlip d={q.data} depositId={depositId} />}
    </PrintFrame>
  );
}

function PrepaySlip({ d, depositId }: { d: CheckoutPreview; depositId: number }) {
  const session = useSession();
  const tz = session.timezone;
  const v = d.visits[0]!;
  const dep = d.deposits!.find((x) => x.id === depositId)!;
  const pay = previewPayable(d);
  const otherHeld = (d.deposits ?? []).filter((x) => x.status === 'held' && x.id !== dep.id).reduce((n, x) => n + x.amount, 0);

  return (
    <div data-testid="print-prepay">
      <TouchillStripeBanner left="预付确认 · 不是结账单" right="PREPAY" />
      <TouchillBrandHead pill="预付确认单" pillVariant="outline" />

      <TouchillHero
        leftKicker={dep.kind ? TAG_DEPOSIT_KIND_LABELS[dep.kind] : '本次预付'}
        leftMain={yuan(dep.amount)}
        leftSub={`${TAG_DEPOSIT_METHOD_LABELS[dep.method]} · 单号 ${dep.depositNo}`}
        rightKicker="手牌号"
        rightMain={v.tagCode}
        rightSub={v.memberName ? `会员 ${v.memberName}` : v.guestLabel || '散客'}
      />

      <TouchillCallout title="预付须知 · TERMS">
        <p>手牌还没离场：之后新增的消费、超时跳档的门票照常计费，离场结账时这笔预付照押金抵扣，多退少补（照原方式退）。</p>
        <p className="mt-0.5 font-bold">发票离场结账时开，按实际结账金额。</p>
        {v.ticket?.nextJumpAt && <p className="mt-0.5">门票下一次跳档：{stampTextOf(v.ticket.nextJumpAt, tz)}</p>}
      </TouchillCallout>

      <TouchillMetaList
        rows={[
          {
            left: pair('付款人：', dep.payerNote || '客人本人'),
            right: pair('收银：', dep.staffName),
          },
          {
            left: pair('手牌保管：', '在客人手上，离场时交回'),
          },
          {
            left: pair('入场：', stampTextOf(v.checkedInAt, tz), 'num'),
          },
          {
            left: pair('收款时间：', stampTextOf(dep.createdAt, tz), 'num'),
          },
          ...(dep.ref
            ? [
                {
                  left: pair('收款备注：', dep.ref),
                },
              ]
            : []),
        ]}
      />

      <TouchillSectionTitle left="当前已发生消费" right={`计价 ${clockTextOf(d.pricedAt, tz)}`} />
      <div className="space-y-0.5 text-[11px]">
        {v.lines.map((l) => (
          <Row key={l.id} left={`${l.name} × ${l.quantity}`} right={yuan(l.amount)} />
        ))}
        {v.ticket && <Row left={`门票 · ${v.ticket.name}（${v.ticket.tierLabel}）${ticketPassSuffix(v.ticket)}`} right={yuan(v.ticket.amount)} />}
        {ticketExtraLines(v.ticket).map((e) => (
          <Row key={e.kind} left={e.name} right={yuan(e.amount)} />
        ))}
        {pay.lineDiscount > 0 && <Row left="单项打折" right={`−${yuan(pay.lineDiscount)}`} />}
        {pay.groupBuy > 0 && <Row left="团购券" right={`−${yuan(pay.groupBuy)}`} />}
        {pay.adjustment > 0 && <Row left="整单调整" right={`−${yuan(pay.adjustment)}`} />}
        {pay.memberDiscount > 0 && <Row left="会员折扣" right={`−${yuan(pay.memberDiscount)}`} />}
        {pay.serviceFee > 0 && <Row left={`${serviceFeeText(d.serviceFeeBp ?? 0)}（基数 ${yuan(pay.serviceFeeBase)}）`} right={yuan(pay.serviceFee)} />}
        {pay.roundOff > 0 && <Row left="自动抹零" right={`−${yuan(pay.roundOff)}`} />}
      </div>
      <div className="mt-1.5 space-y-0.5 border-t border-black pt-1.5">
        <Row left="此刻应付" right={yuan(pay.payable)} strong />
        {otherHeld > 0 && <Row left="之前已预付 / 押金" right={`−${yuan(otherHeld)}`} />}
        <Row left={dep.kind ? TAG_DEPOSIT_KIND_LABELS[dep.kind] : '预付'} right={yuan(dep.amount)} big />
      </div>

      <TouchillSignRow label="客人签字" />
      <PrintedAt />
    </div>
  );
}
