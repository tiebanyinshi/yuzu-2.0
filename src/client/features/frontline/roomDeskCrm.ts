/**
 * CRM 房态流程优化 P01（店主 2026-12-08《CRM房态流程优化需求开发文档》，docs/CRM_ROOM_FLOW.md）房态新版用的小工具，不带界面：
 * 需求 3 房里几位 / 核定几位、需求 5 自动排房怎么挑「最合适的一间」、需求 7 这一单的「上一步」走到哪一步。
 */
import { oneSeat, shuffledRooms } from './roomRandom';
import type { BoardTechnician } from '@shared/clockroom';
import { isLobbyBusinessType, type RoomBookingView, type RoomCard as Room, type RoomSessionView } from '@shared/room-center';
import { formatTime } from '../../lib/utils';

/** 还能进几位：房里的客人（登记了的、钟房直接派进来的都算，与服务端的核对同一个数）对核定人数；没填核定人数（容量）的为 null，不限 */
export const seatsLeft = (r: Pick<Room, 'guests' | 'capacity'>) => (r.capacity && r.capacity > 0 ? Math.max(0, r.capacity - r.guests.length) : null);

/**
 * 卡片写不写人数（店主 2026-12-12，docs/CRM_ROOM_FLOW.md 第 40 节）：休息大厅的床位一人一床、客房按间住，都不写「几人间」「未设人数」、不写来了几位；
 * 其余的房照旧写
 */
export const showsHeadcount = (r: Partial<Pick<Room, 'kind' | 'businessType'>>) => r.kind !== 'hotel' && !(r.kind === 'hall' && isLobbyBusinessType(r.businessType ?? ''));

/**
 * 卡片标题行的「4 人间」：以核定人数为准，在用的也写（店主 2026-12-11，docs/CRM_ROOM_FLOW.md 第 30 节；原来第二份文档需求 8 在用的只写「N 位」）。
 * 没填核定人数的为 null（卡片上写「未设人数」）；休息大厅的床位、客房为 null（showsHeadcount，店主 2026-12-12「床位都是一个人一个床位」「客房可以不用显示房间人数」）
 */
export const capacityText = (r: Pick<Room, 'capacity'> & Partial<Pick<Room, 'kind' | 'businessType'>>) => (r.capacity && r.capacity > 0 && showsHeadcount(r) ? `${r.capacity} 人间` : null);

/**
 * 在用的人数小标识（卡片右下角，店主 2026-12-11）：「1/2」= 来了 1 位、2 人间；没填核定人数的写「1 位」。不在用、没人的为 null；休息大厅的床位、客房为 null。
 * 满了（几位 = 核定人数）卡片上标红，用 seatsLeft 判断
 */
export const occupancyText = (r: Pick<Room, 'guests' | 'capacity' | 'status'> & Partial<Pick<Room, 'kind' | 'businessType' | 'usage'>>) => {
  if (r.status !== 'in_use' || r.guests.length === 0 || !showsHeadcount(r)) return null;
  const n = headcountOf(r);
  return r.capacity && r.capacity > 0 ? `${n}/${r.capacity}` : `${n} 位`;
};
/** 房里几位：开着使用单（轰趴房）的照开单时登记的人数——里面做按摩的只有一两位，不能把一屋 8 位写成 1/12（试营业前排查，2026-12-31） */
export const headcountOf = (r: Pick<Room, 'guests'> & Partial<Pick<Room, 'usage'>>) => Math.max(r.guests.length, r.usage?.guests ?? 0);

/** 卡片上一位技师的状态（第二份文档需求 4） */
export interface TechStatus {
  sessionId: number;
  techNo: string;
  /** 「S401 待上钟」「S401 已上钟 12 分钟」 */
  text: string;
  status: 'waiting' | 'serving';
  /** 派了没上、要技师到房核对手牌 */
  needsCheck: boolean;
  /** 在钟上的离计划下钟还有几分钟（超了为负）；没有计划下钟时刻的为 null */
  left: number | null;
}

/**
 * 卡片上每位技师现在怎么样（第二份文档需求 4）：钟房排上了、还没上钟的写「技师号 待上钟」；上了钟的写「技师号 已上钟 N 分钟」，
 * N 按钟单的上钟时刻到现在（服务器时间）算、往下取整，与钟房的计时同一个口径；做完的钟不列。数据都是看板上钟房给的，页面不推算状态
 */
export function techStatusOf(r: Pick<Room, 'guests'>, now: number): TechStatus[] {
  const out: TechStatus[] = [];
  for (const g of r.guests) {
    for (const s of g.sessions) {
      if (s.status === 'done') continue;
      const serving = s.status === 'serving' && !!s.startedAt;
      const mins = serving ? Math.max(0, Math.floor((now - new Date(s.startedAt!).getTime()) / 60_000)) : 0;
      out.push({
        sessionId: s.id,
        techNo: s.techNo,
        text: serving ? `${s.techNo} 已上钟 ${mins} 分钟` : `${s.techNo} 待上钟`,
        status: serving ? 'serving' : 'waiting',
        needsCheck: !serving && s.needsTagCheck,
        left: serving && s.plannedEnd ? Math.ceil((new Date(s.plannedEnd).getTime() - now) / 60_000) : null,
      });
    }
  }
  return out;
}

/** 钟都做完了的那几位技师（卡片「S401 已下钟」用；同一位做了几个钟只写一次） */
export const doneTechNos = (r: Pick<Room, 'guests'>) => [...new Set(r.guests.flatMap((g) => g.sessions.filter((s) => s.status === 'done').map((s) => s.techNo)))];
/** 下得最晚的那一钟几点下的（卡片「未计费 · 已下钟 N 分」，第 3 批 3c）；还没有下了的为 null */
export const lastEndedAt = (r: Pick<Room, 'guests'>): string | null =>
  r.guests
    .flatMap((g) => g.sessions.flatMap((s) => (s.status === 'done' && s.endedAt ? [s.endedAt] : [])))
    .reduce<string | null>((a, b) => (a === null || new Date(b).getTime() > new Date(a).getTime() ? b : a), null);

/**
 * 需求 6 重房检查：这间房今天还没到店的预约（看板给的是最早的一张）和这一单 [现在, 现在 + 时长) 重叠——自动排房不推荐，
 * 敲房号选了也先说；服务端照样核对（预约不止一张时以服务端为准）
 */
export const bookingClash = (r: Pick<Room, 'booking' | 'kind'>, now: number, minutes: number) =>
  r.kind !== 'hall' && !!r.booking && new Date(r.booking.startsAt).getTime() < now + minutes * 60_000 && new Date(r.booking.endsAt).getTime() > now;

/** 单号、称呼是空串的预约（服务端没给，RF157：康美部看不到）写「这间已订」，不写空括号；看得到的照原来的写 */
export const bookedWho = (b: Pick<RoomBookingView, 'guest'>) => b.guest || '这间已订';

/** 敲了的房号这个时段有预约：说哪张、该怎么办（看不到单号的不能去点到店，与服务端给康美部的说法一样，RF116） */
export function bookedTyped(name: string, b: RoomBookingView): [string, string] {
  const span = `${formatTime(b.startsAt)}–${formatTime(b.endsAt)}`;
  return b.bookingNo
    ? [`${name}这个时段已有预约 ${b.bookingNo}（${b.guest}，${span}）`, '是预约的客人到了，先在「预约」里点到店；不是的请换一间']
    : [`${name}${bookedWho(b)}（${span}）`, '是预约的客人到了，请前厅在「预约」里点到店；不是的请换一间'];
}

/**
 * 第二份文档需求 6 换房的重房检查：这几张钟从现在起还要占房多久（分钟），与服务端 remainingMinutes 同一个算法——
 * 在钟上的按计划下钟，还没上的按钟长（没写的照钟房规则的默认分钟），一张都没有的按默认分钟
 */
export function leftMinutes(sessions: readonly Pick<RoomSessionView, 'status' | 'plannedEnd' | 'minutes'>[], now: number, fallback: number): number {
  const live = sessions.filter((s) => s.status !== 'done');
  if (live.length === 0) return fallback;
  return Math.max(1, ...live.map((s) => (s.plannedEnd ? Math.ceil((new Date(s.plannedEnd).getTime() - now) / 60_000) : s.minutes || fallback)));
}

/** 一间房放不放得下这几位（按核定人数拦开着、填了核定人数时才算） */
export const fitsParty = (r: Pick<Room, 'guests' | 'capacity'>, party: number, check: boolean) => {
  const left = seatsLeft(r);
  return !check || left === null || left >= party;
};

/**
 * 自动排房（需求 5）：在能用的空房里挑最合适的一间排第一，其余按合适的先后。
 * 一位优先单人间，再看留房、选中、首选和容量。同等条件按本次抽签排序。
 * 放不下这几位的（按核定人数拦开着时）不列。
 */
export function rankRooms(list: readonly Room[], party: number, o: { check: boolean; held?: (r: Room) => boolean; prefer?: string | null; preferred?: (r: Room) => boolean; seed?: number }): Room[] {
  const cap = (r: Room) => (oneSeat(r) ? 1 : r.capacity && r.capacity > 0 ? r.capacity : Number.MAX_SAFE_INTEGER);
  const score = (r: Room) => (o.held?.(r) ? 0 : o.prefer && r.key === o.prefer ? 1 : 2);
  return shuffledRooms(list, o.seed ?? Math.random())
    .filter((r) => fitsParty(r, party, o.check))
    .sort((a, b) => Number(party === 1 && !oneSeat(a)) - Number(party === 1 && !oneSeat(b)) || score(a) - score(b) || Number(!!o.preferred?.(b)) - Number(!!o.preferred?.(a)) || cap(a) - cap(b));
}

/** 自动排房推荐的那一间为什么排第一（右下就地问的小字） */
export function rankReason(r: Room, party: number, o: { held?: (r: Room) => boolean; prefer?: string | null }) {
  if (o.held?.(r)) return '留给这位客人（排队等到的）';
  if (o.prefer && r.key === o.prefer) return '选中的这间';
  if (r.capacity && r.capacity > 0) return r.capacity === party ? `${r.capacity} 人间，刚好 ${party} 位` : `${r.capacity} 人间，够 ${party} 位里最小的`;
  return '空闲';
}

/**
 * 这一单的「上一步」（需求 7）：手牌 → 项目 → 房间 → 技师 → 确认（null）。退回去只是把光标挪到那一步，已经填的都留着；
 * 回车保留这一步、往下走一步；在那一步敲新的（项目、房号、#工号）就换掉。退到手牌再退是取消这一单。
 */
export const ORDER_STEPS = ['guest', 'item', 'room', 'tech'] as const;
export type OrderStep = (typeof ORDER_STEPS)[number];
export const ORDER_STEP_LABELS: Record<OrderStep, string> = { guest: '手牌', item: '项目', room: '房间', tech: '技师' };

/** 现在在哪一步：退回去的那一步；没退的按还差的第一样；都齐了是确认（null） */
export const stepNow = (back: OrderStep | null, missing: OrderStep | null): OrderStep | null => back ?? missing;

/** 上一步：确认 → 技师 → 房间 → 项目 → 手牌 → 取消 */
export function prevStep(at: OrderStep | null): OrderStep | 'cancel' {
  if (at === null) return 'tech';
  const i = ORDER_STEPS.indexOf(at);
  return i <= 0 ? 'cancel' : ORDER_STEPS[i - 1]!;
}

/** 回车保留这一步、往下走：下一步还没填的交给平常的流程（null），填了的停在那一步 */
export function nextStep(at: OrderStep, filled: (s: OrderStep) => boolean): OrderStep | null {
  const i = ORDER_STEPS.indexOf(at);
  const next = ORDER_STEPS[i + 1];
  return next && filled(next) ? next : null;
}

/** 需求 9：技师现在为什么不是当班空闲（停牌、没上牌、暂离、在钟上、派了没到）；是当班空闲的为 null（与服务端 assertDesignatedIdle 同一个判断） */
export const notIdleText = (t: Pick<BoardTechnician, 'suspendedAt' | 'state' | 'busy'>): string | null =>
  t.suspendedAt ? '停牌中' : t.state !== 'on' ? (t.state === 'rest' ? '暂离' : '还没上牌') : t.busy ? (t.busy.status === 'serving' ? '在钟上' : '派了钟还没上') : null;
