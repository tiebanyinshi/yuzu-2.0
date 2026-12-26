// 差评公示三步闭环、全屏占屏弹窗持续震动与系统版本更新实时同步单元测试。

import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { CsMe, CsPendingAlert, CsReviewRow } from '../../src/shared/cs-reviews';
import {
  CS_ALERT_POLL_MS,
  CS_ALERT_VIBRATE_MS,
  applyCsMeSnapshot,
  clearCsAlertsOnClosed,
  computeAlignedDelay,
  confirmCsAlert,
  csServerNowMs,
  currentCsAlertState,
  isCsAlertBlockedRoute,
  isCsAlertTabRoute,
  resetCsAlertForTest,
  startCsAlertLoop,
  stopCsAlertLoop,
  syncCsAlertDisplay,
  syncCsAlerts,
  watchCsAlert,
  watchCsRectifyFocus,
} from '../src/utils/cs-alert';
import { saveToken } from '../src/utils/api';
import { buildCsReplyOp, clearCsMediaCache, csDeptNames, csDeptTrackSummary, csMessageStatus, filterCsRows, loadCsList, signCsImages } from '../src/utils/cs-reviews';
import { entryGroups } from '../src/utils/entries';
import { pageOfLink } from '../src/utils/links';
import { savePrefs } from '../src/utils/prefs';
import { updateMe } from '../src/utils/session';
import { todoRows } from '../src/utils/today';
import { buildSignature, checkMiniProgramUpdate, displayAppVersion, resetVersionStateForTest, syncServerBuild, watchBuild } from '../src/utils/version';
import { installFakeWx } from './fake-wx';

describe('差评公示：入口、跳转、待办与筛选', () => {
  it('工作台「功能模块」包含差评公示入口，可用关键词搜索', () => {
    const groups = entryGroups(['csReviewsHub']);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.entries[0]).toMatchObject({ key: 'csReviewsHub', label: '差评公示', icon: 'csReviews', page: '/pages/cs-board/index' });
    expect(entryGroups(['csReviewsHub'], '整改').flatMap((g) => g.entries.map((e) => e.key))).toEqual(['csReviewsHub']);
    expect(entryGroups([], '差评')).toEqual([]);
  });

  it('站内通知路由：WCP 后台评查与公示链接均可直达小程序详情或公示栏', () => {
    expect(pageOfLink('/crm/cs-board?review=42')).toBe('/pages/cs-review/index?id=42');
    expect(pageOfLink('/admin/cs-reviews/review?review=42')).toBe('/pages/cs-review/index?id=42');
    expect(pageOfLink('/crm/cs-reviews/review?review=9')).toBe('/pages/cs-review/index?id=9');
    expect(pageOfLink('/crm/cs-board')).toBe('/pages/cs-board/index');
    expect(pageOfLink('/admin/cs-reviews')).toBe('/pages/cs-board/index');
  });

  it('首页紧急待办：有待部门回复差评时排在紧急待办并直达筛选页', () => {
    const rows = todoRows({
      pendingPunchAt: null,
      approvalsTodo: 0,
      ccUnread: 0,
      missedPunch: false,
      unsignedPayslips: [],
      csPendingReply: 2,
    });
    expect(rows).toEqual([
      {
        key: 'csReply',
        icon: 'csReviews',
        text: '2 条差评待你部门回复',
        sub: '提交部门回复后自动抄送回大客户部审核',
        page: '/pages/cs-board/index?scope=mine&only=pending',
        urgent: true,
      },
    ]);
  });

  it('消息状态徽章、多部门展示、多部门筛选与幂等部门回复单构造（含勾选涉及员工）', () => {
    const base = {
      id: 10,
      deptKey: 'front',
      deptName: '前厅部、出品部',
      departments: [
        { key: 'front', name: '前厅部' },
        { key: 'kitchen', name: '出品部' },
      ],
      status: 'checking',
      needsReply: true,
      replyOverdue: false,
      replyToCheck: false,
      overdue: false,
    } as unknown as CsReviewRow;
    expect(csDeptNames(base)).toBe('前厅部、出品部');
    expect(csMessageStatus(base)).toEqual({ label: '待部门回复', tone: 'warn' });
    expect(csMessageStatus({ ...base, replyOverdue: true })).toEqual({ label: '超时未回复', tone: 'danger' });
    expect(csMessageStatus({ ...base, needsReply: false, replyToCheck: true })).toEqual({ label: '已回复 · 待大客户审核', tone: 'info' });
    expect(csMessageStatus({ ...base, status: 'closed', needsReply: false })).toEqual({ label: '已闭环', tone: 'success' });

    const other = { ...base, id: 11, deptKey: 'eng', deptName: '工程部', departments: [{ key: 'eng', name: '工程部' }], needsReply: false } as unknown as CsReviewRow;
    expect(filterCsRows([base, other], { mineDepts: ['kitchen'], onlyMine: true, onlyPendingReply: true }).map((r) => r.id)).toEqual([10]);

    const op = buildCsReplyOp(7, 10, '  已核实并安排复盘培训  ', '2026-12-26', [101], [12, 15]);
    expect(op).toMatchObject({
      staffId: 7,
      kind: 'cs_review_reply',
      ref: 10,
      path: '/cs-reviews/10/reply',
      body: { note: '已核实并安排复盘培训', planDate: '2026-12-26', imageIds: [101], mentionStaffIds: [12, 15] },
    });
    expect(typeof op.key).toBe('string');
    expect(op.key.length).toBeGreaterThan(10);

    // 多部门部分回复与当前有权回复人待办状态区分
    expect(csMessageStatus({ ...base, myNeedsReply: true, needsReply: true, replyToCheck: true })).toEqual({ label: '待你部门回复', tone: 'warn' });
    expect(csMessageStatus({ ...base, myNeedsReply: false, needsReply: true, replyToCheck: true })).toEqual({ label: '部分已回复 · 待部门回复', tone: 'warn' });
    expect(
      csDeptTrackSummary({
        deptTracks: [
          {
            deptKey: 'front',
            deptName: '前厅部',
            headId: 1,
            headName: '张主管',
            hasHead: true,
            hasResponder: true,
            ccStaffCount: 1,
            readAt: '2026-12-20T01:00:00Z',
            repliedAt: '2026-12-20T01:10:00Z',
            repliedByName: '张主管',
          },
          {
            deptKey: 'kitchen',
            deptName: '出品部',
            headId: 2,
            headName: '李主管',
            hasHead: true,
            hasResponder: true,
            ccStaffCount: 0,
            readAt: null,
            repliedAt: null,
            repliedByName: null,
          },
        ],
        headCcs: [],
        headCc: null,
      }),
    ).toBe('多部门留痕 · 查看 1/2 · 回复 1/2');
  });

  it('服务端筛选参数拼装（mine/onlyPendingReply/depts）与图片签名 7 分钟缓存复用', async () => {
    const fake = installFakeWx();
    clearCsMediaCache();
    saveToken('tok-list', 7);
    fake.reply({ status: 200, data: { items: [], nextCursor: null } });
    await loadCsList({ mine: true, onlyPendingReply: true, status: 'open', limit: 50 });
    expect(fake.sent[0]!.url).toContain('/cs-reviews?limit=50&mine=1&onlyPendingReply=1&status=open');

    fake.reply(
      { status: 200, data: { url: '/api/staffmp/media/t1' } },
      { status: 200, data: { url: '/api/staffmp/media/f1' } },
    );
    const first = await signCsImages([{ id: 501, url: '/api/oa/attachments/501', thumbUrl: '/api/oa/attachments/501/thumb' }]);
    const second = await signCsImages([{ id: 501, url: '/api/oa/attachments/501', thumbUrl: '/api/oa/attachments/501/thumb' }]);
    expect(first).toEqual(second);
    expect(fake.sent.filter((r) => r.url.endsWith('/media'))).toHaveLength(2);
    clearCsMediaCache();
  });
});

describe('差评跨页/当页全屏强制提醒与持续长震动（cs-alert.ts，5V-A）', () => {
  const makeMe = (id: number) => ({
    staff: { id, username: `lead_${id}`, displayName: `主管${id}`, empNo: 'E01', role: 'clerk', position: 'front.lead', positionName: '前厅负责人' },
    store: { id: 1, name: '汤崎总店', code: 'TQ01' },
    entries: ['today', 'csReviewsHub'],
    mustChangePassword: false,
    needsPosition: false,
    build: { version: '8.5.207', commit: 'abc1234', instance: 'test' },
  });

  const makeAlert = (reviewId: number, sendId: number, myDeptNames = '出品部'): CsPendingAlert => ({
    reviewId,
    sendId,
    deptNames: '前厅部、出品部',
    myDeptNames,
    excerpt: '客人反映出品偏凉，需要立即核查回复',
    occurredOn: '2026-12-26',
    createdAt: '2026-12-26T08:00:00.000Z',
    kind: 'submit',
  });

  it('单调锚点漂移补偿：连续 1000 个周期抖动耗时下累计漂移严格为 0ms（< 0.5ms）', () => {
    const anchor = 1000;
    for (let k = 0; k < 1000; k++) {
      const jitter = ((k * 73) % 190) / 10;
      const now = anchor + k * CS_ALERT_POLL_MS + jitter;
      const { delayMs, nextTick } = computeAlignedDelay(anchor, now, CS_ALERT_POLL_MS);
      const scheduledAt = now + delayMs;
      const theoretical = anchor + (k + 1) * CS_ALERT_POLL_MS;
      expect(nextTick).toBe(k + 1);
      expect(Math.abs(scheduledAt - theoretical)).toBeLessThan(0.5);
    }
  });

  it('Tab 页隐藏原生 tabBar 实现全屏占屏、忽略轻触开关每 3 秒持续长震动、确认后恢复底部栏与停震', async () => {
    vi.useFakeTimers();
    try {
      const fake = installFakeWx();
      resetCsAlertForTest();
      const vibrated = vi.fn();
      const hideTabBar = vi.fn();
      const showTabBar = vi.fn();
      const navCalls: string[] = [];
      const wxObj = (globalThis as unknown as { wx: Record<string, unknown> }).wx;
      wxObj.vibrateLong = vibrated;
      wxObj.hideTabBar = hideTabBar;
      wxObj.showTabBar = showTabBar;
      wxObj.navigateTo = (o: { url: string }) => {
        navCalls.push(o.url);
      };
      (globalThis as unknown as { getCurrentPages?: () => { route: string; data?: Record<string, unknown> }[] }).getCurrentPages = () => [{ route: 'pages/workbench/index' }];

      // 即使员工把「我的 → 振动」轻触开关关掉，强制差评提醒仍必须持续长震动（5V-A）
      savePrefs({ largeText: null, vibrate: false });
      saveToken('tok-alert', 88);
      updateMe(makeMe(88) as never);

      expect(isCsAlertBlockedRoute('pages/login/index')).toBe(true);
      expect(isCsAlertBlockedRoute('pages/workbench/index')).toBe(false);
      expect(isCsAlertTabRoute('pages/workbench/index')).toBe(true);
      expect(isCsAlertTabRoute('pages/cs-review/index')).toBe(false);

      const a1 = makeAlert(101, 201, '前厅部');
      const a2 = makeAlert(102, 202, '前厅部');
      const serverIso = new Date(Date.now() + 2500).toISOString();
      const csMePayload: CsMe = {
        deptKey: 'front',
        deptName: '前厅部',
        headOf: ['front'],
        canManage: false,
        enabled: true,
        pendingReplyCount: 2,
        unreadNoticeCount: 2,
        pendingAlerts: [a1, a2],
        serverNow: serverIso,
      };

      const states: number[] = [];
      const off = watchCsAlert((s) => states.push(s.total));

      // 首次同步：弹窗激活、立即隐藏 TabBar、立即长震动并每 3 秒持续震动
      fake.reply({ status: 200, data: csMePayload });
      const synced = await syncCsAlerts(true);
      expect(synced.active?.reviewId).toBe(101);
      expect(synced.total).toBe(2);
      expect(hideTabBar).toHaveBeenCalledTimes(1);
      expect(vibrated).toHaveBeenCalledTimes(1);
      expect(Math.abs(csServerNowMs() - Date.parse(serverIso))).toBeLessThan(200);

      vi.advanceTimersByTime(CS_ALERT_VIBRATE_MS * 2 + 100);
      expect(vibrated).toHaveBeenCalledTimes(3);

      // 切到后台 stopCsAlertLoop：立即停震；回到前台 startCsAlertLoop：恢复震动
      stopCsAlertLoop();
      const countAtHide = vibrated.mock.calls.length;
      vi.advanceTimersByTime(CS_ALERT_VIBRATE_MS * 2);
      expect(vibrated).toHaveBeenCalledTimes(countAtHide);
      startCsAlertLoop(false);
      expect(vibrated).toHaveBeenCalledTimes(countAtHide + 1);

      // 模拟跨页冷挂载：重置内存态但保留本地缓存，首帧同步读取 0ms 直接命中弹窗并立刻起震
      resetCsAlertForTest();
      const vibBeforeRestore = vibrated.mock.calls.length;
      const restored = currentCsAlertState();
      expect(restored.active?.reviewId).toBe(101);
      expect(restored.total).toBe(2);
      expect(vibrated).toHaveBeenCalledTimes(vibBeforeRestore + 1);

      // 网络失败确认「我已知晓」：必须留在弹窗并报错，绝不跳过留痕放行
      fake.reply({ status: 500, data: { error: { code: 'ERR', message: '网络抖动' } } });
      expect(await confirmCsAlert('ack')).toBe(false);
      expect(currentCsAlertState().active?.reviewId).toBe(101);
      expect(currentCsAlertState().error).toContain('网络抖动');

      // 重试确认「我已知晓」成功：落库留痕 action=ack 并切到队列下一条 a2
      fake.reply(
        { status: 200, data: { marked: 1 } },
        { status: 200, data: csMePayload },
      );
      expect(await confirmCsAlert('ack')).toBe(true);
      const seenReq = fake.sent.find((r) => r.url.endsWith('/cs-reviews/101/seen') && (r.data as { action?: string })?.action === 'ack');
      expect(seenReq).toBeDefined();
      expect((seenReq!.data as { sendId?: number }).sendId).toBe(201);
      expect(currentCsAlertState().active?.reviewId).toBe(102);

      // 再次套用含 a1 的陈旧快照：ackedKeys 屏障确保 a1 绝不复活闪回
      applyCsMeSnapshot(csMePayload);
      expect(currentCsAlertState().active?.reviewId).toBe(102);
      expect(currentCsAlertState().total).toBe(1);

      // 确认第二条选择「立即回复」：落库 action=rectify、自动跳入差评详情聚焦回复区、停止持续震动并恢复 TabBar
      const showBeforeDone = showTabBar.mock.calls.length;
      fake.reply(
        { status: 200, data: { marked: 1 } },
        { status: 200, data: { ...csMePayload, pendingAlerts: [], unreadNoticeCount: 0 } },
      );
      expect(await confirmCsAlert('rectify')).toBe(true);
      expect(currentCsAlertState().active).toBeNull();
      expect(showTabBar.mock.calls.length).toBeGreaterThan(showBeforeDone);
      expect(navCalls).toEqual(['/pages/cs-review/index?id=102&focus=reply']);
      const countAfterDone = vibrated.mock.calls.length;
      vi.advanceTimersByTime(CS_ALERT_VIBRATE_MS * 3);
      expect(vibrated).toHaveBeenCalledTimes(countAfterDone);

      // 当页已在目标差评详情页时选择「立即回复」：直接触发当页聚焦回调而不重复压栈
      const focused: number[] = [];
      const offFocus = watchCsRectifyFocus((rid) => focused.push(rid));
      (globalThis as unknown as { getCurrentPages?: () => { route: string; data?: Record<string, unknown> }[] }).getCurrentPages = () => [
        { route: 'pages/cs-review/index', data: { id: 103 } },
      ];
      applyCsMeSnapshot({ ...csMePayload, pendingAlerts: [makeAlert(103, 203, '前厅部')] });
      fake.reply(
        { status: 200, data: { marked: 1 } },
        { status: 200, data: { ...csMePayload, pendingAlerts: [] } },
      );
      expect(await confirmCsAlert('rectify')).toBe(true);
      expect(focused).toEqual([103]);
      expect(navCalls).toHaveLength(1);

      // 在 Tab 页弹出隐藏 TabBar 后，切到非 Tab 页确认清空时不误调用 showTabBar，返回 Tab 页时再精准恢复 TabBar
      (globalThis as unknown as { getCurrentPages?: () => { route: string; data?: Record<string, unknown> }[] }).getCurrentPages = () => [{ route: 'pages/workbench/index' }];
      const hideBeforeCross = hideTabBar.mock.calls.length;
      const showBeforeCross = showTabBar.mock.calls.length;
      applyCsMeSnapshot({ ...csMePayload, pendingAlerts: [makeAlert(105, 205, '前厅部')] });
      expect(hideTabBar.mock.calls.length).toBe(hideBeforeCross + 1);
      (globalThis as unknown as { getCurrentPages?: () => { route: string; data?: Record<string, unknown> }[] }).getCurrentPages = () => [
        { route: 'pages/cs-review/index', data: { id: 105 } },
      ];
      fake.reply(
        { status: 200, data: { marked: 1 } },
        { status: 200, data: { ...csMePayload, pendingAlerts: [] } },
      );
      expect(await confirmCsAlert('ack')).toBe(true);
      expect(showTabBar.mock.calls.length).toBe(showBeforeCross);
      (globalThis as unknown as { getCurrentPages?: () => { route: string; data?: Record<string, unknown> }[] }).getCurrentPages = () => [{ route: 'pages/workbench/index' }];
      syncCsAlertDisplay();
      expect(showTabBar.mock.calls.length).toBe(showBeforeCross + 1);

      // 应用开关关闭 503 CS_REVIEWS_CLOSED：立即清空弹窗、停震与清过期计数
      applyCsMeSnapshot({ ...csMePayload, pendingAlerts: [makeAlert(104, 204, '前厅部')] });
      expect(currentCsAlertState().active?.reviewId).toBe(104);
      clearCsAlertsOnClosed();
      expect(currentCsAlertState().active).toBeNull();
      expect(currentCsAlertState().pendingReplyCount).toBe(0);
      expect(currentCsAlertState().enabled).toBe(false);

      expect(states.length).toBeGreaterThan(0);
      off();
      offFocus();
      resetCsAlertForTest();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('系统版本更新实时同步（version.ts）', () => {
  it('检测到门店系统 version 或 commit 更新时自动清缓存、通知页面并触发小程序包检查', () => {
    const fake = installFakeWx();
    resetVersionStateForTest();
    let readyCb: (() => void) | null = null;
    const applyUpdate = vi.fn();
    (globalThis as unknown as { wx: Record<string, unknown> }).wx.getUpdateManager = () => ({
      onCheckForUpdate: () => undefined,
      onUpdateReady: (cb: () => void) => {
        readyCb = cb;
      },
      onUpdateFailed: () => undefined,
      applyUpdate,
    });
    (globalThis as unknown as { wx: Record<string, unknown> }).wx.showModal = (opts: { success?: () => void }) => {
      opts.success?.();
    };

    fake.storage.set('wcp_learn_folders', [{ id: 1 }]);
    const seen: string[] = [];
    const off = watchBuild((b) => seen.push(b.current));

    expect(buildSignature({ version: '8.4.206', commit: 'abc1234' })).toBe('8.4.206@abc1234');
    expect(syncServerBuild({ version: '8.4.206', commit: 'abc1234' }, { silent: true })).toMatchObject({ changed: false, current: '8.4.206@abc1234' });
    expect(seen).toEqual([]);
    expect(fake.storage.has('wcp_learn_folders')).toBe(true);

    expect(syncServerBuild({ version: '8.4.206', commit: 'abc1234' }, { silent: true })).toMatchObject({ changed: false });
    expect(seen).toEqual([]);

    expect(syncServerBuild({ version: '8.4.207', commit: 'def5678' }, { silent: true })).toMatchObject({
      changed: true,
      previous: '8.4.206@abc1234',
      current: '8.4.207@def5678',
    });
    expect(seen).toEqual(['8.4.207@def5678']);
    expect(fake.storage.has('wcp_learn_folders')).toBe(false);

    expect(checkMiniProgramUpdate(true)).toBe(true);
    expect(readyCb).not.toBeNull();
    readyCb!();
    expect(applyUpdate).toHaveBeenCalledTimes(1);
    off();
  });

  it('小程序版本号展示与同步脚本跟随系统主版本（yuzu vX.Y.Z）', () => {
    expect(displayAppVersion('8.5.3', '8.5.3')).toBe('v8.5.3');
    expect(displayAppVersion('v8.5.3', '8.5.2')).toBe('v8.5.3');
    expect(displayAppVersion('', '8.5.3')).toBe('v8.5.3（开发版）');
    expect(displayAppVersion('', '')).toBe('开发版');

    const script = resolve(dirname(fileURLToPath(import.meta.url)), '../scripts/sync-version.mjs');
    const out = execFileSync(
      'node',
      [
        '--input-type=module',
        '-e',
        `import { resolveSystemVersion, applyVersionToJson } from ${JSON.stringify(script)};
         const v = resolveSystemVersion(JSON.stringify({ name: 'yuzu', version: '8.5.3' }));
         const next = JSON.parse(applyVersionToJson(JSON.stringify({ name: 'tangqi-staff-miniprogram', version: '1.19.0', packages: { '': { version: '1.19.0' } } }), v, { lockfile: true }));
         console.log(JSON.stringify({ v, pkg: next.version, lock: next.packages[''].version }));`,
      ],
      { encoding: 'utf8' },
    );
    expect(JSON.parse(out.trim())).toEqual({ v: '8.5.3', pkg: '8.5.3', lock: '8.5.3' });
  });
});
