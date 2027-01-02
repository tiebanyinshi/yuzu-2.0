// 人脸 2.0（8.3.85，店主 2026-12-05 选方案 B：自己服务器跑开源模型，docs/FACE_V2.md）：
//   · 模型：face/engine.ts 的子进程，用到才加载、闲置停掉；模拟模式（开发、测试）不起子进程。没配 FACE_DATA_KEY 的正式、试用环境不算特征，
//     刷脸照常打卡、记「人脸待人工核对」（FV7）。
//   · 同意（FV6）：录入前单独同意（只追加，记版本与文字摘要）；不同意、撤回的打卡改用定位 + 自拍、记待人工核对；撤回马上停用录入、删特征与录入照片。
//   · 录入：三张照片在事务外量质量（一张脸、够大、清楚、亮度、角度）、算特征、核对三张像同一个人；特征加密存 oa_face_features。
//   · 打卡：先领一个动作活体挑战（随机转头），交几帧画面，服务端判定活体与比对（事务外）；打卡事务里锁挑战行、记上用在哪条打卡。
//     试运行（FV8，经营设置 oa_face_rules 的 enforce = false）期间对不上、活体没过照常打卡、记下来；改成拦以后拒绝。
//     同一天连续 3 次没过提醒管考勤的人（FV9）。
//   · 保留（FV4、FV5）：录入照片审核通过 30 天后删、只留特征；退回、停用、换新、撤回的 30 天后连特征一起删；
//     离职（账号停用）当天停用录入；打卡留的那一帧 90 天后删。每小时的自动任务做（runFaceRetention）。
// 加锁（docs/LOCKING.md「人脸录入与审核」）：同意、录入都先拿员工的人脸咨询锁 oa_face:<员工>；打卡 = 操作编号 → 员工的考勤锁 → 挑战行 FOR UPDATE。

import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  DEFAULT_FACE_RULES,
  FACE_CONSENT_TEXT,
  FACE_CONSENT_VERSION,
  FACE_THRESHOLD_MAX,
  FACE_THRESHOLD_MIN,
  LIVENESS_CAPTURE,
  type FaceChallenge,
  type FaceChallengeResult,
  type FaceCheckResult,
  type FaceConsentKind,
  type FaceConsentState,
  type FaceEnrollQuality,
  type FaceLiveness,
  type FacePhotoQuality,
  type FaceRules,
} from '@shared/oa-face';
import type { FaceResult, FaceServiceStatus } from '@shared/oa';
import type { AppConfig } from '../../config';
import type { Db, Sql, TransactionSource, Tx } from '../../db';
import { guard } from '../../auth/guard';
import { permissionHolders } from '../../auth/holders';
import { writeAudit } from '../../lib/audit';
import type { Deps } from '../../lib/context';
import { storeTimeZone } from '../../lib/dates';
import { AppError, notFound, unprocessable } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { parse } from '../../lib/validate';
import { decryptFeature, encryptFeature, faceKeyOf, type FaceKey } from '../../face/crypto';
import { createLocalEngine, createMockEngine, type FaceEngine, type MeasureResult } from '../../face/engine';
import { blobOffloadMode, cleanupQuarantinedAfterCommit, placeBufferBlob, readBlobBuffer, registerBlobObject, withBlobGcSharedLock } from '../blobs';
import { frontFaces } from '@shared/face-detect';
import {
  cosine,
  judgeLiveness,
  LIVENESS_FAILURE_LABELS,
  QUALITY,
  QUALITY_ISSUE_LABELS,
  qualityIssues,
  randomActions,
  type FaceMeasure,
  type FaceTurn,
  type LivenessFrame,
  type LivenessVerdict,
} from '../../face/math';
import { notify } from './notifications';
import { settingRow } from '../../lib/store-settings';

/** 记在特征上的模型名（换模型时旧特征要重算，按它认） */
export const FACE_MODEL = 'yunet-2023mar+sface-2021dec-int8';
const RULES_KEY = 'oa_face_rules';
/** 一人一天最多领多少个活体挑战（防刷） */
const CHALLENGE_DAY_MAX = 40;
/** 挑战多久内要交帧、交完多久内要打卡 */
const CHALLENGE_TTL_SECONDS = 90;
const ENROLL_TTL_SECONDS = 180;
const CHALLENGE_USE_SECONDS = 300;
/** 动态录入拍完多久内要提交 */
const ENROLL_USE_SECONDS = 600;
/** 同一天连续几次没过提醒人事（FV9） */
const FAIL_NOTIFY_AFTER = 3;

// ───────── 模型进程 ─────────

let mockEngine: FaceEngine | null = null;
let localEngine: FaceEngine | null = null;

/** 这台服务器用哪个模型进程：模拟模式用模拟；有特征密钥的用本机模型；都没有为 null（不可用，记待人工核对） */
export function faceEngineOf(config: Pick<AppConfig, 'integrations' | 'faceDataKey' | 'faceEngineIdleMinutes'>): FaceEngine | null {
  if (config.integrations.mock) return (mockEngine ??= createMockEngine());
  if (!faceKeyOf(config)) return null;
  return (localEngine ??= createLocalEngine({ idleMinutes: config.faceEngineIdleMinutes }));
}

export { faceKeyOf };

/** 应用关闭时停掉模型进程 */
export async function stopFaceEngine(): Promise<void> {
  await localEngine?.stop();
  localEngine = null;
}

// ───────── 规则 ─────────

const RulesInput = z.object({
  enforce: z.boolean(),
  threshold: z.number().min(FACE_THRESHOLD_MIN).max(FACE_THRESHOLD_MAX),
});

export async function loadFaceRules(db: Db): Promise<FaceRules> {
  const row = await settingRow<unknown>(db, RULES_KEY);
  const parsed = RulesInput.safeParse(row?.value);
  return parsed.success ? parsed.data : DEFAULT_FACE_RULES;
}

// ───────── 同意 ─────────

const consentSha = (version: string) =>
  createHash('sha256')
    .update(version === FACE_CONSENT_VERSION ? FACE_CONSENT_TEXT : `staffmp:${version}`)
    .digest('hex');

export async function consentState(db: Db, staffId: number): Promise<FaceConsentState> {
  const [row] = await db<{ kind: FaceConsentKind; version: string; createdAt: Date }[]>`
    SELECT kind, version, created_at FROM oa_face_consents WHERE staff_id = ${staffId} ORDER BY id DESC LIMIT 1`;
  return {
    version: FACE_CONSENT_VERSION,
    text: FACE_CONSENT_TEXT,
    latest: row ? { kind: row.kind, version: row.version, at: new Date(row.createdAt).toISOString() } : null,
    agreed: row?.kind === 'agree' && row.version === FACE_CONSENT_VERSION,
    optedOut: row?.kind === 'decline' || row?.kind === 'revoke',
  };
}

/** 员工的人脸咨询锁：同意、撤回、提交录入串行 */
export async function lockFaceStaff(tx: Tx, staffId: number): Promise<void> {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`oa_face:${staffId}`}, 0))`;
}

/** 记一条同意（在调用方的事务里、已拿员工的人脸锁）；返回编号 */
export async function insertConsent(tx: Tx, e: { staffId: number; kind: FaceConsentKind; version: string; channel: 'web' | 'staffmp'; ip: string | null }): Promise<number> {
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO oa_face_consents (staff_id, kind, version, text_sha256, channel, ip)
    VALUES (${e.staffId}, ${e.kind}, ${e.version}, ${consentSha(e.version)}, ${e.channel}, ${e.ip}) RETURNING id`;
  return Number(row!.id);
}

/** 停用一个人的录入、删掉特征与录入照片（撤回同意、离职 30 天后都用；在调用方的事务里） */
async function wipeFace(tx: Tx, staffId: number, note: string): Promise<void> {
  await tx`UPDATE oa_face_enrollments SET status = 'revoked', reviewed_at = now(), review_note = ${note} WHERE staff_id = ${staffId} AND status = 'approved'`;
  await tx`UPDATE oa_face_enrollments SET status = 'rejected', reviewed_at = now(), review_note = ${note} WHERE staff_id = ${staffId} AND status = 'pending'`;
  await tx`DELETE FROM oa_face_features WHERE staff_id = ${staffId}`;
  await tx`DELETE FROM oa_attachments WHERE ref_type = 'oa_face' AND ref_id IN (SELECT id FROM oa_face_enrollments WHERE staff_id = ${staffId})`;
}

// ───────── 量照片 ─────────

type PhotoRow = {
  id: number;
  fileName: string;
  mime: string;
  sizeBytes: number;
  storage: 'db' | 'external';
  data: Buffer | null;
  objectKey: string | null;
  uploadedBy: number;
  refType: string | null;
};
/** 附件的行（库内、库外都能读：8.3.79 起 OA 附件可以存到库外，readBlobBuffer 按 storage 读） */
const PHOTO_COLS = (db: Db) =>
  db`a.id, a.file_name, a.mime, a.size_bytes, a.storage, a.data, o.key AS object_key, a.uploaded_by, a.ref_type FROM oa_attachments a LEFT JOIN blob_objects o ON o.id = a.object_id`;
const photoBytes = (db: Db, config: AppConfig, p: PhotoRow, staffId: number, via: string) =>
  readBlobBuffer(db, config, { storage: p.storage, data: p.data, objectKey: p.objectKey, sizeBytes: Number(p.sizeBytes) }, { staffId, via });

/** 读一张自己刚传、还没挂到单据上的照片（读不出来——库外存储不可用——当服务不可用：由调用方记待人工核对） */
export async function ownPhoto(db: Db, config: AppConfig, staffId: number, id: number): Promise<{ fileName: string; data: Buffer }> {
  const [p] = await db<PhotoRow[]>`SELECT ${PHOTO_COLS(db)} WHERE a.id = ${id}`;
  if (!p || Number(p.uploadedBy) !== staffId || p.refType !== null || !p.mime.startsWith('image/')) {
    throw unprocessable('ATTACHMENT_INVALID', '照片没有传上，或已经用过了：请重拍一张');
  }
  return { fileName: p.fileName, data: await photoBytes(db, config, p, staffId, 'oa.face_photo') };
}

/** 照片不对（不是自己的、用过了）照旧拒绝；读不出来（库外存储不可用）回 null，当服务不可用 */
const rethrowInvalid = (e: unknown): null => {
  if (e instanceof AppError && e.code === 'ATTACHMENT_INVALID') throw e;
  return null;
};

/** 录入时过滤远景背景路人的脸宽比例：宽不到主脸该比例的当背景路人，不算多人 */
const ENROLL_FRONT_FACE_RATIO = 0.75;

/** 录入的第几张要什么角度：0 正面，1、2 稍侧（一左一右，方向在 enrollQuality / judgeEnroll 里核对） */
const slotPose = (slot: number) => (slot === 0 ? 'front' : 'turn') as 'front' | 'turn';

export function photoQuality(m: FaceMeasure, slot: number, opts: { frontFaceRatio?: number } = {}): FacePhotoQuality {
  const issues = qualityIssues(m, slotPose(slot), opts);
  return {
    slot,
    ok: issues.length === 0,
    issues: issues.map((i) => {
      if (i === 'pose') return slot === 0 ? '请正对镜头' : '头稍微侧一点（不要转太多）';
      if (i === 'low_score' && slot !== 0) return '侧脸不够清楚，转头慢一点';
      return QUALITY_ISSUE_LABELS[i];
    }),
    sharpness: m.main ? Math.round(m.main.sharpness) : null,
    brightness: m.main ? Math.round(m.main.brightness) : null,
    turn: m.main ? Math.round(m.main.pose.u * 1000) / 1000 : null,
  };
}

/** 三张录入照片的质量、两两相似度；有一张量不了（服务不可用）返回 null，照样能提交、由人事看 */
export async function enrollQuality(engine: FaceEngine, photos: { fileName: string; data: Buffer }[]): Promise<{ quality: FaceEnrollQuality; features: number[][] } | null> {
  const measures: FaceMeasure[] = [];
  for (const p of photos) {
    const r = await engine.measure(p.data, { feature: true, hint: p.fileName });
    if (!r.ok) {
      if (r.reason === 'unavailable') return null;
      throw unprocessable('FACE_PHOTO_UNREADABLE', '有一张照片读不出来：请用摄像头重拍');
    }
    measures.push(r.measure);
  }
  const quality = measures.map((m, i) => photoQuality(m, i, { frontFaceRatio: ENROLL_FRONT_FACE_RATIO }));
  // 两张侧脸要一左一右
  const t1 = measures[1]?.main?.pose.u ?? 0;
  const t2 = measures[2]?.main?.pose.u ?? 0;
  if (quality[1]!.ok && quality[2]!.ok && Math.sign(t1) === Math.sign(t2)) quality[2] = { ...quality[2]!, ok: false, issues: ['两张侧脸要一左一右'] };
  const features = measures.map((m) => m.feature ?? []);
  let minPair: number | null = null;
  for (let i = 0; i < features.length; i++) {
    for (let j = i + 1; j < features.length; j++) {
      if (!features[i]!.length || !features[j]!.length) continue;
      const s = cosine(features[i]!, features[j]!);
      minPair = minPair === null ? s : Math.min(minPair, s);
    }
  }
  return { quality: { photos: quality, minPairSimilarity: minPair === null ? null : Math.round(minPair * 1000) / 1000, model: FACE_MODEL }, features };
}

/** 质量不合格的提交理由（没有就是 null） */
export function enrollProblem(q: FaceEnrollQuality): string | null {
  const bad = q.photos.filter((p) => !p.ok).map((p) => `第 ${p.slot + 1} 张：${p.issues.join('、')}`);
  if (bad.length) return `照片不合格，请重拍：${bad.join('；')}`;
  if (q.minPairSimilarity !== null && q.minPairSimilarity < QUALITY.sameEnrollMin) return '三张照片不像同一个人：请本人重新拍';
  return null;
}

/** 写入一份录入的特征（在提交录入的事务里） */
export async function saveFeatures(tx: Tx, key: FaceKey, e: { enrollmentId: number; staffId: number; features: number[][] }): Promise<void> {
  for (const [i, f] of e.features.entries()) {
    if (!f.length) continue;
    const enc = encryptFeature(key, f);
    await tx`
      INSERT INTO oa_face_features (enrollment_id, staff_id, photo_no, model, key_id, iv, tag, ciphertext)
      VALUES (${e.enrollmentId}, ${e.staffId}, ${i}, ${FACE_MODEL}, ${enc.keyId}, ${enc.iv}, ${enc.tag}, ${enc.ciphertext})
      ON CONFLICT (enrollment_id, photo_no) DO NOTHING`;
  }
}

/** 一份录入的照片（库内、库外都能读；照片按保留期删了就是空数组） */
export async function enrollmentPhotos(db: Db, config: AppConfig, enrollmentId: number, staffId: number): Promise<{ fileName: string; mime: string; data: Buffer }[]> {
  const rows = await db<PhotoRow[]>`SELECT ${PHOTO_COLS(db)} WHERE a.ref_type = 'oa_face' AND a.ref_id = ${enrollmentId} ORDER BY a.id`;
  const out: { fileName: string; mime: string; data: Buffer }[] = [];
  for (const r of rows) out.push({ fileName: r.fileName, mime: r.mime, data: await photoBytes(db, config, r, staffId, 'oa.face_enrolled') });
  return out;
}

/**
 * 本人已通过的录入的特征（打卡比对用）：没有已通过的为 'none'；旧流程录的（v2 = false）为 'legacy'（只能人工核对）；
 * 新流程录的但还没算特征（录入时服务不可用）的，照片还在就现在补算、存上
 */
export async function enrolledFeatures(db: Sql, config: AppConfig, staffId: number): Promise<{ kind: 'none' } | { kind: 'legacy' } | { kind: 'ok'; features: number[][] } | { kind: 'unavailable' }> {
  const [e] = await db<{ id: number; v2: boolean }[]>`SELECT id, v2 FROM oa_face_enrollments WHERE staff_id = ${staffId} AND status = 'approved'`;
  if (!e) return { kind: 'none' };
  if (!e.v2) return { kind: 'legacy' };
  const engine = faceEngineOf(config);
  const key = faceKeyOf(config);
  if (!key || !engine) return { kind: 'unavailable' };
  const rows = await db<{ keyId: string; model: string; iv: Buffer; tag: Buffer; ciphertext: Buffer }[]>`
    SELECT key_id, model, iv, tag, ciphertext FROM oa_face_features WHERE enrollment_id = ${e.id} ORDER BY photo_no`;
  const usable = rows.filter((r) => r.keyId === key.id && r.model === FACE_MODEL);
  if (usable.length) return { kind: 'ok', features: usable.map((r) => decryptFeature(key, r)) };
  // 补算（照片还在）
  const photos = await enrollmentPhotos(db, config, Number(e.id), staffId).catch(() => null);
  if (!photos?.length) return { kind: 'unavailable' };
  const all: number[][] = [];
  for (const p of photos) {
    const r = await engine.measure(p.data, { feature: true, hint: p.fileName });
    if (!r.ok && r.reason === 'unavailable') return { kind: 'unavailable' };
    all.push(r.ok && r.measure.faces.length === 1 && r.measure.feature ? r.measure.feature : []);
  }
  const features = all.filter((f) => f.length);
  if (!features.length) return { kind: 'unavailable' };
  // 落库：模型在事务外算好；事务里先拿与撤回同意、提交录入共用的人脸锁，再核对录入还是已通过、同意没撤回
  // （Codex 审查 54c65f6：算的时候员工撤回了同意，不能把特征写回去）
  const saved = await db.begin(async (tx) => {
    await lockFaceStaff(tx, staffId);
    const [still] = await tx`SELECT 1 FROM oa_face_enrollments WHERE id = ${e.id} AND staff_id = ${staffId} AND status = 'approved'`;
    if (!still || (await consentState(tx, staffId)).optedOut) return false;
    await tx`DELETE FROM oa_face_features WHERE enrollment_id = ${e.id}`;
    await saveFeatures(tx, key, { enrollmentId: Number(e.id), staffId, features: all });
    return true;
  });
  if (!saved) return { kind: 'none' };
  return { kind: 'ok', features };
}

const bestScore = (feature: number[] | undefined, enrolled: number[][]) => (feature ? Math.max(...enrolled.map((f) => cosine(feature, f))) : 0);

/** 单张自拍的比对（员工小程序旧版没有活体时）：返回结果与分数；不可用记待人工核对 */
export async function judgeSelfie(sql: Sql, config: AppConfig, staffId: number, imageId: number): Promise<{ result: FaceResult; score: number | null; detail: Record<string, unknown> }> {
  const engine = faceEngineOf(config);
  const probe = await ownPhoto(sql, config, staffId, imageId).catch(rethrowInvalid);
  if (!probe) return { result: 'pending', score: null, detail: { reason: 'photo_unreadable' } };
  const enrolled = await enrolledFeatures(sql, config, staffId);
  if (enrolled.kind !== 'ok' || !engine) return { result: 'pending', score: null, detail: { reason: enrolled.kind } };
  const m = await engine.measure(probe.data, { feature: true, hint: probe.fileName });
  if (!m.ok) return { result: 'pending', score: null, detail: { reason: m.reason } };
  const rules = await loadFaceRules(sql);
  const score = bestScore(m.measure.feature, enrolled.features);
  const faces = m.measure.faces.length;
  const matched = faces === 1 && score >= rules.threshold;
  // 一张自拍没有活体（可能是拿照片拍的）：规则在拦时对上了也只记待人工核对，不算自动通过
  const result: FaceResult = !matched ? 'mismatch' : rules.enforce ? 'pending' : 'pass';
  return { result, score: round3(score), detail: { faces, threshold: rules.threshold, noLiveness: true } };
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

// ───────── 活体挑战 ─────────

const FrameInput = z.object({
  step: z.union([z.enum(['start', 'end']), z.number().int().min(0).max(3)]),
  data: z
    .string()
    .min(8)
    .max(Math.ceil((LIVENESS_CAPTURE.maxFrameBytes * 4) / 3) + 8),
});
const FramesInput = z.object({
  frames: z.array(FrameInput).min(2).max(16),
  /** 客户端设备与采集方式摘要（不含敏感信息，仅用于排查特定机型录入失败原因） */
  device: z.string().trim().max(120).optional(),
  captureMode: z.enum(['vk', 'timer', 'web']).optional(),
});
const ChallengeInput = z.object({ purpose: z.enum(['punch', 'enroll']).default('punch') });
const ConsentInput = z.object({ kind: z.enum(['agree', 'decline', 'revoke']), version: z.string().max(40) });
const CheckInput = z.object({ imageId: z.number().int().positive(), slot: z.number().int().min(0).max(2) });
const idParam = z.object({ id: z.uuid() });

type ChallengeRow = {
  id: string;
  staffId: number;
  purpose: 'punch' | 'enroll';
  actions: ('left' | 'right')[];
  expiresAt: Date;
  analyzedAt: Date | null;
  faceResult: 'pass' | 'pending' | 'mismatch' | null;
  faceLiveness: FaceLiveness | null;
  faceScore: number | null;
  detail: Record<string, unknown> | null;
  usedAt: Date | null;
};
const CHALLENGE_COLS = (db: Db) => db`id, staff_id, purpose, actions, expires_at, analyzed_at, face_result, face_liveness, face_score, detail, used_at`;

function challengeResult(c: ChallengeRow, rules: FaceRules): FaceChallengeResult {
  const faceResult = c.faceResult ?? 'pending';
  const liveness = c.faceLiveness ?? 'none';
  const problem = typeof c.detail?.problem === 'string' ? c.detail.problem : null;
  if (c.purpose === 'enroll') {
    // 动态录入：没过就重来（不分试运行与拦）；服务不可用时照样能交，由人事看
    const blocked = faceResult === 'mismatch' || liveness === 'fail';
    const message = blocked ? `${problem ?? '没录好'}：请按提示重来` : faceResult === 'pending' ? '人脸核对服务暂时不可用：可以先提交，由人事看照片审核' : '录好了，可以提交审核';
    return { id: c.id, faceResult, liveness, blocked, message };
  }
  const blocked = rules.enforce && faceResult === 'mismatch';
  const why = problem ?? '人脸对不上';
  const message =
    faceResult === 'pass' ? '人脸核对通过' : blocked ? `${why}：请正对镜头、光线充足时重刷` : faceResult === 'pending' ? '人脸先记「待人工核对」，可以打卡' : `${why}；试运行期间照常打卡，人事会核对`;
  return { id: c.id, faceResult, liveness, blocked, message };
}

/** keep：要留给人事看的画面（JPEG；横着存的已经转正） */
type Verdict = { faceResult: 'pass' | 'pending' | 'mismatch'; liveness: FaceLiveness; score: number | null; detail: Record<string, unknown>; keep: Buffer[] };
type ShotFrame = { step: 'start' | 'end' | number; data: Buffer };

/**
 * 每帧量一遍（开头、结尾两帧算特征）；服务不可用、读不出来的写明。
 * uprightTry：员工小程序交来的画面横着存时转正再认（docs/FACE_V2.md 第 10.7 节）。同一次拍摄的画面朝向一样：
 * 第一张认出脸的定下方向，后面的照它，不再一张张重新认。网页自己把画面画成正的，不用转
 */
async function measureFrames(engine: FaceEngine, frames: ShotFrame[], uprightTry: boolean): Promise<LivenessFrame[] | 'unavailable' | 'unreadable'> {
  const measured: LivenessFrame[] = [];
  let turn: 'auto' | FaceTurn | undefined = uprightTry ? 'auto' : undefined;
  for (const f of frames) {
    const r: MeasureResult = await engine.measure(f.data, { feature: f.step === 'start' || f.step === 'end', turn });
    if (!r.ok) return r.reason === 'unavailable' ? 'unavailable' : 'unreadable';
    if (turn === 'auto' && r.measure.faces.length) turn = r.measure.turned;
    measured.push({ step: f.step, measure: r.measure });
  }
  return measured;
}

/** 第 i 帧要留给人事看的那一份：转正过的用转正以后的，没转的用原样 */
const keptPhoto = (frames: ShotFrame[], measured: LivenessFrame[], i: number): Buffer => {
  const upright = measured[i]!.measure.upright;
  return upright ? Buffer.from(upright) : frames[i]!.data;
};

/** 脱敏后的逐帧诊断摘要（不含照片像素或人脸特征，用于远程定位特定机型/光线失败原因） */
function frameDiagnostics(measured: LivenessFrame[]) {
  return measured.map((f) => ({
    step: f.step,
    faces: f.measure.faces.length,
    frontFaces: frontFaces(f.measure.faces, ENROLL_FRONT_FACE_RATIO).length,
    w: f.measure.width,
    h: f.measure.height,
    faceW: f.measure.faces[0] ? Math.round(f.measure.faces[0].box.w) : null,
    score: f.measure.faces[0] ? round3(f.measure.faces[0].score) : null,
    sharp: f.measure.main ? Math.round(f.measure.main.sharpness) : null,
    bright: f.measure.main ? Math.round(f.measure.main.brightness) : null,
    u: f.measure.main ? round3(f.measure.main.pose.u) : null,
    // 横着存、转正以后才认的（6 顺时针、8 逆时针）；宽高是转正以后的
    turned: f.measure.turned ?? null,
  }));
}

/** 面向员工的活体失败说明：按细化原因给出可直接照做的调整建议 */
function enrollLivenessProblem(live: LivenessVerdict): string {
  if (live.failure === 'face') {
    if (live.reason === 'many_faces') return '画面里不止一个人，请换个背后没人的地方';
    if (live.reason === 'action_no_face') return '转头幅度太大或太快，画面里看不到脸，请慢慢转一点点';
    return '没看清正脸，请把脸对准圆框、保证光线充足';
  }
  if (live.failure === 'jump') return '画面晃动太大，请拿稳手机只轻轻转动头部';
  if (live.failure === 'action') return '转头幅度不够，请按提示慢慢多转一点';
  if (live.failure === 'identity') return '最后没回到正脸或画面模糊，请结束时正对镜头稳住一下';
  return LIVENESS_FAILURE_LABELS[live.failure!];
}

/** 挑侧脸帧时的综合评分（越小越好）：优先贴近理想侧脸角度（约 22°），同时兼顾清晰度，避免挑到最极端侧脸拉低相似度 */
function sideFrameRank(m: FaceMeasure): number {
  const u = Math.abs(m.main?.pose.u ?? 0);
  const sharp = Math.min(m.main?.sharpness ?? 0, 200);
  return Math.abs(u - QUALITY.turnIdealDu) - sharp / 1000;
}

/**
 * 动态录入（事务外）：要按提示左右转头（动作活体，兼容远景路人过滤、动作局部丢帧与双侧镜像自适配）、
 * 挑出最清晰适中的正面、向左、向右三帧过质量并提前校验三张两两相似度（保证交帧通过后提交审核不二次打回）。
 * 留下三帧（keep）给提交录入时当照片；服务不可用时留开头与每个动作的第一帧，交人事看。
 */
async function judgeEnroll(config: AppConfig, c: ChallengeRow, frames: ShotFrame[], uprightTry: boolean, meta: { device?: string; captureMode?: string } = {}): Promise<Verdict> {
  const engine = faceEngineOf(config);
  const firstOf = (step: 'start' | number) => frames.findIndex((f) => f.step === step);
  const fallbackKeep = () => {
    const left = c.actions.indexOf('left');
    const right = c.actions.indexOf('right');
    return [firstOf('start'), firstOf(left), firstOf(right)].filter((i) => i >= 0).map((i) => frames[i]!.data);
  };
  const baseMeta = { ...(meta.device ? { device: meta.device } : {}), ...(meta.captureMode ? { captureMode: meta.captureMode } : {}) };
  if (!engine) return { faceResult: 'pending', liveness: 'none', score: null, detail: { ...baseMeta, reason: 'unconfigured' }, keep: fallbackKeep() };
  const measured = await measureFrames(engine, frames, uprightTry);
  if (measured === 'unavailable') return { faceResult: 'pending', liveness: 'none', score: null, detail: { ...baseMeta, reason: 'unavailable' }, keep: fallbackKeep() };
  if (measured === 'unreadable') return { faceResult: 'mismatch', liveness: 'fail', score: null, detail: { ...baseMeta, problem: '画面读不出来' }, keep: [] };
  const diag = frameDiagnostics(measured);
  const live = judgeLiveness(c.actions, measured, { allowMirror: true, frontFaceRatio: ENROLL_FRONT_FACE_RATIO, allowPartialActionDrop: true });
  const detail: Record<string, unknown> = {
    ...baseMeta,
    turns: live.turns.map(round3),
    failure: live.failure ?? null,
    reason: live.reason ?? null,
    mirrored: !!live.mirrored,
    frames: diag,
  };
  if (!live.ok) return { faceResult: 'mismatch', liveness: 'fail', score: null, detail: { ...detail, problem: enrollLivenessProblem(live) }, keep: [] };

  const qOpts = { frontFaceRatio: ENROLL_FRONT_FACE_RATIO };
  // 挑最清楚、最正的开头正脸帧（支持客户端传 1–2 帧 start 择优）
  const startCandidates = measured.map((f, i) => ({ f, i })).filter(({ f }) => f.step === 'start' && frontFaces(f.measure.faces, ENROLL_FRONT_FACE_RATIO).length === 1 && !!f.measure.main);
  const okStarts = startCandidates.filter(({ f }) => qualityIssues(f.measure, 'front', qOpts).length === 0);
  const startPool = okStarts.length ? okStarts : startCandidates;
  const start = startPool.sort((a, b) => Math.abs(a.f.measure.main!.pose.u) - Math.abs(b.f.measure.main!.pose.u) || b.f.measure.main!.sharpness - a.f.measure.main!.sharpness)[0]!.i;

  // 若判定为整体镜像（部分安卓机型忽略 selfieMirror=false），按图片真实朝向归类稍向左（u > 0）与稍向右（u < 0）
  const stepFor = (side: 'left' | 'right') => {
    const target = live.mirrored ? (side === 'left' ? 'right' : 'left') : side;
    return c.actions.indexOf(target);
  };
  const pickSide = (side: 'left' | 'right') => {
    const step = stepFor(side);
    const wantSign = side === 'left' ? 1 : -1;
    const valid = measured.map((f, i) => ({ f, i })).filter(({ f }) => f.step === step && frontFaces(f.measure.faces, ENROLL_FRONT_FACE_RATIO).length === 1 && !!f.measure.main);
    const ok = valid.filter(({ f }) => qualityIssues(f.measure, 'turn', qOpts).length === 0);
    const okSigned = ok.filter(({ f }) => wantSign * f.measure.main!.pose.u > 0);
    const pool = okSigned.length ? okSigned : ok.length ? ok : valid;
    return pool.sort((a, b) => sideFrameRank(a.f.measure) - sideFrameRank(b.f.measure))[0]!.i;
  };
  const picked = [start, pickSide('left'), pickSide('right')];
  const keep = picked.map((i) => keptPhoto(frames, measured, i));
  const qualities = picked.map((i, slot) => photoQuality(measured[i]!.measure, slot, qOpts));
  const issues = qualities.filter((q) => !q.ok);
  if (issues.length) {
    const problem = [...new Set(issues.flatMap((q) => q.issues))].join('、');
    return { faceResult: 'mismatch', liveness: 'pass', score: null, detail: { ...detail, problem }, keep: [] };
  }
  const t1 = measured[picked[1]!]!.measure.main!.pose.u;
  const t2 = measured[picked[2]!]!.measure.main!.pose.u;
  if (Math.sign(t1) === Math.sign(t2)) {
    return { faceResult: 'mismatch', liveness: 'pass', score: null, detail: { ...detail, problem: '左右两次转头方向分不开，请一左一右慢慢转头' }, keep: [] };
  }
  // 提前算出三张留存照的特征并核对两两相似度，避免「录好了」点提交审核时才被打回
  const keptFeatures: number[][] = [];
  for (const [slot, idx] of picked.entries()) {
    const existing = measured[idx]!.measure.feature;
    if (existing?.length) {
      keptFeatures.push(existing);
      continue;
    }
    const r = await engine.measure(keep[slot]!, { feature: true });
    if (!r.ok) {
      if (r.reason === 'unavailable') return { faceResult: 'pending', liveness: 'none', score: null, detail: { ...detail, reason: 'unavailable' }, keep };
      return { faceResult: 'mismatch', liveness: 'fail', score: null, detail: { ...detail, problem: '画面读不出来' }, keep: [] };
    }
    if (r.measure.feature?.length) keptFeatures.push(r.measure.feature);
  }
  let minPair: number | null = null;
  for (let i = 0; i < keptFeatures.length; i++) {
    for (let j = i + 1; j < keptFeatures.length; j++) {
      const s = cosine(keptFeatures[i]!, keptFeatures[j]!);
      minPair = minPair === null ? s : Math.min(minPair, s);
    }
  }
  if (minPair !== null) detail.minPairSimilarity = round3(minPair);
  if (minPair !== null && minPair < QUALITY.sameEnrollMin) {
    return { faceResult: 'mismatch', liveness: 'pass', score: null, detail: { ...detail, problem: '正脸与侧脸差异较大，请转头幅度小一点、光线均匀后再试' }, keep: [] };
  }
  return { faceResult: 'pass', liveness: 'pass', score: null, detail, keep };
}

/**
 * 刷脸打卡（事务外，店主 2026-12-05：打卡直接刷脸、不用转头）：几帧都恰好一张脸、开头结尾像同一个人，
 * 再拿开头、结尾两帧的特征与本人录入的比；没有动作活体（liveness = none）
 */
async function judgePunch(sql: Sql, config: AppConfig, c: ChallengeRow, frames: ShotFrame[], uprightTry: boolean): Promise<Verdict> {
  const engine = faceEngineOf(config);
  const rules = await loadFaceRules(sql);
  if (!engine) return { faceResult: 'pending', liveness: 'none', score: null, detail: { reason: 'unconfigured' }, keep: [frames[0]!.data] };
  const enrolled = await enrolledFeatures(sql, config, c.staffId);
  const measured = await measureFrames(engine, frames, uprightTry);
  if (measured === 'unavailable') return { faceResult: 'pending', liveness: 'none', score: null, detail: { reason: 'unavailable' }, keep: [frames[0]!.data] };
  if (measured === 'unreadable') return { faceResult: 'mismatch', liveness: 'none', score: null, detail: { problem: '画面读不出来' }, keep: [] };
  const steady = judgeLiveness([], measured);
  if (!steady.ok)
    return {
      faceResult: 'mismatch',
      liveness: 'none',
      score: null,
      detail: { problem: steady.failure === 'face' ? '没看清脸（要只有你一个人在画面里）' : LIVENESS_FAILURE_LABELS[steady.failure!] },
      keep: [],
    };
  const start = measured.findIndex((f) => f.step === 'start');
  const keep = [keptPhoto(frames, measured, start)];
  if (enrolled.kind !== 'ok') return { faceResult: 'pending', liveness: 'none', score: null, detail: { reason: enrolled.kind }, keep };
  const s1 = bestScore(measured[start]!.measure.feature, enrolled.features);
  const s2 = bestScore(measured.find((f) => f.step === 'end')?.measure.feature, enrolled.features);
  const score = round3(Math.min(s1, s2));
  return {
    faceResult: score >= rules.threshold ? 'pass' : 'mismatch',
    liveness: 'none',
    score,
    detail: { startScore: round3(s1), endScore: round3(s2), threshold: rules.threshold },
    keep,
  };
}

async function lockChallenge(tx: Tx, staffId: number, id: string, purpose: 'punch' | 'enroll', freshSeconds: number) {
  const [c] = await tx<(ChallengeRow & { photoId: number | null; fresh: boolean })[]>`
    SELECT ${CHALLENGE_COLS(tx)}, photo_id, analyzed_at > now() - make_interval(secs => ${freshSeconds}) AS fresh
    FROM oa_face_challenges WHERE id = ${id} FOR UPDATE`;
  const what = purpose === 'punch' ? '刷脸' : '人脸录入的拍摄';
  if (!c || Number(c.staffId) !== staffId || c.purpose !== purpose) throw unprocessable('FACE_CHALLENGE_INVALID', `${what}没找到，请重来`);
  if (!c.analyzedAt) throw unprocessable('FACE_CHALLENGE_INVALID', `${what}还没做完，请重来`);
  if (c.usedAt) throw unprocessable('FACE_CHALLENGE_USED', `这次${what}已经用过了，请重来`);
  if (!c.fresh) throw unprocessable('FACE_CHALLENGE_EXPIRED', `${what}已经过了 ${Math.round(freshSeconds / 60)} 分钟，请重来`);
  return c;
}

/**
 * 打卡事务里（拿了员工的考勤锁以后）：锁挑战行、核对是自己的、判过、没用过、交帧后 5 分钟内；规则在拦且对不上的拒绝。
 * 返回挑战的结果；插入打卡以后再用 markChallengeUsed 记上用在哪条打卡
 */
export async function takeChallenge(
  tx: Tx,
  staffId: number,
  challengeId: string,
): Promise<{ result: FaceResult; score: number | null; liveness: FaceLiveness; detail: Record<string, unknown> | null; photoId: number | null }> {
  const c = await lockChallenge(tx, staffId, challengeId, 'punch', CHALLENGE_USE_SECONDS);
  const verdict = challengeResult(c, await loadFaceRules(tx));
  if (verdict.blocked) throw unprocessable('FACE_MISMATCH', verdict.message);
  return { result: c.faceResult ?? 'pending', score: c.faceScore, liveness: c.faceLiveness ?? 'none', detail: c.detail, photoId: c.photoId === null ? null : Number(c.photoId) };
}

export async function markChallengeUsed(tx: Tx, challengeId: string, punchId: number): Promise<void> {
  await tx`UPDATE oa_face_challenges SET used_at = now(), punch_id = ${punchId} WHERE id = ${challengeId}`;
}

/** 动态录入拍好的那三帧（正面、向左、向右的附件编号）；没录好（要重来）拒绝。lock 为真时在提交录入的事务里锁住这一行 */
export async function enrollCapture(db: Db, staffId: number, captureId: string, lock: boolean): Promise<number[]> {
  const c = lock
    ? await lockChallenge(db as Tx, staffId, captureId, 'enroll', ENROLL_USE_SECONDS)
    : ((
        await db<(ChallengeRow & { fresh: boolean })[]>`
          SELECT ${CHALLENGE_COLS(db)}, analyzed_at > now() - make_interval(secs => ${ENROLL_USE_SECONDS}) AS fresh FROM oa_face_challenges WHERE id = ${captureId}`
      )[0] ?? null);
  if (!c || Number(c.staffId) !== staffId || c.purpose !== 'enroll' || !c.analyzedAt) throw unprocessable('FACE_CHALLENGE_INVALID', '人脸录入的拍摄没找到或还没做完，请重来');
  if (c.usedAt) throw unprocessable('FACE_CHALLENGE_USED', '这次拍摄已经提交过了，请重新拍');
  if (!c.fresh) throw unprocessable('FACE_CHALLENGE_EXPIRED', '拍完已经超过 10 分钟，请重新拍');
  const verdict = challengeResult(c, DEFAULT_FACE_RULES);
  const ids = Array.isArray(c.detail?.photoIds) ? (c.detail.photoIds as number[]) : [];
  if (verdict.blocked || ids.length !== 3) throw unprocessable('FACE_QUALITY', verdict.blocked ? verdict.message : '这次拍摄没拍全，请重新拍');
  return ids;
}

export async function markCaptureUsed(tx: Tx, captureId: string, enrollmentId: number): Promise<void> {
  await tx`UPDATE oa_face_challenges SET used_at = now(), enrollment_id = ${enrollmentId} WHERE id = ${captureId}`;
}

/** 同一天连续没过的次数到了就提醒管考勤的人（在写挑战结果的事务里） */
async function notifyRepeatedFailures(tx: Tx, staffId: number, staffName: string): Promise<void> {
  const tz = storeTimeZone();
  const recent = await tx<{ failed: boolean }[]>`
    SELECT face_result = 'mismatch' AS failed FROM oa_face_challenges
    WHERE staff_id = ${staffId} AND purpose = 'punch' AND analyzed_at IS NOT NULL AND analyzed_at > date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}
    ORDER BY analyzed_at DESC LIMIT ${FAIL_NOTIFY_AFTER + 1}`;
  const streak = recent.findIndex((r) => !r.failed);
  const count = streak === -1 ? recent.length : streak;
  if (count !== FAIL_NOTIFY_AFTER) return;
  const holders = await permissionHolders(tx, 'hr.attendance', { storeId: currentStoreId() });
  await notify(tx, holders, {
    kind: 'system',
    title: '刷脸连续没通过',
    body: `${staffName} 今天刷脸打卡连续 ${FAIL_NOTIFY_AFTER} 次没通过（人脸对不上或没看清脸），请在「考勤设置 → 打卡记录」核对`,
    link: '/admin/oa?tab=punches',
    ref: { type: 'oa_face_fail', id: staffId },
  });
}

// ───────── 保留与删除（每小时） ─────────

/** FV4、FV5：删过期的录入照片、特征、打卡留的画面；离职（账号停用）的停用录入。顺序同撤回同意（录入 → 特征 → 照片），见 docs/LOCKING.md */
export async function runFaceRetention(sql: Sql): Promise<{ photos: number; features: number; punchPhotos: number; revoked: number }> {
  return sql.begin(async (tx) => {
    const revoked = await tx`
      UPDATE oa_face_enrollments e SET status = 'revoked', reviewed_at = now(), review_note = '离职自动停用'
      FROM staff s WHERE s.id = e.staff_id AND NOT s.active AND e.status = 'approved'
      RETURNING e.id`;
    await tx`
      UPDATE oa_face_enrollments e SET status = 'rejected', reviewed_at = now(), review_note = '离职自动停用'
      FROM staff s WHERE s.id = e.staff_id AND NOT s.active AND e.status = 'pending'`;
    // 退回、停用、换新的 30 天后连特征一起删
    const features = await tx`
      DELETE FROM oa_face_features f USING oa_face_enrollments e
      WHERE f.enrollment_id = e.id AND e.status IN ('rejected', 'revoked', 'replaced') AND e.reviewed_at < now() - interval '30 days'
      RETURNING f.id`;
    // 录入照片：退回、停用、换新的 30 天后删；新流程已通过的 30 天后删、只留特征（特征要在）；旧流程已通过的留着（人事只能看照片核对）
    const photos = await tx`
      DELETE FROM oa_attachments a USING oa_face_enrollments e
      WHERE a.ref_type = 'oa_face' AND a.ref_id = e.id AND e.reviewed_at < now() - interval '30 days'
        AND (e.status <> 'approved' OR (e.v2 AND EXISTS (SELECT 1 FROM oa_face_features f WHERE f.enrollment_id = e.id)))
      RETURNING a.id`;
    // 打卡留的那一帧 90 天
    const punchPhotos = await tx`
      DELETE FROM oa_attachments WHERE ref_type = 'oa_punch_face' AND bound_at < now() - interval '90 days' RETURNING id`;
    return { photos: photos.length, features: features.length, punchPhotos: punchPhotos.length, revoked: revoked.length };
  });
}

// ───────── 后台状态 ─────────

export async function faceServiceStatus(sql: Db, config: AppConfig): Promise<FaceServiceStatus> {
  const rules = await loadFaceRules(sql);
  const engine = faceEngineOf(config);
  const st = engine?.status() ?? null;
  const engineView = st ? { state: st.state, lastLoadMs: st.lastLoadMs, idleMinutes: st.idleMinutes, lastError: st.lastError } : null;
  if (config.integrations.mock) {
    return {
      mode: 'mock',
      provider: 'mock',
      fallbackPolicy: 'manual_review',
      note: '开发 / 测试的模拟：按文件名造结果（带 mismatch 不是本人、noface 没脸），不起模型进程。',
      engine: engineView,
      rules,
    };
  }
  if (!engine || st?.state === 'missing') {
    return {
      mode: 'unconfigured',
      provider: null,
      fallbackPolicy: 'manual_review',
      note: !engine ? '服务器没配人脸特征的加密密钥（FACE_DATA_KEY）：刷脸照常打卡，记「人脸待人工核对」。' : '人脸模型文件缺了：刷脸照常打卡，记「人脸待人工核对」。请技术支持核对部署。',
      engine: engineView,
      rules,
    };
  }
  return {
    mode: 'local',
    provider: 'YuNet + SFace（本机）',
    fallbackPolicy: 'manual_review',
    note: `照片只在门店自己的服务器上算，不交给第三方。模型用到才加载（约 1 秒），闲置 ${config.faceEngineIdleMinutes} 分钟放掉；出故障时照常打卡、记「人脸待人工核对」。`,
    engine: engineView,
    rules,
  };
}

// ───────── 接口 ─────────

export function registerOaFaceV2Routes(app: FastifyInstance, { sql, config }: Deps) {
  const manage = guard('hr.attendance');
  const channelOf = (req: { staffmpToken?: string | null }) => (req.staffmpToken ? 'staffmp' : 'web');

  app.get('/api/oa/face/consent', { preHandler: guard() }, async (req): Promise<FaceConsentState> => consentState(sql, req.actor.id));

  // 同意 / 不同意 / 撤回：按结果幂等（最近一条已经是同一个就不再记）
  app.post('/api/oa/face/consent', { preHandler: guard() }, async (req): Promise<FaceConsentState> => {
    const input = parse(ConsentInput, req.body);
    if (input.kind === 'agree' && input.version !== FACE_CONSENT_VERSION) throw unprocessable('FACE_CONSENT_STALE', '同意书的内容更新了：请刷新页面看过新的再同意');
    const me = req.actor.id;
    await sql.begin(async (tx) => {
      await lockFaceStaff(tx, me);
      const now = await consentState(tx, me);
      if (now.latest?.kind === input.kind && (input.kind !== 'agree' || now.agreed)) return;
      if (input.kind === 'revoke' && !now.latest) throw unprocessable('FACE_CONSENT_NONE', '你还没有同意过，不用撤回');
      await insertConsent(tx, { staffId: me, kind: input.kind, version: FACE_CONSENT_VERSION, channel: channelOf(req), ip: req.ip });
      if (input.kind !== 'agree') await wipeFace(tx, me, input.kind === 'revoke' ? '本人撤回同意' : '本人不同意');
      await writeAudit(tx, {
        staffId: me,
        action: 'oa_face_consent',
        targetType: 'staff',
        targetId: me,
        detail: { kind: input.kind, version: FACE_CONSENT_VERSION, summary: `人脸：${{ agree: '同意', decline: '不同意', revoke: '撤回同意' }[input.kind]}` },
        ip: req.ip,
      });
    });
    return consentState(sql, me);
  });

  // 录入前单张核对：拍一张就告诉员工合不合格（不存结果，提交时再量一遍）
  app.post('/api/oa/face/check', { preHandler: guard() }, async (req): Promise<FaceCheckResult> => {
    const input = parse(CheckInput, req.body);
    const photo = await ownPhoto(sql, config, req.actor.id, input.imageId).catch(rethrowInvalid);
    if (!photo) return { quality: null, note: '照片暂时读不出来（附件存储不可用），照片交给人事看' };
    const engine = faceEngineOf(config);
    if (!engine) return { quality: null, note: '人脸核对服务没开，照片交给人事看' };
    const r = await engine.measure(photo.data, { feature: false, hint: photo.fileName });
    if (!r.ok)
      return r.reason === 'unavailable'
        ? { quality: null, note: '人脸核对服务暂时不可用，照片交给人事看' }
        : { quality: { slot: input.slot, ok: false, issues: ['照片读不出来，请用摄像头重拍'], sharpness: null, brightness: null, turn: null }, note: null };
    return { quality: photoQuality(r.measure, input.slot), note: null };
  });

  // 开始一次拍摄：enroll 动态录入（按提示左右转头，顺序随机）；punch 刷脸打卡（直接刷，不转头）
  // 立刻预热本机模型子进程（不阻塞响应）：员工拍摄的几秒里模型已加载完，交帧时免去冷启动等待
  app.post('/api/oa/face/challenge', { preHandler: guard() }, async (req): Promise<FaceChallenge> => {
    const input = parse(ChallengeInput, req.body ?? {});
    const me = req.actor.id;
    const [used] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM oa_face_challenges WHERE staff_id = ${me} AND purpose = ${input.purpose} AND created_at > now() - interval '1 day'`;
    if (used!.n >= CHALLENGE_DAY_MAX) throw new AppError(429, 'FACE_CHALLENGE_LIMIT', '今天刷脸的次数太多了，请找人事');
    faceEngineOf(config)?.warm();
    const id = randomUUID();
    const actions = input.purpose === 'enroll' ? randomActions().slice(0, 2) : [];
    const ttl = input.purpose === 'enroll' ? ENROLL_TTL_SECONDS : CHALLENGE_TTL_SECONDS;
    const [row] = await sql<{ expiresAt: Date }[]>`
      INSERT INTO oa_face_challenges (id, staff_id, purpose, actions, expires_at) VALUES (${id}, ${me}, ${input.purpose}, ${actions}, now() + make_interval(secs => ${ttl}))
      RETURNING expires_at`;
    return { id, purpose: input.purpose, actions, expiresAt: new Date(row!.expiresAt).toISOString() };
  });

  // 交帧：服务端判定（事务外），结果写回挑战行；同一个挑战再交返回原来的结果
  app.post('/api/oa/face/challenge/:id/frames', { preHandler: guard(), bodyLimit: 4_000_000 }, async (req): Promise<FaceChallengeResult> => {
    const { id } = parse(idParam, req.params);
    const input = parse(FramesInput, req.body);
    const me = req.actor.id;
    const load = async (db: Db, lock: boolean) =>
      (
        await db<(ChallengeRow & { expired: boolean })[]>`
          SELECT ${CHALLENGE_COLS(db)}, expires_at < now() AS expired FROM oa_face_challenges WHERE id = ${id} ${lock ? db`FOR UPDATE` : db``}`
      )[0];
    const c = await load(sql, false);
    if (!c || Number(c.staffId) !== me) throw notFound('拍摄没找到，请重来');
    if (c.analyzedAt) return challengeResult(c, await loadFaceRules(sql));
    if (c.expired) throw unprocessable('FACE_CHALLENGE_EXPIRED', '拍摄超时了，请重新开始');
    const frames = input.frames.map((f) => ({ step: f.step, data: Buffer.from(f.data, 'base64') }));
    if (frames.some((f) => f.data.length === 0 || f.data.length > LIVENESS_CAPTURE.maxFrameBytes)) throw unprocessable('FACE_FRAME_INVALID', '画面太大或是空的，请重来');
    // 要留下的帧存给人事看：要是 JPEG（模拟模式的用例用 JSON 造画面，不核对）
    const isJpeg = (b: Buffer) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    if (!frames.some((f) => f.step === 'start') || (!config.integrations.mock && frames.some((f) => !isJpeg(f.data)))) throw unprocessable('FACE_FRAME_INVALID', '画面不是照片，请重来');
    const uprightTry = channelOf(req) === 'staffmp';
    const verdict =
      c.purpose === 'enroll' ? await judgeEnroll(config, c, frames, uprightTry, { device: input.device, captureMode: input.captureMode }) : await judgePunch(sql, config, c, frames, uprightTry);
    const names = c.purpose === 'enroll' ? ['人脸-正面.jpg', '人脸-稍向左.jpg', '人脸-稍向右.jpg'] : ['刷脸.jpg'];
    const kept = verdict.keep.map((data, k) => ({
      name: names[k] ?? '刷脸.jpg',
      data,
      sha: createHash('sha256').update(data).digest('hex'),
    }));
    const writeChallengeTx = (db: TransactionSource, storage: 'db' | 'external') =>
      db.begin(async (tx) => {
        const locked = await load(tx, true);
        if (!locked || locked.analyzedAt) return { row: locked!, created: false };
        // 留下的帧存成自己的附件（还没挂上：打卡时挂到打卡上、提交录入时挂到录入上；没用上的 24 小时后自动清掉）
        const photoIds: number[] = [];
        for (const item of kept) {
          const objectId = storage === 'external' ? await registerBlobObject(tx, { domain: 'oa', sha256: item.sha, sizeBytes: item.data.length }) : null;
          const [photo] = await tx<{ id: number }[]>`
            INSERT INTO oa_attachments (client_key, uploaded_by, file_name, mime, size_bytes, sha256, data, storage, object_id)
            VALUES (${randomUUID()}, ${me}, ${item.name}, 'image/jpeg', ${item.data.length}, ${item.sha}, ${storage === 'external' ? null : item.data}, ${storage}, ${objectId})
            RETURNING id`;
          photoIds.push(Number(photo!.id));
        }
        const detail = c.purpose === 'enroll' ? { ...verdict.detail, photoIds } : verdict.detail;
        const [saved] = await tx<ChallengeRow[]>`
          UPDATE oa_face_challenges SET analyzed_at = now(), face_result = ${verdict.faceResult}, face_liveness = ${verdict.liveness},
            face_score = ${verdict.score}, detail = ${tx.json(detail as never)}, photo_id = ${c.purpose === 'punch' ? (photoIds[0] ?? null) : null}
          WHERE id = ${id}
          RETURNING ${CHALLENGE_COLS(tx)}`;
        if (c.purpose === 'punch' && verdict.faceResult === 'mismatch') await notifyRepeatedFailures(tx, me, req.actor.displayName);
        return { row: saved!, created: true };
      });
    const out =
      kept.length > 0 && (await blobOffloadMode(sql, 'oa')) === 'write'
        ? await withBlobGcSharedLock(sql, async (conn) => {
            // 事务外先写库外对象并读回核对（B7）；卷不可用直接 503，不回落库里（B9）；锁顺序：blob_gc 共享锁 → oa_face_challenges 行锁
            const fresh = await load(conn, false);
            if (!fresh || fresh.analyzedAt) return fresh!;
            let storage: 'db' | 'external' = 'db';
            const placedShas = new Set<string>();
            for (const item of kept) {
              if (placedShas.has(item.sha)) continue;
              storage = await placeBufferBlob(conn, config, 'oa', item.sha, item.data);
              if (storage !== 'external') break;
              placedShas.add(item.sha);
            }
            const res = await writeChallengeTx(conn, storage);
            if (res.created && storage === 'external') {
              for (const sha of placedShas) await cleanupQuarantinedAfterCommit(config, 'oa', sha);
            }
            return res.row;
          })
        : (await writeChallengeTx(sql, 'db')).row;
    return challengeResult(out, await loadFaceRules(sql));
  });

  // 规则：试运行 / 拦、比对门槛
  app.put('/api/oa/face/rules', { preHandler: manage }, async (req): Promise<FaceServiceStatus> => {
    const input = parse(RulesInput, req.body);
    await sql.begin(async (tx) => {
      const before = await loadFaceRules(tx);
      if (before.enforce === input.enforce && before.threshold === input.threshold) return;
      await tx`
        INSERT INTO settings (key, value, updated_at, updated_by) VALUES (${RULES_KEY}, ${tx.json(input as never)}, now(), ${req.actor.id})
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`;
      await writeAudit(tx, {
        staffId: req.actor.id,
        action: 'oa_face_rules_saved',
        targetType: 'settings',
        targetId: RULES_KEY,
        detail: { before, after: input, summary: `刷脸规则：${input.enforce ? '对不上、活体没过就拦' : '试运行（只记录不拦）'}，门槛 ${input.threshold}` },
        ip: req.ip,
      });
    });
    return faceServiceStatus(sql, config);
  });
}
