// 电子菜单第 E2 批「菜单」（店主 2026-12-14 确认，docs/EMENU_MENUS.md 第 6、12 节，MU1、MU2、MU5、MU25、MU26、MU35；规则在 @shared/emenu-menus）：
//   · 菜单：中英文名、用在哪几个出餐位置、哪几个出餐时间；分类属于一份菜单（迁移 897，升级时现有的分类挂在「现在的菜单」上）；
//   · 一键导入（只在空菜单上）：把这些位置 × 时间段能卖、英文齐了的 SKU 导进来——分类照 SKU 表的分类与先后建，
//     每类有图的「三菜 · 等宽」在前、没图的「文字陈列」在后；英文不齐的不导，列在「要处理」；
//   · 待上平板：以后 SKU 表新加的、符合这份菜单的菜；「全部补进」按 SKU 分类接到后面（没有这个分类就建）；不点不上平板；
//   · 要处理：英文不齐、补了图还在文字页（一键换到图文页）、名字两行放不下、SKU 表改了以后这份菜单哪里都不能卖、以前的「板块·分类」；
//   · 复制一份：分类与页原样复制（菜还是那几张卡），再改位置与时间。
// 菜能不能卖只读 SKU 表那边（dish-sheet.ts 的 dishSheetRowsNow：分类、出餐时间、出餐位置），这里不另存一份。
//
// 加锁（docs/LOCKING.md「电子菜单」）：菜单的写入先取电子菜单的咨询锁（与「待上平板」、删菜、从菜品建卡同一把，emenu_draft）
// → 这份菜单一行（FOR UPDATE，带页面打开时的版本，对不上 EMENU_CHANGED）→ 这份菜单的分类 id 升序（FOR UPDATE）→ 建卡、建分类、建页；
// 动到的分类版本号加一（正在排版面的那一页保存时会被拒绝、重新载入）。不带操作编号：一键导入只在空菜单上、补进只补还没上的、
// 换版只换还在文字页的，重提一次什么都不多做；新建、复制靠菜单名的唯一索引兜底（同 docs/LOCKING.md 电子菜单的新建分类）。

import { z } from 'zod';
import { MEAL_PERIOD_KEYS } from '@shared/dining-meals';
import { dishEnglishGaps, longNameIssues } from '@shared/dish-media-sheet';
import { DISH_SHEET_ROOMS } from '@shared/dish-sheet';
import { emenuLayoutInfo, EMENU_MAX_PAGES, stdBaseLayout, type EmenuLayout } from '@shared/emenu';
import {
  EMENU_MENU_MAX_NAME,
  EMENU_MENU_MAX_NAME_EN,
  IMAGE_PAGE_LAYOUT,
  IMAGE_PAGE_SLOTS,
  isLegacySectionCategory,
  layOutPages,
  menuSells,
  sortMealPeriods,
  TEXT_PAGE_LAYOUT,
  textRowsOf,
  type EmenuMenuZone,
  type MenuPendingDish,
  type MenuTodo,
  type MenuWork,
} from '@shared/emenu-menus';
import { isUniqueViolation, type Db, type Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { setTxTimeouts, withTx } from '../../lib/tx';
import { parse } from '../../lib/validate';
import { onDuplicate } from '../../lib/duplicate';
import { dishSheetRowsNow } from '../dish-sheet';
import { loadMenus } from './tablet-menu';

const changed = (what: string) => conflict('EMENU_CHANGED', `${what}刚刚被别人改过，请点「重新载入」看最新的再改`);
const nameTaken = (name: string) => conflict('MENU_NAME_TAKEN', `已有菜单「${name}」`);
/** 文字页：内置的「文字陈列」与工作台照它复制出来的（var_list_text_u…，迁移 1079 起后台能直接选） */
const isTextPage = (layout: string) => stdBaseLayout(layout) === TEXT_PAGE_LAYOUT;

// ───────────────────────── 读 ─────────────────────────

/** 菜单能勾的出餐位置：这家店在用的分区（叫「其他包房」的那一个合进「其他包房」一个勾，与 SKU 表的列一样） */
export async function menuZones(db: Db): Promise<EmenuMenuZone[]> {
  return db<{ id: number; name: string; buffet: boolean }[]>`
    SELECT id, name, buffet FROM dining_zones WHERE store_id = ${currentStoreId()} AND active AND name <> ${DISH_SHEET_ROOMS} ORDER BY sort_order, id`;
}

/**
 * 旧的写法（不带菜单的新建分类、「待上平板」旧接口）落到哪一份菜单：这家店排在最前的启用的；一份启用的都没有的，用（或建）一份「现在的菜单」（位置、时间全勾）。
 * 调用方已在事务里、已取电子菜单的咨询锁或马上要写分类
 */
export async function defaultMenuId(tx: Tx, staffId: number): Promise<number> {
  const store = currentStoreId();
  const [hit] = await tx<{ id: number }[]>`SELECT id FROM emenu_menus WHERE store_id = ${store} AND active ORDER BY sort_order, id LIMIT 1`;
  if (hit) return Number(hit.id);
  // 一份启用的都没有：用（停用了的开回来）或建一份「现在的菜单」，不落进停用的别的菜单（平板看不到，PR #603 CI 浏览器验收发现）
  const [named] = await tx<{ id: number }[]>`SELECT id FROM emenu_menus WHERE store_id = ${store} AND lower(btrim(name)) = '现在的菜单' FOR UPDATE`;
  if (named) {
    await tx`UPDATE emenu_menus SET active = true, version = version + 1, updated_by = ${staffId}, updated_at = now() WHERE id = ${named.id}`;
    return Number(named.id);
  }
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO emenu_menus (name, name_en, rooms, all_zones, periods, created_by, updated_by)
    VALUES ('现在的菜单', 'Menu', true, true, ${[...MEAL_PERIOD_KEYS]}::text[], ${staffId}, ${staffId})
    ON CONFLICT DO NOTHING RETURNING id`;
  if (row) return Number(row.id);
  // 别人同时建了：用那一份
  const [again] = await tx<{ id: number }[]>`SELECT id FROM emenu_menus WHERE store_id = ${store} AND lower(btrim(name)) = '现在的菜单'`;
  return Number(again!.id);
}

interface ItemFacts {
  id: number;
  name: string;
  menuName: string;
  nameEn: string;
  tagline: string;
  taglineEn: string;
  intro: string;
  introEn: string;
  attrs: string[];
  attrsEn: string[];
  image: boolean;
}

async function itemFacts(db: Db, ids: number[]): Promise<Map<number, ItemFacts>> {
  if (ids.length === 0) return new Map();
  const rows = await db<(Omit<ItemFacts, 'image'> & { imageId: number | null })[]>`
    SELECT id, name, dish_menu_name AS menu_name, dish_name_en AS name_en, dish_tagline AS tagline, dish_tagline_en AS tagline_en,
           dish_intro AS intro, dish_intro_en AS intro_en, dish_attrs AS attrs, dish_attrs_en AS attrs_en, dish_image_id AS image_id
    FROM service_items WHERE id IN ${db(ids)}`;
  return new Map(rows.map(({ imageId, ...r }) => [Number(r.id), { ...r, id: Number(r.id), image: imageId !== null }]));
}

const gapsOf = (f: ItemFacts) => dishEnglishGaps(f);

/** 这份菜单里排着的菜：每个价目项目在哪个分类的哪一页（卡的每个规格都算） */
async function menuPlacements(db: Db, menuId: number) {
  return db<{ itemId: number; dishId: number; categoryId: number; categoryName: string; pageId: number; layout: EmenuLayout; slotNo: number }[]>`
    SELECT sp.item_id, pd.dish_id, c.id AS category_id, c.name AS category_name, p.id AS page_id, p.layout, pd.slot_no
    FROM emenu_categories c JOIN emenu_pages p ON p.category_id = c.id JOIN emenu_page_dishes pd ON pd.page_id = p.id
    JOIN emenu_dish_specs sp ON sp.dish_id = pd.dish_id
    WHERE c.menu_id = ${menuId} AND c.active ORDER BY c.sort_order, c.id, p.sort_no, pd.slot_no`;
}

/** 这份菜单要做的事：一键导入能导几道、待上平板、要处理（MU5、MU26）。只读 */
export async function menuWork(db: Db, menuId: number): Promise<MenuWork> {
  const menu = (await loadMenus(db)).find((m) => m.id === menuId);
  if (!menu) throw notFound('菜单不存在，请重新载入');
  const { rows } = await dishSheetRowsNow(db);
  const zones = await menuZones(db);
  const placed = await menuPlacements(db, menuId);
  const inMenu = new Set(placed.map((p) => p.itemId));
  const sellable = rows.filter((r) => r.itemId !== undefined && menuSells(menu, zones, r));
  const sellIds = new Set(sellable.map((r) => r.itemId!));
  const facts = await itemFacts(db, [...new Set([...sellable.map((r) => r.itemId!), ...inMenu])]);

  const pending: MenuPendingDish[] = sellable
    .filter((r) => !inMenu.has(r.itemId!))
    .map((r) => {
      const f = facts.get(r.itemId!)!;
      return { itemId: r.itemId!, name: r.name, group: r.group, image: f.image, englishGaps: gapsOf(f) };
    });
  const todos: MenuTodo[] = [];
  for (const p of pending) if (p.englishGaps.length) todos.push({ kind: 'english', itemId: p.itemId, name: p.name, detail: `缺${p.englishGaps.join('、')}，进不了菜单` });
  const seen = new Set<number>();
  for (const p of placed) {
    if (seen.has(p.itemId)) continue;
    seen.add(p.itemId);
    const f = facts.get(p.itemId);
    if (!f) continue;
    if (!sellIds.has(p.itemId)) todos.push({ kind: 'unsellable', itemId: p.itemId, name: f.name, detail: `在「${p.categoryName}」：SKU 表里这份菜单的位置、时间都不卖了` });
    const gaps = gapsOf(f);
    if (gaps.length) todos.push({ kind: 'english', itemId: p.itemId, name: f.name, detail: `在「${p.categoryName}」，缺${gaps.join('、')}（英文模式下缺的那项不显示）` });
    if (f.image && isTextPage(p.layout)) todos.push({ kind: 'swap', itemId: p.itemId, name: f.name, detail: `在「${p.categoryName}」的文字页，有图了，能换到图文页` });
    const long = longNameIssues(f);
    if (long.length) todos.push({ kind: 'long', itemId: p.itemId, name: f.name, detail: `${long.join('、')}：去菜品图文写「平板上的菜名」` });
  }
  const legacy = await db<{ id: number; name: string }[]>`SELECT id, name FROM emenu_categories WHERE menu_id = ${menuId} AND active ORDER BY sort_order, id`;
  for (const c of legacy)
    if (isLegacySectionCategory(c.name)) todos.push({ kind: 'legacy', itemId: null, name: c.name, detail: '以前「待上平板」按价目表建的，确认没人排过页、用不上了再停用', categoryId: Number(c.id) });
  const importable = sellable.filter((r) => gapsOf(facts.get(r.itemId!)!).length === 0).length;
  return { menuId, importable, blocked: sellable.length - importable, pending, todos };
}

// ───────────────────────── 新建、修改、复制 ─────────────────────────

const MenuFields = z.object({
  name: z.string('请填写菜单名称').trim().min(1, '请填写菜单名称').max(EMENU_MENU_MAX_NAME, `菜单名称最多 ${EMENU_MENU_MAX_NAME} 个字`),
  nameEn: z.string().trim().max(EMENU_MENU_MAX_NAME_EN, `英文名最多 ${EMENU_MENU_MAX_NAME_EN} 个字符`).default(''),
  zoneIds: z
    .array(z.number().int().positive())
    .max(60)
    .default([])
    .transform((l) => [...new Set(l)].sort((a, b) => a - b)),
  rooms: z.boolean().default(false),
  allZones: z.boolean().default(false),
  periods: z
    .array(z.enum(MEAL_PERIOD_KEYS, '出餐时间不对'))
    .min(1, '至少勾一个出餐时间（早、中、晚、宵夜）')
    .max(MEAL_PERIOD_KEYS.length)
    .transform((l) => sortMealPeriods(l)),
  sortOrder: z.number().int().min(-9999).max(9999).default(0),
  active: z.boolean().default(true),
});
const MenuUpdate = MenuFields.extend({ version: z.number('缺少版本号，请重新载入').int().positive() });
const VersionInput = z.object({ version: z.number('缺少版本号，请重新载入').int().positive() });
const CopyInput = VersionInput.extend({ name: MenuFields.shape.name, nameEn: MenuFields.shape.nameEn });
const SwapInput = VersionInput.extend({ itemId: z.number().int().positive() });

type MenuData = z.output<typeof MenuFields>;

/** 位置至少勾一个（全勾、某个分区或「其他包房」）；勾的分区要是这家店在用的 */
async function checkPlaces(db: Db, m: Pick<MenuData, 'zoneIds' | 'rooms' | 'allZones'>) {
  if (!m.allZones && m.zoneIds.length === 0 && !m.rooms) throw unprocessable('MENU_NO_PLACE', '至少勾一个出餐位置');
  if (m.allZones || m.zoneIds.length === 0) return;
  const known = new Set((await menuZones(db)).map((z) => z.id));
  if (m.zoneIds.some((id) => !known.has(id))) throw unprocessable('MENU_ZONE_UNKNOWN', '勾的出餐位置有的已经停用或删掉了，请重新载入');
}

const auditMenu = (tx: Tx, ctx: OpContext, id: number, summary: string, detail: Record<string, unknown> = {}) =>
  writeAudit(tx, { staffId: ctx.actor.id, action: 'emenu_saved', targetType: 'emenu_menu', targetId: id, detail: { summary, ...detail }, ip: ctx.ip });

/** 先取电子菜单的咨询锁，再锁这份菜单一行、核对版本 */
async function lockMenu(tx: Tx, id: number, version: number) {
  await setTxTimeouts(tx);
  await tx`SELECT pg_advisory_xact_lock(hashtext('emenu_draft'))`;
  // 只认这家店的菜单（别家店的编号当不存在，#603 安全审查 P1）
  const [cur] = await tx<{ name: string; version: number }[]>`SELECT name, version FROM emenu_menus WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
  if (!cur) throw notFound('菜单不存在，请重新载入');
  if (cur.version !== version) throw changed(`菜单「${cur.name}」`);
  return cur;
}

const bumpMenu = (tx: Tx, id: number, staffId: number) => tx`UPDATE emenu_menus SET version = version + 1, updated_by = ${staffId}, updated_at = now() WHERE id = ${id}`;

export async function createMenu(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ id: number }> {
  const m = parse(MenuFields, raw);
  await checkPlaces(deps.sql, m);
  return withTx(deps.sql, async (tx) => {
    const [last] = await tx<{ n: number }[]>`SELECT coalesce(max(sort_order), 0)::int AS n FROM emenu_menus WHERE store_id = ${currentStoreId()}`;
    const [row] = await tx<{ id: number }[]>`
        INSERT INTO emenu_menus (name, name_en, zone_ids, rooms, all_zones, periods, sort_order, active, created_by, updated_by)
        VALUES (${m.name}, ${m.nameEn}, ${m.zoneIds}::bigint[], ${m.rooms}, ${m.allZones}, ${m.periods}::text[], ${m.sortOrder || last!.n + 10},
                ${m.active}, ${ctx.actor.id}, ${ctx.actor.id})
        RETURNING id`;
    await auditMenu(tx, ctx, Number(row!.id), `新建电子菜单「${m.name}」`);
    return { id: Number(row!.id) };
  }).catch(onDuplicate({ emenu_menus_name_uq: () => nameTaken(m.name) }));
}

export async function updateMenu(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<void> {
  const m = parse(MenuUpdate, raw);
  await deps.sql
    .begin(async (tx) => {
      const cur = await lockMenu(tx, id, m.version);
      // 先认是不是这家店的菜单，再核对勾的位置（别家店的编号一律当不存在）
      await checkPlaces(tx, m);
      await tx`
        UPDATE emenu_menus SET name = ${m.name}, name_en = ${m.nameEn}, zone_ids = ${m.zoneIds}::bigint[], rooms = ${m.rooms}, all_zones = ${m.allZones},
               periods = ${m.periods}::text[], sort_order = ${m.sortOrder}, active = ${m.active}, version = version + 1, updated_by = ${ctx.actor.id}, updated_at = now()
        WHERE id = ${id}`;
      await auditMenu(tx, ctx, id, `修改电子菜单「${cur.name}」${cur.name !== m.name ? ` → 「${m.name}」` : ''}${m.active ? '' : '（停用）'}`);
    })
    .catch(onDuplicate({ emenu_menus_name_uq: () => nameTaken(m.name) }));
}

/** 复制一份（MU2）：分类与页原样复制（菜还是那几张卡），位置、时间照原来的，复制好再改 */
export async function copyMenu(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<{ id: number }> {
  const input = parse(CopyInput, raw);
  return deps.sql
    .begin(async (tx) => {
      const cur = await lockMenu(tx, id, input.version);
      const cats = await tx<{ id: number; name: string; nameEn: string; sortOrder: number; active: boolean }[]>`
        SELECT id, name, name_en, sort_order, active FROM emenu_categories WHERE menu_id = ${id} ORDER BY id FOR UPDATE`;
      const [last] = await tx<{ n: number }[]>`SELECT coalesce(max(sort_order), 0)::int AS n FROM emenu_menus WHERE store_id = ${currentStoreId()}`;
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO emenu_menus (name, name_en, zone_ids, rooms, all_zones, periods, sort_order, active, created_by, updated_by)
        SELECT ${input.name}, ${input.nameEn}, zone_ids, rooms, all_zones, periods, ${last!.n + 10}, true, ${ctx.actor.id}, ${ctx.actor.id} FROM emenu_menus WHERE id = ${id}
        RETURNING id`;
      const newId = Number(row!.id);
      for (const c of cats) {
        const [nc] = await tx<{ id: number }[]>`
          INSERT INTO emenu_categories (menu_id, name, name_en, sort_order, active, created_by, updated_by)
          VALUES (${newId}, ${c.name}, ${c.nameEn}, ${c.sortOrder}, ${c.active}, ${ctx.actor.id}, ${ctx.actor.id}) RETURNING id`;
        const pages = await tx<{ id: number }[]>`SELECT id FROM emenu_pages WHERE category_id = ${c.id} ORDER BY sort_no`;
        for (const p of pages) {
          const [np] = await tx<{ id: number }[]>`
            INSERT INTO emenu_pages (category_id, sort_no, layout, title, title_en, crops)
            SELECT ${nc!.id}, sort_no, layout, title, title_en, crops FROM emenu_pages WHERE id = ${p.id} RETURNING id`;
          await tx`INSERT INTO emenu_page_dishes (page_id, slot_no, dish_id) SELECT ${np!.id}, slot_no, dish_id FROM emenu_page_dishes WHERE page_id = ${p.id}`;
        }
      }
      await auditMenu(tx, ctx, newId, `复制电子菜单「${cur.name}」为「${input.name}」：${cats.length} 个分类`, { from: id });
      return { id: newId };
    })
    .catch(onDuplicate({ emenu_menus_name_uq: () => nameTaken(input.name) }));
}

// ───────────────────────── 一键导入、补进、换版 ─────────────────────────

/** 这个价目项目的卡：有卡（没删）的用它（停用的开回来），没有的建一张只有这一个规格的 */
async function cardFor(tx: Tx, itemId: number, name: string, staffId: number): Promise<number> {
  const [had] = await tx<{ dishId: number; active: boolean }[]>`
    SELECT d.id AS dish_id, d.active FROM emenu_dish_specs sp JOIN emenu_dishes d ON d.id = sp.dish_id AND d.deleted_at IS NULL WHERE sp.item_id = ${itemId}`;
  if (had) {
    if (!had.active) await tx`UPDATE emenu_dishes SET active = true, version = version + 1, updated_by = ${staffId}, updated_at = now() WHERE id = ${had.dishId}`;
    return Number(had.dishId);
  }
  const [d] = await tx<{ id: number }[]>`INSERT INTO emenu_dishes (name, created_by, updated_by) VALUES (${name.trim().slice(0, 32)}, ${staffId}, ${staffId}) RETURNING id`;
  await tx`INSERT INTO emenu_dish_specs (dish_id, item_id) VALUES (${d!.id}, ${itemId})`;
  return Number(d!.id);
}

/** 这份菜单里叫这个名字的分类（同一份菜单里不重名）；没有就建在最后 */
async function categoryFor(tx: Tx, menuId: number, name: string, staffId: number): Promise<{ id: number; created: boolean }> {
  const label = name.trim().slice(0, 16) || '其他';
  const [hit] = await tx<{ id: number }[]>`SELECT id FROM emenu_categories WHERE menu_id = ${menuId} AND lower(btrim(name)) = lower(${label}) FOR UPDATE`;
  if (hit) return { id: Number(hit.id), created: false };
  const [last] = await tx<{ n: number }[]>`SELECT coalesce(max(sort_order), 0)::int AS n FROM emenu_categories WHERE menu_id = ${menuId}`;
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO emenu_categories (menu_id, name, sort_order, created_by, updated_by) VALUES (${menuId}, ${label}, ${last!.n + 10}, ${staffId}, ${staffId}) RETURNING id`;
  return { id: Number(row!.id), created: true };
}

/** 把排好的页接到这个分类后面，分类版本号加一 */
async function appendPages(tx: Tx, categoryId: number, pages: ReturnType<typeof layOutPages>, staffId: number, categoryName: string): Promise<number> {
  const [next] = await tx<{ n: number }[]>`SELECT coalesce(max(sort_no) + 1, 0)::int AS n FROM emenu_pages WHERE category_id = ${categoryId}`;
  for (const [i, p] of pages.entries()) {
    const sortNo = next!.n + i;
    if (sortNo >= EMENU_MAX_PAGES) throw unprocessable('PAGE_LIMIT', `分类「${categoryName}」的页数超过 ${EMENU_MAX_PAGES} 页了，请先整理这个分类`);
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO emenu_pages (category_id, sort_no, layout, title) VALUES (${categoryId}, ${sortNo}, ${p.layout}, ${emenuLayoutInfo(p.layout).titled && categoryName.length <= 8 ? categoryName : ''}) RETURNING id`;
    for (const [slot, dishId] of p.dishIds.entries()) if (dishId !== null) await tx`INSERT INTO emenu_page_dishes (page_id, slot_no, dish_id) VALUES (${row!.id}, ${slot}, ${dishId})`;
  }
  await tx`UPDATE emenu_categories SET version = version + 1, updated_by = ${staffId}, updated_at = now() WHERE id = ${categoryId}`;
  return pages.length;
}

/** 按 SKU 分类排进去：分组照 SKU 表的先后，每类有图在前、没图在后 */
async function placeByGroup(tx: Tx, menuId: number, list: MenuPendingDish[], facts: Map<number, ItemFacts>, staffId: number) {
  const groups = new Map<string, MenuPendingDish[]>();
  for (const d of list) groups.set(d.group, [...(groups.get(d.group) ?? []), d]);
  let categories = 0;
  let pages = 0;
  for (const [group, dishes] of groups) {
    const cat = await categoryFor(tx, menuId, group, staffId);
    if (cat.created) categories += 1;
    const placed = [];
    for (const d of dishes) {
      const f = facts.get(d.itemId)!;
      placed.push({ dishId: await cardFor(tx, d.itemId, f.name, staffId), image: f.image, rows: textRowsOf(f) });
    }
    pages += await appendPages(tx, cat.id, layOutPages(placed), staffId, group);
  }
  return { dishes: list.length, categories, pages };
}

/** 别人正好在这份菜单里新建了同名的分类、或给同一个项目建了卡：整批不写，请他重新载入再点（只补还没有的） */
const raced = (error: unknown): never => {
  if (isUniqueViolation(error)) throw changed('电子菜单');
  throw error;
};

/** 一键导入（MU1、MU25）：只在空菜单上；英文不齐的不导 */
export async function importMenu(deps: Deps, id: number, raw: unknown, ctx: OpContext) {
  const { version } = parse(VersionInput, raw);
  return deps.sql
    .begin(async (tx) => {
      const cur = await lockMenu(tx, id, version);
      const [has] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM emenu_categories WHERE menu_id = ${id}`;
      if (has!.n > 0) throw unprocessable('MENU_NOT_EMPTY', `「${cur.name}」里已经有分类了：一键导入只在空菜单上用，以后的新菜在「待上平板」里补进`);
      const work = await menuWork(tx, id);
      const list = work.pending.filter((d) => d.englishGaps.length === 0);
      if (list.length === 0)
        throw unprocessable('MENU_NOTHING_TO_IMPORT', work.blocked ? `这份菜单能卖的 ${work.blocked} 道英文都还不齐，先去「菜品图文」补` : '这份菜单的位置、时间里，SKU 表没有能卖的菜');
      const facts = await itemFacts(
        tx,
        list.map((d) => d.itemId),
      );
      const done = await placeByGroup(tx, id, list, facts, ctx.actor.id);
      await bumpMenu(tx, id, ctx.actor.id);
      await auditMenu(tx, ctx, id, `「${cur.name}」一键导入：${done.dishes} 道菜、${done.categories} 个分类、${done.pages} 页${work.blocked ? `；${work.blocked} 道英文不齐没导` : ''}`, done);
      return { ...done, blocked: work.blocked };
    })
    .catch(raced);
}

/** 待上平板「全部补进」（MU5）：英文齐的按 SKU 分类接到后面（没有这个分类就建）；英文不齐的不补 */
export async function fillMenu(deps: Deps, id: number, raw: unknown, ctx: OpContext) {
  const { version } = parse(VersionInput, raw);
  return deps.sql
    .begin(async (tx) => {
      const cur = await lockMenu(tx, id, version);
      await tx`SELECT id FROM emenu_categories WHERE menu_id = ${id} ORDER BY id FOR UPDATE`;
      const work = await menuWork(tx, id);
      const list = work.pending.filter((d) => d.englishGaps.length === 0);
      if (list.length === 0) return { dishes: 0, categories: 0, pages: 0, blocked: work.pending.length };
      const facts = await itemFacts(
        tx,
        list.map((d) => d.itemId),
      );
      const done = await placeByGroup(tx, id, list, facts, ctx.actor.id);
      await bumpMenu(tx, id, ctx.actor.id);
      await auditMenu(tx, ctx, id, `「${cur.name}」待上平板全部补进：${done.dishes} 道菜、新建 ${done.categories} 个分类、${done.pages} 页`, done);
      return { ...done, blocked: work.pending.length - list.length };
    })
    .catch(raced);
}

/** 补了照片的菜从文字页换到图文页（MU26）：文字页上那一格空出来（撤空的页删掉），接到这个分类最后一张「三菜 · 等宽」后面，满了另起一页 */
export async function swapMenuDish(deps: Deps, id: number, raw: unknown, ctx: OpContext) {
  const { version, itemId } = parse(SwapInput, raw);
  return deps.sql.begin(async (tx) => {
    const cur = await lockMenu(tx, id, version);
    await tx`SELECT id FROM emenu_categories WHERE menu_id = ${id} ORDER BY id FOR UPDATE`;
    const facts = (await itemFacts(tx, [itemId])).get(itemId);
    if (!facts) throw notFound('这道菜找不到了，请重新载入');
    if (!facts.image) throw unprocessable('DISH_NO_IMAGE', `「${facts.name}」还没有主图，先在菜品图文里传`);
    const on = (await menuPlacements(tx, id)).filter((p) => p.itemId === itemId && isTextPage(p.layout));
    if (on.length === 0) return { moved: 0 };
    const touched = new Set<number>();
    for (const p of on) {
      await tx`DELETE FROM emenu_page_dishes WHERE page_id = ${p.pageId} AND slot_no = ${p.slotNo}`;
      await tx`DELETE FROM emenu_pages pg WHERE pg.id = ${p.pageId} AND NOT EXISTS (SELECT 1 FROM emenu_page_dishes pd WHERE pd.page_id = pg.id)`;
      touched.add(p.categoryId);
    }
    for (const categoryId of touched) {
      const dishId = on.find((p) => p.categoryId === categoryId)!.dishId;
      // 删掉撤空的页以后页号重新连起来
      // （页号 0–199、一个分类最多 60 页：先挪到 100 以后再挪回来，不撞唯一约束）
      await tx`
        UPDATE emenu_pages p SET sort_no = n.rn - 1 + 100 FROM (SELECT id, row_number() OVER (ORDER BY sort_no) AS rn FROM emenu_pages WHERE category_id = ${categoryId}) n
        WHERE p.id = n.id`;
      await tx`UPDATE emenu_pages SET sort_no = sort_no - 100 WHERE category_id = ${categoryId}`;
      const [last] = await tx<{ id: number; used: number }[]>`
        SELECT p.id, (SELECT count(*) FROM emenu_page_dishes pd WHERE pd.page_id = p.id)::int AS used
        FROM emenu_pages p WHERE p.category_id = ${categoryId} AND p.layout = ${IMAGE_PAGE_LAYOUT} ORDER BY p.sort_no DESC LIMIT 1`;
      if (last && last.used < IMAGE_PAGE_SLOTS) {
        const [slot] = await tx<{ n: number }[]>`SELECT coalesce(max(slot_no) + 1, 0)::int AS n FROM emenu_page_dishes WHERE page_id = ${last.id}`;
        if (slot!.n < IMAGE_PAGE_SLOTS) await tx`INSERT INTO emenu_page_dishes (page_id, slot_no, dish_id) VALUES (${last.id}, ${slot!.n}, ${dishId})`;
        else await newImagePageAfterImages(tx, categoryId, dishId);
      } else await newImagePageAfterImages(tx, categoryId, dishId);
      await tx`UPDATE emenu_categories SET version = version + 1, updated_by = ${ctx.actor.id}, updated_at = now() WHERE id = ${categoryId}`;
    }
    await bumpMenu(tx, id, ctx.actor.id);
    await auditMenu(tx, ctx, id, `「${cur.name}」把「${facts.name}」从文字页换到图文页`, { itemId });
    return { moved: on.length };
  });
}

/** 新起一张「三菜 · 等宽」：排在这个分类最后一张图文页后面（没有图文页的排在最前）；哪些算文字页同 isTextPage */
async function newImagePageAfterImages(tx: Tx, categoryId: number, dishId: number) {
  const [after] = await tx<{ n: number }[]>`
    SELECT coalesce(max(sort_no) + 1, 0)::int AS n FROM emenu_pages WHERE category_id = ${categoryId} AND layout !~ '^(var_)?list_text(_|$)'`;
  const [count] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM emenu_pages WHERE category_id = ${categoryId}`;
  if (count!.n >= EMENU_MAX_PAGES) throw unprocessable('PAGE_LIMIT', `这个分类的页数到 ${EMENU_MAX_PAGES} 页了，请先整理`);
  // 后面的页往后挪一位（先挪到不冲突的号上）
  await tx`UPDATE emenu_pages SET sort_no = sort_no + 100 WHERE category_id = ${categoryId} AND sort_no >= ${after!.n}`;
  await tx`UPDATE emenu_pages SET sort_no = sort_no - 99 WHERE category_id = ${categoryId} AND sort_no >= 100`;
  const [row] = await tx<{ id: number }[]>`INSERT INTO emenu_pages (category_id, sort_no, layout) VALUES (${categoryId}, ${after!.n}, ${IMAGE_PAGE_LAYOUT}) RETURNING id`;
  await tx`INSERT INTO emenu_page_dishes (page_id, slot_no, dish_id) VALUES (${row!.id}, 0, ${dishId})`;
}
