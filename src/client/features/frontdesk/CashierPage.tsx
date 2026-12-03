// 收银台（8.1.15，docs/DESKS_V8115.md 第 3.3 节）：客人离店结账。左边是待结账清单（在店的手牌），直接敲牌号回车就打开；
// 右边是账单，带这位客人能用的权益与优惠；预结账、结账、结账记录都在这里。
// 8.1.44（docs/V8144_CASHIER.md）：加项目、作废 / 退菜、买角（敲数字代号挂项目）、打单（打预结单）、备注板块都在这里；
// 打开一位客人后左栏收成一列窄的清单、账单区放大，账单抬头不再重复手牌、入场时间、在店时长。
// 接待发牌、换牌、同行在发卡台（FrontdeskPage）。两个台共用一个「补录纸质单」状态（desk.tsx 的 DeskLayout）。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { ArrowDownWideNarrow, Calculator, FilePenLine, Gift, Hash, Keyboard, ListChecks, ReceiptText, Search, ShieldCheck, Store, Ticket, UserRound, X } from 'lucide-react';
import { matchTags, normalizeTagCode, uniqueTagMatch, ZONE_LABELS, type BoardTag, type VisitDetail } from '@shared/frontdesk';
import { useCan, useSession } from '../../lib/session';
import { cn, formatTime, isTypingTarget } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { EmptyState } from '../../components/EmptyState';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { Sheet } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, IconButton, Kbd, Segmented, Select, Skeleton } from '../../components/ui';
import { UnsettledPayBanner } from '../pay/ScanPay';
import { UnusedVerificationsBanner } from '../pay/VoucherVerify';
import { CrossDayShiftNotice } from '../shift/ShiftGate';
import { BackfillBar, useBackfill } from './backfill';
import { BillPanel, type PanelAction } from './BillPanel';
import { CheckoutDialog, CheckoutRecordsDialog } from './CheckoutDialog';
import { BillPerks, gradeShort } from './desk';
import { ChecksDialog } from './FrontdeskPage';
import { overstayOf } from '@shared/frontdesk-risk';
import { GroupMark, VipChip, VisitStatusChips, ZoneChip } from './parts';
import { DeskTool, DeskToolbar, ToolDivider } from './DeskTools';
import { stayMinutes, stayText, useBoard, useCheckoutPreview, useRefreshFrontdesk, useServerNow, useVisit } from './queries';
import { FindGuestDialog } from './ToolDialogs';
import { PreviewDialog } from './VisitDialogs';
import { PriceTrialDialog } from './PriceTrialDialog';
import { AddItemsDialog } from './AddItemsDialog';
import { MoveLinesDialog } from './MoveLinesDialog';
import { focusRemark, GroupDialog, openPrebill, useDeskHotkeys } from './hotkeys';
import { lazyPage } from '../../lib/lazyPage';
import { frontlineResumePath } from '../frontline/frontlinePaths';

// 改票种的对话框在结账那份代码里（结账对话框本来就在这一页）
const TicketDialog = lazyPage(() => import('./CheckoutDialog').then((m) => m.TicketDialog));

type QueueFilter = 'all' | 'spent' | 'group' | 'long';
type QueueSort = 'code' | 'amount' | 'stay';
const SORT_LABELS: Record<QueueSort, string> = { code: '按牌号', amount: '金额高的在前', stay: '在店久的在前' };

export function CashierPage() {
  const session = useSession();
  const can = useCan();
  const navigate = useNavigate();
  const toast = useToast();
  const board = useBoard();
  const refresh = useRefreshFrontdesk();
  const [params, setParams] = useSearchParams();
  const selectedId = Number(params.get('v')) || null;
  const visit = useVisit(selectedId);
  const now = useServerNow(board.data?.serverTime);
  const backfill = useBackfill();

  const [q, setQ] = useState('');
  const [cursor, setCursor] = useState(0);
  const [picked, setPicked] = useState(false);
  const [filter, setFilter] = useState<QueueFilter>('all');
  const [sort, setSort] = useState<QueueSort>('code');
  const [dialog, setDialog] = useState<null | { kind: 'preview' | 'add' | 'buy' | 'ticket' | 'group' | 'move' } | { kind: 'checkout'; ids?: number[] } | { kind: 'records'; checkoutId?: number }>(
    null,
  );
  const [checksOpen, setChecksOpen] = useState(false);
  const [finding, setFinding] = useState(false);
  const [trial, setTrial] = useState(false);
  /** 在店清单抽屉（8.2.33） */
  const [queueOpen, setQueueOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const tags = board.data?.tags ?? [];
  const inStore = useMemo(() => tags.filter((t) => t.visit), [tags]);
  // 敲的牌号只在在店的手牌里找；对上的是空闲牌时另外提示（没有账单可看）
  const matches = useMemo(() => (q ? matchTags(inStore, q) : []), [inStore, q]);
  const unique = useMemo(() => (q ? uniqueTagMatch(inStore, q) : null), [inStore, q]);
  const idle = useMemo(() => (q && matches.length === 0 ? uniqueTagMatch(tags, q) : null), [tags, q, matches.length]);
  const primary = picked ? matches[Math.min(cursor, matches.length - 1)] : (unique ?? undefined);

  const select = useCallback(
    (id: number | null) => {
      const next = new URLSearchParams(params);
      if (id) next.set('v', String(id));
      else next.delete('v');
      setParams(next, { replace: true });
    },
    [params, setParams],
  );
  const openTag = useCallback(
    (t: BoardTag) => {
      setQ('');
      setCursor(0);
      setPicked(false);
      if (t.visit) select(t.visit.id);
    },
    [select],
  );

  // 从顶部「结果待确认」进入：结账打开结账对话框，退款单打开结账记录里的原结账单
  const resume = params.get('resume');
  useEffect(() => {
    if (!resume) return;
    // 发牌、换牌、转明细在发卡台处理：带着这几种来的转过去（挂账 8.1.44 起在收银台）
    // 8.2.1：单项打折、手牌押金待确认的，打开这位客人的账单，在账单里的提醒上处理
    const inBill = resume === 'line_discount' || resume === 'tag_deposit' || resume === 'tag_deposit_refund' || resume === 'tag_away_lock' || resume === 'tag_away_unlock';
    const records = resume === 'checkout_refund' || resume === 'cashier_request';
    if (resume !== 'checkout' && !records && resume !== 'bill_post' && !inBill) {
      navigate(`${frontlineResumePath('frontdesk')}?${params}`, { replace: true });
      return;
    }
    if (!board.data) return;
    if (!records && (!visit.data || visit.data.id !== selectedId)) return;
    if (records) setDialog({ kind: 'records', checkoutId: Number(params.get('c')) || undefined });
    else if (resume === 'bill_post') setDialog({ kind: 'add' });
    else if (!inBill) setDialog({ kind: 'checkout' });
    const next = new URLSearchParams(params);
    next.delete('resume');
    next.delete('c');
    setParams(next, { replace: true });
  }, [resume, board.data, visit.data, selectedId, params, setParams, navigate]);

  // 快捷键（8.2.1，hotkeys.tsx）：F1 充卡、F3 备注、F4 补单（原「加项目」）、F6 买角、F7 同行、F8 预结账、F9 买单、F10 打单；没打开手牌时先选手牌
  const hotkeys = useDeskHotkeys({
    desk: 'cashier',
    tags,
    visit: visit.data && visit.data.id === selectedId ? visit.data : null,
    onSelect: select,
    allowed: (a) => (a === 'checkout' ? can('frontdesk.checkout') : a === 'recharge' ? can('recharge.create') : a === 'remark' ? true : can('frontdesk.operate')),
    perform: (a, v) => {
      if (!v) return;
      if (a === 'print') printPrebill(v);
      else if (a === 'remark') {
        if (!focusRemark()) toast({ tone: 'error', title: '这张手牌现在不能写备注' });
      } else if (a === 'recharge') rechargeFor(v);
      else if (a === 'add' || a === 'buy' || a === 'preview' || a === 'checkout' || a === 'group') setDialog({ kind: a });
    },
  });

  // 盲打牌号：在页面任意位置直接敲数字或字母，自动进入牌号框（F 键由上面的快捷键管）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // 窄屏时账单是侧滑抽屉（也是 dialog），不挡；其他弹窗打开时不响应
      if (document.querySelector('[role="dialog"]:not([aria-label="手牌账单"])')) return;
      // 补单台开着（8.2.33）：敲的字是给项目搜索框的，不跳去牌号框
      if (document.querySelector('[data-testid="supplement-desk"]')) return;
      const sheetOpen = !!document.querySelector('[role="dialog"][aria-label="手牌账单"]');
      if (isTypingTarget(e.target)) return;
      if (/^[0-9a-zA-Z]$/.test(e.key)) {
        e.preventDefault();
        if (sheetOpen) select(null);
        searchRef.current?.focus();
        setQ((v) => normalizeTagCode(v + e.key));
        setCursor(0);
      } else if (e.key === 'Escape' && selectedId) {
        select(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId, select]);

  const queue = useMemo(() => {
    const list = inStore.filter((t) => {
      const v = t.visit!;
      if (filter === 'spent') return v.amountCents > 0;
      if (filter === 'group') return v.groupId !== null;
      if (filter === 'long') return overstayOf(stayMinutes(v.checkedInAt, now)) !== null;
      return true;
    });
    // 按牌号时沿用手牌板的顺序（分区、柜型、号段）
    if (sort === 'amount') return [...list].sort((a, b) => b.visit!.amountCents - a.visit!.amountCents);
    if (sort === 'stay') return [...list].sort((a, b) => a.visit!.checkedInAt.localeCompare(b.visit!.checkedInAt));
    return list;
  }, [inStore, filter, sort, now]);

  const stats = board.data?.stats;
  const open = visit.data?.status === 'open';
  // 这位客人现在能用的权益（与结账对话框同一个核对接口，按此刻计价）
  const perks = useCheckoutPreview(selectedId && open ? [selectedId] : [], !!selectedId && !!open && !dialog);

  /** 打单（8.1.44）：这位客人与同组在店的手牌一起打一张预结单（与「预结账」默认勾选的一样），新窗口打开、读到数据自动调出打印 */
  function printPrebill(v: VisitDetail) {
    if (!openPrebill(v)) toast({ tone: 'error', title: '打印窗口被浏览器拦下了', body: '请在地址栏右侧允许本站弹出窗口，再点一次打单' });
  }
  /** 充卡（8.2.1 F1）：这张手牌上的会员，到会员工作台打开充值；没有会员的到工作台查会员 */
  function rechargeFor(v: VisitDetail) {
    if (v.member) navigate(`/crm?m=${v.member.id}&resume=recharge`);
    else {
      toast({ tone: 'info', title: `手牌 ${v.tag.code} 上没有会员`, body: '在会员工作台查到会员（或新建）后充值；买单时也能把会员记到手牌上' });
      navigate('/crm');
    }
  }
  const afterChange = (v: VisitDetail, message: string) => {
    setDialog(null);
    refresh([v.id]);
    toast({ tone: 'success', title: message });
  };

  const panel = (
    <BillPanel
      desk="cashier"
      visit={visit.data}
      loading={visit.isPending}
      error={visit.error}
      rules={board.data?.rules}
      extra={visit.data ? <BillPerks visit={visit.data} preview={perks.data} loading={perks.isPending} /> : undefined}
      compact
      onAction={(a: PanelAction) => {
        if (a === 'print') {
          if (visit.data) printPrebill(visit.data);
        } else if (a === 'preview' || a === 'checkout' || a === 'records' || a === 'add' || a === 'buy' || a === 'ticket' || a === 'group' || a === 'move') setDialog({ kind: a });
      }}
      onSelectVisit={select}
      onChanged={() => refresh(selectedId ? [selectedId] : [])}
      onClose={() => select(null)}
    />
  );

  return (
    <>
      {/* 8.2.33（docs/V8233_DESK_LAYOUT.md）：页头一行——标题旁一行小字统计（未结合计中等字重），工具收成右上角一排图标 */}
      <PageHeader
        dense
        title="收银台"
        subtitle={
          stats ? (
            <span className="whitespace-nowrap" data-testid="desk-stats">
              在店 <b className="num font-bold text-pine">{stats.inStore}</b>
              {' · '}同行 <b className="num font-semibold text-ink-2">{stats.groups}</b> 组{' · '}未结合计 <Money cents={stats.unsettledCents} className="text-[14px] font-semibold text-ink" />
            </span>
          ) : (
            session.storeName
          )
        }
        actions={
          <DeskToolbar>
            <DeskTool label="找客人" icon={<Search />} onClick={() => setFinding(true)} data-testid="open-find-guest" />
            <DeskTool label="结账记录" icon={<ReceiptText />} onClick={() => setDialog({ kind: 'records' })} data-testid="open-checkouts" />
            {(can('platform.redeem') || can('platform.settle')) && <DeskTool label="平台核销" icon={<Store />} onClick={() => navigate('/crm/platform')} data-testid="open-platform" />}
            {/* 价目表第四批：按生效中的价目表试算一笔（不开单） */}
            <DeskTool label="价目试算" icon={<Calculator />} onClick={() => setTrial(true)} data-testid="open-price-trial" />
            <ToolDivider />
            {can('frontdesk.backfill') && (
              <DeskTool
                label="补录纸质单"
                icon={<FilePenLine />}
                active={backfill.state.active}
                aria-pressed={backfill.state.active}
                onClick={() => backfill.setState({ active: !backfill.state.active, slipNo: '', at: '' })}
                data-testid="backfill-toggle"
              />
            )}
            <ToolDivider />
            <DeskTool label="自检" icon={<ShieldCheck />} onClick={() => setChecksOpen(true)} data-testid="open-checks" />
            <DeskTool label="快捷键" kbd="?" icon={<Keyboard />} onClick={hotkeys.openHelp} data-testid="open-hotkeys" />
          </DeskToolbar>
        }
      />
      {/* 8.2.33（店主 2026-11-29，参照领浴收银台）：左边不再常驻待结账清单——上面只有牌号框，敲出来就整块是这位客人的账单，
          同组客人排成一张小表在账单抬头；清单收进「在店清单」抽屉（筛选、排序、超时与签赠提醒照旧） */}
      <div className="flex min-h-0 flex-1 flex-col" data-testid="cashier-layout" data-expanded={!!selectedId}>
        <div className="shrink-0 space-y-2 border-b border-line px-5 pt-3 pb-2.5 md:px-6">
          {/* 8.2.33：班次提醒降成一行提示条（点开看详情，可关闭） */}
          <CrossDayShiftNotice slim />
          {/* 8.0.21 扫码收款：收了钱没入账、还在支付中、原路退款没完成的 */}
          <UnsettledPayBanner />
          {/* 8.0.21 平台验券：验过券没结账的 */}
          <UnusedVerificationsBanner />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="relative w-full max-w-[420px] min-w-[240px] flex-1">
              <Hash className="pointer-events-none absolute top-1/2 left-3.5 size-[18px] -translate-y-1/2 text-ink-3" />
              <input
                ref={searchRef}
                value={q}
                onChange={(e) => {
                  setQ(normalizeTagCode(e.target.value));
                  setCursor(0);
                  setPicked(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (primary) {
                      openTag(primary);
                      searchRef.current?.blur();
                    }
                  } else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
                    e.preventDefault();
                    setCursor((c) => (picked ? Math.min(c + 1, Math.max(0, matches.length - 1)) : Math.max(0, matches.indexOf(unique ?? matches[0]!))));
                    setPicked(true);
                  } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
                    e.preventDefault();
                    setCursor((c) => (picked ? Math.max(0, c - 1) : Math.max(0, matches.indexOf(unique ?? matches[0]!))));
                    setPicked(true);
                  } else if (e.key === 'Escape') {
                    setQ('');
                    searchRef.current?.blur();
                  }
                }}
                placeholder="直接敲牌号（末位即可），回车看账单"
                aria-label="牌号快检"
                data-testid="tag-search"
                autoComplete="off"
                className="num h-11 w-full rounded-[12px] border border-line-strong bg-card pr-10 pl-10 text-[20px] font-bold tracking-wide outline-none placeholder:text-[14px] placeholder:font-medium placeholder:tracking-normal focus:border-pine focus:shadow-[0_0_0_3px_rgb(36_73_58/0.12)]"
              />
              {q && (
                <button type="button" aria-label="清空" onClick={() => setQ('')} className="absolute top-1/2 right-3 -translate-y-1/2 rounded-md p-1 text-ink-3 hover:text-ink">
                  <X className="size-4" />
                </button>
              )}
            </div>
            <Button variant="secondary" icon={<ListChecks className="size-4" />} onClick={() => setQueueOpen(true)} data-testid="open-queue">
              在店清单 <span className="num text-pine">{inStore.length}</span>
            </Button>
            {q && (
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-[13px]" aria-live="polite">
                {matches.length > 0 ? (
                  <>
                    <span className="text-ink-3" data-testid="search-hint">
                      {primary || matches.length === 1 ? `对上 ${matches.length} 张，回车打开：` : `对上 ${matches.length} 张，方向键选中后回车，或直接点：`}
                    </span>
                    {matches.slice(0, 8).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => openTag(t)}
                        className={cn(
                          'tap relative flex h-8 items-center gap-1.5 rounded-full border px-3 font-bold',
                          t === primary ? 'border-pine bg-pine text-paper' : 'border-line bg-card text-ink-2 hover:border-line-strong',
                        )}
                        data-testid={`match-${t.code}`}
                      >
                        <span className="num">{t.code}</span>
                        <span className="text-[12px] font-semibold opacity-75">{t.visit!.memberName ?? t.visit!.guestLabel}</span>
                        {t === primary && <Kbd className="ml-0.5 border-white/30 bg-white/15 text-paper">↵</Kbd>}
                      </button>
                    ))}
                  </>
                ) : idle ? (
                  <span className="font-semibold text-clay" data-testid="search-hint">
                    手牌 {idle.code} 现在没有在店的客人（{idle.locked ? '锁定' : '空闲'}），没有账单可看
                  </span>
                ) : (
                  <span className="font-semibold text-clay" data-testid="search-hint">
                    没有匹配「{q}」的在店手牌
                  </span>
                )}
              </div>
            )}
          </div>
          <BackfillBar />
        </div>

        {/* 账单：主区域整块 */}
        <div className="min-h-0 flex-1">
          {selectedId && visit.data?.id === selectedId && dialog?.kind === 'add' ? (
            // 8.2.33 补单台（原「加项目」）：占账单区整块，餐饮的菜只记账、不出厨房单。
            // 按来访分开（key）：补单台开着时换了一位客人，点了的项目不跟过去（Codex 审查 d421a13 的 P1）
            <AddItemsDialog key={visit.data.id} open inline noKitchen visit={visit.data} onClose={() => setDialog(null)} onDone={(v) => afterChange(v, `已挂到 ${v.tag.code}`)} />
          ) : selectedId ? (
            panel
          ) : (
            <div className="flex h-full flex-col items-center justify-center px-8 text-center" data-testid="cashier-empty">
              <EmptyState
                art="calm"
                className="py-6"
                title={board.data && inStore.length === 0 ? '现在没有在店的客人' : '敲牌号看账单'}
                description="直接敲牌号（如 23）回车，同组的客人一起列出来；补单、买角、打折、作废、打单、买单、同行、押金都在账单里。要挑人点上面的「在店清单」。"
              />
              <div className="mt-1 space-y-1 text-[12.5px] text-ink-3">
                <p className="flex flex-wrap items-center justify-center gap-1.5">
                  <Keyboard className="size-4" /> <Kbd>F9</Kbd> 买单 · <Kbd>F10</Kbd> 打单 · <Kbd>F1</Kbd> 充卡 · <Kbd>F7</Kbd> 同行 · <Kbd>F3</Kbd> 备注 · <Kbd>?</Kbd> 全部
                </p>
                <p>没打开手牌时按，会先让你选手牌。</p>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 在店清单（8.2.33 收进抽屉）：筛选、排序、点一行打开账单 */}
      <Sheet open={queueOpen} onClose={() => setQueueOpen(false)} label="在店清单" width="w-[min(520px,100vw)]">
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-5 py-3">
          <h2 className="text-[15px] font-bold text-ink">在店清单</h2>
          <span className="num text-[13px] text-ink-3">{inStore.length} 位</span>
          <IconButton label="关闭在店清单" onClick={() => setQueueOpen(false)} className="ml-auto">
            <X className="size-[18px]" />
          </IconButton>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2.5 px-5 pt-3 pb-2">
          <Segmented
            size="sm"
            value={filter}
            onChange={setFilter}
            ariaLabel="筛选"
            options={[
              { value: 'all', label: `全部 ${inStore.length}` },
              { value: 'spent', label: '有消费' },
              { value: 'group', label: '同行' },
              { value: 'long', label: '超 12 小时' },
            ]}
          />
          <label className="ml-auto flex items-center gap-1.5 text-[12.5px] text-ink-3">
            <ArrowDownWideNarrow className="size-4" />
            <Select value={sort} onChange={(e) => setSort(e.target.value as QueueSort)} aria-label="排序" className="h-8 w-auto text-[13px]" data-testid="queue-sort">
              {(Object.keys(SORT_LABELS) as QueueSort[]).map((s) => (
                <option key={s} value={s}>
                  {SORT_LABELS[s]}
                </option>
              ))}
            </Select>
          </label>
        </div>
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 pt-1 pb-8" data-testid="cashier-queue">
          {board.isPending ? (
            <div className="space-y-2">
              {Array.from({ length: 8 }, (_, i) => (
                <Skeleton key={i} className="h-[60px] rounded-[14px]" />
              ))}
            </div>
          ) : board.error ? (
            <LoadFailed title="待结账清单没取回来" onRetry={() => void board.refetch()} retrying={board.isFetching}>
              {board.error.message}
            </LoadFailed>
          ) : inStore.length === 0 ? (
            <EmptyState art="calm" title="现在没有在店的客人" description="客人在发卡台发了牌，就会出现在这里；离店时敲牌号回车结账。" />
          ) : queue.length === 0 ? (
            <p className="py-10 text-center text-[13.5px] text-ink-3">这个筛选下没有手牌</p>
          ) : (
            <ul className="grid grid-cols-1 gap-2">
              {queue.map((t) => (
                <QueueRow
                  key={t.id}
                  tag={t}
                  now={now}
                  selected={t.visit!.id === selectedId}
                  onClick={() => {
                    setQueueOpen(false);
                    openTag(t);
                  }}
                />
              ))}
            </ul>
          )}
        </div>
      </Sheet>

      {visit.data && dialog?.kind === 'preview' && (
        <PreviewDialog open visit={visit.data} tags={tags} onClose={() => setDialog(null)} onCheckout={can('frontdesk.checkout') ? (ids) => setDialog({ kind: 'checkout', ids }) : undefined} />
      )}
      {visit.data && dialog?.kind === 'checkout' && (
        <CheckoutDialog
          open
          visit={visit.data}
          tags={tags}
          initialIds={dialog.ids}
          onClose={() => setDialog(null)}
          onDone={(d) => {
            setDialog(null);
            refresh(d.bills.flatMap((b) => (b.visitId === null ? [] : [b.visitId])));
            toast({ tone: 'success', title: `已结清 ${d.bills.map((b) => b.tagCode ?? `桌 ${b.tableName}`).join('、')}`, body: `结账单 ${d.checkoutNo}，手牌已释放` });
            select(null);
          }}
        />
      )}
      <CheckoutRecordsDialog open={dialog?.kind === 'records'} focusId={dialog?.kind === 'records' ? (dialog.checkoutId ?? visit.data?.checkout?.id ?? null) : null} onClose={() => setDialog(null)} />
      <ChecksDialog open={checksOpen} onClose={() => setChecksOpen(false)} />
      <FindGuestDialog open={finding} tags={tags} onClose={() => setFinding(false)} onPick={select} />
      {trial && <PriceTrialDialog open onClose={() => setTrial(false)} />}
      {/* 8.1.44：加项目、买角（同一个挂账对话框，买角打开时先敲数字代号）、改票种在收银台 */}
      {visit.data && dialog?.kind === 'buy' && (
        <AddItemsDialog open visit={visit.data} buyCodes={board.data?.rules.buyCodes ?? []} onClose={() => setDialog(null)} onDone={(v) => afterChange(v, `已挂到 ${v.tag.code}`)} />
      )}
      {/* 8.2.33「项目操作 → 转项」：明细转到别的手牌（与发卡台同一个对话框） */}
      {visit.data && dialog?.kind === 'move' && (
        <MoveLinesDialog
          open
          visit={visit.data}
          tags={tags}
          rules={board.data?.rules}
          onClose={() => setDialog(null)}
          onDone={(v, toVisitId) => {
            if (toVisitId) refresh([toVisitId]);
            afterChange(v, '明细已转到别的手牌');
          }}
        />
      )}
      {visit.data && dialog?.kind === 'group' && <GroupDialog open visit={visit.data} tags={tags} onClose={() => setDialog(null)} onDone={(v, message) => afterChange(v, message)} />}
      {hotkeys.node}
      {visit.data && dialog?.kind === 'ticket' && (
        <TicketDialog open visit={visit.data} onClose={() => setDialog(null)} onDone={(v) => afterChange(v, `${v.tag.code} 票种改为 ${v.ticket?.name ?? ''}`)} />
      )}
    </>
  );
}

/**
 * 待结账清单的一行：牌号、客人与档阶、同行、手上的券 / 签赠、备注标签（8.1.44）、在店多久、已挂多少。
 */
function QueueRow({ tag, now, selected, onClick }: { tag: BoardTag; now: number; selected: boolean; onClick: () => void }) {
  const v = tag.visit!;
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        data-testid={`queue-${tag.code}`}
        aria-pressed={selected}
        aria-label={`手牌 ${tag.code}，${ZONE_LABELS[tag.zone].title}，${v.memberName ? `会员 ${v.memberName}` : '散客'}，已挂 ${(v.amountCents / 100).toFixed(2)} 元`}
        className={cn(
          'flex w-full items-center gap-3 rounded-[14px] border bg-card text-left shadow-card transition-[box-shadow,border-color] hover:border-line-strong hover:shadow-lift',
          'min-h-[60px] px-3.5 py-2',
          selected ? 'border-pine ring-2 ring-pine ring-offset-2 ring-offset-paper' : 'border-line',
        )}
      >
        <span className={'flex w-[72px] shrink-0 flex-col items-start gap-1'}>
          <span className={'num text-[20px] leading-none font-bold tracking-tight'}>{tag.code}</span>
          {tag.kind === 'vip' ? <VipChip level={tag.vipLevel!} /> : <ZoneChip zone={tag.zone} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5 text-[13.5px]">
            {v.memberName ? (
              <>
                <UserRound className="size-3.5 shrink-0 text-pine" />
                <span className="min-w-0 truncate font-bold">{v.memberName}</span>
                {v.memberGradeLabel && (
                  <span className="shrink-0 rounded-sm bg-yuzu-soft px-1 text-[12px] font-bold text-yuzu-deep" title={v.memberGradeLabel}>
                    {gradeShort(v.memberGradeLabel)}
                  </span>
                )}
              </>
            ) : (
              <span className="min-w-0 truncate text-ink-3">{v.guestLabel || '散客'}</span>
            )}
            {v.groupNo && <GroupMark groupNo={v.groupNo} count={v.groupOpenCount} />}
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-ink-3">
            <span className="num font-semibold">
              入场 {formatTime(v.checkedInAt)} · 在店 {stayText(v.checkedInAt, now)}
            </span>
            {/* 前台备注的标签（8.1.44）：客诉等，收银别漏看 */}
            {v.remarkTags.map((t) => (
              <span key={t} className="rounded-sm bg-clay-soft px-1 font-bold text-clay" data-testid={`queue-${tag.code}-remark`}>
                {t}
              </span>
            ))}
            {/* 超时在店（8.1.15：超 12 / 24 / 72 小时黄 / 橙 / 红）、临时外出、异常待办：颜色都配文字与图标 */}
            <VisitStatusChips visit={v} now={now} testId={`queue-${tag.code}`} />
            {/* 手上有能用的签赠 / 券：提醒收银别漏了 */}
            {v.gifts > 0 && (
              <span className="flex items-center gap-0.5 rounded-sm bg-yuzu-soft px-1 font-bold text-yuzu-deep" data-testid={`queue-${tag.code}-gift`}>
                <Gift className="size-3" /> 签赠 {v.gifts}
              </span>
            )}
            {v.coupons - v.gifts > 0 && (
              <span className="flex items-center gap-0.5 rounded-sm bg-pine-soft px-1 font-bold text-pine" data-testid={`queue-${tag.code}-coupon`}>
                <Ticket className="size-3" /> 券 {v.coupons - v.gifts}
              </span>
            )}
          </span>
        </span>
        <span className="shrink-0 text-right">
          {v.amountCents > 0 ? <Money cents={v.amountCents} className="text-[16px] font-bold text-ink" /> : <span className="text-[12px] text-ink-4">未挂账</span>}
          <span className="block text-[12px] text-ink-3">{v.lineCount > 0 ? `${v.lineCount} 项` : '只有门票'}</span>
        </span>
      </button>
    </li>
  );
}
