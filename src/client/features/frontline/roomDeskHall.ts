/**
 * 前端线第二波：柚子的「休息大厅开单」搬进新房态（需求方 2026-12-01 第 9 条选 A：现在就搬，批量安排等主线）。
 * 规矩照旧版 HallOrderDialog（福田店 FT-16）：一行一张大厅床位，填手牌、项目（双价项目选档次）、技师（不点名按轮钟，前面几行派过的跳过）；
 * 全部填完一起提交，逐行各自成单（每行一次房态登记：挂账 + 派钟 + 占床位），没成的那一行写明原因，后面的可以接着提交。
 * 操作方式照 demo：输 dt 回车，右下就地一步步问，不弹窗。
 */
import { tierPrice, type PriceTier } from '@shared/catalog';
import type { BoardTechnician, ClockroomBoard } from '@shared/clockroom';
import { normalizeTagCode } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import { matchesQuery, normalizeQuery } from '@shared/pinyin-initials';
import { arrangeRooms, type RoomCard as Room, type RoomCenterBoard, type RoomGuestBooking, type RoomGuestLookup, type RoomSellerLookup } from '@shared/room-center';
import { bookingCallType, TECH_BOOKING_TYPE_LABELS } from '@shared/tech-bookings';
import { CALL_TYPE_LABELS, type CallType } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { api, errorMessage } from '../../lib/api';
import type { useFrontdeskOp } from '../frontdesk/pending';
import { claimDesk } from '../../lib/deskPresence';
import { guestBusyText, planTitle } from './guestPlan';
import { roomUrl } from './roomQueries';
import type { RoomHolds } from './roomDeskHolds';
import {
  askTag,
  askTier,
  byTechNo,
  canDo,
  canHostByHand,
  cantServe,
  dispatchable,
  isDual,
  isServiceRoom,
  itemsForRoom,
  notFitText,
  priceFor,
  rotationQueue,
  roomName,
  techLabel,
  techPick,
  tierAsked,
  tierLabel,
  type RoomTalk,
} from './roomDeskModel';

export interface HallCtx extends Omit<RoomTalk, 'fail'> {
  /** 先占住（防并发 BK19）：填好的床位替自己占着 */
  holds: RoomHolds;
  board: RoomCenterBoard | undefined;
  clock: ClockroomBoard | undefined;
  itemsFor: (zone: RoomGuestLookup['zone'] | null) => ServiceItem[];
  seller: RoomSellerLookup | null;
  /** 记账动作的操作编号（bill_post，按客人认「结果待确认」）；逐行复用，一行没定下来就停 */
  bill: ReturnType<typeof useFrontdeskOp<RoomCenterBoard | true>>;
  refresh: (board: RoomCenterBoard | null) => void;
}

type Row = {
  bed: Room;
  guest: RoomGuestLookup;
  item: ServiceItem;
  tech: BoardTechnician;
  call: CallType;
  unit: number;
  sendTier: PriceTier | undefined;
  bookingId?: number;
};

const isLobbyBed = (r: Room) => r.kind === 'hall' && isServiceRoom(r);
const zoneOf = (r: Room) => r.hallZone?.name ?? '没分区';
const rowText = (r: Row, i: number) => `${i + 1}. ${roomName(r.bed)} 手牌 ${r.guest.tagCode} · ${r.item.name} · ${techLabel(r.tech)}（${CALL_TYPE_LABELS[r.call]}）· ${formatYuan(r.unit)}`;

/** 输 dt：大厅开单 */
export async function hallOrder(c: HallCtx, preferBed: Room | null) {
  // 填好的床位先占着（防并发 BK19），做完、不要了都放开
  const beds = c.holds.keep();
  const hands = c.holds.tech.keep();
  // 正在给这几位客人安排项目（BK30）：别处看得到
  let plan = () => {};
  const planning = (visitIds: number[]) => {
    const before = plan;
    plan = visitIds.length ? claimDesk({ action: 'plan', visitIds }) : () => {};
    before();
  };
  try {
    await fillHall(c, preferBed, beds, hands, planning);
  } finally {
    beds.only([]);
    hands.only([]);
    plan();
  }
}

async function fillHall(c: HallCtx, preferBed: Room | null, beds: ReturnType<RoomHolds['keep']>, hands: ReturnType<RoomHolds['tech']['keep']>, planning: (visitIds: number[]) => void) {
  const { kit, no } = c;
  const rooms = c.board?.rooms ?? [];
  if (!rooms.some(isLobbyBed)) return no('这家店没有休息大厅床位', '大厅开单只给休息大厅的床位用；技师房刷手牌安排');
  const rules = c.clock?.techRules;
  const techs = c.clock?.technicians ?? [];
  if (!c.clock || !rules) return no('技师排位还没取到', '稍等一下再输 dt');
  if (!c.seller) return no('出单员的工号没核对上', '稍等一下再输 dt');
  const rows: Row[] = [];

  const pickBed = async (): Promise<Room | 'menu' | null> => {
    const free = arrangeRooms(
      rooms.filter((r) => isLobbyBed(r) && canHostByHand(r) && !c.holds.busy(r) && !rows.some((x) => x.bed.key === r.key)),
      { order: 'asc', overnightOnly: false },
    );
    const list = preferBed && free.some((r) => r.key === preferBed.key) ? [preferBed, ...free.filter((r) => r.key !== preferBed.key)] : free;
    if (!list.length) {
      no(rows.length ? '大厅没有别的空床位了' : '现在没有空着的大厅床位', rows.length ? '把已经填的提交了' : '技师下钟床位就空出来');
      return rows.length ? 'menu' : null;
    }
    const v = await kit.askFor({
      title: `大厅开单 · 第 ${rows.length + 1} 行 · 选床位`,
      prompt: `一行一张床位，提交后各自成单。回车用第一张，也可以敲床位号${rows.length ? `；Esc 回到已填的 ${rows.length} 行` : ''}`,
      options: list.slice(0, 9).map((r) => ({ label: roomName(r), sub: zoneOf(r), value: r.key })),
      placeholder: '床位号',
    });
    if (v === null) return rows.length ? 'menu' : null;
    const bed = list.find((r) => r.key === v) ?? rooms.find((r) => isLobbyBed(r) && r.code.toUpperCase() === v.trim().toUpperCase());
    if (!bed) {
      no(`没有大厅床位「${v}」`);
      return pickBed();
    }
    if (!canHostByHand(bed) || rows.some((x) => x.bed.key === bed.key)) {
      no(`${roomName(bed)}${rows.some((x) => x.bed.key === bed.key) ? '前面一行选过了' : '现在不空'}`, '换一张');
      return pickBed();
    }
    return (await beds.add(bed)) ? bed : pickBed();
  };

  const pickGuest = async (bed: Room): Promise<RoomGuestLookup | null> => {
    // 滴卡填进来（RoomDeskPage 的认刷卡）；前面几行用过的手牌再滴不读，提示「本次已刷」
    const v = await askTag(
      kit,
      { title: `第 ${rows.length + 1} 行 · ${roomName(bed)} · 刷手牌`, prompt: '刷手牌，或敲手牌号回车', placeholder: '手牌号' },
      rows.map((x) => x.guest.tagCode),
    );
    if (v === null || !v.trim()) return null;
    let g: RoomGuestLookup;
    try {
      g = await api.get<RoomGuestLookup>(`/api/room-center/guest?tag=${encodeURIComponent(normalizeTagCode(v))}`);
    } catch (e) {
      no(`手牌 ${normalizeTagCode(v)}`, errorMessage(e));
      return pickGuest(bed);
    }
    if (g.registeredIn) {
      no(`手牌 ${g.tagCode} 已经在 ${g.registeredIn}`, '同一位客人同时只登记在一个地方；换一张手牌');
      return pickGuest(bed);
    }
    if (rows.some((x) => x.guest.visitId === g.visitId)) {
      no(`手牌 ${g.tagCode} 前面一行填过了`, '一张手牌一张床位');
      return pickGuest(bed);
    }
    const busy = guestBusyText(g.visitId);
    if (busy) {
      const go = await kit.askFor({
        title: planTitle(g),
        prompt: busy,
        options: [
          { label: '先不安排', sub: '换一张手牌', value: 'no' },
          { label: '照样安排', sub: '跟那边说好了', value: 'yes' },
        ],
      });
      if (go !== 'yes') return pickGuest(bed);
    }
    planning([...rows.map((x) => x.guest.visitId), g.visitId]);
    return g;
  };

  const pickItem = async (bed: Room, g: RoomGuestLookup): Promise<ServiceItem | null> => {
    // 店主 2026-12-15 需求 4：休息大厅只做大堂的局部项目这类——床位的房型不做的项目不列
    const all = itemsForRoom(c.itemsFor(g.zone), bed);
    if (!all.length) {
      no(`${roomName(bed)}没有能做的项目`, '床位能做哪几类项目在后台「房间 → 房型与房价」里配');
      return null;
    }
    const v = await kit.askFor({
      title: `${roomName(bed)} · 手牌 ${g.tagCode} · 做什么`,
      prompt: '按数字键选，或敲项目名、首字母',
      options: all.slice(0, 9).map((i) => ({ label: i.name, sub: `${i.durationMinutes ?? '—'} 分钟 · ${formatYuan(i.price)}`, value: String(i.id) })),
      placeholder: '项目',
    });
    if (v === null) return null;
    const hit = all.find((i) => String(i.id) === v) ?? all.find((i) => matchesQuery(normalizeQuery(v), [i.name, i.catalogCode ?? '']));
    if (!hit) {
      const other = c.itemsFor(g.zone).find((i) => matchesQuery(normalizeQuery(v), [i.name, i.catalogCode ?? '']));
      no(other ? notFitText(other, bed) : `没有项目「${v}」`, g.zone ? '只列这位客人能做的项目' : undefined);
      return pickItem(bed, g);
    }
    return hit;
  };

  /** 双价项目、或价格不跟技师等级的多档项目：问做哪一档（照柚子大厅开单；问法同登记、加项目，R-9） */
  const pickTier = async (item: ServiceItem): Promise<PriceTier | null | 'cancel'> => (tierAsked(item, rules) ? ((await askTier(kit, item, item.name)) ?? 'cancel') : null);

  const pickTech = async (item: ServiceItem, tier: PriceTier | null, booking: RoomGuestBooking | null = null): Promise<{ tech: BoardTechnician; call: CallType } | null> => {
    const dualTier = isDual(item) ? (tier ?? 'professional') : null;
    const used = new Set(rows.map((r) => r.tech.id));
    const queue = rotationQueue(techs, item, rules, dualTier).filter((t) => !used.has(t.id));
    const booked = booking?.technicianId ? (techs.find((t) => t.id === booking.technicianId && dispatchable(t) && !used.has(t.id) && canDo(item, rules, dualTier)(t)) ?? null) : null;
    const list = techs.filter((t) => dispatchable(t) && !used.has(t.id) && t.id !== booked?.id && canDo(item, rules, dualTier)(t)).sort(byTechNo);
    const bookedCall = booked && booking ? bookingCallType(booking.bookingType, booking.technicianId, booked.id) : null;
    const v = await kit.askFor({
      title: `${item.name} · 派给谁`,
      prompt: '回车按轮钟（前面几行派过的跳过）；客人点名敲 #工号',
      options: [
        ...(booked && bookedCall ? [{ label: `预约的 ${techPick(booked)}`, sub: `记${CALL_TYPE_LABELS[bookedCall]}`, value: 'booked' }] : []),
        { label: '轮钟', sub: queue[0] ? `轮到 ${techPick(queue[0])}` : '现在没有空闲、会做的', value: 'rotation' },
        ...list.slice(0, booked ? 7 : 8).map((t) => ({
          label: techPick(t),
          sub: c.holds.tech.text(t.id) ?? (t.busy ? (t.busy.status === 'serving' ? '在钟上，点钟要等钟' : '派了还没到房，点钟要等钟') : t.state === 'rest' ? '暂离' : '空闲'),
          value: String(t.id),
        })),
      ],
      placeholder: '#工号',
    });
    if (v === null) return null;
    if (v === 'booked' && booked && bookedCall) return { tech: booked, call: bookedCall };
    if (v === 'rotation') {
      if (queue[0]) return { tech: queue[0], call: 'rotation' };
      no(`${item.name}现在没有空闲、会做的技师`, '客人点名的话敲 #工号；大厅开单不能候排');
      return pickTech(item, tier, booking);
    }
    const no_ = v.replace(/^[#＃jJ]/, '').toUpperCase();
    const t = list.find((x) => String(x.id) === v) ?? techs.find((x) => x.techNo.toUpperCase() === no_);
    if (!t) {
      no(`没有 ${no_} 号技师`);
      return pickTech(item, tier, booking);
    }
    if (used.has(t.id)) {
      no(`${techLabel(t)}前面一行派过了`, '一位技师一张床位');
      return pickTech(item, tier, booking);
    }
    const why = !dispatchable(t) ? '不在牌上' : cantServe(t, item, rules, dualTier);
    if (why) {
      no(`${t.techNo} 号${why}`);
      return pickTech(item, tier, booking);
    }
    // 命中预约原固定技师自动按规则判定；否则在大厅开单（具备钟房派钟权限）里选非队首时支持选点钟或扩钟
    if (booking && booking.technicianId === t.id) return { tech: t, call: bookingCallType(booking.bookingType, booking.technicianId, t.id) };
    if (queue[0]?.id === t.id && !/^[#＃jJ]/.test(v)) return { tech: t, call: 'rotation' };
    const how = await kit.askFor({
      title: `${techLabel(t)} · 算点钟还是扩钟`,
      prompt: '大厅开单默认点钟；需要记扩钟选第二项（结账后到「扩钟提成」页确认）',
      options: [
        { label: '点钟（默认）', sub: '客人点名', value: 'designated' },
        { label: '扩钟', sub: '记扩钟（结账后确认）', value: 'call' },
      ],
    });
    if (how !== 'designated' && how !== 'call') return null;
    // 防并发 BK25：正忙的先说前面还有几位；别处点名在排他的先问
    if (t.busy && how === 'designated' && !(await c.holds.tech.waitOk(t))) return pickTech(item, tier, booking);
    return (await hands.add(t)) ? { tech: t, call: how } : pickTech(item, tier, booking);
  };

  /** 若客人有待派钟的技师预约，询问是否一键按预约开单（自动带项目、固定技师与扩钟标记） */
  const pickBooking = async (bed: Room, g: RoomGuestLookup): Promise<RoomGuestBooking | null | 'cancel'> => {
    const usedBookings = new Set(rows.flatMap((r) => (r.bookingId ? [r.bookingId] : [])));
    const list = (g.pendingBookings ?? []).filter((b) => !usedBookings.has(b.id));
    if (!list.length) return null;
    const v = await kit.askFor({
      title: `大厅开单 · 手牌 ${g.tagCode} 有技师预约`,
      prompt: `${roomName(bed)}：可直接按预约开单，或点「手动另选」`,
      options: [
        ...list.map((b) => ({
          label: `按预约 ${b.bookingNo}（${TECH_BOOKING_TYPE_LABELS[b.bookingType]}${b.defaultCallType === 'call' ? ' · 记扩钟' : ''}）`,
          sub: `${b.itemName ?? '未定项目'}${b.techNo ? ` · ${b.techNo} 号 ${b.techName ?? ''}` : ''}`,
          value: String(b.id),
        })),
        { label: '手动另选项目与技师', sub: '不关联预约单', value: 'manual' },
      ],
    });
    if (v === null) return 'cancel';
    if (v === 'manual') return null;
    return list.find((b) => String(b.id) === v) ?? null;
  };

  /** 填一行；Esc 中途退回已填的行 */
  const addRow = async (): Promise<'menu' | null | 'ok'> => {
    const bed = await pickBed();
    if (bed === null || bed === 'menu') return bed;
    const g = await pickGuest(bed);
    if (!g) return rows.length ? 'menu' : null;
    const booking = await pickBooking(bed, g);
    if (booking === 'cancel') return rows.length ? 'menu' : null;
    const bookedItem = booking?.itemId ? (itemsForRoom(c.itemsFor(g.zone), bed).find((i) => i.id === booking.itemId) ?? null) : null;
    const item = bookedItem ?? (await pickItem(bed, g));
    if (!item) return rows.length ? 'menu' : null;
    const bookedTier = booking?.itemTier && item.prices.some((x) => x.tier === booking.itemTier) ? booking.itemTier : null;
    const tier = bookedItem && bookedTier ? bookedTier : await pickTier(item);
    if (tier === 'cancel') return rows.length ? 'menu' : null;
    const who = await pickTech(item, tier, booking);
    if (!who) return rows.length ? 'menu' : null;
    const p = priceFor(item, who.tech, rules, tier);
    if (p.unit === null || tierPrice(item.prices, p.tier) === null) {
      no(`${item.name}没有${tierLabel(item, p.tier)}的价格`, '这一行没加上');
      return rows.length ? 'menu' : null;
    }
    rows.push({ bed, guest: g, item, tech: who.tech, call: who.call, unit: p.unit, sendTier: p.sendTier, ...(booking ? { bookingId: booking.id } : {}) });
    return 'ok';
  };

  /** 逐行提交：一行没成就停，说清是哪一行；成了的不重提 */
  const submitAll = async () => {
    const seller = c.seller!;
    const done: Row[] = [];
    let last: RoomCenterBoard | null = null;
    while (rows.length) {
      const r = rows[0]!;
      const res = await c.bill.submit((key) => ({
        url: roomUrl(r.bed.spaceId!, 'register'),
        body: {
          clientKey: key,
          tagCode: r.guest.tagCode,
          itemId: r.item.id,
          tier: r.sendTier,
          quantity: 1,
          technicianId: r.tech.id,
          callType: r.call,
          sellerNo: seller.no,
          note: '',
          // 8.2.37：到房核对开着时，技师到床位核对手牌后才开始计时（同柚子大厅开单）
          start: c.board?.tagCheck ? 'later' : 'now',
          expectedTotal: r.unit,
          ...(r.bookingId ? { bookingId: r.bookingId } : {}),
        },
        tagCodes: [r.guest.tagCode],
        visitIds: [r.guest.visitId],
        summary: `大厅开单 ${roomName(r.bed)}：手牌 ${r.guest.tagCode} · ${r.item.name}（${techLabel(r.tech)} · ${CALL_TYPE_LABELS[r.call]}，出单员 ${seller.no}）`,
        amount: r.unit,
      }));
      if (!res) break;
      if (res !== true) last = res;
      done.push(rows.shift()!);
    }
    if (done.length) {
      c.refresh(last);
      c.say(
        `大厅开单：${done.length} 张床位已派钟`,
        `${done.map((r) => `${roomName(r.bed)} ${techLabel(r.tech)}`).join('，')}；${c.board?.tagCheck ? '技师到床位跟客人核对手牌后开始计时' : '已开始计时'}`,
        done[0]!.bed.key,
      );
    }
    if (rows.length) {
      no(`第 ${done.length + 1} 行（${roomName(rows[0]!.bed)}）没提交成`, `看右边的提示；剩下 ${rows.length} 行还没提交，输 dt 重新填`);
    }
  };

  for (;;) {
    beds.only(rows.map((r) => r.bed.key));
    hands.only(rows.map((r) => String(r.tech.id)));
    planning(rows.map((r) => r.guest.visitId));
    if (!rows.length) {
      const r = await addRow();
      if (r === null) return;
      if (r === 'menu' && !rows.length) return;
      continue;
    }
    const total = rows.reduce((a, r) => a + r.unit, 0);
    const v = await kit.askFor({
      title: `大厅开单 · 已填 ${rows.length} 行 · 合计 ${formatYuan(total)}`,
      prompt: rows.map(rowText).join('\n'),
      options: [
        { label: `全部提交（${rows.length} 行）`, sub: '逐行各自成单，挂到各自的手牌', value: 'submit' },
        { label: '再加一行', sub: '下一张床位', value: 'add' },
        { label: '删掉最后一行', sub: `${roomName(rows[rows.length - 1]!.bed)} 手牌 ${rows[rows.length - 1]!.guest.tagCode}`, value: 'pop' },
        { label: '全部不要了', sub: '一行都不提交', value: 'quit' },
      ],
    });
    if (v === null || v === 'quit') return no('大厅开单没有提交', `填的 ${rows.length} 行都没挂账、没派钟`);
    if (v === 'pop') rows.pop();
    else if (v === 'add') await addRow();
    else if (v === 'submit') return submitAll();
  }
}
