/**
 * 收银台（一线前端调整 · 样板）：按「收银员工作台」demo 的版面与操作整页重做。
 *
 * 版面：三栏——左「团队手牌 · 本次结账」、中「消费明细 / 操作记录」（收款时这一栏换成收款）、右「小票」；
 * 底部左边是命令栏（敲牌号、「/」敲命令、F 键），右边是结账区（主按钮跟着步骤变）。
 * 操作：同组在店的手牌默认都勾上，取消勾选的这次不买单；小票按勾选的手牌此刻计价；结账就地完成，不弹窗。
 * 接口、金额、收款规则、「结果待确认」都用现成的（useCheckoutPreview / usePayRows / useFrontdeskOp），服务端一行没动。
 *
 * 这个文件留状态、处理函数、按键和整体布局；别的原样搬到了同目录：cashierDeskModel.ts（类型、常量、纯函数）、
 * cashierDeskActions.ts（cmdXxx 命令、扫码支付）、CashierDeskSide.tsx（左栏手牌、右栏小票）、CashierDeskBill.tsx（中栏）、CashierDeskFooter.tsx（命令栏、结账区）、cashierDeskCard.ts（认刷卡）、cashierDeskTicket.tsx（门票降档）。
 *
 * 认刷卡（需求方 2026-12-01「新版里所有敲手牌号的地方都认刷卡」）：规矩写在 cashierDeskCard.ts 文件头，共用部件是 deskCard.ts。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { DeskPending } from './DeskPending';
import { useQueryClient } from '@tanstack/react-query';
import { matchTags, normalizeTagCode, uniqueTagMatch, ZONE_LABELS, type BoardTag, type VisitDetail } from '@shared/frontdesk';
import { isPosRef, type CheckoutDetail } from '@shared/checkout';
import { pendingGuests } from '@shared/guest-pending';
import { scanPayUsable } from '@shared/integrations';
import type { ServiceItem } from '@shared/types';
import { discountGrantFits } from '@shared/grants';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { normalizeQuery, pinyinInitials } from '@shared/pinyin-initials';
import { waivedOf } from '@shared/tag-deposit';
import { depositWord } from './cashierDeskPrepay';
import { useCatalog } from '../../lib/queries';
import { useCan, useReasons, useSession } from '../../lib/session';
import { serverNowMs } from '../../lib/serverClock';
import { isTypingTarget } from '../../lib/utils';
import { Money } from '../../components/Money';
import { useToast } from '../../components/Toast';
import { useCashierTopUp } from './cashierDeskTopUp';
import { loadPending, scopeVisits, usePayTerminalStatus } from '../pay/ScanPay';
import { ShiftStatus, useShiftReady } from '../shift/ShiftGate';
import { backfillBody, backfillSummary, useBackfill } from '../frontdesk/backfill';
import { openPrebill } from '../frontdesk/hotkeys';
import { cashChange, useCashRules, usePayRows } from '../frontdesk/payments';
import { pendingFor, useFrontdeskOp, useFrontdeskPending } from '../frontdesk/pending';
import { composing } from '../../lib/keymap';
import { useBoard, useCheckout, useCheckoutPreview, useCheckouts, useGuestRules, useRefreshFrontdesk, useServerNow, useTicketTypes, useVisit } from '../frontdesk/queries';
import { useBusinessToday } from '../../lib/revenue';
import { curLineOf, type LineOp } from './CashierLineOps';
import { cashierDeskCommands, deskBlockOf, deskLeavePay, oneStepCheckouts, seedPreviewOf, useCashierDeskPayKeys, useCashierDeskScan } from './cashierDeskActions';
import { usePayFollow } from './cashierDeskDue';
import { CashierDeskBill, checkoutCompletion, type CheckoutSnapshot } from './CashierDeskBill';
import { CashierDeskCheckout, CashierDeskCommandBar } from './CashierDeskFooter';
import { returnedFaultTagsOf } from './cashierDeskLockerFault';
import { askTakesText, askTooShort, type DeskField } from './cashierDeskPayField';
import { useOnAccountPay } from './cashierDeskOnAccount';
import { reviewChecksOf, useDepositAnswer, type OkMarks } from './cashierDeskPreSettle';
import { useCashierDeskPos } from './cashierDeskPos';
import { stayShortCents } from './cashierDeskPosModel';
import { CMDS, countCardOf, LOCKED_CMDS, giftMemberOf, itemDirect, lookupInfoOf, payMethodsOf, TICKET_GUARD, TICKET_LINE, type Ask, type Mate, type MidTab, type PayStep } from './cashierDeskModel';
import { CashierDeskReceipt, CashierDeskTeam } from './CashierDeskSide';
import { billGate, chooseAll, choiceOf, payRoute, remainingAfter, ticksOf, useAnchoredTeam, useMateChoices, useMateTicks, useNextGate, useScannedTags, type MateChoice } from './cashierDeskTeam';
import { nowAmountOf } from './cashierDeskGoLabel';
import { STAY_QUOTES_KEY, useStays } from './cashierDeskStay';
import { heldOffsetOf, notifyOverPaid, payByNote, rechargeNeedOf, serviceFeeView, walletLeftOf, walletPick } from './cashierDeskPay';
import { leaveForPerk, PERK_CMDS, payFixOf, usePerks, useStagedDue } from './cashierDeskPerks';
import { CashierDeskWalletDialogs, TopUpButton, useStalePayRefresh, type NewCard } from './cashierDeskWallet';
import { useBillLock } from './cashierDeskBillLock';
import { useBillAdjust } from './cashierDeskAdjust';
import { couponsShown, useGroupBuy } from './cashierDeskGroupBuy';
import { addPlan, leavePayRows, leaveStayBlock, useLeaveView, useLeftTeamGroups, useTeamLeave } from './cashierDeskTeamLeave';
import { confirmMerge, useBackfillGuard } from './cashierDeskBackfill';
import { checkoutCmdStop, useCmdSearch, useQuickbar } from './cashierDeskQuickbar';
import { deskStatus } from './CashierDeskStatus';
import { askArrived, useSettleAuto, useSettledElsewhere, useSettledRefresh, useSettleReview } from './cashierDeskSettle';
import { useTicketDowngrade } from './cashierDeskTicket';
import { useWalletPay } from './cashierDeskWalletPay';
import { useCashierMember, useServerPayBy } from './cashierDeskMember';
import { usePayByLeave } from './cashierDeskPayByLeave';
import { withPins } from './deskMember';
import { useAskPick, useCashierDeskCard, useLaterFocus } from './cashierDeskCard';
import { CashierDeskDialogs } from './CashierDeskDialogs';
import { CashierDeskBanners } from './CashierDeskBanners';
import { AWAY_PAY_OFF, AWAY_WALLET_HINT, awayPayRows, useAwayPayPlan, useAwayRequest, useCashierDeskAway } from './cashierDeskAway';
import { useCashierDeskResume } from './cashierDeskResume';
import { CashierDeskAwayRecords } from './CashierDeskAwayList';
import { deskSearchHandlers } from './cashierDeskSearch';
import { keptCents, payEscOf, useHeldStore, usePayHeld } from './cashierDeskHeld';
import { autoFocusField } from '../../lib/keysMode';
import { RECOUNT_NOTE, retryFromBackfill, usePayEntry, usePayMore } from './cashierDeskPayNote';
import { useOpErrorToast, useVisitOp } from './visitOps';

export function CashierDeskPage() {
  const session = useSession();
  const can = useCan();
  const toast = useToast();
  const board = useBoard();
  const refresh = useRefreshFrontdesk();
  const guestRules = useGuestRules();
  const [params, setParams] = useSearchParams();
  const selectedId = Number(params.get('v')) || null;
  const visit = useVisit(selectedId, { fromBatch: true }); // 同组换焦点先用批量取回的那份顶上，不闪（queries.ts）
  const now = useServerNow(board.data?.serverTime);
  const backfill = useBackfill();
  const shiftReady = useShiftReady(true);

  const [q, setQ] = useState('');
  const [cmd, setCmd] = useState('');
  const [cursor, setCursor] = useState(0);
  const [tab, setTab] = useState<MidTab>('lines');
  /** 明细行：选中的那一行、正在做单项操作的那一行 */
  const [lineId, setLineId] = useState<number | null>(null);
  const [lineOp, setLineOp] = useState<{ id: number; start: LineOp | null } | null>(null);
  /** 历史账单：光标、正在处理的那一张、要退款 / 反结账的那一张 */
  const [histCur, setHistCur] = useState(0);
  const [histId, setHistId] = useState<number | null>(null);
  const [recordsId, setRecordsId] = useState<number | null>(null);
  const [paying, setPaying] = useState(false);
  const [completed, setCompleted] = useState<ReturnType<typeof checkoutCompletion> | null>(null);
  const result = completed?.detail ?? null;
  // 人民币实给金额不入账。只在本页保留核对时的快照，查回必须对上原编号和原请求。
  const submitted = useRef<{ key: string; body: string; snapshot: CheckoutSnapshot } | null>(null);
  /** 账单区换成下单台（出单）或补单台（不出单）；店主 2026-12-20 两个入口分开 */
  const [supplement, setSupplement] = useState<null | 'order' | 'supplement'>(null);
  /** 找客人（姓名、手机尾号）、发放签赠：柚子原来的两个对话框 */
  const [finding, setFinding] = useState(false);
  const [giftDlg, setGiftDlg] = useState(false);
  const [moveDlg, setMoveDlg] = useState(false);
  const [roomDlg, setRoomDlg] = useState(false); // 结账前提醒里的退房、结束使用框（在 CashierDeskNotices 里）开着：同别的框，不认刷卡
  const [tool, setTool] = useState<null | 'trial' | 'checks' | 'keys'>(null); // 价目试算、前台账务自检：柚子原来的两个只读框（同旧版收银台工具栏）
  /** 备注上一次没收到结果时的操作编号：原样再记一次沿用它（cashierDeskModel 的 remarkKeyFor） */
  const noteKey = useRef<{ sig: string; key: string } | null>(null);
  const remarkRemoveReasons = useReasons('remarkRemoveReasons');
  const [ask, setAsk] = useState<Ask | null>(null);
  const [askCur, setAskCur] = useState(0);
  const [askText, setAskText] = useState('');
  /** 代付：别的手牌的账这次一起付；整单减免：先记在这一单上，收款时变成一笔「优惠 / 免单」（要授权） */
  const [extra, setExtra] = useState<{ key: string; tags: Mate[] }>({ key: '', tags: [] });
  const { picks, setPicks } = useMateChoices();
  const [ticketDlg, setTicketDlg] = useState(false);
  const [swapDlg, setSwapDlg] = useState(false);
  const swapReasons = useReasons('swapReasons');
  /** 扫码支付（接柚子现成的扫码收款接口）：通道开着才真去扣款；正在扣、等客人输密码、结果不确定各一种状态 */
  const qc = useQueryClient();
  const terminal = usePayTerminalStatus();
  const scanOn = scanPayUsable(terminal.data);
  const remarkTags = useReasons('remarkTags');
  const navigate = useNavigate();
  /** 次卡：权益里选的每张卡这次抵几次（柚子的规矩：用了次卡就不打会员折扣、不能再用券和整单减免） */
  const [cardUses, setCardUses] = useState<{ key: string; uses: Record<number, number> }>({ key: '', uses: {} });
  // 按摩礼遇（店主 2026-12-13 AY7）：收银员点了「不用按摩礼遇」（这一组这一次；换一组重来）——按摩要用次卡、券抵时点
  const [giftOffFor, setGiftOffFor] = useState('');
  /** 速查：敲的牌号不在店里时，看这张牌现在怎样（空着、锁着、今天结过哪几单） */
  const [lookup, setLookup] = useState<string | null>(null);
  /** 左栏只看「客人待处理」的（满 24 小时、挂账多、上报、未结离店；店主 2026-12-27） */
  const [riskOnly, setRiskOnly] = useState(false);
  const moveReasons = useReasons('moveReasons');
  const ticketTypes = useTicketTypes();
  const [unstartedOk, setUnstartedOk] = useState('');
  /** 收款（照 demo，在底部结账区一步步收）：选中的方式（null = 默认：能用的第一种）、输入框里敲的金额 / 付款码 / 参考号、等扫码或等 POS 的那一步 */
  const { payM, setPayM, payText, setPayText, payNote, setPayNote } = usePayEntry(paying); // payNote = 按钮上方那一句（SY1，cashierDeskPayNote.ts）
  const [payStep, setPayStep] = useState<null | PayStep>(null);
  const [showRows, setShowRows] = useState(false);
  const [okMarks, setOkMarks] = useState<OkMarks>({});
  const [moreOpen, setMoreOpen] = useState(false);
  /** 结账中按了一次 Esc：再按一次才放下这一组（需求方 2026-12-01：结账只有这一种固定的退出方式） */
  const [dropArmed, setDropArmed] = useState(false);
  const autoSubmit = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const tags = board.data?.tags ?? [];
  const inStore = useMemo(() => tags.filter((t) => t.visit), [tags]);
  const leftTeams = useLeftTeamGroups();
  const matches = useMemo(() => (q ? matchTags(inStore, q) : []), [inStore, q]);
  const unique = useMemo(() => (q ? uniqueTagMatch(inStore, q) : null), [inStore, q]);
  const primary: BoardTag | undefined = matches[Math.min(cursor, matches.length - 1)] ?? unique ?? undefined;
  const { stale, mark: markSettled } = useNextGate(visit, !result); // 前台体验 09：下一位的资料是结账前取的就先不显示（cashierDeskTeam.ts）
  const v = visit.data && visit.data.id === selectedId && !stale ? visit.data : null;
  const gate = billGate({ id: !v && (visit.isPending || stale) ? selectedId : null, tags, toast }); // 牌点开了、账还没取回来：对着账办的键当场说一句（#638）
  const open = v?.status === 'open';

  const select = useCallback(
    (id: number | null) => {
      const next = new URLSearchParams(params);
      if (id) next.set('v', String(id));
      else next.delete('v');
      // 地址的改动默认放在过渡里晚一帧才画：同一下清掉的敲字、选中的行先画出来，左栏会闪一帧在店手牌、选中跳到上一张的第一行
      setParams(next, { replace: true, flushSync: true });
    },
    [params, setParams],
  );

  // 团队手牌：同组在店的手牌（没有同行的就只有自己）。默认都勾上；在同组里切换手牌不清掉勾选，换了一组才重来。
  // 组锚在最初打开的那一组上（8.3.26 I22）：Tab 切到加进来的别组手牌，组照旧，加进来的、勾选、减免、券都不清（cashierDeskTeam.ts）
  const { teamKey, mates } = useAnchoredTeam(v, open, extra);
  const teamKeyRef = useRef(teamKey);
  teamKeyRef.current = teamKey;
  /** 结清以后同组还没结的手牌（I06）：左栏留在同组，「下一位」接着结它们 */
  const [remaining, setRemaining] = useState<Mate[]>([]);
  // 代付：被代付的手牌跟着付钱的那张走（那张离场它就结，不然它也不结）；CX49 起存在服务端（cashierDeskMember.tsx）
  const payByMap = useServerPayBy(v, open, mates);
  const codeOf = (id: number) => mates.find((m) => m.visitId === id)?.tagCode ?? '';
  // CX10：滴过的手牌；Tab、点左栏 / 中栏的牌是在组里换焦点（focusMate），不算滴（cashierDeskTeam.ts）
  const { scanned, opened, markScanned, focus: focusMate } = useScannedTags(selectedId, teamKey, mates, select);
  // CX10：每张三种之一——结账离场 / 买单不离场（原「留下 · 先付到现在」）/ 这次不管（手选的照手选的，没选过的滴过的离场、其余不管）
  const pickMap = useMemo<Record<number, MateChoice>>(() => (picks.key === teamKey ? picks.map : {}), [picks, teamKey]);
  const choiceFor = (id: number) => choiceOf(id, pickMap, scanned, payByMap);
  const tickedIds = useMemo(() => mates.filter((m) => choiceOf(m.visitId, pickMap, scanned, payByMap) === 'leave').map((m) => m.visitId), [mates, pickMap, scanned, payByMap]);
  // CX78、CX79：按勾选定走哪条；已办团员离场的跟主手牌（或团里最后在店的几位）自动带上（cashierDeskTeam.ts ticksOf）
  const ticks = useMemo(() => ticksOf(mates, tickedIds), [mates, tickedIds]);
  const payIds = ticks.payIds;
  const awayRequest = useAwayRequest({ selectedId, teamKey, payIds, open, paying, asking: !!ask, toast });
  const stayIds = useMemo(() => mates.filter((m) => !m.teamLeft && choiceFor(m.visitId) === 'stay').map((m) => m.visitId), [mates, pickMap, scanned, payByMap]); // 被代付的付钱那张离场时也能（店主 2026-12-16）
  const skipIds = useMemo(() => mates.filter((m) => !payIds.includes(m.visitId)).map((m) => m.visitId), [mates, payIds]);
  // 左栏每张手牌的金额也按此刻计价（含门票）；有没勾的手牌时另取一次全组的
  const allIds = useMemo(() => mates.map((m) => m.visitId), [mates]);
  const giftOff = giftOffFor !== '' && giftOffFor === teamKey;
  const allPreview = useCheckoutPreview(allIds, skipIds.length > 0 && allIds.length > 0 && !result, backfill.request?.at, giftOff);

  // 小票：勾选的手牌按此刻计价（和柚子结账用同一个核对接口）
  const preview = useCheckoutPreview(payIds, payIds.length > 0 && !result, backfill.request?.at, giftOff);
  const p = preview.data;
  const needsTicket = p?.visits.some((x) => x.needsTicket) ?? false;
  const total = p && !needsTicket ? p.totalAmount : null;
  const lineDiscount = p?.lineDiscountAmount ?? 0;
  const due = total === null ? null : total - lineDiscount;
  const visitIds = p ? p.visits.map((x) => x.visitId) : payIds;
  const activeUses = useMemo(() => (cardUses.key === teamKey ? cardUses.uses : {}), [cardUses, teamKey]);
  const countCard = useMemo(() => countCardOf(p, activeUses), [p, activeUses]);
  // 权益里选中的那张券（会员的、扫的券码）收款时变成一笔「券抵扣」，F4 整单免掉收款时变成一笔要授权的优惠 / 免单（一单一张、和整单减免二选一，SY5，cashierDeskPerks.ts）
  const perks = usePerks({ teamKey, visitIds, p });
  const heldStore = useHeldStore(); // 登记过的收款按组留着（usePayHeld）；整单免掉要先扣掉它们
  const nowPreview = skipIds.length > 0 ? allPreview : preview;
  const nowAmount = (id: number) => nowAmountOf(nowPreview, id, mates.find((m) => m.visitId === id)?.amountCents); // 一张一个数；核对在取时 null（#482，cashierDeskGoLabel.ts）
  // CX12：买单不离场的几张此刻的全额，和离场的一起收
  const stays = useStays(stayIds, codeOf, open && !result);
  // 代付离场（店主 2026-12-16）：只勾由别人代付的按 F12 不付钱先走；付钱的离场时被代付的没跟上要拦（cashierDeskPayByLeave.tsx）
  const pbl = usePayByLeave({ v, open: open && !result, mates, payIds, stayIds, teamKey, setExtra, act: () => ({ tick: toggleMate, stay: toggleStay, revoke: member.revoke, refresh: refreshTeam }) });

  const op = useFrontdeskOp<CheckoutDetail>({
    type: 'checkout',
    visitId: selectedId,
    staffName: session.staff.displayName,
    pick: (found) => (found.type === 'checkout' ? found.checkout : null),
  });
  useStalePayRefresh(op.state);
  // 勾 / 不勾、买单不离场、结账区的「去办」（cashierDeskTeam.ts）；leavePay 在下面定义，调用时才取
  const { setSkip, toggleMate, toggleStay, tickOnly, tickAlso } = useMateTicks({ mates, teamKey, pickMap, choiceFor, payByMap, setPicks, locked: op.locked, leavePay: () => leavePay(), toast });
  const [rechargeId, setRechargeId] = useState<number | null>(null);
  const [newCard, setNewCard] = useState<NewCard | null>(null); // 结账页现场办卡（8.3.37 I13）
  // 单项打折的待确认在那一行的单项操作里处理（CashierLineOps 自己有面板），这里只用来提醒去哪处理
  const discountWaiting = !!pendingFor(useFrontdeskPending(), 'line_discount', selectedId);
  const depositOp = useFrontdeskOp<VisitDetail>({ type: 'tag_deposit', visitId: selectedId, staffName: session.staff.displayName, pick: (found) => ('visit' in found ? found.visit : null) });
  const refundOp = useFrontdeskOp<VisitDetail>({ type: 'tag_deposit_refund', visitId: selectedId, staffName: session.staff.displayName, pick: (found) => ('visit' in found ? found.visit : null) });
  useEffect(() => {
    if (depositOp.state.phase === 'error') toast({ tone: 'error', title: '押金没收成', body: depositOp.state.message });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [depositOp.state]);
  useEffect(() => {
    if (refundOp.state.phase === 'error') toast({ tone: 'error', title: '押金没退成', body: refundOp.state.message });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refundOp.state]);
  const swapOp = useVisitOp('tag_swap', selectedId, session.staff.displayName, '牌没换成');
  const awayOp = useVisitOp('tag_away_lock', selectedId, session.staff.displayName, '牌没锁成');
  // 外出改版 AW3：F2 那一问回车进来的「外出收预付」（收款区收这几张此刻的应收，收齐了锁牌；应收变了按新的数接着收）
  const awayPay = useAwayPayPlan({ paying, setPaying, awayOp, toast, reset: () => resetPay(), autoSubmit, setShowRows, inputRef });
  const awayPlan = awayPay.plan;
  useStalePayRefresh(awayOp.state); // AW19：刷会员卡被拒（余额、额度、构成变了）马上重取，同结账
  const backOp = useVisitOp('tag_away_unlock', selectedId, session.staff.displayName, '没解锁成');
  const moveOp = useFrontdeskOp<VisitDetail>({ type: 'line_move', visitId: selectedId, staffName: session.staff.displayName, pick: (found) => (found.type === 'line_move' ? found.visit : null) });
  useOpErrorToast(moveOp, '没转成');
  // CX78、CX82：只勾了团员（团里还有别人在店）就是团员结账：结账区与小票写本人应付、转给主手牌，不写单独结清的数、不出 TD8 的红字；
  // CX89 收款照普通买单，只收本人应付（leavePayRows），收齐以后办离场（teamLeave.pay）
  const leaveRoute = ticks.leave && payRoute({ locked: op.locked, open, backfill: backfill.state.active, merged: mates.some((m) => m.merged) }) === 'team';
  const leave = useLeaveView(payIds, open && !result && leaveRoute);
  const leavePlan = leave && leave !== 'loading' ? leave : null;
  const payDue = awayPlan ? awayPlan.total : leavePlan ? (leavePlan.collect ?? leavePlan.needPrepay) : due; // 团员结账按自己付的判断「不用收钱」（全部挂主的直接回车结，Codex 审查 #490）
  /** 能用的收款方式：通道没开（还在查、没查到也算）时「扫码支付」不能选，加上微信、支付宝手动登记（cashierDeskModel 的 payMethodsOf） */
  const payMs = payMethodsOf(
    scanOn ? 'on' : terminal.isLoading ? 'loading' : terminal.isError ? 'error' : 'off',
    can('frontdesk.onAccount'),
    { allowed: terminal.data?.manualAllowed === true, fault: terminal.data?.fault ?? null },
    awayPlan ? AWAY_PAY_OFF : {},
  );
  const payMembers = awayPlan ? awayPay.members : (p?.members ?? null); // 能刷的会员卡：外出收预付取手牌详情里的（AW19，cashierDeskAway.ts 的 awayMembersOf）
  const pay = usePayRows({
    open: paying,
    total: due,
    members: payMembers,
    grantFits: (grant, cents) => discountGrantFits(grant, visitIds, cents, serverNowMs()),
    backfill: backfill.state.active,
    scopeName: '手牌',
    locked: op.locked,
    onEdit: op.clearError,
    coupons: p?.storeCoupons ?? null,
    memberDiscount: perks.waive?.key === teamKey ? null : (p?.memberDiscounts?.[0] ?? null),
    countCard,
    roundOff: p?.roundOff ?? null,
    serviceFee: p?.serviceFee ?? null,
    extra: stays.total,
    waived: waivedOf(p?.deposits), // CX95：团员结账时已抹的零头
    ...(awayPlan ? awayPayRows(awayPlan) : leavePayRows(leavePlan)),
  });
  const kept = keptCents(heldStore, teamKey, paying, pay.rows);
  const { activeReduce, activeWaive, waiveShown, perkCoupon, autoDiscount, activeCoupons, offsets, staged, dueShown, dueWatched } = useStagedDue({ p, due, teamKey, visitIds, countCard, perks, kept });
  const { depositOffset, offsetDeposits } = heldOffsetOf(p?.deposits, dueShown); // 押着的结账时抵多少（储值扣的退回原卡；团员挂的账、刷的会员卡抵不下的不算，CX100）

  const leavePay = deskLeavePay({ paying, pay, toast, setPaying, keep: (rows) => held.keep(rows) }); // CX53：收了扫码的钱不能丢下离开；登记的钱留着（cashierDeskHeld.tsx）
  // 不能直接收款的几种情况：写清为什么、先去做什么（cashierDeskActions.ts）
  const waitingNos = (p?.sessions ?? []).filter((x) => x.status === 'waiting').map((x) => x.sessionNo);
  const blockBase = { p, picked: payIds.length, needsTicket, backfillBlocked: backfill.state.active && !backfill.request, canCheckout: can('frontdesk.checkout'), roomOk: can('room.operate') };
  const block = pbl.block ?? deskBlockOf(open, leave, { ...blockBase, unticked: ticks.unticked.map((m) => m.tagCode) }) ?? leaveStayBlock(leavePlan, stayIds.length);
  const ready = awayPlan
    ? paying && pay.settled && pay.ok && shiftReady.ready // AW3：外出收预付不看结账的拦法（票种、没勾的团员……），只看收齐没有
    : paying && total !== null && pay.settled && pay.ok && !preview.isFetching && shiftReady.ready && !block && stays.ready; // CX52：多扫的也能结
  /** 开始收款前清掉上一笔的收款状态（结账、外出收预付共用） */
  const resetPay = () => {
    setSupplement(null);
    setLineOp(null);
    goTab('lines');
    setPayM(null);
    setPayText('');
    setPayStep(null);
    setShowRows(false);
    setOkMarks({});
    autoSubmit.current = false;
  };
  const startPay = () => {
    if (awayRequest.pending()) return;
    if (!v) return gate.say();
    if (!open) return toast({ tone: 'info', title: `${v.tag.code} 已经结过账了` });
    if (block) return toast({ tone: 'error', title: block });
    if (leave === 'loading') return teamLeave.wait(payIds); // CX89：分账没取到不先按全额收，再取一次
    resetPay();
    // CX12：留下的几张按开始收款这一刻重新取一次全额
    if (stayIds.length > 0) void qc.invalidateQueries({ queryKey: STAY_QUOTES_KEY });
    setPaying(true);
    if (shiftReady.ready) window.setTimeout(() => autoFocusField(inputRef.current), 30); // 未开班时由备用金框接住输入，不能再抢回金额框
  };
  useCashierDeskResume({ selectedId, v, open, ticked: opened, paying, startPay, setRecordsId }); // 带着 resume 过来（cashierDeskResume.ts）
  const submit = async () => {
    if (paying && !awayPlan && preview.isFetching) return setPayNote(RECOUNT_NOTE);
    if (!ready || (!p && !awayPlan)) return void notifyOverPaid(paying ? pay.remaining : null, toast);
    // 核对清单里还要确认的（没上钟的钟单、找零特别大多半敲错了一位）：回车一项项确认，就写在核对清单里（SY 第二批，cashierDeskPreSettle.ts）
    const check = checks.find((c) => !c.ok);
    if (check) return void (check.key === 'unstarted' ? setUnstartedOk(check.mark) : setOkMarks((m) => ({ ...m, [check.key]: check.mark })));
    // AW3：外出收预付收齐了锁牌（cashierDeskAway.ts 的 pay）
    if (awayPlan) return void ((await away.pay(awayPlan, pay.payments(), { change, overScan: pay.overScan, askPins: member.askPins })) && (setPaying(false), setPayText('')));
    if (leavePlan)
      return void (
        (await teamLeave.pay(leavePlan, pay.payments(), { change, overScan: pay.overScan, stays: stayIds.length, askPins: member.askPins })) && (setPaying(false), setPayText(''), setRemaining([]))
      ); // CX89：收齐了办离场（cashierDeskTeamLeave.tsx 的 pay）
    if (!p) return;
    const tagCodes = p.visits.map((x) => x.tagCode);
    const payments = pay.payments();
    // 多出的预付怎么退（DL3 原路退回填参考号、CX13 别人付的现金写退给了谁）：出核对清单之前已经问过，这里拿那次的答案（SY 第二批）
    const offsetBy = new Map<string, number>(payments.flatMap((x) => ('depositNo' in x && typeof x.depositNo === 'string' ? [[x.depositNo, x.amount] as [string, number]] : [])));
    const depositReturns = await deposit.ask();
    if (depositReturns === null) return;
    const stayBody = stays.body;
    const oneStep = oneStepCheckouts(p);
    const stayLines = stays.lines.flatMap((l) => (l.amount && l.amount > 0 ? [{ tagCode: l.tagCode, amount: l.amount }] : []));
    const expectedTotal = total! + pay.serviceFee.amount;
    const snapshot = { visitIds, expectedTotal, change, offsetBy, deposits: p.deposits, stayLines, mates, stayIds };
    // CX61：储值那几笔先请客人输消费密码（掩码）；密码只随这一次发出，不存进待确认记录
    const pins = await member.askPins(payments);
    if (!pins) return void toast({ tone: 'info', title: '储值没核对好，先不结', body: '换别的收款方式，或请客人亮会员码、输消费密码再结' });
    const build = (key: string) => ({
      url: '/api/frontdesk/checkouts',
      body: {
        clientKey: key,
        visitIds,
        tickets: [],
        expectedTotal, // 含这次的服务费（CX03 按收款里的优惠算，服务端同样算、对不上拒绝）
        payments,
        ...(pay.conflictGrant ? { payConflictGrantId: pay.conflictGrant } : {}), // BK5：经理授权先不用别处收的钱
        ...(pay.overScan > 0 ? { scanRefund: pay.overScan } : {}), // CX52：多扫的结账时原路退回（服务端核对同一个数）
        ...(p.lineDiscountAmount !== undefined ? { expectedLineDiscount: p.lineDiscountAmount } : {}),
        ...(giftOff ? { massageGift: false } : {}), // AY7：点了「不用按摩礼遇」
        note: payByNote(payByMap, codeOf, visitIds),
        ...(waitingNos.length ? { confirmUnstarted: waitingNos } : {}),
        ...(stayBody.length ? { stays: stayBody } : {}),
        ...oneStep.body, // 5e-4a：客房一起退房、轰趴房一起结束（服务端按此刻重算、对不上拒绝）
        ...depositReturns,
        ...backfillBody(backfill),
      },
      tagCodes,
      summary: `${oneStep.summary}结账 ${tagCodes.length} 张（${pay.methods.join(' + ') || '免收'}）${stayLines.length ? `，替 ${stayLines.map((l) => l.tagCode).join('、')} 先付 ${formatYuan(stayLines.reduce((n, l) => n + l.amount, 0))}` : ''}${backfillSummary(backfill)}`,
      amount: pay.due!,
      visitIds,
      transient: withPins(pins),
    });
    const detail = await op.submit((key) => {
      const request = build(key);
      submitted.current = { key, body: JSON.stringify(request.body), snapshot };
      return request;
    });
    if (detail) finish(detail, snapshot);
  };
  const finish = (detail: CheckoutDetail, direct?: CheckoutSnapshot) => {
    const saved = submitted.current;
    const pending = op.pending;
    const source = direct ?? (saved && pending?.key === saved.key && JSON.stringify(pending.body) === saved.body ? saved.snapshot : null);
    const done = checkoutCompletion(detail, source);
    if (saved?.snapshot === source) submitted.current = null;
    setCompleted(done);
    if (done.stayIds.length) setPicks({ key: teamKey, map: { ...pickMap, ...Object.fromEntries(done.stayIds.map((id) => [id, 'skip' as const])) } });
    markSettled(detail);
    setRemaining(remainingAfter(mates, done.ids));
    setPaying(false);
    setPayText('');
    inputRef.current?.blur();
  };
  useSettledRefresh(result, refresh); // 结清以后再刷新手牌、扫码入账提醒、历史账单（cashierDeskSettle.ts）
  /** 换一组以前：勾选、并单、减免、券、次卡都清掉（下一位、放下这组共用） */
  const clearGroup = () => {
    setPicks({ key: '', map: {} });
    setExtra({ key: '', tags: [] });
    perks.clear();
    setCardUses({ key: '', uses: {} });
    setGiftOffFor('');
  };
  /** 下一位（I06）：同组还有没结的就接着结它们（默认全勾），整组结完才回到敲牌号；to = 点了左栏的哪一张 */
  const nextGuest = (to?: number) => {
    const next = to ?? remaining[0]?.visitId ?? null;
    setCompleted(null);
    teamLeave.clearDone();
    away.clearDone();
    setRemaining([]);
    clearGroup(); // 勾选原来漏清：重开同组时上一次没勾的还记着，剩下的手牌默认不勾
    setUnstartedOk('');
    select(next);
    if (next) setTab('lines');
    autoFocusField(inputRef.current);
  };
  /** 全选 / 全不选（I06，Ctrl+A 在两者之间切）：代付的跟着付钱的那张走 */
  const checkAll = (on: boolean) => {
    if (op.locked || mates.length < 2) return;
    if (!leavePay()) return;
    setPicks({ key: teamKey, map: chooseAll(mates, payByMap, on ? 'leave' : 'skip') });
  };
  function printPrebill(x: VisitDetail) {
    if (!openPrebill(x)) toast({ tone: 'error', title: '打印窗口被浏览器拦下了', body: '请在地址栏右侧允许本站弹出窗口，再按一次' });
  }
  const { cmdMatches, setCmdCur, cmdPick } = useCmdSearch(cmd); // 「/」敲命令（cashierDeskQuickbar.ts）
  /**
   * 命令栏直接加项目（照 demo，需求方 2026-11-30 定）：打开手牌后敲的是纯字母或汉字就当项目搜，带数字的照旧当牌号。
   * 只有不用选技师、只有一个价格档的项目能直接加；别的进补单台。算「补单」：只记账、不出厨房单（店主 2026-12-20 收银台分下单、补单两个入口，
   * 直接敲的照原来的补单，提示里写明；要后厨现做的用「下单」）。
   */
  const [itemQ, setItemQ] = useState('');
  const [itemCur, setItemCur] = useState(0);
  const catalog = useCatalog();
  const itemWord = normalizeQuery(itemQ);
  const itemMatches = useMemo(() => {
    if (!itemQ.trim()) return [];
    const raw = itemQ.trim().toLowerCase();
    return (catalog.data?.items ?? []).filter((i) => i.active && (i.name.toLowerCase().includes(raw) || (!!itemWord && pinyinInitials(i.name).startsWith(itemWord)))).slice(0, 8);
  }, [itemQ, itemWord, catalog.data]);
  const itemPick = itemMatches[Math.min(itemCur, Math.max(0, itemMatches.length - 1))];
  const chargeOp = useVisitOp('bill_post', selectedId, session.staff.displayName, '没加上');
  const addItem = async (i: ServiceItem) => {
    if (!v || !open) return;
    setItemQ('');
    setItemCur(0);
    if (i.gender && i.gender !== v.zone) return toast({ tone: 'error', title: `「${i.name}」仅限${ZONE_LABELS[i.gender].title}` });
    if (!itemDirect(i)) {
      toast({ tone: 'info', title: `「${i.name}」要选${i.technicianRequired ? '技师' : '规格'}`, body: '在补单台里选（只记账、不出单）；要后厨现做、进钟房的请用「下单」' });
      if (!leavePay()) return;
      goTab('lines');
      return setSupplement('supplement');
    }
    // 补录纸质单开着：按纸质单上的时间挂（同补单台）；单号、时间没填好先不挂
    if (backfill.state.active && !backfill.request) return toast({ tone: 'error', title: `补录信息没填好：${backfill.problem ?? ''}`, body: '在顶上的补录条里填好再加' });
    const done = await chargeOp.submit((key) => ({
      url: `/api/frontdesk/visits/${v.id}/charges`,
      body: { clientKey: key, lines: [{ itemId: i.id, quantity: 1, tier: i.prices[0]?.tier }], customLines: [], expectedTotal: i.price, noKitchen: true, ...backfillBody(backfill) },
      tagCodes: [v.tag.code],
      summary: `补单：${i.name} ×1${backfillSummary(backfill)}`,
      amount: i.price,
    }));
    if (done) {
      refreshTeam([v.id]);
      toast({ tone: 'success', title: `补单：${i.name} 加到 ${v.tag.code}`, body: `${formatYuan(i.price)} · 只记账，不出单` });
    }
  };
  const { barEdit, setBarEdit, pinned, savePinned, barCmds, moreCmds, movePinned } = useQuickbar(); // F10 布局（cashierDeskQuickbar.ts）
  /** 单项操作类的命令（打折、赠送、改价、退项）：落在选中的那一行上 */
  const lineCmd = (start: LineOp) => {
    if (!v || !open) return v ? toast({ tone: 'info', title: `${v.tag.code} 已经结过账了` }) : gate.say();
    if (paying) return toast({ tone: 'info', title: '正在收款', body: '先按 Esc 退回账单再改明细' });
    if (ticketSel) return start === 'void' ? toast({ tone: 'info', title: TICKET_GUARD, body: '要免票或换票种：在门票这一行按 →（改票种）' }) : void cmdTicket(v); // 8.3.32：门票打折、赠送、改价走门票的那一问
    if (!can('frontdesk.operate') || !curLine) return toast({ tone: 'info', title: '这张手牌没有可以操作的项目' });
    goTab('lines');
    setSupplement(null);
    setLineOp({ id: curLine.id, start });
  };
  const runCmd = (id: string) => {
    void (setCmd(''), setQ(''), setMoreOpen(false));
    if (!document.querySelector('[data-line-op="busy"]')) setLineOp(null); // 去办别的就把单项操作收起来：等问句出来的那一下，敲的数字也不进它（试营业前排查，2026-12-31）
    const c = CMDS.find((x) => x.id === id);
    if (!c) return;
    if (id === 'layout') {
      setBarEdit((x) => !x);
      return setMoreOpen(true);
    }
    if (id === 'history') return goTab('hist');
    if (id === 'handover' || id === 'tables') return navigate(id === 'tables' ? '/crm/dining/tables' : '/crm/shift');
    if (id === 'risk') {
      away.showRisk(true);
      setLookup(null);
      return select(null);
    }
    // 结账记录：柚子的结账记录列表（换营业日、搜单、当天汇总、退款单），同旧版工具栏的「结账记录」；不用先打开手牌
    if (id === 'records') return setRecordsId(0);
    if (id === 'find') return setFinding(true);
    if (id === 'trial' || id === 'checks' || id === 'keys') return setTool(id); // keys：快捷键表（CX59 G5）
    // 断网补录（原「补录纸质单」，同旧版收银台工具栏的开关）：开着时补单、加项目、结账按纸质单上的时间登记
    if (id === 'backfill') {
      if (!can('frontdesk.backfill')) return toast({ tone: 'error', title: '这个账号不能用「断网补录」', body: '要值班经理及以上' });
      return backfill.setState({ active: !backfill.state.active, slipNo: '', at: '' });
    }
    if (id === 'gift' && !can('gift.issue')) return toast({ tone: 'error', title: '这个账号没有发放签赠的权限' });
    const stop = checkoutCmdStop(id, can);
    if (stop) return toast({ tone: 'error', ...stop });
    if (away.run(id)) return; // 外出清单、取消超时提醒（cashierDeskAway.ts）
    if (!v) return gate.say();
    if (id === 'undo') return goTab('trail');
    if (id === 'print') return void (open ? billLock.printCmd(payMates) : printPrebill(v)); // F9 打单：先问打单并锁账、只打不锁、只锁不打（XD8）
    if (id === 'unlock') return void billLock.unlock(payMates);
    if (!open) return toast({ tone: 'info', title: `${v.tag.code} 已经结过账了` }); // 排在打折、赠送、改价、退项前面：结过账的这几样也说这一句（#976）
    if (PERK_CMDS.has(id) && !leaveForPerk({ paying, locked: op.locked, scanWaiting, uncertain: !!scan.uncertain, rows: pay.rows, leavePay, say: toast }, c.name)) return; // SY5：收款中先退回账单再办
    if (id === 'discount') return void cmdDiscount();
    if (id === 'comp') return lineCmd('free');
    if (id === 'price') return lineCmd('price');
    if (id === 'void') return lineCmd('void');
    if (op.locked && LOCKED_CMDS.has(id)) return toast({ tone: 'error', title: '先查回，不要再收钱', body: '这一单结账结果待确认：按回车进收款，在「结果待确认」里查回或确认作废' }); // CX47
    if (id === 'checkout') return payKey();
    if (id === 'gift') {
      if (!giftMember) return toast({ tone: 'info', title: `${v.tag.code} 上没有会员`, body: '签赠只发给会员：先按 F1 把会员记到手牌上' });
      return setGiftDlg(true);
    }
    // 只结这张 / 团员结账（CX89）：只勾上开着的这张，按回车照普通买单收；主手牌另问负责人先走、登记预授权（CX23，cashierDeskTeamLeave.tsx）
    const onlyThis = () => setSkip({ key: teamKey, ids: mates.filter((m) => m.visitId !== v.id).map((m) => m.visitId) });
    if (id === 'single') return mates.find((m) => m.visitId === v.id)?.master ? void teamLeave.start(v, onlyThis) : onlyThis();
    if (id === 'leave') return void (ticks.leave ? payKey() : teamLeave.start(v, onlyThis));
    if (id === 'add' || id === 'order') {
      if (!leavePay()) return;
      goTab('lines');
      return setSupplement(id === 'order' ? 'order' : 'supplement');
    }
    if (id === 'remove') return void cmdRemove(v);
    if (id === 'round') return cmdRound();
    if (id === 'note') return void cmdNote(v);
    if (id === 'ticket') return void cmdTicket(v);
    if (id === 'move') return void cmdMove(v);
    if (id === 'proxy') return void member.cmdProxy(v);
    if (id === 'merge') return void cmdMerge();
    if (id === 'reduce') return void cmdReduce();
    if (id === 'member') return void member.cmdMember(v);
    if (id === 'deposit') return void cmdDeposit(v);
    if (id === 'prepay') return void cmdPrepay(v);
    if (id === 'stay') {
      // QY5（店主 2026-12-11）：与 ⇧空格 一样只标记，不再当场弹整组的全额预付（那是 8.3.77 简化版的做法）
      const was = choiceFor(v.id);
      if (!toggleStay(v.id)) return;
      return was === 'stay'
        ? toast({ tone: 'info', title: `${v.tag.code} 改回「这次不管」`, body: '这次不收它的钱' })
        : toast({ tone: 'info', title: `${v.tag.code} 标成「买单不离场」`, body: '按 F12 和离场的一起收齐，人留下；⇧空格 也能标、能改回' });
    }
    if (id === 'refund') return void cmdRefundDeposit(v);
    if (id === 'coupon') return void groupBuy.add();
    if (id === 'swap') return void cmdSwap(v);
    if (id === 'away') return void cmdAway(v);
    if (id === 'benefit') return void cmdBenefit();
    if (id === 'complain') return void cmdTagNote(v, '客诉');
    if (id === 'care') return void cmdTagNote(v, '关照');
  };
  /** 就地问一句时数字键选第几项：等一下再选，又来了别的键就作废（读卡器打的卡号里的数字不能当成选项；在 cashierDeskCard.ts） */
  const askPick = useAskPick();
  const askFocus = useLaterFocus(inputRef);
  const askFor = (a: Omit<Ask, 'resolve'>) =>
    new Promise<string | null>((resolve) => {
      askPick.current?.cancel();
      setAskCur(0);
      setAskText('');
      setAsk({ ...a, resolve });
      askFocus.later();
    });
  useBackfillGuard({ backfill, teamKey, result, askFor, toast }); // 补录条结完自动关、换组问一句（CX44，cashierDeskBackfill.ts）
  const askDone = (value: string | null) => {
    askPick.current?.cancel();
    const a = ask;
    setAsk(null);
    setAskText('');
    askFocus.drop();
    a?.resolve(value);
  };
  /** 回车：敲了字就用敲的；没敲就用选中的那一项 */
  const askEnter = () => {
    if (!ask) return;
    const t = askText.trim();
    if (t) return askTooShort(ask, t) ? toast({ tone: 'error', title: ask.tooShort!, body: '接着敲就行' }) : askDone(t);
    const o = ask.options?.[askCur];
    if (o) askDone(o.value);
    else if (ask.fallback !== undefined) askDone(ask.fallback);
  };
  const refreshTeam = (ids: number[]) => {
    refresh([...new Set([...mates.map((m) => m.visitId), ...ids])]);
    void preview.refetch();
  };
  // 结账锁单（8.3.27 I04）：F9 打单（问打单并锁账、只打不锁、只锁不打，XD8）、解锁；按这次勾了结的几张（cashierDeskBillLock.tsx）
  const billLock = useBillLock({ v, open, mates, staffName: session.staff.displayName, askFor, refreshTeam, canLock: can('frontdesk.checkout') });
  const adjustPerkBase = perkCoupon && perkCoupon.stackable ? (perkCoupon.coveredBaseCents ?? 0) : !perkCoupon && !countCard && autoDiscount?.stackable ? autoDiscount.base : 0;
  const adjustBase = p?.discountBase !== undefined ? Math.max(0, p.discountBase - adjustPerkBase) : due !== null ? Math.max(0, due - adjustPerkBase) : null;
  const adjust = useBillAdjust({ v, p, visitIds, base: adjustBase, active: activeReduce, askFor, refreshTeam });
  const groupBuy = useGroupBuy({ v, p, askFor, refreshTeam }); // F11 团购券登记、撤掉（8.3.34 I19）
  const teamLeave = useTeamLeave({ v, askFor, refreshTeam, depositOp, maxCents: board.data?.rules.tagDepositMaxCents });
  // 会员（CX60–CX66）与代付（CX49）：F1、F7、抬头的两个按钮、问消费密码（cashierDeskMember.tsx）
  const member = useCashierMember({ v, mates, payByMap, codeOf, askFor, refreshTeam, setNewCard, canCreate: can('member.write') });
  // 结账（回车、按钮、命令）：只勾了团员的办团员离场（1205-11、CX78 看勾选不看焦点，cashierDeskTeamLeave.tsx，团队先离场 8.3.39 I09 也在那里）；补录纸质单、加了别组手牌的照常收款；
  // 结账结果待确认时直接进收款去查回，不收预付、不问离场（payRoute，#332）
  const payKey = () => {
    if (awayRequest.pending() || ask) return;
    const route = v ? payRoute({ locked: op.locked, open, backfill: backfill.state.active, merged: mates.some((m) => m.merged), stayOnly: payIds.length === 0 && stayIds.length > 0 }) : 'pay';
    if (v && !op.locked && !backfill.state.active && pbl.route) return void pbl.submit(); // 代付离场：不收钱（结账结果待确认时照常进收款去查回）
    // CX11：只有「买单不离场」、没有离场的：按那几张此刻的全额收预付（在焦点那张上收，几张的按张拆开记）
    if (v && route === 'stay') {
      if (!stayIds.includes(v.id)) return toast({ tone: 'info', title: '把焦点移到买单不离场的那张再按 F12', body: '按 Tab 换到标了「买单不离场」的手牌' });
      return void cmdPrepay(
        v,
        true,
        stayIds.filter((id) => id !== v.id),
      );
    }
    return startPay(); // CX89：只勾了团员的也直接收款（只收本人应付），不再先问一句
  };
  const payMates = mates.filter((m) => payIds.includes(m.visitId));
  /** 这一笔收多少：输入框里敲了就按敲的（不超过还差的），没敲就是还差的全部 */
  const payRemain = Math.max(0, pay.remaining ?? 0);
  const payTyped = payText.trim() ? parseYuan(payText) : null;
  const payIdx = payMs.resolve(payM);
  const payMethod = payMs.list[payIdx]!;
  const payThis = payTyped === null ? payRemain : Math.min(payTyped, payRemain);
  // 普通结账、团员离场和外出都按回车实际能扣的数显示，包括余额、额度和外出只付自己一张的限制。
  const cardNow = payMethod.id === 'wallet' && payMembers ? walletPick({ members: payMembers, rows: pay.rows, rowCents: pay.rowCents, remaining: payRemain, typed: payTyped }) : null;
  const settle = useSettleReview(paying && payRemain <= 0);
  // 扫码支付那一组（扫到付款码、到账、查回、撤销这次扫码、等客人输密码时每 3 秒查一次）在 cashierDeskActions.ts
  // AW3：外出收预付扫的码记在要锁的这几张上
  // 防并发 BK4：一起收的买单不离场的几张也写上，别处不能同时收它们的
  const payFor = { visitIds: awayPay.visitIds ?? visitIds, alsoVisitIds: awayPlan || leavePlan ? [] : stays.body.map((x) => x.visitId) };
  const deskPay = { qc, toast, pay, payRemain, autoSubmit, setPayStep, setPayText, visitIds: scopeVisits(payFor) };
  const { scan, setScan, scanWaiting: scanBusy, scanCharge, scanLookup, scanCancel } = useCashierDeskScan(deskPay);
  // 推单到 POS 刷卡（docs/ALLINPAY.md 第 7 节）：推单刷的卡不能替买单不离场的先付，金额先留出他们还没收到的那份
  const posPush = useCashierDeskPos({ ...deskPay, payStep, stayShort: stayShortCents(stays.total, pay.rows, pay.rowCents), on: !awayPlan && !leavePlan && !backfill.state.active });
  const scanWaiting = scanBusy || posPush.waiting; // 扫码、推单还没结果时：不换方式、不退出收款
  // 收款中按 Esc：结清汇总 / 等扫码 / 离开收款；还有亲手登记的钱先问一句、不丢（前台体验 01，cashierDeskHeld.tsx）
  const payEsc = payEscOf({ op, settle, setShowRows, payStep, setPayStep, scanWaiting, scan, autoSubmit, setPayText, pay, payRemain, leavePay, setPaying, inputRef, askFor, toast });
  // 通道变成没开时退回能用的收款方式（换走了扫码支付的，第一次回车先确认：payHold）；收款时 ⌥数字 选第几种收款方式、不跳页（cashierDeskActions.ts）
  const more = usePayMore({ paying, away: !!awayPlan, leave: !!leavePlan, due, pay, askFor, setShowRows, note: setPayNote, teamKey }); // ⌥0 更多方式（SY2）
  const keyArgs = { paying, methods: payMs, payM, setPayM, payStep, setPayStep, setPayText, scanOn, scanWaiting, busy: op.busy, locked: op.locked, ask, askPick, toast };
  const { payHold } = useCashierDeskPayKeys({ ...keyArgs, note: setPayNote, reviewing: settle.reviewing, onMore: more.onKey }); // 提示写在按钮上方；核对时不换方式；⌥0 更多方式
  const arrived = askArrived({ askFor, note: setPayNote, inputRef }); // CX48：没到账写在等待卡里
  const onAccount = useOnAccountPay({ paying, askFor, pay, note: setPayNote, setPayText, setShowRows, autoSubmit, teamKey });
  const say = (t: { tone: string; title: string; body?: string }) => setPayNote({ tone: t.tone === 'error' ? 'error' : 'info', title: t.title, body: t.body }); // 收款时的提示写在结账区（SY1）
  const deposit = useDepositAnswer({ on: paying && !!p && !awayPlan && !leavePlan, deposits: p?.deposits, rows: pay.rows, cents: pay.rowCents, askFor, say }); // 多出的押金、预付核对前问
  const openReview = () => void deposit.ask().then((r) => r && settle.open()); // 问完才出核对清单，答案写进清单（SY 第二批）
  const payGo = () => {
    if (!paying || op.locked) return;
    setPayNote(null);
    if (shiftReady.checkMessage) return toast({ tone: 'error', title: shiftReady.checkMessage, body: '请在收款区核对班次' });
    if (!shiftReady.ready) return toast({ tone: 'error', title: '还没开班', body: '在中间先开班，开完接着收' });
    if (payStep) {
      const code = payText.trim().replace(/\s/g, '');
      // 等着扫付款码的时候客人亮的是会员码：改用会员储值收（付款码以 1、2、6 开头，会员码以 8、9 开头，不会认错）
      if (payStep.kind === 'scan' && !scanWaiting && !scan.uncertain && !scan.tx && payByMemberCode(code)) return;
      if (payStep.kind === 'scan' && scan.uncertain) return void scanLookup();
      if (payStep.kind === 'scan' && scan.tx) return setScan((x) => ({ ...x, pollUntil: Date.now() + 60_000 }));
      if (payStep.kind === 'scan' && scanOn) return void scanCharge(code, payStep.amount);
      if (posPush.onEnter(payStep, code)) return; // POS机：空着回车推单、等 POS、没结果的查回；输了参考号照旧往下记
      // 通道没开时不进「等待扫码」、也不把扫到的码记成一笔（需求方 2026-12-01「修」：原来记一笔微信 / 支付宝不扣钱，容易漏收）
      if (payStep.kind === 'scan') {
        setPayStep(null);
        setPayText('');
        return toast({ tone: 'error', title: '扫码通道没开，这一笔没有收', body: payMs.scanOff ?? undefined });
      }
      // 2026-12-04 收银需求 01 原定至少 6 位；前台体验 2026-12-15 第 08 项（规则 CRMZ2）改成 4–32 位，与服务端一致，到账确认照旧。1205-16（店主 2026-12-05）：第三方支付的交易号必填；
      // 收银台改版 CX73（店主 2026-12-07）：POS 机的参考号、手工登记的微信 / 支付宝的单号也必填，空着回车不记、不结账（每天导出对账）；
      // 微信、支付宝的完整单号 28–32 位，最多放到 32 位（服务端认 4–32 位，@shared/checkout 的 POS_REF_PATTERN）
      if (!code && payStep.refRequired)
        return setPayNote({ tone: 'error', title: `先输${payStep.label}的交易号`, body: '照 POS 小票或支付凭证上的参考号 / 交易号输（4–32 位字母数字），输完再按 Enter' });
      if (code && !isPosRef(code)) return setPayNote({ tone: 'error', title: '交易号要 4–32 位字母数字', body: '照 POS 小票或支付凭证上的输' }); // 写在等待卡里（SY 第二批）
      // 参考号栏只放参考号本身（原来写成「星POS 123456」，收款明细的校验只认 4–20 位字母数字、当天查重也按原样比，带了名字就结不了账）
      const step = payStep;
      return arrived(
        step.label,
        step.amount,
        () => {
          pay.addPreset(step.method ?? 'bank_card', step.amount, { ref: code.toUpperCase(), via: step.label, orig: step.amount, collected: true });
          autoSubmit.current = step.amount >= payRemain;
          setPayStep(null);
          setPayText('');
        },
        code.toUpperCase(),
      );
    }
    if (pay.remaining === null) return setPayNote({ tone: 'info', title: '应收还没取到', body: '稍等一下再按回车' }); // 原来照 ¥0 记一笔、问「挂账 ¥0.00」
    if (payByMemberCode(payText)) return;
    // 2026-12-04 收银需求 08：应收 ¥0（全赠送、全退）不用再选方式、不加一笔 ¥0 的现金（原来加了以后「请填写金额」结不了），回车直接结
    // 收齐了：先出结清汇总，停一下再按回车才结清（CX41）
    if (payRemain <= 0 && (pay.rows.length > 0 || (payDue === 0 && pay.remaining === 0)))
      return payFixOf(pay, setPayNote, () => setShowRows(true)) ? undefined : settle.reviewing ? void (settle.ripe && submit()) : openReview(); // SY5：没授权的就地请授权
    if (payHold(payText)) return;
    if (payText.trim() && (payTyped === null || payTyped <= 0)) return toast({ tone: 'error', title: '金额没看懂', body: '只输数字，例如 100 或 99.5' });
    const m = payMethod.id;
    const off = payMs.offOf(payMethod);
    if (off) return toast({ tone: 'error', title: `「${payMethod.label}」现在不能用`, body: off });
    if (m === 'cash') {
      pay.addPreset('cash', payThis, { via: payMethod.label, orig: payThis, ...(payTyped !== null && payTyped > payRemain ? { tendered: centsToInput(payTyped) } : {}) });
      autoSubmit.current = payThis >= payRemain;
    } else if (m === 'hkd') {
      if (payTyped === null) return toast({ tone: 'info', title: '先敲客人给的港元', body: '按后台的汇率折成人民币，多的找零' });
      const x = cashChange({ tendered: centsToInput(payTyped), hkd: true }, payRemain, cashRules.hkdRatePpm);
      if (!x) return toast({ tone: 'error', title: '后台还没设港元汇率', body: '设好汇率才能收港元' });
      const amount = Math.min(x.worth, payRemain);
      pay.addPreset('cash', amount, { hkd: true, tendered: centsToInput(payTyped) });
      autoSubmit.current = amount >= payRemain;
    } else if (m === 'scan' || m === 'pos1' || m === 'pos2') {
      setPayStep({ kind: m === 'scan' ? 'scan' : 'pos', label: payMethod.label, amount: payThis, ...(m === 'scan' ? {} : { refRequired: true, push: m === 'pos1' && posPush.usable }) });
      setPayText('');
      if (m === 'scan') setScan({ busy: false, error: null, tx: null, uncertain: scanOn ? loadPending() : null, pollUntil: 0 });
      return;
    } else if (m === 'wechat' || m === 'alipay') {
      // 通道没开（或出了故障，CX74）时用收款机或扫码牌收：先输支付单号（CX73 必填），到账确认以后登记一笔
      setPayStep({ kind: 'pos', label: payMethod.label, amount: payThis, refRequired: true, method: m });
      setPayText('');
      return;
    } else if (m === 'wallet') return payWallet(payTyped);
    else return void onAccount(payThis, payRemain, payMethod.label); // 挂账：结账区里问协议单位、签单人，问完才记（SY 第二批，cashierDeskOnAccount.ts）
    setPayText('');
  };
  const seedP = leavePlan || awayPlan ? undefined : seedPreviewOf(preview, payIds);
  const dueChange = usePayFollow({
    ...keyArgs, // 自动带的几笔（抵扣、减免、团购券）；收款中账单在别处变了跟着换，应收变了写在结账区（cashierDeskDue.ts）
    p: seedP,
    due,
    staged: { reduce: activeReduce, waive: activeWaive, kept, perkCoupon, coupons: activeCoupons, autoDiscount, countCard },
    pay,
    shown: awayPlan || leavePlan ? payDue : dueWatched === null ? null : dueWatched + stays.total,
    fetching: preview.isFetching || stays.fetching,
    hold: scanWaiting || op.busy || op.locked,
    checking: perks.checking,
    stop: () => {
      autoSubmit.current = false;
      settle.close();
      setShowRows(true);
    },
  });
  const held = usePayHeld({ teamKey, paying, ready: !!(leavePlan || awayPlan) || (!!seedP && due !== null && !perks.checking), pay, toast, store: heldStore }); // 登记过的收款跟着这张单，排在自动带的几笔后面带回来
  useSettleAuto(openReview, { autoSubmit, paying, remaining: pay.remaining, ready: ready && !op.busy }); // 这一笔收完正好收齐：先出结清汇总（CX41）
  /** 放下这一组（这次不买单）：滴过的手牌、勾选、并单、减免、券都清掉，回到敲牌号开始（代付存在服务端，CX49，不清） */
  const dropGroup = () => {
    const codes = mates.map((m) => m.tagCode).join('、');
    setDropArmed(false);
    // 收款中也点得到：按离开收款的规矩先退出来，不然停在收款步、接着敲的牌号变成金额（试营业前排查，2026-12-31）
    if (scanWaiting) return payEsc();
    if (!leavePay()) return;
    if (paying) void (resetPay(), settle.close());
    clearGroup();
    setLineId(null);
    setLineOp(null);
    setQ('');
    setItemQ('');
    setCmd('');
    setSupplement(null);
    select(null);
    toast({ tone: 'success', title: '放下了这一组，这次不买单', body: codes ? `滴过的手牌（${codes}）都清掉了，账照旧挂在手牌上；可以接着滴下一批` : undefined });
  };
  /** 结账中又滴了一张牌：同组的切过去；不在这次结账里的在店手牌加进这次结账（只这一单一起结，不改同行分组；需求方 2026-12-01） */
  const addScanned = (t: BoardTag) => {
    setQ('');
    setCursor(0);
    if (!t.visit) return toast({ tone: 'error', title: `手牌 ${t.code} 不在店`, body: '没登记或已经结账' });
    const mate = mates.find((m) => m.visitId === t.visit!.id);
    if (mate?.merged) return toast({ tone: 'info', title: `手牌 ${t.code} 已经加进这次结账了` });
    if (mate) {
      setLineId(null);
      select(t.visit.id);
      return toast({ tone: 'info', title: `手牌 ${t.code} 已经在这次结账里`, body: '切到这张' });
    }
    if (op.locked) return toast({ tone: 'info', title: '这一单有结果待确认', body: '先处理完再加手牌' });
    const plan = addPlan(t, inStore, leftTeams, mates);
    const key = teamKey;
    if (!leavePay()) return;
    // 别组的牌先问一句再加（CX40：误滴了别组的牌会一起结，串单）；回车加入，Esc 不加
    void confirmMerge(
      askFor,
      plan.rows.map((r) => r.tagCode),
      plan.notice.body,
    ).then((ok) => {
      if (!ok) return toast({ tone: 'info', title: `没有加 ${t.code}`, body: '这次结账照旧' });
      if (teamKeyRef.current !== key) return toast({ tone: 'info', title: `没有加 ${t.code}`, body: '已经换了一组，重新滴一次' });
      setExtra((x) => {
        const had = x.key === key ? x.tags : [];
        return { key, tags: [...had, ...plan.rows.filter((r) => !had.some((h) => h.visitId === r.visitId))] };
      });
      markScanned(plan.rows.map((r) => r.visitId));
      inputRef.current?.blur();
      toast(plan.notice);
    });
  };
  /** 找客人选上一位：正在结一组时同滴牌（同组的切过去、别组的加进这次结账，不退出这一组），没在结账就打开这张手牌 */
  const pickGuest = (visitId: number) => {
    const t = tags.find((x) => x.visit?.id === visitId);
    if (!t) return toast({ tone: 'error', title: '这位客人已经不在店了', body: '页面正在刷新，再找一次' });
    if (v && open && !result) {
      goTab('lines');
      return addScanned(t);
    }
    openTag(t);
  };
  const openTag = (t: BoardTag) => {
    if (!leavePay()) return;
    setLookup(null);
    setRiskOnly(false);
    setQ('');
    setCursor(0);
    setCompleted(null);
    setSupplement(null);
    if (t.visit) select(t.visit.id);
    inputRef.current?.blur();
  };
  const topUp = useCashierTopUp({ askFor, toast, can, inStore, v, setNewCard, setRechargeId, refreshTeam, openTag });

  // 全页按键（照 demo）：敲字进命令栏；Tab 换手牌、空格勾 / 不勾；↑↓ 选明细行、→ 单项操作、Del 退项；
  // 回车 = 买单；收款时数字键加一笔、回车确认；Esc 一层层退（Ctrl+Z 去掉了，CX46）
  // 画出问题的同一轮就切换按键，避免已看见问题但回车仍由旧的账单处理。
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (composing(e)) return; // 输入法正在选字：回车是选字，不是开牌、收款（CX43）
      // 对话框、补单台、问一句开着时 F1–F12 也拦住：不刷新页面（F5）、不穿透到收银台（CX42）
      const fKey = /^F([1-9]|1[0-2])$/.test(e.key);
      if (fKey && (ask || document.querySelector('[role="dialog"], [data-add-desk]'))) {
        e.preventDefault();
        return toast({ tone: 'info', title: ask ? '先回答上面这一句' : '先关掉对话框', body: '回车确定、Esc 取消，再按 F 键' });
      }
      if (document.querySelector('[role="dialog"]')) return;
      if (e.key === 'Escape' && awayRequest.cancel()) return void e.preventDefault();
      if (e.key !== 'Escape' && dropArmed) setDropArmed(false);
      const desk = document.querySelector('[data-add-desk]');
      if (desk) {
        // 下单台、补单台开着：键都归它。只有焦点不在补单台里时，Esc 由页面来关（照 demo「Esc 一层层退」；原来这时按 Esc 没反应）
        if (e.key === 'Escape' && !(e.target instanceof Node && desk.contains(e.target))) {
          e.preventDefault();
          setSupplement(null);
        }
        return;
      }
      // 按住回车不放的连发不算（SY1：原来停够 0.6 秒，按住的那一下就把核对过的单结了）；读卡器、扫码枪的回车不是连发
      if (e.key === 'Enter' && e.repeat) return void e.preventDefault();
      // 正在问一句：焦点不在输入框也照样管用
      if (ask) {
        if (e.target === inputRef.current) return;
        const pick = askPick.current!;
        // 数字键等着选的时候：回车马上选；别的键作废（多半是读卡器在打卡号，回车时 deskCard 会把框恢复）
        if (e.key === 'Enter' && pick.flush()) {
          e.preventDefault();
          return;
        }
        pick.cancel();
        if (e.key === 'Escape') askDone(null);
        else if (e.key === 'Enter') askEnter();
        else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && ask.options?.length) setAskCur((c) => (c + (e.key === 'ArrowDown' ? 1 : ask.options!.length - 1)) % ask.options!.length);
        else if (/^[1-9]$/.test(e.key) && ask.options?.[Number(e.key) - 1] && !(askTakesText(ask) && askText)) {
          // 能敲字的那一句（权益扫券码……）数字照框里一样先进框（cashierDeskSearch）：原来焦点不在框里时扫，开头那个数字当成选项吞掉，框里少一位（SY5）
          const value = ask.options[Number(e.key) - 1]!.value;
          if (askTakesText(ask)) {
            inputRef.current?.focus();
            setAskText(e.key);
          }
          pick.schedule(() => askDone(value));
        } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
          inputRef.current?.focus();
          setAskText((t) => (t + e.key).slice(0, 200));
        } else return;
        e.preventDefault();
        return;
      }
      // F1–F12：照 demo 的键位（F9 打单、F12 结账……）
      if (/^F([1-9]|1[0-2])$/.test(e.key)) {
        const c = CMDS.find((x) => x.key === e.key);
        if (c) {
          e.preventDefault();
          runCmd(c.id);
        }
        return;
      }
      // 单项操作展开时按键归它（「全部功能」盖在上面时不归它，Esc 先关全部功能）
      if (!moreOpen && document.querySelector('[data-line-op]')) return;
      // 勾选框不算在打字：勾完手牌接着敲键盘照样管用
      const typing = isTypingTarget(e.target) && (e.target as HTMLInputElement).type !== 'checkbox';
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a' && !typing && (gate.opening || (v && open && mates.length > 1 && !paying && !result))) {
        e.preventDefault();
        if (gate.opening) gate.say();
        else checkAll(payIds.length < mates.length);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '?' && !paying && (!typing || (e.target === inputRef.current && !q && !cmd && !itemQ))) return void (e.preventDefault(), setTool('keys')); // 快捷键表（CX59 G5）
      if (e.key === 'Escape') {
        // 结账没收到结果：客人多要先接别人，也是按两次 Esc 放下（原来按了没反应）；正在提交的不理
        if (op.locked) return void (paying && !op.busy && (dropArmed ? dropGroup() : setDropArmed(true)));
        if (moreOpen) setMoreOpen(false);
        else if (histId) setHistId(null);
        else if (tab !== 'lines') goTab('lines');
        else if (paying) payEsc();
        else if (result || teamLeave.done || pbl.done || away.done) nextGuest();
        else if (!typing && selectedId) {
          // 结账中只有这一种退出方式：Esc 按两次（或左栏的「放下这组」）
          if (dropArmed) dropGroup();
          else setDropArmed(true); // 按了一次：左栏「放下这组」按钮上就地写「再按一次 Esc 放下这一组」（SY1）
        } else if (lookup) setLookup(null);
        else if (riskOnly || away.sideOpen) away.closeSide();
        return;
      }
      if (tab === 'hist') {
        if (typing || histId) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          setHistCur((c) => Math.max(0, Math.min(histRows.length - 1, c + (e.key === 'ArrowDown' ? 1 : -1))));
        } else if (e.key === 'Enter' && histRows[histCur]) {
          e.preventDefault();
          setHistId(histRows[histCur]!.id);
        }
        return;
      }
      if ((e.key === 'r' || e.key === 'R') && result && !typing) {
        e.preventDefault();
        void cmdUnreturned(result);
        return;
      }
      if (e.key === 'Enter' && (result || teamLeave.done || pbl.done || away.done) && !ask && (!typing || e.target === inputRef.current)) {
        e.preventDefault();
        nextGuest();
        return;
      }
      if (paying && tab === 'lines') {
        // 收款时：焦点不在输入框也照样管用——回车收这一笔，↑↓ 换方式，敲的字进左边输入框
        if (typing && !retryFromBackfill(e, op.state)) return;
        // 鼠标点了收款方式以后焦点停在那个按钮上：回车照样是收这一笔，不是再点一次那个按钮（2026-12-04 收银需求 01：原来点了「建行支付」
        // 「星POS」再按回车没反应）。只管收款方式与「记下交易号」这类确认按钮；别的按钮（「改金额」等）回车照它自己的（Codex 审查）
        const el = e.target as HTMLElement | null;
        if (e.key === 'Enter' && (el?.tagName !== 'BUTTON' || !!el.closest('[data-testid="pay-methods"], [data-pay-confirm]'))) {
          e.preventDefault();
          payGo();
        } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !payStep) {
          e.preventDefault();
          setPayM(payMs.step(payIdx, e.key === 'ArrowDown' ? 1 : -1));
        } else if (/^[0-9A-Za-z.]$/.test(e.key)) {
          e.preventDefault();
          inputRef.current?.focus();
          setPayText((t) => (t + e.key).slice(0, 40));
        }
        return;
      }
      const onBill = !typing || (e.key === 'Enter' && e.target === inputRef.current && !q && !cmd && tab === 'lines'); // 输入框空着按回车也算对着账按的
      if (onBill && gate.key(e)) return;
      if (typing && onBill && v && open) return void (e.preventDefault(), payKey());
      if (typing) return;
      if (e.key === '/') {
        e.preventDefault();
        inputRef.current?.focus();
        setQ('');
        setCmd('/');
      } else if (/^[0-9a-zA-Z]$/.test(e.key)) {
        e.preventDefault();
        inputRef.current?.focus();
        if (v && open && /^[a-zA-Z]$/.test(e.key) && !q) {
          setItemQ((x) => (x + e.key).slice(0, 20));
          setItemCur(0);
        } else {
          setItemQ('');
          setQ((x) => normalizeTagCode(x + e.key));
          setCursor(0);
        }
      } else if (e.key === 'Tab' && mates.length > 1 && v) {
        e.preventDefault();
        const i = mates.findIndex((m) => m.visitId === v.id);
        setLineId(null);
        focusMate(mates[(i + (e.shiftKey ? mates.length - 1 : 1)) % mates.length]!.visitId); // CX10：Tab 换焦点不算滴
      } else if (e.key === ' ' && e.shiftKey && v && open) {
        // 买单不离场（CX11）：标上，F12 / 回车和离场的一起收（原来当场收一笔的做法去掉）
        e.preventDefault();
        toggleStay(v.id);
      } else if (e.key === ' ' && v && mates.length > 1) {
        e.preventDefault();
        toggleMate(v.id);
      } else if (e.key === 'Enter' && tab === 'lines' && viewCheckout) {
        // 打开的是已结的手牌（从客房、房态带 ?v= 过来）：回车看这张结账单
        e.preventDefault();
        viewCheckout();
      } else if (tab !== 'lines' || !v || !open) {
        return;
      } else if (e.key === 'Enter') {
        e.preventDefault();
        payKey();
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && canEdit) {
        e.preventDefault();
        // 门票排在最上面（还没选票种的也有这一行，按 → 选），和明细一起用 ↑↓ 选
        const ids = [TICKET_LINE, ...activeLines.map((l) => l.id)];
        const i = Math.max(0, ids.indexOf(ticketSel ? TICKET_LINE : (curLine?.id ?? ids[0]!)));
        const next = ids[Math.max(0, Math.min(ids.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]!;
        setLineId(next);
        setLineOp(null);
        document.querySelector(`[data-testid="${next === TICKET_LINE ? 'line-ticket' : `line-${next}`}"]`)?.scrollIntoView({ block: 'nearest' });
      } else if ((e.key === 'ArrowRight' || e.key === 'Delete') && canEdit && ticketSel) {
        e.preventDefault();
        if (e.key === 'ArrowRight') void cmdTicket(v);
        else toast({ tone: 'info', title: TICKET_GUARD, body: '要免票或换票种：在门票这一行按 →（改票种）' });
      } else if ((e.key === 'ArrowRight' || e.key === 'Delete') && canEdit && curLine) {
        e.preventDefault();
        setLineOp({ id: curLine.id, start: e.key === 'Delete' ? 'void' : null });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const pending = pendingGuests(tags, board.data?.pendingLeft ?? [], now, guestRules); // 客人待处理（店主 2026-12-27）：和发卡台同一份、同一个数
  const stats = board.data?.stats;
  const activeLines = useMemo(() => (v ? v.lines.filter((l) => l.status === 'active') : []), [v]);
  const canEdit = !!open && can('frontdesk.operate') && !paying && !v?.billLock; // 锁单（8.3.27 I04）后明细不能再选中改
  const heldDeposits = useMemo(() => (v?.deposits ?? []).filter((d) => d.status === 'held'), [v]);
  /** 选中的是门票那一行（门票按票种和在店时长算，不是明细；照 demo 能选中，但不能单项打折、赠送、改价、退） */
  const ticketSel = lineId === TICKET_LINE && (!!v?.ticket || open);
  const curLine = ticketSel ? null : curLineOf(v?.lines ?? [], lineId); // 选中的那一行退掉了：选它后面的一行，不跳回第一行
  const pickLine = (id: number) => {
    setLineId(id);
    setLineOp(null);
  };
  const trail = useMemo(() => (v ? [...v.history].sort((a, b) => b.at.localeCompare(a.at)) : []), [v]);
  const today = useBusinessToday();
  const hist = useCheckouts(today, true, true);
  const histRows = useMemo(() => [...(hist.data ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [hist.data]);
  const histDetail = useCheckout(histId);
  const lookupInfo = useMemo(() => lookupInfoOf(lookup, tags, histRows), [lookup, tags, histRows]);
  const goTab = (k: MidTab) => {
    setLineOp(null);
    setHistId(null);
    setTab(k);
  };
  /** 打开的手牌已结账（同旧版账单上的「结账单」）：去历史账单里看那张结账单，能补打、退款 / 反结账 */
  const closedCheckout = v && !open ? v.checkout : null;
  const settledAway = () => (setPaying(false), setPayText(''), toast({ tone: 'info', title: '手牌已结账，勿重复收款', body: '请核对本单实收、找零和预付' }));
  useSettledElsewhere({ paying, closed: !!closedCheckout, locked: op.locked, phase: op.state.phase, leave: settledAway }); // 另一台先结了、顶部提醒先查到了（cashierDeskSettle.ts）
  const viewCheckout = closedCheckout
    ? () => {
        goTab('hist');
        setHistId(closedCheckout.id);
      }
    : null;
  const giftMember = v ? giftMemberOf(v) : null;
  // 找零：现金那一笔敲了「客人实给」就按它算（港元按后台汇率折），小票和结账区都写出来
  const cashRules = useCashRules();
  // 用会员储值收一笔；亮会员码结账第二批（LM12）：记这一笔之前就请客人亮码、没会员的扫码先挂上、结账区直接扫会员码（cashierDeskWalletPay.ts）
  const walletOn = { proofOn: cashRules.walletProof, backfill: backfill.state.active, away: !!awayPlan, leave: !!leavePlan, members: payMembers, canConsume: can('consume.create') };
  const walletNow = { fetching: preview.isFetching, pay, remaining: payRemain, methods: payMs };
  const walletAsk = { visit: v && open && !v.member && payIds.includes(v.id) ? v : null, askProof: member.askProof, attachToPay: member.attachToPay, recharge: topUp.allowed ? setRechargeId : null };
  const { payWallet, payByMemberCode } = useWalletPay({ ...walletOn, ...walletAsk, ...walletNow, autoSubmit, setPayText, setPayM, setPayStep, note: setPayNote, toast });
  const payScanned = (raw: string) => !op.locked && shiftReady.ready && pay.remaining !== null && !payStep && payByMemberCode(raw); // 收款中扫码盒扫到会员码（读卡那一层交过来的）
  const change = pay.rows.reduce((sum, r, i) => sum + (r.method === 'cash' && r.tendered.trim() ? (cashChange(r, pay.rowCents[i] ?? null, cashRules.hkdRatePpm)?.change ?? 0) : 0), 0);
  const checks = reviewChecksOf({ waitingNos, unstartedOk, plain: !leavePlan && !awayPlan, tables: awayPlan ? [] : p?.tables, change, due: pay.due ?? 0, bigLimit: cashRules.bigChangeCents, okMarks }); // 核对清单里还要确认的

  // 命令栏输入框：敲字与输入框里的按键（全页按键在上面那个 effect 里），在 cashierDeskSearch.ts
  const { onSearchChange, onSearchKeyDown } = deskSearchHandlers(
    { ask, askPick, askDone, askEnter, setAskText, setAskCur, paying, payStep, payMs, payIdx, setPayM, setPayText, payGo, payEsc },
    { cmd, setCmd, cmdMatches, setCmdCur, cmdPick, runCmd, itemQ, setItemQ, setItemCur, itemPick, itemMatches, addItem },
    { q, setQ, setCursor, matches, primary, inStore, board, histRows, v, open, result, addScanned, openTag, setLookup, setRiskOnly, goTab, toast, inputRef, navigate },
  );
  const field: DeskField = { inputRef, onChange: onSearchChange, onKeyDown: onSearchKeyDown, value: ask ? askText : paying ? payText : cmd || itemQ || q, ask, paying, payStep, payRemain, payMethod }; // 收款时画在结账区（SY 第二批）

  // 命令（cmdXxx，在 cashierDeskActions.ts）：每次渲染拿此刻的状态现做一份。放在最后调，是因为它要用的状态这时都声明完了
  const {
    cmdAway: requestAway,
    cmdPrepay,
    cmdBenefit,
    cmdTagNote,
    cmdSwap,
    cmdDeposit,
    cmdRefundDeposit,
    refundDeposit,
    cmdNote,
    cmdTicket: changeTicketType,
    cmdMove,
    cmdMerge,
    cmdDiscount,
    cmdRound,
    cmdRemove,
    cmdUnreturned,
    cmdReduce,
  } = cashierDeskCommands({
    qc,
    askFor,
    toast,
    refresh,
    refreshTeam,
    can,
    session,
    board,
    tags,
    inStore,
    mates,
    payIds,
    teamKey,
    preview,
    due,
    dueShown,
    dueNow: { serviceFee: staged.serviceFee, roundOff: staged.roundOff, offsets },
    activeReduce,
    perkCoupon,
    countCard,
    activeUses,
    extra,
    canEdit,
    paying,
    curLine,
    lineCmd,
    remarkTags,
    swapReasons,
    moveReasons,
    ticketTypes,
    backOp,
    awayOp,
    startAwayPay: awayPay.start,
    lockAwayOnly: (plan) => away.lockOnly(plan),
    swapOp,
    depositOp,
    refundOp,
    moveOp,
    setCardUses,
    perks,
    setReduce: adjust.setReduce,
    setExtra: (x: { key: string; tags: Mate[] }) => {
      setExtra(x);
      markScanned(x.tags.map((t) => t.visitId));
    },
    askPin: member.askPin,
    setSwapDlg,
    setTicketDlg,
    setMoveDlg,
    now,
    noteKey,
    remarkRemoveReasons,
    shiftReady,
  });
  const { cmd: cmdTicket, ...ticketCmd } = useTicketDowngrade({ v, changeType: changeTicketType, askFor, refreshTeam }); // 门票一键降档（8.3.31 I16）
  // 外出清单、几人一起外出、取消超时提醒、发卡台带来的外出（收银台改版 ⑤b CX30–CX37，cashierDeskAway.ts）
  const cmdAway = (visit: VisitDetail) => awayRequest.run(visit, requestAway);
  const away = useCashierDeskAway({
    v,
    open,
    tags,
    now,
    boardAt: board.dataUpdatedAt,
    askFor,
    toast,
    can,
    staffName: session.staff.displayName,
    refreshTeam,
    awayOp,
    cmdAway,
    want: { id: awayRequest.want, clear: awayRequest.clearWant, selectedId, ticked: opened, shiftLoading: shiftReady.loading, asking: !!ask },
    select,
    setRiskOnly,
  });
  // 认刷卡（滴牌 = 敲这个牌号回车）：在 cashierDeskCard.ts
  useCashierDeskCard({
    desk: { ask, board, v, open, result, histRows, mates, payIds, payByMap, codeOf, locked: op.locked, teamKey },
    gate: { payStep, swapDlg, ticketDlg, toolDlg: finding || giftDlg || moveDlg || roomDlg || !!tool, recordsId, paying, lineOp: !!lineOp, supplement: !!supplement && !!open },
    snap: { q, cmd, itemQ, askText, payText, cursor, itemCur },
    set: { setQ, setCmd, setItemQ, setAskText, setPayText, setCursor, setItemCur },
    act: { askDone, askPick, toast, refresh, nextGuest, setLookup, setRiskOnly, goTab, inputRef, setLineId, select, addScanned, openTag, payScanned },
  });

  // 侧栏的导航表里没有这一页（docs/FRONTLINE.md 第 5 节：新版先放新地址），门店外壳不会替它按权限拦，这里自己拦：规矩同外壳对旧版的（AppShell）
  if (!can('frontdesk.read')) return <Navigate to="/crm" replace />;
  return (
    <div className="flex h-full min-h-0 flex-col bg-paper" data-testid="cashier-desk">
      {/* 顶上一行：这一页是谁在收、现在店里多少人多少钱 */}
      <header className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-1 border-b border-line bg-paper-2 px-6 py-2.5">
        <h1 className="text-[16px] font-bold">收银台</h1>
        <span className="text-[12.5px] text-ink-3">
          {session.storeName} · 收银 {session.staff.displayName}
        </span>
        {stats && (
          <span className="text-[12.5px] text-ink-3" data-testid="desk-stats">
            在店 <b className="num text-ink">{stats.inStore}</b> · 同行 <b className="num text-ink">{stats.groups}</b> 组 · 未结合计{' '}
            <Money cents={stats.unsettledCents} className="font-semibold text-ink" />
          </span>
        )}
        <span className="ml-auto text-[12.5px] text-ink-3">
          <ShiftStatus state={shiftReady} showRetry={!paying} />
        </span>
        <TopUpButton topUp={topUp} />
      </header>

      {/* 班次跨营业日、补录纸质单条、扫码收了钱没入账、验过券没结账（都是柚子原来的部件） */}
      <CashierDeskBanners backfill={backfill} onPreauth={(p, a) => void teamLeave.preauthAct(p, a)} />
      {/* 这张手牌上没收到结果的操作（押金、锁牌外出、换牌、转项、加项目）：柚子现成的处理面板，处理完才能接着做同一种 */}
      <DeskPending
        items={[
          { name: '押金', op: depositOp },
          { name: '退押金', op: refundOp },
          { name: '锁牌外出', op: awayOp },
          { name: '解锁', op: backOp },
          { name: '换手牌', op: swapOp },
          { name: '转项', op: moveOp },
          { name: '加项目', op: chargeOp },
          ...billLock.pending,
          ...adjust.pending,
          ...ticketCmd.pending,
          ...teamLeave.pending,
          pbl.pending,
          ...groupBuy.pending,
          ...member.pending,
          ...away.pending,
        ]}
        hint={discountWaiting ? '有一笔赠送 / 打折 / 改价还没收到结果：在消费明细里选中那一行按 → 打开单项操作，在那里处理' : null}
        onResolved={(name) => {
          refresh(selectedId ? [selectedId] : []);
          toast({ tone: 'success', title: `「${name}」处理好了` });
        }}
      />
      {adjust.dialog ?? billLock.dialog ?? ticketCmd.dialog ?? groupBuy.node /* 当场授权框、验券框：同一时刻只会开一个 */}
      {member.node /* 消费密码、按手机号挂与撤下会员的授权（CX61–CX66） */}
      <main className="@container flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-4 overflow-y-auto p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
        {/* 左：团队手牌 · 本次结账 */}
        <CashierDeskTeam
          v={v}
          open={open}
          q={q}
          riskOnly={riskOnly}
          pending={pending}
          away={away}
          payIds={payIds}
          stayIds={stayIds}
          paying={paying}
          mates={mates}
          toggleMate={toggleMate}
          toast={toast}
          select={focusMate}
          opening={gate.opening}
          payByMap={payByMap}
          codeOf={codeOf}
          nowAmount={nowAmount}
          deposits={(skipIds.length > 0 ? allPreview.data : p)?.deposits}
          board={board}
          matches={matches}
          inStore={inStore}
          openTag={openTag}
          primary={primary}
          cursor={cursor}
          now={now}
          onDrop={dropGroup}
          dropArmed={dropArmed}
          checkAll={checkAll}
          remaining={result ? remaining : []}
          nextGuest={nextGuest}
        />

        {/* 中：照 demo——页签「消费明细 / 操作记录 / 历史账单」一直在；明细行能选、能就地做单项操作；收款时这一栏换成收款 */}
        <CashierDeskBill
          v={v}
          open={open}
          selectedId={selectedId}
          visit={visit}
          board={board}
          now={now}
          toast={toast}
          can={can}
          refresh={refresh}
          leaving={!!leave || !!teamLeave.done} // 收款中也是（原来收款时冒出「团队套餐：现在还不能结」，店主 12-14 验收）
          tab={tab}
          goTab={goTab}
          hist={hist}
          histRows={histRows}
          histCur={histCur}
          setHistCur={setHistCur}
          histId={histId}
          setHistId={setHistId}
          histDetail={histDetail}
          setRecordsId={setRecordsId}
          viewCheckout={viewCheckout}
          result={result}
          doneOffset={completed?.offset ?? 0}
          doneSplit={completed?.split}
          nextGuest={nextGuest}
          lookup={lookup}
          lookupInfo={lookupInfo}
          trail={trail}
          me={session.staff.id}
          undo={(u, t) => (u.target === 'line_discount' ? (goTab('lines'), setLineOp({ id: u.id, start: 'restore' })) : void (u.target === 'bill_adjustment' ? adjust : ticketCmd).revoke(u.id, t))}
          supplement={supplement}
          setSupplement={setSupplement}
          paying={paying}
          op={op}
          finish={finish}
          waitingNos={waitingNos}
          unstartedOk={unstartedOk}
          setUnstartedOk={setUnstartedOk}
          refreshTeam={refreshTeam}
          showRows={showRows}
          payFor={{ ...payFor, current: scan.tx?.id ?? posPush.pos.tx?.id, canPass: !awayPlan && !leavePlan }}
          pay={pay}
          backfill={backfill}
          preview={preview}
          p={p}
          payMembers={payMembers}
          walletHint={awayPlan ? AWAY_WALLET_HINT : undefined}
          visitIds={visitIds}
          total={total}
          due={due}
          mates={mates}
          teamKey={teamKey}
          canEdit={canEdit}
          activeLines={activeLines}
          curLine={curLine}
          pickLine={pickLine}
          ticketSel={ticketSel}
          onTicket={() => v && void cmdTicket(v)}
          lineOp={lineOp}
          setLineOp={setLineOp}
          lineKeys={{ picker: askPick.current!, asking: !!ask || moreOpen }}
          activeReduce={activeReduce}
          setReduce={adjust.setReduce}
          autoDiscount={autoDiscount}
          countCard={countCard}
          setCardUses={setCardUses}
          perkCoupon={perkCoupon}
          perks={perks}
          waiveShown={waiveShown}
          activeCoupons={couponsShown(activeCoupons, leavePlan)}
          removeCoupon={(c) => void groupBuy.remove(c)}
          heldDeposits={heldDeposits}
          refundOp={refundOp}
          refundDeposit={refundDeposit}
          payByMap={payByMap}
          setPayBy={member.applyPayBy}
          codeOf={codeOf}
          setRoomDlg={setRoomDlg}
          stream={{ select: focusMate, payIds, stayIds, dueShown, nowAmount, recharge: setRechargeId, unlock: () => void billLock.unlock(payMates), memberActs: member.acts }}
          cover={away.recordsOpen ? <CashierDeskAwayRecords away={away} /> : null}
        />

        {/* 右：小票（勾选的手牌此刻计价） */}
        <CashierDeskReceipt
          session={session}
          result={result}
          v={v}
          open={open}
          payIds={payIds}
          preview={preview}
          p={p}
          payByMap={payByMap}
          codeOf={codeOf}
          lineDiscount={lineDiscount}
          paying={paying}
          activeReduce={activeReduce ?? waiveShown}
          autoDiscount={autoDiscount}
          countCard={countCard}
          perkCoupon={perkCoupon}
          activeCoupons={activeCoupons}
          pay={pay}
          change={change}
          dueShown={dueShown}
          giftOff={giftOff}
          onGiftOff={(off) => setGiftOffFor(off ? teamKey : '')}
          stays={stays.lines}
          leave={leave}
        />
      </main>

      {/* 底部（照 demo）：左边命令栏 + F 键一排 + 更多；右边结账区，主按钮跟着步骤走 */}
      <footer className="relative flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-3 pb-4 lg:px-6" data-testid="cashier-command-bar">
        <CashierDeskCommandBar
          field={field}
          onLeavePay={payEsc}
          v={v}
          cmd={cmd}
          cmdMatches={cmdMatches}
          cmdPick={cmdPick}
          runCmd={runCmd}
          itemQ={itemQ}
          itemMatches={itemMatches}
          itemPick={itemPick}
          addItem={addItem}
          ask={ask}
          askCur={askCur}
          askDone={askDone}
          paying={paying}
          barCmds={barCmds}
          moreCmds={moreCmds}
          pinned={pinned}
          savePinned={savePinned}
          movePinned={movePinned}
          barEdit={barEdit}
          setBarEdit={setBarEdit}
          moreOpen={moreOpen}
          setMoreOpen={setMoreOpen}
        />

        <CashierDeskCheckout
          v={v}
          open={open}
          mates={mates}
          payIds={payIds}
          due={payDue}
          dueShown={dueShown}
          serviceFee={serviceFeeView(p?.serviceFee, paying ? pay.serviceFee : staged)}
          block={awayPlan ? null : block}
          startPay={payKey}
          result={result}
          doneChange={completed?.change ?? null}
          doneCashBack={completed?.cashBack}
          doneOffset={completed?.offset ?? 0}
          doneSplit={completed?.split}
          fetching={gate.opening}
          stays={awayPlan ? [] : stays.lines}
          leave={awayPlan ? null : leave}
          leaveDone={teamLeave.done ?? pbl.done}
          payBy={pbl}
          asking={{ ask, askCur, askText, askDone }}
          payNote={payNote}
          onMore={more.ok ? () => void more.open() : null}
          onCheck={() => void op.check().then((r) => r && finish(r))} // 结果待确认（CX47）：结账区就地查回，查到已结清直接到完成页
          field={field}
          review={{ lines: deposit.lines, checks }}
          away={awayPlan}
          awayDone={away.done}
          awayBusy={awayOp.busy}
          unticked={awayPlan ? [] : ticks.unticked}
          tickOnly={tickOnly}
          tickAlso={tickAlso}
          invoice={completed?.invoice ?? []}
          nextGuest={nextGuest}
          cmdUnreturned={cmdUnreturned}
          setRecordsId={setRecordsId}
          viewCheckout={viewCheckout}
          paying={paying}
          op={op}
          pay={pay}
          change={change}
          payM={payIdx}
          setPayM={setPayM}
          payMs={payMs}
          payMethod={payMethod}
          payRemain={payRemain}
          payTyped={payTyped}
          payThis={cardNow?.kind === 'add' ? cardNow.amount : payThis}
          payStep={payStep}
          payGo={payGo}
          payEsc={payEsc}
          reviewing={settle.reviewing && (settle.ripe && !preview.isPlaceholderData ? 'ripe' : 'wait')} // 改了补录时间、新的应收还没回来：按钮先灰着
          depositOffset={depositOffset}
          depositLabel={depositWord(offsetDeposits)}
          showRows={showRows}
          setShowRows={setShowRows}
          scanOn={scanOn}
          scan={scan}
          scanWaiting={scanWaiting}
          posPush={posPush}
          scanLookup={scanLookup}
          scanCancel={scanCancel}
          walletLeft={walletLeftOf(payMembers, pay.rows, pay.rowCents)}
          status={deskStatus({ dueChange, merged: mates.filter((m) => m.merged).length, billLock: !!v?.billLock, backfill: backfill.state.active, locked: op.locked })}
          held={held.held}
          onDropHeld={() => void held.askDrop(askFor)}
          faultReturnTags={returnedFaultTagsOf(result, completed?.stayIds, teamLeave.done ?? pbl.done, tags)}
        />
      </footer>

      <CashierDeskDialogs
        v={v}
        tags={tags}
        rules={board.data?.rules}
        open={{ recordsId, finding, giftDlg, swapDlg, ticketDlg, moveDlg, tool }}
        set={{ setRecordsId, setFinding, setGiftDlg, setSwapDlg, setTicketDlg, setMoveDlg, setTool }}
        giftMember={giftMember}
        pickGuest={pickGuest}
        refreshTeam={refreshTeam}
        toast={toast}
      />
      <CashierDeskWalletDialogs
        newCard={newCard}
        setNewCard={setNewCard}
        rechargeId={rechargeId}
        setRechargeId={setRechargeId}
        due={rechargeNeedOf(rechargeId, dueShown, depositOffset, paying ? pay : null, awayPlan ? undefined : p?.deposits, awayPay.members?.find((m) => m.id === rechargeId)?.payCap)}
        refreshTeam={refreshTeam}
        topUp={topUp}
      />
    </div>
  );
}
