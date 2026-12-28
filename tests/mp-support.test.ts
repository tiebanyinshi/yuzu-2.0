// 小程序在线客服集成测试（权限隔离、顾客端发消息/转人工/留言/评价、并发抢单、解绑隔离）
// 重点覆盖 docs/releases/pr-1078.md 要求：
//   - 仅有 mp.support 权限的账号能进入坐席工作台、读取私聊会话/消息并接入回复、处理工单；
//   - 仅有 mp.content 权限的账号不能读取私聊会话/消息或操作坐席接口（全部返回 403）。

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildMpApp } from '../src/server/modules/mp/app';
import { createStaff } from '../src/server/modules/staff';
import { MP_GATEWAY_HEADER, MP_OPENID_HEADER } from '../src/shared/mp';
import { ALL_PERMISSIONS } from '../src/shared/permissions';
import { positionDefaults } from '../src/shared/positions';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

const KEY = 'test-gateway-key-support-0123456789abcdef';
const GUEST_OPENID = 'oGuestSupport001';
const BOUND_OPENID = 'oBoundSupport001';

let ctx: TestContext;
let mp: FastifyInstance;
let supportOnly: string;
let supportPeer: string;
let contentOnly: string;
let boundMemberId: number;
let boundBindingId: number;

const mpReq = (method: 'GET' | 'POST', url: string, openid: string, body?: Record<string, unknown>) =>
  mp.inject({
    method,
    url,
    headers: { [MP_GATEWAY_HEADER]: KEY, [MP_OPENID_HEADER]: openid },
    ...(body !== undefined ? { payload: body } : {}),
  });

beforeAll(async () => {
  ctx = await setup();
  mp = await buildMpApp(ctx.sql, { ...ctx.config, mp: { ...ctx.config.mp, gatewayKey: KEY } });

  // 开放小程序总开关
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/mp/rules', { enabled: true, version: 0 })).status).toBe(200);

  // 通过后台岗位权限接口构造「仅 mp.support」与「仅 mp.content」两个独立岗位账号（不含另一项权限）
  await createStaff(ctx.sql, { username: 'cs_seat_1', displayName: '林舒', role: 'backoffice', position: 'cs.staff', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'cs_seat_2', displayName: '周宁', role: 'backoffice', position: 'cs.lead', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'content_ops', displayName: '内容专员', role: 'backoffice', position: 'security.staff', password: PASSWORD, mustChangePassword: false });

  const csStaffPerms = [...new Set([...positionDefaults('cs.staff', ALL_PERMISSIONS).filter((p) => p !== 'mp.content'), 'mp.support'])];
  const csLeadPerms = [...new Set([...positionDefaults('cs.lead', ALL_PERMISSIONS).filter((p) => p !== 'mp.content'), 'mp.support'])];
  const contentOnlyPerms = ['mp.content'];

  const permRes = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/position-permissions', {
    positions: {
      'cs.staff': csStaffPerms,
      'cs.lead': csLeadPerms,
      'security.staff': contentOnlyPerms,
    },
  });
  expect(permRes.status, JSON.stringify(permRes.body)).toBe(200);

  supportOnly = await login(ctx.app, 'cs_seat_1');
  supportPeer = await login(ctx.app, 'cs_seat_2');
  contentOnly = await login(ctx.app, 'content_ops');

  // 构造一位已绑定会员
  const memberRes = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/members', { name: '林先生', phone: '13800136219', note: '' });
  expect(memberRes.status, JSON.stringify(memberRes.body)).toBe(201);
  boundMemberId = Number(memberRes.body.id);
  const [binding] = await ctx.sql<{ id: number }[]>`
    INSERT INTO mp_bindings (openid, member_id, phone, mock, client_key)
    VALUES (${BOUND_OPENID}, ${boundMemberId}, '13800136219', true, ${randomUUID()})
    RETURNING id`;
  boundBindingId = Number(binding!.id);
});

afterAll(async () => {
  await mp.close();
  await ctx.close();
});

describe('小程序在线客服：权限隔离（mp.support 与 mp.content 互不包含）', () => {
  it('仅有 mp.support 可进入坐席工作台、查看私聊并回复处理工单；仅有 mp.content 一律 403', async () => {
    // 1. 先把人工时段设为全天 00:00–24:00，保证任意运行时间均可转人工
    const openRules = await api(ctx.app, supportOnly, 'PUT', '/api/admin/mp/support/rules', {
      enabled: true,
      humanStart: '00:00',
      humanEnd: '24:00',
      welcomeText: '欢迎致询池里宝安店官方客服部。',
      offlineHint: '当前为非人工时段。',
      version: 0,
    });
    expect(openRules.status, JSON.stringify(openRules.body)).toBe(200);

    // 2. 游客发消息并转人工，提交一条留言工单
    const msgRes = await mpReq('POST', '/api/mp/support/messages', GUEST_OPENID, {
      clientKey: randomUUID(),
      content: '请问明天门票怎么算？',
      faqId: 'ticket',
    });
    expect(msgRes.statusCode).toBe(201);
    const sessionId = msgRes.json().session.session.id as number;
    expect(sessionId).toBeGreaterThan(0);

    const transferRes = await mpReq('POST', '/api/mp/support/transfer', GUEST_OPENID, { topic: 'booking', syncProfile: false });
    expect(transferRes.statusCode).toBe(200);
    expect(transferRes.json().offHours).toBe(false);
    expect(transferRes.json().session.session.mode).toBe('queued');

    const ticketRes = await mpReq('POST', '/api/mp/support/tickets', GUEST_OPENID, {
      clientKey: randomUUID(),
      source: 'callback_request',
      topic: 'booking',
      phone: '13900001234',
      content: '希望明天上午回电确认派对房',
    });
    expect(ticketRes.statusCode).toBe(201);
    const ticketId = ticketRes.json().ticket.id as number;

    // 3. 仅有 mp.content 的账号：能打开 /api/admin/mp（仅含公开规则），但绝不能读私聊或操作坐席接口
    const contentAdmin = await api(ctx.app, contentOnly, 'GET', '/api/admin/mp');
    expect(contentAdmin.status).toBe(200);
    expect(contentAdmin.body.supportRules).toBeDefined();
    expect(contentAdmin.body.sessions).toBeUndefined();
    expect(contentAdmin.body.messages).toBeUndefined();

    expect((await api(ctx.app, contentOnly, 'GET', '/api/admin/mp/support')).status).toBe(403);
    expect((await api(ctx.app, contentOnly, 'GET', `/api/admin/mp/support/sessions/${sessionId}`)).status).toBe(403);
    expect((await api(ctx.app, contentOnly, 'POST', `/api/admin/mp/support/sessions/${sessionId}/claim`, {})).status).toBe(403);
    expect((await api(ctx.app, contentOnly, 'POST', `/api/admin/mp/support/sessions/${sessionId}/reply`, { clientKey: randomUUID(), content: '越权回复' })).status).toBe(403);
    expect((await api(ctx.app, contentOnly, 'POST', `/api/admin/mp/support/sessions/${sessionId}/transfer`, { targetStaffId: ctx.ownerId })).status).toBe(403);
    expect((await api(ctx.app, contentOnly, 'POST', `/api/admin/mp/support/sessions/${sessionId}/close`, {})).status).toBe(403);
    expect((await api(ctx.app, contentOnly, 'POST', `/api/admin/mp/support/tickets/${ticketId}/handle`, { status: 'resolved', handleNote: '越权处理' })).status).toBe(403);
    expect(
      (
        await api(ctx.app, contentOnly, 'PUT', '/api/admin/mp/support/rules', {
          enabled: false,
          humanStart: '10:00',
          humanEnd: '24:00',
          welcomeText: '越权修改',
          offlineHint: '越权修改',
          version: 1,
        })
      ).status,
    ).toBe(403);

    // 4. 仅有 mp.support 的账号：不能改内容开关，但能进入坐席工作台、读私聊、接入、回复、处理工单
    expect((await api(ctx.app, supportOnly, 'PUT', '/api/admin/mp/rules', { enabled: false, version: 1 })).status).toBe(403);
    expect((await api(ctx.app, supportOnly, 'GET', '/api/admin/mp')).status).toBe(200);

    const desk = await api(ctx.app, supportOnly, 'GET', '/api/admin/mp/support');
    expect(desk.status).toBe(200);
    expect(desk.body.stats.queued).toBe(1);
    expect(desk.body.sessions.some((s: { id: number }) => s.id === sessionId)).toBe(true);

    const detail = await api(ctx.app, supportOnly, 'GET', `/api/admin/mp/support/sessions/${sessionId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.messages.length).toBeGreaterThanOrEqual(2);

    const claim = await api(ctx.app, supportOnly, 'POST', `/api/admin/mp/support/sessions/${sessionId}/claim`, {});
    expect(claim.status).toBe(200);
    expect(claim.body.session.mode).toBe('active');

    // 另一名坐席抢单应被行锁与状态拒绝
    const conflictClaim = await api(ctx.app, supportPeer, 'POST', `/api/admin/mp/support/sessions/${sessionId}/claim`, {});
    expect(conflictClaim.status).toBe(409);

    const reply = await api(ctx.app, supportOnly, 'POST', `/api/admin/mp/support/sessions/${sessionId}/reply`, {
      clientKey: randomUUID(),
      content: '您好，已为您核对明天派对房余量。',
    });
    expect(reply.status).toBe(200);
    expect(reply.body.messages.some((m: { content: string }) => m.content === '您好，已为您核对明天派对房余量。')).toBe(true);

    // 顾客端看到未读数 2（接入问候 + 人工回复）
    const unread = await mpReq('GET', '/api/mp/support/unread', GUEST_OPENID);
    expect(unread.statusCode).toBe(200);
    expect(unread.json().unreadCount).toBe(2);

    // 处理工单
    const handled = await api(ctx.app, supportOnly, 'POST', `/api/admin/mp/support/tickets/${ticketId}/handle`, {
      status: 'resolved',
      handleNote: '已致电确认预约',
    });
    expect(handled.status).toBe(200);
    expect(handled.body.status).toBe('resolved');

    // 结束会话并提交低分评价，自动生成低分主管回访单
    expect((await api(ctx.app, supportOnly, 'POST', `/api/admin/mp/support/sessions/${sessionId}/close`, {})).status).toBe(200);
    const rated = await mpReq('POST', '/api/mp/support/rate', GUEST_OPENID, {
      sessionId,
      score: 2,
      tags: ['需进一步核实'],
      needCallback: true,
      phone: '13900001234',
    });
    expect(rated.statusCode).toBe(200);
    expect(rated.json().callbackTicketNo).toMatch(/^CS-\d{8}-/);
  });

  it('会员解绑后原微信再读客服会话，不再返回前会员档案与余额摘要', async () => {
    const before = await mpReq('GET', '/api/mp/support/session', BOUND_OPENID);
    expect(before.statusCode).toBe(200);
    expect(before.json().member?.memberId).toBe(boundMemberId);

    // 解绑该微信
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/admin/mp/bindings/${boundBindingId}/unbind`, { clientKey: randomUUID(), reason: '换微信测试' })).status).toBe(200);

    const after = await mpReq('GET', '/api/mp/support/session', BOUND_OPENID);
    expect(after.statusCode).toBe(200);
    expect(after.json().member).toBeNull();
  });
});
