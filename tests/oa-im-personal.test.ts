// WCP 聊天与个人资料（店主 2026-12-06 CH1–CH7，docs/PENDING_DECISIONS.md）：
//   · 置顶排前、免打扰不算进未读总数也不发新消息提醒（被 @ 照旧提醒）；只对自己，别人不受影响；
//   · 删除聊天：从我的列表拿掉、以前的消息不再显示，来了新消息重新出现（只显示删除以后的）；群聊删了照旧是成员；清空记录；
//   · 删除一条消息只删自己看到的；引用回复（同一会话、被引用的撤回了写「原消息已撤回」、别的会话的不能引用）；会话里查找；
//   · 头像：换、在职同事都看得到、出现在通讯录与聊天里、恢复成姓名头像、记审计；个人资料只读。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OaAttachment } from '../src/shared/oa';
import type { Directory } from '../src/shared/oa-directory';
import type { ImConversationDetail, ImConversationList, ImMessagePage, ImPrefs, ImSent, ImSync } from '../src/shared/oa-im';
import type { AvatarResult, MyProfile } from '../src/shared/oa-profile';
import { hashRequest } from '../src/server/lib/idempotency';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
type Emp = { id: number; cookie: string };
const emp: Record<string, Emp> = {};
const code = (r: { body: unknown }) => (r.body as { error: { code: string } }).error.code;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

const hire = async (username: string): Promise<Emp> => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: username, position: 'front.staff', password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
  return { id: (r.body as { id: number }).id, cookie: await login(ctx.app, username) };
};
const direct = async (a: Emp, b: Emp) => (await api<{ id: number }>(ctx.app, a.cookie, 'POST', '/api/oa/im/direct', { staffId: b.id })).body.id;
const say = async (who: Emp, conv: number, body: object) => {
  const r = await api<ImSent>(ctx.app, who.cookie, 'POST', `/api/oa/im/conversations/${conv}/messages`, { clientKey: randomUUID(), kind: 'text', ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.message;
};
const list = async (who: Emp) => (await api<ImConversationList>(ctx.app, who.cookie, 'GET', '/api/oa/im/conversations')).body;
const history = async (who: Emp, conv: number, q = '') =>
  (await api<ImMessagePage>(ctx.app, who.cookie, 'GET', `/api/oa/im/conversations/${conv}/messages${q ? `?q=${encodeURIComponent(q)}` : ''}`)).body;
const prefs = (who: Emp, conv: number, body: object) => api<ImPrefs>(ctx.app, who.cookie, 'PUT', `/api/oa/im/conversations/${conv}/prefs`, body);
/** 清空、删除聊天：清到会话现在的最新一条（页面上显示到的最后一条） */
const lastOf = async (conv: number) => Number((await ctx.sql<{ last: number | null }[]>`SELECT last_message_id AS last FROM oa_im_conversations WHERE id = ${conv}`)[0]!.last ?? 0);
const clearChat = async (who: Emp, conv: number, how: 'hide' | 'clear', upTo?: number) =>
  api(ctx.app, who.cookie, 'POST', `/api/oa/im/conversations/${conv}/${how}`, { upTo: upTo ?? (await lastOf(conv)) });
const sync = async (who: Emp) => (await api<ImSync>(ctx.app, who.cookie, 'GET', '/api/oa/im/sync')).body;
const imNotes = async (who: Emp) => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM oa_notifications WHERE staff_id = ${who.id} AND kind = 'im_message' AND read_at IS NULL`)[0]!.n;
const upload = async (who: Emp) => {
  const r = await api<OaAttachment>(ctx.app, who.cookie, 'POST', '/api/oa/attachments', { clientKey: randomUUID(), fileName: 'me.jpg', mime: 'image/jpeg', data: JPEG.toString('base64') });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
};

beforeAll(async () => {
  ctx = await setup();
  for (const n of ['a', 'b', 'c']) emp[n] = await hire(`imp_${n}`);
});
afterAll(async () => {
  await ctx.close();
});

describe('WCP 聊天与个人资料（CH1–CH7）', () => {
  let ab: number;
  let ac: number;
  let group: number;

  it('置顶排前、免打扰不算未读总数也不发新消息提醒（@ 照旧提醒）；只对自己', async () => {
    ab = await direct(emp.a!, emp.b!);
    ac = await direct(emp.a!, emp.c!);
    await say(emp.b!, ab, { body: 'b 的第一句' });
    await say(emp.c!, ac, { body: 'c 的第一句' });
    // 最近一条在 ac，ab 置顶以后排前
    expect((await list(emp.a!)).items[0]!.id).toBe(ac);
    expect((await prefs(emp.a!, ab, { pinned: true })).body).toEqual({ pinned: true, muted: false });
    expect((await list(emp.a!)).items.map((x) => [x.id, x.pinned])).toEqual([
      [ab, true],
      [ac, false],
    ]);
    // 只对自己：b 那边没置顶
    expect((await list(emp.b!)).items.find((x) => x.id === ab)!.pinned).toBe(false);
    expect((await prefs(emp.a!, ab, {})).status).toBe(400);

    // 免打扰：未读总数不算它，会话上照样有数字；新消息不发提醒
    expect((await sync(emp.a!)).unread).toBe(2);
    expect((await prefs(emp.a!, ac, { muted: true })).body).toEqual({ pinned: false, muted: true });
    expect((await sync(emp.a!)).unread).toBe(1);
    const l = await list(emp.a!);
    expect(l.unread).toBe(1);
    expect(l.items.find((x) => x.id === ac)).toMatchObject({ muted: true, unread: 1 });
    await ctx.sql`UPDATE oa_notifications SET read_at = now() WHERE staff_id = ${emp.a!.id}`;
    await say(emp.c!, ac, { body: 'c 的第二句' });
    expect(await imNotes(emp.a!)).toBe(0);
    await say(emp.b!, ab, { body: 'b 的第二句' });
    expect(await imNotes(emp.a!)).toBe(1);
    // 被 @ 照旧提醒（群聊里）
    const g = await api<{ id: number }>(ctx.app, emp.b!.cookie, 'POST', '/api/oa/im/groups', { clientKey: randomUUID(), name: '个人设置群', memberIds: [emp.a!.id, emp.c!.id] });
    group = g.body.id;
    await prefs(emp.a!, group, { muted: true });
    await ctx.sql`UPDATE oa_notifications SET read_at = now() WHERE staff_id = ${emp.a!.id}`;
    await say(emp.b!, group, { body: '大家看一下' });
    expect(await imNotes(emp.a!)).toBe(0);
    await say(emp.b!, group, { body: '@imp_a 看一下', mentions: [emp.a!.id] });
    expect(await imNotes(emp.a!)).toBe(1);
    const d = (await api<ImConversationDetail>(ctx.app, emp.a!.cookie, 'GET', `/api/oa/im/conversations/${group}`)).body;
    expect(d).toMatchObject({ pinned: false, muted: true });
  });

  it('删除聊天：从我的列表拿掉、以前的消息不显示、算已读；来了新消息重新出现（只显示以后的）；对方不受影响', async () => {
    const r = await clearChat(emp.a!, ab, 'hide');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await list(emp.a!)).items.some((x) => x.id === ab)).toBe(false);
    expect((await history(emp.a!, ab)).messages).toEqual([]);
    expect((await history(emp.b!, ab)).messages.length).toBe(2);
    expect((await sync(emp.a!)).unread).toBe(0);
    const fresh = await say(emp.b!, ab, { body: '删了以后的新消息' });
    const again = (await list(emp.a!)).items.find((x) => x.id === ab)!;
    expect(again).toMatchObject({ unread: 1, preview: '删了以后的新消息', pinned: true, lastMessageId: fresh.id });
    expect((await history(emp.a!, ab)).messages.map((m) => m.id)).toEqual([fresh.id]);
    // 自己发起单聊：回到列表（以前的消息照旧不显示）
    await clearChat(emp.a!, ac, 'hide');
    expect((await list(emp.a!)).items.some((x) => x.id === ac)).toBe(false);
    expect(await direct(emp.a!, emp.c!)).toBe(ac);
    expect((await list(emp.a!)).items.some((x) => x.id === ac)).toBe(true);
    expect((await history(emp.a!, ac)).messages).toEqual([]);
    // 群聊删了照旧是成员
    await clearChat(emp.a!, group, 'hide');
    const [m] = await ctx.sql<{ leftAt: Date | null }[]>`SELECT left_at FROM oa_im_members WHERE conversation_id = ${group} AND staff_id = ${emp.a!.id}`;
    expect(m!.leftAt).toBeNull();
    // 不在会话里的不行
    expect((await clearChat(emp.c!, ab, 'hide')).status).toBe(404);
    // 没说清到哪一条的不收
    expect(code(await api(ctx.app, emp.a!.cookie, 'POST', `/api/oa/im/conversations/${ab}/hide`, {}))).toBe('BAD_REQUEST');
  });

  it('清空聊天记录：以前的消息对我不显示，会话还在列表里', async () => {
    await say(emp.b!, ab, { body: '清空前' });
    const at = await lastOf(ab);
    await clearChat(emp.a!, ab, 'clear', at);
    expect((await history(emp.a!, ab)).messages).toEqual([]);
    expect((await list(emp.a!)).items.find((x) => x.id === ab)).toMatchObject({ unread: 0, preview: '' });
    expect((await history(emp.b!, ab)).messages.length).toBe(4);
    // 结果不确定、原样重提（同一位置）：期间来的新消息不被一起清掉、仍算未读（Codex 审查 5a07917）
    const later = await say(emp.b!, ab, { body: '清空以后才到的' });
    expect((await clearChat(emp.a!, ab, 'clear', at)).status).toBe(200);
    expect((await clearChat(emp.a!, ab, 'hide', at)).status).toBe(200);
    expect((await history(emp.a!, ab)).messages.map((m) => m.id)).toEqual([later.id]);
    expect((await list(emp.a!)).items.find((x) => x.id === ab)).toMatchObject({ unread: 1, preview: '清空以后才到的' });
    // 页面给的位置超过会话现在的最新一条：只清到最新一条
    await clearChat(emp.a!, ab, 'clear', later.id + 1000);
    const after = await say(emp.b!, ab, { body: '再来一条' });
    expect((await history(emp.a!, ab)).messages.map((m) => m.id)).toEqual([after.id]);
    await clearChat(emp.a!, ab, 'clear');
  });

  it('删除一条消息只删自己看到的；引用回复（撤回了写「原消息已撤回」、别的会话的不能引用）；会话里查找', async () => {
    const m1 = await say(emp.b!, ab, { body: '要引用的这一句' });
    const m2 = await say(emp.b!, ab, { body: '要删的这一句' });
    expect((await api(ctx.app, emp.a!.cookie, 'POST', `/api/oa/im/messages/${m2.id}/hide`, {})).status).toBe(200);
    expect((await api(ctx.app, emp.a!.cookie, 'POST', `/api/oa/im/messages/${m2.id}/hide`, {})).status).toBe(200);
    expect((await history(emp.a!, ab)).messages.map((m) => m.id)).toEqual([m1.id]);
    expect((await history(emp.b!, ab)).messages.some((m) => m.id === m2.id)).toBe(true);
    expect((await api(ctx.app, emp.c!.cookie, 'POST', `/api/oa/im/messages/${m2.id}/hide`, {})).status).toBe(404);

    // 不引用的消息照升级前的摘要算：升级前发出、结果待确认的原样重提仍认得（Codex 审查 5a07917）
    const [h] = await ctx.sql<{ hash: string }[]>`SELECT request_hash AS hash FROM oa_im_messages WHERE id = ${m1.id}`;
    expect(h!.hash).toBe(hashRequest({ conversationId: ab, kind: 'text', body: '要引用的这一句', attachmentId: null, mentions: [], mentionAll: false }));
    const reply = await say(emp.a!, ab, { body: '收到', replyTo: m1.id });
    expect(reply.reply).toEqual({ id: m1.id, senderName: 'imp_b', preview: '要引用的这一句' });
    const other = await say(emp.c!, ac, { body: '别的会话' });
    expect(code(await api(ctx.app, emp.a!.cookie, 'POST', `/api/oa/im/conversations/${ab}/messages`, { clientKey: randomUUID(), kind: 'text', body: 'x', replyTo: other.id }))).toBe('REPLY_INVALID');
    // 被引用的撤回了
    const m3 = await say(emp.b!, ab, { body: '马上撤回' });
    const r3 = await say(emp.a!, ab, { body: '回这条', replyTo: m3.id });
    expect((await api(ctx.app, emp.b!.cookie, 'POST', `/api/oa/im/messages/${m3.id}/revoke`, {})).status).toBe(200);
    const page = await history(emp.a!, ab);
    expect(page.messages.find((m) => m.id === r3.id)!.reply).toMatchObject({ id: m3.id, preview: '原消息已撤回' });
    // 查找
    expect((await history(emp.a!, ab, '引用')).messages.map((m) => m.id)).toEqual([m1.id]);
    expect((await history(emp.a!, ab, '要删的')).messages).toEqual([]);
  });

  it('头像：换、同事都看得到、通讯录与聊天里带上、恢复成姓名头像、记审计；个人资料只读', async () => {
    const pic = await upload(emp.b!);
    const set = await api<AvatarResult>(ctx.app, emp.b!.cookie, 'PUT', '/api/oa/me/avatar', { imageId: pic.id });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.avatarUrl).toMatch(new RegExp(`/api/oa/attachments/${pic.id}`));
    // 同一张再换一次照常成功
    expect((await api(ctx.app, emp.b!.cookie, 'PUT', '/api/oa/me/avatar', { imageId: pic.id })).status).toBe(200);
    // 同事看得到图片
    expect((await api(ctx.app, emp.c!.cookie, 'GET', `/api/oa/attachments/${pic.id}`)).status).toBe(200);
    const dir = (await api<Directory>(ctx.app, emp.a!.cookie, 'GET', '/api/oa/directory')).body;
    expect(dir.people.find((p) => p.staffId === emp.b!.id)!.avatarUrl).toBe(set.body.avatarUrl);
    expect((await list(emp.a!)).items.find((x) => x.id === ab)!.avatarUrl).toBe(set.body.avatarUrl);
    expect((await history(emp.a!, ab)).messages.find((m) => m.senderId === emp.b!.id)!.senderAvatarUrl).toBe(set.body.avatarUrl);
    // 别人的附件、不是图片的不行
    const notMine = await upload(emp.a!);
    expect(code(await api(ctx.app, emp.b!.cookie, 'PUT', '/api/oa/me/avatar', { imageId: notMine.id }))).toBe('ATTACHMENT_INVALID');
    // 换一张：旧图删掉
    const pic2 = await upload(emp.b!);
    await api(ctx.app, emp.b!.cookie, 'PUT', '/api/oa/me/avatar', { imageId: pic2.id });
    expect((await ctx.sql`SELECT 1 FROM oa_attachments WHERE id = ${pic.id}`).length).toBe(0);
    // 个人资料
    const me = (await api<MyProfile>(ctx.app, emp.b!.cookie, 'GET', '/api/oa/me/profile')).body;
    expect(me).toMatchObject({ staffId: emp.b!.id, name: 'imp_b', avatarUrl: expect.stringContaining(String(pic2.id)) });
    expect(me.departmentPath.length).toBeGreaterThan(0);
    expect(me.stores.length).toBeGreaterThan(0);
    // 恢复成姓名头像
    expect((await api<AvatarResult>(ctx.app, emp.b!.cookie, 'POST', '/api/oa/me/avatar/reset', {})).body).toEqual({ avatarUrl: null });
    expect((await api<MyProfile>(ctx.app, emp.b!.cookie, 'GET', '/api/oa/me/profile')).body.avatarUrl).toBeNull();
    const audits = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'oa_avatar' AND staff_id = ${emp.b!.id}`;
    expect(audits[0]!.n).toBe(3);
  });
});
