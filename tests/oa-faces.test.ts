// OA-07 人脸录入与审核（docs/OA.md 第 10 节）＋ 人脸 2.0（8.3.85，docs/FACE_V2.md）：
//   · 录入前要单独同意；三张在服务端量质量（模拟模式按文件名造结果），不合格当场拒绝；同一人同时只有一份待审核、原样重提、别人重提不了；
//   · 后台退回（要原因）与通过（旧的记 replaced）、停用、站内通知与审计、照片谁能看；
//   · 打卡（考勤组要人脸）：刷脸（动作活体挑战）或一张自拍；试运行（只记录不拦）与「拦」两种规则；同一天连续 3 次没过提醒人事；
//   · 不同意的用自拍、记待人工核对；撤回同意停用录入、删特征与录入照片；保留期到了删照片、特征与打卡画面。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { test } from './steps';
import type { AttendanceSetup, FaceEnrollmentPage, FaceEnrollSaved, FaceServiceStatus, MyFace, NotificationPage, PunchResult, PunchToday } from '../src/shared/oa';
import { FACE_CONSENT_VERSION, type FaceChallenge, type FaceChallengeResult, type FaceCheckResult, type FaceConsentState } from '../src/shared/oa-face';
import { zonedTime } from '../src/shared/business-date';
import { todayIn } from '../src/server/lib/dates';
import { DEFAULT_STORE_ID } from '../src/server/lib/store-context';
import { enrolledFeatures, runFaceRetention } from '../src/server/modules/oa/face-v2';
import { api, setup, type TestContext, errCode as code, hireStaff } from './helpers';

let ctx: TestContext;
type Emp = { id: number; cookie: string };
let a: Emp;
let b: Emp;
let hr: Emp;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

const hire = (username: string, position: string) => hireStaff(ctx, username, position);
const upload = async (who: Emp, fileName = '正面.jpg') => {
  const r = await api(ctx.app, who.cookie, 'POST', '/api/oa/attachments', { clientKey: randomUUID(), fileName, mime: 'image/jpeg', data: JPEG.toString('base64') });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return (r.body as { id: number }).id;
};
const enroll = async (who: Emp, clientKey = randomUUID(), names = ['正面.jpg', '左.jpg', '右.jpg'], consent = true) => {
  const photoIds = [await upload(who, names[0]), await upload(who, names[1]), await upload(who, names[2])];
  return { photoIds, clientKey, r: await api(ctx.app, who.cookie, 'POST', '/api/oa/face/enroll', { clientKey, photoIds, ...(consent ? { consentVersion: FACE_CONSENT_VERSION } : {}) }) };
};
const review = (id: number, body: object, clientKey: string = randomUUID()) =>
  api(ctx.app, ctx.owner, 'POST', `/api/oa/face/enrollments/${id}/review`, { clientKey, storeId: DEFAULT_STORE_ID, ...body });
const punch = (who: Emp, body: object = {}) => api(ctx.app, who.cookie, 'POST', '/api/oa/attendance/punch', { clientKey: randomUUID(), storeId: DEFAULT_STORE_ID, ...body });
const me = async (who: Emp) => (await api(ctx.app, who.cookie, 'GET', '/api/oa/face/me')).body as MyFace;
const setRules = (enforce: boolean, threshold = 0.363) => api<FaceServiceStatus>(ctx.app, ctx.owner, 'PUT', '/api/oa/face/rules', { enforce, threshold });

/** 模拟模式的一帧：u 是鼻尖横向坐标（正脸 0，本人向左转为正）；other 不是本人；faces 几张脸 */
const frame = (step: 'start' | 'end' | number, u: number, opts: { other?: boolean; faces?: number; x?: number } = {}) => {
  const box = { x: opts.x ?? 120, y: 160, w: 240, h: 300 };
  const mock = { faces: Array.from({ length: opts.faces ?? 1 }, () => ({ box, score: 0.95, landmarks: [] })), main: { sharpness: 120, brightness: 130, pose: { u, v: 0.55 } }, other: !!opts.other };
  return { step, data: Buffer.from(JSON.stringify({ mock })).toString('base64') };
};
/** 一次拍摄：enroll 照它要的动作交帧（turn：转头幅度）；punch 直接刷（开头、结尾两帧） */
const capture = async (who: Emp, purpose: 'enroll' | 'punch', opts: { turn?: number; other?: boolean; faces?: number; light?: number } = {}) => {
  const c = (await api<FaceChallenge>(ctx.app, who.cookie, 'POST', '/api/oa/face/challenge', { purpose })).body;
  expect(c.actions.length).toBe(purpose === 'enroll' ? 2 : 0);
  const turn = opts.turn ?? 0.2;
  const frames = [frame('start', 0, opts)];
  c.actions.forEach((act, i) => {
    for (const k of [0.5, 1, 0.8]) frames.push(frame(i, (act === 'left' ? 1 : -1) * turn * k, opts));
  });
  frames.push(frame('end', 0.01, opts));
  const r = await api<FaceChallengeResult>(ctx.app, who.cookie, 'POST', `/api/oa/face/challenge/${c.id}/frames`, { frames });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { challenge: c, result: r.body };
};
/** 动态录入：拍一遍再提交 */
const enrollLive = async (who: Emp, opts: { consent?: boolean; clientKey?: string } = {}) => {
  const cap = await capture(who, 'enroll');
  const clientKey = opts.clientKey ?? randomUUID();
  const body = { clientKey, captureId: cap.challenge.id, ...(opts.consent === false ? {} : { consentVersion: FACE_CONSENT_VERSION }) };
  return { cap, body, r: await api(ctx.app, who.cookie, 'POST', '/api/oa/face/enroll', body) };
};

beforeAll(async () => {
  ctx = await setup();
  a = await hire('face_a', 'front.staff');
  b = await hire('face_b', 'front.staff');
  hr = await hire('face_hr', 'hr.staff');
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/oa/attendance/groups', {
    clientKey: randomUUID(),
    storeId: DEFAULT_STORE_ID,
    name: '要人脸',
    gpsRequired: false,
    faceRequired: true,
    memberIds: [a.id, b.id],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  expect((r.body as AttendanceSetup).groups.find((g) => g.name === '要人脸')!.faceRequired).toBe(true);
});
afterAll(async () => ctx.close());

describe('OA-07 人脸录入与审核（人脸 2.0）', () => {
  test('比对服务、三帧提交与打卡核对', async ({ step: checkStep }) => {
    await checkStep('比对服务状态与刷脸规则：仅管考勤可读、可改；默认试运行、门槛 0.363；改动记审计', async () => {
      expect((await api(ctx.app, a.cookie, 'GET', '/api/oa/face/status')).status).toBe(403);
      const st = await api<FaceServiceStatus>(ctx.app, ctx.owner, 'GET', '/api/oa/face/status');
      expect(st.status).toBe(200);
      expect(st.body).toMatchObject({ mode: 'mock', fallbackPolicy: 'manual_review', rules: { enforce: false, threshold: 0.363 }, engine: { state: 'mock' } });
      expect((await api(ctx.app, a.cookie, 'PUT', '/api/oa/face/rules', { enforce: true, threshold: 0.4 })).status).toBe(403);
      expect((await setRules(true, 0.9)).status).toBe(400);
      expect((await setRules(true, 0.4)).body).toMatchObject({ rules: { enforce: true, threshold: 0.4 } });
      expect((await setRules(false)).body).toMatchObject({ rules: { enforce: false, threshold: 0.363 } });
      expect((await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'oa_face_rules_saved'`).length).toBe(2);
    });
    await checkStep('同意：没同意不能录（网页）；同意书带版本与文字；单张核对按角度量；不合格的提交当场拒绝', async () => {
      const c = (await api<FaceConsentState>(ctx.app, a.cookie, 'GET', '/api/oa/face/consent')).body;
      expect(c).toMatchObject({ version: FACE_CONSENT_VERSION, agreed: false, optedOut: false, latest: null });
      expect(c.text).toContain('不交给任何第三方');
      expect(code((await enroll(a, randomUUID(), undefined, false)).r)).toBe('FACE_CONSENT_REQUIRED');
      expect(code(await api(ctx.app, a.cookie, 'POST', '/api/oa/face/consent', { kind: 'agree', version: 'old' }))).toBe('FACE_CONSENT_STALE');
      // 单张核对：正面要正脸，侧脸要侧
      const front = (await api<FaceCheckResult>(ctx.app, a.cookie, 'POST', '/api/oa/face/check', { imageId: await upload(a, '正面.jpg'), slot: 0 })).body;
      expect(front.quality).toMatchObject({ ok: true, slot: 0 });
      const wrong = (await api<FaceCheckResult>(ctx.app, a.cookie, 'POST', '/api/oa/face/check', { imageId: await upload(a, '正面2.jpg'), slot: 1 })).body;
      expect(wrong.quality).toMatchObject({ ok: false });
      // 别人的照片不能拿来核对
      expect(code(await api(ctx.app, b.cookie, 'POST', '/api/oa/face/check', { imageId: await upload(a, '正面3.jpg'), slot: 0 }))).toBe('ATTACHMENT_INVALID');
      // 不合格：糊、没脸、两张侧脸同一边、不是同一个人
      expect(code((await enroll(a, randomUUID(), ['正面.jpg', '左-blurry.jpg', '右.jpg'])).r)).toBe('FACE_QUALITY');
      expect(code((await enroll(a, randomUUID(), ['noface.jpg', '左.jpg', '右.jpg'])).r)).toBe('FACE_QUALITY');
      expect(code((await enroll(a, randomUUID(), ['正面.jpg', '左.jpg', '左2.jpg'])).r)).toBe('FACE_QUALITY');
      expect(code((await enroll(a, randomUUID(), ['正面.jpg', '左.jpg', '右-mismatch.jpg'])).r)).toBe('FACE_QUALITY');
      expect(await ctx.sql`SELECT 1 FROM oa_face_enrollments WHERE staff_id = ${a.id}`).toHaveLength(0);
    });
    await checkStep('动态录入：按提示转头，服务端判活体、挑出三帧；照片（不转头）、糊的录不了；拍摄只能提交一次', async () => {
      // 不转头（拿照片）：活体没过，不能提交
      const flat = await capture(a, 'enroll', { turn: 0.02 });
      expect(flat.result).toMatchObject({ liveness: 'fail', blocked: true });
      expect(flat.result.message).toContain('转头');
      expect(code(await api(ctx.app, a.cookie, 'POST', '/api/oa/face/enroll', { clientKey: randomUUID(), captureId: flat.challenge.id, consentVersion: FACE_CONSENT_VERSION }))).toBe('FACE_QUALITY');
      // 画面里两个人
      expect((await capture(a, 'enroll', { faces: 2 })).result).toMatchObject({ blocked: true });
      // 照片和拍摄不能同时交、也不能都不交
      expect(code(await api(ctx.app, a.cookie, 'POST', '/api/oa/face/enroll', { clientKey: randomUUID(), consentVersion: FACE_CONSENT_VERSION }))).toBe('FACE_PHOTOS');
      // 打卡的拍摄不能拿来录入
      const punchCap = await capture(a, 'punch');
      expect(code(await api(ctx.app, a.cookie, 'POST', '/api/oa/face/enroll', { clientKey: randomUUID(), captureId: punchCap.challenge.id, consentVersion: FACE_CONSENT_VERSION }))).toBe(
        'FACE_CHALLENGE_INVALID',
      );
      // 别人的拍摄
      const others = await capture(b, 'enroll');
      expect(code(await api(ctx.app, a.cookie, 'POST', '/api/oa/face/enroll', { clientKey: randomUUID(), captureId: others.challenge.id, consentVersion: FACE_CONSENT_VERSION }))).toBe(
        'FACE_CHALLENGE_INVALID',
      );
      // 侧脸不是同一个人（两两相似度过低）：交帧阶段直接拦下，不等到提交审核才炸
      const badSideCh = (await api<FaceChallenge>(ctx.app, a.cookie, 'POST', '/api/oa/face/challenge', { purpose: 'enroll' })).body;
      const badSideFrames = [frame('start', 0), ...badSideCh.actions.map((act, i) => frame(i, (act === 'left' ? 1 : -1) * 0.22, { other: i === 0 })), frame('end', 0.01)];
      const badSideRes = await api<FaceChallengeResult>(ctx.app, a.cookie, 'POST', `/api/oa/face/challenge/${badSideCh.id}/frames`, {
        frames: badSideFrames,
        device: 'staffmp TestPhone',
        captureMode: 'vk',
      });
      expect(badSideRes.status).toBe(200);
      expect(badSideRes.body).toMatchObject({ blocked: true, liveness: 'pass' });
      expect(badSideRes.body.message).toContain('差异较大');
      const [badDetail] = await ctx.sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM oa_face_challenges WHERE id = ${badSideCh.id}`;
      expect(badDetail!.detail).toMatchObject({ device: 'staffmp TestPhone', captureMode: 'vk' });
      expect(Array.isArray(badDetail!.detail.frames)).toBe(true);

      // 双侧镜像转头（部分安卓机忽略 selfieMirror=false）＋ 远景小脸路人 ＋ 动作局部丢帧：独立员工端到端验证通过并成功提交录入
      const mirroredEmp = await hire('face_mirror', 'front.staff');
      const mirrorCh = (await api<FaceChallenge>(ctx.app, mirroredEmp.cookie, 'POST', '/api/oa/face/challenge', { purpose: 'enroll' })).body;
      const passerbyStart = {
        step: 'start' as const,
        data: Buffer.from(
          JSON.stringify({
            mock: {
              faces: [
                { box: { x: 120, y: 160, w: 240, h: 300 }, score: 0.95, landmarks: [] },
                { box: { x: 10, y: 20, w: 80, h: 100 }, score: 0.9, landmarks: [] },
              ],
              main: { sharpness: 120, brightness: 130, pose: { u: 0.02, v: 0.55 } },
            },
          }),
        ).toString('base64'),
      };
      const droppedFrame = (step: number) => ({
        step,
        data: Buffer.from(JSON.stringify({ mock: { faces: [], main: null } })).toString('base64'),
      });
      const mirrorFrames = [passerbyStart, ...mirrorCh.actions.flatMap((act, i) => [frame(i, (act === 'left' ? -1 : 1) * 0.22), droppedFrame(i)]), frame('end', 0)];
      const mirrorRes = await api<FaceChallengeResult>(ctx.app, mirroredEmp.cookie, 'POST', `/api/oa/face/challenge/${mirrorCh.id}/frames`, { frames: mirrorFrames, captureMode: 'vk' });
      expect(mirrorRes.status).toBe(200);
      expect(mirrorRes.body).toMatchObject({ faceResult: 'pass', liveness: 'pass', blocked: false });
      const [mirrorRow] = await ctx.sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM oa_face_challenges WHERE id = ${mirrorCh.id}`;
      expect(mirrorRow!.detail).toMatchObject({ mirrored: true, captureMode: 'vk' });
      const mirrorSaved = await api<FaceEnrollSaved>(ctx.app, mirroredEmp.cookie, 'POST', '/api/oa/face/enroll', {
        clientKey: randomUUID(),
        captureId: mirrorCh.id,
        consentVersion: FACE_CONSENT_VERSION,
      });
      expect(mirrorSaved.status, JSON.stringify(mirrorSaved.body)).toBe(200);
      expect(mirrorSaved.body.enrollment).toMatchObject({ status: 'pending', v2: true });
      expect(await ctx.sql`SELECT 1 FROM oa_face_enrollments WHERE staff_id = ${a.id}`).toHaveLength(0);
    });
    await checkStep('提交：拍好的三帧、待审核、记同意与特征（加密）；同一人同时只有一份待审核；原样重提返回原来那份；别人重提不了', async () => {
      expect((await me(a)).status).toBe('none');
      const live = await enrollLive(a);
      const first = { r: live.r, clientKey: live.body.clientKey, photoIds: undefined };
      expect(live.cap.result).toMatchObject({ liveness: 'pass', blocked: false });
      expect(first.r.status, JSON.stringify(first.r.body)).toBe(200);
      const saved = first.r.body as FaceEnrollSaved;
      expect(saved.enrollment).toMatchObject({ status: 'pending', staffId: a.id, v2: true, quality: { minPairSimilarity: 1 } });
      expect(saved.enrollment.photos).toHaveLength(3);
      expect(saved.enrollment.quality!.photos.every((p) => p.ok)).toBe(true);
      const feats = await ctx.sql<{ photoNo: number; ciphertext: Buffer }[]>`SELECT photo_no, ciphertext FROM oa_face_features WHERE enrollment_id = ${saved.enrollment.id} ORDER BY photo_no`;
      expect(feats.map((f) => f.photoNo)).toEqual([0, 1, 2]);
      expect(feats[0]!.ciphertext.length).toBe(128 * 4);
      expect((await api<FaceConsentState>(ctx.app, a.cookie, 'GET', '/api/oa/face/consent')).body).toMatchObject({ agreed: true, latest: { kind: 'agree' } });
      expect(saved.enrollment.photos.map((p) => p.fileName)).toEqual(['人脸-正面.jpg', '人脸-稍向左.jpg', '人脸-稍向右.jpg']);
      const again = await api(ctx.app, a.cookie, 'POST', '/api/oa/face/enroll', live.body);
      expect(again.body).toMatchObject({ replayed: true, enrollment: { id: saved.enrollment.id } });
      expect((await api(ctx.app, b.cookie, 'POST', '/api/oa/face/enroll', live.body)).status).toBe(403);
      // 同一次拍摄换个编号再交：已经用过
      expect(code(await api(ctx.app, a.cookie, 'POST', '/api/oa/face/enroll', { ...live.body, clientKey: randomUUID() }))).toBe('FACE_PENDING');
      expect(code((await enrollLive(a)).r)).toBe('FACE_PENDING');
      expect((await ctx.sql`SELECT enrollment_id FROM oa_face_challenges WHERE id = ${live.cap.challenge.id}`)[0]!.enrollmentId).toBe(saved.enrollment.id);
      expect((await me(a)).status).toBe('pending');
      const url = saved.enrollment.photos[0]!.url;
      expect((await api(ctx.app, a.cookie, 'GET', url)).status).toBe(200);
      expect((await api(ctx.app, ctx.owner, 'GET', url)).status).toBe(200);
      expect((await api(ctx.app, b.cookie, 'GET', url)).status).toBe(404);
      expect((await api(ctx.app, a.cookie, 'GET', '/api/oa/face/enrollments')).status).toBe(403);
    });
    await checkStep('退回要原因、发通知；重新提交后通过；再交一份新的，通过时旧的记 replaced', async () => {
      const pending = ((await api(ctx.app, ctx.owner, 'GET', '/api/oa/face/enrollments?status=pending')).body as FaceEnrollmentPage).items;
      const mine = pending.find((x) => x.staffId === a.id)!;
      expect((await review(mine.id, { decision: 'reject' })).status).toBe(400);
      const key = randomUUID();
      let r = await review(mine.id, { decision: 'reject', note: '照片太暗' }, key);
      expect(r.body).toMatchObject({ replayed: false, enrollment: { status: 'rejected', reviewNote: '照片太暗' } });
      expect((await review(mine.id, { decision: 'reject', note: '照片太暗' }, key)).body).toMatchObject({ replayed: true });
      expect(code(await review(mine.id, { decision: 'reject', note: '换了原因' }, key))).toBe('IDEMPOTENCY_CONFLICT');
      expect((await api(ctx.app, ctx.owner, 'GET', `/api/erp/ops/${key}?type=oa_face_review`)).body).toMatchObject({ found: true, refId: mine.id });
      const late = randomUUID();
      expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/ops/${late}/abandon`, { type: 'oa_face_review', summary: '人脸审核' })).status).toBe(200);
      expect(code(await review(mine.id, { decision: 'approve' }, late))).toBe('OP_ABANDONED');
      expect((await review(mine.id, { decision: 'reject', note: '照片太暗' })).status).toBe(200);
      expect(code(await review(mine.id, { decision: 'approve' }))).toBe('FACE_REVIEWED');
      const n = (await api(ctx.app, a.cookie, 'GET', '/api/oa/notifications?status=unread')).body as NotificationPage;
      expect(n.items[0]).toMatchObject({ title: '人脸录入被退回', link: '/oa/face' });
      expect((await me(a)).status).toBe('rejected');

      // 已同意过当前版本：提交不用再带同意书版本
      const second = (await enroll(a, randomUUID(), undefined, false)).r.body as FaceEnrollSaved;
      r = await review(second.enrollment.id, { decision: 'approve' });
      expect(r.body).toMatchObject({ enrollment: { status: 'approved' } });
      expect((await me(a)).status).toBe('approved');
      const third = (await enroll(a)).r.body as FaceEnrollSaved;
      expect(await me(a)).toMatchObject({ status: 'approved', approved: { id: second.enrollment.id }, latest: { id: third.enrollment.id } });
      await review(third.enrollment.id, { decision: 'approve' });
      expect((await ctx.sql`SELECT status FROM oa_face_enrollments WHERE id = ${second.enrollment.id}`)[0]!.status).toBe('replaced');
      expect((await me(a)).approved!.id).toBe(third.enrollment.id);
      expect((await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'oa_face_reviewed'`).length).toBe(3);
    });
    await checkStep('打卡 · 试运行：没刷脸拒绝、没通过录入拒绝；对不上照常打卡记「对不上」；刷脸通过挂上画面；拍摄不能用两次', async () => {
      expect(code(await punch(a))).toBe('FACE_REQUIRED');
      expect(code(await punch(b, { faceImageId: await upload(b, 'b.jpg') }))).toBe('FACE_NOT_ENROLLED');
      // 自拍（员工小程序旧版）：试运行期间对不上照常打卡
      let r = await punch(a, { faceImageId: await upload(a, 'mismatch.jpg') });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect((r.body as PunchResult).punch).toMatchObject({ faceResult: 'mismatch', faceScore: 0, faceLiveness: 'none' });
      expect(code(await punch(a, { faceImageId: await upload(b, 'b2.jpg') }))).toBe('ATTACHMENT_INVALID');
      const selfie = await upload(a, '自拍.jpg');
      r = await punch(a, { faceImageId: selfie });
      expect((r.body as PunchResult).punch).toMatchObject({ faceResult: 'pass', faceScore: 1, faceLiveness: 'none', facePhoto: { id: selfie } });
      expect(code(await punch(a, { faceImageId: selfie }))).toBe('ATTACHMENT_INVALID');

      // 刷脸（不转头）：前后是本人 → 通过；没有动作活体（none）
      const ok = await capture(a, 'punch');
      expect(ok.result).toMatchObject({ faceResult: 'pass', liveness: 'none', blocked: false });
      // 同一个挑战再交：返回原来的结果
      const replay = await api<FaceChallengeResult>(ctx.app, a.cookie, 'POST', `/api/oa/face/challenge/${ok.challenge.id}/frames`, { frames: [frame('start', 0), frame('end', 0)] });
      expect(replay.body).toMatchObject({ faceResult: 'pass' });
      // 别人拿不到
      expect((await api(ctx.app, b.cookie, 'POST', `/api/oa/face/challenge/${ok.challenge.id}/frames`, { frames: [frame('start', 0), frame('end', 0)] })).status).toBe(404);
      expect(code(await punch(b, { faceChallengeId: ok.challenge.id }))).toBe('FACE_NOT_ENROLLED');
      r = await punch(a, { faceChallengeId: ok.challenge.id });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const res = r.body as PunchResult;
      expect(res.punch).toMatchObject({ faceResult: 'pass', faceLiveness: 'none', faceScore: 1 });
      expect(res.punch.facePhoto).not.toBeNull();
      expect((await api(ctx.app, ctx.owner, 'GET', res.punch.facePhoto!.url)).status).toBe(200);
      expect((await api(ctx.app, b.cookie, 'GET', res.punch.facePhoto!.url)).status).toBe(404);
      expect(code(await punch(a, { faceChallengeId: ok.challenge.id }))).toBe('FACE_CHALLENGE_USED');
      // 没交帧的、录入用的拍摄不能打卡
      const bare = (await api<FaceChallenge>(ctx.app, a.cookie, 'POST', '/api/oa/face/challenge', { purpose: 'punch' })).body;
      expect(code(await punch(a, { faceChallengeId: bare.id }))).toBe('FACE_CHALLENGE_INVALID');
      expect(code(await punch(a, { faceChallengeId: (await capture(a, 'enroll')).challenge.id }))).toBe('FACE_CHALLENGE_INVALID');

      // 不是本人：试运行照常打卡，记「对不上」
      const other = await capture(a, 'punch', { other: true });
      expect(other.result).toMatchObject({ faceResult: 'mismatch', blocked: false });
      r = await punch(a, { faceChallengeId: other.challenge.id });
      expect((r.body as PunchResult).punch).toMatchObject({ faceResult: 'mismatch' });
      const today = (await api(ctx.app, a.cookie, 'GET', '/api/oa/attendance/today')).body as PunchToday;
      expect(today).toMatchObject({ face: 'approved', faceOptedOut: false });
    });
    await checkStep('打卡 · 拦：对不上、没看清脸拒绝；一张自拍对上了也只记待人工核对；同一天连续 3 次没过提醒人事', async () => {
      await setRules(true);
      const other = await capture(a, 'punch', { other: true });
      expect(other.result).toMatchObject({ faceResult: 'mismatch', blocked: true });
      expect(code(await punch(a, { faceChallengeId: other.challenge.id }))).toBe('FACE_MISMATCH');
      const two = await capture(a, 'punch', { faces: 2 });
      expect(two.result).toMatchObject({ faceResult: 'mismatch', blocked: true });
      expect(two.result.message).toContain('没看清脸');
      expect(code(await punch(a, { faceImageId: await upload(a, 'mismatch2.jpg') }))).toBe('FACE_MISMATCH');
      const r = await punch(a, { faceImageId: await upload(a, '自拍3.jpg') });
      expect((r.body as PunchResult).punch).toMatchObject({ faceResult: 'pending', faceLiveness: 'none' });
      // 今天连续没过：试运行那次对不上、这里对不上、没看清脸 = 3 次，提醒一次；再没过（第 4 次）不再发
      await capture(a, 'punch', { other: true });
      const n = (await api(ctx.app, hr.cookie, 'GET', '/api/oa/notifications?status=unread')).body as NotificationPage;
      expect(n.items.filter((x) => x.title === '刷脸连续没通过')).toHaveLength(1);
      expect(n.items.find((x) => x.title === '刷脸连续没通过')!.body).toContain('face_a');
      // 拦的时候对上了照常通过（打卡不要转头）
      const ok = await capture(a, 'punch');
      expect((await punch(a, { faceChallengeId: ok.challenge.id })).body).toMatchObject({ punch: { faceResult: 'pass' } });
      await setRules(false);
    });
    await checkStep('「同一天」按门店的日子：昨天夜里没过的不算，今天凌晨没过的要算', async () => {
      // 没读的同一种提醒只更新那一条：先标成已读，看这一段有没有新发
      const read = () => ctx.sql`UPDATE oa_notifications SET read_at = now() WHERE ref_type = 'oa_face_fail' AND read_at IS NULL`;
      const reminded = async () => (await ctx.sql`SELECT 1 FROM oa_notifications WHERE staff_id = ${hr.id} AND ref_type = 'oa_face_fail' AND read_at IS NULL`).length;
      // 前面那些拍摄挪到几天以前，从零数起；今天零点前后各放两次没过的
      const earlier = () => ctx.sql`UPDATE oa_face_challenges SET analyzed_at = analyzed_at - interval '5 days' WHERE staff_id = ${a.id}`;
      const midnight = zonedTime(todayIn(ctx.config.timezone), 0, 0, ctx.config.timezone).getTime();
      const failedTwiceAt = async (at: number) => {
        for (const id of [randomUUID(), randomUUID()])
          await ctx.sql`
            INSERT INTO oa_face_challenges (id, staff_id, purpose, actions, expires_at, analyzed_at, face_result)
            VALUES (${id}, ${a.id}, 'punch', '{}', ${new Date(at)}, ${new Date(at)}, 'mismatch')`;
      };
      for (const [at, want] of [
        [midnight - 60_000, 0],
        [midnight + 1000, 1],
      ] as const) {
        await read();
        await earlier();
        await failedTwiceAt(at);
        await capture(a, 'punch', { other: true });
        expect(await reminded(), new Date(at).toISOString()).toBe(want);
      }
    });
  });

  test('授权选择、结果查回与重复操作', async ({ step: checkStep }) => {
    await checkStep('不同意：要人脸的组改用自拍、记待人工核对；撤回同意：停用录入、删特征与录入照片', async () => {
      const declined = (await api<FaceConsentState>(ctx.app, b.cookie, 'POST', '/api/oa/face/consent', { kind: 'decline', version: FACE_CONSENT_VERSION })).body;
      expect(declined).toMatchObject({ agreed: false, optedOut: true, latest: { kind: 'decline' } });
      expect(code(await punch(b))).toBe('FACE_REQUIRED');
      // 定位 + 自拍：考勤组不要 GPS 也要带定位（Codex 安全审查 54c65f6）
      expect(code(await punch(b, { faceImageId: await upload(b, 'b3-no-gps.jpg') }))).toBe('LOCATION_REQUIRED');
      const r = await punch(b, { faceImageId: await upload(b, 'b3.jpg'), lat: 22.54, lng: 114.05, accuracy: 20 });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect((r.body as PunchResult).punch).toMatchObject({ faceResult: 'pending' });
      expect(((await api(ctx.app, b.cookie, 'GET', '/api/oa/attendance/today')).body as PunchToday).faceOptedOut).toBe(true);
      // 网页提交录入要先同意（不同意以后带同意书版本提交 = 重新同意）
      expect(code((await enroll(b, randomUUID(), undefined, false)).r)).toBe('FACE_CONSENT_REQUIRED');

      const approvedId = (await me(a)).approved!.id;
      const photoCount = async () => (await ctx.sql`SELECT 1 FROM oa_attachments WHERE ref_type = 'oa_face' AND ref_id IN (SELECT id FROM oa_face_enrollments WHERE staff_id = ${a.id})`).length;
      expect(await photoCount()).toBeGreaterThan(0);
      const revoked = (await api<FaceConsentState>(ctx.app, a.cookie, 'POST', '/api/oa/face/consent', { kind: 'revoke', version: FACE_CONSENT_VERSION })).body;
      expect(revoked).toMatchObject({ optedOut: true, latest: { kind: 'revoke' } });
      expect((await ctx.sql`SELECT status FROM oa_face_enrollments WHERE id = ${approvedId}`)[0]!.status).toBe('revoked');
      expect(await ctx.sql`SELECT 1 FROM oa_face_features WHERE staff_id = ${a.id}`).toHaveLength(0);
      expect(await photoCount()).toBe(0);
      expect((await me(a)).status).toBe('none');
      // 同意记录只追加
      await expect(ctx.sql`DELETE FROM oa_face_consents WHERE staff_id = ${a.id}`).rejects.toThrow();
      expect((await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'oa_face_consent'`).length).toBeGreaterThanOrEqual(2);
    });
    await checkStep('保留期：录入照片审核通过 30 天后删、留特征；换下的 30 天后连特征删；打卡画面 90 天；离职的停用', async () => {
      // b 重新同意、录入、通过
      const sb = (await enroll(b)).r.body as FaceEnrollSaved;
      await review(sb.enrollment.id, { decision: 'approve' });
      await ctx.sql`UPDATE oa_face_enrollments SET reviewed_at = now() - interval '31 days' WHERE id = ${sb.enrollment.id}`;
      await ctx.sql`UPDATE oa_attachments SET bound_at = now() - interval '91 days' WHERE ref_type = 'oa_punch_face'`;
      let run = await runFaceRetention(ctx.sql);
      expect(run.photos).toBe(3);
      expect(run.punchPhotos).toBeGreaterThan(0);
      expect(await ctx.sql`SELECT 1 FROM oa_face_features WHERE enrollment_id = ${sb.enrollment.id}`).toHaveLength(3);
      // 照片删了：打卡照样能比（用特征）
      const r = await punch(b, { faceChallengeId: (await capture(b, 'punch')).challenge.id });
      expect((r.body as PunchResult).punch).toMatchObject({ faceResult: 'pass', faceLiveness: 'none' });
      // 离职：当天停用；30 天后连特征删
      await ctx.sql`UPDATE staff SET active = false WHERE id = ${b.id}`;
      run = await runFaceRetention(ctx.sql);
      expect(run.revoked).toBe(1);
      expect((await ctx.sql`SELECT status FROM oa_face_enrollments WHERE id = ${sb.enrollment.id}`)[0]!.status).toBe('revoked');
      await ctx.sql`UPDATE oa_face_enrollments SET reviewed_at = now() - interval '31 days' WHERE id = ${sb.enrollment.id}`;
      run = await runFaceRetention(ctx.sql);
      expect(run.features).toBe(3);
      await ctx.sql`UPDATE staff SET active = true WHERE id = ${b.id}`;
    });
    await checkStep('补算特征：落库前拿人脸锁、核对同意没撤回（Codex 审查 54c65f6）', async () => {
      const c = await hire('face_c', 'front.staff');
      const sc = (await enrollLive(c)).r.body as FaceEnrollSaved;
      await review(sc.enrollment.id, { decision: 'approve' });
      // 录入时服务不可用：没有特征
      await ctx.sql`DELETE FROM oa_face_features WHERE enrollment_id = ${sc.enrollment.id}`;
      // 补算的时候员工撤回了同意（这里只记撤回、不走删除，模拟两边同时进行）：不写回特征
      await ctx.sql`INSERT INTO oa_face_consents (staff_id, kind, version, text_sha256, channel) VALUES (${c.id}, 'revoke', ${FACE_CONSENT_VERSION}, ${'0'.repeat(64)}, 'web')`;
      expect(await enrolledFeatures(ctx.sql, ctx.config, c.id)).toEqual({ kind: 'none' });
      expect(await ctx.sql`SELECT 1 FROM oa_face_features WHERE enrollment_id = ${sc.enrollment.id}`).toHaveLength(0);
      // 重新同意以后照常补算、存上
      await ctx.sql`INSERT INTO oa_face_consents (staff_id, kind, version, text_sha256, channel) VALUES (${c.id}, 'agree', ${FACE_CONSENT_VERSION}, ${'0'.repeat(64)}, 'web')`;
      expect((await enrolledFeatures(ctx.sql, ctx.config, c.id)).kind).toBe('ok');
      expect(await ctx.sql`SELECT 1 FROM oa_face_features WHERE enrollment_id = ${sc.enrollment.id}`).toHaveLength(3);
    });
    await checkStep('查回、作废只能是自己的录入编号', async () => {
      await api(ctx.app, hr.cookie, 'POST', '/api/oa/face/consent', { kind: 'agree', version: FACE_CONSENT_VERSION });
      const mine = await enroll(hr);
      expect(mine.r.status, JSON.stringify(mine.r.body)).toBe(200);
      expect((await api(ctx.app, hr.cookie, 'GET', `/api/erp/ops/${mine.clientKey}?type=oa_face_enroll`)).body).toMatchObject({ found: true });
      expect((await api(ctx.app, a.cookie, 'GET', `/api/erp/ops/${mine.clientKey}?type=oa_face_enroll`)).status).toBe(403);
    });
    await checkStep('审核列表：按姓名或登录名找；每页 50 份，带 before 翻到更早的；旧流程的标出来', async () => {
      const ids: number[] = [];
      for (let i = 0; i < 55; i += 1) {
        const e = await hire(`face_many_${i}`, 'front.staff');
        const [row] = await ctx.sql<{ id: number }[]>`
        INSERT INTO oa_face_enrollments (staff_id, status, reviewed_by, reviewed_at) VALUES (${e.id}, 'approved', ${e.id}, now()) RETURNING id`;
        ids.push(Number(row!.id));
      }
      const first = (await api(ctx.app, ctx.owner, 'GET', '/api/oa/face/enrollments?status=approved')).body as FaceEnrollmentPage;
      expect(first.items).toHaveLength(50);
      expect(first.nextBefore).not.toBeNull();
      const second = (await api(ctx.app, ctx.owner, 'GET', `/api/oa/face/enrollments?status=approved&before=${first.nextBefore}`)).body as FaceEnrollmentPage;
      const all = new Set([...first.items, ...second.items].map((x) => x.id));
      for (const id of ids) expect(all.has(id)).toBe(true);
      expect(second.nextBefore).toBeNull();
      const found = (await api(ctx.app, ctx.owner, 'GET', '/api/oa/face/enrollments?status=approved&q=face_many_7')).body as FaceEnrollmentPage;
      expect(found.items.map((x) => x.staffName).sort()).toEqual(['face_many_7']);
      expect(found.items[0]).toMatchObject({ v2: false, quality: null });
      expect(((await api(ctx.app, ctx.owner, 'GET', '/api/oa/face/enrollments?status=approved&q=%25')).body as FaceEnrollmentPage).items).toEqual([]);
    });
    await checkStep('批量通过、批量退回（店主 2026-12-08）：一个操作编号；只动待审核的、别的跳过写明；退回原因员工看得到、能重新录入', async () => {
      const [c1, c2, c3] = [await hire('face_batch_1', 'front.staff'), await hire('face_batch_2', 'front.staff'), await hire('face_batch_3', 'front.staff')];
      const insert = async (staffId: number, status: 'pending' | 'approved') =>
        Number(
          (
            await ctx.sql<
              { id: number }[]
            >`INSERT INTO oa_face_enrollments (staff_id, status, reviewed_by, reviewed_at) VALUES (${staffId}, ${status}, ${status === 'approved' ? staffId : null}, ${status === 'approved' ? new Date() : null}) RETURNING id`
          )[0]!.id,
        );
      const old1 = await insert(c1.id, 'approved');
      const [e1, e2, e3] = [await insert(c1.id, 'pending'), await insert(c2.id, 'pending'), await insert(c3.id, 'pending')];
      const batch = (body: object, clientKey: string = randomUUID(), who = ctx.owner) =>
        api(ctx.app, who, 'POST', '/api/oa/face/enrollments/review-batch', { clientKey, storeId: DEFAULT_STORE_ID, ...body });

      expect((await batch({ decision: 'approve', ids: [e1] }, randomUUID(), c1.cookie)).status).toBe(403);
      expect((await batch({ decision: 'reject', ids: [e1] })).status).toBe(400);
      expect((await batch({ decision: 'approve', ids: [] })).status).toBe(400);
      expect((await batch({ decision: 'approve', ids: [e1, e1] })).status).toBe(400);

      // 通过两份：旧的那份记 replaced，各发通知、各记审计
      const key = randomUUID();
      const ok = await batch({ decision: 'approve', ids: [e2, e1] }, key);
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(ok.body).toMatchObject({
        done: 2,
        replayed: false,
        skipped: [],
        reviewed: [
          { id: e1, staffName: 'face_batch_1' },
          { id: e2, staffName: 'face_batch_2' },
        ],
      });
      expect((await ctx.sql`SELECT status FROM oa_face_enrollments WHERE id = ${old1}`)[0]!.status).toBe('replaced');
      expect((await me(c2)).status).toBe('approved');
      expect(((await api(ctx.app, c1.cookie, 'GET', '/api/oa/notifications?status=unread')).body as NotificationPage).items[0]).toMatchObject({ title: '人脸录入已通过' });
      expect((await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'oa_face_reviewed' AND (detail->>'batch')::boolean`).length).toBe(2);
      // 原样重提返回「已经提交过」，换了内容拒绝；查回按批量的类型
      expect((await batch({ decision: 'approve', ids: [e1, e2] }, key)).body).toMatchObject({ done: 2, replayed: true });
      expect(code(await batch({ decision: 'approve', ids: [e1] }, key))).toBe('IDEMPOTENCY_CONFLICT');
      expect((await api(ctx.app, ctx.owner, 'GET', `/api/erp/ops/${key}?type=oa_face_review_batch`)).body).toMatchObject({ found: true, refId: 2 });
      expect((await api(ctx.app, ctx.owner, 'GET', `/api/erp/ops/${key}?type=oa_face_review`)).status).toBe(409);
      const late = randomUUID();
      expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/ops/${late}/abandon`, { type: 'oa_face_review_batch', summary: '批量人脸审核' })).status).toBe(200);
      expect(code(await batch({ decision: 'approve', ids: [e3] }, late))).toBe('OP_ABANDONED');
      expect((await ctx.sql`SELECT status FROM oa_face_enrollments WHERE id = ${e3}`)[0]!.status).toBe('pending');

      // 退回：已经处理过的、不存在的跳过；退回原因员工看得到，能重新录入
      const rj = await batch({ decision: 'reject', ids: [e2, e3, 99_999_999], note: '不是本人' });
      expect(rj.body).toMatchObject({
        done: 1,
        reviewed: [{ id: e3 }],
        skipped: [
          { id: e2, staffName: 'face_batch_2', reason: '已经被处理过了' },
          { id: 99_999_999, staffName: null, reason: '不在这家门店或不存在' },
        ],
      });
      expect(await me(c3)).toMatchObject({ status: 'rejected', latest: { id: e3, reviewNote: '不是本人' } });
      expect(((await api(ctx.app, c3.cookie, 'GET', '/api/oa/notifications?status=unread')).body as NotificationPage).items[0]).toMatchObject({
        title: '人脸录入被退回',
        body: '原因：不是本人；请重新录入',
      });
      const again = await enroll(c3);
      expect(again.r.status, JSON.stringify(again.r.body)).toBe(200);
      expect((await me(c3)).status).toBe('pending');
    });

    // 重点观察：批量人脸审核的请求摘要不带门店；到期 2027-03-09；来源 Issue #332 oa-face-review-batch-hash-omits-store-id
    await checkStep('同一个操作编号换一家店提交不算原样重提（基线 #332）：请求摘要带门店', async () => {
      const entity = await api(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: '人脸二店主体' });
      const store = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'FC', name: '人脸二店', entityId: entity.body.id })).body.id as number;
      const send = (storeId: number, key: string) => api(ctx.app, ctx.owner, 'POST', '/api/oa/face/enrollments/review-batch', { clientKey: key, storeId, decision: 'approve', ids: [99_999_998] });
      const key = randomUUID();
      expect((await send(DEFAULT_STORE_ID, key)).body).toMatchObject({ done: 0, replayed: false });
      expect((await send(DEFAULT_STORE_ID, key)).body).toMatchObject({ replayed: true });
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: store })).status).toBe(200);
      try {
        expect(code(await send(store, key))).toBe('IDEMPOTENCY_CONFLICT');
      } finally {
        expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: DEFAULT_STORE_ID })).status).toBe(200);
      }
    });
  });
});
