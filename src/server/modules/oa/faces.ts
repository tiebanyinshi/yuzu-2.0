// OA-07 人脸录入与审核（docs/OA.md 第 10 节；需求文档四（四）第 3 条）。
//   · 员工「办公 → 人脸录入」：3 张正脸照（OA-03 附件，挂到这份录入上），提交后待审核；同一人同时只有一份待审核。
//     提交带操作编号（oa_face_enroll）：结果不确定的查回、原样重提或确认作废；只能查回、作废自己的。
//   · 后台「考勤设置 → 人脸审核」（hr.attendance）：通过（旧的那份记 replaced）、退回（写原因）、停用已通过的；结果发站内通知、记审计。
//     店主 2026-12-08：勾选几份批量通过、批量退回（同一个原因），一次提交一个操作编号（oa_face_review_batch）；已经被处理过的跳过、结果里写明。
//     只列这家门店的员工（人脸跟人走，审核谁都一样，但后台按门店看人）。
//   · 人脸 2.0（8.3.85，face-v2.ts）：提交前要有单独同意（网页先同意；员工小程序 1.6.0 自己有勾选，提交时记一条小程序的同意）；
//     三张在事务外量质量、算特征，不合格当场让重拍（FACE_QUALITY），特征加密存；比对服务不可用时照样能提交，由人事看。
// 加锁（docs/LOCKING.md「人脸录入与审核」）：提交 = 操作编号 → 员工的人脸咨询锁 → 照片附件行；审核 = 操作编号 → 录入行 FOR UPDATE → 同一人已通过的那一行；
// 批量审核 = 操作编号 → 选中的录入行按 id 升序 FOR UPDATE → 逐份（按 id 升序）同一人已通过的那一行。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  FACE_BATCH_MAX,
  FACE_NOTE_MAX,
  FACE_PHOTO_COUNT,
  type FaceEnrollment,
  type FaceEnrollmentPage,
  type FaceEnrollmentStatus,
  type FaceEnrollSaved,
  type FaceReviewBatchSaved,
  type FaceReviewSaved,
  type FaceServiceStatus,
  type FaceStatus,
  type MyFace,
} from '@shared/oa';
import { FACE_CONSENT_VERSION, type FaceEnrollQuality } from '@shared/oa-face';
import { can } from '@shared/permissions';
import type { Db, Fragment } from '../../db';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Deps } from '../../lib/context';
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { assertNotFenced, lockOpKey } from '../../lib/fences';
import { hashRequest } from '../../lib/idempotency';
import { currentStoreId } from '../../lib/store-context';
import { parse } from '../../lib/validate';
import { erpOpAbandoned } from '../erp-ops';
import { attachmentsOf, bindAttachments, registerAttachmentRef } from './attachments';
import { storeEmployee } from './attendance-setup';
import {
  consentState,
  enrollProblem,
  enrollQuality,
  faceEngineOf,
  faceKeyOf,
  faceServiceStatus,
  enrollCapture,
  insertConsent,
  lockFaceStaff,
  markCaptureUsed,
  ownPhoto,
  registerOaFaceV2Routes,
  saveFeatures,
  stopFaceEngine,
} from './face-v2';
import { notify } from './notifications';

const manage = guard('hr.attendance');
const EnrollInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 员工小程序旧版：3 张照片；人脸 2.0 起网页（与小程序新版）交一次动态录入的拍摄（captureId），二选一 */
  photoIds: z.array(z.number().int().positive()).length(FACE_PHOTO_COUNT, `要 ${FACE_PHOTO_COUNT} 张照片`).optional(),
  captureId: z.uuid().optional(),
  /** 人脸 2.0：在提交页上看过并勾选的同意书版本（网页）；不带的要先在「人脸录入」页同意过（员工小程序旧版记一条小程序的同意） */
  consentVersion: z.string().max(40).optional(),
});
/** 员工小程序 1.6.0 自己的同意勾选（src/utils/face.ts 的 FACE_CONSENT）：提交录入时记成这一版 */
const STAFFMP_CONSENT_VERSION = 'staffmp-1.6.0';
const reviewKey = {
  /** 操作编号（oa_face_review）：结果不确定的在页面上方查回、原样重提或确认作废 */
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  storeId: z.number().int().positive(),
};
const ReviewInput = z.discriminatedUnion('decision', [
  z.object({ ...reviewKey, decision: z.literal('approve'), note: z.string().trim().max(FACE_NOTE_MAX).optional() }),
  z.object({ ...reviewKey, decision: z.literal('reject'), note: z.string().trim().min(1, '退回要写原因').max(FACE_NOTE_MAX) }),
  z.object({ ...reviewKey, decision: z.literal('revoke'), note: z.string().trim().min(1, '停用要写原因').max(FACE_NOTE_MAX) }),
]);
/** 批量通过、批量退回（店主 2026-12-08）：退回同一个原因，员工在「人脸录入」看到、重新录入 */
const batchIds = z
  .array(z.number().int().positive())
  .min(1, '先勾选要审核的人脸录入')
  .max(FACE_BATCH_MAX, `一次最多 ${FACE_BATCH_MAX} 份`)
  .refine((ids) => new Set(ids).size === ids.length, '同一份录入选了两次');
const ReviewBatchInput = z.discriminatedUnion('decision', [
  z.object({ ...reviewKey, ids: batchIds, decision: z.literal('approve') }),
  z.object({ ...reviewKey, ids: batchIds, decision: z.literal('reject'), note: z.string().trim().min(1, '退回要写原因').max(FACE_NOTE_MAX) }),
]);
/** 列表：每页 FACE_PAGE 份，按提交时间倒序；before 是上一页最后一份的 id；q 按姓名、登录名找 */
const FACE_PAGE = 50;
const ListQuery = z.object({
  status: z.enum(['pending', 'approved']).default('pending'),
  q: z.string().trim().max(30).optional(),
  before: z.coerce.number().int().positive().optional(),
});
const idParam = z.object({ id: z.coerce.number().int().positive() });

const reviewedTitle = (decision: 'approve' | 'reject' | 'revoke') => (decision === 'approve' ? '人脸录入已通过' : decision === 'reject' ? '人脸录入被退回' : '人脸录入已停用');
const reviewedBody = (decision: 'approve' | 'reject' | 'revoke', note: string | undefined) => (decision === 'approve' ? '打卡要人脸的考勤组现在可以打卡了' : `原因：${note}；请重新录入`);

type Row = {
  id: number;
  staffId: number;
  staffName: string;
  status: FaceEnrollmentStatus;
  submittedAt: Date;
  reviewedAt: Date | null;
  reviewerName: string | null;
  reviewNote: string | null;
  v2: boolean;
  quality: FaceEnrollQuality | null;
};

async function load(db: Db, where: Fragment, limit = 200): Promise<FaceEnrollment[]> {
  const rows = await db<Row[]>`
    SELECT e.id, e.staff_id, s.display_name AS staff_name, e.status, e.submitted_at, e.reviewed_at, r.display_name AS reviewer_name, e.review_note, e.v2, e.quality
    FROM oa_face_enrollments e JOIN staff s ON s.id = e.staff_id LEFT JOIN staff r ON r.id = e.reviewed_by
    WHERE ${where} ORDER BY e.id DESC LIMIT ${limit}`;
  return Promise.all(
    rows.map(async (r) => ({
      id: Number(r.id),
      staffId: Number(r.staffId),
      staffName: r.staffName,
      status: r.status,
      submittedAt: new Date(r.submittedAt).toISOString(),
      reviewedAt: r.reviewedAt ? new Date(r.reviewedAt).toISOString() : null,
      reviewerName: r.reviewerName,
      reviewNote: r.reviewNote,
      photos: await attachmentsOf(db, { type: 'oa_face', id: Number(r.id) }),
      v2: r.v2,
      quality: r.quality,
    })),
  );
}

/** 本人的人脸状态：有已通过的就是 approved；否则看最近提交的那份 */
export async function myFace(db: Db, staffId: number): Promise<MyFace> {
  const [approved] = await load(db, db`e.staff_id = ${staffId} AND e.status = 'approved'`);
  const [latest] = await load(db, db`e.staff_id = ${staffId}`);
  const status: FaceStatus = approved ? 'approved' : latest?.status === 'pending' ? 'pending' : latest?.status === 'rejected' ? 'rejected' : 'none';
  return { status, approved: approved ?? null, latest: latest ?? null };
}

/** 录入照片挂上以后谁能看：本人（上传的人）、管考勤的（这家门店的员工） */
registerAttachmentRef('oa_face', async (db, actor, refId) => {
  if (!can(actor, 'hr.attendance')) return false;
  const [ok] = await db`SELECT 1 FROM oa_face_enrollments e JOIN staff s ON s.id = e.staff_id WHERE e.id = ${refId} AND ${storeEmployee(db)}`;
  return !!ok;
});

export function registerOaFaceRoutes(app: FastifyInstance, deps: Deps) {
  const { sql, config } = deps;
  // 人脸 2.0：同意、录入前单张核对、活体挑战、刷脸规则（face-v2.ts）；应用关闭时停掉模型进程
  registerOaFaceV2Routes(app, deps);
  app.addHook('onClose', async () => stopFaceEngine());
  app.get('/api/oa/face/status', { preHandler: manage }, async (): Promise<FaceServiceStatus> => faceServiceStatus(sql, config));

  app.get('/api/oa/face/me', { preHandler: guard() }, async (req): Promise<MyFace> => myFace(sql, req.actor.id));

  app.post('/api/oa/face/enroll', { preHandler: guard() }, async (req): Promise<FaceEnrollSaved> => {
    const input = parse(EnrollInput, req.body);
    const me = req.actor.id;
    if (!input.photoIds === !input.captureId) throw unprocessable('FACE_PHOTOS', '人脸录入要按提示拍一遍（或交 3 张照片），二选一');
    if (input.photoIds && new Set(input.photoIds).size !== input.photoIds.length) throw unprocessable('FACE_PHOTOS', '三张照片不能是同一张');
    if (input.consentVersion !== undefined && input.consentVersion !== FACE_CONSENT_VERSION) throw unprocessable('FACE_CONSENT_STALE', '同意书的内容更新了：请刷新页面看过新的再提交');
    const channel = req.staffmpToken ? 'staffmp' : 'web';
    const hash = hashRequest(input.captureId ? { captureId: input.captureId, staffId: me } : { photoIds: input.photoIds, staffId: me });
    // 事务外（不在事务里等模型）：量三张的质量、算特征；原样重提不再量
    const [prior] = await sql`SELECT 1 FROM idempotency_keys WHERE key = ${input.clientKey}`;
    let analyzed: Awaited<ReturnType<typeof enrollQuality>> = null;
    if (!prior) {
      // 先看有没有在等审核的（事务里再核对一次），免得白量三张
      const [waiting] = await sql`SELECT 1 FROM oa_face_enrollments WHERE staff_id = ${me} AND status = 'pending'`;
      if (waiting) throw conflict('FACE_PENDING', '已经有一份在等人事审核，审核完再提交');
      if (channel === 'web' && input.consentVersion === undefined && !(await consentState(sql, me)).agreed) {
        throw unprocessable('FACE_CONSENT_REQUIRED', '录入人脸前要先看过并同意《人脸信息处理说明》');
      }
      const engine = faceEngineOf(config);
      if (engine) {
        const photos = [];
        const ids = input.photoIds ?? (await enrollCapture(sql, me, input.captureId!, false));
        for (const id of ids) photos.push(await ownPhoto(sql, config, me, id));
        analyzed = await enrollQuality(engine, photos);
        const problem = analyzed && enrollProblem(analyzed.quality);
        if (problem) throw unprocessable('FACE_QUALITY', problem);
      }
    }
    const key = faceKeyOf(config);
    const out = await sql.begin(async (tx): Promise<{ id: number; replayed: boolean }> => {
      await lockOpKey(tx, input.clientKey);
      const [seen] = await tx<{ opType: string; requestHash: string; refId: number; staffId: number }[]>`
        SELECT op_type, request_hash, ref_id, staff_id FROM idempotency_keys WHERE key = ${input.clientKey}`;
      if (seen) {
        if (Number(seen.staffId) !== me) throw forbidden('这份人脸录入是别人提交的');
        if (seen.opType !== 'oa_face_enroll' || seen.requestHash !== hash) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次操作，请刷新页面后重新提交');
        return { id: Number(seen.refId), replayed: true };
      }
      await assertNotFenced(tx, input.clientKey, 'oa_face_enroll', erpOpAbandoned);
      await lockFaceStaff(tx, me);
      // 动态录入：锁住那次拍摄，核对没用过、拍好了，取它挑出的三帧
      const photoIds = input.photoIds ?? (await enrollCapture(tx, me, input.captureId!, true));
      const [pending] = await tx`SELECT 1 FROM oa_face_enrollments WHERE staff_id = ${me} AND status = 'pending'`;
      if (pending) throw conflict('FACE_PENDING', '已经有一份在等人事审核，审核完再提交');
      const photos = await tx<{ mime: string }[]>`SELECT mime FROM oa_attachments WHERE id IN ${tx(photoIds)}`;
      if (photos.length !== photoIds.length || photos.some((p) => !p.mime.startsWith('image/'))) throw unprocessable('ATTACHMENT_INVALID', '人脸录入要 3 张照片（图片）');
      // 同意：这次勾选的记一条；之前同意过当前版本的用那一条；员工小程序旧版记一条小程序的同意
      const consent = await consentState(tx, me);
      let consentId: number;
      if (consent.agreed) {
        const [c] = await tx<{ id: number }[]>`SELECT id FROM oa_face_consents WHERE staff_id = ${me} ORDER BY id DESC LIMIT 1`;
        consentId = Number(c!.id);
      } else if (input.consentVersion === FACE_CONSENT_VERSION || channel === 'staffmp') {
        const version = input.consentVersion ?? STAFFMP_CONSENT_VERSION;
        consentId = await insertConsent(tx, { staffId: me, kind: 'agree', version, channel, ip: req.ip });
      } else {
        throw unprocessable('FACE_CONSENT_REQUIRED', '录入人脸前要先看过并同意《人脸信息处理说明》');
      }
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO oa_face_enrollments (staff_id, v2, quality, consent_id)
        VALUES (${me}, true, ${analyzed ? tx.json(analyzed.quality as never) : null}, ${consentId}) RETURNING id`;
      const id = Number(row!.id);
      await bindAttachments(tx, photoIds, req.actor, { type: 'oa_face', id });
      if (input.captureId) await markCaptureUsed(tx, input.captureId, id);
      if (analyzed && key) await saveFeatures(tx, key, { enrollmentId: id, staffId: me, features: analyzed.features });
      await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${input.clientKey}, 'oa_face_enroll', ${hash}, ${id}, ${me})`;
      return { id, replayed: false };
    });
    const [enrollment] = await load(sql, sql`e.id = ${out.id}`);
    return { enrollment: enrollment!, replayed: out.replayed };
  });

  // 后台「人脸审核」：待审核 / 已通过（这家门店的员工）
  app.get('/api/oa/face/enrollments', { preHandler: manage }, async (req): Promise<FaceEnrollmentPage> => {
    const q = parse(ListQuery, req.query ?? {});
    const like = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const items = await load(
      sql,
      sql`e.status = ${q.status} AND ${storeEmployee(sql)}
          ${like ? sql`AND (s.display_name ILIKE ${like} OR s.username ILIKE ${like})` : sql``}
          ${q.before ? sql`AND e.id < ${q.before}` : sql``}`,
      FACE_PAGE + 1,
    );
    const more = items.length > FACE_PAGE;
    const page = items.slice(0, FACE_PAGE);
    return { items: page, nextBefore: more ? page[page.length - 1]!.id : null };
  });

  app.post('/api/oa/face/enrollments/:id/review', { preHandler: manage }, async (req): Promise<FaceReviewSaved> => {
    const { id } = parse(idParam, req.params);
    const input = parse(ReviewInput, req.body);
    if (input.storeId !== currentStoreId()) throw conflict('STORE_SWITCHED', '这次审核是在别的门店的页面上做的：请换回那家门店再查回或重新提交');
    // 摘要带上门店（#332 oa-face-review-batch-hash-omits-store-id，单份审核同类）：同一个编号换一家店的请求不算原样重提；
    // 这次修之前记下的（不带门店）照旧认得出
    const legacyHash = hashRequest({ id, decision: input.decision, note: input.note ?? null });
    const hash = hashRequest({ id, decision: input.decision, note: input.note ?? null, storeId: input.storeId });
    const replayed = await sql.begin(async (tx): Promise<boolean> => {
      await lockOpKey(tx, input.clientKey);
      const [seen] = await tx<{ opType: string; requestHash: string; refId: number }[]>`SELECT op_type, request_hash, ref_id FROM idempotency_keys WHERE key = ${input.clientKey}`;
      if (seen) {
        if (seen.opType !== 'oa_face_review' || (seen.requestHash !== hash && seen.requestHash !== legacyHash))
          throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次操作，请刷新页面后重新审核');
        return true;
      }
      await assertNotFenced(tx, input.clientKey, 'oa_face_review', erpOpAbandoned);
      await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${input.clientKey}, 'oa_face_review', ${hash}, ${id}, ${req.actor.id})`;
      const [e] = await tx<{ staffId: number; status: FaceEnrollmentStatus }[]>`
        SELECT e.staff_id, e.status FROM oa_face_enrollments e JOIN staff s ON s.id = e.staff_id WHERE e.id = ${id} AND ${storeEmployee(tx)} FOR UPDATE OF e`;
      if (!e) throw notFound('人脸录入不存在');
      const want: FaceEnrollmentStatus = input.decision === 'approve' ? 'approved' : input.decision === 'reject' ? 'rejected' : 'revoked';
      if (e.status === want) return false; // 已经是这个结果（别人刚做了同样的决定）
      const from: FaceEnrollmentStatus = input.decision === 'revoke' ? 'approved' : 'pending';
      if (e.status !== from) throw conflict('FACE_REVIEWED', '这份人脸录入已经被处理过了，请刷新');
      const staffId = Number(e.staffId);
      if (input.decision === 'approve') {
        // 同一人只留一份已通过的：旧的记 replaced
        await tx`UPDATE oa_face_enrollments SET status = 'replaced', reviewed_by = ${req.actor.id}, reviewed_at = now() WHERE staff_id = ${staffId} AND status = 'approved'`;
      }
      if (input.decision === 'revoke') {
        await tx`UPDATE oa_face_enrollments SET status = 'revoked', reviewed_by = ${req.actor.id}, reviewed_at = now(), review_note = ${input.note} WHERE id = ${id}`;
      } else {
        await tx`UPDATE oa_face_enrollments SET status = ${want}, reviewed_by = ${req.actor.id}, reviewed_at = now(), review_note = ${input.note ?? null} WHERE id = ${id}`;
      }
      const title = reviewedTitle(input.decision);
      await notify(tx, [staffId], {
        kind: 'system',
        title,
        body: reviewedBody(input.decision, input.note),
        link: '/oa/face',
        ref: { type: 'oa_face', id: staffId },
      });
      await writeAudit(tx, {
        staffId: req.actor.id,
        action: 'oa_face_reviewed',
        targetType: 'staff',
        targetId: staffId,
        detail: { enrollmentId: id, decision: input.decision, note: input.note ?? null, summary: `${title}${input.note ? `（${input.note}）` : ''}` },
        ip: req.ip,
      });
      return false;
    });
    const [row] = await load(sql, sql`e.id = ${id}`);
    return { enrollment: row!, replayed };
  });

  // 批量通过、批量退回（店主 2026-12-08）：勾选的几份一次提交、一个操作编号；只动还在待审核的，别的跳过并写明
  app.post('/api/oa/face/enrollments/review-batch', { preHandler: manage }, async (req): Promise<FaceReviewBatchSaved> => {
    const input = parse(ReviewBatchInput, req.body);
    if (input.storeId !== currentStoreId()) throw conflict('STORE_SWITCHED', '这次审核是在别的门店的页面上做的：请换回那家门店再查回或重新提交');
    const ids = [...input.ids].sort((x, y) => x - y);
    const note = input.decision === 'reject' ? input.note : undefined;
    // 摘要带上门店（#332 oa-face-review-batch-hash-omits-store-id）：同一个编号换一家店的请求不算原样重提；这次修之前记下的（不带门店）照旧认得出
    const legacyHash = hashRequest({ ids, decision: input.decision, note: note ?? null });
    const hash = hashRequest({ ids, decision: input.decision, note: note ?? null, storeId: input.storeId });
    const want: FaceEnrollmentStatus = input.decision === 'approve' ? 'approved' : 'rejected';
    return sql.begin(async (tx): Promise<FaceReviewBatchSaved> => {
      await lockOpKey(tx, input.clientKey);
      const [seen] = await tx<{ opType: string; requestHash: string; refId: number }[]>`SELECT op_type, request_hash, ref_id FROM idempotency_keys WHERE key = ${input.clientKey}`;
      if (seen) {
        if (seen.opType !== 'oa_face_review_batch' || (seen.requestHash !== hash && seen.requestHash !== legacyHash))
          throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次操作，请刷新页面后重新审核');
        return { done: Number(seen.refId), reviewed: [], skipped: [], replayed: true };
      }
      await assertNotFenced(tx, input.clientKey, 'oa_face_review_batch', erpOpAbandoned);
      // 选中的录入行按 id 升序锁住（两个批量、单份审核碰到同一批行时先后一致）
      const rows = await tx<{ id: number; staffId: number; status: FaceEnrollmentStatus; staffName: string }[]>`
        SELECT e.id, e.staff_id, e.status, s.display_name AS staff_name
        FROM oa_face_enrollments e JOIN staff s ON s.id = e.staff_id
        WHERE e.id IN ${tx(ids)} AND ${storeEmployee(tx)}
        ORDER BY e.id FOR UPDATE OF e`;
      const byId = new Map(rows.map((r) => [Number(r.id), r]));
      const reviewed: FaceReviewBatchSaved['reviewed'] = [];
      const skipped: FaceReviewBatchSaved['skipped'] = [];
      const title = reviewedTitle(input.decision);
      for (const id of ids) {
        const e = byId.get(id);
        if (!e) {
          skipped.push({ id, staffName: null, reason: '不在这家门店或不存在' });
          continue;
        }
        if (e.status !== 'pending') {
          skipped.push({ id, staffName: e.staffName, reason: e.status === want ? '已经是这个结果' : '已经被处理过了' });
          continue;
        }
        const staffId = Number(e.staffId);
        if (input.decision === 'approve') {
          // 同一人只留一份已通过的：旧的记 replaced
          await tx`UPDATE oa_face_enrollments SET status = 'replaced', reviewed_by = ${req.actor.id}, reviewed_at = now() WHERE staff_id = ${staffId} AND status = 'approved'`;
        }
        await tx`UPDATE oa_face_enrollments SET status = ${want}, reviewed_by = ${req.actor.id}, reviewed_at = now(), review_note = ${note ?? null} WHERE id = ${id}`;
        await notify(tx, [staffId], { kind: 'system', title, body: reviewedBody(input.decision, note), link: '/oa/face', ref: { type: 'oa_face', id: staffId } });
        await writeAudit(tx, {
          staffId: req.actor.id,
          action: 'oa_face_reviewed',
          targetType: 'staff',
          targetId: staffId,
          detail: { enrollmentId: id, decision: input.decision, note: note ?? null, batch: true, summary: `${title}（批量${note ? `：${note}` : ''}）` },
          ip: req.ip,
        });
        reviewed.push({ id, staffName: e.staffName });
      }
      await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${input.clientKey}, 'oa_face_review_batch', ${hash}, ${reviewed.length}, ${req.actor.id})`;
      return { done: reviewed.length, reviewed, skipped, replayed: false };
    });
  });
}
