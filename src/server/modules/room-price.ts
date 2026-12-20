// 房间按导入的价目表「房间价格」结房费（店主 2026-12-11 追加第 3 条：「房间在结束的时候需要开始结算，按导入的房间价格计算，特别是足浴区的房间」；
// docs/CRM_ROOM_FLOW.md 第 37 节，PENDING_DECISIONS RF45 待确认）。
// 一间房对哪一行价：价目表那一行的房号里写到了这间的，就是那一行；没写到的，按这间房的房型（名字、或它所在的大类）对价目表的名字
// （不分大小写、不管空格：价目表的「足浴房」就是房型「足浴房」）。在用的价目表里没有、或那一行没有价的不按这个算（照旧按房态中心规则里的房费设置）。
// 只读，不加锁：价目表切换生效与房型台账各有自己的锁，这里读到的是提交了的那一版。

import type { PriceVariant } from '@shared/price-catalog';
import { PARTY_ROOM_DAY_MINUTES, usableTiers, type PartyRoomTier } from '@shared/party-room-price';
import type { CatalogRoomPrice } from '@shared/room-center-1211';
import type { Db } from '../db';
import { currentStoreId } from '../lib/store-context';

const nameKey = (name: string) => name.replace(/\s+/g, '').toLowerCase();

/** 房态中心房间价格对得上的价目表行：房间价格这一张里、按房型算的（派对房、餐厅包房各有自己的计费，不在这里） */
const ROOM_PRICE_KINDS = new Set(['room_type']);

interface LegacyRoomEntryRow {
  id: number;
  kind: string;
  name: string;
  priceCents: number | null;
  durationMinutes: number | null;
  extraPriceCents: number | null;
  extraMinutes: number | null;
  capCents: number | null;
  roomNumbers: string[] | null;
  variants: PriceVariant[] | null;
}

/**
 * 2026-12-19：全品类价目表已不再管「房间价格」。
 * 旧计费回退从本店最近一次生效过、且仍留有未删除 sheet='room' 记录的价目表（优先当前 active，否则回退最新 retired，绝不读 draft）读取；
 * 这样门店后续导入/切换新价目表（含单条追加）时不会静默丢弃旧房费回退价与轰趴房档位。
 */
async function loadLegacyRoomEntries(db: Db): Promise<LegacyRoomEntryRow[]> {
  const rows = await db<LegacyRoomEntryRow[]>`
    WITH legacy_set AS (
      SELECT s.id
      FROM price_catalog_sets s
      WHERE s.store_id = ${currentStoreId()}
        AND s.status IN ('active', 'retired')
        AND EXISTS (
          SELECT 1 FROM price_catalog_entries e
          WHERE e.set_id = s.id AND e.sheet = 'room' AND e.deleted_at IS NULL
        )
      ORDER BY (s.status = 'active') DESC, s.activated_at DESC NULLS LAST, s.id DESC
      LIMIT 1
    )
    SELECT e.id, e.kind, e.name, e.price_cents, e.duration_minutes, e.extra_price_cents, e.extra_minutes, e.cap_cents, e.room_numbers, e.variants
    FROM price_catalog_entries e
    JOIN legacy_set ls ON ls.id = e.set_id
    WHERE e.sheet = 'room' AND e.active AND e.deleted_at IS NULL
    ORDER BY e.sort_order, e.id`;
  return rows.map((r) => ({
    ...r,
    id: Number(r.id),
    priceCents: r.priceCents === null ? null : Number(r.priceCents),
    durationMinutes: r.durationMinutes === null ? null : Number(r.durationMinutes),
    extraPriceCents: r.extraPriceCents === null ? null : Number(r.extraPriceCents),
    extraMinutes: r.extraMinutes === null ? null : Number(r.extraMinutes),
    capCents: r.capCents === null ? null : Number(r.capCents),
    roomNumbers: r.roomNumbers ?? [],
    variants: r.variants ?? [],
  }));
}

/** 这几间房（空间编号）各对哪一行价；对不上的不在结果里 */
export async function catalogRoomPrices(db: Db, spaceIds: readonly number[]): Promise<Map<number, CatalogRoomPrice>> {
  const out = new Map<number, CatalogRoomPrice>();
  const ids = [...new Set(spaceIds)];
  if (!ids.length) return out;
  const entries = await loadLegacyRoomEntries(db);
  const priced = entries.filter((e) => ROOM_PRICE_KINDS.has(e.kind) && e.priceCents !== null && e.priceCents > 0);
  if (!priced.length) return out;
  const spaces = await db<{ id: number; code: string; businessType: string; roomCategoryId: number | null }[]>`
    SELECT id, coalesce(bed_no, code) AS code, business_type, room_category_id FROM spaces WHERE id IN ${db(ids)} AND store_id = ${currentStoreId()}`;
  const cats = await db<{ id: number; name: string; groupName: string; businessTypes: string[] }[]>`
    SELECT id, name, group_name, business_types FROM room_categories WHERE store_id = ${currentStoreId()} AND active ORDER BY sort_order, id`;
  const byCode = new Map<string, (typeof priced)[number]>();
  for (const e of priced) for (const code of e.roomNumbers ?? []) if (!byCode.has(code.toUpperCase())) byCode.set(code.toUpperCase(), e);
  const byName = new Map<string, (typeof priced)[number]>();
  for (const e of priced) if (!byName.has(nameKey(e.name))) byName.set(nameKey(e.name), e);
  for (const s of spaces) {
    // 房型：直接指定了启用房型的归它，否则按业态归到排在最前、含这个业态的启用房型（与房态中心一致）
    const cat = cats.find((c) => s.roomCategoryId !== null && Number(c.id) === Number(s.roomCategoryId)) ?? cats.find((c) => c.businessTypes.includes(s.businessType));
    const e =
      byCode.get(s.code.toUpperCase()) ??
      (cat ? (byName.get(nameKey(cat.name)) ?? (cat.groupName ? byName.get(nameKey(cat.groupName)) : undefined)) : undefined) ??
      byName.get(nameKey(s.businessType));
    if (!e) continue;
    out.set(Number(s.id), {
      entryId: Number(e.id),
      name: e.name,
      priceCents: Number(e.priceCents),
      durationMinutes: e.durationMinutes,
      extraPriceCents: e.extraPriceCents === null ? null : Number(e.extraPriceCents),
      extraMinutes: e.extraMinutes,
      capCents: e.capCents === null ? null : Number(e.capCents),
    });
  }
  return out;
}

/**
 * 店主 2026-12-15 需求 2：技师服务的房间（房型是技师服务的、启用的、能卖的）里在「房间价格」里对不上价的——
 * 这些房退房时照房态中心规则里的房费设置算（没设的不收），后台列出来提醒店主补价（docs/CRM_ROOM_FLOW.md 第 56 节）
 */
export async function unpricedServiceRooms(db: Db): Promise<{ spaceId: number; code: string; category: string }[]> {
  const rooms = await db<{ id: number; code: string; category: string; source: string }[]>`
    SELECT DISTINCT ON (s.id) s.id, coalesce(nullif(s.bed_no, ''), s.code) AS code, c.name AS category, c.source
    FROM spaces s JOIN room_categories c ON c.store_id = s.store_id AND c.active
      AND (c.id = s.room_category_id OR (s.room_category_id IS NULL AND s.business_type = ANY(c.business_types)))
    WHERE s.store_id = ${currentStoreId()} AND s.active AND s.sellable
    ORDER BY s.id, (c.id = s.room_category_id) DESC, c.sort_order, c.id`;
  // 房型照归属取最前面那一个（指定了的优先），是技师服务的才列
  const list = rooms.filter((r) => r.source === 'service');
  const priced = await catalogRoomPrices(
    db,
    list.map((r) => Number(r.id)),
  );
  return list
    .filter((r) => !priced.has(Number(r.id)))
    .map((r) => ({ spaceId: Number(r.id), code: r.code, category: r.category }))
    .sort((a, b) => a.code.localeCompare(b.code, 'zh-CN', { numeric: true }));
}

/** 轰趴房这间房对上的价目表那一行与它的几档 */
export interface CatalogPartyRoomPrice {
  entryId: number;
  name: string;
  tiers: PartyRoomTier[];
}

/**
 * 开单即占用的房间按价目表「轰趴房」计房费（店主 2026-12-11，主线交接「附 3」；docs/CRM_ROOM_FLOW.md 第 44 节，PENDING_DECISIONS RF52 待确认）：
 * 在用的价目表里「轰趴房」（party_room）那一行的档写了这间房的房号（「70平 6小时：2999」那一档的房号），这间房就按写到它的那几档算；
 * 只认房号（轰趴房一行里几种面积各有各的房号与价，按房型名字对不出是哪一档）。包天按 24 小时算；没写时长、没价的档不算。
 * 同一个房号写在两行里的，按价目表的顺序取先写到它的那一行。只读，不加锁。
 */
export async function catalogPartyRoomPrices(db: Db, spaceIds: readonly number[]): Promise<Map<number, CatalogPartyRoomPrice>> {
  const out = new Map<number, CatalogPartyRoomPrice>();
  const ids = [...new Set(spaceIds)];
  if (!ids.length) return out;
  const entries = await loadLegacyRoomEntries(db);
  const party = entries.filter((e) => e.kind === 'party_room' && (e.variants?.length ?? 0) > 0);
  if (!party.length) return out;
  const spaces = await db<{ id: number; code: string }[]>`
    SELECT id, coalesce(bed_no, code) AS code FROM spaces WHERE id IN ${db(ids)} AND store_id = ${currentStoreId()}`;
  for (const s of spaces) {
    const code = s.code.toUpperCase();
    for (const e of party) {
      const tiers = usableTiers(
        (e.variants ?? [])
          .filter((v) => (v.roomNumbers ?? []).some((c) => c.toUpperCase() === code))
          .map((v) => ({
            label: v.label,
            minutes: v.minutes ?? (v.unit === '天' || /包天/.test(v.label) ? PARTY_ROOM_DAY_MINUTES : 0),
            priceCents: v.priceCents === null ? 0 : Number(v.priceCents),
          })),
      );
      if (!tiers.length) continue;
      out.set(Number(s.id), { entryId: Number(e.id), name: e.name, tiers });
      break;
    }
  }
  return out;
}
