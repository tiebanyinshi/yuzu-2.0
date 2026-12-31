import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardCheck, X } from 'lucide-react';
import type { DrawerBoard, ShiftRecord } from '@shared/checkout';
import { parseYuan } from '@shared/money';
import { api, errorMessage } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { useToast } from '../../components/Toast';
import { LoadFailed } from '../../components/LoadFailed';
import { Button, Card, Field, MoneyInput, Notice, SectionTitle, Select, Skeleton } from '../../components/ui';
import { createSwipeRecognizer } from '../frontline/deskCard';
import { cashEnter } from './cashEnter';

// 收款前必须先开班（R1.2，店主 2026-10-29 签认，经营规则可关闭）：充值、结账、反结账的页面上没有开班时就地开班，
// 不用先跳到「交班」页。服务端同样核对（SHIFT_REQUIRED），页面只是提前提示。

export const shiftKeys = {
  all: ['shift'] as const,
  current: ['shift', 'current'] as const,
  drawers: ['shift', 'drawers'] as const,
  list: (date: string) => ['shift', 'list', date] as const,
};

/**
 * 交班方式与各钱箱此刻的班次（v0.7.28 ⑨）：开班表单按它显示「只填备用金」（按人交班）或「选钱箱、开班或加入」（按钱箱交班）。
 * 后台可能刚切换方式，等钱箱接口确认后再显示开班或加入。
 */
function useDrawerBoard(enabled: boolean) {
  return useQuery({
    queryKey: shiftKeys.drawers,
    queryFn: () => api.get<DrawerBoard>('/api/shifts/drawers'),
    enabled,
    refetchInterval: 30_000,
  });
}

export function useCurrentShift(enabled = true) {
  return useQuery({
    queryKey: shiftKeys.current,
    queryFn: () => api.get<{ shift: ShiftRecord | null; today?: string }>('/api/shifts/current'),
    enabled,
    refetchInterval: 30_000,
  });
}

/**
 * 班次跨营业日的提醒（店主 2026-11-01 同意，v0.7.10）：本人还没交班的班次，开班时的营业日早于今天的营业日，
 * 提醒先交班；只提醒、不拦截收款（按人交班、交班时核对现金的规则不变）。
 * 「今天」用当班接口每 30 秒轮询时带回的营业日：页面一直开着、过了营业日切换时间也能提醒（登录时的营业日会过时）。
 */
export function CrossDayShiftNotice({ className, slim }: { className?: string; slim?: boolean }) {
  const session = useSession();
  const can = useCan();
  const current = useCurrentShift(can('ledger.readToday'));
  const [open, setOpen] = useState(false);
  const shift = current.data?.shift;
  const [closedFor, setClosedFor] = useState<string | null>(() => readClosed());
  const today = current.data?.today ?? session.today;
  if (!shift || shift.status !== 'open' || shift.businessDate >= today) return null;
  const [, m, d] = shift.businessDate.split('-');
  const title = `这个班次从 ${Number(m)} 月 ${Number(d)} 日开到现在，请先交班`;
  const detail = `班次 ${shift.shiftNo} 开班时是营业日 ${shift.businessDate}，今天是 ${today}。交班后再开新班，交班表按营业日分开；收款照常可以办理。`;
  if (!slim) {
    return (
      <div className={className} data-testid="shift-cross-day">
        <Notice tone="warning" title={title}>
          {detail}
        </Notice>
      </div>
    );
  }
  // 8.2.33 收银台：一行轻提示（约 36px），点一下展开详情；关掉的这个班次在本次打开的浏览器里不再显示（换了班次照常提醒）
  if (closedFor === shift.shiftNo) return null;
  return (
    <div className={cn('rounded-md border border-yuzu-deep/25 bg-yuzu-tint text-[13px] text-ink', className)} data-testid="shift-cross-day" data-slim>
      <div className="flex min-h-9 items-center gap-2 pr-1 pl-3">
        <ClipboardCheck aria-hidden className="size-4 shrink-0 text-yuzu-deep" />
        {/* 窄屏（手机 360 宽）只截标题，「详情 / 收起」始终整个露在外面：以前截在同一段字里，被截掉、还算超出屏幕（#530） */}
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left font-semibold"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          data-testid="shift-cross-day-toggle"
        >
          <span className="min-w-0 truncate">{title}</span>
          <span className="shrink-0 text-[12px] font-normal text-ink-3" data-testid="shift-cross-day-more">
            {open ? '收起' : '详情'}
          </span>
        </button>
        <button
          type="button"
          aria-label="关闭班次提醒"
          className="tap relative rounded-sm p-1 text-ink-3 hover:bg-paper-2 hover:text-ink"
          onClick={() => {
            setClosedFor(shift.shiftNo);
            try {
              window.sessionStorage.setItem(CLOSED_KEY, shift.shiftNo);
            } catch {
              // 存不了（无痕窗口）：这一次照样关
            }
          }}
          data-testid="shift-cross-day-close"
        >
          <X className="size-4" />
        </button>
      </div>
      {open && (
        <p className="border-t border-yuzu-deep/15 px-3 py-2 text-[12.5px] text-ink-2" data-testid="shift-cross-day-detail">
          {detail}
        </p>
      )}
    </div>
  );
}

const CLOSED_KEY = 'yuzu.shiftCrossDay.closed';
function readClosed(): string | null {
  try {
    return window.sessionStorage.getItem(CLOSED_KEY);
  } catch {
    return null;
  }
}

/** 这次收款能不能直接办理：规则关闭，或本人已开班 */
export function useShiftReady(enabled = true) {
  const session = useSession();
  // 班次的接口都要「看当日流水」。男宾、女宾、娱乐、餐饮、保健部没有这一项，开不了班：不去查（查了是 403，收银台页头一直写「当前班次加载失败 重试」）
  const mayOpen = useCan()('ledger.readToday');
  const required = session.rules.requireOpenShift;
  const current = useCurrentShift(enabled && required && mayOpen);
  const ready = !required || !!current.data?.shift;
  const loading = required && mayOpen && current.isPending;
  const failed = !ready && !loading && (current.isError || current.data?.shift !== null);
  return {
    required,
    loading,
    ready,
    mayOpen,
    current,
    checkMessage: !required || ready ? null : !mayOpen ? '这个账号不开班，不能收款' : loading ? '正在查班次' : failed ? '当前班次加载失败' : null,
    shift: current.data?.shift ?? null,
  };
}

/** 收银台进入收款后由开班提示提供重试，页头不重复放按钮。 */
export function ShiftStatus({ state, showRetry }: { state: ReturnType<typeof useShiftReady>; showRetry: boolean }) {
  if (!state.required) return null;
  if (state.ready) return '已开班';
  if (!state.checkMessage) return '还没开班，开班后才能收款';
  return (
    <>
      {state.checkMessage}
      {showRetry && state.mayOpen && !state.loading && (
        <Button size="sm" variant="ghost" loading={state.current.isFetching} onClick={() => void state.current.refetch()}>
          重试
        </Button>
      )}
    </>
  );
}

/**
 * 光标落到备用金框、把开班那一块滚到看得见的地方（卖实体卡刷完卡还没开班时用，试营业前排查 2026-12-31，front3-3）：
 * 放在中间，不让弹窗里钉在顶上的那一条盖住。没有这个框（已经开班、按钱箱加入）返回 false
 */
export function toShiftCash(): boolean {
  const el = document.querySelector<HTMLInputElement>('[data-testid="shift-opening-cash"]');
  el?.focus();
  el?.scrollIntoView({ block: 'center' });
  return !!el;
}

/**
 * 开班表单（交班页与收款页共用）：按人交班时登记钱箱里的备用金后开班；
 * 按钱箱交班时选钱箱——这个钱箱已经开班就「加入」，还没开班就登记备用金开班。
 */
export function StartShiftForm({
  current,
  action,
  compact,
  focus,
  onStarted,
  onSwipe,
}: {
  current?: ReturnType<typeof useCurrentShift>;
  action?: string;
  compact?: boolean;
  focus?: boolean;
  onStarted?: (s: ShiftRecord) => void;
  /** 光标在备用金框里时刷了会员卡：卡号交给卖卡的那一格；不给的只提示没读 */
  onSwipe?: (code: string) => void;
}) {
  const session = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  // 跨钱箱退款由调用方确认没有当班钱箱。其余入口只在本人确实无班时查钱箱。
  const confirmed = !current || (current.isSuccess && current.data?.shift === null);
  const board = useDrawerBoard(confirmed);
  const [cash, setCash] = useState('');
  const [pick, setPick] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * 收银台收款时（focus）：备用金框一出来就拿到光标。原来光标不在这里，接着敲的 500 被当成客人给的现金，班按备用金 0 开了
   * （试营业前排查 2026-12-31）。只管有键盘的电脑：平板上抢光标会把屏幕键盘顶出来
   */
  const cashRef = useRef<HTMLInputElement>(null);
  /** 读卡器打进备用金框的卡号（弹窗里没有收银台那套整页认刷卡）：不当备用金，它带的回车也不开班（cashEnter）；beforeSwipe = 这一串开头时框里的字 */
  const swipe = useRef(createSwipeRecognizer());
  const beforeSwipe = useRef('');
  const formUp = confirmed && board.isSuccess;
  useEffect(() => {
    if (focus && formUp && window.matchMedia('(hover: hover) and (pointer: fine)').matches) cashRef.current?.focus();
  }, [focus, formUp]);
  // 重查时保留已填的备用金和所选钱箱，不把失败降成按人开班。
  if (current && !confirmed) return <LoadFailed title="当前班次加载失败" onRetry={() => void current.refetch()} retrying={current.isFetching} />;
  if (board.isPending) return <Skeleton className={compact ? 'h-16' : 'h-48'} />;
  if (board.isError) return <LoadFailed title="钱箱信息加载失败" onRetry={() => void board.refetch()} retrying={board.isFetching} />;
  if (current && board.data.mine !== null) {
    return (
      <LoadFailed
        title="班次有变化，请重新核对"
        onRetry={() => {
          void current.refetch();
          void board.refetch();
        }}
        retrying={current.isFetching || board.isFetching}
      />
    );
  }
  const cents = parseYuan(cash || '0');
  const drawerMode = board.data.mode === 'drawer';
  const drawers = board.data.drawers;
  // 没选过时：先选已经开班的钱箱（来接班的人多半是加入），否则第一个启用的
  const drawer = drawers.find((d) => d.key === pick) ?? drawers.find((d) => d.shift) ?? drawers.find((d) => d.active) ?? null;
  const done = async (s: ShiftRecord, title: string) => {
    toast({ tone: 'success', title, body: compact ? '可以继续办理这一笔了' : undefined });
    await qc.invalidateQueries({ queryKey: shiftKeys.all });
    onStarted?.(s);
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
      void qc.invalidateQueries({ queryKey: shiftKeys.all });
    } finally {
      setBusy(false);
    }
  };
  const start = () =>
    run(async () => {
      const s = await api.post<ShiftRecord>('/api/shifts', { openingCash: cents, ...(drawerMode ? { drawer: drawer?.key ?? null } : {}) });
      await done(s, s.drawerName ? `已在${s.drawerName}开班 ${s.shiftNo}` : `已开班 ${s.shiftNo}`);
    });
  const join = () =>
    run(async () => {
      const s = await api.post<ShiftRecord>(`/api/shifts/${drawer!.shift!.id}/join`, {});
      await done(s, `已加入${s.drawerName ?? ''}（班次 ${s.shiftNo}）`);
    });
  const canStart = cents !== null && (!drawerMode || !!drawer?.active);
  const cashField = (
    <Field label="备用金（元）" className={compact ? 'w-[160px]' : 'w-[200px]'}>
      <MoneyInput
        ref={cashRef}
        value={cash}
        onChange={(e) => setCash(e.target.value)}
        onKeyDown={(e) => {
          const step = swipe.current.feed({ key: e.key, at: e.timeStamp, repeat: e.repeat, modifier: e.ctrlKey || e.metaKey || e.altKey, composing: e.nativeEvent.isComposing });
          if (step.start) beforeSwipe.current = e.currentTarget.value;
          // 敲完备用金回车就开班：哪个页面上的这一块都一样（原来只有收银台结账这一处，front3-3）
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          // 打开这一块的那个回车还没松手：不算，不然框还空着就按 ¥0 开班了（din5-1）
          if (e.repeat) return;
          const did = cashEnter({ code: step.code, before: beforeSwipe.current, value: e.currentTarget.value });
          if (did.kind === 'start') return void (canStart && !busy && start());
          setCash('');
          if (did.kind === 'card' && onSwipe) {
            onSwipe(did.code);
            return toast({ tone: 'info', title: '卡号记下了，还没开班', body: '先敲备用金、回车开班，再接着办' });
          }
          toast({ tone: 'info', title: '还没开班，刷卡没有读', body: '备用金框清空了：敲好备用金、回车开班，再刷卡' });
        }}
        aria-label="备用金"
        data-testid="shift-opening-cash"
      />
    </Field>
  );
  const names = (d: (typeof drawers)[number]) => d.shift!.members.map((m) => m.staffName).join('、') || '没有人';
  const form = drawerMode ? (
    <>
      <div className={cn('flex flex-wrap items-end gap-3', compact ? 'mt-2' : 'mt-4')} data-testid="shift-drawer-form">
        <Field label="钱箱" className={compact ? 'w-[240px]' : 'w-[280px]'}>
          <Select value={drawer?.key ?? ''} onChange={(e) => setPick(e.target.value)} aria-label="钱箱" data-testid="shift-drawer">
            {drawers.length === 0 && <option value="">没有启用的钱箱</option>}
            {drawers.map((d) => (
              <option key={d.key} value={d.key}>
                {d.name}
                {d.shift ? `（当班：${names(d)}）` : d.active ? '（还没开班）' : '（已停用）'}
              </option>
            ))}
          </Select>
        </Field>
        {drawer?.shift ? (
          <Button variant="primary" size={compact ? 'md' : 'lg'} loading={busy} onClick={() => void join()} data-testid="shift-join-submit">
            加入{drawer.name}
          </Button>
        ) : (
          <>
            {cashField}
            <Button variant="primary" size={compact ? 'md' : 'lg'} disabled={!canStart} loading={busy} onClick={() => void start()} data-testid="shift-start-submit">
              在{drawer?.name ?? '钱箱'}开班
            </Button>
          </>
        )}
      </div>
      <p className="mt-1.5 text-[12px] text-ink-3">按钱箱交班：同一个钱箱的人在同一个班次上，收款都记进来；交班时点这个钱箱的钱。</p>
      {error && <Notice tone="error" title={error} className="mt-3" />}
    </>
  ) : (
    <>
      <div className={cn('flex flex-wrap items-end gap-3', compact ? 'mt-2' : 'mt-4')}>
        {cashField}
        <Button variant="primary" size={compact ? 'md' : 'lg'} disabled={cents === null} loading={busy} onClick={() => void start()} data-testid="shift-start-submit">
          开班
        </Button>
      </div>
      {error && <Notice tone="error" title={error} className="mt-3" />}
    </>
  );
  if (!compact) {
    return (
      <Card className="p-5" data-testid="shift-start">
        <SectionTitle>开班</SectionTitle>
        <p className="mt-1 text-[13px] text-ink-3">
          {drawerMode ? '选你所在的钱箱，已有班次就点「加入」。' : '登记抽屉里的备用金后开始当班。'}
          {session.rules.requireOpenShift ? '充值、结账、反结账前都要先开班。' : ''}
        </p>
        {form}
      </Card>
    );
  }
  if (!action) return form;
  return (
    <div data-testid="shift-gate">
      <Notice tone="warning" icon={<ClipboardCheck className="size-4" />} title={`${action}前要先开班`}>
        {drawerMode ? '选你所在的钱箱，已有班次就点「加入」。' : '登记钱箱里的备用金后继续办理。空着按 ¥0 登记。'}
        {form}
      </Notice>
    </div>
  );
}

/**
 * 收款页上的开班提示：规则要求先开班、本人还没有开班时显示；开班后自动消失，员工继续办理。
 * 服务端以 SHIFT_REQUIRED / SHIFT_CLOSED 拒绝时（班次可能刚在别处交班），调用方刷新当前班次，这里随之出现。
 */
export function ShiftGate({ action, focus, onStarted, onSwipe }: { action: string; focus?: boolean; onStarted?: () => void; onSwipe?: (code: string) => void }) {
  const { required, ready, loading, current, mayOpen, checkMessage } = useShiftReady();
  if (loading || !required || ready) return null;
  if (!mayOpen) return <Notice tone="warning" title={checkMessage ?? ''} />;
  return <StartShiftForm current={current} compact action={action} focus={focus} onStarted={onStarted} onSwipe={onSwipe} />;
}

/** 收款被拒绝是因为没有开班或班次刚交班：刷新当前班次，让页面上的开班提示出现 */
export const SHIFT_ERRORS = ['SHIFT_REQUIRED', 'SHIFT_CLOSED'];
