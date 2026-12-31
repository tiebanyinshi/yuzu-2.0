// 价目表录入：读数据集与条目（导入、编辑、切换都用；docs/PRICE_CATALOG.md）。只读、不加锁。

import { PRICE_MOVED_KINDS, PRICE_SHEETS, priceCounts, type PriceCatalogEntry, type PriceCatalogOverview, type PriceCatalogSet, type PriceCatalogSetSummary } from '@shared/price-catalog';
import type { Db, Tx } from '../../db';
import { notFound } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { toColumns } from '../../lib/columns';

type SetRow = Omit<PriceCatalogSetSummary, 'counts' | 'total'>;

export const ENTRY_COLUMNS = `id, sheet, kind, section, room_group_id, category, code, item_code, name, price_mode, price_cents, price2_cents, rate_bp, unit, duration_minutes,
  extra_price_cents, extra_minutes, cap_cents, units_count, room_numbers, window_start, window_end, includes_meal, venues, gender,
  audience, content, highlight, note, variants, orderable, active, source_row, sort_order, version,
  room_area, room_module, room_note, massage_room_types`;

/** 价目表里还管着的几张表（SQL 条件）：不是以前导进来的零点菜品（3c）、房间价格（2026-12-19 整合到价格表）。搬走的去处登记在 scripts/data-consumers.config.mjs 的 RETIRED */
export const PRICE_MANAGED_SHEETS = `sheet NOT IN ('dish', 'room')`;
/**
 * 价目表里还管着的条目（SQL 条件）：没删（迁移 927 的 deleted_at），也不是搬走的那两张。
 * 读条目、条数、编码、对接、商品库都用这一句，不各写各的（`npm run check:code` 第 15 条）
 */
export const PRICE_LIVE_ENTRY = `deleted_at IS NULL AND ${PRICE_MANAGED_SHEETS}`;

/** 名字对名字：不分大小写、全半角，不管空格 */
export const roomEntryKey = (name: string) => name.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

/**
 * 以前在价目表里发过编码的房型、轰趴房（同名取先建的那一条）：价格表的房型沿用这个编码（JG27，docs/ROOM_PRICE_TABLE.md 第 6.3 节）。
 * 只给编码与原来的名字，不给价——房价只看价格表（第 4.7 节）
 */
export async function retiredRoomCodes(db: Db | Tx): Promise<Map<string, { code: string; name: string }>> {
  const out = new Map<string, { code: string; name: string }>();
  for (const e of await db<{ itemCode: string; name: string }[]>`
    SELECT e.item_code, e.name FROM price_catalog_entries e JOIN price_catalog_sets s ON s.id = e.set_id
    WHERE s.status = 'active' AND e.item_code IS NOT NULL AND e.deleted_at IS NULL AND e.kind IN ('room_type', 'party_room')
    ORDER BY e.id`) {
    const k = roomEntryKey(e.name);
    if (!out.has(k)) out.set(k, { code: e.itemCode, name: e.name });
  }
  return out;
}

/** 库里的一行 → 条目：没逐项设过技师房业态或唯一分类 ID 的不带空键（导入预览里的条目也没有，两边才比得上） */
export const entryOf = ({ massageRoomTypes, roomGroupId, ...e }: PriceCatalogEntry): PriceCatalogEntry => ({
  ...e,
  ...(massageRoomTypes ? { massageRoomTypes } : {}),
  ...(roomGroupId != null ? { roomGroupId: Number(roomGroupId) } : {}),
});

async function setRows(db: Db | Tx, where: { id?: number; status?: 'draft' | 'active' | 'retired' }): Promise<SetRow[]> {
  return db<SetRow[]>`
    SELECT s.id, s.status, s.title, s.file_name, s.notes, s.created_at, c.display_name AS created_by_name, s.activated_at, a.display_name AS activated_by_name, s.retired_at, s.replace_rooms
    FROM price_catalog_sets s JOIN staff c ON c.id = s.created_by LEFT JOIN staff a ON a.id = s.activated_by
    WHERE s.store_id = ${currentStoreId()}
      ${where.id !== undefined ? db`AND s.id = ${where.id}` : db``}
      ${where.status ? db`AND s.status = ${where.status}` : db``}
    ORDER BY s.retired_at DESC NULLS LAST, s.id DESC`;
}

/**
 * 一份价目表的条目。门票、夜间票、餐票（1206-03）不在价目表里管：在这里就略过（数据留着不删、不改），
 * 列表、条数、导出、切换与回滚同步收银项目、对接、试算、只导一张表时带过去的别的表都不再有它们。
 * 删掉的那几项（菜品理顺 LS6、LS12，迁移 927 的 deleted_at）同样在这里略过，改价留痕照旧留着。
 * 以前导进来的零点菜品（sheet = 'dish'）菜品 SKU 表第 3 批 3c 起不在价目表里管，同样在这里略过（PRICE_LIVE_ENTRY）
 */
export async function entriesOf(db: Db | Tx, setId: number): Promise<PriceCatalogEntry[]> {
  const rows = await db<PriceCatalogEntry[]>`
    SELECT ${db.unsafe(ENTRY_COLUMNS)} FROM price_catalog_entries
    WHERE set_id = ${setId} AND kind <> ALL(${[...PRICE_MOVED_KINDS]}::text[]) AND ${db.unsafe(PRICE_LIVE_ENTRY)}
    ORDER BY array_position(${[...PRICE_SHEETS]}::text[], sheet), sort_order, id`;
  return rows.map(entryOf);
}

async function summaryOf(db: Db | Tx, s: SetRow): Promise<PriceCatalogSetSummary> {
  const rows = await db<{ sheet: PriceCatalogEntry['sheet']; kind: PriceCatalogEntry['kind']; section: string; active: boolean }[]>`
    SELECT sheet, kind, section, active FROM price_catalog_entries WHERE set_id = ${s.id} AND ${db.unsafe(PRICE_LIVE_ENTRY)}`;
  const { counts, total } = priceCounts(rows);
  return { ...s, counts, total, notes: s.notes ?? {} };
}

export async function priceCatalogOverview(db: Db | Tx): Promise<PriceCatalogOverview> {
  const [active] = await setRows(db, { status: 'active' });
  const [draft] = await setRows(db, { status: 'draft' });
  // 上一版：最近一次换下来的（停用时间最晚的）
  const [previous] = await setRows(db, { status: 'retired' });
  return {
    active: active ? await summaryOf(db, active) : null,
    draft: draft ? await summaryOf(db, draft) : null,
    previous: previous ? await summaryOf(db, previous) : null,
  };
}

export async function priceCatalogSet(db: Db | Tx, id: number): Promise<PriceCatalogSet> {
  const [s] = await setRows(db, { id });
  if (!s) throw notFound('没有这份价目表');
  return { ...(await summaryOf(db, s)), entries: await entriesOf(db, Number(s.id)) };
}

/** 条目 → 表里的一行（导入、新增用；postgres.js 插入要写列名） */
export const rowOf = (setId: number, { id: _id, version: _v, linkedItemId: _li, aux: _aux, ...e }: PriceCatalogEntry): Record<string, unknown> => ({
  set_id: setId,
  ...toColumns(e),
  room_group_id: e.roomGroupId ?? null,
  item_code: e.itemCode ?? null,
  massage_room_types: e.massageRoomTypes ?? null,
  room_area: e.roomArea ?? '',
  room_module: e.roomModule ?? '',
  room_note: e.roomNote ?? '',
});

/** 生效中的价目表，只含在用的条目（第四批：前台试算、开单取价）；还没有生效的一份时 set 为 null */
export async function activePriceCatalog(db: Db | Tx): Promise<{ set: { id: number; title: string; activatedAt: string | null } | null; entries: PriceCatalogEntry[] }> {
  const [s] = await setRows(db, { status: 'active' });
  if (!s) return { set: null, entries: [] };
  const entries = (await entriesOf(db, Number(s.id))).filter((e) => e.active);
  return { set: { id: Number(s.id), title: s.title, activatedAt: s.activatedAt }, entries };
}
