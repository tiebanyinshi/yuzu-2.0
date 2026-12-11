/**
 * 前端线第二波：房态新版里「房里的操作」（第 2 批）——加钟、加项目、换技师、换项目、退项目、换房、退房、维修、撤房、改房态、客人的操作。
 * 每一样都用柚子现有的接口，规矩（时限、原因、权限）照柚子；操作方式照 demo：选中房间按 F 键，要问的在右下就地问一句，不弹窗。
 * 记账的动作走「结果待确认」（bill_post 按客人、房间动作 space_dispatch / space_state 按房间，frontdesk/pending.tsx）。
 * 8.3.23 补（照柚子旧版加钟框、排技师框）：加钟可以换别的项目、问过夜；候排的客人补排技师时可以选人、点钟。
 */
import { itemDurationText, itemsByHotkey, type CategoryHotkeys, type PriceTier } from '@shared/catalog';
import type { BoardTechnician, ClockroomBoard } from '@shared/clockroom';
import { formatYuan } from '@shared/money';
import { shiftDate } from '@shared/labels';
import { matchesQuery, normalizeQuery } from '@shared/pinyin-initials';
import {
  AMEND_KIND_LABELS,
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
} from '@shared/room-center';
import { normalizeTagCode } from '@shared/frontdesk';
import { awaitOrder, roomFeeText } from '@shared/room-center-1211';
import type { Permission } from '@shared/permissions';
import { CALL_TYPE_LABELS, type CallType } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { api } from '../../lib/api';
import type { useFrontdeskOp } from '../frontdesk/pending';
import { roomUrl, type useRoomAction } from './roomQueries';
import type { useAsk } from './deskKit';
import { extendPrice, stateTargets } from './roomDeskMerge';
import { bookingClash, capacityText, fitsParty, leftMinutes, occupancyText } from './roomDeskCrm';
import {
  askNote,
  askTag,
  askTier,
  awaitingOf,
  byTechNo,
  canDo,
  cantServe,
  dispatchable,
  dualTierOf,
  fitsItem,
  heldFor,
  isDual,
  isServiceRoom,
  minutesSince,
  openSessionsOf,
  priceFor,
  roomName,
  rotationQueue,
  techLabel,
  tierAsked,
  tierLabel,
  type GuestSession,
} from './roomDeskModel';

type Kit = ReturnType<typeof useAsk>;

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

export interface RoomOpsCtx {
  kit: Kit;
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
  say: (title: string, body: string | undefined, roomKey: string | null) => void;
  no: (title: string, body?: string) => void;
  fail: (title: string, e: unknown) => void;
  refresh: (b?: RoomCenterBoard | null) => void;
  refetchClock: () => void;
  /** 开始一单「同房加人」：手牌、项目照登记，房间就是这一间 */
  startJoin: (r: Room) => void;
  toggleClock: (r: Room) => Promise<void>;
  /** 客房的改房态（roomDeskHotel.ts：照柚子旧版客房的改房态框，R-19）；ft、右键、F11 维修遇到客房走它 */
  hotelState: (r: Room, to?: 'maintenance', how?: 'ask' | 'menu') => Promise<void>;
}

/** 维修预计多久修好的五档（照 demo） */
const REPAIR_CHOICES: { label: string; hours: number }[] = [
  { label: '1 小时', hours: 1 },
  { label: '2 小时', hours: 2 },
  { label: '4 小时', hours: 4 },
  { label: '明天这个时候', hours: 24 },
  { label: '3 天', hours: 72 },
];

export function useRoomOps(c: RoomOpsCtx) {
  const { kit, no, fail, say } = c;
  const limits = c.board?.limits;
  const rules = c.clock?.techRules;
  const skipNeedsReason = !!c.clock?.rules.skipNeedsReason;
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
  /** 问一个项目：在输入框里敲名字或首字母；对上几个再选 */
  const askItem = async (title: string, zone: 'male' | 'female' | 'child' | null, notId?: number): Promise<ServiceItem | null> => {
    const v = await kit.askFor({ title, prompt: '敲项目名或首字母，回车', placeholder: '项目' });
    return v?.trim() ? findItem(title, v, zone, notId) : null;
  };
  /** 敲的字对上哪个项目：对上几个再选 */
  const findItem = async (title: string, v: string, zone: 'male' | 'female' | 'child' | null, notId?: number): Promise<ServiceItem | null> => {
    const all = c.itemsFor(zone);
    const byKey = itemsByHotkey(v, all, c.categoryKeys);
    const hits = byKey ? byKey.items : all.filter((i) => matchesQuery(normalizeQuery(v), [i.name, i.catalogCode ?? '']));
    if (!hits.length) {
      no(byKey ? `「${v.trim()}」没有对应的分类` : `没有找到项目「${v.trim()}」`, byKey ? '分类快捷键在后台「价目与套餐」里设' : '敲项目名或首字母；敲 /1、/2 按分类列');
      return null;
    }
    let it = hits[0]!;
    if (hits.length > 1) {
      const k = await kit.askFor({
        title,
        prompt: byKey ? `${byKey.name}：${hits.length} 个${hits.length > 9 ? '（先列前 9 个，别的敲名字或首字母）' : ''}` : `「${v.trim()}」对上 ${hits.length} 个`,
        options: hits.slice(0, 9).map((i) => ({ label: i.name, sub: `${itemDurationText(i)} · ${formatYuan(i.price)}`, value: String(i.id) })),
      });
      const got = hits.find((i) => String(i.id) === k);
      if (!got) return null;
      it = got;
    }
    if (notId !== undefined && it.id === notId) {
      no('就是现在这个项目');
      return null;
    }
    return it;
  };
  /**
   * 选技师（换技师、加项目）：第一项轮钟（轮到谁），下面列能派的。选了排第一以外的，问是客人点名（点钟）还是轮钟改派（写原因），照柚子。
   * 返回 null 是不做了
   */
  const askTech = async (
    title: string,
    item: ServiceItem,
    dualTier: PriceTier | null,
    exclude: number | null,
    allowBusy: boolean,
  ): Promise<{ tech: BoardTechnician; call: CallType; skipReason?: string } | null> => {
    const queue = rotationQueue(c.techs, item, rules, dualTier).filter((t) => t.id !== exclude);
    const list = c.techs.filter((t) => dispatchable(t) && t.id !== exclude && canDo(item, rules, dualTier)(t)).sort(byTechNo);
    const v = await kit.askFor({
      title,
      prompt: '按数字键选，或敲 #工号；「轮钟」是按排位自动定',
      options: [
        { label: '轮钟', sub: queue[0] ? `轮到 ${techLabel(queue[0])}` : '现在没有空闲、会做的', value: 'rotation' },
        ...list.slice(0, 8).map((t) => ({
          label: techLabel(t),
          sub: t.busy ? (t.busy.status === 'serving' ? '在钟上' : '派了还没到房') : t.state === 'rest' ? '暂离' : '空闲',
          value: String(t.id),
        })),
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
    const t = list.find((x) => String(x.id) === v) ?? c.techs.find((x) => x.techNo.toUpperCase() === v.replace(/^[#＃jJ]/, '').toUpperCase());
    if (!t) {
      no(`没有 ${v.replace(/^[#＃jJ]/, '')} 号技师`);
      return null;
    }
    const why = cantServe(t, item, rules, dualTier);
    if (why) {
      no(`${t.techNo} 号${why}`);
      return null;
    }
    if (t.busy && !allowBusy) {
      no(`${t.techNo} 号现在不空（${t.busy.status === 'serving' ? '在钟上' : '派了还没到房'}）`, '换个空闲的，或等一会');
      return null;
    }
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
    const reason = await kit.askFor({ title: `轮钟改派 · ${techLabel(t)}`, prompt: `为什么不派 ${techLabel(queue[0])}？至少 2 个字`, placeholder: '改派原因' });
    if (reason === null || (skipNeedsReason && !reasonOk(reason))) return null;
    return { tech: t, call: 'rotation', skipReason: reason.trim() || undefined };
  };
  const itemOf = (id: number) => c.itemsFor(null).find((i) => i.id === id) ?? null;
  const swapLeft = (s: RoomSessionView) => {
    if (!limits || limits.swapTechMinutes <= 0 || s.status === 'done') return 0;
    if (s.status === 'waiting' || !s.startedAt) return limits.swapTechMinutes;
    return Math.max(0, limits.swapTechMinutes - minutesSince(s.startedAt, c.now));
  };
  const revokeLeft = (r: Room) => {
    const regs = r.guests.filter((g) => g.registrationId !== null);
    if (r.kind !== 'service' || !regs.length || !limits || limits.revokeMinutes <= 0) return 0;
    if (regs.some((g) => g.sessions.some((s) => s.status === 'done'))) return 0;
    return Math.min(...regs.map((g) => Math.max(0, limits.revokeMinutes - minutesSince(g.since, c.now))));
  };
  const needBill = () => {
    if (!c.can('technician.dispatch') || !c.can('frontdesk.operate')) {
      no('这件事要「钟房派钟」和「前台挂账」两项权限');
      return false;
    }
    return true;
  };

  /**
   * F2 加钟：在钟上的项目再加一钟，原技师接着做（RM-4 按 demo）。8.3.23 照柚子旧版加钟框：回车 = 原项目再加一钟，
   * 敲别的项目名 = 换这个项目加一钟（时长、价格照价目表，档次能选的问档次）；按摩房、足浴房、SPA 房问过不过夜
   */
  const extend = async (r: Room) => {
    if (!needBill()) return;
    const list = openSessionsOf(r).filter((x) => x.s.status === 'serving');
    if (!list.length) return no(`${roomName(r)}没有在钟上的项目`, '只有在钟上的能加钟');
    const x = await pickSession(r, list, '加钟');
    if (!x) return;
    if (x.s.unitPrice === null) return no('这张钟单没有有效的挂账，加不了钟', '请刷新');
    const title = `加钟 · 手牌 ${x.g.tagCode} · ${x.s.techNo} 号接着做`;
    const sameItem = itemOf(x.s.itemId);
    const v = await kit.askFor({
      title,
      prompt: '回车 = 原项目再加一钟；换别的项目就敲项目名或首字母（敲 /1、/2 按分类列）',
      options: [{ label: `${x.s.itemName} 再加一钟`, sub: `${sameItem ? `${itemDurationText(sameItem)} · ` : ''}${formatYuan(x.s.unitPrice)}`, value: '__same' }],
      placeholder: '项目',
    });
    if (v === null) return;
    const it = v === '__same' ? null : await findItem(title, v, null);
    if (v !== '__same' && !it) return;
    let unit = x.s.unitPrice;
    let tier: PriceTier | undefined;
    if (it) {
      const tech = c.techs.find((t) => t.id === x.s.technicianId);
      if (!tech || !rules) return no('技师排位还没取到', '稍等一下再按 F2');
      const why = cantServe(tech, it, rules, null);
      if (why) return no(`${x.s.techNo} 号 ${x.s.techName}${why}`, '加钟是原技师接着做；要换技师做别的，按 F3 加项目');
      // 原技师接着做：价格跟技师等级时档次由这位技师定，不问（照旧版加钟框）
      let picked: PriceTier | null = null;
      if (it.prices.length > 1 && !rules.tierByGrade) {
        picked = await askTier(kit, it, `${title} · ${it.name}`);
        if (!picked) return;
      }
      const p = extendPrice(it, tech, rules, picked);
      if (p.unit === null) return no(`${it.name}没有${tierLabel(it, p.tier)}这一档价格`);
      unit = p.unit;
      tier = p.sendTier;
    }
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
    const name = it?.name ?? x.s.itemName;
    const done = await c.bill.submit((key) => ({
      url: roomUrl(r.spaceId!, 'extend'),
      body: { clientKey: key, sessionId: x.s.id, ...(it ? { itemId: it.id, ...(tier ? { tier } : {}) } : {}), quantity: 1, expectedTotal: unit, ...(night ? { overnight } : {}) },
      tagCodes: [x.g.tagCode],
      summary: `加钟 ${roomName(r)}：${name}（${x.s.techNo} 号 ${x.s.techName}）${overnight ? '（过夜）' : ''}`,
      amount: unit,
      visitIds: [x.g.visitId],
    }));
    if (!done) return;
    c.refresh(done === true ? null : done);
    say(
      `手牌 ${x.g.tagCode} 加钟：${name}`,
      `${it ? itemDurationText(it) : `${x.s.minutes / Math.max(1, x.s.clocks)} 分钟`} · ${formatYuan(unit)} 挂到手牌，${x.s.techNo} 号接着做${overnight !== undefined && overnight !== x.g.overnight ? (overnight ? '；记为过夜' : '；改成不过夜') : ''}`,
      r.key,
    );
  };

  /**
   * 补排技师（候排的客人）：照柚子旧版排技师框——第一项轮钟（轮到谁），下面列能派的技师；选了排第一以外的问点钟还是轮钟改派，
   * 点钟能点在钟上的（要等钟）。档次照候排时定的（双价项目只列做得了这一档的技师）
   */
  const assign = async (r: Room, g: RoomGuestView) => {
    if (!needBill()) return;
    const pend = g.pending;
    if (!pend || g.registrationId === null) return no(`手牌 ${g.tagCode} 不是候排的客人`);
    const it = itemOf(pend.itemId);
    if (!it) return no(`「${pend.itemName}」在价目表里找不到了`, '项目在后台停用了，排不了技师：退房（F6）或撤房（cf）以后换个项目重新登记');
    const dualTier = isDual(it) ? (pend.tier ?? 'professional') : null;
    const pick = await askTech(`排技师 · 手牌 ${g.tagCode} · ${pend.itemName}`, it, dualTier, null, true);
    if (!pick) return;
    const p = priceFor(it, pick.tech, rules, pend.tier);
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
  };
  /** F9：给候排最久、现在有空闲技师的那间补排（需求方 2026-11-30：等候名单没有之前，F9 先管候排） */
  const assignNext = async () => {
    // 房态优化需求 6：VIP 队列里的先排（同是 VIP 的按会员等级、再按登记先后，后台可关），其余按登记先后
    const vq = c.board?.vipQueue ?? { enabled: true, byGrade: true };
    const all = awaitOrder(
      c.rooms.flatMap((r) => awaitingOf(r).map((g) => ({ r, g, vip: !!g.vip, vipLevel: g.vipLevel ?? 0, since: g.since }))),
      vq,
    );
    if (!all.length) return no('没有候排的客人', '没有空闲技师时，登记回车会问要不要先开房候排');
    const ready = all.find(({ g }) => {
      const it = itemOf(g.pending!.itemId);
      return !!it && rotationQueue(c.techs, it, rules, isDual(it) ? (g.pending!.tier ?? 'professional') : null).length > 0;
    });
    if (!ready)
      return no(`候排的 ${all.length} 位还排不上`, all.map(({ r, g }) => `${roomName(r)} 手牌 ${g.tagCode}${g.vip ? '（VIP）' : ''} ${g.pending!.itemName}`).join('；') + '：现在没有空闲、会做的技师');
    await assign(ready.r, ready.g);
  };

  /**
   * F3 加项目：另一个项目。「马上安排上钟」是另一位技师同时做（各一张钟单）；
   * 「等现在的项目做完再做」（8.3.57 FL3，房2）现在就挂到手牌，前一个下钟时才派、才叫号（queueItem）
   */
  const addItem = async (r: Room, guest?: RoomGuestView) => {
    if (!needBill()) return;
    const regs = r.guests.filter((g) => g.registrationId !== null);
    if (!regs.length) return no(`${roomName(r)}没有登记的客人`, r.status === 'in_use' ? '这间的钟不是在房态登记的：按 F8 同房加人、刷这位客人的手牌登记要加的项目' : '空房请刷手牌开始安排');
    const g = guest ?? (await pickGuest(r, regs, '加项目'));
    if (!g) return;
    const it = await askItem(`加项目 · 手牌 ${g.tagCode} · ${roomName(r)}`, null);
    if (!it) return;
    const running = openSessionsOf(r).filter((x) => x.g.visitId === g.visitId);
    if (running.length) {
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
    const picked = tierAsked(it, rules) ? await askTier(kit, it, `加项目 · ${it.name}`) : null;
    if (tierAsked(it, rules) && !picked) return;
    const dualTier = dualTierOf(it, picked);
    const busyIds = new Set(running.map((x) => x.s.technicianId));
    const pick = await askTech(`加项目 · ${it.name} · 选技师`, it, dualTier, null, false);
    if (!pick) return;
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
      },
      tagCodes: [g.tagCode],
      summary: `加项目 ${roomName(r)}：${it.name}（${techLabel(pick.tech)} · ${CALL_TYPE_LABELS[pick.call]}）`,
      amount: p.unit,
      visitIds: [g.visitId],
    }));
    if (!done) return;
    c.refresh(done === true ? null : done);
    c.refetchClock();
    say(`给手牌 ${g.tagCode} 加了${it.name}`, `${formatYuan(p.unit)} 挂到手牌；已通知 ${techLabel(pick.tech)} 到房，${c.board?.tagCheck ? '到房核对手牌后开始计时' : '到房后上钟'}`, r.key);
  };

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
    const reason = v === 'cancel' ? await kit.askFor({ title: `退掉排队的${q.itemName}`, prompt: '原因（可以不写，直接回车）', placeholder: '原因（选填）', fallback: '' }) : '';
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
      prompt: `${list.length ? '选一张看改过的记录、改做完的安排（数字或 ↑↓）' : `${dayText}没有安排：登记、派了钟以后这里按时间倒排列出来`}；排房、下单、提醒、清扫记录按时间、房号、手牌、操作人查、导出：输 cx`,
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
        options: [...c.techs]
          .filter((t) => t.id !== r.technicianId)
          .sort(byTechNo)
          .slice(0, 9)
          .map((t) => ({ label: techLabel(t), value: String(t.id) })),
        placeholder: '#工号',
      });
      if (v2 === null) return;
      const t = c.techs.find((x) => String(x.id) === v2) ?? c.techs.find((x) => x.techNo.toUpperCase() === v2.replace(/^[#＃jJ]/, '').toUpperCase());
      if (!t || t.id === r.technicianId) return no(t ? '就是现在这位技师' : `没有 ${v2.replace(/^[#＃jJ]/, '')} 号技师`);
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
    const reason = await kit.askFor({ title: `${AMEND_KIND_LABELS[kind]} · ${what}`, prompt: '原因（至少 2 个字）', placeholder: '原因' });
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
    if (!needBill()) return;
    const list = openSessionsOf(r);
    if (!list.length) return no(`${roomName(r)}没有可以换技师的项目`);
    const x = only ?? (await pickSession(r, list, '换技师'));
    if (!x) return;
    const left = swapLeft(x.s);
    if (left <= 0)
      return no(
        limits && limits.swapTechMinutes > 0
          ? `已经上钟 ${x.s.startedAt ? minutesSince(x.s.startedAt, c.now) : '—'} 分钟，超过换技师的时限（${limits.swapTechMinutes} 分钟），不能换技师了`
          : '店里后台设的是不让换技师',
        '客人坚持要换：先退这个项目（要「超时退技师」权限），再重新安排',
      );
    const it = itemOf(x.s.itemId);
    if (!it) return no(`「${x.s.itemName}」不能在房态换技师（项目停用了、不在房态的项目里或不用技师）`, '新版不做这种换技师：客人要换就先退这个项目，再重新安排');
    const pick = await askTech(`换技师 · 手牌 ${x.g.tagCode} · ${x.s.itemName}（现在是 ${x.s.techNo} 号 ${x.s.techName}）`, it, null, x.s.technicianId, true);
    if (!pick) return;
    const reason = await kit.askFor({ title: `换技师 · ${x.s.techNo} 号 → ${pick.tech.techNo} 号`, prompt: '原因（时限内可以不写，直接回车）', placeholder: '原因（选填）', fallback: '' });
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
  };

  /** 换项目：时限、原因照柚子（钟房规则里的换项目时限）；原技师会做就他接着做，不会做按轮钟另派 */
  const changeItem = async (r: Room, only?: GuestSession) => {
    if (!needBill()) return;
    const list = openSessionsOf(r);
    if (!list.length) return no(`${roomName(r)}没有可以换项目的`);
    const x = only ?? (await pickSession(r, list, '换项目'));
    if (!x) return;
    const it = await askItem(`换项目 · 手牌 ${x.g.tagCode} · ${x.s.itemName}`, null, x.s.itemId);
    if (!it) return;
    const me = c.techs.find((t) => t.id === x.s.technicianId) ?? null;
    let tech = me;
    let call: CallType | undefined;
    if (!me || cantServe(me, it, rules, null)) {
      const q = rotationQueue(c.techs, it, rules, null);
      if (!q[0]) return no(`${x.s.techNo} 号不做${it.name}，现在也没有空闲的技师`, '先退这个项目，再重新安排');
      tech = q[0];
      call = 'rotation';
    }
    const p = priceFor(it, tech, rules, null);
    if (p.unit === null) return no('这个项目没有这一档价格');
    const reason = await kit.askFor({
      title: `换项目 · ${x.s.itemName} → ${it.name}`,
      prompt: `原因（时限内可以不写，直接回车）；${tech && tech.id !== x.s.technicianId ? `${x.s.techNo} 号不做${it.name}，轮钟另派 ${techLabel(tech)}` : `${x.s.techNo} 号接着做`}`,
      placeholder: '原因（选填）',
      fallback: '',
    });
    if (!optReasonOk(reason)) return;
    const done = await c.bill.submit((key) => ({
      url: `/api/clockroom/sessions/${x.s.id}/change`,
      body: {
        clientKey: key,
        itemId: it.id,
        tier: p.sendTier,
        quantity: 1,
        ...(tech && tech.id !== x.s.technicianId ? { technicianId: tech.id, callType: call } : {}),
        reason: reason.trim(),
        expectedTotal: p.unit,
      },
      tagCodes: [x.g.tagCode],
      summary: `换项目（${r.code}）${x.s.itemName} → ${it.name}${tech && tech.id !== x.s.technicianId ? `（${techLabel(tech)}）` : ''}`,
      amount: p.unit,
      visitIds: [x.g.visitId],
    }));
    if (!done) return;
    c.refresh();
    c.refetchClock();
    say(`手牌 ${x.g.tagCode}：${x.s.itemName}换成${it.name}（${formatYuan(p.unit)}）`, tech && tech.id !== x.s.technicianId ? `${techLabel(tech)}接着做` : `${x.s.techNo} 号接着做`, r.key);
  };

  /**
   * 退项目：没上钟的记取消派钟，上了钟的记退钟；挂账全部作废（不收费）。店主 2026-12-04 FL6（房12）：没上钟的不用写原因；
   * 上了钟的要写，上钟后规定分钟内（前台更正时限，默认 15 分钟）可以直接退，超过的要「超时退技师」权限
   */
  const voidItem = async (r: Room, only?: GuestSession) => {
    if (!needBill()) return;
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
    });
    if (reason === null || !(serving ? reasonOk(reason) : optReasonOk(reason))) return;
    try {
      await api.post(`/api/clockroom/sessions/${x.s.id}/void`, { reason: reason.trim() });
      c.refresh();
      c.refetchClock();
      say(`退了手牌 ${x.g.tagCode} 的${x.s.itemName}`, `${formatYuan(x.s.amount)} 从手牌上去掉、不收费；${x.s.techNo} 号按店里的规则回排位`, r.key);
    } catch (e) {
      fail('没退成', e);
    }
  };

  /**
   * F7 换房：同一房型（店主 2026-12-08 CRM 房态 P01 需求 1：房里几位的可以只换一位，去同房型的空房或还有位置的在用房间；
   * 整间换去的空房要放得下这几位——按核定人数拦开着时，服务端同样核对）。钟和计时不变；跨房型暂未开放。
   * 第二份文档需求 6（店主 2026-12-09）：详情里某一单下面点「换房」带着那位客人（who），房里几位的直接只换他；
   * 预约和这几位剩下的时段撞上的房间不列（重房检查，服务端照样拦 ROOM_BOOKED）
   */
  const move = async (r: Room, who?: Room['guests'][number]) => {
    if (!c.can('technician.dispatch')) return no('换房要「钟房派钟」权限');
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
    const check = c.board?.capacityCheck !== false;
    const same = (x: Room) => x.categoryKey === r.categoryKey && (x.categoryKey !== OTHER_CATEGORY_KEY || x.businessType === r.businessType);
    // 1206-05：客人还没做完的项目（含候排的）都要能在那间做；留给了排队等房的别的客人的不列（服务端同样核对）
    const openItems = [...openSessionsOf({ ...r, guests: movers }).map((x) => x.s.itemId), ...movers.flatMap((g) => (g.pending ? [g.pending.itemId] : []))].map(itemOf);
    const ours = new Set(movers.map((g) => g.visitId));
    const fits = (x: Room) => openItems.every((i) => fitsItem(i, x)) && !(heldFor(c.board?.waits, x) && !ours.has(heldFor(c.board?.waits, x)!.visitId));
    const room = (x: Room) => x.status === 'free' || x.status === 'booked' || (!!one && x.status === 'in_use' && x.merged.length <= 1 && !x.usage && !x.hotel);
    const seats = (x: Room) => fitsParty(x, movers.length, check);
    const left = leftMinutes(
      openSessionsOf({ ...r, guests: movers }).map((x) => x.s),
      c.now,
      c.clock?.rules.defaultMinutes ?? 60,
    );
    const free = (x: Room) => !bookingClash(x, c.now, left);
    const targets = c.rooms.filter((x) => x.kind === 'service' && x.spaceId !== r.spaceId && room(x) && same(x) && fits(x) && seats(x) && free(x));
    if (!targets.length)
      return no(
        `没有同类的${one ? '空房或有位置的房间' : '空房'}可以换`,
        `只能换到同一房型${one ? '' : '的空房'}；放不下${movers.length > 1 ? `这 ${movers.length} 位` : ''}的（按核定人数）、项目做不了的、预约和剩下的时段撞上的不列`,
      );
    const v = await kit.askFor({
      title: `换房 · ${one ? `手牌 ${one.tagCode} · ` : ''}${roomName(r)}`,
      prompt: '换去哪间？钟和计时不变',
      options: targets.slice(0, 9).map((x) => ({ label: roomName(x), sub: [capacityText(x) ?? '', occupancyText(x) ?? '', ROOM_STATUS_LABELS[x.status]].filter(Boolean).join(' · '), value: x.key })),
      placeholder: '房号',
    });
    if (!v) return;
    const to = targets.find((x) => x.key === v) ?? targets.find((x) => x.code.toUpperCase() === v.trim().toUpperCase());
    if (!to) return no(`「${v}」不能去`, one ? '只能换到同一房型的空房或还有位置的房间' : '只能换到同一房型的空房');
    // 选填的说明（照旧版换房框，R-8）
    const note = await askNote(kit, `换房 · ${roomName(r)} → ${roomName(to)}`, '为什么换，例如 空调不凉、客人要安静的');
    if (note === null) return;
    if (one) {
      const ok = await c.dispatchAct.run(
        'move-guest',
        { visitId: one.visitId, toSpaceId: to.spaceId, expectedVersion: r.version, note },
        `换房（只换一位）手牌 ${one.tagCode}：${r.code} → ${to.code}${note ? `（${note}）` : ''}`,
        to.spaceId!,
      );
      if (ok) say(`手牌 ${one.tagCode} 从${roomName(r)}换到${roomName(to)}`, `钟和计时不变；${roomName(r)}其余 ${r.guests.length - 1} 位照常`, to.key);
      return;
    }
    const ok = await c.dispatchAct.run('move', { toSpaceId: to.spaceId, expectedVersion: r.version, note }, `换房 ${r.code} → ${to.code}${note ? `（${note}）` : ''}`, to.spaceId!);
    if (ok) say(`${roomName(r)}换到${roomName(to)}`, `钟和计时不变；${roomName(r)}${openSessionsOf(r).some((x) => x.s.status !== 'waiting') ? '转待清' : '回到空闲'}`, to.key);
  };

  /**
   * F6 退房（整间）：先看预览（每张手牌账上多少、房费），再按一次确认；账没结的客人带着手牌接着在店（照柚子）。
   * 店主 2026-12-11 追加第 1–3 条：钟都做完了随时能退（F10 / ft 改房态在有客人的房间上也走这里，不用等自动转待清）；
   * 有房费的（按导入的房间价格，从开房算到现在）先把金额、用了多久、超没超规定时间给前台看，只能「记房费并退房」——房费记进先登记那位客人的消费
   */
  const checkout = async (r: Room, via?: 'state') => {
    if (!c.can('technician.dispatch')) return no(via ? '有客人的房间转待清要先退房：要「钟房派钟」权限' : '退房要「钟房派钟」权限');
    if (r.status !== 'in_use' || !isServiceRoom(r)) return no(`${roomName(r)}现在没有客人，不用退房`, r.usage || r.hotel ? '包房、客房选中那间按 F6（包房结束计费、客房退房）' : undefined);
    let p: RoomCheckoutPreview;
    try {
      p = await api.get<RoomCheckoutPreview>(`/api/room-center/rooms/${r.spaceId}/checkout-preview`);
    } catch (e) {
      return fail('退房预览没取到', e);
    }
    const running = p.guests.flatMap((g) => g.running);
    if (running.length)
      return no(
        `还有 ${running.length} 个项目没做完（${running.map((x) => `${x.techNo} 号${x.status === 'serving' ? '在钟上' : '还没上钟'}`).join('、')}）`,
        via ? '下了钟马上就能转待清（不用等自动转待清）；还没上钟的不做了：回车选客人「退项目」' : '在钟上的先下钟（F5）；还没上钟的不做了：回车选客人「退项目」；开错了房整间撤房输 cf',
      );
    const fee = p.roomFee && p.roomFee.amount > 0 ? p.roomFee : null;
    const unpaid = p.unpaidTotal + (fee?.amount ?? 0);
    const feeText = fee ? roomFeeText(fee) : '';
    const v = await kit.askFor({
      title: `${via ? '转待清（先退房）' : '退房'} · ${roomName(r)}${fee?.overMinutes ? ' · 已超时' : ''}`,
      prompt: `${p.guests.map((g) => `手牌 ${g.tagCode} 账上 ${formatYuan(g.billAmount)}`).join('，')}${feeText ? `；${feeText}` : ''}${unpaid > 0 ? '（账没结，客人带着手牌接着在店，离店在收银台结）' : ''}`,
      options: [
        fee
          ? { label: `记房费 ${formatYuan(fee.amount)} 并退房`, sub: `房费记进手牌 ${fee.tagCode} 的消费，房间转待清`, value: 'ok' }
          : { label: via ? '退房并转待清' : '确认退房', sub: '房间转待清', value: 'ok' },
      ],
    });
    if (v !== 'ok') return;
    const tags = p.guests.map((g) => g.tagCode).join('、');
    const ok = await c.dispatchAct.run(
      'checkout',
      { expectedVersion: r.version, seenUnpaid: p.unpaidTotal, inHouse: unpaid > 0, seenRoomFee: fee ? fee.amount : null },
      `退房 ${r.code}（手牌 ${tags}${fee ? `，房费 ${formatYuan(fee.amount)} 记到 ${fee.tagCode}` : ''}${unpaid > 0 ? `，账单未结 ${formatYuan(unpaid)}，客人带手牌在店` : ''}）`,
    );
    if (ok)
      say(
        `${roomName(r)}退房，转待清`,
        [fee ? `房费 ${formatYuan(fee.amount)} 记到手牌 ${fee.tagCode}` : '', unpaid > 0 ? `手牌 ${tags} 的账离店时在收银台结` : ''].filter(Boolean).join('；') || undefined,
        r.key,
      );
  };

  /** 撤房（输 cf）：开房后限时内、还没有钟下过；写原因，这次登记的都不收费，房间直接回空闲（照柚子） */
  const revoke = async (r: Room) => {
    if (!c.can('technician.dispatch')) return no('撤房要「钟房派钟」权限');
    if (!r.guests.some((g) => g.registrationId !== null)) return no(`${roomName(r)}没有登记的项目，不用撤房`);
    if (r.kind !== 'service') return no(`${roomName(r)}没有撤房`, '派对房开单计时的时候输 cf 是撤单；客房退房按 F6');
    if (r.guests.some((g) => g.sessions.some((s) => s.status === 'done'))) return no(`${roomName(r)}已经有钟下过了，不能撤房`, '做完的走退房（F6），没做的单个退');
    const left = revokeLeft(r);
    if (left <= 0) return no(`${roomName(r)}开房已经超过撤房时限（${limits?.revokeMinutes ?? 0} 分钟）`, '不做的项目单个退（回车选「退项目」），做完的走退房');
    const regs = r.guests.filter((g) => g.registrationId !== null);
    const reason = await kit.askFor({
      title: `撤房 · ${roomName(r)}（还剩 ${left} 分钟）`,
      prompt: `整间撤掉：手牌 ${regs.map((g) => g.tagCode).join('、')} 的项目都不收费，房间直接回空闲。写原因（至少 2 个字）`,
      placeholder: '原因',
    });
    if (!reasonOk(reason)) return;
    const ok = await c.dispatchAct.run('revoke', { expectedVersion: r.version, reason: reason.trim() }, `撤房 ${r.code}（手牌 ${regs.map((g) => g.tagCode).join('、')}）：${reason.trim()}`);
    if (ok) {
      c.refetchClock();
      say(`${roomName(r)}撤房了`, '这次登记的项目从手牌上去掉、不收费；房间回到空闲，不用清洁', r.key);
    }
  };

  /** F11 维修：写哪里坏了，再选预计多久修好；维修中的再按一次是改维修信息（照柚子，同一个接口） */
  const maintenance = async (r: Room) => {
    if (!c.can('room.housekeep')) return no('维修要「客房打扫、维修」权限');
    if (r.status === 'in_use') return no(`${roomName(r)}有客人在用，退房以后再设维修`);
    if (r.hotel) return c.hotelState(r, 'maintenance');
    const reason = await kit.askFor({
      title: `${r.status === 'maintenance' ? '改维修信息' : '维修'} · ${roomName(r)}`,
      prompt: `哪里坏了？至少 2 个字。维修期间这间房排不进来${r.maintenance ? `（现在：${r.maintenance.reason}）` : ''}`,
      placeholder: '原因',
    });
    if (!reasonOk(reason)) return;
    const v = await kit.askFor({
      title: `预计多久修好 · ${roomName(r)}`,
      prompt: '按数字选一档，或输小时数（12）、天数（2天）',
      options: REPAIR_CHOICES.map((x) => ({
        label: x.label,
        sub: `预计 ${new Date(c.now + x.hours * 3_600_000).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`,
        value: String(x.hours),
      })),
      placeholder: '12 或 2天',
    });
    if (v === null) return;
    const m = v.trim().match(/^(\d+(?:\.\d+)?)\s*(天|d)?$/i);
    if (!m) return no('输小时数（12）或天数（2天），或按数字选一档');
    const hours = Number(m[1]) * (m[2] ? 24 : 1);
    if (!(hours > 0) || hours > 365 * 24) return no('预计时间要比现在晚、一年以内');
    const expectedAt = new Date(c.now + hours * 3_600_000);
    const ok = await c.stateAct.run('maintenance', { reason: reason.trim(), expectedAt: expectedAt.toISOString(), expectedVersion: r.version }, `维修 ${r.code}：${reason.trim()}`);
    if (ok)
      say(
        `${roomName(r)}设为维修：${reason.trim()}`,
        `预计 ${expectedAt.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 修好；过了还没恢复会标红。修好以后选中它回车恢复使用`,
        r.key,
      );
  };

  /** 改房态（输 ft）：按现在的状态列能改成什么（照柚子的右键菜单） */
  /**
   * 改房态（输 ft，或在房间卡片上点右键）：能改成什么、要什么权限照柚子旧版房态的右键菜单（stateTargets，R-11）。
   * 右键（menu）的照旧版选了马上生效、说明写「右键设置房态」；输 ft 的标待清、恢复使用再问一句选填的说明（mark 里问）
   */
  const changeState = async (r: Room, mark: (r: Room, a: 'cleaned' | 'dirty' | 'restore', note?: string) => Promise<void>, menu = false) => {
    if (r.hotel) return r.hotel.stay ? no(`${roomName(r)}有客人在住`, '退房以后自动转待打扫') : c.hotelState(r, undefined, menu ? 'menu' : 'ask');
    // 店主 2026-12-11 追加第 1 条：有客人的技师房，钟都做完了随时能转待清（走退房，按规则结房费），不用等自动转待清
    if (r.status === 'in_use' && isServiceRoom(r) && !r.usage) return checkout(r, 'state');
    const targets = stateTargets(r);
    if (!targets.length) return no(`${roomName(r)}有客人在用，不能改房态`, '结束使用以后自动转待清');
    if (!c.can('room.housekeep')) return no(`改${roomName(r)}的房态要「客房打扫、维修」权限`);
    const v = await kit.askFor({
      title: `改房态 · ${roomName(r)}`,
      prompt: `现在${ROOM_STATUS_LABELS[r.status]}${menu ? '；选了马上生效' : ''}`,
      options: targets.map((t) => ({ label: t.label, value: t.key })),
    });
    if (v === 'maintenance') return maintenance(r);
    if (v === 'cleaned' || v === 'dirty' || v === 'restore') return mark(r, v, menu ? '右键设置房态' : undefined);
  };

  /** 在用的房间回车：先选客人，再列他能做的事（照 demo） */
  const guestMenu = async (r: Room) => {
    const g = await pickGuest(r, r.guests, '选一位客人');
    if (!g) return;
    const mine = openSessionsOf(r).filter((x) => x.g.visitId === g.visitId);
    const waiting = mine.filter((x) => x.s.status === 'waiting');
    const serving = mine.filter((x) => x.s.status === 'serving');
    const opts = [
      { label: '排技师', sub: `候排 ${g.pending ? g.pending.itemName : ''}：轮钟，或选一位（点钟）`, value: 'assign', on: !!g.pending && g.registrationId !== null },
      { label: '加项目', sub: '另一个项目', value: 'add', on: g.registrationId !== null },
      { label: '加钟', sub: '原项目再加一钟，或换别的项目；原技师接着做', value: 'extend', on: serving.length > 0 },
      { label: waiting.length ? '上钟（到房核对）' : '下钟', sub: '一般技师自己上下钟，忘了的在这里补', value: 'clock', on: mine.length > 0 },
      { label: '换技师', sub: limits?.swapTechMinutes ? `还没上钟的直接换；上钟 ${limits.swapTechMinutes} 分钟内能换` : '店里后台设的是不让换', value: 'swap', on: mine.length > 0 },
      { label: '换项目', sub: '时限照钟房规则', value: 'change', on: mine.length > 0 },
      { label: '退项目', sub: '不收费；超时要「超时退技师」权限', value: 'void', on: mine.length > 0 },
      { label: '排队的钟', sub: g.queued.map((q) => q.itemName).join('、') + '：现在就派或退掉', value: 'queued', on: g.queued.length > 0 },
      { label: '换房', sub: '整间一起换', value: 'move', on: true },
      // 8.3.57 FL5（房11）：休息大厅的床位，项目都做完了的离开床位（退房），之后床位转待清
      { label: '离开床位', sub: '退房：床位转待清', value: 'leave', on: r.kind === 'hall' && mine.length === 0 && g.queued.length === 0 },
      { label: '撤房（整间）', sub: `开房 ${limits?.revokeMinutes ?? 0} 分钟内、还没有钟下过`, value: 'revoke', on: revokeLeft(r) > 0 },
    ].filter((o) => o.on);
    const v = await kit.askFor({
      title: `手牌 ${g.tagCode} · ${roomName(r)}`,
      prompt:
        mine.map((x) => `${x.s.itemName}（${x.s.techNo} 号 · ${sessionSub(x.s)}）`).join('、') || (g.pending ? `${g.pending.itemName}（候排）` : g.kind === 'rest' ? '在床位上休息' : '项目都做完了'),
      options: opts.map(({ label, sub, value }) => ({ label, sub, value })),
    });
    const one = async (list: GuestSession[], title: string) => (list.length === 1 ? list[0]! : await pickSession(r, list, title));
    if (v === 'assign') return assign(r, g);
    if (v === 'add') return addItem(r, g);
    if (v === 'extend') return extend(r);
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
    else if (v === 'leave') await checkout(r);
  };

  /**
   * 8.3.57 FL5（房11）F8：休息大厅的空床位安排客人休息——不带项目，床位算在用、卡片上是这位客人；
   * 要做项目 F3 就地加（钟下了客人还在床位上），离开床位 F6（退房），之后床位转待清
   */
  const restBed = async (r: Room) => {
    if (r.spaceId === null) return;
    if (!(r.status === 'free' || r.status === 'booked')) return no(`${roomName(r)}现在${ROOM_STATUS_LABELS[r.status]}`, '空着的床位才能安排休息');
    const raw = await askTag(kit, { title: `安排休息 · ${roomName(r)}`, prompt: '刷手牌或输牌号：客人在这张床位上休息，要做项目再按 F3 加', placeholder: '手牌号' });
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
    say(`手牌 ${tagCode} 在 ${roomName(r)} 休息`, '床位算在用；要做项目按 F3 加，离开床位按 F6，之后床位转待清', r.key);
  };

  /** F8 同房加人：在用的技师房再登记一位（休息大厅不行，照柚子）；空闲的就是指定这间安排。休息大厅的空床位 F8 是安排休息（8.3.57 FL5） */
  const join = (r: Room) => {
    if (r.kind === 'hall' && isServiceRoom(r) && (r.status === 'free' || r.status === 'booked')) return void restBed(r);
    if (!isServiceRoom(r)) return no(`${roomName(r)}不是技师房`, '包房、客房不能同房加人');
    if (r.status === 'dirty' || r.status === 'maintenance') return no(`${roomName(r)}现在${ROOM_STATUS_LABELS[r.status]}`);
    if (r.kind === 'hall') return no('休息大厅的床位不能同房加人', '一个床位一位客人；空床位按 F8 安排休息');
    c.startJoin(r);
  };

  return { extend, assign, assignNext, addItem, swapTech, changeItem, voidItem, move, checkout, revoke, maintenance, changeState, guestMenu, join, revokeLeft, swapLeft, records };
}
