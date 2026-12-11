// 菜单配置第 2 批（店主 2026-12-10 MC10、MC12，docs/MENU_CONFIG.md 第 3.6 节）· 分区列表与自助开关：
//   · 后台「餐饮 → 餐饮设置 → 分区」里加、改名、排序、停用、删除；每个分区一个「自助餐」开关（原来电子菜单设置里的全店开关与勾的区域，迁移 924 搬过来）；
//   · 桌台照旧把分区名存在 dining_tables.area（小程序读这一列）：改名时这家店用这个名字的桌台、区域打印机一起改，没结的单不受影响；
//   · 停用的分区里的桌不能开台、不能换台过去（已经开着的照旧到结束）；区里还有桌（停用的桌也算）的分区不能删；
//   · 开了自助的分区开台就是自助桌（开台时定、之后不变）：关掉以后新开的台按收费台算，已经开着的自助桌照旧到清台（MC12）。
//
// 加锁（docs/LOCKING.md 第 1 节「桌台」）：同一家店的分区保存串行——门店的「分区」咨询锁 → 这家店用这个名字的桌台（改名时一起改）→
// 传菜方案一行（改名、删除碰到区域打印机时版本加 1，页面上没刷新的旧方案存不进来）→ 区域打印机；保存桌台时先取同一把咨询锁再锁桌台。
// 开台、换台只读地核对分区（不加锁）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MAX_DINING_ZONES, MAX_TABLE_AREA, type DiningZone, type DiningZonesAdmin } from '@shared/dining';
import type { Db, Tx } from '../db';
import { guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { idParam, parse } from '../lib/validate';
import { currentStoreId } from '../lib/store-context';
import { loadDiningRules } from './dining';
import { dishesLimitedToZone } from './dish-zones';

/** 同一家店的分区保存（加、改、删、排序、保存桌台时补进列表）串行 */
export const lockZones = (tx: Tx) => tx`SELECT pg_advisory_xact_lock(hashtext('dining_zones'), ${currentStoreId()}::int)`;

const ZoneName = z
  .string('请填写分区名称')
  .trim()
  .min(1, '请填写分区名称')
  .max(MAX_TABLE_AREA, `分区名称最多 ${MAX_TABLE_AREA} 字`)
  .refine((v) => !/[\r\n\t]/.test(v), '分区名称不能有换行');

const ZoneInput = z.object({
  name: ZoneName,
  active: z.boolean().default(true),
  buffet: z.boolean().default(false),
});
const OrderInput = z.object({ ids: z.array(z.number().int().positive()).min(1).max(MAX_DINING_ZONES) });

/** 后台读的一份：分区（按排序）与各自的桌数、桌台在用却不在列表里的区名 */
export async function zonesAdmin(db: Db): Promise<DiningZonesAdmin> {
  const store = currentStoreId();
  const [zones, unlisted, rules] = await Promise.all([
    db<DiningZone[]>`
      SELECT z.id, z.name, z.sort_order, z.active, z.buffet,
             (SELECT count(*) FROM dining_tables t WHERE t.store_id = z.store_id AND t.area = z.name)::int AS table_count,
             (SELECT count(DISTINCT s.table_id) FROM table_sessions s JOIN dining_tables t ON t.id = s.table_id
              WHERE t.store_id = z.store_id AND t.area = z.name AND s.status = 'open')::int AS open_count
      FROM dining_zones z WHERE z.store_id = ${store} ORDER BY z.sort_order, z.id`,
    db<{ area: string }[]>`
      SELECT DISTINCT t.area FROM dining_tables t
      WHERE t.store_id = ${store} AND t.area <> '' AND NOT EXISTS (SELECT 1 FROM dining_zones z WHERE z.store_id = t.store_id AND z.name = t.area)
      ORDER BY t.area`,
    loadDiningRules(db),
  ]);
  return {
    zones: zones.map((z) => ({ ...z, id: Number(z.id) })),
    unlisted: unlisted.map((r) => r.area),
    buffetLive: rules.enabled && rules.tablesEnabled,
  };
}

/** 桌台页、传菜方案用的顺序：这家店的分区（停用的也在） */
export async function zoneOrder(db: Db): Promise<{ name: string; active: boolean; buffet: boolean }[]> {
  return db<{ name: string; active: boolean; buffet: boolean }[]>`
    SELECT name, active, buffet FROM dining_zones WHERE store_id = ${currentStoreId()} ORDER BY sort_order, id`;
}

/**
 * 开台、换台前核对（只读，不加锁）：桌所在的分区停用了的拒绝。不分区的桌、区名不在列表里的桌照旧能开（与升级前一样）
 */
export async function assertZoneOpen(db: Db, t: { name: string; area: string }, what: '开台' | '换台') {
  if (t.area === '') return;
  const [z] = await db<{ active: boolean }[]>`SELECT active FROM dining_zones WHERE store_id = ${currentStoreId()} AND name = ${t.area}`;
  if (z && !z.active) throw conflict('ZONE_INACTIVE', `桌台「${t.name}」所在的分区「${t.area}」已停用，不能${what}；要用请先在「餐饮设置 → 分区」里启用`);
}

/**
 * 保存桌台时：区名不在列表里的补进列表（排在最后，开着、不是自助）。后台页面只给选列表里的分区；
 * 接口照旧接受 12 个字以内的任何区名（导入、老页面、用例），补进来以后在列表里看得到、能改名。调用方在锁桌台之前调用
 */
export async function ensureZone(tx: Tx, area: string, staffId: number) {
  if (area === '') return;
  await lockZones(tx);
  const store = currentStoreId();
  const [have] = await tx<{ id: number }[]>`SELECT id FROM dining_zones WHERE store_id = ${store} AND name = ${area}`;
  if (have) return;
  const [n] = await tx<{ n: number; next: number }[]>`
    SELECT count(*)::int AS n, coalesce(max(sort_order), 0)::int + 10 AS next FROM dining_zones WHERE store_id = ${store}`;
  if (n!.n >= MAX_DINING_ZONES) throw unprocessable('ZONE_LIMIT', `一家店最多 ${MAX_DINING_ZONES} 个分区，请从已有的分区里选`);
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO dining_zones (name, sort_order, updated_by) VALUES (${area}, ${Math.min(n!.next, 9999)}, ${staffId}) RETURNING id`;
  await writeAudit(tx, { staffId, action: 'dining_zone_saved', targetType: 'dining_zone', targetId: row!.id, detail: { summary: `保存桌台时新加分区「${area}」` } });
}

async function addZone(deps: Deps, raw: unknown, ctx: OpContext) {
  const z0 = parse(ZoneInput, raw);
  await deps.sql.begin(async (tx) => {
    await lockZones(tx);
    const store = currentStoreId();
    const [dup] = await tx<{ id: number }[]>`SELECT id FROM dining_zones WHERE store_id = ${store} AND name = ${z0.name}`;
    if (dup) throw conflict('ZONE_NAME_TAKEN', `已有分区「${z0.name}」`);
    const [n] = await tx<{ n: number; next: number }[]>`
      SELECT count(*)::int AS n, coalesce(max(sort_order), 0)::int + 10 AS next FROM dining_zones WHERE store_id = ${store}`;
    if (n!.n >= MAX_DINING_ZONES) throw unprocessable('ZONE_LIMIT', `一家店最多 ${MAX_DINING_ZONES} 个分区，不用的请停用或删掉`);
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO dining_zones (name, sort_order, active, buffet, updated_by)
      VALUES (${z0.name}, ${Math.min(n!.next, 9999)}, ${z0.active}, ${z0.buffet}, ${ctx.actor.id}) RETURNING id`;
    const flags = [z0.buffet ? '自助餐' : '', z0.active ? '' : '停用'].filter(Boolean).join('、');
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'dining_zone_saved',
      targetType: 'dining_zone',
      targetId: row!.id,
      detail: { summary: `新加分区「${z0.name}」${flags ? `（${flags}）` : ''}` },
      ip: ctx.ip,
    });
  });
}

/**
 * 改一个分区：名称、停用、自助开关。改名时这家店用旧名的桌台、区域打印机一起改成新名；
 * 区域打印机碰到了的，传菜方案的版本加 1（页面上没刷新的旧方案存不进来，免得按旧名把打印机配回去）
 */
async function updateZone(deps: Deps, id: number, raw: unknown, ctx: OpContext) {
  const z0 = parse(ZoneInput, raw);
  await deps.sql.begin(async (tx) => {
    await lockZones(tx);
    const store = currentStoreId();
    const [cur] = await tx<{ name: string; active: boolean; buffet: boolean }[]>`
      SELECT name, active, buffet FROM dining_zones WHERE id = ${id} AND store_id = ${store}`;
    if (!cur) throw notFound('分区不存在，请刷新后再改');
    const changes: string[] = [];
    let moved = 0;
    if (cur.name !== z0.name) {
      const [dup] = await tx<{ id: number }[]>`SELECT id FROM dining_zones WHERE store_id = ${store} AND name = ${z0.name}`;
      if (dup) throw conflict('ZONE_NAME_TAKEN', `已有分区「${z0.name}」`);
      const [printerTaken] = await tx<{ area: string }[]>`SELECT area FROM kitchen_area_printers WHERE store_id = ${store} AND area = ${z0.name}`;
      if (printerTaken) throw conflict('ZONE_NAME_TAKEN', `「${z0.name}」在传菜方案里配过区域打印机，请先在「传菜单」里去掉再改名`);
      // 桌台（这家店用旧名的）一起改：桌台 → 传菜方案 → 区域打印机。
      // 先按编号升序锁住这些桌台再改（与结账、合并锁桌台同一个顺序，不让 UPDATE 按扫描顺序一次锁几行）
      const tables = await tx<{ id: number }[]>`
        SELECT id FROM dining_tables WHERE store_id = ${store} AND area = ${cur.name} ORDER BY id FOR UPDATE`;
      if (tables.length) {
        await tx`UPDATE dining_tables SET area = ${z0.name}, updated_at = now() WHERE id IN ${tx(tables.map((t) => t.id))}`;
      }
      moved = tables.length;
      const printers = await tx<{ area: string }[]>`SELECT area FROM kitchen_area_printers WHERE store_id = ${store} AND area = ${cur.name}`;
      if (printers.length) {
        await tx`UPDATE kitchen_pass_settings SET version = version + 1, updated_by = ${ctx.actor.id}, updated_at = now() WHERE store_id = ${store}`;
        await tx`UPDATE kitchen_area_printers SET area = ${z0.name}, updated_by = ${ctx.actor.id}, updated_at = now() WHERE store_id = ${store} AND area = ${cur.name}`;
      }
      changes.push(`改名为「${z0.name}」${moved ? `（${moved} 张桌台一起改）` : ''}${printers.length ? '，区域打印机跟着改' : ''}`);
    }
    if (cur.buffet !== z0.buffet) changes.push(z0.buffet ? '打开自助餐' : '关掉自助餐（已经开着的自助桌照旧到清台）');
    if (cur.active !== z0.active) changes.push(z0.active ? '启用' : '停用（区里的桌不能再开台）');
    if (changes.length === 0) return;
    await tx`
      UPDATE dining_zones SET name = ${z0.name}, active = ${z0.active}, buffet = ${z0.buffet}, updated_by = ${ctx.actor.id}, updated_at = now()
      WHERE id = ${id}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'dining_zone_saved',
      targetType: 'dining_zone',
      targetId: id,
      detail: { summary: `分区「${cur.name}」${changes.join('，')}`, before: cur, after: z0 },
      ip: ctx.ip,
    });
  });
}

/** 删掉一个分区：区里还有桌（停用的桌也算）、有菜限定在这里能点的不能删；配过的区域打印机一起去掉（传菜方案版本加 1） */
async function deleteZone(deps: Deps, id: number, ctx: OpContext) {
  await deps.sql.begin(async (tx) => {
    await lockZones(tx);
    const store = currentStoreId();
    const [cur] = await tx<{ name: string }[]>`SELECT name FROM dining_zones WHERE id = ${id} AND store_id = ${store}`;
    if (!cur) throw notFound('分区不存在，请刷新后再删');
    const [n] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM dining_tables WHERE store_id = ${store} AND area = ${cur.name}`;
    if (n!.n > 0) throw conflict('ZONE_HAS_TABLES', `分区「${cur.name}」里还有 ${n!.n} 张桌台（停用的也算），先把桌台挪到别的分区再删；不想用可以停用`);
    // 2026-12-11：有菜限定在这个分区能点的不能删（删了那几道菜就哪都能点了），先在菜品管理里改
    const dishes = await dishesLimitedToZone(tx, id);
    if (dishes.length) {
      const names = dishes
        .slice(0, 5)
        .map((d) => `「${d.name}」`)
        .join('');
      throw conflict('ZONE_HAS_DISHES', `${names}${dishes.length > 5 ? ` 等 ${dishes.length} 道菜` : ''}限定在分区「${cur.name}」能点，先在「菜品管理」里改掉再删；不想用可以停用`);
    }
    const printers = await tx<{ area: string }[]>`SELECT area FROM kitchen_area_printers WHERE store_id = ${store} AND area = ${cur.name}`;
    if (printers.length) {
      await tx`UPDATE kitchen_pass_settings SET version = version + 1, updated_by = ${ctx.actor.id}, updated_at = now() WHERE store_id = ${store}`;
      await tx`DELETE FROM kitchen_area_printers WHERE store_id = ${store} AND area = ${cur.name}`;
    }
    await tx`DELETE FROM dining_zones WHERE id = ${id}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'dining_zone_deleted',
      targetType: 'dining_zone',
      targetId: id,
      detail: { summary: `删掉分区「${cur.name}」${printers.length ? '（配的区域打印机一起去掉）' : ''}` },
      ip: ctx.ip,
    });
  });
}

/** 排序：带这家店全部分区的 id（按新的先后）；少了、多了、重复的拒绝（页面没刷新，别人刚加过或删过） */
async function reorderZones(deps: Deps, raw: unknown, ctx: OpContext) {
  const { ids } = parse(OrderInput, raw);
  await deps.sql.begin(async (tx) => {
    await lockZones(tx);
    const store = currentStoreId();
    const have = await tx<{ id: number; name: string }[]>`SELECT id, name FROM dining_zones WHERE store_id = ${store} ORDER BY sort_order, id`;
    const same = new Set(ids).size === ids.length && ids.length === have.length && have.every((h) => ids.includes(Number(h.id)));
    if (!same) throw conflict('ZONES_CHANGED', '分区刚被别人加过或删过，请刷新后再排');
    for (const [i, zid] of ids.entries()) {
      await tx`UPDATE dining_zones SET sort_order = ${(i + 1) * 10}, updated_by = ${ctx.actor.id}, updated_at = now() WHERE id = ${zid} AND sort_order <> ${(i + 1) * 10}`;
    }
    const names = ids.map((zid) => have.find((h) => Number(h.id) === zid)!.name);
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'dining_zone_saved', targetType: 'dining_zone', detail: { summary: `分区排序：${names.join('、')}` }, ip: ctx.ip });
  });
}

export function registerDiningZoneRoutes(app: FastifyInstance, deps: Deps) {
  // 读：餐饮设置页、桌台页（建桌选分区）都要；改：餐饮设置（MC24）或管理价目
  app.get('/api/admin/dining/zones', { preHandler: guardAny('settings.manage', 'catalog.manage', 'dining.settings') }, async () => zonesAdmin(deps.sql));
  app.post('/api/admin/dining/zones', { preHandler: guardAny('catalog.manage', 'dining.settings') }, async (req) => {
    await addZone(deps, req.body, ctxOf(req));
    return zonesAdmin(deps.sql);
  });
  app.put('/api/admin/dining/zones/order', { preHandler: guardAny('catalog.manage', 'dining.settings') }, async (req) => {
    await reorderZones(deps, req.body, ctxOf(req));
    return zonesAdmin(deps.sql);
  });
  app.put('/api/admin/dining/zones/:id', { preHandler: guardAny('catalog.manage', 'dining.settings') }, async (req) => {
    await updateZone(deps, parse(idParam, req.params).id, req.body, ctxOf(req));
    return zonesAdmin(deps.sql);
  });
  app.post('/api/admin/dining/zones/:id/delete', { preHandler: guardAny('catalog.manage', 'dining.settings') }, async (req) => {
    await deleteZone(deps, parse(idParam, req.params).id, ctxOf(req));
    return zonesAdmin(deps.sql);
  });
}
