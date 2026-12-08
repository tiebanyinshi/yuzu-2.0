// 迁移 017（R1.2）与 047（v0.7.26 / M50、M81）的升级用例，共用旧库准备（8.3.62，测试会话提议；原 upgrade-ticket-extension-defaults.test.ts 并进来）：
//   每次升级都从 017 之前（016）的旧库开始，写入 017 要核对的旧数据，用 helpers 的 migrateBefore 照 migrate 的做法升到 047 之前，
//   写入 047 要核对的旧数据（v0.7.24 / v0.7.25 导入的 QY-041、QY-004），再用 migrate 升到最新。两份迁移的旧数据都照旧从各自的
//   旧版本一路升到最新，断言没变；两边各升各的时一共 3 + 6 次升级，合起来 3 次。
//
// R1.2 · 迁移 017 升级：
//   · 撤销与反结账时限仍是「不限」的改为 48 小时、跳档宽限仍是 0 的改为 15 分钟（店主 2026-10-29 签认），
//     手动调过的不动；没有设置过的按代码默认值（48 小时、15 分钟、收款前必须先开班）；
//   · 反结账退款的交班口径只用于升级之后开的班次：升级时已有的班次（含仍未交班的）里做的反结账仍只列提醒、不扣现金，
//     原单也不计入收款时的班次；之后开的班次里做的反结账扣减现金，原单仍算在收款时的班次。几个班次合起来对得上。
// 8.3.40（测试会话提议合并重复的建库准备）：旧库用 helpers 的 schemaBefore；「没有设置过的按代码默认值」不再单独升一次，
//   并进反结账口径那一次升级（那次升级前没写过这几项设置）核对，升级次数 4 → 3。
//
// 迁移 047（v0.7.26：浴票延迟的默认分钟数，PENDING_DECISIONS M50 店主 2026-11-04 定）升级：
//   · 已经导入、还没人动过的 QY-004（浴票延迟、草稿、版本 1、起点 L1·尊、没填分钟数）补上默认——
//     L1·初 起 30 分钟，各档阶表与导入清单的 TICKET_EXTENSION_DEFAULT_ROWS 一样（每一档初 30、享 60、尊 90），仍是草稿、版本 1；
//   · 改过的（版本 2）不动；没导入清单的库不新建 QY-004。
// 同一个迁移里 QY-041 同行优惠（M81）：没人动过的草稿补上「同行的门票」、同行 1 位、L6·初 起 2 位，不填折扣（发布不了）；
//   改过的（版本 2 或填了适用明细）不动；别的折扣类不加同行几位。

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { businessDateOf } from '../src/shared/business-date';
import { benefitQuantity, TICKET_EXTENSION_DEFAULT_ROWS, type TierQuantity } from '../src/shared/benefits';
import { buildApp } from '../src/server/app';
import { hashPassword } from '../src/server/auth/password';
import { loadConfig } from '../src/server/config';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { loadFrontdeskRules } from '../src/server/modules/frontdesk/common';
import { loadSettings } from '../src/server/modules/settings';
import { api, login, PASSWORD, TEST_DB, migrateBefore, migrationsFrom, schemaBefore, skipPositionPrompt } from './helpers';

const H = 3_600_000;
/** 每次升级在 beforeAll 里做：钩子的默认时限（60 秒）照升级用例单条的时限放宽（tests/upgrade-timeout.ts） */
const HEAVY = 120_000;
let sql: Sql;
let app: FastifyInstance | undefined;

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await app?.close();
  await sql.end({ timeout: 5 });
});

/**
 * 从 016 的旧库升级到最新：at016 写入 017 要核对的旧数据，升到 047 之前后 at046 写入 047 要核对的旧数据。
 * 两段应用的迁移接起来就是从 017 起的全部迁移（升级的边界不变）。
 */
async function upgradeFrom016(at016: () => Promise<unknown>, at046: () => Promise<unknown>) {
  await schemaBefore(sql, '017_r1_funds.sql');
  await at016();
  const first = await migrateBefore(sql, '047_membership_finish.sql');
  await at046();
  const rest = await migrate(sql);
  expect(rest[0]).toBe('047_membership_finish.sql');
  expect([...first, ...rest]).toEqual(migrationsFrom('017_r1_funds.sql'));
  await skipPositionPrompt(sql);
}

/** 016 时期店主保存过的设置（001、004 等迁移已经写入了一些默认设置：按升级前保存过的值覆盖） */
async function saveSettings(settings: Record<string, unknown>) {
  for (const [key, value] of Object.entries(settings)) {
    await sql`
      INSERT INTO settings (key, value) VALUES (${key}, ${value === null ? sql`'null'::jsonb` : sql.json(value as never)})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  }
}

/** v0.7.25 导入（或 045 改过类别）的 QY-004：浴票延迟、草稿、起点 L1·尊、没填分钟数 */
const insertQy004 = (version: number, quantity: number | null = null) => sql`
  INSERT INTO benefits (code, name, category, start_grade, start_tier, quantity, version, content)
  VALUES ('QY-004', '浴票延迟', 'extension', 1, 2, ${quantity}, ${version}, '浴票延迟：初阶30分钟、享阶1小时、尊阶1.5—2小时。')`;

type Row = { status: string; version: number; startGrade: number; startTier: number; quantity: number | null; tierQuantities: TierQuantity[] };
const qy004 = async () =>
  (
    await sql<Row[]>`
      SELECT status, version, start_grade, start_tier, quantity, tier_quantities FROM benefits WHERE code = 'QY-004'`
  )[0]!;

/** v0.7.24 导入的 QY-041：折扣类、草稿、起点 L3·初、没填适用明细与折扣 */
const insertQy041 = (version: number, discountTarget: string | null = null) => sql`
  INSERT INTO benefits (code, name, category, start_grade, start_tier, quantity, version, discount_target, content)
  VALUES ('QY-041', '同行优惠', 'discount', 3, 0, NULL, ${version}, ${discountTarget}, '高档可带1人、最高档可带2人享同行礼遇的规划。')`;
type CompanionRow = { status: string; version: number; discountTarget: string | null; quantity: number | null; companionCount: number | null; companionCounts: TierQuantity[] };
const qy041 = async () =>
  (
    await sql<CompanionRow[]>`
      SELECT status, version, discount_target, quantity, companion_count, companion_counts FROM benefits WHERE code = 'QY-041'`
  )[0]!;

describe('升级一：都是旧默认、没人动过', () => {
  beforeAll(
    () =>
      upgradeFrom016(
        () =>
          saveSettings({
            reversal_window_hours: null,
            frontdesk_rules: { selfVoidMinutes: 20, lostTagFeeCents: 30000, overtimeGraceMinutes: 0 },
          }),
        async () => {
          await insertQy004(1);
          await insertQy041(1);
          // 别的折扣类（本人的门票）不加同行几位
          await sql`
            INSERT INTO benefits (code, name, category, start_grade, start_tier, quantity, discount_target, content)
            VALUES ('QY-011', '门票折扣', 'discount', 1, 0, 90, 'ticket', '门票折扣')`;
        },
      ),
    HEAVY,
  );

  it('迁移 017：仍是旧默认（撤销时限不限、跳档宽限 0）的改为 48 小时、15 分钟，其他前台规则不动', async () => {
    expect((await loadSettings(sql)).reversalWindowHours).toBe(48);
    expect(await loadFrontdeskRules(sql)).toMatchObject({ selfVoidMinutes: 20, lostTagFeeCents: 30000, overtimeGraceMinutes: 15 });
  });

  it('迁移 047：没动过的 QY-004 补上默认：L1·初 起 30 分钟，每一档初 30、享 60、尊 90；仍是草稿、版本 1', async () => {
    const q = await qy004();
    expect(q).toMatchObject({ status: 'draft', version: 1, startGrade: 1, startTier: 0, quantity: 30 });
    // 与导入清单预填的一样（导入与升级两条路得到同一份配置）
    expect(q.tierQuantities).toEqual([...TICKET_EXTENSION_DEFAULT_ROWS]);
    for (let grade = 1; grade <= 6; grade += 1) {
      for (const [tier, minutes] of [30, 60, 90].entries()) expect(benefitQuantity(q, grade, tier), `L${grade}·${tier}`).toBe(minutes);
    }
    // 补上以后就能发布（发布要有起点的分钟数）
    await sql`UPDATE benefits SET status = 'published', published_at = now(), version = version + 1 WHERE code = 'QY-004'`;
  });

  it('迁移 047：没动过的 QY-041 补上同行的门票、同行 1 位、L6·初 起 2 位，不填折扣：仍是草稿、版本 1，发布不了', async () => {
    expect(await qy041()).toEqual({ status: 'draft', version: 1, discountTarget: 'companion_ticket', quantity: null, companionCount: 1, companionCounts: [{ grade: 6, tier: 0, quantity: 2 }] });
    const [other] = await sql<{ companionCount: number | null; companionCounts: TierQuantity[] }[]>`
      SELECT companion_count, companion_counts FROM benefits WHERE code = 'QY-011'`;
    expect(other).toEqual({ companionCount: null, companionCounts: [] });
    // 没填折扣：数据库也不让发布「没填同行几位」的同行优惠；填了同行几位、折扣以后能发布
    await expect(sql`UPDATE benefits SET quantity = 80, companion_count = NULL, companion_counts = '[]', status = 'published', published_at = now() WHERE code = 'QY-041'`).rejects.toThrow(
      /benefits_companion_publish_check/,
    );
    await sql`UPDATE benefits SET quantity = 80, status = 'published', published_at = now(), version = version + 1 WHERE code = 'QY-041'`;
    // 「同行几位」只给同行的适用明细
    await expect(sql`UPDATE benefits SET companion_count = 1 WHERE code = 'QY-011'`).rejects.toThrow(/benefits_companion_check/);
  });
});

describe('升级二：手动调过、改过的', () => {
  beforeAll(
    () =>
      upgradeFrom016(
        () => saveSettings({ reversal_window_hours: 24, frontdesk_rules: { overtimeGraceMinutes: 5 } }),
        async () => {
          await insertQy004(2, 45);
          await insertQy041(2);
        },
      ),
    HEAVY,
  );

  it('迁移 017：手动调过的不动（撤销时限 24 小时、宽限 5 分钟）', async () => {
    expect((await loadSettings(sql)).reversalWindowHours).toBe(24);
    expect((await loadFrontdeskRules(sql)).overtimeGraceMinutes).toBe(5);
  });

  it('迁移 047：改过的 QY-004（版本 2）不动', async () => {
    expect(await qy004()).toMatchObject({ status: 'draft', version: 2, startGrade: 1, startTier: 2, quantity: 45, tierQuantities: [] });
  });

  it('迁移 047：改过的 QY-041（版本 2）不动', async () => {
    expect(await qy041()).toMatchObject({ version: 2, discountTarget: null, companionCount: null, companionCounts: [] });
  });
});

describe('升级三：没有设置过；升级时有班次与反结账；没导入浴票延迟', () => {
  const config = loadConfig({ databaseUrl: TEST_DB, env: 'test', logLevel: 'silent' });

  beforeAll(
    () =>
      upgradeFrom016(
        async () => {
          const hash = await hashPassword(PASSWORD);
          const staff = async (username: string, role: string) =>
            (
              await sql<{ id: number }[]>`
              INSERT INTO staff (username, display_name, role, password_hash) VALUES (${username}, ${username}, ${role}, ${hash}) RETURNING id`
            )[0]!.id;
          const cashier = await staff('cashier', 'clerk');
          const mgrb = await staff('mgrb', 'duty_manager');
          await staff('mgrc', 'duty_manager');
          await sql`INSERT INTO hand_tags (code, zone) VALUES ('A001', 'male'), ('A002', 'male')`;
          const now = Date.now();
          const today = businessDateOf(new Date(now), config.timezone, 6);
          // 016 时期：收银员、经理 B 都在 3 小时前开班、升级时仍未交班；收银员 2 小时前的现金结账 557 已被经理 B 反结账（v0.3 口径）
          const shift = async (no: string, staffId: number) =>
            (
              await sql<{ id: number }[]>`
              INSERT INTO shifts (shift_no, staff_id, business_date, started_at, opening_cash)
              VALUES (${no}, ${staffId}, ${today}, ${new Date(now - 3 * H)}, 0) RETURNING id`
            )[0]!.id;
          const sa = await shift('BC-UP-A', cashier);
          const sb = await shift('BC-UP-B', mgrb);
          const [c1] = await sql<{ id: number }[]>`
            INSERT INTO checkouts (checkout_no, client_key, status, total_amount, paid_amount, business_date, operator_id, created_at,
                                   voided_at, voided_by, void_reason, void_business_date, shift_id, void_shift_id)
            VALUES ('JZ-UP-0001', ${randomUUID()}, 'voided', 55700, 55700, ${today}, ${cashier}, ${new Date(now - 2 * H)},
                    ${new Date(now - H)}, ${mgrb}, '收款方式记错', ${today}, ${sa}, ${sb})
            RETURNING id`;
          await sql`INSERT INTO checkout_payments (checkout_id, method, amount) VALUES (${c1!.id}, 'cash', 55700)`;
        },
        // 没导入 QY-004；QY-041 已经填了适用明细（按整单）
        () => insertQy041(1, 'bill'),
      ),
    HEAVY,
  );

  it('迁移 017：没有设置过的按代码默认值；升级前的反结账、升级时已有班次里的反结账按原口径；之后开的班次里的反结账扣减现金，原单仍算收款时的班次', async () => {
    // 这次升级前没写过撤销时限、宽限与先开班：按代码默认值 48 小时、15 分钟、收款前必须先开班
    // （迁移只写过前台规则的更正时限（004、008），没有撤销时限、宽限与先开班的记录）
    const rows = await sql<{ key: string; value: Record<string, unknown> }[]>`
      SELECT key, value FROM settings WHERE key IN ('reversal_window_hours', 'require_open_shift', 'frontdesk_rules')`;
    expect(rows).toEqual([{ key: 'frontdesk_rules', value: { selfVoidMinutes: 15 } }]);
    expect(await loadSettings(sql)).toMatchObject({ reversalWindowHours: 48, requireOpenShift: true });
    expect((await loadFrontdeskRules(sql)).overtimeGraceMinutes).toBe(15);

    const legacy = await sql<{ shiftNo: string; legacyRefund: boolean }[]>`SELECT shift_no, legacy_refund FROM shifts ORDER BY id`;
    expect(legacy).toEqual([
      { shiftNo: 'BC-UP-A', legacyRefund: true },
      { shiftNo: 'BC-UP-B', legacyRefund: true },
    ]);

    // 这条核对的是反结账口径，不是盲点交班：交班盲点（CX72 起默认开）按旧口径关掉，收银员能看班次汇总（盲点默认见 tests/cashier-cx72-75.test.ts）
    await sql`UPDATE settings SET value = value || '{"shiftBlind": false}'::jsonb WHERE key = 'frontdesk_rules'`;
    // 升级之后：收银员（仍在升级前开的班上）现金结账两张 499；经理 C 新开班（新口径）反结账一张，经理 B（升级前开的班）反结账另一张
    app = await buildApp(sql, config);
    const [a, b, c] = [await login(app, 'cashier'), await login(app, 'mgrb'), await login(app, 'mgrc')];
    const settle = async (tagCode: string) => {
      const v = await api(app!, a, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male' }] });
      expect(v.status).toBe(201);
      const r = await api(app!, a, 'POST', '/api/frontdesk/checkouts', {
        clientKey: randomUUID(),
        visitIds: [v.body.visits[0].id],
        expectedTotal: 49900,
        payments: [{ method: 'cash', amount: 49900 }],
      });
      expect(r.status).toBe(200);
      return r.body.id as number;
    };
    const c2 = await settle('A001');
    const c3 = await settle('A002');
    const sc = (await api(app, c, 'POST', '/api/shifts', { openingCash: 0 })).body;
    expect((await sql<{ legacyRefund: boolean }[]>`SELECT legacy_refund FROM shifts WHERE id = ${sc.id}`)[0]!.legacyRefund).toBe(false);
    expect((await api(app, c, 'POST', `/api/frontdesk/checkouts/${c2}/void`, { reason: '客人投诉退款' })).status).toBe(200);
    expect((await api(app, b, 'POST', `/api/frontdesk/checkouts/${c3}/void`, { reason: '收款方式记错' })).status).toBe(200);

    const summary = async (cookie: string) => (await api(app!, cookie, 'GET', '/api/shifts/current')).body.shift.summary;
    // 收银员：c1、c3 的反结账按原口径（不计入），c2 的反结账按新口径（仍算在这里）
    const sumA = await summary(a);
    expect(sumA.checkouts).toEqual({ count: 1, total: 49900 });
    expect(sumA.cash).toEqual({ opening: 0, checkout: 49900, recharge: 0, expected: 49900 });
    // 经理 B（升级前开的班）：两张反结账只列提醒，不扣现金
    const sumB = await summary(b);
    expect(sumB.voids.map((v: { checkoutNo: string; cashRefund?: number }) => [v.checkoutNo, v.cashRefund])).toEqual([
      ['JZ-UP-0001', undefined],
      [expect.any(String), undefined],
    ]);
    expect(sumB.refunds).toBeUndefined();
    expect(sumB.cash).toEqual({ opening: 0, checkout: 0, recharge: 0, expected: 0 });
    // 经理 C（升级后开的班）：退现金 499，扣减应有现金
    const sumC = await summary(c);
    expect(sumC.refunds).toEqual({ count: 1, total: 49900, byMethod: [{ method: 'cash', amount: 49900 }] });
    expect(sumC.cash).toEqual({ opening: 0, checkout: 0, recharge: 0, refund: 49900, expected: -49900 });
    // 同一钱箱合起来：收了 557 + 499 + 499 现金、全部退回，应有现金合计为 0
    expect(sumA.cash.expected + sumB.cash.expected + sumC.cash.expected).toBe(0);
  });

  it('迁移 047：没导入 QY-004 的库不新建；已经填了适用明细的 QY-041 不动', async () => {
    // 原来是「库里一条权益都没有，升级后还是 0 条」：这次库里只有 QY-041，升级后也只有它
    expect((await sql<{ code: string }[]>`SELECT code FROM benefits ORDER BY code`).map((r) => r.code)).toEqual(['QY-041']);
    expect(await qy041()).toMatchObject({ version: 1, discountTarget: 'bill', companionCount: null, companionCounts: [] });
  });
});
