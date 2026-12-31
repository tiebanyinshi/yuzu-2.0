import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { onlineManager, QueryClient } from '@tanstack/react-query';
import { UPGRADE_TTL_MS } from '../src/shared/resilience';

const ping = { ok: true, version: '1.0.0', instance: 'test', commit: '', client: null };
let heartbeat: () => Response | Promise<Response>;
let send: () => Promise<Response>;
let conn: typeof import('../src/client/lib/connection');
let api: typeof import('../src/client/lib/api');
const upgrading = () => Response.json({ ...ping, upgradeRemainingMs: 30_000 });
const stopped = () => Response.json({ error: { code: 'OVERLOADED' } }, { status: 503 });

function setupWindow() {
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
}

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal('location', { pathname: '/crm' });
  conn = await import('../src/client/lib/connection');
  api = await import('../src/client/lib/api');
  heartbeat = upgrading;
  send = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', async (url: string) => (url === '/api/ping' ? heartbeat() : send()));
});
afterEach(() => {
  onlineManager.setOnline(true); // 复用进程时，不能把上一页的升级锁带到别的查询用例
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('仅认成功心跳里的有效通知，断网、过载、网关错误、版本差异和无效时长不锁屏', async () => {
  for (const upgradeRemainingMs of [undefined, -1, 0, '100', UPGRADE_TTL_MS + 1]) {
    heartbeat = () => Response.json({ ...ping, client: '/assets/index-new.js', upgradeRemainingMs });
    expect(await conn.probe()).toBe(true);
    expect(conn.connectionSnapshot().state).toBe('online');
  }
  heartbeat = stopped;
  await conn.probe();
  expect(conn.connectionSnapshot().state).toBe('checking');
  heartbeat = () => Response.json({ ...ping, upgradeRemainingMs: 10_000 }, { status: 502 });
  await conn.probe();
  expect(conn.connectionSnapshot().state).toBe('offline');
  heartbeat = () => {
    throw new TypeError('offline');
  };
  await conn.probe();
  expect(conn.connectionSnapshot().state).toBe('offline');
});

it('在途成功照常返回，停服与业务回包都不解锁，新写入不发、不补发，旧版正常心跳也能恢复查回', async () => {
  let finish!: (r: Response) => void;
  send = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  const pending = api.api.post('/api/example', { requestId: 'first' });
  await vi.advanceTimersByTimeAsync(0);
  const resumed = vi.fn();
  conn.onReconnect(resumed);
  expect(await conn.probe()).toBe(false);
  finish(Response.json({ saved: 1 }));
  expect(await pending).toEqual({ saved: 1 });
  expect(conn.connectionSnapshot().state).toBe('upgrading');
  heartbeat = stopped;
  await vi.advanceTimersByTimeAsync(10_000);
  conn.noteResponse();
  expect(conn.connectionSnapshot().state).toBe('upgrading');
  await expect(api.api.put('/api/example', {})).rejects.toBeInstanceOf(api.OfflineError);
  expect(resumed).not.toHaveBeenCalled();
  heartbeat = () => Response.json(ping);
  await vi.advanceTimersByTimeAsync(6000);
  expect(conn.connectionSnapshot()).toMatchObject({ state: 'online', recoveredAt: null });
  expect(resumed).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
});

it('服务器明确拒绝后的自动重发也受锁屏约束，通知过期仍连不上则恢复真实断网提示', async () => {
  send = vi.fn(async () => stopped());
  const pending = api.api.post('/api/example', {}).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(1);
  await conn.probe();
  heartbeat = stopped;
  await vi.advanceTimersByTimeAsync(3000);
  const rejection = await pending;
  expect(rejection).toBeInstanceOf(api.OfflineError);
  expect(rejection).toMatchObject({ message: expect.stringMatching(/系统升级期间.*没有发出去/) });
  expect(conn.connectionSnapshot().state).toBe('upgrading');
  await vi.advanceTimersByTimeAsync(30_000);
  expect(conn.connectionSnapshot().state).toBe('offline');
  expect(send).toHaveBeenCalledTimes(1);
});

it.each(['offline', 'upgrading'] as const)('%s 恢复时恰好在检查连接也能唤醒查询，重新中断则只按最后一次恢复查回', async (state) => {
  setupWindow();
  vi.spyOn(Math, 'random').mockReturnValue(0.5); // 错峰 1 秒
  const normal = () => Response.json(ping);
  const beat = async (reply = normal) => {
    heartbeat = reply;
    await conn.probe();
  };
  const interrupt = async () => {
    await beat(state === 'offline' ? stopped : upgrading);
    if (state === 'offline') await beat(stopped);
    expect(conn.connectionSnapshot().state).toBe(state);
    expect(onlineManager.isOnline()).toBe(false);
  };
  heartbeat = normal;
  conn.startConnectionWatch();
  await conn.probe();
  const recheck = vi.fn();
  conn.onReconnect(recheck);
  const client = new QueryClient();
  client.mount();
  try {
    await interrupt();
    const read = vi.fn(async () => 'ok');
    const query = client.fetchQuery({ queryKey: ['paused'], queryFn: read });
    expect(client.getQueryState(['paused'])?.fetchStatus).toBe('paused');
    await expect(api.api.post('/api/example', {})).rejects.toBeInstanceOf(api.OfflineError);
    await beat();
    await beat(stopped);
    await vi.advanceTimersByTimeAsync(1000);
    expect(conn.connectionSnapshot().state).toBe('checking');
    expect(onlineManager.isOnline()).toBe(false);
    expect(recheck).not.toHaveBeenCalled();

    await beat();
    await beat();
    await vi.advanceTimersByTimeAsync(2000);
    expect(conn.connectionSnapshot().state).toBe('online');
    expect(onlineManager.isOnline()).toBe(true);
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    await expect(query).resolves.toBe('ok');
    expect(send).not.toHaveBeenCalled();

    // 恢复半秒又中断，旧计时失效。新计时内有短暂检查，不得提前或推迟。
    await interrupt();
    await beat();
    await vi.advanceTimersByTimeAsync(500);
    await interrupt();
    await beat();
    await vi.advanceTimersByTimeAsync(500);
    expect(onlineManager.isOnline()).toBe(false);
    await beat(stopped);
    conn.noteResponse(conn.requestSeq());
    await vi.advanceTimersByTimeAsync(499);
    expect(recheck).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(onlineManager.isOnline()).toBe(true);
    expect(recheck).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(recheck).toHaveBeenCalledTimes(2);
  } finally {
    client.unmount();
  }
});

it.each<[string, number, boolean?]>([
  ['/crm/cashier', 1000],
  ['/crm', 1000],
  ['/crm/dining/tables', 1000],
  ['/crm/clockroom', 3550],
  ['/crm/guide', 5800],
  ['/crm/clockroom', 1000, true],
])('%s 等 %i 毫秒，网卡恢复只错开一次首探，升级结束改在恢复读取前分批', async (pathname, delay, pending = false) => {
  setupWindow();
  vi.stubGlobal('location', { pathname });
  const release = pending ? conn.prioritizePending() : undefined;
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  heartbeat = stopped;
  conn.startConnectionWatch();
  await conn.probe();
  await conn.probe();
  const resumed = vi.fn();
  conn.onReconnect(resumed);
  let releaseOld!: (value: Response) => void;
  heartbeat = () => new Promise<Response>((resolve) => (releaseOld = resolve));
  const old = conn.probe();
  conn.noteNetworkFailure(); // 等旧回包的续探也不能抢在批次前面
  heartbeat = vi.fn(() => Response.json(ping));
  window.dispatchEvent(new Event('online'));
  releaseOld(Response.json(ping));
  await old;
  await vi.advanceTimersByTimeAsync(delay - 1);
  document.dispatchEvent(new Event('visibilitychange'));
  await expect(api.api.get('/api/example')).rejects.toBeInstanceOf(api.OfflineError);
  expect(heartbeat).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  expect(heartbeat).toHaveBeenCalledTimes(1);
  expect(resumed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(resumed).toHaveBeenCalledTimes(1);

  heartbeat = upgrading;
  await conn.probe();
  heartbeat = () => Response.json(ping);
  await conn.probe();
  const read = api.api.get('/api/example');
  await vi.advanceTimersByTimeAsync(delay - 1);
  expect(send).not.toHaveBeenCalled();
  expect(resumed).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  await expect(read).resolves.toEqual({ ok: true });
  expect(resumed).toHaveBeenCalledTimes(2);
  release?.();
});

it.each(['唤醒', '断网后重试'])('%s时提交仍在等旧心跳，再切回页面要等最新通知，升级期间不发也不补发', async (source) => {
  setupWindow();
  heartbeat = stopped;
  conn.startConnectionWatch();
  await conn.probe();
  if (source === '断网后重试') await conn.probe();

  let release!: (value: Response) => void;
  heartbeat = () => new Promise<Response>((resolve) => (release = resolve));
  const wake = () => document.dispatchEvent(new Event('visibilitychange'));
  if (source === '唤醒') wake();
  const result = api.api.post('/api/example', {}).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(0);
  wake();
  heartbeat = upgrading;
  release(Response.json(ping));
  await vi.advanceTimersByTimeAsync(2000); // 包括断网后回到收银页的首探窗口
  expect(conn.connectionSnapshot().state).toBe('upgrading');
  expect(await result).toBeInstanceOf(api.OfflineError);
  heartbeat = () => Response.json(ping);
  await vi.advanceTimersByTimeAsync(5000);
  expect(conn.connectionSnapshot().state).toBe('online');
  expect(send).not.toHaveBeenCalled();
});

it.each(['切回页面', '网卡断开'])('%s前发出的旧心跳不能短暂解除升级锁或唤醒查回', async (signal) => {
  setupWindow();
  conn.startConnectionWatch();
  await conn.probe();
  const recheck = vi.fn();
  conn.onReconnect(recheck);
  let release!: (value: Response) => void;
  heartbeat = () => new Promise<Response>((resolve) => (release = resolve));
  const before = conn.probe();
  if (signal === '网卡断开') window.dispatchEvent(new Event('offline'));
  else document.dispatchEvent(new Event('visibilitychange'));
  release(Response.json(ping));
  await before;
  await vi.advanceTimersByTimeAsync(2000);
  expect(conn.connectionSnapshot().state).toBe('upgrading');
  expect(recheck).not.toHaveBeenCalled();
  release(upgrading());
  await vi.advanceTimersByTimeAsync(0);
  expect(conn.connectionSnapshot().state).toBe('upgrading');
});

it('页面代码重试失败时还有业务在提交，保留在途结果，不整页刷新', async () => {
  const { loadWithRetry } = await import('../src/client/lib/lazyPage');
  const reload = vi.fn();
  vi.stubGlobal('window', { location: { reload } });
  vi.stubGlobal('location', { pathname: '/crm/clockroom' });
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: vi.fn() });
  heartbeat = () => Response.json(ping);
  let finish!: (r: Response) => void;
  send = () => new Promise((resolve) => (finish = resolve));
  const pending = api.api.post('/api/example', {});
  const failure = new Error('Failed to fetch dynamically imported module');
  const load = vi.fn().mockRejectedValue(failure);
  const result = loadWithRetry(load).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(1000);
  expect(load).toHaveBeenCalledTimes(2);
  expect(reload).not.toHaveBeenCalled();
  expect(await result).toBe(failure);
  finish(Response.json({ saved: true }));
  await expect(pending).resolves.toEqual({ saved: true });
});

it('收款原单查回短断只借已有心跳补查一次，升级、业务拒绝和已接管的记录都不补查', async () => {
  const { pendingLookup } = await import('../src/client/lib/pendingLookup');
  const url = '/api/operations/original?type=recharge';
  const lookup = (active = true) => pendingLookup(url, () => active).catch((error: unknown) => error);
  const lost = () => {
    throw new TypeError('connection reset');
  };
  const healthy = vi.fn(() => Response.json(ping));
  heartbeat = healthy;
  send = vi.fn(lost);
  const interrupted = lookup();
  await vi.advanceTimersByTimeAsync(3000);
  expect(await interrupted).toBeInstanceOf(api.UncertainError);
  expect(send).toHaveBeenCalledTimes(2);
  expect(healthy).toHaveBeenCalledTimes(2); // 每次 GET 中断由请求层探测一次

  const released = lookup(false);
  await vi.advanceTimersByTimeAsync(3000);
  expect(await released).toBeInstanceOf(api.UncertainError);
  expect(send).toHaveBeenCalledTimes(3);

  send = vi.fn(async () => Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 }));
  const denied = lookup();
  await vi.advanceTimersByTimeAsync(3000);
  expect(await denied).toBeInstanceOf(api.ApiError);
  expect(send).toHaveBeenCalledTimes(1);
  expect(healthy).toHaveBeenCalledTimes(3);

  send = vi.fn(lost);
  const interruptedAgain = lookup();
  await vi.advanceTimersByTimeAsync(0);
  heartbeat = upgrading;
  await conn.probe();
  heartbeat = healthy;
  await vi.advanceTimersByTimeAsync(6000);
  expect(await interruptedAgain).toBeInstanceOf(api.UncertainError);
  expect(send).toHaveBeenCalledTimes(1);
});
