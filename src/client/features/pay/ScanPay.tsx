// 扫码收款（8.0.21，docs/INTEGRATIONS_V8021.md 第 2 节，CW-G）：B 扫 C。
//   · ScanPayButton / ScanPayDialog：结账、充值的「微信 / 支付宝」那一笔点「扫码收款」→ 扫客人的付款码（扫码枪像键盘一样输入、回车）
//     → 到账以后这一笔锁定（金额、方式、参考号 = 支付方单号），照常点结账 / 充值；要输密码的每 3 秒查一次，最多 60 秒；
//     结果不确定（断网、超时）的按操作编号查回，查不到可以确认作废（之后原请求即使到达也不生效）。
//     也可以挑一笔「收了钱没入账」的（同方式、同金额）用在这一次。
//   · UnsettledPayBanner：前台顶上「有 N 笔扫码收款还没入账」，可以原路退回；原路退款失败的重试或改「线下已退」。
// 编号先存在本机再发（存不了就不发），刷新以后还能查回。不存付款码。

import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { QrCode, ScanLine } from 'lucide-react';
import {
  AUTH_CODE_PATTERN,
  PAY_OFFLINE_METHODS,
  PAY_REFUND_FAILED_HINT,
  PAY_REFUND_STATUS_LABELS,
  PAY_TX_STATUS_LABELS,
  SCAN_SELF_REFUND_MINUTES,
  scanPayUsable,
  type PayOfflineMethod,
  type PayProvider,
  type PayPurpose,
  type PayTerminalStatus,
  type PayTxView,
} from '@shared/integrations';
import type { RefundShiftOptions } from '@shared/checkout';
import { PAYMENT_METHOD_LABELS } from '@shared/labels';
import { formatYuan } from '@shared/money';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useCan, useSession } from '../../lib/session';
import { formatDateTime, uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { ReasonDialog } from '../../components/ReasonDialog';
import { useToast } from '../../components/Toast';
import { LoadFailed } from '../../components/LoadFailed';
import { Badge, Button, Input, Notice, Spinner } from '../../components/ui';
import { RefundDrawerPicker } from '../shift/RefundDrawerPicker';

export const payKeys = { status: ['pay', 'status'] as const, open: ['pay', 'open'] as const };

export function usePayTerminalStatus(enabled = true) {
  const can = useCan();
  const active = enabled && (can('frontdesk.checkout') || can('recharge.create'));
  const q = useQuery({
    queryKey: payKeys.status,
    queryFn: () => api.get<PayTerminalStatus>('/api/pay/terminal/status'),
    enabled: active,
    staleTime: 60_000,
  });
  // 收银台改版 CX74：通道出故障时手工登记微信 / 支付宝自动放开，页面在前台时半分钟看一次（第一次由上面的查询取）
  useLivePoll(
    async () => {
      if (active) await q.refetch();
    },
    [active],
    { intervalMs: 30_000, delayMs: 30_000 },
  );
  return q;
}

export const useOpenPayTxs = (enabled = true) => useQuery({ queryKey: payKeys.open, queryFn: () => api.get<PayTxView[]>('/api/pay/terminal/open'), enabled, refetchInterval: 30_000 });

const PENDING_KEY = 'yuzu.payTerminal.pending';
export interface PendingScan {
  key: string;
  provider: PayProvider;
  purpose: PayPurpose;
  amountCents: number;
  at: string;
}
export function savePending(p: PendingScan | null): boolean {
  try {
    if (p) localStorage.setItem(PENDING_KEY, JSON.stringify(p));
    else localStorage.removeItem(PENDING_KEY);
    return p ? localStorage.getItem(PENDING_KEY) === JSON.stringify(p) : true;
  } catch {
    return false;
  }
}
export function loadPending(): PendingScan | null {
  try {
    const v = localStorage.getItem(PENDING_KEY);
    return v ? (JSON.parse(v) as PendingScan) : null;
  } catch {
    return null;
  }
}

/** 收银台改版 CX54：结账扫码是为哪几张手牌（来访）或哪几桌（开台）收的；没入账的钱只回这几张，挪去别的要值班经理授权 */
export interface PayScope {
  visitIds?: readonly number[];
  tableSessionIds?: readonly number[];
}
const scopeBody = (s?: PayScope) => (s?.visitIds?.length ? { visitIds: [...s.visitIds] } : s?.tableSessionIds?.length ? { tableSessionIds: [...s.tableSessionIds] } : {});
/** 这笔扫码是不是为这次结账收的（没记范围的旧交易不限） */
export const ownScan = (t: PayTxView, s?: PayScope) =>
  !t.scope || (t.scope.visitIds.length > 0 ? t.scope.visitIds.some((x) => s?.visitIds?.includes(x)) : t.scope.tableSessionIds.some((x) => s?.tableSessionIds?.includes(x)));
const scopeText = (t: PayTxView) => (t.scope ? (t.scope.tagCodes.length ? `手牌 ${t.scope.tagCodes.join('、')}` : `桌台 ${t.scope.tableNames.join('、')}`) : '');

/** 结账、充值那一笔旁边的按钮：配置了扫码收款、门店开着才显示 */
export function ScanPayButton({
  provider,
  amountCents,
  purpose,
  disabled,
  maxCents,
  scope,
  onPaid,
}: {
  provider: PayProvider;
  amountCents: number | null;
  purpose: PayPurpose;
  disabled?: boolean;
  /** CX51：扫码金额不能超过「还差」（结账时传这一笔最多能收多少） */
  maxCents?: number | null;
  /** CX54：结账时这次结的手牌或桌台 */
  scope?: PayScope;
  /** 到账（或用了没入账的那一笔）；挪用别的手牌的带上当场授权 */
  onPaid: (tx: PayTxView, reuseGrantId?: string) => void;
}) {
  const status = usePayTerminalStatus();
  const [open, setOpen] = useState(false);
  if (!scanPayUsable(status.data)) return null;
  const over = maxCents !== undefined && maxCents !== null && !!amountCents && amountCents > maxCents;
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        icon={<ScanLine className="size-3.5" />}
        title={over ? `扫码金额不能超过还差的 ${formatYuan(Math.max(0, maxCents!))}` : undefined}
        disabled={disabled || !amountCents || amountCents <= 0 || over}
        onClick={() => setOpen(true)}
        data-testid={`scan-pay-${provider}`}
      >
        扫码收款
      </Button>
      <ScanPayDialog
        open={open}
        onClose={() => setOpen(false)}
        provider={provider}
        amountCents={amountCents ?? 0}
        purpose={purpose}
        scope={scope}
        onPaid={(tx, grantId) => {
          setOpen(false);
          onPaid(tx, grantId);
        }}
      />
    </>
  );
}

export function ScanPayDialog({
  open,
  onClose,
  provider,
  amountCents,
  purpose,
  scope,
  onPaid,
}: {
  open: boolean;
  onClose: () => void;
  provider: PayProvider;
  amountCents: number;
  purpose: PayPurpose;
  scope?: PayScope;
  onPaid: (tx: PayTxView, reuseGrantId?: string) => void;
}) {
  const qc = useQueryClient();
  const [authCode, setAuthCode] = useState('');
  const [tx, setTx] = useState<PayTxView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState<PendingScan | null>(null);
  const [pollUntil, setPollUntil] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const openTxs = useOpenPayTxs(open);
  // CX54：结账的钱与充值的钱不能互挪；别的手牌（桌）的要值班经理授权才能挪来
  const free = (openTxs.data ?? []).filter((t) => t.status === 'paid' && !t.consumed && t.refundCents === 0 && t.provider === provider && t.amountCents === amountCents && t.purpose === purpose);
  const reusable = free.filter((t) => purpose !== 'checkout' || ownScan(t, scope));
  const others = purpose === 'checkout' && (scope?.visitIds?.length || scope?.tableSessionIds?.length) ? free.filter((t) => !ownScan(t, scope)) : [];
  const [reuseFor, setReuseFor] = useState<PayTxView | null>(null);
  const [reuseReason, setReuseReason] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setAuthCode('');
    setTx(null);
    setError(null);
    setUncertain(loadPending());
    setTimeout(() => input.current?.focus(), 50);
  }, [open]);

  // 支付中：每 3 秒查一次，最多 60 秒
  useEffect(() => {
    if (!tx || tx.status !== 'paying' || Date.now() > pollUntil) return;
    const t = setTimeout(async () => {
      try {
        const next = await api.get<PayTxView>(`/api/pay/terminal/${tx.id}`);
        setTx(next);
        if (next.status === 'paid') finish(next);
      } catch {
        setTx({ ...tx });
      }
    }, 3_000);
    return () => clearTimeout(t);
  }, [tx, pollUntil]);

  const finish = (t: PayTxView) => {
    savePending(null);
    void qc.invalidateQueries({ queryKey: payKeys.open });
    if (t.status === 'paid') onPaid(t);
  };

  const submit = async () => {
    if (!AUTH_CODE_PATTERN.test(authCode.trim())) return setError('付款码不对（16–24 位数字），请重新扫');
    const pending: PendingScan = { key: uuid(), provider, purpose, amountCents, at: new Date().toISOString() };
    if (!savePending(pending)) return setError('本机存不了操作编号（浏览器存储被关了），这笔不能扫码收款；请手选微信 / 支付宝并核实到账');
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<PayTxView>(
        '/api/pay/terminal',
        { clientKey: pending.key, provider, purpose, amountCents, authCode: authCode.trim(), ...(purpose === 'checkout' ? scopeBody(scope) : {}) },
        { timeoutMs: 30_000 },
      );
      setTx(r);
      setAuthCode('');
      if (r.status === 'paying') setPollUntil(Date.now() + 60_000);
      else {
        if (r.status !== 'paid') savePending(null);
        finish(r);
      }
    } catch (e) {
      if (e instanceof UncertainError) setUncertain(pending);
      else {
        savePending(null);
        setError(errorMessage(e));
      }
    } finally {
      setBusy(false);
    }
  };

  /** 结果待确认：按编号查回；查不到可以确认作废 */
  const lookup = async () => {
    if (!uncertain) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.get<PayTxView>(`/api/pay/terminal/by-key/${uncertain.key}`);
      setUncertain(null);
      setTx(r);
      if (r.status === 'paying') setPollUntil(Date.now() + 60_000);
      else finish(r);
    } catch (e) {
      setError(`${errorMessage(e)}。不能断定没扣客人的钱：可以再查一次，或撤销这次扫码（撤销以后它就算晚到也不会生效）`);
    } finally {
      setBusy(false);
    }
  };
  /**
   * CX57「撤销这次扫码」：结果不确定或客人还在输密码时，撤销了才能关掉换别的收款方式。
   * 知道是哪一笔的去支付方撤单；只知道编号的先确认作废（晚到也不生效），作废时服务器已有这一笔且还在支付中的再去撤单。
   */
  const cancel = async () => {
    const paying = tx?.status === 'paying' ? tx : null;
    if (busy || (!uncertain && !paying)) return;
    setBusy(true);
    setError(null);
    try {
      let r: PayTxView | null;
      if (paying) r = await api.post<PayTxView>(`/api/pay/terminal/${paying.id}/cancel`, {});
      else {
        const a = await api.post<{ abandoned: boolean; tx: PayTxView | null }>(`/api/pay/terminal/by-key/${uncertain!.key}/abandon`, {});
        r = a.tx?.status === 'paying' ? await api.post<PayTxView>(`/api/pay/terminal/${a.tx.id}/cancel`, {}) : a.tx;
      }
      setUncertain(null);
      if (r) {
        setTx(r);
        if (r.status === 'paying') setPollUntil(Date.now() + 60_000);
        else finish(r);
      } else {
        savePending(null);
        setTx(null);
        setError('已撤销这次扫码：没收客人的钱，可以重新扫码，或关掉换别的方式');
      }
    } catch (e) {
      setError(`${errorMessage(e)}。还没撤销成：可以再试一次，或先查结果`);
    } finally {
      setBusy(false);
    }
  };
  /** 结果不确定、客人还在输密码时不能关（关了就能换别的收款方式，CX57） */
  const held = !!uncertain || tx?.status === 'paying';

  const label = PAYMENT_METHOD_LABELS[provider];
  return (
    <Dialog
      open={open}
      onClose={busy || held ? () => {} : onClose}
      title={`${label}扫码收款 · ${formatYuan(amountCents)}`}
      description={`请客人打开${label}的付款码，用扫码枪扫一下（或手动输入码下面的数字后回车）。到账以后这一笔自动填好，照常${purpose === 'checkout' ? '结账' : '充值'}。`}
      footer={
        <>
          {held && <span className="mr-auto text-[12.5px] text-clay">这一笔还没结果：先查结果，或撤销这次扫码，才能换别的方式</span>}
          {tx?.status === 'paying' && (
            <Button variant="secondary" disabled={busy} onClick={() => void cancel()} data-testid="scan-pay-cancel">
              撤销这次扫码
            </Button>
          )}
          <Button variant="ghost" onClick={onClose} disabled={busy || held}>
            关闭
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {uncertain ? (
          <Notice tone="warning" title={`上一次扫码（${formatYuan(uncertain.amountCents)}）没收到结果`}>
            <p className="mb-2">先查一下：查到了就按查到的为准；查不到的不能断定没扣钱。</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" loading={busy} onClick={() => void lookup()} data-testid="scan-pay-lookup">
                查一下
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void cancel()} data-testid="scan-pay-abandon">
                撤销这次扫码
              </Button>
            </div>
          </Notice>
        ) : tx ? (
          <TxState tx={tx} polling={tx.status === 'paying' && Date.now() <= pollUntil} />
        ) : null}
        {(!tx || tx.status === 'failed' || tx.status === 'closed') && !uncertain && (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <Input
              ref={input}
              value={authCode}
              inputMode="numeric"
              autoComplete="off"
              placeholder="扫付款码"
              onChange={(e) => setAuthCode(e.target.value.replace(/\D/g, ''))}
              className="num h-11 text-[16px] tracking-wider"
              aria-label="付款码"
              data-testid="scan-pay-code"
            />
            <Button type="submit" variant="primary" icon={<QrCode className="size-4" />} loading={busy} disabled={!authCode} data-testid="scan-pay-submit">
              收款
            </Button>
          </form>
        )}
        {error && <Notice tone="error" title={error} />}
        {openTxs.isError && !openTxs.data && !tx && (
          <LoadFailed
            title="收了钱没入账的扫码收款查不到（有的话直接用，不用再扫一次），请检查网络"
            onRetry={() => void openTxs.refetch()}
            retrying={openTxs.isFetching}
            testId="scan-pay-reusable-error"
          />
        )}
        {reusable.length > 0 && !tx && (
          <div className="rounded-lg border border-line p-2 text-[13px]" data-testid="scan-pay-reusable">
            <p className="mb-1 font-semibold text-ink-2">收了钱还没入账的（同方式、同金额），可以直接用：</p>
            {reusable.map((t) => (
              <div key={t.id} className="flex items-center gap-2">
                <span className="num">{t.providerTradeNo}</span>
                <span className="text-ink-3">
                  {t.staffName} · {formatDateTime(t.paidAt ?? t.createdAt)}
                </span>
                <span className="flex-1" />
                <Button size="sm" variant="secondary" onClick={() => onPaid(t)}>
                  用这一笔
                </Button>
              </div>
            ))}
          </div>
        )}
        {others.length > 0 && !tx && (
          <div className="rounded-lg border border-line p-2 text-[13px]" data-testid="scan-pay-others">
            <p className="mb-1 font-semibold text-ink-2">别的手牌收了钱还没入账的（同方式、同金额）：只能回原来的手牌，挪来要值班经理授权</p>
            {others.map((t) => (
              <div key={t.id} className="flex items-center gap-2">
                <span className="num">{t.providerTradeNo}</span>
                <span className="text-ink-3">
                  {scopeText(t)} · {t.staffName} · {formatDateTime(t.paidAt ?? t.createdAt)}
                </span>
                <span className="flex-1" />
                <Button size="sm" variant="ghost" onClick={() => setReuseFor(t)} data-testid={`scan-pay-reuse-${t.id}`}>
                  挪来用（要授权）
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
      <ReasonDialog
        open={!!reuseFor && reuseReason === null}
        title={reuseFor ? `把${scopeText(reuseFor)}的扫码钱挪来结这一次` : ''}
        description="没入账的扫码钱只能回原来的手牌；确实要挪（例如扫错了牌、同行的人替付），写清原因，再请值班经理授权。会记进日报。"
        confirmLabel="去授权"
        testId="scan-pay-reuse"
        onClose={() => setReuseFor(null)}
        onConfirm={(reason) => setReuseReason(reason)}
      />
      {reuseFor && reuseReason !== null && (
        <AuthorizeDialog
          open
          request={{
            purpose: 'pay_tx_reuse',
            scope: { txId: reuseFor.id, visitIds: [...(scope?.visitIds ?? [])].sort((a, b) => a - b), tableSessionIds: [...(scope?.tableSessionIds ?? [])].sort((a, b) => a - b), reason: reuseReason },
          }}
          lines={[`${scopeText(reuseFor)} 的${label}扫码 ${formatYuan(reuseFor.amountCents)}（${reuseFor.providerTradeNo ?? reuseFor.outTradeNo}）`, `挪来结这一次 · 原因：${reuseReason}`]}
          onClose={() => {
            setReuseFor(null);
            setReuseReason(null);
          }}
          onGranted={(g) => {
            const t = reuseFor;
            setReuseFor(null);
            setReuseReason(null);
            onPaid(t, g.grantId);
          }}
        />
      )}
    </Dialog>
  );
}

function TxState({ tx, polling }: { tx: PayTxView; polling: boolean }) {
  if (tx.status === 'paid')
    return (
      <Notice tone="success" title={`已到账 ${formatYuan(tx.amountCents)}`}>
        支付方单号 {tx.providerTradeNo}
      </Notice>
    );
  if (tx.status === 'paying')
    return (
      <Notice tone="info" title="等客人在手机上输密码……" icon={polling ? <Spinner /> : undefined} data-testid="scan-pay-paying">
        {polling ? '每 3 秒查一次。' : '一分钟还没结果：先别重扫，系统会继续去支付方查，5 分钟没结果自动撤单；可以先关掉，之后在前台顶上的提示里看结果。'}
      </Notice>
    );
  return (
    <Notice tone="error" title={`${PAY_TX_STATUS_LABELS[tx.status]}：${tx.failReason ?? ''}`}>
      可以请客人换一个付款码重扫。
    </Notice>
  );
}

/**
 * CX53：结账里已扫码到账的一笔不能删，只能整笔「退回这笔」（原路退回客人），确认只能用鼠标点（防键盘连按误退）。
 * CX55：收银员能退自己 30 分钟内、本班扫的（服务端核对班次），其余要值班经理。
 */
export function ScanRefundButton({ tx, disabled, onRefunded }: { tx: PayTxView; disabled?: boolean; onRefunded: () => void }) {
  const can = useCan();
  const me = useSession().staff;
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // 同一笔退款用同一个操作编号：超时以后再点一次，服务端只退一次
  const [key, setKey] = useState(uuid);
  const allowed = canRefundScan(tx, me.id, can('frontdesk.refund'));
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        disabled={disabled || !allowed}
        title={allowed ? undefined : `超过 ${SCAN_SELF_REFUND_MINUTES} 分钟或不是你扫的：请值班经理退`}
        onClick={() => setOpen(true)}
        data-testid={`scan-refund-${tx.id}`}
      >
        退回这笔
      </Button>
      <ReasonDialog
        open={open}
        onClose={() => !busy && setOpen(false)}
        title={`退回这笔 ${PAYMENT_METHOD_LABELS[tx.provider]} ${formatYuan(tx.amountCents)}`}
        description="整笔原路退回客人的微信 / 支付宝，退了以后这一笔从收款里去掉，不能再用。不要另给客人现金。"
        confirmLabel="退回这笔"
        danger
        busy={busy}
        pointerOnly
        testId="scan-refund"
        onConfirm={(reason) => {
          setBusy(true);
          api
            .post<PayTxView>(`/api/pay/terminal/${tx.id}/refund`, { clientKey: key, reason })
            .then(() => {
              setKey(uuid());
              setOpen(false);
              toast({ tone: 'success', title: '已提交原路退回', body: '这一笔已从收款里去掉' });
              onRefunded();
            })
            .catch((e: unknown) => toast({ tone: 'error', title: errorMessage(e), body: e instanceof UncertainError ? '没收到结果：再点一次「退回这笔」，同一笔只会退一次' : undefined }))
            .finally(() => {
              setBusy(false);
              void qc.invalidateQueries({ queryKey: payKeys.open });
            });
        }}
      />
    </>
  );
}

/** 前台顶上：收了钱没入账、还在支付中、原路退款失败的 */
export function UnsettledPayBanner() {
  const can = useCan();
  const me = useSession().staff;
  const status = usePayTerminalStatus();
  const on = !!status.data && status.data.mode !== 'off';
  const list = useOpenPayTxs(on);
  const [open, setOpen] = useState(false);
  const rows = list.data ?? [];
  // 取不回来（也没有上一次的）：写明查不到、可以重试，不当成「没有没入账的」把整条提示藏起来（Codex 审查 0edd8df 后补）
  if (status.isError && !status.data) return <LoadFailed title="扫码收款的状态取不回来，请检查网络" onRetry={() => void status.refetch()} retrying={status.isFetching} testId="unsettled-pay-error" />;
  if (on && list.isError && !list.data)
    return (
      <LoadFailed title="收了钱没入账的扫码收款查不到，请检查网络" onRetry={() => void list.refetch()} retrying={list.isFetching} testId="unsettled-pay-error">
        交班前要处理完没入账的；重试取回来以后再看。
      </LoadFailed>
    );
  if (!on || !rows.length) return null;
  const unconsumed = rows.filter((t) => t.status === 'paid' && !t.consumed && t.refundCents < t.amountCents).length;
  const paying = rows.filter((t) => t.status === 'paying').length;
  const failedRefunds = rows.flatMap((t) => t.refunds.filter((r) => r.status === 'failed' || r.status === 'pending')).length;
  return (
    <>
      <Notice
        tone="warning"
        title={[unconsumed ? `${unconsumed} 笔扫码收款收了钱没入账` : '', paying ? `${paying} 笔还在支付中` : '', failedRefunds ? `${failedRefunds} 笔原路退款没完成` : ''].filter(Boolean).join('，')}
        action={
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)} data-testid="unsettled-pay-open">
            去处理
          </Button>
        }
        data-testid="unsettled-pay-banner"
      >
        没入账的可以在结账、充值的「扫码收款」里挑来用，或原路退回；交班前要处理完。
      </Notice>
      <UnsettledPayDialog open={open} onClose={() => setOpen(false)} rows={rows} canRefund={can('frontdesk.refund')} meId={me.id} />
    </>
  );
}

/** CX55：收银员能退自己 30 分钟内扫的（服务端另核对还在扫码时的班次上），其余要值班经理 */
export function canRefundScan(t: Pick<PayTxView, 'staffId' | 'createdAt'>, meId: number, canRefund: boolean, now = Date.now()): boolean {
  return canRefund || (t.staffId === meId && now - new Date(t.createdAt).getTime() < SCAN_SELF_REFUND_MINUTES * 60_000);
}

function UnsettledPayDialog({ open, onClose, rows, canRefund, meId }: { open: boolean; onClose: () => void; rows: PayTxView[]; canRefund: boolean; meId: number }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [refunding, setRefunding] = useState<PayTxView | null>(null);
  const [voiding, setVoiding] = useState<PayTxView | null>(null);
  const [offline, setOffline] = useState<number | null>(null);
  const [offlineMethod, setOfflineMethod] = useState<PayOfflineMethod | null>(null);
  const [drawer, setDrawer] = useState<number | null>(null);
  const drawers = useQuery({
    queryKey: ['pay-refund-shifts', offline],
    queryFn: () => api.get<RefundShiftOptions>(`/api/pay/refunds/${offline}/refund-shifts`),
    enabled: offline !== null && offlineMethod === 'cash',
  });
  useEffect(() => {
    const d = drawers.data;
    if (d) setDrawer((cur) => (cur !== null && d.shifts.some((x) => x.id === cur) ? cur : d.suggested));
  }, [drawers.data]);
  const openOffline = (id: number) => {
    setOffline(id);
    setOfflineMethod(null);
    setDrawer(null);
  };
  const [key, setKey] = useState(uuid);
  const refresh = () => qc.invalidateQueries({ queryKey: payKeys.open });
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast({ tone: 'success', title: ok });
    } catch (e) {
      toast({ tone: 'error', title: errorMessage(e) });
    } finally {
      await refresh();
    }
  };
  return (
    <>
      <Dialog open={open && !refunding && !voiding && offline === null} onClose={onClose} title="扫码收款待处理" width="max-w-2xl">
        <ul className="divide-y divide-line/70 rounded-lg border border-line text-[13px]" data-testid="unsettled-pay-list">
          {rows.map((t) => (
            <li key={t.id} className="space-y-1 px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={t.status === 'paid' ? 'pine' : t.status === 'paying' ? 'yuzu' : 'neutral'}>{PAY_TX_STATUS_LABELS[t.status]}</Badge>
                <span className="font-semibold">
                  {PAYMENT_METHOD_LABELS[t.provider]} {formatYuan(t.amountCents)}
                </span>
                {t.scope && <span className="text-ink-2">{scopeText(t)}</span>}
                {/* CX52：结账多扫已退回一部分、后来又反结账的，写明还剩多少没入账 */}
                {t.refundCents > 0 && t.refundCents < t.amountCents && (
                  <span className="text-ink-3">
                    已退 {formatYuan(t.refundCents)}，还剩 {formatYuan(t.amountCents - t.refundCents)}
                  </span>
                )}
                <span className="num text-ink-3">{t.providerTradeNo ?? t.outTradeNo}</span>
                <span className="text-ink-3">
                  {t.staffName} · {formatDateTime(t.createdAt)}
                </span>
                <span className="flex-1" />
                {t.status === 'paying' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void act(() => (t.provider === 'bank_card' ? api.post(`/api/pay/pos/${t.id}/query`, {}) : api.get(`/api/pay/terminal/${t.id}`)), '已去支付方查过')}
                  >
                    查结果
                  </Button>
                )}
                {/* POS 推单没结果的（docs/ALLINPAY.md 第 7 节）：在 POS 上核实没刷成以后确认没收 */}
                {t.status === 'paying' && t.provider === 'bank_card' && (canRefund || t.staffId === meId) && (
                  <Button size="sm" variant="secondary" onClick={() => setVoiding(t)} data-testid={`pay-pos-void-${t.id}`}>
                    确认没收
                  </Button>
                )}
                {canRefundScan(t, meId, canRefund) && t.status === 'paid' && !t.consumed && t.refundCents < t.amountCents && (
                  <Button size="sm" variant="secondary" onClick={() => setRefunding(t)} data-testid={`pay-refund-${t.id}`}>
                    原路退回
                  </Button>
                )}
              </div>
              {t.refunds
                .filter((r) => r.status === 'failed' || r.status === 'pending')
                .map((r) => (
                  <div key={r.id} className="flex flex-wrap items-center gap-2 pl-2 text-[12.5px]">
                    <Badge tone="clay">{PAY_REFUND_STATUS_LABELS[r.status]}</Badge>
                    <span>
                      退 {formatYuan(r.amountCents)}
                      {r.refundNo ? `（退款单 ${r.refundNo}）` : ''}：{r.failReason ?? r.reason}
                    </span>
                    {/* 退款中的（记下以后没去成支付方，系统每分钟也会自己再退一次）也能手动再退：同一个退款编号，支付方只退一次 */}
                    {canRefund && (r.status === 'failed' || r.status === 'pending') && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void act(() => api.post(`/api/pay/refunds/${r.id}/resolve`, { action: 'retry' }), '已重新去支付方退')}
                        data-testid={`pay-refund-retry-${r.id}`}
                      >
                        {r.status === 'pending' ? '再去退一次' : '重试'}
                      </Button>
                    )}
                    {canRefund && r.status === 'failed' && (
                      <Button size="sm" variant="ghost" onClick={() => openOffline(r.id)} data-testid={`pay-refund-offline-${r.id}`}>
                        线下已退
                      </Button>
                    )}
                  </div>
                ))}
              {t.refunds.some((r) => r.status === 'failed') && (
                <p className="pl-2 text-[12px] font-semibold text-clay" data-testid={`pay-refund-failed-hint-${t.id}`}>
                  {PAY_REFUND_FAILED_HINT}
                </p>
              )}
            </li>
          ))}
        </ul>
      </Dialog>
      <ReasonDialog
        open={!!refunding}
        onClose={() => setRefunding(null)}
        title={refunding ? `原路退回 ${formatYuan(refunding.amountCents - refunding.refundCents)}` : ''}
        description={
          refunding?.provider === 'bank_card'
            ? 'POS 刷卡的钱要在 POS 上退（当天撤销、隔天退货）：确认以后这一笔不能再入账、记成待线下退，在 POS 上退完点「线下已退」选银行卡登记。'
            : '钱退回客人的微信 / 支付宝；退了以后这一笔不能再入账。'
        }
        confirmLabel="原路退回"
        testId="pay-refund"
        onConfirm={(reason) => {
          const t = refunding!;
          void act(() => api.post(`/api/pay/terminal/${t.id}/refund`, { clientKey: key, reason }), '已提交原路退回').then(() => {
            setKey(uuid());
            setRefunding(null);
          });
        }}
      />
      <ReasonDialog
        open={!!voiding}
        onClose={() => setVoiding(null)}
        title={voiding ? `确认 POS 上没收到 ${formatYuan(voiding.amountCents)}` : ''}
        description="先在 POS 上看交易记录、问客人有没有扣款短信，确实没刷成再确认。确认之前会再去 POS 查一次，查到刷成了的照到账记。"
        confirmLabel="确认没收"
        testId="pay-pos-void"
        onConfirm={(reason) => {
          const t = voiding!;
          void act(() => api.post(`/api/pay/pos/${t.id}/void`, { reason }), '已处理').then(() => setVoiding(null));
        }}
      />
      <ReasonDialog
        open={offline !== null}
        onClose={() => setOffline(null)}
        title="改成线下已退"
        description="选实际怎么退给客人的，再写明经过（例如值班经理在商户后台手工退）。现金退的要选从哪个钱箱拿，那个班次交班时应有现金会扣掉这笔。"
        confirmLabel="确认"
        label="经过"
        testId="pay-refund-offline"
        extra={
          <div className="space-y-2">
            <div role="radiogroup" aria-label="怎么退的" className="flex flex-wrap gap-1.5" data-testid="pay-refund-offline-method">
              {PAY_OFFLINE_METHODS.map((m) => (
                <Button
                  key={m}
                  size="sm"
                  role="radio"
                  aria-checked={offlineMethod === m}
                  variant={offlineMethod === m ? 'primary' : 'secondary'}
                  onClick={() => setOfflineMethod(m)}
                  data-testid={`pay-refund-offline-method-${m}`}
                >
                  {PAYMENT_METHOD_LABELS[m]}
                </Button>
              ))}
            </div>
            {offlineMethod === 'cash' && <RefundDrawerPicker query={drawers} value={drawer} onChange={setDrawer} then="再登记线下已退" />}
          </div>
        }
        blocked={!offlineMethod ? '先选怎么退的' : offlineMethod === 'cash' && drawer === null ? '先选从哪个钱箱拿的现金' : null}
        onConfirm={(note) => {
          const body = { action: 'offline', note, method: offlineMethod, ...(offlineMethod === 'cash' ? { shiftId: drawer } : {}) };
          void act(() => api.post(`/api/pay/refunds/${offline}/resolve`, body), '已记为线下已退').then(() => setOffline(null));
        }}
      />
    </>
  );
}
