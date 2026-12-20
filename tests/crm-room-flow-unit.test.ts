// CRM 房态流程优化 P01（店主 2026-12-08《CRM房态流程优化需求开发文档》第二版，docs/CRM_ROOM_FLOW.md）房态新版的纯逻辑：
// 需求 3 当前/核定人数、放不放得下；需求 5 自动排房挑哪一间；需求 7 这一单的「上一步」。不要数据库。
import { describe, expect } from 'vitest';
import { test } from './steps';
import type { RoomCard as Room } from '../src/shared/room-center';
import { capacityText, fitsParty, nextStep, occupancyText, prevStep, rankReason, rankRooms, seatsLeft, stepNow } from '../src/client/features/frontline/roomDeskCrm';

const room = (code: string, capacity: number | null, guests = 0, status: Room['status'] = 'free') =>
  ({ key: `k-${code}`, code, capacity, status, guests: Array.from({ length: guests }, (_, i) => ({ visitId: i + 1 })) }) as unknown as Room;

test('需求 3 当前人数 / 核定人数', async ({ step }) => {
  // 店主 2026-12-11：标题行以核定人数为准都写「N 人间」，在用的右下角另写「2/4」（第二份文档需求 8 在用只写「N 位」改掉）
  await step('标题行都写「几人间」（在用的也写），没填核定人数的为空；在用的小标识写「几位/几人间」，没填的写「N 位」；还能进几位', () => {
    expect(capacityText(room('S1', 4, 2, 'in_use'))).toBe('4 人间');
    expect(capacityText(room('S1', 4))).toBe('4 人间');
    expect(capacityText(room('S1', null))).toBeNull();
    expect(occupancyText(room('S1', 4, 2, 'in_use'))).toBe('2/4');
    expect(occupancyText(room('S1', null, 1, 'in_use'))).toBe('1 位');
    expect(occupancyText(room('S1', 4))).toBeNull();
    expect(occupancyText(room('S1', 4, 0, 'in_use'))).toBeNull();
    expect(seatsLeft(room('S1', 2, 2))).toBe(0);
    expect(seatsLeft(room('S1', 3, 1))).toBe(2);
    expect(seatsLeft(room('S1', null, 5))).toBeNull();
  });
  await step('放不放得下：满了不行；后台关了「按核定人数拦」、没填核定人数的都不拦', () => {
    expect(fitsParty(room('S1', 2, 1), 1, true)).toBe(true);
    expect(fitsParty(room('S1', 2, 1), 2, true)).toBe(false);
    expect(fitsParty(room('S1', 2, 1), 2, false)).toBe(true);
    expect(fitsParty(room('S1', null, 9), 3, true)).toBe(true);
  });
});

describe('需求 5 自动排房', () => {
  const list = [room('S10', 4), room('S2', 2), room('S3', 1), room('S4', null), room('S1', 2)];
  test('按人数筛选容量合适的客房', async ({ step }) => {
    await step('一位：核定人数最小的先（不占大房），同样大随机；没填核定人数的排在填了的后面', () =>
      expect(rankRooms(list, 1, { check: true, seed: 0 }).map((r) => r.code)).toEqual(['S3', 'S1', 'S2', 'S10', 'S4']),
    );
    await step('两位：放不下的不列；选中的那间、留给这位客人的排前面', () => {
      expect(rankRooms(list, 2, { check: true, seed: 0 }).map((r) => r.code)).toEqual(['S1', 'S2', 'S10', 'S4']);
      expect(rankRooms(list, 2, { check: true, prefer: 'k-S10' }).map((r) => r.code)[0]).toBe('S10');
      expect(
        rankRooms(list, 2, { check: true, prefer: 'k-S10', held: (r) => r.code === 'S2' })
          .map((r) => r.code)
          .slice(0, 2),
      ).toEqual(['S2', 'S10']);
      // 选中的那间放不下：不列
      expect(rankRooms(list, 2, { check: true, prefer: 'k-S3' }).map((r) => r.code)).not.toContain('S3');
      // 不拦人数：都列
      expect(rankRooms(list, 2, { check: false })).toHaveLength(5);
    });
    await step('一间都没有：空列表（页面说「暂无符合条件的空闲房」）；推荐理由', () => {
      expect(rankRooms([room('S3', 1)], 2, { check: true })).toEqual([]);
      expect(rankReason(room('S1', 2), 2, {})).toBe('2 人间，刚好 2 位');
      expect(rankReason(room('S10', 4), 2, {})).toContain('最小');
      expect(rankReason(room('S4', null), 1, { prefer: 'k-S4' })).toBe('选中的这间');
    });
  });
});

test('需求 7 上一步', async ({ step }) => {
  await step('确认 → 技师 → 房间 → 项目 → 手牌 → 取消；退回的那一步优先于还差的', () => {
    expect(prevStep(null)).toBe('tech');
    expect(prevStep('tech')).toBe('room');
    expect(prevStep('room')).toBe('item');
    expect(prevStep('item')).toBe('guest');
    expect(prevStep('guest')).toBe('cancel');
    expect(stepNow('item', null)).toBe('item');
    expect(stepNow(null, 'room')).toBe('room');
  });
  await step('回车保留往下走：下一步填过的停在那一步，没填的交给平常的流程', () => {
    const all = () => true;
    expect(nextStep('guest', all)).toBe('item');
    expect(nextStep('room', all)).toBe('tech');
    expect(nextStep('tech', all)).toBeNull();
    expect(nextStep('item', (s) => s !== 'room')).toBeNull();
  });
});
