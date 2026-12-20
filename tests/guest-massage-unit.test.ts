// 对客按摩双 APK（包房按摩 / 休息按摩）共享规则、结果待确认格式与实时唤醒纯单测（无需数据库）

import { describe, expect, it } from 'vitest';
import {
  canHandleGuestMassageOrders,
  canViewGuestMassageOrders,
  DEFAULT_GUEST_MASSAGE_CONFIG,
  displayGroupNameFor,
  durationOptionsOf,
  filterGuestMassageItems,
  groupMatchesMode,
  groupsForMode,
  itemMatchesMode,
  normalizeGuestMassageConfig,
} from '../src/shared/guest-massage';
import type { Permission } from '../src/shared/permissions';
import { guestMassageOpLabel } from '../src/client/features/guest-massage/guestMassageOps';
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
});
