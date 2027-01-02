// 技师提成两条口径（店主 2027-01-02，JD2、JD3），拦下面几样：
//   · 到点没点下钟，按分钟的提成一直涨（60 分钟的项目拖 10 小时，提成比客人付的还多）；负责人想改小却改不了；
//   · 双钟项目分两次「加单钟」比一次「加双钟」多拿一份按钟固定提成与扩钟奖励；
//   · 已结账报表、未结账预估、提成绩效、技师手机端四处算出来不是同一个数；历史版本的金额被连带改掉、反结账对不平。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { test } from './steps';
import type { CommissionRules, CommissionSettings, ClockroomBoard } from '@shared/clockroom';
import type { ItemRoomGroupsAdmin } from '@shared/item-room-groups';
import { TECH_MOBILE_DEVICE_HEADER, type TechMobileCommissionView } from '@shared/tech-mobile';
import type { DurationAdjustRecord, ZeroMinuteSessionsView } from '@shared/technician-duration-adjust';
import type { TechPerformance } from '@shared/technician-performance';
import type { TechnicianReport } from '@shared/technicians';
import { settledTechnicianLines, withCommission } from '../src/server/modules/commission';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { addItem, addTechnician, checkinTag, payInCash, seqTag } from './desk-kit';
import { api, errCode, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let date = '';
let tagNo = 0;
/** 结账收钱的都是这一位，绑了 OA 员工与手机，四处都看得到他 */
const NO = '31';
let techId = 0;
let techCookie = '';
/** 按分钟板块：60 分钟单钟、90 分钟双钟；按钟板块：90 分钟双钟、60 分钟单钟；没归板块：90 分钟双钟 */
const item = { minute: 0, minuteDouble: 0, clock: 0, clockSingle: 0, loose: 0 };
let rules: CommissionRules;

const PRICE = 40_000;
const ADJUST = '/api/technician-admin/duration-adjustments';

const mobile = async () => {
  const r = await ctx.app.inject({ method: 'GET', url: '/api/tech-mobile/commission?period=today', headers: { cookie: techCookie, [TECH_MOBILE_DEVICE_HEADER]: 'tm-dev-overtime-01' } });
  expect(r.statusCode, r.body).toBe(200);
  return r.json() as TechMobileCommissionView;
};

/** 四处一起看：已结账（提成明细、技师业绩、提成绩效、手机端）一个数，未结账预估（提成绩效、手机端）一个数 */
async function earned() {
  const lines = (await withCommission(ctx.sql, await settledTechnicianLines(ctx.sql, date, date))).filter((l) => Number(l.technicianId) === techId);
  const detail = lines.reduce((n, l) => n + l.base + l.bonus, 0);
  const report = (await api<TechnicianReport>(ctx.app, ctx.owner, 'GET', `/api/reports/technicians?from=${date}&to=${date}`)).body.rows.find((r) => r.techNo === NO)?.commission?.total ?? 0;
  const perf = (await api<TechPerformance>(ctx.app, ctx.owner, 'GET', `/api/technician-admin/performance?from=${date}&to=${date}`)).body.rows.find((r) => r.techNo === NO)!;
  const phone = await mobile();
  expect({ report, perf: perf.commission, phone: phone.settledCents }).toEqual({ report: detail, perf: detail, phone: detail });
  expect(phone.pendingCents).toBe(perf.unsettled.commission);
  return { settled: detail, pending: phone.pendingCents, clocks: perf.clocks, lines, phone };
}

/** 派一个钟、马上上钟，返回来访与钟单 */
async function serve(itemId: number, { price = PRICE, callType = 'rotation', start = true }: { price?: number; callType?: string; start?: boolean } = {}) {
  const visitId = (await checkinTag(ctx, seqTag('G', ++tagNo), { zone: 'female' })).id;
  const body = { clientKey: randomUUID(), visitId, itemId, tier: 'professional', quantity: 1, technicianId: techId, callType, startNow: start, expectedTotal: price };
  const r = await api<ClockroomBoard>(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', body);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const s = r.body.sessions.find((x) => Number(x.visitId) === visitId)!;
  return { visitId, id: Number(s.id), sessionNo: s.sessionNo };
}
const extend = async (id: number, extendMode: 'single' | 'double', expectedTotal: number) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${id}/extend`, { clientKey: randomUUID(), quantity: 1, extendMode, expectedTotal });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
/** 已经做了多少分钟（其中暂停几分钟） */
const served = (id: number, minutes: number, paused = 0) =>
  ctx.sql`UPDATE technician_sessions SET started_at = now() - make_interval(mins => ${minutes}), paused_seconds = ${paused * 60} WHERE id = ${id}`;
const finish = async (id: number) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${id}/finish`, {});
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const pay = (visitId: number, extra: Record<string, unknown> = {}) => payInCash(ctx, [visitId], extra);
const voidCheckout = async (id: number) => expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${id}/void`, { reason: '核对反结账冲回' })).status).toBe(200);

/** 做一个按分钟的 60 分钟项目，做了几分钟才点下钟：先看未结账预估，再结账看已结账，两边都该多出同一个数 */
async function minuteClock(minutes: number, paused = 0) {
  const before = await earned();
  const s = await serve(item.minute);
  await served(s.id, minutes, paused);
  await finish(s.id);
  const preview = await earned();
  const waiting = preview.pending - before.pending;
  const paid = await pay(s.visitId);
  const after = await earned();
  expect(after.settled - before.settled).toBe(waiting);
  const { formula, minutes: counted } = after.lines.find((l) => Number(l.sessionId) === s.id)!;
  // 手机端待结账那一条的分钟、计算式和结账后一样，只多「（预计）」
  const shown = preview.phone.lines.filter((l) => !l.settled).map((l) => ({ formula: l.formula, minutes: l.minutes }));
  expect(shown).toContainEqual({ formula: `${formula}（预计）`, minutes: counted });
  return { ...s, paid, money: waiting, formula };
}

/** 按钟的双钟项目按顺序加钟，返回结账后多出来的提成、上钟数、各条明细 */
async function clockWith(itemId: number, steps: [mode: 'single' | 'double', total: number][], opts: { price?: number; callType?: string; minutes?: number } = {}) {
  const before = await earned();
  const s = await serve(itemId, opts);
  for (const [mode, total] of steps) await extend(s.id, mode, total);
  if (opts.minutes) await served(s.id, opts.minutes);
  await finish(s.id);
  const waiting = (await earned()).pending - before.pending;
  const paid = await pay(s.visitId);
  const after = await earned();
  expect(after.settled - before.settled).toBe(waiting);
  return { ...s, paid, money: waiting, clocks: after.clocks - before.clocks, lines: after.lines.filter((l) => Number(l.sessionId) === s.id) };
}

const adjust = (sessionId: number, adjustedMinutes: number, { cookie = ctx.owner, clientKey = randomUUID() as string, reason = '忘了点下钟，按实际服务时长核对' } = {}) =>
  api<DurationAdjustRecord>(ctx.app, cookie, 'POST', ADJUST, { clientKey, sessionId, adjustedMinutes, reason });
const adjustList = async () => (await api<ZeroMinuteSessionsView>(ctx.app, ctx.owner, 'GET', `${ADJUST}?from=${date}&to=${date}`)).body;

/** 旧算法那一版结的账：拖 600 分钟的、分两次加单钟的 */
const old = { overtime: { visitId: 0, id: 0, checkoutId: 0 }, halves: { visitId: 0, checkoutId: 0 }, total: 0 };

beforeAll(async () => {
  ctx = await setup();
  await pinBusinessDayAwayFromNow(ctx);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'G', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  const group = async (name: string) =>
    (await api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/item-room-groups', { name, venueScope: 'room' })).body.groups.find((g) => g.name === name)!.id;
  const minute = await group('合成按分钟类');
  const clock = await group('合成按钟类');
  const loose = await group('合成没归板块类');
  const add = (name: string, roomGroupId: number, category: string, durationMinutes: number) =>
    addItem(ctx, { name, category, roomGroupId, technicianRequired: true, durationMinutes, prices: { professional: PRICE, premium: 50_000 } });
  item.minute = await add('合成分钟六十', minute, '合成按分钟类', 60);
  item.minuteDouble = await add('合成分钟九十', minute, '合成按分钟类', 90);
  item.clock = await add('合成按钟九十', clock, '合成按钟类', 90);
  item.clockSingle = await add('合成按钟六十', clock, '合成按钟类', 60);
  item.loose = await add('合成没归九十', loose, '合成没归板块类', 90);

  techId = await addTechnician(ctx, { techNo: NO, name: '合成技师', gender: 'female', grade: 'professional', kind: 'SPA' });
  expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${techId}/state`, { action: 'sign_in' })).status).toBe(200);
  const hired = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/staff', { username: 'overtime_tech', displayName: '合成技师', position: 'wellness.staff', password: PASSWORD });
  expect(hired.status, JSON.stringify(hired.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE id = ${hired.body.id}`;
  techCookie = await login(ctx.app, 'overtime_tech');
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/technician-admin/technicians/${techId}/staff`, { staffId: hired.body.id })).status).toBe(200);
  const bound = await ctx.app.inject({ method: 'POST', url: '/api/tech-mobile/device/bind', headers: { cookie: techCookie, [TECH_MOBILE_DEVICE_HEADER]: 'tm-dev-overtime-01' }, payload: {} });
  expect(bound.statusCode, bound.body).toBe(200);

  rules = {
    base: { kind: 'fixed', perClock: { professional: 5001, premium: 6000 } },
    designatedBonus: 0,
    callBonus: 3000,
    items: {},
    perMinute: {
      boards: [
        { key: 'min', name: '分钟板块', professional: 190, premium: 210 },
        { key: 'clk', name: '按钟板块', unit: 'clock', professional: 15_000, premium: 18_000 },
      ],
      categoryIds: { [String(minute)]: 'min', [String(clock)]: 'clk' },
      categories: {},
      items: {},
    },
  };
  // 2026-12-15 到这次之前保存的都是这一种（calcVersion 2）
  await ctx.sql`
    INSERT INTO commission_rule_versions (rules, note, effective_at, store_id)
    VALUES (${ctx.sql.json({ ...rules, calcVersion: 2 } as never)}, '旧算法', now() - interval '1 minute', 1)`;
  date = (await api<ClockroomBoard>(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body.businessDate;
}, 90_000);
afterAll(async () => ctx?.close());

describe('旧算法那一版（以前保存的）结的账', () => {
  test('照旧不封顶、加单钟照一整钟；重新保存规则以后才换新算法，已结账的一分不变', async ({ step }) => {
    await step('拖 600 分钟 ¥1,140；分两次加单钟 ¥450', async () => {
      const a = await minuteClock(600);
      expect(a.money).toBe(114_000);
      old.overtime = { visitId: a.visitId, id: a.id, checkoutId: a.paid.id };
      const b = await clockWith(item.clock, [
        ['single', 20_000],
        ['single', 20_000],
      ]);
      expect(b.money).toBe(45_000);
      old.halves = { visitId: b.visitId, checkoutId: b.paid.id };
      old.total = (await earned()).settled;
      // 下一版的生效时刻要晚于这两张结账单
      await new Promise((r) => setTimeout(r, 20));
    });
    await step('店主重新保存一次：内容不变，只换成新算法，已经结了的一分不变', async () => {
      const saved = await api<CommissionSettings>(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/commission', { rules: { ...rules, calcVersion: 2 }, note: '重新保存' });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect(saved.body.current.rules.calcVersion).toBe(3);
      expect(saved.body.history.map((v) => v.rules.calcVersion)).toEqual([3, 2]);
      expect((await earned()).settled).toBe(old.total);
    });
  });
});

describe('按分钟板块：超时最多算到计划 + 10 分钟（JD2）', () => {
  test('拖着不点下钟的封顶，没超时、提前下钟、没上钟就结账、暂停的照旧', async ({ step }) => {
    await step('60 分钟的项目 600 分钟才点下钟：算 70 分钟，计算式写明为什么', async () => {
      const s = await minuteClock(600);
      expect(s.money).toBe(70 * 190);
      expect(s.formula).toContain('70 分钟 × ¥1.90');
      expect(s.formula).toContain('实际 600 分钟，最多算到计划 60 + 10 分钟');
      // 反结账正负相抵，回到未结账预估还是这个数；再结一次照新算法
      const before = await earned();
      await voidCheckout(s.paid.id);
      const back = await earned();
      expect({ settled: back.settled - before.settled, pending: back.pending - before.pending }).toEqual({ settled: -70 * 190, pending: 70 * 190 });
      await pay(s.visitId);
      expect((await earned()).settled).toBe(before.settled);
    });
    await step('没点下钟、客人在店里待到 300 分钟才结账：自动收尾也封顶', async () => {
      const before = await earned();
      const s = await serve(item.minute);
      await served(s.id, 300);
      await pay(s.visitId);
      expect((await earned()).settled - before.settled).toBe(70 * 190);
    });
    await step('没超时的、超一点点的、提前下钟的都照实际分钟，计算式不多写', async () => {
      for (const m of [60, 69, 70, 45]) {
        const s = await minuteClock(m);
        expect(s.money).toBe(m * 190);
        expect(s.formula).not.toContain('最多算到');
      }
    });
    await step('暂停的时间不算：在房里 120 分钟、暂停 60 分钟，算 60 分钟', async () => {
      expect((await minuteClock(120, 60)).money).toBe(60 * 190);
    });
    await step('没上钟就结账照旧记 0 分钟；负责人补录的分钟照填的算', async () => {
      const before = await earned();
      const s = await serve(item.minute, { start: false });
      await pay(s.visitId, { confirmUnstarted: [s.sessionNo] });
      expect((await earned()).settled).toBe(before.settled);
      expect((await adjust(s.id, 90, { reason: '客人做了 90 分钟，技师忘了点上钟' })).status).toBe(200);
      expect((await earned()).settled - before.settled).toBe(90 * 190);
    });
    await step('加了钟的按加钟以后的计划封顶：90 + 半个 45，300 分钟才下钟算 145 分钟', async () => {
      const s = await clockWith(item.minuteDouble, [['single', 20_000]], { minutes: 300 });
      expect(s.lines.reduce((n, l) => n + l.minutes!, 0)).toBe(145);
      expect(s.money).toBe(145 * 190);
    });
  });
});

describe('超时钟单由负责人改小时长（JD2）', () => {
  test('只能改小、不低于计划；新旧规则的钟单都能改；没超时的不能改', async ({ step }) => {
    await step('旧算法结的那张 600 分钟：列在「超时」里，改成 60 分钟，四处一起变成 ¥114', async () => {
      const list = await adjustList();
      expect(list.rows.every((r) => r.originalMinutes === 0)).toBe(true);
      expect(list.overrunRows.find((r) => r.sessionId === old.overtime.id)).toMatchObject({ plannedMinutes: 60, originalMinutes: 600, settled: true, latestAdjustment: null });

      const before = await earned();
      const clientKey = randomUUID();
      const first = await adjust(old.overtime.id, 60, { clientKey });
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      expect(first.body).toMatchObject({ originalMinutes: 600, adjustedMinutes: 60 });
      const after = await earned();
      expect(after.settled - before.settled).toBe((60 - 600) * 190);
      expect(after.lines.find((l) => Number(l.sessionId) === old.overtime.id)!.formula).toContain('实际 600 分钟，已改为 60 分钟');

      // 超时重提原样拿回同一条；同一个编号换了分钟拒绝
      expect((await adjust(old.overtime.id, 60, { clientKey })).body.id).toBe(first.body.id);
      expect(errCode(await adjust(old.overtime.id, 65, { clientKey }))).toBe('IDEMPOTENCY_CONFLICT');
    });
    await step('不能低于计划、不能改大；改错了能改回实际的分钟', async () => {
      const before = await earned();
      const s = await minuteClock(200);
      for (const m of [59, 200, 201]) {
        const r = await adjust(s.id, m);
        expect({ m, status: r.status, code: errCode(r) }).toEqual({ m, status: 422, code: 'DURATION_OUT_OF_RANGE' });
      }
      // 新算法已经封到 70 分钟：改成 100 不会反而多出来，改成 65 才少
      expect((await adjust(s.id, 100)).status).toBe(200);
      expect((await earned()).settled - before.settled).toBe(70 * 190);
      expect((await adjust(s.id, 65)).status).toBe(200);
      expect((await earned()).settled - before.settled).toBe(65 * 190);
      expect((await adjust(s.id, 200)).status).toBe(200);
      expect((await earned()).settled - before.settled).toBe(70 * 190);
    });
    await step('没到下钟超时的、提前下钟的、还没下钟的不能改，也不列出来；没有权限的改不了', async () => {
      const close = await minuteClock(69);
      const early = await minuteClock(40);
      for (const s of [close, early]) expect(errCode(await adjust(s.id, 60))).toBe('SESSION_NOT_ZERO_MINUTE');
      const ids = (await adjustList()).overrunRows.map((r) => r.sessionId);
      expect(ids).not.toContain(close.id);
      expect(ids).not.toContain(early.id);
      const open = await serve(item.minute);
      await served(open.id, 300);
      expect(errCode(await adjust(open.id, 60))).toBe('SESSION_NOT_DONE');
      expect((await adjust(old.overtime.id, 60, { cookie: ctx.clerk })).status).toBe(403);
      await pay(open.visitId);
    });
  });
});

describe('双钟项目加单钟：按钟固定的算半钟（JD3）', () => {
  test('加单钟两次与加双钟一次一样多，扩钟奖励、没归板块的同样；上钟数不动', async ({ step }) => {
    const twice: ['single' | 'double', number][] = [
      ['single', 20_000],
      ['single', 20_000],
    ];
    await step('按钟板块 ¥150 一钟：都是 ¥300，明细数量、上钟数照旧', async () => {
      const a = await clockWith(item.clock, [['double', PRICE]]);
      const b = await clockWith(item.clock, twice);
      expect([a.money, b.money]).toEqual([30_000, 30_000]);
      expect(b.paid.totalAmount).toBe(a.paid.totalAmount);
      expect(b.lines.map((l) => l.quantity)).toEqual([1, 1, 1]);
      expect([a.clocks, b.clocks]).toEqual([2, 3]);
      expect(b.lines[1]!.formula).toBe('0.5 钟 × ¥150.00（按钟板块 · 专业）= ¥75.00（加单钟算半钟）');
      expect(b.lines[0]!.formula).toBe('1 钟 × ¥150.00（按钟板块 · 专业）= ¥150.00');
    });
    await step('扩钟奖励 ¥30 一钟：都是 ¥360', async () => {
      expect((await clockWith(item.clock, [['double', PRICE]], { callType: 'call' })).money).toBe(36_000);
      expect((await clockWith(item.clock, twice, { callType: 'call' })).money).toBe(36_000);
    });
    await step('没归板块的每钟固定 ¥50.01：加一次单钟 ¥25.01（四舍五入到分）', async () => {
      const s = await clockWith(item.loose, [['single', 20_000]]);
      expect(s.lines.map((l) => l.base)).toEqual([5001, 2501]);
    });
    await step('单钟项目整个再加一次（也记加单钟）：付的是全价，照一整钟', async () => {
      expect((await clockWith(item.clockSingle, [['single', PRICE]])).money).toBe(30_000);
    });
    await step('按分钟板块的加单钟照分钟算，不再折半；扩钟奖励那份算半钟', async () => {
      expect((await clockWith(item.minuteDouble, [['single', 20_000]], { minutes: 135 })).money).toBe(135 * 190);
      expect((await clockWith(item.minuteDouble, [['single', 20_000]], { minutes: 135, callType: 'call' })).money).toBe(135 * 190 + 3000 + 1500);
    });
  });
});

describe('历史版本', () => {
  test('新算法用了一阵以后，旧算法结的账照旧；反结账正负相抵，再结一次才按新算法', async () => {
    const before = await earned();
    await voidCheckout(old.halves.checkoutId);
    const back = await earned();
    expect({ settled: back.settled - before.settled, pending: back.pending - before.pending }).toEqual({ settled: -45_000, pending: 30_000 });
    // 改小过时长的那一张：冲回的也按改过的分钟，正负相抵
    await voidCheckout(old.overtime.checkoutId);
    expect((await earned()).settled - back.settled).toBe(-60 * 190);
    await pay(old.halves.visitId);
    expect((await earned()).settled - back.settled).toBe(-60 * 190 + 30_000);
  });
});
