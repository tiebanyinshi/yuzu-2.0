/**
 * 房态新版（RoomDeskPage）的「这一单」：刷了手牌以后一步步定项目、房间、技师，回车派钟（或先开房候排）。
 * 8.3.23 从页面里拿出来（页面文件快到 1500 行的上限）；算法照柚子的登记框（room-center/RegisterDialog.tsx），后端还会再核一遍。
 * 正在安排时的 F 键：F2 选技师、F3 出单员、F4 档次、F5 过夜、F6 开始时间、F7 备注。
 * 8.3.23 照旧版登记框补的（docs/FRONTLINE_ROOMS.md 第 2.10 节）：选了双价项目问专业价 / 资深价（跟技师等级走时只派这一档的技师）、
 * 选填的备注（F7）、开始时间（F6）。
 */
import { useEffect, useMemo, useState } from 'react';
import type { PriceTier } from '@shared/catalog';
import type { BoardTechnician, ClockroomBoard } from '@shared/clockroom';
import { formatYuan } from '@shared/money';
import {
  arrangeRooms,
  asksOvernight,
  ROOM_START_LABELS,
  ROOM_STATUS_LABELS,
  type RoomCard as Room,
  type RoomCenterBoard,
  type RoomGuestLookup,
  type RoomSellerLookup,
  type RoomStartMode,
} from '@shared/room-center';
import { CALL_TYPE_LABELS, type CallType } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { api, errorMessage } from '../../lib/api';
import { serverNowMs } from '../../lib/serverClock';
import { formatTime } from '../../lib/utils';
import { stayLabel } from '../../components/GuestStay';
import { ROOM_WAIT_URL, useFrontdeskOp } from '../frontdesk/pending';
import { foundPosted, roomUrl } from './roomQueries';
import type { useAsk } from './deskKit';
import { START_AGO_CHOICES, startModeOf, startProblem, startText, startedAtOf } from './roomDeskMerge';
import {
  askNote,
  askTier,
  byTechNo,
  canDo,
  canHost,
  cantServe,
  dispatchable,
  dualTierOf,
  fitsItem,
  heldFor,
  isDual,
  priceFor,
  roomItemsFor,
  roomName,
  rotationQueue,
  techLabel,
  tierAsked,
  tierLabel,
  waitFound,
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
  /** 开始时间（8.3.23，照柚子旧版登记框；登记默认稍后上钟，照新版，店主 2026-12-03）：ago 是「已经开始了」的几分钟前 */
  start: RoomStartMode;
  ago: number;
  /** 登记的备注（选填，F7；照柚子旧版登记框，例如客人的偏好） */
  note: string;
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
  start: 'later',
  ago: 10,
  note: '',
});

export interface ArrangeCtx {
  kit: ReturnType<typeof useAsk>;
  board: RoomCenterBoard | undefined;
  rooms: Room[];
  sel: Room | null;
  techs: BoardTechnician[];
  clock: ClockroomBoard | undefined;
  catalogItems: readonly ServiceItem[];
  /** 出单员默认是自己（页面按登录名查好的） */
  seller: { data?: RoomSellerLookup; isError: boolean; error: unknown };
  staffName: string;
  now: number;
  say: (title: string, body: string | undefined, roomKey: string | null) => void;
  no: (title: string, body?: string) => void;
  bad: (title: string, body?: string) => void;
  fail: (title: string, e: unknown) => void;
  refresh: (board?: RoomCenterBoard | null) => void;
  /** 派完了：底部输入框清空 */
  cleared: () => void;
}

export function useArrange(c: ArrangeCtx) {
  const { kit, rooms, sel, techs, no } = c;
  const [order, setOrder] = useState<Order | null>(null);
  const rules = c.clock?.techRules;
  const zone = order?.guest.zone ?? null;
  const items = useMemo(() => roomItemsFor(c.catalogItems, zone), [c.catalogItems, zone]);
  const item = order?.itemId ? (items.find((i) => i.id === order.itemId) ?? null) : null;
  const room = order?.roomKey ? (rooms.find((r) => r.key === order.roomKey) ?? null) : null;
  /** 双价项目按选的那一档派技师（照柚子登记框：价格跟技师等级时只列这一档的技师） */
  const dualTier = dualTierOf(item, order?.tier ?? null);
  const queue = useMemo(() => rotationQueue(techs, item, rules, dualTier), [techs, item, rules, dualTier]);
  const named = order?.techId ? (techs.find((t) => t.id === order.techId) ?? null) : null;
  const tech = order?.awaitTech ? null : (named ?? queue[0] ?? null);
  const price = item ? priceFor(item, tech, rules, order?.tier ?? null) : null;
  /** 出单员：默认是自己，F3 改（业绩记在出单员名下） */
  const sellerNow = order?.seller ?? c.seller.data ?? null;
  const askNight = !!room && asksOvernight(room.kind, room.businessType);
  const op = useFrontdeskOp<RoomCenterBoard | true>({ type: 'bill_post', visitId: order?.guest.visitId ?? null, staffName: c.staffName, pick: foundPosted });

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
  /** 没有能做这个项目的空房：问要不要排队等房（1206-05）；排进去以后房间空出来按排队先后留给这位客人，页面上方提醒 */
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
      options: [{ label: '排队等房', sub: '房间空出来按排队先后留给这位客人，页面上方提醒你去安排；技师照旧到时候派', value: 'wait' }],
    });
    if (v !== 'wait') return;
    const board = await waitOp.submit((key) => ({
      url: ROOM_WAIT_URL,
      body: { clientKey: key, visitId: cur.guest.visitId, itemId: it.id, tier: cur.tier },
      tagCodes: [cur.guest.tagCode],
      summary: `排队等房 · ${it.name}`,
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
  };

  /** 选房间（就地问）：只列项目能做的空房（1206-05：项目配了可用房型、房间的只列这些）；留给这位客人的排第一，再是选中的那间，其余按房号 */
  const pickRoom = async (cur: Order) => {
    const it = items.find((i) => i.id === cur.itemId) ?? null;
    const waits = c.board?.waits;
    const mine = (r: Room) => heldFor(waits, r)?.visitId === cur.guest.visitId;
    const usable = (r: Room) => canHost(r) && fitsItem(it, r) && (!heldFor(waits, r) || mine(r));
    const free = arrangeRooms(rooms.filter(usable), { order: 'asc', overnightOnly: false });
    const first = free.find(mine) ?? (sel && usable(sel) ? sel : null);
    const list = first ? [first, ...free.filter((r) => r.key !== first.key)] : free;
    if (!list.length) return offerWait(cur, it);
    const v = await kit.askFor({
      title: `选房间${it ? ` · ${it.name}` : ''}`,
      prompt: '输入序号或房号后回车；直接回车用第一间',
      confirmDigit: true,
      options: list.slice(0, 9).map((r, i) => ({
        label: roomName(r),
        sub: [
          i === 0 ? (mine(r) ? '留给这位客人（排队等到的）' : sel?.key === r.key ? '选中的这间（推荐）' : '按房号第一间（推荐）') : '',
          r.businessType,
          r.capacity ? `${r.capacity} 人间` : '',
          ROOM_STATUS_LABELS[r.status],
        ]
          .filter(Boolean)
          .join(' · '),
        value: r.key,
      })),
      placeholder: '房号',
    });
    if (!v) return;
    const typed = rooms.find((r) => r.key === v) ?? rooms.find((r) => r.code.toUpperCase() === v.trim().toUpperCase());
    if (!typed) return no(`没有房间「${v}」`);
    if (!canHost(typed)) return no(`${roomName(typed)}现在是「${ROOM_STATUS_LABELS[typed.status]}」，不能安排`, typed.status === 'dirty' ? '先清洁完成再用' : '换一间空着的技师房或床位');
    if (it && !fitsItem(it, typed)) return no(`「${it.name}」不在${roomName(typed)}做`, '这个项目配了能在哪些房间做（后台「价目与套餐 → 消费项目」）；换一间列出来的');
    const h = heldFor(waits, typed);
    if (h && h.visitId !== cur.guest.visitId) return no(`${roomName(typed)} 留给了排队等房的手牌 ${h.tagCode}`, '先给这位客人安排，或在页面上方「排队等房」里取消');
    setOrder((o) => (o ? { ...o, roomKey: typed.key } : o));
  };

  /** 敲了（对上了）一个项目：双价的先问专业价 / 资深价（照柚子登记框），还没定房间的接着问房间 */
  const pickItem = async (i: ServiceItem) => {
    if (!order) return no('先刷手牌，再敲项目', `「${i.name}」要先知道是哪位客人做`);
    let tier: PriceTier | null = null;
    if (tierAsked(i, rules)) {
      tier = await askTier(kit, i, `手牌 ${order.guest.tagCode} · ${i.name}`);
      if (tier === null) return;
    }
    const next: Order = { ...order, itemId: i.id, tier, techId: null, call: 'rotation', skipReason: null, awaitTech: false };
    // 先选中的房间做不了这个项目、或留给了别人（1206-05）：放开房间，接着问能做的
    const pre = next.roomKey && !next.join ? rooms.find((r) => r.key === next.roomKey) : null;
    const held = pre ? heldFor(c.board?.waits, pre) : null;
    if (pre && (!fitsItem(i, pre) || (held && held.visitId !== order.guest.visitId))) next.roomKey = null;
    setOrder(next);
    if (!next.roomKey) await pickRoom(next);
  };

  /** 定了一位技师：排第一的就是轮钟；点名的就是点钟；轮钟不派排第一的，问是客人点名还是轮钟改派（照柚子：改派写原因、记「跳过」） */
  const chooseTech = async (techId: number, direct: boolean) => {
    const t = techs.find((x) => x.id === techId);
    if (!order || !t) return;
    const why = cantServe(t, item, rules, dualTier);
    if (why) return no(`${t.techNo} 号${why}`);
    if (direct || !queue[0] || queue[0].id === t.id || t.busy) {
      // 敲 #工号 是点钟；在钟上的只能点钟（要等钟）
      const call: CallType = queue[0]?.id === t.id && !direct ? 'rotation' : 'designated';
      return setOrder({ ...order, techId: t.id, call, skipReason: null, awaitTech: false });
    }
    const how = await kit.askFor({
      title: `${techLabel(t)} · 算点钟还是轮钟`,
      prompt: `轮钟现在轮到 ${techLabel(queue[0])}。客人点名要他，还是轮钟改派给他？`,
      options: [
        { label: '客人点名（点钟）', sub: '记点钟，按点钟算提成', value: 'designated' },
        { label: '轮钟改派', sub: c.clock?.rules.skipNeedsReason ? '记轮钟，要写改派原因；跳过的技师记进钟房日志' : '记轮钟；跳过的技师记进钟房日志', value: 'rotation' },
      ],
    });
    if (how === 'designated') return setOrder({ ...order, techId: t.id, call: 'designated', skipReason: null, awaitTech: false });
    if (how !== 'rotation') return;
    const reason = await kit.askFor({ title: `轮钟改派 · ${techLabel(t)}`, prompt: `为什么不派 ${techLabel(queue[0])}？至少 2 个字`, placeholder: '改派原因' });
    if (reason === null) return;
    if (c.clock?.rules.skipNeedsReason && reason.trim().length < 2) return c.bad('写一下原因，至少 2 个字');
    setOrder({ ...order, techId: t.id, call: 'rotation', skipReason: reason.trim() || null, awaitTech: false });
  };
  /** F3 改出单员：输工号（或系统账号的登录名），柚子核对是谁 */
  const pickSeller = async () => {
    if (!order) return;
    const v = await kit.askFor({ title: '出单员', prompt: `输出单员的工号（现在是 ${sellerNow ? `${sellerNow.no} ${sellerNow.name}` : '没有'}；业绩记在出单员名下）`, placeholder: '工号' });
    if (!v?.trim()) return;
    try {
      const got = await api.get<RoomSellerLookup>(`/api/room-center/seller?no=${encodeURIComponent(v.trim())}`);
      setOrder((o) => (o ? { ...o, seller: got } : o));
      no(`出单员改成 ${got.no} ${got.name}`);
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
  /** F6 开始时间（8.3.23，照柚子旧版登记框）：稍后上钟 / 现在开始 / 已经开始了（几分钟前）；到房核对开着、候排的一律稍后上钟 */
  const pickStart = async () => {
    if (!order) return;
    if (c.board?.tagCheck) return no('店里开了到房核对，开始时间不另选', '技师到房与客人当面核对手牌（技师自己填牌号）后开始计时');
    if (order.awaitTech) return no('开房候排的稍后开始', '补排技师、技师到房以后才开始计时');
    const v = await kit.askFor({
      title: '开始时间',
      prompt: `现在是「${ROOM_START_LABELS[order.start]}」`,
      options: [
        { label: ROOM_START_LABELS.later, sub: '先占房、挂账、派钟；技师到了选中这间按 F5 上钟', value: 'later' },
        { label: ROOM_START_LABELS.now, sub: '派钟同时开始计时（技师在钟上的等下钟以后）', value: 'now' },
        { label: ROOM_START_LABELS.at, sub: '补记：选几分钟前开始的', value: 'at' },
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
  /** F7 备注（8.3.23，照柚子旧版登记框的选填备注）：记在这次登记上，房间详情里写「备注：……」 */
  const pickNote = async () => {
    if (!order) return;
    const v = await askNote(kit, `备注 · 手牌 ${order.guest.tagCode}`, `例如客人的偏好${order.note ? `（现在：${order.note}）` : ''}`);
    if (v === null) return;
    setOrder((o) => (o ? { ...o, note: v } : o));
    no(v ? `备注：${v}` : '不写备注', '再按 F7 能改');
  };
  /** F2 选技师：第一项是轮钟，下面列能派的技师和此刻的状态 */
  const pickTech = async () => {
    if (!order) return;
    if (!item) return no('先定项目，再选技师');
    const list = techs.filter((t) => dispatchable(t) && canDo(item, rules, dualTier)(t)).sort(byTechNo);
    if (!list.length) return no(techs.some(dispatchable) ? `在牌上的技师没有会做「${item.name}」的` : '现在没有在牌上的技师', '上牌在钟房；能做的项目、等级在技师名册里改');
    const v = await kit.askFor({
      title: `选技师 · ${item.name}`,
      prompt: '按数字键选，或直接敲 #工号；「轮钟」是按排位自动定',
      options: [
        { label: '轮钟', sub: queue[0] ? `轮到 ${techLabel(queue[0])}` : '现在没有空闲、会做的', value: 'rotation' },
        ...list.slice(0, 8).map((t) => ({
          label: techLabel(t),
          sub: t.busy ? (t.busy.status === 'serving' ? '在钟上，点钟要等钟' : '派了还没到房，点钟要等钟') : t.state === 'rest' ? '暂离' : '空闲',
          value: String(t.id),
        })),
      ],
      placeholder: '#工号',
    });
    if (v === null) return;
    if (v === 'rotation') return setOrder({ ...order, techId: null, call: 'rotation', skipReason: null, awaitTech: false });
    const t = list.find((x) => String(x.id) === v) ?? techs.find((x) => x.techNo.toUpperCase() === v.replace(/^[#＃jJ]/, '').toUpperCase());
    if (!t) return no(`没有 ${v.replace(/^[#＃jJ]/, '')} 号技师`);
    await chooseTech(t.id, /^[#＃jJ]/.test(v));
  };

  /** 派钟（或先开房候排）：项目挂到手牌、房间占住、通知技师到房；技师到房核对手牌以后才开始计时 */
  const dispatch = async () => {
    if (!order || !item || !room || !price || price.unit === null) return;
    if (!sellerNow) return c.bad('出单员的工号没核对上', c.seller.isError ? errorMessage(c.seller.error) : '稍等一下再按回车');
    const where = roomName(room);
    const waiting = order.awaitTech;
    if (!waiting && !tech) return;
    const start = startModeOf(order.start, { tagCheck: !!c.board?.tagCheck, awaitTech: waiting });
    const late = startProblem(start, waiting ? null : tech);
    if (late) return c.bad(late, '换一位空闲的技师，或按 F6 换开始时间');
    const done = await op.submit((key) => ({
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
        sellerNo: sellerNow.no,
        overnight: askNight && order.overnight,
        note: order.note,
        start,
        startedAt: startedAtOf(start, order.ago, serverNowMs()),
        join: order.join,
        expectedTotal: Math.max(1, price.unit!),
      },
      tagCodes: [order.guest.tagCode],
      summary: `房态登记 ${where}：${item.name}（${waiting ? '暂不指定技师 · 候排' : `${techLabel(tech!)} · ${CALL_TYPE_LABELS[order.call]}`}，出单员 ${sellerNow.no}）${askNight && order.overnight ? '（过夜）' : ''}${start === 'later' ? '' : `（${ROOM_START_LABELS[start]}）`}`,
      amount: waiting ? null : price.unit,
    }));
    if (!done) return;
    c.refresh(done === true ? null : done);
    setOrder(null);
    c.cleared();
    if (waiting) c.say(`${where}开房候排：手牌 ${order.guest.tagCode} · ${item.name}`, '还没挂账、没派钟；有空闲技师时选中这间回车或按 F9 排技师', room.key);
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
        }`,
        room.key,
      );
  };

  /** 回车（输入框空着）：往下走一步——还差项目、房间、技师的先补上，都齐了派钟 */
  const step = async () => {
    if (!order) return;
    if (waitOp.pending) return waitPendingHint(order.guest.tagCode);
    if (!item) return no('敲项目名或首字母，回车', `手牌 ${order.guest.tagCode} 要做什么项目？`);
    if (!room) return pickRoom(order);
    if (!tech && !order.awaitTech) {
      if (!rules) return no('技师排位还没取到', '稍等一下再按回车');
      const v = await kit.askFor({
        title: `${item.name}现在没有空闲技师`,
        prompt: `${roomName(room)}空着：可以先开房候排，有技师了再排（还没挂账、不派钟）；客人点名的话敲 #工号（在钟上的要等钟）`,
        options: [{ label: '先开房候排', sub: `占住 ${roomName(room)}，有空闲技师时按 F9 排`, value: 'await' }],
      });
      if (v === 'await') setOrder({ ...order, techId: null, call: 'rotation', skipReason: null, awaitTech: true });
      return;
    }
    return dispatch();
  };
  /** Esc：一步一步退回这一单（技师 → 房间 → 项目 → 手牌） */
  const back = () => {
    if (!order) return;
    if (order.techId || order.awaitTech) setOrder({ ...order, techId: null, call: 'rotation', skipReason: null, awaitTech: false });
    else if (order.roomKey) setOrder({ ...order, roomKey: null });
    else if (order.itemId) setOrder({ ...order, itemId: null });
    else {
      setOrder(null);
      no('已取消这一单，没有安排', `手牌 ${order.guest.tagCode}`);
    }
  };
  /** 正在安排时按的 F 键 */
  const fkey = (key: string) => {
    if (key === 'F2') return void pickTech();
    if (key === 'F3') return void pickSeller();
    if (key === 'F4') return turnTier();
    if (key === 'F5') return turnNight();
    if (key === 'F6') return void pickStart();
    if (key === 'F7') return void pickNote();
    no('正在安排项目', 'F2 选技师 / 改点钟，F3 出单员，F4 档次，F5 过夜，F6 开始时间，F7 备注，Enter 确认，Esc 退回');
  };

  const need = !order ? null : !item ? '项目' : !room ? '房间' : !tech && !order.awaitTech ? '技师' : null;
  const mainText = !order
    ? ''
    : !item
      ? '还差项目'
      : !room
        ? '还差房间'
        : order.awaitTech
          ? `开房候排 · ${roomName(room)} · 有技师了再排`
          : !tech
            ? '还差技师'
            : `派钟 · 通知 ${tech.techNo} 号到 ${roomName(room)} · ${price?.unit !== null && price ? formatYuan(price.unit) : ''}`;
  const startRules = { tagCheck: !!c.board?.tagCheck, awaitTech: !!order?.awaitTech };
  /** 右边「这一单」的几行 */
  const rows = !order
    ? []
    : [
        {
          k: '手牌',
          v: `${order.guest.tagCode} · ${order.guest.guest}${order.guest.zone === 'female' ? ' · 女' : order.guest.zone === 'male' ? ' · 男' : ''}${order.guest.memberGradeLabel ? ` · ${order.guest.memberGradeLabel}` : ''}`,
          ok: true,
        },
        // 1205-13：滴手牌看得到入场时间与在场时长
        ...(order.guest.checkedInAt ? [{ k: '入场', v: `${formatTime(order.guest.checkedInAt)} · 在场 ${stayLabel(order.guest.checkedInAt, serverNowMs())}`, ok: true }] : []),
        { k: '项目', v: item ? `${item.name} · ${item.durationMinutes ?? '—'} 分钟${price?.unit != null ? ` · ${formatYuan(price.unit)}` : ''}` : '还没定：敲项目名或首字母', ok: !!item },
        { k: '房间', v: room ? `${roomName(room)}${room.capacity ? ` · ${room.capacity} 人间` : ''}` : '还没定：回车选，或敲房号', ok: !!room },
        {
          k: '技师',
          v: order.awaitTech
            ? '先开房候排，有空闲技师时再排（F9）'
            : tech
              ? `${techLabel(tech)} · ${CALL_TYPE_LABELS[order.call]}${order.skipReason ? `（改派：${order.skipReason}）` : ''}${tech.busy ? '（在钟上，要等钟）' : ''}`
              : item
                ? '没有空闲、会做的：回车先开房候排，或敲 #工号点钟'
                : '定了项目再定',
          ok: (!!tech || order.awaitTech) && !!item,
        },
        {
          k: '出单',
          v: sellerNow
            ? `${sellerNow.no} ${sellerNow.name}${order.seller ? '' : '（自己）'}${price && item && item.prices.length > 1 ? ` · ${tierLabel(item, price.tier)}` : ''}${askNight ? ` · ${order.overnight ? '过夜' : '不过夜'}` : ''}`
            : c.seller.isError
              ? '工号没核对上：按 F3 填出单员'
              : '核对中…',
          ok: !!sellerNow,
        },
        {
          k: '开始',
          v: `${startText(order.start, order.ago, c.now, startRules)}${startProblem(startModeOf(order.start, startRules), tech) ? `（${tech?.techNo} 号在钟上，不能补记：按 F6 换）` : ''}`,
          ok: true,
        },
        { k: '备注', v: order.note || '没写（选填：F7 写，例如客人的偏好）', ok: true },
      ];

  return { order, setOrder, item, op, waitOp, sellerNow, rows, need, mainText, pickItem, chooseTech, pickTech, step, back, fkey };
}
