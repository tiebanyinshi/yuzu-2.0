// 技师提成（S6 第二步，v0.7.1）：提成规则按版本保存（只追加），每条技师明细按它所在结账单的结账时刻取当时有效的规则；
// 改规则只影响之后结账的钟，已经结了的钟照旧（反结账按原结账时刻的规则冲回，正负完全相抵）。
//
// 口径与技师业绩、部门构成相同：结账那一刻账单上的技师明细，时段内结账的计入、时段内反结账的冲回；
// 优惠 / 免单是结账的收款方式，技师照常提成（店里承担）；退钟、取消作废的明细不提成。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PRICE_TIERS, type PriceTier } from '@shared/catalog';
import {
  boardUnitOf,
  commissionMinutes,
  DEFAULT_COMMISSION_RULES,
  isHalfClock,
  isV3Commission,
  lineCommission,
  MAX_CLOCK_BOARD_RATE,
  MAX_MINUTE_BOARDS,
  MAX_MINUTE_RATE,
  MAX_RATE_BP,
  sessionMinutes,
  splitMinutes,
  type CommissionClock,
  type CommissionRules,
  type CommissionSettings,
  type CommissionVersion,
} from '@shared/clockroom';
import type { CallType } from '@shared/technicians';
import type { Db } from '../db';
import { guard, guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import type { Deps } from '../lib/context';
import { badRequest } from '../lib/errors';
import { cents, parse } from '../lib/validate';
import { lockSettings } from '../lib/rule-settings';
import { currentStoreId, storeIn } from '../lib/store-context';
import { itemRoomGroupOptions } from './item-room-groups';

interface VersionRow {
  id: number;
  /** 门店（8.2.2）；null 是 8.2.2 以前全公司一份的 */
  storeId: number | null;
  rules: CommissionRules;
  effectiveAt: string;
  note: string;
  createdByName: string | null;
}

/**
 * 规则的各个版本（8.2.2 起按门店，「各地区不同」）：store 给了只取这家店的与全公司一份的（门店为空的，8.2.2 以前保存的）；
 * 不给取全部（多店合看的报表按每条明细的门店再挑）
 */
async function versions(db: Db, store?: number): Promise<VersionRow[]> {
  return db<VersionRow[]>`
    SELECT v.id, v.store_id, v.rules, v.effective_at, v.note, s.display_name AS created_by_name
    FROM commission_rule_versions v LEFT JOIN staff s ON s.id = v.created_by
    ${store === undefined ? db`` : db`WHERE v.store_id IS NULL OR v.store_id = ${store}`}
    ORDER BY v.effective_at, v.id`;
}

/** 某家店用的版本：这家店保存过自己的规则，从它第一次保存起只看本店的；之前（与没保存过的店）看全公司一份的 */
export function storeVersions(list: VersionRow[], store: number): VersionRow[] {
  const own = list.filter((v) => v.storeId !== null && Number(v.storeId) === store);
  if (own.length === 0) return list.filter((v) => v.storeId === null);
  const first = new Date(own[0]!.effectiveAt).getTime();
  return [...list.filter((v) => v.storeId === null && new Date(v.effectiveAt).getTime() < first), ...own];
}

const normalize = (r: Partial<CommissionRules> | null | undefined): CommissionRules => ({ ...DEFAULT_COMMISSION_RULES, ...r, items: { ...r?.items }, stars: { ...r?.stars } });

/** 某一时刻有效的规则：最后一个生效时间不晚于它的版本；还没有保存过任何版本时为默认规则 */
export function rulesAt(list: VersionRow[], at: Date): { rules: CommissionRules; versionId: number | null } {
  let pick: VersionRow | undefined;
  for (const v of list) if (new Date(v.effectiveAt).getTime() <= at.getTime()) pick = v;
  return pick ? { rules: normalize(pick.rules), versionId: pick.id } : { rules: DEFAULT_COMMISSION_RULES, versionId: null };
}

export async function commissionSettings(db: Db): Promise<CommissionSettings> {
  const [allVersions, itemRoomGroups] = await Promise.all([versions(db, currentStoreId()), itemRoomGroupOptions(db)]);
  const list = storeVersions(allVersions, currentStoreId());
  const toVersion = (v: VersionRow): CommissionVersion => ({
    id: v.id,
    rules: normalize(v.rules),
    effectiveAt: new Date(v.effectiveAt).toISOString(),
    note: v.note,
    createdByName: v.createdByName,
  });
  const latest = list.at(-1);
  return {
    current: latest ? toVersion(latest) : { id: null, rules: DEFAULT_COMMISSION_RULES, effectiveAt: null, note: '默认规则（待确认）', createdByName: null },
    history: list.slice(-20).reverse().map(toVersion),
    itemRoomGroups,
  };
}

export interface CommissionLine extends CommissionClock {
  sign: 1 | -1;
  checkoutId: number;
  checkoutNo: string;
  checkoutAt: string;
  businessDate: string;
  tagCode: string;
  technicianId: number;
  itemId: number | null;
  name: string;
  tier: PriceTier | null;
  quantity: number;
  amount: number;
  callType: CallType;
  /** 加钟（8.2.2） */
  extension: boolean;
  /** 挂账时技师的星级（8.2.2） */
  star: number | null;
  /** 结账单的门店（8.2.2：提成按各店自己的规则） */
  storeId: number;
  /** 明细编号（12.08：扩钟确认按明细） */
  lineId: number;
  /** 钟单（12.08：实际分钟按钟单算）；补单台只记账不派钟的、升级前的旧明细为空 */
  sessionId: number | null;
  /** 项目分类（12.08：按分钟的规则按分类归板块） */
  category: string | null;
  /** 唯一项目分类 ID（MC3：主关联键，改名不掉板块；挂单前被改类时取 service_item_spec_history 快照） */
  roomGroupId?: number | null;
  /** 项目每钟时长（分钟）；没设为空 */
  duration: number | null;
  /** 明细显式计划时长（迁移 686：双钟加单钟半时长等）；空时按 duration × quantity */
  plannedMinutes?: number | null;
  /** 单双钟加钟选择（迁移 686）：single 且分钟比项目时长短的是半个钟（isHalfClock，JD3） */
  clockExtendMode?: string | null;
  // 钟单的上下钟时刻（没上钟为空）、暂停过的秒数（迁移 990：已结束的几次；下钟、结账时正在暂停的那一次已经并进来）、
  // 计划分钟、负责人最后一次补录 / 改小的分钟（迁移 1074）都在 CommissionClock 里，怎么用见 commissionMinutes
}

/**
 * 明细那个项目挂单时的分类、时长（店主 2026-12-26，docs/PRICE_CATALOG.md 第 19 节，PC44）：照价目表改过时长、分类的，改之前挂的单按改之前的算
 * （service_item_spec_history 里用到挂单以后的最早一行）；没改过的就是项目现在的。查询里明细叫 l、项目叫 i
 */
export const itemSpecColumns = (db: Db) =>
  db`coalesce(spec.category, i.category) AS category, CASE WHEN spec.id IS NULL THEN i.room_group_id::int ELSE spec.room_group_id::int END AS room_group_id, CASE WHEN spec.id IS NULL THEN i.duration_minutes ELSE spec.duration_minutes END AS duration`;
export const itemSpecJoin = (db: Db) => db`
    LEFT JOIN LATERAL (
      SELECT h.id, h.category, h.duration_minutes, h.room_group_id FROM service_item_spec_history h
      WHERE h.item_id = l.item_id AND h.until_at > l.posted_at ORDER BY h.until_at, h.id LIMIT 1
    ) spec ON true`;

/** 时段内结账（计正数）与反结账（计负数）的技师明细，结账那一刻账单上的（与部门构成同一口径） */
export async function settledTechnicianLines(db: Db, from: string, to: string): Promise<CommissionLine[]> {
  return db<CommissionLine[]>`
    WITH k AS (
      SELECT id, checkout_no, created_at, business_date, 1 AS sign, store_id FROM checkouts WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')}
      UNION ALL
      SELECT id, checkout_no, created_at, void_business_date, -1, store_id FROM checkouts WHERE void_business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')}
    )
    SELECT k.sign, k.id AS checkout_id, k.checkout_no, k.created_at AS checkout_at, k.business_date::text AS business_date,
           h.code AS tag_code, l.technician_id, l.item_id, l.name, l.tier, l.quantity, l.amount, l.call_type,
           l.clock_extension AS extension, l.tech_star AS star, k.store_id::int AS store_id,
           l.id AS line_id, l.session_id, ${itemSpecColumns(db)}, l.planned_minutes, l.clock_extend_mode, s.started_at, s.ended_at, s.paused_seconds,
           s.minutes AS session_planned, da.adjusted_minutes
    FROM k JOIN checkout_bills cb ON cb.checkout_id = k.id
    JOIN bill_lines l ON l.bill_id = cb.bill_id AND l.posted_at <= k.created_at AND (l.voided_at IS NULL OR l.voided_at > k.created_at)
    JOIN visits v ON v.id = cb.visit_id JOIN hand_tags h ON h.id = v.tag_id
    LEFT JOIN service_items i ON i.id = l.item_id
    ${itemSpecJoin(db)}
    LEFT JOIN technician_sessions s ON s.id = l.session_id
    LEFT JOIN LATERAL (
      SELECT a.adjusted_minutes FROM technician_session_duration_adjustments a
      WHERE a.session_id = l.session_id ORDER BY a.id DESC LIMIT 1
    ) da ON true
    WHERE l.technician_id IS NOT NULL
    ORDER BY k.created_at, k.id, l.id`;
}

export { sessionMinutes };

/** 计划分钟：明细显式计划时长优先（如双钟加单钟半时长），否则项目时长 × 钟数；没设时长的为空 */
const plannedOf = (l: CommissionLine) => l.plannedMinutes ?? (l.duration ? l.duration * l.quantity : null);

/**
 * 每条明细的实际分钟（12.08，docs/TECH_COMMISSION_1208.md 第 4.2 节）：同一次结账（或冲回）、同一张钟单的几条明细按计划分钟分钟单的实际分钟（TK6）；
 * 没有钟单的按计划分钟（TK7）；冲回与结账用同一份分钟数（同一张钟单、同样的几条明细）。
 * cap：这一条用的规则要不要超时封顶（JD2）；不给就是不封顶的分钟
 */
export function lineMinutes(lines: readonly CommissionLine[], cap: (l: CommissionLine) => boolean = () => false): (number | null)[] {
  const out: (number | null)[] = lines.map((l) => (l.sessionId === null ? plannedOf(l) : null));
  const groups = new Map<string, number[]>();
  lines.forEach((l, i) => {
    if (l.sessionId === null) return;
    const key = `${l.sign}:${l.checkoutId}:${l.sessionId}`;
    const g = groups.get(key) ?? groups.set(key, []).get(key)!;
    g.push(i);
  });
  for (const idx of groups.values()) {
    const first = lines[idx[0]!]!;
    const split = splitMinutes(
      commissionMinutes(first, first.checkoutAt, cap(first)).minutes,
      idx.map((i) => plannedOf(lines[i]!) ?? 0),
    );
    idx.forEach((i, k) => (out[i] = split[k]!));
  }
  return out;
}

export interface CallReview {
  id: number;
  billLineId: number;
  suggestedAmount: number;
  confirmedAmount: number;
  reason: string;
  createdByName: string | null;
  createdAt: string;
}

/** 每条明细最后一次扩钟确认（同一条以编号最大的为准） */
export async function latestCallReviews(db: Db, lineIds: number[]): Promise<Map<number, CallReview>> {
  if (lineIds.length === 0) return new Map();
  const rows = await db<CallReview[]>`
    SELECT DISTINCT ON (r.bill_line_id) r.id, r.bill_line_id, r.suggested_amount::int AS suggested_amount, r.confirmed_amount::int AS confirmed_amount,
           r.reason, s.display_name AS created_by_name, r.created_at
    FROM commission_call_reviews r LEFT JOIN staff s ON s.id = r.created_by
    WHERE r.bill_line_id IN ${db(lineIds)}
    ORDER BY r.bill_line_id, r.id DESC`;
  return new Map(rows.map((r) => [Number(r.billLineId), { ...r, id: Number(r.id), billLineId: Number(r.billLineId) }]));
}

/** 扩钟的确认状态（12.08，按分钟的版本里的扩钟才有）：pending 待确认（按建议金额算）、confirmed 已确认（按确认金额算） */
export interface CallCommission {
  status: 'pending' | 'confirmed';
  suggested: number;
  confirmed: number | null;
  reviewId: number | null;
  reason: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
}

/** 每条明细的提成（按结账时刻的规则；冲回的取同一规则再取负数）；12.08 起带实际分钟、计算式，扩钟带确认状态 */
export async function withCommission(db: Db, lines: CommissionLine[]) {
  const all = await versions(db);
  const byStore = new Map<number, VersionRow[]>();
  const listOf = (store: number) => byStore.get(store) ?? byStore.set(store, storeVersions(all, store)).get(store)!;
  const ruleOf = (l: CommissionLine) => rulesAt(listOf(Number(l.storeId)), new Date(l.checkoutAt));
  const capped = (l: CommissionLine) => isV3Commission(ruleOf(l).rules);
  const minutes = lineMinutes(lines);
  const billed = lineMinutes(lines, capped);
  const computed = lines.map((l, i) => {
    const { rules, versionId } = ruleOf(l);
    const c = lineCommission(rules, {
      itemId: l.itemId,
      roomGroupId: l.roomGroupId ?? null,
      tier: l.tier,
      quantity: l.quantity,
      amount: l.amount,
      callType: l.callType,
      star: l.star,
      category: l.category,
      minutes: billed[i],
      halfClock: isHalfClock(l),
    });
    return { l, versionId, c, perMinute: !!rules.perMinute, minutes: minutes[i] ?? null };
  });
  // 按分钟的版本里的扩钟：建议金额待确认，确认了按确认金额（TK11）
  const reviews = await latestCallReviews(
    db,
    computed.filter((x) => x.perMinute && x.l.callType === 'call').map((x) => Number(x.l.lineId)),
  );
  return computed.map(({ l, versionId, c, perMinute, minutes: m }) => {
    let base = c.base;
    let bonus = c.bonus;
    let formula = c.formula;
    // 分钟不是照实际算的（补录、改小、超时封顶），在计算式后面写明；不按分钟算的（按钟固定、没归板块）不写
    if (perMinute && c.minutes !== null && l.sessionId !== null) formula += commissionMinutes(l, l.checkoutAt, capped(l)).why;
    let call: CallCommission | null = null;
    if (perMinute && l.callType === 'call') {
      const suggested = c.base + c.bonus;
      const r = reviews.get(Number(l.lineId));
      call = {
        status: r ? 'confirmed' : 'pending',
        suggested,
        confirmed: r ? r.confirmedAmount : null,
        reviewId: r ? r.id : null,
        reason: r?.reason ?? '',
        reviewedBy: r?.createdByName ?? null,
        reviewedAt: r ? new Date(r.createdAt).toISOString() : null,
      };
      if (r) {
        base = r.confirmedAmount;
        bonus = 0;
        if (r.confirmedAmount !== suggested) formula = `${formula}；扩钟确认为 ¥${(r.confirmedAmount / 100).toFixed(2)}`;
      } else formula = `${formula}（扩钟待确认）`;
    }
    return { ...l, versionId, minutes: c.board !== null ? c.minutes : m, formula, board: c.board, call, base: l.sign * base, bonus: l.sign * bonus };
  });
}

const baseInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('percent'), rateBp: z.number().int('比例最多两位小数').min(0, '比例不能为负').max(MAX_RATE_BP, '比例不能超过 100%') }),
  z.object({
    kind: z.literal('fixed'),
    perClock: z
      .object({ standard: cents('每钟金额').max(1_000_000).optional(), professional: cents('每钟金额').max(1_000_000).optional(), premium: cents('每钟金额').max(1_000_000).optional() })
      .refine((p) => PRICE_TIERS.some((t) => p[t] !== undefined), '每钟固定金额请至少填一档'),
  }),
]);

const boardRate = (label: string) => z.number().int(`${label}请填到分`).min(0, `${label}不能为负`).max(MAX_CLOCK_BOARD_RATE, `${label}过大`);
const boardKey = z.string().regex(/^[a-z0-9_]{1,20}$/, '板块编号不正确');
const boardInput = z
  .object({
    key: boardKey,
    name: z.string().trim().min(1, '板块请写名称').max(20, '板块名称最多 20 字'),
    unit: z.enum(['minute', 'clock']).optional(),
    professional: boardRate('专业单价'),
    premium: boardRate('资深单价'),
  })
  .superRefine((b, ctx) => {
    const isClock = boardUnitOf(b) === 'clock';
    const max = isClock ? MAX_CLOCK_BOARD_RATE : MAX_MINUTE_RATE;
    const unitLabel = isClock ? '每钟' : '每分钟';
    if (b.professional > max) ctx.addIssue({ code: 'custom', path: ['professional'], message: `专业${unitLabel}金额过大` });
    if (b.premium > max) ctx.addIssue({ code: 'custom', path: ['premium'], message: `资深${unitLabel}金额过大` });
  });
const perMinuteInput = z
  .object({
    boards: z.array(boardInput).min(1, '按板块至少要一个板块').max(MAX_MINUTE_BOARDS, `板块最多 ${MAX_MINUTE_BOARDS} 个`),
    categoryIds: z.record(z.string().regex(/^[1-9]\d*$/, '项目分类编号不正确'), boardKey).optional(),
    categories: z.record(z.string().trim().min(1).max(40), boardKey).default({}),
    items: z.record(z.string().regex(/^\d+$/, '项目编号不正确'), boardKey).default({}),
  })
  .superRefine((p, ctx) => {
    const keys = new Set(p.boards.map((b) => b.key));
    if (keys.size !== p.boards.length) ctx.addIssue({ code: 'custom', message: '板块编号重复' });
    if (new Set(p.boards.map((b) => b.name)).size !== p.boards.length) ctx.addIssue({ code: 'custom', message: '板块名称重复' });
    for (const k of [...Object.values(p.categoryIds ?? {}), ...Object.values(p.categories), ...Object.values(p.items)]) {
      if (!keys.has(k)) ctx.addIssue({ code: 'custom', message: `归到了不存在的板块「${k}」` });
    }
  });

export const CommissionInput = z.object({
  rules: z.object({
    base: baseInput,
    designatedBonus: cents('点钟奖励').max(1_000_000, '点钟奖励过大'),
    items: z.record(z.string().regex(/^\d+$/, '项目编号不正确'), baseInput).default({}),
    // 8.2.2：扩钟奖励（不填与点钟一样）、按星级的提成
    callBonus: cents('扩钟奖励').max(1_000_000, '扩钟奖励过大').nullable().default(null),
    stars: z.record(z.string().regex(/^([1-9]|10)$/, '星级应为 1–10'), baseInput).default({}),
    // 12.08：按分钟（实际分钟 × 板块单价）；不填照原来的规则
    perMinute: perMinuteInput.nullable().default(null),
    calcVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  }),
  note: z.string().trim().max(100, '说明最多 100 字').default(''),
});

export function registerCommissionRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  app.get('/api/admin/technicians/commission', { preHandler: guardAny('settings.manage', 'report.commission') }, async () => commissionSettings(sql));

  // 保存即新增一个版本，立即生效（之后结账的钟按新规则）；旧版本保留，可在历史里看
  app.put('/api/admin/technicians/commission', { preHandler: guard('settings.manage') }, async (req) => {
    const { rules, note } = parse(CommissionInput, req.body);
    const itemIds = [...new Set([...Object.keys(rules.items), ...Object.keys(rules.perMinute?.items ?? {})])].map(Number);
    if (itemIds.length) {
      const found = await sql<{ id: number }[]>`SELECT id FROM service_items WHERE id IN ${sql(itemIds)}`;
      if (found.length !== itemIds.length) throw badRequest('有项目不存在，请刷新后重试');
    }
    await sql.begin(async (tx) => {
      await lockSettings(tx);
      const before = (await commissionSettings(tx)).current.rules;
      // MC3：按板块提成补齐 categoryIds ↔ categories 双向对齐（主关联键为唯一分类 ID，改名不断链），
      // 并静默清洗上一版本遗留的已删空分类 ID 与停用脏旧分类名，彻底避免删分类后保存卡死
      let perMinute = rules.perMinute;
      if (perMinute) {
        const [allGroups, ungroupedCats] = await Promise.all([
          itemRoomGroupOptions(tx),
          tx<{ category: string }[]>`
            SELECT DISTINCT btrim(category) AS category
            FROM service_items
            WHERE technician_required AND active AND dish_deleted_at IS NULL AND room_group_id IS NULL AND btrim(category) <> ''`,
        ]);
        const byId = new Map(allGroups.map((g) => [g.id, g.name]));
        const byName = new Map(allGroups.map((g) => [g.name, g.id]));
        const liveUngrouped = new Set(ungroupedCats.map((r) => r.category));
        const prevCatIds = new Set(Object.keys(before.perMinute?.categoryIds ?? {}));
        const normalizedBoards = perMinute.boards.map((b) =>
          boardUnitOf(b) === 'clock'
            ? { key: b.key, name: b.name, unit: 'clock' as const, professional: b.professional, premium: b.premium }
            : { key: b.key, name: b.name, professional: b.professional, premium: b.premium },
        );
        const catIds: Record<string, string> = {};
        const cats: Record<string, string> = {};
        if (perMinute.categoryIds !== undefined) {
          for (const [idStr, bk] of Object.entries(perMinute.categoryIds)) {
            const gname = byId.get(Number(idStr));
            if (gname !== undefined) {
              catIds[idStr] = bk;
              cats[gname] = bk;
            } else if (!prevCatIds.has(idStr)) {
              throw badRequest('有项目分类不存在，请刷新后重试');
            }
          }
          for (const [name, bk] of Object.entries(perMinute.categories)) {
            const gid = byName.get(name);
            if (gid !== undefined) {
              // 兼容 categoryIds 不完整但 categories 带有有效正式分类名映射的旧规则/调用方，回填 ID 避免静默掉板块
              if (catIds[String(gid)] === undefined) {
                catIds[String(gid)] = bk;
                cats[name] = bk;
              }
            } else if (allGroups.length === 0 || liveUngrouped.has(name)) {
              cats[name] = bk;
            }
          }
        } else {
          for (const [name, bk] of Object.entries(perMinute.categories)) {
            cats[name] = bk;
            const gid = byName.get(name);
            if (gid !== undefined) catIds[String(gid)] = bk;
          }
        }
        perMinute = { ...perMinute, boards: normalizedBoards, categoryIds: catIds, categories: cats };
      }
      // 新保存的版本一律用最新的算法 calcVersion: 3（2 是按板块扩钟叠加 callBonus + 两档优先序，3 再加超时封顶、加单钟算半钟，店主 2027-01-02 JD2、JD3），
      // 不看页面带来的是几；历史版本不改写，已经结了的照旧算
      const savedRules: CommissionRules = { ...rules, perMinute, calcVersion: 3 };
      // 生效时间用应用的时钟：结账时刻（checkouts.created_at）也是应用的时钟记的，按它取规则。原来用数据库的 now()，
      // 数据库的时钟比应用慢时（例如跑在时钟漂移的虚拟机里），刚结的钟会被算成改规则之后结的（Codex 在 main v0.7.20 复测首轮）
      const effectiveAt = new Date();
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO commission_rule_versions (rules, note, created_by, effective_at, store_id)
        VALUES (${tx.json(savedRules as never)}, ${note}, ${req.actor.id}, ${effectiveAt}, ${currentStoreId()}) RETURNING id`;
      await writeAudit(tx, {
        staffId: req.actor.id,
        action: 'settings_updated',
        targetType: 'settings',
        targetId: row!.id,
        detail: { key: 'commission_rules', before, after: savedRules, note },
        ip: req.ip,
      });
    });
    return commissionSettings(sql);
  });
}
