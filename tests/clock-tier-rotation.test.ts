// 双价项目（专业价 / 资深价）选了档的轮钟，「该派给谁」只和做得了这一档的技师比（试营业前排查，2026-12-31，kroom-10）。
// 价格跟技师等级时，资深技师做不了专业价：客人点了专业价、排在最前的是资深技师，本来就不是「跳过」他。
// 修之前只有补派、转钟、排队的钟带了档，康美养生登记（arrange-batch）、加项目、候排补排、钟房派钟、换项目另派、前台挂账都把别的档的技师
// 也算「排在前面」，422 要写跳过原因，而康美养生、项目安排、发卡台都没有写原因的地方，派不出去。
// 不变的：同一档里排在前面的照样要写原因；没带档的（泡池、按预约派）、价格不跟技师等级的，照旧和队里所有做得了这个项目的比。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ClockroomBoard } from '../src/shared/clockroom';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { addItem, addTechnician, checkinTag, seqTag } from './desk-kit';
import { allowAllRoomMatrix, importSpaces, roomKit } from './room-kit';

let ctx: TestContext;
let km = '';
let foot = 0;
let spa = 0;
let tagNo = 0;
const tech: Record<string, number> = {};
const { spaceId, room, on, roomRules } = roomKit(() => ctx);
const PRO = 29800;
const PREMIUM = 39800;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  ...Array.from({ length: 12 }, (_, i) => `L3,S,S9${String(i + 1).padStart(2, '0')},SPA,4,合成SPA ${i + 1},,合成 S9${String(i + 1).padStart(2, '0')},`),
].join('\r\n');
let roomNo = 0;
const nextRoom = () => `S9${String(++roomNo).padStart(2, '0')}`;
const enter = () => checkinTag(ctx, seqTag('J', ++tagNo), { zone: 'female' });

/** 91、94、95 是资深，92、93 是专业 */
const GRADES = { '91': 'premium', '92': 'professional', '93': 'professional', '94': 'premium', '95': 'premium' } as const;
/** 轮钟排成这个先后（没写的下牌） */
const lineUp = async (...order: string[]) => {
  const at = Date.now();
  for (const [no, id] of Object.entries(tech)) {
    const i = order.indexOf(no);
    await ctx.sql`UPDATE technician_status SET state = ${i < 0 ? 'off' : 'on'}, queue_key = ${new Date(at - (order.length - i) * 60_000)} WHERE technician_id = ${id}`;
  }
};
const clock = async () => (await api<ClockroomBoard>(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body;
const queue = async () =>
  (await clock()).technicians
    .filter((t) => t.state === 'on')
    .sort((a, b) => a.position! - b.position!)
    .map((t) => t.techNo);
/** 今天「轮到时跳过」记了谁 */
const skipped = async () => ((await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom/events')).body as { kind: string; techNo: string }[]).filter((e) => e.kind === 'skip').map((e) => e.techNo);

const arrange = (row: Record<string, unknown>, start = 'now') =>
  api(ctx.app, km, 'POST', '/api/room-center/arrange-batch', { clientKey: randomUUID(), sellerNo: 'km_tier', start, rows: [{ callType: 'rotation', ...row }] });
const kmPost = (code: string, action: string, body: Record<string, unknown>) => api(ctx.app, km, 'POST', on(code, action), { clientKey: randomUUID(), callType: 'rotation', ...body });
const techOf = async (code: string) => (await room(code)).guests.flatMap((g) => g.sessions.filter((s) => s.status !== 'done').map((s) => s.techNo));

beforeAll(async () => {
  ctx = await setup();
  Object.assign(spaceId, await importSpaces(ctx, { spaces: SPACES_CSV }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'J', from: 1, to: 40, width: 3, zone: 'female' })).status).toBe(200);
  const dual = { durationMinutes: 90, technicianRequired: true, prices: { professional: PRO, premium: PREMIUM } };
  foot = await addItem(ctx, { name: '合成足浴', category: '足疗', ...dual });
  spa = await addItem(ctx, { name: '合成芳疗', category: 'SPA', ...dual });
  for (const [no, grade] of Object.entries(GRADES)) tech[no] = await addTechnician(ctx, { techNo: no, name: `合成${no}`, gender: 'female', grade });
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const id of Object.values(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${id}/state`, { action: 'sign_in' })).status).toBe(200);
  await roomRules({ tagCheck: false });
  const made = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username: 'km_tier', displayName: '合成康美员工', position: 'kangmei.staff', password: PASSWORD });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = 'km_tier'`;
  km = await login(ctx.app, 'km_tier');
  await allowAllRoomMatrix(ctx);
});
afterAll(async () => ctx.close());
beforeEach(() => lineUp('91', '92', '93', '94'));
// 每条用例派出去的钟都收掉，下一条从几位都空着开始
afterEach(async () => {
  for (const s of (await clock()).sessions) {
    if (s.status === 'waiting') expect((await api(ctx.app, ctx.owner, 'POST', `/api/clockroom/sessions/${s.id}/start`)).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/clockroom/sessions/${s.id}/finish`)).status).toBe(200);
  }
});

describe('双价项目选了档的轮钟只和这一档的技师比（kroom-10）', () => {
  it('康美养生登记、项目安排：点专业价，排头是资深的也派得出去；点资深价、排头是专业的也一样；没人被跳过', async () => {
    const [a, b, c1, c2] = [await enter(), await enter(), nextRoom(), nextRoom()];
    const pro = await arrange({ tagCode: a.tagCode, spaceId: spaceId[c1], itemId: foot, tier: 'professional', technicianId: tech['92'], expectedTotal: PRO });
    expect(pro.status, JSON.stringify(pro.body.error)).toBe(200);
    expect(await techOf(c1)).toEqual(['92']);
    // 资深的 91 没动牌，还排第一；派出去的 92 排到队尾
    expect(await queue()).toEqual(['91', '93', '94', '92']);
    await lineUp('93', '91', '92', '94');
    const premium = await arrange({ tagCode: b.tagCode, spaceId: spaceId[c2], itemId: foot, tier: 'premium', technicianId: tech['91'], expectedTotal: PREMIUM });
    expect(premium.status, JSON.stringify(premium.body.error)).toBe(200);
    expect(await techOf(c2)).toEqual(['91']);
    expect(await skipped()).toEqual([]);
  });

  it('同一档里排在前面的还是该先派：专业价派给 93、前面的专业技师 92 空着，照样要写原因，也只记跳过了 92', async () => {
    const [a, b, c] = [await enter(), await enter(), nextRoom()];
    const refuse = await arrange({ tagCode: a.tagCode, spaceId: spaceId[c], itemId: foot, tier: 'professional', technicianId: tech['93'], expectedTotal: PRO });
    expect(refuse.status).toBe(422);
    expect(refuse.body.error.code).toBe('SKIP_REASON_REQUIRED');
    expect(refuse.body.error.message).toContain('92 号');
    expect(refuse.body.error.message).not.toContain('91 号');
    const before = await skipped();
    const body = { visitId: b.visitId, itemId: foot, tier: 'professional', quantity: 1, technicianId: tech['93'], callType: 'rotation', startNow: true, expectedTotal: PRO };
    const ok = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', { clientKey: randomUUID(), ...body, skipReason: '客人要高个子' });
    expect(ok.status, JSON.stringify(ok.body.error)).toBe(200);
    expect(await skipped()).toEqual(['92', ...before]);
  });

  it('加项目、候排补排技师、换项目另派：选了档都只和这一档的比', async () => {
    const [a, b, c1, c2] = [await enter(), await enter(), nextRoom(), nextRoom()];
    const before = await skipped();
    // 房里先有一个点钟（资深的 94），再加一个专业价的轮钟：排头是资深的 91，该派的是专业的 92
    expect((await arrange({ tagCode: a.tagCode, spaceId: spaceId[c1], itemId: foot, tier: 'premium', technicianId: tech['94'], callType: 'designated', expectedTotal: PREMIUM })).status).toBe(200);
    const add = await kmPost(c1, 'add-item', { visitId: a.visitId, itemId: spa, tier: 'professional', quantity: 1, technicianId: tech['92'], start: 'later', mode: 'add', expectedTotal: PRO });
    expect(add.status, JSON.stringify(add.body.error)).toBe(200);
    expect((await techOf(c1)).sort()).toEqual(['92', '94']);

    // 候排的客人登记时定了资深价：排头是专业的 93，该派的是资深的 91
    await lineUp('93', '91', '92', '94');
    const wait = await arrange({ tagCode: b.tagCode, spaceId: spaceId[c2], itemId: foot, tier: 'premium', awaitTech: true, expectedTotal: PREMIUM }, 'later');
    expect(wait.status, JSON.stringify(wait.body.error)).toBe(200);
    const reg = (await room(c2)).guests[0]!;
    expect(reg.pending).toMatchObject({ itemId: foot, tier: 'premium' });
    const assign = await kmPost(c2, 'assign', { registrationId: reg.registrationId, technicianId: tech['91'], tier: 'premium', expectedTotal: PREMIUM });
    expect(assign.status, JSON.stringify(assign.body.error)).toBe(200);
    expect(await techOf(c2)).toEqual(['91']);

    // 换成专业价的项目、另派一位：排头是空着的资深 95，该派的是专业的 93
    await lineUp('95', '93', '92', '94', '91');
    const [s] = (await room(c2)).guests[0]!.sessions;
    const change = await kmPost(c2, `sessions/${s!.id}/change`, { itemId: spa, tier: 'professional', quantity: 1, technicianId: tech['93'], reason: '客人改主意', expectedTotal: PRO });
    expect(change.status, JSON.stringify(change.body.error)).toBe(200);
    expect(await techOf(c2)).toEqual(['93']);
    expect(await skipped()).toEqual(before);
  });

  it('钟房派钟、前台挂账：带了档的一样；没带档的照旧和队里所有做得了的比', async () => {
    const [a, b, d] = [await enter(), await enter(), await enter()];
    const dispatch = (visitId: number, body: Record<string, unknown>) =>
      api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', { clientKey: randomUUID(), visitId, itemId: foot, quantity: 1, startNow: true, callType: 'rotation', expectedTotal: PRO, ...body });
    // 没带档（泡池、按技师等级走价的）：谁来都行，资深的 91 排在前面，派给专业的 92 就是跳过
    const loose = await dispatch(a.visitId, { technicianId: tech['92'] });
    expect(loose.body.error).toMatchObject({ code: 'SKIP_REASON_REQUIRED', message: '轮钟应派给排在前面的 91 号 合成91；要跳过请写原因' });
    const r = await dispatch(a.visitId, { technicianId: tech['92'], tier: 'professional' });
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);

    const charge = (visitId: number, line: Record<string, unknown>, expectedTotal: number) =>
      api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId: foot, quantity: 1, callType: 'rotation', ...line }], expectedTotal });
    // 92 在钟上，专业的轮到 93：发卡台「加项目」带着这位技师的档
    const desk = await charge(b.visitId, { technicianId: tech['93'], tier: 'professional' }, PRO);
    expect(desk.status, JSON.stringify(desk.body.error)).toBe(200);
    // 资深的 91 空着排在前面，挂资深价的轮钟给 94 还是不行
    const wrong = await charge(d.visitId, { technicianId: tech['94'], tier: 'premium' }, PREMIUM);
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.message).toContain('91 号');
  });

  it('价格不跟技师等级时谁都做得了这一档：带了档也照旧和队里所有做得了的比', async () => {
    const rules = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/technicians')).body.rules as Record<string, unknown>;
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { ...rules, tierByGrade: false })).status).toBe(200);
    try {
      const [a, c] = [await enter(), nextRoom()];
      const row = { tagCode: a.tagCode, spaceId: spaceId[c], itemId: foot, tier: 'professional', expectedTotal: PRO };
      const r = await arrange({ ...row, technicianId: tech['92'] });
      expect(r.body.error).toMatchObject({ code: 'SKIP_REASON_REQUIRED' });
      expect(r.body.error.message).toContain('91 号');
      const ok = await arrange({ ...row, technicianId: tech['91'] });
      expect(ok.status, JSON.stringify(ok.body.error)).toBe(200);
    } finally {
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { ...rules, tierByGrade: true })).status).toBe(200);
    }
  });
});
