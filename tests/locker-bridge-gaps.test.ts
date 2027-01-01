// 柜锁桥没接、营业中途接上、断开三种情形都要走得下去（试营业前排查，2026-12-31）：
//   ① 没接桥：结账、换牌、先离场、代付离场照样标「待打扫」，F7 照样刷新；手牌板不透出库里留着的旧「离线」；
//   ② 中途接上：在店客人的柜按「在店」补齐并先补，人工设过的、反结账回来的不动；
//   ③ 断开、卡住：柜况过期当不知道；一键重试碰到桥不回话就停；手机柜驱动拿掉以后预留的手牌放回来；
//   另：手动同步、发牌后撤销不把「待打扫」抹掉；桥恢复后不再一分钟只补 10 个。
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { FrontdeskBoard } from '../src/shared/frontdesk';
import type { LockerRetryResult, LockerSyncItemView, LockerSyncOverview } from '../src/shared/lockers';
import type { AppConfig } from '../src/server/config';
import { startMockTaigeServer, startTaigeLockerBridge, type MockTaigeServer, type TaigeLockerBridge } from '../src/server/devices/taige-v4-bridge';
import { recordBridgeCabinetStatus, stageClothesSyncTx, sweepClothesLockerSync, waitForLockerSyncIdle } from '../src/server/modules/locker-sync';
import { sweepReturnedPhoneLockers } from '../src/server/modules/lockers';
import { runInStore } from '../src/server/lib/store-context';
import { api, setup, type TestContext } from './helpers';

const BRIDGE_TOKEN = 'taige_test_bridge_token_32_chars_min_02';
const KEYS = ['LOCKER_DRIVER', 'LOCKER_BRIDGE_URL', 'LOCKER_BRIDGE_TOKEN', 'LOCKER_CAPABILITIES'] as const;
const prevEnv = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

let taige: MockTaigeServer;
let bridge: TaigeLockerBridge;
let ctx: TestContext;
/** 同一个库、没接柜锁桥的那一个（正式门店现在可能就是这样） */
let bare: FastifyInstance;
let bareConfig: AppConfig;
const ids = new Map<string, number>();
const id = (code: string) => ids.get(code)!;

const addTags = async (codes: string[]) => {
  for (const code of codes) {
    const [row] = await ctx.sql<{ id: string }[]>`INSERT INTO hand_tags (code, zone, kind) VALUES (${code}, 'male', 'normal') RETURNING id`;
    ids.set(code, Number(row!.id));
  }
};
const ok = <T>(r: { status: number; body: T }, status = 200): T => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};
const enter = async (app: FastifyInstance, code: string) => {
  const r = ok(await api<{ visits: { id: number }[] }>(app, ctx.owner, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'male' }] }), 201);
  await waitForLockerSyncIdle();
  return r.visits[0]!.id;
};
const checkout = async (app: FastifyInstance, visitId: number) => {
  const p = ok(await api<CheckoutPreview>(app, ctx.owner, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`));
  const paid = ok(
    await api<{ id: number }>(app, ctx.owner, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [visitId],
      expectedTotal: p.totalAmount,
      payments: p.totalAmount > 0 ? [{ method: 'cash', amount: p.totalAmount }] : [],
    }),
  );
  await waitForLockerSyncIdle();
  return paid.id;
};
const cancel = async (app: FastifyInstance, visitId: number) => {
  ok(await api(app, ctx.owner, 'POST', `/api/frontdesk/visits/${visitId}/cancel`, { reason: '客人不来了' }));
  await waitForLockerSyncIdle();
};
const overview = async (app: FastifyInstance) => ok(await api<LockerSyncOverview>(app, ctx.owner, 'GET', '/api/lockers/sync'));
const item = async (app: FastifyInstance, code: string): Promise<LockerSyncItemView | undefined> => (await overview(app)).items.find((x) => x.code === code);
const boardTag = async (app: FastifyInstance, code: string) => ok(await api<FrontdeskBoard>(app, ctx.owner, 'GET', '/api/frontdesk/board')).tags.find((t) => t.code === code)!;
const stateOf = async (code: string) => {
  const [r] = await ctx.sql<{ desiredMode: string | null; desiredSource: string | null; desiredSeq: string; appliedMode: string | null; syncStatus: string }[]>`
    SELECT desired_mode, desired_source, desired_seq, applied_mode, sync_status FROM locker_sync_states WHERE tag_id = ${id(code)}`;
  return r;
};
// 总时长给足：机器慢的时候也按「一轮补完」断言，不靠跑得快
const sweep = (at = new Date()) => sweepClothesLockerSync({ sql: ctx.sql, config: ctx.config }, at, 120_000);
const modeOf = (code: string) => taige.cabinets.get(`${code[0]}|${code.slice(1)}|1`)?.runMode;
const syncedAudits = async () => Number((await ctx.sql<{ n: string }[]>`SELECT count(*) AS n FROM audit_logs WHERE action = 'locker_clothes_synced'`)[0]!.n);

beforeAll(async () => {
  taige = await startMockTaigeServer({ lidoId: '16' });
  bridge = await startTaigeLockerBridge({ token: BRIDGE_TOKEN, taigeUrl: taige.url, lidoId: '16', mapping: { vipSpaceCode: 'VIP' } });
  Object.assign(process.env, { LOCKER_DRIVER: 'http', LOCKER_BRIDGE_URL: bridge.url, LOCKER_BRIDGE_TOKEN: BRIDGE_TOKEN, LOCKER_CAPABILITIES: 'open,sync' });
  ctx = await setup();
  const { buildApp } = await import('../src/server/app');
  bareConfig = { ...ctx.config, lockers: { ...ctx.config.lockers, driver: 'none', bridgeUrl: null, bridgeToken: null, capabilities: [] } };
  bare = await buildApp(ctx.sql, bareConfig);
  ok(await api(ctx.app, ctx.owner, 'POST', '/api/shifts', { openingCash: 0 }));
  await addTags(['A8060', 'A8061', 'A8062', 'A8063', 'A8064', 'A8065', 'A8066', 'A8067', 'A8068', 'A8069']);
});

afterAll(async () => {
  await waitForLockerSyncIdle();
  for (const k of KEYS) {
    if (prevEnv[k] === undefined) delete process.env[k];
    else process.env[k] = prevEnv[k];
  }
  await bare?.close();
  await ctx?.close();
  await bridge?.close();
  await taige?.close();
});

test('柜锁桥没接、中途接上、断开都走得下去', async ({ step }) => {
  await step('没接桥：结账、换牌、先离场、代付离场照样标「待打扫」，手牌板带上，打扫完能刷新', async () => {
    await checkout(bare, await enter(bare, 'A8060'));
    const swapped = await enter(bare, 'A8061');
    ok(await api(bare, ctx.owner, 'POST', `/api/frontdesk/visits/${swapped}/swap`, { clientKey: randomUUID(), toTagCode: 'A8062', reason: '客人要求换柜' }));
    const deps = { sql: ctx.sql, config: bareConfig };
    await runInStore(1, () =>
      ctx.sql.begin((tx) =>
        stageClothesSyncTx(tx as never, deps, [
          { tagId: id('A8063'), mode: 'free', source: 'team_leave', reason: '团员先走' },
          { tagId: id('A8064'), mode: 'free', source: 'pay_by_leave', reason: '代付离场' },
          { tagId: id('A8065'), mode: 'free', source: 'cancel', reason: '撤销来访' },
        ]),
      ),
    );
    const sync = await overview(bare);
    expect(sync.enabled).toBe(false);
    expect(sync.items.filter((x) => x.needsCleaning).map((x) => x.code)).toEqual(['A8060', 'A8061', 'A8063', 'A8064']);
    expect(sync.summary.needsCleaning).toBe(4);
    // 没接桥时没有要下发的东西：不留「待同步」
    expect(await stateOf('A8060')).toMatchObject({ desiredMode: 'free', desiredSource: 'checkout', syncStatus: 'idle' });
    expect((await boardTag(bare, 'A8060')).needsCleaning).toBe(true);
    expect((await boardTag(bare, 'A8062')).needsCleaning).toBe(false);

    const cleaned = ok(await api<{ updated: number }>(bare, ctx.owner, 'POST', '/api/lockers/clean-batch', { clientKey: randomUUID(), tagIds: [id('A8060'), id('A8061'), id('A8063'), id('A8064')] }));
    expect(cleaned.updated).toBe(4);
    expect((await overview(bare)).summary.needsCleaning).toBe(0);
    expect((await boardTag(bare, 'A8060')).needsCleaning).toBe(false);
    await cancel(bare, swapped);
  });

  await step('「待打扫」不被手动同步、发牌后撤销抹掉；打扫过的撤销以后还是打扫过的', async () => {
    // 接了桥：结账离场 → 待打扫
    await checkout(ctx.app, await enter(ctx.app, 'A8066'));
    expect(await item(ctx.app, 'A8066')).toMatchObject({ needsCleaning: true, desiredSource: 'checkout' });
    // 手动同步关锁：锁关上，待打扫还在，来源照写「手动同步」
    ok(await api(ctx.app, ctx.owner, 'POST', `/api/lockers/${id('A8066')}/sync`, { mode: 'free', reason: '异常状态校准' }));
    expect(await item(ctx.app, 'A8066')).toMatchObject({ needsCleaning: true, desiredSource: 'manual', desiredMode: 'free' });
    // 没打扫就发给下一位、又撤销：还是待打扫；在店期间不算
    const next = await enter(ctx.app, 'A8066');
    expect(await item(ctx.app, 'A8066')).toMatchObject({ inStore: true, needsCleaning: false, desiredSource: 'checkin' });
    ok(await api(ctx.app, ctx.owner, 'POST', `/api/lockers/${id('A8066')}/sync`, { mode: 'in', reason: '异常状态校准' }));
    await cancel(ctx.app, next);
    expect(await item(ctx.app, 'A8066')).toMatchObject({ needsCleaning: true, desiredSource: 'cancel' });
    expect((await boardTag(ctx.app, 'A8066')).needsCleaning).toBe(true);
    // 审计里的来源不带记号
    const [log] = await ctx.sql<{ source: string }[]>`
      SELECT detail->>'source' AS source FROM audit_logs WHERE action = 'locker_clothes_synced' AND target_id = ${id('A8066')} ORDER BY id DESC LIMIT 1`;
    expect(log!.source).toBe('cancel');
    // 打扫过：清掉；再发牌、撤销也不会又变成待打扫
    ok(await api(ctx.app, ctx.owner, 'POST', `/api/lockers/${id('A8066')}/clean`, { clientKey: randomUUID() }));
    expect((await item(ctx.app, 'A8066'))?.needsCleaning).toBe(false);
    await cancel(ctx.app, await enter(ctx.app, 'A8066'));
    expect((await item(ctx.app, 'A8066'))?.needsCleaning).toBe(false);
  });

  await step('下发成功、只推模式都不能算锁正常。接桥缺报与没接桥分开，批量恢复按原报修核对', async () => {
    const code = 'A8067';
    const tagId = id(code);
    const service = (body: unknown) => api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/tags/${tagId}/service`, body);
    const report = (fields: Record<string, string>) => recordBridgeCabinetStatus(ctx, { items: [{ code, ...fields }] });
    ok(await api(ctx.app, ctx.owner, 'POST', `/api/lockers/${tagId}/sync`, { mode: 'free', reason: '异常状态校准' }));
    await report({ runMode: 'free' });
    expect(await item(ctx.app, code)).toMatchObject({ syncStatus: 'synced', remoteRunStatus: null, remoteReportedAt: null });
    expect((await boardTag(ctx.app, code)).lockerReport).toEqual({ remoteRunStatus: null, remoteReportedAt: null });
    expect((await boardTag(bare, code)).lockerReport).toBeUndefined();
    ok(await service({ status: 'repair', note: '红牌清池：泰格锁离线，已下架待修' }));
    const restore = { status: 'normal', note: '锁已恢复', expectedVersion: (await boardTag(ctx.app, code)).serviceVersion };
    expect(restore.expectedVersion).toBeTruthy();
    expect((await service(restore)).status).toBe(409);
    await report({ runStatus: 'ok' });
    const partial = await overview(ctx.app);
    expect(partial.summary.ok).toBe(1);
    expect(partial.summary.missing).toBe(partial.summary.total - 1);
    ok(await service({ status: 'repair', note: '柜门坏了' }));
    expect((await service(restore)).status).toBe(409);
    const manual = { ...restore, note: '人工验收通过', expectedVersion: (await boardTag(ctx.app, code)).serviceVersion };
    expect((await boardTag(ctx.app, code)).serviceNote).toBe('柜门坏了');
    await report({ runStatus: 'lock_fault' });
    expect((await service(manual)).status).toBe(409);
    await report({ runStatus: 'ok' });
    ok(await service(manual));
    expect((await boardTag(ctx.app, code)).serviceStatus).toBe('normal');
  });

  await step('手牌板只透出这家店接着桥、15 分钟内报的锁故障：过期、拆掉桥都当不知道', async () => {
    taige.setCabinet('A8067', { runStatus: '1', sex: '1' });
    ok(await api(ctx.app, ctx.owner, 'POST', '/api/lockers/sync/reconcile', { pullCards: false }));
    expect((await boardTag(ctx.app, 'A8067')).lockerFault).toBe('comm_fault');
    expect(await item(ctx.app, 'A8067')).toMatchObject({ remoteRunStatus: 'comm_fault' });
    // 拆掉桥（同一个库）：库里留着的旧状态不挡发牌
    expect((await boardTag(bare, 'A8067')).lockerFault).toBeNull();
    expect(await item(bare, 'A8067')).toMatchObject({ remoteRunStatus: null });

    // 桥连不上，15 分钟没有新的柜况
    await ctx.sql`UPDATE locker_sync_states SET remote_reported_at = now() - interval '16 minutes' WHERE tag_id = ${id('A8067')}`;
    expect((await boardTag(ctx.app, 'A8067')).lockerFault).toBeNull();
    const stale = await overview(ctx.app);
    expect(stale.items.find((x) => x.code === 'A8067')).toMatchObject({ remoteRunStatus: null });
    expect(stale.summary).toMatchObject({ commFault: 0, fault: 0, stale: 1 });
    await recordBridgeCabinetStatus(ctx, { items: [{ code: 'A8067', cardUid: '11223344' }] });
    expect((await overview(ctx.app)).summary.stale).toBe(1);
    // 开关锁下发成功不等于重新报过柜况：不能把旧的「离线」又当成刚报的
    ok(await api(ctx.app, ctx.owner, 'POST', `/api/lockers/${id('A8067')}/sync`, { mode: 'free', reason: '异常状态校准' }));
    expect((await boardTag(ctx.app, 'A8067')).lockerFault).toBeNull();
    // 桥回来了重新报：照常透出
    ok(await api(ctx.app, ctx.owner, 'POST', '/api/lockers/sync/reconcile', { pullCards: false }));
    expect((await boardTag(ctx.app, 'A8067')).lockerFault).toBe('comm_fault');
    taige.setCabinet('A8067', { runStatus: '0', sex: '1' });
    ok(await api(ctx.app, ctx.owner, 'POST', '/api/lockers/sync/reconcile', { pullCards: false }));
  });

  await step('营业中途接上桥：在店客人的柜按「在店」补齐；人工设过的、反结账回来的不动；再跑一遍什么都不重复', async () => {
    // 没接桥时进来的三位：A8060 库里有这一行、没有期望状态（只报过柜况）；A8068 库里没有这一行；A8062 是换牌换到的，留着上一位的「空闲」
    await ctx.sql`DELETE FROM locker_sync_states WHERE tag_id IN (${id('A8060')}, ${id('A8068')})`;
    await ctx.sql`INSERT INTO locker_sync_states (tag_id, store_id, tag_code, remote_mode, remote_run_status, remote_reported_at) VALUES (${id('A8060')}, 1, 'A8060', 'free', 'ok', now())`;
    await ctx.sql`
      INSERT INTO locker_sync_states (tag_id, store_id, tag_code, desired_mode, desired_seq, desired_source, desired_at, applied_mode, sync_status)
      VALUES (${id('A8062')}, 1, 'A8062', 'free', 3, 'cleaned', now() - interval '1 hour', 'free', 'synced')
      ON CONFLICT (tag_id) DO UPDATE SET desired_mode = 'free', desired_seq = 3, desired_source = 'cleaned', desired_at = now() - interval '1 hour', applied_mode = 'free', sync_status = 'synced'`;
    const before = await enter(bare, 'A8060');
    const fresh = await enter(bare, 'A8068');
    const swapped = await enter(bare, 'A8061');
    ok(await api(bare, ctx.owner, 'POST', `/api/frontdesk/visits/${swapped}/swap`, { clientKey: randomUUID(), toTagCode: 'A8062', reason: '客人要求换柜' }));
    expect(await stateOf('A8068')).toBeUndefined();
    // 接上以后：一位人工设了「同步关锁」（客人外出），一位反结账回来（店主：反结账不自动解锁）
    const manual = await enter(ctx.app, 'A8063');
    ok(await api(ctx.app, ctx.owner, 'POST', `/api/lockers/${id('A8063')}/sync`, { mode: 'free', reason: '前台应急关锁' }));
    const reopened = await enter(ctx.app, 'A8065');
    const paidId = await checkout(ctx.app, reopened);
    ok(await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${paidId}/void`, { reason: '收款方式记错' }));

    expect((await item(ctx.app, 'A8065'))?.manualEntryVisitId).toBeNull();
    const audits = await syncedAudits();
    expect(await sweep()).toBe(3);
    for (const code of ['A8060', 'A8068', 'A8062']) {
      expect(await stateOf(code), code).toMatchObject({ desiredMode: 'in', appliedMode: 'in', syncStatus: 'synced' });
      expect(modeOf(code), code).toBe('1');
    }
    expect(await stateOf('A8063')).toMatchObject({ desiredMode: 'free', desiredSource: 'manual' });
    expect(await stateOf('A8065')).toMatchObject({ desiredMode: 'free', desiredSource: 'checkout' });
    expect(await syncedAudits()).toBe(audits + 3);

    const seqs = await ctx.sql`SELECT tag_id, desired_seq FROM locker_sync_states ORDER BY tag_id`;
    const calls = taige.requests.length;
    expect(await sweep()).toBe(0);
    expect(await ctx.sql`SELECT tag_id, desired_seq FROM locker_sync_states ORDER BY tag_id`).toEqual(seqs);
    expect(await syncedAudits()).toBe(audits + 3);
    expect(taige.requests.length).toBe(calls);
    for (const v of [before, fresh, swapped, manual, reopened]) await cancel(ctx.app, v);
  });

  await step('接桥后，早于上次离场的补录只提示人工同步。一次开柜不消除提示', async () => {
    const code = 'A8064';
    await checkout(bare, await enter(bare, code));
    const visit = ok(
      await api<{ visits: { id: number }[] }>(bare, ctx.owner, 'POST', '/api/frontdesk/checkins', {
        clientKey: randomUUID(),
        guests: [{ tagCode: code, zone: 'male' }],
        backfill: { slipNo: 'LK-8064', at: new Date(Date.now() - 3600000).toISOString() },
      }),
      201,
    ).visits[0]!.id;
    const before = await stateOf(code);
    const target = { manualEntryVisitId: visit, desiredMode: 'free' };
    expect((await item(bare, code))?.manualEntryVisitId).toBeNull();
    ok(await api(ctx.app, ctx.owner, 'POST', '/api/lockers/sync/reconcile', {}));
    await sweep();
    expect(await stateOf(code)).toEqual(before);
    expect(await item(ctx.app, code)).toMatchObject(target);
    ok(await api(ctx.app, ctx.owner, 'POST', `/api/lockers/${id(code)}/open`, { reason: '核对一次开柜' }));
    expect(await item(ctx.app, code)).toMatchObject(target);
    ok(await api(ctx.app, ctx.owner, 'POST', `/api/lockers/${id(code)}/sync`, { mode: 'in', reason: '核对补录解锁' }));
    expect(await item(ctx.app, code)).toMatchObject({ manualEntryVisitId: null, desiredMode: 'in' });
    await cancel(ctx.app, visit);
  });

  await step('点「立即对账」就能看到在店客人的柜在等着补；「一键重试」当场补上', async () => {
    const v = await enter(bare, 'A8069');
    const seen = ok(await api<LockerSyncOverview>(ctx.app, ctx.owner, 'POST', '/api/lockers/sync/reconcile', { pullCards: false }));
    expect(seen.items.find((x) => x.code === 'A8069')).toMatchObject({ inStore: true, desiredMode: 'in', syncStatus: 'pending' });
    expect(ok(await api(ctx.app, ctx.owner, 'POST', '/api/lockers/sync/retry', {}))).toMatchObject({ attempted: 1, succeeded: 1, failed: 0, remaining: 0 });
    expect(modeOf('A8069')).toBe('1');
    await cancel(ctx.app, v);
  });

  await step('桥恢复以后不再一分钟只补 10 个：先补在店要解锁的，再补别的', async () => {
    const codes = Array.from({ length: 30 }, (_, i) => `B${String(8101 + i)}`);
    await addTags(codes);
    const inStore = codes.slice(24);
    const empty = codes.slice(0, 24);
    const visits: number[] = [];
    for (const c of inStore) visits.push(await enter(bare, c));
    // 空柜要关锁的先排上（等得更久），在店要解锁的后排上
    await ctx.sql`
      INSERT INTO locker_sync_states (tag_id, store_id, tag_code, desired_mode, desired_seq, desired_source, desired_at, sync_status, next_retry_at, updated_at)
      SELECT id, store_id, code, 'free', 1, 'cancel', now(), 'pending', now(), now() - interval '10 minutes' FROM hand_tags WHERE code IN ${ctx.sql(empty)}
      UNION ALL
      SELECT id, store_id, code, 'in', 1, 'checkin', now(), 'pending', now(), now() FROM hand_tags WHERE code IN ${ctx.sql(inStore)}`;
    const from = taige.requests.length;
    expect(await sweep()).toBe(30);
    const modes = taige.requests.slice(from).filter((r) => r.path === '/clothes/setCabinetIn' || r.path === '/clothes/setCabinetFree');
    expect(modes.map((r) => r.path)).toEqual([...inStore.map(() => '/clothes/setCabinetIn'), ...empty.map(() => '/clothes/setCabinetFree')]);
    for (const v of visits) await cancel(ctx.app, v);
  });

  await step('桥不回话时「一键重试」试一个就停，说得清还剩几个', async () => {
    await ctx.sql`
      UPDATE locker_sync_states SET desired_mode = 'free', desired_seq = desired_seq + 1, sync_status = 'failed', next_retry_at = now()
      WHERE tag_code IN ('B8101', 'B8102', 'B8103', 'B8104', 'B8105')`;
    taige.failWith = { httpStatus: 500 };
    const from = taige.requests.length;
    try {
      const r = ok(await api(ctx.app, ctx.owner, 'POST', '/api/lockers/sync/retry', {}));
      expect(r).toMatchObject({ attempted: 1, succeeded: 0, failed: 1, bridgeUnavailable: true, remaining: 4 });
      expect(taige.requests.slice(from).filter((x) => x.path.startsWith('/clothes/setCabinet'))).toHaveLength(1);
    } finally {
      taige.failWith = null;
    }
    // 桥回来了：再点一次，机器慢没轮到的由每分钟任务接着补，合起来一个不落
    const again = ok(await api<LockerRetryResult>(ctx.app, ctx.owner, 'POST', '/api/lockers/sync/retry', {}));
    expect(again).toMatchObject({ failed: 0, bridgeUnavailable: false });
    expect(again.attempted + again.remaining).toBe(5);
    expect(again.succeeded + (await sweep())).toBe(5);
  });

  await step('手机柜驱动拿掉以后：还预留着的手牌放回来能发；人工暂停的不动', async () => {
    const note = '正在自动释放手机柜 P012（系统：放成了或确定没放成就恢复）';
    await ctx.sql`UPDATE hand_tags SET service_status = 'paused', service_note = ${note} WHERE code = 'B8106'`;
    await ctx.sql`UPDATE hand_tags SET service_status = 'paused', service_note = '柜门坏了' WHERE code = 'B8107'`;
    expect(await sweepReturnedPhoneLockers({ sql: ctx.sql, config: bareConfig })).toBe(0);
    const rows = await ctx.sql<
      { code: string; serviceStatus: string; serviceNote: string | null }[]
    >`SELECT code, service_status, service_note FROM hand_tags WHERE code IN ('B8106', 'B8107') ORDER BY code`;
    expect([...rows]).toEqual([
      { code: 'B8106', serviceStatus: 'normal', serviceNote: null },
      { code: 'B8107', serviceStatus: 'paused', serviceNote: '柜门坏了' },
    ]);
    const logs = await ctx.sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM audit_logs WHERE action = 'locker_select_released' AND target_id = ${id('B8106')}`;
    expect(logs).toHaveLength(1);
    expect(logs[0]!.detail).toMatchObject({ auto: true, no: 'P012', code: 'B8106', ok: false });
    // 再跑一遍不重复写
    await sweepReturnedPhoneLockers({ sql: ctx.sql, config: bareConfig });
    expect(await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'locker_select_released' AND target_id = ${id('B8106')}`).toHaveLength(1);
    await cancel(ctx.app, await enter(ctx.app, 'B8106'));
  });
});
