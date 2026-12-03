/**
 * 前端线 8.3.22：钟房新版换到原地址之前补的那几样（docs/FRONTLINE_MERGE.md 第 3 节「钟房」，验收单 docs/FRONTLINE_CLOCKROOM.md 第 2.10 节）里
 * 不带界面的小工具。规矩都照旧版钟房（features/clockroom/ClockroomPage.tsx）：上钟中的倒计时、快到钟与超时，待上钟，页头今日统计，
 * 技师的性别、等级与连续被退次数，预约到店带入派钟，「结果待确认」带回处理，钟房日志里要标出来的几类。
 */
import type { BookingDetail } from '@shared/bookings';
import type { BoardSession, BoardTechnician, ClockEventKind, ClockroomBoard, PendingLine } from '@shared/clockroom';

/** 倒计时的写法：不到 1 小时写「分:秒」（5:09），1 小时以上写「时:分:秒」（1:05:09）；正负都按绝对值 */
export function clockText(ms: number): string {
  const all = Math.floor(Math.abs(ms) / 1000);
  const two = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(all / 3600);
  const rest = `${two(Math.floor(all / 60) % 60)}:${two(all % 60)}`;
  return hours ? `${hours}:${rest}` : rest.replace(/^0(?=\d)/, '');
}

export type ServingLook = {
  /** 离预计下钟还有多少毫秒（过了是负的） */
  left: number;
  over: boolean;
  soon: boolean;
  /** 0–1：这一钟走了多少 */
  progress: number;
  /** 大字：剩的「5:09」，超时的「+5:09」 */
  timer: string;
  /** 一句话：超时写「已超时，请提醒下钟或加钟」，快到钟写「快到钟了」，其余为空 */
  note: string;
};

/** 一张上钟中的钟单现在怎样（照旧版钟房的上钟中卡片）：过了预计下钟是超时，离下钟不到提醒的分钟数（后台设的）是快到钟 */
export function servingLook(s: Pick<BoardSession, 'startedAt' | 'plannedEnd'>, now: number, remindMinutes: number): ServingLook | null {
  if (!s.startedAt || !s.plannedEnd) return null;
  const start = Date.parse(s.startedAt);
  const end = Date.parse(s.plannedEnd);
  const left = end - now;
  const over = left < 0;
  const soon = !over && left <= remindMinutes * 60_000;
  const progress = end > start ? Math.min(1, Math.max(0, (now - start) / (end - start))) : 1;
  return { left, over, soon, progress, timer: `${over ? '+' : ''}${clockText(left)}`, note: over ? '已超时，请提醒下钟或加钟' : soon ? '快到钟了' : '' };
}

/** 上钟中的钟单，离下钟最近的（含已经超时的）排在前面 */
export const servingOf = (board: Pick<ClockroomBoard, 'sessions'> | undefined): BoardSession[] =>
  (board?.sessions ?? []).filter((s) => s.status === 'serving').sort((a, b) => Date.parse(a.plannedEnd ?? a.createdAt) - Date.parse(b.plannedEnd ?? b.createdAt));

/** 待上钟（派了钟、技师还没到房）的钟单，按派钟先后 */
export const waitingOf = (board: Pick<ClockroomBoard, 'sessions'> | undefined): BoardSession[] => (board?.sessions ?? []).filter((s) => s.status === 'waiting');

/** 派了钟多久还没到房要标出来（分钟）：同新版房态（roomDeskModel 的 LATE_ARRIVE_MINUTES，店主 2026-11-28 定的 5 分钟） */
const LATE_MINUTES = 5;

/**
 * 一张待上钟的钟单：这位技师手上还有一个在钟上的，就是「在等上一钟」（照旧版，不算晚）；
 * 否则写派了几分钟，到了 5 分钟标出来
 */
export function waitingLook(s: Pick<BoardSession, 'technicianId' | 'createdAt'>, techs: readonly Pick<BoardTechnician, 'id' | 'busy'>[], now: number) {
  const queued = techs.find((t) => t.id === s.technicianId)?.busy?.status === 'serving';
  const waited = Math.max(0, Math.floor((now - Date.parse(s.createdAt)) / 60_000));
  return { queued, waited, late: !queued && waited >= LATE_MINUTES };
}

/** 页头的今日统计（照旧版钟房页头）：营业日、今日几钟，点钟、轮钟各几；有扩钟的另写 */
export function todayText(board: Pick<ClockroomBoard, 'businessDate' | 'today'>): string {
  const d = board.today;
  return `营业日 ${board.businessDate} · 今日 ${d.clocks} 钟（点钟 ${d.designated} · 轮钟 ${d.rotation}${d.call ? ` · 扩钟 ${d.call}` : ''}）`;
}

/** 性别写一个字（照旧版：女宾技师「女」，其余「男」） */
export const genderText = (t: Pick<BoardTechnician, 'gender'>) => (t.gender === 'female' ? '女' : '男');
/** 连续被退几次（照旧版：没有被退的不写） */
export const streakText = (t: Pick<BoardTechnician, 'rejectStreak'>) => (t.rejectStreak ? `已连续被退 ${t.rejectStreak} 次` : '');

/** 钟房日志里标出来的几类（照旧版的钟房日志）：跳过、退钟、排到队尾、调整排位 */
const ALERT_KINDS: ReadonlySet<ClockEventKind> = new Set<ClockEventKind>(['skip', 'reject', 'to_end', 'queue']);
export const logAlert = (kind: ClockEventKind) => ALERT_KINDS.has(kind);

/** 顶部「结果待确认」的「去处理」带过来的技师（?resume=technician_state&t=技师，同旧版钟房）；不是为 null */
export const resumeTechOf = (params: URLSearchParams): number | null => (params.get('resume') === 'technician_state' ? Number(params.get('t')) || null : null);

/** 预约到店带进来的（同旧版：预约编号、预约的技师、一句说明） */
export type BookingCarry = { id: number; no: string; technicianId: number | null; note: string };

export type BookingPlan =
  | { kind: 'bad'; title: string; body?: string }
  | { kind: 'done'; title: string }
  /** 前台已经点了这个项目、还没派技师：给那一条补派（不另收费） */
  | { kind: 'assign'; line: PendingLine; carry: BookingCarry }
  /** 前台还没点：按预约派钟（挂到手牌上） */
  | { kind: 'dispatch'; tagCode: string; itemId: number; carry: BookingCarry };

/**
 * 从预约页「去派钟」、预约「到店」过来（?booking=，同旧版钟房 8.0.8 A04）：先核对是不是已到店、还没派钟的技师预约；
 * 前台已经点了同一个项目（同一张手牌）的给那一条补派，没点的按预约派钟；派钟默认记扩钟（场外预约、客人到店），派的时候可以改
 */
export function bookingPlan(
  b: Pick<BookingDetail, 'id' | 'bookingNo' | 'kind' | 'status' | 'service' | 'arrivalTagCode' | 'itemId' | 'itemName' | 'technicianId' | 'memberName' | 'guestName'>,
  board: Pick<ClockroomBoard, 'pending'>,
): BookingPlan {
  if (b.kind !== 'technician' || b.status !== 'arrived') return { kind: 'bad', title: `预约 ${b.bookingNo} 不是已到店的技师预约` };
  if (b.service) return { kind: 'done', title: `预约 ${b.bookingNo} 已经派过钟（${b.service.no}）` };
  const carry: BookingCarry = {
    id: b.id,
    no: b.bookingNo,
    technicianId: b.technicianId,
    note: `预约 ${b.bookingNo} 到店（${b.memberName || b.guestName || '散客'}）：手牌、项目${b.technicianId ? '、技师' : ''}已带好`,
  };
  if (!b.arrivalTagCode || !b.itemId) return { kind: 'bad', title: `预约 ${b.bookingNo} 没记${b.arrivalTagCode ? '项目' : '手牌'}`, body: '在前台给客人的手牌点上要做的项目，再到「待派钟」补派' };
  const line = board.pending.find((p) => p.tagCode === b.arrivalTagCode && p.itemId === b.itemId);
  if (line) return { kind: 'assign', line, carry };
  return { kind: 'dispatch', tagCode: b.arrivalTagCode, itemId: b.itemId, carry };
}
