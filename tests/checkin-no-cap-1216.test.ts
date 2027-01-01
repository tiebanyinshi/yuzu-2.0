// 店主 2026-12-16「发卡台一次只能发 12 张手牌的限制要取消」（docs/FRONTLINE_FRONTDESK_API.md 第 1 项，FD-5）：
//   · 接待发牌一次不再限 12 位：散客一单、团队一批都一次提交，发出去是同一组；
//   · 一次提交要么全发、要么全不发：其中一张牌被占了，整单都不发，并说是哪一张；
//   · 上限只挡异常的大请求：MAX_CHECKIN_GUESTS（= 团队人数上限 500），超过 400；每位都写满称呼、预约技师也收得下（请求体超过全局的 64 KB）。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { MAX_CHECKIN_GUESTS, type CheckinResult } from '@shared/frontdesk';
import { MAX_BOOKED_TECH } from '@shared/frontdesk-v8223';
import { MAX_GROUP_SIZE, type GroupBookingDetail } from '@shared/group-reception';
import { MAX_GUESTS } from '../src/client/features/frontline/issueDeskModel';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;

type Guest = { tagCode: string; zone: 'male' | 'female'; guestLabel?: string; bookedTechnician?: string };
const codes = (prefix: string, from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `${prefix}${String(from + i).padStart(3, '0')}`);
const checkin = (guests: Guest[], extra: object = {}) =>
  api<CheckinResult & { error: { code: string; message: string; details?: { code?: string } } }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests,
    ...extra,
  });
const openOn = async (tagCodes: string[]) =>
  Number(
    (
      await ctx.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM visits v JOIN hand_tags t ON t.id = v.tag_id WHERE v.status = 'open' AND t.code IN ${ctx.sql(tagCodes)}`
    )[0]!.n,
  );

beforeAll(async () => {
  ctx = await setup();
  // 团队那一步取「今天」再建当天的预订、发牌：营业日切换点挪开，整个文件跑完也碰不到切换
  await pinBusinessDayAwayFromNow(ctx);
  // 男宾 N001–N500、女宾 W001–W030（tags/batch 一次最多 500 张）
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'N', from: 1, to: 500, width: 3, zone: 'male' })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'W', from: 1, to: 30, width: 3, zone: 'female' })).status).toBe(200);
}, 60_000);
afterAll(async () => ctx?.close());

test('发卡台一次发牌不限 12 张', async ({ step }) => {
  await step('上限 = 团队人数上限：一个团一批发得完；发卡台按同一个数分批（不再是 12）', () => {
    expect(MAX_CHECKIN_GUESTS).toBeGreaterThanOrEqual(MAX_GROUP_SIZE);
    expect(MAX_GUESTS).toBe(MAX_CHECKIN_GUESTS);
  });

  await step('散客一单男 20 + 女 10，一次发出：30 张都在同一组', async () => {
    const male = codes('N', 1, 20);
    const female = codes('W', 1, 10);
    const r = await checkin([...male.map((tagCode) => ({ tagCode, zone: 'male' as const })), ...female.map((tagCode) => ({ tagCode, zone: 'female' as const }))]);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.visits.map((v) => v.tagCode)).toEqual([...male, ...female]);
    expect(r.body.groupNo).not.toBeNull();
    const groups = await ctx.sql<{ groupId: number | null }[]>`
      SELECT DISTINCT v.group_id FROM visits v WHERE v.id IN ${ctx.sql(r.body.visits.map((v) => v.id))}`;
    expect(groups).toHaveLength(1);
    expect(groups[0]!.groupId).not.toBeNull();
    // 发完当场放进发卡台的看板要用（2027-01-01）：哪一组、哪张账单、几点发的，回话里就有
    const rows = await ctx.sql<{ billId: number; groupId: number; checkedInAt: string }[]>`
      SELECT v.bill_id, v.group_id, v.checked_in_at FROM visits v WHERE v.id IN ${ctx.sql(r.body.visits.map((v) => v.id))} ORDER BY v.id`;
    expect(r.body.visits.map(({ billId, groupId, checkedInAt }) => ({ billId, groupId, checkedInAt }))).toEqual([...rows]);
  });

  await step('一单 20 位、其中一张已在店：整单不发，说是哪一张', async () => {
    const list = codes('N', 21, 40);
    const busy = list[13]!;
    expect((await checkin([{ tagCode: busy, zone: 'male' }])).status).toBe(201);
    const r = await checkin(list.map((tagCode) => ({ tagCode, zone: 'male' as const })));
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.error.code).toBe('TAG_OCCUPIED');
    expect(r.body.error.details?.code).toBe(busy);
    expect(await openOn(list.filter((c) => c !== busy))).toBe(0);
  });

  await step('团队预订 25 人一批发 25 张：都进这个团', async () => {
    const today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
    const b = await api<GroupBookingDetail>(ctx.app, ctx.clerk, 'POST', '/api/group-bookings', {
      clientKey: randomUUID(),
      source: 'walkin',
      businessDate: today,
      teamName: '一批发完',
      leaderName: '甲',
      expectedCount: 25,
    });
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    const list = codes('N', 41, 65);
    const r = await checkin(
      list.map((tagCode) => ({ tagCode, zone: 'male' as const })),
      { groupBookingId: b.body.id },
    );
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.visits).toHaveLength(25);
    const d = (await api<GroupBookingDetail>(ctx.app, ctx.clerk, 'GET', `/api/group-bookings/${b.body.id}`)).body;
    expect(d.issuedCount).toBe(25);
  });

  await step(`超过 ${MAX_CHECKIN_GUESTS} 位 400，一张都不发`, async () => {
    const list = [...codes('N', 66, 500), ...codes('W', 11, 30)];
    const over = Array.from({ length: MAX_CHECKIN_GUESTS + 1 - list.length }, (_, i) => `X${String(i + 1).padStart(3, '0')}`);
    const guests = [...list.map((tagCode) => ({ tagCode, zone: (tagCode.startsWith('W') ? 'female' : 'male') as 'male' | 'female' })), ...over.map((tagCode) => ({ tagCode, zone: 'male' as const }))];
    expect(guests).toHaveLength(MAX_CHECKIN_GUESTS + 1);
    const r = await checkin(guests);
    expect(r.status, JSON.stringify(r.body)).toBe(400);
    expect(JSON.stringify(r.body)).toContain(`一次最多接待 ${MAX_CHECKIN_GUESTS} 位客人`);
    expect(await openOn(list)).toBe(0);
  });

  await step('一单发满剩下的 455 张、每位写满称呼和预约技师：请求体超过 64 KB 也收', async () => {
    const list = [...codes('N', 66, 500), ...codes('W', 11, 30)];
    const guests = list.map((tagCode) => ({
      tagCode,
      zone: (tagCode.startsWith('W') ? 'female' : 'male') as 'male' | 'female',
      guestLabel: '柚'.repeat(16),
      bookedTechnician: '技'.repeat(MAX_BOOKED_TECH),
    }));
    expect(Buffer.byteLength(JSON.stringify({ clientKey: randomUUID(), guests }))).toBeGreaterThan(64 * 1024);
    const r = await checkin(guests);
    expect(r.status, JSON.stringify(r.body).slice(0, 500)).toBe(201);
    expect(r.body.visits).toHaveLength(list.length);
    expect(await openOn(list)).toBe(list.length);
  });
});
