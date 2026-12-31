/**
 * 前端线 8.3.23：钟房新版换到原地址之前补的那几样（docs/FRONTLINE_MERGE.md 第 3 节「钟房」，验收单 docs/FRONTLINE_CLOCKROOM.md 第 2.10 节）里
 * 不带界面的小工具。规矩都照旧版钟房（8.3.23 删了）：上钟中的倒计时、快到钟与超时，待上钟，页头今日统计，
 * 技师的性别、等级与连续被退次数，预约到店带入派钟，「结果待确认」带回处理，钟房日志里要标出来的几类；
 * 第二组：给空闲 / 在钟上的叫号，按项目分类与多个工种叠加筛、按状态排，取消休假，暂离中直接下牌、休假中停牌，休假自填原因与选不选「休完自动上牌」，休假单「去销假」。
 */
import type { BookingDetail } from '@shared/bookings';
import type { TechBookingType } from '@shared/tech-bookings';
import { prepText, TECH_FILTER_LABELS, TECH_STATUS_ORDER, techFilterOf, type BoardSession, type BoardTechnician, type ClockEventKind, type ClockroomBoard, type PendingLine } from '@shared/clockroom';
import { LEAVE_TYPE_LABELS, leaveRangeText, servesCategory, type LeaveType } from '@shared/technician-admin';
import { formatTime } from '../../lib/utils';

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
export function waitingLook(
  s: Pick<BoardSession, 'technicianId' | 'createdAt'> & Partial<Pick<BoardSession, 'prepUntil'>>,
  techs: readonly Pick<BoardTechnician, 'id' | 'busy'>[],
  now: number,
): { queued: boolean; waited: number; late: boolean; prep?: string } {
  const queued = techs.find((t) => t.id === s.technicianId)?.busy?.status === 'serving';
  const waited = Math.max(0, Math.floor((now - Date.parse(s.createdAt)) / 60_000));
  // 12.08 第 2 批：泡池准备期派的按准备截止算晚不晚
  const prep = prepText({ status: 'waiting', prepUntil: s.prepUntil ?? null }, now);
  if (prep) return { queued: false, waited, late: now > Date.parse(s.prepUntil!), prep };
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

/** 预约到店带进来的（同旧版：预约编号、预约的技师、预约类型、一句说明） */
export type BookingCarry = { id: number; no: string; technicianId: number | null; bookingType?: TechBookingType; note: string };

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
  b: Pick<BookingDetail, 'id' | 'bookingNo' | 'kind' | 'status' | 'service' | 'arrivalTagCode' | 'itemId' | 'itemName' | 'technicianId' | 'memberName' | 'guestName' | 'bookingType'>,
  board: Pick<ClockroomBoard, 'pending'>,
): BookingPlan {
  if (b.kind !== 'technician' || b.status !== 'arrived') return { kind: 'bad', title: `预约 ${b.bookingNo} 不是已到店的技师预约` };
  if (b.service) return { kind: 'done', title: `预约 ${b.bookingNo} 已经派过钟（${b.service.no}）` };
  const carry: BookingCarry = {
    id: b.id,
    no: b.bookingNo,
    technicianId: b.technicianId,
    ...(b.bookingType ? { bookingType: b.bookingType } : {}),
    note: `预约 ${b.bookingNo} 到店（${b.memberName || b.guestName || '散客'}）：手牌、项目${b.technicianId ? '、技师' : ''}已带好`,
  };
  if (!b.arrivalTagCode || !b.itemId) return { kind: 'bad', title: `预约 ${b.bookingNo} 没记${b.arrivalTagCode ? '项目' : '手牌'}`, body: '在前台给客人的手牌点上要做的项目，再到「待派钟」补派' };
  const line = board.pending.find((p) => p.tagCode === b.arrivalTagCode && p.itemId === b.itemId);
  if (line) return { kind: 'assign', line, carry };
  return { kind: 'dispatch', tagCode: b.arrivalTagCode, itemId: b.itemId, carry };
}

// ───────────────────────── 第二组（8.3.23）：管人的几样照旧版补齐 ─────────────────────────

/** 做不了时说一句为什么（就地提示，不弹窗） */
export type Refusal = { title: string; body?: string };
type Who = Pick<BoardTechnician, 'techNo' | 'active' | 'suspendedAt' | 'suspendedReason' | 'state' | 'busy' | 'approvedLeave' | 'todayClocks'> & Partial<Pick<BoardTechnician, 'waiting'>>;

/** 暂离写在「暂离」后面的（8.3.44，钟房接口第 7 项）：「（用餐）12:30 起」，没写原因的只写几点起 */
export const awayText = (a: NonNullable<BoardTechnician['away']>) => `${a.reason ? `（${a.reason}）` : ''}${a.since ? ` ${formatTime(a.since)} 起` : ''}`;

/** 工种（没填的算一队「未分工种」，同各队下一位） */
export const kindOf = (t: Pick<BoardTechnician, 'kind'>) => t.kind.trim() || '未分工种';
/** 兼做的工种（技师板块第 4 批，JF1）：去掉空的和主工种 */
export const extraKindsOf = (t: Pick<BoardTechnician, 'kind' | 'extraKinds'>) => (t.extraKinds ?? []).filter((k) => k && k !== t.kind.trim());
/** 这位在哪几队里（主工种在前；没设工种的是「未分工种」队） */
export const queueKindsOf = (t: Pick<BoardTechnician, 'kind' | 'extraKinds'>) => [kindOf(t), ...extraKindsOf(t)];
/** 「足疗、兼按摩」 */
export const kindsText = (t: Pick<BoardTechnician, 'kind' | 'extraKinds'>) => [kindOf(t), ...extraKindsOf(t).map((k) => `兼${k}`)].join('、');
/** 在某一队里排第几（服务端给的各工种排位；没设工种的那一队用主工种的号）；不在这一队、不在岗为 null */
export const kindPositionOf = (t: Pick<BoardTechnician, 'kind' | 'extraKinds' | 'position' | 'kindPositions'>, k: string): number | null => {
  if (t.position === null) return null;
  if (k === kindOf(t)) return t.position;
  return t.kindPositions?.[k] ?? null;
};
export const busyText = (t: Pick<BoardTechnician, 'busy'>) => (t.busy?.status === 'serving' ? '在钟上' : '叫了还没到房');
/** 批过的休假单在技师管理「休假名册」里销假（同旧版钟房的链接；销假要「维护技师名册」权限） */
export const LEAVES_PATH = '/crm/technicians/leaves';
const leaveFix = '到「技师管理 → 休假名册」里销假（F6 或右边详情的「去销假」）';
const stoppedText = (t: Who) => `${t.techNo} 号在停牌（${t.suspendedReason ?? '没写原因'}）`;

/**
 * F2 上牌还是下牌（照旧版钟房的按钮）：在牌上、暂离中（8.3.23 照旧版：暂离中直接下牌）的是下牌，
 * 未上牌、今天休假（上牌即取消休假）的是上牌；停用、停牌、批过的休假单、在钟上或叫了没到的做不了
 */
export function signPlan(t: Who): 'sign_in' | 'sign_out' | Refusal {
  if (!t.active) return { title: `${t.techNo} 号已经停用（离职）`, body: '要到技师管理启用' };
  if (t.suspendedAt) return { title: stoppedText(t), body: '先按 F10 复牌再上牌' };
  if (t.state === 'leave' && t.approvedLeave) return { title: `${t.techNo} 号的休假是批过的休假单，钟房不能取消`, body: leaveFix };
  const inStore = t.state === 'on' || t.state === 'rest';
  // 在钟上、叫了没到的不能下牌：照 demo 在页面上先拦；8.3.44 起服务端也拦（TECHNICIAN_BUSY，钟房接口第 6 项），两台电脑同时点也拦得住
  if (inStore && t.busy) return { title: `${t.techNo} 号${busyText(t)}，先下钟或在房态换技师，再下牌` };
  return inStore ? 'sign_out' : 'sign_in';
}

/**
 * F5 叫号（照旧版钟房 8.1.15 的「叫号」）：在牌上没钟的（空闲、已带）不带钟单叫，派了钟还没到房的按那一张钟单重叫（念它的房间）；
 * 8.3.44 起只在钟上、手上没有等着的钟的不叫（需求方：钟房、大屏都只重叫派了钟还没到房的，服务端也拒，CALL_NOT_WAITING）；
 * 暂离、休假、停牌、未上牌的不叫（服务端也拒）
 */
export function callCheck(t: Who): Refusal | null {
  if (!t.active) return { title: `${t.techNo} 号已经停用（离职）` };
  if (t.suspendedAt) return { title: `${stoppedText(t)}，不能叫号`, body: '先按 F10 复牌' };
  if (t.busy?.status === 'serving' && !t.waiting) return { title: `${t.techNo} 号在钟上（已经到房），不用重叫`, body: '重叫只叫派了钟还没到房的；在牌上空闲、已带的也能叫' };
  if (t.busy || t.state === 'on') return null;
  return { title: `${t.techNo} 号现在是「${TECH_FILTER_LABELS[techFilterOf(t, true)]}」，不能叫号`, body: '叫号叫在牌上的（空闲、已带）和在钟上、派了还没到的' };
}

/**
 * F6 休假 / 取消休假（照旧版钟房）：没在休假的设休假；今天的休假（1 天的）取消，回到未上牌；
 * 批过的休假单钟房不能取消，去技师管理销假（revoke）
 */
export function leavePlan(t: Who): 'set' | 'cancel' | 'revoke' | Refusal {
  if (!t.active) return { title: `${t.techNo} 号已经停用（离职），不用设休假` };
  if (t.suspendedAt) return { title: `${stoppedText(t)}，不用设休假`, body: '停牌一直停到复牌' };
  if (t.state === 'leave') return t.approvedLeave ? 'revoke' : 'cancel';
  if (t.busy) return { title: `${t.techNo} 号${busyText(t)}，先下钟或在房态换技师，再休假` };
  return 'set';
}

/** F10 停牌 / 复牌（8.3.23 照旧版：休假中也能停牌，停了回到未上牌）；在钟上、叫了没到的不能停牌 */
export function suspendPlan(t: Who): 'suspend' | 'resume' | Refusal {
  if (!t.active) return { title: `${t.techNo} 号已经停用（离职）` };
  if (t.suspendedAt) return 'resume';
  if (t.busy) return { title: `${t.techNo} 号${busyText(t)}，先下钟或在房态换技师，再停牌` };
  return 'suspend';
}

/** 批过的休假单：几号到几号、什么假（详情里与「去销假」一起写） */
export const approvedLeaveText = (t: Pick<BoardTechnician, 'approvedLeave'>) => (t.approvedLeave ? `${leaveRangeText(t.approvedLeave)} · ${LEAVE_TYPE_LABELS[t.approvedLeave.leaveType]}` : '');

/** 服务端存的休假原因最多 100 字 */
const REASON_MAX = 100;

/**
 * 休假自填的原因（8.3.23 照旧版：选填）：空着就记假的类型；写了的至少 2 个字（休几天的服务端要求至少 2 个字）；
 * 休 1 天的记成「类型：原因」，总共不超过 100 字
 */
export function leaveReasonProblem(reason: string, leaveType: LeaveType, days: number): string | null {
  const r = reason.trim();
  if (!r) return null;
  if (r.length < 2) return '原因至少写 2 个字，或空着回车（记假的类型）';
  const max = days > 1 ? REASON_MAX : REASON_MAX - LEAVE_TYPE_LABELS[leaveType].length - 1;
  return r.length > max ? `原因最多 ${max} 字` : null;
}

/**
 * 休假的请求（同旧版钟房的休假对话框，接口不变）：休 1 天只管今天（/state，action=leave）；
 * 2 天以上记成休假单（/leave-days），带类型、原因（空着记类型）和选不选「休完自动上牌」。操作编号由调用的地方补上
 */
export function leaveRequest(technicianId: number, a: { days: number; leaveType: LeaveType; reason: string; autoReturn: boolean }) {
  const typeName = LEAVE_TYPE_LABELS[a.leaveType];
  const r = a.reason.trim();
  const tail = r ? `：${r}` : '';
  if (a.days > 1) {
    return {
      url: `/api/clockroom/technicians/${technicianId}/leave-days`,
      body: { days: a.days, leaveType: a.leaveType, reason: r || typeName, autoReturn: a.autoReturn },
      summary: `休假 ${a.days} 天（${typeName}，${a.autoReturn ? '休完自动上牌' : '休完不自动上牌'}）${tail}`,
    };
  }
  return { url: `/api/clockroom/technicians/${technicianId}/state`, body: { action: 'leave', reason: `${typeName}${tail}` }, summary: `今天休假（${typeName}）${tail}` };
}

/** 筛选里的工种、项目分类（MC1：几样叠加，工种、项目各自可以多选，选中的任一样就算；全能技师全部匹配，其余按可做单品归类） */
export type TechScope = { kinds: readonly string[]; categories: readonly string[] };
export const inScope = (t: Pick<BoardTechnician, 'kind' | 'skills'> & Partial<Pick<BoardTechnician, 'skillItems' | 'allItems'>>, q: TechScope) =>
  (!q.kinds.length || q.kinds.includes(kindOf(t))) && (!q.categories.length || q.categories.some((c) => servesCategory(t, c)));
export const toggled = (list: readonly string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
/** 项目分类的选项：后台清单里的，加上名册里实际在用的（清单里去掉了、还有技师会做的也列出来） */
export const categoriesOf = (board: Pick<ClockroomBoard, 'categories' | 'technicians'> | undefined) => [
  ...new Set([...(board?.categories ?? []), ...(board?.technicians ?? []).flatMap((t) => [...t.skills, ...(t.skillItems ?? []).map((x) => x.category)])]),
];

/** 按状态排（照旧版钟房「按状态」：空闲、已带、上钟、待中、暂离、休假、停牌、未上牌）；同一状态里保持原来的先后（各队排位） */
export const byStatus = <T extends Who>(list: readonly T[]) => [...list].sort((a, b) => TECH_STATUS_ORDER.indexOf(techFilterOf(a, true)) - TECH_STATUS_ORDER.indexOf(techFilterOf(b, true)));
