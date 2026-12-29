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

describe('小程序在线客服：client_key 归属与载荷防重（阻断跨用户 IDOR）及回访安全闭环', () => {
  it('createSupportTicket：跨用户撞 client_key 拒回 409 且不泄露他人工单；同用户改内容拒回 409；原样重提幂等返回', async () => {
    const userA = `oSupportIdorA-${randomUUID().slice(0, 8)}`;
    const userB = `oSupportIdorB-${randomUUID().slice(0, 8)}`;
    const key = randomUUID();

    const first = await mpReq('POST', '/api/mp/support/tickets', userA, {
      clientKey: key,
      source: 'callback_request',
      topic: 'bill',
      phone: '13911112222',
      content: '顾客A的私人消费账单申诉内容',
    });
    expect(first.statusCode).toBe(201);
    expect(first.json().replayed).toBe(false);
    const ticketId = first.json().ticket.id as number;

    // 客服录入内部处理备注
    const handled = await api(ctx.app, supportOnly, 'POST', `/api/admin/mp/support/tickets/${ticketId}/handle`, {
      status: 'handling',
      handleNote: '顾客A专项核查备注（仅本人与坐席可见）',
    });
    expect(handled.status).toBe(200);

    // 另一位微信用户撞到同一个 clientKey（无论内容不同还是完全相同）都必须 409，绝不返回顾客A的工单、手机号或备注
    const crossDiff = await mpReq('POST', '/api/mp/support/tickets', userB, {
      clientKey: key,
      source: 'callback_request',
      topic: 'booking',
      phone: '13899998888',
      content: '顾客B的新预约留言',
    });
    expect(crossDiff.statusCode).toBe(409);
    expect(crossDiff.json().error.code).toBe('CLIENT_KEY_REUSED');
    expect(crossDiff.body).not.toContain('顾客A');
    expect(crossDiff.body).not.toContain('139****2222');

    const crossSame = await mpReq('POST', '/api/mp/support/tickets', userB, {
      clientKey: key,
      source: 'callback_request',
      topic: 'bill',
      phone: '13911112222',
      content: '顾客A的私人消费账单申诉内容',
    });
    expect(crossSame.statusCode).toBe(409);
    expect(crossSame.json().error.code).toBe('CLIENT_KEY_REUSED');

    // 顾客A用同一编号改内容或改手机号也不得静默吞单
    const sameUserDiffContent = await mpReq('POST', '/api/mp/support/tickets', userA, {
      clientKey: key,
      source: 'callback_request',
      topic: 'bill',
      phone: '13911112222',
      content: '顾客A补充了另一条完全不同的留言',
    });
    expect(sameUserDiffContent.statusCode).toBe(409);
    expect(sameUserDiffContent.json().error.code).toBe('CLIENT_KEY_REUSED');

    const sameUserDiffPhone = await mpReq('POST', '/api/mp/support/tickets', userA, {
      clientKey: key,
      source: 'callback_request',
      topic: 'bill',
      phone: '13933334444',
      content: '顾客A的私人消费账单申诉内容',
    });
    expect(sameUserDiffPhone.statusCode).toBe(409);
    expect(sameUserDiffPhone.json().error.code).toBe('CLIENT_KEY_REUSED');

    // 顾客A完全一致重提：幂等返回原工单
    const replay = await mpReq('POST', '/api/mp/support/tickets', userA, {
      clientKey: key,
      source: 'callback_request',
      topic: 'bill',
      phone: '13911112222',
      content: '顾客A的私人消费账单申诉内容',
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().replayed).toBe(true);
    expect(replay.json().ticket.id).toBe(ticketId);
  });

  it('sendMemberSupportMessage 与 replySupportSession：按归属、角色与载荷严格校验防重（含 jsonb 卡片）', async () => {
    const userA = `oSupportMsgA-${randomUUID().slice(0, 8)}`;
    const userB = `oSupportMsgB-${randomUUID().slice(0, 8)}`;
    const msgKey = randomUUID();
    const card = {
      kind: 'bill',
      kicker: '发送账单 · 消费',
      title: '消费 -¥399',
      desc: '2026-12-28 · 晚餐自助',
    };

    const m1 = await mpReq('POST', '/api/mp/support/messages', userA, {
      clientKey: msgKey,
      content: '帮我核对一下这笔消费',
      card,
    });
    expect(m1.statusCode).toBe(201);
    const sessA = m1.json().session.session.id as number;

    // 原样重提（含 jsonb 卡片键顺序规范化）：幂等返回 200
    const mReplay = await mpReq('POST', '/api/mp/support/messages', userA, {
      clientKey: msgKey,
      content: '帮我核对一下这笔消费',
      card: { desc: card.desc, title: card.title, kicker: card.kicker, kind: card.kind },
    });
    expect(mReplay.statusCode).toBe(200);
    expect(mReplay.json().replayed).toBe(true);

    // 另一位微信用户撞号（即使文案与卡片完全相同）必须 409，绝不静默吞消息
    const mCross = await mpReq('POST', '/api/mp/support/messages', userB, {
      clientKey: msgKey,
      content: '帮我核对一下这笔消费',
      card,
    });
    expect(mCross.statusCode).toBe(409);
    expect(mCross.json().error.code).toBe('CLIENT_KEY_REUSED');

    // 同用户改文案或改卡片也必须 409
    const mDiffText = await mpReq('POST', '/api/mp/support/messages', userA, {
      clientKey: msgKey,
      content: '换了一句新的咨询内容',
      card,
    });
    expect(mDiffText.statusCode).toBe(409);
    expect(mDiffText.json().error.code).toBe('CLIENT_KEY_REUSED');

    const mDiffCard = await mpReq('POST', '/api/mp/support/messages', userA, {
      clientKey: msgKey,
      content: '帮我核对一下这笔消费',
      card: { ...card, title: '消费 -¥599' },
    });
    expect(mDiffCard.statusCode).toBe(409);
    expect(mDiffCard.json().error.code).toBe('CLIENT_KEY_REUSED');

    // 顾客B建一条独立会话，验证坐席回复的跨会话/跨坐席/跨角色/改内容防重
    const mB = await mpReq('POST', '/api/mp/support/messages', userB, {
      clientKey: randomUUID(),
      content: '顾客B的正常提问',
    });
    expect(mB.statusCode).toBe(201);
    const sessB = mB.json().session.session.id as number;

    const replyKey = randomUUID();
    const replyCard = {
      kind: 'callback',
      kicker: '客服部跟进',
      title: '已受理核查',
      desc: '30 分钟内回复',
    };
    const r1 = await api(ctx.app, supportOnly, 'POST', `/api/admin/mp/support/sessions/${sessA}/reply`, {
      clientKey: replyKey,
      content: '您好，已核对完毕。',
      card: replyCard,
    });
    expect(r1.status).toBe(200);
    const msgCountAfterR1 = (r1.body.messages as unknown[]).length;

    // 同一坐席同会话原样重提：幂等，不重复落消息
    const rReplay = await api(ctx.app, supportOnly, 'POST', `/api/admin/mp/support/sessions/${sessA}/reply`, {
      clientKey: replyKey,
      content: '您好，已核对完毕。',
      card: { desc: replyCard.desc, title: replyCard.title, kicker: replyCard.kicker, kind: replyCard.kind },
    });
    expect(rReplay.status).toBe(200);
    expect((rReplay.body.messages as unknown[]).length).toBe(msgCountAfterR1);

    // 坐席拿已用编号改文案、发去另一条会话、换另一位坐席重用、或撞顾客消息编号：全部 409
    expect(
      (
        await api(ctx.app, supportOnly, 'POST', `/api/admin/mp/support/sessions/${sessA}/reply`, {
          clientKey: replyKey,
          content: '改了另一段回复内容',
          card: replyCard,
        })
      ).status,
    ).toBe(409);

    const rCrossSess = await api(ctx.app, supportOnly, 'POST', `/api/admin/mp/support/sessions/${sessB}/reply`, {
      clientKey: replyKey,
      content: '您好，已核对完毕。',
      card: replyCard,
    });
    expect(rCrossSess.status).toBe(409);
    expect(rCrossSess.body.error.code).toBe('CLIENT_KEY_REUSED');

    const rCrossStaff = await api(ctx.app, supportPeer, 'POST', `/api/admin/mp/support/sessions/${sessA}/reply`, {
      clientKey: replyKey,
      content: '您好，已核对完毕。',
      card: replyCard,
    });
    expect(rCrossStaff.status).toBe(409);
    expect(rCrossStaff.body.error.code).toBe('CLIENT_KEY_REUSED');

    const rCrossRole = await api(ctx.app, supportOnly, 'POST', `/api/admin/mp/support/sessions/${sessA}/reply`, {
      clientKey: msgKey,
      content: '帮我核对一下这笔消费',
      card,
    });
    expect(rCrossRole.status).toBe(409);
    expect(rCrossRole.body.error.code).toBe('CLIENT_KEY_REUSED');

    // 不存在的会话应先报 404，而非按已有 clientKey 放行
    const rMissing = await api(ctx.app, supportOnly, 'POST', '/api/admin/mp/support/sessions/999999/reply', {
      clientKey: replyKey,
      content: '您好，已核对完毕。',
      card: replyCard,
    });
    expect(rMissing.status).toBe(404);

    // 并发唯一键冲突（23505）：工单、顾客消息、坐席回复三处均只允许一方成功，另一方必须 409 CLIENT_KEY_REUSED 且零泄露
    const raceTicketKey = randomUUID();
    const [rt1, rt2] = await Promise.all([
      mpReq('POST', '/api/mp/support/tickets', userA, {
        clientKey: raceTicketKey,
        source: 'callback_request',
        topic: 'bill',
        phone: '13111110001',
        content: '并发工单秘密A',
      }),
      mpReq('POST', '/api/mp/support/tickets', userB, {
        clientKey: raceTicketKey,
        source: 'callback_request',
        topic: 'booking',
        phone: '13222220002',
        content: '并发工单秘密B',
      }),
    ]);
    expect([rt1.statusCode, rt2.statusCode].sort()).toEqual([201, 409]);
    const rtLoser = rt1.statusCode === 409 ? rt1 : rt2;
    expect(rtLoser.json().error.code).toBe('CLIENT_KEY_REUSED');
    expect(rtLoser.body).not.toContain('并发工单秘密');

    const raceMsgKey = randomUUID();
    const [rm1, rm2] = await Promise.all([
      mpReq('POST', '/api/mp/support/messages', userA, { clientKey: raceMsgKey, content: '并发相同文案' }),
      mpReq('POST', '/api/mp/support/messages', userB, { clientKey: raceMsgKey, content: '并发相同文案' }),
    ]);
    expect([rm1.statusCode, rm2.statusCode].sort()).toEqual([201, 409]);
    expect((rm1.statusCode === 409 ? rm1 : rm2).json().error.code).toBe('CLIENT_KEY_REUSED');

    const raceReplyKey = randomUUID();
    const [rr1, rr2] = await Promise.all([
      api(ctx.app, supportOnly, 'POST', `/api/admin/mp/support/sessions/${sessA}/reply`, {
        clientKey: raceReplyKey,
        content: '并发坐席相同回复',
      }),
      api(ctx.app, supportPeer, 'POST', `/api/admin/mp/support/sessions/${sessB}/reply`, {
        clientKey: raceReplyKey,
        content: '并发坐席相同回复',
      }),
    ]);
    expect([rr1.status, rr2.status].sort()).toEqual([200, 409]);
    expect((rr1.status === 409 ? rr1.body : rr2.body).error.code).toBe('CLIENT_KEY_REUSED');
  });

  it('脱敏手机号兜底、评价后正确保留评价确认视图、解绑后评价不挂旧会员，以及客服关闭时拦截新建工单', async () => {
    const memberPhone = '13712345678';
    const openid = `oSupportPhone-${randomUUID().slice(0, 8)}`;
    const memberRes = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/members', { name: '陈女士', phone: memberPhone, note: '' });
    expect(memberRes.status).toBe(201);
    const mid = Number(memberRes.body.id);
    const [binding] = await ctx.sql<{ id: number }[]>`
      INSERT INTO mp_bindings (openid, member_id, phone, mock, client_key)
      VALUES (${openid}, ${mid}, ${memberPhone}, true, ${randomUUID()})
      RETURNING id`;
    const bid = Number(binding!.id);

    // 1. 绑定会员若从旧端提交自己的脱敏号，服务端应自动落真实档案号（可供回访）；提交无关脱敏号则拒回 400
    const badMask = await mpReq('POST', '/api/mp/support/tickets', openid, {
      clientKey: randomUUID(),
      source: 'callback_request',
      topic: 'bill',
      phone: '139****0000',
      content: '无关脱敏号测试',
    });
    expect(badMask.statusCode).toBe(400);

    const ownMaskKey = randomUUID();
    const ownMask = await mpReq('POST', '/api/mp/support/tickets', openid, {
      clientKey: ownMaskKey,
      source: 'callback_request',
      topic: 'bill',
      phone: '137****5678',
      content: '旧端误传脱敏号回访测试',
    });
    expect(ownMask.statusCode).toBe(201);
    const [savedTicket] = await ctx.sql<{ phone: string }[]>`SELECT phone FROM mp_support_tickets WHERE id = ${ownMask.json().ticket.id}`;
    expect(savedTicket!.phone).toBe(memberPhone);

    // 访客提交脱敏号一律 400
    const guestMask = await mpReq('POST', '/api/mp/support/tickets', `oSupportGuestMask-${randomUUID().slice(0, 8)}`, {
      clientKey: randomUUID(),
      source: 'callback_request',
      topic: 'other',
      phone: '137****5678',
      content: '访客脱敏号拦截',
    });
    expect(guestMask.statusCode).toBe(400);

    // 2. 绑定会员发起会话 → 坐席接入结束 → 低分评价（即使传入脱敏号，仍回填真实号码，且返回刚评价好的关闭会话视图）
    const m = await mpReq('POST', '/api/mp/support/messages', openid, { clientKey: randomUUID(), content: '想核对一下账单' });
    expect(m.statusCode).toBe(201);
    const sid1 = m.json().session.session.id as number;
    expect((await api(ctx.app, supportOnly, 'POST', `/api/admin/mp/support/sessions/${sid1}/claim`, {})).status).toBe(200);
    expect((await api(ctx.app, supportOnly, 'POST', `/api/admin/mp/support/sessions/${sid1}/close`, {})).status).toBe(200);

    const rated = await mpReq('POST', '/api/mp/support/rate', openid, {
      sessionId: sid1,
      score: 2,
      tags: ['需进一步核实'],
      needCallback: true,
      phone: '137****5678',
    });
    expect(rated.statusCode).toBe(200);
    const cbNo = rated.json().callbackTicketNo as string;
    expect(cbNo).toMatch(/^CS-\d{8}-/);
    expect(rated.json().session.session.id).toBe(sid1);
    expect(rated.json().session.session.mode).toBe('closed');
    expect(rated.json().session.session.rated).toBe(true);
    expect(rated.json().session.session.ratingCallback).toBe(true);
    expect((rated.json().session.messages as { content: string }[]).some((x) => x.content.includes(cbNo))).toBe(true);
    const [cbRow] = await ctx.sql<{ phone: string; memberId: number | null; bindingId: number | null }[]>`
      SELECT phone, member_id, binding_id FROM mp_support_tickets WHERE ticket_no = ${cbNo}`;
    expect(cbRow!.phone).toBe(memberPhone);
    expect(Number(cbRow!.memberId)).toBe(mid);
    expect(Number(cbRow!.bindingId)).toBe(bid);

    // 再次进入会话（或点「发起新咨询」）时才开启新 bot 会话
    const nextSess = await mpReq('GET', '/api/mp/support/session', openid);
    expect(nextSess.statusCode).toBe(200);
    const sid2 = nextSess.json().session.id as number;
    expect(sid2).not.toBe(sid1);
    expect(nextSess.json().session.mode).toBe('bot');

    // 3. 坐席接入新会话并关闭 → 会员解绑 → 再提交低分回访评价，工单不得附带旧 member_id / binding_id / 手机号
    expect((await api(ctx.app, supportOnly, 'POST', `/api/admin/mp/support/sessions/${sid2}/claim`, {})).status).toBe(200);
    expect((await api(ctx.app, supportOnly, 'POST', `/api/admin/mp/support/sessions/${sid2}/close`, {})).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/admin/mp/bindings/${bid}/unbind`, { clientKey: randomUUID(), reason: '解绑评价测试' })).status).toBe(200);

    const ratedAfterUnbind = await mpReq('POST', '/api/mp/support/rate', openid, {
      sessionId: sid2,
      score: 1,
      tags: ['未解决问题'],
      needCallback: true,
    });
    expect(ratedAfterUnbind.statusCode).toBe(200);
    const cbNo2 = ratedAfterUnbind.json().callbackTicketNo as string;
    const [cbRow2] = await ctx.sql<{ phone: string; memberId: number | null; bindingId: number | null }[]>`
      SELECT phone, member_id, binding_id FROM mp_support_tickets WHERE ticket_no = ${cbNo2}`;
    expect(cbRow2!.phone).toBe('');
    expect(cbRow2!.memberId).toBeNull();
    expect(cbRow2!.bindingId).toBeNull();

    // 4. 在线客服关闭时，新建留言工单应统一拦截返回 403 SUPPORT_DISABLED
    const currentDesk = await api(ctx.app, supportOnly, 'GET', '/api/admin/mp/support');
    const curVer = currentDesk.body.rules.version as number;
    expect(
      (
        await api(ctx.app, supportOnly, 'PUT', '/api/admin/mp/support/rules', {
          enabled: false,
          humanStart: '00:00',
          humanEnd: '24:00',
          welcomeText: '暂停接待',
          offlineHint: '暂停接待',
          version: curVer,
        })
      ).status,
    ).toBe(200);
    try {
      const blocked = await mpReq('POST', '/api/mp/support/tickets', openid, {
        clientKey: randomUUID(),
        source: 'offline_message',
        topic: 'other',
        phone: '13900001234',
        content: '客服关闭后尝试建工单',
      });
      expect(blocked.statusCode).toBe(403);
      expect(blocked.json().error.code).toBe('SUPPORT_DISABLED');
    } finally {
      await api(ctx.app, supportOnly, 'PUT', '/api/admin/mp/support/rules', {
        enabled: true,
        humanStart: '00:00',
        humanEnd: '24:00',
        welcomeText: '欢迎致询池里宝安店官方客服部。',
        offlineHint: '当前为非人工时段。',
        version: curVer + 1,
      });
    }
  });
});
