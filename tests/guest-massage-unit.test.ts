// 对客按摩双 APK（包房按摩 / 休息按摩）共享规则、结果待确认格式与实时唤醒纯单测（无需数据库）

import { describe, expect, it } from 'vitest';
import { EARLY_FINISH_THRESHOLD_MINUTES, earlyFinishCheckOf } from '../src/shared/clockroom';
import {
  canHandleGuestMassageOrders,
  canViewGuestMassageOrders,
  DEFAULT_GUEST_MASSAGE_CONFIG,
  displayGroupNameFor,
  durationOptionsOf,
  filterGuestMassageItems,
  groupMatchesMode,
  groupObjMatchesMode,
  groupRefsForMode,
  groupsForMode,
  guestDisplayGroupLabel,
  isRoomOnlyMassageGroup,
  itemMatchesMode,
  normalizeGuestMassageConfig,
  reconcileGuestMassageConfigWithGroups,
} from '../src/shared/guest-massage';
import type { Permission } from '../src/shared/permissions';
import { guestMassageOpLabel } from '../src/client/features/guest-massage/guestMassageOps';
import { GUEST_MASSAGE_LOCKED_VIEWPORT, GUEST_MASSAGE_NO_ZOOM_CLASS, installPinchZoomLock } from '../src/client/features/guest-massage/useDisablePinchZoom';
import { waitForGuestMassageCatalogChange, waitForGuestMassageChange, wakeGuestMassageCatalogWatchers, wakeGuestMassageWatchers } from '../src/server/modules/guest-massage-live';

describe('对客按摩双 APK 共享规则（GM1–GM6）', () => {
  it('默认分类映射：包房按摩匹配 SPA / 康养 / 中医 / 面护 / 头疗，休息按摩匹配足浴 / 采耳', () => {
    const all = ['SPA身体', 'SPA面护', '头疗', '康养', '中医', '足部疗愈', '伊索足浴', '足疗采耳', '助浴'];
    const roomGroups = groupsForMode(all, 'room', DEFAULT_GUEST_MASSAGE_CONFIG);
    const loungeGroups = groupsForMode(all, 'lounge', DEFAULT_GUEST_MASSAGE_CONFIG);

    expect(roomGroups).toEqual(['SPA身体', 'SPA面护', '头疗', '康养', '中医']);
    expect(loungeGroups).toEqual(['足部疗愈', '伊索足浴', '足疗采耳']);
    expect(groupMatchesMode('助浴', 'room', DEFAULT_GUEST_MASSAGE_CONFIG)).toBe(false);
    expect(groupMatchesMode('助浴', 'lounge', DEFAULT_GUEST_MASSAGE_CONFIG)).toBe(false);
  });

  it('后台自定义分类映射优先于关键字默认规则，解锁有效期收紧在 15–300 秒', () => {
    const cfg = normalizeGuestMassageConfig({
      roomGroups: ['中医', '头疗', '中医', '  '],
      loungeGroups: ['足部疗愈'],
      unlockTtlSeconds: 999,
      showPriceOnConfirm: false,
    });
    expect(cfg).toEqual({
      roomGroupIds: [],
      loungeGroupIds: [],
      roomGroups: ['中医', '头疗'],
      loungeGroups: ['足部疗愈'],
      unlockTtlSeconds: 300,
      showPriceOnConfirm: false,
    });
    const low = normalizeGuestMassageConfig({ unlockTtlSeconds: 5 });
    expect(low.unlockTtlSeconds).toBe(15);

    const all = ['SPA身体', '头疗', '中医', '足部疗愈', '采耳'];
    expect(groupsForMode(all, 'room', cfg)).toEqual(['头疗', '中医']);
    expect(groupsForMode(all, 'lounge', cfg)).toEqual(['足部疗愈']);
  });

  it('按项目大类与项目时长组合筛选并自动去重升序提取时长档', () => {
    const items = [
      { id: 1, groupName: 'SPA', durationMinutes: 90 },
      { id: 2, groupName: 'SPA', durationMinutes: 70 },
      { id: 3, groupName: '头疗', durationMinutes: 60 },
      { id: 4, groupName: '中医', durationMinutes: 90 },
      { id: 5, groupName: '面护', durationMinutes: null },
    ];
    expect(durationOptionsOf(items)).toEqual([60, 70, 90]);
    expect(filterGuestMassageItems(items, { group: 'SPA', duration: 90 }).map((x) => x.id)).toEqual([1]);
    expect(filterGuestMassageItems(items, { group: null, duration: 90 }).map((x) => x.id)).toEqual([1, 4]);
    expect(filterGuestMassageItems(items, { group: '面护', duration: null }).map((x) => x.id)).toEqual([5]);
  });

  it('康美项目安排权限（room.arrange）可实时接收并处理对客按摩新单', () => {
    const has = (perms: Permission[]) => (p: Permission) => perms.includes(p);
    expect(canViewGuestMassageOrders(has(['room.arrange']))).toBe(true);
    expect(canHandleGuestMassageOrders(has(['room.arrange']))).toBe(true);
    expect(canViewGuestMassageOrders(has(['frontdesk.operate']))).toBe(true);
    expect(canHandleGuestMassageOrders(has(['frontdesk.operate']))).toBe(false);
    expect(canViewGuestMassageOrders(has(['technician.roomTerminal']))).toBe(false);
  });

  it('本机待确认记录严格校验封闭结构', () => {
    const key = '12345678-1234-4123-8123-1234567890ab';
    const token = 'a'.repeat(64);
    expect(
      guestMassageOpLabel({
        key,
        method: 'POST',
        url: '/api/room-terminal/guest-massage/orders',
        body: { clientKey: key, mode: 'room', unlockToken: token, cardUid: '04A1B2C3', technicianId: 1, itemId: 2, expectedTotal: 79900 },
      }),
    ).toBe('包房按摩下单（¥799.00）');
    expect(
      guestMassageOpLabel({
        key,
        method: 'POST',
        url: '/api/room-terminal/guest-massage/orders',
        body: { clientKey: key, mode: 'lounge', unlockToken: 'bad', cardUid: '04A1B2C3', technicianId: 1, itemId: 2, expectedTotal: 30000 },
      }),
    ).toBeNull();
  });

  it('服务端长轮询唤醒器在事务提交唤醒后立即返回', async () => {
    const start = Date.now();
    const p = waitForGuestMassageChange(5_000);
    setTimeout(() => wakeGuestMassageWatchers(), 15);
    await p;
    expect(Date.now() - start).toBeLessThan(500);
  });

  it('休息按摩默认聚焦足浴/采耳（排除足浴包房与大堂非足浴/采耳项目）', () => {
    expect(groupMatchesMode('足浴包房', 'lounge', DEFAULT_GUEST_MASSAGE_CONFIG)).toBe(false);
    expect(groupMatchesMode('足浴包房', 'room', DEFAULT_GUEST_MASSAGE_CONFIG)).toBe(true);
    expect(itemMatchesMode({ groupName: '大堂按摩', name: '港式采耳' }, 'lounge', DEFAULT_GUEST_MASSAGE_CONFIG)).toBe(true);
    expect(itemMatchesMode({ groupName: '大堂按摩', name: '精致足浴' }, 'lounge', DEFAULT_GUEST_MASSAGE_CONFIG)).toBe(true);
    expect(itemMatchesMode({ groupName: '大堂按摩', name: '肩颈深度放松' }, 'lounge', DEFAULT_GUEST_MASSAGE_CONFIG)).toBe(false);
    expect(displayGroupNameFor({ groupName: '大堂按摩', name: '港式采耳' }, 'lounge', DEFAULT_GUEST_MASSAGE_CONFIG)).toBe('采耳');
    expect(displayGroupNameFor({ groupName: '大堂按摩', name: '精致足浴' }, 'lounge', DEFAULT_GUEST_MASSAGE_CONFIG)).toBe('足浴');
  });

  it('本机待确认记录同时校验预约下单与二次确认加钟结构', () => {
    const key = '12345678-1234-4123-8123-1234567890ab';
    const token = 'b'.repeat(64);
    expect(
      guestMassageOpLabel({
        key,
        method: 'POST',
        url: '/api/room-terminal/guest-massage/orders',
        body: {
          clientKey: key,
          mode: 'room',
          unlockToken: token,
          cardUid: '04A1B2C3',
          technicianId: 1,
          itemId: 2,
          expectedTotal: 79900,
          scheduledAt: '2026-12-20T15:30:00.000Z',
        },
      }),
    ).toBe('包房按摩下单（¥799.00）');
    expect(
      guestMassageOpLabel({
        key,
        method: 'POST',
        url: '/api/room-terminal/guest-massage/extend',
        body: {
          clientKey: key,
          mode: 'room',
          unlockToken: token,
          cardUid: '04A1B2C3',
          sessionId: 12,
          extendMode: 'single',
          expectedTotal: 44000,
        },
      }),
    ).toBe('包房按摩加单钟（¥440.00）');
    expect(
      guestMassageOpLabel({
        key,
        method: 'POST',
        url: '/api/room-terminal/guest-massage/extend',
        body: {
          clientKey: key,
          mode: 'room',
          unlockToken: token,
          cardUid: '04A1B2C3',
          sessionId: 12,
          extendMode: 'triple',
          expectedTotal: 44000,
        },
      }),
    ).toBeNull();
  });

  it('钟房目录合并唤醒器在变更后 0.5 秒内唤醒对客屏长轮询', async () => {
    const start = Date.now();
    const p = waitForGuestMassageCatalogChange(5_000);
    setTimeout(() => wakeGuestMassageCatalogWatchers(), 10);
    await p;
    expect(Date.now() - start).toBeLessThan(500);
  });

  it('历史配置将足浴包房误勾在休息按摩时自动迁移至包房按摩，且休息按摩硬性排除包房分类', () => {
    expect(isRoomOnlyMassageGroup('足浴包房')).toBe(true);
    expect(isRoomOnlyMassageGroup('大堂按摩')).toBe(false);

    const migrated = normalizeGuestMassageConfig({
      roomGroups: ['柔疗', 'SPA', '中医'],
      loungeGroups: ['大堂按摩', '足浴包房'],
    });
    expect(migrated.loungeGroups).toEqual(['大堂按摩']);
    expect(migrated.roomGroups).toEqual(['柔疗', 'SPA', '中医', '足浴包房']);

    const all = ['大堂按摩', '足浴包房', '柔疗', 'SPA', '中医'];
    expect(groupsForMode(all, 'lounge', migrated)).toEqual(['大堂按摩']);
    expect(groupsForMode(all, 'room', migrated)).toEqual(['足浴包房', '柔疗', 'SPA', '中医']);

    // 即便手动塞入未规范化的配置或全列表仅剩包房分类，休息按摩也不展示足浴包房
    const forcedBad = { ...DEFAULT_GUEST_MASSAGE_CONFIG, loungeGroups: ['足浴包房'] };
    expect(groupMatchesMode('足浴包房', 'lounge', forcedBad)).toBe(false);
    expect(groupsForMode(['足浴包房'], 'lounge', DEFAULT_GUEST_MASSAGE_CONFIG)).toEqual([]);
  });

  it('包房按摩对客分类名称将「中医」映射为「中式理疗」并支持默认规则识别', () => {
    expect(guestDisplayGroupLabel('中医', 'room')).toBe('中式理疗');
    expect(guestDisplayGroupLabel('SPA', 'room')).toBe('SPA');
    expect(guestDisplayGroupLabel('足浴包房', 'room')).toBe('足浴包房');
    expect(displayGroupNameFor({ groupName: '中医', name: '十二经络疏通调理' }, 'room', DEFAULT_GUEST_MASSAGE_CONFIG)).toBe('中式理疗');
    expect(groupMatchesMode('中式理疗', 'room', DEFAULT_GUEST_MASSAGE_CONFIG)).toBe(true);
  });

  it('提前下钟 5 分钟阈值纯函数（earlyFinishCheckOf）：含边界与暂停顺延校验', () => {
    expect(EARLY_FINISH_THRESHOLD_MINUTES).toBe(5);
    const startMs = Date.parse('2026-12-21T06:00:00.000Z');
    const startedAt = new Date(startMs).toISOString();
    // 60 分钟项目：计划 07:00 结束
    // 06:54:59 → 剩 5 分 01 秒（> 5 分钟）→ 必填原因
    expect(earlyFinishCheckOf({ startedAt, minutes: 60 }, startMs + 54 * 60_000 + 59_000)).toMatchObject({
      remainingMinutes: 6,
      requiresReason: true,
    });
    // 06:55:00 → 剩整 5 分钟（<= 5 分钟）→ 可直接下钟
    expect(earlyFinishCheckOf({ startedAt, minutes: 60 }, startMs + 55 * 60_000)).toMatchObject({
      remainingMinutes: 5,
      requiresReason: false,
    });
    // 06:55:01 → 剩 4 分 59 秒 → 可直接下钟
    expect(earlyFinishCheckOf({ startedAt, minutes: 60 }, startMs + 55 * 60_000 + 1_000)).toMatchObject({
      remainingMinutes: 5,
      requiresReason: false,
    });
    // 超时后（07:05:00）→ 剩 0 分钟，可直接下钟
    expect(earlyFinishCheckOf({ startedAt, minutes: 60 }, startMs + 65 * 60_000)).toMatchObject({
      remainingMs: 0,
      remainingMinutes: 0,
      requiresReason: false,
    });
    // 累计暂停 10 分钟 → 06:56:00 实际仍剩 14 分钟 → 必填原因
    expect(earlyFinishCheckOf({ startedAt, minutes: 60, pausedSeconds: 600 }, startMs + 56 * 60_000)).toMatchObject({
      remainingMinutes: 14,
      requiresReason: true,
    });
    // 正在暂停中（06:50 起暂停到 06:58，共 8 分钟）→ 实际仍剩 10 分钟 → 必填原因
    expect(earlyFinishCheckOf({ startedAt, minutes: 60, pausedAt: new Date(startMs + 50 * 60_000).toISOString() }, startMs + 58 * 60_000)).toMatchObject({
      remainingMinutes: 10,
      requiresReason: true,
    });
  });

  it('MC3 遗留 loungeGroupIds 中的「包房足浴」自动移出休息按摩并迁入包房按摩（无需手动改后台配置）', () => {
    const groups = [
      { id: 1, name: 'SPA', venueScope: 'room' as const },
      { id: 2, name: '中医', venueScope: 'room' as const, guestDisplayName: '中式理疗' },
      { id: 3, name: '大堂按摩', venueScope: 'room' as const },
      { id: 4, name: '包房足浴', venueScope: 'room' as const },
      { id: 5, name: '助浴', venueScope: 'pool_bath' as const },
    ];

    // 场景 1：1194 迁移遗留——包房按摩已手工勾选 [SPA, 中医]，休息按摩误留 [大堂按摩, 包房足浴]
    const rawFromDb = normalizeGuestMassageConfig({
      roomGroupIds: [1, 2],
      loungeGroupIds: [3, 4],
      roomGroups: ['SPA', '中医'],
      loungeGroups: ['大堂按摩', '包房足浴'],
    });
    const reconciled = reconcileGuestMassageConfigWithGroups(rawFromDb, groups);
    expect(reconciled.loungeGroupIds).toEqual([3]);
    expect(reconciled.loungeGroups).toEqual(['大堂按摩']);
    expect(reconciled.roomGroupIds).toEqual([1, 2, 4]);
    expect(reconciled.roomGroups).toEqual(['SPA', '中医', '包房足浴']);

    // 目录按模式筛选：休息按摩仅剩大堂按摩，包房按摩自动纳入包房足浴，浴区分类始终排除
    expect(groupRefsForMode(groups, 'lounge', rawFromDb).map((g) => g.name)).toEqual(['大堂按摩']);
    expect(groupRefsForMode(groups, 'room', rawFromDb).map((g) => g.name)).toEqual(['SPA', '中医', '包房足浴']);

    // 即便传入未校准配置，groupObjMatchesMode 也在休息按摩硬性排除包房足浴
    expect(groupObjMatchesMode(groups[3]!, 'lounge', { ...DEFAULT_GUEST_MASSAGE_CONFIG, loungeGroupIds: [3, 4] })).toBe(false);

    // 场景 2：包房按摩留空走默认规则、休息按摩误留 [大堂按摩, 包房足浴] → 休息按摩移除包房足浴，包房按摩默认自动包含包房足浴
    const roomDefault = normalizeGuestMassageConfig({ loungeGroupIds: [3, 4], loungeGroups: ['大堂按摩', '包房足浴'] });
    expect(groupRefsForMode(groups, 'lounge', roomDefault).map((g) => g.name)).toEqual(['大堂按摩']);
    expect(groupRefsForMode(groups, 'room', roomDefault).map((g) => g.name)).toEqual(['SPA', '中医', '包房足浴']);

    // 场景 3：休息按摩只剩 [包房足浴] 时移出后不暴露包房足浴，自动回退非包房默认分类
    const onlyRoomFootInLounge = normalizeGuestMassageConfig({ loungeGroupIds: [4], loungeGroups: ['包房足浴'] });
    expect(groupRefsForMode(groups, 'lounge', onlyRoomFootInLounge).map((g) => g.name)).toEqual(['大堂按摩']);

    // 场景 4：管理员后续在后台主动取消勾选包房按摩中的「包房足浴」并保存后，不会强行塞回
    const adminRemoved = normalizeGuestMassageConfig({
      roomGroupIds: [1, 2],
      loungeGroupIds: [3],
      roomGroups: ['SPA', '中医'],
      loungeGroups: ['大堂按摩'],
    });
    expect(reconcileGuestMassageConfigWithGroups(adminRemoved, groups).roomGroupIds).toEqual([1, 2]);
    expect(groupRefsForMode(groups, 'room', adminRemoved).map((g) => g.name)).toEqual(['SPA', '中医']);
  });

  it('对客双 APK 防缩放锁（installPinchZoomLock）：锁定 viewport、拦截多指/手势/滚轮/按键缩放，卸载完整还原', () => {
    const classSet = new Set<string>();
    const metaAttrs = new Map<string, string>([['content', 'width=device-width, initial-scale=1, viewport-fit=cover']]);
    const meta = {
      name: 'viewport',
      getAttribute: (k: string) => metaAttrs.get(k) ?? null,
      setAttribute: (k: string, v: string) => void metaAttrs.set(k, v),
      removeAttribute: (k: string) => void metaAttrs.delete(k),
      remove: () => undefined,
    };
    const docListeners = new Map<string, Set<(e: unknown) => void>>();
    const winListeners = new Map<string, Set<(e: unknown) => void>>();
    const add = (map: Map<string, Set<(e: unknown) => void>>) => (type: string, fn: (e: unknown) => void) => {
      const set = map.get(type) ?? new Set();
      set.add(fn);
      map.set(type, set);
    };
    const remove = (map: Map<string, Set<(e: unknown) => void>>) => (type: string, fn: (e: unknown) => void) => {
      map.get(type)?.delete(fn);
    };
    const fire = (map: Map<string, Set<(e: unknown) => void>>, type: string, payload: Record<string, unknown>) => {
      let prevented = false;
      const ev = { ...payload, preventDefault: () => void (prevented = true) };
      for (const fn of map.get(type) ?? []) fn(ev);
      return prevented;
    };

    const fakeDoc = {
      documentElement: {
        classList: {
          add: (c: string) => void classSet.add(c),
          remove: (c: string) => void classSet.delete(c),
        },
      },
      querySelector: (sel: string) => (sel === 'meta[name="viewport"]' ? meta : null),
      addEventListener: add(docListeners),
      removeEventListener: remove(docListeners),
    } as unknown as Document;
    const fakeWin = {
      addEventListener: add(winListeners),
      removeEventListener: remove(winListeners),
    } as unknown as Window;

    const cleanup = installPinchZoomLock(fakeDoc, fakeWin);
    expect(classSet.has(GUEST_MASSAGE_NO_ZOOM_CLASS)).toBe(true);
    expect(metaAttrs.get('content')).toBe(GUEST_MASSAGE_LOCKED_VIEWPORT);

    // 单指放行，双指/多指阻止
    expect(fire(docListeners, 'touchstart', { touches: [{ id: 1 }] })).toBe(false);
    expect(fire(docListeners, 'touchstart', { touches: [{ id: 1 }, { id: 2 }] })).toBe(true);
    expect(fire(docListeners, 'touchmove', { touches: [{ id: 1 }] })).toBe(false);
    expect(fire(docListeners, 'touchmove', { touches: [{ id: 1 }, { id: 2 }, { id: 3 }] })).toBe(true);
    expect(fire(docListeners, 'gesturestart', {})).toBe(true);
    expect(fire(docListeners, 'gesturechange', {})).toBe(true);

    // Ctrl/Meta 滚轮与缩放快捷键阻止，普通滚轮与普通按键放行
    expect(fire(winListeners, 'wheel', { ctrlKey: false, metaKey: false })).toBe(false);
    expect(fire(winListeners, 'wheel', { ctrlKey: true, metaKey: false })).toBe(true);
    expect(fire(winListeners, 'keydown', { ctrlKey: true, metaKey: false, key: '+' })).toBe(true);
    expect(fire(winListeners, 'keydown', { ctrlKey: true, metaKey: false, key: '-' })).toBe(true);
    expect(fire(winListeners, 'keydown', { ctrlKey: false, metaKey: true, key: '0' })).toBe(true);
    expect(fire(winListeners, 'keydown', { ctrlKey: false, metaKey: false, key: '+' })).toBe(false);

    // 离开页面卸载后完整还原
    cleanup();
    expect(classSet.has(GUEST_MASSAGE_NO_ZOOM_CLASS)).toBe(false);
    expect(metaAttrs.get('content')).toBe('width=device-width, initial-scale=1, viewport-fit=cover');
    expect(fire(docListeners, 'touchstart', { touches: [{ id: 1 }, { id: 2 }] })).toBe(false);
    expect(fire(winListeners, 'wheel', { ctrlKey: true, metaKey: false })).toBe(false);
  });
});
