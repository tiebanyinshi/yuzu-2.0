// 后台「房间 → 价格表」《房间列表》导入（店主 2026-12-19 恢复入口并整合到价格表）：
//   · 沿用原来的 7 列模板：房号、房间类型、消费分区、可容纳人数（必填），房间名称、英文名、房间描述（选填）；
//   · 按「房间类型 + 可容纳人数」对到价格表已有的房型行（保留价格表里的房价设置）；
//   · 支持两种方式：以房间列表为准（sync，默认：新增、换房型、更新信息，并去掉本次涉及房型里表外不一致的房间）和只新增与更新（overlay）。
import type { RoomGroupView, RoomPriceRowView, RoomPriceTableView } from './room-groups';
import { floorNumberOf, hasLetterO, importHeadKey, type ImportColumn, type SpaceImportIssue } from './space-import';
import { MAX_CAPACITY, MAX_DISPLAY_NAME, MAX_NAME_EN, MAX_SPACE_NOTE, SPACE_CODE_RE } from './spaces';

/** 《房间列表导入模板》七列（必填深红底、选填深灰底） */
export const ROOM_LIST_COLUMNS: readonly ImportColumn[] = [
  { name: '房号', required: true, width: 20 },
  { name: '房间类型', required: true, width: 14 },
  { name: '消费分区', required: true, width: 14 },
  { name: '可容纳人数', required: true, width: 14 },
  { name: '房间名称', required: false, width: 14 },
  { name: '英文名', required: false, width: 14 },
  { name: '房间描述', required: false, width: 20 },
];

export const ROOM_LIST_NOTES =
  '填写须知：\n1、请勿修改表格结构\n2、红色字段为必填项，黑色字段为选填项\n3、房号：最多10位数字、字母，在本企业内不可重复\n4、房间类型：请填写“房间类型”添加的类型\n5、消费分区：请填写“消费分区”添加的区域\n6、可容纳人数：请填写正整数\n7、房间名称：最多10字，如梅园、兰园\n8、英文名：最多50字\n9、房间描述：最多100字';

export const MAX_ROOM_LIST_ROWS = 1000;

export const ROOM_LIST_IMPORT_MODES = ['sync', 'overlay'] as const;
export type RoomListImportMode = (typeof ROOM_LIST_IMPORT_MODES)[number];

export const ROOM_LIST_SCOPES = ['room', 'leisure', 'lobby'] as const;
export type RoomListScope = (typeof ROOM_LIST_SCOPES)[number];

export interface RoomListScopeMeta {
  label: string;
  badge: string;
  summary: string;
  fileName: string;
  templateLabel: string;
  desc: string;
}

export const ROOM_LIST_SCOPE_META: Record<RoomListScope, RoomListScopeMeta> = {
  room: {
    label: '房间列表',
    badge: '7 列模板',
    summary: '按摩房、泰式房、足浴房、SPA 房、客房、轰趴房等房号与人数。',
    fileName: '房间列表导入模板.xlsx',
    templateLabel: '下载《房间列表》模板',
    desc: '沿用 7 列模板：房号、房间类型、消费分区、可容纳人数（必填），房间名称、英文名、房间描述（选填）。不改动房价与房型分组。',
  },
  leisure: {
    label: '休闲娱乐',
    badge: '虫洞 / 电竞',
    summary: '虫洞舱、电竞位、台球、斯诺克等编号、类型与分区。',
    fileName: '休闲娱乐信息导入模板.xlsx',
    templateLabel: '下载《休闲娱乐信息》模板',
    desc: '沿用 7 列模板：房号（台位/设备号）、房间类型（如 虫洞、电竞、台球、斯诺克）、消费分区、可容纳人数（必填），名称、英文名、描述（选填）。不涉及价格。',
  },
  lobby: {
    label: '休息大厅床位',
    badge: '按排自动分',
    summary: 'L1–L9 等排号床位，系统按字母 + 首位数字自动分排。',
    fileName: '休息大厅床位导入模板.xlsx',
    templateLabel: '下载《休息大厅床位》模板',
    desc: '沿用 7 列模板：房号（床位号）、房间类型（填 休息大厅）、消费分区（如 三楼）、可容纳人数（填 1）、名称、英文名、描述。不涉及价格。',
  },
};

export const ROOM_LIST_MODE_LABELS: Record<RoomListImportMode, string> = {
  sync: '以房间列表为准（同步对齐）',
  overlay: '只新增与更新',
};

export const ROOM_LIST_MODE_HINTS: Record<RoomListImportMode, string> = {
  sync: '按表新增、更新人数与分区，并去掉本次涉及类型下表外多余的编号（不动价格与其他未提到的类型）。',
  overlay: '只新增或更新表里的编号，不改动任何价格，不删除表外已有房间/台位/床位。',
};

/** 认出《房间列表》表头：有「房号」和「房间类型」 */
export function isRoomListHeader(header: readonly string[]): boolean {
  const h = new Set(header.map(importHeadKey));
  return h.has('房号') && h.has('房间类型');
}

export interface RoomListRow {
  row: number;
  code: string;
  type: string;
  area: string;
  floorNo: number | null;
  capacity: number;
  name: string | null;
  nameEn: string | null;
  note: string | null;
}

const colIndex = (header: readonly string[], name: string): number => header.map(importHeadKey).indexOf(importHeadKey(name));

const norm = (s: string): string => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

function spaceCodeOf(raw: string): string {
  return raw.normalize('NFKC').replace(/\s+/g, '').toUpperCase();
}

function capacityOf(raw: string): number | null {
  const t = raw
    .normalize('NFKC')
    .replace(/\s*(人|位|座)$/, '')
    .trim();
  if (!/^\d+(\.0+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isInteger(n) && n >= 1 && n <= MAX_CAPACITY ? n : null;
}

function optionalText(v: string, label: string, max: number, problems: string[]): string | null {
  const t = v.replace(/\s*\n\s*/g, ' ').trim();
  if (!t) return null;
  if ([...t].length > max) problems.push(`${label}超过 ${max} 个字`);
  return t;
}

/** 读《房间列表》：一行一间；问题记在 issues，非阻断提醒记在 notices */
export function parseRoomList(header: readonly string[], rows: readonly { row: number; cells: readonly string[] }[]): { rows: RoomListRow[]; issues: SpaceImportIssue[]; notices: string[] } {
  const col = {
    code: colIndex(header, '房号'),
    type: colIndex(header, '房间类型'),
    area: colIndex(header, '消费分区'),
    capacity: colIndex(header, '可容纳人数'),
    name: colIndex(header, '房间名称'),
    nameEn: colIndex(header, '英文名'),
    note: colIndex(header, '房间描述'),
  };
  const requiredCols: [string, number][] = [
    ['房号', col.code],
    ['房间类型', col.type],
    ['消费分区', col.area],
    ['可容纳人数', col.capacity],
  ];
  const missing = requiredCols.filter(([, i]) => i < 0).map(([n]) => n);
  if (missing.length) return { rows: [], issues: [{ row: 1, message: `表头少了「${missing.join('」「')}」：请下载《房间列表导入模板》，第二行是表头` }], notices: [] };
  const body = rows.filter((r) => r.cells.some((c) => c.trim()));
  if (body.length === 0) return { rows: [], issues: [{ row: 1, message: '表里只有表头，没有要导入的房间' }], notices: [] };
  if (body.length > MAX_ROOM_LIST_ROWS) return { rows: [], issues: [{ row: 1, message: `一次最多导入 ${MAX_ROOM_LIST_ROWS} 间，这份有 ${body.length} 行，请分成几份` }], notices: [] };
  const at = (cells: readonly string[], i: number) => (i >= 0 ? (cells[i] ?? '') : '').trim();
  const out: RoomListRow[] = [];
  const issues: SpaceImportIssue[] = [];
  const notices: string[] = [];
  const seen = new Map<string, number>();
  for (const r of body) {
    const problems: string[] = [];
    const code = spaceCodeOf(at(r.cells, col.code));
    const type = at(r.cells, col.type).replace(/\s*\n\s*/g, ' ');
    const area = at(r.cells, col.area).replace(/\s+/g, '');
    const capText = at(r.cells, col.capacity);
    if (!code) problems.push('房号没填');
    else if (!SPACE_CODE_RE.test(code)) problems.push(`房号「${code}」不对：要字母开头、2–8 位字母或数字（如 S301）`);
    const first = code ? seen.get(code) : undefined;
    if (first !== undefined) problems.push(`房号 ${code} 和第 ${first} 行重了`);
    if (!type) problems.push('房间类型没填');
    else if ([...type].length > 12) problems.push(`房间类型「${type}」超过 12 个字`);
    if (!area) problems.push('消费分区没填（写楼层，如「三楼」，或「楼层与区域」里已有的区域）');
    const capacity = capacityOf(capText);
    if (capacity === null) problems.push(capText ? `可容纳人数「${capText}」不对：写 1–${MAX_CAPACITY} 的正整数` : '可容纳人数没填');
    const name = optionalText(at(r.cells, col.name), '房间名称', MAX_DISPLAY_NAME, problems);
    const nameEn = optionalText(at(r.cells, col.nameEn), '英文名', MAX_NAME_EN, problems);
    const note = optionalText(at(r.cells, col.note), '房间描述', MAX_SPACE_NOTE, problems);
    if (code && first === undefined) seen.set(code, r.row);
    if (problems.length) {
      issues.push({ row: r.row, message: problems.join('；') });
      continue;
    }
    if (hasLetterO(code)) notices.push(`第 ${r.row} 行房号 ${code} 里有字母 O，请核对是不是数字 0`);
    out.push({ row: r.row, code, type, area, floorNo: floorNumberOf(area), capacity: capacity!, name, nameEn, note });
  }
  return { rows: out, issues, notices };
}

// ───────────────────────── 对齐到价格表房型行 ─────────────────────────

export interface RoomListMatch {
  group: RoomGroupView | null;
  row: RoomPriceRowView;
  /** 这次匹配覆盖哪些房型行（sync 模式清理表外多余房间时用）：直接按组名匹配的覆盖整组，按别名/精确行名匹配的覆盖对应行 */
  coveredCategoryIds: number[];
  /** 同人数下有多个候选房型（如客房的豪华/舒享大床房）且为新房：预览里提示确认 */
  ambiguous: boolean;
}

const inferredCapacity = (name: string): number | null => {
  if (/一人|单人|1人/.test(name)) return 1;
  if (/二人|两人|双人|情侣|2人/.test(name)) return 2;
  if (/三人|3人/.test(name)) return 3;
  if (/四人|4人/.test(name)) return 4;
  return null;
};

interface AliasRule {
  test: RegExp;
  groupTest: RegExp;
  rowFilter?: (r: RoomPriceRowView) => boolean;
}

/** 门店《房间列表》常见房间类型名称 → 价格表房间类型与行筛选 */
const ROOM_LIST_ALIASES: readonly AliasRule[] = [
  { test: /情侣/, groupTest: /足浴/, rowFilter: (r) => /情侣/.test(r.name) },
  { test: /足浴.*(娱乐|棋牌)/, groupTest: /足浴/, rowFilter: (r) => /棋牌|娱乐/.test(r.name) },
  { test: /^足浴房?$/, groupTest: /足浴/, rowFilter: (r) => !/情侣|棋牌|娱乐|投影/.test(r.name) },
  { test: /^娱乐房$/, groupTest: /棋牌/ },
];

/** 把《房间列表》的一行（房间类型 + 可容纳人数）对到价格表里对应的房型行（保留已有房价） */
export function matchRoomListTarget(row: Pick<RoomListRow, 'type' | 'capacity'>, table: RoomPriceTableView, currentCategoryId: number | null): RoomListMatch | null {
  const targetType = norm(row.type);
  const groupedRows: { group: RoomGroupView; row: RoomPriceRowView }[] = table.groups.flatMap((g) => g.rows.map((r) => ({ group: g, row: r })));

  // ① 直接写了价格表「组内」的「房间名称」（如「SPA房二人间」「豪华大床房」「棋牌房」），优先于还没归组的旧房型
  const exactRow = groupedRows.find((x) => norm(x.row.name) === targetType);
  if (exactRow) return { group: exactRow.group, row: exactRow.row, coveredCategoryIds: [exactRow.row.categoryId], ambiguous: false };

  // ② 按房间类型（组名 / 组头业态）直接对上，或走别名规则
  let group: RoomGroupView | null = table.groups.find((g) => norm(g.name) === targetType || (g.businessType && norm(g.businessType) === targetType)) ?? null;
  let pool: RoomPriceRowView[] = group ? group.rows : [];
  let covered: number[] = pool.map((r) => r.categoryId);

  if (!group) {
    for (const rule of ROOM_LIST_ALIASES) {
      if (!rule.test.test(row.type)) continue;
      const g = table.groups.find((x) => rule.groupTest.test(x.name));
      if (!g) continue;
      const filtered = rule.rowFilter ? g.rows.filter(rule.rowFilter) : g.rows;
      if (filtered.length) {
        group = g;
        pool = filtered;
        covered = filtered.map((r) => r.categoryId);
        break;
      }
    }
  }
  if (!group || pool.length === 0) {
    // 兜底：匹配还没归组的旧房型名
    const exactUngrouped = table.ungrouped.find((r) => norm(r.name) === targetType);
    if (exactUngrouped) return { group: null, row: exactUngrouped, coveredCategoryIds: [exactUngrouped.categoryId], ambiguous: false };
    return null;
  }

  // ③ 在候选行里按人数对上
  let candidates = pool.filter((r) => r.capacity === row.capacity);
  if (candidates.length === 0) candidates = pool.filter((r) => r.capacity === null && inferredCapacity(r.name) === row.capacity);
  if (candidates.length === 0 && pool.length === 1 && pool[0]!.capacity === null) candidates = pool;
  if (candidates.length === 0) return null;

  if (candidates.length === 1) return { group, row: candidates[0]!, coveredCategoryIds: covered, ambiguous: false };

  // 同人数多个候选行（如客房的「豪华大床房」「舒享大床房」）：原来就在其中一个的留原行，否则选房间最多的那行并提示
  const kept = currentCategoryId !== null ? candidates.find((r) => r.categoryId === currentCategoryId) : undefined;
  if (kept) return { group, row: kept, coveredCategoryIds: covered, ambiguous: false };
  const picked = [...candidates].sort((a, b) => b.rooms.length - a.rooms.length)[0]!;
  return { group, row: picked, coveredCategoryIds: covered, ambiguous: true };
}

// ───────────────────────── 预览与结果类型 ─────────────────────────

export interface RoomListImportPreview {
  fileName: string;
  sha256: string;
  mode: RoomListImportMode;
  digest: string;
  totalRows: number;
  issues: SpaceImportIssue[];
  notices: string[];
  blocked: { code: string; row: number; reason: string }[];
  created: { code: string; group: string; rowName: string; capacity: number; floorName: string }[];
  restored: { code: string; group: string; rowName: string; capacity: number; floorName: string }[];
  moved: { code: string; fromGroup: string; fromRow: string; toGroup: string; toRow: string; changes: string[] }[];
  updated: { code: string; group: string; rowName: string; changes: string[] }[];
  removed: { code: string; group: string; rowName: string }[];
  unchangedCount: number;
  ok: boolean;
}
