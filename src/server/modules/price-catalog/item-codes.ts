// 价目表的项目编码（店主 2026-12-09《ERP 供应链模块优化》需求 11，docs/ERP_SUPPLY_1209.md 第 6 节，迁移 660）。
//   · 编码 = 板块前缀 + 顺序号（PRICE_ITEM_CODE_PREFIX），全系统唯一，生成后不变（改名、改价都不变），不能手改。
//   · 一份价目表是一次导入，跨版本认名称键（priceNameKey，与对接收银项目同一个）：登记表 price_item_codes 记「这家门店的这一项 → 编码」。
//     导入、只导一张表、单条新增时先按名称键查登记，有就用回原来的编码；没有才取新号。改名把新名称也登记到同一个编码。
//   · 同一份价目表里编码不重复（唯一索引兜底）：按名称键查到的编码已经被这一份里别的一项用着（比如改过名的旧名又出现了），另取新号，
//     登记改指向新号（source = reassign）。
//   · 存量补号：应用启动时（迁移之后）把还没有编码的条目一次补上，生效中的先编、草稿次之、换下来的最后，每家门店记一条审计。
// 加锁（docs/LOCKING.md「价目表录入」）：调用方已经按价目表的顺序锁好（门店级咨询锁或这份价目表一行）之后，
// 再锁要取号的板块计数行（按板块名升序，FOR UPDATE），最后写登记。计数只在这里锁。

import { PRICE_MOVED_KINDS, PRICE_SHEETS, priceItemCode, priceKindMoved, priceNameKey, type PriceCatalogEntry, type PriceSheet } from '@shared/price-catalog';
import { officialNameKey } from '@shared/tangqi-items';
import type { Sql, Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import { PRICE_MANAGED_SHEETS } from './read';

type Source = 'backfill' | 'import' | 'add';

/** 要不要有编码：门票、夜间票、餐票不在价目表里管，不编 */
const needsCode = (e: PriceCatalogEntry) => !e.itemCode && !priceKindMoved(e.kind);

/**
 * 给还没有编码的条目配上编码（返回新的数组，原来有编码的原样）。
 * used：这份价目表里已经用着的编码（单条新增时传这一份现有条目的；新导入的一份传空，这一批里已有编码的会自动算进去）。
 */
export async function assignItemCodes(
  tx: Tx,
  entries: PriceCatalogEntry[],
  opts: { storeId: number; staffId: number | null; source: Source; used?: Iterable<string> },
): Promise<{ entries: PriceCatalogEntry[]; created: string[] }> {
  const used = new Set<string>(opts.used ?? []);
  for (const e of entries) if (e.itemCode) used.add(e.itemCode);
  const todo = entries.map((e, i) => ({ e, i })).filter(({ e }) => needsCode(e));
  if (todo.length === 0) return { entries, created: [] };
  const keys = [...new Set(todo.map(({ e }) => priceNameKey(e)))];
  const registered = new Map(
    (
      await tx<{ entryKey: string; itemCode: string }[]>`
      SELECT entry_key, item_code FROM price_item_codes WHERE store_id = ${opts.storeId} AND entry_key IN ${tx(keys)}`
    ).map((r) => [r.entryKey, r.itemCode]),
  );
  const out = [...entries];
  const fresh: { i: number; key: string; sheet: PriceSheet; reassign: boolean }[] = [];
  const renamedRows: { store_id: number; entry_key: string; sheet: PriceSheet; item_code: string; source: string; created_by: number | null }[] = [];

  // MC3：按摩及助浴改分类名或换分类再导入时，按去空格项目名称归并拿回原 AMxxxx 编码，绝不重发新 SKU
  const needMassageFallback = todo.some(({ e }) => e.sheet === 'massage' && (!registered.has(priceNameKey(e)) || used.has(registered.get(priceNameKey(e))!)));
  const massageByName = new Map<string, Set<string>>();
  const batchMassageNameCount = new Map<string, number>();
  if (needMassageFallback) {
    for (const e of entries) {
      if (e.sheet === 'massage' && e.active) {
        const nk = officialNameKey(e.name);
        batchMassageNameCount.set(nk, (batchMassageNameCount.get(nk) ?? 0) + 1);
      }
    }
    const massageCodes = await tx<{ entryKey: string; itemCode: string }[]>`
      SELECT entry_key, item_code FROM price_item_codes WHERE store_id = ${opts.storeId} AND sheet = 'massage'`;
    for (const r of massageCodes) {
      const namePart = r.entryKey.split('|').slice(3).join('|');
      if (!namePart) continue;
      const nk = officialNameKey(namePart);
      const set = massageByName.get(nk) ?? massageByName.set(nk, new Set()).get(nk)!;
      set.add(r.itemCode);
    }
  }

  for (const { e, i } of todo) {
    const key = priceNameKey(e);
    const code = registered.get(key);
    if (code && !used.has(code)) {
      out[i] = { ...e, itemCode: code };
      used.add(code);
      continue;
    }
    if (e.sheet === 'massage') {
      const nk = officialNameKey(e.name);
      const candidates = batchMassageNameCount.get(nk) === 1 ? massageByName.get(nk) : undefined;
      if (candidates && candidates.size === 1) {
        const [reused] = candidates;
        if (reused && !used.has(reused)) {
          out[i] = { ...e, itemCode: reused };
          used.add(reused);
          const at = renamedRows.findIndex((r) => r.entry_key === key);
          const r = { store_id: opts.storeId, entry_key: key, sheet: 'massage' as const, item_code: reused, source: 'rename', created_by: opts.staffId };
          if (at >= 0) renamedRows[at] = r;
          else renamedRows.push(r);
          continue;
        }
      }
    }
    fresh.push({ i, key, sheet: e.sheet, reassign: !!code });
  }
  const created: string[] = [];
  if (fresh.length) {
    // 取号：按板块名升序锁计数行（几个事务同时取号不会互相等成环）
    const sheets = [...new Set(fresh.map((f) => f.sheet))].sort();
    const counters = new Map(
      (
        await tx<{ sheet: PriceSheet; lastNo: number }[]>`
        SELECT sheet, last_no FROM price_item_code_counters WHERE sheet IN ${tx(sheets)} ORDER BY sheet FOR UPDATE`
      ).map((r) => [r.sheet, Number(r.lastNo)]),
    );
    const rows: { store_id: number; entry_key: string; sheet: PriceSheet; item_code: string; source: string; created_by: number | null }[] = [...renamedRows];
    for (const f of fresh) {
      const next = (counters.get(f.sheet) ?? 0) + 1;
      counters.set(f.sheet, next);
      const code = priceItemCode(f.sheet, next);
      out[f.i] = { ...out[f.i]!, itemCode: code };
      used.add(code);
      created.push(code);
      // 同一批里同一个名称键只登记最后一次（ON CONFLICT 一条语句里不能改同一行两次）
      const at = rows.findIndex((r) => r.entry_key === f.key);
      const row = { store_id: opts.storeId, entry_key: f.key, sheet: f.sheet, item_code: code, source: f.reassign ? 'reassign' : opts.source, created_by: opts.staffId };
      if (at >= 0) rows[at] = row;
      else rows.push(row);
    }
    for (const sheet of sheets) await tx`UPDATE price_item_code_counters SET last_no = ${counters.get(sheet)!} WHERE sheet = ${sheet}`;
    await tx`
      INSERT INTO price_item_codes ${tx(rows as never[])}
      ON CONFLICT (store_id, entry_key) DO UPDATE SET item_code = EXCLUDED.item_code, source = EXCLUDED.source, created_by = EXCLUDED.created_by, updated_at = now()`;
  } else if (renamedRows.length) {
    await tx`
      INSERT INTO price_item_codes ${tx(renamedRows as never[])}
      ON CONFLICT (store_id, entry_key) DO UPDATE SET item_code = EXCLUDED.item_code, source = EXCLUDED.source, created_by = EXCLUDED.created_by, updated_at = now()`;
  }
  return { entries: out, created };
}

/** 这份价目表里用着的编码（单条新增前查重用；调用方已锁住这份价目表） */
export async function usedItemCodes(tx: Tx, setId: number): Promise<string[]> {
  const rows = await tx<{ itemCode: string }[]>`SELECT item_code FROM price_catalog_entries WHERE set_id = ${setId} AND item_code IS NOT NULL`;
  return rows.map((r) => r.itemCode);
}

/** 改了名称 / 板块 / 分类（名称键变了）：新名称也登记到这一项的编码，以后按新名称导入拿回同一个编码 */
export async function registerRenamedItemCode(tx: Tx, storeId: number, after: PriceCatalogEntry, staffId: number): Promise<void> {
  if (!after.itemCode) return;
  await tx`
    INSERT INTO price_item_codes (store_id, entry_key, sheet, item_code, source, created_by)
    VALUES (${storeId}, ${priceNameKey(after)}, ${after.sheet}, ${after.itemCode}, 'rename', ${staffId})
    ON CONFLICT (store_id, entry_key) DO UPDATE SET item_code = EXCLUDED.item_code, source = 'rename', created_by = EXCLUDED.created_by, updated_at = now()`;
}

const SET_ORDER = { active: 0, draft: 1, retired: 2 } as const;

/**
 * 存量补号（应用启动时，迁移之后；做过的不再做）：还没有编码的条目一次补上（以前导进来的零点菜品 3c 起不在价目表里管，不补）。每家门店一个事务，先取这家门店价目表的咨询锁
 * （与导入、切换、回滚同一把），生效中的先编、草稿次之、换下来的按换下来的先后，每份里按表、排序编；记一条审计（经办人为空）。
 * 返回补了几项
 */
export async function backfillPriceItemCodes(sql: Sql, log: (msg: string) => void = () => {}): Promise<number> {
  const stores = await sql<{ storeId: number }[]>`
    SELECT DISTINCT s.store_id FROM price_catalog_entries e JOIN price_catalog_sets s ON s.id = e.set_id
    WHERE e.item_code IS NULL AND e.kind <> ALL(${[...PRICE_MOVED_KINDS]}::text[]) AND ${sql.unsafe(PRICE_MANAGED_SHEETS)} ORDER BY s.store_id`;
  let total = 0;
  for (const { storeId } of stores) {
    const n = await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`price_catalog:${storeId}`}, 0))`;
      const sets = await tx<{ id: number; status: keyof typeof SET_ORDER }[]>`
        SELECT id, status FROM price_catalog_sets WHERE store_id = ${storeId} ORDER BY retired_at DESC NULLS LAST, id DESC`;
      sets.sort((a, b) => SET_ORDER[a.status] - SET_ORDER[b.status]);
      const created: string[] = [];
      for (const s of sets) {
        const rows = await tx<{ id: number; sheet: PriceSheet; kind: PriceCatalogEntry['kind']; section: string; category: string; name: string; itemCode: string | null }[]>`
          SELECT id, sheet, kind, section, category, name, item_code FROM price_catalog_entries
          WHERE set_id = ${s.id} AND ${tx.unsafe(PRICE_MANAGED_SHEETS)} ORDER BY array_position(${[...PRICE_SHEETS]}::text[], sheet), sort_order, id`;
        const entries = rows.map((r) => ({ ...r, id: Number(r.id) }) as unknown as PriceCatalogEntry);
        if (!entries.some(needsCode)) continue;
        const r = await assignItemCodes(tx, entries, { storeId, staffId: null, source: 'backfill' });
        const changed = r.entries.filter((e, i) => e.itemCode && e.itemCode !== rows[i]!.itemCode);
        if (changed.length === 0) continue;
        await tx`
          UPDATE price_catalog_entries e SET item_code = v.code
          FROM unnest(${changed.map((e) => e.id!)}::bigint[], ${changed.map((e) => e.itemCode!)}::text[]) AS v(id, code)
          WHERE e.id = v.id AND e.item_code IS NULL`;
        created.push(...changed.map((e) => e.itemCode!));
      }
      if (created.length === 0) return 0;
      await writeAudit(tx, {
        storeId,
        staffId: null,
        action: 'price_catalog',
        targetType: 'price_item_codes',
        detail: { action: 'item_codes_backfill', label: `价目表存量补项目编码 ${created.length} 项`, count: created.length, first: created.slice(0, 20) },
      });
      return created.length;
    });
    if (n > 0) log(`价目表项目编码：门店 ${storeId} 存量补号 ${n} 项`);
    total += n;
  }
  return total;
}
