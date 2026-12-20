// 「今天」首页的样子（docs/STAFF_MP.md 第 2.2 节）：纯函数，tests/today.test.ts 核对。
//   · 此刻卡只写状态：按设计稿表里的先后取第一条成立的；考勤一律照门店系统回的「下一张卡」（nextPunch），小程序不另算；
//   · 待办只放要我动手的事，最急的在上面；没有待办写「都处理完了」。

import type { PunchSlotView, PunchToday } from '../../../src/shared/oa';
import type { ApprovalListItem } from '../../../src/shared/oa-approval';
import { MEAL_LABELS, mealNow, mealWindowText, shiftDate } from './canteen';
import { clockOfEpochMinute, slotOf } from './punch';
import { hhmm } from './format';

export type CardTone = 'normal' | 'late' | 'calm';

export interface TodayCard {
  /** 卡片上的小字：上班 / 下班 / 巡场 / 吃饭 / 在班 / 休息 / 考勤 */
  eyebrow: string;
  title: string;
  detail: string;
  /** 补充的几行（这一轮没巡的场所、今天的菜） */
  lines: string[];
  tone: CardTone;
  /** 点卡片去哪 */
  page: string;
  /** 卡片上的文字按钮（在班时「提前下班」） */
  action: { label: string; page: string } | null;
}

export interface PatrolNow {
  roundText: string;
  missing: string[];
}

export interface MealNow {
  /** 「午餐 10:30–14:30」 */
  window: string;
  dishes: string[];
}

export interface TodayInput {
  punch: PunchToday | null;
  /** 门店的此刻（1970 起第几分钟，按打卡接口回的 now 往前走） */
  now: number;
  /** 巡场部门的人、这一轮还没巡完的（不是巡场部门、巡完了、读不到为 null） */
  patrol: PatrolNow | null;
  /** 在开饭时间里、能用饭堂、这一餐还没打卡（不在开饭时间、打过了为 null） */
  meal: MealNow | null;
}

const PUNCH_PAGE = '/pages/punch/index';

/** 在不在班：某一格上班卡打了、下班卡还没打，而且此刻还在这一格的打卡时段里（下班窗口过了没打下班卡的是缺卡，不算在班） */
function onDutySlot(punch: PunchToday, now: number): PunchSlotView | null {
  return punch.slots.find((s) => s.in && !s.out && now >= s.windows.inFrom && now <= s.windows.outTo) ?? null;
}

const minutesText = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} 小时${m % 60 ? ` ${m % 60} 分钟` : ''}` : `${m} 分钟`);

export function todayCard(input: TodayInput): TodayCard {
  const { punch, now, patrol, meal } = input;
  const base = { lines: [] as string[], tone: 'normal' as CardTone, action: null };
  const hint = punch ? punch.nextPunch : null;
  const slot = punch && hint ? slotOf(punch, hint) : null;

  // 1. 上班卡、在打卡窗口里（窗口按本机时钟走过了就不再写「已迟到」，等重新取）
  if (punch && hint && hint.action === 'in' && hint.inWindow && slot && now <= slot.windows.inTo) {
    const w = slot.windows;
    const late = now > w.lateAfter;
    const rel = now < w.start ? `还有 ${minutesText(w.start - now)}` : late ? `已迟到 ${minutesText(now - w.start)}` : '已到上班时间';
    return { ...base, eyebrow: '上班', title: `${hhmm(slot.startMinute)} 上班 · ${slot.name}`, detail: rel, tone: late ? 'late' : 'normal', page: PUNCH_PAGE };
  }
  // 2. 下班卡、已到下班时间
  if (punch && hint && hint.action === 'out' && slot && now >= slot.windows.end && now <= slot.windows.outTo) {
    return { ...base, eyebrow: '下班', title: `${clockOfEpochMinute(slot.windows.end)} 下班 · 已到下班时间`, detail: slot.name, page: PUNCH_PAGE };
  }
  const duty = punch ? onDutySlot(punch, now) : null;
  // 3. 在班、巡场这一轮还没巡完
  if (duty && patrol && patrol.missing.length) {
    return {
      ...base,
      eyebrow: '巡场',
      title: `${patrol.roundText} · 还有 ${patrol.missing.length} 处没巡`,
      detail: '',
      lines: [patrol.missing.slice(0, 4).join('、') + (patrol.missing.length > 4 ? ' 等' : '')],
      page: '/pages/patrol/index',
    };
  }
  // 4. 在开饭时间里
  if (meal) {
    return {
      ...base,
      eyebrow: '吃饭',
      title: meal.window,
      detail: meal.dishes.length ? '' : '今天的菜单还没发布',
      lines: meal.dishes.length ? [meal.dishes.slice(0, 5).join(' · ')] : [],
      tone: 'calm',
      page: '/pages/meal/index',
    };
  }
  // 5. 在班（下班时间还没到）
  if (duty) {
    const early = hint && hint.action === 'out' && slot && now < slot.windows.end;
    return {
      ...base,
      eyebrow: '在班',
      title: `在班 · ${clockOfEpochMinute(duty.windows.end)} 下班`,
      detail: duty.name,
      tone: 'calm',
      page: PUNCH_PAGE,
      action: early ? { label: '提前下班', page: PUNCH_PAGE } : null,
    };
  }
  if (!punch || !hint) return { ...base, eyebrow: '考勤', title: '读不到今天的考勤', detail: '连上门店系统以后再看', tone: 'calm', page: PUNCH_PAGE };
  // 6、7. 休息、没有排班（门店系统的说法）
  if (hint.action === 'rest') return { ...base, eyebrow: '休息', title: '今天休息', detail: '这几天没有排班的，问问主管', tone: 'calm', page: '/pages/schedule/index' };
  // 8. 没进考勤组、缺卡、待打、打完：原样写门店系统的话，带出路
  if (hint.action === 'no_group') return { ...base, eyebrow: '考勤', title: hint.label, detail: hint.detail, page: PUNCH_PAGE };
  if (hint.action === 'done' && /缺卡/.test(hint.detail))
    return { ...base, eyebrow: '考勤', title: hint.label, detail: hint.detail, tone: 'late', page: '/pages/attendance/index', action: { label: '去补卡', page: '/pages/apply/index' } };
  return { ...base, eyebrow: '考勤', title: hint.label, detail: hint.detail, tone: 'calm', page: PUNCH_PAGE };
}

/** 今天的班次一行：「09:00–18:00 · 前厅早班」；没有排班为空 */
export function shiftLine(punch: PunchToday | null): string {
  if (!punch) return '';
  const mine = punch.slots.filter((s) => s.date === punch.today);
  return mine.map((s) => `${hhmm(s.startMinute)}–${s.endMinute <= s.startMinute ? '次日 ' : ''}${hhmm(s.endMinute)} · ${s.name}`).join('；');
}

export interface TodoRow {
  key: string;
  icon: string;
  text: string;
  sub: string;
  page: string;
  urgent: boolean;
}

export interface TodoInput {
  /** 手机上留着的、没收到回复的打卡 */
  pendingPunchAt: string | null;
  approvalsTodo: number;
  ccUnread: number;
  /** 今天有缺卡（门店系统的说法里有「缺卡」） */
  missedPunch: boolean;
  unsignedPayslips: { id: number; title: string }[];
  /** 我的申请被驳回、还没打开看过的（第二版；手机上存的旧数据没有这一项） */
  rejected?: { id: number; title: string }[];
  /** 必修快到期、已经逾期的（第二版） */
  dueSoon?: { kind: 'path' | 'course'; id: number; title: string; dueOn: string; overdue: boolean }[];
  /** 柚子信箱没看过的留言（管柚子信箱的同事，1.8.0） */
  mailboxUnread?: number;
  /** 本人负责的部门待整改回复的差评条数（差评公示 1.19.0） */
  csPendingReply?: number;
  /** 考勤组要人脸且未选择「不用人脸」时，人脸被退回或未录的待办状态 */
  faceAction?: 'rejected' | 'none' | null;
}

/** 被驳回多久以内的还提（太早的不提了） */
export const REJECTED_DAYS = 14;

/** 我的申请里被驳回、REJECTED_DAYS 天以内、这台手机上还没打开看过的 */
export function rejectedTodo(items: readonly ApprovalListItem[], seen: readonly number[], now: number = Date.now()): { id: number; title: string }[] {
  return items
    .filter((a) => a.status === 'rejected' && seen.indexOf(a.id) < 0 && a.finishedAt && now - Date.parse(a.finishedAt) <= REJECTED_DAYS * 86400000)
    .map((a) => ({ id: a.id, title: a.title }));
}

const md = (date: string) => `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8, 10))} 日`;

/** 待办：最急的在上面 */
export function todoRows(t: TodoInput): TodoRow[] {
  const rows: TodoRow[] = [];
  if (t.pendingPunchAt) rows.push({ key: 'pending', icon: 'punch', text: '上一次打卡没收到门店系统的回复', sub: `${t.pendingPunchAt} · 去确认，不会重复打`, page: PUNCH_PAGE, urgent: true });
  if (t.missedPunch) rows.push({ key: 'missed', icon: 'attendance', text: '今天有缺卡', sub: '可以提交补卡', page: '/pages/apply/index', urgent: true });
  if (t.faceAction === 'rejected') {
    rows.push({ key: 'faceRejected', icon: 'face', text: '人脸录入被退回，请重新录入', sub: '通过人事审核后才能刷脸打卡', page: '/pages/face/index', urgent: true });
  } else if (t.faceAction === 'none') {
    rows.push({ key: 'faceNeeded', icon: 'face', text: '请完成人脸录入', sub: '所在考勤组打卡需要刷脸（也可选择改用自拍）', page: '/pages/face/index', urgent: true });
  }
  const csPending = t.csPendingReply ?? 0;
  if (csPending > 0) {
    rows.push({
      key: 'csReply',
      icon: 'csReviews',
      text: `${csPending} 条本部门差评待你整改回复`,
      sub: '回复后自动更改消息状态并回传复核',
      page: '/pages/cs-board/index?scope=mine&only=pending',
      urgent: true,
    });
  }
  if (t.approvalsTodo > 0) rows.push({ key: 'approvals', icon: 'approvals', text: `待我审批 ${t.approvalsTodo} 件`, sub: '', page: '/pages/approvals/index', urgent: false });
  if (t.unsignedPayslips.length === 1)
    rows.push({ key: 'payslip', icon: 'payslips', text: `${t.unsignedPayslips[0]!.title}待确认`, sub: '', page: `/pages/payslip/index?id=${t.unsignedPayslips[0]!.id}`, urgent: false });
  else if (t.unsignedPayslips.length > 1) rows.push({ key: 'payslip', icon: 'payslips', text: `${t.unsignedPayslips.length} 张工资条待确认`, sub: '', page: '/pages/payslips/index', urgent: false });
  const due = t.dueSoon ?? [];
  if (due.length === 1) {
    const d = due[0]!;
    rows.push({
      key: 'due',
      icon: 'academy',
      text: `必修「${d.title}」${d.overdue ? '已过截止' : `${md(d.dueOn)}截止`}`,
      sub: d.overdue ? `${md(d.dueOn)}截止的，抓紧学完` : '还没学完',
      page: d.kind === 'path' ? `/pages/academy-path/index?id=${d.id}` : `/pages/academy-course/index?id=${d.id}`,
      urgent: d.overdue,
    });
  } else if (due.length > 1) {
    const late = due.filter((d) => d.overdue).length;
    rows.push({ key: 'due', icon: 'academy', text: `${due.length} 门必修快到期`, sub: late ? `${late} 门已过截止` : '', page: '/pages/learn/index', urgent: late > 0 });
  }
  const rejected = t.rejected ?? [];
  if (rejected.length === 1) rows.push({ key: 'rejected', icon: 'approvals', text: `「${rejected[0]!.title}」被驳回了`, sub: '看看原因，改了可以重新提交', page: `/pages/approval/index?id=${rejected[0]!.id}`, urgent: false });
  else if (rejected.length > 1) rows.push({ key: 'rejected', icon: 'approvals', text: `${rejected.length} 张申请被驳回了`, sub: '看看原因，改了可以重新提交', page: '/pages/approvals/index?box=mine', urgent: false });
  if (t.ccUnread > 0) rows.push({ key: 'cc', icon: 'approvals', text: `抄送我的 ${t.ccUnread} 条没看`, sub: '', page: '/pages/approvals/index?box=cc', urgent: false });
  const mail = t.mailboxUnread ?? 0;
  if (mail > 0) rows.push({ key: 'mailbox', icon: 'mailbox', text: `柚子信箱有 ${mail > 99 ? '99+' : mail} 条新留言`, sub: '员工在「跟柚子说」里写的', page: '/pages/mailbox/index', urgent: false });
  return rows;
}

/** 首页「扫一扫」扫到的码去哪 */
export type ScanRoute = { kind: 'patrol'; code: string } | { kind: 'meal'; code: string } | { kind: 'refuse'; message: string };

export function routeScan(raw: string, can: { patrol: boolean; canteenScan: boolean }, parse: { patrol: (s: string) => string | null; isMeal: (s: string) => boolean }): ScanRoute {
  const text = (raw || '').trim();
  const patrol = parse.patrol(text);
  if (patrol && text.length >= 12 && !parse.isMeal(text)) {
    return can.patrol ? { kind: 'patrol', code: patrol } : { kind: 'refuse', message: '这是巡场的场所码：巡场只有保安部能用' };
  }
  if (parse.isMeal(text)) return can.canteenScan ? { kind: 'meal', code: text.toUpperCase() } : { kind: 'refuse', message: '这是饭卡码：请给管核餐的同事扫' };
  return { kind: 'refuse', message: '这不是店里的码' };
}

export interface MealWindowLite {
  meal: string;
  start: string;
  end: string;
  enabled: boolean;
}

/**
 * 此刻卡的「吃饭」与「今天」里的菜一行（每次画都按本机时钟重算，不靠取数据时的结果）：
 *   · 在开饭时间里、这一餐还没打卡：吃饭卡写这一餐与它的菜；
 *   · 菜一行：正在开饭的那一餐，不然今天下一餐；都没有为空。
 */
export function mealOfNow(
  meals: readonly MealWindowLite[],
  hhmm: string,
  today: string,
  dishes: Record<string, string[]>,
  checked: { meal: string; date: string; checkedIn: boolean } | null,
): { meal: MealNow | null; menuLine: string } {
  const w = mealNow(meals, hhmm);
  // 跨零点的一餐（例如 22:00–01:00）过了零点还算开饭那天的（与门店系统 mealAt 同一个算法）；那一天的菜手机上没有，不写菜
  const mealDate = w && w.start > w.end && hhmm < w.end ? shiftDate(today, -1) : today;
  const eaten = !!w && !!checked && checked.checkedIn && checked.meal === w.meal && checked.date === mealDate;
  const meal = w && !eaten ? { window: mealWindowText(w), dishes: mealDate === today ? (dishes[w.meal] ?? []) : [] } : null;
  const order = meals.filter((m) => m.enabled).sort((a, b) => a.start.localeCompare(b.start));
  const nextMeal = w ?? order.find((m) => m.start > hhmm && (dishes[m.meal] ?? []).length > 0) ?? null;
  const list = nextMeal ? (dishes[nextMeal.meal] ?? []) : [];
  const menuLine = nextMeal && list.length ? `${MEAL_LABELS[nextMeal.meal] ?? ''}：${list.slice(0, 4).join(' · ')}` : '';
  return { meal, menuLine };
}
