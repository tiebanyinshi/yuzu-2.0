// 康美养生排队等房二级页面与 VIP 优先服务（店主 2026-12-19《康美养生 VIP 优先服务方案 V1.0》，迁移 1027–1028）集成测试：
//   1. 康美部员工（room.arrange + frontdesk.operate，无 technician.dispatch）可看排队看板、建排队、取消与手动优先保护；无权限账号 403；
//   2. 指定 targetCategoryId 且该房型仍有空房时服务端拒绝 409 ROOM_CATEGORY_AVAILABLE 并返回空房清单；满房后方可入队；
//   3. 排队等房自动留房严格按 2:1 实际插队（VIP1 → VIP2 → 甲 → VIP3；先来 VIP 不占名额）；
//   4. 20 分钟手动优先保护（排队等房 /protect 与安排项目候排 /await-protect）：未满 20 分钟 422 WAIT_TOO_SHORT，满 20 分钟保留原登记时间并排在后到 VIP 之前；
//   5. 补排技师（assignTechnician）原子推进 room_await/default 2:1 插队计数；
//   6. 留好的房又不空了（进维修）、客人放回排队：同一分钟里别的房空出来仍先留给他；普通客人用掉的名额恢复，不再被第 3 位后登记的优先客人越过；
//   7. 按小时收的足浴包房（房型种类 party、房间照样是技师房）能按房型排队、空出来照样留；轰趴房照旧不排（试营业前排查 2026-12-31，kroom-9）。
// 全部使用独立合成库与合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { test } from './steps';
import type { RoomCenterBoard } from '../src/shared/room-center';
import { waitBucketKey } from '../src/shared/vip-priority-queue';
import { sweepRoomWaits } from '../src/server/modules/room-waits';
import { api, login, setup, type TestContext } from './helpers';
import { checkinTag, seqTag, addItem } from './desk-kit';
import { roomKit, importSpaces } from './room-kit';

let ctx: TestContext;
let kangmeiToken = '';
let diningToken = '';
let spaItemId = 0;
let spaCategoryId = 0;
let footCategoryId = 0;
let tech1 = 0;
let tech2 = 0;
const { spaceId, board, room, act, roomRules } = roomKit(() => ctx);
let tagNo = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S401,SPA,1,合成SPA 401,,合成 S401,',
  'L3,S,S402,SPA,1,合成SPA 402,,合成 S402,',
  'L3,F,F411,足浴,1,合成足浴 411,,合成 F411,',
  'L3,P,P411,派对房,8,合成派对 411,,合成 P411,',
].join('\r\n');

const enter = () => checkinTag(ctx, seqTag('V', ++tagNo), { zone: 'female' });
const registerAwait = (code: string, tagCode: string, itemId: number, opts: { vip?: boolean } = {}) =>
  api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId[code]}/register`, {
    clientKey: randomUUID(),
    tagCode,
    itemId,
    tier: 'standard',
    quantity: 1,
    callType: 'rotation',
    awaitTech: true,
    sellerNo: 'clerk',
    note: '',
    start: 'later',
    expectedTotal: 19800,
    ...(opts.vip ? { vip: true } : {}),
  });
const vacateAndClean = async (code: string) => {
  const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/rooms/${spaceId[code]}/checkout-preview`)).body;
  expect((await act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true })).status).toBe(200);
  expect((await act(code, 'cleaned')).status).toBe(200);
  if ((await room(code)).status === 'inspect') expect((await act(code, 'inspected')).status).toBe(200);
};
const createStaff = async (username: string, position: string) => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: username, position, password: 'Password123!' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
  return login(ctx.app, username, 'Password123!');
};

beforeAll(async () => {
  ctx = await setup();
  Object.assign(spaceId, await importSpaces(ctx, { spaces: SPACES_CSV }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'V', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);
  const b = await board();
  spaCategoryId = Number(b.categories.find((c) => c.name === 'SPA 房')!.id);
  footCategoryId = Number(b.categories.find((c) => c.name === '足浴房')!.id);
  spaItemId = await addItem(ctx, {
    name: '合成精油SPA',
    category: '合成',
    technicianRequired: true,
    price: 29800,
    roomCategoryIds: [spaCategoryId],
  });
  // 打开技师功能并建两位技师上牌（验证开房候排补排技师的 2:1 计数）
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const [no, name] of [
    ['81', '合成技师81'],
    ['82', '合成技师82'],
  ] as const) {
    const t = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name, gender: 'female', grade: 'professional', allItems: true });
    expect(t.status).toBe(200);
  }
  const clock = (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as { technicians: { id: number; techNo: string }[] };
  tech1 = clock.technicians.find((t) => t.techNo === '81')!.id;
  tech2 = clock.technicians.find((t) => t.techNo === '82')!.id;
  for (const id of [tech1, tech2]) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${id}/state`, { action: 'sign_in' })).status).toBe(200);
  kangmeiToken = await createStaff('km_wait_staff', 'kangmei.staff');
  diningToken = await createStaff('dn_wait_staff', 'dining.staff');
});

afterAll(async () => ctx?.close());

describe('康美养生排队等房与 VIP 优先服务（迁移 1027–1028）', () => {
  test('权限校验与未满房拦截（ROOM_CATEGORY_AVAILABLE）', async ({ step }) => {
    const g = await enter();

    await step('无 room.arrange / technician.dispatch 的餐饮员工无法创建排队等房（403）', async () => {
      const r = await api(ctx.app, diningToken, 'POST', '/api/room-center/waits', {
        clientKey: randomUUID(),
        visitId: g.visitId,
        itemId: spaItemId,
        tier: null,
        targetCategoryId: spaCategoryId,
        vip: false,
      });
      expect(r.status).toBe(403);
    });

    await step('目标房型 SPA 房仍有空房（S401、S402）时，康美部员工登记排队被拒 409 ROOM_CATEGORY_AVAILABLE 并带回空房号', async () => {
      const r = await api(ctx.app, kangmeiToken, 'POST', '/api/room-center/waits', {
        clientKey: randomUUID(),
        visitId: g.visitId,
        itemId: spaItemId,
        tier: null,
        targetCategoryId: spaCategoryId,
        vip: true,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(409);
      expect(r.body.error.code).toBe('ROOM_CATEGORY_AVAILABLE');
      expect(r.body.error.message).toContain('不需要排队等房');
      expect(r.body.error.details.rooms.map((x: { code: string }) => x.code).sort()).toEqual(['S401', 'S402']);
    });

    await step('项目与目标房型不匹配（SPA 项目选足浴房）被拒 422 ROOM_NOT_FOR_ITEM', async () => {
      const r = await api(ctx.app, kangmeiToken, 'POST', '/api/room-center/waits', {
        clientKey: randomUUID(),
        visitId: g.visitId,
        itemId: spaItemId,
        tier: null,
        targetCategoryId: footCategoryId,
        vip: false,
      });
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('ROOM_NOT_FOR_ITEM');
    });

    await step('SPA 房两间全部占满后，康美部员工成功登记 VIP 排队并在看板可见', async () => {
      const h1 = await enter();
      const h2 = await enter();
      expect((await registerAwait('S401', h1.tagCode, spaItemId)).status).toBe(200);
      expect((await registerAwait('S402', h2.tagCode, spaItemId)).status).toBe(200);

      const r = await api<RoomCenterBoard>(ctx.app, kangmeiToken, 'POST', '/api/room-center/waits', {
        clientKey: randomUUID(),
        visitId: g.visitId,
        itemId: spaItemId,
        tier: null,
        targetCategoryId: spaCategoryId,
        vip: true,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.waits).toMatchObject([{ tagCode: g.tagCode, status: 'waiting', targetCategoryId: spaCategoryId, targetCategoryName: 'SPA 房', vip: true, priorityProtected: false }]);
      // 取消并清理两间房供下一段用例使用
      const wid = r.body.waits[0]!.id;
      expect((await api(ctx.app, kangmeiToken, 'POST', `/api/room-center/waits/${wid}/cancel`, {})).status).toBe(200);
      await vacateAndClean('S401');
      await vacateAndClean('S402');
    });
  });

  test('排队等房 2:1 实际插队与 20 分钟手动优先保护完整闭环', async ({ step }) => {
    const occ1 = await enter();
    const occ2 = await enter();
    expect((await registerAwait('S401', occ1.tagCode, spaItemId)).status).toBe(200);
    expect((await registerAwait('S402', occ2.tagCode, spaItemId)).status).toBe(200);

    const jia = await enter();
    const vip1 = await enter();
    const vip2 = await enter();
    const vip3 = await enter();
    const yi = await enter();

    const enqueue = async (visitId: number, vip: boolean) => {
      const r = await api<RoomCenterBoard>(ctx.app, kangmeiToken, 'POST', '/api/room-center/waits', {
        clientKey: randomUUID(),
        visitId,
        itemId: spaItemId,
        tier: null,
        targetCategoryId: spaCategoryId,
        vip,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.waits.find((w) => w.visitId === visitId)!;
    };

    let jiaW = await enqueue(jia.visitId, false);
    let vip1W = await enqueue(vip1.visitId, true);
    let vip2W = await enqueue(vip2.visitId, true);
    let vip3W = await enqueue(vip3.visitId, true);
    let yiW = await enqueue(yi.visitId, false);

    // 固定严格顺序的时间戳（甲 14:00, 乙 14:03, VIP1 14:05, VIP2 14:06, VIP3 14:08 — 相对当前时间倒推，乙满 27m、甲满 30m）
    await ctx.sql`UPDATE room_waits SET created_at = now() - interval '30 minutes' WHERE id = ${jiaW.id}`;
    await ctx.sql`UPDATE room_waits SET created_at = now() - interval '27 minutes' WHERE id = ${yiW.id}`;
    await ctx.sql`UPDATE room_waits SET created_at = now() - interval '15 minutes' WHERE id = ${vip1W.id}`;
    await ctx.sql`UPDATE room_waits SET created_at = now() - interval '14 minutes' WHERE id = ${vip2W.id}`;
    await ctx.sql`UPDATE room_waits SET created_at = now() - interval '12 minutes' WHERE id = ${vip3W.id}`;

    await step('未满 20 分钟的普通客人（临时入队）点优先保护被服务端拒 422 WAIT_TOO_SHORT', async () => {
      const fresh = await enter();
      const fw = await enqueue(fresh.visitId, false);
      const r = await api(ctx.app, kangmeiToken, 'POST', `/api/room-center/waits/${fw.id}/protect`, {});
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('WAIT_TOO_SHORT');
      expect((await api(ctx.app, kangmeiToken, 'POST', `/api/room-center/waits/${fw.id}/cancel`, {})).status).toBe(200);
    });

    await step('乙已满 27 分钟，手动加入优先保护后保留原登记时间，且排在更晚登记的 VIP1/2/3 前面', async () => {
      const beforeRows = await ctx.sql<{ createdAt: Date }[]>`SELECT created_at FROM room_waits WHERE id = ${yiW.id}`;
      const beforeCreated = beforeRows[0]!.createdAt;
      const r = await api<RoomCenterBoard>(ctx.app, kangmeiToken, 'POST', `/api/room-center/waits/${yiW.id}/protect`, {});
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const protectedRow = r.body.waits.find((w) => w.id === yiW.id)!;
      expect(protectedRow.priorityProtected).toBe(true);
      expect(new Date(protectedRow.createdAt).getTime()).toBe(new Date(beforeCreated).getTime());
    });

    await step('空出第 1 间房（S401）→ 优先留给原登记更早的优先保护客人乙（实际插队 1/2）', async () => {
      await vacateAndClean('S401');
      const b = await board();
      expect(b.waits.find((w) => w.id === yiW.id)).toMatchObject({ status: 'held', heldSpaceId: spaceId.S401 });
      expect(b.waitCutIns?.[waitBucketKey(spaCategoryId)]).toBe(1);
      // 乙进房使用 S401，结束排队
      expect((await registerAwait('S401', yi.tagCode, spaItemId)).status).toBe(200);
    });

    await step('空出第 2 间房（S402）→ 留给 VIP1（实际插队 2/2）', async () => {
      await vacateAndClean('S402');
      const b = await board();
      expect(b.waits.find((w) => w.id === vip1W.id)).toMatchObject({ status: 'held', heldSpaceId: spaceId.S402 });
      expect(b.waitCutIns?.[waitBucketKey(spaCategoryId)]).toBe(2);
      expect((await registerAwait('S402', vip1.tagCode, spaItemId)).status).toBe(200);
    });

    await step('空出第 3 间房（S401）→ 连续插队已满 2 位，必须轮到先登记的普通客人甲（名额清零为 0）', async () => {
      await vacateAndClean('S401');
      const b = await board();
      expect(b.waits.find((w) => w.id === jiaW.id)).toMatchObject({ status: 'held', heldSpaceId: spaceId.S401 });
      expect(b.waitCutIns?.[waitBucketKey(spaCategoryId)]).toBe(0);
      expect((await registerAwait('S401', jia.tagCode, spaItemId)).status).toBe(200);
    });

    await step('空出第 4 间房（S402）→ 轮到 VIP2（已无普通客人，单队连续安排不占名额，计数维持 0）', async () => {
      await vacateAndClean('S402');
      const b = await board();
      expect(b.waits.find((w) => w.id === vip2W.id)).toMatchObject({ status: 'held', heldSpaceId: spaceId.S402 });
      expect(b.waitCutIns?.[waitBucketKey(spaCategoryId)]).toBe(0);
      // 清理剩余排队与房间
      expect((await api(ctx.app, kangmeiToken, 'POST', `/api/room-center/waits/${vip2W.id}/cancel`, {})).status).toBe(200);
      expect((await api(ctx.app, kangmeiToken, 'POST', `/api/room-center/waits/${vip3W.id}/cancel`, {})).status).toBe(200);
      await vacateAndClean('S401');
    });
  });

  test('留好的房又不空了、放回排队：先后不变，用掉的插队名额恢复', async ({ step }) => {
    const queue = async (vip: boolean) => {
      const g = await enter();
      const r = await api<RoomCenterBoard>(ctx.app, kangmeiToken, 'POST', '/api/room-center/waits', {
        clientKey: randomUUID(),
        visitId: g.visitId,
        itemId: spaItemId,
        tier: null,
        targetCategoryId: spaCategoryId,
        vip,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return { ...g, id: r.body.waits.find((w) => w.visitId === g.visitId)!.id };
    };
    const occupy = async (code: string, tagCode: string) => expect((await registerAwait(code, tagCode, spaItemId)).status).toBe(200);
    const maintain = async (code: string) => expect((await act(code, 'maintenance', { reason: '合成：空调坏了', expectedAt: new Date(Date.now() + 3 * 3600_000).toISOString() })).status).toBe(200);
    const restore = async (code: string) => expect((await act(code, 'restore')).status).toBe(200);
    const everyMinute = () => sweepRoomWaits({ sql: ctx.sql, config: ctx.config });
    /** 排着写 waiting，留了房写房号 */
    const placeOf = async (...ws: { id: number }[]) => {
      const { waits } = await board();
      return ws.map(({ id }) => {
        const held = waits.find((w) => w.id === id)!.heldSpaceId;
        return held === null ? 'waiting' : Object.keys(spaceId).find((code) => spaceId[code] === held);
      });
    };
    const cutIns = async () => (await board()).waitCutIns?.[waitBucketKey(spaCategoryId)] ?? 0;
    const cancel = async (w: { id: number }) => expect((await api(ctx.app, kangmeiToken, 'POST', `/api/room-center/waits/${w.id}/cancel`, {})).status).toBe(200);

    await step('留给第 1 位的 S401 进了维修，每分钟的扫描还没跑 S402 就空出来：S402 留给第 1 位，不给第 2 位', async () => {
      await occupy('S401', (await enter()).tagCode);
      await occupy('S402', (await enter()).tagCode);
      const [first, second] = [await queue(false), await queue(false)];
      await vacateAndClean('S401');
      expect(await placeOf(first, second)).toEqual(['S401', 'waiting']);
      await maintain('S401');
      await vacateAndClean('S402');
      expect(await placeOf(first, second)).toEqual(['S402', 'waiting']);
      await cancel(second);
      await occupy('S402', first.tagCode);
      await restore('S401');
      await occupy('S401', (await enter()).tagCode);
    });

    await step('普通客人让过 2 位优先客人、轮到他的房进了维修：下一间空房给他，不再给第 3 位后登记的优先客人', async () => {
      const normal = await queue(false);
      const [v1, v2, v3] = [await queue(true), await queue(true), await queue(true)];
      await vacateAndClean('S401');
      await occupy('S401', v1.tagCode);
      await vacateAndClean('S402');
      await occupy('S402', v2.tagCode);
      expect(await cutIns()).toBe(2);
      await vacateAndClean('S401');
      expect([...(await placeOf(normal, v3)), await cutIns()]).toEqual(['S401', 'waiting', 0]);

      // 后台关着 VIP 队列时不算名额：放回也不恢复
      await roomRules({ vipQueue: { ...(await board()).vipQueue, enabled: false } });
      await maintain('S401');
      await everyMinute();
      expect([...(await placeOf(normal, v3)), await cutIns()]).toEqual(['waiting', 'waiting', 0]);
      await restore('S401');
      await everyMinute();
      expect(await placeOf(normal, v3)).toEqual(['S401', 'waiting']);
      await roomRules({ vipQueue: { ...(await board()).vipQueue, enabled: true } });

      await maintain('S401');
      await everyMinute();
      expect([...(await placeOf(normal, v3)), await cutIns()]).toEqual(['waiting', 'waiting', 2]);
      await vacateAndClean('S402');
      expect([...(await placeOf(normal, v3)), await cutIns()]).toEqual(['S402', 'waiting', 0]);

      await cancel(normal);
      await cancel(v3);
      await restore('S401');
    });
  });

  test('安排项目开房候排：20 分钟手动优先保护与补排技师 2:1 计数更新', async ({ step }) => {
    const normalGuest = await enter();
    const vipGuest = await enter();
    // 安排项目开房候排：普通客在 S401，VIP 客在 S402（走康美部 arrange-batch 也支持 vip）
    expect((await registerAwait('S401', normalGuest.tagCode, spaItemId, { vip: false })).status).toBe(200);
    const batchVip = await api<RoomCenterBoard>(ctx.app, kangmeiToken, 'POST', '/api/room-center/arrange-batch', {
      clientKey: randomUUID(),
      sellerNo: '',
      start: 'later',
      rows: [
        {
          tagCode: vipGuest.tagCode,
          spaceId: spaceId.S402,
          itemId: spaItemId,
          tier: 'standard',
          callType: 'rotation',
          awaitTech: true,
          overnight: false,
          vip: true,
          note: '',
          expectedTotal: 29800,
        },
      ],
    });
    expect(batchVip.status, JSON.stringify(batchVip.body)).toBe(200);

    const b0 = await board();
    const normalReg = b0.rooms.find((r) => r.code === 'S401')!.guests[0]!;
    const vipReg = b0.rooms.find((r) => r.code === 'S402')!.guests[0]!;
    expect(vipReg.vip).toBe(true);

    await step('普通客候排未满 20 分钟时点优先保护被拒 422 WAIT_TOO_SHORT', async () => {
      const r = await api(ctx.app, kangmeiToken, 'POST', `/api/room-center/rooms/${spaceId.S401}/await-protect`, {
        registrationId: normalReg.registrationId,
      });
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('WAIT_TOO_SHORT');
    });

    await step('普通客登记更早（25 分钟前）、VIP 登记更晚（10 分钟前）：先给 VIP 补排技师计 1 次实际插队', async () => {
      await ctx.sql.begin(async (tx) => {
        await tx`ALTER TABLE room_registrations DISABLE TRIGGER USER`;
        await tx`UPDATE room_registrations SET opened_at = now() - interval '25 minutes' WHERE id = ${normalReg.registrationId}`;
        await tx`UPDATE room_registrations SET opened_at = now() - interval '10 minutes' WHERE id = ${vipReg.registrationId}`;
        await tx`ALTER TABLE room_registrations ENABLE TRIGGER USER`;
      });

      const assignVip = await api<RoomCenterBoard>(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S402}/assign`, {
        clientKey: randomUUID(),
        registrationId: vipReg.registrationId,
        technicianId: tech1,
        callType: 'rotation',
        expectedTotal: 29800,
      });
      expect(assignVip.status, JSON.stringify(assignVip.body)).toBe(200);
      expect(assignVip.body.awaitCutInCount).toBe(1);
    });

    await step('普通客已等满 25 分钟，康美部手动加入优先保护成功且保留原 opened_at，随后补排技师将计数清零为 0', async () => {
      const beforeRows = await ctx.sql<{ openedAt: Date }[]>`SELECT opened_at FROM room_registrations WHERE id = ${normalReg.registrationId}`;
      const beforeOpened = beforeRows[0]!.openedAt;
      const prot = await api<RoomCenterBoard>(ctx.app, kangmeiToken, 'POST', `/api/room-center/rooms/${spaceId.S401}/await-protect`, {
        registrationId: normalReg.registrationId,
      });
      expect(prot.status, JSON.stringify(prot.body)).toBe(200);
      const updated = prot.body.rooms.find((r) => r.code === 'S401')!.guests[0]!;
      expect(updated.priorityProtected).toBe(true);
      expect(new Date(updated.since).getTime()).toBe(new Date(beforeOpened).getTime());

      const assignNorm = await api<RoomCenterBoard>(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S401}/assign`, {
        clientKey: randomUUID(),
        registrationId: normalReg.registrationId,
        technicianId: tech2,
        callType: 'rotation',
        expectedTotal: 29800,
      });
      expect(assignNorm.status, JSON.stringify(assignNorm.body)).toBe(200);
      // 剩余已无其他普通候排客人，插队名额重置为 0
      expect(assignNorm.body.awaitCutInCount).toBe(0);
    });
  });

  test('按小时收的足浴包房（房型种类 party）也能按房型排队等房，轰趴房照旧不排', async ({ step }) => {
    const footItem = await addItem(ctx, { name: '合成足部疗愈', category: '合成', technicianRequired: true, price: 19800, roomCategoryIds: [footCategoryId] });
    // 价格表给这一组定了按小时收，房型种类就是 party（room-price-table.ts 的 sourceOfMode）；房间的业态还是足浴，照样安排技师
    await ctx.sql`UPDATE room_categories SET source = 'party' WHERE id = ${footCategoryId}`;
    const partyCategoryId = Number((await board()).categories.find((c) => c.source === 'party' && c.id !== null && Number(c.id) !== footCategoryId)!.id);
    const queue = (visitId: number, targetCategoryId: number) =>
      api<RoomCenterBoard>(ctx.app, kangmeiToken, 'POST', '/api/room-center/waits', { clientKey: randomUUID(), visitId, itemId: footItem, tier: null, targetCategoryId, vip: false });
    const g = await enter();
    try {
      await step('还有空房：照别的房型一样说有空房、不用排', async () => {
        const r = await queue(g.visitId, footCategoryId);
        expect(r.status, JSON.stringify(r.body)).toBe(409);
        expect((r.body as unknown as { error: { code: string } }).error.code).toBe('ROOM_CATEGORY_AVAILABLE');
      });
      await step('满了：排得上；房间空出来、打扫好就留给这一位', async () => {
        const h = await enter();
        const reg = await registerAwait('F411', h.tagCode, footItem);
        expect(reg.status, JSON.stringify(reg.body)).toBe(200);
        const r = await queue(g.visitId, footCategoryId);
        expect(r.status, JSON.stringify(r.body)).toBe(200);
        expect(r.body.waits).toMatchObject([{ tagCode: g.tagCode, status: 'waiting', targetCategoryId: footCategoryId, targetCategoryName: '足浴房' }]);
        await vacateAndClean('F411');
        expect((await board()).waits).toMatchObject([{ tagCode: g.tagCode, status: 'held', heldSpaceId: spaceId.F411 }]);
      });
      await step('轰趴房不参加排队等房：照旧拒绝', async () => {
        const r = await queue((await enter()).visitId, partyCategoryId);
        expect(r.status, JSON.stringify(r.body)).toBe(422);
        expect((r.body as unknown as { error: { code: string } }).error.code).toBe('ROOM_NOT_SERVICE');
      });
    } finally {
      await ctx.sql`UPDATE room_categories SET source = 'service' WHERE id = ${footCategoryId}`;
    }
  });
});
