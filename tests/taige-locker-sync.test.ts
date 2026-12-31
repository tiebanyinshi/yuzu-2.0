// 泰格锁具 V4.0 衣柜全生命周期联动、异步补偿与柜况权限集成测试（店主 2026-12-27）：
//   ① 权限收敛：front.staff 可访问柜况同步、远程开衣柜与手动同步；male.staff / dining.staff 全部 403；
//   ② 开牌解锁 → 锁牌外出保持原模式（不转消费模式）→ 换牌（旧关新开）→ 结账关锁 → 反结账不自动解锁（标模式不一致，手动点同步解锁）→ 撤销来访关锁；
//   ③ 断网/故障非阻塞与补偿重试：泰格 500 时开牌照常 201、状态记 uncertain/failed；恢复后批量重试/定时任务自动追平；
//   ④ 泰格主动推送回调与卡号对账：推送锁具异常立刻告警；对账拉卡号检出芯片号不一致。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { LockerSyncOverview } from '../src/shared/lockers';
import { startMockTaigeServer, startTaigeLockerBridge, type MockTaigeServer, type TaigeLockerBridge } from '../src/server/devices/taige-v4-bridge';
import { sweepClothesLockerSync, waitForLockerSyncIdle } from '../src/server/modules/locker-sync';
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
      expect((await api(ctx.app, denied, 'POST', `/api/lockers/${tagA}/clean`, { clientKey: randomUUID() })).status).toBe(403);
      expect((await api(ctx.app, denied, 'POST', `/api/lockers/${tagA}/dirty`, { clientKey: randomUUID() })).status).toBe(403);
      expect((await api(ctx.app, denied, 'POST', '/api/lockers/clean-batch', { clientKey: randomUUID(), tagIds: [tagA] })).status).toBe(403);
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
    // 在店使用中的衣柜禁止单柜标清洁/待清洁（409），批量刷新自动跳过在用柜
    expect((await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagA}/clean`, { clientKey: randomUUID() })).status).toBe(409);
    expect((await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagA}/dirty`, { clientKey: randomUUID() })).status).toBe(409);
    expect((await api<{ updated: number }>(ctx.app, frontStaff, 'POST', '/api/lockers/clean-batch', { clientKey: randomUUID(), tagIds: [tagA] })).body.updated).toBe(0);

    // 1b. 消费临时锁柜（/clothes/setCabinetConsumption）：空柜拒设（409），在店柜可设消费禁开并解除恢复进场解锁，不触发 mode_mismatch
    expect((await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagB}/sync`, { mode: 'consumption', reason: '风控暂禁' })).status).toBe(409);
    const consLock = await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagA}/sync`, { mode: 'consumption', reason: '催结账暂锁' });
    expect(consLock.status, JSON.stringify(consLock.body)).toBe(200);
    expect(consLock.body).toMatchObject({ ok: true, mode: 'consumption' });
    expect(taige.cabinets.get('A|8060|1')?.runMode).toBe('2');
    const consOverview = (await api<LockerSyncOverview>(ctx.app, frontStaff, 'POST', '/api/lockers/sync/reconcile', { pullCards: false })).body;
    expect(consOverview.summary.consumptionLocked).toBeGreaterThanOrEqual(1);
    expect(consOverview.items.find((x) => x.tagId === tagA)).toMatchObject({
      desiredMode: 'consumption',
      remoteMode: 'consumption',
      issues: [],
    });
    const consUnlock = await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagA}/sync`, { mode: 'in', reason: '解除消费禁开' });
    expect(consUnlock.status).toBe(200);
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

    // 3. 换牌：A8060 关锁（'0'），A8061 解锁（'1'）
    const swapped = await api(ctx.app, frontStaff, 'POST', `/api/frontdesk/visits/${visitId}/swap`, {
      clientKey: randomUUID(),
      toTagCode: 'A8061',
      reason: '客人要求换柜',
    });
    expect(swapped.status, JSON.stringify(swapped.body)).toBe(200);
    await waitForLockerSyncIdle();
    expect(taige.cabinets.get('A|8060|1')?.runMode).toBe('0');
    expect(taige.cabinets.get('A|8061|1')?.runMode).toBe('1');

    // 4. 结账离场：A8061 关锁（'0'）
    const preview = (await api<CheckoutPreview>(ctx.app, frontStaff, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body;
    const paid = await api<{ id: number }>(ctx.app, frontStaff, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [visitId],
      expectedTotal: preview.totalAmount,
      payments: preview.totalAmount > 0 ? [{ method: 'cash', amount: preview.totalAmount }] : [],
    });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    await waitForLockerSyncIdle();
    expect(taige.cabinets.get('A|8061|1')?.runMode).toBe('0');

    // 5. 反结账：默认不自动解锁，保持 '0'；柜况页检测到 mode_mismatch；前厅手动点「同步解锁」恢复
    const voided = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${paid.body.id}/void`, { reason: '收款方式记错' });
    expect(voided.status, JSON.stringify(voided.body)).toBe(200);
    await waitForLockerSyncIdle();
    expect(taige.cabinets.get('A|8061|1')?.runMode).toBe('0');

    const overviewAfterVoid = (await api<LockerSyncOverview>(ctx.app, frontStaff, 'GET', '/api/lockers/sync')).body;
    const itemB = overviewAfterVoid.items.find((x) => x.tagId === tagB);
    expect(itemB).toMatchObject({ inStore: true, expectedMode: 'in', remoteMode: 'free', issues: expect.arrayContaining(['mode_mismatch']) });

    const manualUnlock = await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagB}/sync`, { mode: 'in', reason: '反结账恢复解锁' });
    expect(manualUnlock.status).toBe(200);
    expect(manualUnlock.body).toMatchObject({ ok: true, mode: 'in' });
    expect(taige.cabinets.get('A|8061|1')?.runMode).toBe('1');

    // 6. 撤销来访：A8061 关锁（'0'）
    const cancelled = await api(ctx.app, frontStaff, 'POST', `/api/frontdesk/visits/${visitId}/cancel`, { reason: '测试撤销' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    await waitForLockerSyncIdle();
    expect(taige.cabinets.get('A|8061|1')?.runMode).toBe('0');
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

    // 1b. 实机无分区编号推送纯数字柜号（"8060"）时按唯一数字后缀回查命中 A8060，并忽略未匹配号
    const pushDigits = await ctx.app.inject({
      method: 'POST',
      url: '/api/lockers/bridge/cabinet-status',
      headers: { authorization: `Bearer ${BRIDGE_TOKEN}` },
      payload: {
        command: 'A2',
        items: [
          { code: '8060', zone: 'male', runMode: 'free', runStatus: 'lock_fault', sellStatus: 'unsold', handStatus: 'absent' },
          { code: '9999', runMode: 'free', runStatus: 'ok', sellStatus: 'unsold', handStatus: 'absent' },
        ],
      },
    });
    expect(pushDigits.statusCode).toBe(200);
    expect(pushDigits.json()).toEqual({ ok: true, updated: 1 });

    // 2. 泰格侧 A8060 芯片号与柚子本地（04A1B2C3）字节序不同时不再误报 card_mismatch，且准确拆分 lockFault 与 commFault
    taige.setCabinet('A8060', { runStatus: '2', cardNumber: '04FFFFFF', sex: '1' });
    taige.setCabinet('A8061', { runStatus: '1', sex: '1' });
    const reconciled = await api<LockerSyncOverview>(ctx.app, frontStaff, 'POST', '/api/lockers/sync/reconcile', { pullCards: true });
    expect(reconciled.status).toBe(200);
    const itemA = reconciled.body.items.find((x) => x.tagId === tagA);
    expect(itemA).toMatchObject({
      remoteRunStatus: 'lock_fault',
      remoteCardUid: '04FFFFFF',
      localCardUid: '04A1B2C3',
      issues: ['hardware_fault'],
    });
    expect(reconciled.body.summary.lockFault).toBeGreaterThanOrEqual(1);
    expect(reconciled.body.summary.commFault).toBeGreaterThanOrEqual(1);
    expect(reconciled.body.summary.fault).toBe(reconciled.body.summary.lockFault + reconciled.body.summary.commFault);

    // 2b. 发卡台手牌板同步透出泰格硬件故障（lockerFault），供发卡台智能避障自动跳过离线/异常柜
    const board = await api<{ tags: Array<{ id: number; code: string; lockerFault?: string | null }> }>(ctx.app, frontStaff, 'GET', '/api/frontdesk/board');
    expect(board.status).toBe(200);
    expect(board.body.tags.find((t) => t.id === tagA)?.lockerFault).toBe('lock_fault');
    expect(board.body.tags.find((t) => t.id === tagB)?.lockerFault).toBe('comm_fault');

    // 3. 免清洁卡前台自主清洁状态刷新（带操作编号幂等、内容冲突拒收与确认作废保护）：
    // 先把 A8060 标为待打扫，验证单柜标脏/标净、原样重提回放原结果、同编号不同内容 409、确认作废拦截迟到请求、以及按区批量刷新
    const dirtyKeyA = randomUUID();
    const markedDirtyA = await api<{ ok: boolean; opId: number; updated: number; codes: string[] }>(ctx.app, frontStaff, 'POST', `/api/lockers/${tagA}/dirty`, { clientKey: dirtyKeyA });
    expect(markedDirtyA.status, JSON.stringify(markedDirtyA.body)).toBe(200);
    expect(markedDirtyA.body).toMatchObject({ ok: true, updated: 1, codes: ['A8060'] });
    expect((await api<LockerSyncOverview>(ctx.app, frontStaff, 'GET', '/api/lockers/sync')).body.items.find((x) => x.tagId === tagA)?.needsCleaning).toBe(true);

    // 同一 clientKey 换目标柜（不同请求摘要）必须拒绝 409 IDEMPOTENCY_CONFLICT
    expect((await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagB}/dirty`, { clientKey: dirtyKeyA })).status).toBe(409);

    const cleanKeyA = randomUUID();
    const cleanedOne = await api<{ ok: boolean; opId: number; updated: number; codes: string[] }>(ctx.app, frontStaff, 'POST', `/api/lockers/${tagA}/clean`, { clientKey: cleanKeyA });
    expect(cleanedOne.status).toBe(200);
    expect(cleanedOne.body).toMatchObject({ ok: true, updated: 1, codes: ['A8060'] });
    expect((await api<LockerSyncOverview>(ctx.app, frontStaff, 'GET', '/api/lockers/sync')).body.items.find((x) => x.tagId === tagA)?.needsCleaning).toBe(false);

    // 原样重提旧的 dirtyKeyA：返回首次结果，绝不覆盖后续已经完成的「已打扫」状态
    const replayDirtyA = await api<{ ok: boolean; opId: number; updated: number; codes: string[] }>(ctx.app, frontStaff, 'POST', `/api/lockers/${tagA}/dirty`, { clientKey: dirtyKeyA });
    expect(replayDirtyA.status).toBe(200);
    expect(replayDirtyA.body.opId).toBe(markedDirtyA.body.opId);
    expect((await api<LockerSyncOverview>(ctx.app, frontStaff, 'GET', '/api/lockers/sync')).body.items.find((x) => x.tagId === tagA)?.needsCleaning).toBe(false);

    // 查回与确认作废（/api/erp/ops/:key?type=locker_clean & /abandon）
    const lookedUp = await api<{ found: boolean; abandoned: boolean; refId?: number }>(ctx.app, frontStaff, 'GET', `/api/erp/ops/${cleanKeyA}?type=locker_clean`);
    expect(lookedUp.status).toBe(200);
    expect(lookedUp.body).toMatchObject({ found: true, abandoned: false, refId: cleanedOne.body.opId });

    const abandonedKey = randomUUID();
    const abandoned = await api<{ found: boolean; abandoned: boolean }>(ctx.app, frontStaff, 'POST', `/api/erp/ops/${abandonedKey}/abandon`, { type: 'locker_clean', summary: '作废未确认的标脏' });
    expect(abandoned.status, JSON.stringify(abandoned.body)).toBe(200);
    expect(abandoned.body).toMatchObject({ found: false, abandoned: true });
    expect((await api(ctx.app, frontStaff, 'POST', `/api/lockers/${tagA}/dirty`, { clientKey: abandonedKey })).status).toBe(409);

    const markedDirtyB = await api<{ ok: boolean; opId: number; updated: number; codes: string[] }>(ctx.app, frontStaff, 'POST', `/api/lockers/${tagB}/dirty`, { clientKey: randomUUID() });
    expect(markedDirtyB.status).toBe(200);
    expect(markedDirtyB.body).toMatchObject({ ok: true, updated: 1, codes: ['A8061'] });
    expect((await api<LockerSyncOverview>(ctx.app, frontStaff, 'GET', '/api/lockers/sync')).body.summary.needsCleaning).toBeGreaterThanOrEqual(1);

    const batchCleaned = await api<{ ok: boolean; opId: number; updated: number; codes: string[] }>(ctx.app, frontStaff, 'POST', '/api/lockers/clean-batch', {
      clientKey: randomUUID(),
      tagIds: [tagA, tagB],
    });
    expect(batchCleaned.status).toBe(200);
    expect(batchCleaned.body.updated).toBe(2);
    expect((await api<LockerSyncOverview>(ctx.app, frontStaff, 'GET', '/api/lockers/sync')).body.items.find((x) => x.tagId === tagB)?.needsCleaning).toBe(false);
  });

  await step('Codex P1 回归：事务内定序防迟到派发覆盖新客、万能卡开女宾/VIP柜透传元数据、桥不可达时定时任务快速熔断', async () => {
    // 1. P1 #1：结账事务内已落盘 free，随后立即被新客人重开牌推进为更高版本 in；即便旧结账的异步派发迟到，也不会把新客人的柜锁掉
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
    expect(seqAfterCheckout!.desiredMode).toBe('free');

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
});
