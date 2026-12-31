// 技师手机端接口与纯展示辅助（员工小程序 1.18.0，docs/TECH_MOBILE.md）：
//   · 走员工小程序端口白名单直通 /api/staffmp/tech-mobile/*，统一自动附加一人一机设备请求头；
//   · 写操作（确认接钟、婉拒、提交换机审批、提交提成申诉）全部携带 UUID 幂等操作编号。

import type { CommissionRules } from '../../../src/shared/clockroom';
import type { StaffMpEntryKey } from '../../../src/shared/staffmp';
import type {
  TechMobileBookingItem,
  TechMobileCommissionPeriod,
  TechMobileCommissionView,
  TechMobileDashboard,
  TechMobilePendingDispatch,
  TechMobileRebindRow,
  TechMobileReminderItem,
  TechMobileSessionItem,
} from '../../../src/shared/tech-mobile';
import { call } from './api';
import { deviceHeaders, getDeviceIdentity } from './device';
import { yuan } from './money';
import type { PendingOp } from './pending';
import { uuid } from './uuid';

export const TECH_MOBILE_LOCKED_TEXT = '「技师」功能仅面向保健部管理与员工及高级管理者开放。如需开通使用，请联系保健部负责人或人事在 WCP「岗位权限」中调整岗位与权限。';

export const DECLINE_REASON_CHIPS = ['身体不适，暂不能上钟', '与现有排钟冲突', '该项目非本人服务范围', '客人要求更换技师', '其他原因'] as const;

export const REBIND_REASON_CHIPS = ['更换新手机', '原手机损坏无法使用', '原手机遗失', '重装微信或清除缓存', '其他原因'] as const;

/** 提前下钟阈值与原因规则（照抄主线 src/shared/clockroom.ts，小程序只能 import type 主线 src/shared） */
export const EARLY_FINISH_THRESHOLD_MINUTES = 5;
export const EARLY_FINISH_REASON_MIN = 2;
export const EARLY_FINISH_REASON_MAX = 200;
export const EARLY_FINISH_REASON_CHIPS = ['客人要求提前结束', '客人有急事需离开', '客人身体不适', '改换其他项目或技师'] as const;

export const TECH_STATE_LABELS: Record<string, string> = {
  off: '未上牌',
  idle: '空闲待派',
  waiting: '待上钟',
  serving: '服务中',
  paused: '暂停中',
  away: '暂离',
  leave: '休假中',
  stopped: '停牌',
};

export const SESSION_STATUS_LABELS: Record<string, string> = {
  waiting: '待上钟',
  serving: '服务中',
  done: '已下钟',
  cancelled: '已取消',
  rejected: '已退钟',
  voided: '已作废',
};

export const CALL_TYPE_LABELS: Record<string, string> = {
  rotation: '排钟',
  designated: '点钟',
  extension: '加钟',
  call: '扩钟',
};

export const CONFIRM_STATUS_LABELS: Record<string, string> = {
  pending: '待本人确认',
  confirmed: '已确认 · 等待客人到店',
  declined: '已婉拒 · 已回传钟房',
};

export const REBIND_STATUS_LABELS: Record<string, string> = {
  pending: '待审批',
  approved: '已批准',
  rejected: '已驳回',
  withdrawn: '已撤回',
};

export const DISPUTE_STATUS_LABELS: Record<string, string> = {
  open: '待复核',
  resolved: '已复核处理',
  rejected: '已驳回',
};

export const PERIOD_LABELS: Record<TechMobileCommissionPeriod, string> = {
  today: '今日',
  week: '近 7 天',
  month: '本月',
};

/** 入口门禁判断（纯函数，单元测试核对） */
export function techMobileEntryOpen(entries: readonly StaffMpEntryKey[]): boolean {
  return entries.indexOf('techMobileHub') >= 0;
}

/** 格式化 ISO 时刻 → HH:mm */
export function formatShortTime(isoStr: string | null | undefined): string {
  if (!isoStr) return '—';
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return '—';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 格式化 ISO 时刻 → M/D HH:mm */
export function formatDateTimeShort(isoStr: string | null | undefined): string {
  if (!isoStr) return '—';
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return '—';
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 营业日加减天数（YYYY-MM-DD） */
export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !isFinite(n))) return isoDate;
  const d = new Date(Date.UTC(parts[0]!, parts[1]! - 1, parts[2]!));
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

/** 将分格式化为带 ¥ 的展示串 */
export function yuanText(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '—';
  return `¥${yuan(cents)}`;
}

/** 概括当前门店生效的提成规则（给手机端「提成规则」卡片展示，只读；同步两档专业/资深与扩钟固定提成） */
export function summarizeCommissionRules(rules: CommissionRules): string[] {
  const lines: string[] = [];
  const isV2 = (rules.calcVersion ?? 1) >= 2;
  const callBonus = typeof rules.callBonus === 'number' && rules.callBonus > 0 ? rules.callBonus : 0;
  const hasPerMinute = !!(rules.perMinute && rules.perMinute.boards.length > 0);

  if (hasPerMinute && rules.perMinute) {
    const hasClock = rules.perMinute.boards.some((b) => b.unit === 'clock');
    const names = rules.perMinute.boards
      .map((b) => {
        const unit = b.unit === 'clock' ? '/钟' : '/分';
        return b.professional === b.premium
          ? `${b.name}（¥${yuan(b.professional)}${unit}）`
          : `${b.name}（专业 ¥${yuan(b.professional)}${unit} · 资深 ¥${yuan(b.premium)}${unit}）`;
      })
      .join('；');
    lines.push(`${hasClock ? '板块提成：' : '按分钟板块提成：'}${names}`);
    if (isV2 && callBonus > 0) {
      lines.push(`扩钟提成：每钟另加 ¥${yuan(callBonus)}（结账后需在「扩钟提成」页确认金额）`);
    }
    if (rules.base.kind === 'fixed') {
      const parts = [
        rules.base.perClock.professional !== undefined ? `专业 ¥${yuan(rules.base.perClock.professional)}` : '',
        rules.base.perClock.premium !== undefined ? `资深 ¥${yuan(rules.base.perClock.premium)}` : '',
      ].filter(Boolean);
      if (parts.length > 0) lines.push(`未归板块兜底（两档固定）：${parts.join(' / ')}`);
    }
  } else {
    if (rules.base.kind === 'percent') {
      lines.push(`基础提成：项目实收的 ${(rules.base.rateBp / 100).toFixed(1).replace(/\.0$/, '')}%`);
    } else {
      const pro = rules.base.perClock.professional ?? rules.base.perClock.standard;
      const prem = rules.base.perClock.premium;
      const parts = [pro !== undefined ? `专业 ¥${yuan(pro)}` : '', prem !== undefined ? `资深 ¥${yuan(prem)}` : ''].filter(Boolean);
      lines.push(`基础提成（两档固定）：${parts.join(' / ') || '按门店规则'}`);
    }
    if (rules.designatedBonus > 0) {
      lines.push(`点钟奖励：每单加 ¥${yuan(rules.designatedBonus)}`);
    }
    if (callBonus > 0) {
      lines.push(`扩钟提成：每钟另加 ¥${yuan(callBonus)}`);
    }
  }
  const itemCount = Object.keys(rules.items || {}).length;
  if (itemCount > 0) {
    lines.push(`另含 ${itemCount} 项单项目专项提成规则，按前台结账当时版本自动核算。`);
  }
  lines.push('提成口径与财务/技师提成绩效一致，手机端只读；如有异议可点击对应明细提交申诉。');
  return lines;
}

/** 计算服务中钟单距离计划结束的剩余时间与是否需要填写提前结束原因（> 5 分钟必填；含暂停顺延，与主线 earlyFinishCheckOf 同口径） */
export function calcEarlyFinish(
  s: { startedAt?: string | null; minutes: number; pausedSeconds?: number; pausedAt?: string | null; plannedEnd?: string | null },
  nowMs = Date.now(),
): { remainingMs: number; remainingMinutes: number; requiresReason: boolean } {
  let endMs: number | null = null;
  if (s.startedAt) {
    const startMs = Date.parse(s.startedAt);
    if (isFinite(startMs)) {
      const pausedSavedMs = (s.pausedSeconds ?? 0) * 1000;
      const activePauseMs = s.pausedAt ? Math.max(0, nowMs - Date.parse(s.pausedAt)) : 0;
      endMs = startMs + s.minutes * 60000 + pausedSavedMs + (isFinite(activePauseMs) ? activePauseMs : 0);
    }
  } else if (s.plannedEnd) {
    const parsed = Date.parse(s.plannedEnd);
    if (isFinite(parsed)) endMs = parsed;
  }
  if (endMs === null) return { remainingMs: 0, remainingMinutes: 0, requiresReason: false };
  const remainingMs = Math.max(0, endMs - nowMs);
  const remainingMinutes = Math.ceil(remainingMs / 60000);
  return {
    remainingMs,
    remainingMinutes,
    requiresReason: remainingMs > EARLY_FINISH_THRESHOLD_MINUTES * 60000,
  };
}

/** 计算开房派单 5 分钟接钟剩余倒计时（MM:SS） */
export function formatDispatchCountdown(deadlineIso: string, nowMs = Date.now()): { leftSeconds: number; text: string; expired: boolean } {
  const targetMs = Date.parse(deadlineIso);
  if (!isFinite(targetMs)) return { leftSeconds: 0, text: '00:00', expired: true };
  const leftSeconds = Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
  const mins = Math.floor(leftSeconds / 60);
  const secs = leftSeconds % 60;
  return {
    leftSeconds,
    text: `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`,
    expired: leftSeconds <= 0,
  };
}

/** 紧急接钟长震动（静默容错，真机触发物理马达震动） */
export function vibrateUrgent(): void {
  try {
    wx.vibrateLong({ fail: () => {} });
  } catch {
    // 模拟器或不支持震动的环境跳过
  }
}

// ── API 读取封装（全部自动附带一人一机设备请求头） ──

export const loadTechMobileHome = () => call<TechMobileDashboard>('GET', '/tech-mobile/home', undefined, deviceHeaders());

export const loadPendingDispatches = () =>
  call<{ serverTime: string; dispatches: TechMobilePendingDispatch[] }>('GET', '/tech-mobile/dispatches/pending', undefined, deviceHeaders());

export const loadMyBookings = (filter: 'all' | 'pending' | 'confirmed' | 'declined' = 'all') =>
  call<{ bookings: TechMobileBookingItem[] }>('GET', `/tech-mobile/bookings?filter=${filter}`, undefined, deviceHeaders());

export const loadMySessions = (date?: string) =>
  call<{ date: string; today: string; sessions: TechMobileSessionItem[] }>(
    'GET',
    date ? `/tech-mobile/sessions?date=${encodeURIComponent(date)}` : '/tech-mobile/sessions',
    undefined,
    deviceHeaders(),
  );

export const loadMyReminders = () => call<{ items: TechMobileReminderItem[] }>('GET', '/tech-mobile/reminders', undefined, deviceHeaders());

export const loadMyCommission = (period: TechMobileCommissionPeriod = 'today') =>
  call<TechMobileCommissionView>('GET', `/tech-mobile/commission?period=${period}`, undefined, deviceHeaders());

export const loadRebindApprovals = () => call<{ requests: TechMobileRebindRow[] }>('GET', '/tech-mobile/rebind-approvals', undefined, deviceHeaders());

// ── 写操作「结果待确认」请求构造器（提交前由 sendPending 持久化原编号、原请求体与设备头并读回核对） ──

export function buildBindDeviceOp(staffId: number, clientKey = uuid()): PendingOp {
  const id = getDeviceIdentity();
  return {
    staffId,
    kind: 'tech_device_bind',
    key: clientKey,
    path: '/tech-mobile/device/bind',
    body: { deviceKey: id.deviceKey, deviceModel: id.deviceModel, deviceOs: id.deviceOs },
    headers: deviceHeaders(),
    at: Date.now(),
    label: `绑定本机（${id.deviceModel || '工作手机'}）`,
  };
}

export function buildConfirmBookingOp(
  staffId: number,
  booking: { id: number; version: number; bookingNo: string; itemName: string },
  clientKey = uuid(),
): PendingOp {
  return {
    staffId,
    kind: 'tech_booking_confirm',
    ref: booking.id,
    key: clientKey,
    path: `/tech-mobile/bookings/${booking.id}/confirm`,
    body: { clientKey, expectedVersion: booking.version },
    headers: deviceHeaders(),
    at: Date.now(),
    label: `确认接钟 ${booking.bookingNo}（${booking.itemName}）`,
  };
}

export function buildDeclineBookingOp(
  staffId: number,
  booking: { id: number; version: number; bookingNo: string; itemName: string },
  reason: string,
  note: string,
  clientKey = uuid(),
): PendingOp {
  return {
    staffId,
    kind: 'tech_booking_decline',
    ref: booking.id,
    key: clientKey,
    path: `/tech-mobile/bookings/${booking.id}/decline`,
    body: { clientKey, expectedVersion: booking.version, reason, note },
    headers: deviceHeaders(),
    at: Date.now(),
    label: `婉拒预约 ${booking.bookingNo}（${reason.slice(0, 10)}）`,
  };
}

export function buildAcceptDispatchOp(
  staffId: number,
  dispatch: { sessionId: number; sessionNo: string; itemName: string; roomCode: string | null },
  clientKey = uuid(),
): PendingOp {
  const room = dispatch.roomCode ? `${dispatch.roomCode} 房 · ` : '';
  return {
    staffId,
    kind: 'tech_dispatch_accept',
    ref: dispatch.sessionId,
    key: clientKey,
    path: `/tech-mobile/dispatches/${dispatch.sessionId}/accept`,
    body: { clientKey },
    headers: deviceHeaders(),
    at: Date.now(),
    label: `立即接钟 ${room}${dispatch.itemName}（${dispatch.sessionNo}）`,
  };
}

export function buildStartSessionOp(
  staffId: number,
  session: { id: number; sessionNo: string; itemName: string; roomCode: string | null },
  tagCode: string,
  clientKey = uuid(),
): PendingOp {
  const room = session.roomCode ? `${session.roomCode} · ` : '';
  return {
    staffId,
    kind: 'tech_session_start',
    ref: session.id,
    key: clientKey,
    path: `/tech-mobile/sessions/${session.id}/start`,
    body: { clientKey, tagCode: tagCode.trim() },
    headers: deviceHeaders(),
    at: Date.now(),
    label: `到岗上钟 ${room}${session.itemName}（${session.sessionNo}）`,
  };
}

export function buildFinishSessionOp(
  staffId: number,
  session: { id: number; sessionNo: string; itemName: string; roomCode: string | null },
  reason: string,
  clientKey = uuid(),
): PendingOp {
  const room = session.roomCode ? `${session.roomCode} · ` : '';
  const trimmed = reason.trim();
  return {
    staffId,
    kind: 'tech_session_finish',
    ref: session.id,
    key: clientKey,
    path: `/tech-mobile/sessions/${session.id}/finish`,
    body: trimmed ? { clientKey, reason: trimmed } : { clientKey },
    headers: deviceHeaders(),
    at: Date.now(),
    label: `结束下钟 ${room}${session.itemName}（${session.sessionNo}）`,
  };
}

export function buildDisputeOp(
  staffId: number,
  input: { billLineId: number | null; summary: string; note: string },
  clientKey = uuid(),
): PendingOp {
  const ref = input.billLineId ?? 'general';
  return {
    staffId,
    kind: 'tech_dispute_submit',
    ref,
    key: clientKey,
    path: '/tech-mobile/disputes',
    body: {
      clientKey,
      billLineId: input.billLineId,
      summary: input.summary,
      note: input.note,
    },
    headers: deviceHeaders(),
    at: Date.now(),
    label: `提成异议申诉「${input.note.slice(0, 12)}${input.note.length > 12 ? '…' : ''}」`,
  };
}

export function buildRebindSubmitOp(staffId: number, reason: string, clientKey = uuid()): PendingOp {
  const id = getDeviceIdentity();
  return {
    staffId,
    kind: 'tech_rebind_submit',
    key: clientKey,
    path: '/tech-mobile/device/rebind-request',
    body: {
      clientKey,
      reason,
      newDeviceKey: id.deviceKey,
      newDeviceModel: id.deviceModel,
      newDeviceOs: id.deviceOs,
    },
    headers: deviceHeaders(),
    at: Date.now(),
    label: `提交换机审批「${reason.slice(0, 12)}${reason.length > 12 ? '…' : ''}」`,
  };
}

export function buildRebindWithdrawOp(staffId: number, requestId: number, clientKey = uuid()): PendingOp {
  return {
    staffId,
    kind: 'tech_rebind_withdraw',
    ref: requestId,
    key: clientKey,
    path: `/tech-mobile/device/rebind-requests/${requestId}/withdraw`,
    body: {},
    headers: deviceHeaders(),
    at: Date.now(),
    label: `撤回换机申请 #${requestId}`,
  };
}

export function buildRebindDecideOp(
  staffId: number,
  requestId: number,
  staffName: string,
  decision: 'approve' | 'reject',
  note: string,
  clientKey = uuid(),
): PendingOp {
  return {
    staffId,
    kind: 'tech_rebind_decide',
    ref: requestId,
    key: clientKey,
    path: `/tech-mobile/rebind-approvals/${requestId}/decide`,
    body: { decision, note },
    headers: deviceHeaders(),
    at: Date.now(),
    label: `${decision === 'approve' ? '批准' : '驳回'}${staffName}换机申请`,
  };
}
