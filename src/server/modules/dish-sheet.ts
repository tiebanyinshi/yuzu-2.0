// 菜品 SKU 表第 1 批（店主 2026-12-14《菜品SKU-模版》，docs/DISH_SKU_MATRIX.md 第 2–4、8 节，docs/PENDING_DECISIONS.md SM1–SM27）：
// 菜品管理里导出、上传一张表，一道菜 = 一行（SKU 编码、菜名、分类、出餐时间、出餐位置、厨房档口、售价）。
//
//   · 导出：把现在散在各处的设置换算进表（第 8 节）——出餐时间看售卖餐段（只设了自定钟点的按重叠的餐段勾，列进「算不出来」）；
//     出餐位置 = 这道菜限定的分区 ∩「分类在哪能点」里能点的，「其他包房」= 房态点单能点的（SM27：叫「其他包房」的分区合成这一列）；
//     档口1 = 菜自己配的档口（第 3 批起没有分组默认档口，SM8），档口2、3 = 同时出单档口；售价 = 默认档的价（几档不一样的列进「算不出来」）。
//     只导在售的菜：表就是在卖的菜单（下架的、导入的草稿不在表里）；
//   · 上传：先核对、列变更清单（只读），有一处问题整份不生效；确认后一次生效（新增、修改、表里没有的停售、重新上架，SM21），
//     留一份上传前的样子，能整份退回上一份（SM9）；
//   · 第 2 批（SM28「更新版本就换」）：出餐位置（含「其他包房」）写进每道菜自己的出餐位置（dish-locations.ts），点单按它核对。
//     应用启动时 ensureDishLocations 换算一次：按当时实际生效的「分类在哪能点」×「能点的分区」×「房态点单能点的分类」算出每道菜的位置，
//     与默认不一样的才存（换算前后点单结果不变）；还没换算的门店第一次上传时先换算。
//   · 和「已删除的菜」重名（LS18，店主 2026-12-16「我不想跳出去处理」）：表里写了它的编码或菜名的就地恢复再按表改；
//     升级 763 清理掉的菜（LS17）不占名字、编码当新菜；和别的收银项目重名的预览就报（生效时不会再被「价目里已经有了」拒绝）；
//     表里给现有的菜改名也一样不能和别的菜、已删除的菜、别的收银项目重名（#698，同菜品管理里改名）。
//   · 此刻的样子（档口、分区、每道菜按表的写法换算好）在 dish-sheet-state.ts 读。
//
// 加锁（docs/LOCKING.md「菜品管理」）：操作编号 →「菜品维护」咨询锁（runDishOp）→ 菜品行（id 升序）→
// 规则锁（小分类名单）→ 门店的「分区」锁（限定分区）→ 菜品草稿那一行设置（最后）；锁住以后按同一份代码重算，摘要对不上 IMPORT_CHANGED。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  DINING_OUTLET_KEYS,
  DINING_OUTLET_LABELS,
  MAX_DINING_GROUP_NAME,
  MAX_DINING_GROUPS,
  outletDef,
  slotKey,
  slotOrder,
  type DiningOutlet,
  type DiningRules,
  type DiningSlot,
} from '@shared/dining';
import { MEAL_PERIOD_KEYS, type MealPeriodKey } from '@shared/dining-meals';
import { parsePrintStationsCell } from '@shared/dish-print-stations';
import {
  DISH_SHEET_FILE,
  DISH_SHEET_HEAD,
  DISH_SHEET_MEALS,
  DISH_SHEET_NAME,
  DISH_SHEET_NOTES_NAME,
  DISH_SHEET_ROOMS,
  DISH_SHEET_STATIONS,
  DISH_SHEET_WATER,
  DISH_SHEET_WATER_FILE,
  MAX_DISH_SHEET_FIXES,
  MAX_DISH_SHEET_PRICE,
  MAX_DISH_SHEET_ROWS,
  coStationsText,
  isBlankCell,
  isCheckedCell,
  locationsText,
  mealsText,
  parseSheetPriceCell,
  priceCellText,
  type DishSheetApplyResult,
  type DishSheetChange,
  type DishSheetChangeKind,
  type DishSheetField,
  type DishSheetFix,
  type DishSheetIssue,
  type DishSheetPreview,
  type DishSheetRow,
  type DishSheetUpload,
  mergeGroups,
  NEW_DISH_CATEGORY,
  DISH_GROUP_BAD,
} from '@shared/dish-sheet';
import { DISH_DRAFT_PRICE, DISH_OUTLET_PERMISSIONS, DISH_PRICE_PERMISSION, DISH_PRICE_TIER, keptDishPrice, MAX_DISH_NAME } from '@shared/dishes';
import { mergeWater, parseWaterChoices, waterTextOf, type WaterChoice, type WaterField } from '@shared/water-drinks';
import { can } from '@shared/permissions';
import { defaultRooms, defaultZoneAllowed, type DishLocation } from '@shared/dish-locations';
import type { Db, Sql, Tx } from '../db';
import { guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { lockSettings } from '../lib/rule-settings';
import { readSheet } from '../lib/sheet-read';
import { currentStoreId, forEachStore } from '../lib/store-context';
import { settingRow, upsertSetting } from '../lib/store-settings';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';
import { buildWorkbook, colName, type WbCell, type WbSheet } from '../lib/xlsx';
import { materializeGroupStations } from './dining-v8224';
import { lockZones } from './dining-zones';
import { writeDishDrafts } from './dish-drafts';
import { loadDishLocations, saveDishLocations, writeDishLocations } from './dish-locations';
import { writePrintStations } from './dish-print-stations';
import { writeSalePeriods } from './dish-sale-fields';
import { assertOutlet, changeDishPriceTx, createDishTx, lockDishLedger, lockItems, replaceDishMethodsTx, runDishOp, setDishActiveTx, type MethodSet } from './dishes';
import { syncProductLibrary } from './product-library';
import { loadSheetState, type DishNow, type SheetState } from './dish-sheet-state';

/** 表里一行的样子（现在的设置） */
function rowOf(s: SheetState, d: DishNow, row: number): DishSheetRow {
  const station = s.stations.find((x) => x.id === d.stationId);
  return {
    row,
    code: d.code,
    itemId: d.id,
    name: d.name,
    group: d.slot.group,
    meals: d.meals,
    zones: s.zones.filter((z) => d.zoneIds.includes(z.id)).map((z) => z.name),
    rooms: d.rooms,
    station: station?.name ?? '',
    coStations: d.coStations.map((c) => ({ name: c.name, task: c.task })),
    price: d.price,
    // 水吧饮品的温度、糖度（别处的菜没有这两格）
    ...(d.slot.outlet === 'water' ? waterTextOf(d.methods.options, d.methods.groups) : {}),
  };
}

/** 新菜的价目分类（券的适用范围、部门营业额按它）：按出品口给（SM12），点单分类另存在 dining_group */

const outletIndex = (o: DiningOutlet) => DINING_OUTLET_KEYS.indexOf(o);

/** 表里的先后：哪一处、点单分类在名单里的先后、点单页的先后（排过的在前） */
function sheetOrder(s: SheetState, list: DishNow[]): DishNow[] {
  return [...list].sort(
    (a, b) =>
      outletIndex(a.slot.outlet) - outletIndex(b.slot.outlet) ||
      slotOrder(a.slot, s.outlets) - slotOrder(b.slot, s.outlets) ||
      (a.dishSort ?? Number.MAX_SAFE_INTEGER) - (b.dishSort ?? Number.MAX_SAFE_INTEGER) ||
      a.id - b.id,
  );
}

/** 在售的菜，按表里的先后（导出、留底用）；outlets 给了只要这几处的 */
function sheetRowsNow(s: SheetState, outlets?: readonly DiningOutlet[]): DishSheetRow[] {
  const list = sheetOrder(
    s,
    s.dishes.filter((d) => d.active && (!outlets || outlets.includes(d.slot.outlet))),
  );
  return list.map((d, i) => rowOf(s, d, i + 3));
}

/**
 * 电子菜单第 E2 批（菜单一键导入、待上平板，docs/EMENU_MENUS.md 第 6 节）：此刻表里的行（照表的先后，只有在售的菜）
 * 与表里的出餐位置列（在用的分区，不含「其他包房」那一个）。只读，菜单那边不另存一份位置与时间。
 */
export async function dishSheetRowsNow(db: Db): Promise<{ rows: DishSheetRow[]; zones: { id: number; name: string; buffet: boolean }[] }> {
  const s = await loadSheetState(db);
  return { rows: sheetRowsNow(s), zones: s.zones.map((z) => ({ id: z.id, name: z.name, buffet: z.buffet })) };
}

// ───────────────────────── 导出 ─────────────────────────

const EXPORT_STAMP = '导出时间（上传时核对用，不要改）';

/**
 * 导出菜品表。outlet 给了只导这一处的菜（「水吧饮品表」：只有水吧的饮品，上传只改水吧，SM21）；表头照旧是整张表的列，
 * 最后两列是水吧饮品的温度、糖度（店主 2026-12-15，docs/WATER_DRINKS.md）
 */
export async function dishSheetXlsx(db: Db, opts: { outlet?: DiningOutlet } = {}): Promise<{ buffer: Buffer; fileName: string; count: number }> {
  const s = await loadSheetState(db);
  const rows = sheetRowsNow(s, opts.outlet ? [opts.outlet] : undefined);
  const locations = [...s.zones.map((z) => z.name), DISH_SHEET_ROOMS];
  const head = [
    DISH_SHEET_HEAD.code,
    DISH_SHEET_HEAD.name,
    DISH_SHEET_HEAD.group,
    ...DISH_SHEET_MEALS.map((m) => m.label),
    ...locations,
    ...DISH_SHEET_STATIONS,
    DISH_SHEET_HEAD.price,
    ...DISH_SHEET_WATER.map((w) => w.head),
  ];
  const mealsAt = 3;
  const locAt = mealsAt + DISH_SHEET_MEALS.length;
  const stAt = locAt + locations.length;
  const priceAt = stAt + DISH_SHEET_STATIONS.length;
  const waterAt = priceAt + 1;
  const groupRow: WbCell[] = head.map(() => ({ v: null, style: 'banner' }));
  groupRow[0] = { v: 'SKU 信息', style: 'banner' };
  groupRow[mealsAt] = { v: '出餐时间（多选）', style: 'banner' };
  groupRow[locAt] = { v: '出餐位置（多选）', style: 'banner' };
  groupRow[stAt] = { v: '厨房档口', style: 'banner' };
  groupRow[priceAt] = { v: '价格', style: 'banner' };
  groupRow[waterAt] = { v: '水吧饮品（只填水吧的，「/」隔开）', style: 'banner' };
  const tick = (on: boolean): WbCell => ({ v: on ? '√' : null, style: 'body' });
  const dishes = new Map(s.dishes.map((d) => [d.id, d]));
  const body = rows.map((r) => ({
    cells: [
      { v: r.code, style: 'body' as const },
      { v: r.name, style: 'body' as const },
      { v: r.group, style: 'body' as const },
      ...DISH_SHEET_MEALS.map((m) => tick(r.meals.includes(m.key))),
      ...s.zones.map((z) => tick(r.zones.includes(z.name))),
      tick(r.rooms),
      { v: r.station, style: 'body' as const },
      ...[0, 1].map((i) => {
        const c = r.coStations[i];
        return { v: c ? (c.task ? `${c.name}（${c.task}）` : c.name) : null, style: 'body' as const };
      }),
      { v: r.price === null ? null : r.price / 100, style: 'body' as const },
      ...DISH_SHEET_WATER.map((w) => ({ v: r[w.key] || null, style: 'body' as const })),
    ],
  }));
  const last = Math.max(rows.length + 2, 3) + 300;
  const range = (from: number, to: number) => `${colName(from)}3:${colName(to)}${last}`;
  const stationNames = s.stations.filter((x) => x.active).map((x) => x.name);
  const main: WbSheet = {
    name: DISH_SHEET_NAME,
    widths: head.map((h, i) => (i === 1 ? 22 : i === 0 ? 11 : i >= waterAt ? 30 : i >= stAt && i < priceAt ? 14 : Math.max(6, Math.min(12, h.length * 2 + 2)))),
    rows: [{ cells: groupRow }, { cells: head.map((h) => ({ v: h, style: 'required' as const })) }, ...body],
    merges: [
      `A1:C1`,
      `${colName(mealsAt)}1:${colName(locAt - 1)}1`,
      `${colName(locAt)}1:${colName(stAt - 1)}1`,
      `${colName(stAt)}1:${colName(priceAt - 1)}1`,
      `${colName(waterAt)}1:${colName(waterAt + DISH_SHEET_WATER.length - 1)}1`,
    ],
    freezeRows: 2,
    validations: [
      { sqref: range(mealsAt, stAt - 1), list: ['√'], promptTitle: '勾选', prompt: '勾了写「√」，不勾空着' },
      ...(stationNames.length ? [{ sqref: range(stAt, stAt), list: { name: 'opt_station' }, promptTitle: '档口1', prompt: '主档口，必填；档口2、档口3 是同时出单档口，可写「面点（饼）」' }] : []),
      {
        sqref: range(waterAt, waterAt + DISH_SHEET_WATER.length - 1),
        promptTitle: '温度、糖度',
        prompt: '只填水吧的饮品：几种用「/」隔开，第一个是默认，如「正常冰/少冰/去冰」；要加价写「热+2」；空着 = 不设',
      },
    ],
    active: true,
  };
  const notesRows: WbSheet['rows'] = [
    { cells: [{ v: '菜品 SKU 表怎么填', style: 'title' }] },
    { cells: ['一道菜一行。SKU 编码别改：新菜空着，上传后发号；表里没有的菜上传后停售（只看表里出现的那几处：餐厅 / 水吧 / 果吧）'] },
    { cells: ['出餐时间、出餐位置：勾了写「√」，至少各勾一个；四个时间都勾 = 全天。自助位置勾了的菜免费，没勾的不能点'] },
    { cells: [`「${DISH_SHEET_ROOMS}」= 房态中心的房间（康美房、休息房、客房）用房态点单点${s.roomsZone ? `；分区「${DISH_SHEET_ROOMS}」的桌也按这一列` : ''}`] },
    { cells: ['档口1 必填（主档口，出单、沽清、扣料算它）；档口2、档口3 同时出一张单，括号里写这边做什么，如「面点（饼）」'] },
    { cells: ['分类 = 点单页的分类（最多 8 个字，不带空格、冒号）；果吧不分类，空着。售价写元，最多两位小数；新菜空着先记成草稿，补了价才能上架'] },
    {
      cells: [
        '温度、糖度只填水吧的饮品：几种用「/」隔开，如「正常冰/少冰/少少冰/去冰」「冰沙」「冷/热」「正常糖/少糖/无糖」；第一个是点单时默认选的；要加价写「热+2」；空着 = 这杯不选这一项。别处的菜空着',
      ],
    },
    ...(opts.outlet
      ? [{ cells: [`这一份只有${DINING_OUTLET_LABELS[opts.outlet]}的菜：上传只改${DINING_OUTLET_LABELS[opts.outlet]}，表里没有的${DINING_OUTLET_LABELS[opts.outlet]}的菜停售；别处的菜一道不动`] }]
      : []),
    {
      cells: [
        { v: EXPORT_STAMP, style: 'note' },
        { v: new Date().toISOString(), style: 'note' },
      ],
    },
    { cells: [] },
    {
      cells: [
        { v: '档口名单（档口1–3 只能填这些）', style: 'title' },
        { v: '属于哪一处', style: 'title' },
      ],
    },
    ...s.stations.filter((x) => x.active).map((x) => ({ cells: [x.name, DINING_OUTLET_LABELS[x.outlet]] as (string | null)[] })),
  ];
  const stationStart = 11 + (opts.outlet ? 1 : 0);
  const pending = rows.flatMap((r) => (dishes.get(r.itemId!)?.notes ?? []).map((n) => ({ r, n })));
  if (pending.length) {
    notesRows.push({ cells: [] }, { cells: [{ v: '换算时要看一眼的（不改这几格，上传后照旧）', style: 'title' }] });
    for (const p of pending) notesRows.push({ cells: [`第 ${p.r.row} 行 ${p.r.name}`, p.n] });
  }
  const notes: WbSheet = { name: DISH_SHEET_NOTES_NAME, widths: [40, 70], rows: notesRows };
  const names = stationNames.length ? [{ name: 'opt_station', sheet: DISH_SHEET_NOTES_NAME, range: `$A$${stationStart}:$A$${stationStart + stationNames.length - 1}` }] : [];
  return { buffer: buildWorkbook([main, notes], names), fileName: opts.outlet === 'water' ? DISH_SHEET_WATER_FILE : DISH_SHEET_FILE, count: rows.length };
}

// ───────────────────────── 读表 ─────────────────────────

/** 弹窗里就地改的一行（SM43，`DishSheetFix`） */
const FixSchema = z.object({
  row: z.number().int().min(1).max(100_000),
  skip: z.boolean().optional(),
  code: z.string().max(40).optional(),
  name: z.string().max(200).optional(),
  group: z.string().max(40).optional(),
  meals: z.array(z.enum(MEAL_PERIOD_KEYS)).max(MEAL_PERIOD_KEYS.length).optional(),
  zones: z.array(z.string().max(40)).max(40).optional(),
  rooms: z.boolean().optional(),
  station: z.string().max(40).optional(),
  co: z
    .array(z.object({ name: z.string().trim().max(40), task: z.string().trim().max(20).default('') }))
    .max(DISH_SHEET_STATIONS.length - 1)
    .optional(),
  price: z.string().max(40).optional(),
  temp: z.string().max(400).optional(),
  sugar: z.string().max(400).optional(),
});

const fileFields = {
  fileName: z.string().trim().max(120).default(''),
  csv: z.string().max(2_000_000, '文件太大').optional(),
  xlsxBase64: z.string().max(1_400_000, '文件太大，请删掉没用的行再传').optional(),
};
const PreviewInput = z
  .object({
    ...fileFields,
    /** 弹窗里就地改的行、点了「留着在售」的菜（SM43） */
    fixes: z.array(FixSchema).max(MAX_DISH_SHEET_FIXES, `一次最多在这里改 ${MAX_DISH_SHEET_FIXES} 行`).default([]),
    keep: z.array(z.number().int().positive()).max(MAX_DISH_SHEET_ROWS).default([]),
  })
  .refine((f) => (f.csv === undefined) !== (f.xlsxBase64 === undefined), '请选一个文件');

interface ParsedSheet {
  rows: DishSheetRow[];
  issues: DishSheetIssue[];
  /** 表头里的出餐位置（不含「其他包房」） */
  zoneColumns: string[];
  exportedAt: string | null;
}

function parseUpload(f: z.output<typeof PreviewInput>, s: SheetState): ParsedSheet {
  let exportedAt: string | null = null;
  const sheet = readSheet(f, {
    sheetName: DISH_SHEET_NAME,
    anySheet: true,
    findHeader: (cells) => cells.includes(DISH_SHEET_HEAD.code) && cells.includes(DISH_SHEET_HEAD.name),
    xlsxLimits: { maxRow: MAX_DISH_SHEET_ROWS + 20, maxCols: 80, maxSheets: 4 },
    onWorkbook: (book) => {
      const ws = book.sheets.find((x) => x.name.trim() === DISH_SHEET_NOTES_NAME);
      for (const line of ws?.rows.values() ?? []) {
        if ((line.get(0)?.value ?? '').trim() === EXPORT_STAMP) exportedAt = (line.get(1)?.value ?? '').trim() || null;
      }
    },
  });
  const issues: DishSheetIssue[] = [];
  const header = sheet.header.map((h) => h.replace(/\s+/g, ''));
  const at = (name: string) => header.indexOf(name.replace(/\s+/g, ''));
  const priceCol = header.findIndex((h) => h === DISH_SHEET_HEAD.price || h === '售价' || h === '售价（元）');
  const must = [
    [DISH_SHEET_HEAD.code, at(DISH_SHEET_HEAD.code)],
    [DISH_SHEET_HEAD.name, at(DISH_SHEET_HEAD.name)],
    [DISH_SHEET_HEAD.group, at(DISH_SHEET_HEAD.group)],
    ...DISH_SHEET_MEALS.map((m) => [m.label, at(m.label)] as const),
    [DISH_SHEET_ROOMS, at(DISH_SHEET_ROOMS)],
    ...DISH_SHEET_STATIONS.map((x) => [x, at(x)] as const),
    [DISH_SHEET_HEAD.price, priceCol],
  ] as const;
  const missing = must.filter(([, i]) => i < 0).map(([n]) => n);
  if (missing.length) throw unprocessable('DISH_SHEET_HEADER', `表头少了「${missing.join('」「')}」：请用菜品管理里「导出菜品表」的那张表填`);
  // 水吧饮品的温度、糖度（店主 2026-12-15）：以前导出的表没有这两列，没有的不改
  const waterCols = DISH_SHEET_WATER.map((w) => ({ ...w, col: at(w.head) }));
  const known = new Set<number>([...must.map(([, i]) => i), ...waterCols.filter((w) => w.col >= 0).map((w) => w.col)]);
  const zoneColumns: { col: number; name: string }[] = [];
  header.forEach((h, i) => {
    if (known.has(i) || h === '') return;
    const raw = sheet.header[i]!.trim();
    const zone = s.allZones.find((z) => z.name === raw && z.id !== s.roomsZone?.id);
    if (!zone) issues.push({ row: sheet.headerRow, name: raw, message: `表头「${raw}」不是现在的出餐位置（出餐位置在餐饮设置里改，改了请重新导出）` });
    else zoneColumns.push({ col: i, name: zone.name });
  });
  const lacking = s.zones.filter((z) => !zoneColumns.some((c) => c.name === z.name));
  for (const z of lacking) issues.push({ row: sheet.headerRow, name: z.name, message: `表里少了出餐位置「${z.name}」这一列：请重新导出再填` });
  if (sheet.rows.length > MAX_DISH_SHEET_ROWS) throw unprocessable('DISH_SHEET_TOO_MANY', `一次最多传 ${MAX_DISH_SHEET_ROWS} 行`);
  const rows: DishSheetRow[] = [];
  for (const line of sheet.rows) {
    const cell = (i: number) => (line.cells[i] ?? '').trim();
    const name = cell(at(DISH_SHEET_HEAD.name)).replace(/\s+/g, ' ');
    const label = name || `第 ${line.row} 行`;
    const bad = (message: string, field: DishSheetField) => issues.push({ row: line.row, name: label, message, field });
    const ticks = (cols: { col: number; label: string }[], field: DishSheetField) =>
      cols.filter(({ col, label: l }) => {
        const v = cell(col);
        if (isCheckedCell(v)) return true;
        if (!isBlankCell(v)) bad(`「${l}」写的是「${v}」：勾了写「√」，不勾空着`, field);
        return false;
      });
    const meals = ticks(
      DISH_SHEET_MEALS.map((m) => ({ col: at(m.label), label: m.label })),
      'meals',
    ).map((c) => DISH_SHEET_MEALS.find((m) => m.label === c.label)!.key);
    const zones = ticks(
      zoneColumns.map((z) => ({ col: z.col, label: z.name })),
      'zones',
    ).map((c) => c.label);
    const rooms = ticks([{ col: at(DISH_SHEET_ROOMS), label: DISH_SHEET_ROOMS }], 'zones').length > 0;
    const coStations: { name: string; task: string }[] = [];
    for (const x of DISH_SHEET_STATIONS.slice(1)) {
      const raw = cell(at(x));
      if (!raw) continue;
      const p = parsePrintStationsCell(raw);
      if (!p.ok) bad(`「${x}」：${p.message}`, 'co');
      else if (p.cell.kind === 'set') coStations.push(...p.cell.list);
    }
    const price = sheetPrice(cell(priceCol));
    if (price.error) bad(price.error, 'price');
    // 写法在这里整理成标准的（「冷 / 热」→「冷/热」）；写错的、不是水吧的菜填了的，核对时（planSheet，看得出出品口）再报
    const water: Partial<Record<WaterField, string>> = {};
    for (const w of waterCols) {
      if (w.col < 0) continue;
      const p = parseWaterChoices(cell(w.col), w.head);
      water[w.key] = p.ok ? p.text : cell(w.col);
    }
    rows.push({
      row: line.row,
      code: cell(at(DISH_SHEET_HEAD.code)).toUpperCase(),
      name,
      group: cell(at(DISH_SHEET_HEAD.group)),
      meals,
      zones,
      rooms,
      station: cell(at(DISH_SHEET_STATIONS[0])),
      coStations,
      price: price.price,
      ...water,
    });
  }
  if (rows.length === 0) throw unprocessable('IMPORT_EMPTY', '表里没有菜');
  return { rows, issues, zoneColumns: zoneColumns.map((z) => z.name), exportedAt };
}

/** 售价一格（表里的、弹窗里改的一样）：看不懂、太大的写原因，售价记成空 */
function sheetPrice(raw: string): { price: number | null; error?: string } {
  const price = parseSheetPriceCell(raw);
  if (Number.isNaN(price)) return { price: null, error: `售价「${raw}」看不懂：写元，最多两位小数` };
  if (price !== null && price > MAX_DISH_SHEET_PRICE) return { price: null, error: `售价「${raw}」太大了：一道菜最多 ${MAX_DISH_SHEET_PRICE / 100} 元` };
  return { price };
}

/**
 * 上传弹窗里就地改的（SM43，店主 2026-12-15「应该在这个弹窗里全部都弄好」）：换掉表里那一行的那几格，写法与读表一样整理；
 * 改了的那一格读表时报的问题不再报（改成的值由 planSheet 重新核对）。skip 的整行拿掉
 */
function applyFixes(parsed: ParsedSheet, fixes: DishSheetFix[]): void {
  for (const f of fixes) {
    const at = parsed.rows.findIndex((r) => r.row === f.row);
    if (at < 0) continue;
    if (f.skip) {
      parsed.rows.splice(at, 1);
      parsed.issues = parsed.issues.filter((i) => i.row !== f.row || !i.field);
      continue;
    }
    const r = parsed.rows[at]!;
    const fixed = new Set<DishSheetField>();
    const add: DishSheetIssue[] = [];
    if (f.code !== undefined) r.code = f.code.trim().toUpperCase();
    if (f.name !== undefined) r.name = f.name.trim().replace(/\s+/g, ' ');
    if (f.group !== undefined) r.group = f.group.trim();
    if (f.meals !== undefined) {
      r.meals = DISH_SHEET_MEALS.filter((m) => f.meals!.includes(m.key)).map((m) => m.key);
      fixed.add('meals');
    }
    if (f.zones !== undefined || f.rooms !== undefined) {
      if (f.zones !== undefined) r.zones = [...new Set(f.zones.map((z) => z.trim()).filter(Boolean))];
      if (f.rooms !== undefined) r.rooms = f.rooms;
      fixed.add('zones');
    }
    if (f.station !== undefined) r.station = f.station.trim();
    if (f.co !== undefined) {
      r.coStations = f.co.filter((c) => c.name);
      fixed.add('co');
    }
    if (f.price !== undefined) {
      const p = sheetPrice(f.price.trim());
      r.price = p.price;
      fixed.add('price');
      if (p.error) add.push({ row: r.row, name: r.name || `第 ${r.row} 行`, message: p.error, field: 'price' });
    }
    for (const w of DISH_SHEET_WATER) {
      const raw = f[w.key];
      if (raw === undefined) continue;
      const p = parseWaterChoices(raw, w.head);
      r[w.key] = p.ok ? p.text : raw.trim();
    }
    parsed.issues = [...parsed.issues.filter((i) => i.row !== f.row || !i.field || !fixed.has(i.field)), ...add];
  }
}

// ───────────────────────── 核对与变更清单（预览、生效、退回共用） ─────────────────────────

const RowSchema = z.object({
  row: z.number().int().min(0).max(100_000),
  code: z.string().trim().max(40),
  itemId: z.number().int().positive().optional(),
  name: z.string().max(200),
  group: z.string().max(40),
  meals: z.array(z.enum(MEAL_PERIOD_KEYS)).max(MEAL_PERIOD_KEYS.length),
  zones: z.array(z.string().max(40)).max(40),
  rooms: z.boolean(),
  station: z.string().max(40),
  coStations: z.array(z.object({ name: z.string().max(40), task: z.string().max(20) })).max(6),
  price: z.number().int().min(0).max(MAX_DISH_SHEET_PRICE).nullable(),
  temp: z.string().max(400).optional(),
  sugar: z.string().max(400).optional(),
});

interface PlanItem {
  /** 新菜为 null */
  id: number | null;
  row: DishSheetRow;
  kind: DishSheetChangeKind | null;
  details: string[];
  slot: DiningSlot;
  stationId: number;
  coStations: { stationId: number; task: string }[];
  meals: MealPeriodKey[];
  zoneIds: number[];
  rooms: boolean;
  /** 新菜没填价的记成草稿 */
  price: number | null;
  /** 水吧饮品换上表里的温度、糖度以后的整套做法（表里没有这两列、不是水吧的菜为 null） */
  methods: MethodSet | null;
  write: { restore: boolean; name: boolean; slot: boolean; station: boolean; co: boolean; meals: boolean; zones: boolean; rooms: boolean; price: boolean; active: boolean; methods: boolean };
}

interface Plan {
  issues: DishSheetIssue[];
  notes: DishSheetIssue[];
  items: PlanItem[];
  stops: DishNow[];
  /** 表里没有、留着在售的（SM43） */
  kept: DishNow[];
  outlets: DiningOutlet[];
  /** 点单分类名单（餐厅、水吧）：表里的先后在前 */
  groups: Partial<Record<'restaurant' | 'water', string[]>>;
  /** 点单页的先后：菜 → dish_sort（新菜按表里第几行，生效时再换成编号） */
  sorts: Map<number, number>;
  reordered: number;
}

const sameSet = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x) => b.includes(x));

function planSheet(s: SheetState, rows: DishSheetRow[], opts: { actor: Actor; exportedAt: string | null; outlets?: DiningOutlet[]; rollback?: boolean; keep?: readonly number[] }): Plan {
  const issues: DishSheetIssue[] = [];
  const notes: DishSheetIssue[] = [];
  const byCode = new Map(s.dishes.filter((d) => d.code).map((d) => [d.code.toUpperCase(), d]));
  // 已删除的菜（LS18，店主 2026-12-16「我不想跳出去处理」）：表里写了它的编码、或编码空着菜名对不上菜品表上的菜而对上了它的，就地恢复再按表改
  const deletedByCode = new Map(s.deleted.filter((d) => d.code).map((d) => [d.code.toUpperCase(), d]));
  const byId = new Map([...s.dishes, ...s.deleted].map((d) => [d.id, d]));
  // 编码空着的行按菜名对上现有的菜（SM43：店主拿自己的表填，编码没抄过来；还没发编码的菜本来就这样对）。
  // 别的行按编码、留底认走了的不算（那一道可能在表里改了名，这一行的菜名正好是它的旧名字）
  const claimed = new Set<number>();
  for (const r of rows) {
    const d = r.itemId !== undefined ? byId.get(r.itemId) : r.code ? (byCode.get(r.code.toUpperCase()) ?? deletedByCode.get(r.code.toUpperCase())) : undefined;
    if (d) claimed.add(d.id);
  }
  const nameIndex = (list: DishNow[]) => {
    const m = new Map<string, DishNow[]>();
    for (const d of list) {
      if (claimed.has(d.id)) continue;
      const k = d.name.trim().toLowerCase();
      m.set(k, [...(m.get(k) ?? []), d]);
    }
    return m;
  };
  const byName = nameIndex(s.dishes);
  const deletedByName = nameIndex(s.deleted);
  let matchedByName = 0;
  const stationByName = (n: string) => s.stations.find((x) => x.name.trim().toLowerCase() === n.trim().toLowerCase());
  const seenCodes = new Map<string, number>();
  const seenIds = new Set<number>();
  const seenNames = new Map<string, number>();
  const items: PlanItem[] = [];
  const zoneOf = (name: string) => s.zones.find((z) => z.name === name) ?? s.allZones.find((z) => z.name === name && z.id !== s.roomsZone?.id);
  for (const r of rows) {
    const label = r.name || `第 ${r.row} 行`;
    const bad = (message: string, field?: DishSheetField) => issues.push({ row: r.row, name: label, message, ...(field ? { field } : {}) });
    const before = issues.length;
    let cur: DishNow | undefined;
    if (r.itemId !== undefined) {
      // 退回用的留底：那一道后来删掉了的不再管（不恢复）
      cur = byId.get(r.itemId);
      if (!cur || cur.deleted) {
        notes.push({ row: r.row, name: label, message: '这道菜已经删掉了，不再管它' });
        continue;
      }
    } else if (r.code) {
      cur = byCode.get(r.code.toUpperCase()) ?? deletedByCode.get(r.code.toUpperCase());
      // 升级 763 清理掉的菜（LS17）恢复不了，编码也不再发：当新菜加
      if (!cur && s.purgedCodes.has(r.code.toUpperCase())) notes.push({ row: r.row, name: label, message: `SKU 编码「${r.code}」那道菜已经清理掉了：这一行当新菜加，上传后发新编码` });
      else if (!cur) bad(`SKU 编码「${r.code}」在菜品里找不到（新菜编码空着，上传后发号）`, 'code');
      const dup = seenCodes.get(r.code.toUpperCase());
      if (dup !== undefined) bad(`SKU 编码「${r.code}」和第 ${dup} 行重复了`, 'code');
      seenCodes.set(r.code.toUpperCase(), r.row);
    } else if (r.name) {
      const found = byName.get(r.name.trim().toLowerCase()) ?? [];
      if (found.length > 1) bad(`有 ${found.length} 道菜都叫「${r.name}」：SKU 编码填上要改的那一道（${found.map((d) => d.code || '还没发编码').join('、')}）`, 'code');
      else if (found.length === 1) {
        cur = found[0]!;
        if (!cur.code) notes.push({ row: r.row, name: label, message: '这道菜商品库还没发编码：按菜名对上了（发了号以后导出的表里就有编码）' });
        else matchedByName += 1;
      } else {
        // 菜品表上没有这个名字、已删除的菜里有：恢复最近建的那一道（同名的老数据不止一道时）
        cur = (deletedByName.get(r.name.trim().toLowerCase()) ?? []).at(-1);
      }
    }
    if (cur) {
      if (seenIds.has(cur.id)) bad(`「${cur.name}」在表里出现了两次`, 'code');
      seenIds.add(cur.id);
    }
    if (!r.name) bad('菜品名称不能空着', 'name');
    else if (r.name.length > MAX_DISH_NAME) bad(`菜品名称最多 ${MAX_DISH_NAME} 个字`, 'name');
    const nameKey = r.name.toLowerCase();
    if (r.name) {
      const dup = seenNames.get(nameKey);
      if (dup !== undefined) bad(`菜名和第 ${dup} 行重复了（同名的菜请在名字上区分，如「牛肉面（自助）」）`, 'name');
      seenNames.set(nameKey, r.row);
    }
    if (r.meals.length === 0) bad('出餐时间至少勾一个', 'meals');
    if (r.zones.length === 0 && !r.rooms) bad('出餐位置至少勾一个', 'zones');
    const zoneIds: number[] = [];
    for (const zn of r.zones) {
      const z = zoneOf(zn);
      if (!z) bad(`出餐位置「${zn}」现在没有了`, 'zones');
      else zoneIds.push(z.id);
    }
    // 档口：档口1 必填；停用的档口只有原来就挂着的能留
    const main = r.station ? stationByName(r.station) : undefined;
    if (!r.station) bad('档口1 必填（主档口）', 'station');
    else if (!main) bad(`档口1「${r.station}」不是现在的档口`, 'station');
    else if (!main.active && main.id !== cur?.stationId) bad(`档口「${main.name}」已停用，请换一个`, 'station');
    const coStations: { stationId: number; task: string }[] = [];
    for (const c of r.coStations) {
      const st = stationByName(c.name);
      if (!st) bad(`同时出单档口「${c.name}」不是现在的档口`, 'co');
      else if (main && st.id === main.id) bad(`档口2、档口3 不能和档口1 一样（「${st.name}」）`, 'co');
      else if (!st.active && !cur?.coStations.some((x) => x.stationId === st.id)) bad(`档口「${st.name}」已停用，请换一个`, 'co');
      else if (coStations.some((x) => x.stationId === st.id)) bad(`档口「${st.name}」写重复了`, 'co');
      // 几个档口要在同一处（SM13，菜跟着档口1 走）：原来就挂着的照旧（原样导出再传回不变），新写的不在同一处报错
      else if (main && st.outlet !== main.outlet && !cur?.coStations.some((x) => x.stationId === st.id)) {
        bad(`档口「${st.name}」属于${DINING_OUTLET_LABELS[st.outlet]}，和档口1「${main.name}」（${DINING_OUTLET_LABELS[main.outlet]}）不在同一处`, 'co');
      } else coStations.push({ stationId: st.id, task: c.task });
    }
    // 表里只有档口2、档口3 两格；菜品管理里加的第 3 个同时出单档口照原样留着（MAX_PRINT_STATIONS = 3）
    if (cur && !opts.rollback) {
      for (const c of cur.coStations.slice(DISH_SHEET_STATIONS.length - 1)) {
        if (c.stationId === main?.id || coStations.some((x) => x.stationId === c.stationId)) continue;
        coStations.push({ stationId: c.stationId, task: c.task });
        notes.push({ row: r.row, name: label, message: `第 3 个同时出单档口「${c.name}」表里没有格子，照原样留着（要改在菜品管理里改）` });
      }
    }
    if (r.price === null && cur?.deleted) notes.push({ row: r.row, name: label, message: `售价空着：照原来的 ${priceCellText(cur.price)} 元` });
    else if (r.price === null && cur) bad('售价不能空着（新菜才能空着，先记成草稿）', 'price');
    // 出品口跟着档口1 所属的那一处（第 4.2 节）；档口1 没换的照这道菜原来的出品口（SM13 原来就这样挂着的照旧：
    // 升级时档口按挂着的多数推算，少数几道原样导出再传回不能被挪到别处——餐厅的菜变成水吧的，点单、出餐全跟着变）
    const outlet = cur && main && main.id === cur.stationId ? cur.slot.outlet : (main?.outlet ?? cur?.slot.outlet ?? 'restaurant');
    let group = r.group.trim();
    if (outlet === 'fruit') {
      if (group) notes.push({ row: r.row, name: label, message: `档口「${main?.name ?? ''}」属于果吧，果吧不分类，「分类」这一格不管` });
      group = '';
    } else if (!group) bad(`${DINING_OUTLET_LABELS[outlet]}的菜要填分类（点单页的分类）`, 'group');
    else if (group.length > MAX_DINING_GROUP_NAME || DISH_GROUP_BAD.test(group)) bad(`分类「${group}」最多 ${MAX_DINING_GROUP_NAME} 个字，不带空格、冒号`, 'group');
    // 水吧饮品的温度、糖度（docs/WATER_DRINKS.md）：只给水吧的饮品填；换上以后连同别的做法一起核对上限与重名
    const water: Partial<Record<WaterField, WaterChoice[]>> = {};
    for (const w of DISH_SHEET_WATER) {
      const raw = r[w.key];
      if (raw === undefined) continue;
      if (outlet !== 'water') {
        if (raw.trim()) bad(`「${w.head}」只给水吧的饮品填：这道菜属于${DINING_OUTLET_LABELS[outlet]}，空着`, w.key);
        continue;
      }
      const p = parseWaterChoices(raw, w.head);
      if (!p.ok) bad(p.message, w.key);
      else water[w.key] = p.choices;
    }
    let methods: MethodSet | null = null;
    if (Object.keys(water).length) {
      const merged = mergeWater(cur?.methods ?? { options: [], groups: [] }, water);
      // 弹窗里温度、糖度两格一起给改
      if (!merged.ok) bad(merged.message, merged.message.includes('温度') ? 'temp' : 'sugar');
      else methods = { options: merged.options, groups: merged.groups };
    }
    if (issues.length > before) continue;
    const slot: DiningSlot = { outlet, group };
    // 权限：页面上看不出来的在这里先说清（生效时锁里再按库里的核对一遍）
    if (cur && !can(opts.actor, DISH_OUTLET_PERMISSIONS[cur.slot.outlet])) bad(`没有${DINING_OUTLET_LABELS[cur.slot.outlet]}的菜品维护权限，不能改「${cur.name}」`);
    if (!can(opts.actor, DISH_OUTLET_PERMISSIONS[outlet])) bad(`没有${DINING_OUTLET_LABELS[outlet]}的菜品维护权限`);
    const details: string[] = [];
    const write = { restore: false, name: false, slot: false, station: false, co: false, meals: false, zones: false, rooms: false, price: false, active: false, methods: false };
    if (cur) {
      if (cur.deleted) {
        write.restore = true;
        details.push(`恢复已删除的菜（编码 ${cur.code || '还没发'}，以前的账单照旧）`);
      }
      if (cur.name !== r.name) {
        write.name = true;
        details.push(`菜名 ${cur.name} → ${r.name}`);
      }
      if (cur.slot.outlet !== slot.outlet || cur.slot.group !== slot.group) {
        write.slot = true;
        details.push(`分类 ${DINING_OUTLET_LABELS[cur.slot.outlet]}${cur.slot.group ? ` · ${cur.slot.group}` : ''} → ${DINING_OUTLET_LABELS[slot.outlet]}${slot.group ? ` · ${slot.group}` : ''}`);
      }
      if (main && main.id !== cur.stationId) {
        write.station = true;
        details.push(`档口1 ${s.stations.find((x) => x.id === cur!.stationId)?.name ?? ''} → ${main.name}`);
      }
      const coNow = cur.coStations.map((c) => `${c.stationId}:${c.task}`).join(',');
      if (coNow !== coStations.map((c) => `${c.stationId}:${c.task}`).join(',')) {
        write.co = true;
        const named = coStations.map((c) => ({ name: s.stations.find((x) => x.id === c.stationId)?.name ?? '', task: c.task }));
        details.push(`同时出单档口 ${coStationsText(cur.coStations) || '（没有）'} → ${coStationsText(named) || '（没有）'}`);
      }
      if (!sameSet(cur.meals, r.meals)) {
        write.meals = true;
        details.push(`出餐时间 ${mealsText(cur.meals)} → ${mealsText(r.meals)}`);
      }
      const zonesNow = { zones: s.zones.filter((z) => cur!.zoneIds.includes(z.id)).map((z) => z.name), rooms: cur.rooms };
      if (!sameSet(cur.zoneIds, zoneIds)) write.zones = true;
      if (cur.rooms !== r.rooms) write.rooms = true;
      if (write.zones || write.rooms) details.push(`出餐位置 ${locationsText(zonesNow)} → ${locationsText(r)}`);
      if (r.price !== null && r.price !== cur.price) {
        write.price = true;
        details.push(`售价 ${priceCellText(cur.price)} → ${priceCellText(r.price)}`);
      }
      if (methods) {
        const now = waterTextOf(cur.methods.options, cur.methods.groups);
        const next = waterTextOf(methods.options, methods.groups);
        for (const w of DISH_SHEET_WATER) {
          if (now[w.key] === next[w.key]) continue;
          write.methods = true;
          details.push(`${w.head} ${now[w.key] || '（不设）'} → ${next[w.key] || '（不设）'}`);
        }
      }
      if (!cur.active) {
        if (cur.draft) notes.push({ row: r.row, name: label, message: '是导入的草稿：先在菜品管理里补齐，再上架' });
        else write.active = true;
      }
    }
    if (!cur && r.price === null) notes.push({ row: r.row, name: label, message: '新菜没填售价：先记成草稿（不上架），补了价才能上架' });
    const kind: DishSheetChangeKind | null = !cur ? 'new' : write.active ? 'resume' : Object.values(write).some(Boolean) ? 'update' : null;
    items.push({
      id: cur?.id ?? null,
      row: r,
      kind,
      details,
      slot,
      stationId: main!.id,
      coStations,
      meals: r.meals,
      zoneIds,
      rooms: r.rooms,
      price: r.price,
      methods,
      write,
    });
  }
  // 新菜的名字不能和别的菜、别的收银项目撞（表里改了名的不算；与菜品管理新建同一条，生效时不会再被拒）。清理掉的菜不占名字（LS17）
  const renamedAway = new Set(items.filter((i) => i.id !== null).map((i) => i.id!));
  for (const i of items.filter((x) => x.id === null)) {
    const k = i.row.name.trim().toLowerCase();
    const clash = [...s.dishes, ...s.deleted].find((d) => d.name.trim().toLowerCase() === k && !renamedAway.has(d.id));
    const other = s.otherNames.get(k);
    if (clash?.deleted) issues.push({ row: i.row.row, name: i.row.name, message: `已删除的菜里有一道「${clash.name}」：要恢复它就把 SKU 编码空着；另加一道请在名字上区分`, field: 'name' });
    else if (clash) issues.push({ row: i.row.row, name: i.row.name, message: `已经有一道「${clash.name}」（${clash.active ? '在售' : '下架了'}，不在表里）：同名请在名字上区分`, field: 'name' });
    else if (other !== undefined) issues.push({ row: i.row.row, name: i.row.name, message: `价目里已经有「${other}」（不是菜，是别的收银项目）：同名请在名字上区分`, field: 'name' });
  }
  // 表里改了名的现有菜同样不能和别的菜、已删除的菜、别的收银项目撞（#698；与菜品管理里改名同一条 DISH_NAME_TAKEN）。
  // 表里也在的菜按表里的新名字算（两道互换名字不算撞，表里两行同名上面已经报了）；只改大小写的不和自己比
  for (const i of items.filter((x) => x.id !== null && x.write.name)) {
    const k = i.row.name.trim().toLowerCase();
    const was = byId.get(i.id!)?.name ?? '';
    const clash = [...s.dishes, ...s.deleted].find((d) => d.id !== i.id && d.name.trim().toLowerCase() === k && !renamedAway.has(d.id));
    const other = s.otherNames.get(k);
    const head = `「${was}」改名成「${i.row.name}」`;
    if (clash?.deleted) issues.push({ row: i.row.row, name: i.row.name, message: `${head}：已删除的菜里有一道同名的，请换一个名字（要用回那一道，在「已删除的菜」里恢复）`, field: 'name' });
    else if (clash) issues.push({ row: i.row.row, name: i.row.name, message: `${head}：已经有一道「${clash.name}」（${clash.active ? '在售' : '下架了'}，不在表里），请换一个名字`, field: 'name' });
    else if (other !== undefined) issues.push({ row: i.row.row, name: i.row.name, message: `${head}：价目里已经有「${other}」（不是菜，是别的收银项目），请换一个名字`, field: 'name' });
  }
  if (matchedByName) notes.unshift({ row: 0, name: '', message: `编码空着的 ${matchedByName} 行按菜名对上了现有的菜：改这几道，不新加（变更清单里写着编码）` });
  const outlets = opts.outlets ?? [...new Set(items.map((i) => i.slot.outlet))];
  const inSheet = new Set(items.filter((i) => i.id !== null).map((i) => i.id!));
  // 表里没有的停售（SM21）；弹窗里点了「留着在售」的不停（SM43）
  const keep = new Set(opts.keep ?? []);
  const absent = s.dishes.filter((d) => d.active && outlets.includes(d.slot.outlet) && !inSheet.has(d.id));
  const stops = absent.filter((d) => !keep.has(d.id));
  const kept = absent.filter((d) => keep.has(d.id));
  for (const d of stops) {
    if (!can(opts.actor, DISH_OUTLET_PERMISSIONS[d.slot.outlet])) issues.push({ row: 0, name: d.name, message: `没有${DINING_OUTLET_LABELS[d.slot.outlet]}的菜品维护权限，不能停售「${d.name}」` });
  }
  if (items.some((i) => i.kind === 'new' || i.write.price) && !can(opts.actor, DISH_PRICE_PERMISSION)) {
    issues.push({ row: 0, name: '', message: '表里有新菜或改了售价，要有「菜品管理：定价与改价」的权限' });
  }
  // 点单分类名单 = 上传以后还在售的菜用的分类（第 4.2 节：表里出现的分类就是名单，没有菜用的自动消失）：
  // 表里的菜，加上表里没有、点了「留着在售」的。先后照表（mergeGroups），没菜用的去掉；这一处一道在售的都不剩的不动名单
  const groups: Plan['groups'] = {};
  for (const o of ['restaurant', 'water'] as const) {
    if (!outlets.includes(o)) continue;
    const fromSheet = [...new Set(items.filter((i) => i.slot.outlet === o).map((i) => i.slot.group))];
    const used = new Set([...fromSheet, ...kept.filter((d) => d.slot.outlet === o).map((d) => d.slot.group)]);
    if (used.size === 0) continue;
    const now = outletDef(o, s.outlets).groups;
    const list = mergeGroups(now, fromSheet).filter((g) => used.has(g));
    if (list.length > MAX_DINING_GROUPS) issues.push({ row: 0, name: '', message: `${DINING_OUTLET_LABELS[o]}的分类最多 ${MAX_DINING_GROUPS} 个（表里加上留着在售的菜用的一共 ${list.length} 个）` });
    const dropped = now.filter((g) => !used.has(g));
    if (dropped.length) notes.push({ row: 0, name: '', message: `${DINING_OUTLET_LABELS[o]}没有在售的菜用的分类从名单里去掉：${dropped.join('、')}（停售的菜再上架时加回来）` });
    if (list.join('|') !== now.join('|')) groups[o] = list;
  }
  // 点单页的先后 = 表里的先后（同一个分类里排）
  const nextOutlets = s.outlets.map((o) => ((o.key === 'restaurant' || o.key === 'water') && groups[o.key] ? { ...o, groups: groups[o.key]! } : o));
  const sorts = new Map<number, number>();
  const bySlot = new Map<string, PlanItem[]>();
  for (const i of items) bySlot.set(slotKey(i.slot), [...(bySlot.get(slotKey(i.slot)) ?? []), i]);
  let reordered = 0;
  for (const [key, list] of bySlot) {
    // 先后没变、也没有菜挪进来（新菜、换了分类）的分类不动：原样传回去不调先后
    const staying = list.filter((i) => i.id !== null && slotKey(byId.get(i.id)!.slot) === key).map((i) => i.id!);
    const nowOrder = sheetOrder(
      s,
      staying.map((id) => byId.get(id)!),
    ).map((d) => d.id);
    const moved = list.length !== staying.length;
    const shuffled = staying.some((id, n) => nowOrder[n] !== id);
    if (!moved && !shuffled) continue;
    const base = slotOrder(list[0]!.slot, nextOutlets) * 1000;
    list.forEach((i, n) => {
      if (i.id !== null) sorts.set(i.id, base + n + 1);
    });
    reordered += staying.filter((id, n) => nowOrder[n] !== id).length;
  }
  // 导出以后又在菜品管理里改过的（SM20：以表为准，标出来）
  if (opts.exportedAt) {
    for (const i of items) if (i.id !== null && i.kind && byId.get(i.id)!.updatedAt > opts.exportedAt) i.details.push('（导出以后又在菜品管理里改过，以表为准）');
  }
  return { issues, notes, items, stops, kept, outlets, groups, sorts, reordered };
}

/** 新的水吧饮品在变更清单上多写一句温度、糖度 */
function waterNewText(methods: MethodSet | null): string {
  if (!methods) return '';
  const t = waterTextOf(methods.options, methods.groups);
  return DISH_SHEET_WATER.map((w) => `；${w.head} ${t[w.key] || '不设'}`).join('');
}

/** 菜品表上的菜与已删除的菜（表里写了的就地恢复，LS18），按编号 */
const dishesById = (s: SheetState) => new Map([...s.dishes, ...s.deleted].map((d) => [d.id, d]));

function previewOf(fileName: string, rows: DishSheetRow[], p: Plan, exportedAt: string | null, s: SheetState): Omit<DishSheetPreview, 'digest'> {
  const byId = dishesById(s);
  const changes: DishSheetChange[] = [
    ...p.items
      .filter((i) => i.kind)
      .map((i) => ({
        kind: i.kind!,
        row: i.row.row,
        code: i.id ? byId.get(i.id)!.code : '',
        name: i.row.name,
        details:
          i.kind === 'new'
            ? [
                `${mealsText(i.meals)}；${locationsText(i.row)}；档口 ${i.row.station}${i.row.coStations.length ? `、${coStationsText(i.row.coStations)}` : ''}；${i.price === null ? '待定价（草稿）' : `售价 ${priceCellText(i.price)}`}${waterNewText(i.methods)}`,
              ]
            : i.details,
        ...(i.id && exportedAt && byId.get(i.id)!.updatedAt > exportedAt ? { editedSinceExport: true } : {}),
      })),
    ...p.stops.map((d) => ({
      kind: 'stop' as const,
      row: null,
      code: d.code,
      name: d.name,
      itemId: d.id,
      details: [`${DINING_OUTLET_LABELS[d.slot.outlet]}的菜，表里没有：停售（不删，能再上架）`],
    })),
  ];
  const count = (k: DishSheetChangeKind) => changes.filter((c) => c.kind === k).length;
  return {
    fileName,
    rows,
    issues: p.issues,
    notes: p.notes,
    changes,
    counts: { new: count('new'), update: count('update'), stop: count('stop'), resume: count('resume'), unchanged: p.items.filter((i) => !i.kind).length },
    outlets: p.outlets,
    reordered: p.reordered,
    groups: p.groups,
    exportedAt,
    kept: p.kept.map((d) => ({ itemId: d.id, code: d.code, name: d.name })),
    stations: s.stations.filter((x) => x.active).map((x) => x.name),
    zoneNames: s.zones.map((z) => z.name),
  };
}

/** 摘要：表、要改的每一项（含现在的值）都算进去：预览以后菜被改过、表被改过的，生效时对不上 */
const digestOf = (rows: DishSheetRow[], p: Plan, s: SheetState) =>
  hashRequest({
    rows,
    items: p.items.map((i) => ({ id: i.id, kind: i.kind, details: i.details, rev: i.id ? dishesById(s).get(i.id)!.rev : null })),
    stops: p.stops.map((d) => [d.id, d.rev]),
    groups: p.groups,
    sorts: [...p.sorts],
  });

async function previewUpload(db: Db, raw: unknown, ctx: OpContext): Promise<DishSheetPreview> {
  const f = parse(PreviewInput, raw);
  const s = await loadSheetState(db);
  const parsed = parseUpload(f, s);
  applyFixes(parsed, f.fixes);
  if (parsed.rows.length === 0) throw unprocessable('IMPORT_EMPTY', '表里的行都不要了：没有要传的');
  const p = planSheet(s, parsed.rows, { actor: ctx.actor, exportedAt: parsed.exportedAt, keep: f.keep });
  p.issues.unshift(...parsed.issues);
  const out = previewOf(f.fileName, parsed.rows, p, parsed.exportedAt, s);
  return { ...out, digest: digestOf(parsed.rows, p, s) };
}

// ───────────────────────── 生效 ─────────────────────────

const ApplyInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  fileName: z.string().trim().max(120).default(''),
  rows: z.array(RowSchema).min(1).max(MAX_DISH_SHEET_ROWS),
  exportedAt: z.string().max(40).nullable().default(null),
  /** 表里没有、留着在售的菜（SM43，预览给的 kept 原样带回） */
  keep: z.array(z.number().int().positive()).max(MAX_DISH_SHEET_ROWS).default([]),
  digest: z.string().regex(/^[0-9a-f]{64}$/, '摘要不对，请重新上传'),
});

/**
 * 换成按表点单（SM28「更新版本就换」）：这家店还没有每道菜自己的出餐位置的，按此刻实际生效的老规则算一遍
 * （loadSheetState 的推算，与导出的表一样），和默认不一样的才存；换算过的不再换。
 * 事务里；调用方已取「菜品维护」咨询锁（启动时）或菜品行（上传时），这里取门店的「分区」锁。返回这一次换算了没有
 */
export async function ensureDishLocations(tx: Tx, staffId: number | null): Promise<boolean> {
  await lockZones(tx);
  if ((await loadDishLocations(tx)) !== null) return false;
  const s = await loadSheetState(tx);
  const locZones = s.allZones.filter((z) => z.id !== s.roomsZone?.id);
  const map = new Map<number, DishLocation>();
  for (const d of s.dishes) {
    const def = locZones.filter((z) => defaultZoneAllowed(d.slot.outlet, z.buffet)).map((z) => z.id);
    const loc: DishLocation = {};
    if (def.length !== d.locZoneIds.length || def.some((z) => !d.locZoneIds.includes(z))) loc.zones = d.locZoneIds;
    if (d.rooms !== defaultRooms(d.slot.outlet, s.roomsZone)) loc.rooms = d.rooms;
    if (loc.zones !== undefined || loc.rooms !== undefined) map.set(d.id, loc);
  }
  await saveDishLocations(tx, map, staffId);
  await writeAudit(tx, {
    staffId,
    action: 'dish_locations_converted',
    targetType: 'dish',
    detail: { summary: `换成按菜品表点单：${s.dishes.length} 道菜按原来的设置换算成出餐位置（${map.size} 道和默认不一样）`, dishes: s.dishes.length, explicit: map.size },
  });
  return true;
}

/**
 * 档口属于哪一处（菜品 SKU 表第 2 批 2b，SM1、SM28「更新版本就换」）：还空着的档口按此刻的推算写上（与导出的表一样：
 * 挂着的菜多数在哪一处，没有菜的看名字），以后在「餐饮设置 → 出品档口」里改。档口全公司一套，换一次就够。
 * 事务里；调用方已取「菜品维护」咨询锁（改档口属于哪一处也先取它，见 dining.ts），这里锁空着的档口行（id 升序）。返回写了几个
 */
export async function fillStationOutlets(tx: Tx): Promise<number> {
  const empty = await tx<{ id: number }[]>`SELECT id FROM kitchen_stations WHERE outlet IS NULL ORDER BY id FOR NO KEY UPDATE`;
  if (empty.length === 0) return 0;
  const s = await loadSheetState(tx);
  const filled = s.stations.filter((x) => empty.some((e) => Number(e.id) === x.id));
  for (const x of filled) await tx`UPDATE kitchen_stations SET outlet = ${x.outlet}, updated_at = now() WHERE id = ${x.id} AND outlet IS NULL`;
  await writeAudit(tx, {
    staffId: null,
    action: 'kitchen_station_outlets_filled',
    targetType: 'kitchen_station',
    detail: { summary: `出品档口按挂着的菜写上属于哪一处：${filled.map((x) => `${x.name} ${DINING_OUTLET_LABELS[x.outlet]}`).join('、')}`.slice(0, 200), stations: filled.length },
  });
  return filled.length;
}

/**
 * 档口改成属于别的一处之前（SM1：菜跟着主档口走，出品口不再逐道设）：主档口是它、还在原来那一处的菜（含下架的）不让改，
 * 先在菜品表里换档口或分类。调用方已取「菜品维护」咨询锁与档口行
 */
export async function assertStationOutletFree(tx: Tx, stationId: number, to: DiningOutlet): Promise<void> {
  const s = await loadSheetState(tx);
  const other = s.dishes.filter((d) => d.stationId === stationId && d.slot.outlet !== to);
  if (other.length === 0) return;
  const name = s.stations.find((x) => x.id === stationId)?.name ?? '';
  const names = other
    .slice(0, 3)
    .map((d) => `「${d.name}」`)
    .join('');
  throw unprocessable(
    'STATION_OUTLET_IN_USE',
    `「${name}」还挂着 ${other.length} 道不是${DINING_OUTLET_LABELS[to]}的菜（${names}${other.length > 3 ? '等' : ''}），先在菜品表里给它们换档口或分类，再改属于哪一处`,
  );
}

/**
 * 应用启动时（开端口之前）每家店换算一次；出错只记一行、不拦启动——没换算的门店照旧按老规则核对，下一次启动或第一次上传菜品表时再换
 */
export async function convertDishLocationsAtStartup(sql: Sql, log: (msg: string) => void, onError: (msg: string, error: unknown) => void): Promise<void> {
  try {
    // 第 3 批 3a（SM8）：分组默认档口落到菜上（菜全公司一套，一次就够；落了以后出单只看菜自己配的档口）
    const done = await withTx(sql, async (tx) => {
      await lockDishLedger(tx);
      return materializeGroupStations(tx);
    });
    if (done) log(`分组默认档口：${done.moved} 道菜改成原来实际出到的档口，${done.drafts} 道导入的草稿算配好了档口（出单前后一样）`);
  } catch (error) {
    onError('分组默认档口落到菜上失败（这次启动起出单只看菜自己配的档口，下次启动再落）', error);
  }
  try {
    // 档口全公司一套：先在默认门店里把空着的档口写上属于哪一处（之后换算出餐位置、导出都照它）
    const filled = await withTx(sql, async (tx) => {
      await lockDishLedger(tx);
      return fillStationOutlets(tx);
    });
    if (filled) log(`出品档口：${filled} 个档口按挂着的菜写上属于哪一处（餐厅 / 水吧 / 果吧）`);
  } catch (error) {
    onError('出品档口属于哪一处换算失败（照旧按挂着的菜推算，下次启动再写）', error);
  }
  try {
    await forEachStore(sql, async (storeId) => {
      const done = await withTx(sql, async (tx) => {
        await lockDishLedger(tx);
        return ensureDishLocations(tx, null);
      });
      if (done) log(`菜品出餐位置：门店 ${storeId} 换成按菜品表点单（按原来的设置换算，点单结果不变）`);
    });
  } catch (error) {
    onError('菜品出餐位置换算失败（这家店照旧按原来的设置核对，下次启动再换）', error);
  }
}

/** 在锁里重算、对摘要、写进去；返回改了几道 */
async function applyPlan(
  tx: Tx,
  ctx: OpContext,
  rows: DishSheetRow[],
  opts: { digest: string; exportedAt: string | null; outlets?: DiningOutlet[]; rollback?: boolean; keep?: readonly number[]; reason: string },
): Promise<{ changed: number; counts: DishSheetPreview['counts']; before: DishSheetRow[]; after: DishSheetRow[]; outlets: DiningOutlet[]; summary: string }> {
  // 先按锁外看到的确定要锁哪些菜（锁住以后重算，摘要对不上就整笔拒绝，不会漏锁）
  const peek = await loadSheetState(tx);
  const peekPlan = planSheet(peek, rows, { actor: ctx.actor, exportedAt: opts.exportedAt, outlets: opts.outlets, rollback: opts.rollback, keep: opts.keep });
  const ids = [...new Set([...peekPlan.items.flatMap((i) => (i.id ? [i.id] : [])), ...peekPlan.stops.map((d) => d.id), ...peekPlan.sorts.keys()])];
  await lockItems(tx, ids);
  const s = await loadSheetState(tx);
  const p = planSheet(s, rows, { actor: ctx.actor, exportedAt: opts.exportedAt, outlets: opts.outlets, rollback: opts.rollback, keep: opts.keep });
  if (p.issues.length) throw unprocessable('DISH_SHEET_INVALID', `表里有 ${p.issues.length} 处问题，请重新上传核对`, { issues: p.issues.slice(0, 50) });
  if (digestOf(rows, p, s) !== opts.digest) throw conflict('IMPORT_CHANGED', '上传以后菜品又被改过，请重新上传核对一遍');
  const pre = previewOf('', rows, p, opts.exportedAt, s);
  const touched = pre.changes.length + p.reordered + Object.keys(p.groups).length;
  if (touched === 0) throw unprocessable('IMPORT_NOTHING', '没有要改的：表里和现在一样');
  const before = sheetRowsNow(s, p.outlets);

  // ① 点单分类名单（新分类先加上，新菜、改了分类的菜才归得进去）——规则锁
  if (Object.keys(p.groups).length) {
    await lockSettings(tx);
    const cur = (await settingRow<Partial<DiningRules>>(tx, 'dining_rules'))?.value ?? {};
    const og = { restaurant: outletDef('restaurant', s.outlets).groups, water: outletDef('water', s.outlets).groups, ...cur.outletGroups, ...p.groups };
    await upsertSetting(tx, 'dining_rules', { ...cur, outletGroups: og }, ctx.actor.id);
  }
  // ② 每道菜
  const byId = dishesById(s);
  const created: { id: number; row: DishSheetRow; draft: boolean }[] = [];
  for (const i of p.items) {
    if (i.id === null) {
      const draft = i.price === null;
      const price = i.price ?? DISH_DRAFT_PRICE;
      const id = await createDishTx(
        tx,
        ctx,
        {
          name: i.row.name,
          category: NEW_DISH_CATEGORY[i.slot.outlet], // 价目分类按出品口（SM12）；点单分类在 dining_group
          slot: slotKey(i.slot),
          stationId: i.stationId,
          imageId: null,
          methods: i.methods?.options ?? [],
          methodGroups: i.methods?.groups,
          addons: [],
          combo: [],
          saleWindows: undefined,
          stationWindows: undefined,
          printStations: i.coStations,
          salePeriods: i.meals.length === MEAL_PERIOD_KEYS.length ? ['all'] : i.meals,
          zoneIds: undefined,
          roomSet: undefined,
          waterGift: undefined,
          prices: [{ tier: 'standard', price }],
          active: !draft,
        },
        { reason: opts.reason, source: 'import' },
      );
      created.push({ id, row: i.row, draft });
      continue;
    }
    if (!i.kind && !p.sorts.has(i.id)) continue;
    const cur = byId.get(i.id)!;
    assertOutlet(ctx.actor, cur.slot.outlet, `改「${cur.name}」`);
    if (i.slot.outlet !== cur.slot.outlet) assertOutlet(ctx.actor, i.slot.outlet, `把「${cur.name}」挪到${DINING_OUTLET_LABELS[i.slot.outlet]}`);
    // 已删除的菜表里又写了（LS18）：先恢复（回到菜品表），下面照表改、上架；与「已删除的菜」里点恢复一样记一笔
    if (i.write.restore) {
      await tx`UPDATE service_items SET dish_deleted_at = NULL, dish_deleted_by = NULL, updated_at = clock_timestamp() WHERE id = ${i.id} AND dish_purged_at IS NULL`;
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'dish_restored',
        targetType: 'item',
        targetId: i.id,
        detail: { name: cur.name, summary: `${opts.reason}：表里又写了已删除的菜「${cur.name}」，恢复并照表改` },
        ip: ctx.ip,
      });
    }
    const sets = [
      i.write.name ? tx`name = ${i.row.name},` : tx``,
      i.write.slot ? tx`dining_outlet = ${i.slot.outlet}, dining_group = ${i.slot.group},` : tx``,
      // 换了分类也要重算：分组默认档口跟着新分类，表里选的主档口才是实际出到的（Codex #589 P1）
      i.write.station ? tx`station_id = ${i.stationId},` : tx``,
      p.sorts.has(i.id) && p.sorts.get(i.id) !== cur.dishSort ? tx`dish_sort = ${p.sorts.get(i.id)!},` : tx``,
    ];
    if (i.write.name || i.write.slot || i.write.station || (p.sorts.has(i.id) && p.sorts.get(i.id) !== cur.dishSort)) {
      await tx`UPDATE service_items SET ${sets[0]!} ${sets[1]!} ${sets[2]!} ${sets[3]!} updated_at = clock_timestamp() WHERE id = ${i.id}`;
    }
    if (i.write.co) await writePrintStations(tx, i.id, i.coStations, i.stationId, ctx.actor.id);
    if (i.write.meals) await writeSalePeriods(tx, i.id, i.meals.length === MEAL_PERIOD_KEYS.length ? ['all'] : i.meals);
    if (i.write.price) await changeDishPriceTx(tx, ctx, i.id, [{ tier: DISH_PRICE_TIER, price: i.price! }], { reason: opts.reason, source: 'import' });
    if (i.write.methods) await replaceDishMethodsTx(tx, i.id, i.methods!);
    if (i.write.active) await setDishActiveTx(tx, ctx, i.id, true);
  }
  for (const d of p.stops) await setDishActiveTx(tx, ctx, d.id, false);
  // 新菜排在表里那一行的位置
  if (created.length) {
    const nextOutlets = s.outlets.map((o) => ((o.key === 'restaurant' || o.key === 'water') && p.groups[o.key] ? { ...o, groups: p.groups[o.key]! } : o));
    const order = new Map<string, number>();
    for (const i of p.items) {
      const k = slotKey(i.slot);
      order.set(k, (order.get(k) ?? 0) + 1);
      const made = i.id === null ? created.find((c) => c.row === i.row) : undefined;
      if (made) await tx`UPDATE service_items SET dish_sort = ${slotOrder(i.slot, nextOutlets) * 1000 + order.get(k)!} WHERE id = ${made.id}`;
    }
  }
  // ③ 出餐位置（门店的「分区」锁）：写进每道菜自己的出餐位置（第 2 批，dish-locations.ts）；还没换算的门店先换算。
  //    停用分区上原来能点的照原样留着（表里只有在用的位置）
  const locChanges = new Map<number, { zones: number[]; rooms: boolean }>();
  for (const i of p.items) {
    if (i.id === null || i.write.zones || i.write.rooms) {
      const id = i.id ?? created.find((c) => c.row === i.row)!.id;
      const kept = (i.id === null ? [] : (byId.get(i.id)?.locZoneIds ?? [])).filter((z) => !s.zones.some((x) => x.id === z));
      locChanges.set(id, { zones: [...i.zoneIds, ...kept], rooms: i.rooms });
    }
  }
  await lockZones(tx);
  await ensureDishLocations(tx, ctx.actor.id);
  await writeDishLocations(tx, locChanges, ctx.actor.id);
  // 改过的菜都推进版本（只改了出餐时间、同时出单档口、出餐位置的也算）：上传以前打开的编辑框再保存会被拒，不会把旧值写回去（Codex #589 P1）
  const touchedIds = p.items.filter((i) => i.id !== null && i.kind).map((i) => i.id!);
  if (touchedIds.length) await tx`UPDATE service_items SET updated_at = clock_timestamp() WHERE id = ANY(${touchedIds})`;
  // ⑤ 新菜没填价的记成草稿（最后锁这一行设置）
  const drafts = created.filter((c) => c.draft);
  if (drafts.length) await writeDishDrafts(tx, new Map(drafts.map((c) => [c.id, ['价格' as const]])), ctx.actor.id);
  const after = sheetRowsNow(await loadSheetState(tx), p.outlets);
  const summary = `新增 ${pre.counts.new}、修改 ${pre.counts.update}、重新上架 ${pre.counts.resume}、停售 ${pre.counts.stop}${p.kept.length ? `、表里没有留着在售 ${p.kept.length}` : ''}${p.reordered ? `、调了 ${p.reordered} 道的先后` : ''}`;
  return { changed: pre.changes.length, counts: pre.counts, before, after, outlets: p.outlets, summary };
}

async function applyUpload(deps: Deps, raw: unknown, ctx: OpContext): Promise<DishSheetApplyResult & { replayed: boolean }> {
  const { clientKey: key, ...input } = parse(ApplyInput, raw);
  const rows = input.rows as DishSheetRow[];
  const run = await runDishOp(deps, { key, opType: 'sheet', requestHash: hashRequest(input), staffId: ctx.actor.id }, async (tx) => {
    const done = await applyPlan(tx, ctx, rows, { digest: input.digest, exportedAt: input.exportedAt, keep: input.keep, reason: `上传菜品表${input.fileName ? `「${input.fileName}」` : ''}` });
    const [up] = await tx<{ id: number }[]>`
      INSERT INTO dish_sheet_uploads (kind, file_name, before_rows, after_rows, summary, staff_id)
      VALUES ('upload', ${input.fileName}, ${tx.json(done.before as never)}, ${tx.json(done.after as never)}, ${done.summary}, ${ctx.actor.id})
      RETURNING id`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'dish_sheet_uploaded',
      targetType: 'dishes',
      targetId: up!.id,
      detail: { fileName: input.fileName, outlets: done.outlets, counts: done.counts, summary: `上传菜品表${input.fileName ? `「${input.fileName}」` : ''}：${done.summary}` },
      ip: ctx.ip,
    });
    return { itemId: null, result: { uploadId: Number(up!.id), changed: done.changed, counts: done.counts } };
  });
  // 新菜马上发 SKU 编码（商品库每分钟也会同步；失败不影响已经生效的表）
  if (!run.replayed) await syncProductLibrary(deps.sql).catch(() => undefined);
  return { ...(run.result as unknown as DishSheetApplyResult), replayed: run.replayed };
}

// ───────────────────────── 上传记录与退回 ─────────────────────────

async function uploadsOf(db: Db): Promise<DishSheetUpload[]> {
  const rows = await db<{ id: number; kind: 'upload' | 'rollback'; fileName: string; summary: string; staffName: string; createdAt: Date; rolledBackAt: Date | null; rolledBackBy: string | null }[]>`
    SELECT u.id, u.kind, u.file_name, u.summary, s.display_name AS staff_name, u.created_at, u.rolled_back_at, r.display_name AS rolled_back_by
    FROM dish_sheet_uploads u JOIN staff s ON s.id = u.staff_id LEFT JOIN staff r ON r.id = u.rolled_back_by
    WHERE u.store_id = ${currentStoreId()} ORDER BY u.id DESC LIMIT 20`;
  const latest = rows.find((r) => r.kind === 'upload' && r.rolledBackAt === null);
  return rows.map((r) => ({
    id: Number(r.id),
    kind: r.kind,
    fileName: r.fileName,
    summary: r.summary,
    staffName: r.staffName,
    createdAt: new Date(r.createdAt).toISOString(),
    rolledBackAt: r.rolledBackAt ? new Date(r.rolledBackAt).toISOString() : null,
    rolledBackBy: r.rolledBackBy,
    // 只能退最近一次：后面又传过的，先退后面那一次
    canRollback: latest !== undefined && Number(latest.id) === Number(r.id) && rows[0]!.id === r.id,
  }));
}

async function rollbackSource(db: Db, uploadId: number) {
  const [u] = await db<{ id: number; kind: string; beforeRows: DishSheetRow[]; afterRows: DishSheetRow[]; rolledBackAt: Date | null; fileName: string }[]>`
    SELECT id, kind, before_rows, after_rows, rolled_back_at, file_name FROM dish_sheet_uploads WHERE id = ${uploadId} AND store_id = ${currentStoreId()}`;
  if (!u || u.kind !== 'upload') throw notFound('没有这次上传');
  if (u.rolledBackAt) throw conflict('DISH_SHEET_ROLLED_BACK', '这一次已经退回过了');
  const [last] = await db<{ id: number }[]>`SELECT id FROM dish_sheet_uploads WHERE store_id = ${currentStoreId()} ORDER BY id DESC LIMIT 1`;
  if (Number(last!.id) !== Number(u.id)) throw conflict('DISH_SHEET_NOT_LATEST', '只能退回最近一次上传：后面又传过表（或退回过），请先处理最近那一次');
  // 3d（SM11）：升级 918 以前的留底里还记着几档价，退回也只改回一个售价（有标准价留标准价，没有的留最便宜的一档，同升级）
  u.beforeRows = u.beforeRows.map(({ tierPrices, ...row }) => (tierPrices?.length ? { ...row, price: keptDishPrice(tierPrices) } : row));
  const outlets = [...new Set([...u.afterRows, ...u.beforeRows].map((r) => r.itemId).filter((x): x is number => x !== undefined))];
  return { upload: u, itemIds: outlets };
}

const RollbackPreviewInput = z.object({ uploadId: z.number().int().positive() });
const RollbackInput = RollbackPreviewInput.extend({ clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'), digest: z.string().regex(/^[0-9a-f]{64}$/, '摘要不对，请刷新后重试') });

/** 退回的那几处：那一次上传前后出现过的菜所在的几处 */
function rollbackOutlets(s: SheetState, u: { beforeRows: DishSheetRow[]; afterRows: DishSheetRow[] }): DiningOutlet[] {
  const ids = new Set([...u.beforeRows, ...u.afterRows].flatMap((r) => (r.itemId ? [r.itemId] : [])));
  const fromDishes = s.dishes.filter((d) => ids.has(d.id)).map((d) => d.slot.outlet);
  const fromStations = [...u.beforeRows, ...u.afterRows].flatMap((r) => s.stations.filter((x) => x.name === r.station).map((x) => x.outlet));
  return [...new Set([...fromDishes, ...fromStations])];
}

async function previewRollback(db: Db, raw: unknown, ctx: OpContext): Promise<DishSheetPreview> {
  const { uploadId } = parse(RollbackPreviewInput, raw);
  const { upload } = await rollbackSource(db, uploadId);
  const s = await loadSheetState(db);
  const outlets = rollbackOutlets(s, upload);
  const p = planSheet(s, upload.beforeRows, { actor: ctx.actor, exportedAt: null, outlets, rollback: true });
  return { ...previewOf(`退回：${upload.fileName || `第 ${upload.id} 次上传`}`, upload.beforeRows, p, null, s), digest: digestOf(upload.beforeRows, p, s) };
}

async function applyRollback(deps: Deps, raw: unknown, ctx: OpContext): Promise<DishSheetApplyResult & { replayed: boolean }> {
  const { clientKey: key, uploadId, digest } = parse(RollbackInput, raw);
  const run = await runDishOp(deps, { key, opType: 'sheet_rollback', requestHash: hashRequest({ uploadId, digest }), staffId: ctx.actor.id }, async (tx) => {
    await tx`SELECT id FROM dish_sheet_uploads WHERE id = ${uploadId} FOR UPDATE`;
    const { upload } = await rollbackSource(tx, uploadId);
    const outlets = rollbackOutlets(await loadSheetState(tx), upload);
    const done = await applyPlan(tx, ctx, upload.beforeRows, { digest, exportedAt: null, outlets, rollback: true, reason: `退回菜品表（第 ${uploadId} 次上传）` });
    const [rb] = await tx<{ id: number }[]>`
      INSERT INTO dish_sheet_uploads (kind, file_name, before_rows, after_rows, summary, staff_id)
      VALUES ('rollback', ${upload.fileName}, ${tx.json(done.before as never)}, ${tx.json(done.after as never)}, ${`退回第 ${uploadId} 次上传：${done.summary}`}, ${ctx.actor.id})
      RETURNING id`;
    await tx`UPDATE dish_sheet_uploads SET rolled_back_at = now(), rolled_back_by = ${ctx.actor.id} WHERE id = ${uploadId}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'dish_sheet_rolled_back',
      targetType: 'dishes',
      targetId: uploadId,
      detail: { uploadId, counts: done.counts, summary: `退回菜品表（第 ${uploadId} 次上传）：${done.summary}` },
      ip: ctx.ip,
    });
    return { itemId: null, result: { uploadId: Number(rb!.id), changed: done.changed, counts: done.counts } };
  });
  return { ...(run.result as unknown as DishSheetApplyResult), replayed: run.replayed };
}

// ───────────────────────── 路由 ─────────────────────────

const ExportQuery = z.object({ outlet: z.enum(DINING_OUTLET_KEYS, '出品口不对').optional() });

export function registerDishSheetRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  // 导出、上传、退回：「导入菜品表」或能管价目的人（与原来的价目表上传同一批人）；每道菜在锁里再按出品口、定价核对
  const sheet = guardAny('dish.import', 'catalog.manage');
  app.get('/api/dining/dishes/sheet.xlsx', { preHandler: sheet }, async (req, reply) => {
    // ?outlet=water：只导水吧的饮品（「水吧饮品表」，温度、糖度成批填，docs/WATER_DRINKS.md）
    const { outlet } = parse(ExportQuery, req.query ?? {});
    // 先让商品库给刚建的菜发号（和每分钟的任务同一个；没有要发的只读不写），导出的表里尽量都有编码
    await syncProductLibrary(sql).catch(() => undefined);
    const { buffer, fileName } = await dishSheetXlsx(sql, { outlet });
    reply.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    return buffer;
  });
  app.post('/api/dining/dishes/sheet/preview', { preHandler: sheet }, async (req) => previewUpload(sql, req.body, ctxOf(req)));
  app.post('/api/dining/dishes/sheet', { preHandler: sheet }, async (req) => applyUpload(deps, req.body, ctxOf(req)));
  app.get('/api/dining/dishes/sheet/uploads', { preHandler: sheet }, async () => ({ uploads: await uploadsOf(sql) }));
  app.post('/api/dining/dishes/sheet/rollback/preview', { preHandler: sheet }, async (req) => previewRollback(sql, req.body, ctxOf(req)));
  app.post('/api/dining/dishes/sheet/rollback', { preHandler: sheet }, async (req) => applyRollback(deps, req.body, ctxOf(req)));
}
