import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { UPGRADE_TTL_MS } from '../src/shared/resilience';

const ping = { ok: true, version: '1.0.0', instance: 'test', commit: '', client: null };
let heartbeat: () => Response;
let send: () => Promise<Response>;
let conn: typeof import('../src/client/lib/connection');
let api: typeof import('../src/client/lib/api');
const upgrading = () => Response.json({ ...ping, upgradeRemainingMs: 30_000 });
const stopped = () => Response.json({ error: { code: 'OVERLOADED' } }, { status: 503 });

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  conn = await import('../src/client/lib/connection');
  api = await import('../src/client/lib/api');
  heartbeat = upgrading;
  send = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', async (url: string) => (url === '/api/ping' ? heartbeat() : send()));
});
afterEach(() => {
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
  const { onlineManager, QueryClient } = await import('@tanstack/react-query');
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', new EventTarget());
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
