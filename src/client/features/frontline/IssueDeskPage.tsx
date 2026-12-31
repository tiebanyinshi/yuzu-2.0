/**
 * 发卡台（一线前端调整 · 样板）：按「收银员工作台」demo 的发牌台整页重做，不弹窗。
 *
 * 版面：上面左「手牌区域」（区域 / 手牌两个视图，F7 切）、右「在店已登记」（一组一行）；
 * 下面左是输入区（男 / 女两个人数格，Tab 切）和一排 F 键，右是接待单（分到哪个区、哪几张牌，Enter 发牌）。
 * 接口、分牌算法、区域状态都用现成的（/api/frontdesk/checkins、shared/desk-areas、useBoard），服务端一行没动。
 * 文件分工：这一页留状态、处理函数、全页按键和整体布局；纯数据和纯函数在 issueDeskModel，「这一单」的画面在 IssueDeskOrder，「在店客人」的画面和客人卡上的动作在 IssueDeskGuests。
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { FrontdeskTabs } from './FrontdeskTabs';
import { FRONTLINE_PATHS } from './frontlinePaths';
import { areaLabel, areaStatuses } from '@shared/desk-areas';
import type { CashierMemberHit } from '@shared/cashier-member';
import { isFreeTicket } from '@shared/checkout';
import {
  isPlaceholderTag,
  kidsCount,
  kidsLabel,
  matchTags,
  MAX_KIDS_PER_VISIT,
  NO_KIDS,
  normalizeTagCode,
  tagArea,
  tagAutoIssuable,
  tagBlockedText,
  tagIssuable,
  uniqueTagMatch,
  ZONE_LABELS,
  type BoardTag,
  type CheckinResult,
  type FrontdeskBoard,
  type TagLockKind,
  type VisitDetail,
  type VisitKids,
} from '@shared/frontdesk';
import { cardProblem, type MemberRisk } from '@shared/frontdesk-risk';
import {
  TICKET_AUTH_ENABLED,
  type CheckinRiskGrant,
  type CheckinRiskGrantRequest,
  type TicketGrant,
  type TicketGrantItem,
  type TicketGrantRequest,
  type VipGrant,
  type VipGrantTag,
} from '@shared/grants';
import { HANDLE_PERMISSION, pendingGuests, type PendingGuest } from '@shared/guest-pending';
import type { MemberGradeBadge } from '@shared/membership';
import { formatYuan } from '@shared/money';
import { api, errorMessage } from '../../lib/api';
import { lazyPage } from '../../lib/lazyPage';
import { useCan, useReasons, useSession } from '../../lib/session';
import { cn, isTypingTarget } from '../../lib/utils';
import { retryPost } from '../../lib/retryPost';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { useToast } from '../../components/Toast';
import { useAsk } from './deskKit';
import { memberProofOf, useDeskMember } from './deskMember';
import { defaultSwipeTarget, restoreField, useDeskCardSwipe, type CardMessage, type DeskCardHit } from './deskCard';
import { IssueDeskGroups, IssueDeskGuestCard, IssueDeskTodos, guestCardActs } from './IssueDeskGuests';
import { IssueDeskAreas, IssueDeskInput, IssueDeskOrder } from './IssueDeskOrder';
import { ChecksDialog, FindGuestDialog } from '../frontdesk/ToolDialogs';
import { SwapDialog } from '../frontdesk/VisitDialogs';
import { useHeldTags, useTagClaims } from './issueDeskHolds';
import {
  byCode,
  carryMarks,
  SWIPE_GUARD_MS,
  groupMates,
  groupTags,
  KEYS,
  keyText,
  kidHosts,
  kidsLeftAfterPartial,
  leftAfterPartial,
  MAX_GRANT_TAGS,
  MAX_GUESTS,
  planTags,
  SEXES,
  type AskTagFn,
  type IssueMember,
  type Sex,
  type TagAskKind,
  type View,
} from './issueDeskModel';
import { createDigitHold } from './roomDeskModel';
import { useAskHold } from './deskDigitPick';
import { assignCats, catRoom, catTally, cycleTagCat, EMPTY_CATS, setAllCat, setCatCount, type CatState } from './issueDeskCats';
import { handlePendingGuest } from './guestHandle';
import { buildFaultTagAsk, faultRepairNote, faultSwipeAction, lockerFaultLabel, nextBufAfterManualAdd } from './issueDeskFault';
import { useVisitOp } from './visitOps';
import { CASHIER_OPS, PendingPanel, useFrontdeskOp, type FrontdeskOpType } from '../frontdesk/pending';
import { stayMinutes, useBoard, useGuestRules, useRefreshFrontdesk, useServerNow, useTicketTypes, useVisit } from '../frontdesk/queries';

// 柚子原有的几个工具框（demo 把它们放在柜况页、风险手牌页；那两页做好之前先留在发卡台页头）
const TagLockDialog = lazyPage(() => import('../frontdesk/TagLockDialog').then((m) => m.TagLockDialog));
const TagExceptionsDialog = lazyPage(() => import('../frontdesk/TagExceptionsDialog').then((m) => m.TagExceptionsDialog));

/** 回调的引用不变、调用时用最新的那一份（给下面两块 memo 用） */
function useStableFn<A extends unknown[], R>(fn: (...a: A) => R): (...a: A) => R {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...a: A) => ref.current(...a), []);
}
/** 看板的查询结果每次渲染都是新的对象：只比它用到的几样 */
function samePaneProps<P extends { board: ReturnType<typeof useBoard> }>(a: P, b: P): boolean {
  for (const k of Object.keys(b) as (keyof P)[]) if (k !== 'board' && !Object.is(a[k], b[k])) return false;
  return a.board.isPending === b.board.isPending && a.board.isError === b.board.isError && a.board.data === b.board.data;
}
/**
 * 上面两块（手牌区域、在店已登记）不跟着每一个按键重画：读卡器打卡号时每个字都会先进页面，整页重画一次要几十毫秒（开发环境），
 * 慢的读卡器字与字的间隔被拖长到认不出是刷卡。只在它们用到的东西变了时才重画
 */
const AreasPane = memo(IssueDeskAreas, samePaneProps);
const GroupsPane = memo(IssueDeskGroups, samePaneProps);
const NO_LEFT: NonNullable<FrontdeskBoard['pendingLeft']> = [];
/** 页头的工具（店主 2026-12-27：异常待办、高风险、异常手牌、锁牌 / 解锁并成客人、手牌两个待处理）：todos 不开框，同按 F9；lock 从手牌待处理里打开 */
type IssueTool = { kind: 'todos' | 'exceptions' | 'find' | 'lock' | 'checks'; label: string; count?: number; urgent?: boolean; countId?: string };

/** 页头一行统计：在店、空闲、锁定、暂停 / 维修（为 0 不写）、同行几组；停上去看男女各几位 */
function IssueDeskStats({ stats }: { stats: FrontdeskBoard['stats'] }) {
  const z = stats.inStoreByZone;
  const items: [string, number, string?][] = [
    ['在店', stats.inStore],
    ['空闲', stats.free],
    ...(stats.locked > 0 ? [['锁定', stats.locked] as [string, number]] : []),
    ...(stats.outOfService > 0 ? [['暂停 / 维修', stats.outOfService] as [string, number]] : []),
    ['同行', stats.groups, ' 组'],
  ];
  // 1 米以下儿童（店主 2026-12-17）：不占牌、不算在「在店」里，单写一项；没有时不写
  const kids = stats.kids ?? NO_KIDS;
  return (
    <span className="inline-flex flex-wrap gap-x-1 text-[12.5px] text-ink-3" data-testid="desk-stats" title={`在店 男 ${z.male} · 女 ${z.female}${z.child > 0 ? ` · 童（旧）${z.child}` : ''}`}>
      {items.map(([label, n, unit], i) => (
        <span key={label} className="whitespace-nowrap">
          {i > 0 && '· '}
          {label} <b className="num text-ink">{n}</b>
          {unit}
        </span>
      ))}
      {kidsCount(kids) > 0 && (
        <span className="whitespace-nowrap" data-testid="desk-stats-kids" title="1 米以下儿童：免票、不发牌，记在大人的牌上，不算在「在店」里">
          · 儿童 <b className="num text-yuzu-deep">{kidsCount(kids)}</b>（{kidsLabel(kids)}）
        </span>
      )}
    </span>
  );
}

export function IssueDeskPage() {
  const session = useSession();
  const toast = useToast();
  const board = useBoard();
  const refresh = useRefreshFrontdesk();
  // 取整到 10 秒：useServerNow 每次渲染都是新的毫秒数，区域状态、上面两块会跟着每一个按键重算重画（见 AreasPane）。在场几分钟、可取消剩几分照样准到分
  const rawNow = useServerNow(board.data?.serverTime);
  const now = Math.floor(rawNow / 10_000) * 10_000;
  const ticketTypes = useTicketTypes();
  const inputRef = useRef<HTMLInputElement>(null);
  const kit = useAsk(inputRef);
  // ── 认刷卡（需求方 2026-12-01，docs/FRONTLINE.md 第 6 节）：问牌号的那几句记下问的是哪一种牌号，滴卡时照它填 ──
  const tagAsk = useRef<{ kind: TagAskKind; title: string; prompt: string; codes?: readonly string[] } | null>(null);
  const askTag: AskTagFn = (kind, a, codes) => {
    const mark = { kind, title: a.title, prompt: a.prompt, codes };
    tagAsk.current = mark;
    return kit.askFor(a).finally(() => {
      if (tagAsk.current === mark) tagAsk.current = null;
    });
  };
  /** 现在问的是不是牌号（是哪一种） */
  const tagAskNow = () => {
    const a = kit.ask;
    const t = tagAsk.current;
    return a && t && a.title === t.title && a.prompt === t.prompt ? t : null;
  };
  /** 数字键动作先等一下（createDigitHold，等 SWIPE_GUARD_MS）；askHold 是问一句的输入框里的那一段 */
  const guard = useRef(createDigitHold(SWIPE_GUARD_MS)).current;
  const askHold = useAskHold(kit, guard);
  // 又来了一个字，等着的那一下数字键就不算。要在 window 捕获阶段、抢在 deskCard 之前看：deskCard 从一串的第 4 个字起就拦下（stopPropagation），
  // 页面下面那个监听收不到；读卡器 17–50 毫秒一个字时回车要在第 3 个字后约 200 毫秒才来，等着的那一下早就做了（审稿 2026-12-01，例如 1270000001 的 7 带到收银台）。
  // 这个 effect 写在 useDeskCardSwipe 前面、只注册一次，所以总是排在 deskCard 的捕获监听前面
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (guard.pending() && e.key.length === 1) guard.cancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [guard]);
  /** 读卡器状态那一行：最近一次刷卡的结果 */
  const [swipeMsg, setSwipeMsg] = useState<CardMessage | null>(null);
  /** 第几张接待单：清空、发完都换一张（滴卡的「本次已刷」按这一张算） */
  const [orderSeq, setOrderSeq] = useState(0);
  /** sense 上一次为什么没收下（滴卡时写进读卡器状态那一行） */
  const senseWhy = useRef<CardMessage | null>(null);
  /** 故障手牌下方确认问句状态：支持直接刷下一张好牌自动放弃当前红牌并无缝读新牌 */
  const [faultAskCode, setFaultAskCode] = useState<string | null>(null);
  const faultAskRef = useRef<string | null>(null);
  const faultAskSeq = useRef(0);
  const navigate = useNavigate();
  const swapReasons = useReasons('swapReasons');
  const remarkTags = useReasons('remarkTags');
  const riskReasons = useReasons('riskPassReasons');
  /** 客人卡（F8）：打开的是哪一位；客人待处理（F9）：开没开、光标在哪一位（按来访认，清单重排了也还是他）、看待处理还是已处理 */
  const [cardId, setCardId] = useState<number | null>(null);
  const [swapDlg, setSwapDlg] = useState(false);
  const [todoOpen, setTodoOpen] = useState(false);
  const [todoId, setTodoId] = useState<number | null>(null);
  const [todoTab, setTodoTab] = useState<'open' | 'done'>('open');
  const card = useVisit(cardId);
  const cv = card.data && card.data.id === cardId ? card.data : null;
  const incidentOp = useVisitOp('visit_incident', cardId, session.staff.displayName, '没记上');
  const swapOp = useVisitOp('tag_swap', cardId, session.staff.displayName, '牌没换成');
  // 客人待处理的「已处理」：不先打开哪一位，编号记着是谁（visitIds）
  const handleOp = useVisitOp('guest_handled', null, session.staff.displayName, '没记上');
  // 客人卡上改 1 米以下儿童的人数（店主 2026-12-17）
  const kidsOp = useVisitOp('visit_kids', cardId, session.staff.displayName, '儿童人数没改成');

  // 离场占位牌（1205-11）不是实体手牌：发卡台的牌面、在店客人里都不列（那位已经走了，等团队一起结账）
  const tags = useMemo(() => (board.data?.tags ?? []).filter((t) => !isPlaceholderTag(t.code)), [board.data]);
  // 带着 v、resume 过来（站内通知、顶部「结果待确认」的「去处理」、收银台转过来的）：规矩同旧版发卡台。
  // v：打开这位客人的客人卡（换牌、异常登记的待确认就在卡上处理）；发牌的待确认在接待单上；
  // resume=guest_handled：打开「客人待处理」，光标停在这一位（上报的通知也从这里进来，人已经离店了也找得到）；
  // 结账、挂账、押金、锁牌、单项打折、转项在收银台处理，带着原参数转过去
  const [params, setParams] = useSearchParams();
  const resume = params.get('resume');
  const fromVisit = Number(params.get('v')) || null;
  useEffect(() => {
    if (!resume && !fromVisit) return;
    if (resume && (CASHIER_OPS.includes(resume as FrontdeskOpType) || resume === 'line_move')) return void navigate(`${FRONTLINE_PATHS.cashier}?${params}`, { replace: true });
    if (!board.data) return;
    if (resume === 'guest_handled') {
      setCardId(null);
      setTodoTab('open');
      setTodoId(fromVisit);
      setTodoOpen(true);
    } else if (fromVisit) {
      if (tags.some((t) => t.visit?.id === fromVisit)) {
        setTodoOpen(false);
        setCardId(fromVisit);
      } else toast({ tone: 'info', title: '这位客人已经不在店了', body: '可能已经结账离店，或手牌换过了' });
    }
    const next = new URLSearchParams(params);
    next.delete('v');
    next.delete('resume');
    next.delete('c');
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resume, fromVisit, board.data]);
  const areas = useMemo(() => areaStatuses(tags, now), [tags, now]);

  // ── 这一单：男、女各敲了什么（1–2 位是人数，3 位以上当牌号）、想要哪个区、手点 / 手输进来的牌 ──
  const [focus, setFocus] = useState<Sex>('male');
  const [buf, setBuf] = useState<Record<Sex, string>>({ male: '', female: '' });
  const [pref, setPref] = useState<Record<Sex, string | null>>({ male: null, female: null });
  const [manual, setManual] = useState<Record<Sex, string[]>>({ male: [], female: [] });
  const manualRef = useRef(manual);
  manualRef.current = manual;
  const [view, setView] = useState<View>('areas');
  const [areaTab, setAreaTab] = useState<string | null>(null);
  const [groupCur, setGroupCur] = useState(2);
  // 客人类型（柚子叫「类别」，清单在后台）：整单一个默认的，个别的牌单独改；会员：每张牌可以各记一位；加人：发出后并进选中的那一组
  const guestRules = useGuestRules();
  const cats = guestRules.categories;
  // 客人类型只有一份数据（8.3.26 I08，issueDeskCats.ts）：每一类几位 + 单独改过的牌；每张牌的类型由 assignCats 一次算出，显示和提交都读它
  const [catSt, setCatSt] = useState<CatState>(EMPTY_CATS);
  const [memberOf, setMemberOf] = useState<Record<string, IssueMember>>({});
  // 按类型分人数（Tab 进类型格）：除了默认类型，每一类几位；VIP 柜等级不够、要当场授权的那几张
  const [catMode, setCatMode] = useState(false);
  const [catCur, setCatCur] = useState(0);
  const [vipAuth, setVipAuth] = useState<VipGrantTag[] | null>(null);
  // 1 米以下儿童（店主 2026-12-17，docs/KIDS_REGISTRATION.md）：免票、不发牌，只登记人数、分男童女童。平时只有一个小按钮「＋ 儿童」，
  // 点开（或 Tab 到）才出人数框；男童记在这一单第一张男宾牌、女童记在第一张女宾牌（kidHosts）。kidSex 是框里正在敲的那一行。
  // 原来的「儿童」格（拿同性别家长那边最后几张牌标儿童，1205-02）去掉：1 米以上的孩子照大人发牌，要标儿童用「按类型」
  const [small, setSmall] = useState<VisitKids>(NO_KIDS);
  const [kidSex, setKidSex] = useState<Sex>('male');
  const [kidMode, setKidMode] = useState(false);
  // 柚子原有：每位客人的称呼；票种一律默认票种（CRMZ3，店主 2026-12-15：散客发牌不选票种，收银台调）；默认票种是免票的要当场授权；页头的工具框
  const can = useCan();
  const [labelOf, setLabelOf] = useState<Record<string, string>>({});
  const [ticketAuth, setTicketAuth] = useState<null | { items: TicketGrantItem[]; reason: string; vip?: VipGrant }>(null);
  const [riskAuth, setRiskAuth] = useState<null | { memberIds: number[]; reason: string; lines: string[]; vip?: VipGrant; ticket?: TicketGrant }>(null);
  const [tool, setTool] = useState<null | { kind: 'find' } | { kind: 'lock'; lockKind?: TagLockKind } | { kind: 'exceptions' } | { kind: 'checks' } | { kind: 'risks' }>(null);
  const [join, setJoin] = useState<null | { visitId: number; lead: string }>(null);
  const [cancelling, setCancelling] = useState(false);

  const typedCount = (s: Sex) => (/^\d{1,2}$/.test(buf[s]) ? Number(buf[s]) : 0);
  /** 这一边要几张牌：男 / 女格里的人数（1 米以下儿童不占牌） */
  const countFor = (s: Sex) => typedCount(s);
  // 敲满三位、或者以字母开头（A8001、V12 这种带字母的牌号）就当牌号
  const codeMode = buf[focus].length >= 3 || /^[A-Za-z]/.test(buf[focus]);
  /** 这一格写的是手动进单的张数（敲牌号、点牌进单以后页面自己写的人数）：再敲字母是下一张牌号（#820） */
  const shownManualCount = (s: Sex) => manual[s].length > 0 && buf[s] === String(manual[s].length);
  const op = useFrontdeskOp<CheckinResult>({ type: 'checkin', visitId: null, staffName: session.staff.displayName, pick: (found) => ('checkin' in found ? found.checkin : null) });
  // 先占住（防并发 BK19，issueDeskHolds.ts）：别处正在发的牌不自动分
  const held = useHeldTags(countFor('male') + countFor('female') + manual.male.length + manual.female.length > 0, op.locked, () => board.refetch());
  // 只跟着两格的人数重算（敲牌号、读卡器打进来的字不改人数，不用每个字都重新分一遍牌）
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const plan = useMemo(() => planTags(tags, areas, countFor, pref, manual, held.avoid), [tags, areas, countFor('male'), countFor('female'), pref, manual, held.avoid]);
  const allCodes = [...plan.male.codes, ...plan.female.codes];
  const typeCats = cats;
  /** 1 米以下儿童记在哪几张牌上、各几位（男童记第一张男宾牌、女童记第一张女宾牌，没有那一边的记第一张） */
  const hosts = kidHosts(plan, small);
  const serving = allCodes.length > 0 || typedCount('male') > 0 || typedCount('female') > 0 || kidsCount(small) > 0;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const mine = useMemo(() => new Set(allCodes), [plan]);
  const tagClaims = useTagClaims({
    kit,
    toast,
    serving,
    frozen: op.locked,
    plan,
    manual,
    by: held.by,
    avoid: held.avoid,
    giveBack: (codes) => setManual((m) => ({ male: m.male.filter((c) => !codes.includes(c)), female: m.female.filter((c) => !codes.includes(c)) })),
    carry: (moved) => {
      setMemberOf((x) => carryMarks(x, moved));
      setLabelOf((x) => carryMarks(x, moved));
      setCatSt((x) => ({ counts: x.counts, pinned: carryMarks(x.pinned, moved) }));
    },
  });

  // ── 右边：在店已登记，一组一行；主牌 = 组里最早发的那张（柚子没有「主牌」，页面自己算） ──
  const groups = useMemo(() => groupTags(tags), [tags]);
  // 「全部」手牌板上和客人卡那一位同组的
  const companions = useMemo(() => groupMates(groups, cardId), [groups, cardId]);
  // 客人待处理（店主 2026-12-27，docs/GUEST_PENDING.md）：和收银台同一个数，离场占位牌、已经离店没处理完的也在里面；「已处理」只归前厅部负责人及以上
  const pending = useMemo(() => pendingGuests(board.data?.tags ?? [], board.data?.pendingLeft ?? NO_LEFT, now, guestRules), [board.data, now, guestRules]);
  const canHandle = can(HANDLE_PERMISSION);
  const pendingAt = Math.max(
    0,
    pending.findIndex((g) => g.visitId === todoId),
  );
  /** 从找客人、客人待处理、找客人框里滴卡打开一位的客人卡（右边定位到他那一组） */
  const openGuest = (id: number) => {
    setTool(null);
    const i = groups.findIndex((g) => g.tags.some((t) => t.visit?.id === id));
    if (i >= 0) setGroupCur(i);
    setTodoOpen(false);
    setCardId(id);
    if (serving) toast({ tone: 'info', title: '先把这一单发完，或按 Esc 清空，再看客人卡' });
  };

  /** 接待单这一块显不显示：正在接待，或者发牌有一笔没收到结果（处理面板在接待单里） */
  const showOrder = serving || !!op.pending;
  const defaultTicket = (ticketTypes.data ?? []).find((t) => t.isDefault && t.active)?.id;

  const clear = (say?: boolean) => {
    setBuf({ male: '', female: '' });
    setPref({ male: null, female: null });
    setManual({ male: [], female: [] });
    setFocus('male');
    setSmall(NO_KIDS);
    setKidSex('male');
    setKidMode(false);
    setCatSt(EMPTY_CATS);
    setLabelOf({});
    setCatMode(false);
    setCatCur(0);
    setMemberOf({});
    setJoin(null);
    setOrderSeq((n) => n + 1);
    // 读卡器状态那一行跟着这一张接待单：上一单的「本次已刷」「没绑手牌」不挂到新一单下面
    setSwipeMsg(null);
    op.clearError();
    if (say) toast({ tone: 'info', title: '已清空这一单，没有发牌' });
  };
  /** 每张牌的类型（显示与提交同一份），当前是哪一类 */
  const catOfCode = assignCats(allCodes, typeCats, catSt);
  const catFor = (code: string) => catOfCode[code] ?? cats[0] ?? '';
  const inCat = catMode && allCodes.length > 0 && typeCats.length > 1;
  const curCat = typeCats.length > 1 ? (typeCats[catCur % typeCats.length] ?? null) : null;
  /** 类型格里敲数字：这一类几位（别的类型已填的照留）；填多了就停在最多能填的数上并提示。第一类是剩下的人，不能直接填 */
  const typeCat = (digit: string | null) => {
    if (!curCat) return;
    if (curCat === typeCats[0]) return toast({ tone: 'info', title: `「${typeCats[0]}」是没分到别的类型的人`, body: '← → 换到别的类型再敲人数' });
    const had = catTally(allCodes, typeCats, catSt)[curCat] ?? 0;
    const room = catRoom(allCodes, typeCats, catSt, curCat);
    const joined = digit === null ? Math.floor(had / 10) : Number(`${had}${digit}`);
    const want = digit === null || joined <= room ? joined : Number(digit);
    const r = setCatCount(allCodes, typeCats, catSt, curCat, want);
    if (r.clamped) toast({ tone: 'info', title: `这一单只剩 ${r.room} 位可以改成${curCat}` });
    setCatSt(r.state);
  };
  /** 点右边某一类：左边「按类型」跳到这一类、进类型格，接着敲数字就是这一类几位（不再跑进男宾格） */
  const pickCat = (i: number) => {
    if (!allCodes.length) return toast({ tone: 'info', title: '先输入人数或感应手牌，再按类型分人数' });
    setKidMode(false);
    setCatCur(i);
    setCatMode(true);
  };
  /** 点「按类型」格两边的 ‹ ›（1205-02：鼠标也能换类型，键盘 ← → 照旧） */
  const stepCat = (dir: 1 | -1) => {
    if (!allCodes.length) return toast({ tone: 'info', title: '先输入人数或感应手牌，再按类型分人数' });
    setKidMode(false);
    setCatMode(true);
    setCatCur((c) => (c + dir + typeCats.length) % typeCats.length);
  };
  /** 打开「＋ 儿童」的人数框：敲数字 = 这一行几位，Tab / ← → 换男童、女童，回车收起；再点一下按钮也收起 */
  const pickKid = (row: Sex = 'male') => {
    setCatMode(false);
    setKidSex(row);
    setKidMode(true);
  };
  /** 人数框里改一行：0–MAX_KIDS_PER_VISIT（一张牌上最多记几位） */
  const setKid = (row: Sex, n: number) => {
    op.clearError();
    setSmall((k) => ({ ...k, [row === 'male' ? 'boys' : 'girls']: Math.max(0, Math.min(MAX_KIDS_PER_VISIT, n)) }));
  };
  /** 点接待单上的一张牌：单独换这一位的类型 */
  const cycleCat = (code: string) => {
    setCatSt(cycleTagCat(allCodes, typeCats, catSt, code));
  };
  /** ↑ ↓ 整单换类型：全部牌换成下一类，单独改过的也放开（儿童不动） */
  const shiftAllCat = (dir: 1 | -1) => {
    if (typeCats.length < 2 || !allCodes.length) return;
    const tally = catTally(allCodes, typeCats, catSt);
    const now = typeCats.find((c) => tally[c] === allCodes.length) ?? null;
    const next = now === null ? (dir === 1 ? typeCats[1]! : typeCats[0]!) : typeCats[(typeCats.indexOf(now) + dir + typeCats.length) % typeCats.length]!;
    setCatSt(setAllCat(allCodes, typeCats, next));
    setCatCur(typeCats.indexOf(next));
  };
  /**
   * F2 称呼（CRMZ3、CRMZ5，店主 2026-12-15）：这一单的某张牌填称呼，就在原来的输入区敲、回车，不弹窗、没有保存这一步。
   * 原来这里还能选票种：散客发牌沿用默认票种，票种在收银台调（「/改票种」），发卡台不选、接待单和客人卡也不写
   */
  const cmdGuest = async () => {
    if (!allCodes.length) return toast({ tone: 'info', title: '先输入人数或点一张空牌', body: '有了这一单的手牌，再按 F2 填称呼' });
    const picked =
      allCodes.length === 1
        ? allCodes[0]!
        : await askTag('order', {
            title: '称呼',
            prompt: '是哪一张手牌的客人？（超过 9 张的直接敲牌号，或刷这张牌）',
            options: allCodes.map((c) => ({ label: c, sub: labelOf[c] || undefined, value: c })),
          });
    if (!picked) return;
    const code = normalizeTagCode(picked);
    if (!allCodes.includes(code)) return toast({ tone: 'error', title: `这一单里没有 ${code}` });
    const v = await kit.askFor({ title: '称呼', prompt: `手牌 ${code}：敲称呼回车（最多 16 个字）；空着回车 = 清掉`, placeholder: '如 王先生', fallback: '' });
    if (v === null) return;
    const next = { ...labelOf };
    if (v.trim()) next[code] = v.trim().slice(0, 16);
    else delete next[code];
    setLabelOf(next);
    toast({ tone: 'success', title: v.trim() ? `手牌 ${code} 称呼「${v.trim().slice(0, 16)}」` : `手牌 ${code} 的称呼清掉了` });
  };
  /** F4 会员：这一单的某张牌记会员（多张先问哪张）；收银台改版 CX60 起只认刷会员卡、扫小程序会员码（deskMember.tsx 的 memberProofOf） */
  const cmdMember = async () => {
    if (!allCodes.length) return toast({ tone: 'info', title: '先输入人数或点一张空牌', body: '有了这一单的手牌，再按 F4 记会员' });
    const code =
      allCodes.length === 1
        ? allCodes[0]!
        : await askTag('order', {
            title: '会员',
            prompt: '是哪一张手牌的客人？（也可以刷这张牌）',
            options: allCodes.map((c) => ({ label: c, sub: memberOf[c] ? `已记：${memberOf[c]!.name}` : undefined, value: c })),
          });
    if (!code) return;
    const had = memberOf[code];
    const q = await kit.askFor({
      title: '会员',
      prompt: `手牌 ${code}：请客人刷会员卡或扫小程序会员码${had ? `；空着回车 = 不记「${had.name}」了` : ''}`,
      placeholder: '刷卡 / 扫会员码',
      fallback: had ? '' : undefined,
      swipe: 'off',
    });
    if (q === null) return;
    if (!q.trim()) {
      const next = { ...memberOf };
      delete next[code];
      setMemberOf(next);
      return toast({ tone: 'info', title: `手牌 ${code} 不记会员了` });
    }
    // 只认刷卡、扫码（CX60）：手机号、姓名查到的不能记；没带卡也没手机的先按散客发，发完在客人卡「会员」里按手机号挂（要值班经理授权）
    const proof = memberProofOf(q.trim());
    if (proof.kind === 'other' || proof.kind === 'phone')
      return toast({ tone: 'error', title: '记会员只能刷会员卡或扫小程序会员码', body: '没带卡也没手机的先按散客发牌，发完在客人卡的「会员」里按手机号挂（要值班经理授权）' });
    let m: CashierMemberHit;
    try {
      m = await api.get<CashierMemberHit>(`/api/frontdesk/member-proof?${proof.kind === 'card' ? `card=${encodeURIComponent(proof.cardNo)}` : `code=${proof.code}`}`);
    } catch (e) {
      return toast({ tone: 'error', title: proof.kind === 'card' ? '这张卡没认出来' : '会员码没认出来', body: errorMessage(e) });
    }
    if (m.merged) return toast({ tone: 'error', title: `「${m.name}」已合并到别的会员` });
    if (m.openTagCode) return toast({ tone: 'error', title: `「${m.name}」已经在场，绑在手牌 ${m.openTagCode} 上`, body: '这位按非会员发，或先给那张牌结账' });
    const dup = Object.entries(memberOf).find(([c, v]) => v.id === m.id && c !== code);
    if (dup) return toast({ tone: 'error', title: `「${m.name}」已经记在这一单的 ${dup[0]} 上了`, body: '一位会员只能记在一张牌上' });
    // 柚子现在的规矩：黑名单里的会员后端不让发牌；有没处理完的「未结离店」要值班经理及以上当场授权才发。
    // （需求方定了不做黑名单、未结离店走「买单时一起结 / 结账后入场」两条路，都要主线改后端；改之前页面照后端现在的规矩提示）
    let risk: MemberRisk | null = null;
    try {
      risk = await api.get<MemberRisk>(`/api/frontdesk/members/${m.id}/risk`);
    } catch {
      risk = null; // 没查到不拦，发牌时后端还会再核一次
    }
    if (risk?.enabled && risk.blacklist)
      return toast({ tone: 'error', title: `「${m.name}」在黑名单里，后端不让发牌`, body: `原因：${risk.blacklist.reason}。这位按非会员发，或请值班经理及以上先在会员详情里解除` });
    const owing = risk?.enabled ? risk.unsettled.map((d) => `手牌 ${d.tagCode} 应收 ${formatYuan(d.amountCents)}`).join('；') : '';
    let badge: MemberGradeBadge | null = null;
    try {
      badge = await api.get<MemberGradeBadge>(`/api/frontdesk/members/${m.id}/grade`);
    } catch {
      badge = null; // 等级没查到就按不能用 VIP 柜算，真要用时走授权
    }
    const picked = m;
    setMemberOf((prev) => ({ ...prev, [code]: { id: picked.id, name: picked.name, level: badge?.lockerLevel ?? 0, grade: badge?.label ?? '', owing } }));
    const notes = [
      owing ? `上次未结离店（${owing}）：发牌时要值班经理及以上授权放行` : '',
      m.status === 'frozen' ? '这张会员卡已冻结' : '',
      badge && badge.lockerLevel > 0 ? `可以用 VIP ${badge.lockerLevel} 级及以下的柜；要用就到「手牌」视图点一张 VIP 牌` : '',
    ].filter(Boolean);
    toast({ tone: 'success', title: `手牌 ${code} 记上会员「${m.name}」${badge ? ` · ${badge.label}` : ''}`, body: notes.join('；') || undefined });
  };
  /** 取消发牌（柚子叫「撤销误开的牌」，一次一张）：15 分钟内确认一下就取消；超过的先选原因。能不能撤由柚子后端按现有规矩定 */
  const cmdCancel = async (g: (typeof groups)[number], only?: BoardTag) => {
    if (cancelling) return;
    let list = only ? [only] : g.tags;
    const limit = board.data?.rules.selfVoidMinutes ?? 15;
    // 先查后撤（需求方 2026-11-30 定）：柚子一次只能撤一张，有消费的牌撤不了。整组里有这样的牌就先停下来问，免得撤了一半
    const spent = list.filter((t) => t.visit!.lineCount > 0 || t.visit!.amountCents > 0);
    if (spent.length) {
      const names = spent.map((t) => t.code).join('、');
      const rest = list.filter((t) => !spent.includes(t));
      if (only || rest.length === 0) return toast({ tone: 'error', title: `${names} 已经有消费，不能取消`, body: '到收银台把消费退掉再取消，或者直接结账' });
      const pick = await kit.askFor({
        title: '取消发牌',
        prompt: `这一组里 ${names} 已经有消费，不能取消。其余 ${rest.length} 张怎么办？`,
        options: [
          { label: '都不取消', sub: '先到收银台处理有消费的那张', value: 'none' },
          { label: `只取消其余 ${rest.length} 张`, sub: `${rest.map((t) => t.code).join('、')} 取消；${names} 留在店里，单独结账`, value: 'rest' },
        ],
      });
      if (pick !== 'rest') return;
      list = rest;
    }
    const over = list.some((t) => stayMinutes(t.visit!.checkedInAt, now) >= limit);
    // 1 米以下儿童记在牌上（店主 2026-12-17）：取消这张牌，记在上面的儿童一起取消；孩子还在店里的，先在客人卡上记到同组别的牌上
    const withKids = list.filter((t) => kidsCount(t.visit!.kids));
    const what = `${only ? `手牌 ${only.code}` : list.length === g.tags.length && list.length > 1 ? `主牌 ${g.lead.code} 这一组 ${list.length} 张` : `手牌 ${list.map((t) => t.code).join('、')}`}${
      withKids.length ? `（${withKids.map((t) => `${t.code} 带${kidsLabel(t.visit!.kids)}`).join('、')}，一起取消）` : ''
    }`;
    const reason = over
      ? await kit.askFor({
          title: '取消发牌',
          prompt: `${what}发出超过 ${limit} 分钟了，为什么取消？`,
          options: ['客人临时不进场', '发错手牌', '重复登记', '客人要求退票'].map((r) => ({ label: r, value: r })),
          placeholder: '也可以直接敲原因',
        })
      : (await kit.askFor({ title: '取消发牌', prompt: `取消${what}？`, options: [{ label: '取消', sub: '不产生费用，手牌回到空闲', value: 'yes' }] })) === 'yes'
        ? `${limit} 分钟内取消`
        : null;
    if (!reason) return;
    setCancelling(true);
    const okCodes: string[] = [];
    let failed: string | null = null;
    for (const t of list) {
      try {
        await api.post<VisitDetail>(`/api/frontdesk/visits/${t.visit!.id}/cancel`, { reason });
        okCodes.push(t.code);
      } catch (e) {
        failed = `${t.code}：${errorMessage(e)}`;
        break;
      }
    }
    setCancelling(false);
    refresh(list.map((t) => t.visit!.id));
    if (okCodes.length) toast({ tone: 'success', title: `已取消 ${okCodes.join('、')}`, body: failed ? undefined : '手牌回到空闲' });
    if (failed) toast({ tone: 'error', title: okCodes.length ? '后面的没取消成' : '没取消成', body: failed });
  };
  /** 加人：之后发的牌并进这一组 */
  const fail = (e: unknown, title: string) => toast({ tone: 'error', title, body: errorMessage(e) });
  const after = (x: { id: number }, title: string, body?: string) => {
    refresh([x.id]);
    void card.refetch();
    toast({ tone: 'success', title, body });
  };
  /** F8 客人卡：右边选中的组只有一张牌就直接开，多张先问哪一张 */
  const openCard = async () => {
    if (serving) return toast({ tone: 'info', title: '先把这一单发完，或按 Esc 清空，再看客人卡' });
    if (!group) return toast({ tone: 'info', title: '右边还没有在店的组', body: '发过牌以后，↑ ↓ 选中一组再按 F8' });
    const code =
      group.tags.length === 1
        ? group.tags[0]!.code
        : await askTag(
            'group',
            {
              title: '客人卡',
              prompt: `主牌 ${group.lead.code} 这一组，看哪一张？（也可以刷这张牌）`,
              options: group.tags.map((t) => ({ label: t.code, sub: t.visit!.memberName ?? (t.visit!.guestLabel || ZONE_LABELS[t.zone].title), value: t.code })),
            },
            group.tags.map((t) => t.code),
          );
    const t = group.tags.find((y) => y.code === code);
    if (!t?.visit) return;
    setTodoOpen(false);
    setCardId(t.visit.id);
  };
  /** 客人卡上的动作：数字键 1–9（登记异常、备注、改类型、换牌、同行调整……都在 IssueDeskGuests） */
  // 收银台改版 ⑦：客人卡「会员」里挂会员、撤下会员、设消费密码（与收银台同一套，deskMember.tsx）
  const member = useDeskMember({
    visitId: cardId,
    ask: kit.askFor,
    toast,
    actorId: session.staff.id,
    staffName: session.staff.displayName,
    canCreate: false,
    onChanged: (ids) => {
      refresh(ids);
      void card.refetch();
    },
  });
  const CARD_ACTS = guestCardActs({ kit, askTag, toast, navigate, board, tags, cats, now, swapReasons, incidentOp, swapOp, after, fail, setSwapDlg, member });
  /** F3 快记客诉 / 特殊关照：牌号（空着回车 = 右边选中的那一组的主牌）→ 哪一种 → 内容 */
  const quickNote = async () => {
    const raw = await askTag('inStore', {
      title: '快记',
      prompt: `哪张手牌？敲牌号或刷卡${group ? `；空着回车 = ${group.lead.code}` : ''}`,
      placeholder: '牌号',
      fallback: group ? group.lead.code : undefined,
    });
    if (!raw) return;
    const t = tags.find((y) => y.code === normalizeTagCode(raw));
    if (!t?.visit) return toast({ tone: 'error', title: `在店的手牌里没有「${normalizeTagCode(raw)}」`, body: '牌不在场的补记暂未开放' });
    const tag = await kit.askFor({ title: '快记', prompt: `手牌 ${t.code}：记哪一种？`, options: remarkTags.map((y) => ({ label: y, value: y })) });
    if (!tag) return;
    const note = await kit.askFor({ title: tag, prompt: '写清楚是什么事（至少 2 个字），回车记下', placeholder: '例如 嫌水温低，已道歉' });
    if (!note || note.trim().length < 2) return note === null ? undefined : toast({ tone: 'error', title: '至少写 2 个字' });
    try {
      await retryPost<VisitDetail>(`/api/frontdesk/visits/${t.visit.id}/remarks`, { scope: 'single', tag, note: note.trim().slice(0, 200) });
      refresh([t.visit.id]);
      if (cardId === t.visit.id) void card.refetch();
      toast({ tone: 'success', title: `${tag}记下了`, body: '进客诉台账；发卡台、收银台打开这位客人都看得到' });
    } catch (e) {
      fail(e, `${tag}尚未确认，请核对后按原内容重试`);
    }
  };
  /** F9 客人待处理：写一句怎么处理的，这位客人身上的提醒一次消掉 */
  const handleGuest = (g: PendingGuest) => handlePendingGuest(g, { op: handleOp, askFor: kit.askFor, toast, now, rules: guestRules, refresh });
  const cmdJoin = (g: (typeof groups)[number]) => {
    setJoin({ visitId: g.lead.visit!.id, lead: g.lead.code });
    toast({ tone: 'info', title: `给主牌 ${g.lead.code} 这一组加人`, body: '输入人数或点一张空牌，Enter 发牌；Esc 不加了' });
  };
  /** VIP 柜换成普通柜：换一张推荐区的普通空牌，这张牌上的类型、会员带过去 */
  const vipToNormal = (codes: string[]) => {
    const nextManual: Record<Sex, string[]> = { male: [...manual.male], female: [...manual.female] };
    const nextPinned = { ...catSt.pinned };
    const nextMem = { ...memberOf };
    const nextLabel = { ...labelOf };
    const used = new Set(allCodes);
    const moved: string[] = [];
    for (const code of codes) {
      const t = tags.find((x) => x.code === code);
      if (!t || (t.zone !== 'male' && t.zone !== 'female')) continue;
      const s: Sex = t.zone;
      const order = areas.filter((a) => a.zone === s && a.state !== 'full').map((a) => a.area);
      const to = order.flatMap((a) =>
        tags
          .filter((x) => x.zone === s && x.kind === 'normal' && tagArea(x.code) === a && tagAutoIssuable(x) && !used.has(x.code) && !held.by.has(x.code))
          .map((x) => x.code)
          .sort(byCode),
      )[0];
      if (!to) {
        toast({ tone: 'error', title: `${ZONE_LABELS[s].title}区没有普通空牌了`, body: `${code} 还是 VIP 柜，要授权才能发` });
        continue;
      }
      used.add(to);
      nextManual[s] = nextManual[s].map((c) => (c === code ? to : c));
      // 类型跟着牌走：换过去的那张单独记成原来那张的类型（一类的总人数不变）
      if (catFor(code) !== cats[0] || nextPinned[code]) nextPinned[to] = catFor(code);
      delete nextPinned[code];
      if (nextMem[code]) {
        nextMem[to] = nextMem[code]!;
        delete nextMem[code];
      }
      if (nextLabel[code]) {
        nextLabel[to] = nextLabel[code]!;
        delete nextLabel[code];
      }
      moved.push(`${code} → ${to}`);
    }
    setManual(nextManual);
    setLabelOf(nextLabel);
    setCatSt({ counts: catSt.counts, pinned: nextPinned });
    setMemberOf(nextMem);
    if (moved.length) toast({ tone: 'success', title: `已换成普通柜：${moved.join('、')}`, body: '类型、会员、称呼都带过去了；Enter 发牌' });
  };
  const issue = async (grants: { vip?: VipGrant; ticket?: TicketGrant; risk?: CheckinRiskGrant } = {}) => {
    const grant = grants.vip;
    if (op.locked) return;
    if (!allCodes.length) {
      // 1 米以下儿童记在大人的牌上：只填了儿童不能发
      if (kidsCount(small)) return toast({ tone: 'error', title: '儿童要跟大人一起登记', body: '先输入大人人数（或点一张空牌），儿童记在大人的牌上' });
      return toast({ tone: 'info', title: '这一单还没有手牌', body: '输入人数（Tab 切换男 / 女）或点一张空牌，再按 Enter 发牌' });
    }
    const short = SEXES.find((s) => plan[s].short > 0);
    if (short) {
      const skippedFaults = tags.filter((t) => t.zone === short && t.kind === 'normal' && tagIssuable(t) && Boolean(t.lockerFault)).length;
      return toast({
        tone: 'error',
        title: `${ZONE_LABELS[short].title}区健康空牌不够`,
        body: skippedFaults > 0 ? `还差 ${plan[short].short} 张（已自动跳过 ${skippedFaults} 个锁离线/异常柜；如需应急发放可手动点选）` : `还差 ${plan[short].short} 张；改少人数，或等有人离场`,
      });
    }
    // 别处是不是也在发这几张：等第一次回话，牌换了、要先问的这一下不发
    if (!(await tagClaims.go())) return;
    // VIP 柜：后台打开「只许等级够的会员用」时，会员等级够不够用这一级的柜（哪一档能用几级以柚子后台「VIP 柜」的设置为准）；不够先问。
    // 1205-03 起默认关着：VIP 柜谁都能发，普通员工直接发，不问授权、不核验身份
    const needs: VipGrantTag[] = (board.data?.rules.vipMemberOnly ? allCodes : []).flatMap((code) => {
      const t = tags.find((x) => x.code === code);
      return t && t.kind === 'vip' && (memberOf[code]?.level ?? 0) < (t.vipLevel ?? 0) ? [{ code, memberId: memberOf[code]?.id ?? null }] : [];
    });
    // 免票（柚子的规矩）：选了免票的牌，同一次接待请值班经理及以上授权一次，要写原因。
    // 店主 2026-12-04「免票和降档也放开」：8.3.50 起（TICKET_AUTH_ENABLED 关着）不用授权
    const freeItems: TicketGrantItem[] = (TICKET_AUTH_ENABLED ? allCodes : []).flatMap((code) => {
      const t = (ticketTypes.data ?? []).find((x) => x.id === defaultTicket);
      return t && isFreeTicket(t) ? [{ tagCode: code, ticketTypeId: t.id }] : [];
    });
    // 上次未结离店（柚子现在的规矩）：这一单里有这样的会员，写放行原因，请值班经理及以上授权一次
    const owingCodes = allCodes.filter((c) => memberOf[c]?.owing);
    // 要授权的牌先数清楚（VIP 柜、免票、上次未结，一张牌算一次）：当场授权一次最多 12 张（服务端 auth/grants.ts），超了在请经理以前就说分两单，
    // 不让经理输完密码才被拒、或授权了一样才发现发不了（FQ3）
    const needCodes = new Set([...needs.map((x) => x.code), ...freeItems.map((f) => f.tagCode), ...owingCodes]);
    const tooMany = () => {
      if (needCodes.size <= MAX_GRANT_TAGS) return false;
      toast({ tone: 'error', title: `要授权的牌（VIP 柜、免票、上次未结）一次最多 ${MAX_GRANT_TAGS} 张`, body: `这一单有 ${needCodes.size} 张要授权，分两单发` });
      return true;
    };
    if (needs.length && !grant) {
      const canAuth = !!board.data?.rules.vipOverrideEnabled;
      const pick = await kit.askFor({
        title: 'VIP 柜',
        prompt: `${needs.map((x) => x.code).join('、')} 是 VIP 柜，${needs.some((x) => x.memberId) ? '会员等级不够' : '客人不是会员'}${canAuth ? '' : '；后台没开「VIP 柜当场授权」，只能换普通柜'}`,
        options: [
          ...(canAuth ? [{ label: '店长授权，照发', sub: '值班经理及以上输账号密码', value: 'auth' }] : []),
          { label: '换成普通柜', sub: '换一张推荐区的空牌，类型、会员带过去', value: 'normal' },
        ],
      });
      if (pick === 'auth') {
        if (!tooMany()) setVipAuth(needs);
      } else if (pick === 'normal') vipToNormal(needs.map((x) => x.code));
      return;
    }
    if (freeItems.length && !grants.ticket) {
      if (tooMany()) return;
      const reason = await kit.askFor({
        title: '免票授权',
        prompt: `${freeItems.map((f) => f.tagCode).join('、')} 选了免票，要值班经理及以上当场授权。选原因，或自己敲一句`,
        options: [{ label: '1 米以下儿童', value: '1 米以下儿童' }],
        placeholder: '免票原因（至少 2 个字）',
      });
      if (reason === null) return;
      if (reason.trim().length < 2) return toast({ tone: 'error', title: '免票原因至少写 2 个字' });
      return setTicketAuth({ items: freeItems, reason: reason.trim(), vip: grant });
    }
    if (owingCodes.length && !grants.risk) {
      if (tooMany()) return;
      const reason = await kit.askFor({
        title: '上次未结离店',
        prompt: `${owingCodes.map((c) => `「${memberOf[c]!.name}」${memberOf[c]!.owing}`).join('；')}。要值班经理及以上授权放行，先选放行原因（或自己敲一句）`,
        options: riskReasons.map((r) => ({ label: r, value: r })),
        placeholder: '放行原因（至少 2 个字）',
      });
      if (reason === null) return;
      if (reason.trim().length < 2) return toast({ tone: 'error', title: '放行原因至少写 2 个字' });
      return setRiskAuth({
        memberIds: owingCodes.map((c) => memberOf[c]!.id),
        reason: reason.trim(),
        lines: [...owingCodes.map((c) => `会员「${memberOf[c]!.name}」上次未结离店：${memberOf[c]!.owing}`), `放行原因：${reason.trim()}`],
        vip: grant,
        ticket: grants.ticket,
      });
    }
    const all = SEXES.flatMap((s) =>
      plan[s].codes.map((code) => {
        const cat = catFor(code);
        const ticket = defaultTicket;
        return {
          tagCode: code,
          zone: s,
          memberId: memberOf[code]?.id ?? null,
          guestLabel: labelOf[code] ?? '',
          ...(ticket ? { ticketTypeId: ticket } : {}),
          ...(cat && cat !== cats[0] ? { category: cat } : {}),
          // 1 米以下儿童（店主 2026-12-17）：记在这张牌上的几位；没有时不带（不进请求摘要）
          ...(hosts[code]?.boys ? { boys: hosts[code]!.boys } : {}),
          ...(hosts[code]?.girls ? { girls: hosts[code]!.girls } : {}),
        };
      }),
    );
    // 要授权的牌（VIP 柜、免票）都放进第一次提交（一次授权只能用于一次办理）
    if (tooMany()) return;
    const guests = [...all.filter((g) => needCodes.has(g.tagCode)), ...all.filter((g) => !needCodes.has(g.tagCode))];
    const joined = join;
    const sent: CheckinResult['visits'] = [];
    let groupVisit = joined?.visitId ?? null;
    for (let i = 0; i < guests.length; i += MAX_GUESTS) {
      const part = guests.slice(i, i + MAX_GUESTS);
      const first = i === 0;
      const partKids = { boys: part.reduce((n, g) => n + (g.boys ?? 0), 0), girls: part.reduce((n, g) => n + (g.girls ?? 0), 0) };
      const target = groupVisit;
      const done = await op.submit((key) => ({
        url: '/api/frontdesk/checkins',
        body: {
          clientKey: key,
          joinVisitId: target,
          guests: part,
          vipGrantId: first && needs.length && grant ? grant.grantId : null,
          ticketGrantId: first && freeItems.length && grants.ticket ? grants.ticket.grantId : null,
          ...(first && owingCodes.length && grants.risk ? { riskGrantId: grants.risk.grantId } : {}),
        },
        tagCodes: part.map((g) => g.tagCode),
        summary: `接待 ${part.length} 位${kidsCount(partKids) ? `，登记 1 米以下儿童 ${kidsLabel(partKids)}` : ''}${guests.length > part.length ? `（这一单共 ${guests.length} 位，第 ${i / MAX_GUESTS + 1} 次提交）` : ''}${joined ? `（加到 ${joined.lead} 这一组）` : ''}${first && needs.length && grant ? `，VIP 柜 ${needs.map((x) => x.code).join('、')} 由${grant.approverName}授权` : ''}${first && freeItems.length && grants.ticket ? `，${freeItems.map((f) => f.tagCode).join('、')} 免票由${grants.ticket.approverName}授权` : ''}${first && owingCodes.length && grants.risk ? `，上次未结离店由${grants.risk.approverName}授权放行` : ''}`,
        amount: null,
      }));
      if (!done) break;
      sent.push(...done.visits);
      groupVisit ??= done.visits[0]?.id ?? null;
    }
    if (sent.length) settle(sent, joined);
  };
  /** 发完之后：全发出去了就清空这一单；只发出去一部分（一单超过 MAX_GUESTS 位分几次提交、后面几次没成）就把没发的留在接待单里，再按 Enter 接着发，并进同一组 */
  const settle = (sent: CheckinResult['visits'], joined: typeof join) => {
    refresh(sent.map((x) => x.id));
    const got = new Set(sent.map((x) => x.tagCode));
    const codes = sent.map((x) => x.tagCode);
    const lead = [...codes].sort(byCode)[0]!;
    if (allCodes.every((c) => got.has(c))) {
      const kidsSaid = kidsCount(small) ? `登记 1 米以下儿童 ${kidsLabel(small)}，记在 ${Object.keys(hosts).join('、')}` : '';
      toast({
        tone: 'success',
        title: `已发 ${codes.length} 张：${codes.slice(0, 6).join('、')}${codes.length > 6 ? ' 等' : ''}`,
        body: [joined ? `加到主牌 ${joined.lead} 这一组` : codes.length > 1 ? `同一组，主牌 ${lead}` : '', kidsSaid].filter(Boolean).join('；') || undefined,
      });
      clear();
      setGroupCur(0);
      return;
    }
    const left = leftAfterPartial(plan, got);
    const rest = left.manual;
    const keep: Record<string, string> = {};
    for (const c of [...rest.male, ...rest.female]) keep[c] = catFor(c);
    setCatSt({ counts: {}, pinned: keep });
    setCatMode(false);
    setManual(rest);
    setBuf(left.buf);
    // 记在已发出去的牌上的儿童已经登记了；记在没发的牌上的留下，接着发时再记
    setSmall(kidsLeftAfterPartial(hosts, got));
    setPref({ male: null, female: null });
    setJoin({ visitId: joined?.visitId ?? sent[0]!.id, lead: joined?.lead ?? lead });
    setGroupCur(0);
    toast({ tone: 'error', title: `已发 ${codes.length} 张，还有 ${rest.male.length + rest.female.length} 张没发出去`, body: '没发的还在接待单里；看清原因后再按 Enter 接着发，会并进同一组' });
  };
  /**
   * 点一张空牌、手输牌号、滴卡：算进这一单（等于感应）；替掉一张自动分的，没有可替的就多一位。
   * 没在接待时是一张在店的牌：打开它的客人卡。收下了（进了这一单、或打开了客人卡）返回 true；不能发、找不到的写原因，返回 false
   */
  const sense = async (raw: string): Promise<boolean> => {
    senseWhy.current = null;
    const typed = normalizeTagCode(raw);
    let t = tags.find((x) => x.code === typed);
    if (!t) {
      // 柚子原有：敲牌号末几位就能找；只对上一张直接用，对上几张就问是哪一张
      const hits = matchTags(tags, raw);
      const one = uniqueTagMatch(tags, raw);
      if (one) t = one;
      else if (hits.length > 1) {
        const picked = await askTag('any', {
          title: '找牌',
          prompt: `「${typed}」对上 ${hits.length} 张${hits.length > 9 ? '（只列前 9 张，多敲一位更准）' : ''}，是哪一张？`,
          options: hits.slice(0, 9).map((x) => ({
            label: x.code,
            sub: x.visit ? `在用 · ${x.visit.memberName ?? (x.visit.guestLabel || ZONE_LABELS[x.zone].short)}` : (tagBlockedText(x) ?? `${ZONE_LABELS[x.zone].short} · 空闲`),
            value: x.code,
          })),
        });
        if (!picked) return false;
        t = tags.find((x) => x.code === picked);
      }
    }
    const no = (n: Parameters<typeof toast>[0]) => {
      senseWhy.current = { tone: n.tone === 'info' ? 'warn' : 'error', text: n.body ? `${n.title}：${n.body}` : n.title };
      toast(n);
      return false;
    };
    if (!t) return no({ tone: 'error', title: `没有牌号 ${typed}`, body: '不在号段里' });
    const code = t.code;
    if (t.visit) {
      const i = groups.findIndex((g) => g.tags.some((x) => x.code === code));
      if (!serving && i >= 0) {
        setGroupCur(i);
        setBuf({ male: '', female: '' });
        setTodoOpen(false);
        setCardId(t.visit.id);
        return true;
      }
      return no({ tone: 'error', title: `${code} 正在使用，不能再发` });
    }
    const blocked = tagBlockedText(t);
    if (blocked || !tagIssuable(t)) return no({ tone: 'error', title: `${code} 现在不能发`, body: blocked ?? '换一张' });
    if (t.zone !== 'male' && t.zone !== 'female') return no({ tone: 'error', title: `${code} 是${ZONE_LABELS[t.zone].title}的牌`, body: '这一页只发男宾、女宾的牌' });
    const s: Sex = t.zone;
    if (manual[s].includes(code)) return no({ tone: 'info', title: `${code} 已经在这一单里了` });
    if (t.lockerFault) {
      const fault = t.lockerFault;
      const faultName = lockerFaultLabel(fault);
      const seq = ++faultAskSeq.current;
      faultAskRef.current = code;
      setFaultAskCode(code);
      senseWhy.current = { tone: 'warn', text: `${code} 当前${faultName}，请按下方提示处理或直接刷下一张好牌` };
      // 不阻塞 sense / useDeskCardSwipe 串行队列：员工看到下方红框问句后可直接顺手刷下一张好牌自动换牌
      void (async () => {
        let decision: string | null = null;
        try {
          decision = await kit.askFor(buildFaultTagAsk(t, can('frontdesk.tags')));
        } finally {
          if (faultAskSeq.current === seq) {
            faultAskRef.current = null;
            setFaultAskCode(null);
          }
        }
        if (faultAskSeq.current !== seq) return;
        if (decision === 'repair') {
          try {
            await api.post(`/api/frontdesk/tags/${t.id}/service`, { status: 'repair', note: faultRepairNote(fault) });
            refresh();
            setSwipeMsg({ tone: 'warn', text: `已拒收 ${code} 并标为维修中，请抽出放入待修盒后换牌` });
            toast({ tone: 'info', title: `已拒收 ${code} 并标为维修中`, body: '请把这张手牌抽出放入待修盒，换一张好牌再刷' });
          } catch (e) {
            const m = `${errorMessage(e)}；请先放入待修盒并换一张好牌`;
            setSwipeMsg({ tone: 'error', text: `${code} 已拒收，但标为维修中失败：${m}` });
            toast({ tone: 'error', title: `${code} 已拒收，但标为维修中失败`, body: m });
          }
          return;
        }
        if (decision !== 'force') {
          setSwipeMsg({ tone: 'warn', text: `已拒收 ${code}（${faultName}），请抽出放入待修盒并换一张好牌` });
          return;
        }
        const cur = manualRef.current[s];
        if (!cur.includes(code)) {
          const next = [...cur, code];
          setManual((m) => (m[s].includes(code) ? m : { ...m, [s]: [...m[s], code] }));
          setBuf((b) => nextBufAfterManualAdd(b, s, next.length));
        }
        setFocus(s);
        setSwipeMsg({ tone: 'ok', text: `${code}（${faultName}）已按应急加入本单` });
        toast({ tone: 'info', title: `${code}（${faultName}）已按应急加入本单`, body: '发给客人前请确认柜锁可开或安排工作人员协助' });
      })();
      return false;
    }
    const next = [...manual[s], code];
    setManual({ ...manual, [s]: next });
    if (next.length > countFor(s)) setBuf((b) => ({ ...b, [s]: String(next.length) }));
    else setBuf((b) => ({ ...b, [focus]: b[focus].length >= 3 ? '' : b[focus] }));
    setFocus(s);
    return true;
  };
  const rotate = (delta: number) => {
    const s = focus;
    if (!countFor(s) && !manual[s].length) return toast({ tone: 'info', title: `先输${ZONE_LABELS[s].title}人数，再换区` });
    const order = areas.filter((a) => a.zone === s && a.state !== 'full').map((a) => a.area);
    if (order.length < 2) return toast({ tone: 'info', title: `${ZONE_LABELS[s].title}只有一个区能发` });
    const cur = pref[s] ?? plan[s].areas[0] ?? order[0]!;
    const next = order[(order.indexOf(cur) + delta + order.length) % order.length]!;
    setPref({ ...pref, [s]: next });
    const a = areas.find((x) => x.zone === s && x.area === next);
    const need = Math.max(countFor(s), manual[s].length);
    if (a && a.free < need) toast({ tone: 'info', title: `${areaLabel(next)}只剩 ${a.free} 张`, body: '其余接着分到推荐的下一个区' });
  };
  const type = (ch: string) => {
    op.clearError();
    setBuf((b) => {
      const v = (b[focus] + ch).slice(0, 6);
      return { ...b, [focus]: v };
    });
  };

  // 全页按键（照 demo）：数字输人数；Tab 换男 / 女；← → 换区；Enter 发牌；Esc 清空；F7 切视图；没在接待时 ↑↓ 选右边的组
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 先等着的那一下数字键（见 guard）：又来了字 = 读卡器在打，那一下不算（上面捕获阶段已经取消了）；人按了回车等别的键，先把那一下做了
      if (guard.pending() && e.target !== inputRef.current) {
        if (e.key.length === 1 || e.key === 'Escape') guard.cancel();
        else if (e.key !== 'Shift') {
          guard.flush();
          if (e.key === 'Enter') return e.preventDefault();
        }
      }
      if (document.querySelector('[role="dialog"]')) return;
      // 就地问一句有选项、光标不在输入框里：数字键选哪一项也先等一下
      const opt = kit.ask && e.target !== inputRef.current && !e.metaKey && !e.ctrlKey && !e.altKey && /^[1-9]$/.test(e.key) ? kit.ask.options?.[Number(e.key) - 1] : undefined;
      if (opt) {
        e.preventDefault();
        return guard.defer(() => kit.done(opt.value));
      }
      if (kit.onWindowKey(e)) return;
      if (/^F([1-9]|1[0-2])$/.test(e.key)) {
        e.preventDefault();
        const k = KEYS.find((x) => x.key === e.key);
        if (e.key === 'F7') return setView((v) => (v === 'areas' ? 'tags' : 'areas'));
        if (e.key === 'F2') return void cmdGuest();
        if (e.key === 'F4') return void cmdMember();
        if (e.key === 'F3') return void quickNote();
        if (e.key === 'F8') return void openCard();
        if (e.key === 'F9') {
          if (serving) return toast({ tone: 'info', title: '先把这一单发完，或按 Esc 清空，再看客人待处理' });
          setCardId(null);
          setTodoId(null);
          setTodoTab('open');
          return setTodoOpen((x) => !x);
        }
        if (!k) return toast({ tone: 'info', title: '这一页的快捷键', body: KEYS.map(keyText).join('　') });
        // 8.3.23 起旧版删了（QM9）：没接上的键只说暂未开放，不再叫去旧版；前台体验 12 起带一句现在去哪办
        return toast({ tone: 'info', title: `「${k.name}」暂未开放`, body: k.where });
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target) && e.target !== inputRef.current) return;
      // 客人卡开着：数字键 = 卡上的动作；客人待处理开着：↑↓ 选，回车「已处理」（没有这个权限的打开客人卡）；Esc 关掉
      if (!serving && (cardId !== null || todoOpen) && !buf.male && !buf.female && !kidMode) {
        if (e.key === 'Escape') {
          setCardId(null);
          setTodoOpen(false);
          return;
        }
        if (cardId !== null && cv && /^[1-9]$/.test(e.key) && CARD_ACTS[Number(e.key) - 1]) {
          e.preventDefault();
          const act = CARD_ACTS[Number(e.key) - 1]!;
          // 卡号里的数字不能把卡上的动作按下去（例如 7 带到收银台）：先等一下，后面没跟着字才做
          return guard.defer(() => act.run(cv));
        }
        if (todoOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
          e.preventDefault();
          if (todoTab === 'done') return;
          return setTodoId(pending[Math.max(0, Math.min(pending.length - 1, pendingAt + (e.key === 'ArrowDown' ? 1 : -1)))]?.visitId ?? null);
        }
        if (todoOpen && e.key === 'Enter') {
          e.preventDefault();
          const g = pending[pendingAt];
          if (!g || todoTab === 'done' || handleOp.locked) return;
          if (canHandle) return void handleGuest(g);
          return g.leftAt ? undefined : openGuest(g.visitId);
        }
        if (cardId !== null && /^[0-9]$/.test(e.key)) return;
      }
      // 类型格里：← → 换类型，敲数字 = 这一类几位，退格清掉
      if (inCat && (/^[0-9]$/.test(e.key) || e.key === 'Backspace' || e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        if (e.key === 'Backspace') {
          typeCat(null);
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') setCatCur((c) => (c + (e.key === 'ArrowRight' ? 1 : typeCats.length - 1)) % typeCats.length);
        else typeCat(e.key);
        return;
      }
      // 「＋ 儿童」人数框开着：敲数字 = 这一行几位，退格 = 0，← → ↑ ↓ 换男童 / 女童，Tab 从男童到女童再到下一格，回车 / Esc 收起
      if (kidMode) {
        if (/^[0-9]$/.test(e.key) || e.key === 'Backspace') {
          e.preventDefault();
          return setKid(kidSex, e.key === 'Backspace' ? 0 : Number(e.key));
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          return setKidSex((x) => (x === 'male' ? 'female' : 'male'));
        }
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault();
          return setKidMode(false);
        }
        if (e.key === 'Tab' && (e.shiftKey ? kidSex === 'female' : kidSex === 'male')) {
          e.preventDefault();
          return setKidSex(e.shiftKey ? 'male' : 'female');
        }
      }
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        type(e.key);
      } else if (/^[a-zA-Z]$/.test(e.key) && (codeMode || buf[focus] === '' || shownManualCount(focus))) {
        e.preventDefault();
        // 格子里是进单以后写的人数：先清掉再收，字母开头的当成新的牌号（原来字母被丢、数字接在人数后面，#820）；进单的牌不动，人数照张数算
        if (!codeMode) setBuf((b) => ({ ...b, [focus]: '' }));
        type(e.key.toUpperCase());
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        setBuf((b) => ({ ...b, [focus]: b[focus].slice(0, -1) }));
      } else if (e.key === 'Tab') {
        e.preventDefault();
        if (codeMode) setBuf((b) => ({ ...b, [focus]: '' }));
        // Tab / Shift+Tab：男 → 女 → 儿童 →「按类型分人数」→ 男
        const seq: (Sex | 'kid' | 'cat')[] = ['male', 'female', 'kid', ...(typeCats.length > 1 ? (['cat'] as const) : [])];
        const at = inCat ? 'cat' : kidMode ? 'kid' : focus;
        const next = seq[(seq.indexOf(at) + (e.shiftKey ? seq.length - 1 : 1)) % seq.length]!;
        if (next === 'kid') pickKid(e.shiftKey ? 'female' : 'male');
        else if (next !== 'cat') {
          setCatMode(false);
          setKidMode(false);
          setFocus(next);
        } else if (allCodes.length) {
          setKidMode(false);
          setCatMode(true);
          // 第一类（普通）是剩下的人：进类型格时先落在第二类
          if (catCur % typeCats.length === 0) setCatCur(1);
        } else {
          toast({ tone: 'info', title: '先输入人数或感应手牌，再按类型分人数' });
          setKidMode(false);
          setFocus(e.shiftKey ? 'female' : 'male');
        }
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        rotate(e.key === 'ArrowRight' ? 1 : -1);
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && serving) {
        e.preventDefault();
        shiftAllCat(e.key === 'ArrowDown' ? 1 : -1);
      } else if (e.key === 'Delete' && !serving && !join && group) {
        e.preventDefault();
        void cmdCancel(group);
      } else if ((e.key === '+' || e.key === '=') && !serving && group) {
        e.preventDefault();
        cmdJoin(group);
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !serving) {
        e.preventDefault();
        setGroupCur((c) => Math.max(0, Math.min(groups.length - 1, c + (e.key === 'ArrowDown' ? 1 : -1))));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (codeMode) void sense(buf[focus]);
        else void issue();
      } else if (e.key === 'Escape') {
        if (op.locked) return;
        if (serving || buf.male || buf.female) clear(true);
        else if (join) {
          setJoin(null);
          toast({ tone: 'info', title: '不加人了' });
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  /** 找客人、锁牌框开着时，牌号框（找客人的查找框）里的读卡也收：找客人 = 打开这张牌的客人卡，锁牌 = 填进牌号框 */
  const TOOL_INPUTS = '[data-testid="find-guest-input"], [data-testid="tag-lock-code"]';
  /** 滴卡在就地问一句里：照问的是哪一种牌号填进去 */
  const swipeIntoAsk = (hit: DeskCardHit): boolean => {
    const ta = tagAskNow();
    if (!ta) return false;
    const t = tags.find((x) => x.code === hit.code);
    const say = (text: string) => {
      onSwipeMessage({ tone: 'error', text });
      return false;
    };
    if (ta.kind === 'order' && !allCodes.includes(hit.code)) return say(`${hit.code} 不在这一单里；刷这一单里的牌，或按数字键选`);
    if (ta.kind === 'inStore' && !t?.visit && hit.found?.state !== 'in_use') return say(`${hit.code} 不在店里；刷在店客人的牌`);
    if (ta.kind === 'group' && !ta.codes?.includes(hit.code)) return say(`${hit.code} 不在这一组里；刷这一组里的牌，或按数字键选`);
    kit.done(hit.code);
    return true;
  };
  const swipeIntoTool = (hit: DeskCardHit): boolean => {
    if (tool?.kind === 'lock') {
      const el = document.querySelector<HTMLInputElement>('[data-testid="tag-lock-code"]');
      if (!el) return false;
      restoreField({ el, value: hit.code, selStart: null, selEnd: null });
      return true;
    }
    const t = tags.find((x) => x.code === hit.code);
    if (!t?.visit) {
      onSwipeMessage({ tone: 'error', text: `${hit.code} 不在店里：找客人只找在店的` });
      return false;
    }
    openGuest(t.visit.id);
    return true;
  };
  const onSwipeMessage = (m: CardMessage) => {
    setSwipeMsg(m);
    toast({ tone: m.tone === 'ok' ? 'success' : m.tone === 'warn' ? 'info' : 'error', title: m.text });
  };
  const inTool = tool?.kind === 'find' || tool?.kind === 'lock';
  // 一个读卡器：男 / 女数量框里滴卡只记张数、接待单列出牌号（就是 sense：按刷到的牌的分区记男或女、顶替自动分的牌）
  useDeskCardSwipe<{ buf: Record<Sex, string>; small: VisitKids; catSt: CatState; askText: string }>({
    // 授权框、换牌框（里面有柚子现成的刷卡框）、自检、手牌待处理开着时不收
    active: !vipAuth && !ticketAuth && !riskAuth && !swapDlg && (!tool || inTool),
    paused: op.locked
      ? '这一单正在发牌（或在等结果），刷卡没有读；处理完再刷'
      : kit.ask && !tagAskNow() && !faultAskRef.current
        ? `正在「${kit.ask.title}」这一步，刷卡没有读；先回车或 Esc 结束这一步`
        : null,
    opKey: faultAskCode ? `fault:${faultAskCode}` : tagAskNow() ? `ask:${kit.ask?.title}:${kit.ask?.prompt}` : inTool ? `tool:${tool?.kind}` : `order:${orderSeq}`,
    isTagCode: (c) => tags.some((t) => t.code === c),
    // 同一张接待单里刷过的（已在单里的）不再读
    isDuplicate: (c) => (!kit.ask || !!faultAskRef.current) && !inTool && (manual.male.includes(c) || manual.female.includes(c)),
    check: (f) => {
      if ((kit.ask && !faultAskRef.current) || inTool) return null;
      // 接待单空着时刷一张在店的牌：等于敲在店牌号，打开客人卡
      if (f.state === 'in_use' && !serving) return null;
      const p = cardProblem(f, null, (z) => ZONE_LABELS[z].title);
      // cardProblem 的话有的已经带「请换一张」：接着说「再刷，或手输牌号」，不再重复一遍「换一张牌」
      if (p) return { tone: 'error', text: p.endsWith('请换一张') ? `${p}再刷，或手输牌号` : `${p}；可以换一张牌再刷，或手输牌号` };
      if (f.tag.zone !== 'male' && f.tag.zone !== 'female') return `手牌 ${f.tag.code} 是${ZONE_LABELS[f.tag.zone].title}牌，这一页只发男宾、女宾的牌`;
      return null;
    },
    snapshot: () => ({ buf, small, catSt, askText: kit.text }),
    restore: (x) => {
      askHold.forget();
      setBuf(x.buf);
      setSmall(x.small);
      setCatSt(x.catSt);
      if (kit.ask && kit.text !== x.askText && !/^[1-9]$/.test(x.askText)) kit.onInput(x.askText);
    },
    accept: (t) => defaultSwipeTarget(t) || (t instanceof Element && !!t.closest(TOOL_INPUTS)),
    onTag: async (hit) => {
      const faultAct = faultSwipeAction(faultAskRef.current, hit.code);
      if (faultAct === 'same') {
        onSwipeMessage({ tone: 'warn', text: `${hit.code} 仍是故障牌：请换下一张好牌，或按下方选项处理` });
        return false;
      }
      if (faultAct === 'switch') {
        faultAskSeq.current += 1;
        faultAskRef.current = null;
        setFaultAskCode(null);
        kit.done('skip');
      } else if (kit.ask) {
        return swipeIntoAsk(hit);
      }
      if (inTool) return swipeIntoTool(hit);
      const ok = await sense(hit.code);
      setSwipeMsg(ok ? { tone: 'ok', text: `刷到 ${hit.code}` } : (senseWhy.current ?? null));
      return ok;
    },
    onMessage: onSwipeMessage,
  });

  // 上面两块的回调（见 AreasPane）：typedCount 变了 plan 一定跟着变，两块照样重画
  const stableTypedCount = useStableFn(typedCount);
  const stableSense = useStableFn(sense);
  const stableCancel = useStableFn(cmdCancel);
  const stableJoin = useStableFn(cmdJoin);

  const stats = board.data?.stats;
  const group = groups[Math.min(groupCur, Math.max(0, groups.length - 1))];

  // 侧栏的导航表里没有这一页（docs/FRONTLINE.md 第 5 节：新版先放新地址），门店外壳不会替它按权限拦，这里自己拦：规矩同外壳对旧版的（AppShell）
  if (!can('frontdesk.read')) return <Navigate to="/crm" replace />;
  return (
    <div className="flex h-full min-h-0 flex-col bg-paper" data-testid="issue-desk">
      <header className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-1 border-b border-line bg-paper-2 px-6 py-2.5">
        <h1 className="text-[16px] font-bold">发卡台</h1>
        <FrontdeskTabs current="issue" />
        <span className="text-[12.5px] text-ink-3">
          {session.storeName} · {session.staff.displayName}
        </span>
        {stats && <IssueDeskStats stats={stats} />}
        <span className="ml-auto flex flex-wrap items-center gap-1.5" data-testid="issue-tools">
          {(
            [
              // 客人待处理同 F9（正在接待时一样先提示）；角标为 0 时不显示
              { kind: 'todos', label: '客人待处理', count: pending.length, urgent: true, countId: 'guest-pending-count' },
              { kind: 'exceptions', label: '手牌待处理', count: board.data?.stats.toRecover ?? 0, countId: 'tag-pending-count' },
              { kind: 'find', label: '找客人' },
              { kind: 'checks', label: '自检' },
            ] satisfies IssueTool[]
          ).map((x: IssueTool) => (
            <button
              key={x.kind}
              type="button"
              onClick={() => (x.kind === 'todos' ? window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F9', bubbles: true })) : setTool({ kind: x.kind }))}
              className="flex h-8 items-center rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
              data-testid={`tool-${x.kind}`}
            >
              {x.label}
              {!!x.count && (
                <span className={cn('num ml-1 rounded-full px-1.5 text-[12px] font-bold', x.urgent ? 'bg-clay text-white' : 'bg-yuzu text-on-bright')} data-testid={x.countId}>
                  {x.count > 99 ? '99+' : x.count}
                </span>
              )}
            </button>
          ))}
        </span>
      </header>

      <main className="@container flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-4 overflow-y-auto p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
        {/* 左上：手牌区域（区域 / 手牌两个视图） */}
        <AreasPane
          board={board}
          tags={tags}
          areas={areas}
          plan={plan}
          focus={focus}
          view={view}
          setView={setView}
          areaTab={areaTab}
          setAreaTab={setAreaTab}
          serving={serving}
          typedCount={stableTypedCount}
          manual={manual}
          pref={pref}
          setPref={setPref}
          mine={mine}
          now={now}
          sense={stableSense}
          cardId={cardId}
          companions={companions}
          issuing={held.texts}
        />

        {/* 右上：在店已登记（一组一行，主牌打头） */}
        <GroupsPane
          board={board}
          groups={groups}
          group={group}
          serving={serving}
          cats={cats}
          now={now}
          cancelling={cancelling}
          setGroupCur={setGroupCur}
          cmdCancel={stableCancel}
          cmdJoin={stableJoin}
        />
      </main>

      {/* 底部：左输入区 + F 键，右接待单 */}
      <footer className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-3 pb-4 lg:px-6" data-testid="issue-bar">
        <IssueDeskInput
          kit={kit}
          inputRef={inputRef}
          toast={toast}
          focus={focus}
          setFocus={(x) => {
            setKidMode(false);
            setFocus(x);
          }}
          setCatMode={setCatMode}
          stepCat={stepCat}
          kid={{ kids: small, row: kidSex, open: kidMode, pick: pickKid, close: () => setKidMode(false), set: setKid }}
          codeMode={codeMode}
          inCat={inCat}
          serving={serving}
          join={join}
          buf={buf}
          plan={plan}
          cats={typeCats}
          allCodes={allCodes}
          curCat={curCat}
          catFor={catFor}
          view={view}
          onAskInput={askHold.onInput}
          onAskKey={askHold.onInputKey}
          swipeMsg={swipeMsg}
          askAlert={Boolean(faultAskCode)}
        />

        <div className="w-full min-w-0 lg:w-[520px]" data-testid="issue-order" aria-label="接待单">
          {/* 发牌有一笔没收到结果（刷新页面以后接待单是空的）：照样显示接待单这一块，处理面板在里面 */}
          {!showOrder && todoOpen ? (
            <div className="max-h-[46vh] overflow-y-auto rounded-[14px] border border-line-strong bg-card px-4 py-3" data-testid="todo-panel">
              <IssueDeskTodos
                tab={todoTab}
                setTab={setTodoTab}
                list={pending}
                at={pendingAt}
                setAt={setTodoId}
                now={now}
                canHandle={canHandle}
                op={handleOp}
                onHandle={(g) => void handleGuest(g)}
                onResolved={(x) => after(x, '客人待处理：记上了')}
                onOpen={openGuest}
              />
            </div>
          ) : !showOrder && cardId !== null ? (
            <div className="max-h-[46vh] overflow-y-auto rounded-[14px] border border-line-strong bg-card px-4 py-3" data-testid="guest-card">
              <IssueDeskGuestCard
                cv={cv}
                bv={tags.find((t) => t.visit?.id === cardId)?.visit ?? null}
                card={card}
                cats={cats}
                now={now}
                acts={CARD_ACTS}
                incidentOp={incidentOp}
                swapOp={swapOp}
                kidsOp={kidsOp}
                after={after}
              />
              <PendingPanel op={member.detachOp} onResolved={(x) => after(x, '撤下会员处理好了')} />
            </div>
          ) : !showOrder ? (
            <div className="hidden rounded-[14px] border border-dashed border-line-strong px-4 py-3 text-[12.5px] text-ink-3 md:block">
              <p className="font-semibold text-ink-2">接待单是空的</p>
              <p className="mt-1">敲男宾人数，Tab 到女宾再敲；页面按推荐的区自动分牌。手里拿的不是页面分的那张：直接刷这张牌（或到「手牌」视图点它），刷到的牌顶替页面分的。Enter 发牌，Esc 清空。</p>
            </div>
          ) : (
            <div className="rounded-[14px] border border-line-strong bg-card px-4 py-3">
              <IssueDeskOrder
                op={op}
                tags={tags}
                areas={areas}
                plan={plan}
                allCodes={allCodes}
                mine={mine}
                manual={manual}
                pref={pref}
                setPref={setPref}
                now={now}
                join={join}
                cats={typeCats}
                kids={small}
                hosts={hosts}
                catFor={catFor}
                pickCat={pickCat}
                inCat={inCat}
                curCat={curCat}
                cycleCat={cycleCat}
                memberOf={memberOf}
                labelOf={labelOf}
                guestRules={guestRules}
                vipMemberOnly={!!board.data?.rules.vipMemberOnly}
                settle={settle}
                issue={issue}
              />
            </div>
          )}
        </div>
      </footer>
      {member.node /* 收银台改版 ⑦：消费密码、按手机号挂与撤下会员的授权 */}
      <AuthorizeDialog
        open={!!vipAuth}
        request={{ purpose: 'vip_tag', scope: { tags: vipAuth ?? [] } }}
        lines={(vipAuth ?? []).map((x) => `${memberOf[x.code] ? `会员 ${memberOf[x.code]!.name}` : '非会员'} · VIP 柜 ${x.code}（第 ${tags.find((t) => t.code === x.code)?.vipLevel ?? ''} 级）`)}
        onClose={() => setVipAuth(null)}
        onGranted={(g) => {
          setVipAuth(null);
          void issue({ vip: g });
        }}
      />
      <AuthorizeDialog<CheckinRiskGrantRequest>
        open={!!riskAuth}
        request={{ purpose: 'checkin_risk', scope: { kind: 'checkin', memberIds: riskAuth?.memberIds ?? [], reason: riskAuth?.reason ?? '' } }}
        lines={riskAuth?.lines ?? []}
        onClose={() => setRiskAuth(null)}
        onGranted={(g) => {
          const carry = { vip: riskAuth?.vip, ticket: riskAuth?.ticket };
          setRiskAuth(null);
          void issue({ ...carry, risk: g });
        }}
      />
      <AuthorizeDialog<TicketGrantRequest>
        open={!!ticketAuth}
        request={{ purpose: 'ticket_discount', scope: { items: ticketAuth?.items ?? [], reason: ticketAuth?.reason ?? '' } }}
        lines={[`手牌 ${(ticketAuth?.items ?? []).map((f) => f.tagCode).join('、')} · 免票`, `原因：${ticketAuth?.reason ?? ''}`]}
        onClose={() => setTicketAuth(null)}
        onGranted={(g) => {
          const vip = ticketAuth?.vip;
          setTicketAuth(null);
          void issue({ vip, ticket: g });
        }}
      />
      <ChecksDialog open={tool?.kind === 'checks'} onClose={() => setTool(null)} />
      {tool?.kind === 'exceptions' && (
        <TagExceptionsDialog
          open
          onClose={() => setTool(null)}
          onRegister={() => setTool({ kind: 'lock', lockKind: 'unreturned' })}
          onDone={(message) => {
            refresh();
            toast({ tone: 'success', title: message });
          }}
        />
      )}
      <FindGuestDialog open={tool?.kind === 'find'} tags={tags} onClose={() => setTool(null)} onPick={openGuest} />
      {tool?.kind === 'lock' && (
        <TagLockDialog
          open
          tags={tags}
          initialKind={tool.lockKind}
          onClose={() => setTool(null)}
          onDone={(message) => {
            setTool(null);
            refresh();
            toast({ tone: 'success', title: message });
          }}
        />
      )}
      {cv && swapDlg && (
        <SwapDialog
          open
          visit={cv}
          tags={tags}
          rules={board.data?.rules}
          onClose={() => setSwapDlg(false)}
          onDone={(x) => {
            setSwapDlg(false);
            after(x, `已换牌，现在是 ${x.tag.code}`);
          }}
        />
      )}
    </div>
  );
}
