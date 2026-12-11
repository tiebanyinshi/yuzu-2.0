// 各模块单独的价目表模板与「按模板导出」（店主 2026-11-24《价目表模板替换与页面维护需求说明》）：
// 门店价格 / 娱乐价格 / 房间价格 / 零点菜品价格 / 按摩及助浴价格各一个文件，格式照店主从总表拆出来的五个表格
// （第 1 行门店名、表头、分类只在组首行写）。导出把页面上改过的价目按同一个格式写回去：导出的文件原样再导入，
// 条目不丢、不重复（tests/price-catalog-sheets.test.ts 逐项核对）。
// 写法与 parse.ts 的读法一一对应：「39/2h」「加钟/19.9」「399/2H起开」「超时199/H」「999封顶」「6小时：999」「S301-S339」……

import { DISH_SECTIONS, PRICE_SHEET_NAMES, STORED_VALUE_SHEET_NAME, type PriceCatalogEntry, type PriceSheet, type PriceVariant } from '@shared/price-catalog';
import type { WbCell, WbSheet } from '../../lib/xlsx';
import { STORE_LINKED_KIND_LABELS, type StoreLinkedRow } from '@shared/price-store-linked';
import { roomCodesNoFour } from './parse';

type Cell = WbCell | string | number | null;

/** 分 → 元（数字；19.9 写成 19.9，不写 19.90） */
const yuan = (cents: number) => cents / 100;
/** 分钟 → 「2H」「90min」 */
const dur = (minutes: number) => (minutes % 60 === 0 ? `${minutes / 60}H` : `${minutes}min`);
/** 一天里的分钟 → 「7:30」 */
const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

/** 房号清单 → 「S301-S339 Q301 Q305」：同一前缀、同样位数、连着的号写成一段 */
export function roomsText(list: readonly string[]): string {
  const parts: string[] = [];
  let run: { prefix: string; width: number; from: number; to: number } | null = null;
  const flush = () => {
    if (!run) return;
    const f = `${run.prefix}${String(run.from).padStart(run.width, '0')}`;
    parts.push(run.from === run.to ? f : `${f}-${run.prefix}${String(run.to).padStart(run.width, '0')}`);
    run = null;
  };
  for (const no of list) {
    const m = /^([A-Za-z]{1,2})(\d{2,4})$/.exec(no);
    if (!m) {
      flush();
      parts.push(no);
      continue;
    }
    const [, prefix, digits] = m as unknown as [string, string, string];
    const n = Number(digits);
    // 尾号 4 的单独写（店主 2026-12-11：房间价格的区间里尾号 4 一律不算，压进区间再导回就丢了；设备号照样认得单写的）
    if (n % 10 === 4) {
      flush();
      parts.push(no);
      continue;
    }
    if (run && run.prefix === prefix && run.width === digits.length && n === run.to + 1) run.to = n;
    else {
      flush();
      run = { prefix, width: digits.length, from: n, to: n };
    }
  }
  flush();
  return parts.join(' ');
}

const head = (cells: string[]) => ({ height: 22, cells: cells.map((v) => ({ v, style: 'optional' as const })) });
const banner = (v: string, span: number) => ({ height: 28, cells: [{ v, style: 'title' as const }, ...Array.from({ length: span - 1 }, () => null)] });
const row = (cells: Cell[]) => ({ cells: cells.map((c) => (c === '' ? null : c)) });
/**
 * 项目编码（2026-12-09《ERP 供应链模块优化》需求 11）：每张表最后一列，系统生成、导入时不读（编码按名称认，改了这一列也不作数）。
 * 导入模板里这一列留空
 */
const ITEM_CODE_HEAD = '项目编码（系统生成）';
const code = (e: PriceCatalogEntry) => e.itemCode ?? '';
const live = (entries: PriceCatalogEntry[], sheet: PriceSheet) => entries.filter((e) => e.sheet === sheet && e.active).sort((a, b) => a.sortOrder - b.sortOrder);

// ───────────────────────── 门店价格 ─────────────────────────

function storeRows(entries: PriceCatalogEntry[], linked: readonly StoreLinkedRow[] = []): Cell[][] {
  const out: Cell[][] = [];
  let last = '';
  for (const e of live(entries, 'store')) {
    const type = e.kind === 'ticket' ? '门票' : e.kind === 'night_ticket' ? '夜间票' : e.kind === 'meal_ticket' ? '餐票' : '服务费';
    // 类型只在组首行写（与门店的表格一样），导入时留空沿用上一行
    const t = type === last ? '' : type;
    last = type;
    if (e.kind === 'service_fee') {
      out.push([t, '服务费', `${(e.rateBp ?? 0) / 100}%`, e.note, '', code(e)]);
    } else if (e.kind === 'ticket') {
      // 是否含餐照备注认：备注与「含餐」对不上的补一句，导回来还是这个样子
      const saysMeal = /含/.test(e.note) && !/不含/.test(e.note);
      const note = e.includesMeal && !saysMeal ? `含餐；${e.note}` : !e.includesMeal && saysMeal ? `不含餐；${e.note}` : e.note;
      out.push([t, e.durationMinutes !== null ? dur(e.durationMinutes) : '', e.priceCents !== null ? yuan(e.priceCents) : '', note.replace(/；$/, ''), '', code(e)]);
    } else if (e.kind === 'night_ticket') {
      out.push([t, e.windowStart !== null && e.windowEnd !== null ? `${hm(e.windowStart)}-${hm(e.windowEnd)}` : '', e.priceCents !== null ? yuan(e.priceCents) : '', e.note, '', code(e)]);
    } else {
      out.push([t, e.name, e.priceCents !== null ? yuan(e.priceCents) : '', e.note, e.windowStart !== null && e.windowEnd !== null ? `${hm(e.windowStart)}--${hm(e.windowEnd)}` : '', code(e)]);
    }
  }
  // 门票、夜间票与餐价（PL4）：照门票页、餐段现在的写在后面（类型、名称、价格、说明、时间、编码）；再导入时类型是这三样的跳过、逐行提示
  for (const r of linked) {
    const type = r.kind === 'meal' ? '餐票' : STORE_LINKED_KIND_LABELS[r.kind];
    const t = type === last ? '' : type;
    last = type;
    out.push([t, r.name, r.price !== null ? yuan(r.price) : r.priceText, r.active ? r.detail : `已停用；${r.detail}`, r.time, r.code ?? '']);
  }
  return out;
}

// ───────────────────────── 娱乐价格 ─────────────────────────

/** 店主 2026-12-11 新模版：类型、数量、价格、备注、其他备注（设备号 / 房间号，「设备号：PS01-PS03 PS05-PS13」，导回去照样认） */
function entertainmentRows(entries: PriceCatalogEntry[]): Cell[][] {
  return live(entries, 'entertainment').map((e) => {
    const base = e.priceCents !== null ? yuan(e.priceCents) : '';
    const price = e.durationMinutes !== null && base !== '' ? `${base}/${dur(e.durationMinutes).toLowerCase()}` : base;
    const note = [e.note, e.extraPriceCents !== null ? `加钟/${yuan(e.extraPriceCents)}` : ''].filter(Boolean).join(' ');
    return [e.name, e.unitsCount ?? '', price, note, e.roomNumbers.length ? `设备号：${roomsText(e.roomNumbers)}` : '', code(e)];
  });
}

// ───────────────────────── 房间价格 ─────────────────────────

/** 新版式（店主 2026-12-11「房间价格新模版按我这个来」，与房型台账同一个版式）的表头；最后多一列项目编码（系统生成，导入时不读） */
export const ROOM_SHEET_HEAD = ['房型', '总数', '收费参考', '费用备注', '区域', 'CRM模块', '房间备注', '其他备注'];

/** 房间备注：导入时的原文还对得上房号的照原样写（几人间、按楼层写的都在里面），页面上改过房号的按房号重写 */
function roomNoteOf(e: PriceCatalogEntry): string {
  const note = e.roomNote ?? '';
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
  return note && same([...new Set(roomCodesNoFour(note))], e.roomNumbers) ? note : roomsText(e.roomNumbers);
}

/** 一项房型 → 表里的几行：[房型, 总数, 收费参考, 费用备注, 区域, CRM模块, 房间备注, 其他备注, 项目编码] */
function roomEntryRows(e: PriceCatalogEntry): Cell[][] {
  const units = e.unitsCount !== null ? `${e.unitsCount}间` : '';
  const y = (c: number | null) => (c === null ? '' : String(yuan(c)));
  const area = e.roomArea ?? '';
  // CRM模块：导入时写了的照写，没写的空着（再导入也是空、不改房型的板块）
  const module = e.roomModule ?? '';
  if (/轰趴/.test(e.name)) {
    // 一个面积一行：6 / 12 小时与包天的价、面积（房号）几人位
    const groups = new Map<string, PriceVariant[]>();
    for (const v of e.variants) {
      const size = /^(\d+)平 /.exec(v.label)?.[1] ?? '';
      groups.set(size, [...(groups.get(size) ?? []), v]);
    }
    return [...groups].map(([size, vs], i) => {
      const prices = vs.map((v) => (v.minutes === null ? `包天：${y(v.priceCents)}` : `${v.minutes / 60}小时：${y(v.priceCents)}`)).join('\n');
      const seats = vs.find((v) => v.seats)?.seats;
      const rooms = roomsText(vs.find((v) => v.roomNumbers?.length)?.roomNumbers ?? []);
      const desc = [size ? `${size}平${rooms ? `（${rooms})` : ''}` : rooms, seats ? `${seats}人位` : ''].filter(Boolean).join(' ');
      return [e.name, i === 0 ? units : '', prices, '', i === 0 ? area : '', module, desc, i === 0 ? e.note : '', i === 0 ? code(e) : ''];
    });
  }
  if (/餐饮包房/.test(e.name)) {
    const lines = [
      ...e.variants.filter((v) => v.unit === '位').map((v) => `${y(v.priceCents)}元/位`),
      // 低消照导入时记下的原话（「低销：6888元起」）；页面上改了价的用新价
      ...e.variants.filter((v) => v.label === '低消').map((v) => (v.note && v.note.includes(String(y(v.priceCents))) ? v.note : `低消：${y(v.priceCents)}元起`)),
      ...(e.extraPriceCents !== null ? [`超出按照${y(e.extraPriceCents)}元/小时收费。`] : []),
    ];
    return [[e.name, units, lines.join('\n'), '', area, module, roomNoteOf(e), e.note, code(e)]];
  }
  if (/客房/.test(e.name)) {
    const nights = e.variants.filter((v) => v.unit === '晚').map((v) => `${v.label.replace(/\s*过夜$/, '')} ${y(v.priceCents)}/晚`.trim());
    const hours = e.variants.filter((v) => v.unit !== '晚' && v.minutes !== null).map((v) => `${y(v.priceCents)}/${v.minutes! / 60}小时`);
    return [[e.name, units, nights.join('\n'), hours.join('\n'), area, module, roomNoteOf(e), e.note, code(e)]];
  }
  // 没有价格的（休息大厅「不收费」）写回「不收费」，再导入照样认
  const start = e.priceCents === null ? '不收费' : e.durationMinutes !== null ? `${y(e.priceCents)}/${dur(e.durationMinutes)}起开` : y(e.priceCents);
  const rule = [
    e.extraPriceCents !== null && e.extraMinutes ? `超时${y(e.extraPriceCents)}/${e.extraMinutes === 60 ? '' : e.extraMinutes / 60}H` : '',
    ...e.variants.filter((v) => v.minutes !== null).map((v) => `${y(v.priceCents)}/${v.minutes! / 60}H`),
    e.capCents !== null ? `${y(e.capCents)}封顶` : '',
  ].filter(Boolean);
  return [[e.name, units, start, rule.join('\n'), area, module, roomNoteOf(e), e.note, code(e)]];
}

const roomRows = (entries: PriceCatalogEntry[]) => live(entries, 'room').flatMap(roomEntryRows);

// ───────────────────────── 零点菜品价格 ─────────────────────────

const DISH_TITLES: Record<(typeof DISH_SECTIONS)[number], string> = {
  '2楼零点': '2楼餐厅零点菜品',
  早餐: '早餐自助零点菜品',
  午餐: '午餐自助零点菜品',
  晚餐: '晚餐自助零点菜品',
};
const DISH_HEAD = ['序号', '菜品分类', '菜品名称', '售价', '单位', ITEM_CODE_HEAD];

function dishSheet(entries: PriceCatalogEntry[], withEmpty: boolean): Pick<WbSheet, 'rows' | 'merges'> {
  const rows: WbSheet['rows'] = [];
  const merges: string[] = [];
  const dishes = live(entries, 'dish');
  for (const section of DISH_SECTIONS) {
    const mine = dishes.filter((d) => d.section === section);
    if (!mine.length && !withEmpty) continue;
    rows.push(banner(DISH_TITLES[section], 6));
    merges.push(`A${rows.length}:F${rows.length}`);
    rows.push(head(DISH_HEAD));
    let last = '';
    for (const d of mine) {
      // 有英文的照品牌部的表写成一格「中文 换行 英文」，导回来分得开（图片导不出来，导回来没图的行不动原来的图）
      const bi = (zh: string, en: string | undefined) => (en ? `${zh}\n${en}` : zh);
      rows.push(row([d.code, d.category === last ? '' : bi(d.category, d.categoryEn), bi(d.name, d.nameEn), d.priceCents !== null ? yuan(d.priceCents) : '', d.unit, code(d)]));
      last = d.category;
    }
    if (!mine.length) rows.push({ cells: [] });
  }
  return { rows, merges };
}

// ───────────────────────── 按摩及助浴价格 ─────────────────────────

const MASSAGE_HEAD = ['板块分类', '编号', '项目名称', '类型', '时长', '专业价', '资深价', '核心针对人群', '服务操作内容', '项目亮点', ITEM_CODE_HEAD];
const VENUE_TEXT = { room: '房间', lobby: '大堂', bath: '浴区' } as const;

function massageRows(entries: PriceCatalogEntry[]): Cell[][] {
  let last = '';
  return live(entries, 'massage').map((e) => {
    const section = e.section === last ? '' : e.section;
    last = e.section;
    // 「资深价」一列：双价写资深价；只有专业价的写适用性别（助浴「女」「男/女」，名称带「女宾」的不用写）
    const second =
      e.priceMode === 'dual' && e.price2Cents !== null
        ? yuan(e.price2Cents)
        : e.gender === 'any'
          ? '男/女'
          : e.gender === 'female' && !/女宾/.test(e.name)
            ? '女'
            : e.gender === 'male' && !/男宾/.test(e.name)
              ? '男'
              : '';
    return [
      section,
      e.code,
      e.name,
      e.venues.map((v) => VENUE_TEXT[v]).join('/'),
      e.durationMinutes !== null ? `${e.durationMinutes}min` : '',
      e.priceCents !== null ? yuan(e.priceCents) : '',
      second,
      e.audience,
      e.content,
      e.highlight,
      code(e),
    ];
  });
}

// ───────────────────────── 一张表 ─────────────────────────

/** 一张表的工作表：entries 为空就是导入模板（表头照门店的表格、数据留空） */
export function priceSheet(sheet: PriceSheet, entries: PriceCatalogEntry[], storeName: string, linked: readonly StoreLinkedRow[] = []): WbSheet {
  const name = PRICE_SHEET_NAMES[sheet];
  const title = storeName || name;
  if (sheet === 'store') {
    return {
      name,
      widths: [10, 16, 10, 24, 28, 12],
      rows: [banner(title, 6), head(['类型', '项目', '价格', '备注', '时间', ITEM_CODE_HEAD]), ...storeRows(entries, linked).map(row)],
      merges: ['A1:F1'],
    };
  }
  if (sheet === 'entertainment') {
    return {
      name,
      widths: [14, 8, 12, 18, 48, 12],
      rows: [banner(title, 6), head(['类型', '数量', '价格', '备注', '其他备注', ITEM_CODE_HEAD]), ...entertainmentRows(entries).map(row)],
      merges: ['A1:F1'],
    };
  }
  if (sheet === 'room') {
    return { name, widths: [12, 8, 26, 20, 10, 10, 40, 30, 12], rows: [head([...ROOM_SHEET_HEAD, ITEM_CODE_HEAD]), ...roomRows(entries).map(row)] };
  }
  if (sheet === 'dish') {
    return { name, widths: [6, 12, 30, 8, 6, 12], ...dishSheet(entries, entries.length === 0) };
  }
  return { name, widths: [10, 6, 22, 10, 8, 8, 8, 30, 30, 30, 12], rows: [head(MASSAGE_HEAD), ...massageRows(entries).map(row)] };
}

/** 整份（五张表 + 储值政策那一句）：与六张表的总模板同一个格式 */
export function priceSheets(entries: PriceCatalogEntry[], storeName: string, notes: Record<string, string>, linked: readonly StoreLinkedRow[] = []): WbSheet[] {
  const sheets: WbSheet[] = (['store', 'entertainment', 'room', 'dish', 'massage'] as const).map((s) => priceSheet(s, entries, storeName, s === 'store' ? linked : []));
  sheets.push({ name: STORED_VALUE_SHEET_NAME, widths: [40], rows: [banner(STORED_VALUE_SHEET_NAME, 1), ...(notes[STORED_VALUE_SHEET_NAME] ? [row([notes[STORED_VALUE_SHEET_NAME]])] : [])] });
  sheets[0]!.active = true;
  return sheets;
}
