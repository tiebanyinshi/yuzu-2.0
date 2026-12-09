// CRM 房态第二份文档（店主 2026-12-09《房态优化需求开发文档》，docs/CRM_ROOM_FLOW.md 第 13–16 节）服务端：
// 需求 8 详情里直接切换过夜 / 不过夜（随登记单保存、留痕、过夜的不自动转待清）；需求 3 部门归属（轰趴房、电竞房归休闲娱乐，娱乐室归康美养生，
// 第一份文档时存的清单读出来补上派对房、宠物轰趴房）。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomCenterBoard, RoomCheckoutPreview } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { SpaceLedger } from '../src/shared/spaces';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let foot = 0;
const tech: Record<string, number> = {};
const spaceId: Record<string, number> = {};
let tagNo = 0;

const ZONES_CSV = ['楼层,区域名(中文),区域名(英文),备注', 'L3,合成SPA区,Sample SPA,合成样例'].join('\r\n');
const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S501,SPA,2,合成SPA 双人间,,合成 S501,',
  'L3,S,S502,SPA,2,合成SPA 双人间二,,合成 S502,',
  'L3,P,P501,派对房,,合成派对房,,合成 P501,',
  'L3,P,P502,宠物轰趴房,,合成宠物轰趴房,,合成 P502,',
  'L3,Q,Q501,娱乐室,,合成棋牌房,,合成 Q501,',
].join('\r\n');

const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard;
const room = async (code: string) => (await board()).rooms.find((r) => r.code === code)!;
const enter = async () => {
  tagNo += 1;
  const code = `G${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: r.body.visits[0].id as number, tagCode: code };
};
const on = (code: string, action: string) => `/api/room-center/rooms/${spaceId[code]}/${action}`;
const register = (code: string, body: Record<string, unknown>) =>
  api(ctx.app, ctx.clerk, 'POST', on(code, 'register'), {
    clientKey: randomUUID(),
    itemId: foot,
    tier: 'standard',
    quantity: 1,
    callType: 'designated',
    sellerNo: 'clerk',
    note: '',
    start: 'now',
    expectedTotal: 19800,
    ...body,
  });
const act = async (code: string, action: string, body: Record<string, unknown> = {}) =>
  api(ctx.app, ctx.clerk, 'POST', on(code, action), { clientKey: randomUUID(), expectedVersion: (await room(code)).version, ...body });
const finish = (sessionId: number) => api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessionId}/finish`);
const release = async (code: string) => {
  for (const g of (await room(code)).guests) for (const s of g.sessions) if (s.status === 'serving') expect((await finish(s.id)).status).toBe(200);
  const p = (await api(ctx.app, ctx.clerk, 'GET', on(code, 'checkout-preview'))).body as RoomCheckoutPreview;
  expect((await act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true })).status).toBe(200);
  expect((await act(code, 'cleaned')).status).toBe(200);
};
const rules = async (patch: Partial<RoomCenterRules>) => {
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...cur, ...patch });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as RoomCenterRules;
};
const night = (code: string, visitId: number, overnight: boolean, who: string | null = ctx.clerk, clientKey: string = randomUUID()) =>
  api(ctx.app, who, 'POST', on(code, 'overnight'), { clientKey, visitId, overnight });
const audits = async () => ctx.sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM audit_logs WHERE action = 'room_center_overnight' ORDER BY id`;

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
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'G', from: 1, to: 30, width: 3, zone: 'female' })).status).toBe(200);
  const item = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 });
  expect(item.status, JSON.stringify(item.body)).toBe(200);
  foot = item.body.items.find((i: { name: string }) => i.name === '足疗').id;
  for (const no of ['01', '02']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const no of Object.keys(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
  await rules({ tagCheck: false });
});
afterAll(async () => ctx.close());

describe('需求 8 过夜独立一项，详情里直接切换', () => {
  it('默认不过夜；切成过夜随登记单保存、看板与卡片照它、留痕（前后、经办人，房间历史一条「改安排」）；同一编号原样重提只做一次、新编号设成同一个值拒绝；钟做完了过夜的不倒计时转待清', async () => {
    const a = await enter();
    expect((await register('S501', { tagCode: a.tagCode, technicianId: tech['01'] })).status).toBe(200);
    expect((await room('S501')).guests[0]!.overnight).toBe(false);
    const v0 = (await room('S501')).version;

    const key = randomUUID();
    const r = await night('S501', a.visitId, true, ctx.clerk, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const s = await room('S501');
    expect(s.guests[0]!.overnight).toBe(true);
    expect(s.version).toBeGreaterThan(v0);
    expect((await ctx.sql<{ overnight: boolean }[]>`SELECT overnight FROM room_registrations WHERE visit_id = ${a.visitId} AND status = 'open'`)[0]!.overnight).toBe(true);
    expect((await audits()).map((x) => x.detail)).toEqual([expect.objectContaining({ tag: a.tagCode, before: false, after: true })]);

    const hist = (await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/rooms/${spaceId.S501}/history`)).body as { rows: { text: string }[] };
    expect(hist.rows.map((x) => x.text)).toContainEqual(`手牌 ${a.tagCode} 改安排：不过夜 → 过夜`);

    // 同一编号原样重提（超时后重提）：只做一次；同一编号换了内容拒绝；新编号设成已经是的值（别的终端刚改过）拒绝
    expect((await night('S501', a.visitId, true, ctx.clerk, key)).status).toBe(200);
    expect(await audits()).toHaveLength(1);
    expect((await night('S501', a.visitId, false, ctx.clerk, key)).status).toBe(409);
    const same = await night('S501', a.visitId, true);
    expect(same.status).toBe(409);
    expect(same.body.error.code).toBe('OVERNIGHT_UNCHANGED');
    expect(await audits()).toHaveLength(1);
    expect((await room('S501')).guests[0]!.overnight).toBe(true);

    // 钟做完：过夜的不倒计时；改回不过夜就照规则倒计时
    expect((await finish(s.guests[0]!.sessions[0]!.id)).status).toBe(200);
    expect((await room('S501')).autoDirtyAt).toBeNull();
    expect((await night('S501', a.visitId, false)).status).toBe(200);
    expect((await room('S501')).autoDirtyAt).not.toBeNull();
    expect((await audits()).map((x) => x.detail.after)).toEqual([true, false]);
    await release('S501');
  });

  it('结果待确认：按换技师、换房那一类（space_dispatch）查回、作废，要钟房派钟；只管打扫的后勤查不了、作废不了（Codex 审查 #354）', async () => {
    await createStaff(ctx.sql, { username: 'hk2', displayName: '后勤小吴', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
    const hk = await login(ctx.app, 'hk2');
    const a = await enter();
    expect((await register('S501', { tagCode: a.tagCode, technicianId: tech['01'] })).status).toBe(200);
    const key = randomUUID();
    expect((await night('S501', a.visitId, true, ctx.clerk, key)).status).toBe(200);
    const ops = (type: string, who = ctx.clerk) => api(ctx.app, who, 'GET', `/api/room-center/ops/${key}?type=${type}`);
    expect((await ops('space_dispatch')).body).toMatchObject({ found: true, type: 'space_dispatch', action: { kind: 'amend' } });
    expect((await ops('space_state')).body).toEqual({ found: false, abandoned: false });
    expect((await ops('space_dispatch', hk)).status).toBe(403);
    expect((await api(ctx.app, hk, 'POST', `/api/room-center/ops/${randomUUID()}/abandon`, { type: 'space_dispatch' })).status).toBe(403);
    // 有这个接口权限的作废一笔还没到的：之后原请求到了整笔不做
    const late = randomUUID();
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/ops/${late}/abandon`, { type: 'space_dispatch' })).body).toEqual({ found: false, abandoned: true });
    expect((await night('S501', a.visitId, false, ctx.clerk, late)).status).toBe(409);
    expect((await room('S501')).guests[0]!.overnight).toBe(true);
    await release('S501');
  });

  it('客人不在这间、不登记过夜的房间（派对房）拒绝；没登录的不能改', async () => {
    const a = await enter();
    expect((await register('S502', { tagCode: a.tagCode, technicianId: tech['02'] })).status).toBe(200);
    expect((await night('S501', a.visitId, true)).body.error.code).toBe('GUEST_NOT_IN_ROOM');
    expect((await night('P501', a.visitId, true)).body.error.code).toBe('GUEST_NOT_IN_ROOM');
    expect((await night('S502', a.visitId, true, null)).status).toBe(401);
    expect((await room('S502')).guests[0]!.overnight).toBe(false);
    await release('S502');
  });
});

describe('需求 3 部门：康美养生与休闲娱乐', () => {
  it('默认派对房、宠物轰趴房归休闲娱乐，娱乐室（棋牌房）与技师房归康美养生；房间都在，不删不丢', async () => {
    const b = await board();
    const dept = (code: string) => b.rooms.find((r) => r.code === code)?.department;
    expect([dept('P501'), dept('P502'), dept('Q501'), dept('S501')]).toEqual(['leisure', 'leisure', 'kangmei', 'kangmei']);
    expect(b.rooms.filter((r) => ['P501', 'P502', 'Q501', 'S501', 'S502'].includes(r.code))).toHaveLength(5);
  });

  it('第一份文档时存的清单（只写了另外加的电竞房）读出来补上派对房、宠物轰趴房；这一版的页面存了照存的', async () => {
    await ctx.sql`
      INSERT INTO settings (key, value, updated_at) VALUES ('room_center_rules', ${ctx.sql.json({ leisure: { categoryIds: [], businessTypes: ['电竞房'] } })}, now())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
    expect(cur.leisure).toEqual({ categoryIds: [], businessTypes: ['派对房', '宠物轰趴房', '电竞房'], rev: 2 });
    expect((await room('P501')).department).toBe('leisure');
    // 页面上去掉宠物轰趴房再存：照存的
    const saved = await rules({ leisure: { categoryIds: [], businessTypes: ['派对房', '电竞房'], rev: 2 } });
    expect(saved.leisure.businessTypes).toEqual(['派对房', '电竞房']);
    expect((await room('P502')).department).toBe('kangmei');
    await rules({ leisure: { categoryIds: [], businessTypes: ['派对房', '宠物轰趴房', '电竞房'], rev: 2 } });
    expect((await room('P502')).department).toBe('leisure');
  });
});
