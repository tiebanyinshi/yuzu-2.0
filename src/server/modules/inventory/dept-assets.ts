// 部门的设备（店主 2026-12-25，docs/DEPT_ASSETS.md 第 4 节，迁移 1106）：资产卡片归「资产与易耗」管，这里给部门看自己的（不带原值），
// 主管换保管人，员工标放在哪个位置；坏了、丢了的申请报损，附原因和照片，由审批中心按「报损」的规则批，批准以后卡片才变「报废」（DA12）。
// 锁：操作编号的咨询锁（dept_asset，与「确认作废」串行）→ 报损申请一行（撤回）→ 资产卡片一行 → 审批单。
//   审批：报损申请一行 → 审批单 → 资产卡片一行。申请时新开的审批单别人还看不到，两边不会互相等。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SCRAP_PHOTOS_MAX, type DeptAsset, type DeptAssetList } from '@shared/dept-assets';
import { can } from '@shared/permissions';
import { isUniqueViolation, readSnapshot, type Db, type Tx } from '../../db';
import { guard, guardAny } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { todayIn } from '../../lib/dates';
import { claimOp, saveErpOp } from '../../lib/op-keys';
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { idParam, parse } from '../../lib/validate';
import { approveCurrent, canViewAll, closeApproval, returnCurrent, submitForApproval } from '../approvals';
import { notify } from '../oa';
import { setTxTimeouts } from '../../lib/tx';
import { canOperateDept, nextDocNo } from './common';
import { visibleDepartments } from './dept-stock';
import { imageBySha, placeAccess } from './places';

// ───────────────────────── 读取 ─────────────────────────

async function accessOf(db: Db, actor: Actor, departmentId: number) {
  const a = await placeAccess(db, actor, departmentId);
  return { warehouseId: a.warehouseId, keeper: a.manage, place: a.tag, scrap: a.manage || (await canOperateDept(db, actor, departmentId, a.warehouseId)) };
}

export async function deptAssets(db: Db, actor: Actor, departmentId: number): Promise<DeptAssetList> {
  const { warehouseId: _wh, ...allowed } = await accessOf(db, actor, departmentId);
  const rows = await db<(Omit<DeptAsset, 'scrap'> & { scrapId: number | null; scrapReason: string; scrapBy: number; scrapByName: string })[]>`
    SELECT c.id, c.asset_no, c.name, c.category, c.status, c.place_id, c.location, c.keeper, c.acquired_on::text AS acquired_on, c.version,
           r.id AS scrap_id, r.reason AS scrap_reason, r.created_by AS scrap_by, s.display_name AS scrap_by_name
    FROM asset_cards c LEFT JOIN asset_scrap_requests r ON r.asset_id = c.id AND r.status = 'submitted' LEFT JOIN staff s ON s.id = r.created_by
    WHERE c.department_id = ${departmentId} AND c.status <> 'scrapped' ORDER BY c.name, c.asset_no LIMIT 2000`;
  return {
    items: rows.map(({ scrapId, scrapReason, scrapBy, scrapByName, ...r }) => ({
      ...r,
      id: Number(r.id),
      placeId: r.placeId === null ? null : Number(r.placeId),
      scrap: scrapId === null ? null : { id: Number(scrapId), reason: scrapReason, createdByName: scrapByName, canCancel: allowed.keeper || Number(scrapBy) === actor.id },
    })),
    can: allowed,
  };
}

// ───────────────────────── 换保管人与位置、申请报损、撤回 ─────────────────────────

const id = z.number().int().positive();
const Base = { clientKey: z.uuid('缺少操作编号，请刷新页面后重试') };
const ActInput = z.discriminatedUnion('action', [
  /** 不改的不传；placeId 传 null 是不标位置 */
  z.object({ action: z.literal('move'), ...Base, assetId: id, expectedVersion: id, keeperId: id.optional(), placeId: id.nullable().optional() }),
  z.object({
    action: z.literal('scrap'),
    ...Base,
    assetId: id,
    expectedVersion: id,
    reason: z.string('请写坏在哪、怎么丢的').trim().min(2, '请写坏在哪、怎么丢的（至少 2 个字）').max(200, '原因最多 200 个字'),
    /** 上传时拿到的摘要 */
    photos: z
      .array(z.string().regex(/^[0-9a-f]{64}$/, '照片不对，请重新上传'))
      .max(SCRAP_PHOTOS_MAX, `最多 ${SCRAP_PHOTOS_MAX} 张照片`)
      .default([])
      .transform((v) => [...new Set(v)]),
  }),
  z.object({ action: z.literal('cancel'), ...Base, scrapId: id }),
]);
type Act = z.infer<typeof ActInput>;
type Allowed = Awaited<ReturnType<typeof accessOf>>;
const assetLink = (departmentId: number) => `/erp/dept-assets?dept=${departmentId}&cat=fixed`;

async function lockAsset(tx: Tx, departmentId: number, assetId: number, expectedVersion: number) {
  const [c] = await tx<{ assetNo: string; name: string; status: string; version: number; keeper: string; placeId: number | null; location: string }[]>`
    SELECT asset_no, name, status, version, keeper, place_id, location FROM asset_cards WHERE id = ${assetId} AND department_id = ${departmentId} FOR UPDATE`;
  if (!c) throw notFound('这件设备不在本部门');
  if (c.status === 'scrapped') throw conflict('INVALID_STATE', '这件设备已经报废了，请刷新');
  if (c.version !== expectedVersion) throw conflict('VERSION_CONFLICT', '这件设备刚被别人改过，请刷新后再操作');
  return c;
}

async function move(tx: Tx, departmentId: number, input: Extract<Act, { action: 'move' }>, allowed: Allowed, actor: Actor) {
  if (input.keeperId !== undefined && !allowed.keeper) throw forbidden('保管人由部门主管换，请找主管或店主');
  if (input.placeId !== undefined && !allowed.place) throw forbidden('只有本部门的人可以标位置');
  const c = await lockAsset(tx, departmentId, input.assetId, input.expectedVersion);
  let keeper = c.keeper;
  if (input.keeperId !== undefined) {
    const [k] = await tx<{ name: string }[]>`SELECT display_name AS name FROM staff WHERE id = ${input.keeperId} AND active AND NOT system`;
    if (!k) throw unprocessable('KEEPER_INVALID', '保管人不是在职员工，请重新选择');
    // 卡片上的保管人是文字（最多 20 个字）
    keeper = k.name.slice(0, 20);
  }
  const placeId = input.placeId === undefined ? c.placeId : input.placeId;
  if (input.placeId) {
    const [p] = await tx`SELECT 1 FROM warehouse_places WHERE id = ${input.placeId} AND warehouse_id = ${allowed.warehouseId} AND active`;
    if (!p) throw unprocessable('PLACE_NOT_FOUND', '位置不存在或已停用，请刷新后重选');
  }
  await tx`UPDATE asset_cards SET keeper = ${keeper}, place_id = ${placeId}, version = version + 1, updated_at = now() WHERE id = ${input.assetId}`;
  await tx`
    INSERT INTO asset_changes (asset_id, kind, detail, created_by)
    VALUES (${input.assetId}, 'transfer', ${tx.json({
      from: { departmentId, location: c.location, keeper: c.keeper, placeId: c.placeId },
      to: { departmentId, location: c.location, keeper, placeId },
    } as never)}, ${actor.id})`;
}

/** 批准以后（或店主自己申请的）：卡片变报废。等审批的时候库管已经直接报废了的，不再重复记 */
async function scrapCard(tx: Tx, r: { id: number; assetId: number; requestNo: string; reason: string }, actor: Actor) {
  const [c] = await tx<{ status: string }[]>`SELECT status FROM asset_cards WHERE id = ${r.assetId} FOR UPDATE`;
  await tx`UPDATE asset_scrap_requests SET status = 'confirmed', handled_by = ${actor.id}, handled_at = now() WHERE id = ${r.id}`;
  if (c!.status === 'scrapped') return;
  await tx`
    INSERT INTO asset_changes (asset_id, kind, detail, reason, created_by)
    VALUES (${r.assetId}, 'scrap', ${tx.json({ from: c!.status, scrapRequestId: r.id, requestNo: r.requestNo } as never)}, ${r.reason}, ${actor.id})`;
  await tx`UPDATE asset_cards SET status = 'scrapped', version = version + 1, updated_at = now() WHERE id = ${r.assetId}`;
}

async function askScrap(tx: Tx, departmentId: number, input: Extract<Act, { action: 'scrap' }>, allowed: Allowed, actor: Actor, timeZone: string) {
  if (!allowed.scrap) throw forbidden('只有本部门的人可以申请报损');
  await lockAsset(tx, departmentId, input.assetId, input.expectedVersion);
  await openAssetScrap(tx, { departmentId, assetId: input.assetId, reason: input.reason, photos: input.photos }, actor, timeZone);
}

/** 开一张报损申请交审批中心（部门自己申请、盘点里确认丢了的共用）。调用方已经锁住资产卡片、核对过没报废也没有在等审批的 */
export async function openAssetScrap(tx: Tx, o: { departmentId: number; assetId: number; reason: string; photos: string[] }, actor: Actor, timeZone: string) {
  const requestNo = await nextDocNo(tx, 'asset_scrap', 'SB', todayIn(timeZone));
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO asset_scrap_requests (request_no, asset_id, department_id, reason, created_by)
    VALUES (${requestNo}, ${o.assetId}, ${o.departmentId}, ${o.reason}, ${actor.id}) RETURNING id`;
  const scrapId = Number(row!.id);
  for (const sha of o.photos) await tx`INSERT INTO asset_scrap_photos (request_id, image_id) VALUES (${scrapId}, ${await imageBySha(tx, sha)})`;
  // 一律要审批（DA12）；店主自己申请的一并批准
  const r = await submitForApproval(tx, 'asset_scrap', scrapId, { actor, timeZone }, { fallback: true, approveNow: actor.role === 'owner' });
  if (r.outcome === 'effective') await scrapCard(tx, { id: scrapId, assetId: o.assetId, requestNo, reason: o.reason }, actor);
}

/** 查到设备还在：盘点里「确认丢了」开的那张还在等审批的撤掉；别的缘由报的损不动，返回 false。在锁资产卡片之前调（与审批同一个先后） */
export async function cancelCountScrap(tx: Tx, assetId: number, actor: Actor): Promise<boolean> {
  const [r] = await tx<{ id: number; reason: string }[]>`SELECT id, reason FROM asset_scrap_requests WHERE asset_id = ${assetId} AND status = 'submitted' FOR UPDATE`;
  if (!r) return true;
  if (!r.reason.startsWith(COUNT_LOST)) return false;
  await tx`UPDATE asset_scrap_requests SET status = 'cancelled', handled_by = ${actor.id}, handled_at = now() WHERE id = ${r.id}`;
  await closeApproval(tx, 'asset_scrap', Number(r.id), actor);
  return true;
}
/** 盘点里确认丢了开的报损，原因都以它开头 */
export const COUNT_LOST = '盘点找不到，确认丢了';

async function lockScrap(tx: Tx, scrapId: number) {
  const [r] = await tx<{ id: number; assetId: number; requestNo: string; departmentId: number; reason: string; status: string; createdBy: number; name: string }[]>`
    SELECT r.id, r.asset_id, r.request_no, r.department_id, r.reason, r.status, r.created_by, c.name
    FROM asset_scrap_requests r JOIN asset_cards c ON c.id = r.asset_id WHERE r.id = ${scrapId} FOR UPDATE OF r`;
  if (!r) throw notFound('报损申请不存在');
  return { ...r, id: Number(r.id), assetId: Number(r.assetId), departmentId: Number(r.departmentId), createdBy: Number(r.createdBy) };
}

export async function actDeptAsset(deps: Deps, departmentId: number, raw: unknown, actor: Actor, ip?: string): Promise<{ replayed: boolean }> {
  const { clientKey: key, ...input } = parse(ActInput, raw);
  const op = { key, type: 'dept_asset', requestHash: hashRequest({ op: 'dept_asset', departmentId, ...input }), staffId: actor.id } as const;
  try {
    return await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      if ((await claimOp(tx, op)) !== null) return { replayed: true };
      const allowed = await accessOf(tx, actor, departmentId);
      let assetId: number;
      if (input.action === 'cancel') {
        const r = await lockScrap(tx, input.scrapId);
        if (r.departmentId !== departmentId) throw notFound('报损申请不存在');
        if (!allowed.keeper && r.createdBy !== actor.id) throw forbidden('只能撤回自己提的报损');
        if (r.status !== 'submitted') throw conflict('INVALID_STATE', '这张报损已经处理过，请刷新');
        await tx`UPDATE asset_scrap_requests SET status = 'cancelled', handled_by = ${actor.id}, handled_at = now() WHERE id = ${r.id}`;
        await closeApproval(tx, 'asset_scrap', r.id, actor);
        assetId = r.assetId;
      } else {
        assetId = input.assetId;
        if (input.action === 'move') await move(tx, departmentId, { ...input, clientKey: key }, allowed, actor);
        else await askScrap(tx, departmentId, { ...input, clientKey: key }, allowed, actor, deps.config.timezone);
      }
      await writeAudit(tx, { staffId: actor.id, action: 'asset_card', targetType: 'asset_card', targetId: assetId, detail: { op: `dept_${input.action}`, departmentId }, ip });
      await saveErpOp(tx, op, assetId);
      return { replayed: false };
    });
  } catch (e) {
    if (isUniqueViolation(e, 'asset_scrap_requests_open_uq')) throw conflict('SCRAP_PENDING', '这件设备已经有一张报损在等审批');
    throw e;
  }
}

// ───────────────────────── 审批中心同意、不同意 ─────────────────────────

const ApproveInput = z.object({ comment: z.string().trim().max(200).default(''), requestId: id.optional(), level: id.optional(), batch: z.boolean().optional() });
const ReturnInput = z.object({ reason: z.string('请写不同意的原因').trim().min(2, '请写不同意的原因（至少 2 个字）').max(200), requestId: id.optional(), level: id.optional() });

export async function actOnAssetScrap(deps: Deps, scrapId: number, action: 'approve' | 'return', raw: unknown, actor: Actor): Promise<void> {
  const ctx = { actor, timeZone: deps.config.timezone };
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const r = await lockScrap(tx, scrapId);
    if (r.status === (action === 'approve' ? 'confirmed' : 'returned')) return;
    if (r.status !== 'submitted') throw conflict('INVALID_STATE', '这张报损已经处理过或撤回了，请刷新');
    let note = '';
    if (action === 'approve') {
      if ((await approveCurrent(tx, 'asset_scrap', r.id, ctx, parse(ApproveInput, raw ?? {}))) !== 'final') return;
      await scrapCard(tx, r, actor);
    } else {
      const input = parse(ReturnInput, raw);
      note = input.reason;
      await returnCurrent(tx, 'asset_scrap', r.id, ctx, input);
      await tx`UPDATE asset_scrap_requests SET status = 'returned', handle_note = ${note}, handled_by = ${actor.id}, handled_at = now() WHERE id = ${r.id}`;
    }
    if (r.createdBy !== actor.id) {
      await notify(tx, [r.createdBy], {
        kind: 'system',
        title: action === 'approve' ? `「${r.name}」报损已批准` : `「${r.name}」报损没有批准`,
        body: action === 'approve' ? `${r.requestNo}：卡片已记成报废。` : `${r.requestNo}：${note}`,
        link: assetLink(r.departmentId),
        ref: { type: 'asset_scrap', id: r.id },
      });
    }
    await writeAudit(tx, { staffId: actor.id, action: 'asset_card', targetType: 'asset_card', targetId: r.assetId, detail: { op: `scrap_${action}`, requestNo: r.requestNo } });
  });
}

export function registerDeptAssetRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const anyDept = guardAny('deptStock.operate', 'deptStock.audit');
  const idOf = (req: { params: unknown }) => parse(idParam, req.params).id;
  app.get('/api/erp/dept-stock/:id/assets', { preHandler: anyDept }, async (req) => readSnapshot(sql, (tx) => deptAssets(tx, req.actor, idOf(req))));
  app.post('/api/erp/dept-stock/:id/assets', { preHandler: anyDept }, async (req) => {
    const departmentId = idOf(req);
    const r = await actDeptAsset(deps, departmentId, req.body, req.actor, req.ip);
    return { assets: await readSnapshot(sql, (tx) => deptAssets(tx, req.actor, departmentId)), replayed: r.replayed };
  });
  // 报损的照片：看得到这个部门的、能看审批单的、管资产的
  app.get('/api/erp/dept-stock/asset-scraps/:id/photos/:image', { preHandler: guard() }, async (req, reply) => {
    const p = parse(z.object({ id: z.coerce.number().int().positive(), image: z.coerce.number().int().positive() }), req.params);
    const [img] = await sql<{ departmentId: number; mime: string; data: Buffer }[]>`
      SELECT r.department_id, i.mime, i.data FROM asset_scrap_photos x JOIN asset_scrap_requests r ON r.id = x.request_id JOIN erp_images i ON i.id = x.image_id
      WHERE x.request_id = ${p.id} AND x.image_id = ${p.image}`;
    const ok = img && (canViewAll(req.actor) || can(req.actor, 'asset.read') || (await visibleDepartments(sql, req.actor)).some((d) => d.id === Number(img.departmentId)));
    if (!ok) throw notFound('照片不存在');
    return reply.header('Cache-Control', 'private, max-age=86400').header('X-Content-Type-Options', 'nosniff').type(img.mime).send(img.data);
  });
}
