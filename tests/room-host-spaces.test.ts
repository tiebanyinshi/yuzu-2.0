// 店主 2026-12-15 需求 3「大厅电竞、虫洞这些……是不允许安排技师到房间的，这里的开单流程就不应该显示康美养生那一套」：
// 能安排技师的位置只有技师服务的房间与真正的休息大厅床位（src/shared/room-center.ts 的 hostsTechnicians，服务端、页面同一条），
// 康美养生页上不能安排的位置不列加钟、加项目、换房、补单这些键（src/client/features/frontline/roomDeskModel.ts 的 noHostBlocks）。
// 秒级，不连数据库；服务端拒绝补单、登记、安排休息见 tests/futian-1126.test.ts「需求 3」。

import { expect } from 'vitest';
import { test } from './steps';
import { hostsTechnicians, isLobbyBusinessType, looksNotLobby, notHostText, type RoomCard } from '../src/shared/room-center';
import { isLobbyBed, isServiceRoom, noHostBlocks, TECH_ONLY_KEYS } from '../src/client/features/frontline/roomDeskModel';

const card = (kind: RoomCard['kind'], businessType: string, wormhole = false) =>
  ({ spaceId: 1, code: 'X1', name: null, kind, businessType, wormhole: wormhole ? { stay: null } : null }) as unknown as RoomCard;

test('能安排技师的位置（hostsTechnicians）', async ({ step }) => {
  await step('技师房、休息大厅床位能；大厅电竞、虫洞位、娱乐室（派对类或大厅类）、客房不能', () => {
    expect(hostsTechnicians('service', 'SPA', false)).toBe(true);
    expect(hostsTechnicians('service', '足浴', false)).toBe(true);
    expect(hostsTechnicians('hall', '休息大厅', false)).toBe(true);
    expect(hostsTechnicians('hall', '大厅电竞', false)).toBe(false);
    expect(hostsTechnicians('hall', '虫洞', true)).toBe(false);
    expect(hostsTechnicians('party', '娱乐室', false)).toBe(false);
    expect(hostsTechnicians('hall', '娱乐室', false)).toBe(false);
    expect(hostsTechnicians('hotel', '客房', false)).toBe(false);
  });
  await step('后台选成虫洞的业态即使名字带「大厅」也不算床位；名字带虫洞、娱乐的不算休息大厅', () => {
    expect(hostsTechnicians('hall', '休息大厅', true)).toBe(false);
    expect(isLobbyBusinessType('大厅虫洞')).toBe(false);
    expect(isLobbyBusinessType('大厅娱乐区')).toBe(false);
    expect(isLobbyBusinessType('休息大厅')).toBe(true);
    expect(looksNotLobby('大厅电竞')).toBe(true);
    expect(looksNotLobby('虫洞')).toBe(true);
    expect(looksNotLobby('休息大厅')).toBe(false);
  });
  await step('拒绝的那一句：虫洞写「虫洞位」，别的写业态', () => {
    expect(notHostText('E201', '大厅电竞', false)).toContain('是「大厅电竞」，不安排技师');
    expect(notHostText('W201', '虫洞', true)).toContain('是虫洞位，不安排技师');
  });
});

test('康美养生页：不能安排技师的位置不列康美养生那一套键（noHostBlocks）', async ({ step }) => {
  await step('大厅电竞、虫洞位、娱乐室：加钟、加项目、换技师、换项目、上下钟、换房、F8、候排、提醒、补单都拦；改房态、维修、点单照旧', () => {
    for (const r of [card('hall', '大厅电竞'), card('hall', '虫洞', true), card('party', '娱乐室')]) {
      expect(isServiceRoom(r), r.businessType).toBe(false);
      for (const k of TECH_ONLY_KEYS) expect(noHostBlocks(r, k), `${r.businessType} ${k}`).toBe(true);
      for (const k of ['F6', 'F10', 'F11', 'ft', 'dd', 'cf', 'ls']) expect(noHostBlocks(r, k), `${r.businessType} ${k}`).toBe(false);
    }
  });
  await step('技师房、休息大厅床位一样也不拦；客房走自己的那一套（hotelBlocks），这里不管', () => {
    for (const r of [card('service', 'SPA'), card('hall', '休息大厅')]) for (const k of TECH_ONLY_KEYS) expect(noHostBlocks(r, k)).toBe(false);
    expect(noHostBlocks(card('hotel', '客房'), 'F3')).toBe(false);
  });
  await step('虫洞位不算休息大厅床位（不进大厅分区那一行、不安排休息）', () => {
    expect(isLobbyBed(card('hall', '休息大厅'))).toBe(true);
    expect(isLobbyBed(card('hall', '休息大厅', true))).toBe(false);
  });
});
