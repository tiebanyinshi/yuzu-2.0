// 部门入库（店主 2026-12-25 放行，docs/DEPT_ASSETS.md 第 6.2 节，迁移 1114）：供应商直接送到部门的、部门自己买的。
//   · 部门点数、拍照登记，这时库存不动。系统里搜不到的写名称先交上来，采购建好物料后补上，部门不用重填。
//   · 库管核对后签字，才开一张收货单进部门小仓、马上生效。登记的人不能自己签（店主除外）；不对的写原因退回，签字前部门能撤回。
//   · 直接送到部门的：有采购单的接着那张采购单收，应付照旧；没有的库管照票据填价。自己买的：按登记的金额入账，不产生应付，钱走报销。
// 锁：操作编号的咨询锁（与「确认作废」串行）→ 登记一行 → 单号 → 采购单 → 物料（按 id 升序）→ 部门小仓。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  DEPT_INBOUND_KIND_LABELS,
  DEPT_INBOUND_MAX_LINES,
  DEPT_INBOUND_MAX_PHOTOS,
  DEPT_INBOUND_STATUSES,
  missingItems,
  type DeptInbound,
  type DeptInboundLine,
  type DeptInboundPage,
  type DeptInboundPo,
} from '@shared/dept-inbound';
import { can } from '@shared/permissions';
import { fitsDecimals, formatQty } from '@shared/quantity';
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
import { notify } from '../oa';
import { saveImage } from '../requests';
import { loadSettings } from '../settings';
import { setTxTimeouts } from '../../lib/tx';
import { canOperateDept, docDateSchema, loadInventorySettings, nextDocNo } from './common';
import { visibleDepartments } from './dept-stock';
import { createDeptInboundDoc } from './docs';
import { assertCanFillPrices, canReceiptPrice } from './receipt-price';

// ───────────────────────── 读取 ─────────────────────────

interface Row extends Omit<DeptInbound, 'department' | 'supplier' | 'purchaseOrder' | 'createdBy' | 'photos' | 'lines' | 'receipt' | 'can'> {
  departmentId: number;
  departmentName: string;
  warehouseId: number;
  supplierId: number | null;
  supplierName: string | null;
  poId: number | null;
  poNo: string | null;
  createdById: number;
  createdByName: string;
  docId: number | null;
  docNo: string | null;
  docStatus: string | null;
}
const SELECT = (db: Db) => db`
  SELECT b.id, b.inbound_no, b.kind, b.department_id, d.name AS department_name, b.warehouse_id, b.supplier_id, s.name AS supplier_name,
         b.purchase_order_id AS po_id, po.doc_no AS po_no, b.shop, b.got_on::text AS got_on, b.note, b.status, b.created_by AS created_by_id, cb.display_name AS created_by_name,
         b.created_at, hb.display_name AS handled_by_name, b.handled_at, b.handle_note, i.id AS doc_id, i.doc_no, i.status AS doc_status
  FROM dept_inbounds b JOIN departments d ON d.id = b.department_id LEFT JOIN suppliers s ON s.id = b.supplier_id
  LEFT JOIN purchase_orders po ON po.id = b.purchase_order_id JOIN staff cb ON cb.id = b.created_by LEFT JOIN staff hb ON hb.id = b.handled_by
  LEFT JOIN inv_docs i ON i.dept_inbound_id = b.id`;

/** 登记的人不能自己签字（店主除外） */
const canSign = (actor: Actor, r: { createdById: number }) => can(actor, 'inventory.operate') && (actor.role === 'owner' || Number(r.createdById) !== actor.id);
const photoUrl = (id: number) => `/api/erp/dept-inbounds/photos/${id}`;

async function toInbounds(db: Db, actor: Actor, rows: Row[]): Promise<DeptInbound[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const lines = await db<(DeptInboundLine & { inboundId: number })[]>`
    SELECT l.id, l.inbound_id, l.po_line_id, l.item_name, l.item_unit, l.qty_milli, l.amount_cents, l.received_milli,
           ${canReceiptPrice(actor) ? db`pl.price_cents` : db`NULL::bigint`} AS po_price_cents,
           CASE WHEN m.id IS NULL THEN NULL ELSE json_build_object('id', m.id, 'code', m.code, 'name', m.name, 'specification', m.specification, 'inventoryUnit', m.inventory_unit,
             'decimals', m.decimals, 'purchaseUnit', coalesce(pl.purchase_unit, m.purchase_unit), 'purchaseFactorMilli', coalesce(pl.factor_milli, m.purchase_factor_milli), 'expiryTracked', m.expiry_tracked) END AS material
    FROM dept_inbound_lines l LEFT JOIN materials m ON m.id = l.material_id LEFT JOIN purchase_order_lines pl ON pl.id = l.po_line_id
    WHERE l.inbound_id IN ${db(ids)} ORDER BY l.inbound_id, l.line_no`;
  const photos = await db<{ inboundId: number; imageId: number }[]>`SELECT inbound_id, image_id FROM dept_inbound_photos WHERE inbound_id IN ${db(ids)} ORDER BY inbound_id, sort_no`;
  const mine = new Map<number, boolean>();
  for (const r of rows) if (!mine.has(r.departmentId)) mine.set(r.departmentId, await canOperateDept(db, actor, r.departmentId, r.warehouseId));
  return rows.map(({ departmentId, departmentName, warehouseId: _w, supplierId, supplierName, poId, poNo, createdById, createdByName, docId, docNo, docStatus, ...r }) => {
    const own = lines.filter((l) => l.inboundId === r.id).map(({ inboundId: _i, ...l }) => l);
    const open = r.status === 'submitted';
    return {
      ...r,
      department: { id: departmentId, name: departmentName },
      supplier: supplierId === null ? null : { id: supplierId, name: supplierName ?? '' },
      purchaseOrder: poId === null ? null : { id: poId, docNo: poNo ?? '' },
      createdBy: { id: createdById, name: createdByName },
      photos: photos.filter((p) => p.inboundId === r.id).map((p) => ({ id: p.imageId, url: photoUrl(p.imageId) })),
      lines: own,
      receipt: docId === null ? null : { id: docId, docNo: docNo ?? '', voided: docStatus === 'voided' },
      can: { cancel: open && mine.get(departmentId)!, sign: open && canSign(actor, { createdById }), link: open && missingItems({ lines: own }) > 0 && can(actor, 'inventory.master') },
    };
  });
}

/** 能看这个部门的：看得到这个部门小仓的人，加上看得到库存单据的（库管、采购） */
const canViewDept = async (db: Db, actor: Actor, departmentId: number) => can(actor, 'inventory.read') || (await visibleDepartments(db, actor)).some((d) => d.id === departmentId);

const PAGE = 30;
const ListQuery = z.object({
  departmentId: z.coerce.number().int().positive().optional(),
  status: z.enum(DEPT_INBOUND_STATUSES).optional(),
  /** 只看还有东西等采购建物料的 */
  missing: z.enum(['1']).optional(),
  before: z.coerce.number().int().positive().optional(),
});

export async function listDeptInbounds(db: Db, actor: Actor, raw: unknown): Promise<DeptInboundPage> {
  const q = parse(ListQuery, raw);
  if (q.departmentId === undefined ? !can(actor, 'inventory.read') : !(await canViewDept(db, actor, q.departmentId))) throw forbidden('只能看自己部门的入库登记');
  const rows = await db<Row[]>`
    ${SELECT(db)}
    WHERE b.store_id = ${currentStoreId()} ${q.departmentId ? db`AND b.department_id = ${q.departmentId}` : db``} ${q.status ? db`AND b.status = ${q.status}` : db``}
      ${q.missing ? db`AND b.status = 'submitted' AND EXISTS (SELECT 1 FROM dept_inbound_lines l WHERE l.inbound_id = b.id AND l.material_id IS NULL)` : db``}
      ${q.before ? db`AND b.id < ${q.before}` : db``}
    ORDER BY b.id DESC LIMIT ${PAGE + 1}`;
  const page = rows.slice(0, PAGE);
  return { items: await toInbounds(db, actor, page), nextBefore: rows.length > PAGE ? page[page.length - 1]!.id : null };
}

export async function getDeptInbound(db: Db, actor: Actor, id: number): Promise<DeptInbound> {
  const [r] = await db<Row[]>`${SELECT(db)} WHERE b.id = ${id} AND b.store_id = ${currentStoreId()}`;
  if (!r || !(await canViewDept(db, actor, r.departmentId))) throw notFound('入库登记不存在');
  return (await toInbounds(db, actor, [r]))[0]!;
}

/** 给本部门买的、还没到齐的采购单：按需求单认部门；自购的、部门登记还在等签字的不列 */
export async function inboundPos(db: Db, actor: Actor, departmentId: number): Promise<DeptInboundPo[]> {
  if (!(await visibleDepartments(db, actor)).some((d) => d.id === departmentId)) throw forbidden('只能看自己部门的采购单');
  const rows = await db<
    {
      poId: number;
      docNo: string;
      supplierId: number;
      supplierName: string;
      id: number;
      materialId: number;
      materialName: string;
      specification: string;
      inventoryUnit: string;
      decimals: number;
      dueMilli: number;
    }[]
  >`
    SELECT po.id AS po_id, po.doc_no, s.id AS supplier_id, s.name AS supplier_name, pl.id, pl.material_id, m.name AS material_name, m.specification, pl.inventory_unit, m.decimals,
           (pl.base_qty_milli - pl.stopped_milli - coalesce((SELECT sum(l.qty_milli) FROM inv_doc_lines l JOIN inv_docs d ON d.id = l.doc_id
                                                            WHERE l.po_line_id = pl.id AND d.doc_type = 'receipt' AND d.status = 'confirmed'), 0))::bigint AS due_milli
    FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id JOIN purchase_order_lines pl ON pl.po_id = po.id JOIN materials m ON m.id = pl.material_id
    WHERE po.status = 'approved' AND NOT po.backfill AND s.active
      AND EXISTS (SELECT 1 FROM purchase_order_line_requests x JOIN purchase_request_lines rl ON rl.id = x.request_line_id JOIN purchase_requests r ON r.id = rl.request_id
                  WHERE x.po_line_id = pl.id AND r.department_id = ${departmentId})
      AND NOT EXISTS (SELECT 1 FROM dept_inbounds b WHERE b.purchase_order_id = po.id AND b.status = 'submitted')
    ORDER BY po.id DESC, pl.line_no LIMIT 500`;
  const by = new Map<number, DeptInboundPo>();
  for (const { poId, docNo, supplierId, supplierName, ...l } of rows) {
    if (Number(l.dueMilli) <= 0) continue;
    const po = by.get(poId) ?? { id: poId, docNo, supplier: { id: supplierId, name: supplierName }, lines: [] };
    po.lines.push(l);
    by.set(poId, po);
  }
  return [...by.values()];
}

// ───────────────────────── 登记、撤回、签字、退回、补物料 ─────────────────────────

const id = z.number().int().positive();
const clientKey = z.uuid('缺少操作编号，请刷新页面后重试');
const qty = z.number('请填写数量').int('数量格式不正确').positive('数量必须大于 0').max(1_000_000_000_000, '数量过大');
const cents = z.number('请填写金额').int('金额格式不正确').min(0, '金额不能是负数').max(100_000_000, '金额过大');
const CreateInput = z.object({
  clientKey,
  departmentId: id,
  kind: z.enum(['direct', 'self'], '请选怎么来的'),
  supplierId: id.nullable().default(null),
  purchaseOrderId: id.nullable().default(null),
  shop: z.string().trim().max(60, '在哪买的最多 60 个字').default(''),
  gotOn: docDateSchema,
  note: z.string().trim().max(200, '说明最多 200 个字').default(''),
  photoImageIds: z.array(id).min(1, '请拍至少 1 张照片（东西、送货单或小票）').max(DEPT_INBOUND_MAX_PHOTOS, `照片最多 ${DEPT_INBOUND_MAX_PHOTOS} 张`),
  lines: z
    .array(
      z.object({
        materialId: id.nullable().default(null),
        poLineId: id.nullable().default(null),
        itemName: z.string().trim().max(60, '名称最多 60 个字').default(''),
        itemUnit: z.string().trim().max(8, '单位最多 8 个字').default(''),
        qtyMilli: qty,
        amountCents: cents.nullable().default(null),
      }),
    )
    .min(1, '请至少填一样东西')
    .max(DEPT_INBOUND_MAX_LINES, `一次最多 ${DEPT_INBOUND_MAX_LINES} 样`),
});
const ActInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('cancel'), clientKey }),
  z.object({ action: z.literal('reject'), clientKey, note: z.string('请写退回原因').trim().min(2, '请写退回原因（至少 2 个字）').max(200, '原因最多 200 个字') }),
  z.object({
    action: z.literal('link'),
    clientKey,
    lines: z
      .array(z.object({ lineId: id, materialId: id, qtyMilli: qty }))
      .min(1)
      .max(DEPT_INBOUND_MAX_LINES),
  }),
  z.object({
    action: z.literal('sign'),
    clientKey,
    note: z.string().trim().max(200, '说明最多 200 个字').default(''),
    lines: z
      .array(
        z.object({
          lineId: id,
          receivedMilli: z.number('请填写实收数量').int().min(0, '实收数量不能是负数'),
          /** 直接送到部门的：没有采购单是票据上的单价；有采购单是送货单上的价（一样可以不填） */
          priceCents: cents.nullable().default(null),
          expiresOn: docDateSchema.nullable().default(null),
        }),
      )
      .min(1)
      .max(DEPT_INBOUND_MAX_LINES),
  }),
]);
type Act = z.infer<typeof ActInput>;

const deptLink = (departmentId: number, inboundId: number) => `/erp/dept-inbound?dept=${departmentId}&in=${inboundId}`;
const keeperLink = (inboundId: number) => `/inventory/dept-inbound?in=${inboundId}`;

async function assertMaterials(tx: Tx, lines: { materialId: number; qtyMilli: number }[]) {
  const rows = await tx<{ id: number; name: string; inventoryUnit: string; decimals: number; ok: boolean }[]>`
    SELECT id, name, inventory_unit, decimals, active AND tracked AS ok FROM materials WHERE id IN ${tx([...new Set(lines.map((l) => l.materialId))])}`;
  const by = new Map(rows.map((m) => [Number(m.id), m]));
  for (const l of lines) {
    const m = by.get(l.materialId);
    if (!m?.ok) throw unprocessable('MATERIAL_INACTIVE', m ? `「${m.name}」已停用或还没纳入库存管理` : '有物料不存在，请刷新后重试');
    if (!fitsDecimals(l.qtyMilli, m.decimals)) throw badRequest(`「${m.name}」的数量最多 ${m.decimals} 位小数（单位：${m.inventoryUnit}）`);
  }
}

export async function createDeptInbound(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<{ id: number; replayed: boolean }> {
  const { clientKey: key, ...input } = parse(CreateInput, raw);
  const op = { key, type: 'dept_inbound', requestHash: hashRequest({ op: 'dept_inbound_create', ...input }), staffId: actor.id } as const;
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const done = await claimOp(tx, op);
    if (done !== null) return { id: done, replayed: true };
    const [wh] = await tx<{ id: number; name: string }[]>`
      SELECT w.id, d.name FROM warehouses w JOIN departments d ON d.id = w.department_id
      WHERE w.department_id = ${input.departmentId} AND w.kind = 'department' AND w.store_id = ${currentStoreId()} AND d.active`;
    if (!wh) throw unprocessable('DEPARTMENT_INACTIVE', '部门不存在或已停用');
    if (!(await canOperateDept(tx, actor, input.departmentId, wh.id))) throw forbidden('只有本部门的人可以登记入库');
    if (input.gotOn > todayIn(deps.config.timezone)) throw unprocessable('FUTURE_DATE', '日期不能晚于今天');
    const self = input.kind === 'self';
    if (self ? input.supplierId !== null || input.purchaseOrderId !== null : input.supplierId === null) throw badRequest(self ? '自己买的不选供应商，写在哪买的' : '请选是哪家供应商送的');
    if (input.purchaseOrderId === null && !(await loadInventorySettings(tx)).directReceipt) throw unprocessable('DIRECT_RECEIPT_OFF', '门店关掉了没有采购单的入库，请让采购先开采购单');
    if (input.lines.some((l) => l.materialId === null && (l.itemName === '' || l.itemUnit === ''))) throw badRequest('系统里没有的东西请写名称和单位');
    const picked = input.lines.flatMap((l) => (l.materialId === null ? [] : [l.materialId]));
    if (new Set(picked).size !== picked.length) throw badRequest('同一样东西只能填一行');
    if (self && input.lines.some((l) => !l.amountCents)) throw badRequest('自己买的每一样都要填花了多少钱');
    if (picked.length > 0) {
      await assertMaterials(
        tx,
        input.lines.flatMap((l) => (l.materialId === null ? [] : [{ materialId: l.materialId, qtyMilli: l.qtyMilli }])),
      );
    }
    if (input.supplierId !== null) {
      const [s] = await tx`SELECT 1 FROM suppliers WHERE id = ${input.supplierId} AND active`;
      if (!s) throw unprocessable('SUPPLIER_INACTIVE', '供应商不存在或已停用');
    }
    if (input.purchaseOrderId !== null) {
      // 只能接给本部门买的采购单；数量等库管签字时按采购单锁里再核对一次
      const po = (await inboundPos(tx, actor, input.departmentId)).find((p) => p.id === input.purchaseOrderId);
      if (!po || po.supplier.id !== input.supplierId) throw unprocessable('PO_NOT_FOUND', '这张采购单不是给本部门买的、已经到齐，或已经有人登记在等签字');
      for (const l of input.lines) {
        const pl = po.lines.find((x) => x.id === l.poLineId);
        if (!pl || pl.materialId !== l.materialId) throw badRequest('接着采购单收的，只能填采购单上的东西；别的请另外登记一张');
      }
    } else if (input.lines.some((l) => l.poLineId !== null)) throw badRequest('没有选采购单，请刷新后重新填写');
    const photos = [...new Set(input.photoImageIds)];
    const mine = await tx`
      SELECT i.id FROM erp_images i WHERE i.id IN ${tx(photos)} AND i.scope = 'general'
        AND (i.created_by = ${actor.id} OR EXISTS (SELECT 1 FROM receipt_photo_uploads u WHERE u.image_id = i.id AND u.staff_id = ${actor.id}))`;
    if (mine.length !== photos.length) throw badRequest('照片没有传上，请重新拍');
    const { receiptPhotosMin } = await loadSettings(tx);
    if (photos.length < receiptPhotosMin) throw unprocessable('RECEIPT_PHOTOS_REQUIRED', `请拍至少 ${receiptPhotosMin} 张照片（东西、送货单或小票）`);
    const inboundNo = await nextDocNo(tx, 'dept_inbound', 'BR', todayIn(deps.config.timezone));
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO dept_inbounds (store_id, inbound_no, kind, department_id, warehouse_id, supplier_id, purchase_order_id, shop, got_on, note, created_by)
      VALUES (${currentStoreId()}, ${inboundNo}, ${input.kind}, ${input.departmentId}, ${wh.id}, ${input.supplierId}, ${input.purchaseOrderId}, ${input.shop}, ${input.gotOn}, ${input.note}, ${actor.id})
      RETURNING id`;
    const newId = row!.id;
    for (const [i, l] of input.lines.entries()) {
      await tx`
        INSERT INTO dept_inbound_lines (inbound_id, line_no, material_id, po_line_id, item_name, item_unit, qty_milli, amount_cents)
        VALUES (${newId}, ${i + 1}, ${l.materialId}, ${l.poLineId}, ${l.materialId === null ? l.itemName : ''}, ${l.materialId === null ? l.itemUnit : ''}, ${l.qtyMilli}, ${self ? l.amountCents : null})`;
    }
    for (const [i, image] of photos.entries()) await tx`INSERT INTO dept_inbound_photos (inbound_id, image_id, sort_no) VALUES (${newId}, ${image}, ${i + 1})`;
    const missing = input.lines.length - picked.length;
    await tell(tx, actor, missing > 0 ? 'inventory.master' : 'inventory.operate', {
      title: missing > 0 ? `${wh.name}有 ${missing} 样东西系统里没有，请建物料` : `${wh.name}有 ${input.lines.length} 样东西等签字入库`,
      body:
        missing > 0
          ? `${inboundNo}：${input.lines
              .flatMap((l) => (l.materialId === null ? [l.itemName] : []))
              .slice(0, 5)
              .join('、')}。建好以后在这张登记上补上，库管再签字。`
          : `${inboundNo}（${DEPT_INBOUND_KIND_LABELS[input.kind]}）：核对数量和票据，没问题就签字。`,
      id: newId,
    });
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'dept_inbound',
      targetType: 'dept_inbound',
      targetId: newId,
      detail: { op: 'create', inboundNo, kind: input.kind, lines: input.lines.length, missing },
      ip,
    });
    await saveErpOp(tx, op, newId);
    return { id: newId, replayed: false };
  });
}

async function tell(tx: Tx, actor: Actor, permission: 'inventory.operate' | 'inventory.master', o: { title: string; body: string; id: number }) {
  const to = (await permissionHolders(tx, permission, { storeId: currentStoreId() })).filter((x) => x !== actor.id);
  await notify(tx, to, { kind: 'system', title: o.title, body: o.body, link: keeperLink(o.id), ref: { type: 'dept_inbound', id: o.id } });
}

/** 采购补物料：数量一起折成库存单位 */
async function link(tx: Tx, b: DeptInbound, input: Extract<Act, { action: 'link' }>, actor: Actor) {
  const by = new Map(b.lines.map((l) => [l.id, l]));
  for (const l of input.lines) if (!by.get(l.lineId) || by.get(l.lineId)!.material) throw conflict('INVALID_STATE', '这几样已经补过物料，请刷新');
  await assertMaterials(tx, input.lines);
  const all = [...b.lines.flatMap((l) => (l.material ? [l.material.id] : [])), ...input.lines.map((l) => l.materialId)];
  if (new Set(all).size !== all.length || new Set(input.lines.map((l) => l.lineId)).size !== input.lines.length) throw badRequest('同一样物料在这张登记里已经有一行，请核对');
  for (const l of input.lines) await tx`UPDATE dept_inbound_lines SET material_id = ${l.materialId}, qty_milli = ${l.qtyMilli}, linked_by = ${actor.id}, linked_at = now() WHERE id = ${l.lineId}`;
  if (missingItems(b) === input.lines.length) {
    await tell(tx, actor, 'inventory.operate', { title: `${b.department.name}有 ${b.lines.length} 样东西等签字入库`, body: `${b.inboundNo}：物料已经建好，核对数量和票据，没问题就签字。`, id: b.id });
  }
}

/** 库管签字：逐行填实收，开收货单进部门小仓 */
async function sign(tx: Tx, deps: Deps, b: DeptInbound, warehouseId: number, input: Extract<Act, { action: 'sign' }>, actor: Actor): Promise<string> {
  if (missingItems(b) > 0) throw conflict('ITEMS_MISSING', '还有东西系统里没有，等采购建好物料再签字');
  const got = new Map(input.lines.map((l) => [l.lineId, l]));
  if (got.size !== b.lines.length || b.lines.some((l) => !got.has(l.id))) throw badRequest('每一样都要填实收数量，没收到的填 0');
  if (b.kind === 'direct' && input.note.length < 2) throw badRequest('请写为什么直接送到部门（至少 2 个字）');
  if (b.kind === 'self' && input.lines.some((l) => l.priceCents !== null)) throw badRequest('自己买的按登记的金额，不另填单价；金额不对请退回');
  let short = false;
  for (const l of b.lines) {
    const n = got.get(l.id)!.receivedMilli;
    const m = l.material!;
    if (n > l.qtyMilli) throw badRequest(`「${m.name}」实收不能多于登记的 ${formatQty(l.qtyMilli)} ${m.inventoryUnit}，多了请退回重新登记`);
    if (!fitsDecimals(n, m.decimals)) throw badRequest(`「${m.name}」的数量最多 ${m.decimals} 位小数（单位：${m.inventoryUnit}）`);
    if (n < l.qtyMilli) short = true;
  }
  if (short && input.note.length < 2) throw badRequest('实收比登记的少，请写明差在哪里');
  const arrived = b.lines.filter((l) => got.get(l.id)!.receivedMilli > 0);
  if (arrived.length === 0) throw badRequest('一样都没收到，请选「退回」');
  if (b.kind === 'direct') {
    assertCanFillPrices(
      actor,
      input.lines.map((l) => ({ poLineId: null, priceCents: l.priceCents, paperPriceCents: null })),
    );
  }
  const po = b.purchaseOrder !== null;
  for (const l of b.lines) await tx`UPDATE dept_inbound_lines SET received_milli = ${got.get(l.id)!.receivedMilli} WHERE id = ${l.id}`;
  await tx`UPDATE dept_inbounds SET status = 'received', handle_note = ${input.note}, handled_by = ${actor.id}, handled_at = now() WHERE id = ${b.id}`;
  const doc = await createDeptInboundDoc(
    tx,
    deps,
    {
      inboundId: b.id,
      warehouseId,
      departmentId: b.department.id,
      supplierId: b.supplier?.id ?? null,
      purchaseOrderId: b.purchaseOrder?.id ?? null,
      handler: b.createdBy.name,
      note: `部门入库 ${b.inboundNo}（${DEPT_INBOUND_KIND_LABELS[b.kind]}${b.shop ? ` · ${b.shop}` : ''}）${input.note ? `：${input.note}` : ''}`,
      lines: arrived.map((l) => {
        const g = got.get(l.id)!;
        return {
          materialId: l.material!.id,
          poLineId: l.poLineId,
          qtyMilli: g.receivedMilli,
          expiresOn: g.expiresOn,
          priceCents: po ? null : g.priceCents,
          paperPriceCents: po ? g.priceCents : null,
          // 自己买的：实收少了按比例算
          amountCents: l.amountCents === null ? null : Math.round((l.amountCents * g.receivedMilli) / l.qtyMilli),
        };
      }),
    },
    actor,
  );
  return doc.docNo;
}

export async function actDeptInbound(deps: Deps, inboundId: number, raw: unknown, actor: Actor, ip?: string): Promise<{ id: number; replayed: boolean }> {
  const { clientKey: key, ...input } = parse(ActInput, raw);
  const op = { key, type: 'dept_inbound', requestHash: hashRequest({ op: 'dept_inbound_act', id: inboundId, ...input }), staffId: actor.id } as const;
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const done = await claimOp(tx, op);
    if (done !== null) return { id: done, replayed: true };
    const [locked] = await tx<{ warehouseId: number }[]>`SELECT warehouse_id FROM dept_inbounds WHERE id = ${inboundId} FOR UPDATE`;
    if (!locked) throw notFound('入库登记不存在');
    const b = await getDeptInbound(tx, actor, inboundId);
    // 先核对谁能办，再看状态
    if (input.action === 'cancel') {
      if (!(await canOperateDept(tx, actor, b.department.id, locked.warehouseId))) throw forbidden('只有本部门的人可以撤回');
    } else if (input.action === 'link') {
      if (!can(actor, 'inventory.master')) throw forbidden('系统里没有的东西由采购建物料');
    } else if (!can(actor, 'inventory.operate')) throw forbidden('入库要库管签字');
    else if (!canSign(actor, { createdById: b.createdBy.id })) throw forbidden('自己登记的不能自己签字，请另一位库管核对');
    if (b.status !== 'submitted') throw conflict('INVALID_STATE', '这张登记已经处理过，请刷新');
    let docNo: string | null = null;
    if (input.action === 'link') await link(tx, b, { ...input, clientKey: key }, actor);
    else if (input.action === 'sign') docNo = await sign(tx, deps, b, locked.warehouseId, { ...input, clientKey: key }, actor);
    else {
      await tx`
        UPDATE dept_inbounds SET status = ${input.action === 'cancel' ? 'cancelled' : 'rejected'}, handle_note = ${input.action === 'cancel' ? '' : input.note},
               handled_by = ${actor.id}, handled_at = now() WHERE id = ${inboundId}`;
    }
    if ((input.action === 'sign' || input.action === 'reject') && b.createdBy.id !== actor.id) {
      await notify(tx, [b.createdBy.id], {
        kind: 'system',
        title: input.action === 'sign' ? `${b.inboundNo} 已入库` : `${b.inboundNo} 被库管退回`,
        body: input.action === 'sign' ? `库管已签字，东西进了${b.department.name}小仓（${docNo}）。${input.note}` : `原因：${input.note}`,
        link: deptLink(b.department.id, inboundId),
        ref: { type: 'dept_inbound', id: inboundId },
      });
    }
    await writeAudit(tx, { staffId: actor.id, action: 'dept_inbound', targetType: 'dept_inbound', targetId: inboundId, detail: { op: input.action, inboundNo: b.inboundNo, docNo }, ip });
    await saveErpOp(tx, op, inboundId);
    return { id: inboundId, replayed: false };
  });
}

export function registerDeptInboundRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const anyone = guardAny('deptStock.operate', 'deptStock.audit', 'inventory.read', 'inventory.operate', 'inventory.master');
  const idOf = (req: { params: unknown }) => parse(idParam, req.params).id;
  app.get('/api/erp/dept-inbounds', { preHandler: anyone }, async (req) => readSnapshot(sql, (tx) => listDeptInbounds(tx, req.actor, req.query)));
  app.get('/api/erp/dept-inbounds/pos', { preHandler: guardAny('deptStock.operate', 'deptStock.audit') }, async (req) => {
    const { departmentId } = parse(z.object({ departmentId: z.coerce.number().int().positive() }), req.query);
    return readSnapshot(sql, (tx) => inboundPos(tx, req.actor, departmentId));
  });
  app.get('/api/erp/dept-inbounds/:id', { preHandler: anyone }, async (req) => readSnapshot(sql, (tx) => getDeptInbound(tx, req.actor, idOf(req))));
  app.post('/api/erp/dept-inbounds', { preHandler: guard('deptStock.operate') }, async (req, reply) => {
    const r = await createDeptInbound(deps, req.body, req.actor, req.ip);
    reply.code(r.replayed ? 200 : 201);
    return { inbound: await getDeptInbound(sql, req.actor, r.id), replayed: r.replayed };
  });
  app.post('/api/erp/dept-inbounds/:id/act', { preHandler: anyone }, async (req) => {
    const r = await actDeptInbound(deps, idOf(req), req.body, req.actor, req.ip);
    return { inbound: await getDeptInbound(sql, req.actor, r.id), replayed: r.replayed };
  });
  // 照片：先传拿到编号，随登记一起交；只有自己传的、或看得到那张登记的人能看
  app.post('/api/erp/dept-inbounds/photos', { preHandler: guard('deptStock.operate'), bodyLimit: 1_600_000 }, async (req, reply) => {
    const img = await saveImage(sql, req.body, req.actor);
    await sql`INSERT INTO receipt_photo_uploads (image_id, staff_id) VALUES (${img.id}, ${req.actor.id}) ON CONFLICT DO NOTHING`;
    reply.code(201);
    return { id: img.id, url: photoUrl(img.id) };
  });
  app.get('/api/erp/dept-inbounds/photos/:id', { preHandler: anyone }, async (req, reply) => {
    const imageId = idOf(req);
    const all = can(req.actor, 'inventory.read');
    const depts = all ? [] : (await visibleDepartments(sql, req.actor)).map((d) => d.id);
    const [img] = await sql<{ mime: string; data: Buffer }[]>`
      SELECT i.mime, i.data FROM erp_images i
      WHERE i.id = ${imageId} AND i.scope = 'general'
        AND (EXISTS (SELECT 1 FROM receipt_photo_uploads u WHERE u.image_id = i.id AND u.staff_id = ${req.actor.id})
             OR EXISTS (SELECT 1 FROM dept_inbound_photos p JOIN dept_inbounds b ON b.id = p.inbound_id
                        WHERE p.image_id = i.id AND b.store_id = ${currentStoreId()} ${all ? sql`` : sql`AND b.department_id = ANY(${depts}::bigint[])`}))`;
    if (!img) throw notFound('图片不存在');
    return reply.header('content-type', img.mime).header('cache-control', 'private, max-age=31536000, immutable').header('x-content-type-options', 'nosniff').send(img.data);
  });
}
