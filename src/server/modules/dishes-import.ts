// 菜品导入（8.1.15，docs/DISHES_V8115.md 第 6 节）：Excel / CSV，先预览再生效，逐行写问题，整份有问题不写。
//
// 一行一道菜：有「SKU 编码」（商品库，店主 2026-12-11）的按编码找（以前的编码也认），再看「编号」，都没有的按名称找，找不到就新建；已有的菜格子空着是不改，做法、加料、套餐内容、某一档价格写「无」是清掉。
// 预览就是把整份照生效的做法在事务里跑一遍、最后回滚——核对的规矩与单道保存完全是同一套（同一批函数、同一批约束与权限），
// 不会出现「预览说能导、生效时被拒绝」；每一行在一个保存点里做，有问题的记下原因、只回滚这一行，接着看下一行。
// 生效时带回预览的摘要（planHash）：预览以后菜品被别人改过、文件换过，算出来的不一样就拒绝，请重新预览。
// 摘要里带着要改的那几道菜的版本（8.1.16）：改过去又改回来也算改过，晚到的生效请求不会把别人刚定下的又改一遍。
//
// 门店的《菜品和奶茶导入模板》（店主 2026-12-11，下载模板就是这一份，表头里有「* 菜品名称」的按它认）：菜品名称、价格（标准价）、
// 出品档口、售卖状态对到系统的列；「分类」是点单页的小类，出品口跟着小类走（新菜的价目分类也写它）；出品档口空着的新菜用小类的默认档口；
// 「关联消费分区」写这道菜只在哪几个分区能点（dish-zones.ts）；规格等别的列系统里没有对应的设置，不导入，填了内容的在预览上列出来。
// 原来的表（导出全部、旧模板）照旧认，也多认一列「关联消费分区」。
// 「售卖餐段」（店主 2026-12-11，两种表都认，门店模板接在最后一列）：全天，或早餐、午餐、晚餐、夜宵里的几个，同菜品编辑的「按餐段卖」；
// 空着不改（新菜不按餐段卖），写「无」是不按餐段卖。
// 门店模板不用填完也能导（店主 2026-12-11「识别到多少可以预览，然后成草稿直接导入」）：
//   · 有问题的行跳过、别的照导（原来的表照旧一行有问题整份不写）；跳过的是认不出是哪道菜的（名称空、重名……）与已有的菜写错了的格子；
//   · 新菜缺小类、价格、出品档口，或者分区建不了的，照样建出来，但先下架、标成草稿（dish-drafts.ts），补齐以前不能上架；
//     写错的售卖状态、售卖餐段不用，照别的格子建，预览上那一行写明；
//   · 「分类」写了还没有的小类、「关联消费分区」写了还没有的分区，导入时建（店主「预览时自动建」）：没写明哪一处的小类按名字猜
//     （带茶、咖啡、饮的放水吧），预览上能改；建小类要「餐饮设置」的权限，建分区要「餐饮设置」或「管理价目」的权限，没有的那几行成草稿。
// 门店模板再放宽三处（店主 2026-12-12，docs/PENDING_DECISIONS.md MC28–MC30）：
//   · 系统里同名的菜有几道（全品类价目表按餐段各建一道）：一起照这一行改，每道各读一份；
//   · 价格由全品类价目表管的菜：表里的价格那一格不用、别的照改，预览上写明（没有要改的行列在 remarks）；
//   · 同名、规格各不一样的几行并成一道：规格成必选的做法组「规格」，菜价是最便宜的规格，别的按差价加价。
//
// 加锁（docs/LOCKING.md 第 1 节）：操作编号的咨询锁 →「菜品维护」咨询锁 →（门店模板）规则设置的咨询锁、门店的「分区」咨询锁（建小类、分区用；
// 规则保存、分区保存都不会反过来锁菜品）→ 全部价目项目（id 升序，FOR NO KEY UPDATE，与价目表导入同一个顺序）
// → 写到分区限制的那几行再取门店的「分区」咨询锁（与单道保存同一个顺序）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PRICE_TIERS, type TierPrice } from '@shared/catalog';
import {
  DINING_OUTLET_LABELS,
  MAX_DINING_GROUP_NAME,
  MAX_DINING_GROUPS,
  MAX_DINING_ZONES,
  MAX_TABLE_AREA,
  outletDef,
  slotKey,
  slotLabel,
  type DiningOutlet,
  type DiningOutletDef,
  type DiningSlot,
} from '@shared/dining';
import { can } from '@shared/permissions';
import { loadDiningOutlets } from './dining-v8139';
import {
  DISH_DRAFT_PRICE,
  DISH_IMPORT_MAX_ROWS,
  DISH_OUTLET_PERMISSIONS,
  DISH_SHEET_CLEAR,
  DISH_SKU_COLUMN,
  DISH_SPEC_GROUP,
  DISH_STORE_COLUMN_MAP,
  DISH_STORE_SLOT_COLUMN,
  DISH_STORE_SPEC_COLUMN,
  DISH_STORE_TEMPLATE_FILE,
  DISH_STORE_TEMPLATE_HEADERS,
  DISH_STORE_TEMPLATE_REQUIRED,
  DISH_STORE_TEMPLATE_SHEET,
  DISH_STORE_TEMPLATE_WIDTHS,
  DISH_TIER_COLUMNS,
  MAX_COMBO_ITEMS,
  MAX_DISH_ADDONS,
  MAX_DISH_CATEGORY,
  MAX_DISH_METHOD_GROUP_LENGTH,
  MAX_DISH_METHOD_GROUPS,
  MAX_DISH_METHOD_LENGTH,
  MAX_DISH_METHOD_PRICE,
  MAX_DISH_METHODS,
  MAX_DISH_NAME,
  MAX_PRICE_REASON,
  methodsCellText,
  outletNeedsGroup,
  parseMethodsCell,
  parseComboPart,
  parseSheetOutlet,
  parseSheetPrice,
  parseSheetStatus,
  partsText,
  priceChangeText,
  priceDiff,
  pricesText,
  isStoreDishSheet,
  parseSalePeriodsCell,
  parseZonesCell,
  sheetHeaderKey,
  splitSheetList,
  guessGroupOutlet,
  type DishDraftField,
  type DishImportChange,
  type DishImportNewGroup,
  type DishImportIssue,
  type DishImportPreview,
  type DishImportResult,
  type DishMethodGroup,
  type DishMethodOption,
} from '@shared/dishes';
import type { Tx } from '../db';
import { guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { AppError, badRequest, conflict, unprocessable } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { attachment } from '../lib/csv';
import { formatYuan } from '@shared/money';
import { readSheet, type Sheet } from '../lib/sheet-read';
import { setTxTimeouts } from '../lib/tx';
import { lockSettings } from '../lib/rule-settings';
import { isStoreScopedKey, upsertSetting } from '../lib/store-settings';
import { currentStoreId, DEFAULT_STORE_ID } from '../lib/store-context';
import { parse } from '../lib/validate';
import { buildWorkbook } from '../lib/xlsx';
import { isSalePeriod, normalizeSalePeriods, salePeriodsText, type SalePeriod } from '@shared/menu-rules';
import { loadDiningRules } from './dining';
import { loadDishZoneLimits, storeZones } from './dish-zones';
import { lockZones } from './dining-zones';
import { clearDishDraft, effectiveDraft, loadDishDrafts, writeDishDrafts } from './dish-drafts';
import { sourcesBySkuCode, type SkuHit } from './product-sku-codes';
import { priceLinkedItemIds } from './price-catalog';
import { changeDishPriceTx, createDishTx, isDishState, lockDishLedger, readItems, runDishOp, setDishActiveTx, slotOfState, updateDishTx, type DishFieldsData, type ItemState } from './dishes';

const FileInput = z
  .object({
    fileName: z.string('请选择文件').trim().min(1, '请选择文件').max(200, '文件名太长'),
    csv: z.string().max(3_000_000, '文件太大').optional(),
    xlsxBase64: z.string().max(6_000_000, '文件太大').optional(),
    /** 门店模板里没写明哪一处的新小类放哪（预览上选的；没选的按名字猜） */
    groupOutlets: z.record(z.string().max(40), z.enum(['restaurant', 'water'], '新小类放在餐厅或水吧')).optional(),
  })
  .refine((f) => (f.csv === undefined) !== (f.xlsxBase64 === undefined), '请选择一个 CSV 或 Excel 文件');
const ApplyInput = FileInput.extend({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  planHash: z.string('请先预览').regex(/^[0-9a-f]{64}$/, '请先预览'),
  /** 改价原因：这份表里有改价时必填 */
  reason: z.string().trim().max(MAX_PRICE_REASON, `原因最多 ${MAX_PRICE_REASON} 个字`).default(''),
});

const norm = (s: string) => s.trim().toLowerCase();
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** 一行想要的样子：undefined 的项不改 */
interface RowPlan {
  row: number;
  name: string;
  target: ItemState | null;
  problems: string[];
  category?: string;
  slot?: DiningSlot;
  stationId?: number;
  prices?: TierPrice[];
  active?: boolean;
  /** 做法（8.1.17 带分组、加价、必选；「做法」一格的写法见 methodsCellText） */
  methods?: MethodSet;
  addonNames?: string[];
  comboParts?: { name: string; quantity: number }[];
  /** 限定能点的分区（2026-12-11）：空数组去掉限制；undefined 不改 */
  zoneIds?: number[];
  /** 按餐段卖（2026-12-11「售卖餐段」）：null 不按餐段卖；undefined 不改 */
  salePeriods?: SalePeriod[] | null;
  /** 这一行新建 / 修改以后是哪道菜 */
  itemId?: number;
  /** 加料、套餐内容按菜名找到的那几道（预览摘要里带上它们的版本） */
  refIds?: number[];
  fields: string[];
  created: boolean;
  priceChanged: boolean;
  /** 门店模板的新菜：缺的几样（有的建成草稿、先下架） */
  draft: DishDraftField[];
  /** 门店模板：这一行没用上的格子（写错的状态、餐段……）、先用了别的（默认档口） */
  notes: string[];
  /** 门店模板：「分类」写了还没有的小类（outlet 为 null 的是没写明哪一处） */
  newGroup?: { name: string; outlet: 'restaurant' | 'water' | null };
  /** 门店模板：「关联消费分区」写的分区名（有还没有的分区，等建完再对成编号） */
  zoneNames?: string[];
  /** 门店模板的新菜：出品档口没写（''）或写的不存在（写的字）；等小类定了再按默认档口挑 */
  stationMiss?: string;
  /** 门店模板的新菜：分类一格写的字（小类定不下来时按它猜放餐厅还是水吧） */
  slotHint?: string;
  /** 门店模板：按名称对上了好几道同名的菜，除了 target 以外的几道（一起照这一行改，各自再读一份） */
  twins?: ItemState[];
  /** 门店模板：同名的菜一共几道（一起照这一行改；预览上有改动的那几道写明） */
  sameName?: number;
  /** 门店模板：按规格并成一道的说明（预览上有改动的写明） */
  specNote?: string;
}

/** 缺一样（门店模板的新菜）：记下缺什么，有话说的写一句 */
function addDraft(p: RowPlan, field: DishDraftField, note?: string) {
  if (!p.draft.includes(field)) p.draft.push(field);
  if (note) p.notes.push(note);
}

interface MethodSet {
  options: DishMethodOption[];
  groups: DishMethodGroup[];
}

/** 一道菜的做法按「做法」一格的写法（比较有没有变、写预览） */
const methodsTextOf = (f: Pick<DishFieldsData, 'methods' | 'methodGroups'>) =>
  methodsCellText(
    f.methods.map((m) => (typeof m === 'string' ? { name: m, group: '', price: 0 } : m)),
    f.methodGroups ?? [],
  );

interface Kids {
  methods: MethodSet;
  addons: number[];
  combo: { itemId: number; quantity: number }[];
}

/**
 * 门店模板「分类」一格 → 出品口与小类：写小类（餐饮、手作饮料……），不分小类的出品口写它自己（果吧）；
 * 两处有同名小类的写「餐厅·餐饮」。还没有的小类返回要建的（写明了「餐厅·点心」的就建在那一处）；写不对的返回问题
 */
type StoreSlot = { slot: DiningSlot } | { create: NonNullable<RowPlan['newGroup']> } | { error: string };
function slotFromStoreCell(text: string, outlets: readonly DiningOutletDef[]): StoreSlot {
  const pair = text.split(/\s*[·・/\s]\s*/).filter(Boolean);
  const named = (t: string) => outlets.find((o) => o.key === t || DINING_OUTLET_LABELS[o.key] === t);
  if (pair.length === 2 && named(pair[0]!)) {
    const o = named(pair[0]!)!;
    if (o.groups.includes(pair[1]!)) return { slot: { outlet: o.key, group: pair[1]! } };
    if (o.key === 'fruit') return { error: `果吧不分小类，分类写「果吧」就行，不写「${text}」` };
    return { create: { name: pair[1]!, outlet: o.key } };
  }
  const outlet = named(text);
  if (outlet) return outlet.groups.length ? { error: `分类写${DINING_OUTLET_LABELS[outlet.key]}的小类（${outlet.groups.join('、')}），不写「${text}」` } : { slot: { outlet: outlet.key, group: '' } };
  const hits = outlets.filter((o) => o.groups.includes(text));
  if (hits.length === 1) return { slot: { outlet: hits[0]!.key, group: text } };
  if (hits.length > 1) return { error: `「${text}」在${hits.map((o) => DINING_OUTLET_LABELS[o.key]).join('、')}都有，请写成「${DINING_OUTLET_LABELS[hits[0]!.key]}·${text}」` };
  return { create: { name: text, outlet: null } };
}

/**
 * 门店模板：「分类」写了还没有的小类，建在餐厅或水吧（写明了的建在那一处，没写明的按预览上选的、没选的按名字猜）。
 * 规则设置的锁已取。建得了的写进餐饮规则（与后台「菜单小分类」同一份），那几行对到新小类；建不了的——新菜成草稿，已有的菜这一行跳过
 */
async function createGroups(tx: Tx, ctx: OpContext, plans: RowPlan[], outlets: readonly DiningOutletDef[], choice: Record<string, 'restaurant' | 'water'>): Promise<DishImportNewGroup[]> {
  const want = new Map<string, DishImportNewGroup>();
  const keyOf = new Map<RowPlan, string>();
  for (const p of plans) {
    if (p.problems.length || !p.newGroup) continue;
    const g = p.newGroup;
    const outlet = g.outlet ?? choice[g.name] ?? guessGroupOutlet(g.name);
    const key = `${outlet}:${g.name}`;
    const have = want.get(key);
    if (have) {
      have.rows += 1;
      have.fixed ||= g.outlet !== null;
    } else want.set(key, { name: g.name, outlet, fixed: g.outlet !== null, rows: 1 });
    keyOf.set(p, key);
  }
  if (want.size === 0) return [];
  const allowed = can(ctx.actor, 'settings.manage') || can(ctx.actor, 'dining.settings');
  const lists = { restaurant: [...outletDef('restaurant', outlets).groups], water: [...outletDef('water', outlets).groups] };
  for (const g of want.values()) {
    if (!allowed) g.error = '要「餐饮设置」的权限才能建小类';
    else if (g.name.length > MAX_DINING_GROUP_NAME) g.error = `小类最多 ${MAX_DINING_GROUP_NAME} 个字`;
    else if (/[:：\s·・/]/.test(g.name)) g.error = '小类里不要带冒号、空格、点或斜杠';
    else if (lists[g.outlet].length >= MAX_DINING_GROUPS) g.error = `${DINING_OUTLET_LABELS[g.outlet]}已经有 ${MAX_DINING_GROUPS} 个小类了`;
    else lists[g.outlet].push(g.name);
  }
  const made = [...want.values()].filter((g) => !g.error);
  if (made.length) {
    const before = await loadDiningRules(tx);
    const after = { ...before, outletGroups: lists };
    await upsertSetting(tx, 'dining_rules', after, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'settings_updated',
      targetType: 'settings',
      detail: {
        key: 'dining_rules',
        before,
        after,
        summary: `导入菜品时新建小类：${made.map((g) => `${DINING_OUTLET_LABELS[g.outlet]}·${g.name}`).join('、')}`,
        ...(isStoreScopedKey('dining_rules') && currentStoreId() !== DEFAULT_STORE_ID ? { storeId: currentStoreId() } : {}),
      },
      ip: ctx.ip,
    });
  }
  for (const [p, key] of keyOf) {
    const g = want.get(key)!;
    if (!g.error) p.slot = { outlet: g.outlet, group: g.name };
    else if (p.target) p.problems.push(`新小类「${g.name}」建不了：${g.error}`);
    else addDraft(p, '小类', `新小类「${g.name}」建不了：${g.error}`);
  }
  return [...want.values()];
}

/**
 * 门店模板：「关联消费分区」写了还没有的分区，加进这家店的分区（排在最后，开着、不是自助，与保存桌台时补进来的一样）。
 * 「分区」的锁已取。返回建了的；建不了的原因记在 errors（按名字）
 */
async function createZones(tx: Tx, ctx: OpContext, plans: RowPlan[], zones: readonly { name: string }[], errors: Map<string, string>): Promise<string[]> {
  const wanted: string[] = [];
  for (const p of plans) {
    if (p.problems.length || !p.zoneNames) continue;
    for (const n of p.zoneNames) if (!zones.some((z) => norm(z.name) === norm(n)) && !wanted.some((w) => norm(w) === norm(n))) wanted.push(n);
  }
  if (wanted.length === 0) return [];
  const allowed = can(ctx.actor, 'catalog.manage') || can(ctx.actor, 'dining.settings');
  const made: string[] = [];
  let count = zones.length;
  for (const n of wanted) {
    const error = !allowed
      ? '要「餐饮设置」或「管理价目」的权限才能建分区'
      : n.length > MAX_TABLE_AREA
        ? `分区名称最多 ${MAX_TABLE_AREA} 个字`
        : /[\r\n\t]/.test(n)
          ? '分区名称不能有换行'
          : count >= MAX_DINING_ZONES
            ? `一家店最多 ${MAX_DINING_ZONES} 个分区`
            : '';
    if (error) {
      errors.set(norm(n), error);
      continue;
    }
    const [at] = await tx<{ next: number }[]>`SELECT coalesce(max(sort_order), 0)::int + 10 AS next FROM dining_zones WHERE store_id = ${currentStoreId()}`;
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO dining_zones (name, sort_order, updated_by) VALUES (${n}, ${Math.min(at!.next, 9999)}, ${ctx.actor.id}) RETURNING id`;
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'dining_zone_saved', targetType: 'dining_zone', targetId: row!.id, detail: { summary: `导入菜品时新加分区「${n}」` }, ip: ctx.ip });
    count += 1;
    made.push(n);
  }
  return made;
}

async function runImport(tx: Tx, ctx: OpContext, sheet: Sheet, reason: string, opts: { groupOutlets?: Record<string, 'restaurant' | 'water'> } = {}): Promise<Omit<DishImportPreview, 'fileName'>> {
  // 门店模板（表头里有「* 菜品名称」）按它的列名对；原来的表按系统的列名（去掉「*」与括号里的说明）
  const store = isStoreDishSheet(sheet.header);
  const keys = sheet.header.map(sheetHeaderKey);
  const storeMap: Record<string, string> = DISH_STORE_COLUMN_MAP;
  const colIndex = new Map<string, number>();
  keys.forEach((k, i) => {
    const name = store ? (k === DISH_STORE_SLOT_COLUMN ? '小类（门店模板）' : storeMap[k]) : k;
    if (name && !colIndex.has(name)) colIndex.set(name, i);
  });
  if (!colIndex.has('名称')) throw unprocessable('IMPORT_FILE_INVALID', '文件里没有「名称」这一列（门店模板里是「菜品名称」）：请用「下载模板」的表，或「导出全部」的表');
  if (sheet.rows.length === 0) throw unprocessable('IMPORT_EMPTY', '文件里没有菜品（只有表头）');
  if (sheet.rows.length > DISH_IMPORT_MAX_ROWS) throw unprocessable('IMPORT_TOO_LARGE', `一次最多导入 ${DISH_IMPORT_MAX_ROWS} 道，这份有 ${sheet.rows.length} 行，请分几份`);
  const cell = (r: Sheet['rows'][number], name: string) => {
    const i = colIndex.get(name);
    return i === undefined ? '' : (r.cells[i] ?? '').trim();
  };
  // 门店模板的「规格」（店主 2026-12-12「珍珠奶茶这种当成一种饮品，点单之后显示大杯和小杯选规格」）：同一个菜名写了几行、规格都写了且各不一样的，
  // 并成一道菜——规格成这道菜一个必选的做法组「规格」（点单时选一个），菜价是最便宜的那个规格，别的规格按差价加价；
  // 别的格子按第一行。只有一行的菜，规格照旧不导（「份」「杯」）；规格没写、写重了的照旧按同名写两行跳过
  type Row = Sheet['rows'][number];
  const specCol = store ? keys.indexOf(DISH_STORE_SPEC_COLUMN) : -1;
  const specOf = (r: Row) => (specCol < 0 ? '' : (r.cells[specCol] ?? '').replace(/\s+/g, ''));
  /** 并成一道的：第一行 → 这一组的几行（含第一行） */
  const specRows = new Map<Row, Row[]>();
  if (specCol >= 0) {
    const byRowName = new Map<string, Row[]>();
    for (const r of sheet.rows) {
      const n = norm(cell(r, '名称'));
      if (n) byRowName.set(n, [...(byRowName.get(n) ?? []), r]);
    }
    for (const group of byRowName.values()) {
      const specs = group.map(specOf);
      if (group.length < 2 || specs.some((s) => !s) || new Set(specs.map(norm)).size !== specs.length) continue;
      // 写了不同的 SKU 编码的是几道不同的菜，不并
      if (new Set(group.map((r) => cell(r, DISH_SKU_COLUMN).toUpperCase())).size > 1) continue;
      specRows.set(group[0]!, group);
    }
  }
  const mergedRows = new Set([...specRows.values()].flatMap((g) => g.slice(1)));
  const rows = sheet.rows.filter((r) => !mergedRows.has(r));
  // 门店模板里系统不认的列：填了内容的在预览上列出来（不导入；有并成一道的，「规格」算用上了）
  const ignoredColumns = store
    ? keys.filter((k, i) => k && k !== DISH_STORE_SLOT_COLUMN && !storeMap[k] && !(k === DISH_STORE_SPEC_COLUMN && specRows.size > 0) && sheet.rows.some((r) => (r.cells[i] ?? '').trim() !== ''))
    : [];

  // 门店模板会建小类、分区：先取规则设置与「分区」的咨询锁（在锁菜品之前；规则保存、分区保存都不会反过来锁菜品）
  if (store) {
    await lockSettings(tx);
    await lockZones(tx);
  }
  // 全部价目项目按 id 升序锁住（与价目表导入同一个顺序；这一步以后的单道核对不会再等锁）
  const allIds = (await tx<{ id: number }[]>`SELECT id FROM service_items ORDER BY id FOR NO KEY UPDATE`).map((r) => r.id);
  // 门店模板：价格由「全品类价目表」管的菜（锁住价目项目以后读，对接、取消对接也先锁价目项目）
  const priceLinked = store ? await priceLinkedItemIds(tx) : new Set<number>();
  const items = await readItems(tx, allIds);
  // 8.1.39：小类按后台设的名单（门店模板建了新小类以后重读）
  let outlets = await loadDiningOutlets(tx);
  const groupsOf = (o: DiningOutlet) => outletDef(o, outlets).groups;
  const stations = await tx<{ id: number; name: string; active: boolean }[]>`SELECT id, name, active FROM kitchen_stations ORDER BY sort_order, id`;
  const stationByName = new Map(stations.map((s) => [norm(s.name), s]));
  const stationName = (id: number) => stations.find((s) => s.id === id)?.name ?? '';
  // 小类的默认档口（门店模板的新菜没写出品档口时用）
  const { groupStations } = await loadDiningRules(tx);
  // 2026-12-11：这家店的分区与每道菜现在限定的分区（「关联消费分区」一列；门店模板建了新分区以后重读）
  let zones = await storeZones(tx);
  let zoneByName = new Map(zones.map((z) => [norm(z.name), z]));
  const zoneLimits = await loadDishZoneLimits(tx, zones);
  const zoneNames = (ids: readonly number[]) => ids.map((id) => zones.find((z) => z.id === id)?.name ?? '').join('、');
  // 每道菜现在的售卖餐段（「售卖餐段」一列比较有没有变）
  const periodsNow = new Map<number, SalePeriod[] | null>();
  for (const r of await tx<{ id: number; salePeriods: string[] }[]>`SELECT id, sale_periods FROM service_items WHERE sale_periods IS NOT NULL`)
    periodsNow.set(r.id, normalizeSalePeriods(r.salePeriods.filter(isSalePeriod)));
  const periodsText = (p: SalePeriod[] | null | undefined) => (p ? salePeriodsText(p) : '不按餐段');
  // 导入成的草稿还缺什么（dish-drafts.ts）
  const drafts = await loadDishDrafts(tx);
  // 现在的做法、加料、套餐内容（比较有没有变）
  const kids = new Map<number, Kids>();
  const kidsOf = (id: number) => {
    let k = kids.get(id);
    if (!k) kids.set(id, (k = { methods: { options: [], groups: [] }, addons: [], combo: [] }));
    return k;
  };
  for (const m of await tx<{ itemId: number; name: string; groupName: string | null; price: number }[]>`
    SELECT item_id, name, group_name, price FROM dish_methods ORDER BY item_id, sort_no, name`)
    kidsOf(m.itemId).methods.options.push({ name: m.name, group: m.groupName ?? '', price: m.price });
  for (const g of await tx<{ itemId: number; name: string; required: boolean }[]>`SELECT item_id, name, required FROM dish_method_groups ORDER BY item_id, sort_no, name`)
    kidsOf(g.itemId).methods.groups.push({ name: g.name, required: g.required });
  for (const a of await tx<{ itemId: number; addonItemId: number }[]>`SELECT item_id, addon_item_id FROM dish_addons ORDER BY item_id, sort_no, addon_item_id`)
    kidsOf(a.itemId).addons.push(a.addonItemId);
  for (const c of await tx<{ comboItemId: number; itemId: number; quantity: number }[]>`
    SELECT combo_item_id, item_id, quantity FROM dish_combo_items ORDER BY combo_item_id, sort_no, item_id`)
    kidsOf(c.comboItemId).combo.push({ itemId: c.itemId, quantity: c.quantity });

  // 按名称找：菜品（能当加料、放进套餐、按名称对上行）与不是菜品的价目项目（同名的不能再新建）
  const byName = new Map<string, ItemState[]>();
  for (const it of items.values()) byName.set(norm(it.name), [...(byName.get(norm(it.name)) ?? []), it]);
  /** 菜名 → 编号（随新建、改名更新）：加料、套餐内容按它找 */
  const dishIndex = new Map<string, number[]>();
  const indexAdd = (name: string, id: number) => dishIndex.set(norm(name), [...(dishIndex.get(norm(name)) ?? []), id]);
  const indexDrop = (name: string, id: number) =>
    dishIndex.set(
      norm(name),
      (dishIndex.get(norm(name)) ?? []).filter((x) => x !== id),
    );
  for (const it of items.values()) if (isDishState(it)) indexAdd(it.name, it.id);
  const nameNow = new Map<number, string>([...items.values()].map((it) => [it.id, it.name]));
  // 商品库的 SKU 编码（含以前用过的）→ 哪个价目项目（只读：商品库的行由它自己的同步写，这里不锁）
  const itemBySku = colIndex.has(DISH_SKU_COLUMN) ? await sourcesBySkuCode(tx, 'service_item') : new Map<string, SkuHit>();

  // ── 第 0 步：逐行读成「想要的样子」 ──
  const seenTarget = new Map<number, number>();
  const seenNew = new Map<string, number>();
  /** 读一行：twin 给了的是同名的另一道（门店模板按名称对上好几道时，每一道各读一份） */
  const readRow = (r: Sheet['rows'][number], twin?: ItemState): RowPlan => {
    const p: RowPlan = { row: r.row, name: cell(r, '名称'), target: null, problems: [], fields: [], created: false, priceChanged: false, draft: [], notes: [] };
    const bad = (message: string) => p.problems.push(message);
    if (!p.name) bad('名称为空');
    else if (p.name.length > MAX_DISH_NAME) bad(`名称超过 ${MAX_DISH_NAME} 个字`);

    // 找到哪道菜：先看「SKU 编码」（商品库发的，改了名也对得上），再看「编号」，都没写的按名称找
    const skuText = cell(r, DISH_SKU_COLUMN).toUpperCase();
    const idText = cell(r, '编号');
    let bySku: ItemState | null = null;
    if (skuText && !twin) {
      const hit = itemBySku.get(skuText);
      const it = hit ? items.get(Number(hit.sourceKey)) : undefined;
      if (!hit) bad(`SKU 编码 ${skuText} 在商品库里找不到（新菜的 SKU 编码请留空）`);
      else if (!it || !isDishState(it)) bad(`SKU 编码 ${skuText} 不是菜品（是「${it?.name ?? '已删的项目'}」）`);
      else {
        bySku = it;
        if (hit.skuCode !== skuText) p.notes.push(`SKU 编码 ${skuText} 是以前的编码，现在是 ${hit.skuCode}`);
      }
    }
    if (twin) {
      p.target = twin;
      p.sameName = (byName.get(norm(p.name)) ?? []).filter(isDishState).length;
    } else if (idText) {
      const it = /^[0-9]+$/.test(idText) ? items.get(Number(idText)) : undefined;
      if (!it || !isDishState(it)) bad(`编号 ${idText} 不是菜品（新菜的编号请留空）`);
      else if (bySku && bySku.id !== it.id) bad(`SKU 编码 ${skuText} 是「${bySku.name}」，编号 ${idText} 是「${it.name}」，不是同一道菜`);
      else p.target = it;
    } else if (skuText) {
      p.target = bySku;
    } else if (p.name) {
      const same = byName.get(norm(p.name)) ?? [];
      const dishes = same.filter(isDishState);
      if (dishes.length === 1) p.target = dishes[0]!;
      else if (dishes.length > 1 && store) {
        // 门店模板（店主 2026-12-12）：全品类价目表的零点菜品按「2楼零点 / 早餐 / 午餐 / 晚餐」各建一道，同名的有好几道；
        // 门店的菜单一道菜写一行、没有「编号」一列，几道一起照这一行改（价格由价目表管的照旧不改，见第 1 步）
        const sorted = [...dishes].sort((a, b) => a.id - b.id);
        p.target = sorted[0]!;
        p.twins = sorted.slice(1);
        p.sameName = sorted.length;
      } else if (dishes.length > 1) bad(`有 ${dishes.length} 道菜都叫「${p.name}」，请在「编号」一列写明是哪一道`);
      else if (same.length > 0) bad(`价目里已有「${p.name}」，但它不是菜品（没挂出品档口或需要技师）；要当菜品卖，先在后台「餐饮」里给它挂上出品档口`);
    }
    // 门店模板：同一道菜分规格卖的，「规格」一格每行写上、写得不一样，就并成一道（见上）
    const specHint = store ? '（同一道菜分规格卖的，「规格」每行都写上、不要写重）' : '';
    if (p.target) {
      const before = seenTarget.get(p.target.id);
      if (before !== undefined) bad(`与第 ${before} 行是同一道菜${specHint}`);
      else seenTarget.set(p.target.id, r.row);
    } else if (p.name && p.problems.length === 0) {
      const before = seenNew.get(norm(p.name));
      if (before !== undefined) bad(`与第 ${before} 行重名${specHint}`);
      else seenNew.set(norm(p.name), r.row);
    }
    // 这一行是哪道菜都没认出来（名称为空、编号不对、重名……）：后面只看写了的格子对不对，不再按新菜要求必填的几项
    const isNew = !p.target && p.problems.length === 0;
    const known = p.target !== null || isNew;
    // 门店模板的新菜：缺的、写错的不挡这一行（建成草稿，或者那一格不用）
    const lenient = store && isNew;
    const skip = (message: string) => (lenient ? p.notes.push(`${message}，没用上`) : bad(message));

    const category = cell(r, '分类');
    if (category.length > MAX_DISH_CATEGORY) bad(`分类超过 ${MAX_DISH_CATEGORY} 个字`);
    else if (category) p.category = category;

    // 出品口与小类一起看（门店模板只写小类，出品口跟着小类走）
    const outletText = cell(r, '出品口');
    const groupText = cell(r, '小类');
    const storeSlot = cell(r, '小类（门店模板）');
    const current = p.target ? slotOfState(p.target) : null;
    if (store) {
      if (storeSlot) {
        const slot = slotFromStoreCell(storeSlot, outlets);
        if ('slot' in slot) p.slot = slot.slot;
        else if ('create' in slot) p.newGroup = slot.create;
        else if (lenient) addDraft(p, '小类', slot.error);
        else bad(slot.error);
        // 新菜的价目分类也写它（已有的菜价目分类不改）
        if (isNew && !p.category) p.category = storeSlot.slice(0, MAX_DISH_CATEGORY);
        p.slotHint = storeSlot;
      } else if (lenient) addDraft(p, '小类', '分类没写');
    } else if (outletText || groupText) {
      const outlet = outletText ? parseSheetOutlet(outletText) : (current?.outlet ?? null);
      if (outletText && !outlet) bad(`出品口「${outletText}」不认识（写餐厅、水吧或果吧）`);
      else if (!outlet) bad('新菜只写了小类，没写出品口');
      else if (!outletNeedsGroup(outlet)) {
        if (groupText) bad(`${DINING_OUTLET_LABELS[outlet]}不分小类，小类请留空`);
        else p.slot = { outlet, group: '' };
      } else {
        const group = groupText || (current?.outlet === outlet ? current.group : '');
        if (!group) bad(`${DINING_OUTLET_LABELS[outlet]}要写小类（${groupsOf(outlet).join('、')}）`);
        else if (!groupsOf(outlet).includes(group)) bad(`${DINING_OUTLET_LABELS[outlet]}没有「${group}」这个小类（有 ${groupsOf(outlet).join('、')}）`);
        else p.slot = { outlet, group };
      }
    } else if (isNew) bad('新菜要写出品口（餐厅、水吧或果吧）');

    const stationText = cell(r, '档口');
    if (stationText) {
      const st = stationByName.get(norm(stationText));
      if (st) p.stationId = st.id;
      else if (lenient) p.stationMiss = stationText;
      else bad(`档口「${stationText}」不存在（先在后台「餐饮 → 出品档口与菜品」里建）`);
    } else if (lenient) {
      // 门店模板：出品档口空着的新菜用这个小类的默认档口（小类建完再挑，见下面）
      p.stationMiss = '';
    } else if (isNew && !store) bad('新菜要写档口');

    // 规格并成一道（见上）：菜价按最便宜的那个规格，规格成必选的做法组「规格」、贵的按差价加价；这道菜原来的别的做法留着
    const specGroup = specRows.get(r);
    let specBase: number | null = null;
    if (specGroup && known && p.problems.length === 0) {
      const list = specGroup.map((g) => {
        const text = cell(g, DISH_TIER_COLUMNS.standard);
        return { row: g.row, name: specOf(g), text, price: text ? parseSheetPrice(text) : null };
      });
      const rowsText = list.map((s) => s.row).join('、');
      const wrongName = list.find((s) => s.name.length > MAX_DISH_METHOD_LENGTH || /[+＋:：、；;，,]/.test(s.name));
      const priced = list.flatMap((s) => (s.price === null ? [] : [s.price]));
      const base = priced.length ? Math.min(...priced) : null;
      const opts: DishMethodOption[] = list.map((s) => ({ name: s.name, group: DISH_SPEC_GROUP, price: base === null || s.price === null ? 0 : s.price - base }));
      const now = p.target ? kidsOf(p.target.id).methods : { options: [], groups: [] };
      const keepOptions = now.options.filter((o) => o.group !== DISH_SPEC_GROUP);
      const keepGroups = now.groups.filter((g) => g.name !== DISH_SPEC_GROUP);
      const clash = opts.find((o) => keepOptions.some((k) => k.name === o.name));
      const pricey = opts.find((o) => o.price > MAX_DISH_METHOD_PRICE);
      // 价目表管价的（店主 2026-11-24 价目只认价目表）：菜价照价目表不改，贵的规格按差价加价只在最便宜的规格正好是价目表的价时才对；
      // 对不上的不并规格（底价是价目表的、加价按表里的算，点大杯收的钱两边都对不上），这道菜原来的做法不动
      const linkedBase = p.target && priceLinked.has(p.target.id) ? (p.target.prices.find((x) => x.tier === 'standard')?.price ?? null) : undefined;
      if (linkedBase !== undefined && base !== null && opts.some((o) => o.price > 0) && base !== linkedBase) {
        p.notes.push(
          `价格由「全品类价目表」管（标准 ${linkedBase === null ? '没定价' : formatYuan(linkedBase)}），表里最便宜的规格 ${formatYuan(base)} 对不上：第 ${rowsText} 行的规格没并进去，点单照价目表的价；` +
            `要分规格卖，先在 后台 → 价目与套餐 → 全品类价目表 里把价改成 ${formatYuan(base)} 再导一次`,
        );
      } else if (wrongName) bad(`第 ${rowsText} 行按规格并成一道：规格「${wrongName.name}」当不了点单时选的规格（最多 ${MAX_DISH_METHOD_LENGTH} 个字，不带加号、冒号、顿号）`);
      else if (clash) bad(`第 ${rowsText} 行按规格并成一道：规格「${clash.name}」和这道菜已有的做法重名`);
      else if (pricey) bad(`第 ${rowsText} 行按规格并成一道：规格「${pricey.name}」比最便宜的贵出 ${formatYuan(pricey.price)}，点单时最多加价 ${formatYuan(MAX_DISH_METHOD_PRICE)}`);
      else if (opts.length + keepOptions.length > MAX_DISH_METHODS) bad(`第 ${rowsText} 行按规格并成一道：规格和做法加起来最多 ${MAX_DISH_METHODS} 种`);
      else if (keepGroups.length + 1 > MAX_DISH_METHOD_GROUPS) bad(`第 ${rowsText} 行按规格并成一道：做法最多分 ${MAX_DISH_METHOD_GROUPS} 组，这道菜已经满了`);
      else {
        p.methods = { options: [...opts, ...keepOptions], groups: [{ name: DISH_SPEC_GROUP, required: true }, ...keepGroups] };
        specBase = base;
        p.specNote = `第 ${rowsText} 行按规格并成一道，点单时选${list.map((s) => s.name).join(' / ')}；别的格子按第 ${r.row} 行`;
        for (const s of list) if (s.price === null && base !== null) p.notes.push(`规格「${s.name}」${s.text ? `的价格「${s.text}」不是金额` : '没写价格'}，先不加价`);
      }
    }

    // 价格：空着不改，「无」去掉这一档（并成一道的标准价是最便宜的那个规格；规格都没写价的当没写）
    let prices: TierPrice[] = p.target ? [...p.target.prices] : [];
    let priceTouched = false;
    for (const tier of PRICE_TIERS) {
      if (specGroup && tier === 'standard') {
        // 并成一道的：标准价直接用最便宜的那个规格（分）；规格都没写价的当这一格没写
        if (specBase === null) continue;
        priceTouched = true;
        prices = [...prices.filter((x) => x.tier !== tier), { tier, price: specBase }];
        continue;
      }
      const text = cell(r, DISH_TIER_COLUMNS[tier]);
      if (!text) continue;
      priceTouched = true;
      prices = prices.filter((x) => x.tier !== tier);
      if (text === DISH_SHEET_CLEAR) continue;
      const price = parseSheetPrice(text);
      if (price === null) {
        const message = `${store ? '价格' : DISH_TIER_COLUMNS[tier]}「${text}」不是有效的金额（写元，最多两位小数）`;
        if (lenient) p.notes.push(message);
        else bad(message);
      } else prices.push({ tier, price });
    }
    prices = PRICE_TIERS.flatMap((tier) => prices.filter((x) => x.tier === tier));
    if (prices.length === 0 && lenient) {
      // 门店模板的新菜没写价：先记 1 分（价格表不收 0），草稿、先下架，菜品表上显示「未定价」
      addDraft(p, '价格');
      p.prices = [{ tier: 'standard', price: DISH_DRAFT_PRICE }];
    } else if (prices.length === 0 && known) bad(isNew ? '新菜至少要写一档价格' : '不能把价格全去掉（至少留一档）');
    else if (priceTouched || isNew) p.prices = prices;

    const status = parseSheetStatus(cell(r, '状态'));
    if (status === null) skip(`${store ? '售卖状态' : '状态'}「${cell(r, '状态')}」不认识（写${store ? '在售或停售' : '上架或下架'}）`);
    else if (status !== undefined) p.active = status;

    const methodsText = cell(r, '做法');
    if (methodsText) {
      // 8.1.17：分组的写「辣度（必选）：微辣、中辣+2」，几段用「；」隔开；只写名字的（8.1.15 的导出）照样认
      const parsed = methodsText === DISH_SHEET_CLEAR ? { options: [], groups: [] } : parseMethodsCell(methodsText);
      if ('error' in parsed) bad(`做法：${parsed.error}`);
      else {
        const long = parsed.options.find((m) => m.name.length > MAX_DISH_METHOD_LENGTH || /[\s+＋:：]/.test(m.name));
        const longGroup = parsed.groups.find((g) => g.name.length > MAX_DISH_METHOD_GROUP_LENGTH || /\s/.test(g.name));
        const pricey = parsed.options.find((m) => m.price > MAX_DISH_METHOD_PRICE);
        if (long) bad(`做法「${long.name}」太长或带了空格（一种做法最多 ${MAX_DISH_METHOD_LENGTH} 个字）`);
        else if (longGroup) bad(`做法的组「${longGroup.name}」太长或带了空格（组名最多 ${MAX_DISH_METHOD_GROUP_LENGTH} 个字）`);
        else if (pricey) bad(`做法「${pricey.name}」最多加价 ¥${MAX_DISH_METHOD_PRICE / 100}`);
        else if (parsed.options.length > MAX_DISH_METHODS) bad(`做法最多 ${MAX_DISH_METHODS} 种`);
        else if (parsed.groups.length > MAX_DISH_METHOD_GROUPS) bad(`做法最多分 ${MAX_DISH_METHOD_GROUPS} 组`);
        else p.methods = parsed;
      }
    }
    const addonsText = cell(r, '加料');
    if (addonsText) {
      const list = addonsText === DISH_SHEET_CLEAR ? [] : splitSheetList(addonsText);
      if (list.length > MAX_DISH_ADDONS) bad(`加料最多 ${MAX_DISH_ADDONS} 种`);
      else p.addonNames = list;
    }
    const comboText = cell(r, '套餐内容');
    if (comboText) {
      const parts = comboText === DISH_SHEET_CLEAR ? [] : splitSheetList(comboText).map((t) => ({ text: t, part: parseComboPart(t) }));
      const wrong = parts.find((x) => !x.part);
      if (wrong) bad(`套餐内容「${wrong.text}」看不懂（写「菜名×份数」，份数 1–99）`);
      else if (parts.length > MAX_COMBO_ITEMS) bad(`一个套餐最多含 ${MAX_COMBO_ITEMS} 样`);
      else if (new Set(parts.map((x) => norm(x.part!.name))).size !== parts.length) bad('套餐内容里同一道菜写了两次');
      else p.comboParts = parts.map((x) => x.part!);
    }
    // 2026-12-11：关联消费分区（空着不改；「所有分区」去掉限制）
    const zonesCell = cell(r, '关联消费分区');
    if (zonesCell) {
      const parsed = parseZonesCell(zonesCell);
      const unknown = parsed === 'all' ? [] : parsed.filter((n) => !zoneByName.has(norm(n)));
      // 门店模板：还没有的分区导入时建（建完再对成编号，见下面）
      if (unknown.length && store && parsed !== 'all') p.zoneNames = parsed;
      else if (unknown.length) {
        bad(`分区${unknown.map((n) => `「${n}」`).join('')}不存在（${zones.length ? `有 ${zones.map((z) => z.name).join('、')}` : '还没有分区'}；分区在「餐饮设置 → 分区」里加）`);
      } else p.zoneIds = parsed === 'all' ? [] : zones.filter((z) => parsed.some((n) => norm(n) === norm(z.name))).map((z) => z.id);
    }
    // 售卖餐段（空着不改；「无」不按餐段卖）
    const periodsCell = cell(r, '售卖餐段');
    if (periodsCell) {
      const parsed = parseSalePeriodsCell(periodsCell);
      if ('error' in parsed) skip(parsed.error);
      else p.salePeriods = parsed.periods;
    }
    return p;
  };
  const plans: RowPlan[] = [];
  for (const r of rows) {
    const p = readRow(r);
    plans.push(p);
    // 同名的另几道各读一份（这一行认不出、有问题的整行跳过，另几道也不读）
    if (!p.problems.length) for (const t of p.twins ?? []) plans.push(readRow(r, t));
  }

  // ── 门店模板：建还没有的小类、分区，把新菜缺的几样补成草稿 ──
  const newGroups: DishImportNewGroup[] = [];
  const newZones: string[] = [];
  if (store) {
    newGroups.push(...(await createGroups(tx, ctx, plans, outlets, opts.groupOutlets ?? {})));
    if (newGroups.some((g) => !g.error)) outlets = await loadDiningOutlets(tx);
    const zoneErrors = new Map<string, string>();
    newZones.push(...(await createZones(tx, ctx, plans, zones, zoneErrors)));
    if (newZones.length) {
      zones = await storeZones(tx);
      zoneByName = new Map(zones.map((z) => [norm(z.name), z]));
    }
    // 分区：建完以后对成编号；建不了的——新菜成草稿（只限在建得了的那几个），已有的菜这一行跳过
    for (const p of plans) {
      if (p.problems.length || !p.zoneNames) continue;
      const names = p.zoneNames;
      const missing = names.filter((n) => !zoneByName.has(norm(n)));
      const ids = zones.filter((z) => names.some((n) => norm(n) === norm(z.name))).map((z) => z.id);
      if (missing.length === 0) p.zoneIds = ids;
      else {
        const why = `分区${missing.map((n) => `「${n}」`).join('')}建不了：${[...new Set(missing.map((n) => zoneErrors.get(norm(n)) ?? '请先在「餐饮设置 → 分区」里加'))].join('；')}`;
        if (p.target) p.problems.push(why);
        else {
          addDraft(p, '分区', why);
          p.zoneIds = ids;
        }
      }
    }
    const activeStations = stations.filter((st) => st.active);
    for (const p of plans) {
      if (p.problems.length || p.target) continue;
      // 小类定不下来的先放在那一处的第一个小类（分类一格写了哪一处的就放那一处，不然按分类、没写的按菜名猜餐厅还是水吧）
      if (!p.slot) {
        const hint = p.slotHint ?? '';
        const outlet = (['water', 'restaurant', 'fruit'] as const).find((o) => hint.includes(DINING_OUTLET_LABELS[o])) ?? guessGroupOutlet(hint || p.name);
        p.slot = { outlet, group: groupsOf(outlet)[0] ?? '' };
      }
      if (p.stationId === undefined) {
        const def = stations.find((st) => st.id === groupStations?.[slotKey(p.slot!)] && st.active);
        if (def) {
          p.stationId = def.id;
          if (p.stationMiss) p.notes.push(`出品档口「${p.stationMiss}」不存在，先用「${slotLabel(p.slot)}」的默认档口「${def.name}」`);
        } else if (activeStations[0]) {
          p.stationId = activeStations[0].id;
          addDraft(p, '出品档口', p.stationMiss ? `出品档口「${p.stationMiss}」不存在` : `出品档口没写，「${slotLabel(p.slot)}」也没设默认档口`);
        } else p.problems.push('还没有启用的出品档口：先在后台「餐饮 → 出品档口与菜品」里建一个');
      }
      // 草稿先下架（补齐以前不能上架）
      if (p.draft.length) p.active = false;
    }
  }

  /** 一行的写入放在保存点里：被拒绝（规矩、权限）的记下原因、只回滚这一行；别的错误照旧抛出 */
  const attempt = async (p: RowPlan, fn: (sp: Tx) => Promise<void>) => {
    try {
      await tx.savepoint((sp) => fn(sp));
      return true;
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      p.problems.push(error.message);
      return false;
    }
  };
  /** 每道菜现在的样子（随这次导入的写入更新）：第二步改加料、套餐内容时别的项照它带 */
  const fieldsNow = new Map<number, DishFieldsData>();
  const fieldsOf = (it: ItemState): DishFieldsData => {
    const k = kidsOf(it.id);
    return {
      name: it.name,
      category: it.category,
      slot: slotKey(slotOfState(it)),
      stationId: it.stationId!,
      imageId: it.dishImageId,
      methods: k.methods.options.map((m) => ({ ...m })),
      methodGroups: k.methods.groups.map((g) => ({ ...g })),
      addons: [...k.addons],
      combo: k.combo.map((c) => ({ ...c })),
    };
  };

  // ── 第 1 步：新建；已有的改名称、分类、出品口、档口、做法、价格、上下架 ──
  for (const p of plans) {
    if (p.problems.length) continue;
    if (!p.target) {
      const f: DishFieldsData = {
        name: p.name,
        category: p.category ?? '',
        slot: slotKey(p.slot!),
        stationId: p.stationId!,
        imageId: null,
        methods: p.methods?.options ?? [],
        methodGroups: p.methods?.groups ?? [],
        addons: [],
        combo: [],
      };
      const active = p.active ?? true;
      const zoneIds = p.zoneIds ?? [];
      const ok = await attempt(p, async (sp) => {
        p.itemId = await createDishTx(
          sp,
          ctx,
          { ...f, zoneIds, salePeriods: p.salePeriods, prices: p.prices!, active },
          { reason: p.draft.length ? '导入新建（草稿）' : '导入新建', source: 'import' },
        );
        if (p.draft.length) await writeDishDrafts(sp, new Map([[p.itemId, p.draft]]), ctx.actor.id);
      });
      if (!ok) continue;
      p.created = true;
      p.fields.push(
        `${slotLabel(p.slot!)} · ${stationName(p.stationId!)} · ${p.draft.includes('价格') ? '未定价' : pricesText(p.prices!)}${active ? '' : ' · 下架'}${f.methods.length ? ` · 做法 ${methodsTextOf(f)}` : ''}` +
          (zoneIds.length ? ` · 只在${zoneNames(zoneIds)}能点` : '') +
          (p.salePeriods ? ` · 售卖餐段 ${periodsText(p.salePeriods)}` : ''),
      );
      fieldsNow.set(p.itemId!, f);
      indexAdd(p.name, p.itemId!);
      nameNow.set(p.itemId!, p.name);
      continue;
    }
    const cur = p.target;
    p.itemId = cur.id;
    const base = fieldsOf(cur);
    const next: DishFieldsData = {
      ...base,
      name: p.name,
      category: p.category ?? base.category,
      slot: p.slot ? slotKey(p.slot) : base.slot,
      stationId: p.stationId ?? base.stationId,
      methods: p.methods?.options ?? base.methods,
      methodGroups: p.methods?.groups ?? base.methodGroups,
      zoneIds: p.zoneIds,
      salePeriods: p.salePeriods,
    };
    const zonesNow = zoneLimits.get(cur.id) ?? [];
    const zonesChanged = p.zoneIds !== undefined && zoneNames(p.zoneIds) !== zoneNames(zonesNow);
    const periodsChanged = p.salePeriods !== undefined && periodsText(p.salePeriods) !== periodsText(periodsNow.get(cur.id));
    const basicChanged =
      next.name !== base.name ||
      next.category !== base.category ||
      next.slot !== base.slot ||
      next.stationId !== base.stationId ||
      methodsTextOf(next) !== methodsTextOf(base) ||
      zonesChanged ||
      periodsChanged;
    let diff = p.prices ? priceDiff(cur.prices, p.prices) : [];
    // 门店模板：价格由「全品类价目表」管的菜（店主 2026-11-24 价目只认价目表），表里的价格那一格不用、别的照改，预览上写明（店主 2026-12-12）
    if (store && diff.length && priceLinked.has(cur.id)) {
      p.notes.push(`价格由「全品类价目表」管，表里的价格没用上（${diff.map(priceChangeText).join('，')}；要改价到 后台 → 价目与套餐 → 全品类价目表）`);
      diff = [];
      delete p.prices;
    }
    // 草稿：这一行写了小类、出品档口、分区的，那几样算补齐；还缺东西的不上架（门店模板这一格不用，原来的表照旧被拒绝）
    const supplied: DishDraftField[] = [...(p.slot ? (['小类'] as const) : []), ...(p.stationId !== undefined ? (['出品档口'] as const) : []), ...(p.zoneIds !== undefined ? (['分区'] as const) : [])];
    const storedDraft = drafts.get(cur.id) ?? [];
    const filled = storedDraft.filter((f) => supplied.includes(f));
    if (store && p.active === true && !cur.active) {
      const left = effectiveDraft(
        storedDraft.filter((f) => !filled.includes(f)),
        { prices: p.prices ?? cur.prices, slot: p.slot ?? slotOfState(cur) },
        groupStations,
      );
      if (left.length) {
        p.notes.push(`还是草稿（缺${left.join('、')}），先不上架`);
        delete p.active;
      }
    }
    const activeChanged = p.active !== undefined && p.active !== cur.active;
    if (!basicChanged && diff.length === 0 && !activeChanged && filled.length === 0) {
      fieldsNow.set(cur.id, base);
      continue;
    }
    // 第 2 步再改加料、套餐内容时分区、售卖餐段不用再带（这一步已经写了）
    const after: DishFieldsData = { ...next, zoneIds: undefined, salePeriods: undefined };
    const fields: string[] = [];
    const ok = await attempt(p, async (sp) => {
      if (basicChanged) for (const c of await updateDishTx(sp, ctx, cur.id, next)) fields.push(`${c.label} ${c.before} → ${c.after}`);
      if (diff.length) {
        const r = await changeDishPriceTx(sp, ctx, cur.id, p.prices!, { reason, source: 'import' });
        fields.push(...r.diff.map(priceChangeText));
      }
      if (filled.length) {
        await clearDishDraft(sp, cur.id, filled, ctx.actor.id);
        fields.push(`草稿补上了${filled.join('、')}`);
      }
      if (activeChanged && (await setDishActiveTx(sp, ctx, cur.id, p.active!)).changed) fields.push(p.active ? '下架 → 上架' : '上架 → 下架');
    });
    if (!ok) continue;
    p.fields.push(...fields);
    p.priceChanged = diff.length > 0;
    fieldsNow.set(cur.id, after);
    if (next.name !== base.name) {
      indexDrop(base.name, cur.id);
      indexAdd(next.name, cur.id);
      nameNow.set(cur.id, next.name);
    }
  }

  // ── 第 2 步：加料、套餐内容（按菜名找，这份表里新建的也能用） ──
  for (const p of plans) {
    if (p.problems.length || p.itemId === undefined || (p.addonNames === undefined && p.comboParts === undefined)) continue;
    const id = p.itemId;
    const resolve = (name: string, what: string): number | null => {
      const hit = dishIndex.get(norm(name)) ?? [];
      if (hit.length === 1) return hit[0]!;
      p.problems.push(hit.length === 0 ? `${what}里的「${name}」不是菜品（先在这份表里或菜品管理里建好）` : `${what}里的「${name}」有 ${hit.length} 道同名的菜，分不清是哪一道`);
      return null;
    };
    const base = fieldsNow.get(id)!;
    const addons = p.addonNames?.map((n) => resolve(n, '加料'));
    const combo = p.comboParts?.map((c) => ({ itemId: resolve(c.name, '套餐内容'), quantity: c.quantity }));
    p.refIds = [...(addons ?? []), ...(combo ?? []).map((c) => c.itemId)].filter((x): x is number => x !== null);
    if (p.problems.length) continue;
    const next: DishFieldsData = {
      ...base,
      addons: (addons as number[] | undefined) ?? base.addons,
      combo: (combo as { itemId: number; quantity: number }[] | undefined) ?? base.combo,
    };
    if (new Set(next.addons).size !== next.addons.length) {
      p.problems.push('加料里同一道菜写了两次');
      continue;
    }
    const same = next.addons.join(',') === base.addons.join(',') && next.combo.map((c) => `${c.itemId}×${c.quantity}`).join(',') === base.combo.map((c) => `${c.itemId}×${c.quantity}`).join(',');
    if (same) continue;
    const fields: string[] = [];
    const ok = await attempt(p, async (sp) => {
      for (const c of await updateDishTx(sp, ctx, id, next)) fields.push(`${c.label} ${c.before} → ${c.after}`);
    });
    if (!ok) continue;
    // 新建的那一行：加料、套餐内容接在「新建」那一句后面
    if (p.created) {
      if (next.addons.length) p.fields.push(`加料 ${next.addons.map((a) => nameNow.get(a)).join('、')}`);
      if (next.combo.length) p.fields.push(`套餐内容 ${partsText(next.combo.map((c) => ({ name: nameNow.get(c.itemId) ?? '', quantity: c.quantity })))}`);
    } else p.fields.push(...fields);
    fieldsNow.set(id, next);
  }

  const issues: DishImportIssue[] = plans.flatMap((p) => p.problems.map((message) => ({ row: p.row, message })));
  // 门店模板：没有要改的那几行，有格子没用上的（价格由价目表管、写错的状态……）也列出来
  const remarks: DishImportIssue[] = plans
    .filter((p) => p.problems.length === 0 && p.fields.length === 0 && p.notes.length > 0)
    .flatMap((p) => p.notes.map((note) => ({ row: p.row, message: `「${p.name}」${note}` })));
  const changes: DishImportChange[] = plans
    .filter((p) => p.problems.length === 0 && p.fields.length > 0)
    .map((p) => ({
      row: p.row,
      name: p.name,
      action: p.created ? ('create' as const) : ('update' as const),
      fields: p.fields,
      ...(p.created && p.draft.length ? { draft: p.draft } : {}),
      ...(p.notes.length || p.sameName || p.specNote
        ? { notes: [...(p.sameName ? [`同名的菜有 ${p.sameName} 道，一起照这一行改（这一道编号 ${p.itemId}）`] : []), ...(p.specNote ? [p.specNote] : []), ...p.notes] }
        : {}),
    }));
  const createCount = changes.filter((c) => c.action === 'create').length;
  const updateCount = changes.length - createCount;
  // 摘要带上要改的那几道菜（与它们按菜名找到的加料、套餐内容）开始时的版本（8.1.16，Codex 审查 d12390f 的 P1）：
  // 预览以后它们被改过——哪怕又改回了原样——摘要就不一样，晚到的生效请求被拒绝（IMPORT_CHANGED），不会把别人刚定下的又改一遍
  const revs = [...new Set(plans.filter((p) => p.problems.length === 0 && p.fields.length > 0).flatMap((p) => [...(p.target ? [p.target.id] : []), ...(p.refIds ?? [])]))]
    .filter((id) => items.has(id))
    .sort((a, b) => a - b)
    .map((id) => `${id}:${items.get(id)!.rev}`);
  return {
    rowCount: sheet.rows.length,
    createCount,
    updateCount,
    unchangedCount: plans.filter((p) => p.problems.length === 0 && p.fields.length === 0).length,
    priceChangeCount: plans.filter((p) => p.problems.length === 0 && p.priceChanged).length,
    issues,
    changes,
    ...(ignoredColumns.length ? { ignoredColumns } : {}),
    ...(remarks.length ? { remarks } : {}),
    // 门店模板：跳过的行、建的小类与分区也算进摘要（预览以后它们变了，生效被拒绝、请重新预览）
    ...(store ? { lenient: true, draftCount: changes.filter((c) => c.draft).length, newGroups, newZones } : {}),
    planHash: hashRequest({ changes, rowCount: sheet.rows.length, revs, ...(store ? { issues, newGroups, newZones } : {}) }),
  };
}

/** 回滚用：预览把整份跑一遍以后抛它，事务回滚，结果带出来 */
class PreviewDone extends Error {
  constructor(readonly result: Omit<DishImportPreview, 'fileName'>) {
    super('preview');
  }
}

/** 预览：照生效的做法跑一遍再回滚，什么都不写 */
export async function previewDishImport(deps: Deps, raw: unknown, ctx: OpContext): Promise<DishImportPreview> {
  const f = parse(FileInput, raw);
  const sheet = readSheet(f);
  try {
    await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      await lockDishLedger(tx);
      throw new PreviewDone(await runImport(tx, ctx, sheet, '（预览）', { groupOutlets: f.groupOutlets }));
    });
  } catch (error) {
    if (error instanceof PreviewDone) return { fileName: f.fileName, ...error.result };
    throw error;
  }
  throw new Error('菜品导入预览没有结果');
}

/**
 * 生效：整份在一个事务里；有一行有问题就整份不写（门店模板跳过有问题的行、别的照导）；
 * 与预览时算出来的不一样（菜品被改过、文件换过、预览上换了新小类放哪）拒绝
 */
export async function applyDishImport(deps: Deps, raw: unknown, ctx: OpContext): Promise<DishImportResult> {
  const { clientKey: key, ...f } = parse(ApplyInput, raw);
  const run = await runDishOp<Omit<DishImportResult, 'replayed'>>(deps, { key, opType: 'import', requestHash: hashRequest(f), staffId: ctx.actor.id }, async (tx) => {
    const r = await runImport(tx, ctx, readSheet(f), f.reason || '菜品导入', { groupOutlets: f.groupOutlets });
    if (r.issues.length && (!r.lenient || r.changes.length === 0)) {
      throw unprocessable(
        'IMPORT_INVALID',
        `有 ${r.issues.length} 处要先改好才能导入：${r.issues
          .slice(0, 3)
          .map((i) => `第 ${i.row} 行 ${i.message}`)
          .join('；')}`,
        { issues: r.issues },
      );
    }
    if (r.planHash !== f.planHash) throw conflict('IMPORT_CHANGED', '预览以后菜品有变化（或文件换过），请重新预览再生效');
    if (r.changes.length === 0) throw unprocessable('IMPORT_NOTHING', '这份表和现在的菜品一样，没有要改的');
    if (r.priceChangeCount > 0 && f.reason.length < 2) throw badRequest('这份表里有改价，请填写改价原因（至少 2 个字）');
    const skipped = new Set(r.issues.map((i) => i.row)).size;
    const result = {
      created: r.createCount,
      updated: r.updateCount,
      unchanged: r.unchangedCount,
      priceChanges: r.priceChangeCount,
      ...(r.lenient ? { drafts: r.draftCount ?? 0, skipped } : {}),
    };
    const made = [
      r.draftCount ? `其中草稿 ${r.draftCount} 道（先下架）` : '',
      skipped ? `跳过 ${skipped} 行` : '',
      r.newGroups?.some((g) => !g.error)
        ? `新建小类 ${r.newGroups
            .filter((g) => !g.error)
            .map((g) => `${DINING_OUTLET_LABELS[g.outlet]}·${g.name}`)
            .join('、')}`
        : '',
      r.newZones?.length ? `新加分区 ${r.newZones.join('、')}` : '',
    ].filter(Boolean);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'dishes_imported',
      targetType: 'item',
      detail: {
        fileName: f.fileName,
        ...result,
        reason: f.reason,
        changes: r.changes.slice(0, 50),
        ...(skipped ? { skippedRows: r.issues.slice(0, 50) } : {}),
        summary:
          `导入菜品（${f.fileName}）：新建 ${r.createCount} 道、修改 ${r.updateCount} 道${r.priceChangeCount ? `（其中改价 ${r.priceChangeCount} 道：${f.reason}）` : ''}${made.length ? `；${made.join('；')}` : ''}`.slice(
            0,
            500,
          ),
      },
      ip: ctx.ip,
    });
    return { itemId: null, result };
  });
  return { ...run.result, replayed: run.replayed };
}

/** 下载模板：门店的《菜品和奶茶导入模板》原样（一张「菜品」表，30 列；前 5 列必填、深红表头，后面选填、深灰表头） */
export function dishStoreTemplate(): Buffer {
  return buildWorkbook([
    {
      name: DISH_STORE_TEMPLATE_SHEET,
      widths: [...DISH_STORE_TEMPLATE_WIDTHS],
      rows: [{ height: 18.5, cells: DISH_STORE_TEMPLATE_HEADERS.map((v, i) => ({ v, style: i < DISH_STORE_TEMPLATE_REQUIRED ? ('banner' as const) : ('bannerGrey' as const) })) }],
    },
  ]);
}

export function registerDishImportRoutes(app: FastifyInstance, deps: Deps) {
  // 导入会新建、会改菜：要有三个出品口里任一项维护权限才进得来；每一行再按那道菜的出品口核对，改价、新建的还要「定价与改价」
  const manage = guardAny(...Object.values(DISH_OUTLET_PERMISSIONS));
  const bodyLimit = 8_000_000;
  app.get('/api/dining/dishes/import/template', { preHandler: manage }, async (_req, reply) => {
    attachment(reply, DISH_STORE_TEMPLATE_FILE, XLSX_TYPE);
    return reply.send(dishStoreTemplate());
  });
  app.post('/api/dining/dishes/import/preview', { preHandler: manage, bodyLimit }, async (req) => previewDishImport(deps, req.body, ctxOf(req)));
  app.post('/api/dining/dishes/import', { preHandler: manage, bodyLimit }, async (req) => applyDishImport(deps, req.body, ctxOf(req)));
}
