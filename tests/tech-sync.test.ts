// 技师需求同步集成测试（2026-12-15《技师需求开发》，迁移 686–687）：
//   1. 需求 1：两档（专业/资深）固定金额 + 按分钟 × 板块单价 + 扩钟固定提成 → 扩钟提成页确认金额 → 同步至技师手机端提成明细与报表；
//   2. 需求 2：后台单双钟分界规则（默认 70 分钟）→ 单钟项目仅支持加单钟（原价原时长、拒选双钟）→ 双钟项目加单钟（半价半时长）与加双钟（原价全时长）在房态中心、包房终端与钟房接口全链路同步，且按分钟提成分摊精确；
//   3. 需求 3：康美部开房派单 → 技师手机端待接钟列表（5 分钟窗口）→ 5 分钟内未接单自动倒牌并记钟房日志 → 接单后 10 分钟未在对应包房终端起钟自动标红技师 + 钟房看板右上角告警 + 写入钟房日志 → 包房终端起钟后解除标红与告警。

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { businessDateOf } from '@shared/business-date';
import type { ClockEvent, ClockroomBoard, CommissionCallList, CommissionSettings } from '@shared/clockroom';
import { TANGQI_MINUTE_BOARDS } from '@shared/clockroom';
import type { RoomCenterBoard } from '@shared/room-center';
import type { TerminalBill, TerminalView } from '@shared/room-terminal';
import type { SpaceLedger } from '@shared/spaces';
import {
  TECH_MOBILE_DEVICE_HEADER,
  TECH_MOBILE_MODEL_HEADER,
  TECH_MOBILE_OS_HEADER,
  type TechMobileCommissionView,
  type TechMobileDashboard,
  type TechMobilePendingDispatch,
} from '@shared/tech-mobile';
import { sweepMobileDispatchTimeouts } from '../src/server/modules/clockroom-mobile-timeout';
import { loadSettings } from '../src/server/modules/settings';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { checkinTag, seqTag, addItem } from './desk-kit';
import { allowAllRoomMatrix, importSpaces } from './room-kit';

let ctx: TestContext;
let spaceId: Record<string, number> = {};
let item60Id = 0;
let item90Id = 0;
let tech1Id = 0;
let tech2Id = 0;
let tech1StaffId = 0;
let tech2StaffId = 0;
let tech1Cookie = '';
let tech2Cookie = '';
let rtCookie = '';
let tagSeq = 0;

const DEV_1 = 'tm-sync-dev-000001';
const DEV_2 = 'tm-sync-dev-000002';
const RT_KEY = randomBytes(32).toString('base64url');

const SPACES_CSV = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', 'L3,S,S301,SPA,2,合成SPA一号,,合成 S301,', 'L3,S,S302,SPA,2,合成SPA二号,,合成 S302,'].join('\r\n');

async function mobileApi<T = any>(cookie: string, method: 'GET' | 'POST', url: string, deviceKey: string, payload?: unknown) {
  const res = await ctx.app.inject({
    method,
    url,
    headers: {
      cookie,
      [TECH_MOBILE_DEVICE_HEADER]: deviceKey,
      [TECH_MOBILE_MODEL_HEADER]: 'iPhone 16',
      [TECH_MOBILE_OS_HEADER]: 'iOS 18',
    },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  const body = res.headers['content-type']?.toString().includes('json') ? res.json() : res.body;
  return { status: res.statusCode, body: body as T };
}

// 扫检模拟了几分钟以后，可能已经换了营业日。按扫检时刻查那一天，只认这一次写下的日志。
async function sweepEvents(at: Date) {
  const { businessDayStartHour } = await loadSettings(ctx.sql);
  const date = businessDateOf(at, ctx.config.timezone, businessDayStartHour);
  const res = await api(ctx.app, ctx.clerk, 'GET', `/api/clockroom/events?date=${date}`);
  expect(res.status).toBe(200);
  return (res.body as ClockEvent[]).filter((event) => event.at === at.toISOString());
}

const checkinGuest = () => checkinTag(ctx, seqTag('S', ++tagSeq), { zone: 'female' });

beforeAll(async () => {
  ctx = await setup();
  await importSpaces(ctx, { spaces: SPACES_CSV });
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) {
    spaceId[s.code] = s.id;
  }

  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'S', from: 1, to: 40, width: 3, zone: 'female' })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);

  // 单钟项目（60 分钟，≤70）与双钟项目（90 分钟，>70）
  item60Id = await addItem(ctx, {
    name: '经典采耳',
    category: 'SPA身体',
    durationMinutes: 60,
    technicianRequired: true,
    price: 20000,
  });

  item90Id = await addItem(ctx, {
    name: '芳香SPA',
    category: 'SPA身体',
    durationMinutes: 90,
    technicianRequired: true,
    price: 40000,
  });

  // 两名保健部技师 + 绑定 WCP 员工账号 + 绑定手机设备
  tech1StaffId = await createStaff(ctx.sql, { username: 'synctech1', displayName: '林晚晴', role: 'clerk', position: 'wellness.staff', password: PASSWORD, mustChangePassword: false });
  tech2StaffId = await createStaff(ctx.sql, { username: 'synctech2', displayName: '沈知夏', role: 'clerk', position: 'wellness.staff', password: PASSWORD, mustChangePassword: false });
  const t1 = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: '11', name: '林晚晴', gender: 'female', grade: 'professional', kind: 'SPA', allItems: true });
  const t2 = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: '12', name: '沈知夏', gender: 'female', grade: 'premium', kind: 'SPA', allItems: true });
  tech1Id = t1.body.technicians.find((t: { techNo: string }) => t.techNo === '11').id;
  tech2Id = t2.body.technicians.find((t: { techNo: string }) => t.techNo === '12').id;
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/tech-mobile/links/${tech1Id}`, { staffId: tech1StaffId })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/tech-mobile/links/${tech2Id}`, { staffId: tech2StaffId })).status).toBe(200);

  tech1Cookie = await login(ctx.app, 'synctech1');
  tech2Cookie = await login(ctx.app, 'synctech2');
  expect((await mobileApi(tech1Cookie, 'POST', '/api/tech-mobile/device/bind', DEV_1, {})).status).toBe(200);
  expect((await mobileApi(tech2Cookie, 'POST', '/api/tech-mobile/device/bind', DEV_2, {})).status).toBe(200);

  // 上牌：11 号排第 1，12 号排第 2
  expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech1Id}/state`, { action: 'sign_in' })).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech2Id}/state`, { action: 'sign_in' })).status).toBe(200);

  // 包房终端绑到 S301
  await createStaff(ctx.sql, { username: 'syncrt01', displayName: '包房终端', role: 'room_terminal', password: PASSWORD, mustChangePassword: false });
  const rtSess = await login(ctx.app, 'syncrt01');
  rtCookie = `${rtSess}; yuzu_room_terminal=${RT_KEY}`;
  const bindRes = await api(ctx.app, rtCookie, 'POST', '/api/room-terminal/bind', { deviceKey: RT_KEY, spaceId: spaceId.S301, replace: true });
  expect(bindRes.status, JSON.stringify(bindRes.body)).toBe(200);
  // 校验库里写入的设备摘要
  const [rtRow] = await ctx.sql<{ deviceHash: string }[]>`SELECT device_hash FROM room_terminals WHERE space_id = ${spaceId.S301!} AND active`;
  expect(rtRow?.deviceHash).toBe(createHash('sha256').update(RT_KEY).digest('hex'));
  await allowAllRoomMatrix(ctx);
}, 90_000);

afterAll(async () => {
  await ctx?.close();
});

describe('需求 1：两档提成 + 扩钟固定提成 + 扩钟页确认 + 同步技师手机端', () => {
  it('按分钟 × 板块单价 + 扩钟固定金额核算，经扩钟页确认后与技师手机端 100% 同步', async () => {
    const put = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/commission', {
      rules: {
        base: { kind: 'fixed', perClock: { professional: 8000, premium: 10000 } },
        designatedBonus: 0,
        callBonus: 3000,
        items: {},
        stars: {},
        perMinute: {
          boards: TANGQI_MINUTE_BOARDS,
          categories: { SPA身体: 'spa' },
          items: {},
        },
      },
      note: '两档 + 扩钟30元',
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect((put.body as CommissionSettings).current.rules.callBonus).toBe(3000);

    // 派一单扩钟（60 分钟），模拟完整做满 60 分钟并结账
    const g = await checkinGuest();
    const disp = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      visitId: g.visitId,
      itemId: item60Id,
      quantity: 1,
      technicianId: tech1Id,
      callType: 'call',
      startNow: true,
      expectedTotal: 20000,
    });
    expect(disp.status, JSON.stringify(disp.body)).toBe(200);
    const session = (disp.body as ClockroomBoard).sessions.find((s) => s.visitId === g.visitId)!;
    // 把上钟时刻往前拨 60 分钟，下钟得到精确 60 分钟
    await ctx.sql`UPDATE technician_sessions SET started_at = now() - interval '60 minutes' WHERE id = ${session.id}`;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${session.id}/finish`, {})).status).toBe(200);

    // 结账前：手机端未结账明细已按 60 × 190 + 3000 = 14400 估算并标 callPending
    const preComm = await mobileApi<TechMobileCommissionView>(tech1Cookie, 'GET', '/api/tech-mobile/commission?period=today', DEV_1);
    expect(preComm.status, JSON.stringify(preComm.body)).toBe(200);
    expect(preComm.body.pendingCents).toBe(14400);
    expect(preComm.body.lines[0]).toMatchObject({ baseCents: 11400, callBonusCents: 3000, commissionCents: 14400, callPending: true, callStatus: 'pending' });

    // 结账（现金）
    const preview = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${g.visitId}`)).body as { totalAmount: number };
    const ck = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [g.visitId],
      expectedTotal: preview.totalAmount,
      payments: [{ method: 'cash', amount: preview.totalAmount }],
    });
    expect(ck.status, JSON.stringify(ck.body)).toBe(200);

    // 扩钟提成页可见待确认建议金额 14400（60 × 1.90 + 30.00）
    const today = (await api(ctx.app, ctx.owner, 'GET', '/api/clockroom')).body.businessDate as string;
    const callListRes = await api(ctx.app, ctx.owner, 'GET', `/api/admin/technicians/commission/calls?from=${today}&to=${today}`);
    expect(callListRes.status).toBe(200);
    const callList = callListRes.body as CommissionCallList;
    expect(callList.rows).toHaveLength(1);
    expect(callList.rows[0]!.suggested).toBe(14400);
    expect(callList.rows[0]!.status).toBe('pending');

    // 在扩钟提成页修改并确认金额为 16000（¥160.00）
    const conf = await api(ctx.app, ctx.owner, 'POST', `/api/admin/technicians/commission/calls/${callList.rows[0]!.lineId}/confirm`, {
      clientKey: randomUUID(),
      amount: 16000,
      reason: '扩钟实发确认',
      previousId: null,
    });
    expect(conf.status, JSON.stringify(conf.body)).toBe(200);

    // 确认后同步至技师手机端：实得 16000（不再重复叠 bonus），状态 confirmed
    const postComm = await mobileApi<TechMobileCommissionView>(tech1Cookie, 'GET', '/api/tech-mobile/commission?period=today', DEV_1);
    expect(postComm.status).toBe(200);
    expect(postComm.body.settledCents).toBe(16000);
    const line = postComm.body.lines.find((l) => l.lineId === callList.rows[0]!.lineId)!;
    expect(line).toMatchObject({ commissionCents: 16000, baseCents: 16000, callBonusCents: 0, callPending: false, callStatus: 'confirmed' });

    // 未结账同一张钟单含原钟（60 分钟）+ 加钟（60 分钟）实做 120 分钟：手机端按计划分钟分摊 [60, 60]，绝不重复翻倍为 240 分钟
    const g2 = await checkinGuest();
    const disp2 = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      visitId: g2.visitId,
      itemId: item60Id,
      quantity: 1,
      technicianId: tech1Id,
      callType: 'rotation',
      startNow: true,
      expectedTotal: 20000,
    });
    expect(disp2.status).toBe(200);
    const s2 = (disp2.body as ClockroomBoard).sessions.find((s) => s.visitId === g2.visitId)!;
    expect(
      (
        await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s2.id}/extend`, {
          clientKey: randomUUID(),
          quantity: 1,
          extendMode: 'single',
          expectedTotal: 20000,
        })
      ).status,
    ).toBe(200);
    await ctx.sql`UPDATE technician_sessions SET started_at = now() - interval '120 minutes' WHERE id = ${s2.id}`;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s2.id}/finish`, {})).status).toBe(200);

    const multiComm = await mobileApi<TechMobileCommissionView>(tech1Cookie, 'GET', '/api/tech-mobile/commission?period=today', DEV_1);
    expect(multiComm.status).toBe(200);
    const unsettledForG2 = multiComm.body.lines.filter((l) => !l.settled && l.tagCode === g2.tagCode);
    expect(unsettledForG2).toHaveLength(2);
    expect(unsettledForG2.reduce((sum, l) => sum + (l.minutes ?? 0), 0)).toBe(120);
    expect(multiComm.body.pendingCents).toBe(120 * 190);
  });
});

describe('需求 2：单双钟加钟规则（≤70 单钟 / >70 双钟）全端同步', () => {
  it('单钟项目（60 分钟）仅支持加单钟；双钟项目（90 分钟）支持加单钟（半价半时长）与加双钟（原价全时长）', async () => {
    // 后台钟房规则默认 singleClockMaxMinutes = 70，可正常修改与改回
    const rulesUpd = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/clockroom-rules', { singleClockMaxMinutes: 70 });
    expect(rulesUpd.status).toBe(200);
    expect(rulesUpd.body.clockroomRules.singleClockMaxMinutes).toBe(70);

    // 在 S301 开房登记双钟项目（90 分钟，¥400）→ 包房终端到房起钟
    const g90 = await checkinGuest();
    const reg90 = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S301}/register`, {
      clientKey: randomUUID(),
      itemId: item90Id,
      quantity: 1,
      callType: 'designated',
      sellerNo: 'clerk',
      note: '',
      start: 'later',
      expectedTotal: 40000,
      tagCode: g90.tagCode,
      technicianId: tech1Id,
    });
    expect(reg90.status, JSON.stringify(reg90.body)).toBe(200);
    const room1 = ((await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms.find((r) => r.spaceId === spaceId.S301)!;
    const s90Id = room1.guests.find((x) => x.tagCode === g90.tagCode)!.sessions[0]!.id;

    // 终端上钟
    const startRes = await api(ctx.app, rtCookie, 'POST', `/api/room-terminal/sessions/${s90Id}/start`, {
      technicianId: tech1Id,
      tagCode: g90.tagCode,
    });
    expect(startRes.status, JSON.stringify(startRes.body)).toBe(200);

    // 终端视图带出双钟可选项：加单钟（45 分钟 ¥200）与加双钟（90 分钟 ¥400）
    const tv = (await api(ctx.app, rtCookie, 'GET', '/api/room-terminal')).body as TerminalView;
    const ts = tv.sessions.find((x) => x.id === s90Id)!;
    expect(ts.clockCategory).toBe('double');
    expect(ts.extendOptions).toHaveLength(2);
    expect(ts.extendOptions![0]).toMatchObject({ mode: 'single', minutes: 45, unitPrice: 20000 });
    expect(ts.extendOptions![1]).toMatchObject({ mode: 'double', minutes: 90, unitPrice: 40000 });

    // 终端选择「加单钟」：半价 20000、半时长 45 分钟 → 总时长 90 + 45 = 135 分钟
    const extSingle = await api(ctx.app, rtCookie, 'POST', `/api/room-terminal/sessions/${s90Id}/extend`, {
      clientKey: randomUUID(),
      extendMode: 'single',
      expectedTotal: 20000,
    });
    expect(extSingle.status, JSON.stringify(extSingle.body)).toBe(200);
    const tsAfterSingle = (extSingle.body as TerminalView).sessions.find((x) => x.id === s90Id)!;
    expect(tsAfterSingle.minutes).toBe(135);
    expect(tsAfterSingle.perClockMinutes).toBe(90); // 原项目时长不被半时长拉偏

    // 房态中心再「加双钟」：原价 40000、完整时长 90 分钟 → 总时长 135 + 90 = 225 分钟
    const extDouble = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S301}/extend`, {
      clientKey: randomUUID(),
      sessionId: s90Id,
      quantity: 1,
      extendMode: 'double',
      expectedTotal: 40000,
    });
    expect(extDouble.status, JSON.stringify(extDouble.body)).toBe(200);
    const bill = (await api(ctx.app, rtCookie, 'GET', '/api/room-terminal/bill')).body as TerminalBill;
    expect(bill.total).toBe(40000 + 20000 + 40000);

    // 退掉 S301 的单子以便测试单钟项目
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s90Id}/finish`, {})).status).toBe(200);

    // 单钟项目（60 分钟，≤70）在钟房接口尝试传 extendMode='double' 被拒绝，传 'single' 按原价原时长成功
    const g60 = await checkinGuest();
    const disp60 = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      visitId: g60.visitId,
      itemId: item60Id,
      quantity: 1,
      technicianId: tech1Id,
      callType: 'designated',
      startNow: true,
      expectedTotal: 20000,
    });
    expect(disp60.status).toBe(200);
    const s60Id = (disp60.body as ClockroomBoard).sessions.find((s) => s.visitId === g60.visitId)!.id;

    const badDouble = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s60Id}/extend`, {
      clientKey: randomUUID(),
      quantity: 1,
      extendMode: 'double',
      expectedTotal: 20000,
    });
    expect(badDouble.status).toBe(422);
    expect(badDouble.body.error.code).toBe('EXTEND_MODE_SINGLE_ONLY');

    const okSingle = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s60Id}/extend`, {
      clientKey: randomUUID(),
      quantity: 1,
      extendMode: 'single',
      expectedTotal: 20000,
    });
    expect(okSingle.status, JSON.stringify(okSingle.body)).toBe(200);
    expect((okSingle.body as ClockroomBoard).sessions.find((s) => s.id === s60Id)!.minutes).toBe(120);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s60Id}/finish`, {})).status).toBe(200);
  });
});

test('需求 3：开房派单 → 手机端 5 分钟接钟/倒牌 → 接单 10 分钟未起钟钟房标红 + 右上角弹窗 + 日志', async ({ step }) => {
  await step('默认关闭 dispatchAcceptEnabled 时不误挂 5 分钟倒牌；开启后 5 分钟未接单自动倒牌至队尾并记钟房日志', async () => {
    // 清理 S301/S302 房态，让 11 号排第 1、12 号排第 2
    const now = new Date();
    await ctx.sql`UPDATE technician_status SET queue_key = ${new Date(now.getTime() - 600_000)} WHERE technician_id = ${tech1Id}`;
    await ctx.sql`UPDATE technician_status SET queue_key = ${new Date(now.getTime() - 300_000)} WHERE technician_id = ${tech2Id}`;
    const boardBefore = (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as ClockroomBoard;
    expect(boardBefore.technicians.find((t) => t.id === tech1Id)!.position).toBe(1);

    // 默认关闭开关时派单不触发手机端待接钟与自动倒牌（保护尚未升级小程序客户端的门店）
    const gOff = await checkinGuest();
    const regOff = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S302}/register`, {
      clientKey: randomUUID(),
      itemId: item60Id,
      quantity: 1,
      callType: 'designated',
      sellerNo: 'clerk',
      note: '',
      start: 'later',
      expectedTotal: 20000,
      tagCode: gOff.tagCode,
      technicianId: tech1Id,
    });
    expect(regOff.status, JSON.stringify(regOff.body)).toBe(200);
    const pendOff = await mobileApi<{ dispatches: TechMobilePendingDispatch[] }>(tech1Cookie, 'GET', '/api/tech-mobile/dispatches/pending', DEV_1);
    expect(pendOff.body.dispatches).toHaveLength(0);
    const offSid = ((await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as ClockroomBoard).sessions.find((s) => s.visitId === gOff.visitId)!.id;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${offSid}/void`, { reason: '验证关闭开关后清理' })).status).toBe(200);
    // 退掉 S302 以便下一步开启开关实测
    const s302Before = ((await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms.find((r) => r.spaceId === spaceId.S302)!;
    const s302Pv = (await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/rooms/${spaceId.S302}/checkout-preview`)).body as { unpaidTotal: number };
    expect(
      (
        await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S302}/checkout`, {
          clientKey: randomUUID(),
          expectedVersion: s302Before.version,
          seenUnpaid: s302Pv.unpaidTotal,
          inHouse: true,
        })
      ).status,
    ).toBe(200);
    const s302Dirty = ((await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms.find((r) => r.spaceId === spaceId.S302)!;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S302}/cleaned`, { clientKey: randomUUID(), expectedVersion: s302Dirty.version })).status).toBe(200);
    const s302AfterClean = ((await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms.find((r) => r.spaceId === spaceId.S302)!;
    if (s302AfterClean.status === 'inspect') {
      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S302}/inspected`, { clientKey: randomUUID(), expectedVersion: s302AfterClean.version })).status).toBe(200);
    }

    // 后台开启「开房派单 5 分钟占屏接钟与超时倒牌/标红」开关
    const enableRes = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/tech-mobile/settings', { dispatchAcceptEnabled: true });
    expect(enableRes.status, JSON.stringify(enableRes.body)).toBe(200);
    expect(enableRes.body.dispatchAcceptEnabled).toBe(true);
    await ctx.sql`UPDATE technician_status SET queue_key = ${new Date(now.getTime() - 600_000)} WHERE technician_id = ${tech1Id}`;
    await ctx.sql`UPDATE technician_status SET queue_key = ${new Date(now.getTime() - 300_000)} WHERE technician_id = ${tech2Id}`;

    // 康美部在 S302 开房点钟派给 11 号（稍后上钟，待手机端接钟）
    const g = await checkinGuest();
    const reg = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S302}/register`, {
      clientKey: randomUUID(),
      itemId: item60Id,
      quantity: 1,
      callType: 'designated',
      sellerNo: 'clerk',
      note: '',
      start: 'later',
      expectedTotal: 20000,
      tagCode: g.tagCode,
      technicianId: tech1Id,
    });
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);

    // 11 号手机端立即可见待接钟派单
    const pend = await mobileApi<{ serverTime: string; dispatches: TechMobilePendingDispatch[] }>(tech1Cookie, 'GET', '/api/tech-mobile/dispatches/pending', DEV_1);
    expect(pend.status).toBe(200);
    expect(pend.body.dispatches).toHaveLength(1);
    const sid = pend.body.dispatches[0]!.sessionId;

    // 模拟 5 分钟到期仍未接单，跑超时扫检
    const after5m = new Date(Date.parse(pend.body.dispatches[0]!.acceptDeadline) + 5_000);
    const sw = await sweepMobileDispatchTimeouts({ sql: ctx.sql, config: ctx.config }, after5m);
    expect(sw.expired).toBe(1);

    // 11 号自动倒牌到 12 号之后（排第 2），手机端不再弹出，且写入钟房日志
    const boardAfter = (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as ClockroomBoard;
    expect(boardAfter.technicians.find((t) => t.id === tech1Id)!.position).toBe(2);
    expect(boardAfter.technicians.find((t) => t.id === tech2Id)!.position).toBe(1);

    const pendAfter = await mobileApi<{ dispatches: TechMobilePendingDispatch[] }>(tech1Cookie, 'GET', '/api/tech-mobile/dispatches/pending', DEV_1);
    expect(pendAfter.body.dispatches).toHaveLength(0);

    // 超时后再点接钟被明确拒绝
    const lateAccept = await mobileApi(tech1Cookie, 'POST', `/api/tech-mobile/dispatches/${sid}/accept`, DEV_1, { clientKey: randomUUID() });
    expect(lateAccept.status).toBe(409);
    expect(lateAccept.body.error.code).toBe('DISPATCH_EXPIRED');

    const evs = await sweepEvents(after5m);
    expect(evs.some((e) => e.kind === 'to_end' && e.technicianId === tech1Id && e.text.includes('5 分钟未接单'))).toBe(true);

    // 清理 S302 的单子
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sid}/void`, { reason: '测试清理' })).status).toBe(200);
  });
  await step('手动接钟取消弹窗 → 10 分钟未在对应终端起钟钟房自动标红 + 右上角弹窗 + 钟房日志 → 终端起钟解除标红', async () => {
    // 把 S301 退房清理为空闲
    const preRooms = ((await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms;
    const s301 = preRooms.find((r) => r.spaceId === spaceId.S301)!;
    if (s301.guests.length > 0) {
      const pv = (await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/rooms/${spaceId.S301}/checkout-preview`)).body as { unpaidTotal: number };
      const co = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S301}/checkout`, {
        clientKey: randomUUID(),
        expectedVersion: s301.version,
        seenUnpaid: pv.unpaidTotal,
        inHouse: true,
      });
      expect(co.status, JSON.stringify(co.body)).toBe(200);
    }
    const afterCo = ((await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms.find((r) => r.spaceId === spaceId.S301)!;
    if (afterCo.status === 'dirty') {
      const cl = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S301}/cleaned`, {
        clientKey: randomUUID(),
        expectedVersion: afterCo.version,
      });
      expect(cl.status, JSON.stringify(cl.body)).toBe(200);
    }
    const afterClean = ((await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms.find((r) => r.spaceId === spaceId.S301)!;
    if (afterClean.status === 'inspect') {
      const ins = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S301}/inspected`, {
        clientKey: randomUUID(),
        expectedVersion: afterClean.version,
      });
      expect(ins.status, JSON.stringify(ins.body)).toBe(200);
    }

    // 在 S301 开房派给 12 号
    const g = await checkinGuest();
    const reg = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S301}/register`, {
      clientKey: randomUUID(),
      itemId: item60Id,
      quantity: 1,
      callType: 'designated',
      sellerNo: 'clerk',
      note: '',
      start: 'later',
      expectedTotal: 20000,
      tagCode: g.tagCode,
      technicianId: tech2Id,
    });
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);

    // 12 号手机端首页与待接单接口均看到该派单
    const dash = await mobileApi<TechMobileDashboard>(tech2Cookie, 'GET', '/api/tech-mobile/home', DEV_2);
    expect(dash.status).toBe(200);
    expect(dash.body.pendingDispatches).toHaveLength(1);
    const sid = dash.body.pendingDispatches[0]!.sessionId;

    // 12 号手动点击「立即接钟」（带幂等键，原样重提也成功）
    const acceptKey = randomUUID();
    const acc1 = await mobileApi<{ sessionId: number; startDeadline: string }>(tech2Cookie, 'POST', `/api/tech-mobile/dispatches/${sid}/accept`, DEV_2, { clientKey: acceptKey });
    expect(acc1.status, JSON.stringify(acc1.body)).toBe(200);
    const acc2 = await mobileApi<{ sessionId: number; startDeadline: string }>(tech2Cookie, 'POST', `/api/tech-mobile/dispatches/${sid}/accept`, DEV_2, { clientKey: acceptKey });
    expect(acc2.status).toBe(200);

    // 接钟后弹窗已取消（待接单列表清空）
    const pendAfterAccept = await mobileApi<{ dispatches: TechMobilePendingDispatch[] }>(tech2Cookie, 'GET', '/api/tech-mobile/dispatches/pending', DEV_2);
    expect(pendAfterAccept.body.dispatches).toHaveLength(0);

    // 模拟接单 10 分钟仍未在 S301 终端起钟 → 跑超时扫检
    const after10m = new Date(Date.parse(acc1.body.startDeadline) + 5_000);
    const sw = await sweepMobileDispatchTimeouts({ sql: ctx.sql, config: ctx.config }, after10m);
    expect(sw.startOverdue).toBe(1);

    // 前端钟房看板：12 号技师自动标红（startOverdue 非空），且右上角弹窗列表包含该告警
    const boardRed = (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as ClockroomBoard;
    const t2Row = boardRed.technicians.find((t) => t.id === tech2Id)!;
    expect(t2Row.startOverdue).toMatchObject({ sessionId: sid, technicianId: tech2Id, tagCode: g.tagCode });
    expect(boardRed.startOverdueAlerts?.some((a) => a.sessionId === sid)).toBe(true);

    // 同步写入钟房日志
    const evs = await sweepEvents(after10m);
    expect(evs.some((e) => e.kind === 'call' && e.technicianId === tech2Id && e.text.includes('10 分钟未在对应终端起钟'))).toBe(true);

    // 12 号到 S301 包房终端起钟后，标红与右上角告警自动解除
    const termStart = await api(ctx.app, rtCookie, 'POST', `/api/room-terminal/sessions/${sid}/start`, {
      technicianId: tech2Id,
      tagCode: g.tagCode,
    });
    expect(termStart.status, JSON.stringify(termStart.body)).toBe(200);
    const boardCleared = (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as ClockroomBoard;
    expect(boardCleared.technicians.find((t) => t.id === tech2Id)!.startOverdue).toBeNull();
    expect(boardCleared.startOverdueAlerts ?? []).toHaveLength(0);
  });
});
