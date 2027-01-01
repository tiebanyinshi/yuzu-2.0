/**
 * 收银台（CashierDeskPage）中间一栏：页签「消费明细 / 操作记录 / 历史账单」；结清、速查、补单台、收款时多出来的那几块也在这一栏。
 * 只管画：状态、处理函数、按键都在 CashierDeskPage 里，这里全靠 props。
 */
import type { ReactNode } from 'react';
import { CircleCheck, ReceiptText, UserRound } from 'lucide-react';
import { awayUntilText } from '@shared/away-lock';
import { minutesText } from '@shared/benefits';
import {
  CHECKOUT_METHOD_LABELS,
  checkoutMoneySplit,
  checkoutOffText,
  checkoutPrepaidText,
  checkoutReceivedOf,
  COUPON_PLATFORM_LABELS,
  type CheckoutDetail,
  type CheckoutPreview,
  type CheckoutSummary,
  type MemberDiscountOption,
} from '@shared/checkout';
import type { CheckoutCouponOption } from '@shared/coupons';
import { backfillText } from '@shared/backfill';
import { KITCHEN_STATUS_LABELS } from '@shared/dining';
import { BILL_SOURCE_LABELS, type BillLine, type VisitDetail, type VisitHistoryEvent } from '@shared/frontdesk';
import { sortedVisitIds } from '@shared/grants';
import { approverTiersLabel, effectiveDiscountRateText, poolAfterPerkExclusion, rateLabel, resolveDiscountPolicy } from '@shared/line-discount';
import { ticketDiscountTag } from '@shared/ticket-discount';
import { pickedTicketName, pickNote, ticketExtraLines, ticketPassSuffix } from '@shared/ticket-pick';
import { maskPhone } from '@shared/labels';
import { technicianText } from '@shared/technicians';
import { billReasons } from '@shared/guest-pending';
import { formatYuan } from '@shared/money';
import { TAG_DEPOSIT_KIND_LABELS, TAG_DEPOSIT_METHOD_LABELS, TAG_DEPOSIT_REFUND_LABELS, type TagDeposit } from '@shared/tag-deposit';
import { api } from '../../lib/api';
import type { useCan } from '../../lib/session';
import { cn, formatTime } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import type { useToast } from '../../components/Toast';
import { Button, Kbd, Notice, Skeleton } from '../../components/ui';
import { NetPrintButton } from '../print/NetPrintButton';
import { PrintButton } from '../print/PrintButton';
import { InvoiceRequestButton } from '../sales-invoices/InvoiceRequest';
import { ShiftGate } from '../shift/ShiftGate';
import { AddItemsDialog } from '../frontdesk/AddItemsDialog';
import { BackfillNotice, type useBackfill } from '../frontdesk/backfill';
import { LineOpStrip, type LineOp } from './CashierLineOps';
import { DealTag, TeamSelfDue, TeamCard } from './TeamCard';
import {
  billSubtotalOf,
  billTicketOf,
  giftOriginText,
  TICKET_LINE,
  type CountCardPick,
  type DeferredPick,
  type LookupInfo,
  type Mate,
  type MidTab,
  type StagedCoupon,
  type StagedReduce,
} from './cashierDeskModel';
import { checkoutInvoice, doneSplitOf, type DoneSplit } from './cashierDeskStay';
import { isKid, KidMark, kidTicketNote, SmallKidsMark } from './cashierDeskKid';
import { CheckoutReceipt, PerkRow } from '../frontdesk/CheckoutReceipt';
import { BillPerks } from '../frontdesk/desk';
import { CashierDeskNotices } from './CashierDeskNotices';
import { useGuestRules } from '../frontdesk/queries';
import { BillPending, MemberPayStrip, useMateStream, type MateStream } from './CashierDeskMates';
import { awayTicketDue, awayTicketLabel, awayTimesOf, dayTime } from './cashierDeskAway';
import { AwayTimesNote } from './CashierDeskAwayList';
import { BillLockStrip } from './cashierDeskBillLock';
import { CashierTrail, type ReduceDraft } from './cashierDeskAdjust';
import { couponNote } from './cashierDeskGroupBuy';
import { heldNote, openPrepayReceipt, prepaidNote } from './cashierDeskPrepay';
import { cashBackOf } from './cashierDeskPreSettle';
import { DeskPresenceNote } from '../frontdesk/DeskPresence';
import { GroupMark } from '../frontdesk/parts';
import { PaymentsSection, type PayMember, type usePayRows, type WalletHint } from '../frontdesk/payments';
import { PayConflictNotice } from '../pay/PayConflictNotice';
import type { PayScope } from '../pay/ScanPay';
import { PendingPanel, type useFrontdeskOp } from '../frontdesk/pending';
import { CashierMemberActs } from './cashierDeskMember';
import { teamLeftPrepay } from './cashierDeskTeam';
import type { usePerks } from './cashierDeskPerks';
import { stayText, type useBoard, type useCheckout, type useCheckoutPreview, type useCheckouts, type useRefreshFrontdesk, type useVisit } from '../frontdesk/queries';

export type CheckoutSnapshot = {
  visitIds: number[];
  expectedTotal: number;
  change: number;
  offsetBy: Map<string, number>;
  deposits: CheckoutPreview['deposits'];
  stayLines: { tagCode: string; amount: number }[];
  mates: readonly Mate[];
  stayIds: number[];
};

/** 结账单只记入账额。找零、留场预付与开票提示只用这次提交时核对过的那份。 */
export function checkoutCompletion(detail: CheckoutDetail, source: CheckoutSnapshot | null) {
  const ids = detail.bills.map((b) => b.visitId);
  if (!source || detail.status !== 'completed' || detail.totalAmount !== source.expectedTotal || ids.length !== source.visitIds.length || !source.visitIds.every((id) => ids.includes(id))) {
    return { detail, ids, change: null, cashBack: 0, offset: 0, split: null, invoice: [], stayIds: [] };
  }
  const { change, offsetBy, stayLines, deposits, mates, stayIds } = source;
  return {
    detail,
    ids,
    change,
    cashBack: cashBackOf(deposits, offsetBy),
    offset: [...offsetBy.values()].reduce((n, a) => n + a, 0),
    split: doneSplitOf(detail, offsetBy, stayLines, mates, stayIds),
    invoice: checkoutInvoice(detail, stayLines, deposits),
    stayIds: stayLines.length ? stayIds : [],
  };
}

/** 中：照 demo——页签「消费明细 / 操作记录 / 历史账单」一直在；明细行能选、能就地做单项操作；收款时这一栏上面多出收款要确认的几块 */
export function CashierDeskBill({
  v,
  open,
  selectedId,
  visit,
  board,
  now,
  toast,
  can,
  refresh,
  leaving = false,
  tab,
  goTab,
  hist,
  histRows,
  histCur,
  setHistCur,
  histId,
  setHistId,
  histDetail,
  setRecordsId,
  viewCheckout,
  result,
  doneOffset,
  doneSplit = null,
  nextGuest,
  lookup,
  lookupInfo,
  trail,
  me,
  undo,
  supplement,
  setSupplement,
  paying,
  op,
  finish,
  waitingNos,
  unstartedOk,
  setUnstartedOk,
  refreshTeam,
  showRows,
  payFor,
  pay,
  backfill,
  preview,
  p,
  payMembers,
  walletHint,
  visitIds,
  total,
  due,
  mates,
  teamKey,
  canEdit,
  activeLines,
  curLine,
  pickLine,
  ticketSel,
  onTicket,
  lineOp,
  setLineOp,
  lineKeys,
  activeReduce,
  setReduce,
  autoDiscount,
  countCard,
  setCardUses,
  perkCoupon,
  perks,
  waiveShown,
  activeCoupons,
  removeCoupon,
  heldDeposits,
  refundOp,
  refundDeposit,
  payByMap,
  setPayBy,
  codeOf,
  setRoomDlg,
  stream,
  cover,
}: {
  v: VisitDetail | null;
  open: boolean;
  selectedId: number | null;
  visit: ReturnType<typeof useVisit>;
  board: ReturnType<typeof useBoard>;
  now: number;
  toast: ReturnType<typeof useToast>;
  can: ReturnType<typeof useCan>;
  refresh: ReturnType<typeof useRefreshFrontdesk>;
  tab: MidTab;
  goTab: (k: MidTab) => void;
  hist: ReturnType<typeof useCheckouts>;
  histRows: CheckoutSummary[];
  histCur: number;
  setHistCur: (i: number) => void;
  histId: number | null;
  setHistId: (id: number | null) => void;
  histDetail: ReturnType<typeof useCheckout>;
  setRecordsId: (id: number | null) => void;
  /** 打开的手牌已结账：去历史账单里看那张结账单（补打、退款 / 反结账）；没有结账单是 null */
  viewCheckout: (() => void) | null;
  result: CheckoutDetail | null;
  /** CX96：这次结清里押金、预付抵掉的 */
  doneOffset: number;
  /** 前台体验 02：这一笔里有买单不离场的——一共收了多少、怎么分的；没有是 null */
  doneSplit?: DoneSplit | null;
  nextGuest: () => void;
  lookup: string | null;
  lookupInfo: LookupInfo;
  trail: VisitDetail['history'];
  /** 操作记录里的撤销（8.3.30 I17）：我是谁、点了哪一条 */
  me: number;
  undo: (u: NonNullable<VisitHistoryEvent['undo']>, text: string) => void;
  /** 账单区换成下单台（出单）或补单台（不出单）：店主 2026-12-20 收银台两个入口分开；null 是看账单 */
  supplement: null | 'order' | 'supplement';
  setSupplement: (desk: null | 'order' | 'supplement') => void;
  paying: boolean;
  op: ReturnType<typeof useFrontdeskOp<CheckoutDetail>>;
  finish: (detail: CheckoutDetail) => void;
  waitingNos: string[];
  unstartedOk: string;
  setUnstartedOk: (x: string) => void;
  /** 刷新这一组的手牌并重新核对（退完房、结束使用以后） */
  refreshTeam: (ids: number[]) => void;
  showRows: boolean;
  /** 防并发 BK2–BK5：别处在收、收了没入账的（PayConflictNotice） */
  payFor: PayScope & { current?: number | null; canPass: boolean };
  pay: ReturnType<typeof usePayRows>;
  backfill: ReturnType<typeof useBackfill>;
  preview: ReturnType<typeof useCheckoutPreview>;
  p: CheckoutPreview | undefined;
  /** 能刷的会员卡：结账是核对里的会员，外出收预付是这几张手牌上的（AW19）；没取到为 null */
  payMembers: PayMember[] | null;
  walletHint?: WalletHint;
  visitIds: number[];
  total: number | null;
  due: number | null;
  mates: Mate[];
  teamKey: string;
  canEdit: boolean;
  activeLines: BillLine[];
  curLine: BillLine | null;
  pickLine: (id: number) => void;
  /** 中栏连续排同组几张手牌、会员条（8.3.26 I22 / I14 / I15） */
  stream: MateStream;
  /** 选中的是门票那一行；在门票上按 → / 再点一下是改票种 */
  ticketSel: boolean;
  onTicket: () => void;
  lineOp: { id: number; start: LineOp | null } | null;
  setLineOp: (x: { id: number; start: LineOp | null } | null) => void;
  /** 单项操作的按键：数字键「等一下再选」用页面的那一个（读卡器在打时页面能作废）；页面正在问一句、开着「全部功能」时收起来（见 LineOpStrip） */
  lineKeys: { picker: DeferredPick; asking: boolean };
  activeReduce: StagedReduce | null;
  /** 记一条整单调整（要授权）；null = 撤销现在这一条（8.3.30） */
  setReduce: (x: ReduceDraft | null) => void;
  autoDiscount: MemberDiscountOption | null;
  countCard: CountCardPick;
  setCardUses: (x: { key: string; uses: Record<number, number> }) => void;
  perkCoupon: CheckoutCouponOption | null;
  /** 权益里的券、整单免掉（SY5）：撤销券、撤销整单免掉，扫的券码用不上时写原因 */
  perks: Pick<ReturnType<typeof usePerks>, 'setPerk' | 'setWaive' | 'typedNote' | 'typedCode'>;
  /** F4 整单免掉（只记在页面上，收款时授权）；没有为 null */
  waiveShown: { amount: number; reason: string } | null;
  activeCoupons: StagedCoupon[];
  /** 撤掉登记在账单上的团购券（8.3.34，写原因） */
  removeCoupon: (c: StagedCoupon) => void;
  heldDeposits: TagDeposit[];
  refundOp: ReturnType<typeof useFrontdeskOp<VisitDetail>>;
  refundDeposit: (x: VisitDetail, d: TagDeposit) => Promise<void>;
  payByMap: Record<number, number>;
  setPayBy: (x: { key: string; map: Record<number, number> }) => void;
  codeOf: (id: number) => string;
  /** 结账前提醒里的退房、结束使用框开着没有（开着时不认刷卡） */
  setRoomDlg: (open: boolean) => void;
  /** 收银台改版 CX31：外出清单在中栏打开时盖住明细（关掉回到明细） */
  cover?: ReactNode;
  /** CX82：只勾了团员、走团员离场：套餐的提醒不再写「现在还不能结」。团员结完账、按「下一位」之前也是（这几张已离场，原来这时冒出「现在还不能结」，看着像没结成） */
  leaving?: boolean;
}) {
  const refundedDeposits = (v?.deposits ?? []).filter((d) => d.status === 'refunded');
  const mateStream = useMateStream(v, open, mates, stream, pickLine, now);
  const guestRules = useGuestRules();
  // 团队套餐按成交价收（店主 2026-12-11 TD7）：这张牌在结账核对里的套餐（套餐内抵了哪几行、1 份成交价、保底差额）
  const dv = v ? p?.visits.find((x) => x.visitId === v.id) : undefined;
  const ticket = v ? billTicketOf(v) : null;
  const fixedAt = open && ticket?.endAt;
  const dealOf = (lineId: number) => dv?.lines.find((x) => x.id === lineId)?.dealCovered ?? 0;
  const dealTicket = dv?.deal?.covered.some((c) => c.ref === 'ticket' || c.ref.startsWith('pass:')) ?? false;
  if (cover) return cover;
  return (
    // 收银改版第一批：抬头（锁单条、预付）、明细、底下的本人应付加起来比这一栏高时整栏滚（原来明细区撑出栏外、本人应付被切掉）
    <section className="flex min-h-0 min-w-0 flex-1 basis-[420px] flex-col overflow-y-auto rounded-[14px] border border-line bg-card" data-testid="bill-main">
      <div role="tablist" aria-label="中间面板" className="flex shrink-0 flex-wrap items-center gap-1 border-b border-line px-4 py-2">
        {(
          [
            ['lines', '消费明细', null],
            // 同组换焦点时先顶上的那份（批量取的）不带操作记录：取回完整的之前不写条数，不闪成 0
            ['trail', '操作记录', v && !visit.isPlaceholderData ? v.history.length : null],
            ['hist', '历史账单', histRows.length || null],
          ] as const
        ).map(([k, label, count]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => goTab(k)}
            className={cn('h-9 rounded-full px-3.5 text-[13px] font-semibold', tab === k ? 'bg-pine text-paper' : 'text-ink-2 hover:bg-paper-2')}
            data-testid={`mid-tab-${k}`}
          >
            {label}
            {count !== null && <span className="num ml-1.5 opacity-70">{count}</span>}
          </button>
        ))}
        {v && open && <DeskPresenceNote visitIds={mates.length ? mates.map((m) => m.visitId) : [v.id]} codeOf={mates.length > 1 ? codeOf : undefined} className="ml-auto" />}
      </div>

      {tab === 'hist' ? (
        histId ? (
          <div className="flex min-h-0 flex-1 flex-col" data-testid="hist-detail">
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-5 py-2.5">
              <Button variant="secondary" size="sm" onClick={() => setHistId(null)}>
                返回 <Kbd>Esc</Kbd>
              </Button>
              <span className="text-[13px] font-semibold">处理这张账单</span>
              <span className="ml-auto flex flex-wrap gap-2">
                <PrintButton path={`/print/checkout/${histId}`} size="sm" testId="hist-print">
                  补打结账单
                </PrintButton>
                {histDetail.data && <InvoiceRequestButton sourceType="checkout" sourceId={histId} mark={histDetail.data.invoice} />}
                <Button variant="secondary" size="sm" onClick={() => setRecordsId(histId)} data-testid="hist-refund">
                  退款 / 反结账
                </Button>
              </span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              {histDetail.isPending ? (
                <Skeleton className="h-48" />
              ) : histDetail.isError && !histDetail.data ? (
                <LoadFailed title="这张账单没有取回来" onRetry={() => void histDetail.refetch()} />
              ) : histDetail.data ? (
                <CheckoutReceipt detail={histDetail.data} />
              ) : null}
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col" data-testid="hist-list">
            <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-5 py-2.5 text-[12.5px] text-ink-3">
              <span className="font-semibold text-ink-2">今天营业日已结的账单，最新的在上面</span>
              {/* 换营业日、搜单、当天汇总：打开柚子的「结账记录」列表（同旧版工具栏的「结账记录」，0 = 不定位到哪一张） */}
              <Button variant="secondary" size="sm" onClick={() => setRecordsId(0)} data-testid="hist-records">
                换日子 · 搜单 · 汇总
              </Button>
              <span className="ml-auto">
                <Kbd>↑</Kbd> <Kbd>↓</Kbd> 选择 · <Kbd>Enter</Kbd> 处理这张账单 · <Kbd>Esc</Kbd> 回到明细
              </span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {hist.isPending ? (
                <Skeleton className="m-4 h-40" />
              ) : hist.isError && !hist.data ? (
                <LoadFailed title="历史账单没有取回来" onRetry={() => void hist.refetch()} />
              ) : histRows.length === 0 ? (
                <p className="px-5 py-10 text-center text-[13px] text-ink-3">今天还没有已结的账单。结完的每一单都会出现在这里，可以补打小票、退款或反结账。</p>
              ) : (
                histRows.map((h, i) => {
                  // 前台体验 06：主金额写实付；原合计、套餐抵扣、抹零另起一行，先付与这次收分开写
                  const m = checkoutMoneySplit(h);
                  const sub = [checkoutOffText(m), checkoutPrepaidText(m)].filter(Boolean);
                  return (
                    <div key={h.id} className={cn('flex items-center gap-3 border-b border-line px-5 py-2.5', i === histCur && 'bg-pine-tint')}>
                      <button
                        type="button"
                        onClick={() => setHistCur(i)}
                        onDoubleClick={() => setHistId(h.id)}
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                        data-testid={`hist-row-${h.checkoutNo}`}
                      >
                        <span className="num w-[48px] shrink-0 text-[12.5px] text-ink-3">{formatTime(h.createdAt)}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13.5px] font-semibold">
                            <span className="num">No.{h.checkoutNo}</span> · {[...h.tagCodes, ...h.tableNames.map((t) => `桌 ${t}`)].join('、')}
                          </span>
                          <span className="block truncate text-[12px] text-ink-3">
                            {/* 没收款的单（结 ¥0）接口给的收款方式是 null（同柚子结账记录 CheckoutDialog 的写法） */}
                            {(h.methods ?? []).map((m) => CHECKOUT_METHOD_LABELS[m]).join(' + ') || '免收'} · {h.operatorName} ·{' '}
                            <span className={cn('font-semibold', h.status === 'voided' || h.refundedAmount > 0 ? 'text-clay' : 'text-pine')}>
                              {h.status === 'voided' ? '已反结账' : h.refundedAmount > 0 ? `已退款 ${formatYuan(h.refundedAmount)}` : '已结清'}
                            </span>
                          </span>
                          {sub.length > 0 && (
                            <span className="num block text-[12px] text-ink-3" data-testid={`hist-split-${h.checkoutNo}`}>
                              {sub.map((t) => (
                                <span key={t} className="block truncate">
                                  {t}
                                </span>
                              ))}
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="block text-[12px] text-ink-3">实付</span>
                          <span data-testid={`hist-paid-${h.checkoutNo}`}>
                            <Money cents={m.received} className={cn('text-[14px] font-semibold', h.status === 'voided' && 'text-ink-4 line-through')} />
                          </span>
                        </span>
                      </button>
                      <Button variant="secondary" size="sm" onClick={() => setHistId(h.id)}>
                        处理
                      </Button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )
      ) : result ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center" data-testid="checkout-done">
          <CircleCheck className="size-10 text-pine" />
          <h2 className="text-[20px] font-bold">已结清 · {result.checkoutNo}</h2>
          {/* CX96（店主 2026-12-14 验收）：实收是客人付的（含押金、预付在这次抵的），不是结账合计——团队套餐抵扣、抹零、优惠不算 */}
          <p className="text-[13px] text-ink-2" data-testid="checkout-done-received">
            手牌 {result.bills.map((b) => b.tagCode ?? b.tableName).join('、')} 已释放，实收 <Money cents={checkoutReceivedOf(result.payments)} size="key" />
          </p>
          {doneOffset > 0 && (
            <p className="text-[12.5px] text-ink-3" data-testid="checkout-done-offset">
              其中押着的押金、预付抵了 {formatYuan(doneOffset)}，这次收 {formatYuan(Math.max(0, checkoutReceivedOf(result.payments) - doneOffset))}
            </p>
          )}
          {/* 前台体验 02：这张结账单只管离场的；替留下的先付的另写一行，合计和底部「已收款」同一个数 */}
          {doneSplit?.id === result.id && (
            <p className="text-[12.5px] font-semibold text-lake" data-testid="checkout-done-stays">
              {doneSplit.rows
                .filter((r) => r.kind === 'stay')
                .map((r) => `${r.text} ${formatYuan(r.amount ?? 0)}`)
                .join('、')}
              ，不在这张结账单里；这一笔一共收 {formatYuan(doneSplit.total)}
            </p>
          )}
          {result.perks.length > 0 && (
            // 这一单用了的优惠与赠送（同旧版结账单上的那一块）
            <div className="w-full max-w-[420px] space-y-1.5 rounded-[12px] border border-line bg-paper-2 px-4 py-2.5 text-left text-[13px]" data-testid="checkout-done-perks">
              {result.perks.map((k) => (
                <PerkRow key={k.paymentId} perk={k} />
              ))}
            </div>
          )}
          <div className="mt-2 flex flex-wrap justify-center gap-2">
            <PrintButton path={`/print/checkout/${result.id}`} size="lg" testId="checkout-print">
              打印结账单
            </PrintButton>
            {/* 8.3.35 I20：结清以后直接打到小票机（带开票码）；打印方式是「本机打印」或没有网口打印权限的不显示 */}
            <NetPrintButton doc={{ type: 'checkout', id: result.id }} size="lg" testId="checkout-netprint" />
            <Button variant="primary" size="lg" onClick={() => nextGuest()} data-testid="checkout-next">
              下一位 <Kbd>Enter</Kbd>
            </Button>
          </div>
        </div>
      ) : !selectedId && lookup ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4" data-testid="lookup-card">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="text-[12.5px] text-ink-3">速查</span>
            <span className="num text-[24px] leading-none font-bold">{lookup}</span>
            <span className="rounded-sm bg-paper-3 px-1.5 text-[12px] font-bold text-ink-2">{lookupInfo.status}</span>
            <span className="ml-auto text-[12px] text-ink-3">
              <Kbd>Esc</Kbd> 退出速查
            </span>
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-[13px] md:grid-cols-4">
            {lookupInfo.facts.map(([k, val]) => (
              <div key={k}>
                <dt className="text-[12px] text-ink-3">{k}</dt>
                <dd className="font-semibold">{val}</dd>
              </div>
            ))}
          </dl>
          <h3 className="mt-4 text-[13px] font-bold">今天这张牌结过的账单</h3>
          {lookupInfo.bills.length === 0 ? (
            <p className="mt-1 text-[12.5px] text-ink-3">今天营业日里没有结过账。往日的单收银员查不了，要值班经理查。</p>
          ) : (
            lookupInfo.bills.map((h) => (
              <div key={h.id} className="mt-1.5 flex items-center gap-3 rounded-[10px] border border-line bg-paper-2 px-3 py-2 text-[13px]">
                <span className="num w-[48px] shrink-0 text-ink-3">{formatTime(h.createdAt)}</span>
                <span className="min-w-0 flex-1 truncate">
                  <span className="num font-semibold">No.{h.checkoutNo}</span> · {h.tagCodes.join('、')} · {(h.methods ?? []).map((m) => CHECKOUT_METHOD_LABELS[m]).join(' + ') || '免收'} ·{' '}
                  {h.status === 'voided' ? '已反结账' : h.refundedAmount > 0 ? `已退款 ${formatYuan(h.refundedAmount)}` : '已结清'}
                </span>
                <span className="shrink-0 text-[12px] text-ink-3">实付</span>
                <Money cents={checkoutMoneySplit(h).received} className="shrink-0 font-semibold" />
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    goTab('hist');
                    setHistId(h.id);
                  }}
                >
                  处理
                </Button>
              </div>
            ))
          )}
        </div>
      ) : !selectedId ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <ReceiptText className="size-10 text-ink-4" />
          <h2 className="text-[18px] font-bold">敲牌号开始</h2>
          <p className="text-[13px] text-ink-3">在页面任意位置直接敲手牌号，回车打开；同组的手牌会一起排在左边。</p>
        </div>
      ) : visit.isPending ? (
        <Skeleton className="m-4 h-64" />
      ) : visit.isError && !v ? (
        <LoadFailed title="这张手牌的账单没有取回来" onRetry={() => void visit.refetch()} />
      ) : !v ? null : tab === 'trail' && visit.isPlaceholderData ? (
        <Skeleton className="m-4 h-64" />
      ) : tab === 'trail' ? (
        <CashierTrail v={v} trail={trail} me={me} canCorrect={can('frontdesk.correct')} onUndo={undo} />
      ) : supplement && open ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <AddItemsDialog
            open
            visit={v}
            mode={supplement}
            onClose={() => setSupplement(null)}
            onDone={(x) => {
              setSupplement(null);
              refresh([x.id]);
              toast(
                supplement === 'order'
                  ? { tone: 'success', title: `下单：已挂到 ${x.tag.code}`, body: '照常出单：菜进厨房，按摩进钟房' }
                  : { tone: 'success', title: `补单：已挂到 ${x.tag.code}`, body: '只记账，不出单' },
              );
            }}
          />
        </div>
      ) : (
        <>
          {/* 备用金由 ShiftGate 自己认整串与断开的卡号。整页识别器若先收了后半串，会拦下回车并把前半串还原进框。 */}
          {paying && (
            <div className="shrink-0 border-b border-line px-5 py-3 empty:hidden" data-testid="pay-shift" data-no-swipe>
              <ShiftGate action="结账" focus />
            </div>
          )}
          {/* 收款明细（团购完整券码、无记名券码、POS 参考号、单号后几位……）要扫码、敲长串：标 data-no-swipe，认刷卡（deskCard）不收这一块的按键 */}
          {paying && (
            <div className="max-h-[55%] shrink-0 space-y-3 overflow-y-auto border-b border-line px-5 py-3 empty:hidden" data-testid="pay-extra" data-no-swipe>
              <BackfillNotice action="结账" />
              <PayConflictNotice pay={pay} scope={payFor} current={payFor.current} errorCode={op.state.phase === 'error' ? op.state.code : null} canPass={payFor.canPass} />
              <PendingPanel op={op} onResolved={finish} />
              {waitingNos.length > 0 && (
                <Notice tone="warning" title={`还有 ${waitingNos.length} 张钟单未起钟：按分钟计提时直接结账技师提成将为 ¥0.00`}>
                  {unstartedOk === waitingNos.join(',')
                    ? '已确认按未起钟结账（若客人确已服务，事后须由保健部在后台「技师管理 → 提成绩效 → 漏起钟补录时长」审批补录）。'
                    : '客人确已服务请先让技师起钟，或确认按未起钟结账（按分钟计提将按 0 分钟计 ¥0.00，事后须由保健部在后台审批补录时长）；客人没做的先退项（选中那一行按 Del）。'}
                </Notice>
              )}
              {(showRows || (pay.rows.length > 0 && !pay.ok)) && (
                <PaymentsSection
                  pay={pay}
                  adders={false}
                  total={due}
                  members={payMembers ?? []}
                  walletHint={walletHint}
                  canWallet={can('consume.create') && !backfill.state.active}
                  scanScope={payFor}
                  coupons={{
                    options: p?.storeCoupons ?? [],
                    check: async (code) => {
                      const hasBillDiscount = pay.rows.some((r) => r.method === 'discount');
                      const r = await api.post<{ found: boolean; option?: CheckoutCouponOption }>('/api/frontdesk/checkout-coupon', {
                        visitIds,
                        code,
                        // AY7：点了「不用按摩礼遇」时减过礼遇的门票才能用券
                        ...(p?.massageGift?.off ? { massageGift: false } : {}),
                        ...(hasBillDiscount ? { hasBillDiscount: true } : {}),
                      });
                      return r.found ? r.option! : null;
                    },
                  }}
                  authorize={(amount, reason) => {
                    const perkBase =
                      pay.rows.reduce((s, r) => s + (r.method === 'store_coupon' && r.coupon?.stackable ? (r.coupon.coveredBaseCents ?? 0) : 0), 0) +
                      (pay.memberDiscount?.stackable ? pay.memberDiscount.base : 0);
                    const effPool = p?.manualDiscountPool ? poolAfterPerkExclusion(p.manualDiscountPool, perkBase) : null;
                    const baseCents = effPool ? effPool.baseCents : Math.max(0, (due ?? 0) - perkBase);
                    const totalManual = (effPool ? effPool.lineUsedCents + effPool.ticketUsedCents : 0) + amount;
                    const policy = resolveDiscountPolicy(board.data?.rules);
                    return {
                      request: {
                        purpose: 'checkout_discount',
                        scope: { visitIds: sortedVisitIds(visitIds), amount, reason, ...(p?.massageGift?.off ? { massageGift: false } : {}) },
                      },
                      lines: [
                        `手牌 ${(p?.visits ?? []).map((x) => x.tagCode).join('、')} · 应收 ${total !== null ? formatYuan(total) : ''}`,
                        `${CHECKOUT_METHOD_LABELS.discount} ${formatYuan(amount)}（可优惠原价总额 ${formatYuan(baseCents)}，${effectiveDiscountRateText(baseCents, totalManual)}）`,
                        approverTiersLabel(policy, baseCents, totalManual),
                        `原因：${reason}`,
                      ],
                    };
                  }}
                />
              )}
              {/* 结清被拒的原因写在右边结账区按钮正上方（settleRefusedNote）：写在这里，1280×720 上被裁在滚动区外看不到 */}
            </div>
          )}
          <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-5 py-2.5">
            <span className="text-[12.5px] text-ink-3">手牌</span>
            <span className="num text-[24px] leading-none font-bold" data-testid="bill-tag">
              {v.tag.code}
            </span>
            <span className="flex items-center gap-1.5 text-[13.5px] font-semibold">
              <UserRound className="size-4 text-pine" />
              {v.member ? v.member.name : v.guestLabel || '散客'}
              {/* 前台体验 04：发卡台标了儿童的，收银台看得见 */}
              {isKid(v.guest.category) && <KidMark code={v.tag.code} />}
              {/* 店主 2026-12-17：记在这张牌上的 1 米以下儿童，跟着这张牌离店 */}
              <SmallKidsMark kids={v.kids} code={v.tag.code} note />
              {v.memberGrade && (
                <span
                  className={cn('rounded-sm px-1 text-[12px] font-bold', v.memberGrade.graceUntil ? 'bg-ember-soft text-ember-deep' : 'bg-yuzu-soft text-yuzu-deep')}
                  data-testid="bill-member-grade"
                >
                  {v.memberGrade.label}
                </span>
              )}
            </span>
            {v.member && (
              // 会员卡号、手机（打码）与储值余额：同旧版账单抬头，结账时可用储值支付
              <span className="num text-[12.5px] text-ink-3" data-testid="bill-member-balance">
                {v.member.memberNo} · {maskPhone(v.member.phone)} · 本金 <Money cents={v.member.principalBalance} /> · 赠金 <Money cents={v.member.bonusBalance} />
                {v.member.status === 'frozen' && <span className="ml-1 font-bold text-clay">已冻结</span>}
              </span>
            )}
            {/* 收银台改版 ⑦：设 / 改消费密码（CX63）、撤下会员（CX66） */}
            {open && stream.memberActs && <CashierMemberActs v={v} acts={stream.memberActs} />}
            {/* 会员条（I14 / I15）：可用储值（已扣到期赠金、加回押着的储值押金）、今日额度，滴卡就写明够不够这一单 */}
            {open && mateStream.mine && <MemberPayStrip d={mateStream.mine} due={stream.dueShown} onRecharge={stream.recharge} />}
            {/* 前台体验 11：不是今天入场的带月日；外出中的与左栏外出清单同一句（在店从入场算、外出也算） */}
            <span className="num text-[12.5px] text-ink-3" data-testid="bill-stay">
              {v.awayLock ? awayTimesOf({ ...v.awayLock, checkedInAt: v.checkedInAt }, now).stay : `入场 ${dayTime(v.checkedInAt, now)} · 在店 ${stayText(v.checkedInAt, now)}`}
            </span>
            {v.group && <GroupMark groupNo={v.group.groupNo} count={mates.filter((m) => !m.merged).length} />}
            {open && prepaidNote(v.deposits) && (
              <span className="rounded-sm bg-lake-soft px-1.5 text-[12px] font-bold text-lake" data-testid="bill-prepaid">
                {prepaidNote(v.deposits)}
              </span>
            )}
            {!open &&
              (v.checkout && viewCheckout ? (
                // 已结的手牌：直接去历史账单看这张结账单（同旧版账单上的「结账单」按钮）
                <Button variant="secondary" size="sm" onClick={viewCheckout} data-testid="bill-checkout">
                  {v.checkout.status === 'voided' ? '已反结账' : '已结账'} · 结账单 <span className="num">No.{v.checkout.checkoutNo}</span>
                </Button>
              ) : (
                <span className="rounded-sm bg-paper-3 px-1.5 text-[12px] font-bold text-ink-2">{v.status === 'cancelled' ? '已撤销' : '已结账'}</span>
              ))}
            {v.awayLock && (
              <span className="rounded-sm bg-clay-soft px-1.5 text-[12px] font-bold text-clay" data-testid="bill-away">
                外出中，{awayUntilText(v.awayLock.lockUntil, formatTime)}
                {v.awayLock.keepAt ? `，手牌放${v.awayLock.keepAt}` : ''} · 按 F2 解锁
              </span>
            )}
            {/* 前台体验 11：外出从哪一刻起、已外出多久、提醒什么时候来，与左栏外出清单同一套说法 */}
            {open && v.awayLock && <AwayTimesNote t={awayTimesOf({ ...v.awayLock, checkedInAt: v.checkedInAt }, now)} />}
            {/* 外出改版 AW12–AW16：外出满一张浴票没回来，人手三选一 */}
            {open && v.awayLock && awayTicketDue(v, now) && (
              <span className="rounded-sm bg-clay px-1.5 text-[12px] font-bold text-paper" data-testid="bill-away-ticket">
                {awayTicketLabel(awayTicketDue(v, now)!.hours)}：「/」锁单、F12 结单，或前厅部负责人「/」取消超时提醒
              </span>
            )}
            {/* 结账锁单（8.3.27 I04）：客人核对过预打单，锁着不能再挂账、转单、退项、打折 */}
            {open && v.billLock && <BillLockStrip lock={v.billLock} onUnlock={stream.unlock} />}
            <BillPending list={billReasons(v, now, guestRules)} now={now} />
            {canEdit && (
              <span className="ml-auto text-[12px] text-ink-3">
                <Kbd>↑</Kbd> <Kbd>↓</Kbd> 选择 · <Kbd>→</Kbd> 单项操作 · <Kbd>Del</Kbd> 退项
              </span>
            )}
          </div>
          {/* 收银台抢救（店主 2026-12-05）：抬头之外的块（团队卡、整单优惠与调整）都在滚动区里，抬头与底下的小计不再把明细挤没 */}
          <div className="min-h-[120px] flex-1 overflow-y-auto" data-testid="bill-lines">
            {/* 2026-12-04 收银需求 10：团队手牌的套餐与备注（买单、补单都看得到） */}
            <TeamCard visitId={v.id} className="mx-5 my-2" />
            {/* 结账前的提醒：钟单、出菜、客房、房间使用单（能就地退房、结束使用、确认没上钟的） */}
            {open && p && (
              <CashierDeskNotices
                p={p}
                unstartedOk={unstartedOk}
                setUnstartedOk={setUnstartedOk}
                locked={op.locked}
                onRoomDone={() => refreshTeam([v.id])}
                onDialog={setRoomDlg}
                leaving={leaving}
                paying={paying}
              />
            )}
            {/* 已结的手牌：这张结账单用了的优惠与赠送（柚子原来的那一块，没用就不画） */}
            {!open && v.checkout && (
              <div className="px-5 pb-3">
                <BillPerks visit={v} preview={undefined} loading={false} />
              </div>
            )}
            {mateStream.before}
            {mateStream.head}
            {v.remarks.length > 0 && (
              <div className="border-b border-line bg-paper-2 px-5 py-2 text-[12.5px]" data-testid="bill-remarks">
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {v.remarks
                    .filter((r) => !r.removed)
                    .map((r) => (
                      <span key={r.id} data-testid={`bill-remark-${r.id}`}>
                        <span className="font-bold text-ember-deep">{r.scope === 'group' ? '同组备注' : '备注'}</span>
                        {r.tag && <span className="ml-1 rounded-sm bg-clay-soft px-1 font-bold text-clay">{r.tag}</span>} {r.note}{' '}
                        <span className="num text-ink-3">
                          （{r.createdByName} {formatTime(r.createdAt)}）
                        </span>
                      </span>
                    ))}
                </div>
                {v.remarks.some((r) => r.removed) && (
                  // 撤下的照旧留着（同旧版备注板，折起来、划掉显示）
                  <details className="mt-1 text-[12px] text-ink-3" data-testid="bill-remarks-removed">
                    <summary className="cursor-pointer font-semibold">已撤下 {v.remarks.filter((r) => r.removed).length} 条（留痕）</summary>
                    <ul className="mt-1 space-y-0.5">
                      {v.remarks
                        .filter((r) => r.removed)
                        .map((r) => (
                          <li key={r.id}>
                            <span className="line-through">
                              {r.tag ? `${r.tag} · ` : ''}
                              {r.note}
                            </span>{' '}
                            · {r.createdByName} 写，{r.removed!.byName} {formatTime(r.removed!.at)} 撤下：{r.removed!.reason}
                          </li>
                        ))}
                    </ul>
                  </details>
                )}
              </div>
            )}
            {!ticket && open && (
              // 还没选票种（老牌、接待时没选）：也有门票这一行，选中按 → 选票种（改票种从发卡台挪到了这里）
              <button
                type="button"
                disabled={!canEdit}
                onClick={() => (ticketSel ? onTicket() : pickLine(TICKET_LINE))}
                aria-pressed={ticketSel}
                data-line-row
                data-testid="line-ticket"
                className={cn('flex w-full items-center gap-3 border-b border-line px-5 py-2.5 text-left', ticketSel && canEdit && 'bg-pine-tint')}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-semibold text-clay">门票 · 还没选票种</span>
                  <span className="block truncate text-[12px] text-ink-3">结账前要选上 · 选中按 → 选票种（或敲 /改票种）</span>
                </span>
                <span className="w-[104px] shrink-0 text-right text-[13.5px] text-ink-3">待选</span>
              </button>
            )}
            {ticket && (
              // 门票（照 demo）：能用 ↑↓ 选中；选中再点或按 → 问降一档、打折、赠送、改价、恢复原价或改票种（8.3.31 / 8.3.32）
              <button
                type="button"
                disabled={!canEdit}
                onClick={() => (ticketSel ? onTicket() : pickLine(TICKET_LINE))}
                aria-pressed={ticketSel}
                data-line-row
                data-testid="line-ticket"
                className={cn('flex w-full items-center gap-3 border-b border-line px-5 py-2.5 text-left', ticketSel && canEdit && 'bg-pine-tint')}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-semibold">
                    门票 · {pickedTicketName(ticket)}
                    {ticketPassSuffix(ticket)}
                    {open && dealTicket && <DealTag testId="bill-ticket-deal" />}
                    {ticket.discount && (
                      // 门票打折（8.3.32 I16）：赠送 / 几折 / 改价；改价失效（门票价钱变了）标红
                      <span
                        className={cn('ml-2 rounded-sm px-1 text-[12px] font-bold', ticket.discount.stale ? 'bg-ember-soft text-ember-deep' : 'bg-yuzu-soft text-yuzu-deep')}
                        data-testid="bill-ticket-discount"
                      >
                        {ticket.discount.stale ? '改价已失效' : ticketDiscountTag(ticket.discount)}
                      </span>
                    )}
                  </span>
                  <span className={cn('block text-[12px] text-ink-3', fixedAt ? 'leading-4' : 'truncate')}>
                    {ticket.tierLabel}
                    {open && (
                      // 下一次跳档的时刻与金额（同旧版）；反结账后重结的门票按第一次结账的时刻算、不再跳档
                      <span data-testid="bill-ticket-next">{fixedAt ? ` · 按第一次结账 ${formatTime(fixedAt)} 计` : ` · ${formatTime(ticket.nextJumpAt)} 后 ${formatYuan(ticket.nextAmount)}`}</span>
                    )}
                    {ticket.extension && <span className="text-lake" data-testid="bill-ticket-extension">{` · 会员浴票延迟 ${minutesText(ticket.extension.minutes)}`}</span>}
                    {!!ticket.segmentsDelta && (
                      // 门票降档（8.3.31 I16）：按在店时长该算几档、降了几档
                      <span className="font-semibold text-ember" data-testid="bill-ticket-downgrade">{` · 已降 ${-ticket.segmentsDelta} 档（按时长 ${ticket.rawSegments} 档）`}</span>
                    )}
                    {ticket.discount &&
                      (ticket.discount.stale
                        ? ` · 按 ${formatYuan(ticket.discount.listAmount)} 改的价，门票价钱变了，结账前恢复原价再改`
                        : ` · ${ticket.discount.reason}（${ticket.discount.approvedByName ?? ticket.discount.byName}）`)}
                    {!fixedAt && (ticket.pick?.auto ? ' · 按吃了哪几餐、在店多久定票种，结账那一刻为准' : ' · 按在店时长计，结账那一刻为准')}
                    {ticketSel && canEdit ? ' · → 降一档、打折、赠送、改价、改票种；整单优惠按 F3 / F4' : ''}
                  </span>
                  {pickNote(ticket) && (
                    // 1206-06 / 07 / 08：现在按哪种票算、为什么（按实际定票种的）
                    <span className="block truncate text-[12px] text-pine" title={pickNote(ticket)!} data-testid="bill-ticket-pick">
                      {pickNote(ticket)}
                    </span>
                  )}
                  {open && isKid(v.guest.category) && (
                    // 前台体验 04：儿童现在按哪种票多少钱算，核实门店条件再调票（不自动免）
                    <span className="block text-[12px] font-semibold text-yuzu-deep" data-testid="bill-kid-ticket">
                      {kidTicketNote(pickedTicketName(ticket), ticket.amount - (ticket.discount?.discount ?? 0), '按 → 改票种')}
                    </span>
                  )}
                </span>
                <span className="num w-[44px] shrink-0 text-right text-[13.5px] text-ink-2">×1</span>
                <span className="flex w-[104px] shrink-0 flex-col items-end">
                  <Money cents={ticket.amount - (ticket.discount?.discount ?? 0)} className="text-[14px] font-semibold" />
                  {!!ticket.discount?.discount && <Money cents={ticket.amount} className="text-[12px] text-ink-4 line-through" />}
                </span>
              </button>
            )}
            {ticketExtraLines(ticket).map((x) => (
              // 随票餐费（1206-07）、随票娱乐费（2026-12-10，WQ5）：定出来的票不含的那几餐、没有畅玩券又不到券价的娱乐，结账时随门票另记一行；
              // 不能单独改，跟着门票走
              <div key={x.kind} className="flex w-full items-center gap-3 border-b border-line px-5 py-2.5" data-testid={`line-${x.kind}-extra`}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-semibold">{x.name}</span>
                  <span className="block truncate text-[12px] text-ink-3">{x.kind === 'meal' ? '票里没含的餐，结账时随门票另收' : '这张票没有畅玩券，娱乐费不到券价，结账时随门票照实收'}</span>
                </span>
                <span className="num w-[44px] shrink-0 text-right text-[13.5px] text-ink-2">×1</span>
                <span className="flex w-[104px] shrink-0 flex-col items-end">
                  <Money cents={x.amount} className="text-[14px] font-semibold" />
                </span>
              </div>
            ))}
            {v.lines.map((l) => {
              const voided = l.status === 'voided';
              const cur = canEdit && !voided && l.id === curLine?.id;
              const net = l.discount ? l.discount.finalAmount : l.amount;
              // 免过的房费按摩又不够了（结账会被拒）：同门票「改价已失效」的写法，标红并写差多少
              const stale = open && !voided ? p?.overnightStale?.find((x) => x.lineId === l.id) : undefined;
              return (
                <div key={l.id}>
                  <button
                    type="button"
                    disabled={voided || !canEdit}
                    onClick={() => (cur ? setLineOp({ id: l.id, start: null }) : pickLine(l.id))}
                    aria-pressed={cur}
                    data-line-row
                    data-testid={`line-${l.id}`}
                    className={cn('flex w-full items-center gap-3 border-b border-line px-5 py-2.5 text-left', cur && 'bg-pine-tint', voided && 'text-ink-4')}
                  >
                    <span className="min-w-0 flex-1">
                      <span className={cn('block truncate text-[14px] font-semibold', voided && 'line-through')}>
                        {l.name}
                        {!voided && l.discount && (
                          <span
                            className={cn('ml-2 rounded-sm px-1 text-[12px] font-bold', stale ? 'bg-ember-soft text-ember-deep' : 'bg-yuzu-soft text-yuzu-deep')}
                            data-testid={stale && `line-${l.id}-waive-stale`}
                          >
                            {stale ? '免房费已失效' : net === 0 ? '赠送' : l.discount.rate !== null ? rateLabel(l.discount.rate) : '改价'}
                          </span>
                        )}
                        {!voided && open && dealOf(l.id) > 0 && <DealTag partial={dealOf(l.id) < l.amount} testId={`line-${l.id}-deal`} />}
                      </span>
                      <span className="block truncate text-[12px] text-ink-3 max-sm:whitespace-normal">
                        {/* 商品库的 SKU 编码（店主 2026-12-11）：对得上的写在最前面 */}
                        {l.skuCode && (
                          <span className="num" data-testid={`line-${l.id}-sku`}>
                            {l.skuCode} ·{' '}
                          </span>
                        )}
                        {stale && <span className="font-semibold text-ember-deep">{`按摩只剩 ${formatYuan(stale.massage)}，不到过夜标准 ${formatYuan(stale.standard)}，结账前按 → 恢复原价 · `}</span>}
                        {BILL_SOURCE_LABELS[l.source]} · {formatYuan(l.unitPrice)} · {l.postedByName} {formatTime(l.postedAt)}
                        {voided
                          ? ` · 已退：${l.voidReason ?? '没写原因'}（${l.voidedByName ?? ''}）`
                          : l.discount
                            ? ` · ${l.discount.reason || '没写原因'}（${l.discount.approvedByName ?? l.discount.byName}）`
                            : ''}
                        {/* 同旧版明细行：哪位技师（点钟 / 轮钟）、菜出到哪一步、按纸质单补录的 */}
                        {l.technician && <span data-testid={`line-${l.id}-technician`}>{` · ${technicianText(l.technician)}`}</span>}
                        {l.kitchen && <span data-testid={`line-${l.id}-kitchen`}>{` · ${KITCHEN_STATUS_LABELS[l.kitchen.status]}${l.kitchen.note ? `（${l.kitchen.note}）` : ''}`}</span>}
                        {l.backfill && ` · ${backfillText(l.backfill)}`}
                      </span>
                    </span>
                    <span className="num w-[44px] shrink-0 text-right text-[13.5px]">×{l.quantity}</span>
                    <span className="flex w-[104px] shrink-0 flex-col items-end">
                      <Money cents={voided ? l.amount : net} className={cn('text-[14px] font-semibold', voided && 'line-through')} />
                      {!voided && l.discount && <Money cents={l.amount} className="text-[12px] text-ink-4 line-through" />}
                    </span>
                  </button>
                  {lineOp?.id === l.id && !voided && canEdit && (
                    <LineOpStrip
                      key={`${l.id}-${lineOp.start ?? ''}`}
                      visit={v}
                      line={l}
                      rules={board.data?.rules}
                      start={lineOp.start}
                      {...lineKeys}
                      onClose={() => setLineOp(null)}
                      onDone={(x, message) => {
                        setLineOp(null);
                        refresh(mates.length ? mates.map((m) => m.visitId) : [x.id]);
                        void preview.refetch();
                        toast({ tone: 'success', title: message });
                      }}
                    />
                  )}
                </div>
              );
            })}
            {open && dv?.deal && (
              // 团队套餐 1 份（主手牌另有保底差额）：结账时才挂上，这里先照结账核对列出来，套餐内的那几行折成 0
              <div className="border-b border-line bg-lake/5 px-5 py-2.5" data-testid="bill-deal">
                <div className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-semibold">团队套餐（1 份，成交价含服务费）</span>
                    <span className="block truncate text-[12px] text-ink-3">套餐内抵掉 {formatYuan(dv.deal.coveredTotal)} · 结账时挂上，由主手牌最后一起结</span>
                  </span>
                  <span className="flex w-[104px] shrink-0 flex-col items-end">
                    <Money cents={dv.deal.price} className="text-[14px] font-semibold" />
                  </span>
                </div>
                {dv.deal.shortfall > 0 && (
                  <div className="mt-1.5 flex items-center gap-3" data-testid="bill-deal-shortfall">
                    <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">团队套餐保底差额</span>
                    <span className="flex w-[104px] shrink-0 flex-col items-end">
                      <Money cents={dv.deal.shortfall} className="text-[14px] font-semibold" />
                    </span>
                  </div>
                )}
              </div>
            )}
            {v.lines.length === 0 && (
              <p className="px-5 py-8 text-center text-[13px] text-ink-3">这张手牌还没有挂消费，只有门票。要后厨现做、进钟房的敲 /xd（下单，出单）；已经吃完、做完的敲 /bd（补单，不出单）。</p>
            )}
            {mateStream.after}
            {(activeReduce ||
              waiveShown ||
              perks.typedNote ||
              Object.keys(payByMap).length > 0 ||
              activeCoupons.length > 0 ||
              heldDeposits.length > 0 ||
              refundedDeposits.length > 0 ||
              perkCoupon ||
              autoDiscount ||
              (p?.blockedMemberDiscounts?.length ?? 0) > 0 ||
              countCard) && (
              <div className="border-t border-line bg-paper-2 px-5 py-2.5" data-testid="bill-adjust">
                {/* 收银改版第一批：押金、预付是开着的这张的，几张一起时写清是哪张（原来写「整单」，看着像整单的或下一张的） */}
                <div className="text-[12px] font-semibold text-ink-3">
                  优惠、押金与预付{mates.length > 1 && heldDeposits.length + refundedDeposits.length > 0 ? ` · 押金、预付是手牌 ${v.tag.code} 的` : ''}
                </div>
                {activeReduce && (
                  <div className="mt-1 flex items-center gap-3 text-[13.5px]">
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-semibold">整单减免</span> · {activeReduce.reason} <span className="text-[12px] text-ink-3">{activeReduce.approverName}已授权，收款时自动带上</span>
                    </span>
                    <Money cents={-activeReduce.amount} signed className="font-semibold" />
                    <Button variant="secondary" size="sm" onClick={() => setReduce(null)} disabled={paying}>
                      撤销
                    </Button>
                  </div>
                )}
                {/* SY5：F4 整单免掉只记在页面上，收款时带成一笔优惠 / 免单、在结账区按回车请有授权权限的负责人授权 */}
                {waiveShown && (
                  <div className="mt-1 flex items-center gap-3 text-[13.5px]" data-testid="bill-waive">
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-semibold">整单免掉</span> · {waiveShown.reason} <span className="text-[12px] text-ink-3">收款时带上，请有授权权限的负责人当场授权</span>
                    </span>
                    <Money cents={-waiveShown.amount} signed className="font-semibold" />
                    <Button variant="secondary" size="sm" onClick={() => perks.setWaive(null)} disabled={paying}>
                      撤销
                    </Button>
                  </div>
                )}
                {autoDiscount && (
                  <div className="mt-1 flex items-center gap-3 text-[13.5px]">
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-semibold">会员折扣</span> · {autoDiscount.name} <span className="text-[12px] text-ink-3">{autoDiscount.stackable ? '可同享 · ' : ''}收款时自动带上</span>
                    </span>
                    <Money cents={-autoDiscount.amount} signed className="font-semibold" />
                  </div>
                )}
                {!autoDiscount &&
                  (p?.blockedMemberDiscounts ?? []).slice(0, 2).map((b) => (
                    <div key={`${b.memberId}-${b.benefitId}`} className="mt-1 flex items-center gap-3 text-[13px] text-ink-3" data-testid="bill-md-blocked">
                      <span className="min-w-0 flex-1 truncate">
                        <span className="font-semibold text-ink-2">会员折扣</span> · {b.name}（{b.memberName}）· <span className="text-clay">{b.reason}</span>
                      </span>
                    </div>
                  ))}
                {countCard && (
                  <div className="mt-1 flex items-center gap-3 text-[13.5px]">
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-semibold">次卡</span> · {countCard.names}{' '}
                      <span className={cn('text-[12px]', countCard.problem ? 'font-semibold text-clay' : 'text-ink-3')}>{countCard.problem ?? '用了次卡就不打会员折扣'}</span>
                    </span>
                    <Money cents={-countCard.amount} signed className="font-semibold" />
                    <Button variant="secondary" size="sm" disabled={paying} onClick={() => setCardUses({ key: teamKey, uses: {} })}>
                      撤销
                    </Button>
                  </div>
                )}
                {perkCoupon && (
                  <div className="mt-1 flex items-center gap-3 text-[13.5px]">
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-semibold">券</span> · {perkCoupon.templateName}{' '}
                      <span className="text-[12px] text-ink-3">
                        {perkCoupon.stackable ? '可同享 · ' : ''}
                        {perkCoupon.gift ? `签赠 · ${giftOriginText(perkCoupon.gift)} · ` : ''}用了券就不打会员折扣
                      </span>
                    </span>
                    <Money cents={-perkCoupon.amount} signed className="font-semibold" />
                    <Button variant="secondary" size="sm" disabled={paying} onClick={() => perks.setPerk(null)}>
                      撤销
                    </Button>
                  </div>
                )}
                {/* 权益里扫的券码现在用不上（账单变了、过期……）：写原因，撤销了再扫 */}
                {!perkCoupon && perks.typedNote && (
                  <div className="mt-1 flex items-center gap-3 text-[13.5px]" data-testid="bill-coupon-note">
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-semibold">券</span> · 尾号 {perks.typedCode?.slice(-4)} <span className="text-[12px] font-semibold text-clay">{perks.typedNote}</span>
                    </span>
                    <Button variant="secondary" size="sm" disabled={paying} onClick={() => perks.setPerk(null)}>
                      撤销
                    </Button>
                  </div>
                )}
                {activeCoupons.map((c) => (
                  <div key={c.holdId} className="mt-1 flex items-center gap-3 text-[13.5px]" data-testid={`group-buy-${c.holdId}`}>
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-semibold">团购券</span> · {COUPON_PLATFORM_LABELS[c.platform]} 尾号 {c.code.slice(-4)}
                      {c.dealName ? ` · ${c.dealName}` : ''} · {c.coverText}
                      {activeCoupons.some((y) => y.visitId !== c.visitId) ? ` · 手牌 ${c.tagCode}` : ''}{' '}
                      <span className={c.problem ? 'text-[12px] text-clay' : 'text-[12px] text-ink-3'}>{couponNote(c)}</span>
                    </span>
                    <Money cents={-c.amount} signed className="font-semibold" />
                    {!c.fixed && (
                      <Button variant="secondary" size="sm" disabled={paying} onClick={() => removeCoupon(c)}>
                        撤掉
                      </Button>
                    )}
                  </div>
                ))}
                {heldDeposits.map((d) => (
                  <div key={d.id} className="mt-1 flex items-center gap-3 text-[13.5px]" data-testid={`deposit-held-${d.id}`}>
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-semibold">{TAG_DEPOSIT_KIND_LABELS[d.kind ?? 'deposit']}</span> · <span className="num">{d.depositNo}</span> · {TAG_DEPOSIT_METHOD_LABELS[d.method]}
                      {d.ref && <span className="num"> · {d.ref}</span>}
                      {d.payerNote && ` · ${d.payerNote}`} <span className="text-[12px] text-ink-3">{heldNote(d)}</span>
                    </span>
                    <Money cents={d.amount} className="font-semibold" />
                    {/* 预付当前消费（8.3.28 I05）：补打确认单给客人签字 */}
                    {d.kind === 'current_bill_prepay' && (
                      <Button variant="secondary" size="sm" onClick={() => openPrepayReceipt(v.id, d.id)} data-testid={`prepay-receipt-${d.id}`}>
                        确认单
                      </Button>
                    )}
                    {/* 团员先走时收的预付（或主手牌先走了）不能单独退（服务端 TEAM_LEFT）：不给按钮，写清什么时候抵（原来点了要授权，授权完才被拒） */}
                    {teamLeftPrepay(d, mates, v.id) ? (
                      <span className="shrink-0 text-[12px] font-semibold text-ink-3" data-testid={`deposit-team-left-${d.id}`}>
                        团队一起结账时抵
                      </span>
                    ) : (
                      <Button variant="secondary" size="sm" disabled={paying || refundOp.busy || op.locked} onClick={() => void refundDeposit(v, d)}>
                        {d.kind && d.kind !== 'deposit' ? '退预付' : '退押金'}
                      </Button>
                    )}
                  </div>
                ))}
                {/* 退过的押金也列着（同旧版押金框的列表）：金额划掉，写怎么退的、谁退的、几点 */}
                {refundedDeposits.map((d) => (
                  <div key={d.id} className="mt-1 flex items-center gap-3 text-[13.5px] text-ink-3" data-testid={`deposit-refunded-${d.id}`}>
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-semibold">{TAG_DEPOSIT_KIND_LABELS[d.kind ?? 'deposit']}</span> · <span className="num">{d.depositNo}</span> · {TAG_DEPOSIT_METHOD_LABELS[d.method]}
                      {d.ref && <span className="num"> · {d.ref}</span>} · 已退 · {TAG_DEPOSIT_REFUND_LABELS[d.refundKind ?? 'manual']} · {d.refundedByName ?? ''}{' '}
                      {d.refundedAt ? formatTime(d.refundedAt) : ''}
                    </span>
                    <Money cents={d.amount} className="line-through" />
                  </div>
                ))}
                {Object.entries(payByMap).map(([k, by]) => (
                  <div key={k} className="mt-1 flex items-center gap-3 text-[13.5px]">
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-semibold">代付</span> · 手牌 {codeOf(Number(k))} 由 {codeOf(by)} 买单 <span className="text-[12px] text-ink-3">跟着 {codeOf(by)} 一起结</span>
                    </span>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={paying}
                      onClick={() => {
                        const map = { ...payByMap };
                        delete map[Number(k)];
                        setPayBy({ key: teamKey, map });
                      }}
                    >
                      撤销
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
          {/* 团员的账单最下面大字写本人应付（店主 2026-12-11）：转给主手牌的另列；主手牌、不是团队的不画 */}
          {/* 离场以后金额不变、牌号变了（带「离」）、账锁上了：都算进去，离场后马上重取 */}
          {open && <TeamSelfDue visitId={v.id} stamp={`${v.bill.amountCents}:${v.bill.lineCount}:${v.ticket?.amount ?? 0}:${v.tag.code}:${v.billLock?.lockedAt ?? ''}`} />}
          {/* 几张手牌一起结时每张的小计在区块头上，这一行不再重复（收银台抢救，店主 2026-12-05） */}
          {mates.length <= 1 && (
            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-line px-5 py-2.5 text-[12.5px] text-ink-3">
              <span>
                本手牌 <span className="num">{activeLines.length}</span> 项{ticket ? ' + 门票' : ''}
              </span>
              <span>
                小计 <Money cents={billSubtotalOf(v)} className="text-[15px] font-bold text-ink" />
              </span>
            </div>
          )}
        </>
      )}
    </section>
  );
}
