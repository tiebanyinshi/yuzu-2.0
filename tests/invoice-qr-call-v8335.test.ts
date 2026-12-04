// 8.3.35 结账单开票码扫码页的请求（Codex #170）：回了状态、内容没收全（手机网络这时断了）时，
// 写请求按「没收到结果」抛 Uncertain（页面留着原请求、只能原样重提），读请求报网络不通——都不能当成成功、返回 null。

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/client/lib/api';
import { call, Uncertain } from '../src/client/features/sales-invoices/invoiceQrCall';

/** 回了状态、读内容时断了 */
const cutBody = (status: number) => ({ ok: status >= 200 && status < 300, status, json: () => Promise.reject(new TypeError('network error')) }) as unknown as Response;
const jsonBody = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) }) as unknown as Response;
const stub = (res: Response | Error) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(() => (res instanceof Error ? Promise.reject(res) : Promise.resolve(res))),
  );
const post = { method: 'POST', body: '{}' };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('开票码扫码页的请求', () => {
  it('写请求回了 200 但内容没收全：没收到结果（Uncertain），不当成成功', async () => {
    stub(cutBody(201));
    await expect(call('/x/request', post)).rejects.toBeInstanceOf(Uncertain);
  });

  it('读请求回了 200 但内容没收全：报网络不通，不返回 null', async () => {
    stub(cutBody(200));
    const e = await call('/x').catch((err: unknown) => err);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(Uncertain);
    expect((e as Error).message).toBe('网络不通，请稍后再试');
  });

  it('写请求 5xx 内容没收全、断网：都是没收到结果', async () => {
    stub(cutBody(502));
    await expect(call('/x/request', post)).rejects.toBeInstanceOf(Uncertain);
    stub(new TypeError('Failed to fetch'));
    await expect(call('/x/request', post)).rejects.toBeInstanceOf(Uncertain);
  });

  it('明确拒绝（4xx）照旧是 ApiError，带服务端的说法；正常的照旧返回内容', async () => {
    stub(jsonBody(409, { error: { code: 'INVOICE_ACTIVE', message: '这一笔已经在开票' } }));
    const e = await call('/x/request', post).catch((err: unknown) => err);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).message).toBe('这一笔已经在开票');
    stub(jsonBody(200, { checkoutNo: 'C1' }));
    await expect(call('/x')).resolves.toEqual({ checkoutNo: 'C1' });
  });
});
