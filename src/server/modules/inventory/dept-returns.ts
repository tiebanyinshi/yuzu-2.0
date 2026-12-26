// 部门退库（店主 2026-12-23，docs/DEPT_ITEMS.md 第 3 节，迁移 1083）：东西已经在部门小仓的，部门点「退库」。
//   · 部门选物料、数量、原因（可以从领料单上点，签没签收都行；也可以从结存里直接选）；这时库存不动。
//   · 库管收到实物、填实收数量以后，才开一张领料退回单马上生效：部门小仓减、总仓加；再选留在总仓还是准备退供应商
//     （退供应商仍按原收货单另开，这里只列出最近从谁那里收过）。没收到或不该退的，库管写原因退回申请。
//   · 库管处理以前部门可以撤回。提申请的人不能自己收货（店主除外）。全程没有价格。
// 锁：操作编号的咨询锁（与「确认作废」串行）→ 退库申请一行 → 单号 → 物料（按 id 升序）→ 部门小仓；提交时只锁物料再插入。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DEPT_RETURN_MAX_LINES, DEPT_RETURN_STATUSES, type DeptReturn, type DeptReturnLine, type DeptReturnPage, type DeptReturnSupplierHint } from '@shared/dept-items';
import { CENTRAL_WAREHOUSE_ID } from '@shared/inventory';
import { fitsDecimals, formatQty } from '@shared/quantity';
import { can } from '@shared/permissions';
import { readSnapshot, type Db, type Tx } from '../../db';
import { guard, guardAny } from '../../auth/guard';
import { permissionHolders } from '../../auth/holders';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { todayIn } from '../../lib/dates';
import { claimOp, saveErpOp } from '../../lib/op-keys';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { currentStoreId } from '../../lib/store-context';
import { idParam, parse } from '../../lib/validate';
import { withTx } from '../../lib/tx';
import { replyOnce } from '../../lib/replies';
import { notify } from '../oa';
import { canOperateDept, deptBalances, lockMaterials, nextDocNo } from './common';
import { visibleDepartments } from './dept-stock';
import { assertNoCounterUse, createDeptReturnDoc } from './docs';

// ───────────────────────── 读取 ─────────────────────────

interface Row {
  id: number;
  returnNo: string;
  departmentId: number;
  departmentName: string;
  warehouseId: number;
  status: DeptReturn['status'];
  reason: string;
  issueDocId: number | null;
  issueDocNo: string | null;
  nextStep: DeptReturn['nextStep'];
  handleNote: string;
  createdBy: number;
  createdByName: string;
  createdAt: string;
  handledByName: string | null;
  handledAt: string | null;
  docId: number | null;
  docNo: string | null;
  docStatus: string | null;
}

const SELECT = (db: Db) => db`
  SELECT r.id, r.return_no, r.department_id, d.name AS department_name, r.warehouse_id, r.status, r.reason, r.issue_doc_id, i.doc_no AS issue_doc_no,
         r.next_step, r.handle_note, r.created_by, c.display_name AS created_by_name, r.created_at, h.display_name AS handled_by_name, r.handled_at,
         x.id AS doc_id, x.doc_no, x.status AS doc_status
  FROM dept_returns r JOIN departments d ON d.id = r.department_id JOIN staff c ON c.id = r.created_by
  LEFT JOIN inv_docs i ON i.id = r.issue_doc_id LEFT JOIN staff h ON h.id = r.handled_by LEFT JOIN inv_docs x ON x.dept_return_id = r.id`;

/** 提申请的人不能自己收货（店主除外）：收货的人要替总仓点数 */
const canHandle = (actor: Actor, r: { createdBy: number }) => can(actor, 'inventory.operate') && (actor.role === 'owner' || Number(r.createdBy) !== actor.id);

async function toReturns(db: Db, actor: Actor, rows: Row[]): Promise<DeptReturn[]> {
  if (rows.length === 0) return [];
  const lines = await db<(DeptReturnLine & { returnId: number })[]>`
    SELECT l.id, l.return_id, l.material_id, m.code AS material_code, m.name AS material_name, m.specification, m.inventory_unit, m.decimals,
           l.qty_milli, l.received_milli, l.note, coalesce(ws.stock_milli, 0) AS stock_milli
    FROM dept_return_lines l JOIN dept_returns r ON r.id = l.return_id JOIN materials m ON m.id = l.material_id
    LEFT JOIN warehouse_stock ws ON ws.warehouse_id = r.warehouse_id AND ws.material_id = l.material_id
    WHERE l.return_id IN ${db(rows.map((r) => r.id))} ORDER BY l.return_id, l.line_no`;
  // 只有这个部门的人（与店主）能撤回；一页通常只有一两个部门
  const mine = new Map<number, boolean>();
  for (const r of rows) if (!mine.has(r.departmentId)) mine.set(r.departmentId, await canOperateDept(db, actor, r.departmentId, r.warehouseId));
  return rows.map((r) => ({
    id: r.id,
    returnNo: r.returnNo,
    department: { id: r.departmentId, name: r.departmentName },
    status: r.status,
    reason: r.reason,
    issueDoc: r.issueDocId === null ? null : { id: r.issueDocId, docNo: r.issueDocNo ?? '' },
    nextStep: r.nextStep,
    handleNote: r.handleNote,
    createdBy: { id: r.createdBy, name: r.createdByName },
    createdAt: r.createdAt,
    handledByName: r.handledByName,
    handledAt: r.handledAt,
    returnDoc: r.docId === null ? null : { id: r.docId, docNo: r.docNo ?? '', voided: r.docStatus === 'voided' },
    lines: lines.filter((l) => l.returnId === r.id).map(({ returnId: _returnId, ...l }) => l),
    can: { cancel: r.status === 'submitted' && mine.get(r.departmentId)!, handle: r.status === 'submitted' && canHandle(actor, r) },
  }));
}

/** 能看这个小仓的：能看这个部门小仓的人，加上看得到库存单据的（库管） */
async function canViewDept(db: Db, actor: Actor, departmentId: number) {
  return can(actor, 'inventory.read') || (await visibleDepartments(db, actor)).some((d) => d.id === departmentId);
}

const PAGE = 30;
const ListQuery = z.object({
  departmentId: z.coerce.number().int().positive().optional(),
  status: z.enum(DEPT_RETURN_STATUSES).optional(),
  before: z.coerce.number().int().positive().optional(),
});

export async function listDeptReturns(db: Db, actor: Actor, raw: unknown): Promise<DeptReturnPage> {
  const q = parse(ListQuery, raw);
  if (q.departmentId === undefined ? !can(actor, 'inventory.read') : !(await canViewDept(db, actor, q.departmentId))) throw forbidden('只能看自己部门的退库');
  const rows = await db<Row[]>`
    ${SELECT(db)}
    WHERE r.store_id = ${currentStoreId()} ${q.departmentId ? db`AND r.department_id = ${q.departmentId}` : db``}
      ${q.status ? db`AND r.status = ${q.status}` : db``} ${q.before ? db`AND r.id < ${q.before}` : db``}
    ORDER BY r.id DESC LIMIT ${PAGE + 1}`;
  const page = rows.slice(0, PAGE);
  return { items: await toReturns(db, actor, page), nextBefore: rows.length > PAGE ? page[page.length - 1]!.id : null };
}

export async function getDeptReturn(db: Db, actor: Actor, id: number): Promise<DeptReturn> {
  const [r] = await db<Row[]>`${SELECT(db)} WHERE r.id = ${id} AND r.store_id = ${currentStoreId()}`;
  if (!r || !(await canViewDept(db, actor, r.departmentId))) throw notFound('退库申请不存在');
  return (await toReturns(db, actor, [r]))[0]!;
}

/** 准备退供应商：这几样物料最近的收货单（还有得退的，每样最多 3 张），库管照它开退供应商单 */
export async function supplierHints(db: Db, id: number): Promise<DeptReturnSupplierHint[]> {
  const rows = await db<{ materialId: number; docId: number; docNo: string; docDate: string; supplierName: string; returnableMilli: number; inCentral: boolean }[]>`
    SELECT * FROM (
      SELECT x.*, row_number() OVER (PARTITION BY x.material_id ORDER BY x.doc_date DESC, x.doc_id DESC) AS n FROM (
        SELECT l.material_id, d.id AS doc_id, d.doc_no, d.doc_date::text AS doc_date, s.name AS supplier_name,
               coalesce(d.warehouse_id, ${CENTRAL_WAREHOUSE_ID}) = ${CENTRAL_WAREHOUSE_ID} AS in_central,
               sum(l.qty_milli - coalesce((SELECT sum(rl.qty_milli) FROM inv_doc_lines rl JOIN inv_docs rd ON rd.id = rl.doc_id
                                           WHERE rl.source_line_id = l.id AND rd.doc_type = 'supplier_return' AND rd.status = 'confirmed'), 0))::bigint AS returnable_milli
        FROM dept_return_lines rl0 JOIN inv_doc_lines l ON l.material_id = rl0.material_id JOIN inv_docs d ON d.id = l.doc_id JOIN suppliers s ON s.id = d.supplier_id
        LEFT JOIN warehouses w ON w.id = d.warehouse_id
        WHERE rl0.return_id = ${id} AND d.doc_type = 'receipt' AND d.status = 'confirmed' AND (w.id IS NULL OR w.kind = 'central' OR w.store_id = ${currentStoreId()})
        GROUP BY l.material_id, d.id, s.name) x
      WHERE x.returnable_milli > 0) y
    WHERE y.n <= 3 ORDER BY y.material_id, y.n`;
  const by = new Map<number, DeptReturnSupplierHint>();
  for (const { materialId, ...r } of rows) {
    const h = by.get(materialId) ?? { materialId, receipts: [] };
    h.receipts.push({ docId: r.docId, docNo: r.docNo, docDate: r.docDate, supplierName: r.supplierName, returnableMilli: Number(r.returnableMilli), inCentral: r.inCentral });
    by.set(materialId, h);
  }
  return [...by.values()];
}

// ───────────────────────── 提交、撤回、收货、退回 ─────────────────────────

const clientKey = z.uuid('缺少操作编号，请刷新页面后重试');
const CreateInput = z.object({
  clientKey,
  departmentId: z.number('请选择部门').int().positive(),
  issueDocId: z.number().int().positive().nullable().default(null),
  reason: z.string('请写退库原因').trim().min(2, '请写退库原因（至少 2 个字）').max(200, '退库原因最多 200 个字'),
  lines: z
    .array(
      z.object({
        materialId: z.number().int().positive(),
        qtyMilli: z.number('请填写数量').int().positive('数量必须大于 0').max(1_000_000_000_000),
        note: z.string().trim().max(100, '备注最多 100 个字').default(''),
      }),
    )
    .min(1, '请至少选一样要退的物品')
    .max(DEPT_RETURN_MAX_LINES, `一次最多退 ${DEPT_RETURN_MAX_LINES} 样`),
});
const ActInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('cancel'), clientKey }),
  z.object({
    action: z.literal('receive'),
    clientKey,
    nextStep: z.enum(['keep', 'supplier'], '请选收下以后怎么办'),
    lines: z.array(z.object({ lineId: z.number().int().positive(), receivedMilli: z.number('请填写实收数量').int().min(0, '实收数量不能是负数') })).min(1),
    note: z.string().trim().max(200, '说明最多 200 个字').default(''),
  }),
  z.object({ action: z.literal('reject'), clientKey, note: z.string('请写退回原因').trim().min(2, '请写退回原因（至少 2 个字）').max(200) }),
]);

const deptLink = (departmentId: number, id: number) => `/erp/dept-stock?dept=${departmentId}&view=returns&ret=${id}`;
const keeperLink = (id: number) => `/inventory/returns?ret=${id}`;

export async function createDeptReturn(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<{ id: number; replayed: boolean }> {
  const { clientKey: key, ...input } = parse(CreateInput, raw);
  if (new Set(input.lines.map((l) => l.materialId)).size !== input.lines.length) throw badRequest('同一物品在一张退库里只能出现一次');
  const op = { key, type: 'dept_return', requestHash: hashRequest({ op: 'dept_return_create', ...input }), staffId: actor.id } as const;
  return withTx(deps.sql, async (tx) => {
    const done = await claimOp(tx, op);
    if (done !== null) return { id: done, replayed: true };
    const [wh] = await tx<{ id: number; name: string }[]>`
      SELECT w.id, d.name FROM warehouses w JOIN departments d ON d.id = w.department_id
      WHERE w.department_id = ${input.departmentId} AND w.kind = 'department' AND w.store_id = ${currentStoreId()} AND d.active`;
    if (!wh) throw unprocessable('DEPARTMENT_INACTIVE', '部门不存在或已停用');
    if (!(await canOperateDept(tx, actor, input.departmentId, wh.id))) throw forbidden('只有本部门的人可以申请退库');
    if (input.issueDocId !== null) {
      const [src] = await tx<{ ok: boolean }[]>`
        SELECT doc_type = 'issue' AND status = 'confirmed' AND warehouse_id = ${wh.id} AS ok FROM inv_docs WHERE id = ${input.issueDocId}`;
      if (!src?.ok) throw unprocessable('SOURCE_NOT_CONFIRMED', '这张领料单不是本部门的，或者已经冲销');
    }
    // 锁物料：同一样东西几个人同时申请，一个一个算「还能退多少」
    const mats = await lockMaterials(tx, input.lines);
    assertNoCounterUse(mats, 'return');
    const stock = await deptBalances(tx, wh.id, input.lines);
    const waiting = new Map(
      (
        await tx<{ materialId: number; qty: number }[]>`
          SELECT l.material_id, sum(l.qty_milli)::bigint AS qty FROM dept_return_lines l JOIN dept_returns r ON r.id = l.return_id
          WHERE r.warehouse_id = ${wh.id} AND r.status = 'submitted' AND l.material_id IN ${tx([...mats.keys()])} GROUP BY l.material_id`
      ).map((w) => [w.materialId, Number(w.qty)]),
    );
    for (const l of input.lines) {
      const m = mats.get(l.materialId)!;
      if (!fitsDecimals(l.qtyMilli, m.decimals)) throw badRequest(`「${m.name}」的数量最多 ${m.decimals} 位小数（单位：${m.inventoryUnit}）`);
      const pending = waiting.get(l.materialId) ?? 0;
      const left = stock.get(l.materialId)!.stockMilli - pending;
      if (l.qtyMilli > left) {
        throw unprocessable(
          'RETURN_EXCEEDS_STOCK',
          `「${m.name}」最多还能退 ${formatQty(Math.max(0, left))} ${m.inventoryUnit}${pending > 0 ? `（另有 ${formatQty(pending)} ${m.inventoryUnit} 已经申请退库、等库管收货）` : ''}`,
        );
      }
    }
    const returnNo = await nextDocNo(tx, 'dept_return', 'TK', todayIn(deps.config.timezone));
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO dept_returns (store_id, return_no, department_id, warehouse_id, issue_doc_id, reason, created_by)
      VALUES (${currentStoreId()}, ${returnNo}, ${input.departmentId}, ${wh.id}, ${input.issueDocId}, ${input.reason}, ${actor.id}) RETURNING id`;
    const id = row!.id;
    for (const [i, l] of input.lines.entries()) {
      await tx`INSERT INTO dept_return_lines (return_id, line_no, material_id, qty_milli, note) VALUES (${id}, ${i + 1}, ${l.materialId}, ${l.qtyMilli}, ${l.note})`;
    }
    const keepers = (await permissionHolders(tx, 'inventory.operate', { storeId: currentStoreId() })).filter((k) => k !== actor.id);
    await notify(tx, keepers, {
      kind: 'system',
      title: `${wh.name}要退库 ${input.lines.length} 样`,
      body: `${returnNo}：${input.reason}。收到东西、点好数以后再确认。`,
      link: keeperLink(id),
      ref: { type: 'dept_return', id },
    });
    await writeAudit(tx, { staffId: actor.id, action: 'dept_return', targetType: 'dept_return', targetId: id, detail: { op: 'create', returnNo, lines: input.lines.length }, ip });
    await saveErpOp(tx, op, id);
    return { id, replayed: false };
  });
}

type Act = z.infer<typeof ActInput>;

/** 库管收货：核对每一行都填了实收，开领料退回单，记实收与去向 */
async function receive(tx: Tx, deps: Deps, r: Row, input: Extract<Act, { action: 'receive' }>, actor: Actor): Promise<string> {
  const lines = await tx<{ id: number; materialId: number; qtyMilli: number; note: string; name: string; inventoryUnit: string; decimals: number }[]>`
    SELECT l.id, l.material_id, l.qty_milli, l.note, m.name, m.inventory_unit, m.decimals
    FROM dept_return_lines l JOIN materials m ON m.id = l.material_id WHERE l.return_id = ${r.id} ORDER BY l.line_no`;
  const got = new Map(input.lines.map((l) => [l.lineId, l.receivedMilli]));
  if (got.size !== lines.length || lines.some((l) => !got.has(l.id))) throw badRequest('每一样都要填实收数量，没收到的填 0');
  let short = false;
  for (const l of lines) {
    const n = got.get(l.id)!;
    if (n > l.qtyMilli) throw badRequest(`「${l.name}」实收不能多于申请的 ${formatQty(l.qtyMilli)} ${l.inventoryUnit}`);
    if (!fitsDecimals(n, l.decimals)) throw badRequest(`「${l.name}」的数量最多 ${l.decimals} 位小数（单位：${l.inventoryUnit}）`);
    if (n < l.qtyMilli) short = true;
  }
  const arrived = lines.map((l) => ({ materialId: l.materialId, qtyMilli: got.get(l.id)!, note: l.note })).filter((l) => l.qtyMilli > 0);
  if (arrived.length === 0) throw badRequest('一样都没收到，请选「退回申请」');
  if (short && input.note.length < 2) throw badRequest('实收比申请的少，请写明差在哪里');
  // 先改申请再开单：领料退回单只能由已收的申请开出一张（唯一索引兜底）
  for (const l of lines) await tx`UPDATE dept_return_lines SET received_milli = ${got.get(l.id)!} WHERE id = ${l.id}`;
  await tx`
    UPDATE dept_returns SET status = 'received', next_step = ${input.nextStep}, handle_note = ${input.note}, handled_by = ${actor.id}, handled_at = now() WHERE id = ${r.id}`;
  const doc = await createDeptReturnDoc(
    tx,
    deps,
    { returnId: r.id, departmentId: r.departmentId, warehouseId: r.warehouseId, handler: r.createdByName, note: `部门退库 ${r.returnNo}：${r.reason}`, lines: arrived },
    actor,
  );
  return doc.docNo;
}

export async function actDeptReturn(deps: Deps, id: number, raw: unknown, actor: Actor, ip?: string): Promise<{ id: number; replayed: boolean }> {
  const { clientKey: key, ...input } = parse(ActInput, raw);
  const op = { key, type: 'dept_return', requestHash: hashRequest({ op: 'dept_return_act', id, ...input }), staffId: actor.id } as const;
  return withTx(deps.sql, async (tx) => {
    const done = await claimOp(tx, op);
    if (done !== null) return { id: done, replayed: true };
    await tx`SELECT id FROM dept_returns WHERE id = ${id} FOR UPDATE`;
    const [r] = await tx<Row[]>`${SELECT(tx)} WHERE r.id = ${id} AND r.store_id = ${currentStoreId()}`;
    if (!r || !(await canViewDept(tx, actor, r.departmentId))) throw notFound('退库申请不存在');
    // 先核对谁能办，再看状态
    if (input.action === 'cancel') {
      if (!(await canOperateDept(tx, actor, r.departmentId, r.warehouseId))) throw forbidden('只有本部门的人可以撤回');
    } else if (!can(actor, 'inventory.operate')) throw forbidden('只有库管可以收退库的东西');
    else if (!canHandle(actor, r)) throw forbidden('自己提的退库不能自己收，请另一位库管点数');
    if (r.status !== 'submitted') throw conflict('INVALID_STATE', '这张退库已经处理过，请刷新');
    let docNo: string | null = null;
    if (input.action === 'receive') docNo = await receive(tx, deps, r, { ...input, clientKey: key }, actor);
    else {
      await tx`
        UPDATE dept_returns SET status = ${input.action === 'cancel' ? 'cancelled' : 'rejected'}, handle_note = ${input.action === 'cancel' ? '' : input.note},
               handled_by = ${actor.id}, handled_at = now() WHERE id = ${id}`;
    }
    if (input.action !== 'cancel' && r.createdBy !== actor.id) {
      await notify(tx, [r.createdBy], {
        kind: 'system',
        title: input.action === 'receive' ? `退库 ${r.returnNo} 库管已收` : `退库 ${r.returnNo} 被退回`,
        body: input.action === 'receive' ? `部门库存已按实收减少（${docNo}）。${input.note}` : `原因：${input.note}`,
        link: deptLink(r.departmentId, id),
        ref: { type: 'dept_return', id },
      });
    }
    await writeAudit(tx, { staffId: actor.id, action: 'dept_return', targetType: 'dept_return', targetId: id, detail: { op: input.action, returnNo: r.returnNo, docNo }, ip });
    await saveErpOp(tx, op, id);
    return { id, replayed: false };
  });
}

export function registerDeptReturnRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const anyone = guardAny('deptStock.operate', 'deptStock.audit', 'inventory.read', 'inventory.operate');
  const idOf = (req: { params: unknown }) => parse(idParam, req.params).id;
  app.get('/api/erp/dept-returns', { preHandler: anyone }, async (req) => readSnapshot(sql, (tx) => listDeptReturns(tx, req.actor, req.query)));
  app.get('/api/erp/dept-returns/:id', { preHandler: anyone }, async (req) => readSnapshot(sql, (tx) => getDeptReturn(tx, req.actor, idOf(req))));
  app.get('/api/erp/dept-returns/:id/supplier-hints', { preHandler: guard('inventory.operate') }, async (req) =>
    readSnapshot(sql, async (tx) => supplierHints(tx, (await getDeptReturn(tx, req.actor, idOf(req))).id)),
  );
  app.post('/api/erp/dept-returns', { preHandler: anyone }, async (req, reply) => {
    const r = replyOnce(reply, await createDeptReturn(deps, req.body, req.actor, req.ip));
    return { deptReturn: await getDeptReturn(sql, req.actor, r.id), replayed: r.replayed };
  });
  app.post('/api/erp/dept-returns/:id/act', { preHandler: anyone }, async (req) => {
    const r = await actDeptReturn(deps, idOf(req), req.body, req.actor, req.ip);
    return { deptReturn: await getDeptReturn(sql, req.actor, r.id), replayed: r.replayed };
  });
}
