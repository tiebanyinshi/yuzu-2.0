// 加钟规则（店主 2026-12-15）集成测试：
//   1. 单双钟按项目标的钟型：标了双钟的（哪怕只有 60 分钟）可以半个半个加，标了单钟的（哪怕 90 分钟）只能整个加；没标的按时长分界（默认 70 分钟）；
//   2. 加钟跟客人原来那张钟单的档位：专业的按专业价加（半个就是专业价的一半），技师上钟以后改了等级也不变；页面带了别的档拒绝（EXTEND_TIER_LOCKED）；
//      加钟只能加客人正在做的项目（做法二，取代 PC27 的房态中心加钟另选项目）：带了别的项目拒绝（EXTEND_SAME_ITEM_ONLY），做别的按「加项目」另挂；
//   3. 商品库：双钟项目多出 -4 专业加单钟、-5 资深加单钟、只有标准价的 -6 标准加单钟，价格是那一档的一半；单钟项目没有；账单明细的编码照旧。
// 去掉修复要变红：按时长判单双钟时 60 分钟的「标双钟」项目加单钟会被拒、90 分钟的「标单钟」项目加双钟会成功；
// 技师改了等级以后加钟会报 TECHNICIAN_TIER；房态中心带资深档会按资深价挂上、另选项目会挂上；商品库导出没有 -4、-5、-6。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { ClockroomBoard } from '@shared/clockroom';
import { productCodeRows, type ProductLibrary } from '@shared/product-library';
import type { RoomCenterBoard } from '@shared/room-center';
import { readXlsx, type XlsxSheet } from '../src/server/lib/xlsx-read';
import { api, setup, type TestContext } from './helpers';
import { addItem as createItem, checkinTag, seqTag } from './desk-kit';
import { allowAllRoomMatrix, importSpaces } from './room-kit';

let ctx: TestContext;
const spaceId: Record<string, number> = {};
const itemId: Record<string, number> = {};
let proTech = 0;
let seniorTech = 0;
let tagSeq = 0;

const SPACES_CSV = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', 'L3,S,S401,SPA,2,合成SPA四零一,,合成 S401,'].join('\r\n');
const LIB = '/api/admin/product-library';

async function addItem(name: string, minutes: number, clockKind: 'single' | 'double' | null, prices: { standard?: number; professional?: number; premium?: number }) {
  itemId[name] = await createItem(ctx, { name, category: 'SPA身体', durationMinutes: minutes, clockKind, technicianRequired: true, prices });
}

const checkin = () => checkinTag(ctx, seqTag('K', ++tagSeq), { zone: 'female' });

/** 钟房派钟、立即上钟，返回钟单 */
async function dispatch(item: string, technicianId: number, expectedTotal: number) {
  const g = await checkin();
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
    clientKey: randomUUID(),
    visitId: g.visitId,
    itemId: itemId[item],
    quantity: 1,
    technicianId,
    callType: 'designated',
    startNow: true,
    expectedTotal,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (r.body as ClockroomBoard).sessions.find((s) => s.visitId === g.visitId)!;
}

const extend = (sessionId: number, extendMode: 'single' | 'double', expectedTotal: number) =>
  api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessionId}/extend`, { clientKey: randomUUID(), quantity: 1, extendMode, expectedTotal });

const finish = async (sessionId: number) => expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessionId}/finish`, {})).status).toBe(200);

/** 这张钟单挂的明细（按先后） */
const linesOf = (sessionId: number) =>
  ctx.sql<{ name: string; tier: string | null; unitPrice: number; plannedMinutes: number | null; clockExtendMode: string | null }[]>`
    SELECT name, tier, unit_price, planned_minutes, clock_extend_mode FROM bill_lines WHERE session_id = ${sessionId} AND status = 'active' ORDER BY id`;

const grid = (sheet: XlsxSheet) => [...sheet.rows.entries()].sort(([a], [b]) => a - b).map(([, r]) => [...r.values()].sort((x, y) => x.col - y.col).map((c) => c.value));

beforeAll(async () => {
  ctx = await setup();
  Object.assign(spaceId, await importSpaces(ctx, { spaces: SPACES_CSV }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 30, width: 3, zone: 'female' })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);

  await addItem('标双钟足疗', 60, 'double', { professional: 30000, premium: 40000 });
  await addItem('标单钟芳疗', 90, 'single', { professional: 69900, premium: 79900 });
  await addItem('没标钟型SPA', 90, null, { professional: 59900, premium: 69900 });
  await addItem('只有资深价', 60, 'single', { premium: 50000 });
  await addItem('只有标准价双钟', 90, 'double', { standard: 19800 });

  const t1 = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: '21', name: '许清禾', gender: 'female', grade: 'professional', kind: 'SPA', allItems: true });
  const t2 = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: '22', name: '温以宁', gender: 'female', grade: 'premium', kind: 'SPA', allItems: true });
  proTech = (t1.body.technicians as { id: number; techNo: string }[]).find((t) => t.techNo === '21')!.id;
  seniorTech = (t2.body.technicians as { id: number; techNo: string }[]).find((t) => t.techNo === '22')!.id;
  for (const id of [proTech, seniorTech]) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${id}/state`, { action: 'sign_in' })).status).toBe(200);
  await allowAllRoomMatrix(ctx);
}, 90_000);

afterAll(async () => {
  await ctx?.close();
});

describe('单双钟按项目标的钟型', () => {
  it('标了双钟的 60 分钟项目可以加半个（专业价一半、半时长）；标了单钟的 90 分钟项目只能整个加；没标的按时长分界', async () => {
    // 标双钟、60 分钟（按时长会算单钟）：专业技师做专业档 ¥300，加单钟 = 半个项目 ¥150、30 分钟
    const a = await dispatch('标双钟足疗', proTech, 30000);
    const half = await extend(a.id, 'single', 15000);
    expect(half.status, JSON.stringify(half.body)).toBe(200);
    expect((half.body as ClockroomBoard).sessions.find((s) => s.id === a.id)!.minutes).toBe(90);
    expect((await linesOf(a.id)).at(-1)).toMatchObject({ tier: 'professional', unitPrice: 15000, plannedMinutes: 30, clockExtendMode: 'single' });
    expect((await linesOf(a.id)).at(-1)!.name).toContain('（加单钟）');
    // 再加一整个：¥300、60 分钟
    expect((await extend(a.id, 'double', 30000)).status).toBe(200);
    await finish(a.id);

    // 标单钟、90 分钟（按时长会算双钟）：资深技师做资深档 ¥799，只能整个加
    const b = await dispatch('标单钟芳疗', seniorTech, 79900);
    const bad = await extend(b.id, 'double', 79900);
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('EXTEND_MODE_SINGLE_ONLY');
    expect(bad.body.error.message).toContain('标了单钟');
    const whole = await extend(b.id, 'single', 79900);
    expect(whole.status, JSON.stringify(whole.body)).toBe(200);
    expect((whole.body as ClockroomBoard).sessions.find((s) => s.id === b.id)!.minutes).toBe(180);
    expect((await linesOf(b.id)).at(-1)).toMatchObject({ tier: 'premium', unitPrice: 79900, plannedMinutes: 90 });
    expect((await linesOf(b.id)).at(-1)!.name).not.toContain('（加单钟）');
    await finish(b.id);

    // 没标钟型、90 分钟 > 70：按时长算双钟，加单钟是专业价 ¥599 的一半 ¥299.50
    const c = await dispatch('没标钟型SPA', proTech, 59900);
    expect((await extend(c.id, 'single', 29950)).status).toBe(200);
    expect((await linesOf(c.id)).at(-1)).toMatchObject({ tier: 'professional', unitPrice: 29950, plannedMinutes: 45 });
    await finish(c.id);
  });
});

test('加钟跟客人原来的档位', async ({ step }) => {
  await step('房态中心加钟：只能加客人正在做的项目（另选项目拒绝）；按客人原来做的专业档计价，带资深档拒绝', async () => {
    // 价格不跟技师等级时，房态登记能选档：资深技师做专业档
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { tierByGrade: false })).status).toBe(200);
    const g = await checkin();
    const reg = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S401}/register`, {
      clientKey: randomUUID(),
      itemId: itemId['标双钟足疗'],
      tier: 'professional',
      quantity: 1,
      callType: 'designated',
      sellerNo: 'clerk',
      note: '',
      start: 'later',
      expectedTotal: 30000,
      tagCode: g.tagCode,
      technicianId: seniorTech,
    });
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);
    const roomNow = async () => ((await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms.find((r) => r.spaceId === spaceId.S401)!;
    const waiting = (await roomNow()).guests.find((x) => x.tagCode === g.tagCode)!.sessions[0]!;
    // 技师到房核对手牌后上钟
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${waiting.id}/arrive`, { tagCode: g.tagCode })).status).toBe(200);
    if ((await roomNow()).guests.find((x) => x.tagCode === g.tagCode)!.sessions[0]!.status !== 'serving') {
      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${waiting.id}/start`, {})).status).toBe(200);
    }
    const s = (await roomNow()).guests.find((x) => x.tagCode === g.tagCode)!.sessions[0]!;
    expect(s).toMatchObject({ status: 'serving', tier: 'professional', unitPrice: 30000 });

    const roomExtend = (body: Record<string, unknown>) =>
      api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S401}/extend`, { clientKey: randomUUID(), sessionId: s.id, quantity: 1, ...body });
    // 另选「没标钟型SPA」：加钟只能加正在做的「标双钟足疗」，做别的按加项目另挂
    const other = await roomExtend({ itemId: itemId['没标钟型SPA'], extendMode: 'single', expectedTotal: 29950 });
    expect(other.status).toBe(422);
    expect(other.body.error.code).toBe('EXTEND_SAME_ITEM_ONLY');
    expect(other.body.error.message).toContain('标双钟足疗');
    expect(other.body.error.message).toContain('加项目');
    // 原项目带资深档：客人做的是专业，不能按资深价加
    const locked = await roomExtend({ tier: 'premium', extendMode: 'double', expectedTotal: 40000 });
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe('EXTEND_TIER_LOCKED');
    // 都没挂上
    expect((await linesOf(s.id)).map((l) => [l.tier, l.unitPrice])).toEqual([['professional', 30000]]);
    // 升级前的页面带原项目、原档：照常加，半个 = 专业价 ¥300 的一半
    const same = await roomExtend({ itemId: itemId['标双钟足疗'], tier: 'professional', extendMode: 'single', expectedTotal: 15000 });
    expect(same.status, JSON.stringify(same.body)).toBe(200);
    expect((await linesOf(s.id)).at(-1)).toMatchObject({ tier: 'professional', unitPrice: 15000, plannedMinutes: 30, clockExtendMode: 'single' });
    // 不带项目、不带档：服务端按原项目、专业档，加整个 ¥300
    expect((await roomExtend({ extendMode: 'double', expectedTotal: 30000 })).status).toBe(200);
    expect((await linesOf(s.id)).map((l) => [l.tier, l.unitPrice, l.plannedMinutes])).toEqual([
      ['professional', 30000, null],
      ['professional', 15000, 30],
      ['professional', 30000, 60],
    ]);
    await finish(s.id);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { tierByGrade: true })).status).toBe(200);
  });
  await step('技师上钟以后升了资深：加钟照客人原来的专业档（原来会按新等级报 TECHNICIAN_TIER）', async () => {
    const a = await dispatch('标双钟足疗', proTech, 30000);
    const up = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/grades', { grade: 'premium', technicians: [{ id: proTech, from: 'professional' }] });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    const r = await extend(a.id, 'single', 15000);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await linesOf(a.id)).map((l) => [l.tier, l.unitPrice])).toEqual([
      ['professional', 30000],
      ['professional', 15000],
    ]);
    await finish(a.id);
  });
});

describe('商品库的加单钟编码', () => {
  it('双钟项目多出 -4 专业加单钟、-5 资深加单钟、只有标准价的 -6（半价）；单钟项目没有；导出的分档明细一样', async () => {
    expect((await api(ctx.app, ctx.owner, 'POST', `${LIB}/sync`, {})).status).toBe(200);
    const lib = (await api(ctx.app, ctx.owner, 'GET', LIB)).body as ProductLibrary;
    const byName = (name: string) => lib.products.find((p) => p.name === name)!;

    const a = byName('标双钟足疗');
    expect(a.skuCode).toMatch(/^AM\d{4}$/);
    expect(a.clock).toBe('double');
    expect(productCodeRows(a).map((r) => [r.code, r.label, r.cents])).toEqual([
      [`${a.skuCode}-2`, '专业', 30000],
      [`${a.skuCode}-3`, '资深', 40000],
      [`${a.skuCode}-4`, '专业加单钟（半个项目）', 15000],
      [`${a.skuCode}-5`, '资深加单钟（半个项目）', 20000],
    ]);
    const b = byName('标单钟芳疗');
    expect(b.clock).toBe('single');
    expect(productCodeRows(b).map((r) => r.code)).toEqual([`${b.skuCode}-2`, `${b.skuCode}-3`]);
    // 没标钟型的 90 分钟：按分界算双钟
    const c = byName('没标钟型SPA');
    expect(c.clock).toBe('double');
    expect(
      productCodeRows(c)
        .filter((r) => r.half)
        .map((r) => [r.code, r.cents]),
    ).toEqual([
      [`${c.skuCode}-4`, 29950],
      [`${c.skuCode}-5`, 34950],
    ]);

    // 只有「标准」价的双钟旧项目：-6 标准加单钟
    const d = byName('只有标准价双钟');
    expect(d.clock).toBe('double');
    expect(productCodeRows(d).map((r) => [r.code, r.label, r.cents])).toEqual([
      [d.skuCode, '标准', 19800],
      [`${d.skuCode}-6`, '标准加单钟（半个项目）', 9900],
    ]);

    const res = await ctx.app.inject({ method: 'GET', url: `${LIB}/export`, headers: { cookie: ctx.owner } });
    expect(res.statusCode).toBe(200);
    const tiers = grid(readXlsx(res.rawPayload).sheets.find((s) => s.name === '分档明细')!);
    expect(tiers.filter((r) => r[1] === a.skuCode).map((r) => [r[0], r[3], r[4]])).toEqual([
      [`${a.skuCode}-2`, '专业', '300'],
      [`${a.skuCode}-3`, '资深', '400'],
      [`${a.skuCode}-4`, '专业加单钟（半个项目）', '150'],
      [`${a.skuCode}-5`, '资深加单钟（半个项目）', '200'],
    ]);
    expect(tiers.filter((r) => r[1] === b.skuCode).map((r) => r[0])).toEqual([`${b.skuCode}-2`, `${b.skuCode}-3`]);
    expect(tiers.filter((r) => r[1] === d.skuCode).map((r) => [r[0], r[3], r[4]])).toEqual([
      [d.skuCode, '标准', '198'],
      [`${d.skuCode}-6`, '标准加单钟（半个项目）', '99'],
    ]);
  });
});
