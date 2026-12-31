// 店主 2026-12-19 康美部权限与房间点单规则端到端集成测试（docs/CRM_ROOM_FLOW.md 第 74 节，迁移 1033）：
//   1. 康美部员工（kangmei.staff）与康美部负责人（kangmei.lead）不再持有前台查看/挂账/更正权限，
//      所有通用前台接口、通用钟房退钟与餐厅开台均返回 403；
//   2. 康美部在房态作用域内支持退项目、补单、切换过夜及补传/查看留夜确认单照片，严防越权跨房与超期；
//   3. 去掉前台权限后，康美核心流程（项目安排、排队等房、安排休息、房内挂零售/杂项、虫洞、房态记录、刷卡查手牌、
//      房内消费明细/预结单、挂账幂等查回/作废、包房终端响应呼叫）全部畅通，且房内消费明细严防跨房越权；
//   4. 康美部支持餐厅/水吧/果吧点单与退菜；房间默认点单开关仅开放足浴房、客房与轰趴房（按摩/SPA/休息大厅默认关闭，
//      房态点单与点单页送房均拦截 409 ROOM_ORDER_CLOSED，后台房型/单间覆盖优先）。
// 全部使用合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { test } from './steps';
import type { DiningGuest } from '../src/shared/dining';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import { api, login, mapItems, PASSWORD, setup, type TestContext } from './helpers';
import { allowAllRoomMatrix, roomKit, importSpaces } from './room-kit';
import { addItem, addTechnician } from './desk-kit';

let ctx: TestContext;
let kmStaff = '';
let kmLead = '';
let tagNo = 0;
let massageId = 0;
let goodsId = 0;
let nonDiningId = 0;
const dish: Record<string, number> = {};
const dishPrice: Record<string, number> = { 宫保鸡丁: 4800, 柠檬茶: 1800, 果盘: 3800 };
const tech: Record<string, number> = {};
const { spaceId, on, roomRules: rules } = roomKit(() => ctx);
const hotelRoomId: Record<string, number> = {};
let cardUidCounter = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,F,F801,足浴,2,合成足浴八零一,,合成 F801,',
  'L3,S,S801,SPA,2,合成SPA 八零一,,合成 S801,',
  'L3,S,S802,SPA,2,合成SPA 八零二,,合成 S802,',
  'L3,M,M801,按摩,2,合成按摩八零一,,合成 M801,',
  'L3,H,H802,休息大厅,1,合成床位八零二,,合成 H802,',
  'L3,W,W801,虫洞,1,合成虫洞八零一,,合成 W801,',
  'L3,P,P801,轰趴房,8,合成轰趴八零一,,合成 P801,',
].join('\r\n');

const PNG_1X1_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

const enter = async (withCard = false) => {
  tagNo += 1;
  const tagCode = `M${String(tagNo).padStart(3, '0')}`;
  let cardUid: string | null = null;
  if (withCard) {
    cardUidCounter += 1;
    cardUid = `04KM800000${String(cardUidCounter).padStart(4, '0')}`;
    await ctx.sql`UPDATE hand_tags SET card_uid = ${cardUid} WHERE code = ${tagCode}`;
  }
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: (r.body.visits as { id: number }[])[0]!.id, tagCode, cardUid };
};

const board = async (cookie = kmStaff) => (await api(ctx.app, cookie, 'GET', '/api/room-center')).body as RoomCenterBoard;
const roomOf = async (code: string, cookie = kmStaff) => (await board(cookie)).rooms.find((r) => r.code === code)!;

beforeAll(async () => {
  ctx = await setup();
  Object.assign(spaceId, await importSpaces(ctx, { spaces: SPACES_CSV }));
  // 确认默认房型存在，并为 W801 建虫洞房型；将虫洞清洁时段置空避免受当前时钟影响
  const catsBefore = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body as { categories: { id: number; name: string; businessTypes: string[] }[] };
  if (catsBefore.categories.length === 0) expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/room-categories/defaults')).status).toBe(200);
  const cats = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body as { categories: { id: number; name: string; businessTypes: string[] }[] };
  const wormCat = await api(ctx.app, ctx.owner, 'POST', '/api/admin/room-categories', {
    name: '合成虫洞位',
    source: 'hall',
    businessTypes: ['虫洞'],
    department: 'kangmei',
  });
  expect(wormCat.status, JSON.stringify(wormCat.body)).toBe(200);
  const curRules = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
  await rules({
    tagCheck: false,
    wormhole: { ...curRules.wormhole, businessTypes: ['虫洞'], cleanWindows: [], feeItemId: null },
  });

  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'M', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);

  // 服务项目、零售杂项、非餐饮项目
  massageId = await addItem(ctx, { name: '合成全身康疗', category: '康疗', durationMinutes: 90, technicianRequired: true, price: 29800 });
  goodsId = await addItem(ctx, { name: '合成一次性内裤', category: '杂项', price: 1500 });
  nonDiningId = await addItem(ctx, { name: '合成搓澡', category: '洗浴', price: 6800 });

  // 餐饮档口与三出品口菜品
  const stMap: Record<string, number> = {};
  for (const name of ['热菜', '水吧', '果吧']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name });
    stMap[name] = r.body.stations.find((s: { name: string }) => s.name === name).id;
  }
  for (const [name, category, st] of [
    ['宫保鸡丁', '热菜', '热菜'],
    ['柠檬茶', '饮品', '水吧'],
    ['果盘', '水果', '果吧'],
  ] as const) {
    dish[name] = await addItem(ctx, { name, category, price: dishPrice[name] });
    await mapItems(ctx, [{ id: dish[name]!, stationId: stMap[st] }]);
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, firstCupFree: false })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: '餐1', area: '散桌', seats: 4 })).status).toBe(200);

  // 客房
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/rooms/rules', { enabled: true, checkoutMinute: 720, lateFullMinute: 1080, hourlyGraceMinutes: 15, defaultDeposit: 0 })).status).toBe(200);
  const rt = await api(ctx.app, ctx.owner, 'POST', '/api/admin/rooms/types', { name: '合成大床房', kind: 'daily', price: 39900 });
  const typeId = rt.body.types.find((x: { name: string }) => x.name === '合成大床房').id;
  const rm = await api(ctx.app, ctx.owner, 'POST', '/api/admin/rooms/rooms', { roomNo: 'H801', floor: '8', roomTypeId: typeId });
  hotelRoomId.H801 = rm.body.rooms.find((x: { roomNo: string }) => x.roomNo === 'H801').id;
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/rooms/${hotelRoomId.H801}/housekeeping`, { status: 'clean' })).status).toBe(200);

  // 技师并签到
  for (const no of ['81', '82', '83', '84']) {
    tech[no] = await addTechnician(ctx, { techNo: no, name: `合成技师${no}`, gender: 'female', grade: 'professional' });
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const id of Object.values(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${id}/state`, { action: 'sign_in' })).status).toBe(200);

  // 康美部员工与康美部负责人（完全走默认岗位建议权限）
  for (const [username, displayName, position] of [
    ['km_staff_1033', '合成康美员工', 'kangmei.staff'],
    ['km_lead_1033', '合成康美负责人', 'kangmei.lead'],
  ] as const) {
    const created = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName, position, password: PASSWORD });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
  }
  kmStaff = await login(ctx.app, 'km_staff_1033');
  kmLead = await login(ctx.app, 'km_lead_1033');
  expect(cats.categories.length).toBeGreaterThan(0);
  await allowAllRoomMatrix(ctx);
});

afterAll(async () => ctx.close());

describe('康美部权限与房间点单规则（迁移 1033）', () => {
  test('需求 2：禁止前台与挂账权限（康美员工与康美负责人均被严格隔离）', async ({ step }) => {
    await step('康美员工与负责人的会话权限不含前台查看/挂账/更正，含餐厅点单与退菜', async () => {
      for (const [label, cookie] of [
        ['kangmei.staff', kmStaff],
        ['kangmei.lead', kmLead],
      ] as const) {
        const me = (await api(ctx.app, cookie, 'GET', '/api/auth/me')).body as { permissions: string[] };
        expect(me.permissions, label).toEqual(
          expect.arrayContaining([
            'room.arrange',
            'room.dispatch',
            'room.session',
            'dining.order',
            'dining.orderRestaurant',
            'dining.voidRestaurant',
            'dining.orderWater',
            'dining.voidWater',
            'dining.orderFruit',
            'dining.voidFruit',
          ]),
        );
        expect(me.permissions, label).not.toContain('frontdesk.read');
        expect(me.permissions, label).not.toContain('frontdesk.operate');
        expect(me.permissions, label).not.toContain('frontdesk.correct');
        expect(me.permissions, label).not.toContain('technician.dispatch');
      }
    });

    await step('通用前台、发卡挂账、通用钟房与餐厅开台接口对康美员工与负责人全部返回 403', async () => {
      const g = await enter();
      const [table] = await ctx.sql<{ id: number }[]>`SELECT id FROM dining_tables ORDER BY id LIMIT 1`;
      for (const [label, cookie] of [
        ['kangmei.staff', kmStaff],
        ['kangmei.lead', kmLead],
      ] as const) {
        expect((await api(ctx.app, cookie, 'GET', '/api/frontdesk/board')).status, `${label} board`).toBe(403);
        expect((await api(ctx.app, cookie, 'GET', `/api/frontdesk/visits/${g.visitId}`)).status, `${label} visit`).toBe(403);
        expect((await api(ctx.app, cookie, 'GET', '/api/frontdesk/tags')).status, `${label} tags`).toBe(403);
        expect((await api(ctx.app, cookie, 'GET', '/api/frontdesk/tags/by-card?uid=0400')).status, `${label} by-card`).toBe(403);
        expect((await api(ctx.app, cookie, 'GET', `/api/frontdesk/checkout-preview?ids=${g.visitId}`)).status, `${label} preview`).toBe(403);
        expect((await api(ctx.app, cookie, 'GET', `/api/frontdesk/ops/${randomUUID()}?type=bill_post`)).status, `${label} ops`).toBe(403);
        expect((await api(ctx.app, cookie, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'M059', zone: 'female' }] })).status, `${label} checkins`).toBe(403);
        expect(
          (await api(ctx.app, cookie, 'POST', `/api/frontdesk/visits/${g.visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId: goodsId, quantity: 1 }], expectedTotal: 1500 })).status,
          `${label} charges`,
        ).toBe(403);
        expect((await api(ctx.app, cookie, 'POST', `/api/frontdesk/visits/${g.visitId}/swap`, { clientKey: randomUUID(), newTagCode: 'M058' })).status, `${label} swap`).toBe(403);
        expect((await api(ctx.app, cookie, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: table!.id, guests: 2 })).status, `${label} table-open`).toBe(403);
      }
    });
  });

  test('需求 1：康美部在房态作用域内支持退项目、补单、切换过夜及留夜确认单', async ({ step }) => {
    await step('房内退项目：本人待上钟免原因可退、本人已上钟限时内填原因可退；跨房拒绝、别人挂的拒绝、通用钟房退钟 403', async () => {
      const [g1, g2] = [await enter(), await enter()];
      // 康美部通过项目安排开房排钟（无 frontdesk.operate）
      const arr = await api(ctx.app, kmStaff, 'POST', '/api/room-center/arrange-batch', {
        clientKey: randomUUID(),
        sellerNo: 'km_staff_1033',
        start: 'later',
        rows: [
          { tagCode: g1.tagCode, spaceId: spaceId.S801, itemId: massageId, technicianId: tech['81'], callType: 'designated', expectedTotal: 29800 },
          { tagCode: g2.tagCode, spaceId: spaceId.S801, itemId: massageId, technicianId: tech['82'], callType: 'designated', expectedTotal: 29800 },
        ],
      });
      expect(arr.status, JSON.stringify(arr.body)).toBe(200);
      const s801 = await roomOf('S801');
      const s1 = s801.guests.find((g) => g.visitId === g1.visitId)!.sessions[0]!;
      const s2 = s801.guests.find((g) => g.visitId === g2.visitId)!.sessions[0]!;

      // 通用钟房退钟入口依旧 403
      expect((await api(ctx.app, kmStaff, 'POST', `/api/clockroom/sessions/${s1.id}/void`, { reason: '测试' })).status).toBe(403);
      // 跨房（传 S802 退 S801 的钟单）明确拒绝 SESSION_NOT_IN_ROOM
      const wrongRoom = await api(ctx.app, kmStaff, 'POST', on('S802', `sessions/${s1.id}/void`), {});
      expect(wrongRoom.status).toBe(409);
      expect(wrongRoom.body.error.code).toBe('SESSION_NOT_IN_ROOM');

      // 待上钟本人可不写原因直接退，返回精简房态看板（不泄露全店钟房 technicians）
      const voidWait = await api(ctx.app, kmStaff, 'POST', on('S801', `sessions/${s1.id}/void`), {});
      expect(voidWait.status, JSON.stringify(voidWait.body)).toBe(200);
      expect(voidWait.body).not.toHaveProperty('technicians');
      expect((voidWait.body as RoomCenterBoard).statusOnly).toBe(true);

      // 第二位先上钟：已上钟不写原因拒绝（422），写原因可退（200）
      expect((await api(ctx.app, kmStaff, 'POST', on('S801', `sessions/${s2.id}/start`), {})).status).toBe(200);
      expect((await api(ctx.app, kmStaff, 'POST', on('S801', `sessions/${s2.id}/void`), {})).status).toBe(422);
      // 另一位员工（kmLead，不是下单人且无 frontdesk.correct）不能直接退别人已上钟的项目
      const otherVoid = await api(ctx.app, kmLead, 'POST', on('S801', `sessions/${s2.id}/void`), { reason: '客人取消' });
      expect(otherVoid.status).toBe(403);
      // 下单人本人在时限内填原因成功退项目
      const voidServe = await api(ctx.app, kmStaff, 'POST', on('S801', `sessions/${s2.id}/void`), { reason: '客人临时改主意' });
      expect(voidServe.status, JSON.stringify(voidServe.body)).toBe(200);

      // 收尾退房清洁
      const r0 = await roomOf('S801');
      expect((await api(ctx.app, kmStaff, 'POST', on('S801', 'checkout'), { clientKey: randomUUID(), expectedVersion: r0.version, seenUnpaid: 0, inHouse: true, seenRoomFee: null })).status).toBe(200);
      const r1 = await roomOf('S801');
      expect((await api(ctx.app, kmStaff, 'POST', on('S801', 'cleaned'), { clientKey: randomUUID(), expectedVersion: r1.version })).status).toBe(200);
      const r2 = await roomOf('S801');
      if (r2.status === 'inspect') expect((await api(ctx.app, kmStaff, 'POST', on('S801', 'inspected'), { clientKey: randomUUID(), expectedVersion: r2.version })).status).toBe(200);
    });

    await step('房态补单：康美员工与负责人可在 48 小时内补录并支持幂等重放，超期/未来时间拒绝，移除 room.session 后 403', async () => {
      // 用店主按 2 小时前补录接待开牌，再由康美部补录 45 分钟前的房态项目单
      tagNo += 1;
      const bfTag = `M${String(tagNo).padStart(3, '0')}`;
      const checkedInAt = new Date(Date.now() - 2 * 3600_000).toISOString();
      const ci = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/checkins', {
        clientKey: randomUUID(),
        guests: [{ tagCode: bfTag, zone: 'female' }],
        backfill: { at: checkedInAt, slipNo: 'BD-TEST-IN' },
      });
      expect(ci.status, JSON.stringify(ci.body)).toBe(201);
      const g = { visitId: (ci.body.visits as { id: number }[])[0]!.id, tagCode: bfTag };
      const startedAt = new Date(Date.now() - 45 * 60_000).toISOString();
      const key = randomUUID();
      const payload = {
        clientKey: key,
        tagCode: g.tagCode,
        itemId: massageId,
        tier: 'standard',
        quantity: 1,
        callType: 'designated',
        technicianId: tech['81'],
        sellerNo: 'km_staff_1033',
        startedAt,
        expectedTotal: 29800,
        note: '合成纸质补单',
      };
      const r = await api(ctx.app, kmStaff, 'POST', on('S802', 'backfill'), payload);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      // 幂等重放不重复挂账
      expect((await api(ctx.app, kmStaff, 'POST', on('S802', 'backfill'), payload)).status).toBe(200);
      const [lines] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${g.visitId} AND l.status = 'active'`;
      expect(lines!.n).toBe(1);
      // 通过房态 bill-ops 查回该笔补单挂账
      const op = await api(ctx.app, kmStaff, 'GET', `/api/room-center/bill-ops/${key}`);
      expect(op.status, JSON.stringify(op.body)).toBe(200);
      expect(op.body).toEqual({ found: true, type: 'room_bill', visitId: g.visitId });

      // 超过 48 小时与未来时间拒绝
      const g2 = await enter();
      const tooOld = await api(ctx.app, kmLead, 'POST', on('S801', 'backfill'), {
        ...payload,
        clientKey: randomUUID(),
        tagCode: g2.tagCode,
        technicianId: tech['82'],
        startedAt: new Date(Date.now() - 50 * 3600_000).toISOString(),
      });
      expect(tooOld.status).toBe(422);
      expect(tooOld.body.error.code).toBe('BACKFILL_WINDOW');
      const future = await api(ctx.app, kmLead, 'POST', on('S801', 'backfill'), {
        ...payload,
        clientKey: randomUUID(),
        tagCode: g2.tagCode,
        technicianId: tech['82'],
        startedAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      });
      expect(future.status).toBe(422);
      expect(future.body.error.code).toBe('BACKFILL_FUTURE');

      // 去掉 room.session 后补单拒绝 403
      await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add: [], remove: ['room.session'] })} WHERE username = 'km_staff_1033'`;
      try {
        expect((await api(ctx.app, kmStaff, 'POST', on('S801', 'backfill'), { ...payload, clientKey: randomUUID(), tagCode: g2.tagCode })).status).toBe(403);
      } finally {
        await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add: [], remove: [] })} WHERE username = 'km_staff_1033'`;
      }
    });

    await step('切换过夜与留夜确认单：康美员工可切换过夜、查回操作编号、补传并查看留夜确认单照片', async () => {
      const gNight = await enter();
      const openNight = await api(ctx.app, kmStaff, 'POST', '/api/room-center/arrange-batch', {
        clientKey: randomUUID(),
        sellerNo: 'km_staff_1033',
        start: 'now',
        rows: [{ tagCode: gNight.tagCode, spaceId: spaceId.S802, itemId: massageId, technicianId: tech['81'], callType: 'designated', expectedTotal: 29800 }],
      });
      expect(openNight.status, JSON.stringify(openNight.body)).toBe(200);
      const r0 = await roomOf('S802');
      const regId = r0.guests[0]!.registrationId!;
      const nightKey = randomUUID();
      const onRes = await api(ctx.app, kmStaff, 'POST', on('S802', 'overnight'), {
        clientKey: nightKey,
        visitId: gNight.visitId,
        overnight: true,
      });
      expect(onRes.status, JSON.stringify(onRes.body)).toBe(200);
      expect((await roomOf('S802')).guests[0]!.overnight).toBe(true);
      // space_dispatch 操作编号可查回
      const looked = await api(ctx.app, kmStaff, 'GET', `/api/room-center/ops/${nightKey}?type=space_dispatch`);
      expect(looked.status, JSON.stringify(looked.body)).toBe(200);
      expect(looked.body).toMatchObject({ found: true, type: 'space_dispatch' });

      // 上传留夜确认单附件 → 绑定到登记单 → 康美账号本人可读取该附件
      const up = await api(ctx.app, kmStaff, 'POST', '/api/oa/attachments', {
        clientKey: randomUUID(),
        fileName: 'overnight-slip.png',
        mime: 'image/png',
        data: PNG_1X1_BASE64,
      });
      expect(up.status, JSON.stringify(up.body)).toBe(201);
      const attachmentId = up.body.id as number;
      const attach = await api(ctx.app, kmStaff, 'POST', on('S802', 'overnight-photo'), { registrationId: regId, attachmentId });
      expect(attach.status, JSON.stringify(attach.body)).toBe(200);
      const photos = (await roomOf('S802')).guests[0]!.overnightPhotos;
      expect(photos).toHaveLength(1);
      expect((await api(ctx.app, kmStaff, 'GET', photos[0]!.url)).status).toBe(200);

      // 再切回不过夜
      const offRes = await api(ctx.app, kmStaff, 'POST', on('S802', 'overnight'), {
        clientKey: randomUUID(),
        visitId: gNight.visitId,
        overnight: false,
      });
      expect(offRes.status, JSON.stringify(offRes.body)).toBe(200);
      expect((await roomOf('S802')).guests[0]!.overnight).toBe(false);
    });
  });

  test('无前台权限下康美核心与房内附属流程全通，且房内消费明细严防跨房越权', async ({ step }) => {
    await step('排队等房、安排休息、房内挂零售杂项、虫洞、房态记录、刷卡查手牌与包房终端均可用', async () => {
      const [gInRoom, gRest, gWorm, gOutsider] = [await enter(true), await enter(), await enter(), await enter()];

      // 刷卡查手牌号走 /api/room-center/tags/by-card
      const swipe = await api(ctx.app, kmStaff, 'GET', `/api/room-center/tags/by-card?uid=${encodeURIComponent(gInRoom.cardUid!)}`);
      expect(swipe.status, JSON.stringify(swipe.body)).toBe(200);
      expect(swipe.body).toMatchObject({ found: true, tag: { code: gInRoom.tagCode } });

      // 给 F801 安排项目
      const arr = await api(ctx.app, kmStaff, 'POST', '/api/room-center/arrange-batch', {
        clientKey: randomUUID(),
        sellerNo: 'km_staff_1033',
        start: 'now',
        rows: [{ tagCode: gInRoom.tagCode, spaceId: spaceId.F801, itemId: massageId, technicianId: tech['83'], callType: 'designated', expectedTotal: 29800 }],
      });
      expect(arr.status, JSON.stringify(arr.body)).toBe(200);

      // 房内挂零售/杂项（不依赖 frontdesk.operate）
      const goodsKey = randomUUID();
      const goods = await api(ctx.app, kmStaff, 'POST', on('F801', 'goods'), {
        clientKey: goodsKey,
        visitId: gInRoom.visitId,
        lines: [{ itemId: goodsId, quantity: 2 }],
        expectedTotal: 3000,
      });
      expect(goods.status, JSON.stringify(goods.body)).toBe(200);
      expect((await api(ctx.app, kmStaff, 'GET', `/api/room-center/bill-ops/${goodsKey}`)).body).toEqual({
        found: true,
        type: 'room_bill',
        visitId: gInRoom.visitId,
      });
      // bill-ops 作废一笔未到达的编号
      const lostKey = randomUUID();
      expect((await api(ctx.app, kmStaff, 'POST', `/api/room-center/bill-ops/${lostKey}/abandon`, {})).body).toEqual({ found: false, abandoned: true });

      // 房内消费明细与预结单：房内客人 200，房外其他在店客人 403（防越权查全店账单）
      const billOk = await api(ctx.app, kmStaff, 'GET', `/api/room-center/rooms/s${spaceId.F801}/guests/${gInRoom.visitId}/bill`);
      expect(billOk.status, JSON.stringify(billOk.body)).toBe(200);
      expect((billOk.body.lines as { name: string }[]).some((l) => l.name === '合成一次性内裤')).toBe(true);
      const prebillOk = await api(ctx.app, kmStaff, 'GET', `/api/room-center/rooms/s${spaceId.F801}/guests/${gInRoom.visitId}/prebill`);
      expect(prebillOk.status, JSON.stringify(prebillOk.body)).toBe(200);
      expect((await api(ctx.app, kmStaff, 'GET', `/api/room-center/rooms/s${spaceId.F801}/guests/${gOutsider.visitId}/bill`)).status).toBe(403);
      expect((await api(ctx.app, kmStaff, 'GET', `/api/room-center/rooms/s${spaceId.F801}/guests/${gOutsider.visitId}/prebill`)).status).toBe(403);

      // 排队等房创建与取消
      const catList = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body as { categories: { id: number; businessTypes: string[] }[] };
      const footCat = catList.categories.find((c) => c.businessTypes.includes('足浴'))!;
      const waitAdd = await api(ctx.app, kmStaff, 'POST', '/api/room-center/waits', {
        clientKey: randomUUID(),
        visitId: gOutsider.visitId,
        categoryId: footCat.id,
        itemId: massageId,
        partySize: 1,
        note: '合成排队',
      });
      expect(waitAdd.status, JSON.stringify(waitAdd.body)).toBe(200);
      const waitId = (waitAdd.body.waits as { id: number; tagCode: string }[]).find((w) => w.tagCode === gOutsider.tagCode)!.id;
      expect((await api(ctx.app, kmStaff, 'POST', `/api/room-center/waits/${waitId}/cancel`, { reason: '客人走了' })).status).toBe(200);

      // 占用着的床位不能安排休息：康美部的看板与被拦的说法都没有占用原因（RF132），取消占用以后照常
      const setBlock = async (action: 'block' | 'unblock', body: Record<string, unknown> = {}) => {
        const version = (await board(ctx.owner)).rooms.find((r) => r.code === 'H802')!.version;
        const r = await api(ctx.app, ctx.owner, 'POST', on('H802', action), { clientKey: randomUUID(), expectedVersion: version, ...body });
        expect(r.status, JSON.stringify(r.body)).toBe(200);
      };
      const reason = '合成：留给老板的朋友';
      await setBlock('block', { reason });
      expect((await board(kmStaff)).rooms.find((r) => r.code === 'H802')).toMatchObject({ status: 'blocked', blocked: null });
      const heldBed = await api(ctx.app, kmStaff, 'POST', on('H802', 'rest'), { clientKey: randomUUID(), tagCode: gRest.tagCode });
      expect([heldBed.status, heldBed.body.error?.code]).toEqual([409, 'ROOM_BLOCKED']);
      expect(heldBed.body.error.message).toContain('H802');
      expect(heldBed.body.error.message).not.toContain(reason);
      await setBlock('unblock');

      // 安排休息与虫洞进出
      expect((await api(ctx.app, kmStaff, 'POST', on('H802', 'rest'), { clientKey: randomUUID(), tagCode: gRest.tagCode })).status).toBe(200);
      const wormIn = await api(ctx.app, kmStaff, 'POST', on('W801', 'wormhole'), { clientKey: randomUUID(), tagCode: gWorm.tagCode, gender: 'female', expectedFee: 0 });
      expect(wormIn.status, JSON.stringify(wormIn.body)).toBe(200);
      // 虫洞客人通过房间作用域消费明细也可查（assertVisitInRoom 覆盖 wormhole_stays）
      expect((await api(ctx.app, kmStaff, 'GET', `/api/room-center/rooms/s${spaceId.W801}/guests/${gWorm.visitId}/bill`)).status).toBe(200);
      const wormCard = await roomOf('W801');
      expect((await api(ctx.app, kmStaff, 'POST', on('W801', 'wormhole-leave'), { clientKey: randomUUID(), expectedVersion: wormCard.version })).status).toBe(200);

      // 房态记录可查，而 FT-13 房间历史仍拒绝 403
      const day = (await api(ctx.app, kmStaff, 'GET', '/api/business-day')).body.calendarToday as string;
      const rec = await api(ctx.app, kmStaff, 'GET', `/api/room-center/records/list?kind=arrange&from=${day}&to=${day}`);
      expect(rec.status, JSON.stringify(rec.body)).toBe(200);
      expect((await api(ctx.app, kmStaff, 'GET', on('F801', 'history'))).status).toBe(403);

      // 包房终端页读接口可用
      expect((await api(ctx.app, kmStaff, 'GET', '/api/room-terminals')).status).toBe(200);
    });
  });

  test('需求 3：支持餐厅点单/退菜，且默认仅足浴房、客房、轰趴房可点单下单', async ({ step }) => {
    await step('看板默认点单开关：足浴房、客房、轰趴房三出品口全开；按摩、SPA、休息大厅默认全关', async () => {
      const b = await board(kmStaff);
      const outlets = (code: string) => b.rooms.find((r) => r.code === code)!.orderOutlets;
      expect(outlets('F801')).toEqual(['restaurant', 'water', 'fruit']);
      expect(outlets('H801')).toEqual(['restaurant', 'water', 'fruit']);
      expect(outlets('P801')).toEqual(['restaurant', 'water', 'fruit']);
      expect(outlets('M801')).toEqual([]);
      expect(outlets('S801')).toEqual([]);
      expect(outlets('H802')).toEqual([]);
    });

    await step('足浴房、客房与轰趴房可由康美部点餐厅/水吧/果吧并退菜；非餐饮明细照旧不可退', async () => {
      // 客房 H801 入住并消费
      const gHotel = await enter();
      expect((await api(ctx.app, ctx.clerk, 'POST', '/api/rooms/checkin', { clientKey: randomUUID(), roomId: hotelRoomId.H801, expectedRate: 39900, tagCode: gHotel.tagCode, guests: 1 })).status).toBe(
        200,
      );
      // 客房 H801 房内消费明细（房间作用域 r<roomId>）
      expect((await api(ctx.app, kmStaff, 'GET', `/api/room-center/rooms/r${hotelRoomId.H801}/guests/${gHotel.visitId}/bill`)).status).toBe(200);

      // 康美部给客房点餐厅菜 + 水吧 + 果吧（点单页送客房）
      const orderHotel = await api(ctx.app, kmStaff, 'POST', '/api/dining/orders', {
        clientKey: randomUUID(),
        visitId: gHotel.visitId,
        deliverRoom: 'H801',
        roomOnly: true,
        lines: [
          { itemId: dish['宫保鸡丁'], quantity: 1 },
          { itemId: dish['柠檬茶'], quantity: 1 },
          { itemId: dish['果盘'], quantity: 1 },
        ],
        expectedTotal: dishPrice['宫保鸡丁']! + dishPrice['柠檬茶']! + dishPrice['果盘']!,
      });
      expect(orderHotel.status, JSON.stringify(orderHotel.body)).toBe(200);

      // 康美部给足浴房 F801 点餐厅菜（点单页按房号）
      const f801 = await roomOf('F801');
      const footVisitId = f801.guests[0]!.visitId;
      const orderFoot = await api(ctx.app, kmStaff, 'POST', '/api/dining/orders', {
        clientKey: randomUUID(),
        visitId: footVisitId,
        deliverRoom: 'F801',
        roomOnly: true,
        lines: [{ itemId: dish['宫保鸡丁'], quantity: 1 }],
        expectedTotal: dishPrice['宫保鸡丁']!,
      });
      expect(orderFoot.status, JSON.stringify(orderFoot.body)).toBe(200);

      // 康美部退餐厅菜成功；前台挂的非餐饮项目（搓澡）康美部退不了（403）
      expect(
        (await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${gHotel.visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId: nonDiningId, quantity: 1 }], expectedTotal: 6800 }))
          .status,
      ).toBe(200);
      const hotelLines = ((await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${gHotel.visitId}`)).body.lines as { id: number; name: string; status: string }[]).filter(
        (l) => l.status === 'active',
      );
      const chickenLine = hotelLines.find((l) => l.name === '宫保鸡丁')!;
      const rubLine = hotelLines.find((l) => l.name === '合成搓澡')!;
      expect((await api(ctx.app, kmStaff, 'POST', `/api/frontdesk/lines/${chickenLine.id}/void`, { reason: '客人不要了', blame: 'guest' })).status).toBe(200);
      expect((await api(ctx.app, kmStaff, 'POST', `/api/frontdesk/lines/${rubLine.id}/void`, { reason: '测试', blame: 'guest' })).status).toBe(403);
    });

    await step('按摩房、休息大厅默认禁止点单（房态点单与点单页送房均拦截 409 ROOM_ORDER_CLOSED）；后台单间覆盖生效', async () => {
      const gMassage = await enter();
      const arr = await api(ctx.app, kmStaff, 'POST', '/api/room-center/arrange-batch', {
        clientKey: randomUUID(),
        sellerNo: 'km_staff_1033',
        start: 'now',
        rows: [{ tagCode: gMassage.tagCode, spaceId: spaceId.M801, itemId: massageId, technicianId: tech['84'], callType: 'designated', expectedTotal: 29800 }],
      });
      expect(arr.status, JSON.stringify(arr.body)).toBe(200);

      // 房态点单接口拦截
      const roomOrderClosed = await api(ctx.app, kmStaff, 'POST', `/api/room-center/rooms/s${spaceId.M801}/orders`, {
        clientKey: randomUUID(),
        outlet: 'water',
        lines: [{ itemId: dish['柠檬茶'], quantity: 1 }],
        expectedTotal: dishPrice['柠檬茶']!,
      });
      expect(roomOrderClosed.status).toBe(409);
      expect(roomOrderClosed.body.error.code).toBe('ROOM_ORDER_CLOSED');

      // 点单页、吧台按房号找客人那一刻就读得到这间房没开放哪几处、改按手牌点能不能下（页面当场说，不等下单才拒；试营业前排查，2026-12-31）
      const lookup = async (q: string) => (await api<DiningGuest>(ctx.app, kmStaff, 'GET', `/api/dining/guest?${q}`)).body;
      expect(await lookup('room=m801')).toMatchObject({
        tagCode: gMassage.tagCode,
        via: 'room',
        roomClosed: [
          { outlet: 'restaurant', byTag: false },
          { outlet: 'water', byTag: true },
          { outlet: 'fruit', byTag: true },
        ],
      });
      for (const q of ['room=F801', 'tag=H801', `tag=${gMassage.tagCode}`]) expect(await lookup(q)).not.toHaveProperty('roomClosed'); // 都开着的房间、按手牌找的

      // 点单页送按摩房（deliverRoom = M801）同样拦截（防止绕过）
      const diningClosed = await api(ctx.app, kmStaff, 'POST', '/api/dining/orders', {
        clientKey: randomUUID(),
        visitId: gMassage.visitId,
        deliverRoom: 'M801',
        roomOnly: true,
        lines: [{ itemId: dish['宫保鸡丁'], quantity: 1 }],
        expectedTotal: dishPrice['宫保鸡丁']!,
      });
      expect(diningClosed.status).toBe(409);
      expect(diningClosed.body.error.code).toBe('ROOM_ORDER_CLOSED');

      // 后台单独为 M801 开启水吧后，水吧放行，餐厅仍拦截
      expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/spaces/${spaceId.M801}/order-outlets`, { outlets: ['water'] })).status).toBe(200);
      const waterOk = await api(ctx.app, kmStaff, 'POST', '/api/dining/orders', {
        clientKey: randomUUID(),
        visitId: gMassage.visitId,
        deliverRoom: 'M801',
        roomOnly: true,
        lines: [{ itemId: dish['柠檬茶'], quantity: 1 }],
        expectedTotal: dishPrice['柠檬茶']!,
      });
      expect(waterOk.status, JSON.stringify(waterOk.body)).toBe(200);
      expect((await lookup('room=M801')).roomClosed?.map((x) => x.outlet)).toEqual(['restaurant', 'fruit']);
      // byTag 说的和真下单一样：按手牌（不写房号）点果吧能下，餐厅的菜要选桌台
      const byTag = async (name: string) =>
        await api(ctx.app, kmStaff, 'POST', '/api/dining/orders', {
          clientKey: randomUUID(),
          visitId: gMassage.visitId,
          lines: [{ itemId: dish[name], quantity: 1 }],
          expectedTotal: dishPrice[name]!,
        });
      expect((await byTag('果盘')).status).toBe(200);
      expect((await byTag('宫保鸡丁')).body.error.code).toBe('TABLE_REQUIRED');
      const restStillClosed = await api(ctx.app, kmStaff, 'POST', '/api/dining/orders', {
        clientKey: randomUUID(),
        visitId: gMassage.visitId,
        deliverRoom: 'M801',
        roomOnly: true,
        lines: [{ itemId: dish['宫保鸡丁'], quantity: 1 }],
        expectedTotal: dishPrice['宫保鸡丁']!,
      });
      expect(restStillClosed.status).toBe(409);
      expect(restStillClosed.body.error.code).toBe('ROOM_ORDER_CLOSED');
    });
  });
});
