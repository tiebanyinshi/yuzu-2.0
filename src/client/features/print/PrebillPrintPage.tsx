import { useQuery } from '@tanstack/react-query';
import { useParams, useSearchParams } from 'react-router';
import { stampTextOf } from '@shared/business-date';
import type { CheckoutPreview } from '@shared/checkout';
import { previewPayable } from '@shared/checkout-payable';
import type { PrintLayout } from '@shared/print-design';
import { prebillLineView, prebillTicketView } from '@shared/print';
import { serviceFeeText } from '@shared/table-charges';
import { ticketExtraLines, ticketPassSuffix } from '@shared/ticket-pick';
import { api, errorMessage } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { fetchCheckoutPreview } from '../frontdesk/queries';
import { PaperCanvas } from '../print-design/PaperCanvas';
import { PrintedAt, PrintFrame, Row, yuan } from './PrintFrame';
import { canRenderCustomLayout, prebillDesignFields, usePublishedPrintDesign } from './printDesignFields';
import { pair, TouchillBrandHead, TouchillCallout, TouchillChip, TouchillHero, TouchillMetaList, TouchillStripeBanner } from './TouchillSlip';

// 收银台「打单」（8.1.44《前台系统开发》第 9 条）：80mm 预结单（汤崎极简高定风）——
// 顶部 45° 斜纹带与细框「预结单」胶囊一眼区分已结清结账单；只读不收款、不扣余额、不释牌。

export function PrebillPrintPage() {
  const can = useCan();
  const [params] = useSearchParams();
  const room = params.get('room')?.trim() ?? '';
  const ids = (useParams().ids ?? '')
    .split(',')
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
  const useRoomScoped = !can('frontdesk.read') && !!room && ids.length === 1;
  const q = useQuery({
    queryKey: ['print', 'prebill', ids.join(','), useRoomScoped ? room : ''],
    queryFn: () => (useRoomScoped ? api.get<CheckoutPreview>(`/api/room-center/rooms/${encodeURIComponent(room)}/guests/${ids[0]}/prebill`) : fetchCheckoutPreview(ids)),
    enabled: ids.length > 0,
    refetchOnWindowFocus: false,
  });
  const design = usePublishedPrintDesign('prebill', ids.length > 0);
  return (
    <PrintFrame title="预结单" ready={!!q.data && design.loaded} error={ids.length === 0 ? '没有要打的手牌' : q.error ? errorMessage(q.error) : null}>
      {q.data && <PrebillSlip d={q.data} layout={design.layout} />}
    </PrintFrame>
  );
}

function PrebillSlip({ d, layout }: { d: CheckoutPreview; layout: PrintLayout | null }) {
  const session = useSession();
  const tz = session.timezone;
  const pay = previewPayable(d);
  const noTicket = d.visits.some((v) => v.needsTicket);
  const dealCovered = d.visits.reduce((s, v) => s + (v.deal?.coveredTotal ?? 0), 0);
  const due = noTicket ? pay.payable + pay.roundOff : pay.payable;

  const native = (
    <>
      <TouchillStripeBanner left="预结单 · 不是结账单，未收款" right="PRE-BILL" />
      <TouchillBrandHead pill="预结单" pillVariant="outline" />

      <TouchillHero
        leftKicker="预估应付 · ESTIMATED"
        leftMain={yuan(due)}
        leftSub={`消费原价合计 ${yuan(d.totalAmount)}`}
        rightKicker="手牌"
        rightMain={d.visits.map((v) => v.tagCode).join('、')}
        rightSub={`收银 ${session.staff.displayName}`}
      />

      <TouchillMetaList
        rows={[
          {
            left: pair('计价时刻', stampTextOf(d.pricedAt, tz), 'num'),
            right: (
              <>
                共 <b>{d.visits.length}</b> 张手牌
              </>
            ),
          },
        ]}
      />

      {d.visits.map((v, i) => (
        <section key={v.visitId} className={i > 0 ? 'mt-2.5 border-t border-dashed border-black pt-2' : 'mt-2'}>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[13px] font-extrabold">手牌 {v.tagCode}</span>
            <span className="truncate text-[11px] font-semibold">{v.memberName ? `会员 ${v.memberName}` : v.guestLabel || '散客'}</span>
          </div>
          <p className="mt-0.5 text-[10.5px]">入场 {stampTextOf(v.checkedInAt, tz)}</p>

          <div className="mt-1.5 divide-y divide-dotted divide-black border-t border-black">
            {v.lines.map((l) => {
              const view = prebillLineView(l);
              return (
                <div key={l.id} className="py-1">
                  <Row
                    left={
                      <>
                        {lineMark(view.mark)}
                        {`${l.name} × ${l.quantity}${l.dealCovered ? (l.dealCovered < l.amount ? '（部分套餐内）' : '（套餐内）') : ''}`}
                      </>
                    }
                    right={yuan(view.amount)}
                    strong
                  />
                  {lineDetail(view.detail)}
                </div>
              );
            })}
            <div className="py-1">{v.ticket ? <TicketRow t={v.ticket} /> : <Row left="门票（还没选票种，结账时选）" right="—" />}</div>
            {ticketExtraLines(v.ticket).map((e) => (
              <div key={e.kind} className="py-1">
                <Row left={e.name} right={yuan(e.amount)} />
              </div>
            ))}
            {v.deal && (
              <div className="py-1">
                <Row left="团队套餐（1 份，含服务费）" right={yuan(v.deal.price)} />
              </div>
            )}
            {v.deal && v.deal.shortfall > 0 && (
              <div className="py-1">
                <Row left="团队套餐保底差额" right={yuan(v.deal.shortfall)} />
              </div>
            )}
          </div>
          <div className="border-t border-black pt-1">
            <Row left="小计" right={yuan(v.amount)} strong />
          </div>
        </section>
      ))}

      <div className="mt-2.5 space-y-0.5 border-t-[1.5px] border-black pt-2">
        <Row left="消费合计" right={yuan(d.totalAmount)} strong />
        {dealCovered > 0 && <Row left="团队套餐内抵扣" right={`−${yuan(dealCovered)}`} />}
        {pay.lineDiscount - dealCovered > 0 && <Row left="单项打折" right={`−${yuan(pay.lineDiscount - dealCovered)}`} />}
        {pay.groupBuy > 0 && <Row left="团购券" right={`−${yuan(pay.groupBuy)}`} />}
        {pay.adjustment > 0 && <Row left="整单调整" right={`−${yuan(pay.adjustment)}`} />}
        {pay.memberDiscount > 0 && <Row left="会员折扣" right={`−${yuan(pay.memberDiscount)}`} />}
        {pay.serviceFee > 0 && <Row left={`${serviceFeeText(d.serviceFeeBp ?? 0)}（基数 ${yuan(pay.serviceFeeBase)}）`} right={yuan(pay.serviceFee)} />}
        {!noTicket && pay.roundOff > 0 && <Row left="自动抹零" right={`−${yuan(pay.roundOff)}`} />}
        <div className="border-t border-black pt-1">
          <Row left="应付" right={yuan(due)} big />
        </div>
      </div>

      <TouchillCallout title="预结说明 · NOTICE">
        <p>门票按打单这一刻的在店时长（与吃了哪几餐）估算，结账时按结账那一刻重新计算；服务费按优惠都扣完以后算；店内券、次卡与另给的优惠在结账时扣，以结账单为准。</p>
      </TouchillCallout>
    </>
  );

  const customValues = layout ? prebillDesignFields(d, { storeName: session.store.name, staffName: session.staff.displayName, tz, instance: session.instance }) : null;
  const useCustom = !!(customValues && canRenderCustomLayout(layout, customValues));
  return (
    <div data-testid="print-prebill">
      {useCustom ? <PaperCanvas layout={layout!} values={customValues!} fallback={native} /> : native}
      <PrintedAt />
    </div>
  );
}

function lineMark(m: '【赠】' | '【折】' | null) {
  return (
    m && (
      <span data-testid="print-line-mark">
        <TouchillChip variant={m === '【赠】' ? 'dark' : 'outline'}>{m}</TouchillChip>
      </span>
    )
  );
}

function lineDetail(detail: string | null) {
  return (
    detail && (
      <p className="pl-2 text-[10.5px]" data-testid="print-line-final">
        {detail}
      </p>
    )
  );
}

function TicketRow({ t }: { t: NonNullable<CheckoutPreview['visits'][number]['ticket']> }) {
  const view = prebillTicketView(t);
  return (
    <div>
      <Row
        left={
          <>
            {lineMark(view.mark)}
            {`门票 · ${t.name}（${t.tierLabel}）${ticketPassSuffix(t)}`}
          </>
        }
        right={yuan(view.amount)}
        strong
      />
      {lineDetail(view.detail)}
      {view.note && (
        <p className="pl-2 text-[10.5px]" data-testid="print-massage-gift">
          {view.note}
        </p>
      )}
    </div>
  );
}
