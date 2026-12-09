// CRM「客服」板块 · 差评评查（店主 2026-12-09，KF1–KF12，docs/CS_REVIEWS.md）：
//   · 客服部登记差评，强制抄送差评所在部门现在的负责人（站内通知，员工小程序也能看）；没有负责人的记「没有负责人」；
//   · 公示栏全店员工都能看，平板、他店账号、设计师看不到；
//   · 评查状态按顺序走（待评查 → 已核实 → 整改中 / 已闭环），批量闭环跳过待评查的；
//   · 只有部门负责人能回复整改，回复回到客服部；负责人打开这条差评算看过；转发时限过了没回复标红。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CsBatchResult, CsMe, CsReviewDetail, CsReviewPage, CsSendPage, CsStats } from '../src/shared/cs-reviews';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let cs: string; // 客服部员工
let kitchenLead: string; // 厨房部负责人
let kitchenLeadId: number;
let kitchenStaff: string; // 厨房部员工
let frontLead: string; // 前厅部负责人
let csId: number;
const code = (r: { body: unknown }) => (r.body as { error: { code: string } }).error.code;
const today = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

async function account(username: string, displayName: string, position: string) {
  const id = await createStaff(ctx.sql, { username, displayName, role: 'clerk', password: PASSWORD, mustChangePassword: false, position: position as never });
  return { id, cookie: await login(ctx.app, username) };
}

async function submit(cookie: string, deptKey: string, content: string, extra: Record<string, unknown> = {}) {
  const body = { clientKey: randomUUID(), occurredOn: today(), deptKey, content, summary: '', ...extra };
  const r = await api<{ id: number }>(ctx.app, cookie, 'POST', '/api/cs-reviews', body);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { id: r.body.id, body };
}

const detail = async (cookie: string, id: number) => (await api<CsReviewDetail>(ctx.app, cookie, 'GET', `/api/cs-reviews/${id}`)).body;
const review = (cookie: string, id: number, body: Record<string, unknown>) => api<CsReviewDetail>(ctx.app, cookie, 'POST', `/api/cs-reviews/${id}/review`, { clientKey: randomUUID(), ...body });
const notices = (staffId: number) => ctx.sql<{ title: string; link: string }[]>`SELECT title, link FROM oa_notifications WHERE staff_id = ${staffId} AND kind = 'cs_review' ORDER BY id`;

beforeAll(async () => {
  ctx = await setup();
  const c = await account('cs1', '客服小王', 'cs.staff');
  cs = c.cookie;
  csId = c.id;
  const k = await account('kl', '厨房主管', 'kitchen.lead');
  kitchenLead = k.cookie;
  kitchenLeadId = k.id;
  kitchenStaff = (await account('ks', '厨房员工', 'kitchen.staff')).cookie;
  frontLead = (await account('fl', '前厅主管', 'front.lead')).cookie;
});
afterAll(async () => {
  await ctx?.close();
});

describe('客服部与权限', () => {
  it('客服部是固定部门；客服部员工能登记，别的部门员工只能看', async () => {
    const [dept] = await ctx.sql<{ name: string; parentKey: string }[]>`SELECT name, parent_key FROM org_departments WHERE key = 'cs'`;
    expect(dept).toMatchObject({ name: '客服部', parentKey: 'gmo' });
    const me = (await api<CsMe>(ctx.app, cs, 'GET', '/api/cs-reviews/me')).body;
    expect(me).toMatchObject({ deptKey: 'cs', deptName: '客服部', canManage: true });
    const km = (await api<CsMe>(ctx.app, kitchenLead, 'GET', '/api/cs-reviews/me')).body;
    expect(km).toMatchObject({ deptKey: 'kitchen', headOf: ['kitchen'], canManage: false });
    const r = await api(ctx.app, kitchenStaff, 'POST', '/api/cs-reviews', { clientKey: randomUUID(), occurredOn: today(), deptKey: 'kitchen', content: 'x' });
    expect(r.status).toBe(403);
    expect((await api(ctx.app, kitchenStaff, 'GET', '/api/cs-reviews/sends')).status).toBe(403);
    // 公示栏全店可看（KF3）
    expect((await api(ctx.app, kitchenStaff, 'GET', '/api/cs-reviews')).status).toBe(200);
  });

  it('平板账号看不到公示栏', async () => {
    await createStaff(ctx.sql, { username: 'pad', displayName: '平板', role: 'tablet', password: PASSWORD, mustChangePassword: false });
    const pad = await login(ctx.app, 'pad');
    expect((await api(ctx.app, pad, 'GET', '/api/cs-reviews')).status).toBe(403);
  });
});

describe('登记与抄送', () => {
  it('登记差评强制抄送部门负责人，负责人收到站内通知；原样重提不重复，改了内容拒绝', async () => {
    const { id, body } = await submit(cs, 'kitchen', '菜上得太慢，等了四十分钟');
    const again = await api<{ id: number }>(ctx.app, cs, 'POST', '/api/cs-reviews', body);
    expect(again.body.id).toBe(id);
    const changed = await api(ctx.app, cs, 'POST', '/api/cs-reviews', { ...body, content: '别的' });
    expect(code(changed)).toBe('IDEMPOTENCY_CONFLICT');
    const d = await detail(cs, id);
    expect(d).toMatchObject({ status: 'pending', deptName: '出品部', head: { id: kitchenLeadId, name: '厨房主管' } });
    expect(d.headCc).toMatchObject({ name: '厨房主管', hasHead: true, readAt: null });
    expect(d.events.map((e) => e.kind)).toEqual(['submit']);
    const n = await notices(kitchenLeadId);
    expect(n.at(-1)).toMatchObject({ title: '出品部有一条新差评', link: `/crm/cs-board?review=${id}` });
    // 登记的人自己不收
    expect(await notices(csId)).toEqual([]);
  });

  it('没有负责人的部门记「没有负责人」', async () => {
    const { id } = await submit(cs, 'security', '巡场的人态度不好');
    const d = await detail(cs, id);
    expect(d.headCc).toMatchObject({ hasHead: false, readAt: null });
    expect(d.events[0]!.recipients).toEqual([expect.objectContaining({ role: 'cc', deptKey: 'security', staffId: null })]);
  });

  it('差评日期不能晚于今天，部门要在组织架构里', async () => {
    const future = await api(ctx.app, cs, 'POST', '/api/cs-reviews', { clientKey: randomUUID(), occurredOn: '2099-01-01', deptKey: 'kitchen', content: 'x' });
    expect(code(future)).toBe('DATE_IN_FUTURE');
    const bad = await api(ctx.app, cs, 'POST', '/api/cs-reviews', { clientKey: randomUUID(), occurredOn: today(), deptKey: 'company', content: 'x' });
    expect(code(bad)).toBe('DEPT_INVALID');
  });
});

describe('评查状态按顺序走（KF4）', () => {
  it('待评查不能直接闭环；要填结论；版本不对拒绝；闭环后不能再改', async () => {
    const { id } = await submit(cs, 'kitchen', '汤是凉的');
    let d = await detail(cs, id);
    expect(code(await review(cs, id, { version: d.version, status: 'closed', note: '已处理' }))).toBe('STATUS_ORDER');
    expect(code(await review(cs, id, { version: d.version, status: 'checking', note: '' }))).toBe('NOTE_REQUIRED');
    const ok = await review(cs, id, { version: d.version, status: 'checking', note: '核实属实', ownerName: '张师傅' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(code(await review(cs, id, { version: d.version, status: 'rectifying', note: '整改' }))).toBe('VERSION_CONFLICT');
    d = ok.body;
    expect(code(await review(cs, id, { version: d.version, status: 'pending', note: '' }))).toBe('STATUS_ORDER');
    const closed = await review(cs, id, { version: d.version, status: 'closed', note: '已道歉并赠送甜品' });
    expect(closed.body.status).toBe('closed');
    expect(code(await review(cs, id, { version: closed.body.version, status: 'closed', note: '再改' }))).toBe('REVIEW_CLOSED');
    expect(closed.body.events.map((e) => e.kind)).toEqual(['submit', 'review', 'review']);
    // 数据库也守着顺序与闭环
    await expect(ctx.sql`UPDATE cs_reviews SET status = 'pending' WHERE id = ${id}`).rejects.toThrow();
    await expect(ctx.sql`DELETE FROM cs_reviews WHERE id = ${id}`).rejects.toThrow();
  });

  it('评查结果原样重提只算一次', async () => {
    const { id } = await submit(cs, 'front', '前台没人接电话');
    const d = await detail(cs, id);
    const body = { clientKey: randomUUID(), version: d.version, status: 'checking', note: '查了监控属实' };
    const a = await api<CsReviewDetail>(ctx.app, cs, 'POST', `/api/cs-reviews/${id}/review`, body);
    const b = await api<CsReviewDetail>(ctx.app, cs, 'POST', `/api/cs-reviews/${id}/review`, body);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b.body.events.filter((e) => e.kind === 'review')).toHaveLength(1);
  });

  it('批量闭环跳过待评查和已闭环的，原样重提回答一样', async () => {
    const p = await submit(cs, 'kitchen', '筷子不干净');
    const c = await submit(cs, 'kitchen', '服务员态度差');
    const cd = await detail(cs, c.id);
    await review(cs, c.id, { version: cd.version, status: 'checking', note: '属实' });
    const body = { clientKey: randomUUID(), ids: [p.id, c.id] };
    const r = await api<CsBatchResult>(ctx.app, cs, 'POST', '/api/cs-reviews/batch-close', body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.closed).toEqual([c.id]);
    expect(r.body.skipped).toEqual([{ id: p.id, reason: expect.stringContaining('待评查') }]);
    const again = await api<CsBatchResult>(ctx.app, cs, 'POST', '/api/cs-reviews/batch-close', body);
    expect(again.body.closed).toEqual([c.id]);
    expect((await detail(cs, c.id)).status).toBe('closed');
    expect((await detail(cs, p.id)).status).toBe('pending');
    const none = await api(ctx.app, cs, 'POST', '/api/cs-reviews/batch-close', { clientKey: randomUUID(), ids: [p.id] });
    expect(code(none)).toBe('NOTHING_TO_CLOSE');
  });
});

describe('转发、回复与看过', () => {
  it('转发给指定的人并自动抄送负责人；时限过了没回复标红；只有负责人能回复；回复后回到客服部复核', async () => {
    const { id } = await submit(cs, 'kitchen', '菜里有头发');
    const fw = await api<{ sendId: number; cc: { name: string }[] }>(ctx.app, cs, 'POST', '/api/cs-reviews/forward', {
      clientKey: randomUUID(),
      ids: [id],
      to: [ctx.ownerId],
      note: '请尽快处理',
      dueHours: 24,
    });
    expect(fw.status, JSON.stringify(fw.body)).toBe(200);
    expect(fw.body.cc).toEqual([expect.objectContaining({ name: '厨房主管' })]);
    expect((await notices(ctx.ownerId)).at(-1)!.title).toContain('转发差评 1 条');

    let row = (await detail(cs, id)) as CsReviewDetail;
    expect(row).toMatchObject({ needsReply: true, replyOverdue: false });
    // 时限过了
    // 时限过了：发送只追加，用例里绕开触发器把时限提前
    await ctx.sql.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx`UPDATE cs_review_sends SET due_at = now() - interval '1 hour' WHERE id = ${fw.body.sendId}`;
    });
    row = await detail(cs, id);
    expect(row.replyOverdue).toBe(true);

    // 员工与别的部门负责人不能回复
    const reply = (cookie: string) => api<CsReviewDetail>(ctx.app, cookie, 'POST', `/api/cs-reviews/${id}/reply`, { clientKey: randomUUID(), note: '已培训厨师戴帽', planDate: null });
    expect((await reply(kitchenStaff)).status).toBe(403);
    expect((await reply(frontLead)).status).toBe(403);
    expect((await reply(cs)).status).toBe(403);
    const ok = await reply(kitchenLead);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ needsReply: false, replyOverdue: false, replyToCheck: true });
    expect(ok.body.headCc?.readAt).not.toBeNull();
    expect((await notices(csId)).at(-1)).toMatchObject({ title: '出品部回复了整改', link: `/crm/cs-reviews/review?review=${id}` });
    // 客服部再评查后不再是待复核
    const after = await review(cs, id, { version: ok.body.version, status: 'checking', note: '复核整改到位' });
    expect(after.body.replyToCheck).toBe(false);
  });

  it('负责人打开差评算看过，别人打开不算', async () => {
    const { id } = await submit(cs, 'kitchen', '包间空调不凉');
    await api(ctx.app, kitchenStaff, 'POST', `/api/cs-reviews/${id}/seen`);
    expect((await detail(cs, id)).headCc?.readAt).toBeNull();
    const r = await api<{ marked: number }>(ctx.app, kitchenLead, 'POST', `/api/cs-reviews/${id}/seen`);
    expect(r.body.marked).toBe(1);
    expect((await detail(cs, id)).headCc?.readAt).not.toBeNull();
  });
});

describe('公示栏、统计与抄送记录', () => {
  it('按部门、状态筛选与分页；统计、抄送记录与导出', async () => {
    const kitchen = (await api<CsReviewPage>(ctx.app, kitchenStaff, 'GET', '/api/cs-reviews?dept=kitchen&status=all')).body;
    expect(kitchen.items.length).toBeGreaterThan(3);
    expect(kitchen.items.every((i) => i.deptKey === 'kitchen')).toBe(true);
    const page1 = (await api<CsReviewPage>(ctx.app, kitchenStaff, 'GET', '/api/cs-reviews?dept=kitchen&status=all&limit=2')).body;
    expect(page1.items).toHaveLength(2);
    const page2 = (await api<CsReviewPage>(ctx.app, kitchenStaff, 'GET', `/api/cs-reviews?dept=kitchen&status=all&limit=2&before=${page1.nextCursor}`)).body;
    expect(page2.items.map((i) => i.id)).not.toContain(page1.items[0]!.id);
    const open = (await api<CsReviewPage>(ctx.app, kitchenStaff, 'GET', '/api/cs-reviews?status=open')).body;
    expect(open.items.every((i) => i.status !== 'closed')).toBe(true);

    const stats = (await api<CsStats>(ctx.app, kitchenStaff, 'GET', '/api/cs-reviews/stats')).body;
    expect(stats.total).toBeGreaterThan(5);
    expect(stats.closed).toBeGreaterThan(0);

    const sends = await api<CsSendPage>(ctx.app, cs, 'GET', '/api/cs-reviews/sends');
    expect(sends.status).toBe(200);
    expect(sends.body.items.some((s) => s.kind === 'forward')).toBe(true);

    const csv = await ctx.app.inject({ method: 'GET', url: '/api/cs-reviews/export.csv', headers: { cookie: cs } });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain('负责人抄送');
  });
});

describe('差评附图（Codex 审查 #356：只限本店的差评）', () => {
  const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex').toString('base64');
  const upload = async () => {
    const r = await api<{ id: number }>(ctx.app, cs, 'POST', '/api/oa/attachments', { clientKey: randomUUID(), fileName: '差评.png', mime: 'image/png', data: PNG });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.id;
  };
  const view = (id: number) => ctx.app.inject({ method: 'GET', url: `/api/oa/attachments/${id}`, headers: { cookie: kitchenStaff } });

  it('本店差评的图员工都能看；挂在别的门店差评上的图看不到', async () => {
    const img = await upload();
    await submit(cs, 'kitchen', '菜里有异物，附图', { imageIds: [img] });
    expect((await view(img)).statusCode).toBe(200);

    const [st2] = await ctx.sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) SELECT 'CS02', '二号店', entity_id FROM stores WHERE id = 1 RETURNING id`;
    const [other] = await ctx.sql<{ id: number }[]>`
      INSERT INTO cs_reviews (store_id, client_key, occurred_on, dept_key, dept_name, content, created_by)
      VALUES (${st2!.id}, ${randomUUID()}, ${today()}, 'kitchen', '出品部', '别的店的差评', ${csId}) RETURNING id`;
    const img2 = await upload();
    await ctx.sql`UPDATE oa_attachments SET ref_type = 'cs_review', ref_id = ${other!.id}, bound_at = now() WHERE id = ${img2}`;
    expect((await view(img2)).statusCode).not.toBe(200);
    // 上传的人也要过核对（strict）：挂到别的门店的差评上以后自己也看不到
    expect((await ctx.app.inject({ method: 'GET', url: `/api/oa/attachments/${img2}`, headers: { cookie: cs } })).statusCode).not.toBe(200);
    expect((await ctx.app.inject({ method: 'GET', url: `/api/oa/attachments/${img}`, headers: { cookie: cs } })).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: 'GET', url: `/api/oa/attachments/${img2}/thumb`, headers: { cookie: kitchenStaff } })).statusCode).not.toBe(200);
  });
});
