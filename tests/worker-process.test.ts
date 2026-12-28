// 共用的子进程管家（src/server/lib/worker-process.ts）：真的起子进程核对。不要数据库。
// 用到才起、先来先做、排队有上限；做太久、崩溃、撑爆内存只失败那一件；排队中能撤；闲置停；停掉以后进程真的没了；闲着不拦主进程退出。

import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkerError, WorkerProcess, type WorkerFailure, type WorkerSpec } from '../src/server/lib/worker-process';
import type { Answer, Ask } from './fixtures/echo-worker';

const command = { file: fileURLToPath(new URL('./fixtures/echo-worker.ts', import.meta.url)), execArgv: ['--import', 'tsx'] };
const started: WorkerProcess<Ask, Answer>[] = [];
function worker(over: Partial<WorkerSpec> = {}) {
  const w = new WorkerProcess<Ask, Answer>({ label: '试验', command, heapMb: 64, loadTimeoutMs: 20_000, runTimeoutMs: 10_000, idleMs: 60_000, queueMax: 10, ...over });
  started.push(w);
  return w;
}
afterEach(async () => {
  await Promise.all(started.splice(0).map((w) => w.stop()));
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** 没做成的原因与提示 */
const failure = (p: Promise<unknown>) =>
  p.then(
    () => ({ why: '做成了' as const, message: '' }),
    (e: unknown) => {
      if (!(e instanceof WorkerError)) throw e;
      return { why: e.why satisfies WorkerFailure, message: e.message };
    },
  );

describe('子进程管家', { timeout: 60_000 }, () => {
  it('用到才起；先来先做，都在同一个进程里；做的时候出错只算那一件，进程接着用', async () => {
    const w = worker();
    expect(w.status()).toEqual({ state: 'idle', lastLoadMs: null, served: 0, lastError: null });
    const first = w.run({ say: '一' });
    expect(w.status().state).toBe('loading');
    const [a, bad, c] = await Promise.all([first, failure(w.run({ throws: '这一件不对' })), w.run({ say: '三' })]);
    expect([a.said, a.nth, c.said, c.nth]).toEqual(['一', 1, '三', 3]);
    expect(c.pid).toBe(a.pid);
    expect(bad).toEqual({ why: 'failed', message: '这一件不对' });
    expect(w.status()).toMatchObject({ state: 'ready', served: 3, lastError: null });
    expect(w.status().lastLoadMs).toBeGreaterThan(0);
  });

  it('排满了当场回绝，排着的照做；发不过去的内容只失败那一件', async () => {
    const w = worker({ queueMax: 2 });
    const queued = [w.run({ say: '一' }), w.run({ say: '二' })];
    expect(await failure(w.run({ say: '多出来的' }))).toEqual({ why: 'busy', message: '试验排队的太多' });
    expect((await Promise.all(queued)).map((r) => r.said)).toEqual(['一', '二']);
    await expect(w.run({ say: (() => '') as never })).rejects.toThrow();
    expect((await w.run({ say: '还能用' })).said).toBe('还能用');
  });

  it('主进程迟处理计时器时，过期任务不挤掉刚到的任务，首件冷启动仍按原顺序做', async () => {
    const w = worker({ queueMax: 2, queueTimeoutMs: 5000 });
    // 同一轮事件循环内推进单调时钟，先收到新请求，计时器还来不及清理旧请求。
    const clock = vi.spyOn(performance, 'now');
    const now = performance.now();
    const ctl = new AbortController();
    try {
      clock.mockReturnValue(now);
      const first = w.run({ say: '冷启动' });
      const expired = failure(w.run({ say: '已过期' }, ctl.signal));
      clock.mockReturnValue(now + 5000);
      const next = w.run({ say: '准时' });
      ctl.abort();
      const [a, b, c] = await Promise.all([first, expired, next]);
      expect(a).toMatchObject({ said: '冷启动', nth: 1 });
      expect(b).toEqual({ why: 'busy', message: '试验排队超时' });
      expect(c).toMatchObject({ said: '准时', nth: 2, pid: a.pid });
    } finally {
      clock.mockRestore();
    }
  });

  it('排队超时只撤掉排队的任务，释放名额，迟到的取消不影响下一件', async () => {
    const w = worker({ queueMax: 1, queueTimeoutMs: 35 });
    const { pid } = await w.run({ say: '冷启动不受排队时限影响' });
    const hung = failure(w.run({ hang: true }));
    const ctl = new AbortController();
    const behind = failure(w.run({ say: '过期' }, ctl.signal));
    expect((await failure(w.run({ say: '队满' }))).message).toBe('试验排队的太多');
    expect(await behind).toEqual({ why: 'busy', message: '试验排队超时' });
    expect(alive(pid)).toBe(true);
    const next = failure(w.run({ say: '刚排上' }));
    ctl.abort();
    expect((await failure(w.run({ say: '仍然队满' }))).message).toBe('试验排队的太多');
    await w.stop();
    expect((await next).why).toBe('stopped');
    expect((await hung).why).toBe('stopped');
    expect((await w.run({ say: '恢复' })).said).toBe('恢复');
  });

  it('做太久：只失败那一件，排着的换个新进程接着做', async () => {
    const w = worker({ runTimeoutMs: 500 });
    const { pid } = await w.run({ say: '起来' });
    const hung = failure(w.run({ hang: true }));
    const next = w.run({ say: '后面的' });
    expect(await hung).toEqual({ why: 'timeout', message: '试验处理超时' });
    const after = await next;
    expect([after.said, after.nth]).toEqual(['后面的', 1]);
    expect(after.pid).not.toBe(pid);
    expect(alive(pid)).toBe(false);
    expect(w.status()).toMatchObject({ state: 'ready', served: 1, lastError: '试验处理超时' });
  });

  it('子进程自己退出、撑爆内存：只失败那一件，主进程与排着的都没事', async () => {
    const w = worker({ heapMb: 48 });
    const all = [failure(w.run({ exits: 3 })), failure(w.run({ eatMemory: true })), w.run({ say: '后面的' })] as const;
    const [exited, blown, after] = await Promise.all(all);
    expect(exited.why).toBe('crashed');
    expect(exited.message).toMatch(/^试验进程退出了（3）：临走前的话/);
    expect(blown.why).toBe('crashed');
    expect(after).toMatchObject({ said: '后面的', nth: 1 });
  });

  it('起不来：排着的一起失败，不反复再起', async () => {
    const w = worker({ args: ['broken'] });
    const all = await Promise.all([failure(w.run({ say: '一' })), failure(w.run({ say: '二' }))]);
    expect(all).toEqual(Array(2).fill({ why: 'load', message: '试验加载失败：缺了要用的文件' }));
    expect(w.status()).toMatchObject({ state: 'idle', lastError: '试验加载失败：缺了要用的文件' });
  });

  it('排队中取消的不做；已经取消了的不进队；正在做的做完为止', async () => {
    const w = worker();
    const leaving = new AbortController();
    const reason = new Error('客户端走了');
    const first = w.run({ say: '一' }, leaving.signal);
    const second = w.run({ say: '二' }, leaving.signal);
    const third = w.run({ say: '三' });
    // 第一件一回来、第二件就开始做了；只有趁还在加载时取消，前两件才都在排队
    leaving.abort(reason);
    await expect(first).rejects.toBe(reason);
    await expect(second).rejects.toBe(reason);
    await expect(w.run({ say: '四' }, leaving.signal)).rejects.toBe(reason);
    expect(await third).toMatchObject({ said: '三', nth: 1 });
    const late = new AbortController();
    const running = w.run({ say: '五' }, late.signal);
    late.abort(reason);
    expect(await running).toMatchObject({ said: '五', nth: 2 });
  });

  it('闲置停掉、再用再起；先备好的不用等加载', async () => {
    const w = worker({ idleMs: 300 });
    w.warm();
    await vi.waitFor(() => expect(w.status().state).toBe('ready'), 20_000);
    const { pid } = await w.run({ say: '一' });
    await vi.waitFor(() => expect(w.status().state).toBe('idle'), 5_000);
    await vi.waitFor(() => expect(alive(pid)).toBe(false), 5_000);
    expect((await w.run({ say: '二' })).pid).not.toBe(pid);
    expect(w.status().lastError).toBeNull();
  });

  it('停掉：正在做的、排着的都失败，返回时进程真的没了；以后要用还能再起', async () => {
    const w = worker();
    const { pid } = await w.run({ say: '一' });
    const pending = [failure(w.run({ hang: true })), failure(w.run({ say: '二' }))];
    expect(alive(pid)).toBe(true);
    await w.stop();
    expect(alive(pid)).toBe(false);
    expect(await Promise.all(pending)).toEqual(Array(2).fill({ why: 'stopped', message: '试验进程停了' }));
    expect(w.status()).toMatchObject({ state: 'idle', lastError: null });
    expect((await w.run({ say: '三' })).said).toBe('三');
  });

  it('闲着的子进程不拦主进程退出，主进程走了它也跟着退', async () => {
    const spec: WorkerSpec = { label: '试验', command, heapMb: 64, loadTimeoutMs: 20_000, runTimeoutMs: 10_000, idleMs: 600_000, queueMax: 10 };
    const code = `import { WorkerProcess } from ${JSON.stringify(new URL('../src/server/lib/worker-process.ts', import.meta.url).href)};
      console.log((await new WorkerProcess(${JSON.stringify(spec)}).run({ say: '一' })).pid);`;
    const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], { timeout: 30_000 });
    const pid = Number(stdout);
    expect(pid).toBeGreaterThan(0);
    await vi.waitFor(() => expect(alive(pid)).toBe(false), 5_000);
  });
});
