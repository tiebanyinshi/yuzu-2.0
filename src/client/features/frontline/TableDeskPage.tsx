/**
 * 前端线第三波第 3 组：桌台新版（docs/FRONTLINE.md 第 5、9 节）。8.3.25 起换到餐饮的「桌台」页签 /crm/dining/tables、旧版删了
 * （店主 2026-12-03 QM9、QM10），/crm/new/tables 与 /crm/dining/tables-old 跳过来（查询参数照带）。
 * 照「收银员工作台」demo 的桌台页整页重做，不弹窗（只有柚子的「当场授权」与「组合收款 / 优惠 / 免单」用柚子现成的对话框）；
 * 验收单 docs/FRONTLINE_TABLES.md，要主线补的 docs/FRONTLINE_TABLES_API.md。
 *
 * 需求方 2026-12-01 定：
 *   1 A 按区域：散桌、包厢挂手牌（开台感应主牌，收银台一起结），吧台座不用手牌、在桌台结——开台记主牌、菜挂手牌、区域配置要主线补：
 *       主牌照样认卡、填进去，先写进称呼（「主牌 A8061」），账照旧记在桌上、在这一页结（tableDeskModel 的 payModeOf）；
 *       没有手牌的客人空着回车两次也能开；收银台结这张主牌时提醒桌上还有多少没结、跳得过来（试营业前排查，2026-12-31）；
 *   2 A 退菜合并规则：按出品状态分、制作中撤单、提交审批要主线补（入口在，写「暂未开放」）；现成的照柚子：选责任、写原因、按金额分级；
 *   3 A 照柚子当场授权（AuthorizeDialog）；4 A 厨房出餐以后才能划，份数一次输（serve 接口收 quantity）；
 *   5 A 「待催」一个数（餐饮规则 warnMinutes，默认 15）；6 A 转台原因必填、数字键选；7 A 撤台原因、维修预计恢复时间都必填、给快捷项；
 *   8 A 开台不问称呼、会员，F5 第三步再登记。
 *
 * 版面：左边桌台看板（按区域分段、按区筛），右边「刚刚」「选中这桌」「要常看的」「这一页的规矩」；底部左是整页唯一的输入框和一排键，
 * 右是「就地问一句」与「结果待确认」。接口都是柚子现成的（tables.ts、tables-v8115.ts、dining.ts、table-charges.ts），服务端一行没动；
 * 开台、清台、维修、恢复、并台、拆台、结账带操作编号走「结果待确认」（features/frontdesk/pending.tsx）。
 * 认刷卡用新版共用的 deskCard.ts（useDeskCardSwipe）：底部输入框（找手牌在哪桌）、开台「感应主牌」那一问都认，光标在不在框里都认。
 *
 * 8.3.25（餐饮第 4 步，店主 D4/D5、QM10）照旧版桌台页签补齐（docs/FRONTLINE_TABLES.md 第 7 节）：挂账中的单（结账、返台）、
 * 待清台的桌返台补低消、结账记录（补打、反结账，柚子的 CheckoutRecordsDialog）、拼台的另一张单、单道菜等叫 / 加急 / 打包、
 * 看小票、合并结账、用券、¥0 结账、低消补足和每桌的服务费 / 房费 / 低消说明、「桌台账单」、待办数；横幅「去处理」带 ?resume=
 * 的五类（开台、结账、改状态、并台、返台）都在右下「结果待确认」里处理（结账、转挂账、返台在 tableDeskPay.ts，F8 在 tableDeskMore.ts）。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import type { CheckoutDetail } from '@shared/checkout';
import { DEFAULT_DINING_RULES, type PendingDish, type TableSessionDetail, type TablesBoard } from '@shared/dining';
import type { TableActionResult } from '@shared/dining-v8115';
import type { FrontdeskBoard } from '@shared/frontdesk';
import { tableTodos } from '@shared/frontdesk-v8117';
import type { LineVoidGrantRequest } from '@shared/grants';
import { formatYuan } from '@shared/money';
import type { MemberSummary } from '@shared/types';
import { api, errorMessage } from '../../lib/api';
import { TABLE_WORDS, useHeldSpots } from './deskHeld';
import { sendRush } from './rushOps';
import { useLivePoll } from '../../lib/livePoll';
import { memberByCode } from '../../lib/queries';
import { useCan, useSession } from '../../lib/session';
import { cn, formatDateTime } from '../../lib/utils';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Kbd, Notice, Skeleton } from '../../components/ui';
import { NoPaperNotice } from '../dining/NoPaperNotice';
import { TableCheckoutDialog } from '../dining/TableCheckoutDialog';
import { CheckoutRecordsDialog } from '../frontdesk/CheckoutDialog';
import { tablesKey, tableSessionKey, useDiningMenu, useServerNow, useTableSession, useTablesBoard } from '../dining/queries';
import { DeskPresenceNote } from '../frontdesk/DeskPresence';
import { PendingPanel, useFrontdeskOp, useFrontdeskPending } from '../frontdesk/pending';
import { useShiftReady } from '../shift/ShiftGate';
import { useDeskCardSwipe, type CardMessage } from './deskCard';
import { useDigitPick } from './deskDigitPick';
import { useDeskKeys } from './deskKeys';
import { useLatestOnly } from './deskLatest';
import { useRowPick } from './deskRowPick';
import { DeskInput, pressKey, typeIntoInput, useAsk } from './deskKit';
import { useRedraw, useWaitingWatch } from './deskPendingFlow';
import { PendingBox, PendingReopen, RulesBox } from './deskSideParts';
import { FRONTLINE_PATHS } from './frontlinePaths';
import { orderCardLookup } from './orderDeskCard';
import { addonsUnder, heldIn, rushOf, servedText, servePlan, serveRow } from './tableDeskAddons';
import { buildTableDetailView } from './tableDeskDetail';
import { TagDrinksBox } from './tableDeskDrinks';
import { TableAskPanel, useStrictAsk } from './tableDeskAsk';
import { usePinPrompt } from './deskMember';
import {
  billTile,
  carriedTag,
  jumpTarget,
  keepBill,
  matchesHint,
  pendingOnPage,
  PARKED_KEY,
  resumeHintOf,
  resumeTarget,
  sameTableBills,
  sessionTableName,
  type BillPick,
  type CarriedTag,
  type ParkedBill,
  type ResumeHint,
} from './tableDeskBills';
import { BillChips, ParkedBox, ReceiptBox } from './tableDeskExtra';
import { askReason, askUntil, voidFlow, type FlowCtx, type ViewLine } from './tableDeskFlows';
import { panelPaid, scanStateOf, type ScanState } from './tableDeskPay';
import { usePayTerminalStatus } from '../pay/ScanPay';
import { idleMoreFlow, moreFlow } from './tableDeskMore';
import { TableHistoryDialog } from './TableHistoryDialog';
import {
  asTagCode,
  BUFFET_VOID_WHY,
  isGiftLine,
  mainTagLabel,
  mainTagProblem,
  mainTagOf,
  matchesTileFilter,
  matchTable,
  memberTermOf,
  MOVE_WHY,
  NOTE_WORDS,
  payModeOf,
  tableOfGroupTag,
  tableOfTag,
  tableSwipePaused,
  TILE_META,
  TILE_STATES,
  tileState,
  waitedMinutes,
  zonesOf,
  zoneStats,
  type Tile,
  type TileFilter,
  type TileState,
} from './tableDeskModel';
import { withOpenedTable } from './deskFresh';
import { withMoved, withSettled, withTableAction } from './tableDeskFresh';
import { DetailBox, Legend, RecentBox, TABLE_RULES, TableTile, WatchBox, ZoneHead, type Recent, type WatchItem } from './tableDeskSide';
import { autoFocusField } from '../../lib/keysMode';
import { putFresh } from '../../lib/putFresh';

/** 底部一排键（照 demo 的键位） */
const KEYS = [
  { key: 'Enter', name: '开台 / 加菜' },
  { key: 'F2', name: '起菜' },
  { key: 'F3', name: '催菜' },
  { key: 'F4', name: '划菜' },
  { key: 'Delete', label: 'Del', name: '退菜' },
  { key: 'F5', name: '人数备注' },
  { key: 'F6', name: '转台' },
  { key: 'F7', name: '并台' },
  { key: 'F8', name: '更多' },
  { key: 'F9', name: '清台' },
  { key: 'Escape', label: 'Esc', name: '返回' },
] as const;
/** 「刚刚」里的桌在格子上标「刚刚」多久 */
const JUST_MS = 2 * 60_000;
type Focus = { tableId: number | null; sessionId: number | null };
type AuthAsk = { request: LineVoidGrantRequest; lines: string[]; resolve: (grantId: string | null) => void };

export function TableDeskPage() {
  const session = useSession();
  const can = useCan();
  const toast = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const kit = useAsk(inputRef);
  // 照旧版：桌台页签 dining.order 或 frontdesk.checkout 能看；开台、点单、退菜、转台等要 dining.order + frontdesk.operate；结账要 frontdesk.checkout
  const canRead = can('dining.order') || can('frontdesk.checkout');
  const canOrder = can('dining.order') && can('frontdesk.operate');
  const on = !!session.dining && canRead;
  const menuQ = useDiningMenu(on);
  const rules = menuQ.data?.rules;
  const tablesOff = rules ? !rules.tablesEnabled : false;
  const boardQ = useTablesBoard(on);
  const now = useServerNow(boardQ.data?.serverTime, 15_000);
  const warn = rules?.warnMinutes ?? DEFAULT_DINING_RULES.warnMinutes;
  const dirtyAlert = rules?.dirtyAlertMinutes ?? DEFAULT_DINING_RULES.dirtyAlertMinutes;
  const shift = useShiftReady(on && can('frontdesk.checkout'));
  const tables = useMemo(() => boardQ.data?.tables ?? [], [boardQ.data]);
  /** 餐厅第 3 批：自助餐区（菜单配置第 2 批起是「餐饮设置 → 分区」里开了自助餐的）——这些区开的台是自助桌 */
  const buffetAreas = useMemo(() => boardQ.data?.buffetAreas ?? [], [boardQ.data]);
  const inBuffetArea = (t: Tile) => buffetAreas.includes(t.area);
  const zones = useMemo(
    () =>
      zonesOf(
        tables,
        boardQ.data?.zones?.map((z) => z.name),
      ),
    [tables, boardQ.data],
  );
  const [zone, setZone] = useState<string | null>(null);
  const [stateFilter, setStateFilter] = useState<TileFilter>('all');
  const stOf = (t: Tile): TileState => tileState(t, now, warn);
  const shown = zone ? zones.filter((z) => z.key === zone) : zones;
  const shownFiltered = shown.map((z) => ({ ...z, filtered: z.tables.filter((t) => matchesTileFilter(stOf(t), stateFilter)) }));
  const visible = shownFiltered.flatMap((z) => z.filtered);
  const [selId, setSelId] = useState<number | null>(null);
  /** 选中的是哪张单（8.3.25 照旧版）：桌上的主单（null）、同一张桌拼台的另一张、转挂账的（桌台已空出来，这时不选桌） */
  const [bill, setBill] = useState<BillPick>(null);
  /** 员工自己选过一次桌，还在路上的（同组的牌在哪桌、提交完选中那一桌）回来就不再换选中的（内测复盘，2027-01-01） */
  const late = useLatestOnly();
  const choose = (id: number | null, b: BillPick = null) => {
    late.drop();
    setSelId(id);
    setBill(b);
  };
  // 挂账中（旧版 TableParked.tsx 同一个接口）：转了挂账、还没结的单
  const parkedQ = useQuery({ queryKey: PARKED_KEY, queryFn: () => api.get<{ parked: ParkedBill[] }>('/api/dining/tables/parked'), enabled: on });
  const parked = useMemo(() => parkedQ.data?.parked ?? [], [parkedQ.data]);
  const host = bill?.kind === 'parked' ? null : (tables.find((t) => t.id === selId) ?? null);
  const nameOfSession = (id: number | null | undefined) => (id ? (tables.find((x) => x.session?.id === id)?.name ?? null) : null);
  const subsOf = (t: Tile) => (t.session ? tables.filter((x) => x.session?.mergedInto === t.session!.id) : []);

  // 选中这桌（这张单）的明细（并进来的桌的菜一起列，写「原 A05」）
  const selSid = billTile(host, bill, parked, tables, null)?.session?.id ?? null;
  const detailQ = useTableSession(selSid);
  const detail = detailQ.data && detailQ.data.id === selSid ? detailQ.data : null;
  const sel = billTile(host, bill, parked, tables, detail);
  const parkedSel = bill?.kind === 'parked' && sel ? (parked.find((p) => p.id === bill.sessionId) ?? null) : null;
  // 挂账的单结了、返了台（列表里没了）：不再选它
  useEffect(() => {
    if (bill?.kind === 'parked' && parkedQ.data && !parked.some((p) => p.id === bill.sessionId)) setBill(null);
  }, [bill, parkedQ.data, parked]);
  // 桌上那张单别处结了、转走了，同桌还有另一拨：谁也不选，不拿另一拨的单顶上（接着按的加菜、结账、退菜会做到别人账上，
  // 内测复盘 2027-01-01）。画出来以前就换好，这中间按的键也不会落过去
  const mainWas = useRef<{ tableId: number; sessionId: number | null } | null>(null);
  useLayoutEffect(() => {
    const kept = host ? keepBill(host, bill, mainWas.current?.tableId === host.id ? mainWas.current.sessionId : null) : null;
    mainWas.current = host && !kept ? { tableId: host.id, sessionId: host.session?.id ?? null } : null;
    if (!host || kept === bill) return;
    setBill(kept === 'gone' ? null : kept);
    if (kept !== 'gone') return;
    setSelId(null);
    toast({ tone: 'info', title: '刚才选中的那张单已经不在这张桌上了', body: `结了、撤了或转走了；${host.name} 还有另一拨客人的单，要接着做先敲桌号重新选` });
  }, [host, bill]); // eslint-disable-line react-hooks/exhaustive-deps
  const subQs = useQueries({
    queries: (detail?.merged ?? []).map((m) => ({
      queryKey: tableSessionKey(m.sessionId),
      queryFn: () => api.get<TableSessionDetail>(`/api/dining/tables/sessions/${m.sessionId}`),
    })),
  });
  // 并进来的桌的明细：跟主台一样 15 秒取一次（后台不取、断网不取）
  useLivePoll(
    async (isLive) => {
      if (isLive()) await Promise.all(subQs.map((q) => q.refetch()));
    },
    [detail?.merged.map((m) => m.sessionId).join(',')],
    { intervalMs: 15_000 },
  );
  const dishes = menuQ.data?.dishes;
  const subData = subQs.map((q) => q.data);
  /** 并进来的桌的明细取没取到、变没变（subQs 每次渲染是新数组，按这一串比） */
  const subKey = subQs.map((q) => `${q.data?.id ?? '-'}:${q.dataUpdatedAt}`).join(',');
  const lines: ViewLine[] = useMemo(
    () =>
      [detail, ...subData]
        .filter((d): d is TableSessionDetail => !!d)
        .flatMap((d) =>
          d.lines
            .filter((l) => !l.addonOf || l.status === 'voided')
            .map((l) => ({
              line: l,
              p: d.pending.find((p) => p.billLineId === l.id),
              sessionId: d.id,
              tableName: d.tableName,
              onTag: d.kind === 'tag',
              water: dishes?.find((x) => x.id === l.itemId)?.outlet === 'water',
              addons: d.lines.filter((a) => a.addonOf === l.id && a.status === 'active'),
              waiting: addonsUnder(l.id, d.pending),
            })),
        ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [detail, dishes, subKey],
  );
  // 选中的是那一道菜，不是第几行：并台的主台又加了菜、别处拆了台，F3 / F4 / 退菜不落到另一道上（内测复盘，2027-01-01）
  const linePick = useRowPick(
    lines.map((x) => x.line.id),
    { scope: detail?.id ?? null, gone: 'none', wrap: true },
  );
  const cur = lines[linePick.row];
  /** 右栏看哪张单的点菜单小票（8.3.25）；换了桌、换了单就收起 */
  const [receiptFor, setReceiptFor] = useState<number | null>(null);
  useEffect(() => {
    setReceiptFor(null);
  }, [selId, bill?.sessionId]);

  const [text, setText] = useState('');
  const [recent, setRecent] = useState<Recent[]>([]);
  const say = (title: string, body: string | undefined, tableId: number | null, tone: Recent['tone'] = 'ok') => {
    setRecent((list) => [{ title, body, tableId, name: tables.find((t) => t.id === tableId)?.name ?? null, tone, at: Date.now() }, ...list].slice(0, 6));
    toast({ tone: tone === 'ok' ? 'success' : tone === 'warn' ? 'info' : 'error', title, body });
  };
  const no = (title: string, body?: string) => toast({ tone: 'info', title, body });
  // 先占住（防并发 BK24）：开台、转台时这一桌先替自己占着，别处点到当场问
  const held = useHeldSpots({ kind: 'table', words: TABLE_WORDS, kit, bad: (title, body) => toast({ tone: 'error', title, body }), refetch: () => boardQ.refetch() });
  /** 原因、预计恢复时间、桌台备注这几问：空着回车不默认选第 1 项（tableDeskAsk.tsx） */
  const sa = useStrictAsk(kit, (t) => no(t));
  const locate = (t: Tile) => {
    if (zone && !zones.find((z) => z.key === zone)?.tables.some((x) => x.id === t.id)) setZone(null);
    if (stateFilter !== 'all' && !matchesTileFilter(stOf(t), stateFilter)) setStateFilter('all');
    choose(t.id);
  };
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['dining'] });
    void qc.invalidateQueries({ queryKey: ['frontdesk'] });
  };
  /** 写完的结果先放进看板，紧接着按的键认得（deskFresh.ts、tableDeskFresh.ts） */
  const putBoard = (to: (b: TablesBoard) => TablesBoard) => putFresh<TablesBoard>(qc, tablesKey, (b) => b && to(b));
  const toDirty = rules?.clearAfterCheckout !== false;
  /** 提交以后员工有没有自己选过别的桌：选过就不拉回来 */
  const written = useRef<() => boolean>(() => true);

  // ── 结果待确认：这一页桌上（含拼台、挂账的单）的开台、清台 / 维修 / 恢复、并台 / 拆台、结账、返台，有一笔没收到结果就先处理它
  //    （别的写操作都先不做）；顶上横幅「去处理」带 ?resume= 来的那一笔先处理（D5，8.3.25） ──
  const allPending = useFrontdeskPending();
  const [hint, setHint] = useState<ResumeHint | null>(null);
  const waiting = useMemo(() => pendingOnPage(allPending, tables, parked, hint), [allPending, tables, parked, hint]);
  const [focus, setFocus] = useState<Focus>({ tableId: null, sessionId: null });
  const staffName = session.staff.displayName;
  const wt = waiting?.type;
  const openOp = useFrontdeskOp<TableSessionDetail>({
    type: 'table_open',
    visitId: null,
    tableId: wt === 'table_open' ? (waiting!.tableId ?? null) : focus.tableId,
    staffName,
    pick: (f) => (f.type === 'table_open' ? f.session : null),
  });
  const stateOp = useFrontdeskOp<TableActionResult>({
    type: 'table_state',
    visitId: null,
    tableId: wt === 'table_state' ? (waiting!.tableId ?? null) : focus.tableId,
    staffName,
    pick: (f) => (f.type === 'table_state' ? f.action : null),
  });
  const mergeOp = useFrontdeskOp<TableActionResult>({
    type: 'table_merge',
    visitId: null,
    sessionId: wt === 'table_merge' ? (waiting!.sessionIds?.[0] ?? null) : focus.sessionId,
    staffName,
    pick: (f) => (f.type === 'table_merge' ? f.action : null),
  });
  const payOp = useFrontdeskOp<CheckoutDetail>({
    type: 'table_checkout',
    visitId: null,
    sessionId: wt === 'table_checkout' ? (waiting!.sessionIds?.[0] ?? null) : focus.sessionId,
    staffName,
    pick: (f) => (f.type === 'table_checkout' ? f.checkout : null),
  });
  // 返台补低消（8.3.25，照旧版 ReturnTableDialog.tsx：对象是那次开台）
  const returnOp = useFrontdeskOp<TableSessionDetail>({
    type: 'table_return',
    visitId: null,
    sessionId: wt === 'table_return' ? (waiting!.sessionIds?.[0] ?? null) : focus.sessionId,
    staffName,
    pick: (f) => (f.type === 'table_return' ? f.session : null),
  });
  const [pendHidden, setPendHidden] = useState(false);
  /** 提交以前先把操作编号挂到要动的那张桌（或那次开台）上：等页面按新的对象重画一次，再用那一次的 submit（deskPendingFlow 的 useRedraw） */
  const live = useRef({ openOp, stateOp, mergeOp, payOp, returnOp, focus });
  live.current = { openOp, stateOp, mergeOp, payOp, returnOp, focus };
  const redraw = useRedraw();
  const focusOn = (tableId: number | null, sessionId: number | null) =>
    redraw.until(
      () => live.current.focus.tableId === tableId && live.current.focus.sessionId === sessionId,
      () => setFocus({ tableId, sessionId }),
    );
  const tag = (id: number) => [`桌 ${tables.find((t) => t.id === id)?.name ?? id}`];
  const tagOfSession = (sid: number) => [`桌 ${sessionTableName(tables, parked, sid) ?? sid}`];
  const submitOpen = async (tableId: number, body: Record<string, unknown>, summary: string) => {
    written.current = late.take();
    await focusOn(tableId, null);
    const d = await live.current.openOp.submit((key) => ({ url: '/api/dining/tables/open', body: { clientKey: key, ...body }, tagCodes: tag(tableId), summary, amount: null }));
    if (d) await putBoard((b) => withOpenedTable(b, d));
    refresh();
    return d;
  };
  const pinPrompt = usePinPrompt(toast); // 储值付款问消费密码（收银台改版 CX61，deskMember.tsx）
  const submitState = async (tableId: number, url: string, body: Record<string, unknown>, summary: string, ended?: number) => {
    written.current = late.take();
    await focusOn(tableId, null);
    const d = await live.current.stateOp.submit((key) => ({ url, body: { clientKey: key, ...body }, tagCodes: tag(tableId), summary, amount: null }));
    if (d) await putBoard((b) => withTableAction(b, d, ended ?? null, toDirty));
    refresh();
    return d;
  };
  const submitMerge = async (sessionId: number, url: string, body: Record<string, unknown>, summary: string) => {
    await focusOn(null, sessionId);
    const d = await live.current.mergeOp.submit((key) => ({ url, body: { clientKey: key, ...body }, tagCodes: tagOfSession(sessionId), summary, amount: null }));
    refresh();
    return d;
  };
  const submitCheckout = async (sessionId: number, body: Record<string, unknown>, summary: string, amount: number, tagCodes: string[], transient?: (body: unknown) => unknown) => {
    await focusOn(null, sessionId);
    const d = await live.current.payOp.submit((key) => ({
      url: '/api/dining/tables/checkout',
      body: { clientKey: key, ...body },
      transient,
      tagCodes: tagCodes.length ? tagCodes : tagOfSession(sessionId),
      summary,
      amount,
      sessionIds: (body.sessionIds as number[] | undefined) ?? [sessionId],
    }));
    if (d) await putBoard((b) => withSettled(b, (body.sessionIds as number[] | undefined) ?? [sessionId], toDirty));
    refresh();
    return d;
  };
  const submitReturn = async (sessionId: number, tableName: string, reason: string, refundShiftId?: number) => {
    written.current = late.take();
    await focusOn(null, sessionId);
    const d = await live.current.returnOp.submit((key) => ({
      url: `/api/dining/tables/sessions/${sessionId}/return`,
      body: { clientKey: key, reason, ...(refundShiftId ? { refundShiftId } : {}) },
      tagCodes: [`桌 ${tableName}`],
      summary: `返台：${reason}`,
      amount: null,
    }));
    if (d) await putBoard((b) => withOpenedTable(b, d));
    refresh();
    return d;
  };
  // 带编号的写操作被拒绝：「刚刚」写原因
  useEffect(() => {
    for (const [name, o] of [
      ['开台', openOp],
      ['清台、维修、恢复或结单', stateOp],
      ['并台或拆台', mergeOp],
      ['结账', payOp],
      ['返台', returnOp],
    ] as const) {
      if (o.state.phase !== 'error') continue;
      say(`${name}没成`, o.state.message, live.current.focus.tableId ?? tables.find((t) => t.session?.id === live.current.focus.sessionId)?.id ?? null, 'error');
      o.clearError();
    }
  }, [openOp.state, stateOp.state, mergeOp.state, payOp.state, returnOp.state]); // eslint-disable-line react-hooks/exhaustive-deps
  // 出现一笔没收到结果的：「刚刚」写一句、右下打开处理；处理完了（作废的不会回调）也写一句
  const resolvedKey = useWaitingWatch(waiting, {
    shown: (w) => {
      setPendHidden(false);
      say(`结果待确认：${w.tagCodes.join('、')} ${w.summary}`, '网络断了，没收到结果。查回、按原内容重提、确认作废，都在右下', w.tableId ?? null, 'warn');
    },
    gone: refresh,
    voided: () => say('那一笔待确认处理完了：确认作废，没有生效', '可以重新操作', null, 'warn'),
  });
  const resolved = (title: string) => {
    resolvedKey.current = waiting?.key ?? null;
    refresh();
    say(title, '只生效了一次，不用重新操作', waiting?.tableId ?? null);
  };

  const blocked = () => {
    if (!waiting) return false;
    setPendHidden(false);
    no('先处理右下「结果待确认」那一步', '查回、按原内容重提或确认作废；处理完之前不能做别的写操作');
    return true;
  };
  const busy = useRef(false);
  const run = async <T,>(fn: () => Promise<T>, fail: string, tableId: number | null): Promise<T | null> => {
    if (busy.current) {
      no('正在提交上一步，稍等');
      return null;
    }
    busy.current = true;
    try {
      return await fn();
    } catch (e) {
      say(fail, errorMessage(e), tableId, 'error');
      return null;
    } finally {
      busy.current = false;
      refresh();
    }
  };
  const [auth, setAuth] = useState<AuthAsk | null>(null);
  const [panelFor, setPanelFor] = useState<number | null>(null);
  const [historyFor, setHistoryFor] = useState<{ id: number; name: string } | null>(null);
  /** 柚子的结账记录（补打、反结账）：0 是当天的列表，别的直接打开那一张 */
  const [recordsId, setRecordsId] = useState<number | null>(null);
  /** 每桌最近一张这一页结的结账单：F8「结账单」直接打开它 */
  const lastPaid = useRef(new Map<number, number>());
  const terminal = usePayTerminalStatus();
  const scanNow = useRef<ScanState>('loading');
  scanNow.current = scanStateOf(terminal);
  const ctx: FlowCtx = {
    kit,
    askStrict: sa.askStrict,
    can,
    staffId: session.staff.id,
    postName: session.staff.displayName,
    menu: menuQ.data,
    deductionRule: session.rules.deductionRule,
    shift,
    tables,
    say,
    no,
    blocked,
    run,
    refresh,
    submitState,
    submitOpen,
    submitCheckout,
    submitReturn,
    askPin: pinPrompt.askPin,
    askAuth: (request, authLines) => new Promise((resolve) => setAuth({ request, lines: authLines, resolve })),
    scan: () => scanNow.current,
    openPanel: (sid) => setPanelFor(sid),
    parked,
    openRecords: (id) => setRecordsId(id),
    openHistory: (t) => setHistoryFor(t),
    paid: (d, names) => {
      for (const n of names) {
        const t = tables.find((x) => x.name === n);
        if (t) lastPaid.current.set(t.id, d.id);
      }
    },
    lastPaid: (id) => lastPaid.current.get(id) ?? null,
    showReceipt: (sid) => setReceiptFor(sid),
    pickBill: (tableId, b, afterWrite) => {
      if (afterWrite && !written.current()) return;
      const t = tableId === null ? undefined : tables.find((x) => x.id === tableId);
      if (t) locate(t);
      choose(t ? t.id : null, b);
    },
  };
  // 顶上横幅「去处理」（?resume=类型&t=桌台&s=开台，PendingBanner.tsx）：选中那一桌（那张单），右下打开那一笔；
  // 已经处理完了的说一句。读完把参数去掉（照旧版 TablesTab 的做法）
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    if (!params.get('resume') || !boardQ.data || !parkedQ.isFetched) return;
    const h = resumeHintOf(params);
    const next = new URLSearchParams(params);
    for (const k of ['resume', 't', 's']) next.delete(k);
    setParams(next, { replace: true });
    if (!h) return;
    setHint(h);
    setPendHidden(false);
    const target = resumeTarget(h, tables, parked, allPending);
    if (target) ctx.pickBill(target.tableId, target.bill);
    if (!allPending.some((p) => matchesHint(p, h))) no('这一笔结果待确认已经处理完了', '可以照常操作');
  }, [params, boardQ.data, parkedQ.isFetched]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 点单页「客人坐哪桌」叫过来开台时带来的手牌（?tag=）：开那张桌问主牌时先填好；放久了、去开别的桌就不算 */
  const carried = useRef<(CarriedTag & { until: number }) | null>(null);
  // 收银台跳过来（?bill=开台号：手牌主牌的桌还有餐费没结；?pick=桌台号：在收银台敲了桌号；点单页去开台的也用 ?pick=）：选中那张单，读完把参数去掉
  useEffect(() => {
    if (!(params.get('bill') || params.get('pick')) || !boardQ.data || !parkedQ.isFetched) return;
    const target = jumpTarget(params, tables, parked);
    const tag = carriedTag(params, target);
    carried.current = tag && { ...tag, until: performance.now() + 10 * 60_000 };
    const next = new URLSearchParams(params);
    for (const k of ['bill', 'pick', 'tag']) next.delete(k);
    setParams(next, { replace: true });
    const to = tag && tables.find((x) => x.id === tag.tableId);
    if (target) ctx.pickBill(target.tableId, target.bill);
    if (to && !to.session && to.state !== 'maintenance')
      no(
        `选中了 ${to.name}`,
        `${to.state === 'dirty' ? '收拾好按 F9 清台，再' : ''}按回车开台${payModeOf(to.area) === 'tag' && !inBuffetArea(to) ? `，问主牌时手牌 ${tag.tag} 已经填好` : ''}；开好以后再按一次回车，回点单页接着点`,
      );
    if (!target) no('这张单不在桌台上了', '可能已经结账、撤台；结账单在「结账记录」里找');
  }, [params, boardQ.data, parkedQ.isFetched]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 转挂账的单：桌台已经空出来，只能结账、退菜、催菜、划菜、改标记（照旧版）；别的提示一句，返回 true */
  const parkedNo = (what: string) => {
    if (!parkedSel) return false;
    if (parkedSel.parkKind === 'close') no(`已结单的包房不能${what}`, '这张单只能结账、退菜、催菜、划菜；客人还要加菜，按 F8「撤销结单」回到用餐中再点');
    else no(`转挂账的单不能${what}`, '桌台已经空出来；这张单只能结账、退菜、催菜、划菜，低消没够的按 F8「返台补低消」回到桌台再点');
    return true;
  };
  const needOrder = () => {
    if (!canOrder) no('只能看：开台、点单、退菜、转台要「餐饮点单」与「前台挂账」权限');
    return canOrder;
  };
  const needSession = (t: Tile | null) => {
    if (!t) return (no('先敲桌号回车，或点一张桌'), null);
    if (!t.session) return (no(`${t.name} ${TILE_META[stOf(t)].label}，没有在用餐`, t.state === 'available' ? '回车开台' : undefined), null);
    return t;
  };

  // ── 开台：散桌、包厢三步（桌号 → 人数 → 感应主牌），别的区两步（桌号 → 人数）；不问称呼、会员（需求方第 8 条 A） ──
  /** 正在问「感应主牌」（读卡器刷到的牌只在这时填进去） */
  const askingTag = useRef(false);
  /** 这一次开台在处理哪张主牌：刷到起到开台做完为止，这中间再刷这一张只提示「本次已刷」 */
  const flowTag = useRef<string | null>(null);
  const openFlow = async (t: Tile) => {
    locate(t);
    if (blocked() || !needOrder()) return;
    if (tablesOff) return no('桌台点单已下架：不能开台、加菜', '开着的桌照常看、结账、退菜；店主可在后台「餐饮」里重新打开桌台点单');
    if (t.state === 'maintenance') return no(`${t.name} 维修中（${t.maintenanceReason ?? '没写原因'}），不能开台`, '修好了按 F8 选「恢复使用」');
    if (t.state === 'dirty') return no(`${t.name} 待清台：收拾好按 F9 清台，再开台`);
    await held.run(String(t.id), t.name, 'seat', () => openNow(t));
  };
  const openNow = async (t: Tile) => {
    const mode = payModeOf(t.area);
    const buffet = inBuffetArea(t);
    const n = await askUntil(
      ctx,
      {
        title: `开台 ${t.name} · ${t.area || '未分区'}（${buffet ? '自助，不用手牌、不结账' : mode === 'tag' ? '挂手牌' : '不用手牌，桌台结账'}）`,
        prompt: `几位？输数字；直接回车按 ${t.seats} 座`,
        placeholder: String(t.seats),
        fallback: '',
      },
      (v) => (!v.trim() || (/^\d+$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= 99) ? null : '人数输 1 到 99'),
    );
    if (n === null) return;
    const guests = n.trim() ? Number(n.trim()) : Math.min(99, Math.max(1, t.seats));
    let main: string | null = null;
    // 点单页带来的手牌：先填好，直接回车就挂它；挂不上的说原因、不再填
    let ready = carried.current?.tableId === t.id && performance.now() < carried.current.until ? carried.current.tag : '';
    // 自助桌不问主牌：菜不收钱；酒水另收费，点的时候再刷手牌
    if (mode === 'tag' && !buffet) {
      let err = '';
      // 没有手牌的客人（只来吃饭的）：空着回车两次就开台，免得手快多按一下就漏了主牌
      let bare = false;
      for (;;) {
        askingTag.current = true;
        const v = await kit
          .askFor({
            title: `开台 ${t.name} · ${guests} 位 · 感应主牌`,
            prompt: `${err ? `${err}。` : ''}${ready ? `点单页带来的手牌 ${ready} 已经填好，直接回车就挂它；不是这张的重新感应、敲牌号` : '感应主牌（或敲牌号），没有手牌的直接回车'}。餐费记在桌上、吃完按 F8 结账；收银台结这张手牌时会提醒桌上还有多少没结`,
            placeholder: '感应手牌，或敲手牌号；没有手牌的直接回车',
            fallback: '',
            initial: ready || undefined,
          })
          .finally(() => {
            askingTag.current = false;
          });
        if (v === null) return;
        ready = '';
        if (!v.trim()) {
          if (bare) break;
          bare = true;
          err = '没有手牌？再按一次回车就开台';
          continue;
        }
        bare = false;
        const code = asTagCode(v);
        if (!code) {
          err = '感应手牌，或敲手牌号';
          continue;
        }
        const at = tableOfTag(tables, code);
        if (at) {
          err = `手牌 ${code} 已经在 ${at.name} 用餐（一张牌不能同时在两张桌）`;
          continue;
        }
        flowTag.current = code;
        try {
          // 要有在店的客人（已经结账离场的牌拒）：按点单页找客人的接口核一下
          await api.get(`/api/dining/guest?tag=${encodeURIComponent(code)}`);
        } catch (e) {
          flowTag.current = null;
          err = `手牌 ${code} 不能挂：${errorMessage(e)}`;
          continue;
        }
        main = code;
        break;
      }
    }
    try {
      const d = await submitOpen(t.id, { tableId: t.id, guests, guestLabel: main ? mainTagLabel(main) : '' }, `开台 ${guests} 位${main ? `（主牌 ${main}）` : ''}`);
      if (!d) return;
      carried.current = null;
      if (written.current()) locate(t);
      if (d.kind === 'buffet') return say(`${t.name} 已开台（自助），${guests} 位`, '自助菜品不收钱、不结账；酒水另收费，记客人手牌 · 吃完按 F9 清台', t.id);
      say(
        `${t.name} 已开台，${guests} 位`,
        main
          ? `主牌 ${main}（记在称呼里）：餐费记在桌上，吃完按 F8 结账 · 按回车给 ${t.name} 点菜`
          : `${mode === 'tag' ? '没挂手牌' : `${t.area || '这一区'}不用手牌`}：餐费记在桌上，吃完按 F8 结账 · 按回车给 ${t.name} 点菜`,
        t.id,
      );
    } finally {
      flowTag.current = null;
    }
  };

  /** 回车加菜：跳到新版点单页，带着这一桌（点单页认 ?table=开台号） */
  const addDish = (t: Tile) => {
    if (!t.session || parkedNo('加菜')) return;
    if (!can('dining.order')) return no('加菜要「餐饮点单」权限');
    if (tablesOff) return no('桌台点单已下架：不能加菜', '开着的桌照常看、结账、退菜');
    if (t.session.tagLeft) return no(`${t.name} 的客人（手牌 ${t.session.tagCode ?? ''}）已经结账离店`, '不能再加菜：按 F9 清台，再给新来的客人开台');
    navigate(`${FRONTLINE_PATHS.order}?table=${t.session.id}`);
  };

  /** 敲进来的：桌号（空桌开台、在用的选中），或手牌号（找它当主牌的那桌；同组的牌按前台看板的同行组找主牌那桌） */
  const canGroup = can('frontdesk.read');
  const findTag = async (code: string) => {
    const seat = tables.find((x) => x.session?.tagCode === code);
    if (seat) {
      locate(seat);
      return no(`手牌 ${code} 在 ${seat.name}（平板开台）`, '按回车加菜：菜记在这张手牌上');
    }
    const t = tableOfTag(tables, code);
    if (t) {
      locate(t);
      return no(`手牌 ${code} 在 ${t.name}（主牌）`);
    }
    if (canGroup) {
      const mine = late.take();
      try {
        const hit = tableOfGroupTag(tables, await api.get<FrontdeskBoard>('/api/frontdesk/board'), code);
        if (hit) {
          const title = `手牌 ${code} 在 ${hit.table.name}（同组的牌，主牌 ${hit.main}）`;
          // 等看板的这会儿已经选了别的桌、刷了别的牌：只说在哪，不把选中的换走
          if (!mine()) return no(title, `等的这会儿你换过桌了，没有跳过去；要看它敲 ${hit.table.name} 回车`);
          locate(hit.table);
          return no(title);
        }
      } catch {
        // 前台看板没取到：照没找到说
      }
    }
    no(
      `手牌 ${code} 没有在桌台当主牌`,
      canGroup ? '同组的牌也没有在桌台当主牌；手牌客人点菜也可以直接在点单页刷手牌' : '同组的牌认桌要「查看在店手牌与手牌账单」权限；手牌客人点菜也可以直接在点单页刷手牌',
    );
  };
  const enter = async () => {
    if (kit.ask) return kit.enter();
    const raw = text.trim();
    if (raw) {
      setText('');
      const t = matchTable(raw, tables);
      if (t) {
        locate(t);
        if (!t.session && t.state === 'available') return openFlow(t);
        if (!t.session) no(`${t.name} ${TILE_META[stOf(t)].label}`, t.state === 'dirty' ? '收拾好按 F9 清台' : '修好了按 F8 选「恢复使用」');
        return;
      }
      const code = asTagCode(raw);
      if (code) return void findTag(code);
      return no(`没有「${raw}」这张桌`, `敲桌号（例如 ${tables[0]?.name ?? 'A01'}）回车开台或选中；感应手牌找它在哪桌`);
    }
    if (!sel) return no('先敲桌号回车，或点一张桌');
    if (sel.session) return addDish(sel);
    return openFlow(sel);
  };

  // ── F2 起菜、F3 催菜、F4 划菜 ──
  const fire = async () => {
    const t = needSession(sel);
    if (!t || blocked()) return;
    if (!can('dining.order')) return no('起菜要「餐饮点单」权限');
    const held = heldIn(lines);
    if (!held.length) return no(`${t.name} 没有等叫的菜`);
    const ok = await run(() => api.post('/api/dining/items/flags', { ids: held.map((p) => p.id), hold: false }), `${t.name} 没起成菜`, t.id);
    if (ok) say(`已通知厨房起菜：${held.map((p) => p.name).join('、')}`, `${t.name} · 厨房屏上「等叫」去掉，开始排队`, t.id);
  };
  const needLine = () => {
    if (!needSession(sel)) return null;
    if (!cur) return (lines.length ? no('刚才选中的那道菜不在这桌了', '按 ↑ ↓ 选好是哪一道，再按一次') : no('这桌还没点菜', '按回车加菜'), null);
    return cur;
  };
  const rush = async () => {
    const x = needLine();
    if (!x || blocked()) return;
    if (!can('dining.order')) return no('催菜要「餐饮点单」权限');
    const { line: l } = x;
    const p = rushOf(x); // 主菜上了、加料还在等厨房的，催的是加料
    if (!p && l.status === 'voided' && (!isGiftLine(l) || l.kitchen?.status === 'cancelled')) return no(`${l.name} 已经退了`);
    if (!p) return no(l.kitchen ? `${l.name} 已经上了` : `${l.name} 不进厨房，不用催`);
    if (p.hold) return no(`${p.name} 在等叫，先按 F2 起菜`);
    // 厨房屏停用（SM22）：餐厅的菜出单就算出餐，出了单还没上的照样能催，档口打一张「催单」
    if (p.status === 'done' && !p.paper) return no(`${p.name} 已经出餐了，按 F4 划菜`);
    const res = await run(() => sendRush<{ slips: number | null }>(p.id, session.staff.id), `${p.name} 没催成`, sel!.id);
    if (!res) return;
    if (res.slips === 0) return say(`已催 ${p.name}，但「催单」没打出来`, `${x.tableName} · 档口没配打印机或原单还没打出来，请口头告诉后厨`, sel!.id, 'warn');
    say(`已催 ${p.name}（第 ${p.rushCount + 1} 次）`, `${x.tableName} · ${res.slips === null ? `厨房屏写「催 ${p.rushCount + 1}」` : '档口打一张「催单」'}`, sel!.id);
  };
  const serve = async () => {
    const x = needLine();
    if (!x || blocked()) return;
    if (!can('dining.order')) return no('划菜要「餐饮点单」权限');
    // 主菜划完，名下做好的加料跟着划；主菜早划完了的，在这一行划剩下的加料（试营业前排查，2026-12-31，tableDeskAddons.ts）
    const plan = servePlan(x, now, warn);
    if ('no' in plan) return no(plan.no, plan.sub);
    const { line: l } = x;
    const left = plan.main ? plan.main.quantity - (plan.main.servedQty ?? 0) : 0;
    let k = left;
    if (left > 1) {
      const v = await askUntil(ctx, { title: `划菜 · ${l.name} · 还差 ${left} 份`, prompt: '上了几份？输数字；直接回车全部上齐', placeholder: String(left), fallback: '' }, (v) =>
        !v.trim() || (/^\d+$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= left) ? null : `输 1 到 ${left}`,
      );
      if (v === null) return;
      if (v.trim()) k = Number(v.trim());
    }
    const send = (p: PendingDish, quantity: number) => api.post(`/api/kitchen/items/${p.id}/serve`, { from: 'done', quantity, servedQty: p.servedQty ?? 0 });
    const r = await run(() => serveRow(plan, k, send, errorMessage), `${l.name}${plan.main ? '' : ' 的加料'} 没划成`, sel!.id);
    if (!r) return;
    const { title, more } = servedText(x, plan, k, r);
    say(title, [x.tableName, ...more].join('\n'), sel!.id, r.failed.length ? 'warn' : 'ok');
  };

  // ── F5 人数 → 桌台备注（暂未开放）→ 称呼、会员（只对桌台结账的桌） ──
  const people = async () => {
    const t = needSession(sel);
    if (!t || parkedNo('改人数、会员') || blocked() || !needOrder()) return;
    const s = t.session!;
    const n = await askUntil(ctx, { title: `${t.name} · 改人数`, prompt: `现在 ${s.guests} 位，输新的人数；直接回车不改`, placeholder: String(s.guests), fallback: '' }, (v) =>
      !v.trim() || (/^\d+$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= 99) ? null : '人数输 1 到 99',
    );
    if (n === null) return;
    const note = await sa.askStrict({
      title: `${t.name} · 桌台备注`,
      prompt: '生日、不吃辣、要儿童椅（数字键选）；桌台备注暂未开放，记不下来，直接回车跳过',
      options: NOTE_WORDS.map((w) => ({ label: w, value: w })),
      placeholder: '桌台备注（暂未开放）',
      mode: 'optional',
      fallback: '',
    });
    if (note === null) return;
    if (note.trim()) no('桌台备注暂未开放', `「${note.trim()}」没有记下；可以在点单时写整单备注，给厨房看`);
    // 只记他改了的：没改的那几样提交前取最新的带上，别处刚登记的会员、刚改的人数不被旧的盖回去（内测复盘，2027-01-01）
    let label: string | null = null;
    let memberId: number | null = null;
    let who = '';
    // 挂着主牌的桌也问会员（2026-12-31 试营业前排查）：餐费在桌上结，不登记会员就用不了储值；主牌记在称呼里，不改称呼
    const main = mainTagOf(s.guestLabel);
    if (!main || can('member.read')) {
      // 会员码（8.3.25 照旧版 T-M27）：扫码盒扫进来很快，这一问不认刷卡（swipe: 'off'，同收银台记会员那一问），扫的字照常进框
      const v = await kit.askFor({
        title: `${t.name} · ${main ? '会员' : '称呼、会员'}`,
        prompt: `${main ? '' : '称呼（王先生）或'}会员手机号 / 会员号，或扫会员码（结账能用储值）；直接回车${s.memberName ? `保留会员 ${s.memberName}` : s.guestLabel ? `保留「${s.guestLabel}」` : '不登记'}`,
        placeholder: '王先生 / 手机号 / 会员号 / 会员码',
        fallback: '',
        swipe: 'off',
      });
      if (v === null) return;
      const term = memberTermOf(v);
      const w = v.trim();
      if (term && term.kind !== 'label') {
        if (!can('member.read')) return no('查会员要「查找与查看会员」权限', '可以只写称呼');
        let found: MemberSummary[];
        try {
          // 会员码照旧版查找框：yuzu 校验签名、时间、绑定、会员状态（过期、解绑、冻结写原因），再取这位会员
          found = term.kind === 'code' ? [await memberByCode(term.code)] : await api.get<MemberSummary[]>(`/api/members?q=${encodeURIComponent(term.q)}`);
        } catch (e) {
          return say(term.kind === 'code' ? '会员码没认出来' : '没查到会员', `${errorMessage(e)}；可以再按 F5 敲手机号`, t.id, 'error');
        }
        let m = found.length === 1 ? found[0]! : null;
        if (!found.length) return no(`没有找到会员「${w}」`, '可以再按 F5 只写称呼');
        if (!m) {
          const pick = await kit.askFor({
            title: `${t.name} · 选会员`,
            prompt: `「${w}」对上 ${found.length} 位，选一位`,
            options: found.slice(0, 9).map((x) => ({ label: x.name, sub: x.memberNo, value: String(x.id) })),
          });
          m = found.find((x) => String(x.id) === pick) ?? null;
          if (!m) return;
        }
        memberId = m.id;
        who = `会员 ${m.name}（${m.memberNo}）`;
      } else if (term && main) {
        no(`${t.name} 挂着主牌 ${main}，不改称呼`, '这里只登记会员：敲手机号、会员号，或扫会员码');
      } else if (term) {
        label = term.label;
        who = `称呼 ${label}`;
      }
    }
    const guests = await run(
      async () => {
        const url = `/api/dining/tables/sessions/${s.id}`;
        const last = await api.get<TableSessionDetail>(url);
        const count = n.trim() ? Number(n.trim()) : last.guests;
        await api.put(url, { guests: count, guestLabel: label ?? last.guestLabel, memberId: memberId ?? last.member?.id ?? null });
        return count;
      },
      `${t.name} 没改成`,
      t.id,
    );
    if (guests) say(`${t.name} 现在 ${guests} 位`, [who, note.trim() ? '桌台备注暂未开放，没记下' : ''].filter(Boolean).join(' · ') || undefined, t.id);
  };

  // ── F6 转台、F7 并台、拆台 ──
  const askTable = (title: string, prompt: string, check: (t: Tile) => string | null) =>
    askUntil(ctx, { title, prompt, placeholder: '桌号' }, (v) => {
      const t = matchTable(v, tables);
      return t ? check(t) : `没有「${v.trim()}」这张桌`;
    }).then((v) => (v === null ? null : matchTable(v, tables)));
  const move = async () => {
    const t = needSession(sel);
    if (!t || parkedNo('转台') || blocked() || !needOrder()) return;
    if (t.session!.mergedInto || subsOf(t).length) return no(`${t.name} 并着台，先 F8 拆台再转`);
    // 挂手牌的区、桌台结账的区现在都在桌台结账：两边互相能转、能并、能一起结（收银台一起结开放以后再按结账方式拦）
    const buffet = t.session!.kind === 'buffet';
    const to = await askTable(`转台：${t.name} →`, buffet ? '输要转去的自助餐区空桌（例如 A06）' : '输要转去的空桌（例如 A06）', (x) =>
      x.id === t.id
        ? '不能选同一张桌'
        : x.session || x.state !== 'available' || !x.active
          ? `${x.name} 不是空桌（${TILE_META[stOf(x)].label}）`
          : inBuffetArea(x) !== buffet
            ? buffet
              ? `${x.name} 不在自助餐区：自助桌只能转到自助餐区的空桌`
              : `${x.name} 在自助餐区：收费的桌不能转过去`
            : null,
    );
    if (!to) return;
    if ((await held.run(String(to.id), to.name, 'shift', () => moveNow(t, to))) === 'swap') return move();
  };
  const moveNow = async (t: Tile, to: Tile) => {
    const reason = await askReason(ctx, `转台：${t.name} → ${to.name}`, '写原因（必填）', MOVE_WHY);
    if (reason === null) return;
    const sid = t.session!.id;
    const mine = late.take();
    const ok = await run(
      async () => {
        await api.post(`/api/dining/tables/sessions/${sid}/move`, { toTableId: to.id, reason: reason.trim() });
        await putBoard((b) => withMoved(b, sid, to.id));
        if (mine()) locate(to);
        return true;
      },
      `没转到 ${to.name}`,
      t.id,
    );
    if (!ok) return;
    say(`已转到 ${to.name}`, `${t.name} 空出来了；菜的状态、等叫跟着过去，厨房屏显示新桌号 · 原因：${reason.trim()}`, to.id);
  };
  const merge = async () => {
    const t = needSession(sel);
    if (!t || parkedNo('并台') || blocked() || !needOrder()) return;
    const s = t.session!;
    if (s.kind === 'buffet') return no(`${t.name} 是自助桌，不用并台`, '自助桌不结账：各桌吃完各自按 F9 清台');
    if (s.kind === 'tag') return no(`${t.name} 是平板开的台，不用并台`, '菜记在客人手牌上、离店时在前台一起结：吃完按 F9 清台');
    if (s.mergedInto) return no(`${t.name} 已经并入 ${nameOfSession(s.mergedInto) ?? '别的桌'}，到那边去并`);
    const subs = subsOf(t);
    const sub = await askTable(`并台：把哪桌并进 ${t.name}？`, `输要并进来的桌（结账时在 ${t.name} 一起结，一组最多 10 桌）`, (x) =>
      x.id === t.id
        ? '不能选同一张桌'
        : !x.session
          ? `${x.name} 没有在用餐，不能并台`
          : x.session.kind === 'buffet'
            ? `${x.name} 是自助桌，不用并台`
            : x.session.kind === 'tag'
              ? `${x.name} 是平板开的台，不用并台`
              : x.session.mergedInto || subsOf(x).length
                ? `${x.name} 自己并着台，先拆开`
                : subs.length + 2 > 10
                  ? '一组最多 10 桌'
                  : null,
    );
    if (!sub) return;
    const r = await submitMerge(s.id, `/api/dining/tables/sessions/${s.id}/merge`, { subSessionIds: [sub.session!.id] }, `并台：桌 ${sub.name} 并入桌 ${t.name}`);
    if (r) say(`${sub.name} 已并入 ${t.name}`, `账单不搬，结账时在 ${t.name} 一起结；附台要单独结先 F8 拆台`, t.id);
  };
  const split = async (main: Tile, sub: Tile) => {
    if (blocked() || !needOrder()) return;
    const r = await submitMerge(sub.session!.id, `/api/dining/tables/sessions/${sub.session!.id}/split`, {}, `拆台：桌 ${sub.name} 从桌 ${main.name} 拆出`);
    if (r) say(`${sub.name} 已从 ${main.name} 拆出来`, `它的客人和菜回到 ${sub.name}，各结各的`, sub.id);
  };

  // ── F9 清台、恢复使用 ──
  const clear = async () => {
    const t = sel;
    if (!t) return no('先敲桌号回车，或点一张桌');
    if (parkedNo('清台') || blocked() || !needOrder()) return;
    const s = t.session;
    if (s?.mergedInto) return no(`${t.name} 并入了 ${nameOfSession(s.mergedInto) ?? '主台'}，在主台结账、清台`, '要分开按 F8 拆台');
    if (s) {
      if (s.kind === 'buffet') return buffetClear(t);
      if (s.kind === 'tag') return tagClear(t);
      // 餐厅第 4 批：包房用完餐先结单（包房变待清台，账单到收银台结），收拾好再清台
      if (t.roomTypeId && s.lineCount > 0) return no(`${t.name} 还没结单（${formatYuan(s.amount)}）`, '包房用完餐按 F8「结单」：包房变待清台、账单到收银台结，收拾好再按 F9 清台');
      if (s.lineCount === 0) return no(`${t.name} 还没点菜：开错台按 F8 选「撤台」`);
      if (mainTagOf(s.guestLabel)) return no('挂手牌的桌不等结账直接清台暂未开放', `现在照旧先按 F8 结账（${formatYuan(s.amount)}），结完再清台`);
      return no(`${t.name} 还没结账（${formatYuan(s.amount)}）：这一桌不用手牌，先按 F8 结账，再清台`);
    }
    if (t.state === 'maintenance') return no(`${t.name} 在维修，不用清台`, '修好了按 F8 选「恢复使用」');
    if (t.state !== 'dirty') return no(`${t.name} 空着，不用清台`);
    const r = await submitState(t.id, `/api/dining/tables/${t.id}/clear`, {}, '清台');
    if (r) say(`${t.name} 已清台，可以接下一桌`, undefined, t.id);
  };
  /**
   * 自助桌清台（餐厅第 3 批）：不结账，账单与开台一起结束，桌子直接空出来。
   * 还有没上的菜先问：Esc 先去上菜；写原因就全部退掉（厨房出退菜单）再清台。都上齐了的问一句「客人走了吗」，免得按错把还在吃的桌清掉
   */
  const buffetClear = async (t: Tile) => {
    const s = t.session!;
    let voidReason: string | null = null;
    if (s.pendingDishes > 0) {
      voidReason = await askReason(ctx, `清台 ${t.name}：还有 ${s.pendingDishes} 份没上`, '先去上菜按 Esc；要全部退掉再清台，写原因', BUFFET_VOID_WHY);
      if (voidReason === null) return;
      voidReason = voidReason.trim();
    } else {
      const ok = await kit.askFor({
        title: `清台 ${t.name}（自助）`,
        prompt: '客人吃完走了？清台以后这张桌直接空出来，平板上这桌的「已下单」也清空',
        options: [
          { label: '清台', value: 'yes' },
          { label: '还在吃', value: 'no' },
        ],
      });
      if (ok !== 'yes') return;
    }
    const r = await submitState(
      t.id,
      `/api/dining/tables/sessions/${s.id}/buffet-clear`,
      voidReason ? { voidReason } : {},
      voidReason ? `自助桌清台，退了没上的菜：${voidReason}` : '自助桌清台',
      s.id,
    );
    if (r) say(`${t.name} 已清台，可以接下一桌`, voidReason ? `没上的 ${s.pendingDishes} 份已退、厨房出了退菜单 · 原因：${voidReason}` : '自助桌不结账，桌子直接空出来', t.id);
  };
  /**
   * 平板手牌开的台清台（店主 2026-12-15）：菜记在客人手牌上、离店一起结，桌台账单是空的，不用结账；
   * 问一句免得把还在吃的桌清掉。和平板选桌页清台是同一件事，只清确认时看到的这一次开台
   */
  const tagClear = async (t: Tile) => {
    const s = t.session!;
    // 平板手牌开台的称呼就是「手牌 X」（tablet-open.ts）
    const ok = await kit.askFor({
      title: `清台 ${t.name}（平板开的台${s.guestLabel ? ` · ${s.guestLabel}` : ''}）`,
      prompt: '客人吃完走了？清台以后这张桌直接空出来；菜照旧记在客人手牌上，离店时在前台一起结',
      options: [
        { label: '清台', value: 'yes' },
        { label: '还在吃', value: 'no' },
      ],
    });
    if (ok !== 'yes') return;
    const r = await submitState(t.id, `/api/dining/tables/${t.id}/clear`, { sessionId: s.id }, '清台（平板手牌开的台）', s.id);
    if (r) say(`${t.name} 已清台，可以接下一桌`, '菜记在客人手牌上，离店时在前台一起结', t.id);
  };
  const restore = async () => {
    const t = sel;
    if (!t) return;
    const r = await submitState(t.id, `/api/dining/tables/${t.id}/restore`, {}, '恢复可用');
    if (r) say(`${t.name} 已恢复使用`, '可以开台了', t.id);
  };
  const more = async () => {
    if (blocked()) return;
    if (!sel) return idleMoreFlow(ctx);
    await moreFlow(ctx, sel, { cur, pending: detail?.pending ?? [], mainName: nameOfSession(sel.session?.mergedInto), subs: subsOf(sel), tablesOff, host, split, restore, clear });
  };

  // ── 认刷卡（共用部件 deskCard.ts，需求方 2026-12-01）：键盘式读卡器光标在不在输入框里都认，本机设备服务报的读卡也收 ──
  //   平时滴卡 = 敲了这个牌号回车（找它当主牌的那桌）；开台问「感应主牌」时填进去（要有在店的客人）；
  //   这一次开台已经用了的主牌再刷只提示「本次已刷」；问人数、桌号、原因时不读，只提示一句
  /** 就地问一句有选项时按的单个数字先等一下再选：读卡器打卡号的头几个字不能把选项按下去（deskDigitPick.ts） */
  const digits = useDigitPick(kit, inputRef, sa);
  const onReader = (m: CardMessage) => toast({ tone: m.tone === 'ok' ? 'success' : m.tone === 'warn' ? 'info' : 'error', title: m.text });
  useDeskCardSwipe<{ text: string; askText: string }>({
    // 要扫别的码的那一问（会员码）不认，扫码盒打的字照常进框
    active: on && !!boardQ.data && !auth && panelFor === null && recordsId === null && kit.ask?.swipe !== 'off',
    paused: kit.ask && !askingTag.current ? tableSwipePaused(kit.ask.title) : null,
    lookup: orderCardLookup(can),
    opKey: kit.ask ? `ask:${kit.ask.title}` : 'idle',
    isDuplicate: (c) => flowTag.current === c,
    // 当主牌要有在店的客人；平时只是找桌，不看
    check: (f) => (askingTag.current ? mainTagProblem(f) : null),
    snapshot: () => ({ text, askText: kit.text }),
    restore: (x) => {
      digits.forget();
      setText(x.text);
      if (kit.ask && kit.text !== x.askText && !(sa.digitOptions()?.length && /^[1-9]$/.test(x.askText))) kit.onInput(x.askText);
    },
    onTag: (hit) => {
      if (askingTag.current) {
        kit.done(hit.code);
        return true;
      }
      // 扫码枪很快扫进来的桌号（没绑芯片、对得上一张桌）照敲桌号处理：选中那桌，不当手牌
      const t = hit.found ? null : matchTable(hit.raw, tables);
      if (t) {
        locate(t);
        return false;
      }
      void findTag(hit.code);
      return true;
    },
    onMessage: onReader,
  });

  // 全页按键（照 demo）：直接敲字就进输入框；Enter 开台 / 加菜；F2–F9、Del；↑↓ 选菜、←→ 选桌、Tab 换区；Esc 一层层退
  useDeskKeys(kit, inputRef, {
    digits,
    fkey: (key) => {
      if (kit.ask) return no('先回答右下的问题，或按 Esc 返回');
      const act: Record<string, () => unknown> = { F2: fire, F3: rush, F4: serve, F5: people, F6: move, F7: merge, F8: more, F9: clear };
      const f = act[key];
      if (!f) return no(`${key} 在这一页没有用`, '回车 开台 / 加菜、F2 起菜、F3 催菜、F4 划菜、Del 退菜、F5 人数备注、F6 转台、F7 并台、F8 更多、F9 清台');
      // 有一笔结果待确认：先提示、重新打开那一块（选中空桌、没选桌也一样）
      if (blocked()) return;
      return void f();
    },
    key: (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void enter();
      } else if (e.key === 'Escape') {
        if (receiptFor !== null) setReceiptFor(null);
        else if (waiting && !pendHidden) setPendHidden(true);
        else if (text) setText('');
        else if (sel) {
          choose(null);
          no('已取消选中');
        }
      } else if (e.key === 'Delete' && !text) {
        e.preventDefault();
        if (blocked()) return;
        const x = needLine();
        if (x) void voidFlow(ctx, x);
      } else if (e.key === 'Tab' && e.target === inputRef.current && !text) {
        // 光标在底部输入框、框里没字时 Tab 换区（Shift+Tab 回上一区）；换到头了再按就放行，光标照常离开输入框
        const keys = [null, ...zones.map((z) => z.key)];
        const i = Math.max(0, keys.indexOf(zone));
        const j = i + (e.shiftKey ? -1 : 1);
        if (j < 0 || j >= keys.length) return;
        e.preventDefault();
        setZone(keys[j] ?? null);
      } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !text) {
        e.preventDefault();
        linePick.move(e.key === 'ArrowDown' ? 1 : -1);
      } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !text) {
        e.preventDefault();
        if (!visible.length) return;
        const i = visible.findIndex((t) => t.id === selId);
        const j = i < 0 ? 0 : (i + (e.key === 'ArrowRight' ? 1 : visible.length - 1)) % visible.length;
        choose(visible[j]!.id);
      } else typeIntoInput(e, inputRef, setText, 40);
    },
  });
  useEffect(() => {
    if (sel) document.querySelector(`[data-testid="tables-tile-${CSS.escape(sel.name)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel?.name]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!session.dining) return <Notice tone="info" title="餐饮功能未开启" className="m-6" />;
  // 餐饮页按页签的权限拦过了（diningTabs.ts）；这里照样自己拦一道：能看桌台（点单或结账）的才进来
  if (!canRead) return <Navigate to="/crm" replace />;

  const counts = Object.fromEntries(TILE_STATES.map((k) => [k, 0])) as Record<TileState, number>;
  for (const t of tables) counts[stOf(t)]++;
  const busyTables = tables.filter((t) => t.session);
  // 待办（照旧版：维修过了预计恢复时间、待清台太久的几桌；餐饮页签上的「待办 n」照旧在页签行）
  const todo = tableTodos(tables, now, dirtyAlert);
  const fresh = recent[0] && Date.now() - recent[0].at < JUST_MS ? recent[0] : null;
  const watchLate: WatchItem[] = tables
    .filter((t) => stOf(t) === 'late')
    .map((t) => ({ tableId: t.id, text: `${t.name} · 待上 ${t.session!.pendingDishes} 份`, side: `等了 ${waitedMinutes(t, now)} 分钟`, late: true }));
  const watchDirty: WatchItem[] = tables
    .filter((t) => !t.session && t.state === 'dirty')
    .map((t) => {
      const m = t.stateSince ? Math.max(0, Math.floor((now - new Date(t.stateSince).getTime()) / 60_000)) : 0;
      return { tableId: t.id, text: `${t.name} · 待清台`, side: `${m} 分钟${m >= dirtyAlert ? `（超过 ${dirtyAlert} 分钟）` : ''}`, late: m >= dirtyAlert };
    });
  const watchOverdue: WatchItem[] = tables
    .filter((t) => !t.session && t.state === 'maintenance' && t.maintenanceUntil && new Date(t.maintenanceUntil).getTime() < now)
    .map((t) => ({ tableId: t.id, text: `${t.name} · ${t.maintenanceReason ?? '维修'}`, side: `预计 ${formatDateTime(t.maintenanceUntil!)}`, late: true }));

  // 选中这桌
  const selState = sel ? stOf(sel) : null;
  const s = sel?.session ?? null;
  const mainName = nameOfSession(s?.mergedInto);
  const subs = sel ? subsOf(sel) : [];
  // 拼台的另一张、挂账的单：明细取到以前只有几样（8.3.25）
  const billRough = !!bill && !detail;
  const isShared = !!s && !!host?.session && s.id !== host.session.id;
  const bills = sameTableBills(host);
  const detailView =
    sel && selState
      ? buildTableDetailView({
          sel,
          selState,
          detail,
          parkedSel,
          isShared,
          billRough,
          mainName,
          subs,
          lines,
          cur,
          now,
          warn,
          inBuffetArea: inBuffetArea(sel),
          can,
          canOrder,
          canGroup,
          tablesOff,
        })
      : null;
  const placeholder = kit.ask ? (kit.ask.placeholder ?? '按数字键选，或 ↑↓ 再回车') : '敲桌号回车（空桌就开台、在用的桌就选中）；感应手牌找它在哪桌';

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper" data-testid="tables-desk">
      <header className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-1 border-b border-line bg-paper-2 px-4 py-2.5 lg:px-6">
        <h1 className="text-[16px] font-bold" data-testid="tables-title">
          {tablesOff ? '桌台账单' : '桌台'}
        </h1>
        <span className="text-[12.5px] text-ink-3">
          {session.storeName} · {session.staff.displayName}
          {!canOrder && ' · 只能看'}
        </span>
        {todo.total > 0 && (
          <span className="text-[12.5px] font-bold text-clay" data-testid="tables-todo">
            待办 {todo.total} 桌{todo.overdue > 0 && ` · 已过预计恢复时间 ${todo.overdue}`}
            {todo.dirtyLong > 0 && ` · 待清台超过 ${dirtyAlert} 分钟 ${todo.dirtyLong}`}
          </span>
        )}
        {can('frontdesk.read') && (
          <button
            type="button"
            onClick={() => setRecordsId(0)}
            className="tap relative h-8 rounded-full border border-line bg-card px-3 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
            data-testid="tables-records"
          >
            结账记录
          </button>
        )}
      </header>
      {!tablesOff && <NoPaperNotice info={menuQ.data?.noPaper} className="mx-4 mt-3 shrink-0 lg:mx-6" />}
      <main className="@container flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-4 overflow-y-auto p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
        {/* 左：桌台看板 */}
        <section className="flex min-h-0 min-w-0 flex-1 basis-[560px] flex-col overflow-hidden rounded-[14px] border border-line bg-card" data-testid="tables-main">
          <div className="shrink-0 space-y-1.5 border-b border-line px-4 py-2.5">
            <p className="text-[13.5px] text-ink-2" data-testid="tables-summary">
              <b className="mr-2 text-[15px] text-ink">桌台</b>
              用餐中 <b className="num text-ink">{busyTables.length}</b> 桌 · <b className="num text-ink">{busyTables.reduce((n, t) => n + t.session!.guests, 0)}</b> 人 · 空闲{' '}
              <b className="num text-ink">{counts.free}</b> 桌
              {(counts.dirty > 0 || counts.fix > 0) && (
                <span className="text-ink-3">
                  {' '}
                  · 待清台 {counts.dirty} · 维修 {counts.fix}
                </span>
              )}
              {parked.length > 0 && <span className="text-ink-3"> · 挂账中 {parked.length} 张</span>}
            </p>
            <Legend counts={counts} warnMinutes={warn} filter={stateFilter} onFilter={setStateFilter} />
            {zones.length > 0 && (
              <div role="tablist" aria-label="桌台分区" className="flex flex-wrap gap-1" data-testid="tables-zones">
                {[{ key: null as string | null, label: '全部', n: tables.length }, ...zones.map((z) => ({ key: z.key as string | null, label: z.label, n: z.tables.length }))].map((z) => (
                  <button
                    key={z.key ?? '_all'}
                    type="button"
                    role="tab"
                    aria-selected={zone === z.key}
                    onClick={() => setZone(z.key)}
                    className={cn('tap relative h-9 rounded-full px-3.5 text-[14px] font-semibold', zone === z.key ? 'bg-pine text-paper' : 'text-ink-2 hover:bg-paper-3')}
                  >
                    {z.label} <span className="num ml-0.5 opacity-80">{z.n}</span>
                  </button>
                ))}
              </div>
            )}
            {tablesOff && (
              <p className="rounded-lg bg-clay-soft px-3 py-1.5 text-[12.5px] font-semibold text-clay" data-testid="tables-off">
                桌台点单已下架：不能开台、加菜；开着的桌照常看、结账、退菜、撤台、转台（店主可在后台「餐饮」里重新打开）
              </p>
            )}
          </div>
          <div className="relative min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
            {boardQ.isError && !boardQ.data ? (
              <LoadFailed title="桌台没取到" onRetry={() => void boardQ.refetch()} />
            ) : boardQ.isPending ? (
              <Skeleton className="h-40" />
            ) : tables.length === 0 ? (
              <Notice tone="info" title="还没有桌台" data-testid="tables-empty">
                店主或能管理价目的岗位在「后台 → 餐饮 → 桌台」里建桌台（例如 A01、包厢 B01）后，这里开台、点单、结账。
              </Notice>
            ) : visible.length === 0 && stateFilter !== 'all' ? (
              <div className="flex flex-col items-center justify-center gap-2 py-10 text-center text-[13px] text-ink-3" data-testid="tables-filter-empty">
                <p>当前状态下没有桌台</p>
                <button
                  type="button"
                  onClick={() => setStateFilter('all')}
                  className="tap relative h-8 rounded-full border border-line bg-paper px-3.5 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
                >
                  显示全部桌台
                </button>
              </div>
            ) : (
              shownFiltered
                .filter((z) => stateFilter === 'all' || z.filtered.length > 0)
                .map((z) => (
                  <section key={z.key} aria-label={z.label} data-testid={`tables-zone-${z.label}`}>
                    <ZoneHead label={z.label} area={z.tables[0]?.area ?? ''} stats={zoneStats(z.tables)} buffet={buffetAreas.includes(z.tables[0]?.area ?? '')} />
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2.5">
                      {z.filtered.map((t) => (
                        <TableTile
                          key={t.id}
                          t={t}
                          busy={held.texts.get(String(t.id))}
                          st={stOf(t)}
                          now={now}
                          mainName={nameOfSession(t.session?.mergedInto)}
                          subCount={subsOf(t).length}
                          selected={t.id === selId}
                          just={!!fresh && fresh.tableId === t.id}
                          dirtyAlert={dirtyAlert}
                          onPick={() => {
                            choose(t.id);
                            autoFocusField(inputRef.current);
                            // 照 demo：点空桌直接开台（只能看的岗位、桌台点单下架、正在问别的时只选中）
                            if (!kit.ask && !t.session && t.state === 'available' && canOrder && !tablesOff) void openFlow(t);
                          }}
                        />
                      ))}
                    </div>
                  </section>
                ))
            )}
          </div>
        </section>

        {/* 右：刚刚、选中这桌、要常看的、这一页的规矩 */}
        <aside className="relative flex min-h-0 w-full flex-col gap-3 overflow-y-auto lg:w-[clamp(270px,32cqw,400px)] lg:shrink-0 [&>*]:shrink-0" data-testid="tables-side">
          <RecentBox
            list={recent}
            onGo={(r) => {
              const t = tables.find((x) => x.id === r.tableId);
              if (t) locate(t);
            }}
          />
          {sel && detailView ? (
            <DetailBox
              title={sel.name}
              statusLabel={detailView.statusLabel}
              statusChip={detailView.statusChip}
              modeBadge={detailView.modeBadge}
              amount={detailView.amount}
              sessionNo={detailView.sessionNo}
              metaChips={detailView.metaChips}
              guestBanner={detailView.guestBanner}
              info={detailView.info}
              buffet={detailView.isBuffet}
              lines={s ? (detail ? detailView.lines : null) : null}
              cur={linePick.row}
              curLineActions={detailView.curLineActions}
              onLine={(i) => {
                linePick.pick(i);
                autoFocusField(inputRef.current);
              }}
              primaryActs={detailView.primaryActs}
              acts={detailView.acts}
              onHistory={() => setHistoryFor({ id: sel.id, name: sel.name })}
              note={
                <>
                  <DeskPresenceNote sessionIds={s ? [s.id] : []} className="mt-1" />
                  <BillChips bills={bills} cur={s?.id ?? null} onPick={(b) => choose(host!.id, b.main ? null : { kind: 'shared', sessionId: b.id })} />
                </>
              }
            >
              {s && !detail && detailQ.isError && <Notice tone="error" title={`明细没取到：${errorMessage(detailQ.error)}`} className="mt-2" />}
              {s && !detail && detailQ.isPending && <Skeleton className="mt-2 h-20" />}
              <TagDrinksBox drinks={detail?.tagDrinks} />
            </DetailBox>
          ) : (
            <div className="rounded-[14px] border border-line bg-card px-4 py-3" data-testid="tables-detail">
              <h2 className="text-[13px] font-bold">选中这桌</h2>
              <p className="mt-0.5 text-[12.5px] text-ink-3">敲桌号回车：空桌就开台，在用的桌就选中。散桌、景观包厢开台三步：桌号 → 人数 → 感应主牌；别的区两步。点一张桌也行，←→ 换桌。</p>
            </div>
          )}
          {receiptFor !== null && <ReceiptBox sessionId={receiptFor} title={`桌 ${sessionTableName(tables, parked, receiptFor) ?? sel?.name ?? ''}`} onClose={() => setReceiptFor(null)} />}
          <ParkedBox list={parked} cur={parkedSel?.id ?? null} onPick={(id) => choose(null, { kind: 'parked', sessionId: id })} />
          <WatchBox
            late={watchLate}
            dirty={watchDirty}
            overdue={watchOverdue}
            onGo={(id) => {
              const t = tables.find((x) => x.id === id);
              if (t) locate(t);
            }}
          />
          <RulesBox testId="tables-rules" rules={TABLE_RULES} />
        </aside>
      </main>

      {/* 底部：左输入框 + 一排键，右「就地问一句」与「结果待确认」 */}
      <footer className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-3 pb-4 lg:px-6" data-testid="tables-bar">
        <div className="min-w-0 flex-1 basis-full lg:basis-[420px]">
          <DeskInput
            id="tables"
            kit={kit}
            keys={digits}
            inputRef={inputRef}
            label={kit.ask ? (kit.ask.options?.length || sa.strict?.options.length ? '选择' : '回答右下') : '桌台'}
            text={text}
            onText={(v) => setText(v.slice(0, 40))}
            placeholder={placeholder}
            name="桌号或手牌号"
          />
          <div className="mt-2 hidden flex-wrap items-center gap-1 md:flex" data-testid="tables-keys">
            {KEYS.map((k) => (
              <button
                key={k.key}
                type="button"
                onClick={() => pressKey(k.key)}
                className="tap relative flex h-8 items-center gap-1 rounded-full border border-line bg-card px-2 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
              >
                <Kbd>{'label' in k ? k.label : k.key}</Kbd> {k.key === 'Enter' ? (sel?.session ? '加菜' : '开台') : k.key === 'F8' && sel?.session ? '结账 / 更多' : k.name}
              </button>
            ))}
          </div>
        </div>
        <div className="w-full min-w-0 lg:w-[400px]" data-testid="tables-ask">
          <TableAskPanel kit={kit} sa={sa} />
          {!kit.ask && waiting && !pendHidden && (
            <PendingBox testId="tables-pending" what={`${waiting.tagCodes.join('、')} ${waiting.summary}`} note="这一步处理完之前不能做别的写操作。按 Esc 先收起。">
              {wt === 'table_open' && <PendingPanel op={openOp} onResolved={(d) => resolved(`${d.tableName} 那一笔核对过了：已经开台（${d.sessionNo}）`)} />}
              {wt === 'table_state' && <PendingPanel op={stateOp} onResolved={() => resolved(`${waiting.tagCodes.join('、')} 那一笔核对过了：${waiting.summary}已经生效`)} />}
              {wt === 'table_merge' && <PendingPanel op={mergeOp} onResolved={() => resolved(`${waiting.tagCodes.join('、')} 那一笔核对过了：${waiting.summary}已经生效`)} />}
              {wt === 'table_checkout' && <PendingPanel op={payOp} onResolved={(d) => resolved(`那一笔结账核对过了：已经结清 ${formatYuan(d.totalAmount)}（${d.checkoutNo}）`)} />}
              {wt === 'table_return' && <PendingPanel op={returnOp} onResolved={(d) => resolved(`那一笔返台核对过了：${d.tableName} 已经回到用餐中（${d.sessionNo}）`)} />}
            </PendingBox>
          )}
          {!kit.ask && waiting && pendHidden && (
            <PendingReopen testId="tables-pending-reopen" onClick={() => setPendHidden(false)}>
              还有一笔结果待确认（{waiting.tagCodes.join('、')}），点这里处理
            </PendingReopen>
          )}
        </div>
      </footer>

      {/* 柚子的当场授权（这一页唯一自己弹的对话框）：经理输自己的账号密码，只管这一条和这个金额 */}
      {pinPrompt.node /* 储值付款问消费密码（收银台改版 CX61） */}
      <AuthorizeDialog<LineVoidGrantRequest>
        open={!!auth}
        request={auth?.request ?? { purpose: 'line_void', scope: { lineId: 0, amount: 0, name: '', reason: '' } }}
        lines={auth?.lines ?? []}
        onClose={() => {
          auth?.resolve(null);
          setAuth(null);
        }}
        onGranted={(g) => {
          auth?.resolve(g.grantId);
          setAuth(null);
        }}
      />
      {/* 结账记录（8.3.25 照旧版）：补打结账单、反结账、退款单，柚子现成的对话框（新版收银台同一个） */}
      <CheckoutRecordsDialog
        open={recordsId !== null}
        focusId={recordsId || null}
        onClose={() => {
          setRecordsId(null);
          refresh();
        }}
      />
      {historyFor && <TableHistoryDialog table={historyFor} onClose={() => setHistoryFor(null)} />}
      {/* 组合收款 / 优惠 / 免单 / 扫码 / 先开班：打开柚子现成的桌台结账面板（照 demo） */}
      {panelFor !== null && (
        <TableCheckoutDialog
          open
          sessionId={panelFor}
          choices={busyTables.map((t) => ({ sessionId: t.session!.id, tableName: t.name, guests: t.session!.guests }))}
          onClose={() => {
            setPanelFor(null);
            refresh();
          }}
          onDone={(d) => {
            setPanelFor(null);
            panelPaid(ctx, d);
            void putBoard((b) =>
              withSettled(
                b,
                d.bills.flatMap((x) => x.tableSessionId ?? []),
                toDirty,
              ),
            ).then(refresh);
          }}
        />
      )}
    </div>
  );
}
