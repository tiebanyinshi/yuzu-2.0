// 员工小程序 1.7.0：消息（店主 2026-11-30「员工个人功能都放进小程序」，docs/STAFF_MP.md 第 11.2 节）。
// 员工小程序端口放行网页即时通讯员工用的那几条（规则全在门店系统 oa/im.ts）：
//   · 「我是谁」给「消息」；发起单聊（同一对人只有一个）、发消息带操作编号（原样重提回原来那一条）；
//   · 对方取新消息、同步未读、标已读；自己 2 分钟内撤回，对方取新消息时看到撤回；
//   · 1.7.1：建群带操作编号（原样重提回原来那一个群；「结果待确认」以后能作废原编号）；群管理照网页的规则——
//     群主、管理员拉人、改群名、发公告，群主设 / 撤管理员、转让、解散，管理员只能移出普通成员；解散了的不能再发。
//   · 1.17.0（店主 2026-12-06 CH1–CH7，主线 #261）：置顶 / 免打扰、引用回复、删除单条、删除聊天（带 upTo，之后的新消息照样出现）、
//     个人资料与换头像、恢复成姓名头像，都走员工小程序端口（白名单）。

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ImConversationDetail, ImConversationList, ImMessagePage, ImPollResult, ImSent, ImSync } from '../src/shared/oa-im';
import type { AvatarResult, MyProfile } from '../src/shared/oa-profile';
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
    ['mp_im_c', '阿丙'],
    ['mp_im_d', '阿丁'],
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

  it('建群：带操作编号，原样重提回原来那一个群；作废没用过的编号', async () => {
    const a = tokens.mp_im_a!;
    const body = { clientKey: randomUUID(), name: '早班群', memberIds: [ids.mp_im_b, ids.mp_im_c] };
    const made = await s<{ id: number; replayed: boolean }>('POST', '/api/staffmp/oa/im/groups', a, body);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const again = await s<{ id: number; replayed: boolean }>('POST', '/api/staffmp/oa/im/groups', a, body);
    expect([again.status, again.body.id, again.body.replayed]).toEqual([200, made.body.id, true]);
    const d = await s<ImConversationDetail>('GET', `/api/staffmp/oa/im/conversations/${made.body.id}`, tokens.mp_im_b);
    expect([d.body.title, d.body.members.length, d.body.myRole]).toEqual(['早班群', 3, 'member']);
    // 两个人不能建群
    const small = await s('POST', '/api/staffmp/oa/im/groups', a, { clientKey: randomUUID(), name: '小群', memberIds: [ids.mp_im_b] });
    expect(small.body.error.code).toBe('GROUP_TOO_SMALL');
    // 「结果待确认」以后原样重提被拒：作废原编号；用过的编号回 found
    const fenced = await s('POST', `/api/staffmp/ops/${randomUUID()}/abandon`, a, { type: 'oa_im_group' });
    expect(fenced.body).toMatchObject({ found: false, abandoned: true });
    expect((await s('POST', `/api/staffmp/ops/${body.clientKey}/abandon`, a, { type: 'oa_im_group' })).body).toMatchObject({ found: true });
  });

  it('群管理：拉人、设管理员、管理员只能移出普通成员、改群名与公告、转让、解散以后不能再发', async () => {
    const [a, b, c] = [tokens.mp_im_a!, tokens.mp_im_b!, tokens.mp_im_c!];
    const made = await s<{ id: number }>('POST', '/api/staffmp/oa/im/groups', a, { clientKey: randomUUID(), name: '晚班群', memberIds: [ids.mp_im_b, ids.mp_im_c] });
    const g = `/api/staffmp/oa/im/conversations/${made.body.id}`;
    // 普通成员不能拉人
    expect((await s('POST', `${g}/members`, b, { staffIds: [ids.mp_im_d] })).status).toBe(403);
    const added = await s<ImConversationDetail>('POST', `${g}/members`, a, { staffIds: [ids.mp_im_d] });
    expect(added.body.members.map((m) => m.staffId)).toContain(ids.mp_im_d);
    const admin = await s<ImConversationDetail>('PUT', `${g}/members/${ids.mp_im_b}/role`, a, { role: 'admin' });
    expect(admin.body.members.find((m) => m.staffId === ids.mp_im_b)?.role).toBe('admin');
    // 管理员：改群名、发公告、移出普通成员；不能设管理员
    expect((await s<ImConversationDetail>('PUT', `${g}/name`, b, { name: '晚班一组' })).body.title).toBe('晚班一组');
    expect((await s<ImConversationDetail>('PUT', `${g}/notice`, b, { notice: '八点交班' })).body.notice?.text).toBe('八点交班');
    expect((await s('PUT', `${g}/members/${ids.mp_im_c}/role`, b, { role: 'admin' })).status).toBe(403);
    const removed = await s<ImConversationDetail>('POST', `${g}/members/${ids.mp_im_d}/remove`, b, {});
    expect(removed.body.members.map((m) => m.staffId)).not.toContain(ids.mp_im_d);
    // 已经不在的再移一次：算成功（按结果幂等）
    expect((await s('POST', `${g}/members/${ids.mp_im_d}/remove`, b, {})).status).toBe(200);
    // 转让：原群主变普通成员，同一件事再做一次也算成功
    const moved = await s<ImConversationDetail>('POST', `${g}/transfer`, a, { staffId: ids.mp_im_c });
    expect([moved.status, moved.body.myRole]).toEqual([200, 'member']);
    expect((await s('POST', `${g}/transfer`, a, { staffId: ids.mp_im_c })).status).toBe(200);
    // 不是群主不能解散；新群主解散以后不能再发
    expect((await s('POST', `${g}/dissolve`, a, {})).status).toBe(403);
    expect((await s<ImConversationDetail>('POST', `${g}/dissolve`, c, {})).body.dissolved).toBe(true);
    const late = await s('POST', `${g}/messages`, b, { clientKey: randomUUID(), kind: 'text', body: '还在吗', attachmentId: null, mentions: [], mentionAll: false });
    expect(late.body.error.code).toBe('GROUP_DISSOLVED');
  });

  it('发文件：PDF 先传成附件再发', async () => {
    const a = tokens.mp_im_a!;
    const conv = await s<{ id: number }>('POST', '/api/staffmp/oa/im/direct', a, { staffId: ids.mp_im_c });
    const pdf = Buffer.from('%PDF-1.4\n%%EOF\n');
    const up = await s<{ id: number }>('POST', '/api/staffmp/oa/attachments', a, { clientKey: randomUUID(), fileName: '交班表.pdf', mime: 'application/pdf', data: pdf.toString('base64') });
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const sent = await s<ImSent>('POST', `/api/staffmp/oa/im/conversations/${conv.body.id}/messages`, a, {
      clientKey: randomUUID(),
      kind: 'file',
      body: '',
      attachmentId: up.body.id,
      mentions: [],
      mentionAll: false,
    });
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect(sent.body.message.attachment).toMatchObject({ fileName: '交班表.pdf', isImage: false });
  });

  it('1.17.0：置顶、免打扰、引用回复、删除单条、删除聊天（带 upTo）', async () => {
    const a = tokens.mp_im_a!;
    const cid = (await s<{ id: number }>('POST', '/api/staffmp/oa/im/direct', a, { staffId: ids.mp_im_d })).body.id;
    const send = (tk: string, body: string, replyTo?: number) =>
      s<ImSent>('POST', `/api/staffmp/oa/im/conversations/${cid}/messages`, tk, {
        clientKey: randomUUID(),
        kind: 'text',
        body,
        attachmentId: null,
        mentions: [],
        mentionAll: false,
        ...(replyTo ? { replyTo } : {}),
      });
    const m1 = (await send(a, '今晚谁值班')).body.message;
    const m2 = await send(a, '我来', m1.id);
    expect(m2.status, JSON.stringify(m2.body)).toBe(201);
    expect(m2.body.message.reply).toMatchObject({ id: m1.id, preview: '今晚谁值班' });

    const prefs = await s<{ pinned: boolean; muted: boolean }>('PUT', `/api/staffmp/oa/im/conversations/${cid}/prefs`, a, { pinned: true, muted: true });
    expect(prefs.status, JSON.stringify(prefs.body)).toBe(200);
    expect(prefs.body).toEqual({ pinned: true, muted: true });
    const list = await s<ImConversationList>('GET', '/api/staffmp/oa/im/conversations', a);
    expect(list.body.items[0]).toMatchObject({ id: cid, pinned: true, muted: true });

    expect((await s('POST', `/api/staffmp/oa/im/messages/${m1.id}/hide`, a, {})).status).toBe(200);
    const page = await s<ImMessagePage>('GET', `/api/staffmp/oa/im/conversations/${cid}/messages`, a);
    expect(page.body.messages.map((m) => m.id)).not.toContain(m1.id);

    // 删除聊天：带页面上显示到的最后一条；之后来的新消息照样回到列表、只显示删除以后的
    expect((await s('POST', `/api/staffmp/oa/im/conversations/${cid}/hide`, a, {})).status).toBe(400);
    expect((await s('POST', `/api/staffmp/oa/im/conversations/${cid}/hide`, a, { upTo: m2.body.message.id })).status).toBe(200);
    expect((await s<ImConversationList>('GET', '/api/staffmp/oa/im/conversations', a)).body.items.map((x) => x.id)).not.toContain(cid);
    const later = (await send(tokens.mp_im_d!, '我也在')).body.message;
    const back = await s<ImMessagePage>('GET', `/api/staffmp/oa/im/conversations/${cid}/messages`, a);
    expect(back.body.messages.map((m) => m.id)).toEqual([later.id]);
  });

  it('1.17.0：个人资料、换头像（图片先传成附件）、恢复成姓名头像', async () => {
    const a = tokens.mp_im_a!;
    const me = await s<MyProfile>('GET', '/api/staffmp/oa/me/profile', a);
    expect(me.status, JSON.stringify(me.body)).toBe(200);
    expect(me.body).toMatchObject({ staffId: ids.mp_im_a, name: '阿甲', avatarUrl: null });
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const up = await s<{ id: number }>('POST', '/api/staffmp/oa/attachments', a, { clientKey: randomUUID(), fileName: '头像.png', mime: 'image/png', data: png.toString('base64') });
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const set = await s<AvatarResult>('PUT', '/api/staffmp/oa/me/avatar', a, { imageId: up.body.id });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.avatarUrl).toBeTruthy();
    const dir = await s<{ people: { staffId: number; avatarUrl?: string | null }[] }>('GET', '/api/staffmp/oa/directory', tokens.mp_im_b!);
    expect(dir.body.people.find((p) => p.staffId === ids.mp_im_a)?.avatarUrl).toBeTruthy();
    const reset = await s<AvatarResult>('POST', '/api/staffmp/oa/me/avatar/reset', a, {});
    expect(reset.body).toEqual({ avatarUrl: null });
  });
});
