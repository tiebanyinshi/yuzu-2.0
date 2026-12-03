// 8.3.29 当场授权的快捷方式（I17，D4；docs/CASHIER_V8326.md 第 11 节）：
//   · 授权密码：店主给值班经理生成（只显示一次、库里只有摘要）、本人重新生成（旧的失效）、收回；收银员点选授权人 + 6 位授权密码签发授权；
//     输错与登录共用限次（错满 5 次这位经理的登录也锁）；没有授权密码、停用、岗位不够的都拒；
//   · 权限卡：店主绑卡（不能是手牌、技师工牌，一张卡一个人），刷卡签发授权；手牌、技师这边也不能绑员工的权限卡；不认得的卡拒；
//   · 授权人列表：只列本店能授权这一项的人，优惠 / 免单不列收银的本人；有没有授权密码、权限卡；不给芯片号；
//   · 不带 mode 的旧请求照旧按手机号 + 登录密码；审计记下用的哪种方式。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetLoginThrottle } from '../src/server/auth/lockout';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let duty: string;
let dutyId: number;
let duty2Id: number;
let visitId: number;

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
    const r = await api(ctx.app, ctx.owner, 'POST', `/api/staff/${dutyId}/auth-pin`);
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
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/staff/${dutyId}/auth-pin`)).status).toBe(403);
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
    const clerkPin = (await api(ctx.app, ctx.owner, 'POST', `/api/staff/${ctx.clerkId}/auth-pin`)).body.pin as string;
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
    const fresh = (await api(ctx.app, duty, 'POST', '/api/auth/auth-pin')).body.pin as string;
    if (fresh !== pin) expect((await discount({ mode: 'pin', staffId: dutyId, pin })).status).toBe(403);
    expect((await discount({ mode: 'pin', staffId: dutyId, pin: fresh })).status).toBe(200);
    // 店员岗位不能授权任何一项：本人这一块用不上
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/auth/auth-pin')).status).toBe(403);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/staff/${dutyId}/auth-pin/clear`)).status).toBe(200);
    const gone = await discount({ mode: 'pin', staffId: dutyId, pin: fresh });
    expect(gone.status).toBe(403);
    expect(gone.body.error.message).toContain('还没有授权密码');
    pin = (await api(ctx.app, ctx.owner, 'POST', `/api/staff/${dutyId}/auth-pin`)).body.pin;
  });
});

describe('权限卡', () => {
  it('不能绑手牌、技师工牌的卡；一张卡一个人；绑好以后刷卡授权', async () => {
    const [tag] = await ctx.sql<{ id: number; code: string }[]>`SELECT id, code FROM hand_tags WHERE store_id = 1 ORDER BY id LIMIT 1`;
    await ctx.sql`UPDATE hand_tags SET card_uid = 'TAG0001A' WHERE id = ${tag!.id}`;
    const asTag = await api(ctx.app, ctx.owner, 'POST', `/api/staff/${dutyId}/auth-card`, { cardUid: 'tag0001a' });
    expect(asTag.status).toBe(409);
    expect(asTag.body.error.message).toContain(`手牌 ${tag!.code}`);
    await ctx.sql`INSERT INTO technicians (store_id, tech_no, name, gender, grade, card_uid) VALUES (1, '829', '工牌技师', 'female', 'standard', 'TECH0829')`;
    const asTech = await api(ctx.app, ctx.owner, 'POST', `/api/staff/${dutyId}/auth-card`, { cardUid: 'TECH0829' });
    expect(asTech.status).toBe(409);
    expect(asTech.body.error.message).toContain('技师 829 号');
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/staff/${dutyId}/auth-card`, { cardUid: '04:a1:b2:c3' })).status).toBe(200);
    const [row] = await ctx.sql<{ authCardUid: string }[]>`SELECT auth_card_uid FROM staff WHERE id = ${dutyId}`;
    expect(row!.authCardUid).toBe('04A1B2C3');
    const taken = await api(ctx.app, ctx.owner, 'POST', `/api/staff/${duty2Id}/auth-card`, { cardUid: '04A1B2C3' });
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
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/staff/${dutyId}/auth-card`, { cardUid: null })).status).toBe(200);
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
