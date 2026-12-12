// 员工食堂 · 读厨房每周发的员工餐菜单表（店主 2026-12-12，docs/CANTEEN.md 第 7.1 节）。不碰数据库，只把表读成「哪天哪餐吃什么」。
//
// 表的样子（《汤崎员工餐菜单-12.14-12.20》）：标题「12月14号-12月20号」→ 一行星期「周一 … 周日」→ 左边一列写餐次（午餐、晚餐，
// 合并格竖着占好几行）、一列写类别（大荤、半荤、青菜、汤、主食、咸菜），每天一列写菜 → 最后一行「备注：……」。
//   · 星期那一行：前 20 行里第一行有两格以上写着星期（周一 / 星期一 / 礼拜一，也认「周一 12/14」）或日子（12/14、12月14日、Excel 日期）的；
//     写着星期或日子的格子就是「每天一列」，这些列左边的是餐次、类别。
//   · 哪一周：页面上选了第一天的就按它；没选的按表头每一列的日子、再按星期那一行上面的标题（「12月14号-12月20号」只看开头那天）、
//     再按文件名（「…-12.14-12.20.xls」）。没写年份的取离今天最近的那一年。第一天是星期几要与表里第一列的星期对得上，对不上报错请选日子。
//   · 餐次：左边几列写着早餐 / 午餐（中餐）/ 晚餐 / 夜宵（宵夜）的行起，直到下一个餐次；合并格竖着占的每一行都算，没合并的往下接着算。
//   · 菜：每天一列的格子，一格一道（格子里换行的拆成几道）；「/」「—」「无」这类空着的不算；超过 20 个字的跳过、一餐最多 30 道（预览上写明）。
//   · 备注：第一格以「备注：」「注：」「说明：」开头的行，去掉开头与末尾的标点，写进每一份菜单的备注（最多 100 字）。
// 合并格（标题、餐次、横着占几天的菜）读成每一格都是左上角那一格的内容。

import { businessDateOf } from '@shared/business-date';
import { MEAL_LABELS, MENU_LIMITS, type Meal, type MenuImportIssue } from '@shared/canteen';
import { unprocessable } from '../../lib/errors';
import { parseCsv } from '../../lib/sheet-read';
import { readWorkbook } from '../../lib/xls-read';
import { serialToDate, XlsxReadError, type XlsxSheet } from '../../lib/xlsx-read';

/** 一行：文件里的第几行（从 1 起）与每一格的文字 */
export interface GridRow {
  row: number;
  cells: string[];
}
export interface Grid {
  name: string;
  rows: GridRow[];
}

export interface MenuWeek {
  firstDate: string;
  dateSource: 'input' | 'header' | 'title' | 'file';
  days: string[];
  meals: Meal[];
  menus: { date: string; meal: Meal; dishes: { name: string; category: string }[] }[];
  note: string;
  issues: MenuImportIssue[];
  /** 读的是哪一张工作表 */
  sheet: string;
}

/** 一周的菜单表用不了多大：行、列、格子都收得紧 */
const LIMITS = { maxCells: 20_000, maxRow: 500, maxCols: 60, maxSheets: 20 } as const;
const HEADER_SCAN = 20;

// ───────────── 读成格子 ─────────────

function sheetGrid(s: XlsxSheet): Grid {
  let lastRow = 0;
  let lastCol = -1;
  for (const [r, line] of s.rows) {
    lastRow = Math.max(lastRow, r);
    for (const c of line.keys()) lastCol = Math.max(lastCol, c);
  }
  const rows: string[][] = Array.from({ length: lastRow }, () => Array<string>(lastCol + 1).fill(''));
  for (const [r, line] of s.rows) for (const [c, cell] of line) rows[r - 1]![c] = cell.value ?? '';
  // 合并格：每一格都是左上角那一格的内容（只铺到有内容的范围里，文件里写的合并区再大也不多开内存）
  for (const m of s.merges) {
    const top = rows[m.r1 - 1]?.[m.c1] ?? '';
    if (top === '') continue;
    for (let r = m.r1; r <= Math.min(m.r2, lastRow); r++) for (let c = m.c1; c <= Math.min(m.c2, lastCol); c++) rows[r - 1]![c] = top;
  }
  return { name: s.name, rows: rows.map((cells, i) => ({ row: i + 1, cells })) };
}

/** 上传的文件读成格子：CSV 一张，Excel（.xls / .xlsx 都行，看内容不看扩展名）每张工作表一张 */
export function readMenuGrids(f: { csv?: string; xlsxBase64?: string }): Grid[] {
  if (f.csv !== undefined) {
    const records = parseCsv(f.csv.replace(/^﻿/, ''));
    return [{ name: 'CSV', rows: records.map((r) => ({ row: r.line, cells: r.cells })) }];
  }
  try {
    return readWorkbook(Buffer.from(f.xlsxBase64 ?? '', 'base64'), LIMITS).sheets.map(sheetGrid);
  } catch (error) {
    if (error instanceof XlsxReadError) throw unprocessable('IMPORT_FILE_INVALID', error.message);
    throw error;
  }
}

// ───────────── 日子 ─────────────

const WEEKDAY_CHARS: Record<string, number> = { 一: 0, 二: 1, 三: 2, 四: 3, 五: 4, 六: 5, 日: 6, 天: 6 };
export const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;
const WEEKDAY_RE = /(?:周|星期|礼拜)\s*([一二三四五六日天])/;
const FULL_DATE_RE = /(\d{4})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})/;
const MONTH_DAY_RE = /(?<!\d)(\d{1,2})\s*[月./-]\s*(\d{1,2})(?!\d)/;

const pad = (n: number) => String(n).padStart(2, '0');
/** 合法的日子才给（2 月 30 日这类不给） */
function isoOf(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
}
export const addDays = (date: string, n: number) => {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
/** 星期几：0 是周一 … 6 是周日 */
export const weekdayOf = (date: string) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
/** 12月14日（周一） */
export const dayText = (date: string) => `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日（${WEEKDAY_LABELS[weekdayOf(date)]}）`;

/** 没写年份的：前一年、今年、明年里离今天最近的那一天 */
function nearest(m: number, d: number, today: string): string | null {
  const y = Number(today.slice(0, 4));
  let best: string | null = null;
  for (const yy of [y - 1, y, y + 1]) {
    const iso = isoOf(yy, m, d);
    if (iso && (best === null || Math.abs(daysBetween(today, iso)) < Math.abs(daysBetween(today, best)))) best = iso;
  }
  return best;
}

/** 一格文字里的日子（带年份的、没带年份的、Excel 的日期序号）；认不出为 null */
function dateIn(text: string, today: string): string | null {
  const t = text.trim();
  if (/^\d{5}(\.\d+)?$/.test(t) && Number(t) >= 40_000 && Number(t) <= 60_000) return serialToDate(Number(t));
  const full = FULL_DATE_RE.exec(t);
  if (full) return isoOf(Number(full[1]), Number(full[2]), Number(full[3]));
  const md = MONTH_DAY_RE.exec(t);
  return md ? nearest(Number(md[1]), Number(md[2]), today) : null;
}

// ───────────── 餐次、备注、菜 ─────────────

const MEAL_WORDS: [Meal, RegExp][] = [
  ['breakfast', /早餐|早饭|早点/],
  ['lunch', /午餐|午饭|中餐|中饭/],
  ['dinner', /晚餐|晚饭/],
  ['supper', /夜宵|宵夜|夜餐/],
];
const mealIn = (text: string): Meal | null => {
  const t = text.replace(/\s+/g, '');
  for (const [meal, re] of MEAL_WORDS) if (re.test(t)) return meal;
  return null;
};
const NOTE_RE = /^(?:备注|注意|说明|温馨提示|注)\s*[:：]\s*/;
const EMPTY_DISH = /^[-—–_/／\\、。.,，×xX无空]+$/;
const clean = (s: string) => s.replace(/[\s　]+/g, ' ').trim();
const noteText = (s: string) => clean(s.replace(NOTE_RE, '')).replace(/[；;。.,，、\s]+$/u, '');

interface DayColumn {
  col: number;
  weekday: number | null;
  date: string | null;
}

/** 这一行是不是星期那一行：两格以上写着星期或日子 */
function dayColumnsOf(cells: string[], today: string): DayColumn[] {
  const out: DayColumn[] = [];
  cells.forEach((raw, col) => {
    const text = raw.trim();
    if (!text || text.length > 24) return;
    const w = WEEKDAY_RE.exec(text);
    const date = dateIn(text, today);
    // 一格里写着好几个星期、好几个日子（「周一至周日」「12月14号-12月20号」这类标题）不算一天
    if ((text.match(new RegExp(WEEKDAY_RE.source, 'g'))?.length ?? 0) > 1) return;
    if ((text.match(new RegExp(MONTH_DAY_RE.source, 'g'))?.length ?? 0) > 1) return;
    if (w || date) out.push({ col, weekday: w ? WEEKDAY_CHARS[w[1]!]! : null, date });
  });
  // 合并格铺开的同一格（横着占两列的标题）只算一次：要两个不一样的才是星期那一行
  return new Set(out.map((c) => `${c.weekday}|${c.date}`)).size >= 2 ? out : [];
}

/** 读一张表：认不出星期那一行返回 null（换下一张表试） */
export function parseMenuGrid(grid: Grid, opts: { fileName: string; today: string; firstDate?: string }): MenuWeek | null {
  const { today } = opts;
  const headerAt = grid.rows.findIndex((r, i) => i < HEADER_SCAN && dayColumnsOf(r.cells, today).length > 0);
  if (headerAt < 0) return null;
  const header = grid.rows[headerAt]!;
  const cols = dayColumnsOf(header.cells, today);
  const firstCol = cols[0]!.col;
  const issues: MenuImportIssue[] = [];

  // 第一列之后每一列比第一列晚几天：都写着星期的按星期算，不然按列的先后
  const allWeekdays = cols.every((c) => c.weekday !== null);
  const offsets = cols.map((c, i) => (allWeekdays ? (c.weekday! - cols[0]!.weekday! + 7) % 7 : i));
  if (offsets.some((o, i) => i > 0 && o <= offsets[i - 1]!)) throw unprocessable('CANTEEN_MENU_HEADER', `第 ${header.row} 行的星期重复了或者顺序不对：一列一天，从左往右排`);
  const firstWeekday = cols[0]!.weekday;
  const checkWeekday = (date: string, what: string) => {
    if (firstWeekday !== null && weekdayOf(date) !== firstWeekday) {
      throw unprocessable('CANTEEN_MENU_WEEKDAY', `${what}${dayText(date)}，表里第一天是${WEEKDAY_LABELS[firstWeekday]}，对不上：请在上面选第一天（${WEEKDAY_LABELS[firstWeekday]}）的日子`);
    }
  };

  let firstDate: string;
  let dateSource: MenuWeek['dateSource'];
  let days: string[];
  if (opts.firstDate) {
    checkWeekday(opts.firstDate, '选的是');
    firstDate = opts.firstDate;
    dateSource = 'input';
    days = offsets.map((o) => addDays(firstDate, o));
  } else if (cols.every((c) => c.date !== null)) {
    // 表头每一列都写着日子：照写的；写着星期的核对一下
    days = cols.map((c) => c.date!);
    for (const c of cols) {
      if (c.weekday !== null && weekdayOf(c.date!) !== c.weekday) {
        throw unprocessable('CANTEEN_MENU_WEEKDAY', `第 ${header.row} 行写的${dayText(c.date!)}，格子里写的却是${WEEKDAY_LABELS[c.weekday]}：请改表，或在上面选第一天的日子`);
      }
    }
    if (new Set(days).size !== days.length || days.some((d, i) => i > 0 && d < days[i - 1]!)) throw unprocessable('CANTEEN_MENU_HEADER', `第 ${header.row} 行的日子重复了或者顺序不对`);
    firstDate = days[0]!;
    dateSource = 'header';
  } else {
    // 星期那一行上面的标题（和星期那一行里不是日子的格子），再看文件名
    const titleTexts = [...grid.rows.slice(0, headerAt).flatMap((r) => r.cells), ...header.cells.filter((_, c) => c < firstCol)];
    const fromTitle = titleTexts.map((t) => dateIn(t, today)).find((d) => d !== null) ?? null;
    const fromFile = fromTitle ? null : dateIn(opts.fileName.replace(/\.[a-z]+$/i, ''), today);
    const start = fromTitle ?? fromFile;
    if (!start) throw unprocessable('CANTEEN_MENU_NO_DATE', '认不出这张菜单是哪一周：在上面选第一天的日子，或者在表头写上「12月14号-12月20号」');
    checkWeekday(start, fromTitle ? '表上写的第一天是' : '文件名里的第一天是');
    firstDate = start;
    dateSource = fromTitle ? 'title' : 'file';
    days = offsets.map((o) => addDays(firstDate, o));
  }

  // 每一行：餐次、备注、菜
  const menus = new Map<string, MenuWeek['menus'][number]>();
  const meals: Meal[] = [];
  const notes: string[] = [];
  let meal: Meal | null = null;
  for (const r of grid.rows.slice(headerAt + 1)) {
    const cells = r.cells.map((c) => c ?? '');
    const firstText = cells.find((c) => c.trim() !== '')?.trim() ?? '';
    if (!firstText) continue;
    if (NOTE_RE.test(firstText)) {
      const n = noteText(firstText);
      if (n && !notes.includes(n)) notes.push(n);
      continue;
    }
    // 往下又有一行写着星期（两格以上）：一个文件只认一周（只看星期，菜名里带「1/2」这类不算）
    if (cells.filter((c) => c.trim().length <= 24 && WEEKDAY_RE.test(c)).length >= 2) {
      issues.push({ row: r.row, message: '又是一行星期：一个文件只导一周，这一行往下的没有导入' });
      break;
    }
    const labels = cells.slice(0, firstCol).map((c) => c.trim());
    const labelMeal = labels.map(mealIn).find((m) => m !== null) ?? null;
    if (labelMeal) meal = labelMeal;
    const category = labels.filter((l) => l && !mealIn(l)).join(' ');
    const dayCells = cols.map((c) => (cells[c.col] ?? '').trim());
    if (!dayCells.some((c) => c !== '')) continue;
    if (!meal) {
      issues.push({ row: r.row, message: '不知道是哪一餐（左边写上「午餐」「晚餐」），这一行没有导入' });
      continue;
    }
    if (!meals.includes(meal)) meals.push(meal);
    cols.forEach((_col, i) => {
      for (const part of dayCells[i]!.split(/\r?\n/)) {
        const name = clean(part);
        if (!name || EMPTY_DISH.test(name)) continue;
        const key = `${days[i]}|${meal}`;
        const m = menus.get(key);
        const where = `${dayText(days[i]!)}${MEAL_LABELS[meal!]}`;
        // 有一道收下了才算这一餐：一道都没收下的（菜名都太长）不进计划，不会把原来那一份换成空的（PR #479 审查 P1）
        if ([...name].length > MENU_LIMITS.name) {
          issues.push({ row: r.row, message: `${where}「${name}」超过 ${MENU_LIMITS.name} 个字，没有导入这道` });
        } else if ((m?.dishes.length ?? 0) >= MENU_LIMITS.dishes) {
          issues.push({ row: r.row, message: `${where}超过 ${MENU_LIMITS.dishes} 道菜，「${name}」没有导入` });
        } else if (m) m.dishes.push({ name, category });
        else menus.set(key, { date: days[i]!, meal: meal!, dishes: [{ name, category }] });
      }
    });
  }

  let note = notes.join('；');
  if ([...note].length > MENU_LIMITS.note) {
    issues.push({ row: null, message: `备注超过 ${MENU_LIMITS.note} 个字，只导前 ${MENU_LIMITS.note} 个字` });
    note = [...note].slice(0, MENU_LIMITS.note).join('');
  }
  const mealOrder = (m: Meal) => MEAL_WORDS.findIndex(([x]) => x === m);
  return {
    firstDate,
    dateSource,
    days,
    meals: [...meals].sort((a, b) => mealOrder(a) - mealOrder(b)),
    menus: [...menus.values()].sort((a, b) => (a.date === b.date ? mealOrder(a.meal) - mealOrder(b.meal) : a.date < b.date ? -1 : 1)),
    note,
    issues,
    sheet: grid.name,
  };
}

/** 读整个文件：用第一张认得出星期那一行的工作表 */
export function parseMenuFile(f: { fileName: string; csv?: string; xlsxBase64?: string }, opts: { timeZone: string; firstDate?: string; now?: Date }): MenuWeek {
  const today = businessDateOf(opts.now ?? new Date(), opts.timeZone, 0);
  for (const grid of readMenuGrids(f)) {
    const week = parseMenuGrid(grid, { fileName: f.fileName, today, firstDate: opts.firstDate });
    if (!week) continue;
    if (!week.menus.length) throw unprocessable('CANTEEN_MENU_EMPTY', `「${grid.name}」里认出了星期，但下面没有认得出的菜：左边一列写餐次（午餐、晚餐），每天一列写菜`);
    return week;
  }
  throw unprocessable('CANTEEN_MENU_NO_HEADER', '认不出菜单：表里要有一行「周一 周二 … 周日」（或者每天的日子），下面每天一列写菜');
}
