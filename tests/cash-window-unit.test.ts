import { expect, it, vi } from 'vitest';
import { withCashWindow } from '../src/server/modules/frontdesk/cash-window';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

it('现金结账在连接池外按到达顺序进入，失败释放名额，另一个库不相互等待', async () => {
  const pool = {};
  const started: number[] = [];
  const pending = Array.from({ length: 6 }, () => deferred<number>());
  const jobs = pending.map((p, i) =>
    withCashWindow(pool, () => {
      started.push(i);
      return p.promise;
    }),
  );
  expect(started).toEqual([0, 1, 2, 3]);
  expect(await withCashWindow({}, async () => 7)).toBe(7);
  pending[1]!.reject(new Error('模拟核价失败'));
  await expect(jobs[1]).rejects.toThrow('模拟核价失败');
  expect(started).toEqual([0, 1, 2, 3, 4]);
  pending[2]!.resolve(2);
  await jobs[2];
  expect(started).toEqual([0, 1, 2, 3, 4, 5]);
  for (const [i, p] of pending.entries()) p.resolve(i);
  await Promise.allSettled(jobs);
});

it('四笔慢单不能永久阻塞其他收银台，超出等待长度或时间走原流程，任务只执行一次', async () => {
  vi.useFakeTimers();
  try {
    const pool = {};
    const hold = deferred<void>();
    const active = Array.from({ length: 4 }, () => withCashWindow(pool, () => hold.promise));
    const submit = vi.fn(async () => 42);
    const queued = Array.from({ length: 64 }, () => withCashWindow(pool, submit));
    expect(submit).not.toHaveBeenCalled();
    expect(await withCashWindow(pool, submit)).toBe(42);
    expect(submit).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(400);
    expect(await Promise.all(queued)).toEqual(Array(64).fill(42));
    hold.resolve();
    await Promise.all(active);
    expect(submit).toHaveBeenCalledTimes(65);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
