// 技师（S6 第一步，v0.7.0）：技师名册、技师规则、需要技师的项目、技师业绩。
// 挂账时选技师在 frontdesk/bills.ts；钟房看板、轮钟排队、上下钟计时与提成在第二步。
//
// 名册是主数据：可以改名字、等级、可做分类，不删除（离职的停用）；工号保存后不变，纸质单与历史明细都按工号对得上。
// 明细只记技师编号，显示时取当前的工号与名字（与经办人的显示方式一致）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ISO_DATE } from '@shared/business-date';
import { PRICE_TIERS, sortTiers, type PriceTier } from '@shared/catalog';
import { DEFAULT_TECH_KINDS, MAX_TECH_KIND } from '@shared/technician-admin';
import { MAX_SKILL_TAG, MAX_SKILL_TAGS, MAX_TECH_INTRO } from '@shared/technician-ranking';
import { MAX_PREP_MINUTES, PREP_OVERDUE } from '@shared/clockroom';
import {
  CALL_TYPES,
  DEFAULT_TECHNICIAN_RULES,
  gradeLabel,
  gradeName,
  isTechGrade,
  MAX_EXTRA_KINDS,
  MAX_TECH_NAME,
  TECH_GRADES,
  MAX_TECH_STAR,
  TECH_NO_PATTERN,
  type FrontdeskTechnicians,
  type TechSkillGroup,
  type Technician,
  type TechnicianAdmin,
  type TechnicianReport,
  type TechnicianRules,
} from '@shared/technicians';
import type { Db } from '../db';
import { guard, guardAny } from '../auth/guard';
import type { Deps } from '../lib/context';
import { ctxOf } from '../lib/context';
import { badRequest, conflict, notFound } from '../lib/errors';
import { productWrite } from './product-library-hook';
import { pricesColumn } from './pricing';
import { auditOp } from '../lib/op-audit';
import { idParam, parse } from '../lib/validate';
import { businessDate } from './frontdesk/common';
import { wakeGuestMassageCatalogWatchers } from './guest-massage-live';
import { settledTechnicianLines, withCommission } from './commission';
import { loadClockroomRules, lockQueue, queueSnapshot, signOutOnDeactivate } from './clockroom';
import { saveRuleSetting } from '../lib/rule-settings';
import { settingRow, type SettingSource } from '../lib/store-settings';
import { currentStoreId, storeIn } from '../lib/store-context';
import { takenAs } from '../lib/taken';
import { maskPhone } from '@shared/mask';

export async function loadTechnicianRules(db: SettingSource): Promise<TechnicianRules> {
  const row = await settingRow<Partial<TechnicianRules>>(db, 'technician_rules');
  return { ...DEFAULT_TECHNICIAN_RULES, ...row?.value };
}

/** 技师类型的清单（8.1.15）：技师管理的名册页签里维护，没设过用默认的 */
export async function loadTechnicianKinds(db: Db): Promise<string[]> {
  const row = await settingRow<string[]>(db, 'technician_kinds');
  return Array.isArray(row?.value) ? row.value : [...DEFAULT_TECH_KINDS];
}

// skill_items（1206-04）：单独勾的项目，名字、分类取项目当前的；项目删了的自然不在
const TECH_COLUMNS = (db: Db) => db`
  t.id, t.tech_no, t.name, t.gender, t.grade, t.skills, t.active, t.sort_order, t.note, t.is_synthetic, t.suspended_at, t.suspended_reason,
  t.nickname, t.kind, t.extra_kinds, t.hired_on, t.left_on, t.group_id, t.height_cm, t.weight_kg, t.star, t.listed, t.intro, t.skill_tags, t.customer_visible,
  coalesce((SELECT json_agg(json_build_object('id', si.id, 'name', si.name, 'category', coalesce(nullif(si.category, ''), '其他')) ORDER BY si.sort_order, si.id)
            FROM service_items si WHERE si.id = ANY(t.skill_item_ids)), '[]'::json) AS skill_items`;

/** 按工号排序：数字工号按数值（2 号在 10 号前面），其余按字母 */
const ORDER = (db: Db) => db`t.active DESC, t.sort_order, (t.tech_no ~ '^[0-9]+$') DESC, length(t.tech_no), t.tech_no COLLATE "C", t.id`;

export async function loadTechnicians(db: Db, ids?: number[]): Promise<Map<number, Technician>> {
  const unique = [...new Set(ids ?? [])];
  if (ids && unique.length === 0) return new Map();
  const rows = await db<Technician[]>`
    SELECT ${TECH_COLUMNS(db)} FROM technicians t WHERE ${storeIn(db, 't.store_id')} ${ids ? db`AND t.id IN ${db(unique)}` : db``} ORDER BY ${ORDER(db)}`;
  return new Map(rows.map((r) => [r.id, r]));
}

/** 前台选技师：在职技师与今日（当前营业日）已上的钟数 */
export async function frontdeskTechnicians(db: Db, deps: Deps): Promise<FrontdeskTechnicians> {
  const rules = await loadTechnicianRules(db);
  const today = await businessDate(db, deps, new Date());
  const technicians = await db<FrontdeskTechnicians['technicians']>`
    SELECT ${TECH_COLUMNS(db)},
           coalesce((SELECT sum(l.quantity) FROM bill_lines l
                     WHERE l.technician_id = t.id AND l.status = 'active' AND l.business_date = ${today}), 0)::int AS today_clocks
    FROM technicians t WHERE t.active AND t.store_id = ${currentStoreId()} ORDER BY ${ORDER(db)}`;
  // 8.1.37：带上今天的排位，前台按轮钟选人时能看出谁没上牌、谁在钟上、轮到谁
  const snap = await queueSnapshot(db, today);
  return { rules, technicians: technicians.map((t) => ({ ...t, queue: snap.get(t.id) ?? { state: 'off' as const, busy: false, position: null, rank: null, booking: null } })) };
}

export async function technicianAdmin(db: Db): Promise<TechnicianAdmin> {
  const rules = await loadTechnicianRules(db);
  const metaOf = async (key: string) =>
    (
      await db<{ updatedAt: string; updatedBy: string | null }[]>`
        SELECT s.updated_at, st.display_name AS updated_by FROM settings s LEFT JOIN staff st ON st.id = s.updated_by WHERE s.key = ${key}`
    )[0];
  const meta = await metaOf('technician_rules');
  const crMeta = await metaOf('clockroom_rules');
  const technicians = await db<(Omit<TechnicianAdmin['technicians'][number], 'phoneMasked' | 'hasPhone'> & { phone: string })[]>`
    SELECT ${TECH_COLUMNS(db)}, t.phone, t.created_at, t.updated_at,
           (SELECT count(*) FROM bill_lines l WHERE l.technician_id = t.id)::int AS line_count
    FROM technicians t WHERE t.store_id = ${currentStoreId()} ORDER BY ${ORDER(db)}`;
  // 分类按价目表里的顺序（与「价目与套餐」一致），不依赖数据库的排序规则
  const categories = await db<{ category: string }[]>`
    SELECT coalesce(nullif(category, ''), '其他') AS category FROM service_items GROUP BY 1 ORDER BY min(sort_order), min(id)`;
  const skillOptions = await loadSkillOptions(db);
  return {
    rules,
    rulesUpdatedAt: meta ? new Date(meta.updatedAt).toISOString() : null,
    rulesUpdatedBy: meta?.updatedBy ?? null,
    clockroomRules: await loadClockroomRules(db),
    clockroomUpdatedAt: crMeta ? new Date(crMeta.updatedAt).toISOString() : null,
    clockroomUpdatedBy: crMeta?.updatedBy ?? null,
    // 手机号只给打码的（8.2.2，复用 @shared/mask）：页面、导出都看不到全号；要改的重新输入
    technicians: technicians.map(({ phone, ...t }) => ({
      ...t,
      phoneMasked: phone ? maskPhone(phone) : '',
      hasPhone: phone !== '',
      createdAt: new Date(t.createdAt).toISOString(),
      updatedAt: new Date(t.updatedAt).toISOString(),
    })),
    categories: categories.map((c) => c.category),
    skillOptions,
    kinds: await loadTechnicianKinds(db),
  };
}

/**
 * 编辑技师「能做的项目」的选项（1206-04，店主 2026-12-06「只展示按摩及助浴板块，按照单个项目匹配」）：
 * 只列在用、要技师的项目（入场、餐饮、娱乐没有要技师的项目，自然不列），按分类分组，分类与项目都照价目表的顺序；
 * tiers 是本店这个项目有哪几档价（等级对不上的页面上标出来）
 */
export async function loadSkillOptions(db: Db): Promise<TechSkillGroup[]> {
  const rows = await db<{ id: number; category: string; name: string; prices: { tier: PriceTier }[] }[]>`
    SELECT i.id, coalesce(nullif(i.category, ''), '其他') AS category, i.name, ${pricesColumn(db)} AS prices
    FROM service_items i WHERE i.technician_required AND i.active ORDER BY i.sort_order, i.id`;
  const groups = new Map<string, TechSkillGroup>();
  for (const r of rows) {
    const g = groups.get(r.category) ?? { category: r.category, items: [] };
    g.items.push({ id: Number(r.id), name: r.name, tiers: sortTiers(r.prices).map((p) => p.tier) });
    groups.set(r.category, g);
  }
  return [...groups.values()];
}

/**
 * 保存前核对单独勾的项目（1206-04）：都要是收银项目里有的、要技师的；整类已经勾了的那一类里的项目不再单独记
 * （整类 = 这一类以后新加的项目也做）。返回要写进 skill_item_ids 的编号
 */
async function skillItemIdsOf(db: Db, skills: string[], ids: number[]): Promise<number[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  const rows = await db<{ id: number; category: string; technicianRequired: boolean }[]>`
    SELECT id, coalesce(nullif(category, ''), '其他') AS category, technician_required FROM service_items WHERE id IN ${db(unique)}`;
  const found = new Map(rows.map((r) => [Number(r.id), r]));
  for (const id of unique) {
    if (!found.get(id)?.technicianRequired) throw badRequest('能做的项目里有已经不在、或不需要技师的项目，请刷新页面后重新勾选', { field: 'skillItemIds' });
  }
  return unique.filter((id) => !skills.includes(found.get(id)!.category));
}

const skillsInput = z
  .array(z.string().trim().min(1, '分类不能为空').max(16, '分类最多 16 个字'))
  .max(30, '可做的分类最多 30 个')
  .default([])
  .transform((list) => [...new Set(list)]);

const TechnicianInput = z.object({
  name: z.string().trim().min(1, '请填写技师名字').max(MAX_TECH_NAME, `名字最多 ${MAX_TECH_NAME} 个字`),
  gender: z.enum(['male', 'female'], '请选择性别'),
  // 12.08（TK1）：新建、改等级只能专业 / 资深；还没迁的「标准」修改别的资料时可以原样带回（handler 里核对）
  grade: z.enum(PRICE_TIERS, '请选择技师等级'),
  skills: skillsInput,
  // 1206-04：单独勾的项目（service_items.id）。不带的（导入、旧页面）新建时为空、修改时不动
  skillItemIds: z.array(z.number().int().positive()).max(300, '单独勾的项目最多 300 个').optional(),
  note: z.string().trim().max(100, '备注最多 100 字').default(''),
  active: z.boolean().default(true),
  // 1205-10：挂牌 / 未挂牌。不带的新建时挂牌、修改时不动
  listed: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(9999).default(0),
  // 8.1.15：花名、类型、入职日期。不带的（后台原来的名册卡片）新建时为空、修改时不动
  nickname: z.string().trim().max(MAX_TECH_NAME, `花名最多 ${MAX_TECH_NAME} 个字`).optional(),
  kind: z.string().trim().max(MAX_TECH_KIND, `类型最多 ${MAX_TECH_KIND} 个字`).optional(),
  // 技师板块第 4 批（JF1）：兼做工种，可多个、不含主工种。不带的（旧页面、导入）新建时为空、修改时不动
  extraKinds: z
    .array(z.string().trim().min(1, '兼做工种不能为空').max(MAX_TECH_KIND, `工种最多 ${MAX_TECH_KIND} 个字`))
    .max(MAX_EXTRA_KINDS, `兼做工种最多 ${MAX_EXTRA_KINDS} 个`)
    .optional(),
  hiredOn: z.string().regex(ISO_DATE, '入职日期格式应为 YYYY-MM-DD').nullable().optional(),
  // 8.2.2：手机（不带的不动，空字符串清掉）、身高、体重、星级（不带的不动，null 清掉）
  phone: z
    .string()
    .transform((v) => v.replace(/[\s-]/g, ''))
    .pipe(z.string().regex(/^(1\d{10})?$/, '手机号应为 11 位'))
    .optional(),
  heightCm: z.number('身高要写厘米数').int('身高写整数厘米').min(100, '身高在 100–230 厘米之间').max(230, '身高在 100–230 厘米之间').nullable().optional(),
  weightKg: z.number('体重要写公斤数').int('体重写整数公斤').min(30, '体重在 30–200 公斤之间').max(200, '体重在 30–200 公斤之间').nullable().optional(),
  star: z.number('星级要写数字').int('星级写整数').min(1, `星级在 1–${MAX_TECH_STAR} 之间`).max(MAX_TECH_STAR, `星级在 1–${MAX_TECH_STAR} 之间`).nullable().optional(),
  // 技师板块第 5 批（迁移 708）：对客资料。不带的新建时为空 / 关、修改时不动
  intro: z.string().trim().max(MAX_TECH_INTRO, `一句话简介最多 ${MAX_TECH_INTRO} 字`).optional(),
  skillTags: z
    .array(z.string().trim().min(1, '擅长标签不能为空').max(MAX_SKILL_TAG, `擅长标签每个最多 ${MAX_SKILL_TAG} 字`))
    .max(MAX_SKILL_TAGS, `擅长标签最多 ${MAX_SKILL_TAGS} 个`)
    .transform((list) => [...new Set(list)])
    .optional(),
  customerVisible: z.boolean().optional(),
});

/**
 * 兼做工种（技师板块第 4 批，JF1）：去重、去掉和主工种一样的；新加的要在工种清单里（清单里已经去掉、这位技师原来就兼做的照旧留着）。
 * 没设主工种的不能兼做（不然「未分工种」那一队和兼做的队对不上，先设主工种）
 */
async function cleanExtraKinds(db: Db, main: string, extra: string[], before: readonly string[] = []): Promise<string[]> {
  const list = [...new Set(extra.map((k) => k.trim()).filter((k) => k && k !== main))];
  if (list.length && !main) throw badRequest('先设主工种（类型），再选兼做工种');
  const fresh = list.filter((k) => !before.includes(k));
  if (fresh.length) {
    const kinds = await loadTechnicianKinds(db);
    const bad = fresh.filter((k) => !kinds.includes(k));
    if (bad.length) throw badRequest(`兼做工种「${bad.join('、')}」不在清单里（${kinds.join('、')}），请先在「技师管理 → 名册」里加上`);
  }
  return list;
}

/** 类型要在清单里（没设类型可以；清单里已经去掉、这位技师原来就是这一类的照旧留着） */
async function assertKind(db: Db, kind: string | undefined, before = '') {
  if (!kind || kind === before) return;
  const kinds = await loadTechnicianKinds(db);
  if (!kinds.includes(kind)) throw badRequest(`技师类型「${kind}」不在清单里（${kinds.join('、')}），请先在「技师管理 → 名册」里加上`);
}

const NewTechnicianInput = TechnicianInput.extend({
  techNo: z.string().trim().regex(TECH_NO_PATTERN, '工号为 1–6 位数字或字母，例如 08、A12'),
  grade: z.enum(TECH_GRADES, '技师等级只有专业、资深两档'),
});

/** 改等级只能改成专业 / 资深；原来就是旧等级「标准」、这次没改的照留（TK1） */
const assertGrade = (grade: PriceTier, before: PriceTier) => {
  if (grade !== before && !isTechGrade(grade)) throw badRequest('技师等级只有专业、资深两档', { field: 'grade' });
};

/** 批量改等级（12.08，TK1）：带上页面看到的原等级，期间被别人改过的整批拒绝 */
const GradesInput = z.object({
  grade: z.enum(TECH_GRADES, '技师等级只有专业、资深两档'),
  technicians: z
    .array(z.object({ id: z.number().int().positive(), from: z.enum(PRICE_TIERS) }))
    .min(1, '请先勾选要改等级的技师')
    .max(500, '一次最多改 500 位'),
});

const RulesInput = z.object({
  enabled: z.boolean(),
  requireTechnician: z.boolean(),
  tierByGrade: z.boolean(),
  defaultCallType: z.enum(CALL_TYPES, '默认上钟方式应为点钟或轮钟'),
  rankingRefreshSeconds: z.number('技师榜单的刷新间隔要写秒数').int('技师榜单的刷新间隔要写整数秒').min(10, '技师榜单最快 10 秒刷新一次').max(300, '技师榜单最慢 300 秒刷新一次'),
});

const prepMinutesInput = z.number('准备时长要写分钟数').int('准备时长要写整数分钟').min(1, '准备时长至少 1 分钟').max(MAX_PREP_MINUTES, `准备时长最多 ${MAX_PREP_MINUTES} 分钟`);
const ClockroomRulesInput = z.object({
  afterRotation: z.enum(['dispatch', 'finish'], '轮钟排尾的时机不正确'),
  afterDesignated: z.enum(['rotation', 'finish', 'keep', 'passed', 'end'], '点钟后的排位规则不正确'),
  rejectKeepsPlace: z.boolean(),
  rejectEndAfter: z.number().int().min(0, '次数不能为负').max(20, '次数最多 20'),
  backToEnd: z.boolean(),
  skipNeedsReason: z.boolean(),
  askQueued: z.boolean(),
  defaultMinutes: z.number().int().min(10, '一钟至少 10 分钟').max(240, '一钟最多 240 分钟'),
  remindMinutes: z.number().int().min(0).max(60, '提前提醒最多 60 分钟'),
  extensionAsDesignated: z.boolean(),
  changeItemMinutes: z.number('换项目的时限要写分钟数').int().min(0, '换项目的时限不能为负').max(120, '换项目的时限最多 120 分钟'),
  leaveAutoReturn: z.boolean(),
  callLateMinutes: z.number('叫号到房的超时要写分钟数').int('叫号到房的超时要写整数分钟').min(1, '叫号到房的超时至少 1 分钟').max(60, '叫号到房的超时最多 60 分钟'),
  overrunMinutes: z.number('下钟超时要写分钟数').int('下钟超时要写整数分钟').min(1, '下钟超时至少 1 分钟').max(120, '下钟超时最多 120 分钟'),
  // 12.08 第 2 批：泡池准备期
  prepEnabled: z.boolean(),
  prepMinutes: prepMinutesInput,
  prepMaleMinutes: prepMinutesInput.nullable(),
  prepFemaleMinutes: prepMinutesInput.nullable(),
  prepOverdue: z.enum(PREP_OVERDUE, '准备超时的处理不正确'),
  // 12.13 第 6 条：班次结束自动下牌
  shiftEndAutoOff: z.boolean(),
  // 2026-12-15 需求 2：单双钟加钟分界时长（默认 70 分钟：≤70 单钟，>70 双钟）
  singleClockMaxMinutes: z.number('单双钟分界时长要写分钟数').int('单双钟分界时长要写整数分钟').min(10, '单双钟分界至少 10 分钟').max(240, '单双钟分界最多 240 分钟'),
});

const ItemsInput = z.object({
  items: z
    .array(z.object({ id: z.number().int().positive(), required: z.boolean() }))
    .min(1, '没有要调整的项目')
    .max(500),
});

const describeTechnician = (t: { techNo: string; name: string; grade: PriceTier; active: boolean; listed?: boolean }) =>
  `${t.techNo} 号 ${t.name}（${gradeLabel(t.grade)}${t.active ? '' : '，已停用'}${t.listed === false ? '，未挂牌' : ''}）`;

/** 技师业绩与提成：时段内结账的技师明细，结账那一刻的明细（与部门构成、对账包的部门参考表同一口径）；时段内反结账的冲回 */
export async function technicianReport(db: Db, from: string, to: string): Promise<TechnicianReport> {
  const lines = await withCommission(db, await settledTechnicianLines(db, from, to));
  // 需要技师、但挂账时没有指定技师的明细（规则不要求必须选技师时会有）
  const [un] = await db<{ clocks: number; amount: number }[]>`
    WITH k AS (
      SELECT id, created_at, 1 AS sign FROM checkouts WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')}
      UNION ALL
      SELECT id, created_at, -1 FROM checkouts WHERE void_business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')}
    )
    SELECT coalesce(sum(k.sign * l.quantity), 0)::int AS clocks, coalesce(sum(k.sign * l.amount), 0)::bigint AS amount
    FROM k JOIN checkout_bills cb ON cb.checkout_id = k.id
    JOIN bill_lines l ON l.bill_id = cb.bill_id AND l.posted_at <= k.created_at AND (l.voided_at IS NULL OR l.voided_at > k.created_at)
    WHERE l.technician_id IS NULL AND l.source = 'therapist'`;
  const techs = await loadTechnicians(db);
  const blank = (t: Technician): TechnicianReport['rows'][number] => ({
    technicianId: t.id,
    techNo: t.techNo,
    name: t.name,
    grade: t.grade,
    active: t.active,
    clocks: 0,
    designated: 0,
    rotation: 0,
    call: 0,
    extension: 0,
    amount: 0,
    commission: { base: 0, bonus: 0, total: 0 },
  });
  const byTech = new Map<number, TechnicianReport['rows'][number]>();
  for (const l of lines) {
    const x = byTech.get(l.technicianId) ?? blank(techs.get(l.technicianId)!);
    const q = l.sign * l.quantity;
    x.clocks += q;
    x.amount += l.sign * l.amount;
    // 8.2.2：加钟单列，点钟、轮钟、扩钟都不含加钟
    if (l.extension) x.extension += q;
    else if (l.callType === 'designated') x.designated += q;
    else if (l.callType === 'call') x.call += q;
    else x.rotation += q;
    x.commission!.base += l.base;
    x.commission!.bonus += l.bonus;
    x.commission!.total += l.base + l.bonus;
    // 12.08：还没确认的扩钟按建议金额（基本提成 + 扩钟提成）算进合计，另列「其中待确认」
    if (l.call?.status === 'pending') x.commission!.pending = (x.commission!.pending ?? 0) + l.base + l.bonus;
    byTech.set(l.technicianId, x);
  }
  // 在职技师都列出（没有钟的也列，排轮钟时看得出谁少）；停用的只在有业绩时列出
  for (const t of techs.values()) if (t.active && !byTech.has(t.id)) byTech.set(t.id, blank(t));
  const order = [...techs.keys()];
  const list = [...byTech.values()].sort((a, b) => b.clocks - a.clocks || b.amount - a.amount || order.indexOf(a.technicianId) - order.indexOf(b.technicianId));
  const totals = list.reduce(
    (s, r) => ({
      clocks: s.clocks + r.clocks,
      designated: s.designated + r.designated,
      rotation: s.rotation + r.rotation,
      call: s.call + r.call,
      extension: s.extension + r.extension,
      amount: s.amount + r.amount,
      commission: {
        base: s.commission.base + r.commission!.base,
        bonus: s.commission.bonus + r.commission!.bonus,
        total: s.commission.total + r.commission!.total,
        ...(s.commission.pending || r.commission!.pending ? { pending: (s.commission.pending ?? 0) + (r.commission!.pending ?? 0) } : {}),
      },
    }),
    { clocks: 0, designated: 0, rotation: 0, call: 0, extension: 0, amount: 0, commission: { base: 0, bonus: 0, total: 0 } as { base: number; bonus: number; total: number; pending?: number } },
  );
  return { from, to, rows: list, totals, unassigned: { clocks: un!.clocks, amount: un!.amount } };
}

/** 没有「看技师提成」权限时去掉提成 */
export const withoutCommission = (r: TechnicianReport): TechnicianReport => ({
  ...r,
  rows: r.rows.map(({ commission: _c, ...row }) => row),
  totals: { clocks: r.totals.clocks, designated: r.totals.designated, rotation: r.totals.rotation, call: r.totals.call, extension: r.totals.extension, amount: r.totals.amount },
});

export function registerTechnicianRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;

  app.get('/api/frontdesk/technicians', { preHandler: guard('frontdesk.read') }, async () => frontdeskTechnicians(sql, deps));

  app.get('/api/admin/technicians', { preHandler: guardAny('technician.manage', 'settings.manage', 'catalog.manage', 'audit.read') }, async () => technicianAdmin(sql));

  app.post('/api/admin/technicians', { preHandler: guard('technician.manage') }, async (req) => {
    const t = parse(NewTechnicianInput, req.body);
    await assertKind(sql, t.kind);
    const extraKinds = await cleanExtraKinds(sql, t.kind ?? '', t.extraKinds ?? []);
    await sql
      .begin(async (tx) => {
        const skillItemIds = await skillItemIdsOf(tx, t.skills, t.skillItemIds ?? []);
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO technicians (tech_no, name, gender, grade, skills, skill_item_ids, active, sort_order, note, created_by, nickname, kind, extra_kinds, hired_on, phone,
                                   height_cm, weight_kg, star, listed, intro, skill_tags, customer_visible)
          VALUES (${t.techNo}, ${t.name}, ${t.gender}, ${t.grade}, ${t.skills}::text[], ${skillItemIds}::bigint[], ${t.active}, ${t.sortOrder}, ${t.note}, ${req.actor.id},
                  ${t.nickname ?? ''}, ${t.kind ?? ''}, ${extraKinds}::text[], ${t.hiredOn ?? null}, ${t.phone ?? ''}, ${t.heightCm ?? null}, ${t.weightKg ?? null}, ${t.star ?? null}, ${t.listed ?? true},
                  ${t.intro ?? ''}, ${t.skillTags ?? []}::text[], ${t.customerVisible ?? false})
          RETURNING id`;
        await auditOp(tx, req, {
          action: 'technician_saved',
          targetType: 'technician',
          targetId: row!.id,
          detail: { ...t, extraKinds, skillItemIds, listed: t.listed ?? true, phone: t.phone ? maskPhone(t.phone) : '', summary: `新建技师 ${describeTechnician(t)}` },
        });
      })
      .catch(takenAs(null, () => conflict('TECH_NO_TAKEN', `工号 ${t.techNo} 已有技师在用（停用的也算），请换一个工号`)));
    return technicianAdmin(sql);
  });

  app.put('/api/admin/technicians/:id', { preHandler: guard('technician.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const t = parse(TechnicianInput, req.body);
    await sql.begin(async (tx) => {
      // 8.1.37：停用、设为未挂牌（1205-10）要动今天的排位，先拿技师队列锁再锁技师一行（与休假单批准同一个顺序）。
      // 技师板块第 4 批：改工种、兼做工种也改他在哪几列排队，同样先拿队列锁，和派钟、调排位串行（派钟按工种核对排在前面的人）
      if (!t.active || t.listed === false || t.kind !== undefined || t.extraKinds !== undefined) await lockQueue(tx);
      if (!t.active) await tx`SELECT id FROM technician_groups WHERE leader_id = ${id} ORDER BY id FOR UPDATE`;
      const [before] = await tx<(Technician & { phone: string; staffId: number | null })[]>`
        SELECT ${TECH_COLUMNS(tx)}, t.phone, t.staff_id FROM technicians t WHERE t.id = ${id} AND t.store_id = ${currentStoreId()} FOR UPDATE`;
      if (!before) throw notFound('技师不存在');
      assertGrade(t.grade, before.grade);
      const label = `${before.techNo} 号 ${before.name}`;
      const listed = t.listed ?? before.listed;
      const deactivating = before.active && !t.active;
      if (deactivating) await signOutOnDeactivate(tx, deps, { id, label }, req.actor.id, new Date());
      else if (t.active && before.listed && !listed) await signOutOnDeactivate(tx, deps, { id, label }, req.actor.id, new Date(), '未挂牌');
      if (deactivating) await tx`UPDATE technician_groups SET leader_id = NULL, updated_at = now() WHERE leader_id = ${id}`;
      await assertKind(tx, t.kind, before.kind);
      // 8.1.15：停用（离职）记下离职日期（没记过的记当前营业日），重新启用清掉；花名、类型、入职日期没带的不动
      const leftOn = t.active ? null : (before.leftOn ?? (await businessDate(tx, deps, new Date())));
      const extra = { nickname: t.nickname ?? before.nickname, kind: t.kind ?? before.kind, hiredOn: t.hiredOn === undefined ? before.hiredOn : t.hiredOn };
      // 兼做工种没带的不动；主工种改成原来兼做的那一个时，兼做里自动去掉它（库里的 CHECK 不许兼做含主工种）
      const extraKinds = await cleanExtraKinds(tx, extra.kind.trim(), t.extraKinds ?? before.extraKinds, before.extraKinds);
      // 8.2.2：手机、身高、体重、星级没带的不动
      const profile = {
        phone: t.phone ?? before.phone,
        heightCm: t.heightCm === undefined ? before.heightCm : t.heightCm,
        weightKg: t.weightKg === undefined ? before.weightKg : t.weightKg,
        star: t.star === undefined ? before.star : t.star,
      };
      // 技师板块第 5 批：对客资料没带的不动
      const facing = {
        intro: t.intro ?? before.intro,
        skillTags: t.skillTags ?? before.skillTags,
        customerVisible: t.customerVisible ?? before.customerVisible,
      };
      // 1206-04：单独勾的项目没带的不动（整类改了以后，落在整类里的那几项顺手去掉）
      const skillItemIds = await skillItemIdsOf(tx, t.skills, t.skillItemIds ?? before.skillItems.map((x) => x.id));
      await tx`
        UPDATE technicians SET name = ${t.name}, gender = ${t.gender}, grade = ${t.grade}, skills = ${t.skills}::text[], skill_item_ids = ${skillItemIds}::bigint[], active = ${t.active},
               sort_order = ${t.sortOrder}, note = ${t.note}, nickname = ${extra.nickname}, kind = ${extra.kind}, extra_kinds = ${extraKinds}::text[], hired_on = ${extra.hiredOn},
               left_on = ${leftOn}, phone = ${profile.phone}, height_cm = ${profile.heightCm}, weight_kg = ${profile.weightKg}, star = ${profile.star},
               listed = ${listed}, intro = ${facing.intro}, skill_tags = ${facing.skillTags}::text[], customer_visible = ${facing.customerVisible},
               staff_id = ${deactivating ? null : before.staffId}, updated_at = now()
        WHERE id = ${id}`;
      await auditOp(tx, req, {
        action: 'technician_saved',
        targetType: 'technician',
        targetId: id,
        detail: {
          name: t.name,
          before: {
            name: before.name,
            gender: before.gender,
            grade: before.grade,
            skills: before.skills,
            skillItemIds: before.skillItems.map((x) => x.id),
            active: before.active,
            listed: before.listed,
            sortOrder: before.sortOrder,
            note: before.note,
            nickname: before.nickname,
            kind: before.kind,
            extraKinds: before.extraKinds,
            hiredOn: before.hiredOn,
            phone: before.phone ? maskPhone(before.phone) : '',
            heightCm: before.heightCm,
            weightKg: before.weightKg,
            star: before.star,
            intro: before.intro,
            skillTags: before.skillTags,
            customerVisible: before.customerVisible,
          },
          after: { ...t, ...extra, extraKinds, ...profile, ...facing, skillItemIds, listed, phone: profile.phone ? maskPhone(profile.phone) : '' },
          summary: `修改技师 ${describeTechnician({ ...t, listed, techNo: before.techNo })}`,
        },
      });
    });
    wakeGuestMassageCatalogWatchers();
    return technicianAdmin(sql);
  });

  // 批量改等级（技师项目与提成 12.08，TK1）：把还没迁的「标准」（或勾选的任意几位）一次改成专业 / 资深。
  // 技师按编号升序锁行（与名册保存同一把行锁），核对原等级没被别人改过，逐位记审计。
  // 已经是目标等级的不动、不报错：超时以后原样重提（或别人刚好也改成这一档）结果一样，不会把成功的那次说成「被别人改过」
  app.put('/api/admin/technicians/grades', { preHandler: guard('technician.manage') }, async (req) => {
    const { grade, technicians: picked } = parse(GradesInput, req.body);
    const ids = [...new Set(picked.map((p) => p.id))].sort((a, b) => a - b);
    const expect = new Map(picked.map((p) => [p.id, p.from]));
    await sql.begin(async (tx) => {
      const rows = await tx<{ id: number; techNo: string; name: string; grade: PriceTier }[]>`
        SELECT id, tech_no, name, grade FROM technicians WHERE id IN ${tx(ids)} AND store_id = ${currentStoreId()} ORDER BY id FOR UPDATE`;
      if (rows.length !== ids.length) throw notFound('勾选的技师里有不在本店的，请刷新后重试');
      const stale = rows.filter((r) => r.grade !== grade && r.grade !== expect.get(Number(r.id)));
      if (stale.length) {
        throw conflict('TECH_GRADE_STALE', `${stale.map((r) => `${r.techNo} 号 ${r.name}`).join('、')} 的等级刚被别人改过，请刷新后重新勾选`);
      }
      for (const r of rows) {
        if (r.grade === grade) continue;
        await tx`UPDATE technicians SET grade = ${grade}, updated_at = now() WHERE id = ${r.id}`;
        await auditOp(tx, req, {
          action: 'technician_saved',
          targetType: 'technician',
          targetId: Number(r.id),
          detail: { name: r.name, before: { grade: r.grade }, after: { grade }, summary: `批量改等级：${r.techNo} 号 ${r.name} ${gradeName(r.grade)} → ${gradeName(grade)}` },
        });
      }
    });
    wakeGuestMassageCatalogWatchers();
    return technicianAdmin(sql);
  });

  // 技师规则：只改提交的字段，其余沿用当前规则（与前台规则相同的做法）
  app.put('/api/admin/technicians/rules', { preHandler: guard('settings.manage') }, async (req) => {
    await saveRuleSetting(sql, 'technician_rules', loadTechnicianRules, (before) => parse(RulesInput, { ...before, ...parse(RulesInput.partial(), req.body) }), ctxOf(req));
    wakeGuestMassageCatalogWatchers();
    return technicianAdmin(sql);
  });

  // 钟房与轮钟规则：只改提交的字段（与技师规则相同的做法）
  app.put('/api/admin/technicians/clockroom-rules', { preHandler: guard('settings.manage') }, async (req) => {
    await saveRuleSetting(sql, 'clockroom_rules', loadClockroomRules, (before) => parse(ClockroomRulesInput, { ...before, ...parse(ClockroomRulesInput.partial(), req.body) }), ctxOf(req));
    wakeGuestMassageCatalogWatchers();
    return technicianAdmin(sql);
  });

  // 需要技师的项目：只提交要改的项目（与同时进行的项目编辑按项目 id 升序加锁，串行）
  app.put('/api/admin/technicians/items', { preHandler: guard('catalog.manage'), ...productWrite(deps, '设要不要技师') }, async (req) => {
    const { items } = parse(ItemsInput, req.body);
    const ids = [...new Set(items.map((i) => i.id))];
    if (ids.length !== items.length) throw badRequest('同一个项目提交了两次');
    await sql.begin(async (tx) => {
      const rows = await tx<{ id: number; name: string; technicianRequired: boolean }[]>`
        SELECT id, name, technician_required FROM service_items WHERE id IN ${tx(ids)} ORDER BY id FOR UPDATE`;
      if (rows.length !== ids.length) throw notFound('有项目不存在，请刷新后重试');
      const want = new Map(items.map((i) => [i.id, i.required]));
      const changed = rows.filter((r) => r.technicianRequired !== want.get(r.id));
      if (changed.length === 0) return;
      const on = changed.filter((r) => want.get(r.id)).map((r) => r.id);
      const off = changed.filter((r) => !want.get(r.id)).map((r) => r.id);
      if (on.length) await tx`UPDATE service_items SET technician_required = true, updated_at = now() WHERE id IN ${tx(on)}`;
      if (off.length) await tx`UPDATE service_items SET technician_required = false, updated_at = now() WHERE id IN ${tx(off)}`;
      const names = (list: number[]) => rows.filter((r) => list.includes(r.id)).map((r) => r.name);
      await auditOp(tx, req, {
        action: 'items_technician_updated',
        targetType: 'item',
        detail: {
          required: names(on),
          notRequired: names(off),
          summary: [on.length ? `需要技师：${names(on).join('、')}` : '', off.length ? `不需要技师：${names(off).join('、')}` : ''].filter(Boolean).join('；'),
        },
      });
    });
    return { updated: items.length };
  });
}

/** 明细上的技师（JSON：id、工号、名字、点钟 / 轮钟）；line 为 bill_lines 的别名 */
export const lineTechnicianSql = (db: Db, line: string) => db`
  (SELECT json_build_object('id', t.id, 'techNo', t.tech_no, 'name', t.name, 'callType', ${db(`${line}.call_type`)})
   FROM technicians t WHERE t.id = ${db(`${line}.technician_id`)})`;

/** 明细上的技师文字（结账单、对账包用），例如「08 号 小李 · 点钟」 */
export const technicianTextSql = (db: Db, line: string) => db`
  (SELECT t.tech_no || ' 号 ' || t.name || ' · ' || CASE ${db(`${line}.call_type`)} WHEN 'designated' THEN '点钟' WHEN 'call' THEN '扩钟' ELSE '轮钟' END
   FROM technicians t WHERE t.id = ${db(`${line}.technician_id`)})`;
