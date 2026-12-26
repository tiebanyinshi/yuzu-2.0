// 员工小程序 · 差评公示端口与实时同步（员工小程序线，docs/STAFF_MP.md 第 8.2 节、docs/CS_REVIEWS.md）：
//   · 放行 9 条员工端接口（含精确根路径 GET /api/staffmp/cs-reviews），WCP 后台管理与写接口一律 404；
//   · 系统发布多部门差评后，员工小程序立即可见，所有涉及部门负责人均可看到待回复数、实时打开标已读并回复整改，同步更新消息与站内通知状态；
//   · 应用总开关（PUT /api/admin/cs-reviews/settings）关闭后，/api/staffmp/me 隐藏 csReviewsHub 入口且普通员工接口返回 503 CS_REVIEWS_CLOSED，开启后立即恢复。

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CsMe, CsReviewDetail, CsReviewPage } from '../src/shared/cs-reviews';
import { staffMpPath } from '../src/shared/staffmp';
import { buildStaffMpApp } from '../src/server/modules/staffmp';
import { rewriteStaffMpUrl } from '../src/server/modules/staffmp/allowlist';
import { createStaff } from '../src/server/modules/staff';
import { api, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let staffApp: FastifyInstance;

const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function s<T = any>(method: 'GET' | 'POST' | 'PUT', url: string, token?: string | null, payload?: unknown) {
  const res = await staffApp.inject({
    method,
    url,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  const body = res.headers['content-type']?.toString().includes('json') ? res.json() : res.body;
  return { status: res.statusCode, body: body as T };
}

const admin = <T = any>(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => api<T>(ctx.app, ctx.owner, method, url, payload);

async function hire(username: string, displayName: string, position: string) {
  const id = await createStaff(ctx.sql, { username, displayName, role: 'clerk', password: PASSWORD, mustChangePassword: false });
  await ctx.sql`UPDATE staff SET position = ${position}, needs_position = false, position_chosen_at = NULL WHERE id = ${id}`;
  return id;
}

const pwLogin = (username: string) => s<{ token: string; me: { entries: string[] } }>('POST', '/api/staffmp/auth/login', null, { username, password: PASSWORD });

beforeAll(async () => {
  ctx = await setup();
  staffApp = await buildStaffMpApp(ctx.sql, ctx.config, { openCacheMs: 0 });
});

afterAll(async () => {
  await staffApp?.close();
  await ctx?.close();
});

describe('员工小程序 · 差评公示白名单、实时同步与整改回执', () => {
  it('地址改写支持精确根路径 /api/staffmp/cs-reviews 与子路径，直打内部路径拦截 404', () => {
    expect(rewriteStaffMpUrl('/api/staffmp/cs-reviews?status=open')).toBe('/api/cs-reviews?status=open');
    expect(rewriteStaffMpUrl('/api/staffmp/cs-reviews/me')).toBe('/api/cs-reviews/me');
    expect(rewriteStaffMpUrl('/api/cs-reviews')).toBe('/api/staffmp/_not_found');
    expect(rewriteStaffMpUrl('/api/cs-reviews/me')).toBe('/api/staffmp/_not_found');
    expect(staffMpPath('/api/cs-reviews')).toBe('/api/staffmp/cs-reviews');
    expect(staffMpPath('/api/cs-reviews/12/reply')).toBe('/api/staffmp/cs-reviews/12/reply');
  });

  it('WCP 后台管理与写接口在员工小程序端口一律 404，不越界放行', async () => {
    const login = await pwLogin('clerk');
    expect(login.status).toBe(200);
    const tok = login.body.token;
    for (const [method, url] of [
      ['GET', '/api/cs-reviews'],
      ['GET', '/api/cs-reviews/me'],
      ['GET', '/api/staffmp/cs-reviews/sends'],
      ['GET', '/api/staffmp/cs-reviews/staff'],
      ['GET', '/api/staffmp/cs-reviews/export.csv'],
      ['POST', '/api/staffmp/cs-reviews'],
      ['POST', '/api/staffmp/cs-reviews/1/edit'],
      ['POST', '/api/staffmp/cs-reviews/1/review'],
      ['POST', '/api/staffmp/cs-reviews/forward'],
      ['POST', '/api/staffmp/cs-reviews/batch-close'],
      ['GET', '/api/staffmp/admin/cs-reviews/settings'],
      ['PUT', '/api/staffmp/admin/cs-reviews/settings'],
    ] as const) {
      const r = await s(method, url, tok, method === 'GET' ? undefined : {});
      expect([method, url, r.status, r.body.error?.code]).toEqual([method, url, 404, 'NOT_FOUND']);
    }
  });

  it('多部门差评实时同步至小程序，涉及部门负责人打开标已读并回复整改更改消息与通知状态', async () => {
    const frontHeadId = await hire('mp_cs_front_lead', '前厅负责人小张', 'front.lead');
    const kitchenHeadId = await hire('mp_cs_kitchen_lead', '出品负责人小李', 'kitchen.lead');
    await hire('mp_cs_staff', '前厅员工小陈', 'front.staff');
    await ctx.sql`UPDATE org_departments SET head_staff_id = ${frontHeadId} WHERE key = 'front'`;
    await ctx.sql`UPDATE org_departments SET head_staff_id = ${kitchenHeadId} WHERE key = 'kitchen'`;

    const frontLogin = await pwLogin('mp_cs_front_lead');
    const kitchenLogin = await pwLogin('mp_cs_kitchen_lead');
    const staffLogin = await pwLogin('mp_cs_staff');
    expect(frontLogin.body.me.entries).toContain('csReviewsHub');
    expect(staffLogin.body.me.entries).toContain('csReviewsHub');

    // WCP 后台登记一条同时涉及前厅部与出品部的差评
    const today = new Date().toISOString().slice(0, 10);
    const created = await admin<{ id: number }>('POST', '/api/cs-reviews', {
      clientKey: randomUUID(),
      occurredOn: today,
      deptKeys: ['front', 'kitchen'],
      content: '小程序同步测试：客人反映前厅指引慢且餐品偏凉',
      summary: '需前厅与出品联动整改',
      imageIds: [],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const id = created.body.id;

    // 两位涉及部门负责人立即在员工小程序看到待回复、未读通知与跨页强制提醒队列（各自带本部门名称与服务端权威时钟）
    const frontMe0 = await s<CsMe>('GET', '/api/staffmp/cs-reviews/me', frontLogin.body.token);
    const kitchenMe0 = await s<CsMe>('GET', '/api/staffmp/cs-reviews/me', kitchenLogin.body.token);
    expect(frontMe0.status).toBe(200);
    expect(kitchenMe0.status).toBe(200);
    expect(frontMe0.body.enabled).toBe(true);
    expect(frontMe0.body.pendingReplyCount).toBeGreaterThanOrEqual(1);
    expect(frontMe0.body.unreadNoticeCount).toBeGreaterThanOrEqual(1);
    expect(frontMe0.body.pendingAlerts.some((a) => a.reviewId === id && a.myDeptNames === '前厅部')).toBe(true);
    expect(kitchenMe0.body.pendingAlerts.some((a) => a.reviewId === id && a.myDeptNames === '出品部')).toBe(true);
    expect(frontMe0.body.serverNow).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const list = await s<CsReviewPage>('GET', '/api/staffmp/cs-reviews?status=open', staffLogin.body.token);
    expect(list.status).toBe(200);
    expect(list.body.items.some((r) => r.id === id && r.departments.length === 2)).toBe(true);
    expect((await s('GET', '/api/staffmp/cs-reviews/departments', staffLogin.body.token)).status).toBe(200);
    expect((await s('GET', '/api/staffmp/cs-reviews/stats', staffLogin.body.token)).status).toBe(200);
    expect((await s('GET', '/api/staffmp/cs-reviews/ranking?range=month', staffLogin.body.token)).status).toBe(200);
    expect((await s('GET', '/api/staffmp/cs-reviews/activity', staffLogin.body.token)).status).toBe(200);

    // 出品负责人先在弹窗勾选「我已知晓」并记留痕：只清出品的弹窗，前厅的强制弹窗必须依然存在
    const detailBefore = await s<CsReviewDetail>('GET', `/api/staffmp/cs-reviews/${id}`, kitchenLogin.body.token);
    expect(detailBefore.status).toBe(200);
    expect(detailBefore.body.canReply).toBe(true);
    expect(detailBefore.body.myNeedsReply).toBe(true);
    const kitchenAlert = kitchenMe0.body.pendingAlerts.find((a) => a.reviewId === id)!;
    const seen = await s<{ marked: number }>('POST', `/api/staffmp/cs-reviews/${id}/seen`, kitchenLogin.body.token, { sendId: kitchenAlert.sendId, action: 'ack' });
    expect(seen.status).toBe(200);
    expect(seen.body.marked).toBeGreaterThanOrEqual(1);
    const frontMeStillPending = await s<CsMe>('GET', '/api/staffmp/cs-reviews/me', frontLogin.body.token);
    expect(frontMeStillPending.body.pendingAlerts.some((a) => a.reviewId === id)).toBe(true);

    // 前厅负责人上传整改图并提交回复：前厅自己消待办，但出品部仍待整改（多部门互不过滤）
    const img = await s<{ id: number }>('POST', '/api/staffmp/oa/attachments', frontLogin.body.token, {
      clientKey: randomUUID(),
      fileName: 'fix.png',
      mime: 'image/png',
      data: TINY_PNG,
    });
    expect(img.status).toBe(201);
    const replyKey = randomUUID();
    const replyPayload = { clientKey: replyKey, note: '前厅已增加高峰引导岗并联动出品保温出餐', planDate: today, imageIds: [img.body.id] };
    const replied = await s<CsReviewDetail>('POST', `/api/staffmp/cs-reviews/${id}/reply`, frontLogin.body.token, replyPayload);
    expect(replied.status, JSON.stringify(replied.body)).toBe(200);
    expect(replied.body.myNeedsReply).toBe(false);
    expect(replied.body.needsReply).toBe(true);
    expect(replied.body.replyToCheck).toBe(true);
    const replyEvent = replied.body.events.find((e) => e.kind === 'reply');
    expect(replyEvent?.note).toContain('增加高峰引导岗');
    expect(replyEvent?.images).toHaveLength(1);

    // 幂等重提不重复写流水
    const replay = await s<CsReviewDetail>('POST', `/api/staffmp/cs-reviews/${id}/reply`, frontLogin.body.token, replyPayload);
    expect(replay.status).toBe(200);
    expect(replay.body.events.filter((e) => e.kind === 'reply')).toHaveLength(1);

    // 前厅负责人的待回复数、强制提醒与未读通知归零；服务端筛选 mine=1&onlyPendingReply=1 精准区分前厅与出品
    const frontAfter = await s<CsMe>('GET', '/api/staffmp/cs-reviews/me', frontLogin.body.token);
    expect(frontAfter.body.pendingReplyCount).toBe(0);
    expect(frontAfter.body.pendingAlerts.some((a) => a.reviewId === id)).toBe(false);
    expect(frontAfter.body.unreadNoticeCount).toBe(0);
    const kitchenStillNeed = await s<CsMe>('GET', '/api/staffmp/cs-reviews/me', kitchenLogin.body.token);
    expect(kitchenStillNeed.body.pendingReplyCount).toBeGreaterThanOrEqual(1);
    const kitchenPendingList = await s<CsReviewPage>('GET', '/api/staffmp/cs-reviews?mine=1&onlyPendingReply=1', kitchenLogin.body.token);
    expect(kitchenPendingList.body.items.some((r) => r.id === id)).toBe(true);
    const frontPendingList = await s<CsReviewPage>('GET', '/api/staffmp/cs-reviews?mine=1&onlyPendingReply=1', frontLogin.body.token);
    expect(frontPendingList.body.items.some((r) => r.id === id)).toBe(false);

    // 出品负责人随后也提交整改回复：两个部门全部独立留痕与整改，needsReply 才转 false
    const kitchenReplied = await s<CsReviewDetail>('POST', `/api/staffmp/cs-reviews/${id}/reply`, kitchenLogin.body.token, {
      clientKey: randomUUID(),
      note: '出品部已复检出餐温度并调整保温台参数',
      planDate: today,
      imageIds: [],
    });
    expect(kitchenReplied.status, JSON.stringify(kitchenReplied.body)).toBe(200);
    expect(kitchenReplied.body.needsReply).toBe(false);
    expect(kitchenReplied.body.deptTracks.every((t) => t.readAt !== null && t.repliedAt !== null)).toBe(true);
    const kitchenAfter = await s<CsMe>('GET', '/api/staffmp/cs-reviews/me', kitchenLogin.body.token);
    expect(kitchenAfter.body.pendingReplyCount).toBe(0);

    // 普通未被抄送且非负责人员工不能代回复，返回专属业务码 NOT_DEPT_HEAD
    const forbiddenReply = await s('POST', `/api/staffmp/cs-reviews/${id}/reply`, staffLogin.body.token, {
      clientKey: randomUUID(),
      note: '普通员工尝试回复',
      planDate: null,
      imageIds: [],
    });
    expect(forbiddenReply.status).toBe(403);
    expect(forbiddenReply.body.error?.code).toBe('NOT_DEPT_HEAD');
  });

  it('展开勾选的部门员工在员工小程序收到第 1 步强制弹窗、可带涉及员工提交部门回复并抄送回大客户部（仅站内消息）', async () => {
    const ccStaffId = await hire('mp_cs_front_cc', '前厅被抄送员', 'front.staff');
    const mentionId = await hire('mp_cs_front_mention', '前厅涉及同事', 'front.staff');
    const vipHeadId = await hire('mp_cs_vip_head', '大客户主管小周', 'vip.lead');
    await ctx.sql`UPDATE org_departments SET head_staff_id = ${vipHeadId} WHERE key = 'vip'`;

    const ccLogin = await pwLogin('mp_cs_front_cc');
    const vipLogin = await pwLogin('mp_cs_vip_head');
    const today = new Date().toISOString().slice(0, 10);

    const created = await admin<{ id: number }>('POST', '/api/cs-reviews', {
      clientKey: randomUUID(),
      occurredOn: today,
      deptKeys: ['front'],
      ccStaff: [{ deptKey: 'front', staffId: ccStaffId }],
      content: '小程序展开勾选员工测试：前台未主动提供指引',
      summary: '',
      imageIds: [],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const id = created.body.id;

    // 展开勾选员工收到第 1 步强制弹窗且可回复，详情返回涉及部门员工列表
    const ccMe = await s<CsMe>('GET', '/api/staffmp/cs-reviews/me', ccLogin.body.token);
    expect(ccMe.body.pendingAlerts.some((a) => a.reviewId === id && a.myDeptNames === '前厅部')).toBe(true);
    const d = await s<CsReviewDetail>('GET', `/api/staffmp/cs-reviews/${id}`, ccLogin.body.token);
    expect(d.status).toBe(200);
    expect(d.body.canReply).toBe(true);
    expect(d.body.involvedStaff.some((x) => x.id === mentionId)).toBe(true);

    // 被勾选员工提交部门回复并勾选涉及部门员工：该部门即算已回复，大客户部仅收站内消息、不触发强制弹窗
    const replied = await s<CsReviewDetail>('POST', `/api/staffmp/cs-reviews/${id}/reply`, ccLogin.body.token, {
      clientKey: randomUUID(),
      note: '前厅已开展迎宾指引复盘培训',
      planDate: null,
      imageIds: [],
      mentionStaffIds: [mentionId],
    });
    expect(replied.status, JSON.stringify(replied.body)).toBe(200);
    expect(replied.body.needsReply).toBe(false);
    expect(replied.body.stage).toBe('awaiting_vip');
    const vipMe = await s<CsMe>('GET', '/api/staffmp/cs-reviews/me', vipLogin.body.token);
    expect(vipMe.body.pendingAlerts.some((a) => a.reviewId === id)).toBe(false);
    expect(vipMe.body.unreadNoticeCount).toBeGreaterThanOrEqual(1);
  });

  it('应用总开关关闭后 /api/staffmp/me 隐藏 csReviewsHub 且员工端接口回 503 CS_REVIEWS_CLOSED，开启后恢复', async () => {
    const staffLogin = await pwLogin('mp_cs_staff');
    const tok = staffLogin.body.token;
    const off = await admin('PUT', '/api/admin/cs-reviews/settings', { enabled: false });
    expect(off.status).toBe(200);

    const meOff = await s<{ entries: string[] }>('GET', '/api/staffmp/me', tok);
    expect(meOff.status).toBe(200);
    expect(meOff.body.entries).not.toContain('csReviewsHub');

    const closed = await s('GET', '/api/staffmp/cs-reviews', tok);
    expect([closed.status, closed.body.error?.code]).toEqual([503, 'CS_REVIEWS_CLOSED']);

    const on = await admin('PUT', '/api/admin/cs-reviews/settings', { enabled: true });
    expect(on.status).toBe(200);
    const meOn = await s<{ entries: string[] }>('GET', '/api/staffmp/me', tok);
    expect(meOn.body.entries).toContain('csReviewsHub');
    expect((await s('GET', '/api/staffmp/cs-reviews', tok)).status).toBe(200);
  });
});
