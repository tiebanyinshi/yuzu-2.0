// 房间按导入的价目表「房间价格」结房费（店主 2026-12-11 追加第 3 条：「房间在结束的时候需要开始结算，按导入的房间价格计算，特别是足浴区的房间」；
// docs/CRM_ROOM_FLOW.md 第 37 节，PENDING_DECISIONS RF45 已定）。
// 一间房对哪一行价：价目表那一行的房号里写到了这间的，就是那一行；没写到的，按这间房的房型（名字、或它所在的大类）对价目表的名字
// （不分大小写、不管空格：价目表的「足浴房」就是房型「足浴房」）。在用的价目表里没有、或那一行没有价的不按这个算（照旧按房态中心规则里的房费设置）。
// 只读，不加锁：价目表切换生效与房型台账各有自己的锁，这里读到的是提交了的那一版。
//
// 店主 2026-12-26：房价搬到「房间 → 价格表」以后，已纳入价格表的房型不许再回退到这里（docs/ROOM_PRICE_TABLE.md 第 4.7 节）。
// 旧价只剩两种用途，都在这个文件里拦，调用的地方不用自己判断、也绕不过去：
//   · 技师服务的房（catalogRoomPrices）：这一段是「新房费计价」打开以前开的，照旧价收完（FJ47）；打开以后开的一律不读；
//   · 开单计时的房（catalogPartyRoomPrices）：还没纳入价格表的，和改动以前开着、没有快照的单（JG59）；新开单的一律不读已纳入的。
// 价格表上还要看旧价的地方（扫描、换算）只许用 legacyRoomMatches，它不算钱。

import type { PriceVariant } from '@shared/price-catalog';
import { PARTY_ROOM_DAY_MINUTES, usableTiers, type PartyRoomTier } from '@shared/party-room-price';
import type { CatalogRoomPrice } from '@shared/room-center-1211';
import { newRoomFeeApplies, type RoomCenterRules } from '@shared/room-center-rules';
import type { LegacyMatchedBy } from '@shared/room-legacy-price';
import type { Db } from '../db';
import { currentStoreId } from '../lib/store-context';
import { feePlansByCategory, feeSourceOf, pricedRowsOfSpaces, pricePlansByCategory, priceRowsOfSpaces } from './room-fee-plans';
import { usablePlan } from './usage-price';

type LegacyRules = Pick<RoomCenterRules, 'roomPrice' | 'newRoomFee'>;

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

/** 按房型算的旧价：这几间房（空间编号）各对哪一行、怎么对上的；对不上的不在结果里 */
async function serviceMatches(db: Db, spaceIds: readonly number[]): Promise<Map<number, { price: CatalogRoomPrice; by: LegacyMatchedBy }>> {
  const out = new Map<number, { price: CatalogRoomPrice; by: LegacyMatchedBy }>();
  const ids = [...new Set(spaceIds)];
  if (!ids.length) return out;
  const entries = await loadLegacyRoomEntries(db);
  const priced = entries.filter((e) => ROOM_PRICE_KINDS.has(e.kind) && e.priceCents !== null && e.priceCents > 0);
  if (!priced.length) return out;
  const spaces = await db<{ id: number; code: string; businessType: string }[]>`
    SELECT id, coalesce(bed_no, code) AS code, business_type FROM spaces WHERE id IN ${db(ids)} AND store_id = ${currentStoreId()}`;
  // 归哪个房型与价格表同一条归法（直接指定的在先，其次按业态）
  const homes = await priceRowsOfSpaces(db, ids, []);
  const cats = homes.size ? await db<{ id: number; name: string; groupName: string }[]>`SELECT id, name, group_name FROM room_categories WHERE id IN ${db([...new Set(homes.values())])}` : [];
  const catOf = new Map(cats.map((c) => [Number(c.id), c]));
  const byCode = new Map<string, LegacyRoomEntryRow>();
  for (const e of priced) for (const code of e.roomNumbers ?? []) if (!byCode.has(code.toUpperCase())) byCode.set(code.toUpperCase(), e);
  const byName = new Map<string, LegacyRoomEntryRow>();
  for (const e of priced) if (!byName.has(nameKey(e.name))) byName.set(nameKey(e.name), e);
  for (const s of spaces) {
    const cat = catOf.get(homes.get(Number(s.id)) ?? 0);
    const tries: [LegacyMatchedBy, LegacyRoomEntryRow | undefined][] = [
      ['code', byCode.get(s.code.toUpperCase())],
      ['name', cat && byName.get(nameKey(cat.name))],
      ['group', cat?.groupName ? byName.get(nameKey(cat.groupName)) : undefined],
      ['business', byName.get(nameKey(s.businessType))],
    ];
    const hit = tries.find((t) => t[1]);
    if (!hit) continue;
    const e = hit[1]!;
    const price = {
      entryId: e.id,
      name: e.name,
      priceCents: e.priceCents!,
      durationMinutes: e.durationMinutes,
      extraPriceCents: e.extraPriceCents,
      extraMinutes: e.extraMinutes,
      capCents: e.capCents,
    };
    out.set(Number(s.id), { price, by: hit[0] });
  }
  return out;
}

/** 一间技师服务的房这一段：从什么时候开的 */
export interface LegacyRoomSegment {
  spaceId: number;
  since: Date;
}

/**
 * 技师服务的房按旧「房间价格」收多少：只给「新房费计价」打开以前开的那一段用（FJ47）；打开以后开的不在结果里，
 * 关了「按导入的房间价格」的为空。一间房传几段的，有一段还照旧价收就在结果里，调用的地方按自己那一段再看 newRoomFeeApplies
 */
export async function catalogRoomPrices(db: Db, rooms: readonly LegacyRoomSegment[], rules: LegacyRules): Promise<Map<number, CatalogRoomPrice>> {
  if (!rules.roomPrice.enabled) return new Map();
  const found = await serviceMatches(
    db,
    rooms.filter((r) => !newRoomFeeApplies(rules, r.since)).map((r) => r.spaceId),
  );
  return new Map([...found].map(([id, m]) => [id, m.price]));
}

/** 技师服务的房现在开一间、退房收不到房费的 */
export interface UnpricedServiceRoom {
  spaceId: number;
  code: string;
  category: string;
  /** 价格表里定了价：打开「新房费计价」就照它收 */
  tabled: boolean;
}

/**
 * 店主 2026-12-15 需求 2：技师服务的房间（房型是技师服务的、启用的、能卖的）里定不出房费的——
 * 「新房费计价」没开：旧「房间价格」里对不上价的，退房时照房态中心规则里的房费设置算（没设的不收）；
 * 开了：价格表里没设收法、也没有旧收费方案的，开不了计费（docs/CRM_ROOM_FLOW.md 第 56 节）
 */
export async function unpricedServiceRooms(db: Db, rules: LegacyRules, at: Date): Promise<UnpricedServiceRoom[]> {
  const rooms = await db<{ id: number; code: string; category: string; categoryId: number; source: string }[]>`
    SELECT DISTINCT ON (s.id) s.id, coalesce(nullif(s.bed_no, ''), s.code) AS code, c.name AS category, c.id AS category_id, c.source
    FROM spaces s JOIN room_categories c ON c.store_id = s.store_id AND c.active
      AND (c.id = s.room_category_id OR (s.room_category_id IS NULL AND s.business_type = ANY(c.business_types)))
    WHERE s.store_id = ${currentStoreId()} AND s.active AND s.sellable
    ORDER BY s.id, (c.id = s.room_category_id) DESC, c.sort_order, c.id`;
  // 房型照归属取最前面那一个（指定了的优先），是技师服务的才列
  const list = rooms.filter((r) => r.source === 'service');
  const [prices, plans] = await Promise.all([pricePlansByCategory(db), feePlansByCategory(db)]);
  const legacy = await catalogRoomPrices(
    db,
    list.map((r) => ({ spaceId: Number(r.id), since: at })),
    rules,
  );
  const tableOn = newRoomFeeApplies(rules, at);
  return list
    .filter((r) => (tableOn ? !feeSourceOf(Number(r.categoryId), prices, plans) : !legacy.has(Number(r.id))))
    .map((r) => ({ spaceId: Number(r.id), code: r.code, category: r.category, tabled: prices.has(Number(r.categoryId)) }))
    .sort((a, b) => a.code.localeCompare(b.code, 'zh-CN', { numeric: true }));
}

/** 轰趴房这间房对上的价目表那一行与它的几档 */
export interface CatalogPartyRoomPrice {
  entryId: number;
  name: string;
  tiers: PartyRoomTier[];
}

/**
 * 开单即占用的房间按价目表「轰趴房」计房费（店主 2026-12-11，主线交接「附 3」；docs/CRM_ROOM_FLOW.md 第 44 节，PENDING_DECISIONS RF52 已定）：
 * 在用的价目表里「轰趴房」（party_room）那一行的档写了这间房的房号（「70平 6小时：2999」那一档的房号），这间房就按写到它的那几档算；
 * 只认房号（轰趴房一行里几种面积各有各的房号与价，按房型名字对不出是哪一档）。包天按 24 小时算；没写时长、没价的档不算。
 * 同一个房号写在两行里的，按价目表的顺序取先写到它的那一行。只读，不加锁。
 */
async function partyMatches(db: Db, spaceIds: readonly number[]): Promise<Map<number, CatalogPartyRoomPrice>> {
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

/** open：现在开单照什么收（看板、房态）；running：开着的单结束时照什么收（估价、结账核对、挂房费） */
export type LegacyPartyUse = 'open' | 'running';

/**
 * 开单计时的房按旧「轰趴房」那几档收：还没纳入价格表的照旧；已纳入的——
 *   · 新开单一律不读（开单时记价格表的快照）；
 *   · 开着、没有快照的单：价格表那一行现在能照它收，说明这一单是改动以前开的，照旧价收完（JG59）；
 *     那一行的收法不适用（按摩后计时、客房、只卖套餐没有档）的也不读旧价，照规则页的计费收，规则页也没设就不收（扫描里标出来）。
 * tableTypes 是台位的业态（开单即占用规则的 leisureTypes）
 */
export async function catalogPartyRoomPrices(
  db: Db,
  spaceIds: readonly number[],
  o: { use: LegacyPartyUse; tableTypes: readonly string[]; rules: LegacyRules },
): Promise<Map<number, CatalogPartyRoomPrice>> {
  if (!o.rules.roomPrice.enabled || !spaceIds.length) return new Map();
  const tabled = await pricedRowsOfSpaces(db, spaceIds, o.tableTypes);
  return partyMatches(
    db,
    spaceIds.filter((id) => {
      const row = tabled.get(id);
      return !row || (o.use === 'running' && usablePlan(row.plan));
    }),
  );
}

/** 旧「房间价格」里还写着这几间房的哪一行（不管用不用得上）：只给扫描与「从旧设置换算」看，不许拿去算钱 */
export const legacyRoomMatches = async (db: Db, spaceIds: readonly number[]) => ({ service: await serviceMatches(db, spaceIds), party: await partyMatches(db, spaceIds) });
