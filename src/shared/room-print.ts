// 康美部 80mm 票据打印共享数据结构（2026-12-20，开房派钟单 / 排队等房凭条 / 到号领位单 / 包房派对房开房单 / 留夜确认单）。
// 只读打印契约，服务端在只读快照中按门店与岗位权限裁剪（FT-13 康美脱敏口径：不具看账权限时不返回消费金额）。

import type { PriceTier } from './catalog';
import type { RegistrationKind } from './room-center';
import type { RoomWaitStatus } from './room-waits';
import type { CallType } from './technicians';

/** 康美开房单里的一张钟单 */
export interface RoomOpenPrintSession {
  id: number;
  sessionNo: string;
  itemName: string;
  tier: PriceTier | null;
  clocks: number;
  minutes: number;
  callType: CallType;
  techNo: string;
  techName: string;
  status: 'waiting' | 'serving' | 'done';
  needsTagCheck: boolean;
  /** 具有看账权限时返回（分）；康美只看房态/安排岗返回 null */
  amount: number | null;
}

/** 康美开房单里的一位客人 */
export interface RoomOpenPrintGuest {
  registrationId: number | null;
  visitId: number;
  tagCode: string;
  guestName: string | null;
  memberGradeLabel: string | null;
  sellerNo: string;
  sellerName: string;
  note: string;
  overnight: boolean;
  kind: RegistrationKind;
  vip: boolean;
  priorityProtected: boolean;
  since: string;
  pending: { itemName: string; tier: PriceTier | null; quantity: number } | null;
  sessions: RoomOpenPrintSession[];
}

/** 康美开房单里的一间房（一次批量开房跨多间时，每间房独立成一页小票） */
export interface RoomOpenPrintRoom {
  spaceId: number;
  code: string;
  name: string;
  floor: string;
  categoryName: string;
  businessType: string;
  capacity: number | null;
  docNo: string;
  openedAt: string;
  sellerText: string;
  guests: RoomOpenPrintGuest[];
  /** 具有看账权限时返回本次房内有效钟单合计（分）；否则为 null */
  totalAmount: number | null;
}

export interface RoomOpenPrintData {
  rooms: RoomOpenPrintRoom[];
  serverTime: string;
}

/** 排队等房凭条（status = waiting）与排房到号领位单（status = held）共用数据结构 */
export interface RoomWaitPrintData {
  id: number;
  waitNo: string;
  status: RoomWaitStatus;
  /** 在目标房型桶内按 VIP 2:1 + 优先保护规则算出的当前排位（1 起）；已留房时为 1 */
  position: number;
  /** 该目标房型当前仍在等候的总人数 */
  queueTotal: number;
  visitId: number;
  tagCode: string;
  guestName: string | null;
  memberGradeLabel: string | null;
  targetCategoryId: number | null;
  targetCategoryName: string;
  itemName: string;
  tier: PriceTier | null;
  vip: boolean;
  priorityProtected: boolean;
  vipEnabled: boolean;
  createdAt: string;
  heldAt: string | null;
  waitedMinutes: number;
  createdByName: string;
  heldRoom: {
    spaceId: number;
    code: string;
    name: string;
    floor: string;
    categoryName: string;
  } | null;
  serverTime: string;
}

/** 包房 / 派对房开房单（支持轰趴房/派对房/娱乐室使用单，以及按小时/套餐的足浴包房「只开房」） */
export interface RoomUsagePrintData {
  mode: 'usage' | 'room_only';
  docNo: string;
  spaceId: number;
  roomCode: string;
  roomName: string;
  floor: string;
  categoryName: string;
  businessType: string;
  guestsCount: number;
  openedAt: string;
  tagCode: string;
  guestName: string | null;
  memberGradeLabel: string | null;
  /** 同房登记的全部手牌（含主账手牌） */
  coTags: string[];
  pricingLabel: string;
  feeLabel: string | null;
  plannedEnd: string | null;
  overtimeHint: string | null;
  statusText: string;
  note: string;
  operatorName: string;
  serverTime: string;
}

/** 80mm 留夜确认单（系统直打签字联，签完后可拍照上传挂入登记单） */
export interface RoomOvernightPrintData {
  docNo: string;
  spaceId: number;
  roomCode: string;
  roomName: string;
  floor: string;
  categoryName: string;
  visitId: number;
  tagCode: string;
  guestName: string | null;
  memberGradeLabel: string | null;
  openedAt: string;
  businessDate: string;
  itemSummary: string;
  sellerText: string;
  serverTime: string;
}
