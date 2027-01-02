// 水吧下单自动出杯贴（店主 2026-12-12，docs/HARDWARE.md 第 11.4 节；2027-01-01 扩展按档口分机）：服务端、吧台页、后台共用的类型与常量。
import type { DeviceErrorCode, DeviceStatus } from './devices';
import type { KitchenTicketState } from './kitchen-print';

/** 一次打印为什么打：第一次（下单后自动派发）/ 人点的补打 */
export const CUP_LABEL_PRINT_REASONS = ['first', 'manual'] as const;
export type CupLabelPrintReason = (typeof CUP_LABEL_PRINT_REASONS)[number];

/** 下单以后这么久还没交给标签机（标签机停用了、没配好……）就不再自动交：杯贴是给刚做的饮品贴的，晚了在吧台页列成「没打出来」，人决定补打还是不用打 */
export const CUP_LABEL_FRESH_MS = 30 * 60_000;
/** 吧台页列「没打出来」的杯贴看多久以内下的单 */
export const CUP_LABEL_ALERT_MS = 12 * 60 * 60_000;
/** 下了单这么久还没交给标签机，吧台页列出来（派发任务每 2 秒一次，正常不会到） */
export const CUP_LABEL_UNSENT_MS = 15_000;
/** 排着、发送中超过这么久还没打完，吧台页列出来 */
export const CUP_LABEL_STUCK_MS = 60_000;

/** 打印任务上杯贴的单据编号：cup_label_ticket:<杯贴 id>（F7 打的杯贴写的是出品单号，两种分得开） */
export const cupLabelTicketRef = (ticketId: number) => `cup_label_ticket:${ticketId}`;

/** 杯贴现在怎样（同厨房单的几种：还没交给标签机 / 等标签机恢复 / 一直没打完 / 没打出来 / 被取消了） */
export type CupLabelState = KitchenTicketState;

export interface CupLabelAlert {
  ticketId: number;
  orderNo: string;
  /** 按档口单独出杯贴时的出品档口编号；走门店默认机时为 null */
  stationId: number | null;
  /** 按档口单独出杯贴时的出品档口名；走门店默认机时为 null */
  stationName: string | null;
  /** 水吧的取餐号；没有为 null */
  pickupNo: number | null;
  /** 「手牌 A012」「桌 A1」 */
  where: string;
  /** 几杯（不算退了的） */
  cups: number;
  createdAt: string;
  state: CupLabelState;
  code: DeviceErrorCode | null;
  /** 一句话：等标签机恢复（离线）· 水吧标签机 */
  detail: string;
  /** 最近一次打的哪台（没打过为空） */
  deviceName: string | null;
  /** 打过几次 */
  prints: number;
}

/** 这家店配的杯贴标签机 */
export interface CupLabelPrinter {
  id: number;
  name: string;
  enabled: boolean;
  status: DeviceStatus;
  statusCode: DeviceErrorCode | null;
  /** 现在为什么收不了杯贴（停用了、不是标签打印机、没配好地址）；能收为 null（离线、缺纸照样收，恢复后补打） */
  problem: string | null;
}

/** 吧台页按档口展示的杯贴标签机状态 */
export interface CupLabelStationPrinterStatus extends CupLabelPrinter {
  stationId: number;
  stationName: string;
}

/** 后台配置的单个档口杯贴标签机映射 */
export interface CupLabelStationPrinter {
  stationId: number;
  deviceId: number;
}

/** 吧台页右栏「杯贴」：下单自动出打到哪台、现在怎样，没打出来的杯贴 */
export interface CupLabelStatus {
  /** 后台「餐饮 → 餐饮设置 → 水吧杯贴」选的默认兜底标签机；没选为 null */
  printer: CupLabelPrinter | null;
  /** 按档口单独配的标签机状态（例如 水吧-奶茶、水吧-咖啡）；未分档口时为空数组 */
  stationPrinters: CupLabelStationPrinterStatus[];
  /** 打印方式是「本机打印」：服务器不往标签机发，下单不自动出 */
  localMode: boolean;
  tickets: CupLabelAlert[];
}

/** 后台「餐饮 → 餐饮设置 → 水吧杯贴」：这家店选的默认标签机与按档口标签机 */
export interface CupLabelConfig {
  /** 未单独指定档口标签机时默认打到哪台；null = 未单独配的不自动出 */
  deviceId: number | null;
  /** 按水吧/果吧档口单独绑定的标签机 */
  stationPrinters: CupLabelStationPrinter[];
  /** 每存一次加 1：存的时候带上，对不上（别人先存了）拒绝 */
  version: number;
  updatedAt: string | null;
  updatedBy: string | null;
}
