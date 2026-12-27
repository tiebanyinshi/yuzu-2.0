// 价目表导入：把《汤崎宝安全品类价目表 1119》几张表读成价目表条目（零点菜品 3c 起不在价目表里管：那张表认出来整张跳过并提示）（docs/PRICE_CATALOG.md 第 3 节，PC1 起）。
// 只做读与逐行校验，不碰数据库；报错写明工作表、行号、字段与原因（价格为空、时长格式不支持、名称重复、板块不存在……）。
// 表里的写法照门店的原表认：「399/2H起开」「超时199/H」「999封顶过夜」「加钟/19.9」「7：30--10：00」「80min / 80分钟 / 80'」……
// 合并单元格（门票、餐票、菜品分类、按摩板块）先把左上角的值填满整个合并区域再逐行读。

import { LOBBY_ROOM_TYPE, parseMassageTypes } from '@shared/massage-rooms';
import {
  PRICE_DISH_MOVED_HINT,
  PRICE_DISH_SHEET_NAME,
  PRICE_ROOM_MOVED_HINT,
  PRICE_ROOM_SHEET_NAME,
  priceEntryProblems,
  priceNameKey,
  MASSAGE_ALL_SECTIONS,
  isMassageSection,
  PRICE_MOVED_HINT,
  PRICE_ROOM_NUMBERS_MAX,
  PRICE_SHEET_NAMES,
  PRICE_SHEETS,
  PRICE_VARIANTS_MAX,
  STORED_VALUE_SHEET_NAME,
  type PriceCatalogEntry,
  type PriceGender,
  type PriceImportIssue,
  type PriceSheet,
  type PriceVenue,
} from '@shared/price-catalog';
import { SPACE_CODE_RE } from '@shared/spaces';
import type { XlsxSheet, XlsxWorkbook } from '../../lib/xlsx-read';

type Grid = Map<number, Map<number, string>>;

/** 文件本身就不对（合并区域大得离谱之类）：整份不读，预览、导入都返回「文件不对」 */
export class PriceFileError extends Error {}

/** 一个合并区域、一张表展开合并区域最多填多少格（原表最大的合并区域几十格） */
const MERGE_AREA_MAX = 2_000;
const MERGE_CELLS_MAX = 50_000;
/** 一张表最多多少行有内容（原表最多一百四十来行；一行至多一项） */
const SHEET_ROWS_MAX = 2_000;
/** 整份最多生成多少项（原表 224 项）、一项最多多少档（PRICE_VARIANTS_MAX，与页面编辑同一个上限）：超过的不像价目表，不先建一大堆条目再一项项校验（Codex 安全审查） */
const ENTRIES_MAX = 3_000;

/** 工作表 → 行号 → 列号 → 文字（合并区域填满；合并区域过大的整份拒绝，不在请求线程里填几十亿格） */
function gridOf(sheet: XlsxSheet): Grid {
  const g: Grid = new Map();
  const put = (r: number, c: number, v: string) => {
    if (!g.has(r)) g.set(r, new Map());
    g.get(r)!.set(c, v);
  };
  for (const [r, line] of sheet.rows) for (const [c, cell] of line) if (cell.value !== null && cell.value.trim() !== '') put(r, c, cell.value);
  let filled = 0;
  for (const m of sheet.merges) {
    const area = (m.r2 - m.r1 + 1) * (m.c2 - m.c1 + 1);
    filled += area;
    if (area > MERGE_AREA_MAX || filled > MERGE_CELLS_MAX) throw new PriceFileError(`「${sheet.name}」里的合并单元格太大（${area} 格），不像价目表；请检查表格后再导入`);
    const v = g.get(m.r1)?.get(m.c1);
    if (v === undefined) continue;
    for (let r = m.r1; r <= m.r2; r++) for (let c = m.c1; c <= m.c2; c++) if (!g.get(r)?.get(c)) put(r, c, v);
  }
  return g;
}
const at = (g: Grid, r: number, c: number) => (g.get(r)?.get(c) ?? '').trim();
const rowsOf = (g: Grid) => [...g.keys()].sort((a, b) => a - b);
/** 全角数字、冒号、空白都按半角认 */
const half = (s: string) =>
  s
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/[：]/g, ':')
    .replace(/ /g, ' ');
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** 元 → 分（最多两位小数；0.1 这种比例不走这里） */
export function yuanToCents(text: string): number | null {
  const t = half(text).replace(/[,，元¥￥\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const v = Math.round(Number(t) * 100);
  return v > 0 ? v : null;
}

/** 时长：「80min」「80分钟」「60'」「90’」「2H」「2h」「6小时」「12H」→ 分钟；看不懂的、不在 1–2880 分钟（两天）里的为 null */
export function minutesOf(text: string): number | null {
  const t = half(text).replace(/\s+/g, '').toLowerCase();
  const inRange = (v: number) => (v >= 1 && v <= 2880 ? v : null);
  let m = /^(\d+(?:\.\d+)?)(min|mins|分钟|分|'|’|′)?$/.exec(t);
  if (m) return inRange(Math.round(Number(m[1])));
  m = /^(\d+(?:\.\d+)?)(h|小时|个小时)$/.exec(t);
  if (m) return inRange(Math.round(Number(m[1]) * 60));
  return null;
}

/** 「7：30--10：00」「21点-次日11点」「23：30--2：00」→ [开始, 结束]（分钟） */
export function windowOf(text: string): [number, number] | null {
  const t = half(text).replace(/\s+/g, '').replace(/次日/g, '');
  const m = /^(\d{1,2})(?::(\d{2})|点(\d{2})?分?)?[-—–~～至到]+(\d{1,2})(?::(\d{2})|点(\d{2})?分?)?$/.exec(t);
  if (!m) return null;
  // 时、分各自要合法：「7:99」不换算成 8:39
  const ha = Number(m[1]);
  const ma = Number(m[2] ?? m[3] ?? 0);
  const hb = Number(m[4]);
  const mb = Number(m[5] ?? m[6] ?? 0);
  if (ha > 23 || hb > 23 || ma > 59 || mb > 59) return null;
  return [ha * 60 + ma, hb * 60 + mb];
}

/**
 * 房号清单：「S301-S339」「F301-307」「H203-209」「R01-R08」「Q301 Q302」「S328—S336」，去重、保持先后；认到 PRICE_ROOM_NUMBERS_MAX + 1 个就停。
 * fromRange：哪些是区间展开出来的（「总数」对不上时，只有区间里尾号 4 的可以不算，SL3）
 */
export function roomCodesOf(text: string): { codes: string[]; fromRange: Set<string> } {
  const out = new Set<string>();
  const fromRange = new Set<string>();
  const t = half(text);
  // 第 5 组：纯数字。只在紧跟一个房号、中间只隔顿号或逗号、位数一样时算（店主 2026-12-11「F312、313」= F312、F313），别的纯数字（「共计35间」）不算
  const re = /([A-Za-z]{1,2})(\d{2,4})(?:\s*[-—–~～]\s*([A-Za-z]{1,2})?(\d{2,4}))?|(\d{2,4})/g;
  let last: { prefix: string; width: number; end: number } | null = null;
  for (const m of t.matchAll(re)) {
    if (out.size > PRICE_ROOM_NUMBERS_MAX) break;
    if (m[5]) {
      const bare = m[5];
      if (last && bare.length === last.width && /^\s*[、,，]\s*$/.test(t.slice(last.end, m.index)) && !/[\d.]/.test(t[m.index + bare.length] ?? '')) {
        out.add(last.prefix + bare);
        last.end = m.index + bare.length;
      } else last = null;
      continue;
    }
    const prefix = m[1]!.toUpperCase();
    const from = m[2]!;
    last = { prefix, width: from.length, end: m.index + m[0].length };
    if (!m[4]) {
      out.add(prefix + from);
      continue;
    }
    const to = m[4];
    const a = Number(from);
    const b = Number(to.length < from.length ? from.slice(0, from.length - to.length) + to : to);
    if (b < a) {
      out.add(prefix + from);
      continue;
    }
    // 区间照实展开，最多展开到超过上限一个（够调用方报「房号太多」），不把长区间悄悄当成一个房号
    for (let n = a; n <= b && out.size <= PRICE_ROOM_NUMBERS_MAX; n++) {
      const code = prefix + String(n).padStart(from.length, '0');
      if (!out.has(code)) fromRange.add(code);
      out.add(code);
    }
  }
  return { codes: [...out].slice(0, PRICE_ROOM_NUMBERS_MAX + 1), fromRange };
}

export const roomNumbersOf = (text: string): string[] => roomCodesOf(text).codes;

/**
 * 门店的房号不含尾号 4（店主 2026-12-11：「房间号位数不含4」；设备号 C401～C403 照有，只是不设 C404）：区间展开出来的尾号 4 一律不算，
 * 明写出来的照算。SL3 原来是「总数对不上、去掉才对得上」才不算，这以后房间价格的房号一律这样读
 */
export function roomCodesNoFour(text: string): string[] {
  const { codes, fromRange } = roomCodesOf(text);
  return codes.filter((c) => !(fromRange.has(c) && c.endsWith('4')));
}

/**
 * 备注里「名字：房号」这样写的几句（店主 2026-12-11：spa房的备注「SPA房:S301-S339」「头疗:S328—S336（8间）」——SPA 房这一类里分 SPA 房和头疗房；
 * 也可以写「单人间：S301-S310」给房间记几人间）。按换行、分号分句，一句里可以写几个「名字：房号」；楼层「2楼：」不在这里（floorHintsOf）。
 * 名字 2–12 个字、不以数字开头、中间不带空格；后面认不出房号的那句不算
 */
export function roomLabelsOf(text: string): { label: string; codes: string[] }[] {
  const out: { label: string; codes: string[] }[] = [];
  for (const part of half(text).split(/[\n;；]/)) {
    // 名字从一句的开头或空格、逗号、括号后面起（「2楼:」「4楼:」里的「楼」不当名字）
    const marks = [...part.matchAll(/(?<![^\s,、，(（)）])([^\s:,、，(（)）\d][^\s:,、，(（)）]{1,11})\s*:/g)];
    marks.forEach((m, i) => {
      const label = m[1]!.trim();
      if (FLOOR_LABEL.test(`${label}:`)) return;
      const seg = part.slice(m.index + m[0].length, marks[i + 1]?.index ?? part.length);
      // 同一句后面接着按楼层写的（「头疗:S328-S336 2楼:V999」）到楼层那里为止
      const codes = roomCodesNoFour(seg.slice(0, seg.search(FLOOR_LABEL) < 0 ? seg.length : seg.search(FLOOR_LABEL)));
      if (codes.length) out.push({ label, codes });
    });
  }
  return out;
}

/** 「2楼：」「4层：」——备注里按楼层写房号的标签（要有冒号，「3楼餐厅」这种说明不算） */
const FLOOR_LABEL = /(\d{1,2})\s*(?:楼|层)\s*:/;

/**
 * 备注里按楼层写的房号（店主 2026-12-11 房间价格模版「2楼：V999、V888 4楼：V777、V666、V555」）：房号 → 第几层。
 * 切换生效按房号建新房间时，先按这里放楼层（docs/CRM_ROOM_FLOW.md 第 27 节）；没写楼层的房号不在里面
 */
export function floorHintsOf(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of half(text).split('\n')) {
    const marks = [...line.matchAll(new RegExp(FLOOR_LABEL.source, 'g'))];
    marks.forEach((m, i) => {
      const seg = line.slice(m.index + m[0].length, marks[i + 1]?.index ?? line.length);
      for (const code of roomNumbersOf(seg)) if (!out.has(code)) out.set(code, Number(m[1]));
    });
  }
  return out;
}

/** 设备号、房间号前面的那几个字（娱乐价格「其他备注」「备注」里写的，店主 2026-12-11 新模版） */
const DEVICE_LABEL_RE = /(设备编号|设备号|台位号|台号|房间号|房号)\s*[:：]?\s*/;

/**
 * 娱乐价格的设备号 / 房间号（店主 2026-12-11 新模版「其他备注」：「设备号：PS01～PS03、P S05～P S13、PS15～PS19」「C501～503」）：
 * 认到「设备号」「房间号」这几个字以后、到句号或换行为止的号，逐个展开成台位编码（大写）；号里多打的空格去掉（「P S05」= PS05）。
 * 没写这几个字的返回 null（不从别的备注里猜号）
 */
export function deviceCodesOf(text: string): string[] | null {
  const t = half(text);
  const m = DEVICE_LABEL_RE.exec(t);
  if (!m) return null;
  const list = t
    .slice(m.index + m[0].length)
    .split(/[。\n]/)[0]!
    .replace(/([A-Za-z])\s+(?=[A-Za-z0-9])/g, '$1');
  return roomNumbersOf(list);
}

const blank = (sheet: PriceSheet, kind: PriceCatalogEntry['kind'], name: string, row: number, sort: number): PriceCatalogEntry => ({
  sheet,
  kind,
  section: '',
  category: '',
  code: '',
  name: oneLine(name),
  priceMode: 'none',
  priceCents: null,
  price2Cents: null,
  rateBp: null,
  unit: '',
  durationMinutes: null,
  extraPriceCents: null,
  extraMinutes: null,
  capCents: null,
  unitsCount: null,
  roomNumbers: [],
  windowStart: null,
  windowEnd: null,
  includesMeal: null,
  venues: [],
  gender: null,
  audience: '',
  content: '',
  highlight: '',
  note: '',
  variants: [],
  orderable: true,
  active: true,
  sourceRow: row,
  sortOrder: sort,
});
const single = (e: PriceCatalogEntry, cents: number | null): PriceCatalogEntry =>
  cents === null ? { ...e, priceMode: 'none', priceCents: null, price2Cents: null } : { ...e, priceMode: 'single', priceCents: cents, price2Cents: null };

interface Ctx {
  issues: PriceImportIssue[];
  error(sheet: PriceSheet, row: number | null, field: string, message: string): void;
  warn(sheet: PriceSheet, row: number | null, field: string, message: string): void;
}

/**
 * 表头那一行：前 6 行里第一行有 keys 这几个名字的。required 是这张表读到的每一列：缺了或写错字（「资深价格」）
 * 整列就成了空的（双价悄悄变单价、时段悄悄没了），所以报错写明少了哪一列，整份不导
 */
function headerRow(g: Grid, ctx: Ctx, S: PriceSheet, keys: string[], required: string[]): { row: number; cols: Map<string, number> } | null {
  for (const r of rowsOf(g).slice(0, 6)) {
    const line = g.get(r)!;
    const cols = new Map<string, number>();
    for (const [c, v] of line) cols.set(oneLine(v), c);
    if (!keys.every((n) => cols.has(n))) continue;
    const missing = required.filter((n) => !cols.has(n));
    if (missing.length) {
      ctx.error(S, r, '表头', `表头少了「${missing.join('」「')}」（表头写：${required.join('、')}；写错字也算少了）`);
      return null;
    }
    return { row: r, cols };
  }
  ctx.error(S, null, '表头', `没找到表头（要有「${required.join('」「')}」）`);
  return null;
}

// ───────────────────────── 门店价格 ─────────────────────────

function storeSheet(g: Grid, ctx: Ctx): PriceCatalogEntry[] {
  const S: PriceSheet = 'store';
  const head = headerRow(g, ctx, S, ['类型', '项目', '价格'], ['类型', '项目', '价格', '备注', '时间']);
  if (!head) return [];
  const col = (n: string) => head.cols.get(n) ?? -1;
  const out: PriceCatalogEntry[] = [];
  let lastType = '';
  for (const r of rowsOf(g).filter((r) => r > head.row)) {
    const item = oneLine(at(g, r, col('项目')));
    const priceText = at(g, r, col('价格'));
    const note = oneLine(at(g, r, col('备注')));
    const time = at(g, r, col('时间'));
    // 「类型」只在组首行写、后面留空（合并或没合并都一样）：留空沿用上一行的类型
    const type = oneLine(at(g, r, col('类型'))) || (item || priceText ? lastType : '');
    if (!type && !item && !priceText) continue;
    lastType = type;
    const sort = out.length + 1;
    // 1206-03：门票、夜间票、餐票不在价目表里管（门票在「门票」页配、餐价在「餐段」配），这几行跳过、逐行提示，不挡导入
    if (type === '门票' || type === '夜间票' || type === '餐票') {
      ctx.warn(S, r, '类型', `「${type}」这一行没有导入：${PRICE_MOVED_HINT}`);
      continue;
    }
    if (type === '服务费') {
      const v = Number(half(priceText).replace('%', ''));
      const bp = priceText.includes('%') ? Math.round(v * 100) : Math.round(v * 10000);
      if (!Number.isFinite(v) || bp < 1 || bp > 10000) ctx.error(S, r, '价格', `服务费比例「${priceText}」看不懂（写 0.1 或 10%）`);
      else out.push({ ...blank(S, 'service_fee', '服务费', r, sort), section: type, priceMode: 'rate', rateBp: bp, note: oneLine([note, time].filter(Boolean).join('；')) });
      continue;
    }
    ctx.error(S, r, '类型', `类型「${type}」不认识（这张表只读服务费；门票、夜间票、餐票跳过）`);
  }
  return out;
}

// ───────────────────────── 娱乐价格 ─────────────────────────

/** 「39/2h」→ 3900 分含 120 分钟；「99」→ 9900 分 */
function perTime(text: string): { cents: number; minutes: number | null } | null {
  const t = half(text).replace(/\s+/g, '');
  const m = /^(\d+(?:\.\d{1,2})?)(?:元)?(?:\/(\d+(?:\.\d+)?(?:h|H|小时|min|分钟)))?(?:起开)?$/.exec(t);
  if (!m) return null;
  const cents = yuanToCents(m[1]!);
  if (cents === null) return null;
  // 写了时长却不合法（39/0min、39/3000min）：看不懂，不能当成没写时长（那会变成按次的畅玩卷）
  const minutes = m[2] ? minutesOf(m[2]) : null;
  if (m[2] && minutes === null) return null;
  return { cents, minutes };
}

/**
 * 娱乐价格（店主 2026-12-11 起以新模版为准：类型、数量、价格、备注、其他备注）：「其他备注」写设备号 / 房间号，
 * 这些号就是休闲娱乐的台位编码（价目表切换生效以后按它们建台位，leisure.ts）。旧模版没有「其他备注」照样认；
 * 设备号写在「备注」里的也认。认出的号与「数量」对不上的提醒（台位按设备号建），号不像台位编码的报错
 */
function entertainmentSheet(g: Grid, ctx: Ctx): PriceCatalogEntry[] {
  const S: PriceSheet = 'entertainment';
  const head = headerRow(g, ctx, S, ['类型', '价格'], ['类型', '数量', '价格', '备注']);
  if (!head) return [];
  const col = (n: string) => head.cols.get(n) ?? -1;
  const out: PriceCatalogEntry[] = [];
  for (const r of rowsOf(g).filter((r) => r > head.row)) {
    const name = oneLine(at(g, r, col('类型')));
    const count = at(g, r, col('数量'));
    const priceText = at(g, r, col('价格'));
    const note = oneLine(at(g, r, col('备注')));
    const other = oneLine(at(g, r, col('其他备注')));
    if (!name && !priceText) continue;
    const sort = out.length + 1;
    const p = perTime(priceText);
    if (!priceText) ctx.error(S, r, '价格', '价格为空');
    else if (!p) ctx.error(S, r, '价格', `价格「${oneLine(priceText)}」看不懂（写 39/2h 或 99）`);
    const units = count ? Number(half(count).replace(/[台张间个\s]/g, '')) : null;
    if (count && (!Number.isInteger(units) || units! < 0)) ctx.error(S, r, '数量', `数量「${count}」不对（写台位数，整数）`);
    // 加钟价整段认：「加钟/19.9」；19.999 这种多出来的位数报错，不截成 19.99
    // 「加钟/1,999」这种带千位分隔符的：认不出，报错（不截成 1 元）
    const extra = /加钟\s*[/／:：]?\s*(\d+(?:\.\d+)?)(?![\d.])(?!\s*[,，]\s*\d)/.exec(half(note));
    const extraCents = extra ? yuanToCents(extra[1]!) : null;
    if (/加钟/.test(note) && extraCents === null) ctx.error(S, r, '备注', `加钟价「${note}」看不懂（写 加钟/19.9，最多 2 位小数）`);
    // 设备号 / 房间号：先看「其他备注」，没写再看「备注」
    const otherCodes = deviceCodesOf(other);
    const noteCodes = otherCodes ? null : deviceCodesOf(note);
    const codes = otherCodes ?? noteCodes ?? [];
    const codeField = otherCodes ? '其他备注' : '备注';
    if (codes.length > PRICE_ROOM_NUMBERS_MAX) ctx.error(S, r, codeField, `设备号太多（超过 ${PRICE_ROOM_NUMBERS_MAX} 个），请核对`);
    const badCode = codes.find((c) => !SPACE_CODE_RE.test(c));
    if (badCode) ctx.error(S, r, codeField, `设备号「${badCode}」不像台位编码（字母开头、字母或数字，最多 8 位）`);
    if ((otherCodes ?? noteCodes) && codes.length === 0) ctx.warn(S, r, codeField, '写了「设备号」却没认出号（写 PS01～PS03、C201 这样），台位按数量建');
    else if (codes.length && count && Number.isInteger(units) && units !== codes.length) ctx.warn(S, r, codeField, `数量写 ${units}，设备号认出 ${codes.length} 个：台位按设备号建，请核对`);
    if (!p) continue;
    const isPass = p.minutes === null && !extra;
    const e = single(blank(S, isPass ? 'play_pass' : 'entertainment', name, r, sort), p.cents);
    // 备注里除了加钟、设备号以外的字照旧记成备注；其他备注里除了设备号以外的字接在后面
    const rest = (text: string, hasCodes: boolean) => (hasCodes ? oneLine(text.slice(0, DEVICE_LABEL_RE.exec(half(text))?.index ?? text.length)) : text);
    const noteRest = rest(extra ? oneLine(note.replace(extra[0], '')) : note, noteCodes !== null);
    const otherRest = rest(other, otherCodes !== null);
    out.push({
      ...e,
      durationMinutes: p.minutes,
      extraPriceCents: extraCents,
      extraMinutes: extraCents !== null ? 60 : null,
      unitsCount: count && Number.isInteger(units) ? units : null,
      roomNumbers: codes.slice(0, PRICE_ROOM_NUMBERS_MAX),
      unit: isPass ? '次' : '',
      note: [noteRest, otherRest].filter(Boolean).join('；'),
    });
  }
  // 一台设备只能是一种娱乐：两行写了同一个设备号的报错（台位编码在台账里不重复）
  const owner = new Map<string, string>();
  for (const e of out) {
    for (const c of e.roomNumbers) {
      const o = owner.get(c);
      if (o !== undefined && o !== e.name) ctx.error(S, e.sourceRow, '其他备注', `设备号 ${c} 在「${o}」里也写了：一台设备只能是一种娱乐`);
      else owner.set(c, e.name);
    }
  }
  return out;
}

// ───────────────────────── 房间价格（2026-12-19 已整合到「CRM 设置 → 房间 → 价格表」，不再解析工作表） ─────────────────────────

// ───────────────────────── 按摩及助浴价格 ─────────────────────────

const venuesOf = (text: string): PriceVenue[] => {
  const v: PriceVenue[] = [];
  if (/房间/.test(text)) v.push('room');
  if (/大堂|大厅/.test(text)) v.push('lobby');
  if (/浴区/.test(text)) v.push('bath');
  return v;
};
const genderOf = (text: string): PriceGender | null => {
  const t = text.replace(/\s+/g, '');
  if (/^(男\/女|女\/男|男女|不限)$/.test(t)) return 'any';
  if (t === '女') return 'female';
  if (t === '男') return 'male';
  return null;
};

function massageSheet(g: Grid, ctx: Ctx): PriceCatalogEntry[] {
  const S: PriceSheet = 'massage';
  const head = headerRow(g, ctx, S, ['板块分类', '项目名称'], ['板块分类', '编号', '项目名称', '类型', '时长', '专业价', '资深价', '核心针对人群', '服务操作内容', '项目亮点']);
  if (!head) return [];
  const col = (n: string) => head.cols.get(n) ?? -1;
  const out: PriceCatalogEntry[] = [];
  const seen = new Map<string, number>();
  let section = '';
  for (const r of rowsOf(g).filter((r) => r > head.row)) {
    const name = oneLine(at(g, r, col('项目名称')));
    const sec = oneLine(at(g, r, col('板块分类')));
    if (sec) section = sec;
    if (!name) {
      // 名称空着、时长 / 价格却还写着：报错；只有尾部残余编号而没有项目名和价格的跳过并提醒
      if (['时长', '专业价', '资深价'].some((c) => at(g, r, col(c)))) ctx.error(S, r, '项目名称', '项目名称为空（这一行还写着时长或价格）');
      else if (at(g, r, col('编号'))) ctx.warn(S, r, '项目名称', `第 ${r} 行只有编号「${at(g, r, col('编号'))}」、没有项目名称与价格，已跳过`);
      continue;
    }
    const code = oneLine(at(g, r, col('编号')));
    if (!isMassageSection(section)) ctx.error(S, r, '板块分类', `板块「${section || '（空）'}」不存在（${MASSAGE_ALL_SECTIONS.join('、')}）`);
    const durText = at(g, r, col('时长'));
    const minutes = durText ? minutesOf(durText) : null;
    if (durText && minutes === null) ctx.error(S, r, '时长', `时长格式不支持：「${oneLine(durText)}」（写 60min、60分钟、60'，在 1 到 2880 分钟之间）`);
    const p1Text = at(g, r, col('专业价'));
    const p2Text = at(g, r, col('资深价'));
    const p1 = p1Text ? yuanToCents(p1Text) : null;
    if (!p1Text) ctx.error(S, r, '专业价', '价格为空');
    else if (p1 === null) ctx.error(S, r, '专业价', `专业价「${p1Text}」不对（写元）`);
    // 资深价一列：数字是资深价；助浴等写的是适用性别（女、男/女），写进「适用性别」、不参与计价；「—」是没有资深价
    let p2: number | null = null;
    let gender: PriceGender | null = null;
    if (p2Text && !/^[—\-–－/]+$/.test(p2Text.trim())) {
      const g2 = genderOf(p2Text);
      if (g2) gender = g2;
      else {
        p2 = yuanToCents(p2Text);
        if (p2 === null) ctx.error(S, r, '资深价', `资深价「${p2Text}」不对（写元；助浴写适用性别「女」「男/女」）`);
      }
    }
    if (!gender) gender = /女宾/.test(name) ? 'female' : /男宾/.test(name) ? 'male' : null;
    const key = priceNameKey({ sheet: S, section, category: '', name });
    if (seen.has(key)) ctx.error(S, r, '项目名称', `名称重复：「${name}」在「${section}」第 ${seen.get(key)} 行已经有了`);
    seen.set(key, r);
    const base = blank(S, 'massage', name, r, out.length + 1);
    const venue = at(g, r, col('类型'));
    const specified = at(g, r, col('支持房型'));
    const legacy = venue
      .split(/[、,，;；/／|+]+/)
      .filter((w) => !['房间', '浴区'].includes(w.trim()))
      .join('、');
    const { types, problem } = parseMassageTypes(section, specified || legacy);
    if (problem) ctx.error(S, r, specified ? '支持房型' : '类型', problem);
    const venues = venuesOf(`${venue} ${specified}`);
    if (types?.includes(LOBBY_ROOM_TYPE) && !venues.includes('lobby')) venues.push('lobby');
    if (types?.some((t) => t !== LOBBY_ROOM_TYPE) && !venues.includes('room')) venues.unshift('room');
    out.push({
      ...base,
      ...(p1 !== null && p2 !== null ? { priceMode: 'dual' as const, priceCents: p1, price2Cents: p2 } : p1 !== null ? { priceMode: 'single' as const, priceCents: p1, price2Cents: null } : {}),
      section,
      code,
      durationMinutes: minutes,
      venues,
      ...(types && !problem ? { massageRoomTypes: types } : {}),
      gender,
      unit: '次',
      // 不预先截断：超过长度上限的由最后的共享校验报出是哪一行（不悄悄丢掉后半段）
      audience: oneLine(at(g, r, col('核心针对人群'))),
      content: at(g, r, col('服务操作内容')).trim(),
      highlight: oneLine(at(g, r, col('项目亮点'))),
    });
  }
  return out;
}

// ───────────────────────── 整份文件 ─────────────────────────

export interface ParsedPriceCatalog {
  entries: PriceCatalogEntry[];
  issues: PriceImportIssue[];
  notes: Record<string, string>;
}

/** 照表取读法：只认这几张表的名字（请求里的 sheet 由接口的枚举核对过，这里再写成固定分支，不按传进来的字符串取方法） */
function parserOf(sheet: PriceSheet): (g: Grid, ctx: Ctx) => PriceCatalogEntry[] {
  switch (sheet) {
    case 'store':
      return storeSheet;
    case 'entertainment':
      return entertainmentSheet;
    case 'massage':
      return massageSheet;
  }
}

/**
 * 几张表按工作表名认（名字前后的空格不管）；少了哪张报哪张。
 * only：只读这一张表（各模块单独的模板，店主 2026-11-24）——文件里只有这一张也行，工作表名对不上、但整份只有一张表的照样认。
 * 零点菜品（菜品 SKU 表第 3 批 3c）不在价目表里管：文件里有「零点菜品价格」这张表的整张跳过、提示一句（不挡导入）。
 * fileName：写进每条问题，报错指明文件、行号、字段与原因。
 */
export function parsePriceCatalog(book: XlsxWorkbook, opts: { only?: PriceSheet; fileName?: string } = {}): ParsedPriceCatalog {
  const issues: PriceImportIssue[] = [];
  const file = opts.fileName ? { file: opts.fileName } : {};
  /** label：问题里写的工作表名（照几张表的名字） */
  const ctxOf = (label?: string): Ctx => ({
    issues,
    error: (sheet, row, field, message) => issues.push({ ...file, sheet: label ?? PRICE_SHEET_NAMES[sheet], row, field, message, level: 'error' }),
    warn: (sheet, row, field, message) => issues.push({ ...file, sheet: label ?? PRICE_SHEET_NAMES[sheet], row, field, message, level: 'warning' }),
  });
  const ctx = ctxOf();
  /** 每一项读自哪张工作表（最后逐项校验时问题写到那张表、那一行） */
  const labelOf = new Map<PriceCatalogEntry, string>();
  const byName = new Map(book.sheets.map((s) => [s.name.trim(), s]));
  // 单独的模板：工作表名可能被改过（「Sheet1」），整份只有一张有内容的表时就认它
  if (opts.only && !byName.has(PRICE_SHEET_NAMES[opts.only])) {
    const filled = book.sheets.filter((s) => s.rows.size > 0);
    if (filled.length === 1) byName.set(PRICE_SHEET_NAMES[opts.only], filled[0]!);
  }
  const entries: PriceCatalogEntry[] = [];
  const read = (sheet: PriceSheet, ws: XlsxSheet, label?: string) => {
    const grid = gridOf(ws);
    // 行数先核对，再逐行读：原表最多一百多行，几千上万行的不像价目表，整份拒绝（不先建一大堆条目）
    if (grid.size > SHEET_ROWS_MAX) throw new PriceFileError(`「${ws.name}」有 ${grid.size} 行，超过 ${SHEET_ROWS_MAX} 行，不像价目表；请检查表格后再导入`);
    const got = parserOf(sheet)(grid, ctx);
    for (const e of got) {
      // 几张工作表接着排：排序号接在前面那张后面
      e.sortOrder = entries.length + 1;
      entries.push(e);
      labelOf.set(e, label ?? PRICE_SHEET_NAMES[sheet]);
    }
    if (entries.length > ENTRIES_MAX) throw new PriceFileError(`整份价目表认出了 ${entries.length} 项，超过 ${ENTRIES_MAX} 项，不像价目表；请检查表格后再导入`);
  };
  for (const sheet of opts.only ? [opts.only] : PRICE_SHEETS) {
    const ws = byName.get(PRICE_SHEET_NAMES[sheet]);
    if (ws) {
      read(sheet, ws);
      continue;
    }
    ctx.error(sheet, null, '工作表', opts.only ? `文件里没有「${PRICE_SHEET_NAMES[sheet]}」这张表` : `少了「${PRICE_SHEET_NAMES[sheet]}」这张表`);
  }
  // 以前的零点菜品那张表：整张不读，提示去菜品管理（不挡别的几张）
  if (!opts.only && byName.has(PRICE_DISH_SHEET_NAME))
    issues.push({ ...file, sheet: PRICE_DISH_SHEET_NAME, row: null, field: '工作表', message: `整张没有导入：${PRICE_DISH_MOVED_HINT}`, level: 'warning' });
  // 以前的房间价格那张表：整张不读，提示去「房间 → 价格表」（不挡别的几张）
  if (!opts.only && byName.has(PRICE_ROOM_SHEET_NAME))
    issues.push({ ...file, sheet: PRICE_ROOM_SHEET_NAME, row: null, field: '工作表', message: `整张没有导入：${PRICE_ROOM_MOVED_HINT}`, level: 'warning' });
  const at = (e: PriceCatalogEntry) => ctxOf(labelOf.get(e));
  // 一项的分档太多（一格里写了成百上千行）：报错，只留前面的档，后面的校验不再逐档展开
  for (const e of entries) {
    if (e.variants.length > PRICE_VARIANTS_MAX) {
      at(e).error(e.sheet, e.sourceRow, '收费参考', `「${e.name}」认出了 ${e.variants.length} 档价格，超过 ${PRICE_VARIANTS_MAX} 档，请核对这一格`);
      e.variants = e.variants.slice(0, PRICE_VARIANTS_MAX);
    }
  }
  // 最后用页面编辑的同一份校验逐项过一遍（分档时长 0 小时、价格形态与价格不一致……）：导入与编辑一个口径，
  // 导进来的每一项以后都能照常修改。这一行前面已经报过错的不再重复
  const reported = new Set(issues.filter((i) => i.level === 'error').map((i) => `${i.sheet}|${i.row}`));
  // 名称重复：每张表都用页面编辑的同一个查重键（同一张表、同一个板块、同一个分类里，不分大小写、不管空格），
  // 不然导得进、以后改任何一项都被「名称重复」挡住
  const firstRow = new Map<string, number | null>();
  for (const e of entries) {
    const where = `${labelOf.get(e) ?? PRICE_SHEET_NAMES[e.sheet]}|${e.sourceRow}`;
    const key = priceNameKey(e);
    if (e.active && firstRow.has(key)) {
      if (!reported.has(where)) at(e).error(e.sheet, e.sourceRow, '名称', `名称重复：「${e.name}」第 ${firstRow.get(key) ?? '?'} 行已经有了`);
      reported.add(where);
      continue;
    }
    if (e.active) firstRow.set(key, e.sourceRow);
    if (reported.has(where)) continue;
    for (const problem of priceEntryProblems(e)) at(e).error(e.sheet, e.sourceRow, e.name, problem);
  }
  const notes: Record<string, string> = {};
  const sv = opts.only ? undefined : byName.get(STORED_VALUE_SHEET_NAME);
  if (sv) {
    const grid = gridOf(sv);
    const text = rowsOf(grid)
      .flatMap((r) => [...(grid.get(r)?.values() ?? [])])
      .map(oneLine)
      .filter((t) => t && t !== STORED_VALUE_SHEET_NAME)
      .join('；');
    if (text) notes[STORED_VALUE_SHEET_NAME] = text.slice(0, 400);
  }
  return { entries, issues, notes };
}
