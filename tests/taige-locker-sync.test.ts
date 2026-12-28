// 泰格锁具 V4.0 衣柜全生命周期联动、异步补偿与柜况权限集成测试（店主 2026-12-27）：
//   ① 权限收敛：front.staff 可访问柜况同步、远程开衣柜与手动同步；male.staff / dining.staff 全部 403；
//   ② 开牌解锁 → 锁牌外出保持原模式（不转消费模式）→ 换牌（旧关新开）→ 结账关锁 → 反结账不自动解锁（标模式不一致，手动点同步解锁）→ 撤销来访关锁；
//   ③ 断网/故障非阻塞与补偿重试：泰格 500 时开牌照常 201、状态记 uncertain/failed；恢复后批量重试/定时任务自动追平；
//   ④ 泰格主动推送回调与卡号对账：推送锁具异常立刻告警；对账拉卡号检出芯片号不一致。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { FrontdeskBoard } from '../src/shared/frontdesk';
import type { LockerCleanOpLookupResult, LockerSyncOverview } from '../src/shared/lockers';
import { startMockTaigeServer, startTaigeLockerBridge, type MockTaigeServer, type TaigeLockerBridge } from '../src/server/devices/taige-v4-bridge';
import { reconcileClothesLockers, sweepClothesLockerSync, waitForLockerSyncIdle } from '../src/server/modules/locker-sync';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

const BRIDGE_TOKEN = 'taige_test_bridge_token_32_chars_min_01';
const KEYS = ['LOCKER_DRIVER', 'LOCKER_BRIDGE_URL', 'LOCKER_BRIDGE_TOKEN', 'LOCKER_CAPABILITIES'] as const;
const prevEnv = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

let taige: MockTaigeServer;
let bridge: TaigeLockerBridge;
let ctx: TestContext;
let frontStaff = '';
let maleStaff = '';
let diningStaff = '';

const hire = async (username: string, position: string) => {
  const created = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: username, position, password: PASSWORD });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
  return login(ctx.app, username);
};

beforeAll(async () => {
  taige = await startMockTaigeServer({ lidoId: '16' });
  bridge = await startTaigeLockerBridge({
    token: BRIDGE_TOKEN,
    taigeUrl: taige.url,
    lidoId: '16',
    mapping: { vipSpaceCode: 'VIP' },
  });
  Object.assign(process.env, {
    LOCKER_DRIVER: 'http',
    LOCKER_BRIDGE_URL: bridge.url,
    LOCKER_BRIDGE_TOKEN: BRIDGE_TOKEN,
    LOCKER_CAPABILITIES: 'open,sync',
  });
  ctx = await setup();
  frontStaff = await hire('tg_front_staff', 'front.staff');
  maleStaff = await hire('tg_male_staff', 'male.staff');
  diningStaff = await hire('tg_dining_staff', 'dining.staff');
  // 开班以支持结账与反结账
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  expect((await api(ctx.app, frontStaff, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});

afterAll(async () => {
  await waitForLockerSyncIdle();
  for (const k of KEYS) {
    if (prevEnv[k] === undefined) delete process.env[k];
    else process.env[k] = prevEnv[k];
  }
  await ctx?.close();
  await bridge?.close();
  await taige?.close();
});

test('泰格 V4.0 衣柜联动、权限边界、异常补偿与双向对账', async ({ step }) => {
  let tagA = 0;
  let tagB = 0;
  let tagC = 0;

  await step('准备测试衣柜与核对权限边界：仅前厅部、总经办、技术支持部与总裁可用柜况与同步接口', async () => {
    const [a] = await ctx.sql<{ id: number }[]>`INSERT INTO hand_tags (code, zone, kind, card_uid) VALUES ('A8060', 'male', 'normal', '04A1B2C3') RETURNING id`;
    const [b] = await ctx.sql<{ id: number }[]>`INSERT INTO hand_tags (code, zone, kind, card_uid) VALUES ('A8061', 'male', 'normal', '04A1B2C4') RETURNING id`;
    const [c] = await ctx.sql<{ id: number }[]>`INSERT INTO hand_tags (code, zone, kind, card_uid) VALUES ('A8062', 'male', 'normal', '04A1B2C5') RETURNING id`;
    tagA = Number(a!.id);
    tagB = Number(b!.id);
    tagC = Number(c!.id);

    for (const denied of [maleStaff, diningStaff]) {
      expect((await api(ctx.app, denied, 'GET', '/api/lockers/controller')).status).toBe(403);
      expect((await api(ctx.app, denied, 'GET', '/api/lockers/sync')).status).toBe(403);
      expect((await api(ctx.app, denied, 'POST', `/api/lockers/${tagA}/open`, { reason: '客人忘带手牌' })).status).toBe(403);
      expect((await api(ctx.app, denied, 'POST', `/api/lockers/${tagA}/sync`, { mode: 'in', reason: '异常校准' })).status).toBe(403);
      expect((await api(ctx.app, denied, 'POST', '/api/lockers/sync/reconcile', { pullCards: false })).status).toBe(403);
    }

    // 前厅部普通员工可以查看控制器、远程开衣柜、查看同步总览
    const info = await api(ctx.app, frontStaff, 'GET', '/api/lockers/controller');
    expect(info.status).toBe(200);
    expect(info.body).toMatchObject({ driver: 'http', canOpen: true, canSync: true });
    const opened = await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagA}/open`, { reason: '客人忘带手牌' });
    expect(opened.status).toBe(200);
    expect(opened.body).toMatchObject({ opened: true, code: 'A8060' });
    expect(taige.cabinets.get('A|8060|1')?.openCount).toBe(1);
  });

  await step('前台生命周期联动：开牌解锁 → 锁牌外出不转消费模式 → 换牌旧关新开 → 结账关锁 → 反结账不自动解锁（手动恢复）→ 撤销关锁', async () => {
    // 1. 开牌：A8060 进场解锁
    const enter = await api<{ visits: { id: number; tagCode: string }[] }>(ctx.app, frontStaff, 'POST', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: [{ tagCode: 'A8060', zone: 'male' }],
    });
    expect(enter.status, JSON.stringify(enter.body)).toBe(201);
    const visitId = enter.body.visits[0]!.id;
    await waitForLockerSyncIdle();
    expect(taige.cabinets.get('A|8060|1')?.runMode).toBe('1');

    // 2. 锁牌外出：按店主决定不转泰格消费模式，保持进场模式 '1'
    const away = await api(ctx.app, frontStaff, 'POST', `/api/frontdesk/visits/${visitId}/away-lock`, {
      clientKey: randomUUID(),
      minutes: null,
      deposit: null,
      keepAt: '前台',
    });
    expect(away.status, JSON.stringify(away.body)).toBe(200);
    await waitForLockerSyncIdle();
    expect(taige.cabinets.get('A|8060|1')?.runMode).toBe('1');
    expect((await api(ctx.app, frontStaff, 'POST', `/api/frontdesk/visits/${visitId}/away-unlock`, { clientKey: randomUUID() })).status).toBe(200);

    // 3. 换牌：A8060 进待清洁（蓝光消费态 '2'，发卡台拦截不可发），A8061 进场暖光解锁（'1'）
    const swapped = await api(ctx.app, frontStaff, 'POST', `/api/frontdesk/visits/${visitId}/swap`, {
      clientKey: randomUUID(),
      toTagCode: 'A8061',
      reason: '客人要求换柜',
    });
    expect(swapped.status, JSON.stringify(swapped.body)).toBe(200);
    await waitForLockerSyncIdle();
    expect(taige.cabinets.get('A|8060|1')?.runMode).toBe('2');
    expect(taige.cabinets.get('A|8061|1')?.runMode).toBe('1');
    const blockedCleaning = await api<{ error?: { code?: string } }>(ctx.app, frontStaff, 'POST', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: [{ tagCode: 'A8060', zone: 'male' }],
    });
    expect(blockedCleaning.status).toBe(422);
    expect(blockedCleaning.body.error?.code).toBe('TAG_OUT_OF_SERVICE');

    // 3b. 服务员刷泰格清扫卡：泰格推送 A8060 变为 free（灭灯）→ 柚子自动把待清洁恢复为空闲可发
    const cleanerPush = await ctx.app.inject({
      method: 'POST',
      url: '/api/lockers/bridge/cabinet-status',
      headers: { authorization: `Bearer ${BRIDGE_TOKEN}` },
      payload: {
        command: 'A2',
        items: [{ code: 'A8060', runMode: 'free', runStatus: 'ok', sellStatus: 'unsold', handStatus: 'absent' }],
      },
    });
    expect(cleanerPush.statusCode).toBe(200);
    const [aAfterClean] = await ctx.sql<{ serviceStatus: string }[]>`SELECT service_status FROM hand_tags WHERE id = ${tagA}`;
    expect(aAfterClean!.serviceStatus).toBe('normal');

    // 4. 结账离场：A8061 自动进待清洁（蓝光消费态 '2'），手牌板同步显示 cleaning=1
    const preview = (await api<CheckoutPreview>(ctx.app, frontStaff, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body;
    const paid = await api<{ id: number }>(ctx.app, frontStaff, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [visitId],
      expectedTotal: preview.totalAmount,
      payments: preview.totalAmount > 0 ? [{ method: 'cash', amount: preview.totalAmount }] : [],
    });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    await waitForLockerSyncIdle();
    expect(taige.cabinets.get('A|8061|1')?.runMode).toBe('2');
    const boardCleaning = (await api<FrontdeskBoard>(ctx.app, frontStaff, 'GET', '/api/frontdesk/board')).body;
    expect(boardCleaning.stats.cleaning).toBe(1);
    expect(boardCleaning.tags.find((x) => x.code === 'A8061')).toMatchObject({
      serviceStatus: 'cleaning',
      lockerSync: expect.objectContaining({ desiredMode: 'out', remoteMode: 'out' }),
    });

    // 5. 反结账：允许清除刚标的 cleaning 恢复在店，但泰格默认不自动解锁（保持蓝光 '2'）；柜况页检测到 mode_mismatch；前厅手动点「同步解锁」恢复暖光 '1'
    const voided = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${paid.body.id}/void`, { reason: '收款方式记错' });
    expect(voided.status, JSON.stringify(voided.body)).toBe(200);
    await waitForLockerSyncIdle();
    expect(taige.cabinets.get('A|8061|1')?.runMode).toBe('2');

    const overviewAfterVoid = (await api<LockerSyncOverview>(ctx.app, frontStaff, 'GET', '/api/lockers/sync')).body;
    const itemB = overviewAfterVoid.items.find((x) => x.tagId === tagB);
    expect(itemB).toMatchObject({ inStore: true, expectedMode: 'in', remoteMode: 'out', issues: expect.arrayContaining(['mode_mismatch']) });

    const manualUnlock = await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagB}/sync`, { mode: 'in', reason: '反结账恢复解锁' });
    expect(manualUnlock.status).toBe(200);
    expect(manualUnlock.body).toMatchObject({ ok: true, mode: 'in' });
    expect(taige.cabinets.get('A|8061|1')?.runMode).toBe('1');

    // 6. 撤销来访：开错牌不标脏柜，直接空闲灭灯关锁（'0'）
    const cancelled = await api(ctx.app, frontStaff, 'POST', `/api/frontdesk/visits/${visitId}/cancel`, { reason: '测试撤销' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    await waitForLockerSyncIdle();
    expect(taige.cabinets.get('A|8061|1')?.runMode).toBe('0');
    const [bAfterCancel] = await ctx.sql<{ serviceStatus: string }[]>`SELECT service_status FROM hand_tags WHERE id = ${tagB}`;
    expect(bAfterCancel!.serviceStatus).toBe('normal');

    // 7. 单柜与本区「清洁完成」：系统确认清扫完毕 → 恢复空闲并下发 free 灭灯锁柜
    const markOutB = await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagB}/sync`, { mode: 'out', reason: '标记蓝光待清洁' });
    expect(markOutB.status).toBe(200);
    expect(taige.cabinets.get('A|8061|1')?.runMode).toBe('2');
    const cleanedOne = await api<{ code: string; synced: { ok: boolean; mode: string } }>(ctx.app, frontStaff, 'POST', `/api/lockers/${tagB}/cleaned`, {
      clientKey: randomUUID(),
      reason: '清扫完毕',
    });
    expect(cleanedOne.status, JSON.stringify(cleanedOne.body)).toBe(200);
    expect(cleanedOne.body).toMatchObject({ code: 'A8061', synced: { ok: true, mode: 'free' } });
    expect(taige.cabinets.get('A|8061|1')?.runMode).toBe('0');

    expect((await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagA}/sync`, { mode: 'out', reason: '标记蓝光待清洁' })).status).toBe(200);
    expect((await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagB}/sync`, { mode: 'out', reason: '标记蓝光待清洁' })).status).toBe(200);
    const zoneCleaned = await api<{ cleanedCodes: string[]; skippedCodes: string[] }>(ctx.app, frontStaff, 'POST', '/api/lockers/zones/cleaned', {
      clientKey: randomUUID(),
      zoneKey: 'male:A',
      excludeCodes: ['A8061'],
      reason: '男宾A区清扫完',
    });
    expect(zoneCleaned.status, JSON.stringify(zoneCleaned.body)).toBe(200);
    expect(zoneCleaned.body).toMatchObject({ cleanedCodes: ['A8060'], skippedCodes: ['A8061'] });
    await waitForLockerSyncIdle();
    expect(taige.cabinets.get('A|8060|1')?.runMode).toBe('0');
    expect(taige.cabinets.get('A|8061|1')?.runMode).toBe('2');
    expect((await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagB}/cleaned`, { clientKey: randomUUID(), reason: '清扫完毕' })).status).toBe(200);
    await waitForLockerSyncIdle();
  });

  await step('泰格故障非阻塞与补偿重试：开牌不因锁具 500 失败；恢复后一键重试或定时任务自动追平', async () => {
    taige.failWith = { httpStatus: 500 };
    const enterC = await api<{ visits: { id: number }[] }>(ctx.app, frontStaff, 'POST', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: [{ tagCode: 'A8062', zone: 'male' }],
    });
    expect(enterC.status, JSON.stringify(enterC.body)).toBe(201);
    await waitForLockerSyncIdle();
    const failedOverview = (await api<LockerSyncOverview>(ctx.app, frontStaff, 'GET', '/api/lockers/sync')).body;
    const itemC = failedOverview.items.find((x) => x.tagId === tagC);
    expect(itemC).toMatchObject({ desiredMode: 'in', syncStatus: 'uncertain' });
    expect(failedOverview.summary.failed).toBeGreaterThanOrEqual(1);

    // 恢复泰格服务后手动点批量重试，立即成功追平
    taige.failWith = null;
    const retried = await api<{ attempted: number; succeeded: number; failed: number }>(ctx.app, frontStaff, 'POST', '/api/lockers/sync/retry', {});
    expect(retried.status).toBe(200);
    expect(retried.body).toMatchObject({ attempted: 1, succeeded: 1, failed: 0 });
    expect(taige.cabinets.get('A|8062|1')?.runMode).toBe('1');

    // 再次制造失败并把 next_retry_at 拨回过去，验证每分钟后台任务 sweepClothesLockerSync 自动补偿
    taige.failWith = { errorId: '3' };
    expect((await api(ctx.app, frontStaff, 'POST', `/api/frontdesk/visits/${enterC.body.visits[0]!.id}/cancel`, { reason: '测试定时重试' })).status).toBe(200);
    await waitForLockerSyncIdle();
    expect((await api<LockerSyncOverview>(ctx.app, frontStaff, 'GET', '/api/lockers/sync')).body.items.find((x) => x.tagId === tagC)?.syncStatus).toBe('failed');

    taige.failWith = null;
    await ctx.sql`UPDATE locker_sync_states SET next_retry_at = now() - interval '1 second' WHERE tag_id = ${tagC}`;
    expect(await sweepClothesLockerSync({ sql: ctx.sql, config: ctx.config })).toBe(1);
    expect(taige.cabinets.get('A|8062|1')?.runMode).toBe('0');

    // R38 单条故障隔离：两张待重试柜中第一张意外抛错时，第二张照样在同一次 sweep 中重试成功
    await ctx.sql`
      UPDATE locker_sync_states
      SET desired_mode = 'in',
          desired_seq = desired_seq + 1,
          sync_status = 'failed',
          next_retry_at = now() - interval '1 second',
          updated_at = CASE WHEN tag_id = ${tagA} THEN now() - interval '2 minutes' ELSE now() - interval '1 minute' END
      WHERE tag_id IN (${tagA}, ${tagC})`;
    const realCtl = (await import('../src/server/devices/locker-controller')).lockerControllerFor(ctx.config.lockers);
    const realSet = realCtl.setClothesMode.bind(realCtl);
    let calls = 0;
    const orig = realCtl.setClothesMode;
    realCtl.setClothesMode = async (meta, mode) => {
      calls += 1;
      if (meta.code === 'A8060') throw new Error('模拟单柜异常');
      return realSet(meta, mode);
    };
    try {
      await expect(sweepClothesLockerSync({ sql: ctx.sql, config: ctx.config })).rejects.toThrow('模拟单柜异常');
      expect(calls).toBeGreaterThanOrEqual(2);
      expect(taige.cabinets.get('A|8062|1')?.runMode).toBe('1');
    } finally {
      realCtl.setClothesMode = orig;
      // 还原两张测试柜为已同步空闲状态，避免影响后续对账断言
      await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagA}/sync`, { mode: 'free', reason: '恢复测试柜状态' });
      await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagC}/sync`, { mode: 'free', reason: '恢复测试柜状态' });
    }
  });

  await step('双向对账与回调推送：泰格推送锁具异常立刻标红；对账拉卡号检出芯片号不一致', async () => {
    // 1. 柜锁桥未带密钥回 401；带正确密钥推送 A8060 锁具异常
    expect((await ctx.app.inject({ method: 'POST', url: '/api/lockers/bridge/cabinet-status', payload: { items: [] } })).statusCode).toBe(401);
    const push = await ctx.app.inject({
      method: 'POST',
      url: '/api/lockers/bridge/cabinet-status',
      headers: { authorization: `Bearer ${BRIDGE_TOKEN}` },
      payload: {
        command: 'A2',
        items: [{ code: 'A8060', runMode: 'free', runStatus: 'lock_fault', sellStatus: 'unsold', handStatus: 'absent' }],
      },
    });
    expect(push.statusCode).toBe(200);
    expect(push.json()).toEqual({ ok: true, updated: 1 });

    // 2. 泰格侧 A8060 芯片号与柚子本地（04A1B2C3）不同，对账带 pullCards=true 检出 card_mismatch
    taige.setCabinet('A8060', { runStatus: '2', cardNumber: '04FFFFFF', sex: '1' });
    const reconciled = await api<LockerSyncOverview>(ctx.app, frontStaff, 'POST', '/api/lockers/sync/reconcile', { pullCards: true });
    expect(reconciled.status).toBe(200);
    const itemA = reconciled.body.items.find((x) => x.tagId === tagA);
    expect(itemA).toMatchObject({
      remoteRunStatus: 'lock_fault',
      remoteCardUid: '04FFFFFF',
      localCardUid: '04A1B2C3',
      issues: expect.arrayContaining(['hardware_fault', 'card_mismatch']),
    });
    expect(reconciled.body.summary.fault).toBeGreaterThanOrEqual(1);
    expect(reconciled.body.summary.cardMismatch).toBeGreaterThanOrEqual(1);

    // 3. 发卡台实况同步：GET /api/frontdesk/board 同步透出锁具报警数与该柜远端故障状态，供发卡台自动分牌跳过并标红
    const boardAlarm = (await api<FrontdeskBoard>(ctx.app, frontStaff, 'GET', '/api/frontdesk/board')).body;
    expect(boardAlarm.stats.lockerAlarms).toBeGreaterThanOrEqual(1);
    expect(boardAlarm.tags.find((x) => x.code === 'A8060')?.lockerSync).toMatchObject({
      remoteRunStatus: 'lock_fault',
      issues: expect.arrayContaining(['hardware_fault']),
    });
  });

  await step('Codex P1 回归：事务内定序防迟到派发覆盖新客、万能卡开女宾/VIP柜透传元数据、桥不可达时定时任务快速熔断', async () => {
    // 1. P1 #1：结账事务内已落盘 out（待清洁），清扫完后立即被新客人重开牌推进为更高版本 in；即便旧异步派发迟到，也不会把新客人的柜覆盖关锁
    const [dRow] = await ctx.sql<{ id: number }[]>`INSERT INTO hand_tags (code, zone, kind) VALUES ('D6750', 'female', 'normal') RETURNING id`;
    const [vipRow] = await ctx.sql<{ id: number }[]>`INSERT INTO hand_tags (code, zone, kind, vip_level) VALUES ('9058', 'male', 'vip', 2) RETURNING id`;
    const dId = Number(dRow!.id);
    const enter1 = await api<{ visits: { id: number }[] }>(ctx.app, frontStaff, 'POST', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: [{ tagCode: 'D6750', zone: 'female' }],
    });
    expect(enter1.status).toBe(201);
    await waitForLockerSyncIdle();
    const preview1 = (await api<CheckoutPreview>(ctx.app, frontStaff, 'GET', `/api/frontdesk/checkout-preview?ids=${enter1.body.visits[0]!.id}`)).body;
    const paid1 = await api<{ id: number }>(ctx.app, frontStaff, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [enter1.body.visits[0]!.id],
      expectedTotal: preview1.totalAmount,
      payments: preview1.totalAmount > 0 ? [{ method: 'cash', amount: preview1.totalAmount }] : [],
    });
    expect(paid1.status).toBe(200);
    const [seqAfterCheckout] = await ctx.sql<{ desiredMode: string; desiredSeq: string }[]>`SELECT desired_mode, desired_seq FROM locker_sync_states WHERE tag_id = ${dId}`;
    expect(seqAfterCheckout!.desiredMode).toBe('out');
    await waitForLockerSyncIdle();
    expect((await api(ctx.app, frontStaff, 'POST', `/api/lockers/${dId}/cleaned`, { clientKey: randomUUID(), reason: '清扫完毕' })).status).toBe(200);

    // 紧接着新客人拿到同一张 D6750 开牌，事务内原子递增 desired_seq 为 in
    const enter2 = await api<{ visits: { id: number }[] }>(ctx.app, frontStaff, 'POST', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: [{ tagCode: 'D6750', zone: 'female' }],
    });
    expect(enter2.status).toBe(201);
    await waitForLockerSyncIdle();
    const [seqAfterReCheckin] = await ctx.sql<{ desiredMode: string; desiredSeq: string; appliedMode: string }[]>`
      SELECT desired_mode, desired_seq, applied_mode FROM locker_sync_states WHERE tag_id = ${dId}`;
    expect(Number(seqAfterReCheckin!.desiredSeq)).toBeGreaterThan(Number(seqAfterCheckout!.desiredSeq));
    expect(seqAfterReCheckin!.desiredMode).toBe('in');
    expect(seqAfterReCheckin!.appliedMode).toBe('in');
    expect(taige.cabinets.get('D|6750|0')?.runMode).toBe('1');
    expect((await api(ctx.app, frontStaff, 'POST', `/api/frontdesk/visits/${enter2.body.visits[0]!.id}/cancel`, { reason: '清理测试来访' })).status).toBe(200);
    await waitForLockerSyncIdle();

    // 2. P1 #2：万能卡应急开柜透传女宾普通柜（sex='0', type='15'）与男宾 VIP 柜（spaceCode='VIP', type='6'）元数据
    const mRes = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/frontdesk/master-tags', { code: 'M99', name: '泰格测试万能卡', cardUid: '04AA9901' });
    expect(mRes.status, JSON.stringify(mRes.body)).toBe(201);
    const reqCountBefore = taige.requests.length;
    const openFemale = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/master-tags/swipe-open', {
      masterTagId: mRes.body.id,
      lockerCode: 'D6750',
      lockerKind: 'clothes',
      reason: '女宾柜应急开柜',
      eventKey: randomUUID(),
    });
    expect(openFemale.status, JSON.stringify(openFemale.body)).toBe(200);
    expect(openFemale.body).toMatchObject({ opened: true });

    const openVip = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/master-tags/swipe-open', {
      masterTagId: mRes.body.id,
      lockerCode: '9058',
      lockerKind: 'clothes',
      reason: 'VIP柜应急开柜',
      eventKey: randomUUID(),
    });
    expect(openVip.status, JSON.stringify(openVip.body)).toBe(200);
    expect(openVip.body).toMatchObject({ opened: true });
    const openReqs = taige.requests.slice(reqCountBefore).filter((r) => r.path === '/clothes/setCabinetOpen');
    expect(openReqs).toHaveLength(2);
    expect((openReqs[0]!.body as { data: unknown[] }).data[0]).toMatchObject({ cabinetSpaceCode: 'D', cabinetSerialNumber: '6750', cabinetSex: '0', cabinetTypeId: '15' });
    expect((openReqs[1]!.body as { data: unknown[] }).data[0]).toMatchObject({ cabinetSpaceCode: 'VIP', cabinetSerialNumber: '9058', cabinetSex: '1', cabinetTypeId: '6' });

    // 3. P1 #3：桥不可达（500 → uncertain）时，每分钟 sweepClothesLockerSync 遇到第 1 个不可达衣柜即熔断并跳过对账，绝不串行阻塞 50 次超时
    await ctx.sql`
      INSERT INTO locker_sync_states (tag_id, store_id, tag_code, desired_mode, desired_seq, sync_status, next_retry_at)
      VALUES (${Number(vipRow!.id)}, 1, '9058', 'free', 1, 'failed', now() - interval '1 second')
      ON CONFLICT (tag_id) DO UPDATE SET desired_mode = 'free', desired_seq = locker_sync_states.desired_seq + 1, sync_status = 'failed', next_retry_at = now() - interval '1 second'`;
    await ctx.sql`
      UPDATE locker_sync_states
      SET desired_mode = 'free', desired_seq = desired_seq + 1, sync_status = 'failed', next_retry_at = now() - interval '1 second'
      WHERE tag_id IN (${tagA}, ${tagB}, ${tagC}, ${dId})`;
    taige.failWith = { httpStatus: 500 };
    const beforeSweepReqs = taige.requests.length;
    try {
      expect(await sweepClothesLockerSync({ sql: ctx.sql, config: ctx.config }, new Date(Date.now() + 10 * 60_000))).toBe(0);
      const modeCalls = taige.requests.slice(beforeSweepReqs).filter((r) => r.path === '/clothes/setCabinetFree' || r.path === '/clothes/setCabinetIn');
      const statusCalls = taige.requests.slice(beforeSweepReqs).filter((r) => r.path === '/clothes/getCabinetStatus');
      // 5 个待重试柜中只试了第 1 个（1 次下发 + 1 次读回核对），随即熔断，未继续打其余 4 个也未发起全店对账
      expect(modeCalls).toHaveLength(1);
      expect(statusCalls).toHaveLength(1);
    } finally {
      taige.failWith = null;
    }
  });

  await step('PR #1072 Codex P1 回归：对账世代栅栏防过时 free 误清脏柜；单柜与本区清洁完成幂等重提、查回与确认作废', async () => {
    // 先把 A8060 与 A8061 同步回干净空闲
    expect((await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagA}/sync`, { mode: 'free', reason: '重置空闲状态' })).status).toBe(200);
    expect((await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagB}/sync`, { mode: 'free', reason: '重置空闲状态' })).status).toBe(200);

    // 1. P1 #1：并发对账重叠结账——对账开始前 A8060 是 free，拉取在途时客人开牌并结账切到 out/synced；
    //    过时的 free 快照回写时必须被 expectedOutSeq/expectedSeq 世代栅栏拦下，绝不能把脏柜误清为 normal/free
    const realCtl = (await import('../src/server/devices/locker-controller')).lockerControllerFor(ctx.config.lockers);
    const origStatus = realCtl.clothesStatus.bind(realCtl);
    let injectedRace = false;
    realCtl.clothesStatus = async (metas) => {
      const staleSnapshot = await origStatus(metas);
      if (!injectedRace) {
        injectedRace = true;
        const raceEnter = await api<{ visits: { id: number }[] }>(ctx.app, frontStaff, 'POST', '/api/frontdesk/checkins', {
          clientKey: randomUUID(),
          guests: [{ tagCode: 'A8060', zone: 'male' }],
        });
        expect(raceEnter.status, JSON.stringify(raceEnter.body)).toBe(201);
        await waitForLockerSyncIdle();
        const racePrev = (await api<CheckoutPreview>(ctx.app, frontStaff, 'GET', `/api/frontdesk/checkout-preview?ids=${raceEnter.body.visits[0]!.id}`)).body;
        const racePaid = await api(ctx.app, frontStaff, 'POST', '/api/frontdesk/checkouts', {
          clientKey: randomUUID(),
          visitIds: [raceEnter.body.visits[0]!.id],
          expectedTotal: racePrev.totalAmount,
          payments: racePrev.totalAmount > 0 ? [{ method: 'cash', amount: racePrev.totalAmount }] : [],
        });
        expect(racePaid.status, JSON.stringify(racePaid.body)).toBe(200);
        await waitForLockerSyncIdle();
      }
      return staleSnapshot;
    };
    try {
      await reconcileClothesLockers({ sql: ctx.sql, config: ctx.config }, { pullCards: false }, realCtl);
    } finally {
      realCtl.clothesStatus = origStatus;
    }
    const [aAfterRace] = await ctx.sql<{ serviceStatus: string; desiredMode: string; appliedMode: string; remoteMode: string }[]>`
      SELECT t.service_status, s.desired_mode, s.applied_mode, s.remote_mode
      FROM hand_tags t JOIN locker_sync_states s ON s.tag_id = t.id
      WHERE t.id = ${tagA}`;
    expect(aAfterRace).toMatchObject({ serviceStatus: 'cleaning', desiredMode: 'out', appliedMode: 'out', remoteMode: 'out' });

    // 而当 A8060 确实已处于 out/synced 后，服务员刷泰格清扫卡使硬件变为 free，新一轮对账能够正常自动清扫完成
    taige.setCabinet('A8060', { runMode: '0', sex: '1' });
    await reconcileClothesLockers({ sql: ctx.sql, config: ctx.config }, { pullCards: false }, realCtl);
    const [aAfterCleanCard] = await ctx.sql<{ serviceStatus: string; desiredMode: string; appliedMode: string }[]>`
      SELECT t.service_status, s.desired_mode, s.applied_mode
      FROM hand_tags t JOIN locker_sync_states s ON s.tag_id = t.id
      WHERE t.id = ${tagA}`;
    expect(aAfterCleanCard).toMatchObject({ serviceStatus: 'normal', desiredMode: 'free', appliedMode: 'free' });

    // 2. P1 #2（单柜清洁完成）：clientKey 幂等重提、内容不同冲突、查回、已生效不作废、未生效可作废并拦截迟到请求
    expect((await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagA}/sync`, { mode: 'out', reason: '标脏测幂等' })).status).toBe(200);
    expect((await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagB}/sync`, { mode: 'out', reason: '标脏测幂等' })).status).toBe(200);

    const singleKey = randomUUID();
    const firstClean = await api<{ tagId: number; code: string; replayed: boolean }>(ctx.app, frontStaff, 'POST', `/api/lockers/${tagA}/cleaned`, {
      clientKey: singleKey,
      reason: '清扫完毕',
    });
    expect(firstClean.status, JSON.stringify(firstClean.body)).toBe(200);
    expect(firstClean.body).toMatchObject({ tagId: tagA, code: 'A8060', replayed: false });

    // 原样重提（即便 A8060 已恢复 normal，仍按原编号返回第一次结果）
    const replayClean = await api<{ tagId: number; code: string; replayed: boolean }>(ctx.app, frontStaff, 'POST', `/api/lockers/${tagA}/cleaned`, {
      clientKey: singleKey,
      reason: '清扫完毕',
    });
    expect(replayClean.status, JSON.stringify(replayClean.body)).toBe(200);
    expect(replayClean.body).toMatchObject({ tagId: tagA, code: 'A8060', replayed: true });

    // 同编号不同内容拒绝 409
    const badReplay = await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagA}/cleaned`, {
      clientKey: singleKey,
      reason: '换个不同原因',
    });
    expect(badReplay.status).toBe(409);

    // 查回与对已生效编号点作废（只查回、不作废）
    const lookupDone = await api<LockerCleanOpLookupResult>(ctx.app, frontStaff, 'GET', `/api/lockers/clean-ops/${singleKey}`);
    expect(lookupDone.status).toBe(200);
    expect(lookupDone.body).toMatchObject({ found: true, abandoned: false, op: { opKind: 'single', cleanedCodes: ['A8060'] } });
    const abandonDone = await api<LockerCleanOpLookupResult>(ctx.app, frontStaff, 'POST', `/api/lockers/clean-ops/${singleKey}/abandon`, {});
    expect(abandonDone.status).toBe(200);
    expect(abandonDone.body).toMatchObject({ found: true, abandoned: false, op: { cleanedCodes: ['A8060'] } });

    // 对未生效编号登记作废，迟到的原请求整笔拒绝 409 OP_ABANDONED，A8061 保持 cleaning
    const abandonedKey = randomUUID();
    const abandonFresh = await api<LockerCleanOpLookupResult>(ctx.app, frontStaff, 'POST', `/api/lockers/clean-ops/${abandonedKey}/abandon`, {});
    expect(abandonFresh.status).toBe(200);
    expect(abandonFresh.body).toMatchObject({ found: false, abandoned: true, op: null });
    const lateClean = await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagB}/cleaned`, {
      clientKey: abandonedKey,
      reason: '迟到请求',
    });
    expect(lateClean.status).toBe(409);
    const [bStillDirty] = await ctx.sql<{ serviceStatus: string }[]>`SELECT service_status FROM hand_tags WHERE id = ${tagB}`;
    expect(bStillDirty!.serviceStatus).toBe('cleaning');

    // 3. P1 #2（本区批量清扫）：原样重提严格返回第一次清扫的柜号，绝不误清之后新变脏的柜子
    const zoneKeyOp = randomUUID();
    const firstZone = await api<{ cleanedCodes: string[]; skippedCodes: string[]; replayed: boolean }>(ctx.app, frontStaff, 'POST', '/api/lockers/zones/cleaned', {
      clientKey: zoneKeyOp,
      zoneKey: 'male:A',
      excludeCodes: [],
      reason: '本区清扫完毕',
    });
    expect(firstZone.status, JSON.stringify(firstZone.body)).toBe(200);
    expect(firstZone.body).toMatchObject({ cleanedCodes: ['A8061'], skippedCodes: [], replayed: false });
    await waitForLockerSyncIdle();

    // 紧接着 A8060 再次变脏（模拟第一次本区清扫提交后，又有新客人离场变脏）
    expect((await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagA}/sync`, { mode: 'out', reason: '后续新离场脏柜' })).status).toBe(200);

    // 原样重提同一个 zoneKeyOp：只返回原结果 ['A8061']，新变脏的 A8060 保持 cleaning 与 out 不被波及
    const replayZone = await api<{ cleanedCodes: string[]; skippedCodes: string[]; replayed: boolean }>(ctx.app, frontStaff, 'POST', '/api/lockers/zones/cleaned', {
      clientKey: zoneKeyOp,
      zoneKey: 'male:A',
      excludeCodes: [],
      reason: '本区清扫完毕',
    });
    expect(replayZone.status, JSON.stringify(replayZone.body)).toBe(200);
    expect(replayZone.body).toMatchObject({ cleanedCodes: ['A8061'], skippedCodes: [], replayed: true });
    const [aStillDirty] = await ctx.sql<{ serviceStatus: string }[]>`SELECT service_status FROM hand_tags WHERE id = ${tagA}`;
    expect(aStillDirty!.serviceStatus).toBe('cleaning');
    expect(taige.cabinets.get('A|8060|1')?.runMode).toBe('2');

    // 4. 实机无分区号回调：泰格推送纯数字 "8060"（无字母前缀）能唯一回查匹配 A8060 并触发清扫完成；重号跨区仅在带 zone 时消歧，无 zone 安全跳过
    const flatCleanPush = await ctx.app.inject({
      method: 'POST',
      url: '/api/lockers/bridge/cabinet-status',
      headers: { authorization: `Bearer ${BRIDGE_TOKEN}` },
      payload: {
        command: 'A2',
        items: [{ code: '8060', runMode: 'free', runStatus: 'ok', sellStatus: 'unsold', handStatus: 'absent' }],
      },
    });
    expect(flatCleanPush.statusCode).toBe(200);
    expect(flatCleanPush.json()).toEqual({ ok: true, updated: 1 });
    const [aAutoCleaned] = await ctx.sql<{ serviceStatus: string }[]>`SELECT service_status FROM hand_tags WHERE id = ${tagA}`;
    expect(aAutoCleaned!.serviceStatus).toBe('normal');

    const [dupMale] = await ctx.sql<{ id: number }[]>`INSERT INTO hand_tags (code, zone, kind) VALUES ('M7777', 'male', 'normal') RETURNING id`;
    const [dupFemale] = await ctx.sql<{ id: number }[]>`INSERT INTO hand_tags (code, zone, kind) VALUES ('F7777', 'female', 'normal') RETURNING id`;
    const ambigPush = await ctx.app.inject({
      method: 'POST',
      url: '/api/lockers/bridge/cabinet-status',
      headers: { authorization: `Bearer ${BRIDGE_TOKEN}` },
      payload: { command: 'A2', items: [{ code: '7777', runMode: 'free', runStatus: 'lock_fault' }] },
    });
    expect(ambigPush.statusCode).toBe(200);
    expect(ambigPush.json()).toEqual({ ok: true, updated: 0 });
    const disambigPush = await ctx.app.inject({
      method: 'POST',
      url: '/api/lockers/bridge/cabinet-status',
      headers: { authorization: `Bearer ${BRIDGE_TOKEN}` },
      payload: { command: 'A2', items: [{ code: '7777', zone: 'female', runMode: 'free', runStatus: 'lock_fault' }] },
    });
    expect(disambigPush.statusCode).toBe(200);
    expect(disambigPush.json()).toEqual({ ok: true, updated: 1 });
    const [dupFState] = await ctx.sql<{ remoteRunStatus: string | null }[]>`SELECT remote_run_status FROM locker_sync_states WHERE tag_id = ${Number(dupFemale!.id)}`;
    const [dupMState] = await ctx.sql<{ remoteRunStatus: string | null }[]>`SELECT remote_run_status FROM locker_sync_states WHERE tag_id = ${Number(dupMale!.id)}`;
    expect(dupFState?.remoteRunStatus).toBe('lock_fault');
    expect(dupMState).toBeUndefined();
  });
});
