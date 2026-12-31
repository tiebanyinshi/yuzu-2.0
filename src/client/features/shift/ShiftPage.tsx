import { useEffect, useRef, useState } from 'react';
import { REVENUE_REFRESH_MS, useBusinessToday } from '../../lib/revenue';
import { useCheckoutDaySummary } from '../frontdesk/queries';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardCheck, Clock3, Coins, LogOut, Undo2, Users } from 'lucide-react';
import { CHECKOUT_METHOD_LABELS, COUPON_PLATFORM_LABELS, type ShiftRecord, type ShiftSummary } from '@shared/checkout';
import { PAYMENT_METHOD_LABELS } from '@shared/labels';
import { TAG_EXCEPTION_LABELS, type TagException } from '@shared/frontdesk';
import { awayDepositMethodsText, type AwayList } from '@shared/away-lock';
import { TAG_DEPOSIT_METHOD_LABELS } from '@shared/tag-deposit';
import { parseYuan } from '@shared/money';
import { api, errorMessage } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { formatYuan } from '@shared/money';
import { cn, formatDateTime, formatRecent, formatTime } from '../../lib/utils';
import { serverNowMs } from '../../lib/serverClock';
import { PageHeader } from '../../components/AppShell';
import { Dialog } from '../../components/Overlay';
import { LoadFailed } from '../../components/LoadFailed';
import { EmptyState } from '../../components/EmptyState';
import { LocalPendingNotice } from '../../components/LocalPendingNotice';
import { Money } from '../../components/Money';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, MoneyInput, Notice, SectionTitle, Skeleton } from '../../components/ui';
import { PrintButton } from '../print/PrintButton';
import { NetPrintButton } from '../print/NetPrintButton';
import { CrossDayShiftNotice, shiftKeys, StartShiftForm, useCurrentShift } from './ShiftGate';
import { formatHkd } from '@shared/cashier-v8230';
import { shiftCashDifferences } from '@shared/shift-cash';
import { DEFAULT_FRONTDESK_RULES, type FrontdeskRules } from '@shared/frontdesk';
import { HandoverList } from '../frontdesk/CashierRequests';

/** 门店开没开交班盲点（8.2.30）：取不到规则时按默认（CX72 起默认开；应有现金给不给由服务端定） */
function useCashBlind(): boolean {
  const q = useQuery({ queryKey: ['frontdesk', 'rules'], queryFn: () => api.get<FrontdeskRules>('/api/frontdesk/rules'), staleTime: 60_000, retry: false });
  return q.data?.shiftBlind ?? DEFAULT_FRONTDESK_RULES.shiftBlind;
}

// 交班（店主 #11，2026-10-29 签认）：开班登记备用金 → 当班期间系统按本人经办的结账与充值汇总 → 交班时实点现金，记下长款 / 短款。
// 结账收款算在收款时的班次；反结账退的现金算在执行反结账的人当时的班次、扣减应有现金（同一钱箱的人合并核对时相抵）。

export function ShiftPage() {
  const session = useSession();
  const can = useCan();
  const current = useCurrentShift();
  // 8.0.8（A02）：「今天」跟着服务端的营业日走；班次列表每 15 秒刷新；没开班时收的结账单独提示（不在任何交班里）
  const today = useBusinessToday();
  const list = useQuery({ queryKey: shiftKeys.list(today), queryFn: () => api.get<ShiftRecord[]>(`/api/shifts?date=${today}`), refetchInterval: REVENUE_REFRESH_MS });
  const summary = useCheckoutDaySummary(today, can('frontdesk.read'), true);
  const shift = current.data?.shift ?? null;
  // 刚交完的班（试营业前排查，2026-12-31）：交完上面的交班表就换成了开班表单，打印交班表的入口留在这里
  const [closed, setClosed] = useState<ShiftRecord | null>(null);
  // 「收起」「先不交」以后那一块就没了：键盘焦点落到清单上，不掉回页面开头
  const listBox = useRef<HTMLUListElement>(null);
  const hideClosed = () => {
    listBox.current?.focus();
    setClosed(null);
  };
  // 替别人交班（2026-12-31）：上一位没交班就走了，值班经理及以上在「今天的班次」里替他交（服务端 assertCanClose 本来就许，页面上原来没有入口）
  const [behalfId, setBehalfId] = useState<number | null>(null);
  const others = current.isSuccess && can('frontdesk.correct') ? (list.data ?? []).filter((s) => s.status === 'open' && s.id !== shift?.id) : [];
  const behalf = others.find((s) => s.id === behalfId);
  const startBehalf = (id: number) => {
    setClosed(null);
    setBehalfId(id);
  };
  const cancelBehalf = () => {
    listBox.current?.focus();
    setBehalfId(null);
  };
  const doneBehalf = (s: ShiftRecord) => {
    setBehalfId(null);
    setClosed(s);
  };
  return (
    <>
      <PageHeader title="交班" subtitle={`营业日 ${today} · ${session.staff.displayName} · 每 15 秒自动刷新`} />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[960px] space-y-5 px-5 py-6 md:px-7">
          <CrossDayShiftNotice />
          {(summary.data?.unshifted.count ?? 0) > 0 && (
            <Notice tone="warning" title={`今天有 ${summary.data!.unshifted.count} 笔结账（${formatYuan(summary.data!.unshifted.total)}）收款时没有开班`} data-testid="shift-unshifted">
              这几笔不在任何交班的合计里（日结照常算进营业额），对账时请单独核对。
            </Notice>
          )}
          {shift && current.isError && <LoadFailed title="当前班次刷新失败" onRetry={() => void current.refetch()} retrying={current.isFetching} />}
          {/* key 带上是哪一块：刚交完、清单还没刷新时，两块是同一个班次，只用班次号会重复，「已交班」就会画成两份 */}
          {closed && <ClosedShift key={`closed-${closed.id}`} s={closed} onHide={hideClosed} />}
          {behalf && <OpenShift key={`behalf-${behalf.id}`} shift={behalf} onClosed={doneBehalf} onBehalfCancel={cancelBehalf} />}
          {current.isPending ? <Skeleton className="h-48" /> : shift ? <OpenShift key={`open-${shift.id}`} shift={shift} onClosed={setClosed} /> : <StartShiftForm current={current} />}
          <Card className="p-5">
            <SectionTitle>今天的班次</SectionTitle>
            {list.isPending && <Skeleton className="mt-3 h-24" />}
            {list.isError && <LoadFailed className="mt-3" title="今天的班次加载失败" onRetry={() => void list.refetch()} retrying={list.isFetching} />}
            {list.isSuccess && list.data.length === 0 && <EmptyState art="calm" title="今天还没有班次" description="开班后，交班表会记在这里。" />}
            {!!list.data?.length && (
              <ul ref={listBox} tabIndex={-1} className="mt-3 divide-y divide-line rounded-lg border border-line outline-none focus-visible:ring-2 focus-visible:ring-pine/40" data-testid="shift-list">
                {list.data.map((s) => (
                  <ShiftRow key={s.id} s={s} onBehalf={others.includes(s) && s !== behalf ? () => startBehalf(s.id) : undefined} />
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}

/** 按钱箱交班：班次上的人（加入、离开的时间） */
function MembersLine({ shift }: { shift: ShiftRecord }) {
  if (!shift.drawerName) return null;
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[12.5px] text-ink-3" data-testid="shift-members">
      <Users className="size-3.5" /> 在这个钱箱上：
      {shift.members.map((m, i) => (
        <span key={`${m.staffId}-${m.joinedAt}`} className={cn(m.leftAt ? 'text-ink-4' : 'font-semibold text-ink-2')}>
          {m.staffName} {formatTime(m.joinedAt)}
          {m.leftAt ? `–${formatTime(m.leftAt)}` : ' 起'}
          {i < shift.members.length - 1 ? '、' : ''}
        </span>
      ))}
    </p>
  );
}

/** 按钱箱交班的写钱箱名，按人交班的写开班的人 */
const shiftOwner = (s: ShiftRecord) => s.drawerName ?? s.staffName;

/** 刚交完的班：结论和打印交班表。交完焦点停在这一块，接着按 Tab 就到打印 */
function ClosedShift({ s, onHide }: { s: ShiftRecord; onHide: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  const differences = shiftCashDifferences(s);
  return (
    <Card className="p-5" data-testid="shift-closed">
      <div ref={box} tabIndex={-1} className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-pine/40">
        <SectionTitle
          aside={
            <Button size="sm" variant="ghost" onClick={onHide} data-testid="shift-closed-hide">
              收起
            </Button>
          }
        >
          <span className="flex items-center gap-2">
            <ClipboardCheck className="size-4 text-pine" /> 已交班 · {s.shiftNo} · {shiftOwner(s)}
          </span>
        </SectionTitle>
        <p className="mt-2 text-[14px] text-ink-2">
          应有现金 <Money cents={s.expectedCash!} /> · 实点 <Money cents={s.countedCash!} />
          {s.expectedHkd !== null && ` · 港元应有 ${formatHkd(s.expectedHkd)} · 实点 ${formatHkd(s.countedHkd ?? 0)}`} ·{' '}
          <span className={cn('font-bold', differences.length ? 'text-clay' : 'text-pine')}>{differences.length ? differences.join('，') : '现金一致'}</span>
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <PrintButton path={`/print/shift/${s.id}`} testId="shift-closed-print">
            打印交班表
          </PrintButton>
          <NetPrintButton doc={{ type: 'shift', id: s.id }} docName="交班表" testId="shift-closed-netprint" />
          <span className="text-[12.5px] text-ink-3">以后在下面「今天的班次」里点开这个班也能打。</span>
        </div>
      </div>
    </Card>
  );
}

/** 替别人交班：写清替谁、点的是谁的钱、记在谁的班上。从清单里点进来，焦点跟到这一块 */
function BehalfNotice({ shift, onCancel }: { shift: ShiftRecord; onCancel: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  return (
    <div ref={box} tabIndex={-1} className="mb-4 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-pine/40">
      <Notice
        tone="warning"
        title={`替${shiftOwner(shift)}交班：点的是${shift.drawerName ?? `${shift.staffName}钱箱`}里的钱`}
        action={
          <Button size="sm" onClick={onCancel} data-testid="shift-behalf-cancel">
            先不交
          </Button>
        }
      >
        交了这个班就结束，长短款记在{shift.drawerName ? '这个钱箱' : shift.staffName}的交班表上，交班人写你的名字。为什么替他交，写在下面的交班备注里。
      </Notice>
    </div>
  );
}

/** 当班中的班次：看汇总、报实点、交班。带 onBehalfCancel 的是替别人交，步骤和盲点规则一样，只是不列自己的交接事项、不能离开钱箱 */
function OpenShift({ shift, onClosed, onBehalfCancel }: { shift: ShiftRecord; onClosed: (s: ShiftRecord) => void; onBehalfCancel?: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [leaving, setLeaving] = useState(false);
  // 交班盲点提交过实点的：实点就是提交的那个，不能再改
  const [counted, setCounted] = useState(shift.blindCount ? (shift.blindCount.countedCash / 100).toFixed(2) : '');
  const [countedHkdText, setCountedHkdText] = useState(shift.blindCount?.countedHkd != null ? (shift.blindCount.countedHkd / 100).toFixed(2) : '');
  // 按钱箱交班时别的终端提交了实点（Codex 审查 e383bf9）：轮询带回来的实点覆盖这里填的（输入框随后锁定，交班要与提交的一致）
  // 报过以后又有现金进出、那次作废了的（2026-12-31）：把原来的数清掉，不然多半原样再报一次，照样记成假短款
  const voided = shift.blindCount ? null : (shift.blindVoided?.at(-1) ?? null);
  const savedKey = shift.blindCount ? `${shift.blindCount.countedAt}|${shift.blindCount.countedCash}|${shift.blindCount.countedHkd ?? ''}` : voided ? `作废 ${voided.id}` : null;
  const [syncedKey, setSyncedKey] = useState(savedKey);
  if (savedKey !== syncedKey) {
    setSyncedKey(savedKey);
    if (shift.blindCount) {
      setCounted((shift.blindCount.countedCash / 100).toFixed(2));
      if (shift.blindCount.countedHkd != null) setCountedHkdText((shift.blindCount.countedHkd / 100).toFixed(2));
    } else {
      setCounted('');
      setCountedHkdText('');
    }
  }
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 交班盲点（8.2.30，CM-9）：开了以后先填实点、点「提交实点」交给服务端记下（之后不能改），服务端这才给看应有与差额
  // （Codex 审查 06b2eee：之前只是页面不显示，「今天的班次」、打印预览照样看得到；现在接口不给，blind 为 true）
  const blind = useCashBlind();
  const counted0 = !!shift.blindCount;
  const hidden = !!shift.blind || (blind && !counted0);
  const [counting, setCounting] = useState(false);
  // 提交实点之前再确认一次（S2 流程测试 #7）：页面写着「提交以后不能再改」，原来点了直接提交
  const [askCount, setAskCount] = useState(false);
  const countedCents = parseYuan(counted);
  // 港元（8.2.30）：本班次收过港元时分币种对实点
  const hkd = shift.summary.hkd ?? null;
  const countedHkd = hkd ? parseYuan(countedHkdText) : null;
  const countsReady = countedCents !== null && (!hkd || countedHkd !== null);
  const diff = countedCents === null ? null : countedCents - shift.summary.cash.expected;
  const diffHkd = hkd && countedHkd !== null ? countedHkd - hkd.expected : null;
  /** 跨钱箱退款：反结账退的现金比本班收的现金多（应有现金为负），多出的部分来自别的钱箱（R1.2 口径，不改金额，只说明） */
  const crossDrawer = Math.max(0, -shift.summary.cash.expected);
  const submitCount = async () => {
    if (!countsReady) return;
    setAskCount(false);
    setCounting(true);
    setError(null);
    try {
      await api.post<ShiftRecord>(`/api/shifts/${shift.id}/blind-count`, { countedCash: countedCents, ...(hkd ? { countedHkd } : {}), ...(voided ? { recountOf: voided.id } : {}) });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setCounting(false);
      void qc.invalidateQueries({ queryKey: shiftKeys.all });
    }
  };
  const close = async () => {
    if (!countsReady) return;
    setBusy(true);
    setError(null);
    try {
      const s = await api.post<ShiftRecord>(`/api/shifts/${shift.id}/close`, {
        countedCash: countedCents,
        expectedCash: shift.summary.cash.expected,
        ...(hkd ? { countedHkd, expectedHkd: hkd.expected } : {}),
        note: note.trim(),
      });
      const differences = shiftCashDifferences(s);
      toast({ tone: 'success', title: `已交班 ${s.shiftNo}`, body: differences.length ? `${differences.join('，')}，已记入交班表` : '现金与应有一致' });
      onClosed(s);
      void qc.invalidateQueries({ queryKey: shiftKeys.all });
    } catch (e) {
      setError(errorMessage(e));
      void qc.invalidateQueries({ queryKey: shiftKeys.all });
    } finally {
      setBusy(false);
    }
  };
  /** 按钱箱交班：离开钱箱（班次照常开着，钱等交班时一起点） */
  const leave = async () => {
    setLeaving(true);
    setError(null);
    try {
      await api.post<ShiftRecord>(`/api/shifts/${shift.id}/leave`, {});
      toast({ tone: 'success', title: `已离开${shift.drawerName ?? ''}`, body: '之后你的收款不再记到这个钱箱；钱箱的班次照常开着，交班时一起点钱。' });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLeaving(false);
      void qc.invalidateQueries({ queryKey: shiftKeys.all });
    }
  };
  const onShift = shift.members.filter((m) => !m.leftAt).length;
  return (
    <Card className="p-5" data-testid={onBehalfCancel ? 'shift-behalf' : 'shift-open'}>
      {onBehalfCancel && <BehalfNotice shift={shift} onCancel={onBehalfCancel} />}
      <SectionTitle
        aside={
          <span className="flex items-center gap-2">
            {shift.drawerName && !onBehalfCancel && (
              <Button size="sm" variant="ghost" icon={<LogOut className="size-3.5" />} loading={leaving} onClick={() => void leave()} data-testid="shift-leave">
                离开钱箱
              </Button>
            )}
            <Badge tone="pine">当班中</Badge>
          </span>
        }
      >
        <span className="flex items-center gap-2">
          <ClipboardCheck className="size-4 text-pine" /> 交班表 · {shift.shiftNo}
          {shift.drawerName ? ` · ${shift.drawerName}` : ''}
        </span>
      </SectionTitle>
      <p className="mt-1 flex items-center gap-1.5 text-[13px] text-ink-3">
        <Clock3 className="size-3.5" /> {formatDateTime(shift.startedAt)} 开班 · 备用金 <Money cents={shift.openingCash} /> · 数据每 30 秒刷新
      </p>
      <MembersLine shift={shift} />
      {shift.drawerName && onShift <= 1 && !onBehalfCancel && (
        <p className="mt-1 text-[12px] text-ink-3">你是这个钱箱上最后一个人：离开后钱箱的班次还开着（钱在里面），下一位点「加入」接着收；要点钱交班就在下面确认交班。</p>
      )}
      {hidden && voided && (
        <Notice tone="warning" className="mt-4" title={`上次报的实点 ${countText(voided)} 作废了，请把钱箱重新点一遍`} data-testid="shift-recount">
          {formatTime(voided.countedAt)} {voided.countedByName}报过以后，这个班又收了或退了现金，钱箱里已经不是那个数。重新点完再提交实点；原来报的数会记在交班记录里。
        </Notice>
      )}
      {hidden ? (
        <Notice tone="info" className="mt-4" title="交班盲点：先点钱、填实点，提交以后才显示应有现金和差额">
          <span data-testid="shift-blind">店里开了交班盲点。实点提交以后不能再改，长短款照实记进交班表；提交以后又收了、退了现金的，这次作废、重新点。</span>
        </Notice>
      ) : (
        <SummaryView summary={shift.summary} />
      )}
      {!onBehalfCancel && <HandoverList />}
      <div className="mt-5 rounded-lg border border-line bg-paper/60 p-4">
        <div className="flex flex-wrap items-end gap-4">
          {!hidden && (
            <div>
              <p className="text-[12.5px] font-semibold text-ink-3">应有现金</p>
              <Money cents={shift.summary.cash.expected} className="text-[28px] font-bold text-pine" />
              <CashFormula cash={shift.summary.cash} />
            </div>
          )}
          <Field label="实点现金（元）" className="w-[200px]">
            <MoneyInput value={counted} onChange={(e) => setCounted(e.target.value)} disabled={counted0} aria-label="实点现金" data-testid="shift-counted-cash" />
          </Field>
          {hkd && (
            <Field label="实点港元（HK$）" className="w-[200px]" hint={hidden ? undefined : `应有 ${formatHkd(hkd.expected)}（${hkd.count} 笔）`}>
              <MoneyInput
                value={countedHkdText}
                onChange={(e) => setCountedHkdText(e.target.value)}
                disabled={counted0 && shift.blindCount?.countedHkd != null}
                aria-label="实点港元"
                data-testid="shift-counted-hkd"
              />
            </Field>
          )}
          {!hidden && diffHkd !== null && (
            <p className={cn('pb-2 text-[14px] font-bold', diffHkd === 0 ? 'text-pine' : 'text-clay')} data-testid="shift-diff-hkd">
              港元{diffHkd === 0 ? '与应有一致' : `${diffHkd > 0 ? '长款' : '短款'} ${formatHkd(Math.abs(diffHkd))}`}
            </p>
          )}
          {!hidden && diff !== null && (
            <p className={cn('pb-2 text-[14px] font-bold', diff === 0 ? 'text-pine' : 'text-clay')} data-testid="shift-diff">
              {hkd && '人民币'}
              {diff === 0 ? '与应有一致' : `${diff > 0 ? '长款' : '短款'} ${formatYuan(Math.abs(diff))}`}
              {crossDrawer > 0 && diff > 0 && <span className="ml-1 text-[12.5px] font-semibold text-ink-3">（其中跨钱箱退款 ¥{(Math.min(diff, crossDrawer) / 100).toFixed(2)}）</span>}
            </p>
          )}
        </div>
        {!hidden && crossDrawer > 0 && (
          <Notice tone="warning" className="mt-3" title={`应有现金是负数：本班退给客人的现金比收进的多 ¥${(crossDrawer / 100).toFixed(2)}`}>
            <span data-testid="shift-cross-drawer">
              多出的这部分不是从你的钱箱出的（例如从收银员的钱箱或保险柜拿的）。实点按你钱箱里实际的现金填，没有钱箱填
              0；交班表会记成长款，与出钱那个钱箱的短款相抵（同一钱箱合并核对）。请在交班备注里写明这笔现金是从哪里拿的。以后反结账时在「从哪个钱箱退现金」里选实际出钱的钱箱，退款就记到那个班次，不会再出现负数。
            </span>
          </Notice>
        )}
        <LocalPendingNotice action="交班" className="mt-3" />
        <TagExceptionsNotice />
        <AwayHandoverNotice />
        <Input className="mt-3" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="交班备注（选填），例如短款原因" aria-label="交班备注" />
        {hidden ? (
          <>
            <Button className="mt-3" variant="primary" size="lg" disabled={!countsReady} loading={counting} onClick={() => setAskCount(true)} data-testid="shift-reveal">
              提交实点
            </Button>
            <Dialog
              open={askCount}
              onClose={() => setAskCount(false)}
              title="提交实点？"
              description="提交以后不能再改；提交了才显示应有现金与差额。点完钱以后又收过、退过现金的，先重新点一遍。"
              width="max-w-sm"
              footer={
                <>
                  <Button variant="ghost" onClick={() => setAskCount(false)}>
                    回去再点一遍
                  </Button>
                  <Button variant="primary" loading={counting} onClick={() => void submitCount()} data-autofocus data-testid="shift-reveal-confirm">
                    确认提交
                  </Button>
                </>
              }
            >
              <p className="text-[15px] text-ink" data-testid="shift-reveal-summary">
                实点现金 <span className="num font-bold">{countedCents !== null ? formatYuan(countedCents) : '—'}</span>
                {hkd && countedHkd !== null && (
                  <>
                    {' '}
                    · 港元 <span className="num font-bold">{formatHkd(countedHkd)}</span>
                  </>
                )}
              </p>
            </Dialog>
          </>
        ) : (
          <Button className="mt-3" variant="primary" size="lg" disabled={!countsReady} loading={busy} onClick={() => void close()} data-testid="shift-close">
            确认交班
          </Button>
        )}
        {error && <Notice tone="error" title={error} className="mt-3" />}
      </div>
    </Card>
  );
}

/** 8.2.27 交班提醒：还有挂失、未交回的手牌（docs/V82227_TAG_EXCEPTIONS.md），交班时一并交接 */
function TagExceptionsNotice() {
  const can = useCan();
  const q = useQuery({
    queryKey: ['frontdesk', 'tag-exceptions'],
    queryFn: () => api.get<{ tags: TagException[] }>('/api/frontdesk/tag-exceptions'),
    enabled: can('frontdesk.read'),
  });
  const list = (q.data?.tags ?? []).filter((t) => t.kind === 'lost' || t.kind === 'unreturned');
  if (list.length === 0) return null;
  const lost = list.filter((t) => t.kind === 'lost').length;
  return (
    <Notice
      tone="warning"
      title={`还有 ${lost ? `挂失 ${lost} 张` : ''}${lost && list.length > lost ? '、' : ''}${list.length > lost ? `未交回 ${list.length - lost} 张` : ''}手牌`}
      className="mt-3"
      data-testid="shift-tag-exceptions"
    >
      {list
        .slice(0, 8)
        .map((t) => `${t.code}（${TAG_EXCEPTION_LABELS[t.kind]}${t.guest ? ` · ${t.guest.name}` : ''}）`)
        .join('、')}
      {list.length > 8 ? ` 等 ${list.length} 张` : ''}。交班时请交接给下一班；找回了在发卡台「手牌待处理」里点找回。
    </Notice>
  );
}

/**
 * 外出改版 AW10（店主 2026-12-13，待确认的默认做法）：还在外出的客人一并交接——牌号、手牌放哪、预付。
 * 只读收银台的外出清单（同一个接口），不动交班的账；没有外出的不显示
 */
function AwayHandoverNotice() {
  const can = useCan();
  const q = useQuery({ queryKey: ['frontdesk', 'away-locks'], queryFn: () => api.get<AwayList>('/api/frontdesk/away-locks'), enabled: can('frontdesk.read') });
  const list = q.data?.items ?? [];
  if (list.length === 0) return null;
  const paid = list.filter((r) => r.deposit).reduce((sum, r) => sum + r.deposit!.amount, 0);
  return (
    <Notice tone="info" title={`还有 ${list.length} 位客人外出，手牌押在店里${paid ? `、预付共 ${formatYuan(paid)}` : ''}`} className="mt-3" data-testid="shift-away">
      <ul className="mt-1 space-y-0.5">
        {list.slice(0, 12).map((r) => (
          <li key={r.lockId} data-testid={`shift-away-${r.tagCode}`}>
            <b className="num">{r.tagCode}</b> {r.guest} · {r.keepAt ? `放${r.keepAt}` : '没写放哪'} ·{' '}
            {r.deposit ? `预付 ${formatYuan(r.deposit.amount)}（${awayDepositMethodsText(r.deposit, TAG_DEPOSIT_METHOD_LABELS)}）` : '没收预付'}
          </li>
        ))}
      </ul>
      {list.length > 12 ? `等 ${list.length} 位（全部在收银台左栏「外出」里）。` : ''}交班时把这几张牌和保管条交接给下一班；客人回来在收银台打开手牌按 F2 解锁。
    </Notice>
  );
}

/** 应有现金 = 备用金 + 结账现金 + 充值现金 − 反结账退现金 + 客房押金现金（收 − 退）− 退款单退现金（之前交班的快照没有退款、押金、退款单） */
function CashFormula({ cash }: { cash: ShiftSummary['cash'] }) {
  return (
    <p className="text-[12px] text-ink-3" data-testid="shift-cash-formula">
      备用金 <Money cents={cash.opening} /> + 结账现金 <Money cents={cash.checkout} /> + 充值现金 <Money cents={cash.recharge} />
      {cash.refund ? (
        <>
          {' '}
          − 反结账退现金 <Money cents={cash.refund} />
        </>
      ) : null}
      {cash.deposit ? (
        <>
          {' '}
          {cash.deposit > 0 ? '+' : '−'} 押金现金（收 − 退） <Money cents={Math.abs(cash.deposit)} />
        </>
      ) : null}
      {cash.refundSlip ? (
        <>
          {' '}
          − 退款单退现金 <Money cents={cash.refundSlip} />
        </>
      ) : null}
      {cash.memberRefund ? (
        <>
          {' '}
          − 储值退回的现金 <Money cents={cash.memberRefund} />
        </>
      ) : null}
      {cash.scanRefund ? (
        <>
          {' '}
          − 扫码线下退的现金 <Money cents={cash.scanRefund} />
        </>
      ) : null}
      {cash.countCard ? (
        <>
          {' '}
          {cash.countCard > 0 ? '+' : '−'} 次卡现金（卖 − 退） <Money cents={Math.abs(cash.countCard)} />
        </>
      ) : null}
      {cash.cardDeposit ? (
        <>
          {' '}
          {cash.cardDeposit > 0 ? '+' : '−'} 会员卡押金现金（收 − 退） <Money cents={Math.abs(cash.cardDeposit)} />
        </>
      ) : null}
      {cash.hkd ? (
        <>
          {' '}
          − 收港元折的人民币（港元另点） <Money cents={cash.hkd} />
        </>
      ) : null}
    </p>
  );
}

/** 退款单（v0.7.20）：记到本班次的离店后部分退款；现金已从应有现金里扣，扫码、银行卡、其他列出退款单号 */
function RefundSlipsView({ slips }: { slips: NonNullable<ShiftSummary['refundSlips']> }) {
  return (
    <div className="rounded-lg border border-ember/30 bg-ember-soft/20 p-4 md:col-span-2" data-testid="shift-refund-slips">
      <p className="text-[13px] font-bold text-ink-2">
        退款单 {slips.count} 张 · <Money cents={slips.total} className="font-bold text-ember-deep" />
        <span className="ml-2 font-normal text-ink-3">{slips.byMethod.map((m) => `${PAYMENT_METHOD_LABELS[m.method]} ¥${(m.amount / 100).toFixed(2)}`).join('、')}</span>
      </p>
      <ul className="mt-2 space-y-1 text-[12.5px] text-ink-2">
        {slips.list.map((r) => (
          <li key={r.refundNo}>
            {r.refundNo}（原单 {r.checkoutNo}，¥{(r.amount / 100).toFixed(2)}，{r.reason}
            {r.operatorName ? `，${r.operatorName}从本班钱箱退` : ''}
            {r.refs
              .filter((x) => x.method !== 'cash')
              .map((x) => `；${PAYMENT_METHOD_LABELS[x.method]}${x.method === 'other' ? '：' : '退款单号 '}${x.ref}`)
              .join('')}
            ）
          </li>
        ))}
      </ul>
      <p className="mt-1.5 text-[12px] text-ink-3">现金从你的钱箱退给客人，已从应有现金里扣掉；扫码、银行卡请核对已在商户后台原路退回。</p>
    </div>
  );
}

function SummaryView({ summary }: { summary: ShiftSummary }) {
  const refunds = summary.refunds;
  return (
    <div className="mt-4 grid gap-4 md:grid-cols-2" data-testid="shift-summary">
      <div className="rounded-lg border border-line p-4">
        <p className="text-[13px] font-bold text-ink-2">
          前台结账 {summary.checkouts.count} 张 · <Money cents={summary.checkouts.total} size="key" />
        </p>
        <ul className="mt-2 space-y-1 text-[13px]">
          {summary.checkoutByMethod.length === 0 && <li className="text-ink-4">无</li>}
          {summary.checkoutByMethod.map((m) => (
            <li key={m.method} className="flex justify-between">
              <span className="text-ink-2">
                {CHECKOUT_METHOD_LABELS[m.method]} <span className="text-ink-3">· {m.count} 笔</span>
              </span>
              <Money cents={m.amount} className="font-semibold" />
            </li>
          ))}
        </ul>
        {summary.coupons.length > 0 && <p className="mt-2 text-[12px] text-ink-3">团购：{summary.coupons.map((c) => `${COUPON_PLATFORM_LABELS[c.platform]} ${c.count} 张`).join('、')}</p>}
      </div>
      <div className="rounded-lg border border-line p-4">
        <p className="text-[13px] font-bold text-ink-2">
          会员充值 {summary.recharges.count} 笔 · 实收 <Money cents={summary.recharges.paid} size="key" />
        </p>
        <ul className="mt-2 space-y-1 text-[13px]">
          {summary.recharges.byMethod.length === 0 && <li className="text-ink-4">无</li>}
          {summary.recharges.byMethod.map((m) => (
            <li key={m.method} className="flex justify-between">
              <span className="text-ink-2">
                {PAYMENT_METHOD_LABELS[m.method]} <span className="text-ink-3">· {m.count} 笔</span>
              </span>
              <Money cents={m.amount} className="font-semibold" />
            </li>
          ))}
        </ul>
        <p className="mt-2 text-[12px] text-ink-3">
          赠金 <Money cents={summary.recharges.bonus} /> · 会员工作台储值消费 {summary.walletConsumes.count} 笔 <Money cents={summary.walletConsumes.total} />
          （不是现金）
        </p>
      </div>
      {summary.byOperator && summary.byOperator.length > 0 && <OperatorsView operators={summary.byOperator} />}
      {summary.deposits && <DepositsView deposits={summary.deposits} />}
      {summary.cardDeposits && <DepositsView deposits={summary.cardDeposits} card />}
      {summary.refundSlips && <RefundSlipsView slips={summary.refundSlips} />}
      {summary.countCards && <CountCardsView cards={summary.countCards} />}
      {summary.voids.length > 0 &&
        (refunds ? (
          <Notice tone="warning" icon={<Undo2 className="size-4" />} title={`本班次反结账 ${summary.voids.length} 张 · 退款 ¥${(refunds.total / 100).toFixed(2)}`} className="md:col-span-2">
            <span data-testid="shift-refunds">
              {summary.voids.map((v) => `${v.checkoutNo}（¥${(v.amount / 100).toFixed(2)}，${v.reason}${v.voidedByName ? `，${v.voidedByName}反结账、从本班钱箱退` : ''}）`).join('；')}。
              退款按原收款方式：{refunds.byMethod.map((m) => `${CHECKOUT_METHOD_LABELS[m.method]} ¥${(m.amount / 100).toFixed(2)}`).join('、')}。
              现金从你的钱箱退给客人，已从应有现金里扣掉；扫码、银行卡、团购请在商户后台原路退回并登记退款单号。原单若是别人收的款，仍算在原收款人的班次，同一钱箱合并核对时相抵。
            </span>
          </Notice>
        ) : (
          <Notice tone="warning" icon={<Undo2 className="size-4" />} title={`本班次反结账 ${summary.voids.length} 张`} className="md:col-span-2">
            {summary.voids.map((v) => `${v.checkoutNo}（¥${(v.amount / 100).toFixed(2)}，${v.reason}${v.voidedByName ? `，${v.voidedByName}反结账、从本班钱箱退` : ''}）`).join('；')}
            。原单收过的现金不计入应有现金，请核对是否已退还或已重新收取。
          </Notice>
        ))}
    </div>
  );
}

/** 按钱箱交班（v0.7.28）：各人经办的结账与充值（一个钱箱几个人收款） */
function OperatorsView({ operators }: { operators: NonNullable<ShiftSummary['byOperator']> }) {
  return (
    <div className="rounded-lg border border-line p-4 md:col-span-2" data-testid="shift-operators">
      <p className="text-[13px] font-bold text-ink-2">各人经办</p>
      <ul className="mt-2 space-y-1 text-[13px]">
        {operators.map((o) => (
          <li key={o.staffId} className="flex flex-wrap justify-between gap-x-3">
            <span className="text-ink-2">
              {o.staffName}
              <span className="text-ink-3">
                {' '}
                · 结账 {o.checkouts.count} 张 <Money cents={o.checkouts.total} /> · 充值 {o.recharges.count} 笔 <Money cents={o.recharges.paid} />
              </span>
            </span>
            <Money cents={o.checkouts.total + o.recharges.paid} className="font-semibold" />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 次卡（v0.7.28）：本班次卖的卡、退的卡，按方式；售卡是预收、不是营业额，现金计入应有现金 */
function CountCardsView({ cards }: { cards: NonNullable<ShiftSummary['countCards']> }) {
  const line = (list: typeof cards.sales.byMethod) => (list.length ? list.map((m) => `${PAYMENT_METHOD_LABELS[m.method]} ${m.count} 张 ¥${(m.amount / 100).toFixed(2)}`).join('、') : '无');
  return (
    <div className="rounded-lg border border-line p-4 md:col-span-2" data-testid="shift-count-cards">
      <p className="text-[13px] font-bold text-ink-2">次卡（售卡是预收，不算营业额）</p>
      <p className="mt-1.5 text-[13px] text-ink-2">卖：{line(cards.sales.byMethod)}</p>
      <p className="mt-0.5 text-[13px] text-ink-2">退：{line(cards.refunds.byMethod)}</p>
      <p className="mt-1.5 text-[12px] text-ink-3">现金计入应有现金（卖的加、退的减）；扫码、银行卡退的在商户后台原路退。</p>
    </div>
  );
}

/**
 * 押金：本班次收、退的押金，按收款方式；押金是负债、不算营业额，现金押金计入应有现金。
 * 客房押金（S7）与会员卡押金（8.1.15，card）各一块
 */
function DepositsView({ deposits, card }: { deposits: NonNullable<ShiftSummary['deposits']>; card?: boolean }) {
  const line = (list: typeof deposits.received) => (list.length ? list.map((m) => `${PAYMENT_METHOD_LABELS[m.method]} ${m.count} 笔 ¥${(m.amount / 100).toFixed(2)}`).join('、') : '无');
  return (
    <div className="rounded-lg border border-line p-4 md:col-span-2" data-testid={card ? 'shift-card-deposits' : 'shift-deposits'}>
      <p className="text-[13px] font-bold text-ink-2">{card ? '会员卡押金（不算营业额、不进储值）' : '客房、手牌押金（不算营业额）'}</p>
      <p className="mt-1.5 text-[13px] text-ink-2">收：{line(deposits.received)}</p>
      <p className="mt-0.5 text-[13px] text-ink-2">退：{line(deposits.refunded)}</p>
      <p className="mt-1.5 text-[12px] text-ink-3">现金押金计入应有现金（收的加、退的减）；扫码、银行卡收的押金{card ? '退卡' : '退房'}时在商户后台原路退。</p>
    </div>
  );
}

type VoidedCount = NonNullable<ShiftRecord['blindVoided']>[number];

/** 报的实点：人民币，收过港元的带上港元 */
const countText = (c: Pick<VoidedCount, 'countedCash' | 'countedHkd'>) => `${formatYuan(c.countedCash)}${c.countedHkd === null ? '' : `、${formatHkd(c.countedHkd)}`}`;

/** 作废的实点（2026-12-31）：报过以后又有现金进出、重新点过的，原来报了多少、当时差多少列出来，交班表上不会只剩最后那次 */
function VoidedCounts({ list }: { list: VoidedCount[] }) {
  const diffText = (v: VoidedCount) => {
    if (v.expectedCash === undefined) return '';
    const diff = v.countedCash - v.expectedCash;
    return diff === 0 ? '，当时与应有一致' : `，当时${diff > 0 ? '长款' : '短款'} ${formatYuan(Math.abs(diff))}`;
  };
  return (
    <ul className="mt-3 space-y-0.5 text-[12.5px] text-ink-2" data-testid="shift-voided-counts">
      {list.map((v) => (
        <li key={v.id}>
          作废的实点：{formatDateTime(v.countedAt)} {v.countedByName}报 <span className="num font-semibold">{countText(v)}</span>
          {diffText(v)}；报过以后又有现金进出，重新点了
        </li>
      ))}
    </ul>
  );
}

function ShiftRow({ s, onBehalf }: { s: ShiftRecord; onBehalf?: () => void }) {
  const [open, setOpen] = useState(false);
  const differences = shiftCashDifferences(s);
  return (
    <li>
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left hover:bg-paper-2/60">
        <span className="num font-bold">{s.shiftNo}</span>
        <span className="text-[13px] font-semibold text-ink-2">{s.drawerName ? `${s.drawerName}（${[...new Set(s.members.map((m) => m.staffName))].join('、')}）` : s.staffName}</span>
        <span className="text-[12.5px] text-ink-3">
          {/* 夜班跨营业日的也列在这里（昨晚开、今早交），隔天的带上日期 */}
          {formatRecent(s.startedAt, serverNowMs())} – {s.endedAt ? formatRecent(s.endedAt, serverNowMs()) : '当班中'}
        </span>
        <span className="flex-1" />
        {s.status === 'open' ? (
          <Badge tone="pine">当班中</Badge>
        ) : differences.length ? (
          differences.map((text) => (
            <Badge key={text} tone="clay" icon={<Coins className="size-3" />}>
              {text}
            </Badge>
          ))
        ) : (
          <Badge tone="neutral">现金一致</Badge>
        )}
        {/* 交班盲点（8.2.30）：提交实点之前接口不给金额（blind），这里也不显示 */}
        {!s.blind && <Money cents={s.summary.checkouts.total + s.summary.recharges.paid} size="key" />}
      </button>
      {onBehalf && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 pb-3">
          <Button onClick={onBehalf} data-testid={`shift-behalf-${s.shiftNo}`}>
            替{shiftOwner(s)}交班
          </Button>
          <span className="text-[12.5px] text-ink-3">人已经走了、忘了交班的，点完钱箱在这里替他交。</span>
        </div>
      )}
      {open && s.blind && (
        <p className="border-t border-line bg-paper/50 px-4 py-3 text-[12.5px] text-ink-3" data-testid="shift-row-blind">
          交班盲点：在上面提交实点以后才显示这个班次的金额、才能打印。
        </p>
      )}
      {open && !s.blind && (
        <div className="border-t border-line bg-paper/50 px-4 pb-4">
          <SummaryView summary={s.summary} />
          {s.status === 'closed' && (
            <p className="mt-3 text-[12.5px] text-ink-3">
              应有现金 <Money cents={s.expectedCash!} />
              {s.expectedCash! < 0 && `（跨钱箱退款 ¥${(-s.expectedCash! / 100).toFixed(2)}，与出钱的钱箱相抵）`} · 实点 <Money cents={s.countedCash!} />
              {s.expectedHkd !== null && ` · 港元应有 ${formatHkd(s.expectedHkd)} · 实点 ${formatHkd(s.countedHkd ?? 0)}`} · 交班人 {s.closedByName}
              {s.handedToName ? ` · 接班 ${s.handedToName}` : ''}
              {s.note ? ` · ${s.note}` : ''}
            </p>
          )}
          {!!s.blindVoided?.length && <VoidedCounts list={s.blindVoided} />}
          <PrintButton path={`/print/shift/${s.id}`} size="sm" testId="shift-print">
            {s.status === 'closed' ? '打印交班表' : '打印预览'}
          </PrintButton>
          <NetPrintButton doc={{ type: 'shift', id: s.id }} docName={s.status === 'closed' ? '交班表' : '交班表（预览）'} size="sm" testId="shift-netprint" />
        </div>
      )}
    </li>
  );
}
