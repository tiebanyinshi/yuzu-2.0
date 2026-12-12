// 空间台账的新导入模版「房型台账」（店主 2026-12-07《CRM空间台账模版替换与导入需求说明》，docs/SPACES.md 第 13 节）：
// 一行一个房型，八列：房型、总数、收费参考、费用备注、区域、CRM模块、房间备注、其他备注。
// 「房间备注」一行一种几人房：「单人间：S310—S311（2间）」——房号区间展开成一间一间，数出来的要与「（N间）」一致，
// 各行加起来要等于「总数」。页面预览与服务端共用这一份解析（服务端写入前在锁里再解析一遍）。

import { MAX_BUSINESS_TYPE, SPACE_BUSINESS_TYPES, SPACE_CODE_RE } from './spaces';

export const ROOM_TYPE_COLUMNS = ['房型', '总数', '收费参考', '费用备注', '区域', 'CRM模块', '房间备注', '其他备注'] as const;
export type RoomTypeColumn = (typeof ROOM_TYPE_COLUMNS)[number];
/** 表头的其他写法（去掉空格、全角括号以后比） */
export const ROOM_TYPE_COLUMN_ALIASES: Record<string, RoomTypeColumn> = {
  房型名称: '房型',
  间数: '总数',
  总间数: '总数',
  费用标准: '收费参考',
  收费标准: '收费参考',
  费用标注: '费用备注',
  板块: 'CRM模块',
  CRM板块: 'CRM模块',
  模块: 'CRM模块',
  房间明细: '房间备注',
  备注: '其他备注',
};
export const ROOM_TYPE_REQUIRED: readonly RoomTypeColumn[] = ['房型', '总数', '区域', '房间备注'];

export const MAX_ROOM_TYPE_NAME = 12;
export const MAX_ROOM_TYPE_AREA = 8;
export const MAX_ROOM_TYPE_MODULE = 12;
export const MAX_FEE_REF = 60;
export const MAX_FEE_NOTE = 200;
export const MAX_OTHER_NOTE = 200;
/** 一个区间最多展开多少间（写错成 S310—S3180 时不至于展开出几千间） */
export const MAX_RANGE_ROOMS = 200;
export const MAX_ROOM_TYPE_ROWS = 300;
/** CRM模块空着按「房态中心」（SL4） */
export const DEFAULT_ROOM_TYPE_MODULE = '房态中心';

export interface RoomTypeGroup {
  /** 几人房：「单人间」「双人间」；没写就是空 */
  label: string;
  /** 按名字推的容量（单人 1、双人 2、6人间 6），推不出为空 */
  capacity: number | null;
  rooms: string[];
  /** 区间里按「不含尾号 4」没算进来的房号（SL3：区间展开与「（N间）」对不上、去掉尾号 4 正好对上时） */
  skipped: string[];
}

export interface RoomTypeRow {
  /** 文件行号（表头是第 1 行） */
  row: number;
  name: string;
  total: number;
  feeRef: string;
  feeNote: string;
  area: string;
  module: string;
  groups: RoomTypeGroup[];
  otherNote: string;
}

export interface RoomTypeIssue {
  row: number;
  message: string;
}

const CN_DIGITS: Record<string, number> = { 单: 1, 一: 1, 双: 2, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

/** 「单人间」→ 1、「双人间」→ 2、「6人间」→ 6；推不出为空 */
export function capacityOfLabel(label: string): number | null {
  const m = /^(\d{1,3}|[单一双两二三四五六七八九十])人/.exec(label.trim());
  if (!m) return null;
  const n = /^\d+$/.test(m[1]!) ? Number(m[1]) : CN_DIGITS[m[1]!]!;
  return n >= 1 && n <= 999 ? n : null;
}

/** 「8间」「8」→ 8；写不对为空 */
export function parseRoomTotal(text: string): number | null {
  const m = /^(\d{1,4})\s*间?$/.exec(text.normalize('NFKC').trim());
  return m ? Number(m[1]) : null;
}

const RANGE_SEP = /\s*(?:[—–―‒−\-~～]+|至|到)\s*/;
const LIST_SEP = /[、,，;；/\s]+/;

/** 房号写法：字母 + 数字（S310），区间的后一半可以只写数字（S310—318） */
function splitCode(code: string): { prefix: string; digits: string } | null {
  const m = /^([A-Z]*)(\d+)$/.exec(code);
  return m ? { prefix: m[1]!, digits: m[2]! } : null;
}

/** 一串房号（区间与单间混写）展开成一间一间；写不对返回原因 */
export function expandRoomList(text: string): { rooms: string[]; fromRange: Set<string>; error: string | null } {
  const rooms: string[] = [];
  const fromRange = new Set<string>();
  const parts = text
    .normalize('NFKC')
    .toUpperCase()
    .split(LIST_SEP)
    .map((s) => s.trim())
    .filter(Boolean);
  // 「S310 — S311」中间有空格时上面按空格拆开了：把孤立的区间符号与前后两段接回去
  const tokens: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (/^(?:[—–―‒−\-~～]+|至|到)$/.test(p) && tokens.length && i + 1 < parts.length) {
      tokens[tokens.length - 1] = `${tokens.at(-1)}-${parts[++i]}`;
    } else if (/(?:[—–―‒−\-~～]|至|到)$/.test(p) && i + 1 < parts.length) {
      tokens.push(`${p}${parts[++i]}`);
    } else if (/^(?:[—–―‒−\-~～]|至|到)/.test(p) && tokens.length) {
      tokens[tokens.length - 1] = `${tokens.at(-1)}${p}`;
    } else tokens.push(p);
  }
  for (const t of tokens) {
    const ends = t.split(RANGE_SEP).filter(Boolean);
    if (ends.length === 1) {
      if (!SPACE_CODE_RE.test(ends[0]!)) return { rooms, fromRange, error: `房号「${ends[0]}」写法不对（字母开头，后面是数字或字母，2–8 位）` };
      rooms.push(ends[0]!);
      continue;
    }
    if (ends.length !== 2) return { rooms, fromRange, error: `「${t}」看不懂，区间请写成 S310—S318` };
    const a = splitCode(ends[0]!);
    const b = splitCode(ends[1]!);
    if (!a || !b) return { rooms, fromRange, error: `区间「${t}」两头要是字母加数字，如 S310—S318` };
    const prefix = a.prefix;
    if (b.prefix && b.prefix !== prefix) return { rooms, fromRange, error: `区间「${t}」两头的字母不一样` };
    const from = Number(a.digits);
    // 后一半可以只写末几位：S310—18 = S310—S318
    const tail = !b.prefix && b.digits.length < a.digits.length ? a.digits.slice(0, a.digits.length - b.digits.length) + b.digits : b.digits;
    const to = Number(tail);
    if (to < from) return { rooms, fromRange, error: `区间「${t}」后面的房号比前面的小` };
    if (to - from + 1 > MAX_RANGE_ROOMS) return { rooms, fromRange, error: `区间「${t}」超过 ${MAX_RANGE_ROOMS} 间，请检查是否写错` };
    const width = a.digits.length;
    for (let n = from; n <= to; n++) {
      const code = `${prefix}${String(n).padStart(width, '0')}`;
      if (!SPACE_CODE_RE.test(code)) return { rooms, fromRange, error: `房号「${code}」写法不对（字母开头，2–8 位）` };
      rooms.push(code);
      fromRange.add(code);
    }
  }
  return { rooms, fromRange, error: null };
}

/**
 * 「房间备注」：一行一种几人房，「单人间：S310—S311（2间）」。类型可以不写（只写房号）；「（N间）」可以不写，写了就要对得上。
 * 返回每一行的房号与问题（问题里写第几行、数出几间、标注几间）
 */
export function parseRoomNote(text: string): { groups: RoomTypeGroup[]; errors: string[] } {
  const groups: RoomTypeGroup[] = [];
  const errors: string[] = [];
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  lines.forEach((raw, i) => {
    const where = lines.length > 1 ? `房间备注第 ${i + 1} 行` : '房间备注';
    const line = raw.normalize('NFKC');
    const m = /^(?:([^:]{1,12}?)\s*:)?\s*(.*?)\s*(?:\(\s*(\d{1,4})\s*间?\s*\))?\s*[。.]?$/.exec(line);
    if (!m || !m[2]) {
      errors.push(`${where}「${raw}」没写房号`);
      return;
    }
    const label = (m[1] ?? '').trim();
    const { rooms: all, fromRange, error } = expandRoomList(m[2]);
    if (error) {
      errors.push(`${where}：${error}`);
      return;
    }
    if (all.length === 0) {
      errors.push(`${where}「${raw}」没写房号`);
      return;
    }
    let rooms = all;
    let skipped: string[] = [];
    const declared = m[3] === undefined ? null : Number(m[3]);
    if (declared !== null && declared !== all.length) {
      // SL3：不少门店不设尾号 4 的房间（S312—S318 标 6 间 = 没有 S314）。去掉区间里尾号 4 的正好对上就按这样算，预览里写明
      const skip = all.filter((c) => fromRange.has(c) && c.endsWith('4'));
      if (skip.length && all.length - skip.length === declared) {
        rooms = all.filter((c) => !skip.includes(c));
        skipped = skip;
      } else {
        errors.push(`${where}${label ? `（${label}）` : ''}解析出 ${all.length} 间但标注 ${declared} 间`);
        return;
      }
    }
    groups.push({ label, capacity: capacityOfLabel(label), rooms, skipped });
  });
  return { groups, errors };
}

/** 一组房号压成区间：S310、S311、S312、S320 → 「S310—S312、S320」（导出用；再导入展开回同样的房号） */
export function compressRooms(codes: readonly string[]): string {
  const out: string[] = [];
  let run: { prefix: string; width: number; from: number; to: number; first: string; last: string } | null = null;
  const flush = () => {
    if (!run) return;
    out.push(run.from === run.to ? run.first : run.to === run.from + 1 ? `${run.first}、${run.last}` : `${run.first}—${run.last}`);
    run = null;
  };
  for (const code of codes) {
    const s = splitCode(code);
    if (s && run && s.prefix === run.prefix && s.digits.length === run.width && Number(s.digits) === run.to + 1) {
      run.to += 1;
      run.last = code;
      continue;
    }
    flush();
    if (s) run = { prefix: s.prefix, width: s.digits.length, from: Number(s.digits), to: Number(s.digits), first: code, last: code };
    else out.push(code);
  }
  flush();
  return out.join('、');
}

/** 导出：每种几人房一行「单人间：S310—S311（2间）」 */
export function formatRoomNote(groups: readonly { label: string; rooms: readonly string[] }[]): string {
  return groups
    .filter((g) => g.rooms.length)
    .map((g) => `${g.label ? `${g.label}：` : ''}${compressRooms(g.rooms)}（${g.rooms.length}间）`)
    .join('\n');
}

/** 容量推回几人房的名字（导出时房间没有记几人房类型用） */
export function labelOfCapacity(capacity: number | null): string {
  if (capacity === 1) return '单人间';
  if (capacity === 2) return '双人间';
  if (capacity && capacity <= 10) return `${'一二三四五六七八九十'[capacity - 1]}人间`;
  return capacity ? `${capacity}人间` : '';
}

export const normalizeRoomTypeHeader = (h: string): string => {
  const t = h.normalize('NFKC').trim().replace(/\s+/g, '').toUpperCase();
  return ROOM_TYPE_COLUMN_ALIASES[t] ?? t;
};

/** 读出的一张表（表头 + 各行单元格）→ 房型行与问题；只看文件本身，与系统里已有的比对由服务端做 */
export function parseRoomTypeSheet(header: readonly string[], rows: readonly { row: number; cells: readonly string[] }[]): { rows: RoomTypeRow[]; issues: RoomTypeIssue[] } {
  const norm = header.map(normalizeRoomTypeHeader);
  const col = new Map(ROOM_TYPE_COLUMNS.map((c) => [c, norm.indexOf(c)]));
  const missing = ROOM_TYPE_REQUIRED.filter((c) => (col.get(c) ?? -1) < 0);
  if (missing.length) return { rows: [], issues: [{ row: 1, message: `表头缺少「${missing.join('」「')}」列（模版的列：${ROOM_TYPE_COLUMNS.join('、')}）` }] };
  const issues: RoomTypeIssue[] = [];
  const cell = (cells: readonly string[], c: RoomTypeColumn, keepLines = false) => {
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
  const body = rows.filter((r) => r.cells.some((c) => c.trim()));
  if (body.length === 0) issues.push({ row: 1, message: '文件里只有表头，没有要导入的房型' });
  if (body.length > MAX_ROOM_TYPE_ROWS) issues.push({ row: 1, message: `一份文件最多 ${MAX_ROOM_TYPE_ROWS} 个房型，请分批导入` });
  const out: RoomTypeRow[] = [];
  const nameAt = new Map<string, number>();
  const roomAt = new Map<string, { row: number; name: string }>();
  for (const r of body) {
    const problems: string[] = [];
    const name = cell(r.cells, '房型');
    const area = cell(r.cells, '区域');
    const totalText = cell(r.cells, '总数');
    const total = parseRoomTotal(totalText);
    const feeRef = cell(r.cells, '收费参考');
    const feeNote = cell(r.cells, '费用备注', true);
    const module = cell(r.cells, 'CRM模块') || DEFAULT_ROOM_TYPE_MODULE;
    const otherNote = cell(r.cells, '其他备注', true);
    if (!name) problems.push('房型没填');
    else if ([...name].length > MAX_ROOM_TYPE_NAME) problems.push(`房型「${name}」超过 ${MAX_ROOM_TYPE_NAME} 个字`);
    if (!area) problems.push('区域没填');
    else if ([...area].length > MAX_ROOM_TYPE_AREA) problems.push(`区域「${area}」超过 ${MAX_ROOM_TYPE_AREA} 个字`);
    if (total === null) problems.push(totalText ? `总数「${totalText}」看不懂，请写成「8间」或 8` : '总数没填');
    if ([...feeRef].length > MAX_FEE_REF) problems.push(`收费参考超过 ${MAX_FEE_REF} 个字`);
    if ([...feeNote].length > MAX_FEE_NOTE) problems.push(`费用备注超过 ${MAX_FEE_NOTE} 个字`);
    if ([...otherNote].length > MAX_OTHER_NOTE) problems.push(`其他备注超过 ${MAX_OTHER_NOTE} 个字`);
    if ([...module].length > MAX_ROOM_TYPE_MODULE) problems.push(`CRM模块超过 ${MAX_ROOM_TYPE_MODULE} 个字`);
    const { groups, errors } = parseRoomNote(cell(r.cells, '房间备注', true));
    problems.push(...errors);
    const count = groups.reduce((s, g) => s + g.rooms.length, 0);
    if (!errors.length && total !== null && count !== total) problems.push(`总间数与房间明细不符：总数 ${total} 间，房间备注里是 ${count} 间`);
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
    out.push({ row: r.row, name, total: total ?? 0, feeRef, feeNote, area, module, groups, otherNote });
  }
  return { rows: out, issues };
}

// ───────────────────────── 预览与写入（服务端与系统里已有的比对后返回） ─────────────────────────

/** 两种写入方式：以新表为准（删掉文件里没有的、只留文件里的）、覆盖房型（文件里的新建或更新，别的不动） */
export const ROOM_TYPE_MODES = ['overlay', 'replace'] as const;
export type RoomTypeMode = (typeof ROOM_TYPE_MODES)[number];
// 2026-12-08 店主：两种方式叫「覆盖房型」与「只用导入的房型」（原来的房型全部清空）；原名「更替所有房型」。
// 2026-12-12 店主：选「覆盖」以为会以新表为准、旧房间却还在——「只用导入的房型」改叫「以新表为准」、文件里没有的直接删掉，
// 「覆盖房型」名字后面写明文件里没写的不动（docs/CRM_ROOM_FLOW.md 第 46 节，PENDING_DECISIONS RF56）
export const ROOM_TYPE_MODE_LABELS: Record<RoomTypeMode, string> = { overlay: '覆盖房型（表里没有的不动）', replace: '以新表为准（表里没有的删掉）' };
export const ROOM_TYPE_MODE_HINTS: Record<RoomTypeMode, string> = {
  overlay: '保留原有房型：文件里的房型一样的不动，有变化的更新，没有的新建；文件里没写的房型与房间不动',
  replace: '只留文件里的：原有的房型与房间文件里没写的都删掉（台账、停用列表里都不再列，历史单据照旧显示原房号）；客房、大厅类房型不动',
};

/** 一间房在预览里的状态：新建、已有（同一房型）、要从别的房型挪过来、台账里有但停用了（会重新启用） */
export const ROOM_TYPE_ROOM_STATES = ['new', 'same', 'moved', 'inactive'] as const;
export type RoomTypeRoomState = (typeof ROOM_TYPE_ROOM_STATES)[number];
export const ROOM_TYPE_ROOM_STATE_LABELS: Record<RoomTypeRoomState, string> = { new: '新房间', same: '已有', moved: '换房型', inactive: '已停用' };

export interface RoomTypePreviewRoom {
  code: string;
  /** 几人房（单人间 / 双人间） */
  label: string;
  capacity: number | null;
  state: RoomTypeRoomState;
  /** 现在归哪个房型（直接指定的，或按业态归的；没有为空） */
  currentType: string | null;
  /** 楼层：已有的房间是台账里的；新房间按房号第一位数字推（SL2），推不出为空 */
  floor: string | null;
  /** 覆盖时这一间要改什么（换房型、几人房、容量、启用）；空 = 不用改 */
  changes: string[];
}

/** 覆盖房型时这一行：新建、更新、未变 */
export type RoomTypeChange = 'new' | 'updated' | 'unchanged';

export interface RoomTypePreviewRow extends RoomTypeRow {
  /** 系统里没有这个在用的房型（按名字，不分大小写） */
  isNew: boolean;
  categoryId: number | null;
  rooms: RoomTypePreviewRoom[];
  change: RoomTypeChange;
  /** 房型本身要改的（收费参考、费用备注、区域、板块、其他备注） */
  changes: string[];
}

export interface RoomTypeReplacePlan {
  /** 「更替所有房型」管的范围里现在有几个房型、几间房（二次确认写「将删除现有全部 N 个房型 / M 个房间」，提交时带回核对） */
  types: number;
  rooms: number;
  /** 文件里没有、会停用的房型与间数 */
  removeTypes: string[];
  removeRooms: number;
  /** 要停用的房间里有人用着的：按房型列出，整份不能写 */
  blockers: { type: string; rooms: string[] }[];
}

export interface RoomTypePreview {
  fileName: string;
  fileSha256: string;
  rows: RoomTypePreviewRow[];
  issues: RoomTypeIssue[];
  summary: { types: number; newTypes: number; existingTypes: number; rooms: number; newRooms: number; movedRooms: number; updated: number; unchanged: number };
  /** 系统里现在的房型与房间（更替的范围：技师服务、开单即占用两类房型） */
  current: { types: number; rooms: number };
  replace: RoomTypeReplacePlan;
}

export interface RoomTypeImportRecord {
  id: number;
  mode: RoomTypeMode;
  fileName: string;
  typeCount: number;
  createdTypes: number;
  updatedTypes: number;
  unchangedTypes: number;
  removedTypes: number;
  createdRooms: number;
  updatedRooms: number;
  removedRooms: number;
  skippedTypes: string[];
  createdByName: string;
  createdAt: string;
}

/**
 * 价目表切换生效以后按「房间价格」写房型与房间的结果（店主 2026-12-11：备注里的房间号就是这个房型的房间，docs/CRM_ROOM_FLOW.md 第 27 节）。
 * 只加不减：表里没写的房型、房间不停用
 */
export interface RoomTypeSyncResult {
  /** 写了房号、写成了的房型（含本来就一样的） */
  types: string[];
  /** 新建的房型 */
  createdTypes: string[];
  /** 停用着、重新启用的房型 */
  reactivatedTypes: string[];
  /** 新建的房间（房号） */
  createdRooms: string[];
  /** 改归这个房型或重新启用的房间（只改了几人间的也算） */
  movedRooms: string[];
  /** 放进大类的房型：「头疗房 → SPA 房」（店主 2026-12-11：SPA 房这一类里分 SPA 房和头疗房） */
  groupedTypes: string[];
  /** 以新表为准导入时停用的房间（表里写到的大类里、表里没有的，迁移 984） */
  removedRooms: string[];
  /** 没写成的房型与原因 */
  blocked: { name: string; reason: string }[];
  /** 备注里没写房号的房型：不建房间 */
  noRooms: string[];
  /** 休息大厅按表里的排分区（店主 2026-12-12）：新建的分区、放进分区的床位数；表里没有休息大厅的没有这一项 */
  hallZones?: { created: string[]; beds: number };
  /** 客房按表建（店主 2026-12-12）：新建的、挂上 / 改房型 / 重新启用的、以新表为准停用的客房房间（房号），新建或改了房价的客房房型；表里没有客房的没有这一项 */
  hotel?: { created: string[]; updated: string[]; removed: string[]; types: string[] };
  /**
   * 餐饮包房按表建成餐饮的桌台（店主 2026-12-12，docs/CRM_ROOM_FLOW.md 第 40 节）：新加的分区、新建的包房房型（带低消）、新建的桌台、已有不改的桌台、
   * 以新表为准停用的房态页同号空间；表里没有餐饮包房的没有这一项
   */
  dining?: { zones: string[]; types: string[]; created: string[]; kept: string[]; removed: string[] };
}

/** 价目表「房间价格」切换生效建的新房间的业态（店主 2026-12-11）：房型名里含常用业态的用它（spa房 → SPA、足浴情侣房 → 足浴，取最长的），都不含用房型名（棋牌房、餐饮包房） */
export function businessTypeOfName(name: string): string {
  const upper = name.toUpperCase();
  const hit = [...SPACE_BUSINESS_TYPES].filter((t) => upper.includes(t.toUpperCase())).sort((a, b) => b.length - a.length)[0];
  return hit ?? [...name].slice(0, MAX_BUSINESS_TYPE).join('');
}

/** 新房间按房号推楼层：字母后面第一位数字（S310 → 3 层，楼层编码 L3）；推不出为空 */
export function floorDigitOf(code: string): number | null {
  const m = /^[A-Z]+(\d)\d{2,}$/.exec(code);
  return m ? Number(m[1]) : null;
}
