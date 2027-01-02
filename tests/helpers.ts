import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, expect } from 'vitest';
import { loadConfig, type AppConfig } from '../src/server/config';
import { createSql, type Sql } from '../src/server/db';
import type { IntegrationsConfig } from '../src/server/integrations/config';
import { migrate, NO_TRANSACTION_MARK, splitSimpleStatements } from '../src/server/migrate';
import { PASSWORD, seedStore, storeIds } from './store-fixture';
import { demoSeedWindow } from '../src/server/ops/demo-time';
import { splitSlotKey } from '../src/shared/dining';
import type { AttendanceSetup } from '../src/shared/oa';
import { DEFAULT_STORE_ID } from '../src/shared/stores';

import { dropPublicSchema, recreateFromTemplate, resetPublicSchema, restoreOldSchema, testDbUrl } from './test-db';

/** 测试库：并行跑时每个进程一个库（见 tests/test-db.ts、vitest.config.ts） */
export const TEST_DB = testDbUrl();
export { PASSWORD };

export interface TestContext {
  app: FastifyInstance;
  sql: Sql;
  config: AppConfig;
  owner: string;
  clerk: string;
  ownerId: number;
  clerkId: number;
  close: () => Promise<void>;
}

/**
 * 把 8.0.20 起默认开的功能开关都关上（技师、餐饮与桌台、客房、平板点餐、实时位置、员工食堂与安保巡场、企业微信周推）：
 * 之前的用例从「都关着」开始、用到哪样自己打开。新加的功能开关（8.0.20 的扣库存等）不在这里，新用例按默认开写——
 * 只有自动补货例外（到点自己建单，结果随钟点变）。
 */
export async function legacySwitchesOff(sql: Sql): Promise<void> {
  const off = { enabled: false };
  await sql`INSERT INTO settings (key, value) VALUES
    ('technician_rules', ${sql.json(off)}), ('room_rules', ${sql.json(off)}), ('emenu_rules', ${sql.json(off)}), ('location_rules', ${sql.json(off)}),
    -- 8.1.15 块 B1：结账以后先待清台（默认开）；之前的用例按结账后桌台直接可用编写，这里关上，新行为由 tests/dining-v8115*.test.ts 打开了验证
    -- 菜品 SKU 表第 2 批 2c（SM22）：厨房屏默认停用（餐厅的菜出单就算已出餐）；之前的用例按厨房屏上开始做、做好编写，这里打开，
    -- 停用的行为由 tests/kitchen-screen.test.ts 关了验证
    ('dining_rules', ${sql.json({ enabled: false, tablesEnabled: false, clearAfterCheckout: false, kitchenScreen: true })}),
    ('erp_modules', ${sql.json({ canteen: false, patrol: false })}),
    ('wecom_weekly_push', 'false'::jsonb),
    -- 自动补货（8.0.20 新加的）到点会自己建采购单草稿，结果随钟点变；别的用例里关着，它自己的用例里打开
    ('auto_replenish', ${sql.json({ enabled: false })}),
    -- 提需核库（8.1.10，CK12）：开着时选了物料、总仓有货的需求单先进「待核库」、核完才能审核；之前的用例按提交即待审核编写，
    -- 这里关上，核库的行为由 tests/stock-check.test.ts 打开了验证
    -- 部门资产 E 线（DA6、DA7）：先提交先留货、常规物资免审批默认开；之前的用例按「提交即待审核、总仓结存谁都能领」编写，
    -- 这里关上，新行为由 tests/request-holds.test.ts、tests/request-route.test.ts 打开了验证
    ('purchase_rules', ${sql.json({ stockCheckEnabled: false, stockHoldEnabled: false, approvalFreeDays: 0 })}),
    -- 发牌前风控（8.1.15，docs/FRONTDESK_RISK_V8115.md）：开着时发牌会把会员当天待到店的预约顺带标成「已到店」，
    -- 之前的预约用例是发牌以后再点到店；这里关上，风控的行为由 tests/frontdesk-risk.test.ts 打开了验证
    ('frontdesk_risk_rules', ${sql.json(off)}),
    -- 畅玩券（2026-12-10，docs/PLAY_PASS.md）：开着时选了票种的客人玩休闲娱乐记原价、折成 0 随门票结；之前的娱乐用例按照价挂账编写，
    -- 这里关上，畅玩券的行为由 tests/play-pass*.test.ts 打开了验证
    ('play_pass_rules', ${sql.json(off)})
    ON CONFLICT (key) DO NOTHING`;
}

/** 清空测试库、执行迁移、建好店主与店员，返回已登录的 cookie。 */
export async function setup(options: { keepDefaultSwitches?: boolean; integrations?: IntegrationsConfig } = {}): Promise<TestContext> {
  process.env.APP_ENV = 'test';
  // 对外接口用模拟的（8.0.21，docs/INTEGRATIONS_V8021.md）：开票服务商、支付、平台验券都不连真的
  // 要走正式实现的用例（通联，tests/allinpay-scan.test.ts）自己给配置，指到本机的仿通联服务
  const config = loadConfig({ databaseUrl: TEST_DB, env: 'test', logLevel: 'silent', integrations: options.integrations ?? { mock: true, liveConfigured: [] } });
  // 并行时从迁移好的模板库整库复制一份新的；不并行时照旧清空、迁移（见 tests/test-db.ts）
  // 复制独立库时加载路由。纯升级测试不调用 setup，不需要启动整个应用的依赖。
  const [fresh, { buildApp }] = await Promise.all([recreateFromTemplate(), import('../src/server/app')]);
  const sql = createSql(TEST_DB, { max: 20 });
  if (!fresh) {
    await dropPublicSchema(sql);
    await migrate(sql);
  }
  const { ownerId, clerkId } = fresh ? await storeIds(sql) : await seedStore(sql);
  // 8.0.20 起功能开关都默认开（店主 2026-11-14，迁移 126）；之前的用例按「默认关、用到时自己打开」的口径编写，这里都关上，
  // 默认开与迁移 126 的行为由 tests/switches-default.test.ts 单独验证（那里不经这一段）
  if (!options.keepDefaultSwitches) await legacySwitchesOff(sql);
  const app = await buildApp(sql, config);
  const [owner, clerk] = await Promise.all([login(app, 'owner'), login(app, 'clerk')]);
  return {
    app,
    sql,
    config,
    owner,
    clerk,
    ownerId,
    clerkId,
    close: async () => {
      await app.close();
      await sql.end({ timeout: 5 });
    },
  };
}

export async function login(app: FastifyInstance, username: string, password = PASSWORD): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
  if (res.statusCode !== 200) throw new Error(`登录失败 ${res.statusCode} ${res.body}`);
  const cookie = res.cookies.find((c) => c.name === 'yuzu_sid');
  return `yuzu_sid=${cookie!.value}`;
}

export async function api<T = any>(app: FastifyInstance, cookie: string | null, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await app.inject({
    method,
    url,
    headers: cookie ? { cookie } : {},
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  const body = res.headers['content-type']?.toString().includes('json') ? res.json() : res.body;
  return { status: res.statusCode, body: body as T };
}

/** 等接口回来，状态码不对就失败（写出返回内容），对的给出 body */
export async function ok<T = any>(res: Promise<{ status: number; body: any }>, status = 200): Promise<T> {
  const r = await res;
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body as T;
}

/** 接口报错的错误码；没报错的为 undefined */
export const errCode = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;

/** 该拒绝的操作：给出抛出来的错误；没拒绝就失败 */
export async function errorOf(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e as { code: string; status: number; message: string };
  }
  throw new Error('应该拒绝');
}

/** 自检逐条都过；没过的写明是哪一条、差在哪 */
export function expectAllOk(checks: readonly { ok: boolean; label: string; detail: string }[]) {
  for (const c of checks) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
}

/** 库存、采购的数量存千分之一 */
export const milli = (n: number) => Math.round(n * 1000);

/** 建一个员工账号（不用改初始密码）并登录 */
export async function hireStaff(ctx: TestContext, username: string, position: string, displayName = username) {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName, position, password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
  return { id: (r.body as { id: number }).id, cookie: await login(ctx.app, username), name: displayName };
}

/** 建一个部门，返回编号 */
export async function addDepartment(ctx: TestContext, name: string, cookie = ctx.owner): Promise<number> {
  await api(ctx.app, cookie, 'POST', '/api/inventory/departments', { name });
  return ((await api(ctx.app, cookie, 'GET', '/api/inventory/departments?all=1')).body as { id: number; name: string }[]).find((d) => d.name === name)!.id;
}

/** 建考勤设置的一样（班次、考勤组……），返回保存以后的整份设置 */
export const addAttendance = (ctx: TestContext, path: string, body: object) =>
  ok<AttendanceSetup>(api(ctx.app, ctx.owner, 'POST', `/api/oa/attendance/${path}`, { clientKey: randomUUID(), storeId: DEFAULT_STORE_ID, ...body }), 201);

/** 店主排班（草稿），成没成由用例自己核对；cells 是「谁、哪天、哪几班」 */
export const postSchedule = (ctx: TestContext, groupId: number, cells: readonly object[]) =>
  api(ctx.app, ctx.owner, 'POST', '/api/oa/attendance/schedule', { clientKey: randomUUID(), storeId: DEFAULT_STORE_ID, groupId, cells });

/** 店主发布这几天的排班 */
export const publishSchedule = (ctx: TestContext, groupId: number, from: string, to = from) =>
  ok(api(ctx.app, ctx.owner, 'POST', '/api/oa/attendance/schedule/publish', { clientKey: randomUUID(), storeId: DEFAULT_STORE_ID, groupId, from, to }));

/** 店主切到这家店做一步，做完切回一号店 */
export async function withOwnerInStore<T>(ctx: TestContext, storeId: number, fn: () => Promise<T>): Promise<T> {
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId })).status).toBe(200);
  try {
    return await fn();
  } finally {
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: 1 })).status).toBe(200);
  }
}

/** 等后台的打印、贴纸任务都发完 */
export async function settleDeviceJobs() {
  const { waitForDeviceJobs } = await import('../src/server/modules/devices');
  await waitForDeviceJobs();
  await new Promise((r) => setTimeout(r, 50));
}

/** 等到库里有 n 个会话在等锁（并发用例：确认对手已经排上了再放行） */
export async function waitForLockWaiters(sql: Sql, n: number) {
  for (let i = 0; i < 150; i++) {
    const [row] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row!.n >= n) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`等待 ${n} 个锁等待者超时`);
}

/** 另开一个事务执行 statement 并一直占着它拿到的锁；返回的函数回滚、放锁 */
export async function holdLock(sql: Sql, statement: (tx: Sql) => Promise<unknown>) {
  const conn = await sql.reserve();
  await conn.unsafe('BEGIN');
  await statement(conn as unknown as Sql);
  return async () => {
    await conn.unsafe('ROLLBACK');
    conn.release();
  };
}

/** 升级用例直接连测试库（不起应用）：连接这个文件自己用，跑完关上 */
export function upgradeSql(): Sql {
  const sql = createSql(TEST_DB, { max: 4 });
  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });
  return sql;
}

/** 跑一段自带事务的 SQL 脚本：要单独一条连接，出错时回滚再抛 */
export async function runSqlScript(sql: Sql, text: string): Promise<void> {
  const conn = await sql.reserve();
  try {
    await conn.unsafe(text);
  } catch (e) {
    await conn.unsafe('ROLLBACK');
    throw e;
  } finally {
    conn.release();
  }
}

/** 跑一个回滚脚本 docs/rollback/<name>.down.sql */
export const runRollback = async (sql: Sql, name: string) => runSqlScript(sql, await readFile(new URL(`../docs/rollback/${name}.down.sql`, import.meta.url), 'utf8'));

/** 岗位配置日志最后一条的编号；positionLogsSince 从它往后看 */
export const lastPositionLogId = async (sql: Sql) => (await sql<{ id: number }[]>`SELECT coalesce(max(id), 0)::int AS id FROM position_config_log`)[0]!.id;

/** 某条以后的岗位配置日志里改建议权限的：哪个岗位、加了哪几项、去掉哪几项、备注 */
export const positionLogsSince = async (sql: Sql, id: number) =>
  (
    await sql<{ positionKey: string; detail: { added: string[]; removed: string[]; note: string } }[]>`
      SELECT position_key, detail FROM position_config_log WHERE id > ${id} AND action = 'suggestions' ORDER BY id`
  ).map((r) => ({ key: r.positionKey, added: r.detail.added, removed: r.detail.removed, note: r.detail.note }));

/**
 * 报销不再「门槛以内登记即确认」（8.2.12，《业财法审批与 WCP 需求变更》B1）：以前会自动确认的小额报销（≤ ¥2,000、没超预算），
 * 登记后由 approver（别人，不能是登记人）审批通过，测别的功能的用例照旧拿到已确认的报销
 */
export async function confirmSmallClaim<T extends { status: number; body: any }>(app: FastifyInstance, approver: string, res: T): Promise<T> {
  const c = res.body?.claim;
  if (res.status !== 201 || !c || c.status !== 'submitted' || c.amountCents > 200_000 || c.overBudget) return res;
  const r = await api(app, approver, 'POST', `/api/erp/expenses/${c.id}/approve`, {});
  if (r.status !== 200) throw new Error(`审批报销 ${c.docNo} 没通过：${JSON.stringify(r.body)}`);
  res.body.claim = r.body;
  return res;
}

/**
 * 没给手机号时自动取一个：166 号段、按顺序往下排，不会与用例里写死的号码（都是 199、13x 等）相撞，同一个文件里几次调用之间也不会撞。
 * 原来是「1990000 + 随机四位」（19900001000–19900009999），正好盖住用例里写死的 1990000xxxx。
 * 2026-11-14 main（68391d6）第一次 CI 里 concierge-rectify 的一条用例第一行建会员报 PHONE_EXISTS、整轮集成测试失败：
 * 那次日志里接口报错写的占用者是「整改企业会员二」（同一文件上一条用例用 19900003002 建的），同一时刻数据库的唯一约束报错
 * 写的是 Key (phone)=(19900003002)——自动取的号撞上了写死的号。同一提交重跑通过，但第一次失败的记录仍在。
 * 这里改的是测试夹具（自动取的号不再落在写死的号段里），不涉及业务代码。
 */
let autoPhoneSeq = 0;
const nextAutoPhone = () => `1660${String(1_000_000 + autoPhoneSeq++)}`;

export async function createMember(ctx: TestContext, name = '测试会员', phone?: string) {
  const res = await api(ctx.app, ctx.clerk, 'POST', '/api/members', {
    name,
    phone: phone ?? nextAutoPhone(),
  });
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body as { id: number; principalBalance: number; bonusBalance: number };
}

export function rechargeBody(memberId: number, paid: number, bonus = 0, extra: Record<string, unknown> = {}) {
  return {
    idempotencyKey: randomUUID(),
    memberId,
    planId: null,
    paidAmount: paid,
    bonusAmount: bonus,
    paymentMethod: 'wechat',
    paymentConfirmed: true,
    ...extra,
  };
}

/** 默认假设会员只有本金（扣款构成 = 全部扣本金）；有赠金的场景通过 extra.expectedSplit 指定 */
export function consumeBody(memberId: number, amount: number, extra: Record<string, unknown> = {}) {
  return {
    idempotencyKey: randomUUID(),
    memberId,
    customLines: [{ name: '测试消费', amount }],
    expectedTotal: amount,
    expectedSplit: { principal: amount, bonus: 0 },
    ...extra,
  };
}

/** 锁批要有一张真的退储值申请单（迁移 1133 的外键）：直接建一张，返回编号 */
export async function refundRequestFor(ctx: TestContext, memberId: number): Promise<number> {
  const [r] = await ctx.sql<{ id: number }[]>`
    INSERT INTO wallet_refund_requests (request_no, member_id, mode, reason_name, amount, plan, policy, needs, route, requested_by, requested_at, business_date)
    VALUES (${`TSQ${randomUUID()}`}, ${memberId}, 'latest', '搬家', 1, '{}', '{}', '[]', 'original', ${ctx.ownerId}, now(), current_date) RETURNING id`;
  return Number(r!.id);
}

export async function balanceOf(ctx: TestContext, memberId: number) {
  const res = await api(ctx.app, ctx.owner, 'GET', `/api/members/${memberId}`);
  return { principal: res.body.principalBalance as number, bonus: res.body.bonusBalance as number };
}

export async function setRule(ctx: TestContext, deductionRule: string) {
  const current = await api(ctx.app, ctx.owner, 'GET', '/api/settings');
  const res = await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { ...current.body, deductionRule });
  if (res.status !== 200) throw new Error(JSON.stringify(res.body));
}

/**
 * 灌演示数据（前台、结账）用的时刻：演示里收银员的班次在灌数据前 5 小时开班，结账在 1 小时之内。
 * 在营业日切换（06:00，上海时间）之后 5 个半小时内灌数据时，班次会落在结账单的前一个营业日，按营业日核对的用例对不上；
 * 这段时间把灌数据的时刻挪到 05:30，演示数据整体落在前一个营业日、彼此一致。
 */
/**
 * 把询价门槛设回 ¥5,000（8.0.17 以前的默认；8.0.17 起默认 ¥1,000，店主 2026-11-13，LC2）。
 * 这些用例造的采购单多在 ¥1,000–¥5,000 之间，测的是审批、收货、付款等别的事，不是询价门槛：
 * 开头把门槛放回写用例时的数，采购单才能照原来的写法直接提交。门槛本身的用例在 erp-purchasing、purchase-flow 里按新默认测。
 */
export async function useLegacyQuoteThreshold(ctx: TestContext) {
  await ctx.sql`
    INSERT INTO settings (key, value) VALUES ('purchase_rules', ${ctx.sql.json({ quoteThresholdCents: 500_000 })})
    ON CONFLICT (key) DO UPDATE SET value = settings.value || excluded.value`;
}

/**
 * 直接改存着的餐饮规则里的几项（合并进去）。菜品 SKU 表第 3 批 3a 起保存餐饮规则不再改小分类（只由上传的菜品表定）、后台也不能再设
 * 分组默认档口（SM8，升级时落到菜上并清掉）：要别的小分类的用例用这里准备。
 */
export async function patchDiningRules(ctx: TestContext, patch: Record<string, unknown>) {
  await ctx.sql`INSERT INTO settings (key, value) VALUES ('dining_rules', ${ctx.sql.json(patch as never)}) ON CONFLICT (key) DO UPDATE SET value = settings.value || excluded.value`;
}

/**
 * 把商品库里已有的项目挂到出品档口、定点单分类：旧接口「PUT /api/admin/dining/items」菜品 SKU 表第 3 批 3e 删了（第 5 节），
 * 用例备菜、造升级前那样的旧数据就直接写库（不走菜品管理的核对与审计）。stationId 为 null 是不进厨房，slot 为 null 是清掉分类、按默认归；不带的不改
 */
export async function mapItems(ctx: { sql: Sql }, items: readonly { id: number; stationId?: number | null; slot?: string | null }[]): Promise<void> {
  for (const i of items) {
    if (i.stationId !== undefined) await ctx.sql`UPDATE service_items SET station_id = ${i.stationId}, updated_at = now() WHERE id = ${i.id}`;
    if (i.slot !== undefined) {
      const s = i.slot === null ? null : splitSlotKey(i.slot);
      await ctx.sql`UPDATE service_items SET dining_outlet = ${s?.outlet ?? null}, dining_group = ${s?.group ?? ''}, updated_at = now() WHERE id = ${i.id}`;
    }
  }
}

export function demoSeedTime(now = new Date()): Date {
  // 与命令行 --previous-day 同一规则（src/server/ops/demo-time.ts）
  return demoSeedWindow(now, 'Asia/Shanghai', 6)?.anchor ?? now;
}

/**
 * 全部迁移（按号的数值排好，`1000_` 起的四位号接在 `993_` 后面；v0.7.25 起只维护这一处）：两条开发线各加迁移时只在这里加一行，升级用例用 migrationsFrom 取
 * 「从某个迁移起应该应用哪些」，不再各写一份。tests/migrations-list.test.ts 核对这份清单与 src/server/migrations 一致、编号不撞。
 */
export const ALL_MIGRATIONS: readonly string[] = [
  '001_init.sql',
  '002_inventory.sql',
  '003_purchasing.sql',
  '004_frontdesk.sql',
  '005_frontdesk_g2.sql',
  '006_op_fences.sql',
  '007_manager_roles.sql',
  '008_locker_pool.sql',
  '009_price_tiers.sql',
  '010_wallet_limits.sql',
  '011_member_fields.sql',
  '012_bonus_expiry.sql',
  '013_opening_balances.sql',
  '014_checkout.sql',
  '015_shifts.sql',
  '016_shift_boundary.sql',
  '017_r1_funds.sql',
  '018_backfill.sql',
  '019_admin_members.sql',
  '020_technicians.sql',
  '021_clockroom.sql',
  '022_dining.sql',
  '023_dining_tables.sql',
  '024_rooms.sql',
  '025_cashier.sql',
  '026_expenses.sql',
  '027_requisitions.sql',
  '028_legacy_ledger.sql',
  '029_warehouses.sql',
  '030_supplier_settlement.sql',
  '031_stock_cycles.sql',
  '032_spaces.sql',
  '033_floorplans.sql',
  '034_floormap.sql',
  '035_locations.sql',
  '036_floorplan_finish.sql',
  '037_refunds_coupons.sql',
  '038_devices.sql',
  '039_payment_fences.sql',
  '040_membership_v2.sql',
  '041_benefits.sql',
  '042_member_discounts_trials.sql',
  '043_miniprogram.sql',
  '044_miniprogram_fences.sql',
  '045_ticket_extension.sql',
  '046_mp_recharge.sql',
  '047_membership_finish.sql',
  '048_mp_coupons_refunds.sql',
  '049_mp_claim_refund_route.sql',
  '050_mp_reminders_retention.sql',
  '051_mp_entries.sql',
  '052_usage_charges.sql',
  '053_bookings.sql',
  '054_count_cards.sql',
  '055_platform_redemptions.sql',
  '056_print_documents.sql',
  '057_member_cards.sql',
  '058_challenge_parking.sql',
  '059_shift_drawers.sql',
  '060_member_history.sql',
  '061_mp_invites.sql',
  '062_mp_food.sql',
  '063_mp_bookings.sql',
  '070_purchase_channels.sql',
  '071_petty_accounts.sql',
  '072_sourcing.sql',
  '073_approval_center.sql',
  '074_sourcing_requests.sql',
  '075_stocktake_variance.sql',
  '076_approval_op_fences.sql',
  '077_contracts.sql',
  '078_po_contracts.sql',
  '079_contract_scan_scope.sql',
  '080_payment_requests.sql',
  '081_three_way_match.sql',
  '082_purchasing_flow.sql',
  '083_suppliers_contracts.sql',
  '084_receipt_attachments.sql',
  '085_gift_receipts.sql',
  '086_expense_budgets.sql',
  '087_input_invoices.sql',
  '088_member_tags_vip.sql',
  '089_coupon_campaigns.sql',
  '090_canteen.sql',
  '091_canteen_join.sql',
  '092_canteen_reply_ops.sql',
  '093_purchasing_ops.sql',
  '094_coupon_campaign_ops.sql',
  '095_sms_outbox_lease.sql',
  '096_canteen_mailbox_mobile.sql',
  '097_supplier_admission.sql',
  '098_consumption_purpose.sql',
  '099_acceptance_templates.sql',
  '100_recon_links.sql',
  '101_receivables.sql',
  '102_assets.sql',
  '103_expiry.sql',
  '104_wecom_pushes.sql',
  '105_stocktake_result_limits.sql',
  '106_stocktake_client_key.sql',
  '107_clockroom_v808.sql',
  '108_rooms_v808.sql',
  '109_dining_v808.sql',
  '110_technician_state_ops.sql',
  '111_patrol.sql',
  '112_patrol_repeats.sql',
  '120_canteen_push.sql',
  '121_emenu.sql',
  '122_patrol_rounds.sql',
  '123_emenu_english.sql',
  '124_quote_threshold_default.sql',
  '125_dept_head_confirm.sql',
  '126_switches_on.sql',
  '127_stock_cost.sql',
  '128_stock_usage.sql',
  '129_replenish_runs.sql',
  '130_request_drafts_imports.sql',
  '135_concierge.sql',
  '136_concierge_native_resources.sql',
  '137_concierge_praise.sql',
  '138_linen.sql',
  '139_room_member_prices.sql',
  '140_linen_ops.sql',
  '141_custom_fields.sql',
  '142_invoice_entry_method.sql',
  '143_invoice_requests.sql',
  '144_bank_statements.sql',
  '145_payment_batches.sql',
  '146_contract_templates.sql',
  '147_supplier_links.sql',
  '148_pay_terminal.sql',
  '149_platform_verify.sql',
  '150_ota.sql',
  '151_supplier_bank_verify.sql',
  '152_po_confirm_revision.sql',
  '153_stores.sql',
  '154_store_columns.sql',
  '155_warehouses_transfers.sql',
  '156_entity_columns.sql',
  '157_store_prices.sql',
  '158_ai.sql',
  '161_replenish_mode.sql',
  '162_customer_workbench.sql',
  '163_customer_credit_canonical.sql',
  '164_studio.sql',
  '165_studio_surfaces.sql',
  '166_studio_schedule_comments.sql',
  '180_emenu_periods.sql',
  '181_dining_slots.sql',
  '182_petty_pool.sql',
  '183_direct_receipts.sql',
  '184_gifts.sql',
  '185_stock_check.sql',
  '186_urgent_contract.sql',
  '187_frontdesk_risk.sql',
  '188_dining_tables_v8115.sql',
  '189_dishes.sql',
  '190_room_center.sql',
  '191_technician_admin.sql',
  '192_member_cards_v8115.sql',
  '193_room_center_ops.sql',
  '194_positions.sql',
  '196_dishes_v8117.sql',
  '197_combo_parts_v8117.sql',
  '198_store_price_changes.sql',
  '199_dining_voids_v8117.sql',
  '200_ledger_imports.sql',
  '201_position_catalog.sql',
  '202_room_orders.sql',
  '203_technician_board.sql',
  '210_oa_org.sql',
  '211_oa_staff_import.sql',
  '212_oa_notifications_attachments.sql',
  '213_oa_attendance_setup.sql',
  '214_oa_schedules.sql',
  '215_oa_punches.sql',
  '216_oa_face.sql',
  '217_oa_attendance_daily.sql',
  '218_oa_leave.sql',
  '219_oa_approvals.sql',
  '220_oa_approval_templates.sql',
  '221_oa_approval_admin.sql',
  '222_oa_attendance_link.sql',
  '223_oa_im.sql',
  '224_oa_im_groups.sql',
  '225_oa_payroll.sql',
  '226_oa_payroll_publish.sql',
  '230_price_catalog.sql',
  '231_price_catalog_edits.sql',
  '232_price_catalog_import_ops.sql',
  '233_price_catalog_set_ops.sql',
  '234_price_catalog_op_fences.sql',
  '235_price_catalog_entry_ops.sql',
  '236_price_catalog_set_ops_more.sql',
  '237_price_catalog_links.sql',
  '240_price_catalog_items.sql',
  '241_room_overnight.sql',
  '250_technician_ranking.sql',
  '260_hand_tag_manage.sql',
  '261_hand_tag_generate_ops.sql',
  '262_rename_yuzu.sql',
  '265_design_assets.sql',
  '266_design_slot_store.sql',
  '267_design_blob_storage.sql',
  '270_mall_integration.sql',
  '271_mall_skus.sql',
  '280_training.sql',
  '290_dining_ledger.sql',
  '291_oa_schedule_publish.sql',
  '292_oa_schedule_grants.sql',
  '293_oa_seal_template.sql',
  '294_oa_announcements_and_kb_search.sql',
  '300_refund_store.sql',
  '301_designated_to_end.sql',
  '310_dish_price_mode.sql',
  '311_table_min_spend.sql',
  '312_kitchen_transfer.sql',
  '315_dish_windows.sql',
  '320_coupon_limits.sql',
  '321_gift_cards.sql',
  '322_gift_card_batch_ops.sql',
  '340_petty_merge.sql',
  '350_visit_remarks.sql',
  '360_coupon_usage_terms.sql',
  '370_shop_master_ops.sql',
  '400_govflow_core.sql',
  '410_gf_supply.sql',
  '420_gf_petty.sql',
  '430_gf_contract.sql',
  '440_gf_payment.sql',
  '450_gf_expense.sql',
  '460_gf_hr.sql',
  '470_room_center_futian.sql',
  '471_hall_wormhole.sql',
  '472_room_fee_charges.sql',
  '480_fk_indexes.sql',
  '481_schema_comments.sql',
  '482_store_fks.sql',
  '483_archive_tables.sql',
  '490_audit_request_id.sql',
  '491_pg_stat_statements.sql',
  '510_material_images.sql',
  '520_mall_pilot.sql',
  '530_cashier_v821.sql',
  '540_technicians_v8222.sql',
  '550_frontdesk_guest.sql',
  '560_dining_v8224.sql',
  '570_review_v825.sql',
  '580_mall_dispatch.sql',
  '590_away_lock_v827.sql',
  '600_dining_meals_v828.sql',
  '610_pickup_v829.sql',
  '620_leisure_v8210.sql',
  '630_pool_v8211.sql',
  '640_academy_core.sql',
  '641_academy_assess.sql',
  '642_academy_content.sql',
  '650_staffmp_bindings.sql',
  '651_staffmp_canteen_links.sql',
  '652_staffmp_canteen_sessions.sql',
  '660_price_item_codes.sql',
  '661_price_item_codes_validate.sql',
  '662_erp_supply_p03.sql',
  '663_erp_supply_p03_validate.sql',
  '664_supplier_profile.sql',
  '665_supplier_profile_validate.sql',
  '666_material_import_repeat.sql',
  '667_material_import_repeat_validate.sql',
  '670_product_library.sql',
  '671_product_library_validate.sql',
  '672_emenu_dish_delete_crops.sql',
  '673_emenu_dish_delete_crops_validate.sql',
  '674_cup_label_jobs.sql',
  '675_cup_label_jobs_validate.sql',
  '676_canteen_menu_import.sql',
  '677_canteen_menu_import_validate.sql',
  '678_cup_label_auto.sql',
  '679_cup_label_auto_validate.sql',
  '680_dining_table_delete.sql',
  '681_dining_table_delete_validate.sql',
  '682_team_leave_round_off.sql',
  '683_team_leave_round_off_validate.sql',
  '684_room_inspectors.sql',
  '685_room_inspectors_validate.sql',
  '686_tech_sync_extend_dispatch.sql',
  '687_tech_sync_extend_dispatch_validate.sql',
  '688_room_category_fee_plans.sql',
  '689_room_category_fee_plans_validate.sql',
  '690_room_category_wormhole.sql',
  '691_room_category_wormhole_validate.sql',
  '692_room_category_hotel_type.sql',
  '693_room_category_hotel_type_validate.sql',
  '694_room_fee_runs.sql',
  '695_room_fee_runs_validate.sql',
  '696_room_fee_revoke_grant.sql',
  '697_position_keeper.sql',
  '698_position_keeper_validate.sql',
  '699_dept_access_1216.sql',
  '700_self_purchase.sql',
  '701_room_fee_revoke_grant_validate.sql',
  '702_item_no_service_fee.sql',
  '703_pay_by_leave_op.sql',
  '704_pay_by_leave_op_validate.sql',
  '705_tag_deposit_refund_ref.sql',
  '706_emenu_grid_layout.sql',
  '707_emenu_grid_layout_validate.sql',
  '708_technician_profile.sql',
  '709_technician_profile_validate.sql',
  '710_gf_role_snapshot.sql',
  '720_gf_flow_config.sql',
  '730_oa_expense_retire.sql',
  '740_booking_batch_overlap.sql',
  '750_tag_exceptions_v8227.sql',
  '760_cashier_v8230.sql',
  '761_dining_v8230.sql',
  '762_kangmei_room_dispatch.sql',
  '763_dish_purge.sql',
  '764_dish_purge_validate.sql',
  '770_procurement_v8232.sql',
  '771_po_reject_followups.sql',
  '772_org_dept_create_op.sql',
  '773_hall_bed_no.sql',
  '774_room_order_switches.sql',
  '775_room_await_tag_check.sql',
  '776_request_reorder.sql',
  '777_org_positions_v8241.sql',
  '780_canteen_terminals.sql',
  '781_canteen_duties_v8244.sql',
  '782_gf_op_fences.sql',
  '783_gf_op_fences_validate.sql',
  '784_canteen_web_retired.sql',
  '785_academy_humanities.sql',
  '786_academy_qtypes.sql',
  '787_academy_review_shown_answer.sql',
  '788_room_category_code_prefix.sql',
  '789_erp_barcode_arrival.sql',
  '790_receipt_measure.sql',
  '791_material_import.sql',
  '792_stock_alerts.sql',
  '793_technicians_v1202.sql',
  '794_blob_offload.sql',
  '795_blob_offload_validate.sql',
  '796_blob_gc_quarantine.sql',
  '797_blob_offload_batch1.sql',
  '798_blob_offload_batch2.sql',
  '799_blob_offload_purge_guards.sql',
  '800_bill_lock.sql',
  '801_bill_lock_validate.sql',
  '802_away_prepay.sql',
  '803_away_prepay_validate.sql',
  '804_staff_auth_quick.sql',
  '805_staff_auth_quick_validate.sql',
  '806_bill_adjustments.sql',
  '807_bill_adjustments_validate.sql',
  '808_ticket_downgrade.sql',
  '809_ticket_downgrade_validate.sql',
  '810_ticket_line_discount.sql',
  '811_ticket_line_discount_validate.sql',
  '812_wecom_daily_sensitive.sql',
  '813_wecom_daily_sensitive_validate.sql',
  '814_group_buy_holds.sql',
  '815_group_buy_holds_validate.sql',
  '816_invoice_qr.sql',
  '817_invoice_qr_validate.sql',
  '818_cabinet_tier.sql',
  '819_cabinet_tier_validate.sql',
  '820_group_reception.sql',
  '821_group_reception_validate.sql',
  '822_team_leave.sql',
  '823_team_leave_validate.sql',
  '824_notification_daily_sensitive.sql',
  '825_notification_daily_sensitive_validate.sql',
  '826_cabinet_tier_full.sql',
  '827_cabinet_tier_full_validate.sql',
  '828_cashier_schema_gaps.sql',
  '829_cashier_schema_gaps_validate.sql',
  '830_room_flow_fl.sql',
  '831_room_flow_fl_validate.sql',
  '832_material_import_replace.sql',
  '833_material_import_replace_validate.sql',
  '834_mall_sku_import.sql',
  '835_mall_sku_import_validate.sql',
  '836_oa_approval_v2.sql',
  '837_oa_approval_v2_validate.sql',
  '838_oa_face_v2.sql',
  '839_oa_face_v2_validate.sql',
  '840_canteen_face.sql',
  '841_canteen_face_validate.sql',
  '842_buffet_trays.sql',
  '843_kitchen_waste_prep.sql',
  '844_kitchen_waste_prep_validate.sql',
  '845_room_set_meals.sql',
  '846_room_set_meals_validate.sql',
  '847_kitchen_part_hold.sql',
  '848_kitchen_part_hold_validate.sql',
  '849_table_session_history.sql',
  '850_technician_listed.sql',
  '851_team_leave_reopened.sql',
  '852_ticket_meal_rules.sql',
  '853_ticket_meal_rules_validate.sql',
  '854_auto_round_off.sql',
  '855_auto_round_off_validate.sql',
  '856_team_leave_tag_release.sql',
  '857_group_master_op.sql',
  '858_group_master_op_validate.sql',
  '859_team_leave_tag_release_validate.sql',
  '860_im_personal.sql',
  '861_im_personal_validate.sql',
  '862_bill_line_no_dispatch.sql',
  '863_group_close_key.sql',
  '864_technician_skill_items.sql',
  '865_group_package_lines.sql',
  '866_price_moved_kinds.sql',
  '867_ticket_pick.sql',
  '868_ticket_pick_validate.sql',
  '869_ticket_hours.sql',
  '870_ticket_hours_validate.sql',
  '871_item_rooms.sql',
  '872_room_wait_fence.sql',
  '873_room_wait_fence_validate.sql',
  '874_group_deal_price.sql',
  '875_group_deal_price_validate.sql',
  '876_group_deal_checkout.sql',
  '877_group_deal_checkout_validate.sql',
  '878_play_pass.sql',
  '879_play_pass_validate.sql',
  '880_cost_cards.sql',
  '881_cost_cards_validate.sql',
  '882_material_price_changes.sql',
  '883_cost_card_items.sql',
  '884_cost_card_items_validate.sql',
  '885_cost_card_daily_board.sql',
  '886_cost_card_quick.sql',
  '887_cost_card_quick_validate.sql',
  '888_cost_card_imports.sql',
  '889_cost_card_imports_validate.sql',
  '890_room_inspect_step.sql',
  '891_room_inspect_step_validate.sql',
  '892_dish_print_stations.sql',
  '893_dish_print_stations_validate.sql',
  '894_price_catalog_print_stations.sql',
  '895_dish_sheet.sql',
  '896_dish_sheet_validate.sql',
  '897_emenu_menus.sql',
  '898_dish_media_bulk_op.sql',
  '899_emenu_menus_validate.sql',
  '900_kitchen_tickets.sql',
  '901_kitchen_tickets_validate.sql',
  '902_kitchen_pass.sql',
  '903_kitchen_pass_validate.sql',
  '904_buffet_tables.sql',
  '905_buffet_tables_validate.sql',
  '906_room_close.sql',
  '907_room_close_validate.sql',
  '908_kitchen_pass_review.sql',
  '909_kitchen_pass_review_validate.sql',
  '910_room_type_import.sql',
  '911_room_type_import_validate.sql',
  '912_cs_reviews.sql',
  '913_cs_reviews_validate.sql',
  '914_kitchen_rush_slip.sql',
  '915_kitchen_rush_slip_validate.sql',
  '916_kitchen_rush_ops.sql',
  '917_price_dish_links_drop.sql',
  '918_dish_one_price.sql',
  '919_table_tag_sessions.sql',
  '920_org_layout_op.sql',
  '921_org_layout_op_validate.sql',
  '922_menu_replace.sql',
  '923_menu_replace_validate.sql',
  '924_dining_zones.sql',
  '925_menu_category_rules.sql',
  '926_menu_category_rules_validate.sql',
  '927_list_clean.sql',
  '928_list_clean_validate.sql',
  '929_dish_media.sql',
  '930_shift_blind_default.sql',
  '931_pay_refund_offline_method.sql',
  '932_pay_refund_offline_validate.sql',
  '933_pay_tx_scope.sql',
  '934_pay_tx_scope_validate.sql',
  '935_stay_prepay.sql',
  '936_stay_prepay_validate.sql',
  '937_away_keep_overtime.sql',
  '938_away_keep_overtime_validate.sql',
  '939_team_revamp.sql',
  '940_team_revamp_validate.sql',
  '941_cashier_member.sql',
  '942_cashier_member_validate.sql',
  '943_pay_tx_team_leave.sql',
  '944_pay_tx_team_leave_validate.sql',
  '945_cashier_gifts.sql',
  '946_cashier_gifts_validate.sql',
  '947_dish_bulk_fields.sql',
  '948_dish_import_permission.sql',
  '949_dish_active_align.sql',
  '950_inbound_shelf.sql',
  '951_inbound_shelf_validate.sql',
  '952_receipt_group.sql',
  '953_receipt_measure_unit.sql',
  '954_receipt_measure_unit_validate.sql',
  '955_dish_merge_op.sql',
  '956_pay_tx_away_lock.sql',
  '957_pay_tx_away_lock_validate.sql',
  '960_face_review_batch_op.sql',
  '961_face_review_batch_op_validate.sql',
  '962_gf_authz_v2.sql',
  '963_gf_authz_v2_validate.sql',
  '968_cs_reviews_wcp.sql',
  '969_cs_reviews_wcp_validate.sql',
  '970_commission_call_reviews.sql',
  '971_commission_call_reviews_validate.sql',
  '972_tech_prep_clock_kind.sql',
  '973_tech_prep_clock_kind_validate.sql',
  '974_tech_1213.sql',
  '975_tech_1213_validate.sql',
  '976_tech_booking_wellness.sql',
  '977_tech_mobile.sql',
  '978_tech_mobile_validate.sql',
  '979_kangmei_arrange_map.sql',
  '980_room_auto_dirty.sql',
  '981_room_category_group.sql',
  '982_room_category_group_validate.sql',
  '983_space_recode.sql',
  '984_price_replace_rooms.sql',
  '985_room_desk_1211.sql',
  '986_room_desk_1211_validate.sql',
  '987_space_delete.sql',
  '988_space_delete_validate.sql',
  '989_room_clean_task_kind.sql',
  '990_room_terminal.sql',
  '991_room_terminal_validate.sql',
  '992_room_terminal_device.sql',
  '993_room_terminal_device_validate.sql',
  '994_seat_screen.sql',
  '995_seat_screen_validate.sql',
  '996_technician_extra_kinds.sql',
  '997_technician_extra_kinds_validate.sql',
  '1000_room_price_table.sql',
  '1001_room_price_table_validate.sql',
  '1002_room_fee_line_category.sql',
  '1003_room_fee_line_category_validate.sql',
  '1004_benefit_room_groups.sql',
  '1005_benefit_room_groups_validate.sql',
  '1006_room_only_registration.sql',
  '1007_room_only_registration_validate.sql',
  '1008_party_usage_price.sql',
  '1009_usage_guests.sql',
  '1010_usage_guests_validate.sql',
  '1011_room_stay_price.sql',
  '1012_usage_guest_charges.sql',
  '1013_usage_guest_charges_validate.sql',
  '1014_usage_fee_department.sql',
  '1015_visit_kids.sql',
  '1016_visit_kids_validate.sql',
  '1017_massage_room_types.sql',
  '1018_pickup_calls.sql',
  '1019_kangmei_room_sessions.sql',
  '1020_room_block.sql',
  '1021_room_block_validate.sql',
  '1022_item_room_groups.sql',
  '1023_item_room_groups_validate.sql',
  '1024_ent_room_operate.sql',
  '1026_kangmei_sales.sql',
  '1027_room_wait_vip_priority.sql',
  '1028_room_wait_vip_priority_validate.sql',
  '1029_guest_massage_apk.sql',
  '1030_guest_massage_apk_validate.sql',
  '1031_pay_tx_pos.sql',
  '1032_pay_tx_pos_validate.sql',
  '1033_kangmei_perms_room_orders.sql',
  '1034_einvoice_allinpay.sql',
  '1035_einvoice_allinpay_validate.sql',
  '1036_guest_massage_v2.sql',
  '1037_guest_massage_v2_validate.sql',
  '1038_canteen_menu_lead_only.sql',
  '1041_dish_old_settings_drop.sql',
  '1042_master_hand_tags.sql',
  '1043_master_hand_tags_validate.sql',
  '1044_gf_authority.sql',
  '1045_gf_authority_validate.sql',
  '1046_gf_payment_authority.sql',
  '1047_gf_payment_authority_validate.sql',
  '1048_gf_payment_controls.sql',
  '1049_gf_payment_controls_validate.sql',
  '1050_gf_advances.sql',
  '1051_gf_advances_validate.sql',
  '1052_gf_petty_stock.sql',
  '1053_gf_petty_stock_validate.sql',
  '1054_gf_petty_sources.sql',
  '1055_gf_petty_sources_validate.sql',
  '1056_gf_control_references.sql',
  '1057_gf_control_references_validate.sql',
  '1070_pay_conflict_grant.sql',
  '1071_pay_conflict_grant_validate.sql',
  '1072_tech_0to1_core.sql',
  '1073_tech_0to1_core_validate.sql',
  '1074_tech_duration_adjust.sql',
  '1075_tech_duration_adjust_validate.sql',
  '1076_bill_line_login.sql',
  '1077_room_over_capacity_grant.sql',
  '1078_room_over_capacity_grant_validate.sql',
  '1079_emenu_variant_layout.sql',
  '1080_emenu_variant_layout_validate.sql',
  '1081_board_releases.sql',
  '1082_board_releases_validate.sql',
  '1083_dept_items.sql',
  '1084_dept_items_validate.sql',
  '1085_request_line_stops.sql',
  '1086_request_line_stops_validate.sql',
  '1087_guest_massage_devices.sql',
  '1088_guest_massage_devices_validate.sql',
  '1089_desk_conflict_daily.sql',
  '1090_old_stock.sql',
  '1091_old_stock_validate.sql',
  '1092_emenu_image_limit.sql',
  '1093_emenu_image_limit_validate.sql',
  '1094_device_config_op.sql',
  '1095_device_config_op_validate.sql',
  '1096_usage_guests_comment.sql',
  '1097_dept_assets_base.sql',
  '1098_dept_assets_base_validate.sql',
  '1099_dept_assets_category_perms.sql',
  '1100_dept_assets_category_perms_validate.sql',
  '1101_dept_cost.sql',
  '1102_dept_cost_validate.sql',
  '1104_dept_place_ops.sql',
  '1105_dept_place_ops_validate.sql',
  '1106_asset_scrap_requests.sql',
  '1107_asset_scrap_requests_validate.sql',
  '1108_dept_counts.sql',
  '1109_dept_counts_validate.sql',
  '1110_dept_count_assets.sql',
  '1111_dept_count_assets_validate.sql',
  '1112_receipt_price.sql',
  '1113_receipt_price_validate.sql',
  '1114_dept_inbound.sql',
  '1115_dept_inbound_validate.sql',
  '1117_request_holds.sql',
  '1118_request_holds_validate.sql',
  '1119_request_create_positions.sql',
  '1120_dept_minimums.sql',
  '1121_dept_minimums_validate.sql',
  '1127_wallet_lots.sql',
  '1128_wallet_lots_validate.sql',
  '1129_lot_refunds.sql',
  '1130_lot_refunds_validate.sql',
  '1131_wallet_refund_requests.sql',
  '1132_wallet_refund_requests_validate.sql',
  '1133_wallet_lots_hold.sql',
  '1134_wallet_lots_hold_validate.sql',
  '1137_team_leave_tenders.sql',
  '1138_team_leave_tenders_validate.sql',
  '1139_team_leave_discount.sql',
  '1140_team_leave_discount_validate.sql',
  '1141_team_leave_wallet_carry.sql',
  '1142_team_leave_wallet_carry_validate.sql',
  '1144_material_categories_v2.sql',
  '1145_dept_org_link.sql',
  '1146_dept_org_link_validate.sql',
  '1147_old_stock_out.sql',
  '1148_old_stock_out_validate.sql',
  '1151_canteen_warehouse.sql',
  '1152_old_departments.sql',
  '1153_material_issue_unit.sql',
  '1154_material_issue_unit_validate.sql',
  '1155_massage_item_sync.sql',
  '1156_massage_item_sync_validate.sql',
  '1157_cs_reviews_v3.sql',
  '1158_cs_reviews_v3_validate.sql',
  '1159_old_departments_quota.sql',
  '1160_guest_pending.sql',
  '1161_guest_pending_validate.sql',
  '1162_material_import_undo.sql',
  '1163_material_import_undo_validate.sql',
  '1164_netcafe.sql',
  '1165_netcafe_validate.sql',
  '1166_hr_import_cross_dept.sql',
  '1167_taige_locker_sync.sql',
  '1168_taige_locker_sync_validate.sql',
  '1169_cashier_discount_wcp.sql',
  '1170_cashier_discount_wcp_validate.sql',
  '1171_taige_locker_cleaning.sql',
  '1172_taige_locker_cleaning_validate.sql',
  '1173_netcafe_requests.sql',
  '1174_netcafe_requests_validate.sql',
  '1175_shift_blind_counts_bigint.sql',
  '1176_mp_support.sql',
  '1177_board_direct_publish.sql',
  '1178_board_direct_publish_validate.sql',
  '1179_room_panel_device_pair.sql',
  '1180_room_panel_device_pair_validate.sql',
  '1181_revert_taige_locker_cleaning.sql',
  '1182_revert_taige_locker_cleaning_validate.sql',
  '1183_einvoice_followups.sql',
  '1184_einvoice_followups_validate.sql',
  '1185_mp_invite_claim_owner.sql',
  '1186_mp_invite_claim_owner_validate.sql',
  '1187_ent_bar_permissions.sql',
  '1188_front_tech_permissions.sql',
  '1189_wallet_pay_proofs.sql',
  '1190_wallet_pay_proofs_validate.sql',
  '1191_cabinet_parity_odd_upper.sql',
  '1192_large_group_visit_ids_cap.sql',
  '1193_large_group_visit_ids_cap_validate.sql',
  '1194_massage_category_unification.sql',
  '1195_massage_category_unification_validate.sql',
  '1196_taige_locker_consumption_and_clean_op.sql',
  '1197_taige_locker_consumption_and_clean_op_validate.sql',
  '1198_ent_restaurant_drinks.sql',
  '1199_massage_matrix_party_rooms.sql',
  '1200_snapshot_coupon_floor.sql',
  '1201_cup_label_station_printers.sql',
  '1202_cup_label_station_printers_validate.sql',
  '1203_sourcing_quote_images.sql',
  '1204_sourcing_quote_images_validate.sql',
  '1205_emenu_buffet_drinks.sql',
  '1206_emenu_buffet_drinks_validate.sql',
  '1207_dish_spec.sql',
  '1208_dish_spec_validate.sql',
];

/** 从 first（含）起到最后一个迁移：升级用例从某个版本的库升级时应该应用的迁移 */
/**
 * 某份迁移之前的（按编号数值排，与 migrate 的执行顺序一样）。迁移号到了四位（1000 起，FJ52 / JG23）以后，
 * 不能再拿文件名比大小（'1000_…' < '193_…'）或 .sort() 排：一律从 ALL_MIGRATIONS 里取。
 */
/** 迁移文件名的编号（「193_x.sql」→ 193）；按数值比，不按文字比 */
export const migrationNo = (file: string): number => Number(/^(\d+)_/.exec(file)?.[1] ?? NaN);

export function migrationsBefore(first: string): string[] {
  const i = ALL_MIGRATIONS.indexOf(first);
  if (i < 0) throw new Error(`迁移清单里没有 ${first}`);
  return ALL_MIGRATIONS.slice(0, i);
}

export function migrationsFrom(first: string): string[] {
  const i = ALL_MIGRATIONS.indexOf(first);
  if (i < 0) throw new Error(`迁移清单里没有 ${first}`);
  return ALL_MIGRATIONS.slice(i);
}

/**
 * 只执行过 files 这些迁移的旧库：清空 public 模式，按清单顺序执行并记进 schema_migrations（schemaBefore、schemaWhere 共用）。
 * 和 migrate 一样，相邻的普通迁移合成一次执行（一个事务，少几百次来回），带「不在事务里」标记的逐句执行。
 */
async function schemaOf(sql: Sql, files: readonly string[]): Promise<void> {
  await resetPublicSchema(sql);
  await sql`CREATE TABLE schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
  let batch: string[] = [];
  const flush = async () => {
    if (batch.length) await sql.unsafe(batch.join('\n;\n'));
    batch = [];
  };
  for (const f of files) {
    const text = await readFile(new URL(`../src/server/migrations/${f}`, import.meta.url), 'utf8');
    if (NO_TRANSACTION_MARK.test(text)) {
      await flush();
      for (const statement of splitSimpleStatements(text)) await sql.unsafe(statement);
    } else batch.push(text);
  }
  await flush();
  if (files.length) await sql`INSERT INTO schema_migrations (version) SELECT unnest(${files as string[]}::text[])`;
}

/**
 * 某个迁移之前的旧库（8.3.40，测试会话提议合并各升级用例各写一份的建库准备）：清空 public 模式，执行 first 之前的全部迁移并记进
 * schema_migrations；之后用 migrate 升级，first 起的迁移照旧按生产的方式逐个跑（升级的边界不变）。
 */
export async function schemaBefore(sql: Sql, first: string): Promise<void> {
  const i = ALL_MIGRATIONS.indexOf(first);
  if (i < 0) throw new Error(`迁移清单里没有 ${first}`);
  await schemaOf(sql, ALL_MIGRATIONS.slice(0, i));
}

/**
 * 只执行过 keep 挑出来的那些迁移的旧库（测试瘦身：几个升级用例「除了这次新加的几个，别的都执行过」各写一份逐个执行的循环，合到这里）。
 * 迁移按文件名顺序执行，和原来逐个执行的结果一样；之后照旧用 migrate 补跑没执行的那几个。
 */
export async function schemaWhere(sql: Sql, keep: (file: string) => boolean): Promise<void> {
  await schemaOf(sql, ALL_MIGRATIONS.filter(keep));
}

/**
 * 把库照生产的方式（`migrate`）升到 first 之前（8.3.62 测试瘦身：两份迁移的升级用例共用一次升级）。
 * 从更早的旧库开始，先写入早那份迁移要核对的旧数据，用它升到 first 之前，再写入 first 要核对的旧数据，最后 `migrate` 升到最新：
 * 两份迁移各自的旧数据都照旧从各自的旧版本一路升到最新，升级次数减半。只给 `migrate` 看 first 之前的迁移文件（临时目录里的链接）。
 * 返回这一段应用的迁移；和之后 `migrate` 返回的接起来应等于 `migrationsFrom(更早那份)`。
 */
export async function migrateBefore(sql: Sql, first: string): Promise<string[]> {
  const i = ALL_MIGRATIONS.indexOf(first);
  if (i < 0) throw new Error(`迁移清单里没有 ${first}`);
  const dir = await mkdtemp(join(tmpdir(), 'yuzu-migrations-'));
  try {
    for (const f of ALL_MIGRATIONS.slice(0, i)) await symlink(fileURLToPath(new URL(`../src/server/migrations/${f}`, import.meta.url)), join(dir, f));
    return await migrate(sql, () => {}, { dir: pathToFileURL(`${dir}/`) });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * 同一个文件里几条用例都要同一个旧库时（测试瘦身）：第一次照 build 建在快照库里，以后整库复制（tests/test-db.ts 的 restoreOldSchema）。
 * 传进来的 sql 会被关掉，返回连着新库的 sql，调用方换成它（用旧 sql 建的应用要重建）。
 */
export function oldSchema(sql: Sql, key: string, build: (sql: Sql) => Promise<void>, max = 4): Promise<Sql> {
  return restoreOldSchema(sql, key, build, (url) => createSql(url, { max }));
}

/**
 * 8.1.18（迁移 194，docs/POSITIONS_V8118.md GW7）起，升级前就有的员工账号第一次登录要先自己选新岗位，没选之前接口都回 POSITION_REQUIRED。
 * 验别的迁移的升级用例不管选岗，升级完把这一步当作已经选过（照旧按旧岗位的权限）；选岗本身由 tests/upgrade-positions.test.ts 验。
 */
export async function skipPositionPrompt(sql: Sql) {
  await sql`UPDATE staff SET needs_position = false`;
}
