import { useQuery } from '@tanstack/react-query';
import { useParams, useSearchParams } from 'react-router';
import type { CheckoutPreview } from '@shared/checkout';
import { previewPayable } from '@shared/checkout-payable';
import { prebillLineView, prebillTicketView } from '@shared/print';
import { serviceFeeText } from '@shared/table-charges';
import { ticketExtraLines, ticketPassSuffix } from '@shared/ticket-pick';
import { api, errorMessage } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { PrintedAt, PrintFrame, Row, Rule, SlipHeader, stamp, yuan } from './PrintFrame';

// 收银台「打单」（8.1.44《前台系统开发》第 9 条，docs/V8144_CASHIER.md）：80mm 预结单——几张手牌的已挂明细与按此刻估算的门票、
// 合计。只读：不收款、不扣会员余额、不释放手牌；数据就是结账对话框用的同一个核对接口（按打单这一刻计价），结账时按结账那一刻重算。
// 结账时会自动带上的优惠（登记的团购券、整单调整、省得最多的会员折扣）照收银台的应收扣掉，服务费按扣完以后算（店主 2026-12-07 CX03、
// CX05 写基数，@shared/checkout-payable）；店内券、次卡在结账时选，预结单上不扣，写明「以结账为准」。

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
    queryFn: () => api.get<CheckoutPreview>(useRoomScoped ? `/api/room-center/rooms/${encodeURIComponent(room)}/guests/${ids[0]}/prebill` : `/api/frontdesk/checkout-preview?ids=${ids.join(',')}`),
    enabled: ids.length > 0,
    refetchOnWindowFocus: false,
  });
  return (
    <PrintFrame title="预结单" ready={!!q.data} error={ids.length === 0 ? '没有要打的手牌' : q.error ? errorMessage(q.error) : null}>
      {q.data && <PrebillSlip d={q.data} />}
    </PrintFrame>
  );
}

function PrebillSlip({ d }: { d: CheckoutPreview }) {
  const session = useSession();
  const tz = session.timezone;
  // 单项打折、会自动带上的优惠、折后的服务费与自动抹零（门店需求 1205-18）：与收银台没另选券、次卡时的应收同一个算法
  const pay = previewPayable(d);
  const noTicket = d.visits.some((v) => v.needsTicket);
  // 团队套餐按成交价收（店主 2026-12-11 TD7）：套餐内抵掉的单列，不算进「单项打折」
  const dealCovered = d.visits.reduce((s, v) => s + (v.deal?.coveredTotal ?? 0), 0);
  return (
    <div data-testid="print-prebill">
      <SlipHeader title="预结单" />
      <p className="text-center font-bold">（不是结账单，未收款）</p>
      <Row left="手牌" right={d.visits.map((v) => v.tagCode).join('、')} />
      <Row left="计价时刻" right={stamp(d.pricedAt, tz)} />
      <Row left="收银" right={session.staff.displayName} />
      <Rule />
      {d.visits.map((v, i) => (
        <section key={v.visitId}>
          {i > 0 && <Rule />}
          <Row left={<span className="text-[13px] font-bold">手牌 {v.tagCode}</span>} right={v.memberName ? `会员 ${v.memberName}` : v.guestLabel || '散客'} />
          <p>入场 {stamp(v.checkedInAt, tz)}</p>
          <div className="mt-1 space-y-0.5">
            {v.lines.map((l) => {
              const view = prebillLineView(l);
              return (
                <div key={l.id}>
                  <Row
                    left={
                      <>
                        {lineMark(view.mark)}
                        {`${l.name} × ${l.quantity}${l.dealCovered ? (l.dealCovered < l.amount ? '（部分套餐内）' : '（套餐内）') : ''}`}
                      </>
                    }
                    right={yuan(view.amount)}
                  />
                  {lineDetail(view.detail)}
                </div>
              );
            })}
            {v.ticket ? <TicketRow t={v.ticket} /> : <Row left="门票（还没选票种，结账时选）" right="—" />}
            {ticketExtraLines(v.ticket).map((e) => (
              <Row key={e.kind} left={e.name} right={yuan(e.amount)} />
            ))}
            {v.deal && <Row left="团队套餐（1 份，含服务费）" right={yuan(v.deal.price)} />}
            {v.deal && v.deal.shortfall > 0 && <Row left="团队套餐保底差额" right={yuan(v.deal.shortfall)} />}
          </div>
          <Row left="小计" right={yuan(v.amount)} strong />
        </section>
      ))}
      <Rule double />
      <Row left="消费合计" right={yuan(d.totalAmount)} big />
      {dealCovered > 0 && <Row left="团队套餐内抵扣" right={`−${yuan(dealCovered)}`} />}
      {pay.lineDiscount - dealCovered > 0 && <Row left="单项打折" right={`−${yuan(pay.lineDiscount - dealCovered)}`} />}
      {pay.groupBuy > 0 && <Row left="团购券" right={`−${yuan(pay.groupBuy)}`} />}
      {pay.adjustment > 0 && <Row left="整单调整" right={`−${yuan(pay.adjustment)}`} />}
      {pay.memberDiscount > 0 && <Row left="会员折扣" right={`−${yuan(pay.memberDiscount)}`} />}
      {pay.serviceFee > 0 && <Row left={`${serviceFeeText(d.serviceFeeBp ?? 0)}（基数 ${yuan(pay.serviceFeeBase)}）`} right={yuan(pay.serviceFee)} />}
      {!noTicket && pay.roundOff > 0 && <Row left="自动抹零" right={`−${yuan(pay.roundOff)}`} />}
      <Row left="应付" right={yuan(noTicket ? pay.payable + pay.roundOff : pay.payable)} strong />
      <p className="mt-1">门票按打单这一刻的在店时长（与吃了哪几餐）估算，结账时按结账那一刻重新计算；服务费按优惠都扣完以后算；店内券、次卡与另给的优惠在结账时扣，以结账单为准。</p>
      <PrintedAt />
    </div>
  );
}

// 预结单的明细与门票那一行照结账单写（店主 2026-12-14「按你推荐」）：打了折的名称前标【赠】/【折】、右边写实收、下面写「原价 · 实收」；
// 小计、消费合计照旧是原价合计，折掉的在下面「单项打折」里扣（与结账单「应收合计」再扣优惠同一个写法）
function lineMark(m: '【赠】' | '【折】' | null) {
  return m && <span data-testid="print-line-mark">{m}</span>;
}

function lineDetail(detail: string | null) {
  return (
    detail && (
      <p className="pl-3 text-[11px]" data-testid="print-line-final">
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
      />
      {lineDetail(view.detail)}
      {view.note && (
        <p className="pl-3 text-[11px]" data-testid="print-massage-gift">
          {view.note}
        </p>
      )}
    </div>
  );
}
