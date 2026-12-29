import { EventEmitter } from 'node:events';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { expect, it, vi } from 'vitest';
import { DEFAULT_PROTECTION, createProtection, parkRequest } from '../src/server/lib/protect';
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

it('首屏混合读取和报到瞬时拥堵时排队，让核价、查回及收银写入先过，腾出一个只接一个', async () => {
  const app = Fastify();
  const protection = createProtection({ ...DEFAULT_PROTECTION, maxLagMs: 0, maxInFlight: 32 });
  app.addHook('onRequest', protection.gate);
  app.addHook('onResponse', protection.done);
  const filled = barrier();
  const first = barrier();
  const next = barrier();
  const rest = barrier();
  const order: string[] = [];
  let entered = 0;
  app.get('/api/catalog', async () => {
    if (++entered === 30) filled.open();
    await (entered === 1 ? first : rest).wait;
    return {};
  });
  app.get('/api/auth/me', async () => {
    order.push('读取');
    next.open();
    await rest.wait;
    return {};
  });
  app.post('/api/frontdesk/presence', async () => {
    order.push('报到');
    return {};
  });
  app.get('/api/frontdesk/checkout-preview', async () => ({}));
  app.get('/api/operations/abc', async () => ({}));
  app.post('/api/frontdesk/checkouts', async () => ({}));
  const active = Array.from({ length: 30 }, () => app.inject('/api/catalog').then((r) => r.statusCode));
  try {
    await filled.wait;
    active.push(app.inject('/api/auth/me').then((r) => r.statusCode));
    active.push(app.inject({ method: 'POST', url: '/api/frontdesk/presence' }).then((r) => r.statusCode));
    expect((await app.inject('/api/frontdesk/checkout-preview')).statusCode).toBe(200);
    expect((await app.inject('/api/operations/abc')).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/frontdesk/checkouts' })).statusCode).toBe(200);
    expect(order).toEqual([]);
    expect(protection.stats()).toMatchObject({ inFlight: 30, shed: 0 });
    first.open();
    await next.wait;
    expect(order).toEqual(['读取']);
    rest.open();
    expect(await Promise.all(active)).toEqual(Array(32).fill(200));
    expect(order).toEqual(['读取', '报到']);
    expect(protection.stats()).toMatchObject({ inFlight: 0, shed: 0, waiting: 0 });
  } finally {
    first.open();
    rest.open();
    await Promise.allSettled(active);
    protection.close();
    await app.close();
  }
});

it('重连等候有界，超时的报到不再执行，满载时写入直接拒绝，恢复后不漏名额', async () => {
  const app = Fastify();
  const protection = createProtection({ ...DEFAULT_PROTECTION, maxLagMs: 0, maxInFlight: 16 });
  app.addHook('onRequest', protection.gate);
  app.addHook('onResponse', protection.done);
  const full = barrier();
  const rest = barrier();
  let posts = 0;
  app.post('/api/frontdesk/checkouts', async () => {
    if (++posts === 16) full.open();
    await rest.wait;
    return {};
  });
  let calls = 0;
  app.post('/api/frontdesk/presence', async () => {
    calls++;
    return {};
  });
  const post = () => app.inject({ method: 'POST', url: '/api/frontdesk/checkouts' });
  const report = () => app.inject({ method: 'POST', url: '/api/frontdesk/presence' });
  const active = Array.from({ length: 16 }, () => post().then((r) => r.statusCode));
  try {
    await full.wait;
    const queued = Array.from({ length: 16 }, () => report().then((r) => r.statusCode));
    const busy = await report();
    expect(busy.statusCode).toBe(503);
    expect(busy.headers['retry-after']).toBe('2');
    expect((await post()).statusCode).toBe(503);
    expect(protection.stats().shed).toBe(2);
    expect(await Promise.all(queued)).toEqual(Array(16).fill(503));
    rest.open();
    await Promise.all(active);
    expect(protection.stats()).toMatchObject({ inFlight: 0, shed: 18 });
    expect(calls).toBe(0);
    expect(posts).toBe(16);
    expect((await report()).statusCode).toBe(200);
    expect(calls).toBe(1);
  } finally {
    rest.open();
    await Promise.allSettled(active);
    protection.close();
    await app.close();
  }
});

function connect(protection: ReturnType<typeof createProtection>, url = '/api/catalog') {
  const raw = new EventEmitter();
  const req = { method: 'GET', url, raw: { aborted: false }, log: { warn: vi.fn() } } as unknown as FastifyRequest;
  const reply = {
    request: req,
    raw,
    sent: false,
    hijack(this: { sent: boolean }) {
      this.sent = true;
    },
    header: vi.fn(),
    code: vi.fn().mockReturnThis(),
    send: vi.fn(),
  } as unknown as FastifyReply;
  const entered = protection.gate(req, reply);
  return { raw, req, reply, entered };
}

it('默认并发上限下，首屏拥堵仍能同时核价 40 单和查回 8 单，释放后队首立即继续', async () => {
  const protection = createProtection({ ...DEFAULT_PROTECTION, maxLagMs: 0 });
  try {
    const pages = Array.from({ length: 208 }, () => connect(protection));
    const next = connect(protection);
    expect(protection.stats().inFlight).toBe(208);
    const writes = Array.from({ length: 48 }, (_, i) => connect(protection, i < 40 ? '/api/frontdesk/checkout-preview' : '/api/operations/check'));
    await Promise.all(writes.map((c) => c.entered));
    expect(protection.stats()).toMatchObject({ inFlight: 256, shed: 0 });
    pages[0]!.raw.emit('close');
    await next.entered;
    expect(protection.stats()).toMatchObject({ inFlight: 256, shed: 0 });
    for (const c of [...pages, ...writes, next]) c.raw.emit('close');
    expect(protection.stats().inFlight).toBe(0);
  } finally {
    protection.close();
  }
});

it('等候中断开立刻让位，长轮询挂起只释放一次，关停不再放行剩余请求', async () => {
  const protection = createProtection({ ...DEFAULT_PROTECTION, maxLagMs: 0, maxInFlight: 16 });
  const client = () => connect(protection);
  const active = Array.from({ length: 15 }, client);
  try {
    await Promise.all(active.map((c) => c.entered));
    const gone = client();
    Object.assign(gone.req.raw, { aborted: true });
    gone.raw.emit('close');
    await gone.entered;
    expect(gone.reply.sent).toBe(true);
    expect(gone.reply.code).not.toHaveBeenCalled();
    const resumed = client();
    const last = client();
    parkRequest(active[0]!.req);
    await resumed.entered;
    await protection.done(active[0]!.req);
    expect(protection.stats()).toMatchObject({ inFlight: 15, waiting: 1, shed: 0 });
    protection.close();
    await last.entered;
    expect(last.reply.code).toHaveBeenCalledWith(503);
    expect(last.raw.listenerCount('close')).toBe(0);
    resumed.raw.emit('close');
    for (const c of active) c.raw.emit('close');
    expect(protection.stats()).toMatchObject({ inFlight: 0, waiting: 0, shed: 1 });
  } finally {
    protection.close();
  }
});
