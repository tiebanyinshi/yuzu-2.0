import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import {
  ArrowLeftRight,
  ArrowRight,
  ChevronDown,
  CircleSlash,
  Clock3,
  Ellipsis,
  FilePenLine,
  HandHeart,
  Link2,
  Lock,
  LogOut,
  Plus,
  Printer,
  Hash,
  ReceiptText,
  Undo2,
  UserPlus,
  UserRound,
  X,
  ShieldCheck,
  Banknote,
  Ticket,
  UtensilsCrossed,
  Shuffle,
  TriangleAlert,
} from 'lucide-react';
import { BILL_SOURCE_LABELS, BILL_SOURCES, VISIT_STATUS_LABELS, ZONE_LABELS, type BillLine, type FrontdeskBoardRules, type VisitDetail, DEFAULT_FRONTDESK_RULES } from '@shared/frontdesk';
import { minutesText } from '@shared/benefits';
import { backfillText } from '@shared/backfill';
import { KITCHEN_STATUS_LABELS } from '@shared/dining';
import { technicianText } from '@shared/technicians';
import { maskPhone } from '@shared/labels';
import { api, errorMessage } from '../../lib/api';
import { useCan, useReasons, useSession } from '../../lib/session';
import { cn, formatDateTime, formatTime } from '../../lib/utils';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { Money } from '../../components/Money';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, IconButton, Notice, PendingBadge, Skeleton, Textarea } from '../../components/ui';
import { DishVoidDialog } from '../dining/DishVoid';
import { isOpenTodo } from '@shared/frontdesk-risk';
import { GroupMark, VipChip, VisitStatusChips, ZONE_STYLE } from './parts';
import { CASHIER_OPS, FRONTDESK_OP_LABELS, useFrontdeskPending } from './pending';
import { stayText, useServerNow } from './queries';
import { RemarksBoard } from './Remarks';
import { LineDiscountDialog } from './LineDiscountDialog';
import { DepositBlock, DepositDialog } from './DepositPanel';
import { AwayLockBlock, AwayLockDialog } from './AwayLockPanel';
import { hotkeyOf } from './hotkeys';
import { rateLabel } from '@shared/line-discount';
import { GroupMates } from './guest';
// 旧版之间互相跳（8.3.21 起发卡台、收银台换成新版以后，旧版在 -old）：照旧去旧版
import { LEGACY_PATHS } from '../frontline/frontlinePaths';
import { AUTO_DISCOUNT_LABELS } from '@shared/dining-meals';

/** incident：异常处置（8.1.15）；lost：手牌丢失（换牌对话框预先选好丢失）；buy：买角、print：打单（8.1.44，收银台） */
export type PanelAction = 'add' | 'swap' | 'join' | 'companion' | 'preview' | 'checkout' | 'ticket' | 'records' | 'move' | 'incident' | 'lost' | 'buy' | 'print' | 'group';

/**
 * 两个台（8.1.15，docs/DESKS_V8115.md；8.1.44 起「加项目」「作废」迁到收银台，docs/V8144_CASHIER.md）：
 *   · issue 发卡台的「客人卡」——身份、票种、同行、已挂的项目，换牌、同行从这里发起；不加项目、不作废，没有预结账与结账；
 *   · cashier 收银台的「账单」——加项目、买角、作废 / 退菜、改票种、打单、预结账、买单（结账）都在这里；不换牌。
 * 两个台都有「备注」（同组 / 单人，记经办人与时间）。
 */
export type Desk = 'issue' | 'cashier';

/** 右侧一栏：当前手牌的客人与共同账单，按消费来源分组；哪些能做看在哪个台 */
export function BillPanel({
  desk,
  visit,
  loading,
  error,
  rules,
  identityExtra,
  extra,
  compact,
  onAction,
  onSelectVisit,
  onChanged,
  onClose,
}: {
  desk: Desk;
  visit: VisitDetail | undefined;
  loading: boolean;
  error: unknown;
  rules: FrontdeskBoardRules | undefined;
  /** 客人一栏下面再放的内容：发卡台的会员基础权益 */
  identityExtra?: ReactNode;
  /** 明细下面再放的内容：收银台的「权益与优惠」 */
  extra?: ReactNode;
  /**
   * 收银台宽屏（8.1.44 第 11 条）：左栏清单上已经写了手牌、入场时间、在店时长，抬头不再重复（牌号留给读屏）；
   * 账单区放大，明细在左、权益与备注在右
   */
  compact?: boolean;
  onAction: (a: PanelAction) => void;
  onSelectVisit: (id: number) => void;
  onChanged: (v: VisitDetail) => void;
  onClose?: () => void;
}) {
  const now = useServerNow(visit?.serverTime);
  const [voiding, setVoiding] = useState<BillLine | null>(null);
  /** 餐饮的菜按金额分级退（8.0.8，B02）：小额直接退，超过的请值班经理及以上当场授权 */
  const [dishVoiding, setDishVoiding] = useState<BillLine | null>(null);
  const [cancelling, setCancelling] = useState(false);
  /** 单项打折（8.2.1）：在哪一行上点了「折」 */
  const [discounting, setDiscounting] = useState<BillLine | null>(null);
  /** 8.2.33 收银台「项目操作」：打开单项打折时从哪一种开始（改价 / 打折 / 赠送） */
  const [discountStart, setDiscountStart] = useState<'rate' | 'price' | 'free'>('rate');
  /** 8.2.33 收银台：点选的那一行明细（项目操作作用在它上面） */
  const [pickedId, setPickedId] = useState<number | null>(null);
  /** 手牌押金（8.2.1） */
  const [depositOpen, setDepositOpen] = useState(false);
  const [awayLockOpen, setAwayLockOpen] = useState(false);
  const [showVoided, setShowVoided] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const can = useCan();
  const session = useSession();
  const toast = useToast();
  const navigate = useNavigate();
  const pendingOps = useFrontdeskPending();
  const voidReasons = useReasons('voidReasons');
  const cancelReasons = useReasons('cancelReasons');

  if (loading && !visit) {
    return (
      <div className="space-y-3 p-5">
        <Skeleton className="h-16" />
        <Skeleton className="h-10" />
        <Skeleton className="h-48" />
      </div>
    );
  }
  if (error && !visit) return <Notice tone="error" title={errorMessage(error)} className="m-5" />;
  if (!visit) return null;
  const issue = desk === 'issue';
  // 结果待确认的操作各回各的台：结账、挂账（8.1.44 起）在收银台处理，换牌、转明细、异常在发卡台
  const pendingHere = pendingOps.filter((p) => p.visitId === visit.id && CASHIER_OPS.includes(p.type) === !issue);

  const open = visit.status === 'open';
  const active = visit.lines.filter((l) => l.status === 'active');
  const voided = visit.lines.filter((l) => l.status === 'voided');
  // 异常（8.1.15）：这次来访记过几条、其中没处理完的待办几条
  const openTodos = visit.incidents.filter((i) => isOpenTodo(i, visit.incidents, open)).length;
  const discountCents = visit.bill.discountCents ?? 0;
  const selfMinutes = rules?.selfVoidMinutes ?? DEFAULT_FRONTDESK_RULES.selfVoidMinutes;
  const canFix = (ownerId: number, at: string) => can('frontdesk.correct') || (ownerId === session.staff.id && (now - new Date(at).getTime()) / 60_000 <= selfMinutes);
  // 每一行能不能作废 / 打折（行旁的按钮、键盘、收银台的「项目操作」同一套判断）
  const voidable = (l: BillLine) => !issue && open && can('frontdesk.operate') && (l.source === 'dining' || canFix(l.postedById, l.postedAt));
  const discountable = (l: BillLine) => !issue && open && can('frontdesk.checkout') && !l.name.startsWith('门票');
  const voidLine = (l: BillLine) => (l.source === 'dining' ? setDishVoiding(l) : setVoiding(l));
  const discountLine = (l: BillLine, start: 'rate' | 'price' | 'free' = 'rate') => {
    setDiscountStart(start);
    setDiscounting(l);
  };
  const picked = active.find((l) => l.id === pickedId) ?? null;

  const leaveGroup = async () => {
    try {
      onChanged(await api.post<VisitDetail>(`/api/frontdesk/visits/${visit.id}/group`, { action: 'leave' }));
      toast({ tone: 'success', title: `${visit.tag.code} 已退出同行组` });
    } catch (e) {
      toast({ tone: 'error', title: '退出同行未成功', body: errorMessage(e) });
    }
  };

  // 账单区的几块（8.2.33：收银台另排成三栏、各自滚动，发卡台照旧一整列滚；两边用同一份）
  const pendingNotices = (
    <>
      {pendingHere.map((p) => (
        <Notice
          key={p.key}
          tone="warning"
          title={`${FRONTDESK_OP_LABELS[p.type]}结果待确认`}
          className="mb-3"
          action={
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                // 8.2.1：押金在押金对话框里处理；单项打折回到那一行的「折」
                if (p.type === 'tag_deposit' || p.type === 'tag_deposit_refund') return setDepositOpen(true);
                // 8.2.7：锁牌外出、解锁在锁牌对话框里处理
                if (p.type === 'tag_away_lock' || p.type === 'tag_away_unlock') return setAwayLockOpen(true);
                if (p.type === 'line_discount') {
                  const lineId = Number(/\/lines\/(\d+)\//.exec(p.url)?.[1]);
                  const line = visit.lines.find((l) => l.id === lineId);
                  if (line) setDiscounting(line);
                  return;
                }
                onAction(p.type === 'bill_post' ? 'add' : p.type === 'checkout' ? 'checkout' : p.type === 'line_move' ? 'move' : p.type === 'visit_incident' ? 'incident' : 'swap');
              }}
              data-testid="bill-pending-resolve"
            >
              去处理
            </Button>
          }
        >
          {p.summary}。确认前请勿重复登记，以免多记一笔。
        </Notice>
      ))}
    </>
  );
  const receiptHead = (
    <>
      <div className="flex items-center justify-between border-b border-dashed border-line-strong pb-2 text-[12px] text-ink-3">
        <span className="flex items-center gap-1 font-semibold">
          <ReceiptText className="size-3.5" /> {issue ? '已挂的项目' : `账单 ${visit.bill.billNo}`}
        </span>
        <span>
          {active.length} 项有效{issue && ' · 补单、作废在收银台'}
          {!issue && active.length > 0 && <span className="ml-2 hidden text-ink-3 md:inline">↓ 选明细 · Del 作废 · / 打折</span>}
        </span>
      </div>
    </>
  );
  const receiptBody = (
    <>
      {active.length === 0 ? (
        <div className="py-8 text-center">
          <p className="text-[14px] font-bold text-ink-2">还没有挂账</p>
          <p className="mt-1 text-[12.5px] text-ink-3">门票结账时按在店时长计算；项目、饮品等可随时挂到这张手牌</p>
          {!issue && open && can('frontdesk.operate') && (
            <Button className="mt-3" variant="secondary" icon={<Plus className="size-4" />} onClick={() => onAction('add')}>
              补单
            </Button>
          )}
        </div>
      ) : (
        BILL_SOURCES.filter((src) => active.some((l) => l.source === src)).map((src) => {
          const rows = active.filter((l) => l.source === src);
          return (
            <div key={src} className="pt-3">
              <div className="flex items-center justify-between text-[12px] font-bold text-ink-3">
                <span>{BILL_SOURCE_LABELS[src]}</span>
                <Money cents={rows.reduce((s, l) => s + (l.discount ? l.discount.finalAmount : l.amount), 0)} />
              </div>
              <ul className="mt-1.5 space-y-1.5">
                {rows.map((l) => (
                  <LineRow
                    key={l.id}
                    line={l}
                    canVoid={!issue && open && can('frontdesk.operate')}
                    allowed={l.source === 'dining' || canFix(l.postedById, l.postedAt)}
                    selfMinutes={selfMinutes}
                    onVoid={() => voidLine(l)}
                    canDiscount={discountable(l)}
                    onDiscount={() => discountLine(l)}
                    picked={compact && l.id === pickedId}
                    onPick={compact ? () => setPickedId(l.id) : undefined}
                  />
                ))}
              </ul>
            </div>
          );
        })
      )}
      {voided.length > 0 && (
        <div className="mt-3 border-t border-dashed border-line pt-2">
          <button type="button" onClick={() => setShowVoided((v) => !v)} className="flex items-center gap-1 text-[12px] font-semibold text-ink-3 hover:text-ink">
            <ChevronDown className={cn('size-3.5 transition-transform', showVoided && 'rotate-180')} />
            已作废 {voided.length} 项（留痕，不计入未结）
          </button>
          {showVoided && (
            <ul className="mt-1.5 space-y-1.5">
              {voided.map((l) => (
                <li key={l.id} className="text-[12.5px] text-ink-3">
                  <div className="flex items-baseline gap-2">
                    <span className="min-w-0 flex-1 truncate line-through">
                      {l.name} × {l.quantity}
                      {l.technician && ` · ${technicianText(l.technician)}`}
                    </span>
                    <Money cents={l.amount} className="line-through" />
                  </div>
                  <p className="text-[12px]">
                    {l.voidReason} · {l.voidedByName} {l.voidedAt && formatTime(l.voidedAt)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="mt-3 border-t border-dashed border-line-strong pt-2.5" data-testid="bill-ticket">
        {visit.ticket ? (
          <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[13px]">
            <Ticket className="size-3.5 self-center text-pine" />
            <span className="font-semibold">{issue ? `票种 · ${visit.ticket.name}` : `门票 · ${visit.ticket.name}（${visit.ticket.tierLabel}）`}</span>
            {!issue && <Money cents={visit.ticket.amount} className="font-bold" />}
            {!issue &&
              open &&
              (visit.ticket.endAt ? (
                // 反结账后重结：门票按第一次结账的时刻计算，不再跳档
                <span className="text-[12px] text-ink-3">按第一次结账 {formatTime(visit.ticket.endAt)} 计算</span>
              ) : (
                <span className="text-[12px] text-ink-3">
                  {formatTime(visit.ticket.nextJumpAt)} 后 <Money cents={visit.ticket.nextAmount} />
                </span>
              ))}
            {visit.ticket.extension && (
              <span className="text-[12px] text-lake" data-testid="bill-ticket-extension">
                会员浴票延迟 {minutesText(visit.ticket.extension.minutes)}
              </span>
            )}
            <span className="flex-1" />
            {open && can('frontdesk.operate') && (
              <button type="button" onClick={() => onAction('ticket')} className="text-[12.5px] font-semibold text-pine hover:underline" data-testid="bill-ticket-change">
                改票种
              </button>
            )}
          </p>
        ) : open ? (
          <p className="flex flex-wrap items-center gap-2 text-[13px] text-clay">
            <Ticket className="size-3.5" /> {issue ? '还没有选票种（结账前需要选择）' : '还没有选票种（结账时选）'}
            {can('frontdesk.operate') && (
              <button type="button" onClick={() => onAction('ticket')} className="font-semibold text-pine hover:underline" data-testid="bill-ticket-change">
                选择票种
              </button>
            )}
          </p>
        ) : null}
        <p className="mt-1 flex items-center gap-1.5 text-[12px] text-ink-3">
          <PendingBadge title="门票按每 12 小时跳一档计算（店主 #31）；跳档宽限默认 0 分钟、1 米以下儿童免票为默认做法，待确认" />
          门票离店结账时按在店时长计算（每 12 小时跳一档），不预先挂账
        </p>
      </div>
    </>
  );
  const rightColumn = (
    <>
      {/* 8.2.33 收银台：同组客人排成小表，放在右栏最上面（明细独占左栏的高度） */}
      {compact && visit.group && (
        <div className="mt-3 rounded-[14px] border border-line bg-card px-3.5 pt-2.5 pb-2 shadow-card" data-testid="bill-group">
          <div className="flex items-center justify-between gap-2 text-[12.5px]">
            <span className="flex items-center gap-1 font-bold text-pine">
              <Link2 className="size-3.5" /> 同组 {visit.group.groupNo}
            </span>
            <span className="text-ink-3">
              同组未结 <Money cents={visit.group.openAmountCents} size="key" className="text-ink" />
            </span>
          </div>
          <GroupMates visit={visit} onSelectVisit={onSelectVisit} onChanged={onChanged} table now={now} />
        </div>
      )}
      {extra}
      <AwayLockBlock visit={visit} cashier={!issue} onOpen={() => setAwayLockOpen(true)} />
      <DepositBlock visit={visit} onOpen={() => setDepositOpen(true)} />
      <RemarksBoard visit={visit} onChanged={onChanged} />
    </>
  );
  const historyBlock = (
    <>
      <button type="button" onClick={() => setShowHistory((v) => !v)} className="mt-3 flex items-center gap-1 px-1 text-[12px] font-semibold text-ink-3 hover:text-ink">
        <ChevronDown className={cn('size-3.5 transition-transform', showHistory && 'rotate-180')} />
        经办记录（{visit.history.length}）
      </button>
      {showHistory && (
        <ol className="mt-1.5 space-y-1 border-l-2 border-line pl-3" data-testid="bill-history">
          {visit.history.map((h, i) => (
            <li key={i} className="text-[12px] text-ink-2">
              <span className="num text-ink-3">{formatTime(h.at)}</span> {h.text} <span className="text-ink-3">· {h.operatorName}</span>
            </li>
          ))}
        </ol>
      )}
    </>
  );
  /** 收银台账单卡片底下固定的一条（8.2.33）：此刻应收 + 打单 / 预结账 / 买单；补单 / 买角 / 同行；比原来的底栏矮一半 */
  const checkoutBar = (
    <div className="shrink-0 rounded-b-[14px] border-t border-line bg-card px-4 pt-2.5 pb-3 shadow-[0_-8px_20px_-18px_rgb(28_35_31/0.35)]" data-testid="checkout-bar">
      <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
        <div className="min-w-[11rem] flex-1 basis-0">
          {open && visit.ticket ? (
            <>
              <p className="text-[12px] text-ink-3 @min-[36rem]:truncate">
                <span className="mr-2 font-semibold">应收（含门票）</span>
                <span>
                  已挂明细{' '}
                  <span data-testid="bill-total">
                    <Money cents={visit.bill.amountCents - discountCents} className="font-bold text-ink-2" />
                  </span>{' '}
                  · 门票 <Money cents={visit.ticket.amount} />
                </span>
              </p>
              <span data-testid="bill-due">
                <Money cents={visit.bill.amountCents - discountCents + visit.ticket.amount} className="text-[28px] leading-tight font-bold text-pine" />
              </span>
            </>
          ) : (
            <>
              <p className="text-[12px] font-semibold text-ink-3">{open ? '本牌未结（已挂明细）' : '账单金额'}</p>
              <span data-testid="bill-total">
                <Money cents={visit.bill.amountCents - discountCents} className="text-[26px] leading-tight font-bold text-ink" />
              </span>
            </>
          )}
          {discountCents > 0 && (
            <p className="text-[12px] text-ember" data-testid="bill-line-discount">
              原价 <Money cents={visit.bill.amountCents} /> · 单项打折已减 <Money cents={discountCents} />
            </p>
          )}
        </div>
        {open ? (
          <div className="flex flex-wrap gap-2">
            {/* 打单（8.1.44 第 9 条）：打一张预结单给客人核对，不收款、不释放手牌 */}
            <Button variant="secondary" icon={<Printer className="size-4" />} onClick={() => onAction('print')} kbd={hotkeyOf('print')} data-testid="action-print">
              打单
            </Button>
            <Button variant="secondary" icon={<ReceiptText className="size-4" />} onClick={() => onAction('preview')} kbd="F8" data-testid="action-preview">
              预结账
            </Button>
            {can('frontdesk.checkout') && (
              <Button variant="accent" icon={<Banknote className="size-4" />} onClick={() => onAction('checkout')} kbd="F9" data-testid="action-checkout">
                买单
              </Button>
            )}
          </div>
        ) : (
          visit.checkout && (
            <Button variant="secondary" icon={<ReceiptText className="size-4" />} onClick={() => onAction('records')} data-testid="bill-checkout">
              结账单 {visit.checkout.checkoutNo.slice(-4)}
            </Button>
          )
        )}
      </div>
      {open && can('frontdesk.operate') && (
        <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="cashier-post-actions">
          <Button variant="primary" className="min-w-[8rem] flex-1" icon={<Plus className="size-4" />} onClick={() => onAction('add')} kbd="F4" data-testid="action-add">
            补单
          </Button>
          <Button variant="secondary" icon={<Hash className="size-4" />} onClick={() => onAction('buy')} kbd="F6" data-testid="action-buy">
            买角
          </Button>
          <Button variant="secondary" icon={<Link2 className="size-4" />} onClick={() => onAction('group')} kbd={hotkeyOf('group')} data-testid="action-group">
            同行
          </Button>
          {/* 收银台不换牌：在发卡台 */}
          <span className="flex items-center gap-1 text-[12px] text-ink-3" data-testid="cashier-issue-hint">
            <Lock className="size-3.5 shrink-0" />
            换牌在
            <button type="button" onClick={() => navigate(`${LEGACY_PATHS.frontdesk}?v=${visit.id}`)} className="font-semibold text-pine hover:underline" data-testid="go-issue">
              发卡台 →
            </button>
          </span>
        </div>
      )}
    </div>
  );
  return (
    <section aria-label={`手牌 ${visit.tag.code} ${issue ? '客人卡' : '账单'}`} data-testid="bill-panel" data-desk={desk} className="flex h-full min-h-0 flex-col">
      {/* 抬头 */}
      <header className={cn('shrink-0 border-b border-line px-5', compact ? 'pt-3 pb-2.5' : 'pt-4 pb-3.5')}>
        {/* 收银台（8.2.33 起左边不再常驻清单）：抬头一行——牌号、分区、入场与在店时长、同行、离店与超时状态 */}
        {compact && (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1" data-testid="bill-compact-head">
            <h2 className="num text-[22px] leading-none font-bold tracking-tight" data-testid="bill-tag">
              {visit.tag.code}
            </h2>
            {visit.tag.kind === 'vip' ? (
              <VipChip level={visit.tag.vipLevel!} />
            ) : (
              <span className={cn('rounded-sm px-1.5 text-[12px] font-bold', ZONE_STYLE[visit.zone].chip)}>{ZONE_LABELS[visit.zone].short}</span>
            )}
            <span className="num text-[12.5px] text-ink-3">
              {visit.visitNo} · 入场 {formatTime(visit.checkedInAt)}
              {open && (
                <>
                  {' · '}
                  <span className="font-semibold text-ink-2" data-testid="bill-stay">
                    在店 {stayText(visit.checkedInAt, now)}
                  </span>
                </>
              )}
            </span>
            {visit.group && <GroupMark groupNo={visit.group.groupNo} count={visit.group.mates.filter((m) => m.status === 'open').length} />}
            {!open && <Badge tone={visit.status === 'cancelled' ? 'clay' : 'neutral'}>{VISIT_STATUS_LABELS[visit.status]}</Badge>}
            {open && <VisitStatusChips visit={{ checkedInAt: visit.checkedInAt, awaySince: visit.awaySince, openTodos }} now={now} testId="bill" />}
            {onClose && (
              <IconButton label="关闭账单" onClick={onClose} className="-my-1 ml-auto">
                <X className="size-[18px]" />
              </IconButton>
            )}
          </div>
        )}
        {!compact && (
          <div className="flex items-start gap-3">
            <div className={cn('flex size-[58px] shrink-0 flex-col items-center justify-center rounded-[16px]', ZONE_STYLE[visit.zone].soft)}>
              <span className={cn('text-[12px] font-bold', ZONE_STYLE[visit.zone].text)}>{ZONE_LABELS[visit.zone].title}</span>
              <span className="num text-[12px] font-semibold text-ink-3">手牌</span>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="num text-[30px] leading-none font-bold tracking-tight" data-testid="bill-tag">
                  {visit.tag.code}
                </h2>
                {visit.tag.kind === 'vip' && <VipChip level={visit.tag.vipLevel!} size="md" />}
                {visit.group && <GroupMark groupNo={visit.group.groupNo} count={visit.group.mates.filter((m) => m.status === 'open').length} />}
                {!open && <Badge tone={visit.status === 'cancelled' ? 'clay' : 'neutral'}>{VISIT_STATUS_LABELS[visit.status]}</Badge>}
              </div>
              <p className="num mt-1.5 flex flex-wrap items-center gap-x-2 text-[12.5px] text-ink-3">
                <span>{visit.visitNo}</span>
                <span className="flex items-center gap-1">
                  <Clock3 className="size-3.5" />
                  入场 {formatTime(visit.checkedInAt)}
                </span>
                {open && (
                  <span className="font-semibold text-ink-2" data-testid="bill-stay">
                    在店 {stayText(visit.checkedInAt, now)}
                  </span>
                )}
              </p>
              {/* 超时在店（超 12 / 24 / 72 小时）、临时外出、异常待办（8.1.15）：颜色都配文字与图标 */}
              {open && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 empty:hidden" data-testid="bill-status">
                  <VisitStatusChips visit={{ checkedInAt: visit.checkedInAt, awaySince: visit.awaySince, openTodos }} now={now} testId="bill" />
                  {visit.awaySince && <span className="num text-[12px] text-ink-3">{formatTime(visit.awaySince)} 起外出</span>}
                </div>
              )}
            </div>
            {onClose && (
              <IconButton label={issue ? '关闭客人卡' : '关闭账单'} onClick={onClose} className="-mt-1 -mr-2">
                <X className="size-[18px]" />
              </IconButton>
            )}
          </div>
        )}
        {/* 客人 */}
        <div className={cn('flex items-center gap-2.5 rounded-lg bg-paper-2/70 px-3 py-2', compact ? 'mt-2' : 'mt-3')}>
          <UserRound className={cn('size-4 shrink-0', visit.member ? 'text-pine' : 'text-ink-3')} />
          {visit.member ? (
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13.5px] font-bold">
                会员 {visit.member.name}
                {visit.memberGrade && (
                  <span className={cn('ml-1 text-[12px] font-semibold', visit.memberGrade.graceUntil ? 'text-ember' : 'text-yuzu-deep')} data-testid="bill-member-grade">
                    {visit.memberGrade.label}
                  </span>
                )}
                {visit.memberGrade?.trial && (
                  <span className="ml-1 text-[12px] font-semibold text-lake" data-testid="bill-member-trial">
                    体验 {visit.memberGrade.trial.label}
                  </span>
                )}{' '}
                <span className="num text-[12px] font-semibold text-ink-3">
                  {visit.member.memberNo} · {maskPhone(visit.member.phone)}
                </span>
              </p>
              <p className="num text-[12px] text-ink-3">
                本金 <Money cents={visit.member.principalBalance} /> · 赠金 <Money cents={visit.member.bonusBalance} />
                <span className="ml-1 text-ink-4">结账时可用储值支付</span>
              </p>
            </div>
          ) : (
            <p className="min-w-0 flex-1 truncate text-[13.5px] text-ink-2">散客{visit.guestLabel ? ` · ${visit.guestLabel}` : ''}</p>
          )}
        </div>
        {identityExtra}
        {visit.vipOverrideByName && (
          <p className="mt-1.5 flex items-center gap-1 px-1 text-[12px] font-semibold text-yuzu-deep" data-testid="bill-vip-override">
            <ShieldCheck className="size-3.5" /> VIP 柜由{visit.vipOverrideByName}当场授权
          </p>
        )}
        {visit.riskApproval && (
          <p className="mt-1.5 flex items-start gap-1 px-1 text-[12px] font-semibold text-yuzu-deep" data-testid="bill-risk-approval">
            <ShieldCheck className="mt-px size-3.5 shrink-0" /> 上次未结离店，发牌由{visit.riskApproval.byName}当场授权（{formatTime(visit.riskApproval.at)}）：{visit.riskApproval.reason}
          </p>
        )}
        {/* 异常处置（8.1.15）：发卡台能登记；收银台只看有几条 */}
        {((issue && open && can('frontdesk.operate')) || visit.incidents.length > 0) && (
          <div className="mt-2 flex flex-wrap items-center gap-2 px-1 text-[13px]" data-testid="bill-incidents">
            <span className="font-semibold text-ink-3">
              {visit.incidents.length === 0 ? '没有异常记录' : `异常记录 ${visit.incidents.length} 条${openTodos > 0 ? `，其中 ${openTodos} 条待办没处理完` : ''}`}
            </span>
            {issue && open && can('frontdesk.operate') && (
              <Button size="lg" variant="secondary" className="ml-auto" icon={<TriangleAlert className="size-4" />} onClick={() => onAction('incident')} data-testid="action-incident">
                异常处置
              </Button>
            )}
          </div>
        )}
        {visit.backfill && (
          <p className="mt-1.5 flex items-center gap-1 px-1 text-[12px] font-semibold text-lake" data-testid="bill-backfill">
            <FilePenLine className="size-3.5" /> {backfillText(visit.backfill)}（{formatDateTime(visit.backfill.enteredAt)} 录入，按纸质单上的接待时间 {formatDateTime(visit.backfill.actualAt)}）
          </p>
        )}
        {/* 同行 */}
        {visit.group && !compact && (
          <div className="mt-2.5" data-testid="bill-group">
            <div className="flex items-center justify-between gap-2 text-[12px]">
              <span className="flex items-center gap-1 font-bold text-pine">
                <Link2 className="size-3.5" /> 同行 {visit.group.groupNo}
              </span>
              <span className="text-ink-3">
                同行未结 <Money cents={visit.group.openAmountCents} size="key" className="text-ink" />
              </span>
            </div>
            {/* 8.2.3：同行小标签上直接移出（一键确认） */}
            <GroupMates visit={visit} onSelectVisit={onSelectVisit} onChanged={onChanged} />
          </div>
        )}
      </header>

      {compact ? (
        // 8.2.33（店主 2026-11-29）：收银台三栏各占一块、各自滚动——左边账单（明细在卡片里滚，应收与买单、补单固定在卡片底下），
        // 中间项目操作 / 优惠操作，右边同组、权益、押金、备注。整页不滚，按钮始终看得见
        <div className="@container flex min-h-0 flex-1 flex-col bg-paper-2/40">
          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 py-3 @min-[44rem]:grid @min-[44rem]:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] @min-[44rem]:grid-rows-[auto_minmax(0,1fr)] @min-[44rem]:gap-3 @min-[44rem]:overflow-hidden @min-[60rem]:grid-cols-[minmax(0,1fr)_7.5rem_minmax(0,21rem)] @min-[60rem]:grid-rows-[minmax(0,1fr)]">
            <div className="flex min-h-0 flex-col rounded-[14px] border border-line bg-card shadow-card" data-testid="receipt">
              <div className="shrink-0 px-4 pt-3">{receiptHead}</div>
              <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 pb-3" data-testid="receipt-scroll">
                {pendingHere.length > 0 && <div className="pt-3">{pendingNotices}</div>}
                {receiptBody}
                {historyBlock}
              </div>
              {!issue && checkoutBar}
            </div>
            {!issue && open && (
              <LineOps
                line={picked}
                canVoid={!!picked && voidable(picked)}
                canDiscount={!!picked && discountable(picked)}
                canMove={active.length > 0 && can('frontdesk.operate')}
                onPrice={() => picked && discountLine(picked, 'price')}
                onRate={() => picked && discountLine(picked, 'rate')}
                onFree={() => picked && discountLine(picked, 'free')}
                onVoid={() => picked && voidLine(picked)}
                onMove={() => onAction('move')}
              />
            )}
            {/* 结过账、撤销了的没有项目操作：中间那一栏留空，右栏照旧在第三栏（Codex 审查 d421a13 的 P2） */}
            {!issue && !open && <div aria-hidden className="hidden @min-[60rem]:block" />}
            <div className="scroll-thin min-w-0 @min-[44rem]:min-h-0 @min-[44rem]:overflow-y-auto @min-[44rem]:[&>*:first-child]:mt-0">{rightColumn}</div>
          </div>
        </div>
      ) : (
        <>
          {/* 小票正文 */}
          <div className="@container scroll-thin min-h-0 flex-1 overflow-y-auto bg-paper-2/40 px-4 py-4">
            {pendingNotices}
            {/* 收银台宽屏放大账单区：够宽时明细在左、权益与备注在右 */}
            <div
              className={cn(
                compact &&
                  '@min-[44rem]:grid @min-[44rem]:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] @min-[44rem]:items-start @min-[44rem]:gap-4 @min-[60rem]:grid-cols-[minmax(0,1fr)_7.5rem_minmax(0,21rem)]',
              )}
            >
              <div className="relative rounded-[14px] border border-line bg-card px-4 pt-3 pb-4 shadow-card" data-testid="receipt">
                {receiptHead}
                {receiptBody}
              </div>
              <div className={cn('min-w-0', compact && '@min-[44rem]:[&>*:first-child]:mt-0')}>{rightColumn}</div>
            </div>

            {historyBlock}
          </div>

          {/* 合计与操作：按小票栏实际宽度（容器查询）排版，金额与按钮都完整显示。
          较窄时（平板横屏右栏 360px）预结账、结账排到合计下方各占一半；够宽时与合计并排，
          金额位数多、一行放不下时按钮换到下一行靠右（合计上下的说明文字不撑宽这一行，随金额宽度折行） */}
          <footer className="@container shrink-0 border-t border-line bg-card px-5 pt-3 pb-4 shadow-[0_-8px_24px_-18px_rgb(28_35_31/0.3)]">
            <div className="flex flex-col gap-2.5 @min-[22rem]:flex-row @min-[22rem]:flex-wrap @min-[22rem]:items-end @min-[22rem]:gap-x-2">
              {!issue && open && visit.ticket ? (
                // 8.2.27（收银 demo「应收大字」）：收银台最要紧的是此刻要收多少——含门票的应收用大字，已挂明细降到下面一行
                <div className="@min-[22rem]:grow">
                  <p className="w-0 min-w-full text-[12px] font-semibold text-ink-3">此刻应收（含门票）</p>
                  <span data-testid="bill-due">
                    <Money cents={visit.bill.amountCents - discountCents + visit.ticket.amount} className="text-[36px] leading-tight font-bold text-pine" />
                  </span>
                  <p className="w-0 min-w-full text-[12.5px] text-ink-3">
                    已挂明细{' '}
                    <span data-testid="bill-total">
                      <Money cents={visit.bill.amountCents - discountCents} className="font-bold text-ink-2" />
                    </span>{' '}
                    · 门票 <Money cents={visit.ticket.amount} />
                  </p>
                  {discountCents > 0 && (
                    <p className="w-0 min-w-full text-[12px] text-ember" data-testid="bill-line-discount">
                      原价 <Money cents={visit.bill.amountCents} /> · 单项打折已减 <Money cents={discountCents} />
                    </p>
                  )}
                </div>
              ) : (
                <div className="@min-[22rem]:grow">
                  <p className="w-0 min-w-full text-[12px] font-semibold text-ink-3">{issue ? '已挂合计（不含门票）' : open ? '本牌未结（已挂明细）' : '账单金额'}</p>
                  <span data-testid="bill-total">
                    <Money cents={visit.bill.amountCents - discountCents} className={cn('leading-tight font-bold text-ink', issue ? 'text-[22px]' : 'text-[30px]')} />
                  </span>
                  {discountCents > 0 && (
                    <p className="w-0 min-w-full text-[12px] text-ember" data-testid="bill-line-discount">
                      原价 <Money cents={visit.bill.amountCents} /> · 单项打折已减 <Money cents={discountCents} />
                    </p>
                  )}
                </div>
              )}
              {issue ? (
                // 发卡台不结账：有结账权限的人从这里带着这张手牌去收银台；已经结过的去收银台看结账单
                (open ? can('frontdesk.checkout') : !!visit.checkout) && (
                  <Button
                    variant="secondary"
                    className="@min-[22rem]:ml-auto"
                    icon={<ArrowRight className="size-4" />}
                    // 按钮只带着手牌过去（到了可以先加项目、打折）；发卡台按 F9「买单」才到了直接打开结账
                    onClick={() => navigate(`${LEGACY_PATHS.cashier}?v=${visit.id}`)}
                    data-testid="go-cashier"
                  >
                    {open ? '去收银台结账' : '去收银台看结账单'}
                  </Button>
                )
              ) : open ? (
                <div className="flex flex-wrap gap-2 @min-[22rem]:ml-auto">
                  {/* 打单（8.1.44 第 9 条）：打一张预结单给客人核对，不收款、不释放手牌 */}
                  <Button
                    variant="secondary"
                    className="flex-auto @min-[22rem]:flex-none"
                    icon={<Printer className="size-4" />}
                    onClick={() => onAction('print')}
                    kbd={hotkeyOf('print')}
                    data-testid="action-print"
                  >
                    打单
                  </Button>
                  <Button
                    variant="secondary"
                    className="flex-auto @min-[22rem]:flex-none"
                    icon={<ReceiptText className="size-4" />}
                    onClick={() => onAction('preview')}
                    kbd="F8"
                    data-testid="action-preview"
                  >
                    预结账
                  </Button>
                  {can('frontdesk.checkout') && (
                    // 买单就是结账（8.1.44 第 9 条：收银台的说法）
                    <Button
                      variant="accent"
                      className="flex-auto @min-[22rem]:flex-none"
                      icon={<Banknote className="size-4" />}
                      onClick={() => onAction('checkout')}
                      kbd="F9"
                      data-testid="action-checkout"
                    >
                      买单
                    </Button>
                  )}
                </div>
              ) : (
                visit.checkout && (
                  <Button variant="secondary" className="@min-[22rem]:ml-auto" icon={<ReceiptText className="size-4" />} onClick={() => onAction('records')} data-testid="bill-checkout">
                    结账单 {visit.checkout.checkoutNo.slice(-4)}
                  </Button>
                )
              )}
            </div>
            {!issue && open && can('frontdesk.operate') && (
              // 8.1.44（第 9、10 条）：加项目、买角在收银台，作废 / 退菜在每条明细上（照旧留原因与经办人）
              <div className="mt-3 flex flex-wrap gap-2" data-testid="cashier-post-actions">
                <Button variant="primary" size="lg" className="flex-1" icon={<Plus className="size-[18px]" />} onClick={() => onAction('add')} kbd="F4" data-testid="action-add">
                  补单
                </Button>
                <Button variant="secondary" size="lg" icon={<Hash className="size-4" />} onClick={() => onAction('buy')} kbd="F6" data-testid="action-buy">
                  买角
                </Button>
                {/* 8.2.1：组合 / 拆分同行两个台都有 */}
                <Button variant="secondary" size="lg" icon={<Link2 className="size-4" />} onClick={() => onAction('group')} kbd={hotkeyOf('group')} data-testid="action-group">
                  同行
                </Button>
              </div>
            )}
            {!issue && open && (
              // 收银台不换牌、不绑同行：这几样照旧在发卡台
              <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-[12px] text-ink-3" data-testid="cashier-issue-hint">
                <Lock className="size-3.5 shrink-0" />
                换牌在发卡台。
                {can('frontdesk.operate') && (
                  <button type="button" onClick={() => navigate(`${LEGACY_PATHS.frontdesk}?v=${visit.id}`)} className="font-semibold text-pine hover:underline" data-testid="go-issue">
                    去发卡台 →
                  </button>
                )}
              </p>
            )}
            {issue && open && can('frontdesk.operate') && (
              <div className="mt-3 flex gap-2">
                <Button variant="secondary" size="lg" className="flex-1" icon={<ArrowLeftRight className="size-4" />} onClick={() => onAction('swap')} data-testid="action-swap">
                  换牌
                </Button>
                <Button variant="secondary" size="lg" icon={<Link2 className="size-4" />} onClick={() => onAction('group')} kbd={hotkeyOf('group')} data-testid="action-group">
                  同行
                </Button>
                <MoreMenu
                  items={[
                    { icon: <UserPlus className="size-4" />, label: '再发一张同行手牌', onClick: () => onAction('companion') },
                    { icon: <Link2 className="size-4" />, label: visit.group ? '改为与其他客人同行' : '与在店客人同行', onClick: () => onAction('join') },
                    ...(active.length ? [{ icon: <Shuffle className="size-4" />, label: '明细转到别的手牌', onClick: () => onAction('move') }] : []),
                    ...(visit.group ? [{ icon: <LogOut className="size-4" />, label: '退出同行组', onClick: leaveGroup }] : []),
                    { icon: <Undo2 className="size-4" />, label: '撤销误开的牌', onClick: () => setCancelling(true), danger: true },
                  ]}
                />
              </div>
            )}
          </footer>
        </>
      )}

      <QuickReasonDialog
        open={!!voiding}
        title={voiding ? `作废「${voiding.name} × ${voiding.quantity}」` : ''}
        description="作废后不计入未结金额，明细保留并标注作废原因与经办人"
        reasons={voidReasons}
        confirmLabel="确认作废"
        onClose={() => setVoiding(null)}
        onConfirm={async (reason) => {
          const v = await api.post<VisitDetail>(`/api/frontdesk/lines/${voiding!.id}/void`, { reason });
          onChanged(v);
          setVoiding(null);
          toast({ tone: 'success', title: '已作废', body: `${voiding!.name} × ${voiding!.quantity}` });
        }}
      >
        {voiding && (
          <div className="mb-3 flex items-center justify-between rounded-lg bg-paper-2 px-3 py-2 text-[13.5px]">
            <span className="font-semibold">
              {voiding.name} × {voiding.quantity}
            </span>
            <Money cents={voiding.amount} className="font-bold" />
          </div>
        )}
      </QuickReasonDialog>

      <DishVoidDialog
        dish={
          dishVoiding && {
            billLineId: dishVoiding.id,
            name: dishVoiding.name,
            quantity: dishVoiding.quantity,
            amount: dishVoiding.amount,
            postedBy: dishVoiding.postedById,
            postedAt: dishVoiding.postedAt,
            served: dishVoiding.kitchen?.status === 'served' || dishVoiding.kitchen?.status === 'done',
            // 8.1.17（BW8）：挂在这道菜上、还没退的加料，问要不要一起退
            addons: visit.lines.filter((x) => x.addonOf === dishVoiding.id && x.status === 'active'),
          }
        }
        url={dishVoiding ? `/api/frontdesk/lines/${dishVoiding.id}/void` : ''}
        onClose={() => setDishVoiding(null)}
        onDone={(dish, result) => {
          setDishVoiding(null);
          if (result && typeof result === 'object' && 'lines' in result) onChanged(result as VisitDetail);
          // 之前那一次已经退掉了（回复丢了）：重新取这位客人的账单
          else void api.get<VisitDetail>(`/api/frontdesk/visits/${visit.id}`).then(onChanged, () => {});
          toast({ tone: 'success', title: `${dish.name} 已退`, body: `${dish.name} × ${dish.quantity}` });
        }}
      />

      {discounting && (
        <LineDiscountDialog
          open
          visit={visit}
          line={discounting}
          rules={rules}
          start={discountStart}
          onClose={() => setDiscounting(null)}
          onDone={(v, message) => {
            setDiscounting(null);
            onChanged(v);
            toast({ tone: 'success', title: message });
          }}
        />
      )}
      {awayLockOpen && (
        <AwayLockDialog
          visit={visit}
          rules={rules}
          onClose={() => setAwayLockOpen(false)}
          onDone={(v, message) => {
            setAwayLockOpen(false);
            onChanged(v);
            toast({ tone: 'success', title: message });
          }}
        />
      )}
      {depositOpen && (
        <DepositDialog
          open
          visit={visit}
          rules={rules}
          onClose={() => setDepositOpen(false)}
          onDone={(v, message) => {
            onChanged(v);
            toast({ tone: 'success', title: message });
          }}
        />
      )}

      <QuickReasonDialog
        open={cancelling}
        title={`撤销来访 · ${visit.tag.code}`}
        description={active.length ? `账单上还有 ${active.length} 项未结消费，不能直接释放手牌。请先结账，或作废登记错的明细。` : '只用于开错牌、客人未入场等情况：撤销后手牌立即空闲，来访记录保留。'}
        reasons={cancelReasons}
        confirmLabel="撤销并释放手牌"
        disabled={active.length > 0}
        onClose={() => setCancelling(false)}
        onConfirm={async (reason) => {
          const v = await api.post<VisitDetail>(`/api/frontdesk/visits/${visit.id}/cancel`, { reason });
          onChanged(v);
          setCancelling(false);
          toast({ tone: 'success', title: `${visit.tag.code} 已撤销并释放` });
        }}
      />
    </section>
  );
}

/**
 * 账单的一行（8.2.1）：经办人放到最前面（工号 · 姓名 · 手机尾号），手动定的价、单项打折、免单（赠）有角标；
 * 打过折的写原价、几折、减了多少、谁打的（谁授权的）。收银台每一行旁边一个「折」
 */
function LineRow({
  line,
  canVoid,
  allowed,
  selfMinutes,
  onVoid,
  canDiscount,
  onDiscount,
  picked,
  onPick,
}: {
  line: BillLine;
  canVoid: boolean;
  allowed: boolean;
  selfMinutes: number;
  onVoid: () => void;
  canDiscount: boolean;
  onDiscount: () => void;
  /** 8.2.33 收银台：点选中的一行（项目操作作用在它上面） */
  picked?: boolean;
  onPick?: () => void;
}) {
  const d = line.discount ?? null;
  const operator = [line.postedByEmpNo, line.postedByName, line.postedByPhoneTail ? `尾号 ${line.postedByPhoneTail}` : null].filter(Boolean).join(' · ');
  // 8.2.27（收银 demo 明细行键盘）：↑↓ 在明细间移动，Del / ⌫ 作废（退菜），「/」打折
  const onKeyDown = (e: KeyboardEvent<HTMLLIElement>) => {
    if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const rows = [...document.querySelectorAll<HTMLElement>('[data-line-row]')];
      const i = rows.indexOf(e.currentTarget);
      rows[(i + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && canVoid && allowed) {
      e.preventDefault();
      onVoid();
    } else if (e.key === '/' && canDiscount) {
      e.preventDefault();
      onDiscount();
    }
  };
  return (
    <li
      className={cn(
        'group/line flex items-start gap-2 rounded-md outline-none focus-visible:bg-pine-soft/60 focus-visible:ring-2 focus-visible:ring-pine/40',
        onPick && '-mx-1.5 cursor-pointer px-1.5 py-0.5 hover:bg-paper-2',
        picked && 'bg-pine-tint ring-2 ring-pine/50 hover:bg-pine-tint',
      )}
      data-testid={`line-${line.id}`}
      data-line-row
      data-picked={picked || undefined}
      aria-selected={onPick ? !!picked : undefined}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onClick={onPick}
      onFocus={onPick}
    >
      <div className="min-w-0 flex-1">
        <p className="num text-[12px] font-semibold text-ink-3" data-testid={`line-${line.id}-operator`}>
          {operator} · {line.backfill ? formatDateTime(line.postedAt) : formatTime(line.postedAt)}
          {line.backfill && <span className="ml-1 font-semibold text-lake">· 补录 纸质单 {line.backfill.slipNo}</span>}
        </p>
        <p className="flex items-baseline gap-1.5 text-[14px]">
          {line.manualPrice && (
            <LineMark tone="lake" title="手动定的价（手动金额、时价 / 杂项、称重）">
              改价
            </LineMark>
          )}
          {d &&
            (d.finalAmount === 0 || d.rule === 'first_cup' ? (
              // 8.2.8 / 8.2.19：含餐、自助、首杯赠（系统按规则打的）也标「赠」
              <LineMark tone="clay" title={d.rule ? `${AUTO_DISCOUNT_LABELS[d.rule]}（系统按规则自动折掉）` : '这一行免单'}>
                赠
              </LineMark>
            ) : (
              <LineMark tone="ember" title="单项打折">
                折
              </LineMark>
            ))}
          <span className="truncate font-semibold">{line.name}</span>
          <span className="num shrink-0 text-[12.5px] text-ink-3">
            × {line.quantity}
            {line.quantity > 1 && (
              <>
                {' '}
                · 单价 <Money cents={line.unitPrice} />
              </>
            )}
          </span>
        </p>
        {d && (
          <p className="num text-[12px] font-semibold text-ember" data-testid={`line-${line.id}-discount`}>
            原价 <Money cents={d.listAmount} className="line-through" /> ·{' '}
            {d.rule ? (
              <>
                {AUTO_DISCOUNT_LABELS[d.rule]} · 实收 <Money cents={d.finalAmount} />
              </>
            ) : (
              <>
                {d.rate !== null ? rateLabel(d.rate) : d.finalAmount === 0 ? '免单' : '改价'} · 减 <Money cents={d.listAmount - d.finalAmount} /> · {[d.byEmpNo, d.byName].filter(Boolean).join(' ')} 打
                {d.approvedByName && `，${d.approvedByName}授权`}
                {d.reason && <span className="text-ink-3">（{d.reason}）</span>}
              </>
            )}
          </p>
        )}
        {line.technician && (
          <p className="flex items-center gap-1 text-[12px] font-semibold text-pine" data-testid={`line-${line.id}-technician`}>
            <HandHeart className="size-3.5" />
            {technicianText(line.technician)}
          </p>
        )}
        {line.kitchen && (
          <p className="flex items-center gap-1 text-[12px] font-semibold text-yuzu-deep" data-testid={`line-${line.id}-kitchen`}>
            <UtensilsCrossed className="size-3.5" />
            {KITCHEN_STATUS_LABELS[line.kitchen.status]}
            {line.kitchen.note && <span className="min-w-0 truncate text-ink-3">· {line.kitchen.note}</span>}
          </p>
        )}
      </div>
      <Money cents={d ? d.finalAmount : line.amount} className="pt-px text-[14px] font-bold" />
      {canDiscount && (
        <button
          type="button"
          onClick={onDiscount}
          aria-label={`给 ${line.name} 打折`}
          title={d ? '改折扣或恢复原价' : '给这一行打折（按折扣或填折后价）'}
          className="tap relative flex h-7 shrink-0 items-center rounded-md px-1.5 text-[12px] font-semibold text-ink-3 transition-colors hover:bg-ember-soft hover:text-ember"
          data-testid={`line-${line.id}-discount-open`}
        >
          折
        </button>
      )}
      {canVoid && (
        <button
          type="button"
          onClick={onVoid}
          disabled={!allowed}
          aria-label={`作废 ${line.name}`}
          title={line.source === 'dining' ? '退菜：小额直接退，超过的请值班经理及以上当场授权' : allowed ? '作废这项明细' : `超过 ${selfMinutes} 分钟或不是你登记的，请店主处理`}
          // 8.1.17 YS-4：危险操作写上字（原来只有图标）
          className="tap relative -mr-1 flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[12px] font-semibold text-ink-3 transition-colors hover:bg-clay-soft hover:text-clay disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-ink-3"
        >
          <CircleSlash className="size-3.5" />
          {line.source === 'dining' ? '退菜' : '作废'}
        </button>
      )}
    </li>
  );
}

/** 明细行上的角标：改价、折、赠 */
/**
 * 收银台的「项目操作」「优惠操作」（8.2.33，参照领浴收银台）：点选账单里的一行，再点这里的按钮。
 * 都是已有的能力换个入口：改价 / 打折 / 赠送 = 单项打折（填折后价、按几折、0 折免单，超出自己那一档要授权），
 * 退项 = 作废 / 退菜，转项 = 明细转到别的手牌；会员优惠在右边「权益与优惠」，结账时选。
 * 拆项、批量操作、促销活动、整张手牌项目折还没有后端，下一版定了规则再做（店主 2026-11-29）。
 */
function LineOps({
  line,
  canVoid,
  canDiscount,
  canMove,
  onPrice,
  onRate,
  onFree,
  onVoid,
  onMove,
}: {
  line: BillLine | null;
  canVoid: boolean;
  canDiscount: boolean;
  canMove: boolean;
  onPrice: () => void;
  onRate: () => void;
  onFree: () => void;
  onVoid: () => void;
  onMove: () => void;
}) {
  const op = (label: string, enabled: boolean, onClick: () => void, testId: string, title?: string) => (
    <Button variant="secondary" size="sm" className="h-9 justify-center @min-[60rem]:w-full" disabled={!enabled} onClick={onClick} data-testid={testId} title={title}>
      {label}
    </Button>
  );
  const pickFirst = line ? undefined : '先点选左边账单里的一行';
  return (
    <div
      className="order-first col-span-full mb-3 flex flex-wrap items-center gap-2 @min-[44rem]:mb-0 @min-[60rem]:order-none @min-[60rem]:col-span-1 @min-[60rem]:flex-col @min-[60rem]:items-stretch"
      data-testid="line-ops"
    >
      <p className="text-[12px] font-bold text-ink-3 @min-[60rem]:mt-1">项目操作</p>
      {op('改价', canDiscount, onPrice, 'op-price', pickFirst ?? (canDiscount ? '填这一行的折后价' : '门票按在店时长算，不能单独改价'))}
      {op('打折', canDiscount, onRate, 'op-rate', pickFirst ?? '按几折打（8 = 八折）')}
      {op('赠送', canDiscount, onFree, 'op-free', pickFirst ?? '这一行免单（0 折），超出自己那一档要授权')}
      {op('退项', canVoid, onVoid, 'op-void', pickFirst ?? (canVoid ? '作废这一行（餐饮按退菜）' : '超过自己能作废的时间，请值班经理'))}
      {op('转项', canMove, onMove, 'op-move', '把明细转到别的手牌')}
      <p className="text-[12px] font-bold text-ink-3 @min-[60rem]:mt-2">优惠操作</p>
      {op(
        '会员优惠',
        true,
        () => document.querySelector<HTMLElement>('[data-testid="bill-perks"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }),
        'op-perks',
        '会员折扣、签赠、券、次卡：看右边「权益与优惠」，买单时勾选',
      )}
      {/* 一直占着这一行：点选明细时版面不跳（平板上操作排在账单上面，跳了会点偏，CI 平板竖屏 d421a13） */}
      <p className="w-full truncate text-[12px] leading-snug text-ink-3 @min-[60rem]:mt-1" data-testid={line ? 'line-ops-picked' : undefined}>
        {line ? (
          <>
            已选：<b className="text-ink-2">{line.name}</b>
          </>
        ) : (
          '先点选左边账单里的一行'
        )}
      </p>
    </div>
  );
}

function LineMark({ tone, title, children }: { tone: 'lake' | 'ember' | 'clay'; title: string; children: ReactNode }) {
  const cls = { lake: 'bg-lake-soft text-lake', ember: 'bg-ember-soft text-ember', clay: 'bg-clay-soft text-clay' }[tone];
  return (
    <span title={title} className={cn('shrink-0 self-center rounded-[5px] px-1 text-[12px] leading-[18px] font-bold', cls)}>
      {children}
    </span>
  );
}

function MoreMenu({ items }: { items: { icon: ReactNode; label: string; onClick: () => void; danger?: boolean }[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <Button variant="secondary" size="lg" aria-label="更多操作" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="px-3.5" data-testid="action-more">
        <Ellipsis className="size-5" />
      </Button>
      {open && (
        <div role="menu" className="absolute right-0 bottom-[calc(100%+8px)] z-30 w-56 animate-rise rounded-lg border border-line bg-card p-1.5 shadow-pop">
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
              className={cn(
                'flex h-11 w-full items-center gap-2.5 rounded-md px-3 text-left text-[14px] font-semibold',
                it.danger ? 'text-clay hover:bg-clay-soft' : 'text-ink-2 hover:bg-paper-2 hover:text-ink',
              )}
            >
              {it.icon}
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** 带常用原因的确认框：作废明细、撤销来访 */
function QuickReasonDialog({
  open,
  title,
  description,
  reasons,
  confirmLabel,
  disabled,
  children,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  reasons: readonly string[];
  confirmLabel: string;
  disabled?: boolean;
  children?: ReactNode;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useResetOnOpen(open, () => {
    setReason('');
    setError(null);
  });
  const ok = reason.trim().length >= 2 && !disabled;
  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            variant="danger"
            disabled={!ok}
            loading={busy}
            data-testid="reason-confirm"
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await onConfirm(reason.trim());
              } catch (e) {
                setError(errorMessage(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
      {!disabled && (
        <>
          <div className="flex flex-wrap gap-1.5">
            {reasons.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setReason(r)}
                className={cn(
                  'tap relative h-9 rounded-full border px-3.5 text-[13px] font-semibold',
                  reason === r ? 'border-clay bg-clay-soft text-clay' : 'border-line bg-card text-ink-2 hover:border-line-strong',
                )}
              >
                {r}
              </button>
            ))}
          </div>
          <Textarea className="mt-2.5" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="或填写原因（至少 2 个字）" maxLength={200} aria-label="原因" />
        </>
      )}
      {error && <Notice tone="error" title={error} className="mt-3" />}
    </Dialog>
  );
}
