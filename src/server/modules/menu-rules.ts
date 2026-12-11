// 菜单配置第 3a 批（店主 2026-12-10 MC11、MC12、MC16，docs/MENU_CONFIG.md 第 3.8 节）：点单分类在各分区能不能点。
//   · 后台「餐饮设置 → 分类在哪能点」：分区（列）× 点单分类（行），收费分区「能 / 不能」，自助分区「免费 / 不能点」
//     （「收钱，记手牌」第 3b 批起能选）；没设过的格子按默认，和升级前一样（@shared/menu-rules 的 defaultAccess）；
//   · 桌台点单（点单页、平板只填桌号的单，tables.ts postSessionLinesTx）与平板刷手牌、填了桌号的单（emenu/core.ts）下单前核对：
//     这张桌所在分区不能点的菜整笔拒绝；自助桌按开台时定的种类算（关掉分区的自助开关以后，开着的自助桌照旧按自助算，MC12）；
//   · 只刷手牌、不知道坐在哪的单（点单页、吧台、小程序、房态点单）不看分区，只看餐段（售卖时间在 dining.ts 的 takeDishLimits 里核对）。
//
// 加锁（docs/LOCKING.md 第 1 节「桌台」）：保存先取门店的「分区」咨询锁（与分区的加、改名、删同一把），再删了重写这几个分区的格子；
// 下单时只读格子、不加锁。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { allDiningSlots, diningSlotOf, slotKey, slotLabel, parseSlotKey } from '@shared/dining';
import { accessLabel, effectiveAccess, isCategoryAccess, SELECTABLE_ACCESS, type CategoryAccess, type CategoryRulesAdmin } from '@shared/menu-rules';
import type { Db } from '../db';
import { guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { badRequest, notFound, unprocessable } from '../lib/errors';
import { parse } from '../lib/validate';
import { currentStoreId } from '../lib/store-context';
import { loadDiningOutlets } from './dining-v8139';
import { lockZones } from './dining-zones';
import { loadDishZoneLimits, storeZones } from './dish-zones';

/** 一个分区设过的格子（分类编码 → 值）；没有这个分区为空 */
async function storedCells(db: Db, zoneId: number | null): Promise<Map<string, CategoryAccess>> {
  if (zoneId === null) return new Map();
  const rows = await db<{ slot: string; access: string }[]>`
    SELECT slot, access FROM dining_category_rules WHERE zone_id = ${zoneId} AND store_id = ${currentStoreId()}`;
  return new Map(rows.flatMap((r) => (isCategoryAccess(r.access) ? [[r.slot, r.access] as const] : [])));
}

/**
 * 下单前核对：这几道菜在这个分区能不能点（只读、不加锁）。
 * area 是桌台的区域（分区名）；buffet 为这张桌按自助算（桌台点单看开台时定的种类）。不在分区列表里的区（不会出现）按没设过算
 */
export async function assertZoneCategories(db: Db, at: { area: string; buffet: boolean }, itemIds: number[]) {
  const unique = [...new Set(itemIds)];
  if (unique.length === 0) return;
  const [zone] = at.area ? await db<{ id: number; name: string }[]>`SELECT id, name FROM dining_zones WHERE store_id = ${currentStoreId()} AND name = ${at.area}` : [];
  const cells = await storedCells(db, zone ? Number(zone.id) : null);
  const outlets = await loadDiningOutlets(db);
  const items = await db<{ id: number; name: string; category: string; diningOutlet: string | null; diningGroup: string; stationName: string | null }[]>`
    SELECT i.id, i.name, i.category, i.dining_outlet, i.dining_group, s.name AS station_name
    FROM service_items i LEFT JOIN kitchen_stations s ON s.id = i.station_id WHERE i.id IN ${db(unique)} ORDER BY i.id`;
  const blocked: { name: string; set: boolean }[] = [];
  for (const i of items) {
    const slot = diningSlotOf({ outlet: i.diningOutlet, group: i.diningGroup, category: i.category, stationName: i.stationName }, outlets);
    const stored = cells.get(slotKey(slot));
    const access = effectiveAccess(stored, slot, at.buffet);
    // 自助桌上「收钱，记手牌」的分类：第 3b 批做好记手牌以前，桌台上点不了（请记到客人的手牌上）
    if (access === 'off' || (at.buffet && access === 'charge')) blocked.push({ name: i.name, set: stored !== undefined });
  }
  if (blocked.length === 0) return assertDishZones(db, zone ? Number(zone.id) : null, items, zone?.name ?? null);
  const names = blocked.map((b) => `「${b.name}」`).join('');
  // 没设过的自助分区：和升级前同一句话、同一个编号（平板、点单页认这个编号）
  if (at.buffet && blocked.every((b) => !b.set)) {
    throw unprocessable('BUFFET_DISH_NOT_RESTAURANT', `${names}不是餐厅的菜，自助桌不能点（要收钱的请记到客人的手牌上）`, { items: blocked.map((b) => b.name) });
  }
  const where = zone ? `「${zone.name}」` : '这张桌';
  throw unprocessable('DISH_NOT_IN_ZONE', `${names}在${where}不能点（「餐饮设置 → 分类在哪能点」里设的），请换一道菜`, { items: blocked.map((b) => b.name), zone: zone?.name ?? null });
}

/**
 * 按菜限定的分区（2026-12-11，dish-zones.ts）：限了分区的菜，这张桌不在那几个分区里（或这张桌没有分区）的不能点。
 * 只读、不加锁；分类的核对过了以后再看
 */
async function assertDishZones(db: Db, zoneId: number | null, items: readonly { id: number; name: string }[], zoneName: string | null) {
  const zones = await storeZones(db);
  const limits = await loadDishZoneLimits(db, zones);
  if (limits.size === 0) return;
  const blocked = items.flatMap((i) => {
    const only = limits.get(i.id);
    return only && (zoneId === null || !only.includes(zoneId)) ? [{ name: i.name, zones: only.map((id) => zones.find((z) => z.id === id)?.name ?? '') }] : [];
  });
  if (blocked.length === 0) return;
  const where = zoneName ? `「${zoneName}」` : '这张桌';
  const first = blocked[0]!;
  const only = first.zones.map((n) => `「${n}」`).join('');
  const names = blocked.map((b) => `「${b.name}」`).join('');
  throw unprocessable('DISH_NOT_IN_ZONE', `${names}在${where}不能点（${blocked.length === 1 ? `只在${only}能点，` : ''}「菜品管理」里设的），请换一道菜`, {
    items: blocked.map((b) => b.name),
    zone: zoneName,
  });
}

/** 一张桌（按名称，这家店在用的）在哪个分区、这个分区现在算不算自助（平板刷手牌、填了桌号的单用） */
export async function tableZoneOf(db: Db, tableName: string): Promise<{ area: string; buffet: boolean } | null> {
  const [t] = await db<{ area: string; buffet: boolean | null; zoneActive: boolean | null }[]>`
    SELECT t.area, z.buffet, z.active AS zone_active
    FROM dining_tables t LEFT JOIN dining_zones z ON z.store_id = t.store_id AND z.name = t.area
    WHERE t.store_id = ${currentStoreId()} AND t.name = ${tableName} AND t.active`;
  if (!t) return null;
  return { area: t.area, buffet: !!t.buffet && !!t.zoneActive };
}

export async function categoryRulesAdmin(db: Db): Promise<CategoryRulesAdmin> {
  const store = currentStoreId();
  const zones = await db<{ id: number; name: string; buffet: boolean; active: boolean }[]>`
    SELECT id, name, buffet, active FROM dining_zones WHERE store_id = ${store} ORDER BY sort_order, id`;
  const rows = await db<{ zoneId: number; slot: string; access: string }[]>`
    SELECT zone_id, slot, access FROM dining_category_rules WHERE store_id = ${store} ORDER BY zone_id, slot`;
  const rules: CategoryRulesAdmin['rules'] = {};
  for (const r of rows) if (isCategoryAccess(r.access)) (rules[String(r.zoneId)] ??= {})[r.slot] = r.access;
  const [meta] = await db<{ updatedAt: string; updatedBy: string | null }[]>`
    SELECT r.updated_at, st.display_name AS updated_by FROM dining_category_rules r LEFT JOIN staff st ON st.id = r.updated_by
    WHERE r.store_id = ${store} ORDER BY r.updated_at DESC LIMIT 1`;
  const outlets = await loadDiningOutlets(db);
  return {
    zones: zones.map((z) => ({ id: Number(z.id), name: z.name, buffet: z.buffet, active: z.active })),
    slots: allDiningSlots(outlets).map((s) => ({ key: slotKey(s), label: slotLabel(s), outlet: s.outlet })),
    rules,
    updatedAt: meta ? new Date(meta.updatedAt).toISOString() : null,
    updatedBy: meta?.updatedBy ?? null,
  };
}

const RulesInput = z.object({
  zones: z
    .array(
      z.object({
        zoneId: z.number().int().positive(),
        cells: z.record(z.string().max(40), z.string()),
      }),
    )
    .min(1, '没有要保存的分区')
    .max(60),
});

/** 保存：带上的分区整列替换（带上的格子都记成设过的）；没带的分区不动 */
async function saveCategoryRules(deps: Deps, raw: unknown, ctx: OpContext) {
  const input = parse(RulesInput, raw);
  const ids = input.zones.map((z) => z.zoneId);
  if (new Set(ids).size !== ids.length) throw badRequest('同一个分区提交了两次');
  await deps.sql.begin(async (tx) => {
    await lockZones(tx);
    const store = currentStoreId();
    const zones = await tx<{ id: number; name: string; buffet: boolean }[]>`
      SELECT id, name, buffet FROM dining_zones WHERE store_id = ${store} AND id IN ${tx(ids)} ORDER BY id`;
    if (zones.length !== ids.length) throw notFound('有分区不存在，请刷新后再改');
    const outlets = await loadDiningOutlets(tx);
    const before = await tx<{ zoneId: number; slot: string; access: string }[]>`
      SELECT zone_id, slot, access FROM dining_category_rules WHERE store_id = ${store} AND zone_id IN ${tx(ids)} ORDER BY zone_id, slot`;
    const changes: string[] = [];
    const rows: { zoneId: number; slot: string; access: CategoryAccess }[] = [];
    for (const z of input.zones) {
      const zone = zones.find((x) => Number(x.id) === z.zoneId)!;
      for (const [key, value] of Object.entries(z.cells)) {
        const slot = parseSlotKey(key, outlets);
        if (!slot) throw badRequest(`点单分类「${key}」不在现在的小分类名单里，请刷新后重试`);
        if (!isCategoryAccess(value)) throw badRequest(`「${zone.name} · ${slotLabel(slot)}」的值不正确`);
        if (!SELECTABLE_ACCESS.includes(value)) {
          throw unprocessable('ACCESS_NOT_READY', `「${zone.name} · ${slotLabel(slot)}」：「收钱，记手牌」要等自助桌能记手牌（下一步）才能选，现在先选「免费」或「不能点」`);
        }
        rows.push({ zoneId: z.zoneId, slot: slotKey(slot), access: value });
        const was = before.find((b) => Number(b.zoneId) === z.zoneId && b.slot === slotKey(slot));
        const wasAccess = was && isCategoryAccess(was.access) ? was.access : effectiveAccess(undefined, slot, zone.buffet);
        if (wasAccess !== value) changes.push(`${zone.name} · ${slotLabel(slot)}：${accessLabel(wasAccess, zone.buffet)} → ${accessLabel(value, zone.buffet)}`);
      }
    }
    const sameRows = before.length === rows.length && rows.every((r) => before.some((b) => Number(b.zoneId) === r.zoneId && b.slot === r.slot && b.access === r.access));
    if (sameRows) return;
    await tx`DELETE FROM dining_category_rules WHERE store_id = ${store} AND zone_id IN ${tx(ids)}`;
    for (const r of rows) {
      await tx`
        INSERT INTO dining_category_rules (store_id, zone_id, slot, access, updated_by)
        VALUES (${store}, ${r.zoneId}, ${r.slot}, ${r.access}, ${ctx.actor.id})`;
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'dining_category_rules_saved',
      targetType: 'dining_zone',
      detail: { summary: changes.length ? `分类在哪能点：${changes.join('；')}`.slice(0, 500) : '分类在哪能点：照原样保存（记成设过的）', zones: zones.map((z) => z.name) },
      ip: ctx.ip,
    });
  });
}

export function registerMenuRuleRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  app.get('/api/admin/dining/categories', { preHandler: guardAny('settings.manage', 'catalog.manage', 'dining.settings') }, async () => categoryRulesAdmin(sql));
  // 与分区一样：能管理价目或有「餐饮设置」的人
  app.put('/api/admin/dining/categories', { preHandler: guardAny('catalog.manage', 'dining.settings') }, async (req) => {
    await saveCategoryRules(deps, req.body, ctxOf(req));
    return categoryRulesAdmin(sql);
  });
}
