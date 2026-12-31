// 收银台 · 推单到 POS 刷卡（通联云MIS，docs/ALLINPAY.md 第 7 节，店主 2026-12-19「刷卡用POS」TL2）。
// 选「POS机」回车：这台电脑选过推到哪台 POS 的，空着回车把金额推过去，客人在 POS 上刷卡，刷成了自动记一笔银行卡（带参考号、卡尾号），
// 不用再手输参考号；输了参考号再回车照旧手工登记（POS 连不上、客人用别的方式付）。
//   · 只在普通结账里推（外出收预付、团员离场的预付挂不了 POS 的交易）；补录不推；第三方支付不推。
//   · 推出去以后页面每 2 秒问一次；门店系统等 POS 最长约 90 秒。没结果的：先「查回」，查不到的在 POS 上看交易记录，
//     确实没刷成再「确认没收」（自己推的或值班经理），之后才能换方式或重新推。
//   · 和扫码收款同一套「结果待确认」：发之前把操作编号存在本机（存不了不发），请求没回来按编号查回，查不到可以作废这次推单。

import { useEffect, useState, type RefObject } from 'react';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import type { PayPosStatus, PayTxView } from '@shared/integrations';
import { formatYuan } from '@shared/money';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { useCan } from '../../lib/session';
import { uuid } from '../../lib/utils';
import type { useToast } from '../../components/Toast';
import { Button } from '../../components/ui';
import { ReasonDialog } from '../../components/ReasonDialog';
import { payKeys, useOpenPayTxs } from '../pay/ScanPay';
import type { usePayRows } from '../frontdesk/payments';
import type { PayStep } from './cashierDeskModel';
import { posPushCap, reusablePosTxs } from './cashierDeskPosModel';

const DEVICE_KEY = 'yuzu.cashier.posCashId';
const PENDING_KEY = 'yuzu.cashier.posPending';

interface PendingPos {
  key: string;
  cashId: string;
  amountCents: number;
  at: string;
}

function readLocal<T>(key: string): T | null {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}
/** 写本机并读回核对；存不了返回 false */
function writeLocal(key: string, v: unknown): boolean {
  try {
    if (v === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(v));
    return v === null || localStorage.getItem(key) === JSON.stringify(v);
  } catch {
    return false;
  }
}

type PosState = { busy: boolean; error: string | null; tx: PayTxView | null; uncertain: PendingPos | null };
const IDLE: PosState = { busy: false, error: null, tx: null, uncertain: null };

export function useCashierDeskPos({
  qc,
  toast,
  pay,
  payRemain,
  autoSubmit,
  setPayStep,
  setPayText,
  payStep,
  visitIds,
  stayShort,
  on,
}: {
  qc: QueryClient;
  toast: ReturnType<typeof useToast>;
  pay: ReturnType<typeof usePayRows>;
  payRemain: number;
  autoSubmit: RefObject<boolean>;
  setPayStep: (x: PayStep | null) => void;
  setPayText: (x: string) => void;
  payStep: PayStep | null;
  /** 这次结的手牌（来访）：推单时记下，没入账的钱只回这几张（同扫码收款 CX54） */
  visitIds: readonly number[];
  /** 买单不离场的手牌还差多少没有能替他们先付的钱（推单刷的卡不能替他们先付，推单金额先留出这一份；cashierDeskPosModel.ts） */
  stayShort: number;
  /** 普通结账（不是外出收预付、团员离场、补录）才推 */
  on: boolean;
}) {
  const mayPay = useCan()('frontdesk.checkout'); // 不能结账的岗位也进得来看账单：不去问 POS（问了是 403）
  const status = useQuery({ queryKey: ['pay', 'pos'], queryFn: () => api.get<PayPosStatus>('/api/pay/pos'), staleTime: 60_000, enabled: mayPay });
  const [device, setDevice] = useState<string | null>(() => readLocal<string>(DEVICE_KEY));
  const [pos, setPos] = useState<PosState>(IDLE);
  const usable = on && !!status.data?.usable;
  const terminal = usable ? (status.data!.terminals.find((t) => t.cashId === device) ?? null) : null;
  const stepOn = payStep?.kind === 'pos' && !!payStep.push;
  const cap = posPushCap(payRemain, stayShort);
  // 刷新过页面：这几张手牌已经在 POS 上刷成、还没入账的，推单这一步列出来能直接接上（不用退了重刷）
  const openTxs = useOpenPayTxs(on && stepOn);
  const attached = pay.rows.flatMap((r) => (r.payTx ? [r.payTx.id] : []));
  const reusable = on && stepOn ? reusablePosTxs(openTxs.data ?? [], { visitIds, payRemain, attached }) : [];

  // 进了推单这一步：本机还记着没结果的一笔（刷新过页面）就先接着查它
  useEffect(() => {
    if (stepOn) setPos((x) => (x.busy || x.tx || x.uncertain ? x : { ...IDLE, uncertain: readLocal<PendingPos>(PENDING_KEY) }));
  }, [stepOn]);

  const paid = (tx: PayTxView) => {
    writeLocal(PENDING_KEY, null);
    void qc.invalidateQueries({ queryKey: payKeys.open });
    setPos(IDLE);
    pay.addPreset('bank_card', tx.amountCents, { payTx: tx, ref: tx.providerTradeNo ?? '', via: 'POS机' });
    autoSubmit.current = tx.amountCents >= payRemain;
    setPayStep(null);
    setPayText('');
    toast({ tone: 'success', title: `POS 刷卡到账 ${formatYuan(tx.amountCents)}${tx.pos?.cardTail ? `（卡尾号 ${tx.pos.cardTail}）` : ''}` });
  };
  const settle = (tx: PayTxView) => {
    if (tx.status === 'paid') return paid(tx);
    if (tx.status === 'paying') return setPos({ ...IDLE, tx });
    writeLocal(PENDING_KEY, null);
    setPos({ ...IDLE, error: `没收到钱：${tx.failReason ?? 'POS 上没刷成'}。可以再推一次，或换一种方式` });
  };
  const push = async (want: number) => {
    if (!terminal || pos.busy || pos.tx || pos.uncertain) return;
    const amountCents = Math.min(want, cap);
    if (amountCents <= 0) return setPos({ ...IDLE, error: stayBlocked(stayShort) });
    const pending: PendingPos = { key: uuid(), cashId: terminal.cashId, amountCents, at: new Date().toISOString() };
    if (!writeLocal(PENDING_KEY, pending)) return setPos({ ...IDLE, error: '这台机器存不了操作编号（浏览器存储被关了），不能推单；在 POS 上输金额刷卡，再输小票参考号' });
    setPayText('');
    setPos({ ...IDLE, busy: true });
    try {
      const scope = visitIds.length ? { visitIds: [...visitIds] } : {};
      settle(
        await api.post<PayTxView>('/api/pay/pos', { clientKey: pending.key, cashId: terminal.cashId, purpose: 'checkout', amountCents, attachedTxIds: attached, ...scope }, { timeoutMs: 20_000 }),
      );
    } catch (e) {
      if (e instanceof UncertainError) setPos({ ...IDLE, uncertain: pending });
      else {
        writeLocal(PENDING_KEY, null);
        void qc.invalidateQueries({ queryKey: payKeys.open }); // 被别处的收款拦下的，马上列出来（PayConflictNotice）
        setPos({ ...IDLE, error: errorMessage(e) });
      }
    }
  };
  /** 查回：知道是哪一笔的去 POS 查；只知道操作编号的按编号查 */
  const lookup = async () => {
    const { tx, uncertain } = pos;
    if (pos.busy || (!tx && !uncertain)) return;
    setPos((x) => ({ ...x, busy: true, error: null }));
    try {
      settle(tx ? await api.post<PayTxView>(`/api/pay/pos/${tx.id}/query`, {}) : await api.get<PayTxView>(`/api/pay/pos/by-key/${uncertain!.key}`));
    } catch (e) {
      setPos((x) => ({ ...x, busy: false, error: `${errorMessage(e)}。不能断定刷没刷：可以再查一次` }));
    }
  };
  /** 只知道操作编号、查不到的：确认作废（作废以后原请求晚到也不生效）；服务器已经有这一笔的照它的状态 */
  const abandon = async () => {
    const u = pos.uncertain;
    if (pos.busy || !u) return;
    setPos((x) => ({ ...x, busy: true, error: null }));
    try {
      const r = await api.post<{ abandoned: boolean; tx: PayTxView | null }>(`/api/pay/pos/by-key/${u.key}/abandon`, {});
      if (r.tx) return settle(r.tx);
      writeLocal(PENDING_KEY, null);
      setPos({ ...IDLE, error: '已作废这次推单：没有推到 POS，可以重新推或换别的方式' });
    } catch (e) {
      setPos((x) => ({ ...x, busy: false, error: `${errorMessage(e)}。还没作废成：可以再试一次，或先查回` }));
    }
  };
  /** 确认没收（TL23）：在 POS 上核实没刷成以后；服务端先再查一次，刷成了的照到账记 */
  const voidTx = async (reason: string) => {
    const tx = pos.tx;
    if (pos.busy || !tx) return;
    setPos((x) => ({ ...x, busy: true, error: null }));
    try {
      const r = await api.post<PayTxView>(`/api/pay/pos/${tx.id}/void`, { reason });
      if (r.status === 'paid' || r.status === 'paying') return settle(r);
      writeLocal(PENDING_KEY, null);
      void qc.invalidateQueries({ queryKey: payKeys.open });
      setPos({ ...IDLE, error: '已确认没收：这一笔没收客人的钱，可以重新推或换别的方式' });
    } catch (e) {
      setPos((x) => ({ ...x, busy: false, error: errorMessage(e) }));
    }
  };
  // 门店系统还在等 POS（推单那次调用没回来）：每 2 秒问一次本店的记录；回来了还没结果的停下，等收银员查回
  useEffect(() => {
    const tx = pos.tx;
    if (!tx || tx.status !== 'paying' || !tx.pos?.waiting) return;
    const t = window.setTimeout(async () => {
      try {
        settle(await api.get<PayTxView>(`/api/pay/pos/${tx.id}`));
      } catch {
        setPos((x) => ({ ...x, tx: x.tx ? { ...x.tx } : null }));
      }
    }, 2_000);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pos.tx]);

  const waiting = pos.busy || !!pos.tx || !!pos.uncertain;
  /**
   * 收款时按回车：推单这一步由这里接（返回 true）——等 POS 时不动、没结果的查回、空着回车推单；
   * 输了参考号的、这台电脑没选 POS 的交回原来的手工登记（返回 false）
   */
  const onEnter = (step: PayStep, code: string): boolean => {
    if (step.kind !== 'pos' || !step.push) return false;
    if (pos.busy || pos.tx?.pos?.waiting) return true;
    if (pos.tx || pos.uncertain) return (void lookup(), true);
    if (code || !terminal) return false;
    return (void push(step.amount), true);
  };
  /** 接上已经刷成、还没入账的那一笔（服务端入账时照样核对是这几张手牌的、没用过） */
  const attach = (tx: PayTxView) => {
    if (pos.busy || pos.tx || pos.uncertain) return;
    paid(tx);
  };
  const choose = (cashId: string | null) => {
    writeLocal(DEVICE_KEY, cashId);
    setDevice(cashId);
  };
  return { usable, terminals: status.data?.terminals ?? [], terminal, choose, pos, waiting, onEnter, lookup, abandon, voidTx, cap, stayShort, reusable, attach };
}
export type CashierDeskPos = ReturnType<typeof useCashierDeskPos>;

const stayBlocked = (short: number) =>
  `这次有买单不离场的手牌，还差 ${formatYuan(short)} 要用现金、微信、支付宝收（POS 推单刷的卡不能替他们先付）：先收他们那份，或在 POS 上直接刷、在下面输小票参考号登记`;

/** 等待卡里推单那一段：选 POS、推出去以后等、没结果时查回 / 确认没收 / 作废 */
export function PosPushPanel({ p, step, typed }: { p: CashierDeskPos; step: PayStep; typed: boolean }) {
  const [voiding, setVoiding] = useState(false);
  const [checking, setChecking] = useState<string | null>(null);
  const { pos, terminal } = p;
  const name = pos.tx?.pos?.terminalName ?? terminal?.name ?? 'POS';
  const handshake = async (cashId: string) => {
    setChecking('正在试…');
    try {
      const r = await api.post<{ online: boolean }>('/api/pay/pos/handshake', { cashId });
      setChecking(r.online ? '通了' : '没通：看 POS 开着、联网、云MIS 应用开着');
    } catch (e) {
      setChecking(errorMessage(e));
    }
  };
  if (pos.busy && !pos.tx)
    return (
      <p className="mt-1.5 text-[12.5px] text-ink-2" data-testid="pos-pushing">
        正在推到「{name}」…
      </p>
    );
  if (pos.tx?.pos?.waiting)
    return (
      <p className="mt-1.5 text-[12.5px] font-semibold text-ink" data-testid="pos-waiting">
        已推到「{name}」{formatYuan(pos.tx.amountCents)}：请客人在 POS 上刷卡，刷成了这里自动记下（最长等 90 秒）…
      </p>
    );
  if (pos.tx || pos.uncertain)
    return (
      <>
        <p className="mt-1.5 text-[12.5px] font-semibold text-clay" data-testid="pos-uncertain">
          {pos.tx ? `推到「${name}」的 ${formatYuan(pos.tx.amountCents)} 没回结果` : `这一笔（${formatYuan(pos.uncertain!.amountCents)}）发出去了没收到回音`}
          ，不能断定刷没刷。先查回；查不到的到 POS 上看交易记录，确实没刷成再{pos.tx ? '确认没收' : '作废这次推单'}，之后才能换方式。
        </p>
        {pos.error && (
          <p className="mt-1 text-[12.5px] text-clay" data-testid="pos-error">
            {pos.error}
          </p>
        )}
        <div className="mt-2.5 flex gap-2">
          <Button variant="primary" className="min-w-0 flex-1" onClick={() => void p.lookup()} disabled={pos.busy} data-testid="pos-lookup">
            查回
          </Button>
          {pos.tx ? (
            <Button variant="accent" onClick={() => setVoiding(true)} disabled={pos.busy} data-testid="pos-void">
              确认没收
            </Button>
          ) : (
            <Button variant="accent" onClick={() => void p.abandon()} disabled={pos.busy} data-testid="pos-abandon">
              作废这次推单
            </Button>
          )}
        </div>
        <ReasonDialog
          open={voiding}
          onClose={() => setVoiding(false)}
          title={`确认「${name}」上没收到 ${formatYuan(pos.tx?.amountCents ?? 0)}`}
          description="先在 POS 上看交易记录、问客人有没有扣款短信。确认没刷成再点确认：这一笔记成没付成，之后能换方式或重新推。确认之前会再去 POS 查一次，查到刷成了的照到账记。"
          confirmLabel="确认没收"
          testId="pos-void"
          onConfirm={(reason) => {
            setVoiding(false);
            void p.voidTx(reason);
          }}
        />
      </>
    );
  return (
    <>
      {p.reusable.length > 0 && (
        <div className="mt-1.5 rounded-lg border border-line p-2 text-[12.5px]" data-testid="pos-reusable">
          <p className="text-ink-2">这几张手牌已经在 POS 上刷成、还没入账的（刷新过页面）：接上就记进这次结账，不用退了重刷</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {p.reusable.map((t) => (
              <Button key={t.id} size="sm" variant="secondary" onClick={() => p.attach(t)} data-testid={`pos-reuse-${t.id}`}>
                接上 {formatYuan(t.amountCents)}
                {t.pos?.cardTail ? `（卡尾号 ${t.pos.cardTail}）` : ''}
              </Button>
            ))}
          </div>
        </div>
      )}
      {terminal ? (
        <p className="mt-1.5 text-[12.5px] text-ink-2" data-testid="pos-push-hint">
          {typed
            ? '回车记下输的参考号（手工登记）'
            : p.cap <= 0
              ? stayBlocked(p.stayShort)
              : `回车把 ${formatYuan(Math.min(step.amount, p.cap))} 推到「${terminal.name}」，客人在 POS 上刷卡，刷成了自动记下${p.cap < step.amount && p.stayShort > 0 ? `（买单不离场的 ${formatYuan(p.stayShort)} 不能用推单刷的卡付，另外收）` : ''}`}
          ；POS 连不上时照旧在 POS 上输金额刷卡，在下面输小票参考号再回车。
          <button type="button" className="ml-1 font-semibold underline-offset-2 hover:underline" onClick={() => p.choose(null)} data-testid="pos-device-reset">
            换一台
          </button>
        </p>
      ) : (
        <div className="mt-1.5 text-[12.5px] text-ink-2" data-testid="pos-device">
          <p>在 POS 上刷卡，收完照小票在下面输参考号再按 Enter。这台电脑也可以选一台 POS，以后回车直接推金额过去：</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {p.terminals.map((t) => (
              <Button
                key={t.cashId}
                size="sm"
                variant="secondary"
                onClick={() => {
                  p.choose(t.cashId);
                  void handshake(t.cashId);
                }}
                data-testid={`pos-device-${t.cashId}`}
              >
                推到「{t.name}」
              </Button>
            ))}
          </div>
        </div>
      )}
      {checking && terminal && (
        <p className="mt-1 text-[12px] text-ink-3">
          试连「{terminal.name}」：{checking}
        </p>
      )}
      {pos.error && (
        <p className="mt-1.5 text-[12.5px] font-semibold text-clay" data-testid="pos-error">
          {pos.error}
        </p>
      )}
    </>
  );
}
