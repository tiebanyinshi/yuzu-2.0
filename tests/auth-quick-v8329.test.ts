// 8.3.29 当场授权的快捷方式（I17，D4；docs/CASHIER_V8326.md 第 11 节）：
//   · 授权密码：店主给值班经理生成（只显示一次、库里只有摘要）、本人重新生成（旧的失效）、收回；收银员点选授权人 + 6 位授权密码签发授权；
//     输错与登录共用限次（错满 5 次这位经理的登录也锁）；没有授权密码、停用、岗位不够的都拒；
//   · 权限卡：店主绑卡（不能是手牌、技师工牌，一张卡一个人），刷卡签发授权；手牌、技师这边也不能绑员工的权限卡；不认得的卡拒；
//   · 授权人列表：只列本店能授权这一项的人，优惠 / 免单不列收银的本人；有没有授权密码、权限卡；不给芯片号；
//   · 不带 mode 的旧请求照旧按手机号 + 登录密码；审计记下用的哪种方式；
//   · Codex 审查 43ecd49：人事（管理员工账号）管不了总裁的、别的门店的；改的时候带版本号，晚到的旧请求被拒，作废那一次以后也不会生效。
// 店主 2026-12-04 CQ4「这个功能先去除，暂时不用」：8.3.50 起开关（QUICK_AUTH_ENABLED）关着；这里把开关打开，照旧测这一套，
// 以后要用改回开关就能用。关着时的样子在 tests/auth-quick-off-v8350.test.ts。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetLoginThrottle } from '../src/server/auth/lockout';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

vi.mock('../src/shared/grants', async (orig) => ({ ...(await orig<typeof import('../src/shared/grants')>()), QUICK_AUTH_ENABLED: true }));

let ctx: TestContext;
let duty: string;
let dutyId: number;
let duty2Id: number;
let visitId: number;

/** 现在的版本号；生成、收回、绑、解绑都要带 */
const ver = async (id: number) => (await ctx.sql<{ v: number }[]>`SELECT auth_quick_version AS v FROM staff WHERE id = ${id}`)[0]!.v;
const manage = async (cookie: string, id: number, path: string, body: Record<string, unknown> = {}) => api(ctx.app, cookie, 'POST', `/api/staff/${id}/${path}`, { ...body, version: await ver(id) });

const discount = (extra: Record<string, unknown>, cookie = ctx.clerk) =>
  api(ctx.app, cookie, 'POST', '/api/auth/authorize', { purpose: 'checkout_discount', scope: { visitIds: [visitId], amount: 500, reason: '老客人抹零' }, ...extra });

beforeAll(async () => {
  ctx = await setup();
  dutyId = await createStaff(ctx.sql, { username: 'duty', displayName: '张经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty2Id = await createStaff(ctx.sql, { username: 'duty2', displayName: '李经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'duty');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 5, width: 3, zone: 'male' })).status).toBe(200);
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'Q001', zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  visitId = r.body.visits[0].id;
});
afterAll(async () => ctx?.close());
beforeEach(() => resetLoginThrottle());

describe('授权密码', () => {
  let pin: string;

  it('店主生成：6 位数字、只给一次，库里只有摘要；员工名单只说有没有', async () => {
    const r = await manage(ctx.owner, dutyId, 'auth-pin');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    pin = r.body.pin;
    expect(pin).toMatch(/^\d{6}$/);
    const [row] = await ctx.sql<{ authPinHash: string }[]>`SELECT auth_pin_hash FROM staff WHERE id = ${dutyId}`;
    expect(row!.authPinHash).not.toContain(pin);
    const list = (await api(ctx.app, ctx.owner, 'GET', '/api/staff')).body as { id: number; authPinSetAt: string | null; hasAuthCard: boolean }[];
    const mine = list.find((s) => s.id === dutyId)!;
    expect(mine.authPinSetAt).not.toBeNull();
    expect(mine.hasAuthCard).toBe(false);
    expect(JSON.stringify(list)).not.toContain('auth_pin_hash');
    // 店员不能给别人生成
    expect((await manage(ctx.clerk, dutyId, 'auth-pin')).status).toBe(403);
  });

  it('点选授权人 + 授权密码签发授权；审计记下方式；核销照旧', async () => {
    const r = await discount({ mode: 'pin', staffId: dutyId, pin });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.approverName).toBe('张经理');
    const [audit] = await ctx.sql<{ detail: { mode: string; approverId: number } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'auth_granted' AND target_id = ${r.body.grantId} ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.mode).toBe('pin');
    expect(audit!.detail.approverId).toBe(dutyId);
  });

  it('密码不对、没有授权密码、岗位不够、收银的本人：都拒', async () => {
    const wrong = pin === '000001' ? '000002' : '000001';
    const bad = await discount({ mode: 'pin', staffId: dutyId, pin: wrong });
    expect(bad.status).toBe(403);
    expect(bad.body.error.code).toBe('AUTH_FAILED');
    const [failed] = await ctx.sql<{ detail: { mode: string; reason: string } }[]>`SELECT detail FROM audit_logs WHERE action = 'auth_failed' ORDER BY id DESC LIMIT 1`;
    expect(failed!.detail).toMatchObject({ mode: 'pin', reason: 'bad_pin' });
    const none = await discount({ mode: 'pin', staffId: duty2Id, pin: '135790' });
    expect(none.status).toBe(403);
    expect(none.body.error.message).toContain('还没有授权密码');
    // 店员有了授权密码也授权不了优惠（岗位不够）
    const clerkPin = (await manage(ctx.owner, ctx.clerkId, 'auth-pin')).body.pin as string;
    const notAllowed = await discount({ mode: 'pin', staffId: ctx.clerkId, pin: clerkPin }, duty);
    expect(notAllowed.status).toBe(403);
    expect(notAllowed.body.error.code).toBe('AUTH_NOT_ALLOWED');
    // 值班经理自己收银，不能自己授权优惠
    const self = await discount({ mode: 'pin', staffId: dutyId, pin }, duty);
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('AUTH_SELF_NOT_ALLOWED');
    // 格式不对的直接 400，不算输错
    expect((await discount({ mode: 'pin', staffId: dutyId, pin: '12345' })).status).toBe(400);
  });

  it('输错与登录共用限次：错满 5 次，这位经理的登录也锁了', async () => {
    const wrong = pin === '000001' ? '000002' : '000001';
    for (let i = 0; i < 5; i += 1) expect((await discount({ mode: 'pin', staffId: dutyId, pin: wrong })).status).toBe(403);
    const locked = await discount({ mode: 'pin', staffId: dutyId, pin });
    expect(locked.status).toBe(429);
    const loginRes = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'duty', password: PASSWORD } });
    expect(loginRes.statusCode).toBe(429);
  });

  it('本人重新生成：旧的马上失效；收回以后不能再用', async () => {
    const status = await api(ctx.app, duty, 'GET', '/api/auth/auth-pin');
    expect(status.body).toMatchObject({ hasPin: true, hasCard: false });
    expect((await api(ctx.app, duty, 'POST', '/api/auth/auth-pin')).status).toBe(400);
    const fresh = (await api(ctx.app, duty, 'POST', '/api/auth/auth-pin', { version: status.body.version })).body.pin as string;
    if (fresh !== pin) expect((await discount({ mode: 'pin', staffId: dutyId, pin })).status).toBe(403);
    expect((await discount({ mode: 'pin', staffId: dutyId, pin: fresh })).status).toBe(200);
    // 店员岗位不能授权任何一项：本人这一块用不上
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/auth/auth-pin')).status).toBe(403);
    expect((await manage(ctx.owner, dutyId, 'auth-pin/clear')).status).toBe(200);
    const gone = await discount({ mode: 'pin', staffId: dutyId, pin: fresh });
    expect(gone.status).toBe(403);
    expect(gone.body.error.message).toContain('还没有授权密码');
    pin = (await manage(ctx.owner, dutyId, 'auth-pin')).body.pin;
  });
});

describe('权限卡', () => {
  it('不能绑手牌、技师工牌的卡；一张卡一个人；绑好以后刷卡授权', async () => {
    const [tag] = await ctx.sql<{ id: number; code: string }[]>`SELECT id, code FROM hand_tags WHERE store_id = 1 ORDER BY id LIMIT 1`;
    await ctx.sql`UPDATE hand_tags SET card_uid = 'TAG0001A' WHERE id = ${tag!.id}`;
    const asTag = await manage(ctx.owner, dutyId, 'auth-card', { cardUid: 'tag0001a' });
    expect(asTag.status).toBe(409);
    expect(asTag.body.error.message).toContain(`手牌 ${tag!.code}`);
    await ctx.sql`INSERT INTO technicians (store_id, tech_no, name, gender, grade, card_uid) VALUES (1, '829', '工牌技师', 'female', 'standard', 'TECH0829')`;
    const asTech = await manage(ctx.owner, dutyId, 'auth-card', { cardUid: 'TECH0829' });
    expect(asTech.status).toBe(409);
    expect(asTech.body.error.message).toContain('技师 829 号');
    expect((await manage(ctx.owner, dutyId, 'auth-card', { cardUid: '04:a1:b2:c3' })).status).toBe(200);
    const [row] = await ctx.sql<{ authCardUid: string }[]>`SELECT auth_card_uid FROM staff WHERE id = ${dutyId}`;
    expect(row!.authCardUid).toBe('04A1B2C3');
    const taken = await manage(ctx.owner, duty2Id, 'auth-card', { cardUid: '04A1B2C3' });
    expect(taken.status).toBe(409);
    expect(taken.body.error.message).toContain('张经理');
    // 刷卡（读卡器给的写法不同也认）
    const r = await discount({ mode: 'card', cardUid: '04a1b2c3' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.approverName).toBe('张经理');
    const unknown = await discount({ mode: 'card', cardUid: 'FFFF0000' });
    expect(unknown.status).toBe(403);
    expect(unknown.body.error.message).toContain('没有绑授权人');
    const [failed] = await ctx.sql<{ detail: { card: string; reason: string } }[]>`SELECT detail FROM audit_logs WHERE action = 'auth_failed' ORDER BY id DESC LIMIT 1`;
    expect(failed!.detail).toMatchObject({ card: '…0000', reason: 'unknown_card' });
  });

  it('手牌、技师这边不能绑员工的权限卡', async () => {
    const [tag] = await ctx.sql<{ id: number }[]>`SELECT id FROM hand_tags WHERE store_id = 1 AND card_uid IS NULL ORDER BY id LIMIT 1`;
    const t = await api(ctx.app, ctx.owner, 'PUT', `/api/frontdesk/tags/${tag!.id}/card`, { cardUid: '04A1B2C3' });
    expect(t.status).toBe(409);
    expect(t.body.error.code).toBe('CARD_IS_AUTH');
    const [tech] = await ctx.sql<{ id: number }[]>`SELECT id FROM technicians WHERE tech_no = '829'`;
    const p = await api(ctx.app, ctx.owner, 'PUT', `/api/technicians/${tech!.id}/card`, { uid: '04A1B2C3' });
    expect(p.status).toBe(409);
    expect(p.body.error.code).toBe('CARD_IS_AUTH');
  });

  it('停用的人刷卡拒；解绑以后不认', async () => {
    await ctx.sql`UPDATE staff SET active = false WHERE id = ${dutyId}`;
    const off = await discount({ mode: 'card', cardUid: '04A1B2C3' });
    expect(off.status).toBe(403);
    expect(off.body.error.message).toContain('停用');
    await ctx.sql`UPDATE staff SET active = true WHERE id = ${dutyId}`;
    expect((await manage(ctx.owner, dutyId, 'auth-card', { cardUid: null })).status).toBe(200);
    expect((await discount({ mode: 'card', cardUid: '04A1B2C3' })).status).toBe(403);
  });
});

describe('授权人列表与旧写法', () => {
  it('只列本店能授权这一项的人；优惠 / 免单不列收银的本人；不给芯片号', async () => {
    const r = await api(ctx.app, ctx.clerk, 'GET', '/api/auth/approvers?purpose=checkout_discount');
    expect(r.status).toBe(200);
    const names = (r.body as { name: string }[]).map((a) => a.name);
    expect(names).toEqual(expect.arrayContaining(['张经理', '李经理']));
    expect(names).not.toContain('店员');
    const zhang = (r.body as { name: string; hasPin: boolean; hasCard: boolean }[]).find((a) => a.name === '张经理')!;
    expect(zhang).toMatchObject({ hasPin: true, hasCard: false });
    expect(JSON.stringify(r.body)).not.toContain('04A1B2C3');
    const own = await api(ctx.app, duty, 'GET', '/api/auth/approvers?purpose=checkout_discount');
    expect((own.body as { id: number }[]).map((a) => a.id)).not.toContain(dutyId);
    // 别的用途（VIP 柜）值班经理自己能授权：列本人
    const vip = await api(ctx.app, duty, 'GET', '/api/auth/approvers?purpose=vip_tag');
    expect((vip.body as { id: number }[]).map((a) => a.id)).toContain(dutyId);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/auth/approvers?purpose=nope')).status).toBe(400);
  });

  it('不带 mode 的旧请求照旧按手机号 + 登录密码', async () => {
    const r = await discount({ username: 'duty2', password: PASSWORD });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.approverName).toBe('李经理');
    const bad = await discount({ username: 'duty2', password: 'wrong' });
    expect(bad.status).toBe(403);
    expect(bad.body.error.message).toContain('手机号或密码不正确');
  });
});

describe('目标保护与版本号（Codex 审查 43ecd49）', () => {
  it('人事负责人（管理员工账号）管不了总裁、店主的，也管不了只挂别的门店的员工', async () => {
    const hrId = await createStaff(ctx.sql, { username: 'hr829', displayName: '人事', role: 'clerk', position: 'hr.lead', password: PASSWORD, mustChangePassword: false });
    await ctx.sql`INSERT INTO staff_stores (staff_id, store_id) VALUES (${hrId}, 1)`;
    const hr = await login(ctx.app, 'hr829');
    const [owner] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE role = 'owner' AND NOT system ORDER BY id LIMIT 1`;
    for (const [path, body] of [
      ['auth-pin', {}],
      ['auth-pin/clear', {}],
      ['auth-card', { cardUid: 'B0551234' }],
      ['auth-quick/abandon', {}],
    ] as const) {
      const r = await manage(hr, owner!.id, path, body);
      expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBe(403);
    }
    expect((await api(ctx.app, hr, 'GET', `/api/staff/${owner!.id}/auth-quick`)).status).toBe(403);
    const [row] = await ctx.sql<{ hasPin: boolean; card: string | null }[]>`SELECT auth_pin_hash IS NOT NULL AS has_pin, auth_card_uid AS card FROM staff WHERE id = ${owner!.id}`;
    expect(row).toMatchObject({ hasPin: false, card: null });
    // 只挂乙店的员工：人事（只进得了甲店）管不了
    const [b] = await ctx.sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) VALUES ('A829', '乙店', 1) RETURNING id`;
    const farId = await createStaff(ctx.sql, { username: 'far829', displayName: '乙店经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
    await ctx.sql`INSERT INTO staff_stores (staff_id, store_id) VALUES (${farId}, ${b!.id})`;
    expect((await manage(hr, farId, 'auth-pin')).status).toBe(403);
    // 本店的值班经理：人事管得了
    const ok = await manage(hr, duty2Id, 'auth-pin');
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await manage(hr, duty2Id, 'auth-pin/clear')).status).toBe(200);
  });

  it('版本号对不上的拒（晚到的旧请求不覆盖后来的改动）；作废那一次以后原样重提也不生效', async () => {
    const v0 = await ver(duty2Id);
    // 先绑上卡（版本 v0），再解绑；之后「晚到的」那次绑卡（还带 v0）被拒，卡不会被绑回去
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/staff/${duty2Id}/auth-card`, { cardUid: 'C0DE0829', version: v0 })).status).toBe(200);
    expect((await manage(ctx.owner, duty2Id, 'auth-card', { cardUid: null })).status).toBe(200);
    const late = await api(ctx.app, ctx.owner, 'POST', `/api/staff/${duty2Id}/auth-card`, { cardUid: 'C0DE0829', version: v0 });
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('AUTH_QUICK_STALE');
    expect((await ctx.sql`SELECT 1 FROM staff WHERE id = ${duty2Id} AND auth_card_uid IS NOT NULL`).length).toBe(0);
    // 不带版本号的 400
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/staff/${duty2Id}/auth-card`, { cardUid: 'C0DE0829' })).status).toBe(400);
    // 作废还没回音的那一次：版本号还是那次带的 → 加 1，那次再到被拒
    const v1 = await ver(duty2Id);
    const ab = await api(ctx.app, ctx.owner, 'POST', `/api/staff/${duty2Id}/auth-quick/abandon`, { version: v1 });
    expect(ab.status).toBe(200);
    expect(ab.body).toMatchObject({ voided: true, hasCard: false, version: v1 + 1 });
    const again = await api(ctx.app, ctx.owner, 'POST', `/api/staff/${duty2Id}/auth-pin`, { version: v1 });
    expect(again.status).toBe(409);
    // 已经变过了再作废：不动，告诉现在的状态
    const ab2 = await api(ctx.app, ctx.owner, 'POST', `/api/staff/${duty2Id}/auth-quick/abandon`, { version: v1 });
    expect(ab2.body).toMatchObject({ voided: false, version: v1 + 1 });
    const [audit] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'auth_quick_abandoned' AND target_id = ${String(duty2Id)}`;
    expect(audit!.n).toBe(1);
    // 本人这边也一样
    const st = (await api(ctx.app, duty, 'GET', '/api/auth/auth-pin')).body as { version: number };
    expect((await api(ctx.app, duty, 'POST', '/api/auth/auth-pin/abandon', { version: st.version })).body.voided).toBe(true);
    expect((await api(ctx.app, duty, 'POST', '/api/auth/auth-pin', { version: st.version })).status).toBe(409);
  });
});
