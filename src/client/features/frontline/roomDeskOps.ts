/**
 * 前端线第二波：房态新版里「房里的操作」（第 2 批）——加钟、加项目、换技师、换项目、退项目、换房、退房、维修、撤房、改房态、客人的操作。
 * 每一样都用柚子现有的接口，规矩（时限、原因、权限）照柚子；操作方式照 demo：选中房间按 F 键，要问的在右下就地问一句，不弹窗。
 * 记账的动作走「结果待确认」（bill_post 按客人、房间动作 space_dispatch / space_state 按房间，frontdesk/pending.tsx）。
 * 8.3.23 补（照柚子旧版加钟框、排技师框）：加钟问过夜；候排的客人补排技师时可以选人、点钟（加钟换别的项目 2026-12-15 起取消，做别的按加项目）。
 */
import { useRef } from 'react';
import { itemDurationText, itemsByHotkey, type CategoryHotkeys, type PriceTier } from '@shared/catalog';
import { clockCategoryText, DEFAULT_SINGLE_CLOCK_MAX_MINUTES, EXTEND_MODE_LABELS, extensionOptionsFor, type BoardTechnician, type ClockroomBoard, type ExtendMode } from '@shared/clockroom';
import { formatYuan } from '@shared/money';
import { shiftDate } from '@shared/labels';
import { matchesQuery, normalizeQuery } from '@shared/pinyin-initials';
import {
  AMEND_KIND_LABELS,
  FEE_REVOKE_MINUTES,
  MAX_BLOCK_REASON,
  OTHER_CATEGORY_KEY,
  ROOM_STATUS_LABELS,
  asksOvernight,
  type AmendKind,
  type ArrangementRecord,
  type RoomCard as Room,
  type RoomCenterBoard,
  type RoomCheckoutPreview,
  type RoomGuestLookup,
  type RoomGuestView,
  type RoomSessionView,
  isFeeRegistration,
} from '@shared/room-center';
import { normalizeTagCode } from '@shared/frontdesk';
import { roomFeeText } from '@shared/room-center-1211';
import { predictPriorityOrder } from '@shared/vip-priority-queue';
import { OVERNIGHT_WAIVE_LABEL, overnightText } from '@shared/room-overnight';
import type { Permission } from '@shared/permissions';
import { CALL_TYPE_LABELS, TECH_TIER_LABELS, type CallType } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { api } from '../../lib/api';
import { useToast } from '../../components/Toast';
import { formatDateTime, formatTime } from '../../lib/utils';
import type { useFrontdeskOp } from '../frontdesk/pending';
import { triggerRoomAutoPrint } from '../print/silentPrint';
import { roomUrl, type useRoomAction } from './roomQueries';
import { stateTargets } from './roomDeskMerge';
import type { RoomHolds } from './roomDeskHolds';
import type { TechPick } from './techHolds';
import { canGoElsewhere, ELSEWHERE_SUB } from './roomDeskLeave';
import { moveTo } from './roomDeskMoveTo';
import { bookingClash, capacityText, fitsParty, leftMinutes, occupancyText } from './roomDeskCrm';
import {
  askTag,
  askTier,
  awaitingOf,
  blockedText,
  byTechNo,
  canDo,
  canHostByHand,
  canKeepRooms,
  canMoveIntoOccupiedRoom,
  cantServe,
  changeTierOf,
  dispatchable,
  dualTierOf,
  FEE_WHY,
  fitsItem,
  notFitText,
  heldFor,
  isDual,
  isLobbyBed,
  isPartyHost,
  isServiceRoom,
  KEEP_ROOMS_WHY,
  minutesSince,
  openSessionsOf,
  opensRoomOnly,
  opensUsageRoom,
  partyNotOpen,
  partyOpen,
  pickAwaiting,
  priceFor,
  askRepairUntil,
  roomName,
  rotationQueue,
  techChoices,
  techLabel,
  techNowText,
  techPick,
  tierAsked,
  tierLabel,
  type GuestSession,
  type RoomTalk,
} from './roomDeskModel';
import { askChangeItemWait, findItemForAsk, pickRoomForChangeItem } from './roomDeskChangeRoom';

/** 开始计费时说一句撤销的规矩（FJ13） */
const FEE_REVOKE_HINT = `开错了 ${FEE_REVOKE_MINUTES} 分钟内能撤销计费，超过要值班经理（或当场授权）`;

/** 安排记录里每种修改的说明 */
const AMEND_SUB: Record<AmendKind, string> = {
  technician: '提成跟着改到新技师；时间、项目、金额不变',
  item: '手牌金额按新项目算',
  clocks: '手牌金额按钟数算',
  free: '从手牌上去掉、技师不计提成',
  restore: '照退掉前的明细再挂回手牌',
};
type BillOp = ReturnType<typeof useFrontdeskOp<RoomCenterBoard | true>>;
type RoomAct = ReturnType<typeof useRoomAction>;

export interface RoomOpsCtx extends RoomTalk {
  /** 先占住（防并发 BK19）：开房、换房、停用问的这一会儿替自己占着这间 */
  holds: RoomHolds;
  board: RoomCenterBoard | undefined;
  rooms: Room[];
  techs: BoardTechnician[];
  clock: ClockroomBoard | undefined;
  /** 这位客人能做的、要技师的项目（性别不限时传 null） */
  itemsFor: (zone: 'male' | 'female' | 'child' | null) => ServiceItem[];
  /** 分类的数字快捷键（12.08 第 3 批）：敲「/1」只列那一类 */
  categoryKeys?: CategoryHotkeys;
  /** 记账的动作（按客人认「结果待确认」，提交时带 visitIds） */
  bill: BillOp;
  /** 选中这间房的调度动作（换房、退房、撤房）与房态动作（维修、标待清、清洁完成、恢复） */
  dispatchAct: RoomAct;
  stateAct: RoomAct;
  can: (p: Permission) => boolean;
  now: number;
  refresh: (b?: RoomCenterBoard | null) => void;
  refetchClock: () => void;
  loadAssignClock: () => Promise<ClockroomBoard | undefined>;
  /** 开始一单「同房加人」：手牌、项目照登记，房间就是这一间 */
  startJoin: (r: Room) => void;
  /** 同房先做完的这位去别的房接着做（roomDeskLeave.ts） */
  arrangeElsewhere: (tagCode: string) => Promise<void>;
  toggleClock: (r: Room) => Promise<void>;
  /** 客房的改房态（roomDeskHotel.ts：照柚子旧版客房的改房态框，R-19）；ft、右键、F11 维修遇到客房走它 */
  hotelState: (r: Room, to?: 'maintenance', how?: 'ask' | 'menu') => Promise<void>;
  /** 超过 15 分钟撤销计费请值班经理当场授权（roomDeskFeeGrant.tsx，3d-2）：返回授权编号，没授权为 null */
  feeGrant: (scope: { spaceId: number; runId: number; room: string; minutes: number; reason: string }) => Promise<string | null>;
}

export function useRoomOps(c: RoomOpsCtx) {
  const { kit, no, fail, say } = c;
  const toast = useToast();
  const limits = c.board?.limits;
  /** 退房、换房、撤房：钟房派钟，或「房间调度」（店主 2026-12-16 给康美部，docs/CRM_ROOM_FLOW.md 第 60、61 节） */
  const canTurnover = c.can('technician.dispatch') || c.can('room.dispatch');
  const rules = c.clock?.techRules;
  const loadingAssign = useRef(false);
  const reasonOk = (v: string | null): v is string => {
    if (v === null) return false;
    if (v.trim().length < 2) {
      no('写一下原因，至少 2 个字');
      return false;
    }
    return true;
  };
  /** 时限内可以不写的原因（店主 2026-12-04 FL6，房12）：直接回车是空（服务端记「未写原因」）；写了的至少 2 个字 */
  const optReasonOk = (v: string | null): v is string => {
    if (v === null) return false;
    if (v.trim().length === 1) {
      no('原因至少写 2 个字，或者不写直接确定');
      return false;
    }
    return true;
  };
  const sessionLabel = (x: GuestSession) => `手牌 ${x.g.tagCode} · ${x.s.itemName} · ${x.s.techNo} 号 ${x.s.techName}`;
  const sessionSub = (s: RoomSessionView) => (s.status === 'waiting' ? (s.needsTagCheck ? '已派，等到房核对' : '已派，还没上钟') : s.status === 'serving' ? '在钟上' : '已下钟');

  /** 几位客人时先问是哪一位 */
  const pickGuest = async (r: Room, list: RoomGuestView[], title: string): Promise<RoomGuestView | null> => {
    if (list.length <= 1) return list[0] ?? null;
    const v = await kit.askFor({
      title: `${title} · ${roomName(r)}`,
      prompt: `房里有 ${list.length} 位，哪一位？`,
      options: list.map((g) => ({
        label: `手牌 ${g.tagCode} · ${g.guest}`,
        sub: g.sessions.map((s) => `${s.itemName}（${sessionSub(s)}）`).join('、') || (g.pending ? `${g.pending.itemName}（候排）` : ''),
        value: String(g.visitId),
      })),
    });
    return list.find((g) => String(g.visitId) === v) ?? null;
  };
  /** 几个钟时先问是哪一个 */
  const pickSession = async (r: Room, list: GuestSession[], title: string): Promise<GuestSession | null> => {
    if (list.length <= 1) return list[0] ?? null;
    const v = await kit.askFor({
      title: `${title} · ${roomName(r)}`,
      prompt: '选一个项目（数字或 ↑↓）',
      options: list.map((x) => ({ label: sessionLabel(x), sub: sessionSub(x.s), value: String(x.s.id) })),
    });
    return list.find((x) => String(x.s.id) === v) ?? null;
  };
  /** 问一个项目：在输入框里敲名字或首字母；对上几个再选。给了房间的只列这间能做的（店主 2026-12-15 需求 4）；换项目传 allowUnsupported 时允许选中后引导换房 */
  const askItem = async (title: string, zone: 'male' | 'female' | 'child' | null, notId?: number, room?: Room, opts?: { allowUnsupported?: boolean }): Promise<ServiceItem | null> => {
    const v = await kit.askFor({ title, prompt: '敲项目名或首字母，回车', placeholder: '项目' });
    return v?.trim() ? findItem(title, v, zone, notId, room, opts) : null;
  };
  /** 敲的字对上哪个项目：对上几个再选；给了房间的这间不做的默认不列（换项目传 allowUnsupported 可选后重新安排支持的房间） */
  const findItem = (title: string, v: string, zone: 'male' | 'female' | 'child' | null, notId?: number, room?: Room, opts?: { allowUnsupported?: boolean }): Promise<ServiceItem | null> => {
    const all = c.itemsFor(zone);
    const byKey = itemsByHotkey(v, all, c.categoryKeys);
    const found = byKey ? byKey.items : all.filter((i) => matchesQuery(normalizeQuery(v), [i.name, i.catalogCode ?? '']));
    return findItemForAsk({ all, title, v, room, notId, allowUnsupported: opts?.allowUnsupported, askFor: kit.askFor, no, byKey, found, itemDurationText, formatYuan, notFitText });
  };
  /** 技师先占住（防并发 BK25） */
  const tech = c.holds.tech;
  /**
   * 选技师（换技师、加项目）：第一项轮钟（轮到谁），下面列能派的。选了排第一以外的，问是客人点名（点钟）还是轮钟改派（写原因），照柚子。
   * 返回 null 是不做了
   */
  const askTech = async (title: string, item: ServiceItem, dualTier: PriceTier | null, exclude: number | null, allowBusy: boolean, fresh?: ClockroomBoard): Promise<TechPick | null> => {
    const techs = fresh?.technicians ?? c.techs;
    const techRules = fresh?.techRules ?? rules;
    const skipNeedsReason = !!(fresh ?? c.clock)?.rules.skipNeedsReason;
    const queue = rotationQueue(techs, item, techRules, dualTier).filter((t) => t.id !== exclude);
    const list = techs.filter((t) => dispatchable(t) && t.id !== exclude && canDo(item, techRules, dualTier)(t));
    const { shown, more } = techChoices(list, item, 8);
    const v = await kit.askFor({
      title,
      prompt: `按数字键选，或敲 #工号；「轮钟」是按排位自动定${more}`,
      options: [
        { label: '轮钟', sub: queue[0] ? `轮到 ${techPick(queue[0])}` : '现在没有空闲、会做的', value: 'rotation' },
        ...shown.map((t) => ({ label: techPick(t), sub: tech.text(t.id) ?? techNowText(t), value: String(t.id) })),
      ],
      placeholder: '#工号',
    });
    if (v === null) return null;
    if (v === 'rotation') {
      if (!queue[0]) {
        no(`${item.name}现在没有空闲、会做的技师`, '可以点一位在钟上的（要等钟），或过一会再换');
        return null;
      }
      return { tech: queue[0], call: 'rotation' };
    }
    const t = list.find((x) => String(x.id) === v) ?? techs.find((x) => x.techNo.toUpperCase() === v.replace(/^[#＃jJ]/, '').toUpperCase());
    if (!t) {
      no(`没有 ${v.replace(/^[#＃jJ]/, '')} 号技师`);
      return null;
    }
    const why = cantServe(t, item, techRules, dualTier);
    if (why) {
      no(`${t.techNo} 号${why}`);
      return null;
    }
    if (t.busy && !allowBusy) {
      no(`${t.techNo} 号现在不空（${t.busy.status === 'serving' ? '在钟上' : '派了还没到房'}）`, '换个空闲的，或等一会');
      return null;
    }
    if (t.busy && !(await tech.waitOk(t))) return askTech(title, item, dualTier, exclude, allowBusy, fresh);
    if (/^[#＃jJ]/.test(v) || !queue[0] || queue[0].id === t.id || t.busy) return { tech: t, call: queue[0]?.id === t.id && !/^[#＃jJ]/.test(v) ? 'rotation' : 'designated' };
    const how = await kit.askFor({
      title: `${techLabel(t)} · 算点钟还是轮钟`,
      prompt: `轮钟现在轮到 ${techLabel(queue[0])}。客人点名要他，还是轮钟改派给他？`,
      options: [
        { label: '客人点名（点钟）', sub: '记点钟，按点钟算提成', value: 'designated' },
        { label: '轮钟改派', sub: skipNeedsReason ? '记轮钟，要写改派原因' : '记轮钟', value: 'rotation' },
      ],
    });
    if (how === 'designated') return { tech: t, call: 'designated' };
    if (how !== 'rotation') return null;
    const reason = await kit.askFor({ title: `轮钟改派 · ${techLabel(t)}`, prompt: `为什么不派 ${techLabel(queue[0])}？至少 2 个字`, placeholder: '改派原因', tooShort: '改派原因至少写 2 个字' });
    if (reason === null || (skipNeedsReason && !reasonOk(reason))) return null;
    return { tech: t, call: 'rotation', skipReason: reason.trim() || undefined };
  };
  /** 选好技师、替自己占着再做；别处点名在排他、选了「换一位」的回到选技师 */
  const withTech = async (ask: () => Promise<TechPick | null>, fn: (pick: TechPick) => Promise<unknown>) => {
    for (;;) {
      const pick = await ask();
      if (!pick || (await tech.run(pick, () => fn(pick))) !== 'swap') return;
    }
  };
  const itemOf = (id: number) => c.itemsFor(null).find((i) => i.id === id) ?? null;
  const revokeLeft = (r: Room) => {
    const regs = r.guests.filter((g) => g.registrationId !== null);
    if (r.kind !== 'service' || !regs.length || !limits || limits.revokeMinutes <= 0) return 0;
    if (regs.some((g) => g.sessions.some((s) => s.status === 'done'))) return 0;
    return Math.min(...regs.map((g) => Math.max(0, limits.revokeMinutes - minutesSince(g.since, c.now))));
  };
  /**
   * 撤房的按钮亮不亮：康美部的账户（FT-13）的卡片上没有开房时刻与钟（第 61 节），有客人的技师房就亮，
   * 过没过时限、有没有钟下过到服务端再核对（拦下的说法不带技师与钟单号）；在计费的照样灰着（第 64 节起康美部的卡片上有计费）
   */
  const canRevoke = (r: Room) => canTurnover && r.fee?.status !== 'running' && (c.board?.statusOnly ? r.kind === 'service' && r.status === 'in_use' && r.guests.length > 0 : revokeLeft(r) > 0);
  const roomActions = c.can('room.session') || (c.can('frontdesk.operate') && c.can('technician.dispatch'));
  const needRoomAction = () => {
    if (!roomActions) no('当前岗位没有房内项目操作权限，请联系管理员');
    return roomActions;
  };

  /**
   * F2 加钟：在钟上的项目再加，原技师接着做（RM-4 按 demo）；按摩房、足浴房、SPA 房问过不过夜。
   * 店主 2026-12-15 做法二：加钟只能加客人正在做的那个项目，想做别的项目按 F3「加项目」另挂一行（取代 8.3.23 起敲别的项目名换项目加钟）。
   * 标了单钟的只能整个项目加，标了双钟的可以加半个（半价、半时长）或整个；没标钟型的按时长与分界。
   * 价格跟客人原来做的档位走（专业的按专业价、资深的按资深价），不问档、不跟技师此刻的等级（服务端 extensionLine 定）
   */
  const extend = async (r: Room, only?: GuestSession) => {
    if (!needRoomAction()) return;
    const open = only ? [only] : openSessionsOf(r);
    const list = open.filter((x) => x.s.status === 'serving');
    if (!list.length) {
      const waiting = open.find(({ s }) => s.status === 'waiting');
      if (waiting) return no(`手牌 ${waiting.g.tagCode} 的「${waiting.s.itemName}」还没上钟，暂时不能加钟`, waiting.s.needsTagCheck ? '请先到房核对手牌并上钟' : '上钟开始服务后才能加钟');
      return no(`${roomName(r)}没有在钟上的项目`, '只能给正在服务的项目加钟，请先安排项目并上钟');
    }
    const x = only ?? (await pickSession(r, list, '加钟'));
    if (!x) return;
    const title = `加钟 · 手牌 ${x.g.tagCode} · ${x.s.techNo} 号接着做`;
    const sameItem = itemOf(x.s.itemId);
    const singleMax = c.clock?.rules.singleClockMaxMinutes ?? DEFAULT_SINGLE_CLOCK_MAX_MINUTES;
    const sameMins = sameItem?.durationMinutes ?? Math.max(1, Math.round(x.s.minutes / Math.max(1, x.s.clocks)));
    const sameKind = sameItem?.clockKind ?? null;
    const origTier = x.s.tier ?? null;
    if (x.s.unitPrice === null) return no('这张钟单没有有效的挂账，加不了钟', '请刷新');
    const extOpts = extensionOptionsFor(sameMins, x.s.unitPrice, singleMax, sameKind);
    const tierText = origTier ? `按客人原来做的${TECH_TIER_LABELS[origTier]}档计价` : '照原来的价';
    const kindText = extOpts.length > 1 ? '双钟项目：加单钟 = 半个项目，加双钟 = 整个项目' : '单钟项目只能整个加';
    const chosen = await kit.askFor({
      title,
      prompt: `只能加「${x.s.itemName}」（${clockCategoryText(sameMins, singleMax, sameKind)}）；${kindText}；${tierText}。要做别的项目按 F3 加项目`,
      options: extOpts.map((o) => ({
        label: `${x.s.itemName} · ${EXTEND_MODE_LABELS[o.mode]} · ${o.minutes} 分钟 · ${formatYuan(o.unitPrice)}`,
        sub: o.label,
        value: o.mode,
      })),
    });
    if (chosen === null) return;
    // 照旧版习惯敲了别的项目名：加钟不换项目，告诉店员去 F3
    if (chosen !== 'single' && chosen !== 'double') return no(`加钟只能加客人正在做的「${x.s.itemName}」`, '要做别的项目，按 F3 加项目另挂一行');
    const pickedOpt = extOpts.find((o) => o.mode === chosen) ?? extOpts[0]!;
    const extendMode: ExtendMode = pickedOpt.mode;
    const unit = pickedOpt.unitPrice;
    const extMinutes = pickedOpt.minutes;
    const night = asksOvernight(r.kind, r.businessType) && x.g.registrationId !== null;
    let overnight: boolean | undefined;
    if (night) {
      const choices = [
        { label: x.g.overnight ? '过夜' : '不过夜', sub: '照现在的', value: String(x.g.overnight) },
        { label: x.g.overnight ? '改成不过夜' : '改成过夜', sub: x.g.overnight ? undefined : '客人做完在房里过夜，卡片上标「过夜」', value: String(!x.g.overnight) },
      ];
      const nv = await kit.askFor({ title: `${title} · 过不过夜`, prompt: '客人做完在不在房里过夜？回车 = 照现在的', options: choices });
      if (nv !== 'true' && nv !== 'false') return;
      overnight = nv === 'true';
    }
    const name = x.s.itemName;
    const modeTag = EXTEND_MODE_LABELS[extendMode];
    const done = await c.bill.submit((key) => ({
      url: roomUrl(r.spaceId!, 'extend'),
      body: { clientKey: key, sessionId: x.s.id, quantity: 1, extendMode, expectedTotal: unit, ...(night ? { overnight } : {}) },
      tagCodes: [x.g.tagCode],
      summary: `加钟 ${roomName(r)}：${name}（${modeTag} · ${extMinutes} 分钟 · ${x.s.techNo} 号 ${x.s.techName}）${overnight ? '（过夜）' : ''}`,
      amount: unit,
      visitIds: [x.g.visitId],
    }));
    if (!done) return;
    c.refresh(done === true ? null : done);
    say(
      `手牌 ${x.g.tagCode} 加钟：${name}`,
      `${modeTag} · ${extMinutes} 分钟 · ${formatYuan(unit)} 挂到手牌，${x.s.techNo} 号接着做${overnight !== undefined && overnight !== x.g.overnight ? (overnight ? '；记为过夜' : '；改成不过夜') : ''}`,
      r.key,
    );
  };

  // 别台签到不会改变钟单。开始补排时查一次，筛客人、排位、按工号选人和核价共用本次结果。
  const assignClock = async () => {
    if (loadingAssign.current) return;
    loadingAssign.current = true;
    try {
      const clock = await c.loadAssignClock();
      if (!clock) no('技师名单刷新失败', '请重新排技师');
      return clock;
    } catch (e) {
      fail('技师名单刷新失败', e);
    } finally {
      loadingAssign.current = false;
    }
  };

  /**
   * 补排技师（候排的客人）：照柚子旧版排技师框——第一项轮钟（轮到谁），下面列能派的技师；选了排第一以外的问点钟还是轮钟改派，
   * 点钟能点在钟上的（要等钟）。档次照候排时定的（双价项目只列做得了这一档的技师）
   */
  const assign = async (r: Room, g: RoomGuestView, loaded?: ClockroomBoard) => {
    if (!needRoomAction()) return;
    const pend = g.pending;
    if (!pend || g.registrationId === null) return no(`手牌 ${g.tagCode} 不是候排的客人`);
    const it = itemOf(pend.itemId);
    if (!it) return no(`「${pend.itemName}」在价目表里找不到了`, '项目在后台停用了，排不了技师：退房（F6）或撤房（cf）以后换个项目重新登记');
    const clock = loaded ?? (await assignClock());
    if (!clock) return;
    const dualTier = isDual(it) ? (pend.tier ?? 'professional') : null;
    await withTech(
      () => askTech(`排技师 · ${roomName(r)} · 手牌 ${g.tagCode} · ${pend.itemName}`, it, dualTier, null, true, clock),
      async (pick) => {
        const p = priceFor(it, pick.tech, clock.techRules, pend.tier);
        if (p.unit === null) return no('这个项目没有这一档价格', '换一位别的等级的技师，或请后台在价目表里补上这一档的价格');
        const total = p.unit * pend.quantity;
        const done = await c.bill.submit((key) => ({
          url: roomUrl(r.spaceId!, 'assign'),
          body: { clientKey: key, registrationId: g.registrationId, technicianId: pick.tech.id, callType: pick.call, skipReason: pick.skipReason, tier: p.sendTier, expectedTotal: total },
          tagCodes: [g.tagCode],
          summary: `补排技师 ${roomName(r)}：${it.name}（${techLabel(pick.tech)} · ${CALL_TYPE_LABELS[pick.call]}）`,
          amount: total,
          visitIds: [g.visitId],
        }));
        if (!done) return;
        c.refresh(done === true ? null : done);
        c.refetchClock();
        say(
          `已排技师：${techLabel(pick.tech)}请到 ${roomName(r)}`,
          `手牌 ${g.tagCode} · ${it.name} · ${CALL_TYPE_LABELS[pick.call]} · ${formatYuan(total)} 挂到手牌；${
            pick.tech.busy ? `${pick.tech.techNo} 号在钟上，下钟以后接着做` : c.board?.tagCheck ? '技师到房核对手牌后开始计时' : '已经开始计时（店里没开到房核对）'
          }`,
          r.key,
        );
      },
    );
  };
  /** F9：选中的房（sel）里有候排客人先排这间；没有的按《康美养生 VIP 优先服务方案 V1.0》（2:1 实际插队 + 20 分钟手动优先保护）给排最前且有空闲技师的候排补排 */
  const assignNext = async (sel: Room | null = null) => {
    const vq = c.board?.vipQueue ?? { enabled: true, byGrade: true };
    const ordered = predictPriorityOrder(
      c.rooms.flatMap((r) =>
        awaitingOf(r).map((g) => ({
          id: g.registrationId ?? g.visitId,
          r,
          g,
          vip: !!g.vip,
          priorityProtected: !!g.priorityProtected,
          since: g.since,
        })),
      ),
      c.board?.awaitCutInCount ?? 0,
      vq.enabled,
    );
    const all = ordered.map((s) => s.entry);
    if (!all.length) return no('没有候排的客人', '没有空闲技师时，登记回车会问要不要先开房候排');
    if (!needRoomAction()) return;
    const clock = await assignClock();
    if (!clock) return;
    const ready = pickAwaiting(all, sel?.key, ({ g }) => {
      const it = itemOf(g.pending!.itemId);
      return !!it && rotationQueue(clock.technicians, it, clock.techRules, isDual(it) ? (g.pending!.tier ?? 'professional') : null).length > 0;
    });
    if (!ready)
      return no(
        `候排的 ${all.length} 位还排不上`,
        all.map(({ r, g }) => `${roomName(r)} 手牌 ${g.tagCode}${g.vip ? '（VIP）' : g.priorityProtected ? '（优先保护）' : ''} ${g.pending!.itemName}`).join('；') + '：现在没有空闲、会做的技师',
      );
    await assign(ready.r, ready.g, clock);
  };

  /**
   * 房内安排项目（mode = arrange，只开房 / 大厅只休息 / 原项目全已下钟未退房）与 F3 加项目（mode = add，须房内已有进行中项目）共用底层派钟。
   * 加项目支持「马上安排上钟」（另一位技师同时做）与「等现在的项目做完再做」（8.3.57 FL3 排队的钟）；
   * 安排项目直接给房内尚无进行中项目的已登记客人选项目、选技师派钟（店主 2026-12-19，docs/CRM_ROOM_FLOW.md 第 73 节）。
   */
  const postRoomItem = async (r: Room, mode: 'add' | 'arrange', guest?: RoomGuestView) => {
    if (!needRoomAction()) return;
    const label = mode === 'arrange' ? '安排项目' : '加项目';
    const open = openSessionsOf(r);
    if (mode === 'add' && !open.length) {
      return no(
        `${roomName(r)}还没有进行中的项目，不能加项目`,
        awaitingOf(r).length ? '房里的客人还在候排，请先排技师' : isPartyHost(r) ? '请点「安排康美项目」给客人安排项目' : '请点「安排项目」给房里的客人安排项目',
      );
    }
    const regs = r.guests.filter((g) => g.registrationId !== null && !g.pending);
    if (!regs.length) {
      return no(
        `${roomName(r)}没有可以${label}的客人`,
        awaitingOf(r).length ? '房里的客人还在候排，请先排技师' : r.status === 'in_use' ? '这间的钟不是在房态登记的：按 F8 同房加人、刷这位客人的手牌登记项目' : '空房请刷手牌开始安排',
      );
    }
    const eligible = mode === 'add' ? regs.filter((g) => open.some((x) => x.g.visitId === g.visitId)) : regs.filter((g) => !open.some((x) => x.g.visitId === g.visitId));
    if (!guest && !eligible.length) {
      return no(
        mode === 'add' ? `${roomName(r)}没有进行中项目的登记客人` : `${roomName(r)}的客人已有进行中的项目`,
        mode === 'add' ? '这间的钟不是在房态登记的：按 F8 同房加人、刷这位客人的手牌登记要加的项目' : '请按 F3「加项目」',
      );
    }
    const g = guest ?? (await pickGuest(r, eligible, label));
    if (!g) return;
    const running = open.filter((x) => x.g.visitId === g.visitId);
    if (mode === 'add' && !running.length) return no(`手牌 ${g.tagCode} 还没有进行中的项目，不能加项目`, '请点「安排项目」给这位客人安排项目');
    const it = await askItem(`${label} · 手牌 ${g.tagCode} · ${roomName(r)}`, null, undefined, r);
    if (!it) return;
    if (mode === 'add' && running.length) {
      const when = await kit.askFor({
        title: `手牌 ${g.tagCode} 还在做${running.map((x) => x.s.itemName).join('、')}`,
        prompt: `新加的${it.name}什么时候做？`,
        options: [
          { label: '马上安排上钟', sub: '另派一位技师，跟正在做的同时进行', value: 'now' },
          { label: '等现在的项目做完再做', sub: '现在就挂到手牌；前一个下钟时才派、才叫号', value: 'later' },
        ],
      });
      if (when === 'later') return queueItem(r, g, it, running);
      if (when !== 'now') return;
    }
    // 双价项目专业价 / 资深价二选一、别的多档项目价格不跟技师等级时选一档（照旧版加项目框，R-9）
    const picked = tierAsked(it, rules) ? await askTier(kit, it, `${label} · ${it.name}`) : null;
    if (tierAsked(it, rules) && !picked) return;
    const dualTier = dualTierOf(it, picked);
    const busyIds = new Set(running.map((x) => x.s.technicianId));
    await withTech(
      () => askTech(`${label} · ${it.name} · 选技师`, it, dualTier, null, false),
      async (pick) => {
        if (busyIds.has(pick.tech.id)) return no(`${pick.tech.techNo} 号正在给这位客人做，马上做要换一位技师`);
        const p = priceFor(it, pick.tech, rules, picked);
        if (p.unit === null) return no(`${it.name}没有${tierLabel(it, p.tier)}这一档价格`);
        const done = await c.bill.submit((key) => ({
          url: `/api/room-center/rooms/${r.spaceId}/add-item`,
          body: {
            clientKey: key,
            visitId: g.visitId,
            itemId: it.id,
            tier: p.sendTier,
            quantity: 1,
            technicianId: pick.tech.id,
            callType: pick.call,
            skipReason: pick.skipReason,
            start: 'later',
            expectedTotal: p.unit,
            mode,
          },
          tagCodes: [g.tagCode],
          summary: `${label} ${roomName(r)}：${it.name}（${techLabel(pick.tech)} · ${CALL_TYPE_LABELS[pick.call]}）`,
          amount: p.unit,
          visitIds: [g.visitId],
        }));
        if (!done) return;
        c.refresh(done === true ? null : done);
        c.refetchClock();
        say(
          mode === 'arrange' ? `给手牌 ${g.tagCode} 安排了${it.name}` : `给手牌 ${g.tagCode} 加了${it.name}`,
          `${formatYuan(p.unit)} 挂到手牌；已通知 ${techLabel(pick.tech)} 到房，${c.board?.tagCheck ? '到房核对手牌后开始计时' : '到房后上钟'}`,
          r.key,
        );
      },
    );
  };
  const addItem = (r: Room, guest?: RoomGuestView) => postRoomItem(r, 'add', guest);
  const arrangeRoomItem = (r: Room, guest?: RoomGuestView) => postRoomItem(r, 'arrange', guest);

  /** 排队的钟（8.3.57 FL3，房2）：同一位技师接着做（派给前一个钟最后做的那位，记点钟），或到时候交给钟房按轮钟派 */
  const queueItem = async (r: Room, g: RoomGuestView, it: ServiceItem, running: GuestSession[]) => {
    const after = await pickSession(r, running, '排在哪个钟后面');
    if (!after) return;
    const mode = await kit.askFor({
      title: `${it.name} · 做完${after.s.itemName}接着做`,
      prompt: '谁来做？',
      options: [
        { label: '同一位技师接着做', sub: `${after.s.techNo} 号 ${after.s.techName}：前一个下钟时派钟、叫号（记点钟）`, value: 'same' },
        { label: '到时候按轮钟派', sub: '前一个下钟时交给钟房，按当时的轮钟派', value: 'rotation' },
      ],
    });
    if (mode !== 'same' && mode !== 'rotation') return;
    const picked = tierAsked(it, rules) ? await askTier(kit, it, `排队 · ${it.name}`) : null;
    if (tierAsked(it, rules) && !picked) return;
    const tech = mode === 'same' ? (c.techs.find((t) => t.id === after.s.technicianId) ?? null) : null;
    const p = priceFor(it, tech, rules, picked);
    if (p.unit === null) return no(`${it.name}没有${tierLabel(it, p.tier)}这一档价格`);
    const how = mode === 'same' ? `${after.s.techNo} 号接着做` : '到时候按轮钟派';
    const done = await c.bill.submit((key) => ({
      url: `/api/room-center/rooms/${r.spaceId}/queue-item`,
      // 同一位技师接着做的按这位的档次挂（价格跟等级时也带上，派钟时核对得上）
      body: { clientKey: key, visitId: g.visitId, afterSessionId: after.s.id, itemId: it.id, tier: tech ? p.tier : p.sendTier, quantity: 1, mode, expectedTotal: p.unit },
      tagCodes: [g.tagCode],
      summary: `排队 ${roomName(r)}：做完${after.s.itemName}接着做${it.name}（${how}）`,
      amount: p.unit,
      visitIds: [g.visitId],
    }));
    if (!done) return;
    c.refresh(done === true ? null : done);
    say(`手牌 ${g.tagCode} 排了${it.name}`, `${formatYuan(p.unit)} 已挂到手牌；${after.s.techNo} 号下钟时${mode === 'same' ? '派给他并叫号' : '交给钟房按轮钟派'}`, r.key);
  };

  /** 排队的钟：现在就派（不等前一个下钟）或退掉（明细作废；还没做，不限时，原因选填）。带操作编号，超时走「结果待确认」 */
  const queuedMenu = async (r: Room, g: RoomGuestView) => {
    const id =
      g.queued.length === 1
        ? String(g.queued[0]!.id)
        : await kit.askFor({
            title: `排队的钟 · 手牌 ${g.tagCode}`,
            prompt: '选一个',
            options: g.queued.map((x) => ({ label: x.itemName, sub: x.techNo ? `${x.techNo} 号接着做` : '到时候按轮钟派', value: String(x.id) })),
          });
    const q = g.queued.find((x) => String(x.id) === id);
    if (!q) return;
    const v = await kit.askFor({
      title: `排队的钟 · 手牌 ${g.tagCode} · ${q.itemName}`,
      prompt: `${formatYuan(q.amount)} 已挂在手牌上；${q.techNo ? `${q.techNo} 号 ${q.techName}接着做` : '到时候按轮钟派'}${q.holdReason ? `。上次没派成：${q.holdReason}` : ''}`,
      options: [
        { label: '现在就派', sub: q.techNo ? '不等前一个下钟，现在派给这位、叫号' : '现在交给钟房按轮钟派', value: 'dispatch' },
        { label: '退掉', sub: '从手牌上去掉、不收费（还没做，不限时）', value: 'cancel' },
      ],
    });
    if (v !== 'dispatch' && v !== 'cancel') return;
    const reason =
      v === 'cancel' ? await kit.askFor({ title: `退掉排队的${q.itemName}`, prompt: '原因（可以不写，直接回车）', placeholder: '原因（选填）', fallback: '', tooShort: '原因至少写 2 个字' }) : '';
    if (reason === null || !optReasonOk(reason)) return;
    const done = await c.bill.submit((key) => ({
      url: `/api/room-center/queued/${q.id}/${v}`,
      body: { clientKey: key, reason: reason.trim() },
      tagCodes: [g.tagCode],
      summary: `${v === 'cancel' ? '退掉' : '现在就派'}排队的${q.itemName}（${roomName(r)}）`,
      amount: v === 'cancel' ? q.amount : 0,
      visitIds: [g.visitId],
    }));
    if (!done) return;
    c.refresh(done === true ? null : done);
    c.refetchClock();
    say(v === 'cancel' ? `退掉了手牌 ${g.tagCode} 排队的${q.itemName}` : `手牌 ${g.tagCode} 排队的${q.itemName}派出去了`, v === 'cancel' ? `${formatYuan(q.amount)} 从手牌上去掉` : '', r.key);
  };

  /**
   * jl 安排记录（8.3.57 FL4，房4 / 房5）：今天营业日的钟单、改过的记录。做完的能改技师、项目、钟数、改为不收费，
   * 退掉的（改为不收费、退钟）能恢复收费；都写原因、留修改记录。改要当班管理层（「作废他人或超时明细」或「超时退技师」）
   */
  const records = async (day?: string): Promise<void> => {
    let list: ArrangementRecord[];
    let date: string;
    try {
      ({ date, records: list } = await api.get<{ date: string; records: ArrangementRecord[] }>(`/api/room-center/records${day ? `?date=${day}` : ''}`));
    } catch (e) {
      return fail('安排记录没取到', e);
    }
    const dayText = day ? `营业日 ${date}` : '今天';
    const STATUS: Record<ArrangementRecord['status'], string> = { waiting: '已派', serving: '在钟上', done: '做完了', cancelled: '取消了', rejected: '退钟' };
    // 需求方 2026-12-01：默认看今天，能按营业日查以前的；不做导出
    const OTHER_DAY = 'other-day';
    const v = await kit.askFor({
      title: `安排记录 · ${dayText} ${list.length} 张`,
      prompt: `${list.length ? '选一张看改过的记录、改做完的安排（数字或 ↑↓）' : `${dayText}没有安排：登记、派了钟以后这里按时间倒排列出来`}；排房、下单、提醒、清扫记录按时间、房号、手牌、操作人查、导出：点页头的「记录查询」`,
      options: [
        { label: '看别的营业日', sub: `现在是${dayText}`, value: OTHER_DAY },
        ...list.map((r) => ({
          label: `${r.sessionNo} · 手牌 ${r.tagCode} · ${r.itemName}${r.clocks > 1 ? ` × ${r.clocks}` : ''}`,
          sub: [
            `${r.techNo} 号 ${r.techName}`,
            STATUS[r.status],
            formatYuan(r.amount),
            r.room ?? '',
            r.replacedBy ? `已改成 ${r.replacedBy}` : '',
            r.amendments.length ? `改过 ${r.amendments.length} 次` : '',
          ]
            .filter(Boolean)
            .join(' · '),
          value: String(r.sessionId),
        })),
      ],
    });
    if (v === OTHER_DAY) {
      const yesterday = shiftDate(date, -1);
      const d = await kit.askFor({ title: '安排记录 · 看哪一个营业日', prompt: `营业日（例如 ${yesterday}；直接回车 = 前一天）`, placeholder: 'YYYY-MM-DD', fallback: yesterday });
      if (d === null) return;
      const iso = d.trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return no('营业日照 YYYY-MM-DD 写', `例如 ${yesterday}`);
      return records(iso);
    }
    const r = list.find((x) => String(x.sessionId) === v);
    if (!r) return;
    const history = r.amendments.map((a) => `${AMEND_KIND_LABELS[a.kind]}（${a.byName}：${a.reason}）`).join('；');
    if (!r.allowed.length) return no(`${r.sessionNo} 不能改：${r.blocked ?? ''}`, history || undefined);
    if (!c.can('frontdesk.correct') && !c.can('technician.voidLate')) return no('改做完的安排要当班管理层', '「作废他人或超时明细」或「超时退技师」权限；请值班经理来改');
    const kind = (await kit.askFor({
      title: `改安排 · ${r.sessionNo} · 手牌 ${r.tagCode} · ${r.itemName}（${r.techNo} 号）`,
      prompt: history ? `改过：${history}` : '改什么？',
      options: r.allowed.map((k) => ({ label: AMEND_KIND_LABELS[k], sub: AMEND_SUB[k], value: k })),
    })) as AmendKind | null;
    if (!kind || !r.allowed.includes(kind)) return;
    const item = itemOf(r.itemId);
    const unitOf = (it: ServiceItem, tier: PriceTier | null) => it.prices.find((p) => p.tier === tier)?.price ?? it.price;
    let body: Record<string, unknown> = {};
    let total = 0;
    let what = '';
    if (kind === 'technician') {
      const v2 = await kit.askFor({
        title: `改技师 · ${r.itemName}（现在是 ${r.techNo} 号）`,
        prompt: '按数字键选，或敲 #工号',
        // 与换技师一样只列做得了这一档的（服务端 checkTechnicianForLine 同一个核对；项目停用了、页面上没有的不筛）
        options: [...c.techs]
          .filter((t) => t.id !== r.technicianId && canDo(item, rules, r.tier)(t))
          .sort(byTechNo)
          .slice(0, 9)
          .map((t) => ({ label: techPick(t), value: String(t.id) })),
        placeholder: '#工号',
      });
      if (v2 === null) return;
      const t = c.techs.find((x) => String(x.id) === v2) ?? c.techs.find((x) => x.techNo.toUpperCase() === v2.replace(/^[#＃jJ]/, '').toUpperCase());
      if (!t || t.id === r.technicianId) return no(t ? '就是现在这位技师' : `没有 ${v2.replace(/^[#＃jJ]/, '')} 号技师`);
      const why = cantServe(t, item, rules, r.tier);
      if (why) return no(`${t.techNo} 号${why}`);
      body = { technicianId: t.id };
      total = r.amount;
      what = `${r.techNo} 号 → ${techLabel(t)}`;
    } else if (kind === 'item') {
      const it = await askItem(`改项目 · ${r.sessionNo}（现在是 ${r.itemName}）`, null, r.itemId);
      if (!it) return;
      const picked = tierAsked(it, rules) ? await askTier(kit, it, `改项目 · ${it.name}`) : null;
      if (tierAsked(it, rules) && !picked) return;
      const tech = c.techs.find((t) => t.id === r.technicianId) ?? null;
      const p = priceFor(it, tech, rules, picked);
      if (p.unit === null) return no(`${it.name}没有${tierLabel(it, p.tier)}这一档价格`);
      // 现在这位技师做不了选的项目、档位：当场说，不等填完原因才被门店系统拒绝
      const cant = tech && cantServe(tech, it, rules, p.tier);
      if (cant) return no(`${tech.techNo} 号${cant}`, '先「改技师」，或者换一档、换一个项目');
      body = { itemId: it.id, tier: tech ? p.tier : p.sendTier };
      total = p.unit * r.clocks;
      what = `${r.itemName} → ${it.name}`;
    } else if (kind === 'clocks') {
      if (!item) return no(`「${r.itemName}」不在房态的项目里（停用了？），不能在这里改钟数`);
      const q = await kit.askFor({ title: `改钟数 · ${r.itemName}（现在 ${r.clocks} 钟）`, prompt: '改成几钟（1–9）', placeholder: '钟数' });
      const n = Number(q?.trim());
      if (!Number.isInteger(n) || n < 1 || n > 9) return q === null ? undefined : no('钟数要是 1–9 的整数');
      if (n === r.clocks) return no(`就是 ${n} 钟`);
      body = { quantity: n };
      total = unitOf(item, r.tier) * n;
      what = `${r.clocks} 钟 → ${n} 钟`;
    } else if (kind === 'restore') {
      total = r.restoreAmount ?? 0;
      what = `恢复收费 ${formatYuan(total)}`;
    } else {
      what = `改为不收费，${formatYuan(r.amount)} 从手牌上去掉`;
    }
    const reason = await kit.askFor({ title: `${AMEND_KIND_LABELS[kind]} · ${what}`, prompt: '原因（至少 2 个字）', placeholder: '原因', tooShort: '原因至少写 2 个字' });
    if (!reasonOk(reason)) return;
    const done = await c.bill.submit((key) => ({
      url: `/api/room-center/sessions/${r.sessionId}/amend`,
      body: { clientKey: key, kind, ...body, reason: reason.trim(), expectedTotal: total },
      tagCodes: [r.tagCode],
      summary: `改安排 ${r.sessionNo}：${what}`,
      amount: total,
      visitIds: [r.visitId],
    }));
    if (!done) return;
    c.refresh();
    c.refetchClock();
    say(`${r.sessionNo} ${AMEND_KIND_LABELS[kind]}了`, `${what}；${formatYuan(r.amount)} → ${formatYuan(total)}，修改记录在安排记录里`, null);
  };

  /** F4 换技师：时限按柚子后台「房态中心规则」（默认 15 分钟）；时限内原因选填、换完回到「已派」，新技师上钟重新计时（8.3.57 FL6，房12） */
  const swapTech = async (r: Room, only?: GuestSession) => {
    if (!needRoomAction()) return;
    const list = openSessionsOf(r);
    if (!list.length) return no(`${roomName(r)}没有可以换技师的项目`);
    const x = only ?? (await pickSession(r, list, '换技师'));
    if (!x) return;
    if (!limits) return no('换技师规则还没加载，请刷新房态后再试');
    if (limits.swapTechMinutes <= 0) return no('门店已关闭换技师', '后台换技师时限设为 0 分钟，请联系钟房处理');
    if (x.s.status === 'serving' && x.s.startedAt && c.now - Date.parse(x.s.startedAt) > limits.swapTechMinutes * 60_000) {
      return no(
        `手牌 ${x.g.tagCode} 的「${x.s.itemName}」已超过换技师时限，不能更换`,
        `${x.s.techNo} 号技师已上钟 ${minutesSince(x.s.startedAt, c.now)} 分钟，门店规定上钟后 ${limits.swapTechMinutes} 分钟内可换，请联系钟房处理`,
      );
    }
    const it = itemOf(x.s.itemId);
    if (!it) return no(`「${x.s.itemName}」不能在房态换技师（项目停用了、不在房态的项目里或不用技师）`, '如需更换技师，请先退这个项目，再重新安排');
    // 换技师不改价：只列做得了这张钟单那一档的（试营业前排查，2026-12-31：以前没带档，默认的「轮钟」轮到别的档，提交必拒 TECHNICIAN_TIER）
    await withTech(
      () => askTech(`换技师 · 手牌 ${x.g.tagCode} · ${x.s.itemName}（现在是 ${x.s.techNo} 号 ${x.s.techName}）`, it, x.s.tier ?? null, x.s.technicianId, true),
      async (pick) => {
        const reason = await kit.askFor({
          title: `换技师 · ${x.s.techNo} 号 → ${pick.tech.techNo} 号`,
          prompt: '原因（时限内可以不写，直接回车）',
          placeholder: '原因（选填）',
          fallback: '',
          tooShort: '原因至少写 2 个字',
        });
        if (!optReasonOk(reason)) return;
        const done = await c.bill.submit((key) => ({
          url: `/api/room-center/rooms/${r.spaceId}/swap-tech`,
          body: { clientKey: key, sessionId: x.s.id, technicianId: pick.tech.id, callType: pick.call, reason: reason.trim(), skipReason: pick.skipReason },
          tagCodes: [x.g.tagCode],
          summary: `换技师（${r.code}）${x.s.itemName}：${x.s.techNo} 号 ${x.s.techName} → ${techLabel(pick.tech)}（${CALL_TYPE_LABELS[pick.call]}）`,
          amount: x.s.amount,
          visitIds: [x.g.visitId],
        }));
        if (!done) return;
        c.refresh(done === true ? null : done);
        c.refetchClock();
        say(
          `手牌 ${x.g.tagCode} 的${x.s.itemName}换成 ${techLabel(pick.tech)}`,
          `金额不变；回到「已派」，已通知到房，${c.board?.tagCheck ? '新技师到房核对手牌后重新计时' : '新技师到房上钟后重新计时'}`,
          r.key,
        );
      },
    );
  };

  /** 换项目：时限、原因照柚子（钟房规则里的换项目时限）；原技师会做就他接着做，不会做按轮钟另派；原房不支持新项目时引导重选支持房间并同事务换房 */
  const changeItem = async (r: Room, only?: GuestSession) => {
    if (!needRoomAction()) return;
    const list = openSessionsOf(r);
    if (!list.length) return no(`${roomName(r)}没有可以换项目的`, '只有待上钟或上钟中的项目才能换项目，请先安排项目');
    const x = only ?? (await pickSession(r, list, '换项目'));
    if (!x) return;
    const it = await askItem(`换项目 · 手牌 ${x.g.tagCode} · ${x.s.itemName}`, null, x.s.itemId, r, { allowUnsupported: true });
    if (!it) return;
    let toRoom: Room | null = null;
    if (!fitsItem(it, r)) {
      toRoom = await pickRoomForChangeItem({
        askFor: kit.askFor,
        no,
        rooms: c.rooms,
        from: r,
        guest: x.g,
        sessionId: x.s.id,
        newItem: it,
        itemOf,
        waits: c.board?.waits,
        capacityCheck: c.board?.capacityCheck !== false,
        now: c.now,
        defaultMinutes: c.clock?.rules.defaultMinutes ?? 60,
      });
      if (!toRoom) return;
    }
    const me = c.techs.find((t) => t.id === x.s.technicianId) ?? null;
    let tech = me;
    let call: CallType | undefined;
    let awaitTech = false;
    const stays = !!me && !cantServe(me, it, rules, null);
    const tier = changeTierOf(it, stays ? me : null, x.s.tier, rules);
    if (!stays) {
      const q = rotationQueue(c.techs, it, rules, tier);
      if (q[0]) {
        tech = q[0];
        call = 'rotation';
      } else {
        const waitChoice = await askChangeItemWait({ askFor: kit.askFor, itemName: it.name, techNo: x.s.techNo, toRoom });
        if (waitChoice !== 'wait') return;
        awaitTech = true;
        tech = null;
      }
    }
    const p = priceFor(it, tech, rules, tier);
    if (p.unit === null) return no('这个项目没有这一档价格');
    const reason = await kit.askFor({
      title: `换项目 · ${x.s.itemName} → ${it.name}${toRoom ? `（并换房至 ${roomName(toRoom)}）` : ''}${awaitTech ? ' · 转候排' : ''}`,
      prompt: `原因（时限内可以不写，直接回车）；${awaitTech ? '先转候排，等钟房后续补排技师' : tech && tech.id !== x.s.technicianId ? `${x.s.techNo} 号不做${it.name}，轮钟另派 ${techLabel(tech)}` : `${x.s.techNo} 号接着做`}${isDual(it) ? `，按${tierLabel(it, p.tier)} ${formatYuan(p.unit)}` : ''}`,
      placeholder: '原因（选填）',
      fallback: '',
      tooShort: '原因至少写 2 个字',
    });
    if (!optReasonOk(reason)) return;
    const done = await c.bill.submit((key) => ({
      url: c.can('technician.dispatch') && c.can('frontdesk.operate') ? `/api/clockroom/sessions/${x.s.id}/change` : `/api/room-center/rooms/${r.spaceId}/sessions/${x.s.id}/change`,
      body: {
        clientKey: key,
        itemId: it.id,
        tier: p.sendTier,
        quantity: 1,
        ...(awaitTech ? { awaitTech: true } : tech && tech.id !== x.s.technicianId ? { technicianId: tech.id, callType: call } : {}),
        ...(toRoom ? { toSpaceId: toRoom.spaceId, moveReason: `换项目为「${it.name}」，原房 ${r.code} 不支持该房型` } : {}),
        reason: reason.trim(),
        expectedTotal: p.unit,
      },
      tagCodes: [x.g.tagCode],
      summary: `换项目（${r.code}${toRoom ? ` → ${toRoom.code}` : ''}）${x.s.itemName} → ${it.name}${awaitTech ? '（候排）' : tech && tech.id !== x.s.technicianId ? `（${techLabel(tech)}）` : ''}`,
      amount: awaitTech ? 0 : p.unit,
      visitIds: [x.g.visitId],
    }));
    if (!done) return;
    c.refresh();
    c.refetchClock();
    say(
      `手牌 ${x.g.tagCode} 换成「${it.name}」${toRoom ? `（已换至 ${roomName(toRoom)}）` : ''}${awaitTech ? '（已转候排）' : ''}`,
      awaitTech ? '暂无空闲合适技师，已进入候排队列等钟房补排' : `按新项目重算价格 ${formatYuan(p.unit)}${tech && tech.id !== x.s.technicianId ? `；另派 ${techLabel(tech)}` : ''}`,
      toRoom ? toRoom.key : r.key,
    );
  };

  /**
   * 退项目：没上钟的记取消派钟，上了钟的记退钟；挂账全部作废（不收费）。店主 2026-12-04 FL6（房12）：没上钟的不用写原因；
   * 上了钟的要写，上钟后规定分钟内（前台更正时限，默认 15 分钟）可以直接退，超过的要「超时退技师」权限。
   * 店主 2026-12-19（迁移 1033）：康美部在房态页凭 room.session 走房内作用域接口退项目，不开放通用钟房接口
   */
  const voidItem = async (r: Room, only?: GuestSession) => {
    if (!needRoomAction()) return;
    const list = openSessionsOf(r);
    if (!list.length) return no(`${roomName(r)}没有可以退的项目`, '做完的走退房；改账走收银台');
    const x = only ?? (await pickSession(r, list, '退项目'));
    if (!x) return;
    const serving = x.s.status === 'serving';
    const served = serving && x.s.startedAt ? minutesSince(x.s.startedAt, c.now) : 0;
    const reason = await kit.askFor({
      title: `退项目 · 手牌 ${x.g.tagCode} · ${x.s.itemName}`,
      prompt: `${serving ? `已经上钟 ${served} 分钟` : '还没上钟'}：${formatYuan(x.s.amount)} 从手牌上去掉、不收费。${serving ? '写原因（至少 2 个字）' : '原因可以不写，直接回车'}`,
      placeholder: serving ? '原因' : '原因（选填）',
      ...(serving ? {} : { fallback: '' }),
      tooShort: '原因至少写 2 个字',
    });
    if (reason === null || !(serving ? reasonOk(reason) : optReasonOk(reason))) return;
    const roomScoped = !(c.can('technician.dispatch') && c.can('frontdesk.operate'));
    try {
      const url = roomScoped ? `/api/room-center/rooms/${r.spaceId}/sessions/${x.s.id}/void` : `/api/clockroom/sessions/${x.s.id}/void`;
      const res = await api.post<RoomCenterBoard | unknown>(url, { reason: reason.trim() });
      c.refresh(roomScoped ? (res as RoomCenterBoard) : null);
      c.refetchClock();
      say(`退了手牌 ${x.g.tagCode} 的${x.s.itemName}`, `${formatYuan(x.s.amount)} 从手牌上去掉、不收费；${x.s.techNo} 号按店里的规则回排位`, r.key);
    } catch (e) {
      c.refresh(null);
      fail('没退成', e, '退');
    }
  };

  /**
   * F7 换房：同一房型（店主 2026-12-08 CRM 房态 P01 需求 1：房里几位的可以只换一位，去同房型的空房或还有位置的在用房间；
   * 整间换去的空房要放得下这几位——按核定人数拦开着时，服务端同样核对）。钟和计时不变；跨房型暂未开放。
   * 第二份文档需求 6（店主 2026-12-09）：详情里某一单下面点「换房」带着那位客人（who），房里几位的直接只换他；
   * 预约和这几位剩下的时段撞上的房间不列（重房检查，服务端照样拦 ROOM_BOOKED）
   */
  const move = async (r: Room, who?: Room['guests'][number]) => {
    // 店主 2026-12-16（docs/CRM_ROOM_FLOW.md 第 60 节）：没有钟房派钟的康美部靠「房间调度」换房；看板只有房态与手牌号，预约、项目合不合适由服务端照样拦
    if (!canTurnover) return no('换房要「钟房派钟」或「房间调度」权限');
    if (r.status !== 'in_use' || !isServiceRoom(r) || !r.guests.length) return no(`${roomName(r)}现在没有客人在做项目，不用换房`);
    let one: Room['guests'][number] | null = null;
    if (who && r.guests.length > 1) {
      if (r.merged.length > 1) return no(`${roomName(r)}和别的房间并着`, '先拆开并房，再单独换一位');
      one = who;
    } else if (r.guests.length > 1) {
      const all = await kit.askFor({
        title: `换房 · ${roomName(r)}`,
        prompt: `房里有 ${r.guests.length} 位`,
        options: [
          { label: '全部一起换', sub: '钟和计时不变', value: 'all' },
          { label: '只换一位', sub: '选哪一位，钟和计时不变；去同房型的空房或还有位置的房间', value: 'one' },
        ],
      });
      if (all !== 'all' && all !== 'one') return;
      if (all === 'one') {
        if (r.merged.length > 1) return no(`${roomName(r)}和别的房间并着`, '先拆开并房，再单独换一位');
        const who = await kit.askFor({
          title: `只换一位 · ${roomName(r)}`,
          prompt: '换哪一位？刷手牌或按序号',
          options: r.guests.slice(0, 9).map((g) => ({
            label: `手牌 ${g.tagCode}`,
            sub:
              openSessionsOf({ ...r, guests: [g] })
                .map((x) => `${x.s.itemName} · ${x.s.techNo} 号`)
                .join('、') || (g.pending ? `候排 · ${g.pending.itemName}` : ''),
            value: String(g.visitId),
          })),
          placeholder: '手牌',
        });
        if (!who) return;
        one = r.guests.find((g) => String(g.visitId) === who) ?? r.guests.find((g) => g.tagCode.toUpperCase() === normalizeTagCode(who)) ?? null;
        if (!one) return no(`手牌「${who}」不在${roomName(r)}`);
      }
    }
    const movers = one ? [one] : r.guests;
    // 店主 2026-12-18（docs/CRM_ROOM_FLOW.md 第 68 节）：休息大厅的床位也能换，换到同一房型的空床位（换位置）；一人一床，不换进有人的床位
    const bed = isLobbyBed(r);
    // JG50（店主 2026-12-17）：单人房（非并房）也允许换到同房型还有位置的在用房间，选了在用房后走 move-guest（含正在计费时的房费确认）
    const canJoinOccupied = !bed && canMoveIntoOccupiedRoom(r, !!one);
    const check = c.board?.capacityCheck !== false;
    const same = (x: Room) => (x.moveKey ?? x.categoryKey) === (r.moveKey ?? r.categoryKey) && (x.categoryKey !== OTHER_CATEGORY_KEY || x.businessType === r.businessType);
    // 1206-05：客人还没做完的项目（含候排的）都要能在那间做；留给了排队等房的别的客人的不列（服务端同样核对）
    const openItems = [...openSessionsOf({ ...r, guests: movers }).map((x) => x.s.itemId), ...movers.flatMap((g) => (g.pending ? [g.pending.itemId] : []))].map(itemOf);
    const ours = new Set(movers.map((g) => g.visitId));
    const fits = (x: Room) => openItems.every((i) => fitsItem(i, x)) && !(heldFor(c.board?.waits, x) && !ours.has(heldFor(c.board?.waits, x)!.visitId));
    // 店主 2026-12-18（第 70 节）：换房是手动选的，维修的房间（收拾好了的）照常能换进去；占用的不列
    const room = (x: Room) =>
      x.status === 'free' ||
      x.status === 'booked' ||
      (x.status === 'maintenance' && !x.maintenance?.pending) ||
      (canJoinOccupied && x.status === 'in_use' && !isLobbyBed(x) && x.merged.length <= 1 && !x.usage && !x.hotel);
    const seats = (x: Room) => fitsParty(x, movers.length, check);
    const left = leftMinutes(
      openSessionsOf({ ...r, guests: movers }).map((x) => x.s),
      c.now,
      c.clock?.rules.defaultMinutes ?? 60,
    );
    const free = (x: Room) => !bookingClash(x, c.now, left);
    // 技师房与休息大厅的床位（isServiceRoom，与服务端换房同一个口径）；派对房、虫洞位、客房不在这里换
    const can = c.rooms.filter((x) => isServiceRoom(x) && x.spaceId !== r.spaceId && room(x) && same(x) && fits(x) && seats(x) && free(x));
    // 别处正在用的排后面（照样能选，选了问接不接手）
    const targets = [...can.filter((x) => !c.holds.busy(x)), ...can.filter((x) => c.holds.busy(x))];
    if (!targets.length)
      return no(
        bed ? '没有同类的空床位可以换' : `没有同类的${canJoinOccupied ? '空房或有位置的房间' : '空房'}可以换`,
        bed
          ? '只能换到同一房型的空床位（一人一床）；项目做不了的、留给了排队等房的别的客人的不列'
          : `只能换到同一类的房（同一房型；新房费计价打开以后同一个房间类型）${canJoinOccupied ? '' : '的空房'}；放不下${movers.length > 1 ? `这 ${movers.length} 位` : ''}的（按核定人数）、项目做不了的、预约和剩下的时段撞上的不列`,
      );
    const v = await kit.askFor({
      title: `${bed ? '换位置' : '换房'} · ${one ? `手牌 ${one.tagCode} · ` : ''}${roomName(r)}`,
      prompt: bed ? '换去哪张床位？钟和计时不变' : '换去哪间？钟和计时不变',
      options: targets
        .slice(0, 9)
        .map((x) => ({ label: roomName(x), sub: [capacityText(x) ?? '', occupancyText(x) ?? '', c.holds.texts.get(x.key) ?? ROOM_STATUS_LABELS[x.status]].filter(Boolean).join(' · '), value: x.key })),
      placeholder: '房号',
    });
    if (!v) return;
    const to = targets.find((x) => x.key === v) ?? targets.find((x) => x.code.toUpperCase() === v.trim().toUpperCase());
    if (!to) return no(`「${v}」不能去`, bed ? '只能换到同一房型的空床位' : canJoinOccupied ? '只能换到同一房型的空房或还有位置的房间' : '只能换到同一房型的空房');
    // 去的那间先占着（防并发 BK19）：整间换过去的要整间；换进有人的只占一位
    await c.holds.run(to, 'move', () => moveTo(c, r, to, one, who, bed), to.status === 'in_use' ? 1 : null);
  };
  /**
   * F6 退房（整间）：先看预览（每张手牌账上多少、房费），再按一次确认；账没结的客人带着手牌接着在店（照柚子）。
   * 店主 2026-12-11 追加第 1–3 条：钟都做完了随时能退（F10 / ft 改房态在有客人的房间上也走这里，不用等自动转待清）；
   * 有房费的（按导入的房间价格，从开房算到现在）先把金额、用了多久、超没超规定时间给前台看，只能「记房费并退房」——房费记进先登记那位客人的消费
   */
  const checkout = async (r: Room, via?: 'state') => {
    if (!canTurnover) return no(via ? '有客人的房间转待清要先退房：要「钟房派钟」或「房间调度」权限' : '退房要「钟房派钟」或「房间调度」权限');
    if (r.status !== 'in_use' || !isServiceRoom(r)) return no(`${roomName(r)}现在没有客人，不用退房`, r.usage || r.hotel ? '包房、客房选中那间按 F6（包房结束计费、客房退房）' : undefined);
    let p: RoomCheckoutPreview;
    try {
      p = await api.get<RoomCheckoutPreview>(`/api/room-center/rooms/${r.spaceId}/checkout-preview`);
    } catch (e) {
      return fail('退房预览没取到', e);
    }
    // 康美部的账户（FT-13，p.statusOnly）：预览里没有客人的账、技师与按摩合计，只有房费与还有几个项目没做完（店主 2026-12-16，第 60 节）
    const blind = !!p.statusOnly;
    const running = p.guests.flatMap((g) => g.running);
    if (running.length) {
      const serving = running.filter((x) => x.status === 'serving').length;
      return no(
        blind
          ? `还有 ${running.length} 个项目没做完（${[serving ? `${serving} 个在钟上` : '', running.length - serving ? `${running.length - serving} 个还没上钟` : ''].filter(Boolean).join('、')}）`
          : `还有 ${running.length} 个项目没做完（${running.map((x) => `${x.techNo} 号${x.status === 'serving' ? '在钟上' : '还没上钟'}`).join('、')}）`,
        blind
          ? '请技师下钟，或请钟房取消没上的钟，下了钟再退房'
          : via
            ? '下了钟马上就能转待清（不用等自动转待清）；还没上钟的不做了：点右边那一单下面的「退项目」'
            : '在钟上的先下钟（F5）；还没上钟的不做了：点右边那一单下面的「退项目」；开错了房整间撤房输 cf',
      );
    }
    const fee = p.roomFee && p.roomFee.amount > 0 ? p.roomFee : null;
    const feeText = fee ? roomFeeText(fee) : '';
    // 店主 2026-12-15 需求 2：这间房客人的按摩到了今日过夜标准，可以选免房费（服务端退房时再按那一刻核对一遍）；没到的写差多少。
    // 免房费照旧只给有钟房派钟的（12-16：康美部与只靠「房间调度」的由前厅在收银台免）
    const night = fee?.overnight ?? null;
    const canWaive = !blind && c.can('technician.dispatch');
    const tags = p.guests.map((g) => g.tagCode).join('、');
    const v = await kit.askFor({
      title: `${via ? '转待清（先退房）' : '退房'} · ${roomName(r)}${fee?.overMinutes ? ' · 已超时' : ''}`,
      prompt: blind
        ? `手牌 ${tags}${feeText ? `；${feeText}` : ''}（账没结的客人带着手牌接着在店，离店在前厅收银台结${fee ? '；到了今日过夜标准的，前厅结账时免房费' : ''}）`
        : `${p.guests.map((g) => `手牌 ${g.tagCode} 账上 ${formatYuan(g.billAmount)}`).join('，')}${feeText ? `；${feeText}` : ''}${night ? `；${overnightText(night)}` : ''}${p.unpaidTotal + (fee?.amount ?? 0) > 0 ? '（账没结，客人带着手牌接着在店，离店在收银台结）' : ''}`,
      options: [
        fee
          ? { label: `记房费 ${formatYuan(fee.amount)} 并退房`, sub: `房费记进手牌 ${fee.tagCode} 的消费，房间转待清`, value: 'ok' }
          : { label: via ? '退房并转待清' : '确认退房', sub: '房间转待清', value: 'ok' },
        ...(fee && night?.reached && canWaive ? [{ label: `${OVERNIGHT_WAIVE_LABEL}并退房`, sub: `房费 ${formatYuan(fee.amount)} 记上再免掉（写明按摩与标准），房间转待清`, value: 'waive' }] : []),
      ],
    });
    if (v !== 'ok' && v !== 'waive') return;
    const waive = v === 'waive';
    const unpaid = p.unpaidTotal + (fee && !waive ? fee.amount : 0);
    const feeSaid = fee ? (waive ? `房费 ${formatYuan(fee.amount)} 已免（达到今日过夜标准）` : `房费 ${formatYuan(fee.amount)} 记到手牌 ${fee.tagCode}`) : '';
    // 看不到账的照服务端的口径：不核对账单合计，账没结的一律带着手牌在店
    const ok = await c.dispatchAct.run(
      'checkout',
      { expectedVersion: r.version, seenUnpaid: p.unpaidTotal, inHouse: blind || unpaid > 0, seenRoomFee: fee ? fee.amount : null, ...(waive ? { waiveRoomFee: true } : {}) },
      blind
        ? `退房 ${r.code}（手牌 ${tags}${feeSaid ? `，${feeSaid}` : ''}，账没结的客人带手牌在店）`
        : `退房 ${r.code}（手牌 ${tags}${feeSaid ? `，${feeSaid}` : ''}${unpaid > 0 ? `，账单未结 ${formatYuan(unpaid)}，客人带手牌在店` : ''}）`,
    );
    if (ok)
      say(
        `${roomName(r)}退房，转待清`,
        [feeSaid, blind ? `手牌 ${tags} 的账离店时在前厅收银台结` : unpaid > 0 ? `手牌 ${tags} 的账离店时在收银台结` : ''].filter(Boolean).join('；') || undefined,
        r.key,
      );
  };

  /** 撤房（输 cf）：开房后限时内、还没有钟下过；写原因，这次登记的都不收费，房间直接回空闲（照柚子） */
  const revoke = async (r: Room) => {
    if (!canTurnover) return no('撤房要「钟房派钟」或「房间调度」权限');
    if (r.kind !== 'service') return no(`${roomName(r)}没有撤房`, '派对房开单计时的时候输 cf 是撤单；客房退房按 F6');
    if (c.board?.statusOnly) return revokeBlind(r);
    if (!r.guests.some((g) => g.registrationId !== null)) return no(`${roomName(r)}没有登记的项目，不用撤房`);
    if (r.guests.some((g) => g.sessions.some((s) => s.status === 'done'))) return no(`${roomName(r)}已经有钟下过了，不能撤房`, '做完的走退房（F6），没做的单个退');
    const left = revokeLeft(r);
    if (left <= 0) return no(`${roomName(r)}开房已经超过撤房时限（${limits?.revokeMinutes ?? 0} 分钟）`, '不做的项目单个退（回车选「退项目」），做完的走退房');
    const regs = r.guests.filter((g) => g.registrationId !== null);
    const reason = await kit.askFor({
      title: `撤房 · ${roomName(r)}（还剩 ${left} 分钟）`,
      prompt: `整间撤掉：手牌 ${regs.map((g) => g.tagCode).join('、')} 的项目都不收费，房间直接回空闲。写原因（至少 2 个字）`,
      placeholder: '原因',
      tooShort: '撤房原因至少写 2 个字',
    });
    if (!reasonOk(reason)) return;
    const ok = await c.dispatchAct.run('revoke', { expectedVersion: r.version, reason: reason.trim() }, `撤房 ${r.code}（手牌 ${regs.map((g) => g.tagCode).join('、')}）：${reason.trim()}`);
    if (ok) {
      c.refetchClock();
      say(`${roomName(r)}撤房了`, '这次登记的项目从手牌上去掉、不收费；房间回到空闲，不用清洁', r.key);
    }
  };
  /** 康美部的账户（FT-13）撤房：卡片上只有手牌号，时限、钟与计费由服务端核对（第 61 节） */
  const revokeBlind = async (r: Room) => {
    const tags = r.guests.map((g) => g.tagCode).join('、');
    if (!tags) return no(`${roomName(r)}没有客人，不用撤房`);
    const reason = await kit.askFor({
      title: `撤房 · ${roomName(r)}`,
      prompt: `整间撤掉：手牌 ${tags} 这次开房的项目都不收费，房间直接回空闲。开房 ${limits?.revokeMinutes ?? 0} 分钟内、还没有钟下过、没在计费的才能撤。写原因（至少 2 个字）`,
      placeholder: '原因',
      tooShort: '撤房原因至少写 2 个字',
    });
    if (!reasonOk(reason)) return;
    const ok = await c.dispatchAct.run('revoke', { expectedVersion: r.version, reason: reason.trim() }, `撤房 ${r.code}（手牌 ${tags}）：${reason.trim()}`);
    if (ok) say(`${roomName(r)}撤房了`, '这次开房的项目从手牌上去掉、不收费；房间回到空闲，不用清洁', r.key);
  };

  /**
   * 第 3 批 3b 开始计费（店主 2026-12-15，docs/ROOM_BILLING_1215.md 第 4.2 节）：门店打开「新房费计价」以后，技师服务房开了房默认未计费，
   * 客人要用房（做完项目续房、只用房不做项目）时点这里。先把起开费挂进先登记那位的手牌（FJ7、FJ40），房间结束时挂余下的或差额；
   * 只卖套餐的房型先选一档
   */
  const startFee = async (r: Room) => {
    if (!canTurnover) return no(`开始计费${FEE_WHY}`);
    const fee = r.fee;
    if (!fee || fee.status !== 'off') return no(fee ? `${roomName(r)}已经在计费了` : `${roomName(r)}不用开始计费`, fee ? undefined : '门店打开「新房费计价」以后开的技师服务房才有');
    const tag = r.guests.find((g) => g.registrationId !== null)?.tagCode ?? '';
    let choice = '';
    let said = fee.startText ?? '';
    if (fee.choices.length) {
      const v = await kit.askFor({
        title: `开始计费 · ${roomName(r)}`,
        prompt: `这间房只卖套餐：选一档，先挂进手牌 ${tag}`,
        options: fee.choices.map((o) => ({ label: o.label, value: o.value })),
      });
      if (v === null) return;
      const picked = fee.choices.find((o) => o.value === v);
      if (!picked) return no('按数字选一档');
      choice = picked.value;
      said = picked.label;
    } else {
      const v = await kit.askFor({
        title: `开始计费 · ${roomName(r)}`,
        prompt: `从现在起计房费：${said || '照房型的收费方案'}，先挂进手牌 ${tag}；房间结束时挂余下的或差额。${FEE_REVOKE_HINT}`,
        options: [{ label: '开始计费', sub: said ? `先挂 ${said}` : undefined, value: 'ok' }],
      });
      if (v !== 'ok') return;
    }
    const ok = await c.dispatchAct.run('fee-start', { expectedVersion: r.version, choice }, `开始计费 ${r.code}（手牌 ${tag}${said ? `，${said}` : ''}）`);
    if (ok) say(`${roomName(r)}开始计费`, `${said ? `${said} 先挂进手牌 ${tag}；` : ''}房间结束时按用的时间挂余下的或差额`, r.key);
  };

  /**
   * 5e-2a「还在」（店主 2026-12-16 JG3、JG18）：按摩类房下钟后免费到点、客人还在——从免费结束那一刻起按小时算。
   * 还没开始计费的就是开始计费（当一次「还在」，不先挂钱）；计费中又上钟、下钟后再到点的，接着算。「已走」就是退房（checkout）
   */
  const stayFee = async (r: Room) => {
    if (!canTurnover) return no(`确认客人还在${FEE_WHY}`);
    const fee = r.fee;
    if (!fee?.pending || r.spaceId === null) return no(`${roomName(r)}现在不用确认`, '下钟后免费到点、还没确认的房才在「待确认」里');
    const from = fee.freeUntil ? `从 ${formatTime(fee.freeUntil)}（免费结束）起` : '从免费结束那一刻起';
    const v = await kit.askFor({
      title: `客人还在 · ${roomName(r)}`,
      prompt: `${from}按小时算房费，房间结束时一次挂进账单。客人已经走了的点「已走」退房，不收房费。${fee.status === 'off' ? FEE_REVOKE_HINT : ''}`,
      options: [{ label: '还在，开始算', value: 'ok' }],
    });
    if (v !== 'ok') return;
    const ok =
      fee.status === 'off'
        ? await c.dispatchAct.run('fee-start', { expectedVersion: r.version, choice: '' }, `还在 ${r.code}（开始计费）`)
        : await c.dispatchAct.run('fee-still-here', { expectedVersion: r.version, runId: fee.runId }, `还在 ${r.code}（接着计费）`);
    if (ok) say(`${roomName(r)}客人还在`, `${from}按小时算，房间结束时挂进账单`, r.key);
  };

  /**
   * 撤销计费：开始计费 15 分钟内能开房的人都能撤，超过要值班经理及以上；写原因，起开费作废（FJ13）。
   * 超过 15 分钟、自己没有这项权限的，写完原因请值班经理及以上当场授权（3d-2），带授权编号提交
   */
  const revokeFee = async (r: Room) => {
    if (!canTurnover) return no(`撤销计费${FEE_WHY}`);
    const fee = r.fee;
    if (!fee || fee.status !== 'running' || fee.runId === null || !fee.startedAt || r.spaceId === null) return no(`${roomName(r)}现在没在计费`);
    const minutes = Math.max(0, Math.floor((c.now - new Date(fee.startedAt).getTime()) / 60_000));
    const needsGrant = minutes > FEE_REVOKE_MINUTES && !c.can('frontdesk.correct');
    const reason = await kit.askFor({
      title: `撤销计费 · ${roomName(r)}（开始计费 ${minutes} 分钟）`,
      prompt: `开始计费以来挂上的房费作废，这间房回到未计费。写原因（至少 2 个字）${needsGrant ? `；超过 ${FEE_REVOKE_MINUTES} 分钟，写完请值班经理当场授权` : ''}`,
      placeholder: '原因',
      tooShort: '原因至少写 2 个字',
    });
    if (!reasonOk(reason)) return;
    const why = reason.trim();
    const grantId = needsGrant ? await c.feeGrant({ spaceId: r.spaceId, runId: fee.runId, room: roomName(r), minutes, reason: why }) : null;
    if (needsGrant && !grantId) return no('没有授权，没撤销计费', `开始计费超过 ${FEE_REVOKE_MINUTES} 分钟，要值班经理及以上撤销或当场授权`);
    const ok = await c.dispatchAct.run(
      'fee-revoke',
      { expectedVersion: r.version, runId: fee.runId, reason: why, ...(grantId ? { grantId } : {}) },
      `撤销计费 ${r.code}：${why}${grantId ? '（当场授权）' : ''}`,
    );
    if (ok) say(`${roomName(r)}撤销计费`, '开始计费以来挂上的房费作废，房间回到未计费', r.key);
  };

  /**
   * 换付费人（3d-1，FJ31、FJ32）：计费中的房，房费改挂这位客人的手牌。已挂、还没结账的房费一起转（原条作废、新牌补一条同样的），
   * 房间结束时补的余下或差额也挂他；原牌已经结账的那几条照旧。写原因，进日结敏感操作
   */
  const payerFee = async (r: Room, g: RoomGuestView) => {
    if (!c.can('technician.dispatch')) return no('换付费人要「钟房派钟」权限');
    const fee = r.fee;
    if (!fee || fee.status !== 'running' || fee.runId === null) return no(`${roomName(r)}现在没在计费`);
    const from = r.guests.find((x) => x.visitId === fee.payerVisitId)?.tagCode;
    const reason = await kit.askFor({
      title: `房费改挂手牌 ${g.tagCode} · ${roomName(r)}`,
      prompt: `房费现在挂${from ? `手牌 ${from}` : '已经离开这间房的客人'}：已挂、还没结账的一起转到 ${g.tagCode}（原条作废、补一条同样的），房间结束时的余下或差额也挂 ${g.tagCode}。写原因（至少 2 个字）`,
      placeholder: '原因',
      tooShort: '原因至少写 2 个字',
    });
    if (!reasonOk(reason)) return;
    const ok = await c.dispatchAct.run(
      'fee-payer',
      { expectedVersion: r.version, runId: fee.runId, visitId: g.visitId, reason: reason.trim() },
      `房费改挂手牌 ${g.tagCode}（${r.code}）：${reason.trim()}`,
    );
    if (ok) say(`${roomName(r)}房费改挂手牌 ${g.tagCode}`, '已挂、没结的房费转过去了，以后的也挂这张牌', r.key);
  };

  /** F11 维修：写哪里坏了，再选预计多久修好；维修中的再按一次是改维修信息（照柚子，同一个接口） */
  const maintenance = (r: Room) => c.holds.run(r, 'close', () => maintenanceNow(r));
  const maintenanceNow = async (r: Room) => {
    if (r.status === 'in_use') return no(`${roomName(r)}有客人在用，退房以后再设维修`);
    if (r.hotel) return c.hotelState(r, 'maintenance');
    if (r.status === 'blocked') return no(`${roomName(r)}${blockedText(r)}`, '占用与维修不叠在一起：先取消占用，再设维修');
    if (!canKeepRooms(c.can, r)) return no(`维修${KEEP_ROOMS_WHY}`);
    const reason = await kit.askFor({
      title: `${r.status === 'maintenance' ? '改维修信息' : '维修'} · ${roomName(r)}`,
      prompt: `哪里坏了？至少 2 个字。维修期间这间房排不进来${r.maintenance ? `（现在：${r.maintenance.reason}）` : ''}`,
      placeholder: '原因',
      tooShort: '维修原因至少写 2 个字',
    });
    if (!reasonOk(reason)) return;
    const expectedAt = await askRepairUntil(kit, roomName(r), () => c.now, no);
    if (!expectedAt) return;
    const ok = await c.stateAct.run('maintenance', { reason: reason.trim(), expectedAt: expectedAt.toISOString(), expectedVersion: r.version }, `维修 ${r.code}：${reason.trim()}`);
    if (ok) say(`${roomName(r)}设为维修：${reason.trim()}`, `预计 ${formatDateTime(expectedAt)} 修好；过了还没恢复会标红。修好以后选中它回车恢复使用`, r.key);
  };

  /**
   * 占用（店主 2026-12-18，docs/CRM_ROOM_FLOW.md 第 70 节）：空闲、已预订的房间才能占，必须写原因；占着的再占一次是改原因。
   * 占用的房间不参与自动派房，不能安排项目、开房、计费；要用先取消占用（unblock）
   */
  const block = (r: Room) => c.holds.run(r, 'close', () => blockNow(r));
  const blockNow = async (r: Room) => {
    if (r.hotel) return no(`${roomName(r)}是客房`, '客房的房态在客房自己的改房态里改，不占用');
    const again = r.status === 'blocked';
    if (!again && !(r.status === 'free' || r.status === 'booked')) return no(`${roomName(r)}现在${ROOM_STATUS_LABELS[r.status]}`, '空闲、已预订的房间才能占用');
    if (!canKeepRooms(c.can, r)) return no(`占用${KEEP_ROOMS_WHY}`);
    const reason = await kit.askFor({
      title: `${again ? '改占用原因' : '占用'} · ${roomName(r)}`,
      prompt: `为什么占？必填，至少 2 个字，最多 ${MAX_BLOCK_REASON} 字。占用以后不参与自动派房，不能安排项目、开房、计费，取消占用才能用`,
      placeholder: '占用原因，例如 留给老板的朋友',
      ...(again && r.blocked?.reason ? { initial: r.blocked.reason } : {}),
      tooShort: '占用原因至少写 2 个字',
    });
    if (!reasonOk(reason)) return;
    if (reason.trim().length > MAX_BLOCK_REASON) return no(`原因最多 ${MAX_BLOCK_REASON} 个字，写短一点`);
    const ok = await c.stateAct.run('block', { reason: reason.trim(), expectedVersion: r.version }, `${again ? '改占用原因' : '占用'} ${r.code}：${reason.trim()}`);
    if (ok) say(`${roomName(r)}${again ? '改了占用原因' : '占用了'}：${reason.trim()}`, '不参与自动派房，不能安排项目、开房、计费；要用时选中它回车「取消占用」', r.key);
  };
  /** 取消占用：回车或改房态里选；问一句确认（不小心按了回车不会马上放开） */
  const unblock = async (r: Room) => {
    if (r.status !== 'blocked') return no(`${roomName(r)}没有占用`);
    if (!canKeepRooms(c.can, r)) return no(`取消占用${KEEP_ROOMS_WHY}`);
    const v = await kit.askFor({
      title: `取消占用 · ${roomName(r)}`,
      prompt: `${r.blocked?.reason ? `占用原因：${r.blocked.reason}${r.blocked.byName ? `（${r.blocked.byName}）` : ''}。` : ''}取消以后这间房照常能排、也参与自动派房`,
      confirmDigit: true,
      options: [{ label: '取消占用', sub: r.booking ? '回到已预订' : '回到空闲', value: 'unblock' }],
    });
    if (v !== 'unblock') return;
    const ok = await c.stateAct.run('unblock', { expectedVersion: r.version }, `取消占用 ${r.code}`);
    if (ok) say(`${roomName(r)}取消占用了`, '照常能排，也参与自动派房', r.key);
  };

  /** 改房态（输 ft）：按现在的状态列能改成什么（照柚子的右键菜单） */
  /**
   * 改房态（输 ft，或在房间卡片上点右键）：能改成什么、要什么权限照柚子旧版房态的右键菜单（stateTargets，R-11）。
   * 右键（menu）的照旧版选了马上生效、说明写「右键设置房态」；输 ft 的标待清、恢复使用再问一句选填的说明（mark 里问）
   */
  const changeState = async (r: Room, mark: (r: Room, a: 'cleaned' | 'inspected' | 'dirty' | 'restore', note?: string) => Promise<void>, menu = false) => {
    if (r.hotel) return r.hotel.stay ? no(`${roomName(r)}有客人在住`, '退房以后自动转待打扫') : c.hotelState(r, undefined, menu ? 'menu' : 'ask');
    // 店主 2026-12-18（第 70 节）：维修的房间里手动派进了客人，改房态先问结束维修还是退房转待清
    if (r.status === 'in_use' && r.maintenance && isServiceRoom(r) && !r.usage) {
      if (!canKeepRooms(c.can, r)) return checkout(r, 'state');
      const v = await kit.askFor({
        title: `改房态 · ${roomName(r)}`,
        prompt: `有客人在用，维修还没结束（${r.maintenance.reason}）`,
        options: [
          { label: '恢复使用（结束维修）', sub: '房里的客人不动', value: 'restore' },
          { label: '退房转待清', sub: '钟都做完了才能退；客人走了以后照旧维修', value: 'checkout' },
        ],
      });
      if (v === 'restore') return mark(r, 'restore', menu ? '右键设置房态' : undefined);
      if (v === 'checkout') return checkout(r, 'state');
      return;
    }
    // 店主 2026-12-11 追加第 1 条：有客人的技师房，钟都做完了随时能转待清（走退房，按规则结房费），不用等自动转待清
    if (r.status === 'in_use' && isServiceRoom(r) && !r.usage) return checkout(r, 'state');
    const targets = stateTargets(r, c.board?.inspectStep !== false);
    if (!targets.length) return no(`${roomName(r)}有客人在用，不能改房态`, '结束使用以后自动转待清');
    if (!canKeepRooms(c.can, r)) return no(`改${roomName(r)}的房态${KEEP_ROOMS_WHY}`);
    const v = await kit.askFor({
      title: `改房态 · ${roomName(r)}`,
      prompt: `现在${ROOM_STATUS_LABELS[r.status]}${menu ? '；选了马上生效' : ''}`,
      options: targets.map((t) => ({ label: t.label, value: t.key })),
    });
    if (v === 'maintenance') return maintenance(r);
    if (v === 'block') return block(r);
    if (v === 'unblock') return unblock(r);
    if (v === 'cleaned' || v === 'inspected' || v === 'dirty' || v === 'restore') return mark(r, v, menu ? '右键设置房态' : undefined);
  };

  /** 在用的房间回车：先选客人，再列他能做的事（照 demo） */
  const guestMenu = async (r: Room) => {
    const g = await pickGuest(r, r.guests, '选一位客人');
    if (!g) return;
    const mine = openSessionsOf(r).filter((x) => x.g.visitId === g.visitId);
    const waiting = mine.filter((x) => x.s.status === 'waiting');
    const serving = mine.filter((x) => x.s.status === 'serving');
    const opts = [
      { label: '排技师', sub: `候排 ${g.pending ? g.pending.itemName : ''}：轮钟，或选一位（点钟）`, value: 'assign', on: roomActions && !!g.pending && g.registrationId !== null },
      { label: '安排项目', sub: '给这位客人安排项目', value: 'arrange', on: roomActions && g.registrationId !== null && !g.pending && mine.length === 0 },
      { label: '去别的房做', sub: ELSEWHERE_SUB, value: 'elsewhere', on: (c.can('technician.dispatch') || c.can('room.arrange')) && canGoElsewhere(r, g) },
      { label: '加项目', sub: '另一个项目', value: 'add', on: roomActions && g.registrationId !== null && !g.pending && mine.length > 0 },
      { label: '加钟', sub: '客人正在做的项目再加，原技师接着做；做别的项目按加项目', value: 'extend', on: serving.length > 0 && roomActions },
      { label: waiting.length ? '上钟（到房核对）' : '下钟', sub: '一般技师自己上下钟，忘了的在这里补', value: 'clock', on: mine.length > 0 && roomActions },
      { label: '换技师', sub: limits?.swapTechMinutes ? `还没上钟的直接换；上钟 ${limits.swapTechMinutes} 分钟内能换` : '店里后台设的是不让换', value: 'swap', on: mine.length > 0 && roomActions },
      { label: '换项目', sub: '时限照钟房规则', value: 'change', on: mine.length > 0 && roomActions },
      { label: '退项目', sub: '不收费；超时要「超时退技师」权限', value: 'void', on: mine.length > 0 && roomActions },
      { label: '排队的钟', sub: g.queued.map((q) => q.itemName).join('、') + '：现在就派或退掉', value: 'queued', on: g.queued.length > 0 && roomActions },
      { label: '换房', sub: '整间一起换', value: 'move', on: true },
      // 8.3.57 FL5（房11）：休息大厅的床位，项目都做完了的离开床位（退房），之后床位转待清
      { label: '离开床位', sub: '退房：床位转待清', value: 'leave', on: r.kind === 'hall' && mine.length === 0 && g.queued.length === 0 },
      { label: '撤房（整间）', sub: `开房 ${limits?.revokeMinutes ?? 0} 分钟内、还没有钟下过`, value: 'revoke', on: canRevoke(r) },
      // 第 3 批 3b：新房费计价（整间房一起算）
      { label: '开始计费', sub: r.fee?.choices.length ? '只卖套餐：选一档先挂' : r.fee?.startText ? `先挂 ${r.fee.startText}` : '', value: 'fee-start', on: r.fee?.status === 'off' },
      {
        label: '撤销计费',
        sub: `开始计费 ${FEE_REVOKE_MINUTES} 分钟内都能撤，超过要值班经理（或当场授权）；起开费作废`,
        value: 'fee-revoke',
        on: r.fee?.status === 'running',
      },
      // 3d-1 换付费人（FJ31、FJ32）：房里登记了的另一位
      {
        label: '房费改挂这张牌',
        sub: '计费中：已挂、没结的房费一起转过来，以后的也挂这张牌',
        value: 'fee-payer',
        on: c.can('technician.dispatch') && r.fee?.status === 'running' && g.registrationId !== null && isFeeRegistration(g.kind) && g.visitId !== r.fee.payerVisitId,
      },
    ].filter((o) => o.on);
    const v = await kit.askFor({
      title: `手牌 ${g.tagCode} · ${roomName(r)}`,
      // 康美部的看板（FT-13）没有项目与钟：不说「项目都做完了」，退房时预览里再说还有几个没做完
      prompt:
        c.board?.statusOnly && !mine.length
          ? '选择房间操作'
          : mine.map((x) => `${x.s.itemName}（${x.s.techNo} 号 · ${sessionSub(x.s)}）`).join('、') ||
            (g.pending ? `${g.pending.itemName}（候排）` : g.kind === 'rest' ? '在床位上休息' : '项目都做完了'),
      options: opts.map(({ label, sub, value }) => ({ label, sub, value })),
    });
    const one = async (list: GuestSession[], title: string) => (list.length === 1 ? list[0]! : await pickSession(r, list, title));
    if (v === 'assign') return assign(r, g);
    if (v === 'arrange') return arrangeRoomItem(r, g);
    if (v === 'elsewhere') return c.arrangeElsewhere(g.tagCode);
    if (v === 'add') return addItem(r, g);
    if (v === 'extend') {
      const x = await one(serving, '加钟');
      if (x) await extend(r, x);
      return;
    }
    if (v === 'queued') return queuedMenu(r, g);
    if (v === 'clock') return c.toggleClock(r);
    if (v === 'swap') {
      const x = await one(mine, '换技师');
      if (x) await swapTech(r, x);
    } else if (v === 'change') {
      const x = await one(mine, '换项目');
      if (x) await changeItem(r, x);
    } else if (v === 'void') {
      const x = await one(mine, '退项目');
      if (x) await voidItem(r, x);
    } else if (v === 'move') await move(r);
    else if (v === 'revoke') await revoke(r);
    else if (v === 'fee-start') await startFee(r);
    else if (v === 'fee-revoke') await revokeFee(r);
    else if (v === 'fee-payer') await payerFee(r, g);
    else if (v === 'leave') await checkout(r);
  };

  /**
   * 8.3.57 FL5（房11）F8：休息大厅的空床位安排客人休息——不带项目，床位算在用、卡片上是这位客人；
   * 要做项目 F3 就地加（钟下了客人还在床位上），离开床位 F6（退房），之后床位转待清
   */
  const restBed = (r: Room) => c.holds.run(r, 'open', () => restNow(r));
  const restNow = async (r: Room) => {
    if (r.spaceId === null) return;
    if (r.status === 'blocked') return no(`${roomName(r)}${blockedText(r)}`);
    // 店主 2026-12-18（第 70 节）：维修的床位只是不参与自动派房，手动安排照常
    if (!canHostByHand(r)) return no(`${roomName(r)}现在${ROOM_STATUS_LABELS[r.status]}`, '空着的床位才能安排休息');
    const raw = await askTag(kit, { title: `安排休息 · ${roomName(r)}`, prompt: '刷手牌或输牌号：客人在这张床位上休息，要做项目再点「安排项目」', placeholder: '手牌号' });
    if (!raw?.trim()) return;
    const tagCode = normalizeTagCode(raw);
    let guest: RoomGuestLookup;
    try {
      guest = await api.get<RoomGuestLookup>(`/api/room-center/guest?tag=${encodeURIComponent(tagCode)}`);
    } catch (e) {
      return fail(`手牌 ${tagCode} 没查到在店的客人`, e);
    }
    const done = await c.bill.submit((key) => ({
      url: `/api/room-center/rooms/${r.spaceId}/rest`,
      body: { clientKey: key, tagCode },
      tagCodes: [tagCode],
      summary: `安排休息（${r.code}）手牌 ${tagCode}`,
      amount: null,
      visitIds: [guest.visitId],
    }));
    if (!done) return;
    c.refresh(done === true ? null : done);
    say(`手牌 ${tagCode} 在 ${roomName(r)} 休息`, '床位算在用；要做项目点「安排项目」，离开床位按 F6，之后床位转待清', r.key);
    if (r.spaceId !== null) triggerRoomAutoPrint(`/print/room-open/${r.spaceId}`, '康美开房单', toast);
  };

  /**
   * 5e-2b 只开房（JG6、FJ6）：足浴包房、棋牌房这类按小时的房，客人只用房、不做项目。刷手牌开房（不挂账、不派钟），
   * 开了以后照开始计费那一步问「开始计费 / 暂不计费」：暂不计费的以后随时点开始计费，从点的那一刻起算
   */
  const openOnly = (r: Room, joinRoom: boolean) => c.holds.run(r, joinRoom ? 'arrange' : 'open', () => openOnlyNow(r, joinRoom), joinRoom ? 1 : null);
  const openOnlyNow = async (r: Room, joinRoom: boolean) => {
    if (r.spaceId === null) return;
    if (!canTurnover) return no(`只开房${FEE_WHY}`);
    const raw = await askTag(kit, {
      title: `${joinRoom ? '同房加人 · 只开房' : '只开房'} · ${roomName(r)}`,
      prompt: '刷手牌或输牌号：客人只用房、不做项目（要做项目以后点「安排项目」）',
      placeholder: '手牌号',
    });
    if (!raw?.trim()) return;
    const tagCode = normalizeTagCode(raw);
    const ok = await c.dispatchAct.run('open-room', { expectedVersion: r.version, tagCode, join: joinRoom }, `只开房 ${r.code}（手牌 ${tagCode}）`);
    if (!ok) return;
    say(`${roomName(r)}开房了（手牌 ${tagCode}，不做项目）`, '要计房费点「开始计费」；暂不计费的以后再点，从点的那一刻起算', r.key);
    if (joinRoom) {
      triggerRoomAutoPrint(`/print/room-usage/${r.spaceId}`, `${r.businessType || '包房'}开房单`, toast);
      return;
    }
    // 开房就问（FJ6）：取这间房最新的样子（版本号、起开价）再走开始计费那一步；那一步按 Esc 就是暂不计费
    const fresh = (await api.get<RoomCenterBoard>('/api/room-center').catch(() => null))?.rooms.find((x) => x.key === r.key);
    if (fresh?.fee?.status === 'off') await startFee(fresh);
    triggerRoomAutoPrint(`/print/room-usage/${r.spaceId}`, `${r.businessType || '包房'}开房单`, toast);
  };

  /** F8 的第一步（「新房费计价」开着）：做项目照旧登记，只开房走 openOnly；在用的房是同房加人 */
  const pickOpen = async (r: Room) => {
    const inUse = r.status === 'in_use';
    const v = await kit.askFor({
      title: `${inUse ? '同房加人' : '开房'} · ${roomName(r)}`,
      prompt: '客人做项目，还是只用房？',
      options: [
        { label: '做项目', sub: '选项目、技师，照常登记', value: 'item' },
        { label: '只开房', sub: '不做项目；开了以后问开始计费还是暂不计费', value: 'room' },
      ],
    });
    if (v === 'item') c.startJoin(r);
    else if (v === 'room') await openOnly(r, inUse);
  };

  /** F8 同房加人：在用的技师房再登记一位（休息大厅不行，照柚子）；空闲的就是指定这间安排。休息大厅的空床位 F8 是安排休息（8.3.57 FL5） */
  const join = (r: Room) => {
    if (r.status === 'blocked') return no(`${roomName(r)}${blockedText(r)}`, '选中它回车取消占用');
    if (r.kind === 'hall' && canHostByHand(r)) return void restBed(r);
    // 轰趴房（店主 2026-12-16，docs/CRM_ROOM_FLOW.md 第 59 节）：开单计时以后 F8 给房里的客人安排康美项目，不按核定人数拦
    if (isPartyHost(r)) return partyOpen(r) ? c.startJoin(r) : no(partyNotOpen(r), '空着的先回车开单计时');
    if (!isServiceRoom(r)) return no(`${roomName(r)}不是技师房`, '包房、客房不能同房加人');
    // 店主 2026-12-18（第 70 节）：维修的房间 F8 指定这间照常能派（维修期间客人走了还没清洁、查房的先收拾）
    if (r.status === 'dirty' || r.status === 'inspect' || (r.status === 'maintenance' && !canHostByHand(r)))
      return no(`${roomName(r)}现在${ROOM_STATUS_LABELS[r.status]}${r.maintenance?.pending ? `，维修期间客人走了还没${r.maintenance.pending === 'dirty' ? '清洁' : '查房'}` : ''}`);
    if (r.kind === 'hall') return no('休息大厅的床位不能同房加人', '一个床位一位客人；空床位按 F8 安排休息');
    // 5e-2b：按小时 / 只卖套餐的包房（「新房费计价」开着）先问做项目还是只开房
    if (r.openOnly) return void pickOpen(r);
    c.startJoin(r);
  };

  return {
    extend,
    assign,
    assignNext,
    addItem,
    arrangeRoomItem,
    swapTech,
    changeItem,
    voidItem,
    move,
    checkout,
    revoke,
    startFee,
    stayFee,
    revokeFee,
    maintenance,
    block,
    unblock,
    changeState,
    guestMenu,
    join,
    /** 店主 2026-12-18（docs/CRM_ROOM_FLOW.md 第 69 节）：能只开房的空房、有开房权限的，右栏主按钮「开房」、选中回车都是只开房（跟客房入住一样） */
    openRoomHere: (r: Room) => canTurnover && opensRoomOnly(r),
    openRoom: (r: Room) => openOnly(r, false),
    /**
     * 右栏主按钮写「开房」的空房：能只开房的（第 69 节），与开单计时的棋牌房、娱乐室、轰趴房（店主 2026-12-18「都要像客房那样有单独的开房按钮」，第 71 节）。
     * 开单计时要「客房入住、退房」（与客房「入住」按钮、服务端开单同一项）；点了与选中回车同一个（RoomDeskPage 的 mainAct）
     */
    opensHere: (r: Room) => (canTurnover && opensRoomOnly(r)) || (c.can('room.operate') && opensUsageRoom(r)),
    revokeLeft,
    canRevoke,
    records,
  };
}
