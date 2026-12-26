// 饮品扫码页资料批量导入（店主 2026-12-14，docs/PRINT_DESIGN.md 第 2 节）：后台「标签与票据 → 饮品扫码页」的「下载模板」「批量导入」。
// 下载模板（这家店在售的水吧饮品一款一行，预填现在的资料）→ 选 Excel 或 CSV → 预览（什么都不写）→ 导入（整份一起写）。
// 饮品与「价目与套餐」导进来的菜单一一对应：按 SKU 编码（商品库发的，价目表导进来的沿用价目表的项目编码）对上那一款，没写编码按菜单名称。
// 导入即发布（店主 2026-12-14「批量导入确认之后即就是发布版式了，不用再一个个发版」）：表里的资料（展示名、配色、简介、原料、营养、
// 过敏原、报告）照单款发布的要求核对；还没公开的按页面上填的顾客端域名发布、生成扫码链接，已公开的只换资料、域名与链接照旧
// （已印出的码照常能扫；要换域名的在单款编辑页里发）。
//
// 加锁（docs/LOCKING.md 第 1 节「标签与票据」）：与单款饮品的保存、发布同一把 settings 咨询锁（lockSettings）。
// 操作编号照单款饮品的发布（print-operation.ts）：每家店一份导入记录（settings 键 drink_card_import:<门店>），记版本与最近一次的编号，
// 锁里先核对编号与版本（同一编号原样重提回第一次的结果、不再写；作废只推进版本），再按这一刻的菜单与资料把文件重算一遍，
// 与预览的摘要对不上整份拒绝（IMPORT_CHANGED）。每款饮品的资料版本加一：单款编辑页没保存的草稿再保存会被版本挡住，不会盖掉导入的。
// 读表（解析 Excel）在事务外做。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  DRINK_IMPORT_COLUMNS,
  DRINK_IMPORT_TEMPLATE_FILE,
  MAX_DRINK_IMPORT_ROWS,
  MAX_DRINK_INGREDIENTS,
  drinkTones,
  emptyDrinkDetails,
  ingredientsCell,
  measureKeys,
  type DrinkCard,
  type DrinkDetails,
  type DrinkImportField,
  type DrinkImportIssue,
  type DrinkImportPreview,
  type DrinkImportRecord,
  type DrinkImportRow,
} from '@shared/drink-card';
import type { Db, Tx } from '../db';
import { guard } from '../auth/guard';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { badRequest, conflict, unprocessable } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { auditOp } from '../lib/op-audit';
import { lockSettings, sameJson } from '../lib/rule-settings';
import { readSheet } from '../lib/sheet-read';
import { currentStoreId } from '../lib/store-context';
import { settingRow, upsertSetting } from '../lib/store-settings';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';
import { buildWorkbook, colName } from '../lib/xlsx';
import { xlsxReply } from '../lib/xlsx-reply';
import { cardKey, detailsSchema, https, ORIGIN_HINT, publishedLink, publishIssue, validOrigin, waterDrinks } from './drink-cards';
import { publicationFields, publicationOp } from './print-operation';
import { skuCodesOf } from './product-sku-codes';

const recordKey = (storeId: number) => 'drink_card_import:' + storeId;

const fileFields = {
  fileName: z.string('请选择文件').trim().min(1, '请选择文件').max(200, '文件名太长'),
  csv: z.string().max(600_000, '文件太大，请分批导入').optional(),
  xlsxBase64: z.string().max(1_400_000, '文件太大，请分批导入').optional(),
};
const oneFile = (f: { csv?: string; xlsxBase64?: string }) => (f.csv === undefined) !== (f.xlsxBase64 === undefined);
const PreviewInput = z.object(fileFields).refine(oneFile, '请选择一个 Excel 或 CSV 文件');
const ApplyInput = z
  .object({
    ...fileFields,
    ...publicationFields,
    storeId: z.number().int().positive(),
    version: z.number().int().nonnegative(),
    /** 有问题的行跳过、只导没问题的（不带的按「不跳过」） */
    skipInvalid: z.boolean().default(false),
    /** 预览算出来的摘要 */
    digest: z.string().regex(/^[0-9a-f]{64}$/, '请先预览再导入'),
    /** 还没公开的饮品发布到哪个顾客端域名（都已公开时可以空着） */
    origin: z.string().trim().max(100).default(''),
  })
  .refine(oneFile, '请选择一个 Excel 或 CSV 文件');
type FileInput = z.infer<typeof PreviewInput>;

/** 表头比对：去掉空格、星号，不分大小写 */
const headKey = (s: string) => s.replace(/[\s*＊]/g, '').toLowerCase();
const columnKeys = (c: (typeof DRINK_IMPORT_COLUMNS)[number]) => [c.name, ...(c.aliases ?? [])].map(headKey);
const ID_KEYS = DRINK_IMPORT_COLUMNS.filter((c) => c.key === 'sku' || c.key === 'menu').flatMap(columnKeys);
/** 名称比对：去首尾空格、不分大小写 */
const nameKey = (s: string) => s.trim().toLowerCase();

interface SheetRow {
  row: number;
  values: Partial<Record<DrinkImportField, string>>;
}
interface DrinkSheet {
  /** 表里有哪几列（没有的列不改那一项） */
  columns: Set<DrinkImportField>;
  rows: SheetRow[];
}

/** 读表（纯计算，事务外）：认表头、按列取格子 */
export function readDrinkSheet(f: FileInput): DrinkSheet {
  const sheet = readSheet(f, { findHeader: (cells) => cells.some((c) => ID_KEYS.includes(headKey(c))), anySheet: true });
  const at = new Map<DrinkImportField, number>();
  for (const c of DRINK_IMPORT_COLUMNS) {
    const i = sheet.header.findIndex((h) => columnKeys(c).includes(headKey(h)));
    if (i >= 0) at.set(c.key, i);
  }
  if (!at.has('menu') && !at.has('sku')) {
    throw unprocessable('IMPORT_COLUMNS', '表头里找不到「菜单名称」或「SKU编码」：请用「下载模板」的表，表头在填写须知下面一行');
  }
  if ([...at.keys()].every((k) => k === 'menu' || k === 'sku')) {
    throw unprocessable(
      'IMPORT_COLUMNS',
      `表里只有饮品名称、没有要导入的资料列（${DRINK_IMPORT_COLUMNS.slice(2)
        .map((c) => c.name)
        .join('、')}）`,
    );
  }
  if (sheet.rows.length === 0) throw unprocessable('IMPORT_EMPTY', '表里没有饮品：表头下面一行起，一行写一款');
  if (sheet.rows.length > MAX_DRINK_IMPORT_ROWS) throw unprocessable('IMPORT_TOO_MANY', `一次最多导入 ${MAX_DRINK_IMPORT_ROWS} 款，这份有 ${sheet.rows.length} 行，请分成几份`);
  return {
    columns: new Set(at.keys()),
    rows: sheet.rows.map((r) => ({ row: r.row, values: Object.fromEntries([...at].map(([k, i]) => [k, (r.cells[i] ?? '').trim()])) })),
  };
}

const toneByLabel = new Map<string, DrinkDetails['tone']>(
  Object.entries(drinkTones).flatMap(([k, label]) => [
    [label, k as DrinkDetails['tone']],
    [k, k as DrinkDetails['tone']],
  ]),
);

/** 营养数据：空着为 undefined；「120」「120 千卡」「0.5g」都认；不是数字为 NaN */
function measureOf(raw: string): number | undefined {
  const t = raw.replace(/\s+/g, '').replace(/(千卡|大卡|kcal|毫克|mg|克|g)$/i, '');
  if (t === '') return undefined;
  if (!/^\d+(\.\d+)?$/.test(t)) return Number.NaN;
  return Math.round(Number(t) * 1000) / 1000;
}

/** 原料与说明：一行一种（也认「；」隔开），「原料：说明」 */
function ingredientsOf(raw: string): DrinkDetails['ingredients'] {
  return raw
    .split(/\r?\n|[;；]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const at = s.search(/[:：]/);
      return at < 0 ? { name: s, detail: '' } : { name: s.slice(0, at).trim(), detail: s.slice(at + 1).trim() };
    });
}

const FIELD_LABELS: [keyof DrinkDetails, string][] = [
  ['name', '展示名'],
  ['tone', '杯身配色'],
  ['intro', '简介'],
  ['ingredients', '原料'],
  ['portion', '规格及依据'],
  ['measures', '营养数据'],
  ['allergens', '过敏原'],
  ['report', '检测报告'],
];

/** 这一行写成的资料（表里没有的列照现在的）与要先改的问题 */
function detailsOf(sheet: DrinkSheet, r: SheetRow, current: DrinkDetails, menuName: string): { details: DrinkDetails; problems: string[] } {
  const has = (k: DrinkImportField) => sheet.columns.has(k);
  const v = (k: DrinkImportField) => r.values[k] ?? '';
  const problems: string[] = [];
  let tone = current.tone;
  if (has('tone')) {
    const t = toneByLabel.get(v('tone').toLowerCase()) ?? toneByLabel.get(v('tone'));
    if (v('tone') === '') tone = 'coconut';
    else if (t) tone = t;
    else problems.push(`杯身配色「${v('tone')}」不认识：写 ${Object.values(drinkTones).join('、')} 之一，空着按椰白`);
  }
  let ingredients = current.ingredients;
  if (has('ingredients')) {
    ingredients = ingredientsOf(v('ingredients'));
    if (ingredients.length > MAX_DRINK_INGREDIENTS) problems.push(`原料最多 ${MAX_DRINK_INGREDIENTS} 种，这一行写了 ${ingredients.length} 种`);
    for (const i of ingredients) {
      if (!i.name) problems.push(`原料「：${i.detail}」没写名称`);
      else if (i.name.length > 32) problems.push(`原料「${i.name.slice(0, 12)}…」名称超过 32 个字`);
      if (i.detail.length > 180) problems.push(`原料「${i.name}」的说明超过 180 个字`);
    }
  }
  const measures: DrinkDetails['measures'] = {};
  for (const k of measureKeys) {
    const n = has(k) ? measureOf(v(k)) : current.measures[k];
    const label = DRINK_IMPORT_COLUMNS.find((c) => c.key === k)!.name;
    if (n === undefined) continue;
    if (Number.isNaN(n) || n > 100000) problems.push(`${label}「${v(k)}」不对：写 0–100000 的数字，没核实的空着`);
    else measures[k] = n;
  }
  const text = (k: 'name' | 'intro' | 'portion' | 'allergens' | 'report', label: string, max: number) => {
    const value = has(k) ? v(k) : current[k];
    if (value.length > max) problems.push(`${label}超过 ${max} 个字（现在 ${value.length} 个字）`);
    return value;
  };
  const details: DrinkDetails = {
    name: has('name') ? text('name', '展示名', 120) || menuName : current.name,
    intro: text('intro', '简介', 320),
    tone,
    ingredients,
    portion: text('portion', '对应规格及数据依据', 80),
    measures,
    allergens: text('allergens', '过敏原提示', 180),
    report: text('report', '检测报告链接', 500),
  };
  if (details.report && !https(details.report)) problems.push('检测报告链接要写 HTTPS 开头的网址');
  // 导入即发布：照单款发布的要求核对（简介、原料至少一样；填了营养数据要写规格和依据）
  const issue = problems.length ? null : publishIssue(details);
  if (issue) problems.push(issue);
  return { details, problems };
}

interface Write {
  itemId: number;
  menuName: string;
  before: DrinkCard;
  details: DrinkDetails;
  /** 导入前已经公开：只换资料 */
  published: boolean;
}

/** 这几款饮品现在存的资料（没存过的不在里面） */
async function storedCards(db: Db | Tx, store: number, ids: number[]): Promise<Map<number, DrinkCard>> {
  if (!ids.length) return new Map();
  const rows = await db<{ key: string; value: DrinkCard }[]>`SELECT key, value FROM settings WHERE key IN ${db(ids.map((id) => cardKey(store, id)))}`;
  return new Map(rows.map((r) => [Number(r.key.split(':')[2]), r.value]));
}

/** 按这家店此刻的水吧饮品、商品库编码与饮品资料把表算一遍（预览与导入同一套；导入时在锁里算） */
async function planDrinkImport(db: Db | Tx, sheet: DrinkSheet, fileName: string): Promise<{ preview: DrinkImportPreview; writes: Write[] }> {
  const store = currentStoreId();
  const drinks = await waterDrinks(db);
  const codes = await skuCodesOf(db, 'service_item');
  const cards = await storedCards(
    db,
    store,
    drinks.map((d) => d.id),
  );
  const codeOf = (id: number) => codes.get(String(id)) ?? null;
  const byCode = new Map(drinks.flatMap((d) => (codeOf(d.id) ? [[codeOf(d.id)!.toUpperCase(), d] as const] : [])));
  const byName = new Map<string, typeof drinks>();
  for (const d of drinks) byName.set(nameKey(d.name), [...(byName.get(nameKey(d.name)) ?? []), d]);
  const otherCodes = new Set([...codes.values()].map((c) => c.toUpperCase()));

  const rows: DrinkImportRow[] = [];
  const issues: DrinkImportIssue[] = [];
  const writes: Write[] = [];
  const seen = new Map<number, number>();
  for (const r of sheet.rows) {
    const sku = r.values.sku ?? '';
    const menu = r.values.menu ?? '';
    const label = menu || sku || '（名称、编码都空着）';
    const fail = (message: string) => issues.push({ row: r.row, label, message });
    let drink: (typeof drinks)[number] | undefined;
    if (sku) {
      drink = byCode.get(sku.toUpperCase());
      if (!drink) {
        fail(otherCodes.has(sku.toUpperCase()) ? `SKU 编码「${sku}」不是在售的水吧饮品` : `SKU 编码「${sku}」在商品库里没有`);
        continue;
      }
      if (menu && nameKey(menu) !== nameKey(drink.name)) {
        fail(`SKU 编码「${sku}」是「${drink.name}」，与菜单名称「${menu}」对不上`);
        continue;
      }
    } else if (menu) {
      const same = byName.get(nameKey(menu)) ?? [];
      if (same.length > 1) {
        fail(`有 ${same.length} 款同名的水吧饮品，请写 SKU 编码`);
        continue;
      }
      drink = same[0];
      if (!drink) {
        fail(`「${menu}」不是在售的水吧饮品：新饮品先在「价目与套餐 → 全品类价目表」的「水吧」一节导入，或核对名称`);
        continue;
      }
    } else {
      fail('SKU 编码、菜单名称都空着');
      continue;
    }
    const dup = seen.get(drink.id);
    if (dup !== undefined) {
      fail(`和第 ${dup} 行是同一款「${drink.name}」`);
      continue;
    }
    seen.set(drink.id, r.row);
    const before = cards.get(drink.id) ?? { version: 0, origin: '', link: null, details: emptyDrinkDetails(drink.name) };
    const { details: draft, problems } = detailsOf(sheet, r, before.details, drink.name);
    const published = !!before.link;
    // 与单款保存同一个格式核对（兜底：上面逐项的提示更好懂）
    const checked = problems.length ? null : detailsSchema.safeParse(draft);
    if (checked && !checked.success) problems.push('资料格式不对：' + checked.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join('；'));
    if (!checked?.success) {
      for (const message of problems) fail(message);
      continue;
    }
    const details: DrinkDetails = checked.data;
    const changes = FIELD_LABELS.filter(([k]) => !sameJson(before.details[k], details[k])).map(([, l]) => l);
    const action = !published ? 'publish' : changes.length ? 'update' : 'unchanged';
    rows.push({ row: r.row, itemId: drink.id, menuName: drink.name, skuCode: codeOf(drink.id), published, action, changes });
    if (action !== 'unchanged') writes.push({ itemId: drink.id, menuName: drink.name, before, details, published });
  }
  // 摘要：要写的每一款（连同现在的版本与写成的样子）、不变的几款的版本、跳过的行；锁里重算对不上就是预览以后变过
  const digest = hashRequest({
    rows: rows.map((x) => ({ itemId: x.itemId, version: cards.get(x.itemId)?.version ?? 0, action: x.action })),
    writes: writes.map((w) => ({ itemId: w.itemId, details: w.details })),
    skipped: [...new Set(issues.map((i) => i.row))],
  });
  return {
    writes,
    preview: {
      fileName,
      rowCount: sheet.rows.length,
      publishCount: rows.filter((x) => x.action === 'publish').length,
      updateCount: rows.filter((x) => x.action === 'update').length,
      unchangedCount: rows.filter((x) => x.action === 'unchanged').length,
      origin: storeOrigin([...cards.values()]),
      rows,
      issues,
      untouched: drinks.filter((d) => !seen.has(d.id)).map((d) => d.name),
      digest,
    },
  };
}

/** 本店已经在用的顾客端域名：公开着的饮品里最近改过的那款的（版本高的算近），都没公开过用存过的 */
function storeOrigin(cards: DrinkCard[]): string {
  const used = cards.filter((c) => c.origin).sort((a, b) => Number(!!b.link) - Number(!!a.link) || b.version - a.version);
  return used[0]?.origin ?? '';
}

export async function previewDrinkImport(deps: Deps, raw: unknown): Promise<DrinkImportPreview> {
  const f = parse(PreviewInput, raw);
  return (await planDrinkImport(deps.sql, readDrinkSheet(f), f.fileName)).preview;
}

async function loadRecord(db: Db | Tx, store: number): Promise<DrinkImportRecord> {
  const row = await settingRow<DrinkImportRecord>(db, recordKey(store));
  return row?.value ?? { version: 0, last: null };
}

export async function applyDrinkImport(deps: Deps, raw: unknown, ctx: OpContext): Promise<DrinkImportRecord> {
  const f = parse(ApplyInput, raw);
  const store = currentStoreId();
  if (f.storeId !== store) throw conflict('VERSION_CONFLICT', '门店已切换，请刷新');
  const sheet = f.cancel ? null : readDrinkSheet(f);
  return withTx(deps.sql, async (tx) => {
    await lockSettings(tx);
    const before = await loadRecord(tx, store);
    const operation = publicationOp(before, f);
    // 同一编号、同一内容的原样重提：回第一次的结果（作废过的回作废后的记录），不再写
    if (!operation) return before;
    if (operation.cancelled) {
      const after: DrinkImportRecord = { ...before, version: before.version + 1, operation };
      await upsertSetting(tx, recordKey(store), after, ctx.actor.id);
      await auditOp(tx, ctx, { action: 'settings_updated', targetType: 'settings', detail: { key: recordKey(store), before, after } });
      return after;
    }
    const { preview, writes } = await planDrinkImport(tx, sheet!, f.fileName);
    if (preview.digest !== f.digest) throw conflict('IMPORT_CHANGED', '预览以后菜单或饮品资料有变动，整份没有导入：请重新预览核对');
    if (preview.issues.length && !f.skipInvalid) {
      const head = preview.issues
        .slice(0, 3)
        .map((i) => `第 ${i.row} 行（${i.label}）：${i.message}`)
        .join('；');
      throw unprocessable('IMPORT_INVALID', `有 ${preview.issues.length} 处要先改好，整份没有导入。${head}${preview.issues.length > 3 ? '……请重新预览看全部' : ''}`);
    }
    if (!writes.length) throw unprocessable('IMPORT_NOTHING', '没有要改的：表里的饮品都已公开、资料和现在一样');
    if (writes.some((w) => !w.published) && !validOrigin(f.origin)) throw badRequest(ORIGIN_HINT);
    for (const w of writes) {
      const key = cardKey(store, w.itemId);
      // 已公开的只换资料（域名、链接照旧）；还没公开的按这次的域名发布。版本加一，单款操作的编号照旧
      const card: DrinkCard = w.published
        ? { ...w.before, version: w.before.version + 1, details: w.details }
        : { ...w.before, version: w.before.version + 1, details: w.details, origin: f.origin, link: publishedLink(w.before, f.origin, store, w.itemId) };
      await upsertSetting(tx, key, card, ctx.actor.id);
      await auditOp(tx, ctx, { action: 'settings_updated', targetType: 'settings', detail: { key, before: w.before, after: card, importFile: f.fileName } });
    }
    const published = writes.filter((w) => !w.published).map((w) => w.menuName);
    const updated = writes.filter((w) => w.published).map((w) => w.menuName);
    const list = (xs: string[]) => `${xs.slice(0, 20).join('、')}${xs.length > 20 ? '……' : ''}`;
    const after: DrinkImportRecord = {
      version: before.version + 1,
      operation,
      last: {
        fileName: f.fileName,
        published,
        updated,
        unchanged: preview.unchangedCount,
        skipped: new Set(preview.issues.map((i) => i.row)).size,
        at: new Date().toISOString(),
        by: ctx.actor.displayName,
      },
    };
    await upsertSetting(tx, recordKey(store), after, ctx.actor.id);
    await auditOp(tx, ctx, {
      action: 'drink_cards_imported',
      targetType: 'settings',
      detail: {
        summary: `批量导入并发布饮品扫码页资料（${f.fileName}）：${[published.length ? `新发布 ${published.length} 款（${list(published)}）` : '', updated.length ? `更新已公开的 ${updated.length} 款（${list(updated)}）` : ''].filter(Boolean).join('；')}`,
        fileName: f.fileName,
        clientKey: f.clientKey,
        origin: published.length ? f.origin : undefined,
        published,
        updated,
        unchanged: preview.unchangedCount,
        skippedRows: preview.issues.map((i) => i.row),
      },
    });
    return after;
  });
}

/** 下载模板：这家店在售的水吧饮品一款一行，预填现在的资料（原样导回来不改任何一款） */
export async function drinkImportTemplate(db: Db): Promise<Buffer> {
  const store = currentStoreId();
  const drinks = await waterDrinks(db);
  const codes = await skuCodesOf(db, 'service_item');
  const cards = await storedCards(
    db,
    store,
    drinks.map((d) => d.id),
  );
  const notes = [
    '填写须知：',
    '① 一行一款水吧饮品，已按「价目与套餐」导进来的在售饮品列好；「SKU编码」「菜单名称」用来对上是哪一款，不要改。新饮品先在「全品类价目表」的「水吧」一节导入，再下载模板。',
    `② 展示名空着用菜单名称；杯身配色从下拉里选（${Object.values(drinkTones).join('、')}）。`,
    `③ 原料与说明：一行写一种，「原料：说明」，最多 ${MAX_DRINK_INGREDIENTS} 种（单元格里换行用 Alt + Enter）。`,
    '④ 营养数据只填核实过的数字，填了就要写「对应规格及数据依据」；检测报告写 HTTPS 链接。',
    '⑤ 格子空着是清空这一项；不想改的列可以整列删掉。',
    '⑥ 导入即发布：确认导入后表里的饮品直接公开给扫码顾客，不用再一款一款发布；已公开的饮品换成新资料，扫码链接不变。',
  ].join('\n');
  const n = DRINK_IMPORT_COLUMNS.length;
  const toneCol = colName(DRINK_IMPORT_COLUMNS.findIndex((c) => c.key === 'tone'));
  return buildWorkbook([
    {
      name: '饮品资料',
      widths: DRINK_IMPORT_COLUMNS.map((c) => c.width),
      rows: [
        { height: 150, cells: [{ v: notes, style: 'body' as const }, ...DRINK_IMPORT_COLUMNS.slice(1).map(() => null)] },
        { height: 26, cells: DRINK_IMPORT_COLUMNS.map((c) => ({ v: c.name, style: c.required ? ('banner' as const) : ('bannerGrey' as const) })) },
        ...drinks.map((d) => {
          const c = cards.get(d.id)?.details ?? emptyDrinkDetails(d.name);
          const values: Record<DrinkImportField, string | number> = {
            sku: codes.get(String(d.id)) ?? '',
            menu: d.name,
            name: c.name,
            tone: drinkTones[c.tone],
            intro: c.intro,
            ingredients: ingredientsCell(c.ingredients),
            portion: c.portion,
            ...Object.fromEntries(measureKeys.map((k) => [k, c.measures[k] ?? ''])),
            allergens: c.allergens,
            report: c.report,
          } as Record<DrinkImportField, string | number>;
          return { cells: DRINK_IMPORT_COLUMNS.map((col) => ({ v: values[col.key] === '' ? null : values[col.key], style: 'body' as const })) };
        }),
      ],
      merges: [`A1:${colName(n - 1)}1`],
      freezeRows: 2,
      validations: [
        {
          sqref: `${toneCol}3:${toneCol}${MAX_DRINK_IMPORT_ROWS + 2}`,
          list: Object.values(drinkTones),
          promptTitle: '杯身配色',
          prompt: '从下拉里选，空着按椰白',
          error: `只能选 ${Object.values(drinkTones).join('、')}`,
        },
      ],
      active: true,
    },
  ]);
}

export function registerDrinkCardImport(app: FastifyInstance, deps: Deps) {
  // 与单款饮品资料同一权限
  const preHandler = guard('settings.manage');
  const bodyLimit = 3 * 1024 * 1024;
  app.get('/api/admin/dining/drinks/import/template', { preHandler }, async (_req, reply) => xlsxReply(reply, DRINK_IMPORT_TEMPLATE_FILE, await drinkImportTemplate(deps.sql)));
  app.post('/api/admin/dining/drinks/import/preview', { preHandler, bodyLimit }, async (req) => previewDrinkImport(deps, req.body));
  // 导入记录（版本与最近一次的操作编号）：页面导入前取版本，「结果待确认」时查回
  app.get('/api/admin/dining/drinks/import', { preHandler }, async () => loadRecord(deps.sql, currentStoreId()));
  app.put('/api/admin/dining/drinks/import', { preHandler, bodyLimit }, async (req) => applyDrinkImport(deps, req.body, ctxOf(req)));
}
