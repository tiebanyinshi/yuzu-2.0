// 《台位与价格》（店主 2026-12-15 FJ25、2026-12-16 FJ49，docs/ROOM_BILLING_1215.md 第 10 节 2g）：一种台位在一个消费分区一行，
// 列是台位类型、消费分区、台位号、收费方式、收费标准、收费项目、开台费。导出再导回不丢、不改。
//   · 台位类型：台位的业态（台球、PS5……，最多 8 个字）；还不是台位的导入时设成台位（要「系统设置」权限）；
//   · 消费分区：楼层（「三楼」）或「楼层与区域」里在用的区域；台位号：区间与单号混写（PS01—PS05、PS08）；
//   · 收费保留台位原来的算法（FJ49）：按时长「39/2H，加钟/19.9」（起步价含 2 小时，之后每 60 分钟加 19.9；加钟每 30 分钟写「加钟/10/30分钟」）、
//     按小时「20/1H/1H起开，每30分钟」（每小时 20，起步 1 小时，按 30 分钟一段收；不设起步写「0分钟起开」）、不收；收费方式、收费标准都空着的这种台位的收费不动；
//     台位套餐（第 3 批 3d-4，FJ55）：按时长、按小时后面接「；满额转3H/99、5H/149」（按时长算的钱够了套餐价就按套餐收），
//     或收费方式写「只卖套餐」、收费标准「3H/99、6H/169」（按盖得住的最便宜一档收）；
//   · 收费项目：记到哪个收银项目（定营业额的部门；价格以收费标准为准）；开台费：开台时收的那个收银项目（按它的价收一次），写「不收」去掉；
//     两列空着不改。一种台位分在几个区的写几行，收费写在其中一行（其余空着，或写得一模一样）。
// 只看文件本身（页面与服务端共用）；与系统里已有的比对、写入在服务端（table-price-sheet.ts，建台位在 space-device-import.ts）。

import { parseYuan } from './money';
import { compressRooms, expandRoomList, importHeadKey } from './room-types';
import { feePackagesProblem, type FeePackage } from './room-fees';
import { MAX_USAGE_MIN_MINUTES, USAGE_STEP_OPTIONS } from './usages';

export const TABLE_PRICE_COLUMNS = ['台位类型', '消费分区', '台位号', '收费方式', '收费标准', '收费项目', '开台费'] as const;
export type TablePriceColumn = (typeof TABLE_PRICE_COLUMNS)[number];
/** 表头一定要有的三列（认表按「台位类型」「台位号」） */
export const TABLE_PRICE_REQUIRED: readonly TablePriceColumn[] = ['台位类型', '消费分区', '台位号'];
export const TABLE_PRICE_FILE = '台位与价格.xlsx';
export const TABLE_PRICE_SHEET = '台位与价格';
export const TABLE_PRICE_WIDTHS = [12, 14, 36, 10, 30, 16, 16];
/** 台位类型（业态）最多几个字（与休闲娱乐一键建一样） */
export const MAX_TABLE_TYPE = 8;
/** 价格最多多少（分；与后台开单即占用的计费一样） */
const MAX_PRICE = 10_000_000;
/** 一份最多几台 */
export const MAX_TABLE_IMPORT = 1000;

/** 表头的其他写法（NFKC、去掉空格与星号以后比） */
const ALIASES: Record<string, TablePriceColumn> = {
  台位种类: '台位类型',
  娱乐类型: '台位类型',
  台号: '台位号',
  台位编号: '台位号',
  分区: '消费分区',
  区域: '消费分区',
  收费方法: '收费方式',
  计费方式: '收费方式',
  价格: '收费标准',
  房费项目: '收费项目',
  收银项目: '收费项目',
  开台费项目: '开台费',
};
export const tablePriceHeaderKey = (h: string): string => ALIASES[importHeadKey(h)] ?? importHeadKey(h);

/** 是《台位与价格》：有「台位类型」「台位号」 */
export function isTablePriceHeader(header: readonly string[]): boolean {
  const h = new Set(header.map(tablePriceHeaderKey));
  return h.has('台位类型') && h.has('台位号');
}

// ───────────────────────── 收费 ─────────────────────────

export const TABLE_FEE_MODES = ['block', 'hourly', 'package', 'none'] as const;
export type TableFeeMode = (typeof TABLE_FEE_MODES)[number];
export const TABLE_FEE_MODE_LABELS: Record<TableFeeMode, string> = { block: '按时长', hourly: '按小时', package: '只卖套餐', none: '不收' };
const MODE_WORDS: Record<string, TableFeeMode> = {
  按时长: 'block',
  起步加钟: 'block',
  '起步+加钟': 'block',
  基础价加钟: 'block',
  '基础价+加钟': 'block',
  按小时: 'hourly',
  每小时: 'hourly',
  计时: 'hourly',
  只卖套餐: 'package',
  套餐: 'package',
  不收: 'none',
  不收费: 'none',
  免费: 'none',
};

/** 台位的收费（FJ49，与开单即占用的计费一一对应）：按时长 = 起步价含 minMinutes、之后每 stepMinutes 加 extraPrice；按小时 = 每小时 price，起步 minMinutes，按 stepMinutes 一段收 */
export type TableFee =
  | { mode: 'block'; price: number; minMinutes: number; stepMinutes: number; extraPrice: number; packages?: FeePackage[] }
  | { mode: 'hourly'; price: number; minMinutes: number; stepMinutes: number; packages?: FeePackage[] }
  /** 只卖套餐（3d-4） */
  | { mode: 'package'; packages: FeePackage[] };

/** 元的写法：整元不带小数，19.90 写 19.9（整数分拆成元、分再拼，不经过小数） */
export function yuanText(cents: number): string {
  const yuan = Math.floor(cents / 100);
  const fen = cents % 100;
  return fen === 0 ? String(yuan) : `${yuan}.${String(fen).padStart(2, '0').replace(/0$/, '')}`;
}
/** 时长的写法：整小时写 2H，别的写 90分钟 */
export const minutesText = (m: number): string => (m % 60 === 0 ? `${m / 60}H` : `${m}分钟`);

/** 收费标准（导出用；再导入认回同样的计费） */
export function tableFeeText(fee: TableFee): string {
  if (fee.mode === 'package') return packagesText(fee.packages);
  const auto = fee.packages?.length ? `；满额转${packagesText(fee.packages)}` : '';
  if (fee.mode === 'block') return `${yuanText(fee.price)}/${minutesText(fee.minMinutes)}，加钟/${yuanText(fee.extraPrice)}${fee.stepMinutes === 60 ? '' : `/${fee.stepMinutes}分钟`}${auto}`;
  return `${yuanText(fee.price)}/1H/${fee.minMinutes > 0 ? minutesText(fee.minMinutes) : '0分钟'}起开，每${fee.stepMinutes}分钟${auto}`;
}

/** 几档套餐的写法：「3H/99、5H/149」 */
const packagesText = (list: readonly FeePackage[]) => list.map((p) => `${p.hours}H/${yuanText(p.price)}`).join('、');

const PRICE = String.raw`(\d+(?:\.\d+)?)元?`;
const DUR = String.raw`(\d+(?:\.\d+)?)(H|小时|MIN|分钟|分)`;
const PACKAGE_RE = new RegExp(String.raw`^(\d+)(?:H|小时)[/:]?${PRICE}$`);
/** 「满额转」前后分开（NFKC 以后全角分号是半角的） */
const AUTO_RE = /[,;、]?满额(?:自动)?转(?:套餐)?[:/]?/;
const BLOCK_RE = new RegExp(String.raw`^${PRICE}/${DUR}(?:起开)?[,;、]?加钟[/:]?${PRICE}(?:/(?:每)?${DUR})?$`);
const HOURLY_RE = new RegExp(String.raw`^${PRICE}/(?:1)?(?:H|小时)(?:/${DUR}起开?)?(?:[,;、]?(?:每|按)${DUR}(?:一段|计|一计)?)?$`);

function minutesOf(n: string, unit: string): number | null {
  const v = Number(n) * (unit === 'H' || unit === '小时' ? 60 : 1);
  return Number.isInteger(v) ? v : null;
}

/** 「3H/99、5H/149」→ 几档套餐（同房型收费的规矩：整小时、从少到多、越长越贵） */
function parsePackages(text: string, errors: string[]): FeePackage[] {
  const list: FeePackage[] = [];
  for (const part of text.split(/[、,;]/).filter(Boolean)) {
    const m = PACKAGE_RE.exec(part);
    const price = m ? parseYuan(m[2]!) : null;
    if (!m || price === null) {
      errors.push(`套餐「${part}」看不懂：写「3H/99」（几小时/多少钱），几档用顿号隔开`);
      continue;
    }
    list.push({ hours: Number(m[1]), price });
  }
  if (!errors.length) {
    const problem = list.length ? feePackagesProblem(list) : '至少写一档套餐，如「3H/99」';
    if (problem) errors.push(problem);
  }
  return list;
}

/** 收费方式、收费标准两列 → 计费；两列都空 undefined（不动），不收 null */
export function parseTableFee(modeText: string, standardText: string): { fee: TableFee | null | undefined; errors: string[] } {
  const modeRaw = modeText.normalize('NFKC').replace(/\s+/g, '');
  const whole = standardText.normalize('NFKC').replace(/\s+/g, '').toUpperCase().replace(/／/g, '/');
  // 按时长、按小时后面接的「满额转」几档（3d-4）
  const autoAt = AUTO_RE.exec(whole);
  const std = autoAt ? whole.slice(0, autoAt.index) : whole;
  const autoText = autoAt ? whole.slice(autoAt.index + autoAt[0].length) : null;
  if (!modeRaw && !std) return { fee: undefined, errors: [] };
  if (!modeRaw) return { fee: undefined, errors: ['写了收费标准，要先写收费方式（按时长、按小时、不收）'] };
  const mode = MODE_WORDS[modeRaw];
  if (!mode) return { fee: undefined, errors: [`收费方式「${modeText.trim()}」看不懂，写按时长、按小时或不收`] };
  if (mode === 'none') return whole ? { fee: undefined, errors: ['不收的收费标准空着'] } : { fee: null, errors: [] };
  if (mode === 'package') {
    if (autoAt) return { fee: undefined, errors: ['只卖套餐不用写「满额转」：收费标准写几档，如「3H/99、6H/169」'] };
    if (!whole) return { fee: undefined, errors: ['只卖套餐要写收费标准，如「3H/99、6H/169」'] };
    const errors: string[] = [];
    const packages = parsePackages(whole, errors);
    return errors.length ? { fee: undefined, errors } : { fee: { mode, packages }, errors: [] };
  }
  if (!std) return { fee: undefined, errors: [mode === 'block' ? '按时长要写收费标准，如「39/2H，加钟/19.9」' : '按小时要写收费标准，如「20/1H/1H起开，每30分钟」'] };
  const errors: string[] = [];
  const price = (t: string): number | null => {
    const c = parseYuan(t);
    if (c === null) errors.push(`价钱「${t}」写不对（最多 2 位小数）`);
    else if (c > MAX_PRICE) errors.push(`价钱「${t}」太大`);
    return c;
  };
  const steps = USAGE_STEP_OPTIONS as readonly number[];
  const packages = autoText === null ? [] : parsePackages(autoText, errors);
  const auto = packages.length ? { packages } : {};
  if (mode === 'block') {
    const m = BLOCK_RE.exec(std);
    if (!m) return { fee: undefined, errors: [`收费标准「${standardText.trim()}」看不懂：按时长写「39/2H，加钟/19.9」，加钟每 30 分钟写「39/2H，加钟/10/30分钟」`] };
    const base = price(m[1]!);
    const min = minutesOf(m[2]!, m[3]!);
    const extra = price(m[4]!);
    const step = m[5] ? minutesOf(m[5], m[6]!) : 60;
    if (min === null || min < 1 || min > MAX_USAGE_MIN_MINUTES) errors.push(`起步价含的时长要在 1 分钟到 ${MAX_USAGE_MIN_MINUTES / 60} 小时之间`);
    if (step === null || !steps.includes(step)) errors.push(`加钟每段只能是 ${USAGE_STEP_OPTIONS.join('、')} 分钟`);
    if (extra !== null && extra < 1) errors.push('加钟价要大于 0');
    if (errors.length) return { fee: undefined, errors };
    return { fee: { mode, price: base!, minMinutes: min!, stepMinutes: step!, extraPrice: extra!, ...auto }, errors: [] };
  }
  const m = HOURLY_RE.exec(std);
  if (!m) return { fee: undefined, errors: [`收费标准「${standardText.trim()}」看不懂：按小时写「20/1H/1H起开，每30分钟」（起开、每几分钟可以不写，默认起步 1 小时、每 30 分钟一段）`] };
  const hour = price(m[1]!);
  const min = m[2] ? minutesOf(m[2], m[3]!) : 60;
  const step = m[4] ? minutesOf(m[4], m[5]!) : 30;
  if (min === null || min < 0 || min > MAX_USAGE_MIN_MINUTES) errors.push(`起步时长最多 ${MAX_USAGE_MIN_MINUTES / 60} 小时，要是整分钟`);
  if (step === null || !steps.includes(step)) errors.push(`每段只能是 ${USAGE_STEP_OPTIONS.join('、')} 分钟`);
  if (errors.length) return { fee: undefined, errors };
  return { fee: { mode, price: hour!, minMinutes: min!, stepMinutes: step!, ...auto }, errors: [] };
}

/** 两份计费一样不一样 */
export const sameTableFee = (a: TableFee | null, b: TableFee | null): boolean => (a === null || b === null ? a === b : tableFeeText(a) === tableFeeText(b));

// ───────────────────────── 读表 ─────────────────────────

/** 一种台位的收费（写在哪一行；undefined 是那一列空着、不动） */
export interface TableFeeLine {
  row: number;
  type: string;
  fee: TableFee | null | undefined;
  /** 收费项目的名字 */
  item: string | undefined;
  /** 开台费项目的名字；null 是「不收」 */
  openItem: string | null | undefined;
}

/** 表里的一行：一种台位在一个消费分区的几个台位号 */
export interface TablePriceLine {
  row: number;
  type: string;
  area: string;
  codes: string[];
}

export interface ParsedTablePrices {
  /** 没问题的行（服务端按台位号展开成一台一行再建台位） */
  lines: TablePriceLine[];
  /** 一种台位一份（只有写了收费、收费项目或开台费的） */
  fees: TableFeeLine[];
  /** 表里出现的台位类型（按先后） */
  types: string[];
  issues: { row: number; message: string }[];
}

const OPEN_NONE = new Set(['不收', '无', '没有', '不收费']);

export function parseTablePriceSheet(header: readonly string[], rows: readonly { row: number; cells: readonly string[] }[]): ParsedTablePrices {
  const keys = header.map(tablePriceHeaderKey);
  const col = (c: TablePriceColumn) => keys.indexOf(c);
  const out: ParsedTablePrices = { lines: [], fees: [], types: [], issues: [] };
  const missing = TABLE_PRICE_REQUIRED.filter((c) => col(c) < 0);
  if (missing.length) return { ...out, issues: [{ row: 1, message: `表头少了「${missing.join('」「')}」：请用导出的《台位与价格》改` }] };
  const body = rows.filter((r) => r.cells.some((c) => c.trim()));
  if (body.length === 0) return { ...out, issues: [{ row: 1, message: '表里只有表头，没有要导入的台位' }] };
  const at = (cells: readonly string[], c: TablePriceColumn) => (col(c) >= 0 ? (cells[col(c)] ?? '') : '').trim();
  const seen = new Map<string, number>();
  const feeOf = new Map<string, TableFeeLine>();
  let total = 0;
  for (const r of body) {
    const problems: string[] = [];
    const type = at(r.cells, '台位类型').replace(/\s+/g, '');
    const area = at(r.cells, '消费分区').replace(/\s+/g, '');
    const codeText = at(r.cells, '台位号');
    if (!type) problems.push('台位类型没填');
    else if ([...type].length > MAX_TABLE_TYPE) problems.push(`台位类型「${type}」超过 ${MAX_TABLE_TYPE} 个字`);
    if (!area) problems.push('消费分区没填（写楼层，如「三楼」，或「楼层与区域」里已有的区域）');
    let codes: string[] = [];
    if (!codeText) problems.push('台位号没填');
    else {
      const e = expandRoomList(codeText);
      if (e.error) problems.push(e.error.replace(/房号/g, '台位号').replace(/(\d+) 间/g, '$1 台'));
      else codes = e.rooms;
    }
    const dup = codes.find((c, i) => codes.indexOf(c) !== i);
    if (dup) problems.push(`台位号 ${dup} 写了两次`);
    for (const c of new Set(codes)) {
      const first = seen.get(c);
      if (first !== undefined) problems.push(`台位号 ${c} 和第 ${first} 行重了`);
    }
    const { fee, errors } = parseTableFee(at(r.cells, '收费方式'), at(r.cells, '收费标准'));
    problems.push(...errors);
    const item = at(r.cells, '收费项目') || undefined;
    const openText = at(r.cells, '开台费');
    const openItem = !openText ? undefined : OPEN_NONE.has(openText.replace(/\s+/g, '')) ? null : openText;
    if (problems.length) {
      out.issues.push(...problems.map((message) => ({ row: r.row, message })));
      continue;
    }
    total += codes.length;
    if (!out.types.includes(type)) out.types.push(type);
    for (const code of codes) seen.set(code, r.row);
    out.lines.push({ row: r.row, type, area, codes });
    if (fee === undefined && item === undefined && openItem === undefined) continue;
    const had = feeOf.get(type);
    if (!had) {
      feeOf.set(type, { row: r.row, type, fee, item, openItem });
      continue;
    }
    // 一种台位写了几行收费：要一模一样（写在一行、其余空着最省事）
    const clash =
      (fee !== undefined && had.fee !== undefined && !sameTableFee(fee, had.fee)) ||
      (item !== undefined && had.item !== undefined && item !== had.item) ||
      (openItem !== undefined && had.openItem !== undefined && openItem !== had.openItem);
    if (clash) {
      out.issues.push({ row: r.row, message: `「${type}」在第 ${had.row} 行已经写了收费，这一行写得不一样：一种台位的收费写在一行，其余几行空着` });
      continue;
    }
    if (had.fee === undefined) had.fee = fee;
    if (had.item === undefined) had.item = item;
    if (had.openItem === undefined) had.openItem = openItem;
  }
  if (total > MAX_TABLE_IMPORT) return { lines: [], fees: [], types: [], issues: [{ row: 1, message: `一次最多导入 ${MAX_TABLE_IMPORT} 台，这份有 ${total} 台，请分成几份` }] };
  // 有问题的行里的台位号不算进来：这种台位剩下的行照写，收费那一行有问题就不动收费
  out.fees = [...feeOf.values()];
  return out;
}

/** 导出：一串台位号压成区间（PS01—PS05、PS08） */
export const tableCodesText = (codes: readonly string[]): string => compressRooms([...codes].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })));

// ───────────────────────── 总览与预览 ─────────────────────────

/** 「房间 → 台位」的一种台位（GET /api/admin/table-prices；导出也照它写） */
export interface TablePriceType {
  type: string;
  count: number;
  /** 一个消费分区一组台位号 */
  lines: { area: string; codes: string[] }[];
  /** 收费；null 是不收；undefined 是设了计费但收费项目没有价（导出时两列空着） */
  fee?: TableFee | null;
  item: string | null;
  openItem: string | null;
  /** 一句话：「39/2H，加钟/19.9 · 记到「台费」 · 开台费「开台」」，没设的「不收」 */
  text: string;
}

/** 一种台位的收费改成什么（预览）：before / after 是「39/2H，加钟/19.9 · 记到「台球」· 开台费「开台费」」或「不收」 */
export interface TableFeePreview {
  row: number;
  type: string;
  before: string;
  after: string;
  changed: boolean;
}
