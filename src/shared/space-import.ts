// 空间台账「导入」（「房间 → 导入导出」）按表头认表（店主 2026-12-13 TZ3–TZ16；2026-12-15 FJ25，docs/ROOM_BILLING_1215.md 第 10 节第 4 批）：
//   · 《房间与房价》（@shared/room-price-sheet，一行一个房型）→ 房型、房间与收费；《台位与价格》（@shared/table-price-sheet）→ 台位与收费；
//   · 不再收的旧模版（retiredImportOf）：《娱乐设备》（4a）、《房间列表》与八列的房型台账（4b）——认出来的写明改导哪一张、怎么拿到它；
//   · 《桌台列表》（TZ16）不在这里导：「餐饮 → 桌台」的「批量导入」本来就有（@shared/tables-import），认出来的只告诉导入的人去那里导。
// 消费分区（TZ6）：「三楼」「3楼」「三层」「3F」「L3」是楼层；不像楼层的要是「楼层与区域」里已有的区域。
// 台位放哪个区域（TZ13）：先认表里写的区域，再认这种台位在那一层已有的所在的区域，再按名字对（SPA房 ↔ SPA区）；
// 认不出来的由导入的人选：已有的区域、新建一个区域（导入时建在那一层）、或先不分（导入以后在「楼层与区域」里再分）。
// 这里只看文件本身（页面与服务端共用）；与系统里已有的比对在服务端（space-import.ts、space-device-import.ts）。

import type { RoomTypeImportRecord, RoomTypePreview } from './room-types';
import { isRoomPriceHeader } from './room-price-sheet';
import { isTablePriceHeader, type TableFeePreview } from './table-price-sheet';
import { MAX_ZONE_NAME } from './spaces';

/** 《房间与房价》（prices，第 2 批 2f）：一行一个房型，带大类、板块、种类与收费（@shared/room-price-sheet）；《台位与价格》（tablePrices，2g） */
export type SpaceImportKind = 'prices' | 'tablePrices';

/** 表头比对：NFKC、去掉空格与星号（有的表在必填列上标 *），英文转大写 */
export const importHeadKey = (h: string): string =>
  h
    .normalize('NFKC')
    .replace(/[\s*＊]/g, '')
    .toUpperCase();

/** 一张模板的一列：名字、必填（深红底）还是选填（深灰底）、列宽（《桌台列表》的模板照这个写，@shared/tables-import） */
export interface ImportColumn {
  name: string;
  required: boolean;
  width: number;
}

/** 表头是哪一种（认不出、不再收的为 null）：《房间与房价》看「房型 + 房间号」，《台位与价格》看「台位类型 + 台位号」 */
export function spaceImportKindOf(header: readonly string[]): SpaceImportKind | null {
  if (retiredImportOf(header)) return null;
  if (isRoomPriceHeader(header)) return 'prices';
  if (isTablePriceHeader(header)) return 'tablePrices';
  return null;
}

/** 不再收的旧模版：名字、改用哪一张、那一张怎么填 */
export interface RetiredImport {
  name: string;
  use: string;
  how: string;
}

const ROOM_PRICE_HOW = '一行一个房型，房型、房间号必填，房间号写区间与单号（S310—S318、S320），收费几列不写的不改；新房间的楼层按房号认，房间名称、区域在空间台账里改';

/**
 * 不再收的旧模版（店主 2026-12-15 FJ25）；不是的为 null：
 * 《娱乐设备》看「设备类型 + 位置号 / 设备号」；《房间列表》看「房号 + 房间类型」；八列的房型台账看「房型（房型名称）+ 房间备注 / 总数」
 */
export function retiredImportOf(header: readonly string[]): RetiredImport | null {
  const h = new Set(header.map(importHeadKey));
  const any = (...names: string[]) => names.some((n) => h.has(n));
  if (h.has('设备类型') && any('位置号', '设备号')) return { name: '娱乐设备', use: '台位与价格', how: '台位类型、消费分区、台位号必填，收费几列不写的不改' };
  if (h.has('房号') && h.has('房间类型'))
    return { name: '房间列表', use: '房间列表（空间台账）', how: '已整合到「CRM 设置 → 空间台账 → 导入」，统一导入房间列表、休闲娱乐（虫洞/电竞）与休息大厅床位，不涉及价格' };
  if (!isRoomPriceHeader(header) && any('房型', '房型名称') && any('房间备注', '房间明细', '总数', '间数', '总间数')) return { name: '房型台账', use: '房间与房价', how: ROOM_PRICE_HOW };
  return null;
}

/** 是《桌台列表》（「桌台号 + 桌台类型」，2026-12-14 起的新模板「桌号 + 包房房型」）：空间台账不导，告诉导入的人去「餐饮 → 桌台」的「批量导入」（TZ16、TZ17） */
export function isTableListHeader(header: readonly string[]): boolean {
  const h = new Set(header.map(importHeadKey));
  return (h.has('桌台号') && h.has('桌台类型')) || (h.has('桌号') && h.has('包房房型'));
}

// ───────────────────────── 消费分区：楼层 ─────────────────────────

const CN_NUM: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** 「三楼」「3楼」「三层」「3F」「F3」「L3」「3」→ 3；「十楼」「十二层」也认；不像楼层的为 null（B1 这类负楼层不认） */
export function floorNumberOf(text: string): number | null {
  const t = text.normalize('NFKC').replace(/\s+/g, '').toUpperCase();
  const m = /^(?:L|F)?(\d{1,2}|[一二两三四五六七八九十]{1,3})(?:楼|层|F|楼层)?$/.exec(t);
  if (!m) return null;
  // 只写了数字（「3」）也算，写了字母前缀或楼 / 层后缀的更不用说
  const raw = m[1]!;
  if (/^\d+$/.test(raw)) return Number(raw) >= 1 ? Number(raw) : null;
  if (raw === '十') return 10;
  const ten = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(raw);
  if (ten) return (ten[1] ? CN_NUM[ten[1]]! : 1) * 10 + (ten[2] ? CN_NUM[ten[2]]! : 0);
  return raw.length === 1 ? (CN_NUM[raw] ?? null) : null;
}

// ───────────────────────── 区域：按名字对 ─────────────────────────

/** 名字去掉末尾的「区域、区、包房、包间、房间、房、间、室」，不分大小写、不管空格：SPA房、SPA区、spa 区 都是「SPA」 */
export function zoneStem(name: string): string {
  return name
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .toUpperCase()
    .replace(/(区域|区|包房|包间|房间|房|间|室)$/, '');
}

/**
 * 按名字给一个房型（台位类型）找区域：名字一样的（SPA房 ↔ SPA区）是「对得上」；只有一个区域的名字包含它、或被它包含的
 * （足浴娱乐房 ⊃ 足浴区）是「推测」，要导入的人核对；都没有为 null
 */
export function matchZoneByName<Z extends { name: string }>(typeName: string, zones: readonly Z[]): { zone: Z; how: 'name' | 'guess' } | null {
  const stem = zoneStem(typeName);
  if (!stem) return null;
  const same = zones.filter((z) => zoneStem(z.name) === stem);
  if (same.length === 1) return { zone: same[0]!, how: 'name' };
  if (same.length > 1) return null;
  const near = zones.filter((z) => {
    const s = zoneStem(z.name);
    return s.length > 0 && (stem.includes(s) || s.includes(stem));
  });
  return near.length === 1 ? { zone: near[0]!, how: 'guess' } : null;
}

/** 新建区域时页面先填的名字：房型名去掉末尾的「房、房间、包房、包间」加「区」（头疗房 → 头疗区，茶室 → 茶室区） */
export const suggestedZoneName = (typeName: string): string => {
  const t = typeName.normalize('NFKC').replace(/\s+/g, '');
  return [...`${t.replace(/(包房|包间|房间|房)$/, '') || t}区`].slice(0, MAX_ZONE_NAME).join('');
};

export interface SpaceImportIssue {
  row: number;
  message: string;
}

// ───────────────────────── 台位：一台一行（《台位与价格》按台位号展开）─────────────────────────

export interface DeviceRow {
  row: number;
  /** 台位编码（台位号） */
  code: string;
  type: string;
  area: string;
  floorNo: number | null;
  name: string | null;
  nameEn: string | null;
  note: string | null;
}

/** 编码里有字母 O 的（PSO1）：多半是想写数字 0，照原样建，预览里提醒一句（TZ11） */
export const hasLetterO = (code: string): boolean => /\dO|O\d/.test(code.replace(/^[A-Z]/, ''));

// ───────────────────────── 区域：预览与选择 ─────────────────────────

/** 一组房间（同一个房型、同一层）放进哪个区域：表里写的、已有房间在的、名字对得上的、推测的、没认出来的 */
export type ZoneHow = 'sheet' | 'rooms' | 'name' | 'guess' | null;
export const ZONE_HOW_LABELS: Record<Exclude<ZoneHow, null>, string> = {
  sheet: '表里写的',
  rooms: '这个房型已有的房间在这个区',
  name: '名字对得上',
  guess: '推测的，请核对',
};

export interface SpaceZoneGroup {
  /** 「房型@楼层」：提交选择时带回 */
  key: string;
  /** 房型名（台位类型） */
  type: string;
  floor: string;
  floorName: string;
  rooms: string[];
  /** 认出来的区域；没认出来为 null（要导入的人选） */
  zoneId: number | null;
  zoneName: string | null;
  how: ZoneHow;
  /** 这一层在用的区域（下拉的选项） */
  options: { id: number; name: string }[];
  /** 新建时先填的名字 */
  suggestName: string;
}

/** 导入的人给一组房间选的区域：已有的（zoneId）、新建（newZone）、先不分（later） */
export interface SpaceZoneChoice {
  key: string;
  zoneId?: number;
  newZone?: string;
  later?: boolean;
}

/** 《房间与房价》客房那一类的行导入以后（2e 的「移到」）：新建、改了、停用的客房房间，没做成的原因 */
export interface HotelImportResult {
  created: string[];
  updated: string[];
  removed: string[];
  blocked: string[];
}

// ───────────────────────── 台位：预览与结果 ─────────────────────────

export interface DevicePreviewRow {
  row: number;
  code: string;
  type: string;
  floor: string;
  name: string;
  state: 'new' | 'same' | 'updated';
  changes: string[];
}

export interface DevicePreview {
  fileName: string;
  fileSha256: string;
  rows: DevicePreviewRow[];
  /** 文件里的台位类型：已经是台位的、导入时设成台位的 */
  types: { name: string; count: number; isTable: boolean }[];
  zones: SpaceZoneGroup[];
  issues: SpaceImportIssue[];
  /** 不挡导入的提醒（台位号里有字母 O、收费跟价目表不一样……） */
  notices: string[];
  summary: { total: number; created: number; updated: number; unchanged: number };
}

export interface DeviceImportResult {
  importId: number;
  replayed: boolean;
  created: string[];
  updated: string[];
  /** 新设成台位的业态 */
  newTypes: string[];
  /** 导入以后对一遍价目表的计费：设好的、没设成的 */
  pricing: { types: string[]; blocked: { name: string; reason: string }[] } | null;
  /** 《台位与价格》照表改了收费的台位类型（2g） */
  fees?: string[];
}

// ───────────────────────── 一个入口的预览与导入结果 ─────────────────────────

/** 预览（POST /api/admin/spaces/import/preview）：按表头认出是哪一张，各回各的样子（《桌台列表》拒绝，IMPORT_KIND_TABLES） */
export type SpaceImportPreview = { kind: 'prices'; rooms: RoomTypePreview; notices: string[] } | { kind: 'tablePrices'; devices: DevicePreview; fees: TableFeePreview[] };

/** 《房间与房价》导入的结果（POST /api/admin/spaces/room-types/imports）：导入记录，加上客房那一步（有客房那一类的行的） */
export interface SpaceImportResult {
  import: RoomTypeImportRecord;
  replayed: boolean;
  hotel: HotelImportResult | null;
}
