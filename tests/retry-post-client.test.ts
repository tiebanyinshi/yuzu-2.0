// 操作编号先存后发。只模拟请求和浏览器存储，不上传实际附件。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, UncertainError } from '../src/client/lib/api';
import { createLocalOps } from '../src/client/lib/localOps';
import { bindRetryScope, retryPost } from '../src/client/lib/retryPost';

const storage = new Map<string, string>();
const file = { fileName: '合成照片.jpg', mime: 'image/jpeg', data: 'private-file-content', thumb: 'thumb' };
const url = '/api/oa/attachments';
const note = { scope: 'single', tag: '客诉', note: '仅用于合成用例' };
let unbind: () => void;

beforeEach(() => {
  storage.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal('window', new EventTarget());
  unbind = bindRetryScope(1, 2);
});

afterEach(() => {
  unbind();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('按原内容找回操作编号', () => {
  it('附件超时后重新进入、重传同一内容；成功后再上传才另取号', async () => {
    const post = vi.spyOn(api, 'post').mockRejectedValueOnce(new UncertainError('timeout')).mockResolvedValue({ id: 42 });
    await expect(retryPost(url, file)).rejects.toThrow();
    const saved = JSON.stringify([...storage]);
    expect(saved).not.toContain(file.data);
    expect(saved).not.toContain(file.fileName);
    expect(storage.size).toBe(1);
    unbind();
    unbind = bindRetryScope(1, 2);
    await expect(retryPost(url, file)).resolves.toEqual({ id: 42 });
    expect(post.mock.calls[1]?.slice(0, 2)).toEqual(post.mock.calls[0]?.slice(0, 2));
    expect(post.mock.calls[1]?.[2]).toEqual({ pendingRetry: true });
    expect(storage.size).toBe(0);
    await retryPost(url, file);
    expect(post.mock.calls[2]).not.toEqual(post.mock.calls[0]);
  });

  it('换文件、手牌、备注、员工、门店或入库轮次不复用；原请求回来仍可认出', async () => {
    const post = vi.spyOn(api, 'post').mockRejectedValue(new UncertainError('network'));
    const remark = '/api/frontdesk/visits/1/remarks';
    const supplier = '/api/gf/suppliers/4/admit';
    const submit = async (...args: Parameters<typeof retryPost>) => {
      await expect(retryPost(...args)).rejects.toThrow();
      return (post.mock.calls.at(-1)![1] as { clientKey: string }).clientKey;
    };
    const first = await submit(remark, note);
    const keys = [
      first,
      await submit(remark, { ...note, scope: 'group' }),
      await submit('/api/frontdesk/visits/2/remarks', note),
      await submit(url, file),
      await submit(url, { ...file, data: 'other' }),
      await submit(supplier, {}, 'first'),
      await submit(supplier, {}, '92'),
    ];
    unbind();
    unbind = bindRetryScope(1, 3);
    keys.push(await submit(remark, note));
    unbind();
    unbind = bindRetryScope(2, 2);
    keys.push(await submit(remark, note));
    expect(new Set(keys).size).toBe(keys.length);
    unbind();
    unbind = bindRetryScope(1, 2);
    expect(await submit(remark, note)).toBe(first);
    expect(JSON.stringify([...storage])).not.toContain(note.note);
  });

  it('读上次操作编号时出错，即使下一次读写恢复，也不覆盖待确认的那条', async () => {
    const post = vi.spyOn(api, 'post').mockRejectedValueOnce(new UncertainError('timeout')).mockResolvedValue({ id: 42 });
    await expect(retryPost(url, file)).rejects.toThrow();
    const saved = [...storage];
    vi.spyOn(localStorage, 'getItem').mockImplementationOnce(() => {
      throw new Error('暂时不可用');
    });
    await expect(retryPost(url, file)).rejects.toThrow(/读取/);
    expect(post).toHaveBeenCalledOnce();
    expect([...storage]).toEqual(saved);
    await retryPost(url, file);
    expect(post.mock.calls[1]?.slice(0, 2)).toEqual(post.mock.calls[0]?.slice(0, 2));
    expect(post.mock.calls[1]?.[2]).toEqual({ pendingRetry: true });
  });

  it('另一页正在提交相同内容，拿不到锁不发，不在它成功后补发', async () => {
    const request = vi.fn(async (_name: string, _options: unknown, run: (lock: object | null) => Promise<unknown>) => run(null));
    vi.stubGlobal('navigator', { locks: { request } });
    const post = vi.spyOn(api, 'post').mockResolvedValue({ id: 42 });
    await expect(retryPost(url, file)).rejects.toThrow(/正在提交/);
    expect(request.mock.calls[0]![1]).toEqual({ ifAvailable: true });
    expect(post).not.toHaveBeenCalled();
    expect(storage.size).toBe(0);
    request.mockImplementationOnce(async (_name, _options, run) => run({}));
    await retryPost(url, file);
    expect(post).toHaveBeenCalledOnce();
  });

  it('存不进去不发，首次明确拒绝清掉，未知后重试被拒仍保留', async () => {
    const post = vi.spyOn(api, 'post').mockRejectedValue(new ApiError(409, 'CONFLICT', 'x'));
    const fail = vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => {});
    await expect(retryPost(url, file)).rejects.toThrow('没有提交');
    expect(post).not.toHaveBeenCalled();
    fail.mockRestore();
    await expect(retryPost(url, file)).rejects.toThrow();
    expect(storage.size).toBe(0);
    post.mockRejectedValueOnce(new UncertainError('timeout'));
    await expect(retryPost(url, file)).rejects.toThrow();
    await expect(retryPost(url, file)).rejects.toThrow();
    expect(post.mock.calls[2]?.slice(0, 2)).toEqual(post.mock.calls[1]?.slice(0, 2));
    expect(post.mock.calls[2]?.[2]).toEqual({ pendingRetry: true });
    expect(storage.size).toBe(1);
  });

  it('资金操作原样重提被拒不删除，只有成功后移除', async () => {
    const ops = createLocalOps('payment-test', { keepRejectedRetry: true });
    const payment = { key: 'pay-1', method: 'POST' as const, url: '/api/gf/payments/1/pay', body: { clientKey: 'pay-1' }, staffId: 2, summary: '实付' };
    const post = vi.spyOn(api, 'post').mockRejectedValueOnce(new UncertainError('timeout'));
    await expect(ops.send(payment)).rejects.toThrow();
    vi.spyOn(localStorage, 'getItem').mockImplementationOnce(() => {
      throw new Error('读取异常');
    });
    await expect(ops.send(payment)).rejects.toThrow(/读取/);
    expect(post).toHaveBeenCalledOnce();
    expect(ops.list()).toMatchObject([payment]);
    for (const status of [400, 404, 409, 422]) {
      post.mockRejectedValueOnce(new ApiError(status, 'CONFLICT', 'x'));
      await expect(ops.send(payment)).rejects.toThrow();
      expect(ops.list()).toMatchObject([payment]);
    }
    post.mockResolvedValueOnce({ id: 1 });
    await ops.send(payment);
    expect(ops.list()).toEqual([]);
  });
});
