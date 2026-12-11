// 商品库导入（店主 2026-12-11：「在商品库里用一张 Excel 导入、修改所有商品」，docs/PRODUCT_LIBRARY.md 第 7 节）。
//
// 表就是商品库导出的「商品清单」：改完原样导回来，新商品在最后加一行（登记号、SKU 编码留空）。先预览再导入：
//   · 已有的按「登记号」或「SKU 编码」（以前的编码也认）对上；能改什么看它是哪一类（导出的「导入能改」一列）：
//       - 所有商品：类目（换一级类目要多确认一句、换新编码，价目表发的编码不能换一级）、建档备注；
//       - 消费项目（康美、零售、菜品等）：名称、各档价格、在用 / 停用，与后台价目的保存同一套核对（updateItemTx）——
//         对接了全品类价目表的不改价、价目表建的不改名，菜品的改价进改价记录，导入的菜品草稿补齐以前不能上架；
//       - 门票、充值套餐、次卡、券、管家套餐、价目表条目：名称、价格、状态在各自的页面改，这几格改了的在预览上写「没用上」。
//   · 新商品（两样编号都空着）：放在康美理疗、零售商品或门店自己加的一级下面的建成消费项目，导入时就取号、归到写的类目；
//     别的一级有自己的必填项（出品档口、时段、赠金……），在各自的页面建（PRODUCT_CREATE_ELSEWHERE），一分钟内自动进商品库。
//   · 格子空着是不改；备注、某一档价格写「无」是清掉。有问题的行跳过、别的照导（预览上逐行写明）。
//
// 不带操作编号（与商品库别的操作、后台价目的保存一样是配置类的写入，不动钱、不动单据），靠预览的摘要挡重复：
//   摘要里带着要改的商品与消费项目的版本、新商品的名称；导入成功以后同一份再提，算出来的不一样（版本变了、新商品已经有了同名的），
//   被拒绝（IMPORT_CHANGED）——不会做两遍；晚到的旧请求也叠不到后来的修改上。没收到结果时页面重新读清单，让人先核对再决定要不要重做。
//
// 加锁（docs/LOCKING.md「商品库」）：商品库的咨询锁 → 要改的消费项目（按编号升序 FOR UPDATE，与后台价目的保存同一批行）
//   → 要改的商品行（按编号升序 FOR UPDATE）→ 重新对一遍、核对摘要 → 写消费项目（新建、修改、改价记录）→ 取号计数行（按 sheet 升序，最后锁）
//   → 写商品库自己的行与改动记录。事务里没有对外调用。

import { z } from 'zod';
import { PRICE_TIERS, sortTiers, type PriceTier, type TierPrice } from '@shared/catalog';
import { parseSheetPrice, priceChangeText, priceDiff } from '@shared/dishes';
import { formatYuan } from '@shared/money';
import {
  categoryPath,
  createNeedsTechnician,
  otherCategoryCode,
  PRODUCT_CREATE_ELSEWHERE,
  PRODUCT_CREATE_ROOTS,
  PRODUCT_IMPORT_MAX_ROWS,
  PRODUCT_NOTE_MAX,
  PRODUCT_SHEET,
  PRODUCT_SHEET_CLEAR,
  PRODUCT_SOURCE_LABELS,
  PRODUCT_TIER_COLUMNS,
  skuPrefixOf,
  type LibraryCategory,
  type ProductEditable,
  type ProductImportChange,
  type ProductImportIssue,
  type ProductImportPreview,
  type ProductImportResult,
  type ProductSourceKind,
} from '@shared/product-library';
import type { ServiceItem } from '@shared/types';
import type { Db } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { AppError, conflict, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { readSheet, type Sheet } from '../../lib/sheet-read';
import { withTx } from '../../lib/tx';
import { parse } from '../../lib/validate';
import { createItemTx, loadItems, updateItemTx, type ItemData } from '../catalog';
import { assertDraftComplete, loadDishDrafts } from '../dish-drafts';
import { loadSources, snapshotName, sourceId, type SourceProduct } from './sources';
import { CodeCounters, loadCategoryRows, lockLibrary, writeChanges, type CategoryRow, type ChangeRow } from './sync';

const FileInput = z
  .object({
    fileName: z.string('请选择文件').trim().min(1, '请选择文件').max(200, '文件名太长'),
    csv: z.string().max(6_000_000, '文件太大').optional(),
    xlsxBase64: z.string().max(12_000_000, '文件太大').optional(),
  })
  .refine((f) => (f.csv === undefined) !== (f.xlsxBase64 === undefined), '请选择一个 CSV 或 Excel 文件');
const ApplyInput = FileInput.and(
  z.object({
    planHash: z.string('请先预览').regex(/^[0-9a-f]{64}$/, '请先预览'),
    /** 有换一级类目（换编码）的：页面上勾了「确认换编码」 */
    allowRecode: z.boolean().default(false),
  }),
);

/** 消费项目名称最多几个字（同后台价目） */
const ITEM_NAME_MAX = 32;
/** 消费项目分类最多几个字（同后台价目） */
const ITEM_CATEGORY_MAX = 16;
const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase();

/** 读表：整份导出（四张表）读「商品清单」那一张；只有一张的读第一张认得出表头的 */
function readProductSheet(f: { csv?: string; xlsxBase64?: string }): Sheet {
  return readSheet(f, { sheetName: PRODUCT_SHEET, anySheet: true, findHeader: (cells) => cells.some((c) => ['登记号', 'SKU 编码', '类目编码'].includes(headerKey(c))) });
}

/** 表头认法：去空格，「SKU编码」「sku 编码」都是「SKU 编码」，「资深价」就是「优选价」 */
function headerKey(h: string): string {
  const k = h.replace(/^[\s*＊]+/, '').trim();
  const flat = k.replace(/\s+/g, '').toUpperCase();
  if (flat === 'SKU编码') return 'SKU 编码';
  if (flat === '资深价') return PRODUCT_TIER_COLUMNS.premium;
  return k;
}

// ───────────── 现在的样子 ─────────────

interface SkuState {
  id: number;
  sourceKind: ProductSourceKind;
  sourceKey: string;
  skuCode: string | null;
  codeOrigin: 'price' | 'library' | null;
  categoryId: number | null;
  categoryLocked: boolean;
  name: string;
  formerCodes: string[];
  gone: boolean;
  note: string;
  version: number;
}

interface State {
  categories: CategoryRow[];
  skus: SkuState[];
  sources: Map<string, SourceProduct>;
  items: Map<number, ServiceItem>;
  /** 停用着的导入菜品草稿：还缺东西、不能上架的（编号 → 原因） */
  draftBlocks: Map<number, string>;
}

async function loadState(db: Db): Promise<State> {
  const categories = await loadCategoryRows(db);
  const skus = (
    await db<SkuState[]>`
      SELECT id, source_kind, source_key, sku_code, code_origin, category_id, category_locked, name, former_codes, gone, note, version FROM product_skus ORDER BY id`
  ).map((r) => ({ ...r, id: Number(r.id), categoryId: r.categoryId === null ? null : Number(r.categoryId), version: Number(r.version) }));
  const sources = new Map((await loadSources(db)).map((s) => [sourceId(s.kind, s.key), s]));
  const items = new Map((await loadItems(db, true, true)).map((i) => [Number(i.id), { ...i, id: Number(i.id) }]));
  const draftBlocks = new Map<number, string>();
  for (const id of (await loadDishDrafts(db)).keys()) {
    if (items.get(id)?.active !== false) continue;
    try {
      await assertDraftComplete(db, id);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      draftBlocks.set(id, error.message);
    }
  }
  return { categories, skus, sources, items, draftBlocks };
}

/** 一样商品在导入里能改什么（导出的「导入能改」一列也用它） */
export function editableOf(
  sku: Pick<SkuState, 'sourceKind' | 'sourceKey' | 'gone'>,
  item: Pick<ServiceItem, 'catalogLinked' | 'catalogManaged' | 'deleted'> | undefined,
  deleted: boolean,
): ProductEditable {
  if (sku.gone || deleted) return 'note';
  if (sku.sourceKind !== 'service_item' || !item || item.deleted) return 'library';
  if (item.catalogManaged) return 'no_name_price';
  if (item.catalogLinked) return 'no_price';
  return 'all';
}

// ───────────── 对一遍：这份表要改什么 ─────────────

interface Action {
  row: number;
  kind: 'create' | 'update';
  name: string;
  /** 已有的商品 */
  skuId: number | null;
  skuVersion: number | null;
  skuCode: string | null;
  /** 归到这个类目（改类目、新建、待建档的建档） */
  categoryId?: number;
  recode?: boolean;
  /** 新的建档备注 */
  note?: string;
  /** 要写的消费项目：修改的给编号与版本，新建的编号为空 */
  itemId?: number;
  itemRev?: string;
  item?: ItemData;
  fields: string[];
  notes: string[];
}

interface Plan {
  rowCount: number;
  actions: Action[];
  issues: ProductImportIssue[];
  unchanged: number;
  hash: string;
}

const PRICE_TIER_LABEL: Record<PriceTier, string> = { standard: '标准', professional: '专业', premium: '优选' };
const STATUS_ON = ['在用', '启用', '上架', '在售'];
const STATUS_OFF = ['停用', '下架', '停售'];
/** 导出的状态里只是看的两种：照原样导回来不算改 */
const STATUS_VIEW = ['待建档', '档案已删'];

function planImport(sheet: Sheet, state: State): Plan {
  const keys = sheet.header.map(headerKey);
  const col = new Map<string, number>();
  keys.forEach((k, i) => {
    if (k && !col.has(k)) col.set(k, i);
  });
  if (!col.has('登记号') && !col.has('SKU 编码') && !col.has('名称')) {
    throw unprocessable('IMPORT_FILE_INVALID', `文件里没有「登记号」「SKU 编码」「名称」这几列：请用商品库「导出」的表里的「${PRODUCT_SHEET}」`);
  }
  if (sheet.rows.length > PRODUCT_IMPORT_MAX_ROWS) throw unprocessable('IMPORT_TOO_LARGE', `一次最多导入 ${PRODUCT_IMPORT_MAX_ROWS} 行，这份有 ${sheet.rows.length} 行，请分几份`);

  const libCategories: LibraryCategory[] = state.categories.map((c) => ({ ...c, note: '', sortOrder: 0 }));
  const catById = new Map(state.categories.map((c) => [c.id, c]));
  const catByCode = new Map(state.categories.map((c) => [c.code, c]));
  const pathOf = (id: number | null) => {
    const c = id === null ? undefined : catById.get(id);
    return c ? `${c.code} ${categoryPath(libCategories, c.id)}` : '待建档';
  };
  const skuById = new Map(state.skus.map((s) => [s.id, s]));
  const skuByCode = new Map<string, SkuState>();
  for (const s of state.skus) for (const c of s.formerCodes) skuByCode.set(c, s);
  for (const s of state.skus) if (s.skuCode) skuByCode.set(s.skuCode, s);
  const itemNames = new Map<string, ServiceItem>();
  for (const it of state.items.values()) if (!it.deleted) itemNames.set(norm(it.name), it);
  /** 在用的项目占着的编号（价目编号，开单时输入编号带出项目） */
  const codeHolders = new Map<string, ServiceItem>();
  for (const it of state.items.values()) if (it.active && it.catalogCode) codeHolders.set(it.catalogCode.toUpperCase(), it);

  const actions: Action[] = [];
  const issues: ProductImportIssue[] = [];
  let unchanged = 0;
  const seenSku = new Map<number, number>();
  const seenNew = new Map<string, number>();

  for (const r of sheet.rows) {
    const cell = (name: string) => {
      const i = col.get(name);
      return i === undefined ? '' : (r.cells[i] ?? '').trim();
    };
    if ([...col.values()].every((i) => (r.cells[i] ?? '').trim() === '')) continue;
    const problems: string[] = [];
    const notes: string[] = [];
    const bad = (m: string) => problems.push(m);

    // ── 是哪一样 ──
    const idText = cell('登记号');
    const skuText = cell('SKU 编码').toUpperCase();
    let sku: SkuState | undefined;
    if (idText) {
      sku = /^[0-9]{1,15}$/.test(idText) ? skuById.get(Number(idText)) : undefined;
      if (!sku) bad(`登记号 ${idText} 在商品库里找不到（新商品的登记号请留空）`);
    }
    if (skuText && problems.length === 0) {
      const hit = skuByCode.get(skuText);
      if (!hit) bad(`SKU 编码 ${skuText} 在商品库里找不到（新商品的 SKU 编码请留空）`);
      else if (sku && sku.id !== hit.id) bad(`登记号 ${idText} 是「${sku.name}」，SKU 编码 ${skuText} 是「${hit.name}」，不是同一样`);
      else {
        sku = hit;
        if (hit.skuCode !== skuText) notes.push(`SKU 编码 ${skuText} 是以前的编码，现在是 ${hit.skuCode}`);
      }
    }
    if (sku && problems.length === 0) {
      const before = seenSku.get(sku.id);
      if (before !== undefined) bad(`与第 ${before} 行是同一样商品`);
      else seenSku.set(sku.id, r.row);
    }
    if (problems.length > 0) {
      issues.push(...problems.map((message) => ({ row: r.row, message })));
      continue;
    }

    // ── 类目、价格、状态、备注怎么写的 ──
    const catText = cell('类目编码').toUpperCase();
    const target = catText ? catByCode.get(catText) : undefined;
    const checkTarget = (): boolean => {
      if (!target) bad(`类目编码 ${catText} 不存在（写「类目」页签里的编码，如 AM-01）`);
      else if (!target.active) bad(`类目「${target.code} ${target.name}」已经停用，请换一个`);
      else if (target.level < 2) bad(`类目要写到二级或三级（拿不准的写 ${otherCategoryCode(target.prefix)} 其他）`);
      return problems.length === 0;
    };
    const noteText = cell('备注');
    const note = noteText === PRODUCT_SHEET_CLEAR ? '' : noteText || undefined;
    if (note && note.length > PRODUCT_NOTE_MAX) bad(`备注最多 ${PRODUCT_NOTE_MAX} 个字`);
    const statusText = cell('状态');
    const status = STATUS_ON.includes(statusText) ? true : STATUS_OFF.includes(statusText) ? false : undefined;
    if (statusText && status === undefined && !STATUS_VIEW.includes(statusText)) bad(`状态「${statusText}」不认识（写在用或停用）`);
    /** 某一档：空着 undefined、写「无」null、金额 */
    const tierCell = (tier: PriceTier): number | null | undefined => {
      const t = cell(PRODUCT_TIER_COLUMNS[tier]);
      if (!t) return undefined;
      if (t === PRODUCT_SHEET_CLEAR) return null;
      const cents = parseSheetPrice(t);
      if (cents === null) bad(`${PRODUCT_TIER_COLUMNS[tier]}「${t}」不是金额（写元，如 38 或 38.5；写「无」是去掉这一档）`);
      return cents ?? undefined;
    };
    const tierCells = new Map(PRICE_TIERS.map((t) => [t, tierCell(t)] as const));
    const nameText = cell('名称');
    if (nameText.length > ITEM_NAME_MAX) bad(`名称最多 ${ITEM_NAME_MAX} 个字`);

    const a: Action = { row: r.row, kind: sku ? 'update' : 'create', name: nameText, skuId: sku?.id ?? null, skuVersion: sku?.version ?? null, skuCode: sku?.skuCode ?? null, fields: [], notes };

    if (!sku) {
      // ── 新商品：建成消费项目 ──
      if (!nameText) bad('新商品要写名称');
      if (!catText) bad('新商品要写类目编码（写到二级或三级，如 SP-01）');
      else if (checkTarget()) {
        const root = catByCode.get(target!.prefix);
        if (!PRODUCT_CREATE_ROOTS.includes(target!.prefix) && root?.builtin !== false) {
          bad(`「${root?.name ?? target!.prefix}」的新商品不在这里建：${PRODUCT_CREATE_ELSEWHERE[target!.prefix] ?? '在原来的页面建'}`);
        }
      }
      if (nameText) {
        const same = itemNames.get(norm(nameText));
        const before = seenNew.get(norm(nameText));
        if (same) bad(`已经有叫「${same.name}」的消费项目了：要改它，写上它的登记号或 SKU 编码`);
        else if (before !== undefined) bad(`与第 ${before} 行重名`);
        else seenNew.set(norm(nameText), r.row);
      }
      const tiers = sortTiers(PRICE_TIERS.flatMap((tier): TierPrice[] => (typeof tierCells.get(tier) === 'number' ? [{ tier, price: tierCells.get(tier) as number }] : [])));
      // 写错了的那一格上面已经报过；都没写（或写的「无」）才报这一条
      if (tiers.length === 0 && PRICE_TIERS.every((t) => tierCells.get(t) == null)) bad('新商品至少要写一档价格（标准价、专业价、优选价）');
      if (problems.length > 0) {
        issues.push(...problems.map((message) => ({ row: r.row, message })));
        continue;
      }
      a.categoryId = target!.id;
      a.note = note;
      a.item = {
        name: nameText,
        category: target!.name.slice(0, ITEM_CATEGORY_MAX),
        tiers,
        durationMinutes: null,
        gender: null,
        strength: null,
        essentialOil: false,
        heatTherapy: false,
        popular: false,
        technicianRequired: createNeedsTechnician(target!.code),
        note: '',
        active: status ?? true,
        sortOrder: 0,
      };
      a.fields.push(
        [pathOf(target!.id), tiers.map((t) => `${PRICE_TIER_LABEL[t.tier]} ${formatYuan(t.price)}`).join(' / '), status === false ? '停用' : '', note ? `备注 ${note}` : '']
          .filter(Boolean)
          .join(' · '),
      );
      actions.push(a);
      continue;
    }

    // ── 已有的商品 ──
    const src = state.sources.get(sourceId(sku.sourceKind, sku.sourceKey));
    const item = sku.sourceKind === 'service_item' ? state.items.get(Number(sku.sourceKey)) : undefined;
    const deleted = !src || src.deleted;
    const editable = editableOf(sku, item, deleted);

    // 类目
    const currentCode = sku.categoryId === null ? '' : (catById.get(sku.categoryId)?.code ?? '');
    if (catText && catText !== currentCode) {
      if (editable === 'note') bad('原来的档案删了，不用再归类');
      else if (checkTarget()) {
        const crossing = sku.skuCode !== null && skuPrefixOf(sku.skuCode) !== target!.prefix;
        if (crossing && sku.codeOrigin === 'price') bad(`编码 ${sku.skuCode} 是价目表发的，跟着价目表的板块走，不能换到别的一级类目`);
        else {
          a.categoryId = target!.id;
          if (sku.skuCode === null) a.fields.push(`建档 → ${pathOf(target!.id)}（发新编码）`);
          else if (crossing) {
            a.recode = true;
            a.fields.push(`类目 ${pathOf(sku.categoryId)} → ${pathOf(target!.id)}（换一级类目：换新编码，${sku.skuCode} 作废留档）`);
          } else a.fields.push(`类目 ${pathOf(sku.categoryId)} → ${pathOf(target!.id)}`);
        }
      }
    }
    // 备注
    if (note !== undefined && note !== sku.note) {
      a.note = note;
      a.fields.push(note ? `备注 → ${note}` : '清掉备注');
    }

    // 名称、价格、状态
    if (item && (editable === 'all' || editable === 'no_price' || editable === 'no_name_price')) {
      let name = item.name;
      let tiers: TierPrice[] = sortTiers(item.prices);
      let active = item.active;
      if (nameText && nameText !== item.name) {
        if (editable === 'no_name_price') notes.push('名称由全品类价目表管，这一格没用上');
        else name = nameText;
      }
      const wanted = sortTiers(
        PRICE_TIERS.flatMap((tier): TierPrice[] => {
          const v = tierCells.get(tier);
          const now = item.prices.find((p) => p.tier === tier)?.price ?? null;
          const price = v === undefined ? now : v;
          return price === null ? [] : [{ tier, price }];
        }),
      );
      const diff = priceDiff(tiers, wanted);
      if (diff.length > 0) {
        if (editable !== 'all') notes.push('价格由全品类价目表管，价格没用上');
        else if (wanted.length === 0) bad('至少要留一档价格');
        else tiers = wanted;
      }
      if (status !== undefined && status !== item.active) {
        if (status && state.draftBlocks.has(item.id)) bad(state.draftBlocks.get(item.id)!);
        else active = status;
      }
      // 启用时编号不能与别的在用项目重（与后台价目的保存同一条，ITEM_CODE_TAKEN）
      const code = item.catalogCode?.toUpperCase();
      if (active && !item.active && code) {
        const holder = codeHolders.get(code);
        if (holder !== undefined && holder.id !== item.id) bad(`编号 ${code} 已经给了「${holder.name}」，先在后台价目里给这一样换个编号再启用`);
        else codeHolders.set(code, item);
      }
      if (problems.length === 0 && (name !== item.name || priceDiff(item.prices, tiers).length > 0 || active !== item.active)) {
        if (name !== item.name) a.fields.push(`名称 ${item.name} → ${name}`);
        for (const d of priceDiff(item.prices, tiers)) a.fields.push(priceChangeText(d));
        if (active !== item.active) a.fields.push(active ? '停用 → 在用' : '在用 → 停用');
        a.itemId = item.id;
        a.itemRev = item.rev ?? '';
        a.item = {
          name,
          category: item.category,
          tiers,
          durationMinutes: item.durationMinutes,
          gender: item.gender,
          strength: item.strength,
          essentialOil: item.essentialOil,
          heatTherapy: item.heatTherapy,
          popular: item.popular,
          note: item.note,
          active,
          sortOrder: item.sortOrder,
        };
        a.name = name;
      }
    } else if (src && !deleted) {
      // 别的来源：名称、价格、状态在原来的页面改
      const changed: string[] = [];
      if (nameText && nameText !== src.name) changed.push('名称');
      const srcPrice = (tier: PriceTier) => src.prices.find((p) => p.tier === tier)?.cents ?? null;
      if (PRICE_TIERS.some((t) => tierCells.get(t) !== undefined && tierCells.get(t) !== srcPrice(t))) changed.push('价格');
      if (status !== undefined && status !== src.active) changed.push('状态');
      if (changed.length > 0) notes.push(`${changed.join('、')}在「${PRODUCT_SOURCE_LABELS[sku.sourceKind]}」那一页改，这几格没用上`);
    } else if (nameText && nameText !== sku.name) {
      notes.push('原来的档案删了，名称没用上');
    }
    if (!a.name) a.name = src?.name ?? sku.name;

    if (problems.length > 0) {
      issues.push(...problems.map((message) => ({ row: r.row, message })));
      continue;
    }
    if (a.fields.length === 0) {
      unchanged += 1;
      continue;
    }
    actions.push(a);
  }

  // 摘要：要做的每一件事（含改前的样子、商品与消费项目的版本）与跳过的行；预览以后有一样变过，算出来的就不一样
  const hash = hashRequest({ actions, issues, rowCount: sheet.rows.length });
  return { rowCount: sheet.rows.length, actions, issues, unchanged, hash };
}

function previewOf(fileName: string, plan: Plan): ProductImportPreview {
  const changes: ProductImportChange[] = plan.actions.map((a) => ({
    row: a.row,
    action: a.kind,
    name: a.name,
    skuCode: a.skuCode,
    fields: a.fields,
    ...(a.recode ? { recode: true } : {}),
    ...(a.notes.length ? { notes: a.notes } : {}),
  }));
  return {
    fileName,
    rowCount: plan.rowCount,
    createCount: plan.actions.filter((a) => a.kind === 'create').length,
    updateCount: plan.actions.filter((a) => a.kind === 'update').length,
    unchangedCount: plan.unchanged,
    recodeCount: plan.actions.filter((a) => a.recode).length,
    issues: plan.issues,
    changes,
    planHash: plan.hash,
  };
}

/** 预览：只读，什么都不写 */
export async function previewProductImport(deps: Deps, raw: unknown): Promise<ProductImportPreview> {
  const f = parse(FileInput, raw);
  const sheet = readProductSheet(f);
  return previewOf(f.fileName, planImport(sheet, await loadState(deps.sql)));
}

/** 导入：整份一个事务；有问题的行跳过、别的照导；与预览时算出来的不一样拒绝（IMPORT_CHANGED） */
export async function applyProductImport(deps: Deps, raw: unknown, ctx: OpContext): Promise<ProductImportResult> {
  const f = parse(ApplyInput, raw);
  const sheet = readProductSheet(f);
  return withTx(deps.sql, async (tx) => {
    await lockLibrary(tx);
    // 先对一遍知道要锁哪些行，锁好以后重新读、再对一遍
    const first = planImport(sheet, await loadState(tx));
    const itemIds = [...new Set(first.actions.flatMap((a) => (a.itemId === undefined ? [] : [a.itemId])))].sort((x, y) => x - y);
    if (itemIds.length > 0) await tx`SELECT id FROM service_items WHERE id IN ${tx(itemIds)} ORDER BY id FOR UPDATE`;
    const skuIds = [...new Set(first.actions.flatMap((a) => (a.skuId !== null && (a.categoryId !== undefined || a.note !== undefined) ? [a.skuId] : [])))].sort((x, y) => x - y);
    if (skuIds.length > 0) await tx`SELECT id FROM product_skus WHERE id IN ${tx(skuIds)} ORDER BY id FOR UPDATE`;
    const state = await loadState(tx);
    const plan = planImport(sheet, state);
    if (plan.hash !== f.planHash) throw conflict('IMPORT_CHANGED', '预览以后商品库或这些商品有变化（或文件换过），请重新预览再导入');
    if (plan.actions.length === 0) throw unprocessable('IMPORT_NOTHING', '没有要改的');
    const recodes = plan.actions.filter((a) => a.recode);
    if (recodes.length > 0 && !f.allowRecode) {
      throw conflict('PRODUCT_RECODE_CONFIRM', `有 ${recodes.length} 样要换到另一个一级类目，会换成新的编码（原来的编码作废留档）`, { count: recodes.length });
    }

    // 消费项目：新建、修改（与后台价目的保存同一套核对；菜品的改价进改价记录）
    const by = { staffId: ctx.actor.id, ip: ctx.ip };
    const createdItem = new Map<Action, number>();
    for (const a of plan.actions) {
      if (a.kind === 'create') createdItem.set(a, await createItemTx(tx, a.item!, by));
      else if (a.item && a.itemId !== undefined) await updateItemTx(tx, a.itemId, a.item, { ...by, reason: '商品库导入' });
    }

    // 商品库：新商品取号建档、归类（含换编码）、改备注。取号计数行最后锁
    const catById = new Map(state.categories.map((c) => [c.id, c]));
    const skuById = new Map(state.skus.map((s) => [s.id, s]));
    const prefixOf = (id: number) => catById.get(id)!.prefix;
    const allocating = plan.actions.filter((a) => a.categoryId !== undefined && (a.kind === 'create' || a.recode || skuById.get(a.skuId!)?.skuCode === null));
    const counters = await CodeCounters.lock(tx, state.categories, [...new Set(allocating.map((a) => prefixOf(a.categoryId!)))]);
    const changes: ChangeRow[] = [];
    const staff = ctx.actor.id;
    const result: ProductImportResult = { created: 0, updated: 0, coded: 0, recoded: 0, skipped: new Set(plan.issues.map((i) => i.row)).size };
    for (const a of plan.actions) {
      const target = a.categoryId === undefined ? undefined : catById.get(a.categoryId)!;
      if (a.kind === 'create') {
        const code = counters.next(target!.prefix);
        const [made] = await tx<{ id: number }[]>`
          INSERT INTO product_skus (source_kind, source_key, sku_code, code_origin, category_id, category_locked, name, note, filed_by, coded_at)
          VALUES ('service_item', ${String(createdItem.get(a)!)}, ${code}, 'library', ${target!.id}, true, ${snapshotName(a.name)}, ${a.note ?? ''}, ${staff}, now())
          RETURNING id`;
        changes.push({ sku_id: Number(made!.id), action: 'register', detail: { code, category: target!.code, origin: 'library', import: true }, staff_id: staff });
        result.created += 1;
        result.coded += 1;
        continue;
      }
      const sku = skuById.get(a.skuId!)!;
      if (target) {
        const from = sku.categoryId === null ? null : (catById.get(sku.categoryId)?.code ?? null);
        if (sku.skuCode === null) {
          const code = counters.next(target.prefix);
          await tx`
            UPDATE product_skus SET sku_code = ${code}, code_origin = 'library', category_id = ${target.id}, category_locked = true, filed_by = ${staff},
              coded_at = now(), version = version + 1, updated_at = now()
            WHERE id = ${sku.id}`;
          changes.push({ sku_id: sku.id, action: 'register', detail: { code, category: target.code, origin: 'library' }, staff_id: staff });
          result.coded += 1;
        } else if (a.recode) {
          const code = counters.next(target.prefix);
          await tx`
            UPDATE product_skus SET sku_code = ${code}, code_origin = 'library', category_id = ${target.id}, category_locked = true, filed_by = ${staff},
              former_codes = ${[...sku.formerCodes, sku.skuCode]}::text[], version = version + 1, updated_at = now()
            WHERE id = ${sku.id}`;
          changes.push({ sku_id: sku.id, action: 'recode', detail: { from: sku.skuCode, to: code, category: target.code, fromCategory: from }, staff_id: staff });
          result.recoded += 1;
        } else {
          await tx`
            UPDATE product_skus SET category_id = ${target.id}, category_locked = true, filed_by = ${staff}, version = version + 1, updated_at = now()
            WHERE id = ${sku.id}`;
          changes.push({ sku_id: sku.id, action: 'file', detail: { from, to: target.code }, staff_id: staff });
        }
      }
      if (a.note !== undefined) {
        await tx`UPDATE product_skus SET note = ${a.note}, version = version + 1, updated_at = now() WHERE id = ${sku.id}`;
        changes.push({ sku_id: sku.id, action: 'note', detail: { from: sku.note, to: a.note }, staff_id: staff });
      }
      result.updated += 1;
    }
    await counters.flush(tx);
    await writeChanges(tx, changes);
    await writeAudit(tx, {
      staffId: staff,
      action: 'product_library',
      targetType: 'product_skus',
      detail: {
        action: 'import',
        label: `商品库导入「${f.fileName}」：新建 ${result.created} 样、修改 ${result.updated} 样${result.recoded ? `（换编码 ${result.recoded} 样）` : ''}${result.skipped ? `，跳过 ${result.skipped} 行` : ''}`,
        fileName: f.fileName,
        sha256: sheet.sha256,
        ...result,
        first: plan.actions.slice(0, 20).map((a) => a.name),
      },
      ip: ctx.ip,
    });
    return result;
  });
}
