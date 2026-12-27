import { PaperCanvas } from '../print-design/PaperCanvas';
import { stampTextOf } from '@shared/business-date';
import { rectangles } from '@shared/print-painter';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { CHECKOUT_METHOD_LABELS, COUPON_PLATFORM_LABELS, PERK_MARKS, perkOperatorsText, perksTotal, perkTitle, ticketTierLabel } from '@shared/checkout';
import { minutesText } from '@shared/benefits';
import { checkoutLineView, receiptPaid, type CheckoutPrint } from '@shared/print';
import { useLocalPrint } from './localPrint';
import { api, errorMessage } from '../../lib/api';
import { QrCode } from '../../components/QrCode';
import { useSession } from '../../lib/session';
import { PrintedAt, PrintFrame, Row, yuan } from './PrintFrame';
import { pair, TouchillBrandHead, TouchillCallout, TouchillCenterHero, TouchillChip, TouchillDarkBanner, TouchillMetaList, TouchillSectionTitle, TouchillSignRow } from './TouchillSlip';

// 80mm 结账单（汤崎极简高定风）：居中实付主角、三列消费明细、左竖线储值余额卡、并排开票二维码与紧凑签字栏。
// 门店在「标签与票据」发布了自定义结账单版面且本机勾选了「汤崎」样式时，继续优先按已发布自定义版面绘制。

/** 资金轨 R1.2 起「优惠 / 免单」记下当场授权的人（原因记在收款备注）；之前的版本没有这一项 */
const approverOf = (p: CheckoutPrint['payments'][number]) => (p as { approvedByName?: string | null }).approvedByName ?? null;

/** 单项打折那一行前面的【赠】/【折】（与小票同一个写法，checkoutLineView）；团队套餐照旧在名称后写「（套餐内）」 */
const mark = (l: CheckoutPrint['bills'][number]['lines'][number]) => {
  const m = checkoutLineView(l).mark;
  return m ? (
    <span data-testid="print-line-mark">
      <TouchillChip variant={m === '【赠】' ? 'dark' : 'outline'}>{m}</TouchillChip>
    </span>
  ) : null;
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
      {d.status === 'voided' && (
        <div className="mb-2.5" data-testid="print-voided">
          <TouchillDarkBanner title="已反结账（本单作废）" code="VOIDED" />
          <div className="border-l-[3px] border-black py-0.5 pl-2 text-[11px]">
            <p className="font-bold">
              {d.voidedByName} {d.voidedAt ? stampTextOf(d.voidedAt, tz) : ''}
            </p>
            <p className="break-all">原因：{d.voidReason}</p>
          </div>
        </div>
      )}

      <TouchillBrandHead pill={d.status === 'voided' ? '结账单 · 作废' : '结账单 · 已结清'} pillVariant={d.status === 'voided' ? 'outline' : 'dark'} />

      {paid !== null && (
        <TouchillCenterHero
          kicker="本次实付 · TOTAL PAID"
          main={yuan(paid)}
          sub={
            <span className="font-mono text-[10.5px]">
              {d.checkoutNo} · {stampTextOf(d.createdAt, tz)}
            </span>
          }
        />
      )}

      <TouchillMetaList
        rows={[
          {
            left: pair('单号', d.checkoutNo, 'mono'),
            right: pair('营业日', d.businessDate, 'num'),
          },
          {
            left: pair('结账', stampTextOf(d.createdAt, tz), 'num'),
            right: pair('收银', d.operatorName),
          },
        ]}
      />

      {d.backfill && (
        <p className="mt-2 border border-black px-2 py-1 text-center text-[11px] font-bold" data-testid="print-backfill">
          补录 · 纸质单 {d.backfill.slipNo}（{d.backfill.enteredByName} {stampTextOf(d.backfill.enteredAt, tz)} 补录）
        </p>
      )}

      {d.bills.map((b, i) => (
        <section key={b.billId} className={i > 0 ? 'mt-2.5 border-t border-dashed border-black pt-2' : 'mt-2'}>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[13px] font-extrabold">{b.tableName !== null ? `桌台 ${b.tableName}` : `手牌 ${b.tagCode}`}</span>
            <span className="truncate text-[11px] font-semibold">{b.memberName ? `会员 ${b.memberName}` : b.guestLabel || '散客'}</span>
          </div>
          <p className="mt-0.5 text-[10.5px]">
            {b.tableName !== null ? `用餐 ${b.guests} 人 · ` : '在店 '}
            {Math.floor(b.stayMinutes / 60)} 小时 {b.stayMinutes % 60} 分{b.ticketAmount === 0 && b.ticketSegments !== null && ` · ${b.ticketName}（${ticketTierLabel(b.ticketSegments)}，免票）`}
            {b.ticketExtensionMinutes > 0 && ` · 会员浴票延迟 ${minutesText(b.ticketExtensionMinutes)}`}
          </p>

          {b.lines.length > 0 ? (
            <div className="mt-1.5">
              <div className="grid grid-cols-[1fr_28px_64px] border-y border-black py-1 text-[10.5px] font-bold">
                <span>品名</span>
                <span className="text-center">数量</span>
                <span className="text-right">金额</span>
              </div>
              <div className="divide-y divide-dotted divide-black">
                {b.lines.map((l, j) => (
                  <div key={j} className="py-1.5">
                    <div className="grid grid-cols-[1fr_28px_64px] items-baseline text-[12px] leading-[1.35] font-bold">
                      <span className="min-w-0 break-all">
                        {mark(l)}
                        {l.name}
                        {l.lineDiscount?.rule === 'group_package' ? (l.lineDiscount.finalAmount === 0 ? '（套餐内）' : '（部分套餐内）') : ''}
                        {l.perks.length > 0 && (
                          <span className="ml-1" data-testid="print-line-perk">
                            [{l.perks.map((kind) => PERK_MARKS[kind]).join('')}]
                          </span>
                        )}
                      </span>
                      <span className="num text-center text-[11px]">{l.quantity}</span>
                      <span className="num text-right">{yuan(checkoutLineView(l).amount)}</span>
                    </div>
                    {checkoutLineView(l).detail && (
                      <p className="mt-0.5 text-[10.5px]" data-testid="print-line-final">
                        {checkoutLineView(l).detail}
                      </p>
                    )}
                    {l.lineDiscount?.note && (
                      <p className="mt-0.5 text-[10.5px]" data-testid="print-massage-gift">
                        {l.lineDiscount.note}
                      </p>
                    )}
                    {l.technician && <p className="mt-0.5 text-[10.5px]">技师 {l.technician}</p>}
                    {l.quantity > 1 && (
                      <p className="mt-0.5 text-[10.5px]">
                        {l.quantity} × {yuan(l.unitPrice)}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <p className="mt-1 text-[11px]">（无消费）</p>
          )}

          {b.linesTotal !== b.amount && <p className="mt-1 text-[11px] font-bold">明细合计 {yuan(b.linesTotal)} 与结账金额不同，以结账金额为准</p>}
          <div className="mt-1 border-t border-black pt-1">
            <Row left="小计" right={yuan(b.amount)} strong />
          </div>
        </section>
      ))}

      <div className="mt-2.5 border-t-[1.5px] border-black pt-2">
        <Row left="应收合计" right={yuan(d.totalAmount)} big />
      </div>

      {d.perks.length > 0 && (
        <div className="mt-2 border-t border-dashed border-black pt-1.5" data-testid="print-perks">
          <TouchillSectionTitle left="优惠与赠送" right={`−${yuan(saved)}`} />
          <div className="space-y-1">
            {d.perks.map((k) => (
              <div key={k.paymentId} data-testid={`print-perk-${k.kind}`}>
                <Row left={perkTitle(k)} right={`-${yuan(k.amount)}`} />
                {k.code && <p className="pl-2 text-[10.5px] break-all">券号 {k.code}</p>}
                {perkOperatorsText(k) && <p className="pl-2 text-[10.5px] break-all">{perkOperatorsText(k)}</p>}
                {k.detail && <p className="pl-2 text-[10.5px] break-all">{k.detail}</p>}
              </div>
            ))}
          </div>
          <div className="mt-1 border-t border-dotted border-black pt-1">
            <Row left="共优惠" right={yuan(saved)} strong />
            <Row left="优惠后应付" right={yuan(d.totalAmount - saved)} strong />
          </div>
        </div>
      )}

      <div className="mt-2 border-t border-black pt-1.5">
        <TouchillSectionTitle left="收款方式" right={tenders.length > 0 ? `${tenders.length} 笔` : undefined} />
        {tenders.length === 0 && <p className="text-[11px]">{d.perks.length > 0 ? '优惠后应付为 0，未收款' : '应收为 0，未收款'}</p>}
        <div className="space-y-1.5">
          {tenders.map((p) => (
            <div key={p.id} data-testid={`print-payment-${p.method}`}>
              <Row left={`${CHECKOUT_METHOD_LABELS[p.method] ?? p.method}${p.method === 'wallet' && p.memberName ? ` · ${p.memberName}` : ''}`} right={yuan(p.amount)} strong />
              {p.method === 'wallet' && p.consumption && (
                <div className="mt-1 border-l-[3px] border-black py-0.5 pl-2 text-[10.5px] leading-[1.45]">
                  <p>
                    扣本金 {yuan(p.consumption.principal)} · 扣赠金 {yuan(p.consumption.bonus)}
                  </p>
                  {p.balance && (
                    <>
                      <p>
                        扣前 本金 {yuan(p.balance.before.principal)} / 赠金 {yuan(p.balance.before.bonus)}
                      </p>
                      <p className="font-bold">
                        扣后 本金 {yuan(p.balance.after.principal)} / 赠金 {yuan(p.balance.after.bonus)}
                      </p>
                    </>
                  )}
                  {p.consumption.status === 'reversed' && <p className="font-bold">已随反结账撤销，储值已退回</p>}
                </div>
              )}
              {p.method === 'coupon' && p.coupon && (
                <p className="pl-2 text-[10.5px] break-all">
                  {COUPON_PLATFORM_LABELS[p.coupon.platform]}
                  {p.coupon.dealName ? ` ${p.coupon.dealName}` : ''} · 券码尾号 {p.coupon.code.slice(-4)}
                  {p.coupon.status === 'voided' ? '（已作废）' : ''}
                </p>
              )}
              {p.method === 'on_account' && p.accountName && (
                <p className="pl-2 text-[10.5px] break-all">
                  协议单位 {p.accountName}
                  {p.ref ? ` · 签单人 ${p.ref}` : ''}
                </p>
              )}
              {p.method !== 'wallet' && p.method !== 'coupon' && !(p.method === 'on_account' && p.accountName) && p.ref && <p className="pl-2 text-[10.5px] break-all">{p.ref}</p>}
              {approverOf(p) && <p className="pl-2 text-[10.5px]">{approverOf(p)} 当场授权</p>}
            </div>
          ))}
        </div>
      </div>

      {d.note && (
        <TouchillCallout title="结账备注 · NOTE">
          <p className="break-all">{d.note}</p>
        </TouchillCallout>
      )}
      {d.status === 'completed' && d.remainingMates.length > 0 && (
        <TouchillCallout title="同行提示">
          <p>同行仍在店：{d.remainingMates.join('、')}（另行结账）</p>
        </TouchillCallout>
      )}
    </>
  );

  const design = touchill && d.design;
  return (
    <div data-testid="print-checkout">
      {design && rectangles(design.layout, design.values).height < 12000 ? <PaperCanvas layout={design.layout} values={design.values} fallback={native} /> : native}
      <TouchillSignRow label="客人签字" />
      {/* 开票码（8.3.35 I20）：左右并排紧凑高定卡片，省热敏纸且扫感更利落 */}
      {d.invoiceQr && (
        <div className="mt-2.5 grid grid-cols-[78px_1fr] items-center gap-2.5 border-t border-dashed border-black pt-2.5" data-testid="print-invoice-qr">
          <QrCode text={d.invoiceQr.url} className="size-[78px]" />
          <div className="min-w-0 text-[10.5px] leading-[1.45]">
            <p className="text-[12px] font-extrabold">{d.invoiceQr.provider === 'allinpay' ? '微信扫码开具电子发票' : '扫码开具电子发票'}</p>
            <p className="mt-0.5">可开票 {yuan(d.invoiceQr.invoiceableCents)}（现金、微信、支付宝、银行卡实收；储值在充值时开）</p>
            {d.invoiceQr.provider === 'allinpay' && <p className="mt-0.5">填好抬头提交，发票进微信「卡包」；31 天内有效</p>}
          </div>
        </div>
      )}
      <PrintedAt />
    </div>
  );
}
