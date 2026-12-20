// 系统更新以后空闲时自动刷新（店主 2026-12-20「不要每次更新还要人手动点」，src/client/lib/autoRefresh.ts，docs/STORE_APPS.md 第 5 节）：
// 七条都满足才刷，有一条不满足就接着等。浏览器里的整条流程见 e2e/resilience.spec.ts「空闲两分钟自动刷新」。
import { describe, expect, it, vi } from 'vitest';
import { IDLE_MS, refreshBlocker, type RefreshCheck } from '../src/client/lib/autoRefresh';

const NOW = 1_800_000_000_000;
const ready: RefreshCheck = {
  newEntry: '/assets/index-new.js',
  pageEntry: '/assets/index-old.js',
  triedEntry: null,
  now: NOW,
  lastActivityAt: NOW - IDLE_MS,
  dialogOpen: false,
  editingField: false,
  writesInFlight: 0,
  typedFields: 0,
  held: false,
};

describe('系统更新以后什么时候自己刷新', () => {
  it('更新了、没人碰满两分钟、没有窗口、没在输入、没有在路上的提交、没有没提交的字：刷新', () => {
    expect(refreshBlocker(ready)).toBeNull();
  });

  it('没更新、不知道新入口、本页不是构建出来的（开发时）：不刷', () => {
    expect(refreshBlocker({ ...ready, newEntry: ready.pageEntry })).toBe('页面已是最新');
    expect(refreshBlocker({ ...ready, newEntry: null })).toBe('页面已是最新');
    expect(refreshBlocker({ ...ready, pageEntry: null })).toBe('页面已是最新');
  });

  it('同一个新入口只自动刷一次：刷新后还是旧页（缓存）不再刷；再发一版照样刷', () => {
    expect(refreshBlocker({ ...ready, triedEntry: ready.newEntry })).toMatch(/已经自动刷新过一次/);
    expect(refreshBlocker({ ...ready, triedEntry: '/assets/index-older.js' })).toBeNull();
  });

  it('两分钟内有人点过、按过键：不刷', () => {
    expect(refreshBlocker({ ...ready, lastActivityAt: NOW - IDLE_MS + 1 })).toBe('有人在用');
  });

  it('有打开的窗口、光标在输入框里、有提交还没回来、有敲过字还没提交的框、页面要求先别刷：各自都不刷', () => {
    expect(refreshBlocker({ ...ready, dialogOpen: true })).toBe('有打开的窗口');
    expect(refreshBlocker({ ...ready, editingField: true })).toBe('光标在输入框里');
    expect(refreshBlocker({ ...ready, writesInFlight: 1 })).toBe('有提交还没回来');
    expect(refreshBlocker({ ...ready, typedFields: 2 })).toBe('有敲过字还没提交的输入框');
    expect(refreshBlocker({ ...ready, held: true })).toBe('页面要求先别刷新');
  });
});

describe('还在路上的写请求', () => {
  it('写请求发出去到回来之前算一个，回来（成功或失败）就不算；读请求不算', async () => {
    vi.resetModules();
    const api = await import('../src/client/lib/api');
    const held: Array<() => void> = [];
    const ok = () => new Response('{"ok":1}', { status: 200, headers: { 'content-type': 'application/json' } });
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url === '/api/fail' ? Promise.resolve(new Response('{"error":{"code":"X","message":"不行"}}', { status: 409 })) : new Promise<Response>((resolve) => held.push(() => resolve(ok()))),
      ),
    );
    try {
      const read = api.request('GET', '/api/read');
      const write = api.request('POST', '/api/write', {});
      await vi.waitFor(() => expect(held).toHaveLength(2));
      expect(api.pendingWrites()).toBe(1);
      held.forEach((release) => release());
      await Promise.all([read, write]);
      expect(api.pendingWrites()).toBe(0);
      await expect(api.request('POST', '/api/fail', {})).rejects.toMatchObject({ code: 'X' });
      expect(api.pendingWrites()).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
