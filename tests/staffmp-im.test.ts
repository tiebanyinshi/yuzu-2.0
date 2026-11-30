// 员工小程序 1.7.0：消息（店主 2026-11-30「员工个人功能都放进小程序」，docs/STAFF_MP.md 第 11.2 节）。
// 员工小程序端口放行网页即时通讯员工用的那几条（规则全在门店系统 oa/im.ts）：
//   · 「我是谁」给「消息」；发起单聊（同一对人只有一个）、发消息带操作编号（原样重提回原来那一条）；
//   · 对方取新消息、同步未读、标已读；自己 2 分钟内撤回，对方取新消息时看到撤回；
//   · 建群与群管理（1.7.1）这一版不放行。

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ImConversationList, ImMessagePage, ImPollResult, ImSent, ImSync } from '../src/shared/oa-im';
import { buildStaffMpApp } from '../src/server/modules/staffmp';
import { api, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let staffApp: FastifyInstance;
const ids: Record<string, number> = {};
const tokens: Record<string, string> = {};

async function s<T = any>(method: 'GET' | 'POST' | 'PUT', url: string, tk?: string | null, payload?: unknown) {
  const res = await staffApp.inject({ method, url, headers: tk ? { authorization: `Bearer ${tk}` } : {}, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: res.statusCode, body: res.json() as T };
}

beforeAll(async () => {
  ctx = await setup();
  staffApp = await buildStaffMpApp(ctx.sql, ctx.config, { code2session: async () => 'openid-x', openCacheMs: 0 });
  for (const [u, name] of [
    ['mp_im_a', '阿甲'],
    ['mp_im_b', '阿乙'],
  ]) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username: u, displayName: name, position: 'front.staff', password: PASSWORD });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    ids[u!] = (r.body as { id: number }).id;
    await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${u!}`;
    const login = await s<{ token: string; me: { entries: string[] } }>('POST', '/api/staffmp/auth/login', null, { username: u, password: PASSWORD });
    expect(login.status).toBe(200);
    expect(login.body.me.entries).toContain('messages');
    tokens[u!] = login.body.token;
  }
});

afterAll(async () => {
  await staffApp?.close();
  await ctx?.close();
});

describe('员工小程序 1.7.0：消息', () => {
  it('发起单聊、发消息（原样重提回原来那一条）、对方取新消息与同步、标已读、撤回', async () => {
    const a = tokens.mp_im_a!;
    const b = tokens.mp_im_b!;
    const conv = await s<{ id: number }>('POST', '/api/staffmp/oa/im/direct', a, { staffId: ids.mp_im_b });
    expect(conv.status, JSON.stringify(conv.body)).toBeLessThan(300);
    expect((await s<{ id: number }>('POST', '/api/staffmp/oa/im/direct', b, { staffId: ids.mp_im_a })).body.id).toBe(conv.body.id);
    const cid = conv.body.id;

    const first = await s<ImMessagePage>('GET', `/api/staffmp/oa/im/conversations/${cid}/messages`, b);
    expect(first.status).toBe(200);
    const cursor = first.body.messages.reduce((m, x) => Math.max(m, x.id), 0);

    const body = { clientKey: randomUUID(), kind: 'text', body: '下午三点开会', attachmentId: null, mentions: [], mentionAll: false };
    const sent = await s<ImSent>('POST', `/api/staffmp/oa/im/conversations/${cid}/messages`, a, body);
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    const again = await s<ImSent>('POST', `/api/staffmp/oa/im/conversations/${cid}/messages`, a, body);
    expect([again.status, again.body.replayed, again.body.message.id]).toEqual([200, true, sent.body.message.id]);

    const sync = await s<ImSync>('GET', '/api/staffmp/oa/im/sync', b);
    expect(sync.body).toMatchObject({ unread: 1, lastMessageId: sent.body.message.id });
    const list = await s<ImConversationList>('GET', '/api/staffmp/oa/im/conversations', b);
    expect(list.body.items.find((x) => x.id === cid)).toMatchObject({ unread: 1, preview: '下午三点开会', title: '阿甲' });
    const poll = await s<ImPollResult>('GET', `/api/staffmp/oa/im/conversations/${cid}/poll?after=${cursor}&since=${encodeURIComponent(first.body.syncedAt)}`, b);
    expect(poll.body.messages.map((m) => m.body)).toEqual(['下午三点开会']);
    expect((await s('POST', `/api/staffmp/oa/im/conversations/${cid}/read`, b, { upTo: sent.body.message.id })).status).toBe(200);
    expect((await s<ImSync>('GET', '/api/staffmp/oa/im/sync', b)).body.unread).toBe(0);

    const revoked = await s('POST', `/api/staffmp/oa/im/messages/${sent.body.message.id}/revoke`, a, {});
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);
    const after = await s<ImPollResult>('GET', `/api/staffmp/oa/im/conversations/${cid}/poll?after=${sent.body.message.id}&since=${encodeURIComponent(poll.body.syncedAt)}`, b);
    expect(after.body.revoked).toContain(sent.body.message.id);
    // 别人的消息撤回不了
    expect((await s('POST', `/api/staffmp/oa/im/messages/${sent.body.message.id}/revoke`, b, {})).status).toBe(403);
  });

  it('建群与群管理（1.7.1）这一版不放行', async () => {
    const a = tokens.mp_im_a!;
    for (const [method, url] of [
      ['POST', '/api/staffmp/oa/im/groups'],
      ['POST', '/api/staffmp/oa/im/conversations/1/members'],
      ['POST', '/api/staffmp/oa/im/conversations/1/dissolve'],
      ['PUT', '/api/staffmp/oa/im/conversations/1/name'],
    ] as const) {
      expect([url, (await s(method, url, a, {})).status]).toEqual([url, 404]);
    }
  });
});
