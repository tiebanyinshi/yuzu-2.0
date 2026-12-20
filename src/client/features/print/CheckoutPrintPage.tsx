import { PaperCanvas } from '../print-design/PaperCanvas';
import { rectangles } from '@shared/print-painter';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { CHECKOUT_METHOD_LABELS, COUPON_PLATFORM_LABELS, PERK_MARKS, perkOperatorsText, perksTotal, perkTitle, ticketTierLabel } from '@shared/checkout';
import { minutesText } from '@shared/benefits';
import { checkoutLineView, receiptPaid, type CheckoutPrint } from '@shared/print';
import { useLocalPrint } from './localPrint';
import { TouchillLogo } from './TouchillLabel';
import { api, errorMessage } from '../../lib/api';
import { QrCode } from '../../components/QrCode';
import { useSession } from '../../lib/session';
import { PrintedAt, PrintFrame, Row, Rule, SignLine, SlipHeader, stamp, yuan } from './PrintFrame';

// 80mm 结账单：所结手牌的项目明细与门票段数、各收款方式、储值扣前扣后余额、客人签字栏。

/** 资金轨 R1.2 起「优惠 / 免单」记下当场授权的人（原因记在收款备注）；之前的版本没有这一项 */
const approverOf = (p: CheckoutPrint['payments'][number]) => (p as { approvedByName?: string | null }).approvedByName ?? null;

/** 单项打折那一行前面的【赠】/【折】（与小票同一个写法，checkoutLineView）；团队套餐照旧在名称后写「（套餐内）」 */
const mark = (l: CheckoutPrint['bills'][number]['lines'][number]) => {
  const m = checkoutLineView(l).mark;
  return m ? <span data-testid="print-line-mark">{m}</span> : null;
};

export function CheckoutPrintPage() {
  const id = Number(useParams().id);
  const q = useQuery({
    queryKey: ['print', 'checkout', id],
    queryFn: () => api.get<CheckoutPrint>(`/api/print/checkouts/${id}`),
    enabled: Number.isInteger(id) && id > 0,
    refetchOnWindowFocus: false,
  });
  return (
    <PrintFrame title={q.data ? `结账单 ${q.data.checkoutNo}` : '结账单'} ready={!!q.data} error={q.error ? errorMessage(q.error) : null}>
      {q.data && <CheckoutSlip d={q.data} />}
    </PrintFrame>
  );
}

function CheckoutSlip({ d }: { d: CheckoutPrint }) {
  const session = useSession();
  const tz = session.timezone;
  const { touchill } = useLocalPrint();
  const paid = receiptPaid(d);
  // 优惠与赠送（8.1.15）单独一栏、写明经办人；「收款」只列真收的钱与预付抵扣
  const perkPayments = new Set(d.perks.map((k) => k.paymentId));
  const tenders = d.payments.filter((p) => !perkPayments.has(p.id));
  const saved = perksTotal(d.perks);
  const native = (
    <>
      {touchill && <TouchillLogo />}
      <SlipHeader title="结账单" />
      {touchill && <Rule double />}
      <Row left="单号" right={d.checkoutNo} />
      <Row left="营业日" right={d.businessDate} />
      <Row left="结账时间" right={stamp(d.createdAt, tz)} />
      <Row left="收银" right={d.operatorName} />
      {d.backfill && (
        <p className="mt-1 border border-black px-1.5 py-0.5 text-center" data-testid="print-backfill">
          补录 · 纸质单 {d.backfill.slipNo}（{d.backfill.enteredByName} {stamp(d.backfill.enteredAt, tz)} 补录）
        </p>
      )}
      {d.status === 'voided' && (
        <div className="mt-1.5 border-2 border-black px-1.5 py-1 text-center" data-testid="print-voided">
          <p className="text-[14px] font-bold">已反结账（本单作废）</p>
          <p>
            {d.voidedByName} {d.voidedAt ? stamp(d.voidedAt, tz) : ''}
          </p>
          <p className="break-all">原因：{d.voidReason}</p>
        </div>
      )}
      <Rule />
      {d.bills.map((b, i) => (
        <section key={b.billId}>
          {i > 0 && <Rule />}
          <Row
            left={<span className="text-[13px] font-bold">{b.tableName !== null ? `桌台 ${b.tableName}` : `手牌 ${b.tagCode}`}</span>}
            right={b.memberName ? `会员 ${b.memberName}` : b.guestLabel || '散客'}
          />
          <p>
            {b.tableName !== null ? `用餐 ${b.guests} 人 · ` : '在店 '}
            {Math.floor(b.stayMinutes / 60)} 小时 {b.stayMinutes % 60} 分{b.ticketAmount === 0 && b.ticketSegments !== null && ` · ${b.ticketName}（${ticketTierLabel(b.ticketSegments)}，免票）`}
            {b.ticketExtensionMinutes > 0 && ` · 会员浴票延迟 ${minutesText(b.ticketExtensionMinutes)}`}
          </p>
          <div className="mt-1 space-y-0.5">
            {touchill && b.lines.length > 0 && (
              <div className="grid grid-cols-[1fr_3em_6em] border-y border-black py-1 font-bold">
                <span>品名</span>
                <span className="text-center">数量</span>
                <span className="text-right">金额（元）</span>
              </div>
            )}
            {b.lines.map((l, j) => (
              <div key={j}>
                {touchill ? (
                  <div className="grid grid-cols-[1fr_3em_6em] py-0.5 font-bold">
                    <span className="break-all">
                      {mark(l)}
                      {l.name}
                      {l.lineDiscount?.rule === 'group_package' ? (l.lineDiscount.finalAmount === 0 ? '（套餐内）' : '（部分套餐内）') : ''}
                      {l.perks.length > 0 && <span data-testid="print-line-perk">[{l.perks.map((kind) => PERK_MARKS[kind]).join('')}]</span>}
                    </span>
                    <span className="text-center">{l.quantity}</span>
                    <span className="text-right break-all">{yuan(checkoutLineView(l).amount)}</span>
                  </div>
                ) : (
                  <Row
                    left={
                      <>
                        {mark(l)}
                        {l.name}
                        {l.lineDiscount?.rule === 'group_package' && (l.lineDiscount.finalAmount === 0 ? '（套餐内）' : '（部分套餐内）')}
                        {l.perks.length > 0 && (
                          <span className="ml-1 font-bold" data-testid="print-line-perk">
                            [{l.perks.map((k) => PERK_MARKS[k]).join('')}]
                          </span>
                        )}
                      </>
                    }
                    right={yuan(checkoutLineView(l).amount)}
                  />
                )}
                {/* 原价、实收：品牌版与通用版都写（店主 2026-12-14 验收：通用版缺赠饮行的实收），与小票一样 */}
                {checkoutLineView(l).detail && (
                  <p className={touchill ? undefined : 'pl-3 text-[11px]'} data-testid="print-line-final">
                    {checkoutLineView(l).detail}
                  </p>
                )}
                {l.lineDiscount?.note && (
                  <p className="pl-3 text-[11px]" data-testid="print-massage-gift">
                    {l.lineDiscount.note}
                  </p>
                )}
                {l.technician && <p className="pl-3 text-[11px]">技师 {l.technician}</p>}
                {l.quantity > 1 && (
                  <p className="pl-3 text-[11px]">
                    {l.quantity} × {yuan(l.unitPrice)}
                  </p>
                )}
              </div>
            ))}
            {b.lines.length === 0 && <p>（无消费）</p>}
          </div>
          {b.linesTotal !== b.amount && <p className="font-bold">明细合计 {yuan(b.linesTotal)} 与结账金额不同，以结账金额为准</p>}
          <Row left="小计" right={yuan(b.amount)} strong />
        </section>
      ))}
      <Rule double />
      <Row left="应收合计" right={yuan(d.totalAmount)} big />
      {d.perks.length > 0 && (
        <div data-testid="print-perks">
          <p className="mt-1.5 font-bold">优惠与赠送</p>
          <div className="space-y-1">
            {d.perks.map((k) => (
              <div key={k.paymentId} data-testid={`print-perk-${k.kind}`}>
                <Row left={perkTitle(k)} right={`-${yuan(k.amount)}`} />
                {k.code && <p className="pl-3 text-[11px] break-all">券号 {k.code}</p>}
                {perkOperatorsText(k) && <p className="pl-3 text-[11px] break-all">{perkOperatorsText(k)}</p>}
                {k.detail && <p className="pl-3 text-[11px] break-all">{k.detail}</p>}
              </div>
            ))}
          </div>
          <Row left="共优惠" right={yuan(saved)} strong />
          <Row left="优惠后应付" right={yuan(d.totalAmount - saved)} strong />
        </div>
      )}
      {touchill && paid !== null && (
        <div className="my-2 flex justify-between border-y-2 border-black py-2 text-[19px] font-bold">
          <span>本次实付</span>
          <span>{yuan(paid)}</span>
        </div>
      )}
      <p className="mt-1.5 font-bold">收款</p>
      {tenders.length === 0 && <p>{d.perks.length > 0 ? '优惠后应付为 0，未收款' : '应收为 0，未收款'}</p>}
      <div className="space-y-1">
        {tenders.map((p) => (
          <div key={p.id} data-testid={`print-payment-${p.method}`}>
            <Row left={`${CHECKOUT_METHOD_LABELS[p.method] ?? p.method}${p.method === 'wallet' && p.memberName ? ` · ${p.memberName}` : ''}`} right={yuan(p.amount)} />
            {p.method === 'wallet' && p.consumption && (
              <div className="pl-3 text-[11px]">
                <p>
                  扣本金 {yuan(p.consumption.principal)} · 扣赠金 {yuan(p.consumption.bonus)}
                </p>
                {p.balance && (
                  <>
                    <p>
                      扣前 本金 {yuan(p.balance.before.principal)} / 赠金 {yuan(p.balance.before.bonus)}
                    </p>
                    <p>
                      扣后 本金 {yuan(p.balance.after.principal)} / 赠金 {yuan(p.balance.after.bonus)}
                    </p>
                  </>
                )}
                {p.consumption.status === 'reversed' && <p>已随反结账撤销，储值已退回</p>}
              </div>
            )}
            {p.method === 'coupon' && p.coupon && (
              <p className="pl-3 text-[11px] break-all">
                {COUPON_PLATFORM_LABELS[p.coupon.platform]}
                {p.coupon.dealName ? ` ${p.coupon.dealName}` : ''} · 券码尾号 {p.coupon.code.slice(-4)}
                {p.coupon.status === 'voided' ? '（已作废）' : ''}
              </p>
            )}
            {p.method === 'on_account' && p.accountName && (
              <p className="pl-3 text-[11px] break-all">
                协议单位 {p.accountName}
                {p.ref ? ` · 签单人 ${p.ref}` : ''}
              </p>
            )}
            {p.method !== 'wallet' && p.method !== 'coupon' && !(p.method === 'on_account' && p.accountName) && p.ref && <p className="pl-3 text-[11px] break-all">{p.ref}</p>}
            {approverOf(p) && <p className="pl-3 text-[11px]">{approverOf(p)} 当场授权</p>}
          </div>
        ))}
      </div>
      {d.note && <p className="mt-1 break-all">备注：{d.note}</p>}
      {d.status === 'completed' && d.remainingMates.length > 0 && <p className="mt-1">同行仍在店：{d.remainingMates.join('、')}（另行结账）</p>}
      <Rule />
    </>
  );
  const design = touchill && d.design;
  return (
    <div data-testid="print-checkout">
      {design && rectangles(design.layout, design.values).height < 12000 ? <PaperCanvas layout={design.layout} values={design.values} fallback={native} /> : native}
      <SignLine label="客人签字" />
      {/* 开票码（8.3.35 I20）：已结清、能开票的金额大于 0、后台填了对外地址（或接了通联开票并开着印码，TL28）才有；预打单不出 */}
      {d.invoiceQr && (
        <div className="mt-2 flex flex-col items-center text-center" data-testid="print-invoice-qr">
          <p className="font-bold">{d.invoiceQr.provider === 'allinpay' ? '微信扫码开具电子发票' : '扫码开具电子发票'}</p>
          <QrCode text={d.invoiceQr.url} className="my-1 size-32" />
          <p className="text-[11px]">可开票 {yuan(d.invoiceQr.invoiceableCents)}（现金、微信、支付宝、银行卡的实收；储值在充值时开）</p>
          {/* 通联的码（TL28）：客人在微信里填抬头，开好的发票进微信卡包 */}
          {d.invoiceQr.provider === 'allinpay' && <p className="text-[11px]">填好抬头提交，发票进微信「卡包」；31 天内有效</p>}
        </div>
      )}
      <PrintedAt />
    </div>
  );
}
