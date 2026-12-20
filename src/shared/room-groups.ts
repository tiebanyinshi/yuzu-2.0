// 房间价格表 5d（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 2、3、6.3、7 节，JG1、JG2、JG16、JG21、JG27）：
// 后台价格表一组 = 一个房间类型（组头，迁移 1000 的 room_groups），一行 = 一个房型（room_categories + 收费方案）。
// 这里是页面与服务端共用的形状、默认值与核对；不动钱：新收法这一批只存、只试算，接计费是 5e 的事。
import type { OpenAsk } from './room-fees';
import { isLobbyBusinessType, roomKindOf, type RoomSource } from './room-center';
import type { OrderSwitch } from './room-orders';
import type { RoomDepartment } from './room-center-rules';
import { ROOM_PRICE_MODE_LABELS, type RoomPriceMode, type RoomPricePlan, type RoomPricePlanFull } from './room-price-plan';
import type { RoomPriceTableColumn } from './room-price-table';
import { TECHNICIAN_BUSINESS_TYPES } from './spaces';

/** 房间类型名最多 12 字（与房态页签一样）；房型名最多 24 字（同组重名补「· 单人 / 双人」，5b 的上限） */
export const MAX_ROOM_GROUP_NAME = 12;
export const MAX_ROOM_ROW_NAME = 24;
export const MAX_BOARD_TAB = 12;
export const MAX_ROW_REMARK = 200;
export const MAX_REVENUE_ITEM = 12;
export const MAX_ROW_CAPACITY = 999;
/** 单间的显示名最多 24 字（与空间台账一样） */
export const MAX_ROOM_DISPLAY_NAME = 24;
/** 一起改一次最多几行；改动记录一页几条 */
export const MAX_BATCH_ROWS = 200;
export const ROOM_PRICE_CHANGES_PAGE = 50;

/** 组头（房间类型）：板块、开房派不派技师、业态、房态页签、商品类目 */
export interface RoomGroupHead {
  name: string;
  department: RoomDepartment | null;
  dispatchTechnician: boolean;
  /** 业态（spaces.business_type 的写法）；空 = 没设 */
  businessType: string;
  /** 房态上放在哪个页签；空 = 用组名，一个房间类型一个页签 */
  boardTab: string;
  /** 商品类目编码（FX-01……）；空 = 照第 6.3 节的默认（defaultProductCategory） */
  productCategoryCode: string;
}

export interface RoomGroupView extends RoomGroupHead {
  id: number;
  sortOrder: number;
  version: number;
  /** 空着时照默认算出来的类目（页面上灰字显示）；不收钱的（休息大厅）为空：不进商品库 */
  defaultProductCategoryCode: string;
  /** 业态让这一组的房在门店里开不了房时怎么改（groupBusinessTypeProblem，第 69 节）；没问题为 null。升级前的服务端没有这一项 */
  businessTypeProblem?: string | null;
  rows: RoomPriceRowView[];
}

/** 一行的「更多设置」（第 3 节）：开房时问不问计费、做按摩开的房免不免房费、开瓶费、超人数拦不拦、点单开关、房费记哪项营业额；
 *  整点后几分钟不加收在收费方案里（graceMinutes） */
export interface RoomPriceMore {
  openAsk: OpenAsk;
  freeForService: boolean;
  corkage: boolean;
  capacityBlock: boolean;
  /** 点单开关；null = 默认（水吧果吧开，餐饮只足浴房开） */
  orderOutlets: OrderSwitch[] | null;
  /** 房费记哪项营业额（JG21）；空 = 记在房间类型下 */
  revenueItem: string;
}

export const DEFAULT_PRICE_MORE: RoomPriceMore = { openAsk: 'ask', freeForService: true, corkage: false, capacityBlock: false, orderOutlets: null, revenueItem: '' };

export interface RoomPriceRoomView {
  spaceId: number;
  /** 房号（床位有床位号的是床位号） */
  code: string;
  /** 显示名（中文房号导入的：台球01）；跟房号一样的为空 */
  displayName: string;
  /** 有人在用（开着的房、未结的单、排着的钟）：不能移、不能停 */
  inUse: boolean;
  /** 点单开关的单间覆盖；null = 跟这一行 */
  orderOutlets: OrderSwitch[] | null;
  /** 单间设置要的：几人间、楼层区域、版本号、不参加自动排房 */
  capacity: number;
  floorId: number;
  zoneId: number | null;
  version: number;
  autoExcluded: boolean;
  /** 「客房」业态还没有客房房间（入住单挂在客房房间上）：前台还不能入住，在「原来的配置」房型树里那个房型下「建客房房间」 */
  noHotelRoom: boolean;
}

/** 改房号格子要做什么（先预览、再确认）：新建、恢复（停用或删了的同一房号）、从别的行移过来、停用；有一条 blocked 整格不写 */
export interface RoomCellPlan {
  /** 格子写的房号（展开区间以后） */
  rooms: string[];
  create: string[];
  restore: string[];
  move: { code: string; from: string }[];
  disable: string[];
  keep: string[];
  blocked: { code: string; reason: string }[];
  /** 提醒（不挡保存）：改好以后这一行还有哪几间客房没有客房房间、前台还不能入住，怎么建 */
  notes: string[];
  /** 预览时这一行的版本号（确认时带回） */
  version: number;
}

/** 价格表的一行（一个房型） */
export interface RoomPriceRowView {
  categoryId: number;
  groupId: number | null;
  name: string;
  source: RoomSource;
  capacity: number | null;
  remark: string;
  /** 房型的版本号（改名、人数、备注、更多设置都带上） */
  version: number;
  /** 价格表的收法；没设为 null（还在用旧的收费方式，见 legacyText） */
  plan: RoomPricePlanFull | null;
  /** 收费方案那一行的版本号；还没有那一行为 null */
  planVersion: number | null;
  more: RoomPriceMore;
  /** 旧的收费方式（第 2 批）的一句话：价格表还没设收法的，「新房费计价」打开以后照它收（5e-1，待确认）；没设为 null */
  legacyText: string | null;
  rooms: RoomPriceRoomView[];
  updatedAt: string;
  updatedByName: string | null;
}

export interface RoomPriceTableView {
  groups: RoomGroupView[];
  /** 还没归组的旧房型（第 4 批以前建的）：导入店里的表或在页面上归组 */
  ungrouped: RoomPriceRowView[];
}

// ───────────────────────── 默认值 ─────────────────────────

/** 收法 → 房间种类（房态中心按它分：技师房、开单即占用、客房、大厅）。新建的行照这个定，已有的行不改 */
export function sourceOfMode(mode: RoomPriceMode): RoomSource {
  switch (mode) {
    case 'massage':
      return 'service';
    case 'hotel':
      return 'hotel';
    case 'free':
      return 'hall';
    default:
      return 'party';
  }
}

/** 康美房（按摩、泰式、中医理疗、SPA、头疗）与足浴包房 */
const KANGMEI_GROUP = /按摩|泰式|中医|理疗|SPA|头疗|足浴|足疗/i;
const TABLE_GROUP = /台球|斯诺克|乒乓|桌球|台位|娱乐区/;
const OTHER_ROOM_GROUP = /棋牌|麻将|电竞|拼豆|桌游|K歌|KTV/i;

/**
 * 商品类目的默认（第 6.3 节，JG27）：康美房与足浴包房 FX-01、客房 FX-02、轰趴房 FX-03、棋牌房电竞房拼豆房 FX-99、
 * 台位（台球、斯诺克、乒乓）YL-02；不收钱的（休息大厅）不进商品库，返回空。按组名认，认不出看收法（客房、套餐），再不行 FX-99
 */
export function defaultProductCategory(groupName: string, modes: readonly RoomPriceMode[] = []): string {
  const name = groupName.normalize('NFKC');
  if (modes.length > 0 && modes.every((m) => m === 'free')) return '';
  if (/休息大厅|大厅/.test(name)) return '';
  if (/客房/.test(name)) return 'FX-02';
  if (/轰趴|派对/.test(name)) return 'FX-03';
  if (TABLE_GROUP.test(name)) return 'YL-02';
  if (KANGMEI_GROUP.test(name)) return 'FX-01';
  if (OTHER_ROOM_GROUP.test(name)) return 'FX-99';
  if (modes.includes('hotel')) return 'FX-02';
  if (modes.includes('package')) return 'FX-03';
  return 'FX-99';
}

/** 组头的默认（新建组、导入按名字认的时候用）：板块、派不派技师按组名猜，店里能改 */
export function defaultGroupHead(name: string, modes: readonly RoomPriceMode[] = []): RoomGroupHead {
  const n = name.normalize('NFKC');
  const massage = /按摩|泰式|中医|理疗|SPA|头疗/i.test(n) || modes.includes('massage');
  const kangmei = massage || /足浴|足疗|客房/.test(n);
  return {
    name: name.trim(),
    department: kangmei ? 'kangmei' : TABLE_GROUP.test(n) || OTHER_ROOM_GROUP.test(n) || /轰趴|派对/.test(n) ? 'leisure' : null,
    dispatchTechnician: massage,
    businessType: '',
    boardTab: '',
    productCategoryCode: '',
  };
}

/** 房态上实际放的页签：没写的用组名 */
/**
 * 价格表上这间房归哪一行：照房态页的归法（按房号直接指定的在先，其次按业态）；台位（休闲娱乐页开台的）房态页不归房型，
 * 价格表上按直接指定的归（娱乐区那一组的台球、斯诺克……，JG2）。都没有为 null
 */
export const priceRowOfSpace = (s: { categoryId: number | null; roomCategoryId: number | null; table: boolean }): number | null => s.categoryId ?? (s.table ? s.roomCategoryId : null);

export const boardTabOf = (g: Pick<RoomGroupHead, 'name' | 'boardTab'>): string => g.boardTab || g.name;

/**
 * 组头的业态让这一组的房在门店里开不了房（店主 2026-12-18 截图：「足浴包房」业态的 F305 在康美养生提示「不安排技师、不做康美项目」，
 * 没有开房、只开房；docs/CRM_ROOM_FLOW.md 第 69 节）。导入新的房间类型时业态先写房间类型名（JG30），「足浴包房」「泰式房」这样的写法
 * 不是技师服务类，也不在开单即占用、休息大厅、虫洞位里，房态按大厅一类开、什么都开不了。返回一句怎么改；能开的、没设业态的返回 null。
 * usageTypes 是「房间 → 规则」开单即占用的业态，wormholeTypes 是虫洞位的业态（与房态 roomKindOf、hostsTechnicians 同一套认法）
 */
export function groupBusinessTypeProblem(businessType: string, usageTypes: readonly string[], wormholeTypes: readonly string[]): string | null {
  const t = businessType.trim();
  if (!t || wormholeTypes.includes(t) || roomKindOf(t, usageTypes) !== 'hall' || isLobbyBusinessType(t)) return null;
  const upper = t.toUpperCase();
  const hit = TECHNICIAN_BUSINESS_TYPES.filter((x) => upper.includes(x.toUpperCase())).sort((a, b) => b.length - a.length)[0];
  return hit
    ? `业态「${t}」不是技师服务类：这一组的房在门店里开不了房、做不了项目。要能开房、做${hit}项目，业态改成「${hit}」`
    : `业态「${t}」不是技师服务类、也不在开单即占用里：这一组的房在门店里开不了房。技师服务的房写 ${TECHNICIAN_BUSINESS_TYPES.join('、')} 里的一个；开房计时的（棋牌、娱乐）在「房间 → 规则」的开单即占用里加上「${t}」`;
}

// ───────────────────────── 核对 ─────────────────────────

const PRODUCT_CODE_RE = /^[A-Z]{2}-\d{2}(-\d{2})?$/;

/** 组头哪里不对；没问题返回 null */
export function roomGroupProblem(g: RoomGroupHead): string | null {
  const name = g.name.trim();
  if (!name) return '请填房间类型';
  if (name.length > MAX_ROOM_GROUP_NAME) return `房间类型最多 ${MAX_ROOM_GROUP_NAME} 个字`;
  if (g.boardTab.trim().length > MAX_BOARD_TAB) return `房态页签最多 ${MAX_BOARD_TAB} 个字`;
  if (g.businessType.length > 8) return '业态最多 8 个字';
  if (g.productCategoryCode && !PRODUCT_CODE_RE.test(g.productCategoryCode)) return '商品类目写类目编码，如 FX-01、YL-02';
  if (g.productCategoryCode && !/^(FX|YL)-/.test(g.productCategoryCode)) return '房型的商品类目只能在「房间包厢」(FX) 或「休闲娱乐」(YL) 下面';
  return null;
}

/** 一行的名称、人数、备注、营业额项哪里不对 */
export function roomRowProblem(r: { name: string; capacity: number | null; remark: string; more: Pick<RoomPriceMore, 'revenueItem'> }): string | null {
  const name = r.name.trim();
  if (!name) return '请填房间名称';
  if (name.length > MAX_ROOM_ROW_NAME) return `房间名称最多 ${MAX_ROOM_ROW_NAME} 个字`;
  if (r.capacity !== null && (!Number.isInteger(r.capacity) || r.capacity < 1 || r.capacity > MAX_ROW_CAPACITY)) return `人数是 1–${MAX_ROW_CAPACITY} 的整数`;
  if (r.remark.length > MAX_ROW_REMARK) return `备注最多 ${MAX_ROW_REMARK} 个字`;
  if (r.more.revenueItem.trim().length > MAX_REVENUE_ITEM) return `营业额项最多 ${MAX_REVENUE_ITEM} 个字`;
  return null;
}

// ───────────────────────── 改动记录 ─────────────────────────

/** 改动记录里的格子（价格表的列名）；值都存成能比的样子（金额是分） */
export const ROOM_PRICE_FIELDS = [
  '房间名称',
  '房号',
  '人数',
  '备注',
  '收费',
  '开房时问不问计费',
  '做按摩免房费',
  '开瓶费',
  '超人数拦住',
  '点单开关',
  '营业额项',
  '房间类型',
  '板块',
  '派技师',
  '业态',
  '房态页签',
  '商品类目',
] as const;
export type RoomPriceField = (typeof ROOM_PRICE_FIELDS)[number];
export type RoomPriceValues = Partial<Record<RoomPriceField, unknown>>;

export type RoomPriceChangeAction = 'create' | 'edit' | 'batch' | 'import' | 'revert' | 'delete';
export const ROOM_PRICE_ACTION_LABELS: Record<RoomPriceChangeAction, string> = {
  create: '新建',
  edit: '改',
  batch: '一起改',
  import: '导入',
  revert: '改回去',
  delete: '删',
};

export interface RoomPriceChangeView {
  id: number;
  groupId: number | null;
  categoryId: number | null;
  /** 这一行 / 这一组现在的名字（删了的照旧写） */
  target: string;
  action: RoomPriceChangeAction;
  fields: RoomPriceField[];
  before: RoomPriceValues | null;
  after: RoomPriceValues;
  note: string;
  revertedChangeId: number | null;
  /** 这一条已经被改回去过 */
  reverted: boolean;
  createdAt: string;
  createdByName: string | null;
}

/** 一格的值写成一句话（改动记录里用） */
export function fieldText(field: RoomPriceField, v: unknown): string {
  if (v === null || v === undefined || v === '') return '（空）';
  if (field === '收费') return planText(v as RoomPricePlan);
  if (typeof v === 'boolean') return v ? '是' : '否';
  if (Array.isArray(v)) return v.length ? v.join('、') : field === '点单开关' ? '都不开' : '（空）';
  return String(v);
}

const yuan = (c: number | null | undefined) => (c === null || c === undefined ? '' : `¥${c % 100 === 0 ? c / 100 : (c / 100).toFixed(2).replace(/0$/, '')}`);

/** 收费方案一句话：「按小时 起开 ¥188/2 小时，之后每小时 ¥88，封顶 ¥799/12 小时」 */
export function planText(p: RoomPricePlan | null): string {
  if (!p) return '还没设';
  const parts: string[] = [ROOM_PRICE_MODE_LABELS[p.mode]];
  if (p.mode === 'massage') parts.push(`下钟后免费 ${p.freeMinutes ?? 30} 分钟`);
  if (p.startPrice) parts.push(`${p.mode === 'hotel' ? '钟点' : '起开'} ${yuan(p.startPrice)}/${p.startHours} 小时${p.mode === 'person' ? '/人' : ''}`);
  if (p.hourPrice) parts.push(`${p.mode === 'hotel' ? '超时' : '之后'}每小时 ${yuan(p.hourPrice)}${p.mode === 'person' ? '/人' : ''}`);
  if (p.capPrice) parts.push(`封顶 ${yuan(p.capPrice)}/${p.capHours} 小时`);
  if (p.overnightPrice) parts.push(`过夜 ${yuan(p.overnightPrice)}`);
  if (p.tiers?.length) parts.push(p.tiers.map((t) => `${yuan(t.price)}/${t.hours} 小时`).join('、'));
  return parts.join('，');
}

// ───────────────────────── 导入导出（5d-3，第 6 节） ─────────────────────────

/** 价格表导入导出的文件名 */
export const ROOM_PRICE_TABLE_FILE = '房间价格表.xlsx';

/** 一行在商品库的编码怎么来（第 6.3 节）：沿用这个房型自己的、对上价目表同名的旧房型条目沿用它的、新发；不收钱的不进商品库 */
export interface RoomSkuPlan {
  group: string;
  name: string;
  row: number;
  how: 'keep' | 'link' | 'new' | 'none';
  code: string | null;
  /** 对上的价目表旧条目名（how = link） */
  from?: string;
}

/** 导入预览：新建、改了哪些格子、停用哪些、要先改表的地方；有一处要先改整份不写 */
export interface RoomPriceImportPreview {
  fileName: string;
  sha256: string;
  /** 摘要：确认时带回，锁里重算对不上拒绝 */
  digest: string;
  issues: { row: number; level: 'error' | 'warn'; message: string }[];
  skipped: { row: number; group: string; name: string; reason: string }[];
  /** 中文房号：表里写的中文 → 建议编号（导入的人确认才用，JG14） */
  namedRooms: { row: number; name: string; suggested: string | null }[];
  newGroups: string[];
  newRows: { group: string; name: string; row: number }[];
  changedCells: { group: string; name: string; row: number; field: string; before: string; after: string }[];
  newRooms: { code: string; group: string; name: string; displayName?: string }[];
  restoredRooms: string[];
  movedRooms: { code: string; group: string; name: string; from: { group: string; name: string } }[];
  renamedRooms: { code: string; before: string; after: string }[];
  /** 台账里已有、几人间空着的房，照表里这一行的可入住人数补上（店主 2026-12-18，RF37）；已经设了人数的不改、不列 */
  filledCapacity: { code: string; group: string; name: string; capacity: number }[];
  disabledRooms: { code: string; group: string; name: string }[];
  disabledRows: { group: string; name: string }[];
  disabledGroups: string[];
  /**
   * 停用着、没删的旧房型和表里某一行同名（价格表不列它们，名字却还占着）：导入时标删除，名字给表里那一行（row 是用这个名字的那一行）。
   * 没有时不带这一项（摘要照旧）。原来导入撞上房型名唯一索引回 500，页面一直「结果待确认」（店主 2026-12-18）
   */
  dormantRows?: { name: string; row: number }[];
  /**
   * 要先改表 / 有人在用：有一条整份不写。sheet 为 settings 的出自第二张表「单间设置」，row 是那一张的行号
   * （不挂到第一张表同号的行上：店主 2026-12-18 截图，单间设置第 3 行的区域问题挂到了第一张表第 3 行下面，JG55）
   */
  blocked: { code: string; row: number; reason: string; sheet?: 'settings' }[];
  skus: RoomSkuPlan[];
  /** 有新建的房、这一行又没有别的房可以照着放：要选新建的房放哪一层 */
  needFloor: boolean;
  /** 第二张表「单间设置」改了哪些（旧 → 新，5d-5，JG51）；文件里没有这一张为 null（单间设置一律不动） */
  roomSettings: RoomSettingChange[] | null;
  /**
   * 有问题的行（与在导入框里改过的行）：框里直接改、重新预览，不用回 Excel（店主 2026-12-18：「上传如果有问题要流程里解决，而不是跳出流程」）。
   * cells 是套上框里改的以后这一行的样子；fixed 是这一行框里改过的列
   */
  fixRows: { row: number; cells: Partial<Record<RoomPriceTableColumn, string>>; fixed: RoomPriceTableColumn[] }[];
  /** 框里能改的列（店里那九列，文件里有「板块」「怎么收」的再加上） */
  fixColumns: RoomPriceTableColumn[];
  /**
   * 第二张表「单间设置」有问题的行（与框里改过、选了不导的行）：同样在框里改、重新预览（JG55）。
   * cells 是套上框里改的以后这一行的样子；fixed 是框里改过的列；skipped 为这一行选了「不导」（这间房的单间设置照系统里的不动）
   */
  settingsFixRows: { row: number; code: string; cells: Record<RoomSettingsFixColumn, string>; fixed: RoomSettingsFixColumn[]; skipped: boolean }[];
  ok: boolean;
}

/** 价格表导出、导入的第二张表「单间设置」（5d-5，JG51）：一间房一行 */
export const ROOM_SETTINGS_SHEET = '单间设置';
export const ROOM_SETTINGS_COLUMNS = ['房号', '属于哪一行', '显示名', '几人间', '楼层', '区域', '餐饮', '水吧', '果吧', '不参加自动排房'] as const;
/** 区域写这个＝清掉区域 */
export const NO_ZONE = '不分区域';
/**
 * 单间设置在导入框里能改的列（JG55）：房号认的是哪一间、「属于哪一行」只读参考，都不给改；
 * 房号写错、第一张表里没有的，在框里选「这一行不导」
 */
export const ROOM_SETTINGS_FIXABLE = ['显示名', '几人间', '楼层', '区域', '餐饮', '水吧', '果吧', '不参加自动排房'] as const satisfies readonly (typeof ROOM_SETTINGS_COLUMNS)[number][];
export type RoomSettingsFixColumn = (typeof ROOM_SETTINGS_FIXABLE)[number];
/** 单间设置框里改的格子：第二张表行号 → 列 → 改成的值 */
export type RoomSettingsFixes = Record<string, Partial<Record<RoomSettingsFixColumn, string>>>;

/** 单间设置的一格改动 */
export interface RoomSettingChange {
  code: string;
  /** 第二张表的第几行 */
  row: number;
  field: '显示名' | '几人间' | '楼层' | '区域' | '点单开关' | '不参加自动排房';
  before: string;
  after: string;
  /** 这次第一张表新建、恢复的房：比的是建好以后的样子 */
  fresh?: true;
}
