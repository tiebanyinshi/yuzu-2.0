import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { DEFAULT_PROTECTION, createProtection } from '../src/server/lib/protect';
import { deviceCycle } from '../src/server/lib/device-cycle';

function barrier() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

it('看板本身占满 15 个名额时还有 1 个能处理收银，仍遵守总量，处理完能继续刷新', async () => {
  const app = Fastify();
  const protection = createProtection({ ...DEFAULT_PROTECTION, maxLagMs: 0, maxInFlight: 16 });
  app.addHook('onRequest', protection.gate);
  app.addHook('onResponse', protection.done);
  const boards = barrier();
  const checkout = barrier();
  const finish = barrier();
  let entered = 0;
  app.get('/api/frontdesk/board', async () => {
    if (++entered === 15) boards.open();
    await finish.wait;
    return {};
  });
  app.get('/api/kitchen', async () => ({}));
  app.get('/api/frontdesk/checkout-preview', async () => ({}));
  app.post('/api/frontdesk/checkouts', async () => {
    checkout.open();
    await finish.wait;
    return {};
  });
  const active = Array.from({ length: 15 }, () => app.inject('/api/frontdesk/board').then((r) => r.statusCode));
  try {
    await boards.wait;
    const busy = await app.inject('/api/%6bitchen?store=1');
    expect(busy.statusCode).toBe(503);
    expect(busy.headers['retry-after']).toBe('2');
    expect(busy.json().error.code).toBe('OVERLOADED');
    expect((await app.inject('/api/frontdesk/checkout-preview')).statusCode).toBe(200);
    active.push(app.inject({ method: 'POST', url: '/api/frontdesk/checkouts' }).then((r) => r.statusCode));
    await checkout.wait;
    expect(protection.stats()).toMatchObject({ inFlight: 16, overloaded: true, shed: 1 });
    expect((await app.inject('/api/frontdesk/checkout-preview')).statusCode).toBe(503);
    finish.open();
    expect(await Promise.all(active)).toEqual(Array(16).fill(200));
    expect((await app.inject('/api/kitchen')).statusCode).toBe(200);
    expect(protection.stats()).toMatchObject({ inFlight: 0, overloaded: false, shed: 2 });
  } finally {
    finish.open();
    await Promise.allSettled(active);
    protection.close();
    await app.close();
  }
});

it('设备故障不拦手机派单检查，慢任务不叠跑，停机能等到收尾，失败后下一周期能恢复', async () => {
  vi.useFakeTimers();
  try {
    const started = barrier();
    const finish = barrier();
    const devices = vi.fn(async () => {}).mockRejectedValueOnce(new Error('心跳失败'));
    const dispatch = vi
      .fn(async () => {})
      .mockImplementationOnce(async () => {
        started.open();
        await finish.wait;
        throw new Error('手机检查失败');
      });
    const log = vi.fn();
    const cycle = deviceCycle(devices, dispatch, log);
    cycle.tick();
    await started.wait;
    const draining = cycle.drain();
    expect(draining).not.toBeNull();
    cycle.tick();
    expect(cycle.drain()).toBe(draining);
    expect(devices).toHaveBeenCalledTimes(1);
    finish.open();
    await draining;
    expect(log).toHaveBeenCalledTimes(2);
    expect(cycle.drain()).toBeNull();
    vi.advanceTimersByTime(14999);
    cycle.tick();
    await cycle.drain();
    expect(dispatch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    cycle.tick();
    await cycle.drain();
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(devices).toHaveBeenCalledTimes(3);
    expect(log).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
