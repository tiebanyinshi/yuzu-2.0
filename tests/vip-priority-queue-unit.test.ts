// 康美养生 VIP 优先服务（店主 2026-12-19《康美养生 VIP 优先服务方案 V1.0》）核心算法单测（秒级，不接库）：
// 覆盖方案第 2 页 4 组标准示例、单队不预留、实际插队计数（nextCutInCount）、20 分钟手动优先保护边界、
// 以及排队等房多房型分桶自动留房计划（planHoldsWithPriority）。

import { describe, expect } from 'vitest';
import { test } from './steps';
import {
  canJoinPriorityProtection,
  nextCutInCount,
  predictPriorityOrder,
  PRIORITY_PROTECT_MINUTES,
  VIP_CUT_IN_LIMIT,
  waitBucketKey,
  waitedMinutesAt,
  type PriorityQueueEntry,
} from '../src/shared/vip-priority-queue';
import { planHoldsWithPriority, type ItemFit, type RoomSlot, type WaitSlot } from '../src/shared/room-waits';

const at = (hm: string) => `2026-12-19T${hm}:00+08:00`;
const entry = (id: string, hm: string, opts: { vip?: boolean; protected?: boolean } = {}): PriorityQueueEntry => ({
  id,
  vip: Boolean(opts.vip),
  priorityProtected: Boolean(opts.protected),
  since: at(hm),
});

describe('康美养生 VIP 优先服务算法 V1.0', () => {
  test('方案第 2 页标准示例 1–4 全量通过', async ({ step }) => {
    await step('示例 1：先来 10 位 VIP，再有 1 位普通客人甲 → 先依次安排 10 位 VIP，再安排甲，0 次占插队名额', () => {
      const list = [...Array.from({ length: 10 }, (_, i) => entry(`VIP${i + 1}`, `14:${String(i).padStart(2, '0')}`, { vip: true })), entry('甲', '14:15')];
      const out = predictPriorityOrder(list, 0, true);
      expect(out.map((s) => s.entry.id)).toEqual([...Array.from({ length: 10 }, (_, i) => `VIP${i + 1}`), '甲']);
      expect(out.filter((s) => s.cutIn)).toHaveLength(0);
    });

    await step('示例 2：先有普通客人甲，再来 3 位 VIP → 安排顺序为 VIP1、VIP2、甲、VIP3；VIP1/VIP2 占 2 个插队名额', () => {
      const list = [entry('甲', '14:00'), entry('VIP1', '14:01', { vip: true }), entry('VIP2', '14:02', { vip: true }), entry('VIP3', '14:03', { vip: true })];
      const out = predictPriorityOrder(list, 0, true);
      expect(out.map((s) => s.entry.id)).toEqual(['VIP1', 'VIP2', '甲', 'VIP3']);
      expect(out.map((s) => [s.entry.id, s.cutIn, s.usedAfter])).toEqual([
        ['VIP1', true, 1],
        ['VIP2', true, 2],
        ['甲', false, 0],
        ['VIP3', false, 0],
      ]);
    });

    await step('示例 3：先来 VIP1–2，再来普通甲，再陆续来 VIP3–5 → 顺序为 VIP1、VIP2、VIP3、VIP4、甲、VIP5（仅 VIP3/4 占名额）', () => {
      const list = [
        entry('VIP1', '14:00', { vip: true }),
        entry('VIP2', '14:01', { vip: true }),
        entry('甲', '14:05'),
        entry('VIP3', '14:06', { vip: true }),
        entry('VIP4', '14:07', { vip: true }),
        entry('VIP5', '14:08', { vip: true }),
      ];
      const out = predictPriorityOrder(list, 0, true);
      expect(out.map((s) => s.entry.id)).toEqual(['VIP1', 'VIP2', 'VIP3', 'VIP4', '甲', 'VIP5']);
      expect(out.filter((s) => s.cutIn).map((s) => s.entry.id)).toEqual(['VIP3', 'VIP4']);
      expect(out.map((s) => s.usedAfter)).toEqual([0, 0, 1, 2, 0, 0]);
    });

    await step('示例 4：14:30 时刻 — 甲 14:00(30m 未反馈留在普通)、乙 14:03(27m 手动优先保护)、VIP丙 14:08(22m)、丁 14:12(18m 不能保护)', () => {
      const nowMs = Date.parse(at('14:30'));
      const jia = entry('甲', '14:00');
      const yiBefore = entry('乙', '14:03');
      const bing = entry('VIP丙', '14:08', { vip: true });
      const ding = entry('丁', '14:12');

      expect(waitedMinutesAt(jia.since, nowMs)).toBe(30);
      expect(canJoinPriorityProtection(jia, nowMs)).toBe(true);
      expect(canJoinPriorityProtection(yiBefore, nowMs)).toBe(true);
      expect(canJoinPriorityProtection(bing, nowMs)).toBe(false);
      expect(waitedMinutesAt(ding.since, nowMs)).toBe(18);
      expect(canJoinPriorityProtection(ding, nowMs)).toBe(false);

      // 乙手动加入优先保护后保留 14:03 原登记时间，排在 14:08 的 VIP丙 之前，与 VIP丙 共同按 2:1 规则排在 14:00 的甲前面
      const yiProtected = entry('乙', '14:03', { protected: true });
      const out = predictPriorityOrder([jia, yiProtected, bing, ding], 0, true);
      expect(out.map((s) => s.entry.id)).toEqual(['乙', 'VIP丙', '甲', '丁']);
      expect(out.map((s) => [s.entry.id, s.cutIn, s.usedAfter])).toEqual([
        ['乙', true, 1],
        ['VIP丙', true, 2],
        ['甲', false, 0],
        ['丁', false, 0],
      ]);
    });
  });

  test('20 分钟门槛精确边界、单队不预留、后台关闭开关与实际插队计数', async ({ step }) => {
    await step('19 分 59 秒不可加入优先保护，满 20 分 00 秒可手动加入', () => {
      const base = Date.parse('2026-12-19T14:00:00+08:00');
      const e = { vip: false, priorityProtected: false, since: '2026-12-19T14:00:00+08:00' };
      expect(PRIORITY_PROTECT_MINUTES).toBe(20);
      expect(canJoinPriorityProtection(e, base + 20 * 60_000 - 1)).toBe(false);
      expect(canJoinPriorityProtection(e, base + 20 * 60_000)).toBe(true);
    });

    await step('单队等候时不预留名额；即使上次已插队 2 位，只有优先队列时照常连续安排', () => {
      const onlyVip = [entry('V1', '14:00', { vip: true }), entry('V2', '14:05', { vip: true })];
      const out = predictPriorityOrder(onlyVip, VIP_CUT_IN_LIMIT, true);
      expect(out.map((s) => s.entry.id)).toEqual(['V1', 'V2']);
      expect(out.every((s) => !s.cutIn && s.usedAfter === 0)).toBe(true);
    });

    await step('已有连续插队计数 2 时，如果优先客人比普通客人更早登记，仍按原顺序先安排优先客人（不让后到普通客插到先来 VIP 前面）', () => {
      const list = [entry('VIP早', '14:00', { vip: true }), entry('普通晚', '14:05')];
      const out = predictPriorityOrder(list, 2, true);
      expect(out.map((s) => s.entry.id)).toEqual(['VIP早', '普通晚']);
      expect(out[0]!.cutIn).toBe(false);
      expect(out[0]!.usedAfter).toBe(2);
    });

    await step('后台关闭 VIP 队列开关时，全员退化为严格按原登记时间先后顺序', () => {
      const list = [entry('甲', '14:00'), entry('VIP1', '14:01', { vip: true }), entry('乙保护', '14:02', { protected: true })];
      expect(predictPriorityOrder(list, 0, false).map((s) => s.entry.id)).toEqual(['甲', 'VIP1', '乙保护']);
      expect(nextCutInCount(list[1]!, [list[0]!], 1, false)).toEqual({ cutIn: false, nextUsed: 0 });
    });

    await step('nextCutInCount 精确追踪每次实际安排后的计数变化', () => {
      const jia = entry('甲', '14:00');
      const v1 = entry('VIP1', '14:01', { vip: true });
      const v2 = entry('VIP2', '14:02', { vip: true });
      const vEarly = entry('VIP早', '13:55', { vip: true });
      expect(nextCutInCount(vEarly, [jia], 0, true)).toEqual({ cutIn: false, nextUsed: 0 });
      expect(nextCutInCount(v1, [jia, v2], 0, true)).toEqual({ cutIn: true, nextUsed: 1 });
      expect(nextCutInCount(v2, [jia], 1, true)).toEqual({ cutIn: true, nextUsed: 2 });
      expect(nextCutInCount(jia, [v2], 2, true)).toEqual({ cutIn: false, nextUsed: 0 });
      // 安排优先客人时已无其他普通客人 → 清零
      expect(nextCutInCount(v1, [v2], 2, true)).toEqual({ cutIn: false, nextUsed: 0 });
    });
  });

  test('planHoldsWithPriority 按目标房型分桶并严格遵守 2:1 留房', async ({ step }) => {
    const spaItem: ItemFit = { category: 'SPA', roomCategoryIds: [10], roomSpaceIds: [], technicianRequired: true };
    const footItem: ItemFit = { category: '足浴', roomCategoryIds: [20], roomSpaceIds: [], technicianRequired: true };
    const room = (spaceId: number, categoryId: number): RoomSlot => ({ spaceId, categoryId, itemCategories: null, capacity: 1 });

    await step('同一房型连出 3 间空房时，按 VIP1、VIP2、甲 2:1 分配，不串到另一房型', () => {
      const waits: WaitSlot[] = [
        { id: 1, rooms: spaItem, targetCategoryId: 10, vip: false, since: at('14:00') },
        { id: 2, rooms: spaItem, targetCategoryId: 10, vip: true, since: at('14:01') },
        { id: 3, rooms: spaItem, targetCategoryId: 10, vip: true, since: at('14:02') },
        { id: 4, rooms: spaItem, targetCategoryId: 10, vip: true, since: at('14:03') },
        { id: 5, rooms: footItem, targetCategoryId: 20, vip: false, since: at('14:00') },
      ];
      const free = [room(101, 10), room(102, 10), room(103, 10), room(201, 20)];
      const plan = planHoldsWithPriority(waits, free, {}, true);
      expect(plan).toEqual([
        { waitId: 2, spaceId: 101, bucketKey: waitBucketKey(10) },
        { waitId: 3, spaceId: 102, bucketKey: waitBucketKey(10) },
        { waitId: 1, spaceId: 103, bucketKey: waitBucketKey(10) },
        { waitId: 5, spaceId: 201, bucketKey: waitBucketKey(20) },
      ]);
    });

    await step('跨批次延续已有插队计数（已插队 2 位时下间空房留给普通客人）；按小时房只对未指定房型的旧排队生效', () => {
      const waits: WaitSlot[] = [
        { id: 1, rooms: spaItem, targetCategoryId: 10, vip: false, since: at('14:00') },
        { id: 2, rooms: spaItem, targetCategoryId: 10, vip: true, since: at('14:05') },
      ];
      const plan = planHoldsWithPriority(waits, [room(101, 10)], { [waitBucketKey(10)]: 2 }, true, new Set([10]));
      expect(plan).toEqual([{ waitId: 1, spaceId: 101, bucketKey: 'cat:10' }]);
    });
  });
});
