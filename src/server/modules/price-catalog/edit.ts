// 价目表录入 第三批：编辑与校验（docs/PRICE_CATALOG.md 第 5 节，PENDING_DECISIONS「价目表录入」PC9 起）。
//   · 单条新增、修改（含改价）、停用 / 启用：草稿与生效中的都能改（生效中的改了马上作数，第四批起开单取它；
//     历史单据按开单时的快照，不受影响）；停用的旧版不能改。每次都留痕（price_catalog_changes：经办人、时间、改前 / 改后、原因）。
//   · 校验与页面同一份（priceEntryProblems）：价格形态与价格一致、金额大于 0、空价不存 0、板块 / 餐段认得、时长与时段合法；
//     名称重复（同一张表、同一个板块、同一个分类里，在用的）在这里查库。零点菜品 3c 起不在价目表里管（以前的条目读时略过、改不了）。
//   · 一键切换生效：草稿 → 生效，原来生效的转停用；条数与表格对不上的要写明原因才切换。
//   · 整体回滚：生效中的转停用，上一版（最近换下来的那份）恢复生效。放弃草稿：连同条目、留痕一起删（审计留一条）。
// 加锁（docs/LOCKING.md「价目表录入」）：改条目先锁这份价目表一行（FOR UPDATE，同一份价目表的修改串行，名称查重才不会两边都过）
//   → 这一项（FOR UPDATE，核对版本号，对不上拒绝）→ 写留痕 → 审计。切换、回滚、放弃锁这家门店全部价目表行（id 升序）。
//   导入只锁原来的草稿一行。不碰别的模块的锁；价目表的读都不加锁。
// 操作编号：单条新增、修改、停用 / 启用记在改动留痕上（迁移 235）；切换生效、放弃草稿、整体回滚记在 price_catalog_set_ops
// （迁移 233、236）。页面提交前存本机，结果不确定时查回、按原内容重新提交或确认作废（/api/erp/ops）。

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  PRICE_ROOM_NUMBERS_MAX,
  PRICE_VARIANTS_MAX,
  PRICE_CHANGE_LABELS,
  PRICE_KIND_LABELS,
  PRICE_MOVED_HINT,
  PRICE_SHEET_KINDS,
  priceKindMoved,
  PRICE_SHEET_NAMES,
  PRICE_SHEETS,
  countMismatches,
  priceCounts,
  priceEntryProblems,
  priceNameKey,
  priceNameNorm,
  priceSignature,
  withDerivedPrice,
  type PriceActivateResult,
  type PriceCatalogEntry,
  type PriceCatalogOverview,
  type PriceChange,
  type PriceChangeAction,
  type PriceKind,
  type PriceSameNameItem,
  type PriceSheet,
} from '@shared/price-catalog';
import type { Tx } from '../../db';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../../lib/context';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { assertNotFenced, lockOpKey } from '../../lib/fences';
import { productWrite } from '../product-library-hook';
import { erpOpAbandoned } from '../erp-ops';
import { currentStoreId, DEFAULT_STORE_ID } from '../../lib/store-context';
import { parse } from '../../lib/validate';
import { replyCreated } from '../../lib/replies';
import { inferGroupDefaults, MAX_ITEM_ROOM_GROUPS } from '@shared/item-room-groups';
import { assignItemCodes, registerRenamedItemCode, usedItemCodes } from './item-codes';
import { lockStoreCatalog, syncCatalogItems, syncLinkedPrices } from './links';
import { assertChoices, assertMassageListed, ensureMassageGroups, lockServiceItems, massageState, priceItemPlan } from './massage-sync';
import { ENTRY_COLUMNS, entriesOf, entryOf, PRICE_LIVE_ENTRY, priceCatalogOverview, rowOf } from './read';
import { syncAfterEntry, syncAfterSwitch } from './sync-run';
import { lockGroups } from '../item-room-groups';

const KINDS = ['ticket', 'night_ticket', 'meal_ticket', 'service_fee', 'play_pass', 'entertainment', 'room_type', 'party_room', 'dining_room', 'massage'] as const satisfies readonly PriceKind[];
const int = z.number().int('要是整数').nullable().default(null);
const text = (max: number) => z.string().trim().max(max, `最多 ${max} 个字`).default('');
const Variant = z.object({
  label: z.string().trim().min(1, '分档要有名称').max(20, '分档名称最多 20 个字'),
  priceCents: int,
  minutes: int,
  unit: text(8),
  roomNumbers: z.array(z.string().trim().min(1).max(12)).max(PRICE_ROOM_NUMBERS_MAX, `房号最多 ${PRICE_ROOM_NUMBERS_MAX} 个`).optional(),
  seats: z.number().int().min(1).max(999).optional(),
  note: z.string().trim().max(200).optional(),
});
const AuxInput = z
  .object({
    clockKind: z.enum(['single', 'double']).nullable().optional(),
    prepMinutes: z.number().int().min(0).max(180).nullable().optional(),
    strength: z.enum(['light', 'medium', 'strong']).nullable().optional(),
    essentialOil: z.boolean().optional(),
    heatTherapy: z.boolean().optional(),
    popular: z.boolean().optional(),
    noServiceFee: z.boolean().optional(),
  })
  .optional();

const EntryFields = z.object({
  section: text(20),
  roomGroupId: z.number().int().positive().nullable().optional(),
  category: text(20),
  code: text(12),
  name: z.string().trim().min(1, '请填名称').max(48, '名称最多 48 个字'),
  priceMode: z.enum(['dual', 'single', 'none', 'rate']),
  priceCents: int,
  price2Cents: int,
  rateBp: int,
  unit: text(8),
  durationMinutes: int,
  extraPriceCents: int,
  extraMinutes: int,
  capCents: int,
  unitsCount: int,
  roomNumbers: z.array(z.string().trim().min(1).max(12)).max(PRICE_ROOM_NUMBERS_MAX, `房号最多 ${PRICE_ROOM_NUMBERS_MAX} 个`).default([]),
  windowStart: int,
  windowEnd: int,
  includesMeal: z.boolean().nullable().default(null),
  massageRoomTypes: z.array(z.string().max(12)).min(1).max(10).nullable().optional(),
  venues: z
    .array(z.enum(['room', 'lobby', 'bath']))
    .max(3)
    .default([])
    .transform((v) => [...new Set(v)]),
  gender: z.enum(['female', 'male', 'any']).nullable().default(null),
  audience: text(400),
  content: text(800),
  highlight: text(400),
  note: text(400),
  variants: z.array(Variant).max(PRICE_VARIANTS_MAX, `分档最多 ${PRICE_VARIANTS_MAX} 档`).default([]),
  orderable: z.boolean().default(true),
});
const Reason = z.string().trim().max(200, '原因最多 200 个字').default('');
/** 操作编号：结果不确定原样重提时返回这一项现在的样子、不再写一次（编号记在改动留痕上，迁移 235） */
const OpKey = z.uuid('缺少操作编号');
const CreateInput = EntryFields.extend({
  sheet: z.enum(PRICE_SHEETS),
  kind: z.enum(KINDS),
  reason: Reason,
  opKey: OpKey,
  /** 已经看过同名提醒、仍然新增（CY4）：不带时有同名的回 PRICE_NAME_SAME */
  confirmSameName: z.boolean().optional(),
  /** MC5：并入全品类价目表按摩编辑弹窗的辅助属性 */
  aux: AuxInput,
});
const UpdateInput = EntryFields.extend({ version: z.number().int().positive(), reason: Reason, opKey: OpKey, aux: AuxInput });
const ActiveInput = z.object({ version: z.number().int().positive(), active: z.boolean(), reason: Reason, opKey: OpKey });
const ActivateInput = z.object({
  draftId: z.number().int().positive(),
  /** 条数与表格对不上时，写明为什么仍要切换 */
  countReason: z.string().trim().max(200, '原因最多 200 个字').optional(),
  /** 看过的「这次会新建、停用哪几个」那一份的摘要：之后有变化的不切换，请再看一眼（第 19 节） */
  planHash: z.string().max(64).optional(),
  /** 新建的项目分类认不准的，选了同板块老项目的哪个分类（名称键 → 分类） */
  itemCategories: z.record(z.string().min(3).max(400), z.string().trim().min(1).max(40)).optional(),
  opKey: OpKey,
});
const RollbackInput = z.object({
  activeId: z.number().int().positive(),
  reason: z.string().trim().min(2, '请写明回滚原因').max(200, '原因最多 200 个字'),
  /** 操作编号：结果不确定原样重提时什么都不改（不把后来别人切换的结果切回去） */
  opKey: z.uuid('缺少操作编号'),
});
const DiscardInput = z.object({ draftId: z.number().int().positive(), opKey: OpKey });

type Fields = z.infer<typeof EntryFields>;
/** 只取条目的字段（输入里另带的原因、版本号、表、种类不混进来，比较「改没改」才准） */
const fieldsOf = (f: Fields): Omit<PriceCatalogEntry, 'sheet' | 'kind' | 'active' | 'sourceRow' | 'sortOrder' | 'id' | 'version'> => {
  const picked = Object.fromEntries(Object.keys(EntryFields.shape).map((k) => [k, f[k as keyof Fields]])) as Fields;
  if (picked.massageRoomTypes === undefined) delete picked.massageRoomTypes;
  if (picked.roomGroupId === undefined) delete picked.roomGroupId;
  return { ...picked, variants: f.variants.map((v) => ({ ...v, unit: v.unit ?? '' })) };
};

/** MC3：解析按摩条目的唯一项目分类（优先 roomGroupId，其次按名称匹配，缺失时在 item_room_groups 补建） */
async function resolveMassageCategory(tx: Tx, sheet: PriceSheet, section: string, roomGroupId?: number | null): Promise<{ section: string; roomGroupId: number | null }> {
  if (sheet !== 'massage') return { section, roomGroupId: null };
  if (roomGroupId != null) {
    const [g] = await tx<{ id: number; name: string }[]>`SELECT id::int AS id, name FROM item_room_groups WHERE id = ${roomGroupId} FOR SHARE`;
    if (!g) throw unprocessable('ITEM_GROUP_NOT_FOUND', '所选项目分类不存在或已被删除，请刷新后重选');
    return { section: g.name, roomGroupId: g.id };
  }
  const name = section.trim();
  if (!name) return { section: '', roomGroupId: null };
  const [byName] = await tx<{ id: number; name: string }[]>`SELECT id::int AS id, name FROM item_room_groups WHERE name = ${name} FOR SHARE`;
  if (byName) return { section: byName.name, roomGroupId: byName.id };
  await lockGroups(tx);
  const [again] = await tx<{ id: number; name: string }[]>`SELECT id::int AS id, name FROM item_room_groups WHERE name = ${name}`;
  if (again) return { section: again.name, roomGroupId: again.id };
  const [meta] = await tx<{ n: number; maxSort: number }[]>`SELECT count(*)::int AS n, coalesce(max(sort_order), 0)::int AS max_sort FROM item_room_groups`;
  if ((meta?.n ?? 0) >= MAX_ITEM_ROOM_GROUPS) throw unprocessable('ITEM_GROUP_LIMIT', `项目分类最多 ${MAX_ITEM_ROOM_GROUPS} 个，请先在「项目分类」中整理后再新增`);
  const def = inferGroupDefaults(name);
  const [created] = await tx<{ id: number; name: string }[]>`
    INSERT INTO item_room_groups (name, sort_order, venue_scope, guest_display_name, gift_eligible, product_category_code)
    VALUES (${name}, ${(meta?.maxSort ?? 0) + 1}, ${def.venueScope}, ${def.guestDisplayName}, ${def.giftEligible}, ${def.productCategoryCode})
    RETURNING id::int AS id, name`;
  return { section: created!.name, roomGroupId: created!.id };
}

/** MC5：把合并进价目表编辑弹窗的按摩辅助属性写到关联的收银项目上 */
async function applyMassageAux(tx: Tx, itemId: number, aux: NonNullable<z.infer<typeof AuxInput>>) {
  const patch: Record<string, unknown> = {};
  if (aux.clockKind !== undefined) patch.clock_kind = aux.clockKind;
  if (aux.prepMinutes !== undefined) patch.prep_minutes = aux.prepMinutes;
  if (aux.strength !== undefined) patch.strength = aux.strength;
  if (aux.essentialOil !== undefined) patch.essential_oil = aux.essentialOil;
  if (aux.heatTherapy !== undefined) patch.heat_therapy = aux.heatTherapy;
  if (aux.popular !== undefined) patch.popular = aux.popular;
  if (aux.noServiceFee !== undefined) patch.no_service_fee = aux.noServiceFee;
  if (!Object.keys(patch).length) return;
  await tx`UPDATE service_items SET ${tx(patch as never)}, updated_at = clock_timestamp() WHERE id = ${itemId}`;
}

async function linkedItemIdOf(tx: Tx, entry: PriceCatalogEntry): Promise<number | null> {
  const [row] = await tx<{ itemId: number }[]>`
    SELECT item_id::int AS item_id FROM price_catalog_links WHERE store_id = ${currentStoreId()} AND entry_key = ${priceNameKey(entry)}`;
  return row?.itemId ?? null;
}

/** 比较用：键排序后再转字符串（jsonb 会重排键的顺序；值为 undefined 的键不算） */
const stable = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(stable).join(',')}]`
    : v && typeof v === 'object'
      ? `{${Object.entries(v)
          .filter(([, x]) => x !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([k, x]) => `${JSON.stringify(k)}:${stable(x)}`)
          .join(',')}}`
      : JSON.stringify(v);

export function assertValid(e: PriceCatalogEntry) {
  const problems = priceEntryProblems(e);
  if (problems.length) throw unprocessable('PRICE_INVALID', problems.join('；'), { problems });
}

export interface LockedSet {
  id: number;
  status: 'draft' | 'active' | 'retired';
  title: string;
}
/** 锁这份价目表一行（改条目的第一把锁）；停用的旧版不能改 */
async function lockSet(tx: Tx, setId: number): Promise<LockedSet> {
  const [s] = await tx<LockedSet[]>`SELECT id, status, title FROM price_catalog_sets WHERE id = ${setId} AND store_id = ${currentStoreId()} FOR UPDATE`;
  if (!s) throw notFound('没有这份价目表');
  if (s.status === 'retired') throw unprocessable('PRICE_SET_RETIRED', '这是换下来的旧版价目表，不能再改；要用它请「整体回滚」，或导入新的');
  return { ...s, id: Number(s.id) };
}

/**
 * 新增时的同名提醒（CY4）：同一份价目表里在用的、名称相同的项（任何一张表、板块 / 分类、编号），没确认过就回 PRICE_NAME_SAME
 * 并列出来。只在新增时提醒（改名、导入不提醒）；严格重复（同表同板块同分类）在这之前已经被 assertUniqueName 拒绝。调用前已锁住这份价目表
 */
async function assertSameNameConfirmed(tx: Tx, setId: number, e: PriceCatalogEntry, confirmed: boolean) {
  if (confirmed) return;
  const norm = priceNameNorm(e.name);
  const rows = await tx<{ sheet: PriceSheet; section: string; category: string; code: string; itemCode: string | null; name: string }[]>`
    SELECT sheet, section, category, code, item_code, name FROM price_catalog_entries
    WHERE set_id = ${setId} AND active AND ${tx.unsafe(PRICE_LIVE_ENTRY)} ORDER BY sheet, sort_order, id`;
  const same: PriceSameNameItem[] = rows
    .filter((r) => priceNameNorm(r.name) === norm)
    .map((r) => ({ sheet: r.sheet, section: r.section, category: r.category, code: r.code, itemCode: r.itemCode ?? null, name: r.name }));
  if (!same.length) return;
  const where = same.map((r) => [PRICE_SHEET_NAMES[r.sheet], r.section, r.category].filter(Boolean).join(' · ')).join('、');
  throw conflict('PRICE_NAME_SAME', `这份价目表里已经有同名的「${e.name}」（${where}），确认后才新增`, { sameName: same });
}

/** 名称重复：同一张表、同一个板块 / 餐段、同一个分类里在用的（不分大小写、不管空格）。调用前已锁住这份价目表 */
export async function assertUniqueName(tx: Tx, setId: number, e: PriceCatalogEntry, selfId: number | null) {
  if (!e.active) return;
  const rows = await tx<{ id: number; sheet: PriceCatalogEntry['sheet']; section: string; category: string; name: string }[]>`
    SELECT id, sheet, section, category, name FROM price_catalog_entries
    WHERE set_id = ${setId} AND active AND sheet = ${e.sheet} AND section = ${e.section} AND category = ${e.category}`;
  const key = priceNameKey(e);
  if (rows.some((r) => Number(r.id) !== selfId && priceNameKey(r) === key)) {
    const where = [PRICE_SHEET_NAMES[e.sheet], e.section, e.category].filter(Boolean).join(' · ');
    throw conflict('PRICE_NAME_DUPLICATE', `名称重复：${where} 里已经有「${e.name}」`);
  }
}

export async function readEntry(tx: Tx, id: number): Promise<PriceCatalogEntry> {
  const [r] = await tx<PriceCatalogEntry[]>`SELECT ${tx.unsafe(ENTRY_COLUMNS)} FROM price_catalog_entries WHERE id = ${id}`;
  return entryOf(r!);
}

/**
 * 单条改动的操作编号：先取编号的咨询锁（与「确认作废」同一把）；这个编号已经记过（重提）就返回那一项现在的样子；
 * 作废过的拒绝。调用方在这之后再按「价目表 → 这一项」加锁
 */
async function replayed(tx: Tx, opKey: string): Promise<PriceCatalogEntry | null> {
  await lockOpKey(tx, opKey);
  const [done] = await tx<{ entryId: number }[]>`SELECT entry_id FROM price_catalog_changes WHERE op_key = ${opKey}`;
  if (done) return readEntry(tx, Number(done.entryId));
  await assertNotFenced(tx, opKey, 'price_entry', erpOpAbandoned);
  return null;
}

export async function logChange(
  tx: Tx,
  ctx: OpContext,
  c: { set: LockedSet; action: PriceChangeAction; before: PriceCatalogEntry | null; after: PriceCatalogEntry; reason: string; opKey: string | null },
): Promise<void> {
  const priceChanged = c.before ? priceSignature(c.before) !== priceSignature(c.after) : true;
  const entryId = c.after.id!;
  await tx`
    INSERT INTO price_catalog_changes (set_id, entry_id, action, entry_name, before, after, price_changed, reason, staff_id, op_key)
    VALUES (${c.set.id}, ${entryId}, ${c.action}, ${c.after.name}, ${c.before ? tx.json(c.before as never) : null}, ${tx.json(c.after as never)}, ${priceChanged}, ${c.reason}, ${ctx.actor.id}, ${c.opKey})`;
  const where = c.set.status === 'active' ? '生效中的价目表' : '草稿';
  await writeAudit(tx, {
    staffId: ctx.actor.id,
    action: 'price_catalog',
    targetType: 'price_catalog_entry',
    targetId: String(entryId),
    detail: {
      action: `entry_${c.action}`,
      label: `${where}${PRICE_CHANGE_LABELS[c.action]}「${c.after.name}」${priceChanged && c.action === 'update' ? '（改价）' : ''}`,
      setId: c.set.id,
      priceChanged,
      reason: c.reason || null,
    },
    ip: ctx.ip,
  });
}

// ───────────────────────── 条目 ─────────────────────────

export async function createPriceEntry(deps: Deps, setId: number, raw: unknown, ctx: OpContext): Promise<PriceCatalogEntry> {
  const f = parse(CreateInput, raw);
  if (priceKindMoved(f.kind)) throw unprocessable('PRICE_INVALID', PRICE_MOVED_HINT);
  if (!PRICE_SHEET_KINDS[f.sheet].includes(f.kind)) throw unprocessable('PRICE_INVALID', `${PRICE_SHEET_NAMES[f.sheet]}里不能新增「${PRICE_KIND_LABELS[f.kind]}」`);
  return deps.sql.begin(async (tx) => {
    const again = await replayed(tx, f.opKey);
    if (again) {
      const linked = again.sheet === 'massage' ? await linkedItemIdOf(tx, again) : null;
      return linked ? { ...again, linkedItemId: linked } : again;
    }
    const set = await lockSet(tx, setId);
    const baseFields = fieldsOf(f);
    // MC2：不再接收价目表层的支持房型
    delete baseFields.massageRoomTypes;
    const resolved = await resolveMassageCategory(tx, f.sheet, baseFields.section, baseFields.roomGroupId);
    const draft: PriceCatalogEntry = withDerivedPrice({
      ...baseFields,
      section: resolved.section,
      ...(resolved.roomGroupId != null ? { roomGroupId: resolved.roomGroupId } : {}),
      sheet: f.sheet,
      kind: f.kind,
      active: true,
      sourceRow: null,
      sortOrder: 0,
    });
    assertValid(draft);
    await assertUniqueName(tx, set.id, draft, null);
    await assertSameNameConfirmed(tx, set.id, draft, f.confirmSameName === true);
    // 项目编码（2026-12-09 需求 11）：同名的以前有过编码就用回它（这一份里没被别的项用着），否则取新号；页面上不能填
    const [entry] = (await assignItemCodes(tx, [draft], { storeId: currentStoreId(), staffId: ctx.actor.id, source: 'add', used: await usedItemCodes(tx, set.id) })).entries as [PriceCatalogEntry];
    const [last] = await tx<{ next: number }[]>`
      SELECT coalesce(max(sort_order), 0) + 1 AS next FROM price_catalog_entries WHERE set_id = ${set.id} AND sheet = ${f.sheet}`;
    const row = { ...rowOf(set.id, { ...entry, sortOrder: Number(last!.next) }), variants: tx.json(entry.variants as never) };
    const [created] = await tx<{ id: number }[]>`INSERT INTO price_catalog_entries ${tx(row as never)} RETURNING id`;
    const after = await readEntry(tx, Number(created!.id));
    await logChange(tx, ctx, { set, action: 'create', before: null, after, reason: f.reason, opKey: f.opKey });
    let linkedItemId: number | null = null;
    // 生效中的价目表新增一项：同名的已有对接（原来那项停用了）对上它，收银项目换成这一项的价
    if (set.status === 'active') {
      const synced = await syncCatalogItems(tx, ctx, { keys: [priceNameKey(after)], why: `新增「${after.name}」` });
      if (after.sheet === 'massage') {
        linkedItemId = synced.made?.itemIdByKey[priceNameKey(after)] ?? (await linkedItemIdOf(tx, after));
        if (linkedItemId && f.aux && currentStoreId() === DEFAULT_STORE_ID) await applyMassageAux(tx, linkedItemId, f.aux);
      }
    }
    return linkedItemId ? { ...after, linkedItemId } : after;
  });
}

/**
 * 第四批：改的是生效中的价目表时，对接了的收银项目跟着改（PC9、PC17）。改了名称 / 板块 / 分类（查重键变了）的，对接跟着这一项走；
 * 新键已经有对接的不动（那一项照旧对接原来的收银项目）
 */
async function syncEntry(tx: Tx, ctx: OpContext, set: LockedSet, before: PriceCatalogEntry, after: PriceCatalogEntry) {
  if (set.status !== 'active') return;
  const from = priceNameKey(before);
  const to = priceNameKey(after);
  // 只有在用的那一项改名才带走对接：同名的停用历史项改名，不能把在用项的对接迁走
  if (from !== to && before.active) {
    await tx`
      UPDATE price_catalog_links SET entry_key = ${to}
      WHERE store_id = ${currentStoreId()} AND entry_key = ${from}
        AND NOT EXISTS (SELECT 1 FROM price_catalog_links WHERE store_id = ${currentStoreId()} AND entry_key = ${to})`;
  }
  await syncLinkedPrices(tx, ctx, { keys: [to], why: `改价「${after.name}」` });
}

/** 先找到这一项属于哪份价目表（不加锁），再按「价目表 → 这一项」的顺序锁 */
async function lockEntry(tx: Tx, entryId: number, version: number): Promise<{ set: LockedSet; before: PriceCatalogEntry }> {
  const [where] = await tx<{ setId: number }[]>`
    SELECT e.set_id FROM price_catalog_entries e JOIN price_catalog_sets s ON s.id = e.set_id WHERE e.id = ${entryId} AND s.store_id = ${currentStoreId()}`;
  if (!where) throw notFound('没有这一项（可能所在的草稿已被替换或放弃），刷新后再看');
  const set = await lockSet(tx, Number(where.setId));
  const [row] = await tx<
    (Omit<PriceCatalogEntry, 'sheet'> & { sheet: PriceCatalogEntry['sheet'] | 'dish' | 'room'; deletedAt: string | null })[]
  >`SELECT ${tx.unsafe(ENTRY_COLUMNS)}, deleted_at FROM price_catalog_entries WHERE id = ${entryId} FOR UPDATE`;
  if (!row) throw notFound('没有这一项，刷新后再看');
  const { deletedAt, sheet, ...r } = row;
  // 菜品理顺 LS12：删掉的那一项不再改、不再启用（列表里已经没有它）；以前导进来的零点菜品（3c）、房间价格同样不在价目表里改
  if (deletedAt) throw notFound(`「${r.name}」已经删掉了，刷新后再看`);
  if (sheet === 'dish') throw notFound(`「${r.name}」是零点菜品：菜在「餐饮 → 菜品管理」里改`);
  if (sheet === 'room') throw notFound(`「${r.name}」是房间价格：已整合到「CRM 设置 → 房间 → 价格表」里改`);
  const before = entryOf({ ...r, sheet });
  if (before.version !== version) throw conflict('PRICE_VERSION', `「${before.name}」刚被别人改过，刷新后看一下现在的价格再改`);
  return { set, before };
}

export async function updatePriceEntry(deps: Deps, entryId: number, raw: unknown, ctx: OpContext): Promise<PriceCatalogEntry> {
  const f = parse(UpdateInput, raw);
  return deps.sql.begin(async (tx) => {
    const again = await replayed(tx, f.opKey);
    if (again) {
      const linked = again.sheet === 'massage' ? await linkedItemIdOf(tx, again) : null;
      return linked ? { ...again, linkedItemId: linked } : again;
    }
    const { set, before } = await lockEntry(tx, entryId, f.version);
    const baseFields = fieldsOf(f);
    delete baseFields.massageRoomTypes;
    // 若调用方显式更换了 roomGroupId 则按新 ID；否则若改动了 section 文本（如把板块从「头疗房」改为「SPA」），则按新 section 重新解析唯一分类，不沿用旧 roomGroupId
    const groupIdChanged = baseFields.roomGroupId != null && baseFields.roomGroupId !== before.roomGroupId;
    const sectionChanged = baseFields.section.trim() !== before.section.trim();
    const effectiveGroupId = groupIdChanged ? baseFields.roomGroupId : sectionChanged ? null : (baseFields.roomGroupId ?? before.roomGroupId);
    const resolved = await resolveMassageCategory(tx, before.sheet, baseFields.section, effectiveGroupId);
    // 主价格由分档推出来的（轰趴房、餐饮包房、客房）按分档重算；项目编码照旧（改名、改价都不变，页面上改不了）
    const next: PriceCatalogEntry = withDerivedPrice({
      ...before,
      ...baseFields,
      section: resolved.section,
      ...(resolved.roomGroupId != null ? { roomGroupId: resolved.roomGroupId } : {}),
      itemCode: before.itemCode ?? null,
    });
    assertValid(next);
    const same = stable({ ...next, version: 0 }) === stable({ ...before, version: 0 });
    const hasAux = before.sheet === 'massage' && set.status === 'active' && f.aux !== undefined && currentStoreId() === DEFAULT_STORE_ID;
    if (same && !hasAux) return before;
    if (same && hasAux) {
      const linkedItemId = await linkedItemIdOf(tx, before);
      if (linkedItemId && f.aux) {
        await applyMassageAux(tx, linkedItemId, f.aux);
        await logChange(tx, ctx, { set, action: 'update', before, after: before, reason: f.reason || '更新项目辅助属性', opKey: f.opKey });
      }
      return linkedItemId ? { ...before, linkedItemId } : before;
    }
    await assertUniqueName(tx, set.id, next, entryId);
    const { set_id: _s, sheet: _sh, kind: _k, active: _a, source_row: _r, sort_order: _o, ...cols } = rowOf(set.id, next);
    await tx`
      UPDATE price_catalog_entries SET ${tx({ ...cols, variants: tx.json(next.variants as never) } as never)}, version = version + 1, updated_at = now()
      WHERE id = ${entryId}`;
    const after = await readEntry(tx, entryId);
    await logChange(tx, ctx, { set, action: 'update', before, after, reason: f.reason, opKey: f.opKey });
    // 改了名称 / 板块 / 分类：新名称也登记到这一项的编码（以后按新名称导入拿回同一个编码）
    if (priceNameKey(before) !== priceNameKey(after) && after.active) await registerRenamedItemCode(tx, currentStoreId(), after, ctx.actor.id);
    await syncEntry(tx, ctx, set, before, after);
    let linkedItemId: number | null = null;
    if (after.sheet === 'massage' && set.status === 'active') {
      linkedItemId = await linkedItemIdOf(tx, after);
      if (linkedItemId && f.aux && currentStoreId() === DEFAULT_STORE_ID) await applyMassageAux(tx, linkedItemId, f.aux);
    }
    return linkedItemId ? { ...after, linkedItemId } : after;
  });
}

export async function setPriceEntryActive(deps: Deps, entryId: number, raw: unknown, ctx: OpContext): Promise<PriceCatalogEntry> {
  const f = parse(ActiveInput, raw);
  return deps.sql.begin(async (tx) => {
    const again = await replayed(tx, f.opKey);
    if (again) return again;
    const { set, before } = await lockEntry(tx, entryId, f.version);
    if (before.active === f.active) return before;
    // 门票、夜间票、餐票（1206-03）不在价目表里管：读条目时已略过，这里只防旧页面把它启用回来（停用照常）
    if (f.active && priceKindMoved(before.kind)) throw unprocessable('PRICE_INVALID', PRICE_MOVED_HINT);
    if (f.active) await assertUniqueName(tx, set.id, { ...before, active: true }, entryId);
    await tx`UPDATE price_catalog_entries SET active = ${f.active}, version = version + 1, updated_at = now() WHERE id = ${entryId}`;
    const after = await readEntry(tx, entryId);
    await logChange(tx, ctx, { set, action: f.active ? 'reactivate' : 'deactivate', before, after, reason: f.reason, opKey: f.opKey });
    await syncEntry(tx, ctx, set, before, after);
    return after;
  });
}

export async function priceChanges(deps: Deps, setId: number, q: { entryId?: number; priceOnly?: boolean }): Promise<PriceChange[]> {
  return deps.sql<(Omit<PriceChange, 'before' | 'after'> & { before: PriceCatalogEntry | null; after: PriceCatalogEntry })[]>`
    SELECT c.id, c.set_id, c.entry_id, c.action, c.entry_name, c.before, c.after, c.price_changed, c.reason, s.display_name AS staff_name, c.created_at
    FROM price_catalog_changes c JOIN price_catalog_sets ps ON ps.id = c.set_id JOIN staff s ON s.id = c.staff_id
    WHERE c.set_id = ${setId} AND ps.store_id = ${currentStoreId()}
      ${q.entryId ? deps.sql`AND c.entry_id = ${q.entryId}` : deps.sql``}
      ${q.priceOnly ? deps.sql`AND c.price_changed` : deps.sql``}
    ORDER BY c.id DESC LIMIT 300`;
}

// ───────────────────────── 切换生效、回滚、放弃草稿 ─────────────────────────

/**
 * 切换生效、放弃草稿的操作编号（迁移 236，与整体回滚同一张表）：先取编号的咨询锁；记过的（重提）什么都不改、返回现在的样子；
 * 作废过的拒绝。之后再取门店级的锁
 */
async function setOpDone(tx: Tx, opKey: string): Promise<PriceCatalogOverview | null> {
  await lockOpKey(tx, opKey);
  const [done] = await tx<{ storeId: number }[]>`SELECT store_id FROM price_catalog_set_ops WHERE op_key = ${opKey}`;
  if (done) {
    if (Number(done.storeId) !== currentStoreId()) throw conflict('PRICE_OP_REUSED', '这个操作编号已经用过了，请刷新页面后再操作');
    return priceCatalogOverview(tx);
  }
  await assertNotFenced(tx, opKey, 'price_set', erpOpAbandoned);
  return null;
}

/** 门店级咨询锁 → 这家门店全部价目表行（id 升序）：切换、回滚、放弃互相排队 */
export async function lockSets(tx: Tx) {
  await lockStoreCatalog(tx);
  return await tx<LockedSet[]>`SELECT id, status, title FROM price_catalog_sets WHERE store_id = ${currentStoreId()} ORDER BY id FOR UPDATE`;
}

export async function activatePriceCatalog(deps: Deps, raw: unknown, ctx: OpContext): Promise<PriceCatalogOverview> {
  const f = parse(ActivateInput, raw);
  return deps.sql.begin(async (tx) => {
    const replay = await setOpDone(tx, f.opKey);
    if (replay) return replay;
    const sets = await lockSets(tx);
    const draft = sets.find((s) => s.status === 'draft');
    if (!draft || draft.id !== f.draftId) throw conflict('PRICE_SET_CHANGED', '草稿已经变了（被重新导入、放弃或已切换），刷新后再看');
    const entries = await entriesOf(tx, draft.id);
    const { counts, total } = priceCounts(entries);
    if (total.actual === 0) throw unprocessable('PRICE_EMPTY', '草稿里没有在用的项目，不能切换生效');
    const mismatches = countMismatches(counts);
    if (mismatches.length && (f.countReason ?? '').length < 2) {
      throw unprocessable('PRICE_COUNT_MISMATCH', `条数与表格对不上，核对后写明原因再切换：${mismatches.join('；')}`, { mismatches });
    }
    // 技师项目照这一份的「按摩及助浴」同步（第 19 节）：空表会把技师项目全停掉，直接拦下；看过的那一份之后有变化的再看一眼
    if (currentStoreId() === DEFAULT_STORE_ID) {
      await ensureMassageGroups(tx, entries);
      await lockServiceItems(tx);
      const { plan } = await massageState(tx, entries);
      assertMassageListed(plan);
      if (f.planHash !== undefined && f.planHash !== plan.planHash) throw conflict('PRICE_PLAN_CHANGED', '看过以后技师项目有变化，请再看一眼这次会新建、停用哪几个');
      assertChoices(plan, f.itemCategories ?? {});
    }
    const old = sets.find((s) => s.status === 'active');
    // 先把原来生效的换下来（一家门店只能有一份生效，唯一索引逐条检查），再让草稿生效
    if (old) await tx`UPDATE price_catalog_sets SET status = 'retired', retired_at = now() WHERE id = ${old.id}`;
    await tx`UPDATE price_catalog_sets SET status = 'active', activated_at = now(), activated_by = ${ctx.actor.id}, retired_at = NULL WHERE id = ${draft.id}`;
    await tx`
      INSERT INTO price_catalog_set_ops (op_key, action, from_set_id, to_set_id, staff_id)
      VALUES (${f.opKey}, 'activate', ${old?.id ?? null}, ${draft.id}, ${ctx.actor.id})`;
    // 第四批：对接了的收银项目跟着换成这一份的价（PC17）
    await syncLinkedPrices(tx, ctx, { why: `切换生效「${draft.title}」`, categories: f.itemCategories });
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'price_catalog',
      targetType: 'price_catalog_set',
      targetId: String(draft.id),
      detail: {
        action: 'activate',
        label: `切换生效「${draft.title}」（${total.actual} 项${old ? `，换下「${old.title}」` : ''}）`,
        retired: old?.id ?? null,
        mismatches,
        countReason: mismatches.length ? f.countReason : null,
      },
      ip: ctx.ip,
    });
    return priceCatalogOverview(tx);
  });
}

export async function rollbackPriceCatalog(deps: Deps, raw: unknown, ctx: OpContext): Promise<PriceCatalogOverview> {
  const f = parse(RollbackInput, raw);
  return deps.sql.begin(async (tx) => {
    // 同一个操作编号排队；已经回滚过的返回现在的样子、什么都不改
    await lockOpKey(tx, f.opKey);
    const [done] = await tx<{ storeId: number }[]>`SELECT store_id FROM price_catalog_set_ops WHERE op_key = ${f.opKey}`;
    if (done) {
      if (Number(done.storeId) !== currentStoreId()) throw conflict('PRICE_OP_REUSED', '这个操作编号已经用过了，请刷新页面后再操作');
      return priceCatalogOverview(tx);
    }
    await assertNotFenced(tx, f.opKey, 'price_rollback', erpOpAbandoned);
    await lockSets(tx);
    const current = await priceCatalogOverview(tx);
    if (!current.active || current.active.id !== f.activeId) throw conflict('PRICE_SET_CHANGED', '生效中的价目表已经变了，刷新后再看');
    const prev = current.previous;
    if (!prev) throw unprocessable('PRICE_NO_PREVIOUS', '没有上一版可以回滚');
    if (currentStoreId() === DEFAULT_STORE_ID) {
      const prevEntries = await entriesOf(tx, prev.id);
      await ensureMassageGroups(tx, prevEntries);
      await lockServiceItems(tx);
      assertMassageListed((await massageState(tx, prevEntries)).plan);
    }
    await tx`UPDATE price_catalog_sets SET status = 'retired', retired_at = now() WHERE id = ${current.active.id}`;
    await tx`UPDATE price_catalog_sets SET status = 'active', activated_at = now(), activated_by = ${ctx.actor.id}, retired_at = NULL WHERE id = ${prev.id}`;
    await tx`
      INSERT INTO price_catalog_set_ops (op_key, action, from_set_id, to_set_id, staff_id)
      VALUES (${f.opKey}, 'rollback', ${current.active.id}, ${prev.id}, ${ctx.actor.id})`;
    await syncLinkedPrices(tx, ctx, { why: `整体回滚到「${prev.title}」` });
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'price_catalog',
      targetType: 'price_catalog_set',
      targetId: String(prev.id),
      detail: { action: 'rollback', label: `整体回滚到「${prev.title}」（换下「${current.active.title}」）`, retired: current.active.id, reason: f.reason },
      ip: ctx.ip,
    });
    return priceCatalogOverview(tx);
  });
}

export async function discardPriceDraft(deps: Deps, raw: unknown, ctx: OpContext): Promise<PriceCatalogOverview> {
  const f = parse(DiscardInput, raw);
  return deps.sql.begin(async (tx) => {
    const replay = await setOpDone(tx, f.opKey);
    if (replay) return replay;
    const sets = await lockSets(tx);
    const draft = sets.find((s) => s.status === 'draft');
    if (!draft || draft.id !== f.draftId) throw conflict('PRICE_SET_CHANGED', '草稿已经变了，刷新后再看');
    await tx`DELETE FROM price_catalog_sets WHERE id = ${draft.id}`;
    // 放弃的草稿已经删了：编号照样记下（数据集编号只留作对审计，不引用）
    await tx`INSERT INTO price_catalog_set_ops (op_key, action, from_set_id, to_set_id, staff_id) VALUES (${f.opKey}, 'discard', ${draft.id}, NULL, ${ctx.actor.id})`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'price_catalog',
      targetType: 'price_catalog_set',
      targetId: String(draft.id),
      detail: { action: 'discard', label: `放弃草稿「${draft.title}」` },
      ip: ctx.ip,
    });
    return priceCatalogOverview(tx);
  });
}

export function registerPriceCatalogEditRoutes(app: FastifyInstance, deps: Deps) {
  const manage = guard('catalog.manage');
  const Id = z.object({ id: z.coerce.number().int().positive() });
  const OpKeyBody = z.object({ opKey: OpKey });
  /** 改完一项（事务已提交）再同步房间与台位：没成的留痕亮提示，不影响这一次的结果 */
  const entrySaved = async (req: FastifyRequest, work: Promise<PriceCatalogEntry>) => {
    const entry = await work;
    await syncAfterEntry(deps, ctxOf(req), parse(OpKeyBody, req.body).opKey).catch((err) => req.log.error({ err }, 'price catalog entry: follow-up sync not started'));
    return entry;
  };
  app.post('/api/admin/price-catalog/sets/:id/entries', { preHandler: manage, ...productWrite(deps, '价目表新增一项') }, async (req, reply) =>
    replyCreated(reply, await entrySaved(req, createPriceEntry(deps, parse(Id, req.params).id, req.body, ctxOf(req)))),
  );
  // 修改用 POST（页面走「结果待确认」的 sendErpOp，只发 POST）
  app.post('/api/admin/price-catalog/entries/:id', { preHandler: manage, ...productWrite(deps, '改价目表') }, async (req) =>
    entrySaved(req, updatePriceEntry(deps, parse(Id, req.params).id, req.body, ctxOf(req))),
  );
  app.post('/api/admin/price-catalog/entries/:id/active', { preHandler: manage, ...productWrite(deps, '停用、启用价目表的一项') }, async (req) =>
    entrySaved(req, setPriceEntryActive(deps, parse(Id, req.params).id, req.body, ctxOf(req))),
  );
  app.get('/api/admin/price-catalog/sets/:id/changes', { preHandler: manage }, async (req) => {
    const q = parse(z.object({ entryId: z.coerce.number().int().positive().optional(), priceOnly: z.enum(['1', '0']).optional() }), req.query);
    return priceChanges(deps, parse(Id, req.params).id, { entryId: q.entryId, priceOnly: q.priceOnly === '1' });
  });
  // 切换生效以前先看：技师项目会新建、停用哪几个（第 19 节）
  app.get('/api/admin/price-catalog/sets/:id/item-plan', { preHandler: manage }, async (req) => priceItemPlan(deps.sql, parse(Id, req.params).id));
  // 店主 2026-12-13（TZ2、TZ12，docs/PRICE_CATALOG.md 第 15 节）：价目表只管价格——切换生效不再建房型、房间、客房房间、
  // 休息大厅分区、餐饮包房的桌台与台位（这些在「房间 → 导入导出」导入《房间列表》《台位与价格》、在「餐饮 → 桌台」导入《桌台列表》）；
  // 台位的计费照「娱乐价格」同名的那一行，只给台账里已有台位的业态设，单独设了价的不改（第 3 批 FJ49）。
  // 台位计费、按摩分类与房间面板都另起事务（sync-run.ts）：没成不影响已经生效的价目表，留痕、亮提示、能重新同步
  app.post('/api/admin/price-catalog/activate', { preHandler: manage, ...productWrite(deps, '切换生效价目表') }, async (req): Promise<PriceActivateResult> => {
    const ctx = ctxOf(req);
    const overview = await activatePriceCatalog(deps, req.body, ctx);
    const { opKey } = parse(OpKeyBody, req.body);
    return {
      ...overview,
      ...(await syncAfterSwitch(deps, ctx, { source: `切换生效${overview.active ? `「${overview.active.title}」` : ''}`, opKey, activeId: overview.active?.id ?? null, useSavedDraftPlan: true })),
    };
  });
  // 整体回滚与切换生效一样，整份换了生效的价：台位计费、房间面板同样对一遍，不然收银项目回到旧价、起步时长与加钟还是新的
  app.post('/api/admin/price-catalog/rollback', { preHandler: manage, ...productWrite(deps, '回滚价目表') }, async (req): Promise<PriceActivateResult> => {
    const ctx = ctxOf(req);
    const overview = await rollbackPriceCatalog(deps, req.body, ctx);
    const { opKey } = parse(OpKeyBody, req.body);
    return {
      ...overview,
      ...(await syncAfterSwitch(deps, ctx, { source: `回滚到${overview.active ? `「${overview.active.title}」` : '上一版'}`, opKey, activeId: overview.active?.id ?? null, useSavedDraftPlan: false })),
    };
  });
  app.post('/api/admin/price-catalog/discard', { preHandler: manage }, async (req) => discardPriceDraft(deps, req.body, ctxOf(req)));
}
