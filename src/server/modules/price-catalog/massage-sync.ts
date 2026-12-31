// 技师项目照价目表的「按摩及助浴」自动同步（店主 2026-12-26，docs/PRICE_CATALOG.md 第 19 节，PC38–PC46；迁移 1155、1156）。
// 切换生效、整体回滚、改生效中的一项、「技师项目正式表」里点套用，写的都是这里算出来的同一份：
//   · 两边都有的：名称、时长按价目表；钟型标反了的改回按时长算；停用着的恢复在用（还是原来那个项目）；
//   · 价目表有、系统没有的：先找同名的（空格、大小写、全半角括号不管，停用着的也找），找不到才新建；换了板块、改了括号的还是原来那个；
//   · 新建的分类照同板块的老项目（板块 SPA → 分类「SPA身体」），提成、技师技能、券才认得；同板块老项目用着几个分类的认不准，要选一次；
//   · 系统有、价目表没有的：停用。有人在做、在排队、有预约的，次卡、兑换券没用完的先不停，记下（catalog_stop_at），每分钟再看一次。
// 门店原有项目的分类不改（PC28）；待定价的门店原有项目照旧。价格由 links.ts 的 syncLinkedPrices 写。
// 改时长、分类以前先记一行原来的样子（service_item_spec_history）：改之前挂的单，提成照旧按原来的算。
//
// 加锁（docs/LOCKING.md「价目表录入」）：调用方已经按价目表的顺序锁好（门店咨询锁 / 那份价目表一行）；这里先把不是菜的收银项目
// 按 id 升序 FOR NO KEY UPDATE 锁上，锁住以后再读、再算；占用（钟单、排队、预约、次卡、券）只读，不加锁。

import { CLOCK_KIND_LABELS, type ClockKind } from '@shared/catalog';
import { itemClockCategory } from '@shared/clockroom';
import { inferGroupDefaults, MAX_ITEM_ROOM_GROUPS } from '@shared/item-room-groups';
import { priceCategoriesOf, priceCategoryOf, priceNameKey, PRICE_NOT_ITEM_KINDS, type PriceCatalogEntry, type PriceCategory } from '@shared/price-catalog';
import type { PriceItemChoice, PriceItemHeld, PriceItemPlan } from '@shared/price-item-sync';
import { officialNameKey } from '@shared/tangqi-items';
import type { Db, Sql, Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import { storeTimeZone } from '../../lib/dates';
import { notFound, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { currentStoreId, DEFAULT_STORE_ID, runInStore } from '../../lib/store-context';
import { withTx } from '../../lib/tx';
import { loadClockroomRules } from '../clockroom';
import { wakeGuestMassageCatalogWatchers } from '../guest-massage-live';
import { lockGroups } from '../item-room-groups';
import { businessDay } from '../settings';
import { usageItemIds } from './audit';
import { entriesOf } from './read';

/** 收银项目上的时长：服务时长（按摩）/ 基础价含的时长（娱乐）；超过一天的不写 */
export const minutesOf = (e: PriceCatalogEntry) => (e.durationMinutes !== null && e.durationMinutes <= 1440 ? e.durationMinutes : null);
/** 只限一种性别的写上（男 / 女都行的不写） */
export const genderOf = (e: PriceCatalogEntry) => (e.gender === 'female' || e.gender === 'male' ? e.gender : null);
/** 能不能卖：在用、可以下单、有价（待定价的不行） */
export const sellable = (e: PriceCatalogEntry) => e.active && e.orderable && e.priceMode !== 'none' && e.priceCents !== null;
/** 按摩及助浴一项的板块（没写的算康美，与以前一样） */
export const sectionOf = (e: Pick<PriceCatalogEntry, 'section'>) => e.section || '康美';

/** 同一个查重键的几项只取一项（在用的优先，与对比、对接同一个键）：键 → 在 entries 里的下标；不落库的类型不算 */
export function entryIndexByKey(entries: readonly PriceCatalogEntry[]): Map<string, number> {
  const out = new Map<string, number>();
  entries.forEach((e, i) => {
    if (PRICE_NOT_ITEM_KINDS.has(e.kind)) return;
    const k = priceNameKey(e);
    const had = out.get(k);
    if (had === undefined || (!entries[had]!.active && e.active)) out.set(k, i);
  });
  return out;
}

interface ItemRow {
  id: number;
  name: string;
  category: string;
  roomGroupId: number | null;
  durationMinutes: number | null;
  clockKind: 'single' | 'double' | null;
  gender: 'male' | 'female' | null;
  technicianRequired: boolean;
  catalogManaged: boolean;
  categoryKept: boolean;
  catalogKey: string | null;
  sectionName: string | null;
  active: boolean;
  stopAt: string | null;
  /** 最近改过的时间（秒），只用来排先后 */
  updatedSec: number;
}

interface ItemPatch {
  name?: string;
  category?: string;
  roomGroupId?: number | null;
  categoryKept?: boolean;
  durationMinutes?: number | null;
  clockKind?: null;
  gender?: 'male' | 'female' | null;
  technicianRequired?: true;
  active?: true;
}

export interface MassageRow {
  key: string;
  e: PriceCatalogEntry;
  c: PriceCategory;
  /** 目标唯一项目分类 ID（item_room_groups.id） */
  roomGroupId: number | null;
  /** 目标唯一项目分类名 */
  roomGroupName: string;
  /** 目标排序值（3000 + sort_order） */
  roomGroupSort: number;
  /** 对上的收银项目；null 是系统里没有 */
  item: ItemRow | null;
  /** 已经对接着；没对接、要对上的（原来没对接，或对在旧的名称键上）看 relink */
  linked: boolean;
  relink: boolean;
  /** none：价目表里还不能卖（待定价），项目照旧或先不建 */
  action: 'create' | 'sync' | 'none';
  patch: ItemPatch;
  /** 新建时用的分类 */
  category: string;
  categoryKept: boolean;
  /** 同步以后是单钟还是双钟（没有时长的为 null） */
  clock: ClockKind | null;
  /** 要改的几样，写成「时长 60 分钟 → 80 分钟」这样 */
  changes: string[];
  /** 唯一分类体系（MC3）不再出现同板块多分类认不准，保留字段兼容旧接口 */
  choose: string[] | null;
  misfit: string[] | null;
  note: string;
}

export interface MassageGone {
  item: ItemRow;
  held: { kind: 'busy' | 'unused'; why: string } | null;
  /** 还在价目表里、只是停用或待定价了 */
  key: string | null;
}

export interface MassageState {
  rows: MassageRow[];
  gone: MassageGone[];
  plan: PriceItemPlan;
}

const minutesText = (m: number | null) => (m === null ? '—' : `${m} 分钟`);

/**
 * 这几个项目现在能不能停：有人在做、等着上钟、在排队等房、登记了还没派、对客屏下了单、有预约的算 busy（空下来再停）；
 * 次卡、兑换券还能用在它上面的算 unused。收银项目全公司一份，几家店的都算
 */
async function itemHolds(db: Db | Tx, ids: readonly number[]): Promise<Map<number, { kind: 'busy' | 'unused'; why: string }>> {
  const out = new Map<number, { kind: 'busy' | 'unused'; why: string }>();
  if (ids.length === 0) return out;
  const today = await runInStore(DEFAULT_STORE_ID, () => businessDay(db, storeTimeZone()));
  const rows = await db<{ itemId: number; what: 'session' | 'wait' | 'register' | 'screen' | 'booking' | 'card' | 'coupon'; n: number }[]>`
    WITH ids AS (SELECT unnest(${[...ids]}::bigint[]) AS id)
    SELECT item_id::int AS item_id, what, count(*)::int AS n FROM (
      SELECT s.item_id, 'session' AS what FROM technician_sessions s JOIN ids ON ids.id = s.item_id WHERE s.status IN ('waiting', 'serving')
      UNION ALL SELECT w.item_id, 'wait' FROM room_waits w JOIN ids ON ids.id = w.item_id WHERE w.status IN ('waiting', 'held')
      UNION ALL SELECT r.pending_item_id, 'register' FROM room_registrations r JOIN ids ON ids.id = r.pending_item_id WHERE r.status = 'open'
      UNION ALL SELECT o.item_id, 'screen' FROM guest_massage_orders o JOIN ids ON ids.id = o.item_id WHERE o.status = 'pending'
      UNION ALL SELECT b.item_id, 'booking' FROM bookings b JOIN ids ON ids.id = b.item_id WHERE b.status IN ('pending', 'confirmed')
      UNION ALL SELECT ids.id, 'card' FROM count_cards k JOIN ids ON ids.id = ANY(k.item_ids)
        WHERE k.status = 'active' AND k.remaining > 0 AND (k.expires_on IS NULL OR k.expires_on >= ${today})
      UNION ALL SELECT t.exchange_item_id, 'coupon' FROM coupon_templates t JOIN ids ON ids.id = t.exchange_item_id JOIN coupons c ON c.template_id = t.id
        WHERE c.status = 'available' AND c.valid_to >= ${today}
    ) x GROUP BY 1, 2`;
  const by = new Map<number, Map<string, number>>();
  for (const r of rows) (by.get(r.itemId) ?? by.set(r.itemId, new Map()).get(r.itemId)!).set(r.what, r.n);
  for (const [id, m] of by) {
    const text = (what: string, f: (n: number) => string) => (m.has(what) ? [f(m.get(what)!)] : []);
    const busy = [
      ...text('session', (n) => `正在做 ${n} 位`),
      ...text('wait', (n) => `在排队等房 ${n} 位`),
      ...text('register', (n) => `登记了还没派技师 ${n} 位`),
      ...text('screen', (n) => `对客屏下了单还没派 ${n} 位`),
      ...text('booking', (n) => `有预约 ${n} 个`),
    ];
    const unused = [...text('card', (n) => `次卡 ${n} 张没用完`), ...text('coupon', (n) => `兑换券 ${n} 张没用完`)];
    // 两样都有的写在一起；还有没用完的卡、券，空下来也先不停
    out.set(id, { kind: unused.length ? 'unused' : 'busy', why: [...busy, ...unused].join('、') });
  }
  return out;
}

const itemRows = (db: Db | Tx) => db<ItemRow[]>`
  SELECT id::int AS id, name, btrim(category) AS category, room_group_id::int AS room_group_id, duration_minutes, clock_kind, gender, technician_required, catalog_managed, catalog_category_kept AS category_kept,
    catalog_key, CASE WHEN catalog_category_code LIKE 'massage.%' THEN catalog_category_name END AS section_name, active, catalog_stop_at AS stop_at, extract(epoch FROM updated_at)::float8 AS updated_sec
  FROM service_items
  WHERE dish_deleted_at IS NULL AND (station_id IS NULL OR technician_required) ORDER BY id`;

/**
 * 同步按摩项目之前，先补齐价目表里提到的尚未建档的唯一项目分类（MC3）。
 * 必须在 lockServiceItems 之前调用，严格遵守全局锁序：price_catalog_sets → item_room_groups → service_items
 */
export async function ensureMassageGroups(tx: Tx, entries: readonly PriceCatalogEntry[]): Promise<void> {
  const needed = new Set<string>();
  for (const e of entries) {
    if (e.sheet === 'massage' && sellable(e) && !e.roomGroupId) {
      const sec = sectionOf(e).trim();
      if (sec) needed.add(sec);
    }
  }
  if (!needed.size) return;
  const existing = new Set((await tx<{ name: string }[]>`SELECT name FROM item_room_groups`).map((g) => g.name));
  const missing = [...needed].filter((n) => !existing.has(n));
  if (!missing.length) return;
  await lockGroups(tx);
  const current = await tx<{ name: string; sortOrder: number }[]>`SELECT name, sort_order FROM item_room_groups ORDER BY sort_order, id`;
  const curSet = new Set(current.map((g) => g.name));
  let sort = current.reduce((m, g) => Math.max(m, g.sortOrder), 0);
  let total = current.length;
  for (const name of missing) {
    if (curSet.has(name) || total >= MAX_ITEM_ROOM_GROUPS) continue;
    const def = inferGroupDefaults(name);
    sort += 1;
    total += 1;
    await tx`
      INSERT INTO item_room_groups (name, sort_order, venue_scope, guest_display_name, gift_eligible, product_category_code)
      VALUES (${name}, ${sort}, ${def.venueScope}, ${def.guestDisplayName}, ${def.giftEligible}, ${def.productCategoryCode})
      ON CONFLICT (name) DO NOTHING`;
    curSet.add(name);
  }
}

/**
 * 不是菜的收银项目按 id 升序先锁上（与后台价目、同步价格同一个顺序），再算、再改。同一个事务里要先单独锁某一个的（对接收银项目），
 * 把它放进 also 一次锁齐：先锁编号大的、再回头锁全部，会和「按摩项目分类」这类升序锁几行的互相等
 */
export const lockServiceItems = (tx: Tx, also: number | null = null) => tx`
  SELECT id FROM service_items WHERE (dish_deleted_at IS NULL AND (station_id IS NULL OR technician_required)) OR id = ${also}::bigint ORDER BY id FOR NO KEY UPDATE`;

/** 按这份价目表算要做什么（只读；写的时候调用方先锁再调）。只给本店（编号 1）用：收银项目全公司一份，只跟本店的价目表走 */
export async function massageState(db: Db | Tx, entries: PriceCatalogEntry[], _choices: Readonly<Record<string, string>> = {}): Promise<MassageState> {
  const { byEntry } = priceCategoriesOf(entries);
  const index = entryIndexByKey(entries);
  const list = [...index].map(([key, i]) => ({ key, e: entries[i]!, c: byEntry[i]! }));
  const items = new Map((await itemRows(db)).map((i) => [i.id, i]));
  const groups = await db<{ id: number; name: string; sortOrder: number }[]>`SELECT id::int AS id, name, sort_order FROM item_room_groups ORDER BY sort_order, id`;
  const groupById = new Map(groups.map((g) => [g.id, g]));
  const groupByName = new Map(groups.map((g) => [g.name, g]));
  const links = new Map(
    (await db<{ entryKey: string; itemId: number }[]>`SELECT entry_key, item_id::int AS item_id FROM price_catalog_links WHERE store_id = ${DEFAULT_STORE_ID}`).map((l) => [l.entryKey, l.itemId]),
  );
  // MC3：item_code 优先匹配既有收银项目（基于 price_item_codes × price_catalog_links，改分类名或项目换类后再导入/回滚绝不新建替代项、不丢技师技能）
  const itemByCode = new Map<string, number>();
  for (const r of await db<{ itemCode: string; itemId: number }[]>`
    SELECT DISTINCT c.item_code, l.item_id::int AS item_id
    FROM price_item_codes c
    JOIN price_catalog_links l ON l.store_id = c.store_id AND l.entry_key = c.entry_key
    WHERE c.store_id = ${DEFAULT_STORE_ID} AND c.sheet = 'massage'`) {
    if (!itemByCode.has(r.itemCode)) itemByCode.set(r.itemCode, r.itemId);
  }

  const { singleClockMaxMinutes } = await runInStore(DEFAULT_STORE_ID, () => loadClockroomRules(db));
  const liveKeys = new Set(list.filter((x) => x.e.active).map((x) => x.key));
  // 已经对在一个在用项上的，不再给别的项
  const taken = new Set([...links].filter(([k]) => liveKeys.has(k)).map(([, id]) => id));
  const linkedOnce = new Set([...links].filter(([k]) => k.startsWith('massage|')).map(([, id]) => id));
  const sameName = new Map<string, number>();
  for (const { e } of list) if (e.active && e.sheet === 'massage') sameName.set(officialNameKey(e.name), (sameName.get(officialNameKey(e.name)) ?? 0) + 1);
  const byName = new Map<string, ItemRow[]>();
  for (const i of items.values()) {
    if (i.catalogManaged && !i.technicianRequired) continue;
    byName.set(officialNameKey(i.name), [...(byName.get(officialNameKey(i.name)) ?? []), i]);
  }
  /** 没对接的一项对哪个收银项目：item_code 优先（MC3）→ 以前按这个键建过的 → 同名在用的 → 同名停用着的 */
  const findItem = (key: string, e: PriceCatalogEntry): ItemRow | null => {
    if (e.itemCode) {
      const byCodeId = itemByCode.get(e.itemCode);
      const byCodeItem = byCodeId !== undefined ? items.get(byCodeId) : undefined;
      if (byCodeItem && !taken.has(byCodeItem.id)) return byCodeItem;
    }
    const mine = [...items.values()].find((i) => i.catalogManaged && i.catalogKey === key && !taken.has(i.id));
    if (mine) return mine;
    const name = officialNameKey(e.name);
    if (sameName.get(name) !== 1) return null;
    const free = (byName.get(name) ?? []).filter((i) => !taken.has(i.id));
    const on = free.filter((i) => i.active);
    if (on.length === 1) return on[0]!;
    if (on.length > 1) {
      const once = on.filter((i) => linkedOnce.has(i.id));
      return once.length === 1 ? once[0]! : null;
    }
    const off = free.filter((i) => i.technicianRequired);
    off.sort((a, b) => Number(linkedOnce.has(b.id)) - Number(linkedOnce.has(a.id)) || b.updatedSec - a.updatedSec || b.id - a.id);
    return off[0] ?? null;
  };
  const matched = list
    .filter((x) => x.e.sheet === 'massage')
    .sort((a, b) => Number(b.e.active) - Number(a.e.active))
    .map((x) => {
      const linked = links.has(x.key) ? (items.get(links.get(x.key)!) ?? null) : null;
      if (linked && (x.e.active || !taken.has(linked.id))) return { ...x, item: linked, linked: true, relink: false };
      const found = x.e.active ? findItem(x.key, x.e) : null;
      if (found) taken.add(found.id);
      return { ...x, item: found, linked: false, relink: found !== null && sellable(x.e) };
    });

  const clockOf = (m: number | null): ClockKind | null => (m === null ? null : itemClockCategory(m, singleClockMaxMinutes));
  const gone: { item: ItemRow; key: string | null }[] = [];
  const rows: MassageRow[] = [];
  for (const { key, e, item, linked, relink } of matched) {
    const targetGroup = (e.roomGroupId != null ? groupById.get(e.roomGroupId) : undefined) ?? groupByName.get(sectionOf(e)) ?? null;
    const roomGroupId = targetGroup?.id ?? null;
    const roomGroupName = targetGroup?.name ?? sectionOf(e);
    const targetCat = priceCategoryOf({ sheet: 'massage', kind: 'massage', section: roomGroupName, category: '', name: '' });
    const roomGroupSort = targetGroup ? 3000 + targetGroup.sortOrder : targetCat.sort;
    const base = {
      key,
      e,
      c: targetCat,
      roomGroupId,
      roomGroupName,
      roomGroupSort,
      item,
      linked,
      relink,
      patch: {} as ItemPatch,
      category: roomGroupName,
      categoryKept: false,
      clock: clockOf(minutesOf(e)),
      changes: [] as string[],
      choose: null,
      misfit: null,
      note: '',
    };
    if (!sellable(e)) {
      const pending = e.active && e.orderable;
      if (item?.active && (!pending || item.catalogManaged)) gone.push({ item, key });
      if (e.active) rows.push({ ...base, action: 'none', note: pending ? '价目表里待定价，写上价格再同步' : '价目表里写了不可下单' });
      continue;
    }
    if (!item) {
      rows.push({ ...base, action: 'create', category: roomGroupName, changes: [`新建（分类 ${roomGroupName}）`] });
      continue;
    }
    const patch: ItemPatch = {};
    const changes: string[] = [];
    if (!item.active) {
      patch.active = true;
      changes.push('停用 → 在用');
    }
    if (item.name !== e.name) {
      patch.name = e.name;
      changes.push(`名称「${item.name}」→「${e.name}」`);
    }
    if (!item.technicianRequired) {
      patch.technicianRequired = true;
      changes.push('标为需要技师');
    }
    const minutes = item.catalogManaged ? minutesOf(e) : (minutesOf(e) ?? item.durationMinutes);
    if (minutes !== item.durationMinutes) {
      patch.durationMinutes = minutes;
      changes.push(`时长 ${minutesText(item.durationMinutes)} → ${minutesText(minutes)}`);
    }
    if (item.clockKind && minutes !== null && clockOf(minutes) !== item.clockKind) {
      patch.clockKind = null;
      changes.push(`钟型 ${CLOCK_KIND_LABELS[item.clockKind]} → ${CLOCK_KIND_LABELS[clockOf(minutes)!]}`);
    }
    if (item.catalogManaged && genderOf(e) !== item.gender) {
      patch.gender = genderOf(e);
      changes.push('适用宾客照价目表');
    }
    // MC3：收银项目的唯一分类 ID 与只读镜像 category 严格对齐目标 item_room_groups
    if (roomGroupId !== null && item.roomGroupId !== roomGroupId) {
      patch.roomGroupId = roomGroupId;
    }
    if (item.category !== roomGroupName) {
      patch.category = roomGroupName;
      changes.push(`分类 ${item.category || '没填'} → ${roomGroupName}`);
    }
    rows.push({ ...base, action: 'sync', patch, clock: item.clockKind && !('clockKind' in patch) ? item.clockKind : clockOf(minutes), changes });
  }

  // 系统有、价目表没有的：在用、要技师、没对在价目表在用项上的；开单即占用规则里当房费、开台费用的不算
  const inList = new Set(matched.filter((x) => x.item && x.e.active).map((x) => x.item!.id));
  const otherSheets = new Set(list.filter((x) => x.e.active && x.e.sheet !== 'massage' && links.has(x.key)).map((x) => links.get(x.key)!));
  const fees = await usageItemIds(db);
  const shelved = new Set(gone.map((g) => g.item.id));
  for (const i of items.values()) {
    if (i.active && i.technicianRequired && !inList.has(i.id) && !shelved.has(i.id) && !otherSheets.has(i.id)) gone.push({ item: i, key: i.catalogKey });
  }
  const out = gone.filter((g) => !fees.has(g.item.id)).sort((a, b) => a.item.id - b.item.id);
  const holds = await itemHolds(
    db,
    out.map((g) => g.item.id),
  );
  const state = out.map((g) => ({ ...g, held: holds.get(g.item.id) ?? null }));
  return { rows, gone: state, plan: planOf(rows, state, list.filter((x) => x.e.sheet === 'massage' && x.e.active).length) };
}

function planOf(rows: readonly MassageRow[], gone: readonly MassageGone[], total: number): PriceItemPlan {
  const create = rows.filter((r) => r.action === 'create').map((r) => ({ entryKey: r.key, name: r.e.name, section: sectionOf(r.e) }));
  const restore = rows.filter((r) => r.patch.active).map((r) => ({ itemId: r.item!.id, name: r.e.name }));
  const stop = gone.filter((g) => !g.held).map((g) => ({ itemId: g.item.id, name: g.item.name }));
  const held: PriceItemHeld[] = gone.filter((g) => g.held).map((g) => ({ itemId: g.item.id, name: g.item.name, kind: g.held!.kind, why: g.held!.why }));
  const choose: PriceItemChoice[] = rows.filter((r) => r.choose).map((r) => ({ entryKey: r.key, name: r.e.name, section: sectionOf(r.e), options: r.choose! }));
  // 有没有人在做每分钟都在变，不进摘要；停不停的名单进
  const planHash = hashRequest([create.map((r) => r.entryKey).sort(), restore.map((r) => r.itemId), gone.map((g) => g.item.id), choose.map((r) => [r.entryKey, r.options])]);
  return { applies: true, total, create, restore, stop, held, choose, planHash };
}

/** 第二家店：价目表只写本店价，不动收银项目 */
export const NO_ITEM_PLAN: PriceItemPlan = { applies: false, total: 0, create: [], restore: [], stop: [], held: [], choose: [], planHash: '' };

/** 空的按摩表：照它同步会把技师项目全停掉，直接拦下（切换生效、整体回滚都查） */
export function assertMassageListed(plan: PriceItemPlan): void {
  if (plan.total > 0 || plan.stop.length + plan.held.length === 0) return;
  throw unprocessable('PRICE_MASSAGE_EMPTY', '「按摩及助浴价格」是空的，生效以后会把技师项目全停掉：请先把这张表导进来，再切换生效');
}

/** 选的分类要齐、要是列出来的那几个 */
export function assertChoices(plan: PriceItemPlan, choices: Readonly<Record<string, string>>): void {
  const missing = plan.choose.filter((c) => !c.options.includes(choices[c.entryKey] ?? ''));
  if (missing.length === 0) return;
  throw unprocessable('PRICE_ITEM_CATEGORY_NEEDED', `${missing.map((m) => `「${m.name}」`).join('')}分类认不准：同板块的老项目用着好几个分类，先选一个（提成、技师技能按分类认）`, {
    choose: missing,
  });
}

export interface MassageApplied {
  created: number;
  /** 照价目表改了的项目 */
  fitted: { itemId: number; name: string; changes: string[] }[];
  stopped: { itemId: number; name: string }[];
  held: PriceItemHeld[];
  /** 每个处理到的 entryKey → 关联收银项目 ID */
  itemIdByKey: Record<string, number>;
}

/** 时长、分类要改的先记下原来的样子（要技师的才有提成；MC3 同步记 room_group_id） */
async function keepSpec(tx: Tx, itemId: number) {
  await tx`
    INSERT INTO service_item_spec_history (item_id, category, duration_minutes, until_at, room_group_id)
    SELECT id, btrim(category), duration_minutes, clock_timestamp(), room_group_id FROM service_items WHERE id = ${itemId} AND technician_required`;
}

/**
 * 写：调用方已经锁好价目表、项目分类与收银项目，state 是锁住以后算的。wanted 给了只处理这几项（改生效中的一项）
 */
export async function applyMassage(
  tx: Tx,
  state: MassageState,
  opts: { wanted: ReadonlySet<string> | null; staffId: number; choices?: Readonly<Record<string, string>>; fixCategories?: boolean },
): Promise<MassageApplied> {
  const out: MassageApplied = { created: 0, fitted: [], stopped: [], held: [], itemIdByKey: {} };
  const link = async (key: string, itemId: number) => {
    await tx`DELETE FROM price_catalog_links WHERE store_id = ${DEFAULT_STORE_ID} AND (item_id = ${itemId} OR entry_key = ${key})`;
    await tx`INSERT INTO price_catalog_links (store_id, entry_key, item_id, created_by) VALUES (${DEFAULT_STORE_ID}, ${key}, ${itemId}, ${opts.staffId})`;
  };
  const rows = state.rows.filter((r) => !opts.wanted || opts.wanted.has(r.key));
  // 先处理对上的，再新建：换了键的先把旧键让出来（价目表新建的键唯一）
  for (const r of rows.filter((x) => x.item && (x.linked || x.relink))) {
    const item = r.item!;
    const patch: ItemPatch = { ...r.patch };
    const changes = [...r.changes];
    if (patch.category !== undefined || patch.roomGroupId !== undefined || patch.durationMinutes !== undefined) await keepSpec(tx, item.id);
    await tx`
      UPDATE service_items SET ${tx({
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(patch.category === undefined ? {} : { category: patch.category }),
        ...(patch.roomGroupId === undefined ? {} : { room_group_id: patch.roomGroupId }),
        ...(patch.durationMinutes === undefined ? {} : { duration_minutes: patch.durationMinutes }),
        ...(patch.clockKind === undefined ? {} : { clock_kind: null }),
        ...(patch.gender === undefined ? {} : { gender: patch.gender }),
        ...(patch.technicianRequired ? { technician_required: true } : {}),
        ...(patch.active ? { active: true } : {}),
        ...(r.action === 'sync' ? { catalog_stop_at: null } : {}),
        catalog_key: r.key,
        catalog_category_code: r.c.code,
        catalog_category_name: r.roomGroupName,
        catalog_group: r.c.group,
        catalog_sort: r.roomGroupSort,
        catalog_code: r.e.code || null,
      } as never)}, updated_at = clock_timestamp() WHERE id = ${item.id}`;
    if (r.e.id && r.roomGroupId !== null && r.e.roomGroupId !== r.roomGroupId) {
      await tx`UPDATE price_catalog_entries SET room_group_id = ${r.roomGroupId} WHERE id = ${r.e.id}`;
    }
    if (r.relink) await link(r.key, item.id);
    out.itemIdByKey[r.key] = item.id;
    if (changes.length) out.fitted.push({ itemId: item.id, name: r.e.name, changes });
  }
  for (const r of rows.filter((x) => x.action === 'create')) {
    const { e, c } = r;
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO service_items ${tx({
        name: e.name,
        category: r.roomGroupName,
        room_group_id: r.roomGroupId,
        catalog_category_kept: false,
        price: e.priceCents!,
        active: true,
        sort_order: r.roomGroupSort,
        duration_minutes: minutesOf(e),
        gender: genderOf(e),
        technician_required: true,
        catalog_key: r.key,
        catalog_managed: true,
        catalog_category_code: c.code,
        catalog_category_name: r.roomGroupName,
        catalog_group: c.group,
        catalog_sort: r.roomGroupSort,
        catalog_code: e.code || null,
      } as never)}
      RETURNING id::int AS id`;
    // 价格档先占上（收银项目必须有价），随后 syncLinkedPrices 照价目表写一遍
    for (const [tier, price] of priceTiersOf(e)) await tx`INSERT INTO service_item_prices (item_id, tier, price) VALUES (${row!.id}, ${tier}, ${price})`;
    if (e.id && r.roomGroupId !== null && e.roomGroupId !== r.roomGroupId) {
      await tx`UPDATE price_catalog_entries SET room_group_id = ${r.roomGroupId} WHERE id = ${e.id}`;
    }
    await link(r.key, row!.id);
    out.itemIdByKey[r.key] = row!.id;
    out.created += 1;
  }
  // 价目表里没有的：能停的停，占着的记下、等每分钟的任务再看
  const gone = state.gone.filter((g) => !opts.wanted || (g.key !== null && opts.wanted.has(g.key)));
  const free = gone.filter((g) => !g.held);
  const held = gone.filter((g) => g.held);
  if (free.length) await tx`UPDATE service_items SET active = false, catalog_stop_at = NULL, updated_at = clock_timestamp() WHERE id IN ${tx(free.map((g) => g.item.id))}`;
  if (held.length) await tx`UPDATE service_items SET catalog_stop_at = coalesce(catalog_stop_at, clock_timestamp()) WHERE id IN ${tx(held.map((g) => g.item.id))}`;
  out.stopped = free.map((g) => ({ itemId: g.item.id, name: g.item.name }));
  out.held = held.map((g) => ({ itemId: g.item.id, name: g.item.name, kind: g.held!.kind, why: g.held!.why }));
  return out;
}

/** 新建时的价格档：双价 → 专业 + 优选（PC7），单价 → 标准 */
export const priceTiersOf = (e: PriceCatalogEntry): [tier: string, price: number][] =>
  e.priceMode === 'dual' && e.price2Cents !== null
    ? [
        ['professional', e.priceCents!],
        ['premium', e.price2Cents],
      ]
    : [['standard', e.priceCents!]];

/** 停用、先不停的记一条审计（经办人为空的是每分钟的任务） */
export async function auditStops(tx: Tx, o: { setId: number; staffId: number | null; ip?: string; why: string; stopped: MassageApplied['stopped']; held: PriceItemHeld[] }) {
  if (o.stopped.length === 0 && o.held.length === 0) return;
  const parts = [
    ...(o.stopped.length ? [`停用 ${o.stopped.length} 个价目表里没有的技师项目（${o.stopped.map((s) => `「${s.name}」`).join('')}）`] : []),
    ...(o.held.length ? [`${o.held.length} 个先不停（${o.held.map((h) => `「${h.name}」${h.why}`).join('；')}）`] : []),
  ];
  await writeAudit(tx, {
    storeId: DEFAULT_STORE_ID,
    staffId: o.staffId,
    action: 'price_catalog',
    targetType: 'price_catalog_set',
    targetId: String(o.setId),
    detail: { action: 'items_stop', label: `${o.why}：${parts.join('；')}`, stopped: o.stopped, held: o.held },
    ip: o.ip,
  });
}

/** 切换生效以前给人看的那一份（只读）：这份价目表生效以后，技师项目新建、恢复、停用哪几个，哪几个先不停、哪几个要选分类 */
export async function priceItemPlan(db: Db, setId: number): Promise<PriceItemPlan> {
  const [set] = await db<{ id: number }[]>`SELECT id FROM price_catalog_sets WHERE id = ${setId} AND store_id = ${currentStoreId()}`;
  if (!set) throw notFound('没有这份价目表，刷新后再看');
  if (currentStoreId() !== DEFAULT_STORE_ID) return NO_ITEM_PLAN;
  return (await massageState(db, await entriesOf(db, setId))).plan;
}

/**
 * 每分钟：价目表里没有了、当时还占着的技师项目（catalog_stop_at），空下来就停用，记一条审计（经办人为空）。
 * 又回到价目表里的不停、去掉记号；手动停了的也去掉记号（以后再启用不会又被停掉）。没有在等的不开事务。返回停了几个。
 * 加锁与切换生效同一个顺序：门店价目表的咨询锁 → 生效中的那份一行（FOR SHARE，与改条目的 FOR UPDATE 互斥）→ 收银项目 id 升序
 */
export async function sweepCatalogStops(sql: Sql): Promise<number> {
  const waiting = await sql<{ id: number }[]>`SELECT id FROM service_items WHERE catalog_stop_at IS NOT NULL LIMIT 1`;
  if (waiting.length === 0) return 0;
  const stopped = await runInStore(DEFAULT_STORE_ID, () =>
    withTx(sql, async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`price_catalog:${DEFAULT_STORE_ID}`}, 0))`;
      const [set] = await tx<{ id: number }[]>`SELECT id FROM price_catalog_sets WHERE store_id = ${DEFAULT_STORE_ID} AND status = 'active' FOR SHARE`;
      if (!set) return 0;
      await lockServiceItems(tx);
      const { gone } = await massageState(tx, await entriesOf(tx, Number(set.id)));
      const due = gone.filter((g) => g.item.stopAt !== null);
      const free = due.filter((g) => !g.held);
      const still = due.filter((g) => g.held).map((g) => g.item.id);
      if (free.length) {
        await tx`UPDATE service_items SET active = false, updated_at = clock_timestamp() WHERE id IN ${tx(free.map((g) => g.item.id))}`;
        const stopped = free.map((g) => ({ itemId: g.item.id, name: g.item.name }));
        await auditStops(tx, { setId: Number(set.id), staffId: null, why: '空下来了，自动停用', stopped, held: [] });
      }
      await tx`UPDATE service_items SET catalog_stop_at = NULL WHERE catalog_stop_at IS NOT NULL AND NOT (id = ANY(${still}::bigint[]))`;
      return free.length;
    }),
  );
  // 停了的，对客按摩平板跟着重取
  if (stopped) wakeGuestMassageCatalogWatchers();
  return stopped;
}
