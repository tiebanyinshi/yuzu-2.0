// 桌台结账（S5 第二步）：勾选要一起结的几桌 → 核对明细 → 登记收款 → 确认结清，桌台空出来。
// 收款与手牌结账相同（同一套收款区）：可组合多种方式；储值只能用这几桌登记的会员；「优惠 / 免单」由值班经理及以上
// 当场授权（这几桌、这个金额）；收款前先开班。应收合计、储值扣款构成以服务端为准，变化时拒绝并重新核对。
// 反结账在「结账记录」里，与手牌结账相同（桌台须仍空闲）。
// 8.1.15（块 B1）：并台的一组一起结——核对时服务端把一组都带上（选了附台带上主台），这里跟着勾上，附台写明并入哪桌。

import { serviceFeeText } from '@shared/table-charges';
import { useDeskAction } from '../../lib/deskPresence';
import { invalidateRevenue } from '../../lib/revenue';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Banknote, CircleCheck } from 'lucide-react';
import { CHECKOUT_METHOD_LABELS, type CheckoutDetail } from '@shared/checkout';
import { approverTiersLabel, effectiveDiscountRateText, poolAfterPerkExclusion } from '@shared/line-discount';
import type { CheckoutCouponOption } from '@shared/coupons';
import { KITCHEN_STATUS_LABELS, MAX_TABLES_PER_CHECKOUT, type TableCheckoutPreview } from '@shared/dining';
import { discountGrantFits, sortedVisitIds } from '@shared/grants';
import { formatYuan } from '@shared/money';
import { api, errorMessage } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { serverNowMs } from '../../lib/serverClock';
import { cn, formatTime } from '../../lib/utils';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { Money } from '../../components/Money';
import { Dialog } from '../../components/Overlay';
import { Button, Notice, Skeleton, Textarea } from '../../components/ui';
import { CheckoutReceipt } from '../frontdesk/CheckoutReceipt';
import { PaymentsSection, useCashRules, usePayRows } from '../frontdesk/payments';
import { PayConflictNotice } from '../pay/PayConflictNotice';
import { PendingPanel, useFrontdeskOp } from '../frontdesk/pending';
import { useDueWatch } from '../frontline/cashierDeskDue';
import { usePinPrompt, withPins } from '../frontline/deskMember';
import { useToast } from '../../components/Toast';
import { PrintButton } from '../print/PrintButton';
import { NetPrintButton } from '../print/NetPrintButton';
import { SHIFT_ERRORS, shiftKeys, ShiftGate, useShiftReady } from '../shift/ShiftGate';
import { tablesKey, useTableCheckoutPreview } from './queries';

/** 用餐中的一桌（可以合并结账的候选） */
export interface OpenTableChoice {
  sessionId: number;
  tableName: string;
  guests: number;
}

const TABLE_WALLET_HINT = { none: '这几桌没有登记会员。', rule: '只能用这几桌登记的会员储值支付；要用储值，请先在桌台详情里登记会员' };

export function TableCheckoutDialog({
  open,
  sessionId,
  choices,
  onClose,
  onDone,
}: {
  open: boolean;
  /** 发起结账的那桌 */
  sessionId: number;
  /** 用餐中的桌：可以合并到同一张结账单 */
  choices: OpenTableChoice[];
  onClose: () => void;
  onDone: (detail: CheckoutDetail) => void;
}) {
  const session = useSession();
  const can = useCan();
  const cashRules = useCashRules();
  const qc = useQueryClient();
  const [selected, setSelected] = useState<number[]>([sessionId]);
  const [showAll, setShowAll] = useState(false);
  const [note, setNote] = useState('');
  /** 8.1.39：低消不够时收银确认补足（记一行低消补足） */
  const [topUp, setTopUp] = useState(false);
  const [result, setResult] = useState<CheckoutDetail | null>(null);
  const shiftReady = useShiftReady(open);
  const preview = useTableCheckoutPreview(selected, open && !result);
  const toast = useToast();
  const pinPrompt = usePinPrompt(toast);
  const op = useFrontdeskOp<CheckoutDetail>({
    type: 'table_checkout',
    visitId: null,
    sessionId,
    staffName: session.staff.displayName,
    pick: (found) => (found.type === 'table_checkout' ? found.checkout : null),
  });

  useResetOnOpen(open, () => {
    setSelected([sessionId]);
    setShowAll(false);
    setNote('');
    setTopUp(false);
    setResult(null);
    op.clearError();
  });

  // 服务端拒绝（这几桌刚点了菜或退了菜、余额变化）后重新取一次核对数据；没有开班或班次刚交班时刷新当前班次
  useEffect(() => {
    if (
      op.state.phase === 'error' &&
      ['PRICE_CHANGED', 'SPLIT_CHANGED', 'INSUFFICIENT_BALANCE', 'TABLE_CLOSED', 'COUPON_AMOUNT_CHANGED', 'COUPON_USED', 'COUPON_NOT_USABLE', 'COUPON_VOIDED'].includes(op.state.code ?? '')
    ) {
      void preview.refetch();
    }
    if (op.state.phase === 'error' && SHIFT_ERRORS.includes(op.state.code ?? '')) void qc.invalidateQueries({ queryKey: shiftKeys.all });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [op.state]);

  // 结清后（含查回待确认的结账）：桌台空出来，交班表的汇总随之变化
  useEffect(() => {
    if (!result) return;
    void qc.invalidateQueries({ queryKey: tablesKey });
    invalidateRevenue(qc);
  }, [result, qc]);

  const locked = op.locked;
  const p = preview.data;
  // 并台（8.1.15）：服务端把一组都带上了，这里跟着勾上（取数中的旧数据不算）
  useEffect(() => {
    if (!p || locked || preview.isPlaceholderData) return;
    const ids = p.sessions.map((s) => s.sessionId).sort((a, b) => a - b);
    setSelected((cur) => (cur.length === ids.length && [...cur].sort((a, b) => a - b).every((x, i) => x === ids[i]) ? cur : ids));
  }, [p, locked, preview.isPlaceholderData]);
  // 8.1.39：合计含服务费；低消不够的要勾「补足低消」才能结（合计加上差额）
  const short = p?.minSpendShortfall ?? 0;
  const total = p ? p.totalAmount + (topUp ? short : 0) : null;
  const sessionIds = p ? p.sessions.map((s) => s.sessionId) : selected;
  const pay = usePayRows({
    open,
    total,
    members: p?.members ?? null,
    grantFits: (grant, cents) => discountGrantFits(grant, [], cents, serverNowMs(), sessionIds),
    backfill: false,
    scopeName: '桌台',
    locked,
    onEdit: op.clearError,
    coupons: p?.storeCoupons ?? null,
  });
  const { remaining, problems } = pay;
  // 防并发 BK18：开着这个框收款时别处加了菜、退了菜，应收变了写出来（原来金额自己变，收款的人不知道）；换了一起结的桌、勾补足低消从头看
  const dueChange = useDueWatch({
    scope: open && !result ? `${sessionIds.join()}|${topUp}` : null,
    due: total,
    hold: preview.isFetching || locked,
    onMove: (m, back) =>
      toast({
        tone: 'info',
        title: `应收变了：${formatYuan(m.was)} → ${formatYuan(m.now)}`,
        body: back ? '又和打开时一样了；核对一下再收' : pay.rows.length ? '登记的几笔留着：多了改金额，少了接着收' : '照新的应收收',
      }),
  });
  const ready = total !== null && pay.settled && pay.ok && !preview.isFetching && shiftReady.ready && (short === 0 || topUp);
  useDeskAction(open && !result ? 'settle' : null, { sessionIds }); // 别处看得到「正在给这几桌结账」（防并发 BK12）
  const names = (p?.sessions ?? []).map((s) => s.tableName);

  const toggle = (id: number) => {
    if (locked) return;
    op.clearError();
    setSelected((s) => (s.includes(id) ? (s.length > 1 ? s.filter((x) => x !== id) : s) : s.length >= MAX_TABLES_PER_CHECKOUT ? s : [...s, id]));
  };

  const submit = async () => {
    if (!ready || !p) return;
    const ids = p.sessions.map((s) => s.sessionId);
    const tagCodes = p.sessions.map((s) => `桌 ${s.tableName}`);
    const payments = pay.payments();
    // 收银台改版 CX61：储值那几笔先请客人输消费密码；密码只随这一次发出，不存进待确认记录
    const pins = await pinPrompt.askPins(payments);
    if (!pins) return;
    const detail = await op.submit((key) => ({
      url: '/api/dining/tables/checkout',
      transient: withPins(pins),
      body: {
        clientKey: key,
        sessionIds: ids,
        expectedTotal: total!,
        payments,
        ...(pay.overScan > 0 ? { scanRefund: pay.overScan } : {}),
        ...(pay.conflictGrant ? { payConflictGrantId: pay.conflictGrant } : {}), // BK5
        note: note.trim(),
        ...(short > 0 && topUp ? { minSpendTopUp: true } : {}),
      },
      tagCodes,
      summary: `桌台结账 ${ids.length} 桌（${pay.methods.join(' + ') || '免收'}）`,
      amount: total!,
      sessionIds: ids,
    }));
    if (detail) setResult(detail);
  };

  if (result) {
    return (
      <Dialog
        open={open}
        onClose={() => onDone(result)}
        width="max-w-xl"
        title={
          <span className="flex items-center gap-2 text-pine">
            <CircleCheck className="size-5" /> 已结清 · {result.checkoutNo}
          </span>
        }
        footer={
          <>
            <PrintButton path={`/print/checkout/${result.id}`} size="lg" testId="checkout-print">
              打印结账单
            </PrintButton>
            <NetPrintButton doc={{ type: 'checkout', id: result.id }} size="lg" testId="checkout-netprint" />
            <Button variant="primary" size="lg" onClick={() => onDone(result)} data-testid="checkout-finish">
              完成
            </Button>
          </>
        }
      >
        <CheckoutReceipt detail={result} />
      </Dialog>
    );
  }

  const busy = op.busy;
  const shown = choices.filter((c) => showAll || selected.includes(c.sessionId));
  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      width="max-w-3xl"
      title={
        <span className="flex items-center gap-2">
          <Banknote className="size-5 text-pine" /> 桌台结账
        </span>
      }
      description="勾选一起结的桌，核对明细后登记收款；收款合计等于应收才能结清，结清后桌台空出来"
      footer={
        <>
          <span className="mr-auto self-center text-[13px] text-ink-3">
            {remaining === null ? (
              '正在核对…'
            ) : remaining > 0 ? (
              <>
                还差 <Money cents={remaining} className="font-bold text-clay" />
              </>
            ) : pay.overScan > 0 ? (
              <span data-testid="checkout-overscan">
                多扫 <Money cents={pay.overScan} className="font-bold text-clay" />
                ，结账后自动原路退回
              </span>
            ) : remaining < 0 ? (
              <>
                多收 <Money cents={-remaining} className="font-bold text-clay" />
                （现金找零不用登记，按应收记）
              </>
            ) : problems.some(Boolean) ? (
              <span className="font-semibold text-clay" data-testid="checkout-row-problem">
                {problems.find(Boolean)}
              </span>
            ) : (
              <span className="font-semibold text-pine">收款已等于应收</span>
            )}
          </span>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" size="lg" disabled={!ready || locked} loading={busy} onClick={submit} data-testid="checkout-submit">
            确认结清{total !== null ? ` ¥${(total / 100).toFixed(2)}` : ''}
          </Button>
        </>
      }
    >
      {pinPrompt.node /* 储值付款问消费密码（收银台改版 CX61） */}
      <PendingPanel op={op} onResolved={(d) => setResult(d)} />
      <div className="space-y-4" data-testid="table-checkout">
        {/* 没开班：光标先落在备用金框，敲完回车就开班（同收银台）。原来光标在弹窗外框上，敲的 500 哪也没进、回车没反应（din5-1，试营业前排查 2026-12-31） */}
        <ShiftGate action="结账" focus />
        {/* 桌 */}
        <div>
          <div className="flex flex-wrap gap-1.5">
            {shown.map((c) => {
              const on = selected.includes(c.sessionId);
              return (
                <button
                  key={c.sessionId}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggle(c.sessionId)}
                  className={cn(
                    'tap relative flex h-10 items-center gap-1.5 rounded-full border px-3 text-[14px] font-bold',
                    on ? 'border-pine bg-pine text-paper' : 'border-line bg-card text-ink-2 hover:border-line-strong',
                  )}
                  data-testid={`table-checkout-pick-${c.tableName}`}
                >
                  {on ? <CircleCheck className="size-4" /> : <span className="size-4 rounded-full border-2 border-line-strong" />}
                  <span className="num">桌 {c.tableName}</span>
                  <span className="text-[12px] font-semibold opacity-70">{c.guests} 人</span>
                </button>
              );
            })}
          </div>
          {!showAll && choices.length > shown.length && (
            <button type="button" onClick={() => setShowAll(true)} className="mt-2 text-[13px] font-semibold text-pine hover:underline" data-testid="table-checkout-more">
              + 合并其他桌一起结（共 {choices.length} 桌用餐中，一次最多 {MAX_TABLES_PER_CHECKOUT} 桌）
            </button>
          )}
        </div>

        {/* 核对 */}
        {preview.isPending ? (
          <Skeleton className="h-40" />
        ) : preview.error ? (
          <Notice tone="error" title={errorMessage(preview.error)} />
        ) : (
          p && (
            <>
              {p.dishes.length > 0 && <TableDishesNotice dishes={p.dishes} />}
              <TableReview preview={p} />
              {short > 0 && (
                <label
                  className={cn('flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5', topUp ? 'border-pine/40 bg-pine-tint' : 'border-clay/40 bg-clay-soft/40')}
                  data-testid="table-checkout-topup"
                >
                  <input type="checkbox" className="mt-0.5 size-5 shrink-0" checked={topUp} disabled={locked} onChange={(e) => setTopUp(e.target.checked)} data-testid="table-checkout-topup-check" />
                  <span className="min-w-0 flex-1 text-[13.5px]">
                    <b>没到低消，差 {formatYuan(short)}</b>
                    <span className="block text-ink-2">餐饮确认补足的勾上，记一行「低消补足」一起收；不补的先在桌台详情里「转挂账」，桌台空出来，之后再结。</span>
                  </span>
                </label>
              )}
            </>
          )
        )}

        {/* 收款：别处在收、收了没入账的先写在上面（防并发 BK2–BK5） */}
        <PayConflictNotice pay={pay} scope={{ tableSessionIds: sessionIds }} errorCode={op.state.phase === 'error' ? op.state.code : null} />
        {dueChange && (
          <p className="text-[13.5px] font-semibold text-clay" data-testid="table-checkout-due-changed">
            应收变了 {formatYuan(dueChange.was)} → {formatYuan(dueChange.now)}
          </p>
        )}
        <PaymentsSection
          pay={pay}
          total={total}
          members={p?.members ?? []}
          canWallet={can('consume.create')}
          walletHint={TABLE_WALLET_HINT}
          scanScope={{ tableSessionIds: sessionIds }}
          coupons={{
            options: p?.storeCoupons ?? [],
            check: async (code) => {
              const hasBillDiscount = pay.rows.some((r) => r.method === 'discount');
              const r = await api.post<{ found: boolean; option?: CheckoutCouponOption }>('/api/frontdesk/checkout-coupon', {
                tableSessionIds: sessionIds,
                code,
                ...(hasBillDiscount ? { hasBillDiscount: true } : {}),
              });
              return r.found ? r.option! : null;
            },
          }}
          authorize={(amount, reason) => {
            const couponBase = pay.rows.reduce((s, r) => s + (r.method === 'store_coupon' && r.coupon?.stackable ? (r.coupon.coveredBaseCents ?? 0) : 0), 0);
            const rawPool = p?.manualDiscountPool;
            const effPool = rawPool ? poolAfterPerkExclusion(rawPool, couponBase) : null;
            const baseCents = effPool ? effPool.baseCents : Math.max(0, (total ?? 0) - couponBase);
            const totalManual = (effPool?.lineUsedCents ?? 0) + amount;
            return {
              request: { purpose: 'checkout_discount', scope: { visitIds: [], tableSessionIds: sortedVisitIds(sessionIds), amount, reason } },
              lines: [
                `桌台 ${names.join('、')} · 应收 ${total !== null ? formatYuan(total) : ''}`,
                `${CHECKOUT_METHOD_LABELS.discount} ${formatYuan(amount)}（可优惠原价总额 ${formatYuan(baseCents)}，${effectiveDiscountRateText(baseCents, totalManual)}）`,
                approverTiersLabel(cashRules.discountPolicy, baseCents, totalManual),
                `原因：${reason}`,
              ],
            };
          }}
        />

        <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="备注（选填）" maxLength={200} aria-label="结账备注" className="min-h-[44px]" />
        {op.state.phase === 'error' && <Notice tone="error" title={op.state.message} />}
      </div>
    </Dialog>
  );
}

/** 这几桌点的菜还没上齐时提醒（不拦结账；结账后厨房屏标出「这桌已结账」） */
function TableDishesNotice({ dishes }: { dishes: TableCheckoutPreview['dishes'] }) {
  const one = new Set(dishes.map((d) => d.tableName)).size === 1;
  return (
    <div data-testid="checkout-dishes">
      <Notice tone="warning" title={`${one ? '这桌' : '这几桌'}点的菜还没上齐：请先问客人还要不要，不要的先退菜再结账`}>
        <ul className="mt-1 space-y-0.5">
          {dishes.map((d, i) => (
            <li key={i}>
              <span className="num font-semibold">桌 {d.tableName}</span> · {d.name} × {d.quantity} · {KITCHEN_STATUS_LABELS[d.status]}
            </li>
          ))}
        </ul>
      </Notice>
    </div>
  );
}

/** 核对：每桌的明细与小计 */
function TableReview({ preview }: { preview: TableCheckoutPreview }) {
  return (
    <div className="overflow-hidden rounded-lg border border-line" data-testid="table-checkout-review">
      <ul className="divide-y divide-line/70">
        {preview.sessions.map((s) => (
          <li key={s.sessionId} className="px-3 py-2.5">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="num text-[15px] font-bold">桌 {s.tableName}</span>
              {s.mergedInto !== null && (
                <span className="text-[12.5px] font-semibold text-lake" data-testid={`table-checkout-merged-${s.tableName}`}>
                  并入桌 {preview.sessions.find((x) => x.sessionId === s.mergedInto)?.tableName ?? ''}
                </span>
              )}
              <span className="text-[12.5px] text-ink-3">
                {s.guests} 人 · {s.memberName ?? (s.guestLabel || '散客')} · {formatTime(s.openedAt)} 开台
              </span>
              <span className="flex-1" />
              <Money cents={s.amount + s.charge.serviceFee + s.charge.roomFee} className="text-[15px] font-bold" />
            </div>
            {s.lines.length === 0 ? (
              <p className="mt-1 text-[12.5px] text-ink-3">没有消费</p>
            ) : (
              <ul className="mt-1 space-y-0.5 text-[12.5px] text-ink-2">
                {s.lines.map((l) => (
                  <li key={l.id} className="flex items-baseline gap-2">
                    <span className="min-w-0 flex-1 truncate">
                      {l.name} × {l.quantity}
                    </span>
                    <Money cents={l.amount} className="text-ink-3" />
                  </li>
                ))}
              </ul>
            )}
            {(s.charge.serviceFee > 0 || s.charge.minSpend > 0 || s.charge.roomFee > 0) && (
              <ul className="mt-1 space-y-0.5 text-[12.5px] text-ink-2" data-testid={`table-checkout-charge-${s.tableName}`}>
                {s.charge.serviceFee > 0 && (
                  <li className="flex items-baseline gap-2">
                    <span className="min-w-0 flex-1">{serviceFeeText(s.charge.serviceFeeBp)}（按没赠送、没退的菜算）</span>
                    <Money cents={s.charge.serviceFee} className="text-ink-3" />
                  </li>
                )}
                {s.charge.roomFee > 0 && (
                  <li className="flex items-baseline gap-2">
                    <span className="min-w-0 flex-1">房费{s.charge.roomTypeName ? `（${s.charge.roomTypeName}，只收房费）` : ''}</span>
                    <Money cents={s.charge.roomFee} className="text-ink-3" />
                  </li>
                )}
                {s.charge.minSpend > 0 && (
                  <li className={cn('flex items-baseline gap-2', s.charge.shortfall > 0 && 'font-semibold text-clay')}>
                    <span className="min-w-0 flex-1">
                      {s.charge.roomTypeName ? `${s.charge.roomTypeName} · ` : ''}
                      {s.charge.minSpendFrom === 'mid' ? '中消' : '低消'} {formatYuan(s.charge.minSpend)}
                      {s.charge.shortfall > 0 ? `，还差 ${formatYuan(s.charge.shortfall)}` : '，已达到'}
                    </span>
                  </li>
                )}
              </ul>
            )}
          </li>
        ))}
      </ul>
      <p className="flex items-baseline justify-between border-t border-line bg-paper/60 px-3 py-2.5 text-[13px]">
        <span className="font-bold">应收合计</span>
        <span data-testid="table-checkout-total">
          <Money cents={preview.totalAmount} className="text-[20px] font-bold text-pine" />
          {preview.minSpendShortfall > 0 && <span className="ml-1 text-[12px] text-ink-3">（不含低消补足）</span>}
        </span>
      </p>
    </div>
  );
}
