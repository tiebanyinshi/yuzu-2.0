// 2026-12-04 收银需求清单（第二份）团队两条：
//   · 10：团队手牌入场后，下单、买单的地方看得到完整的团队套餐和备注（GET /api/frontdesk/visits/:id/team）；
//   · 12：主手牌不能撇下团里还在店的人单独结（TEAM_MASTER_LAST；默认做法，待店主确认），团员能单独结，一起勾上能结
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { teamPayText, type GroupBookingDetail, type GroupPackage, type VisitTeamCard } from '@shared/group-reception';
import { api, setup, type TestContext } from './helpers';
import { checkoutPreview } from './desk-kit';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'T', from: 1, to: 6, width: 3, zone: 'male' })).status).toBe(200);
}, 60_000);
afterAll(async () => ctx?.close());

const team = async (visitId: number) => (await api<{ team: VisitTeamCard | null }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}/team`)).body.team;

test('团队手牌的套餐与备注', async ({ step }) => {
  await step('团队的牌：团队名、套餐、谁付什么、备注、主手牌；不是团队的牌为 null', async () => {
    const pkgs = await api<GroupPackage[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', {
      code: 'TC-1',
      name: '团建套餐',
      defaultPayMode: 'partial_self',
      rules: { coverTicket: true, includedCategories: ['洗浴'] },
      perPersonPriceCents: 19800,
      note: '含自助餐一次',
    });
    expect(pkgs.status, JSON.stringify(pkgs.body)).toBe(200);
    const pkg = pkgs.body.find((p) => p.code === 'TC-1')!;
    const today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
    const b = await api<GroupBookingDetail>(ctx.app, ctx.owner, 'POST', '/api/group-bookings', {
      clientKey: randomUUID(),
      businessDate: today,
      teamName: '柚子团建',
      leaderName: '王总',
      expectedCount: 3,
      packageId: pkg.id,
      specialRequirements: '不吃辣，十点前离场',
    });
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    const issued = await api<{ visits: { id: number; tagCode: string }[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: ['T001', 'T002'].map((tagCode) => ({ tagCode, zone: 'male' })),
      groupBookingId: b.body.id,
    });
    expect(issued.status, JSON.stringify(issued.body)).toBe(201);
    const [master, member] = issued.body.visits;
    const m = await team(master!.id);
    expect(m).toMatchObject({
      teamName: '柚子团建',
      bookingNo: b.body.bookingNo,
      leaderName: '王总',
      packageName: '团建套餐',
      packageNote: '含自助餐一次',
      perPersonPriceCents: 19800,
      payMode: 'partial_self',
      coverTicket: true,
      coveredCategories: ['洗浴'],
      specialRequirements: '不吃辣，十点前离场',
      masterTagCode: 'T001',
      isMaster: true,
    });
    expect(await team(member!.id)).toMatchObject({ isMaster: false, masterTagCode: 'T001' });
    expect(teamPayText(m!)).toBe('门票、洗浴挂主手牌 T001；其余自付');

    const solo = await api<{ visits: { id: number }[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'T005', zone: 'male' }] });
    expect(await team(solo.body.visits[0]!.id)).toBeNull();
  });
  await step('全部挂主一句话', () => {
    expect(teamPayText({ payMode: 'all_master', coverTicket: true, coveredCategories: [], coveredItems: [], selfPayItems: [], masterTagCode: 'A1' })).toBe('全部挂主手牌 A1');
    expect(teamPayText({ payMode: 'partial_self', coverTicket: false, coveredCategories: [], coveredItems: ['足疗'], selfPayItems: ['烟'], masterTagCode: null })).toBe('足疗挂主手牌；烟与其余自付');
  });
});

describe('主手牌最后结（收银需求 12）', () => {
  const preview = (ids: number[]) => checkoutPreview<{ totalAmount: number; lineDiscountAmount?: number }>(ctx, ids);
  const checkoutOnly = async (ids: number[]) => {
    const p = await preview(ids);
    return api<{ error?: { code: string } }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: ids,
      expectedTotal: p.totalAmount,
      payments: [{ method: 'cash', amount: p.totalAmount - (p.lineDiscountAmount ?? 0) }],
    });
  };

  it('主手牌单独结被拦；团员单独结照常；剩下主手牌一个人时能结', async () => {
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
    const today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
    const b = await api<GroupBookingDetail>(ctx.app, ctx.clerk, 'POST', '/api/group-bookings', {
      clientKey: randomUUID(),
      source: 'walkin',
      businessDate: today,
      teamName: '主牌最后',
      leaderName: '李',
      expectedCount: 3,
    });
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    const issued = await api<{ visits: { id: number }[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: ['T003', 'T004', 'T006'].map((tagCode) => ({ tagCode, zone: 'male' })),
      groupBookingId: b.body.id,
    });
    expect(issued.status, JSON.stringify(issued.body)).toBe(201);
    const [master, m1, m2] = issued.body.visits.map((v) => v.id);
    const r = await checkoutOnly([master!]);
    expect(r.status).toBe(409);
    expect(r.body.error?.code).toBe('TEAM_MASTER_LAST');
    expect((await checkoutOnly([master!, m1!])).body.error?.code).toBe('TEAM_MASTER_LAST');
    expect((await checkoutOnly([m1!])).status).toBe(200);
    expect((await checkoutOnly([master!, m2!])).status).toBe(200);
  });
});
