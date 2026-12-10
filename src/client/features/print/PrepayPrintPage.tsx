import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import type { CheckoutPreview } from '@shared/checkout';
import { previewPayable } from '@shared/checkout-payable';
import { serviceFeeText } from '@shared/table-charges';
import { ticketExtraLines, ticketPassSuffix } from '@shared/ticket-pick';
import { TAG_DEPOSIT_KIND_LABELS, TAG_DEPOSIT_METHOD_LABELS } from '@shared/tag-deposit';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { PrintedAt, PrintFrame, Row, Rule, SignLine, SlipHeader, stamp, yuan } from './PrintFrame';

// 收银台「预付当前消费」收完打的 80mm 确认单（8.3.28，店主 2026-12-03《发卡台与收银台优化 PRD》I05、D1；docs/CASHIER_V8326.md 第 9 节）：
// 这张手牌此刻的明细、门票、这笔预付（单号、方式、谁付的），写明「手牌没离场，之后新增的与超时门票照常计费」，留客人签字。
// 只读：数据是结账核对接口（按打单这一刻计价，带这次来访的押金 / 预付），不收款、不改账。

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
  // 此刻结要付多少：与预付建议同一个算法（CX06：团购券、整单调整、会员折扣扣过，服务费按扣完以后算）
  const pay = previewPayable(d);
  const otherHeld = (d.deposits ?? []).filter((x) => x.status === 'held' && x.id !== dep.id).reduce((n, x) => n + x.amount, 0);
  return (
    <div data-testid="print-prepay">
      <SlipHeader title="当前消费预付确认单" />
      <p className="text-center font-bold">（预付，不是结账单）</p>
      <Row left="手牌" right={v.tagCode} />
      <Row left="客人" right={v.memberName ? `会员 ${v.memberName}` : v.guestLabel || '散客'} />
      <Row left="入场" right={stamp(v.checkedInAt, tz)} />
      <Row left="计价时刻" right={stamp(d.pricedAt, tz)} />
      <Rule />
      <div className="space-y-0.5">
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
        <Row left="此刻应付" right={yuan(pay.payable)} strong />
        {otherHeld > 0 && <Row left="之前已预付 / 押金" right={`−${yuan(otherHeld)}`} />}
      </div>
      <Rule />
      <Row left={dep.kind ? TAG_DEPOSIT_KIND_LABELS[dep.kind] : '预付'} right={yuan(dep.amount)} big />
      <Row left="单号" right={dep.depositNo} />
      <Row left="方式" right={TAG_DEPOSIT_METHOD_LABELS[dep.method]} />
      {dep.ref && <Row left="收款备注" right={dep.ref} />}
      {/* 付款人、手牌在哪、发票什么时候开（收银台改版 CX07）：没写付款人的就是客人本人 */}
      <Row left="付款人" right={dep.payerNote || '客人本人'} />
      <Row left="手牌保管" right="在客人手上，离场时交回" />
      <Row left="收款时间" right={stamp(dep.createdAt, tz)} />
      <Row left="收银" right={dep.staffName} />
      <Rule double />
      <p className="mt-1">手牌还没离场：之后新增的消费、超时跳档的门票照常计费，离场结账时这笔预付照押金抵扣，多退少补（照原方式退）。</p>
      <p className="mt-1 font-bold">发票离场结账时开，按实际结账金额。</p>
      {v.ticket?.nextJumpAt && <p className="mt-1">门票下一次跳档：{stamp(v.ticket.nextJumpAt, tz)}</p>}
      <SignLine label="客人签字" />
      <PrintedAt />
    </div>
  );
}
