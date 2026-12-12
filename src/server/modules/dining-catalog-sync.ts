// 价目表「房间价格」的餐饮包房 → 餐饮的桌台（店主 2026-12-12：「为什么表格里的餐包没有给创建导入的时候……或者餐包的信息可以加在餐饮这个区域」；
// docs/CRM_ROOM_FLOW.md 第 40 节，PENDING_DECISIONS RF49）。
// 原来餐饮包房按房态页的房间建（空间台账里的「餐饮包房」，没有人数），备注写在 4 楼的、系统里还没有 4 楼时整行不建。
// 现在切换生效时建在「餐饮 → 桌台」上，客人在包房里吃饭照桌台开台、点菜、按低消结账：
//   · 分区：表里「区域」那一格（没写用这一行的名字「餐饮包房」）；没有的新加进分区列表；
//   · 包房房型（餐饮的「包房房型」，按低消收）：用这一行的名字；没有的新建，低消取表里的「低消：6888元」，已有的不改（低消、中消在「餐饮设置 → 包房房型」里调）；
//   · 桌台：备注里的房号（V999、V888……）一间一张桌，座位数取备注里的「均12位」（没写的按 4 位），挂上面的房型、放进上面的分区；
//     已有同名桌台的不改（分区、座位、房型照旧），写明。
//   · 以新表为准的：房态页上原来按这一行建的同号空间（业态「餐饮包房」）停用，没人用着的才停；只追加的不停，写明。
// 不建的：位价（688 / 988 / 1288 元/位，是包房的套餐，在菜单里建）、超时（588 元/小时）、次日 11:00 退房——桌台没有这几样，写明。
// 各在自己的事务里做（与房型、客房一样，没做成不影响已经生效的价目表）；都已经一样的什么都不写。
// 加锁（docs/LOCKING.md 第 1 节「桌台」）：门店的「分区」咨询锁（lockZones，与新建桌台、桌台导入同一把，先拿）→ 包房房型的咨询锁（与后台存房型同一把）→
// 插入新桌台（桌号的唯一索引兜底）；停用房态页的空间另起一个事务：空间台账咨询锁 → 这几间空间（id 升序 FOR UPDATE）→ 拿到锁以后再核对有没有人用。

import { businessTypeOfName, type RoomTypeSyncResult } from '@shared/room-types';
import { MAX_DINING_ZONES, MAX_TABLE_AREA, MAX_TABLE_NAME } from '@shared/dining';
import { MAX_ROOM_TYPE_NAME, MAX_ROOM_TYPES } from '@shared/dining-v8224';
import { formatYuan } from '@shared/money';
import type { PriceCatalogEntry } from '@shared/price-catalog';
import { TABLE_IMPORT_DEFAULT_SEATS } from '@shared/tables-import';
import type { Db } from '../db';
import { writeAudit } from '../lib/audit';
import type { Deps, OpContext } from '../lib/context';
import { currentStoreId } from '../lib/store-context';
import { setTxTimeouts } from '../lib/tx';
import { activePriceCatalog } from './price-catalog/index';
import { busySpaceIds } from './room-catalog-sync';
import { ensureZone, lockZones } from './dining-zones';
import { lockLedger } from './spaces';

/** 价目表「房间价格」里的餐饮包房（写了房号的） */
export const isDiningRoomEntry = (e: Pick<PriceCatalogEntry, 'sheet' | 'kind' | 'roomNumbers'>) => e.sheet === 'room' && e.kind === 'dining_room' && e.roomNumbers.length > 0;

/** 备注里的「均12位」「（均 10 人）」→ 座位数；没写的为空 */
export function seatsOfNote(text: string): number | null {
  const m = /均\s*(\d{1,2})\s*[位人座]/.exec(text);
  const n = m ? Number(m[1]) : NaN;
  return n >= 1 && n <= 99 ? n : null;
}

const cut = (s: string, max: number) => [...s.trim()].slice(0, max).join('');

/** 这一行要建的：分区、房型（名字、低消）、桌台（房号、座位数） */
export function diningPlanOf(e: PriceCatalogEntry) {
  const zone = cut(e.roomArea || e.name, MAX_TABLE_AREA);
  const minSpend = e.variants.find((v) => v.label === '低消' && v.priceCents)?.priceCents ?? 0;
  const seats = seatsOfNote([e.roomNote ?? '', e.note].join('\n')) ?? TABLE_IMPORT_DEFAULT_SEATS;
  const tables = [...new Set(e.roomNumbers)].filter((c) => [...c].length <= MAX_TABLE_NAME);
  return { zone, type: cut(e.name, MAX_ROOM_TYPE_NAME), minSpend, seats, tables };
}

async function catalog(db: Db) {
  const { set, entries } = await activePriceCatalog(db);
  const [flags] = set ? await db<{ replaceRooms: boolean }[]>`SELECT replace_rooms FROM price_catalog_sets WHERE id = ${set.id}` : [];
  return { set, entries: entries.filter(isDiningRoomEntry), replace: !!flags?.replaceRooms };
}

/** 餐饮包房按表建成桌台；result.dining 里记新建、已有的桌台与新建的房型、停用的房态页空间，没做成的写进 blocked */
export async function syncDiningRoomsFromCatalog(deps: Deps, ctx: OpContext, out: RoomTypeSyncResult): Promise<void> {
  if (!(await catalog(deps.sql)).entries.length) return;
  const store = currentStoreId();
  const dining: NonNullable<RoomTypeSyncResult['dining']> = { zones: [], types: [], created: [], kept: [], removed: [] };
  const blocked: string[] = [];
  const placed: { codes: string[]; businessType: string }[] = [];
  const title = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockZones(tx);
    await tx`SELECT pg_advisory_xact_lock(hashtext('dining_room_types'), ${store}::int)`;
    const { set, entries } = await catalog(tx);
    const types = await tx<{ id: number; name: string }[]>`SELECT id, name FROM dining_room_types WHERE store_id = ${store} ORDER BY id`;
    const typeCount = types.length;
    const tables = await tx<{ name: string }[]>`SELECT name FROM dining_tables WHERE store_id = ${store}`;
    const have = new Set(tables.map((t) => t.name.trim().toLowerCase()));
    const zones = new Set((await tx<{ name: string }[]>`SELECT name FROM dining_zones WHERE store_id = ${store}`).map((z) => z.name));
    const [order] = await tx<{ next: number }[]>`SELECT coalesce(max(sort_order), 0)::int AS next FROM dining_tables WHERE store_id = ${store}`;
    let sort = order!.next;
    let newTypes = 0;
    for (const e of entries) {
      const p = diningPlanOf(e);
      if (!p.tables.length || !p.zone) continue;
      // 分区：没有的补进列表（门店最多 MAX_DINING_ZONES 个，满了的这一行不建，写明）
      if (!zones.has(p.zone)) {
        if (zones.size >= MAX_DINING_ZONES) {
          blocked.push(`${e.name}：餐饮的分区已经有 ${MAX_DINING_ZONES} 个，没地方加「${p.zone}」，这一行的包房没建成桌台：先在「餐饮设置 → 分区」里停用或删掉不用的`);
          continue;
        }
        await ensureZone(tx, p.zone, ctx.actor.id);
        zones.add(p.zone);
        dining.zones.push(p.zone);
      }
      // 包房房型：按名字认（不分大小写、不管空格）；没有的按表里的低消新建，已有的不改
      let typeId = types.find((t) => t.name.replace(/\s+/g, '').toLowerCase() === p.type.replace(/\s+/g, '').toLowerCase())?.id ?? null;
      if (typeId === null && typeCount + newTypes < MAX_ROOM_TYPES) {
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO dining_room_types (name, charge_mode, min_spend, created_by) VALUES (${p.type}, 'min_spend', ${p.minSpend}, ${ctx.actor.id}) RETURNING id`;
        typeId = Number(row!.id);
        types.push({ id: typeId, name: p.type });
        newTypes += 1;
        dining.types.push(`${p.type}（${p.minSpend ? `低消 ${formatYuan(p.minSpend)}` : '没写低消，按 0'}）`);
        await writeAudit(tx, {
          staffId: ctx.actor.id,
          action: 'dining_room_type_saved',
          targetType: 'dining_room_type',
          targetId: typeId,
          detail: { summary: `价目表「${set?.title ?? ''}」切换生效新建包房房型 ${p.type}：低消 ${formatYuan(p.minSpend)}`, source: 'price_catalog_activate' },
          ip: ctx.ip,
        });
      } else if (typeId === null)
        blocked.push(`${e.name}：包房房型已经有 ${MAX_ROOM_TYPES} 个，没新建「${p.type}」，桌台先不挂房型（不按低消算）：在「餐饮设置 → 包房房型」里停用不用的再切换生效一次`);
      // 桌台：没有的一句插入；已有同名的不改
      const fresh = p.tables.filter((c) => !have.has(c.toLowerCase()));
      dining.kept.push(...p.tables.filter((c) => have.has(c.toLowerCase())));
      if (fresh.length) {
        const values = fresh.map((name, i) => ({
          name,
          area: p.zone,
          seats: p.seats,
          sort_order: sort + (i + 1) * 10,
          active: true,
          created_by: ctx.actor.id,
          min_spend: 0,
          service_fee_bp: null,
          room_type_id: typeId,
        }));
        await tx`INSERT INTO dining_tables ${tx(values, 'name', 'area', 'seats', 'sort_order', 'active', 'created_by', 'min_spend', 'service_fee_bp', 'room_type_id')}`;
        sort += fresh.length * 10;
        for (const c of fresh) have.add(c.toLowerCase());
        dining.created.push(...fresh);
      }
      placed.push({ codes: p.tables, businessType: businessTypeOfName(e.name) });
    }
    if (dining.created.length) {
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'dining_table_saved',
        targetType: 'dining_table',
        targetId: 'catalog',
        detail: { summary: `价目表「${set?.title ?? ''}」切换生效按表建餐饮包房的桌台：${dining.created.join('、')}`, source: 'price_catalog_activate' },
        ip: ctx.ip,
      });
    }
    return set?.title ?? '';
  });

  // 房态页上原来按这一行建的同号空间（业态「餐饮包房」）：以新表为准的停用（没人用着的），只追加的写明
  const { replace } = await catalog(deps.sql);
  const codes = placed.flatMap((x) => x.codes);
  const old = codes.length
    ? await deps.sql<{ id: number; code: string; businessType: string }[]>`
        SELECT id, code, business_type FROM spaces WHERE store_id = ${store} AND active AND code IN ${deps.sql(codes)} ORDER BY id`
    : [];
  const stale = old.filter((s) => placed.some((x) => x.businessType === s.businessType && x.codes.includes(s.code)));
  if (stale.length && !replace) blocked.push(`房态页上原来建的 ${stale.map((s) => s.code).join('、')} 还在（以新表为准切换生效时停用，或到「房态房型」里停）`);
  if (stale.length && replace) {
    await deps.sql.begin(async (tx) => {
      await lockLedger(tx);
      const rows = await tx<{ id: number; code: string; businessType: string; active: boolean }[]>`
        SELECT id, code, business_type, active FROM spaces WHERE id IN ${tx(stale.map((s) => Number(s.id)))} ORDER BY id FOR UPDATE`;
      const live = rows.filter((s) => s.active && stale.some((x) => Number(x.id) === Number(s.id) && x.businessType === s.businessType));
      const busy = await busySpaceIds(
        tx,
        deps,
        live.map((s) => Number(s.id)),
      );
      for (const s of live) {
        if (busy.has(Number(s.id))) {
          blocked.push(`房态页上的 ${s.code} 有人用着，没停用：用完以后再切换生效一次`);
          continue;
        }
        await tx`UPDATE spaces SET active = false, version = version + 1, updated_at = now() WHERE id = ${s.id}`;
        dining.removed.push(s.code);
      }
      if (dining.removed.length) {
        await writeAudit(tx, {
          staffId: ctx.actor.id,
          action: 'space_saved',
          targetType: 'space',
          targetId: 'catalog',
          detail: { summary: `价目表「${title}」切换生效：餐饮包房改在餐饮的桌台上，停用房态页上的 ${dining.removed.join('、')}`, source: 'price_catalog_activate' },
          ip: ctx.ip,
        });
      }
    });
  }
  if (blocked.length) out.blocked.push(...blocked.map((reason) => ({ name: '餐饮包房', reason })));
  if (dining.zones.length || dining.types.length || dining.created.length || dining.kept.length || dining.removed.length) out.dining = dining;
}
