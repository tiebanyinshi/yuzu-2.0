// 福田店整改（2026-11-26，docs/FUTIAN_1126.md）：房态中心规则的读取，与房费（FT-10 下钟后免费时长、FT-17 ④ 房间按时间计费）。
// 退房（room-center-ops.ts）与看板、撤房等（room-center-futian.ts）共用；这个文件不引房态中心的写操作，免得互相引用。
// 店主 2026-12-11 追加第 2、3 条（docs/CRM_ROOM_FLOW.md 第 37 节）：房间在价目表「房间价格」里有价的，按「从开房到结束用了多少时间」照导入的价算
// （mode = catalog，room-price.ts）；没有的照旧按规则里的房费设置（mode = rule）。房间结束时（退房、立即转待清、下钟后自动转待清）就记进客人的消费，
// 收银台结账时只收还没记过的。同房加人里先登记的那位先在收银台结了账（收过这一段的房费）的，房间结束时按整段算、只补还没收的（不重复收起步价）。
// 第 3 批 3b（店主 2026-12-15，docs/ROOM_BILLING_1215.md 第 4.2 节）：这一段点了「开始计费」的照计费单算（mode = plan，room-fee-runs-core.ts），
// 开始计费时已经挂了起开费，房间结束时挂余下的或差额；门店开关「新房费计价」打开以后开的房没点开始计费的不收房费；打开以前开的照旧。

import { defaultTier, tierPrice } from '@shared/catalog';
import { FEE_REGISTRATION_KINDS, isPartyHostType } from '@shared/room-center';
import {
  DEFAULT_ROOM_CENTER_RULES,
  newRoomFeeApplies,
  newRoomFeeUsed,
  normalizeRoomCenterRules,
  ROOM_CENTER_RULES_KEY,
  roomFeeRuleOf,
  roomFeeStartsAt,
  roomTimeFee,
  type RoomCenterRules,
} from '@shared/room-center-rules';
import { catalogPriceText, catalogRoomFee, type CatalogRoomPrice } from '@shared/room-center-1211';
import { feePlanText } from '@shared/room-fees';
import type { Db, Tx } from '../db';
import { conflict } from '../lib/errors';
import { settingRow } from '../lib/store-settings';
import { currentStoreId } from '../lib/store-context';
import { logRoomEvent, roomLabel, type RoomFacts } from './room-center-core';
import { loadPricedItems } from './pricing';
import { catalogRoomPrices } from './room-price';
import { chargedOfRun, feeRunFacts, feeRunQuote, moveFeeRunTx, runningFeeRun, runningFeeRuns, segmentFeeRun, type FeeRun, type FeeRunSegment } from './room-fee-runs-core';
import { feePlansByCategory, feeSourceOf, pricePlansByCategory } from './room-fee-plans';

/** 存着的房态中心规则（后台改规则时在锁里读它、改完写回；不带从房型算出来的几样） */
export async function loadStoredRoomCenterRules(db: Db): Promise<RoomCenterRules> {
  const row = await settingRow<unknown>(db, ROOM_CENTER_RULES_KEY);
  return normalizeRoomCenterRules(row?.value ?? DEFAULT_ROOM_CENTER_RULES);
}

/**
 * 房态中心规则（门店里用的）：存着的规则，加上种类是虫洞的房型（在用的）管的业态（wormhole.kindTypes，2d，FJ21）——
 * 这些业态的房间也算虫洞位；只读房型，不加锁
 */
export async function loadRoomCenterRules(db: Db): Promise<RoomCenterRules> {
  const rules = await loadStoredRoomCenterRules(db);
  const rows = await db<{ type: string }[]>`
    SELECT DISTINCT t AS type FROM room_categories c, unnest(c.business_types) AS t
    WHERE c.source = 'wormhole' AND c.active AND c.deleted_at IS NULL AND c.store_id = ${currentStoreId()} ORDER BY 1`;
  return { ...rules, wormhole: { ...rules.wormhole, kindTypes: rows.map((r) => r.type) } };
}

/** 这间房最后一位技师下钟的时刻（登记了的客人这次登记里的钟）；还有钟没下、或一个钟都没做完的为 null */
function lastClockOffOf(room: RoomFacts): string | null {
  const sessions = room.guests.filter((g) => g.registration).flatMap((g) => g.sessions);
  if (sessions.length === 0 || sessions.some((s) => s.status !== 'done')) return null;
  return sessions.map((s) => s.endedAt).reduce<string | null>((a, b) => (b && (!a || new Date(b).getTime() > new Date(a).getTime()) ? b : a), null);
}

export interface RoomFeeQuote {
  /** catalog：按导入的房间价格（从开房起算）；rule：按规则里的房费设置（下钟后过了免费时长起算）；plan：照计费单（房型收费）算 */
  mode: 'catalog' | 'rule' | 'plan';
  /** 规则计费的项目；按导入价格的没有 */
  itemId: number | null;
  tier: string | null;
  itemName: string;
  /** 价怎么写给人看（「¥399 / 2 小时起，超时 ¥199 / 1 小时」「¥60 / 小时」） */
  priceText: string;
  hourPrice: number;
  stepMinutes: number;
  minutes: number;
  chargedMinutes: number;
  amount: number;
  capped: boolean;
  startsAt: string | null;
  freeMinutes: number;
  /** 按导入价格的：起步价含多少分钟（一口价为 null）、超出规定时间多少分钟（过了宽限）；规则计费的为 null / 0 */
  includedMinutes: number | null;
  overMinutes: number;
  /** 这一段里先在收银台结了账的客人已经收过的房费（分）；amount 是整段应收减去它（不为负）。收银台结账时房间还有人的为 0 */
  alreadyCharged: number;
  /** 记在哪位客人（先登记的那位）的手牌上 */
  visitId: number;
  tagCode: string;
  /** 照计费单算的：怎么算的（「12 小时套餐 ¥699 + 1 小时 ¥88 = ¥787」）与哪一张计费单；别的没有 */
  planText?: string;
  runId?: number;
  /** 按价格表收的（5e-1）：哪个房型、记哪项营业额（明细带房型的 SKU 编码，JG21、JG27） */
  roomCategoryId?: number;
  department?: string;
}

/**
 * 照计费单算到 at 这一刻（第 3 批 3b）：整张应收减去这张计费单已经挂上的（开始计费时的起开费等），只挂余下的；
 * 算不了（超过 90 天等）拒绝，前台核对开始计费的时刻
 */
export async function planRoomFeeQuote(db: Db, run: FeeRun, at: Date, guest: { visitId: number; tagCode: string }, label: string): Promise<RoomFeeQuote> {
  const q = feeRunQuote(run, at, await feeRunFacts(db, [run]));
  if (typeof q === 'string') throw conflict('ROOM_FEE_PLAN', `${label} 的房费算不出来：${q}`);
  const charged = await chargedOfRun(db, run.id);
  const last = run.segments[run.segments.length - 1]!;
  return {
    mode: 'plan',
    itemId: null,
    tier: null,
    itemName: '房费',
    priceText: last.plan ? feePlanText(last.plan) : q.text,
    hourPrice: 0,
    stepMinutes: 60,
    minutes: q.usedMinutes,
    chargedMinutes: Math.max(1, q.usedMinutes),
    amount: Math.max(0, q.amount - charged),
    capped: false,
    startsAt: run.startedAt,
    freeMinutes: 0,
    includedMinutes: null,
    overMinutes: 0,
    alreadyCharged: charged,
    ...guest,
    planText: q.text,
    runId: run.id,
    ...(last.price ? { roomCategoryId: last.categoryId, department: last.price.department } : {}),
  };
}

/** 按导入的房间价格算一段（开房 → 结束） */
function catalogQuote(price: CatalogRoomPrice, start: Date, end: Date, graceMinutes: number, guest: { visitId: number; tagCode: string }): RoomFeeQuote {
  const fee = catalogRoomFee(price, end.getTime() - start.getTime(), graceMinutes);
  return {
    mode: 'catalog',
    itemId: null,
    tier: null,
    itemName: price.name,
    priceText: catalogPriceText(price),
    hourPrice: 0,
    stepMinutes: price.extraMinutes ?? price.durationMinutes ?? 60,
    minutes: fee.usedMinutes,
    chargedMinutes: fee.usedMinutes,
    amount: fee.amount,
    capped: fee.capped,
    startsAt: start.toISOString(),
    freeMinutes: 0,
    includedMinutes: fee.includedMinutes,
    overMinutes: fee.overMinutes,
    alreadyCharged: 0,
    visitId: guest.visitId,
    tagCode: guest.tagCode,
  };
}

/**
 * 这间房这一段：现在还开着的登记单，加上与它们时间上连着的（同房加人里先结账走了的、换出去的；撤销、取消、补录的不算），一直往前接；
 * 返回这一段最早的开房时刻、这一段的登记单已经收过的房费（收银台先结了账的那位，那一行没被作废的）、这一段有哪几张登记单。
 * 收银台 cashierRoomFees 房间还有人时只收这一段先登记的那一张；房间结束时（退房、自动转待清，或最后一位在收银台结账）用这里的「已收」扣掉，
 * 同一段不收两次。
 */
export async function roomSegmentOf(db: Db, spaceId: number, openIds: number[]): Promise<{ start: Date; charged: number; ids: number[] }> {
  const [row] = await db<{ start: string; charged: number; ids: number[] }[]>`
    WITH RECURSIVE seg(id, opened_at, closed_at) AS (
      SELECT id, opened_at, closed_at FROM room_registrations WHERE id IN ${db(openIds)}
      UNION
      SELECT o.id, o.opened_at, o.closed_at FROM seg s JOIN room_registrations o
        ON o.space_id = ${spaceId} AND o.kind IN ${db([...FEE_REGISTRATION_KINDS])}
       AND (o.close_kind IS NULL OR o.close_kind NOT IN ('revoked', 'visit_cancel', 'backfill'))
       AND o.opened_at < coalesce(s.closed_at, 'infinity'::timestamptz) AND coalesce(o.closed_at, 'infinity'::timestamptz) > s.opened_at
    )
    SELECT min(opened_at) AS start,
      (SELECT coalesce(sum(c.amount), 0) FROM room_fee_charges c JOIN bill_lines l ON l.id = c.bill_line_id
        WHERE c.registration_id IN (SELECT id FROM seg) AND l.status = 'active')::int AS charged,
      array_agg(id) AS ids
    FROM seg`;
  return { start: new Date(row!.start), charged: Number(row!.charged), ids: (row!.ids ?? []).map(Number) };
}

/** 整段应收扣掉这一段已经收过的（不为负） */
function lessCharged(q: RoomFeeQuote, charged: number): RoomFeeQuote {
  return charged > 0 ? { ...q, amount: Math.max(0, q.amount - charged), alreadyCharged: charged } : q;
}

/** 这间房按导入价格计费的价（开着「按导入的房间价格」、在价目表里对得上的）；没有为 null */
export async function catalogPriceOfRoom(db: Db, spaceId: number, rules: RoomCenterRules): Promise<CatalogRoomPrice | null> {
  if (!rules.roomPrice.enabled) return null;
  return (await catalogRoomPrices(db, [spaceId])).get(spaceId) ?? null;
}

/** 这间房按现在（at）结束要收多少房费；没有计费、没有登记的客人为 null */
export async function quoteRoomFee(db: Db, room: RoomFacts, at: Date, rules?: RoomCenterRules): Promise<RoomFeeQuote | null> {
  const r = rules ?? (await loadRoomCenterRules(db));
  const registered = room.guests.filter((g) => g.registration);
  const first = registered[0];
  if (!first) return null;
  const guest = { visitId: Number(first.visit.id), tagCode: first.visit.tagCode };
  const seg = await roomSegmentOf(
    db,
    Number(room.space.id),
    registered.map((g) => Number(g.registration!.id)),
  );
  // 第 3 批 3b：在计费的照计费单算（房费挂给开始计费时的那位，他不在房里了挂先登记的那位）；这一段里已经结束的收过了；
  // 「新房费计价」打开以后开的房没点开始计费的不收房费
  const run = (await runningFeeRun(db, Number(room.space.id))) ?? (await segmentFeeRun(db, Number(room.space.id), seg.start, at));
  if (run) {
    if (run.status !== 'running') return null;
    const payer = registered.find((g) => Number(g.visit.id) === run.visitId) ?? first;
    return planRoomFeeQuote(db, run, at, { visitId: Number(payer.visit.id), tagCode: payer.visit.tagCode }, roomLabel(room.space));
  }
  if (newRoomFeeApplies(r, seg.start)) return null;
  // 按导入的房间价格：从这间房这一段最早登记的那位开房起算（同房加人的不另算；先结账走了的也算在这一段里，收过的扣掉）
  const catalog = await catalogPriceOfRoom(db, Number(room.space.id), r);
  if (catalog) return lessCharged(catalogQuote(catalog, seg.start, at, r.roomPrice.graceMinutes, guest), seg.charged);
  const rule = roomFeeRuleOf(r, room.space.businessType);
  if (!rule) return null;
  const items = await loadPricedItems(db, [rule.feeItemId!]);
  const item = items.get(rule.feeItemId!);
  const tier = item ? defaultTier(item.prices) : null;
  const price = item && tier ? tierPrice(item.prices, tier) : null;
  if (!item || !item.active || !tier || price === null) throw conflict('ROOM_FEE_ITEM', `${roomLabel(room.space)} 的房费项目已停用或没有价格，请店主到后台「房态中心规则」改计费后再退房`);
  const startsAt = roomFeeStartsAt(lastClockOffOf(room), r.freeAfterClockOffMinutes);
  const fee = roomTimeFee(startsAt, at, rule, price);
  return lessCharged(
    {
      mode: 'rule',
      itemId: Number(item.id),
      tier,
      itemName: item.name,
      priceText: `${item.name} ¥${(price / 100).toFixed(price % 100 === 0 ? 0 : 2)} / 小时`,
      hourPrice: price,
      stepMinutes: rule.stepMinutes,
      ...fee,
      startsAt: startsAt?.toISOString() ?? null,
      freeMinutes: r.freeAfterClockOffMinutes,
      includedMinutes: null,
      overMinutes: 0,
      alreadyCharged: 0,
      ...guest,
    },
    seg.charged,
  );
}

/**
 * 退房时记房费（事务里；来访、账单已锁）：按单位记一条明细（数量 = 几个单位；超长或封顶的合成一行），账单合计跟着加，记一条房间事件。
 * 金额为 0（还在免费时长里）不记。返回记了多少
 */
export async function chargeRoomFeeTx(
  tx: Tx,
  q: RoomFeeQuote,
  a: { spaceId: number; label: string; businessType: string; code: string; billId: number; key: string; at: Date; today: string; staffId: number },
): Promise<{ amount: number; lineId: number } | null> {
  if (q.amount <= 0) return null;
  const steps = Math.ceil(q.chargedMinutes / q.stepMinutes);
  // 按导入价格的合成一行（起步价 + 超时，或封顶）；规则计费的照旧按单位记；补差（扣过已收的）的合成一行，金额不按单位摊
  const perStep = q.mode === 'rule' && !q.capped && q.alreadyCharged === 0 && steps <= 99;
  const unitPrice = perStep ? Math.round(q.amount / steps) : q.amount;
  const quantity = perStep ? steps : 1;
  const topUp = q.alreadyCharged > 0 ? '，补差' : '';
  const catalogNote = q.capped ? `（封顶${topUp}）` : q.overMinutes > 0 ? `（用 ${q.minutes} 分钟，含超时${topUp}）` : `（用 ${q.minutes} 分钟${topUp}）`;
  const ruleNote = perStep ? `（每 ${q.stepMinutes} 分钟）` : q.alreadyCharged > 0 ? '（补差）' : q.capped ? '（封顶）' : '';
  const planNote = `（${q.planText ?? q.priceText}${topUp}）`;
  const name = (q.mode === 'plan' ? `${a.code} 房费${planNote}` : q.mode === 'catalog' ? `${q.itemName} ${a.code} 房费${catalogNote}` : `${a.businessType} ${a.code} 房费${ruleNote}`).slice(0, 48);
  const [line] = await tx<{ id: number }[]>`
    INSERT INTO bill_lines (bill_id, source, item_id, tier, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at, room_category_id, room_department)
    VALUES (${a.billId}, 'room', ${q.itemId}, ${q.tier}, ${name}, ${unitPrice}, ${quantity}, ${unitPrice * quantity}, ${a.key}, ${a.today}, ${a.staffId}, ${a.at},
            ${q.roomCategoryId ?? null}, ${q.department ?? null})
    RETURNING id`;
  await tx`UPDATE bills SET amount_cents = amount_cents + ${unitPrice * quantity}, line_count = line_count + 1 WHERE id = ${a.billId}`;
  await logRoomEvent(tx, {
    spaceId: a.spaceId,
    kind: 'room_fee',
    detail: {
      room: a.label,
      tag: q.tagCode,
      minutes: q.minutes,
      chargedMinutes: q.chargedMinutes,
      amount: unitPrice * quantity,
      startsAt: q.startsAt,
      freeMinutes: q.freeMinutes,
      capped: q.capped,
      ...(q.mode === 'catalog' ? { catalog: true, price: q.priceText, overMinutes: q.overMinutes } : {}),
      ...(q.mode === 'plan' ? { plan: q.planText, runId: q.runId } : {}),
      ...(q.alreadyCharged > 0 ? { alreadyCharged: q.alreadyCharged } : {}),
    },
    staffId: a.staffId,
    at: a.at,
  });
  return { amount: unitPrice * quantity, lineId: Number(line!.id) };
}

/** 收银台结账时要收的一笔房费（福田店：房费只在收银台收，店主 2026-11-26） */
export interface CashierRoomFee {
  visitId: number;
  registrationId: number;
  spaceId: number;
  label: string;
  businessType: string;
  code: string;
  /** 计费截止：房态中心退了房的是退房那一刻，没退的是结账这一刻 */
  endsAt: string;
  quote: RoomFeeQuote;
}

/**
 * 这几位客人结账时要收的房费（只读，预览与结账同一个算法；结账时在事务里、钟已收尾以后算）：
 * 他们的登记单（普通、括单；开着的或在房态中心退了房的）里，这个业态设了计费、还没收过的（收过的那一行被作废了的重新算）：
 *   · 这次结完、房间里不再有开着的登记单（房间结束）：与退房、自动转待清同一个口径（quoteRoomFee）——按这一段整段算、扣掉这一段已经收过的，
 *     只补差，一段一笔、记在这次结账里先登记的那位（店主 2026-12-11 追加第 2、3 条，RF45）。原来后来者直接到收银台结账整张跳过，
 *     先登记的那位先结了账走的，后面多用的房费就没收（收不收取决于有没有先在房态点退房；验收 2026-12-11 P1 catalog-room-fee-join-cashier-undercharge）；
 *   · 房间里还有别人：只收这一段他先登记的那一张（同房加人的后来者不重复收，留给房间结束时补差）。
 * 按导入的房间价格的，从这一段开房到退房（没退的到结账）；按规则计费的，从这一段最后一位技师下钟、过了免费时长开始，
 * 这一段里还有钟没下的（同房别的客人还在做）不收。金额为 0 的不列。
 */
export async function cashierRoomFees(db: Db, visitIds: number[], at: Date): Promise<CashierRoomFee[]> {
  if (visitIds.length === 0) return [];
  const rules = await loadRoomCenterRules(db);
  const planned = newRoomFeeUsed(rules) ? await cashierPlanFees(db, visitIds, at) : [];
  if (!rules.roomFees.some((f) => f.enabled && f.feeItemId) && !rules.roomPrice.enabled) return planned;
  // later：这一段里有比它先登记、时间上连着的（同房加人的后来者）；othersOpen：这间房里还有这次不结账的客人开着的登记单（房间没结束）
  const rows = await db<
    {
      id: number;
      spaceId: number;
      visitId: number;
      openedAt: string;
      closedAt: string | null;
      status: string;
      later: boolean;
      othersOpen: boolean;
      code: string;
      displayName: string;
      businessType: string;
      tagCode: string;
    }[]
  >`
    SELECT r.id, r.space_id, r.visit_id, r.opened_at, r.closed_at, r.status, sp.code, sp.display_name, sp.business_type, h.code AS tag_code,
      EXISTS (
        SELECT 1 FROM room_registrations o WHERE o.space_id = r.space_id AND o.id <> r.id AND o.kind IN ${db([...FEE_REGISTRATION_KINDS])}
          AND (o.close_kind IS NULL OR o.close_kind NOT IN ('revoked', 'visit_cancel', 'backfill'))
          AND o.opened_at < r.opened_at AND (o.closed_at IS NULL OR o.closed_at > r.opened_at)) AS later,
      EXISTS (
        SELECT 1 FROM room_registrations o WHERE o.space_id = r.space_id AND o.id <> r.id AND o.kind IN ${db([...FEE_REGISTRATION_KINDS])}
          AND o.status = 'open' AND NOT (o.visit_id IN ${db(visitIds)})) AS others_open
    FROM room_registrations r JOIN spaces sp ON sp.id = r.space_id JOIN visits v ON v.id = r.visit_id JOIN hand_tags h ON h.id = v.tag_id
    WHERE r.visit_id IN ${db(visitIds)} AND r.kind IN ${db([...FEE_REGISTRATION_KINDS])} AND (r.status = 'open' OR r.close_kind = 'checkout')
      AND NOT EXISTS (SELECT 1 FROM room_fee_charges c JOIN bill_lines l ON l.id = c.bill_line_id WHERE c.registration_id = r.id AND l.status = 'active')
    ORDER BY r.id`;
  // 店主 2026-12-16（docs/CRM_ROOM_FLOW.md 第 59 节）：轰趴房里的登记只是给客人派技师，房费照使用单收（结束计费、收银台结束使用），这里不另算
  const regs = rows.filter((r) => !isPartyHostType(r.businessType));
  // 这次结完房间就结束的：每间房一段一笔，记在这次结账里先登记的那位；这一段里这次一起结账的别的登记单不再单收
  const ending = new Map<number, { regId: number; start: Date; charged: number }>();
  const covered = new Set<number>();
  const byOpened = [...regs].sort((a, b) => new Date(a.openedAt).getTime() - new Date(b.openedAt).getTime() || Number(a.id) - Number(b.id));
  for (const r of byOpened) {
    if (r.status !== 'open' || r.othersOpen || ending.has(Number(r.spaceId))) continue;
    const seg = await roomSegmentOf(db, Number(r.spaceId), [Number(r.id)]);
    ending.set(Number(r.spaceId), { regId: Number(r.id), start: seg.start, charged: seg.charged });
    for (const id of seg.ids) if (id !== Number(r.id)) covered.add(id);
  }
  const out: CashierRoomFee[] = [];
  const catalog = rules.roomPrice.enabled
    ? await catalogRoomPrices(
        db,
        regs.map((r) => Number(r.spaceId)),
      )
    : new Map<number, CatalogRoomPrice>();
  for (const r of regs) {
    if (covered.has(Number(r.id))) continue;
    const seg = ending.get(Number(r.spaceId));
    const whole = seg && seg.regId === Number(r.id) ? seg : null;
    // 房间还有人（或这张早就退了房）：同房加人的后来者不收，留给房间结束时补差
    if (!whole && r.later) continue;
    const start = whole ? whole.start : new Date(r.openedAt);
    const charged = whole ? whole.charged : 0;
    const end = r.closedAt ? new Date(r.closedAt) : at;
    // 第 3 批 3b：这一段有计费单的照计费单（上面 cashierPlanFees，房间结束时收）；「新房费计价」打开以后开的房没点开始计费的不收
    if (newRoomFeeApplies(rules, start) || (await segmentFeeRun(db, Number(r.spaceId), start, end))) continue;
    const label = roomLabel({ code: r.code, displayName: r.displayName });
    const guest = { visitId: Number(r.visitId), tagCode: r.tagCode };
    const push = (quote: RoomFeeQuote) => {
      if (quote.amount > 0)
        out.push({ visitId: Number(r.visitId), registrationId: Number(r.id), spaceId: Number(r.spaceId), label, businessType: r.businessType, code: r.code, endsAt: end.toISOString(), quote });
    };
    // 按导入的房间价格（店主 2026-12-11 追加第 3 条）：从这一段开房到退房（没退的到结账）；房间结束时没记上的（例如没退房直接来结账）这里补上
    const listed = catalog.get(Number(r.spaceId));
    if (listed) {
      push(lessCharged(catalogQuote(listed, start, end, rules.roomPrice.graceMinutes, guest), charged));
      continue;
    }
    const rule = roomFeeRuleOf(rules, r.businessType);
    if (!rule) continue;
    const sessions = await db<{ status: string; endedAt: string | null }[]>`
      SELECT status, ended_at FROM technician_sessions
      WHERE space_id = ${r.spaceId} AND NOT room_neutral AND created_at >= ${start} AND created_at <= ${end} AND status IN ('waiting', 'serving', 'done')`;
    if (sessions.length === 0 || sessions.some((x) => x.status !== 'done')) continue;
    const lastOff = sessions.map((x) => x.endedAt!).reduce((a, b) => (new Date(b).getTime() > new Date(a).getTime() ? b : a));
    const item = (await loadPricedItems(db, [rule.feeItemId!])).get(rule.feeItemId!);
    const tier = item ? defaultTier(item.prices) : null;
    const price = item && tier ? tierPrice(item.prices, tier) : null;
    if (!item || !item.active || !tier || price === null) {
      throw conflict('ROOM_FEE_ITEM', `${r.code} 的房费项目已停用或没有价格，请店主到后台「房态中心规则」改计费后再结账`);
    }
    const startsAt = roomFeeStartsAt(lastOff, rules.freeAfterClockOffMinutes);
    const fee = roomTimeFee(startsAt, end, rule, price);
    push(
      lessCharged(
        {
          mode: 'rule',
          itemId: Number(item.id),
          tier,
          itemName: item.name,
          priceText: `${item.name} ¥${(price / 100).toFixed(price % 100 === 0 ? 0 : 2)} / 小时`,
          hourPrice: price,
          stepMinutes: rule.stepMinutes,
          ...fee,
          startsAt: startsAt?.toISOString() ?? null,
          freeMinutes: rules.freeAfterClockOffMinutes,
          includedMinutes: null,
          overMinutes: 0,
          alreadyCharged: 0,
          ...guest,
        },
        charged,
      ),
    );
  }
  return [...planned, ...out];
}

/**
 * 收银台结账时照计费单收的（第 3 批 3b）：这次结完房间就结束（没有别的客人开着的登记单）、在计费的房，按整张计费单算到结账这一刻，
 * 扣掉已经挂上的（起开费等）、挂余下的，记在开始计费时的那位（他这次不结账的，记这次结账里先登记的那位）。
 * 房间里还有别人的这次不收，留给房间结束时（退房或最后一位结账）一起算——计费单是整间房的，不按人分
 */
async function cashierPlanFees(db: Db, visitIds: number[], at: Date): Promise<CashierRoomFee[]> {
  const regs = await db<{ id: number; spaceId: number; visitId: number; code: string; displayName: string; businessType: string; tagCode: string; othersOpen: boolean }[]>`
    SELECT r.id, r.space_id, r.visit_id, sp.code, sp.display_name, sp.business_type, h.code AS tag_code,
      EXISTS (
        SELECT 1 FROM room_registrations o WHERE o.space_id = r.space_id AND o.id <> r.id AND o.kind IN ${db([...FEE_REGISTRATION_KINDS])}
          AND o.status = 'open' AND NOT (o.visit_id IN ${db(visitIds)})) AS others_open
    FROM room_registrations r JOIN spaces sp ON sp.id = r.space_id JOIN visits v ON v.id = r.visit_id JOIN hand_tags h ON h.id = v.tag_id
    WHERE r.visit_id IN ${db(visitIds)} AND r.kind IN ${db([...FEE_REGISTRATION_KINDS])} AND r.status = 'open'
    ORDER BY r.opened_at, r.id`;
  if (regs.length === 0) return [];
  const out: CashierRoomFee[] = [];
  for (const [spaceId, run] of await runningFeeRuns(
    db,
    regs.map((r) => Number(r.spaceId)),
  )) {
    const mine = regs.filter((r) => Number(r.spaceId) === spaceId);
    if (mine.length === 0 || mine.some((r) => r.othersOpen)) continue;
    const payer = mine.find((r) => Number(r.visitId) === run.visitId) ?? mine[0]!;
    const label = roomLabel({ code: payer.code, displayName: payer.displayName });
    const quote = await planRoomFeeQuote(db, run, at, { visitId: Number(payer.visitId), tagCode: payer.tagCode }, label);
    if (quote.amount > 0) {
      out.push({ visitId: Number(payer.visitId), registrationId: Number(payer.id), spaceId, label, businessType: payer.businessType, code: payer.code, endsAt: at.toISOString(), quote });
    }
  }
  return out;
}

/**
 * 收银台结账时记房费（事务里；来访、账单已锁）：挂一行明细、记一条房间事件、记哪张登记单收过。
 * 返回记上的那几行（需求 2：收银台免房费先记上再免）
 */
export async function chargeCashierRoomFeesTx(tx: Tx, fees: CashierRoomFee[], a: { billOf: (visitId: number) => number; key: string; at: Date; today: string; staffId: number }) {
  const out: { registrationId: number; billId: number; lineId: number; amount: number }[] = [];
  for (const f of fees) {
    const r = await chargeRoomFeeTx(tx, f.quote, {
      spaceId: f.spaceId,
      label: f.label,
      businessType: f.businessType,
      code: f.code,
      billId: a.billOf(f.visitId),
      key: a.key,
      at: a.at,
      today: a.today,
      staffId: a.staffId,
    });
    if (!r) continue;
    await tx`
      INSERT INTO room_fee_charges (registration_id, bill_line_id, amount, starts_at, ends_at, charged_minutes, run_id)
      VALUES (${f.registrationId}, ${r.lineId}, ${r.amount}, ${f.quote.startsAt}, ${f.endsAt}, ${f.quote.chargedMinutes}, ${f.quote.runId ?? null})`;
    out.push({ registrationId: f.registrationId, billId: a.billOf(f.visitId), lineId: r.lineId, amount: r.amount });
  }
  return out;
}

/**
 * 房间结束时记房费（店主 2026-12-11 追加第 2、3 条：退房、立即转待清、下钟后自动转待清都调；事务里，房态行、来访、账单都已锁）：
 * 记一行明细与一条房间事件，记下是哪张登记单收的（收银台结账时不再收）。金额为 0 的不记（返回 null）；返回记了多少、记在哪一行
 * （需求 2：退房时免房费的，调用方给这一行记免房费的折扣）
 */
export async function chargeRoomEndFeeTx(
  tx: Tx,
  q: RoomFeeQuote,
  a: { registrationId: number; spaceId: number; label: string; businessType: string; code: string; billId: number; key: string; at: Date; today: string; staffId: number },
): Promise<{ amount: number; lineId: number } | null> {
  const r = await chargeRoomFeeTx(tx, q, a);
  if (!r) return null;
  await tx`
    INSERT INTO room_fee_charges (registration_id, bill_line_id, amount, starts_at, ends_at, charged_minutes, run_id)
    VALUES (${a.registrationId}, ${r.lineId}, ${r.amount}, ${q.startsAt ?? a.at}, ${a.at}, ${Math.max(1, q.chargedMinutes)}, ${q.runId ?? null})`;
  return r;
}

/**
 * 换房（第 3 批 3b，FJ36）：原来那间房在计费的计费单跟着换过去、接一段（事务里，两间房的房态行已锁、这几张登记单已经改到新房间）。
 * 在计费的单就是这一段的（runningFeeRun），整张带过去。换到同一个房间类型里别的房型（5e-2c）：新的一段记换去那个房型这一刻的价，
 * 从换的那刻按新房型算；收法不一样（按小时、只卖套餐、按摩后计时之间，或一边按价格表、一边按旧方案）的接不上，先退房结房费再换。
 * 返回带过去了没有
 */
export async function carryFeeRunTx(tx: Tx, a: { fromSpaceId: number; to: { spaceId: number; room: string; label: string; categoryId: number | null }; at: Date; staffId: number }): Promise<boolean> {
  const run = await runningFeeRun(tx, a.fromSpaceId, true);
  if (!run) return false;
  const last = run.segments[run.segments.length - 1]!;
  let price: FeeRunSegment['price'];
  let plan: FeeRunSegment['plan'];
  if (a.to.categoryId !== null && a.to.categoryId !== last.categoryId) {
    const source = feeSourceOf(a.to.categoryId, await pricePlansByCategory(tx), await feePlansByCategory(tx));
    if (last.price && source?.kind === 'price' && source.price.plan.mode === last.price.plan.mode) {
      price = { plan: source.price.plan, department: source.price.department };
    } else if (last.plan && source?.kind === 'legacy' && source.plan.mode === last.plan.mode) {
      plan = source.plan;
    } else {
      throw conflict('FEE_RUN_MOVE_MODE', `这间房在计费，${a.to.label} 的房型收法不一样，房费接不上：先退房结房费，再在 ${a.to.label} 开房`);
    }
    // 只卖套餐：换去的房型要有开房时选的那一档（FJ43 同一档补差价），没有的接不上（Codex #775）
    const hours = run.choice?.kind === 'package' ? run.choice.hours : null;
    const tiers = price ? price.plan.tiers.map((x) => x.hours) : (plan?.packages ?? []).map((x) => x.hours);
    if (hours !== null && !tiers.includes(hours)) {
      throw conflict('FEE_RUN_MOVE_TIER', `这间房选的是 ${hours} 小时档，${a.to.label} 的房型没有这一档，房费接不上：换一间有 ${hours} 小时档的房，或先退房结房费`);
    }
  }
  await moveFeeRunTx(
    tx,
    run,
    { spaceId: a.to.spaceId, room: a.to.room, ...(a.to.categoryId !== null && a.to.categoryId !== last.categoryId ? { categoryId: a.to.categoryId, price, plan } : {}) },
    a.at,
    a.staffId,
  );
  return true;
}

/**
 * 收银台结账、免房费算房费之前（事务里，来访、账单已锁）：这几位客人所在的房间里开着的登记单（不只是他们自己的，id 升序）、
 * 这几间房在计费的计费单（id 升序）都锁上，再去看「这次结完房间还有没有人」。同房的两位分开、同时结账时，后结的等先结的提交、
 * 看见先结的那位已经走了，房间结束的房费由它收；不锁时两边都以为对方还在、都不收，房间却空了（Codex 审查 #686）。
 * 来访 → 账单 → 登记单 → 计费单，与退房、开始计费同一个方向
 */
export async function lockRoomFeeRoomsTx(tx: Tx, visitIds: number[]): Promise<void> {
  if (visitIds.length === 0) return;
  // 与 cashierRoomFees 同一个前提：没打开过新房费计价、也没开旧的房费的店不收房费，不碰登记单（升级用例在旧库上结账也照旧）
  const rules = await loadRoomCenterRules(tx);
  const used = newRoomFeeUsed(rules);
  if (!used && !rules.roomFees.some((f) => f.enabled && f.feeItemId) && !rules.roomPrice.enabled) return;
  const rows = await tx<{ spaceId: number }[]>`
    SELECT r.space_id FROM room_registrations r
    WHERE r.status = 'open' AND r.kind IN ${tx([...FEE_REGISTRATION_KINDS])}
      AND r.space_id IN (SELECT m.space_id FROM room_registrations m WHERE m.visit_id IN ${tx(visitIds)} AND m.status = 'open' AND m.kind IN ${tx([...FEE_REGISTRATION_KINDS])})
    ORDER BY r.id FOR UPDATE OF r`;
  if (rows.length === 0 || !used) return;
  await tx`
    SELECT id FROM room_fee_runs WHERE store_id = ${currentStoreId()} AND status = 'running' AND space_id IN ${tx([...new Set(rows.map((r) => Number(r.spaceId)))])}
    ORDER BY id FOR UPDATE`;
}
