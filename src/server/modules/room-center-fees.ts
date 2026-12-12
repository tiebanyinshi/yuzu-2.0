// 福田店整改（2026-11-26，docs/FUTIAN_1126.md）：房态中心规则的读取，与房费（FT-10 下钟后免费时长、FT-17 ④ 房间按时间计费）。
// 退房（room-center-ops.ts）与看板、撤房等（room-center-futian.ts）共用；这个文件不引房态中心的写操作，免得互相引用。
// 店主 2026-12-11 追加第 2、3 条（docs/CRM_ROOM_FLOW.md 第 37 节）：房间在价目表「房间价格」里有价的，按「从开房到结束用了多少时间」照导入的价算
// （mode = catalog，room-price.ts）；没有的照旧按规则里的房费设置（mode = rule）。房间结束时（退房、立即转待清、下钟后自动转待清）就记进客人的消费，
// 收银台结账时只收还没记过的。同房加人里先登记的那位先在收银台结了账（收过这一段的房费）的，房间结束时按整段算、只补还没收的（不重复收起步价）。

import { defaultTier, tierPrice } from '@shared/catalog';
import { DEFAULT_ROOM_CENTER_RULES, normalizeRoomCenterRules, ROOM_CENTER_RULES_KEY, roomFeeRuleOf, roomFeeStartsAt, roomTimeFee, type RoomCenterRules } from '@shared/room-center-rules';
import { catalogPriceText, catalogRoomFee, type CatalogRoomPrice } from '@shared/room-center-1211';
import type { Db, Tx } from '../db';
import { conflict } from '../lib/errors';
import { settingRow } from '../lib/store-settings';
import { logRoomEvent, roomLabel, type RoomFacts } from './room-center-core';
import { loadPricedItems } from './pricing';
import { catalogRoomPrices } from './room-price';

export async function loadRoomCenterRules(db: Db): Promise<RoomCenterRules> {
  const row = await settingRow<unknown>(db, ROOM_CENTER_RULES_KEY);
  return normalizeRoomCenterRules(row?.value ?? DEFAULT_ROOM_CENTER_RULES);
}

/** 这间房最后一位技师下钟的时刻（登记了的客人这次登记里的钟）；还有钟没下、或一个钟都没做完的为 null */
function lastClockOffOf(room: RoomFacts): string | null {
  const sessions = room.guests.filter((g) => g.registration).flatMap((g) => g.sessions);
  if (sessions.length === 0 || sessions.some((s) => s.status !== 'done')) return null;
  return sessions.map((s) => s.endedAt).reduce<string | null>((a, b) => (b && (!a || new Date(b).getTime() > new Date(a).getTime()) ? b : a), null);
}

export interface RoomFeeQuote {
  /** catalog：按导入的房间价格（从开房起算）；rule：按规则里的房费设置（下钟后过了免费时长起算） */
  mode: 'catalog' | 'rule';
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
async function roomSegmentOf(db: Db, spaceId: number, openIds: number[]): Promise<{ start: Date; charged: number; ids: number[] }> {
  const [row] = await db<{ start: string; charged: number; ids: number[] }[]>`
    WITH RECURSIVE seg(id, opened_at, closed_at) AS (
      SELECT id, opened_at, closed_at FROM room_registrations WHERE id IN ${db(openIds)}
      UNION
      SELECT o.id, o.opened_at, o.closed_at FROM seg s JOIN room_registrations o
        ON o.space_id = ${spaceId} AND o.kind IN ('normal', 'bracket')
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
  const name = (q.mode === 'catalog' ? `${q.itemName} ${a.code} 房费${catalogNote}` : `${a.businessType} ${a.code} 房费${ruleNote}`).slice(0, 48);
  const [line] = await tx<{ id: number }[]>`
    INSERT INTO bill_lines (bill_id, source, item_id, tier, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at)
    VALUES (${a.billId}, 'room', ${q.itemId}, ${q.tier}, ${name}, ${unitPrice}, ${quantity}, ${unitPrice * quantity}, ${a.key}, ${a.today}, ${a.staffId}, ${a.at})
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
  if (!rules.roomFees.some((f) => f.enabled && f.feeItemId) && !rules.roomPrice.enabled) return [];
  // later：这一段里有比它先登记、时间上连着的（同房加人的后来者）；othersOpen：这间房里还有这次不结账的客人开着的登记单（房间没结束）
  const regs = await db<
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
        SELECT 1 FROM room_registrations o WHERE o.space_id = r.space_id AND o.id <> r.id AND o.kind IN ('normal', 'bracket')
          AND (o.close_kind IS NULL OR o.close_kind NOT IN ('revoked', 'visit_cancel', 'backfill'))
          AND o.opened_at < r.opened_at AND (o.closed_at IS NULL OR o.closed_at > r.opened_at)) AS later,
      EXISTS (
        SELECT 1 FROM room_registrations o WHERE o.space_id = r.space_id AND o.id <> r.id AND o.kind IN ('normal', 'bracket')
          AND o.status = 'open' AND NOT (o.visit_id IN ${db(visitIds)})) AS others_open
    FROM room_registrations r JOIN spaces sp ON sp.id = r.space_id JOIN visits v ON v.id = r.visit_id JOIN hand_tags h ON h.id = v.tag_id
    WHERE r.visit_id IN ${db(visitIds)} AND r.kind IN ('normal', 'bracket') AND (r.status = 'open' OR r.close_kind = 'checkout')
      AND NOT EXISTS (SELECT 1 FROM room_fee_charges c JOIN bill_lines l ON l.id = c.bill_line_id WHERE c.registration_id = r.id AND l.status = 'active')
    ORDER BY r.id`;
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
  return out;
}

/** 收银台结账时记房费（事务里；来访、账单已锁）：挂一行明细、记一条房间事件、记哪张登记单收过 */
export async function chargeCashierRoomFeesTx(tx: Tx, fees: CashierRoomFee[], a: { billOf: (visitId: number) => number; key: string; at: Date; today: string; staffId: number }) {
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
      INSERT INTO room_fee_charges (registration_id, bill_line_id, amount, starts_at, ends_at, charged_minutes)
      VALUES (${f.registrationId}, ${r.lineId}, ${r.amount}, ${f.quote.startsAt}, ${f.endsAt}, ${f.quote.chargedMinutes})`;
  }
}

/**
 * 房间结束时记房费（店主 2026-12-11 追加第 2、3 条：退房、立即转待清、下钟后自动转待清都调；事务里，房态行、来访、账单都已锁）：
 * 记一行明细与一条房间事件，记下是哪张登记单收的（收银台结账时不再收）。金额为 0 的不记；返回记了多少
 */
export async function chargeRoomEndFeeTx(
  tx: Tx,
  q: RoomFeeQuote,
  a: { registrationId: number; spaceId: number; label: string; businessType: string; code: string; billId: number; key: string; at: Date; today: string; staffId: number },
): Promise<number> {
  const r = await chargeRoomFeeTx(tx, q, a);
  if (!r) return 0;
  await tx`
    INSERT INTO room_fee_charges (registration_id, bill_line_id, amount, starts_at, ends_at, charged_minutes)
    VALUES (${a.registrationId}, ${r.lineId}, ${r.amount}, ${q.startsAt ?? a.at}, ${a.at}, ${Math.max(1, q.chargedMinutes)})`;
  return r.amount;
}
