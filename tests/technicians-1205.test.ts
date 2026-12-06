// 1205-10（店主 2026-12-05）技师挂牌与能做的项目：
//   · SPA 技师挂牌、上了牌，房态中心安排 SPA 项目却派不了（标准等级的技师碰上只有专业价 / 资深价两档的项目）；
//   · 技师名册加「挂牌 / 未挂牌」：未挂牌的不能上牌、排班、派钟（房态中心安排、轮钟都不行），在技师管理里设回挂牌才行。
// 店主 2026-12-06（1206-04，RE04）改了等级规则：标准技师不能做只有专业、优选两档价的项目（原来按专业价做，RD10）。
// 这里的技师默认改成专业等级（这份用例拦的是「挂了牌派不出去」与未挂牌，不是等级）；标准技师派不到双价项目见 tests/technicians-1206.test.ts。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SpaceLedger } from '../src/shared/spaces';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let spa = 0;
let tagNo = 0;
const tech: Record<string, number> = {};
const spaceId: Record<string, number> = {};

const ZONES_CSV = ['楼层,区域名(中文),区域名(英文),备注', 'L3,合成SPA区,Sample SPA,合成样例'].join('\r\n');
const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S801,SPA,1,合成SPA 一号,,合成 SPA S801,',
  'L3,S,S802,SPA,1,合成SPA 二号,,合成 SPA S802,',
  'L3,S,S803,SPA,1,合成SPA 三号,,合成 SPA S803,',
].join('\r\n');

const enter = async () => {
  tagNo += 1;
  const code = `K${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: r.body.visits[0].id as number, tagCode: code };
};
const register = (code: string, body: Record<string, unknown>) =>
  api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId[code]}/register`, {
    clientKey: randomUUID(),
    itemId: spa,
    tier: 'professional',
    quantity: 1,
    callType: 'designated',
    sellerNo: 'clerk',
    note: '',
    start: 'now',
    expectedTotal: 39800,
    ...body,
  });
const signIn = (no: string) => api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' });
const newTech = async (no: string, extra: Record<string, unknown> = {}) => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional', kind: 'SPA', ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
};
/** 编辑技师：只改挂没挂牌（其余照新建时的） */
const setListed = (no: string, listed: boolean) =>
  api(ctx.app, ctx.owner, 'PUT', `/api/admin/technicians/${tech[no]}`, { name: `技师${no}`, gender: 'female', grade: 'professional', kind: 'SPA', listed });
const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as { technicians: { id: number; state: string }[] };
const stateOf = async (no: string) => (await board()).technicians.find((t) => t.id === tech[no])?.state ?? null;
const UNLISTED = (no: string) => `${no} 号 技师${no} 未挂牌，不能上牌 / 排班 / 派钟；先在技师管理里设为挂牌`;
const plusDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  ctx = await setup();
  for (const [kind, csv] of [
    ['zones', ZONES_CSV],
    ['spaces', SPACES_CSV],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind, fileName: `${kind}.csv`, csv, encoding: 'UTF-8', clientKey: randomUUID() });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 30, width: 3, zone: 'female' })).status).toBe(200);
  // 价目表的 SPA 项目：双价（专业价 / 资深价），没有「标准」档（PC7 / PC28）
  const item = await api(ctx.app, ctx.owner, 'POST', '/api/items', {
    name: '合成精油SPA',
    category: 'SPA',
    durationMinutes: 90,
    technicianRequired: true,
    prices: { professional: 39800, premium: 49800 },
  });
  expect(item.status, JSON.stringify(item.body)).toBe(200);
  spa = item.body.items.find((i: { name: string }) => i.name === '合成精油SPA').id;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  const rc = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...rc, tagCheck: false })).status).toBe(200);
});
afterAll(async () => ctx.close());

describe('SPA 技师挂了牌在房态中心派得出去', () => {
  it('专业等级、没绑项目（全部能做）的 SPA 技师上了牌：房态中心安排双价 SPA 项目按专业价派钟、上钟', async () => {
    await newTech('81');
    expect((await signIn('81')).status).toBe(200);
    const g = await enter();
    const r = await register('S801', { tagCode: g.tagCode, technicianId: tech['81'] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 按专业价记账（价格跟等级：专业技师按专业档）
    const [line] = await ctx.sql<{ tier: string; unitPrice: number }[]>`
      SELECT l.tier, l.unit_price FROM bill_lines l JOIN technician_sessions s ON s.id = l.session_id WHERE s.technician_id = ${tech['81']!}`;
    expect(line).toMatchObject({ tier: 'professional', unitPrice: 39800 });
  });

  it('绑了「SPA」能做的项目的挂牌技师也派得出去；编辑技师时每个分类下列出要技师的项目', async () => {
    await newTech('85', { skills: ['SPA'] });
    expect((await signIn('85')).status).toBe(200);
    const g = await enter();
    const r = await register('S803', { tagCode: g.tagCode, technicianId: tech['85'] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const admin = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/technicians')).body;
    // 1206-04 起按分类列出要技师的项目与各自的档位（skillOptions），供逐项勾选
    const spaNames = (v: { skillOptions: { category: string; items: { name: string }[] }[] }) => v.skillOptions.find((g) => g.category === 'SPA')?.items.map((i) => i.name);
    expect(spaNames(admin)).toContain('合成精油SPA');
    expect(spaNames((await api(ctx.app, ctx.owner, 'GET', '/api/technician-admin')).body)).toContain('合成精油SPA');
  });
});

describe('未挂牌：不能上牌、排班、派钟', () => {
  it('新建时就设未挂牌：不能上牌，全部上牌也跳过；看板上不列', async () => {
    await newTech('82', { listed: false });
    const admin = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/technicians')).body;
    expect(admin.technicians.find((t: { id: number }) => t.id === tech['82'])).toMatchObject({ listed: false });
    const r = await signIn('82');
    expect(r.status).toBe(422);
    expect(r.body.error).toEqual({ code: 'TECHNICIAN_UNLISTED', message: UNLISTED('82') });
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/sign-in-all', {})).status).toBe(200);
    expect(await stateOf('82')).toBeNull();
  });

  it('房态中心安排、钟房派钟都拦；设回挂牌、上牌以后派得出去', async () => {
    const g = await enter();
    const r = await register('S802', { tagCode: g.tagCode, technicianId: tech['82'] });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('TECHNICIAN_UNLISTED');
    const d = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      visitId: g.visitId,
      itemId: spa,
      tier: 'professional',
      quantity: 1,
      technicianId: tech['82'],
      callType: 'designated',
      expectedTotal: 39800,
    });
    expect(d.status, JSON.stringify(d.body)).toBe(422);
    expect(d.body.error.code).toBe('TECHNICIAN_UNLISTED');
    expect((await setListed('82', true)).status).toBe(200);
    expect((await signIn('82')).status).toBe(200);
    const ok = await register('S802', { tagCode: g.tagCode, technicianId: tech['82'] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it('在钟上的不能设未挂牌；在牌上空闲的设未挂牌就下牌，回不了牌', async () => {
    const busy = await setListed('82', false);
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe('TECHNICIAN_BUSY');
    expect(busy.body.error.message).toContain('设为未挂牌');
    await newTech('83');
    expect((await signIn('83')).status).toBe(200);
    expect(await stateOf('83')).toBe('on');
    expect((await setListed('83', false)).status).toBe(200);
    expect(await stateOf('83')).toBeNull();
    const [st] = await ctx.sql<{ state: string }[]>`SELECT state FROM technician_status WHERE technician_id = ${tech['83']!}`;
    expect(st!.state).toBe('off');
    expect((await signIn('83')).body.error.code).toBe('TECHNICIAN_UNLISTED');
    const [audit] = await ctx.sql<{ detail: { before: { listed: boolean }; after: { listed: boolean } } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'technician_saved' AND target_id = ${String(tech['83'])} ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.before.listed).toBe(true);
    expect(audit!.detail.after.listed).toBe(false);
  });

  it('排班：未挂牌的排不上班次、临时调班也不行；排休可以', async () => {
    const view = (await api(ctx.app, ctx.owner, 'POST', '/api/technician-admin/shifts', { name: '合成早班', startMinute: 600, endMinute: 1080 })).body;
    const shiftId = view.shifts.find((s: { name: string }) => s.name === '合成早班').id as number;
    const date = plusDays(view.businessDate as string, 1);
    const url = `/api/technician-admin/schedule?from=${date}&days=7`;
    const plan = await api(ctx.app, ctx.owner, 'PUT', url, { cells: [{ technicianId: tech['83'], date, shiftId, rest: false }] });
    expect(plan.status, JSON.stringify(plan.body)).toBe(422);
    expect(plan.body.error).toEqual({ code: 'TECHNICIAN_UNLISTED', message: UNLISTED('83') });
    expect((await api(ctx.app, ctx.owner, 'PUT', url, { cells: [{ technicianId: tech['83'], date, shiftId: null, rest: true }] })).status).toBe(200);
    const adjust = await api(ctx.app, ctx.owner, 'POST', `/api/technician-admin/schedule/adjust?from=${date}&days=7`, { technicianId: tech['83'], date, shiftId, reason: '合成调班' });
    expect(adjust.body.error.code).toBe('TECHNICIAN_UNLISTED');
    // 和挂了牌、排了班的对调：未挂牌的换到班次上，也拦
    expect((await api(ctx.app, ctx.owner, 'PUT', url, { cells: [{ technicianId: tech['81'], date, shiftId, rest: false }] })).status).toBe(200);
    const swap = await api(ctx.app, ctx.owner, 'POST', `/api/technician-admin/schedule/adjust?from=${date}&days=7`, { technicianId: tech['81'], date, swapWithId: tech['83'], reason: '合成对调' });
    expect(swap.body.error.code).toBe('TECHNICIAN_UNLISTED');
    // 设回挂牌就能排
    expect((await setListed('83', true)).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'PUT', url, { cells: [{ technicianId: tech['83'], date, shiftId, rest: false }] })).status).toBe(200);
  });
});
