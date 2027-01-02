/**
 * CRM 房态流程优化 P04 需求 12「项目安排」（店主 2026-12-08，docs/CRM_ROOM_FLOW.md 第 10 节）：几位客人一起来，在一张表里一行一位填好
 * （手牌 → 姓名带出来、项目、技师、房间），点「一次性出单」先核对（轮钟派给谁写出来，不对可以改成点钟），确认后一次出几单。
 * 每一行就是房态中心的一次登记；提交前逐行核对，服务端整批再核一遍，任何一行不过整批不出，提示第几行。
 * 超时、断网照「结果待确认」：按原编号查回、原样重提或确认作废（挂账一类，记着这几位客人）。
 * 第二份文档 P03（店主 2026-12-09，第 15 节）：改成一列一位客人的看板（RoomArrangeColumn），选房、选项目用弹窗（roomArrangePickers），
 * 敲字或按分类都能选，用不了的房间置灰写原因；出单前核对不过的列描红并滚到眼前；Ctrl + Enter 出单、「复制」同项目同房间再加一位。
 * 店主 2026-12-10：技师默认轮排，没人空的不拦，先开房候排（钟房补排技师）；点钟在技师框里敲工号回车；过夜是「不过夜 / 过夜」两个按钮。
 * 店主 2026-12-11：过夜的那一列可以拍「留夜确认单」（选填）：出单成功以后挂到那一位的登记单上，挂不上的在康美养生的房间详情里补传。
 * 店主 2026-12-12（docs/CRM_ROOM_FLOW.md 第 42 节）：有人在用、还没满的多人间能选，选的时候再确认一次，出单按同房加人。
 * 店主 2026-12-12（第 43 节）：「自动排房」——下面一个按钮给还没选房间的几位一起排（按人数与空闲房间，一起来的尽量排进一间），
 * 每一位的选房弹窗里也有，点一下给这一位排（与整批排的是同一个结果）。
 * 店主 2026-12-12（第 45 节）：「自动排房」前面勾房型（底部与每一位的选房弹窗是同一份勾选）：没动过时每一位按自己的项目排进对得上的房型
 * （头疗项目进头疗房），勾过的这一批都只排进勾的那几类；出单以后回到按项目。
 * 店主 2026-12-14（第 51 节）：每一列能填这一位自己的开单员（选填），空着的照最下面的开单员，那个也空着记登录账号；一列就是一位，不写人数。
 * 店主 2026-12-16（第 62 节，DV8）：「项目安排也要改可以支持刷手牌，光标在哪列就填入哪列」——键盘式读卡器、本机设备服务报的读卡都认
 * （新版共用的 deskCard.ts，光标在不在输入框里都认），按芯片号查到手牌填进光标所在的那一位（placeSwipe），再查出客人；
 * 手牌框里敲（或慢的读卡器打）进芯片号回车，也按芯片号查。
 */
import { oneSeat } from './roomRandom';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router';
import { Plus, WandSparkles } from 'lucide-react';
import type { ClockroomBoard } from '@shared/clockroom';
import { formatYuan } from '@shared/money';
import { normalizeTagCode, TAG_CODE_PATTERN } from '@shared/frontdesk';
import { CARD_UID_PATTERN, normalizeCardUid } from '@shared/frontdesk-risk';
import { asksOvernight, MAX_SELLER_NO, NIGHT_SLIP, ROOM_BATCH_MAX, type RoomCard, type RoomCenterBoard, type RoomGuestBooking, type RoomGuestLookup } from '@shared/room-center';
import { bookingCallType } from '@shared/tech-bookings';
import type { GuestMassageDeskOrder } from '@shared/guest-massage';
import type { ImageRef } from '@shared/requests';
import type { ServiceItem } from '@shared/types';
import { CALL_TYPE_LABELS, gradeTier } from '@shared/technicians';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Input, Kbd, Notice, Segmented, Skeleton } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { composing } from '../../lib/keymap';
import { noKeys, typesText } from '../../lib/keysMode';
import { useCatalog } from '../../lib/queries';
import { serverNowMs } from '../../lib/serverClock';
import { useCan, useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { PendingPanel, pendingFor, useFrontdeskOp, useFrontdeskPending } from '../frontdesk/pending';
import { PrintButton } from '../print/PrintButton';
import { triggerRoomAutoPrint } from '../print/silentPrint';
import { SWIPE_TEXT, useDeskCardSwipe, type CardMessage } from './deskCard';
import { ArrangeColumn } from './RoomArrangeColumn';
import { useGuestPlan } from './guestPlan';
import { roomGone, useArrangeHolds } from './RoomArrangeHolds';
import { useArrangeTechs } from './RoomArrangeTechs';
import { GuestMassageAlerts, canViewGuestMassageOrders } from './GuestMassageAlerts';
import { bindNightSlips } from './NightSlip';
import {
  autoArrange,
  autoSeats,
  autoTypePanel,
  ARRANGE_BATCH_URL,
  arrangePreset,
  autoTypeScope,
  blankRow,
  overrideRoomFitText,
  overrideRoomPicks,
  placeSwipe,
  planArrange,
  roomPicks,
  shownTypes,
  swipeFillPatch,
  swipeSnapshot,
  type ArrangeRow,
  type SwipeSaved,
  type AutoTypes,
  type PlannedRow,
  type RoomAuto,
  type RoomPick,
  type RowProblem,
} from './roomArrangeModel';
import { AutoRoomTypes, ItemPickerDialog, RoomPickerDialog, type AutoTypesBox } from './roomArrangePickers';
import { OpErrorNotice } from './roomDeskConflicts';
import { heldFor, canDo, dispatchable, byTechNo, fitsItem, isDual, itemsForRoom, roomItemsFor, roomName, techLabel } from './roomDeskModel';
import { foundPosted, lookupRoomCard, useClockroom, useRefreshRoomCenter, useRoomCenter } from './roomQueries';

let rowSeq = 0;
const nextRow = () => blankRow(`r${++rowSeq}`);
/** 开着窗口时刷卡不读（DV9）：不往窗口后面的几位里填，选房、选项目的搜索框里也不留卡号 */
const SWIPE_PAUSED = '正在选房间、项目或核对出单，刷卡没有读：关掉窗口再刷';
const dialogOpen = () => !!document.querySelector('[role="dialog"], [role="alertdialog"]');
/** 这个元素在哪一位客人的列（卡）里：那一位的 id；不在哪一位里为 null */
const colOf = (el: EventTarget | null): string | null => (el instanceof Element ? (el.closest('[data-arrange-row]')?.getAttribute('data-arrange-row') ?? null) : null);

export function RoomArrangePage() {
  const session = useSession();
  const can = useCan();
  const canManualCall = can('technician.dispatch');
  const canOverrideRoomFit = can('room.arrange');
  const qc = useQueryClient();
  const navigate = useNavigate();
  const boardQ = useRoomCenter();
  const clockQ = useClockroom();
  const catalog = useCatalog();
  const refresh = useRefreshRoomCenter();
  const board = boardQ.data;
  const clock: ClockroomBoard | undefined = clockQ.data;
  const techs = useMemo(() => [...(clock?.technicians ?? [])].filter(dispatchable).sort(byTechNo), [clock]);
  const [rows, setRows] = useState<ArrangeRow[]>(() => [nextRow(), nextRow()]);
  /** 开单员（店主 2026-12-14：写在最下面、选填）：哪一位没填自己的就记这个，这个也空着的服务端记这次登录的系统账号 */
  const [seller, setSeller] = useState('');
  const [start, setStart] = useState<'later' | 'now'>('later');
  const [problems, setProblems] = useState<RowProblem[]>([]);
  const [confirm, setConfirm] = useState<PlannedRow[] | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [doneSpaces, setDoneSpaces] = useState<number[]>([]);
  /** 点了「自动排房」：排进了哪几间、哪几位没排上（店主 2026-12-12） */
  /** confirm：首选房满了推的能做的几间（店主 2026-12-15 FJ35），前台点「确认排进去」才填上 */
  const [autoNote, setAutoNote] = useState<{ tone: 'success' | 'warning' | 'info'; title: string; lines: string[]; confirm?: { rowId: string; room: RoomCard; line: string }[] } | null>(null);
  /** 自动排房排进哪几类房（店主 2026-12-12）：null 是没动过、每一位按自己的项目；底部与选房弹窗同一份 */
  const [autoTypes, setAutoTypes] = useState<AutoTypes>(null);
  /** 正在给哪一位选房间 / 项目（弹窗） */
  const [picking, setPicking] = useState<{ id: string; what: 'room' | 'item'; seed?: number } | null>(null);
  /** 这一次提交的是哪几行（行的 id 与手牌）：出单成功只清这几行；过夜拍了留夜确认单的，出单成功以后挂到那一位的登记单上 */
  const sent = useRef<{ id: string; tag: string; visitId: number; spaceId: number | null; photos: ImageRef[] }[]>([]);
  /** 留夜确认单还在上传的那几列（行的 id）：传完才出单 */
  const [slipBusy, setSlipBusy] = useState<ReadonlySet<string>>(new Set());
  /** 出单成功了、留夜确认单没挂上的（手牌与原因）：单照样出了，去房间详情里补传 */
  const [slipErr, setSlipErr] = useState<string[]>([]);
  const allPending = useFrontdeskPending();
  const op = useFrontdeskOp<RoomCenterBoard | true>({ type: 'bill_post', visitId: null, staffName: session.staff.displayName, pick: foundPosted });
  const tagCheck = board?.tagCheck ?? true;
  const startNow = start === 'now' && !tagCheck;
  /** 服务端拒绝时写的第几行（details.row） */
  const badRow = op.state.phase === 'error' && typeof op.state.details?.row === 'number' ? op.state.details.row : null;
  // 核对不过（本机的或服务端写的第几位）：把第一位要改的那一列滚到眼前
  const firstBad = problems[0]?.row ?? badRow;
  useEffect(() => {
    if (firstBad === null) return;
    document.querySelector(`[data-testid="arrange-col-${firstBad}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [firstBad, problems]);

  const patch = (id: string, p: Partial<ArrangeRow>) => {
    setRows((list) => list.map((r) => (r.id === id ? { ...r, ...p } : r)));
    setProblems([]);
    setDone(null);
    setDoneSpaces([]);
    setAutoNote(null);
  };
  const lookup = async (r: ArrangeRow) => {
    const tag = r.tag.trim();
    if (!tag) return patch(r.id, { guest: null, lookupError: null });
    // 查回来时这一行的手牌已经改了（又刷了另一张）：旧的结果不盖新输入
    const settle = (p: Partial<ArrangeRow>) => setRows((list) => list.map((x) => (x.id === r.id && x.tag.trim() === tag ? { ...x, ...p } : x)));
    try {
      // 框里是芯片号（手敲的，或慢的读卡器没被认成刷卡）：先按芯片号查到手牌（DV8）
      let code = tag;
      const uid = normalizeCardUid(tag);
      if (!TAG_CODE_PATTERN.test(normalizeTagCode(tag)) && CARD_UID_PATTERN.test(uid)) {
        const found = await lookupRoomCard(uid);
        if (!found.found) return settle({ guest: null, lookupError: SWIPE_TEXT.unbound });
        code = found.tag.code;
      }
      const g = await api.get<RoomGuestLookup>(`/api/room-center/guest?tag=${encodeURIComponent(code)}`);
      settle({ guest: g, tag: g.tagCode, lookupError: null });
    } catch (e) {
      settle({ guest: null, lookupError: errorMessage(e) });
    }
  };

  // 刷手牌（店主 2026-12-16「光标在哪列就填入哪列」，DV8）：填进光标所在的那一位；光标不在哪一位里时看刚点过的那一位（iPad 上点按钮不留光标）
  const touched = useRef<string | null>(null);
  const toast = useToast();
  const say = (m: CardMessage) => toast({ tone: m.tone === 'ok' ? 'success' : m.tone === 'warn' ? 'info' : 'error', title: m.text });
  const remember = (e: { target: EventTarget }) => {
    const id = colOf(e.target);
    if (id) touched.current = id;
  };
  /** 挂在放各位的那一层上：点过、光标进过哪一位都记下 */
  const trackCol = { onPointerDownCapture: remember, onFocusCapture: remember };
  useDeskCardSwipe<Map<string, SwipeSaved>>({
    // 房态、钟房、项目取回来以后才收（还没取到时读卡器打的字照常进框）
    active: !!board && !!clock && !!catalog.data,
    lookup: lookupRoomCard,
    paused: picking || confirm ? SWIPE_PAUSED : null,
    // 窗口里也收（选房、选项目的搜索框不留卡号），开着窗口时不读（paused、onTag 里的 dialogOpen）；只排除自己收读卡的框
    accept: (t) => !(t instanceof Element) || !t.closest('[data-tag-input], [data-no-swipe]'),
    // 读卡器打进手牌框的字清掉了那一位的客人与预约（swipeSnapshot）；deskCard 先把框里的字写回去（那一下 onTag 又清一遍预约），再调这里
    snapshot: () => swipeSnapshot(rows),
    restore: (saved) =>
      setRows((list) =>
        list.map((r) => {
          const s = saved.get(r.id);
          return s ? { ...r, ...s } : r;
        }),
      ),
    // 已经在哪一位由 onTag 说；这里只防读卡器一次滴卡报两遍（3 秒内）
    isDuplicate: () => false,
    onTag: (hit) => {
      // 别的窗口开着（结果待确认的作废、授权……）：不往后面的几位里填
      if (dialogOpen()) {
        say({ tone: 'warn', text: SWIPE_PAUSED });
        return false;
      }
      // 光标 = 能敲字的框里的光标；焦点在按钮上（选完房间、项目，窗口把焦点还给那一位的按钮）只算刚点过的那一位，不换掉它的手牌
      const active = document.activeElement;
      const at = placeSwipe(rows, hit.code, { focused: typesText(active) ? colOf(active) : null, touched: colOf(active) ?? touched.current, max: ROOM_BATCH_MAX });
      if (at.kind === 'elsewhere') {
        say({ tone: 'warn', text: `手牌 ${hit.code} 已经在第 ${at.n} 位` });
        return false;
      }
      if (at.kind === 'full') {
        say({ tone: 'warn', text: `${ROOM_BATCH_MAX} 位都有手牌了：要换哪一位，点一下那一位的手牌框再刷` });
        return false;
      }
      setDone(null);
      if (at.kind === 'add') {
        const row: ArrangeRow = { ...nextRow(), tag: hit.code };
        setRows((list) => (list.length >= ROOM_BATCH_MAX ? list : [...list, row]));
        void lookup(row);
        say({ tone: 'ok', text: `加了第 ${rows.length + 1} 位：手牌 ${hit.code}` });
        return;
      }
      const row = rows.find((r) => r.id === at.rowId)!;
      patch(row.id, swipeFillPatch(row, hit.code));
      void lookup({ ...row, tag: hit.code });
      say(at.replaced ? { tone: 'warn', text: `第 ${at.n} 位的手牌 ${at.replaced} 换成了 ${hit.code}` } : { tone: 'ok', text: `第 ${at.n} 位：手牌 ${hit.code}` });
    },
    onMessage: say,
  });

  const env = () => ({
    items: catalog.data?.items ?? [],
    rooms: board?.rooms ?? [],
    techs,
    rules: clock?.techRules,
    capacityCheck: board?.capacityCheck ?? true,
    designatedIdleOnly: board?.designatedIdleOnly ?? false,
    defaultMinutes: clock?.rules.defaultMinutes ?? 60,
    now: serverNowMs(),
    pendingVisit: (visitId: number) => !!pendingFor(allPending, 'bill_post', visitId),
    canOverrideRoomFit,
  });
  const excluded = new Set(board?.autoExcluded ?? []);
  // 别处正在给同一位客人安排、加单、结账（防并发 BK30）：刷上手牌就问，先不安排的只清掉这一位的手牌
  const planAsk = useGuestPlan(op.locked ? [] : rows.flatMap((r) => (r.guest ? [r.guest] : [])), (visitId) => {
    setRows((list) => list.map((r) => (r.guest?.visitId === visitId ? { ...r, tag: '', guest: null, lookupError: null } : r)));
    // 核对框是按那时候填的算好的，还列着这一位：收起来，再出单重新核对（内测复盘，2027-01-01）
    setConfirm(null);
  });
  const holds = useArrangeHolds({
    rooms: board?.rooms ?? [],
    rows,
    locked: op.locked,
    refetch: () => boardQ.refetch(),
    pick: (id) => setPicking({ id, what: 'room', seed: Math.random() }),
    release: (ids, room, again, why) => {
      const off = (list: ArrangeRow[]) => list.map((r) => (ids.includes(r.id) ? { ...r, roomKey: null, join: false, autoRoom: false, overrideRoomFit: false } : r));
      setRows(off);
      setProblems([]);
      setConfirm(null);
      const who = `第 ${rows.flatMap((r, i) => (ids.includes(r.id) ? [i + 1] : [])).join('、')} 位`;
      if (!again) return setAutoNote({ tone: 'warning', title: `${why}：${who}换一间（手牌、项目都还在）`, lines: [] });
      // 只另排这几位：别的还没选房间的当没填，序号照旧
      autoAll(
        off(rows).map((r) => (r.roomKey === null && !ids.includes(r.id) ? { ...r, tag: '', guest: null, itemId: null } : r)),
        room,
        `${why}，${who}另排：`,
      );
    },
  });
  /** 选好技师：预约里固定的那位记扩钟，别的点钟；null 改回轮排 */
  const setTech = (rowId: string, techId: number | null) => {
    const bk = rows.find((x) => x.id === rowId)?.booking ?? null;
    const nextCall = techId !== null && bk && bookingCallType(bk.bookingType, bk.technicianId, techId) === 'call' ? 'call' : 'designated';
    patch(rowId, { techId, techText: '', callType: nextCall });
  };
  // 技师先占住（防并发 BK25）
  const techHolds = useArrangeTechs({
    clock,
    rows,
    locked: op.locked,
    refetch: () => clockQ.refetch(),
    set: setTech,
    release: (ids, why) => {
      setRows((list) => list.map((r) => (ids.includes(r.id) ? { ...r, techId: null, techText: '' } : r)));
      setProblems([]);
      setConfirm(null);
      const who = `第 ${rows.flatMap((r, i) => (ids.includes(r.id) ? [i + 1] : [])).join('、')} 位`;
      setAutoNote({ tone: 'warning', title: `${why}：${who}换一位技师，不填就轮排（手牌、项目、房间都还在）`, lines: [] });
    },
  });
  /** 能勾的房型（按康美养生面板大类及旗下房型分组，剔除全员不参加自动排房的整组） */
  const typePanel = autoTypePanel(board?.rooms ?? [], board?.categories ?? [], excluded);
  const typeChoices = typePanel.choices;
  const itemById = (id: number | null) => catalog.data?.items.find((x) => x.id === id) ?? null;
  /** 自动排房要另外看的：后台「不加入自动排房」的房间、排队等房留出来的房、勾的房型（没动过按每一位的项目） */
  const autoOpts = (include?: string, skip?: RoomCard) => ({
    // 别处正在用的（防并发 BK21：占了一位的双人间也算）、刚让出去的那间也不排
    excluded: new Set([...excluded, ...(board?.rooms ?? []).flatMap((r) => (r.spaceId !== null && (r.key === skip?.key || holds.busy(r)) ? [r.spaceId] : []))]),
    waits: board?.waits ?? [],
    include,
    seed: include ? picking?.seed : undefined,
    scope: (item: ServiceItem | null) => autoTypeScope(autoTypes, item, typeChoices, board?.rooms ?? []),
  });
  /** 勾选框：打勾的是勾过的，没动过的是 items 这几个项目对得上的房型 */
  const typesBox = (items: readonly (ServiceItem | null)[]): AutoTypesBox => ({
    choices: typeChoices,
    groups: typePanel.groups,
    excludedGroups: typePanel.excludedGroups,
    checked: shownTypes(autoTypes, items, typeChoices, board?.rooms ?? []),
    byItem: autoTypes === null,
    onChange: (next) => {
      setAutoTypes(next);
      setAutoNote(null);
    },
    onReset: () => {
      setAutoTypes(null);
      setAutoNote(null);
    },
  });
  /** 房间定下来时：这间不记过夜的，过夜放开；自动排房绝不带跨房型标记 */
  const roomPatch = (room: RoomCard, join: boolean, autoRoom: boolean, overrideRoomFit = false): Partial<ArrangeRow> => ({
    roomKey: room.key,
    join,
    autoRoom,
    overrideRoomFit: overrideRoomFit && !autoRoom,
    soloConfirmed: undefined,
    ...(!asksOvernight(room.kind, room.businessType) ? { overnight: false } : {}),
  });
  // 从康美养生带过来的手牌、房间（店主 2026-12-15：康美部在康美养生刷手牌、点空房「开房」）：放进第一位、查出客人，然后把参数从地址里拿掉
  const [params, setParams] = useSearchParams();
  const preset = useRef(false);
  useEffect(() => {
    const got = arrangePreset(params);
    if (preset.current || !got) return;
    if (got.roomKey && !board) return; // 房态还没到：等下一轮再选房
    preset.current = true;
    const room = got.roomKey ? board?.rooms.find((x) => x.key === got.roomKey) : undefined;
    const tag = got.tag ? normalizeTagCode(got.tag) : '';
    const first = rows[0]!;
    patch(first.id, { ...(tag ? { tag, guest: null, lookupError: null } : {}), ...(room ? roomPatch(room, false, false) : {}) });
    if (tag) void lookup({ ...first, tag });
    const next = new URLSearchParams(params);
    next.delete('tag');
    next.delete('room');
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, board]);
  /** 有没排上的：别处正在用、所以跳过的空房写出来，不让人以为真没房了 */
  const heldNote = (missed: number) => {
    const list = missed ? (board?.rooms ?? []).filter((r) => r.status === 'free' && holds.busy(r)) : [];
    return list.length ? [`别处正在用、没有排的：${list.map((r) => `${roomName(r)}（${holds.texts.get(r.key)}）`).join('、')}；要用就点房间手选，可以接手`] : [];
  };
  /** 下面的「自动排房」：还没选房间的几位一起排（刷了手牌或选了项目的；已经选了房间的不动） */
  const autoAll = (rows: readonly ArrangeRow[], skip?: RoomCard, lead = '') => {
    const { seats, misses, targets } = autoArrange(rows, env(), autoOpts(undefined, skip));
    setProblems([]);
    setDone(null);
    if (targets === 0) {
      return setAutoNote({
        tone: 'info',
        title: rows.some((r) => r.roomKey === null) ? '先刷手牌或选项目，再自动排房' : '每一位都已经选了房间：要重排，先点房间右边的 × 清掉',
        lines: [],
      });
    }
    // 店主 2026-12-15（FJ35）：首选房满了推的能做的那间先不填，前台确认了才排进去
    setRows((list) =>
      list.map((r) => {
        const got = seats.get(r.id);
        return got && !got.confirm ? { ...r, ...roomPatch(got.room, false, true) } : r;
      }),
    );
    const confirm = rows.flatMap((r, i) => {
      const got = seats.get(r.id);
      return got?.confirm ? [{ rowId: r.id, room: got.room, line: `第 ${i + 1} 位 → ${roomName(got.room)}（${got.reason}）` }] : [];
    });
    // 按房间写：哪几位进了哪一间、为什么
    const byRoom = new Map<string, { room: RoomCard; reason: string; who: number[] }>();
    rows.forEach((r, i) => {
      const got = seats.get(r.id);
      if (!got || got.confirm) return;
      const cur = byRoom.get(got.room.key) ?? { room: got.room, reason: got.reason, who: [] };
      cur.who.push(i + 1);
      byRoom.set(got.room.key, cur);
    });
    const placed = seats.size - confirm.length;
    setAutoNote({
      tone: misses.length || confirm.length ? 'warning' : 'success',
      title:
        placed === 0 && confirm.length === 0
          ? `${lead}${misses.length} 位都没排上（一单都还没出）`
          : `${lead}自动排好 ${placed} 位${confirm.length ? `，${confirm.length} 位有备选房，等你确认` : ''}${misses.length ? `，${misses.length} 位没排上` : ''}：看一眼不合适的点房间换（还没出单）`,
      lines: [...[...byRoom.values()].map((x) => `第 ${x.who.join('、')} 位 → ${roomName(x.room)}（${x.reason}）`), ...misses.map((m) => `第 ${m.row} 位：${m.text}`), ...heldNote(misses.length)],
      confirm,
    });
  };
  /** 首选房满了推的能做的那几间：前台确认了才填上（FJ35）；不确认的照旧空着，可以排队等首选房 */
  const confirmAuto = () => {
    const list = autoNote?.confirm ?? [];
    const current = env();
    if (
      list.some(({ rowId, room }) => {
        const row = rows.find((x) => x.id === rowId);
        if (!row || row.roomKey !== null) return true;
        const choice = current.rooms.find((x) => x.key === room.key);
        const held = choice && heldFor(board?.waits, choice);
        const others = rows.filter((x) => x.roomKey === room.key).length + list.filter((x) => x.room.key === room.key).length;
        return (
          (row.itemId !== null && !itemById(row.itemId)?.active) ||
          !choice ||
          choice.capacity !== room.capacity ||
          others > autoSeats(choice) ||
          (held && held.visitId !== row.guest?.visitId) ||
          (choice.spaceId !== null && excluded.has(choice.spaceId)) ||
          holds.busy(choice) ||
          !roomPicks(current, itemById(row.itemId), []).some((p) => p.room.key === room.key && p.ok && !p.join)
        );
      })
    )
      return setAutoNote({ tone: 'warning', title: '房间或本批安排有变化，请重新排房', lines: [] });
    setRows((rs) =>
      rs.map((r) => {
        const got = list.find((x) => x.rowId === r.id);
        return got && r.roomKey === null
          ? {
              ...r,
              ...roomPatch(got.room, false, true),
              soloConfirmed: rows.some((x) => x.roomKey === got.room.key) || list.some((x) => x !== got && x.room.key === got.room.key) ? undefined : got.room.capacity,
            }
          : r;
      }),
    );
    setAutoNote((n) =>
      n ? { ...n, tone: 'success', title: `已确认 ${list.length} 位的备选房：看一眼不合适的点房间换（还没出单）`, lines: [...n.lines, ...list.map((x) => x.line)], confirm: [] } : n,
    );
  };
  /** 选房弹窗里的「自动排房」：与整批排的同一个结果，只填这一位 */
  const autoFor = (row: ArrangeRow, picks: RoomPick[]): RoomAuto => {
    const { seats, misses } = autoArrange(rows, env(), autoOpts(row.id));
    const got = seats.get(row.id);
    const pick = got ? (picks.find((p) => p.room.key === got.room.key && p.ok && !p.join) ?? null) : null;
    if (pick && got) {
      const alone = !oneSeat(got.room) && !rows.some((x) => x !== row && x.roomKey === got.room.key);
      if (alone && !got.confirm) return { pick, reason: '同伴还没选房，这次只给一位填房号，请确认或返回整批自动排房', confirm: true };
      return { pick, reason: got.reason, confirm: got.confirm };
    }
    return { pick: null, reason: misses.find((m) => m.row === rows.indexOf(row) + 1)?.text ?? '没有能自动排的空房：手动选一间' };
  };
  const review = () => {
    setDone(null);
    setAutoNote(null);
    const uploading = rows.flatMap((r, i) => (slipBusy.has(r.id) && r.overnight ? [{ row: i + 1, text: `${NIGHT_SLIP}还在上传，传完再出单（不拍也行：选填）` }] : []));
    if (uploading.length) return setProblems(uploading);
    const { plan, problems: found } = planArrange(rows, env());
    setProblems(found);
    if (found.length === 0) setConfirm(plan);
  };
  const submit = async (plan: PlannedRow[]) => {
    // 候排的这次不挂账（补排技师时按技师定价挂）
    const total = plan.reduce((s, p) => s + (p.awaitTech ? 0 : p.unit), 0);
    const waiting = plan.filter((p) => p.awaitTech).length;
    sent.current = plan.map((p) => ({ id: rows[p.row - 1]!.id, tag: p.tagCode, visitId: p.visitId, spaceId: p.room.spaceId, photos: p.overnight ? rows[p.row - 1]!.photos : [] }));
    const r = await op.submit((key) => ({
      url: ARRANGE_BATCH_URL,
      body: {
        clientKey: key,
        sellerNo: seller.trim(),
        start: startNow ? 'now' : 'later',
        rows: plan.map((p) => ({
          tagCode: p.tagCode,
          spaceId: p.room.spaceId,
          itemId: p.item.id,
          ...(p.sendTier ? { tier: p.sendTier } : {}),
          ...(p.tech ? { technicianId: p.tech.id } : { awaitTech: true }),
          callType: p.callType,
          overnight: p.overnight,
          // 店主 2026-12-12：有人在用的多人间，选房时确认过同房加人
          ...(p.join ? { join: true } : {}),
          // 店主 2026-12-12：房间是「自动排房」排的，记进排房记录
          ...(p.autoRoom ? { autoRoom: true } : {}),
          // 特殊情况：康美部员工手动二次确认后的跨房型安排（自动排房禁用）
          ...(p.overrideRoomFit && !p.autoRoom ? { overrideRoomFit: true } : {}),
          // 店主 2026-12-14：这一位自己填了开单员的才带；没带的服务端照上面的 sellerNo
          ...(p.sellerNo ? { sellerNo: p.sellerNo } : {}),
          // 店主 2026-12-16：关联的技师预约（出单时核销到店并写入钟单 booking_id）
          ...(p.bookingId ? { bookingId: p.bookingId } : {}),
          // 店主 2026-12-19：康美养生 VIP 优先服务（迁移 1027）
          ...(p.vip ? { vip: true } : {}),
          // 关联包房按摩待排房单：由服务端在同一事务内核验并标为 arranged
          ...(p.guestMassageOrderId ? { guestMassageOrderId: p.guestMassageOrderId } : {}),
          expectedTotal: p.unit,
        })),
      },
      tagCodes: plan.map((p) => p.tagCode),
      summary: `项目安排 · ${plan.length} 位${waiting ? `（${waiting} 位候排）` : ''}：${plan.map((p) => `${p.tagCode} ${roomName(p.room)}${p.sellerNo ? `（开单员 ${p.sellerNo}）` : ''}`).join('、')}；开单员 ${seller.trim() || '没填（记登录账号）'}`,
      amount: total,
      visitIds: plan.map((p) => p.visitId),
    }));
    setConfirm(null);
    if (r) finished(plan.length, r === true ? null : r);
  };
  /** 出单成功以后挂留夜确认单（一位一位挂；挂不上的不影响已经出的单，列出来去房间详情里补传） */
  const bindSlips = async (out: typeof sent.current, board: RoomCenterBoard | null) => {
    const errs: string[] = [];
    let last = board;
    for (const o of out) {
      if (!o.photos.length || o.spaceId === null) continue;
      const got = await bindNightSlips(o.spaceId, o.visitId, o.photos, last);
      if (got.board) {
        last = got.board;
        refresh(got.board);
      }
      if (got.error) errs.push(`手牌 ${o.tag}：${got.error}`);
    }
    setSlipErr(errs);
  };
  /** 出单成功只清这一批提交的行；「结果待确认」期间改了手牌（换了客人）的行、新加的行留着 */
  const finished = (n: number | null, board: RoomCenterBoard | null = null) => {
    refresh(board);
    void clockQ.refetch();
    void qc.invalidateQueries({ queryKey: ['bookings'] });
    void qc.invalidateQueries({ queryKey: ['tech-bookings'] });
    const out = sent.current;
    sent.current = [];
    setSlipErr([]);
    void bindSlips(out, board);
    setRows((list) => {
      const left = list.filter((r) => !out.some((o) => o.id === r.id && o.tag === r.tag.trim()));
      return left.length ? left : [nextRow(), nextRow()];
    });
    setProblems([]);
    setAutoTypes(null);
    const spaces = [...new Set(out.map((o) => o.spaceId).filter((x): x is number => x !== null))];
    setDoneSpaces(spaces);
    setDone(n === null ? '这一批核对过了：已经出单' : `已出 ${n} 单：康美养生、钟房跟着更新`);
    if (spaces.length > 0) triggerRoomAutoPrint(`/print/room-open/${spaces.join(',')}`, '康美开房单', toast);
  };

  // Ctrl + Enter 一次性出单（选房、选项目、核对的弹窗开着时不接）。听整页的键：用弹窗选完房间、项目以后光标不在哪个框里，
  // 原来只听这一块里面的，按了没反应、要改用鼠标（试营业前排查 2026-12-31）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || composing(e)) return;
      if (picking || confirm || op.busy || op.locked || document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      review();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (boardQ.isError || clockQ.isError || catalog.isError) {
    return (
      <div className="p-4">
        <LoadFailed
          title="房态、钟房或项目没取回来"
          onRetry={() => {
            void boardQ.refetch();
            void clockQ.refetch();
            void catalog.refetch();
          }}
        >
          取回来以后才能安排；已经填的不会丢。
        </LoadFailed>
      </div>
    );
  }
  if (!board || !clock || !catalog.data) {
    return (
      <div className="space-y-2 p-4" aria-busy>
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  const items = catalog.data.items;
  /** 哪一位没填自己的开单员时记谁（每一列框里的提示）：最下面填的，那个也没填是登录账号 */
  const sellerFallback = seller.trim() || session.staff.username;
  const problemOf = (i: number) =>
    problems.find((p) => p.row === i + 1)?.text ??
    (badRow === i + 1 && op.state.phase === 'error' ? op.state.message.replace(/^第 \d+ [位行]：/, '') : null) ??
    rows[i]!.lookupError ??
    (op.locked ? null : roomGone(rows[i]!, roomOf(rows[i]!)));
  const itemOf = (r: ArrangeRow) => items.find((x) => x.id === r.itemId) ?? null;
  const roomOf = (r: ArrangeRow) => board.rooms.find((x) => x.key === r.roomKey) ?? null;
  const active = picking ? rows.find((r) => r.id === picking.id) : undefined;
  const activeN = active ? rows.indexOf(active) + 1 : 0;
  const activeRoom = active ? roomOf(active) : null;
  /** 正在选房间的那一位能选的：别的几位已经选了的算占着 */
  const picksFor = (pick: typeof roomPicks | typeof overrideRoomPicks) => {
    if (!active || picking?.what !== 'room') return [];
    const taken = rows.filter((x) => x.id !== active.id).map((x) => x.roomKey);
    return pick(env(), itemOf(active), taken);
  };
  const activePicks = picksFor(roomPicks);
  const activeOverridePicks = canOverrideRoomFit ? picksFor(overrideRoomPicks) : [];
  /** 填了手牌、项目或房间的几位（没填的空列、空卡不算） */
  const filled = rows.filter((r) => r.tag.trim() || r.itemId !== null || r.roomKey !== null).length;
  /**
   * 电脑与 iPad 两种排法（店主 2026-12-16，docs/CRM_ROOM_FLOW.md 第 58 节）：「项目安排这个 PC 端应该还是延用之前一列一列的排版，这种排版是只针对 iPad 做的调整」。
   * 只有中间不同：电脑照 8.4.193 以前一列一位、横着排（多了左右滑）；iPad（不用快捷键的设备，lib/keysMode.ts）照店主确认的预览（#601）一张卡一位、卡里左右两列。
   * 上面的标题与开始时间、下面的常驻底栏两边都照 #601（店主 12-16 看了 v8.5.5：「下面这里不用改我的啊」）；键盘说明只在电脑上有。两种排法里填的、出的单一样
   */
  const tablet = noKeys();
  const unit = tablet ? '张' : '列';
  const columns = rows.map((r, i) => (
    <ArrangeColumn
      key={r.id}
      n={i + 1}
      layout={tablet ? 'card' : 'column'}
      row={r}
      item={itemOf(r)}
      room={roomOf(r)}
      techs={techs}
      rules={clock.techRules}
      designatedIdleOnly={board.designatedIdleOnly}
      problem={problemOf(i)}
      canCopy={rows.length < ROOM_BATCH_MAX}
      onTag={(tag) => patch(r.id, { tag, guest: null, lookupError: null, booking: null, callType: 'designated' })}
      onLookup={() => void lookup(r)}
      onRoom={() => setPicking({ id: r.id, what: 'room', seed: Math.random() })}
      onClearRoom={() => patch(r.id, { roomKey: null, join: false, autoRoom: false, overrideRoomFit: false })}
      onItem={() => setPicking({ id: r.id, what: 'item' })}
      onClearItem={() => patch(r.id, { itemId: null, tier: null, booking: null, callType: 'designated', overrideRoomFit: false })}
      onTier={(tier) => patch(r.id, { tier })}
      onTech={(techId) => (techId === null ? setTech(r.id, null) : techHolds.choose(r, techId))}
      techHeld={techHolds.held}
      techAhead={r.techId === null ? null : techHolds.ahead(r.techId, r.guest?.visitId ?? null)}
      onTechText={(techText) => patch(r.id, { techText })}
      canManualCall={canManualCall}
      onCallType={(callType) => patch(r.id, { callType })}
      onApplyBooking={(bk: RoomGuestBooking) => {
        const bookedItem = bk.itemId !== null ? (items.find((x) => x.id === bk.itemId) ?? null) : null;
        const bookedTech = bk.technicianId !== null ? (techs.find((t) => t.id === bk.technicianId) ?? null) : null;
        const call = bookedTech ? bookingCallType(bk.bookingType, bk.technicianId, bookedTech.id) : 'designated';
        patch(r.id, {
          booking: bk,
          itemId: bookedItem?.id ?? r.itemId,
          tier: bookedItem && bk.itemTier && bookedItem.prices.some((x) => x.tier === bk.itemTier) ? bk.itemTier : null,
          techId: bookedTech?.id ?? null,
          techText: '',
          callType: call === 'call' ? 'call' : 'designated',
        });
      }}
      onClearBooking={() => patch(r.id, { booking: null, callType: canManualCall ? r.callType : 'designated' })}
      onSeller={(seller) => patch(r.id, { seller })}
      sellerFallback={sellerFallback}
      onNight={(overnight) => patch(r.id, { overnight })}
      vipEnabled={board.vipQueue?.enabled !== false}
      onVip={(vip) => patch(r.id, { vip })}
      canSlip={!board.statusOnly}
      onPhotos={(photos) => patch(r.id, { photos })}
      onSlipBusy={(busy) =>
        setSlipBusy((cur) => {
          if (busy === cur.has(r.id)) return cur;
          const next = new Set(cur);
          if (busy) next.add(r.id);
          else next.delete(r.id);
          return next;
        })
      }
      onCopy={() =>
        setRows((list) =>
          list.length >= ROOM_BATCH_MAX
            ? list
            : list.flatMap((x) =>
                x.id === r.id
                  ? [x, { ...nextRow(), itemId: x.itemId, tier: x.tier, roomKey: x.roomKey, join: x.join, overrideRoomFit: x.overrideRoomFit, overnight: x.overnight, seller: x.seller }]
                  : [x],
              ),
        )
      }
      onDelete={() => setRows((list) => (list.length > 1 ? list.filter((x) => x.id !== r.id) : [nextRow()]))}
    />
  ));
  const addButton = (
    <button
      type="button"
      onClick={() => setRows((list) => [...list, nextRow()])}
      disabled={rows.length >= ROOM_BATCH_MAX}
      className={cn(
        'tap relative flex flex-col items-center justify-center gap-1 self-stretch rounded-xl border border-dashed border-line-strong text-[13px] font-semibold text-ink-3 transition-colors hover:border-pine hover:text-ink disabled:opacity-50',
        tablet ? 'min-h-28' : 'min-h-40 w-[120px] shrink-0',
      )}
      data-testid="arrange-add"
    >
      <Plus className="size-5" aria-hidden />
      加一位
    </button>
  );
  const startPick = (
    <Segmented
      ariaLabel="开始时间"
      value={start}
      onChange={setStart}
      options={[
        { value: 'later', label: '稍后上钟' },
        { value: 'now', label: '现在开始' },
      ]}
    />
  );
  const sellerInput = (className: string, describedBy?: string) => (
    <Input
      id="arrange-seller"
      value={seller}
      onChange={(e) => setSeller(e.target.value)}
      maxLength={MAX_SELLER_NO}
      placeholder={`工号；不填记 ${session.staff.username}`}
      aria-describedby={describedBy}
      className={className}
      data-testid="arrange-seller"
    />
  );
  /** 房型（先勾房型再点自动排房，店主 2026-12-12；没动过的按还没选房间的几位的项目勾） */
  const typesPick = <AutoRoomTypes box={typesBox(rows.filter((r) => r.roomKey === null && r.itemId !== null).map((r) => itemById(r.itemId)))} testId="arrange-auto-types" />;
  const autoButton = (
    <Button size="lg" icon={<WandSparkles className="size-4" aria-hidden />} onClick={() => autoAll(rows)} disabled={op.locked} data-testid="arrange-auto">
      自动排房
    </Button>
  );
  const submitButton = (
    <Button variant="primary" size="lg" loading={op.busy} onClick={review} disabled={op.locked} kbd="Ctrl+Enter" data-testid="arrange-submit">
      一次性出单{filled > 0 ? ` · ${filled} 位` : ''}
    </Button>
  );
  /** 这一批的提示与「结果待确认」：在底栏里、出单那一行上面 */
  const notices = (
    <>
      {autoNote && (
        <Notice tone={autoNote.tone} title={autoNote.title} data-testid="arrange-auto-note">
          {autoNote.lines.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-[13px]">
              {autoNote.lines.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          )}
          {autoNote.confirm && autoNote.confirm.length > 0 && (
            <div className="mt-2 space-y-1.5" data-testid="arrange-auto-confirm">
              <ul className="space-y-0.5 text-[13px]">
                {autoNote.confirm.map((x) => (
                  <li key={x.rowId}>{x.line}</li>
                ))}
              </ul>
              <Button size="sm" onClick={confirmAuto} data-testid="arrange-auto-confirm-ok">
                确认排进去
              </Button>
              <Button size="sm" onClick={() => setAutoNote(null)} data-testid="arrange-auto-cancel">
                暂不安排
              </Button>
            </div>
          )}
        </Notice>
      )}
      {problems.length > 0 && (
        <Notice tone="error" title={`有 ${problems.length} 位要改（标红的那几${unit}），改好了再出单（一单都还没出）`} data-testid="arrange-problems">
          <ul className="mt-1 space-y-0.5 text-[13px]">
            {problems.map((p) => (
              <li key={p.row}>
                第 {p.row} 位：{p.text}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      <OpErrorNotice state={op.state} prefix="一单都没出 · " onRoom={() => navigate('/crm/room-center')} />
      <PendingPanel op={op} onResolved={() => finished(null)} />
      {done && (
        <Notice tone="success" title={done} data-testid="arrange-done">
          {doneSpaces.length > 0 && (
            <div className="mt-2">
              <PrintButton path={`/print/room-open/${doneSpaces.join(',')}`} size="sm" testId="arrange-print-open">
                {doneSpaces.length > 1 ? `打印开房单（${doneSpaces.length} 间）` : '打印开房单'}
              </PrintButton>
            </div>
          )}
        </Notice>
      )}
      {slipErr.length > 0 && (
        <Notice tone="error" title={`单已经出了，${slipErr.length} 位的${NIGHT_SLIP}没挂上：去康美养生选中那间房，在这位客人下面点「拍照补传」`} data-testid="arrange-slip-error">
          <ul className="mt-1 space-y-0.5 text-[13px]">
            {slipErr.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </Notice>
      )}
    </>
  );
  const rawGmOrderId = params.get('massageOrder');
  const autoFillOrderId = rawGmOrderId && /^\d+$/.test(rawGmOrderId) ? Number(rawGmOrderId) : null;
  const fillFromGuestMassage = (order: GuestMassageDeskOrder) => {
    setDone(null);
    const already = rows.find((r) => r.guestMassageOrderId === order.id || (r.tag.trim() === order.tagCode && r.itemId === order.itemId));
    if (already) {
      toast({ tone: 'info', title: `手牌 ${order.tagCode} 的包房按摩单已在当前安排列表中` });
      return;
    }
    const item = catalog.data?.items.find((i) => i.id === order.itemId) ?? null;
    const tech = clock?.technicians.find((t) => t.id === order.techId) ?? null;
    const matchedTier =
      item && isDual(item) && tech
        ? (gradeTier(
            tech.grade,
            item.prices.map((p) => p.tier),
          ) ?? null)
        : null;
    const empty = rows.find((r) => !r.tag.trim() && r.itemId === null && r.roomKey === null);
    if (empty) {
      patch(empty.id, {
        tag: order.tagCode,
        guest: null,
        lookupError: null,
        itemId: order.itemId,
        tier: matchedTier,
        techId: order.techId,
        techText: '',
        callType: 'designated',
        booking: null,
        guestMassageOrderId: order.id,
      });
      void lookup({ ...empty, tag: order.tagCode });
    } else if (rows.length < ROOM_BATCH_MAX) {
      const row: ArrangeRow = {
        ...nextRow(),
        tag: order.tagCode,
        itemId: order.itemId,
        tier: matchedTier,
        techId: order.techId,
        callType: 'designated',
        guestMassageOrderId: order.id,
      };
      setRows((list) => [...list, row]);
      void lookup(row);
    } else {
      toast({ tone: 'error', title: `最多同时安排 ${ROOM_BATCH_MAX} 位客人，请先出单后再填入` });
      return;
    }
    toast({ tone: 'success', title: `已带入包房按摩单：手牌 ${order.tagCode} · ${order.itemName} · ${order.techNo} 号 ${order.techName}` });
  };
  const intro = `几位客人一起来：一${unit}一位，刷手牌（填进光标所在的那一${unit}）、选房间、项目、技师，填完一次出单。技师默认轮排：没人空的先开房候排，钟房补排。`;
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="room-arrange" data-layout={tablet ? 'cards' : 'columns'}>
      {canViewGuestMassageOrders(can) && (
        <GuestMassageAlerts
          surface="arrange"
          onFillArrange={fillFromGuestMassage}
          autoFillOrderId={autoFillOrderId}
          onAutoFilled={() => {
            const next = new URLSearchParams(params);
            next.delete('massageOrder');
            setParams(next, { replace: true });
          }}
        />
      )}
      {/* 上：标题、这一批的开始时间（与标题同一行、标签在左）；电脑多一行键盘说明 */}
      <header className="shrink-0 px-4 pt-4 pb-3">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <div className="min-w-0 flex-1 basis-96">
            <h1 className="text-[18px] font-semibold text-ink">项目安排</h1>
            <p className="text-[12.5px] text-ink-3">{intro}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2" data-testid="arrange-start">
            <span className="text-[12.5px] font-semibold text-ink-3">开始时间</span>
            {tagCheck ? (
              <span className="text-[13px]">
                <span className="font-semibold text-ink-2">稍后上钟</span>
                <span className="ml-1.5 text-[12px] text-ink-3">技师到房核对手牌后开始计时</span>
              </span>
            ) : (
              startPick
            )}
          </div>
        </div>
        {!tablet && (
          <p className="mt-2 hidden flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-ink-3 sm:flex" data-testid="arrange-hints">
            <span>
              <Kbd>Enter</Kbd> 查手牌；选房、选项目的框里敲房号 / 名称回车直接选
            </span>
            <span>刷手牌：填进光标所在的那一列，光标不在哪一列时填第一位空着的</span>
            <span>
              <Kbd>Ctrl</Kbd> + <Kbd>Enter</Kbd> 一次性出单
            </span>
            <span>复制：同项目、同房间再加一位</span>
            <span>一次最多 {ROOM_BATCH_MAX} 位，没填的空列不算</span>
          </p>
        )}
      </header>

      {/* 中：iPad 一张卡一位（卡里左右两列），够宽时一行排几张、竖着滚；电脑一列一位、横着排，多了左右滑（店主 2026-12-16） */}
      {tablet ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,30rem),1fr))] items-start gap-3" data-testid="arrange-columns" {...trackCol}>
            {columns}
            {addButton}
          </div>
        </div>
      ) : (
        <div className="scroll-thin min-h-0 flex-1 overflow-auto overscroll-contain px-4 pb-4">
          <div className="flex w-max items-start gap-3" data-testid="arrange-columns" {...trackCol}>
            {columns}
            {addButton}
          </div>
        </div>
      )}

      {/* 下：常驻底栏（#601，电脑与 iPad 一样）。先是这一批的提示与「结果待确认」，再一行：左边排房（勾房型 + 自动排房），右边出单（这一批的开单员 + 一次性出单） */}
      <footer className="shrink-0 border-t border-line bg-paper-2 px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]" data-testid="arrange-bar">
        <div className="grid max-h-[40dvh] gap-2 overflow-y-auto overscroll-contain empty:hidden [&:not(:empty)]:mb-3">{notices}</div>
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <div className="flex min-w-0 flex-1 basis-[26rem] flex-wrap items-center gap-x-3 gap-y-2" data-testid="arrange-bar-auto">
            {typesPick}
            {autoButton}
          </div>
          {/* 出单：这一批的开单员与出单按钮挨着；标签在框左边，与按钮一样高 */}
          <div className="ml-auto flex shrink-0 flex-wrap items-center gap-3" data-testid="arrange-bar-submit">
            <label htmlFor="arrange-seller" className="flex items-center gap-2">
              <span className="shrink-0 text-[12.5px] font-semibold text-ink-3">本批开单员</span>
              {sellerInput('h-12 w-48', 'arrange-seller-hint')}
              <span id="arrange-seller-hint" className="sr-only">
                每一位没填自己的开单员就记这个
              </span>
            </label>
            {submitButton}
          </div>
        </div>
      </footer>

      <Dialog
        open={confirm !== null}
        onClose={() => !op.busy && setConfirm(null)}
        title={`核对 ${confirm?.length ?? 0} 单`}
        description="轮钟的技师按此刻的排位派，没人空的先开房候排、钟房补排技师；要换成点钟，返回改那一位的技师"
        width="max-w-2xl"
        footer={
          <>
            <Button onClick={() => setConfirm(null)} disabled={op.busy}>
              返回修改
            </Button>
            <Button variant="primary" loading={op.busy} onClick={() => confirm && void submit(confirm)} data-testid="arrange-confirm">
              确认出单（{confirm?.length ?? 0} 单）
            </Button>
          </>
        }
      >
        {confirm && (
          <ul className="divide-y divide-line text-[13px]" data-testid="arrange-review">
            {confirm.map((p) => (
              <li key={p.row} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2" data-testid={`arrange-review-${p.row}`}>
                <span className="num w-10 text-ink-3">第 {p.row} 位</span>
                <span className="font-semibold">手牌 {p.tagCode}</span>
                <span>{p.guest}</span>
                <span>{p.item.name}</span>
                {p.tech ? (
                  <span>
                    {techLabel(p.tech)}（{CALL_TYPE_LABELS[p.callType]}）
                  </span>
                ) : (
                  <Badge tone="yuzu">轮排 · 先开房候排</Badge>
                )}
                <span>{roomName(p.room)}</span>
                {p.overrideRoomFit && <Badge tone="yuzu">特殊跨房型</Badge>}
                {p.join && <Badge tone="yuzu">同房加人</Badge>}
                {p.overnight && <Badge tone="lake">过夜</Badge>}
                <span className="text-ink-3" data-testid={`arrange-review-seller-${p.row}`}>
                  开单员 {p.sellerNo || sellerFallback}
                </span>
                {p.awaitTech ? <span className="ml-auto text-[12.5px] text-ink-3">钟房补排技师时挂账</span> : <span className="num ml-auto font-semibold">{formatYuan(p.unit)}</span>}
              </li>
            ))}
            <li className="flex flex-wrap justify-between gap-x-3 pt-2 font-semibold">
              <span>
                合计 · {startNow ? '现在开始' : '稍后上钟'}
                {confirm.some((p) => p.awaitTech) && (
                  <span className="ml-2 text-[12.5px] font-normal text-ink-3">候排的 {confirm.filter((p) => p.awaitTech).length} 位不算在内，补排技师、技师到房以后开始</span>
                )}
              </span>
              <span className="num">{formatYuan(confirm.reduce((s, p) => s + (p.awaitTech ? 0 : p.unit), 0))}</span>
            </li>
          </ul>
        )}
      </Dialog>

      <RoomPickerDialog
        open={picking?.what === 'room' && !!active}
        title={`第 ${activeN} 位 · 选房间`}
        who={`第 ${activeN} 位${active?.guest ? `（手牌 ${active.guest.tagCode}）` : ''}`}
        picks={activePicks}
        overridePicks={activeOverridePicks}
        overrideMessage={(p) => {
          const it = active ? itemOf(active) : null;
          return it ? overrideRoomFitText(it, p.room, board.rooms, board.categories) : `${roomName(p.room)} 不在支持房型内，请再次确认。`;
        }}
        notes={holds.texts}
        categories={board.categories}
        value={active?.roomKey ?? null}
        auto={active && picking?.what === 'room' ? autoFor(active, activePicks) : null}
        autoTypes={active && picking?.what === 'room' ? typesBox([itemOf(active)]) : null}
        onPick={({ room, join, overrideFit }, byAuto) => {
          if (active) {
            const solo = byAuto && !oneSeat(room) && !rows.some((x) => x !== active && x.roomKey === room.key);
            patch(active.id, { ...roomPatch(room, join, byAuto && !join, !!overrideFit && !byAuto), soloConfirmed: solo ? room.capacity : undefined });
          }
          setPicking(null);
        }}
        onClose={() => setPicking(null)}
      />
      {planAsk}
      {holds.dialog}
      {techHolds.dialog}
      <ItemPickerDialog
        open={picking?.what === 'item' && !!active}
        title={`第 ${activeN} 位 · 选项目`}
        // 店主 2026-12-15 需求 4：先选了房间（手选的，不是自动排房排的）只列这间能做的项目；自动排的照旧置灰写原因
        items={itemsForRoom(roomItemsFor(items, active?.guest?.zone ?? null), activeRoom && !active?.autoRoom ? activeRoom : null)}
        rules={clock.techRules}
        value={active && itemOf(active) ? { item: itemOf(active)!, tier: active.tier } : null}
        roomWhy={(i) => (activeRoom && !fitsItem(i, activeRoom) ? `不在 ${roomName(activeRoom)} 做` : null)}
        onPick={(item, tier) => {
          if (active)
            patch(active.id, {
              itemId: item.id,
              tier,
              overrideRoomFit: false,
              ...(active.itemId !== item.id && active.techId !== null && !canDo(item, clock.techRules, null)(techs.find((t) => t.id === active.techId)!) ? { techId: null } : {}),
            });
          setPicking(null);
        }}
        onClear={() => {
          if (active) patch(active.id, { itemId: null, tier: null });
        }}
        onClose={() => setPicking(null)}
      />
    </div>
  );
}
