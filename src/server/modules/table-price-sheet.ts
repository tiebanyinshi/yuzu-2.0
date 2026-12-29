// 《台位与价格》导出、台位总览与导入时的收费核对（店主 2026-12-15 FJ25、2026-12-16 FJ49，docs/ROOM_BILLING_1215.md 第 10 节 2g；读法在 @shared/table-price-sheet）：
//   · 导出 GET /api/admin/table-prices/sheet、「房间 → 台位」的总览 GET /api/admin/table-prices：每种台位（开单即占用规则里的台位业态）
//     一个消费分区一行，台位号是台账里在用的这种台位（不归房型的），收费照开单即占用的计费（台位原来的算法，FJ49）；
//   · 导入走空间台账导入同一个入口（space-import.ts 按表头认出是这张），建台位、分区、设成台位
//     （space-device-import.ts：操作编号 → 规则设置的锁 → 台账咨询锁 → 房型咨询锁 → 要改的空间 id 升序 FOR UPDATE），
//     收费在同一个事务里、规则设置的锁之内照这里算好的写进开单即占用的规则（planTableFees 在锁里再算一遍）；
//   · 价目表「娱乐价格」同名那一行在价目表切换生效时还会把计费对回价目表（TZ12），照表改得跟价目表不一样的，预览里写明（第 3 批起台位的价只在这里改）。

import type { FastifyInstance } from 'fastify';
import { defaultTier, tierPrice } from '@shared/catalog';
import { can } from '@shared/permissions';
import {
  TABLE_FEE_MODE_LABELS,
  TABLE_PRICE_COLUMNS,
  TABLE_PRICE_FILE,
  TABLE_PRICE_SHEET,
  TABLE_PRICE_WIDTHS,
  tableCodesText,
  tableFeeText,
  type TableFee,
  type TableFeeLine,
  type TableFeePreview,
  type TablePriceType,
} from '@shared/table-price-sheet';
import { DEFAULT_USAGE_MIN_MINUTES, DEFAULT_USAGE_STEP_MINUTES, DINING_CATEGORY_RE, type UsagePricing, type UsageRules } from '@shared/usages';
import type { Db } from '../db';
import { guardAny } from '../auth/guard';
import type { Actor, Deps } from '../lib/context';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { writeXlsx } from '../spreadsheets/run';
import { xlsxReply } from '../lib/xlsx-reply';
import { leisurePlan } from './leisure';
import { loadPricedItems } from './pricing';
import { loadFloorsZones, resolveArea } from './space-import-zones';
import { loadUsageRules } from './usages';

interface ItemInfo {
  id: number;
  name: string;
  category: string;
  active: boolean;
  technicianRequired: boolean;
  /** 默认档的价（分）；没有为 null */
  price: number | null;
}

async function itemsById(db: Db, ids: readonly number[]): Promise<Map<number, ItemInfo>> {
  const items = await loadPricedItems(db, [...ids]);
  return new Map(
    [...items.values()].map((i) => {
      const tier = defaultTier(i.prices);
      return [Number(i.id), { id: Number(i.id), name: i.name, category: i.category, active: i.active, technicianRequired: i.technicianRequired, price: tier ? tierPrice(i.prices, tier) : null }];
    }),
  );
}

/** 开单即占用的计费 → 台位的收费（价格以手填的为准，没手填按房费项目的价；项目没有价的为 null，导出时那两列空着、导回不动） */
export function feeOfPricing(p: UsagePricing, itemPrice: number | null): TableFee | null {
  // 台位套餐（3d-4）：只卖套餐的只看几档；满额转的跟在按时长、按小时后面
  const packages = p.packages?.length ? p.packages : null;
  if (packages && p.packageOnly) return { mode: 'package', packages };
  const price = p.hourPrice ?? itemPrice;
  if (price === null) return null;
  const auto = packages ? { packages } : {};
  return p.extraPrice != null
    ? { mode: 'block', price, minMinutes: p.minMinutes, stepMinutes: p.stepMinutes, extraPrice: p.extraPrice, ...auto }
    : { mode: 'hourly', price, minMinutes: p.minMinutes, stepMinutes: p.stepMinutes, ...auto };
}

/** 预览里一种台位的收费写成一句：「39/2H，加钟/19.9 · 记到「台球」· 开台费「台球开台」」，没设的「不收」 */
function pricingSummary(p: UsagePricing | null, items: Map<number, ItemInfo>): string {
  if (!p) return TABLE_FEE_MODE_LABELS.none;
  const item = items.get(p.feeItemId);
  const fee = feeOfPricing(p, item?.price ?? null);
  const open = p.openFeeItemId !== null ? items.get(p.openFeeItemId) : undefined;
  return [fee ? tableFeeText(fee) : '价格不明（收费项目没有价）', `记到「${item?.name ?? `#${p.feeItemId}`}」`, open ? `开台费「${open.name}」` : ''].filter(Boolean).join(' · ');
}

// ───────────────────────── 总览与导出 ─────────────────────────

export async function tablePriceTypes(db: Db): Promise<TablePriceType[]> {
  const rules = await loadUsageRules(db);
  const types = rules.leisureTypes ?? [];
  if (types.length === 0) return [];
  const { floors, zones } = await loadFloorsZones(db);
  const spaces = await db<{ code: string; businessType: string; floorId: number; zoneId: number | null }[]>`
    SELECT code, business_type, floor_id, zone_id FROM spaces
    WHERE store_id = ${currentStoreId()} AND active AND deleted_at IS NULL AND room_category_id IS NULL AND business_type IN ${db(types)}
    ORDER BY code`;
  // 消费分区：区域名在几层都唯一的写区域，不然写楼层（再导回认得回同一处）
  const areaOf = (s: { floorId: number; zoneId: number | null }) => {
    const floor = floors.find((f) => f.id === Number(s.floorId));
    const zone = s.zoneId === null ? undefined : zones.find((z0) => z0.id === Number(s.zoneId));
    if (zone) {
      const r = resolveArea(zone.name, floors, zones);
      if (!('error' in r) && r.zone?.id === zone.id) return zone.name;
    }
    return floor?.name ?? '';
  };
  const ids = Object.values(rules.pricing).flatMap((p) => [p.feeItemId, ...(p.openFeeItemId ? [p.openFeeItemId] : [])]);
  const items = await itemsById(db, ids);
  return types.map((type) => {
    const mine = spaces.filter((s) => s.businessType === type);
    const byArea = new Map<string, string[]>();
    for (const s of mine) {
      const a = areaOf(s);
      byArea.set(a, [...(byArea.get(a) ?? []), s.code]);
    }
    const p = rules.pricing[type] ?? null;
    const item = p ? items.get(p.feeItemId) : undefined;
    const fee = p ? (feeOfPricing(p, item?.price ?? null) ?? undefined) : null;
    const open = p?.openFeeItemId ? items.get(p.openFeeItemId) : undefined;
    return {
      type,
      count: mine.length,
      lines: [...byArea].map(([area, codes]) => ({ area, codes })),
      fee,
      item: item?.name ?? null,
      openItem: open?.name ?? null,
      text: pricingSummary(p, items),
    };
  });
}

/** 一种台位的导出行：收费写在第一行，其余几行空着（导回时一种台位的收费写在一行） */
export function tablePriceCells(t: TablePriceType): string[][] {
  return t.lines.map((l, i) => {
    if (i > 0) return [t.type, l.area, tableCodesText(l.codes), '', '', '', ''];
    const mode = t.fee === null ? TABLE_FEE_MODE_LABELS.none : t.fee ? TABLE_FEE_MODE_LABELS[t.fee.mode] : '';
    const std = t.fee ? tableFeeText(t.fee) : '';
    const priced = t.fee !== null;
    return [t.type, l.area, tableCodesText(l.codes), mode, std, priced ? (t.item ?? '') : '', priced ? (t.openItem ?? '不收') : ''];
  });
}

export async function tablePriceExport(db: Db): Promise<Buffer> {
  const rows = (await tablePriceTypes(db)).flatMap(tablePriceCells);
  return writeXlsx({ name: TABLE_PRICE_SHEET, columns: TABLE_PRICE_COLUMNS.map((header, i) => ({ header, width: TABLE_PRICE_WIDTHS[i] })), rows });
}

// ───────────────────────── 导入：收费 ─────────────────────────

export interface TableFeeChange extends TableFeePreview {
  /** 写进开单即占用规则的计费；null 是去掉（不收） */
  next: UsagePricing | null;
}

export interface TableFeePlan {
  changes: TableFeeChange[];
  issues: { row: number; message: string }[];
  notices: string[];
}

const nameKey = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

/** 两份计费一样不一样（undefined 与 null 当一样） */
const samePricing = (a: UsagePricing | null, b: UsagePricing | null): boolean =>
  a === null || b === null
    ? a === b
    : a.feeItemId === b.feeItemId &&
      a.minMinutes === b.minMinutes &&
      a.stepMinutes === b.stepMinutes &&
      (a.openFeeItemId ?? null) === (b.openFeeItemId ?? null) &&
      (a.extraPrice ?? null) === (b.extraPrice ?? null) &&
      (a.hourPrice ?? null) === (b.hourPrice ?? null) &&
      JSON.stringify(a.packages ?? []) === JSON.stringify(b.packages ?? []) &&
      !!a.packageOnly === !!b.packageOnly;

/**
 * 表里写了收费、收费项目或开台费的几种台位 → 写进开单即占用规则的计费（预览与导入共用；导入时在规则设置的锁里算）。
 * 收费项目空着：用原来的，没有原来的用价目表「娱乐价格」同名那一行对接的收银项目；价格以收费标准为准（与项目的价一样、原来也没手填的不手填）。
 * 改计费要「系统设置」权限（与后台开单即占用的规则一样）
 */
export async function planTableFees(db: Db, fees: readonly TableFeeLine[], rules: UsageRules, actor: Actor): Promise<TableFeePlan> {
  const out: TableFeePlan = { changes: [], issues: [], notices: [] };
  if (fees.length === 0) return out;
  const names = [...new Set(fees.flatMap((f) => [f.item, f.openItem]).filter((x): x is string => !!x))];
  const byName = new Map<string, { id: number }[]>();
  if (names.length) {
    const rows = await db<{ id: number; name: string }[]>`SELECT id, name FROM service_items WHERE active ORDER BY id`;
    for (const r of rows) {
      const k = nameKey(r.name);
      if (names.some((n) => nameKey(n) === k)) byName.set(k, [...(byName.get(k) ?? []), { id: Number(r.id) }]);
    }
  }
  const catalog = await leisurePlan(db);
  const catalogOf = new Map(catalog.rows.map((r) => [r.name, r]));
  const curIds = fees.flatMap((f) => {
    const p = rules.pricing[f.type];
    return p ? [p.feeItemId, ...(p.openFeeItemId ? [p.openFeeItemId] : [])] : [];
  });
  const catIds = fees.flatMap((f) => (catalogOf.get(f.type)?.itemId ? [catalogOf.get(f.type)!.itemId!] : []));
  const items = await itemsById(db, [...curIds, ...catIds, ...[...byName.values()].flat().map((x) => x.id)]);
  const mayWrite = can(actor, 'settings.manage');
  for (const f of fees) {
    const problems: string[] = [];
    const cur = rules.pricing[f.type] ?? null;
    /** 按名字找在用的收银项目，核对能不能当台费（与后台开单即占用的计费同一条） */
    const pick = (name: string, what: string): ItemInfo | null => {
      const hits = byName.get(nameKey(name)) ?? [];
      if (hits.length === 0) {
        problems.push(`${what}「${name}」不是在用的收银项目：写「消费项目」里的名字`);
        return null;
      }
      if (hits.length > 1) {
        problems.push(`${what}「${name}」在消费项目里有 ${hits.length} 个同名的：先改名分开`);
        return null;
      }
      const item = items.get(hits[0]!.id)!;
      if (item.technicianRequired) problems.push(`${what}「${item.name}」是技师项目，不能当台费`);
      else if (DINING_CATEGORY_RE.test(item.category)) problems.push(`${what}「${item.name}」是${item.category}的项目，不能当台费`);
      return item;
    };
    let next: UsagePricing | null;
    if (f.fee === null) next = null;
    else {
      const was = cur ? items.get(cur.feeItemId) : undefined;
      const catalogItem = catalogOf.get(f.type)?.itemId ? items.get(catalogOf.get(f.type)!.itemId!) : undefined;
      const item = f.item !== undefined ? pick(f.item, '收费项目') : (was ?? (catalogItem?.active ? catalogItem : undefined) ?? null);
      if (f.item === undefined && !item) problems.push(`「${f.type}」要写收费项目：记到哪个收银项目（定营业额的部门）`);
      const openId = f.openItem === undefined ? (cur?.openFeeItemId ?? null) : f.openItem === null ? null : (pick(f.openItem, '开台费')?.id ?? null);
      if (item && openId === item.id) problems.push('计时项目不能再收开台费，请在开台费列填「不收」或独立的开台项目');
      if (f.fee === undefined && !cur) problems.push(`「${f.type}」还没有收费：先写收费方式、收费标准`);
      if (problems.length || !item) {
        out.issues.push(...problems.map((message) => ({ row: f.row, message })));
        continue;
      }
      // 价格以收费标准为准：没写收费标准的（只换了项目）照原来实际收的价
      const curFee = cur ? feeOfPricing(cur, was?.price ?? null) : null;
      const fee = f.fee ?? curFee;
      if (!fee) {
        out.issues.push({ row: f.row, message: `「${f.type}」原来的收费项目没有价，算不出原来收多少：把收费方式、收费标准也写上` });
        continue;
      }
      if (fee.mode === 'package') {
        // 只卖套餐（3d-4）：按几档收；时长那几项照原来的留着（不用来算钱，改回按时长时收费标准照样要写全）
        next = {
          feeItemId: item.id,
          minMinutes: cur?.minMinutes ?? DEFAULT_USAGE_MIN_MINUTES,
          stepMinutes: cur?.stepMinutes ?? DEFAULT_USAGE_STEP_MINUTES,
          openFeeItemId: openId,
          ...(cur?.extraPrice != null ? { extraPrice: cur.extraPrice } : {}),
          ...(cur?.hourPrice != null ? { hourPrice: cur.hourPrice } : {}),
          packages: fee.packages,
          packageOnly: true,
        };
      } else {
        const keepHand = cur && (cur.hourPrice ?? null) !== null && cur.hourPrice === fee.price;
        const hourPrice = fee.price === item.price && !keepHand ? null : fee.price;
        next = {
          feeItemId: item.id,
          minMinutes: fee.minMinutes,
          stepMinutes: fee.stepMinutes,
          openFeeItemId: openId,
          ...(fee.mode === 'block' ? { extraPrice: fee.extraPrice } : {}),
          ...(hourPrice === null ? {} : { hourPrice }),
          ...(fee.packages?.length ? { packages: fee.packages } : {}),
        };
      }
    }
    if (problems.length) {
      out.issues.push(...problems.map((message) => ({ row: f.row, message })));
      continue;
    }
    const changed = !samePricing(cur, next);
    if (changed && !mayWrite) {
      out.issues.push({ row: f.row, message: `改「${f.type}」的收费要「系统设置」权限（改的是开单即占用的规则），请店长来导` });
      continue;
    }
    out.changes.push({ row: f.row, type: f.type, before: pricingSummary(cur, items), after: pricingSummary(next, items), changed, next });
  }
  return out;
}

export function registerTablePriceRoutes(app: FastifyInstance, deps: Deps) {
  const admin = guardAny('settings.manage', 'catalog.manage');
  app.get('/api/admin/table-prices', { preHandler: admin }, async () => ({ types: await tablePriceTypes(deps.sql) }));
  app.get('/api/admin/table-prices/sheet', { preHandler: admin }, async (req, reply) => {
    const file = await tablePriceExport(deps.sql);
    await auditOp(deps.sql, req, { action: 'export', targetType: 'table_price_sheet' });
    return xlsxReply(reply, TABLE_PRICE_FILE, file);
  });
}
