// 旧货出库（店主 2026-12-26「一样旧货出库，包括批量导入…出库的话出库到他们对应的那里」「进货领用都录」，docs/OLD_STOCK.md 第 3 节）：
// 以前各部门领走的，按实发数量从总仓减、进那个部门的小仓。
//   · 只能出系统里有的，不新建；总仓不够的、对不上的行留着改，别的先出；
//   · 台面日耗品，和库管标了「领走就算用掉」的（蔬菜、肉这类食材默认就是），进了小仓当场记耗用，不挂在小仓里；
//   · 确认就生效，不用部门再签收：东西早就领走了；
//   · 总仓因此不够留给别人的，照盘点的规矩少留、告诉部门，不拦。
// 单据就是「部门领料」（inv_docs.old_stock_id 有值），一天一个部门一张、每张最多 100 行。
// 锁：操作编号的咨询锁 → 旧货的咨询锁（与旧货入库同一把）→ 单号计数（按日期）→ 物料（id 升序）→ 部门（按小仓 id 升序，共享）→ 部门小仓的结存。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CENTRAL_WAREHOUSE_ID, INV_DOC_META } from '@shared/inventory';
import { oldDateProblem, recordedBefore, type OldStockIssued, type OldStockResult } from '@shared/old-stock';
import { formatQty } from '@shared/quantity';
import { guard } from '../../auth/guard';
import type { Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { todayIn } from '../../lib/dates';
import { hashRequest } from '../../lib/idempotency';
import { claimOp, saveErpOp } from '../../lib/op-keys';
import { replyOnce } from '../../lib/replies';
import { nextDocNo, withTx } from '../../lib/tx';
import { parse } from '../../lib/validate';
import { applyMove, loadInventorySettings, lockDeptWarehouse, lockMaterials, type LockedMaterial } from './common';
import { settleHolds } from './holds';
import { byMaterial, formulaProblem, insertOldDoc, issuedRows, lineProblem, LineInput, mustCheck, offError, oldStockResult, planDocs, rowsOf, SheetInput, wroteNote, type RowIssue } from './old-stock';

const OutRowInput = LineInput.extend({
  materialId: z.number('要选系统里的一样').int().positive(),
  departmentId: z.number().int().positive().nullable().default(null),
  used: z.boolean().default(false),
  note: z.string().trim().max(200, '备注最多 200 个字').default(''),
});
const OutInput = SheetInput.extend({ departmentId: z.number().int().positive().nullable().default(null), rows: rowsOf(OutRowInput) });

interface Dept {
  id: number;
  name: string;
  active: boolean;
  warehouseId: number;
}
type OutRow = Omit<z.output<typeof OutRowInput>, 'date' | 'departmentId'> & { date: string; ownDate: string | null; departmentId: number };

function checkOut(rows: OutRow[], mats: Map<number, LockedMaterial>, depts: Map<number, Dept>, issued: OldStockIssued[], today: string): RowIssue[] {
  const before = byMaterial(issued);
  const left = new Map([...mats].map(([id, m]) => [id, m.stockMilli]));
  const issues: RowIssue[] = [];
  for (const x of rows) {
    const say = (code: RowIssue['code'], message: string) => issues.push({ row: x.row, code, message });
    const m = mats.get(x.materialId)!;
    const dept = depts.get(x.departmentId);
    const problem = formulaProblem(x) ?? oldDateProblem(x.date, today) ?? (dept?.active ? null : dept ? `「${dept.name}」已停用，换一个部门` : '领用部门不存在，请重新选') ?? lineProblem(x, m);
    if (problem) {
      say('invalid', problem);
      continue;
    }
    const done = recordedBefore(
      before.get(x.materialId)?.filter((r) => r.departmentId === x.departmentId),
      x.ownDate,
    );
    if (done && !x.again) say('again', `「${m.name}」给${dept!.name}录过 ${formatQty(done.qtyMilli)} ${m.inventoryUnit}（${done.lastOn}），是另一笔吗`);
    // 这一行不出，别的行还能用它的数量
    const rest = left.get(m.id)!;
    if (x.qtyMilli > rest) say('short', `「${m.name}」总仓只剩 ${formatQty(rest)} ${m.inventoryUnit}，不够出 ${formatQty(x.qtyMilli)} ${m.inventoryUnit}：先把进货录进来，或改数量`);
    else left.set(m.id, rest - x.qtyMilli);
  }
  return issues;
}

/** 部门与它的小仓；按小仓 id 升序共享锁住部门，录到一半不会被停用 */
async function lockDepts(tx: Tx, ids: number[]): Promise<Map<number, Dept>> {
  const depts = await tx<Dept[]>`
    SELECT d.id, d.name, d.active, w.id AS warehouse_id FROM departments d JOIN warehouses w ON w.department_id = d.id WHERE d.id IN ${tx([...new Set(ids)])} ORDER BY w.id`;
  for (const d of depts) if (d.active) await lockDeptWarehouse(tx, d.warehouseId);
  return new Map(depts.map((d) => [d.id, d]));
}

export async function createOldStockOut(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<OldStockResult> {
  const input = parse(OutInput, raw);
  const op = { key: input.clientKey, type: 'old_stock_out', requestHash: hashRequest({ ...input, clientKey: undefined }), staffId: actor.id } as const;
  const r = await withTx(deps.sql, async (tx) => {
    const prior = await claimOp(tx, op);
    if (prior !== null) return { id: prior, replayed: true };
    if (!(await loadInventorySettings(tx)).oldStock) throw offError();
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('old_stock', 0))`;
    const today = todayIn(deps.config.timezone);
    const noDept = input.rows.filter((x) => (x.departmentId ?? input.departmentId) === null);
    if (noDept.length) throw mustCheck(noDept.map((x) => ({ row: x.row, code: 'invalid', message: '要选领用部门' })));
    const rows: OutRow[] = input.rows.map((x) => ({ ...x, ownDate: x.date, date: x.date ?? input.date ?? today, departmentId: (x.departmentId ?? input.departmentId)! }));
    const plans = planDocs(rows, (x) => `${x.date}/${String(x.departmentId).padStart(9, '0')}`);
    const docNos: string[] = [];
    for (const d of plans) docNos.push(await nextDocNo(tx, 'inv_issue', INV_DOC_META.issue.prefix, d.rows[0]!.date));
    const mats = await lockMaterials(tx, rows);
    const depts = await lockDepts(
      tx,
      rows.map((x) => x.departmentId),
    );
    const issues = checkOut(rows, mats, depts, await issuedRows(tx), today);
    if (issues.length) throw mustCheck(issues);

    const [imp] = await tx<{ id: number }[]>`
      INSERT INTO old_stock_imports (client_key, file_name, row_count, new_count, doc_count, created_by)
      VALUES (${input.clientKey}, ${input.fileName}, ${rows.length}, 0, ${docNos.length}, ${actor.id}) RETURNING id`;
    const importId = Number(imp!.id);
    const note = input.fileName ? `旧货出库：${input.fileName}` : '旧货出库';
    for (const [i, d] of plans.entries()) {
      const { date, departmentId } = d.rows[0]!;
      const dept = depts.get(departmentId)!;
      const lines = d.rows.map((x) => ({ materialId: x.materialId, qtyMilli: x.qtyMilli, note: [x.note, wroteNote(x, mats.get(x.materialId)!)].filter(Boolean).join('；') }));
      const { docId, lineIds } = await insertOldDoc(tx, { docNo: docNos[i]!, docType: 'issue', date, warehouseId: dept.warehouseId, departmentId, note, importId, lines }, actor);
      const names = { warehouseId: dept.warehouseId, warehouseName: `${dept.name}小仓` };
      for (const [n, x] of d.rows.entries()) {
        const m = mats.get(x.materialId)!;
        const ref = { docId, lineId: lineIds[n]!, docDate: date, operatorId: actor.id };
        await applyMove(tx, m, -x.qtyMilli, { ...ref, moveType: 'issue', warehouseId: CENTRAL_WAREHOUSE_ID, warehouseName: '总仓' });
        await applyMove(tx, m, x.qtyMilli, { ...ref, ...names, moveType: 'issue' });
        if (x.used || m.counterUse) await applyMove(tx, m, -x.qtyMilli, { ...ref, ...names, moveType: 'direct_use' });
      }
    }
    await settleHolds(tx, [...mats.keys()], { cause: 'stock', actorId: actor.id });
    await saveErpOp(tx, op, importId);
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'old_stock',
      targetType: 'old_stock',
      targetId: importId,
      detail: { op: 'out', fileName: input.fileName, rows: rows.length, docs: docNos },
      ip,
    });
    return { id: importId, replayed: false };
  });
  return oldStockResult(deps.sql, r.id, r.replayed);
}

export function registerOldStockOutRoutes(app: FastifyInstance, deps: Deps) {
  app.post('/api/inventory/old-stock/out', { preHandler: guard('inventory.operate'), bodyLimit: 1_000_000 }, async (req, reply) =>
    replyOnce(reply, await createOldStockOut(deps, req.body, req.actor, req.ip)),
  );
}
