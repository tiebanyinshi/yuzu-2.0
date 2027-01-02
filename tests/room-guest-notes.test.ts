// 店主 2026-12-16「如果这位手牌客人在做了项目时填写了备注信息，重新安排项目时需要有记录可以看到，只要客人没离场，
// 这个手牌的项目备注信息到另外房间二次安排项目也需要可以看到这个上次的备注信息」（docs/CRM_ROOM_FLOW.md 第 63 节，PENDING_DECISIONS RF121）的服务端用例：
//   · 按手牌查客人（安排项目时刷手牌）带出这次在店早先项目登记写的备注（itemNotes），新的在前：房间、项目、登记时刻、写的什么；
//   · 退了房、换到另一间再安排时照样有；没写备注的登记不列；
//   · 康美部的账户（FT-13）照给备注与房间，不给项目名称；「项目安排」一次出单写的备注一样带出；
//   · 撤房撤掉的那一条不算（可能刷错了手牌）；
//   · 客人结账离场以后同一张手牌发给下一位客人，上一位的备注不带过去。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomCheckoutPreview, RoomGuestLookup } from '../src/shared/room-center';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { allowAllRoomMatrix, roomKit, importSpaces } from './room-kit';
import { addItem, addTechnician } from './desk-kit';

let ctx: TestContext;
let massage = 0;
const tech: Record<string, number> = {};
const { spaceId, room, on, act, roomRules: rules } = roomKit(() => ctx);
let tagNo = 0;
let km = '';
const USERNAME = 'km_notes';
const ITEM = '合成全身康疗';

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S721,SPA,2,合成SPA 甲,,合成 S721,',
  'L3,S,S722,SPA,2,合成SPA 乙,,合成 S722,',
  'L3,S,S723,SPA,2,合成SPA 丙,,合成 S723,',
].join('\r\n');

const enter = async (tagCode?: string) => {
  if (!tagCode) tagNo += 1;
  const code = tagCode ?? `N${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: (r.body.visits as { id: number }[])[0]!.id, tagCode: code };
};
const register = async (code: string, tagCode: string, technicianId: number, note: string) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', on(code, 'register'), {
    clientKey: randomUUID(),
    itemId: massage,
    tier: 'standard',
    quantity: 1,
    callType: 'designated',
    sellerNo: 'clerk',
    note,
    start: 'now',
    expectedTotal: 98000,
    tagCode,
    technicianId,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
/** 下钟、退房（账没结的客人带手牌在店）、清洁完成：房间空出来，客人还在店 */
const release = async (code: string) => {
  for (const g of (await room(code)).guests)
    for (const s of g.sessions) if (s.status !== 'done') expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/finish`)).status).toBe(200);
  const p = (await api(ctx.app, ctx.clerk, 'GET', on(code, 'checkout-preview'))).body as RoomCheckoutPreview;
  const out = await act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true });
  expect(out.status, JSON.stringify(out.body)).toBe(200);
  for (const [from, action] of [
    ['dirty', 'cleaned'],
    ['inspect', 'inspected'],
  ] as const)
    if ((await room(code)).status === from) expect((await act(code, action)).status).toBe(200);
  expect((await room(code)).status).toBe('free');
};
const lookup = async (tagCode: string, cookie = ctx.clerk) => {
  const r = await api(ctx.app, cookie, 'GET', `/api/room-center/guest?tag=${tagCode}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as RoomGuestLookup;
};

beforeAll(async () => {
  ctx = await setup();
  Object.assign(spaceId, await importSpaces(ctx, { spaces: SPACES_CSV }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'N', from: 1, to: 20, width: 3, zone: 'female' })).status).toBe(200);
  massage = await addItem(ctx, { name: ITEM, category: '康疗', durationMinutes: 90, technicianRequired: true, price: 98000 });
  for (const no of ['01', '02', '03']) {
    tech[no] = await addTechnician(ctx, { techNo: no, name: `合成技师${no}`, gender: 'female', grade: 'professional' });
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const id of Object.values(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${id}/state`, { action: 'sign_in' })).status).toBe(200);
  await rules({ tagCheck: false });
  const made = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username: USERNAME, displayName: '合成康美部员工', position: 'kangmei.staff', password: PASSWORD });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${USERNAME}`;
  km = await login(ctx.app, USERNAME);
  await allowAllRoomMatrix(ctx);
});
afterAll(async () => ctx.close());

describe('手牌上次安排项目写的备注（店主 2026-12-16，docs/CRM_ROOM_FLOW.md 第 63 节）', () => {
  it('退了房到另一间再安排照样看得到，新的在前；没写的不列；康美部不给项目名称；项目安排写的一样带出', async () => {
    const a = await enter();
    expect((await lookup(a.tagCode)).itemNotes).toEqual([]);

    // 第一间：写了备注
    await register('S721', a.tagCode, tech['01']!, '力度轻，肩颈怕痒');
    const first = await lookup(a.tagCode);
    expect(first.itemNotes).toEqual([{ at: expect.any(String), room: 'S721 · 合成SPA 甲', item: ITEM, note: '力度轻，肩颈怕痒' }]);

    // 做完退房（客人带手牌在店），到另一间再安排：上次那一条照样有
    await release('S721');
    const later = await lookup(a.tagCode);
    expect(later.registeredIn).toBeNull();
    expect(later.itemNotes.map((n) => [n.room, n.note])).toEqual([['S721 · 合成SPA 甲', '力度轻，肩颈怕痒']]);

    // 第二间没写备注：不多一条
    await register('S722', a.tagCode, tech['02']!, '');
    expect((await lookup(a.tagCode)).itemNotes.map((n) => n.note)).toEqual(['力度轻，肩颈怕痒']);
    await release('S722');

    // 第三间由康美部从「项目安排」一位出单、写了备注：新的在前
    const r = await api(ctx.app, km, 'POST', '/api/room-center/arrange-batch', {
      clientKey: randomUUID(),
      sellerNo: '',
      start: 'now',
      rows: [{ tagCode: a.tagCode, spaceId: spaceId.S723, itemId: massage, tier: 'standard', technicianId: tech['03'], callType: 'designated', note: '要女技师', expectedTotal: 98000 }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 给这位客人的来访补一条前台备注，验证全康美部员工刷手牌时可看前台备注、会员档阶与上次项目备注，同时仍隐藏手机号与消费金额
    expect(
      (
        await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${a.visitId}/remarks`, {
          clientKey: randomUUID(),
          scope: 'single',
          tag: '力度',
          note: '按脚力度偏轻，茶水不加冰',
        })
      ).status,
    ).toBe(200);
    const full = await lookup(a.tagCode);
    expect(full.itemNotes.map((n) => [n.room, n.item, n.note])).toEqual([
      ['S723 · 合成SPA 丙', ITEM, '要女技师'],
      ['S721 · 合成SPA 甲', ITEM, '力度轻，肩颈怕痒'],
    ]);
    expect(Date.parse(full.itemNotes[0]!.at)).toBeGreaterThanOrEqual(Date.parse(full.itemNotes[1]!.at));

    // 康美部的账户（2027-01-02 店主确认全员放开）：前台备注、会员档阶与上次项目备注（含项目名、房间）完整可见；
    // 手机号、账单与消费金额继续隐藏并标明 spendHidden: true
    const mine = await lookup(a.tagCode, km);
    expect(mine.itemNotes.map((n) => [n.room, n.item, n.note])).toEqual([
      ['S723 · 合成SPA 丙', ITEM, '要女技师'],
      ['S721 · 合成SPA 甲', ITEM, '力度轻，肩颈怕痒'],
    ]);
    expect(mine).toMatchObject({
      billAmount: 0,
      memberGradeLabel: full.memberGradeLabel,
      profile: { spendHidden: true, phone: null, remark: expect.stringContaining('按脚力度偏轻，茶水不加冰'), dining: { amount: 0, count: 0 }, massage: { amount: 0, count: 0 } },
    });
    expect(full.profile.spendHidden).toBeUndefined();
    await release('S723');
  });

  it('撤房撤掉的那一条不算；客人离场以后同一张手牌发给下一位，上一位的备注不带过去', async () => {
    const b = await enter();
    await register('S721', b.tagCode, tech['01']!, '刷错手牌写的');
    const revoked = await act('S721', 'revoke', { reason: '刷错手牌' });
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);
    expect((await lookup(b.tagCode)).itemNotes).toEqual([]);
    for (const [from, action] of [
      ['dirty', 'cleaned'],
      ['inspect', 'inspected'],
    ] as const)
      if ((await room('S721')).status === from) expect((await act('S721', action)).status).toBe(200);

    // 写了备注、做完退房，再结账离场
    await register('S721', b.tagCode, tech['01']!, '这一位的偏好');
    await release('S721');
    expect((await lookup(b.tagCode)).itemNotes.map((n) => n.note)).toEqual(['这一位的偏好']);
    const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${b.visitId}`)).body;
    const paid = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [b.visitId],
      expectedTotal: p.totalAmount,
      payments: [{ method: 'cash', amount: p.totalAmount }],
    });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/guest?tag=${b.tagCode}`)).body.error.code).toBe('TAG_NOT_IN_STORE');

    // 同一张手牌发给下一位客人：看不到上一位的
    const next = await enter(b.tagCode);
    expect(next.visitId).not.toBe(b.visitId);
    expect((await lookup(b.tagCode)).itemNotes).toEqual([]);
  });
});
