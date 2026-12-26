// 员工小程序 1.6.0：人脸录入与要人脸的打卡（店主 2026-11-30「员工个人功能都放进小程序」，docs/STAFF_MP.md 第 11.2 节）。
// 员工小程序端口放行「我的人脸」「提交录入」，审核留在后台；规则全在门店系统（faces.ts、punches.ts）：
//   · 「我是谁」给「人脸录入」入口；看得到自己的状态；交 3 张照片（走附件上传）带操作编号，原样重提回原来那一份；等审核时不能再交；
//   · 后台通过以后，要人脸的考勤组在小程序上打卡：没自拍拒绝、自拍对不上拒绝、对上了记「人脸通过」；
//   · 画面横着存的手机（华为 Pura 70 Pro 等）：录入与刷脸打卡转正再认（docs/FACE_V2.md 第 10.7 节）；
//   · 「结果待确认」以后原样重提被拒时，小程序能作废人脸录入的原编号；审核、停用、比对服务状态不放行。

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FaceEnrollSaved, MyFace, PunchResult } from '../src/shared/oa';
import { DEFAULT_STORE_ID } from '../src/server/lib/store-context';
import { buildStaffMpApp } from '../src/server/modules/staffmp';
import { api, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let staffApp: FastifyInstance;
let token = '';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

async function s<T = any>(method: 'GET' | 'POST', url: string, tk?: string | null, payload?: unknown) {
  const res = await staffApp.inject({ method, url, headers: tk ? { authorization: `Bearer ${tk}` } : {}, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: res.statusCode, body: res.json() as T };
}
const upload = async (fileName: string) => {
  const r = await s<{ id: number }>('POST', '/api/staffmp/oa/attachments', token, { clientKey: randomUUID(), fileName, mime: 'image/jpeg', data: JPEG.toString('base64') });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id;
};

beforeAll(async () => {
  ctx = await setup();
  staffApp = await buildStaffMpApp(ctx.sql, ctx.config, { code2session: async () => 'openid-x', openCacheMs: 0 });
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username: 'mp_face', displayName: '小脸', position: 'front.staff', password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = 'mp_face'`;
  const g = await api(ctx.app, ctx.owner, 'POST', '/api/oa/attendance/groups', {
    clientKey: randomUUID(),
    storeId: DEFAULT_STORE_ID,
    name: '要人脸的组',
    gpsRequired: false,
    faceRequired: true,
    memberIds: [(r.body as { id: number }).id],
  });
  expect(g.status, JSON.stringify(g.body)).toBe(201);
  const login = await s<{ token: string; me: { entries: string[] } }>('POST', '/api/staffmp/auth/login', null, { username: 'mp_face', password: PASSWORD });
  expect(login.status).toBe(200);
  expect(login.body.me.entries).toContain('face');
  token = login.body.token;
});

afterAll(async () => {
  await staffApp?.close();
  await ctx?.close();
});

describe('员工小程序 1.6.0：人脸录入与要人脸的打卡', () => {
  it('还没录：打卡要先录人脸；交 3 张等审核，原样重提回原来那一份，等审核时不能再交', async () => {
    expect((await s<MyFace>('GET', '/api/staffmp/oa/face/me', token)).body.status).toBe('none');
    const noFace = await s('POST', '/api/staffmp/oa/attendance/punch', token, { clientKey: randomUUID(), storeId: DEFAULT_STORE_ID, faceImageId: await upload('自拍.jpg') });
    expect(noFace.body.error.code).toBe('FACE_NOT_ENROLLED');

    const body = { clientKey: randomUUID(), photoIds: [await upload('人脸-正面.jpg'), await upload('人脸-稍向左.jpg'), await upload('人脸-稍向右.jpg')] };
    const first = await s<FaceEnrollSaved>('POST', '/api/staffmp/oa/face/enroll', token, body);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body).toMatchObject({ replayed: false, enrollment: { status: 'pending' } });
    const again = await s<FaceEnrollSaved>('POST', '/api/staffmp/oa/face/enroll', token, body);
    expect([again.body.replayed, again.body.enrollment.id]).toEqual([true, first.body.enrollment.id]);
    expect((await s<MyFace>('GET', '/api/staffmp/oa/face/me', token)).body.status).toBe('pending');
    const second = await s('POST', '/api/staffmp/oa/face/enroll', token, { clientKey: randomUUID(), photoIds: [await upload('a.jpg'), await upload('b.jpg'), await upload('c.jpg')] });
    expect(second.body.error.code).toBe('FACE_PENDING');

    // 人事在后台通过（审核不在小程序上）
    const ok = await api(ctx.app, ctx.owner, 'POST', `/api/oa/face/enrollments/${first.body.enrollment.id}/review`, { clientKey: randomUUID(), storeId: DEFAULT_STORE_ID, decision: 'approve' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await s<MyFace>('GET', '/api/staffmp/oa/face/me', token)).body.status).toBe('approved');
  });

  it('通过以后：没自拍拒绝、对不上拒绝，对上了记「人脸通过」并挂上自拍', async () => {
    const punch = (extra: object) => s<PunchResult>('POST', '/api/staffmp/oa/attendance/punch', token, { clientKey: randomUUID(), storeId: DEFAULT_STORE_ID, device: 'staffmp', ...extra });
    expect(((await punch({})).body as any).error.code).toBe('FACE_REQUIRED');
    // 人脸 2.0 试运行（只记录不拦）：对不上照常打卡、记「人脸对不上」；没有活体
    const miss = await punch({ faceImageId: await upload('mismatch.jpg') });
    expect(miss.body.punch).toMatchObject({ faceResult: 'mismatch', faceLiveness: 'none' });
    const selfie = await upload('打卡自拍.jpg');
    const r = await punch({ faceImageId: selfie });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    expect(r.body.punch).toMatchObject({ faceResult: 'pass', faceLiveness: 'none', facePhoto: { id: selfie } });
    // 改成「拦」：对不上拒绝；对上了因为没有活体只记待人工核对
    await api(ctx.app, ctx.owner, 'PUT', '/api/oa/face/rules', { enforce: true, threshold: 0.363 });
    expect(((await punch({ faceImageId: await upload('mismatch2.jpg') })).body as any).error.code).toBe('FACE_MISMATCH');
    expect((await punch({ faceImageId: await upload('打卡自拍2.jpg') })).body.punch).toMatchObject({ faceResult: 'pending' });
    await api(ctx.app, ctx.owner, 'PUT', '/api/oa/face/rules', { enforce: false, threshold: 0.363 });
  });

  it('人脸 2.0：小程序旧版提交录入记一条小程序的同意；同意书、刷脸接口放行', async () => {
    const [c] = await ctx.sql<{ kind: string; version: string; channel: string }[]>`
      SELECT c.kind, c.version, c.channel FROM oa_face_consents c JOIN staff s ON s.id = c.staff_id WHERE s.username = 'mp_face' ORDER BY c.id LIMIT 1`;
    expect(c).toMatchObject({ kind: 'agree', version: 'staffmp-1.6.0', channel: 'staffmp' });
    expect((await s('GET', '/api/staffmp/oa/face/consent', token)).body).toMatchObject({ agreed: false, latest: { version: 'staffmp-1.6.0' } });
    // 刷脸打卡：直接刷，不转头；动态录入：左右转头
    const ch = await s<{ id: string; purpose: string; actions: string[] }>('POST', '/api/staffmp/oa/face/challenge', token, {});
    expect(ch.status, JSON.stringify(ch.body)).toBe(200);
    expect(ch.body).toMatchObject({ purpose: 'punch', actions: [] });
    const en = await s<{ purpose: string; actions: string[] }>('POST', '/api/staffmp/oa/face/challenge', token, { purpose: 'enroll' });
    expect(en.body.purpose).toBe('enroll');
    expect([...en.body.actions].sort()).toEqual(['left', 'right']);
  });

  // 店主 2026-12-25：华为 Pura 70 Pro 人脸录入一直「没看清正脸」（docs/FACE_V2.md 第 10.7 节）
  it('画面横着存的手机：录入、刷脸打卡都转正再认，留给人事看的照片是正的；网页交来的不转', async () => {
    const hired = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username: 'mp_side', displayName: '小横', position: 'front.staff', password: PASSWORD });
    expect(hired.status, JSON.stringify(hired.body)).toBe(201);
    await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = 'mp_side'`;
    const tk = (await s<{ token: string }>('POST', '/api/staffmp/auth/login', null, { username: 'mp_side', password: PASSWORD })).body.token;
    /** 横着存的一帧（turned：要这样转才正；没让转正就找不到脸，engine.ts 的模拟） */
    const sideways = (step: 'start' | 'end' | number, u: number) => {
      const mock = { turned: 6, faces: [{ box: { x: 120, y: 160, w: 240, h: 300 }, score: 0.95, landmarks: [] }], main: { sharpness: 120, brightness: 130, pose: { u, v: 0.55 } } };
      return { step, data: Buffer.from(JSON.stringify({ mock })).toString('base64') };
    };
    const shot = (actions: string[]) => [sideways('start', 0), ...actions.map((act, i) => sideways(i, act === 'left' ? 0.22 : -0.22)), sideways('end', 0.01)];
    const stored = (ids: number[]) => ctx.sql<{ data: Buffer }[]>`SELECT data FROM oa_attachments WHERE id = ANY(${ids}) ORDER BY id`;

    const consent = (await s<{ version: string }>('GET', '/api/staffmp/oa/face/consent', tk)).body;
    expect((await s('POST', '/api/staffmp/oa/face/consent', tk, { kind: 'agree', version: consent.version })).status).toBe(200);
    const en = (await s<{ id: string; actions: string[] }>('POST', '/api/staffmp/oa/face/challenge', tk, { purpose: 'enroll' })).body;
    const judged = await s('POST', `/api/staffmp/oa/face/challenge/${en.id}/frames`, tk, { frames: shot(en.actions), device: 'staffmp HUAWEI', captureMode: 'timer' });
    expect(judged.body, JSON.stringify(judged.body)).toMatchObject({ faceResult: 'pass', liveness: 'pass', blocked: false });
    const [row] = await ctx.sql<{ detail: { frames: { turned: number | null }[]; photoIds: number[] } }[]>`SELECT detail FROM oa_face_challenges WHERE id = ${en.id}`;
    expect(row!.detail.frames.map((f) => f.turned)).toEqual([6, 6, 6, 6]);
    const photos = await stored(row!.detail.photoIds);
    expect(photos).toHaveLength(3);
    for (const p of photos) expect(JSON.parse(p.data.toString('utf8')).mock).not.toHaveProperty('turned');

    // 提交时按存下的照片再量一遍：正的，不打回
    const saved = await s<FaceEnrollSaved>('POST', '/api/staffmp/oa/face/enroll', tk, { clientKey: randomUUID(), captureId: en.id, consentVersion: consent.version });
    expect(saved.body, JSON.stringify(saved.body)).toMatchObject({ enrollment: { status: 'pending' } });
    const approve = { clientKey: randomUUID(), storeId: DEFAULT_STORE_ID, decision: 'approve' };
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/oa/face/enrollments/${saved.body.enrollment.id}/review`, approve)).status).toBe(200);

    const pu = (await s<{ id: string }>('POST', '/api/staffmp/oa/face/challenge', tk, {})).body;
    expect((await s('POST', `/api/staffmp/oa/face/challenge/${pu.id}/frames`, tk, { frames: shot([]) })).body).toMatchObject({ faceResult: 'pass' });
    const [punched] = await ctx.sql<{ photoId: number }[]>`SELECT photo_id FROM oa_face_challenges WHERE id = ${pu.id}`;
    expect(JSON.parse((await stored([Number(punched!.photoId)]))[0]!.data.toString('utf8')).mock).not.toHaveProperty('turned');

    // 网页自己把画面画成正的：横着的照旧当没看清
    const web = (await api<{ id: string; actions: string[] }>(ctx.app, ctx.owner, 'POST', '/api/oa/face/challenge', { purpose: 'enroll' })).body;
    const webResult = await api<{ message: string }>(ctx.app, ctx.owner, 'POST', `/api/oa/face/challenge/${web.id}/frames`, { frames: shot(web.actions) });
    expect(webResult.body).toMatchObject({ blocked: true });
    expect(webResult.body.message).toContain('没看清正脸');
  });

  it('作废人脸录入的原编号；审核、停用、比对服务状态不放行', async () => {
    const fenced = await s('POST', `/api/staffmp/ops/${randomUUID()}/abandon`, token, { type: 'oa_face_enroll' });
    expect(fenced.status, JSON.stringify(fenced.body)).toBe(200);
    expect(fenced.body).toMatchObject({ found: false, abandoned: true });
    for (const [method, url] of [
      ['GET', '/api/staffmp/oa/face/status'],
      ['GET', '/api/staffmp/oa/face/enrollments'],
      ['POST', '/api/staffmp/oa/face/enrollments/1/review'],
    ] as const) {
      const r = await s(method, url, token, method === 'POST' ? {} : undefined);
      expect([url, r.status]).toEqual([url, 404]);
    }
  });
});
