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
