// 价目表的导入模板与「按模板导出」：整份、各张表都照店主 2026-12-13 给的《价目表 1119》的版式（TZ1，docs/PRICE_CATALOG.md 第 15 节）——
// 门店价格、娱乐价格第 1 行门店名；娱乐四列；房间价格没有标题行、表头「房型 总数 收费参考 （空） 备注 （空）」；零点菜品 3c 起不在里面；
// 按摩及助浴原十二列后加支持房型；分类只在组首行写。模板就是这几张表的表头、数据留空；导出多一列「项目编码（系统生成）」，
// 把页面上改过的价目按同一个格式写回去：导出的文件原样再导入，条目不丢、不重复（tests/price-catalog-sheets.test.ts 逐项核对）。
// 写法与 parse.ts 的读法一一对应：「39/2h」「加钟/19.9」「399/2H起开」「超时199/H」「999封顶」「6小时：999」「S301-S339」……

import { massageTypeLabel } from '@shared/massage-rooms';
import { PRICE_SHEETS, PRICE_SHEET_NAMES, STORED_VALUE_SHEET_NAME, type PriceCatalogEntry, type PriceSheet } from '@shared/price-catalog';
import type { WbCell, WbSheet } from '../../lib/xlsx';
import { STORE_LINKED_KIND_LABELS, type StoreLinkedRow } from '@shared/price-store-linked';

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

/**
 * 《价目表 1119》的四列：类型、数量、价格、备注。以前导入时记下的设备号写在备注最后（「设备号：PS01-PS03 PS05-PS13」），
 * 导回去照样认（parse.ts 的 deviceCodesOf）；台位不再按它建（TZ2），在「房间 → 导入导出」导入《台位与价格》
 */
function entertainmentRows(entries: PriceCatalogEntry[]): Cell[][] {
  return live(entries, 'entertainment').map((e) => {
    const base = e.priceCents !== null ? yuan(e.priceCents) : '';
    const price = e.durationMinutes !== null && base !== '' ? `${base}/${dur(e.durationMinutes).toLowerCase()}` : base;
    const note = [e.note, e.extraPriceCents !== null ? `加钟/${yuan(e.extraPriceCents)}` : '', e.roomNumbers.length ? `设备号：${roomsText(e.roomNumbers)}` : ''].filter(Boolean).join(' ');
    return [e.name, e.unitsCount ?? '', price, note, code(e)];
  });
}

// ───────────────────────── 房间价格（2026-12-19 已整合到「CRM 设置 → 房间 → 价格表」，不再导出） ─────────────────────────

// ───────────────────────── 按摩及助浴价格 ─────────────────────────

/** 《价目表 1119》十二列：核心定位、思路系统不存（导入不读），导出空着 */
const MASSAGE_HEAD = ['板块分类', '编号', '项目名称', '类型', '时长', '专业价', '资深价', '核心针对人群', '服务操作内容', '项目亮点', '核心定位', '思路', '支持房型'];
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
      '',
      '',
      e.massageRoomTypes?.map(massageTypeLabel).join('、') ?? '',
      code(e),
    ];
  });
}

// ───────────────────────── 一张表 ─────────────────────────

/**
 * 一张表的工作表。template：导入模板——照《价目表 1119》的表头、数据留空、不要项目编码一列（TZ1）；
 * 否则是「按模板导出」：同一个版式，每行最后多一列项目编码
 */
export function priceSheet(sheet: PriceSheet, entries: PriceCatalogEntry[], storeName: string, linked: readonly StoreLinkedRow[] = [], template = false): WbSheet {
  const name = PRICE_SHEET_NAMES[sheet];
  const title = storeName || name;
  /** 模板去掉最后一列（项目编码） */
  const cut = (cells: Cell[]) => (template ? cells.slice(0, -1) : cells);
  const withCode = (h: string[]) => (template ? h : [...h, ITEM_CODE_HEAD]);
  const colEnd = (n: number) => String.fromCharCode(64 + n);
  if (sheet === 'store') {
    const h = withCode(['类型', '项目', '价格', '备注', '时间']);
    return {
      name,
      widths: [10, 16, 10, 24, 28, 12],
      rows: [banner(title, h.length), head(h), ...storeRows(entries, linked).map((r) => row(cut(r)))],
      merges: [`A1:${colEnd(h.length)}1`],
    };
  }
  if (sheet === 'entertainment') {
    const h = withCode(['类型', '数量', '价格', '备注']);
    return {
      name,
      widths: [14, 8, 12, 40, 12],
      rows: [banner(title, h.length), head(h), ...entertainmentRows(entries).map((r) => row(cut(r)))],
      merges: [`A1:${colEnd(h.length)}1`],
    };
  }
  return { name, widths: [10, 6, 22, 10, 8, 8, 8, 30, 30, 30, 16, 20, 30, 12], rows: [head(withCode(MASSAGE_HEAD)), ...massageRows(entries).map((r) => row(cut(r)))] };
}

/** 整份（几张表 + 储值政策那一句），与《价目表 1119》同一个格式；template 见 priceSheet */
export function priceSheets(entries: PriceCatalogEntry[], storeName: string, notes: Record<string, string>, linked: readonly StoreLinkedRow[] = [], template = false): WbSheet[] {
  const sheets: WbSheet[] = PRICE_SHEETS.map((s) => priceSheet(s, entries, storeName, s === 'store' ? linked : [], template));
  sheets.push({ name: STORED_VALUE_SHEET_NAME, widths: [40], rows: [banner(STORED_VALUE_SHEET_NAME, 1), ...(notes[STORED_VALUE_SHEET_NAME] ? [row([notes[STORED_VALUE_SHEET_NAME]])] : [])] });
  sheets[0]!.active = true;
  return sheets;
}
