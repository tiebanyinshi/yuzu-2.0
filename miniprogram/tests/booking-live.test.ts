import { afterEach, expect, it, vi } from 'vitest';
import type { MpBookingLive } from '../../src/shared/mp';
import { member } from '../src/utils/api';
import { liveSummary, techChoices, watchBookingLive } from '../src/utils/booking-live';

vi.mock('../src/utils/api', async (original) => ({ ...await original<typeof import('../src/utils/api')>(), member: vi.fn() }));

const live: MpBookingLive = { refreshSeconds: 15, technicians: [{ id: 2, status: 'busy', freeInMinutes: 0, skillTags: [] }] };

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it('没有公示不报人数，计划时间过了不报空闲，未上榜的可约技师保留号码', () => {
  expect(liveSummary({ ...live, technicians: [] })).toBe('');
  expect(liveSummary(live)).toBe('公示技师 1 位忙碌');
  const slot = { startsAt: '', endsAt: '', free: 1, technicians: [{ id: 3, techNo: '03' }] };
  expect(techChoices(slot, live)).toEqual([{ id: 3, label: '03 号', now: '', skills: '' }]);
});

it('按门店间隔刷新，断网撤下旧状态，门店关闭后停止', async () => {
  vi.useFakeTimers();
  vi.mocked(member).mockResolvedValueOnce(live).mockRejectedValueOnce(new Error()).mockRejectedValueOnce({ api: true, status: 403 });
  const update = vi.fn();
  const stop = watchBookingLive(update);
  await vi.advanceTimersByTimeAsync(14999);
  expect(update.mock.calls).toEqual([[live]]);
  await vi.advanceTimersByTimeAsync(1);
  expect(update.mock.calls).toEqual([[live], [null]]);
  await vi.advanceTimersByTimeAsync(60000);
  expect(member).toHaveBeenCalledTimes(3);
  stop();
});

it('页面已隐藏时丢弃尚未返回的请求', async () => {
  vi.useFakeTimers();
  vi.mocked(member).mockResolvedValueOnce(live);
  const update = vi.fn();
  watchBookingLive(update)();
  await vi.advanceTimersByTimeAsync(60000);
  expect(update).not.toHaveBeenCalled();
  expect(member).toHaveBeenCalledTimes(1);
});
