// 哪些房还按旧「房间价格」收（店主 2026-12-26，docs/ROOM_PRICE_TABLE.md 第 4.7 节）：逐间看价格表那一行、旧价目表里还写着的价、
// 现在开一间照哪处收、有没有开着的单要照旧价收完。后台「房间 → 价格表」与命令行 room-legacy-prices 用。
// 只读、不加锁、不算钱：照收钱时用的同一套归法与判断（room-price.ts、room-fee-plans.ts、usage-price.ts），不另写规矩。

import { priceStartProblem } from '@shared/room-fee-run-quote';
import { FEE_REGISTRATION_KINDS, roomKindOf } from '@shared/room-center';
import { catalogPriceText } from '@shared/room-center-1211';
import { isWormholeType, newRoomFeeApplies, roomFeeRuleOf } from '@shared/room-center-rules';
import { planText } from '@shared/room-groups';
import type { LegacyRoomIssue, LegacyRoomPriceRow, LegacyRoomPriceScan, RoomPriceSource } from '@shared/room-legacy-price';
import { formatYuan } from '@shared/money';
import type { Db } from '../db';
import { currentStoreId } from '../lib/store-context';
import { loadRoomCenterRules, roomSegmentOf } from './room-center-fees';
import { feePlansByCategory, feeSourceOf, pricePlansByCategory, priceRowsOfSpaces } from './room-fee-plans';
import { catalogPartyRoomPrices, catalogRoomPrices, legacyRoomMatches } from './room-price';
import { usablePlan } from './usage-price';
import { loadUsageRules, pricingOf } from './usages';

type Running = LegacyRoomPriceRow['running'];

/** 本店在用、能卖的技师服务房与开单计时房逐间看一遍；at 是「现在开一间」的时刻 */
export async function scanLegacyRoomPrices(db: Db, at: Date = new Date()): Promise<LegacyRoomPriceScan> {
  const rules = await loadRoomCenterRules(db);
  const usage = await loadUsageRules(db);
  const tableTypes = usage.leisureTypes ?? [];
  const all = await db<{ id: number; code: string; businessType: string }[]>`
    SELECT id, coalesce(nullif(bed_no, ''), code) AS code, business_type FROM spaces
    WHERE store_id = ${currentStoreId()} AND active AND sellable AND deleted_at IS NULL ORDER BY coalesce(nullif(bed_no, ''), code), id`;
  const spaces = all.flatMap((s) => {
    const kind = isWormholeType(rules, s.businessType) ? null : roomKindOf(s.businessType, usage.businessTypes);
    return kind === 'service' || kind === 'party' ? [{ id: Number(s.id), code: s.code, businessType: s.businessType, kind }] : [];
  });
  const ids = spaces.map((s) => s.id);
  const partyIds = spaces.filter((s) => s.kind === 'party').map((s) => s.id);
  const serviceIds = spaces.filter((s) => s.kind === 'service').map((s) => s.id);
  const homes = await priceRowsOfSpaces(db, ids, tableTypes);
  const [prices, plans, matches, openParty, legacyService] = await Promise.all([
    pricePlansByCategory(db),
    feePlansByCategory(db),
    legacyRoomMatches(db, ids),
    catalogPartyRoomPrices(db, partyIds, { use: 'open', tableTypes, rules }),
    catalogRoomPrices(
      db,
      serviceIds.map((spaceId) => ({ spaceId, since: at })),
      rules,
    ),
  ]);
  const cats = homes.size ? await db<{ id: number; name: string }[]>`SELECT id, name FROM room_categories WHERE id IN ${db([...new Set(homes.values())])}` : [];
  const nameOf = new Map(cats.map((c) => [Number(c.id), c.name]));
  const tableOn = newRoomFeeApplies(rules, at);
  const runningOf = new Map<number, Running>([...(await runningParty(db, partyIds, tableTypes, rules)), ...(tableOn ? await runningService(db, serviceIds, rules) : [])]);

  const rows = spaces.flatMap((s): LegacyRoomPriceRow[] => {
    const categoryId = homes.get(s.id) ?? null;
    const plan = (categoryId === null ? undefined : prices.get(categoryId))?.plan ?? null;
    const old = matches.service.get(s.id);
    const oldParty = matches.party.get(s.id);
    const legacy = s.kind === 'service' ? old && { text: `「${old.price.name}」${catalogPriceText(old.price)}`, by: old.by } : partyText(oldParty);
    let now: RoomPriceSource;
    let issue: LegacyRoomIssue | null = null;
    if (s.kind === 'party') {
      const other = pricingOf(usage, s.businessType) ? 'rule' : 'none';
      if (usablePlan(plan)) now = plan.mode === 'free' ? 'none' : 'table';
      else if (plan) {
        now = other;
        issue = other === 'none' ? 'zero' : 'mode';
      } else {
        now = openParty.has(s.id) ? 'legacy' : other;
        issue = now === 'legacy' ? 'unset' : null;
      }
    } else if (tableOn) {
      const source = feeSourceOf(categoryId, prices, plans);
      if (source?.kind === 'price') {
        const blocked = priceStartProblem(source.price.plan) !== null;
        now = blocked || source.price.plan.mode === 'free' ? 'none' : 'table';
        issue = blocked ? 'zero' : null;
      } else {
        now = source && source.plan.mode !== 'none' ? 'plan' : 'none';
        issue = source ? null : 'unset';
      }
    } else {
      now = legacyService.has(s.id) ? 'legacy' : roomFeeRuleOf(rules, s.businessType) ? 'rule' : 'none';
      if (!plan) issue = now === 'legacy' ? 'unset' : null;
      else if (now !== 'none') issue = 'switch';
      else issue = plan.mode === 'free' ? null : 'zero';
    }
    const running = runningOf.get(s.id) ?? null;
    if (!issue && !running) return [];
    return [
      {
        spaceId: s.id,
        code: s.code,
        category: categoryId === null ? '' : (nameOf.get(categoryId) ?? ''),
        kind: s.kind,
        tableText: plan && planText(plan),
        legacyText: legacy?.text ?? null,
        legacyBy: legacy?.by ?? null,
        now,
        issue,
        running,
      },
    ];
  });
  return { newRoomFee: rules.newRoomFee.enabled, catalogOn: rules.roomPrice.enabled, rows, scanned: spaces.length };
}

const partyText = (p: { name: string; tiers: { label: string; priceCents: number }[] } | undefined) =>
  p && { text: `「${p.name}」${p.tiers.map((t) => `${t.label} ${formatYuan(t.priceCents)}`).join('、')}`, by: 'code' as const };

type Rules = Awaited<ReturnType<typeof loadRoomCenterRules>>;

/** 开单计时：开着、没有快照、价格表已经管了的单，结束时还照旧价收（JG59） */
async function runningParty(db: Db, spaceIds: readonly number[], tableTypes: readonly string[], rules: Rules): Promise<[number, Running][]> {
  if (!spaceIds.length) return [];
  const open = await db<{ spaceId: number; usageNo: string; openedAt: string }[]>`
    SELECT space_id, usage_no, opened_at FROM space_usages
    WHERE store_id = ${currentStoreId()} AND status = 'open' AND price IS NULL AND space_id IN ${db([...spaceIds])}`;
  const ids = open.map((u) => Number(u.spaceId));
  // 收尾读得到旧价、现在开单读不到的，就是「只剩这一单」
  const finishing = await catalogPartyRoomPrices(db, ids, { use: 'running', tableTypes, rules });
  const opening = await catalogPartyRoomPrices(db, ids, { use: 'open', tableTypes, rules });
  return open.filter((u) => finishing.has(Number(u.spaceId)) && !opening.has(Number(u.spaceId))).map((u) => [Number(u.spaceId), { since: new Date(u.openedAt).toISOString(), usageNo: u.usageNo }]);
}

/** 技师服务的房：打开「新房费计价」以前开的那一段还没退房的，照旧价收完（FJ47） */
async function runningService(db: Db, spaceIds: readonly number[], rules: Rules): Promise<[number, Running][]> {
  if (!spaceIds.length) return [];
  const open = await db<{ spaceId: number; ids: number[] }[]>`
    SELECT space_id, array_agg(id) AS ids FROM room_registrations
    WHERE status = 'open' AND kind IN ${db([...FEE_REGISTRATION_KINDS])} AND space_id IN ${db([...spaceIds])} GROUP BY space_id`;
  const segments: { spaceId: number; since: Date }[] = [];
  for (const o of open) segments.push({ spaceId: Number(o.spaceId), since: (await roomSegmentOf(db, Number(o.spaceId), o.ids.map(Number))).start });
  const priced = await catalogRoomPrices(db, segments, rules);
  return segments.filter((s) => priced.has(s.spaceId)).map((s) => [s.spaceId, { since: s.since.toISOString(), usageNo: null }]);
}
