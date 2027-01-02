/**
 * 房态新版（RoomDeskPage）的「这一单」：刷了手牌以后一步步定项目、房间、技师，回车派钟（或先开房候排）。
 * 8.3.23 从页面里拿出来（页面文件快到 1500 行的上限）；算法照柚子的登记框（room-center/RegisterDialog.tsx），后端还会再核一遍。
 * 正在安排时的 F 键：F2 选技师、F3 开单员（选填，店主 2026-12-14）、F4 档次、F5 过夜、F6 开始时间、F7 备注、F8 自动排房（看候选）。
 * CRM 房态流程优化 P01（店主 2026-12-08，docs/CRM_ROOM_FLOW.md）：需求 5 自动排房（推荐的房号先填进输入框，回车确认）、需求 7 Esc 回到上一步（填过的都留着）。
 * 8.3.23 照旧版登记框补的（docs/FRONTLINE_ROOMS.md 第 2.10 节）：选了双价项目问专业价 / 资深价（跟技师等级走时只派这一档的技师）、
 * 选填的备注（F7）、开始时间（F6）。
 * 店主 2026-12-11：选了过夜可以拍「留夜确认单」（选填，NightSlip.tsx）：拍了先传成附件，派钟（开房候排）成功以后挂到这位客人的登记单上。
 * 店主 2026-12-12（docs/CRM_ROOM_FLOW.md 第 42 节）：「这一单」的项目、房间两行点开选项目、选房的弹窗（与「项目安排」同一套，roomArrangePickers），
 * 与敲字并存；有人在用、还没满的多人间能选（弹窗里点它、或敲它的房号），先再确认一次，按同房加人开单。
 * 店主 2026-12-12（第 45 节）：自动排房按项目排房型——选房弹窗「自动排房」前面勾房型（没动过按项目自动勾），回车、F8 推荐的也只在勾的那几类里挑。
 * 店主 2026-12-14（第 51 节）：一单就是一位——「这一单」不写人数，P01 需求 3 的 F10「一次安排几位、连着刷手牌」去掉（几位一起来的用「项目安排」）。
 * 店主 2026-12-16（第 58 节）：没有钟房派钟、有「项目安排」的账户（康美部，arrangeOnly）也在这里开这一单，步骤一样；出单照「项目安排」一位出
 * （arrange-batch 一行，soloArrangeBody），钟房才有的补记开始时间、轮钟改派、VIP 队列、排队等房不给，留夜确认单照项目安排（看板只给房态的不拍）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PriceTier } from '@shared/catalog';
import type { BoardTechnician, ClockroomBoard } from '@shared/clockroom';
import { formatYuan } from '@shared/money';
import {
  asksOvernight,
  NIGHT_SLIP,
  ROOM_START_LABELS,
  ROOM_STATUS_LABELS,
  type RoomCard as Room,
  type RoomCenterBoard,
  type RoomGuestBooking,
  type RoomGuestLookup,
  type RoomSellerLookup,
  type RoomStartMode,
} from '@shared/room-center';
import { bookingCallType, TECH_BOOKING_TYPE_LABELS } from '@shared/tech-bookings';
import { CALL_TYPE_LABELS, type CallType } from '@shared/technicians';
import type { ImageRef } from '@shared/requests';
import type { ServiceItem } from '@shared/types';
import { usagePrimary } from '@shared/usages';
import { api } from '../../lib/api';
import { keyed } from '../../lib/keysMode';
import { serverNowMs } from '../../lib/serverClock';
import { formatTime } from '../../lib/utils';
import { stayLabel } from '../../components/GuestStay';
import { useToast } from '../../components/Toast';
import { ROOM_WAIT_URL, useFrontdeskOp } from '../frontdesk/pending';
import { triggerRoomAutoPrint } from '../print/silentPrint';
import { foundPosted, roomUrl } from './roomQueries';
import {
  ARRANGE_BATCH_URL,
  autoTypePanel,
  autoTypeScope,
  isMultiRoom,
  joinText,
  overrideRoomFitText,
  overrideRoomPicks,
  roomPicks,
  shownTypes,
  soloArrangeBody,
  type AutoTypes,
  type RoomAuto,
  type RoomPick,
} from './roomArrangeModel';
import { bindNightSlips } from './NightSlip';
import { START_AGO_CHOICES, startModeOf, startProblem, startText, startedAtOf } from './roomDeskMerge';
import { askHeldBy, TURN_WORDS } from './deskHeld';
import { useGuestPlan } from './guestPlan';
import { useOrderHold, type RoomHolds } from './roomDeskHolds';
import { techAlso, useOrderTech } from './techHolds';
import { oneSeat, singleFallback } from './roomRandom';
import { bookedTyped, bookingClash, capacityText, fitsParty, nextStep, notIdleText, ORDER_STEP_LABELS, prevStep, rankReason, rankRooms, stepNow, type OrderStep } from './roomDeskCrm';
import {
  askNote,
  askTier,
  bookedTierOf,
  canDo,
  blockedText,
  canHost,
  canHostByHand,
  maintenancePending,
  HOTEL_NO_ITEMS,
  cantServe,
  dispatchable,
  dualTierOf,
  fitsItem,
  heldFor,
  isDual,
  isPartyHost,
  isServiceRoom,
  itemsForRoom,
  noHostText,
  notFitText,
  priceFor,
  roomItemsFor,
  roomName,
  rotationQueue,
  techChoices,
  techLabel,
  techNowText,
  techPick,
  tierAsked,
  tierLabel,
  waitFound,
  type RoomTalk,
} from './roomDeskModel';

/** 正在安排的这一单：手牌、项目、房间、技师。没点名时轮钟自动定；awaitTech 是没技师时先开房候排 */
export type Order = {
  guest: RoomGuestLookup;
  itemId: number | null;
  roomKey: string | null;
  techId: number | null;
  call: CallType;
  skipReason: string | null;
  awaitTech: boolean;
  join: boolean;
  seller: RoomSellerLookup | null;
  tier: PriceTier | null;
  overnight: boolean;
  /** 留夜确认单（店主 2026-12-11，选填）：过夜时拍的，已传成附件、还没挂；开单成功以后挂上 */
  photos: ImageRef[];
  /** 开始时间（8.3.23，照柚子旧版登记框；登记默认稍后上钟，照新版，店主 2026-12-03）：ago 是「已经开始了」的几分钟前 */
  start: RoomStartMode;
  ago: number;
  /** 登记的备注（选填，F7；照柚子旧版登记框，例如客人的偏好） */
  note: string;
  /** Esc 退回到的那一步（需求 7）：填过的都留着，回车往下走；null 是没退回 */
  back: OrderStep | null;
  /** 房态优化需求 6：加入 VIP 队列（F11 切换；候排时 VIP 先排，等级按会员等级，服务端定） */
  vip: boolean;
  /** 房态优化需求 10：房间是自动排房推荐、照推荐用的（记进排房记录；之后照样能换房） */
  autoRoom: boolean;
  /** 特殊情况：康美部员工手动二次确认的跨房型安排（自动排房禁用） */
  overrideRoomFit: boolean;
  /** 自动排房排进哪几类房（店主 2026-12-12，选房弹窗里勾的）：null 是没动过、按项目勾；换了项目回到按项目 */
  autoTypes: AutoTypes;
  roomSeed?: number;
  /** 店主 2026-12-16：关联的技师预约（一键套用或 ?booking= 带入；派钟时透传 bookingId 核销到店并按规则记扩钟） */
  booking: RoomGuestBooking | null;
};

export const newOrder = (guest: RoomGuestLookup, roomKey: string | null = null, join = false): Order => ({
  guest,
  itemId: null,
  roomKey,
  techId: null,
  call: 'rotation',
  skipReason: null,
  awaitTech: false,
  join,
  seller: null,
  tier: null,
  overnight: false,
  photos: [],
  start: 'later',
  ago: 10,
  note: '',
  back: null,
  vip: false,
  autoRoom: false,
  overrideRoomFit: false,
  autoTypes: null,
  roomSeed: Math.random(),
  booking: null,
});

export interface ArrangeCtx extends RoomTalk {
  board: RoomCenterBoard | undefined;
  /** 没有钟房派钟、靠「项目安排」出单的账户（康美部，店主 2026-12-16）：这一单照项目安排一位出 */
  arrangeOnly?: boolean;
  /** 具备康美部「项目安排」权限：特殊情况手动跨房型需二次确认（客房除外，自动排房禁用） */
  canOverrideRoomFit?: boolean;
  rooms: Room[];
  sel: Room | null;
  techs: BoardTechnician[];
  clock: ClockroomBoard | undefined;
  catalogItems: readonly ServiceItem[];
  /** 登录账号自己的工号与名字（页面按登录名查好的）：开单员没填时记的就是它 */
  seller: { data?: RoomSellerLookup; isError: boolean; error: unknown };
  staffName: string;
  now: number;
  bad: (title: string, body?: string) => void;
  refresh: (board?: RoomCenterBoard | null) => void;
  /** 派完了：底部输入框清空 */
  cleared: () => void;
  /** 选项目、选房的弹窗关了：焦点回到底部输入框（店主 2026-12-12） */
  focusInput?: () => void;
  /** 先占住（防并发 BK19）：别处正在用哪几间 */
  holds: RoomHolds;
  /** 关联预约的这一单派钟成功以后刷新预约缓存 */
  onBookingUsed?: () => void;
}

export function useArrange(c: ArrangeCtx) {
  const { kit, rooms, sel, techs, no } = c;
  const toast = useToast();
  const solo = !!c.arrangeOnly;
  /** 留夜确认单挂在登记单上要看房间详情：看板只给房态与手牌号的账户（FT-13）不拍，与项目安排一样 */
  const canSlip = !c.board?.statusOnly;
  const [order, setOrder] = useState<Order | null>(null);
  const rules = c.clock?.techRules;
  const zone = order?.guest.zone ?? null;
  const items = useMemo(() => roomItemsFor(c.catalogItems, zone), [c.catalogItems, zone]);
  const item = order?.itemId ? (items.find((i) => i.id === order.itemId) ?? null) : null;
  const room = order?.roomKey ? (rooms.find((r) => r.key === order.roomKey) ?? null) : null;
  /**
   * 店主 2026-12-15 需求 4：先选了房间（点房间开单、同房加人、自己敲的房号）的，项目只列这间能做的；
   * 自动排房推荐的房间不算（换了项目照旧重新排房）
   */
  const roomFirst = room && order && (order.join || !order.autoRoom) ? room : null;
  const itemChoices = useMemo(() => itemsForRoom(items, roomFirst), [items, roomFirst]);
  /** 双价项目按选的那一档派技师（照柚子登记框：价格跟技师等级时只列这一档的技师） */
  const dualTier = dualTierOf(item, order?.tier ?? null);
  const queue = useMemo(() => rotationQueue(techs, item, rules, dualTier), [techs, item, rules, dualTier]);
  const named = order?.techId ? (techs.find((t) => t.id === order.techId) ?? null) : null;
  /**
   * 店主 2026-12-10：轮钟此刻没有空闲、做得了的技师不拦，这一单先开房候排（不挂账、不派钟，房间进「待排钟」），
   * 有没有技师是钟房的事，补排以后卡片上写技师。技师排位取回来以后才这样算（没取到时照旧等）
   */
  const noneFree = !!order && !named && !!item && !!rules && queue.length === 0;
  const waiting = !!order?.awaitTech || noneFree;
  const tech = waiting ? null : (named ?? queue[0] ?? null);
  const price = item ? priceFor(item, tech, rules, order?.tier ?? null) : null;
  /**
   * 开单员（原「出单员」，店主 2026-12-14 改成选填、写在这一单最下面）：F3 或点那一行填，没填的服务端记这次登录的系统账号。
   * sellerNow 照旧给休息大厅、加项那几处用（填了的是填的，没填的是自己）
   */
  const sellerNow = order?.seller ?? c.seller.data ?? null;
  /** 没填开单员时记的那个登录账号（页面按登录名查好的；还没查回来写显示名） */
  const selfText = c.seller.data ? `${c.seller.data.no} ${c.seller.data.name}` : c.staffName;
  const askNight = !!room && asksOvernight(room.kind, room.businessType);
  const op = useFrontdeskOp<RoomCenterBoard | true>({ type: 'bill_post', visitId: order?.guest.visitId ?? null, claim: 'panel', staffName: c.staffName, pick: foundPosted });
  /** 留夜确认单还在上传（店主 2026-12-11）：传完才派钟，免得照片没跟上这一单 */
  const [slipBusy, setSlipBusy] = useState(false);
  /** 这一单带着的留夜确认单（选了过夜、房间记过夜的才算） */
  const slipsOf = (o: Order, r: Room | null) => (canSlip && o.overnight && !!r && asksOvernight(r.kind, r.businessType) ? o.photos : []);
  /**
   * 开单成功以后把这一单拍的留夜确认单挂到这位客人的登记单上（选填：挂不上的不影响这一单，详情里补传）。
   * board 是开单回的看板；「结果待确认」查回生效的没有看板，挂之前取一份
   */
  const bindSlips = async (o: Order, board: RoomCenterBoard | null) => {
    const r = rooms.find((x) => x.key === o.roomKey) ?? null;
    const photos = slipsOf(o, r);
    if (!photos.length || !r || r.spaceId === null) return;
    const out = await bindNightSlips(r.spaceId, o.guest.visitId, photos, board);
    if (out.board) c.refresh(out.board);
    if (out.error) c.bad(`手牌 ${o.guest.tagCode} 的${NIGHT_SLIP}没挂上：${out.error}`, `这一单已经开好了；选中${roomName(r)}，在这位客人下面点「拍照补传」`);
  };

  /**
   * 排队等房的提交（1206-05；Codex #291 第 1 轮）：照前台写操作的「结果待确认」——提交前本机保存原编号与原请求（保存不了就不发），
   * 超时、断网、服务器出错时这位客人的下单框里查回、按原内容重新提交或确认作废；处理前这位客人不能另排、不能派钟
   */
  const waitOp = useFrontdeskOp<RoomCenterBoard | true>({ type: 'room_wait', visitId: order?.guest.visitId ?? null, staffName: c.staffName, pick: waitFound });
  // 换了一位客人（或派掉、退回了）：上一位「排队没排上」的提示不带过来
  const visitNow = order?.guest.visitId ?? null;
  const clearWaitError = waitOp.clearError;
  useEffect(() => clearWaitError(), [visitNow, clearWaitError]);
  const waitPendingHint = (tag: string) => no(`手牌 ${tag} 上一笔排队等房结果待确认`, '先在下面查回结果、按原内容重新提交或确认作废，再接着安排（原来那一笔可能已经排上了）');
  /** 没有能做这个项目的空房：问要不要排队等房（1206-05 + 迁移 1027）；排进去以后房间空出来按 VIP 2:1 与排队先后留给这位客人，页面上方提醒 */
  const offerWait = async (cur: Order, it: ServiceItem | null) => {
    if (!it) return no('现在没有空着的技师房、床位', '先等房间清出来，或先选项目再排队等房');
    if (waitOp.pending) return waitPendingHint(cur.guest.tagCode);
    const waits = c.board?.waits ?? [];
    const mine = waits.find((w) => w.visitId === cur.guest.visitId);
    if (mine) return no(`手牌 ${cur.guest.tagCode} 已经在排队等房（第 ${mine.position} 位 · ${mine.itemName}）`, '要换项目，先在页面上方「排队等房」里取消原来的');
    const v = await kit.askFor({
      title: `没有能做「${it.name}」的空房`,
      prompt: `回车排队等房（现在排第 ${waits.length + 1} 位）；Esc 不排`,
      confirmDigit: true,
      options: [{ label: '排队等房', sub: '房间空出来按优先规则自动留给这位客人，页面上方提醒你去安排；技师照旧到时候派', value: 'wait' }],
    });
    if (v !== 'wait') return;
    const board = await waitOp.submit((key) => ({
      url: ROOM_WAIT_URL,
      body: { clientKey: key, visitId: cur.guest.visitId, itemId: it.id, tier: cur.tier, ...(cur.vip ? { vip: true } : {}) },
      tagCodes: [cur.guest.tagCode],
      summary: `排队等房 · ${it.name}${cur.vip ? '（VIP）' : ''}`,
      amount: null,
    }));
    // 没排上（明确拒绝）、结果待确认的都在下单框里（waitOp 的状态与待确认面板），这里不再说
    if (!board || board === true) return;
    c.refresh(board);
    setOrder(null);
    c.cleared();
    const w = board.waits.find((x) => x.visitId === cur.guest.visitId);
    const held = w?.heldSpaceId ? rooms.find((r) => r.spaceId === w.heldSpaceId) : null;
    c.say(
      held ? `${roomName(held)} 刚好空出来，留给手牌 ${cur.guest.tagCode}` : `手牌 ${cur.guest.tagCode} 排队等房：第 ${w?.position ?? waits.length + 1} 位 · ${it.name}`,
      held ? '在页面上方「排队等房」里点「安排」' : '能做的房间空出来就留给这位客人，页面上方会提醒',
      held?.key ?? null,
    );
    if (w?.id) triggerRoomAutoPrint(`/print/room-wait/${w.id}`, held ? '排房到号领位单' : '排队等房凭条', toast);
  };

  const capacityCheck = c.board?.capacityCheck ?? true;
  /** 一单一位（店主 2026-12-14）：排房按这一位算放不放得下 */
  const party = 1;
  /**
   * 选房间 = 自动排房（需求 5）：按项目能做的房型、这几位的人数挑空房，最合适的一间先填进输入框，回车就用它；
   * 下面列候选（留给这位客人的排第一，再是选中的那间，再按核定人数够、又最接近的）。一间都没有时说「暂无符合条件的空闲房」。
   */
  /**
   * 自动排房的候选（需求 5、10）：回车、F8 与选房弹窗里的「自动排房」（店主 2026-12-12）同一个口径——
   * 项目能做、空着、这一单的时段没有预约、没留给排队的别人、不在后台「不加入自动排房」里，按人数排好先后（rankRooms）
   */
  const autoRooms = (cur: Order) => {
    const it = items.find((i) => i.id === cur.itemId) ?? null;
    const waits = c.board?.waits;
    const mine = (r: Room) => heldFor(waits, r)?.visitId === cur.guest.visitId;
    // 需求 6：这一单的时段里有预约的不推荐；需求 11：休闲娱乐的房间不在房态中心排
    const minutes = it?.durationMinutes ?? c.clock?.rules.defaultMinutes ?? 60;
    const nowMs = serverNowMs();
    // 房态优化需求 10：后台设了「不加入自动排房」的房间不推荐（手动敲房号照样能开）
    const excluded = new Set(c.board?.autoExcluded ?? []);
    const usable = (r: Room) =>
      // 别处正在用的跳过（防并发 BK21）：双人间别处占了一位也不排，免得两拨客人排到一间；手动点那一间照样能选、能接手
      !c.holds.busy(r) &&
      canHost(r) &&
      r.department !== 'leisure' &&
      !(r.spaceId !== null && excluded.has(r.spaceId)) &&
      !bookingClash(r, nowMs, minutes) &&
      fitsItem(it, r) &&
      (!heldFor(waits, r) || mine(r));
    // 店主 2026-12-12：只在勾的房型里挑（没动过勾选的按项目对得上的房型；对不上不限）；2026-12-19 按面板大类与自动排房参与范围算
    const choices = autoTypePanel(rooms, c.board?.categories ?? [], excluded).choices;
    const scope = autoTypeScope(cur.autoTypes, it, choices, rooms);
    const typed = (r: Room) => !scope || scope.keys.has(r.categoryKey);
    // 勾了几类、项目只对得上其中一部分：对得上的那几类先推荐（留给这位的照旧排第一），再是勾的别的类
    const firstly = (r: Room) => !scope?.prefer || scope.prefer.has(r.categoryKey) || mine(r);
    const how = { check: capacityCheck, held: mine, prefer: sel?.key ?? null, preferred: firstly, seed: cur.roomSeed };
    return {
      it,
      minutes,
      nowMs,
      how,
      scope,
      list: rankRooms(
        rooms.filter((r) => usable(r) && typed(r)),
        party,
        how,
      ),
      any: rooms.some((r) => usable(r) && typed(r)),
      /** 勾的房型以外、放得下的空房：勾的那几类没有时列给人选（不先填、不记自动排房） */
      others: scope
        ? rankRooms(
            rooms.filter((r) => usable(r) && !typed(r)),
            party,
            how,
          )
        : [],
      anyAll: rooms.some(usable),
    };
  };
  const pickRoom = async (cur: Order) => {
    const { it, minutes, nowMs, how, scope, list, any, others, anyAll } = autoRooms(cur);
    const waits = c.board?.waits;
    if (!list.length && !others.length) {
      if (any || anyAll) return no('暂无符合条件的空闲房', '空着的房间都已到核定人数；换一类房型，或等房里的客人退房');
      const taken = rooms.find((r) => canHost(r) && r.department !== 'leisure' && fitsItem(it, r) && c.holds.busy(r));
      if (taken) return no('空着的房间别处都正在用', `${roomName(taken)}：${c.holds.texts.get(taken.key) ?? ''}。等一下再排，或敲房号去接手`);
      return offerWait(cur, it);
    }
    // 勾的房型（没动过按项目勾的）里没有：列别的房型的空房给人选，不先填、不算自动排房（店主 2026-12-12）
    const best = list[0] ?? null;
    const shown = best ? list : others;
    const fallback = best && !oneSeat(best) ? singleFallback(best) : null;
    const v = await kit.askFor({
      title: best ? `选房间 · 自动排房${it ? ` · ${it.name}` : ''}${scope ? ` · ${scope.names}` : ''}` : `选房间 · ${scope?.names ?? ''}没有${any ? '还没满的' : ''}空房`,
      prompt:
        fallback && best
          ? `${fallback}，是否安排到 ${roomName(best)}？确认使用请选房号，返回可换房或等候`
          : best
            ? `推荐 ${roomName(best)}（${rankReason(best, party, how)}），已填好，回车确认；换一间敲序号或房号`
            : '下面是别的房型的空房：敲序号或房号选；要改自动排房的房型，点「房间」那一行的「点选」重新勾',
      confirmDigit: true,
      ...(best && !fallback ? { initial: best.code } : {}),
      options: shown.slice(0, 9).map((r, i) => ({
        label: roomName(r),
        sub: [best && i === 0 ? `推荐：${rankReason(r, party, how)}` : '', r.businessType, capacityText(r) ?? '', ROOM_STATUS_LABELS[r.status]].filter(Boolean).join(' · '),
        value: r.key,
      })),
      placeholder: '房号',
    });
    if (!v) return;
    const typed = rooms.find((r) => r.key === v) ?? rooms.find((r) => r.code.toUpperCase() === v.trim().toUpperCase());
    if (!typed) return no(`没有房间「${v}」`);
    if (typed.kind === 'hotel') return no(`${roomName(typed)}是客房，${HOTEL_NO_ITEMS}`, '换一间空着的技师房或床位');
    // 店主 2026-12-15 需求 3：虫洞位、电竞机位、娱乐室不安排技师（不是「现在是空闲、不能安排」）
    if (!isServiceRoom(typed)) return no(noHostText(typed), '换一间空着的技师房或床位');
    // 店主 2026-12-12：有人在用、还没满的多人间能接着安排，先再确认一次（同房加人）
    if (typed.status === 'in_use' && isMultiRoom(typed)) {
      const p = roomChoices(cur).find((x) => x.room.key === typed.key) ?? overrideChoices(cur).find((x) => x.room.key === typed.key);
      if (!p?.join) return no(`${roomName(typed)}：${p?.why ?? '现在不能安排'}`, '换一间，或等房里的客人退房');
      if (p.overrideFit && !(await askOverrideFit(it!, typed, cur))) return;
      if (!(await askJoin(p, cur))) return;
      return setOrder((o) => (o ? { ...o, roomKey: typed.key, join: true, back: null, autoRoom: false, overrideRoomFit: !!p.overrideFit } : o));
    }
    // 店主 2026-12-18（docs/CRM_ROOM_FLOW.md 第 70 节）：维修的房间不参与自动派房，敲房号手动派照常；占用的取消占用以后才能用
    if (!canHostByHand(typed))
      return no(
        `${roomName(typed)}现在是「${ROOM_STATUS_LABELS[typed.status]}」，不能安排`,
        typed.status === 'dirty' || maintenancePending(typed) === 'dirty'
          ? '先清洁完成再用'
          : typed.status === 'inspect' || maintenancePending(typed) === 'inspect'
            ? '查房员点「查房完成」以后再用'
            : typed.status === 'blocked'
              ? blockedText(typed)
              : '换一间空着的技师房或床位',
      );
    if (typed.booking && bookingClash(typed, nowMs, minutes)) return no(...bookedTyped(roomName(typed), typed.booking));
    const needsOverride = !!it && !fitsItem(it, typed);
    if (needsOverride && !c.canOverrideRoomFit) return no(notFitText(it!, typed), '换一间列出来的');
    const h = heldFor(waits, typed);
    if (h && h.visitId !== cur.guest.visitId) return no(`${roomName(typed)} 留给了排队等房的手牌 ${h.tagCode}`, '先给这位客人安排，或在页面上方「排队等房」里取消');
    if (!fitsParty(typed, party, capacityCheck)) return no(`已达房间人数上限：${roomName(typed)}核定 ${typed.capacity} 人`, '换一间');
    if (needsOverride && !(await askOverrideFit(it!, typed, cur))) return;
    setOrder((o) => (o ? { ...o, roomKey: typed.key, back: null, autoRoom: !needsOverride && typed.key === best?.key, overrideRoomFit: needsOverride } : o));
  };

  /** 敲了（对上了）一个项目：双价的先问专业价 / 资深价（照柚子登记框），还没定房间的接着问房间 */
  const pickItem = async (i: ServiceItem) => {
    if (!order) return no('先刷手牌，再敲项目', `「${i.name}」要先知道是哪位客人做`);
    if (roomFirst && !fitsItem(i, roomFirst)) return no(notFitText(i, roomFirst), order.join ? '同房加人不换房：选这间能做的项目' : '选这间能做的项目，或按 Esc 退回去换房间');
    let tier: PriceTier | null = null;
    if (tierAsked(i, rules)) {
      tier = await askTier(kit, i, `手牌 ${order.guest.tagCode} · ${i.name}`);
      if (tier === null) return;
    }
    await setItem(order, i, tier);
  };
  /** 定了项目与档（敲的、弹窗里点的）：技师重新按这个项目排；先选中的房间做不了的放开，还没定房间的接着自动排房 */
  const setItem = async (cur: Order, i: ServiceItem, tier: PriceTier | null) => {
    // 换了项目：自动排房的房型回到按项目勾（店主 2026-12-12）；若新项目与已关联预约不符，取消预约关联
    const keepBooking = cur.booking && (cur.booking.itemId === null || cur.booking.itemId === i.id) ? cur.booking : null;
    const next: Order = {
      ...cur,
      itemId: i.id,
      tier,
      techId: null,
      call: 'rotation',
      skipReason: null,
      awaitTech: false,
      overrideRoomFit: false,
      back: null,
      autoTypes: i.id === cur.itemId ? cur.autoTypes : null,
      booking: keepBooking,
    };
    // 先选中的房间做不了这个项目、或留给了别人（1206-05）：放开房间，接着问能做的
    const pre = next.roomKey && !next.join ? rooms.find((r) => r.key === next.roomKey) : null;
    const held = pre ? heldFor(c.board?.waits, pre) : null;
    if (pre && (!fitsItem(i, pre) || (held && held.visitId !== cur.guest.visitId))) next.roomKey = null;
    setOrder((o) => ({ ...next, photos: o?.photos ?? next.photos })); // 问档次的时候传完的留夜确认单留着
    if (!next.roomKey) await pickRoom(next);
  };

  /** 店主 2026-12-16：一键套用技师预约（自动带出项目、档次、固定技师与扩钟 / 点钟标记） */
  const applyBooking = (bk: RoomGuestBooking, base?: Order) => {
    const cur = base ?? order;
    if (!cur) return;
    const guestItems = roomItemsFor(c.catalogItems, cur.guest.zone);
    const pickedItem = bk.itemId !== null ? (guestItems.find((i) => i.id === bk.itemId) ?? null) : null;
    const bookedTech = bk.technicianId !== null ? (techs.find((t) => t.id === bk.technicianId) ?? null) : null;
    const pickedTier = bookedTierOf(pickedItem, bk.itemTier, bookedTech, rules);
    const pickedDual = dualTierOf(pickedItem, pickedTier);
    const techWhy = !bookedTech
      ? null
      : !dispatchable(bookedTech)
        ? `${bookedTech.techNo} 号不在牌上`
        : pickedItem
          ? cantServe(bookedTech, pickedItem, rules, pickedDual)
            ? `${bookedTech.techNo} 号${cantServe(bookedTech, pickedItem, rules, pickedDual)}`
            : null
          : null;
    const canUseTech = !!bookedTech && !techWhy;
    const call: CallType = canUseTech ? bookingCallType(bk.bookingType, bk.technicianId, bookedTech.id) : 'rotation';
    let roomKey = cur.roomKey;
    if (roomKey && !cur.join && pickedItem) {
      const pre = rooms.find((r) => r.key === roomKey);
      const held = pre ? heldFor(c.board?.waits, pre) : null;
      if (pre && (!fitsItem(pickedItem, pre) || (held && held.visitId !== cur.guest.visitId))) roomKey = null;
    }
    const next: Order = {
      ...cur,
      itemId: pickedItem?.id ?? cur.itemId,
      tier: pickedItem ? pickedTier : cur.tier,
      techId: canUseTech ? bookedTech.id : null,
      call,
      skipReason: null,
      awaitTech: false,
      overrideRoomFit: false,
      roomKey,
      note: cur.note || bk.note,
      back: null,
      autoTypes: null,
      booking: bk,
    };
    setOrder(next);
    if (techWhy) {
      no(`已套用预约 ${bk.bookingNo}（${techWhy}）`, '请先在钟房上牌或按 F2 换一位技师（换人后不自动记扩钟）');
    } else if (!pickedItem && bk.itemId !== null) {
      no(`已套用预约 ${bk.bookingNo}`, '预约的项目在当前价目里找不到，请手动选项目');
    } else {
      no(`已套用预约 ${bk.bookingNo}：${TECH_BOOKING_TYPE_LABELS[bk.bookingType]} · ${CALL_TYPE_LABELS[call]}`, roomKey ? '核对无误后回车派钟' : '请选房间或回车自动排房');
    }
  };

  /** 取消关联当前技师预约（康美部无钟房权限时自动退出扩钟，避免无权提交） */
  const clearBooking = () => {
    setOrder((o) => (o ? { ...o, booking: null, call: solo && o.call === 'call' ? 'designated' : o.call } : o));
    no('已取消预约关联');
  };

  /**
   * 选房弹窗里列的（店主 2026-12-12）：康美养生的技师房、床位都列，用不了的写原因；与「项目安排」同一个口径，另外按这一单还要进几位算放不放得下，
   * 留给了排队等房的别人的不能选。有人在用、还没满的多人间能选（同房加人，选了再确认一次）
   */
  const choicesOf = (pick: typeof roomPicks | typeof overrideRoomPicks, cur: Order): RoomPick[] => {
    const it = items.find((i) => i.id === cur.itemId) ?? null;
    const waits = c.board?.waits;
    return pick({ rooms, now: serverNowMs(), capacityCheck, defaultMinutes: c.clock?.rules.defaultMinutes ?? 60 }, it, [], {
      coming: party,
      held: (r) => {
        const h = heldFor(waits, r);
        return h && h.visitId !== cur.guest.visitId ? `留给了排队等房的手牌 ${h.tagCode}` : null;
      },
    });
  };
  const roomChoices = (cur: Order) => choicesOf(roomPicks, cur);
  /** 能特殊安排的另列房型做不了这个项目的（选了弹二次确认） */
  const overrideChoices = (cur: Order) => (c.canOverrideRoomFit ? choicesOf(overrideRoomPicks, cur) : []);
  /** 康美部手敲不支持的非客房房号时，弹出二次确认提醒 */
  const askOverrideFit = async (it: ServiceItem, target: Room, cur: Order) =>
    (await kit.askFor({
      title: `特殊情况跨房型安排 · ${roomName(target)}`,
      prompt: `${overrideRoomFitText(it, target, rooms, c.board?.categories)} 回车确认把手牌 ${cur.guest.tagCode} 硬性安排到 ${roomName(target)}；Esc 返回换房`,
      confirmDigit: true,
      options: [{ label: '确认硬性安排', sub: `${target.businessType} · 非支持房型（已提醒，客房除外）`, value: 'override' }],
    })) === 'override';
  /** 选房弹窗里的「自动排房」（店主 2026-12-12）：与回车、F8 推荐的是同一间；排不上的写为什么 */
  const autoChoice = (cur: Order): RoomAuto => {
    const { it, how, scope, list, any, anyAll } = autoRooms(cur);
    const picks = roomChoices(cur);
    const best = list.map((r) => picks.find((p) => p.room.key === r.key)).find((p) => p?.ok && !p.join);
    if (best) {
      const why = rankReason(best.room, party, how);
      const fallback = !oneSeat(best.room) ? singleFallback(best.room) : scope?.confirm && !how.preferred(best.room) ? '不是首选房，请确认' : null;
      return { pick: best, confirm: !!fallback, reason: fallback ? fallback + ' · ' + why : why };
    }
    if (any) return { pick: null, reason: `暂无符合条件的空闲房：${scope ? `勾的房型（${scope.names}）里` : ''}空着的都已到核定人数；换一类房型，或等房里的客人退房` };
    if (scope && anyAll) return { pick: null, reason: `勾的房型（${scope.names}）没有${it ? `能做「${it.name}」的` : ''}空房：多勾几类再自动排房，或点下面别的房间` };
    return { pick: null, reason: it ? `没有能做「${it.name}」的空房：关了这个框按回车可以排队等房` : '现在没有空着的技师房、床位' };
  };
  /** 选房弹窗「自动排房」前面的房型勾选（店主 2026-12-12）：没动过的按这一单的项目勾 */
  const autoTypesBox = (cur: Order) => {
    const it = items.find((i) => i.id === cur.itemId) ?? null;
    const panel = autoTypePanel(rooms, c.board?.categories ?? [], new Set(c.board?.autoExcluded ?? []));
    return {
      choices: panel.choices,
      groups: panel.groups,
      excludedGroups: panel.excludedGroups,
      checked: shownTypes(cur.autoTypes, [it], panel.choices, rooms),
      byItem: cur.autoTypes === null,
      onChange: (next: string[]) => setOrder((o) => (o ? { ...o, autoTypes: next } : o)),
      onReset: () => setOrder((o) => (o ? { ...o, autoTypes: null } : o)),
    };
  };
  /** 敲了有人在用的多人间的房号：再确认一次同房加人（弹窗里点的在弹窗里确认） */
  const askJoin = async (p: RoomPick, cur: Order) =>
    (await kit.askFor({
      title: `同房加人 · ${roomName(p.room)}`,
      prompt: `${joinText(p)}。回车确认把手牌 ${cur.guest.tagCode} 安排进这间、和房里的客人同房；Esc 不加`,
      confirmDigit: true,
      options: [{ label: '确认同房加人', sub: `${capacityText(p.room) ?? p.room.businessType} · 有人在用、还没满`, value: 'join' }],
    })) === 'join';

  // 选中的房间先占着（防并发 BK19）：别处先选了、被接手了、刚被用上了，房间空出来，别的都留着
  useOrderHold({
    kit,
    rooms,
    order,
    sending: !!op.pending || op.state.phase === 'busy',
    no,
    bad: c.bad,
    drop: (again) => {
      if (!order) return;
      const next: Order = { ...order, roomKey: null, join: false, autoRoom: false, overrideRoomFit: false, back: null };
      setOrder(next);
      if (again && item) void pickRoom(next);
    },
    joinIn: () => setOrder((o) => (o ? { ...o, join: true, autoRoom: false } : o)),
  });
  // 别处正在给同一位客人安排、加单、结账（防并发 BK30）：选上就问，先不安排的这一单放下
  const planAsk = useGuestPlan(order ? [order.guest] : [], () => {
    if (kit.ask) kit.done(null);
    setOrder(null);
    no('这一位先不安排', '跟那边对好了再刷一次手牌');
  });
  useOrderTech({
    kit,
    holds: c.holds.tech,
    order: order && item ? order.guest : null,
    named: waiting ? null : named,
    turn: waiting ? null : (queue[0] ?? null),
    sending: !!op.pending || op.state.phase === 'busy',
    bad: c.bad,
    drop: (again) => {
      setOrder((o) => (o ? { ...o, techId: null, call: 'rotation', skipReason: null, back: null } : o));
      if (again) void pickTech();
    },
  });

  /** 点选（店主 2026-12-12）：正在用哪个弹窗选项目、房间；null 是没开 */
  const [picking, setPicking] = useState<'item' | 'room' | null>(null);
  // 换了客人、派掉、取消了这一单：弹窗不带到下一单
  useEffect(() => setPicking(null), [visitNow]);
  const openPick = (what: 'item' | 'room') => {
    if (!order) return;
    // 右下正在问的（自动排房、选档……）先收起来：弹窗里选好的不被它回车盖掉
    if (kit.ask) kit.done(null);
    setPicking(what);
  };
  /** 弹窗关了：焦点回到底部输入框，接着敲字、回车（弹窗先把焦点还给点开它的那一行，这里等它还完再挪） */
  const endPick = () => {
    setPicking(null);
    window.setTimeout(() => c.focusInput?.(), 0);
  };
  /** 康美养生底部输入框直接敲房号回车：支持房型直接填；康美部敲了非支持非客房房号需二次确认提醒；客房与无权账号拦截 */
  const selectRoom = async (target: Room) => {
    if (!order) return;
    if (target.kind === 'hotel') return no(`${roomName(target)}是客房，${HOTEL_NO_ITEMS}`, '换一间空着的技师房或床位');
    if (!canHostByHand(target)) {
      return no(
        `${roomName(target)}现在是「${ROOM_STATUS_LABELS[target.status]}」，不能安排`,
        target.status === 'dirty' ? '先清洁完成再用' : target.status === 'inspect' ? '查房员点「查房完成」以后再用' : '换一间空着的技师房或床位',
      );
    }
    const needsOverride = !!item && !fitsItem(item, target);
    if (needsOverride && !c.canOverrideRoomFit) return no(notFitText(item!, target), '换一间支持的房型');
    if (needsOverride && !(await askOverrideFit(item!, target, order))) return;
    setOrder((o) => (o ? { ...o, roomKey: target.key, join: false, back: null, autoRoom: false, overrideRoomFit: needsOverride } : o));
  };
  /**
   * 正在安排时点了左边的房间卡片（「房间」那一行写着「或点左边的房间」）：空着能用的就是选这一间，同敲房号；正问着「选房间」的先收起来。
   * 有人在用、待清的只是看看，不拦、不改。原来只描了边，照旧派到推荐的那间（试营业前排查，2026-12-31）
   */
  const clickRoom = (target: Room | undefined) => {
    if (!order || !target || target.key === order.roomKey || target.kind === 'hotel' || !canHostByHand(target)) return;
    if (op.pending || op.state.phase === 'busy') return;
    if (kit.ask) kit.done(null);
    void selectRoom(target);
  };
  /** 弹窗里选好了房间：有人在用的（同房加人）在弹窗里已经再确认过；点「自动排房」的记自动排房（排房记录里写） */
  const chooseRoom = (p: RoomPick, byAuto: boolean) => {
    endPick();
    setOrder((o) => (o ? { ...o, roomKey: p.room.key, join: p.join, back: null, autoRoom: byAuto && !p.join, overrideRoomFit: !!p.overrideFit && !byAuto } : o));
  };
  const chooseItem = (i: ServiceItem, tier: PriceTier | null) => {
    endPick();
    if (order) void setItem(order, i, tier);
  };

  /** 技师、上钟方式写进这一单。改现在的这一份，不写回弹问句以前的：问句开着时传完的留夜确认单会被盖掉（内测复盘，2027-01-01） */
  const setTech = (x: Pick<Order, 'techId' | 'call' | 'skipReason'>) => setOrder((o) => (o ? { ...o, ...x, awaitTech: false, back: null } : o));
  /** 定了一位技师：排第一的就是轮钟；点名的就是点钟；有技师邀约预约且选原预约技师自动记扩钟；钟房派钟权限可手选扩钟 */
  const chooseTech = async (techId: number, direct: boolean) => {
    const t = techs.find((x) => x.id === techId);
    if (!order || !t) return;
    const why = cantServe(t, item, rules, dualTier);
    if (why) return no(`${t.techNo} 号${why}`);
    const bookedCall = order.booking ? bookingCallType(order.booking.bookingType, order.booking.technicianId, t.id) : null;
    // 命中「技师邀约 + 原预约固定技师」：自动记扩钟，不受点钟空闲开关拦阻
    if (bookedCall === 'call') {
      setTech({ techId: t.id, call: 'call', skipReason: null });
      return no(`${techLabel(t)} · 扩钟（按技师邀约预约 ${order.booking!.bookingNo}）`);
    }
    const switchedFromBooked = !!order.booking && order.booking.technicianId !== null && order.booking.technicianId !== t.id;
    // CRM 房态 P02 需求 9：点钟只能选当班、空闲的（后台能关）；不是的提示重新选择，再打开选技师
    const notIdle = idleOnly && (direct || queue[0]?.id !== t.id) ? notIdleText(t) : null;
    if (notIdle) {
      c.bad(`${techLabel(t)}现在${notIdle}，不是当班空闲，请重新选择`, '点钟只能选当班、空闲的技师；不指定就按轮钟排');
      return void pickTech();
    }
    // 防并发 BK25：点名的正忙，先说前面还有几位；别处点名在排他的，选上以后由 useOrderTech 问
    if (t.busy && !(await c.holds.tech.waitOk(t, order.guest.visitId))) return void pickTech();
    // 康美部（solo）照项目安排：选了谁就是点钟，轮钟改派与无预约手选扩钟是钟房的事
    if (direct || solo || !queue[0] || queue[0].id === t.id || t.busy) {
      // 敲 #工号 是点钟；在钟上的只能点钟（要等钟）
      const call: CallType = queue[0]?.id === t.id && !direct ? 'rotation' : 'designated';
      setTech({ techId: t.id, call, skipReason: null });
      if (switchedFromBooked) no(`已换为非预约技师 ${techLabel(t)}，按${CALL_TYPE_LABELS[call]}记`, '换人后不自动记扩钟');
      return;
    }
    const how = await kit.askFor({
      title: `${techLabel(t)} · 算点钟、扩钟还是轮钟`,
      prompt: `轮钟现在轮到 ${techLabel(queue[0])}。客人点名要他、记扩钟，还是轮钟改派给他？`,
      options: [
        { label: '客人点名（点钟）', sub: '记点钟', value: 'designated' },
        { label: '扩钟', sub: '记扩钟（结账后到「扩钟提成」页确认金额）', value: 'call' },
        { label: '轮钟改派', sub: c.clock?.rules.skipNeedsReason ? '记轮钟，要写改派原因；跳过的技师记进钟房日志' : '记轮钟；跳过的技师记进钟房日志', value: 'rotation' },
      ],
    });
    if (how === 'designated' || how === 'call') return setTech({ techId: t.id, call: how, skipReason: null });
    if (how !== 'rotation') return;
    const reason = await kit.askFor({ title: `轮钟改派 · ${techLabel(t)}`, prompt: `为什么不派 ${techLabel(queue[0])}？至少 2 个字`, placeholder: '改派原因', tooShort: '改派原因至少写 2 个字' });
    if (reason === null) return;
    if (c.clock?.rules.skipNeedsReason && reason.trim().length < 2) return c.bad('写一下原因，至少 2 个字');
    setTech({ techId: t.id, call: 'rotation', skipReason: reason.trim() || null });
  };
  /** F3（或点「开单员」那一行）填开单员：输工号（或系统账号的登录名），柚子核对是谁；清空了回到「没填，记登录账号」 */
  const pickSeller = async () => {
    if (!order) return;
    const now = order.seller ? `${order.seller.no} ${order.seller.name}` : `没填（记登录账号 ${selfText}）`;
    const v = await kit.askFor({ title: '开单员（选填）', prompt: `输开单员的工号（现在：${now}；不填记这次登录的系统账号）`, placeholder: '工号，空着记登录账号' });
    if (v === null) return;
    if (!v.trim()) {
      setOrder((o) => (o ? { ...o, seller: null } : o));
      return no(`开单员没填：记登录账号 ${selfText}`);
    }
    try {
      const got = await api.get<RoomSellerLookup>(`/api/room-center/seller?no=${encodeURIComponent(v.trim())}`);
      setOrder((o) => (o ? { ...o, seller: got } : o));
      no(`开单员：${got.no} ${got.name}`);
    } catch (e) {
      c.fail(`员工名单里没有「${v.trim()}」`, e);
    }
  };
  /** F4 换档次：价目表上这个项目有几档就轮着换；价格跟技师等级走的不能选（照柚子；双价的照样二选一） */
  const turnTier = () => {
    if (!order || !item) return no('先定项目，再换档次');
    if (item.prices.length < 2) return no(`${item.name}只有一档价格`);
    if (rules?.tierByGrade && !isDual(item)) return no('店里设的是价格跟技师等级走', '选了技师档次就定了，不能单独换');
    const tiers = item.prices.map((x) => x.tier);
    const cur = price?.tier ?? tiers[0]!;
    const next = tiers[(tiers.indexOf(cur) + 1) % tiers.length]!;
    setOrder({ ...order, tier: next, techId: rules?.tierByGrade ? null : order.techId });
    const unit = item.prices.find((x) => x.tier === next)?.price;
    no(`档次：${tierLabel(item, next)}${unit !== undefined ? ` · ${formatYuan(unit)}` : ''}`, '再按 F4 换下一档');
  };
  /** F5 过夜 / 不过夜：只有按摩房、足浴房、SPA 房问（照柚子；休息大厅的床位不记过夜） */
  const turnNight = () => {
    if (!order) return;
    if (!room) return no('先定房间，再定过不过夜');
    if (!askNight) return no(`${roomName(room)}不记过夜`, '过夜只记技师房（休息大厅的床位不记）');
    setOrder({ ...order, overnight: !order.overnight });
    no(order.overnight ? '改回不过夜' : '记为过夜：客人做完在房里过夜，卡片上会标「过夜」');
  };
  /** F11 加入 / 退出 VIP 队列（房态优化需求 6）：后台关了 VIP 队列的不给勾 */
  const turnVip = () => {
    if (!order) return;
    if (c.board?.vipQueue && !c.board.vipQueue.enabled) return no('店里没开 VIP 队列', '后台「房态中心规则」里开');
    setOrder({ ...order, vip: !order.vip });
    no(order.vip ? '退出 VIP 队列' : '加入 VIP 队列', order.vip ? '按普通客人排' : '进入优先服务队列：开房候排与排队等房按 2:1 规则优先安排（与优先保护客人按原登记时间排序）');
  };
  /** F6 开始时间（8.3.23，照柚子旧版登记框）：稍后上钟 / 现在开始 / 已经开始了（几分钟前）；到房核对开着、候排的一律稍后上钟 */
  const pickStart = async () => {
    if (!order) return;
    if (c.board?.tagCheck) return no('店里开了到房核对，开始时间不另选', '技师到房与客人当面核对手牌（技师自己填牌号）后开始计时');
    if (waiting) return no('开房候排的稍后开始', '补排技师、技师到房以后才开始计时');
    const v = await kit.askFor({
      title: '开始时间',
      prompt: `现在是「${ROOM_START_LABELS[order.start]}」`,
      options: [
        { label: ROOM_START_LABELS.later, sub: '先占房、挂账、派钟；技师到了选中这间按 F5 上钟', value: 'later' },
        { label: ROOM_START_LABELS.now, sub: '派钟同时开始计时（技师在钟上的等下钟以后）', value: 'now' },
        // 补记开始时间是钟房的事：康美部（solo）的这一单照项目安排，只有稍后上钟、现在开始
        ...(solo ? [] : [{ label: ROOM_START_LABELS.at, sub: '补记：选几分钟前开始的', value: 'at' }]),
      ],
    });
    if (v !== 'later' && v !== 'now' && v !== 'at') return;
    let ago = order.ago;
    if (v === 'at') {
      const m = await kit.askFor({
        title: `${ROOM_START_LABELS.at} · 几分钟前`,
        prompt: '按数字键选一档',
        options: START_AGO_CHOICES.map((n) => ({ label: `${n} 分钟前`, sub: `按 ${formatTime(new Date(c.now - n * 60_000).toISOString())} 开始计时`, value: String(n) })),
      });
      if (m === null) return;
      const got = START_AGO_CHOICES.find((n) => String(n) === m);
      if (!got) return no('按数字键选一档');
      ago = got;
    }
    setOrder((o) => (o ? { ...o, start: v, ago } : o));
    const why = startProblem(v, tech);
    no(why ?? `开始时间：${ROOM_START_LABELS[v]}`, why ? '换一位空闲的技师，或按 F6 换开始时间' : '再按 F6 能改');
  };
  /**
   * F7 备注（8.3.23，照柚子旧版登记框的选填备注）：记在这次登记上，房间详情里写「备注：……」。
   * 店主 2026-12-16：这次在店早先安排项目写过备注的，问的时候也写上最近那一条（「这一单」上面的「上次备注」列全部）
   */
  const pickNote = async () => {
    if (!order) return;
    const last = order.guest.itemNotes?.[0];
    const v = await askNote(kit, `备注 · 手牌 ${order.guest.tagCode}`, `例如客人的偏好${order.note ? `（现在：${order.note}）` : ''}${last ? `；上次备注：${last.note}（${last.room}）` : ''}`);
    if (v === null) return;
    setOrder((o) => (o ? { ...o, note: v } : o));
    no(v ? `备注：${v}` : '不写备注', '再按 F7 能改');
  };
  /** 需求 9：点钟只选当班、空闲的（看板上的开关，默认关闭支持点在钟技师） */
  const idleOnly = c.board?.designatedIdleOnly === true;
  /** F2 选技师：第一项是轮钟（默认），下面列能派的技师和此刻的状态；选了谁才算「指定技师」（点钟） */
  async function pickTech(): Promise<void> {
    if (!order) return;
    if (!item) return no('先定项目，再选技师');
    const list = techs.filter((t) => dispatchable(t) && canDo(item, rules, dualTier)(t));
    if (!list.length) return no(techs.some(dispatchable) ? `在牌上的技师没有会做「${item.name}」的` : '现在没有在牌上的技师', '上牌在钟房；能做的项目、等级在技师名册里改');
    // 上面多了「改记扩钟 / 点钟」那一行时少列一位：一次最多 9 项（数字键 1～9）
    const { shown, more } = techChoices(list, item, !solo && named ? 7 : 8);
    const v = await kit.askFor({
      title: `选技师 · ${item.name}`,
      prompt: `默认按轮钟排（回车）；指定技师按数字键选，或直接敲 #工号${more}`,
      options: [
        ...(!solo && named
          ? [
              order.call === 'call'
                ? { label: `${techLabel(named)} 改记点钟`, sub: '不按扩钟算', value: 'toggle-designated' }
                : { label: `${techLabel(named)} 改记扩钟`, sub: '结账后到「扩钟提成」页确认金额', value: 'toggle-call' },
            ]
          : []),
        { label: '轮钟（默认）', sub: queue[0] ? `轮到 ${techPick(queue[0])}` : '现在没人空：先开房候排，钟房补排技师', value: 'rotation' },
        ...shown.map((t) => ({ label: `指定 ${techPick(t)}`, sub: c.holds.tech.text(t.id) ?? techNowText(t, idleOnly ? '，不能点' : '，点钟要等钟'), value: String(t.id) })),
      ],
      placeholder: '#工号',
    });
    if (v === null) return;
    if (v === 'toggle-call' && named && !solo) {
      setOrder((o) => (o ? { ...o, call: 'call', skipReason: null, back: null } : o));
      return no(`${techLabel(named)} 已改记扩钟`, '结账后到「技师管理 → 扩钟提成」确认金额');
    }
    if (v === 'toggle-designated' && named && !solo) {
      setOrder((o) => (o ? { ...o, call: 'designated', skipReason: null, back: null } : o));
      return no(`${techLabel(named)} 已改记点钟`);
    }
    if (v === 'rotation') return setTech({ techId: null, call: 'rotation', skipReason: null });
    const t = list.find((x) => String(x.id) === v) ?? techs.find((x) => x.techNo.toUpperCase() === v.replace(/^[#＃jJ]/, '').toUpperCase());
    if (!t) return no(`没有 ${v.replace(/^[#＃jJ]/, '')} 号技师`);
    await chooseTech(t.id, /^[#＃jJ]/.test(v));
  }

  /** 派钟（或先开房候排）：项目挂到手牌、房间占住、通知技师到房；技师到房核对手牌以后才开始计时 */
  const dispatching = useRef(false);
  const dispatch = async () => {
    if (dispatching.current) return;
    dispatching.current = true;
    try {
      await dispatchNow();
    } finally {
      dispatching.current = false;
    }
  };
  const dispatchNow = async () => {
    if (!order || !item || !room || !price || price.unit === null) return;
    const where = roomName(room);
    if (!waiting && !tech) return;
    const start = startModeOf(order.start, { tagCheck: !!c.board?.tagCheck, awaitTech: waiting });
    const late = startProblem(start, waiting ? null : tech);
    if (late) return c.bad(late, '换一位空闲的技师，或按 F6 换开始时间');
    // 轮钟轮到的那位别处正点名在排：问一句再派（点名的选上时就问过了）
    const rival = !waiting && !named ? c.holds.tech.named(tech!.id)[0] : undefined;
    if (rival && !(await askHeldBy(kit, techLabel(tech!), rival, TURN_WORDS))) return;
    // 点名的、这一页看着还空着的：别处可能刚派给他（试营业前排查，2026-12-31：两台机器给同一位技师各派了一个），派之前当场再核一次
    if (!waiting && named && !named.busy && !(await c.holds.tech.recheck(named, order.guest.visitId))) return void pickTech();
    const summary = `${solo ? '康美养生开单（照项目安排出）' : '房态登记'} ${where}：${item.name}（${waiting ? '暂不指定技师 · 候排' : `${techLabel(tech!)} · ${CALL_TYPE_LABELS[order.call]}`}，开单员 ${order.seller?.no ?? '没填（记登录账号）'}）${askNight && order.overnight ? '（过夜）' : ''}${start === 'later' ? '' : `（${ROOM_START_LABELS[start]}）`}`;
    const done = await op.submit((key) =>
      solo
        ? {
            url: ARRANGE_BATCH_URL,
            body: soloArrangeBody(key, {
              tagCode: order.guest.tagCode,
              spaceId: room.spaceId!,
              itemId: item.id,
              sendTier: price.sendTier,
              technicianId: waiting ? null : tech!.id,
              callType: order.call,
              overnight: askNight && order.overnight,
              join: order.join,
              autoRoom: order.autoRoom,
              overrideRoomFit: order.overrideRoomFit && !order.autoRoom,
              ...(order.vip ? { vip: true } : {}),
              sellerNo: order.seller?.no ?? '',
              note: order.note,
              start: start === 'now' ? 'now' : 'later',
              expectedTotal: price.unit!,
              ...(!waiting && order.booking ? { bookingId: order.booking.id } : {}),
            }),
            tagCodes: [order.guest.tagCode],
            summary,
            amount: waiting ? null : price.unit,
          }
        : {
            url: roomUrl(room.spaceId!, 'register'),
            body: {
              clientKey: key,
              tagCode: order.guest.tagCode,
              itemId: item.id,
              tier: price.sendTier,
              quantity: 1,
              technicianId: waiting ? undefined : tech!.id,
              callType: waiting ? 'rotation' : order.call,
              skipReason: !waiting && order.call === 'rotation' && order.skipReason ? order.skipReason : undefined,
              awaitTech: waiting ? true : undefined,
              // 开单员选填：没填的送空，服务端记这次登录的系统账号
              sellerNo: order.seller?.no ?? '',
              overnight: askNight && order.overnight,
              note: order.note,
              start,
              startedAt: startedAtOf(start, order.ago, serverNowMs()),
              join: order.join,
              expectedTotal: Math.max(1, price.unit!),
              ...(order.vip ? { vip: true } : {}),
              ...(order.autoRoom && !order.join ? { autoRoom: true } : {}),
              ...(order.overrideRoomFit && !order.autoRoom ? { overrideRoomFit: true } : {}),
              ...(!waiting && order.booking ? { bookingId: order.booking.id } : {}),
            },
            tagCodes: [order.guest.tagCode],
            summary,
            amount: waiting ? null : price.unit,
          },
    );
    if (!done) return;
    c.refresh(done === true ? null : done);
    if (order.booking) c.onBookingUsed?.();
    const slips = slipsOf(order, room).length;
    void bindSlips(order, done === true ? null : done);
    setOrder(null);
    c.cleared();
    const slipText = slips ? `；${NIGHT_SLIP} ${slips} 张随后挂上` : '';
    if (waiting) c.say(`${where}开房候排：手牌 ${order.guest.tagCode} · ${item.name}`, `还没挂账、没派钟；钟房补排技师（选中这间回车或按 F9）以后卡片上写技师${slipText}`, room.key);
    else
      c.say(
        `已派钟：${techLabel(tech!)}请到 ${where}`,
        `手牌 ${order.guest.tagCode} · ${item.name} · ${formatYuan(price.unit)} 挂到手牌；${
          start === 'later'
            ? c.board?.tagCheck
              ? '技师到房跟客人核对手牌后开始计时（选中这间按 F5）'
              : '技师到房后选中这间按 F5 上钟'
            : tech!.busy
              ? `${tech!.techNo} 号在钟上，下钟以后接着做`
              : start === 'at'
                ? `按 ${order.ago} 分钟前开始计时`
                : '已经开始计时'
        }${slipText}`,
        room.key,
      );
    if (room.spaceId !== null) triggerRoomAutoPrint(`/print/room-open/${room.spaceId}`, '康美开房单', toast);
  };

  /** 现在还差哪一步（没退回时）：项目 → 房间 → 技师；都齐了是 null */
  const missing: OrderStep | null = !order ? null : !item ? 'item' : !room ? 'room' : !tech && !waiting ? 'tech' : null;
  const filled = (x: OrderStep) => (x === 'guest' ? true : x === 'item' ? !!item : x === 'room' ? !!room : !!tech || waiting);
  /** 回车（输入框空着）：往下走一步——退回过的先回到下一步（不派钟）；还差项目、房间、技师的先补上，都齐了派钟 */
  const step = async () => {
    if (!order) return;
    if (waitOp.pending) return waitPendingHint(order.guest.tagCode);
    if (order.back) {
      const nx = nextStep(order.back, filled);
      setOrder({ ...order, back: nx });
      if (!nx && missing) return no(`接着定${ORDER_STEP_LABELS[missing]}`, '再按回车');
      return no(nx ? `保留${ORDER_STEP_LABELS[order.back]}，到「${ORDER_STEP_LABELS[nx]}」` : `保留${ORDER_STEP_LABELS[order.back]}，都定好了`, nx ? '要换就敲新的；回车保留、往下走' : '再按回车派钟');
    }
    if (!item) return no('敲项目名或首字母，回车', `手牌 ${order.guest.tagCode} 要做什么项目？`);
    if (!room) return pickRoom(order);
    // 轮钟没人空的已经算作候排（waiting）；这里只剩技师排位还没取回来
    if (!tech && !waiting) return no('技师排位还没取到', '稍等一下再按回车');
    if (slipBusy && askNight && order.overnight) return no(`${NIGHT_SLIP}还在上传`, '传完再按回车（不拍也能开单：选填）');
    return dispatch();
  };
  /**
   * Esc：回到上一步（需求 7，确认 → 技师 → 房间 → 项目 → 手牌），填过的都留着、能换；回车保留这一步往下走。
   * 没提交之前房间不占，退回不动房态。退到手牌再按 Esc 是取消这一单（还没定项目的按一下就取消）
   */
  const back = () => {
    if (!order) return;
    const to = prevStep(stepNow(order.back, missing));
    // 还没定项目时退到「手牌」没有要留的（房间是点房默认带上的）：直接取消这一单，照原来按一下 Esc 就退掉
    if (to === 'cancel' || (to === 'guest' && !item)) {
      setOrder(null);
      return no('已取消这一单，没有安排', `手牌 ${order.guest.tagCode}`);
    }
    setOrder({ ...order, back: to });
    no(
      `回到上一步：${ORDER_STEP_LABELS[to]}`,
      to === 'guest'
        ? '刷另一张手牌换客人；回车保留；再按 Esc 取消这一单'
        : to === 'item'
          ? '敲项目名换项目；回车保留'
          : to === 'room'
            ? '敲房号或按 F8 换房间；回车保留'
            : '敲 #工号或按 F2 换技师；回车保留',
    );
  };
  /** 退到「手牌」那一步时刷了另一位客人：换人，清掉旧客人的预约关联，别的都留着（需求 7） */
  const swapGuest = (g: RoomGuestLookup) => setOrder((o) => (o ? { ...o, guest: g, booking: null, call: solo && o.call === 'call' ? 'designated' : o.call, back: nextStep('guest', filled) } : o));
  /** 正在安排时按的 F 键 */
  const fkey = (key: string) => {
    if (key === 'F2') return void pickTech();
    if (key === 'F3') return void pickSeller();
    if (key === 'F4') return turnTier();
    if (key === 'F5') return turnNight();
    if (key === 'F6') return void pickStart();
    if (key === 'F7') return void pickNote();
    if (key === 'F8') {
      if (!order) return;
      if (order.join && order.roomKey) return no('这一位进的是同一间房', '不换房；要换先按 Esc 退回到手牌取消，再选别的房间');
      if (!item) return no('先定项目，再自动排房', '按项目能做的房型、人数挑空房');
      return void pickRoom(order);
    }
    if (key === 'F11') return turnVip();
    no('正在安排项目', 'F2 选技师 / 改点钟，F3 开单员（选填），F4 档次，F5 过夜，F6 开始时间，F7 备注，F8 自动排房，F11 VIP 队列，Enter 确认，Esc 上一步');
  };

  const need = missing ? ORDER_STEP_LABELS[missing] : null;
  /** 右边「这一单」高亮的那一行：退回到的那一步，没退回的是还差的那一样 */
  const at = order ? stepNow(order.back, missing) : null;
  const mainText = !order
    ? ''
    : !item
      ? '还差项目'
      : !room
        ? '还差房间'
        : waiting
          ? `开房候排 · ${roomName(room)} · 钟房补排技师`
          : !tech
            ? '还差技师'
            : `派钟 · 通知 ${tech.techNo} 号到 ${roomName(room)} · ${price?.unit !== null && price ? formatYuan(price.unit) : ''}`;
  const startRules = { tagCheck: !!c.board?.tagCheck, awaitTech: waiting };
  /** 右边「这一单」的几行 */
  const rows = !order
    ? []
    : [
        {
          k: '手牌',
          // 第二份文档需求 7：手牌号、姓名、性别、联系方式、会员档阶只在这一行写一次（康美部隐藏手机号，保留会员档阶与备注）
          v: [
            order.guest.tagCode,
            order.guest.guest,
            order.guest.profile.gender,
            order.guest.profile.hidden || order.guest.profile.spendHidden ? null : (order.guest.profile.phone ?? '没有联系方式'),
            order.guest.memberGradeLabel,
          ]
            .filter(Boolean)
            .join(' · '),
          ok: true,
          // 店主 2026-12-10：手牌、入场与客人的消费、备注合成一块放在最上面（另一个底色），和下面的安排分开
          head: true,
        },
        // 1205-13：滴手牌看得到入场时间与在场时长
        ...(order.guest.checkedInAt ? [{ k: '入场', v: `${formatTime(order.guest.checkedInAt)} · 在场 ${stayLabel(order.guest.checkedInAt, serverNowMs())}`, ok: true, head: true }] : []),
        // 店主 2026-12-12：项目、房间两行点一下开弹窗按分类点选（与敲字并存）
        {
          k: '项目',
          v: item
            ? `${item.name} · ${item.durationMinutes ?? '—'} 分钟${price?.unit != null ? ` · ${formatYuan(price.unit)}` : ''}${price && item.prices.length > 1 ? ` · ${tierLabel(item, price.tier)}` : ''}`
            : keyed('还没定：敲项目名或首字母', '还没定：点「点选」，或敲项目名'),
          ok: !!item,
          pick: () => openPick('item'),
        },
        {
          k: '房间',
          v: room
            ? `${roomName(room)}${
                order.join
                  ? isPartyHost(room)
                    ? ` · 轰趴房${room.usage ? `（主手牌 ${usagePrimary(room.usage).tagCode}）` : ''}`
                    : ` · 同房加人${room.guests.length ? `（已有手牌 ${room.guests.map((g) => g.tagCode).join('、')}）` : ''}`
                  : ''
              }${order.overrideRoomFit ? ' · 特殊跨房型（已确认）' : ''}`
            : keyed('还没定：回车自动排房，或敲房号', '还没定：点「点选」，或点左边的房间'),
          ok: !!room,
          pick: () => openPick('room'),
        },
        // 房态优化需求 6：VIP 队列，默认不加；店主 2026-12-12 改成滑动开关（点一下或 F11 切换）
        ...(c.board?.vipQueue?.enabled !== false
          ? [
              {
                k: 'VIP',
                v: order.vip ? `加入 VIP 队列${order.guest.memberGradeLabel ? ` · ${order.guest.memberGradeLabel}` : ''}` : '不加入 VIP 队列',
                ok: true,
                toggle: { on: order.vip, set: (on: boolean) => on !== order.vip && turnVip(), label: '加入 VIP 队列', kbd: 'F11' },
              },
            ]
          : []),
        // 第二份文档需求 8：过夜单独一项，默认不过夜；点按钮或按 F5 切换，随这一单保存
        {
          k: '过夜',
          v: !room ? '不过夜（定了房间再改）' : askNight ? (order.overnight ? '过夜' : '不过夜') : '不过夜（这间不记过夜）',
          ok: true,
          // 店主 2026-12-10：房间问过夜的，「不过夜」「过夜」两个按钮点哪个选哪个（F5 照旧切换）
          night: askNight ? { on: order.overnight, set: (on: boolean) => on !== order.overnight && turnNight() } : undefined,
        },
        {
          k: '技师',
          v: waiting
            ? noneFree
              ? '轮排 · 现在没人空：先开房候排，钟房补排技师（点钟按 F2 敲工号）'
              : '先开房候排，钟房补排技师（F9）'
            : tech
              ? `${techPick(tech)} · ${CALL_TYPE_LABELS[order.call]}${order.skipReason ? `（改派：${order.skipReason}）` : ''}${tech.busy ? '（在钟上，要等钟）' : ''}${techAlso(c.holds.tech, tech.id, !named)}`
              : item
                ? '技师排位还没取到'
                : '定了项目再定',
          ok: (!!tech || waiting) && !!item,
        },
        {
          k: '开始',
          v: `${startText(order.start, order.ago, c.now, startRules)}${startProblem(startModeOf(order.start, startRules), tech) ? `（${tech?.techNo} 号在钟上，不能补记：按 F6 换）` : ''}`,
          ok: true,
        },
        { k: '备注', v: order.note || keyed('没写（选填：F7 写，例如客人的偏好）', '没写（选填：点下面「备注」写，例如客人的偏好）'), ok: true },
        // 店主 2026-12-14：开单员写在最下面，选填；没填的记这次登录的系统账号
        {
          k: '开单员',
          v: order.seller ? `${order.seller.no} ${order.seller.name}` : `没填：记登录账号 ${selfText}（选填）`,
          ok: true,
          fill: { run: () => void pickSeller(), kbd: 'F3' },
        },
      ];

  return {
    order,
    setOrder,
    planAsk,
    item,
    /** 这一单现在能选的项目（先选了房间的只列这间能做的，需求 4） */
    itemChoices,
    op,
    /**
     * 「过夜」一行下面的留夜确认单（店主 2026-12-11）：这间房记过夜、选了过夜才有；photos 改的是这一单拍的那几张，
     * busy 告诉这一单还有没有在上传的。bindSlips 给「结果待确认」查回生效以后用
     */
    slip: order && canSlip && askNight && order.overnight ? { photos: order.photos, set: (photos: ImageRef[]) => setOrder((o) => (o ? { ...o, photos } : o)), busy: setSlipBusy } : null,
    bindSlips,
    /** 选项目、选房的弹窗（店主 2026-12-12，roomArrangePickers 的 OrderPickDialogs 画） */
    pick: order
      ? {
          what: picking,
          title: `手牌 ${order.guest.tagCode}`,
          close: endPick,
          rooms: () => roomChoices(order),
          overrideRooms: () => overrideChoices(order),
          overrideMessage: (p: RoomPick) => (item ? overrideRoomFitText(item, p.room, rooms, c.board?.categories) : `${roomName(p.room)} 不在支持房型内，请再次确认。`),
          categories: c.board?.categories ?? [],
          roomKey: order.roomKey,
          notes: c.holds.texts,
          auto: () => autoChoice(order),
          types: () => autoTypesBox(order),
          chooseRoom,
          items: itemChoices,
          rules,
          value: item ? { item, tier: order.tier } : null,
          // 同房加人的房间不换（一次几位的后几位、按 F8 进的那间）：做不了的项目置灰
          roomWhy: (i: ServiceItem) => (order.join && room && !fitsItem(i, room) ? `不在 ${roomName(room)} 做（同房加人不换房）` : null),
          chooseItem,
          clearItem: () => setOrder((o) => (o ? { ...o, itemId: null, tier: null, techId: null, call: 'rotation', skipReason: null, awaitTech: false } : o)),
        }
      : null,
    waitOp,
    sellerNow,
    rows,
    need,
    at: at ? ORDER_STEP_LABELS[at] : null,
    mainText: order?.back ? `回车保留「${ORDER_STEP_LABELS[order.back]}」，往下走` : mainText,
    pickItem,
    selectRoom,
    clickRoom,
    chooseTech,
    pickTech,
    applyBooking,
    clearBooking,
    step,
    back,
    swapGuest,
    fkey,
  };
}
