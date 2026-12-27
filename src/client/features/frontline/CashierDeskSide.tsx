/**
 * 收银台（CashierDeskPage）两边的两栏：左「团队手牌 · 本次结账」（没打开手牌时是在店手牌 / 对上的手牌 / 风险手牌 / 外出），右「小票」。
 * 只管画：状态、处理函数、按键都在 CashierDeskPage 里，这里全靠 props。
 */
import type { ReactNode } from 'react';
import { tagReasons, type PendingGuest } from '@shared/guest-pending';
import type { TagDeposit } from '@shared/tag-deposit';
import { COUPON_PLATFORM_LABELS, type CheckoutDetail, type CheckoutPreview, type MemberDiscountOption } from '@shared/checkout';
import type { CheckoutCouponOption } from '@shared/coupons';
import type { BoardTag, VisitDetail } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import { useDeskAction } from '../../lib/deskPresence';
import type { useSession } from '../../lib/session';
import { cn, displayTimeZone } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import type { useToast } from '../../components/Toast';
import { Kbd, Skeleton } from '../../components/ui';
import { rowLabel, type CountCardPick, type Mate, type StagedCoupon, type StagedReduce } from './cashierDeskModel';
import { DeskPresenceMark } from '../frontdesk/DeskPresence';
import { GroupMark } from '../frontdesk/parts';
import type { usePayRows } from '../frontdesk/payments';
import { useGuestRules, type useBoard, type useCheckoutPreview } from '../frontdesk/queries';
import { ticketDiscountTag } from '@shared/ticket-discount';
import { ticketExtraLines, ticketPassSuffix } from '@shared/ticket-pick';
import { serviceFeeText } from '@shared/table-charges';
import { droppedText, heldOffsetOf, stagedCharges } from './cashierDeskPay';
import { depositWord, prepaidNote } from './cashierDeskPrepay';
import { cardDueOf } from './cashierDeskGoLabel';
import { dueWithStays, type StayLine } from './cashierDeskStay';
import { MATE_CHOICE_LABELS } from './cashierDeskTeam';
import { AmountPending } from './CashierDeskMates';
import type { CashierDeskAway } from './cashierDeskAway';
import { AwaySideList, AwaySideToggle } from './CashierDeskAwayList';
import { leaveTicketText, selfNetOf, type TeamLeavePlan } from '@shared/group-reception';
import { leaveCollectOf, leaveRoundOffText } from './cashierDeskTeamLeave';
import { isKid, KidMark } from './cashierDeskKid';
import { RoomFeeWaive } from './CashierRoomFeeWaive';

/** 一张在店手牌的风险：「挂账多」的门槛跟后台「客人规则」走（收银台抢救 2026-12-05，原来写死 ¥2,000）；取不到时按默认规则 */
/** 团队套餐抵掉的门票（含并进门票的畅玩券，店主 2026-12-11 TD7、TD12）：没有为 0 */
const dealTicketOf = (x: CheckoutPreview['visits'][number]) => (x.deal?.covered ?? []).filter((c) => c.ref === 'ticket' || c.ref.startsWith('pass:')).reduce((sum, c) => sum + c.amount, 0);

/** 左：团队手牌 · 本次结账（同组在店的手牌，勾上的这次结）；没打开手牌时列在店的、对上的或要处理的客人 */
export function CashierDeskTeam({
  v,
  open,
  q,
  riskOnly,
  pending,
  away,
  payIds,
  stayIds,
  paying,
  mates,
  toggleMate,
  select,
  opening,
  payByMap,
  codeOf,
  nowAmount,
  deposits,
  board,
  matches,
  inStore,
  openTag,
  primary,
  cursor,
  now,
  onDrop,
  dropArmed = false,
  checkAll,
  remaining,
  nextGuest,
}: {
  v: VisitDetail | null;
  open: boolean;
  q: string;
  /** 「客人待处理」（店主 2026-12-27，原来的「风险」）开着没有；pending 和发卡台同一份、同一个数 */
  riskOnly: boolean;
  pending: PendingGuest<BoardTag>[];
  /** 左栏外出（外出改版 AW8）：「客人待处理」旁的「外出 N」，开着时列外出的客人，要处理的排前面 */
  away: CashierDeskAway;
  payIds: number[];
  /** CX10：标成「留下 · 先付到现在」的几张 */
  stayIds: number[];
  /** 正在收款：别处看得到「正在给这几张结账」（防并发 BK12） */
  paying: boolean;
  mates: Mate[];
  toggleMate: (id: number) => void;
  toast: ReturnType<typeof useToast>;
  /** 在组里换焦点（不算滴，CX10） */
  select: (id: number) => void;
  /** 敲了牌号、手牌还在取：左栏先放骨架，不闪成在店手牌（店主 2026-12-12「闪屏」） */
  opening: boolean;
  payByMap: Record<number, number>;
  codeOf: (id: number) => string;
  nowAmount: (id: number) => number | null;
  /** 这次结账的手牌押着的押金、预付（左栏写「已预付 ¥x · 时:分」，CX08） */
  deposits: readonly TagDeposit[] | undefined;
  /** 放下这一组（这次不买单），和按两次 Esc 一样 */
  onDrop: () => void;
  /** 按了一次 Esc：按钮上就地写「再按一次 Esc 放下这一组」（SY1，原来是屏幕顶上的提示） */
  dropArmed?: boolean;
  /** 全选 / 全不选（I06） */
  checkAll: (on: boolean) => void;
  /** 结清以后同组还没结的手牌（I06）：有就留在同组，点一张接着结 */
  remaining: Mate[];
  nextGuest: (to?: number) => void;
  board: ReturnType<typeof useBoard>;
  matches: BoardTag[];
  inStore: BoardTag[];
  openTag: (t: BoardTag) => void;
  primary: BoardTag | undefined;
  cursor: number;
  now: number;
}) {
  const rules = useGuestRules();
  /** 已经离店、上报或未结离店还没处理完的：接在后面，点开看那张结过的账 */
  const left = pending.filter((g) => g.leftAt);
  // 打开着账单就写「已打开」（防并发 BK28），开始收款改成「正在结账」
  useDeskAction(paying ? 'settle' : v && open ? 'view' : null, { visitIds: paying ? [...payIds, ...stayIds] : v ? [v.id] : [] });
  const inTeam = (!!v && open) || opening;
  return (
    <section className="flex min-h-0 w-full shrink-0 flex-col rounded-[14px] border border-line bg-card lg:w-[clamp(190px,22cqw,280px)]" data-testid="team-tags">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 border-b border-line px-4 py-3">
        <h2 className="text-[14px] font-bold whitespace-nowrap">{inTeam ? '本次结账' : remaining.length ? '同组还没结' : q ? '对上的手牌' : away.sideOpen ? '外出' : '在店手牌'}</h2>
        {remaining.length > 0 && !inTeam && (
          <span className="num text-[12px] text-ink-3" data-testid="team-remaining-count">
            {remaining.length} 张
          </span>
        )}
        {!inTeam && !q && !remaining.length && (
          // 「客人待处理」与「外出」（AW8）只开一个；外出有要处理的（到点、满一张浴票）按钮标红
          <span className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => away.showRisk(!riskOnly)}
              aria-pressed={riskOnly}
              className={cn(
                'h-7 rounded-full border px-2.5 text-[12px] font-semibold',
                riskOnly ? 'border-clay bg-clay-soft text-clay' : pending.length ? 'border-clay/50 text-clay' : 'border-line text-ink-3',
              )}
              data-testid="risk-toggle"
            >
              客人待处理 <span className="num">{pending.length}</span>
            </button>
            <AwaySideToggle away={away} />
          </span>
        )}
        {v && open && (
          // 左栏窄（1024、1280 宽）放不下一行时计数折到下一行，不被栏边切掉（店主 2026-12-12 改名「买单不离场」以后更长）
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
            {mates.length > 1 && (
              // 全组离场 / 全部不管（I06 的全选 / 全不选，CX59 G4 改叫法；Ctrl+A 在两者之间切）
              <>
                <button
                  type="button"
                  onClick={() => checkAll(true)}
                  disabled={payIds.length === mates.length}
                  className="h-7 rounded-full border border-line px-2 text-[12px] font-semibold whitespace-nowrap text-ink-2 disabled:opacity-40"
                  data-testid="team-all"
                >
                  全组离场
                </button>
                <button
                  type="button"
                  onClick={() => checkAll(false)}
                  disabled={payIds.length === 0}
                  className="h-7 rounded-full border border-line px-2 text-[12px] font-semibold whitespace-nowrap text-ink-2 disabled:opacity-40"
                  data-testid="team-none"
                >
                  全部不管
                </button>
              </>
            )}
            <span className="num text-[12px] whitespace-nowrap text-ink-3" data-testid="team-count" data-checked={payIds.length} data-stay={stayIds.length} data-total={mates.length}>
              离场 {payIds.length}
              {stayIds.length > 0 ? ` · ${MATE_CHOICE_LABELS.stay} ${stayIds.length}` : ''} / {mates.length}
            </span>
          </span>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {v && open ? (
          <ul className="space-y-1.5">
            {mates.map((m) => {
              const on = payIds.includes(m.visitId);
              const stay = stayIds.includes(m.visitId);
              const current = m.visitId === v.id;
              const amount = nowAmount(m.visitId); // 核对还在取时 null：先放占位（#482）
              return (
                <li key={m.visitId} className={cn('flex items-stretch rounded-[10px] border', current ? 'border-pine bg-pine-tint' : 'border-line bg-paper-2', !on && !stay && 'opacity-60')}>
                  <label
                    className="tap relative flex w-11 shrink-0 cursor-pointer items-center justify-center"
                    title={on ? '结账离场；点一下（空格）改成这次不管' : `点一下（空格）改成结账离场；⇧空格：${MATE_CHOICE_LABELS.stay}`}
                  >
                    <input type="checkbox" className="size-[18px]" checked={on} onChange={() => toggleMate(m.visitId)} aria-label={`${m.tagCode} 这次结账`} data-testid={`team-check-${m.tagCode}`} />
                  </label>
                  <button
                    type="button"
                    onClick={() => select(m.visitId)}
                    aria-pressed={current}
                    className="flex min-w-0 flex-1 items-center gap-2 py-2 pr-3 text-left"
                    data-testid={`team-tag-${m.tagCode}`}
                  >
                    <span className="min-w-0 flex-1">
                      {/* 团员先走以后牌号带「离」（原牌收回、可以再发，1205-11）：大字写原牌号，下面一行写牌收回了（收银改版第一批） */}
                      <span className="num block text-[18px] leading-tight font-bold whitespace-nowrap">{m.teamLeft && !m.merged ? m.tagCode.replace(/离[0-9]*$/, '') : m.tagCode}</span>
                      {m.teamLeft && !m.merged ? (
                        <span className="block truncate text-[12px] font-semibold text-pine" data-testid={`mate-released-${m.tagCode}`} title="已离场：牌已收回，可以发给下一位客人">
                          牌已收回，可再发
                        </span>
                      ) : (
                        <span className="block truncate text-[12px] text-ink-3">
                          {m.merged && <span className="mr-1 rounded-sm bg-ember px-1 font-bold text-on-bright">加入本单</span>}
                          <DeskPresenceMark visitIds={[m.visitId]} className="mr-1" />
                          {m.master && <span className="mr-1 rounded-sm bg-pine-tint px-1 font-bold text-pine">主手牌</span>}
                          {/* 前台体验 04：发卡台标了儿童的（手牌板上的客人类型） */}
                          {isKid(inStore.find((t) => t.visit?.id === m.visitId)?.visit?.guestCategory) && <KidMark code={`team-${m.tagCode}`} className="mr-1" />}
                          {inStore.find((t) => t.visit?.id === m.visitId)?.visit?.awaySince && <span className="mr-1 rounded-sm bg-clay-soft px-1 font-bold text-clay">外出</span>}
                          {payByMap[m.visitId] && <span className="mr-1 rounded-sm bg-yuzu-soft px-1 font-bold text-yuzu-deep">由 {codeOf(payByMap[m.visitId]!)} 代付</span>}
                          {prepaidNote(deposits, m.visitId) && (
                            <span className="mr-1 rounded-sm bg-lake-soft px-1 font-bold text-lake" data-testid={`mate-prepaid-${m.tagCode}`}>
                              {prepaidNote(deposits, m.visitId)}
                            </span>
                          )}
                          {m.label} · {m.lineCount > 0 ? `${m.lineCount} 项` : '只有门票'}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 text-right">
                      <span data-testid={`team-amount-${m.tagCode}`}>
                        {amount === null ? <AmountPending /> : <Money cents={amount} className={cn('text-[14px] font-semibold', !on && !stay && 'line-through')} />}
                      </span>
                      {/* CX10：每张写它的那一种（结账离场的勾着，不另写） */}
                      {/* CX79：已办团员离场的不能手勾，跟主手牌（或团里最后在店的几位）一起结 */}
                      {m.teamLeft && !m.merged ? (
                        <span className="block text-[12px] font-semibold text-ink-3" data-testid={`mate-left-${m.tagCode}`}>
                          {on ? '这次一起结' : payByMap[m.visitId] ? `等 ${codeOf(payByMap[m.visitId]!)} 一起结` : '等团队一起结'}
                        </span>
                      ) : stay ? (
                        <span className="block text-[12px] font-semibold text-lake" data-testid={`mate-stay-${m.tagCode}`}>
                          {MATE_CHOICE_LABELS.stay}
                        </span>
                      ) : (
                        !on && <span className="block text-[12px] font-semibold text-ink-3">这次不管</span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
            {q && (
              <li className="rounded-[10px] border border-dashed border-line-strong px-3 py-2 text-[12.5px] text-ink-2" data-testid="team-scan-hint">
                {primary?.visit
                  ? mates.some((m) => m.visitId === primary.visit!.id)
                    ? `回车切到手牌 ${primary.code}（已在这次结账里）`
                    : `回车把手牌 ${primary.code} 加进这次结账`
                  : `在店的手牌里没有「${q}」`}
              </li>
            )}
          </ul>
        ) : opening ? (
          <Skeleton className="h-40" />
        ) : remaining.length > 0 ? (
          // 结清以后（I06）：留在同组，只列还没结的；回车或点一张接着结（默认全勾）
          <ul className="space-y-1.5" data-testid="team-remaining">
            {remaining.map((m, i) => (
              <li key={m.visitId}>
                <button
                  type="button"
                  onClick={() => nextGuest(m.visitId)}
                  className={cn('flex w-full items-center gap-2 rounded-[10px] border px-3 py-2 text-left', i === 0 ? 'border-pine bg-pine-tint' : 'border-line bg-paper-2')}
                  data-testid={`team-remaining-${m.tagCode}`}
                >
                  <span className="num w-[58px] shrink-0 text-[16px] font-bold">{m.tagCode}</span>
                  <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-2">{m.label}</span>
                  <Money cents={m.amountCents} className="shrink-0 text-[13px] font-semibold" />
                </button>
              </li>
            ))}
          </ul>
        ) : !q && away.sideOpen ? (
          <AwaySideList away={away} now={now} />
        ) : board.isPending ? (
          <Skeleton className="h-40" />
        ) : board.isError && !board.data ? (
          <LoadFailed title="在店手牌没有取回来" onRetry={() => void board.refetch()} />
        ) : (
          <ul className="space-y-1">
            {(q ? matches : riskOnly ? pending.flatMap((g) => g.tag ?? []) : inStore).slice(0, 60).map((t, i) => {
              const visit = t.visit!;
              const marks = [...new Set(tagReasons(t, now, rules).map((r) => r.short))];
              return (
                <li key={t.code}>
                  <button
                    type="button"
                    onClick={() => openTag(t)}
                    className={cn(
                      'grid w-full grid-cols-[58px_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 rounded-[10px] border px-3 py-2 text-left',
                      q && t.code === primary?.code ? 'border-pine bg-pine-tint' : 'border-line bg-paper-2 hover:border-line-strong',
                    )}
                    data-testid={`queue-${t.code}`}
                    data-cursor={q && i === cursor}
                  >
                    <span className="num text-[16px] font-bold">{t.code}</span>
                    <span className="flex min-w-0 items-center gap-1 overflow-hidden text-[12.5px] text-ink-2">
                      {visit.memberName && (
                        <span className="shrink-0 rounded-sm bg-yuzu-soft px-1 text-[12px] font-bold text-yuzu-deep" data-testid={`queue-member-${t.code}`}>
                          {visit.memberGradeLabel ?? '会员'}
                        </span>
                      )}
                      <DeskPresenceMark visitIds={[visit.id]}>
                        <span className={cn('truncate', !visit.memberName && 'text-ink-3')}>{visit.memberName ?? (visit.guestLabel || '散客')}</span>
                      </DeskPresenceMark>
                    </span>
                    <Money cents={visit.amountCents} className="justify-self-end text-[13px] font-semibold whitespace-nowrap" />
                    {/* 窄屏也给同行和待处理的标记整行，金额不参与这一行的排版。 */}
                    {(marks.length > 0 || visit.groupNo) && (
                      <span className="col-span-full flex flex-wrap gap-1">
                        {visit.groupNo && <GroupMark groupNo={visit.groupNo} count={visit.groupOpenCount} />}
                        {marks.map((x) => (
                          <span key={x} className="rounded-sm bg-clay-soft px-1 text-[12px] font-bold whitespace-nowrap text-clay" data-testid={`queue-pending-${t.code}`}>
                            {x}
                          </span>
                        ))}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
            {!q &&
              riskOnly &&
              left.map((g) => (
                <li key={`left-${g.visitId}`}>
                  <button
                    type="button"
                    onClick={() => select(g.visitId)}
                    className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-[10px] border border-line bg-paper-2 px-3 py-2 text-left hover:border-line-strong"
                    data-testid={`queue-left-${g.tagCode}`}
                  >
                    <span className="num text-[16px] font-bold">{g.tagCode}</span>
                    <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-2">{g.guest} · 已离店</span>
                    {[...new Set(g.reasons.map((r) => r.short))].map((x) => (
                      <span key={x} className="rounded-sm bg-clay-soft px-1 text-[12px] font-bold whitespace-nowrap text-clay">
                        {x}
                      </span>
                    ))}
                  </button>
                </li>
              ))}
            {!q && riskOnly && pending.length === 0 && <li className="px-2 py-6 text-center text-[12.5px] text-ink-3">没有要处理的客人</li>}
            {q && matches.length === 0 && <li className="px-2 py-6 text-center text-[12.5px] text-ink-3">在店的手牌里没有「{q}」</li>}
          </ul>
        )}
      </div>
      {v && open && (
        <div className="relative z-[1] flex flex-wrap items-center gap-x-2 gap-y-1 rounded-b-[14px] border-t border-line bg-card px-4 py-2 text-[12px] text-ink-3">
          {mates.length > 1 && (
            <span>
              <Kbd>Tab</Kbd> 换手牌 · <Kbd>空格</Kbd> 这张结 / 不结
            </span>
          )}
          {/* 结账中唯一的退出方式（需求方 2026-12-01）：这个按钮，或按两次 Esc */}
          <button
            type="button"
            onClick={onDrop}
            title="这次不买单：滴过的手牌都清掉，账照旧挂在手牌上"
            className={cn(
              'tap relative ml-auto flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-2.5 font-semibold whitespace-nowrap',
              dropArmed ? 'border-clay bg-clay-soft text-clay' : 'border-line text-ink-2 hover:border-line-strong',
            )}
            data-testid="team-drop"
            data-armed={dropArmed || undefined}
          >
            {dropArmed ? (
              <span role="status">
                再按一次 <Kbd>Esc</Kbd> 放下这一组
              </span>
            ) : (
              <>
                放下这组 <Kbd>Esc</Kbd> ×2
              </>
            )}
          </button>
        </div>
      )}
    </section>
  );
}

/** 右：小票（勾选的手牌此刻计价） */
export function CashierDeskReceipt({
  session,
  result,
  v,
  open,
  payIds,
  preview,
  p,
  payByMap,
  codeOf,
  lineDiscount,
  paying,
  activeReduce,
  autoDiscount,
  countCard,
  perkCoupon,
  activeCoupons,
  pay,
  change,
  dueShown,
  stays,
  leave = null,
  giftOff,
  onGiftOff,
}: {
  session: ReturnType<typeof useSession>;
  result: CheckoutDetail | null;
  v: VisitDetail | null;
  open: boolean;
  payIds: number[];
  preview: ReturnType<typeof useCheckoutPreview>;
  p: CheckoutPreview | undefined;
  payByMap: Record<number, number>;
  codeOf: (id: number) => string;
  lineDiscount: number;
  paying: boolean;
  /** 整单减免；整单免掉（SY5，收款时授权）也写在这一行，title 是「整单免掉」 */
  activeReduce: (Pick<StagedReduce, 'amount' | 'reason'> & { title?: string }) | null;
  autoDiscount: MemberDiscountOption | null;
  countCard: CountCardPick;
  perkCoupon: CheckoutCouponOption | null;
  activeCoupons: StagedCoupon[];
  pay: ReturnType<typeof usePayRows>;
  change: number;
  dueShown: number | null;
  /** CX12：买单不离场的几张此刻的全额（店主 2026-12-12：小票与应收要算进去） */
  stays: readonly StayLine[];
  /** 按摩礼遇（店主 2026-12-13 AY7）：收银员点了「不用按摩礼遇」；按摩要用次卡、券抵时点，再点恢复 */
  giftOff: boolean;
  onGiftOff: (off: boolean) => void;
  /** CX82：只勾了团员、走团员离场时的核对（还在取是 loading）；照常结账为 null */
  leave?: TeamLeavePlan | 'loading' | null;
}) {
  const staysTotal = stays.reduce((n, l) => n + (l.amount ?? 0), 0);
  // 押着的押金、预付、团员挂的账、离场时刷的会员卡结账时抵多少（CX100：后两样抵不下的整笔放掉）
  const { depositOffset, depositSurplus, offsetDeposits, dropped } = heldOffsetOf(p?.deposits, dueShown);
  // 门店需求 1205-18 自动抹零：收款中按登记的几笔算（usePayRows），收款前按会自动带上的优惠算（与应收大字同一个算法）
  const due = p && !p.visits.some((x) => x.needsTicket) ? p.totalAmount - lineDiscount : null;
  const dealCovered = p ? p.visits.reduce((sum, x) => sum + (x.deal?.coveredTotal ?? 0), 0) : 0;
  // 服务费（CX03 一律折后）同样：收款前按会自动带上的优惠算，收款中按登记的几笔算
  const staged = stagedCharges(p, due, { autoDiscount, countCard, reduce: activeReduce, perkCoupon, coupons: activeCoupons });
  const roundOff = paying ? pay.roundOff : staged.roundOff;
  const fee = paying ? pay.serviceFee : { amount: staged.serviceFee, base: staged.serviceFeeBase };
  return (
    <section className="flex min-h-0 w-full shrink-0 flex-col rounded-[14px] border border-line-strong bg-paper-2 lg:w-[clamp(260px,30cqw,380px)]" data-testid="receipt">
      <div className="border-b border-dashed border-line-strong px-5 py-3 text-center">
        <div className="text-[15px] font-bold">{session.storeName}</div>
        <div className="num mt-0.5 text-[12px] text-ink-3">
          {result ? `结账单 ${result.checkoutNo}` : '预结小票'} · 收银 {session.staff.displayName}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3 text-[13px]">
        {!v || !open ? (
          <p className="py-10 text-center text-[12.5px] text-ink-3">{result ? '这一单已经结清。' : '打开手牌后，这里是这次要结的小票。'}</p>
        ) : payIds.length === 0 ? (
          stays.length > 0 ? (
            <StayReceipt stays={stays} first />
          ) : (
            <p className="py-10 text-center text-[12.5px] text-clay">左边一张都没勾，这次不买单。</p>
          )
        ) : preview.isError && !p ? (
          <p className="py-10 text-center text-[12.5px] text-clay">小票没有取回来，不是没有消费。稍后会自动再取。</p>
        ) : !p ? (
          <Skeleton className="h-48" />
        ) : (
          <>
            {p.visits.map((x) => (
              <div key={x.visitId} className="mb-3 border-b border-dashed border-line-strong pb-3" data-testid={`receipt-${x.tagCode}`}>
                <div className="flex items-baseline justify-between gap-2 font-bold">
                  <span>
                    <span className="num">{x.tagCode}</span> {x.memberName && <span className="rounded-sm bg-yuzu-soft px-1 text-[12px] font-bold text-yuzu-deep">会员</span>}{' '}
                    <span className="text-[12px] font-semibold text-ink-3">
                      {x.memberName ?? (x.guestLabel || '散客')}
                      {payByMap[x.visitId] ? `（由 ${codeOf(payByMap[x.visitId]!)} 代付）` : ''}
                    </span>
                  </span>
                  <Money cents={cardDueOf(x)} />
                </div>
                {x.ticket && dealTicketOf(x) > 0 ? (
                  // 团队套餐（店主 2026-12-11 TD7）：门票在套餐内，划掉原价写抵完以后的
                  <div className="mt-1 flex items-baseline justify-between gap-2 text-ink-2" data-testid="receipt-ticket-deal">
                    <span>
                      门票 · {x.ticket.name}（{x.ticket.tierLabel}）{ticketPassSuffix(x.ticket)}
                      <span className="ml-1 rounded-sm bg-lake/10 px-1 text-[12px] font-bold text-lake">套餐内</span>
                    </span>
                    <CutPrice was={x.ticket.amount} now={Math.max(0, x.ticket.amount - dealTicketOf(x))} />
                  </div>
                ) : (
                  x.ticket && (
                    <div className="mt-1 flex items-baseline justify-between gap-2 text-ink-2">
                      <span>
                        门票 · {x.ticket.name}（{x.ticket.tierLabel}）{ticketPassSuffix(x.ticket)}
                        {x.ticket.discount && x.ticket.discount.discount > 0 && (
                          <span className="ml-1 rounded-sm bg-yuzu-soft px-1 text-[12px] font-bold text-yuzu-deep" data-testid="receipt-ticket-discount">
                            {ticketDiscountTag(x.ticket.discount)}
                          </span>
                        )}
                        {x.ticket.gift && (
                          <span className="ml-1 rounded-sm bg-pine-tint px-1 text-[12px] font-bold text-pine" data-testid="receipt-ticket-gift">
                            按摩礼遇
                          </span>
                        )}
                      </span>
                      {x.ticket.discount && x.ticket.discount.discount > 0 ? (
                        <CutPrice was={x.ticket.amount} now={x.ticket.discount.finalAmount} />
                      ) : x.ticket.gift ? (
                        <CutPrice was={x.ticket.amount} now={x.ticket.amount - x.ticket.gift.amount} />
                      ) : (
                        <Money cents={x.ticket.amount} />
                      )}
                    </div>
                  )
                )}
                {x.ticket?.gift && (
                  // 按摩礼遇（AY14）：减了多少、为什么（按摩多少、满多少；同行的写是谁的按摩）
                  <div className="mt-0.5 pl-3 text-[12px] text-pine" data-testid={`receipt-massage-gift-${x.tagCode}`}>
                    {x.ticket.gift.note}
                  </div>
                )}
                {x.ticket?.leaveCut && (
                  // CX104：团员离场时他自己付的门票打过会员折扣，写哪位会员、几折、减了多少
                  <div className="mt-0.5 flex items-baseline justify-between gap-2 pl-3 text-[12px] text-ink-3" data-testid={`receipt-ticket-leave-${x.tagCode}`}>
                    <span>{x.ticket.leaveCut.note}</span>
                    <Money cents={-x.ticket.leaveCut.amount} signed />
                  </div>
                )}
                {ticketExtraLines(x.ticket).map((e) => (
                  <div key={e.kind} className="mt-1 flex items-baseline justify-between gap-2 text-ink-2" data-testid={`receipt-${e.kind}-extra`}>
                    <span>{e.name}</span>
                    <Money cents={e.amount} />
                  </div>
                ))}
                {x.roomFees.map((f) => (
                  <div key={f.room}>
                    <div className="mt-1 flex items-baseline justify-between gap-2 text-ink-2">
                      <span>
                        房费 · {f.room}（{f.chargedMinutes} 分钟）
                      </span>
                      <Money cents={f.amount} />
                    </div>
                    {/* 店主 2026-12-15 需求 2：按摩到没到今日过夜标准，到了可以免房费 */}
                    <RoomFeeWaive fee={f} payIds={payIds} tagCode={x.tagCode} disabled={paying} />
                  </div>
                ))}
                {x.lines.map((l) => {
                  // 团队套餐抵掉的（店主 2026-12-11 TD7）与单项打折一样划掉原价；标「套餐内」，不标赠送
                  const deal = l.dealCovered ?? 0;
                  const off = l.discount + deal;
                  return (
                    <div key={l.id} className="mt-1 flex items-baseline justify-between gap-2 text-ink-2" data-testid={`receipt-line-${l.id}`}>
                      <span className="min-w-0 truncate">
                        {l.name} <span className="num text-ink-3">×{l.quantity}</span>
                        {/* 2026-12-04 收银需求 15：赠送、打折标在这一行上，客人看得出折扣对的是哪一项 */}
                        {deal > 0 ? (
                          <span className="ml-1 rounded-sm bg-lake/10 px-1 text-[12px] font-bold text-lake" data-testid="receipt-line-deal">
                            {deal >= l.amount ? '套餐内' : '部分套餐内'}
                          </span>
                        ) : (
                          l.discount > 0 && (
                            <span className="ml-1 rounded-sm bg-yuzu-soft px-1 text-[12px] font-bold text-yuzu-deep" data-testid="receipt-line-discount">
                              {l.discount >= l.amount ? '赠送' : '优惠'}
                            </span>
                          )
                        )}
                      </span>
                      {off > 0 ? <CutPrice was={l.amount} now={Math.max(0, l.amount - off)} /> : <Money cents={l.amount} />}
                    </div>
                  );
                })}
                {x.deal && (
                  <div className="mt-1 flex items-baseline justify-between gap-2 text-ink-2" data-testid={`receipt-deal-${x.tagCode}`}>
                    <span>团队套餐（1 份，含服务费）</span>
                    <Money cents={x.deal.price} />
                  </div>
                )}
                {x.deal && x.deal.shortfall > 0 && (
                  <div className="mt-1 flex items-baseline justify-between gap-2 text-ink-2" data-testid={`receipt-deal-shortfall-${x.tagCode}`}>
                    <span>团队套餐保底差额</span>
                    <Money cents={x.deal.shortfall} />
                  </div>
                )}
              </div>
            ))}
            {/* 按摩礼遇（AY7）：团员结账只收自己付的（服务端离场核对算好的），这里不给切换 */}
            {!leave && <MassageGiftBar p={p} off={giftOff} paying={paying} onOff={onGiftOff} />}
            {/* CX82：团员离场不写单独结清的合计，换成每张自己付、转给主手牌的清单 */}
            {leave ? (
              <LeaveReceipt leave={leave} />
            ) : (
              <dl className="space-y-1">
                <SumRow k={<>消费合计（{p.visits.length} 张手牌）</>} cents={p.totalAmount} />
                {/* 团队套餐抵掉的单列（店主 2026-12-11 TD7），不算进单项优惠 */}
                {dealCovered > 0 && <SumRow k="团队套餐内抵扣" cents={-dealCovered} signed testId="receipt-deal-covered" />}
                {lineDiscount - dealCovered > 0 && <SumRow k="单项优惠" cents={-(lineDiscount - dealCovered)} signed />}
                {!paying && activeReduce && (
                  <SumRow
                    k={
                      <>
                        {activeReduce.title ?? '整单减免'} · {activeReduce.reason}
                      </>
                    }
                    cents={-activeReduce.amount}
                    signed
                  />
                )}
                {!paying && autoDiscount && <SumRow k={<>会员折扣 · {autoDiscount.name}</>} cents={-autoDiscount.amount} signed />}
                {!paying && countCard && <SumRow k={<>次卡 · {countCard.names}</>} cents={-countCard.amount} signed />}
                {!paying && perkCoupon && <SumRow k={<>券 · {perkCoupon.templateName}</>} cents={-perkCoupon.amount} signed />}
                {!paying && activeCoupons.map((c) => <SumRow key={c.holdId} k={<>团购券 · {COUPON_PLATFORM_LABELS[c.platform]}</>} cents={-c.amount} signed />)}
                {paying && pay.memberDiscount && <SumRow k={<>会员折扣 · {pay.memberDiscount.name}</>} cents={-pay.memberDiscount.amount} signed />}
                {paying &&
                  pay.rows.map((r, i) => (
                    <SumRow key={r.id} k={rowLabel(r)}>
                      {pay.rowCents[i] === null || pay.rowCents[i] === undefined ? <span className="text-clay">金额没填</span> : <Money cents={pay.rowCents[i]!} />}
                    </SumRow>
                  ))}
                {/* 门店需求 1205-00 服务费：CX03 优惠都扣完以后算，CX05 小票写基数（结账时每位客人挂一行） */}
                {fee.amount > 0 && (
                  <SumRow
                    k={
                      <>
                        {serviceFeeText(p.serviceFeeBp ?? 0)}（基数 {formatYuan(fee.base)}）
                      </>
                    }
                    cents={fee.amount}
                    testId="receipt-service-fee"
                  />
                )}
                {roundOff > 0 && <SumRow k="自动抹零" cents={-roundOff} signed testId="receipt-round-off" />}
              </dl>
            )}
            {stays.length > 0 && <StayReceipt stays={stays} />}
          </>
        )}
      </div>
      {v && open && ((p && payIds.length > 0) || stays.length > 0) && (
        <div className="border-t border-dashed border-line-strong px-5 py-3">
          <div className="flex items-end justify-between gap-2">
            <span className="text-[13px] font-semibold text-ink-2">
              {paying ? (pay.overScan > 0 ? '多扫退回' : pay.remaining === 0 && change > 0 ? '找零' : '还差') : leave ? '本人应付 · 这次收' : '应收'}
            </span>
            {/* 收款前的应收大字只在底下结账区一处（收银台抢救，店主 2026-12-05）；小票上照打印的样子写一行；收款中这里是还差 / 找零 */}
            {paying ? (
              <Money cents={pay.overScan > 0 ? pay.overScan : pay.remaining === 0 && change > 0 ? change : Math.max(0, pay.remaining ?? 0)} size="key" className="text-[22px]" />
            ) : (
              <span data-testid="receipt-due">
                {leave === 'loading' ? (
                  <span className="text-[13px] text-ink-3">算着…</span>
                ) : (
                  <Money cents={leave ? leaveCollectOf(leave) : (dueWithStays(dueShown, payIds.length, stays) ?? dueShown ?? 0)} className="text-[15px] font-bold" />
                )}
              </span>
            )}
          </div>
          {/* 收款前后都写扣掉减免、券、会员折扣以后的应收（I15 Bug 6：原来收款时换成没扣的数，看着跳了一下） */}
          {paying && (
            <p className="mt-0.5 text-right text-[12px] text-ink-3">
              {/* CX89：团员结账只收自己付的，不写整张单的应收 */}
              {leave && leave !== 'loading' ? (
                `自己付的 ${formatYuan(leave.needPrepay)}${leaveRoundOffText(leave)} · 挂主的 ${formatYuan(leave.masterAmount)} 转给主手牌`
              ) : (
                <>
                  应收 {dueShown !== null ? formatYuan(dueShown + staysTotal) : '—'}
                  {staysTotal > 0 && `（含买单不离场 ${formatYuan(staysTotal)}）`}
                </>
              )}
            </p>
          )}
          {!paying && !leave && (depositOffset > 0 || dropped.length > 0) && (
            <p className="mt-0.5 text-right text-[12px] text-ink-3" data-testid="receipt-deposit">
              {depositWord(offsetDeposits)} {formatYuan(depositOffset)} 结账时抵
              {depositSurplus > 0 ? `，多 ${formatYuan(depositSurplus)} 退给客人` : `，还要收 ${formatYuan(Math.max(0, (dueShown ?? 0) - depositOffset))}`}
              {droppedText(dropped)}
              {staysTotal > 0 && `；买单不离场的 ${formatYuan(staysTotal)} 另收`}（只是先押着，按结账才算结清）
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/** 小票上「团员离场」一节（CX82）：每张本人应付、转给主手牌，已预付的写上；合计这次收多少在下面那行 */
function LeaveReceipt({ leave }: { leave: TeamLeavePlan | 'loading' }) {
  if (leave === 'loading') return <Skeleton className="h-16" />;
  const masterTag = leave.splits[0]?.masterTagCode ?? '';
  return (
    <div data-testid="receipt-leave">
      <p className="font-bold text-pine">只收自己付的 · 挂主的转给主手牌 {masterTag}</p>
      {leave.splits.map((s, i) => (
        <div key={s.visitId} className="mt-1 text-ink-2" data-testid={`receipt-leave-${s.tagCode}`}>
          <div className="flex items-baseline justify-between gap-2">
            <span>
              <span className="num">{s.tagCode}</span> 本人应付{s.prepaid > 0 && `（已预付 ${formatYuan(s.prepaid)}）`}
            </span>
            <Money cents={s.selfAmount} />
          </div>
          {(s.selfFee ?? 0) > 0 && (
            <div className="flex items-baseline justify-between gap-2 text-[12px] text-ink-3" data-testid={`receipt-leave-fee-${s.tagCode}`}>
              <span>其中服务费（自己付的部分）</span>
              <Money cents={s.selfFee!} />
            </div>
          )}
          {s.memberDiscount && (
            <div className="flex items-baseline justify-between gap-2 text-ink-2" data-testid={`receipt-leave-member-${s.tagCode}`}>
              <span>会员折扣 · {s.memberDiscount.label}</span>
              <Money cents={-s.memberDiscount.amount} signed />
            </div>
          )}
          {(s.groupBuys ?? []).map((h) => (
            <div key={h.holdId} className="flex items-baseline justify-between gap-2 text-ink-2" data-testid={`receipt-leave-coupon-${s.tagCode}`}>
              <span>团购券 尾号 {h.code.slice(-4)}（只抵自己付的）</span>
              <Money cents={-h.amount} signed />
            </div>
          ))}
          <div className="flex items-baseline justify-between gap-2 text-[12px] text-ink-3">
            <span>转给主手牌{s.dealPrice != null && `（含团队套餐 1 份 ${formatYuan(s.dealPrice)}）`}</span>
            <Money cents={s.masterAmount} />
          </div>
          {leave.pays[i] !== undefined && leave.pays[i] !== Math.max(0, selfNetOf(s) - (s.groupBuyAmount ?? 0) - s.prepaid) && (
            <div className="flex items-baseline justify-between gap-2 text-[12px] text-ink-3">
              <span>这次收（全团还差的封顶）</span>
              <Money cents={leave.pays[i]!} />
            </div>
          )}
        </div>
      ))}
      <div className="mt-2 flex items-baseline justify-between gap-2 border-t border-dashed border-line-strong pt-2">
        <span className="text-ink-3">转给主手牌合计</span>
        <Money cents={leave.masterAmount} />
      </div>
      <p className="mt-1 text-[12px] text-ink-3">{leaveTicketText(leave.splits, displayTimeZone())}，手牌收回；挂主的由主手牌最后一起结</p>
    </div>
  );
}

/**
 * 按摩礼遇（店主 2026-12-12 至 12-13，docs/CASHIER_GIFTS.md）：这一单得了几张、减了多少；按摩要用次卡、券抵时点「不用按摩礼遇」
 * （这一单都不减，AY7），再点恢复。后台关着、这一单没人够数的不显示；收款中不能切换（应收会变）
 */
function MassageGiftBar({ p, off, paying, onOff }: { p: CheckoutPreview; off: boolean; paying: boolean; onOff: (off: boolean) => void }) {
  const g = p.massageGift;
  if (!g || (!off && g.plan.earned === 0)) return null;
  const wasted = g.plan.earned - g.plan.used;
  return (
    <div className="mb-3 rounded-lg border border-pine/30 bg-pine-tint/60 px-3 py-2 text-[12.5px]" data-testid="massage-gift-bar">
      <div className="flex items-center justify-between gap-2">
        <span className="font-bold text-pine">
          {off ? '这一单不用按摩礼遇' : `按摩礼遇 −${formatYuan(g.plan.total).replace(/\.00$/, '')}`}
          {!off && (
            <span className="ml-1 font-semibold text-ink-3">
              （{g.plan.earned} 张{wasted > 0 ? `，${wasted} 张没票可减、作废` : ''}）
            </span>
          )}
        </span>
        <button
          type="button"
          disabled={paying}
          onClick={() => onOff(!off)}
          className="tap relative shrink-0 rounded-md border border-line bg-card px-2 py-1 text-[12px] font-semibold text-ink-2 hover:border-line-strong disabled:opacity-50"
          data-testid="massage-gift-toggle"
          title={paying ? '收款中不能切换，先退出收款' : undefined}
        >
          {off ? '恢复按摩礼遇' : '不用按摩礼遇'}
        </button>
      </div>
      <p className="mt-0.5 text-ink-3">{off ? '按摩可以用次卡、券抵；要礼遇就点「恢复按摩礼遇」' : '按摩用了次卡或券就不送；要用次卡、券抵按摩，先点「不用按摩礼遇」'}</p>
    </div>
  );
}

/** 小票上「买单不离场」一节（CX12；店主 2026-12-12 改名并要求算进应收）：各张此刻的全额，记成那几张的预付、离场结账时抵 */
function StayReceipt({ stays, first = false }: { stays: readonly StayLine[]; first?: boolean }) {
  return (
    <div className={cn(!first && 'mt-3 border-t border-dashed border-line-strong pt-3')} data-testid="receipt-stays">
      <p className="font-bold text-lake">买单不离场</p>
      {stays.map((l) => (
        <div key={l.visitId} className="mt-1 flex items-baseline justify-between gap-2 text-ink-2" data-testid={`receipt-stay-${l.tagCode}`}>
          <span className="num">{l.tagCode}</span>
          {l.amount === null ? <span className="text-ink-3">算着…</span> : l.amount > 0 ? <Money cents={l.amount} /> : <span className="text-ink-3">已先付够了</span>}
        </div>
      ))}
      <p className="mt-1 text-[12px] text-ink-3">这次收齐、人留下；记成这几张的预付，离场结账时抵，只补后来新加的</p>
    </div>
  );
}

/** 小票合计里的一行：左边是什么，右边多少（signed：减掉的写负号）；children 换成别的写法 */
function SumRow({ k, cents = 0, signed, testId, children }: { k: ReactNode; cents?: number; signed?: boolean; testId?: string; children?: ReactNode }) {
  return (
    <div className="flex justify-between gap-2" data-testid={testId}>
      <dt className="text-ink-3">{k}</dt>
      <dd>{children ?? <Money cents={cents} signed={signed} />}</dd>
    </div>
  );
}

/** 打了折、赠送、套餐抵掉的一项：划掉原价，写现在收多少 */
function CutPrice({ was, now }: { was: number; now: number }) {
  return (
    <span className="flex shrink-0 items-baseline gap-1.5">
      <s className="num text-[12px] text-ink-4">
        <Money cents={was} />
      </s>
      <Money cents={now} />
    </span>
  );
}
