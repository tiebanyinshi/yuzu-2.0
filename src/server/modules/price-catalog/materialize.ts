// 价目表重做第一批：落库到收银项目（docs/PRICE_CATALOG.md 第 7 节，PC19–PC21；迁移 240）。
// 生效中的价目表每一项都对上一个收银项目，前台开单、房态中心登记、点单页取的就是这一份：
//   · 已对接的（第四批手动 / 按名称对上的）照旧用原来那个，只补上分类编码、分类名称、上一级、排序；
//   · 没对接的新建一个（catalog_managed）并对接上，价格随后由 syncLinkedPrices 写；
//   · 价目表新建的那些，名称、时长、是否要技师、适用性别、停用跟着价目表走；待定价、不可下单、已停用的停用（不能下单）。
//     按摩及助浴照 massage-sync.ts（店主 2026-12-26，第 19 节）：同板块有老项目的，类别照老项目，没有的用板块名；改了板块（如头疗房 → SPA）类别一起改（PC35，店主 2026-12-18）；
//     以前改了板块、类别没跟上的，应用启动时对齐一次（alignPriceItemCategories）。
// 不落库的：服务费（比例，结账时算）、房型 / 轰趴房 / 餐饮包房（房间按房态中心开房，不是卖给客人的项目，试算照旧按价目表算）。
// 只有本店（编号 1）新建收银项目（收银项目全公司一份）；第二家店只同步本店价（第四批）。
// 菜品 SKU 表第 3 批 3c（店主 2026-12-14）：零点菜品不在价目表里管了——菜只在「餐饮 → 菜品管理」建、改、上传《菜品SKU》表，
// 这里不再建菜、不再对接菜、不再写菜的图与英文、不再按价目表上下架菜（以前价目表建的菜照旧是菜品管理里的菜）。
// 对上门店原有的同名收银项目（不是价目表新建的）时，补齐上得了房态中心的那几样（PC28，店主 2026-11-24：正式服原有同名项目
// 对上以后房态中心看不到）：按摩及助浴标「需要技师」、名称与时长照价目表（名称 2026-12-26 起，PC38）；类别不动。
// 双价的「专业 / 优选」两档由 syncLinkedPrices 写（本店去掉原来的「标准」档）。

import { PRICE_NOT_ITEM_KINDS, priceCategoriesOf, type PriceCatalogEntry, type PriceCategory } from '@shared/price-catalog';
import type { PriceItemHeld } from '@shared/price-item-sync';
import type { Sql, Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import { currentStoreId, DEFAULT_STORE_ID } from '../../lib/store-context';
import { applyMassage, ensureMassageGroups, entryIndexByKey, genderOf, lockServiceItems, massageState, minutesOf, priceTiersOf, sellable } from './massage-sync';

/**
 * 不落库的类型。门票、夜间票（8.1.34，店主 2026-11-24 价目重构）也不建收银项目：门票费由前台结账按「门票」票种（ticket_types）按在店时长算，
 * 再建一个能挂单的「入场」项目会重复收费（docs/PRICE_V8134.md）。餐票 1206-03 起也不建（客人吃饭走餐厅入口登记，餐价只认「餐段」）；
 * 这三类 1206-03 起整个不在价目表里管（读条目时就略过，@shared/price-catalog PRICE_MOVED_KINDS），以前建出来的由迁移 866 停用。
 */
export const NOT_ITEMS = PRICE_NOT_ITEM_KINDS;

/** 收银项目上的类别（部门营业额、券、会员折扣按它算；PC21） */
export function itemCategoryOf(e: Pick<PriceCatalogEntry, 'sheet' | 'kind' | 'section'>): string {
  switch (e.sheet) {
    case 'store':
      return e.kind === 'meal_ticket' ? '餐饮' : '入场';
    case 'entertainment':
      return '娱乐';
    case 'massage':
      return e.section || '康美';
    default:
      return '其他';
  }
}

export interface MaterializeResult {
  created: number;
  /** 照价目表改了的技师项目 */
  fitted: { itemId: number; name: string; changes: string[] }[];
  /** 价目表里没有、停用了的技师项目 */
  stopped: { itemId: number; name: string }[];
  /** 价目表里没有、先不停的（有人在做、有预约，次卡、兑换券没用完） */
  held: PriceItemHeld[];
  /** 按摩条目 entryKey → 关联收银项目 ID */
  itemIdByKey: Record<string, number>;
}

/**
 * 在调用方的事务里（价目表那几行已经锁住）把生效中的价目表落到收银项目。keys 给了只处理这几项。
 * 按摩及助浴照 massage-sync.ts 算出来的同一份写（categories：认不准的分类选了哪个；fixCategories：点「套用」时把对不上的分类也改过来）；
 * 别的表照旧：没对接的新建或对上同名的，价目表新建的名称、时长、停用跟着走。返回新建了几个、改了、停了哪些
 */
export async function materializeCatalog(
  tx: Tx,
  entries: PriceCatalogEntry[],
  opts: { keys?: string[]; staffId: number; categories?: Readonly<Record<string, string>>; fixCategories?: boolean },
): Promise<MaterializeResult> {
  const storeId = currentStoreId();
  const out: MaterializeResult = { created: 0, fitted: [], stopped: [], held: [], itemIdByKey: {} };
  // 收银项目全公司一份，名称、分类、停用只跟本店（编号 1）的价目表走；第二家店的价目表只写本店价（syncLinkedPrices），
  // 不碰收银项目这一行——否则第二家店切换生效时会按它那份把总店在售的项目停用、改名（测试会话 8.1.32 报告：分店启用后总店的「斯诺克」被停用）
  if (storeId !== DEFAULT_STORE_ID) return out;
  const { byEntry } = priceCategoriesOf(entries);
  // 同名的在用项优先（与对比、对接同一个键）
  const byKey = new Map<string, { e: PriceCatalogEntry; c: PriceCategory }>([...entryIndexByKey(entries)].map(([k, i]) => [k, { e: entries[i]!, c: byEntry[i]! }]));
  const wanted = opts.keys ? new Set(opts.keys) : null;
  // 严格遵守全局锁序：先补齐缺失的唯一项目分类（item_room_groups），再按 id 升序锁不是菜的收银项目
  await ensureMassageGroups(tx, entries);
  await lockServiceItems(tx);
  const massage = await applyMassage(tx, await massageState(tx, entries, opts.categories), { wanted, staffId: opts.staffId, choices: opts.categories, fixCategories: opts.fixCategories });
  Object.assign(out, massage);

  const links = new Map((await tx<{ entryKey: string; itemId: number }[]>`SELECT entry_key, item_id FROM price_catalog_links WHERE store_id = ${storeId}`).map((l) => [l.entryKey, Number(l.itemId)]));
  // 已有同名收银项目的（名称不管空格、大小写，恰好一个在用、还没对接、价目表里也只有一项叫这个名字）对上它，不另建（与按名称自动对接同一条规则）。
  // 菜（挂了出品档口的）不对（3c：价目表不管菜）
  const usedItems = new Set(links.values());
  const nameKey = (s: string) => s.replace(/\s+/g, '').toLowerCase();
  const itemsByName = new Map<string, number[]>();
  for (const it of await tx<{ id: number; name: string }[]>`SELECT id, name FROM service_items WHERE active AND NOT catalog_managed AND station_id IS NULL ORDER BY id`) {
    itemsByName.set(nameKey(it.name), [...(itemsByName.get(nameKey(it.name)) ?? []), Number(it.id)]);
  }
  const entriesByName = new Map<string, number>();
  for (const [, { e }] of byKey) if (e.active) entriesByName.set(nameKey(e.name), (entriesByName.get(nameKey(e.name)) ?? 0) + 1);
  for (const [key, { e, c }] of byKey) {
    if (e.sheet === 'massage' || (wanted && !wanted.has(key))) continue;
    const itemId = links.get(key);
    if (itemId !== undefined) {
      // 已对接：补分类；价目表新建的还跟着改名称、时长、停用
      await tx`
        UPDATE service_items SET catalog_key = ${key}, catalog_category_code = ${c.code}, catalog_category_name = ${c.name}, catalog_group = ${c.group}, catalog_sort = ${c.sort},
          catalog_code = ${e.code || null}, updated_at = clock_timestamp()
        WHERE id = ${itemId}`;
      await tx`
        UPDATE service_items SET name = ${e.name}, duration_minutes = ${minutesOf(e)}, gender = ${genderOf(e)},
          technician_required = false, active = ${sellable(e)}, updated_at = clock_timestamp()
        WHERE id = ${itemId} AND catalog_managed AND dish_deleted_at IS NULL`;
      continue;
    }
    // 待定价的先不建（收银项目必须有价），补价后再建
    if (!sellable(e)) continue;
    // 以前建过、后来取消了对接的：重新对上，不再建一个
    const [had] = await tx<{ id: number }[]>`SELECT id FROM service_items WHERE catalog_key = ${key} AND catalog_managed FOR NO KEY UPDATE`;
    let id = had ? Number(had.id) : null;
    const same = itemsByName.get(nameKey(e.name));
    if (id === null && same?.length === 1 && !usedItems.has(same[0]!) && entriesByName.get(nameKey(e.name)) === 1) {
      id = same[0]!;
      await tx`
        UPDATE service_items SET catalog_key = ${key}, catalog_category_code = ${c.code}, catalog_category_name = ${c.name}, catalog_group = ${c.group}, catalog_sort = ${c.sort},
          catalog_code = ${e.code || null}, updated_at = clock_timestamp()
        WHERE id = ${id}`;
    }
    if (id === null) {
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO service_items ${tx({
          name: e.name,
          category: itemCategoryOf(e),
          price: e.priceCents!,
          active: true,
          sort_order: c.sort,
          duration_minutes: minutesOf(e),
          gender: genderOf(e),
          technician_required: false,
          catalog_key: key,
          catalog_managed: true,
          catalog_category_code: c.code,
          catalog_category_name: c.name,
          catalog_group: c.group,
          catalog_sort: c.sort,
          catalog_code: e.code || null,
        } as never)}
        RETURNING id`;
      id = Number(row!.id);
      for (const [tier, price] of priceTiersOf(e)) await tx`INSERT INTO service_item_prices (item_id, tier, price) VALUES (${id}, ${tier}, ${price})`;
      out.created += 1;
    }
    await tx`INSERT INTO price_catalog_links (store_id, entry_key, item_id, created_by) VALUES (${storeId}, ${key}, ${id}, ${opts.staffId})`;
    links.set(key, id);
    usedItems.add(id);
  }
  // 整份同步（切换生效、回滚）时：价目表新建的、这份价目表里已经没有的那些停用（已开的单照旧显示原名称、原价）。
  // 技师项目上面已经处理过（有人在做的先不停）；菜（挂了出品档口的）不动：零点菜品 3c 起不在价目表里管，以前价目表建的菜是菜品管理里的菜
  if (!wanted) {
    const keep = [...byKey.keys()];
    await tx`
      UPDATE service_items SET active = false, updated_at = clock_timestamp()
      WHERE catalog_managed AND active AND NOT technician_required AND NOT (catalog_key = ANY(${keep}::text[])) AND station_id IS NULL`;
  }
  return out;
}

/** 类别没跟上唯一项目分类（MC3）的收银项目：room_group_id 非空但只读镜像 category 与 item_room_groups.name 不一致 */
async function staleItemCategories(db: Sql | Tx): Promise<{ itemId: number; name: string; from: string; to: string }[]> {
  const rows = await db<{ itemId: number; name: string; from: string; to: string }[]>`
    SELECT i.id::int AS item_id, i.name, btrim(i.category) AS from, g.name AS to
    FROM service_items i
    JOIN item_room_groups g ON g.id = i.room_group_id
    WHERE i.dish_deleted_at IS NULL AND btrim(i.category) <> g.name
    ORDER BY i.id`;
  return rows;
}

/**
 * 存量对齐（应用启动时，迁移之后；对齐过的不再动）：若存在已绑定唯一项目分类但只读镜像 category 未对齐的项目，
 * 先写 service_item_spec_history 再对齐 category 与 catalog_category_name。返回改了几个
 */
export async function alignPriceItemCategories(sql: Sql, log: (msg: string) => void = () => {}): Promise<number> {
  if ((await staleItemCategories(sql)).length === 0) return 0;
  const changed = await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`price_catalog:${DEFAULT_STORE_ID}`}, 0))`;
    const stale = await staleItemCategories(tx);
    if (stale.length === 0) return [];
    const ids = stale.map((s) => s.itemId).sort((a, b) => a - b);
    await tx`SELECT id FROM service_items WHERE id IN ${tx(ids)} ORDER BY id FOR NO KEY UPDATE`;
    await tx`
      INSERT INTO service_item_spec_history (item_id, category, duration_minutes, until_at, room_group_id)
      SELECT id, btrim(category), duration_minutes, clock_timestamp(), room_group_id
      FROM service_items WHERE id IN ${tx(ids)} AND technician_required`;
    const done = await tx<{ id: number }[]>`
      UPDATE service_items i
      SET category = v.category,
          catalog_category_name = CASE WHEN i.catalog_category_code LIKE 'massage.%' THEN v.category ELSE i.catalog_category_name END,
          updated_at = clock_timestamp()
      FROM unnest(${stale.map((s) => s.itemId)}::bigint[], ${stale.map((s) => s.from)}::text[], ${stale.map((s) => s.to)}::text[]) AS v(id, before, category)
      WHERE i.id = v.id AND btrim(i.category) = v.before
      RETURNING i.id`;
    const doneIds = new Set(done.map((d) => Number(d.id)));
    const items = stale.filter((s) => doneIds.has(s.itemId));
    if (items.length === 0) return [];
    await writeAudit(tx, {
      storeId: DEFAULT_STORE_ID,
      staffId: null,
      action: 'price_catalog',
      targetType: 'service_items',
      detail: { action: 'align_item_categories', label: `升级对齐：${items.length} 个收银项目的类别镜像与唯一项目分类对齐`, items },
    });
    return items;
  });
  if (changed.length) log(`价目表收银项目类别：${changed.length} 个与唯一项目分类对齐（${changed.map((c) => `「${c.name}」${c.from} → ${c.to}`).join('、')}）`);
  return changed.length;
}
