// 41。审批通过后经办人指定实收人。验收按最新指派，历史指派只追加，不把收货人变成审批人。
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import type { Db, Tx } from '../../db';
import type { Deps } from '../../lib/context';
import { writeAudit } from '../../lib/audit';
import { todayIn } from '../../lib/dates';
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { currentStoreId } from '../../lib/store-context';
import { withTx } from '../../lib/tx';
import { idParam, parse } from '../../lib/validate';
import { notify, NOT_EMPLOYEE_ROLES } from '../oa/index';
import { saveImage } from '../requests';
import { loadDoc, latestFlow, type DocRow } from './engine';

const Assignment = z.object({
  clientKey: z.uuid(),
  version: z.number().int().positive(),
  receiverId: z.number().int().positive(),
  capacity: z.enum(['user', 'receiver']),
  advanceId: z.number().int().positive(),
});
type Delivery = { id: number; receiverId: number; capacity: 'user' | 'receiver'; advanceId: number; storeId: number };

export async function verifyStore(db: Db, doc: DocRow) {
  if (doc.docType !== 'petty_purchase' || !doc.payload.selfPurchase) throw notFound('没有这张负责人自购单');
  const [store] = await db`SELECT id FROM stores WHERE active AND id=${currentStoreId()} AND entity_id=${doc.entityId} FOR SHARE`;
  // 存量在途单如未留门店，只允许主体下门店唯一时接续，不能用当前会话猜门店。
  if (!store || (doc.payload.storeId != null ? doc.payload.storeId !== currentStoreId() : (await db`SELECT 1 FROM stores WHERE entity_id=${doc.entityId} AND id<>${currentStoreId()} LIMIT 1`).length))
    throw conflict('GF_PETTY_STORE', '请切回申请门店。旧单门店或主体不清时请财务核对');
}

const eligible = (db: Db) => db`s.active AND NOT s.system AND s.role NOT IN ${db(NOT_EMPLOYEE_ROLES)} AND coalesce(p.status,'active')='active'`;
async function receiver(db: Db, doc: DocRow, person: number, capacity: Delivery['capacity']) {
  if (person === doc.createdBy) throw forbidden('购买人不能验收自己的采购');
  const [s] = await db<{ name: string }[]>`SELECT s.display_name AS name FROM staff s LEFT JOIN staff_profiles p ON p.staff_id=s.id
    WHERE s.id=${person} AND ${eligible(db)} AND (${capacity === 'user'} OR s.department_id=${doc.departmentId}) FOR SHARE OF s`;
  if (!s) throw forbidden('须由在职的实际使用人或费用部门实际收货人验收，请经办人重新指定');
  return s.name;
}

export async function currentDelivery(db: Db, doc: DocRow, person: number) {
  const [row] = await db<Delivery[]>`SELECT id,receiver_id,capacity,advance_id,store_id FROM gf_petty_deliveries WHERE doc_id=${doc.id} ORDER BY id DESC LIMIT 1`;
  if (!row || row.receiverId !== person || row.storeId !== currentStoreId()) throw forbidden('请由经办人指定的实际使用人或同部门实际收货人验收');
  await receiver(db, doc, person, row.capacity);
  return row;
}

export async function mayReadDelivery(db: Db, doc: DocRow, person: number) {
  if (doc.docType !== 'petty_purchase' || (doc.payload.delivery as { receiverId?: number } | undefined)?.receiverId !== person) return false;
  const [r] = await db`SELECT 1 FROM staff s LEFT JOIN staff_profiles p ON p.staff_id=s.id
    JOIN gf_petty_deliveries d ON d.receiver_id=s.id
    WHERE d.id=(SELECT max(id) FROM gf_petty_deliveries WHERE doc_id=${doc.id}) AND s.id=${person}
      AND d.store_id=${currentStoreId()} AND (d.capacity='user' OR s.department_id=${doc.departmentId}) AND ${eligible(db)}`;
  return !!r;
}

async function executable(db: Db, doc: DocRow) {
  if (doc.completedAt || doc.archivedAt || doc.withdrawnAt || (await latestFlow(db, doc.id))?.status !== 'approved') throw conflict('GF_STEP', '只能在审批通过后、验收前办理');
  await verifyStore(db, doc);
}

export async function lockOriginalAdvance(tx: Tx, doc: DocRow, advanceId: number, day: string) {
  const [a] = await tx<
    { docNo: string }[]
  >`SELECT doc_no FROM petty_advances WHERE EXISTS (SELECT 1 FROM gf_advance_events e WHERE e.advance_id=petty_advances.id AND e.kind='fund' AND e.entity_id=${doc.entityId} AND e.store_id=${currentStoreId()}) AND id=${advanceId} AND department_id=${doc.departmentId}
    AND status='active' AND advance_date<=${day} AND (handler_id=${doc.createdBy} OR handler_id=(SELECT custodian_id FROM petty_accounts WHERE department_id=${doc.departmentId})) FOR UPDATE`;
  if (!a) throw unprocessable('GF_PETTY_ADVANCE', '请选择本部门经办人或保管人名下已打款的原备用金');
  return a;
}

export function registerDeliveryRoutes(app: FastifyInstance, deps: Deps, staffOnly: preHandlerAsyncHookHandler) {
  const { sql, config } = deps;
  app.get('/api/gf/petty/:id/delivery-options', { preHandler: staffOnly }, async (req) => {
    const doc = await loadDoc(sql, parse(idParam, req.params).id);
    if (req.actor.id !== doc.createdBy) throw forbidden('由原经办人指定收货人');
    await executable(sql, doc);
    const people = await sql`SELECT s.id,s.display_name AS name,d.name AS department,coalesce(s.department_id=${doc.departmentId},false) AS same_dept
      FROM staff s LEFT JOIN staff_profiles p ON p.staff_id=s.id LEFT JOIN departments d ON d.id=s.department_id
      WHERE ${eligible(sql)} AND s.id<>${doc.createdBy} ORDER BY same_dept DESC,s.display_name,s.id`;
    const advances =
      await sql`SELECT id,doc_no,advance_date FROM petty_advances WHERE EXISTS (SELECT 1 FROM gf_advance_events e WHERE e.advance_id=petty_advances.id AND e.kind='fund' AND e.entity_id=${doc.entityId} AND e.store_id=${currentStoreId()}) AND department_id=${doc.departmentId}
      AND status='active' AND advance_date<=${todayIn(config.timezone)} AND (handler_id=${doc.createdBy} OR handler_id=(SELECT custodian_id FROM petty_accounts WHERE department_id=${doc.departmentId}))
      ORDER BY advance_date DESC,id DESC`;
    return { people, advances };
  });
  app.post('/api/gf/petty/:id/delivery', { preHandler: staffOnly }, async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(Assignment, req.body);
    const hash = hashRequest({ id, store: currentStoreId(), ...body });
    return withTx(sql, async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`gf_delivery:${body.clientKey}`},0))`;
      const [prior] = await tx<{ id: number; createdBy: number; requestHash: string }[]>`SELECT id,created_by,request_hash FROM gf_petty_deliveries WHERE client_key=${body.clientKey}`;
      if (prior) {
        if (prior.createdBy !== req.actor.id || prior.requestHash !== hash) throw conflict('IDEMPOTENCY_CONFLICT', '操作编号已用于其他指派');
        return { deliveryId: prior.id };
      }
      const doc = await loadDoc(tx, id, true);
      if (req.actor.id !== doc.createdBy) throw forbidden('由原经办人指定收货人');
      await executable(tx, doc);
      if (doc.version !== body.version) throw conflict('GF_MOVED', '事项已变化，请刷新后核对');
      const name = await receiver(tx, doc, body.receiverId, body.capacity);
      const advance = await lockOriginalAdvance(tx, doc, body.advanceId, todayIn(config.timezone));
      const [r] = await tx<{ id: number }[]>`INSERT INTO gf_petty_deliveries (doc_id,receiver_id,capacity,advance_id,created_by,client_key,request_hash)
        VALUES (${id},${body.receiverId},${body.capacity},${body.advanceId},${req.actor.id},${body.clientKey},${hash}) RETURNING id`;
      const delivery = { id: r!.id, name, receiverId: body.receiverId, capacity: body.capacity, advanceNo: advance.docNo };
      await tx`UPDATE gf_docs SET payload=payload||${tx.json({ delivery })},version=version+1,updated_at=now() WHERE id=${id}`;
      await notify(tx, [body.receiverId], {
        kind: 'approval_todo',
        title: '负责人自购待验收',
        body: `请核对 ${doc.bizNo} 的实收物资和金额`,
        link: `/oa/gov/${id}`,
        ref: { type: 'gf_petty_delivery', id: r!.id },
      });
      await writeAudit(tx, { staffId: req.actor.id, action: 'gf_petty', targetType: 'gf_doc', targetId: id, detail: { op: 'delivery', ...delivery }, ip: req.ip });
      return { deliveryId: r!.id };
    });
  });
  app.get('/api/gf/petty/:id/materials', { preHandler: staffOnly }, async (req) => {
    const { q } = parse(z.object({ q: z.string().trim().max(80).default('') }), req.query);
    const doc = await loadDoc(sql, parse(idParam, req.params).id);
    await currentDelivery(sql, doc, req.actor.id);
    await executable(sql, doc);
    return sql`SELECT id,code,name,specification,inventory_unit,counter_use,expiry_tracked FROM materials
      WHERE active AND tracked AND (name ILIKE ${`%${q}%`} OR code ILIKE ${`%${q}%`}) ORDER BY code`;
  });
  app.post('/api/gf/petty/:id/photos', { preHandler: staffOnly, bodyLimit: 1_600_000 }, async (req, reply) => {
    const doc = await loadDoc(sql, parse(idParam, req.params).id);
    await currentDelivery(sql, doc, req.actor.id);
    await executable(sql, doc);
    const img = await saveImage(sql, req.body, req.actor);
    await sql`INSERT INTO receipt_photo_uploads(image_id,staff_id) VALUES (${img.id},${req.actor.id}) ON CONFLICT DO NOTHING`;
    reply.code(201);
    return { id: img.id, url: `/api/gf/petty/${doc.id}/photos/${img.id}` };
  });
  app.get('/api/gf/petty/:id/photos/:photoId', { preHandler: staffOnly }, async (req, reply) => {
    const { id, photoId } = parse(idParam.extend({ photoId: z.coerce.number().int().positive() }), req.params);
    await currentDelivery(sql, await loadDoc(sql, id), req.actor.id);
    const [pic] = await sql<{ mime: string; data: Buffer }[]>`SELECT i.mime,i.data FROM erp_images i JOIN receipt_photo_uploads u ON i.id=u.image_id
      WHERE i.scope='general' AND i.id=${photoId} AND u.staff_id=${req.actor.id}`;
    if (!pic) throw notFound('没有这张验收照片');
    return reply.header('content-type', pic.mime).header('cache-control', 'private,no-store').header('x-content-type-options', 'nosniff').send(pic.data);
  });
}
