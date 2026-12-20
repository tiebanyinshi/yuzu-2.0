// 房间价格表第 5 批 5b（店主 2026-12-16，房间价格表设计稿（#719）第 6 节，JG10、JG13、JG14、JG24）：
// 店里《房间价格表》的读法、预览与以表为准的差异，纯函数，不接库、不接页面、不动钱。
//   · 表头在前 10 行里找（第 1 行是合并的标题「房间价格表」）；NFKC、去空格星号后按别名认；导出带的「板块」「怎么收」两列照认；
//   · 一组 = 房间类型（纵向合并格，只有第一行有值，往下填）；一行 = 房型；同组重名按人数补成「X · 单人 / 双人」；
//   · 金额一律整数分；房号用 、，, 空格分隔，末尾多余的分隔符不管，F301—F307 区间照房型台账的写法（与房间数量对不上时去掉尾号 4 正好对上就按这样算）；
//   · 收法六种（按摩后计时、按小时、只卖套餐、客房、按人按小时、不收），写了「怎么收」照写的，没写照第 6.1 节自动认；
//     收费方案与 5a 同一个类型（@shared/room-price-plan 的 RoomPricePlanFull，5d 合成），读出来以后照 5a 的规矩再核对一遍；
//   · 中文房号（台球01、斯诺克、二人电竞房）只给建议编号（JG14），中文留作显示名，调用方确认了才用；
//   · 餐饮包房跳过（FJ29，在「餐饮」里配）；床位号「待补充」照读、标没填全。
// 问题分两档：error（整份不写）、warn（标黄，照导）。

import { parseYuan } from './money';
import { DEFAULT_FREE_MINUTES, ROOM_PRICE_MODE_LABELS, ROOM_PRICE_MODES, roomPricePlanProblem, type RoomPriceMode, type RoomPricePlanFull, type RoomPriceTier } from './room-price-plan';
import { DEPARTMENT_NAMES, type RoomDepartment } from './room-center-rules';
import { parseDepartment } from './room-price-sheet';
import { compressRooms, expandRoomList } from './room-types';
import { SPACE_CODE_RE } from './spaces';
import { SKU_CODE_RE } from './product-library';

// ───────────────────────────── 列与表头 ─────────────────────────────

export const ROOM_PRICE_TABLE_COLUMNS = ['房间类型', '房间名称', '可入住人数', '房间数量', '起开价', '超时每小时/其他时段', '过夜/封顶', '备注', '房号', '板块', '怎么收', 'SKU编码'] as const;
export type RoomPriceTableColumn = (typeof ROOM_PRICE_TABLE_COLUMNS)[number];
/** 一定要有的列（认表也按这几列） */
export const ROOM_PRICE_TABLE_REQUIRED: readonly RoomPriceTableColumn[] = ['房间类型', '房间名称', '可入住人数', '起开价', '房号'];
export const ROOM_PRICE_TABLE_TITLE = '房间价格表';
/** 表头在前几行里找 */
export const ROOM_PRICE_TABLE_HEADER_SCAN = 10;
export const MAX_ROOM_PRICE_TABLE_ROWS = 300;
export const MAX_ROOM_PRICE_TABLE_NAME = 24;
export const MAX_ROOM_PRICE_TABLE_REMARK = 200;

const ALIASES: Record<string, RoomPriceTableColumn> = {
  类型: '房间类型',
  房型类别: '房间类型',
  房间类别: '房间类型',
  房型: '房间名称',
  房型名称: '房间名称',
  名称: '房间名称',
  人数: '可入住人数',
  入住人数: '可入住人数',
  可住人数: '可入住人数',
  几人间: '可入住人数',
  数量: '房间数量',
  间数: '房间数量',
  起开: '起开价',
  起步价: '起开价',
  超时每小时: '超时每小时/其他时段',
  超时: '超时每小时/其他时段',
  之后每小时: '超时每小时/其他时段',
  其他时段: '超时每小时/其他时段',
  过夜: '过夜/封顶',
  封顶: '过夜/封顶',
  过夜价: '过夜/封顶',
  '封顶/过夜': '过夜/封顶',
  房间号: '房号',
  床位号: '房号',
  其他备注: '备注',
  CRM模块: '板块',
  模块: '板块',
  收法: '怎么收',
  收费方式: '怎么收',
  计费方式: '怎么收',
  // 5d-3（JG27）：导出带的只读编码列
  SKU: 'SKU编码',
  商品编码: 'SKU编码',
  编码: 'SKU编码',
};

export const roomPriceTableHeaderKey = (h: string): string => {
  const t = h
    .normalize('NFKC')
    .replace(/[\s*＊]/g, '')
    .toUpperCase();
  return ALIASES[t] ?? t;
};

/** 是店里这张《房间价格表》的表头：有「房间类型」「房间名称」「房号」（给 readSheet 的 findHeader 用） */
export function isRoomPriceTableHeader(cells: readonly string[]): boolean {
  const h = new Set(cells.map(roomPriceTableHeaderKey));
  return h.has('房间类型') && h.has('房间名称') && h.has('房号');
}

// ───────────────────────────── 收法 ─────────────────────────────

// 六种收法（第 4 节）与一行的收费方案跟 5a 共用 @shared/room-price-plan 的类型（5d 合成一个）
const MODE_WORDS: Record<string, RoomPriceMode> = {
  ...Object.fromEntries(ROOM_PRICE_MODES.map((m) => [ROOM_PRICE_MODE_LABELS[m], m])),
  按摩: 'massage',
  按摩计时: 'massage',
  按时: 'hourly',
  计时: 'hourly',
  套餐: 'package',
  钟点房: 'hotel',
  按人: 'person',
  免费: 'free',
};
/** 「怎么收」那一格：六种的名字；空着 null；写不对 undefined */
export function parseRoomPriceMode(text: string): RoomPriceMode | null | undefined {
  const t = text.normalize('NFKC').replace(/\s+/g, '');
  if (!t) return null;
  return MODE_WORDS[t];
}

/** 默认宽限：JG5 整点后 10 分钟不加收；JG7 客房超时 15 分钟宽限 */
export const DEFAULT_GRACE_MINUTES: Record<RoomPriceMode, number | null> = { massage: 10, hourly: 10, package: null, hotel: 15, person: 10, free: null };
/** 之后每小时比起开的每小时贵这么多倍以上标黄（JG24 斯诺克「起开 19、之后 59.9」） */
export const HOUR_PRICE_WARN_RATIO = 2;

const emptyPlan = (mode: RoomPriceMode): RoomPricePlanFull => ({
  mode,
  freeMinutes: null,
  hourPrice: null,
  startPrice: null,
  startHours: null,
  capPrice: null,
  capHours: null,
  overnightPrice: null,
  tiers: [],
  graceMinutes: DEFAULT_GRACE_MINUTES[mode],
});

/** 分 → 店里表上的写法：1990 → 「19.9」、9900 → 「99」（只用整数运算，R06） */
const fmtYuan = (cents: number) => {
  const yuan = Math.trunc(cents / 100);
  const fen = cents % 100;
  return fen === 0 ? String(yuan) : `${yuan}.${String(fen).padStart(2, '0').replace(/0$/, '')}`;
};
const squash = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').replace(/[¥￥]/g, '');
const HOURS = '(?:个)?(?:小时|钟头|H)';
const MONEY = '(\\d{1,9}(?:\\.\\d{1,2})?)元?';
/** 「188/2小时」「799/12H」→ 价与小时；「19/1小时/人」带 perPerson */
function parsePriceHours(text: string): { price: number; hours: number; perPerson: boolean } | null {
  const m = new RegExp(`^${MONEY}/(\\d{1,3})${HOURS}(/人|每人)?$`, 'i').exec(squash(text));
  if (!m) return null;
  const price = parseYuan(m[1]!);
  const hours = Number(m[2]);
  if (price === null || hours < 1) return null;
  return { price, hours, perPerson: !!m[3] };
}
/** 纯金额：「68」「19.9」「59.9元」→ 分 */
function parseMoneyCell(text: string): number | null {
  const m = new RegExp(`^${MONEY}$`).exec(squash(text));
  return m ? parseYuan(m[1]!) : null;
}
/** 「按摩期间免费；按摩结束免费30分钟」→ 免费分钟；不是这种写法 null */
function parseMassageStart(text: string): { freeMinutes: number } | null {
  const t = squash(text);
  if (!/按摩/.test(t) || !/免费/.test(t)) return null;
  const all = [...t.matchAll(/(\d{1,3})分钟/g)];
  const last = all.at(-1);
  return { freeMinutes: last ? Number(last[1]) : DEFAULT_FREE_MINUTES };
}
const isFreeText = (text: string) => /^(?:免费|不收|不收费|0)$/.test(squash(text));

// ───────────────────────────── 读出的结果 ─────────────────────────────

export type RoomPriceTableIssueLevel = 'error' | 'warn';
export interface RoomPriceTableIssue {
  /** 文件行号 */
  row: number;
  level: RoomPriceTableIssueLevel;
  message: string;
}

/** 一间中文写的房（台球01、斯诺克）：建议编号只是建议，调用方确认了才用 */
export interface RoomPriceTableNamedRoom {
  /** 表里写的（中文），留作显示名 */
  name: string;
  /** 建议的编号（TQ01）；认不出为 null（报「请写编号」） */
  suggested: string | null;
}

/** 表里认出的备注（原样留在 remark，另外认出这几样） */
export interface RoomPriceTableRemarkFlags {
  /** 「0点后开始卖过夜」 */
  overnightAfterMidnight: boolean;
  /** 「次日12点退房」 */
  checkoutNoon: boolean;
  /** 「不参与会员价活动」（JG7、JG20） */
  noMemberDiscount: boolean;
}

export interface RoomPriceTableRow {
  /** 文件行号 */
  row: number;
  /** 房间类型（组） */
  group: string;
  /** 房间名称（同组重名已补成「X · 单人」） */
  name: string;
  /** 表里写的名称（没补之前） */
  rawName: string;
  capacity: number | null;
  /** 「房间数量」写的；空着 null */
  declaredCount: number | null;
  /** 字母编号的房（照写的，已展开区间） */
  rooms: string[];
  /** 写成「台球01（TQ01）」的：编号 → 显示名 */
  roomNames: Record<string, string>;
  /** 中文写的房，等确认编号 */
  namedRooms: RoomPriceTableNamedRoom[];
  /** 区间里按「不设尾号 4」没算进来的 */
  skippedRooms: string[];
  /** 房号写的「待补充」：照导，标没填全（填上前前台开不了） */
  incomplete: boolean;
  department: RoomDepartment | null;
  /** 收法认不出为 null（这一行有 error） */
  plan: RoomPricePlanFull | null;
  /** 「怎么收」是写的（true）还是自动认的 */
  modeWritten: boolean;
  remark: string;
  flags: RoomPriceTableRemarkFlags;
  /** 导出带的「SKU 编码」（只读，JG27）：导回时有编码的行按编码对上同一个房型（改名不换码）；空着为 null */
  skuCode: string | null;
}

export interface RoomPriceTableGroup {
  name: string;
  /** 第一行的文件行号 */
  row: number;
  department: RoomDepartment | null;
  rows: RoomPriceTableRow[];
}

export interface RoomPriceTableSkipped {
  row: number;
  group: string;
  name: string;
  reason: string;
}

export interface RoomPriceTableParse {
  /** 表头所在的文件行号（找不到为 0） */
  headerRow: number;
  groups: RoomPriceTableGroup[];
  skipped: RoomPriceTableSkipped[];
  issues: RoomPriceTableIssue[];
  /** 没有 error */
  ok: boolean;
}

/** 预览上的分布：直接认得的、中文房号等确认编号的、房号没填全的、跳过的 */
export function summarizeRoomPriceTable(p: RoomPriceTableParse): { rows: number; direct: number; namedRooms: number; incomplete: number; skipped: number; errors: number; warnings: number } {
  const rows = p.groups.flatMap((g) => g.rows);
  const named = rows.filter((r) => !r.incomplete && r.namedRooms.length > 0);
  const incomplete = rows.filter((r) => r.incomplete);
  return {
    rows: rows.length,
    direct: rows.length - named.length - incomplete.length,
    namedRooms: named.length,
    incomplete: incomplete.length,
    skipped: p.skipped.length,
    errors: p.issues.filter((i) => i.level === 'error').length,
    warnings: p.issues.filter((i) => i.level === 'warn').length,
  };
}

// ───────────────────────────── 中文房号建议编号（JG14） ─────────────────────────────

const CN_NUM: Record<string, number> = { 单: 1, 一: 1, 双: 2, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
/** 中文名字里的人数：「二人电竞房」→ 2、「4人」→ 4 */
function peopleOfName(name: string): number | null {
  const m = /(\d{1,2}|[单一双两二三四五六七八九十])人/.exec(name.normalize('NFKC'));
  if (!m) return null;
  return /\d/.test(m[1]!) ? Number(m[1]) : (CN_NUM[m[1]!] ?? null);
}
/** 中文前缀 → 编号字母（JG14 默认做法；按顺序认，前面的先） */
const CODE_PREFIXES: readonly { word: RegExp; prefix: string; byPeople?: boolean }[] = [
  { word: /斯诺克/, prefix: 'SNK' },
  { word: /台球|桌球/, prefix: 'TQ' },
  { word: /乒乓/, prefix: 'PP' },
  { word: /电竞/, prefix: 'DJ', byPeople: true },
  { word: /拼豆/, prefix: 'PD' },
  { word: /桌游/, prefix: 'ZY' },
  { word: /飞镖/, prefix: 'FB' },
  { word: /麻将/, prefix: 'MJ' },
  { word: /棋牌/, prefix: 'QP' },
  { word: /K歌|KTV|卡拉OK/i, prefix: 'KG' },
];
/** 一个中文房号的编号字母与写在名字末尾的序号；认不出 null */
function codePrefixOf(name: string, capacity: number | null): { prefix: string; seq: number | null } | null {
  const t = name.normalize('NFKC');
  const hit = CODE_PREFIXES.find((p) => p.word.test(t));
  if (!hit) return null;
  let prefix = hit.prefix;
  if (hit.byPeople) {
    const n = peopleOfName(t) ?? capacity;
    if (n) prefix += String(n);
  }
  const tail = /(\d{1,3})$/.exec(t);
  return { prefix, seq: tail ? Number(tail[1]) : null };
}

/** 中文房号的建议编号：TQ01、SNK01、DJ201、PD01；同一字母已有的（表里照写的、别的中文房）往后排 */
export function suggestRoomCode(name: string, capacity: number | null, taken: ReadonlySet<string>): string | null {
  const p = codePrefixOf(name, capacity);
  if (!p) return null;
  const fmt = (n: number) => `${p.prefix}${String(n).padStart(2, '0')}`;
  if (p.seq !== null && p.seq > 0 && !taken.has(fmt(p.seq)) && SPACE_CODE_RE.test(fmt(p.seq))) return fmt(p.seq);
  for (let n = 1; n < 1000; n++) {
    const c = fmt(n);
    if (!SPACE_CODE_RE.test(c)) return null;
    if (!taken.has(c)) return c;
  }
  return null;
}

// ───────────────────────────── 房号格子 ─────────────────────────────

const ROOM_SEP = /[、,，;；\s]+/;
const PENDING_WORDS = /^(?:待补充|待定|待确认|未定|TBD)$/i;
const ASCII_ROOM = /^[A-Za-z0-9—–―‒−\-~～]+$/;

interface RoomCell {
  rooms: string[];
  /** 区间展开来的（尾号 4 只在这里去） */
  fromRange: Set<string>;
  roomNames: Record<string, string>;
  named: string[];
  pending: boolean;
  errors: string[];
}

/** 房号格子：、，, 空格分隔、末尾多余分隔符不管；字母编号照写（能写区间），「台球01（TQ01）」带编号的照用，其余中文等建议 */
function parseRoomCell(text: string): RoomCell {
  const out: RoomCell = { rooms: [], fromRange: new Set(), roomNames: {}, named: [], pending: false, errors: [] };
  const flat = text.normalize('NFKC').replace(/\s*([—–―‒−~～]|至|到)\s*/g, '$1');
  const tokens = flat
    .split(ROOM_SEP)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const tok of tokens) {
    if (PENDING_WORDS.test(tok)) {
      out.pending = true;
      continue;
    }
    const withCode = /^(.+?)\(([A-Za-z][0-9A-Za-z]{1,7})\)$/.exec(tok);
    if (withCode) {
      const code = withCode[2]!.toUpperCase();
      out.rooms.push(code);
      out.roomNames[code] = withCode[1]!.trim();
      continue;
    }
    if (ASCII_ROOM.test(tok) || /\d(?:至|到)/.test(tok)) {
      const ex = expandRoomList(tok);
      if (ex.error) out.errors.push(ex.error);
      else {
        out.rooms.push(...ex.rooms);
        for (const c of ex.fromRange) out.fromRange.add(c);
      }
      continue;
    }
    out.named.push(tok);
  }
  return out;
}

// ───────────────────────────── 读一张表 ─────────────────────────────

const CAPACITY_LABELS = ['', '单人', '双人', '三人', '四人', '五人', '六人', '七人', '八人', '九人', '十人'];
/** 同组重名补的后缀：1 → 单人、2 → 双人、12 → 12人 */
export const capacitySuffix = (n: number | null): string => (n === null ? '' : (CAPACITY_LABELS[n] ?? `${n}人`));
const NAME_JOIN = ' · ';

const REMARK_FLAGS = (remark: string): RoomPriceTableRemarkFlags => {
  const t = squash(remark);
  return {
    overnightAfterMidnight: /0点后.*过夜|零点后.*过夜/.test(t),
    checkoutNoon: /次日12点退房|12点退房|中午12点退房/.test(t),
    noMemberDiscount: /不参与会员|不参加会员|不打会员/.test(t),
  };
};
const isHotelGroup = (group: string, remark: string) => /客房/.test(group) || /退房/.test(remark);
const isDiningGroup = (group: string) => /餐饮/.test(group);

/** 收法三格（起开、之后每小时、过夜 / 封顶）→ 收法；写不对的进 problems */
function parsePlan(
  cells: { start: string; hour: string; cap: string },
  written: RoomPriceMode | null,
  ctx: { group: string; remark: string },
): { plan: RoomPricePlanFull | null; errors: string[]; warns: string[] } {
  const errors: string[] = [];
  const warns: string[] = [];
  const start = cells.start.trim();
  const hour = cells.hour.trim();
  const cap = cells.cap.trim();
  const massage = parseMassageStart(start);
  const ph = parsePriceHours(start);
  const hourPh = hour ? parsePriceHours(hour) : null;
  // 自动认（第 6.1 节）：写了「怎么收」的照写的
  let mode: RoomPriceMode | null = written;
  if (!mode) {
    if (!start) {
      errors.push('起开价没填（写「188/2小时」「按摩期间免费；按摩结束免费30分钟」「19/1小时/人」或「免费」）');
      return { plan: null, errors, warns };
    }
    if (isFreeText(start)) mode = 'free';
    else if (massage) mode = 'massage';
    else if (ph?.perPerson) mode = 'person';
    else if (ph && hourPh) mode = 'package';
    else if (ph && isHotelGroup(ctx.group, ctx.remark)) mode = 'hotel';
    else if (ph) mode = 'hourly';
    else {
      errors.push(`起开价「${start}」认不出（写「188/2小时」「按摩期间免费；按摩结束免费30分钟」「19/1小时/人」或「免费」）`);
      return { plan: null, errors, warns };
    }
  }
  const plan = emptyPlan(mode);
  const label = ROOM_PRICE_MODE_LABELS[mode];
  const needHour = () => {
    if (!hour) errors.push(`${label}要填超时每小时`);
    else {
      const v = parseMoneyCell(hour);
      if (v === null) errors.push(`超时每小时「${hour}」认不出：写金额，如 68、19.9`);
      else plan.hourPrice = v;
    }
  };
  const needStart = (perPerson: boolean) => {
    if (!ph) errors.push(`${label}的起开价「${start}」认不出：写「${perPerson ? '19/1小时/人' : '188/2小时'}」`);
    else if (ph.perPerson !== perPerson) errors.push(perPerson ? `按人按小时的起开价写成「19/1小时/人」` : `起开价「${start}」是每人的价，收法要写「按人按小时」`);
    else {
      plan.startPrice = ph.price;
      plan.startHours = ph.hours;
    }
  };
  const overnightOnly = () => {
    if (!cap) return;
    const v = parseMoneyCell(cap);
    if (v === null) errors.push(`过夜价「${cap}」认不出：写金额，如 399`);
    else plan.overnightPrice = v;
  };
  switch (mode) {
    case 'free':
      if (start && !isFreeText(start)) errors.push(`收法是「不收」，起开价「${start}」要写「免费」或空着`);
      if (hour || cap) warns.push('不收的行超时每小时、过夜 / 封顶不用填，照不收导入');
      break;
    case 'massage':
      if (!massage) errors.push(`按摩后计时的起开价「${start}」要写「按摩期间免费；按摩结束免费30分钟」`);
      plan.freeMinutes = massage?.freeMinutes ?? DEFAULT_FREE_MINUTES;
      needHour();
      overnightOnly();
      break;
    case 'hotel':
      needStart(false);
      needHour();
      overnightOnly();
      if (!cap) errors.push('客房要填过夜价');
      break;
    case 'person':
      needStart(true);
      needHour();
      if (cap) errors.push('按人按小时不设封顶 / 过夜，这一格空着');
      break;
    case 'hourly': {
      needStart(false);
      needHour();
      if (cap) {
        const c = parsePriceHours(cap);
        const v = c ? null : parseMoneyCell(cap);
        if (c && !c.perPerson) {
          plan.capPrice = c.price;
          plan.capHours = c.hours;
        } else if (v !== null) plan.overnightPrice = v;
        else errors.push(`过夜 / 封顶「${cap}」认不出：写「799/12H」（每 12 小时封顶）或金额（过夜价）`);
      }
      break;
    }
    case 'package': {
      const tiers: RoomPriceTier[] = [];
      for (const [what, text] of [
        ['起开价', start],
        ['超时每小时 / 其他时段', hour],
        ['过夜 / 封顶', cap],
      ] as const) {
        if (!text) continue;
        const t = parsePriceHours(text);
        if (!t || t.perPerson) errors.push(`只卖套餐的${what}「${text}」要写成「899/6小时」`);
        else tiers.push({ hours: t.hours, price: t.price });
      }
      if (!tiers.length && !errors.length) errors.push('只卖套餐至少写一档，如「899/6小时」');
      tiers.sort((a, b) => a.hours - b.hours);
      for (let i = 1; i < tiers.length; i++) if (tiers[i]!.hours === tiers[i - 1]!.hours) errors.push(`套餐有两档都是 ${tiers[i]!.hours} 小时`);
      plan.tiers = tiers;
      break;
    }
  }
  // JG24：之后每小时比起开的每小时贵很多（斯诺克「起开 19、之后 59.9」），标黄请店主核对
  if ((mode === 'hourly' || mode === 'person') && plan.startPrice !== null && plan.startHours && plan.hourPrice !== null) {
    if (plan.hourPrice * plan.startHours > plan.startPrice * HOUR_PRICE_WARN_RATIO)
      warns.push(`之后每小时 ${fmtYuan(plan.hourPrice)} 比起开 ${fmtYuan(plan.startPrice)}/${plan.startHours}小时 贵很多，请核对是不是写反了`);
  }
  // 跟存库、试算同一套规矩再核对一遍（过夜价要比每小时贵、封顶要比起开贵……）
  if (!errors.length) {
    const problem = roomPricePlanProblem(plan);
    if (problem) errors.push(problem);
  }
  return { plan: errors.length ? null : plan, errors, warns };
}

/** 认整数人数：「2」「2人」；「待确认」与小数报错 */
function parseCapacity(text: string): number | null | undefined {
  const t = squash(text);
  if (!t) return null;
  const m = /^(\d{1,3})(?:人(?:间|房)?)?$/.exec(t);
  if (!m) return undefined;
  const n = Number(m[1]);
  return n >= 1 && n <= 999 ? n : undefined;
}

/** 在整张表（含标题行）里找表头再读：前 10 行里找 */
export function parseRoomPriceTableGrid(grid: readonly { row: number; cells: readonly string[] }[]): RoomPriceTableParse {
  const at = grid.slice(0, ROOM_PRICE_TABLE_HEADER_SCAN).findIndex((r) => isRoomPriceTableHeader(r.cells));
  if (at < 0) {
    return {
      headerRow: 0,
      groups: [],
      skipped: [],
      issues: [{ row: 1, level: 'error', message: `前 ${ROOM_PRICE_TABLE_HEADER_SCAN} 行里找不到表头（要有「房间类型」「房间名称」「房号」）` }],
      ok: false,
    };
  }
  const head = grid[at]!;
  return parseRoomPriceTable(head.cells, grid.slice(at + 1), head.row);
}

// ───────────────────────────── 在导入框里改格子 ─────────────────────────────

/**
 * 导入框里能改的列（店主 2026-12-18：「上传如果有问题要流程里解决，而不是跳出流程」）：店里这张表的九列一定给；
 * 「板块」「怎么收」文件里有这一列才给。「SKU 编码」只读（JG27），不给改。
 */
export const ROOM_PRICE_TABLE_FIX_BASE: readonly RoomPriceTableColumn[] = ['房间类型', '房间名称', '可入住人数', '房间数量', '起开价', '超时每小时/其他时段', '过夜/封顶', '备注', '房号'];
export const ROOM_PRICE_TABLE_FIXABLE: readonly RoomPriceTableColumn[] = ROOM_PRICE_TABLE_COLUMNS.filter((c) => c !== 'SKU编码');
/** 一格最多几个字（与备注上限同一个量级，防一格塞进整张表） */
export const MAX_ROOM_PRICE_FIX_CELL = 500;
/** 框里改的格子：文件行号 → 列 → 改成的值（空字符串 = 清空这一格） */
export type RoomPriceTableFixes = Record<string, Partial<Record<RoomPriceTableColumn, string>>>;

/**
 * 把框里改的格子套到读出来的表上（文件不动）：文件里没有的列补在表头最后，只有改过的行有值，别的行空着——与没有这一列读法一样。
 * 行号不在表里的（表头以上、表尾以下）返回 badRows，调用方整份拒绝，不悄悄丢掉。
 */
export function applyRoomPriceTableFixes(
  header: readonly string[],
  rows: readonly { row: number; cells: readonly string[] }[],
  fixes: RoomPriceTableFixes,
): { header: string[]; rows: { row: number; cells: string[] }[]; badRows: number[] } {
  const out = { header: [...header], rows: rows.map((r) => ({ row: r.row, cells: [...r.cells] })), badRows: [] as number[] };
  const entries = Object.entries(fixes).filter(([, cols]) => Object.keys(cols).length > 0);
  if (entries.length === 0) return out;
  const colAt = (c: RoomPriceTableColumn) => {
    const i = out.header.map(roomPriceTableHeaderKey).indexOf(c);
    if (i >= 0) return i;
    out.header.push(c);
    return out.header.length - 1;
  };
  const byRow = new Map(out.rows.map((r) => [r.row, r]));
  for (const [rowText, cols] of entries) {
    const r = byRow.get(Number(rowText));
    if (!r) {
      out.badRows.push(Number(rowText));
      continue;
    }
    for (const [c, v] of Object.entries(cols) as [RoomPriceTableColumn, string][]) {
      const i = colAt(c);
      while (r.cells.length <= i) r.cells.push('');
      r.cells[i] = v;
    }
  }
  return out;
}

/** 一行按列读出来（给导入框里改格子用）：表头认不出的列不给 */
export function roomPriceTableRowCells(header: readonly string[], cells: readonly string[]): Partial<Record<RoomPriceTableColumn, string>> {
  const out: Partial<Record<RoomPriceTableColumn, string>> = {};
  header.forEach((h, i) => {
    const c = roomPriceTableHeaderKey(h) as RoomPriceTableColumn;
    if ((ROOM_PRICE_TABLE_FIXABLE as readonly string[]).includes(c) && out[c] === undefined) out[c] = cells[i] ?? '';
  });
  return out;
}

/** 读出的表头 + 每行（合并格只有左上角有值）→ 组、行、问题；只看文件本身 */
export function parseRoomPriceTable(header: readonly string[], rows: readonly { row: number; cells: readonly string[] }[], headerRow = 1): RoomPriceTableParse {
  const norm = header.map(roomPriceTableHeaderKey);
  const col = new Map(ROOM_PRICE_TABLE_COLUMNS.map((c) => [c, norm.indexOf(c)]));
  const missing = ROOM_PRICE_TABLE_REQUIRED.filter((c) => (col.get(c) ?? -1) < 0);
  if (missing.length) {
    return { headerRow, groups: [], skipped: [], issues: [{ row: headerRow, level: 'error', message: `表头缺少「${missing.join('」「')}」列` }], ok: false };
  }
  const cell = (cells: readonly string[], c: RoomPriceTableColumn, keepLines = false) => {
    const i = col.get(c) ?? -1;
    const v = i >= 0 ? (cells[i] ?? '') : '';
    const lines = v
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    return lines.join(keepLines ? '\n' : ' ');
  };
  const issues: RoomPriceTableIssue[] = [];
  const err = (row: number, message: string) => issues.push({ row, level: 'error', message });
  const warn = (row: number, message: string) => issues.push({ row, level: 'warn', message });
  const skipped: RoomPriceTableSkipped[] = [];
  const groups: RoomPriceTableGroup[] = [];
  const body = rows.filter((r) => r.cells.some((c) => c.trim()));
  if (body.length === 0) err(headerRow, '表里只有表头，没有房型');
  if (body.length > MAX_ROOM_PRICE_TABLE_ROWS) err(headerRow, `一份最多 ${MAX_ROOM_PRICE_TABLE_ROWS} 行，请分开导入`);

  // 第一遍：一行一行读；中文房号的建议编号等全部字母编号收齐以后再给
  let group = '';
  const pendingNamed: { row: RoomPriceTableRow; names: string[] }[] = [];
  for (const r of body) {
    const g = cell(r.cells, '房间类型');
    if (g) group = g;
    const rawName = cell(r.cells, '房间名称');
    if (!group) {
      err(r.row, '房间类型没填（第一行要写，合并格往下的可以空着）');
      continue;
    }
    if (isDiningGroup(group)) {
      skipped.push({ row: r.row, group, name: rawName, reason: '餐饮包房这次不导，在「餐饮」里配（FJ29）' });
      continue;
    }
    const problems: string[] = [];
    const warns: string[] = [];
    if (!rawName) problems.push('房间名称没填');
    else if ([...rawName].length > MAX_ROOM_PRICE_TABLE_NAME) problems.push(`房间名称「${rawName}」超过 ${MAX_ROOM_PRICE_TABLE_NAME} 个字`);
    const capText = cell(r.cells, '可入住人数');
    const capacity = parseCapacity(capText);
    if (capacity === undefined) problems.push(`可入住人数「${capText}」要写整数，如 2`);
    const countText = cell(r.cells, '房间数量');
    let declaredCount: number | null = null;
    if (countText) {
      const m = /^(\d{1,4})(?:间|个|张|台)?$/.exec(squash(countText));
      if (m) declaredCount = Number(m[1]);
      else warns.push(`房间数量「${countText}」不是数字，只按房号数`);
    }
    const remark = cell(r.cells, '备注', true);
    if ([...remark].length > MAX_ROOM_PRICE_TABLE_REMARK) problems.push(`备注超过 ${MAX_ROOM_PRICE_TABLE_REMARK} 个字`);
    const deptText = cell(r.cells, '板块');
    const department = parseDepartment(deptText);
    if (department === undefined) problems.push(`板块「${deptText}」看不懂：写康美养生或休闲娱乐，空着不改`);
    const modeText = cell(r.cells, '怎么收');
    const written = parseRoomPriceMode(modeText);
    if (written === undefined) problems.push(`怎么收「${modeText}」看不懂：写${ROOM_PRICE_MODES.map((m) => ROOM_PRICE_MODE_LABELS[m]).join('、')}之一，空着自动认`);
    const priced = parsePlan({ start: cell(r.cells, '起开价'), hour: cell(r.cells, '超时每小时/其他时段'), cap: cell(r.cells, '过夜/封顶') }, written ?? null, { group, remark });
    problems.push(...priced.errors);
    warns.push(...priced.warns);
    // 房号
    const roomText = cell(r.cells, '房号');
    const rc = parseRoomCell(roomText);
    problems.push(...rc.errors);
    let rooms = rc.rooms;
    let skippedRooms: string[] = [];
    const counted = () => rooms.length + rc.named.length;
    if (!roomText) problems.push('房号没填（还没定的写「待补充」）');
    if (declaredCount !== null && !rc.pending && counted() !== declaredCount) {
      // SL3：不设尾号 4（F301—F307 写 6 间 = 没有 F304）：去掉区间里尾号 4 的正好对上就按这样算
      const skip = rooms.filter((c) => rc.fromRange.has(c) && c.endsWith('4'));
      if (skip.length && counted() - skip.length === declaredCount) {
        rooms = rooms.filter((c) => !skip.includes(c));
        skippedRooms = skip;
        warns.push(`区间里的 ${skip.join('、')} 按不设尾号 4 没算`);
      } else warns.push(`房间数量写 ${declaredCount} 间，房号数出 ${counted()} 间`);
    }
    if (rc.pending) {
      warns.push(`房号「${roomText}」没填全：照导，填上前前台开不了`);
      if (rooms.length || rc.named.length) problems.push('房号写了「待补充」又写了房号，二选一');
    }
    const skuText = cell(r.cells, 'SKU编码').normalize('NFKC').replace(/\s+/g, '').toUpperCase();
    if (skuText && !SKU_CODE_RE.test(skuText)) problems.push(`SKU 编码「${skuText}」写法不对：导出带的编码别改，新加的行空着`);
    for (const p of problems) err(r.row, p);
    for (const w of warns) warn(r.row, w);
    const row: RoomPriceTableRow = {
      row: r.row,
      group,
      name: rawName,
      rawName,
      capacity: capacity ?? null,
      declaredCount,
      rooms,
      roomNames: rc.roomNames,
      namedRooms: [],
      skippedRooms,
      incomplete: rc.pending,
      department: department ?? null,
      plan: priced.plan,
      modeWritten: !!written,
      remark,
      flags: REMARK_FLAGS(remark),
      skuCode: skuText && SKU_CODE_RE.test(skuText) ? skuText : null,
    };
    let g0 = groups.at(-1);
    if (!g0 || g0.name !== group) {
      if (groups.some((x) => x.name === group)) err(r.row, `房间类型「${group}」前面已经有一组，同一类型请写在一起`);
      g0 = { name: group, row: r.row, department: null, rows: [] };
      groups.push(g0);
    }
    g0.rows.push(row);
    if (rc.named.length) pendingNamed.push({ row, names: rc.named });
  }

  // 同组：重名按人数补；板块要一样
  for (const g of groups) {
    const byName = new Map<string, RoomPriceTableRow[]>();
    for (const r of g.rows) if (r.rawName) byName.set(r.rawName, [...(byName.get(r.rawName) ?? []), r]);
    for (const [name, same] of byName) {
      if (same.length < 2) continue;
      const caps = same.map((r) => r.capacity);
      if (caps.some((c) => c === null) || new Set(caps).size !== caps.length) continue;
      for (const r of same) r.name = `${name}${NAME_JOIN}${capacitySuffix(r.capacity)}`;
    }
    const seen = new Map<string, number>();
    for (const r of g.rows) {
      if (!r.name) continue;
      const first = seen.get(r.name);
      if (first === undefined) seen.set(r.name, r.row);
      else err(r.row, `「${g.name}」里房间名称「${r.name}」与第 ${first} 行重复（同名的要人数不一样，才能自动补成「${r.rawName}${NAME_JOIN}单人」这样）`);
    }
    const depts = [...new Set(g.rows.map((r) => r.department).filter((d): d is RoomDepartment => d !== null))];
    g.department = depts[0] ?? null;
    if (depts.length > 1) err(g.row, `「${g.name}」这一组板块写了两种（${depts.map((d) => DEPARTMENT_NAMES[d]).join('、')}），一组只能一种`);
  }

  // 房号跨行重复（字母编号）
  const roomAt = new Map<string, RoomPriceTableRow>();
  for (const r of groups.flatMap((g) => g.rows)) {
    const inRow = new Set<string>();
    for (const code of r.rooms) {
      if (inRow.has(code)) {
        err(r.row, `房号 ${code} 在这一行写了两次`);
        continue;
      }
      inRow.add(code);
      const other = roomAt.get(code);
      if (other) err(r.row, `房号 ${code} 与第 ${other.row} 行（${other.group} / ${other.name}）重复`);
      else roomAt.set(code, r);
    }
  }
  // 中文房号：建议编号（避开表里照写的与已建议的）；同一个中文名写了两次也算重复
  const taken = new Set(roomAt.keys());
  const namedAt = new Map<string, RoomPriceTableRow>();
  for (const { row, names } of pendingNamed) {
    for (const name of names) {
      const other = namedAt.get(name);
      if (other) {
        err(row.row, other === row ? `房号「${name}」在这一行写了两次` : `房号「${name}」与第 ${other.row} 行（${other.group} / ${other.name}）重复`);
        continue;
      }
      namedAt.set(name, row);
      const suggested = suggestRoomCode(name, row.capacity, taken);
      if (suggested) taken.add(suggested);
      else err(row.row, `房号「${name}」请写编号（字母开头，如 TQ01），中文可以写成「${name}（编号）」留作显示名`);
      row.namedRooms.push({ name, suggested });
    }
  }
  issues.sort((a, b) => a.row - b.row);
  return { headerRow, groups, skipped, issues, ok: !issues.some((i) => i.level === 'error') };
}

/** 中文房号全部照建议：中文名 → 建议编号（给页面「全部照建议」与用例用；建不出的不在里面） */
export function suggestedRoomCodes(p: RoomPriceTableParse): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of p.groups.flatMap((g) => g.rows)) for (const n of r.namedRooms) if (n.suggested) out[n.name] = n.suggested;
  return out;
}

// ───────────────────────────── 收法 ↔ 三格 ─────────────────────────────

/** 收法写回店里那三格（起开价、超时每小时 / 其他时段、过夜 / 封顶）；再读回来是同一个收法 */
export function planCells(plan: RoomPricePlanFull): { start: string; hour: string; cap: string } {
  const ph = (price: number | null, hours: number | null, suffix = '') => (price === null || hours === null ? '' : `${fmtYuan(price)}/${hours}小时${suffix}`);
  const money = (v: number | null) => (v === null ? '' : fmtYuan(v));
  switch (plan.mode) {
    case 'free':
      return { start: '免费', hour: '', cap: '' };
    case 'massage':
      return { start: `按摩期间免费；按摩结束免费${plan.freeMinutes ?? DEFAULT_FREE_MINUTES}分钟`, hour: money(plan.hourPrice), cap: money(plan.overnightPrice) };
    case 'hotel':
      return { start: ph(plan.startPrice, plan.startHours), hour: money(plan.hourPrice), cap: money(plan.overnightPrice) };
    case 'person':
      return { start: ph(plan.startPrice, plan.startHours, '/人'), hour: money(plan.hourPrice), cap: '' };
    case 'hourly':
      return {
        start: ph(plan.startPrice, plan.startHours),
        hour: money(plan.hourPrice),
        cap: plan.capPrice !== null && plan.capHours !== null ? `${fmtYuan(plan.capPrice)}/${plan.capHours}H` : money(plan.overnightPrice),
      };
    case 'package': {
      const [a, b, c] = [...plan.tiers].sort((x, y) => x.hours - y.hours);
      const t = (x: RoomPriceTier | undefined) => (x ? ph(x.price, x.hours) : '');
      return { start: t(a), hour: t(b), cap: t(c) };
    }
  }
}

// ───────────────────────────── 系统现有配置快照、导出 ─────────────────────────────

/** 系统里一间房（5d 从库里读出来给） */
export interface RoomPriceTableSnapshotRoom {
  code: string;
  /** 显示名（中文房号导入的：台球01）；没有为空 */
  displayName?: string;
}
export interface RoomPriceTableSnapshotRow {
  name: string;
  capacity: number | null;
  rooms: RoomPriceTableSnapshotRoom[];
  plan: RoomPricePlanFull;
  remark: string;
  /** 这个房型在商品库的编码（JG27）；还没有为空 */
  skuCode?: string | null;
}
export interface RoomPriceTableSnapshotGroup {
  name: string;
  department: RoomDepartment | null;
  rows: RoomPriceTableSnapshotRow[];
}
/** 系统现有配置快照：组、行、房号、收法，加上在用的房号（有人在用的不能停、不能换行） */
export interface RoomPriceTableSnapshot {
  groups: RoomPriceTableSnapshotGroup[];
  /** 在用的房号（开着的房、未结的单、排着的钟） */
  inUse: readonly string[];
}

/** 一行房号写回格子：字母编号压成区间；有显示名的写「台球01（TQ01）」；没有房的写「待补充」 */
export function roomCellOf(rooms: readonly RoomPriceTableSnapshotRoom[]): string {
  if (!rooms.length) return '待补充';
  const plain = rooms.filter((r) => !r.displayName).map((r) => r.code);
  const named = rooms.filter((r) => r.displayName).map((r) => `${r.displayName}（${r.code}）`);
  return [compressRooms(plain), ...named].filter(Boolean).join('、');
}

/** 导出：标题、表头（多「板块」「怎么收」两列）、一行一个房型；房间类型只写在组的第一行（导成 Excel 时按 groupSpans 纵向合并） */
export function exportRoomPriceTable(s: Pick<RoomPriceTableSnapshot, 'groups'>): {
  title: string;
  header: string[];
  rows: string[][];
  /** 每组在 rows 里的起止下标（含），给 Excel 合并「房间类型」用 */
  groupSpans: { from: number; to: number }[];
} {
  const rows: string[][] = [];
  const groupSpans: { from: number; to: number }[] = [];
  for (const g of s.groups) {
    const from = rows.length;
    g.rows.forEach((r, i) => {
      const cells = planCells(r.plan);
      const byCol: Record<RoomPriceTableColumn, string> = {
        房间类型: i === 0 ? g.name : '',
        房间名称: r.name,
        可入住人数: r.capacity === null ? '' : String(r.capacity),
        房间数量: String(r.rooms.length),
        起开价: cells.start,
        '超时每小时/其他时段': cells.hour,
        '过夜/封顶': cells.cap,
        备注: r.remark,
        房号: roomCellOf(r.rooms),
        板块: g.department ? DEPARTMENT_NAMES[g.department] : '',
        怎么收: ROOM_PRICE_MODE_LABELS[r.plan.mode],
        SKU编码: r.skuCode ?? '',
      };
      rows.push(ROOM_PRICE_TABLE_COLUMNS.map((c) => byCol[c]));
    });
    if (rows.length > from) groupSpans.push({ from, to: rows.length - 1 });
  }
  return { title: ROOM_PRICE_TABLE_TITLE, header: [...ROOM_PRICE_TABLE_COLUMNS], rows, groupSpans };
}

// ───────────────────────────── 以表为准的差异（第 6.2 节） ─────────────────────────────

/** 差异里比的格子（与店里的列同名） */
export type RoomPriceTableField = '房间名称' | '房间类型' | '可入住人数' | '怎么收' | '起开价' | '超时每小时/其他时段' | '过夜/封顶' | '备注' | '板块';
export interface RoomPriceTableCellChange {
  group: string;
  name: string;
  /** 文件行号（板块变了的是组的第一行） */
  row: number;
  field: RoomPriceTableField;
  before: string;
  after: string;
}
export interface RoomPriceTableRoomRef {
  code: string;
  group: string;
  name: string;
  displayName?: string;
}
export interface RoomPriceTableBlocked {
  code: string;
  /** 文件行号（停用的房在表里没有，为 0） */
  row: number;
  reason: string;
}
export interface RoomPriceTableDiff {
  newGroups: string[];
  newRows: { group: string; name: string; row: number }[];
  changedCells: RoomPriceTableCellChange[];
  newRooms: RoomPriceTableRoomRef[];
  /** 从别的行移过来的：from 是原来的行 */
  movedRooms: (RoomPriceTableRoomRef & { from: { group: string; name: string } })[];
  /** 显示名变了的 */
  renamedRooms: { code: string; before: string; after: string }[];
  disabledRooms: RoomPriceTableRoomRef[];
  disabledRows: { group: string; name: string }[];
  disabledGroups: string[];
  /** 要先处理的（有人在用的要停用或换行、中文房号没定编号、编号与别的房撞了）：有一条整份不写 */
  blocked: RoomPriceTableBlocked[];
  /** 解析没有 error 且没有 blocked */
  ok: boolean;
}

/**
 * 以表为准：表里有、系统没有的新建；都有的照表改；系统有、表里没有的停用（迁移 987 的停用 + 删除标记）。
 * codes：中文房号确认用的编号（中文名 → 编号，调用方确认才给；可用 suggestedRoomCodes 全部照建议）；没给编号的中文房拦下。
 */
export function diffRoomPriceTable(snapshot: RoomPriceTableSnapshot, parsed: RoomPriceTableParse, codes: Readonly<Record<string, string>> = {}): RoomPriceTableDiff {
  const out: RoomPriceTableDiff = {
    newGroups: [],
    newRows: [],
    changedCells: [],
    newRooms: [],
    movedRooms: [],
    renamedRooms: [],
    disabledRooms: [],
    disabledRows: [],
    disabledGroups: [],
    blocked: [],
    ok: false,
  };
  const inUse = new Set(snapshot.inUse);
  const key = (g: string, n: string) => `${g}\u0000${n}`;
  const oldRooms = new Map<string, { group: string; name: string; displayName?: string }>();
  const oldRows = new Map<string, RoomPriceTableSnapshotRow & { group: string }>();
  const oldBySku = new Map<string, RoomPriceTableSnapshotRow & { group: string }>();
  const oldGroups = new Map(snapshot.groups.map((g) => [g.name, g]));
  for (const g of snapshot.groups)
    for (const r of g.rows) {
      oldRows.set(key(g.name, r.name), { ...r, group: g.name });
      if (r.skuCode) oldBySku.set(r.skuCode, { ...r, group: g.name });
      for (const room of r.rooms) oldRooms.set(room.code, { group: g.name, name: r.name, displayName: room.displayName });
    }
  // 表里每一行对上系统里哪一行（JG27）：有 SKU 编码的按编码对（在 Excel 里改名、换组不换码），没有的按「房间类型 + 名称」对
  const matched = new Map<RoomPriceTableRow, RoomPriceTableSnapshotRow & { group: string }>();
  const usedOld = new Set<string>();
  for (const g of parsed.groups)
    for (const r of g.rows) {
      if (r.skuCode) {
        const old = oldBySku.get(r.skuCode);
        if (!old) out.blocked.push({ code: r.skuCode, row: r.row, reason: `SKU 编码 ${r.skuCode} 对不上系统里的房型：导出带的编码别改，新加的行空着` });
        else if (usedOld.has(key(old.group, old.name))) out.blocked.push({ code: r.skuCode, row: r.row, reason: `SKU 编码 ${r.skuCode} 在表里用了两次` });
        else {
          matched.set(r, old);
          usedOld.add(key(old.group, old.name));
        }
      }
    }
  for (const g of parsed.groups)
    for (const r of g.rows) {
      if (r.skuCode || matched.has(r)) continue;
      const old = oldRows.get(key(g.name, r.name));
      if (old && !usedOld.has(key(old.group, old.name))) {
        matched.set(r, old);
        usedOld.add(key(old.group, old.name));
      }
    }
  /** 表里这一行在系统里原来叫什么（对上了的）；新行就是它自己 */
  const identity = new Map<string, string>();
  for (const g of parsed.groups) for (const r of g.rows) identity.set(key(g.name, r.name), matched.has(r) ? key(matched.get(r)!.group, matched.get(r)!.name) : key(g.name, r.name));

  // 表里每一间房（中文房号换成确认的编号）
  const tableRooms = new Map<string, RoomPriceTableRoomRef & { row: number }>();
  for (const g of parsed.groups)
    for (const r of g.rows) {
      const add = (code: string, displayName?: string) => {
        if (tableRooms.has(code)) {
          out.blocked.push({ code, row: r.row, reason: `编号 ${code} 在表里用了两次` });
          return;
        }
        tableRooms.set(code, { code, group: g.name, name: r.name, displayName, row: r.row });
      };
      for (const code of r.rooms) add(code, r.roomNames[code]);
      for (const n of r.namedRooms) {
        const code = codes[n.name]?.normalize('NFKC').trim().toUpperCase();
        if (!code) out.blocked.push({ code: n.name, row: r.row, reason: `房号「${n.name}」还没确认编号` });
        else if (!SPACE_CODE_RE.test(code)) out.blocked.push({ code: n.name, row: r.row, reason: `「${n.name}」的编号「${code}」写法不对（字母开头，2–8 位）` });
        else add(code, n.name);
      }
    }

  // 组、行、格子
  for (const g of parsed.groups) {
    const og = oldGroups.get(g.name);
    if (!og) out.newGroups.push(g.name);
    else if (g.department !== null && g.department !== og.department)
      out.changedCells.push({
        group: g.name,
        name: '',
        row: g.row,
        field: '板块',
        before: og.department ? DEPARTMENT_NAMES[og.department] : '',
        after: DEPARTMENT_NAMES[g.department],
      });
    for (const r of g.rows) {
      const old = matched.get(r);
      if (!old) {
        out.newRows.push({ group: g.name, name: r.name, row: r.row });
        continue;
      }
      if (!r.plan) continue;
      const a = planCells(old.plan);
      const b = planCells(r.plan);
      const pairs: [RoomPriceTableField, string, string][] = [
        ['房间名称', old.name, r.name],
        ['房间类型', old.group, g.name],
        ['可入住人数', old.capacity === null ? '' : String(old.capacity), r.capacity === null ? '' : String(r.capacity)],
        ['怎么收', ROOM_PRICE_MODE_LABELS[old.plan.mode], ROOM_PRICE_MODE_LABELS[r.plan.mode]],
        ['起开价', a.start, b.start],
        ['超时每小时/其他时段', a.hour, b.hour],
        ['过夜/封顶', a.cap, b.cap],
        ['备注', old.remark, r.remark],
      ];
      for (const [field, before, after] of pairs) if (before !== after) out.changedCells.push({ group: g.name, name: r.name, row: r.row, field, before, after });
    }
  }

  // 房：新建、换行、改显示名
  for (const t of tableRooms.values()) {
    const old = oldRooms.get(t.code);
    const ref: RoomPriceTableRoomRef = { code: t.code, group: t.group, name: t.name, ...(t.displayName ? { displayName: t.displayName } : {}) };
    if (!old) {
      out.newRooms.push(ref);
      continue;
    }
    if (key(old.group, old.name) !== identity.get(key(t.group, t.name))) {
      out.movedRooms.push({ ...ref, from: { group: old.group, name: old.name } });
      if (inUse.has(t.code)) out.blocked.push({ code: t.code, row: t.row, reason: `${t.code} 有人在用，不能从「${old.group} / ${old.name}」换到「${t.group} / ${t.name}」` });
    }
    if (t.displayName !== undefined && (old.displayName ?? '') !== t.displayName) out.renamedRooms.push({ code: t.code, before: old.displayName ?? '', after: t.displayName });
  }
  // 停用：系统有、表里没有
  for (const [code, old] of oldRooms) {
    if (tableRooms.has(code)) continue;
    out.disabledRooms.push({ code, group: old.group, name: old.name, ...(old.displayName ? { displayName: old.displayName } : {}) });
    if (inUse.has(code)) out.blocked.push({ code, row: 0, reason: `${code}（${old.group} / ${old.name}）有人在用，不能停用` });
  }
  for (const g of snapshot.groups) {
    if (!parsed.groups.some((x) => x.name === g.name)) out.disabledGroups.push(g.name);
    for (const r of g.rows) if (!usedOld.has(key(g.name, r.name))) out.disabledRows.push({ group: g.name, name: r.name });
  }
  out.ok = parsed.ok && out.blocked.length === 0;
  return out;
}

/** 解析结果 + 确认的编号 → 快照的样子（导入以后系统里应该是这样；用例里拿来比「导出再导回」） */
export function snapshotOfTable(parsed: RoomPriceTableParse, codes: Readonly<Record<string, string>> = {}): RoomPriceTableSnapshot['groups'] {
  return parsed.groups.map((g) => ({
    name: g.name,
    department: g.department,
    rows: g.rows
      .filter((r): r is RoomPriceTableRow & { plan: RoomPricePlanFull } => r.plan !== null)
      .map((r) => ({
        name: r.name,
        capacity: r.capacity,
        remark: r.remark,
        plan: r.plan,
        rooms: [
          ...r.rooms.map((code) => (r.roomNames[code] ? { code, displayName: r.roomNames[code] } : { code })),
          ...r.namedRooms.flatMap((n) => {
            const code = codes[n.name];
            return code ? [{ code: code.toUpperCase(), displayName: n.name }] : [];
          }),
        ],
      })),
  }));
}
