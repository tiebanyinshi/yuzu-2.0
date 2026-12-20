// 价目表重做第一批：落库到收银项目（docs/PRICE_CATALOG.md 第 7 节，PC19–PC21；迁移 240）。
// 生效中的价目表每一项都对上一个收银项目，前台开单、房态中心登记、点单页取的就是这一份：
//   · 已对接的（第四批手动 / 按名称对上的）照旧用原来那个，只补上分类编码、分类名称、上一级、排序；
//   · 没对接的新建一个（catalog_managed）并对接上，价格随后由 syncLinkedPrices 写；
//   · 价目表新建的那些，名称、时长、是否要技师、适用性别、停用跟着价目表走；待定价、不可下单、已停用的停用（不能下单）。
//     按摩及助浴的类别也跟着板块走：改了板块（如头疗房 → SPA）类别一起改，「房间 → 项目与房间」按类别分行，才列在新板块下面（PC35，店主 2026-12-18）；
//     以前改了板块、类别没跟上的，应用启动时对齐一次（alignPriceItemCategories）。
// 不落库的：服务费（比例，结账时算）、房型 / 轰趴房 / 餐饮包房（房间按房态中心开房，不是卖给客人的项目，试算照旧按价目表算）。
// 只有本店（编号 1）新建收银项目（收银项目全公司一份）；第二家店只同步本店价（第四批）。
// 菜品 SKU 表第 3 批 3c（店主 2026-12-14）：零点菜品不在价目表里管了——菜只在「餐饮 → 菜品管理」建、改、上传《菜品SKU》表，
// 这里不再建菜、不再对接菜、不再写菜的图与英文、不再按价目表上下架菜（以前价目表建的菜照旧是菜品管理里的菜）。
// 对上门店原有的同名收银项目（不是价目表新建的）时，补齐上得了房态中心的那几样（PC28，店主 2026-11-24：正式服原有同名项目
// 对上以后房态中心看不到）：按摩及助浴标「需要技师」、时长照价目表；名称、类别、价格以外的不动。
// 双价的「专业 / 优选」两档由 syncLinkedPrices 写（本店去掉原来的「标准」档）。

import { PRICE_NOT_ITEM_KINDS, priceCategoriesOf, priceNameKey, type PriceCatalogEntry, type PriceCategory } from '@shared/price-catalog';
import type { Sql, Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import { currentStoreId, DEFAULT_STORE_ID } from '../../lib/store-context';
import { entriesOf } from './read';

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

/**
 * 价目表新建的收银项目上，类别跟着这一项走的只有按摩及助浴（类别 = 板块，改板块跟着改）；别的表一张表一个类别，建的时候就定了，不再改。
 * 返回要写的类别，不跟着走的为 null
 */
export const followedCategoryOf = (e: PriceCatalogEntry): string | null => (e.sheet === 'massage' ? itemCategoryOf(e) : null);

/** 同一个查重键的几项只取一项（在用的优先，与对比、对接同一个键）：键 → 在 entries 里的下标；不落库的类型不算 */
function entryIndexByKey(entries: readonly PriceCatalogEntry[]): Map<string, number> {
  const out = new Map<string, number>();
  entries.forEach((e, i) => {
    if (NOT_ITEMS.has(e.kind)) return;
    const k = priceNameKey(e);
    const had = out.get(k);
    if (had === undefined || (!entries[had]!.active && e.active)) out.set(k, i);
  });
  return out;
}

/** 能不能卖：在用、可以下单、有价（待定价的不行） */
export const sellable = (e: PriceCatalogEntry) => e.active && e.orderable && e.priceMode !== 'none' && e.priceCents !== null;

export interface MaterializeResult {
  created: number;
  /** 补齐了设置的原有收银项目 */
  fitted: { itemId: number; name: string; changes: string[] }[];
}

/**
 * 门店原有的收银项目对上价目表的一项以后，补齐上得了房态中心、点单页的设置（PC28）。只补缺的，已经对的不动；
 * 返回改了哪几样（空的说明本来就齐）
 */
async function fitExisting(tx: Tx, id: number, e: PriceCatalogEntry): Promise<string[]> {
  const [it] = await tx<{ technicianRequired: boolean; durationMinutes: number | null }[]>`
    SELECT technician_required, duration_minutes FROM service_items WHERE id = ${id}`;
  if (!it) return [];
  const changes: string[] = [];
  if (e.sheet === 'massage') {
    const minutes = minutesOf(e) ?? it.durationMinutes;
    if (!it.technicianRequired || minutes !== it.durationMinutes) {
      if (!it.technicianRequired) changes.push('标为需要技师');
      if (minutes !== it.durationMinutes) changes.push(`时长 ${it.durationMinutes ?? '—'} → ${minutes} 分钟`);
      await tx`UPDATE service_items SET technician_required = true, duration_minutes = ${minutes}, updated_at = clock_timestamp() WHERE id = ${id}`;
    }
  }
  return changes;
}

/**
 * 在调用方的事务里（价目表那几行已经锁住）把生效中的价目表落到收银项目。keys 给了只处理这几项。
 * 返回新建了几个、哪些没建。
 */
export async function materializeCatalog(tx: Tx, entries: PriceCatalogEntry[], opts: { keys?: string[]; staffId: number }): Promise<MaterializeResult> {
  const storeId = currentStoreId();
  const out: MaterializeResult = { created: 0, fitted: [] };
  // 收银项目全公司一份，名称、分类、停用只跟本店（编号 1）的价目表走；第二家店的价目表只写本店价（syncLinkedPrices），
  // 不碰收银项目这一行——否则第二家店切换生效时会按它那份把总店在售的项目停用、改名（测试会话 8.1.32 报告：分店启用后总店的「斯诺克」被停用）
  if (storeId !== DEFAULT_STORE_ID) return out;
  const { byEntry } = priceCategoriesOf(entries);
  // 同名的在用项优先（与对比、对接同一个键）
  const byKey = new Map<string, { e: PriceCatalogEntry; c: PriceCategory }>([...entryIndexByKey(entries)].map(([k, i]) => [k, { e: entries[i]!, c: byEntry[i]! }]));
  const wanted = opts.keys ? new Set(opts.keys) : null;
  const links = new Map((await tx<{ entryKey: string; itemId: number }[]>`SELECT entry_key, item_id FROM price_catalog_links WHERE store_id = ${storeId}`).map((l) => [l.entryKey, Number(l.itemId)]));
  // 已对接的收银项目按 id 升序先锁上（与 syncLinkedPrices、后台价目同一个顺序），再逐个改分类
  const lockIds = new Set(links.values());
  if (lockIds.size) await tx`SELECT id FROM service_items WHERE id IN ${tx([...lockIds])} ORDER BY id FOR NO KEY UPDATE`;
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
  // 原有的同名收银项目：补齐设置（PC28），记下改了什么
  const fit = async (id: number, e: PriceCatalogEntry) => {
    const changes = await fitExisting(tx, id, e);
    if (changes.length) out.fitted.push({ itemId: id, name: e.name, changes });
  };
  for (const [key, { e, c }] of byKey) {
    if (wanted && !wanted.has(key)) continue;
    const itemId = links.get(key);
    if (itemId !== undefined) {
      // 已对接：补分类；价目表新建的还跟着改名称、时长、停用，按摩及助浴的类别跟着板块改
      await tx`
        UPDATE service_items SET catalog_key = ${key}, massage_room_types = ${e.massageRoomTypes ?? null}::text[], catalog_category_code = ${c.code}, catalog_category_name = ${c.name}, catalog_group = ${c.group}, catalog_sort = ${c.sort},
          catalog_code = ${e.code || null}, updated_at = clock_timestamp()
        WHERE id = ${itemId}`;
      const category = followedCategoryOf(e);
      await tx`
        UPDATE service_items SET name = ${e.name}, ${category === null ? tx`` : tx`category = ${category},`} duration_minutes = ${minutesOf(e)}, gender = ${genderOf(e)},
          technician_required = ${e.sheet === 'massage'}, active = ${sellable(e)}, updated_at = clock_timestamp()
        WHERE id = ${itemId} AND catalog_managed AND dish_deleted_at IS NULL`;
      if (sellable(e)) await fit(itemId, e);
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
        UPDATE service_items SET catalog_key = ${key}, massage_room_types = ${e.massageRoomTypes ?? null}::text[], catalog_category_code = ${c.code}, catalog_category_name = ${c.name}, catalog_group = ${c.group}, catalog_sort = ${c.sort},
          catalog_code = ${e.code || null}, updated_at = clock_timestamp()
        WHERE id = ${id}`;
      await fit(id, e);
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
          technician_required: e.sheet === 'massage',
          catalog_key: key,
          massage_room_types: e.massageRoomTypes ?? null,
          catalog_managed: true,
          catalog_category_code: c.code,
          catalog_category_name: c.name,
          catalog_group: c.group,
          catalog_sort: c.sort,
          catalog_code: e.code || null,
        } as never)}
        RETURNING id`;
      id = Number(row!.id);
      // 价格档：双价 → 专业 + 优选（PC7），单价 → 标准；随后 syncLinkedPrices 照价目表写一遍
      const tiers =
        e.priceMode === 'dual' && e.price2Cents !== null
          ? [
              ['professional', e.priceCents!],
              ['premium', e.price2Cents],
            ]
          : [['standard', e.priceCents!]];
      for (const [tier, price] of tiers) await tx`INSERT INTO service_item_prices (item_id, tier, price) VALUES (${id}, ${tier as string}, ${price as number})`;
      out.created += 1;
    }
    await tx`INSERT INTO price_catalog_links (store_id, entry_key, item_id, created_by) VALUES (${storeId}, ${key}, ${id}, ${opts.staffId})`;
    links.set(key, id);
    usedItems.add(id);
  }
  // 整份同步（切换生效、回滚）时：价目表新建的、这份价目表里已经没有的那些停用（已开的单照旧显示原名称、原价）。
  // 菜（挂了出品档口、不要技师的）不动：零点菜品 3c 起不在价目表里管，以前价目表建的菜是菜品管理里的菜
  if (!wanted) {
    const keep = [...byKey.keys()];
    await tx`
      UPDATE service_items SET active = false, updated_at = clock_timestamp()
      WHERE catalog_managed AND active AND NOT (catalog_key = ANY(${keep}::text[]))
        AND (station_id IS NULL OR technician_required)`;
  }
  return out;
}

/** 收银项目上的时长：服务时长（按摩）/ 基础价含的时长（门票、娱乐）；超过一天的不写 */
const minutesOf = (e: PriceCatalogEntry) => (e.durationMinutes !== null && e.durationMinutes <= 1440 ? e.durationMinutes : null);
/** 只限一种性别的写上（男 / 女都行的不写） */
const genderOf = (e: PriceCatalogEntry) => (e.gender === 'female' || e.gender === 'male' ? e.gender : null);

/** 类别没跟上板块的：价目表新建、还对接着本店生效中价目表的收银项目，类别与那一项的板块不一样（只读，不加锁） */
async function staleItemCategories(db: Sql | Tx): Promise<{ itemId: number; name: string; from: string; to: string }[]> {
  const [active] = await db<{ id: number }[]>`SELECT id FROM price_catalog_sets WHERE store_id = ${DEFAULT_STORE_ID} AND status = 'active'`;
  if (!active) return [];
  const entries = await entriesOf(db, Number(active.id));
  const index = entryIndexByKey(entries);
  const links = await db<{ entryKey: string; itemId: number; name: string; category: string }[]>`
    SELECT l.entry_key, l.item_id, i.name, i.category FROM price_catalog_links l JOIN service_items i ON i.id = l.item_id
    WHERE l.store_id = ${DEFAULT_STORE_ID} AND i.catalog_managed AND i.dish_deleted_at IS NULL ORDER BY l.item_id`;
  const out: { itemId: number; name: string; from: string; to: string }[] = [];
  for (const l of links) {
    const i = index.get(l.entryKey);
    const to = i === undefined ? null : followedCategoryOf(entries[i]!);
    if (to !== null && l.category !== to) out.push({ itemId: Number(l.itemId), name: l.name, from: l.category, to });
  }
  return out;
}

/**
 * 存量对齐（应用启动时，迁移之后；对齐过的不再动）：以前改了按摩及助浴的板块、收银项目的类别没跟上的（「房间 → 项目与房间」里还列在原来那一类），
 * 按本店生效中的价目表改成板块。先不加锁对一遍，没有要改的就结束；有才开事务：门店价目表的咨询锁（与导入、切换、回滚同一把）
 * → 生效中的那份价目表一行（FOR SHARE，与单条修改的 FOR UPDATE 互斥）→ 在锁里再对一遍 → 要改的收银项目 id 升序 FOR NO KEY UPDATE → 只改还不一样的
 * → 审计一条（经办人为空）。只看本店（编号 1）：收银项目全公司一份，类别只跟本店的价目表走。返回改了几个
 */
export async function alignPriceItemCategories(sql: Sql, log: (msg: string) => void = () => {}): Promise<number> {
  if ((await staleItemCategories(sql)).length === 0) return 0;
  const changed = await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`price_catalog:${DEFAULT_STORE_ID}`}, 0))`;
    const [active] = await tx<{ id: number }[]>`SELECT id FROM price_catalog_sets WHERE store_id = ${DEFAULT_STORE_ID} AND status = 'active' FOR SHARE`;
    if (!active) return [];
    const stale = await staleItemCategories(tx);
    if (stale.length === 0) return [];
    const ids = stale.map((s) => s.itemId).sort((a, b) => a - b);
    await tx`SELECT id FROM service_items WHERE id IN ${tx(ids)} ORDER BY id FOR NO KEY UPDATE`;
    const done = await tx<{ id: number }[]>`
      UPDATE service_items i SET category = v.category, updated_at = clock_timestamp()
      FROM unnest(${stale.map((s) => s.itemId)}::bigint[], ${stale.map((s) => s.from)}::text[], ${stale.map((s) => s.to)}::text[]) AS v(id, before, category)
      WHERE i.id = v.id AND i.catalog_managed AND i.category = v.before
      RETURNING i.id`;
    const doneIds = new Set(done.map((d) => Number(d.id)));
    const items = stale.filter((s) => doneIds.has(s.itemId));
    if (items.length === 0) return [];
    await writeAudit(tx, {
      storeId: DEFAULT_STORE_ID,
      staffId: null,
      action: 'price_catalog',
      targetType: 'price_catalog_set',
      targetId: String(active.id),
      detail: { action: 'align_item_categories', label: `升级对齐：${items.length} 个收银项目的类别改成价目表里的板块`, items },
    });
    return items;
  });
  if (changed.length) log(`价目表收银项目类别：${changed.length} 个改成板块（${changed.map((c) => `「${c.name}」${c.from} → ${c.to}`).join('、')}）`);
  return changed.length;
}
