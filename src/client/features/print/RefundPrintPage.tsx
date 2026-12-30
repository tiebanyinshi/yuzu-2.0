import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { stampTextOf } from '@shared/business-date';
import type { RefundDetail } from '@shared/checkout';
import { PAYMENT_METHOD_LABELS } from '@shared/labels';
import type { PrintLayout } from '@shared/print-design';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { PaperCanvas } from '../print-design/PaperCanvas';
import { PrintedAt, PrintFrame, Row, yuan } from './PrintFrame';
import { canRenderCustomLayout, refundDesignFields, usePublishedPrintDesign } from './printDesignFields';
import { pair, TouchillBrandHead, TouchillCallout, TouchillCenterHero, TouchillDarkBanner, TouchillMetaList, TouchillSectionTitle, TouchillSignRow } from './TouchillSlip';

// 80mm 退款凭条（汤崎极简高定风）：同厨房退菜单的全宽圆角黑顶横幅 + 醒目退款总额 + 紧凑双签。

export function RefundPrintPage() {
  const id = Number(useParams().id);
  const valid = Number.isInteger(id) && id > 0;
  const q = useQuery({
    queryKey: ['print', 'refund', id],
    queryFn: () => api.get<RefundDetail>(`/api/frontdesk/refunds/${id}`),
    enabled: valid,
    refetchOnWindowFocus: false,
  });
  const design = usePublishedPrintDesign('refund', valid);
  return (
    <PrintFrame title={q.data ? `退款单 ${q.data.refundNo}` : '退款单'} ready={!!q.data && design.loaded} error={q.error ? errorMessage(q.error) : null}>
      {q.data && <RefundSlip d={q.data} layout={design.layout} />}
    </PrintFrame>
  );
}

function RefundSlip({ d, layout }: { d: RefundDetail; layout: PrintLayout | null }) {
  const session = useSession();
  const tz = session.timezone;
  const native = (
    <>
      <TouchillDarkBanner title="退 款 单" code="REFUND" />
      <TouchillBrandHead pill={d.status === 'voided' ? '已作废' : '退款凭条'} pillVariant="outline" />

      {d.status === 'voided' && (
        <div className="mb-2 border-2 border-black px-2 py-1.5 text-center" data-testid="print-refund-voided">
          <p className="text-[14px] font-extrabold">已作废（本单不算）</p>
          <p className="text-[11px]">
            {d.voidedByName} {d.voidedAt ? stampTextOf(d.voidedAt, tz) : ''}
          </p>
          <p className="text-[11px] break-all">原因：{d.voidReason}</p>
        </div>
      )}

      <TouchillCenterHero
        kicker="退款合计 · TOTAL REFUND"
        main={`−${yuan(d.amount)}`}
        sub={
          <span className="font-mono text-[10.5px]">
            单号 {d.refundNo} · 原单 {d.checkoutNo}
          </span>
        }
      />

      <TouchillMetaList
        rows={[
          {
            left: pair('原结账单', d.checkoutNo, 'mono'),
            right: pair('营业日', d.businessDate, 'num'),
          },
          {
            left: pair('退款时间', stampTextOf(d.createdAt, tz), 'num'),
            right: pair('经办', d.operatorName),
          },
          ...(d.tagCodes.length > 0 || d.tableNames.length > 0
            ? [
                {
                  left: (
                    <>
                      {d.tableNames.length ? '桌台' : '手牌'} <b>{[...d.tagCodes, ...d.tableNames].join('、')}</b>
                    </>
                  ),
                },
              ]
            : []),
        ]}
      />

      <TouchillSectionTitle left="退的项目" right={`${d.items.length} 项`} />
      <div className="divide-y divide-dotted divide-black border-b border-black">
        {d.items.map((i) => (
          <div key={`${i.category}-${i.name}`} className="py-1.5">
            <Row left={i.name} right={yuan(i.amount)} strong />
            <p className="text-[10.5px]">
              {i.category} · {i.quantity > 0 ? `退 ${i.quantity} 份` : '只退钱、不退份数'}
            </p>
          </div>
        ))}
      </div>
      <div className="mt-1.5">
        <Row left="退款合计" right={yuan(d.amount)} big />
      </div>

      <TouchillSectionTitle left="退款方式" />
      <div className="space-y-1 border-b border-black pb-2">
        {d.payments.map((p) => (
          <div key={p.method}>
            <Row left={PAYMENT_METHOD_LABELS[p.method]} right={yuan(p.amount)} strong />
            {p.ref && <p className="pl-2 text-[10.5px] break-all">{p.method === 'other' ? p.ref : `退款单号 ${p.ref}`}</p>}
            {p.method === 'cash' && d.shift && (
              <p className="pl-2 text-[10.5px]">
                从 {d.shift.drawerName ?? `${d.shift.staffName} 的钱箱`}退（班次 {d.shift.shiftNo}）
              </p>
            )}
          </div>
        ))}
      </div>

      <TouchillCallout title="退款原因 · REASON">
        <p className="break-all">{d.reason}</p>
      </TouchillCallout>
    </>
  );

  const customValues = layout ? refundDesignFields(d, { storeName: session.store.name, tz, instance: session.instance }) : null;
  const useCustom = !!(customValues && canRenderCustomLayout(layout, customValues));
  return (
    <div data-testid="print-refund">
      {useCustom ? <PaperCanvas layout={layout!} values={customValues!} fallback={native} /> : native}
      <div className="mt-2 grid grid-cols-2 gap-3">
        <TouchillSignRow label="客人签字" />
        <TouchillSignRow label="经办签字" name={d.operatorName} />
      </div>
      <PrintedAt />
    </div>
  );
}
