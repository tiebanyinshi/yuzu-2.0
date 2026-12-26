// 旧设置换算成房型收费的预览（店主 2026-12-15，docs/ROOM_BILLING_1215.md 第 8 节、FJ47；第 2 批 2c）：
// 照结账时实际用的那一处，逐间读出房间现在怎么收房费——
//   · 开单即占用的房间：价目表「轰趴房」写了房号的几档（「按导入的房间价格」开着时），否则按业态的计费；
//   · 房态中心的房间：价目表「房间价格」（同一个开关开着时），否则房态中心规则里按业态的房费；
//   · 已经在价格表设了收法的房型不换算（店主 2026-12-26）：价只在价格表改，换出来的旧方案也用不上；
//   · 客房：房间挂的客房房型（全天房、钟点房）；
//   · 虫洞位（2d）：入住时挂的虫洞费（「房间 → 规则」里设的项目）。
// 再按房型交给 @shared/room-fee-convert 换。只读、不加锁：店主勾选确认后由 saveFeePlans 在锁里按版本号写。

import { defaultTier, tierPrice } from '@shared/catalog';
import { roomKindOf, type RoomCategoriesAdmin } from '@shared/room-center';
import { isWormholeType, roomFeeRuleOf } from '@shared/room-center-rules';
import { convertOldPrices, type FeeConvertRoom, type FeeConvertPreview, type OldRoomPrice } from '@shared/room-fee-convert';
import type { RoomFeePlan } from '@shared/room-fees';
import { planText } from '@shared/room-groups';
import type { Db } from '../db';
import { loadPricedItems } from './pricing';
import { loadRoomCenterRules } from './room-center-fees';
import { pricePlansByCategory } from './room-fee-plans';
import { legacyRoomMatches } from './room-price';
import { loadUsageRules, pricingOf, usagePricingViews } from './usages';

const planPart = ({ categoryId: _c, version: _v, updatedAt: _u, updatedByName: _n, ...plan }: RoomCategoriesAdmin['feePlans'][number]): RoomFeePlan => plan;

/** 每个在用房型：现在怎么收、换成什么（admin 是后台房型那一份，房间归哪个房型照它） */
export async function feeConvertPreview(db: Db, admin: RoomCategoriesAdmin): Promise<FeeConvertPreview> {
  const rules = await loadRoomCenterRules(db);
  const usage = await loadUsageRules(db);
  const usageViews = await usagePricingViews(db, usage);
  const catalogOn = rules.roomPrice.enabled;
  const grace = rules.roomPrice.graceMinutes;
  const tabled = await pricePlansByCategory(db);
  const spaces = admin.spaces.filter((s) => !s.table && s.categoryId !== null && !tabled.has(s.categoryId));
  const legacy = await legacyRoomMatches(db, catalogOn ? spaces.map((s) => s.spaceId) : []);
  // 按业态的房费记在收银项目上：项目的价就是每小时价
  const ruleItems = await loadPricedItems(db, [...rules.roomFees.flatMap((f) => (f.enabled && f.feeItemId ? [f.feeItemId] : [])), ...(rules.wormhole.feeItemId ? [rules.wormhole.feeItemId] : [])]);
  const wormholeOld = (): OldRoomPrice => {
    if (!rules.wormhole.feeItemId) return { kind: 'none' };
    const item = ruleItems.get(rules.wormhole.feeItemId);
    const tier = item?.active ? defaultTier(item.prices) : null;
    const price = item && tier ? tierPrice(item.prices, tier) : null;
    return item && price !== null ? { kind: 'wormhole', itemName: item.name, price } : { kind: 'broken', reason: '虫洞费的项目已停用或没有价格，旧设置换不出来' };
  };
  const ruleOld = (businessType: string): OldRoomPrice => {
    const rule = roomFeeRuleOf(rules, businessType);
    if (!rule) return { kind: 'none' };
    const item = ruleItems.get(rule.feeItemId!);
    const tier = item?.active ? defaultTier(item.prices) : null;
    const price = item && tier ? tierPrice(item.prices, tier) : null;
    if (!item || price === null) return { kind: 'broken', reason: `按业态「${businessType}」的房费项目已停用或没有价格，旧设置换不出来` };
    return { kind: 'rule', businessType, itemName: item.name, hourPrice: price, minMinutes: rule.minMinutes, stepMinutes: rule.stepMinutes, capCents: rule.capCents };
  };
  const usageOld = (businessType: string): OldRoomPrice => {
    const view = usageViews.get(businessType);
    // 第 3 批 3d-4：台位套餐（满额转、只卖套餐）这里换不过去，换了会丢套餐、改了收的钱：照原样标出来，请到房型收费里手工设
    if (view?.packages?.length || view?.packageOnly) return { kind: 'broken', reason: `开单即占用「${businessType}」设了套餐，旧设置换算不带套餐，请在房型收费里照着设` };
    if (view) {
      return {
        kind: 'usage',
        businessType,
        itemName: view.itemName,
        hourPrice: view.hourPrice,
        minMinutes: view.minMinutes,
        stepMinutes: view.stepMinutes,
        extraPrice: view.extraPrice ?? null,
        openFee: view.openFee,
      };
    }
    return pricingOf(usage, businessType) ? { kind: 'broken', reason: `开单即占用「${businessType}」的房费项目已停用或没有价格，旧设置换不出来` } : { kind: 'none' };
  };
  const roomsOf = new Map<number, FeeConvertRoom[]>();
  const add = (categoryId: number, room: FeeConvertRoom) => roomsOf.set(categoryId, [...(roomsOf.get(categoryId) ?? []), room]);
  for (const s of spaces) {
    let old: OldRoomPrice;
    if (isWormholeType(rules, s.businessType)) {
      old = wormholeOld();
    } else if (roomKindOf(s.businessType, usage.businessTypes) === 'party') {
      const p = legacy.party.get(s.spaceId);
      old = p ? { kind: 'party', name: p.name, tiers: p.tiers, graceMinutes: grace } : usageOld(s.businessType);
    } else {
      const p = legacy.service.get(s.spaceId)?.price;
      old = p
        ? {
            kind: 'catalog',
            name: p.name,
            priceCents: p.priceCents,
            durationMinutes: p.durationMinutes,
            extraPriceCents: p.extraPriceCents,
            extraMinutes: p.extraMinutes,
            capCents: p.capCents,
            graceMinutes: grace,
          }
        : ruleOld(s.businessType);
    }
    add(s.categoryId!, { code: s.code, old });
  }
  // 客房不在 admin.spaces 里：按 admin.hotel 归房型（第 2 批 2e：按房号直接指定的、选了这间客房房型的、管「客房」业态的依次找，与房态页同一条）；
  // 旧价读这间挂的客房房型（入住按它收）
  const notes: string[] = [];
  const hotelRooms = admin.hotel.rooms;
  if (hotelRooms.length) {
    const types = await db<{ id: number; name: string; kind: 'daily' | 'hourly'; price: number; blockMinutes: number | null }[]>`
      SELECT id, name, kind, price, block_minutes FROM room_types WHERE id IN ${db([...new Set(hotelRooms.map((r) => r.typeId))])}`;
    const typeOf = new Map(types.map((t) => [Number(t.id), t]));
    const lost: string[] = [];
    for (const r of hotelRooms) {
      const t = typeOf.get(r.typeId);
      if (r.categoryId === null || !t) {
        lost.push(r.roomNo);
        continue;
      }
      add(r.categoryId, {
        code: r.roomNo,
        old: { kind: 'hotel', typeName: t.name, daily: t.kind === 'daily', price: Number(t.price), blockMinutes: t.blockMinutes === null ? null : Number(t.blockMinutes) },
      });
    }
    if (lost.length) notes.push(`客房 ${lost.join('、')} 没归到在用的客房房型，这次不算进去`);
  }
  const plans = new Map(admin.feePlans.map((p) => [p.categoryId, p]));
  const rows = admin.categories
    .filter((c) => c.active)
    .map((c) => {
      const view = plans.get(c.id) ?? null;
      const current = view ? planPart(view) : null;
      const price = tabled.get(c.id);
      if (price) {
        const result = { status: 'none' as const, plan: null, olds: [], notes: [`已经在价格表设了收法（${planText(price.plan)}），不用从旧设置换算`] };
        return { categoryId: c.id, name: c.name, source: c.source, version: view?.version ?? null, current, result };
      }
      return { categoryId: c.id, name: c.name, source: c.source, version: view?.version ?? null, current, result: convertOldPrices(c.source, roomsOf.get(c.id) ?? [], current) };
    });
  return { rows, catalogOn, graceMinutes: grace, notes };
}
