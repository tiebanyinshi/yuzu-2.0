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

/** 餐厅第 2 批：厨房单的种类（独立档口一单一张 / 总单 / 分档口一道菜一张 / 区域整单 / 退菜、加急、起菜的小单） */
export const KITCHEN_TICKET_KINDS = ['station', 'master', 'dish', 'order', 'change'] as const;
export type KitchenTicketKind = (typeof KITCHEN_TICKET_KINDS)[number];
/** 打到哪：档口的出单打印机 / 总档口的传菜口打印机 / 区域打印机 */
export const KITCHEN_TICKET_ROUTES = ['station', 'pass', 'area'] as const;
export type KitchenTicketRoute = (typeof KITCHEN_TICKET_ROUTES)[number];
/** 小单是为什么出的（ZB17） */
// 催单（菜品 SKU 表第 2 批 2c，SM22）：厨房屏停用时催单打一张小单
export const KITCHEN_CHANGE_KINDS = ['void', 'urgent', 'fire', 'rush'] as const;
export type KitchenChangeKind = (typeof KITCHEN_CHANGE_KINDS)[number];
export const KITCHEN_CHANGE_LABELS: Record<KitchenChangeKind, string> = { void: '退菜', urgent: '加急', fire: '起菜', rush: '催单' };
/** 小单打出来的标题（催单本身带「单」字，不写成「催单单」） */
export const KITCHEN_CHANGE_TITLES: Record<KitchenChangeKind, string> = { void: '退菜单', urgent: '加急单', fire: '起菜单', rush: '催单' };

/** 传菜方案（ZB3，按店）：不出传菜单 / ① 传菜口（总档口各配一台，出一样的总单）/ ② 区域（一单全部的菜合成一张，打到这桌所在区域的那台，ZB15） */
export const KITCHEN_PASS_MODES = ['none', 'pass', 'area'] as const;
export type KitchenPassMode = (typeof KITCHEN_PASS_MODES)[number];
export const KITCHEN_PASS_MODE_LABELS: Record<KitchenPassMode, string> = { none: '不出传菜单', pass: '传菜口', area: '区域' };
/** 区域打印机里的「其他」（ZB16）：手牌、送房、没分区的桌，和区域没配打印机的 */
export const KITCHEN_AREA_OTHER = '';
export const KITCHEN_AREA_OTHER_LABEL = '其他';
/** 水吧果吧送房/平板总单的抬头档口名与专属区域标记（店主 2026-12-30；前导空格与去首尾空白的桌台区域天然不撞，不占用 route = 'pass' 传菜口通道） */
export const BAR_MASTER_STATION_NAME = '水吧果吧';
export const BAR_MASTER_AREA = ' 水吧果吧';

/** 单头的小字：哪一种单（第 1 批的独立档口是「厨房单」） */
export function kitchenTicketTitle(t: { kind: KitchenTicketKind; route: KitchenTicketRoute; stationName?: string | null; area?: string | null; changeKind?: KitchenChangeKind | null }): string {
  if (t.kind === 'change') return KITCHEN_CHANGE_TITLES[t.changeKind ?? 'void'];
  if (t.route === 'pass') return '传菜单';
  if (t.route === 'area') return t.area === BAR_MASTER_AREA ? '总单' : '区域单';
  return t.kind === 'master' ? '总单' : t.kind === 'dish' ? '分单' : '厨房单';
}

/** 单头的大字：档口名；区域单是区域名（「其他」） */
export function kitchenTicketHeading(t: { route: KitchenTicketRoute; stationName: string | null; area: string | null }): string {
  if (t.route === 'area') return t.area === BAR_MASTER_AREA ? BAR_MASTER_STATION_NAME : t.area ? t.area : KITCHEN_AREA_OTHER_LABEL;
  return t.stationName ?? '';
}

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
  /** 区域单不属于哪个档口（第 2 批） */
  stationId: number | null;
  /** 横幅里写的这一张：中厨 · 总单 / 凉菜 · 分单 / 散桌 · 区域单（第 1 批的独立档口只写档口名） */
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
  /** 注意项按出单机归：打过的是最近打的那台，没打过的是按路线该打到的那台（档口不出纸单了的为空） */
  printerId: number | null;
  printerCode: string | null;
  printerName: string | null;
}

/** 档口配的打印机有问题（缺纸、开盖、离线、停用……） */
export interface KitchenPrinterIssue {
  deviceId: number;
  /** 设备编号（后台「设备」登记的，如 HC-DY-01） */
  deviceCode: string;
  name: string;
  status: DeviceStatus | 'disabled';
  code: DeviceErrorCode | null;
  /** 一句话：缺纸 / 离线 / 已停用 */
  label: string;
  stations: string[];
  /** 这个状态从什么时候开始（设备状态最近一次变化；停用的是最近一次改设置的时刻） */
  since: string | null;
}

/**
 * 厨房屏停用（SM22）时收不到纸单的档口（试营业前排查，2026-12-31）：没绑打印机（自己、总档口、传菜口、区域都没有），或打印方式是「本机打印」（local，全部档口）。
 * 菜下了单直接记「已出餐」，厨房什么都看不到
 */
export interface KitchenNoPaper {
  local: boolean;
  stations: { id: number; name: string }[];
}
/** 点单页、桌台页、厨房出品页上同一句：哪几个档口、现在怎么办、怎么改 */
export const noPaperText = (n: KitchenNoPaper): { title: string; body: string } => ({
  title: `厨房收不到纸单：${n.stations.map((s) => s.name).join('、')}`,
  body: `${n.local ? '打印方式是「本机打印」，厨房单不出' : '这几个档口没绑出单打印机'}，厨房屏也停用着：下了单系统就记「已出餐」，厨房什么都看不到，要口头告诉厨房。请店长${
    n.local ? '在后台「设置」改成网口打印' : '到「餐饮设置 → 出品档口」给档口绑打印机'
  }，或启用厨房屏`,
});

export interface KitchenPrintAlerts {
  /** 厨房屏停用时收不到纸单的档口；没有为空 */
  noPaper?: KitchenNoPaper | null;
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

// ───────────────────────── 注意项 ─────────────────────────
// 店主 2026-12-15《后厨&吧台功能优化需求》第 1、3 条：厨房出品、后厨总览右上角的「注意项」——后厨出单机的异常收成一个入口，
// 一台出单机一条（几个档口共用一台的写在一起）；在线的出单机上有没打出来的单，按「打印失败」另记一条；打印方式是本机打印也记一条。

/** 异常类型（需求里举的：离线、连接失败、缺纸、打印失败） */
export const KITCHEN_ATTENTION_KINDS = ['offline', 'connect', 'paper', 'cover', 'fault', 'print_failed', 'not_configured', 'disabled', 'no_printer', 'local_mode'] as const;
export type KitchenAttentionKind = (typeof KITCHEN_ATTENTION_KINDS)[number];
export const KITCHEN_ATTENTION_LABELS: Record<KitchenAttentionKind, string> = {
  offline: '离线',
  connect: '连接失败',
  paper: '缺纸',
  cover: '开盖',
  fault: '打印机报错',
  print_failed: '打印失败',
  not_configured: '没配好',
  disabled: '已停用',
  no_printer: '没有出单机',
  local_mode: '本机打印',
};

export interface KitchenAttentionItem {
  key: string;
  /** 影响哪几个档口（传菜口 · 中厨、区域 · 散桌这样写） */
  stations: string[];
  deviceId: number | null;
  deviceCode: string | null;
  deviceName: string | null;
  kind: KitchenAttentionKind;
  /** 一句话：具体原因、影响几张单 */
  detail: string;
  /** 什么时候开始的（不知道的为空） */
  since: string | null;
  /** 这台上没打出来的单 */
  tickets: number;
}

/** 打印机的状态归到哪一种异常 */
export function printerAttentionKind(p: Pick<KitchenPrinterIssue, 'status' | 'code'>): KitchenAttentionKind {
  if (p.status === 'disabled') return 'disabled';
  switch (p.code) {
    case 'DEVICE_NOT_CONFIGURED':
      return 'not_configured';
    case 'DEVICE_PAPER_OUT':
      return 'paper';
    case 'DEVICE_COVER_OPEN':
      return 'cover';
    case 'DEVICE_TIMEOUT':
    case 'DEVICE_REFUSED':
    case 'DEVICE_UNREACHABLE':
    case 'BRIDGE_PROTOCOL':
      return 'connect';
    case 'DEVICE_OFFLINE':
    case 'BRIDGE_OFFLINE':
      return 'offline';
    default:
      return p.status === 'error' ? 'fault' : 'offline';
  }
}

const earliest = (xs: readonly string[]) => xs.reduce<string | null>((a, x) => (a === null || Date.parse(x) < Date.parse(a) ? x : a), null);

/** 注意项清单（按钮上的数就是条数）：本机打印 → 有问题的出单机（档口顺序）→ 在线的出单机上没打出来的单 → 没有出单机的单 */
export function kitchenAttentionItems(alerts: KitchenPrintAlerts | undefined): KitchenAttentionItem[] {
  if (!alerts) return [];
  const items: KitchenAttentionItem[] = [];
  // 厨房屏停用时下面 noPaper 那条写得更全（全部档口都收不到），不重复列
  if (alerts.localMode && !alerts.noPaper) {
    items.push({
      key: 'local',
      stations: ['全部档口'],
      deviceId: null,
      deviceCode: null,
      deviceName: null,
      kind: 'local_mode',
      detail: '档口配了出单机，但打印方式是本机打印，厨房单不出纸。请店长在后台「设置」里改成网口打印',
      since: null,
      tickets: 0,
    });
  }
  if (alerts.noPaper)
    items.push({
      key: 'no_paper',
      stations: alerts.noPaper.stations.map((s) => s.name),
      deviceId: null,
      deviceCode: null,
      deviceName: null,
      kind: alerts.noPaper.local ? 'local_mode' : 'no_printer',
      detail: noPaperText(alerts.noPaper).body,
      since: null,
      tickets: 0,
    });
  const byPrinter = new Map<number | null, KitchenTicketAlert[]>();
  for (const t of alerts.tickets) byPrinter.set(t.printerId, [...(byPrinter.get(t.printerId) ?? []), t]);
  for (const p of alerts.printers) {
    const n = byPrinter.get(p.deviceId)?.length ?? 0;
    byPrinter.delete(p.deviceId);
    items.push({
      key: `d${p.deviceId}`,
      stations: p.stations,
      deviceId: p.deviceId,
      deviceCode: p.deviceCode,
      deviceName: p.name,
      kind: printerAttentionKind(p),
      detail: p.label + (n ? `；${n} 张单没打出来` : ''),
      since: p.since,
      tickets: n,
    });
  }
  // 出单机本身没报问题、单却没打出来的（打印失败、被取消、一直没打完）；按出单机一条，没有出单机的放最后
  const rest = [...byPrinter.entries()].sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : 0));
  for (const [id, list] of rest) {
    const states = [...new Set(list.map((t) => KITCHEN_TICKET_STATE_LABELS[t.state]))];
    items.push({
      key: id === null ? 'none' : `t${id}`,
      stations: [...new Set(list.map((t) => t.stationName))],
      deviceId: id,
      deviceCode: list[0]!.printerCode,
      deviceName: list[0]!.printerName,
      kind: id === null ? 'no_printer' : 'print_failed',
      detail: `${list.length} 张单${states.join('、')}`,
      since: earliest(list.map((t) => t.createdAt)),
      tickets: list.length,
    });
  }
  return items;
}
