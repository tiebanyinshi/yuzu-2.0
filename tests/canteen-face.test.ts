// 食堂刷脸核餐（8.3.87，docs/FACE_V2.md 第 11 节，FV10–FV14）：门口终端交几帧画面，在同意了当前版本、录入已通过、
// 对上了饭堂身份的员工里 1:N 找人；认出来和扫码一样记一笔（方式「刷脸」、记分数，一人一餐一次、原样重提回原来那笔），
// 认不出（没人像、两个人都像、没脸、多张脸）不记；同意旧版、撤回同意的不认；不在开饭时间拒绝；画面不留；结果待确认的确认作废（已记上的回那一笔、没记的作废后原请求不写）。

import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CanteenFaceResult, CanteenTerminalMe, CanteenTerminalPairCode } from '../src/shared/canteen-terminal';
import { FACE_CONSENT_VERSION, type FaceChallenge, type FaceChallengeResult } from '../src/shared/oa-face';
import { buildApp } from '../src/server/app';
import { DEFAULT_STORE_ID } from '../src/server/lib/store-context';
import { modelDir } from '../src/server/face/engine';
import { DET_MODEL_ANYSIZE } from '../src/server/face/worker';
import { pickCandidate } from '../src/server/modules/canteen/face';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

const SECRET = 'canteen-face-secret-0123456789abcdef-0123456789abcdef';
let ctx: TestContext;
let app: FastifyInstance;
type Emp = { id: number; cookie: string; employeeId: number };
let a: Emp;
let b: Emp;
let key: string;
let otherKey: string;

/** 128 维的特征：第 i 维为 1（不同的人互相垂直） */
const axis = (i: number) => Array.from({ length: 128 }, (_, k) => (k === i ? 1 : 0));
const mix = (x: number[], y: number[], wx: number, wy: number) => x.map((v, i) => wx * v + wy * y[i]!);
const A = axis(0);
const B = axis(1);
const NOBODY = axis(7);

/** 模拟模式的一帧（JSON 当画面）：feature 是这张脸的特征 */
const frame = (u: number, feature: number[] | null, opts: { faces?: number; x?: number; extra?: { x: number; w: number }[] } = {}) => {
  const box = { x: opts.x ?? 120, y: 160, w: 240, h: 300 };
  const mock = {
    // extra：画面里另外的脸（后面排队的、并排站的），放在主脸前面——模型给的顺序不一定主脸在前
    faces: [
      ...(opts.extra ?? []).map((e) => ({ box: { x: e.x, y: 120, w: e.w, h: e.w * 1.25 }, score: 0.9, landmarks: [] })),
      ...Array.from({ length: opts.faces ?? 1 }, () => ({ box, score: 0.95, landmarks: [] })),
    ],
    main: (opts.faces ?? 1) ? { sharpness: 120, brightness: 130, pose: { u, v: 0.55 } } : null,
    ...(feature ? { feature } : {}),
  };
  return Buffer.from(JSON.stringify({ mock })).toString('base64');
};
const term = async <T = any>(k: string, method: 'GET' | 'POST', url: string, payload?: unknown) => {
  const res = await app.inject({ method, url, headers: { cookie: `yuzu_canteen_terminal=${k}` }, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: res.statusCode, body: res.json() as T };
};
const faceAt = (k: string, frames: string[], clientKey = randomUUID()) => term<CanteenFaceResult>(k, 'POST', '/api/canteen-terminal/face', { clientKey, frames });
const look = (f: number[]) => [frame(0, f), frame(0.01, null), frame(0.02, f)];
const admin = <T = any>(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => api<T>(app, ctx.owner, method, url, payload);
const atLunch = (day = '2026-12-05') => vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${day}T12:00:00+08:00`) });

/** 新员工：系统账号 + 饭堂身份（对上），同意当前版本、动态录入（特征 f）、人事通过 */
async function staffWithFace(username: string, empNo: string, f: number[]): Promise<Emp> {
  const r = await admin('POST', '/api/staff', { username, displayName: username, position: 'front.staff', password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const id = (r.body as { id: number }).id;
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE id = ${id}`;
  const cookie = await login(app, username);
  const made = await admin('POST', '/api/erp/canteen/employees', { empNo, name: username, role: 'staff', departmentId: null });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  const employeeId = made.body.employee.id as number;
  await ctx.sql`INSERT INTO staffmp_canteen_links (staff_id, employee_id, method, linked_by) VALUES (${id}, ${employeeId}, 'admin', ${ctx.ownerId})`;

  expect((await api(app, cookie, 'POST', '/api/oa/face/consent', { kind: 'agree', version: FACE_CONSENT_VERSION })).status).toBe(200);
  const c = (await api<FaceChallenge>(app, cookie, 'POST', '/api/oa/face/challenge', { purpose: 'enroll' })).body;
  const frames: { step: 'start' | 'end' | number; data: string }[] = [{ step: 'start', data: frame(0, f) }];
  c.actions.forEach((act, i) => {
    for (const k of [0.5, 1, 0.8]) frames.push({ step: i, data: frame((act === 'left' ? 1 : -1) * 0.2 * k, f) });
  });
  frames.push({ step: 'end', data: frame(0.01, f) });
  const cap = await api<FaceChallengeResult>(app, cookie, 'POST', `/api/oa/face/challenge/${c.id}/frames`, { frames });
  expect(cap.body, JSON.stringify(cap.body)).toMatchObject({ faceResult: 'pass' });
  const sent = await api(app, cookie, 'POST', '/api/oa/face/enroll', { clientKey: randomUUID(), captureId: c.id, consentVersion: FACE_CONSENT_VERSION });
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  const enrollmentId = (sent.body as { enrollment: { id: number } }).enrollment.id;
  const ok = await admin('POST', `/api/oa/face/enrollments/${enrollmentId}/review`, { clientKey: randomUUID(), storeId: DEFAULT_STORE_ID, decision: 'approve' });
  expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  return { id, cookie, employeeId };
}

async function pairTerminal(name: string): Promise<string> {
  const p = await admin<CanteenTerminalPairCode>('POST', '/api/erp/canteen/terminals', { clientKey: randomUUID(), name });
  const res = await app.inject({ method: 'POST', url: '/api/canteen-terminal/pair', payload: { code: p.body.pairCode } });
  expect(res.statusCode, res.body).toBe(200);
  return res.cookies.find((c) => c.name === 'yuzu_canteen_terminal')!.value;
}

const checkinCount = async () => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM canteen_checkins`)[0]!.n;
const attachmentCount = async () => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM oa_attachments`)[0]!.n;

beforeAll(async () => {
  ctx = await setup();
  app = await buildApp(ctx.sql, { ...ctx.config, timezone: 'Asia/Shanghai', canteen: { ...ctx.config.canteen, codeSecret: SECRET } });
  expect((await admin('PUT', '/api/erp/modules', { modules: { canteen: true } })).status).toBe(200);
  const s = (await admin('GET', '/api/erp/canteen/settings')).body;
  const lunchOnly = { ...s, meals: s.meals.map((m: any) => (m.meal === 'lunch' ? { ...m, enabled: true, start: '11:00', end: '14:00' } : { ...m, enabled: false })) };
  expect((await admin('PUT', '/api/erp/canteen/settings', lunchOnly)).status).toBe(200);
  a = await staffWithFace('face_a', 'F001', A);
  b = await staffWithFace('face_b', 'F002', B);
  key = await pairTerminal('门口一号');
  otherKey = await pairTerminal('门口二号');
}, 60_000);
afterAll(async () => {
  vi.useRealTimers();
  await app?.close();
  await ctx?.close();
});

describe('食堂刷脸核餐（8.3.87）', () => {
  it('1:N 找人（纯计算）：过门槛且比第二名高出 margin 才认；每人取两帧里低的那个', () => {
    const people = [
      { employeeId: 1, features: [A] },
      { employeeId: 2, features: [B] },
    ];
    const rule = { threshold: 0.45, margin: 0.1 };
    expect(pickCandidate([A, A], people, rule)).toMatchObject({ employeeId: 1, score: 1, second: 0 });
    expect(pickCandidate([A, NOBODY], people, rule)).toMatchObject({ miss: 'no_match' });
    expect(pickCandidate([mix(A, B, 1, 1), mix(A, B, 1, 1)], people, rule)).toMatchObject({ miss: 'ambiguous' });
    expect(pickCandidate([A, A], [], rule)).toMatchObject({ miss: 'no_match', score: null });
  });

  it('终端状态写着能刷脸（模拟模式）', async () => {
    const me = await term<CanteenTerminalMe>(key, 'GET', '/api/canteen-terminal/me');
    expect(me.body.face).toBe(true);
  });

  it('认出来：记一笔「刷脸」（终端、分数）；原样重提回原来那笔；同一餐再刷是已打过；画面不留', async ({ onTestFinished }) => {
    atLunch();
    onTestFinished(() => void vi.useRealTimers());
    const files = await attachmentCount();
    const clientKey = randomUUID();
    const r = await faceAt(key, look(mix(A, NOBODY, 0.95, 0.3)), clientKey);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ status: 'ok', checkin: { name: 'face_a', empNo: 'F001', method: 'face', recorderName: '终端：门口一号' } });
    if (r.body.status !== 'ok') throw new Error('没记上');
    expect(r.body.score).toBeGreaterThan(0.9);
    expect(r.body.checkin.faceScore).toBeCloseTo(r.body.score, 3);
    const [row] = await ctx.sql<{ terminalId: number; faceScore: number; method: string }[]>`SELECT terminal_id, face_score, method FROM canteen_checkins WHERE id = ${r.body.checkin.id}`;
    expect(row).toMatchObject({ method: 'face' });
    expect(row!.faceScore).toBeGreaterThan(0.9);

    const again = await faceAt(key, look(A), clientKey);
    expect(again.body).toMatchObject({ status: 'ok', checkin: { id: r.body.checkin.id } });
    const twice = await faceAt(key, look(A));
    expect(twice.body).toMatchObject({ status: 'already', checkin: { id: r.body.checkin.id } });
    expect(await attachmentCount()).toBe(files);
  });

  it('认不出不记：没人像、两个人都像、没脸、多张脸、画面跳', async ({ onTestFinished }) => {
    atLunch();
    onTestFinished(() => void vi.useRealTimers());
    const before = await checkinCount();
    expect((await faceAt(key, look(NOBODY))).body).toMatchObject({ status: 'unrecognized', reason: 'no_match' });
    expect((await faceAt(key, look(mix(A, B, 1, 1)))).body).toMatchObject({ status: 'unrecognized', reason: 'ambiguous' });
    expect((await faceAt(key, [frame(0, null, { faces: 0 }), frame(0, B)])).body).toMatchObject({ status: 'unrecognized', reason: 'no_face' });
    expect((await faceAt(key, [frame(0, B, { faces: 2 }), frame(0, B)])).body).toMatchObject({ status: 'unrecognized', reason: 'many_faces' });
    expect((await faceAt(key, [frame(0, B), frame(0, B, { x: 900 })])).body).toMatchObject({ status: 'unrecognized', reason: 'unsteady' });
    // 一帧不够、五帧太多
    expect((await faceAt(key, [frame(0, B)])).status).toBe(400);
    expect(await checkinCount()).toBe(before);
  });

  it('自动刷脸（8.4.x）：后面排队的小脸不算（照常认跟前的人）；并排差不多大的两张脸还是不止一个人', async ({ onTestFinished }) => {
    // 另一天的午餐：不占后面用例里这个人当天的那一笔
    atLunch('2026-12-04');
    onTestFinished(() => void vi.useRealTimers());
    const before = await checkinCount();
    // 主脸宽 240：180（四分之三）及以上算并排，不到的算后面排队的
    const beside = { extra: [{ x: 420, w: 180 }] };
    expect((await faceAt(key, [frame(0, B, beside), frame(0.01, null), frame(0.02, B)])).body).toMatchObject({ status: 'unrecognized', reason: 'many_faces' });
    expect(await checkinCount()).toBe(before);
    const behind = {
      extra: [
        { x: 460, w: 100 },
        { x: 20, w: 170 },
      ],
    };
    const r = await faceAt(key, [frame(0, B, behind), frame(0.01, null, behind), frame(0.02, B, behind)]);
    expect(r.body, JSON.stringify(r.body)).toMatchObject({ status: 'ok', checkin: { name: 'face_b', method: 'face' } });
    expect(await checkinCount()).toBe(before + 1);
  });

  it('找脸模型（自动刷脸在终端浏览器里用）：配对过的终端取得到，没钥匙的不给', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/canteen-terminal/face/detector', headers: { cookie: `yuzu_canteen_terminal=${key}` } });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['cache-control']).toBe('private, max-age=86400');
    // 给的是「任意尺寸」那一份（8.4.x，第 11.6 节：终端在 256×192 的小画面上找）；新终端带 ?anysize 换缓存，给的是同一份
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    expect(sha(res.rawPayload)).toBe(sha(readFileSync(join(modelDir(), DET_MODEL_ANYSIZE))));
    const fresh = await app.inject({ method: 'GET', url: '/api/canteen-terminal/face/detector?anysize', headers: { cookie: `yuzu_canteen_terminal=${key}` } });
    expect(fresh.statusCode).toBe(200);
    expect(sha(fresh.rawPayload)).toBe(sha(res.rawPayload));
    expect((await app.inject({ method: 'GET', url: '/api/canteen-terminal/face/detector' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/canteen-terminal/face/detector', headers: { cookie: 'yuzu_canteen_terminal=not-a-key' } })).statusCode).toBe(401);
  });

  it('先把认人的模型备好（第 11.6 节）：配对过的终端叫一声就回，不等加载；没钥匙的不给', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/canteen-terminal/face/warm', headers: { cookie: `yuzu_canteen_terminal=${key}` } });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect((await app.inject({ method: 'POST', url: '/api/canteen-terminal/face/warm' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/canteen-terminal/face/warm', headers: { cookie: 'yuzu_canteen_terminal=not-a-key' } })).statusCode).toBe(401);
  });

  it('同意的是旧版同意书（没写食堂）、撤回了同意：不认', async ({ onTestFinished }) => {
    await ctx.sql`INSERT INTO oa_face_consents (staff_id, kind, version, text_sha256, channel) VALUES (${b.id}, 'agree', '2026-12-05', ${'0'.repeat(64)}, 'web')`;
    atLunch();
    onTestFinished(() => void vi.useRealTimers());
    expect((await faceAt(key, look(B))).body).toMatchObject({ status: 'unrecognized', reason: 'no_match' });
    vi.useRealTimers();
    // 重新同意当前版本：又能认
    expect((await api(app, b.cookie, 'POST', '/api/oa/face/consent', { kind: 'agree', version: FACE_CONSENT_VERSION })).status).toBe(200);
    atLunch();
    expect((await faceAt(key, look(B))).body).toMatchObject({ status: 'ok', checkin: { empNo: 'F002', method: 'face' } });
    vi.useRealTimers();
    // 撤回：录入停用、特征删掉，之后不认（这一餐已经记上的那笔不动）
    expect((await api(app, b.cookie, 'POST', '/api/oa/face/consent', { kind: 'revoke', version: FACE_CONSENT_VERSION })).status).toBe(200);
    atLunch();
    expect((await faceAt(key, look(B))).body).toMatchObject({ status: 'unrecognized', reason: 'no_match' });
  });

  it('饭堂身份停用了：认得出也不记（与扫码一样拒绝）', async ({ onTestFinished }) => {
    const c = await staffWithFace('face_c', 'F003', axis(3));
    await ctx.sql`UPDATE canteen_employees SET active = false WHERE id = ${c.employeeId}`;
    atLunch();
    onTestFinished(() => void vi.useRealTimers());
    // 停用的不在候选人里：当作没认出来
    expect((await faceAt(key, look(axis(3)))).body).toMatchObject({ status: 'unrecognized', reason: 'no_match' });
  });

  it('不在开饭时间拒绝', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-05T16:00:00+08:00') });
    try {
      const r = await faceAt(key, look(A));
      expect([r.status, (r.body as any).error.code]).toEqual([422, 'NOT_MEAL_TIME']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('结果待确认的确认作废：已经记上的回那一笔（别的终端不认）；没记的作废，原请求晚到也不写；重复作废不报错', async ({ onTestFinished }) => {
    const [mine] = await ctx.sql<{ clientKey: string }[]>`SELECT client_key FROM canteen_checkins WHERE method = 'face' ORDER BY id LIMIT 1`;
    const abandon = (k: string, clientKey: string) => term(k, 'POST', `/api/canteen-terminal/face/${clientKey}/abandon`, {});
    expect((await abandon(key, mine!.clientKey)).body).toMatchObject({ status: 'recorded', checkin: { method: 'face', empNo: 'F001', employeeId: a.employeeId } });
    expect((await abandon(otherKey, mine!.clientKey)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await abandon(key, 'not-a-uuid')).status).toBe(400);

    const late = randomUUID();
    expect((await abandon(key, late)).body).toEqual({ status: 'abandoned', checkin: null });
    expect((await abandon(key, late)).body).toEqual({ status: 'abandoned', checkin: null });
    expect((await abandon(otherKey, late)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    const c = await staffWithFace('face_d', 'F004', axis(4));
    atLunch();
    onTestFinished(() => void vi.useRealTimers());
    const before = await checkinCount();
    const r = await faceAt(key, look(axis(4)), late);
    expect([r.status, (r.body as any).error.code]).toEqual([409, 'OP_ABANDONED']);
    expect(await checkinCount()).toBe(before);
    // 换一个新编号照常记
    expect((await faceAt(key, look(axis(4)))).body).toMatchObject({ status: 'ok', checkin: { employeeId: c.employeeId } });
  });

  it('打卡记录不能改分数（保护触发器把新列算进去）', async () => {
    const [row] = await ctx.sql<{ id: number }[]>`SELECT id FROM canteen_checkins WHERE method = 'face' ORDER BY id LIMIT 1`;
    await expect(ctx.sql`UPDATE canteen_checkins SET face_score = 0.1 WHERE id = ${row!.id}`).rejects.toThrow(/只能撤销/);
    await expect(ctx.sql`INSERT INTO canteen_checkins (employee_id, emp_no, employee_name, department_name, meal_date, meal, method, note, scanned_at, terminal_id, recorder_name, client_key)
      SELECT employee_id, emp_no, employee_name, department_name, meal_date - 1, meal, 'face', '', scanned_at, terminal_id, recorder_name, ${randomUUID()} FROM canteen_checkins WHERE id = ${row!.id}`).rejects.toThrow(
      /face_score/,
    );
  });
});
