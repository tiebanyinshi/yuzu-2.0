// 小仓里的位置（店主 2026-12-25，docs/DEPT_ASSETS.md 第 2.2、4 节，表在迁移 1097、操作编号的类型在 1104）。
//   · 位置（更衣区、部门库房……）由部门主管或店主加、改名、排序、停用、配照片；员工给东西标放在哪，能勾多样一起标。
//   · 只作标注：账仍是一个小仓一个数，换位置不开单、不动结存；应放数量只作参考。
//   · 停用的位置不再出现，原来标在那里的留着，重新启用就回来。
// 锁：操作编号的咨询锁（dept_place，与「确认作废」串行）→ 要标的物料（id 升序，KEY SHARE，免得写外键时才去等）→ 小仓一行
//   （NO KEY UPDATE：同一个小仓的位置改动串行，不挡收发）。盘点在自己的事务里标位置用 putMaterialsAt，物料已经锁着也是这个先后。

import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  PLACE_BATCH_MAX,
  PLACE_NAME_MAX,
  PLACE_NOTE_MAX,
  PLACE_PUT_MODES,
  PLACES_MAX,
  PLACES_PER_MATERIAL_MAX,
  type DeptPlaces,
  type MaterialPlace,
  type PlacePutMode,
  type WarehousePlace,
} from '@shared/dept-places';
import { can } from '@shared/permissions';
import { fitsDecimals } from '@shared/quantity';
import { isUniqueViolation, readSnapshot, type Db, type Tx } from '../../db';
import { guardAny } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { claimOp, saveErpOp } from '../../lib/op-keys';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { idParam, parse } from '../../lib/validate';
import { ImageInput, saveImage } from '../requests';
import { setTxTimeouts } from '../../lib/tx';
import { canOperateDept } from './common';
import { visibleDepartments } from './dept-stock';

// ───────────────────────── 读取 ─────────────────────────

/** 一个仓的位置，按盘点路线排；默认只要在用的 */
export async function listPlaces(db: Db, warehouseId: number, opts: { withInactive?: boolean } = {}): Promise<WarehousePlace[]> {
  const rows = await db<(Omit<WarehousePlace, 'photoUrl'> & { imageId: number | null })[]>`
    SELECT id, name, sort_no, note, image_id, active, version FROM warehouse_places
    WHERE warehouse_id = ${warehouseId} ${opts.withInactive ? db`` : db`AND active`} ORDER BY active DESC, sort_no, id`;
  return rows.map(({ imageId, ...r }) => ({ ...r, id: Number(r.id), photoUrl: imageId === null ? null : `/api/erp/dept-stock/places/${r.id}/photo?v=${imageId}` }));
}

/** 一个仓里每样东西放在哪（只算在用的位置），按路线排 */
export async function listMaterialPlaces(db: Db, warehouseId: number, materialIds?: readonly number[]): Promise<MaterialPlace[]> {
  if (materialIds?.length === 0) return [];
  const rows = await db<MaterialPlace[]>`
    SELECT mp.material_id, mp.place_id, mp.par_milli, mp.receive_here
    FROM material_places mp JOIN warehouse_places p ON p.id = mp.place_id AND p.active
    WHERE mp.warehouse_id = ${warehouseId} ${materialIds ? db`AND mp.material_id IN ${db([...new Set(materialIds)])}` : db``}
    ORDER BY mp.material_id, p.sort_no, p.id`;
  return rows.map((r) => ({ ...r, materialId: Number(r.materialId), placeId: Number(r.placeId), parMilli: r.parMilli === null ? null : Number(r.parMilli) }));
}

export async function placeAccess(db: Db, actor: Actor, departmentId: number) {
  const d = (await visibleDepartments(db, actor)).find((x) => x.id === departmentId);
  if (!d) throw forbidden('只能看自己所属部门的小仓');
  const [h] = await db<{ headId: number | null }[]>`SELECT head_id FROM departments WHERE id = ${departmentId}`;
  const manage = actor.role === 'owner' || Number(h?.headId ?? 0) === actor.id;
  return { warehouseId: d.warehouseId, manage, tag: manage || can(actor, 'deptStock.audit') || (await canOperateDept(db, actor, departmentId, d.warehouseId)) };
}

export async function deptPlaces(db: Db, actor: Actor, departmentId: number): Promise<DeptPlaces> {
  const a = await placeAccess(db, actor, departmentId);
  return {
    departmentId,
    warehouseId: a.warehouseId,
    places: await listPlaces(db, a.warehouseId, { withInactive: a.manage }),
    materials: await listMaterialPlaces(db, a.warehouseId),
    can: { manage: a.manage, tag: a.tag },
  };
}

// ───────────────────────── 标东西放哪 ─────────────────────────

/** 同一个小仓的位置改动串行；要先拿到物料再拿它（见文件开头的锁） */
async function lockWarehousePlaces(tx: Tx, warehouseId: number, materialIds: readonly number[]) {
  const ids = [...new Set(materialIds)].sort((x, y) => x - y);
  const mats = ids.length
    ? await tx<{ id: number; name: string; decimals: number; tracked: boolean }[]>`
        SELECT id, name, decimals, tracked FROM materials WHERE id IN ${tx(ids)} ORDER BY id FOR KEY SHARE`
    : [];
  if (mats.length !== ids.length || mats.some((m) => !m.tracked)) throw unprocessable('MATERIAL_NOT_FOUND', '有物品不存在或不计库存，请刷新后重试');
  await tx`SELECT id FROM warehouses WHERE id = ${warehouseId} FOR NO KEY UPDATE`;
  return new Map(mats.map((m) => [Number(m.id), m]));
}

async function assertActivePlaces(tx: Tx, warehouseId: number, placeIds: readonly number[]) {
  const ids = [...new Set(placeIds)];
  if (ids.length === 0) return;
  const ok = await tx`SELECT id FROM warehouse_places WHERE id IN ${tx(ids)} AND warehouse_id = ${warehouseId} AND active`;
  if (ok.length !== ids.length) throw unprocessable('PLACE_NOT_FOUND', '位置不存在或已停用，请刷新后重选');
}

/**
 * 把几样东西标到一个位置（或从那里去掉）。在调用方的事务里用：盘点时「这里有、没列出来的」用 add，「不在这里」用 remove。
 * 已经标在那里的不动它的应放数量与「来货先放这里」。
 */
export async function putMaterialsAt(tx: Tx, o: { warehouseId: number; placeId: number; materialIds: readonly number[]; mode: PlacePutMode; actorId: number }): Promise<void> {
  if (o.materialIds.length === 0) return;
  const ids = [...(await lockWarehousePlaces(tx, o.warehouseId, o.materialIds)).keys()];
  await assertActivePlaces(tx, o.warehouseId, [o.placeId]);
  if (o.mode === 'remove') {
    await tx`DELETE FROM material_places WHERE warehouse_id = ${o.warehouseId} AND place_id = ${o.placeId} AND material_id IN ${tx(ids)}`;
    return;
  }
  // 停用的位置上的不动：重新启用就回来
  if (o.mode === 'move') {
    await tx`
      DELETE FROM material_places mp USING warehouse_places p
      WHERE p.id = mp.place_id AND p.active AND mp.warehouse_id = ${o.warehouseId} AND mp.place_id <> ${o.placeId} AND mp.material_id IN ${tx(ids)}`;
  }
  await tx`
    INSERT INTO material_places (warehouse_id, material_id, place_id, updated_by)
    SELECT ${o.warehouseId}, m.id, ${o.placeId}, ${o.actorId} FROM materials m WHERE m.id IN ${tx(ids)} ON CONFLICT DO NOTHING`;
  const [over] = await tx<{ name: string }[]>`
    SELECT m.name FROM material_places mp JOIN warehouse_places p ON p.id = mp.place_id AND p.active JOIN materials m ON m.id = mp.material_id
    WHERE mp.warehouse_id = ${o.warehouseId} AND mp.material_id IN ${tx(ids)} GROUP BY m.id, m.name HAVING count(*) > ${PLACES_PER_MATERIAL_MAX} LIMIT 1`;
  if (over) throw unprocessable('PLACE_TOO_MANY', `「${over.name}」最多放 ${PLACES_PER_MATERIAL_MAX} 处`);
}

// ───────────────────────── 改动 ─────────────────────────

const id = z.number().int().positive();
const clientKey = z.uuid('缺少操作编号，请刷新页面后重试');
const placeName = z.string('请填写位置名称').trim().min(1, '请填写位置名称').max(PLACE_NAME_MAX, `位置名称最多 ${PLACE_NAME_MAX} 个字`);
const placeNote = z.string().trim().max(PLACE_NOTE_MAX, `说明最多 ${PLACE_NOTE_MAX} 个字`).default('');
/** 照片：上传时拿到的摘要（猜不出别人的图）；null 去掉；不传不改 */
const photo = z
  .string()
  .regex(/^[0-9a-f]{64}$/, '照片不对，请重新上传')
  .nullable()
  .optional();
const ActInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), clientKey, name: placeName, note: placeNote, photo }),
  z.object({ action: z.literal('edit'), clientKey, placeId: id, expectedVersion: id, name: placeName, note: placeNote, photo }),
  z.object({ action: z.literal('active'), clientKey, placeId: id, expectedVersion: id, active: z.boolean() }),
  /** 盘点路线：在用的位置按走的先后全列出来 */
  z.object({ action: z.literal('sort'), clientKey, placeIds: z.array(id).min(1).max(PLACES_MAX) }),
  /** 勾多样一起标到一个位置 */
  z.object({
    action: z.literal('put'),
    clientKey,
    placeId: id,
    materialIds: z.array(id).min(1, '请先勾东西').max(PLACE_BATCH_MAX, `一次最多标 ${PLACE_BATCH_MAX} 样`),
    mode: z.enum(PLACE_PUT_MODES),
  }),
  /** 一样东西放在哪几处、各应放多少：整组换掉 */
  z.object({
    action: z.literal('set'),
    clientKey,
    materialId: id,
    places: z
      .array(z.object({ placeId: id, parMilli: z.number().int().positive('应放数量要大于 0').max(1_000_000_000_000).nullable().default(null), receiveHere: z.boolean().default(false) }))
      .max(PLACES_PER_MATERIAL_MAX, `一样东西最多放 ${PLACES_PER_MATERIAL_MAX} 处`),
  }),
]);
type Act = z.infer<typeof ActInput>;
const MANAGE_ACTIONS: ReadonlySet<Act['action']> = new Set(['create', 'edit', 'active', 'sort']);

/** 上传时拿到的摘要 → 图片编号 */
export async function imageBySha(tx: Tx, sha: string): Promise<number> {
  const [img] = await tx<{ id: number }[]>`SELECT id FROM erp_images WHERE scope = 'general' AND sha256 = ${sha}`;
  if (!img) throw unprocessable('IMAGE_INVALID', '照片没有传上来，请重新上传');
  return Number(img.id);
}

async function lockPlace(tx: Tx, warehouseId: number, placeId: number, expectedVersion: number) {
  const [p] = await tx<{ name: string; active: boolean; version: number }[]>`
    SELECT name, active, version FROM warehouse_places WHERE id = ${placeId} AND warehouse_id = ${warehouseId} FOR UPDATE`;
  if (!p) throw notFound('位置不存在');
  if (p.version !== expectedVersion) throw conflict('VERSION_CONFLICT', '这个位置刚被别人改过，请刷新后再改');
  return p;
}

async function applyAct(tx: Tx, warehouseId: number, input: Omit<Act, 'clientKey'> & { action: Act['action'] }, actor: Actor): Promise<void> {
  const a = input as Act;
  if (a.action === 'put') {
    await putMaterialsAt(tx, { warehouseId, placeId: a.placeId, materialIds: a.materialIds, mode: a.mode, actorId: actor.id });
    return;
  }
  const mats = await lockWarehousePlaces(tx, warehouseId, a.action === 'set' ? [a.materialId] : []);
  switch (a.action) {
    case 'create': {
      const [n] = await tx<{ n: number; last: number }[]>`SELECT count(*)::int AS n, coalesce(max(sort_no), 0)::int AS last FROM warehouse_places WHERE warehouse_id = ${warehouseId} AND active`;
      if (n!.n >= PLACES_MAX) throw unprocessable('PLACE_TOO_MANY', `一个小仓最多设 ${PLACES_MAX} 个位置`);
      await tx`
        INSERT INTO warehouse_places (warehouse_id, name, note, image_id, sort_no, created_by)
        VALUES (${warehouseId}, ${a.name}, ${a.note}, ${a.photo ? await imageBySha(tx, a.photo) : null}, ${n!.last + 1}, ${actor.id})`;
      break;
    }
    case 'edit':
      await lockPlace(tx, warehouseId, a.placeId, a.expectedVersion);
      await tx`
        UPDATE warehouse_places SET name = ${a.name}, note = ${a.note}, version = version + 1, updated_at = now()
               ${a.photo === undefined ? tx`` : tx`, image_id = ${a.photo === null ? null : await imageBySha(tx, a.photo)}`}
        WHERE id = ${a.placeId}`;
      break;
    case 'active': {
      await lockPlace(tx, warehouseId, a.placeId, a.expectedVersion);
      const [n] = await tx<{ n: number; last: number }[]>`SELECT count(*)::int AS n, coalesce(max(sort_no), 0)::int AS last FROM warehouse_places WHERE warehouse_id = ${warehouseId} AND active`;
      if (a.active && n!.n >= PLACES_MAX) throw unprocessable('PLACE_TOO_MANY', `一个小仓最多设 ${PLACES_MAX} 个位置`);
      // 重新启用的排到路线最后；停用时「来货先放这里」让出来，别处才标得上
      await tx`UPDATE warehouse_places SET active = ${a.active}, version = version + 1, updated_at = now() ${a.active ? tx`, sort_no = ${n!.last + 1}` : tx``} WHERE id = ${a.placeId}`;
      if (!a.active) await tx`UPDATE material_places SET receive_here = false WHERE place_id = ${a.placeId} AND receive_here`;
      break;
    }
    case 'sort': {
      const now = await tx<{ id: number }[]>`SELECT id FROM warehouse_places WHERE warehouse_id = ${warehouseId} AND active`;
      const want = new Set(a.placeIds);
      if (want.size !== a.placeIds.length || want.size !== now.length || now.some((p) => !want.has(Number(p.id)))) throw conflict('PLACES_CHANGED', '位置刚有增减，请刷新后再排');
      await tx`
        UPDATE warehouse_places p SET sort_no = x.n, updated_at = now()
        FROM unnest(${a.placeIds}::bigint[]) WITH ORDINALITY AS x (id, n) WHERE p.id = x.id AND p.sort_no <> x.n`;
      break;
    }
    case 'set': {
      const m = mats.get(a.materialId)!;
      if (new Set(a.places.map((p) => p.placeId)).size !== a.places.length) throw badRequest('同一个位置只填一次');
      if (a.places.filter((p) => p.receiveHere).length > 1) throw badRequest('「来货先放这里」只能选一处');
      if (a.places.some((p) => p.parMilli !== null && !fitsDecimals(p.parMilli, m.decimals))) throw badRequest(`「${m.name}」的应放数量最多 ${m.decimals} 位小数`);
      await assertActivePlaces(
        tx,
        warehouseId,
        a.places.map((p) => p.placeId),
      );
      await tx`
        DELETE FROM material_places mp USING warehouse_places p
        WHERE p.id = mp.place_id AND p.active AND mp.warehouse_id = ${warehouseId} AND mp.material_id = ${a.materialId}`;
      for (const p of a.places) {
        await tx`
          INSERT INTO material_places (warehouse_id, material_id, place_id, par_milli, receive_here, updated_by)
          VALUES (${warehouseId}, ${a.materialId}, ${p.placeId}, ${p.parMilli}, ${p.receiveHere}, ${actor.id})`;
      }
      break;
    }
  }
}

export async function actDeptPlaces(deps: Deps, departmentId: number, raw: unknown, actor: Actor, ip?: string): Promise<{ replayed: boolean }> {
  const { clientKey: key, ...input } = parse(ActInput, raw);
  const op = { key, type: 'dept_place', requestHash: hashRequest({ op: 'dept_place', departmentId, ...input }), staffId: actor.id } as const;
  try {
    return await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      if ((await claimOp(tx, op)) !== null) return { replayed: true };
      const a = await placeAccess(tx, actor, departmentId);
      if (MANAGE_ACTIONS.has(input.action) ? !a.manage : !a.tag) throw forbidden(a.tag ? '位置由部门主管设，请找主管或店主' : '只有本部门的人可以标位置');
      await applyAct(tx, a.warehouseId, input, actor);
      const { action, ...detail } = input;
      await writeAudit(tx, { staffId: actor.id, action: 'dept_place', targetType: 'warehouse', targetId: a.warehouseId, detail: { op: action, departmentId, ...detail }, ip });
      await saveErpOp(tx, op, a.warehouseId);
      return { replayed: false };
    });
  } catch (e) {
    if (isUniqueViolation(e, 'warehouse_places_active_name_uq')) throw conflict('PLACE_NAME_TAKEN', '已经有同名的位置，换个名称');
    throw e;
  }
}

export function registerDeptPlaceRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const anyDept = guardAny('deptStock.operate', 'deptStock.audit');
  const idOf = (req: { params: unknown }) => parse(idParam, req.params).id;
  app.get('/api/erp/dept-stock/:id/places', { preHandler: anyDept }, async (req) => readSnapshot(sql, (tx) => deptPlaces(tx, req.actor, idOf(req))));
  app.post('/api/erp/dept-stock/:id/places', { preHandler: anyDept }, async (req) => {
    const departmentId = idOf(req);
    const r = await actDeptPlaces(deps, departmentId, req.body, req.actor, req.ip);
    return { places: await readSnapshot(sql, (tx) => deptPlaces(tx, req.actor, departmentId)), replayed: r.replayed };
  });
  // 位置的照片：上传拿到摘要，存位置时带上；看照片要看得到这个部门
  app.post('/api/erp/dept-stock/places/photos', { preHandler: anyDept, bodyLimit: 2_000_000 }, async (req, reply) => {
    const input = parse(ImageInput, req.body);
    await saveImage(sql, input, req.actor);
    reply.code(201);
    return { photo: createHash('sha256').update(Buffer.from(input.data, 'base64')).digest('hex') };
  });
  app.get('/api/erp/dept-stock/places/:id/photo', { preHandler: anyDept }, async (req, reply) => {
    const [p] = await sql<{ warehouseId: number; mime: string; data: Buffer }[]>`
      SELECT p.warehouse_id, i.mime, i.data FROM warehouse_places p JOIN erp_images i ON i.id = p.image_id WHERE p.id = ${idOf(req)}`;
    if (!p || !(await visibleDepartments(sql, req.actor)).some((d) => d.warehouseId === Number(p.warehouseId))) throw notFound('照片不存在');
    return reply.header('Cache-Control', 'private, max-age=86400').header('X-Content-Type-Options', 'nosniff').type(p.mime).send(p.data);
  });
}
