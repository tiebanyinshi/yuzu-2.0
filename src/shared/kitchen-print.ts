// 餐厅第 1 批（店主 2026-12-06，docs/DINING_BUFFET_ROOM.md 第 4 节）：厨房打印与防漏单。服务端与厨房屏、后台共用的类型与常量。
import type { DeviceErrorCode, DeviceStatus } from './devices';

/** 一次打印为什么打：第一次、缺纸回补、上次没打完自动重打、人点的补打 */
export const KITCHEN_PRINT_REASONS = ['first', 'paper_out', 'interrupted', 'manual'] as const;
export type KitchenPrintReason = (typeof KITCHEN_PRINT_REASONS)[number];

/** 补打的单头（第一次打的没有） */
export const KITCHEN_REPRINT_TITLES: Record<Exclude<KitchenPrintReason, 'first'>, string> = {
  paper_out: '补打 · 缺纸前后的单，可能重复',
  interrupted: '补打 · 上一次可能没打完',
  manual: '补打',
};

/** 缺纸回补往前看多久（ZB6）：打印机变成缺纸以前这么久内打完的厨房单再补打一次 */
export const PAPER_OUT_LOOKBACK_MS = 2 * 60_000;
/** 派发、自动补打、横幅只看这么久以内下的单（厨房单本身不过期，已经交给打印机的照旧等到恢复） */
export const KITCHEN_TICKET_SCAN_MS = 24 * 60 * 60_000;
/** 下了单这么久还没交给打印机，横幅里列出来（派发任务每 2 秒一次，正常不会到） */
export const KITCHEN_TICKET_UNSENT_MS = 15_000;
/** 排着、发送中超过这么久还没打完，横幅里列出来 */
export const KITCHEN_TICKET_STUCK_MS = 60_000;

/** 打印任务上厨房单的单据编号：kitchen_ticket:<厨房单 id> */
export const kitchenTicketRef = (ticketId: number) => `kitchen_ticket:${ticketId}`;

/** 横幅里一张没打出来的厨房单现在怎样 */
export type KitchenTicketState =
  /** 下了单还没交给打印机（档口的打印机没了、停用了、打印方式改成了本机打印……） */
  | 'unsent'
  /** 等打印机恢复（缺纸、开盖、离线），恢复后自动补打 */
  | 'waiting'
  /** 排着、发送中太久 */
  | 'stuck'
  /** 打印失败（自动重打过还不行的、设备改了、停用了） */
  | 'failed'
  /** 有人在打印队列里取消了 */
  | 'canceled';

export const KITCHEN_TICKET_STATE_LABELS: Record<KitchenTicketState, string> = {
  unsent: '还没交给打印机',
  waiting: '等打印机恢复',
  stuck: '一直没打完',
  failed: '没打出来',
  canceled: '被取消了',
};

export interface KitchenTicketAlert {
  ticketId: number;
  orderNo: string;
  stationId: number;
  stationName: string;
  /** 送到哪：桌 A08 / 房 W301 / 手牌 A8060 */
  where: string;
  /** 这一张有几道菜、几份（不算退了的） */
  dishes: number;
  portions: number;
  createdAt: string;
  state: KitchenTicketState;
  /** 在等什么 / 为什么失败（缺纸、离线……）的错误码 */
  code: DeviceErrorCode | null;
  /** 一句话：等打印机恢复（缺纸）· 西厨打印机 */
  detail: string;
  /** 最近一次打的哪台（没打过为空） */
  deviceId: number | null;
  deviceName: string | null;
  /** 打过几次（含自动补打） */
  prints: number;
}

/** 档口配的打印机有问题（缺纸、开盖、离线、停用……） */
export interface KitchenPrinterIssue {
  deviceId: number;
  name: string;
  status: DeviceStatus | 'disabled';
  code: DeviceErrorCode | null;
  /** 一句话：缺纸 / 离线 / 已停用 */
  label: string;
  stations: string[];
}

export interface KitchenPrintAlerts {
  /** 打印方式是「本机打印」而有档口配了打印机：厨房单不出（ZB11） */
  localMode: boolean;
  printers: KitchenPrinterIssue[];
  tickets: KitchenTicketAlert[];
  /** 补打可以改打到的：这家店现在在线、启用的小票打印机（有没打出来的单时才给） */
  targets: { id: number; name: string }[];
}

/** 后台档口页：可以选的出单打印机 */
export interface KitchenPrinterOption {
  id: number;
  code: string;
  name: string;
  area: string;
  enabled: boolean;
  status: DeviceStatus;
  statusCode: DeviceErrorCode | null;
}
