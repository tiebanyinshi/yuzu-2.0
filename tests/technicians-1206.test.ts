// 1206-04（店主 2026-12-06《1206 需求》第 4 条）技师能做的项目与等级：
//   · 编辑技师「能做的项目」只列要技师的项目（入场、餐饮、娱乐不列），按单个项目勾选（单独勾了 SPA 里的「瑞典」就只派得到瑞典）；
//   · 等级与档位严格对应：专业技师只做专业档、优选只做优选档，标准技师派不到只有专业 / 优选价的项目（RE04，取代 RD10）；
//   · 钟房派钟、补派「待派钟」、轮钟排位都按同一个判断：做不了的不算在轮钟的队里。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { TechnicianAdminView } from '../src/shared/technician-admin';
import type { TechnicianAdmin } from '../src/shared/technicians';
import { api, setup, type TestContext } from './helpers';
import { checkinTag, seqTag } from './desk-kit';

let ctx: TestContext;
let swedish = 0; // SPA · 双价（专业 398 / 优选 498）
let oil = 0; // SPA · 双价（专业 298 / 优选 368）
let foot = 0; // 足疗 · 一个价 128
let cola = 0; // 餐饮 · 不要技师
let tagNo = 0;
const tech: Record<string, number> = {};

const enter = async () => (await checkinTag(ctx, seqTag('J', ++tagNo), { zone: 'female' })).id;
const admin = async () => (await api<TechnicianAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/technicians')).body;
const newTech = async (no: string, extra: Record<string, unknown> = {}) => {
  // 12.08 起新建只收专业 / 资深（TK1）：旧等级「标准」的技师按还没迁的老数据造（建好以后库里改回标准）
  const legacy = extra.grade === 'standard';
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', {
    techNo: no,
    name: `技师${no}`,
    gender: 'female',
    grade: 'professional',
    kind: 'SPA',
    ...extra,
    ...(legacy ? { grade: 'professional' } : {}),
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  if (legacy) await ctx.sql`UPDATE technicians SET grade = 'standard' WHERE id = ${tech[no]!}`;
  return r;
};
const put = (no: string, body: Record<string, unknown>) =>
  api(ctx.app, ctx.owner, 'PUT', `/api/admin/technicians/${tech[no]}`, { name: `技师${no}`, gender: 'female', grade: 'professional', kind: 'SPA', ...body });
const signIn = (no: string) => api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' });
const signOut = (no: string) => api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_out' });
const dispatch = (visitId: number, no: string, body: Record<string, unknown>) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', { clientKey: randomUUID(), visitId, quantity: 1, technicianId: tech[no], callType: 'designated', startNow: false, ...body });
const mine = async (no: string) => (await admin()).technicians.find((t) => t.id === tech[no])!;

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'J', from: 1, to: 30, width: 3, zone: 'female' })).status).toBe(200);
  const add = async (body: Record<string, unknown>) => {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return (r.body.items.find((i: { name: string }) => i.name === body.name) as { id: number }).id;
  };
  swedish = await add({ name: '瑞典舒压全身按摩', category: 'SPA', durationMinutes: 90, technicianRequired: true, prices: { professional: 39800, premium: 49800 } });
  oil = await add({ name: '合成精油SPA', category: 'SPA', durationMinutes: 60, technicianRequired: true, prices: { professional: 29800, premium: 36800 } });
  foot = await add({ name: '合成足疗', category: '足疗', durationMinutes: 60, technicianRequired: true, price: 12800 });
  cola = await add({ name: '合成可乐', category: '餐饮', price: 800 });
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
});
afterAll(async () => ctx.close());

test('编辑技师「能做的项目」：只列要技师的项目，按单个项目勾', async ({ step }) => {
  await step('选项只有要技师的分类（餐饮不列），每项带编号与有哪几档价；门店的技师名册同一份', async () => {
    const a = await admin();
    expect(a.skillOptions.map((g) => g.category).sort()).toEqual(['SPA', '足疗']);
    const spaGroup = a.skillOptions.find((g) => g.category === 'SPA')!;
    expect(spaGroup.items).toEqual([
      { id: swedish, name: '瑞典舒压全身按摩', tiers: ['professional', 'premium'] },
      { id: oil, name: '合成精油SPA', tiers: ['professional', 'premium'] },
    ]);
    expect(a.skillOptions.find((g) => g.category === '足疗')!.items).toEqual([{ id: foot, name: '合成足疗', tiers: ['standard'] }]);
    const view = (await api<TechnicianAdminView>(ctx.app, ctx.owner, 'GET', '/api/technician-admin')).body;
    expect(view.skillOptions).toEqual(a.skillOptions);
    expect(view.tierByGrade).toBe(true);
  });
  await step('单独勾「瑞典」：只派得到瑞典；同一类的另一项、别的分类派不到', async () => {
    await newTech('41', { skillItemIds: [swedish] });
    expect(await mine('41')).toMatchObject({ skills: [], skillItems: [{ id: swedish, name: '瑞典舒压全身按摩', category: 'SPA' }] });
    expect((await signIn('41')).status).toBe(200);
    const v = await enter();
    const no = await dispatch(v, '41', { itemId: oil, tier: 'professional', expectedTotal: 29800 });
    expect(no.status, JSON.stringify(no.body)).toBe(422);
    expect(no.body.error).toMatchObject({ code: 'TECHNICIAN_UNAVAILABLE', message: '41 号 技师41：「SPA」里不做这一项，请换一位技师' });
    const other = await dispatch(v, '41', { itemId: foot, expectedTotal: 12800 });
    expect(other.body.error).toMatchObject({ code: 'TECHNICIAN_UNAVAILABLE', message: '41 号 技师41：不做「足疗」，请换一位技师' });
    const ok = await dispatch(v, '41', { itemId: swedish, tier: 'professional', expectedTotal: 39800 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });
  await step('纯单品存储（MC1）：不再折叠为整类；不要技师的、不存在的项目拒绝；不带 skillItemIds 不动原来的；清空 = 0 项，allItems = 全能', async () => {
    await newTech('42', { skills: ['SPA'], skillItemIds: [swedish, foot] });
    expect(await mine('42')).toMatchObject({
      allItems: false,
      skills: [],
      skillItems: [expect.objectContaining({ id: swedish, name: '瑞典舒压全身按摩', category: 'SPA' }), expect.objectContaining({ id: foot, name: '合成足疗', category: '足疗' })],
    });
    for (const bad of [[cola], [999_999]]) {
      const r = await put('42', { skillItemIds: bad });
      expect(r.status).toBe(400);
      expect(r.body.error.message).toContain('能做的项目里有已经不在、或不需要技师的项目');
    }
    // 不带 skillItemIds（如改备注/旧调用）：保留已有单品技能
    expect((await put('42', { note: '改备注保留技能' })).status).toBe(200);
    expect((await mine('42')).skillItems.map((x) => x.id).sort((a, b) => a - b)).toEqual([swedish, foot].sort((a, b) => a - b));
    // 升级时还开着的旧页面（8.5.301）：整类全勾的只放 skills、零散勾的放 skillItemIds。只改备注保存，整类的技能不能丢（试营业前排查）
    expect((await put('42', { skills: ['SPA'], skillItemIds: [foot], note: '会英语' })).status).toBe(200);
    expect((await mine('42')).skillItems.map((x) => x.id).sort((a, b) => a - b)).toEqual([swedish, oil, foot].sort((a, b) => a - b));
    expect((await put('42', { skills: ['SPA', '足疗'], skillItemIds: [] })).status).toBe(200);
    expect((await mine('42')).skillItems).toHaveLength(3);
    // 旧页面上的分类名已经改名：照项目改名前的记录认；认不出的拒绝，不悄悄丢掉
    await ctx.sql`INSERT INTO service_item_spec_history (item_id, category, duration_minutes) VALUES (${swedish}, 'SPA身体', 60), (${oil}, 'SPA身体', 60)`;
    expect((await put('42', { skills: ['SPA身体'], skillItemIds: [foot] })).status).toBe(200);
    expect((await mine('42')).skillItems).toHaveLength(3);
    const gone = await put('42', { skills: ['早就没有的分类'], skillItemIds: [] });
    expect(gone.status).toBe(400);
    expect(gone.body.error.message).toContain('可做的分类「早就没有的分类」已经改名或不在了，请刷新页面');
    expect((await put('42', { skillItemIds: [swedish, foot] })).status).toBe(200);
    // 清空单品且 allItems = false：0 项可做（不再隐式等于全能）
    expect((await put('42', { allItems: false, skillItemIds: [] })).status).toBe(200);
    expect(await mine('42')).toMatchObject({ allItems: false, skills: [], skillItems: [] });
    const [audit] = await ctx.sql<{ detail: { before: { skillItemIds: number[] }; after: { skillItemIds: number[] } } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'technician_saved' AND target_id = ${String(tech['42'])} ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.before.skillItemIds.sort((a, b) => a - b)).toEqual([swedish, foot].sort((a, b) => a - b));
    expect(audit!.detail.after.skillItemIds).toEqual([]);
    // 显式开启 allItems = true：全店在用需技师项目都可做
    expect((await put('42', { allItems: true, skillItemIds: [] })).status).toBe(200);
    expect(await mine('42')).toMatchObject({ allItems: true, skillItems: [] });
  });
});

test('等级与档位严格对应（RE04）', async ({ step }) => {
  await step('标准技师派不到只有专业 / 优选价的项目；只有一个价的项目派得到；改成专业以后派得到', async () => {
    await newTech('43', { grade: 'standard', allItems: true });
    expect((await signIn('43')).status).toBe(200);
    const v = await enter();
    const no = await dispatch(v, '43', { itemId: swedish, tier: 'professional', expectedTotal: 39800 });
    expect(no.status, JSON.stringify(no.body)).toBe(422);
    expect(no.body.error).toMatchObject({ code: 'TECHNICIAN_UNAVAILABLE', message: '43 号 技师43：这个项目没有标准档价格，请换一位技师' });
    const single = await dispatch(v, '43', { itemId: foot, expectedTotal: 12800 });
    expect(single.status, JSON.stringify(single.body)).toBe(200);
    const [line] = await ctx.sql<{ tier: string; unitPrice: number }[]>`
      SELECT l.tier, l.unit_price FROM bill_lines l JOIN technician_sessions s ON s.id = l.session_id WHERE s.technician_id = ${tech['43']!}`;
    expect(line).toMatchObject({ tier: 'standard', unitPrice: 12800 });
  });
  await step('专业技师只做专业档、优选技师只做优选档：客人点的档与技师等级对不上的拒绝，不改金额', async () => {
    await newTech('44', { grade: 'professional', allItems: true });
    await newTech('45', { grade: 'premium', allItems: true });
    expect((await signIn('44')).status).toBe(200);
    expect((await signIn('45')).status).toBe(200);
    const v = await enter();
    const up = await dispatch(v, '44', { itemId: swedish, tier: 'premium', expectedTotal: 49800 });
    expect(up.status, JSON.stringify(up.body)).toBe(409);
    expect(up.body.error.code).toBe('TECHNICIAN_TIER');
    const down = await dispatch(v, '45', { itemId: swedish, tier: 'professional', expectedTotal: 39800 });
    expect(down.status, JSON.stringify(down.body)).toBe(409);
    expect(down.body.error.code).toBe('TECHNICIAN_TIER');
    expect((await dispatch(v, '45', { itemId: swedish, tier: 'premium', expectedTotal: 49800 })).status).toBe(200);
    const v2 = await enter();
    expect((await dispatch(v2, '44', { itemId: oil, tier: 'professional', expectedTotal: 29800 })).status).toBe(200);
  });
  await step('补派「待派钟」同一个判断：已挂账的专业档明细派不到标准、优选技师，派给专业技师', async () => {
    await newTech('46', { grade: 'professional', allItems: true });
    await newTech('47', { grade: 'standard', allItems: true });
    await newTech('48', { grade: 'premium', allItems: true });
    for (const no of ['46', '47', '48']) expect((await signIn(no)).status).toBe(200);
    const v = await enter();
    // 后台关掉「挂账必须选技师」时前台不选技师的进「待派钟」（收银台补单 2026-12-16 起一律不派钟，不再用 techLater 造待派钟）
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { requireTechnician: false })).status).toBe(200);
    const posted = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/charges`, {
      clientKey: randomUUID(),
      lines: [{ itemId: oil, quantity: 1, tier: 'professional' }],
      expectedTotal: 29800,
    });
    expect(posted.status, JSON.stringify(posted.body)).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { requireTechnician: true })).status).toBe(200);
    const [line] = await ctx.sql<{ id: number }[]>`SELECT l.id FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${v}`;
    const assign = (no: string) =>
      api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/lines/${line!.id}/assign`, { clientKey: randomUUID(), startNow: false, technicianId: tech[no], callType: 'designated' });
    expect((await assign('47')).body.error.code).toBe('TECHNICIAN_UNAVAILABLE');
    expect((await assign('48')).body.error.code).toBe('TECHNICIAN_TIER');
    expect((await assign('46')).status).toBe(200);
  });
});

describe('轮钟：做不了的不算在队里', () => {
  it('排在前面的是标准技师、只做别的项目的技师：轮钟派双价 SPA 直接派给后面第一位做得了的，不用写跳过原因', async () => {
    // 前面几条用过的技师都下牌，队里只留这一条新建的三位
    for (const no of Object.keys(tech)) await signOut(no);
    await newTech('51', { grade: 'standard', allItems: true }); // 等级做不了
    await newTech('52', { grade: 'professional', skillItemIds: [swedish] }); // 只做瑞典，做不了合成精油
    await newTech('53', { grade: 'professional', allItems: true });
    for (const no of ['51', '52', '53']) expect((await signIn(no)).status).toBe(200);
    const v = await enter();
    const r = await dispatch(v, '53', { itemId: oil, tier: 'professional', expectedTotal: 29800, callType: 'rotation', startNow: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 瑞典：52 做得了、排在 53 前面——53 已在钟上，轮到 52；派给排在后面、做得了的人才要原因
    const v2 = await enter();
    const r2 = await dispatch(v2, '52', { itemId: swedish, tier: 'professional', expectedTotal: 39800, callType: 'rotation', startNow: true });
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
  });
});
