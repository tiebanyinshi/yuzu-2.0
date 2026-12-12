// 团队接待（8.3.38 迁移 820 / 821、8.3.39 迁移 822 / 823）带单回退到 8.3.37（docs/rollback/820–823）：
// 测试会话 8.3.38 验收时实测了回退 821→820（4 个在店来访、4 张账单与日结合计一致），建议保留带单回退断言，8.3.40 补成用例：
//   · 在店的团队（主手牌、成员挂了账、有一位先离场、负责人签了字）、一张普通来访已结账：按 823、822、821、820 的顺序回退以后，
//     来访、账单、结账收款的原字段与合计照旧；同行组照旧在（变成普通的同行组），团队预订、签字、离场记录随回退删掉；
//   · 离场的时刻、经办人与 team_leave 操作编号随回退删掉（8.3.41 补断言，8.3.39 验收）；
//   · 再升级回来：迁移照常、自检全过，团队关联不恢复（回退前先停服务、备份、导出留底，docs/CASHIER_V8326.md 第 31 节）；
//     团里的人照常一起结账（先离场那位的门票照旧计到离场那一刻）。
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CheckoutPreview } from '@shared/checkout';
import type { GroupBookingDetail } from '@shared/group-reception';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { api, setup, TEST_DB, type TestContext } from './helpers';
import { UPGRADE_TEST_TIMEOUT } from './upgrade-timeout';

const ROLLBACK = new URL('../docs/rollback/', import.meta.url);
// 收银台改版 ⑥（迁移 939 / 940）的预授权、超额预警、负责人回来另发的牌都挂在团队预订与同行组上：回到 8.3.37 要先回退它们；
// 团队套餐成交价（迁移 874 / 875）的每人成交价、保底人数、附加优惠也加在团队预订与套餐上，结账要读（第二期起），一并先回退
const DOWN = [
  '940_team_revamp_validate',
  '939_team_revamp',
  '875_group_deal_price_validate',
  '874_group_deal_price',
  '823_team_leave_validate',
  '822_team_leave',
  '821_group_reception_validate',
  '820_group_reception',
];
let ctx: TestContext;
let one: Sql;
let fruit = 0;

const charge = async (visitId: number, expectedTotal: number) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId: fruit, quantity: 1 }], expectedTotal });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const settle = async (ids: number[]) => {
  const p = (await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${ids.join(',')}`)).body;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: ids,
    expectedTotal: p.totalAmount,
    payments: [{ method: 'cash', amount: p.totalAmount - (p.lineDiscountAmount ?? 0) }],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const checks = async () => {
  const fd = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { ok: boolean; label: string; detail: string }[];
  for (const c of fd) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};
/** 8.3.37 就有的列：回退前后要一样 */
const snapshot = async () => ({
  visits: await ctx.sql`
    SELECT id, visit_no, bill_id, status, tag_id, group_id, checked_in_at::text, ticket_end_at::text, bill_locked_at::text, closed_at::text FROM visits ORDER BY id`,
  groups: await ctx.sql`SELECT id FROM visit_groups ORDER BY id`,
  bills: await ctx.sql`SELECT id, bill_no, status, amount_cents, line_count FROM bills ORDER BY id`,
  lines: await ctx.sql`SELECT id, bill_id, name, amount FROM bill_lines ORDER BY id`,
  // 日结用的收款合计
  paid: await ctx.sql`SELECT p.method, sum(p.amount)::bigint AS amount FROM checkout_payments p JOIN checkouts c ON c.id = p.checkout_id WHERE c.status = 'settled' GROUP BY p.method ORDER BY p.method`,
});
/** 团队离场的操作编号（822 回退时一并删掉，8.3.39 验收） */
const leaveKeys = async () => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM idempotency_keys WHERE op_type = 'team_leave'`)[0]!.n;
const gone = async () =>
  (
    await ctx.sql<{ bookings: string | null; packages: string | null; signatures: string | null; leftCol: number; bookingCol: number; versions: number }[]>`
      SELECT to_regclass('group_bookings')::text AS bookings, to_regclass('group_packages')::text AS packages, to_regclass('visit_signatures')::text AS signatures,
             (SELECT count(*)::int FROM information_schema.columns WHERE table_name = 'visits' AND column_name = 'team_left_at') AS left_col,
             (SELECT count(*)::int FROM information_schema.columns WHERE table_name = 'visits' AND column_name = 'group_booking_id') AS booking_col,
             (SELECT count(*)::int FROM schema_migrations WHERE version >= '820' AND version < '824') AS versions`
  )[0]!;

beforeAll(async () => {
  ctx = await setup();
  // 回滚脚本自带 BEGIN … COMMIT：postgres.js 只在单连接时放行
  one = createSql(TEST_DB, { max: 1 });
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 10, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '回退果盘', category: '饮品', price: 8800 });
  fruit = a.body.items.find((i: { name: string }) => i.name === '回退果盘').id;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
}, 60_000);
afterAll(async () => {
  await one?.end({ timeout: 5 });
  await ctx?.close();
});

describe('团队接待带单回退到 8.3.37', () => {
  it(
    '在店团队与已结账的单：回退后来访、账单、收款合计照旧，团队记录删掉；再升级自检全过、团队关联不恢复、照常一起结账',
    async () => {
      const today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
      const b = await api<GroupBookingDetail>(ctx.app, ctx.owner, 'POST', '/api/group-bookings', {
        clientKey: randomUUID(),
        businessDate: today,
        leaderName: '负责人',
        teamName: '回退团',
        expectedCount: 3,
      });
      expect(b.status, JSON.stringify(b.body)).toBe(200);
      const signed = await api<GroupBookingDetail>(ctx.app, ctx.clerk, 'POST', `/api/group-bookings/${b.body.id}/signatures`, {
        clientKey: randomUUID(),
        signerName: '吴',
        width: 600,
        height: 200,
        path: 'M10 10 L20 20 L30 25.5',
      });
      expect(signed.status, JSON.stringify(signed.body)).toBe(200);
      const r = await api<{ visits: { id: number; tagCode: string }[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
        clientKey: randomUUID(),
        guests: ['K001', 'K002', 'K003'].map((tagCode) => ({ tagCode, zone: 'male' })),
        groupBookingId: b.body.id,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      const [master, left, stay] = r.body.visits.map((v) => v.id) as [number, number, number];
      await charge(left, 8800);
      await charge(stay, 8800);
      const lv = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${left}/team-leave`, { clientKey: randomUUID() });
      expect(lv.status, JSON.stringify(lv.body)).toBe(200);
      // 一张普通来访：挂账、结账
      const solo = await api<{ visits: { id: number }[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'K010', zone: 'male' }] });
      expect(solo.status).toBe(201);
      await charge(solo.body.visits[0]!.id, 8800);
      await settle([solo.body.visits[0]!.id]);
      await checks();
      const before = await snapshot();
      expect(await leaveKeys()).toBe(1);
      expect(before.visits.filter((v) => v.status === 'open')).toHaveLength(3);
      expect(before.groups).toHaveLength(1);

      for (const m of DOWN) await one.unsafe(await readFile(new URL(`${m}.down.sql`, ROLLBACK), 'utf8'));
      expect(await gone()).toEqual({ bookings: null, packages: null, signatures: null, leftCol: 0, bookingCol: 0, versions: 0 });
      expect(await snapshot()).toEqual(before);
      // 离场的时刻、经办人与操作编号随回退删掉，门票计到的时间与锁单留着（上面的快照）：回退前先导出离场明细与待结清单（第 31 节）
      expect(await leaveKeys()).toBe(0);

      // 再升级回来：迁移照常、自检全过；团队关联不恢复（团队预订、签字、主手牌、离场记录都没了），原字段照旧
      expect(await migrate(ctx.sql)).toEqual([...DOWN].reverse().map((m) => `${m}.sql`));
      await checks();
      expect(await snapshot()).toEqual(before);
      const [g] = await ctx.sql<{ bookings: number; signatures: number; linked: number; left: number }[]>`
        SELECT (SELECT count(*)::int FROM group_bookings) AS bookings, (SELECT count(*)::int FROM visit_signatures) AS signatures,
               (SELECT count(*)::int FROM visits WHERE group_booking_id IS NOT NULL) + (SELECT count(*)::int FROM visit_groups WHERE master_visit_id IS NOT NULL) AS linked,
               (SELECT count(*)::int FROM visits WHERE team_left_at IS NOT NULL) AS left`;
      expect(g).toEqual({ bookings: 0, signatures: 0, linked: 0, left: 0 });
      // 团里的人照常一起结账
      await settle([master, left, stay]);
      const st = await ctx.sql<{ status: string }[]>`SELECT status FROM visits WHERE id IN ${ctx.sql([master, left, stay])}`;
      expect(st.map((s) => s.status)).toEqual(['settled', 'settled', 'settled']);
      await checks();
    },
    UPGRADE_TEST_TIMEOUT,
  );
});
