// 商品库：把散在各张表里的「能卖、能记到账单上的东西」读成一样的形状（docs/PRODUCT_LIBRARY.md 第 3 节）。只读、不加锁。
//   消费项目（含菜品、康美、零售）· 门票与餐段 · 价目表里不落成消费项目的条目（服务费、房型、轰趴房、餐饮包房……）·
//   充值套餐 · 次卡 · 券与签赠 · 管家套餐 · 系统收费（低消补差、赔偿、手动金额……）。
// 价目表已经发了项目编码的带上（priceCode），商品库原样沿用；别的由商品库取号。

import { PRICE_TIER_LABELS, PRICE_TIERS, type ClockKind, type PriceTier } from '@shared/catalog';
import { DEFAULT_CLOCKROOM_RULES, itemClockCategory, type ClockroomRules } from '@shared/clockroom';
import { COUPON_KIND_LABELS, type CouponKind } from '@shared/coupons';
import { PRICE_MODE_LABELS, type PriceMode } from '@shared/dish-price-mode';
import { formatYuan } from '@shared/money';
import { minutesText, PRICE_MOVED_KINDS, priceText, type PriceCatalogEntry } from '@shared/price-catalog';
import { BUILTIN_PRODUCTS, type LibraryProduct, type ProductFacts, type ProductSourceKind } from '@shared/product-library';
import { TECH_TIER_LABELS } from '@shared/technicians';
import { fullPricePlan, ROOM_PRICE_MODE_LABELS, type RoomPricePlanFull } from '@shared/room-price-plan';
import { defaultProductCategory, planText } from '@shared/room-groups';
import type { Db } from '../../db';
import { DEFAULT_STORE_ID, runInStore } from '../../lib/store-context';
import { settingRow } from '../../lib/store-settings';
import { storeLinkedRows } from '../price-catalog';

export interface SourceProduct {
  kind: ProductSourceKind;
  key: string;
  name: string;
  spec: string;
  priceText: string;
  prices: LibraryProduct['prices'];
  /** 钟型：要技师的项目才有（标了的按标的，没标的按时长与单双钟分界）；双钟项目分档编码多出加单钟 -4、-5 */
  clock?: ClockKind | null;
  active: boolean;
  /** 原来的档案已经删掉了（菜品删了以后留一行，标着删除时间） */
  deleted: boolean;
  link: string | null;
  /** 价目表发的项目编码（有就沿用）；门票、餐段还没补上号的为空（同步时补） */
  priceCode: string | null;
  /** 门票、餐段的编码登记键（ticket:12、meal:breakfast）：还没编码时按它补号 */
  linkedKey?: string;
  facts: ProductFacts;
}

export const sourceId = (kind: string, key: string): string => `${kind}:${key}`;
const join = (parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join(' · ');
/** 名称快照放得下的长度（product_skus.name 的约束） */
const NAME_MAX = 80;
export const snapshotName = (name: string): string => name.trim().slice(0, NAME_MAX) || '（没有名称）';

interface ItemRow {
  id: number;
  name: string;
  category: string;
  price: number;
  active: boolean;
  durationMinutes: number | null;
  clockKind: ClockKind | null;
  technicianRequired: boolean;
  stationId: number | null;
  diningOutlet: string | null;
  diningGroup: string;
  dishDeletedAt: string | null;
  catalogKey: string | null;
  catalogManaged: boolean;
  catalogCategoryCode: string | null;
  catalogCode: string | null;
  priceMode: PriceMode;
  tiers: { tier: PriceTier; price: number }[];
}

function itemSource(r: ItemRow, priceCode: string | null, clockRules: Pick<ClockroomRules, 'defaultMinutes' | 'singleClockMaxMinutes'>): SourceProduct {
  const dish = r.stationId !== null && !r.technicianRequired;
  const labels = r.technicianRequired ? TECH_TIER_LABELS : PRICE_TIER_LABELS;
  const tiers = [...r.tiers].sort((a, b) => PRICE_TIERS.indexOf(a.tier) - PRICE_TIERS.indexOf(b.tier));
  const prices = tiers.length > 0 ? tiers.map((t) => ({ tier: t.tier, label: labels[t.tier], cents: Number(t.price) })) : [{ tier: 'standard', label: '售价', cents: Number(r.price) }];
  const text =
    r.priceMode === 'open'
      ? PRICE_MODE_LABELS.open
      : prices.length > 1
        ? prices.map((p) => `${p.label} ${formatYuan(p.cents)}`).join(' / ')
        : `${formatYuan(prices[0]!.cents)}${r.priceMode === 'weight' ? ' / 斤' : ''}`;
  return {
    kind: 'service_item',
    key: String(r.id),
    name: r.name,
    spec: join([r.category, r.durationMinutes ? `${r.durationMinutes} 分钟` : '', r.catalogCode ? `原编号 ${r.catalogCode}` : '', r.priceMode === 'weight' ? PRICE_MODE_LABELS.weight : '']),
    priceText: text,
    prices: r.priceMode === 'open' ? [] : prices,
    // 单双钟与加钟同一个判断（itemClockCategory）：没填时长的按「一钟多少分钟」
    clock: r.technicianRequired ? itemClockCategory(r.durationMinutes ?? clockRules.defaultMinutes, clockRules.singleClockMaxMinutes, r.clockKind) : null,
    active: r.active && r.dishDeletedAt === null,
    deleted: r.dishDeletedAt !== null,
    link: dish ? '/admin/dining/dishes' : r.catalogManaged ? '/admin/catalog/full' : '/admin/catalog/items',
    priceCode,
    facts: {
      kind: 'service_item',
      category: r.category,
      catalogCategoryCode: r.catalogCategoryCode,
      technicianRequired: r.technicianRequired,
      dish,
      diningOutlet: r.diningOutlet,
      diningGroup: r.diningGroup,
    },
  };
}

type EntryRow = Pick<PriceCatalogEntry, 'sheet' | 'kind' | 'section' | 'category' | 'name' | 'priceMode' | 'priceCents' | 'price2Cents' | 'rateBp' | 'unit' | 'durationMinutes' | 'active'> & {
  itemCode: string;
};

function entrySource(e: EntryRow): SourceProduct {
  const num = (v: number | null) => (v === null ? null : Number(v));
  const price = { priceMode: e.priceMode, priceCents: num(e.priceCents), price2Cents: num(e.price2Cents), rateBp: num(e.rateBp) };
  const prices: LibraryProduct['prices'] = [];
  if (price.priceMode !== 'rate' && price.priceMode !== 'none' && price.priceCents !== null) {
    const dual = price.priceMode === 'dual' && price.price2Cents !== null;
    prices.push({ tier: dual ? 'professional' : 'standard', label: dual ? '专业' : '售价', cents: price.priceCents });
    if (dual) prices.push({ tier: 'premium', label: '资深', cents: price.price2Cents! });
  }
  return {
    kind: 'price_entry',
    key: e.itemCode,
    name: e.name,
    spec: join([e.category || e.section, minutesText(num(e.durationMinutes)), e.unit ? `按${e.unit}` : '']),
    priceText: priceText(price, formatYuan),
    prices,
    active: e.active,
    deleted: false,
    link: '/admin/catalog/full',
    priceCode: e.itemCode,
    facts: { kind: 'price_entry', priceKind: e.kind, priceSheet: e.sheet },
  };
}

/**
 * 现在所有来源里的商品。一个价目表编码只给一样东西：几个消费项目对到同一条价目的，编号最小的那个用它，别的另取号；
 * 价目表条目已经落成消费项目的（编码被消费项目用着）不再单列。
 */
export function loadSources(db: Db): Promise<SourceProduct[]> {
  // 商品全公司一套：不管这次请求在哪家店，餐段、门票都按本店的读（编码登记在本店名下）
  return runInStore(DEFAULT_STORE_ID, () => readSources(db));
}

async function readSources(db: Db): Promise<SourceProduct[]> {
  const out: SourceProduct[] = [];
  const claimed = new Set<string>();

  // 价目表的编码登记：名称键 → 编码（几家店都登记了的认编号小的那家，本店是 1）
  const registered = new Map<string, string>();
  for (const r of await db<{ entryKey: string; itemCode: string }[]>`SELECT entry_key, item_code FROM price_item_codes ORDER BY store_id DESC, id DESC`) registered.set(r.entryKey, r.itemCode);

  // 钟房规则（单双钟分界、一钟多少分钟）：与加钟入账读的是同一行设置（clockroom.ts loadClockroomRules）
  const clockRules: ClockroomRules = { ...DEFAULT_CLOCKROOM_RULES, ...(await settingRow<Partial<ClockroomRules>>(db, 'clockroom_rules'))?.value };
  const items = await db<ItemRow[]>`
    SELECT i.id, i.name, i.category, i.price, i.active, i.duration_minutes, i.clock_kind, i.technician_required, i.station_id, i.dining_outlet, i.dining_group,
      i.dish_deleted_at, i.catalog_key, i.catalog_managed, i.catalog_category_code, i.catalog_code, i.price_mode,
      COALESCE((SELECT json_agg(json_build_object('tier', p.tier, 'price', p.price)) FROM service_item_prices p WHERE p.item_id = i.id), '[]'::json) AS tiers
    FROM service_items i ORDER BY (i.dish_deleted_at IS NULL) DESC, i.active DESC, i.id`;
  for (const r of items) {
    const code = r.catalogKey ? (registered.get(r.catalogKey) ?? null) : null;
    const mine = code !== null && !claimed.has(code) ? code : null;
    if (mine) claimed.add(mine);
    out.push(itemSource({ ...r, id: Number(r.id), stationId: r.stationId === null ? null : Number(r.stationId) }, mine, clockRules));
  }
  out.sort((a, b) => Number(a.key) - Number(b.key));

  for (const r of await storeLinkedRows(db)) {
    const meal = r.kind === 'meal';
    if (r.code) claimed.add(r.code);
    out.push({
      kind: meal ? 'meal_period' : 'ticket_type',
      key: r.key.slice(r.key.indexOf(':') + 1),
      name: r.name,
      spec: join([r.time, r.detail]),
      priceText: r.priceText,
      prices: r.price === null ? [] : [{ tier: 'standard', label: '售价', cents: r.price }],
      active: r.active,
      deleted: false,
      link: r.link,
      priceCode: r.code,
      linkedKey: r.key,
      facts: { kind: meal ? 'meal_period' : 'ticket_type', night: r.kind === 'night' },
    });
  }

  const entries = await db<EntryRow[]>`
    SELECT e.item_code, e.sheet, e.kind, e.section, e.category, e.name, e.price_mode, e.price_cents, e.price2_cents, e.rate_bp, e.unit, e.duration_minutes, e.active
    FROM price_catalog_entries e JOIN price_catalog_sets s ON s.id = e.set_id
    WHERE s.status = 'active' AND e.item_code IS NOT NULL AND e.kind <> ALL(${[...PRICE_MOVED_KINDS]}::text[]) AND e.deleted_at IS NULL
      -- 菜品 SKU 表第 3 批（3c）：价目表不再管菜，零点菜品那几行不再是商品档案；
      -- 2026-12-19：房间价格整合到「CRM 设置 → 房间 → 价格表」，旧 room 条目也不再单独作为 price_entry 来源
      AND e.sheet NOT IN ('dish', 'room')
    ORDER BY s.store_id, e.id`;
  for (const e of entries) {
    if (claimed.has(e.itemCode)) continue;
    claimed.add(e.itemCode);
    out.push(entrySource(e));
  }

  for (const r of await db<{ id: number; name: string; payAmount: number; bonusAmount: number; bonusValidDays: number | null; active: boolean }[]>`
    SELECT id, name, pay_amount, bonus_amount, bonus_valid_days, active FROM recharge_plans ORDER BY id`) {
    const bonus = Number(r.bonusAmount);
    out.push({
      kind: 'recharge_plan',
      key: String(r.id),
      name: r.name,
      spec: join([bonus > 0 ? `送 ${formatYuan(bonus)}` : '', bonus > 0 && r.bonusValidDays ? `赠金 ${r.bonusValidDays} 天有效` : '']),
      priceText: `充 ${formatYuan(Number(r.payAmount))}`,
      prices: [{ tier: 'standard', label: '售价', cents: Number(r.payAmount) }],
      active: r.active,
      deleted: false,
      link: '/admin/catalog/plans',
      priceCode: null,
      facts: { kind: 'recharge_plan' },
    });
  }

  for (const r of await db<{ id: number; name: string; uses: number; price: number; validDays: number | null; active: boolean }[]>`
    SELECT id, name, uses, price, valid_days, active FROM count_card_types ORDER BY id`) {
    out.push({
      kind: 'count_card_type',
      key: String(r.id),
      name: r.name,
      spec: join([`${r.uses} 次`, r.validDays === null ? '长期有效' : `${r.validDays} 天有效`]),
      priceText: formatYuan(Number(r.price)),
      prices: [{ tier: 'standard', label: '售价', cents: Number(r.price) }],
      active: r.active,
      deleted: false,
      link: '/admin/catalog/tickets',
      priceCode: null,
      facts: { kind: 'count_card_type' },
    });
  }

  for (const r of await db<{ id: number; name: string; kind: CouponKind; faceValue: number | null; ratePercent: number | null; threshold: number | null; active: boolean; gift: boolean }[]>`
    SELECT id, name, kind, face_value, rate_percent, threshold, active, gift FROM coupon_templates ORDER BY id`) {
    const value = r.kind === 'cash' && r.faceValue !== null ? `面值 ${formatYuan(Number(r.faceValue))}` : r.kind === 'discount' && r.ratePercent !== null ? `${r.ratePercent / 10} 折` : '—';
    out.push({
      kind: 'coupon_template',
      key: String(r.id),
      name: r.name,
      spec: join([r.gift ? '签赠' : (COUPON_KIND_LABELS[r.kind] ?? r.kind), r.threshold && Number(r.threshold) > 0 ? `满 ${formatYuan(Number(r.threshold))} 可用` : '']),
      priceText: value,
      prices: [],
      active: r.active,
      deleted: false,
      link: r.gift ? '/admin/gifts' : '/admin/coupons',
      priceCode: null,
      facts: { kind: 'coupon_template', couponKind: r.kind, gift: r.gift },
    });
  }

  for (const r of await db<{ id: number; code: string; name: string; perPersonPriceCents: number; dealPriceCents: number | string | null; active: boolean }[]>`
    SELECT id, code, name, per_person_price_cents, deal_price_cents, active FROM group_packages ORDER BY id`) {
    // 店主 2026-12-11（TD1）：清单套餐可以另设每人优惠价，商品库照实列出清单合计与优惠价。
    // 店主 2026-12-13：优惠价是含服务费的一口价，套餐页的「门市价」含服务费；这里各店的服务费比例不一定一样，只写不含服务费的清单合计
    const deal = r.dealPriceCents === null ? null : Number(r.dealPriceCents);
    out.push({
      kind: 'group_package',
      key: String(r.id),
      name: r.name,
      spec: join([r.code ? `原编号 ${r.code}` : '', '按人收']),
      priceText: deal === null ? `${formatYuan(Number(r.perPersonPriceCents))} / 人` : `${formatYuan(deal)} / 人（含服务费的一口价；清单合计 ${formatYuan(Number(r.perPersonPriceCents))}）`,
      // 价目导出仍是一行「每人」门市价（同一档位两行会撞编码）；优惠价写在价格文字里
      prices: [{ tier: 'standard', label: '每人', cents: Number(r.perPersonPriceCents) }],
      active: r.active,
      deleted: false,
      link: '/group-bookings',
      priceCode: null,
      facts: { kind: 'group_package' },
    });
  }

  // 价格表的房型（店主 2026-12-16 JG27，docs/ROOM_PRICE_TABLE.md 第 6.3 节）：一个房型一个编码，起开、套餐档、过夜价都是这个编码的价钱；
  // 具体哪一间不发码；不收钱的（收法「不收」）不进商品库。类目跟组头（没设的照默认）。价目表里同名的旧房型、轰趴房条目已有编码的，
  // 带上它的编码（priceCode）：同步时「对上档案」沿用，旧条目的那一行改挂到房型上（sync.ts 的 repoint），编码不换。删了的房型标「档案已删」、编码留档
  const roomEntries = new Map<string, string>();
  for (const e of await db<{ itemCode: string; name: string }[]>`
    SELECT e.item_code, e.name FROM price_catalog_entries e JOIN price_catalog_sets s ON s.id = e.set_id
    WHERE s.status = 'active' AND e.item_code IS NOT NULL AND e.deleted_at IS NULL AND e.kind IN ('room_type', 'party_room') ORDER BY e.id`) {
    const k = e.name.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
    if (!roomEntries.has(k)) roomEntries.set(k, e.itemCode);
  }
  for (const r of await db<{ id: number; name: string; groupName: string | null; productCategoryCode: string | null; active: boolean; deleted: boolean; plan: RoomPricePlanFull }[]>`
    SELECT c.id, c.name, g.name AS group_name, g.product_category_code, c.active, c.deleted_at IS NOT NULL AS deleted,
           json_build_object('mode', p.price_mode, 'freeMinutes', p.free_minutes, 'hourPrice', p.plan_hour_price, 'startPrice', p.start_price, 'startHours', p.start_hours,
                             'capPrice', p.cap_price, 'capHours', p.cap_hours, 'overnightPrice', p.overnight_price, 'tiers', p.tiers, 'graceMinutes', p.plan_grace_minutes) AS plan
    FROM room_categories c JOIN room_category_fee_plans p ON p.category_id = c.id LEFT JOIN room_groups g ON g.id = c.group_id
    WHERE c.store_id = ${DEFAULT_STORE_ID} AND p.price_mode IS NOT NULL AND p.price_mode <> 'free'
    ORDER BY c.id`) {
    const plan = fullPricePlan(r.plan);
    const linked = roomEntries.get(r.name.normalize('NFKC').replace(/\s+/g, '').toLowerCase()) ?? null;
    out.push({
      kind: 'room_category',
      key: String(r.id),
      name: r.name,
      spec: join([r.groupName, ROOM_PRICE_MODE_LABELS[plan.mode]]),
      priceText: planText(plan),
      prices: [],
      active: r.active,
      deleted: r.deleted,
      link: '/admin/rooms/types',
      // 价目表的编码（对上档案）只在还没被别的商品用着时沿用，sync 里核对
      priceCode: linked,
      facts: { kind: 'room_category', roomCategory: r.productCategoryCode || defaultProductCategory(r.groupName ?? r.name, [plan.mode]) || 'FX-99' },
    });
  }

  for (const b of BUILTIN_PRODUCTS) {
    out.push({
      kind: 'builtin',
      key: b.key,
      name: b.name,
      spec: b.spec,
      priceText: '按规则算',
      prices: [],
      active: true,
      deleted: false,
      link: null,
      priceCode: null,
      facts: { kind: 'builtin', builtinCategory: b.category },
    });
  }
  return out;
}
