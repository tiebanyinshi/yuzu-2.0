// 每月使用成本（店主 2026-12-25，docs/DEPT_ASSETS.md 第 3.2 节）：部门每月一行 = 耗用 + 报损 + 盘点差异 + 虚拟资产，全公司加总。只读，不加锁。
//
// · 库存那几样从库存流水记下的成本取，与「库存 → 成本」用同一个判断（cost.ts 的 consumedMoveSql）：同一段日期，耗用加报损两边一样。
//   作废的按作废那天反向记，自然抵掉。盘点差异少了加、多了减；原因选「耗用」的盘亏已经算在耗用里。
// · 虚拟资产照变动记录还原每一笔钱管哪一段日子，按天摊（@shared/dept-cost）。单列、不进合计：卖出的商品、总仓自动扣的料、布草、设备分摊。
// · 谁能看：有「看全部部门的使用成本」（deptCost.read）的看全部；部门档案里的主管只看自己部门；别人（员工、库管）一律拒绝，不靠页面藏。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  assetMonthCents,
  addMonths,
  CENTRAL_COST_ID,
  monthEnd,
  monthOf,
  monthStart,
  UNCLASSIFIED_MAJOR,
  virtualMonthCents,
  type CostKind,
  type DeptCostDetail,
  type DeptCostDoc,
  type DeptCostLine,
  type DeptCostMaterial,
  type DeptCostRow,
  type DeptCostSummary,
} from '@shared/dept-cost';
import { can } from '@shared/permissions';
import { guard } from '../../auth/guard';
import { readSnapshot, type Db } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { csvReply, toCsv } from '../../lib/csv';
import { todayIn } from '../../lib/dates';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { lockSettings } from '../../lib/rule-settings';
import { withTx } from '../../lib/tx';
import { parse } from '../../lib/validate';
import { manageModeSql } from './categories';
import { consumedMoveSql } from './cost';

const START_KEY = 'dept_cost_start';
const Month = z.string('请选择月份').regex(/^20[0-9]{2}-(0[1-9]|1[0-2])$/, '月份写成 2026-12 这样');
const DeptParam = z.object({ dept: z.coerce.number().int().min(0) });

// ───────────────────────── 谁能看 ─────────────────────────

/** null = 全部部门；不然是自己当主管的部门 */
async function scopeOf(db: Db, actor: Actor): Promise<number[] | null> {
  if (can(actor, 'deptCost.read')) return null;
  const heads = await db<{ id: number }[]>`SELECT id FROM departments WHERE head_id = ${actor.id}`;
  if (!heads.length) throw forbidden('部门的使用成本只给主管看');
  return heads.map((h) => Number(h.id));
}

// ───────────────────────── 取数 ─────────────────────────

interface MoveRow {
  departmentId: number;
  kind: CostKind;
  materialId: number;
  cents: number;
  qtyMilli: number;
  unpriced: boolean;
}

/**
 * 这段日子每笔算进来的库存流水与它属于哪一样。cents 为正是成本增加（用掉、盘亏），为负是冲回、盘盈。
 * 布草的盘点差异不算（布草在布草洗涤里管）
 */
const movesSql = (db: Db, from: string, to: string, scope: readonly number[] | null) => db`
  SELECT x.* FROM (
    SELECT sm.id, sm.doc_id, sm.doc_date, sm.material_id, coalesce(w.department_id, ${CENTRAL_COST_ID}) AS department_id, (sm.move_type = 'void') AS voided,
           CASE WHEN ${consumedMoveSql(db)} THEN
                  CASE WHEN ${manageModeSql(db)} = 'linen' THEN 'linen'
                       WHEN b.kind = 'sale' THEN 'sale'
                       WHEN b.kind = 'recipe' AND w.department_id IS NULL THEN 'recipe'
                       WHEN d.doc_type = 'damage' THEN 'damage' ELSE 'consume' END
                WHEN ${manageModeSql(db)} = 'linen' THEN NULL
                WHEN sm.move_type = 'count_adjust' THEN 'count'
                WHEN sm.move_type = 'void' AND EXISTS (SELECT 1 FROM stock_moves o WHERE o.doc_id = sm.doc_id AND o.doc_line_id = sm.doc_line_id AND o.warehouse_id = sm.warehouse_id
                       AND o.material_id = sm.material_id AND o.move_type = 'count_adjust') THEN 'count' END AS kind,
           coalesce(-sm.cost_cents, 0) AS cents, -sm.qty_delta_milli AS qty_milli,
           -- 当时没有成本可记（没进过价、也没有参考价），按 0 算的
           (sm.cost_cents IS NULL OR (sm.unit_cost_e4 = 0 AND m.cost_estimated)) AS unpriced
    FROM stock_moves sm JOIN inv_docs d ON d.id = sm.doc_id JOIN materials m ON m.id = sm.material_id
    LEFT JOIN material_categories mc ON mc.id = m.category_id
    LEFT JOIN stock_usage_batches b ON b.inv_doc_id = d.id
    LEFT JOIN inv_doc_lines dl ON dl.id = sm.doc_line_id
    LEFT JOIN warehouses w ON w.id = sm.warehouse_id
    WHERE sm.doc_date BETWEEN ${from} AND ${to} AND sm.move_type IN ('direct_use', 'damage', 'count_adjust', 'void')
  ) AS x WHERE x.kind IS NOT NULL ${scope ? db`AND x.department_id = ANY(${scope}::bigint[])` : db``}`;

async function loadMoves(db: Db, from: string, to: string, scope: readonly number[] | null): Promise<MoveRow[]> {
  const rows = await db<MoveRow[]>`
    SELECT x.department_id, x.kind, x.material_id, sum(x.cents)::bigint AS cents, sum(x.qty_milli)::bigint AS qty_milli, bool_or(x.unpriced) AS unpriced
    FROM (${movesSql(db, from, to, scope)}) AS x GROUP BY 1, 2, 3`;
  return rows.map((r) => ({ ...r, departmentId: Number(r.departmentId), materialId: Number(r.materialId), cents: Number(r.cents), qtyMilli: Number(r.qtyMilli) }));
}

type OwnedLine = DeptCostLine & { departmentId: number };

/** 主管确认过的虚拟资产（在用、已停用）这个月各摊多少 */
async function loadVirtuals(db: Db, months: { month: string; through: string }[], scope: readonly number[] | null, timezone: string): Promise<OwnedLine[][]> {
  const assets = await db<{ id: number; departmentId: number; assetNo: string; name: string; boughtOn: string; plannedMonths: number | null }[]>`
    SELECT id, department_id, asset_no, name, bought_on::text AS bought_on, planned_months FROM virtual_assets
    WHERE status IN ('active', 'stopped') ${scope ? db`AND department_id = ANY(${scope}::bigint[])` : db``} ORDER BY asset_no`;
  if (!assets.length) return months.map(() => []);
  const events = await db<{ assetId: number; kind: string; day: string; costCents: number | null; detail: Record<string, unknown> }[]>`
    SELECT asset_id, kind, (created_at AT TIME ZONE ${timezone})::date::text AS day, cost_cents, detail FROM virtual_asset_events
    WHERE asset_id = ANY(${assets.map((a) => Number(a.id))}::bigint[]) AND kind IN ('create', 'edit', 'renew', 'stop') ORDER BY id`;
  const by = new Map<number, typeof events>();
  for (const e of events) by.set(Number(e.assetId), [...(by.get(Number(e.assetId)) ?? []), { ...e, costCents: e.costCents === null ? null : Number(e.costCents) }] as typeof events);
  return months.map(({ month, through }) =>
    assets.flatMap((a) => {
      const cents = virtualMonthCents({ boughtOn: a.boughtOn, plannedMonths: a.plannedMonths, events: by.get(Number(a.id)) ?? [] }, month, through);
      return cents === 0 ? [] : [{ id: Number(a.id), departmentId: Number(a.departmentId), code: a.assetNo, name: a.name, cents }];
    }),
  );
}

/** 固定资产卡片这个月各摊多少（按现在的使用部门；没填部门的算总仓那一行） */
async function loadAssets(db: Db, month: string, scope: readonly number[] | null, timezone: string): Promise<OwnedLine[]> {
  const rows = await db<{ id: number; departmentId: number; assetNo: string; name: string; originalCents: number; acquiredOn: string; usefulMonths: number | null; scrappedOn: string | null }[]>`
    SELECT c.id, coalesce(c.department_id, ${CENTRAL_COST_ID}) AS department_id, c.asset_no, c.name, c.original_cents, c.acquired_on::text AS acquired_on, c.useful_months,
           (SELECT max((x.created_at AT TIME ZONE ${timezone})::date)::text FROM asset_changes x WHERE x.asset_id = c.id AND x.kind = 'scrap') AS scrapped_on
    FROM asset_cards c WHERE c.category = 'fixed' AND c.acquired_on <= ${monthEnd(month)} ${scope ? db`AND c.department_id = ANY(${scope}::bigint[])` : db``} ORDER BY c.asset_no`;
  return rows.flatMap((r) => {
    const cents = assetMonthCents({ ...r, originalCents: Number(r.originalCents) }, month);
    return cents === 0 ? [] : [{ id: Number(r.id), departmentId: Number(r.departmentId), code: r.assetNo, name: r.name, cents }];
  });
}

export async function loadDeptCostStart(db: Db): Promise<string | null> {
  const [row] = await db<{ value: unknown }[]>`SELECT value FROM settings WHERE key = ${START_KEY}`;
  const parsed = Month.safeParse(row?.value);
  return parsed.success ? parsed.data : null;
}

const PART = { consume: 'consumeCents', damage: 'damageCents', count: 'countCents', sale: 'saleCents', recipe: 'recipeCents', linen: 'linenCents' } as const;
const blank = () => ({
  consumeCents: 0,
  damageCents: 0,
  countCents: 0,
  virtualCents: 0,
  totalCents: 0,
  saleCents: 0,
  recipeCents: 0,
  linenCents: 0,
  assetCents: 0,
  previousCents: null as number | null,
});
const inTotal = (r: { consumeCents: number; damageCents: number; countCents: number; virtualCents: number }) => r.consumeCents + r.damageCents + r.countCents + r.virtualCents;

interface Loaded {
  summary: DeptCostSummary;
  moves: MoveRow[];
  virtuals: OwnedLine[];
  assets: OwnedLine[];
}

async function load(db: Db, timezone: string, month: string, scope: number[] | null): Promise<Loaded> {
  const today = todayIn(timezone);
  if (month > monthOf(today)) throw badRequest('这个月还没到');
  const startMonth = await loadDeptCostStart(db);
  const previous = addMonths(month, -1);
  const through = monthEnd(month) < today ? monthEnd(month) : today;
  const base = { month, startMonth, through, all: scope === null };
  if (startMonth !== null && month < startMonth) return { summary: { ...base, beforeStart: true, rows: [], company: null, unpriced: [] }, moves: [], virtuals: [], assets: [] };
  const comparable = startMonth === null || previous >= startMonth;
  const moves = await loadMoves(db, monthStart(month), monthEnd(month), scope);
  const before = comparable ? await loadMoves(db, monthStart(previous), monthEnd(previous), scope) : [];
  const [virtuals, virtualsBefore] = (await loadVirtuals(
    db,
    [
      { month, through },
      { month: previous, through: monthEnd(previous) },
    ],
    scope,
    timezone,
  )) as [OwnedLine[], OwnedLine[]];
  const assets = await loadAssets(db, month, scope, timezone);
  const departments = await db<{ id: number; name: string; active: boolean }[]>`
    SELECT id, name, active FROM departments ${scope ? db`WHERE id = ANY(${scope}::bigint[])` : db``} ORDER BY sort_order, id`;

  const rows = new Map<number, DeptCostRow>();
  for (const d of departments) rows.set(Number(d.id), { departmentId: Number(d.id), name: d.name, ...blank() });
  if (scope === null) rows.set(CENTRAL_COST_ID, { departmentId: CENTRAL_COST_ID, name: '总仓', ...blank() });
  for (const m of moves) rows.get(m.departmentId)![PART[m.kind]] += m.cents;
  for (const v of virtuals) rows.get(v.departmentId)!.virtualCents += v.cents;
  for (const a of assets) rows.get(a.departmentId)!.assetCents += a.cents;
  if (comparable) {
    for (const r of rows.values()) r.previousCents = 0;
    for (const m of before) if (m.kind === 'consume' || m.kind === 'damage' || m.kind === 'count') rows.get(m.departmentId)!.previousCents! += m.cents;
    for (const v of virtualsBefore) rows.get(v.departmentId)!.previousCents! += v.cents;
  }
  for (const r of rows.values()) r.totalCents = inTotal(r);
  // 停用的部门这两个月都没有数的不列
  const inactive = new Set(departments.filter((d) => !d.active).map((d) => Number(d.id)));
  const list = [...rows.values()].filter((r) => !inactive.has(r.departmentId) || r.totalCents !== 0 || !!r.previousCents || r.saleCents !== 0 || r.linenCents !== 0 || r.assetCents !== 0);
  let company: DeptCostSummary['company'] = null;
  if (scope === null) {
    company = { ...blank(), previousCents: comparable ? 0 : null };
    for (const r of list) {
      for (const k of ['consumeCents', 'damageCents', 'countCents', 'virtualCents', 'totalCents', 'saleCents', 'recipeCents', 'linenCents', 'assetCents'] as const) company[k] += r[k];
      if (comparable) company.previousCents! += r.previousCents!;
    }
  }
  const zero = [...new Set(moves.filter((m) => m.unpriced).map((m) => m.materialId))];
  const unpriced = zero.length
    ? await db<{ materialId: number; code: string; name: string }[]>`SELECT id AS material_id, code, name FROM materials WHERE id = ANY(${zero}::bigint[]) ORDER BY code`
    : [];
  return { summary: { ...base, beforeStart: false, rows: list, company, unpriced: unpriced.map((u) => ({ ...u, materialId: Number(u.materialId) })) }, moves, virtuals, assets };
}

interface MaterialInfo {
  code: string;
  name: string;
  unit: string;
  major: string;
}
async function materialInfo(db: Db, moves: readonly MoveRow[]): Promise<Map<number, MaterialInfo>> {
  const ids = [...new Set(moves.map((m) => m.materialId))];
  if (!ids.length) return new Map();
  const rows = await db<(MaterialInfo & { id: number })[]>`
    SELECT m.id, m.code, m.name, m.inventory_unit AS unit, coalesce(mc.major_name, ${UNCLASSIFIED_MAJOR}) AS major
    FROM materials m LEFT JOIN material_categories mc ON mc.id = m.category_id WHERE m.id = ANY(${ids}::bigint[])`;
  return new Map(rows.map((r) => [Number(r.id), r]));
}

function materialsOf(moves: readonly MoveRow[], info: Map<number, MaterialInfo>): DeptCostMaterial[] {
  const out = new Map<number, DeptCostMaterial>();
  for (const m of moves) {
    if (m.kind !== 'consume' && m.kind !== 'damage' && m.kind !== 'count') continue;
    const i = info.get(m.materialId)!;
    const row = out.get(m.materialId) ?? {
      materialId: m.materialId,
      code: i.code,
      name: i.name,
      unit: i.unit,
      major: i.major,
      qtyMilli: 0,
      consumeCents: 0,
      damageCents: 0,
      countCents: 0,
      totalCents: 0,
    };
    row[PART[m.kind] as 'consumeCents' | 'damageCents' | 'countCents'] += m.cents;
    row.totalCents += m.cents;
    row.qtyMilli += m.qtyMilli;
    out.set(m.materialId, row);
  }
  return [...out.values()].sort((a, b) => b.totalCents - a.totalCents || a.code.localeCompare(b.code));
}
const linesOf = (moves: readonly MoveRow[], info: Map<number, MaterialInfo>, kind: CostKind): DeptCostLine[] =>
  moves
    .filter((m) => m.kind === kind)
    .map((m) => ({ id: m.materialId, code: info.get(m.materialId)!.code, name: info.get(m.materialId)!.name, cents: m.cents }))
    .sort((a, b) => b.cents - a.cents);
const plain = (list: readonly OwnedLine[], dept: number): DeptCostLine[] => list.filter((l) => l.departmentId === dept).map(({ departmentId: _d, ...l }) => l);

/** 只看得到自己部门的人看别的部门：和没有权限一样拒绝 */
const narrow = (scope: number[] | null, dept: number): number[] => {
  if (scope !== null && !scope.includes(dept)) throw forbidden('只能看自己部门的使用成本');
  return [dept];
};

async function detail(db: Db, timezone: string, month: string, scope: number[] | null, dept: number): Promise<DeptCostDetail> {
  narrow(scope, dept);
  const l = await load(db, timezone, month, scope);
  if (l.summary.beforeStart) throw badRequest(`从 ${l.summary.startMonth} 开始算，之前的月份不显示`);
  const row = l.summary.rows.find((r) => r.departmentId === dept);
  if (!row) throw notFound('部门不存在');
  const moves = l.moves.filter((m) => m.departmentId === dept);
  const info = await materialInfo(db, moves);
  return {
    month,
    row,
    materials: materialsOf(moves, info),
    virtuals: plain(l.virtuals, dept),
    sales: linesOf(moves, info, 'sale'),
    recipes: linesOf(moves, info, 'recipe'),
    assets: plain(l.assets, dept),
  };
}

async function docsOf(db: Db, month: string, scope: number[] | null, dept: number, materialId: number): Promise<DeptCostDoc[]> {
  const only = narrow(scope, dept);
  const startMonth = await loadDeptCostStart(db);
  if (startMonth !== null && month < startMonth) throw badRequest(`从 ${startMonth} 开始算，之前的月份不显示`);
  const rows = await db<DeptCostDoc[]>`
    SELECT x.doc_id, d.doc_no, x.doc_date::text AS doc_date, x.kind, x.voided, sum(x.qty_milli)::bigint AS qty_milli, sum(x.cents)::bigint AS cents
    FROM (${movesSql(db, monthStart(month), monthEnd(month), only)}) AS x JOIN inv_docs d ON d.id = x.doc_id
    WHERE x.material_id = ${materialId} AND x.kind IN ('consume', 'damage', 'count')
    GROUP BY 1, 2, 3, 4, 5 ORDER BY 3, 1, 5`;
  return rows.map((r) => ({ ...r, docId: Number(r.docId), qtyMilli: Number(r.qtyMilli), cents: Number(r.cents) }));
}

// ───────────────────────── 导出 ─────────────────────────

const yuan = (cents: number | null) => (cents === null ? '' : (cents / 100).toFixed(2));

async function exportRows(db: Db, timezone: string, month: string, scope: number[] | null): Promise<(string | number)[][]> {
  const l = await load(db, timezone, month, scope);
  const s = l.summary;
  if (s.beforeStart) throw badRequest(`从 ${s.startMonth} 开始算，之前的月份不显示`);
  const info = await materialInfo(db, l.moves);
  const line = (name: string, r: Omit<DeptCostRow, 'departmentId' | 'name'>) => [
    name,
    ...[r.consumeCents, r.damageCents, r.countCents, r.virtualCents, r.totalCents, r.previousCents, r.saleCents, r.recipeCents, r.linenCents, r.assetCents].map(yuan),
  ];
  const nameOf = new Map(s.rows.map((r) => [r.departmentId, r.name]));
  const aside = (title: string, list: OwnedLine[]) => list.map((x) => [nameOf.get(x.departmentId) ?? '', title, x.code, x.name, yuan(x.cents)]);
  return [
    ['每月使用成本', month, `算到 ${s.through}`],
    ['部门', '耗用', '报损', '盘点差异', '虚拟资产', '合计', '上月合计', '卖出的商品（不进合计）', '总仓自动扣的料（不进合计）', '布草（不进合计）', '设备分摊（不进合计）'],
    ...s.rows.map((r) => line(r.name, r)),
    ...(s.company ? [line('全公司', s.company)] : []),
    [],
    ['每样东西'],
    ['部门', '大类', '编码', '名称', '数量', '单位', '耗用', '报损', '盘点差异', '合计'],
    ...s.rows.flatMap((r) =>
      materialsOf(
        l.moves.filter((m) => m.departmentId === r.departmentId),
        info,
      ).map((m) => [r.name, m.major, m.code, m.name, m.qtyMilli / 1000, m.unit, yuan(m.consumeCents), yuan(m.damageCents), yuan(m.countCents), yuan(m.totalCents)]),
    ),
    [],
    ['虚拟资产与设备分摊'],
    ['部门', '类别', '编号', '名称', '金额'],
    ...aside('虚拟资产', l.virtuals),
    ...aside('设备分摊（不进合计）', l.assets),
    ...(s.unpriced.length ? [[], ['没有成本、按 0 算的，请补参考价'], ['编码', '名称'], ...s.unpriced.map((u) => [u.code, u.name])] : []),
  ];
}

const StartInput = z.object({
  /** null = 不设，全部月份都算 */
  startMonth: Month.nullable(),
  /** 页面看到的那个：对不上说明别人改过，晚到的旧请求也盖不掉后来的 */
  expected: Month.nullable(),
});

export function registerDeptCostRoutes(app: FastifyInstance, { sql, config }: Deps) {
  const P = '/api/erp/dept-cost';
  const monthOfQuery = (q: unknown) => parse(z.object({ month: Month.default(monthOf(todayIn(config.timezone))) }), q ?? {}).month;
  // 谁能看在 scopeOf 里核对（部门主管没有单独的权限），入口只要登录
  app.get(P, { preHandler: guard() }, async (req) => readSnapshot(sql, async (tx) => (await load(tx, config.timezone, monthOfQuery(req.query), await scopeOf(tx, req.actor))).summary));
  app.get(`${P}/export`, { preHandler: guard() }, async (req, reply) => {
    const month = monthOfQuery(req.query);
    const rows = await readSnapshot(sql, async (tx) => exportRows(tx, config.timezone, month, await scopeOf(tx, req.actor)));
    return csvReply(reply, `使用成本_${month}.csv`, toCsv(rows));
  });
  app.get(`${P}/:dept`, { preHandler: guard() }, async (req) =>
    readSnapshot(sql, async (tx) => detail(tx, config.timezone, monthOfQuery(req.query), await scopeOf(tx, req.actor), parse(DeptParam, req.params).dept)),
  );
  app.get(`${P}/:dept/materials/:material`, { preHandler: guard() }, async (req) => {
    const p = parse(DeptParam.extend({ material: z.coerce.number().int().positive() }), req.params);
    return readSnapshot(sql, async (tx) => docsOf(tx, monthOfQuery(req.query), await scopeOf(tx, req.actor), p.dept, p.material));
  });
  // 从哪个月开始算：只管显示，随时能改回来。带页面看到的旧值，已经是要改成的照常返回（原样重提不报错）
  app.put(`${P}/start`, { preHandler: guard('deptCost.read') }, async (req) => {
    const input = parse(StartInput, req.body);
    await withTx(sql, async (tx) => {
      await lockSettings(tx);
      const before = await loadDeptCostStart(tx);
      if (before === input.startMonth) return;
      if (before !== input.expected) throw conflict('DEPT_COST_START_CHANGED', '起算月份刚被别人改过，请刷新后再改');
      if (input.startMonth === null) await tx`DELETE FROM settings WHERE key = ${START_KEY}`;
      else
        await tx`
          INSERT INTO settings (key, value, updated_by) VALUES (${START_KEY}, ${tx.json(input.startMonth)}, ${req.actor.id})
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
      await writeAudit(tx, { staffId: req.actor.id, action: 'dept_cost_start', detail: { before, after: input.startMonth }, ip: req.ip });
    });
    return { startMonth: input.startMonth };
  });
}
