// 电子菜单「按价目表覆盖」（品牌部菜单覆盖，店主 2026-12-10：「用表格中所有菜品图文覆盖电子菜单中的所有菜品图文；每道菜品对应表格中的
// 名称、图片、英文都需要一一对应」；docs/PRICE_CATALOG.md 第 11 节、docs/EMENU.md 第 4.1 节）。
//
// 生效中的价目表里能点的零点菜品，每一道在电子菜单里对应且只对应一道菜：
//   · 中文名、英文名、图片照表（表里没有图、没有英文的就空着，不留原来的）；单位照表，表里没写或超过 4 个字的照旧（新建的写「份」）；
//   · 原来就放着这个项目、只有这一个规格的那道菜原地改；和别的规格并在一道菜里的（大份 / 小份）拆出来另建一道；
//   · 按「餐段·分类」分类（早餐·粥品、晚餐·中式零点……），早、午、晚的带上供应时段；照表里的先后用「三菜 · 等宽」的版面每页 3 道排
//     （每道菜都有自己的图），这几个分类原来的页整批换掉；
//   · 表外的餐厅菜停用并撤出菜单页（酒、饮料、饮品、茶、咖啡与水吧、果吧、要技师的不算，和价目表「覆盖餐厅原有的菜」同一条线，BM2）；
//     撤空了的页删掉，一页也不剩的分类停用（原来的「餐饮」一类就这样收掉）。
// 待定价（2 楼零点表里没有售价）的建不成收银项目、进不了电子菜单，补价后再点一次（BM5）。
//
// 加锁：电子菜单的咨询锁（与「生成初稿」同一把，全部串行）→ 全部分类按 id 升序 FOR UPDATE（分类的保存只锁分类一行）→
// 涉及的菜品按 id 升序 FOR UPDATE（菜品的保存只锁菜品一行，不锁分类，不会反过来）；读价目表、收银项目不加锁。
// 不带操作编号：再点一次结果一样（已经对上的原地改成一样的）。「一个项目只在一道菜里」的唯一索引兜底：
// 生成的时候别人正好把同一个项目放进了别的菜，整批不写，请他再点一次。

import { EMENU_LAYOUT_INFO, EMENU_MAX_PAGES, type EmenuAdmin, type EmenuReplaceResult } from '@shared/emenu';
import { diningSlotOf } from '@shared/dining';
import { priceCategoriesOf, priceNameKey } from '@shared/price-catalog';
import { isUniqueViolation, type Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { conflict, unprocessable } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { setTxTimeouts } from '../../lib/tx';
import { loadDiningOutlets } from '../dining-v8139';
import { activePriceCatalog, DRINK_GROUP, emenuDishName, NOT_ITEMS, sellable } from '../price-catalog';
import { emenuAdmin } from './admin';

/** 版面：每道菜都有自己的图 */
const LAYOUT = 'trio_row' as const;
const PER_PAGE = EMENU_LAYOUT_INFO[LAYOUT].slots;
const UNIT_MAX = 4;

const periodsOf = (group: string) => (group.startsWith('早餐') ? ['breakfast'] : group.startsWith('午餐') ? ['lunch'] : group.startsWith('晚餐') ? ['dinner'] : []);

interface Target {
  itemId: number;
  name: string;
  nameEn: string;
  unit: string;
  imageId: number | null;
  category: string;
  periods: string[];
}

/** 生效中价目表里能点的零点菜品（照表里的先后：先按分类的先后，同一分类按表里的行），对上它建成的收银项目 */
async function targetsOf(tx: Tx): Promise<{ targets: Target[]; pendingPrice: number; notBuilt: string[] }> {
  const { set, entries } = await activePriceCatalog(tx);
  if (!set) throw unprocessable('NO_ACTIVE_CATALOG', '还没有生效的价目表：先在「价目与套餐 → 全品类价目表」把品牌部的表导入并切换生效');
  const { byEntry } = priceCategoriesOf(entries);
  const dishes = entries
    .map((e, i) => ({ e, c: byEntry[i]!, i }))
    .filter(({ e }) => e.sheet === 'dish' && !NOT_ITEMS.has(e.kind) && e.active)
    .sort((a, b) => a.c.sort - b.c.sort || a.i - b.i);
  const links = new Map(
    (await tx<{ entryKey: string; itemId: number }[]>`SELECT entry_key, item_id FROM price_catalog_links WHERE store_id = ${currentStoreId()}`).map((l) => [l.entryKey, Number(l.itemId)]),
  );
  const ids = [...new Set(dishes.map(({ e }) => links.get(priceNameKey(e))).filter((x): x is number => x !== undefined))];
  const live = new Set(ids.length ? (await tx<{ id: number }[]>`SELECT id FROM service_items WHERE id IN ${tx(ids)} AND active AND dish_deleted_at IS NULL`).map((r) => Number(r.id)) : []);
  const targets: Target[] = [];
  const seen = new Set<number>();
  const notBuilt: string[] = [];
  let pendingPrice = 0;
  for (const { e, c } of dishes) {
    if (!sellable(e)) {
      pendingPrice += 1;
      continue;
    }
    const itemId = links.get(priceNameKey(e));
    if (itemId === undefined || !live.has(itemId)) {
      notBuilt.push(e.name);
      continue;
    }
    if (seen.has(itemId)) continue;
    seen.add(itemId);
    const unit = e.unit.trim();
    targets.push({
      itemId,
      name: emenuDishName(e.name),
      nameEn: (e.nameEn ?? '').trim().slice(0, 80),
      unit: unit && unit.length <= UNIT_MAX ? unit : '',
      imageId: e.imageId ?? null,
      category: `${c.group}·${c.name}`.slice(0, 16),
      periods: periodsOf(c.group),
    });
  }
  return { targets, pendingPrice, notBuilt };
}

export async function replaceEmenuFromCatalog(deps: Deps, ctx: OpContext): Promise<EmenuAdmin & { replaced: EmenuReplaceResult }> {
  const replaced = await deps.sql
    .begin(async (tx) => {
      await setTxTimeouts(tx);
      await tx`SELECT pg_advisory_xact_lock(hashtext('emenu_draft'))`;
      const { targets, pendingPrice, notBuilt } = await targetsOf(tx);
      if (!targets.length) {
        throw unprocessable(
          'NO_CATALOG_DISHES',
          pendingPrice ? `生效中的价目表里的零点菜品都还待定价（${pendingPrice} 道），补上售价、切换生效后再覆盖` : '生效中的价目表里没有能点的零点菜品：先把品牌部的表导入并切换生效',
        );
      }
      const categories = await tx<{ id: number; name: string; sortOrder: number }[]>`SELECT id, name, sort_order FROM emenu_categories ORDER BY id FOR UPDATE`;
      const specs = await tx<{ dishId: number; itemId: number }[]>`SELECT dish_id, item_id FROM emenu_dish_specs`;
      const dishOfItem = new Map(specs.map((s) => [Number(s.itemId), Number(s.dishId)]));
      const specsOf = new Map<number, number[]>();
      for (const s of specs) specsOf.set(Number(s.dishId), [...(specsOf.get(Number(s.dishId)) ?? []), Number(s.itemId)]);
      const targetItems = new Set(targets.map((t) => t.itemId));

      // 表里每道菜在电子菜单里的那道：只有这一个规格的原地改；和别的规格并在一起的拆出来（donor），没有的新建
      const reuse = new Map<number, number>();
      const donors = new Set<number>();
      for (const t of targets) {
        const d = dishOfItem.get(t.itemId);
        if (d === undefined) continue;
        if (specsOf.get(d)!.length === 1) reuse.set(t.itemId, d);
        else donors.add(d);
      }
      // 表外的餐厅菜：每个规格（拆完以后剩下的）都是餐厅的菜、不是酒水饮品、不要技师
      const otherDishes = await tx<{ id: number }[]>`SELECT id FROM emenu_dishes WHERE active ORDER BY id`;
      const keptIds = new Set(reuse.values());
      const restItems = [...new Set(specs.map((s) => Number(s.itemId)).filter((id) => !targetItems.has(id)))];
      const itemRows = restItems.length
        ? await tx<{ id: number; category: string; diningOutlet: string | null; diningGroup: string; technicianRequired: boolean; stationName: string | null }[]>`
            SELECT i.id, i.category, i.dining_outlet, i.dining_group, i.technician_required, k.name AS station_name
            FROM service_items i LEFT JOIN kitchen_stations k ON k.id = i.station_id WHERE i.id IN ${tx(restItems)}`
        : [];
      const outlets = await loadDiningOutlets(tx);
      const restaurantFood = new Map(
        itemRows.map((r) => {
          const slot = diningSlotOf({ outlet: r.diningOutlet, group: r.diningGroup, category: r.category, stationName: r.stationName }, outlets);
          return [Number(r.id), !r.technicianRequired && slot.outlet === 'restaurant' && !DRINK_GROUP.test(slot.group)];
        }),
      );
      const retire = new Set<number>();
      for (const { id } of otherDishes) {
        const d = Number(id);
        if (keptIds.has(d)) continue;
        const rest = (specsOf.get(d) ?? []).filter((x) => !targetItems.has(x));
        // 规格全拆走了的（只剩表里的菜）也停用；没有规格的菜不动
        if ((specsOf.get(d) ?? []).length && rest.every((x) => restaurantFood.get(x) === true)) retire.add(d);
      }
      // 涉及的菜品按 id 升序锁上
      const lockDishes = [...new Set([...keptIds, ...donors, ...retire])].sort((a, b) => a - b);
      if (lockDishes.length) await tx`SELECT id FROM emenu_dishes WHERE id IN ${tx(lockDishes)} ORDER BY id FOR UPDATE`;

      // 拆：从并在一起的菜里拿走表里的规格
      for (const d of donors) {
        const moved = specsOf.get(d)!.filter((x) => targetItems.has(x));
        await tx`DELETE FROM emenu_dish_specs WHERE dish_id = ${d} AND item_id IN ${tx(moved)}`;
        await tx`UPDATE emenu_dishes SET version = version + 1, updated_by = ${ctx.actor.id}, updated_at = now() WHERE id = ${d}`;
      }
      // 表外的餐厅菜：停用、撤出菜单页
      if (retire.size) {
        await tx`UPDATE emenu_dishes SET active = false, version = version + 1, updated_by = ${ctx.actor.id}, updated_at = now() WHERE id IN ${tx([...retire])} AND active`;
      }
      // 表里的菜：原地改或新建，名称、英文、单位、图照表
      let created = 0;
      let updated = 0;
      const dishOfTarget = new Map<number, number>();
      for (const t of targets) {
        const had = reuse.get(t.itemId);
        if (had !== undefined) {
          const [row] = await tx<{ changed: boolean }[]>`
            UPDATE emenu_dishes SET name = ${t.name}, name_en = ${t.nameEn}, unit = coalesce(nullif(${t.unit}, ''), unit), image_id = ${t.imageId}, active = true,
              version = version + 1, updated_by = ${ctx.actor.id}, updated_at = now()
            WHERE id = ${had}
              AND (name <> ${t.name} OR name_en <> ${t.nameEn} OR coalesce(nullif(${t.unit}, ''), unit) <> unit OR image_id IS DISTINCT FROM ${t.imageId}::bigint OR NOT active)
            RETURNING true AS changed`;
          if (row) updated += 1;
          dishOfTarget.set(t.itemId, had);
          continue;
        }
        const [d] = await tx<{ id: number }[]>`
          INSERT INTO emenu_dishes (name, name_en, unit, image_id, created_by, updated_by)
          VALUES (${t.name}, ${t.nameEn}, ${t.unit || '份'}, ${t.imageId}, ${ctx.actor.id}, ${ctx.actor.id}) RETURNING id`;
        await tx`INSERT INTO emenu_dish_specs (dish_id, item_id) VALUES (${d!.id}, ${t.itemId})`;
        dishOfTarget.set(t.itemId, Number(d!.id));
        created += 1;
      }
      // 撤出菜单页：停用的、表里的（下面按表重排）
      const offPages = [...retire, ...dishOfTarget.values()];
      const touched = new Set(
        (
          await tx<{ categoryId: number }[]>`
            DELETE FROM emenu_page_dishes pd USING emenu_pages p WHERE p.id = pd.page_id AND pd.dish_id IN ${tx(offPages)} RETURNING p.category_id`
        ).map((r) => Number(r.categoryId)),
      );

      // 表里的分类：按表里的先后排在最前面，原来的页整批换成「三菜 · 等宽」
      const byName = new Map(categories.map((c) => [c.name.trim().toLowerCase(), c]));
      const order = [...new Set(targets.map((t) => t.category))];
      const lowest = Math.min(0, ...categories.filter((c) => !order.some((n) => n.trim().toLowerCase() === c.name.trim().toLowerCase())).map((c) => Number(c.sortOrder)));
      const base = Math.max(-9999, lowest - 10 * order.length);
      let newCategories = 0;
      let pages = 0;
      const mine = new Set<number>();
      for (const [n, name] of order.entries()) {
        const list = targets.filter((t) => t.category === name);
        if (Math.ceil(list.length / PER_PAGE) > EMENU_MAX_PAGES) throw unprocessable('PAGE_LIMIT', `分类「${name}」的菜太多，超过 ${EMENU_MAX_PAGES} 页了`);
        const periods = `{${list[0]!.periods.join(',')}}`;
        let id = byName.get(name.trim().toLowerCase())?.id;
        if (id === undefined) {
          const [c] = await tx<{ id: number }[]>`
            INSERT INTO emenu_categories (name, sort_order, periods, created_by, updated_by) VALUES (${name}, ${base + 10 * n}, ${periods}::text[], ${ctx.actor.id}, ${ctx.actor.id}) RETURNING id`;
          id = Number(c!.id);
          newCategories += 1;
        } else {
          await tx`DELETE FROM emenu_pages WHERE category_id = ${id}`;
          await tx`
            UPDATE emenu_categories SET sort_order = ${base + 10 * n}, periods = ${periods}::text[], active = true, version = version + 1, updated_by = ${ctx.actor.id}, updated_at = now()
            WHERE id = ${id}`;
        }
        mine.add(Number(id));
        for (let i = 0; i < list.length; i += PER_PAGE) {
          const [p] = await tx<{ id: number }[]>`INSERT INTO emenu_pages (category_id, sort_no, layout, title) VALUES (${id}, ${i / PER_PAGE}, ${LAYOUT}, '') RETURNING id`;
          for (const [slot, t] of list.slice(i, i + PER_PAGE).entries()) {
            await tx`INSERT INTO emenu_page_dishes (page_id, slot_no, dish_id) VALUES (${p!.id}, ${slot}, ${dishOfTarget.get(t.itemId)!})`;
          }
          pages += 1;
        }
      }
      // 别的分类：撤空了的页删掉，一页也不剩的分类停用
      for (const id of [...touched].filter((x) => !mine.has(x)).sort((a, b) => a - b)) {
        await tx`DELETE FROM emenu_pages p WHERE p.category_id = ${id} AND NOT EXISTS (SELECT 1 FROM emenu_page_dishes pd WHERE pd.page_id = p.id)`;
        await tx`
          UPDATE emenu_categories SET active = active AND EXISTS (SELECT 1 FROM emenu_pages p WHERE p.category_id = ${id}),
            version = version + 1, updated_by = ${ctx.actor.id}, updated_at = now()
          WHERE id = ${id}`;
      }
      const result: EmenuReplaceResult = { dishes: targets.length, created, updated, retired: retire.size, categories: newCategories, pages, pendingPrice, notBuilt };
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'emenu_saved',
        targetType: 'emenu',
        detail: {
          summary: `按价目表覆盖电子菜单：零点菜品 ${targets.length} 道（新建 ${created}、改了 ${updated}），表外的餐厅菜撤下 ${retire.size} 道，${order.length} 个分类、${pages} 页`,
          ...result,
        },
        ip: ctx.ip,
      });
      return result;
    })
    .catch((error: unknown) => {
      if (isUniqueViolation(error)) throw conflict('EMENU_CHANGED', '电子菜单刚刚被别人改过，请再点一次「按价目表覆盖」');
      throw error;
    });
  return { ...(await emenuAdmin(deps.sql)), replaced };
}
