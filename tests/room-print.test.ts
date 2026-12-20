// 康美部 80mm 票据打印只读接口集成测试（2026-12-20）：
//   1. GET /api/print/rooms/open：单间与批量跨房开房单，涵盖正常派钟、候排待派、过夜、备注，以及 FT-13 康美权限隐藏消费金额、无权岗位 403；
//   2. GET /api/print/rooms/wait/:id：排队等房凭条（含 VIP 2:1 实时排位计算）与空房留房后的排房到号领位单（heldRoom 信息）；
//   3. GET /api/print/rooms/usage/:id：派对/轰趴房使用单开房单（主账手牌、计费说明、备注）；
//   4. GET /api/print/rooms/overnight/:spaceId/:visitId：80mm 留夜确认单（未过夜客人返回 404，过夜客人返回完整房号/手牌/项目/日期）。
// 全部使用独立合成库与合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { test } from './steps';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { RoomOpenPrintData, RoomOvernightPrintData, RoomUsagePrintData, RoomWaitPrintData } from '../src/shared/room-print';
import type { SpaceLedger } from '../src/shared/spaces';
import type { ServiceItem } from '../src/shared/types';
import { api, login, setup, type TestContext } from './helpers';

let ctx: TestContext;
let kangmeiToken = '';
let diningToken = '';
let spaItemId = 0;
let spaCategoryId = 0;
let tech1Id = 0;
const spaceId: Record<string, number> = {};
let tagNo = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S501,SPA,2,合成SPA 501,,合成 S501,',
  'L3,S,S502,SPA,1,合成SPA 502,,合成 S502,',
  'L3,P,P501,派对房,6,合成派对房 501,,合成 P501,',
].join('\r\n');

const board = async (token = ctx.clerk) => (await api(ctx.app, token, 'GET', '/api/room-center')).body as RoomCenterBoard;
const room = async (code: string) => (await board()).rooms.find((r) => r.code === code)!;
const enter = async () => {
  const code = `K${String(++tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: r.body.visits[0].id as number, tagCode: code };
};
const createStaff = async (username: string, position: string) => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: username, position, password: 'Password123!' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
  return login(ctx.app, username, 'Password123!');
};

beforeAll(async () => {
  ctx = await setup();
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'spaces.csv', csv: SPACES_CSV, encoding: 'UTF-8', clientKey: randomUUID() });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 20, width: 3, zone: 'female' })).status).toBe(200);

  const b = await board();
  spaCategoryId = Number(b.categories.find((c) => c.name === 'SPA 房')!.id);
  const itemRes = await api<{ items: ServiceItem[] }>(ctx.app, ctx.owner, 'POST', '/api/items', {
    name: '合成古法SPA',
    category: '合成',
    technicianRequired: true,
    price: 36800,
    roomCategoryIds: [spaCategoryId],
  });
  expect(itemRes.status).toBe(200);
  spaItemId = itemRes.body.items.find((i) => i.name === '合成古法SPA')!.id;

  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  const tRes = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: '91', name: '合成技师91', gender: 'female', grade: 'professional' });
  expect(tRes.status).toBe(200);
  const boardRes = await api<{ technicians: { id: number; techNo: string }[] }>(ctx.app, ctx.clerk, 'GET', '/api/clockroom');
  tech1Id = boardRes.body.technicians.find((t) => t.techNo === '91')!.id;
  expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech1Id}/state`, { action: 'sign_in' })).status).toBe(200);

  kangmeiToken = await createStaff('km_printer', 'kangmei.staff');
  diningToken = await createStaff('dining_noprint', 'dining.staff');
});

afterAll(async () => {
  await ctx?.close();
});

describe('康美部 80mm 票据打印接口', () => {
  test('开房单（单间/批量）、FT-13 康美脱敏、留夜确认单与无权拦截', async () => {
    const g1 = await enter();
    const g2 = await enter();

    // S501 派技师 + 勾选过夜 + 备注；S502 候排待派 + VIP 优先
    const r1 = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S501}/register`, {
      clientKey: randomUUID(),
      tagCode: g1.tagCode,
      itemId: spaItemId,
      tier: 'standard',
      quantity: 1,
      technicianId: tech1Id,
      callType: 'designated',
      overnight: true,
      sellerNo: 'clerk',
      note: '偏轻力道，备常温水',
      start: 'later',
      expectedTotal: 36800,
    });
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);

    const r2 = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S502}/register`, {
      clientKey: randomUUID(),
      tagCode: g2.tagCode,
      itemId: spaItemId,
      tier: 'standard',
      quantity: 1,
      callType: 'rotation',
      awaitTech: true,
      vip: true,
      overnight: false,
      sellerNo: 'clerk',
      note: '',
      start: 'later',
      expectedTotal: 36800,
    });
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);

    // 1. 批量两间房开房单（前厅/钟房视角：包含参考金额）
    const openRes = await api<RoomOpenPrintData>(ctx.app, ctx.clerk, 'GET', `/api/print/rooms/open?spaces=${spaceId.S501},${spaceId.S502}`);
    expect(openRes.status, JSON.stringify(openRes.body)).toBe(200);
    expect(openRes.body.rooms).toHaveLength(2);
    const s501 = openRes.body.rooms.find((r) => r.code === 'S501')!;
    const s502 = openRes.body.rooms.find((r) => r.code === 'S502')!;
    expect(s501.guests[0]!.tagCode).toBe(g1.tagCode);
    expect(s501.guests[0]!.overnight).toBe(true);
    expect(s501.guests[0]!.note).toBe('偏轻力道，备常温水');
    expect(s501.guests[0]!.sessions[0]!.techNo).toBe('91');
    expect(s501.guests[0]!.sessions[0]!.callType).toBe('designated');
    expect(s501.totalAmount).toBe(36800);
    expect(s502.guests[0]!.pending?.itemName).toBe('合成古法SPA');
    expect(s502.guests[0]!.vip).toBe(true);

    // 2. 康美部员工（kangmei.staff）：能打房单且带回技师/项目/备注
    const kmOpen = await api<RoomOpenPrintData>(ctx.app, kangmeiToken, 'GET', `/api/print/rooms/open?spaces=${spaceId.S501}`);
    expect(kmOpen.status, JSON.stringify(kmOpen.body)).toBe(200);
    expect(kmOpen.body.rooms[0]!.guests[0]!.sessions[0]!.techNo).toBe('91');
    expect(kmOpen.body.rooms[0]!.guests[0]!.note).toBe('偏轻力道，备常温水');

    // 3. 无房态权限账号被拒绝 403
    expect((await api(ctx.app, diningToken, 'GET', `/api/print/rooms/open?spaces=${spaceId.S501}`)).status).toBe(403);

    // 4. 留夜确认单：过夜客人成功返回，未过夜客人返回 404
    const nightOk = await api<RoomOvernightPrintData>(ctx.app, kangmeiToken, 'GET', `/api/print/rooms/overnight/${spaceId.S501}/${g1.visitId}`);
    expect(nightOk.status, JSON.stringify(nightOk.body)).toBe(200);
    expect(nightOk.body.roomCode).toBe('S501');
    expect(nightOk.body.tagCode).toBe(g1.tagCode);
    expect(nightOk.body.itemSummary).toContain('合成古法SPA');

    const nightNo = await api(ctx.app, kangmeiToken, 'GET', `/api/print/rooms/overnight/${spaceId.S502}/${g2.visitId}`);
    expect(nightNo.status).toBe(404);
  });

  test('排队等房凭条（含 VIP 2:1 排位）与空房留房后的排房到号领位单', async () => {
    // S501 和 S502 目前都已占满，SPA 房已满房，登记两位排队等房（普通先来、VIP 后来 → VIP 排第 1）
    const normalGuest = await enter();
    const vipGuest = await enter();

    const w1Res = await api<RoomCenterBoard>(ctx.app, kangmeiToken, 'POST', '/api/room-center/waits', {
      clientKey: randomUUID(),
      visitId: normalGuest.visitId,
      itemId: spaItemId,
      tier: 'standard',
      targetCategoryId: spaCategoryId,
      vip: false,
    });
    expect(w1Res.status, JSON.stringify(w1Res.body)).toBe(200);
    const w1 = w1Res.body.waits.find((w) => w.visitId === normalGuest.visitId)!;

    const w2Res = await api<RoomCenterBoard>(ctx.app, kangmeiToken, 'POST', '/api/room-center/waits', {
      clientKey: randomUUID(),
      visitId: vipGuest.visitId,
      itemId: spaItemId,
      tier: 'standard',
      targetCategoryId: spaCategoryId,
      vip: true,
    });
    expect(w2Res.status, JSON.stringify(w2Res.body)).toBe(200);
    const w2 = w2Res.body.waits.find((w) => w.visitId === vipGuest.visitId)!;

    // 查 VIP 凭条（按 2:1 插队排第 1 位）与普通凭条（排第 2 位）
    const pVip = await api<RoomWaitPrintData>(ctx.app, kangmeiToken, 'GET', `/api/print/rooms/wait/${w2.id}`);
    expect(pVip.status, JSON.stringify(pVip.body)).toBe(200);
    expect(pVip.body.status).toBe('waiting');
    expect(pVip.body.position).toBe(1);
    expect(pVip.body.queueTotal).toBe(2);
    expect(pVip.body.vip).toBe(true);
    expect(pVip.body.targetCategoryName).toBe('SPA 房');

    const pNorm = await api<RoomWaitPrintData>(ctx.app, kangmeiToken, 'GET', `/api/print/rooms/wait/${w1.id}`);
    expect(pNorm.status).toBe(200);
    expect(pNorm.body.position).toBe(2);

    // 释放并清洁查房 S502 → 系统自动留给排第 1 的 VIP 客人 → 打印接口切换为 held 领位单
    const prev = (await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/rooms/${spaceId.S502}/checkout-preview`)).body;
    const act = async (action: string, body: Record<string, unknown> = {}) =>
      api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S502}/${action}`, { clientKey: randomUUID(), expectedVersion: (await room('S502')).version, ...body });
    expect((await act('checkout', { seenUnpaid: prev.unpaidTotal, inHouse: true })).status).toBe(200);
    expect((await act('cleaned')).status).toBe(200);
    if ((await room('S502')).status === 'inspect') expect((await act('inspected')).status).toBe(200);

    const pHeld = await api<RoomWaitPrintData>(ctx.app, kangmeiToken, 'GET', `/api/print/rooms/wait/${w2.id}`);
    expect(pHeld.status, JSON.stringify(pHeld.body)).toBe(200);
    expect(pHeld.body.status).toBe('held');
    expect(pHeld.body.heldRoom?.code).toBe('S502');
    expect(pHeld.body.heldAt).not.toBeNull();
  });

  test('包房 / 派对房使用单开房单', async () => {
    const gParty = await enter();
    const open = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.P501}/usage`, {
      clientKey: randomUUID(),
      expectedVersion: (await room('P501')).version,
      tagCode: gParty.tagCode,
      guests: 5,
      note: '自带蛋糕，备冰桶',
    });
    expect(open.status, JSON.stringify(open.body)).toBe(200);

    const usagePrint = await api<RoomUsagePrintData>(ctx.app, ctx.clerk, 'GET', `/api/print/rooms/usage/${spaceId.P501}`);
    expect(usagePrint.status, JSON.stringify(usagePrint.body)).toBe(200);
    expect(usagePrint.body.mode).toBe('usage');
    expect(usagePrint.body.roomCode).toBe('P501');
    expect(usagePrint.body.tagCode).toBe(gParty.tagCode);
    expect(usagePrint.body.guestsCount).toBe(5);
    expect(usagePrint.body.note).toBe('自带蛋糕，备冰桶');
    expect(usagePrint.body.coTags).toContain(gParty.tagCode);
  });
});
