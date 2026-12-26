// 部门一键申购与最低数量（店主 2026-12-25 DA19，docs/DEPT_ASSETS.md 第 7.2 节，迁移 1120）：
//   · options：一页要的东西一次给齐——每样现有、在路上、日均、最低数量，上次填的地点与费用归属，最近几张单；提交走原来的 POST /api/erp/requests；
//   · 最低数量：部门主管、店主、库管设，「只提醒」或「自动开申购单」；
//   · 每天早上算一次：现有 + 在路上 低于最低数量的，只提醒的发一条消息，自动的合成一张申购（照样留货、超量照样总经办批）。
// 加锁：设最低数量——操作编号 → dept_minimums 一行；每天算——dept_minimum_runs 一行（先占住），开单走 createRequest 自己的事务。

import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MINIMUM_RUN_AT, requestUnitOf, wholePacksFor, type DeptMinimum, type DeptRequestItem, type DeptRequestOptions, type MinimumMode } from '@shared/dept-request';
import { can } from '@shared/permissions';
import { fitsDecimals } from '@shared/quantity';
import { readSnapshot, type Db } from '../db';
import { guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import type { Actor, Deps } from '../lib/context';
import { clockIn, dateIn } from '../lib/dates';
import { claimOp, saveErpOp } from '../lib/op-keys';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { currentStoreId } from '../lib/store-context';
import { eachIsolated } from '../lib/throttle';
import { setTxTimeouts } from '../lib/tx';
import { parse } from '../lib/validate';
import { enabledErpModules } from './erp';
import { loadExpenseRules } from './expenses';
import { departmentWarehouse } from './inventory';
import { notify } from './oa';
import { requestLimits } from './request-route';
import { createRequest, myContext, resolveDepartment } from './requests';

type Me = Awaited<ReturnType<typeof myContext>>;
const id = z.number().int().positive();

const mayAnyDept = (me: Me, actor: Actor) => actor.role === 'owner' || me.canReview;
/** 最低数量由部门主管、店主、库管设 */
const maySetMinimum = (me: Me, actor: Actor, departmentId: number) => actor.role === 'owner' || me.canStock || me.headOf.includes(departmentId);

interface MaterialRow {
  id: number;
  code: string;
  name: string;
  specification: string;
  category: string;
  formerCodes: string[];
  inventoryUnit: string;
  purchaseUnit: string;
  factorMilli: number;
  decimals: number;
  freeDays: number | null;
}

/** 部门每样东西现有、在路上、日均、最低数量（与免审批同一份算法）；ids 给了只算这些 */
async function deptItems(db: Db, timezone: string, departmentId: number, ids?: number[]): Promise<DeptRequestItem[]> {
  const mats = await db<MaterialRow[]>`
    SELECT id, code, name, specification, category, former_codes, inventory_unit, purchase_unit, purchase_factor_milli AS factor_milli, decimals, request_free_days AS free_days
    FROM materials WHERE active AND tracked ${ids ? db`AND id = ANY(${ids}::bigint[])` : db``} ORDER BY code`;
  if (!mats.length) return [];
  const { items } = await requestLimits(
    db,
    timezone,
    departmentId,
    mats.map((m) => ({ materialId: Number(m.id), qtyMilli: 1000, unit: m.inventoryUnit, name: m.name })),
  );
  const limits = new Map(items.map((i) => [i.materialId, i]));
  const wh = await departmentWarehouse(db, departmentId);
  const minimums = new Map(
    wh
      ? (
          await db<{ materialId: number; lowMilli: number; fillMilli: number; mode: MinimumMode; version: number }[]>`
            SELECT material_id, low_milli, fill_milli, mode, version FROM dept_minimums WHERE warehouse_id = ${wh.id}`
        ).map((r) => [Number(r.materialId), { lowMilli: Number(r.lowMilli), fillMilli: Number(r.fillMilli), mode: r.mode, version: r.version }])
      : [],
  );
  return mats.map(({ id: mid, factorMilli, ...m }) => {
    const l = limits.get(Number(mid));
    const have = (l?.onHandMilli ?? 0) + (l?.onTheWayMilli ?? 0);
    return {
      ...m,
      materialId: Number(mid),
      factorMilli: Number(factorMilli),
      onHandMilli: l?.onHandMilli ?? 0,
      onTheWayMilli: l?.onTheWayMilli ?? 0,
      dailyMilli: l?.dailyMilli || null,
      coverDays: l?.dailyMilli ? Math.floor(have / l.dailyMilli) : null,
      centralMilli: l?.centralMilli ?? 0,
      minimum: minimums.get(Number(mid)) ?? null,
    };
  });
}

/** 部门上一次用的用途；没有就取固定选项的第一个 */
async function lastPurpose(db: Db, departmentId: number, purposes: string[]): Promise<string> {
  const [row] = await db<{ purpose: string }[]>`
    SELECT l.purpose FROM purchase_requests r JOIN purchase_request_lines l ON l.request_id = r.id
    WHERE r.department_id = ${departmentId} AND l.purpose = ANY(${purposes}::text[]) ORDER BY r.id DESC, l.line_no LIMIT 1`;
  return row?.purpose ?? purposes[0] ?? '';
}

/** material 给了只算这一样（部门资产的单样详情里设最低数量用） */
export async function deptRequestOptions(db: Db, timezone: string, actor: Actor, wanted: number | null, material?: number): Promise<DeptRequestOptions> {
  const me = await myContext(db, actor);
  const departments = mayAnyDept(me, actor) ? await db<{ id: number; name: string }[]>`SELECT id, name FROM departments WHERE active ORDER BY sort_order, id` : [];
  // 店主没有所属部门、也没指定的，先给第一个部门
  const departmentId = await resolveDepartment(db, actor, wanted ?? me.departmentId ?? departments[0]?.id ?? null);
  const [department] = await db<{ id: number; name: string }[]>`SELECT id, name FROM departments WHERE id = ${departmentId}`;
  const { purposes } = await loadExpenseRules(db);
  const [last] = await db<{ deliveryAddress: string; budgetProject: string }[]>`
    SELECT delivery_address, budget_project FROM purchase_requests
    WHERE department_id = ${departmentId} AND (delivery_address <> '' OR budget_project <> '') ORDER BY (requester_id = ${actor.id}) DESC, id DESC LIMIT 1`;
  // 期望到货：照上一次提的时候给的天数，从今天往后算
  const [due] = await db<{ days: number }[]>`
    SELECT need_by - (created_at AT TIME ZONE ${timezone})::date AS days FROM purchase_requests
    WHERE department_id = ${departmentId} AND need_by IS NOT NULL ORDER BY (requester_id = ${actor.id}) DESC, id DESC LIMIT 1`;
  const recent = await db<DeptRequestOptions['recent']>`
    SELECT r.id AS request_id, r.doc_no, r.submitted_at,
           (SELECT json_agg(json_build_object('materialId', l.material_id, 'name', m.name, 'qtyMilli', l.qty_milli, 'unit', l.unit) ORDER BY l.line_no)
              FROM purchase_request_lines l JOIN materials m ON m.id = l.material_id WHERE l.request_id = r.id AND m.active AND m.tracked) AS lines
    FROM purchase_requests r
    WHERE r.department_id = ${departmentId} AND r.status <> 'cancelled'
      AND EXISTS (SELECT 1 FROM purchase_request_lines l JOIN materials m ON m.id = l.material_id WHERE l.request_id = r.id AND m.active AND m.tracked)
    ORDER BY r.id DESC LIMIT 5`;
  return {
    department: { id: Number(department!.id), name: department!.name },
    departments,
    items: await deptItems(db, timezone, departmentId, material ? [material] : undefined),
    defaults: {
      deliveryAddress: last?.deliveryAddress ?? '',
      budgetProject: last?.budgetProject ?? '',
      purpose: await lastPurpose(db, departmentId, purposes),
      needByDays: due && due.days >= 0 ? due.days : null,
    },
    purposes,
    recent: recent.map((r) => ({ ...r, requestId: Number(r.requestId) })),
    canSetMinimum: maySetMinimum(me, actor, departmentId),
    canSetFreeDays: can(actor, 'purchase.rules'),
  };
}

const MinimumInput = z.object({
  clientKey: z.uuid('缺少操作编号，请刷新页面后重试'),
  departmentId: id,
  materialId: id,
  /** 页面上看到的那一版；还没设过是 0 */
  version: z.number().int().min(0),
  /** 空 = 不设了 */
  minimum: z
    .object({
      lowMilli: z.number('请填低于多少').int().positive('低于多少要大于 0').max(1_000_000_000),
      fillMilli: z.number('请填补到多少').int().positive().max(1_000_000_000),
      mode: z.enum(['notify', 'auto']).default('notify'),
    })
    .refine((v) => v.fillMilli > v.lowMilli, '「补到多少」要比「低于多少」多')
    .nullable(),
});

export async function setMinimum(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<{ materialId: number; minimum: DeptMinimum | null }> {
  const { clientKey, ...input } = parse(MinimumInput, raw);
  const op = { key: clientKey, type: 'dept_minimum', requestHash: hashRequest(input), staffId: actor.id } as const;
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const done = await claimOp(tx, op);
    const read = async (warehouseId: number, lock: boolean) => {
      const [row] = await tx<DeptMinimum[]>`
        SELECT low_milli, fill_milli, mode, version FROM dept_minimums WHERE warehouse_id = ${warehouseId} AND material_id = ${input.materialId} ${lock ? tx`FOR UPDATE` : tx``}`;
      return row ? { ...row, lowMilli: Number(row.lowMilli), fillMilli: Number(row.fillMilli) } : null;
    };
    const wh = await departmentWarehouse(tx, input.departmentId);
    if (!wh) throw notFound('这个部门在本店还没有小仓');
    if (done !== null) return { materialId: input.materialId, minimum: await read(wh.id, false) };
    if (!maySetMinimum(await myContext(tx, actor), actor, input.departmentId)) throw forbidden('最低数量由部门主管、库管或店主设');
    const [m] = await tx<{ name: string; decimals: number; inventoryUnit: string }[]>`SELECT name, decimals, inventory_unit FROM materials WHERE id = ${input.materialId} AND active AND tracked`;
    if (!m) throw unprocessable('MATERIAL_INACTIVE', '这样东西不存在、已停用或不是库存物料');
    const next = input.minimum;
    if (next && !(fitsDecimals(next.lowMilli, m.decimals) && fitsDecimals(next.fillMilli, m.decimals)))
      throw unprocessable('MINIMUM_DECIMALS', m.decimals ? `数量最多 ${m.decimals} 位小数` : `「${m.name}」按整${m.inventoryUnit}算，请填整数`);
    const before = await read(wh.id, true);
    const changed = () => conflict('VERSION_CONFLICT', '最低数量刚被别人改过，请刷新后再改');
    if ((before?.version ?? 0) !== input.version) throw changed();
    if (!next) {
      await tx`DELETE FROM dept_minimums WHERE warehouse_id = ${wh.id} AND material_id = ${input.materialId}`;
    } else if (before) {
      await tx`
        UPDATE dept_minimums SET low_milli = ${next.lowMilli}, fill_milli = ${next.fillMilli}, mode = ${next.mode}, version = version + 1, updated_by = ${actor.id}, updated_at = now()
        WHERE warehouse_id = ${wh.id} AND material_id = ${input.materialId}`;
    } else {
      // 两个人同时头一次设：主键挡住后来的
      const made = await tx`
        INSERT INTO dept_minimums (warehouse_id, material_id, low_milli, fill_milli, mode, updated_by)
        VALUES (${wh.id}, ${input.materialId}, ${next.lowMilli}, ${next.fillMilli}, ${next.mode}, ${actor.id}) ON CONFLICT DO NOTHING RETURNING 1`;
      if (!made.length) throw changed();
    }
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'dept_minimum',
      targetType: 'material',
      targetId: input.materialId,
      detail: { departmentId: input.departmentId, warehouseId: wh.id, name: m.name, before, after: next },
      ip,
    });
    await saveErpOp(tx, op, input.materialId);
    return { materialId: input.materialId, minimum: await read(wh.id, false) };
  });
}

// ───────────────────────── 每天早上算一次 ─────────────────────────

const MAX_LINES = 50;
/** 没做成的隔一阵再试，不每分钟都试 */
const RETRY_MINUTES = 30;

/** 这个小仓这一天的操作编号固定：中途断了重来，不会开出第二张 */
function runKey(date: string, warehouseId: number): string {
  const h = createHash('sha256').update(`dept-minimum:${date}:${warehouseId}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

interface RunPlace {
  warehouseId: number;
  departmentId: number;
  departmentName: string;
  /** 单子记在谁名下、消息发给谁：部门主管；没有主管的是最后设最低数量的人 */
  staffId: number;
}

/** 每分钟调（按店）：过了早上的点、今天还没算的小仓才算 */
export async function runDeptMinimums(deps: Pick<Deps, 'sql' | 'config'>, now: Date = new Date()): Promise<{ notified: number; requests: number }> {
  const { sql, config } = deps;
  const out = { notified: 0, requests: 0 };
  if (clockIn(config.timezone, now) < MINIMUM_RUN_AT) return out;
  // 门店自然日：一天一次
  const date = dateIn(now, config.timezone);
  const places = await sql<RunPlace[]>`
    SELECT w.id AS warehouse_id, d.id AS department_id, d.name AS department_name,
           coalesce((SELECT h.id FROM staff h WHERE h.id = d.head_id AND h.active AND NOT h.system),
                    (SELECT x.updated_by FROM dept_minimums x JOIN staff s ON s.id = x.updated_by AND s.active WHERE x.warehouse_id = w.id ORDER BY x.updated_at DESC LIMIT 1)) AS staff_id
    FROM warehouses w JOIN departments d ON d.id = w.department_id
    WHERE w.store_id = ${currentStoreId()} AND d.active AND EXISTS (SELECT 1 FROM dept_minimums m WHERE m.warehouse_id = w.id)
      AND NOT EXISTS (SELECT 1 FROM dept_minimum_runs r WHERE r.run_date = ${date} AND r.warehouse_id = w.id
                        AND (r.status = 'done' OR coalesce(r.finished_at, r.created_at) > now() - ${RETRY_MINUTES} * interval '1 minute'))
    ORDER BY w.id`;
  if (!places.length || !(await enabledErpModules(sql)).has('requests')) return out;
  await eachIsolated(
    places.filter((p) => p.staffId !== null),
    async (p) => {
      const r = await runPlace(deps, date, { ...p, warehouseId: Number(p.warehouseId), departmentId: Number(p.departmentId), staffId: Number(p.staffId) });
      out.notified += r.notified;
      out.requests += r.request;
    },
    (p) => `${p.departmentName}的最低数量`,
  );
  return out;
}

async function runPlace(deps: Pick<Deps, 'sql' | 'config'>, date: string, p: RunPlace): Promise<{ notified: number; request: number }> {
  const { sql, config } = deps;
  // 先占住今天这一行：两个进程同时来只有一个做；没做成的隔半小时再占
  const [claim] = await sql<{ notified: number }[]>`
    INSERT INTO dept_minimum_runs (run_date, warehouse_id) VALUES (${date}, ${p.warehouseId})
    ON CONFLICT (run_date, warehouse_id) DO UPDATE SET status = 'running', error = NULL, finished_at = now()
      WHERE dept_minimum_runs.status <> 'done' AND coalesce(dept_minimum_runs.finished_at, dept_minimum_runs.created_at) <= now() - ${RETRY_MINUTES} * interval '1 minute'
    RETURNING notified`;
  if (!claim) return { notified: 0, request: 0 };
  try {
    const ids = (await sql<{ materialId: number }[]>`SELECT material_id FROM dept_minimums WHERE warehouse_id = ${p.warehouseId}`).map((r) => Number(r.materialId));
    const short = (await readSnapshot(sql, (tx) => deptItems(tx, config.timezone, p.departmentId, ids))).filter((i) => i.minimum && i.onHandMilli + i.onTheWayMilli < i.minimum.lowMilli);
    const link = `/erp/dept-request?dept=${p.departmentId}`;
    const names = (list: DeptRequestItem[]) =>
      `${list
        .slice(0, 5)
        .map((i) => i.name)
        .join('、')}${list.length > 5 ? ` 等 ${list.length} 样` : ''}`;
    const remind = short.filter((i) => i.minimum!.mode === 'notify');
    if (remind.length && claim.notified === 0) {
      await sql.begin(async (tx) => {
        await notify(tx, [p.staffId], { kind: 'system', title: `${p.departmentName}有 ${remind.length} 样快用完了`, body: `${names(remind)}。点开就能申购，数量已经算好。`, link });
        await tx`UPDATE dept_minimum_runs SET notified = ${remind.length} WHERE run_date = ${date} AND warehouse_id = ${p.warehouseId}`;
      });
    }
    // 上次开好了单、还没来得及记下就断了的：按编号认回来，不再开
    const key = runKey(date, p.warehouseId);
    const [made] = await sql<{ refId: number }[]>`SELECT ref_id FROM idempotency_keys WHERE key = ${key}`;
    let requestId = made ? Number(made.refId) : null;
    const auto = short.filter((i) => i.minimum!.mode === 'auto');
    if (requestId === null && auto.length) {
      const purpose = await lastPurpose(sql, p.departmentId, (await loadExpenseRules(sql)).purposes);
      const [s] = await sql<{ username: string; displayName: string }[]>`SELECT username, display_name FROM staff WHERE id = ${p.staffId}`;
      // 记在主管名下，但不带主管（店主）的审批权：超量照样总经办批
      const actor: Actor = { id: p.staffId, username: s!.username, displayName: s!.displayName, role: 'clerk', duties: [], mustChangePassword: false, permissions: ['request.create'] };
      const { request } = await createRequest(
        deps as Deps,
        {
          clientKey: key,
          departmentId: p.departmentId,
          note: `${date} 按最低数量自动开的`,
          overReason: '低于部门设的最低数量，自动补到设好的数',
          lines: auto.slice(0, MAX_LINES).map((i) => ({
            materialId: i.materialId,
            name: i.name.slice(0, 40),
            purpose,
            qtyMilli: wholePacksFor(i, i.minimum!.fillMilli - i.onHandMilli - i.onTheWayMilli),
            unit: requestUnitOf(i),
          })),
        },
        actor,
        undefined,
        { forDepartment: true },
      );
      requestId = Number(request.id);
      await notify(sql, [p.staffId], {
        kind: 'system',
        title: `${p.departmentName}自动开了申购 ${request.docNo}`,
        body: `${names(auto.slice(0, MAX_LINES))}低于最低数量，已经补上。不要了可以撤回或终止。`,
        link: `/erp/requests?request=${requestId}`,
      });
    }
    await sql`UPDATE dept_minimum_runs SET status = 'done', request_id = ${requestId}, finished_at = now() WHERE run_date = ${date} AND warehouse_id = ${p.warehouseId}`;
    return { notified: claim.notified === 0 ? remind.length : 0, request: requestId !== null && !made ? 1 : 0 };
  } catch (error) {
    await sql`
      UPDATE dept_minimum_runs SET status = 'failed', error = ${(error instanceof Error ? error.message : String(error)).slice(0, 250)}, finished_at = now()
      WHERE run_date = ${date} AND warehouse_id = ${p.warehouseId}`;
    throw error;
  }
}

export function registerDeptRequestRoutes(app: FastifyInstance, deps: Deps) {
  const Query = z.object({ dept: z.coerce.number().int().positive().optional(), material: z.coerce.number().int().positive().optional() });
  app.get('/api/erp/dept-request/options', { preHandler: guardAny('request.create') }, async (req) => {
    const { dept, material } = parse(Query, req.query);
    return readSnapshot(deps.sql, (tx) => deptRequestOptions(tx, deps.config.timezone, req.actor, dept ?? null, material));
  });
  // 谁能设在函数里按部门核对（主管、库管、店主）
  app.put('/api/erp/dept-request/minimums', { preHandler: guardAny('request.create', 'request.stock') }, async (req) => setMinimum(deps, req.body, req.actor, req.ip));
}
