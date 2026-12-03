import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { invalidateRevenue, useBusinessToday } from '../../lib/revenue';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { ShieldCheck, Ticket, Undo2 } from 'lucide-react';
import { CHECKOUT_METHOD_LABELS, checkoutMatches, isFreeTicket, ticketChangeNeedsGrant, type CheckoutDetail, type RefundShiftOptions, type RefundSummary } from '@shared/checkout';
import type { VisitDetail } from '@shared/frontdesk';
import { ticketGrantCovers, type TicketGrant, type TicketGrantRequest } from '@shared/grants';
import { describeHours, shiftDate } from '@shared/labels';
import { formatYuan } from '@shared/money';
import { api, ApiError, errorMessage } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { cn, formatTime } from '../../lib/utils';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { useListKeys } from '../../lib/keymap';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { DateNav } from '../../components/DateNav';
import { EmptyState } from '../../components/EmptyState';
import { Money } from '../../components/Money';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Input, Notice, Skeleton } from '../../components/ui';
import { PrintButton } from '../print/PrintButton';
import { NetPrintButton } from '../print/NetPrintButton';
import { SHIFT_ERRORS, shiftKeys, ShiftGate, StartShiftForm, useShiftReady } from '../shift/ShiftGate';
import { pendingFor, useFrontdeskPending } from './pending';
import { CheckoutReceipt, isTableCheckout } from './CheckoutReceipt';
import { RefundPanel, RefundsList } from './RefundPanel';
import { VoidRequestForm } from './CashierRequests';
import { useCheckout, useCheckoutDaySummary, useCheckouts, useRefreshFrontdesk, useTicketTypes } from './queries';
import { InvoiceRequestButton } from '../sales-invoices/InvoiceRequest';

/** 结账记录：查看结账单、反结账；可以切换营业日（过了营业日切换点仍能找到前一晚的单），之前的营业日需要历史营业日权限 */
export function CheckoutRecordsDialog({ open, onClose, focusId }: { open: boolean; onClose: () => void; focusId?: number | null }) {
  const can = useCan();
  // 8.0.8（A02）：「今天」跟着服务端的营业日走；看今天时每 15 秒刷新；上方的合计与日结同一个口径
  const today = useBusinessToday();
  const [date, setDate] = useState(today);
  const isToday = date === today;
  const list = useCheckouts(date, open, open && isToday);
  const summary = useCheckoutDaySummary(date, open, open && isToday);
  const [openId, setOpenId] = useState<number | null>(focusId ?? null);
  // 8.2.27（收银 demo 订单查询）：按牌号、单号后几位、金额、经办人筛这一天的单，↑↓ 选、回车打开
  const [find, setFind] = useState('');
  useResetOnOpen(open, () => {
    setOpenId(focusId ?? null);
    setDate(today);
    setFind('');
  }, [focusId, today]);
  const sum = summary.data;
  const shown = useMemo(() => (list.data ?? []).filter((c) => checkoutMatches(c, find)), [list.data, find]);
  const keys = useListKeys(shown.length, (i) => setOpenId(shown[i]!.id));
  return (
    <Dialog open={open} onClose={onClose} width="max-w-2xl" title="结账记录" description={`营业日 ${date} 的结账单（含当天反结账的）${isToday ? ' · 每 15 秒自动刷新' : ''}`}>
      {!openId && (
        <div className="mb-3 flex flex-wrap items-center gap-2" data-testid="checkout-records-date">
          <DateNav value={date} today={today} onChange={setDate} locked={!can('ledger.readHistory')} />
          {isToday && can('ledger.readHistory') && (
            <Button size="sm" variant="ghost" onClick={() => setDate(shiftDate(today, -1))}>
              前一晚的单
            </Button>
          )}
        </div>
      )}
      {!openId && (list.data ?? []).length > 0 && (
        <Input
          value={find}
          onChange={(e) => {
            setFind(e.target.value);
            keys.setActive(0);
          }}
          onKeyDown={keys.onKeyDown}
          className="mb-3"
          placeholder="搜牌号、单号后几位、金额（如 499）、经办人；↑↓ 选、回车打开"
          aria-label="搜结账单"
          data-autofocus
          data-testid="checkout-records-find"
        />
      )}
      {!openId && sum && (
        <div className="mb-3 grid grid-cols-2 gap-2 rounded-lg border border-line bg-paper-2/40 px-3 py-2 text-[12.5px] sm:grid-cols-4" data-testid="checkout-records-summary">
          <span>
            结账 {sum.checkouts.count} 笔 <Money cents={sum.checkouts.total} className="font-bold" />
          </span>
          <span>
            反结账 {sum.voids.count} 笔 <Money cents={-sum.voids.total} className="font-bold" />
          </span>
          <span>
            退款单 {sum.refunds.count} 笔 <Money cents={-sum.refunds.total} className="font-bold" />
          </span>
          <span className="font-semibold">
            营业额（与日结一致）
            <Money cents={sum.net} size="key" className="text-ink" data-testid="checkout-records-net" />
          </span>
          {sum.unshifted.count > 0 && (
            <span className="col-span-full text-clay" data-testid="checkout-records-unshifted">
              其中 {sum.unshifted.count} 笔（{formatYuan(sum.unshifted.total)}）收款时没有开班，不在任何交班的合计里
            </span>
          )}
        </div>
      )}
      {openId ? (
        <CheckoutDetailView id={openId} onBack={() => setOpenId(null)} />
      ) : list.isPending ? (
        <Skeleton className="h-40" />
      ) : list.error ? (
        <Notice tone="error" title={errorMessage(list.error)} />
      ) : (list.data ?? []).length === 0 ? (
        <EmptyState art="calm" title={isToday ? '今天还没有结账' : '这一天没有结账'} description="在账单上点「结账」后，结账单会出现在这里。" />
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line" data-testid="checkout-records">
          {shown.length === 0 && <li className="px-4 py-3 text-[13px] text-ink-3">没有对上「{find}」的单</li>}
          {shown.map((c, i) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => setOpenId(c.id)}
                onMouseEnter={() => keys.setActive(i)}
                className={cn('flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left hover:bg-paper-2/60', find && i === keys.active && 'bg-pine-soft/60')}
              >
                <span className="num font-bold">{c.checkoutNo}</span>
                <span className="num text-[13px] font-semibold text-ink-2">{[...(c.tagCodes ?? []), ...(c.tableNames ?? []).map((n) => `桌 ${n}`)].join('、')}</span>
                <span className="text-[12.5px] text-ink-3">
                  {formatTime(c.createdAt)} · {c.operatorName} · {(c.methods ?? []).map((m) => CHECKOUT_METHOD_LABELS[m]).join(' + ') || '免收'}
                </span>
                <span className="flex-1" />
                {c.backfillSlipNo && <Badge tone="lake">补录 · {c.backfillSlipNo}</Badge>}
                {c.refundedAmount > 0 && <Badge tone="ember">已退 {formatYuan(c.refundedAmount)}</Badge>}
                {c.status === 'voided' && <Badge tone="clay">已反结账</Badge>}
                <Money cents={c.totalAmount} className={cn('font-bold', c.status === 'voided' && 'line-through opacity-60')} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {!openId && <DayRefunds date={date} open={open} onOpen={setOpenId} />}
    </Dialog>
  );
}

/** 这一天开的退款单（原单可能是之前的营业日）：点开回到原结账单 */
function DayRefunds({ date, open, onOpen }: { date: string; open: boolean; onOpen: (checkoutId: number) => void }) {
  const list = useQuery({
    queryKey: ['frontdesk', 'refunds', date],
    queryFn: () => api.get<RefundSummary[]>(`/api/frontdesk/refunds?date=${date}`),
    enabled: open,
  });
  const rows = list.data ?? [];
  if (rows.length === 0) return null;
  return (
    <div className="mt-4" data-testid="day-refunds">
      <p className="mb-1.5 text-[13px] font-bold text-ink-2">这一天的退款单</p>
      <ul className="divide-y divide-line rounded-lg border border-line">
        {rows.map((r) => (
          <li key={r.id}>
            <button type="button" onClick={() => onOpen(r.checkoutId)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-left hover:bg-paper-2/60">
              <span className="num font-bold">{r.refundNo}</span>
              <span className="text-[12.5px] text-ink-3">
                原单 {r.checkoutNo} · {formatTime(r.createdAt)} · {r.operatorName}
              </span>
              <span className="flex-1" />
              {r.status === 'voided' && <Badge tone="clay">已作废</Badge>}
              <Money cents={r.amount} className={cn('font-bold text-ember', r.status === 'voided' && 'line-through opacity-60')} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CheckoutDetailView({ id, onBack }: { id: number; onBack: () => void }) {
  const detail = useCheckout(id);
  const can = useCan();
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const refresh = useRefreshFrontdesk();
  const shiftReady = useShiftReady(true);
  const [voiding, setVoiding] = useState(false);
  const [requestingVoid, setRequestingVoid] = useState(false);
  // 退款单（v0.7.20）：这张单上有结果待确认的退款时直接打开退款区处理；8.2.30 退款申请同样
  const pendingAll = useFrontdeskPending();
  const pendingRefund = pendingFor(pendingAll, 'checkout_refund', null, { checkoutId: id }) ?? pendingFor(pendingAll, 'cashier_request', null, { checkoutId: id });
  const [refunding, setRefunding] = useState(false);
  const showRefund = refunding || !!pendingRefund;
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const d = detail.data;
  // 撤销与反结账时限（默认 48 小时）：超过只有店主可以反结账（服务端同样核对）
  const windowHours = session.rules.reversalWindowHours;
  const pastWindow = !!d && windowHours !== null && Date.now() - new Date(d.createdAt).getTime() > windowHours * 3_600_000;
  const blockedByWindow = pastWindow && session.staff.role !== 'owner';
  const cashRefund = d?.payments.filter((pm) => pm.method === 'cash').reduce((n, pm) => n + pm.amount, 0) ?? 0;
  const hasRefund = (d?.refunds ?? []).some((r) => r.status === 'completed');
  // 跨钱箱退款（店主 2026-10-30 定）：原单收了现金时选从哪个钱箱退，退款记到那个钱箱当班的班次
  const drawers = useQuery({
    queryKey: ['frontdesk', 'refund-shifts', id],
    queryFn: () => api.get<RefundShiftOptions>(`/api/frontdesk/checkouts/${id}/refund-shifts`),
    enabled: voiding && cashRefund > 0,
  });
  const [drawer, setDrawer] = useState<number | null>(null);
  useEffect(() => {
    const data = drawers.data;
    if (data) setDrawer((cur) => (cur !== null && data.shifts.some((x) => x.id === cur) ? cur : data.suggested));
  }, [drawers.data]);
  const chosen = drawers.data?.shifts.find((x) => x.id === drawer) ?? null;
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post<CheckoutDetail>(`/api/frontdesk/checkouts/${id}/void`, { reason: reason.trim(), ...(cashRefund > 0 && drawer !== null ? { refundShiftId: drawer } : {}) });
      const restored = d && isTableCheckout(d) ? '这几桌恢复为用餐中' : '客人恢复为在店未结';
      toast({
        tone: 'success',
        title: `已反结账 ${d?.checkoutNo ?? ''}`,
        body: cashRefund ? `${restored}；退给客人的现金 ¥${(cashRefund / 100).toFixed(2)} 计入${chosen && !chosen.mine ? ` ${chosen.staffName} ` : '你'}当班的交班表` : `${restored}，可更正后重新结账`,
      });
      setVoiding(false);
      void qc.invalidateQueries({ queryKey: ['frontdesk'] });
      void qc.invalidateQueries({ queryKey: ['dining'] });
      void qc.invalidateQueries({ queryKey: ['member'] });
      invalidateRevenue(qc);
      refresh();
    } catch (e) {
      setError(errorMessage(e));
      if (e instanceof ApiError && SHIFT_ERRORS.includes(e.code)) void qc.invalidateQueries({ queryKey: shiftKeys.all });
      if (e instanceof ApiError && e.code.startsWith('REFUND_SHIFT')) void drawers.refetch();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      <Button size="sm" variant="ghost" onClick={onBack}>
        ← 返回列表
      </Button>
      {!d ? (
        <Skeleton className="h-40" />
      ) : (
        <>
          <CheckoutReceipt detail={d} />
          <div className="flex flex-wrap gap-2">
            <PrintButton path={`/print/checkout/${d.id}`} testId="checkout-reprint">
              打印结账单
            </PrintButton>
            <NetPrintButton doc={{ type: 'checkout', id: d.id }} testId="checkout-renetprint" />
            {/* 8.0.21 开票申请：按实收开（储值、券、优惠、挂账不在这里开） */}
            <InvoiceRequestButton sourceType="checkout" sourceId={d.id} size="md" />
          </div>
          <RefundsList refunds={d.refunds ?? []} onChanged={() => void detail.refetch()} />
          {d.status === 'completed' && can('frontdesk.refund') && !voiding && !showRefund && (
            <Button variant="secondary" icon={<Undo2 className="size-4" />} onClick={() => setRefunding(true)} data-testid="checkout-refund">
              部分退款（开退款单）
            </Button>
          )}
          {/* 8.2.30（CM-5）：没有「开退款单」「反结账」权限的收银员提交申请，值班经理批准时再执行 */}
          {d.status === 'completed' && !can('frontdesk.refund') && can('frontdesk.checkout') && !voiding && !showRefund && !requestingVoid && (
            <Button variant="secondary" icon={<Undo2 className="size-4" />} onClick={() => setRefunding(true)} data-testid="checkout-refund-request">
              申请部分退款
            </Button>
          )}
          {d.status === 'completed' && !can('frontdesk.checkoutVoid') && can('frontdesk.checkout') && !hasRefund && !voiding && !showRefund && !requestingVoid && (
            <Button variant="secondary" icon={<Undo2 className="size-4" />} onClick={() => setRequestingVoid(true)} data-testid="checkout-void-request">
              申请反结账
            </Button>
          )}
          {/* 申请人看自己提交的申请、撤回（Codex 审查 1d6d77e：之前没有入口进「收银申请 · 我提交的」） */}
          {(!can('frontdesk.refund') || !can('frontdesk.checkoutVoid')) && can('frontdesk.checkout') && (
            <Link to="/crm/cashier-requests?tab=mine" className="self-center text-[12.5px] font-semibold text-pine underline-offset-2 hover:underline" data-testid="checkout-my-requests">
              我提交的申请
            </Link>
          )}
          {requestingVoid && <VoidRequestForm checkoutId={d.id} checkoutNo={d.checkoutNo} onClose={() => setRequestingVoid(false)} />}
          {showRefund && d.status === 'completed' && (
            <RefundPanel
              asRequest={!can('frontdesk.refund')}
              checkoutId={d.id}
              checkoutNo={d.checkoutNo}
              onClose={() => {
                setRefunding(false);
                void detail.refetch();
              }}
              DrawerPicker={({ options, value, onChange, onRefetch }) => (
                <RefundDrawerPicker query={{ isPending: !options, error: null, data: options, refetch: onRefetch }} value={value} onChange={onChange} />
              )}
            />
          )}
          {d.status === 'completed' && can('frontdesk.checkoutVoid') && blockedByWindow && (
            <Notice tone="warning" icon={<Undo2 className="size-4" />} title={`已超过反结账时限（结账后 ${describeHours(windowHours!)}内）`}>
              这张单只能由店主反结账；需要退款或更正时请联系店主。
            </Notice>
          )}
          {d.status === 'completed' && can('frontdesk.checkoutVoid') && hasRefund && (
            <Notice tone="info" title="这张单已有退款单，不能再反结账">
              还要退请继续开退款单；登记错的退款单当天、钱箱还没交班时可以先作废。
            </Notice>
          )}
          {d.status === 'completed' && can('frontdesk.checkoutVoid') && !blockedByWindow && !voiding && !showRefund && !hasRefund && (
            <Button variant="secondary" icon={<Undo2 className="size-4" />} onClick={() => setVoiding(true)} data-testid="checkout-void">
              反结账
            </Button>
          )}
          {voiding && (
            <div className="space-y-2 rounded-lg border border-clay/30 bg-clay-soft/40 p-3">
              {cashRefund === 0 && <ShiftGate action="反结账" />}
              <p className="text-[13px] text-ink-2">
                {isTableCheckout(d)
                  ? '反结账后：储值消费按原单撤销，团购券登记作废，这几桌恢复为用餐中（桌台须仍空闲），可以继续点单或更正后重新结账。'
                  : '反结账后：储值消费按原单撤销，团购券登记作废，门票明细作废，客人恢复为在店未结（手牌须仍空闲）；重新结账时门票按第一次结账的时刻计算。'}
                {cashRefund ? ` 原单收了现金 ¥${(cashRefund / 100).toFixed(2)}：选从哪个钱箱退给客人，计入那个钱箱当班的交班表（扣减应有现金）。` : ''}
                扫码、银行卡、团购请在商户后台原路退回并登记退款单号。
              </p>
              {cashRefund > 0 && <RefundDrawerPicker query={drawers} value={drawer} onChange={setDrawer} />}
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="反结账原因（至少 2 个字），例如：收款方式记错" maxLength={200} aria-label="反结账原因" />
              <div className="flex gap-2">
                <Button
                  variant="danger"
                  disabled={reason.trim().length < 2 || (cashRefund > 0 ? drawer === null : !shiftReady.ready)}
                  loading={busy}
                  onClick={() => void run()}
                  data-testid="checkout-void-confirm"
                >
                  确认反结账
                </Button>
                <Button variant="ghost" onClick={() => setVoiding(false)} disabled={busy}>
                  取消
                </Button>
              </div>
              {error && <Notice tone="error" title={error} />}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** 跨钱箱退款：退给客人的现金从哪个钱箱出（此刻当班的班次）；默认原单收款的班次，已交班时是自己的班次 */
function RefundDrawerPicker({
  query,
  value,
  onChange,
}: {
  query: Pick<UseQueryResult<RefundShiftOptions>, 'isPending' | 'error' | 'data'> & { refetch: () => unknown };
  value: number | null;
  onChange: (id: number) => void;
}) {
  if (query.isPending) return <Skeleton className="h-16" />;
  if (query.error) return <Notice tone="error" title={errorMessage(query.error)} />;
  const list = query.data!.shifts;
  if (list.length === 0) {
    return (
      <div data-testid="refund-drawer-none">
        <Notice tone="warning" title="现在没有当班的钱箱">
          退给客人的现金要记到当班的交班表里：先开班（登记钱箱里的备用金），再反结账。
          <StartShiftForm compact onStarted={() => void query.refetch()} />
        </Notice>
      </div>
    );
  }
  return (
    <div role="radiogroup" aria-label="从哪个钱箱退现金" className="space-y-1.5" data-testid="refund-drawer">
      <p className="text-[12.5px] font-bold text-ink-2">从哪个钱箱退现金</p>
      {list.map((x) => (
        <button
          key={x.id}
          type="button"
          role="radio"
          aria-checked={value === x.id}
          onClick={() => onChange(x.id)}
          className={cn(
            'flex w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-3 py-2 text-left text-[13px]',
            value === x.id ? 'border-pine bg-pine-tint' : 'border-line bg-card hover:border-line-strong',
          )}
          data-testid={`refund-drawer-${x.shiftNo}`}
        >
          <span className="font-bold">{x.drawerName ?? `${x.staffName}的钱箱`}</span>
          <span className="text-[12px] text-ink-3">
            班次 {x.shiftNo} · {formatTime(x.startedAt)} 开班
          </span>
          {x.original && <Badge tone="pine">原单收款的班次</Badge>}
          {x.mine && <Badge tone="lake">{x.drawerName ? '你在这个钱箱' : '你的班次'}</Badge>}
        </button>
      ))}
    </div>
  );
}

/**
 * 改票种（在店期间）：之后结账按新票种（选定时的票价）计算门票。
 * 改成更便宜的票种或免票要值班经理及以上当场授权并填原因（R1.2，店主 2026-10-29 签认）。
 */
export function TicketDialog({ open, visit, onClose, onDone }: { open: boolean; visit: VisitDetail; onClose: () => void; onDone: (v: VisitDetail) => void }) {
  const types = useTicketTypes();
  const [pick, setPick] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [grant, setGrant] = useState<TicketGrant | null>(null);
  const [authorizing, setAuthorizing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useResetOnOpen(open, () => {
    setPick(visit.ticket?.typeId ?? null);
    setReason('');
    setGrant(null);
    setError(null);
  }, [visit]);
  const options = useMemo(() => types.data ?? [], [types.data]);
  const type = options.find((t) => t.id === pick) ?? null;
  const current = visit.ticket ? { price12h: visit.ticket.price12h, price24h: visit.ticket.price24h } : null;
  const needsGrant = !!type && pick !== visit.ticket?.typeId && ticketChangeNeedsGrant(type, current);
  const item = { tagCode: visit.tag.code, ticketTypeId: pick ?? 0 };
  const granted = !!grant && ticketGrantCovers(grant.scope, [item]) && new Date(grant.expiresAt).getTime() > Date.now();
  const run = async () => {
    if (!pick) return;
    setBusy(true);
    setError(null);
    try {
      onDone(await api.post<VisitDetail>(`/api/frontdesk/visits/${visit.id}/ticket`, { ticketTypeId: pick, grantId: needsGrant && grant ? grant.grantId : null }));
    } catch (e) {
      setError(errorMessage(e));
      if (e instanceof ApiError && e.code.startsWith('GRANT_')) setGrant(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title={`${visit.ticket ? '改票种' : '选择票种'} · ${visit.tag.code}`}
      description="门票离店结账时按在店时长计算：每 12 小时跳一档（12 小时档 → 24 小时档 → 24 + 12 …）；改成更便宜的票种或免票要值班经理授权"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" disabled={!pick || pick === visit.ticket?.typeId || (needsGrant && !granted)} loading={busy} onClick={() => void run()} data-testid="ticket-confirm">
            确认
          </Button>
        </>
      }
    >
      <ul className="space-y-2" role="radiogroup" aria-label="票种">
        {options.map((t) => (
          <li key={t.id}>
            <button
              type="button"
              role="radio"
              aria-checked={pick === t.id}
              onClick={() => {
                setPick(t.id);
                setError(null);
              }}
              className={cn('flex w-full items-center gap-3 rounded-lg border px-4 py-3 text-left', pick === t.id ? 'border-pine bg-pine-tint' : 'border-line bg-card hover:border-line-strong')}
            >
              <Ticket className={cn('size-4', pick === t.id ? 'text-pine' : 'text-ink-3')} />
              <span className="min-w-0 flex-1">
                <span className="block text-[14px] font-bold">{t.name}</span>
                {t.note && <span className="block text-[12px] text-ink-3">{t.note}</span>}
              </span>
              <span className="num text-right text-[12.5px] text-ink-2">
                {t.price12h || t.price24h ? (
                  <>
                    12 小时 <Money cents={t.price12h} className="font-bold" /> · 24 小时 <Money cents={t.price24h} className="font-bold" />
                  </>
                ) : (
                  '免票'
                )}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {needsGrant && type && (
        <div className="mt-3 space-y-2 rounded-lg border border-yuzu-deep/25 bg-yuzu-tint/60 p-3" data-testid="ticket-grant">
          <p className="text-[13px] text-ink-2">
            改成「{type.name}」{isFreeTicket(type) ? '是免票' : '比原来的票种便宜'}，需要值班经理、店总或店主当场授权，并填写原因。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              fullWidth={false}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setGrant(null);
              }}
              placeholder={isFreeTicket(type) ? '原因（必填），例如：1 米以下儿童' : '原因（必填），例如：接待时选错票种'}
              maxLength={100}
              className="h-9 min-w-0 flex-1 basis-48 text-[13px]"
              aria-label="降档原因"
            />
            {granted ? (
              <Badge tone="pine" className="h-8 px-3 text-[12.5px]">
                <ShieldCheck className="size-3.5" /> {grant!.approverName}已授权
              </Badge>
            ) : (
              <Button size="sm" variant="primary" icon={<ShieldCheck className="size-3.5" />} disabled={reason.trim().length < 2} onClick={() => setAuthorizing(true)} data-testid="ticket-authorize">
                请值班经理授权
              </Button>
            )}
          </div>
        </div>
      )}
      {error && <Notice tone="error" title={error} className="mt-3" />}
      {authorizing && type && (
        <AuthorizeDialog<TicketGrantRequest>
          open
          request={{ purpose: 'ticket_discount', scope: { items: [item], reason: reason.trim() } }}
          lines={[`手牌 ${visit.tag.code}：${visit.ticket?.name ?? '未选票种'} → ${type.name}`, `原因：${reason.trim()}`]}
          onClose={() => setAuthorizing(false)}
          onGranted={(g) => {
            setGrant(g);
            setAuthorizing(false);
          }}
        />
      )}
    </Dialog>
  );
}
