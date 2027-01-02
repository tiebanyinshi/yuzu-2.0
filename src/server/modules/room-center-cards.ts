// 房态看板的精简卡片（从 room-center.ts 搬出来，文件不超过 1,500 行，docs/GOVERNANCE.md）：
// 只为点单来看房态的账户（orderOnlyCard）、康美部只看房态的账户（statusOnlyCard，福田店 FT-13）、
// 有「房内项目操作」的康美部账户看房内明细（sessionDetailCard，RF125）。看板按账户的权限挑用哪一种。
// 同一类的裁剪也放在这里（店主 2026-12-16 给康美部退房、换房，docs/CRM_ROOM_FLOW.md 第 60 节）：康美部的退房预览（statusOnlyCheckoutPreview）、
// 只靠「项目安排」查手牌的（arrangeOnlyGuest）、康美部换房被拦时的说法（refuseAsStatusOnly）。只做裁剪，不读库、不改数据。

import { isRoomStatusOnly, type RoomCard, type RoomCheckoutPreview, type RoomGuestLookup } from '@shared/room-center';
import type { Actor } from '../lib/context';
import { AppError } from '../lib/errors';

/**
 * 只为点单来看房态的（回测整改 P07，Codex 安全审查 e1c3203）：只留挑房间要的——是哪间、什么状态、这次在用点了几单；
 * 不给客人、手牌与来访、技师与钟、金额、客房的房价与押金、预约、维修与打扫的说明
 */
export function orderOnlyCard(r: RoomCard): RoomCard {
  return {
    ...r,
    version: 0,
    guests: [],
    usage: null,
    // 开没开着照给（看板上本来就有「在用」，不带手牌与金额）：康美部靠它认得开着的轰趴房（第 59 节）
    usageOpen: r.usageOpen,
    usagePriced: false,
    hotel: null,
    maintenance: null,
    // 占用（店主 2026-12-18）：状态照给，谁占的、为什么占不给（与维修原因一样）
    blocked: null,
    dirtySince: null,
    dirtyNote: '',
    dirtyOvernight: false,
    booking: null,
    merged: [],
    guestText: null,
    techText: null,
    since: null,
    amount: null,
    phase: null,
    plannedEnd: null,
    wormhole: r.wormhole ? { stay: null } : null,
    fee: null,
  };
}

/**
 * 康美部的账户（福田店 FT-13）：只留房态、房态版本号与客人的手牌号——没有项目、技师、钟、金额、客人姓名、出单员、备注、预约、维修与打扫的说明；
 * 房内点单的单数与金额照给（店主 2026-11-26 定：康美部能看到）；能给房里的客人挂零售、杂项（店主 2026-11-27），结账照旧在前厅收银台。
 * `fee`：能开始、撤销计费的（有「房间调度」或「钟房派钟」）照给房费卡片（店主 2026-12-16「计费也给康美部」，docs/CRM_ROOM_FLOW.md 第 64 节）——
 * 在不在计费、开始计费多久、房费到这一刻多少、这一档到几点、只卖套餐的几档；只是房间的房费（退房预览里本来就给康美部看，第 60 节），不带客人的账
 */
export function statusOnlyCard(r: RoomCard, fee = false): RoomCard {
  const tags = [...r.guests.map((g) => g.tagCode), ...(r.usage ? [r.usage.tagCode] : []), ...(r.hotel?.stay ? [r.hotel.stay.tagCode] : [])];
  return {
    ...orderOnlyCard(r),
    status: r.status,
    // 房态版本号照给（店主 2026-12-16 给康美部退房、换房，docs/CRM_ROOM_FLOW.md 第 60 节）：只是房间变过几次的计数，不带客人与金额；
    // 是 0 的话页面带去的版本号永远对不上，退房、换房一律「状态刚刚变了」
    version: r.version,
    guests: r.guests.map((g) => ({
      registrationId: null,
      // 来访编号照给（8.1.57，店主 2026-11-27）：康美部能给房里的客人挂零售、杂项（照旧到前厅收银台统一结账），挂的时候要指明是哪位客人
      visitId: g.visitId,
      tagCode: g.tagCode,
      guest: `手牌 ${g.tagCode}`,
      memberGradeLabel: null,
      sellerNo: '',
      sellerName: '',
      note: '',
      overnight: false,
      overnightPhotos: [],
      kind: 'normal',
      since: '',
      sessions: [],
      amount: 0,
      billAmount: 0,
      pending: null,
      queued: [],
      vip: false,
      vipLevel: 0,
      priorityProtected: false,
      priorityProtectedAt: null,
    })),
    guestText: tags.length ? tags.map((t) => `手牌 ${t}`).join('、') : r.wormhole?.stay ? `手牌 ${r.wormhole.stay.tagCode}` : null,
    // 房内点单的单数与金额照给（店主 2026-11-26：康美部能看到）
    orders: r.orders,
    wormhole: r.wormhole ? { stay: r.wormhole.stay ? { ...r.wormhole.stay, fee: 0 } : null } : null,
    fee: fee ? r.fee : null,
  };
}

/**
 * 技师有预约被拦（TECHNICIAN_BOOKED，booking-guard.ts）的那一句里，去掉预约的单号与称呼、已到店那位的手牌，几点到几点照留。
 * 排着的钟没派成时这一句整句记在库里（queued_clocks.hold_reason），前厅要看全，所以是给康美部看时再去
 */
export const withoutBookedGuest = (text: string): string =>
  text.replace(/ 有预约（.*），这一钟会和预约冲突/, ' 有预约，这一钟会和预约冲突').replace(/这位客人已经在店（手牌 [^）]*）/, '这位客人已经在店');

/**
 * 有「房内项目操作」的康美部账户（RF125，店主 2026-12-18，docs/CRM_ROOM_FLOW.md 第 66 节）在技师房、休息床位、开着的轰趴房看到的卡片：
 * 房内明细（客人、项目、技师、金额、钟单与状态）照给；房间本身的维修、占用（原因、经办人、预计时间）、从几点起待清与说明不在内，
 * 照 RF120、RF132 不给（房态照给）。`fee` 与 statusOnlyCard 一样。
 * `booking`：能看房间预约的（「预约派对房、客房」）才给今天那张预约的单号与称呼，别的留空串（RF157）；时段、人数照给——
 * 自动排房、敲房号、换房都靠时段避开已订的房，整张去掉会把客人排进去、等服务端拦。
 * `techBooking`：能看技师预约的才给排着的钟撞上哪张预约（RF158，待确认）
 */
export function sessionDetailCard(r: RoomCard, fee = false, booking = false, techBooking = false): RoomCard {
  return {
    ...r,
    maintenance: null,
    blocked: null,
    dirtySince: null,
    dirtyNote: '',
    fee: fee ? r.fee : null,
    booking: r.booking && !booking ? { ...r.booking, bookingNo: '', guest: '' } : r.booking,
    guests: techBooking ? r.guests : r.guests.map((g) => ({ ...g, queued: g.queued.map((q) => ({ ...q, holdReason: q.holdReason && withoutBookedGuest(q.holdReason) })) })),
  };
}

const NO_SPEND = { amount: 0, count: 0, lastAt: null } as const;
/**
 * 只为「项目安排」出单查手牌的（康美部，2027-01-02 店主确认全康美部员工放开查看客人备注与偏好）：
 * 保留姓名、性别、会员档阶、入场时刻、前台备注（profile.remark）与上次项目备注（itemNotes；有 room.session 时带项目名，撤权后隐藏项目名）；
 * 消费金额与打码手机号继续隐藏（spendHidden: true），避免展示无关金额行同时确保力度/忌口/备注完整可见。
 */
export function arrangeOnlyGuest(g: RoomGuestLookup, showItem = false): RoomGuestLookup {
  return {
    ...g,
    billAmount: 0,
    profile: { spendHidden: true, gender: g.profile.gender, phone: null, dining: { ...NO_SPEND }, massage: { ...NO_SPEND }, remark: g.profile.remark },
    itemNotes: showItem ? g.itemNotes : g.itemNotes.map((n) => ({ ...n, item: null })),
  };
}

/**
 * 康美部的账户（FT-13）的退房预览（店主 2026-12-16「康美部的员工也需要开启退房、换房等操作权限」，docs/CRM_ROOM_FLOW.md 第 60 节）：
 * 只给要记进手牌的房费（按房间价格算，经办人要看过金额才能退）与还有几个项目没做完（在钟上 / 还没上钟）；
 * 客人的账（账单合计、这次登记的明细与金额）、客人姓名、技师与钟单号、按摩合计与今日过夜标准都不给。
 * 退房时服务端对这样的账户不核对账单合计（看不到），账没结的一律记成客人带着手牌在店、到前厅收银台结；免房费由前厅在收银台办
 */
export function statusOnlyCheckoutPreview(p: RoomCheckoutPreview): RoomCheckoutPreview {
  let roomFee: RoomCheckoutPreview['roomFee'] = null;
  if (p.roomFee) {
    const { overnight: _hidden, ...fee } = p.roomFee;
    roomFee = fee;
  }
  return {
    ...p,
    statusOnly: true,
    guests: p.guests.map((g) => ({
      ...g,
      guest: `手牌 ${g.tagCode}`,
      roomAmount: 0,
      billAmount: 0,
      lines: [],
      running: g.running.map((r) => ({ sessionId: r.sessionId, sessionNo: '', techNo: '', techName: '', status: r.status })),
    })),
    unpaidTotal: 0,
    roomFee,
  };
}

/**
 * 康美部的账户（FT-13）换房被拦时的说法（店主 2026-12-16 第 60 节；Codex 审查 P1）：照样拦，只是不写房里客人是谁与钟单号、预约的单号与客人和时段、
 * 维修原因、项目名称（看板上这几样本来就不给），也不带 details（钟房页面「查看冲突订单」那份）。别的拦法的说法里只有房号、房型、手牌号，照原样
 */
const STATUS_ONLY_REFUSALS: Record<string, (label: string) => string> = {
  ROOM_IN_USE: (label) => `${label} 现在有客人，整间换房只能换到空房：请换一间；只换一位客人用「只换一位」`,
  ROOM_BOOKED: (label) => `${label} 这个时段已有预约，不能换过去：请换一间；是预约的客人到了，请前厅在「预约」里点到店`,
  ROOM_MAINTENANCE: (label) => `${label} 在维修，不参与自动派房：要用请手动选这间，或换一间`,
  ROOM_BLOCKED: (label) => `${label} 占用中：取消占用以后才能用，请换一间`,
  ROOM_NOT_FOR_ITEM: (label) => `${label} 做不了房里客人的项目（项目配的可用房型、房间不含这间），请换一间`,
};

/**
 * 康美部就地开房、同房加人（「项目安排」出单，第 58 节）被拦时的说法（RF116，店主 2026-12-18 照默认定：照换房的写法改）：
 * 照样拦，不写房里客人的钟单号与技师、预约的单号与客人和时段、维修原因，也不带 details.conflicts。项目是康美部自己选的，做不了的说法照原样
 */
const STATUS_ONLY_OPEN_REFUSALS: Record<string, (label: string) => string> = {
  ROOM_IN_USE: (label) => `${label} 现在有客人，请换一间；同一间房再加一位客人，点开这间房用「同房加人」`,
  ROOM_BOOKED: (label) => `${label} 这个时段已有预约，不能再排：是预约的客人到了，请前厅在「预约」里点到店；不是的请换一间`,
  ROOM_MAINTENANCE: (label) => `${label} 在维修，不参与自动派房：要用请手动选这间，或换一间`,
  ROOM_BLOCKED: (label) => `${label} 占用中：取消占用以后才能用，请换一间`,
};

export function statusOnlyRefusal(e: unknown, label: string, texts: Record<string, (label: string) => string> = STATUS_ONLY_REFUSALS): unknown {
  if (!(e instanceof AppError)) return e;
  const text = texts[e.code];
  return text ? new AppError(e.status, e.code, text(label)) : e;
}

/** 被拦的说法里不写别的客人是谁的账户：康美部（FT-13），还有包房终端、对客按摩屏登录的终端号——屏在房里、在座位上，客人自己看得到（RF158，待确认） */
export const hidesGuestsWhenRefused = (actor: Actor): boolean => isRoomStatusOnly(actor) || actor.role === 'room_terminal';

/** 「项目安排」一次出单里的一行、安排休息、换项目带换房被拦：不写别的客人是谁的账户照 STATUS_ONLY_OPEN_REFUSALS 改说法，别的账户照原样 */
export const openRefusalFor =
  (actor: Actor, label: string) =>
  (e: unknown): unknown =>
    hidesGuestsWhenRefused(actor) ? statusOnlyRefusal(e, label, STATUS_ONLY_OPEN_REFUSALS) : e;

/** 同上，直接接在 catch 后面（加钟、单间登记）：换了说法照样抛 */
export const refuseOpening =
  (actor: Actor, label: string) =>
  (e: unknown): never => {
    throw openRefusalFor(actor, label)(e);
  };

/** 接在换房（整间、只换一位）的 runRoomOp 后面：to.label 在事务里读到换去的房间以后填上 */
export const refuseAsStatusOnly =
  (actor: Actor, to: { label: string }) =>
  (e: unknown): never => {
    throw isRoomStatusOnly(actor) ? statusOnlyRefusal(e, to.label) : e;
  };
