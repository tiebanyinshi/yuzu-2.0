import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { stampTextOf } from '@shared/business-date';
import { PAYMENT_METHOD_LABELS } from '@shared/labels';
import { lotRefundGap, refundBonusDeducted } from '@shared/lot-refunds';
import type { MemberRefundDetail } from '@shared/member-refunds';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { PrintedAt, PrintFrame, Row, yuan } from './PrintFrame';
import { pair, TouchillBrandHead, TouchillCallout, TouchillCenterHero, TouchillDarkBanner, TouchillMetaList, TouchillSectionTitle, TouchillSignRow } from './TouchillSlip';

// 80mm 退储值单（docs/WALLET_LOTS.md 第 5 节）：充了多少、花了多少、退多少、作废多少赠金，客人与经办签字。老办法退的没有逐笔明细，只写合计。

export function MemberRefundPrintPage() {
  const id = Number(useParams().id);
  const q = useQuery({
    queryKey: ['print', 'member-refund', id],
    queryFn: () => api.get<MemberRefundDetail>(`/api/member-refunds/${id}`),
    enabled: Number.isInteger(id) && id > 0,
    refetchOnWindowFocus: false,
  });
  return (
    <PrintFrame title={q.data ? `退储值单 ${q.data.refundNo}` : '退储值单'} ready={!!q.data} error={q.error ? errorMessage(q.error) : null}>
      {q.data && <Slip d={q.data} />}
    </PrintFrame>
  );
}

function Slip({ d }: { d: MemberRefundDetail }) {
  const tz = useSession().timezone;
  return (
    <div data-testid="print-member-refund">
      <TouchillDarkBanner title="退 储 值 单" code="REFUND" />
      <TouchillBrandHead pill="退款凭条" pillVariant="outline" />
      <TouchillCenterHero kicker="退给客人 · TOTAL REFUND" main={yuan(d.principal)} sub={<span className="font-mono text-[10.5px]">单号 {d.refundNo}</span>} />
      <TouchillMetaList
        rows={[
          { left: pair('会员', d.memberName), right: pair('会员号', d.memberNo, 'mono') },
          { left: pair('退款时间', stampTextOf(d.createdAt, tz), 'num'), right: pair('营业日', d.businessDate, 'num') },
          { left: pair('经办', d.operatorName), right: pair('批准', d.approverName) },
        ]}
      />
      {(d.lots ?? [])
        .map((l) => ({ ...l, ...lotRefundGap(l, refundBonusDeducted(d)) }))
        .map((l) => (
          <div key={`${l.docNo}-${l.date}`}>
            <TouchillSectionTitle left={l.docNo} right={l.date} />
            <div className="border-b border-black pb-1.5">
              <Row left="充了" right={yuan(l.paid)} />
              <Row left="花了" right={yuan(l.spent)} />
              {l.bonusKept > 0 && <Row left="花掉的赠金不扣，加回" right={yuan(l.bonusKept)} />}
              {l.clawback > 0 && <Row left="扣回已享受的折扣" right={`-${yuan(l.clawback)}`} />}
              <Row left="退" right={yuan(l.out)} strong />
            </div>
          </div>
        ))}
      <TouchillSectionTitle left="怎么退的" />
      <div className="space-y-1 border-b border-black pb-2">
        {d.lines.map((l) => (
          <div key={`${l.source}-${l.id}`}>
            <Row left={PAYMENT_METHOD_LABELS[l.method]} right={yuan(l.amount)} strong />
            {(l.ref || l.route === 'mp_auto') && <p className="pl-2 text-[10.5px] break-all">{l.route === 'mp_auto' ? '原路退回到付款的微信' : l.method === 'other' ? l.ref : `退款单号 ${l.ref}`}</p>}
          </div>
        ))}
      </div>
      <div className="mt-1.5 space-y-0.5">
        <Row left="退款合计" right={yuan(d.principal)} big />
        {d.bonus > 0 && <Row left="作废的赠金" right={yuan(d.bonus)} />}
      </div>
      <TouchillCallout title="退款原因 · REASON">
        <p className="break-all">{d.reason}</p>
      </TouchillCallout>
      <div className="mt-2 grid grid-cols-2 gap-3">
        <TouchillSignRow label="客人签字" />
        <TouchillSignRow label="经办签字" name={d.operatorName} />
      </div>
      <PrintedAt />
    </div>
  );
}
