// 店主 2026-12-19（docs/CRM_ROOM_FLOW.md 第 73 节，RF139–RF140）：
//   · POST /api/room-center/rooms/:id/add-item 新增 mode（'add' | 'arrange'）：
//     - mode = 'add'（加项目）：要求这位客人在这间房已有进行中的钟单（waiting / serving），只休息、只开房、全已下钟未退房一律拒绝（409 NO_ACTIVE_SESSION）；
//     - mode = 'arrange'（安排项目）：给已开房但无进行中项目的客人（只休息、原项目已下钟未退房）安排项目，房间历史记「安排项目」而非「加项目」；
//     - 候排中无论 mode='add' 还是 mode='arrange' 均拒绝（409 AWAITING_TECH）；
//     - 不带 mode 保持向后兼容与幂等重提。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomCenterBoard, RoomHistory } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let foot = 0;
let ear = 0;
const tech: Record<string, number> = {};
const spaceId: Record<string, number> = {};
let tagNo = 0;

const SPACES_CSV = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', 'L2,H,H731,休息大厅,1,合成床位731,,合成 H731,', 'L3,S,S731,按摩,2,合成按摩房731,,合成 S731,'].join('\r\n');

const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard;
const room = async (code: string) => (await board()).rooms.find((r) => r.code === code)!;
const on = (code: string, action: string) => `/api/room-center/rooms/${spaceId[code]}/${action}`;
const errCode = (r: { body: unknown }) => (r.body as { error?: { code?: string } }).error?.code;
const enter = async () => {
  tagNo += 1;
  const tagCode = `G${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: (r.body.visits as { id: number }[])[0]!.id, tagCode };
};

beforeAll(async () => {
  ctx = await setup();
  await pinBusinessDayAwayFromNow(ctx);
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', {
    kind: 'spaces',
    fileName: 'room-item-gate.csv',
    csv: SPACES_CSV,
    encoding: 'UTF-8',
    clientKey: randomUUID(),
  });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'G', from: 1, to: 20, width: 3, zone: 'female' })).status).toBe(200);
  const f = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '合成足浴73', category: '足浴', durationMinutes: 60, technicianRequired: true, price: 19800 });
  const e = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '合成采耳73', category: '采耳', durationMinutes: 40, technicianRequired: true, price: 12800 });
  foot = f.body.items.find((i: { name: string }) => i.name === '合成足浴73').id;
  ear = e.body.items.find((i: { name: string }) => i.name === '合成采耳73').id;
  for (const [no, name] of [
    ['71', '合成七一'],
    ['72', '合成七二'],
  ]) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name, gender: 'female', grade: 'professional' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    tech[no!] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const no of Object.keys(tech)) {
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
  }
  const rc = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...rc, tagCheck: false })).status).toBe(200);
});

afterAll(async () => {
  await ctx.close();
});

test('加项目（mode=add）严格要求房内已有进行中项目；无进行中项目走安排项目（mode=arrange）并记录安排项目历史', async ({ step }) => {
  const g = await enter();

  await step('休息床位只休息（无项目）：mode=add 被 409 NO_ACTIVE_SESSION 拦截；mode=arrange 成功且历史记为「安排项目」', async () => {
    expect((await api(ctx.app, ctx.clerk, 'POST', on('H731', 'rest'), { clientKey: randomUUID(), tagCode: g.tagCode })).status).toBe(200);
    const bad = await api(ctx.app, ctx.clerk, 'POST', on('H731', 'add-item'), {
      clientKey: randomUUID(),
      visitId: g.visitId,
      itemId: foot,
      tier: 'standard',
      technicianId: tech['71'],
      callType: 'designated',
      start: 'now',
      expectedTotal: 19800,
      mode: 'add',
    });
    expect([bad.status, errCode(bad)]).toEqual([409, 'NO_ACTIVE_SESSION']);

    const arrKey = randomUUID();
    const ok = await api(ctx.app, ctx.clerk, 'POST', on('H731', 'add-item'), {
      clientKey: arrKey,
      visitId: g.visitId,
      itemId: foot,
      tier: 'standard',
      technicianId: tech['71'],
      callType: 'designated',
      start: 'now',
      expectedTotal: 19800,
      mode: 'arrange',
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    // 幂等重提同样返回 200
    expect(
      (
        await api(ctx.app, ctx.clerk, 'POST', on('H731', 'add-item'), {
          clientKey: arrKey,
          visitId: g.visitId,
          itemId: foot,
          tier: 'standard',
          technicianId: tech['71'],
          callType: 'designated',
          start: 'now',
          expectedTotal: 19800,
          mode: 'arrange',
        })
      ).status,
    ).toBe(200);
    const hist = (await api(ctx.app, ctx.clerk, 'GET', on('H731', 'history'))).body as RoomHistory;
    expect(hist.rows.some((r) => r.kind === 'add_item' && r.text.includes('安排项目 合成足浴73'))).toBe(true);
  });

  await step('已有进行中项目时：mode=add 加项目成功，历史记为「加项目」', async () => {
    const added = await api(ctx.app, ctx.clerk, 'POST', on('H731', 'add-item'), {
      clientKey: randomUUID(),
      visitId: g.visitId,
      itemId: ear,
      tier: 'standard',
      technicianId: tech['72'],
      callType: 'designated',
      start: 'now',
      expectedTotal: 12800,
      mode: 'add',
    });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const hist = (await api(ctx.app, ctx.clerk, 'GET', on('H731', 'history'))).body as RoomHistory;
    expect(hist.rows.some((r) => r.kind === 'add_item' && r.text.includes('加项目 合成采耳73'))).toBe(true);
  });

  await step('全部下钟未退房时：mode=add 再被 409 NO_ACTIVE_SESSION 拦截；mode=arrange 成功安排下一项', async () => {
    for (const s of (await room('H731')).guests[0]!.sessions) {
      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/finish`)).status).toBe(200);
    }
    const blocked = await api(ctx.app, ctx.clerk, 'POST', on('H731', 'add-item'), {
      clientKey: randomUUID(),
      visitId: g.visitId,
      itemId: ear,
      tier: 'standard',
      technicianId: tech['71'],
      callType: 'designated',
      start: 'now',
      expectedTotal: 12800,
      mode: 'add',
    });
    expect([blocked.status, errCode(blocked)]).toEqual([409, 'NO_ACTIVE_SESSION']);

    const arrangedAgain = await api(ctx.app, ctx.clerk, 'POST', on('H731', 'add-item'), {
      clientKey: randomUUID(),
      visitId: g.visitId,
      itemId: ear,
      tier: 'standard',
      technicianId: tech['71'],
      callType: 'designated',
      start: 'now',
      expectedTotal: 12800,
      mode: 'arrange',
    });
    expect(arrangedAgain.status, JSON.stringify(arrangedAgain.body)).toBe(200);
    const hist = (await api(ctx.app, ctx.clerk, 'GET', on('H731', 'history'))).body as RoomHistory;
    expect(hist.rows.some((r) => r.kind === 'add_item' && r.text.includes('安排项目 合成采耳73'))).toBe(true);
  });

  await step('候排未排技师（awaitTech）时：mode=arrange 与 mode=add 均被 409 AWAITING_TECH 拦截', async () => {
    const g2 = await enter();
    const reg = await api(ctx.app, ctx.clerk, 'POST', on('S731', 'register'), {
      clientKey: randomUUID(),
      tagCode: g2.tagCode,
      itemId: foot,
      tier: 'standard',
      quantity: 1,
      callType: 'rotation',
      awaitTech: true,
      start: 'later',
      expectedTotal: 19800,
    });
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);
    for (const mode of ['arrange', 'add'] as const) {
      const r = await api(ctx.app, ctx.clerk, 'POST', on('S731', 'add-item'), {
        clientKey: randomUUID(),
        visitId: g2.visitId,
        itemId: ear,
        tier: 'standard',
        technicianId: tech['72'],
        callType: 'designated',
        start: 'later',
        expectedTotal: 12800,
        mode,
      });
      expect([r.status, errCode(r)], mode).toEqual([409, 'AWAITING_TECH']);
    }
  });
});
