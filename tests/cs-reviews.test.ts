// CRM「客服」板块 · 差评评查（店主 2026-12-09，KF1–KF12，docs/CS_REVIEWS.md）：
//   · 客服部登记差评，强制抄送差评所在部门现在的负责人（站内通知，员工小程序也能看）；没有负责人的记「没有负责人」；
//   · 公示栏全店员工都能看，平板、他店账号、设计师看不到；
//   · 评查状态按顺序走（待评查 → 已核实 → 整改中 / 已闭环），批量闭环跳过待评查的；
//   · 只有部门负责人能回复整改，回复回到客服部；负责人打开这条差评算看过；转发时限过了没回复标红。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import {
  CS_ALL_FROM,
  type CsActivity,
  type CsBatchResult,
  type CsDepartment,
  type CsMe,
  type CsRanking,
  type CsReviewDetail,
  type CsReviewPage,
  type CsReviewSettings,
  type CsSendPage,
  type CsStats,
} from '../src/shared/cs-reviews';
import { shiftDate } from '../src/shared/labels';
import type { Directory } from '../src/shared/oa-directory';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, errCode as code } from './helpers';

let ctx: TestContext;
let cs: string; // 大客户部员工（拥有 csReview.manage，权限收敛后默认管理端账号）
let csStaffCookie: string; // 客服部员工（权限收敛后默认不含 csReview.manage）
let vipLeadCookie: string; // 大客户部负责人
let kitchenLead: string; // 厨房部负责人
let kitchenLeadId: number;
let kitchenStaff: string; // 厨房部员工
let kitchenStaffId: number;
let frontLead: string; // 前厅部负责人
let frontLeadId: number;
let csId: number;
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
const notices = (staffId: number) =>
  ctx.sql<{ id: number; title: string; body: string; link: string; readAt: Date | null }[]>`
    SELECT id, title, body, link, read_at FROM oa_notifications WHERE staff_id = ${staffId} AND kind = 'cs_review' ORDER BY id`;

beforeAll(async () => {
  ctx = await setup();
  const c = await account('vip1', '大客户小王', 'vip.staff');
  cs = c.cookie;
  csId = c.id;
  csStaffCookie = (await account('cs_plain', '客服普通员', 'cs.staff')).cookie;
  vipLeadCookie = (await account('vip_lead1', '大客户主管', 'vip.lead')).cookie;
  const k = await account('kl', '厨房主管', 'kitchen.lead');
  kitchenLead = k.cookie;
  kitchenLeadId = k.id;
  const ks = await account('ks', '厨房员工', 'kitchen.staff');
  kitchenStaff = ks.cookie;
  kitchenStaffId = ks.id;
  const fl = await account('fl', '前厅主管', 'front.lead');
  frontLead = fl.cookie;
  frontLeadId = fl.id;
});
afterAll(async () => {
  await ctx?.close();
});

test('WCP 差评公示权限边界（KF22）', async ({ step }) => {
  await step('默认管理权收敛至店主、店总、总经办、大客户部负责人与员工；客服部与其他部门员工只能看公示', async () => {
    const [dept] = await ctx.sql<{ name: string; parentKey: string }[]>`SELECT name, parent_key FROM org_departments WHERE key = 'cs'`;
    expect(dept).toMatchObject({ name: '客服部', parentKey: 'gmo' });
    const me = (await api<CsMe>(ctx.app, cs, 'GET', '/api/cs-reviews/me')).body;
    expect(me).toMatchObject({ deptKey: 'vip', deptName: '大客户部', canManage: true, enabled: true });
    expect((await api<CsMe>(ctx.app, vipLeadCookie, 'GET', '/api/cs-reviews/me')).body.canManage).toBe(true);
    expect((await api<CsMe>(ctx.app, csStaffCookie, 'GET', '/api/cs-reviews/me')).body.canManage).toBe(false);
    const km = (await api<CsMe>(ctx.app, kitchenLead, 'GET', '/api/cs-reviews/me')).body;
    expect(km).toMatchObject({ deptKey: 'kitchen', headOf: ['kitchen'], canManage: false });
    expect((await api(ctx.app, csStaffCookie, 'POST', '/api/cs-reviews', { clientKey: randomUUID(), occurredOn: today(), deptKeys: ['kitchen'], content: 'x' })).status).toBe(403);
    const r = await api(ctx.app, kitchenStaff, 'POST', '/api/cs-reviews', { clientKey: randomUUID(), occurredOn: today(), deptKey: 'kitchen', content: 'x' });
    expect(r.status).toBe(403);
    expect((await api(ctx.app, kitchenStaff, 'GET', '/api/cs-reviews/sends')).status).toBe(403);
    expect((await api(ctx.app, kitchenStaff, 'GET', '/api/admin/cs-reviews/settings')).status).toBe(403);
    // 公示栏全店可看（KF3）
    expect((await api(ctx.app, kitchenStaff, 'GET', '/api/cs-reviews')).status).toBe(200);
  });
  await step('平板账号看不到公示栏', async () => {
    await createStaff(ctx.sql, { username: 'pad', displayName: '平板', role: 'tablet', password: PASSWORD, mustChangePassword: false });
    const pad = await login(ctx.app, 'pad');
    expect((await api(ctx.app, pad, 'GET', '/api/cs-reviews')).status).toBe(403);
  });
});

test('登记与抄送', async ({ step }) => {
  await step('登记差评强制抄送部门负责人，负责人收到站内通知；原样重提不重复，改了内容拒绝', async () => {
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
  await step('抄送的负责人就是汤崎 WCP 通讯录里的部门主管：组织架构指定的优先，标明绑没绑小程序（店主 2026-12-14，KF19）', async () => {
    const heads = async () => {
      const dir = (await api<Directory>(ctx.app, cs, 'GET', '/api/oa/directory')).body;
      const mine = (await api<CsDepartment[]>(ctx.app, cs, 'GET', '/api/cs-reviews/departments')).body;
      return { dir: new Map(dir.departments.map((d) => [d.key, d.headId])), mine };
    };
    let h = await heads();
    // 每个部门（公司以外）的负责人与通讯录标的主管一样
    expect(h.mine.length).toBeGreaterThan(5);
    for (const d of h.mine) expect(d.head?.id ?? null, d.key).toBe(h.dir.get(d.key) ?? null);
    expect(h.mine.find((d) => d.key === 'kitchen')?.head).toMatchObject({ id: kitchenLeadId, designated: false, wcp: false });

    // 组织架构里给前厅部指定一位主管（不是负责人岗位）：通讯录与差评都改成他，抄送也发给他
    const fs = await account('fs', '前厅值班长', 'front.staff');
    await ctx.sql`UPDATE org_departments SET head_staff_id = ${fs.id}, version = version + 1 WHERE key = 'front'`;
    await ctx.sql`INSERT INTO staffmp_bindings (staff_id, openid) VALUES (${fs.id}, ${`o-test-${fs.id}`})`;
    try {
      h = await heads();
      expect(h.dir.get('front')).toBe(fs.id);
      expect(h.mine.find((d) => d.key === 'front')?.head).toMatchObject({ id: fs.id, name: '前厅值班长', designated: true, wcp: true });
      const { id } = await submit(cs, 'front', '前台登记慢，排了二十分钟');
      const d = await detail(cs, id);
      expect(d.head).toMatchObject({ id: fs.id, designated: true, wcp: true });
      expect(d.events[0]!.recipients).toEqual([expect.objectContaining({ role: 'cc', deptKey: 'front', staffId: fs.id, name: '前厅值班长' })]);
      // 小程序「通知」里只看得到字：写明去哪儿看全
      const n = (await notices(fs.id)).at(-1)!;
      expect(n.title).toBe('前厅部有一条新差评');
      expect(n.body).toContain('差评公示');
    } finally {
      await ctx.sql`UPDATE org_departments SET head_staff_id = NULL, version = version + 1 WHERE key = 'front'`;
    }
  });
  await step('没有负责人的部门记「没有负责人」', async () => {
    const { id } = await submit(cs, 'security', '巡场的人态度不好');
    const d = await detail(cs, id);
    expect(d.headCc).toMatchObject({ hasHead: false, readAt: null });
    expect(d.events[0]!.recipients).toEqual([expect.objectContaining({ role: 'cc', deptKey: 'security', staffId: null })]);
  });
  await step('差评日期不能晚于今天，部门要在组织架构里', async () => {
    const future = await api(ctx.app, cs, 'POST', '/api/cs-reviews', { clientKey: randomUUID(), occurredOn: '2099-01-01', deptKey: 'kitchen', content: 'x' });
    expect(code(future)).toBe('DATE_IN_FUTURE');
    const bad = await api(ctx.app, cs, 'POST', '/api/cs-reviews', { clientKey: randomUUID(), occurredOn: today(), deptKey: 'company', content: 'x' });
    expect(code(bad)).toBe('DEPT_INVALID');
  });
});

test('三步闭环状态推进与闭环后修改对客回复（KF4 / KF27 / KF28）', async ({ step }) => {
  await step('支持填好对客回复一步闭环；必填对客回复；禁止状态倒退与闭环退回；闭环后仅允许修改对客回复', async () => {
    const { id } = await submit(cs, 'kitchen', '汤是凉的');
    let d = await detail(cs, id);
    expect(code(await review(cs, id, { version: d.version, status: 'checking', note: '' }))).toBe('NOTE_REQUIRED');
    const ok = await review(cs, id, { version: d.version, status: 'checking', note: '核实属实', ownerName: '张师傅' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(code(await review(cs, id, { version: d.version, status: 'rectifying', note: '整改' }))).toBe('VERSION_CONFLICT');
    d = ok.body;
    expect(code(await review(cs, id, { version: d.version, status: 'pending', note: '' }))).toBe('STATUS_ORDER');
    const closed = await review(cs, id, { version: d.version, status: 'closed', note: '已道歉并赠送甜品' });
    expect(closed.body.status).toBe('closed');
    // 已闭环不可退回未闭环，但允许继续修改最后一步「对客回复」
    expect(code(await review(cs, id, { version: closed.body.version, status: 'checking', note: '退回' }))).toBe('REVIEW_CLOSED');
    const revised = await review(cs, id, { version: closed.body.version, status: 'closed', note: '已电话致歉并回访确认满意', notifyHeads: false });
    expect(revised.status, JSON.stringify(revised.body)).toBe(200);
    expect(revised.body.note).toBe('已电话致歉并回访确认满意');
    expect(revised.body.events.map((e) => e.kind)).toEqual(['submit', 'review', 'review', 'review']);
    // 数据库守卫同样禁止退回未闭环、禁止闭环后篡改原始差评、禁止删除
    await expect(ctx.sql`UPDATE cs_reviews SET status = 'pending' WHERE id = ${id}`).rejects.toThrow();
    await expect(ctx.sql`UPDATE cs_reviews SET content = '篡改原话' WHERE id = ${id}`).rejects.toThrow();
    await expect(ctx.sql`DELETE FROM cs_reviews WHERE id = ${id}`).rejects.toThrow();
  });
  await step('未闭环 pending 填好对客回复可一步直接闭环（3A），且闭环通知仅走站内消息不进强制弹窗队列（5A）', async () => {
    const { id } = await submit(cs, 'front', '一步闭环测试：更衣柜编号模糊');
    // 先消掉登记时的第 1 步强制弹窗
    await api(ctx.app, frontLead, 'POST', `/api/cs-reviews/${id}/seen`, { action: 'ack' });
    const d = await detail(cs, id);
    const closed = await review(cs, id, { version: d.version, status: 'closed', note: '已更换清晰柜号牌并向客人致歉', notifyHeads: true });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(closed.body.status).toBe('closed');
    expect(closed.body.stage).toBe('closed');
    // 闭环抄送给负责人只发站内消息，绝不进 pendingAlerts 占屏弹窗队列
    const leadMe = (await api<CsMe>(ctx.app, frontLead, 'GET', '/api/cs-reviews/me')).body;
    expect(leadMe.pendingAlerts.some((a) => a.reviewId === id)).toBe(false);
    expect((await notices(frontLeadId)).at(-1)?.title).toContain('已闭环');
  });
  await step('评查结果原样重提只算一次', async () => {
    const { id } = await submit(cs, 'front', '前台没人接电话');
    const d = await detail(cs, id);
    const body = { clientKey: randomUUID(), version: d.version, status: 'checking', note: '查了监控属实' };
    const a = await api<CsReviewDetail>(ctx.app, cs, 'POST', `/api/cs-reviews/${id}/review`, body);
    const b = await api<CsReviewDetail>(ctx.app, cs, 'POST', `/api/cs-reviews/${id}/review`, body);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b.body.events.filter((e) => e.kind === 'review')).toHaveLength(1);
  });
  await step('批量闭环一步闭环所有未闭环差评，跳过已闭环的，原样重提回答一样', async () => {
    const p = await submit(cs, 'kitchen', '筷子不干净');
    const c = await submit(cs, 'kitchen', '服务员态度差');
    const cd = await detail(cs, c.id);
    await review(cs, c.id, { version: cd.version, status: 'closed', note: '已提前闭环' });
    const body = { clientKey: randomUUID(), ids: [p.id, c.id] };
    const r = await api<CsBatchResult>(ctx.app, cs, 'POST', '/api/cs-reviews/batch-close', body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.closed).toEqual([p.id]);
    expect(r.body.skipped).toEqual([{ id: c.id, reason: '已经闭环' }]);
    const again = await api<CsBatchResult>(ctx.app, cs, 'POST', '/api/cs-reviews/batch-close', body);
    expect(again.body.closed).toEqual([p.id]);
    expect((await detail(cs, p.id)).status).toBe('closed');
    const none = await api(ctx.app, cs, 'POST', '/api/cs-reviews/batch-close', { clientKey: randomUUID(), ids: [p.id] });
    expect(code(none)).toBe('NOTHING_TO_CLOSE');
  });
});

test('转发、回复与看过', async ({ step }) => {
  await step('转发给指定的人并自动抄送负责人；时限过了没回复标红；只有负责人能回复；回复后回到客服部复核', async () => {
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
    expect((await notices(csId)).at(-1)).toMatchObject({ title: '出品部提交了部门回复', link: `/admin/cs-reviews/review?review=${id}` });
    // 回复整改同步把负责人名下该条差评的站内通知标为已读（KF24）
    const leadNotices = await notices(kitchenLeadId);
    expect(leadNotices.every((n) => !n.link.includes(`review=${id}`) || n.readAt !== null)).toBe(true);
    // 客服部再评查后不再是待复核
    const after = await review(cs, id, { version: ok.body.version, status: 'checking', note: '复核整改到位' });
    expect(after.body.replyToCheck).toBe(false);
  });
  await step('负责人打开差评算看过，别人打开不算', async () => {
    const { id } = await submit(cs, 'kitchen', '包间空调不凉');
    await api(ctx.app, kitchenStaff, 'POST', `/api/cs-reviews/${id}/seen`);
    expect((await detail(cs, id)).headCc?.readAt).toBeNull();
    const r = await api<{ marked: number }>(ctx.app, kitchenLead, 'POST', `/api/cs-reviews/${id}/seen`);
    expect(r.body.marked).toBe(1);
    expect((await detail(cs, id)).headCc?.readAt).not.toBeNull();
  });
});

test('公示栏、统计与抄送记录', async ({ step }) => {
  await step('按部门、状态筛选与分页；统计、抄送记录与导出', async () => {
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
  await step('勾选的几条：公示栏只取这几条，导出 CSV 只导这几条（代码包第二版）', async () => {
    const a = await submit(cs, 'kitchen', '勾选导出 A：米饭夹生');
    const b = await submit(cs, 'front', '勾选导出 B：毛巾有味');
    const list = (await api<CsReviewPage>(ctx.app, kitchenStaff, 'GET', `/api/cs-reviews?status=all&ids=${b.id},${a.id}`)).body;
    expect(list.items.map((i) => i.id).sort()).toEqual([a.id, b.id].sort());
    const csv = await ctx.app.inject({ method: 'GET', url: `/api/cs-reviews/export.csv?status=all&ids=${a.id},${b.id}`, headers: { cookie: cs } });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain('米饭夹生');
    expect(csv.body).toContain('毛巾有味');
    expect(csv.body.trim().split('\n')).toHaveLength(3);
    expect(decodeURIComponent(String(csv.headers['content-disposition']))).toContain('勾选2条');
    // 格式不对、超过上限的拒绝
    expect((await api(ctx.app, cs, 'GET', '/api/cs-reviews?ids=1,x')).status).toBe(400);
    const many = Array.from({ length: 101 }, (_, i) => i + 1).join(',');
    expect((await api(ctx.app, cs, 'GET', `/api/cs-reviews?ids=${many}`)).status).toBe(400);
  });
  await step('实时动态：新的在前，一次转发几条并成一条，带抄送；全店都能看（KF16），平板看不到', async () => {
    const a = await submit(cs, 'kitchen', '动态 A：汤太咸');
    const b = await submit(cs, 'front', '动态 B：拖鞋太小');
    const fw = await api<{ sendId: number }>(ctx.app, cs, 'POST', '/api/cs-reviews/forward', { clientKey: randomUUID(), ids: [a.id, b.id], to: [], note: '一起看看', dueHours: null });
    expect(fw.status, JSON.stringify(fw.body)).toBe(200);
    const r = await api<CsActivity[]>(ctx.app, cs, 'GET', '/api/cs-reviews/activity');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [first, second] = r.body;
    expect(first).toMatchObject({ kind: 'forward', note: '一起看看', staffName: '大客户小王' });
    expect(first!.reviews.map((x) => x.id)).toEqual([a.id, b.id].sort((x, y) => x - y));
    expect(
      first!.recipients
        .filter((x) => x.role === 'cc')
        .map((x) => x.deptKey)
        .sort(),
    ).toEqual(['front', 'kitchen']);
    expect(second).toMatchObject({ kind: 'submit', status: 'pending', reviews: [expect.objectContaining({ id: b.id, content: '动态 B：拖鞋太小' })] });
    // 时间倒排
    const times = r.body.map((x) => Date.parse(x.createdAt));
    expect([...times].sort((x, y) => y - x)).toEqual(times);
    expect((await api<CsActivity[]>(ctx.app, cs, 'GET', '/api/cs-reviews/activity?limit=3')).body).toHaveLength(3);
    // 店主 2026-12-14（KF16）：全店都可以看；平板这种专用账号照旧看不到
    const staffView = await api<CsActivity[]>(ctx.app, kitchenStaff, 'GET', '/api/cs-reviews/activity');
    expect(staffView.status).toBe(200);
    expect(staffView.body[0]).toMatchObject({ kind: 'forward', note: '一起看看' });
    await createStaff(ctx.sql, { username: 'pad2', displayName: '平板二', role: 'tablet', password: PASSWORD, mustChangePassword: false });
    const pad = await login(ctx.app, 'pad2');
    expect((await api(ctx.app, pad, 'GET', '/api/cs-reviews/activity')).status).toBe(403);
    expect((await api(ctx.app, pad, 'GET', '/api/cs-reviews/ranking')).status).toBe(403);
  });
  await step('改进关注榜：全店都能看，按近 7 天 / 近一个月 / 全部排（KF13）', async () => {
    const get = async (range: string) => {
      const r = await api<CsRanking>(ctx.app, kitchenStaff, 'GET', `/api/cs-reviews/ranking?range=${range}`);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body;
    };
    // 用别的用例都不登记的客服部，条数是绝对的（不拿前后两次的差，免得两次之间跨过零点、窗口挪了一天）；
    // 三条的日期离范围边界都留了余量：用例与服务端的「今天」差一天（跨零点）时进哪个范围也不变（可靠性清单 R40）
    const cs_ = (r: CsRanking) => r.byDept.find((d) => d.deptKey === 'cs')?.n ?? 0;
    await submit(cs, 'cs', '关注榜：今天的');
    await submit(cs, 'cs', '关注榜：十天前的', { occurredOn: shiftDate(today(), -10) });
    await submit(cs, 'cs', '关注榜：四十天前的', { occurredOn: shiftDate(today(), -40) });
    const week = await get('week');
    const month = await get('month');
    const all = await get('all');
    // 今天的三个范围都算；十天前的不进近 7 天；四十天前的只进全部
    expect([cs_(week), cs_(month), cs_(all)]).toEqual([1, 2, 3]);
    // 起止日期按服务端的今天往前数（与公示栏日期快捷同一种数法）；服务端的今天与用例的今天最多差一天
    expect([shiftDate(today(), -1), today(), shiftDate(today(), 1)]).toContain(month.to);
    expect(week).toMatchObject({ range: 'week', from: shiftDate(week.to, -7) });
    expect(month).toMatchObject({ range: 'month', from: shiftDate(month.to, -30) });
    expect(all).toMatchObject({ range: 'all', from: CS_ALL_FROM });
    for (const r of [week, month, all]) {
      expect(r.total).toBe(r.byDept.reduce((a, d) => a + d.n, 0));
      expect(r.depts).toBe(r.byDept.length);
      expect(r.byDept.map((d) => d.n)).toEqual(r.byDept.map((d) => d.n).sort((a, b) => b - a));
    }
    // 不写范围按近一个月；和统计条的近一个月同一个口径（两次请求之间跨了零点就再取一次，比的是同一天的窗口）
    let plain: CsRanking | undefined;
    let stats: CsStats | undefined;
    for (let i = 0; i < 2 && (!plain || plain.to !== stats!.monthTo); i++) {
      plain = (await api<CsRanking>(ctx.app, kitchenStaff, 'GET', '/api/cs-reviews/ranking')).body;
      stats = (await api<CsStats>(ctx.app, kitchenStaff, 'GET', '/api/cs-reviews/stats')).body;
    }
    expect(plain!.range).toBe('month');
    expect(plain!.byDept).toEqual(stats!.byDept);
    expect((await api(ctx.app, kitchenStaff, 'GET', '/api/cs-reviews/ranking?range=year')).status).toBe(400);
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

describe('多部门联动、多选责任人、评查导图与应用总开关（KF20–KF24）', () => {
  const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex').toString('base64');
  const uploadBy = async (cookie: string, name = '评查图.png') => {
    const r = await api<{ id: number }>(ctx.app, cookie, 'POST', '/api/oa/attachments', { clientKey: randomUUID(), fileName: name, mime: 'image/png', data: PNG });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.id;
  };

  test('联动登记、责任人选择和停用', async ({ step }) => {
    await step('登记多部门联动：推送全部涉及部门负责人，按任一部门均可筛选，任一涉及部门负责人可回复并标已读', async () => {
      const body = { clientKey: randomUUID(), occurredOn: today(), deptKeys: ['kitchen', 'front'], content: '多部门测试：前厅引导慢且出品凉了', summary: '跨部门协同' };
      const created = await api<{ id: number }>(ctx.app, cs, 'POST', '/api/cs-reviews', body);
      expect(created.status, JSON.stringify(created.body)).toBe(200);
      const id = created.body.id;

      // 幂等校验：部门集合不同必须报冲突
      const conflictRes = await api(ctx.app, cs, 'POST', '/api/cs-reviews', { ...body, deptKeys: ['kitchen'] });
      expect(code(conflictRes)).toBe('IDEMPOTENCY_CONFLICT');

      const d = await detail(cs, id);
      expect(d.deptKey).toBe('kitchen');
      expect(d.deptName).toBe('出品部、前厅部');
      expect(d.departments.map((x) => x.key)).toEqual(['kitchen', 'front']);
      expect(d.headCcs.map((c) => c.deptKey)).toEqual(['kitchen', 'front']);
      expect(d.heads.map((h) => h.head?.id)).toEqual([kitchenLeadId, frontLeadId]);

      // 两位负责人均收到提醒、均进入强制提醒队列且都可回复
      expect((await notices(kitchenLeadId)).at(-1)?.title).toContain('出品部、前厅部');
      expect((await notices(frontLeadId)).at(-1)?.title).toContain('出品部、前厅部');
      const kitchenMe0 = (await api<CsMe>(ctx.app, kitchenLead, 'GET', '/api/cs-reviews/me')).body;
      const frontMe0 = (await api<CsMe>(ctx.app, frontLead, 'GET', '/api/cs-reviews/me')).body;
      expect(kitchenMe0.pendingAlerts.some((a) => a.reviewId === id && a.myDeptNames === '出品部')).toBe(true);
      expect(frontMe0.pendingAlerts.some((a) => a.reviewId === id && a.myDeptNames === '前厅部')).toBe(true);
      expect(kitchenMe0.serverNow).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect((await detail(kitchenLead, id)).canReply).toBe(true);
      expect((await detail(frontLead, id)).canReply).toBe(true);
      expect((await detail(kitchenStaff, id)).canReply).toBe(false);

      // 按任一涉及部门均可筛选出来；服务端 mine=1&onlyPendingReply=1 精准返回待本人回复的记录
      const byKitchen = (await api<CsReviewPage>(ctx.app, kitchenStaff, 'GET', '/api/cs-reviews?dept=kitchen&status=all')).body;
      const byFront = (await api<CsReviewPage>(ctx.app, kitchenStaff, 'GET', '/api/cs-reviews?dept=front&status=all')).body;
      expect(byKitchen.items.some((x) => x.id === id)).toBe(true);
      expect(byFront.items.some((x) => x.id === id)).toBe(true);
      const frontPending0 = (await api<CsReviewPage>(ctx.app, frontLead, 'GET', '/api/cs-reviews?mine=1&onlyPendingReply=1')).body;
      expect(frontPending0.items.some((x) => x.id === id && x.myNeedsReply)).toBe(true);

      // 非负责人尝试回复返回 NOT_DEPT_HEAD（不把普通业务 403 错判成通用门禁）
      const nonHeadReply = await api(ctx.app, kitchenStaff, 'POST', `/api/cs-reviews/${id}/reply`, {
        clientKey: randomUUID(),
        note: '普通员工误操作',
        planDate: null,
        imageIds: [],
      });
      expect(nonHeadReply.status).toBe(403);
      expect(code(nonHeadReply)).toBe('NOT_DEPT_HEAD');

      // 前厅负责人带图回复整改：前厅自己留痕并消待办，但绝不过滤或消解出品部负责人的查看与整改待办！
      const replyImg = await uploadBy(frontLead, '整改图.png');
      const replied = await api<CsReviewDetail>(ctx.app, frontLead, 'POST', `/api/cs-reviews/${id}/reply`, {
        clientKey: randomUUID(),
        note: '前厅已优化取牌流程并附现场整改图',
        planDate: null,
        imageIds: [replyImg],
      });
      expect(replied.status, JSON.stringify(replied.body)).toBe(200);
      expect(replied.body).toMatchObject({ myNeedsReply: false, needsReply: true, replyToCheck: true });
      expect(replied.body.events.at(-1)?.images.map((i) => i.id)).toEqual([replyImg]);
      expect(replied.body.headCcs.find((c) => c.deptKey === 'front')?.readAt).not.toBeNull();
      expect(replied.body.headCcs.find((c) => c.deptKey === 'kitchen')?.readAt).toBeNull();
      expect(replied.body.deptTracks.find((t) => t.deptKey === 'front')?.repliedAt).not.toBeNull();
      expect(replied.body.deptTracks.find((t) => t.deptKey === 'kitchen')?.repliedAt).toBeNull();
      const frontNotice = (await notices(frontLeadId)).find((n) => n.link === `/crm/cs-board?review=${id}`);
      expect(frontNotice?.readAt).not.toBeNull();

      // 出品负责人仍必须独立查看并留痕、仍保有强制弹窗与待整改计数
      const kitchenMeMid = (await api<CsMe>(ctx.app, kitchenLead, 'GET', '/api/cs-reviews/me')).body;
      expect(kitchenMeMid.pendingAlerts.some((a) => a.reviewId === id)).toBe(true);
      expect(kitchenMeMid.pendingReplyCount).toBeGreaterThanOrEqual(1);
      const kitchenDetailMid = await detail(kitchenLead, id);
      expect(kitchenDetailMid.myNeedsReply).toBe(true);
      expect(kitchenDetailMid.myUnreadCc).toBe(true);
      const frontPendingAfter = (await api<CsReviewPage>(ctx.app, frontLead, 'GET', '/api/cs-reviews?mine=1&onlyPendingReply=1')).body;
      expect(frontPendingAfter.items.some((x) => x.id === id)).toBe(false);
      const kitchenPendingMid = (await api<CsReviewPage>(ctx.app, kitchenLead, 'GET', '/api/cs-reviews?mine=1&onlyPendingReply=1')).body;
      expect(kitchenPendingMid.items.some((x) => x.id === id)).toBe(true);

      // 出品负责人先勾选「我已知晓」留痕（审计记录 cs_review_seen），弹窗解除但仍需回复整改
      const kitchenAck = await api<{ marked: number }>(ctx.app, kitchenLead, 'POST', `/api/cs-reviews/${id}/seen`, { action: 'ack' });
      expect(kitchenAck.status).toBe(200);
      expect(kitchenAck.body.marked).toBe(1);
      const kitchenMeAcked = (await api<CsMe>(ctx.app, kitchenLead, 'GET', '/api/cs-reviews/me')).body;
      expect(kitchenMeAcked.pendingAlerts.some((a) => a.reviewId === id)).toBe(false);
      expect(kitchenMeAcked.pendingReplyCount).toBeGreaterThanOrEqual(1);
      const seenAudits = await ctx.sql<{ staffId: number; detail: { action?: string } }[]>`
        SELECT staff_id, detail FROM audit_logs WHERE action = 'cs_review_seen' AND target_id = ${String(id)}`;
      expect(seenAudits.some((a) => Number(a.staffId) === frontLeadId)).toBe(true);
      expect(seenAudits.some((a) => Number(a.staffId) === kitchenLeadId && a.detail?.action === 'ack')).toBe(true);

      // 出品负责人也提交整改回复后，全部涉及部门均完成留痕与回复，needsReply 才转 false；且两次回复均独立发通知给管理端不互相覆盖
      const kitchenReplied = await api<CsReviewDetail>(ctx.app, kitchenLead, 'POST', `/api/cs-reviews/${id}/reply`, {
        clientKey: randomUUID(),
        note: '出品部已加装保温灯并复核出餐温度',
        planDate: null,
        imageIds: [],
      });
      expect(kitchenReplied.status, JSON.stringify(kitchenReplied.body)).toBe(200);
      expect(kitchenReplied.body).toMatchObject({ myNeedsReply: false, needsReply: false, replyToCheck: true });
      expect(kitchenReplied.body.deptTracks.every((t) => t.readAt !== null && t.repliedAt !== null)).toBe(true);
      const csReplyNotices = (await notices(csId)).filter((n) => n.link === `/admin/cs-reviews/review?review=${id}`);
      expect(csReplyNotices.length).toBeGreaterThanOrEqual(2);
    });
    await step('批量转发多条差评：逐条查看留痕互不串读，看完一条绝不误标同批其他差评为已读', async () => {
      const r1 = await submit(cs, 'kitchen', '批量转发防串读测试 A：出菜偏咸');
      const r2 = await submit(cs, 'kitchen', '批量转发防串读测试 B：餐具未擦干');
      // 先消掉登记时的单条抄送，再由客服一次批量转发两条
      await api(ctx.app, kitchenLead, 'POST', `/api/cs-reviews/${r1.id}/seen`, { action: 'ack' });
      await api(ctx.app, kitchenLead, 'POST', `/api/cs-reviews/${r2.id}/seen`, { action: 'ack' });
      const fw = await api<{ sendId: number }>(ctx.app, cs, 'POST', '/api/cs-reviews/forward', {
        clientKey: randomUUID(),
        ids: [r1.id, r2.id],
        to: [],
        note: '请逐条核查这两条出品差评',
        dueHours: 24,
      });
      expect(fw.status, JSON.stringify(fw.body)).toBe(200);

      // 两条均进入出品负责人强制提醒队列
      const meBefore = (await api<CsMe>(ctx.app, kitchenLead, 'GET', '/api/cs-reviews/me')).body;
      expect(meBefore.pendingAlerts.some((a) => a.reviewId === r1.id)).toBe(true);
      expect(meBefore.pendingAlerts.some((a) => a.reviewId === r2.id)).toBe(true);

      // 只确认第 1 条：第 1 条已读留痕，第 2 条仍未读、仍在强制提醒队列中
      const seen1 = await api<{ marked: number }>(ctx.app, kitchenLead, 'POST', `/api/cs-reviews/${r1.id}/seen`, { sendId: fw.body.sendId, action: 'ack' });
      expect(seen1.body.marked).toBe(1);
      const meMid = (await api<CsMe>(ctx.app, kitchenLead, 'GET', '/api/cs-reviews/me')).body;
      expect(meMid.pendingAlerts.some((a) => a.reviewId === r1.id)).toBe(false);
      expect(meMid.pendingAlerts.some((a) => a.reviewId === r2.id)).toBe(true);
      expect((await detail(kitchenLead, r1.id)).myUnreadCc).toBe(false);
      expect((await detail(kitchenLead, r2.id)).myUnreadCc).toBe(true);
      expect((await detail(cs, r2.id)).headCcs.find((c) => c.deptKey === 'kitchen')?.readAt).toBeNull();

      // 再确认第 2 条：整批收口，两条均已读
      const seen2 = await api<{ marked: number }>(ctx.app, kitchenLead, 'POST', `/api/cs-reviews/${r2.id}/seen`, { sendId: fw.body.sendId, action: 'ack' });
      expect(seen2.body.marked).toBe(1);
      expect((await detail(kitchenLead, r2.id)).myUnreadCc).toBe(false);
      expect((await detail(cs, r2.id)).headCcs.find((c) => c.deptKey === 'kitchen')?.readAt).not.toBeNull();

      // 回归（Codex P1 #1）：单次批量转发超过 60 条（65 条）时，先确认前 60 条后剩余 5 条必须仍能进入 pendingAlerts 不饥饿
      const bulkIds: number[] = [];
      for (let i = 0; i < 65; i++) {
        const [ins] = await ctx.sql<{ id: number }[]>`
          INSERT INTO cs_reviews (store_id, client_key, occurred_on, dept_key, dept_name, content, created_by)
          VALUES (1, ${randomUUID()}, ${today()}, 'front', '前厅部', ${`超60条批量转发压测 #${i}`}, ${csId})
          RETURNING id`;
        bulkIds.push(Number(ins!.id));
        await ctx.sql`INSERT INTO cs_review_departments (review_id, dept_key, dept_name) VALUES (${ins!.id}, 'front', '前厅部')`;
      }
      const bulkFw = await api<{ sendId: number }>(ctx.app, cs, 'POST', '/api/cs-reviews/forward', {
        clientKey: randomUUID(),
        ids: bulkIds,
        to: [],
        note: '超60条批量转发压测',
        dueHours: null,
      });
      expect(bulkFw.status, JSON.stringify(bulkFw.body)).toBe(200);
      const firstBatch = (await api<CsMe>(ctx.app, frontLead, 'GET', '/api/cs-reviews/me')).body.pendingAlerts.filter((a) => a.sendId === bulkFw.body.sendId);
      expect(firstBatch).toHaveLength(60);
      for (const a of firstBatch) {
        await api(ctx.app, frontLead, 'POST', `/api/cs-reviews/${a.reviewId}/seen`, { sendId: bulkFw.body.sendId, action: 'ack' });
      }
      const restBatch = (await api<CsMe>(ctx.app, frontLead, 'GET', '/api/cs-reviews/me')).body.pendingAlerts.filter((a) => a.sendId === bulkFw.body.sendId);
      expect(restBatch).toHaveLength(5);
      for (const a of restBatch) {
        await api(ctx.app, frontLead, 'POST', `/api/cs-reviews/${a.reviewId}/seen`, { sendId: bulkFw.body.sendId, action: 'ack' });
      }
      expect((await api<CsMe>(ctx.app, frontLead, 'GET', '/api/cs-reviews/me')).body.pendingAlerts.some((a) => a.sendId === bulkFw.body.sendId)).toBe(false);

      // 回归（Codex P1 #2）：回复通知使用独立 ref_type='cs_review_reply_event'，打开其他差评绝不误标该回复通知为已读
      const replyTarget = await submit(cs, 'kitchen', '回复通知命名空间隔离测试');
      const rep = await api<CsReviewDetail>(ctx.app, kitchenLead, 'POST', `/api/cs-reviews/${replyTarget.id}/reply`, {
        clientKey: randomUUID(),
        note: '厨房已完成整改',
        planDate: null,
        imageIds: [],
      });
      expect(rep.status).toBe(200);
      const replyEvId = rep.body.events.find((e) => e.kind === 'reply')!.id;
      const [evNotif] = await ctx.sql<{ id: number; refType: string; refId: number; readAt: Date | null }[]>`
        SELECT id, ref_type, ref_id, read_at FROM oa_notifications
        WHERE staff_id = ${csId} AND ref_type = 'cs_review_reply_event' AND ref_id = ${replyEvId}`;
      expect(evNotif).toBeDefined();
      expect(evNotif!.readAt).toBeNull();
      // 打开另一条差评不会误消费 replyEvId 通知；打开 replyTarget 本身才会标已读
      await api(ctx.app, cs, 'POST', `/api/cs-reviews/${r1.id}/seen`, { action: 'view' });
      const [stillUnread] = await ctx.sql<{ readAt: Date | null }[]>`SELECT read_at FROM oa_notifications WHERE id = ${evNotif!.id}`;
      expect(stillUnread!.readAt).toBeNull();
      await api(ctx.app, cs, 'POST', `/api/cs-reviews/${replyTarget.id}/seen`, { action: 'view' });
      const [nowRead] = await ctx.sql<{ readAt: Date | null }[]>`SELECT read_at FROM oa_notifications WHERE id = ${evNotif!.id}`;
      expect(nowRead!.readAt).not.toBeNull();
    });
    await step('实时评查多选责任人与导入图片：同步抄送部门负责人并提醒所选责任人，图片按本店严格隔离', async () => {
      const { id } = await submit(cs, 'kitchen', '实时评查多选责任人测试：面条坨了');
      const before = await detail(cs, id);
      const reviewImg = await uploadBy(cs, '评查现场.png');
      const res = await review(cs, id, {
        version: before.version,
        status: 'checking',
        note: '已核实监控并明确当班责任人',
        ownerStaffIds: [kitchenStaffId, frontLeadId],
        imageIds: [reviewImg],
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.ownerStaffIds).toEqual([kitchenStaffId, frontLeadId].sort((a, b) => a - b));
      expect(res.body.ownerName).toContain('厨房员工');
      expect(res.body.ownerName).toContain('前厅主管');
      expect(res.body.reviewImages.map((i) => i.id)).toEqual([reviewImg]);
      const ev = res.body.events.at(-1)!;
      expect(ev.images.map((i) => i.id)).toEqual([reviewImg]);
      expect(
        ev.recipients
          .filter((r) => r.role === 'to')
          .map((r) => r.staffId)
          .sort(),
      ).toEqual([kitchenStaffId, frontLeadId].sort());
      expect(ev.recipients.filter((r) => r.role === 'cc').map((r) => r.staffId)).toEqual([kitchenLeadId]);
      // 未闭环评查：部门负责人收到的通知提示「部门回复」，普通责任人收到的通知仅提示「查看详情」
      const leadNotice = (await notices(kitchenLeadId)).at(-1);
      const staffNotice = (await notices(kitchenStaffId)).at(-1);
      expect(leadNotice?.body).toContain('责任人：');
      expect(leadNotice?.body).toContain('部门回复');
      expect(staffNotice?.title).toContain('已核实');
      expect(staffNotice?.body).toContain('查看详情');
      expect(staffNotice?.body).not.toContain('部门回复');
      // 评查图本店员工可读
      expect((await ctx.app.inject({ method: 'GET', url: `/api/oa/attachments/${reviewImg}`, headers: { cookie: kitchenStaff } })).statusCode).toBe(200);

      // 结果待确认回归（Codex P1）：已生效的多选责任人评查，即使责任人随后改名或停用，带原 clientKey 原样重提仍应返回已生效结果
      const tempOwnerId = await createStaff(ctx.sql, { username: 'cs_retry_owner', displayName: '原名责任人', role: 'clerk', password: PASSWORD, mustChangePassword: false });
      const retryKey = randomUUID();
      const curVer = res.body.version;
      const retryBody = { clientKey: retryKey, version: curVer, status: 'rectifying', note: '已指定责任人整改', ownerStaffIds: [tempOwnerId] };
      const firstCommit = await api<CsReviewDetail>(ctx.app, cs, 'POST', `/api/cs-reviews/${id}/review`, retryBody);
      expect(firstCommit.status, JSON.stringify(firstCommit.body)).toBe(200);
      await ctx.sql`UPDATE staff SET display_name = '改名后责任人', active = false WHERE id = ${tempOwnerId}`;
      const replay = await api<CsReviewDetail>(ctx.app, cs, 'POST', `/api/cs-reviews/${id}/review`, retryBody);
      expect(replay.status, JSON.stringify(replay.body)).toBe(200);
      expect(replay.body.ownerName).toBe('原名责任人');
      const badReplay = await api(ctx.app, cs, 'POST', `/api/cs-reviews/${id}/review`, { ...retryBody, note: '换了内容' });
      expect(code(badReplay)).toBe('IDEMPOTENCY_CONFLICT');
    });
    await step('应用总开关：关闭后非管理员全部返回 503 CS_REVIEWS_CLOSED，管理员仍可配置开启并记审计', async () => {
      const cur = await api<CsReviewSettings>(ctx.app, cs, 'GET', '/api/admin/cs-reviews/settings');
      expect(cur.status).toBe(200);
      expect(cur.body).toEqual({ enabled: true });

      const off = await api<CsReviewSettings>(ctx.app, cs, 'PUT', '/api/admin/cs-reviews/settings', { enabled: false });
      expect(off.status).toBe(200);
      expect(off.body).toEqual({ enabled: false });

      try {
        // 普通员工与非管理员部门负责人均被 503 拦截，且站内通知列表中隐藏 cs_review 通知（避免死链与幽灵红点）
        for (const path of ['/api/cs-reviews/me', '/api/cs-reviews', '/api/cs-reviews/stats', '/api/cs-reviews/ranking', '/api/cs-reviews/activity']) {
          const blocked = await api(ctx.app, kitchenStaff, 'GET', path);
          expect(blocked.status, path).toBe(503);
          expect(code(blocked), path).toBe('CS_REVIEWS_CLOSED');
        }
        const hiddenNotifs = (await api<{ items: { kind: string }[] }>(ctx.app, kitchenStaff, 'GET', '/api/oa/notifications?status=all')).body;
        expect(hiddenNotifs.items.some((n) => n.kind === 'cs_review')).toBe(false);
        // 管理员仍可访问设置页与数据
        const mgrMe = await api<CsMe>(ctx.app, cs, 'GET', '/api/cs-reviews/me');
        expect(mgrMe.status).toBe(200);
        expect(mgrMe.body.enabled).toBe(false);
      } finally {
        const on = await api<CsReviewSettings>(ctx.app, cs, 'PUT', '/api/admin/cs-reviews/settings', { enabled: true });
        expect(on.status).toBe(200);
        expect(on.body).toEqual({ enabled: true });
      }
      // 开启后普通员工接口与历史差评通知均恢复正常
      expect((await api(ctx.app, kitchenStaff, 'GET', '/api/cs-reviews/me')).status).toBe(200);
      const restoredNotifs = (await api<{ items: { kind: string }[] }>(ctx.app, kitchenStaff, 'GET', '/api/oa/notifications?status=all')).body;
      expect(restoredNotifs.items.some((n) => n.kind === 'cs_review')).toBe(true);
      const audits = await ctx.sql<{ action: string }[]>`SELECT action FROM audit_logs WHERE action = 'cs_reviews_settings_saved'`;
      expect(audits.length).toBeGreaterThanOrEqual(2);
    });
  });
});

describe('差评公示三步闭环与修改权（2026-12-26 拍板 KF25–KF30）', () => {
  test('1A 展开勾选部门员工抄送与回复权 + 2A 勾选涉及员工抄送回大客户部（仅站内消息）+ 4A 未闭环编辑与闭环后改对客回复', async ({ step }) => {
    const k2 = await account('ks2', '厨房二号员', 'kitchen.staff');
    const f1 = await account('fs_cc', '前厅抄送员', 'front.staff');
    let reviewId = 0;
    const submitPayload = {
      clientKey: randomUUID(),
      occurredOn: today(),
      deptKeys: ['kitchen', 'front'],
      ccStaff: [
        { deptKey: 'kitchen', staffId: kitchenStaffId },
        { deptKey: 'front', staffId: f1.id },
      ],
      content: '三步闭环全链路测试：出品偏慢且前台未及时致歉',
      summary: '验证展开勾选员工与三步流转',
      imageIds: [],
    };

    await step('1A：登记多选部门并展开勾选部门员工，负责人与被勾选员工均进入第 1 步强制弹窗队列且享有回复权', async () => {
      const created = await api<{ id: number }>(ctx.app, cs, 'POST', '/api/cs-reviews', submitPayload);
      expect(created.status, JSON.stringify(created.body)).toBe(200);
      reviewId = created.body.id;

      const d = await detail(cs, reviewId);
      expect(d.stage).toBe('awaiting_dept');
      expect(d.ccStaff.map((c) => `${c.deptKey}:${c.staffId}`).sort()).toEqual([`front:${f1.id}`, `kitchen:${kitchenStaffId}`].sort());
      expect(d.involvedStaff.some((s) => s.id === k2.id)).toBe(true);
      // 展开勾选的员工有回复权且进入第 1 步 pendingAlerts；未勾选的同部门普通员工无回复权也不进弹窗
      expect((await detail(kitchenStaff, reviewId)).canReply).toBe(true);
      expect((await detail(f1.cookie, reviewId)).canReply).toBe(true);
      expect((await detail(k2.cookie, reviewId)).canReply).toBe(false);
      const ksMe = (await api<CsMe>(ctx.app, kitchenStaff, 'GET', '/api/cs-reviews/me')).body;
      expect(ksMe.pendingAlerts.some((a) => a.reviewId === reviewId && a.myDeptNames === '出品部')).toBe(true);
      expect(ksMe.pendingReplyCount).toBeGreaterThanOrEqual(1);
      const k2Me = (await api<CsMe>(ctx.app, k2.cookie, 'GET', '/api/cs-reviews/me')).body;
      expect(k2Me.pendingAlerts.some((a) => a.reviewId === reviewId)).toBe(false);
    });

    await step('1A + 2A + 5A：被勾选员工提交部门回复并勾选涉及员工抄送回大客户部（同部门任一人回复即算该部门已回复；大客户部仅收站内消息不弹占屏弹窗）', async () => {
      const replied = await api<CsReviewDetail>(ctx.app, kitchenStaff, 'POST', `/api/cs-reviews/${reviewId}/reply`, {
        clientKey: randomUUID(),
        note: '出品部已核查出餐记录，调整备餐节奏',
        planDate: null,
        imageIds: [],
        mentionStaffIds: [k2.id],
      });
      expect(replied.status, JSON.stringify(replied.body)).toBe(200);
      expect(replied.body.stage).toBe('awaiting_vip');
      // 出品部任意 1 位有权限人回复即算出品部已回复；前厅部仍待回复
      expect(replied.body.deptTracks.find((t) => t.deptKey === 'kitchen')?.repliedAt).not.toBeNull();
      expect(replied.body.deptTracks.find((t) => t.deptKey === 'front')?.repliedAt).toBeNull();
      expect(replied.body.needsReply).toBe(true);
      const replyEv = replied.body.events.find((e) => e.kind === 'reply')!;
      expect(replyEv.ownerStaffIds).toEqual([k2.id]);
      expect(replyEv.ownerName).toBe('厨房二号员');
      // 大客户部负责人与原登记人收到站内消息，但绝不进入 pendingAlerts 占屏弹窗队列（5A）
      const vipLeadInfo = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'vip_lead1'`;
      const vipLeadId = Number(vipLeadInfo[0]!.id);
      expect((await notices(vipLeadId)).some((n) => n.link === `/admin/cs-reviews/review?review=${reviewId}` && n.body.includes('厨房二号员'))).toBe(true);
      expect((await notices(k2.id)).some((n) => n.link === `/crm/cs-board?review=${reviewId}`)).toBe(true);
      const vipMe = (await api<CsMe>(ctx.app, vipLeadCookie, 'GET', '/api/cs-reviews/me')).body;
      expect(vipMe.pendingAlerts.some((a) => a.reviewId === reviewId)).toBe(false);
    });

    await step('4A 未闭环编辑差评：大客户部可修改登记内容并新增抄送员工（仅新增员工收到补送强制弹窗）；同编号重放幂等、改内容拒收；已闭环后禁止调 /edit', async () => {
      const before = await detail(cs, reviewId);
      const editKey = randomUUID();
      const editPayload = {
        clientKey: editKey,
        version: before.version,
        occurredOn: before.occurredOn,
        deptKeys: ['kitchen', 'front'],
        ccStaff: [
          { deptKey: 'kitchen', staffId: kitchenStaffId },
          { deptKey: 'kitchen', staffId: k2.id },
          { deptKey: 'front', staffId: f1.id },
        ],
        content: '三步闭环全链路测试（大客户部补充核实细节）',
        summary: before.summary,
        addImageIds: [],
      };
      const edited = await api<CsReviewDetail>(ctx.app, cs, 'POST', `/api/cs-reviews/${reviewId}/edit`, editPayload);
      expect(edited.status, JSON.stringify(edited.body)).toBe(200);
      expect(edited.body.content).toBe('三步闭环全链路测试（大客户部补充核实细节）');
      expect(edited.body.events.some((e) => e.kind === 'edit')).toBe(true);
      // 同一 clientKey 原样重放幂等，改内容则报 IDEMPOTENCY_CONFLICT
      const editReplay = await api<CsReviewDetail>(ctx.app, cs, 'POST', `/api/cs-reviews/${reviewId}/edit`, editPayload);
      expect(editReplay.status, JSON.stringify(editReplay.body)).toBe(200);
      const editConflict = await api(ctx.app, cs, 'POST', `/api/cs-reviews/${reviewId}/edit`, { ...editPayload, content: '换了另一句内容' });
      expect(code(editConflict)).toBe('IDEMPOTENCY_CONFLICT');
      // 新增勾选的 k2 进入第 1 步补送强制弹窗并获得回复权
      expect((await detail(k2.cookie, reviewId)).canReply).toBe(true);
      const k2MeAfter = (await api<CsMe>(ctx.app, k2.cookie, 'GET', '/api/cs-reviews/me')).body;
      expect(k2MeAfter.pendingAlerts.some((a) => a.reviewId === reviewId && a.kind === 'edit')).toBe(true);

      // 后续另一位管理员再次修改了内容与抄送后，最初登记与首次编辑带原 clientKey 原样重放仍必须按不可变快照幂等返回（结果待确认回归，Codex P1）
      const secondEdit = await api<CsReviewDetail>(ctx.app, cs, 'POST', `/api/cs-reviews/${reviewId}/edit`, {
        clientKey: randomUUID(),
        version: edited.body.version,
        occurredOn: edited.body.occurredOn,
        deptKeys: ['kitchen', 'front'],
        ccStaff: [
          { deptKey: 'kitchen', staffId: kitchenStaffId },
          { deptKey: 'kitchen', staffId: k2.id },
        ],
        content: '三步闭环全链路测试（第二轮管理员继续补充）',
        summary: edited.body.summary,
        addImageIds: [],
      });
      expect(secondEdit.status, JSON.stringify(secondEdit.body)).toBe(200);
      const submitLateReplay = await api<{ id: number }>(ctx.app, cs, 'POST', '/api/cs-reviews', submitPayload);
      expect(submitLateReplay.status, JSON.stringify(submitLateReplay.body)).toBe(200);
      expect(submitLateReplay.body.id).toBe(reviewId);
      const submitLateConflict = await api(ctx.app, cs, 'POST', '/api/cs-reviews', { ...submitPayload, content: '篡改过的原登记' });
      expect(code(submitLateConflict)).toBe('IDEMPOTENCY_CONFLICT');
      const editLateReplay = await api<CsReviewDetail>(ctx.app, cs, 'POST', `/api/cs-reviews/${reviewId}/edit`, editPayload);
      expect(editLateReplay.status, JSON.stringify(editLateReplay.body)).toBe(200);
      expect(editLateReplay.body.content).toBe('三步闭环全链路测试（第二轮管理员继续补充）');
      const editLateConflict = await api(ctx.app, cs, 'POST', `/api/cs-reviews/${reviewId}/edit`, { ...editPayload, content: '篡改过的首次编辑' });
      expect(code(editLateConflict)).toBe('IDEMPOTENCY_CONFLICT');

      // 第 3 步填好「对客回复」保存抄送负责人一步闭环
      const closed = await review(cs, reviewId, {
        version: secondEdit.body.version,
        status: 'closed',
        note: '已联系客人致歉并赠送果盘，客人表示满意',
        ownerStaffIds: [k2.id],
        notifyHeads: true,
      });
      expect(closed.status, JSON.stringify(closed.body)).toBe(200);
      expect(closed.body.status).toBe('closed');
      expect(closed.body.stage).toBe('closed');
      // 已闭环后禁止调 /edit 改原始登记信息，但可调 /review 修改对客回复
      const editAfterClose = await api(ctx.app, cs, 'POST', `/api/cs-reviews/${reviewId}/edit`, {
        clientKey: randomUUID(),
        version: closed.body.version,
        occurredOn: closed.body.occurredOn,
        deptKeys: ['kitchen'],
        ccStaff: [],
        content: '试图闭环后修改原差评',
        summary: '',
        addImageIds: [],
      });
      expect(code(editAfterClose)).toBe('REVIEW_CLOSED');

      const updatedAfterClose = await review(cs, reviewId, {
        version: closed.body.version,
        status: 'closed',
        note: '已再次回访确认客人体验满意并归档',
        ownerStaffIds: [k2.id],
        notifyHeads: true,
      });
      expect(updatedAfterClose.status, JSON.stringify(updatedAfterClose.body)).toBe(200);
      expect(updatedAfterClose.body.note).toBe('已再次回访确认客人体验满意并归档');
      // 闭环后修改再次抄送仅站内消息回执，绝不触发强制弹窗
      const flMe = (await api<CsMe>(ctx.app, frontLead, 'GET', '/api/cs-reviews/me')).body;
      expect(flMe.pendingAlerts.some((a) => a.reviewId === reviewId)).toBe(false);
    });
  });
});
