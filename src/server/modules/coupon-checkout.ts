// 结账用券（v0.7.20，docs/COUPONS.md 第 3 节）：手牌结账、桌台结账共用。
//   · 结账前核对：本次结账客人里的会员的可用券（能抵多少、不能用的原因），或输入的券码；
//   · 结账事务里：锁券一行（在账单、会员储值、赠金批次之后），核对状态、有效期、归属与门槛，按此刻的明细重新算抵扣，
//     与员工确认时看到的不一致时拒绝（COUPON_AMOUNT_CHANGED）；记「已用」与使用记录；收款明细记一笔券抵扣（券、适用的明细）；
//   · 反结账：用掉的券退回（过了有效期的退回后就是已过期）。
// 每张结账单最多 1 张券，不与优惠 / 免单同时用（frontdesk/checkout.ts splitPayments 核对）。

import { z } from 'zod';
import {
  couponCoversRoomStay,
  couponLimitProblem,
  couponTermsText,
  evaluateCoupon,
  formatStoreCouponCode,
  normalizeStoreCouponCode,
  STAY_COUPON_HINT,
  STORE_COUPON_CODE_PATTERN,
  type CheckoutCouponOption,
  type CouponLine,
  type CouponMoment,
  type CouponTerms,
} from '@shared/coupons';
import { minuteOfDay } from '@shared/business-date';
import { currentStoreId } from '../lib/store-context';
import { formatYuan } from '@shared/money';
import type { Db, Tx } from '../db';
import { conflict, unprocessable } from '../lib/errors';
import { parse } from '../lib/validate';
import { dealCoveredLineIds } from './group-deal';
import { usageCoversItem } from './stock-usage';
import { leavePaidLineIds } from './team-leave-discounts';
import { loadUsageRules } from './usages';

/**
 * 账单上的有效明细（单项打过折的除外），部门与部门营业额快照同一口径（门票、客房、其他、价目分类、未分类）。
 * 团队套餐抵到的明细（店主 2026-12-11 TD10，group-deal.ts）也除外：成交价已是优惠价，不再用券、次卡、会员折扣、抹零；
 * 团员结账离场时打过会员折扣的明细（CX104，team-leave-discounts.ts）也除外：他已经照折后的付清，不打折上折
 */
export async function couponLines(db: Db, billIds: number[]): Promise<CouponLine[]> {
  if (billIds.length === 0) return [];
  const deal = await dealCoveredLineIds(db, billIds);
  const left = await leavePaidLineIds(db, billIds, true);
  const lines = await couponLineRows(db, billIds);
  return deal.size || left.size ? lines.filter((l) => !deal.has(Number(l.id)) && !left.has(Number(l.id))) : lines;
}

async function couponLineRows(db: Db, billIds: number[]): Promise<CouponLine[]> {
  // 8.2.20（Codex 审查）：休闲娱乐（网吧、桌球）的基础价也记成 fee，但不是派对房房费，包房房费折扣不打（docs/V82220_LEISURE.md 第 5 节）
  const leisure = (await loadUsageRules(db)).leisureTypes ?? [];
  return db<CouponLine[]>`
    SELECT l.id,
           CASE WHEN l.ticket_type_id IS NOT NULL THEN '门票'
                WHEN l.source = 'room' THEN coalesce(l.room_department, '客房')
                WHEN l.item_id IS NULL THEN '其他（手动金额、赔偿等）'
                ELSE coalesce(nullif(si.category, ''), '未分类') END AS category,
           si.room_group_id::int AS room_group_id,
           l.item_id, l.ticket_type_id, l.name, l.unit_price, l.quantity, l.amount, l.call_type,
           -- 按价格表收的房费（5e-1）是哪个房间类型：包房房费折扣按它认（JG20）；别的明细为空
           (SELECT coalesce(g.name, c.name) FROM room_categories c LEFT JOIN room_groups g ON g.id = c.group_id WHERE c.id = l.room_category_id) AS room_group,
           -- 派对房等的使用单费用（v0.7.28）：房费还是开台费；房费在营业日是周一至周四时包房房费折扣也打（M44），
           -- 开台费不打——与明细在价目里的分类无关（分类选了「客房」的也一样，测试会话 18d4344 的 P2）
           uc.kind AS usage_charge,
           (uc.kind IS NOT DISTINCT FROM 'fee' AND extract(isodow FROM l.business_date) BETWEEN 1 AND 4
            AND NOT coalesce(sp.business_type = ANY(${leisure}::text[]), false)) AS party_room_day
    FROM bill_lines l LEFT JOIN service_items si ON si.id = l.item_id
    LEFT JOIN space_usage_charges uc ON uc.line_id = l.id
    LEFT JOIN space_usages su ON su.id = uc.usage_id
    LEFT JOIN spaces sp ON sp.id = su.space_id
    WHERE l.bill_id IN ${db(billIds)} AND l.status = 'active'
      -- 服务费那一行（手牌结账 1205-00、桌台结账 8.1.39）、随票餐费（1206-07）不再用券、次卡、会员折扣（与结账核对一致：核对时它们还没挂上）
      AND l.charge_kind IS DISTINCT FROM 'service_fee' AND l.charge_kind IS DISTINCT FROM 'meal_extra' AND l.charge_kind IS DISTINCT FROM 'leisure_extra'
      -- 团队套餐、保底差额那两行（店主 2026-12-11 TD7、TD10）：成交价已是优惠价
      AND l.charge_kind IS DISTINCT FROM 'group_package' AND l.charge_kind IS DISTINCT FROM 'group_min'
      -- 单项打过折的明细（8.2.1）不再用券、次卡、会员折扣（不打折上折，docs/V8221_CASHIER.md 第 1.3 节）
      AND NOT EXISTS (SELECT 1 FROM bill_line_discounts d WHERE d.line_id = l.id AND d.status = 'active')
      -- 团购券抵掉的明细（8.3.34 I19）也不再用：收款前登记着的，和结账时记成团购券记录的（门票那一行结账时才有，记在记录上）
      AND NOT EXISTS (SELECT 1 FROM visit_group_buys h WHERE h.status = 'active' AND h.line_ids @> ARRAY[l.id]::bigint[])
      AND NOT EXISTS (SELECT 1 FROM group_buy_coupons g WHERE g.status = 'active' AND g.bound_line_ids IS NOT NULL AND g.bound_line_ids @> ARRAY[l.id]::bigint[])
    ORDER BY l.id`;
}

interface CouponRowForCheckout extends CouponTerms {
  id: number;
  code: string;
  status: 'available' | 'used' | 'voided';
  memberId: number | null;
  memberName: string | null;
  validFrom: string;
  validTo: string;
  templateName: string;
  exchangeItemName: string | null;
  exchangeTicketName: string | null;
  buyItemName: string | null;
  checkoutNo: string | null;
  /** 买一赠一的赠品出库（8.0.4）：选了物料的结账时记一条赠品出库 */
  giftMaterialId: number | null;
  giftQtyMilli: number | null;
  giftWarehouseId: number | null;
  /** 签赠券（8.1.9，docs/GIFTS_V819.md）：板块，发放时选的授权人、渠道、事由——结账选券时写在列表上 */
  gift: boolean;
  giftSegment: string;
  giftAuthorizerName: string | null;
  giftChannel: string | null;
  giftReason: string | null;
  /** 发放人（8.1.15）：发券记录的经办人 */
  giftIssuerName: string | null;
  /** 限门店的券（8.1.40）：门店编号 → 名称，提示用 */
  storeNames: Record<string, string>;
  /** 唯一项目分类 ID → 名称（MC3：券说明实时展示改名后的分类名） */
  groupNames?: Record<string, string>;
  nonGroupCategories?: string[];
}

const COUPON_FOR_CHECKOUT = (db: Db) => db`
  SELECT c.id, c.code, c.status, c.member_id, m.name AS member_name, c.valid_from, c.valid_to, t.name AS template_name,
         t.kind, t.face_value, t.rate_percent, t.max_off, t.threshold, t.scope, t.scope_categories, t.scope_category_ids, t.scope_items,
         t.exchange_item_id, t.exchange_ticket_type_id, xi.name AS exchange_item_name, xt.name AS exchange_ticket_name, ck.checkout_no,
         t.buy_item_id, bi.name AS buy_item_name, t.gift_material_id, t.gift_qty_milli, t.gift_warehouse_id,
         t.gift, t.gift_segment, au.display_name AS gift_authorizer_name, ci.gift_channel, CASE WHEN t.gift THEN ci.reason END AS gift_reason,
         CASE WHEN t.gift THEN isu.display_name END AS gift_issuer_name,
         t.weekdays, t.time_from, t.time_to, t.store_ids, t.designated_only, t.stackable,
         (SELECT coalesce(json_object_agg(st.id, st.name), '{}'::json) FROM stores st WHERE st.id = ANY (t.store_ids)) AS store_names,
         (SELECT coalesce(json_object_agg(g.id, g.name), '{}'::json) FROM item_room_groups g) AS group_names,
         (SELECT coalesce(array_agg(DISTINCT x), '{}'::text[]) FROM (
           SELECT unnest(ARRAY['门票', '客房', '未分类', '其他（手动金额、赔偿等）']) AS x
           UNION SELECT category FROM service_items WHERE NOT technician_required AND room_group_id IS NULL AND btrim(category) <> ''
         ) s) AS non_group_categories
  FROM coupons c JOIN coupon_templates t ON t.id = c.template_id LEFT JOIN members m ON m.id = c.member_id
  LEFT JOIN service_items xi ON xi.id = t.exchange_item_id LEFT JOIN ticket_types xt ON xt.id = t.exchange_ticket_type_id
  LEFT JOIN service_items bi ON bi.id = t.buy_item_id
  LEFT JOIN checkouts ck ON ck.id = c.checkout_id
  LEFT JOIN coupon_issues ci ON ci.id = c.issue_id LEFT JOIN staff au ON au.id = ci.authorized_by LEFT JOIN staff isu ON isu.id = ci.issued_by`;

const termsOf = (r: CouponRowForCheckout): CouponTerms => ({
  kind: r.kind,
  faceValue: r.faceValue === null ? null : Number(r.faceValue),
  ratePercent: r.ratePercent,
  maxOff: r.maxOff === null ? null : Number(r.maxOff),
  threshold: Number(r.threshold),
  scope: r.scope,
  scopeCategories: r.scopeCategories,
  scopeCategoryIds: (r.scopeCategoryIds ?? []).map(Number),
  scopeItems: r.scopeItems.map(Number),
  exchangeItemId: r.exchangeItemId === null ? null : Number(r.exchangeItemId),
  exchangeTicketTypeId: r.exchangeTicketTypeId === null ? null : Number(r.exchangeTicketTypeId),
  buyItemId: r.buyItemId === null ? null : Number(r.buyItemId),
  weekdays: (r.weekdays ?? []).map(Number),
  timeFrom: r.timeFrom ?? null,
  timeTo: r.timeTo ?? null,
  storeIds: (r.storeIds ?? []).map(Number),
  designatedOnly: r.designatedOnly ?? false,
  stackable: r.stackable ?? false,
});
const storeNamesOf = (r: CouponRowForCheckout) => Object.fromEntries(Object.entries(r.storeNames ?? {}).map(([k, v]) => [Number(k), v]));

/** 结账那一刻（8.1.40 券的使用限制）：营业日是星期几、店里几点、哪家店 */
export function couponMomentOf(date: string, at: Date, timeZone: string): CouponMoment {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  return { weekday: dow === 0 ? 7 : dow, minute: minuteOfDay(at, timeZone), storeId: currentStoreId() };
}
const summaryOf = (r: CouponRowForCheckout) => {
  const gMap = r.groupNames ? Object.fromEntries(Object.entries(r.groupNames).map(([k, v]) => [Number(k), v])) : undefined;
  return couponTermsText(termsOf(r), {
    items: {
      ...(r.exchangeItemId !== null && r.exchangeItemName ? { [Number(r.exchangeItemId)]: r.exchangeItemName } : {}),
      ...(r.buyItemId !== null && r.buyItemName ? { [Number(r.buyItemId)]: r.buyItemName } : {}),
    },
    ticketTypes: r.exchangeTicketTypeId !== null && r.exchangeTicketName ? { [Number(r.exchangeTicketTypeId)]: r.exchangeTicketName } : {},
    ...(gMap ? { groupNames: gMap } : {}),
    ...(r.nonGroupCategories ? { nonGroupCategories: new Set(r.nonGroupCategories) } : {}),
  });
};

/** 这张券在这次结账里能不能用、能抵多少（不加锁，结账前核对用；结账事务里由 redeemCoupon 再核对一遍） */
function judge(
  r: CouponRowForCheckout,
  ctx: { memberIds: number[]; lines: CouponLine[]; date: string; moment: CouponMoment; hasManualDiscount?: boolean },
): { usable: boolean; amount: number; reason: string | null; lineIds: number[]; coveredBaseCents: number; notStackable?: boolean } {
  const no = (reason: string, notStackable = false) => ({ usable: false, amount: 0, reason, lineIds: [] as number[], coveredBaseCents: 0, notStackable });
  if (r.status === 'used') return no(`这张券已经用过了${r.checkoutNo ? `（结账单 ${r.checkoutNo}）` : ''}`);
  if (r.status === 'voided') return no('这张券已作废');
  if (ctx.date < r.validFrom) return no(`这张券 ${r.validFrom} 起才能用`);
  if (ctx.date > r.validTo) return no(`这张券已过期（有效期到 ${r.validTo}）`);
  if (r.memberId !== null && !ctx.memberIds.includes(r.memberId)) {
    return no(`这张券是会员「${r.memberName ?? ''}」的，只能在这位会员结账时用；同行朋友请合并到同一张结账单`);
  }
  if (ctx.hasManualDiscount && !r.stackable) {
    return no('本单已有人工优惠，该券未开启「可与其他优惠同享」', true);
  }
  // 8.1.40：星期、时段、门店
  const limit = couponLimitProblem(termsOf(r), ctx.moment, storeNamesOf(r));
  if (limit) return no(limit);
  const ev = evaluateCoupon(termsOf(r), ctx.lines);
  if (!ev.usable) return no(ev.reason);
  const hit = new Set(ev.lineIds.map(Number));
  const coveredBaseCents = ctx.lines.reduce((s, l) => s + (hit.has(Number(l.id)) ? Number(l.amount) : 0), 0);
  return { usable: true, amount: ev.amount, reason: null, lineIds: ev.lineIds, coveredBaseCents };
}

const toOption = (r: CouponRowForCheckout, j: ReturnType<typeof judge>, stayCheckout = false): CheckoutCouponOption => ({
  couponId: r.id,
  code: r.code,
  templateName: r.templateName,
  summary: summaryOf(r),
  memberId: r.memberId,
  memberName: r.memberName,
  validTo: r.validTo,
  usable: j.usable,
  amount: j.amount,
  reason: j.reason,
  stackable: r.stackable ?? false,
  coveredBaseCents: j.coveredBaseCents,
  gift: r.gift ? { segment: r.giftSegment, authorizerName: r.giftAuthorizerName ?? '', channel: r.giftChannel ?? '', reason: r.giftReason ?? '', issuerName: r.giftIssuerName ?? '' } : null,
  // 5e-4a（JG52 待确认）：这次有一步退房、这张券又认客房房费——补的那笔不进券的抵扣，提醒先到前台退房
  ...(stayCheckout && couponCoversRoomStay(r) ? { stayHint: STAY_COUPON_HINT } : {}),
});

/** 结账前核对：这几位会员没用过、没过期的券，能用的排前面（能抵多的在前） */
export async function memberCouponOptions(
  db: Db,
  memberIds: number[],
  lines: CouponLine[],
  date: string,
  moment: CouponMoment,
  /** 5e-4a：这次结账里有一步「退房并结账」的客房（认客房房费的券带上提醒） */
  stayCheckout = false,
  /** 2026-12-27：本单是否已有人工优惠（单项折/赠、门票折/赠、整单调整/减免） */
  hasManualDiscount = false,
): Promise<CheckoutCouponOption[]> {
  if (memberIds.length === 0) return [];
  const rows = await db<CouponRowForCheckout[]>`
    ${COUPON_FOR_CHECKOUT(db)}
    WHERE c.member_id IN ${db(memberIds)} AND c.status = 'available' AND c.valid_to >= ${date}
    ORDER BY c.valid_to, c.id LIMIT 100`;
  return rows
    .map((r) => toOption(r, judge(r, { memberIds, lines, date, moment, hasManualDiscount }), stayCheckout))
    .sort((a, b) => Number(b.usable) - Number(a.usable) || b.amount - a.amount || a.validTo.localeCompare(b.validTo));
}

export const CouponCodeInput = z.string('请填写券码').transform(normalizeStoreCouponCode).pipe(z.string().regex(STORE_COUPON_CODE_PATTERN, '券码是 12 位字母数字（没有 0、O、1、I），请核对'));

/** 输入券码核对（结账前）：没有这张券时 found 为 false */
export async function couponByCode(
  db: Db,
  rawCode: string,
  memberIds: number[],
  lines: CouponLine[],
  date: string,
  moment: CouponMoment,
  /** 5e-4a：这次结账里有一步「退房并结账」的客房（认客房房费的券带上提醒） */
  stayCheckout = false,
  /** 2026-12-27：本单是否已有人工优惠 */
  hasManualDiscount = false,
): Promise<CheckoutCouponOption | null> {
  const code = parse(CouponCodeInput, rawCode);
  const [r] = await db<CouponRowForCheckout[]>`${COUPON_FOR_CHECKOUT(db)} WHERE c.code = ${code}`;
  return r ? toOption(r, judge(r, { memberIds, lines, date, moment, hasManualDiscount }), stayCheckout) : null;
}

/**
 * 结账事务里用券（账单已锁、会员储值已记账）：锁券一行，按此刻的明细重新核对与计算抵扣；
 * 与员工确认的金额不一致时拒绝。返回券、抵扣与适用的明细（收款明细与部门快照用）
 */
export async function redeemCoupon(
  tx: Tx,
  o: { code: string; expectedAmount: number; memberIds: number[]; billIds: number[]; checkoutId: number; date: string; at: Date; staffId: number; timeZone: string; hasManualDiscount?: boolean },
): Promise<{ couponId: number; amount: number; lineIds: number[]; ref: string }> {
  const [r] = await tx<CouponRowForCheckout[]>`${COUPON_FOR_CHECKOUT(tx)} WHERE c.code = ${o.code} FOR UPDATE OF c`;
  if (!r) throw unprocessable('COUPON_NOT_FOUND', `没有券码 ${formatStoreCouponCode(o.code)} 这张券，请核对`);
  const lines = await couponLines(tx, o.billIds);
  const j = judge(r, { memberIds: o.memberIds, lines, date: o.date, moment: couponMomentOf(o.date, o.at, o.timeZone), hasManualDiscount: o.hasManualDiscount });
  if (!j.usable) {
    const code = j.notStackable ? 'COUPON_NOT_STACKABLE' : r.status === 'used' ? 'COUPON_USED' : r.status === 'voided' ? 'COUPON_VOIDED' : 'COUPON_NOT_USABLE';
    throw (r.status === 'used' ? conflict : unprocessable)(code, j.reason ?? '这张券现在不能用', { code: o.code });
  }
  if (j.amount !== o.expectedAmount) {
    throw conflict('COUPON_AMOUNT_CHANGED', `这张券现在能抵 ${formatYuan(j.amount)}（账单明细有变化），请核对后重新确认`, { amount: j.amount });
  }
  await tx`UPDATE coupons SET status = 'used', checkout_id = ${o.checkoutId} WHERE id = ${r.id}`;
  await tx`
    INSERT INTO coupon_events (coupon_id, kind, checkout_id, amount, staff_id, at, business_date)
    VALUES (${r.id}, 'use', ${o.checkoutId}, ${j.amount}, ${o.staffId}, ${o.at}, ${o.date})`;
  // 买一赠一的赠品出库（8.0.4，HY12）：模板上选了物料的，记一条「待出库」，每分钟的自动任务在选的仓开直接耗用单；
  // 这里只写这一行、不碰库存（库存不够也不挡结账）。
  // 8.0.20：这张结账单里这个项目的明细都会（或已经）被用料扣掉时不记——赠的那一件也在账单上，再记一条赠品出库就扣了两次
  //（合并前 Codex 审查 342941e）；进厨房、已经出品的看出品时记没记过扣料，不看现在的开关（8.0.21，Codex 审查 7dbc313）。没设用料的项目照旧。
  const giftItemId = r.exchangeItemId ?? r.buyItemId;
  if (r.kind === 'bogo' && r.giftMaterialId !== null && r.giftQtyMilli !== null && r.giftWarehouseId !== null && !(giftItemId !== null && (await usageCoversItem(tx, giftItemId, o.billIds)))) {
    await tx`
      INSERT INTO coupon_gift_outs (coupon_id, checkout_id, template_id, item_id, material_id, qty_milli, warehouse_id, business_date)
      SELECT ${r.id}, ${o.checkoutId}, c.template_id, ${r.exchangeItemId ?? r.buyItemId}, ${r.giftMaterialId}, ${r.giftQtyMilli}, ${r.giftWarehouseId}, ${o.date}
      FROM coupons c WHERE c.id = ${r.id}
      ON CONFLICT (coupon_id, checkout_id) DO NOTHING`;
  }
  // 签赠券（8.1.9）在收款明细上写「签赠」与授权人，结账记录里一眼看得出是谁授权送的
  const ref = r.gift ? `签赠·${r.templateName}（${formatStoreCouponCode(r.code)}，授权 ${r.giftAuthorizerName ?? ''}）` : `${r.templateName}（${formatStoreCouponCode(r.code)}）`;
  return { couponId: r.id, amount: j.amount, lineIds: j.lineIds, ref: ref.slice(0, 64) };
}

/** 反结账：这张结账单用掉的券退回（只追加「退回」记录）；券已不在这张结账单上（不会发生）时跳过 */
export async function returnCheckoutCoupons(tx: Tx, o: { checkoutId: number; reason: string; date: string; at: Date; staffId: number }) {
  const pays = await tx<{ couponId: number; amount: number }[]>`
    SELECT store_coupon_id AS coupon_id, amount FROM checkout_payments WHERE checkout_id = ${o.checkoutId} AND method = 'store_coupon' ORDER BY store_coupon_id`;
  for (const p of pays) {
    const [c] = await tx<{ status: string; checkoutId: number | null }[]>`SELECT status, checkout_id FROM coupons WHERE id = ${p.couponId} FOR UPDATE`;
    if (c?.status !== 'used' || c.checkoutId !== o.checkoutId) continue;
    await tx`UPDATE coupons SET status = 'available', checkout_id = NULL WHERE id = ${p.couponId}`;
    await tx`
      INSERT INTO coupon_events (coupon_id, kind, checkout_id, amount, reason, staff_id, at, business_date)
      VALUES (${p.couponId}, 'return', ${o.checkoutId}, ${p.amount}, ${o.reason.slice(0, 200)}, ${o.staffId}, ${o.at}, ${o.date})`;
  }
  // 买一赠一的赠品出库（8.0.4，HY12）：还没出库的取消；已出库的交给自动任务冲销那张耗用单
  await tx`
    UPDATE coupon_gift_outs SET status = CASE status WHEN 'pending' THEN 'cancelled' WHEN 'failed' THEN 'cancelled' ELSE 'void_pending' END, updated_at = now()
    WHERE checkout_id = ${o.checkoutId} AND status IN ('pending', 'failed', 'done')`;
}

/** 结账前核对用的明细：已挂的明细加上按此刻算出的门票（门票还没挂到账单，用负数编号代替） */
export function withTicketLines(lines: CouponLine[], tickets: { visitId: number; typeId: number; name: string; amount: number }[]): CouponLine[] {
  return [
    ...lines,
    ...tickets.filter((t) => t.amount > 0).map((t) => ({ id: -t.visitId, category: '门票', itemId: null, ticketTypeId: t.typeId, name: t.name, unitPrice: t.amount, quantity: 1, amount: t.amount })),
  ];
}
