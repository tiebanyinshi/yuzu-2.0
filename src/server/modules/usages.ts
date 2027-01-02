// 开单即占用（D37 / D39，v0.7.19，见 docs/FLOORPLAN_FINISH.md 第 1 节）：派对房、宠物轰趴房、娱乐室的使用单。
//   · 开单：选在店客人的手牌（使用人，费用挂在他的手牌账单上，与前台挂账同一个口径）、人数、备注；开单即「使用中」；
//     同一间房同时只有一张开着的使用单（部分唯一索引兜底）；
//   · 释放：手动「结束使用」、使用人结账（frontdesk/checkout.ts）、撤销来访（frontdesk/visits.ts）时自动结束、开错了「撤单」（写原因）；
//   · 实时位置：开单时使用人在那间房；结束、撤单时离开那间房（只在他现在就在那里时）。
//   · 计费（v0.7.28，N2，docs/SCHEDULE_FINISH.md 第 3 节）：业态设了计费的，结束使用时按时长把房费（与开台费）挂到使用人的手牌账单上，
//     明细是价目表里的项目（部门按项目的分类），space_usage_charges 记下是哪张使用单的；使用人结账前要先结束（不自动结束、不漏收）；
//     撤单、撤销来访不收；没设计费的业态与 v0.7.19 一样。
//   · 轰趴房按价目表（店主 2026-12-11，docs/CRM_ROOM_FLOW.md 第 44 节，RF52–RF54 已定）：这间房的房号写在当前价目表「轰趴房」那一行里的，
//     结束使用时按那几档（6 小时、12 小时、包天……）算一条房费（@shared/party-room-price），在业态计费之前、不另收开台费；结账前同样要先结束。
//   · 畅玩券（店主 2026-12-10，WQ5，docs/PLAY_PASS.md）：休闲娱乐里「免费」的那几类，选了票种的客人结束时挂的几行随门票结
//     （记原价、同一笔里自动折成 0），结账时按每张票有没有畅玩券定另收什么（play-pass-data.ts）。
//   · 主手牌（店主 2026-12-20，docs/CRM_ROOM_FLOW.md 第 75 节）：棋牌房、轰趴房这类开房计时房房费只挂一位主手牌；房里别的客人能登记（usage-guests.ts），
//     不挂房费；主手牌能换成房里登记着的另一位，结束使用、收银台结束并结账、结账核对都认现在的主手牌（usage-payer.ts），没加过人的照旧是开单的那位。
// 写操作带操作编号（断网时走「结果待确认」，可以确认作废）。
// 加锁顺序：开单：来访（FOR NO KEY UPDATE，挡住同时结账、撤销；8.3.47 起同一张手牌的两次开单也在这里排队）→ 空间一行（与空间台账的编辑串行）→ 当前位置；
//          结束、撤单：使用单一行 → 当前位置；结束计费的使用单：来访 → 账单 → 使用单一行 → 当前位置（与结账同一个顺序）；
//          结账、撤销来访：在各自已有的锁之后，锁这几位客人开着的使用单（id 升序）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ACTIVE_BOOKING_STATUSES } from '@shared/bookings';
import { businessDayStart } from '@shared/business-date';
import { normalizeTagCode, TAG_CODE_PATTERN } from '@shared/frontdesk';
import type { UsagePricingView } from '@shared/floormap';
import { shiftDate } from '@shared/labels';
import { isTechnicianBusinessType, ROOM_BUSINESS_TYPE } from '@shared/spaces';
import {
  DEFAULT_USAGE_MIN_MINUTES,
  DEFAULT_USAGE_RULES,
  DEFAULT_USAGE_STEP_MINUTES,
  durationText,
  MAX_USAGE_GUESTS,
  MAX_USAGE_MIN_MINUTES,
  MAX_USAGE_NOTE,
  DINING_CATEGORY_RE,
  USAGE_STEP_OPTIONS,
  pricingText,
  usageEstimate,
  usagePackageFee,
  usagePackagesText,
  usageFee,
  blockUsageFee,
  usageLineName,
  usageHostsGuests,
  type UsageBoard,
  type UsageBoardSpace,
  type UsageDetail,
  type UsagePricing,
  type UsageRepriced,
  type UsageRules,
  type UsageRulesSaved,
  usageMinutes,
} from '@shared/usages';
import { netcafeIndicator, type NetcafeReport } from '@shared/netcafe-monitor';
import { onNetcafeOpen } from './netcafe-power';
import { defaultTier, tierPrice } from '@shared/catalog';
import { formatYuan } from '@shared/money';
import { partyRoomFee, type PartyRoomPriceView } from '@shared/party-room-price';
import { planQuoteText } from '@shared/room-price-plan';
import { chargedSnapshot, partyPlansOf, personPriceQuote, tierForMinutes, usagePlanView, usagePriceQuote, usageRulePrices, type UsagePriceSnapshot } from './usage-price';
import { addGuestTx, closeGuestsTx, guestsOf, leaveGuestsOfVisitsTx, payerOf, registerUsageGuestRoutes } from './usage-guests';
import { payerVisitSql } from './usage-payer';
import { bandShareOf, bandsOf, bandTargets, chargeBandsTx, lockBandBills, type BandBill } from './usage-guest-charges';
import { feePackagesProblem } from '@shared/room-fees';
import type { Db, Tx } from '../db';
import { guard, guardAny } from '../auth/guard';
import type { Deps, OpContext } from '../lib/context';
import { badRequest, conflict, notFound, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { idParam, parse } from '../lib/validate';
import { docDateSchema } from './inventory/common';
import { assertBillUnlocked, assertCanFix, businessDate, hashRequest, type LockedVisit, loadFrontdeskRules, lockVisits, nextDocNo, runIdempotent, saveKey } from './frontdesk/common';
import { assertVisitWritable } from './frontdesk/index';
import { loadPricedItems } from './pricing';
import { loadRoomCenterRules, loadStoredRoomCenterRules } from './room-center-fees';
import { catalogPartyRoomPrices, type LegacyPartyUse } from './room-price';
import { loadSettings } from './settings';
import { leisureExclusiveTypesOf, loadPlayPass, zeroForPlayPass } from './play-pass-data';
import { leaveUsages, locateUsage } from './locations';
import { ctxOf } from '../lib/context';
import { clockIn } from '../lib/dates';
import { sameJson, saveRuleSetting } from '../lib/rule-settings';
import { settingRow } from '../lib/store-settings';
import { currentStoreId } from '../lib/store-context';
import { sharedRead } from '../lib/shared-read';
import { assertSpaceNotBlocked, assertSpaceNotInMaintenance, closeRegistrationsOfVisits } from './room-state';
import { tagCodeInput } from './room-tag-guest';
import { assertNewTableTypes } from './table-types';

// ───────────────────────── 规则 ─────────────────────────

export async function loadUsageRules(db: Db): Promise<UsageRules> {
  const row = await settingRow<Partial<UsageRules>>(db, 'usage_rules');
  const v = { ...DEFAULT_USAGE_RULES, ...row?.value };
  // 旧台位配置可能用同一项目同时收计时费和开台费。估价、导出与实际挂账共用此处，不能改动共享的设置对象。
  const pricing = { ...v.pricing };
  for (const type of v.leisureTypes ?? []) {
    const p = pricing[type];
    if (p && p.feeItemId === p.openFeeItemId) pricing[type] = { ...p, openFeeItemId: null };
  }
  return { businessTypes: v.businessTypes, pricing, ...(v.leisureTypes?.length ? { leisureTypes: v.leisureTypes } : {}) };
}

const MAX_BUSINESS_TYPE = 8;
const RulesInput = z.object({
  businessTypes: z
    .array(z.string('业态不正确').trim().min(1, '业态不能为空').max(MAX_BUSINESS_TYPE, `业态最多 ${MAX_BUSINESS_TYPE} 字`), '请选择业态')
    .max(20, '业态最多 20 个')
    .transform((list) => [...new Set(list)])
    .refine((list) => !list.includes(ROOM_BUSINESS_TYPE), { message: '「客房」按入住单算占用，不能设成开单即占用' })
    .refine((list) => !list.some(isTechnicianBusinessType), { message: '技师服务类的房间按钟单算占用，不能设成开单即占用' }),
  /** 按业态的计费（v0.7.28）；不带时保留原来的（只改业态的旧页面不会把计费清掉） */
  pricing: z
    .record(
      z.string().trim().min(1).max(MAX_BUSINESS_TYPE),
      z
        .object({
          feeItemId: z.number('请选择房费项目').int().positive('请选择房费项目'),
          minMinutes: z
            .number('请填写起步时长')
            .int('起步时长要是整数分钟')
            .min(0, '起步时长不能是负数')
            .max(MAX_USAGE_MIN_MINUTES, `起步时长最多 ${MAX_USAGE_MIN_MINUTES} 分钟`)
            .default(DEFAULT_USAGE_MIN_MINUTES),
          stepMinutes: z
            .number('请选择计费单位')
            .refine((v) => (USAGE_STEP_OPTIONS as readonly number[]).includes(v), `计费单位只能是 ${USAGE_STEP_OPTIONS.join(' / ')} 分钟`)
            .default(DEFAULT_USAGE_STEP_MINUTES),
          openFeeItemId: z.number().int().positive().nullable().default(null),
          // 8.2.20 加钟价（分，每个计费单位）：设了就是「基础价含起步时长 + 加钟」
          extraPrice: z.number('加钟价不正确').int('加钟价不正确').min(1, '加钟价要大于 0').max(10_000_000, '加钟价太大').nullable().default(null),
          // 手填的房费价格（分，2026-12-07）：填了按它算，房费项目只决定记到哪个部门
          hourPrice: z.number('房费价格不正确').int('房费价格不正确').min(0, '房费价格不能是负数').max(10_000_000, '房费价格太大').nullable().default(null),
          // 第 3 批 3d-4（FJ55）：台位套餐与只卖套餐；不带的保存时去掉（与原来一样没有套餐），页面原样带回读到的
          packages: z
            .array(z.object({ hours: z.number('套餐时长不正确').int('套餐时长要是整小时'), price: z.number('套餐价不正确').int('套餐价不正确') }))
            .nullable()
            .default(null),
          packageOnly: z.boolean('只卖套餐应为是或否').default(false),
        })
        .superRefine((p, c) => {
          const problem = p.packages ? feePackagesProblem(p.packages) : null;
          if (problem) c.addIssue({ code: 'custom', message: problem });
          else if (p.packageOnly && !p.packages?.length) c.addIssue({ code: 'custom', message: '只卖套餐至少填一档套餐' });
        })
        .transform(({ extraPrice, hourPrice, packages, packageOnly, ...p }) => ({
          ...p,
          ...(extraPrice === null ? {} : { extraPrice }),
          ...(hourPrice === null ? {} : { hourPrice }),
          ...(packages?.length ? { packages, ...(packageOnly ? { packageOnly } : {}) } : {}),
        })),
    )
    .optional(),
  /** 8.2.20 在「休闲娱乐」页上的业态；不带时保留原来的 */
  leisureTypes: z.array(z.string().trim().min(1).max(MAX_BUSINESS_TYPE)).max(20).optional(),
});

/** 提交的与当前的合成保存以后的规则：没带的保留原来的；不再是开单即占用的业态，计费一起去掉。保存与保存前查看用同一份 */
function mergeUsageRules(cur: UsageRules, next: z.output<typeof RulesInput>): UsageRules {
  const leisure = [...new Set(next.leisureTypes ?? cur.leisureTypes ?? [])].filter((t) => next.businessTypes.includes(t));
  return {
    businessTypes: next.businessTypes,
    pricing: Object.fromEntries(Object.entries(next.pricing ?? cur.pricing).filter(([t]) => next.businessTypes.includes(t))),
    ...(leisure.length ? { leisureTypes: leisure } : {}),
  };
}

/**
 * 店主 2027-01-02（JD13）：没进价格表的计时房结束时才照此刻的计费算，开着时改了价，整段照新价收（算法不改、也不拦）。
 * 这里列出计费从 before 改成 after 以后，还开着、会跟着变的那几间，只看本店：开单时记了价格表快照的、照价目表「轰趴房」那几档收的不在内。
 * 比的是真正算钱的几样（每小时价、起步、计费单位、加钟、套餐、开台费），换一个同价的收银项目不算改价。只读，不加锁
 */
async function repricedUsages(db: Db, before: UsageRules, after: UsageRules): Promise<UsageRepriced[]> {
  const was = await usagePricingViews(db, before);
  const now = await usagePricingViews(db, after);
  // 设了计费、收银项目却停用了的取不到价：结束时会拒绝，单算一种
  const terms = (rules: UsageRules, views: Map<string, UsagePricingView>, type: string) => {
    const v = views.get(type);
    return v ? { ...v, itemName: '' } : pricingOf(rules, type) && 'stopped';
  };
  const changed = [...new Set([...Object.keys(before.pricing), ...Object.keys(after.pricing)])].filter((t) => {
    const next = terms(after, now, t);
    return next !== 'stopped' && !sameJson(terms(before, was, t), next);
  });
  if (!changed.length) return [];
  const at = Date.now();
  return (await readUsages(db, { openOnly: true }))
    .filter((u) => changed.includes(u.businessType) && !u.price && !u.catalog)
    .map((u) => ({ usageId: u.id, spaceCode: u.spaceCode, businessType: u.businessType, minutes: usageMinutes(u, at), charged: now.has(u.businessType) }));
}

/** 保存前先看：这样改，此刻还开着的哪几间会跟着变（只读，什么都不存） */
async function previewRepricedUsages(db: Db, raw: unknown): Promise<UsageRepriced[]> {
  const next = parse(RulesInput, raw);
  const cur = await loadUsageRules(db);
  return repricedUsages(db, cur, mergeUsageRules(cur, next));
}

async function saveUsageRules(deps: Deps, raw: unknown, ctx: OpContext): Promise<UsageRulesSaved> {
  const next = parse(RulesInput, raw);
  if (next.pricing) {
    for (const [type, p] of Object.entries(next.pricing)) {
      if (!next.businessTypes.includes(type)) throw badRequest(`「${type}」不是开单即占用的业态，不能设计费`);
      const items = await loadPricedItems(deps.sql, [p.feeItemId, ...(p.openFeeItemId ? [p.openFeeItemId] : [])]);
      for (const id of [p.feeItemId, p.openFeeItemId]) {
        if (id === null) continue;
        const item = items.get(id);
        if (!item || !item.active) throw unprocessable('USAGE_PRICE_ITEM', `「${type}」选的${id === p.feeItemId ? '房费' : '开台费'}项目不存在或已停用，请重新选择`);
        if (item.technicianRequired) throw unprocessable('USAGE_PRICE_ITEM', `「${item.name}」是技师项目，不能当房费`);
        if (DINING_CATEGORY_RE.test(item.category)) throw unprocessable('USAGE_PRICE_ITEM', `「${item.name}」是${item.category}的项目，不能当房费`);
      }
    }
  }
  let before!: UsageRules;
  const saved = await saveRuleSetting(
    deps.sql,
    'usage_rules',
    loadUsageRules,
    async (cur, tx) => {
      before = cur;
      const after = mergeUsageRules(cur, next);
      const leisure = after.leisureTypes ?? [];
      for (const type of leisure) {
        const p = after.pricing[type];
        if (p && p.feeItemId === p.openFeeItemId) throw badRequest(`「${type}」计时项目不能再收开台费，请选「不收开台费」或独立的开台项目`);
      }
      // 一种业态只能是房间或台位（店主 2026-12-10）：新设成台位的与房态房型树「台位」同一条核对
      await assertNewTableTypes(
        tx,
        leisure.filter((t) => !(cur.leisureTypes ?? []).includes(t)),
      );
      // 虫洞（2d）：种类是虫洞的房型管的业态是虫洞位，新加进开单即占用的拒绝（与房型那边同一条，以前就在的不拦）
      const added = next.businessTypes.filter((t) => !cur.businessTypes.includes(t));
      if (added.length) {
        const [hit] = await tx<{ name: string; types: string[] }[]>`
          SELECT name, business_types AS types FROM room_categories
          WHERE source = 'wormhole' AND active AND deleted_at IS NULL AND store_id = ${currentStoreId()} AND business_types && ${added}::text[]
          ORDER BY id LIMIT 1`;
        if (hit) {
          const both = hit.types.filter((t) => added.includes(t));
          throw conflict('USAGE_TYPE_IS_WORMHOLE', `「${both.join('」「')}」在虫洞房型「${hit.name}」里，是虫洞位；要按开房计时开，先在「房间 → 房型与房价」把它从这个房型里去掉`);
        }
      }
      return after;
    },
    ctx,
  );
  // 存好以后再看哪几间还开着，不占着规则设置的锁
  const repriced = await repricedUsages(deps.sql, before, saved);
  return { ...(await loadUsageRules(deps.sql)), ...(repriced.length ? { repriced } : {}) };
}

/** 业态的计费（没设为空） */
export const pricingOf = (rules: UsageRules, businessType: string): UsagePricing | null => rules.pricing[businessType] ?? null;

/** 设了计费的业态 → 页面估算用的计费（每小时价、开台费按此刻的价目；项目停用了的不列，结束时会提示去后台改） */
export async function usagePricingViews(db: Db, rules: UsageRules): Promise<Map<string, UsagePricingView>> {
  const entries = Object.entries(rules.pricing);
  const items = await loadPricedItems(
    db,
    entries.flatMap(([, p]) => [p.feeItemId, ...(p.openFeeItemId ? [p.openFeeItemId] : [])]),
  );
  const price = (id: number | null) => {
    const item = id === null ? undefined : items.get(id);
    const tier = item?.active ? defaultTier(item.prices) : null;
    return item && tier ? tierPrice(item.prices, tier) : null;
  };
  const out = new Map<string, UsagePricingView>();
  for (const [type, p] of entries) {
    const itemPrice = price(p.feeItemId);
    if (itemPrice === null) continue;
    const hourPrice = p.hourPrice ?? itemPrice;
    out.set(type, {
      itemName: items.get(p.feeItemId)!.name,
      hourPrice,
      minMinutes: p.minMinutes,
      stepMinutes: p.stepMinutes,
      openFee: price(p.openFeeItemId) ?? 0,
      extraPrice: p.extraPrice ?? null,
      packages: p.packages?.length ? p.packages : null,
      packageOnly: p.packageOnly === true,
    });
  }
  return out;
}

/** 机位锁屏只给这台电脑一句计费说明。费用不能确定时不显示。 */
export async function netcafeTariff(db: Db, spaceId: number): Promise<string | null> {
  const rules = await loadUsageRules(db);
  const [space] = await db<{ businessType: string }[]>`SELECT business_type FROM spaces WHERE store_id=${currentStoreId()} AND id=${spaceId}`;
  if (!space || !rules.leisureTypes?.includes(space.businessType)) return null;
  const plan = (await partyPlansOf(db, [spaceId], rules.leisureTypes)).get(spaceId);
  if (plan) return usagePlanView(plan).text || null;
  if ((await partyRoomViews(db, [spaceId], 'open', rules)).has(spaceId)) return null;
  const price = (await usagePricingViews(db, rules)).get(space.businessType);
  return price ? pricingText(price, formatYuan) : null;
}

/** 估算几张使用单的房费要看的三样：开单规则、按业态的计费、价目表「轰趴房」的几档 */
export async function usageFeeViews(db: Db, usages: readonly { spaceId: number }[]) {
  const rules = await loadUsageRules(db);
  const views = await usagePricingViews(db, rules);
  const catalog = await partyRoomViews(
    db,
    usages.map((u) => Number(u.spaceId)),
    'running',
    rules,
  );
  return { rules, views, catalog };
}

/**
 * 价目表「轰趴房」写了房号的这几间（空间编号 → 几档与宽限）：开关与宽限用房态中心规则里「按导入的房间价格」那一项（RF52 已定），关着的为空。
 * 页面估算（读使用单、看板、平面图、结账预览）与结束时记账、结账前核对都从这里取，同一个口径。
 * 已纳入价格表的房不再读（店主 2026-12-26）：use 是「现在开单」还是「开着的单收尾」，规矩在 catalogPartyRoomPrices
 */
async function partyRoomViews(db: Db, spaceIds: readonly number[], use: LegacyPartyUse, usage: Pick<UsageRules, 'leisureTypes'>): Promise<Map<number, PartyRoomPriceView>> {
  const out = new Map<number, PartyRoomPriceView>();
  if (!spaceIds.length) return out;
  const rules = await loadRoomCenterRules(db);
  const found = await catalogPartyRoomPrices(db, spaceIds, { use, tableTypes: usage.leisureTypes ?? [], rules });
  for (const [id, p] of found) out.set(id, { name: p.name, tiers: p.tiers, graceMinutes: rules.roomPrice.graceMinutes });
  return out;
}

// ───────────────────────── 读取 ─────────────────────────

const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());

async function readUsages(db: Db, where: { id?: number; day?: { date: string; from: Date; to: Date }; spaceId?: number; openOnly?: boolean; at?: Date }): Promise<UsageDetail[]> {
  type Row = Omit<UsageDetail, 'openedAt' | 'closedAt' | 'priced' | 'fee' | 'price'> & {
    snapshot: UsagePriceSnapshot | null;
    tierHours: number | null;
    openedAt: string;
    closedAt: string | null;
    payerVisitId: number | null;
    payerTagCode: string | null;
    feeAmount: number | null;
    openFee: number | null;
    chargedMinutes: number | null;
  };
  const rows = await db<Row[]>`
    SELECT u.id, u.usage_no, u.space_id, sp.code AS space_code, sp.display_name AS space_name, sp.business_type,
           u.visit_id, h.code AS tag_code, v.status AS visit_status, u.guests, u.note, u.status, u.business_date::text AS business_date,
           u.opened_at, so.display_name AS opened_by_name, u.closed_at, sc.display_name AS closed_by_name, u.close_kind, u.close_reason,
           u.price AS snapshot, u.price_tier_hours AS tier_hours,
           pv.id AS payer_visit_id, ph.code AS payer_tag_code,
           (SELECT sum(l.amount)::int FROM space_usage_charges c JOIN bill_lines l ON l.id = c.line_id WHERE c.usage_id = u.id AND c.kind IN ('fee', 'extra')) AS fee_amount,
           (SELECT l.amount FROM space_usage_charges c JOIN bill_lines l ON l.id = c.line_id WHERE c.usage_id = u.id AND c.kind = 'open_fee') AS open_fee,
           (SELECT sum(c.charged_minutes)::int FROM space_usage_charges c WHERE c.usage_id = u.id AND c.kind IN ('fee', 'extra')) AS charged_minutes
    FROM space_usages u JOIN spaces sp ON sp.id = u.space_id JOIN visits v ON v.id = u.visit_id JOIN hand_tags h ON h.id = v.tag_id
    JOIN staff so ON so.id = u.opened_by LEFT JOIN staff sc ON sc.id = u.closed_by
    LEFT JOIN visits pv ON pv.id = ${payerVisitSql(db)} LEFT JOIN hand_tags ph ON ph.id = pv.tag_id
    WHERE ${where.id !== undefined ? db`u.id = ${where.id}` : db`true`}
      AND ${where.day ? db`u.business_date BETWEEN ${where.day.date}::date - ${LIST_BACK_DAYS}::int AND ${where.day.date}::date AND (u.business_date = ${where.day.date}::date OR (u.closed_at >= ${where.day.from} AND u.closed_at < ${where.day.to}))` : db`true`}
      AND ${where.spaceId !== undefined ? db`u.space_id = ${where.spaceId}` : db`true`}
      AND ${where.openOnly ? db`u.status = 'open'` : db`true`}
      AND u.store_id = ${currentStoreId()}
    ORDER BY u.opened_at, u.id`;
  const { rules, views, catalog } = await usageFeeViews(db, rows);
  const now = where.at ?? new Date();
  const out: UsageDetail[] = [];
  // 按人按小时的每一段；开房计时房（店主 2026-12-20）加过人的也列出来（payer 是主手牌）
  const guests = await guestsOf(
    db,
    rows.map((r) => Number(r.id)),
  );
  for (const { feeAmount, openFee, chargedMinutes, snapshot, tierHours, payerVisitId, payerTagCode, ...r } of rows) {
    // 照价格表开的（5e-3a 轰趴房，JG59 起棋牌房、台位等按小时、不收的也是）只看快照（不看价目表、业态计费）；按此刻（结束了的按结束那刻）算一遍应收
    let price: UsageDetail['price'] = null;
    const perPerson = snapshot?.plan.mode === 'person';
    const listed = guests.get(Number(r.id)) ?? [];
    const people = perPerson ? listed : listed.length ? listed : null;
    // 结束了的单没有还在的主手牌：取最后一位主手牌（结束时还在的那一段），都没有取开单那位
    const lastPayer = [...listed].reverse().find((g) => g.payer);
    if (snapshot && perPerson && people) {
      // 5e-3b：按人按小时，房里的每张手牌一段
      const q = await personPriceQuote(db, snapshot.plan, people, r.closedAt ? new Date(r.closedAt) : now);
      price = { mode: 'person', tierHours: null, tiers: [], amount: typeof q === 'string' ? null : q.amount, text: typeof q === 'string' ? q : planQuoteText(q), round: null };
    } else if (snapshot) {
      const hours = tierHours === null ? null : Number(tierHours);
      const q = await usagePriceQuote(db, { price: snapshot, tierHours: hours, openedAt: r.openedAt, spaceCode: r.spaceCode }, r.closedAt ? new Date(r.closedAt) : now);
      price = {
        mode: snapshot.plan.mode,
        tierHours: hours,
        tiers: snapshot.plan.tiers.map((t) => ({ hours: t.hours, price: t.price })),
        amount: typeof q === 'string' ? null : q.amount,
        text: typeof q === 'string' ? q : q.text,
        round: typeof q === 'string' ? null : q.round,
      };
    }
    out.push({
      ...r,
      openedAt: iso(r.openedAt)!,
      closedAt: iso(r.closedAt),
      priced: snapshot ? chargedSnapshot(snapshot) : pricingOf(rules, r.businessType) !== null || catalog.has(Number(r.spaceId)),
      pricing: price ? null : (views.get(r.businessType) ?? null),
      catalog: price ? null : (catalog.get(Number(r.spaceId)) ?? null),
      price,
      people,
      perPerson,
      payerVisitId: payerVisitId !== null ? Number(payerVisitId) : lastPayer ? lastPayer.visitId : Number(r.visitId),
      payerTagCode: payerTagCode ?? lastPayer?.tagCode ?? r.tagCode,
      fee: feeAmount === null && openFee === null ? null : { amount: Number(feeAmount ?? 0), chargedMinutes: Number(chargedMinutes ?? 0), openFee: Number(openFee ?? 0) },
    });
  }
  return out;
}

export async function getUsage(db: Db, id: number, at?: Date): Promise<UsageDetail> {
  const [u] = await readUsages(db, { id, at });
  if (!u) throw notFound('使用单不存在');
  return u;
}

/**
 * 派对房看板（8.0.8，A03）：开单即占用的业态下在用、可售的房间（按业态、楼层、编码），带开着的使用单与计费；只读。
 * 客房页「派对房」用，不需要底图（原来只有平面图上能开单）
 */
export async function usageBoard(db: Db): Promise<UsageBoard> {
  const rules = await loadUsageRules(db);
  if (rules.businessTypes.length === 0) return { businessTypes: [], spaces: [] };
  const views = await usagePricingViews(db, rules);
  type BoardRow = Omit<UsageBoardSpace, 'priced' | 'pricing' | 'catalog' | 'usage' | 'machine'> & Omit<NetcafeReport, 'lastState'> & { lastState: NetcafeReport['lastState'] | null };
  const spaces = await db<BoardRow[]>`
    SELECT sp.id, sp.code, sp.display_name, sp.business_type, sp.capacity, f.code AS floor_code,
      m.last_seen_at, m.last_state, m.conflict_at
    FROM spaces sp JOIN floors f ON f.id = sp.floor_id
    LEFT JOIN netcafe_machines m ON m.space_id = sp.id AND m.store_id = sp.store_id
    WHERE sp.active AND sp.sellable AND sp.business_type IN ${db(rules.businessTypes)} AND sp.store_id = ${currentStoreId()}
    ORDER BY array_position(${rules.businessTypes}::text[], sp.business_type), f.sort_order, f.code, sp.code`;
  const open = new Map((await readUsages(db, { openOnly: true })).map((u) => [u.spaceId, u]));
  const catalog = await partyRoomViews(
    db,
    spaces.map((sp) => Number(sp.id)),
    'open',
    rules,
  );
  // 现在开单照价格表收的（JG59，不看「新房费计价」开关）：不再看价目表那几档、业态计费；只卖套餐的开单要选档（5e-3a）
  const party = await partyPlansOf(
    db,
    spaces.map((sp) => Number(sp.id)),
    rules.leisureTypes ?? [],
  );
  // 只在已经有电脑绑定的同店休闲业态显示。未启用的店和桌球等其他台位保持原样。
  const machineTypes = new Set(spaces.filter((s) => s.lastState !== null && rules.leisureTypes?.includes(s.businessType)).map((s) => s.businessType));
  const moves = new Map<number, NonNullable<UsageBoardSpace['transfer']>>();
  if (machineTypes.size && open.size) {
    const active = await db<
      { spaceId: number; targetSpaceId: number; source: string; destination: string; done: boolean }[]
    >`SELECT r.space_id,r.target_space_id,a.code AS source,b.code AS destination,r.status='done' AS done
    FROM netcafe_requests r JOIN space_usages u ON u.id=r.usage_id AND u.store_id=r.store_id AND u.status='open'
    JOIN spaces a ON a.id=r.space_id AND a.store_id=r.store_id JOIN spaces b ON b.id=r.target_space_id AND b.store_id=r.store_id
    WHERE r.store_id=${currentStoreId()} AND r.kind='transfer' AND r.status IN ('accepted','done')`;
    for (const { spaceId, targetSpaceId, ...move } of active) {
      moves.set(spaceId, move);
      moves.set(targetSpaceId, move);
    }
  }
  const now = Date.now();
  return {
    businessTypes: rules.businessTypes,
    leisureTypes: rules.leisureTypes ?? [],
    spaces: spaces.map(({ lastSeenAt, lastState, conflictAt, ...sp }) => {
      const p = party.get(Number(sp.id));
      const report = lastState ? { lastSeenAt, lastState, conflictAt } : null;
      return {
        ...sp,
        ...(machineTypes.has(sp.businessType) ? { machine: netcafeIndicator(report, moves.get(sp.id)?.done ? !open.has(sp.id) : open.has(sp.id), now) } : {}),
        ...(moves.has(sp.id) ? { transfer: moves.get(sp.id)! } : {}),
        priced: p ? chargedSnapshot(p) : pricingOf(rules, sp.businessType) !== null || catalog.has(Number(sp.id)),
        pricing: p ? null : (views.get(sp.businessType) ?? null),
        catalog: p ? null : (catalog.get(Number(sp.id)) ?? null),
        partyTiers: p?.plan.mode === 'package' ? p.plan.tiers.map((t) => ({ hours: t.hours, price: t.price })) : null,
        pricePlan: p ? usagePlanView(p) : null,
        usage: open.get(sp.id) ?? null,
      };
    }),
  };
}

/** 找「这一天结束的」时，开单日最多往前翻几天（走开单日的索引，不翻全表；一台开一个月不结束的没有） */
const LIST_BACK_DAYS = 31;

/**
 * 一个营业日的使用单：这一天开的，加上这一天结束的。只按开单那天取的话，换日以前开、换日以后才结束的台（05:50 开、06:20 结束），
 * 休闲娱乐页「今天结束的」里没有，收了多少钱当天看不到（试营业前排查，2026-12-31）；按开单那天查照旧有它
 */
export async function listUsages(deps: Pick<Deps, 'sql' | 'config'>, date: string, spaceId?: number): Promise<UsageDetail[]> {
  const { businessDayStartHour } = await loadSettings(deps.sql);
  const startOf = (d: string) => businessDayStart(d, deps.config.timezone, businessDayStartHour);
  return readUsages(deps.sql, { day: { date, from: startOf(date), to: startOf(shiftDate(date, 1)) }, ...(spaceId ? { spaceId } : {}) });
}

// ───────────────────────── 开单 ─────────────────────────

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');
const TAG_REQUIRED = '请填写使用人的手牌号：使用人要先在前台接待、买门票，再开单';
const OTHER_TAG = z
  .string('牌号格式不正确（例如 A023、1088）')
  .transform((v) => normalizeTagCode(v))
  .pipe(z.string().min(1, '登记的手牌不能为空').regex(TAG_CODE_PATTERN, '牌号格式不正确（例如 A023、1088）'));

export const OpenUsageInput = z
  .object({
    clientKey,
    spaceId: z.number('请选择房间').int().positive('请选择房间'),
    /** 使用人：在店客人的手牌号（费用挂在他的手牌账单上） */
    tagCode: tagCodeInput(TAG_REQUIRED),
    guests: z.number('请填写人数').int('人数必须是整数').min(1, '至少 1 人').max(MAX_USAGE_GUESTS, `最多 ${MAX_USAGE_GUESTS} 人`).default(1),
    note: z.string().trim().max(MAX_USAGE_NOTE, `备注最多 ${MAX_USAGE_NOTE} 字`).default(''),
    /** 8.1.37：这间房一小时内有预订、确认仍要现场开单（记进审计）；不带时与升级前的请求相同 */
    useReserved: z.boolean().optional(),
    /** 房间价格表 5e-3a（FJ10）：按价格表收的轰趴房开单选的档（几小时）；别的房不用带 */
    tierHours: z.number('档不正确').int('档不正确').positive('档不正确').max(240, '档不正确').optional(),
    /**
     * 店主 2026-12-21（docs/CRM_ROOM_FLOW.md 第 76 节）：棋牌房、轰趴房开房时一并登记的房里别的客人（按登记先后，不挂房费；主手牌是 tagCode）。
     * 与开单同一个事务：要么都登记上，要么一张都不开。不带时与升级前的请求相同
     */
    otherTags: z
      .array(OTHER_TAG)
      .min(1, '一并登记的手牌不能是空的')
      .max(MAX_USAGE_GUESTS - 1, `一次最多登记 ${MAX_USAGE_GUESTS} 张手牌`)
      .optional(),
  })
  .superRefine((v, c) => {
    if (!v.otherTags) return;
    const seen = new Set<string>([v.tagCode]);
    for (const t of v.otherTags) {
      if (seen.has(t)) c.addIssue({ code: 'custom', path: ['otherTags'], message: `手牌 ${t} 登记了两次，请核对` });
      seen.add(t);
    }
    // 待确认（第 76 节）：人数不少于登记的手牌数
    if (v.guests < seen.size) c.addIssue({ code: 'custom', path: ['guests'], message: `登记了 ${seen.size} 张手牌，人数至少 ${seen.size}` });
  });

export async function openUsage(deps: Deps, raw: unknown, ctx: OpContext): Promise<UsageDetail> {
  const input = parse(OpenUsageInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest(payload);
  const run = await runIdempotent(deps, { key, opType: 'usage_open', requestHash }, async (tx) => {
    const usageId = await openUsageTx(tx, deps, payload, key, ctx, { guardBookings: true });
    await saveKey(tx, key, 'usage_open', requestHash, usageId, ctx.actor.id);
    return usageId;
  });
  return getUsage(deps.sql, run.refId);
}

/**
 * 开单（调用方的事务里；前台开单经 openUsage 的幂等外壳，预约到店经 bookings.ts）：返回使用单编号。
 * 锁：来访（FOR NO KEY UPDATE；带 otherTags 的连同一并登记的几位，id 升序）→ 空间一行 → 这一单的几段 → 当前位置
 */
export async function openUsageTx(
  tx: Tx,
  deps: Deps,
  input: { spaceId: number; tagCode: string; guests: number; note: string; useReserved?: boolean; tierHours?: number; otherTags?: string[] },
  key: string,
  ctx: OpContext,
  options: { guardBookings?: boolean; bookedMinutes?: number } = {},
): Promise<number> {
  const at = ctx.at ?? new Date();
  const rules = await loadUsageRules(tx);
  // ① 来访（FOR NO KEY UPDATE：开单不改来访，但要挡住同时结账、撤销；8.3.47 休1 起不再用共享锁——同一张手牌同时开两台的两笔在这里排队，
  //    后一笔锁住以后才查得到前一笔开的那一台。不挡外键检查，挂账、写明细照常）
  //    店主 2026-12-21（第 76 节）：棋牌房、轰趴房开房时一并登记的几位（otherTags）同一步按 id 升序一起锁，与加人（来访 → 使用单）同一个方向
  const others = input.otherTags ?? [];
  const tags = [input.tagCode, ...others];
  const peeks = await tx<{ id: number; code: string }[]>`
    SELECT v.id, t.code FROM visits v JOIN hand_tags t ON t.id = v.tag_id WHERE t.code IN ${tx(tags)} AND v.status = 'open' AND t.store_id = ${currentStoreId()}`;
  const idOf = new Map(peeks.map((p) => [p.code, Number(p.id)]));
  if (!idOf.has(input.tagCode)) throw conflict('TAG_NOT_IN_STORE', `手牌 ${input.tagCode} 没有在店客人，请核对牌号；使用人要先在前台接待、买门票，再开单`);
  const missing = others.filter((t) => !idOf.has(t));
  if (missing.length) throw conflict('TAG_NOT_IN_STORE', `手牌 ${missing.join('、')} 没有在店客人，请核对牌号；客人要先在前台接待、买门票，再登记进房`, { tagCodes: missing });
  const lockedVisits = await tx<{ id: number; visitNo: string; billId: number; status: string }[]>`
    SELECT id, visit_no, bill_id, status FROM visits WHERE id IN ${tx([...new Set(idOf.values())])} ORDER BY id FOR NO KEY UPDATE`;
  const visitOf = new Map(lockedVisits.map((v) => [Number(v.id), v]));
  const visit = visitOf.get(idOf.get(input.tagCode)!);
  if (visit!.status !== 'open') throw conflict('VISIT_CLOSED', `来访 ${visit!.visitNo} 已${visit!.status === 'settled' ? '结账离店' : '撤销'}，不能开单`);
  // 8.2.7：锁牌外出的客人不能开单（来访已加锁，与锁牌串行）；一并登记的几位也一样（与加人同一个核对）
  await assertVisitWritable(tx, visit!.id, input.tagCode);
  const otherIds = others.map((t) => idOf.get(t)!);
  for (const [i, id] of otherIds.entries()) {
    const v = visitOf.get(id)!;
    if (v.status !== 'open') throw conflict('VISIT_CLOSED', `手牌 ${others[i]} 的来访 ${v.visitNo} 已${v.status === 'settled' ? '结账离店' : '撤销'}，不能登记进房`);
    await assertVisitWritable(tx, id, others[i]);
  }
  // ② 空间一行（与空间台账的停用、改业态串行；不挡外键检查）
  const [space] = await tx<{ id: number; code: string; displayName: string; businessType: string; active: boolean; sellable: boolean }[]>`
    SELECT id, code, display_name, business_type, active, sellable FROM spaces WHERE id = ${input.spaceId} AND store_id = ${currentStoreId()} FOR NO KEY UPDATE`;
  if (!space) throw notFound('空间不存在，请刷新后重试');
  if (!rules.businessTypes.includes(space.businessType)) {
    throw unprocessable(
      'USAGE_NOT_ALLOWED',
      `${space.code}（${space.businessType}）不按「开单即占用」算${rules.businessTypes.length ? `，能开单的业态：${rules.businessTypes.join('、')}` : '；后台还没设能开单的业态'}`,
    );
  }
  if (!space.active || !space.sellable) throw conflict('SPACE_INACTIVE', `${space.code} 在空间台账里停用或不可售，不能开单，请换一间`);
  // 房态中心（8.1.15）：维修中的房间不能开单（设维修时也锁这一行，两边排队）
  await assertSpaceNotInMaintenance(tx, space.id, space.code);
  // 店主 2026-12-18：占用的房间不能开单、计费，取消占用以后才能用
  await assertSpaceNotBlocked(tx, space.id, space.code);
  // 照价格表收的房（JG59，不看「新房费计价」开关）：记下这一刻价格表那一行的收法快照（只读价格表，不加锁）；
  // 只卖套餐的轰趴房开单选一档（5e-3a，FJ10），预约到店没问档的照预约时长取盖得住的最短一档（待确认的默认做法）
  const party = (await partyPlansOf(tx, [space.id], rules.leisureTypes ?? [])).get(Number(space.id)) ?? null;
  let tierHours: number | null = null;
  if (party?.plan.mode === 'package') {
    tierHours = input.tierHours ?? (options.bookedMinutes !== undefined ? tierForMinutes(party.plan, options.bookedMinutes) : null);
    const tiers = party.plan.tiers.map((t) => t.hours);
    if (tierHours === null || !tiers.includes(tierHours)) {
      throw unprocessable(
        'USAGE_TIER',
        `${space.code} 按价格表只卖套餐：开单先选一档（${[...tiers]
          .sort((a, b) => a - b)
          .map((h) => `${h} 小时`)
          .join('、')}）`,
      );
    }
  }
  // 手牌写现在房费挂的那张（主手牌、付费人）：换过人的，开单那张可能已经结账走了（试营业前排查，2026-12-31：预约到店时仍写走了的那张，找不到人）
  const [busy] = await tx<{ usageNo: string; tagCode: string }[]>`
    SELECT u.usage_no, h.code AS tag_code FROM space_usages u JOIN visits v ON v.id = coalesce(${payerVisitSql(tx)}, u.visit_id) JOIN hand_tags h ON h.id = v.tag_id
    WHERE u.status = 'open' AND u.store_id=${currentStoreId()} AND (u.space_id = ${space.id} OR u.id IN (
      SELECT r.usage_id FROM netcafe_requests r WHERE r.store_id=${currentStoreId()} AND r.target_space_id=${space.id} AND r.kind='transfer' AND r.status IN ('accepted','done')
    ))`;
  if (busy) throw conflict('USAGE_TAKEN', `${space.code} 正在使用（${busy.usageNo}，手牌 ${busy.tagCode}），先结束这张再开单`);
  // 8.3.47（休1，店主按原型定）：一张手牌在「休闲娱乐」业态（台位 leisureTypes 与按人按小时房型互通）里同时只开一台；
  // 5e-3b 起加进别人那一台（按人按小时）的也算，付费人先走后不再占原房；别的业态（派对房等）照旧不管
  const leisure = await leisureExclusiveTypesOf(tx, rules.leisureTypes ?? []);
  // 第 76 节：开房时一并登记几位只给开房计时房（棋牌房、轰趴房……，与加人同一个口径）；按人按小时的各自从登记起计时，开单后再「加人」
  if (others.length && party?.plan.mode === 'person') {
    throw unprocessable('USAGE_OTHERS_PERSON', `${space.code} 按人按小时收：开单只登记开单的那位，别的客人开单后「加人」，各自从登记起计时`);
  }
  if (others.length && !usageHostsGuests(space.businessType, leisure)) {
    throw unprocessable('USAGE_NOT_PERSON', `${space.code}（${space.businessType}）一台一张手牌：开单只登记使用人一位`);
  }
  if (leisure.includes(space.businessType) || party?.plan.mode === 'person') {
    const [mine] = await tx<{ usageNo: string; spaceCode: string }[]>`
      SELECT u.usage_no, sp.code AS space_code FROM space_usages u JOIN spaces sp ON sp.id = u.space_id
      WHERE u.status = 'open'
        AND (${leisure.length ? tx`sp.business_type IN ${tx(leisure)} OR` : tx``} (u.price->'plan'->>'mode') = 'person')
        AND (
          EXISTS (SELECT 1 FROM space_usage_guests g WHERE g.usage_id = u.id AND g.visit_id = ${visit!.id} AND g.left_at IS NULL)
          OR (u.visit_id = ${visit!.id} AND NOT EXISTS (SELECT 1 FROM space_usage_guests g WHERE g.usage_id = u.id))
        )
      ORDER BY u.id LIMIT 1`;
    if (mine) {
      throw conflict('TAG_USAGE_OPEN', `手牌 ${input.tagCode} 已经在用一台了（${mine.spaceCode}，${mine.usageNo}），先结束那一台`, { spaceCode: mine.spaceCode, usageNo: mine.usageNo });
    }
  }
  // 8.1.37：现场开单（不是预约到店）让着已有的预订——这间房从现在起一小时内有还占着时段的预订，就提示；
  // 是预订的客人到了请从「预约」点到店开单，确认要占用的带 useReserved（记进审计）。
  // 选了档的轰趴房占到这一档结束：档里有预订的也先提示（试营业前排查，2026-12-31：原来只看一小时，下午开 12 小时档、晚上那间已经有人约，没有任何提醒）
  let reserved: { bookingNo: string; startsAt: Date } | undefined;
  if (options.guardBookings) {
    [reserved] = await tx<{ bookingNo: string; startsAt: Date }[]>`
      SELECT booking_no, starts_at FROM bookings
      WHERE space_id = ${space.id} AND status IN ${tx(ACTIVE_BOOKING_STATUSES)}
        AND starts_at < ${new Date(at.getTime() + Math.max(1, tierHours ?? 0) * 60 * 60_000)} AND ends_at > ${at}
      ORDER BY starts_at LIMIT 1`;
    if (reserved && !input.useReserved) {
      const from = new Date(reserved.startsAt);
      const when = from.getTime() < at.getTime() + 60 * 60_000 ? '一小时内有预订' : `${clockIn(deps.config.timezone, from)} 有预订，开 ${tierHours} 小时档会撞上`;
      throw conflict('SPACE_BOOKED', `${space.code} ${when}（${reserved.bookingNo}）：是预订的客人到了，请在「预约」里点到店开单；确认要现场占用请勾选「占用已预订的房间」`, {
        bookingNo: reserved.bookingNo,
      });
    }
  }
  const date = await businessDate(tx, deps, at);
  const usageNo = await nextDocNo(tx, 'space_usage', 'SY', date);
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO space_usages (usage_no, space_id, visit_id, bill_id, guests, note, business_date, opened_at, opened_by, open_key, price, price_tier_hours)
    VALUES (${usageNo}, ${space.id}, ${visit!.id}, ${visit!.billId}, ${input.guests}, ${input.note}, ${date}, ${at}, ${ctx.actor.id}, ${key},
            ${party ? tx.json(party as never) : null}, ${tierHours})
    RETURNING id`;
  const usageId = row!.id;
  // 5e-3b：按人按小时的房，开单的那位是第一段、默认付费人（JG8）
  if (party?.plan.mode === 'person') await addGuestTx(tx, { usageId, visitId: visit!.id, payer: true, at, staffId: ctx.actor.id });
  else if (otherIds.length) {
    // 第 76 节：开房计时房一并登记的——主手牌一段（付费人），别的客人各一段（不挂房费），都从开单起；与第一次加人补上的那一段同一个样子
    await addGuestTx(tx, { usageId, visitId: visit!.id, payer: true, at, staffId: ctx.actor.id });
    for (const id of otherIds) await addGuestTx(tx, { usageId, visitId: id, payer: false, at, staffId: ctx.actor.id });
  }
  // 实时位置：使用人在那间房（一并登记的几位也在）
  await locateUsage(tx, visit!.id, space.id, usageId, { at, staffId: ctx.actor.id });
  await onNetcafeOpen(tx, deps, space, usageId, key, ctx.actor.id);
  for (const id of otherIds) await locateUsage(tx, id, space.id, usageId, { at, staffId: ctx.actor.id });
  await auditOp(tx, ctx, {
    action: 'usage_open',
    targetType: 'space_usage',
    targetId: usageId,
    detail: {
      usageNo,
      space: space.code,
      tagCode: input.tagCode,
      guests: input.guests,
      ...(others.length ? { otherTags: others } : {}),
      ...(input.note ? { note: input.note } : {}),
      ...(reserved ? { usedReserved: reserved.bookingNo } : {}),
    },
    businessDate: date,
  });
  return usageId;
}

// ───────────────────────── 结束、撤单 ─────────────────────────

interface LockedUsage {
  id: number;
  usageNo: string;
  spaceId: number;
  visitId: number;
  status: 'open' | 'closed' | 'cancelled';
  openedBy: number;
  openedAt: string;
  spaceCode: string;
  businessType: string;
}

async function lockUsage(tx: Tx, id: number): Promise<LockedUsage> {
  const [u] = await tx<LockedUsage[]>`
    SELECT u.id, u.usage_no, u.space_id, u.visit_id, u.status, u.opened_by, u.opened_at, sp.code AS space_code, sp.business_type
    FROM space_usages u JOIN spaces sp ON sp.id = u.space_id WHERE u.id = ${id} AND u.store_id = ${currentStoreId()} FOR UPDATE OF u`;
  if (!u) throw notFound('使用单不存在');
  if (u.status !== 'open') {
    throw conflict('USAGE_CLOSED', `使用单 ${u.usageNo}（${u.spaceCode}）已${u.status === 'cancelled' ? '撤单' : '结束'}，请刷新`);
  }
  return u;
}

export const EndUsageInput = z.object({ clientKey });

export interface TerminalEnd {
  machineId: number;
  bindingVersion: number;
  verify: (tx: Tx, spaceId: number) => Promise<void>;
}

export function endRequestHash(id: number, terminal?: Pick<TerminalEnd, 'machineId' | 'bindingVersion'>) {
  return hashRequest(terminal ? { id, machineId: terminal.machineId, bindingVersion: terminal.bindingVersion } : { id });
}

export async function endUsage(deps: Deps, id: number, raw: unknown, ctx: OpContext, terminal?: TerminalEnd): Promise<UsageDetail> {
  const input = parse(EndUsageInput, raw);
  const requestHash = endRequestHash(id, terminal);
  await runIdempotent(deps, { key: input.clientKey, opType: 'usage_end', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    // 计费的：先锁来访、账单（与结账同一个顺序：来访 → 账单 → 使用单），再锁使用单
    const [peek] = await tx<{ visitId: number; spaceId: number; businessType: string; snapshot: UsagePriceSnapshot | null; tierHours: number | null }[]>`
      SELECT u.visit_id, u.space_id, sp.business_type, u.price AS snapshot, u.price_tier_hours AS tier_hours
      FROM space_usages u JOIN spaces sp ON sp.id = u.space_id WHERE u.id = ${id} AND u.store_id = ${currentStoreId()}`;
    if (!peek) throw notFound('使用单不存在');
    // 照价格表开的（5e-3a 轰趴房、JG59 按小时与不收的）照开单那一刻的快照收（快照开单以后不变，在价目表、业态计费之前）；不收的不挂房费
    const person = peek.snapshot?.plan.mode === 'person' ? peek.snapshot : null;
    const snapshot = peek.snapshot && !person ? { price: peek.snapshot, tierHours: peek.tierHours === null ? null : Number(peek.tierHours) } : null;
    const charged = snapshot !== null && chargedSnapshot(snapshot.price);
    // 5e-3b：按人按小时的挂付费人（能改，不一定是开单的那位）；店主 2026-12-20 起开房计时房挂主手牌（能换，没加过人的是开单的那位）
    const payer = (await payerOf(tx, id)) ?? Number(peek.visitId);
    const usageRules = snapshot || person ? null : await loadUsageRules(tx);
    const pricing = usageRules && pricingOf(usageRules, peek.businessType);
    // 价目表「轰趴房」写了这间的房号的，按那几档算，在业态计费之前（只读价目表，不加锁）；已纳入价格表的只收尾改动以前开的
    const catalog = usageRules && ((await partyRoomViews(tx, [Number(peek.spaceId)], 'running', usageRules)).get(Number(peek.spaceId)) ?? null);
    let billId: number | null = null;
    let visit: LockedVisit | null = null;
    // 5e-3b-2（JG44）：按人按小时的每一段挂自己或付费人——锁付费人与要挂自己的那几位（来访 id 升序，再账单 id 升序）
    let bandBills: Map<number, BandBill> | null = null;
    if (person) {
      const locked = await lockVisits(tx, bandTargets(await bandsOf(tx, id), payer));
      visit = locked.get(payer)!;
      bandBills = await lockBandBills(tx, [...locked.values()]);
      billId = bandBills.get(payer)!.billId;
    } else if (pricing || catalog || charged) {
      visit = (await lockVisits(tx, [payer])).get(payer)!;
      const [bill] = await tx<{ id: number; status: string }[]>`SELECT id, status FROM bills WHERE id = ${visit.billId} FOR UPDATE`;
      if (bill!.status !== 'open') throw conflict('BILL_CLOSED', '使用人的账单已结束，不能再挂房费，请刷新');
      billId = Number(bill!.id);
    }
    const u = await lockUsage(tx, id);
    // 来访、账单、使用单锁住后，机位下机再锁电脑核对这次绑定。员工结束不经过机位。
    if (terminal) await terminal.verify(tx, Number(u.spaceId));
    // 5e-3b（Codex #784）：换付费人与结束同时到时，锁了使用单以后再看一次付费人——变了的整笔拒绝，刷新后再结束（锁的是旧付费人的来访、账单）；
    // 开房计时房换主手牌同一条
    if (((await payerOf(tx, id)) ?? Number(peek.visitId)) !== payer) {
      throw conflict('USAGE_PAYER_MOVED', `${u.spaceCode} 刚换了${person ? '付费人' : '主手牌'}，请刷新后再结束`);
    }
    // 5e-3b-2：锁了使用单以后再看一次要挂谁（加人、移出、买了门票）：多出来没锁的整笔拒绝，刷新后再结束
    if (person && bandTargets(await bandsOf(tx, id), payer).some((t) => !bandBills!.has(t))) {
      throw conflict('USAGE_GUESTS_MOVED', `${u.spaceCode} 房里的客人刚有变动，请刷新后再结束`);
    }
    // 5e-3b：房里还在的几段都停在结束那一刻（按人按小时的先停再按段挂房费），每位客人的位置都离开这间房；开房计时房登记的客人同样离开
    const stayed = ((await guestsOf(tx, [id])).get(id) ?? []).filter((g) => g.leftAt === null);
    if (stayed.length) await closeGuestsTx(tx, id, 'end', at, ctx.actor.id);
    const date = await businessDate(tx, deps, at);
    await tx`
      UPDATE space_usages SET status = 'closed', closed_at = greatest(opened_at, ${at}), closed_by = ${ctx.actor.id}, close_kind = 'end'
      WHERE id = ${id}`;
    const charge = { usage: u, billId: billId!, visit, at, date, key: input.clientKey, actor: ctx.actor };
    const fee =
      billId === null
        ? null
        : person
          ? await chargePersonUsage(tx, { ...charge, plan: person.plan, payer, bills: bandBills! })
          : charged
            ? await chargePricedUsage(tx, { ...charge, ...snapshot! })
            : snapshot
              ? null
              : catalog
                ? await chargeCatalogUsage(tx, { ...charge, catalog })
                : pricing
                  ? await chargeUsage(tx, { ...charge, pricing })
                  : null;
    await leaveUsages(tx, stayed.length ? stayed.map((g) => ({ id, visitId: g.visitId, spaceId: u.spaceId })) : [{ id, visitId: u.visitId, spaceId: u.spaceId }], { at, staffId: ctx.actor.id });
    await saveKey(tx, input.clientKey, 'usage_end', requestHash, id, ctx.actor.id);
    await auditOp(tx, ctx, {
      action: 'usage_end',
      targetType: 'space_usage',
      targetId: id,
      detail: {
        ...(terminal ? { netcafeMachineId: terminal.machineId } : {}),
        usageNo: u.usageNo,
        space: u.spaceCode,
        ...(fee ? { minutes: fee.minutes, chargedMinutes: fee.chargedMinutes, fee: fee.amount, openFee: fee.openFee } : {}),
        ...(payer !== Number(u.visitId) ? { payerVisitId: payer } : {}),
        ...(fee && 'tiers' in fee ? (snapshot || person ? { priceTable: true, tiers: fee.tiers } : { catalog: catalog!.name, tiers: fee.tiers }) : {}),
      },
      businessDate: date,
    });
    return id;
  });
  return getUsage(deps.sql, id);
}

/**
 * 结束计费的使用单时挂房费（来访、账单、使用单都已锁）：按实际用了多久（开单到结束，分钟向下取整）算，
 * 房费按计费单位记一条明细（数量 = 几个单位），开台费记一条；账单合计跟着加；space_usage_charges 记下来。
 * 房费、开台费项目已停用的拒绝（请到后台改计费）
 */
async function chargeUsage(tx: Tx, a: UsageCharge & { pricing: UsagePricing }): Promise<{ minutes: number; chargedMinutes: number; amount: number; openFee: number }> {
  const { usage, pricing } = a;
  const minutes = Math.max(0, Math.floor((a.at.getTime() - new Date(usage.openedAt).getTime()) / 60_000));
  const items = await loadPricedItems(tx, [pricing.feeItemId, ...(pricing.openFeeItemId ? [pricing.openFeeItemId] : [])]);
  const priceOf = (itemId: number, what: string) => {
    const item = items.get(itemId);
    const tier = item ? defaultTier(item.prices) : null;
    const price = item && tier ? tierPrice(item.prices, tier) : null;
    if (!item || !item.active || !tier || price === null) {
      throw conflict('USAGE_PRICE_ITEM', `${usage.spaceCode} 的${what}项目已停用或没有价格，请店主到后台「房间 → 规则 → 派对房等」改计费后再结束`);
    }
    return { item, tier, price };
  };
  const fromItem = priceOf(pricing.feeItemId, '房费');
  // 手填的房费价格（2026-12-07）在先；项目只决定记到哪个部门
  const feeItem = { ...fromItem, price: pricing.hourPrice ?? fromItem.price };
  const lines: UsageChargeLine[] = [];
  // 第 3 批 3d-4（FJ55）：只卖套餐、或满额转下来按套餐更省的：套餐一条（几档合在一起），套餐以后按段接着收的另一条；与页面估算同一个算法
  const pkg = usagePackageFee(minutes, pricing, feeItem.price);
  // 8.2.20 基础价 + 加钟：基础价一条（含起步时长），起步以后的加钟另一条（数量 = 几个计费单位，超过 99 合成一行）
  const block = !pkg && pricing.extraPrice != null ? blockUsageFee(minutes, pricing, feeItem.price, pricing.extraPrice) : null;
  const fee = pkg ? { amount: pkg.amount, chargedMinutes: pkg.chargedMinutes } : block ? { amount: block.amount, chargedMinutes: block.chargedMinutes } : usageFee(minutes, pricing, feeItem.price);
  if (pkg) {
    const hours = pkg.packages.reduce((n, x) => n + x.hours * x.count, 0);
    lines.push({
      kind: 'fee',
      itemId: feeItem.item.id,
      tier: feeItem.tier,
      name: usageLineName(usage.businessType, usage.spaceCode, usagePackagesText(pkg.packages)),
      unitPrice: pkg.packageAmount,
      quantity: 1,
      amount: pkg.packageAmount,
      charged: hours * 60,
    });
    if (pkg.tailAmount > 0) {
      const perStep = pkg.tailSteps <= 99;
      lines.push({
        kind: 'extra',
        itemId: feeItem.item.id,
        tier: feeItem.tier,
        name: usageLineName(usage.businessType, usage.spaceCode, perStep ? `套餐后（每 ${pricing.stepMinutes} 分钟）` : `套餐后（${durationText(pkg.tailSteps * pricing.stepMinutes)}）`),
        unitPrice: perStep ? pkg.tailUnit : pkg.tailAmount,
        quantity: perStep ? pkg.tailSteps : 1,
        amount: pkg.tailAmount,
        charged: pkg.tailSteps * pricing.stepMinutes,
      });
    }
  } else if (block) {
    if (block.basePrice > 0) {
      lines.push({
        kind: 'fee',
        itemId: feeItem.item.id,
        tier: feeItem.tier,
        name: usageLineName(usage.businessType, usage.spaceCode, `${durationText(pricing.minMinutes)}`),
        unitPrice: block.basePrice,
        quantity: 1,
        amount: block.basePrice,
        charged: pricing.minMinutes,
      });
    }
    if (block.extraAmount > 0) {
      const perStep = block.extraSteps <= 99;
      lines.push({
        kind: 'extra',
        itemId: feeItem.item.id,
        tier: feeItem.tier,
        name: usageLineName(usage.businessType, usage.spaceCode, perStep ? `加钟（每 ${pricing.stepMinutes} 分钟）` : `加钟（${durationText(block.extraSteps * pricing.stepMinutes)}）`),
        unitPrice: perStep ? pricing.extraPrice! : block.extraAmount,
        quantity: perStep ? block.extraSteps : 1,
        amount: block.extraAmount,
        charged: block.extraSteps * pricing.stepMinutes,
      });
    }
  } else if (fee.amount > 0 && 'steps' in fee) {
    // 数量最多 99：超长的（计费单位很小、用了一整天）合成一行
    const perStep = fee.steps <= 99 && fee.unitPrice > 0;
    lines.push({
      kind: 'fee',
      itemId: feeItem.item.id,
      tier: feeItem.tier,
      // 8.0.8（A03）：名称带房型和房间（「宠物轰趴房 X202 房费（每 30 分钟）」），与实开的房间一致
      name: usageLineName(usage.businessType, usage.spaceCode, perStep ? `房费（每 ${pricing.stepMinutes} 分钟）` : `房费（${durationText(fee.chargedMinutes)}）`),
      unitPrice: perStep ? fee.unitPrice : fee.amount,
      quantity: perStep ? fee.steps : 1,
      amount: fee.amount,
      charged: fee.chargedMinutes,
    });
  }
  let openFee = 0;
  if (pricing.openFeeItemId) {
    const o = priceOf(pricing.openFeeItemId, '开台费');
    if (o.price > 0) {
      openFee = o.price;
      lines.push({
        kind: 'open_fee',
        itemId: o.item.id,
        tier: o.tier,
        name: usageLineName(usage.businessType, usage.spaceCode, '开台费'),
        unitPrice: o.price,
        quantity: 1,
        amount: o.price,
        charged: 0,
      });
    }
  }
  await postUsageLines(tx, a, lines, minutes);
  return { minutes, chargedMinutes: fee.amount > 0 ? fee.chargedMinutes : 0, amount: fee.amount, openFee };
}

type UsageChargeLine = {
  kind: 'fee' | 'open_fee' | 'extra';
  itemId: number | null;
  tier: string | null;
  name: string;
  unitPrice: number;
  quantity: number;
  amount: number;
  charged: number;
};
type UsageCharge = {
  usage: LockedUsage;
  billId: number;
  /** 结账锁单（8.3.27）：要挂房费时按来访核对，锁着的先解锁；不收费的照常结束 */
  visit: Pick<LockedVisit, 'id' | 'billLockedAt' | 'visitNo'> | null;
  at: Date;
  date: string;
  key: string;
  actor: { id: number };
};

/** 按档收的房费合成一条明细（没有收银项目，部门按业态归）：tiers 写收了哪几档 */
const tierFeeLine = (usage: LockedUsage, tiers: string, amount: number, charged: number): UsageChargeLine => ({
  kind: 'fee',
  itemId: null,
  tier: null,
  name: usageLineName(usage.businessType, usage.spaceCode, `房费（${tiers}）`),
  unitPrice: amount,
  quantity: 1,
  amount,
  charged,
});

/**
 * 照价格表开的使用单（5e-3a 只卖套餐；JG59 起按小时的棋牌房、台位等也是），照开单那一刻的快照算——只卖套餐照选的档、超了自动升档、只升不降，
 * 按小时照起开、之后每小时、封顶（与计费单同一份算法 @shared/room-fee-run-quote）。
 * 来访、账单、使用单都已锁。记一条房费明细，不另收开台费；明细照旧记在使用单上（房型编码与营业额项由 5e-4b 在读取、报表时认，不改这里的写法）
 */
async function chargePricedUsage(
  tx: Tx,
  a: UsageCharge & { price: UsagePriceSnapshot; tierHours: number | null },
): Promise<{ minutes: number; chargedMinutes: number; amount: number; openFee: number; tiers: string }> {
  const { usage } = a;
  const minutes = Math.max(0, Math.floor((a.at.getTime() - new Date(usage.openedAt).getTime()) / 60_000));
  const q = await usagePriceQuote(tx, { price: a.price, tierHours: a.tierHours, openedAt: usage.openedAt, spaceCode: usage.spaceCode }, a.at);
  if (typeof q === 'string') throw conflict('USAGE_PRICE_PLAN', `${usage.spaceCode}：${q}`);
  const tiers = q.text.replace(/ = ¥.*$/, '');
  await postUsageLines(tx, a, q.amount > 0 ? [tierFeeLine(usage, tiers, q.amount, minutes)] : [], minutes);
  return { minutes, chargedMinutes: q.amount > 0 ? minutes : 0, amount: q.amount, openFee: 0, tiers };
}

/**
 * 房间价格表 5e-3b（JG8、第 4.5 节）：按人按小时，房里登记的每张手牌一段（从登记起算、移出停，结束时还在的已停在结束那一刻）。
 * 5e-3b-2（JG44）：一段一条，手牌上有门票的挂他自己、按他自己的门票随票结，没门票的照价挂付费人；带门票、先移出的那几段移出时已挂。
 * 来访、账单（付费人与要挂自己的那几位）、使用单都已锁。不另收开台费
 */
async function chargePersonUsage(
  tx: Tx,
  a: UsageCharge & { plan: UsagePriceSnapshot['plan']; payer: number; bills: ReadonlyMap<number, BandBill> },
): Promise<{ minutes: number; chargedMinutes: number; amount: number; openFee: number; tiers: string }> {
  const { usage } = a;
  const minutes = Math.max(0, Math.floor((a.at.getTime() - new Date(usage.openedAt).getTime()) / 60_000));
  const fee = await chargeBandsTx(tx, {
    usage,
    plan: a.plan,
    bands: await bandsOf(tx, usage.id),
    payerVisitId: a.payer,
    bills: a.bills,
    at: a.at,
    date: a.date,
    key: a.key,
    staffId: a.actor.id,
  });
  return { minutes, chargedMinutes: fee.chargedMinutes, amount: fee.amount, openFee: 0, tiers: fee.text };
}

/**
 * 轰趴房按价目表那几档（2026-12-11，RF52–RF54）：来访、账单、使用单都已锁。用了多久（开单到结束，分钟向下取整）落到哪几档由 partyRoomFee 定，
 * 记一条房费明细（名称写收了哪几档；价目表的档没有收银项目，部门按业态归，与业态计费的房费一样），不另收开台费
 */
async function chargeCatalogUsage(tx: Tx, a: UsageCharge & { catalog: PartyRoomPriceView }): Promise<{ minutes: number; chargedMinutes: number; amount: number; openFee: number; tiers: string }> {
  const { usage, catalog } = a;
  const minutes = Math.max(0, Math.floor((a.at.getTime() - new Date(usage.openedAt).getTime()) / 60_000));
  const fee = partyRoomFee(catalog.tiers, minutes, catalog.graceMinutes);
  if (!fee) throw conflict('USAGE_PRICE_ITEM', `${usage.spaceCode} 在价目表「${catalog.name}」里没有能用的价，请店主核对价目表后再结束`);
  const tiers = fee.parts.map((p) => (p.count > 1 ? `${p.label}×${p.count}` : p.label)).join('+');
  await postUsageLines(tx, a, [tierFeeLine(usage, tiers, fee.amount, fee.chargedMinutes)], minutes);
  return { minutes, chargedMinutes: fee.chargedMinutes, amount: fee.amount, openFee: 0, tiers };
}

/** 把算好的几行记到使用人的手牌账单上：明细、space_usage_charges、账单合计；休闲娱乐「免费」那几类随门票折成 0（WQ5） */
async function postUsageLines(tx: Tx, a: UsageCharge, lines: UsageChargeLine[], minutes: number) {
  const { usage } = a;
  if (lines.length > 0 && a.visit) assertBillUnlocked(a.visit);
  const posted: { lineId: number; amount: number }[] = [];
  for (const l of lines) {
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO bill_lines (bill_id, source, item_id, tier, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at)
      VALUES (${a.billId}, 'other', ${l.itemId}, ${l.tier}, ${l.name}, ${l.unitPrice}, ${l.quantity}, ${l.amount}, ${a.key}, ${a.date}, ${a.actor.id}, ${a.at})
      RETURNING id`;
    await tx`
      INSERT INTO space_usage_charges (usage_id, kind, line_id, minutes, charged_minutes)
      VALUES (${usage.id}, ${l.kind}, ${row!.id}, ${l.kind === 'open_fee' ? 0 : minutes}, ${l.charged})`;
    posted.push({ lineId: Number(row!.id), amount: l.amount });
  }
  if (lines.length > 0) {
    const total = lines.reduce((s, l) => s + l.amount, 0);
    await tx`UPDATE bills SET amount_cents = amount_cents + ${total}, line_count = line_count + ${lines.length} WHERE id = ${a.billId}`;
    // 畅玩券（WQ5）：休闲娱乐里「免费」的那几类随门票结（选了票种的客人；规则不生效的照价收）
    const pass = await loadPlayPass(tx);
    if (pass.active && pass.freeTypes.includes(usage.businessType)) {
      // 账挂在谁的账单上就看谁的票（按人按小时的是付费人，能换；5e-3b-1。按人免 JG42 在 5e-3b-2）
      await zeroForPlayPass(tx, pass, { visitId: a.visit ? Number(a.visit.id) : Number(usage.visitId), billId: a.billId, date: a.date, at: a.at, opKey: a.key, staffId: a.actor.id, lines: posted });
    }
  }
}

export const CancelUsageInput = z.object({
  clientKey,
  reason: z.string('请填写撤单原因（至少 2 个字）').trim().min(2, '请填写撤单原因（至少 2 个字）').max(200, '原因最多 200 字'),
});

/** 开错了撤单（写原因）：与作废明细同一条规则——前台只能撤自己开的、开单后一定时间内的，超出由店主处理；挂过的费用另到前台作废 */
export async function cancelUsage(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<UsageDetail> {
  const input = parse(CancelUsageInput, raw);
  const requestHash = hashRequest({ id, reason: input.reason });
  await runIdempotent(deps, { key: input.clientKey, opType: 'usage_cancel', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const u = await lockUsage(tx, id);
    assertCanFix(ctx.actor, u.openedBy, u.openedAt, await loadFrontdeskRules(tx), at, '这张使用单');
    await tx`
      UPDATE space_usages SET status = 'cancelled', closed_at = greatest(opened_at, ${at}), closed_by = ${ctx.actor.id}, close_kind = 'cancel',
             close_reason = ${input.reason}
      WHERE id = ${id}`;
    // 5e-3b：按人按小时的几段都停掉、不收（撤单只用于开错了），每位客人的位置都离开
    const stayed = ((await guestsOf(tx, [id])).get(id) ?? []).filter((g) => g.leftAt === null);
    await closeGuestsTx(tx, id, 'cancel', at, ctx.actor.id);
    await leaveUsages(tx, stayed.length ? stayed.map((g) => ({ id, visitId: g.visitId, spaceId: u.spaceId })) : [{ id, visitId: u.visitId, spaceId: u.spaceId }], { at, staffId: ctx.actor.id });
    await saveKey(tx, input.clientKey, 'usage_cancel', requestHash, id, ctx.actor.id);
    await auditOp(tx, ctx, {
      action: 'usage_cancel',
      targetType: 'space_usage',
      targetId: id,
      detail: { usageNo: u.usageNo, space: u.spaceCode, reason: input.reason },
      businessDate: await businessDate(tx, deps, at),
    });
    return id;
  });
  return getUsage(deps.sql, id);
}

/**
 * 使用人结账、撤销来访时一起结束他开着的使用单（在调用方已有的锁之后，按 id 升序锁）；
 * 8.1.15 起在这之前先结束他在服务房间里的登记单（room-state.ts；结账、撤销来访都只从这里走，不用各加一处）。
 * 位置不在这里处理：调用方接着清掉这几位客人的位置（离店）。返回结束的使用单号。
 */
export async function closeUsagesOfVisits(tx: Tx, visitIds: number[], kind: 'checkout' | 'visit_cancel', c: { at: Date; staffId: number }): Promise<string[]> {
  if (visitIds.length === 0) return [];
  // 房态中心（8.1.15）：这几位客人在服务房间里的登记单一起结束（房间转待清）——同一个时机，登记单排在使用单之前锁
  await closeRegistrationsOfVisits(tx, visitIds, kind, c);
  // 5e-3b：这几位在按人按小时使用单里的那一段——不是付费人的自动移出（结账）或停掉（撤销来访），不拦；是付费人的照下面「计费的先结束」。
  // 店主 2026-12-20 起开房计时房里登记的客人（不是主手牌）同样自动移出，主手牌照下面
  const guests = await leaveGuestsOfVisitsTx(tx, visitIds, kind, c);
  // 先只锁使用单（id 升序）；没有开着的就不再读房间（大多数结账没有使用单）。认付费人、主手牌（换了以后开单的那位走也不结束这一单）
  const open = await tx<{ id: number; usageNo: string; spaceId: number; snapshot: boolean; charged: boolean; others: number }[]>`
    SELECT u.id, u.usage_no, u.space_id, u.price IS NOT NULL AS snapshot, coalesce(u.price->'plan'->>'mode', 'free') <> 'free' AS charged,
           (SELECT count(*)::int FROM space_usage_guests g WHERE g.usage_id = u.id AND g.left_at IS NULL AND NOT g.payer) AS others
    FROM space_usages u
    WHERE u.status = 'open'
      AND (u.id IN ${tx(guests.payerUsageIds.length ? guests.payerUsageIds : [0])}
           OR (u.visit_id IN ${tx(visitIds)} AND NOT EXISTS (SELECT 1 FROM space_usage_guests g WHERE g.usage_id = u.id)))
    ORDER BY u.id FOR UPDATE OF u`;
  if (open.length === 0) return [];
  const spaces = new Map(
    (await tx<{ id: number; code: string; businessType: string }[]>`SELECT id, code, business_type FROM spaces WHERE id IN ${tx(open.map((u) => u.spaceId))}`).map((x) => [Number(x.id), x]),
  );
  const rows = open.map((u) => ({
    id: u.id,
    usageNo: u.usageNo,
    spaceId: Number(u.spaceId),
    spaceCode: spaces.get(Number(u.spaceId))?.code ?? '',
    businessType: spaces.get(Number(u.spaceId))?.businessType ?? '',
    snapshot: u.snapshot,
    charged: u.charged,
    others: Number(u.others),
  }));
  if (kind === 'checkout') {
    // 计费的业态（v0.7.28）、价目表「轰趴房」写了房号的（2026-12-11）、照价格表开的（JG59；价格表写「不收」的不拦）：
    // 结账前要先「结束使用」把房费挂上（不在这里自动结束，免得漏收）；撤销来访照旧直接结束、不收
    const rules = await loadUsageRules(tx);
    const catalog = await partyRoomViews(
      tx,
      rows.map((r) => r.spaceId),
      'running',
      rules,
    );
    const priced = rows.filter((r) => (r.snapshot ? r.charged : pricingOf(rules, r.businessType) !== null || catalog.has(r.spaceId)));
    if (priced.length > 0) {
      // 房里还有别的客人登记着的（店主 2026-12-20）：主手牌要先走、房间接着用的，先把主手牌换成房里另一位
      const stay = priced.some((r) => r.others > 0) ? '；房里别的客人还要接着用的，先在房态把主手牌换成他们中的一位' : '';
      throw conflict('USAGE_UNCHARGED', `${priced.map((r) => r.spaceCode).join('、')} 还在使用：这类房间按时长收房费，请先「结束使用」把房费挂到手牌账单上，再结账${stay}`, {
        usageIds: priced.map((r) => Number(r.id)),
      });
    }
  }
  await tx`
    UPDATE space_usages SET status = 'closed', closed_at = greatest(opened_at, ${c.at}), closed_by = ${c.staffId}, close_kind = ${kind}
    WHERE id IN ${tx(rows.map((r) => r.id))}`;
  // 主手牌结账、撤销来访结束了不计费的房（店主 2026-12-20）：房里登记着的别的客人一起停掉、离开这间房（主手牌自己的位置由调用方清）
  const left = await guestsOf(
    tx,
    rows.map((r) => Number(r.id)),
  );
  for (const r of rows) {
    const stayed = (left.get(Number(r.id)) ?? []).filter((g) => g.leftAt === null);
    if (!stayed.length) continue;
    await closeGuestsTx(tx, Number(r.id), kind === 'checkout' ? 'checkout' : 'cancel', c.at, c.staffId);
    await leaveUsages(
      tx,
      stayed.filter((g) => !visitIds.includes(g.visitId)).map((g) => ({ id: Number(r.id), visitId: g.visitId, spaceId: r.spaceId })),
      c,
    );
  }
  return rows.map((r) => r.usageNo);
}

// ───────────────────────── 收银台「结束并结账」（房间价格表 5e-4a） ─────────────────────────
// 门店打开「新房费计价」以后、照价格表开的（带价格快照：只卖套餐的轰趴房、JG59 起按小时的棋牌房与台位等，不是按人按小时、不收的）：收银台一步结束使用、结账。
// 结束要收的房费与「结束使用」同一个算法（usagePriceQuote），核对与结账都按结账这一刻算、算进付费那位的应收（与收银台算的房态房费一样
// 不打会员折扣、不进券的抵扣，待确认）；入账在结账事务里结束使用单、挂房费。畅玩券免费的那几类（WQ5）、按人按小时、旧价目 / 业态计费的照旧先结束。

/** 收银台结账核对：这几位客人能一步结束并结账的轰趴房、此刻结束要收的房费（只读，不加锁） */
export interface CashierUsageDue {
  usageId: number;
  usageNo: string;
  spaceCode: string;
  visitId: number;
  amount: number;
}

export async function cashierUsageDues(db: Db, visitIds: number[], at: Date): Promise<CashierUsageDue[]> {
  if (visitIds.length === 0) return [];
  // 店主 2026-12-20：挂现在的主手牌（换过的不再是开单那位）；visitId 是主手牌的来访
  const rows = await db<{ id: number; usageNo: string; visitId: number; spaceCode: string; businessType: string; openedAt: string; price: UsagePriceSnapshot; tierHours: number | null }[]>`
    SELECT * FROM (
      SELECT u.id, u.usage_no, ${payerVisitSql(db)} AS visit_id, sp.code AS space_code, sp.business_type, u.opened_at, u.price, u.price_tier_hours AS tier_hours
      FROM space_usages u JOIN spaces sp ON sp.id = u.space_id
      WHERE u.status = 'open' AND u.store_id = ${currentStoreId()}
        AND u.price IS NOT NULL AND coalesce(u.price->'plan'->>'mode', '') NOT IN ('person', 'free')
    ) x WHERE x.visit_id IN ${db(visitIds)}
    ORDER BY x.id`;
  if (rows.length === 0) return [];
  const pass = await loadPlayPass(db);
  const out: CashierUsageDue[] = [];
  for (const r of rows) {
    if (pass.active && pass.freeTypes.includes(r.businessType)) continue;
    const q = await usagePriceQuote(db, { price: r.price, tierHours: r.tierHours === null ? null : Number(r.tierHours), openedAt: r.openedAt, spaceCode: r.spaceCode }, at);
    if (typeof q === 'string') continue;
    out.push({ usageId: Number(r.id), usageNo: r.usageNo, spaceCode: r.spaceCode, visitId: Number(r.visitId), amount: q.amount });
  }
  return out;
}

/** 收银员确认「结束并结账」的使用单与当时看到的房费 */
export interface UsageCheckoutRequest {
  usageId: number;
  expectedFee: number;
}

/**
 * 结账事务里、来访与账单锁好以后、算应收时：收银员确认的就是此刻能一步结束的那几张、房费与看到的一样（只读，使用单在入账时才锁）。
 * 门店开关关着的拒绝（先「结束使用」）
 */
export async function planUsageCheckoutsTx(tx: Tx, a: { visitIds: number[]; requests: readonly UsageCheckoutRequest[]; at: Date }): Promise<CashierUsageDue[]> {
  const on = (await loadStoredRoomCenterRules(tx)).newRoomFee.enabled;
  if (a.requests.length === 0 && !on) return [];
  if (!on) throw unprocessable('USAGE_CHECKOUT_OFF', '收银台「结束并结账」要门店打开「新房费计价」以后才能用；请先「结束使用」把房费挂上，再结账');
  const dues = new Map((await cashierUsageDues(tx, a.visitIds, a.at)).map((d) => [d.usageId, d]));
  // 核对里已经算进应收、这次却没带上的（升级前的页面）：照旧拒，提示先结束使用（不然应收对不上报的是「金额变了」）
  const asked = new Set(a.requests.map((r) => r.usageId));
  const left = [...dues.values()].filter((d) => !asked.has(d.usageId));
  if (left.length) {
    throw conflict('USAGE_UNCHARGED', `${left.map((d) => d.spaceCode).join('、')} 还在使用：这类房间按时长收房费，请先「结束使用」把房费挂到手牌账单上，再结账`, {
      usageIds: left.map((d) => d.usageId),
    });
  }
  const plans: CashierUsageDue[] = [];
  for (const r of a.requests) {
    const d = dues.get(r.usageId);
    if (!d) throw conflict('USAGE_CHANGED', '要一起结束的房间刚有变化（结束了、换了人或不能一步结束），请刷新后重新核对');
    if (d.amount !== r.expectedFee) {
      throw conflict('USAGE_FEE_CHANGED', `${d.spaceCode} 结束要收的房费刚刚变为 ${formatYuan(d.amount)}（可能刚升了一档），请核对后重新确认`, { usageId: d.usageId, amount: d.amount });
    }
    plans.push(d);
  }
  return plans;
}

/**
 * 结账事务里、记收款之前（来访、账单已锁）：先结束这几位的登记单（与结账收尾同一个顺序：登记单在使用单之前），再按 id 升序锁使用单，
 * 照「结束使用」挂房费、结束、客人离开那间房；锁住以后再算一次，与算进应收的不一样整笔拒绝
 */
export async function endUsagesAtCheckoutTx(
  tx: Tx,
  plans: readonly CashierUsageDue[],
  a: { visitIds: number[]; billOf: (visitId: number) => number; at: Date; date: string; key: string; actor: { id: number }; ip?: string },
): Promise<void> {
  if (plans.length === 0) return;
  await closeRegistrationsOfVisits(tx, a.visitIds, 'checkout', { at: a.at, staffId: a.actor.id });
  for (const p of [...plans].sort((x, y) => x.usageId - y.usageId)) {
    const u = await lockUsage(tx, p.usageId);
    const [snap] = await tx<{ price: UsagePriceSnapshot; tierHours: number | null }[]>`SELECT price, price_tier_hours AS tier_hours FROM space_usages WHERE id = ${u.id}`;
    const tierHours = snap!.tierHours === null ? null : Number(snap!.tierHours);
    const q = await usagePriceQuote(tx, { price: snap!.price, tierHours, openedAt: u.openedAt, spaceCode: u.spaceCode }, a.at);
    // 锁了使用单以后再看一次主手牌（店主 2026-12-20：能换）：与核对时不一样的整笔拒绝
    const payer = (await payerOf(tx, u.id)) ?? Number(u.visitId);
    if (typeof q === 'string' || q.amount !== p.amount || payer !== p.visitId) {
      throw conflict('USAGE_FEE_CHANGED', `${u.spaceCode} 的房费刚有变化（或刚换了主手牌），请刷新后重新核对`);
    }
    const stayed = ((await guestsOf(tx, [u.id])).get(u.id) ?? []).filter((g) => g.leftAt === null);
    if (stayed.length) await closeGuestsTx(tx, u.id, 'end', a.at, a.actor.id);
    await tx`
      UPDATE space_usages SET status = 'closed', closed_at = greatest(opened_at, ${a.at}), closed_by = ${a.actor.id}, close_kind = 'end'
      WHERE id = ${u.id}`;
    const fee = await chargePricedUsage(tx, {
      usage: u,
      billId: a.billOf(p.visitId),
      // 结账里挂的：不再核对「结账锁单」（打单并锁单以后照样能结，锁在这笔结账里一并解开；Codex #808 P1）。单独「结束使用」照旧核对
      visit: null,
      at: a.at,
      date: a.date,
      key: a.key,
      actor: a.actor,
      price: snap!.price,
      tierHours,
    });
    await leaveUsages(tx, stayed.length ? stayed.map((g) => ({ id: u.id, visitId: g.visitId, spaceId: u.spaceId })) : [{ id: u.id, visitId: u.visitId, spaceId: u.spaceId }], {
      at: a.at,
      staffId: a.actor.id,
    });
    await auditOp(tx, a, {
      action: 'usage_end',
      targetType: 'space_usage',
      targetId: u.id,
      detail: { usageNo: u.usageNo, space: u.spaceCode, minutes: fee.minutes, chargedMinutes: fee.chargedMinutes, fee: fee.amount, openFee: 0, priceTable: true, tiers: fee.tiers, atCheckout: true },
      businessDate: a.date,
    });
  }
}

/** 这几位客人开着的使用单（结账预览里提示「结账后自动结束」） */
export async function openUsagesOf(db: Db, visitIds: number[], at = new Date()) {
  if (visitIds.length === 0) return [];
  const rows = await db<
    {
      usageId: number;
      usageNo: string;
      tagCode: string;
      spaceId: number;
      spaceCode: string;
      spaceName: string;
      businessType: string;
      openedAt: string;
      snapshot: UsagePriceSnapshot | null;
      tierHours: number | null;
    }[]
  >`
    SELECT u.id AS usage_id, u.usage_no, h.code AS tag_code, u.space_id, sp.code AS space_code, sp.display_name AS space_name, sp.business_type, u.opened_at,
           u.price AS snapshot, u.price_tier_hours AS tier_hours
    FROM space_usages u JOIN visits v ON v.id = ${payerVisitSql(db)} JOIN hand_tags h ON h.id = v.tag_id JOIN spaces sp ON sp.id = u.space_id
    WHERE u.status = 'open'
      AND ((u.visit_id IN ${db(visitIds)} AND NOT EXISTS (SELECT 1 FROM space_usage_guests g WHERE g.usage_id = u.id))
           OR u.id IN (SELECT g.usage_id FROM space_usage_guests g WHERE g.payer AND g.left_at IS NULL AND g.visit_id IN ${db(visitIds)}))
    ORDER BY h.code, sp.code`;
  // 5e-3b-2（JG44）：带门票、还在别人付费的按人按小时房里的同伴——那一段记在自己手牌上，结账前要先移出挂上
  const guestRows = await db<
    { usageId: number; usageNo: string; tagCode: string; spaceCode: string; spaceName: string; visitId: number; payerVisitId: number; joinedAt: Date; plan: UsagePriceSnapshot['plan'] }[]
  >`
    SELECT g.usage_id, u.usage_no, h.code AS tag_code, sp.code AS space_code, sp.display_name AS space_name, g.visit_id, p.visit_id AS payer_visit_id, g.joined_at, u.price->'plan' AS plan
    FROM space_usage_guests g JOIN space_usages u ON u.id = g.usage_id JOIN spaces sp ON sp.id = u.space_id
      JOIN visits v ON v.id = g.visit_id JOIN hand_tags h ON h.id = v.tag_id
      JOIN space_usage_guests p ON p.usage_id = g.usage_id AND p.payer AND p.left_at IS NULL
    WHERE g.visit_id IN ${db(visitIds)} AND NOT g.payer AND g.left_at IS NULL AND u.status = 'open' AND v.ticket_type_id IS NOT NULL
      AND coalesce(u.price->'plan'->>'mode', '') = 'person'
    ORDER BY h.code, sp.code`;
  const guests = [];
  for (const g of guestRows) {
    guests.push({
      usageId: Number(g.usageId),
      usageNo: g.usageNo,
      tagCode: g.tagCode,
      spaceCode: g.spaceCode,
      spaceName: g.spaceName,
      priced: true,
      guest: true,
      minutes: Math.max(0, Math.floor((at.getTime() - new Date(g.joinedAt).getTime()) / 60_000)),
      estimate: await bandShareOf(db, g.plan, Number(g.usageId), Number(g.payerVisitId), Number(g.visitId), at),
    });
  }
  if (rows.length === 0) return guests;
  const { rules, views, catalog } = await usageFeeViews(db, rows);
  const out = [];
  for (const { businessType, openedAt, spaceId, snapshot, tierHours, ...r } of rows) {
    const minutes = Math.max(0, Math.floor((at.getTime() - new Date(openedAt).getTime()) / 60_000));
    // 结账前核对：按此刻算的房费（结束时按结束那一刻再算一次）；与页面同一个算法，休闲娱乐的「基础价 + 加钟」也照它算（8.3.72）；
    // 价目表「轰趴房」写了房号的按那几档（2026-12-11）；5e-3a 按价格表开的照开单的快照
    if (snapshot?.plan.mode === 'person') {
      // 5e-3b：按人按小时，结账预览只列这几位是付费人的那几张；5e-3b-2 起估的是挂付费人的那几段（自己那段与没门票的），带门票的同伴记自己手牌
      const payer = (await payerOf(db, Number(r.usageId))) ?? 0;
      out.push({ ...r, usageId: Number(r.usageId), priced: true, minutes, estimate: await bandShareOf(db, snapshot.plan, Number(r.usageId), payer, payer, at) });
      continue;
    }
    if (snapshot) {
      // 照价格表开的（只卖套餐、JG59 起按小时、不收的）：照快照算；不收的不拦、估 0
      const q = await usagePriceQuote(db, { price: snapshot, tierHours: tierHours === null ? null : Number(tierHours), openedAt, spaceCode: r.spaceCode }, at);
      out.push({ ...r, usageId: Number(r.usageId), priced: chargedSnapshot(snapshot), minutes, estimate: typeof q === 'string' ? null : q.amount });
      continue;
    }
    const v = views.get(businessType);
    const c = catalog.get(Number(spaceId));
    out.push({
      ...r,
      usageId: Number(r.usageId),
      priced: pricingOf(rules, businessType) !== null || !!c,
      minutes,
      estimate: c ? (partyRoomFee(c.tiers, minutes, c.graceMinutes)?.amount ?? null) : v ? usageEstimate(minutes, v) : null,
    });
  }
  return [...out, ...guests];
}

/** 空间里开着的使用单（空间台账停用、改业态前核对） */
export async function openUsageIn(tx: Tx, spaceId: number) {
  const [row] = await tx<{ usageNo: string }[]>`SELECT usage_no FROM space_usages WHERE space_id = ${spaceId} AND status = 'open'`;
  return row ?? null;
}

// ───────────────────────── 自检 ─────────────────────────

/**
 * 开着的使用单房费挂的那位（主手牌、付费人；没加过人的是开单的那位）在店、开单那位的账单就是他的手牌账单；结过账、撤销了来访的客人没有开着的使用单。
 * 店主 2026-12-20 起开房计时房能换主手牌、开单那位能先走：开着的单看现在的主手牌；房里还登记着的客人都在店；结束了的单没有还登记着的客人
 */
export async function usageCheck(db: Db) {
  const diff = await db<{ ref: string }[]>`
    SELECT u.usage_no AS ref FROM space_usages u JOIN visits v ON v.id = u.visit_id LEFT JOIN visits pv ON pv.id = ${payerVisitSql(db)}
    WHERE (u.status = 'open' AND (pv.id IS NULL OR pv.status <> 'open')) OR u.bill_id <> v.bill_id
       OR EXISTS (SELECT 1 FROM space_usage_guests g JOIN visits gv ON gv.id = g.visit_id
                  WHERE g.usage_id = u.id AND g.left_at IS NULL AND (u.status <> 'open' OR gv.status <> 'open'))
    LIMIT 5`;
  const [n] = await db<{ open: number; total: number }[]>`
    SELECT count(*) FILTER (WHERE status = 'open')::int AS open, count(*)::int AS total FROM space_usages`;
  return {
    key: 'space_usages',
    label: '派对房等使用单与在店客人一致',
    ok: diff.length === 0,
    detail: diff.length
      ? `${diff.length} 张使用单的主手牌或登记的客人已离店、账单不符（如 ${diff.map((d) => d.ref).join('、')}）`
      : `使用单 ${n!.total} 张，开着的 ${n!.open} 张：一间房最多一张，使用人都在店，结过账、撤销了来访的客人没有开着的使用单`,
  };
}

// ───────────────────────── 路由 ─────────────────────────

const ListQuery = z.object({ date: docDateSchema, spaceId: z.coerce.number().int().positive().optional() });

export function registerUsageRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  // 与「客房」页（房态看板、平面图）同一组岗位能看；开单、结束、撤单沿用「客房入住、退房」
  const read = guardAny('room.operate', 'room.housekeep', 'frontdesk.checkout');
  app.get('/api/usages', { preHandler: read }, async (req) => {
    const q = parse(ListQuery, req.query);
    return listUsages(deps, q.date, q.spaceId);
  });
  app.get('/api/usages/board', { preHandler: read }, async () => sharedRead(sql, 'usages', () => usageBoard(sql)));
  app.get('/api/usages/:id', { preHandler: read }, async (req) => getUsage(sql, parse(idParam, req.params).id));
  const op = guard('room.operate');
  app.post('/api/usages', { preHandler: op }, async (req) => openUsage(deps, req.body, ctxOf(req)));
  app.post('/api/usages/:id/end', { preHandler: op }, async (req) => endUsage(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.post('/api/usages/:id/cancel', { preHandler: op }, async (req) => cancelUsage(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  registerUsageGuestRoutes(app, deps);
  // 后台：开单即占用的业态（店主）
  app.get('/api/admin/usage-rules', { preHandler: guardAny('settings.manage', 'catalog.manage') }, async () => loadUsageRules(sql));
  // JG58：规则页「派对房等」照价格表显示——每个业态在价格表里的几行、价格表里没有的房号（只读）
  app.get('/api/admin/usage-rules/prices', { preHandler: guardAny('settings.manage', 'catalog.manage') }, async () => {
    const rules = await loadUsageRules(sql);
    return usageRulePrices(sql, rules.businessTypes, rules.leisureTypes ?? []);
  });
  // JD13：保存前先看，这样改会影响此刻还开着的哪几间（只读）
  app.post('/api/admin/usage-rules/open', { preHandler: guard('settings.manage') }, async (req) => previewRepricedUsages(sql, req.body));
  app.put('/api/admin/usage-rules', { preHandler: guard('settings.manage') }, async (req) => {
    if (!req.body || typeof req.body !== 'object') throw badRequest('请选择业态');
    return saveUsageRules(deps, req.body, ctxOf(req));
  });
}
