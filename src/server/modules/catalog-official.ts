// 技师项目核对。有生效中的价目表时（店主 2026-12-26，docs/PRICE_CATALOG.md 第 19 节，PC45）照它的「按摩及助浴价格」核对：平时切换生效、
// 改价目时已经自动同步，这里只列还对不上的，点套用照价目表再同步一次；下面照 12-08 正式表的只在还没有生效的价目表时用。
//
// 按正式表核对项目（技师项目与提成 12.08 第 3 批，docs/TECH_COMMISSION_1208.md 第 6 节，TK15、TK16）：
//   · GET 只读核对：正式表一行对系统里的一个项目（名称不管空格、全角半角括号），列出要改的分类、时长、钟型，系统里没有的要新建；
//   · POST 生效：带核对时的摘要与操作编号——已有的项目改名称里的空格、分类、时长、钟型，标「需要技师」，价格一律不动（TK15）；
//     系统里没有的按正式表的价格新建（专业、资深两档；价格待定，之后在价目里改）；缺时长、价格的不新建，列为待补（TK16）；
//     对接了「全品类价目表」、名称分类时长由价目表管的项目只改钟型。
// 加锁（docs/LOCKING.md 第 12 节）：事务咨询锁 catalog_official_table → 价目项目按 id 升序 FOR NO KEY UPDATE（与菜品导入、价目表导入同一顺序）
// → 在锁里重算计划、核对摘要 → 写。操作编号、摘要与结果记在设置 catalog_official_applied（最近 20 次）：同一编号原样重提拿回第一次的结果，
// 同一编号换了摘要的拒绝（CLIENT_KEY_REUSED）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CLOCK_KIND_LABELS } from '@shared/catalog';
import { officialNameKey, TANGQI_ITEMS, type OfficialApplyResult, type OfficialPlan, type OfficialPlanRow } from '@shared/tangqi-items';
import type { Db, Tx } from '../db';
import { guard } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { sameJson } from '../lib/rule-settings';
import { DEFAULT_STORE_ID, runInStore } from '../lib/store-context';
import { settingRow, upsertSetting } from '../lib/store-settings';
import { parse } from '../lib/validate';
import { productWrite } from './product-library-hook';
import { writeItem } from './catalog';
import { setTxTimeouts } from './frontdesk';
import { assertChoices, assertMassageListed, ensureMassageGroups, entriesOf, lockServiceItems, lockStoreCatalog, massageState, sectionOf, syncCatalogItems, type MassageState } from './price-catalog';

const APPLIED_KEY = 'catalog_official_applied';
type Applied = { clientKey: string; planHash: string; at: string; staffId: number; staffName: string; updated: number; created: number; stopped?: number; categories?: Record<string, string> };
/** 最近几次套用（新的在前）：页面没收到回话、隔了几次别人的套用才原样重提的，也拿得回自己那一次的结果 */
type AppliedLog = { history: Applied[] };
const HISTORY = 20;
const appliedLog = async (db: Db | Tx): Promise<Applied[]> => (await settingRow<AppliedLog>(db, APPLIED_KEY))?.value?.history ?? [];

type ItemRow = {
  id: number;
  name: string;
  category: string;
  durationMinutes: number | null;
  clockKind: 'single' | 'double' | null;
  technicianRequired: boolean;
  catalogManaged: boolean;
  active: boolean;
};

const minutesText = (m: number | null) => (m === null ? '没填' : `${m} 分钟`);
const kindText = (k: ItemRow['clockKind']) => (k ? CLOCK_KIND_LABELS[k] : '没标');

const lastAppliedOf = (a: Applied | undefined): OfficialPlan['lastApplied'] =>
  a ? { at: a.at, staffName: a.staffName, updated: a.updated, created: a.created, ...(a.stopped === undefined ? {} : { stopped: a.stopped }) } : null;
const countsOf = (rows: readonly OfficialPlanRow[]): OfficialPlan['counts'] => {
  const counts = { same: 0, update: 0, create: 0, skip: 0, outside: 0 };
  for (const r of rows) counts[r.action] += 1;
  return counts;
};
const planHashOf = (rows: readonly OfficialPlanRow[]) => hashRequest(rows.map((r) => [r.key, r.action, r.itemId, r.changes, r.choose?.options ?? null]));

const activeSet = async (db: Db | Tx) =>
  (await db<{ id: number; title: string }[]>`SELECT id::int AS id, title FROM price_catalog_sets WHERE store_id = ${DEFAULT_STORE_ID} AND status = 'active'`)[0] ?? null;

/** 照生效中的价目表核对：价目表一项一行，后面接价目表里没有的 */
function priceRows(state: MassageState): OfficialPlanRow[] {
  const rows = state.rows.map((r): OfficialPlanRow => {
    const { e, item } = r;
    const base = {
      key: r.key,
      name: e.name,
      category: r.action === 'create' ? (r.choose ? '要选' : r.category) : (item?.category ?? sectionOf(e)),
      minutes: e.durationMinutes,
      clockKind: r.clock,
      professional: e.priceCents,
      premium: e.price2Cents,
      itemId: item?.id ?? null,
      itemName: item?.name ?? null,
      note: r.note,
    };
    if (r.action === 'none') return { ...base, action: 'skip', changes: [] };
    const changes = [...r.changes];
    let choose: OfficialPlanRow['choose'];
    if (r.choose) choose = { options: r.choose, must: true };
    else if (r.misfit?.length === 1) changes.push(`分类 ${item!.category} → ${r.misfit[0]}（同板块的老项目用这个，提成、技师技能才认得；从套用以后算）`);
    else if (r.misfit) choose = { options: r.misfit, must: false };
    if (choose) changes.push(r.action === 'create' ? '分类认不准，先选一个' : '分类和同板块的老项目对不上，选一个');
    return { ...base, action: r.action === 'create' ? 'create' : changes.length ? 'update' : 'same', changes, ...(choose ? { choose } : {}) };
  });
  const gone = state.gone.map((g): OfficialPlanRow => {
    const waiting = g.item.stopAt !== null;
    const note = !g.held
      ? '点「套用」停用'
      : g.held.kind === 'busy'
        ? `${g.held.why}：${waiting ? '空下来自动停用' : '点「套用」以后，空下来自动停用'}`
        : `${g.held.why}：先不停用，${waiting ? '' : '点「套用」以后，'}用完了自动停；现在就要停的点右边`;
    return {
      key: `item:${g.item.id}`,
      name: g.item.name,
      category: g.item.category,
      minutes: g.item.durationMinutes,
      clockKind: g.item.clockKind,
      professional: null,
      premium: null,
      action: 'outside',
      itemId: g.item.id,
      itemName: g.item.name,
      changes: [],
      note,
      ...(g.held?.kind === 'unused' ? { stop: 'ask' as const } : waiting ? {} : { stop: g.held ? ('later' as const) : ('now' as const) }),
    };
  });
  return [...rows, ...gone];
}

export async function officialPlan(db: Db | Tx): Promise<OfficialPlan> {
  const set = await activeSet(db);
  if (!set) return sheetPlan(db);
  const state = await massageState(db, await entriesOf(db, set.id));
  const rows = priceRows(state);
  const [applied] = await appliedLog(db);
  return {
    source: 'price',
    title: set.title,
    rows,
    counts: countsOf(rows),
    toStop: state.gone.filter((g) => g.item.stopAt === null).length,
    planHash: planHashOf(rows),
    lastApplied: lastAppliedOf(applied),
  };
}

/** 还没有生效的价目表：照门店 12-08 的正式表核对 */
async function sheetPlan(db: Db | Tx): Promise<OfficialPlan> {
  const items = await db<ItemRow[]>`
    SELECT id, name, category, duration_minutes, clock_kind, technician_required, catalog_managed, active FROM service_items WHERE dish_deleted_at IS NULL ORDER BY id`;
  const byKey = new Map<string, ItemRow[]>();
  for (const i of items) byKey.set(officialNameKey(i.name), [...(byKey.get(officialNameKey(i.name)) ?? []), i]);
  const rows: OfficialPlanRow[] = TANGQI_ITEMS.map((o) => {
    const base = { key: o.name, name: o.name, category: o.category, minutes: o.minutes, clockKind: o.clockKind, professional: o.professional, premium: o.premium, note: o.note };
    const hits = byKey.get(officialNameKey(o.name)) ?? [];
    // 同名有停用的也有在用的：对在用的那个
    const live = hits.filter((h) => h.active);
    const pick = live.length === 1 ? live[0]! : hits.length === 1 ? hits[0]! : null;
    if (hits.length > 1 && !pick) return { ...base, action: 'skip', itemId: null, itemName: null, changes: [], note: `系统里有 ${hits.length} 个同名的项目，请到价目里手动处理` };
    if (!pick) {
      if (o.minutes === null || o.professional === null) return { ...base, action: 'skip', itemId: null, itemName: null, changes: [], note: o.note || '正式表缺时长或价格，待补' };
      return { ...base, action: 'create', itemId: null, itemName: null, changes: ['新建（价格按正式表，待定）'] };
    }
    const changes: string[] = [];
    if (o.clockKind !== pick.clockKind && o.clockKind !== null) changes.push(`钟型 ${kindText(pick.clockKind)} → ${kindText(o.clockKind)}`);
    const managed = pick.catalogManaged;
    if (!managed) {
      if (pick.name !== o.name) changes.push(`名称「${pick.name}」→「${o.name}」`);
      if (pick.category !== o.category) changes.push(`分类 ${pick.category || '没填'} → ${o.category}`);
      if (o.minutes !== null && pick.durationMinutes !== o.minutes) changes.push(`时长 ${minutesText(pick.durationMinutes)} → ${minutesText(o.minutes)}`);
      if (!pick.technicianRequired) changes.push('标「需要技师」');
    }
    const note = [o.note, managed ? '名称、分类、时长由全品类价目表管，这里只改钟型' : ''].filter(Boolean).join('；');
    return { ...base, action: changes.length ? 'update' : 'same', itemId: pick.id, itemName: pick.name, changes, note };
  });
  const [applied] = await appliedLog(db);
  return { source: 'sheet', title: '', rows, counts: countsOf(rows), toStop: 0, planHash: planHashOf(rows), lastApplied: lastAppliedOf(applied) };
}

const ApplyInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  planHash: z.string().regex(/^[0-9a-f]{64}$/, '核对摘要不对，请重新核对'),
  /** 分类认不准的选了哪个（价目表的名称键 → 分类） */
  itemCategories: z.record(z.string().min(3).max(400), z.string().trim().min(1).max(40)).optional(),
});

/** 套用；made 是照价目表新建了的那几项（路由接着把它们归到按摩项目分类，另起事务，没归成不影响已经套用的） */
export async function applyOfficialPlan(deps: Pick<Deps, 'sql'>, raw: unknown, ctx: OpContext): Promise<{ result: OfficialApplyResult; made: { setId: number; keys: string[] } | null }> {
  const input = parse(ApplyInput, raw);
  const replay = async (db: Db | Tx): Promise<OfficialApplyResult | null> => {
    const a = (await appliedLog(db)).find((x) => x.clientKey === input.clientKey);
    if (!a) return null;
    // 同一编号、内容不同（核对摘要换了）：明确拒绝，不当成原样重提
    if (a.planHash !== input.planHash || !sameJson(a.categories ?? {}, input.itemCategories ?? {})) throw conflict('CLIENT_KEY_REUSED', '这个操作编号已经套用过另一份核对结果，请刷新后重新核对再套用');
    return { updated: a.updated, created: a.created, ...(a.stopped === undefined ? {} : { stopped: a.stopped }), plan: await officialPlan(db), replayed: true };
  };
  const early = await replay(deps.sql);
  if (early) return { result: early, made: null };
  let made: { setId: number; keys: string[] } | null = null;
  const result = await deps.sql.begin(async (tx): Promise<OfficialApplyResult> => {
    await setTxTimeouts(tx);
    await tx`SELECT pg_advisory_xact_lock(hashtext('catalog_official_table'))`;
    const again = await replay(tx);
    if (again) return again;
    const stale = () => conflict('OFFICIAL_PLAN_STALE', '核对以后项目有改动（可能刚刚有人套用过），请重新核对再套用');
    // 照生效中的价目表再同步一次：锁的先后与切换生效一样（门店价目表的咨询锁 → 那份价目表一行 → 收银项目 id 升序）
    await runInStore(DEFAULT_STORE_ID, () => lockStoreCatalog(tx));
    const set = await activeSet(tx);
    if (set) {
      await tx`SELECT id FROM price_catalog_sets WHERE id = ${set.id} FOR UPDATE`;
      const setEntries = await entriesOf(tx, set.id);
      await ensureMassageGroups(tx, setEntries);
      await lockServiceItems(tx);
      const state = await massageState(tx, setEntries);
      if (planHashOf(priceRows(state)) !== input.planHash) throw stale();
      assertMassageListed(state.plan);
      assertChoices(state.plan, input.itemCategories ?? {});
      const done = await runInStore(DEFAULT_STORE_ID, () => syncCatalogItems(tx, ctx, { why: '技师项目照价目表套用', categories: input.itemCategories, fixCategories: true }));
      const [updated, created, stopped] = [done.made!.fitted.length, done.made!.created, done.made!.stopped.length];
      const entry: Applied = {
        clientKey: input.clientKey,
        planHash: input.planHash,
        at: new Date().toISOString(),
        staffId: ctx.actor.id,
        staffName: ctx.actor.displayName,
        updated,
        created,
        stopped,
        ...(input.itemCategories ? { categories: input.itemCategories } : {}),
      };
      await upsertSetting(tx, APPLIED_KEY, { history: [entry, ...(await appliedLog(tx))].slice(0, HISTORY) } satisfies AppliedLog, ctx.actor.id);
      made = { setId: set.id, keys: state.plan.create.map((c) => c.entryKey) };
      return { updated, created, stopped, plan: await officialPlan(tx), replayed: false };
    }
    await tx`SELECT id FROM service_items ORDER BY id FOR NO KEY UPDATE`;
    const plan = await officialPlan(tx);
    if (plan.planHash !== input.planHash) throw stale();
    let updated = 0;
    let created = 0;
    const [sortRow] = await tx<{ maxSort: number }[]>`SELECT coalesce(max(sort_order), 0)::int AS max_sort FROM service_items`;
    const maxSort = sortRow?.maxSort ?? 0;
    for (const r of plan.rows) {
      if (r.action === 'update' && r.itemId !== null) {
        const [cur] = await tx<{ catalogManaged: boolean }[]>`SELECT catalog_managed FROM service_items WHERE id = ${r.itemId}`;
        if (cur!.catalogManaged) {
          await tx`UPDATE service_items SET clock_kind = ${r.clockKind}, updated_at = now() WHERE id = ${r.itemId}`;
        } else {
          await tx`
            UPDATE service_items SET name = ${r.name}, category = ${r.category}, duration_minutes = coalesce(${r.minutes}::int, duration_minutes),
                   clock_kind = coalesce(${r.clockKind}::text, clock_kind), technician_required = true, updated_at = now()
            WHERE id = ${r.itemId}`;
        }
        updated += 1;
      } else if (r.action === 'create') {
        const tiers = [{ tier: 'professional' as const, price: r.professional! }, ...(r.premium !== null ? [{ tier: 'premium' as const, price: r.premium }] : [])];
        await writeItem(tx, null, {
          name: r.name,
          category: r.category,
          tiers,
          durationMinutes: r.minutes,
          clockKind: r.clockKind,
          prepMinutes: null,
          gender: null,
          strength: null,
          essentialOil: false,
          heatTherapy: false,
          popular: false,
          technicianRequired: true,
          note: '按正式表新建，价格待定',
          active: true,
          sortOrder: maxSort + created + 1,
        });
        created += 1;
      }
    }
    const at = new Date().toISOString();
    const entry: Applied = { clientKey: input.clientKey, planHash: input.planHash, at, staffId: ctx.actor.id, staffName: ctx.actor.displayName, updated, created };
    await upsertSetting(tx, APPLIED_KEY, { history: [entry, ...(await appliedLog(tx))].slice(0, HISTORY) } satisfies AppliedLog, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'item_saved',
      targetType: 'catalog',
      detail: {
        source: '正式表《汤崎技师项目1.xlsx》',
        updated,
        created,
        rows: plan.rows.filter((r) => r.action === 'update' || r.action === 'create').map((r) => ({ name: r.name, changes: r.changes })),
      },
      ip: ctx.ip,
    });
    return { updated, created, plan: await officialPlan(tx), replayed: false };
  });
  return { result, made };
}

export function registerCatalogOfficialRoutes(app: FastifyInstance, deps: Deps) {
  app.get('/api/admin/catalog/official', { preHandler: guard('catalog.manage') }, async () => officialPlan(deps.sql));
  app.post('/api/admin/catalog/official', { preHandler: guard('catalog.manage'), ...productWrite(deps, '套用技师项目正式表') }, async (req) => {
    const ctx = ctxOf(req);
    const { result } = await applyOfficialPlan(deps, req.body, ctx);
    return result;
  });
}
