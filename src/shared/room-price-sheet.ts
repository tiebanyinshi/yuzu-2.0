// 《房间与房价》（店主 2026-12-15 FJ25，docs/ROOM_BILLING_1215.md 第 7 节、第 10 节 2f）：一行一个房型，
// 列是房型、大类、板块、种类、房间号、几人间、收费方式、收费标准、套餐、能挂开瓶费、备注。导出再导回不丢、不改。
//   · 房间号：一串房号，区间与单间混写（F301—F303、F305）；一个房型里几人间不一样的，一行一种写成「双人间：F301—F303（3间）」（与房型台账的房间备注同一种写法）；
//   · 几人间：「双人间」「3人间」「4」都认；房间号里没写几人间的那几间按它；空着的房间几人间不改；
//   · 收费四列照房型台账的新写法（@shared/room-fees，第 2 批 2b）：四列都空的这个房型的收费不动；
//   · 大类：写了照写，空着就是自己一个大类；板块：康美养生 / 休闲娱乐，空着不改；种类：五种房型种类，空着不改（新房型按房间的业态推）；
//     备注写进房型的「其他备注」。
// 只看文件本身（页面与服务端共用）；与系统里已有的比对、写入在服务端（room-price-sheet.ts，写入走房型台账那一套）。

import { DEPARTMENT_NAMES, ROOM_DEPARTMENTS, type RoomDepartment } from './room-center-rules';
import { MAX_CATEGORY_GROUP, ROOM_SOURCE_LABELS, ROOM_SOURCES, type RoomSource } from './room-center';
import { FEE_COLUMNS, parseFeeCells, type FeeColumn } from './room-fees';
import {
  MAX_OTHER_NOTE,
  MAX_ROOM_TYPE_NAME,
  MAX_ROOM_TYPE_ROWS,
  capacityOfLabel,
  compressRooms,
  importHeadKey,
  labelOfCapacity,
  parseRoomNote,
  type RoomTypeGroup,
  type RoomTypeIssue,
  type RoomTypeRow,
} from './room-types';

export const ROOM_PRICE_COLUMNS = ['房型', '大类', '板块', '种类', '房间号', '几人间', ...FEE_COLUMNS, '备注'] as const;
export type RoomPriceColumn = (typeof ROOM_PRICE_COLUMNS)[number];
/** 表头一定要有的两列（认表也按这两列：有「房型」「房间号」、没有房型台账的「房间备注」） */
export const ROOM_PRICE_REQUIRED: readonly RoomPriceColumn[] = ['房型', '房间号'];
/** 下载的文件名 */
export const ROOM_PRICE_FILE = '房间与房价.xlsx';
export const ROOM_PRICE_SHEET = '房间与房价';
export const ROOM_PRICE_WIDTHS = [14, 12, 10, 12, 36, 10, 12, 22, 22, 10, 30];

/** 表头的其他写法（NFKC、去掉空格与星号以后比） */
const ALIASES: Record<string, RoomPriceColumn> = {
  房型名称: '房型',
  房号: '房间号',
  房间: '房间号',
  人数: '几人间',
  几人房: '几人间',
  房型种类: '种类',
  房间种类: '种类',
  CRM模块: '板块',
  模块: '板块',
  部门: '板块',
  其他备注: '备注',
  开瓶费: '能挂开瓶费',
  挂开瓶费: '能挂开瓶费',
  收费方法: '收费方式',
  计费方式: '收费方式',
};
export const roomPriceHeaderKey = (h: string): string => ALIASES[importHeadKey(h)] ?? importHeadKey(h);

/** 是《房间与房价》：有「房型」「房间号」，没有房型台账的「房间备注」 */
export function isRoomPriceHeader(header: readonly string[]): boolean {
  const h = new Set(header.map(roomPriceHeaderKey));
  return h.has('房型') && h.has('房间号') && !h.has('房间备注');
}

/** 种类的写法：五种的名字，加几个常见的简写 */
const SOURCE_WORDS: Record<string, RoomSource> = {
  ...Object.fromEntries(ROOM_SOURCES.map((s) => [ROOM_SOURCE_LABELS[s], s])),
  技师服务: 'service',
  开房计时: 'party',
  计时房: 'party',
  大厅: 'hall',
  虫洞位: 'wormhole',
};
export function parseRoomSource(text: string): RoomSource | null | undefined {
  const t = text.normalize('NFKC').replace(/\s+/g, '');
  if (!t) return null;
  return SOURCE_WORDS[t];
}

/** 板块的写法：康美养生 / 休闲娱乐（简写康美、休闲） */
export function parseDepartment(text: string): RoomDepartment | null | undefined {
  const t = text.normalize('NFKC').replace(/\s+/g, '');
  if (!t) return null;
  if (t === '康美') return 'kangmei';
  if (t === '休闲') return 'leisure';
  return ROOM_DEPARTMENTS.find((d) => DEPARTMENT_NAMES[d] === t);
}

/** 几人间：「双人间」「3人间」「3人」「3」→ 名字与人数；空着为 null；写不对为 undefined */
export function parseRoomKind(text: string): { label: string; capacity: number } | null | undefined {
  const t = text.normalize('NFKC').replace(/\s+/g, '');
  if (!t) return null;
  const n = /^(\d{1,3})(?:人(?:间|房)?)?$/.exec(t);
  if (n) {
    const capacity = Number(n[1]);
    return capacity >= 1 && capacity <= 999 ? { label: labelOfCapacity(capacity), capacity } : undefined;
  }
  const capacity = capacityOfLabel(t);
  return capacity === null ? undefined : { label: t, capacity };
}

/** 《房间与房价》一行比房型台账多的几样 */
export interface RoomPriceExtra {
  /** 大类：有这一列才有（空 = 自己就是一个大类）；没有这一列为 undefined（不改） */
  group?: string;
  /** 板块：写了的；空着为 null（不改，新房型按业态） */
  department: RoomDepartment | null;
  /** 种类：写了的；空着为 null（已有的不改，新房型按房间的业态推） */
  source: RoomSource | null;
  /** 备注：有这一列才有；没有这一列为 undefined（不改） */
  note?: string;
}

/** 读出的一张《房间与房价》→ 房型行（与房型台账同一种，多 price 那几样）与问题；只看文件本身 */
export function parseRoomPriceSheet(header: readonly string[], rows: readonly { row: number; cells: readonly string[] }[]): { rows: RoomTypeRow[]; issues: RoomTypeIssue[] } {
  const norm = header.map(roomPriceHeaderKey);
  const col = new Map(ROOM_PRICE_COLUMNS.map((c) => [c, norm.indexOf(c)]));
  const missing = ROOM_PRICE_REQUIRED.filter((c) => (col.get(c) ?? -1) < 0);
  if (missing.length) return { rows: [], issues: [{ row: 1, message: `表头缺少「${missing.join('」「')}」列（《房间与房价》的列：${ROOM_PRICE_COLUMNS.join('、')}）` }] };
  const has = (c: RoomPriceColumn) => (col.get(c) ?? -1) >= 0;
  const cell = (cells: readonly string[], c: RoomPriceColumn, keepLines = false) => {
    const i = col.get(c) ?? -1;
    const v = i >= 0 ? (cells[i] ?? '') : '';
    return keepLines
      ? v
          .replace(/\r\n?/g, '\n')
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .join('\n')
      : v.replace(/\s*\n\s*/g, ' ').trim();
  };
  const issues: RoomTypeIssue[] = [];
  const body = rows.filter((r) => r.cells.some((c) => c.trim()));
  if (body.length === 0) issues.push({ row: 1, message: '文件里只有表头，没有要导入的房型' });
  if (body.length > MAX_ROOM_TYPE_ROWS) issues.push({ row: 1, message: `一份文件最多 ${MAX_ROOM_TYPE_ROWS} 个房型，请分批导入` });
  const out: RoomTypeRow[] = [];
  const nameAt = new Map<string, number>();
  const roomAt = new Map<string, { row: number; name: string }>();
  for (const r of body) {
    const problems: string[] = [];
    const name = cell(r.cells, '房型');
    if (!name) problems.push('房型没填');
    else if ([...name].length > MAX_ROOM_TYPE_NAME) problems.push(`房型「${name}」超过 ${MAX_ROOM_TYPE_NAME} 个字`);
    const group = has('大类') ? cell(r.cells, '大类') : undefined;
    if (group !== undefined && [...group].length > MAX_CATEGORY_GROUP) problems.push(`大类「${group}」超过 ${MAX_CATEGORY_GROUP} 个字`);
    const deptText = cell(r.cells, '板块');
    const department = parseDepartment(deptText);
    if (department === undefined) problems.push(`板块「${deptText}」看不懂：写康美养生或休闲娱乐，空着不改`);
    const sourceText = cell(r.cells, '种类');
    const source = parseRoomSource(sourceText);
    if (source === undefined) problems.push(`种类「${sourceText}」看不懂：写${ROOM_SOURCES.map((s) => ROOM_SOURCE_LABELS[s]).join('、')}之一，空着不改`);
    const kindText = cell(r.cells, '几人间');
    const kind = parseRoomKind(kindText);
    if (kind === undefined) problems.push(`几人间「${kindText}」看不懂：写「双人间」「3人间」或人数`);
    const note = has('备注') ? cell(r.cells, '备注', true) : undefined;
    if (note !== undefined && [...note].length > MAX_OTHER_NOTE) problems.push(`备注超过 ${MAX_OTHER_NOTE} 个字`);
    // 房间号：写法与房型台账的房间备注一样；没写几人间的那几间按「几人间」这一列
    const roomText = cell(r.cells, '房间号', true);
    const parsed = roomText ? parseRoomNote(roomText) : { groups: [] as RoomTypeGroup[], errors: [] as string[] };
    problems.push(...parsed.errors.map((e) => e.replace(/^房间备注/, '房间号')));
    const groups = mergeGroups(parsed.groups.map((g) => (g.label || !kind ? g : { ...g, label: kind.label, capacity: kind.capacity })));
    const fee = parseFeeCells(Object.fromEntries(FEE_COLUMNS.map((c) => [c, cell(r.cells, c)])) as Record<FeeColumn, string>);
    problems.push(...fee.errors);
    if (name) {
      const key = name.toLowerCase();
      const first = nameAt.get(key);
      if (first !== undefined) problems.push(`房型「${name}」与第 ${first} 行重复`);
      else nameAt.set(key, r.row);
    }
    const seen = new Set<string>();
    for (const code of groups.flatMap((g) => g.rooms)) {
      if (seen.has(code)) {
        problems.push(`房号 ${code} 在这一行写了两次`);
        continue;
      }
      seen.add(code);
      const other = roomAt.get(code);
      if (other) problems.push(`房号 ${code} 与第 ${other.row} 行（${other.name}）重复`);
      else roomAt.set(code, { row: r.row, name });
    }
    for (const p of problems) issues.push({ row: r.row, message: p });
    out.push({
      row: r.row,
      name,
      total: groups.reduce((s, g) => s + g.rooms.length, 0),
      feeRef: '',
      feeNote: '',
      area: '',
      module: department ? DEPARTMENT_NAMES[department] : '',
      groups,
      otherNote: note ?? '',
      fee: fee.fee,
      price: { group, department: department ?? null, source: source ?? null, note },
    });
  }
  return { rows: out, issues };
}

/** 同一种几人间（名字一样）的几组合成一组：「F301—F303」与「F305」都是双人间时算一组 */
function mergeGroups(groups: RoomTypeGroup[]): RoomTypeGroup[] {
  const out: RoomTypeGroup[] = [];
  for (const g of groups) {
    const same = out.find((o) => o.label === g.label);
    if (same) {
      same.rooms.push(...g.rooms);
      same.skipped.push(...g.skipped);
    } else out.push({ ...g, rooms: [...g.rooms], skipped: [...g.skipped] });
  }
  return out;
}

/**
 * 导出时一个房型的「房间号」「几人间」两格：几人间都一样（或都没记）的写一串房号、几人间写在那一列；
 * 不一样的几人间写空、房间号一种一行「双人间：F301—F303（3间）」。再导入展开回同样的房号、同样的几人间
 */
export function roomCellsOf(groups: readonly { label: string; rooms: readonly string[] }[]): { rooms: string; kind: string } {
  const used = groups.filter((g) => g.rooms.length);
  if (used.length === 0) return { rooms: '', kind: '' };
  // 「大床房」这种不是几人间的名字写不进「几人间」那一列：照分行的写法写在房间号里
  const only = used[0]!;
  if (used.length === 1 && (only.label === '' || parseRoomKind(only.label)?.label === only.label)) return { rooms: compressRooms(only.rooms), kind: only.label };
  return { rooms: used.map((g) => `${g.label ? `${g.label}：` : ''}${compressRooms(g.rooms)}（${g.rooms.length}间）`).join('\n'), kind: '' };
}
