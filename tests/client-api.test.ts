// 前端请求的结果分类（v0.7.23；Codex 在 main v0.7.22 上报的 P1：付款已经登记、回复却是 500，页面当作被拒绝、丢掉原编号，
// 再点一次就用新编号又登记一笔）。写请求遇到服务器出错（5xx）按「结果不确定」处理——服务端可能已经提交了事务、只是读结果或回复时出错；
// 读请求的 500 仍是普通错误；4xx 是明确拒绝。
// 8.1.3（docs/RESILIENCE_V813.md 第 3.2、3.3 节）：服务器明确没处理的三种（系统忙、请求太频繁、系统正忙）原样自动重发；
// 判定连不上服务器以后写请求不发、报「没发出去」（第一次提交可以当成明确拒绝，重提不行）。
import { once } from 'node:events';
import { createServer } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type ApiModule = typeof import('../src/client/lib/api');
let mod: ApiModule;

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const PING = { ok: true, version: '8.1.3', commit: '', instance: 'test', client: null, time: new Date().toISOString() };

/** 服务器：/api/ping 照常回（连得上），其余按给的顺序回；calls 记下除 ping 以外的请求 */
function server(...replies: Array<() => Response>) {
  const calls: string[] = [];
  let i = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/ping') return json(200, PING);
      calls.push(url);
      const next = replies[Math.min(i++, replies.length - 1)]!;
      return next();
    }),
  );
  return calls;
}

beforeEach(async () => {
  vi.resetModules(); // 连接状态是模块里的，每条用例从头来
  mod = await import('../src/client/lib/api');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('前端请求的结果分类', () => {
  it('写入不跟随跳转重发或误认另一页的成功，读取仍能跳转', async () => {
    const nativeFetch = fetch;
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => (url === '/api/ping' ? Promise.resolve(json(200, PING)) : nativeFetch(url, init)));
    const calls: string[] = [];
    const gateway = createServer((req, res) => {
      req.resume();
      calls.push(`${req.method} ${req.url}`);
      if (req.url === '/other') return res.end('{"ok":true}');
      res.writeHead(req.url === '/post' ? 307 : 303, { location: '/other' }).end();
    }).listen(0, '127.0.0.1');
    try {
      await once(gateway, 'listening');
      const address = gateway.address();
      if (!address || typeof address === 'string') throw new Error('未取得测试端口');
      const base = `http://127.0.0.1:${address.port}`;
      for (const method of ['POST', 'PUT'] as const) {
        const error = await mod.request(method, `${base}/${method.toLowerCase()}`, { clientKey: 'k1' }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(mod.UncertainError);
        expect(mod.isRejected(mod.notSentAsRejection(error))).toBe(false);
      }
      await expect(mod.api.get(base + '/read')).resolves.toEqual({ ok: true });
      expect(calls).toEqual(['POST /post', 'PUT /put', 'GET /read', 'GET /other']);
    } finally {
      gateway.close();
      gateway.closeAllConnections();
    }
  });

  it('写请求遇到 500：结果不确定（可能已经提交），不是被拒绝；读请求的 500 是普通错误', async () => {
    server(() => json(500, { error: { code: 'INTERNAL', message: '服务器出了点问题，操作可能未完成，请通过单号或流水核对结果' } }));
    const post = await mod.request('POST', '/api/payables/payments', {}).catch((e: unknown) => e);
    expect(post).toBeInstanceOf(mod.UncertainError);
    expect(post).toMatchObject({ reason: 'server' });
    expect(await mod.request('PUT', '/api/membership/rules', {}).catch((e: unknown) => e)).toBeInstanceOf(mod.UncertainError);
    const get = await mod.request('GET', '/api/payables/payments').catch((e: unknown) => e);
    expect(get).toBeInstanceOf(mod.ApiError);
    expect(get).toMatchObject({ status: 500, code: 'INTERNAL' });
    expect(mod.isRejected(get)).toBe(false);
  });

  it('未跟随的 3xx 和网关的 502 / 503 / 504 按网络中断、结果不确定；4xx 是明确拒绝，带错误码', async () => {
    for (const status of [300, 502, 503, 504]) {
      server(() => json(status, {}));
      expect(await mod.request('POST', '/api/x', {}).catch((e: unknown) => e)).toMatchObject({ reason: 'network' });
    }
    server(() => json(422, { error: { code: 'CONSTRAINT', message: '数据校验未通过' } }));
    const rejected = await mod.request('POST', '/api/x', {}).catch((e: unknown) => e);
    expect(rejected).toBeInstanceOf(mod.ApiError);
    expect(rejected).toMatchObject({ status: 422, code: 'CONSTRAINT' });
    expect(mod.isRejected(rejected)).toBe(true);
  });
});

describe('服务器明确没处理的自动重发（WL5）', () => {
  const busy = () => json(409, { error: { code: 'BUSY', message: '该会员正在被其他终端操作，本次未生效，请稍后重试' } });

  it('系统忙：同样的请求原样重发，成功了就当没事', async () => {
    vi.useFakeTimers();
    const calls = server(busy, busy, () => json(200, { ok: 1 }));
    const body = { clientKey: 'k1', amount: 100 };
    const pending = mod.request('POST', '/api/members/1/recharge', body);
    await vi.advanceTimersByTimeAsync(0);
    body.clientKey = 'k2';
    body.amount = 200;
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(pending).resolves.toEqual({ ok: 1 });
    expect(calls).toEqual(['/api/members/1/recharge', '/api/members/1/recharge', '/api/members/1/recharge']);
    const sent = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(([u]) => u !== '/api/ping').map(([, init]) => (init as RequestInit).body);
    expect(new Set(sent)).toEqual(new Set([JSON.stringify({ clientKey: 'k1', amount: 100 })]));
  });

  it('一直忙：最多再发 3 次，之后照旧报「没生效」（明确拒绝）', async () => {
    vi.useFakeTimers();
    const calls = server(busy);
    const pending = mod.request('POST', '/api/x', {}).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(15_000);
    const error = await pending;
    expect(error).toMatchObject({ status: 409, code: 'BUSY' });
    expect(mod.isRejected(error)).toBe(true);
    expect(calls).toHaveLength(4);
    expect(mod.pendingWrites()).toBe(0);
  });

  it('后台挂起错过重试期限，恢复时保留原拒绝，不再补发', async () => {
    vi.useFakeTimers();
    const calls = server(busy, () => json(200, { ok: true }));
    const result = mod.api.put('/api/x', {}).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(13_000); // 等到 13 秒才让重试的异步代码继续
    expect(await result).toMatchObject({ status: 409, code: 'BUSY' });
    expect(calls).toHaveLength(1);
    expect(mod.pendingWrites()).toBe(0);
  });

  it('请求太频繁：照 Retry-After 等；要等的太久（超过 12 秒）就不重发了', async () => {
    vi.useFakeTimers();
    const calls = server(
      () => json(429, { error: { code: 'RATE_LIMITED', message: '请求太频繁' } }, { 'retry-after': '1' }),
      () => json(200, { ok: 2 }),
    );
    const pending = mod.request('GET', '/api/y');
    await vi.advanceTimersByTimeAsync(900);
    expect(mod.pendingWrites()).toBe(0);
    expect(calls).toHaveLength(1); // 还没到 1 秒
    await vi.advanceTimersByTimeAsync(200);
    await expect(pending).resolves.toEqual({ ok: 2 });

    const long = server(() => json(429, { error: { code: 'RATE_LIMITED', message: '请求太频繁' } }, { 'retry-after': '60' }));
    const error = await mod.request('POST', '/api/z', {}).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 429, code: 'RATE_LIMITED', retryAfterMs: 60_000 });
    expect(long).toHaveLength(1);
  });

  it('系统正忙（过载保护的 503 带错误码）：确定没处理，重发；不当成网关的 503（结果不确定）', async () => {
    vi.useFakeTimers();
    const overloaded = () => json(503, { error: { code: 'OVERLOADED', message: '系统正忙，这次没有处理' } }, { 'retry-after': '2' });
    const calls = server(overloaded, () => json(200, { ok: 3 }));
    const pending = mod.request('POST', '/api/x', {});
    await vi.advanceTimersByTimeAsync(1_999);
    expect(calls).toHaveLength(1);
    expect(mod.pendingWrites()).toBe(1); // Retry-After 等待期间不能自动刷新
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual({ ok: 3 });
    expect(mod.pendingWrites()).toBe(0);
    expect(calls).toHaveLength(2);

    server(overloaded);
    const stuck = mod.request('POST', '/api/x', {}).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(15_000);
    const error = await stuck;
    expect(error).toBeInstanceOf(mod.ApiError);
    expect(error).toMatchObject({ status: 503, code: 'OVERLOADED' });
    expect(mod.isRejected(error)).toBe(true);
  });

  it('同时恢复的首屏读取按 Retry-After 的下限错开重试，不能早发或挤在同一毫秒', async () => {
    vi.useFakeTimers();
    const refused = () => json(503, { error: { code: 'OVERLOADED', message: '系统正忙' } }, { 'retry-after': '2' });
    const calls = server(refused, refused, () => json(200, { ready: true }));
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.25);
    try {
      const first = mod.request('GET', '/api/a');
      await vi.advanceTimersByTimeAsync(0);
      random.mockReturnValue(0.75);
      const next = mod.request('GET', '/api/b');
      await vi.advanceTimersByTimeAsync(1_999);
      expect(calls).toEqual(['/api/a', '/api/b']);
      await vi.advanceTimersByTimeAsync(501);
      expect(calls).toEqual(['/api/a', '/api/b', '/api/a']);
      await vi.advanceTimersByTimeAsync(500);
      await expect(Promise.all([first, next])).resolves.toEqual([{ ready: true }, { ready: true }]);
      expect(calls).toEqual(['/api/a', '/api/b', '/api/a', '/api/b']);
    } finally {
      random.mockRestore();
    }
  });

  it('写入遇到数据库繁忙或表格超时仍按不确定处理，不能自动重新提交', async () => {
    for (const code of ['DB_BUSY', 'SHEET_UNAVAILABLE']) {
      const calls = server(() => json(503, { error: { code, message: '稍后核对' } }, { 'retry-after': '2' }));
      const error = await mod.request('POST', '/api/x', { clientKey: 'k1' }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(mod.UncertainError);
      expect(mod.isRejected(error)).toBe(false);
      expect(calls).toHaveLength(1);
    }
  });

  it('附件存储不可用（QM14 S2，登记以前写库外时回的 503 带错误码）：确定没登记、明确拒绝，不自动重发；不当成网关的 503', async () => {
    const calls = server(
      () => json(503, { error: { code: 'BLOB_STORE_UNAVAILABLE', message: '附件存储不可用，请联系管理员', details: { problem: 'enospc' } } }),
      () => json(200, { ok: 5 }),
    );
    const error = await mod.request('POST', '/api/admin/training/uploads/1/complete', {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(mod.ApiError);
    expect(error).toMatchObject({ status: 503, code: 'BLOB_STORE_UNAVAILABLE', message: '附件存储不可用，请联系管理员', details: { problem: 'enospc' } });
    expect(mod.isRejected(error)).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('页面数据（React Query）的重试只在一层：上面三种不再叠一层，明确拒绝不重试，其余最多 2 次', () => {
    expect(mod.shouldRetryQuery(0, new mod.ApiError(409, 'BUSY', 'x'))).toBe(false);
    expect(mod.shouldRetryQuery(0, new mod.ApiError(503, 'OVERLOADED', 'x'))).toBe(false);
    expect(mod.shouldRetryQuery(0, new mod.ApiError(404, 'NOT_FOUND', 'x'))).toBe(false);
    expect(mod.shouldRetryQuery(0, new mod.ApiError(500, 'INTERNAL', 'x'))).toBe(true);
    expect(mod.shouldRetryQuery(1, new mod.UncertainError('network'))).toBe(true);
    expect(mod.shouldRetryQuery(2, new mod.UncertainError('network'))).toBe(false);
    for (let n = 0; n < 6; n++) expect(mod.queryRetryDelay(n)).toBeLessThanOrEqual(15_000);
  });
});

describe('连不上服务器时不发（WL4）', () => {
  it('问了两次都问不到：写请求不发、报「没发出去」；第一次提交可以当成明确拒绝；服务器回来以后照常发', async () => {
    vi.useFakeTimers();
    let up = false;
    const posted: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (!up) throw new TypeError('Failed to fetch');
        if (url === '/api/ping') return json(200, PING);
        posted.push(url);
        return json(200, { ok: 4 });
      }),
    );
    // 第一次：请求发出去了、断网 → 结果不确定（网络中断）
    const first = await mod.request('POST', '/api/a', {}).catch((e: unknown) => e);
    expect(first).toMatchObject({ reason: 'network' });
    // 页面去问服务器：问不到两次就判定断了（第二次在 2 秒左右以后）
    await vi.advanceTimersByTimeAsync(3_000);
    const conn = await import('../src/client/lib/connection');
    expect(conn.connectionSnapshot().state).toBe('offline');
    // 断了以后再提交：当场再问一次，问不到就不发
    const checking = mod.request('POST', '/api/b', {}).catch((e: unknown) => e);
    expect(mod.pendingWrites()).toBe(1); // 等联网检查时也不能自动刷新
    const second = await checking;
    expect(mod.pendingWrites()).toBe(0);
    expect(second).toBeInstanceOf(mod.OfflineError);
    expect(second).toBeInstanceOf(mod.UncertainError); // 没改过的页面照旧当待确认，不会出错
    const asRejection = mod.notSentAsRejection(second);
    expect(asRejection).toMatchObject({ status: 0, code: 'OFFLINE' });
    expect(mod.isRejected(asRejection)).toBe(true);
    expect(posted).toEqual([]);
    // 服务器回来了：下一次问到就恢复，照常发
    up = true;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(conn.connectionSnapshot().state).toBe('online');
    await expect(mod.request('POST', '/api/c', {})).resolves.toEqual({ ok: 4 });
    expect(posted).toEqual(['/api/c']);
  });

  it('请求发不出去时还在路上的那次检查，后来成功回来也不算数：再问一次，断了照样判定断了（8.1.5）', async () => {
    vi.useFakeTimers();
    const conn = await import('../src/client/lib/connection');
    let down = false;
    const held: { release?: () => void } = {};
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/ping' && !down && !held.release) return new Promise<Response>((resolve) => (held.release = () => resolve(json(200, PING))));
        return Promise.reject(new TypeError('Failed to fetch'));
      }),
    );
    const before = conn.probe(); // 断网以前发出去的那次检查
    down = true; // 这时网断了
    conn.noteNetworkFailure(); // 一个请求发不出去
    held.release!(); // 那次检查这时才成功回来
    await expect(before).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(conn.connectionSnapshot().state).toBe('offline');
  });

  it('断网以前发出去的页面请求，断网以后才回来：不当成连上了，照样判定断了（e2e/resilience.spec.ts 断网提示偶发等不到）', async () => {
    vi.useFakeTimers();
    const conn = await import('../src/client/lib/connection');
    let down = false;
    const held: { release?: () => void } = {};
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/slow' && !held.release) return new Promise<Response>((resolve) => (held.release = () => resolve(json(200, { ok: 1 }))));
        if (down) return Promise.reject(new TypeError('Failed to fetch'));
        return Promise.resolve(json(200, PING));
      }),
    );
    const slow = mod.request('GET', '/api/slow'); // 断网以前发出去的页面请求
    down = true; // 这时网断了
    conn.noteNetworkFailure(); // 别的请求发不出去
    await vi.advanceTimersByTimeAsync(100); // 第一次检查问不到：还在「检查中」
    expect(conn.connectionSnapshot().state).toBe('checking');
    held.release!(); // 那个页面请求这时才回来
    await expect(slow).resolves.toEqual({ ok: 1 });
    await vi.advanceTimersByTimeAsync(5_000); // 第二次检查也问不到
    expect(conn.connectionSnapshot().state).toBe('offline');
    // 断了以后才发出去的请求回来了，才算连上
    down = false;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(conn.connectionSnapshot().state).toBe('online');
  });
});

describe('响应头到了，正文还没收全', () => {
  it('写请求收到截断的 200 保持待确认，不重发，不能当成拒绝', async () => {
    const calls = server(() => new Response('{"ok":', { status: 200 }));
    const error = await mod.request('POST', '/api/x', {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(mod.UncertainError);
    expect(mod.isRejected(error)).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('读正文计入整个超时，响应头不会提前关掉计时器', async () => {
    vi.useFakeTimers();
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url === '/api/ping') return json(200, PING);
      requests.push(url);
      return {
        ok: true,
        status: 200,
        json: () =>
          new Promise((resolve, reject) => {
            init.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
            setTimeout(() => resolve({ late: true }), 100);
          }),
      };
    });
    const result = mod.request('PUT', '/api/x', {}, { timeoutMs: 50 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(49);
    expect(mod.pendingWrites()).toBe(1);
    await vi.advanceTimersByTimeAsync(61);
    expect(await result).toMatchObject({ reason: 'timeout' });
    expect(mod.pendingWrites()).toBe(0);
    expect(requests).toHaveLength(1);
  });

  it('空错误对象仍保留 HTTP 状态，不抛属性访问错误', async () => {
    server(() => json(404, {}));
    await expect(mod.request('GET', '/api/x')).rejects.toMatchObject({ status: 404, code: 'HTTP_ERROR' });
  });
});

describe('网络降噪与动作失败纯弹窗通知（店主 2027-01-02）', () => {
  it('探活超时放宽至 10 秒，进入离线时独立记录 offlineSince 与数据截至 downSince，恢复后清零', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-02T06:00:00.000Z'));
    let up = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        if (!up) throw new TypeError('Failed to fetch');
        return json(200, PING);
      }),
    );
    const conn = await import('../src/client/lib/connection');
    expect(conn.PROBE_TIMEOUT_MS).toBe(10_000);
    expect(await conn.probe()).toBe(true);
    const lastOk = conn.connectionSnapshot().lastOkAt!;

    // 静止 40 秒后才断网：downSince 记上次收到数据时刻，offlineSince 记确认断连的当前时刻
    await vi.advanceTimersByTimeAsync(40_000);
    up = false;
    await conn.probe();
    await conn.probe();
    const offSnap = conn.connectionSnapshot();
    expect(offSnap.state).toBe('offline');
    expect(offSnap.downSince).toBe(lastOk);
    expect(offSnap.offlineSince).not.toBeNull();
    expect(offSnap.offlineSince! - offSnap.downSince!).toBeGreaterThanOrEqual(40_000);

    up = true;
    await conn.probe();
    expect(conn.connectionSnapshot()).toMatchObject({ state: 'online', downSince: null, offlineSince: null });
  });

  it('下单等主动写操作遇到断网/超时/5xx/过载时触发纯弹窗，业务 4xx 与后台静默写不弹窗，后续成功自动清掉', async () => {
    vi.useFakeTimers();
    const failure = await import('../src/client/lib/actionFailure');
    const conn = await import('../src/client/lib/connection');
    failure.clearActionFailure();

    // 1. 下单遇到网络中断：触发「结果未确认」纯弹窗
    let mode: 'ok' | 'drop' | 'server500' | 'offline' | 'busy' | 'bad422' = 'drop';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/ping') {
          if (mode === 'offline') throw new TypeError('Failed to fetch');
          return json(200, PING);
        }
        if (mode === 'drop' || mode === 'offline') throw new TypeError('Failed to fetch');
        if (mode === 'server500') return json(500, { error: { code: 'INTERNAL', message: 'boom' } });
        if (mode === 'busy') return json(503, { error: { code: 'OVERLOADED', message: '系统正忙，这次没有处理' } }, { 'retry-after': '15' });
        if (mode === 'bad422') return json(422, { error: { code: 'INVALID', message: '参数不对' } });
        return json(200, { ok: true });
      }),
    );

    await expect(mod.api.post('/api/dining/orders', { lines: [] })).rejects.toBeInstanceOf(mod.UncertainError);
    expect(failure.actionFailureSnapshot()).toMatchObject({
      action: '下单',
      kind: 'uncertain',
      title: '下单结果未确认，请勿重复提交',
    });

    // 手动关闭
    failure.dismissActionFailure(failure.actionFailureSnapshot()!.id);
    expect(failure.actionFailureSnapshot()).toBeNull();

    // 2. 判定离线后再点下单：触发「未成功（没有发出去）」纯弹窗
    mode = 'offline';
    await conn.probe();
    await conn.probe();
    expect(conn.connectionSnapshot().state).toBe('offline');
    await expect(mod.api.post('/api/emenu/orders', {})).rejects.toBeInstanceOf(mod.OfflineError);
    expect(failure.actionFailureSnapshot()).toMatchObject({
      action: '下单',
      kind: 'not_sent',
      title: '下单未成功（没有发出去）',
    });

    // 3. 恢复联网后下单成功：自动清除旧的失败弹窗
    mode = 'ok';
    await conn.probe();
    await expect(mod.api.post('/api/dining/orders', {})).resolves.toEqual({ ok: true });
    expect(failure.actionFailureSnapshot()).toBeNull();

    // 4. 明确过载拒绝：触发「未成功」纯弹窗
    mode = 'busy';
    await expect(mod.api.post('/api/recharges', {})).rejects.toMatchObject({ code: 'OVERLOADED' });
    expect(failure.actionFailureSnapshot()).toMatchObject({
      action: '充值',
      kind: 'not_sent',
      title: '充值未成功',
    });
    failure.clearActionFailure();

    // 5. 普通 422 表单校验拒绝不弹全局窗
    mode = 'bad422';
    await expect(mod.api.post('/api/dining/orders', {})).rejects.toMatchObject({ status: 422 });
    expect(failure.actionFailureSnapshot()).toBeNull();

    // 6. 后台静默写请求（在岗报到、草稿自动保存、keepalive、silent）断网不弹窗
    mode = 'drop';
    await expect(mod.api.post('/api/frontdesk/presence', {})).rejects.toBeInstanceOf(mod.UncertainError);
    await expect(mod.api.put('/api/erp/requests/drafts/k1', {})).rejects.toBeInstanceOf(mod.UncertainError);
    await expect(mod.api.post('/api/dining/orders', {}, { silent: true })).rejects.toBeInstanceOf(mod.UncertainError);
    await expect(mod.request('POST', '/api/dining/orders', {}, { keepalive: true })).rejects.toBeInstanceOf(mod.UncertainError);
    expect(failure.actionFailureSnapshot()).toBeNull();
  });

  // 重点观察：Codex PR #1265 P1 —— 待确认记录重提遇到过载/系统忙/断网时绝不能误报「确定没有生效」；到期 2027-03-02
  it('待确认记录原样重提遇过载或断网时必须保留「结果仍未确认」口径（含显式 pendingRetry 与同 clientKey 自动识别）', async () => {
    vi.useFakeTimers();
    const failure = await import('../src/client/lib/actionFailure');
    const conn = await import('../src/client/lib/connection');
    failure.clearActionFailure();
    mod.resetUncertainKeysForTest();

    let mode: 'ok' | 'drop' | 'busy' | 'offline' = 'busy';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/ping') {
          if (mode === 'offline') throw new TypeError('Failed to fetch');
          return json(200, PING);
        }
        if (mode === 'drop' || mode === 'offline') throw new TypeError('Failed to fetch');
        if (mode === 'busy') return json(503, { error: { code: 'OVERLOADED', message: '系统正忙，这次没有处理' } }, { 'retry-after': '15' });
        return json(200, { ok: true });
      }),
    );

    // 1. 跨刷新显式传 pendingRetry: true，重提被 OVERLOADED 拒绝：必须保持 uncertain，绝不说「确定没有生效」
    await expect(mod.api.post('/api/gf/payments/1/pay', { clientKey: 'pay-key-0001' }, { pendingRetry: true })).rejects.toMatchObject({ code: 'OVERLOADED' });
    expect(failure.actionFailureSnapshot()).toMatchObject({
      kind: 'uncertain',
      title: '操作结果仍未确认，请勿另起一笔',
    });
    expect(failure.actionFailureSnapshot()?.detail).not.toContain('确定没有生效');
    expect(failure.actionFailureSnapshot()?.detail).toContain('不能排除之前那次已经生效');

    // 2. 离线状态下显式 pendingRetry: true：同样必须保持 uncertain，绝不说「不会重复记账」
    mode = 'offline';
    await conn.probe();
    await conn.probe();
    await expect(mod.api.post('/api/recharges', { clientKey: 'rech-key-0002' }, { pendingRetry: true })).rejects.toBeInstanceOf(mod.OfflineError);
    expect(failure.actionFailureSnapshot()).toMatchObject({
      action: '充值',
      kind: 'uncertain',
      title: '充值结果仍未确认，请勿另起一笔',
    });
    expect(failure.actionFailureSnapshot()?.detail).not.toContain('不会重复记账');
    expect(failure.actionFailureSnapshot()?.detail).toContain('之前提交的那一次仍可能已经生效');

    // 3. 同一会话内同 clientKey 首次断链不确定，再次重提即使未显式传 pendingRetry 也自动按 uncertain 处理
    mode = 'ok';
    await conn.probe();
    mode = 'drop';
    await expect(mod.api.post('/api/recharges', { clientKey: 'auto-key-0003' })).rejects.toBeInstanceOf(mod.UncertainError);
    mode = 'busy';
    await expect(mod.api.post('/api/recharges', { clientKey: 'auto-key-0003' })).rejects.toMatchObject({ code: 'OVERLOADED' });
    expect(failure.actionFailureSnapshot()).toMatchObject({
      action: '充值',
      kind: 'uncertain',
      title: '充值结果仍未确认，请勿另起一笔',
    });

    // 重提成功后清除弹窗并解除该 clientKey 的不确定标记
    mode = 'ok';
    await expect(mod.api.post('/api/recharges', { clientKey: 'auto-key-0003' })).resolves.toEqual({ ok: true });
    expect(failure.actionFailureSnapshot()).toBeNull();
  });
});
