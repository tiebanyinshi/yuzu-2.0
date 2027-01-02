// 包房技师终端（店主 2026-12-09，docs/ROOM_TERMINAL.md）：每间技师房一台小维智能面板（显示区 155 × 88 毫米，按 1024 × 600 横屏做，BT4 / BT12），
// 2026-12-14 起（店主《技师板块包房终端需求》）全店共用一个终端号（岗位「包房终端」的账号）：每台设备用它登录后在设备上选房型、房号绑一间房。技师到房核对上钟、加钟（确认后 5 秒内可撤销）、暂停计时、呼叫服务、看只读账单；
// 换技师 / 换项目 / 换房提交给钟房确认（BT1）；退钟、加项目店主 2026-12-10 定为从终端去掉、由钟房直接办（BT11）。
// 终端上不显示提成（BT3），不收款、不改价。

import type { ExtendOption } from './clockroom';

/** 申请的全部种类：库里与列表认这几种（退钟、加项目是 2026-12-10 以前终端提交的，旧申请照常显示、照常能办） */
export const TERMINAL_REQUEST_KINDS = ['transfer', 'change_item', 'move_room', 'void', 'add_item'] as const;
export type TerminalRequestKind = (typeof TERMINAL_REQUEST_KINDS)[number];
/** 终端现在能提交的（BT1、BT11）：退钟、加项目由钟房直接办，终端不再提交 */
export const TERMINAL_SUBMIT_KINDS = ['transfer', 'change_item', 'move_room'] as const satisfies readonly TerminalRequestKind[];
export type TerminalSubmitKind = (typeof TERMINAL_SUBMIT_KINDS)[number];
export function isTerminalSubmitKind(k: string): k is TerminalSubmitKind {
  return (TERMINAL_SUBMIT_KINDS as readonly string[]).includes(k);
}
export const TERMINAL_REQUEST_LABELS: Record<TerminalRequestKind, string> = {
  transfer: '换技师',
  change_item: '换项目',
  move_room: '换房',
  void: '退钟',
  add_item: '加项目',
};
/** 每种申请的常用原因（终端上点一下填进去，也可以自己写） */
export const TERMINAL_REQUEST_REASONS: Record<TerminalSubmitKind, readonly string[]> = {
  transfer: ['客人要求换技师', '手法不合适', '技师身体不适'],
  change_item: ['客人想换项目', '项目不适合客人'],
  move_room: ['房间设施问题', '客人要求换房', '温度不合适'],
};
export const TERMINAL_REQUEST_STATUSES = ['pending', 'done', 'rejected', 'cancelled'] as const;
export type TerminalRequestStatus = (typeof TERMINAL_REQUEST_STATUSES)[number];
export const TERMINAL_REQUEST_STATUS_LABELS: Record<TerminalRequestStatus, string> = {
  pending: '等钟房处理',
  done: '钟房已处理',
  rejected: '钟房驳回',
  cancelled: '已撤回',
};

/**
 * 呼叫服务。12.13 起（技师需求汇总·功能优化 1 第 2 条，docs/TECH_1213.md 第 3 节）不再分类别：终端只有一个「呼叫服务顾问」，
 * 库里记原来「服务台」那一类（service，TO2）；前台、水吧、保洁是以前的呼叫，照常显示、照常能响应，新的不再收
 */
export const SERVICE_CALL_TARGETS = ['front', 'bar', 'cleaning', 'service'] as const;
export type ServiceCallTarget = (typeof SERVICE_CALL_TARGETS)[number];
export const SERVICE_CALL_TARGET_LABELS: Record<ServiceCallTarget, string> = { front: '前台', bar: '水吧', cleaning: '保洁', service: '服务顾问' };
/** 现在唯一能呼叫的一类 */
export const UNIFIED_CALL_TARGET = 'service' satisfies ServiceCallTarget;
/** 统一呼叫按钮与弹窗名称（店主 2026-12-18 定由「呼叫服务顾问」更名为「一键呼叫服务」） */
export const CALL_BUTTON_LABEL = '一键呼叫服务';

/** 康美养生页右上角的呼叫提示：「208房一键呼叫服务」（房号本来就以「房」结尾的不再加） */
export const callAlertText = (roomCode: string) => `${roomCode}${roomCode.endsWith('房') ? '' : '房'}${CALL_BUTTON_LABEL}`;
export const SERVICE_CALL_STATUSES = ['pending', 'acked', 'done', 'cancelled'] as const;
export type ServiceCallStatus = (typeof SERVICE_CALL_STATUSES)[number];
export const SERVICE_CALL_STATUS_LABELS: Record<ServiceCallStatus, string> = { pending: '待响应', acked: '已响应', done: '已完成', cancelled: '已取消' };

/** 暂停计时的常用原因 */
export const PAUSE_REASONS = ['客人去洗手间', '客人接电话', '客人临时休息', '客人去吃东西'] as const;

/** 加钟确认后，多少秒内可以撤销（这段时间请求还没发出去，撤销不记账） */
export const EXTEND_UNDO_SECONDS = 5;
/** 终端多少秒没来取数据，后台记离线 */
export const TERMINAL_OFFLINE_SECONDS = 60;

/** 在设备上绑房间要在用终端号登录以后这几分钟内（绑定就是「用终端号确认这台设备属于哪间房」：登录久了的设备换房间要重新登录） */
export const BIND_LOGIN_MINUTES = 15;
/** 设备钥匙的 Cookie（服务端只存 sha256；只发给 /api/room-terminal 下的接口） */
export const ROOM_TERMINAL_DEVICE_COOKIE = 'yuzu_room_terminal';
/** 设备钥匙：设备绑房间时自己生成的 32 字节随机数（base64url，43 位） */
export const DEVICE_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const MAX_TERMINAL_REASON = 60;
export const MAX_TERMINAL_NOTE = 40;

/** 终端上的一张钟单（这间房里还没结束的） */
export interface TerminalSession {
  id: number;
  sessionNo: string;
  technicianId: number;
  techNo: string;
  techName: string;
  visitId: number;
  /** 客人的手牌号：上钟前技师要当面向客人核对、自己填（与到房核对一样不带入），所以待上钟的为空；上了钟的只露后两位（见 maskTag） */
  tagHint: string;
  itemId: number;
  itemName: string;
  callType: 'designated' | 'rotation' | 'call';
  clocks: number;
  minutes: number;
  status: 'waiting' | 'serving';
  createdAt: string;
  startedAt: string | null;
  /** 正在暂停的这一次从什么时候起；没在暂停为 null */
  pausedAt: string | null;
  /** 正在暂停的这一次的编号（恢复计时要带上：只结束这一次，旧的恢复请求重提碰不到以后的暂停）；没在暂停为 null */
  pauseId: number | null;
  /** 已结束的几次暂停一共多少秒 */
  pausedSeconds: number;
  /** 计划下钟（含暂停顺延到此刻）；没上钟为 null */
  plannedEnd: string | null;
  /** 原项目再加一钟的价格（分）；没有有效挂账为 null（加不了钟） */
  unitPrice: number | null;
  /** 原项目每一钟几分钟 */
  perClockMinutes: number;
  /** 单双钟属性（项目标了钟型的按标的；没标的 ≤ 单双钟分界为 single，否则 double） */
  clockCategory?: 'single' | 'double';
  /** 单双钟加钟可选项（单钟 1 项原价原时长；双钟 2 项：加单钟半价半时长 / 加双钟原价全时长） */
  extendOptions?: ExtendOption[];
}

export interface TerminalRequest {
  id: number;
  sessionId: number;
  sessionNo: string;
  techLabel: string;
  kind: TerminalRequestKind;
  reason: string;
  detail: string;
  status: TerminalRequestStatus;
  createdAt: string;
  handledAt: string | null;
  handledByName: string | null;
  handleNote: string;
}

export interface ServiceCall {
  id: number;
  spaceId: number;
  /** 房号（床位号或空间编码）：弹窗写「208房呼叫服务顾问」 */
  roomCode: string;
  roomLabel: string;
  target: ServiceCallTarget;
  note: string;
  status: ServiceCallStatus;
  createdAt: string;
  ackedAt: string | null;
  ackedByName: string | null;
  closedAt: string | null;
}

export interface TerminalRoom {
  id: number;
  code: string;
  displayName: string;
  label: string;
  businessType: string;
  capacity: number | null;
  floorCode: string;
}

/** 这台设备能不能绑房间、换房间（终端整页带着，页面按它决定绑定按钮能不能点） */
export interface TerminalDeviceState {
  /** 登录的账号（终端号） */
  account: string;
  /** 能不能现在在这台设备上绑（换）房间 */
  canBind: boolean;
  /** 不能绑的原因：不是终端号、登录太久要重新登录、这个账号还按旧做法绑着；能绑为 null */
  blocked: null | 'not_terminal_account' | 'relogin' | 'legacy';
  /** 登录以后还剩几秒可以绑（canBind 时才有，页面提示「请在 N 分钟内选好」） */
  bindSecondsLeft: number | null;
}

/** 绑房间时选的一个房号 */
export interface TerminalBindRoom extends TerminalRoom {
  /** 这间房已经有终端（在用的）：换成这台要确认；没有为 null */
  taken: { online: boolean; lastSeenAt: string | null; legacy: boolean } | null;
}
/** 绑房间时的一个房型（房态中心的房型；没归到房型的按业态） */
export interface TerminalBindType {
  key: string;
  label: string;
  rooms: TerminalBindRoom[];
}
/** GET /api/room-terminal/rooms：设备绑房间（换房间）时先选房型、再选房号；device 是现在能不能绑 */
export interface TerminalBindOptions {
  serverTime: string;
  device: TerminalDeviceState;
  types: TerminalBindType[];
}

/** GET /api/room-terminal：终端整页的数据 */
export interface TerminalView {
  serverTime: string;
  /** 这台设备没绑房间为 null；byDevice：按设备绑的（false 是 2026-12-14 以前在后台按账号绑的旧做法） */
  terminal: { id: number; note: string; byDevice: boolean } | null;
  room: TerminalRoom | null;
  sessions: TerminalSession[];
  requests: TerminalRequest[];
  calls: ServiceCall[];
  /** 这间房当前是否有在用订单（开着的登记单、未结束的钟单或开着的使用单），供包房钟控右侧呼叫记录显示口径使用 */
  orderActive?: boolean;
}

/** 只读账单的一行 */
export interface TerminalBillLine {
  id: number;
  tagHint: string;
  name: string;
  quantity: number;
  amount: number;
  technician: string | null;
  postedAt: string;
}
export interface TerminalBill {
  lines: TerminalBillLine[];
  total: number;
}

/** 后台「技师 → 包房终端」的一台终端 */
export interface TerminalRow {
  id: number;
  staffId: number;
  /** 终端号（设备是用哪个账号绑的；旧做法时是那间房专用的账号） */
  account: string;
  accountName: string;
  /** 按设备绑的（false：2026-12-14 以前在后台按账号绑的旧做法，解绑以后在设备上用终端号重新绑） */
  byDevice: boolean;
  room: TerminalRoom;
  note: string;
  online: boolean;
  lastSeenAt: string | null;
  sessions: { id: number; sessionNo: string; techNo: string; techName: string; itemName: string; status: 'waiting' | 'serving'; plannedEnd: string | null; paused: boolean }[];
  createdAt: string;
}

export interface TerminalAdminRequest extends TerminalRequest {
  roomLabel: string;
  spaceId: number;
}

export interface TerminalAdminView {
  serverTime: string;
  terminals: TerminalRow[];
  requests: TerminalAdminRequest[];
  calls: ServiceCall[];
  /** 正在暂停的钟（钟房能替终端恢复） */
  paused: { sessionId: number; pauseId: number; sessionNo: string; roomLabel: string; techLabel: string; pausedAt: string; reason: string }[];
  /** 终端号（有「维护技师名册」权限才给）：岗位「包房终端」的账号、各绑了几台设备；legacyRoom 是旧做法按账号绑着的房间 */
  accounts: { id: number; username: string; displayName: string; devices: number; legacyRoom: string | null }[] | null;
}

/** GET /api/room-terminals/calls/live：康美养生页的呼叫弹窗（长轮询，TO3）。version 没变时服务端最多等 LIVE_CALL_WAIT_SECONDS 秒再回 */
export interface ServiceCallLive {
  serverTime: string;
  version: string;
  /** 还没完成的呼叫，与最近 2 小时完成、取消的（弹窗上写「已由 ×× 响应」用） */
  calls: ServiceCall[];
}
export const LIVE_CALL_WAIT_SECONDS = 20;

/** 手牌号只露后两位：房间里的屏幕客人看得到 */
export const maskTag = (code: string) => (code.length <= 2 ? code : `${'•'.repeat(Math.min(4, code.length - 2))}${code.slice(-2)}`);
