// 团队接待（8.3.38 I09，docs/CASHIER_V8326.md 第 29 节）：管家套餐、团队预订（录入、导入、现场新建、改、调人数、结束、取消）与负责人签字。
// 按预订分批发牌在接待发牌里做（visits.ts 的 checkin 带 groupBookingId），这里只给它锁预订、数已发几张。
//
// 锁（docs/LOCKING.md「团队接待」）：
//   · 预订的改、调人数、结束、取消、签字：团队预订一行 FOR UPDATE，之后不再锁别的业务行；
//   · 按预订发牌：团队预订 FOR UPDATE 最先，再照接待发牌的顺序（预约 → 手牌 → 同行组 → 来访 → 会员）；
//     发了几张按来访现数（visits.group_booking_id，撤销的不算），同一张预订的发牌都先锁预订一行，不会两边一起超发。
//   · 套餐：改的时候锁那一行；新建靠 (store_id, code) 唯一兜底。
// 新建预订、导入、签字带操作编号（client_key 唯一）：同一编号原样重提返回第一次的结果，内容不同（按原请求的摘要 request_hash 比）或换了经办人的拒绝；
// 改、调人数、结束、取消是设成某个值，重提结果一样。

import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { businessDayStart, ISO_DATE } from '@shared/business-date';
import {
  EMPTY_COVER_RULES,
  GROUP_BOOKING_SOURCES,
  GROUP_PACKAGE_CODE_PATTERN,
  GROUP_PAY_MODES,
  GROUP_PHONE_PATTERN,
  MAX_GROUP_EXTRA_LEN,
  MAX_GROUP_EXTRAS,
  MAX_GROUP_SIZE,
  MAX_IMPORT_ROWS,
  MAX_PACKAGE_LINES,
  MAX_PACKAGE_QTY,
  packageListCents,
  packageListText,
  quotaTotal,
  MAX_SIGNATURE_PATH,
  SIGNATURE_PATH_PATTERN,
  SIGNATURE_SIZE,
  signatureTerms,
  storedQuota,
  type GroupBookingDetail,
  type GroupBookingStatus,
  type GroupBookingSummary,
  type GroupCoverRules,
  type GroupPackage,
  type GroupPackageOptions,
  type GroupPayMode,
  type GroupQuotaLine,
} from '@shared/group-reception';
import { lineName, PRICE_TIERS, sortTiers, type PriceTier } from '@shared/catalog';
import { shiftDate } from '@shared/labels';
import { formatYuan } from '@shared/money';
import { can } from '@shared/permissions';
import { tierLabelsOf } from '@shared/technicians';
import { guard, guardAny } from '../../auth/guard';
import { isUniqueViolation, type Db, type Fragment, type Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../../lib/context';
import { AppError, badRequest, conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { idParam, parse } from '../../lib/validate';
import { hashRequest } from '../../lib/idempotency';
import { productWrite } from '../product-library-hook';
import { businessDate, loadFrontdeskRules, lockGroups, lockVisits, nextDocNo, runIdempotent, saveKey, setTxTimeouts } from './common';
import { derivedKey } from './guest-tx';
import { rulesOf } from './group-cover-rules';
import { teamCardOf } from './group-team-card';
import { pricesColumn } from '../pricing';
import { loadSettings } from '../settings';

export { rulesOf };

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');

const RulesInput = z.object({
  coverTicket: z.boolean().default(true),
  includedItemIds: z.array(z.number().int().positive()).max(200, '主手牌付的项目最多 200 个').default([]),
  includedCategories: z.array(z.string().trim().min(1).max(32)).max(50, '主手牌付的分类最多 50 个').default([]),
  selfPayItemIds: z.array(z.number().int().positive()).max(200, '自付的项目最多 200 个').default([]),
});

const normRules = (r: z.output<typeof RulesInput>): GroupCoverRules => ({
  coverTicket: r.coverTicket,
  includedItemIds: [...new Set(r.includedItemIds)].sort((a, b) => a - b),
  includedCategories: [...new Set(r.includedCategories)],
  selfPayItemIds: [...new Set(r.selfPayItemIds)].sort((a, b) => a - b),
});

/** 套餐清单的一行（1206-10）：页面只发种类、编号、档位、数量；名字与单价由服务端按价目表填 */
const LineInput = z.object({
  kind: z.enum(['ticket', 'item'], '清单的一行要么是门票、要么是项目'),
  refId: z.number().int().positive(),
  tier: z.enum(PRICE_TIERS).nullable().default(null),
  qty: z.number('请填数量').int('数量要是整数').min(1, '数量至少 1').max(MAX_PACKAGE_QTY, `数量最多 ${MAX_PACKAGE_QTY}`),
});

/** 每人优惠价、成交价（分，店主 2026-12-11）：null = 不设 */
const dealPrice = z.number('每人价要是数字').int('每人价按分记，要是整数').min(0, '每人价不能是负数').max(100_000_000, '每人价太大了').nullable();
/** 保底人数（店主 2026-12-11）：null = 不设 */
const minCount = z.number('保底人数要是数字').int('保底人数要是整数').min(1, '保底人数至少 1 位').max(MAX_GROUP_SIZE, `保底人数最多 ${MAX_GROUP_SIZE} 位`).nullable();
/** 附加优惠（包房、PS5 之类）：一行一句话，空行不要 */
const extras = z
  .array(z.string().trim().max(MAX_GROUP_EXTRA_LEN, `附加优惠每行最多 ${MAX_GROUP_EXTRA_LEN} 个字`))
  .max(MAX_GROUP_EXTRAS, `附加优惠最多 ${MAX_GROUP_EXTRAS} 行`)
  .transform((xs) => xs.filter(Boolean));
export const PackageInput = z.object({
  code: z.string('请填写套餐编号').trim().regex(GROUP_PACKAGE_CODE_PATTERN, '套餐编号 1–16 位：字母、数字、- 或 _'),
  name: z.string('请填写套餐名称').trim().min(1, '请填写套餐名称').max(32, '套餐名称最多 32 个字'),
  ticketTypeId: z.number().int().positive().nullable().default(null),
  defaultPayMode: z.enum(GROUP_PAY_MODES, '请选择买单方式').default('all_master'),
  rules: RulesInput.default(EMPTY_COVER_RULES),
  perPersonPriceCents: z.number().int().min(0).max(100_000_000).nullable().default(null),
  note: z.string().trim().max(200, '备注最多 200 字').default(''),
  active: z.boolean().default(true),
  /** 套餐清单（1206-10）：带了就存成清单套餐（上面的票种、rules、每人参考价不看，按清单定）；升级前的页面不带，照旧 */
  lines: z.array(LineInput).min(1, '清单是空的：至少加一张门票或一个项目').max(MAX_PACKAGE_LINES, `清单最多 ${MAX_PACKAGE_LINES} 行`).optional(),
  /** 每人优惠价（分，店主 2026-12-11）：null = 不设（按清单合计）；不带（升级前的页面）的改套餐时照旧留着原来的 */
  dealPriceCents: dealPrice.optional(),
});

const teamName = z.string('请填写团队名称').trim().min(1, '请填写团队名称').max(32, '团队名称最多 32 个字');
const leaderName = z.string('请填写负责人').trim().min(1, '请填写负责人').max(16, '负责人最多 16 个字');
const leaderPhone = z.string().trim().regex(GROUP_PHONE_PATTERN, '电话只能是数字、空格、+ 或 -，最多 20 位').default('');
const expectedCount = z.number('请填写人数').int('人数要是整数').min(1, '人数至少 1 位').max(MAX_GROUP_SIZE, `人数最多 ${MAX_GROUP_SIZE} 位`);
const specialRequirements = z.string().trim().max(500, '特殊要求最多 500 字').default('');

export const CreateBookingInput = z.object({
  clientKey,
  source: z.enum(GROUP_BOOKING_SOURCES).default('butler'),
  businessDate: z.string('请选择日期').regex(ISO_DATE, '日期格式不对'),
  teamName,
  leaderName,
  leaderPhone,
  expectedCount,
  packageId: z.number().int().positive().nullable().default(null),
  /** 不带时按套餐（没选套餐的用默认票种、全部挂主） */
  ticketTypeId: z.number().int().positive().nullable().optional(),
  payMode: z.enum(GROUP_PAY_MODES).optional(),
  rules: RulesInput.optional(),
  /** 每人成交价、保底人数、附加优惠（店主 2026-12-11）：要「团队预订」权限；不带的成交价照套餐抄 */
  dealPriceCents: dealPrice.optional(),
  minCount: minCount.optional(),
  extras: extras.optional(),
  specialRequirements,
  butlerId: z.number().int().positive().nullable().default(null),
});

export const UpdateBookingInput = z.object({
  businessDate: z.string().regex(ISO_DATE, '日期格式不对'),
  teamName,
  leaderName,
  leaderPhone,
  expectedCount,
  packageId: z.number().int().positive().nullable().default(null),
  ticketTypeId: z.number().int().positive().nullable().default(null),
  payMode: z.enum(GROUP_PAY_MODES, '请选择买单方式'),
  rules: RulesInput.default(EMPTY_COVER_RULES),
  /** 店主 2026-12-11：不带（升级前的页面）的照旧留着原来的；换了套餐的成交价照新套餐抄 */
  dealPriceCents: dealPrice.optional(),
  minCount: minCount.optional(),
  extras: extras.optional(),
  specialRequirements,
  butlerId: z.number().int().positive().nullable().default(null),
});

const CountInput = z.object({
  expectedCount,
  reason: z.string('请写明为什么改人数').trim().min(2, '请写明为什么改人数（至少 2 个字）').max(100, '原因最多 100 字'),
});

const CloseInput = z.object({
  action: z.enum(['complete', 'reopen', 'cancel'], '请选择结束接待、重新打开或取消预订'),
  reason: z.string().trim().max(100, '原因最多 100 字').default(''),
  // 1206-02：操作编号（页面发以前本机保存，没收到结果的原样重提）。不带的是升级前在途的请求，照旧按状态判断
  clientKey: clientKey.optional(),
});

const SignInput = z.object({
  clientKey,
  signerName: z.string('请填写签字人').trim().min(1, '请填写签字人').max(16, '签字人最多 16 个字'),
  path: z.string('请先签字').min(8, '请先签字').max(MAX_SIGNATURE_PATH, '签字太长了，请清掉重签').regex(SIGNATURE_PATH_PATTERN, '签字的数据不对，请清掉重签'),
  width: z.number().int().min(SIGNATURE_SIZE.minW).max(SIGNATURE_SIZE.maxW),
  height: z.number().int().min(SIGNATURE_SIZE.minH).max(SIGNATURE_SIZE.maxH),
});

const ImportRow = z.object({
  businessDate: z.string('日期没填').regex(ISO_DATE, '日期格式不对（例如 2026-12-05）'),
  teamName,
  leaderName,
  leaderPhone,
  expectedCount,
  packageCode: z.string().trim().max(16).default(''),
  specialRequirements,
  /** 店主 2026-12-11：表格第 8、9 列（成交价、保底人数），可空；成交价空的照套餐抄 */
  dealPriceCents: dealPrice.default(null),
  minCount: minCount.default(null),
});
const ImportInput = z.object({
  clientKey,
  rows: z.array(z.unknown()).min(1, '没有要导入的行').max(MAX_IMPORT_ROWS, `一次最多导入 ${MAX_IMPORT_ROWS} 行`),
});

// ───────────────────────── 套餐 ─────────────────────────

type QuotaInput = Pick<GroupQuotaLine, 'kind' | 'refId' | 'tier' | 'qty'> & Partial<Pick<GroupQuotaLine, 'name' | 'unitCents'>>;

/**
 * 按现在的价目表给套餐清单填名字与单价（分；门票按 12 小时档，项目按所选档位；只有一个价的项目不看档位），顺序不变（1206-10）。
 * strict（存套餐时）：不存在、停用、没有这一档、多档项目没选档、同一张票 / 同一个项目同一档写了两行的都拒绝；
 * 不 strict（列套餐、按套餐建预订时）：对不上的照存的时候那一份（项目停用了、价目改了档也能把预订建出来，结账照账单算）
 */
async function quotaOf(db: Db, lines: readonly QuotaInput[], strict: boolean): Promise<GroupQuotaLine[]> {
  const ticketIds = [...new Set(lines.filter((l) => l.kind === 'ticket').map((l) => l.refId))];
  const itemIds = [...new Set(lines.filter((l) => l.kind === 'item').map((l) => l.refId))];
  const tickets = ticketIds.length
    ? await db<{ id: number; name: string; active: boolean; price12h: number }[]>`SELECT id, name, active, price_12h FROM ticket_types WHERE id IN ${db(ticketIds)}`
    : [];
  const items = itemIds.length
    ? await db<{ id: number; name: string; active: boolean; technicianRequired: boolean; prices: { tier: PriceTier; price: number }[] }[]>`
        SELECT i.id, i.name, i.active, i.technician_required, ${pricesColumn(db)} AS prices FROM service_items i WHERE i.id IN ${db(itemIds)}`
    : [];
  const bad = (why: string) => {
    throw unprocessable('PACKAGE_LINE_INVALID', why);
  };
  const seen = new Set<string>();
  return lines.map((l): GroupQuotaLine => {
    const stored = (): GroupQuotaLine => ({ kind: l.kind, refId: l.refId, tier: l.tier, name: l.name ?? (l.kind === 'ticket' ? '门票' : '项目'), qty: l.qty, unitCents: l.unitCents ?? 0 });
    let line: GroupQuotaLine | null = null;
    if (l.kind === 'ticket') {
      const t = tickets.find((x) => Number(x.id) === l.refId);
      if (t && (t.active || !strict)) line = { kind: 'ticket', refId: l.refId, tier: null, name: t.name, qty: l.qty, unitCents: Number(t.price12h) };
      else if (strict) bad(t ? `票种「${t.name}」已停用，从清单里拿掉或换一种` : '清单里有一种门票已经不在了，请刷新后重新选');
    } else {
      const it = items.find((x) => Number(x.id) === l.refId);
      const prices = it ? sortTiers(it.prices.map((p) => ({ tier: p.tier, price: Number(p.price) }))) : [];
      const tier = prices.length === 1 ? prices[0]!.tier : l.tier;
      const price = prices.find((p) => p.tier === tier);
      if (it && price && (it.active || !strict)) line = { kind: 'item', refId: l.refId, tier, name: lineName(it.name, prices, tier!, tierLabelsOf(it)), qty: l.qty, unitCents: price.price };
      else if (strict) {
        if (!it) bad('清单里有一个项目已经不在了，请刷新后重新选');
        else if (!it.active) bad(`项目「${it.name}」已停用，从清单里拿掉或换一个`);
        else bad(tier ? `项目「${it.name}」没有${tierLabelsOf(it)[tier]}档价格，换一档` : `项目「${it.name}」有几档价格，选一档`);
      }
    }
    const out = line ?? stored();
    const key = `${out.kind}:${out.refId}:${out.tier ?? ''}`;
    if (strict && seen.has(key)) bad(`清单里「${out.name}」写了两行，改数量就行`);
    seen.add(key);
    return out;
  });
}

interface PackageRow {
  id: number;
  code: string;
  name: string;
  ticketTypeId: number | null;
  ticketTypeName: string | null;
  defaultPayMode: GroupPayMode;
  coverTicket: boolean;
  includedItemIds: (number | string)[];
  includedCategories: string[];
  selfPayItemIds: (number | string)[];
  perPersonPriceCents: number | string | null;
  note: string;
  active: boolean;
  updatedAt: string;
  updatedByName: string;
  lines: unknown;
  dealPriceCents: number | string | null;
}

/**
 * 前台规则的服务费比例（万分之几）。店主 2026-12-13「原价应该包含服务费，团队套餐是一口价」：清单套餐的门市价 = 清单合计 + 服务费
 * （@shared packageListCents），优惠价、成交价都不能高于它；按现在的比例算，与页面同一个算法
 */
const serviceFeeBpOf = async (db: Db) => (await loadFrontdeskRules(db)).serviceFeeBp;

/** 「门市价 ¥1,040.60（清单合计 ¥946.00 + 服务费 10% ¥94.60）」：优惠价、成交价高于门市价时报错用 */
const listPriceText = (sum: number, bp: number, what: string) => {
  const how = packageListText(sum, bp);
  return `门市价 ${formatYuan(packageListCents(sum, bp))}（${how ? `${what}${how}` : `${what}清单合计`}）`;
};

const toPackage = (r: PackageRow, quota: GroupQuotaLine[] | null, serviceFeeBp: number): GroupPackage => {
  const base = { ...toOldPackage(r), serviceFeeBp };
  if (!quota) return base;
  const ticket = quota.find((l) => l.kind === 'ticket') ?? null;
  return {
    ...base,
    ticketTypeId: ticket?.refId ?? null,
    ticketTypeName: ticket?.name ?? null,
    rules: { ...EMPTY_COVER_RULES, lines: quota },
    perPersonPriceCents: quotaTotal(quota),
    dealPriceCents: r.dealPriceCents === null ? null : Number(r.dealPriceCents),
    listed: true,
  };
};

const toOldPackage = (r: PackageRow): GroupPackage => ({
  id: Number(r.id),
  code: r.code,
  name: r.name,
  ticketTypeId: r.ticketTypeId === null ? null : Number(r.ticketTypeId),
  ticketTypeName: r.ticketTypeName,
  defaultPayMode: r.defaultPayMode,
  rules: { coverTicket: r.coverTicket, includedItemIds: r.includedItemIds.map(Number), includedCategories: r.includedCategories, selfPayItemIds: r.selfPayItemIds.map(Number) },
  perPersonPriceCents: r.perPersonPriceCents === null ? null : Number(r.perPersonPriceCents),
  // 旧版套餐（没有清单）不设优惠价
  dealPriceCents: null,
  note: r.note,
  active: r.active,
  updatedAt: r.updatedAt,
  updatedByName: r.updatedByName,
  listed: false,
});

/** 一批套餐的清单按现在的价目表一起算（列套餐、按套餐建预订用，不 strict） */
async function currentQuotas(db: Db, rows: readonly { lines: unknown }[]): Promise<(GroupQuotaLine[] | null)[]> {
  const stored = rows.map((r) => storedQuota(r.lines));
  const flat = await quotaOf(
    db,
    stored.flatMap((x) => x ?? []),
    false,
  );
  let at = 0;
  return stored.map((x) => {
    if (!x) return null;
    const part = flat.slice(at, at + x.length);
    at += x.length;
    return part;
  });
}

export async function listPackages(db: Db, all: boolean): Promise<GroupPackage[]> {
  const rows = await db<PackageRow[]>`
    SELECT p.id, p.code, p.name, p.ticket_type_id, tt.name AS ticket_type_name, p.default_pay_mode, p.cover_ticket,
           p.included_item_ids, p.included_categories, p.self_pay_item_ids, p.per_person_price_cents, p.note, p.active,
           p.updated_at, s.display_name AS updated_by_name, p.lines, p.deal_price_cents
    FROM group_packages p LEFT JOIN ticket_types tt ON tt.id = p.ticket_type_id JOIN staff s ON s.id = p.updated_by
    WHERE p.store_id = ${currentStoreId()} ${all ? db`` : db`AND p.active`}
    ORDER BY p.active DESC, p.code`;
  const quotas = await currentQuotas(db, rows);
  const bp = await serviceFeeBpOf(db);
  return rows.map((r, i) => toPackage(r, quotas[i]!, bp));
}

export async function packageOptions(db: Db): Promise<GroupPackageOptions> {
  const items = await db<{ id: number; name: string; category: string; price: number; technicianRequired: boolean; prices: { tier: PriceTier; price: number }[] }[]>`
    SELECT i.id, i.name, i.category, i.price, i.technician_required, ${pricesColumn(db)} AS prices FROM service_items i WHERE i.active ORDER BY i.category, i.price, i.sort_order, i.id`;
  const ticketTypes = await db<{ id: number; name: string; price12h: number }[]>`SELECT id, name, price_12h FROM ticket_types WHERE active ORDER BY sort_order, id`;
  return {
    items: items.map((x) => ({
      id: Number(x.id),
      name: x.name,
      category: x.category,
      price: Number(x.price),
      technicianRequired: x.technicianRequired,
      prices: sortTiers(x.prices.map((p) => ({ tier: p.tier, price: Number(p.price) }))),
    })),
    categories: [...new Set(items.map((x) => x.category).filter(Boolean))],
    ticketTypes: ticketTypes.map((t) => ({ id: Number(t.id), name: t.name, price12h: Number(t.price12h) })),
    serviceFeeBp: await serviceFeeBpOf(db),
  };
}

async function assertTicketType(tx: Tx, id: number | null) {
  if (id === null) return;
  const [t] = await tx<{ active: boolean }[]>`SELECT active FROM ticket_types WHERE id = ${id}`;
  if (!t) throw unprocessable('TICKET_TYPE_NOT_FOUND', '选的票种不存在，请刷新后重选');
  if (!t.active) throw unprocessable('TICKET_TYPE_INACTIVE', '选的票种已停用，请换一个');
}

export async function savePackage(deps: Deps, id: number | null, raw: unknown, ctx: OpContext): Promise<GroupPackage[]> {
  const input = parse(PackageInput, raw);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    // 清单套餐（1206-10）：票种、每人价按清单定，旧的「主手牌付哪些」清空（清单就是主手牌付的）
    const quota = input.lines ? await quotaOf(tx, input.lines, true) : null;
    const rules = quota ? EMPTY_COVER_RULES : normRules(input.rules);
    const ticketTypeId = quota ? (quota.find((l) => l.kind === 'ticket')?.refId ?? null) : input.ticketTypeId;
    const perPerson = quota ? quotaTotal(quota) : input.perPersonPriceCents;
    if (!quota) await assertTicketType(tx, ticketTypeId);
    const at = ctx.at ?? new Date();
    let refId = id;
    // 每人优惠价（店主 2026-12-11）：只有清单套餐能设，不高于门市价（清单合计 + 服务费，店主 2026-12-13：套餐是含服务费的一口价）；
    // 不带的（升级前的页面）改套餐时留着原来的（锁住那一行以后读）
    let deal = input.dealPriceCents ?? null;
    const bp = await serviceFeeBpOf(tx);
    const checkDeal = () => {
      if (deal === null) return;
      if (!quota) throw unprocessable('DEAL_PRICE_NEEDS_LINES', '旧版套餐不能设优惠价：先把套餐改成清单（门票、项目各带数量）');
      if (deal > packageListCents(quotaTotal(quota), bp)) throw unprocessable('DEAL_PRICE_ABOVE_LIST', `每人优惠价不能高于${listPriceText(quotaTotal(quota), bp, '按现在的价目表：')}`);
    };
    try {
      if (id === null) {
        checkDeal();
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO group_packages (code, name, ticket_type_id, default_pay_mode, cover_ticket, included_item_ids, included_categories, self_pay_item_ids,
                                      per_person_price_cents, note, active, lines, deal_price_cents, created_by, created_at, updated_by, updated_at)
          VALUES (${input.code}, ${input.name}, ${ticketTypeId}, ${input.defaultPayMode}, ${rules.coverTicket}, ${rules.includedItemIds}::bigint[],
                  ${rules.includedCategories}::text[], ${rules.selfPayItemIds}::bigint[], ${perPerson}, ${input.note}, ${input.active},
                  ${quota ? tx.json(quota as never) : null}, ${deal}, ${ctx.actor.id}, ${at}, ${ctx.actor.id}, ${at})
          RETURNING id`;
        refId = Number(row!.id);
      } else {
        const [cur] = await tx<{ id: number; listed: boolean; dealPriceCents: number | string | null }[]>`
          SELECT id, lines IS NOT NULL AS listed, deal_price_cents FROM group_packages WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
        if (!cur) throw notFound('套餐不存在，请刷新');
        // 升级前打开的页面不带清单：别把清单套餐改回旧规则
        if (cur.listed && !quota) throw conflict('STALE_PAGE', '这个套餐已经是清单了，页面是旧版的：请刷新页面后再改');
        if (input.dealPriceCents === undefined) deal = cur.dealPriceCents === null ? null : Number(cur.dealPriceCents);
        checkDeal();
        await tx`
          UPDATE group_packages SET code = ${input.code}, name = ${input.name}, ticket_type_id = ${ticketTypeId}, default_pay_mode = ${input.defaultPayMode},
                 cover_ticket = ${rules.coverTicket}, included_item_ids = ${rules.includedItemIds}::bigint[], included_categories = ${rules.includedCategories}::text[],
                 self_pay_item_ids = ${rules.selfPayItemIds}::bigint[], per_person_price_cents = ${perPerson}, note = ${input.note},
                 active = ${input.active}, lines = ${quota ? tx.json(quota as never) : null}, deal_price_cents = ${deal},
                 updated_by = ${ctx.actor.id}, updated_at = ${at}
          WHERE id = ${id}`;
      }
    } catch (e) {
      if (isUniqueViolation(e, 'group_packages_store_code_uq')) throw conflict('PACKAGE_CODE_TAKEN', `套餐编号 ${input.code} 已经有了，换一个编号`);
      throw e;
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'group_package_saved',
      targetType: 'group_package',
      targetId: refId!,
      detail: { ...input, rules, dealPriceCents: deal, ...(quota ? { lines: quota, perPersonPriceCents: perPerson } : {}) },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
  return listPackages(deps.sql, true);
}

// ───────────────────────── 预订 ─────────────────────────

interface BookingRow {
  id: number;
  bookingNo: string;
  businessDate: string;
  teamName: string;
  leaderName: string;
  leaderPhone: string;
  expectedCount: number;
  issuedCount: number;
  openCount: number;
  packageId: number | null;
  packageName: string | null;
  ticketTypeId: number | null;
  ticketTypeName: string | null;
  payMode: GroupPayMode;
  masterCoverRules: Partial<GroupCoverRules>;
  dealPriceCents: number | string | null;
  minCount: number | null;
  extras: unknown;
  specialRequirements: string;
  source: 'butler' | 'walkin';
  status: GroupBookingStatus;
  signed: boolean;
  butlerName: string | null;
  createdAt: string;
  visitGroupId: number | null;
  groupNo: string | null;
  closeReason: string | null;
}

/** 存着的附加优惠（jsonb 字符串数组）读出来：不是字符串的不认 */
const extrasOf = (raw: unknown): string[] => (Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && x.length > 0) : []);

const toSummary = (r: BookingRow, serviceFeeBp: number): GroupBookingSummary => ({
  id: Number(r.id),
  bookingNo: r.bookingNo,
  businessDate: r.businessDate,
  teamName: r.teamName,
  leaderName: r.leaderName,
  leaderPhone: r.leaderPhone,
  expectedCount: r.expectedCount,
  issuedCount: Number(r.issuedCount),
  openCount: Number(r.openCount),
  packageId: r.packageId === null ? null : Number(r.packageId),
  packageName: r.packageName,
  ticketTypeId: r.ticketTypeId === null ? null : Number(r.ticketTypeId),
  ticketTypeName: r.ticketTypeName,
  payMode: r.payMode,
  rules: rulesOf(r.masterCoverRules),
  dealPriceCents: r.dealPriceCents === null ? null : Number(r.dealPriceCents),
  minCount: r.minCount === null ? null : Number(r.minCount),
  extras: extrasOf(r.extras),
  serviceFeeBp,
  specialRequirements: r.specialRequirements,
  source: r.source,
  status: r.status,
  signed: r.signed,
  butlerName: r.butlerName,
  createdAt: r.createdAt,
});

function bookingRows(db: Db, where: Fragment) {
  return db<BookingRow[]>`
    SELECT b.id, b.booking_no, b.business_date::text AS business_date, b.team_name, b.leader_name, b.leader_phone, b.expected_count,
           (SELECT count(*) FROM visits v WHERE v.group_booking_id = b.id AND v.status <> 'cancelled')::int AS issued_count,
           (SELECT count(*) FROM visits v WHERE v.group_booking_id = b.id AND v.status = 'open')::int AS open_count,
           b.package_id, p.name AS package_name, b.ticket_type_id, tt.name AS ticket_type_name, b.pay_mode, b.master_cover_rules,
           b.deal_price_cents, b.min_count, b.extras, b.special_requirements, b.source, b.status,
           EXISTS (SELECT 1 FROM visit_signatures sg WHERE sg.target_type = 'group_booking' AND sg.target_id = b.id) AS signed,
           bs.display_name AS butler_name, b.created_at, b.visit_group_id, g.group_no, b.close_reason
    FROM group_bookings b
    LEFT JOIN group_packages p ON p.id = b.package_id
    LEFT JOIN ticket_types tt ON tt.id = b.ticket_type_id
    LEFT JOIN staff bs ON bs.id = b.butler_id
    LEFT JOIN visit_groups g ON g.id = b.visit_group_id
    WHERE b.store_id = ${currentStoreId()} ${where}`;
}

/** 按团队名、负责人、预订号、电话搜；没填不筛 */
function bookingSearch(db: Db, q: string): Fragment {
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return q ? db`AND (b.team_name ILIKE ${like} OR b.leader_name ILIKE ${like} OR b.booking_no ILIKE ${like} OR b.leader_phone LIKE ${like})` : db``;
}

export async function listBookings(db: Db, o: { date: string; q: string; all: boolean; open?: boolean }): Promise<GroupBookingSummary[]> {
  // 还没结束的（1205-07、1206-02）：预订着、接待中，而且不是「人都发齐了、都结账离场」（那样的算已结束，@shared 的 groupBookingShownStatus 同一个口径）
  const live = db`(b.status IN ('reserved', 'in_progress')
                   AND NOT (b.status = 'in_progress'
                            AND (SELECT count(*) FROM visits v WHERE v.group_booking_id = b.id AND v.status <> 'cancelled') >= b.expected_count
                            AND NOT EXISTS (SELECT 1 FROM visits v WHERE v.group_booking_id = b.id AND v.status = 'open')))`;
  const rows = await bookingRows(
    db,
    db`AND ${
      o.open
        ? // 发卡台「团队」（1205-07）：全部没结束的团（跨天到店的也在），今天以后的预订不列
          db`b.business_date <= ${o.date} AND ${live}`
        : // 团队预订页：按日期看；不勾「连已结束、已取消的」时只列没结束的（1206-02：都离场的不再当接待中列着）
          db`b.business_date = ${o.date} ${o.all ? db`` : db`AND ${live}`}`
    }
       ${bookingSearch(db, o.q)}
       ORDER BY ${live} DESC, b.business_date DESC, b.id`,
  );
  const bp = await serviceFeeBpOf(db);
  return rows.map((r) => toSummary(r, bp));
}

/**
 * 发卡台「今天结束的」（试营业前排查，2026-12-31）：这个营业日里点了「结束接待」、还有团员在店或没到齐的团。
 * 「没结束的团队」不列它们，结束早了、切走再回来就找不到，点不到「重新打开」（团队预订页前台又没权限）。
 * 到齐又都走了的不列：没有人要再发牌。刚结束的排最前。只读，另放一栏，不和正在接待的混在一起
 */
export async function listEndedBookings(db: Db, timezone: string, o: { date: string; q: string }): Promise<GroupBookingSummary[]> {
  const { businessDayStartHour: h } = await loadSettings(db);
  const rows = await bookingRows(
    db,
    db`AND b.status = 'completed'
       AND b.closed_at >= ${businessDayStart(o.date, timezone, h)} AND b.closed_at < ${businessDayStart(shiftDate(o.date, 1), timezone, h)}
       AND (EXISTS (SELECT 1 FROM visits v WHERE v.group_booking_id = b.id AND v.status = 'open')
            OR (SELECT count(*) FROM visits v WHERE v.group_booking_id = b.id AND v.status <> 'cancelled') < b.expected_count)
       ${bookingSearch(db, o.q)}
       ORDER BY b.closed_at DESC, b.id DESC`,
  );
  const bp = await serviceFeeBpOf(db);
  return rows.map((r) => toSummary(r, bp));
}

export async function getBooking(db: Db, id: number): Promise<GroupBookingDetail> {
  const [row] = await bookingRows(db, db`AND b.id = ${id}`);
  if (!row) throw notFound('团队预订不存在，请刷新');
  const visits = await db<
    {
      visitId: number;
      visitNo: string;
      tagCode: string;
      zone: 'male' | 'female' | 'child';
      status: 'open' | 'settled' | 'cancelled';
      guestLabel: string;
      memberName: string | null;
      master: boolean;
      checkedInAt: string;
      leftEarly: boolean;
    }[]
  >`
    SELECT v.id AS visit_id, v.visit_no, t.code AS tag_code, v.zone, v.status, v.guest_label, m.name AS member_name,
           EXISTS (SELECT 1 FROM visit_groups g WHERE g.master_visit_id = v.id) AS master, v.checked_in_at,
           (v.team_left_at IS NOT NULL) AS left_early
    FROM visits v JOIN hand_tags t ON t.id = v.tag_id LEFT JOIN members m ON m.id = v.member_id
    WHERE v.group_booking_id = ${id}
    ORDER BY (v.status = 'open') DESC, v.id`;
  const signatures = await db<
    { id: number; signerName: string; signerRole: 'team_leader' | 'payer' | 'guest'; path: string; width: number; height: number; terms: string; signedAt: string; operatorName: string }[]
  >`
    SELECT sg.id, sg.signer_name, sg.signer_role, sg.signature_path AS path, sg.width, sg.height, sg.terms_snapshot AS terms, sg.signed_at,
           s.display_name AS operator_name
    FROM visit_signatures sg JOIN staff s ON s.id = sg.operator_id
    WHERE sg.target_type = 'group_booking' AND sg.target_id = ${id} ORDER BY sg.id`;
  const master = visits.find((v) => v.master && v.status !== 'cancelled');
  return {
    ...toSummary(row, await serviceFeeBpOf(db)),
    visitGroupId: row.visitGroupId === null ? null : Number(row.visitGroupId),
    groupNo: row.groupNo,
    masterTagCode: master?.tagCode ?? null,
    visits: visits.map((v) => ({ ...v, visitId: Number(v.visitId) })),
    signatures: signatures.map((s) => ({ ...s, id: Number(s.id) })),
    closeReason: row.closeReason,
  };
}

/** 发牌时锁住的团队预订 */
export interface LockedGroupBooking {
  id: number;
  bookingNo: string;
  teamName: string;
  businessDate: string;
  expectedCount: number;
  status: GroupBookingStatus;
  payMode: GroupPayMode;
  rules: GroupCoverRules;
  visitGroupId: number | null;
  /** 保底人数（店主 2026-12-11）；没设为 null */
  minCount: number | null;
  /** 每人成交价（店主 2026-12-11）；没设为 null（照门市价逐项收） */
  dealPriceCents: number | null;
}

/** 锁住一张团队预订（发牌、改、调人数、结束、取消、签字都先锁它） */
export async function lockGroupBooking(tx: Tx, id: number): Promise<LockedGroupBooking> {
  const [b] = await tx<(Omit<LockedGroupBooking, 'rules'> & { masterCoverRules: Partial<GroupCoverRules> })[]>`
    SELECT id, booking_no, team_name, business_date::text AS business_date, expected_count, status, pay_mode, master_cover_rules, visit_group_id, min_count,
           deal_price_cents
    FROM group_bookings WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
  if (!b) throw notFound('团队预订不存在，请刷新');
  const { masterCoverRules, ...rest } = b;
  return {
    ...rest,
    id: Number(b.id),
    visitGroupId: b.visitGroupId === null ? null : Number(b.visitGroupId),
    rules: rulesOf(masterCoverRules),
    minCount: b.minCount === null ? null : Number(b.minCount),
    dealPriceCents: b.dealPriceCents === null ? null : Number(b.dealPriceCents),
  };
}

/**
 * TD9（店主 2026-12-11）：按成交价收的预订，主手牌已经最后一起结过（没反结账）——套餐、保底差额都收了，不能再发牌，成交价、保底人数锁住。
 * 调用方已锁预订一行（结账也先锁它），反结账以后主手牌回到在店，又能发、能改
 */
export async function dealSettledOf(tx: Tx, bookingId: number): Promise<boolean> {
  const [r] = await tx<{ n: number }[]>`
    SELECT count(*)::int AS n FROM visits x JOIN visit_groups g ON g.master_visit_id = x.id
    WHERE x.group_booking_id = ${bookingId} AND x.status = 'settled'`;
  return Number(r!.n) > 0;
}

/** 这张预订已发了几张（撤销的不算） */
export async function issuedCountOf(tx: Tx, bookingId: number): Promise<number> {
  const [r] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM visits WHERE group_booking_id = ${bookingId} AND status <> 'cancelled'`;
  return Number(r!.n);
}

/** 团队的同行组（8.3.38 I09）不在发卡台的「同行」里加人、退出、并组：人数、主手牌、买单方式跟着团队预订（已锁住这一组以后调用） */
export async function assertNotTeamGroup(tx: Tx, groupId: number | null, what: string) {
  if (groupId === null) return;
  const [g] = await tx<{ teamName: string | null; payMode: string }[]>`
    SELECT b.team_name, g.pay_mode FROM visit_groups g JOIN group_bookings b ON b.id = g.group_booking_id WHERE g.id = ${groupId}`;
  if (g)
    throw conflict(
      'TEAM_GROUP',
      `这是团队「${g.teamName}」的同行组，不能在这里${what}；续发请到发卡台「团队」页签按预订发，${g.payMode === 'all_master' ? '这个团全部挂主手牌，团员自己付的在收银台先收「预付当前消费」，结团队账时抵掉' : '单独结账在收银台只选那张牌'}`,
    );
}

/** 按预订发这一批之前的核对：预订还在接待、是今天的、发了不超人数 */
export async function assertGroupIssuable(tx: Tx, b: LockedGroupBooking, count: number, date: string) {
  if (b.status === 'cancelled') throw conflict('GROUP_BOOKING_CLOSED', `团队「${b.teamName}」的预订已取消，不能再发牌`);
  if (b.status === 'completed') throw conflict('GROUP_BOOKING_CLOSED', `团队「${b.teamName}」已结束接待，不能再续发；还有人要来，先在发卡台「团队」或「团队预订」里点「重新打开」`);
  // 1205-07：团队成员可能跨天到店，没结束的团过了预订那天照样能续发；还没到预订那天的不能发
  if (b.businessDate > date) throw unprocessable('GROUP_BOOKING_NOT_TODAY', `团队「${b.teamName}」预订的是 ${b.businessDate}，还没到（今天 ${date}），请先改预订的日期`);
  if (b.dealPriceCents !== null && (await dealSettledOf(tx, b.id))) {
    throw conflict('GROUP_DEAL_SETTLED', `团队「${b.teamName}」的套餐已由主手牌最后一起结完（保底差额也收了），这张预订不能再发牌；再来的人按散客或另建一个团。结错了先反结账`);
  }
  const issued = await issuedCountOf(tx, b.id);
  if (issued + count > b.expectedCount) {
    throw unprocessable(
      'GROUP_COUNT_EXCEEDED',
      `团队「${b.teamName}」预订 ${b.expectedCount} 人、已发 ${issued} 张，这一批 ${count} 张超出 ${issued + count - b.expectedCount} 张；人多了请先「调人数」并写原因`,
      { expected: b.expectedCount, issued, remaining: Math.max(0, b.expectedCount - issued) },
    );
  }
}

/** 按预订发完这一批：来访记上预订；同行组记上预订、主手牌（新组的第一位）、买单方式；预订改成接待中、记上同行组 */
export async function linkGroupIssue(tx: Tx, b: LockedGroupBooking, o: { groupId: number; visitIds: number[]; at: Date; staffId: number }) {
  await tx`UPDATE visits SET group_booking_id = ${b.id} WHERE id IN ${tx(o.visitIds)}`;
  await tx`
    UPDATE visit_groups SET group_booking_id = ${b.id}, master_visit_id = ${o.visitIds[0]!}, pay_mode = ${b.payMode}, master_cover_rules = ${tx.json(b.rules as never)}
    WHERE id = ${o.groupId} AND group_booking_id IS NULL`;
  await tx`
    UPDATE group_bookings SET status = 'in_progress', visit_group_id = ${o.groupId}, updated_by = ${o.staffId}, updated_at = ${o.at}
    WHERE id = ${b.id}`;
}

/** 按预订续发时并进哪一位（主手牌还在店就是主手牌，否则在店的第一位）；这个团没人在店了为空（另建一组，第一位当主手牌） */
export async function groupJoinTarget(tx: Tx, b: LockedGroupBooking): Promise<number | null> {
  if (b.visitGroupId === null) return null;
  const [v] = await tx<{ id: number }[]>`
    SELECT v.id FROM visits v JOIN visit_groups g ON g.id = v.group_id
    WHERE v.group_id = ${b.visitGroupId} AND v.status = 'open'
    ORDER BY (v.id = g.master_visit_id) DESC, v.id LIMIT 1`;
  return v ? Number(v.id) : null;
}

async function resolvePackage(tx: Tx, id: number | null, bp: number) {
  if (id === null) return null;
  const [p] = await tx<
    {
      id: number;
      name: string;
      active: boolean;
      ticketTypeId: number | null;
      defaultPayMode: GroupPayMode;
      coverTicket: boolean;
      includedItemIds: number[];
      includedCategories: string[];
      selfPayItemIds: number[];
      lines: unknown;
      dealPriceCents: number | string | null;
    }[]
  >`
    SELECT id, name, active, ticket_type_id, default_pay_mode, cover_ticket, included_item_ids, included_categories, self_pay_item_ids, lines, deal_price_cents
    FROM group_packages WHERE id = ${id} AND store_id = ${currentStoreId()}`;
  if (!p) throw unprocessable('PACKAGE_NOT_FOUND', '选的套餐不存在，请刷新后重选');
  // 清单套餐（1206-10）：按现在的价目表抄一份（预订建好以后就不再变）
  const [quota] = await currentQuotas(tx, [p]);
  return {
    id: Number(p.id),
    name: p.name,
    active: p.active,
    ticketTypeId: p.ticketTypeId === null ? null : Number(p.ticketTypeId),
    payMode: p.defaultPayMode,
    listed: !!quota,
    // 预订照抄的每人成交价（店主 2026-12-11）：套餐设了优惠价的抄优惠价，没设的抄门市价（清单合计 + 服务费，店主 2026-12-13：一口价含服务费）；
    // 存套餐以后价目表降了价、优惠价比门市价还高的按门市价。旧版套餐为 null
    dealPriceCents: quota ? Math.min(p.dealPriceCents === null ? Infinity : Number(p.dealPriceCents), packageListCents(quotaTotal(quota), bp)) : null,
    rules: quota
      ? { ...EMPTY_COVER_RULES, lines: quota }
      : rulesOf({ coverTicket: p.coverTicket, includedItemIds: p.includedItemIds, includedCategories: p.includedCategories, selfPayItemIds: p.selfPayItemIds }),
  };
}

async function assertButler(tx: Tx, id: number | null) {
  if (id === null) return;
  const [s] = await tx<{ id: number }[]>`SELECT id FROM staff WHERE id = ${id}`;
  if (!s) throw unprocessable('STAFF_NOT_FOUND', '选的管家不存在，请刷新后重选');
}

interface NewBooking {
  key: string;
  /** 原请求的摘要（导入的一批共用整批的） */
  requestHash: string;
  source: 'butler' | 'walkin';
  businessDate: string;
  teamName: string;
  leaderName: string;
  leaderPhone: string;
  expectedCount: number;
  packageId: number | null;
  ticketTypeId?: number | null;
  payMode?: GroupPayMode;
  rules?: GroupCoverRules;
  /** 每人成交价（店主 2026-12-11）：不带或 null 的照套餐抄 */
  dealPriceCents?: number | null;
  minCount?: number | null;
  extras?: string[];
  specialRequirements: string;
  butlerId: number | null;
}

/**
 * 每人成交价、保底人数的核对（店主 2026-12-11，PENDING_DECISIONS TD2–TD4）：只有清单套餐的预订能设；
 * 成交价不高于门市价（这张预订记下的清单合计 + 服务费，店主 2026-12-13），保底不多于预计人数。
 * keptDeal：改预订时成交价与清单都没变——不再比门市价（服务费比例后来调低了，别让改负责人、人数这类也改不了）
 */
function checkDealTerms(lines: readonly GroupQuotaLine[] | undefined, deal: number | null, min: number | null, expected: number, bp: number, keptDeal = false) {
  if (!lines) {
    if (deal !== null) throw unprocessable('DEAL_PRICE_NEEDS_PACKAGE', '没选清单套餐（门票、项目各带数量），不能设每人成交价');
    if (min !== null) throw unprocessable('MIN_COUNT_NEEDS_PACKAGE', '没选清单套餐，不能设保底人数');
    return;
  }
  const sum = quotaTotal(lines);
  if (deal !== null && !keptDeal && deal > packageListCents(sum, bp)) throw unprocessable('DEAL_PRICE_ABOVE_LIST', `每人成交价不能高于${listPriceText(sum, bp, '这张预订记下的')}`);
  if (min !== null && min > expected) throw unprocessable('MIN_COUNT_ABOVE_EXPECTED', `保底人数（${min}）不能多于预计人数（${expected}）`);
}

/** 写一张新预订（调用方已开事务）；返回新的 id 与记下的每人成交价 */
async function insertBooking(tx: Tx, b: NewBooking, ctx: OpContext, at: Date): Promise<{ id: number; dealPriceCents: number | null }> {
  const bp = await serviceFeeBpOf(tx);
  const pkg = await resolvePackage(tx, b.packageId, bp);
  if (pkg && !pkg.active) throw unprocessable('PACKAGE_INACTIVE', `套餐「${pkg.name}」已停用，请换一个`);
  const ticketTypeId = b.ticketTypeId !== undefined ? b.ticketTypeId : (pkg?.ticketTypeId ?? null);
  await assertTicketType(tx, ticketTypeId);
  await assertButler(tx, b.butlerId);
  const payMode = b.payMode ?? pkg?.payMode ?? 'all_master';
  // 清单套餐（1206-10）照套餐抄（服务端按价目表算的那一份，页面发来的不认）；旧套餐照旧
  const rules = pkg?.listed ? pkg.rules : (b.rules ?? pkg?.rules ?? EMPTY_COVER_RULES);
  // 店主 2026-12-11：清单套餐的预订记下每人成交价（不带的照套餐抄）；保底人数、附加优惠照填的
  const deal = b.dealPriceCents ?? (pkg?.listed ? pkg.dealPriceCents : null);
  const min = b.minCount ?? null;
  checkDealTerms(pkg?.listed ? rules.lines : undefined, deal, min, b.expectedCount, bp);
  const bookingNo = await nextDocNo(tx, 'group_booking', 'TD', b.businessDate);
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO group_bookings (booking_no, business_date, team_name, leader_name, leader_phone, expected_count, package_id, ticket_type_id, pay_mode,
                                master_cover_rules, deal_price_cents, min_count, extras, special_requirements, source, butler_id, client_key, request_hash,
                                created_by, created_at, updated_by, updated_at)
    VALUES (${bookingNo}, ${b.businessDate}, ${b.teamName}, ${b.leaderName}, ${b.leaderPhone}, ${b.expectedCount}, ${b.packageId}, ${ticketTypeId}, ${payMode},
            ${tx.json(rules as never)}, ${deal}, ${min}, ${tx.json((b.extras ?? []) as never)}, ${b.specialRequirements}, ${b.source}, ${b.butlerId}, ${b.key},
            ${b.requestHash}, ${ctx.actor.id}, ${at}, ${ctx.actor.id}, ${at})
    RETURNING id`;
  return { id: Number(row!.id), dealPriceCents: deal };
}

/** 新建一张预订：管家部录入（要「团队预订」权限）或发卡台现场新建（今天的，接待发牌权限就行）。同一编号重提返回同一张 */
export async function createBooking(deps: Deps, raw: unknown, ctx: OpContext): Promise<GroupBookingDetail> {
  const input = parse(CreateBookingInput, raw);
  const manage = can(ctx.actor, 'group.manage');
  if (input.source === 'butler' && !manage) throw forbidden('录入团队预订要「团队预订」权限；现场来的团队请在发卡台「团队」页签现场新建');
  if (input.source === 'walkin' && !manage && !can(ctx.actor, 'frontdesk.operate')) throw forbidden('现场新建团队要「接待发牌」权限');
  // 店主 2026-12-11（TD2）：成交价、保底人数、附加优惠只有「团队预订」权限的能定；发卡台现场新建的照套餐优惠价
  if (!manage && (input.dealPriceCents != null || input.minCount != null || (input.extras?.length ?? 0) > 0)) {
    throw forbidden('改每人成交价、设保底人数与附加优惠要「团队预订」权限（管家部、值班经理以上）；现场新建的团队照套餐优惠价');
  }
  // 同一编号只认原样重提：按整份原请求的摘要比（Codex 审查 c9f0843：只比团队名，改了别的再提会悄悄返回原来那张）
  const requestHash = hashRequest({ ...input, clientKey: undefined });
  const id = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [prior] = await tx<{ id: number; requestHash: string; createdBy: number }[]>`
      SELECT id, request_hash, created_by FROM group_bookings WHERE client_key = ${input.clientKey}`;
    if (prior) {
      if (prior.requestHash !== requestHash || Number(prior.createdBy) !== ctx.actor.id) throw conflict('IDEMPOTENCY_MISMATCH', '这个操作编号已用于另一张预订，请刷新后重新填写');
      return Number(prior.id);
    }
    const at = ctx.at ?? new Date();
    const today = await businessDate(tx, deps, at);
    if (input.source === 'walkin' && input.businessDate !== today) throw badRequest(`现场新建的团队只能是今天（${today}）的`);
    if (input.businessDate < today) throw badRequest('不能建今天以前的预订');
    let id: number;
    let deal: number | null;
    try {
      ({ id, dealPriceCents: deal } = await insertBooking(tx, { ...input, key: input.clientKey, requestHash, ...(input.rules ? { rules: normRules(input.rules) } : { rules: undefined }) }, ctx, at));
    } catch (e) {
      if (isUniqueViolation(e, 'group_bookings_client_key_key')) throw conflict('IN_PROGRESS', '这张预订正在保存，请稍后刷新');
      throw e;
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'group_booking_created',
      targetType: 'group_booking',
      targetId: id,
      detail: {
        source: input.source,
        businessDate: input.businessDate,
        teamName: input.teamName,
        leaderName: input.leaderName,
        expectedCount: input.expectedCount,
        packageId: input.packageId,
        dealPriceCents: deal,
        minCount: input.minCount ?? null,
        extras: input.extras ?? [],
      },
      ip: ctx.ip,
      businessDate: today,
    });
    return id;
  });
  return getBooking(deps.sql, id);
}

/** 改预订：还没发牌的什么都能改；发过牌的买单方式、套餐、票种不能改（同行组已照它记下），人数不能少于已发的 */
export async function updateBooking(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<GroupBookingDetail> {
  const input = parse(UpdateBookingInput, raw);
  let rules = normRules(input.rules);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const b = await lockGroupBooking(tx, id);
    if (b.status === 'completed' || b.status === 'cancelled') throw conflict('GROUP_BOOKING_CLOSED', `这张预订${b.status === 'completed' ? '已结束接待' : '已取消'}，不能再改`);
    const [cur] = await tx<{ packageId: number | null; ticketTypeId: number | null; dealPriceCents: number | string | null; minCount: number | null; extras: unknown }[]>`
      SELECT package_id, ticket_type_id, deal_price_cents, min_count, extras FROM group_bookings WHERE id = ${id}`;
    const curPackageId = cur!.packageId === null ? null : Number(cur!.packageId);
    const curDeal = cur!.dealPriceCents === null ? null : Number(cur!.dealPriceCents);
    const bp = await serviceFeeBpOf(tx);
    const pkgNow = await resolvePackage(tx, input.packageId, bp);
    const issued = await issuedCountOf(tx, id);
    // 清单套餐（1206-10；页面发来的规则不认）：还是这个套餐、预订上已经抄了清单的照旧用抄好的那一份；换了套餐的、还没发牌的照套餐现在的清单抄；
    // 发过牌以后套餐才改成清单的，照旧按当初抄的规则（页面发来的就是那一份，下面「发过牌不能改」照常核对）
    if (pkgNow?.listed) {
      if (input.packageId === curPackageId && b.rules.lines) rules = b.rules;
      else if (input.packageId !== curPackageId || issued === 0) rules = pkgNow.rules;
    }
    const at = ctx.at ?? new Date();
    if (issued > 0) {
      const same =
        input.payMode === b.payMode &&
        JSON.stringify(rules) === JSON.stringify(b.rules) &&
        (input.packageId ?? null) === curPackageId &&
        (input.ticketTypeId ?? null) === (cur!.ticketTypeId === null ? null : Number(cur!.ticketTypeId));
      if (!same) throw conflict('GROUP_BOOKING_ISSUED', '已经发过牌，买单方式、套餐、票种不能再改（同行组已照它记下）；只改人数、负责人、特殊要求');
      if (input.businessDate !== b.businessDate) throw conflict('GROUP_BOOKING_ISSUED', '已经发过牌，日期不能再改');
      if (input.expectedCount < issued) throw unprocessable('GROUP_COUNT_BELOW_ISSUED', `已经发了 ${issued} 张，人数不能少于 ${issued}`);
    } else {
      const today = await businessDate(tx, deps, at);
      if (input.businessDate < today) throw badRequest('不能改到今天以前');
      if (pkgNow && !pkgNow.active && pkgNow.id !== curPackageId) throw unprocessable('PACKAGE_INACTIVE', `套餐「${pkgNow.name}」已停用，请换一个`);
      await assertTicketType(tx, input.ticketTypeId);
    }
    await assertButler(tx, input.butlerId);
    // 店主 2026-12-11（TD2–TD5）：清单套餐的预订记每人成交价（管家能改，不用授权；发过牌也能改，改了记操作记录）、保底人数、附加优惠。
    // 不带的（升级前的页面）：换了套餐、或这张预订还没记成交价的照套餐抄，否则留着原来的；带 null 的回到套餐优惠价
    const lines = rules.lines;
    const pkgChanged = input.packageId !== curPackageId;
    // 套餐优惠价（resolvePackage 已按门市价封顶）；照旧用这张预订抄好的清单、套餐却不是清单了的，照清单的门市价（含服务费，店主 2026-12-13）
    const fallback = lines ? Math.min(pkgNow?.listed && pkgNow.dealPriceCents !== null ? pkgNow.dealPriceCents : Infinity, packageListCents(quotaTotal(lines), bp)) : null;
    const deal = !lines ? (input.dealPriceCents ?? null) : input.dealPriceCents === undefined ? (pkgChanged || curDeal === null ? fallback : curDeal) : (input.dealPriceCents ?? fallback);
    const min = input.minCount !== undefined ? input.minCount : lines && !pkgChanged ? (cur!.minCount === null ? null : Number(cur!.minCount)) : null;
    const extraLines = input.extras ?? extrasOf(cur!.extras);
    checkDealTerms(lines, deal, min, input.expectedCount, bp, deal === curDeal && JSON.stringify(lines ?? null) === JSON.stringify(b.rules.lines ?? null));
    const curMin = cur!.minCount === null ? null : Number(cur!.minCount);
    if ((deal !== curDeal || min !== curMin) && curDeal !== null && (await dealSettledOf(tx, id))) {
      throw conflict('GROUP_DEAL_SETTLED', '主手牌已经按成交价最后一起结完，成交价、保底人数不能再改；要改先反结账');
    }
    await tx`
      UPDATE group_bookings SET business_date = ${input.businessDate}, team_name = ${input.teamName}, leader_name = ${input.leaderName},
             leader_phone = ${input.leaderPhone}, expected_count = ${input.expectedCount}, package_id = ${input.packageId}, ticket_type_id = ${input.ticketTypeId},
             pay_mode = ${input.payMode}, master_cover_rules = ${tx.json(rules as never)}, deal_price_cents = ${deal}, min_count = ${min},
             extras = ${tx.json(extraLines as never)}, special_requirements = ${input.specialRequirements},
             butler_id = ${input.butlerId}, updated_by = ${ctx.actor.id}, updated_at = ${at}
      WHERE id = ${id}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'group_booking_updated',
      targetType: 'group_booking',
      targetId: id,
      detail: { bookingNo: b.bookingNo, ...input, rules, dealPriceCents: deal, ...(deal !== curDeal ? { dealPriceFrom: curDeal } : {}), minCount: min, extras: extraLines },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
  return getBooking(deps.sql, id);
}

/** 调人数（现场多来、少来）：不能少于已发的；写原因，记进操作记录 */
export async function adjustCount(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<GroupBookingDetail> {
  const input = parse(CountInput, raw);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const b = await lockGroupBooking(tx, id);
    if (b.status === 'completed' || b.status === 'cancelled') throw conflict('GROUP_BOOKING_CLOSED', `这张预订${b.status === 'completed' ? '已结束接待' : '已取消'}，不能再调人数`);
    if (b.expectedCount === input.expectedCount) return;
    const issued = await issuedCountOf(tx, id);
    if (input.expectedCount < issued) throw unprocessable('GROUP_COUNT_BELOW_ISSUED', `已经发了 ${issued} 张，人数不能少于 ${issued}`);
    // 店主 2026-12-11（TD4）：调人数不能调到保底以下；要少请管家先在「团队预订」里改保底人数
    if (b.minCount !== null && input.expectedCount < b.minCount) {
      throw unprocessable('GROUP_COUNT_BELOW_MIN', `这个团保底 ${b.minCount} 人，人数不能少于保底；要少请先请管家在「团队预订」里改保底人数`, { minCount: b.minCount });
    }
    const at = ctx.at ?? new Date();
    await tx`UPDATE group_bookings SET expected_count = ${input.expectedCount}, updated_by = ${ctx.actor.id}, updated_at = ${at} WHERE id = ${id}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'group_booking_count',
      targetType: 'group_booking',
      targetId: id,
      detail: { bookingNo: b.bookingNo, teamName: b.teamName, from: b.expectedCount, to: input.expectedCount, issued, reason: input.reason },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
  return getBooking(deps.sql, id);
}

/**
 * 结束接待（不再续发；在店的照旧结账）、重新打开（结束早了、后面还有人来：回到接待中，接着续发），或取消（没发过牌才能取消，要写原因）。
 * 带操作编号（1206-02，记在预订的 close_key 上，迁移 863）：同一编号原样重提返回这张预订、不再办一次；
 * 编号用在别的预订、或另一种操作上的拒绝。别人已经办成同一种的也按办好了算（不带编号的旧请求只按这一条判断）。
 * 取消了的不能重新打开。重新打开不动 close_key（还记着那次「结束」的编号），自己的编号记在操作日志里：
 *   · 原来那次「结束」拖到重新打开以后才重提：编号认得、状态对不上，拒绝，不会又把它结束；close_key 只留最近一次的编号，
 *     所以重新打开时把被它撤掉的那次「结束」的编号也记进日志（closeKey），来回几次以后最早那次重提也认得；
 *   · 「重新打开」没收到结果、别人又结束了才重提：日志里有这个编号，按办过了算，不会又打开一次。
 * 加锁：只锁团队预订这一行（先锁行再查编号，同一编号并发的两次排队）
 */
export async function closeBooking(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<GroupBookingDetail> {
  const input = parse(CloseInput, raw);
  if (input.action === 'cancel' && !can(ctx.actor, 'group.manage')) throw forbidden('取消团队预订要「团队预订」权限');
  if (input.action === 'cancel' && input.reason.length < 2) throw badRequest('请写明取消的原因（至少 2 个字）');
  const key = input.clientKey ?? null;
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const b = await lockGroupBooking(tx, id);
    const reopen = input.action === 'reopen';
    const issued = await issuedCountOf(tx, id);
    const want: GroupBookingStatus = reopen ? (issued > 0 ? 'in_progress' : 'reserved') : input.action === 'cancel' ? 'cancelled' : 'completed';
    /** 已经是要办成的样子；重新打开的：开着就算（预订着、接待中都行） */
    const already = (status: GroupBookingStatus) => (reopen ? status === 'reserved' || status === 'in_progress' : status === want);
    if (key && reopen) {
      const [done] = await tx`
        SELECT 1 FROM audit_logs WHERE target_type = 'group_booking' AND target_id = ${String(id)} AND action = 'group_booking_reopened' AND detail->>'clientKey' = ${key}
          AND created_at >= (SELECT created_at FROM group_bookings WHERE id = ${id}) LIMIT 1`;
      if (done) return;
    }
    if (key) {
      const [used] = await tx<{ id: number; status: GroupBookingStatus }[]>`SELECT id, status FROM group_bookings WHERE close_key = ${key}`;
      if (used) {
        if (Number(used.id) !== id || used.status !== want) throw conflict('IDEMPOTENCY_MISMATCH', '这个操作编号已用于另一次结束 / 取消，请刷新后重新操作');
        return;
      }
    }
    if (already(b.status)) return;
    if (key && !reopen) {
      const [undone] = await tx`
        SELECT 1 FROM audit_logs WHERE target_type = 'group_booking' AND target_id = ${String(id)} AND action = 'group_booking_reopened' AND detail->>'closeKey' = ${key} LIMIT 1`;
      if (undone) throw conflict('IDEMPOTENCY_MISMATCH', '这次「结束接待」办过了，后来又重新打开了；还要结束请刷新后再点一次');
    }
    if (b.status === 'cancelled' || (b.status === 'completed' && !reopen)) {
      throw conflict('GROUP_BOOKING_CLOSED', `这张预订${b.status === 'completed' ? '已结束接待' : reopen ? '已取消，不能重新打开；要接待请新建一张' : '已取消'}`);
    }
    if (input.action === 'cancel' && issued > 0) throw conflict('GROUP_BOOKING_ISSUED', `已经发了 ${issued} 张，不能取消；人都走了以后点「结束接待」`);
    const at = ctx.at ?? new Date();
    const [last] = reopen ? await tx<{ closeKey: string | null }[]>`SELECT close_key FROM group_bookings WHERE id = ${id}` : [];
    try {
      await tx`
        UPDATE group_bookings SET status = ${want}, closed_by = ${reopen ? null : ctx.actor.id}, closed_at = ${reopen ? null : at},
               close_reason = ${reopen ? null : input.reason || null}, close_key = ${reopen ? tx`close_key` : key}, updated_by = ${ctx.actor.id}, updated_at = ${at}
        WHERE id = ${id}`;
    } catch (e) {
      // 同一个编号同时发给了两张预订：唯一索引兜底，后到的拒绝
      if (isUniqueViolation(e, 'group_bookings_close_key_uq')) throw conflict('IDEMPOTENCY_MISMATCH', '这个操作编号已用于另一次结束 / 取消，请刷新后重新操作');
      throw e;
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: input.action === 'cancel' ? 'group_booking_cancelled' : reopen ? 'group_booking_reopened' : 'group_booking_completed',
      targetType: 'group_booking',
      targetId: id,
      detail: { bookingNo: b.bookingNo, teamName: b.teamName, issued, reason: input.reason, ...(reopen && key ? { clientKey: key } : {}), ...(last?.closeKey ? { closeKey: last.closeKey } : {}) },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
  return getBooking(deps.sql, id);
}

const MasterInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  visitId: z.number('请选一张手牌').int().positive('请选一张手牌'),
});

/**
 * 换主手牌（1205-06，店主 2026-12-05：主手牌单独设置，不默认第一位）：团里在店、没先离场的哪一张都能设成主手牌。
 * 主手牌已经先离场（收了全团预付）的不换。带操作编号（group_master，迁移 857）：同一编号原样重提返回第一次的结果，
 * 不会在别人改过以后又改回去（Codex #245）。加锁：团队预订 → 同行组 → 新旧主手牌的来访（与按预订发牌、团队离场同一个顺序）
 */
export async function setGroupMaster(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<GroupBookingDetail> {
  const input = parse(MasterInput, raw);
  const requestHash = hashRequest({ op: 'group_master', bookingId: id, visitId: input.visitId });
  await runIdempotent(deps, { key: input.clientKey, opType: 'group_master', requestHash }, async (tx) => {
    const b = await lockGroupBooking(tx, id);
    if (b.status === 'completed' || b.status === 'cancelled') throw conflict('GROUP_BOOKING_CLOSED', `这张预订${b.status === 'completed' ? '已结束接待' : '已取消'}，不能再换主手牌`);
    if (b.visitGroupId === null) throw conflict('GROUP_NOT_ISSUED', '这个团还没发牌，发了牌再设主手牌');
    await lockGroups(tx, [b.visitGroupId]);
    const [g] = await tx<{ masterVisitId: number | null }[]>`SELECT master_visit_id FROM visit_groups WHERE id = ${b.visitGroupId}`;
    const old = g?.masterVisitId === null || g?.masterVisitId === undefined ? null : Number(g.masterVisitId);
    const locked = await lockVisits(tx, old === null || old === input.visitId ? [input.visitId] : [input.visitId, old]);
    const to = locked.get(input.visitId)!;
    if (to.groupId !== b.visitGroupId || to.status !== 'open') throw conflict('VISIT_CHANGED', '这张手牌不在这个团里，或已经结账离店，请刷新');
    if (old !== input.visitId) {
      const [left] = await tx<{ id: number; code: string }[]>`
        SELECT v.id, h.code FROM visits v JOIN hand_tags h ON h.id = v.tag_id
        WHERE v.id IN ${tx(old === null ? [input.visitId] : [input.visitId, old])} AND v.team_left_at IS NOT NULL AND v.status = 'open' ORDER BY v.id LIMIT 1`;
      if (left) throw conflict('TEAM_MEMBER_LEFT', Number(left.id) === input.visitId ? `手牌 ${left.code} 已经先离场了，不能当主手牌` : `主手牌 ${left.code} 已经先离场（收了全团预付），不能再换`);
      const at = ctx.at ?? new Date();
      await tx`UPDATE visit_groups SET master_visit_id = ${input.visitId} WHERE id = ${b.visitGroupId}`;
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'group_master_changed',
        targetType: 'group_booking',
        targetId: id,
        detail: { bookingNo: b.bookingNo, teamName: b.teamName, groupId: b.visitGroupId, from: old, to: input.visitId },
        ip: ctx.ip,
        businessDate: await businessDate(tx, deps, at),
      });
    }
    await saveKey(tx, input.clientKey, 'group_master', requestHash, input.visitId, ctx.actor.id);
    return input.visitId;
  });
  return getBooking(deps.sql, id);
}

/** 负责人签字：确认内容由服务端按此刻的预订生成；同一编号重提返回第一次的结果 */
export async function signBooking(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<GroupBookingDetail> {
  const input = parse(SignInput, raw);
  const requestHash = hashRequest({ ...input, clientKey: undefined, bookingId: id });
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const b = await lockGroupBooking(tx, id);
    const [prior] = await tx<{ targetId: number; operatorId: number; requestHash: string }[]>`
      SELECT target_id, operator_id, request_hash FROM visit_signatures WHERE client_key = ${input.clientKey}`;
    if (prior) {
      if (Number(prior.targetId) !== id || Number(prior.operatorId) !== ctx.actor.id || prior.requestHash !== requestHash)
        throw conflict('IDEMPOTENCY_MISMATCH', '这个操作编号已用于另一次签字，请清掉重签');
      return;
    }
    if (b.status === 'cancelled') throw conflict('GROUP_BOOKING_CLOSED', '这张预订已取消，不能再签字');
    const [summary] = await bookingRows(tx, tx`AND b.id = ${id}`);
    const terms = signatureTerms(toSummary(summary!, 0));
    const at = ctx.at ?? new Date();
    let sigId: number;
    try {
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO visit_signatures (target_type, target_id, signer_role, signer_name, signature_path, width, height, terms_snapshot, client_key, request_hash, operator_id, signed_at)
        VALUES ('group_booking', ${id}, 'team_leader', ${input.signerName}, ${input.path}, ${input.width}, ${input.height}, ${terms}, ${input.clientKey}, ${requestHash}, ${ctx.actor.id}, ${at})
        RETURNING id`;
      sigId = Number(row!.id);
    } catch (e) {
      if (isUniqueViolation(e, 'visit_signatures_client_key_key')) throw conflict('IN_PROGRESS', '这次签字正在保存，请稍后刷新');
      throw e;
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'group_booking_signed',
      targetType: 'group_booking',
      targetId: id,
      detail: { bookingNo: b.bookingNo, teamName: b.teamName, signatureId: sigId, signerName: input.signerName },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
  return getBooking(deps.sql, id);
}

/** 批量导入（管家部从表格贴进来）：全部核对过才一起写，有一行不对整批不写，报第几行哪里不对。同一编号重提返回第一次写的那几张 */
export async function importBookings(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ replayed: boolean; bookings: GroupBookingSummary[] }> {
  const input = parse(ImportInput, raw);
  const rows = input.rows.map((r, i) => {
    const got = ImportRow.safeParse(r);
    if (!got.success) throw badRequest(`第 ${i + 1} 行：${got.error.issues[0]?.message ?? '格式不对'}`, { row: i + 1 });
    return got.data;
  });
  const keys = rows.map((_, i) => derivedKey(input.clientKey, `import:${i}`));
  // 整批的摘要：每张都记它，重提时这批的张数、内容、经办人都要和第一次一样（Codex 审查 c9f0843）
  const requestHash = hashRequest({ import: rows });
  const out = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const prior = await tx<{ id: number; requestHash: string; createdBy: number }[]>`
      SELECT id, request_hash, created_by FROM group_bookings WHERE client_key IN ${tx(keys)} ORDER BY id`;
    if (prior.length) {
      if (prior.length !== keys.length || prior.some((p) => p.requestHash !== requestHash || Number(p.createdBy) !== ctx.actor.id))
        throw conflict('IDEMPOTENCY_MISMATCH', '这个操作编号已用于另一批导入，请刷新后重新导入');
      return { replayed: true, ids: prior.map((p) => Number(p.id)) };
    }
    const at = ctx.at ?? new Date();
    const today = await businessDate(tx, deps, at);
    const codes = [...new Set(rows.map((r) => r.packageCode).filter(Boolean))];
    const pkgs = codes.length
      ? await tx<{ id: number; code: string; active: boolean }[]>`SELECT id, code, active FROM group_packages WHERE store_id = ${currentStoreId()} AND code IN ${tx(codes)}`
      : [];
    const byCode = new Map(pkgs.map((p) => [p.code, p]));
    const ids: number[] = [];
    for (const [i, r] of rows.entries()) {
      if (r.businessDate < today) throw badRequest(`第 ${i + 1} 行：日期 ${r.businessDate} 在今天以前`, { row: i + 1 });
      const pkg = r.packageCode ? byCode.get(r.packageCode) : null;
      if (r.packageCode && !pkg) throw badRequest(`第 ${i + 1} 行：没有编号为 ${r.packageCode} 的套餐`, { row: i + 1 });
      if (pkg && !pkg.active) throw badRequest(`第 ${i + 1} 行：套餐 ${r.packageCode} 已停用`, { row: i + 1 });
      try {
        const made = await insertBooking(
          tx,
          {
            key: keys[i]!,
            requestHash,
            source: 'butler',
            businessDate: r.businessDate,
            teamName: r.teamName,
            leaderName: r.leaderName,
            leaderPhone: r.leaderPhone,
            expectedCount: r.expectedCount,
            packageId: pkg ? Number(pkg.id) : null,
            dealPriceCents: r.dealPriceCents,
            minCount: r.minCount,
            specialRequirements: r.specialRequirements,
            butlerId: null,
          },
          ctx,
          at,
        );
        ids.push(made.id);
      } catch (e) {
        // 成交价、保底人数这类逐行的核对报第几行（TD6）
        if (e instanceof AppError && e.status === 422) throw new AppError(e.status, e.code, `第 ${i + 1} 行：${e.message}`, { ...e.details, row: i + 1 });
        throw e;
      }
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'group_booking_imported',
      targetType: 'group_booking',
      targetId: ids[0]!,
      detail: { count: ids.length, ids },
      ip: ctx.ip,
      businessDate: today,
    });
    return { replayed: false, ids };
  });
  const list = await bookingRows(deps.sql, deps.sql`AND b.id IN ${deps.sql(out.ids)} ORDER BY b.id`);
  const bp = await serviceFeeBpOf(deps.sql);
  return { replayed: out.replayed, bookings: list.map((r) => toSummary(r, bp)) };
}

// ───────────────────────── 端口 ─────────────────────────

const ListQuery = z.object({
  date: z.string().regex(ISO_DATE, '日期格式不对').optional(),
  q: z.string().trim().max(32).default(''),
  all: z.enum(['0', '1']).default('0'),
  /** 1205-07：发卡台「团队」列全部没结束的团（跨天的也在） */
  open: z.enum(['0', '1']).default('0'),
});

const PackageListQuery = z.object({ all: z.enum(['0', '1']).default('0') });

export function registerGroupRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  // 套餐：管家部、值班经理以上维护；发卡台现场新建团队要能选套餐，看得到在用的
  app.get('/api/group-packages', { preHandler: guardAny('group.manage', 'frontdesk.operate') }, async (req) => {
    const all = parse(PackageListQuery, req.query).all === '1' && can(req.actor, 'group.manage');
    return listPackages(sql, all);
  });
  app.get('/api/group-packages/options', { preHandler: guard('group.manage') }, async () => packageOptions(sql));
  app.post('/api/group-packages', { preHandler: guard('group.manage'), ...productWrite(deps, '新建团队套餐') }, async (req) => savePackage(deps, null, req.body, ctxOf(req)));
  app.put('/api/group-packages/:id', { preHandler: guard('group.manage'), ...productWrite(deps, '改团队套餐') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return savePackage(deps, id, req.body, ctxOf(req));
  });

  // 预订：列表默认今天、只列还在接待的（all=1 连结束、取消的）
  app.get('/api/group-bookings', { preHandler: guardAny('group.manage', 'frontdesk.read') }, async (req) => {
    const q = parse(ListQuery, req.query);
    const date = q.date ?? (await businessDate(sql, deps, new Date()));
    const bookings = await listBookings(sql, { date, q: q.q, all: q.all === '1', open: q.open === '1' });
    // 发卡台（open=1）另带「今天结束的」：结束早了，切走再回来还找得到、能重新打开
    return q.open === '1' ? { date, bookings, ended: await listEndedBookings(sql, deps.config.timezone, { date, q: q.q }) } : { date, bookings };
  });
  // 2026-12-04 收银需求 10：团队手牌的套餐与备注（收银台、点单页；只读）
  app.get('/api/frontdesk/visits/:id/team', { preHandler: guardAny('frontdesk.read', 'dining.order') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return { team: await teamCardOf(sql, id) };
  });
  app.get('/api/group-bookings/:id', { preHandler: guardAny('group.manage', 'frontdesk.read') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return getBooking(sql, id);
  });
  app.post('/api/group-bookings', { preHandler: guardAny('group.manage', 'frontdesk.operate') }, async (req) => createBooking(deps, req.body, ctxOf(req)));
  app.post('/api/group-bookings/import', { preHandler: guard('group.manage') }, async (req) => importBookings(deps, req.body, ctxOf(req)));
  app.put('/api/group-bookings/:id', { preHandler: guard('group.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return updateBooking(deps, id, req.body, ctxOf(req));
  });
  // 现场调人数、结束接待、负责人签字：发卡台接待的人就能办（取消预订在函数里再核对「团队预订」权限）
  app.post('/api/group-bookings/:id/count', { preHandler: guardAny('group.manage', 'frontdesk.operate') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return adjustCount(deps, id, req.body, ctxOf(req));
  });
  app.post('/api/group-bookings/:id/close', { preHandler: guardAny('group.manage', 'frontdesk.operate') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return closeBooking(deps, id, req.body, ctxOf(req));
  });
  app.post('/api/group-bookings/:id/master', { preHandler: guard('frontdesk.operate') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return setGroupMaster(deps, id, req.body, ctxOf(req));
  });
  app.post('/api/group-bookings/:id/signatures', { preHandler: guardAny('group.manage', 'frontdesk.operate') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return signBooking(deps, id, req.body, ctxOf(req));
  });
}
